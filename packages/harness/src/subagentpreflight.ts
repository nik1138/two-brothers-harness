/**
 * Deterministic, provider-neutral preflight for an isolated helper subagent.
 *
 * The canonical payload is JSON with stable object-key ordering. It carries
 * every model-facing text/schema/replay field, but never tool functions or
 * prompt bodies in diagnostics. JavaScript string length intentionally counts
 * UTF-16 code units, matching the rest of the child runtime's char budgets.
 */
import type { ChatMessage, ToolCall } from "./context.ts";
import { estimateTokens } from "./compaction.ts";
import type { ThinkingBlock, Tool, ToolChatResponse } from "./provider.ts";

/** One delegated task is bounded; the model gets a clear error over the cap. */
export const SUBAGENT_MAX_TASK_CHARS = 4_000;
/** Canonical child payload cap (system/messages/tools/replay metadata). */
export const SUBAGENT_CONTEXT_MAX_CHARS = 80_000;
/** Existing per-tool-result cap, enforced before a result enters the context. */
export const SUBAGENT_TOOL_RESULT_MAX_CHARS = 4_000;
/** Finite fan-out bound for one model response. */
export const SUBAGENT_MAX_TOOL_CALLS_PER_RESPONSE = 16;
/** Minimum token headroom when a context window is known. */
export const SUBAGENT_MIN_RESERVE_TOKENS = 2_000;
/** Extra headroom above a known extended-thinking budget. */
export const SUBAGENT_THINKING_RESERVE_TOKENS = 1_024;

export type SubagentPreflightStage = "initial" | "dispatch" | "response";
export type SubagentPreflightUnit = "utf16_chars" | "tokens" | "count";

/** Body-free, bounded diagnostic attached to a normal failed child result. */
export interface SubagentPreflightMetadata {
  code: string;
  stage: SubagentPreflightStage;
  source: string;
  measured: number;
  limit: number;
  unit: SubagentPreflightUnit;
}

export interface SubagentPreflightContext {
  task: unknown;
  systemPrompt: unknown;
  tools: unknown;
  /** Omitted on the initial check; the helper builds system + task turns. */
  messages?: unknown;
  contextWindow?: number;
  maxTokens?: number;
  thinkingBudgetTokens?: number;
  stage?: SubagentPreflightStage;
}

export interface SubagentResponsePreflightContext
  extends Omit<SubagentPreflightContext, "messages" | "stage"> {
  messages: unknown;
  /** The dispatch path determines the exact provider response shape. */
  expectedResponse?: "text" | "tools";
}

export type SubagentPreflightResult =
  | { ok: true; chars: number; tokens: number }
  | { ok: false; preflight: SubagentPreflightMetadata };

export type SubagentResponsePreflightResult =
  | {
      ok: true;
      response: string | ToolChatResponse;
      chars: number;
      tokens: number;
    }
  | { ok: false; preflight: SubagentPreflightMetadata };

class PreflightRejection extends Error {
  readonly preflight: SubagentPreflightMetadata;

  constructor(preflight: SubagentPreflightMetadata) {
    super(preflight.code);
    this.preflight = preflight;
  }
}

function reject(
  code: string,
  stage: SubagentPreflightStage,
  source: string,
  measured: number,
  limit: number,
  unit: SubagentPreflightUnit,
): never {
  throw new PreflightRejection({ code, stage, source, measured, limit, unit });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isStage(value: unknown): value is SubagentPreflightStage {
  return value === "initial" || value === "dispatch" || value === "response";
}

function safeStage(value: unknown): SubagentPreflightStage {
  try {
    return isStage(value) ? value : "initial";
  } catch {
    return "initial";
  }
}

/** Strict JSON value normalization with sorted keys and cycle rejection. */
function canonicalize(value: unknown, stack = new Set<object>()): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("non-finite JSON number");
    return value;
  }
  if (typeof value !== "object") throw new Error("non-JSON value");
  if (stack.has(value)) throw new Error("cyclic JSON value");
  stack.add(value);
  try {
    if (Array.isArray(value)) {
      // Array.from visits holes as undefined, which is not valid JSON input.
      return Array.from(value, (entry) => canonicalize(entry, stack));
    }
    if (!isPlainRecord(value)) throw new Error("non-plain JSON object");
    if (Object.getOwnPropertySymbols(value).length > 0) throw new Error("symbol key");
    // A null prototype preserves an own "__proto__" JSON key instead of
    // invoking Object.prototype's legacy setter and silently dropping it.
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(value).sort()) {
      out[key] = canonicalize(value[key], stack);
    }
    return out;
  } finally {
    stack.delete(value);
  }
}

function normalizeTools(value: unknown, stage: SubagentPreflightStage): Tool[] {
  if (!Array.isArray(value)) reject("invalid_tools", stage, "tools", 0, 1, "count");
  const names = new Set<string>();
  return Array.from(value, (raw) => {
    if (!isPlainRecord(raw)) reject("invalid_tools", stage, "tools", 0, 1, "count");
    if (typeof raw.name !== "string" || raw.name.trim() === "") {
      reject("invalid_tools", stage, "tools", 0, 1, "count");
    }
    if (names.has(raw.name)) reject("invalid_tools", stage, "tools", 0, 1, "count");
    names.add(raw.name);
    if (typeof raw.description !== "string" || typeof raw.execute !== "function") {
      reject("invalid_tools", stage, "tools", 0, 1, "count");
    }
    if (!isPlainRecord(raw.parameters)) {
      reject("invalid_tools", stage, "tools", 0, 1, "count");
    }
    let parameters: Record<string, unknown>;
    try {
      parameters = canonicalize(raw.parameters) as Record<string, unknown>;
    } catch {
      reject("invalid_tools", stage, "tools", 0, 1, "count");
    }
    return {
      name: raw.name,
      description: raw.description,
      parameters,
      execute: raw.execute as Tool["execute"],
    };
  });
}

function normalizeToolCalls(value: unknown, stage: SubagentPreflightStage): ToolCall[] {
  if (!Array.isArray(value)) {
    reject("invalid_tool_call", stage, "tool_call", 0, 1, "count");
  }
  if (value.length > SUBAGENT_MAX_TOOL_CALLS_PER_RESPONSE) {
    reject(
      "too_many_tool_calls",
      stage,
      "tool_call",
      value.length,
      SUBAGENT_MAX_TOOL_CALLS_PER_RESPONSE,
      "count",
    );
  }
  const ids = new Set<string>();
  return Array.from(value, (raw) => {
    if (!isPlainRecord(raw)) {
      reject("invalid_tool_call", stage, "tool_call", 0, 1, "count");
    }
    if (
      typeof raw.id !== "string" ||
      raw.id.trim() === "" ||
      typeof raw.name !== "string" ||
      raw.name.trim() === "" ||
      !isPlainRecord(raw.args)
    ) {
      reject("invalid_tool_call", stage, "tool_call", 0, 1, "count");
    }
    if (ids.has(raw.id)) {
      reject("invalid_tool_call", stage, "tool_call", 0, 1, "count");
    }
    ids.add(raw.id);
    let args: Record<string, unknown>;
    try {
      args = canonicalize(raw.args) as Record<string, unknown>;
    } catch {
      reject("invalid_tool_call", stage, "tool_call", 0, 1, "count");
    }
    return { id: raw.id, name: raw.name, args };
  });
}

function normalizeThinkingBlocks(
  value: unknown,
  stage: SubagentPreflightStage,
): ThinkingBlock[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    reject("invalid_thinking", stage, "thinking", 0, 1, "count");
  }
  return Array.from(value, (raw) => {
    if (
      !isPlainRecord(raw) ||
      typeof raw.text !== "string" ||
      typeof raw.signature !== "string" ||
      (raw.redacted !== undefined && typeof raw.redacted !== "string")
    ) {
      reject("invalid_thinking", stage, "thinking", 0, 1, "count");
    }
    return {
      text: raw.text,
      signature: raw.signature,
      ...(raw.redacted !== undefined ? { redacted: raw.redacted } : {}),
    };
  });
}

function normalizeMessages(
  value: unknown,
  task: string,
  systemPrompt: string,
  stage: SubagentPreflightStage,
): ChatMessage[] {
  if (!Array.isArray(value) || value.length === 0) {
    reject("invalid_messages", stage, "messages", 0, 1, "count");
  }
  let systemSeen = false;
  const messages = Array.from(value, (raw, index) => {
    if (!isPlainRecord(raw) || typeof raw.content !== "string") {
      reject("invalid_messages", stage, "messages", 0, 1, "count");
    }
    const role = raw.role;
    if (role !== "system" && role !== "user" && role !== "assistant" && role !== "tool") {
      reject("invalid_messages", stage, "messages", 0, 1, "count");
    }
    if (role === "system") {
      if (index !== 0 || systemSeen || raw.content !== systemPrompt) {
        reject("invalid_messages", stage, "system", raw.content.length, 1, "count");
      }
      systemSeen = true;
    }
    if (role === "user" && raw.content.trim() === "") {
      reject("invalid_messages", stage, "followup", 0, 1, "utf16_chars");
    }
    const message: ChatMessage = { role, content: raw.content };
    if (raw.toolCalls !== undefined) {
      if (role !== "assistant") {
        reject("invalid_messages", stage, "tool_call", 0, 1, "count");
      }
      message.toolCalls = normalizeToolCalls(raw.toolCalls, stage);
    }
    if (raw.thinkingBlocks !== undefined) {
      if (role !== "assistant") {
        reject("invalid_messages", stage, "thinking", 0, 1, "count");
      }
      const thinkingBlocks = normalizeThinkingBlocks(raw.thinkingBlocks, stage);
      if (thinkingBlocks !== undefined) message.thinkingBlocks = thinkingBlocks;
    }
    if (role === "tool") {
      if (typeof raw.toolCallId !== "string" || raw.toolCallId.trim() === "") {
        reject("invalid_messages", stage, "tool_result", 0, 1, "count");
      }
      if (raw.content.length > SUBAGENT_TOOL_RESULT_MAX_CHARS) {
        reject(
          "tool_result_too_large",
          stage,
          "tool_result",
          raw.content.length,
          SUBAGENT_TOOL_RESULT_MAX_CHARS,
          "utf16_chars",
        );
      }
      message.toolCallId = raw.toolCallId;
    } else if (raw.toolCallId !== undefined) {
      reject("invalid_messages", stage, "tool_result", 0, 1, "count");
    }
    return message;
  });
  if (!systemSeen) {
    reject("invalid_messages", stage, "system", 0, 1, "count");
  }
  // Supplying messages means supplying the complete isolated child context.
  // Pin the initial task turn so a caller cannot omit it from accounting.
  if (
    messages.length < 2 ||
    messages[1]!.role !== "user" ||
    messages[1]!.content !== `Task from the Senior:\n${task}`
  ) {
    reject("invalid_messages", stage, "task", 0, 1, "count");
  }
  return messages;
}

function positive(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  const integer = Math.trunc(value);
  return integer > 0 ? integer : undefined;
}

/** Helper endpoint -> role endpoint -> run config; absence stays unknown. */
export function resolveSubagentContextWindow(
  helperEndpoint: unknown,
  roleEndpoint: unknown,
  configWindow: unknown,
): number | undefined {
  return positive(helperEndpoint) ?? positive(roleEndpoint) ?? positive(configWindow);
}

function sourceForMessage(message: ChatMessage): string {
  if (message.role === "system") return "system";
  if (message.role === "tool") return "tool_result";
  if (message.role === "user") {
    return message.content.startsWith("Follow-up from ") ? "followup" : "task";
  }
  return "assistant";
}

function largestSource(sizes: Record<string, number>): string {
  let source = "context";
  let largest = -1;
  for (const [name, size] of Object.entries(sizes)) {
    if (size > largest) {
      source = name;
      largest = size;
    }
  }
  return source;
}

function preflightContext(input: SubagentPreflightContext): SubagentPreflightResult {
  const stage = input.stage ?? "initial";
  if (!isStage(stage)) reject("invalid_payload", "initial", "context", 0, 1, "count");
  if (typeof input.task !== "string" || input.task.trim() === "") {
    reject(
      "invalid_task",
      stage,
      "task",
      typeof input.task === "string" ? input.task.trim().length : 0,
      1,
      "utf16_chars",
    );
  }
  if (input.task.length > SUBAGENT_MAX_TASK_CHARS) {
    reject(
      "task_too_large",
      stage,
      "task",
      input.task.length,
      SUBAGENT_MAX_TASK_CHARS,
      "utf16_chars",
    );
  }
  if (typeof input.systemPrompt !== "string" || input.systemPrompt.trim() === "") {
    reject(
      "invalid_system_prompt",
      stage,
      "system",
      typeof input.systemPrompt === "string" ? input.systemPrompt.trim().length : 0,
      1,
      "utf16_chars",
    );
  }
  const tools = normalizeTools(input.tools, stage);
  const rawMessages =
    input.messages === undefined
      ? [
          { role: "system", content: input.systemPrompt },
          { role: "user", content: `Task from the Senior:\n${input.task}` },
        ]
      : input.messages;
  const messages = normalizeMessages(rawMessages, input.task, input.systemPrompt, stage);
  const canonical = JSON.stringify({ messages, tools });
  const chars = canonical.length;
  if (chars > SUBAGENT_CONTEXT_MAX_CHARS) {
    const sizes: Record<string, number> = { context: 0 };
    for (const message of messages) {
      const source = sourceForMessage(message);
      sizes[source] = (sizes[source] ?? 0) + JSON.stringify(message).length;
      if (message.role === "assistant" && message.toolCalls !== undefined) {
        sizes.tool_call = (sizes.tool_call ?? 0) + JSON.stringify(message.toolCalls).length;
      }
      if (message.role === "assistant" && message.thinkingBlocks !== undefined) {
        sizes.thinking = (sizes.thinking ?? 0) + JSON.stringify(message.thinkingBlocks).length;
      }
    }
    sizes.tools = JSON.stringify(tools).length;
    reject(
      "context_too_large",
      stage,
      largestSource(sizes),
      chars,
      SUBAGENT_CONTEXT_MAX_CHARS,
      "utf16_chars",
    );
  }
  const tokens = estimateTokens(canonical);
  const contextWindow = positive(input.contextWindow);
  if (contextWindow !== undefined) {
    const thinkingBudget = positive(input.thinkingBudgetTokens);
    const reserve = Math.max(
      SUBAGENT_MIN_RESERVE_TOKENS,
      positive(input.maxTokens) ?? 0,
      thinkingBudget === undefined
        ? 0
        : thinkingBudget + SUBAGENT_THINKING_RESERVE_TOKENS,
    );
    const available = Math.max(0, contextWindow - reserve);
    if (tokens > available) {
      reject("context_window_exceeded", stage, "context", tokens, available, "tokens");
    }
  }
  return { ok: true, chars, tokens };
}

/** Pure synchronous validation of task, prompt, messages, tools and budgets. */
export function preflightSubagentContext(
  input: SubagentPreflightContext,
): SubagentPreflightResult {
  try {
    return preflightContext(input);
  } catch (exc) {
    if (exc instanceof PreflightRejection) return { ok: false, preflight: exc.preflight };
    return {
      ok: false,
      preflight: {
        code: "invalid_payload",
        stage: safeStage(input?.stage),
        source: "context",
        measured: 0,
        limit: 1,
        unit: "count",
      },
    };
  }
}

function normalizeResponse(
  value: unknown,
  expected: SubagentResponsePreflightContext["expectedResponse"],
): { response: string | ToolChatResponse; message: ChatMessage } {
  if (expected === "text" && typeof value !== "string") {
    reject("invalid_response", "response", "response", 0, 1, "count");
  }
  if (expected === "tools" && typeof value === "string") {
    reject("invalid_response", "response", "response", 0, 1, "count");
  }
  if (typeof value === "string") {
    return {
      response: value,
      message: { role: "assistant", content: value },
    };
  }
  if (!isPlainRecord(value) || typeof value.content !== "string") {
    reject("invalid_response", "response", "response", 0, 1, "count");
  }
  const toolCalls = normalizeToolCalls(value.toolCalls, "response");
  const thinkingBlocks = normalizeThinkingBlocks(value.thinkingBlocks, "response");
  const response: ToolChatResponse = {
    content: value.content,
    toolCalls,
    ...(thinkingBlocks !== undefined ? { thinkingBlocks } : {}),
  };
  return {
    response,
    message: {
      role: "assistant",
      content: response.content,
      toolCalls: response.toolCalls,
      ...(thinkingBlocks !== undefined ? { thinkingBlocks } : {}),
    },
  };
}

/**
 * Validate a custom provider's response and the would-be appended context
 * before the caller persists assistant data or executes a single tool.
 */
export function preflightSubagentResponse(
  value: unknown,
  context: SubagentResponsePreflightContext,
): SubagentResponsePreflightResult {
  try {
    if (
      context.expectedResponse !== undefined &&
      context.expectedResponse !== "text" &&
      context.expectedResponse !== "tools"
    ) {
      reject("invalid_response", "response", "response", 0, 1, "count");
    }
    const normalized = normalizeResponse(value, context.expectedResponse);
    const existing = preflightContext({ ...context, stage: "response" });
    if (!existing.ok) return existing;
    if (!Array.isArray(context.messages)) {
      reject("invalid_messages", "response", "messages", 0, 1, "count");
    }
    const candidate = preflightContext({
      ...context,
      messages: [...context.messages, normalized.message],
      stage: "response",
    });
    if (!candidate.ok) return candidate;
    return {
      ok: true,
      response: normalized.response,
      chars: candidate.chars,
      tokens: candidate.tokens,
    };
  } catch (exc) {
    if (exc instanceof PreflightRejection) return { ok: false, preflight: exc.preflight };
    return {
      ok: false,
      preflight: {
        code: "invalid_response",
        stage: "response",
        source: "response",
        measured: 0,
        limit: 1,
        unit: "count",
      },
    };
  }
}

/** Tolerant persisted-read normalizer: exactly six bounded, body-free fields. */
export function normalizeSubagentPreflight(
  value: unknown,
): SubagentPreflightMetadata | null {
  try {
    if (!isPlainRecord(value)) return null;
    if (
      typeof value.code !== "string" ||
      !/^[a-z0-9_]{1,64}$/.test(value.code) ||
      !isStage(value.stage) ||
      typeof value.source !== "string" ||
      !/^[a-z0-9_]{1,64}$/.test(value.source) ||
      !Number.isSafeInteger(value.measured) ||
      (value.measured as number) < 0 ||
      !Number.isSafeInteger(value.limit) ||
      (value.limit as number) < 0 ||
      (value.unit !== "utf16_chars" && value.unit !== "tokens" && value.unit !== "count")
    ) {
      return null;
    }
    return {
      code: value.code,
      stage: value.stage,
      source: value.source,
      measured: value.measured as number,
      limit: value.limit as number,
      unit: value.unit,
    };
  } catch {
    return null;
  }
}

/** One bounded error line; it never includes task/prompt/schema/response bodies. */
export function subagentPreflightError(preflight: SubagentPreflightMetadata): string {
  const bounded = normalizeSubagentPreflight(preflight);
  if (bounded === null) return "subagent preflight failed: invalid_payload (context, 0/1 count)";
  return `subagent preflight failed: ${bounded.code} (${bounded.source}, ${bounded.measured}/${bounded.limit} ${bounded.unit})`;
}
