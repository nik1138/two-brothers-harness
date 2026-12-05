/**
 * Provider error classes and timeout constants (BE-R2 slice).
 * Extracted from provider.ts without behavior change.
 */

/** Raised when the run's cancel signal fires; never retried, never swallowed. */
export class ProviderAbortError extends Error {
  readonly usage?: unknown;

  constructor(message = "run cancelled", usage?: unknown) {
    super(message);
    this.name = "AbortError";
    this.usage = usage;
  }
}

/**
 * One attempt exceeded `ProviderConfig.timeout`. Retryable (like a transport
 * failure); the retry loop warns once per such attempt through `onWarning`,
 * because a small timeout is the usual cause of a slow-model failure.
 */
export class ProviderTimeoutError extends Error {
  readonly usage?: unknown;

  constructor(message: string, usage?: unknown) {
    super(message);
    this.name = "ProviderTimeoutError";
    this.usage = usage;
  }
}

/** Timeout-retry warnings a single provider instance may emit (`--timeout` hint). */
export const MAX_TIMEOUT_WARNINGS = 3;

/**
 * Largest per-attempt timeout a provider accepts (`--timeout` /
 * `TWO_BROTHERS_TIMEOUT`), in seconds: 24 h. Node's timers take a 32-bit
 * signed millisecond delay (2 147 483 647 ms ≈ 24.8 days); a larger delay
 * overflows and Node fires the timer immediately instead (one
 * `TimeoutOverflowWarning` and a 1 ms timer), so every attempt would "time
 * out" for a reason that has nothing to do with the endpoint. A larger
 * configured value is clamped to this ceiling with one honest warning;
 * `timeout: 0` keeps its deliberate immediate-timeout meaning.
 */
export const MAX_PROVIDER_TIMEOUT_SECONDS = 86_400;

/** HTTP failure from the endpoint; `retryable`/`reason` pin the classification. */
export class ProviderHttpError extends Error {
  readonly status: number;
  readonly retryable: boolean;
  /** Stable label from `PROVIDER_ERROR_REGISTRY` (e.g. "client-error"). */
  readonly reason: string;
  /**
   * Provider-requested delay, already capped: `retry-after-ms`/`Retry-After`
   * when the response carries one, else the Google 429 body's
   * `RetryInfo.retryDelay`; undefined otherwise. Never jittered by the retry
   * loop.
   */
  readonly retryAfterSeconds?: number;
  /** Raw response usage when the failed response supplied it. */
  readonly usage?: unknown;

  constructor(
    status: number,
    message: string,
    retryable: boolean,
    reason?: string,
    retryAfterSeconds?: number,
    usage?: unknown,
  ) {
    super(message);
    this.name = "ProviderHttpError";
    this.status = status;
    this.retryable = retryable;
    this.reason = reason ?? (retryable ? "http-retryable" : "http-fatal");
    this.retryAfterSeconds = retryAfterSeconds;
    this.usage = usage;
  }
}

/**
 * The request exceeded the model's context window. Never retried: callers
 * should compact the context and run again, not resend the same request.
 */
export class ProviderContextOverflowError extends ProviderHttpError {
  constructor(status: number, message: string, usage?: unknown) {
    super(status, message, false, "context-overflow", undefined, usage);
    this.name = "ProviderContextOverflowError";
  }
}

/**
 * The provider deliberately refused to answer the prompt — e.g. a Gemini
 * response carrying `promptFeedback.blockReason` (SAFETY, RECITATION, OTHER)
 * with no candidate content. Distinct from a malformed payload (`unexpected
 * response shape`): resending the same prompt hits the same block, so the
 * message names the provider's reason and the error fails fast.
 */
export class ProviderBlockedError extends Error {
  /** The provider's block reason (Gemini `promptFeedback.blockReason`). */
  readonly reason: string;

  constructor(reason: string, url: string) {
    super(`Google blocked the prompt (${reason}) for ${url}`);
    this.name = "ProviderBlockedError";
    this.reason = reason;
  }
}
