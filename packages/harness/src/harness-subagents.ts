// Behavior-preserving extraction (BE-R1 first slice): subagent control-state
// helpers that were inlined in `harness.ts`. These are pure with respect to the
// harness instance — they only touch the `ChildControl` they are given — so
// they can live here with explicit dependencies instead of `this`.

import type { UsageTotals } from "./provider.ts";
import type {
  SubagentControlHandle,
  SubagentFollowUp,
  SubagentFollowUpFrom,
  SubagentFollowUpSendResult,
  SubagentPreflightMetadata,
  SubagentRole,
  SubagentStatus,
} from "./subagent.ts";
import {
  SUBAGENT_CONTEXT_MAX_CHARS,
  SUBAGENT_FOLLOWUP_QUEUE_MAX,
  SUBAGENT_FOLLOWUP_TEXT_MAX_CHARS,
  subagentFollowUpMessage,
} from "./subagent.ts";

/**
 * One live child's control state (the mutable half; `SubagentControlHandle` is
 * the read-only view the server registers). The child's own controller is
 * composed with the parent run signal: an interrupt aborts this child only,
 * while a parent stop still unwinds every child. `parentSignal` alone decides
 * whether the parent run unwinds.
 */
export interface ChildControl {
  id: string;
  runId: string | null;
  label: string;
  background: boolean;
  startedAt: number;
  /** The child's role/model, kept for `list_agents`/`subagent_report` rows. */
  role: SubagentRole;
  model: string;
  controller: AbortController;
  /** Who ended this child early; null until an interrupt/run-end reap arrives. */
  cancelledBy: "operator" | "senior" | "parent_run" | null;
  /** Live status for the handle; set to its terminal value before release. */
  status: SubagentStatus;
  /** Follow-ups accepted but not yet delivered (bounded, drained between steps). */
  followups: SubagentFollowUp[];
  /** Delivered / dropped follow-up counts for the durable `end` row. */
  delivered: number;
  dropped: number;
  /** Latest child-conversation size estimate (chars) for the send-time guard. */
  contextChars: number;
  /** Terminal outcome, kept for the rest of the run (`subagent_report`). */
  outcome: SubagentOutcome | null;
  /** True once `subagent_report` returned this child's terminal payload. */
  reported: boolean;
  /** True once this child's single `subagent_completed` event was emitted. */
  terminalEmitted: boolean;
  /** Latest bounded activity line for `list_agents` (never the task text). */
  lastActivity: string | null;
  /** The background settle promise; null for a synchronous child. */
  settled: Promise<void> | null;
}

/** What one settled child leaves behind for the rest of the run. */
export interface SubagentOutcome {
  status: Exclude<SubagentStatus, "running">;
  report: string;
  error?: string;
  usage: UsageTotals;
  durationMs: number;
  toolCalls: number;
  followups?: { delivered: number; dropped: number };
  preflight?: SubagentPreflightMetadata;
}

/**
 * Abort one child only — never its parent run. Idempotent: false when the
 * child already settled or was already interrupted.
 */
export function interruptSubagentChild(
  control: ChildControl,
  by: "operator" | "senior" | "parent_run",
): boolean {
  if (control.status !== "running" || control.controller.signal.aborted) {
    return false;
  }
  control.cancelledBy = by;
  control.controller.abort();
  return true;
}

/**
 * Queue one follow-up on a live child. Bounds mirror operator steering:
 * trimmed non-empty strings of at most `SUBAGENT_FOLLOWUP_TEXT_MAX_CHARS`,
 * at most `SUBAGENT_FOLLOWUP_QUEUE_MAX` pending. An accepted text is only
 * QUEUED — the child reads it at its next provider step. A text that would
 * push the child past `SUBAGENT_CONTEXT_MAX_CHARS` is refused honestly with
 * the estimate, because a child has no compaction. Never reports `delivered`.
 */
export function queueSubagentFollowUp(
  control: ChildControl,
  text: unknown,
  from: SubagentFollowUpFrom,
): SubagentFollowUpSendResult {
  if (control.status !== "running" || control.controller.signal.aborted) {
    return { ok: false, reason: "not_running" };
  }
  if (from !== "operator" && from !== "senior") {
    return { ok: false, reason: "invalid_text" };
  }
  if (typeof text !== "string") return { ok: false, reason: "invalid_text" };
  const trimmed = text.trim();
  if (trimmed === "" || trimmed.length > SUBAGENT_FOLLOWUP_TEXT_MAX_CHARS) {
    return { ok: false, reason: "invalid_text" };
  }
  if (control.followups.length >= SUBAGENT_FOLLOWUP_QUEUE_MAX) {
    return { ok: false, reason: "queue_full" };
  }
  const cost = subagentFollowUpMessage({ text: trimmed, from }).length;
  if (control.contextChars + cost > SUBAGENT_CONTEXT_MAX_CHARS) {
    return { ok: false, reason: "context_full", chars: control.contextChars };
  }
  control.followups.push({ text: trimmed, from, at: Date.now() });
  return { ok: true, pending: control.followups.length };
}

// Re-export the handle type for convenience (parity with prior inlined usage).
export type { SubagentControlHandle };
