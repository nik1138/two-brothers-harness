/**
 * Provider usage parsing, validation, and aggregation (BE-R2 slice).
 * Extracted from provider.ts without behavior change.
 */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const USAGE_KEYS = [
  "model_calls",
  "input_tokens",
  "output_tokens",
  "cached_tokens",
  "cache_write_tokens",
] as const;

export interface UsageTotals {
  model_calls: number;
  input_tokens: number;
  output_tokens: number;
  cached_tokens: number;
  /**
   * Prompt tokens WRITTEN to a provider-side prompt cache — Anthropic's
   * `cache_creation_input_tokens` (billed at the cache-write premium). A write
   * is never a hit, so this is disjoint from `cached_tokens`. 0 for families
   * whose payloads report no clear cache-write counter (OpenAI-compatible,
   * Gemini); see `extractUsage`/`googleUsage` for the documented decision.
   *
   * Optional in the TYPE only, so existing object literals stay assignable;
   * every aggregate producer (`emptyUsage`, `mergeUsage`, tracker snapshots)
   * always emits it.
   */
  cache_write_tokens?: number;
  /**
   * TOTAL prompt tokens for families whose `input_tokens` is only the uncached
   * part (Anthropic: `input + cached + write`; Gemini: `input + cached`).
   * OpenAI-compatible payloads already make `input_tokens` the prompt total, so
   * they deliberately omit this field and a display falls back to
   * `input_tokens`.
   *
   * Optional: pre-fix records and OpenAI-compatible runs omit it. This is the
   * honest denominator for a cache-hit percentage across families:
   * `cached_tokens / prompt_tokens`.
   */
  prompt_tokens?: number;
}

/** The zero usage aggregate: every `USAGE_KEYS` counter at 0. */
export function emptyUsage(): UsageTotals {
  return {
    model_calls: 0,
    input_tokens: 0,
    output_tokens: 0,
    cached_tokens: 0,
    cache_write_tokens: 0,
  };
}

export function emptyAttemptUsage(): UsageTotals {
  return { ...emptyUsage(), model_calls: 1 };
}

export function invalidAttemptUsage(strict: boolean): UsageTotals {
  const value = strict ? Number.NaN : 0;
  return {
    model_calls: 1,
    input_tokens: value,
    output_tokens: value,
    cached_tokens: value,
    cache_write_tokens: value,
  };
}

export function invalidUsageCounters(strict: boolean): Omit<UsageTotals, "model_calls"> {
  const value = strict ? Number.NaN : 0;
  return {
    input_tokens: value,
    output_tokens: value,
    cached_tokens: value,
    cache_write_tokens: value,
  };
}

export function coerceInt(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) ? Math.trunc(num) : 0;
}

export function exactAdd(total: number, value: unknown): number {
  if (value === undefined) return total;
  try {
    return total + Number(value);
  } catch {
    return Number.NaN;
  }
}

/** Missing wire counters are zero; supplied malformed ones stay malformed. */
export function usageCounter(value: unknown, strict: boolean): number {
  if (value === undefined) return 0;
  if (!strict) return coerceInt(value);
  try {
    return Number(value);
  } catch {
    return Number.NaN;
  }
}

export function isUsageCounterValue(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function wireUsage(data: unknown, key: string): Record<string, unknown> | undefined {
  return isRecord(data) && isRecord(data[key]) ? data[key] : undefined;
}

export function wireCounterIssue(
  usage: Record<string, unknown>,
  key: string,
  required = false,
): string | undefined {
  const value = usage[key];
  if (value === undefined && !required) return undefined;
  return isUsageCounterValue(value)
    ? undefined
    : `${key} must be a non-negative safe integer`;
}

export function openAIUsageIssue(data: unknown): string | undefined {
  const usage = wireUsage(data, "usage");
  if (usage === undefined) return "missing usage";
  const details = usage.prompt_tokens_details;
  if (details !== undefined && !isRecord(details)) {
    return "prompt_tokens_details must be an object";
  }
  return (
    wireCounterIssue(usage, "prompt_tokens", true) ??
    wireCounterIssue(usage, "completion_tokens", true) ??
    wireCounterIssue(usage, "prompt_cache_hit_tokens") ??
    (isRecord(details) ? wireCounterIssue(details, "cached_tokens") : undefined)
  );
}

export function anthropicUsageIssue(data: unknown): string | undefined {
  const usage = wireUsage(data, "usage");
  if (usage === undefined) return "missing usage";
  return (
    wireCounterIssue(usage, "input_tokens", true) ??
    wireCounterIssue(usage, "output_tokens", true) ??
    wireCounterIssue(usage, "cache_read_input_tokens") ??
    wireCounterIssue(usage, "cache_creation_input_tokens")
  );
}

export function googleUsageIssue(data: unknown): string | undefined {
  const usage = wireUsage(data, "usageMetadata");
  if (usage === undefined) return "missing usageMetadata";
  return (
    wireCounterIssue(usage, "promptTokenCount", true) ??
    wireCounterIssue(usage, "candidatesTokenCount", true) ??
    wireCounterIssue(usage, "cachedContentTokenCount") ??
    wireCounterIssue(usage, "thoughtsTokenCount")
  );
}

/**
 * Token usage of one chat-completion response JSON: input/output/cached
 * (0 when absent). Cached prompt tokens are read the way the original
 * prototype does — `usage.prompt_tokens_details.cached_tokens` (OpenAI style)
 * — falling back to `usage.prompt_cache_hit_tokens` (DeepSeek style), which
 * the prototype surfaces through its provider SDK's `cache_read` mapping.
 *
 * `cache_write_tokens` stays 0 for this family: OpenAI-compatible payloads
 * report cache reads but expose no per-token cache-write counter (OpenAI's
 * automatic caching has no separate write fee), and no clear equivalent exists
 * to read, so nothing is guessed. Anthropic's `cache_creation_input_tokens`
 * is mapped by its own adapter.
 */
export function extractUsage(data: unknown, strict = false): Omit<UsageTotals, "model_calls"> {
  const usage =
    data && typeof data === "object"
      ? ((data as Record<string, unknown>).usage as Record<string, unknown> | undefined)
      : undefined;
  const raw = usage && typeof usage === "object" ? usage : {};
  const details =
    raw.prompt_tokens_details && typeof raw.prompt_tokens_details === "object"
      ? (raw.prompt_tokens_details as Record<string, unknown>)
      : {};
  const cached =
    usageCounter(details.cached_tokens, strict) || usageCounter(raw.prompt_cache_hit_tokens, strict);
  return {
    input_tokens: usageCounter(raw.prompt_tokens, strict),
    output_tokens: usageCounter(raw.completion_tokens, strict),
    cached_tokens: cached,
    cache_write_tokens: 0,
  };
}

/** Sum usage dicts (e.g. the senior's and junior's snapshots) into one. */
export function mergeUsage(...usages: Array<Partial<UsageTotals> | null | undefined>): UsageTotals {
  const total = emptyUsage();
  // Mixed families: an OpenAI-compatible role omits prompt_tokens because its
  // input_tokens already is the prompt total, while an Anthropic/Gemini role
  // sends the explicit total. Once any role provides the normalized counter,
  // use input_tokens as the fallback for the others so the merged denominator
  // still covers both roles instead of silently dropping the OpenAI half.
  const normalized = usages.some((usage) => usage?.prompt_tokens !== undefined);
  let promptTokens = 0;
  for (const usage of usages) {
    for (const key of USAGE_KEYS) {
      total[key] = (total[key] ?? 0) + coerceInt(usage?.[key]);
    }
    if (normalized) {
      promptTokens +=
        usage?.prompt_tokens !== undefined
          ? coerceInt(usage.prompt_tokens)
          : coerceInt(usage?.input_tokens);
    }
  }
  if (normalized) total.prompt_tokens = promptTokens;
  return total;
}

/** Accumulates per-call token usage across a run. */
export class UsageTracker {
  private totals = emptyUsage();

  record(
    inputTokens = 0,
    outputTokens = 0,
    cachedTokens = 0,
    cacheWriteTokens = 0,
    promptTokens?: number,
  ): void {
    this.totals.model_calls += 1;
    this.totals.input_tokens += coerceInt(inputTokens);
    this.totals.output_tokens += coerceInt(outputTokens);
    this.totals.cached_tokens += coerceInt(cachedTokens);
    this.totals.cache_write_tokens =
      (this.totals.cache_write_tokens ?? 0) + coerceInt(cacheWriteTokens);
    if (promptTokens !== undefined) {
      this.totals.prompt_tokens = (this.totals.prompt_tokens ?? 0) + coerceInt(promptTokens);
    }
  }

  /**
   * Budgeted accounting keeps malformed supplied counters visible (NaN,
   * negative or unsafe values) instead of coercing them to zero. The ordinary
   * telemetry path above remains tolerant.
   */
  recordExact(
    inputTokens: unknown,
    outputTokens: unknown,
    cachedTokens: unknown,
    cacheWriteTokens: unknown,
    promptTokens?: unknown,
  ): void {
    this.totals.model_calls += 1;
    this.totals.input_tokens = exactAdd(this.totals.input_tokens, inputTokens);
    this.totals.output_tokens = exactAdd(this.totals.output_tokens, outputTokens);
    this.totals.cached_tokens = exactAdd(this.totals.cached_tokens, cachedTokens);
    this.totals.cache_write_tokens = exactAdd(
      this.totals.cache_write_tokens ?? 0,
      cacheWriteTokens,
    );
    if (promptTokens !== undefined) {
      this.totals.prompt_tokens = exactAdd(this.totals.prompt_tokens ?? 0, promptTokens);
    }
  }

  /** Record one call's usage straight from an OpenAI-compatible response JSON. */
  recordResponse(data: unknown): void {
    const { input_tokens, output_tokens, cached_tokens, cache_write_tokens } = extractUsage(data);
    this.record(input_tokens, output_tokens, cached_tokens, cache_write_tokens);
  }

  snapshot(): UsageTotals {
    return { ...this.totals };
  }
}
