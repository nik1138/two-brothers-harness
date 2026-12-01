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

import { SessionLayout } from "./sessionlayout.ts";

/** Default/cap for `runs list`. */
export const RUNS_LIST_DEFAULT_LIMIT = 50;
export const RUNS_LIST_MAX_LIMIT = 500;
/** Default/cap for `runs show` timeline. */
export const RUNS_SHOW_DEFAULT_LIMIT = 200;
export const RUNS_SHOW_MAX_LIMIT = 500;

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

export interface RunDetail {
  run: RunSummary;
  events: Array<Record<string, unknown>>;
  total_events: number;
  truncated: boolean;
}

export interface ListRunsOptions {
  sessionsDir: string;
  session?: string;
  status?: string;
  limit?: number;
}

export interface ShowRunOptions {
  sessionsDir: string;
  runId: string;
  limit?: number;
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

/** Tolerant JSONL parse: skip malformed interior lines, ignore a torn tail. */
function loadEventsFile(filePath: string): Array<Record<string, unknown>> {
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf-8");
  } catch {
    return [];
  }
  if (text.length === 0) return [];
  const rawLines = text.split(/\r?\n/);
  // split on a final newline leaves a trailing empty string; drop only that
  // synthetic tail, not a real blank line elsewhere.
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") rawLines.pop();
  const events: Array<Record<string, unknown>> = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i].trim();
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // A malformed final non-empty line is treated as a torn trailing line;
      // malformed interior lines are skipped.
      if (i === rawLines.length - 1) continue;
      continue;
    }
    if (isRecord(parsed)) events.push(parsed);
  }
  return events;
}

interface SessionEventsSource {
  session: string;
  events: Array<Record<string, unknown>>;
}

/**
 * Enumerate sidecar sources across both layouts. Read-only: no directories are
 * created, no layout is materialized.
 */
function enumerateEventSources(sessionsDir: string): SessionEventsSource[] {
  const root = path.resolve(sessionsDir);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(root);
  } catch {
    return [];
  }
  if (!stat.isDirectory()) return [];

  const layout = new SessionLayout(root);
  const bySession = new Map<string, SessionEventsSource>();

  const addLocation = (name: string, eventsPath: string): void => {
    if (bySession.has(name)) return;
    let fileStat: fs.Stats;
    try {
      fileStat = fs.statSync(eventsPath);
    } catch {
      return;
    }
    if (!fileStat.isFile()) return;
    bySession.set(name, { session: name, events: loadEventsFile(eventsPath) });
  };

  // Directory-layout sessions with transcripts and event-only dirs.
  for (const loc of layout.list()) addLocation(loc.name, loc.eventsPath);
  for (const loc of layout.listEventSessions()) addLocation(loc.name, loc.eventsPath);

  // Flat runtime sidecars (including ones with no session transcript).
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

  return [...bySession.values()].sort((a, b) => a.session.localeCompare(b.session));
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
    // mode if an event actually carries it
    if (mode === undefined && typeof ev.mode === "string" && ev.mode.trim()) {
      mode = ev.mode.trim();
    }
  }

  let status: string;
  if (terminalStatus !== undefined) {
    status = terminalStatus;
  } else if (lastStatus !== undefined) {
    // Spec: "latest run_status; started with no terminal = running".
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

function collectRuns(sessionsDir: string): RunSummary[] {
  const sources = enumerateEventSources(sessionsDir);
  const byRun = new Map<string, { session: string; events: Array<Record<string, unknown>> }>();
  for (const src of sources) {
    for (const ev of src.events) {
      const runId = asString(ev.run_id);
      if (!runId) continue;
      let bucket = byRun.get(runId);
      if (!bucket) {
        bucket = { session: src.session, events: [] };
        byRun.set(runId, bucket);
      } else if (bucket.session !== src.session) {
        // Keep the first session attribution; sidecar ownership should be unique.
      }
      bucket.events.push(ev);
    }
  }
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

export function listRuns(opts: ListRunsOptions): RunSummary[] {
  const limit = clampLimit(opts.limit, RUNS_LIST_DEFAULT_LIMIT, RUNS_LIST_MAX_LIMIT);
  let runs = collectRuns(opts.sessionsDir);
  if (opts.session) {
    const wanted = normalizeSessionFilter(opts.session);
    runs = runs.filter((r) => normalizeSessionFilter(r.session) === wanted || r.session === opts.session);
  }
  if (opts.status) {
    const wanted = normalizeStatus(opts.status);
    if (wanted) runs = runs.filter((r) => r.status === wanted);
  }
  return runs.slice(0, limit);
}

function normalizeSessionFilter(name: string): string {
  const base = path.basename(name.trim().replace(/\\/g, "/"));
  return base.toLowerCase().endsWith(".jsonl") ? base.slice(0, -6) : base;
}

export function showRun(opts: ShowRunOptions): RunDetail | null {
  const limit = clampLimit(opts.limit, RUNS_SHOW_DEFAULT_LIMIT, RUNS_SHOW_MAX_LIMIT);
  const sources = enumerateEventSources(opts.sessionsDir);
  const runId = opts.runId.trim();
  if (!runId) return null;
  let session: string | undefined;
  const events: Array<Record<string, unknown>> = [];
  for (const src of sources) {
    for (const ev of src.events) {
      if (asString(ev.run_id) !== runId) continue;
      if (session === undefined) session = src.session;
      if (session === src.session) events.push(ev);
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
  return { run: summary, events: sliced, total_events: total, truncated: total > sliced.length };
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

export function formatRunShowHuman(detail: RunDetail): string {
  const r = detail.run;
  const lines: string[] = [];
  lines.push(`run: ${r.run_id}`);
  lines.push(`session: ${r.session}`);
  lines.push(`status: ${r.status}`);
  if (r.mode !== undefined) lines.push(`mode: ${r.mode}`);
  if (r.started_at !== undefined) lines.push(`started_at: ${new Date(r.started_at * 1000).toISOString()}`);
  if (r.ended_at !== undefined) lines.push(`ended_at: ${new Date(r.ended_at * 1000).toISOString()}`);
  if (r.duration_s !== undefined) lines.push(`duration_s: ${r.duration_s}`);
  if (r.tools !== undefined) lines.push(`tools: ${r.tools}`);
  if (r.approvals !== undefined) lines.push(`approvals: ${r.approvals}`);
  if (r.tokens !== undefined) lines.push(`tokens: ${JSON.stringify(r.tokens)}`);
  lines.push(`events: ${detail.total_events}${detail.truncated ? ` (showing ${detail.events.length})` : ""}`);
  for (const ev of detail.events) {
    const at = asNumber(ev.at);
    const ts = at !== undefined ? new Date(at * 1000).toISOString() : "-";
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
