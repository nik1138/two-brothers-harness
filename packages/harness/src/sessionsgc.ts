/**
 * Bounded retention GC for derived session-store artifacts.
 *
 * Scope is deliberately narrow: only the four derived-artifact roots under the
 * sessions directory are ever considered (`undo/`, `spill/`, `runtime/`,
 * `subagents/`). Session JSONL, metadata, settings, layout/lock markers and the
 * trash are never touched, even if they live under an unexpected path.
 *
 * The scan is bounded (max entries, max depth, max total bytes) and fail-soft:
 * symlinks/reparse points are never followed, unreadable entries are counted and
 * reported, and a deletion failure is recorded per file without aborting the
 * rest of the pass. The command exits 1 when any deletion failed so operators
 * can see exactly which files remain.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { SessionLayout, SessionLayoutLockedError } from "./sessionlayout.ts";

/** Derived-artifact categories eligible for GC, in stable report order. */
export const SESSIONS_GC_CATEGORIES = ["undo", "spill", "runtime", "subagents"] as const;
export type SessionsGcCategory = (typeof SESSIONS_GC_CATEGORIES)[number];

/** Hard scan bounds - a hostile or corrupted store must not make GC unbounded. */
export const SESSIONS_GC_MAX_ENTRIES = 20_000;
export const SESSIONS_GC_MAX_DEPTH = 16;
export const SESSIONS_GC_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;

export interface SessionsGcCategoryReport {
  category: SessionsGcCategory;
  /** Candidate regular files older than the cutoff (counted before deletion). */
  files: number;
  /** Bytes of candidate regular files (sum of lstat size). */
  bytes: number;
  /** Files removed in this pass (0 in a dry run). */
  removed: number;
  /** Candidate files that could not be deleted. */
  failed: number;
  /** Entries skipped (symlinks, unreadable, over bound, non-regular, etc.). */
  skipped: number;
  /** Bounded notes describing partial/unreadable scan conditions. */
  notes: string[];
  /** Bounded per-file deletion failures: `"<relative-path>: <reason>"`. */
  errors: string[];
}

export interface SessionsGcReport {
  sessionsDir: string;
  olderThanDays: number;
  cutoffMs: number;
  dryRun: boolean;
  categories: SessionsGcCategoryReport[];
  totals: {
    files: number;
    bytes: number;
    removed: number;
    failed: number;
    skipped: number;
  };
  /** True when any category scan was partial/unreadable. */
  partial: boolean;
  /** Bounded store-level notes (e.g. missing dir, lock refusal context). */
  notes: string[];
}

export interface SessionsGcOptions {
  sessionsDir: string;
  olderThanDays: number;
  dryRun?: boolean;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
}

export class SessionsGcError extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode = 1) {
    super(message);
    this.name = "SessionsGcError";
    this.exitCode = exitCode;
  }
}

function emptyCategory(category: SessionsGcCategory): SessionsGcCategoryReport {
  return { category, files: 0, bytes: 0, removed: 0, failed: 0, skipped: 0, notes: [], errors: [] };
}

function emptyReport(options: SessionsGcOptions, cutoffMs: number, notes: string[] = []): SessionsGcReport {
  const categories = SESSIONS_GC_CATEGORIES.map(emptyCategory);
  return {
    sessionsDir: path.resolve(options.sessionsDir),
    olderThanDays: options.olderThanDays,
    cutoffMs,
    dryRun: options.dryRun === true,
    categories,
    totals: { files: 0, bytes: 0, removed: 0, failed: 0, skipped: 0 },
    partial: false,
    notes: [...notes],
  };
}

function pushNote(notes: string[], note: string): void {
  if (!notes.includes(note)) notes.push(note);
}

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

function errorDetail(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return String(err);
}

interface ScanState {
  entries: number;
  totalBytes: number;
  partial: boolean;
}

function overBound(state: ScanState, report: SessionsGcCategoryReport): boolean {
  if (state.entries >= SESSIONS_GC_MAX_ENTRIES) {
    state.partial = true;
    pushNote(report.notes, `scan stopped at ${SESSIONS_GC_MAX_ENTRIES} entries`);
    return true;
  }
  if (state.totalBytes >= SESSIONS_GC_MAX_TOTAL_BYTES) {
    state.partial = true;
    pushNote(report.notes, `scan stopped at ${SESSIONS_GC_MAX_TOTAL_BYTES} bytes`);
    return true;
  }
  return false;
}

/**
 * Recursively collect candidate files (regular, older than cutoff) under `dir`.
 * Symlinks/reparse points are never followed or deleted. Returns directory
 * paths in postorder (children before parents) so empty-directory cleanup can be
 * attempted safely after file deletions.
 */
function scanCategory(
  rootDir: string,
  cutoffMs: number,
  report: SessionsGcCategoryReport,
  state: ScanState,
): { candidates: string[]; dirsPostorder: string[] } {
  const candidates: string[] = [];
  const dirsPostorder: string[] = [];

  const walk = (dir: string, depth: number): void => {
    if (overBound(state, report)) return;
    if (depth > SESSIONS_GC_MAX_DEPTH) {
      state.partial = true;
      report.skipped += 1;
      pushNote(report.notes, `max depth ${SESSIONS_GC_MAX_DEPTH} reached`);
      return;
    }

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      state.partial = true;
      report.skipped += 1;
      pushNote(report.notes, `unreadable directory: ${errorDetail(err)}`);
      return;
    }

    for (const entry of entries) {
      if (overBound(state, report)) return;
      state.entries += 1;
      const full = path.join(dir, entry.name);

      let lst: fs.Stats;
      try {
        lst = fs.lstatSync(full);
      } catch (err) {
        state.partial = true;
        report.skipped += 1;
        pushNote(report.notes, `unreadable entry: ${errorDetail(err)}`);
        continue;
      }

      if (lst.isSymbolicLink()) {
        report.skipped += 1;
        continue;
      }
      if (lst.isDirectory()) {
        walk(full, depth + 1);
        dirsPostorder.push(full);
        continue;
      }
      if (!lst.isFile()) {
        report.skipped += 1;
        continue;
      }

      state.totalBytes += lst.size;
      if (lst.mtimeMs < cutoffMs) {
        candidates.push(full);
        report.files += 1;
        report.bytes += lst.size;
      }
    }
  };

  // The category root itself must be a real directory; a symlink/reparse root
  // is never followed.
  let rootLst: fs.Stats;
  try {
    rootLst = fs.lstatSync(rootDir);
  } catch (err) {
    if (isMissing(err)) return { candidates, dirsPostorder };
    state.partial = true;
    report.skipped += 1;
    pushNote(report.notes, `unreadable category root: ${errorDetail(err)}`);
    return { candidates, dirsPostorder };
  }
  if (rootLst.isSymbolicLink()) {
    report.skipped += 1;
    pushNote(report.notes, "category root is a symlink/reparse point; skipped");
    return { candidates, dirsPostorder };
  }
  if (!rootLst.isDirectory()) {
    report.skipped += 1;
    pushNote(report.notes, "category root is not a directory; skipped");
    return { candidates, dirsPostorder };
  }

  walk(rootDir, 0);
  dirsPostorder.push(rootDir);
  return { candidates, dirsPostorder };
}

function tryRemoveEmptyDirs(dirsPostorder: string[], categoryRoot: string, report: SessionsGcCategoryReport): void {
  for (const dir of dirsPostorder) {
    // Never remove the category root itself - only empty subdirectories.
    if (path.resolve(dir) === path.resolve(categoryRoot)) continue;
    let lst: fs.Stats;
    try {
      lst = fs.lstatSync(dir);
    } catch (err) {
      if (isMissing(err)) continue;
      report.skipped += 1;
      pushNote(report.notes, `could not inspect directory for cleanup: ${errorDetail(err)}`);
      continue;
    }
    if (lst.isSymbolicLink() || !lst.isDirectory()) continue;
    let children: string[];
    try {
      children = fs.readdirSync(dir);
    } catch (err) {
      report.skipped += 1;
      pushNote(report.notes, `could not read directory for cleanup: ${errorDetail(err)}`);
      continue;
    }
    if (children.length !== 0) continue;
    try {
      fs.rmdirSync(dir);
    } catch (err) {
      if (isMissing(err)) continue;
      // Not empty anymore or permission error - report but do not count as file deletion failure.
      report.skipped += 1;
      pushNote(report.notes, `could not remove empty directory: ${errorDetail(err)}`);
    }
  }
}

function relativeToSessions(sessionsDir: string, full: string): string {
  const rel = path.relative(path.resolve(sessionsDir), full);
  return rel.split(path.sep).join("/");
}

export function validateOlderThanDays(raw: unknown): number {
  if (typeof raw === "number") {
    if (Number.isInteger(raw) && raw > 0) return raw;
    throw new SessionsGcError(
      `invalid --older-than-days: ${String(raw)} (expected a positive integer)`,
      2,
    );
  }
  const text = String(raw ?? "").trim();
  if (!/^[1-9]\d*$/.test(text)) {
    throw new SessionsGcError(
      `invalid --older-than-days: ${text === "" ? "(missing)" : text} (expected a positive integer)`,
      2,
    );
  }
  const n = Number(text);
  if (!Number.isInteger(n) || n <= 0) {
    throw new SessionsGcError(
      `invalid --older-than-days: ${text} (expected a positive integer)`,
      2,
    );
  }
  return n;
}

/**
 * Run sessions GC. Acquires the store writer lock for the scan+delete window
 * (unless the sessions dir is missing, which is an honest empty result). Throws
 * SessionsGcError for usage/lock failures; returns a report for completed scans
 * (even when some deletions failed - caller should exit 1 in that case).
 */
export function runSessionsGc(options: SessionsGcOptions): SessionsGcReport {
  const olderThanDays = validateOlderThanDays(options.olderThanDays);
  const now = options.now?.() ?? Date.now();
  const cutoffMs = now - olderThanDays * 24 * 60 * 60 * 1000;
  const sessionsDir = path.resolve(options.sessionsDir);
  const dryRun = options.dryRun === true;

  if (!fs.existsSync(sessionsDir)) {
    return emptyReport({ ...options, olderThanDays }, cutoffMs, ["sessions directory does not exist"]);
  }

  // Refuse to operate on a non-directory root.
  let rootLst: fs.Stats;
  try {
    rootLst = fs.lstatSync(sessionsDir);
  } catch (err) {
    throw new SessionsGcError(`cannot stat sessions directory: ${errorDetail(err)}`, 1);
  }
  if (!rootLst.isDirectory()) {
    throw new SessionsGcError(`sessions directory is not a directory: ${sessionsDir}`, 1);
  }

  const layout = new SessionLayout(sessionsDir);
  let release: (() => void) | undefined;
  try {
    release = layout.acquireWriterLock("sessions gc");
  } catch (err) {
    if (err instanceof SessionLayoutLockedError) {
      throw new SessionsGcError(err.message, 1);
    }
    throw new SessionsGcError(`cannot acquire writer lock: ${errorDetail(err)}`, 1);
  }

  try {
    const report = emptyReport({ ...options, olderThanDays }, cutoffMs);
    const state: ScanState = { entries: 0, totalBytes: 0, partial: false };

    for (const category of SESSIONS_GC_CATEGORIES) {
      const catReport = emptyCategory(category);
      report.categories.push(catReport);
      // Replace the placeholder pushed by emptyReport? No - emptyReport already
      // created categories; but we want fresh ones. Easier to build fresh.
    }
    // Rebuild cleanly.
    report.categories = [];
    report.totals = { files: 0, bytes: 0, removed: 0, failed: 0, skipped: 0 };
    report.partial = false;
    report.notes = [];

    for (const category of SESSIONS_GC_CATEGORIES) {
      const catReport = emptyCategory(category);
      const categoryRoot = path.join(sessionsDir, category);
      const { candidates, dirsPostorder } = scanCategory(categoryRoot, cutoffMs, catReport, state);

      if (!dryRun) {
        for (const full of candidates) {
          // Defense in depth: only delete regular files that are still under the
          // category root and not symlinks at deletion time.
          const rel = path.relative(categoryRoot, full);
          if (rel.startsWith("..") || path.isAbsolute(rel)) {
            catReport.failed += 1;
            catReport.errors.push(`${relativeToSessions(sessionsDir, full)}: refused to delete outside category root`);
            continue;
          }
          let lst: fs.Stats;
          try {
            lst = fs.lstatSync(full);
          } catch (err) {
            if (isMissing(err)) {
              // Already gone - count as removed for idempotence? No, it was a
              // candidate; better count as failure to be honest? Or skip. Be
              // honest: it was counted as candidate; if missing now, treat as removed.
              catReport.removed += 1;
              continue;
            }
            catReport.failed += 1;
            catReport.errors.push(`${relativeToSessions(sessionsDir, full)}: ${errorDetail(err)}`);
            continue;
          }
          if (lst.isSymbolicLink() || !lst.isFile()) {
            catReport.skipped += 1;
            pushNote(catReport.notes, "candidate changed type before deletion; skipped");
            continue;
          }
          try {
            fs.unlinkSync(full);
            catReport.removed += 1;
          } catch (err) {
            if (isMissing(err)) {
              catReport.removed += 1;
              continue;
            }
            catReport.failed += 1;
            catReport.errors.push(`${relativeToSessions(sessionsDir, full)}: ${errorDetail(err)}`);
          }
        }
        tryRemoveEmptyDirs(dirsPostorder, categoryRoot, catReport);
      }

      report.categories.push(catReport);
      report.totals.files += catReport.files;
      report.totals.bytes += catReport.bytes;
      report.totals.removed += catReport.removed;
      report.totals.failed += catReport.failed;
      report.totals.skipped += catReport.skipped;
      if (catReport.notes.length > 0) report.partial = true;
    }

    if (state.partial) report.partial = true;
    return report;
  } finally {
    try {
      release();
    } catch {
      // Best effort: lock release failure should not mask GC result.
    }
  }
}

export function formatSessionsGcHuman(report: SessionsGcReport): string {
  const lines: string[] = [];
  const mode = report.dryRun ? "dry run" : "gc";
  lines.push(`sessions ${mode}: ${report.sessionsDir}`);
  lines.push(`  older than: ${report.olderThanDays} day(s)`);
  for (const cat of report.categories) {
    const parts = [`${cat.files} file(s)`, `${cat.bytes} bytes`];
    if (report.dryRun) {
      parts.push("would remove");
    } else {
      parts.push(`${cat.removed} removed`, `${cat.failed} failed`);
    }
    if (cat.skipped > 0) parts.push(`${cat.skipped} skipped`);
    lines.push(`  ${cat.category}: ${parts.join(", ")}`);
    for (const note of cat.notes) lines.push(`    note: ${note}`);
    for (const err of cat.errors) lines.push(`    error: ${err}`);
  }
  lines.push(
    `  total: ${report.totals.files} file(s), ${report.totals.bytes} bytes` +
      (report.dryRun
        ? ""
        : `, ${report.totals.removed} removed, ${report.totals.failed} failed`),
  );
  if (report.totals.skipped > 0) lines.push(`  skipped: ${report.totals.skipped}`);
  if (report.partial) lines.push("  partial: scan was incomplete; see notes");
  for (const note of report.notes) lines.push(`  note: ${note}`);
  return lines.join("\n");
}
