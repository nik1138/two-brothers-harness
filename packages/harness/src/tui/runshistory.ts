/**
 * Pure model for the TUI run-history overlay (`/runs`).
 *
 * The overlay is read-only: it projects persisted run history from the session
 * runtime sidecars through the `runhistory.ts` reader. This module owns the
 * deterministic, terminal-free pieces — row projection/formatting, selection
 * arithmetic, detail clipping, and honest empty-state copy — so both the app and
 * tests share one definition. File I/O stays in `runhistory.ts` and the app.
 */
import type { RunDetail, RunScanLimit, RunSummary } from "../runhistory.ts";
import { formatRunAge } from "../runhistory.ts";

/** Maximum events rendered in the detail timeline before clipping. */
export const RUNS_DETAIL_MAX_EVENTS = 200;
/** Maximum characters kept in one detail evidence cell. */
export const RUNS_DETAIL_EVIDENCE_MAX_CHARS = 120;
/** Short run-id length shown in the list. */
export const RUNS_SHORT_ID_CHARS = 12;

export type RunHistoryEmptyKind =
  | "no-session"
  | "no-sessions-dir"
  | "no-runs"
  | "missing-sidecar"
  | "unreadable-sidecar";

export interface RunHistoryListRow {
  run: RunSummary;
  shortId: string;
  status: string;
  age: string;
  duration: string;
  toolsApprovals: string;
  tokens: string;
}

export interface RunHistoryDetailEventRow {
  time: string;
  type: string;
  evidence: string;
}

export interface RunHistoryState {
  view: "list" | "detail";
  runs: RunSummary[];
  selected: number;
  detail: RunDetail | null;
  detailRunId: string | null;
  scan: Pick<RunScanLimit, "limited" | "skipped_files">;
  emptyKind: RunHistoryEmptyKind | null;
  emptyDetail?: string;
}

export interface RunHistoryProjection {
  rows: RunHistoryListRow[];
  selected: number;
}

export interface RunHistoryDetailProjection {
  run: RunSummary;
  events: RunHistoryDetailEventRow[];
  totalEvents: number;
  truncated: boolean;
  limited: boolean;
  skippedFiles: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** One-line, control-char-safe text for terminal cells. */
export function sanitizeRunHistoryCell(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) out += " ";
    else if (code < 0x20 || code === 0x7f) out += `\\x${code.toString(16).padStart(2, "0")}`;
    else out += text[i];
  }
  return out.trim();
}

export function clipRunHistoryText(text: string, maxChars: number): string {
  const clean = sanitizeRunHistoryCell(text);
  if (clean.length <= maxChars) return clean;
  if (maxChars <= 1) return "…".slice(0, maxChars);
  return `${clean.slice(0, maxChars - 1)}…`;
}

export function shortRunId(runId: string): string {
  const clean = sanitizeRunHistoryCell(runId);
  if (clean.length <= RUNS_SHORT_ID_CHARS) return clean;
  return `${clean.slice(0, RUNS_SHORT_ID_CHARS - 1)}…`;
}

export function formatRunDuration(durationS: number | undefined): string {
  if (durationS === undefined || !Number.isFinite(durationS) || durationS < 0) return "-";
  if (durationS < 60) {
    const rounded = Math.round(durationS * 10) / 10;
    if (rounded >= 60) return "1m";
    return Number.isInteger(rounded) ? `${rounded}s` : `${rounded.toFixed(1)}s`;
  }
  const total = Math.round(durationS);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return seconds === 0 ? `${minutes}m` : `${minutes}m${seconds}s`;
  const hours = Math.floor(minutes / 60);
  const remM = minutes % 60;
  return remM === 0 ? `${hours}h` : `${hours}h${remM}m`;
}

export function formatRunTokens(tokens: Record<string, unknown> | undefined): string {
  if (tokens === undefined) return "";
  const input = asNumber(tokens.input_tokens) ?? asNumber(tokens.input) ?? asNumber(tokens.prompt_tokens);
  const output = asNumber(tokens.output_tokens) ?? asNumber(tokens.output) ?? asNumber(tokens.completion_tokens);
  const total = asNumber(tokens.total_tokens);
  if (input !== undefined || output !== undefined) {
    return `${Math.max(0, Math.trunc(input ?? 0))}/${Math.max(0, Math.trunc(output ?? 0))}`;
  }
  if (total !== undefined) return String(Math.max(0, Math.trunc(total)));
  return "";
}

export function formatRunToolsApprovals(run: RunSummary): string {
  const tools = run.tools !== undefined ? String(Math.max(0, Math.trunc(run.tools))) : "0";
  const approvals =
    run.approvals !== undefined ? String(Math.max(0, Math.trunc(run.approvals))) : "0";
  return `${tools}/${approvals}`;
}

export function projectRunHistoryRow(run: RunSummary, nowSec: number): RunHistoryListRow {
  return {
    run,
    shortId: shortRunId(run.run_id),
    status: sanitizeRunHistoryCell(run.status || "unknown"),
    age: formatRunAge(run.last_at ?? run.started_at, nowSec),
    duration: formatRunDuration(run.duration_s),
    toolsApprovals: formatRunToolsApprovals(run),
    tokens: formatRunTokens(run.tokens),
  };
}

export function projectRunHistoryRows(runs: readonly RunSummary[], nowSec: number): RunHistoryListRow[] {
  return runs.map((run) => projectRunHistoryRow(run, nowSec));
}

export function runHistoryEmptyCopy(kind: RunHistoryEmptyKind, detail?: string): { title: string; body: string } {
  switch (kind) {
    case "no-session":
      return {
        title: "No session file",
        body: "This TUI is running in-memory (no --session-file). Persisted run history is available for file-backed sessions.",
      };
    case "no-sessions-dir":
      return {
        title: "No sessions directory",
        body: detail
          ? `Sessions directory not found: ${detail}`
          : "Sessions directory not found.",
      };
    case "no-runs":
      return {
        title: "No recorded runs",
        body: "This session has no persisted run history yet.",
      };
    case "missing-sidecar":
      return {
        title: "No run sidecar",
        body: "This session has no runtime sidecar; there is no persisted run history to show.",
      };
    case "unreadable-sidecar":
      return {
        title: "Unreadable run sidecar",
        body: detail
          ? `Could not read persisted run history: ${detail}`
          : "Could not read persisted run history.",
      };
  }
}

export function formatRunHistoryScanNote(scan: Pick<RunScanLimit, "limited" | "skipped_files">): string | null {
  if (!scan.limited && scan.skipped_files <= 0) return null;
  const skipped = Math.max(0, Math.trunc(scan.skipped_files));
  return skipped > 0
    ? `Scan limited: skipped ${skipped} sidecar file${skipped === 1 ? "" : "s"}.`
    : "Scan limited by size budget.";
}

export function createRunHistoryState(args: {
  runs: RunSummary[];
  scan?: Pick<RunScanLimit, "limited" | "skipped_files">;
  emptyKind?: RunHistoryEmptyKind | null;
  emptyDetail?: string;
  selected?: number;
}): RunHistoryState {
  const runs = [...args.runs];
  const scan = {
    limited: args.scan?.limited === true,
    skipped_files: Math.max(0, Math.trunc(args.scan?.skipped_files ?? 0)),
  };
  const emptyKind = args.emptyKind ?? (runs.length === 0 ? "no-runs" : null);
  const selected = runs.length === 0 ? 0 : clamp(Math.trunc(args.selected ?? 0), 0, runs.length - 1);
  return {
    view: "list",
    runs,
    selected,
    detail: null,
    detailRunId: null,
    scan,
    emptyKind,
    ...(args.emptyDetail ? { emptyDetail: args.emptyDetail } : {}),
  };
}

export function moveRunHistorySelection(state: RunHistoryState, delta: number): RunHistoryState {
  if (state.view !== "list" || state.runs.length === 0) return state;
  const count = state.runs.length;
  const next = (state.selected + delta + count * 1000) % count;
  return next === state.selected ? state : { ...state, selected: next };
}

export function setRunHistorySelection(state: RunHistoryState, selected: number): RunHistoryState {
  if (state.runs.length === 0) return { ...state, selected: 0 };
  const next = clamp(Math.trunc(selected), 0, state.runs.length - 1);
  return next === state.selected ? state : { ...state, selected: next };
}

export function selectedRun(state: RunHistoryState): RunSummary | null {
  if (state.runs.length === 0) return null;
  return state.runs[clamp(state.selected, 0, state.runs.length - 1)] ?? null;
}

export function openRunHistoryDetail(state: RunHistoryState, detail: RunDetail): RunHistoryState {
  return {
    ...state,
    view: "detail",
    detail,
    detailRunId: detail.run.run_id,
  };
}

export function closeRunHistoryDetail(state: RunHistoryState): RunHistoryState {
  if (state.view === "list") return state;
  return { ...state, view: "list", detail: null, detailRunId: null };
}

export function formatRunEventTime(at: number | undefined): string {
  if (at === undefined || !Number.isFinite(at)) return "-";
  const date = new Date(at * 1000);
  if (!Number.isFinite(date.getTime())) return "-";
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}Z`;
}

export function summarizeRunEventEvidence(event: Record<string, unknown>): string {
  const type = asString(event.type) ?? "?";
  const status = asString(event.status);
  const tool = asString(event.tool_name) ?? asString(event.tool);
  const message = asString(event.message) ?? asString(event.error) ?? asString(event.reason);
  const kind = asString(event.kind);
  const parts: string[] = [];
  if (status) parts.push(status);
  if (tool) parts.push(tool);
  if (kind && kind !== type) parts.push(kind);
  if (message) parts.push(message);
  if (parts.length === 0) {
    const runId = asString(event.run_id);
    if (runId) parts.push(runId);
  }
  return clipRunHistoryText(parts.join(" · ") || "-", RUNS_DETAIL_EVIDENCE_MAX_CHARS);
}

export function projectRunHistoryDetail(
  detail: RunDetail,
  maxEvents = RUNS_DETAIL_MAX_EVENTS,
): RunHistoryDetailProjection {
  const limit = Math.max(0, Math.trunc(maxEvents));
  const events = detail.events.slice(0, limit).map((event) => ({
    time: formatRunEventTime(asNumber(event.at)),
    type: clipRunHistoryText(asString(event.type) ?? "?", 32),
    evidence: summarizeRunEventEvidence(event),
  }));
  const truncated = detail.truncated || detail.total_events > events.length;
  return {
    run: detail.run,
    events,
    totalEvents: detail.total_events,
    truncated,
    limited: detail.limited === true,
    skippedFiles: Math.max(0, Math.trunc(detail.skipped_files ?? 0)),
  };
}

export function runHistoryDetailHeader(detail: RunDetail): string[] {
  const r = detail.run;
  const lines = [
    `Run ${sanitizeRunHistoryCell(r.run_id)}`,
    `Status: ${sanitizeRunHistoryCell(r.status)}${r.mode ? ` · mode ${sanitizeRunHistoryCell(r.mode)}` : ""}`,
    `Started: ${r.started_at !== undefined ? formatRunEventTime(r.started_at) : "-"} · Duration: ${formatRunDuration(r.duration_s)}`,
    `Tools/approvals: ${formatRunToolsApprovals(r)}${r.tokens ? ` · Tokens: ${formatRunTokens(r.tokens) || JSON.stringify(r.tokens)}` : ""}`,
  ];
  return lines;
}
