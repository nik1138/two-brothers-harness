/**
 * Model providers. Mirrors the original prototype's provider module (removed
 * 2026-11-04; see git history) and PROTOCOL.md §11.
 *
 * Wire families are selected per role by `ProviderKind` (default
 * "openai-compatible"): `OpenAICompatibleProvider` speaks `/chat/completions`,
 * `AnthropicProvider` the Messages API and `GoogleProvider` Gemini's
 * `:generateContent`. All three extend `BaseHttpProvider`, which owns the
 * retry loop, so the harness sees one `Provider` interface (chat +
 * chatWithTools) and one `UsageTracker` regardless of family.
 *
 * Retries are owned by this module (there is no SDK to delegate to):
 * `BaseHttpProvider.complete` runs an explicit loop — at most
 * `retries + 1` attempts, exponential backoff between them
 * (`backoffDelays`: base 2 s, factor 2, capped at 30 s), each attempt bounded
 * by `Config.timeout` on the client. The scheduled backoff carries bounded
 * jitter (a random 0–25% reduction, never an increase; `jitterBackoffSeconds`
 * with an injectable RNG) so retries from concurrent clients spread out; a
 * provider-supplied delay is honored exactly, without jitter. A run-level
 * `AbortSignal` aborts the loop between attempts and the in-flight fetch, so a
 * stopped run never sleeps through a full backoff.
 *
 * Failures are classified by an ordered registry ported from pi-ai's
 * `utils/{retry,provider-retry,overflow}.ts` (MIT): 408/409/429/5xx,
 * transport failures and provider-requested retries are retried, while other
 * 4xx, quota/billing exhaustion, provider-specific rejection types
 * (Anthropic `authentication_error`, Google `PERMISSION_DENIED`, …) and
 * context overflow fail fast instead of burning the retry budget. A retryable
 * response's `retry-after-ms` header (finite milliseconds) or `Retry-After`
 * header (seconds or HTTP-date) replaces that attempt's backoff, capped at
 * 120 s; `retry-after-ms` wins when both are present, and a malformed value
 * falls through to the next source. Google's quota 429 carries its reopening
 * delay in the response body instead (`error.details[]`
 * `RetryInfo.retryDelay`), which is honored the same way when no header
 * supplies one (a header still wins when both are present).
 * Context-overflow payloads raise
 * `ProviderContextOverflowError` so callers can compact the context rather
 * than retry the same request.
 *
 * The per-attempt timer is bounded by `Config.timeout` clamped to
 * {@link MAX_PROVIDER_TIMEOUT_SECONDS} (24 h), so an oversized `--timeout`
 * cannot overflow Node's 32-bit timer delay and turn every attempt into a
 * 1 ms "timeout".
 *
 * Every provider carries a `UsageTracker` recording per-call token usage; the
 * cooperation state machine (`harness.ts`) aggregates the roles' snapshots
 * with `mergeUsage` onto the run result.
 *
 * Tool support: `chatWithTools` sends JSON-schema tool definitions in each
 * family's wire shape (`tools`/`tool_calls`, `tools`/`tool_use` blocks,
 * `functionDeclarations`/`functionCall` parts); plain `chat` stays text-only
 * and back-compatible. Providers that never call tools may omit it — the
 * harness then skips the tool loop, mirroring the original prototype's
 * tool-capable-responder check.
 *
 * Token streaming is observational and opt-in: a call that passes
 * `ChatOptions.onDelta` (visible text) and/or `ChatOptions.onThinkingDelta`
 * (reasoning/thinking) asks its adapter for the provider's SSE stream
 * (OpenAI-compatible `stream: true`, Anthropic `stream: true`, Gemini
 * `:streamGenerateContent?alt=sse`) and reports every delta as it arrives,
 * tagged `"text"` or `"thinking"`. The resolved value is the complete reply —
 * assembled from the text deltas into the same shape the non-streaming path
 * parses — so callers, usage accounting and the retry loop are unchanged.
 * Thinking deltas are kept OUT of the reply content: they accumulate in
 * `StreamState.thinking` for observers only and never reach `streamResult`,
 * usage accounting or the returned string. The per-attempt `AbortController`
 * timeout bounds the WHOLE stream, so a stalled stream is a retryable
 * `ProviderTimeoutError`; a mid-stream transport failure is classified by the
 * same registry as any other transport error. Deltas already delivered stay
 * delivered (a retry re-requests the whole reply); streaming never changes
 * what the attempt eventually returns.
 *
 * Non-SSE fallback: some OpenAI-compatible endpoints (including the repo's
 * scripted browser-E2E server) ignore `stream: true` and answer with a normal
 * JSON completion. A streamed attempt whose response is not an SSE stream
 * (content-type missing or not `text/event-stream`) is parsed as that normal
 * JSON completion for that attempt — no deltas are emitted, streaming stays
 * observational — and a response that advertises SSE but is a plain JSON
 * object (never a frame) is recovered the same way. A successful SSE stream
 * and every non-streaming request stay byte-identical.
 */
import { randomUUID } from "node:crypto";

import { assertRequestOrigin, normalizeEndpointBaseUrl } from "./credential_origin.ts";
import type { ChatMessage, ToolCall } from "./context.ts";
import { extractTask } from "./context.ts";
import { effortThinkingBudget, type EffortValue } from "./effort.ts";

export type { ToolCall } from "./context.ts";

export interface Provider {
  /**
   * Plain completion. `options.onDelta` opts this call into wire streaming
   * (see the module doc); with no callback the request is byte-identical to
   * the pre-streaming path.
   */
  chat(
    messages: ChatMessage[],
    responseKind?: string,
    signal?: AbortSignal,
    options?: ChatOptions,
  ): Promise<string>;
  /**
   * Tool-calling completion. Optional so plain text-only providers stay
   * valid: the harness falls back to `chat()` when this is absent (mirrors
   * the original prototype, which only loops tools for tool-capable
   * responders).
   */
  chatWithTools?(
    messages: ChatMessage[],
    tools: Tool[],
    options?: ToolChatOptions,
  ): Promise<ToolChatResponse>;

  /**
   * True only when the provider owns an HTTP retry loop and honors
   * `ChatOptions.attemptAccounting` for every attempt. Custom providers leave
   * this unset and are accounted once around the logical call by the harness.
   */
  readonly supportsAttemptAccounting?: boolean;
}

/** What a model-facing tool may change, and who owns its approval boundary. */
export type ToolMutability = "none" | "workspace" | "external";

/** A tool the model may call: JSON-schema description + local execution. */
export interface Tool {
  name: string;
  description: string;
  /** JSON Schema for the arguments (OpenAI `function.parameters`). */
  parameters: Record<string, unknown>;
  /**
   * Additive mutation classification. `none` is read/display-only, `workspace`
   * is already confined and approval-brokered by `Workspace`, and `external`
   * needs the harness operator broker. Omitted/unknown values fail closed as
   * `external`; built-ins declare their classification explicitly.
   */
  mutability?: ToolMutability;
  execute(args: Record<string, unknown>, signal?: AbortSignal): string | Promise<string>;
}

/** Effective mutability with a fail-closed default for legacy/custom tools. */
export function effectiveToolMutability(tool: Tool): ToolMutability {
  return tool.mutability === "none" || tool.mutability === "workspace"
    ? tool.mutability
    : "external";
}

/**
 * One signed Anthropic extended-thinking block captured from a response.
 *
 * The Messages API returns thinking blocks as
 * `{type: "thinking", thinking, signature}` (and, when the provider redacts
 * reasoning, `{type: "redacted_thinking", data}`); a tool loop must echo them
 * back verbatim on the assistant turn or the API rejects the request. `text`
 * never becomes reply content; `signature` is opaque replay metadata.
 */
export interface ThinkingBlock {
  /** Reasoning text (`thinking` blocks); "" for a redacted block. */
  text: string;
  /** Signature from `signature_delta`; required to echo the block back. */
  signature: string;
  /** Encrypted payload of a `redacted_thinking` block, echoed as `data`. */
  redacted?: string;
}

/** One completion: either plain text, structured tool calls, or both. */
export interface ToolChatResponse {
  content: string;
  toolCalls: ToolCall[];
  /**
   * Signed extended-thinking blocks this response carried, in arrival order.
   * Only the Anthropic adapter populates it (and only when the request enabled
   * thinking); the harness copies them onto the assistant `ChatMessage` and
   * the adapter echoes them on the next tool-loop request. Other adapters and
   * callers that do not know the field ignore it.
   */
  thinkingBlocks?: ThinkingBlock[];
}

/**
 * The two kinds of streamed delta: visible reply text and the model's
 * reasoning/thinking. Observers receive both; only `text` ever contributes to
 * the resolved reply.
 */
export type ChatDeltaKind = "text" | "thinking";

/**
 * Per-call streaming options. When `onDelta` and/or `onThinkingDelta` is set
 * the adapter asks the provider for its SSE stream and calls the sinks once
 * for delta, in arrival order: `onDelta` for visible reply text,
 * `onThinkingDelta` for reasoning/thinking deltas. Both callbacks are
 * observational: a throwing sink is ignored, the resolved value is the
 * complete reply, token usage is recorded exactly as in the non-streaming
 * path, and thinking deltas never appear in the reply content. An endpoint
 * that ignores the stream request answers with a normal JSON completion; it is
 * parsed as such and no deltas are emitted (see the module header).
 */
/**
 * Per-attempt budget lifecycle for providers that own retries. `reserve` runs
 * immediately before each HTTP attempt; `settle` runs exactly once after it,
 * before any retry delay. A settlement exception escapes the retry loop and is
 * never treated as a provider failure. `usage` is undefined only when the
 * failed attempt supplied no usage at all.
 */
export interface ProviderAttemptAccounting {
  reserve(messages: ChatMessage[], tools: Tool[]): unknown;
  settle(reservation: unknown, usage: UsageTotals | undefined, error: unknown): void;
}

export interface ChatOptions {
  onDelta?: (delta: string) => void;
  onThinkingDelta?: (delta: string) => void;
  /** Per-attempt admission/settlement, honored by BaseHttpProvider subclasses. */
  attemptAccounting?: ProviderAttemptAccounting;
  /** Preserve malformed supplied counters so a budget can fail closed. */
  strictUsage?: boolean;
}

export interface ToolChatOptions extends ChatOptions {
  /** Mirrors `chat`'s responseKind so mock/scripted providers can vary output. */
  responseKind?: string;
  signal?: AbortSignal;
}

/** Tool definitions in the OpenAI request body. */
function toolDefinitions(tools: Tool[]): unknown[] {
  return tools.map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
}

/** Conversation messages in the OpenAI wire shape. */
function toWireMessages(messages: ChatMessage[]): unknown[] {
  return messages.map((message) => {
    if (message.role === "assistant") {
      const out: Record<string, unknown> = { role: "assistant", content: message.content };
      if (message.toolCalls && message.toolCalls.length > 0) {
        out.tool_calls = message.toolCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
        }));
      }
      return out;
    }
    if (message.role === "tool") {
      return { role: "tool", tool_call_id: message.toolCallId ?? "", content: message.content };
    }
    return { role: message.role, content: message.content };
  });
}

interface WireToolCall {
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

/** Parse the OpenAI `tool_calls` field; malformed argument JSON yields `{}`. */
function parseToolCalls(raw: unknown): ToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: ToolCall[] = [];
  for (const item of raw as WireToolCall[]) {
    if (item === null || typeof item !== "object") continue;
    let args: Record<string, unknown> = {};
    if (typeof item.function?.arguments === "string" && item.function.arguments) {
      try {
        const parsed: unknown = JSON.parse(item.function.arguments);
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
          args = parsed as Record<string, unknown>;
        }
      } catch {
        args = {};
      }
    }
    calls.push({ id: String(item.id ?? `call-${calls.length + 1}`), name: String(item.function?.name ?? ""), args });
  }
  return calls;
}

/**
 * Wire family behind an `openai` provider. `openai-compatible` is the default
 * and covers the `/chat/completions` shape; `anthropic` and `google` are the
 * native Messages / Generative Language adapters below.
 */
export type ProviderKind = "openai-compatible" | "anthropic" | "google";

export const PROVIDER_KINDS: readonly ProviderKind[] = [
  "openai-compatible",
  "anthropic",
  "google",
];

export const DEFAULT_PROVIDER_KIND: ProviderKind = "openai-compatible";

/** `openai-compatible|anthropic|google` — the accepted values, for messages. */
export const PROVIDER_KIND_HINT = PROVIDER_KINDS.join("|");

export function isProviderKind(value: string): value is ProviderKind {
  return (PROVIDER_KINDS as readonly string[]).includes(value);
}

export interface ProviderConfig {
  provider: string;
  /** Run-level wire family for `openai` roles; default "openai-compatible". */
  kind?: string;
  /** Per-role wire family overrides (`--senior-kind` / `--junior-kind`). */
  seniorKind?: string;
  juniorKind?: string;
  baseUrl: string;
  apiKey: string;
  seniorModel: string;
  juniorModel: string;
  /** Explicit model override (per-role endpoint resolution). */
  model?: string;
  /**
   * Per-role reasoning effort. Absent/undefined leaves the provider's own
   * default untouched (the request gains no effort/thinking control).
   */
  effort?: EffortValue;
  /**
   * Stable per-conversation id for endpoints that route by session (OpenCode).
   * When unset, a session file stem is used as the fallback.
   */
  sessionId?: string;
  /** Session file whose stem supplies `sessionId` when it is not set. */
  sessionFile?: string;
  temperature: number;
  timeout: number;
  retries?: number;
  /**
   * Output-token cap. Anthropic requires `max_tokens`, so its adapter falls
   * back to `DEFAULT_MAX_OUTPUT_TOKENS`; Google sends `maxOutputTokens` only
   * when this is set.
   */
  maxTokens?: number;
  /**
   * Anthropic extended-thinking budget in tokens (`--thinking-budget`). When
   * set, the Messages adapter adds
   * `thinking: {type: "enabled", budget_tokens: N}` to every request and
   * captures the signed thinking blocks so tool loops can echo them back
   * verbatim. ONLY the Anthropic adapter reads it: other adapters ignore the
   * field and their request bytes stay exactly as before. Unset keeps today's
   * request (no `thinking` field at all). Must be at least
   * {@link ANTHROPIC_MIN_THINKING_BUDGET}; when it does not fit under the
   * effective `max_tokens` the adapter raises that cap with one honest warning.
   */
  thinkingBudgetTokens?: number;
  /**
   * The provider's context window in tokens. Adapters ignore it on the wire —
   * it feeds compaction budgets only (`CompactionSettings.contextWindow`).
   */
  contextWindow?: number;
  /**
   * Where per-attempt-timeout diagnostics go (`[warn] provider attempt timed
   * out …; retrying … — consider --timeout for slow models`). Defaults to
   * `console.error`: warnings are stderr-only, so stdout stays pure for
   * `--mode json` / `--json` consumers. The provider emits at most
   * `MAX_TIMEOUT_WARNINGS` per instance (one provider instance = one role in
   * one run); a caller with a run-wide budget may cap the sink further.
   */
  onWarning?: (line: string) => void;
}

/** OpenCode's host: requests there require a stable per-conversation id. */
const OPENCODE_HOST = "opencode.ai";

/** Client identity for OpenCode routing/attribution (never a generic SDK name). */
export const TWO_BROTHERS_CLIENT_NAME = "two-brothers";
export const TWO_BROTHERS_USER_AGENT = "two-brothers-harness";

/** True for the OpenCode Zen/Go endpoint (including custom paths on its host). */
export function isOpenCodeEndpoint(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname === OPENCODE_HOST;
  } catch {
    return false;
  }
}

/**
 * Identity headers OpenCode requires on every request: a self-identifying
 * user agent, the client name (Pi/OpenCode convention) and, when known, the
 * stable per-conversation `x-opencode-session` used for routing and prompt
 * caching. Other endpoints return `{}` so their request bytes stay unchanged.
 */
export function openCodeClientHeaders(
  baseUrl: string,
  sessionId?: string,
): Record<string, string> {
  if (!isOpenCodeEndpoint(baseUrl)) return {};
  const headers: Record<string, string> = {
    "User-Agent": TWO_BROTHERS_USER_AGENT,
    "x-opencode-client": TWO_BROTHERS_CLIENT_NAME,
  };
  const id = sessionId?.trim();
  if (id) headers["x-opencode-session"] = id;
  return headers;
}

/** The session-file stem, stable across resume (the `.jsonl` extension drops). */
export function providerSessionIdFromFile(sessionFile: string | undefined): string | undefined {
  const file = sessionFile?.trim();
  if (!file) return undefined;
  const base = file.split(/[\\/]/).pop() ?? "";
  const stem = base.replace(/\.jsonl$/i, "").trim();
  return stem === "" ? undefined : stem;
}

/** The conversation id for a provider: explicit `sessionId`, else file stem. */
export function providerSessionId(
  cfg: Pick<ProviderConfig, "sessionId" | "sessionFile">,
): string | undefined {
  const explicit = cfg.sessionId?.trim();
  return explicit !== "" && explicit !== undefined
    ? explicit
    : providerSessionIdFromFile(cfg.sessionFile);
}

/**
 * The provider family one role talks to: role kind > run-level kind >
 * "openai-compatible". An unknown value throws before any endpoint is
 * contacted — a typo must fail fast, not fall back silently.
 */
export function resolveProviderKind(
  cfg: Pick<ProviderConfig, "kind" | "seniorKind" | "juniorKind">,
  role: string,
): ProviderKind {
  const roleValue =
    (role === "senior" ? cfg.seniorKind : role === "junior" ? cfg.juniorKind : "") || "";
  const value = (roleValue || cfg.kind || DEFAULT_PROVIDER_KIND).trim();
  if (!isProviderKind(value)) {
    throw new Error(`unknown provider kind: ${value || "(empty)"} (use ${PROVIDER_KIND_HINT})`);
  }
  return value;
}

/**
 * The family a role actually talks to, for accounting paths that must never
 * throw: a role endpoint kind wins over the run-level kind, exactly like
 * provider construction. An invalid kind is the harness's clear, actionable
 * failure to surface later; a cost or display estimate returns `null` instead
 * of turning it into a second failure.
 */
export function roleProviderKind(
  cfg: Pick<ProviderConfig, "kind" | "seniorKind" | "juniorKind">,
  endpoint: { kind?: string } | undefined,
  role: "senior" | "junior",
): ProviderKind | null {
  try {
    if (endpoint?.kind) {
      return resolveProviderKind({ kind: endpoint.kind, seniorKind: "", juniorKind: "" }, role);
    }
    return resolveProviderKind(cfg, role);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// usage tracking (UsageTracker / extract_usage / merge_usage in Python)
// ---------------------------------------------------------------------------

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

function emptyAttemptUsage(): UsageTotals {
  return { ...emptyUsage(), model_calls: 1 };
}

function invalidAttemptUsage(strict: boolean): UsageTotals {
  const value = strict ? Number.NaN : 0;
  return {
    model_calls: 1,
    input_tokens: value,
    output_tokens: value,
    cached_tokens: value,
    cache_write_tokens: value,
  };
}

function invalidUsageCounters(strict: boolean): Omit<UsageTotals, "model_calls"> {
  const value = strict ? Number.NaN : 0;
  return {
    input_tokens: value,
    output_tokens: value,
    cached_tokens: value,
    cache_write_tokens: value,
  };
}

function coerceInt(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) ? Math.trunc(num) : 0;
}

function exactAdd(total: number, value: unknown): number {
  if (value === undefined) return total;
  try {
    return total + Number(value);
  } catch {
    return Number.NaN;
  }
}

/** Missing wire counters are zero; supplied malformed ones stay malformed. */
function usageCounter(value: unknown, strict: boolean): number {
  if (value === undefined) return 0;
  if (!strict) return coerceInt(value);
  try {
    return Number(value);
  } catch {
    return Number.NaN;
  }
}

function isUsageCounterValue(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function wireUsage(data: unknown, key: string): Record<string, unknown> | undefined {
  return isRecord(data) && isRecord(data[key]) ? data[key] : undefined;
}

function wireCounterIssue(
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

function openAIUsageIssue(data: unknown): string | undefined {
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

function anthropicUsageIssue(data: unknown): string | undefined {
  const usage = wireUsage(data, "usage");
  if (usage === undefined) return "missing usage";
  return (
    wireCounterIssue(usage, "input_tokens", true) ??
    wireCounterIssue(usage, "output_tokens", true) ??
    wireCounterIssue(usage, "cache_read_input_tokens") ??
    wireCounterIssue(usage, "cache_creation_input_tokens")
  );
}

function googleUsageIssue(data: unknown): string | undefined {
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

// deterministic offline usage reported by MockProvider per call
// (mirrors MOCK_USAGE = (10, 5, 0) in responders.py)
const MOCK_USAGE: readonly [number, number, number] = [10, 5, 0];

// ---------------------------------------------------------------------------
// retry / cancellation
// ---------------------------------------------------------------------------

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
function parseRetryDelaySeconds(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(\d+(?:\.\d+)?)s$/.exec(value.trim());
  if (match === null) return undefined;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds)) return undefined;
  return Math.min(Math.max(seconds, 0), RETRY_AFTER_CAP_SECONDS);
}

/**
 * The provider-requested delay carried in a Google error body's
 * `error.details[]` (a `google.rpc.RetryInfo` entry, `retryDelay: "5s"`),
 * already capped like a `Retry-After` header. Gemini's quota 429 carries its
 * reopening delay here rather than in a header; reading it lets the retry
 * loop wait the hinted interval instead of spending the fixed schedule
 * against a window that has not reopened. A details entry whose `@type` is
 * present but names another RPC is skipped; the first parseable delay wins.
 */
function googleRetryInfoSeconds(error: unknown): number | undefined {
  if (!isRecord(error) || !Array.isArray(error.details)) return undefined;
  for (const entry of error.details) {
    if (!isRecord(entry)) continue;
    const type = typeof entry["@type"] === "string" ? entry["@type"] : "";
    if (type !== "" && !type.endsWith("google.rpc.RetryInfo")) continue;
    const seconds = parseRetryDelaySeconds(entry.retryDelay);
    if (seconds !== undefined) return seconds;
  }
  return undefined;
}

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

/**
 * The one honest warning for a configured timeout above the ceiling. Shared by
 * the request path and model discovery so both clamp the same way and say the
 * same thing.
 */
function timeoutCeilingWarning(requestedSeconds: number): string {
  return (
    `[warn] timeout ${requestedSeconds}s exceeds the ${MAX_PROVIDER_TIMEOUT_SECONDS}s (24 h) ` +
    `ceiling; using ${MAX_PROVIDER_TIMEOUT_SECONDS}s (--timeout <s> / TWO_BROTHERS_TIMEOUT)`
  );
}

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

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

// ---------------------------------------------------------------------------
// model discovery (`two-brothers models`)
// ---------------------------------------------------------------------------

/** Default timeout for the `GET /models` discovery request. */
export const MODELS_TIMEOUT_SECONDS = 10;

/** One model an endpoint reports: `id` plus the optional owner label. */
export interface RemoteModel {
  id: string;
  owned_by?: string;
}

export interface ListModelsOptions {
  /**
   * Credential for the probe: a Bearer token on OpenAI-compatible endpoints,
   * the `x-goog-api-key` header on Google Gemini (never logged, never a URL
   * parameter).
   */
  apiKey?: string;
  /** Wire family: `openai-compatible` (default) or `google`; anthropic has no model listing. */
  kind?: string;
  /** Request timeout in seconds (default `MODELS_TIMEOUT_SECONDS`); one budget for ALL pages. */
  timeoutSeconds?: number;
  /**
   * Sink for the one clamp warning when `timeoutSeconds` exceeds
   * `MAX_PROVIDER_TIMEOUT_SECONDS`; omitted = stderr, never stdout (machine
   * modes stay parseable).
   */
  onWarning?: (line: string) => void;
  /** Google listing page bound (default `MODELS_MAX_PAGES`); at most this many pages are fetched. */
  maxPages?: number;
  fetchImpl?: FetchLike;
}

/** Page bound for a Google listing: complete lists without unbounded requests. */
export const MODELS_MAX_PAGES = 10;
/** Gemini accepts up to 1000 entries per page; one page is usually the whole list. */
const GOOGLE_MODELS_PAGE_SIZE = 1000;

/** Unwrap the transport error's `cause` (Node reports `fetch failed` + cause). */
function describeFetchError(exc: unknown): string {
  if (!(exc instanceof Error)) return String(exc);
  const cause = (exc as { cause?: unknown }).cause;
  if (cause instanceof Error && cause.message) return `${exc.message} (${cause.message})`;
  const code = (cause as { code?: unknown } | undefined)?.code;
  if (typeof code === "string" && code) return `${exc.message} (${code})`;
  return exc.message;
}

/** Usage supplied directly by a transport error or nested under `cause`. */
function attachedErrorUsage(error: unknown): unknown {
  let current = error;
  for (let depth = 0; depth < 8 && current !== null && typeof current === "object"; depth += 1) {
    const record = current as Record<string, unknown>;
    if ("usage" in record) return record.usage;
    if ("usageMetadata" in record) return record.usageMetadata;
    current = record.cause;
  }
  return undefined;
}

/** Preserve usage on stream/timeout wrappers without replacing the real error. */
function attachErrorUsage(error: unknown, usage: unknown): unknown {
  if (usage === undefined) return error;
  if (error !== null && typeof error === "object") {
    try {
      (error as Record<string, unknown>).usage = usage;
      return error;
    } catch {
      // Frozen/non-extensible transport errors are wrapped below.
    }
  }
  const wrapped = new Error(`provider attempt failed: ${String(error)}`, { cause: error });
  (wrapped as Error & { usage?: unknown }).usage = usage;
  return wrapped;
}

/** Tolerant read of a models payload: array, `{data: [...]}` or `{models: [...]}`. */
function modelEntries(payload: unknown): unknown[] | null {
  if (Array.isArray(payload)) return payload;
  if (isRecord(payload)) {
    for (const key of ["data", "models"]) {
      const value = payload[key];
      if (Array.isArray(value)) return value;
    }
  }
  return null;
}

function entryModel(raw: unknown): RemoteModel | null {
  if (typeof raw === "string" && raw.trim()) return { id: raw.trim() };
  if (!isRecord(raw)) return null;
  const rawId = raw.id ?? raw.name;
  if (typeof rawId !== "string" || !rawId.trim()) return null;
  const id = rawId.trim().replace(/^models\//, "");
  const owner = raw.owned_by ?? raw.ownedBy;
  return typeof owner === "string" && owner.trim()
    ? { id, owned_by: owner.trim() }
    : { id };
}

/**
 * List the models an endpoint reports. Kind-aware:
 *
 * - `openai-compatible` (default, unchanged): one bounded `GET {base}/models`,
 *   optionally with a Bearer token.
 * - `google`: the Gemini listing `GET {base}/v1beta/models` (versioned like
 *   `GoogleProvider`), authenticated with the `x-goog-api-key` header —
 *   never an Authorization Bearer and never a `key=` query parameter —
 *   following `nextPageToken` for at most `MODELS_MAX_PAGES` pages of
 *   `pageSize` entries, so a complete catalog needs no unbounded requests.
 * - `anthropic`: no model listing exists; an honest error, like the server's
 *   discovery routes.
 *
 * One overall timeout/abort budget covers every page (discovery is an
 * explicit operator command and should fail fast). Errors carry a clean
 * message the CLI prints verbatim: an unreachable host, a timeout, a non-2xx
 * response or an unrecognized payload.
 */
export async function listModels(
  baseUrl: string,
  options: ListModelsOptions = {},
): Promise<RemoteModel[]> {
  const base = normalizeEndpointBaseUrl(baseUrl, "base URL");
  const kind = (options.kind ?? "").trim() || DEFAULT_PROVIDER_KIND;
  if (!isProviderKind(kind)) {
    throw new Error(`unknown provider kind: ${kind} (use ${PROVIDER_KIND_HINT})`);
  }
  if (kind === "anthropic") {
    throw new Error(
      `model discovery is not supported for the anthropic provider kind (use ${PROVIDER_KIND_HINT}); list models by hand`,
    );
  }
  // Discovery arms its own timer, so it needs the same clamp as the request
  // path: an over-ceiling `models --timeout` would otherwise overflow Node's
  // 32-bit delay and abort the probe after 1 ms (see
  // MAX_PROVIDER_TIMEOUT_SECONDS), with one warning, not a silent surprise.
  const requestedTimeout = options.timeoutSeconds ?? MODELS_TIMEOUT_SECONDS;
  const timeout =
    requestedTimeout > MAX_PROVIDER_TIMEOUT_SECONDS
      ? MAX_PROVIDER_TIMEOUT_SECONDS
      : requestedTimeout;
  if (requestedTimeout > MAX_PROVIDER_TIMEOUT_SECONDS) {
    (options.onWarning ?? ((line) => console.error(line)))(timeoutCeilingWarning(requestedTimeout));
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout * 1000);
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  try {
    const probe = (
      url: string,
      headers: Record<string, string>,
      authenticated: boolean,
    ) => fetchModelsPage(url, headers, controller, fetchImpl, timeout, base, authenticated);
    if (kind === "google") {
      return await listGoogleModels(base, options, probe);
    }
    const headers: Record<string, string> = { Accept: "application/json" };
    const url = `${base}/models`;
    if (options.apiKey) {
      assertRequestOrigin(base, url, "model discovery");
      headers.Authorization = `Bearer ${options.apiKey}`;
    }
    const payload = await probe(url, headers, Boolean(options.apiKey));
    const entries = modelEntries(payload);
    if (entries === null) {
      throw new Error(
        `unexpected response from ${base}/models: expected an array or a {data: [...]} object`,
      );
    }
    const models: RemoteModel[] = [];
    for (const entry of entries) {
      const model = entryModel(entry);
      if (model) models.push(model);
    }
    return models;
  } finally {
    clearTimeout(timer);
  }
}

/** Fetch one listing page with the shared timeout/abort budget. */
async function fetchModelsPage(
  url: string,
  headers: Record<string, string>,
  controller: AbortController,
  fetchImpl: FetchLike,
  timeoutSeconds: number,
  baseUrl: string,
  authenticated: boolean,
): Promise<unknown> {
  assertRequestOrigin(baseUrl, url, "model discovery");
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers,
      signal: controller.signal,
      ...(authenticated ? { redirect: "error" as const } : {}),
    });
  } catch (exc) {
    if (controller.signal.aborted) {
      throw new Error(`request to ${url} timed out after ${timeoutSeconds}s`);
    }
    throw new Error(`cannot reach ${url}: ${describeFetchError(exc)}`);
  }
  if (!response.ok) {
    const detail = (await readBodyCapped(response, MAX_ERROR_BODY_BYTES)).trim();
    const body = detail.slice(0, 300) || response.statusText || "(no body)";
    throw new Error(`HTTP ${response.status} from ${url}: ${body}`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`unexpected response from ${url}: not JSON`);
  }
}

/**
 * The Gemini model listing (`GET {base}/v1beta/models`, the same versioned
 * URL convention `GoogleProvider` uses). Entries are `{name: "models/<id>"}`
 * objects; the tolerant normalization strips the `models/` prefix, so the ids
 * match what a run uses. Follows `nextPageToken` for at most `maxPages`
 * pages; if the endpoint still pages after that, the models fetched so far
 * are returned rather than looping without bound.
 */
async function listGoogleModels(
  base: string,
  options: ListModelsOptions,
  probe: (url: string, headers: Record<string, string>, authenticated: boolean) => Promise<unknown>,
): Promise<RemoteModel[]> {
  const maxPages = Math.max(1, Math.trunc(options.maxPages ?? MODELS_MAX_PAGES));
  const headers: Record<string, string> = { Accept: "application/json" };
  if (options.apiKey) {
    assertRequestOrigin(base, versionedApiUrl(base, "v1beta", "/models"), "model discovery");
    headers["x-goog-api-key"] = options.apiKey;
  }
  const models: RemoteModel[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const query = new URLSearchParams({ pageSize: String(GOOGLE_MODELS_PAGE_SIZE) });
    if (pageToken) query.set("pageToken", pageToken);
    const listingUrl = `${versionedApiUrl(base, "v1beta", "/models")}?${query}`;
    const payload = await probe(listingUrl, headers, Boolean(options.apiKey));
    const entries = modelEntries(payload);
    if (entries === null) {
      throw new Error(
        `unexpected response from ${listingUrl}: expected an array or a {models: [...]} object`,
      );
    }
    for (const entry of entries) {
      const model = entryModel(entry);
      if (model) models.push(model);
    }
    const next =
      isRecord(payload) && typeof payload.nextPageToken === "string"
        ? payload.nextPageToken.trim()
        : "";
    if (!next) return models;
    pageToken = next;
  }
  return models;
}

export interface Sleeper {
  (seconds: number): Promise<void>;
}

const defaultSleeper: Sleeper = (seconds) =>
  new Promise((resolve) => setTimeout(resolve, seconds * 1000));

interface ChatCompletionJson {
  choices?: Array<{ message?: { content?: string | null; tool_calls?: unknown } }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Constructor config for the fetch-based providers: `model` is required here. */
export interface ModelProviderConfig extends ProviderConfig {
  model: string;
  backoffBase?: number;
  backoffCap?: number;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
  sleeper?: Sleeper;
  /**
   * Random source for backoff jitter, expected in `[0, 1]` (default
   * `Math.random`). Tests inject a constant to pin the 0–25% reduction.
   */
  rng?: () => number;
}

/** One provider error body normalized for the retry registry. */
export interface ProviderErrorDetail {
  /** Message surfaced on the thrown error, provider text included. */
  message: string;
  /** Set when the adapter recognizes a context-window overflow. */
  overflow?: boolean;
  /**
   * Delay the provider requested in the response BODY, in seconds, already
   * capped at {@link RETRY_AFTER_CAP_SECONDS} (Google's 429
   * `error.details[]` `RetryInfo.retryDelay`). A `retry-after-ms`/
   * `Retry-After` header always wins over this body hint; when neither is
   * present the retry loop waits exactly this long instead of its scheduled
   * backoff, just as it does for a header. Absent when the body carries no
   * parseable delay.
   */
  retryAfterSeconds?: number;
}

/**
 * One Server-Sent Events frame: the `event:` name (Anthropic sends one) and
 * the joined `data:` payload. A frame without `data` is still handed to the
 * adapter when it named an event.
 */
export interface SseFrame {
  event?: string;
  data: string;
}

/**
 * Per-attempt accumulator for a streamed completion. The base owns `text`
 * (every visible text delta the adapter emits lands here in arrival order) and
 * `thinking` (reasoning deltas, kept separate and never returned as reply
 * content); adapters extend the shape with their own usage/tool-call state and
 * cast inside the `streamEvent`/`streamResult` hooks.
 */
export interface StreamState {
  /** Concatenated visible text deltas, in arrival order. */
  text: string;
  /**
   * Concatenated reasoning/thinking deltas, in arrival order. Observational
   * only: `streamResult` never includes this, so the resolved reply matches
   * what a non-streaming call would return.
   */
  thinking: string;
  /** Strict usage accounting remembers missing or malformed streamed counters. */
  usageSeen?: boolean;
  usageInvalid?: boolean;
}

/** The earliest blank-line frame boundary, or null while a frame is incomplete. */
function nextSseBoundary(buffer: string): { start: number; end: number } | null {
  let found: { start: number; end: number } | null = null;
  for (const separator of ["\r\n\r\n", "\n\n", "\r\r"]) {
    const at = buffer.indexOf(separator);
    if (at >= 0 && (found === null || at < found.start)) {
      found = { start: at, end: at + separator.length };
    }
  }
  return found;
}

/**
 * Parse one raw SSE frame block (`field: value` lines, `:` comments, blank
 * lines already stripped). Null when the block carries neither data nor an
 * event name — e.g. a keep-alive comment.
 */
function parseSseFrame(block: string): SseFrame | null {
  const data: string[] = [];
  let event: string | undefined;
  for (const line of block.split(/\r\n|\n|\r/)) {
    if (line === "" || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon >= 0 ? line.slice(0, colon) : line;
    let value = colon >= 0 ? line.slice(colon + 1) : "";
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  if (data.length === 0 && event === undefined) return null;
  return { event, data: data.join("\n") };
}

/**
 * Cap on the as-yet unframed text buffered for the JSON-completion fallback.
 * A response that advertises SSE but never sends a frame only needs its body
 * kept while there is no frame yet; anything larger than this (a pathological
 * endless non-frame stream) keeps the historical empty-stream behavior rather
 * than growing without bound.
 */
const MAX_JSON_FALLBACK_CHARS = 1_000_000;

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
async function readBodyCapped(response: Response, maxBytes: number): Promise<string> {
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
function clipErrorDetail(message: string): string {
  if (message.length <= MAX_ERROR_DETAIL_CHARS) return message;
  return (
    message.slice(0, MAX_ERROR_DETAIL_CHARS) +
    ` … <clipped ${message.length - MAX_ERROR_DETAIL_CHARS} chars>`
  );
}

/**
 * Shared HTTP plumbing for the fetch-based providers: the owned retry loop
 * (at most `retries + 1` attempts, exponential backoff, abortable between
 * attempts and inside the in-flight request, `Retry-After` honored), the
 * per-attempt timeout and error classification through
 * `PROVIDER_ERROR_REGISTRY`. Subclasses supply only the wire mapping (URL,
 * headers, body, response parsing, usage extraction and provider-specific
 * error-body normalization), so every family shares the same retry semantics
 * and `UsageTracker`.
 *
 * Streaming rides the same attempt: `attempt` requests the adapter's stream
 * URL/body when a delta sink is present, consumes SSE frames until the adapter
 * (or `[DONE]`) completes the stream, and hands the adapter's
 * non-streaming-shaped result to the unchanged `chat`/`chatWithTools` parsing.
 * The attempt timer is only cleared after the stream ends, so the timeout
 * bounds the whole response. An endpoint that ignores the stream request and
 * answers with a normal JSON completion is accepted via the non-SSE fallback
 * (`readJsonCompletion` / the EOF check in `consumeStream`): same result shape,
 * no deltas, same retry/error classification.
 */
export abstract class BaseHttpProvider implements Provider {
  readonly supportsAttemptAccounting = true;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly temperature: number;
  readonly timeout: number;
  readonly retries: number;
  readonly backoffBase: number;
  readonly backoffCap: number;
  readonly usage = new UsageTracker();
  /** Stable per-conversation id used by OpenCode's routing header. */
  readonly sessionId?: string;
  /** Per-role reasoning effort; undefined = provider default. */
  readonly effort?: EffortValue;
  /** Output-token cap (`--max-tokens`); undefined keeps the provider default. */
  readonly maxTokens?: number;

  private readonly runSignal?: AbortSignal;
  private readonly fetchImpl: FetchLike;
  private readonly sleeper: Sleeper;
  private readonly random: () => number;
  /** Per-instance diagnostics sink (subclasses may use it for their own warns). */
  protected readonly onWarning: (line: string) => void;
  private timeoutWarnings = 0;
  private usageInvalidReason: string | undefined;
  private attemptUsageIssue: string | undefined;

  protected noteUsageIssue(issue: string | undefined): void {
    if (issue !== undefined) {
      this.usageInvalidReason ??= issue;
      this.attemptUsageIssue ??= issue;
    }
  }

  constructor(cfg: ModelProviderConfig) {
    this.baseUrl = normalizeEndpointBaseUrl(cfg.baseUrl, "provider base URL");
    this.apiKey = cfg.apiKey ?? "";
    this.model = cfg.model;
    this.effort = cfg.effort;
    // A stable id is preferred (session name/file stem); OpenCode still needs
    // a header on in-memory runs, so fall back to one id per provider instance.
    this.sessionId =
      providerSessionId(cfg) ??
      (isOpenCodeEndpoint(this.baseUrl) ? randomUUID() : undefined);
    this.temperature = cfg.temperature;
    // Clamp at the owner of the per-attempt timer: an over-ceiling value is
    // otherwise legal config, so the clamp is what keeps `setTimeout` inside
    // Node's 32-bit delay instead of arming a 1 ms timer (see
    // MAX_PROVIDER_TIMEOUT_SECONDS). 0 and fractional test seams pass through.
    const requestedTimeout = cfg.timeout;
    this.timeout =
      requestedTimeout > MAX_PROVIDER_TIMEOUT_SECONDS
        ? MAX_PROVIDER_TIMEOUT_SECONDS
        : requestedTimeout;
    this.retries = Math.max(0, Math.trunc(cfg.retries ?? 6));
    this.backoffBase = cfg.backoffBase ?? BACKOFF_BASE_SECONDS;
    this.backoffCap = cfg.backoffCap ?? BACKOFF_CAP_SECONDS;
    this.maxTokens =
      cfg.maxTokens !== undefined && Number.isFinite(cfg.maxTokens) && cfg.maxTokens > 0
        ? Math.trunc(cfg.maxTokens)
        : undefined;
    this.runSignal = cfg.signal;
    this.fetchImpl = cfg.fetchImpl ?? ((url, init) => fetch(url, init));
    this.sleeper = cfg.sleeper ?? defaultSleeper;
    this.random = cfg.rng ?? Math.random;
    this.onWarning = cfg.onWarning ?? ((line) => console.error(line));
    if (requestedTimeout > MAX_PROVIDER_TIMEOUT_SECONDS) {
      this.onWarning(timeoutCeilingWarning(requestedTimeout));
    }
  }

  /** The run's usage so far; merge with other roles' snapshots for a run total. */
  usageSnapshot(): UsageTotals {
    return this.usage.snapshot();
  }

  usageSnapshotStrict(): UsageTotals {
    if (this.usageInvalidReason !== undefined) {
      throw new Error(`invalid provider usage: ${this.usageInvalidReason}`);
    }
    const snapshot = this.usage.snapshot();
    for (const key of USAGE_KEYS) {
      if (!isUsageCounterValue(snapshot[key])) {
        throw new Error(`invalid provider usage: ${key} must be a non-negative safe integer`);
      }
    }
    if (snapshot.prompt_tokens !== undefined && !isUsageCounterValue(snapshot.prompt_tokens)) {
      throw new Error("invalid provider usage: prompt_tokens must be a non-negative safe integer");
    }
    return snapshot;
  }

  /**
   * Provider identity headers for this endpoint. Only OpenCode needs any
   * (client user agent + stable session); every other target stays empty so
   * its request bytes are unchanged.
   */
  protected clientIdentityHeaders(): Record<string, string> {
    return openCodeClientHeaders(this.baseUrl, this.sessionId);
  }

  abstract chat(messages: ChatMessage[], responseKind?: string, signal?: AbortSignal): Promise<string>;

  abstract chatWithTools(
    messages: ChatMessage[],
    tools: Tool[],
    options?: ToolChatOptions,
  ): Promise<ToolChatResponse>;

  /** The completion endpoint for this provider family. */
  protected abstract requestUrl(): string;

  /** Request headers, auth included. */
  protected abstract requestHeaders(): Record<string, string>;

  /** The request body for one completion attempt. */
  protected abstract requestBody(
    messages: ChatMessage[],
    tools: Tool[] | undefined,
  ): Record<string, unknown>;

  /** Adapter-specific usage extraction; undefined means the payload supplied none. */
  protected abstract usageForData(
    data: unknown,
    strict?: boolean,
  ): Omit<UsageTotals, "model_calls"> | undefined;

  /** Usage accumulated by a failed stream, when its adapter exposed any. */
  protected streamUsage(
    _state: StreamState,
    _strict?: boolean,
  ): Omit<UsageTotals, "model_calls"> | undefined {
    return undefined;
  }

  /**
   * Normalize a failed response into the text the registry classifies. The
   * default is the OpenAI-compatible wording; adapter subclasses add their
   * provider's error type/status and detect overflow from the raw body.
   */
  protected describeError(status: number, detail: string, statusText: string): ProviderErrorDetail {
    const message = `HTTP ${status} from ${this.requestUrl()}: ${detail || statusText}`;
    return { message, overflow: isContextOverflowError(status, message) };
  }

  /**
   * URL for a streamed attempt. Google overrides it with
   * `:streamGenerateContent?alt=sse`; the other families stream from their
   * normal completion endpoint.
   */
  protected streamUrl(): string {
    return this.requestUrl();
  }

  /**
   * Extra request-body fields for a streamed attempt: `stream: true` (plus
   * OpenAI's `stream_options.include_usage` so the final chunk carries usage).
   */
  protected streamBodyExtras(): Record<string, unknown> {
    return {};
  }

  /** A fresh accumulator for one streamed attempt (adapter-owned shape). */
  protected newStreamState(): StreamState {
    return { text: "", thinking: "" };
  }

  /**
   * Consume one SSE frame into `state`, delivering deltas through `emit`:
   * `emit(delta)` for visible text (the default kind), `emit(delta,
   * "thinking")` for reasoning. Returns true when the adapter knows the stream
   * is complete.
   */
  protected streamEvent(
    _state: StreamState,
    _frame: SseFrame,
    _emit: (delta: string, kind?: ChatDeltaKind) => void,
  ): boolean {
    return false;
  }

  /**
   * The response JSON assembled from one stream, shaped exactly like the
   * non-streaming response so `chat`/`chatWithTools`/`recordUsage` stay
   * unchanged.
   */
  protected streamResult(_state: StreamState): unknown {
    throw new Error(`streaming is not supported by ${this.requestUrl()}`);
  }

  private checkAbort(signal?: AbortSignal): void {
    if (signal?.aborted || this.runSignal?.aborted) {
      throw new ProviderAbortError();
    }
  }

  /** Sleep `delay` seconds, waking promptly when the run is stopped. */
  private async wait(delay: number, signal?: AbortSignal): Promise<void> {
    let remaining = delay;
    while (remaining > 0) {
      this.checkAbort(signal);
      const step = Math.min(remaining, 0.05);
      await this.sleeper(step);
      remaining -= step;
    }
  }

  /**
   * The owned retry loop shared by `chat` and `chatWithTools`: at most
   * `retries + 1` attempts, exponential backoff between them, abortable
   * between attempts and inside the in-flight request. Fatal failures throw
   * immediately; a retryable `ProviderHttpError` carrying a `retry-after-ms`
   * or `Retry-After` delay waits exactly that long instead of the scheduled
   * backoff, while the scheduled backoff itself gets the bounded jitter from
   * `jitterBackoffSeconds`. Either streaming sink (`onDelta` text /
   * `onThinkingDelta` reasoning) opts the attempt into streaming; each attempt
   * re-sends the full request, so no streaming state survives a retry.
   */
  protected async complete(
    messages: ChatMessage[],
    tools: Tool[] | undefined,
    signal?: AbortSignal,
    options?: ChatOptions,
  ): Promise<unknown> {
    const delays = backoffDelays(this.retries, this.backoffBase, this.backoffCap);
    const attemptTools = tools ?? [];
    const accounting = options?.attemptAccounting;
    let attempt = 0;
    while (true) {
      this.checkAbort(signal);
      this.attemptUsageIssue = undefined;
      // Admission belongs to one HTTP attempt. It is settled before the retry
      // decision/backoff, so a later attempt can reuse the released allowance.
      const reservation = accounting?.reserve(messages, attemptTools);
      let data: unknown;
      let failure: unknown;
      let failed = false;
      let usage: UsageTotals | undefined;
      try {
        data = await this.attempt(messages, tools, signal, options);
        usage = this.normalizeUsage(data, options?.strictUsage === true) ?? emptyAttemptUsage();
        this.recordAttemptUsage(usage, options?.strictUsage === true);
      } catch (err) {
        failed = true;
        failure = err;
        usage = this.normalizeUsage(attachedErrorUsage(err), options?.strictUsage === true);
        if (usage !== undefined) this.recordAttemptUsage(usage, options?.strictUsage === true);
      }
      // Deliberately outside the attempt catch: a budget/accounting exception
      // must escape unchanged and must never trigger a provider retry.
      accounting?.settle(reservation, usage, failure);
      if (failed) {
        if (failure instanceof ProviderAbortError) throw failure;
        if (!classifyProviderError(failure).retryable) throw failure;
        if (attempt >= delays.length) throw failure;
        if (failure instanceof ProviderTimeoutError) this.warnTimeout(attempt);
        const retryAfter =
          failure instanceof ProviderHttpError ? failure.retryAfterSeconds : undefined;
        const delay = retryAfter ?? jitterBackoffSeconds(delays[attempt], this.random);
        await this.wait(delay, signal);
        attempt += 1;
        continue;
      }
      return data;
    }
  }

  /** Normalize response/transport usage without losing strict malformed values. */
  private normalizeUsage(data: unknown, strict: boolean): UsageTotals | undefined {
    if (strict && this.attemptUsageIssue !== undefined) return invalidAttemptUsage(true);
    if (data === undefined) return undefined;
    if (data === null || typeof data !== "object") return invalidAttemptUsage(strict);
    if (Array.isArray(data)) return invalidAttemptUsage(strict);
    const raw = data as Record<string, unknown>;
    const normalized =
      "model_calls" in raw || "cached_tokens" in raw || "cache_write_tokens" in raw;
    const extracted = normalized ? undefined : this.usageForData(data, strict);
    if (!normalized && extracted === undefined) return undefined;
    const counter = (key: keyof Omit<UsageTotals, "model_calls">): number =>
      normalized
        ? strict && !(key in raw)
          ? Number.NaN
          : usageCounter(raw[key], strict)
        : usageCounter(extracted?.[key], strict);
    const out: UsageTotals = {
      model_calls: 1,
      input_tokens: counter("input_tokens"),
      output_tokens: counter("output_tokens"),
      cached_tokens: counter("cached_tokens"),
      cache_write_tokens: counter("cache_write_tokens"),
    };
    if (normalized) {
      if (raw.prompt_tokens !== undefined) out.prompt_tokens = counter("prompt_tokens");
    } else if (extracted?.prompt_tokens !== undefined) {
      out.prompt_tokens = extracted.prompt_tokens;
    }
    return out;
  }

  private recordAttemptUsage(usage: UsageTotals, strict: boolean): void {
    if (strict) {
      this.usage.recordExact(
        usage.input_tokens,
        usage.output_tokens,
        usage.cached_tokens,
        usage.cache_write_tokens,
        usage.prompt_tokens,
      );
      return;
    }
    this.usage.record(
      usage.input_tokens,
      usage.output_tokens,
      usage.cached_tokens,
      usage.cache_write_tokens,
      usage.prompt_tokens,
    );
  }

  /**
   * One stderr diagnostic per timed-out attempt that will be retried, capped
   * at `MAX_TIMEOUT_WARNINGS` per instance so a stubbornly slow endpoint
   * cannot flood the log. `attempt` is the zero-based index of the failure,
   * so the next try is `attempt + 2` of `retries + 1`.
   */
  private warnTimeout(attempt: number): void {
    if (this.timeoutWarnings >= MAX_TIMEOUT_WARNINGS) return;
    this.timeoutWarnings += 1;
    this.onWarning(
      `[warn] provider attempt timed out after ${this.timeout}s; ` +
        `retrying (attempt ${attempt + 2}/${this.retries + 1}) — ` +
        "consider --timeout for slow models",
    );
  }

  /**
   * True when a response advertises a Server-Sent Events stream. The parser is
   * chosen from this header: an SSE body must be consumed incrementally (deltas
   * are the point), so the streaming path never pre-reads it.
   */
  private isEventStream(response: Response): boolean {
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    return contentType.includes("text/event-stream");
  }

  /**
   * Non-streaming fallback for a streamed attempt whose endpoint ignored
   * `stream: true` and answered with a normal JSON completion (the repo's
   * scripted browser-E2E server and some OpenAI-compatible gateways do).
   * Returns the parsed body exactly as the non-streaming path would (the
   * adapter then parses it normally) and emits no deltas: streaming is
   * observational. A body that is not valid JSON fails loudly — the existing
   * retry/error classification decides what happens next — instead of silently
   * degrading to an empty reply.
   */
  private async readJsonCompletion(response: Response): Promise<unknown> {
    const text = await response.text();
    const parsed = parseJson(text);
    if (parsed === undefined) {
      const preview = text.replace(/\s+/g, " ").trim().slice(0, 200);
      throw new Error(
        `non-SSE response from ${this.requestUrl()} is not a JSON completion: ${preview}`,
      );
    }
    return parsed;
  }

  /**
   * Consume a successful streaming response: split SSE frames, hand each to
   * the adapter, stop at `[DONE]` or when the adapter reports completion, and
   * return the adapter's non-streaming-shaped result. Runs INSIDE the attempt
   * timer, so the per-attempt timeout bounds the whole stream — a stalled
   * stream aborts the controller and surfaces as a retryable timeout.
   *
   * Two sinks can be active: text deltas accumulate in `state.text` and go to
   * `onDelta`; thinking deltas accumulate in `state.thinking` (never in the
   * result) and go to `onThinkingDelta`. A missing sink simply skips delivery;
   * a throwing sink is swallowed: streaming is observational.
   *
   * Non-SSE fallback: when the response advertises SSE but the body is a plain
   * JSON completion (never an SSE frame — some gateways mislabel it), the
   * buffered body is parsed and returned like a non-streaming response. An
   * empty or non-JSON no-frame stream keeps the historical empty result; a
   * normal SSE stream (frames seen) is untouched. The whole body is bounded
   * by `MAX_STREAM_BYTES`: past the cap the attempt fails as a retryable
   * transport error instead of accumulating without limit.
   */
  private async consumeStream(response: Response, options?: ChatOptions): Promise<unknown> {
    const body = response.body;
    if (body === null) {
      throw new Error(`stream from ${this.streamUrl()} carried no body`);
    }
    const reader = body.getReader();
    const decoder = new TextDecoder();
    const state = this.newStreamState();
    const onText = options?.onDelta;
    const onThinking = options?.onThinkingDelta;
    const emit = (delta: string, kind: ChatDeltaKind = "text"): void => {
      if (!delta) return;
      if (kind === "thinking") state.thinking += delta;
      else state.text += delta;
      const sink = kind === "thinking" ? onThinking : onText;
      if (sink === undefined) return;
      try {
        sink(delta);
      } catch {
        // a broken delta consumer never breaks the completion
      }
    };
    let finished = false;
    /** SSE frames handed to the adapter so far (DONE excluded). */
    let framesSeen = 0;
    /** Body bytes consumed so far; bounded by MAX_STREAM_BYTES. */
    let bytesSeen = 0;
    /** Body text seen before the first frame, for the JSON fallback; bounded. */
    let unframed = "";
    let unframedOverflow = false;
    const rememberUnframed = (chunk: string): void => {
      if (framesSeen > 0 || chunk === "") return;
      if (unframed.length + chunk.length > MAX_JSON_FALLBACK_CHARS) {
        unframedOverflow = true;
        return;
      }
      unframed += chunk;
    };
    const dispatch = (block: string): void => {
      if (finished) return;
      const frame = parseSseFrame(block);
      if (frame === null) return;
      if (frame.data.trim() === "[DONE]") {
        finished = true;
        return;
      }
      framesSeen += 1;
      finished = this.streamEvent(state, frame, emit);
    };
    try {
      let buffer = "";
      while (!finished) {
        const { value, done } = await reader.read();
        if (done) break;
        bytesSeen += value.byteLength;
        if (bytesSeen > MAX_STREAM_BYTES) {
          // A stream that outgrows the byte cap is a transport anomaly: the
          // reader is cancelled by the finally below and the wording matches
          // the registry's transport rules (retryable).
          throw new Error(
            `stream from ${this.streamUrl()} exceeded the ${MAX_STREAM_BYTES}-byte cap`,
          );
        }
        const chunk = decoder.decode(value, { stream: true });
        buffer += chunk;
        rememberUnframed(chunk);
        let boundary = nextSseBoundary(buffer);
        while (boundary !== null && !finished) {
          const block = buffer.slice(0, boundary.start);
          buffer = buffer.slice(boundary.end);
          dispatch(block);
          boundary = nextSseBoundary(buffer);
        }
      }
      const tail = decoder.decode();
      buffer += tail;
      rememberUnframed(tail);
      if (!finished && buffer.trim() !== "") dispatch(buffer);
    } catch (err) {
      throw attachErrorUsage(err, this.streamUsage(state, options?.strictUsage === true));
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    // A response that advertised SSE but carried a plain JSON completion never
    // produced a frame; recover it as a non-streaming response. Empty/garbage
    // no-frame streams keep the historical (empty) result.
    if (!finished && framesSeen === 0 && !unframedOverflow) {
      const parsed = parseJson(unframed.trim());
      if (parsed !== undefined) return parsed;
    }
    return this.streamResult(state);
  }

  /** One bounded HTTP attempt; rejects with ProviderHttpError / ProviderAbortError / timeouts. */
  private async attempt(
    messages: ChatMessage[],
    tools: Tool[] | undefined,
    signal?: AbortSignal,
    options?: ChatOptions,
  ): Promise<unknown> {
    const streaming = options?.onDelta !== undefined || options?.onThinkingDelta !== undefined;
    const url = streaming ? this.streamUrl() : this.requestUrl();
    // Defense in depth at the credential boundary: request construction must
    // remain on the configured origin before any adapter attaches its key.
    // Validate and build the request before allocating the timer/listeners so
    // every later throw is covered by the attempt's finally block.
    assertRequestOrigin(this.baseUrl, url, "provider request");
    const headers = this.requestHeaders();
    const body = this.requestBody(messages, tools);
    if (streaming) {
      headers.Accept = "text/event-stream";
      Object.assign(body, this.streamBodyExtras());
    }
    const controller = new AbortController();
    const cancel = (): void => controller.abort();
    if (signal?.aborted || this.runSignal?.aborted) cancel();
    signal?.addEventListener("abort", cancel, { once: true });
    this.runSignal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(cancel, this.timeout * 1000);
    try {
      const response = await this.fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
        ...(this.apiKey ? { redirect: "error" as const } : {}),
      });
      if (!response.ok) {
        const detail = await readBodyCapped(response, MAX_ERROR_BODY_BYTES);
        const described = this.describeError(
          response.status,
          detail,
          response.statusText,
        );
        const { message, overflow } = described;
        const clipped = clipErrorDetail(message);
        const parsed = parseJson(detail);
        const responseUsage =
          parsed !== null && typeof parsed === "object" &&
          ("usage" in parsed || "usageMetadata" in parsed)
            ? parsed
            : undefined;
        if (overflow) throw new ProviderContextOverflowError(response.status, clipped, responseUsage);
        const { retryable, reason } = classifyProviderErrorContext({
          status: response.status,
          message: clipped,
          headers: response.headers,
        });
        // A provider-requested delay can arrive in a header or in the body
        // (Google's 429 `RetryInfo.retryDelay`). The header is the explicit
        // transport-level hint and wins; the body hint is the fallback when no
        // header carries one, so both feed the same exact-wait path.
        const retryAfterSeconds =
          retryAfterSecondsFromHeaders(response.headers) ?? described.retryAfterSeconds;
        throw new ProviderHttpError(
          response.status,
          clipped,
          retryable,
          reason,
          retryable ? retryAfterSeconds : undefined,
          responseUsage,
        );
      }
      if (!streaming) return (await response.json()) as unknown;
      // Streaming requested but the endpoint answered with a normal JSON
      // completion (content-type not SSE): accept it like the non-streaming
      // path for this attempt, emitting no deltas. The fixture/server E2E
      // compatibility fallback — see the class/module docs.
      if (!this.isEventStream(response)) return await this.readJsonCompletion(response);
      return await this.consumeStream(response, options);
    } catch (err) {
      const usage = attachedErrorUsage(err);
      if (signal?.aborted || this.runSignal?.aborted) {
        throw new ProviderAbortError(undefined, usage);
      }
      if (controller.signal.aborted) {
        throw new ProviderTimeoutError(
          `request to ${url} timed out after ${this.timeout}s`,
          usage,
        );
      }
      // A dropped/broken stream is a transport failure: wrap it with the
      // underlying cause so the registry's transport rules classify it, while
      // retaining any usage reported before the stream broke.
      if (streaming && !(err instanceof ProviderHttpError)) {
        throw attachErrorUsage(
          new Error(`stream from ${url} failed: ${describeFetchError(err)}`, { cause: err }),
          usage,
        );
      }
      throw err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      this.runSignal?.removeEventListener("abort", cancel);
    }
  }
}

/** Per-attempt OpenAI stream accumulator: usage chunk + tool-call fragments. */
interface OpenAIStreamState extends StreamState {
  /** Latest `usage` object seen on a chunk (the final one under include_usage). */
  usage?: unknown;
  /** Tool-call fragments keyed by `choices[0].delta.tool_calls[].index`. */
  toolCalls: Map<number, { id: string; name: string; arguments: string }>;
}

/**
 * OpenAI-compatible chat provider over raw `fetch` — no SDK, so attempts and
 * backoff are owned by `BaseHttpProvider`. Retryable failures:
 * connection/transport errors, per-attempt timeouts, HTTP 408/409/429 and 5xx;
 * other 4xx, quota/billing exhaustion and context overflow fail fast (mirrors
 * `build_responder`'s fail-fast validation spirit — retrying a 401 seven times
 * would only hammer a misconfigured endpoint). A retryable response's
 * `retry-after-ms` (`Retry-After` when absent) header replaces that attempt's
 * fixed backoff; the fallback exponential schedule carries 0–25% jitter.
 *
 * Streaming: `stream: true` plus `stream_options.include_usage: true`;
 * `choices[0].delta.content` is emitted as visible text,
 * `delta.reasoning_content`/`delta.reasoning` go to the thinking sink (never
 * into the reply), `data: [DONE]` ends the stream, and the final chunk's
 * `usage` populates the same counters as the non-streaming path. Tool-call
 * fragments are reassembled by `index`.
 */
export class OpenAICompatibleProvider extends BaseHttpProvider {
  async chat(
    messages: ChatMessage[],
    _responseKind = "message",
    signal?: AbortSignal,
    options?: ChatOptions,
  ): Promise<string> {
    const data = await this.complete(messages, undefined, signal, options);
    const content = (data as ChatCompletionJson).choices?.[0]?.message?.content;
    // Spec-valid: a refusal or tool-only reply may carry `content: null` on
    // the wire; chatWithTools has always tolerated it, so plain chat matches —
    // empty content, with reasoning/usage recorded exactly as before.
    if (content === null) return "";
    if (typeof content !== "string") {
      // Bounded: name what is wrong without dumping the whole response body.
      throw new Error(
        `unexpected response shape from ${this.requestUrl()}: choices[0].message.content is not a string`,
      );
    }
    return content;
  }

  async chatWithTools(
    messages: ChatMessage[],
    tools: Tool[],
    options: ToolChatOptions = {},
  ): Promise<ToolChatResponse> {
    const data = await this.complete(messages, tools, options.signal, options);
    const message = (data as ChatCompletionJson).choices?.[0]?.message;
    const content = message?.content;
    return {
      content: typeof content === "string" ? content : "",
      toolCalls: parseToolCalls((message as Record<string, unknown> | undefined)?.tool_calls),
    };
  }

  protected requestUrl(): string {
    return `${this.baseUrl}/chat/completions`;
  }

  protected requestHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      ...this.clientIdentityHeaders(),
      "Content-Type": "application/json",
    };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    return headers;
  }

  protected requestBody(
    messages: ChatMessage[],
    tools: Tool[] | undefined,
  ): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages: toWireMessages(messages),
      temperature: this.temperature,
    };
    // Only when configured: the OpenAI default stays the endpoint's own.
    if (this.maxTokens !== undefined) body.max_tokens = this.maxTokens;
    if (this.effort !== undefined) body.reasoning_effort = this.effort;
    if (tools && tools.length > 0) body.tools = toolDefinitions(tools);
    return body;
  }

  protected usageForData(data: unknown, strict = false): Omit<UsageTotals, "model_calls"> | undefined {
    const issue = openAIUsageIssue(data);
    this.noteUsageIssue(issue);
    if (!isRecord(data) || !("usage" in data)) return strict ? invalidUsageCounters(true) : undefined;
    if (strict && issue !== undefined) return invalidUsageCounters(true);
    return isRecord(data.usage) ? extractUsage(data, strict) : invalidUsageCounters(strict);
  }

  protected override streamUsage(
    state: StreamState,
    strict = false,
  ): Omit<UsageTotals, "model_calls"> | undefined {
    const stream = state as OpenAIStreamState;
    const usage = stream.usage;
    const issue =
      stream.usageInvalid === true || stream.usageSeen !== true || usage === undefined
        ? "missing or malformed streamed usage"
        : openAIUsageIssue({ usage });
    this.noteUsageIssue(issue);
    if (stream.usageInvalid === true || stream.usageSeen !== true) return invalidUsageCounters(strict);
    if (usage === undefined) return strict ? invalidUsageCounters(true) : undefined;
    if (strict && issue !== undefined) return invalidUsageCounters(true);
    return isRecord(usage) ? extractUsage({ usage }, strict) : invalidUsageCounters(strict);
  }

  protected override streamBodyExtras(): Record<string, unknown> {
    // include_usage asks for a final chunk with the same usage object the
    // non-streaming response carries.
    return { stream: true, stream_options: { include_usage: true } };
  }

  protected override newStreamState(): OpenAIStreamState {
    return { text: "", thinking: "", toolCalls: new Map() };
  }

  protected override streamEvent(
    state: StreamState,
    frame: SseFrame,
    emit: (delta: string, kind?: ChatDeltaKind) => void,
  ): boolean {
    const stream = state as OpenAIStreamState;
    const parsed = parseJson(frame.data);
    if (!isRecord(parsed)) return false;
    if ("usage" in parsed) {
      stream.usageSeen = true;
      if (isRecord(parsed.usage)) stream.usage = parsed.usage;
      else {
        stream.usageInvalid = true;
        this.noteUsageIssue("usage must be an object");
      }
    }
    const choice = Array.isArray(parsed.choices) && isRecord(parsed.choices[0])
      ? parsed.choices[0]
      : undefined;
    const delta = choice !== undefined && isRecord(choice.delta) ? choice.delta : undefined;
    if (delta === undefined) return false;
    if (typeof delta.content === "string" && delta.content) emit(delta.content);
    // Reasoning models expose the model's thinking on a side channel: DeepSeek
    // and compatible servers use `reasoning_content`, others use `reasoning`.
    // Both stay out of `content`/`streamResult` — thinking is observational.
    for (const field of ["reasoning_content", "reasoning"] as const) {
      const reasoning = delta[field];
      if (typeof reasoning === "string" && reasoning) emit(reasoning, "thinking");
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const raw of delta.tool_calls) {
        if (!isRecord(raw)) continue;
        const index = coerceInt(raw.index ?? 0);
        const entry = stream.toolCalls.get(index) ?? { id: "", name: "", arguments: "" };
        if (typeof raw.id === "string" && raw.id) entry.id = raw.id;
        const fn = isRecord(raw.function) ? raw.function : {};
        // OpenAI sends the full name in the first fragment; keep the first.
        if (typeof fn.name === "string" && fn.name && !entry.name) entry.name = fn.name;
        if (typeof fn.arguments === "string") entry.arguments += fn.arguments;
        stream.toolCalls.set(index, entry);
      }
    }
    return false;
  }

  protected override streamResult(state: StreamState): unknown {
    const stream = state as OpenAIStreamState;
    const calls = [...stream.toolCalls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, call], index) => ({
        id: call.id || `call-${index + 1}`,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      }));
    const message: Record<string, unknown> = { content: stream.text };
    if (calls.length > 0) message.tool_calls = calls;
    const data: Record<string, unknown> = { choices: [{ message }] };
    if (stream.usage !== undefined) data.usage = stream.usage;
    if (stream.usageSeen !== true) {
      stream.usageInvalid = true;
      this.noteUsageIssue("missing streamed usage");
    }
    return data;
  }
}

// ---------------------------------------------------------------------------
// Anthropic Messages API adapter (reference: pi-ai's anthropic-messages)
// ---------------------------------------------------------------------------

export const ANTHROPIC_VERSION = "2023-06-01";

/** Anthropic requires `max_tokens`; this is the cap when none is configured. */
export const DEFAULT_MAX_OUTPUT_TOKENS = 4096;

/**
 * Smallest `budget_tokens` the Messages API accepts for extended thinking; a
 * smaller configured budget is a configuration error, never silently raised.
 */
export const ANTHROPIC_MIN_THINKING_BUDGET = 1024;

/**
 * Output room the adapter keeps ABOVE an extended-thinking budget when the
 * configured `max_tokens` does not fit it. The API requires
 * `max_tokens > budget_tokens`, so the adapter raises its request cap to
 * `budget + headroom` and warns once (an operator's cap that already leaves
 * room — including a deliberately larger one — is sent untouched).
 */
export const ANTHROPIC_THINKING_MAX_TOKENS_HEADROOM = 1024;

const API_VERSION_SEGMENT = /\/v\d+(?:(?:alpha|beta)\d*)?$/i;

/**
 * The explicit prompt-cache breakpoint every Anthropic request carries. The
 * Messages API reuses a prompt prefix only when it is marked with
 * `cache_control`; `{type: "ephemeral"}` asks for the default 5-minute cache
 * and deliberately sends no `ttl` (long retention is a separate follow-up).
 *
 * Placement is deterministic, Anthropic-wire-only and documented here:
 * - the merged system prompt becomes ONE text block that carries the marker;
 * - the LAST tool definition carries it (the tool list is identical on every
 *   call in a run, so the cached prefix covers the tools too);
 * - the LAST content block of the newest user turn carries it — the plain
 *   transcript's task/repair turn, or the tool loop's `tool_result` turn — so
 *   each provider call re-marks the growing prefix it is about to send.
 *
 * That is at most three breakpoints, under the API's four-per-request cap.
 * The first call of a run writes the cache (billed at the cache-write premium;
 * `usage.cache_creation_input_tokens` is mapped to `cache_write_tokens`); the
 * 2nd..Nth calls in the same cooperation cycle read it and report
 * `usage.cache_read_input_tokens`, which the adapter maps to `cached_tokens`.
 * OpenAI-compatible and Google request bodies never see this field.
 */
const ANTHROPIC_CACHE_CONTROL = { type: "ephemeral" } as const;

/**
 * `baseUrl` plus a version segment when the caller did not already include
 * one: `https://api.anthropic.com` → `/v1/messages`, while an explicit
 * `…/v1` (or `…/v1beta`) base is used as-is.
 */
function versionedApiUrl(baseUrl: string, version: string, path: string): string {
  return `${baseUrl}${API_VERSION_SEGMENT.test(baseUrl) ? "" : `/${version}`}${path}`;
}

interface AnthropicContentBlock {
  type?: string;
  text?: string;
  thinking?: string;
  signature?: string;
  data?: string;
  id?: string;
  name?: string;
  input?: unknown;
}

/**
 * Our chat messages in the Messages API shape. The system prompt is merged
 * into one top-level `system` string (so it never rides in `messages`), sent by
 * `requestBody` as a single cached text block; assistant `toolCalls` become
 * `tool_use` blocks and tool results become `tool_result` blocks answering the
 * preceding `tool_use` turn.
 *
 * Extended thinking: an assistant turn's captured `thinkingBlocks` are echoed
 * back FIRST, verbatim (`{type: "thinking", thinking, signature}` or
 * `{type: "redacted_thinking", data}`), before the text and `tool_use` blocks —
 * the Messages API rejects a tool loop whose signed blocks were dropped or
 * altered. A thinking block WITHOUT a signature is the inverse hazard: the
 * API rejects an unsigned `thinking` block on the next request, so it is
 * dropped from replay (never echoed) and reported once through
 * `onUnsignedThinking`. The blocks are otherwise replayed exactly as received
 * (never re-sanitized or trimmed) and other adapters never look at them.
 */
function anthropicMessages(
  messages: ChatMessage[],
  onUnsignedThinking?: () => void,
): {
  system: string;
  messages: Array<Record<string, unknown>>;
} {
  const systemParts: string[] = [];
  const wire: Array<Record<string, unknown>> = [];
  let lastWasToolResult = false;

  for (const message of messages) {
    if (message.role === "system") {
      if (message.content) systemParts.push(message.content);
      continue;
    }
    if (message.role === "assistant") {
      const blocks: Array<Record<string, unknown>> = [];
      for (const thinking of message.thinkingBlocks ?? []) {
        if (thinking.redacted !== undefined) {
          blocks.push({ type: "redacted_thinking", data: thinking.redacted });
        } else {
          if (!thinking.signature) {
            // Echoing an unsigned thinking block fails the next request with
            // a 400; drop it and report honestly (the caller warns once).
            onUnsignedThinking?.();
            continue;
          }
          blocks.push({
            type: "thinking",
            thinking: thinking.text,
            signature: thinking.signature,
          });
        }
      }
      if (message.content) blocks.push({ type: "text", text: message.content });
      for (const call of message.toolCalls ?? []) {
        blocks.push({ type: "tool_use", id: call.id, name: call.name, input: call.args ?? {} });
      }
      if (blocks.length === 0) continue;
      wire.push({ role: "assistant", content: blocks });
      lastWasToolResult = false;
      continue;
    }
    if (message.role === "tool") {
      const block = {
        type: "tool_result",
        tool_use_id: message.toolCallId ?? "",
        content: message.content,
      };
      // Several results answering one tool_use turn stay one user message.
      if (lastWasToolResult) {
        (wire[wire.length - 1].content as Array<Record<string, unknown>>).push(block);
      } else {
        wire.push({ role: "user", content: [block] });
      }
      lastWasToolResult = true;
      continue;
    }
    wire.push({ role: "user", content: [{ type: "text", text: message.content }] });
    lastWasToolResult = false;
  }

  return { system: systemParts.join("\n\n"), messages: wire };
}

/**
 * Put the prompt-cache breakpoint on the newest conversation turn: the last
 * content block of the last user message in the wire array. A plain transcript
 * ends with the user task turn and a tool loop ends with the user turn carrying
 * the `tool_result` blocks, so both re-mark the prefix the API should cache.
 * Assistant turns never get the marker (no request in this harness ends on
 * one), which keeps the placement deterministic.
 */
function markAnthropicCacheBreakpoint(wire: Array<Record<string, unknown>>): void {
  for (let index = wire.length - 1; index >= 0; index -= 1) {
    const message = wire[index]!;
    if (message.role !== "user" || !Array.isArray(message.content)) continue;
    const blocks = message.content as Array<Record<string, unknown>>;
    const last = blocks[blocks.length - 1];
    if (last) last.cache_control = ANTHROPIC_CACHE_CONTROL;
    return;
  }
}

/**
 * `Tool` definitions in the Messages API shape (`input_schema`), with the
 * prompt-cache breakpoint on the LAST definition: tools precede the system and
 * conversation blocks, so one marker caches the whole stable tool prefix while
 * the API's breakpoint budget stays under its four-per-request cap.
 */
function anthropicToolDefinitions(tools: Tool[]): unknown[] {
  return tools.map((tool, index) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
    ...(index === tools.length - 1 ? { cache_control: ANTHROPIC_CACHE_CONTROL } : {}),
  }));
}

function anthropicCompletion(data: unknown, url: string): ToolChatResponse {
  const blocks = (data as { content?: unknown } | null)?.content;
  if (!Array.isArray(blocks)) {
    throw new Error(`unexpected response shape from ${url}: ${JSON.stringify(data)}`);
  }
  const texts: string[] = [];
  const toolCalls: ToolCall[] = [];
  const thinkingBlocks: ThinkingBlock[] = [];
  for (const raw of blocks) {
    if (!isRecord(raw)) continue;
    const block = raw as AnthropicContentBlock;
    if (block.type === "text" && typeof block.text === "string") {
      texts.push(block.text);
    } else if (block.type === "tool_use") {
      const args = isRecord(block.input) ? block.input : {};
      toolCalls.push({
        id: String(block.id ?? `call-${toolCalls.length + 1}`),
        name: String(block.name ?? ""),
        args,
      });
    } else if (block.type === "thinking" && typeof block.thinking === "string") {
      // Signed reasoning replay metadata, never part of the reply content.
      thinkingBlocks.push({ text: block.thinking, signature: String(block.signature ?? "") });
    } else if (block.type === "redacted_thinking" && typeof block.data === "string") {
      thinkingBlocks.push({ text: "", signature: "", redacted: block.data });
    }
  }
  return thinkingBlocks.length > 0
    ? { content: texts.join(""), toolCalls, thinkingBlocks }
    : { content: texts.join(""), toolCalls };
}

/**
 * Anthropic usage → our counters. `input_tokens` counts only uncached prompt
 * tokens: cache reads come back separately in `cache_read_input_tokens`
 * (mapped to `cached_tokens`, a hit) and cache writes in
 * `cache_creation_input_tokens` (mapped to `cache_write_tokens`, billed at
 * the write premium — a write is never a hit). Total prompt tokens for cost
 * purposes are the three summed. An absent server-side cache report maps to
 * 0 — honest accounting never invents cache activity from a request that
 * merely carried a breakpoint.
 */
function anthropicUsage(data: unknown, strict = false): Omit<UsageTotals, "model_calls"> {
  const usage = isRecord(data) && isRecord(data.usage) ? data.usage : {};
  const input = usageCounter(usage.input_tokens, strict);
  const cached = usageCounter(usage.cache_read_input_tokens, strict);
  const written = usageCounter(usage.cache_creation_input_tokens, strict);
  return {
    input_tokens: input,
    output_tokens: usageCounter(usage.output_tokens, strict),
    cached_tokens: cached,
    cache_write_tokens: written,
    // Anthropic's input_tokens is uncached only; the prompt total is all three.
    prompt_tokens: input + cached + written,
  };
}

/**
 * One Anthropic content block being assembled from the stream. `thinking`
 * blocks hold extended-reasoning text: it is reported through the thinking
 * sink and never appears in the returned content text, while its signature is
 * kept for verbatim replay on the next tool-loop request.
 */
interface AnthropicStreamBlock {
  type: "text" | "tool_use" | "thinking";
  text: string;
  /** Accumulated `input_json_delta.partial_json` fragments (tool_use only). */
  json: string;
  id: string;
  name: string;
  /** Accumulated `signature_delta.signature` (thinking blocks only). */
  signature: string;
  /** Encrypted payload of a `redacted_thinking` start block, when present. */
  redacted: string;
}

/** Per-attempt Anthropic stream accumulator. */
interface AnthropicStreamState extends StreamState {
  /** Merged `usage` objects from message_start + message_delta. */
  usage: Record<string, unknown>;
  /** Content blocks keyed by `index`. */
  blocks: Map<number, AnthropicStreamBlock>;
}

/**
 * Anthropic Messages API provider over raw `fetch`. Errors carry the
 * provider's `error.type` label so the registry can classify body-level
 * verdicts (`overloaded_error` retryable, `authentication_error` fatal) even
 * when a proxy reports an unexpected HTTP status.
 *
 * Streaming: `stream: true`; `content_block_delta` text deltas are emitted as
 * they arrive (`thinking_delta` blocks go to the thinking sink and never into
 * the returned content), `message_delta.usage.output_tokens` completes the
 * usage `message_start` began, `message_stop` ends the stream. `tool_use`
 * blocks reassemble from `content_block_start` + `input_json_delta` fragments,
 * and extended-thinking blocks keep their `signature_delta` so the harness can
 * echo them verbatim on the next tool-loop request.
 *
 * Extended thinking (`ProviderConfig.thinkingBudgetTokens`): the request gains
 * `thinking: {type: "enabled", budget_tokens: N}`. The Messages API requires
 * `max_tokens > budget_tokens`; when the configured cap does not leave room the
 * adapter raises the request cap to `budget + ANTHROPIC_THINKING_MAX_TOKENS_HEADROOM`
 * and warns once (an explicit larger cap is sent untouched). The API also
 * rejects temperature/top_p while thinking is enabled, so `temperature` is
 * omitted on those requests (its default 1 applies). Unset sends no `thinking`
 * field: the option is the only wire difference it adds (both bodies carry the
 * prompt-cache markers described below), and no other adapter reads the field.
 *
 * Prompt caching: every request carries up to three `cache_control:
 * {type: "ephemeral"}` breakpoints (last system block, last tool definition,
 * newest-turn block — see `ANTHROPIC_CACHE_CONTROL`) so the repeated prefix of
 * a cooperation cycle is served from Anthropic's prompt cache on the 2nd..Nth
 * call. The marker set is deterministic and additive: it is the one deliberate
 * change to the pre-caching Anthropic wire body, and no other adapter family
 * sees it. `cache_read_input_tokens` is mapped to `cached_tokens` and
 * `cache_creation_input_tokens` to `cache_write_tokens` (writes are never
 * counted as hits); usage display shows the cache portions only when the
 * provider actually reported them.
 */
export class AnthropicProvider extends BaseHttpProvider {
  readonly maxTokens: number;
  /** Worst-case output cap actually sent on the wire, including thinking headroom. */
  readonly maxOutputTokens: number;
  /** Effective extended-thinking budget; undefined = thinking not requested. */
  readonly thinkingBudgetTokens?: number;
  private thinkingCapWarned = false;
  private unsignedThinkingWarned = false;

  constructor(cfg: ModelProviderConfig) {
    super(cfg);
    this.maxTokens = Math.max(1, Math.trunc(cfg.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS));
    const requested = cfg.thinkingBudgetTokens;
    const mapped = cfg.effort === undefined ? undefined : effortThinkingBudget(cfg.effort);
    const budget = requested !== undefined ? requested : mapped;
    const normalized =
      budget !== undefined && Number.isFinite(budget) && budget > 0
        ? Math.trunc(budget)
        : undefined;
    if (normalized !== undefined && normalized < ANTHROPIC_MIN_THINKING_BUDGET) {
      throw new Error(
        `thinking budget ${normalized} is below the Anthropic minimum ` +
          `${ANTHROPIC_MIN_THINKING_BUDGET} tokens (--thinking-budget <n>)`,
      );
    }
    this.thinkingBudgetTokens = normalized;
    this.maxOutputTokens =
      normalized !== undefined && normalized >= this.maxTokens
        ? normalized + ANTHROPIC_THINKING_MAX_TOKENS_HEADROOM
        : this.maxTokens;
  }

  /**
   * The `max_tokens` the next request sends. With extended thinking enabled the
   * API requires `max_tokens > budget_tokens`: a cap that does not leave room is
   * raised to `budget + headroom` and reported once through the provider's
   * warning sink (honest, not silent); a suitable cap is sent untouched.
   */
  private requestMaxTokens(): number {
    const budget = this.thinkingBudgetTokens;
    if (this.maxOutputTokens === this.maxTokens) return this.maxTokens;
    if (!this.thinkingCapWarned) {
      this.thinkingCapWarned = true;
      this.onWarning(
        `[warn] thinking budget ${budget} needs max_tokens greater than it; ` +
          `sending max_tokens ${this.maxOutputTokens} (raise --max-tokens to choose the cap)`,
      );
    }
    return this.maxOutputTokens;
  }

  /**
   * One stderr diagnostic per provider for thinking blocks dropped from
   * replay because the provider never signed them (echoing one fails the next
   * request with a 400). Honest, not silent — and capped so a stubborn
   * endpoint cannot flood the log.
   */
  private warnUnsignedThinking(): void {
    if (this.unsignedThinkingWarned) return;
    this.unsignedThinkingWarned = true;
    this.onWarning(
      "[warn] dropping an unsigned Anthropic thinking block from replay; " +
        "the provider did not sign it, so echoing it would fail the next request",
    );
  }

  async chat(
    messages: ChatMessage[],
    _responseKind = "message",
    signal?: AbortSignal,
    options?: ChatOptions,
  ): Promise<string> {
    const data = await this.complete(messages, undefined, signal, options);
    return anthropicCompletion(data, this.requestUrl()).content;
  }

  async chatWithTools(
    messages: ChatMessage[],
    tools: Tool[],
    options: ToolChatOptions = {},
  ): Promise<ToolChatResponse> {
    const data = await this.complete(messages, tools, options.signal, options);
    return anthropicCompletion(data, this.requestUrl());
  }

  protected requestUrl(): string {
    return versionedApiUrl(this.baseUrl, "v1", "/messages");
  }

  protected override streamBodyExtras(): Record<string, unknown> {
    return { stream: true };
  }

  protected override newStreamState(): AnthropicStreamState {
    return { text: "", thinking: "", usage: {}, blocks: new Map() };
  }

  protected override streamEvent(
    state: StreamState,
    frame: SseFrame,
    emit: (delta: string, kind?: ChatDeltaKind) => void,
  ): boolean {
    const stream = state as AnthropicStreamState;
    const parsed = parseJson(frame.data);
    if (!isRecord(parsed)) return false;
    const type = typeof parsed.type === "string" ? parsed.type : frame.event;
    if (type === "error") {
      const error = isRecord(parsed.error) ? parsed.error : {};
      const label = typeof error.type === "string" ? error.type : "stream_error";
      const text = typeof error.message === "string" ? error.message : frame.data;
      // Match the registry's Anthropic transient wording (no HTTP status
      // exists mid-stream, so the status group is optional there):
      // overloaded_error / rate_limit_error / api_error classify retryable,
      // anything else falls through to the remaining registry rules.
      throw new Error(`Anthropic API error (${label}): ${text}`);
    }
    if (type === "message_start") {
      const message = isRecord(parsed.message) ? parsed.message : {};
      stream.usageSeen = true;
      if (isRecord(message.usage)) Object.assign(stream.usage, message.usage);
      else {
        stream.usageInvalid = true;
        this.noteUsageIssue("message_start.usage must be an object");
      }
      return false;
    }
    if (type === "content_block_start") {
      const index = coerceInt(parsed.index);
      const block = isRecord(parsed.content_block) ? parsed.content_block : {};
      // `thinking` blocks carry extended reasoning: they start no reply text
      // and are only reported through thinking_delta below, while their
      // signature is kept for verbatim replay.
      const blockType =
        block.type === "tool_use"
          ? "tool_use"
          : block.type === "thinking" || block.type === "redacted_thinking"
            ? "thinking"
            : "text";
      const started: AnthropicStreamBlock = {
        type: blockType,
        text:
          typeof block.text === "string"
            ? block.text
            : typeof block.thinking === "string"
              ? block.thinking
              : "",
        json: "",
        id: typeof block.id === "string" ? block.id : "",
        name: typeof block.name === "string" ? block.name : "",
        signature: typeof block.signature === "string" ? block.signature : "",
        // A redacted block arrives whole at start: its encrypted payload is
        // opaque and must be echoed back verbatim, never parsed.
        redacted:
          block.type === "redacted_thinking" && typeof block.data === "string"
            ? block.data
            : "",
      };
      if (started.type === "text" && started.text) emit(started.text);
      stream.blocks.set(index, started);
      return false;
    }
    if (type === "content_block_delta") {
      const index = coerceInt(parsed.index);
      const delta = isRecord(parsed.delta) ? parsed.delta : {};
      const block = stream.blocks.get(index) ?? {
        type: "text" as const,
        text: "",
        json: "",
        id: "",
        name: "",
        signature: "",
        redacted: "",
      };
      if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
        block.type = "thinking";
        // Thinking is reported to the thinking sink only; its text is ALSO
        // accumulated on the block so `streamResult` can hand the signed block
        // to `anthropicCompletion` for tool-loop passback. It never joins the
        // returned reply content.
        if (delta.thinking) {
          block.text += delta.thinking;
          emit(delta.thinking, "thinking");
        }
      } else if (delta.type === "signature_delta" && typeof delta.signature === "string") {
        // Opaque replay metadata: accumulated (never emitted as text) so the
        // next tool-loop request can echo the signed block verbatim.
        block.type = "thinking";
        block.signature += delta.signature;
      } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
        block.json += delta.partial_json;
      } else if (typeof delta.text === "string") {
        block.type = "text";
        block.text += delta.text;
        emit(delta.text);
      }
      stream.blocks.set(index, block);
      return false;
    }
    if (type === "message_delta") {
      stream.usageSeen = true;
      if (isRecord(parsed.usage)) Object.assign(stream.usage, parsed.usage);
      else {
        stream.usageInvalid = true;
        this.noteUsageIssue("message_delta.usage must be an object");
      }
      return false;
    }
    return type === "message_stop";
  }

  protected override streamResult(state: StreamState): unknown {
    const stream = state as AnthropicStreamState;
    const content: Array<Record<string, unknown>> = [];
    for (const [, block] of [...stream.blocks.entries()].sort(([a], [b]) => a - b)) {
      if (block.type === "tool_use") {
        const parsed = parseJson(block.json);
        content.push({
          type: "tool_use",
          id: block.id,
          name: block.name,
          input: isRecord(parsed) ? parsed : {},
        });
      } else if (block.type === "thinking") {
        // Signed reasoning: its text never joins the reply, but the assembled
        // response carries it in the same shape the non-streaming API uses, so
        // `anthropicCompletion` exposes the block for tool-loop passback.
        if (block.redacted) {
          content.push({ type: "redacted_thinking", data: block.redacted });
        } else if (block.text || block.signature) {
          content.push({
            type: "thinking",
            thinking: block.text,
            signature: block.signature,
          });
        }
      } else if (block.text) {
        content.push({ type: "text", text: block.text });
      }
    }
    if (content.length === 0 && stream.text) content.push({ type: "text", text: stream.text });
    if (stream.usageSeen !== true) {
      stream.usageInvalid = true;
      this.noteUsageIssue("missing streamed usage");
    }
    return { content, usage: stream.usage };
  }

  protected requestHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      ...this.clientIdentityHeaders(),
      "Content-Type": "application/json",
      "anthropic-version": ANTHROPIC_VERSION,
    };
    if (this.apiKey) headers["x-api-key"] = this.apiKey;
    return headers;
  }

  protected requestBody(
    messages: ChatMessage[],
    tools: Tool[] | undefined,
  ): Record<string, unknown> {
    const { system, messages: wire } = anthropicMessages(messages, () =>
      this.warnUnsignedThinking(),
    );
    // Explicit prompt caching (see ANTHROPIC_CACHE_CONTROL): mark the newest
    // conversation turn on every attempt, streaming included — requestBody is
    // shared by both wire paths.
    markAnthropicCacheBreakpoint(wire);
    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: this.requestMaxTokens(),
      messages: wire,
    };
    if (system) {
      // The merged system prompt is the first stable prefix block; an empty or
      // absent system prompt sends no `system` field at all (never an empty
      // block) and simply leaves the tool/turn breakpoints.
      body.system = [{ type: "text", text: system, cache_control: ANTHROPIC_CACHE_CONTROL }];
    }
    // Extended thinking: the Messages API does not accept temperature/top_p
    // when thinking is enabled (its default temperature 1 applies), so the
    // field is omitted then. Without thinking the body is the same minus the
    // `thinking` field; the prompt-cache markers are unaffected either way.
    if (this.thinkingBudgetTokens === undefined && Number.isFinite(this.temperature)) {
      body.temperature = this.temperature;
    }
    if (tools && tools.length > 0) body.tools = anthropicToolDefinitions(tools);
    if (this.thinkingBudgetTokens !== undefined) {
      // Extended thinking: the only field the option adds (the prompt-cache
      // markers are unaffected). Absent = no `thinking` field at all.
      body.thinking = { type: "enabled", budget_tokens: this.thinkingBudgetTokens };
    }
    return body;
  }

  protected usageForData(data: unknown, strict = false): Omit<UsageTotals, "model_calls"> | undefined {
    const issue = anthropicUsageIssue(data);
    this.noteUsageIssue(issue);
    if (!isRecord(data) || !("usage" in data)) return strict ? invalidUsageCounters(true) : undefined;
    if (strict && issue !== undefined) return invalidUsageCounters(true);
    return isRecord(data.usage) ? anthropicUsage(data, strict) : invalidUsageCounters(strict);
  }

  protected override streamUsage(
    state: StreamState,
    strict = false,
  ): Omit<UsageTotals, "model_calls"> | undefined {
    const stream = state as AnthropicStreamState;
    const usage = stream.usage;
    const issue =
      stream.usageInvalid === true || stream.usageSeen !== true
        ? "missing or malformed streamed usage"
        : anthropicUsageIssue({ usage });
    this.noteUsageIssue(issue);
    if (stream.usageInvalid === true || stream.usageSeen !== true) return invalidUsageCounters(strict);
    if (strict && issue !== undefined) return invalidUsageCounters(true);
    return Object.keys(usage).length === 0 ? undefined : anthropicUsage({ usage }, strict);
  }

  protected describeError(status: number, detail: string, statusText: string): ProviderErrorDetail {
    const parsed = parseJson(detail);
    const error = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : undefined;
    const type = typeof error?.type === "string" ? error.type : "";
    const text =
      typeof error?.message === "string" && error.message ? error.message : detail || statusText;
    const message = `Anthropic API error ${status}${type ? ` (${type})` : ""}: ${text}`;
    const overflow =
      type === "request_too_large" ||
      type === "context_length_exceeded" ||
      isContextOverflowError(status, text) ||
      isContextOverflowMessage(detail);
    return { message, overflow };
  }
}

// ---------------------------------------------------------------------------
// Google Gemini (Generative Language) adapter (reference: pi-ai's google-shared)
// ---------------------------------------------------------------------------

interface GooglePart {
  text?: string;
  thought?: boolean;
  functionCall?: { id?: string; name?: string; args?: unknown };
}

/**
 * Our chat messages in Gemini `contents` shape. System messages merge into
 * `systemInstruction`; assistant turns become `role: "model"` with
 * `functionCall` parts; tool results become `functionResponse` parts in a
 * user turn (named after the call they answer, recovered from the preceding
 * assistant turn since our transcript only carries the call id).
 */
function googleContents(messages: ChatMessage[]): {
  system: string;
  contents: Array<Record<string, unknown>>;
} {
  const systemParts: string[] = [];
  const contents: Array<Record<string, unknown>> = [];
  const toolNames = new Map<string, string>();

  for (const message of messages) {
    if (message.role === "system") {
      if (message.content) systemParts.push(message.content);
      continue;
    }
    if (message.role === "assistant") {
      const parts: Array<Record<string, unknown>> = [];
      if (message.content) parts.push({ text: message.content });
      for (const call of message.toolCalls ?? []) {
        toolNames.set(call.id, call.name);
        parts.push({ functionCall: { name: call.name, args: call.args ?? {} } });
      }
      if (parts.length > 0) contents.push({ role: "model", parts });
      continue;
    }
    if (message.role === "tool") {
      const part = {
        functionResponse: {
          name: toolNames.get(message.toolCallId ?? "") ?? "",
          response: { output: message.content },
        },
      };
      const last = contents[contents.length - 1];
      const lastParts = Array.isArray(last?.parts)
        ? (last.parts as Array<Record<string, unknown>>)
        : undefined;
      if (last?.role === "user" && lastParts?.some((p) => isRecord(p.functionResponse))) {
        lastParts.push(part);
      } else {
        contents.push({ role: "user", parts: [part] });
      }
      continue;
    }
    contents.push({ role: "user", parts: [{ text: message.content }] });
  }

  return { system: systemParts.join("\n\n"), contents };
}

/**
 * Gemini's `function_declarations` parameters accept only the fields of the
 * API's `Schema` object. Tool parameter schemas coming from the harness or
 * plugins are ordinary JSON Schema and may carry keywords the proto rejects
 * (`additionalProperties` is the observed 400; `$schema`/`$ref` are equally
 * undefined there). Whitelist-keep the schema shape — only keys are dropped,
 * never restructured or reordered — so a plugin or MCP schema can never break
 * the whole request. The proto's constraint keywords (`anyOf`, `pattern`,
 * `minLength`/`maxLength`, `minimum`/`maximum`) are kept verbatim; values
 * always pass through unchanged. OpenAI-compatible and Anthropic paths send
 * `tool.parameters` untouched.
 */
const GEMINI_SCHEMA_KEYS = new Set([
  "type",
  "format",
  "description",
  "nullable",
  "enum",
  "anyOf",
  "pattern",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "maxItems",
  "minItems",
  "properties",
  "required",
  "items",
]);

function geminiSafeSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(geminiSafeSchema);
  if (!isRecord(schema)) return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (!GEMINI_SCHEMA_KEYS.has(key)) continue;
    out[key] = key === "properties" && isRecord(value)
      ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, geminiSafeSchema(v)]))
      : geminiSafeSchema(value);
  }
  return out;
}

/** `Tool` definitions as Gemini `functionDeclarations`. */
function googleToolDefinitions(tools: Tool[]): unknown[] {
  return [
    {
      functionDeclarations: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: geminiSafeSchema(tool.parameters),
      })),
    },
  ];
}

function googleCompletion(data: unknown, url: string): ToolChatResponse {
  const candidates = (data as { candidates?: unknown } | null)?.candidates;
  const parts =
    Array.isArray(candidates) && candidates.length > 0
      ? (candidates[0] as { content?: { parts?: unknown } } | null)?.content?.parts
      : undefined;
  if (!Array.isArray(candidates) || candidates.length === 0 || !Array.isArray(parts)) {
    // A blocked prompt is a deliberate provider refusal, not a malformed
    // payload: Gemini answers it with `promptFeedback.blockReason` and no
    // candidate content, so surface the reason instead of the shape error.
    const feedback = (data as { promptFeedback?: unknown } | null)?.promptFeedback;
    const blockReason =
      isRecord(feedback) && typeof feedback.blockReason === "string" ? feedback.blockReason : "";
    if (blockReason) throw new ProviderBlockedError(blockReason, url);
    throw new Error(`unexpected response shape from ${url}: ${JSON.stringify(data)}`);
  }
  const texts: string[] = [];
  const toolCalls: ToolCall[] = [];
  for (const raw of parts) {
    if (!isRecord(raw)) continue;
    const part = raw as GooglePart;
    // `thought` parts are the model's reasoning, not visible reply text.
    if (typeof part.text === "string" && part.thought !== true) texts.push(part.text);
    const call = part.functionCall;
    if (isRecord(call)) {
      const args = isRecord(call.args) ? call.args : {};
      toolCalls.push({
        id: String(call.id ?? `call-${toolCalls.length + 1}`),
        name: String(call.name ?? ""),
        args,
      });
    }
  }
  return { content: texts.join(""), toolCalls };
}

/**
 * Gemini usage → our counters. `promptTokenCount` includes cached content, so
 * the cached count is subtracted to keep `input_tokens` uncached (as in
 * pi-ai); thought tokens count as output.
 *
 * `cache_write_tokens` stays 0: Gemini reports cached-content READS
 * (`cachedContentTokenCount`) but no per-token cache-write counter — explicit
 * context caching is billed as storage per token-hour, not a write fee, and
 * implicit caching has no write charge — so there is no clear equivalent to
 * map, and none is guessed.
 */
function googleUsage(data: unknown, strict = false): Omit<UsageTotals, "model_calls"> {
  const meta = isRecord(data) && isRecord(data.usageMetadata) ? data.usageMetadata : {};
  const prompt = usageCounter(meta.promptTokenCount, strict);
  const cached = usageCounter(meta.cachedContentTokenCount, strict);
  return {
    input_tokens: strict ? prompt - cached : Math.max(0, prompt - cached),
    output_tokens:
      usageCounter(meta.candidatesTokenCount, strict) + usageCounter(meta.thoughtsTokenCount, strict),
    cached_tokens: cached,
    cache_write_tokens: 0,
    // Gemini's promptTokenCount already includes the cached content.
    prompt_tokens: prompt,
  };
}

/** Per-attempt Gemini stream accumulator. */
interface GoogleStreamState extends StreamState {
  /** Latest `usageMetadata` chunk (Gemini sends cumulative counts). */
  usageMetadata?: unknown;
  toolCalls: ToolCall[];
}

/**
 * Google Gemini API provider over raw `fetch`. The model name may be bare
 * (`gemini-2.5-pro`) or prefixed with `models/`. Errors carry `error.status`
 * (`RESOURCE_EXHAUSTED`, `INVALID_ARGUMENT`, …) so the registry can map
 * body-level verdicts, and `MAX_TOKENS` / token-count bodies are treated as
 * context overflow.
 *
 * Streaming switches the method to `:streamGenerateContent?alt=sse` (auth
 * stays the `x-goog-api-key` header, so no `key=` query is needed): each
 * chunk's non-thought `parts[].text` is emitted as visible text while
 * `thought: true` parts go to the thinking sink (never into the reply),
 * `usageMetadata` is taken from the latest chunk, and the last chunk's
 * `finishReason` is informational only — the HTTP stream's end terminates it.
 */
export class GoogleProvider extends BaseHttpProvider {
  readonly maxTokens?: number;

  constructor(cfg: ModelProviderConfig) {
    super(cfg);
    this.maxTokens =
      cfg.maxTokens !== undefined && Number.isFinite(cfg.maxTokens) && cfg.maxTokens > 0
        ? Math.trunc(cfg.maxTokens)
        : undefined;
  }

  async chat(
    messages: ChatMessage[],
    _responseKind = "message",
    signal?: AbortSignal,
    options?: ChatOptions,
  ): Promise<string> {
    const data = await this.complete(messages, undefined, signal, options);
    return googleCompletion(data, this.requestUrl()).content;
  }

  async chatWithTools(
    messages: ChatMessage[],
    tools: Tool[],
    options: ToolChatOptions = {},
  ): Promise<ToolChatResponse> {
    const data = await this.complete(messages, tools, options.signal, options);
    return googleCompletion(data, this.requestUrl());
  }

  protected requestUrl(): string {
    const model = this.model.replace(/^models\//, "");
    return versionedApiUrl(
      this.baseUrl,
      "v1beta",
      `/models/${encodeURIComponent(model)}:generateContent`,
    );
  }

  protected override streamUrl(): string {
    const model = this.model.replace(/^models\//, "");
    return versionedApiUrl(
      this.baseUrl,
      "v1beta",
      `/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
    );
  }

  protected override newStreamState(): GoogleStreamState {
    return { text: "", thinking: "", toolCalls: [] };
  }

  protected override streamEvent(
    state: StreamState,
    frame: SseFrame,
    emit: (delta: string, kind?: ChatDeltaKind) => void,
  ): boolean {
    const stream = state as GoogleStreamState;
    const parsed = parseJson(frame.data);
    if (!isRecord(parsed)) return false;
    if ("usageMetadata" in parsed) {
      stream.usageSeen = true;
      if (isRecord(parsed.usageMetadata)) stream.usageMetadata = parsed.usageMetadata;
      else {
        stream.usageInvalid = true;
        this.noteUsageIssue("usageMetadata must be an object");
      }
    }
    const candidates = parsed.candidates;
    if (!Array.isArray(candidates) || !isRecord(candidates[0])) return false;
    const content = candidates[0].content;
    const parts = isRecord(content) ? content.parts : undefined;
    if (!Array.isArray(parts)) return false;
    for (const raw of parts) {
      if (!isRecord(raw)) continue;
      const part = raw as GooglePart;
      if (typeof part.text === "string" && part.text) {
        // `thought: true` parts are the model's reasoning: reported to the
        // thinking sink and never visible reply text.
        if (part.thought === true) emit(part.text, "thinking");
        else emit(part.text);
      }
      if (isRecord(part.functionCall)) {
        stream.toolCalls.push({
          id: String(part.functionCall.id ?? `call-${stream.toolCalls.length + 1}`),
          name: String(part.functionCall.name ?? ""),
          args: isRecord(part.functionCall.args) ? part.functionCall.args : {},
        });
      }
    }
    return false;
  }

  protected override streamResult(state: StreamState): unknown {
    const stream = state as GoogleStreamState;
    const parts: Array<Record<string, unknown>> = [];
    if (stream.text) parts.push({ text: stream.text });
    for (const call of stream.toolCalls) {
      parts.push({ functionCall: { name: call.name, args: call.args } });
    }
    const data: Record<string, unknown> = { candidates: [{ content: { parts } }] };
    if (stream.usageMetadata !== undefined) data.usageMetadata = stream.usageMetadata;
    if (stream.usageSeen !== true) {
      stream.usageInvalid = true;
      this.noteUsageIssue("missing streamed usage");
    }
    return data;
  }

  protected requestHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      ...this.clientIdentityHeaders(),
      "Content-Type": "application/json",
    };
    if (this.apiKey) headers["x-goog-api-key"] = this.apiKey;
    return headers;
  }

  protected requestBody(
    messages: ChatMessage[],
    tools: Tool[] | undefined,
  ): Record<string, unknown> {
    const { system, contents } = googleContents(messages);
    const body: Record<string, unknown> = { contents };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    const generationConfig: Record<string, unknown> = {};
    if (Number.isFinite(this.temperature)) generationConfig.temperature = this.temperature;
    if (this.maxTokens !== undefined) generationConfig.maxOutputTokens = this.maxTokens;
    if (this.effort !== undefined) {
      const budget = effortThinkingBudget(this.effort);
      if (budget !== undefined) generationConfig.thinkingConfig = { thinkingBudget: budget };
    }
    if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig;
    if (tools && tools.length > 0) body.tools = googleToolDefinitions(tools);
    return body;
  }

  protected usageForData(data: unknown, strict = false): Omit<UsageTotals, "model_calls"> | undefined {
    const issue = googleUsageIssue(data);
    this.noteUsageIssue(issue);
    if (!isRecord(data) || !("usageMetadata" in data)) {
      return strict ? invalidUsageCounters(true) : undefined;
    }
    if (strict && issue !== undefined) return invalidUsageCounters(true);
    return isRecord(data.usageMetadata)
      ? googleUsage(data, strict)
      : invalidUsageCounters(strict);
  }

  protected override streamUsage(
    state: StreamState,
    strict = false,
  ): Omit<UsageTotals, "model_calls"> | undefined {
    const stream = state as GoogleStreamState;
    const usage = stream.usageMetadata;
    const issue =
      stream.usageInvalid === true || stream.usageSeen !== true || usage === undefined
        ? "missing or malformed streamed usage"
        : googleUsageIssue({ usageMetadata: usage });
    this.noteUsageIssue(issue);
    if (stream.usageInvalid === true || stream.usageSeen !== true) return invalidUsageCounters(strict);
    if (usage === undefined) return strict ? invalidUsageCounters(true) : undefined;
    if (strict && issue !== undefined) return invalidUsageCounters(true);
    return isRecord(usage)
      ? googleUsage({ usageMetadata: usage }, strict)
      : invalidUsageCounters(strict);
  }

  protected describeError(status: number, detail: string, statusText: string): ProviderErrorDetail {
    const parsed = parseJson(detail);
    const error = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : undefined;
    const code = typeof error?.status === "string" ? error.status : "";
    const text =
      typeof error?.message === "string" && error.message ? error.message : detail || statusText;
    const message = `Google API error ${status}${code ? ` (${code})` : ""}: ${text}`;
    const overflow =
      isContextOverflowError(status, text) ||
      /exceeds the maximum number of tokens/i.test(text) ||
      /\bMAX_TOKENS\b/.test(detail);
    // Gemini's quota 429 puts its reopening delay in `error.details[]`
    // (`RetryInfo.retryDelay`) instead of a header; surface it so the retry
    // loop can honor it like a `Retry-After` header (which still wins when
    // present — see ProviderErrorDetail.retryAfterSeconds).
    const retryAfterSeconds = googleRetryInfoSeconds(error);
    return retryAfterSeconds === undefined
      ? { message, overflow }
      : { message, overflow, retryAfterSeconds };
  }
}

function clip(text: string, limit = 120): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length <= limit ? collapsed : collapsed.slice(0, limit - 1) + "…";
}

/**
 * One scripted step for MockProvider's tool-calling mode: either a tool call
 * the model "makes" or a plain-text reply. Steps are consumed in order by
 * `chatWithTools`; when the script runs out the mock answers with its
 * deterministic payload (like `chat`). Mirrors the scripted fake chat models
 * the Python graph tests use, so work-mode tool loops are testable offline.
 */
export type MockScriptStep =
  | { tool: string; args: Record<string, unknown> }
  | { text: string };

/** Chunk size MockProvider uses to fake a token stream (no wire involved). */
export const MOCK_DELTA_CHARS = 24;

/**
 * Deterministic fake reasoning text. MockProvider streams this through
 * `ChatOptions.onThinkingDelta` (chunked like `MOCK_DELTA_CHARS`) before its
 * visible reply, when a thinking sink is present. It is never part of the
 * returned reply/payload.
 */
export const MOCK_REASONING =
  "Think it through: read the request, pick the structured reply shape and keep the answer grounded.";

/** Deliver `text` as fixed-size deltas when a sink is present; else a no-op. */
export function emitMockDeltas(text: string, onDelta?: (delta: string) => void): void {
  if (onDelta === undefined) return;
  for (let at = 0; at < text.length; at += MOCK_DELTA_CHARS) {
    onDelta(text.slice(at, at + MOCK_DELTA_CHARS));
  }
}

/**
 * Deliver the deterministic mock reasoning as thinking deltas, when a
 * thinking sink is present. Like `emitMockDeltas`, a call without the sink is
 * a no-op, so the pre-thinking MockProvider behavior is byte-identical.
 */
export function emitMockThinking(onThinkingDelta?: (delta: string) => void): void {
  if (onThinkingDelta === undefined) return;
  for (let at = 0; at < MOCK_REASONING.length; at += MOCK_DELTA_CHARS) {
    onThinkingDelta(MOCK_REASONING.slice(at, at + MOCK_DELTA_CHARS));
  }
}

export class MockProvider implements Provider {
  readonly usage = new UsageTracker();
  private readonly steps: MockScriptStep[];
  private stepCounter = 0;

  constructor(steps: MockScriptStep[] = []) {
    this.steps = [...steps];
  }

  /** The run's usage so far; merge with other roles' snapshots for a run total. */
  usageSnapshot(): UsageTotals {
    return this.usage.snapshot();
  }

  async chat(
    messages: ChatMessage[],
    responseKind = "message",
    _signal?: AbortSignal,
    options?: ChatOptions,
  ): Promise<string> {
    this.usage.record(...MOCK_USAGE);
    const text = messages.length > 0 ? String(messages[messages.length - 1].content ?? "") : "";
    const payload = this.buildPayload(text, responseKind || "message");
    // Deterministic fake reasoning first (only when a thinking sink is set),
    // then the visible reply deltas — the pre-thinking behavior without a sink.
    emitMockThinking(options?.onThinkingDelta);
    emitMockDeltas(payload, options?.onDelta);
    return payload;
  }

  async chatWithTools(
    messages: ChatMessage[],
    _tools: Tool[],
    options: ToolChatOptions = {},
  ): Promise<ToolChatResponse> {
    this.usage.record(...MOCK_USAGE);
    // Every scripted completion reasons first, including a tool-call step, so
    // a streamed tool loop carries thinking deltas before the call/text.
    emitMockThinking(options.onThinkingDelta);
    const step = this.steps.shift();
    if (step && "tool" in step) {
      this.stepCounter += 1;
      return {
        content: "",
        toolCalls: [{ id: `call-${this.stepCounter}`, name: step.tool, args: step.args }],
      };
    }
    if (step) {
      emitMockDeltas(step.text, options.onDelta);
      return { content: step.text, toolCalls: [] };
    }
    const text = messages.length > 0 ? String(messages[messages.length - 1].content ?? "") : "";
    const payload = this.buildPayload(text, options.responseKind || "message");
    emitMockDeltas(payload, options.onDelta);
    return { content: payload, toolCalls: [] };
  }

  private buildPayload(text: string, kind: string): string {
    const task = extractTask(text);
    const quoted = task ? clip(task) : "(no task)";

    let payload: Record<string, unknown>;
    if (kind === "consult") {
      payload = {
        task: quoted,
        ask: `What is the best way to solve the task: «${quoted}»?`,
        expect: "proposal",
        deadline_hint: "within the day",
      };
    } else if (kind === "delegation") {
      payload = {
        work: `Do part of the task: «${quoted}»`,
        acceptance: ["done", "checked against the criteria"],
        return: "deliverable",
        notes: "",
      };
    } else if (kind === "proposal") {
      payload = {
        title: `Plan for «${quoted}»`,
        answer: `For the task «${quoted}» I propose a step-by-step plan: first clarify the goals, then choose the approach, then implement and verify.`,
        rationale: "A step-by-step approach reduces risk and gives checkpoints.",
        risks: ["Incomplete requirements", "Shifting priorities"],
        confidence: 0.7,
        asks: ["Can we clarify the priorities?", "Are additional resources needed?"],
      };
    } else if (kind === "deliverable") {
      payload = {
        result: `Part of the task «${quoted}» is done: a prototype is written and a test is added.`,
        artifacts: ["proto.py", "test_proto.py"],
        notes: "Checked against the senior's criteria.",
        confidence: 0.8,
      };
    } else if (kind === "review") {
      const verdict = this.reviewVerdict(text);
      payload = {
        verdict,
        notes:
          verdict === "accept"
            ? "The proposal meets the criteria."
            : "Needs rework: add clarifications and a check.",
        points: verdict === "accept" ? [] : ["Collapse the details"],
      };
    } else if (kind === "decision") {
      payload = {
        decision: `Final decision on «${quoted}»: accept the junior's proposal with amendments, execute step by step and verify each step.`,
        rationale: "The senior took the junior's advice on step-by-step execution into account and checked it against the criteria.",
        confidence: 0.82,
        dissent: null,
        accepted_proposals: [`Plan for «${quoted}»`],
      };
    } else {
      payload = { text: quoted };
    }

    return JSON.stringify(payload);
  }

  private reviewVerdict(transcript: string): "accept" | "revise" {
    for (const needle of [
      '"verdict": "revise"',
      '"verdict":"revise"',
      '"verdict": "reject"',
      '"verdict":"reject"',
    ]) {
      if (transcript.includes(needle)) return "revise";
    }
    return "accept";
  }
}

export function buildProvider(cfg: ProviderConfig, role: string): Provider {
  if (cfg.provider === "mock") return new MockProvider();
  if (cfg.provider === "openai") {
    const model = cfg.model ?? (role === "senior" ? cfg.seniorModel : cfg.juniorModel);
    const common: ModelProviderConfig = { ...cfg, model, retries: cfg.retries ?? 6 };
    const kind = resolveProviderKind(cfg, role);
    if (kind === "anthropic") return new AnthropicProvider(common);
    if (kind === "google") return new GoogleProvider(common);
    if (kind === "openai-compatible") return new OpenAICompatibleProvider(common);
    throw new Error(`unknown provider kind: ${kind} (use ${PROVIDER_KIND_HINT})`);
  }
  throw new Error(`unknown provider: ${cfg.provider}`);
}
