/**
 * Provider error classification/overflow helpers (BE-R2 slice).
 * Extracted from provider.ts without behavior change.
 */

import {
  MAX_PROVIDER_TIMEOUT_SECONDS,
  ProviderAbortError,
  ProviderHttpError,
} from "./provider_errors.ts";

/**
 * Error text meaning "the input exceeded the model's context window". Covers
 * the OpenAI-compatible shapes this client targets (`context_length_exceeded`,
 * "maximum context length", "exceeds the context window") plus the common
 * provider spellings pi-ai recognizes.
 */
const OVERFLOW_PATTERNS: readonly RegExp[] = [
  /prompt (?:is )?too long/i,
  /prompt exceeds max length/i,
  /request_too_large/i,
  /input is too long for requested model/i,
  /exceeds the context window/i,
  /exceeds (?:the )?(?:model'?s )?maximum context length(?: of [\d,]+ tokens?|\s*\([\d,]+\))/i,
  /context window exceeded/i,
  /input token count.*exceeds the maximum/i,
  /maximum prompt length is \d+/i,
  /reduce the length of the messages/i,
  /maximum context length is \d+ tokens/i,
  /exceeds (?:the )?maximum allowed input length of [\d,]+ tokens?/i,
  /input \(\d+ tokens\) is longer than the model'?s context length \(\d+ tokens\)/i,
  /exceeds the limit of \d+/i,
  /exceeds the available context size/i,
  /greater than the context length/i,
  /context window exceeds limit/i,
  /exceeded model token limit/i,
  /too large for model with \d+ maximum context length/i,
  /prompt has [\d,]+ tokens?, but the configured context size is [\d,]+ tokens?/i,
  /model_context_window_exceeded/i,
  /prompt too long; exceeded (?:max )?context length/i,
  /range of input length should be/i,
  /context[_ ]length[_ ]exceeded/i,
  /too many tokens/i,
  /token limit exceeded/i,
  /^(?:[\w -]+ API error \(413\):|413(?:\s|:|$))/i,
];

/** Throttling lookalikes that mention tokens without being overflow. */
const NON_OVERFLOW_PATTERNS: readonly RegExp[] = [
  /^(?:Throttling error|Service unavailable):/i,
  /rate limit/i,
  /too many requests/i,
];

/** True when provider error text describes a context-window overflow. */
export function isContextOverflowMessage(message: string): boolean {
  if (!message) return false;
  if (NON_OVERFLOW_PATTERNS.some((pattern) => pattern.test(message))) return false;
  return OVERFLOW_PATTERNS.some((pattern) => pattern.test(message));
}

/**
 * True when a failed response is a context-window/request-size overflow:
 * an HTTP 413 (request too large by definition) or an overflow-shaped body.
 */
export function isContextOverflowError(status: number | undefined, message: string): boolean {
  if (status === 413 && !NON_OVERFLOW_PATTERNS.some((pattern) => pattern.test(message))) {
    return true;
  }
  return isContextOverflowMessage(message);
}

function providerErrorPattern(patterns: readonly string[]): RegExp {
  return new RegExp(patterns.join("|"), "i");
}

/**
 * Quota/billing/plan exhaustion sent as 429 or an error code: retrying only
 * hammers the account, and these limits reset after hours, not seconds.
 */
const NON_RETRYABLE_PROVIDER_LIMIT_PATTERN = providerErrorPattern([
  "GoUsageLimitError",
  "FreeUsageLimitError",
  "Monthly usage limit reached",
  "available balance",
  "insufficient_quota",
  "out of budget",
  "quota exceeded",
  "billing",
  "subscription_sharing_usage_limit_exceeded",
  "subscription_sharing_workplace_individual_usage_limit_exceeded",
  '"code"\\s*:\\s*"?1308(?![0-9])',
]);

/**
 * Provider-specific transient error types, matched on the label the native
 * adapters put in front of the provider's own message (`Anthropic API error
 * 529 (overloaded_error): …`, `Google API error 400 (INTERNAL): …`). A
 * body-level verdict wins over an unusual HTTP status, e.g. a proxy that
 * relays an upstream outage as 400.
 */
// The Anthropic status is optional: a mid-stream `error` event carries an
// error TYPE but no HTTP status, so the adapter labels it
// `Anthropic API error (api_error): …` (see AnthropicProvider.streamEvent).
const PROVIDER_TRANSIENT_ERROR_PATTERN = new RegExp(
  [
    "Anthropic API error(?: \\d+)? \\((?:overloaded_error|rate_limit_error|api_error)\\)",
    "Google API error \\d+ \\((?:RESOURCE_EXHAUSTED|UNAVAILABLE|INTERNAL|DEADLINE_EXCEEDED|ABORTED|UNKNOWN)\\)",
  ].join("|"),
  "i",
);

/** Provider-specific rejection types: a resend cannot fix the request. */
const PROVIDER_REJECTED_ERROR_PATTERN = new RegExp(
  [
    "Anthropic API error \\d+ \\((?:authentication_error|permission_error|not_found_error|invalid_request_error|billing_error)\\)",
    "Google API error \\d+ \\((?:INVALID_ARGUMENT|FAILED_PRECONDITION|PERMISSION_DENIED|UNAUTHENTICATED|NOT_FOUND|ALREADY_EXISTS|OUT_OF_RANGE|CANCELLED)\\)",
  ].join("|"),
  "i",
);

/** Transient provider or transport wording that is worth another attempt. */
const RETRYABLE_TRANSPORT_PATTERN = providerErrorPattern([
  "overloaded",
  "server_busy",
  "servers are currently busy",
  "currently experiencing high demand",
  "model is at capacity",
  "rate.?limit",
  "too many requests",
  "service.?(?:is.?)?(?:temporarily.?)?unavailable",
  "server.?error",
  "internal.?error",
  "provider.?returned.?(?:an.?)?error",
  "exceeded request buffer limit while retrying upstream",
  "unable to forward upstream",
  "upstream.?request.?failed",
  "upstream.?connect",
  "upstream_stream_read_error",
  "stream was interrupted",
  "stream disconnected before completion",
  "ended without",
  "http/?2 stream failed",
  "http2 request did not get a response",
  "network.?error",
  "connection.?error",
  "connection.?refused",
  "connection.?lost",
  "other side closed",
  "socket hang up",
  "socket connection was closed",
  "reset before headers",
  "fetch failed",
  "request to \\S+ failed, reason:",
  "getaddrinfo",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "timed? out",
  "timeout",
  "terminated",
  "websocket.?closed",
  "websocket.?error",
  "pending stream has been canceled",
  "retry delay",
  "you can retry your request",
  "try your request again",
  "please retry your request",
  "ResourceExhausted",
  "subscription_sharing_usage_unavailable",
  "subscription_sharing_user_unavailable",
  // A stream that outgrows the byte cap is a transport anomaly (the wording
  // matches the cap error thrown from consumeStream).
  "exceeded the \\d+-byte cap",
]);

/**
 * The one honest warning for a configured timeout above the ceiling. Shared by
 * the request path and model discovery so both clamp the same way and say the
 * same thing.
 */
export function timeoutCeilingWarning(requestedSeconds: number): string {
  return (
    `[warn] timeout ${requestedSeconds}s exceeds the ${MAX_PROVIDER_TIMEOUT_SECONDS}s (24 h) ` +
    `ceiling; using ${MAX_PROVIDER_TIMEOUT_SECONDS}s (--timeout <s> / TWO_BROTHERS_TIMEOUT)`
  );
}

export type ProviderErrorKind = "retryable" | "fatal";

/** Inputs a classification rule may inspect. */
export interface ProviderErrorContext {
  /** HTTP status, when the failure came from a response. */
  status?: number;
  /** Provider/transport error text (response body included). */
  message: string;
  /** Response headers, when available (`x-should-retry` override). */
  headers?: Headers;
}

/** One ordered entry of the provider error registry. */
export interface ProviderErrorRule {
  readonly kind: ProviderErrorKind;
  /** Stable label, surfaced as `ProviderErrorClassification.reason`. */
  readonly reason: string;
  matches(context: ProviderErrorContext): boolean;
}

export interface ProviderErrorClassification {
  /** Whether the retry loop may attempt the call again. */
  readonly retryable: boolean;
  readonly reason: string;
}

/**
 * Ordered retry classification. First match wins: explicit provider guidance,
 * overflow, then quota/billing exhaustion (fatal), provider-specific error
 * types from the native adapters, HTTP statuses, then transport wording.
 * Unrecognized failures are fatal so a deterministic error fails fast instead
 * of burning the retry budget.
 */
export const PROVIDER_ERROR_REGISTRY: readonly ProviderErrorRule[] = [
  {
    kind: "retryable",
    reason: "provider-requested-retry",
    matches: ({ headers }) => headers?.get("x-should-retry") === "true",
  },
  {
    kind: "fatal",
    reason: "provider-requested-fail",
    matches: ({ headers }) => headers?.get("x-should-retry") === "false",
  },
  {
    kind: "fatal",
    reason: "context-overflow",
    matches: ({ status, message }) => isContextOverflowError(status, message),
  },
  {
    kind: "fatal",
    reason: "provider-limit",
    matches: ({ message }) => NON_RETRYABLE_PROVIDER_LIMIT_PATTERN.test(message),
  },
  {
    kind: "retryable",
    reason: "provider-transient",
    matches: ({ message }) => PROVIDER_TRANSIENT_ERROR_PATTERN.test(message),
  },
  {
    kind: "fatal",
    reason: "provider-rejected",
    matches: ({ message }) => PROVIDER_REJECTED_ERROR_PATTERN.test(message),
  },
  { kind: "retryable", reason: "request-timeout", matches: ({ status }) => status === 408 },
  { kind: "retryable", reason: "conflict", matches: ({ status }) => status === 409 },
  { kind: "retryable", reason: "rate-limit", matches: ({ status }) => status === 429 },
  {
    kind: "retryable",
    reason: "server-error",
    matches: ({ status }) => status !== undefined && status >= 500,
  },
  {
    kind: "fatal",
    reason: "client-error",
    matches: ({ status }) => status !== undefined && status >= 400 && status < 500,
  },
  {
    kind: "retryable",
    reason: "transport",
    matches: ({ message }) => RETRYABLE_TRANSPORT_PATTERN.test(message),
  },
  { kind: "fatal", reason: "unclassified", matches: () => true },
];

/** Classify a failure context through the ordered registry. */
export function classifyProviderErrorContext(
  context: ProviderErrorContext,
): ProviderErrorClassification {
  for (const rule of PROVIDER_ERROR_REGISTRY) {
    if (rule.matches(context)) {
      return { retryable: rule.kind === "retryable", reason: rule.reason };
    }
  }
  return { retryable: false, reason: "unclassified" };
}

/**
 * Classify any thrown failure. Aborts are never retried; HTTP errors carry
 * the verdict computed when the response arrived; other errors are matched
 * by message (transport wording is retryable, everything else is fatal).
 */
export function classifyProviderError(error: unknown): ProviderErrorClassification {
  if (error instanceof ProviderAbortError) return { retryable: false, reason: "aborted" };
  if (error instanceof ProviderHttpError) {
    return { retryable: error.retryable, reason: error.reason };
  }
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return classifyProviderErrorContext({ message });
}
