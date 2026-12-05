/**
 * Pure UTF-8 probe helpers for `workspace.ts`.
 *
 * Extracted as a small, behavior-preserving slice (BE-R4). These helpers
 * have no dependency on the `Workspace` class or its mutation machinery; they
 * operate on bytes/text only.
 */

/**
 * Decode bytes as UTF-8 text only when re-encoding reproduces them exactly and
 * the content carries no NUL byte. A non-UTF-8 encoding (Latin-1/cp1251, a
 * UTF-16 BOM) or binary content fails the round trip; a BOM-less ASCII UTF-16
 * file decodes to NUL-interleaved text that *would* round-trip, so the NUL
 * sniff is required too. Returns null when `text` is not safe to rewrite —
 * `edit_file` refuses those files instead of replacing every unmappable byte
 * with U+FFFD.
 */
export function decodeUtf8Text(buf: Buffer): string | null {
  const text = buf.toString("utf-8");
  if (text.includes("\u0000")) return null;
  return Buffer.from(text, "utf-8").equals(buf) ? text : null;
}

/**
 * Streaming twin of `decodeUtf8Text` for the read paths that never hold the
 * whole file: true while every byte seen so far decodes as strict UTF-8 and no
 * NUL byte occurs. A truncated trailing sequence (the streaming analogue of a
 * failed re-encode) is invalid too, so the additive `binary` marker means the
 * same thing on the paged, streamed and whole-file reads: `edit_file` will
 * refuse this file.
 */
/**
 * read_file content cap: head+tail window via `boundOutput`.
 */
export const DEFAULT_MAX_CHARS = 20_000;
/**
 * read_file range mode: default page size in lines.
 */
export const DEFAULT_READ_LINES = 2_000;
/**
 * read_file range mode: largest line window a model-supplied `limit` is clamped to.
 */
export const MAX_READ_LINES = 5_000;

/** Tolerant 1-based line offset: junk becomes 1, huge values stay safe integers. */
export function clampLineOffset(value: unknown): number {
  if (typeof value !== "number" || Number.isNaN(value)) return 1;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.floor(value)));
}

/** Tolerant line limit: junk gets the default, everything else clamps to 1..max. */
export function clampLineLimit(value: unknown): number {
  if (typeof value !== "number" || Number.isNaN(value)) return DEFAULT_READ_LINES;
  return Math.min(MAX_READ_LINES, Math.max(1, Math.floor(value)));
}

/** Range-mode character budget: a positive finite integer, default otherwise. */
export function clampRangeChars(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_MAX_CHARS;
  return Math.max(1, Math.floor(value));
}

/** Optional 0-based character offset into the first requested line. */
export function clampCharOffset(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

/** Slice a string to `maxChars` UTF-16 units without splitting a surrogate pair. */
export function safeCharPrefix(text: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  let end = maxChars;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end);
}
export class Utf8TextProbe {
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });
  private utf8 = true;

  /** Feed one raw chunk; ignored once the bytes are known to be non-text. */
  update(chunk: Buffer): void {
    if (!this.utf8) return;
    if (chunk.includes(0)) {
      this.utf8 = false;
      return;
    }
    try {
      this.decoder.decode(chunk, { stream: true });
    } catch {
      this.utf8 = false;
    }
  }

  /** Flush the decoder; safe to call once after the last `update`. */
  valid(): boolean {
    if (!this.utf8) return false;
    try {
      this.decoder.decode();
      return true;
    } catch {
      return false;
    }
  }
}
