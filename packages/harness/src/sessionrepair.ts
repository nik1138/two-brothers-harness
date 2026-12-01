/**
 * Explicit repair for one repairable session corruption: a torn trailing JSONL
 * record (a crash mid-append). The command is intentionally narrow — it never
 * guesses at interior corruption, never renumbers `seq`, and never touches
 * runtime sidecars, metadata files, the layout marker, or other sessions.
 *
 * A file is repairable only when exactly the last non-empty line fails to parse
 * and every earlier line parses. The repair truncates to the byte offset after
 * the last complete good line (keeping one trailing newline when a complete
 * good line exists) and rewrites atomically (temp file + fsync + rename in the
 * same directory).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { randomBytes } from "node:crypto";

import { SessionLayout, type SessionLayoutMode } from "./sessionlayout.ts";

export const SESSION_REPAIR_REASON = {
  ok: "ok",
  nothingToRepair: "nothing-to-repair",
  unknownSession: "unknown-session",
  liveLock: "live-writer-lock",
  interiorCorruption: "interior-corruption",
  multipleBadLines: "multiple-bad-lines",
  ambiguous: "ambiguous",
  readError: "read-error",
} as const;

export type SessionRepairReason = (typeof SESSION_REPAIR_REASON)[keyof typeof SESSION_REPAIR_REASON];

export interface SessionRepairResult {
  ok: boolean;
  name: string;
  path: string;
  layout: SessionLayoutMode | "unknown";
  repaired: boolean;
  dropped_bytes: number;
  dry_run: boolean;
  reason?: SessionRepairReason;
}

/** Bound error strings so --json stays safe and small. */
function boundReason(message: unknown, max = 240): string {
  const text = String(message ?? "").replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - 1)) + "…";
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (exc) {
    return (exc as NodeJS.ErrnoException).code === "EPERM";
  }
}

function hasLiveWriterLock(layout: SessionLayout): boolean {
  const holder = layout.writerLock();
  return holder !== null && pidAlive(holder.pid);
}

/** Atomic same-directory rewrite: write temp, fsync, rename. No partial file. */
function atomicWriteFile(targetPath: string, data: Buffer): void {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const tempPath = path.join(dir, `.${base}.repair-${process.pid}-${randomBytes(4).toString("hex")}.tmp`);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tempPath, "w");
    if (data.length > 0) fs.writeSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tempPath, targetPath);
  } catch (exc) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close-after-failure
      }
    }
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // best effort
    }
    throw exc;
  }
}

export interface RepairSessionOptions {
  dryRun?: boolean;
}

/**
 * Inspect and optionally repair one session file.
 *
 * The caller is responsible for resolving the session name strictly in both
 * layouts before calling this helper; `name`/`path`/`layout` describe that
 * resolved session.
 */
export function repairSessionFile(
  sessionsDir: string,
  name: string,
  sessionPath: string,
  layout: SessionLayoutMode,
  options: RepairSessionOptions = {},
): SessionRepairResult {
  const dryRun = options.dryRun === true;
  const resolvedPath = path.resolve(sessionPath);
  const base: SessionRepairResult = {
    ok: false,
    name,
    path: resolvedPath,
    layout,
    repaired: false,
    dropped_bytes: 0,
    dry_run: dryRun,
  };

  const storeLayout = new SessionLayout(sessionsDir);
  if (hasLiveWriterLock(storeLayout)) {
    return { ...base, reason: SESSION_REPAIR_REASON.liveLock };
  }

  let buffer: Buffer;
  try {
    buffer = fs.readFileSync(resolvedPath);
  } catch (exc) {
    return {
      ...base,
      reason: SESSION_REPAIR_REASON.readError,
    };
  }

  // Line-aware scan with byte offsets. We classify against the raw bytes so
  // the truncation point is exact and the doctor-reported torn-trailing case
  // (exactly the last non-empty line fails to parse, every earlier line parses)
  // is repairable even when that last line ends with a newline.
  interface LineInfo {
    start: number;
    end: number; // exclusive, includes trailing \n when present
    text: string;
    nonEmpty: boolean;
    parses: boolean;
  }
  const lines: LineInfo[] = [];
  let start = 0;
  while (start <= buffer.length) {
    let newline = buffer.indexOf(0x0a, start);
    const hasNewline = newline !== -1;
    const end = hasNewline ? newline + 1 : buffer.length;
    if (start === buffer.length && lines.length > 0 && buffer.length > 0 && buffer[buffer.length - 1] === 0x0a) {
      // A trailing \n produced an empty final split; represent it only once.
      break;
    }
    const raw = buffer.subarray(start, hasNewline ? newline : end);
    const text = raw.toString("utf-8").replace(/\r$/, "");
    const trimmed = text.trim();
    const nonEmpty = trimmed.length > 0;
    let parses = true;
    if (nonEmpty) {
      try {
        JSON.parse(trimmed);
      } catch {
        parses = false;
      }
    }
    lines.push({ start, end, text, nonEmpty, parses });
    if (!hasNewline) break;
    start = end;
    if (start === buffer.length) {
      // Buffer ends with \n: no trailing empty record to add.
      break;
    }
  }

  const badNonEmpty = lines.filter((l) => l.nonEmpty && !l.parses);
  if (badNonEmpty.length === 0) {
    return {
      ...base,
      ok: true,
      reason: SESSION_REPAIR_REASON.nothingToRepair,
    };
  }

  // Find last non-empty line index.
  let lastNonEmptyIdx = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].nonEmpty) {
      lastNonEmptyIdx = i;
      break;
    }
  }

  // Repair ONLY when exactly the last non-empty line fails to parse and every
  // earlier line parses.
  if (
    badNonEmpty.length !== 1 ||
    lastNonEmptyIdx < 0 ||
    !Object.is(lines[lastNonEmptyIdx], badNonEmpty[0])
  ) {
    const reason =
      badNonEmpty.length > 1
        ? SESSION_REPAIR_REASON.multipleBadLines
        : SESSION_REPAIR_REASON.interiorCorruption;
    return { ...base, reason };
  }

  // Byte offset just after the last complete good line.
  let lastCompleteEnd = 0;
  for (let i = lastNonEmptyIdx - 1; i >= 0; i -= 1) {
    if (lines[i].nonEmpty && lines[i].parses) {
      // end includes trailing \n when present; that keeps one trailing newline.
      lastCompleteEnd = lines[i].end;
      // But if the line had no \n (shouldn't happen for non-final), normalize.
      // For a good line that was the final buffer content with no \n, we still
      // keep it as-is by using its end; the truncation below will drop the torn
      // tail that follows.
      if (buffer[lastCompleteEnd - 1] !== 0x0a) {
        // No trailing newline on the last good line - keep as-is up to end.
      }
      break;
    }
  }

  const safeEnd = Math.max(0, Math.min(lastCompleteEnd, buffer.length));
  const dropped = buffer.length - safeEnd;
  if (dropped <= 0) {
    return { ...base, reason: SESSION_REPAIR_REASON.ambiguous };
  }

  const repairedBuffer = buffer.subarray(0, safeEnd);

  if (dryRun) {
    return {
      ...base,
      ok: true,
      repaired: true,
      dropped_bytes: dropped,
      reason: SESSION_REPAIR_REASON.ok,
    };
  }

  try {
    atomicWriteFile(resolvedPath, repairedBuffer);
  } catch {
    return { ...base, reason: SESSION_REPAIR_REASON.readError };
  }

  return {
    ...base,
    ok: true,
    repaired: true,
    dropped_bytes: dropped,
    reason: SESSION_REPAIR_REASON.ok,
  };
}

/**
 * Resolve `<name>` strictly in both layouts and repair it. Unknown names are
 * refused (exit 1 semantics by ok=false, reason=unknown-session), no write.
 */
export function repairSession(
  sessionsDir: string,
  requestedName: string,
  options: RepairSessionOptions = {},
): SessionRepairResult {
  const layout = new SessionLayout(sessionsDir);
  const resolved = layout.resolve(requestedName);
  if (resolved === null) {
    const cleanName = boundReason(requestedName, 120);
    return {
      ok: false,
      name: cleanName || String(requestedName ?? ""),
      path: "",
      layout: "unknown",
      repaired: false,
      dropped_bytes: 0,
      dry_run: options.dryRun === true,
      reason: SESSION_REPAIR_REASON.unknownSession,
    };
  }
  const mode: SessionLayoutMode = resolved.legacy ? "flat" : "dirs";
  return repairSessionFile(sessionsDir, resolved.name, resolved.sessionPath, mode, options);
}

/** Sanitize a repair result for --json output: bounded strings, stable keys. */
export function sanitizeRepairResult(result: SessionRepairResult): SessionRepairResult {
  return {
    ok: result.ok === true,
    name: boundReason(result.name, 200),
    path: boundReason(result.path, 500),
    layout: result.layout === "flat" || result.layout === "dirs" ? result.layout : "unknown",
    repaired: result.repaired === true,
    dropped_bytes:
      Number.isInteger(result.dropped_bytes) && result.dropped_bytes >= 0 ? result.dropped_bytes : 0,
    dry_run: result.dry_run === true,
    ...(result.reason ? { reason: boundReason(result.reason, 80) as SessionRepairReason } : {}),
  };
}
