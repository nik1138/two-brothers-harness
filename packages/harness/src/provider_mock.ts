import { extractTask } from "./context.ts";
import type { ChatMessage } from "./context.ts";
import { UsageTracker, type UsageTotals } from "./provider_usage.ts";
import type { ChatOptions, Provider, Tool, ToolChatOptions, ToolChatResponse } from "./provider.ts";

// deterministic offline usage reported by MockProvider per call
// (mirrors MOCK_USAGE = (10, 5, 0) in responders.py)
const MOCK_USAGE: readonly [number, number, number] = [10, 5, 0];

function clip(text: string, limit = 120): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length <= limit ? collapsed : collapsed.slice(0, limit - 1) + "…";
}

/** True when a consult task is an internal JSON tool-call payload. */
function isToolCallConsultTask(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed.startsWith("{")) return false;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as Record<string, unknown>).tool === "string"
    );
  } catch {
    // Rendered transcripts clip long payloads, so the JSON may end in "…".
    return /^\{\s*"tool"\s*:\s*"[^"]+"/.test(trimmed);
  }
}

/**
 * Recover the current task from a rendered transcript. Both mocks use the same
 * event-line scan: the last genuine task message or non-tool consult wins.
 * Tool-call consults, repair notes and operator steers are not tasks.
 */
function taskFromTranscript(text: string): string {
  const marker = "\nContext events:\n";
  const markerAt = text.indexOf(marker);
  if (markerAt === -1) return extractTask(text);
  let task = "";
  const pattern = /^\[(\d+)\] \[([^\]]+) -> ([^\]]+)\] ([a-z_]+): (.+)$/;
  for (const line of text.slice(markerAt + marker.length).split("\n")) {
    const match = pattern.exec(line);
    if (match === null) continue;
    const from = match[2];
    const kind = match[4];
    if (!((from === "user" && kind === "message") || kind === "consult")) continue;
    try {
      const payload = JSON.parse(match[5]) as Record<string, unknown>;
      const value = kind === "consult" ? payload.task : payload.text;
      if (typeof value !== "string") continue;
      if (
        from === "user" &&
        (value.includes("[[REPAIR_REQUEST]]") || value.startsWith("[[OPERATOR STEER]] "))
      ) continue;
      if (kind === "consult" && isToolCallConsultTask(value)) continue;
      task = value;
    } catch {
      // An unparseable payload keeps the previous task.
    }
  }
  return task || extractTask(text);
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
    const task = taskFromTranscript(text);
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
