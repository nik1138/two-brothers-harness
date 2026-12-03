/**
 * Environment diagnostics: `two-brothers doctor`.
 *
 * A pure, injectable reporter with two entry points:
 *
 *     runDoctor(options)        -> Promise<DoctorReport>   // never throws
 *     formatDoctorReport(report) -> string[]               // stable lines
 *
 * `runDoctor` runs a fixed set of checks in a deterministic order and never
 * prints, never throws and never mutates the environment beyond one
 * write+delete probe under the sessions directory. The network is only
 * touched by the `endpoint` check, through the injectable `fetchImpl`, and is
 * skipped entirely for the `mock` provider.
 *
 * Checks, in order:
 *
 *   engine       Node version against the package `engines` floor (>= 22.19)
 *   settings     sessions/settings.json: missing = warn, valid JSON = pass,
 *                unparseable = fail. The file's bytes are never echoed — a
 *                JSON.parse error message can quote them (API keys included).
 *   sessions-dir writability probe; a missing directory is a warn ("will be
 *                created on first run") because doctor must not create it
 *   sessions-integrity read-only session JSONL integrity scan across both layouts:
 *                enumerates flat and directory session files (bounded to 500 files,
 *                4 MiB per file, 16 MiB total), classifies ok/torn-trailing/
 *                interior-corrupt/unreadable, and detects leftover backup/restore
 *                staging entries at the store root. Missing dir skips (sessions-dir's
 *                business); any issue or leftover warns, never fails.
 *   storage      read-only session store footprint: session count and bytes
 *                split by layout (flat/dirs) from `SessionLayout.list()`/stat
 *                (no file reads), plus bytes under each existing `spill`,
 *                `undo`, `subagents` and `runtime` subdirectory via a bounded
 *                walk (capped entries/depth/total scan, skipped entries counted,
 *                symlinks/reparse points never followed). Missing subdirs count
 *                as 0. Missing/non-dir sessions dir skips; a partial/unreadable
 *                scan warns and names what was skipped.
 *   writer-lock  sessions store writer lock (.writer.json): absent = pass, a
 *                live lock = warn naming owner/pid/created, a stale lock = warn
 *                with host-qualified safe-removal guidance, unreadable/malformed/
 *                unknown-shape or unknown liveness = warn. Read-only; never writes
 *                or deletes.
 *   roles        per-role provider kind / base URL / model; `mock` needs no
 *                endpoint or models, so it passes
 *   endpoint     kind-aware model discovery with a timeout: OpenAI-compatible
 *                `GET {baseUrl}/models` with Bearer auth, or Gemini's versioned
 *                `GET {base}/v1beta/models` with `x-goog-api-key`. Anthropic has
 *                no listing and is skipped honestly. Auth is attached only to
 *                the atomically resolved pair and authenticated redirects are
 *                refused. Both roles' models are matched case-insensitively.
 *                `mock` skips it; a missing base URL is a skip.
 *   web-assets   caller-supplied roots (default: the packaged <package>/web
 *                copy, then the repo's web/dist — the same candidates the
 *                server serves) with an index.html
 *   plugins      <cwd>/plugins — optional, so merely a warn when absent
 *   tui-keys     TUI keys file: `TWO_BROTHERS_TUI_KEYS_FILE` when set, else
 *                `~/.two-brothers/tui-keys.json` (doctor has no --keys-file).
 *                An absent default file passes ("defaults active"); an absent
 *                explicitly named file, invalid JSON, a wrong version, an
 *                oversized or unreadable file warns with the first bounded
 *                diagnostic from the TUI keys resolver. A valid file passes
 *                with the effective palette/help/stash chord summary. The file
 *                itself is never dumped; only the resolver's bounded lines are
 *                shown.
 *   tui-history  TUI prompt history file: `TWO_BROTHERS_TUI_HISTORY_FILE` when
 *                set, else `~/.two-brothers/tui-history.json`. Missing passes
 *                (history is optional); a corrupt or unreadable file warns; a
 *                readable file passes with its effective entry count.
 *   mcp-config   MCP config file named by `TWO_BROTHERS_MCP_CONFIG` (the env
 *                counterpart of `--mcp-config`). Unset/blank passes with a
 *                "not configured" detail; an explicitly named file that is
 *                missing, unreadable, not JSON, or lacks an `mcpServers`
 *                object warns with a bounded diagnostic. A valid file passes
 *                with the sorted server names. Only the path, the count and
 *                the names are rendered — never file contents, headers, env
 *                values or keys — and no MCP server is started.
 *
 * API keys are never rendered: role details say "key set"/"key not set" and
 * the endpoint detail never includes request headers or response bodies.
 *
 * `ok` is true when no check has status `fail` (warn/skip do not fail a
 * report). Cross-platform: paths come from `node:path`, missing-path errors
 * are matched by ENOENT/ENOTDIR.
 */
import * as fs from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { defaultSessionsDir } from "./datadir.ts";
import { fileURLToPath } from "node:url";

import type { Config } from "./config.ts";
import {
  assertRequestOrigin,
  type CredentialPair,
  resolveCredentialPair,
} from "./credential_origin.ts";
import { plainCliStyle, type CliStyle } from "./clistyle.ts";
import type { ThemeToken } from "./tui/theme.ts";
import { SESSION_LOCK_FILE, SessionLayout } from "./sessionlayout.ts";
import {
  defaultTuiHistoryPath,
  loadHistory,
  TUI_HISTORY_VERSION,
} from "./tui/historystore.ts";
import {
  defaultTuiKeysPath,
  globalKeySummary,
  loadTuiKeyCommands,
  TUI_KEYS_DIAGNOSTIC_MAX_CHARS,
  type TuiKeysSource,
} from "./tui/keyoverrides.ts";
import {
  DEFAULT_PROVIDER_KIND,
  isProviderKind,
  PROVIDER_KIND_HINT,
  type FetchLike,
} from "./provider.ts";

/** Outcome of one diagnostic check. */
export type DoctorStatus = "pass" | "warn" | "fail" | "skip";

/** One reported check. Stable `id`, human `label`, status and optional detail. */
export interface DoctorCheck {
  id: string;
  label: string;
  status: DoctorStatus;
  detail?: string;
}

/** The whole diagnostic result: `ok` iff no check failed. */
export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
}

/** Bounded scan summary for one session-store subdirectory (storage check). */
export interface StorageDirScan {
  bytes: number;
  entries: number;
  skipped: number;
  partial: boolean;
  /** Short reason/name for a partial/unreadable result (no absolute paths). */
  note?: string;
}

/** Structured session-store footprint summary (read-only). */
export interface SessionStorageSummary {
  sessions: {
    total: number;
    flat: number;
    dirs: number;
    bytes: number;
    statSkipped: number;
  };
  subdirs: Record<string, { bytes: number; entries: number; skipped: number; partial: boolean; note?: string }>;
  skippedEntries: number;
  partial: boolean;
  partialNotes: string[];
}

/**
 * Everything `runDoctor` needs, all injectable so tests never touch the
 * network or the real home directory. Relative paths resolve against `cwd`.
 */
export interface DoctorOptions {
  /** Resolved run configuration (see `resolveConfig` / `DEFAULTS`). */
  config: Config;
  /** Sessions directory (default `<cwd>/.two_brothers/sessions`). */
  sessionsDir?: string;
  /** Settings file (default `<sessionsDir>/settings.json`). */
  settingsPath?: string;
  /** Built-web-app candidate directories (default: packaged copy, repo build). */
  webRoots?: string[];
  /** Base directory for the relative options above (default `process.cwd()`). */
  cwd?: string;
  /**
   * Environment used to resolve the TUI keys/history file overrides
   * (`TWO_BROTHERS_TUI_KEYS_FILE`, `TWO_BROTHERS_TUI_HISTORY_FILE`). Defaults
   * to `process.env`; inject `{}` for a hermetic, no-override report.
   */
  env?: NodeJS.ProcessEnv;
  /**
   * Home directory used for the default TUI keys path
   * (`~/.two-brothers/tui-keys.json`). Defaults to `os.homedir()`.
   */
  home?: string;
  /** Transport for the endpoint probe (default the global `fetch`). */
  fetchImpl?: FetchLike;
  /** Endpoint probe timeout in milliseconds (default 5000; non-positive = default). */
  timeoutMs?: number;
  /**
   * Epoch-milliseconds clock used to report endpoint latency. Defaults to
   * `Date.now`; inject a fixed sequence for deterministic reports.
   */
  now?: () => number;
  /**
   * Process-liveness probe for the sessions-store writer lock check. Defaults
   * to `process.kill(pid, 0)`: EPERM = alive, ESRCH = dead, any other error =
   * `"unknown"`. Injected so tests stay hermetic and never signal real pids.
   */
  isProcessAlive?: (pid: number) => boolean | "unknown";
  /**
   * Injectable file reader for the sessions-integrity check (returns UTF-8
   * text, or throws). Additive seam for hermetic unreadable-file tests.
   */
  readSessionFileForIntegrity?: (filePath: string) => string;
  /**
   * Injectable bounded walker for one session-store subdirectory (spill, undo,
   * subagents, runtime). Returns bytes/skip/partial summary; used by the
   * storage check. Additive seam for hermetic partial/unreadable scan tests.
   */
  scanStorageSubdir?: (dirPath: string) => StorageDirScan;
  /**
   * Run only the local, no-network checks (writer-lock, sessions-integrity,
   * storage, roles, web-assets, plugins, tui-keys). Skips engine, settings,
   * sessions-dir, endpoint, tui-history and mcp-config. The default full report
   * is unchanged.
   */
  localOnly?: boolean;
}

/** Endpoint probe timeout used when `timeoutMs` is unset or non-positive. */
export const DEFAULT_DOCTOR_TIMEOUT_MS = 5000;

/** The package `engines` floor (major.minor) the engine check enforces. */
export const NODE_ENGINE_FLOOR = "22.19";

const ROLE_NAMES = ["senior", "junior"] as const;
type Role = (typeof ROLE_NAMES)[number];

// ---------------------------------------------------------------------------
// small helpers
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Trimmed string field, or "" for anything else (tolerant for partial configs). */
function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function makeCheck(
  id: string,
  label: string,
  status: DoctorStatus,
  detail?: string,
): DoctorCheck {
  const check: DoctorCheck = { id, label, status };
  if (detail !== undefined) check.detail = detail;
  return check;
}

/** True for "the path does not exist" errors (ENOENT, or ENOTDIR from a parent). */
function isMissingPath(exc: unknown): boolean {
  const code = (exc as NodeJS.ErrnoException | null | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** Short error text for an unexpected crash; never includes configuration secrets. */
function shortError(exc: unknown): string {
  if (exc instanceof Error && exc.message) return exc.message;
  return String(exc);
}

function roleKind(config: Config, role: Role): string {
  const own = role === "senior" ? asText(config.seniorKind) : asText(config.juniorKind);
  return own || asText(config.kind) || DEFAULT_PROVIDER_KIND;
}

/** Resolve one role's URL/key pair atomically against the shared Config. */
function roleCredentialPair(config: Config, role: Role): CredentialPair {
  const senior = role === "senior";
  return resolveCredentialPair(
    {
      baseUrl: senior ? asText(config.seniorBaseUrl) : asText(config.juniorBaseUrl),
      apiKey: senior ? asText(config.seniorApiKey) : asText(config.juniorApiKey),
    },
    { baseUrl: asText(config.baseUrl), apiKey: asText(config.apiKey) },
    `${role} endpoint`,
  );
}

function roleModel(config: Config, role: Role): string {
  return role === "senior" ? asText(config.seniorModel) : asText(config.juniorModel);
}

function providerName(config: Config): string {
  return asText(config.provider) || "openai";
}

// ---------------------------------------------------------------------------
// engine
// ---------------------------------------------------------------------------

/**
 * Why `version` is below the package's Node floor, or `null` when it is
 * supported. Exported for the diagnostics tests; comparisons are
 * major-then-minor so `22.19.0` passes and `22.18.9` fails.
 */
export function nodeEngineProblem(
  version: string,
  floor: string = NODE_ENGINE_FLOOR,
): string | null {
  const floorMatch = /^v?(\d+)\.(\d+)/.exec(floor.trim());
  const versionMatch = /^v?(\d+)\.(\d+)/.exec(version.trim());
  if (!versionMatch) return `cannot parse Node version "${version}" (need >= ${floor})`;
  const major = Number(versionMatch[1]);
  const minor = Number(versionMatch[2]);
  if (!floorMatch) return null; // defensive: a bad floor must not fail a run
  const floorMajor = Number(floorMatch[1]);
  const floorMinor = Number(floorMatch[2]);
  if (major > floorMajor || (major === floorMajor && minor >= floorMinor)) return null;
  return `Node ${version} is below the required >= ${floor}`;
}

function checkEngine(): DoctorCheck {
  const version = process.versions.node || "unknown";
  const problem = nodeEngineProblem(version);
  if (problem !== null) {
    return makeCheck(
      "engine",
      "Node engine",
      "fail",
      `${problem} — upgrade Node (the package requires >= ${NODE_ENGINE_FLOOR})`,
    );
  }
  return makeCheck("engine", "Node engine", "pass", `v${version}`);
}

// ---------------------------------------------------------------------------
// settings file
// ---------------------------------------------------------------------------

function checkSettings(filePath: string): DoctorCheck {
  const id = "settings";
  const label = "Settings file";
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf-8");
  } catch (exc) {
    if (isMissingPath(exc)) {
      return makeCheck(
        id,
        label,
        "warn",
        `${filePath} not found — it will be created on the first settings save`,
      );
    }
    return makeCheck(id, label, "fail", `cannot read ${filePath} — check file permissions`);
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) {
      return makeCheck(id, label, "warn", `${filePath} is not a JSON object — it will be ignored`);
    }
    return makeCheck(id, label, "pass", `valid JSON: ${filePath}`);
  } catch {
    // Never surface the parser message: it can quote the file's bytes.
    return makeCheck(id, label, "fail", `${filePath} is not valid JSON — fix or delete it`);
  }
}

// ---------------------------------------------------------------------------
// sessions directory
// ---------------------------------------------------------------------------

function checkSessionsDir(dir: string): DoctorCheck {
  const id = "sessions-dir";
  const label = "Sessions directory";
  try {
    if (!fs.statSync(dir).isDirectory()) {
      return makeCheck(id, label, "fail", `${dir} exists but is not a directory`);
    }
  } catch (exc) {
    if (isMissingPath(exc)) {
      return makeCheck(id, label, "warn", `${dir} not found — it will be created on first run`);
    }
    return makeCheck(id, label, "fail", `cannot inspect ${dir} — check directory permissions`);
  }
  const probe = path.join(
    dir,
    `.doctor-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.tmp`,
  );
  try {
    fs.writeFileSync(probe, "doctor", "utf-8");
  } catch {
    return makeCheck(id, label, "fail", `${dir} is not writable — check directory permissions`);
  }
  try {
    fs.unlinkSync(probe);
  } catch {
    return makeCheck(
      id,
      label,
      "warn",
      `${dir} is writable but the write probe could not be removed (${path.basename(probe)})`,
    );
  }
  return makeCheck(id, label, "pass", `writable: ${dir}`);
}

// ---------------------------------------------------------------------------
// sessions integrity
// ---------------------------------------------------------------------------

const SESSIONS_INTEGRITY_MAX_FILES = 500;
const SESSIONS_INTEGRITY_MAX_FILE_BYTES = 4 * 1024 * 1024;
const SESSIONS_INTEGRITY_MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const SESSIONS_INTEGRITY_EXAMPLE_LIMIT = 3;

function isSessionBackupRestoreLeftover(name: string): boolean {
  return /^\.tmp-.+-(?:backup|restore)-\d+-[0-9a-f]+$/i.test(name) ||
    /^\.old-.+-(?:restore-)?\d+-[0-9a-f]+$/i.test(name);
}

function countSessionStoreLeftovers(dir: string): number {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let count = 0;
  for (const entry of entries) {
    if (isSessionBackupRestoreLeftover(entry.name)) count += 1;
  }
  return count;
}

type SessionIntegrityKind = "ok" | "torn-trailing" | "interior-corrupt" | "unreadable";

function classifySessionFile(filePath: string, readFile?: (filePath: string) => string): SessionIntegrityKind {
  let text: string;
  try {
    text = readFile ? readFile(filePath) : fs.readFileSync(filePath, "utf-8");
  } catch {
    return "unreadable";
  }
  const lines = text.split(/\r?\n/);
  // Drop a single trailing empty line produced by a final newline.
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  if (lines.length === 0) return "ok";
  let lastNonEmpty = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].trim() !== "") { lastNonEmpty = i; break; }
  }
  if (lastNonEmpty < 0) return "ok";
  const bad: number[] = [];
  for (let i = 0; i <= lastNonEmpty; i += 1) {
    const line = lines[i];
    if (line.trim() === "") continue;
    try {
      JSON.parse(line);
    } catch {
      bad.push(i);
    }
  }
  if (bad.length === 0) return "ok";
  if (bad.length === 1 && bad[0] === lastNonEmpty) return "torn-trailing";
  return "interior-corrupt";
}

function checkSessionsIntegrity(dir: string, readFile?: (filePath: string) => string): DoctorCheck {
  const id = "sessions-integrity";
  const label = "Session store integrity";
  try {
    if (!fs.statSync(dir).isDirectory()) {
      return makeCheck(id, label, "skip", `${dir} is not a directory — see Sessions directory check`);
    }
  } catch (exc) {
    if (isMissingPath(exc)) {
      return makeCheck(id, label, "skip", `${dir} not found — see Sessions directory check`);
    }
    return makeCheck(id, label, "skip", `cannot inspect ${dir} — see Sessions directory check`);
  }

  let locations;
  try {
    locations = new SessionLayout(dir).list();
  } catch (exc) {
    return makeCheck(id, label, "warn", `could not enumerate sessions: ${shortError(exc)}`);
  }

  let scanned = 0;
  let skippedSize = 0;
  let skippedLimit = 0;
  let totalBytes = 0;
  let ok = 0;
  let tornTrailing = 0;
  let interiorCorrupt = 0;
  let unreadable = 0;
  const examples: string[] = [];

  for (let i = 0; i < locations.length; i += 1) {
    if (i >= SESSIONS_INTEGRITY_MAX_FILES) {
      skippedLimit += locations.length - i;
      break;
    }
    const loc = locations[i];
    const filePath = loc.sessionPath;
    let size: number;
    try {
      size = fs.statSync(filePath).size;
    } catch {
      unreadable += 1;
      scanned += 1;
      if (examples.length < SESSIONS_INTEGRITY_EXAMPLE_LIMIT) examples.push(loc.name);
      continue;
    }
    if (size > SESSIONS_INTEGRITY_MAX_FILE_BYTES) {
      skippedSize += 1;
      continue;
    }
    if (totalBytes + size > SESSIONS_INTEGRITY_MAX_TOTAL_BYTES) {
      skippedLimit += 1;
      continue;
    }
    totalBytes += size;
    scanned += 1;
    const kind = classifySessionFile(filePath, readFile);
    if (kind === "ok") { ok += 1; continue; }
    if (kind === "torn-trailing") tornTrailing += 1;
    else if (kind === "interior-corrupt") interiorCorrupt += 1;
    else unreadable += 1;
    if (examples.length < SESSIONS_INTEGRITY_EXAMPLE_LIMIT) examples.push(loc.name);
  }

  let leftovers = 0;
  try {
    leftovers = countSessionStoreLeftovers(dir);
  } catch {
    leftovers = 0;
  }

  const bad = tornTrailing + interiorCorrupt + unreadable;
  const skipped = skippedSize + skippedLimit;
  const parts: string[] = [
    `scanned ${scanned}` + (skipped > 0 ? `, skipped ${skipped} (${skippedSize} over size, ${skippedLimit} over limit)` : ""),
    `ok ${ok}`,
    `torn-trailing ${tornTrailing}`,
    `interior-corrupt ${interiorCorrupt}`,
    `unreadable ${unreadable}`,
    `leftovers ${leftovers}`,
  ];
  if (examples.length > 0) parts.push(`examples: ${examples.join(", ")}`);
  const detail = parts.join("; ");
  if (bad === 0 && leftovers === 0) {
    return makeCheck(id, label, "pass", detail);
  }
  return makeCheck(id, label, "warn", detail);
}

// ---------------------------------------------------------------------------
// storage
// ---------------------------------------------------------------------------

const STORAGE_SCAN_MAX_ENTRIES = 2000;
const STORAGE_SCAN_MAX_DEPTH = 8;
const STORAGE_SCAN_MAX_TOTAL_BYTES = 512 * 1024 * 1024;
const STORAGE_SUBDIRS = ["spill", "undo", "subagents", "runtime"] as const;

function formatStorageBytes(bytes: number): string {
  if (bytes <= 0) return "0";
  const mib = bytes / (1024 * 1024);
  if (mib >= 0.1) return `${mib.toFixed(1)} MiB`;
  const kib = bytes / 1024;
  if (kib >= 0.1) return `${kib.toFixed(1)} KiB`;
  return `${bytes} B`;
}

function scanStorageSubdir(dirPath: string): StorageDirScan {
  let bytes = 0;
  let entries = 0;
  let skipped = 0;
  let partial = false;
  const notes: string[] = [];
  const note = (msg: string): void => {
    if (!notes.includes(msg)) notes.push(msg);
  };

  const walk = (current: string, depth: number): void => {
    if (partial) return;
    if (depth > STORAGE_SCAN_MAX_DEPTH) {
      partial = true;
      skipped += 1;
      note("depth limit");
      return;
    }
    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      partial = true;
      skipped += 1;
      note("unreadable directory");
      return;
    }
    for (const dirent of dirents) {
      if (entries >= STORAGE_SCAN_MAX_ENTRIES) {
        partial = true;
        skipped += 1;
        note("entry limit");
        return;
      }
      if (bytes >= STORAGE_SCAN_MAX_TOTAL_BYTES) {
        partial = true;
        skipped += 1;
        note("scan size limit");
        return;
      }
      entries += 1;
      if (dirent.isSymbolicLink()) {
        skipped += 1;
        continue;
      }
      const childPath = path.join(current, dirent.name);
      if (dirent.isDirectory()) {
        walk(childPath, depth + 1);
        if (partial) return;
        continue;
      }
      if (dirent.isFile()) {
        try {
          const size = fs.lstatSync(childPath).size;
          bytes += size;
          if (bytes > STORAGE_SCAN_MAX_TOTAL_BYTES) {
            // Counted this file but mark scan as partial for the rest.
            partial = true;
            note("scan size limit");
            return;
          }
        } catch {
          partial = true;
          skipped += 1;
          note("unreadable file");
        }
        continue;
      }
      // Other entry types (sockets, fifos, etc.) - skip without counting as partial.
      skipped += 1;
    }
  };

  walk(dirPath, 0);
  return { bytes, entries, skipped, partial, note: notes.length > 0 ? notes.join(", ") : undefined };
}

export interface SessionStorageScanOptions {
  scanSubdir?: (dirPath: string) => StorageDirScan;
}

/**
 * Read-only session-store footprint summary. Returns `null` when the sessions
 * directory is missing or not a directory (the caller decides how to report it).
 */
export function scanSessionStorage(
  sessionsDir: string,
  options: SessionStorageScanOptions = {},
): SessionStorageSummary | null {
  const scanSubdir = options.scanSubdir ?? scanStorageSubdir;
  try {
    if (!fs.statSync(sessionsDir).isDirectory()) return null;
  } catch (exc) {
    if (isMissingPath(exc)) return null;
    return null;
  }

  let locations;
  try {
    locations = new SessionLayout(sessionsDir).list();
  } catch (exc) {
    return {
      sessions: { total: 0, flat: 0, dirs: 0, bytes: 0, statSkipped: 0 },
      subdirs: Object.fromEntries(STORAGE_SUBDIRS.map((name) => [name, { bytes: 0, entries: 0, skipped: 0, partial: false }])),
      skippedEntries: 0,
      partial: true,
      partialNotes: [`session enumeration unreadable: ${shortError(exc)}`],
    };
  }

  let flatCount = 0;
  let dirCount = 0;
  let sessionBytes = 0;
  let sessionStatSkipped = 0;
  for (const loc of locations) {
    if (loc.legacy) flatCount += 1;
    else dirCount += 1;
    try {
      sessionBytes += fs.statSync(loc.sessionPath).size;
    } catch {
      sessionStatSkipped += 1;
    }
  }

  const subdirs: SessionStorageSummary["subdirs"] = {};
  let totalSkipped = sessionStatSkipped;
  let partial = sessionStatSkipped > 0;
  const partialNotes: string[] = [];
  if (sessionStatSkipped > 0) partialNotes.push("session stat unreadable");

  for (const name of STORAGE_SUBDIRS) {
    const subdirPath = path.join(sessionsDir, name);
    let exists = false;
    let isDir = false;
    try {
      const st = fs.lstatSync(subdirPath);
      exists = true;
      isDir = st.isDirectory() && !st.isSymbolicLink();
    } catch (exc) {
      if (!isMissingPath(exc)) {
        partial = true;
        totalSkipped += 1;
        partialNotes.push(`${name}: unreadable`);
        subdirs[name] = { bytes: 0, entries: 0, skipped: 0, partial: true, note: "unreadable" };
        continue;
      }
    }
    if (!exists) {
      subdirs[name] = { bytes: 0, entries: 0, skipped: 0, partial: false };
      continue;
    }
    if (!isDir) {
      partial = true;
      totalSkipped += 1;
      partialNotes.push(`${name}: not a directory`);
      subdirs[name] = { bytes: 0, entries: 0, skipped: 0, partial: true, note: "not a directory" };
      continue;
    }
    const scan = scanSubdir(subdirPath);
    subdirs[name] = { bytes: scan.bytes, entries: scan.entries, skipped: scan.skipped, partial: scan.partial, ...(scan.note ? { note: scan.note } : {}) };
    totalSkipped += scan.skipped;
    if (scan.partial) {
      partial = true;
      partialNotes.push(scan.note ? `${name}: ${scan.note}` : `${name}: partial scan`);
    }
  }

  return {
    sessions: {
      total: flatCount + dirCount,
      flat: flatCount,
      dirs: dirCount,
      bytes: sessionBytes,
      statSkipped: sessionStatSkipped,
    },
    subdirs,
    skippedEntries: totalSkipped,
    partial,
    partialNotes,
  };
}

function checkStorage(
  sessionsDir: string,
  scanSubdirOpt?: (dirPath: string) => StorageDirScan,
): DoctorCheck {
  const id = "storage";
  const label = "Session storage";

  try {
    if (!fs.statSync(sessionsDir).isDirectory()) {
      return makeCheck(id, label, "skip", "sessions directory is not a directory — see Sessions directory check");
    }
  } catch (exc) {
    if (isMissingPath(exc)) {
      return makeCheck(id, label, "skip", "sessions directory not found — see Sessions directory check");
    }
    return makeCheck(id, label, "skip", "cannot inspect sessions directory — see Sessions directory check");
  }

  const summary = scanSessionStorage(sessionsDir, scanSubdirOpt ? { scanSubdir: scanSubdirOpt } : {});
  if (summary === null) {
    return makeCheck(id, label, "skip", "cannot inspect sessions directory — see Sessions directory check");
  }
  const enumNote = summary.partialNotes.find((note) => note.startsWith("session enumeration unreadable"));
  if (summary.partial && enumNote) {
    const suffix = enumNote.slice("session enumeration unreadable".length);
    return makeCheck(id, label, "warn", `could not enumerate sessions${suffix}`);
  }

  const subdirParts = STORAGE_SUBDIRS.map((name) => {
    const sub = summary.subdirs[name];
    return `${name} ${formatStorageBytes(sub?.bytes ?? 0)}`;
  });
  const detail =
    `${summary.sessions.total} sessions (${summary.sessions.flat} flat/${summary.sessions.dirs} dirs) ${formatStorageBytes(summary.sessions.bytes)}; ` +
    `${subdirParts.join("; ")}; skipped ${summary.skippedEntries} entries` +
    (summary.partialNotes.length > 0 ? `; partial: ${summary.partialNotes.join(", ")}` : "");

  return makeCheck(id, label, summary.partial ? "warn" : "pass", detail);
}

// ---------------------------------------------------------------------------
// writer lock
// ---------------------------------------------------------------------------

function defaultIsProcessAlive(pid: number): boolean | "unknown" {
  try {
    process.kill(pid, 0);
    return true;
  } catch (exc) {
    const code = (exc as NodeJS.ErrnoException | null | undefined)?.code;
    if (code === "EPERM") return true;
    if (code === "ESRCH") return false;
    return "unknown";
  }
}

function checkWriterLock(
  sessionsDir: string,
  isProcessAlive: (pid: number) => boolean | "unknown",
): DoctorCheck {
  const id = "writer-lock";
  const label = "Writer lock";
  const lockPath = path.join(sessionsDir, SESSION_LOCK_FILE);

  let text: string;
  try {
    text = fs.readFileSync(lockPath, "utf-8");
  } catch (exc) {
    if (isMissingPath(exc)) {
      return makeCheck(id, label, "pass", "no writer lock (the store is unlocked)");
    }
    return makeCheck(
      id,
      label,
      "warn",
      `cannot read writer lock at ${lockPath} — check file permissions`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return makeCheck(
      id,
      label,
      "warn",
      `writer lock at ${lockPath} is not valid JSON — inspect or remove it only when no serve/TUI writer is running`,
    );
  }

  if (!isRecord(parsed)) {
    return makeCheck(
      id,
      label,
      "warn",
      `writer lock at ${lockPath} has an unknown shape — inspect or remove it only when no serve/TUI writer is running`,
    );
  }

  const owner = typeof parsed.owner === "string" ? parsed.owner.trim() : "";
  const pid = typeof parsed.pid === "number" ? parsed.pid : Number.NaN;
  const created = typeof parsed.created === "string" ? parsed.created : "";
  if (!owner || !Number.isInteger(pid) || pid <= 0 || !created) {
    return makeCheck(
      id,
      label,
      "warn",
      `writer lock at ${lockPath} has an unknown shape — inspect or remove it only when no serve/TUI writer is running`,
    );
  }

  let alive: boolean | "unknown";
  try {
    alive = isProcessAlive(pid);
  } catch {
    alive = "unknown";
  }

  if (alive === true) {
    return makeCheck(
      id,
      label,
      "warn",
      `a live ${owner} writer holds the store (pid ${pid}, created ${created}); writes may refuse`,
    );
  }
  if (alive === false) {
    return makeCheck(
      id,
      label,
      "warn",
      `stale writer lock on this host: ${owner} pid ${pid} from ${created} is not running here; if the sessions directory is shared across machines, verify on the owning host before removing; otherwise remove ${lockPath} or let the next serve/TUI replace it`,
    );
  }
  return makeCheck(
    id,
    label,
    "warn",
    `writer lock: ${owner} pid ${pid} from ${created} — process liveness unknown; verify on the owning host before taking any action on ${lockPath}`,
  );
}

// ---------------------------------------------------------------------------
// roles
// ---------------------------------------------------------------------------

function checkRoles(config: Config): DoctorCheck {
  const id = "roles";
  const label = "Role configuration";
  const provider = providerName(config);
  if (provider === "mock") {
    return makeCheck(
      id,
      label,
      "pass",
      "provider mock — both roles use the built-in mock; no endpoint or models required",
    );
  }
  if (provider !== "openai") {
    return makeCheck(id, label, "fail", `unknown provider "${provider}" — use openai|mock`);
  }
  const problems: string[] = [];
  const warnings: string[] = [];
  const summaries: string[] = [];
  for (const role of ROLE_NAMES) {
    const kind = roleKind(config, role);
    const model = roleModel(config, role);
    if (!isProviderKind(kind)) {
      problems.push(`unknown ${role} provider kind "${kind}" — use ${PROVIDER_KIND_HINT}`);
      continue;
    }
    let pair: CredentialPair;
    try {
      pair = roleCredentialPair(config, role);
    } catch (exc) {
      problems.push(shortError(exc));
      continue;
    }
    if (!pair.baseUrl) {
      problems.push(`no ${role} base URL — set it in Settings or pass --base-url / --${role}-base-url`);
    }
    if (!model) {
      warnings.push(`no ${role} model — set it in Settings or pass --${role}-model`);
    }
    summaries.push(`${role}: ${kind}${model ? ` "${model}"` : ""}, key ${pair.apiKey ? "set" : "not set"}`);
  }
  if (problems.length > 0) return makeCheck(id, label, "fail", problems.join("; "));
  if (warnings.length > 0) return makeCheck(id, label, "warn", warnings.join("; "));
  return makeCheck(id, label, "pass", summaries.join("; "));
}

// ---------------------------------------------------------------------------
// endpoint
// ---------------------------------------------------------------------------

interface DoctorTarget extends CredentialPair {
  kind: string;
}

/** The listing URL for the selected wire family, on the configured origin. */
function doctorModelsUrl(target: DoctorTarget): string {
  if (target.kind === "google") {
    const versioned = /\/v\d+(?:(?:alpha|beta)\d*)?$/i.test(target.baseUrl)
      ? target.baseUrl
      : `${target.baseUrl}/v1beta`;
    return `${versioned}/models?pageSize=1000`;
  }
  return `${target.baseUrl}/models`;
}

/**
 * The endpoint the probe contacts and its atomic credential pair: the shared
 * pair when configured, else the first configured per-role pair. A shared key
 * without a shared URL can never be attached to a role URL.
 */
function endpointTarget(config: Config): DoctorTarget {
  const shared: CredentialPair = {
    baseUrl: asText(config.baseUrl),
    apiKey: asText(config.apiKey),
  };
  if (shared.baseUrl || shared.apiKey) {
    return {
      ...resolveCredentialPair(null, shared, "shared endpoint"),
      kind: asText(config.kind) || DEFAULT_PROVIDER_KIND,
    };
  }
  for (const role of ROLE_NAMES) {
    const senior = role === "senior";
    const endpoint = {
      baseUrl: senior ? asText(config.seniorBaseUrl) : asText(config.juniorBaseUrl),
      apiKey: senior ? asText(config.seniorApiKey) : asText(config.juniorApiKey),
    };
    if (endpoint.baseUrl || endpoint.apiKey) {
      return { ...roleCredentialPair(config, role), kind: roleKind(config, role) };
    }
  }
  return { baseUrl: "", apiKey: "", kind: asText(config.kind) || DEFAULT_PROVIDER_KIND };
}

function normalizeTimeoutMs(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : DEFAULT_DOCTOR_TIMEOUT_MS;
}

/** Tolerant model-id list: array, `{data: [...]}` or `{models: [...]}`. */
function modelIds(payload: unknown): string[] | null {
  let entries: unknown[] | null = null;
  if (Array.isArray(payload)) entries = payload;
  else if (isRecord(payload)) {
    if (Array.isArray(payload.data)) entries = payload.data;
    else if (Array.isArray(payload.models)) entries = payload.models;
  }
  if (entries === null) return null;
  const ids: string[] = [];
  for (const entry of entries) {
    const raw =
      typeof entry === "string" ? entry : isRecord(entry) ? (entry.id ?? entry.name) : undefined;
    if (typeof raw === "string" && raw.trim()) ids.push(normalizeModelId(raw));
  }
  return ids;
}

/** Comparison form of a model id: trimmed, `models/` prefix stripped, lowercased. */
function normalizeModelId(id: string): string {
  return id.trim().replace(/^models\//, "").toLowerCase();
}

function httpHint(status: number): string {
  if (status === 401 || status === 403) return "check the API key";
  if (status === 404) return "check the base URL path (some servers need /v1)";
  if (status === 429) return "rate limited — try again later";
  if (status >= 500) return "the provider is unavailable — try again later";
  return "the endpoint rejected the request";
}

function readClock(clock: () => number): number {
  try {
    const value = clock();
    return Number.isFinite(value) ? value : Date.now();
  } catch {
    return Date.now();
  }
}

/** Outcome of the one bounded `GET {baseUrl}/models` request. */
type EndpointProbe =
  | { kind: "models"; ids: string[]; elapsedMs: number }
  | { kind: "fail"; detail: string }
  | { kind: "warn"; detail: string };

/**
 * One bounded model-discovery request. The timeout covers the whole exchange
 * (headers and body) and is raced against the fetch so a transport that
 * ignores the abort signal cannot hang the doctor. Never throws.
 */
async function probeEndpoint(
  target: DoctorTarget,
  timeoutMs: number,
  fetchImpl: FetchLike,
  clock: () => number,
): Promise<EndpointProbe> {
  const url = doctorModelsUrl(target);
  try {
    // Final guard before a credential header is attached. Authenticated probes
    // refuse redirects rather than allowing fetch to replay the key elsewhere.
    assertRequestOrigin(target.baseUrl, url, "doctor endpoint");
  } catch (exc) {
    return { kind: "fail", detail: shortError(exc) };
  }
  const headers: Record<string, string> = { Accept: "application/json" };
  if (target.apiKey) {
    if (target.kind === "google") headers["x-goog-api-key"] = target.apiKey;
    else headers.Authorization = `Bearer ${target.apiKey}`;
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const timeoutDetail = `timed out after ${timeoutMs} ms — check the base URL and the network`;
  const aborted = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener(
      "abort",
      () => reject(new Error("doctor endpoint probe timed out")),
      { once: true },
    );
  });
  try {
    const startedAt = readClock(clock);
    let response: Response;
    try {
      response = await Promise.race([
        fetchImpl(url, {
          method: "GET",
          headers,
          signal: controller.signal,
          ...(target.apiKey ? { redirect: "error" as const } : {}),
        }),
        aborted,
      ]);
    } catch {
      if (timedOut) return { kind: "fail", detail: timeoutDetail };
      return {
        kind: "fail",
        detail: `cannot reach ${url} — check the base URL and that the provider is running`,
      };
    }
    const elapsedMs = Math.max(0, Math.round(readClock(clock) - startedAt));
    if (!response.ok) {
      return { kind: "fail", detail: `HTTP ${response.status} from ${url} — ${httpHint(response.status)}` };
    }
    let payload: unknown;
    try {
      // Race the body read too: a server can send headers and then stall.
      payload = await Promise.race([response.json(), aborted]);
    } catch {
      if (timedOut) return { kind: "fail", detail: timeoutDetail };
      return {
        kind: "warn",
        detail: `GET ${url} returned non-JSON — endpoint reachable, model list unknown`,
      };
    }
    const ids = modelIds(payload);
    if (ids === null) {
      return {
        kind: "warn",
        detail: `GET ${url} returned an unexpected shape — endpoint reachable, model list unknown`,
      };
    }
    return { kind: "models", ids, elapsedMs };
  } finally {
    clearTimeout(timer);
  }
}

async function checkEndpoint(config: Config, options: DoctorOptions): Promise<DoctorCheck> {
  const id = "endpoint";
  const label = "Provider endpoint";
  const provider = providerName(config);
  if (provider === "mock") {
    return makeCheck(id, label, "skip", "provider mock — no endpoint is contacted");
  }
  if (provider !== "openai") {
    return makeCheck(id, label, "skip", `unknown provider "${provider}" — endpoint not checked`);
  }
  let target: DoctorTarget;
  try {
    target = endpointTarget(config);
  } catch (exc) {
    return makeCheck(id, label, "fail", shortError(exc));
  }
  if (!target.baseUrl) {
    return makeCheck(
      id,
      label,
      "skip",
      "no base URL configured — see the Role configuration check",
    );
  }
  if (target.kind === "anthropic") {
    return makeCheck(
      id,
      label,
      "skip",
      "model discovery is not supported for the anthropic provider kind; no endpoint is contacted",
    );
  }
  if (target.kind !== "openai-compatible" && target.kind !== "google") {
    return makeCheck(id, label, "skip", `unknown provider kind "${target.kind}" — endpoint not checked`);
  }
  const url = doctorModelsUrl(target);
  const timeoutMs = normalizeTimeoutMs(options.timeoutMs);
  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const clock = options.now ?? Date.now;
  const probe = await probeEndpoint(target, timeoutMs, fetchImpl, clock);
  if (probe.kind === "fail") return makeCheck(id, label, "fail", probe.detail);
  if (probe.kind === "warn") return makeCheck(id, label, "warn", probe.detail);
  const { ids, elapsedMs } = probe;
  if (ids.length === 0) {
    return makeCheck(id, label, "warn", `GET ${url} reported no models — is the provider ready?`);
  }
  const configured = ROLE_NAMES.map((role) => ({ role, model: roleModel(config, role) })).filter(
    (entry) => entry.model !== "",
  );
  if (configured.length === 0) {
    return makeCheck(
      id,
      label,
      "warn",
      `GET ${url} — ${ids.length} models reported; no senior/junior model configured yet`,
    );
  }
  const available = new Set(ids);
  const missing = configured.filter((entry) => !available.has(normalizeModelId(entry.model)));
  const describe = (entries: typeof configured): string =>
    entries.map((entry) => `${entry.role} "${entry.model}"`).join(", ");
  if (missing.length === configured.length) {
    return makeCheck(
      id,
      label,
      "fail",
      `GET ${url} — none of the configured models reported (${describe(missing)}); run "two-brothers models --base-url ${target.baseUrl}" to list available models`,
    );
  }
  if (missing.length > 0) {
    return makeCheck(
      id,
      label,
      "warn",
      `GET ${url} — ${describe(missing)} not reported by the endpoint; run "two-brothers models --base-url ${target.baseUrl}" to list available models`,
    );
  }
  return makeCheck(
    id,
    label,
    "pass",
    `GET ${url} — ${describe(configured)} found (${ids.length} models, ${elapsedMs} ms)`,
  );
}

// ---------------------------------------------------------------------------
// web assets
// ---------------------------------------------------------------------------

/**
 * Default built-web candidates, resolved from the module location (never the
 * cwd). Same order as the server's `resolveDefaultWebDist`: the packaged
 * `<package>/web` copy first, then the repo's `web/dist` build.
 */
function defaultWebRoots(moduleUrl: string | URL = import.meta.url): string[] {
  const moduleDir = path.dirname(fileURLToPath(moduleUrl));
  const packageDir = path.resolve(moduleDir, "..");
  return [path.join(packageDir, "web"), path.resolve(packageDir, "..", "..", "web", "dist")];
}

function checkWebAssets(roots: string[]): DoctorCheck {
  const id = "web-assets";
  const label = "Web assets";
  if (roots.length === 0) {
    return makeCheck(
      id,
      label,
      "warn",
      'no web asset roots configured — build web/ and pass its dist directory',
    );
  }
  const found: string[] = [];
  for (const root of roots) {
    try {
      if (fs.statSync(path.join(root, "index.html")).isFile()) found.push(root);
    } catch {
      // candidate absent — try the next one
    }
  }
  if (found.length > 0) return makeCheck(id, label, "pass", `found: ${found[0]}`);
  return makeCheck(
    id,
    label,
    "warn",
    `no index.html in ${roots.length} candidate root${roots.length === 1 ? "" : "s"} — run "npm run build" in web/ (and "npm run sync-web" for the package copy)`,
  );
}

// ---------------------------------------------------------------------------
// plugins
// ---------------------------------------------------------------------------

function checkPlugins(cwd: string): DoctorCheck {
  const id = "plugins";
  const label = "Plugins directory";
  const dir = path.join(cwd, "plugins");
  try {
    if (!fs.statSync(dir).isDirectory()) {
      return makeCheck(id, label, "warn", `${dir} is not a directory — plugins are optional`);
    }
    return makeCheck(id, label, "pass", `found: ${dir}`);
  } catch (exc) {
    if (isMissingPath(exc)) {
      return makeCheck(
        id,
        label,
        "warn",
        `${dir} not found — plugins are optional; create it to add plugins`,
      );
    }
    return makeCheck(id, label, "warn", `cannot inspect ${dir} — plugins are optional`);
  }
}

// ---------------------------------------------------------------------------
// TUI local config files
// ---------------------------------------------------------------------------

/** Environment override naming the TUI keys file (same as the TUI resolver). */
const TUI_KEYS_FILE_ENV = "TWO_BROTHERS_TUI_KEYS_FILE";

/**
 * Where doctor looks for the TUI keys file: the pinned
 * `TWO_BROTHERS_TUI_KEYS_FILE` env value when set (origin `env`), else the
 * TUI default `~/.two-brothers/tui-keys.json` (origin `default`). Doctor has
 * no `--keys-file`, so only those two origins exist here.
 */
function tuiKeysSource(env: NodeJS.ProcessEnv, home: string, cwd: string): TuiKeysSource {
  const raw = env[TUI_KEYS_FILE_ENV];
  const override = typeof raw === "string" ? raw.trim() : "";
  if (override !== "") return { path: path.resolve(cwd, override), origin: "env" };
  return { path: defaultTuiKeysPath(home), origin: "default" };
}

/** The TUI prompt-history path: env override when set, else the injected home. */
function tuiHistoryFile(env: NodeJS.ProcessEnv, home: string, cwd: string): string {
  return path.resolve(cwd, defaultTuiHistoryPath(env, home));
}

/** First non-empty diagnostic, clipped to the resolver's own display bound. */
function firstBoundedDiagnostic(diagnostics: readonly string[]): string | null {
  const first = diagnostics.map((line) => line.trim()).find((line) => line !== "");
  if (first === undefined) return null;
  return first.length > TUI_KEYS_DIAGNOSTIC_MAX_CHARS
    ? `${first.slice(0, TUI_KEYS_DIAGNOSTIC_MAX_CHARS - 1)}…`
    : first;
}

/**
 * The TUI keys check. Resolution and validation are delegated to
 * `keyoverrides.ts` (the same loader the TUI uses), so doctor can never
 * disagree with the TUI about a file. A missing optional default is a pass;
 * every other non-loaded outcome is a warn carrying only the first bounded
 * resolver diagnostic — the file itself is never dumped.
 */
function checkTuiKeys(source: TuiKeysSource): DoctorCheck {
  const id = "tui-keys";
  const label = "TUI keys file";
  const loaded = loadTuiKeyCommands(source);
  if (loaded.state === "loaded") {
    return makeCheck(id, label, "pass", `${source.path} — ${globalKeySummary(loaded.commands)}`);
  }
  if (loaded.state === "missing") {
    if (source.origin === "default") {
      return makeCheck(id, label, "pass", `${source.path} not found — defaults active`);
    }
    return makeCheck(
      id,
      label,
      "warn",
      firstBoundedDiagnostic(loaded.diagnostics) ??
        `${source.path} not found — using the default chords`,
    );
  }
  return makeCheck(
    id,
    label,
    "warn",
    firstBoundedDiagnostic(loaded.diagnostics) ??
      `${source.path}: invalid keys file — using the default chords`,
  );
}

/**
 * Why `text` is not a history document the TUI would load, or `null` when it
 * is readable. `loadHistory` is deliberately fail-soft (every problem becomes
 * an empty history), so doctor classifies the document itself and then asks
 * the store for the effective, normalized entries.
 */
function historyDocumentProblem(text: string): string | null {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    // Never surface the parser message: it can quote the file's bytes.
    return "not valid JSON — delete it to start a fresh history";
  }
  if (!isRecord(document)) return "not a JSON object — delete it to start a fresh history";
  if (document.version !== TUI_HISTORY_VERSION) {
    return (
      `unsupported version (expected ${TUI_HISTORY_VERSION}) — ` +
      "delete it to start a fresh history"
    );
  }
  if (!Array.isArray(document.entries)) {
    return '"entries" must be an array of prompt strings — delete it to start a fresh history';
  }
  return null;
}

/**
 * The TUI history check. The file is optional: a missing path passes
 * informationally, a corrupt/unreadable one warns, and a readable document
 * passes with the count of effective (normalized, capped) entries.
 */
function checkTuiHistory(filePath: string): DoctorCheck {
  const id = "tui-history";
  const label = "TUI history file";
  let stats: fs.Stats;
  try {
    stats = fs.statSync(filePath);
  } catch (exc) {
    if (isMissingPath(exc)) {
      return makeCheck(
        id,
        label,
        "pass",
        `${filePath} not found — no saved prompt history (optional)`,
      );
    }
    return makeCheck(id, label, "warn", `cannot read ${filePath} — prompt history is optional`);
  }
  if (!stats.isFile()) {
    return makeCheck(id, label, "warn", `${filePath} is not a file — prompt history is optional`);
  }
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf-8");
  } catch {
    return makeCheck(id, label, "warn", `cannot read ${filePath} — prompt history is optional`);
  }
  const problem = historyDocumentProblem(text);
  if (problem !== null) return makeCheck(id, label, "warn", `${filePath}: ${problem}`);
  const count = loadHistory(filePath).length;
  return makeCheck(
    id,
    label,
    "pass",
    `${filePath} — ${count} ${count === 1 ? "entry" : "entries"}`,
  );
}

// ---------------------------------------------------------------------------
// MCP config file
// ---------------------------------------------------------------------------

/** Environment override naming the MCP config file (the `--mcp-config` env). */
export const MCP_CONFIG_ENV = "TWO_BROTHERS_MCP_CONFIG";

/** Bound for one rendered `mcp-config` detail line (single, readable line). */
export const MCP_CONFIG_DETAIL_MAX_CHARS = 240;

/** Server names listed in a pass detail before a `+N more` tail. */
export const MCP_CONFIG_SERVER_NAME_LIMIT = 8;
/** Refuse to read an MCP config larger than this (bounded doctor IO). */
export const MCP_CONFIG_MAX_BYTES = 1024 * 1024;

/** The MCP config path named by the env override, or "" when unset/blank. */
function mcpConfigFile(env: NodeJS.ProcessEnv, cwd: string): string {
  const raw = env[MCP_CONFIG_ENV];
  const override = typeof raw === "string" ? raw.trim() : "";
  return override === "" ? "" : path.resolve(cwd, override);
}

/** Clip one MCP diagnostic to the display bound; the text never carries a body. */
function boundMcpDetail(text: string): string {
  return text.length > MCP_CONFIG_DETAIL_MAX_CHARS
    ? `${text.slice(0, MCP_CONFIG_DETAIL_MAX_CHARS - 1)}…`
    : text;
}

/** `2 servers: a, b` / `1 server: a` / `no servers configured`, bounded. */
function mcpServerSummary(names: readonly string[]): string {
  if (names.length === 0) return "no servers configured";
  const shown = names.slice(0, MCP_CONFIG_SERVER_NAME_LIMIT);
  const hidden = names.length - shown.length;
  const list = shown.join(", ") + (hidden > 0 ? `, +${hidden} more` : "");
  return `${names.length} ${names.length === 1 ? "server" : "servers"}: ${list}`;
}

/**
 * The `mcp-config` check: read the file named by `TWO_BROTHERS_MCP_CONFIG`
 * (relative to the injected cwd) and classify its top-level shape. Unset
 * passes informationally; every explicitly named bad file warns (never fails)
 * with a bounded diagnostic that carries the path only. The file's contents
 * are never echoed — a `JSON.parse` message can quote bytes including keys —
 * and no MCP server is started or contacted.
 */
function checkMcpConfig(filePath: string): DoctorCheck {
  const id = "mcp-config";
  const label = "MCP config";
  if (filePath === "") {
    return makeCheck(id, label, "skip", `${MCP_CONFIG_ENV} not set — no MCP servers configured`);
  }
  let stats: fs.Stats;
  try {
    stats = fs.statSync(filePath);
  } catch (exc) {
    if (isMissingPath(exc)) {
      return makeCheck(
        id,
        label,
        "warn",
        boundMcpDetail(`${filePath} not found — fix or unset ${MCP_CONFIG_ENV}`),
      );
    }
    return makeCheck(
      id,
      label,
      "warn",
      boundMcpDetail(`cannot read ${filePath} — check file permissions`),
    );
  }
  if (!stats.isFile()) {
    return makeCheck(
      id,
      label,
      "warn",
      boundMcpDetail(`${filePath} is not a file — point ${MCP_CONFIG_ENV} at an MCP config JSON file`),
    );
  }
  if (stats.size > MCP_CONFIG_MAX_BYTES) {
    return makeCheck(
      id,
      label,
      "warn",
      boundMcpDetail(
        `${filePath} is larger than ${MCP_CONFIG_MAX_BYTES} bytes — point ${MCP_CONFIG_ENV} at the MCP config file, not a data file`,
      ),
    );
  }
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf-8");
  } catch {
    return makeCheck(
      id,
      label,
      "warn",
      boundMcpDetail(`cannot read ${filePath} — check file permissions`),
    );
  }
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    // Never surface the parser message: it can quote the file's bytes.
    return makeCheck(
      id,
      label,
      "warn",
      boundMcpDetail(`${filePath} is not valid JSON — fix it or unset ${MCP_CONFIG_ENV}`),
    );
  }
  if (!isRecord(document)) {
    return makeCheck(
      id,
      label,
      "warn",
      boundMcpDetail(`${filePath} must contain a JSON object with an "mcpServers" object`),
    );
  }
  if (!isRecord(document.mcpServers)) {
    return makeCheck(
      id,
      label,
      "warn",
      boundMcpDetail(`${filePath}: "mcpServers" must be an object of server entries`),
    );
  }
  const names = Object.keys(document.mcpServers).sort();
  return makeCheck(id, label, "pass", boundMcpDetail(`${filePath} — ${mcpServerSummary(names)}`));
}

// ---------------------------------------------------------------------------
// report
// ---------------------------------------------------------------------------

/**
 * Run every check in the documented order. Never throws: each check is
 * isolated, and an unexpected crash becomes a `fail` check with that id.
 */
export async function runDoctor(options: DoctorOptions): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  const runCheck = async (
    id: string,
    label: string,
    check: () => DoctorCheck | Promise<DoctorCheck>,
  ): Promise<void> => {
    try {
      checks.push(await check());
    } catch (exc) {
      checks.push(makeCheck(id, label, "fail", `check crashed: ${shortError(exc)}`));
    }
  };
  try {
    const raw = (options ?? {}) as DoctorOptions;
    const config = (raw.config ?? {}) as Config;
    const cwd = path.resolve(asText(raw.cwd) || process.cwd());
    const sessionsDir = asText(raw.sessionsDir)
      ? path.resolve(cwd, asText(raw.sessionsDir))
      : defaultSessionsDir(cwd);
    const settingsPath = asText(raw.settingsPath)
      ? path.resolve(cwd, asText(raw.settingsPath))
      : path.join(sessionsDir, "settings.json");
    const env: NodeJS.ProcessEnv = isRecord(raw.env) ? (raw.env as NodeJS.ProcessEnv) : process.env;
    const home = asText(raw.home) || homedir();
    const isProcessAlive =
      typeof raw.isProcessAlive === "function" ? raw.isProcessAlive : defaultIsProcessAlive;
    const providedRoots = Array.isArray(raw.webRoots) ? raw.webRoots : null;
    const webRoots =
      providedRoots === null
        ? defaultWebRoots()
        : providedRoots
            .filter((root): root is string => typeof root === "string" && root.trim() !== "")
            .map((root) => path.resolve(cwd, root));

    const localOnly = raw.localOnly === true;
    if (!localOnly) {
      await runCheck("engine", "Node engine", () => checkEngine());
      await runCheck("settings", "Settings file", () => checkSettings(settingsPath));
      await runCheck("sessions-dir", "Sessions directory", () => checkSessionsDir(sessionsDir));
    }
    await runCheck("sessions-integrity", "Session store integrity", () => checkSessionsIntegrity(sessionsDir, raw.readSessionFileForIntegrity));
    await runCheck("storage", "Session storage", () => checkStorage(sessionsDir, raw.scanStorageSubdir));
    await runCheck("writer-lock", "Writer lock", () => checkWriterLock(sessionsDir, isProcessAlive));
    await runCheck("roles", "Role configuration", () => checkRoles(config));
    if (!localOnly) {
      await runCheck("endpoint", "Provider endpoint", () => checkEndpoint(config, raw));
    }
    await runCheck("web-assets", "Web assets", () => checkWebAssets(webRoots));
    await runCheck("plugins", "Plugins directory", () => checkPlugins(cwd));
    await runCheck("tui-keys", "TUI keys file", () =>
      checkTuiKeys(tuiKeysSource(env, home, cwd)),
    );
    if (!localOnly) {
      await runCheck("tui-history", "TUI history file", () =>
        checkTuiHistory(tuiHistoryFile(env, home, cwd)),
      );
      await runCheck("mcp-config", "MCP config", () =>
        checkMcpConfig(mcpConfigFile(env, cwd)),
      );
    }
  } catch (exc) {
    checks.push(makeCheck("doctor", "Doctor", "fail", `unexpected failure: ${shortError(exc)}`));
  }
  return {
    ok: !checks.some((check) => check.status === "fail"),
    checks,
  };
}

/**
 * Stable human lines, one per check:
 *
 *     [pass] Node engine — v22.19.0
 *     [warn] Settings file — C:\...\settings.json not found — it will be created
 *
 * Formatting is deterministic: status, label, and ` — detail` only when a
 * detail exists. The optional `CliStyle` paints the status tag by severity
 * (pass=success, warn=warning, fail=error, skip=dim) and the label `strong`;
 * it defaults to `plainCliStyle`, so the rendered bytes are unchanged.
 */
export function formatDoctorReport(
  report: DoctorReport,
  style: CliStyle = plainCliStyle,
): string[] {
  const tokenFor = (status: DoctorStatus): ThemeToken => {
    switch (status) {
      case "pass":
        return "success";
      case "warn":
        return "warning";
      case "fail":
        return "error";
      default:
        return "dim";
    }
  };
  return report.checks.map((check) => {
    const suffix = check.detail ? ` — ${check.detail}` : "";
    return (
      `[${style.paint(tokenFor(check.status), check.status)}] ` +
      `${style.paint("strong", check.label)}${suffix}`
    );
  });
}
