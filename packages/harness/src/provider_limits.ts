/**
 * Transport/body size caps and bounded body readers (BE-R2 slice).
 * Extracted from provider.ts without behavior change.
 */

/**
 * Cap on the as-yet unframed text buffered for the JSON-completion fallback.
 * A response that advertises SSE but never sends a frame only needs its body
 * kept while there is no frame yet; anything larger than this (a pathological
 * endless non-frame stream) keeps the historical empty-stream behavior rather
 * than growing without bound.
 */
export const MAX_JSON_FALLBACK_CHARS = 1_000_000;

/**
 * Defensive byte caps on transport reads (not payload limits): a healthy
 * completion stays far below every one of them, and a pathological peer
 * cannot make an attempt grow memory without bound.
 */

/**
 * Cap on the total body bytes of one streamed attempt. The per-attempt
 * timeout bounds a stalled stream; this bounds a stream that keeps sending.
 * A stream past the cap is a transport anomaly: the reader is cancelled and
 * the failure classifies retryably (`exceeded the <N>-byte cap` matches the
 * transport wording of `PROVIDER_ERROR_REGISTRY`).
 */
export const MAX_STREAM_BYTES = 64 * 1024 * 1024;

/**
 * Cap on the error body of a non-OK response that is read for classification
 * and diagnostics. The read stops at the cap (the reader is cancelled so the
 * connection is released) and the kept prefix is marked as clipped.
 */
export const MAX_ERROR_BODY_BYTES = 256 * 1024;

/**
 * Cap on the provider detail embedded in a thrown error's message. The full
 * detail is still parsed by `describeError` (a JSON error body keeps its
 * `error.type`/`error.message` extraction); only the text that rides the
 * thrown message is clipped, with an explicit marker.
 */
export const MAX_ERROR_DETAIL_CHARS = 2048;

/**
 * Read a response body with a byte cap: accumulates decoded text until
 * `maxBytes` is exceeded, then cancels the reader (releasing the connection)
 * and marks the kept prefix as clipped. Empty-body responses yield "".
 */
export async function readBodyCapped(response: Response, maxBytes: number): Promise<string> {
  const body = response.body;
  if (body === null) return "";
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        text += `<clipped: error body over ${maxBytes} bytes>`;
        break;
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return text;
}

/** Clip the provider detail embedded in a thrown message (few KB max). */
export function clipErrorDetail(message: string): string {
  if (message.length <= MAX_ERROR_DETAIL_CHARS) return message;
  return (
    message.slice(0, MAX_ERROR_DETAIL_CHARS) +
    ` … <clipped ${message.length - MAX_ERROR_DETAIL_CHARS} chars>`
  );
}
