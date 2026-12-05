/**
 * Retry/backoff and Retry-After parsing helpers (BE-R2 slice).
 * Extracted from provider.ts without behavior change.
 */

export const BACKOFF_BASE_SECONDS = 2.0;
export const BACKOFF_CAP_SECONDS = 30.0;

/**
 * Waits before retry attempts 1..N: base, base*2, ... capped at `cap`.
 *
 * `backoffDelays(6)` → `[2, 4, 8, 16, 30, 30]` (7 attempts total);
 * `backoffDelays(0)` → `[]` (a single attempt, no waiting). Pure and
 * unjittered: the retry loop applies `jitterBackoffSeconds` on top.
 */
export function backoffDelays(
  retries: number,
  base = BACKOFF_BASE_SECONDS,
  cap = BACKOFF_CAP_SECONDS,
): number[] {
  return Array.from({ length: Math.max(0, retries) }, (_, i) => Math.min(base * 2 ** i, cap));
}

/** Largest fraction of a scheduled backoff that jitter may remove (25%). */
export const BACKOFF_JITTER_FRACTION = 0.25;

/**
 * Apply bounded jitter to one scheduled backoff delay: a random 0–25%
 * reduction, never an increase. `random` is injectable (default `Math.random`)
 * so tests can pin both endpoints; values outside `[0, 1]` (including a
 * non-finite sample) are clamped rather than trusted. Non-finite or
 * non-positive delays are returned unchanged.
 *
 * Only the exponential schedule is jittered — a provider-supplied
 * `Retry-After`/`retry-after-ms` delay is honored exactly.
 */
export function jitterBackoffSeconds(
  delay: number,
  random: () => number = Math.random,
): number {
  if (!Number.isFinite(delay) || delay <= 0) return delay;
  const sample = random();
  const unit = Number.isFinite(sample) ? Math.min(Math.max(sample, 0), 1) : 0;
  return delay * (1 - unit * BACKOFF_JITTER_FRACTION);
}

// ---------------------------------------------------------------------------
// retry policy inputs: overflow, Retry-After, error classification
// (ported from pi-ai's utils/overflow.ts, utils/provider-retry.ts and
// utils/retry.ts — MIT)
// ---------------------------------------------------------------------------

/** Longest provider-requested delay honored from a `Retry-After` header (seconds). */
export const RETRY_AFTER_CAP_SECONDS = 120;

/**
 * Parse a `Retry-After` header (delta-seconds or HTTP-date) into seconds,
 * clamped to `[0, RETRY_AFTER_CAP_SECONDS]`. `undefined` for absent, empty
 * or unparseable values, so the caller keeps its own backoff.
 */
export function parseRetryAfterSeconds(
  value: string | null | undefined,
  now = Date.now(),
): number | undefined {
  if (value === null || value === undefined) return undefined;
  const text = value.trim();
  if (text === "") return undefined;
  const seconds = Number(text);
  const delay = Number.isFinite(seconds) ? seconds : (Date.parse(text) - now) / 1000;
  if (!Number.isFinite(delay)) return undefined;
  return Math.min(Math.max(delay, 0), RETRY_AFTER_CAP_SECONDS);
}

/**
 * Parse a `retry-after-ms` header (milliseconds) into seconds, clamped to
 * `[0, RETRY_AFTER_CAP_SECONDS]`. `undefined` for absent, empty or non-finite
 * values, so the caller can fall through to `Retry-After` and then to its own
 * backoff.
 */
export function parseRetryAfterMs(value: string | null | undefined): number | undefined {
  if (value === null || value === undefined) return undefined;
  const text = value.trim();
  if (text === "") return undefined;
  const milliseconds = Number(text);
  if (!Number.isFinite(milliseconds)) return undefined;
  return Math.min(Math.max(milliseconds / 1000, 0), RETRY_AFTER_CAP_SECONDS);
}

/**
 * The provider-requested retry delay from a response's headers, already capped
 * at `RETRY_AFTER_CAP_SECONDS`: `retry-after-ms` (finite milliseconds) wins,
 * then `Retry-After` (delta-seconds or HTTP-date). `undefined` when neither
 * carries a finite value, so the retry loop keeps its jittered backoff.
 */
export function retryAfterSecondsFromHeaders(
  headers: Headers | undefined,
  now = Date.now(),
): number | undefined {
  if (headers === undefined) return undefined;
  const milliseconds = parseRetryAfterMs(headers.get("retry-after-ms"));
  if (milliseconds !== undefined) return milliseconds;
  return parseRetryAfterSeconds(headers.get("retry-after"), now);
}

/**
 * Parse a Google `RetryInfo.retryDelay` duration string (`"5s"`, `"0.5s"`,
 * `"35.2s"`) into seconds, clamped to `[0, RETRY_AFTER_CAP_SECONDS]`.
 * `undefined` for anything that is not a non-negative protobuf Duration in
 * seconds, so the retry loop keeps its own backoff. Parity with
 * {@link parseRetryAfterSeconds}: a body delay is capped exactly like a
 * `Retry-After` header.
 */
export function parseRetryDelaySeconds(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(\d+(?:\.\d+)?)s$/.exec(value.trim());
  if (match === null) return undefined;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds)) return undefined;
  return Math.min(Math.max(seconds, 0), RETRY_AFTER_CAP_SECONDS);
}
