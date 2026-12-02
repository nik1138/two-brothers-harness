/**
 * Read-only run history over session runtime sidecars. After a serve/TUI
 * restart the in-memory RunManager is gone, but the per-session
 * `<sessionsDir>/runtime/<name>.events.jsonl` (flat) and
 * `<sessionsDir>/<project>/<stem>/events.jsonl` (dirs) sidecars still hold
 * `run_status` / tool / approval / result events. This module enumerates both
 * layouts through `SessionLayout` without creating directories, parses JSONL
 * tolerantly, groups by `run_id`, and projects bounded summaries/timelines.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

import { SessionLayout } from "./sessionlayout.ts";

/** Default/cap for `runs list`. */
export const RUNS_LIST_DEFAULT_LIMIT = 50;
export const RUNS_LIST_MAX_LIMIT = 500;
/** Default/cap for `runs show` timeline. */
export const RUNS_SHOW_DEFAULT_LIMIT = 200;
export const RUNS_SHOW_MAX_LIMIT = 500;
/** Per-file / total scan budgets for bounded sidecar reads. */
export const RUNS_MAX_FILE_BYTES = 64 * 1024 * 1024;
export const RUNS_MAX_TOTAL_BYTES = 256 * 1024 * 1024;

/** Mutable defaults for tests; production code uses the exported constants. */
export const runHistoryScanDefaults = {
  maxFileBytes: RUNS_MAX_FILE_BYTES,
  maxTotalBytes: RUNS_MAX_TOTAL_BYTES,
};

/** Terminal run statuses carried by `run_status` / `run_end` events. */
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled", "stopped"]);

export interface RunSummary {
  run_id: string;
  session: string;
  status: string;
  started_at?: number;
  ended_at?: number;
  last_at?: number;
  duration_s?: number;
  tools?: number;
  approvals?: number;
  tokens?: Record<string, unknown>;
  mode?: string;
}

export interface RunScanLimit {
  limited: boolean;
  skipped_files: number;
  scanned_bytes: number;
  max_file_bytes: number;
  max_total_bytes: number;
}

export interface RunDetail {
  run: RunSummary;
  events: Array<Record<string, unknown>>;
  total_events: number;
  truncated: boolean;
  limited: boolean;
  skipped_files: number;
}

export interface ListRunsResult extends RunScanLimit {
  runs: RunSummary[];
}

export interface ListRunsOptions {
  sessionsDir: string;
  session?: string;
  status?: string;
  limit?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

export interface ShowRunOptions {
  sessionsDir: string;
  runId: string;
  session?: string;
  limit?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

function clampLimit(raw: number | undefined, def: number, max: number): number {
  if (raw === undefined || !Number.isFinite(raw)) return def;
  const n = Math.trunc(raw);
  if (n < 0) return 0;
  return Math.min(n, max);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

interface EventSource {
  session: string;
  path: string;
  size: number;
  mtimeMs: number;
}

interface ScanState {
  skippedFiles: number;
  scannedBytes: number;
  limited: boolean;
}

function normalizeSessionFilter(name: string): string {
  const base = path.basename(name.trim().replace(/\\/g, "/"));
  return base.toLowerCase().endsWith(".jsonl") ? base.slice(0, -6) : base;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function normalizeStatus(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const s = raw.trim().toLowerCase();
  return s || undefined;
}

/**
 * Stream-parse a JSONL sidecar with a one-line lookahead so malformed interior
 * lines are skipped while a malformed final line is treated as a torn tail.
 * Parsing stops early when `onEvent` returns `true`.
 */
async function streamEventsFile(
  filePath: string,
  onEvent: (event: Record<string, unknown>) => boolean | void,
): Promise<void> {
  let stream: fs.ReadStream;
  try {
    stream = fs.createReadStream(filePath, { encoding: "utf-8" });
  } catch {
    return;
  }
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let previous: string | null = null;
  let sawAny = false;

  const handleLine = (line: string, isFinal: boolean): boolean => {
    const trimmed = line.trim();
    if (!trimmed) return false;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      // Malformed final non-empty line is a torn tail; malformed interior is skipped.
      return false;
    }
    if (!isRecord(parsed)) return false;
    return onEvent(parsed) === true;
  };

  try {
    for await (const line of rl) {
      sawAny = true;
      if (previous !== null) {
        const stop = handleLine(previous, false);
        if (stop) {
          rl.close();
          stream.destroy();
          return;
        }
      }
      previous = line;
    }
    if (sawAny && previous !== null) {
      handleLine(previous, true);
    }
  } catch {
    // Tolerant read: IO/decoding errors yield what we already parsed.
  } finally {
    rl.close();
    stream.destroy();
  }
}

/**
 * Enumerate sidecar sources across both layouts. Read-only: no directories are
 * created, no layout is materialized. Sources are ordered newest-mtime-first.
 */
function enumerateEventSources(sessionsDir: string): EventSource[] {
  const root = path.resolve(sessionsDir);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(root);
  } catch {
    return [];
  }
  if (!stat.isDirectory()) return [];

  const layout = new SessionLayout(root);
  const bySession = new Map<string, EventSource>();

  const addLocation = (name: string, eventsPath: string): void => {
    if (bySession.has(name)) return;
    let fileStat: fs.Stats;
    try {
      fileStat = fs.statSync(eventsPath);
    } catch {
      return;
    }
    if (!fileStat.isFile()) return;
    bySession.set(name, {
      session: name,
      path: eventsPath,
      size: fileStat.size,
      mtimeMs: fileStat.mtimeMs,
    });
  };

  for (const loc of layout.list()) addLocation(loc.name, loc.eventsPath);
  for (const loc of layout.listEventSessions()) addLocation(loc.name, loc.eventsPath);

  const runtimeDir = path.join(root, "runtime");
  let files: string[] = [];
  try {
    files = fs.readdirSync(runtimeDir);
  } catch {
    files = [];
  }
  files.sort((a, b) => a.localeCompare(b));
  const suffix = ".events.jsonl";
  for (const file of files) {
    if (!file.endsWith(suffix)) continue;
    const name = file.slice(0, -suffix.length);
    if (!name || bySession.has(name)) continue;
    addLocation(name, path.join(runtimeDir, file));
  }

  return [...bySession.values()].sort((a, b) => {
    if (a.mtimeMs !== b.mtimeMs) return b.mtimeMs - a.mtimeMs;
    return a.session.localeCompare(b.session);
  });
}

function scanLimitState(maxFileBytes: number, maxTotalBytes: number): ScanState {
  return { skippedFiles: 0, scannedBytes: 0, limited: false };
}

function shouldSkipSource(
  src: EventSource,
  state: ScanState,
  maxFileBytes: number,
  maxTotalBytes: number,
): boolean {
  if (src.size > maxFileBytes) {
    state.skippedFiles += 1;
    state.limited = true;
    return true;
  }
  if (state.scannedBytes + src.size > maxTotalBytes) {
    state.skippedFiles += 1;
    state.limited = true;
    return true;
  }
  return false;
}

function deriveSummary(runId: string, session: string, events: Array<Record<string, unknown>>): RunSummary {
  let firstAt: number | undefined;
  let lastAt: number | undefined;
  let lastStatus: string | undefined;
  let lastStatusAt = -Infinity;
  let terminalStatus: string | undefined;
  let terminalAt: number | undefined;
  let tools = 0;
  let approvals = 0;
  let tokens: Record<string, unknown> | undefined;
  let mode: string | undefined;

  for (const ev of events) {
    const at = asNumber(ev.at);
    if (at !== undefined) {
      if (firstAt === undefined || at < firstAt) firstAt = at;
      if (lastAt === undefined || at > lastAt) lastAt = at;
    }
    const type = asString(ev.type);
    if (type === "tool_started") tools += 1;
    if (type === "approval_requested") approvals += 1;
    if (type === "run_status") {
      const st = normalizeStatus(asString(ev.status));
      if (st !== undefined && (at ?? -Infinity) >= lastStatusAt) {
        lastStatus = st;
        lastStatusAt = at ?? -Infinity;
      }
      if (st !== undefined && TERMINAL_STATUSES.has(st)) {
        terminalStatus = st;
        terminalAt = at ?? terminalAt;
      }
    }
    if (type === "run_end") {
      const st = normalizeStatus(asString(ev.status));
      if (st !== undefined) {
        terminalStatus = st;
        terminalAt = at ?? terminalAt;
      }
      if (isRecord(ev.usage)) tokens = ev.usage;
    }
    if (type === "run_error" && terminalStatus === undefined) {
      terminalStatus = "failed";
      terminalAt = at ?? terminalAt;
    }
    if (mode === undefined && typeof ev.mode === "string" && ev.mode.trim()) {
      mode = ev.mode.trim();
    }
  }

  let status: string;
  if (terminalStatus !== undefined) {
    status = terminalStatus;
  } else if (lastStatus !== undefined) {
    status = lastStatus === "started" ? "running" : lastStatus;
  } else {
    status = "running";
  }

  const summary: RunSummary = { run_id: runId, session, status };
  if (mode !== undefined) summary.mode = mode;
  if (firstAt !== undefined) summary.started_at = firstAt;
  if (terminalAt !== undefined) summary.ended_at = terminalAt;
  else if (lastAt !== undefined && TERMINAL_STATUSES.has(status)) summary.ended_at = lastAt;
  if (lastAt !== undefined) summary.last_at = lastAt;
  const start = summary.started_at;
  const end = summary.ended_at;
  if (start !== undefined && end !== undefined && end >= start) {
    summary.duration_s = Math.round((end - start) * 1000) / 1000;
  }
  if (tools > 0) summary.tools = tools;
  if (approvals > 0) summary.approvals = approvals;
  if (tokens !== undefined) summary.tokens = tokens;
  return summary;
}

function finalizeRuns(byRun: Map<string, { session: string; events: Array<Record<string, unknown>> }>): RunSummary[] {
  const runs: RunSummary[] = [];
  for (const [runId, bucket] of byRun) {
    runs.push(deriveSummary(runId, bucket.session, bucket.events));
  }
  runs.sort((a, b) => {
    const atA = a.last_at ?? a.started_at ?? -Infinity;
    const atB = b.last_at ?? b.started_at ?? -Infinity;
    if (atA !== atB) return atB - atA;
    return a.run_id.localeCompare(b.run_id);
  });
  return runs;
}

export async function listRuns(opts: ListRunsOptions): Promise<ListRunsResult> {
  const limit = clampLimit(opts.limit, RUNS_LIST_DEFAULT_LIMIT, RUNS_LIST_MAX_LIMIT);
  const maxFileBytes = opts.maxFileBytes ?? runHistoryScanDefaults.maxFileBytes;
  const maxTotalBytes = opts.maxTotalBytes ?? runHistoryScanDefaults.maxTotalBytes;
  const sources = enumerateEventSources(opts.sessionsDir);
  const state = scanLimitState(maxFileBytes, maxTotalBytes);
  const byRun = new Map<string, { session: string; events: Array<Record<string, unknown>> }>();

  for (const src of sources) {
    if (shouldSkipSource(src, state, maxFileBytes, maxTotalBytes)) continue;
    state.scannedBytes += src.size;
    await streamEventsFile(src.path, (ev) => {
      const runId = asString(ev.run_id);
      if (!runId) return false;
      let bucket = byRun.get(runId);
      if (!bucket) {
        bucket = { session: src.session, events: [] };
        byRun.set(runId, bucket);
      }
      bucket.events.push(ev);
      return false;
    });
  }

  let runs = finalizeRuns(byRun);
  if (opts.session) {
    const wanted = normalizeSessionFilter(opts.session);
    runs = runs.filter((r) => normalizeSessionFilter(r.session) === wanted || r.session === opts.session);
  }
  if (opts.status) {
    const wanted = normalizeStatus(opts.status);
    if (wanted) runs = runs.filter((r) => r.status === wanted);
  }
  return {
    runs: runs.slice(0, limit),
    limited: state.limited,
    skipped_files: state.skippedFiles,
    scanned_bytes: state.scannedBytes,
    max_file_bytes: maxFileBytes,
    max_total_bytes: maxTotalBytes,
  };
}

export async function showRun(opts: ShowRunOptions): Promise<RunDetail | null> {
  const limit = clampLimit(opts.limit, RUNS_SHOW_DEFAULT_LIMIT, RUNS_SHOW_MAX_LIMIT);
  const maxFileBytes = opts.maxFileBytes ?? runHistoryScanDefaults.maxFileBytes;
  const maxTotalBytes = opts.maxTotalBytes ?? runHistoryScanDefaults.maxTotalBytes;
  const sources = enumerateEventSources(opts.sessionsDir);
  const sessionFilter = opts.session ? normalizeSessionFilter(opts.session) : undefined;
  const filteredSources = sessionFilter
    ? sources.filter((src) => normalizeSessionFilter(src.session) === sessionFilter)
    : sources;
  const state = scanLimitState(maxFileBytes, maxTotalBytes);
  const runId = opts.runId.trim();
  if (!runId) return null;
  let session: string | undefined;
  const events: Array<Record<string, unknown>> = [];

  for (const src of filteredSources) {
    if (shouldSkipSource(src, state, maxFileBytes, maxTotalBytes)) continue;
    state.scannedBytes += src.size;
    let foundInFile = false;
    let terminalInFile = false;
    await streamEventsFile(src.path, (ev) => {
      if (asString(ev.run_id) !== runId) return false;
      foundInFile = true;
      if (session === undefined) session = src.session;
      if (session === src.session) {
        events.push(ev);
        const type = asString(ev.type);
        if (type === "run_end" || type === "run_error") {
          terminalInFile = true;
          return true;
        }
      }
      return false;
    });
    if (foundInFile && (terminalInFile || session !== undefined)) {
      // Target run found in this file; skip remaining files.
      // (A run should belong to one sidecar; continuing would be wasted scan.)
      break;
    }
  }

  if (session === undefined) return null;
  events.sort((a, b) => {
    const atA = asNumber(a.at) ?? Infinity;
    const atB = asNumber(b.at) ?? Infinity;
    if (atA !== atB) return atA - atB;
    return 0;
  });
  const summary = deriveSummary(runId, session, events);
  const total = events.length;
  const sliced = events.slice(0, limit);
  return {
    run: summary,
    events: sliced,
    total_events: total,
    truncated: total > sliced.length,
    limited: state.limited,
    skipped_files: state.skippedFiles,
  };
}

/** Sanitize control bytes for human terminal output; preserves \n and \t. */
export function sanitizeHumanText(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += text[i];
    } else if (code < 0x20 || code === 0x7f) {
      out += `\\x${code.toString(16).padStart(2, "0")}`;
    } else {
      out += text[i];
    }
  }
  return out;
}

export function formatRunAge(seconds: number | undefined, nowSec: number): string {
  if (seconds === undefined || !Number.isFinite(seconds)) return "-";
  const delta = Math.max(0, Math.floor(nowSec - seconds));
  if (delta < 60) return `${delta}s`;
  if (delta < 3600) return `${Math.floor(delta / 60)}m`;
  if (delta < 86400) return `${Math.floor(delta / 3600)}h`;
  return `${Math.floor(delta / 86400)}d`;
}

export function formatRunListHuman(runs: RunSummary[], nowSec = Math.floor(Date.now() / 1000)): string {
  if (runs.length === 0) return "no runs";
  const header = ["id", "session", "status", "age", "tools/approvals"];
  const rows = runs.map((r) => {
    const age = formatRunAge(r.last_at ?? r.started_at, nowSec);
    const tools = r.tools !== undefined ? String(r.tools) : "0";
    const approvals = r.approvals !== undefined ? String(r.approvals) : "0";
    return [r.run_id, r.session, r.status, age, `${tools}/${approvals}`];
  });
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i].length)));
  const fmt = (row: string[]) => row.map((cell, i) => cell.padEnd(widths[i])).join("  ").trimEnd();
  const lines = [fmt(header), ...rows.map(fmt)];
  return lines.map(sanitizeHumanText).join("\n");
}

/** ISO timestamp for finite epoch seconds, or `null` for unknown/out-of-range. */
function isoFromSeconds(seconds: number | undefined): string | null {
  if (seconds === undefined || !Number.isFinite(seconds)) return null;
  const date = new Date(seconds * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function formatRunShowHuman(detail: RunDetail): string {
  const r = detail.run;
  const lines: string[] = [];
  lines.push(`run: ${r.run_id}`);
  lines.push(`session: ${r.session}`);
  lines.push(`status: ${r.status}`);
  if (r.mode !== undefined) lines.push(`mode: ${r.mode}`);
  if (r.started_at !== undefined) lines.push(`started_at: ${isoFromSeconds(r.started_at) ?? "-"}`);
  if (r.ended_at !== undefined) lines.push(`ended_at: ${isoFromSeconds(r.ended_at) ?? "-"}`);
  if (r.duration_s !== undefined) lines.push(`duration_s: ${r.duration_s}`);
  if (r.tools !== undefined) lines.push(`tools: ${r.tools}`);
  if (r.approvals !== undefined) lines.push(`approvals: ${r.approvals}`);
  if (r.tokens !== undefined) lines.push(`tokens: ${JSON.stringify(r.tokens)}`);
  lines.push(`events: ${detail.total_events}${detail.truncated ? ` (showing ${detail.events.length})` : ""}`);
  for (const ev of detail.events) {
    const at = asNumber(ev.at);
    const ts = isoFromSeconds(at) ?? "-";
    const type = asString(ev.type) ?? "?";
    const extra = summarizeEventExtra(ev);
    lines.push(`- [${ts}] ${type}${extra ? ` ${extra}` : ""}`);
  }
  return lines.map(sanitizeHumanText).join("\n");
}

function summarizeEventExtra(ev: Record<string, unknown>): string {
  const type = asString(ev.type);
  if (type === "run_status") return asString(ev.status) ?? "";
  if (type === "run_end") return asString(ev.status) ?? "";
  if (type === "run_error") return asString(ev.message) ?? "";
  if (type === "tool_started" || type === "tool_completed") {
    const tool = asString(ev.tool) ?? "?";
    const status = asString(ev.status);
    return status ? `${tool} ${status}` : tool;
  }
  if (type === "approval_requested") {
    const action = asString(ev.action) ?? "?";
    const target = asString(ev.target);
    return target ? `${action} ${target}` : action;
  }
  if (type === "approval_resolved") {
    const decision = asString(ev.decision) ?? "?";
    return decision;
  }
  if (type === "envelope") {
    const seq = asNumber(ev.seq);
    return seq !== undefined ? `seq=${seq}` : "";
  }
  return "";
}

const MARKDOWN_CELL_MAX_CHARS = 120;

function clipMarkdownCell(text: string, maxChars = MARKDOWN_CELL_MAX_CHARS): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, maxChars).join("")}...`;
}

function escapeMarkdownTableCell(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/`/g, "&#96;")
    .replace(/\r\n|\r|\n/g, "<br>");
}

function formatMarkdownTimestamp(seconds: number | undefined): string {
  return isoFromSeconds(seconds) ?? "-";
}

function formatMarkdownTokens(tokens: Record<string, unknown> | undefined): string {
  if (tokens === undefined) return "-";
  return escapeMarkdownTableCell(clipMarkdownCell(JSON.stringify(tokens)));
}

export function formatRunShowMarkdown(detail: RunDetail): string {
  const r = detail.run;
  const lines: string[] = [];
  lines.push(`# Run ${escapeMarkdownTableCell(r.run_id)}`);
  lines.push("");
  lines.push(`- session: ${escapeMarkdownTableCell(r.session)}`);
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push("| status | session | started | ended | duration_s | tool_calls | approvals | tokens |");
  lines.push("| --- | --- | --- | --- | ---: | ---: | ---: | --- |");
  const summaryRow = [
    escapeMarkdownTableCell(r.status),
    escapeMarkdownTableCell(r.session),
    formatMarkdownTimestamp(r.started_at),
    formatMarkdownTimestamp(r.ended_at),
    r.duration_s !== undefined ? String(r.duration_s) : "-",
    r.tools !== undefined ? String(r.tools) : "0",
    r.approvals !== undefined ? String(r.approvals) : "0",
    formatMarkdownTokens(r.tokens),
  ];
  lines.push(`| ${summaryRow.join(" | ")} |`);
  lines.push("");
  lines.push("## Timeline");
  lines.push("");
  lines.push(`events: ${detail.total_events}${detail.truncated ? ` (showing ${detail.events.length})` : ""}`);
  if (detail.truncated) {
    lines.push("");
    lines.push("truncated: true");
  }
  if (detail.limited) {
    lines.push("");
    lines.push(`limited: true (skipped_files=${detail.skipped_files})`);
  }
  lines.push("");
  lines.push("| time | type | status/evidence |");
  lines.push("| --- | --- | --- |");
  for (const ev of detail.events) {
    const ts = formatMarkdownTimestamp(asNumber(ev.at));
    const type = escapeMarkdownTableCell(asString(ev.type) ?? "?");
    const extra = escapeMarkdownTableCell(clipMarkdownCell(summarizeEventExtra(ev)));
    lines.push(`| ${ts} | ${type} | ${extra} |`);
  }
  if (detail.events.length === 0) {
    lines.push("| - | - | - |");
  }
  lines.push("");
  return lines.join("\n");
}
