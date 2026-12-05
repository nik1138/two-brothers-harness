/**
 * `two-brothers sessions` command.
 *
 * Extracted as a BE-R5 slice.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { ParseArgsOptionsConfig } from "node:util";

import { commandUsage, renderCommandHelp } from "../clihelp.ts";
import { plainCliStyle, type CliStyle } from "../clistyle.ts";
import { defaultSessionsDir } from "../datadir.ts";
import { SessionMetadataStore } from "../metadata.ts";
import { backupSessionsStore } from "../sessionbackup.ts";
import { importSession } from "../sessionimport.ts";
import { SessionLayout, migrateFlatSessions } from "../sessionlayout.ts";
import { repairSession, sanitizeRepairResult } from "../sessionrepair.ts";
import { restoreSessionsStore } from "../sessionrestore.ts";
import { rewindSession, validateRewindTurns } from "../sessionrewind.ts";
import { formatSessionsGcHuman, runSessionsGc, SessionsGcError, validateOlderThanDays } from "../sessionsgc.ts";
import {
  SEARCH_MIN_QUERY_CHARS,
  loadSessionDocs,
  searchSessions,
  sessionToHtmlString,
  sessionToJsonString,
  sessionToMarkdown,
  type SessionSearchDoc,
} from "../sessionsearch.ts";
import { forkSession, SessionForkError } from "../sessionfork.ts";
import { RuntimeEventStore } from "../runevents.ts";
import {
  inspectSessionWriterLock,
  unlockSessionWriterLock,
} from "../sessionlock.ts";
import { SessionStore } from "../session.ts";
import {
  listTrash,
  purgeTrash,
  restoreTrashEntry,
  SessionTrashError,
  SESSION_TRASH_RETENTION_DAYS,
  summarizeTrash,
  withTrashLock,
} from "../sessionstrash.ts";
import { WorkspaceRegistry } from "../workspace.ts";
import {
  applyUndo,
  collectOrphanBlobs,
  discardUndo,
  listUndoRecords,
  loadUndoRecord,
  previewUndo,
  WorkspaceUndoError,
  type WorkspaceUndoRecord,
} from "../workspacehistory.ts";
import {
  HELP_OPTIONS,
  isHelpRequested,
  parseCommandArgs,
  parseLimit,
  type CliIO,
} from "./args.ts";

function padTrunc(text: string, width: number): string {
  const str = text.length > width ? text.slice(0, width) : text;
  return str.padEnd(width, " ");
}

/** First operator message text, whitespace-collapsed and truncated (mirrors
 * python's metadata.derive_title; the sidecar store itself is out of scope). */
export function deriveTitle(events: Array<Record<string, any>> | null | undefined, fallback: string): string {
  for (const event of events ?? []) {
    if (event?.from !== "user" || event?.kind !== "message") continue;
    const raw = String(event?.payload?.text ?? "");
    const text = raw.trim();
    if (!text) continue;
    const collapsed = text.split(/\s+/).join(" ");
    return collapsed.length > TITLE_MAX
      ? collapsed.slice(0, TITLE_MAX) + "…"
      : collapsed;
  }
  return fallback || "Untitled session";
}

interface SessionListing {
  name: string;
  title: string;
  count: number;
  updated: string;
  error: string | null;
  pinned: boolean;
  archived: boolean;
}

/** One parsed session JSONL: the listing view plus every protocol envelope
 * (needed by `sessions show` and export; the list command uses the summary
 * fields only and scans without retaining events). */
interface SessionScan extends SessionListing {
  events: Array<Record<string, any>>;
}

/**
 * Read and parse one session JSONL file. Never throws for IO/parse problems:
 * an unreadable file comes back with an `error`, and corrupt lines are counted
 * (the first line number is reported) while every valid object is kept.
 *
 * `includeEvents: false` is the listing scan: title/count/updated/error are
 * derived exactly as in the full scan, but the parsed envelopes are not
 * retained — a large session listing must not hold every event of every file
 * in memory.
 */
const TITLE_MAX = 80;
const SCAN_LIMIT = 200;

export function scanSessionFile(
  filePath: string,
  name: string,
  options: { includeEvents?: boolean } = {},
): SessionScan {
  const includeEvents = options.includeEvents !== false;
  const fallback = name.endsWith(".jsonl") ? name.slice(0, -".jsonl".length) : name;
  let updated = "(unknown)";
  try {
    updated = formatMtime(fs.statSync(filePath).mtime);
  } catch {
    // unreadable stat: still list/show the file
  }

  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf-8");
  } catch (exc) {
    return {
      name,
      title: "(unreadable)",
      count: 0,
      updated,
      error: `cannot read file: ${exc instanceof Error ? exc.message : String(exc)}`,
      pinned: false,
      archived: false,
      events: [],
    };
  }

  const lines = text.split(/\r?\n/);
  const head: Array<Record<string, any>> = [];
  const events: Array<Record<string, any>> = [];
  let count = 0;
  let corruptLine = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      if (!corruptLine) corruptLine = i + 1;
      continue;
    }
    if (typeof event !== "object" || event === null || Array.isArray(event)) {
      if (!corruptLine) corruptLine = i + 1;
      continue;
    }
    count += 1;
    if (includeEvents) events.push(event as Record<string, any>);
    if (head.length < SCAN_LIMIT) head.push(event as Record<string, any>);
  }

  return {
    name,
    title: deriveTitle(head, fallback),
    count,
    updated,
    error: corruptLine ? `corrupt line ${corruptLine}` : null,
    pinned: false,
    archived: false,
    events,
  };
}

function listSessions(sessionsDir: string): SessionListing[] {
  const layout = new SessionLayout(sessionsDir);
  const metadata = new SessionMetadataStore(sessionsDir, layout);
  return layout.list().map((location) => {
    const scan = scanSessionFile(location.sessionPath, location.name, {
      includeEvents: false,
    });
    return {
      name: scan.name,
      title: scan.title,
      count: scan.count,
      updated: scan.updated,
      error: scan.error,
      pinned: metadata.get(location.name)?.pinned === true,
      archived: metadata.get(location.name)?.archived === true,
    };
  });
}

function formatMtime(mtime: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${mtime.getFullYear()}-${pad(mtime.getMonth() + 1)}-${pad(mtime.getDate())} ` +
    `${pad(mtime.getHours())}:${pad(mtime.getMinutes())}`
  );
}

const SESSIONS_OPTIONS = {
  "sessions-dir": { type: "string" as const },
  json: { type: "boolean" as const, default: false },
  limit: { type: "string" as const },
  format: { type: "string" as const },
  output: { type: "string" as const },
  out: { type: "string" as const },
  from: { type: "string" as const },
  at: { type: "string" as const },
  name: { type: "string" as const },
  turns: { type: "string" as const },
  run: { type: "string" as const },
  "older-than-days": { type: "string" as const },
  apply: { type: "boolean" as const, default: false },
  discard: { type: "boolean" as const, default: false },
  "dry-run": { type: "boolean" as const, default: false },
  force: { type: "boolean" as const, default: false },
  compress: { type: "boolean" as const, default: false },
  ...HELP_OPTIONS,
} satisfies ParseArgsOptionsConfig;


/** A resolved session: its public name plus the on-disk envelope path. */
interface ResolvedSessionEntry {
  name: string;
  path: string;
}

/** Public name for an explicit path: directory sessions keep their stem. */
function sessionNameForPath(sessionsDir: string, filePath: string): string {
  const root = path.resolve(sessionsDir);
  const resolved = path.resolve(filePath);
  const relative = path.relative(root, resolved);
  if (relative && !relative.startsWith("..") && !path.isAbsolute(relative)) {
    const parts = relative.split(/[\\/]/).filter(Boolean);
    if (parts.length === 3 && parts[2] === "session.jsonl") {
      return `${parts[1]}.jsonl`;
    }
  }
  return path.basename(resolved);
}

/** Resolve a session name or path to its public name and envelope path. */
function resolveSessionEntry(
  sessionsDir: string,
  requested: string,
): ResolvedSessionEntry | null {
  const name = requested.trim();
  if (!name) return null;
  // Explicit paths keep their historical resolution (they may point outside
  // the sessions root); bare names resolve through either layout.
  if (!/[\\/]/.test(name) && !path.isAbsolute(name)) {
    const resolved = new SessionLayout(sessionsDir).resolve(name);
    if (resolved !== null) return { name: resolved.name, path: resolved.sessionPath };
  }
  const candidates = name.endsWith(".jsonl") ? [name] : [`${name}.jsonl`, name];
  for (const candidate of candidates) {
    const resolved = path.resolve(sessionsDir, candidate);
    try {
      if (fs.statSync(resolved).isFile()) {
        return { name: sessionNameForPath(sessionsDir, resolved), path: resolved };
      }
    } catch {
      // try the next candidate
    }
  }
  return null;
}

/** Whitespace-collapsed, length-capped payload preview for `sessions show`. */
function previewText(value: unknown, max = 90): string {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length > max ? text.slice(0, max) + "…" : text;
}

/** One rendered envelope line for the human `sessions show` output. */
function renderSessionEvent(event: Record<string, any>): string {
  const seq = typeof event.seq === "number" ? String(event.seq).padStart(3) : "  ?";
  const from = String(event.from ?? "?");
  const to = String(event.to ?? "?");
  const kind = String(event.kind ?? "?");
  const payload = event.payload ?? {};
  let summary = "";
  if (kind === "message") {
    summary = previewText(payload.text);
  } else if (kind === "consult") {
    summary = `ask: ${previewText(payload.ask)}`;
  } else if (kind === "proposal") {
    summary = `${previewText(payload.title)} — ${previewText(payload.answer)}`;
  } else if (kind === "delegation") {
    summary = `work: ${previewText(payload.work)}`;
  } else if (kind === "deliverable") {
    summary = `result: ${previewText(payload.result)}`;
  } else if (kind === "review") {
    summary = `verdict: ${previewText(payload.verdict)}`;
  } else if (kind === "decision") {
    summary = previewText(payload.decision);
  }
  return `  ${seq} ${from} -> ${to} ${kind}${summary ? ` — ${summary}` : ""}`;
}

/** `sessions [--json] [--limit N]`: the human table or a stable JSON array. */
function listSessionsCommand(
  sessionsDir: string,
  jsonMode: boolean,
  limit: number | undefined,
  io: CliIO,
): number {
  let listings: SessionListing[];
  try {
    listings = listSessions(sessionsDir);
  } catch {
    if (jsonMode) io.log("[]");
    else io.log(`no session files in ${sessionsDir}`);
    return 0;
  }
  if (listings.length === 0) {
    if (jsonMode) io.log("[]");
    else io.log(`no session files in ${sessionsDir}`);
    return 0;
  }
  const rows = limit === undefined ? listings : listings.slice(0, limit);
  if (jsonMode) {
    io.log(
      JSON.stringify(
        rows.map((item) => ({
          name: item.name,
          title: item.title,
          envelopes: item.count,
          updated: item.updated,
          error: item.error,
          pinned: item.pinned,
          archived: item.archived,
        })),
      ),
    );
    return 0;
  }
  io.log(
    `${padTrunc("session", 28)} ${padTrunc("title", 44)} ` +
      `${"envelopes".padStart(9)} updated`,
  );
  for (const item of rows) {
    const marker = item.error ? `  [error: ${item.error}]` : "";
    const prefix = `${item.pinned ? "*" : ""}${item.archived ? "A" : ""}`;
    const sessionLabel = prefix ? `${prefix} ${item.name}` : item.name;
    io.log(
      `${padTrunc(sessionLabel, 28)} ${padTrunc(item.title, 44)} ` +
        `${String(item.count).padStart(9)} ${item.updated}${marker}`,
    );
  }
  return 0;
}

/** `sessions show <name> [--json] [--limit N]`: summary + protocol envelopes. */
function showSession(
  sessionsDir: string,
  names: string[],
  jsonMode: boolean,
  limit: number | undefined,
  io: CliIO,
): number {
  if (names.length === 0) {
    io.error("[error] no session name: sessions show <name> [--json] [--limit <n>]");
    io.error("Run 'two-brothers sessions --help'.");
    return 2;
  }
  if (names.length > 1) {
    io.error(`[error] unexpected argument: ${names.slice(1).join(" ")}`);
    io.error(`Usage: ${commandUsage("sessions")}`);
    io.error("Run 'two-brothers sessions --help'.");
    return 2;
  }
  const requested = names[0];
  const entry = resolveSessionEntry(sessionsDir, requested);
  if (entry === null) {
    io.error(`Unknown session: ${requested} (in ${path.resolve(sessionsDir)})`);
    io.error("Run 'two-brothers sessions' for the session list.");
    return 2;
  }
  const filePath = entry.path;
  const scan = scanSessionFile(filePath, entry.name);
  if (scan.error !== null && scan.title === "(unreadable)") {
    io.error(`[error] ${scan.error}`);
    return 1;
  }
  const total = scan.events.length;
  const events = limit === undefined ? scan.events : scan.events.slice(0, limit);
  const meta =
    new SessionMetadataStore(sessionsDir, new SessionLayout(sessionsDir)).get(entry.name) ?? null;
  const pinned = meta?.pinned === true;
  const archived = meta?.archived === true;
  if (jsonMode) {
    io.log(
      JSON.stringify({
        name: scan.name,
        title: scan.title,
        envelopes: scan.count,
        updated: scan.updated,
        error: scan.error,
        pinned,
        archived,
        events,
      }),
    );
    return 0;
  }
  io.log(`session: ${scan.name}`);
  io.log(`title: ${scan.title}`);
  io.log(`envelopes: ${scan.count}`);
  io.log(`updated: ${scan.updated}`);
  io.log(`pinned: ${pinned}`);
  io.log(`archived: ${archived}`);
  if (scan.error) io.log(`error: ${scan.error}`);
  if (events.length === 0) {
    io.log(
      total === 0
        ? "events: (none)"
        : `events: (none shown; ${total} hidden by --limit ${limit ?? 0})`,
    );
    return 0;
  }
  io.log("events:");
  for (const event of events) io.log(renderSessionEvent(event));
  if (limit !== undefined && limit < total) {
    io.log(`  … ${total - limit} more envelope(s); raise --limit to see them`);
  }
  return 0;
}

/** Shared diagnostic for a bad `sessions` subcommand invocation: exit 2. */
function sessionsUsageError(message: string, io: CliIO): number {
  io.error(`[error] ${message}`);
  io.error(`Usage: ${commandUsage("sessions")}`);
  io.error("Run 'two-brothers sessions --help'.");
  return 2;
}

/**
 * `sessions pin|unpin <name> [--json]`: set or clear a session's pinned flag.
 * Idempotent; unknown sessions return a typed error.
 */
function setSessionPinnedCommand(
  sessionsDir: string,
  args: string[],
  pinned: boolean,
  jsonMode: boolean,
  io: CliIO,
): number {
  if (args.length === 0) {
    return sessionsUsageError(
      `no session name: sessions ${pinned ? "pin" : "unpin"} <name> [--json]`,
      io,
    );
  }
  if (args.length > 1) {
    return sessionsUsageError(`unexpected argument: ${args.slice(1).join(" ")}`, io);
  }
  const requested = args[0];
  const entry = resolveSessionEntry(sessionsDir, requested);
  if (entry === null) {
    io.error(`[error] session not found: ${requested} (in ${path.resolve(sessionsDir)})`);
    return 1;
  }
  const layout = new SessionLayout(sessionsDir);
  const metadata = new SessionMetadataStore(sessionsDir, layout);
  metadata.save(entry.name, { pinned });
  if (jsonMode) {
    io.log(JSON.stringify({ name: entry.name, pinned }));
  } else {
    io.log(`${pinned ? "pinned" : "unpinned"} ${entry.name}`);
  }
  return 0;
}

/**
 * `sessions archive|unarchive <name> [--json]`: set or clear a session's archived flag.
 * Idempotent; unknown sessions return a typed error.
 */
function setSessionArchivedCommand(
  sessionsDir: string,
  args: string[],
  archived: boolean,
  jsonMode: boolean,
  io: CliIO,
): number {
  if (args.length === 0) {
    return sessionsUsageError(
      `no session name: sessions ${archived ? "archive" : "unarchive"} <name> [--json]`,
      io,
    );
  }
  if (args.length > 1) {
    return sessionsUsageError(`unexpected argument: ${args.slice(1).join(" ")}`, io);
  }
  const requested = args[0];
  const entry = resolveSessionEntry(sessionsDir, requested);
  if (entry === null) {
    io.error(`[error] session not found: ${requested} (in ${path.resolve(sessionsDir)})`);
    return 1;
  }
  const layout = new SessionLayout(sessionsDir);
  const metadata = new SessionMetadataStore(sessionsDir, layout);
  metadata.save(entry.name, { archived });
  if (jsonMode) {
    io.log(JSON.stringify({ name: entry.name, archived }));
  } else {
    io.log(`${archived ? "archived" : "unarchived"} ${entry.name}`);
  }
  return 0;
}

/**
 * `sessions search <query> [--json] [--limit N]`: full-text search over every
 * session document (`src/sessionsearch.ts`, newest session first). Human
 * output is a `N matches in M sessions` header plus one
 * `<session>  <field>  <snippet>` line per hit; `--json` prints the exact
 * `SessionSearchResult` object. No matches prints "no matches" and exits 0; a
 * too-short/absent query or a bad flag is a usage error (exit 2).
 */
function searchSessionsCommand(
  sessionsDir: string,
  args: string[],
  jsonMode: boolean,
  limit: number | undefined,
  io: CliIO,
): number {
  const query = args.join(" ").trim();
  if (!query) {
    return sessionsUsageError("no search query: sessions search <query> [--json] [--limit <n>]", io);
  }
  if (query.length < SEARCH_MIN_QUERY_CHARS) {
    return sessionsUsageError(
      `query must be at least ${SEARCH_MIN_QUERY_CHARS} characters`,
      io,
    );
  }
  // Fail-soft corpus load: a missing sessions dir is an empty corpus and a
  // corrupt session file is skipped by `loadSessionDocs`.
  const loaded = loadSessionDocs(sessionsDir);
  const result = searchSessions(loaded.docs, query, limit === undefined ? {} : { limit });
  if (jsonMode) {
    io.log(JSON.stringify(result));
    return 0;
  }
  if (result.hits.length === 0) {
    io.log("no matches");
    return 0;
  }
  io.log(`${result.hits.length} matches in ${result.scanned_sessions} sessions`);
  for (const hit of result.hits) {
    io.log(`${hit.session}  ${hit.field}  ${hit.snippet}`);
  }
  return 0;
}

/**
 * One session as an export document (`src/sessionsearch.ts` shape), tolerant
 * like `sessions show`: corrupt lines are skipped, the `<name>.meta.json`
 * sidecar title wins over the derived one, and the file mtime supplies
 * `updated` (Unix seconds) for the export header. `null` when unreadable.
 */
function exportDocForCli(
  sessionsDir: string,
  filePath: string,
  sessionName?: string,
): SessionSearchDoc | null {
  const name = sessionName ?? path.basename(filePath);
  const scan = scanSessionFile(filePath, name);
  if (scan.title === "(unreadable)") return null;
  const stem = name.replace(/\.jsonl$/, "");
  const meta = new SessionMetadataStore(
    sessionsDir,
    new SessionLayout(sessionsDir),
  ).get(name);
  const metaTitle = meta !== null && typeof meta.title === "string" ? meta.title.trim() : "";
  const workspaceId =
    meta !== null && typeof meta.workspace_id === "string" && meta.workspace_id
      ? meta.workspace_id
      : null;
  let updated: number | null = null;
  try {
    updated = Math.floor(fs.statSync(filePath).mtimeMs / 1000);
  } catch {
    updated = null;
  }
  return {
    name,
    title: metaTitle || scan.title || stem,
    events: scan.events as unknown as SessionSearchDoc["events"],
    workspace_id: workspaceId,
    updated,
  };
}

/**
 * `sessions export <name> [--format markdown|json|html] [--output <path>]`:
 * default markdown on stdout; `--output <path>` writes the file and prints a
 * short `wrote <path>` confirmation to stderr (`--output -` means stdout).
 * Session names resolve with or without the `.jsonl` suffix. A missing
 * session is a runtime error (exit 1, the run/selftest convention); a bad
 * format, missing/extra name or unknown flag is a usage error (exit 2).
 */
function exportSessionCommand(
  sessionsDir: string,
  args: string[],
  formatRaw: unknown,
  outputRaw: unknown,
  io: CliIO,
): number {
  if (args.length === 0) {
    return sessionsUsageError(
      "no session name: sessions export <name> [--format markdown|json|html] [--output <path>]",
      io,
    );
  }
  if (args.length > 1) {
    return sessionsUsageError(`unexpected argument: ${args.slice(1).join(" ")}`, io);
  }
  const format = (typeof formatRaw === "string" ? formatRaw : "markdown").trim().toLowerCase();
  if (format !== "markdown" && format !== "json" && format !== "html") {
    return sessionsUsageError(`unknown export format: ${format} (use markdown, json or html)`, io);
  }
  const requested = args[0];
  const entry = resolveSessionEntry(sessionsDir, requested);
  if (entry === null) {
    io.error(`[error] session not found: ${requested} (in ${path.resolve(sessionsDir)})`);
    return 1;
  }
  const filePath = entry.path;
  const doc = exportDocForCli(sessionsDir, filePath, entry.name);
  if (doc === null) {
    io.error(`[error] cannot read session file: ${filePath}`);
    return 1;
  }
  const body =
    format === "markdown"
      ? sessionToMarkdown(doc)
      : format === "json"
        ? sessionToJsonString(doc)
        : sessionToHtmlString(doc);
  const output = typeof outputRaw === "string" ? outputRaw.trim() : "";
  if (!output || output === "-") {
    // the renderers end with exactly one newline; `io.log` adds one itself
    io.log(body.endsWith("\n") ? body.slice(0, -1) : body);
    return 0;
  }
  try {
    fs.writeFileSync(output, body, "utf-8");
  } catch (exc) {
    io.error(
      `[error] cannot write ${output}: ${exc instanceof Error ? exc.message : String(exc)}`,
    );
    return 1;
  }
  io.error(`wrote ${path.resolve(output)}`);
  return 0;
}

/**
 * `sessions fork <name> [--at <seq>] [--name <new>]`: copy a session (or its
 * first `--at` envelopes) into a NEW session file and print the new name.
 * `--json` prints the fork result object instead of the human line. A missing
 * source, an out-of-range `--at`, an invalid/taken `--name` or a write
 * failure is a runtime error (exit 1); a non-numeric `--at`, a missing/extra
 * name or an unknown flag is a usage error (exit 2).
 */
function forkSessionCommand(
  sessionsDir: string,
  args: string[],
  atRaw: unknown,
  nameRaw: unknown,
  jsonMode: boolean,
  io: CliIO,
): number {
  if (args.length === 0) {
    return sessionsUsageError(
      "no session name: sessions fork <name> [--at <seq>] [--name <new>]",
      io,
    );
  }
  if (args.length > 1) {
    return sessionsUsageError(`unexpected argument: ${args.slice(1).join(" ")}`, io);
  }
  const atText = typeof atRaw === "string" ? atRaw.trim() : "";
  let atSeq: number | undefined;
  if (atText !== "") {
    if (!/^[1-9]\d*$/.test(atText)) {
      io.error(`[error] invalid --at: ${String(atRaw)} (use a positive integer envelope seq)`);
      return 2;
    }
    atSeq = Number.parseInt(atText, 10);
  }
  const requested = args[0];
  const entry = resolveSessionEntry(sessionsDir, requested);
  if (entry === null) {
    io.error(`[error] session not found: ${requested} (in ${path.resolve(sessionsDir)})`);
    return 1;
  }
  const sourceName = entry.name;
  let result;
  try {
    result = forkSession(sessionsDir, sourceName, {
      ...(atSeq === undefined ? {} : { atSeq }),
      ...(nameRaw === undefined ? {} : { name: String(nameRaw) }),
    });
  } catch (exc) {
    if (exc instanceof SessionForkError) {
      io.error(`[error] ${exc.message}`);
      return 1;
    }
    throw exc;
  }
  if (jsonMode) {
    io.log(JSON.stringify(result));
    return 0;
  }
  io.log(
    `forked ${result.name} from ${result.forked_from.name} at seq ${result.forked_from.seq} ` +
      `(${result.events} envelope(s); title: ${result.title})`,
  );
  return 0;
}

/**
 * `sessions rewind <name> --turns <n>`: drop the last n operator turns from
 * one persisted session and print what actually happened (the pure helper's
 * honest cut reason). `--turns` is a strict integer 1..100: a bad value is a
 * usage error (exit 2); a missing/corrupt session exits 1. A cut that removes
 * nothing is a success with an honest reason, never a fake error.
 */
function rewindSessionCommand(
  sessionsDir: string,
  args: string[],
  turnsRaw: unknown,
  jsonMode: boolean,
  io: CliIO,
): number {
  if (args.length === 0) {
    return sessionsUsageError("no session name: sessions rewind <name> --turns <n>", io);
  }
  if (args.length > 1) {
    return sessionsUsageError(`unexpected argument: ${args.slice(1).join(" ")}`, io);
  }
  if (turnsRaw === undefined) {
    return sessionsUsageError("missing --turns: sessions rewind <name> --turns <1-100>", io);
  }
  const text = String(turnsRaw).trim();
  const parsed = validateRewindTurns(/^\d+$/.test(text) ? Number.parseInt(text, 10) : Number.NaN);
  if (!parsed.ok) {
    io.error(`[error] ${parsed.error}`);
    return 2;
  }
  const requested = args[0];
  const entry = resolveSessionEntry(sessionsDir, requested);
  if (entry === null) {
    io.error(`[error] session not found: ${requested} (in ${path.resolve(sessionsDir)})`);
    return 1;
  }
  const filePath = entry.path;
  const name = entry.name;
  let result;
  try {
    result = rewindSession(new SessionStore(filePath), parsed.turns);
  } catch (exc) {
    io.error(`[error] ${exc instanceof Error ? exc.message : String(exc)}`);
    return 1;
  }
  const cut = result.cut;
  // Same operator action as the HTTP route: rewriting the transcript clears the
  // session's runtime-event sidecar (tool/approval history of the removed runs
  // is gone; the kept transcript remains). A clear failure is disclosed.
  let runtimeEventsCleared = false;
  let runtimeEventsClearError: string | null = null;
  if (result.rewritten) {
    try {
      runtimeEventsCleared = new RuntimeEventStore(
        path.join(sessionsDir, "runtime"),
        new SessionLayout(sessionsDir),
      ).delete(name);
    } catch (exc) {
      runtimeEventsClearError = exc instanceof Error ? exc.message : String(exc);
    }
  }
  if (jsonMode) {
    io.log(
      JSON.stringify({
        name,
        rewritten: result.rewritten,
        kept: cut.keptCount,
        removed: cut.removedCount,
        turns: cut.turns,
        requested_turns: cut.requestedTurns,
        stopped_at_compaction: cut.stoppedAtCompaction,
        stops_before: cut.stopsBefore,
        reason: cut.reason,
        runtime_events_cleared: runtimeEventsCleared,
        ...(runtimeEventsClearError === null
          ? {}
          : { runtime_events_clear_error: runtimeEventsClearError }),
      }),
    );
    return 0;
  }
  const sidecarNote =
    runtimeEventsClearError !== null
      ? `; could not clear the tool/approval history sidecar: ${runtimeEventsClearError}`
      : runtimeEventsCleared
        ? "; cleared the tool/approval history sidecar (the transcript is kept)"
        : "";
  io.log(
    result.rewritten
      ? `rewound ${name}: ${cut.reason}${sidecarNote}`
      : `nothing to rewind in ${name}: ${cut.reason}`,
  );
  return 0;
}

/**
 * `sessions lock [--sessions-dir D] [--json]`: read-only writer-lock status.
 * Reports absent/live/stale/unknown/malformed with owner/pid/created and a
 * bounded human line. Exit 0 always (status is diagnostic, not an error).
 */
function lockSessionCommand(
  sessionsDir: string,
  args: string[],
  jsonMode: boolean,
  io: CliIO,
): number {
  if (args.length > 0) {
    return sessionsUsageError(`unexpected argument: ${args.join(" ")}`, io);
  }
  const status = inspectSessionWriterLock(sessionsDir);
  if (jsonMode) {
    io.log(JSON.stringify(status));
  } else {
    io.log(status.detail);
  }
  return 0;
}

/**
 * `sessions unlock [--sessions-dir D] [--force] [--json]`: remove only the
 * exact inspected `.writer.json` lock file, identity-checked before unlink.
 * Live locks are refused (exit 1). Malformed/unknown-shape/unknown-liveness
 * locks require --force. Absent lock is an honest no-op (exit 0).
 */
function unlockSessionCommand(
  sessionsDir: string,
  args: string[],
  force: boolean,
  jsonMode: boolean,
  io: CliIO,
): number {
  if (args.length > 0) {
    return sessionsUsageError(`unexpected argument: ${args.join(" ")}`, io);
  }
  const result = unlockSessionWriterLock(sessionsDir, { force });
  if (jsonMode) {
    io.log(JSON.stringify(result));
  } else if (result.action === "removed") {
    const r = result.removed;
    io.log(
      `removed ${result.status.state} writer lock: owner=${r?.owner ?? "unknown"} pid=${r?.pid ?? "unknown"} created=${r?.created ?? "unknown"}`,
    );
  } else if (result.action === "absent") {
    io.log("no writer lock");
  } else {
    io.error(`[error] ${result.detail}`);
  }
  return result.ok ? 0 : 1;
}

/**
 * `sessions repair <name> [--dry-run] [--json]`: repair one repairable session
 * corruption (a torn trailing JSONL record). Unknown name, live writer lock,
 * interior corruption, multiple bad lines or any ambiguity are refusals: exit 1,
 * nothing written. A clean session is a no-op (exit 0).
 */
function repairSessionCommand(
  sessionsDir: string,
  args: string[],
  dryRun: boolean,
  jsonMode: boolean,
  io: CliIO,
): number {
  if (args.length === 0) {
    return sessionsUsageError(
      "no session name: sessions repair <name> [--sessions-dir <dir>] [--dry-run] [--json]",
      io,
    );
  }
  if (args.length > 1) {
    return sessionsUsageError(`unexpected argument: ${args.slice(1).join(" ")}`, io);
  }
  const requested = args[0];
  const result = sanitizeRepairResult(repairSession(sessionsDir, requested, { dryRun }));

  if (jsonMode) {
    io.log(JSON.stringify(result));
    return result.ok ? 0 : 1;
  }

  if (result.reason === "unknown-session") {
    io.error(`[error] unknown session: ${requested} (in ${path.resolve(sessionsDir)})`);
    return 1;
  }
  if (result.reason === "live-writer-lock") {
    io.error(
      `[error] sessions store is locked by a live writer; refusing to repair ${result.name || requested}`,
    );
    return 1;
  }
  if (result.ok && !result.repaired) {
    io.log(`nothing to repair: ${result.name}`);
    return 0;
  }
  if (result.ok && result.repaired) {
    if (result.dry_run) {
      io.log(
        `dry run — would repair ${result.name}: drop ${result.dropped_bytes} byte(s) of torn trailing record`,
      );
    } else {
      io.log(`repaired ${result.name}: dropped ${result.dropped_bytes} byte(s) of torn trailing record`);
    }
    return 0;
  }

  const detail = result.reason ? ` (${result.reason})` : "";
  io.error(`[error] cannot repair ${result.name || requested}${detail}`);
  return 1;
}

/**
 * `sessions undo <name> [--run <id>] [--apply] [--discard] [--json]`: preview,
 * apply or discard one run's captured file mutations through the shared
 * workspace-history store (`src/workspacehistory.ts`, `<sessions>/undo`) and
 * the session's linked workspace (`*.meta.json` -> `workspaces.json`). The
 * server is not required: the store and the workspace link are both persisted.
 * Default is a read-only preview. Exit codes: 1 for an unknown session/record
 * (or an unreadable/unusable record and per-file apply failures), 2 for a
 * usage error.
 */
function undoSessionCommand(
  sessionsDir: string,
  args: string[],
  runRaw: unknown,
  applyMode: boolean,
  discardMode: boolean,
  jsonMode: boolean,
  io: CliIO,
): number {
  const usage =
    "no session name: sessions undo <name> [--run <id>] [--apply] [--discard] [--json]";
  if (args.length === 0) return sessionsUsageError(usage, io);
  if (args.length > 1) return sessionsUsageError(`unexpected argument: ${args.slice(1).join(" ")}`, io);
  if (applyMode && discardMode) {
    return sessionsUsageError("--apply and --discard are mutually exclusive", io);
  }
  const requested = args[0];
  const entry = resolveSessionEntry(sessionsDir, requested);
  if (entry === null) {
    io.error(`[error] session not found: ${requested} (in ${path.resolve(sessionsDir)})`);
    return 1;
  }
  const name = entry.name;
  const store = path.join(sessionsDir, "undo");

  let runId: string;
  if (typeof runRaw === "string" && runRaw.trim() !== "") {
    runId = runRaw.trim();
    let record: WorkspaceUndoRecord;
    try {
      record = loadUndoRecord(store, runId);
    } catch (exc) {
      return undoCliError(exc, io);
    }
    if (record.session !== undefined && record.session !== name) {
      io.error(`[error] no undo record for run ${runId} in ${name}`);
      return 1;
    }
  } else {
    const newest = listUndoRecords(store).find((entry) => entry.session === name);
    if (newest === undefined) {
      io.error(`[error] no undo record for ${name} (in ${path.resolve(store)})`);
      return 1;
    }
    runId = newest.run_id;
  }

  if (discardMode) {
    // Discard only deletes the record and unreferenced blobs: it does not need
    // a workspace link, so cleanup still works after the workspace is gone.
    let discarded = false;
    try {
      discarded = discardUndo(store, runId);
    } catch (exc) {
      return undoCliError(exc, io);
    }
    if (!discarded) {
      io.error(`[error] no undo record for run ${runId}`);
      return 1;
    }
    const gc = collectOrphanBlobs(store);
    if (jsonMode) {
      io.log(
        JSON.stringify({
          discarded: true,
          session: name,
          run_id: runId,
          ...(gc.removed.length > 0 ? { blobs_removed: gc.removed.length } : {}),
          ...(gc.diagnostics.length > 0 ? { gc_diagnostics: gc.diagnostics } : {}),
        }),
      );
      return 0;
    }
    io.log(
      `discarded the undo record for ${name} (run ${runId}); ` +
        `removed ${gc.removed.length} unreferenced blob(s)`,
    );
    if (gc.skipped !== undefined) io.error(`[warning] blob collection skipped: ${gc.skipped}`);
    return 0;
  }

  // The session's workspace link is the authority (same rule the HTTP route
  // applies through the live registry); a session without a link or a record
  // from another workspace is refused instead of restoring into a guess.
  const meta = new SessionMetadataStore(
    sessionsDir,
    new SessionLayout(sessionsDir),
  ).get(name);
  const workspaceId =
    meta !== null && typeof meta.workspace_id === "string" ? meta.workspace_id.trim() : "";
  const linked =
    workspaceId === ""
      ? null
      : new WorkspaceRegistry(path.join(sessionsDir, "workspaces.json")).get(workspaceId);
  if (linked === null) {
    io.error(
      workspaceId === ""
        ? `[error] session ${name} has no linked workspace; undo needs a workspace-bound run`
        : `[error] session ${name} links to an unregistered workspace (${workspaceId})`,
    );
    return 1;
  }
  const workspaceRoot = linked.path;

  if (applyMode) {
    let result;
    try {
      result = applyUndo(store, runId, workspaceRoot);
    } catch (exc) {
      return undoCliError(exc, io);
    }
    const statusCount = (status: string): number =>
      result.entries.filter((entry) => entry.preview_status === status).length;
    const counts = {
      applicable: statusCount("applicable"),
      created: statusCount("created"),
      deleted: statusCount("deleted"),
      changed_since: statusCount("changed-since"),
      skipped: statusCount("skipped"),
      missing: statusCount("missing"),
      total: result.entries.length,
    };
    if (jsonMode) {
      io.log(
        JSON.stringify({
          session: name,
          run_id: runId,
          workspace_root: result.workspace_root,
          applied: result.applied,
          refused: result.refused,
          failed: result.failed,
          files: result.entries,
          counts,
          ...(result.omitted !== undefined ? { omitted: result.omitted } : {}),
        }),
      );
    } else {
      io.log(
        `applied ${result.applied}, refused ${result.refused}, failed ${result.failed} ` +
          `in ${name} (run ${runId})`,
      );
      for (const entry of result.entries) {
        const note = entry.reason !== undefined ? ` — ${entry.reason}` : "";
        io.log(`  ${entry.status.padEnd(8)} ${entry.action.padEnd(6)} ${entry.path}${note}`);
      }
      if (result.omitted !== undefined) {
        io.log(`  ${result.omitted.entries} more mutation(s) were not captured (${result.omitted.reason})`);
      }
    }
    return result.failed > 0 ? 1 : 0;
  }

  let preview;
  try {
    preview = previewUndo(store, runId, workspaceRoot);
  } catch (exc) {
    return undoCliError(exc, io);
  }
  if (jsonMode) {
    io.log(
      JSON.stringify({
        session: name,
        run_id: runId,
        workspace_root: preview.workspace_root,
        created_at: preview.created_at,
        statuses: preview.entries,
        counts: preview.counts,
        ...(preview.omitted !== undefined ? { omitted: preview.omitted } : {}),
      }),
    );
    return 0;
  }
  io.log(`session: ${name}`);
  io.log(`run: ${runId}`);
  io.log(`workspace: ${preview.workspace_root}`);
  io.log(`created: ${preview.created_at || "(unknown)"}`);
  io.log(
    `${preview.counts.total} file(s): ${preview.counts.applicable} applicable, ` +
      `${preview.counts.created} created, ${preview.counts.deleted} deleted, ` +
      `${preview.counts.changed_since} changed-since, ${preview.counts.skipped} skipped, ` +
      `${preview.counts.missing} missing`,
  );
  for (const entry of preview.entries) {
    const note = entry.reason !== undefined ? ` — ${entry.reason}` : "";
    io.log(`  ${entry.status.padEnd(12)} ${entry.action.padEnd(6)} ${entry.path}${note}`);
  }
  if (preview.omitted !== undefined) {
    io.log(`${preview.omitted.entries} more mutation(s) were not captured (${preview.omitted.reason})`);
  }
  io.log("preview only; pass --apply to restore these files or --discard to drop the record");
  return 0;
}

/** Map a workspace-undo store error to the CLI's honest exit code + one line. */
function undoCliError(exc: unknown, io: CliIO): number {
  if (exc instanceof WorkspaceUndoError) {
    io.error(`[error] ${exc.message}`);
    return exc.code === "invalid_run_id" ? 2 : 1;
  }
  io.error(`[error] ${exc instanceof Error ? exc.message : String(exc)}`);
  return 1;
}

/** `sessions migrate`: move flat sessions into project/session directories. */
function migrateSessionsCommand(
  sessionsDir: string,
  jsonMode: boolean,
  dryRun: boolean,
  force: boolean,
  io: CliIO,
): number {
  let result;
  const missingWorkspaces = new Set<string>();
  try {
    const registry = new WorkspaceRegistry(path.join(sessionsDir, "workspaces.json"));
    result = migrateFlatSessions(sessionsDir, {
      dryRun,
      force,
      workspacePathFor: (id) => {
        const workspacePath = registry.get(id)?.path ?? null;
        if (workspacePath === null) missingWorkspaces.add(id);
        return workspacePath;
      },
    });
  } catch (exc) {
    io.error(`[error] ${exc instanceof Error ? exc.message : String(exc)}`);
    return 1;
  }
  if (missingWorkspaces.size > 0) {
    io.error(
      `[warning] workspace registry did not resolve: ${[...missingWorkspaces].sort().join(", ")} ` +
        "(affected sessions were grouped under _global)",
    );
  }
  if (jsonMode) {
    io.log(JSON.stringify(result, null, 2));
  } else {
    if (result.entries.length === 0) io.log(`no flat sessions in ${sessionsDir}`);
    for (const entry of result.entries) {
      if (entry.status === "migrated") {
        io.log(
          `${dryRun ? "would migrate" : "migrated"} ${entry.name} -> ${entry.targetPath}`,
        );
      } else if (entry.status === "already") {
        io.log(`already migrated ${entry.name}`);
      } else {
        io.error(
          `[error] ${entry.name}: ${entry.status}` +
            (entry.detail ? `: ${entry.detail}` : ""),
        );
      }
    }
    io.log(`layout: ${result.layout}${dryRun ? " (dry run; nothing written)" : ""}`);
  }
  return result.entries.some(
    (entry) => entry.status === "conflict" || entry.status === "error",
  )
    ? 1
    : 0;
}

async function importSessionCommand(
  sessionsDir: string,
  args: string[],
  nameRaw: unknown,
  jsonMode: boolean,
  dryRun: boolean,
  force: boolean,
  io: CliIO,
): Promise<number> {
  if (args.length === 0) {
    return sessionsUsageError(
      "no import file: sessions import <file> [--name <name>] [--sessions-dir <dir>] [--force] [--dry-run] [--json]",
      io,
    );
  }
  if (args.length > 1) {
    return sessionsUsageError(`unexpected argument: ${args.slice(1).join(" ")}`, io);
  }
  const file = args[0];
  const result = await importSession({
    sessionsDir,
    file,
    name: typeof nameRaw === "string" && nameRaw.trim() ? nameRaw : undefined,
    force,
    dryRun,
  });
  if (!result.ok) {
    if (jsonMode) {
      io.log(
        JSON.stringify({
          ok: false,
          error: result.error,
          kind: result.kind,
          ...(result.issues ? { issues: result.issues } : {}),
        }),
      );
    } else {
      io.error(`[error] ${result.error}`);
      if (result.issues) {
        for (const issue of result.issues) io.error(`  - ${issue}`);
      }
    }
    return result.kind === "usage" ? 2 : 1;
  }
  if (jsonMode) {
    io.log(
      JSON.stringify({
        ok: true,
        name: result.name,
        path: result.path,
        layout: result.layout,
        envelopes: result.envelopes,
        renumbered: result.renumbered,
        dry_run: result.dry_run,
        replaced: result.replaced,
      }),
    );
  } else if (result.dry_run) {
    io.log(
      `dry run вЂ” would import ${result.envelopes} envelope(s) into ${result.name} (${result.layout}, ${result.replaced ? "replace" : "new"})`,
    );
  } else {
    io.log(
      `${result.replaced ? "replaced" : "imported"} ${result.name}: ${result.envelopes} envelope(s)${result.renumbered ? " (seq renumbered 1..N)" : ""} -> ${result.path}`,
    );
  }
  return 0;
}

async function backupSessionsCommand(
  sessionsDir: string | undefined,
  outDir: string | undefined,
  jsonMode: boolean,
  dryRun: boolean,
  force: boolean,
  compress: boolean,
  io: CliIO,
): Promise<number> {
  if (typeof sessionsDir !== "string" || !sessionsDir.trim()) {
    const msg = "missing --sessions-dir";
    if (jsonMode) {
      io.log(JSON.stringify({ ok: false, error: msg }));
    } else {
      io.error(`[error] ${msg}`);
    }
    return 2;
  }
  if (typeof outDir !== "string" || !outDir.trim()) {
    const msg = "missing --out";
    if (jsonMode) {
      io.log(JSON.stringify({ ok: false, error: msg }));
    } else {
      io.error(`[error] ${msg}`);
    }
    return 2;
  }
  const result = await backupSessionsStore({
    sessionsDir,
    outDir,
    dryRun,
    force,
    compress,
  });
  if (!result.ok) {
    if (jsonMode) {
      io.log(JSON.stringify({ ok: false, error: result.error, kind: result.kind, ...(result.lock ? { lock: result.lock } : {}) }));
    } else {
      io.error(`[error] ${result.error}`);
    }
    return result.kind === "usage" ? 2 : 1;
  }
  if (jsonMode) {
    io.log(
      JSON.stringify(
        {
          ok: true,
          dryRun: result.dryRun,
          ...(result.compressed ? { compressed: true } : {}),
          outDir: result.outDir,
          notes: result.notes,
          manifest: result.manifest,
        },
        null,
        2,
      ),
    );
    return 0;
  }
  if (result.notes.length > 0) {
    for (const note of result.notes) io.log(`[warn] ${note}`);
  }
  if (result.dryRun) {
    io.log(`dry run — would copy ${result.manifest.totals.files} ${result.compressed ? "compressed " : ""}file(s), ${result.manifest.totals.bytes} bytes from ${result.manifest.source} to ${result.outDir}`);
  } else {
    io.log(`backed up ${result.manifest.totals.files} ${result.compressed ? "compressed " : ""}file(s), ${result.manifest.totals.bytes} bytes to ${result.outDir}`);
  }
  for (const inc of result.manifest.included_roots.slice(0, 20)) {
    io.log(`  included: ${inc.path} (${inc.kind})`);
  }
  if (result.manifest.included_roots.length > 20) {
    io.log(`  ... ${result.manifest.included_roots.length - 20} more included root(s)`);
  }
  if (result.manifest.excluded.length > 0) {
    io.log(`excluded ${result.manifest.excluded.length} entr(y/ies); see backup-manifest.json`);
  }
  io.log(`manifest: ${path.join(result.outDir, "backup-manifest.json")}`);
  return 0;
}

async function restoreSessionsCommand(
  fromDir: string | undefined,
  sessionsDir: string | undefined,
  jsonMode: boolean,
  dryRun: boolean,
  force: boolean,
  io: CliIO,
): Promise<number> {
  if (typeof fromDir !== "string" || !fromDir.trim()) {
    const msg = "missing --from";
    if (jsonMode) io.log(JSON.stringify({ ok: false, error: msg, kind: "usage" }));
    else io.error(`[error] ${msg}`);
    return 2;
  }
  if (typeof sessionsDir !== "string" || !sessionsDir.trim()) {
    const msg = "missing --sessions-dir";
    if (jsonMode) io.log(JSON.stringify({ ok: false, error: msg, kind: "usage" }));
    else io.error(`[error] ${msg}`);
    return 2;
  }
  const result = await restoreSessionsStore({
    fromDir,
    sessionsDir,
    dryRun,
    force,
  });
  if (!result.ok) {
    if (jsonMode) {
      io.log(
        JSON.stringify({
          ok: false,
          error: result.error,
          kind: result.kind,
          ...(result.issues ? { issues: result.issues } : {}),
          ...(result.lock ? { lock: result.lock } : {}),
        }),
      );
    } else {
      io.error(`[error] ${result.error}`);
      if (result.issues) {
        for (const issue of result.issues) io.error(`  - ${issue}`);
      }
    }
    return result.kind === "usage" ? 2 : 1;
  }
  if (jsonMode) {
    io.log(
      JSON.stringify(
        {
          ok: true,
          from: result.from,
          to: result.to,
          files: result.files,
          bytes: result.bytes,
          ignored: result.ignored,
          layout: result.layout,
          dry_run: result.dryRun,
          replaced: result.replaced,
          ...(result.notes.length > 0 ? { notes: result.notes } : {}),
          ...(result.warnings.length > 0 ? { warnings: result.warnings } : {}),
        },
        null,
        2,
      ),
    );
    return 0;
  }
  for (const note of result.notes) io.log(`[warn] ${note}`);
  for (const warning of result.warnings) io.log(`[warn] ${warning}`);
  if (result.dryRun) {
    io.log(
      `dry run — would restore ${result.files} file(s), ${result.bytes} bytes from ${result.from} to ${result.to}`,
    );
  } else {
    io.log(`restored ${result.files} file(s), ${result.bytes} bytes to ${result.to}`);
    io.log("restore complete");
  }
  if (result.ignored > 0) {
    io.log(`ignored ${result.ignored} extra backup file(s) not in manifest`);
  }
  return 0;
}

function gcSessionsCommand(
  sessionsDir: string,
  olderThanDaysRaw: unknown,
  dryRun: boolean,
  jsonMode: boolean,
  io: CliIO,
): number {
  try {
    const report = runSessionsGc({
      sessionsDir,
      olderThanDays: validateOlderThanDays(olderThanDaysRaw),
      dryRun,
    });
    if (jsonMode) {
      io.log(JSON.stringify(report));
    } else {
      io.log(formatSessionsGcHuman(report));
    }
    return report.totals.failed > 0 ? 1 : 0;
  } catch (exc) {
    if (exc instanceof SessionsGcError) {
      if (jsonMode) {
        io.log(
          JSON.stringify({
            ok: false,
            error: exc.message,
            exitCode: exc.exitCode,
          }),
        );
      } else {
        io.error(`[error] ${exc.message}`);
      }
      return exc.exitCode;
    }
    const msg = exc instanceof Error ? exc.message : String(exc);
    if (jsonMode) {
      io.log(JSON.stringify({ ok: false, error: msg, exitCode: 1 }));
    } else {
      io.error(`[error] ${msg}`);
    }
    return 1;
  }
}

function formatTrashBytes(bytes: number): string {
  return `${bytes} bytes`;
}

function printTrashEntryHuman(entry: { id: string; name: string; deleted_at: string; bytes: number }, io: CliIO): void {
  io.log(`${entry.id}\t${entry.name}\t${entry.deleted_at}\t${formatTrashBytes(entry.bytes)}`);
}

function trashSessionsCommand(
  sessionsDir: string,
  args: string[],
  values: Record<string, unknown>,
  jsonMode: boolean,
  io: CliIO,
): number {
  const action = args[0];
  if (action === undefined) {
    return sessionsUsageError(
      "missing trash subcommand: sessions trash list|restore|purge",
      io,
    );
  }
  if (action === "list") {
    if (args.length > 1) {
      return sessionsUsageError(`unexpected argument: ${args.slice(1).join(" ")}`, io);
    }
    try {
      const result = listTrash(sessionsDir);
      if (jsonMode) {
        // Additive only: the existing { entries, limited } shape is unchanged —
        // `entries` stays the same array of the same objects.
        io.log(
          JSON.stringify({
            ...result,
            retention_days: SESSION_TRASH_RETENTION_DAYS,
            summary: summarizeTrash(result.entries),
          }),
        );
      } else {
        if (result.entries.length === 0) {
          io.log(`no trash entries in ${path.resolve(sessionsDir)}`);
        } else {
          for (const entry of result.entries) printTrashEntryHuman(entry, io);
          if (result.limited) io.log(`(limited to ${result.entries.length} entries)`);
        }
        const summary = summarizeTrash(result.entries);
        const details = [
          `${summary.entries} ${summary.entries === 1 ? "entry" : "entries"}`,
        ];
        if (summary.oldest_days !== null) {
          details.push(`oldest ${summary.oldest_days} ${summary.oldest_days === 1 ? "day" : "days"}`);
        }
        details.push(`purge with: sessions trash purge --older-than-days ${SESSION_TRASH_RETENTION_DAYS}`);
        io.log(`retention: ${SESSION_TRASH_RETENTION_DAYS} days — ${details.join(", ")}`);
      }
      return 0;
    } catch (exc) {
      if (exc instanceof SessionTrashError) {
        io.error(`[error] ${exc.message}`);
        return exc.code === "locked" || exc.code === "not-found" || exc.code === "io" || exc.code === "unsafe" || exc.code === "conflict" ? 1 : 2;
      }
      io.error(`[error] ${exc instanceof Error ? exc.message : String(exc)}`);
      return 1;
    }
  }
  if (action === "restore") {
    const id = args[1];
    if (!id) return sessionsUsageError("no trash id: sessions trash restore <id> [--sessions-dir D] [--json]", io);
    if (args.length > 2) return sessionsUsageError(`unexpected argument: ${args.slice(2).join(" ")}`, io);
    try {
      const result = withTrashLock(sessionsDir, () => restoreTrashEntry(sessionsDir, id));
      if (jsonMode) io.log(JSON.stringify(result));
      else io.log(`restored ${result.name} (${id})`);
      return 0;
    } catch (exc) {
      if (exc instanceof SessionTrashError) {
        io.error(`[error] ${exc.message}`);
        if (exc.code === "invalid-id") return 2;
        return 1;
      }
      io.error(`[error] ${exc instanceof Error ? exc.message : String(exc)}`);
      return 1;
    }
  }
  if (action === "purge") {
    if (args.length > 1) return sessionsUsageError(`unexpected argument: ${args.slice(1).join(" ")}`, io);
    const rawDays = values["older-than-days"];
    // The flag stays explicit and preferred; omitting it applies the safe
    // default retention window. It never deletes without an explicit purge.
    const defaulted = rawDays === undefined;
    let days: number;
    if (defaulted) {
      days = SESSION_TRASH_RETENTION_DAYS;
    } else {
      const daysText = String(rawDays).trim();
      if (!/^\d+$/.test(daysText)) {
        return sessionsUsageError(`invalid --older-than-days: ${String(rawDays)}`, io);
      }
      days = Number.parseInt(daysText, 10);
      if (!Number.isInteger(days) || days <= 0) {
        return sessionsUsageError(`invalid --older-than-days: ${String(rawDays)}`, io);
      }
    }
    const dryRun = values["dry-run"] === true;
    try {
      const result = dryRun
        ? purgeTrash(sessionsDir, days, { dryRun: true })
        : withTrashLock(sessionsDir, () => purgeTrash(sessionsDir, days, { dryRun: false }));
      if (jsonMode) {
        // Additive: purged/bytes/dry_run are untouched; retention_days and
        // defaulted report which threshold was actually applied.
        io.log(JSON.stringify({ ...result, dry_run: dryRun, retention_days: days, defaulted }));
      } else {
        io.log(`${dryRun ? "would purge" : "purged"} ${result.purged} entr${result.purged === 1 ? "y" : "ies"} (${formatTrashBytes(result.bytes)})`);
        io.log(`retention: ${days} days${defaulted ? " (default)" : ""}`);
      }
      return 0;
    } catch (exc) {
      if (exc instanceof SessionTrashError) {
        io.error(`[error] ${exc.message}`);
        if (exc.code === "invalid-id") return 2;
        return 1;
      }
      io.error(`[error] ${exc instanceof Error ? exc.message : String(exc)}`);
      return 1;
    }
  }
  return sessionsUsageError(`unknown trash subcommand: ${action}`, io);
}

export async function doSessions(
  argv: string[],
  io: CliIO,
  style: CliStyle = plainCliStyle,
): Promise<number> {
  const parsed = parseCommandArgs(argv, SESSIONS_OPTIONS, "sessions", io, true);
  if (parsed === null) return 2;
  const { values, positionals } = parsed;
  if (isHelpRequested(values)) {
    io.log(renderCommandHelp("sessions", style));
    return 0;
  }
  const sessionsDir =
    typeof values["sessions-dir"] === "string" && values["sessions-dir"].trim()
      ? values["sessions-dir"]
      : defaultSessionsDir(process.cwd());
  const limitResult = parseLimit(values.limit, io);
  if (!limitResult.ok) return 2;
  const jsonMode = values.json === true;
  const subcommand = positionals[0];
  if (subcommand === undefined) {
    return listSessionsCommand(sessionsDir, jsonMode, limitResult.limit, io);
  }
  if (subcommand === "show") {
    return showSession(sessionsDir, positionals.slice(1), jsonMode, limitResult.limit, io);
  }
  if (subcommand === "search") {
    return searchSessionsCommand(
      sessionsDir,
      positionals.slice(1),
      jsonMode,
      limitResult.limit,
      io,
    );
  }
  if (subcommand === "export") {
    return exportSessionCommand(
      sessionsDir,
      positionals.slice(1),
      values.format,
      values.output,
      io,
    );
  }
  if (subcommand === "fork") {
    return forkSessionCommand(
      sessionsDir,
      positionals.slice(1),
      values.at,
      values.name,
      jsonMode,
      io,
    );
  }
  if (subcommand === "rewind") {
    return rewindSessionCommand(sessionsDir, positionals.slice(1), values.turns, jsonMode, io);
  }
  if (subcommand === "repair") {
    return repairSessionCommand(
      sessionsDir,
      positionals.slice(1),
      values["dry-run"] === true,
      jsonMode,
      io,
    );
  }
  if (subcommand === "undo") {
    return undoSessionCommand(
      sessionsDir,
      positionals.slice(1),
      values.run,
      values.apply === true,
      values.discard === true,
      jsonMode,
      io,
    );
  }
  if (subcommand === "migrate") {
    return migrateSessionsCommand(
      sessionsDir,
      jsonMode,
      values["dry-run"] === true,
      values.force === true,
      io,
    );
  }
  if (subcommand === "import") {
    return importSessionCommand(
      sessionsDir,
      positionals.slice(1),
      values.name,
      jsonMode,
      values["dry-run"] === true,
      values.force === true,
      io,
    );
  }
  if (subcommand === "backup") {
    const rawSessionsDir =
      typeof values["sessions-dir"] === "string" && values["sessions-dir"].trim()
        ? values["sessions-dir"]
        : undefined;
    return backupSessionsCommand(
      rawSessionsDir,
      typeof values.out === "string" ? values.out : undefined,
      jsonMode,
      values["dry-run"] === true,
      values.force === true,
      values.compress === true,
      io,
    );
  }
  if (subcommand === "restore") {
    const rawSessionsDir =
      typeof values["sessions-dir"] === "string" && values["sessions-dir"].trim()
        ? values["sessions-dir"]
        : undefined;
    return restoreSessionsCommand(
      typeof values.from === "string" ? values.from : undefined,
      rawSessionsDir,
      jsonMode,
      values["dry-run"] === true,
      values.force === true,
      io,
    );
  }
  if (subcommand === "gc") {
    return gcSessionsCommand(
      sessionsDir,
      values["older-than-days"],
      values["dry-run"] === true,
      jsonMode,
      io,
    );
  }
  if (subcommand === "pin") {
    return setSessionPinnedCommand(sessionsDir, positionals.slice(1), true, jsonMode, io);
  }
  if (subcommand === "unpin") {
    return setSessionPinnedCommand(sessionsDir, positionals.slice(1), false, jsonMode, io);
  }
  if (subcommand === "archive") {
    return setSessionArchivedCommand(sessionsDir, positionals.slice(1), true, jsonMode, io);
  }
  if (subcommand === "unarchive") {
    return setSessionArchivedCommand(sessionsDir, positionals.slice(1), false, jsonMode, io);
  }
  if (subcommand === "lock") {
    return lockSessionCommand(sessionsDir, positionals.slice(1), jsonMode, io);
  }
  if (subcommand === "unlock") {
    return unlockSessionCommand(
      sessionsDir,
      positionals.slice(1),
      values.force === true,
      jsonMode,
      io,
    );
  }
  if (subcommand === "trash") {
    return trashSessionsCommand(sessionsDir, positionals.slice(1), values, jsonMode, io);
  }
  // Kept as a thrown argument error (the long-standing contract for extra
  // positionals, covered by tests/cli.test.ts).
  throw new Error(
    `unexpected argument '${subcommand}' (sessions takes 'list', 'show', 'search', 'export', 'fork', 'rewind', 'repair', 'undo', 'migrate', 'import', 'backup', 'restore', 'gc', 'pin', 'unpin', 'archive', 'unarchive', 'lock', 'unlock' or 'trash')`,
  );
}

