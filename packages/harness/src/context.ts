/**
 * The shared, append-only context that both brothers see.
 * Mirrors the original prototype's context (removed 2026-11-04; see git
 * history) and PROTOCOL.md section 2.
 */
import type { Message } from "./protocol.ts";
import { createMessage, validateMessage } from "./protocol.ts";
import type { ThinkingBlock } from "./provider.ts";
import type { SessionStore } from "./session.ts";
import { sanitizeOutput } from "./output.ts";

const TASK_START = "[[TASK]]";
const TASK_END = "[[/TASK]]";

/** One tool call parsed from a model response (OpenAI `tool_calls` field). */
export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

/**
 * A message in a chat-model conversation. The harness renders contexts as
 * system+user pairs; tool-calling loops additionally build assistant
 * messages (carrying `toolCalls`) and tool result messages (carrying
 * `toolCallId`) — the OpenAI wire shape.
 *
 * `thinkingBlocks` is internal wire-replay metadata, never part of the shared
 * transcript or the protocol: the Anthropic adapter captures the signed
 * extended-thinking blocks of an assistant turn there, and the same adapter
 * echoes them verbatim on the next tool-loop request (Anthropic rejects a tool
 * loop whose assistant turns dropped their signatures). Other adapters ignore
 * it, and nothing renders or persists it.
 */
export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  /** Signed Anthropic extended-thinking blocks to echo on the assistant turn. */
  thinkingBlocks?: ThinkingBlock[];
}

export function isRolePrivateSkill(event: Message): boolean {
  return (
    event.from === "user" &&
    event.kind === "message" &&
    event.to !== "user" &&
    String(event.payload.text ?? "").startsWith("<skill-loaded")
  );
}

export function messageVisibleToRole(event: Message, role: string): boolean {
  if (!isRolePrivateSkill(event)) return true;
  return event.to === role;
}

export class SharedContext {
  events: Message[] = [];
  store: SessionStore | null;

  constructor(store: SessionStore | null = null) {
    this.store = store;
  }

  nextSeq(): number {
    return this.events.length + 1;
  }

  append(msg: Message): Message {
    const next: Message = { ...msg };
    if (!next.seq) next.seq = this.nextSeq();
    if (!next.v) next.v = 1;
    if (!next.ts) next.ts = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    const errors = validateMessage(next);
    if (errors.length > 0) {
      throw new Error(`invalid message appended to context: ${errors.join("; ")}`);
    }
    if (this.events.some((event) => event.id === next.id)) {
      throw new Error(`duplicate message id appended to context: ${next.id}`);
    }
    this.events.push(next);
    if (this.store !== null) this.store.append(next);
    return next;
  }

  makeAndAppend(fromRole: string, toRole: string, kind: string, payload: Record<string, unknown>): Message {
    return this.append(createMessage(this.nextSeq(), fromRole, toRole, kind, payload));
  }

  renderTranscript(role?: string): string {
    const taskLines: string[] = [];
    for (const event of this.events) {
      if (role !== undefined && !messageVisibleToRole(event, role)) continue;
      if (event.from === "user" && event.kind === "message") {
        taskLines.push(sanitizeOutput(String(event.payload.text ?? "")));
      }
    }
    const task = taskLines[0] ?? "";
    const lines = [TASK_START, task, TASK_END, "", "Context events:"];
    for (const event of this.events) {
      if (role !== undefined && !messageVisibleToRole(event, role)) continue;
      const payload = sanitizeOutput(JSON.stringify(event.payload));
      lines.push(`[${event.seq}] [${event.from} -> ${event.to}] ${event.kind}: ${payload}`);
    }
    return lines.join("\n");
  }

  renderForRole(role: string, systemPrompt: string): ChatMessage[] {
    const transcript = this.renderTranscript(role);
    return [
      { role: "system", content: systemPrompt },
      { role: "user", content: transcript },
    ];
  }

  renderForUser(): string {
    const lines = [this.renderTranscript(), "", "Exchange history:"];
    for (const event of this.events) {
      lines.push(`  [${event.seq}] ${event.from} -> ${event.to}: ${sanitizeOutput(JSON.stringify(event.payload))}`);
    }
    return lines.join("\n");
  }
}

export function extractTask(text: string): string {
  const start = text.indexOf(TASK_START);
  const end = text.indexOf(TASK_END);
  if (start !== -1 && end !== -1 && end > start) {
    return text.slice(start + TASK_START.length, end).trim();
  }
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed && trimmed !== TASK_START && trimmed !== TASK_END) return trimmed;
  }
  return "";
}
