/**
 * `two-brothers spill <stats|gc>`: operator-facing retention surface for
 * spilled tool-output files. The root is always `<sessions-dir>/spill`, the
 * same convention as serve/TUI.
 *
 * Extracted as part of BE-R5 (CLI per-command modules).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { ParseArgsOptionsConfig } from "node:util";

import { commandUsage, renderCommandHelp } from "../clihelp.ts";
import { plainCliStyle, type CliStyle } from "../clistyle.ts";
import { defaultSessionsDir } from "../datadir.ts";
import {
  SessionLayout,
  SessionLayoutLockedError,
} from "../sessionlayout.ts";
import {
  SpillStore,
  type SpillPruneResult,
  type SpillStats,
} from "../spill.ts";

import {
  HELP_OPTIONS,
  isHelpRequested,
  parseCommandArgs,
  type CliIO,
} from "./args.ts";

const SPILL_OPTIONS = {
  "sessions-dir": { type: "string" as const },
  "older-than": { type: "string" as const },
  "dry-run": { type: "boolean" as const, default: false },
  force: { type: "boolean" as const, default: false },
  json: { type: "boolean" as const, default: false },
  ...HELP_OPTIONS,
} satisfies ParseArgsOptionsConfig;

/** One parsed `--older-than` value: the millisecond age and its display form. */
type SpillDuration = { ok: true; ms: number; label: string } | { ok: false; error: string };

const SPILL_DURATION_UNITS: Record<string, number> = {
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/**
 * Parse the strict `spill gc --older-than` syntax: a positive integer plus one
 * lowercase unit (`m` minutes, `h` hours, `d` days). Anything else is a usage
 * error at the call site; there is no implicit/default age.
 */
function parseSpillDuration(raw: unknown): SpillDuration {
  const text = typeof raw === "string" ? raw.trim() : "";
  const match = /^([1-9]\d*)([mhd])$/.exec(text);
  if (match === null) {
    return {
      ok: false,
      error:
        `invalid --older-than: ${String(raw)} ` +
        "(use a positive integer with m, h or d, e.g. 30m, 24h, 7d)",
    };
  }
  const amount = Number.parseInt(match[1], 10);
  const unit = match[2];
  const ms = amount * SPILL_DURATION_UNITS[unit];
  if (!Number.isSafeInteger(ms) || ms <= 0) {
    return { ok: false, error: `invalid --older-than: ${text} (duration is too large)` };
  }
  return { ok: true, ms, label: `${amount}${unit}` };
}

/** Shared `spill` subcommand usage diagnostic: exit 2. */
function spillUsageError(message: string, io: CliIO): number {
  io.error(`[error] ${message}`);
  io.error(`Usage: ${commandUsage("spill")}`);
  io.error("Run 'two-brothers spill --help'.");
  return 2;
}

/** The spill root shared with serve/TUI: `<sessions-dir>/spill`. */
function spillRootFor(sessionsDir: string): string {
  return path.join(sessionsDir, "spill");
}

/**
 * `spill stats [--sessions-dir <dir>] [--json]`: read-only aggregate of the
 * valid spill artifacts. A missing root is an empty store (exit 0); an
 * existing root that is a symlink/junction or not a real directory is refused
 * (exit 1) instead of being followed.
 */
function spillStatsCommand(sessionsDir: string, jsonMode: boolean, io: CliIO): number {
  const root = spillRootFor(sessionsDir);
  const absoluteRoot = path.resolve(root);
  let stats: SpillStats;
  try {
    stats = new SpillStore(root).stats();
  } catch (exc) {
    io.error(`[error] spill stats refused: ${exc instanceof Error ? exc.message : String(exc)}`);
    return 1;
  }
  if (jsonMode) {
    io.log(JSON.stringify({ root: absoluteRoot, files: stats.files, bytes: stats.bytes }));
    return 0;
  }
  if (stats.files === 0) {
    io.log(`no spill files in ${absoluteRoot}`);
    return 0;
  }
  io.log(`${stats.files} spill file(s), ${stats.bytes} bytes in ${absoluteRoot}`);
  return 0;
}

/** Print the honest count line shared by the dry run and the real pass. */
function spillPruneSummary(
  result: SpillPruneResult,
  label: string,
  root: string,
): string {
  const tempVerb = result.dryRun ? "would be removed" : "removed";
  const temps =
    result.tempsRemoved > 0
      ? `; ${result.tempsRemoved} stale temp file(s) ${tempVerb} (${result.tempBytes} bytes)`
      : "";
  if (result.filesBefore === 0) {
    return `no spill files older than ${label} in ${root}${temps}`;
  }
  const verb = result.dryRun ? "would remove" : "removed";
  const keptVerb = result.dryRun ? "would be kept" : "kept";
  const failure =
    result.failed > 0 ? `; ${result.failed} could not be removed` : "";
  return (
    `${verb} ${result.removed} of ${result.filesBefore} spill file(s) older than ` +
    `${label} (${result.bytes} bytes); ${result.kept} ${keptVerb}${failure}${temps}`
  );
}

/**
 * `spill gc --older-than <n>m|h|d [--dry-run] [--json] [--force]`: prune valid
 * artifacts by mtime. The pass holds the sessions-store single-writer lock
 * unless `--force`, so it refuses while serve/TUI is writing; a missing
 * sessions directory is an empty store (nothing is created).
 */
function spillGcCommand(
  sessionsDir: string,
  duration: Extract<SpillDuration, { ok: true }>,
  dryRun: boolean,
  force: boolean,
  jsonMode: boolean,
  io: CliIO,
): number {
  const root = spillRootFor(sessionsDir);
  const absoluteRoot = path.resolve(root);
  // A missing store has nothing to prune; do not create it just to take a lock.
  if (!fs.existsSync(path.resolve(sessionsDir))) {
    const empty: SpillPruneResult = {
      removed: 0,
      kept: 0,
      bytes: 0,
      failed: 0,
      filesBefore: 0,
      filesAfter: 0,
      tempsRemoved: 0,
      tempBytes: 0,
      dryRun,
      errors: [],
    };
    if (jsonMode) {
      io.log(
        JSON.stringify({
          root: absoluteRoot,
          older_than_ms: duration.ms,
          older_than: duration.label,
          dry_run: dryRun,
          removed: 0,
          kept: 0,
          bytes: 0,
          failed: 0,
          files_before: 0,
          files_after: 0,
          temps_removed: 0,
          temp_bytes: 0,
          errors: [],
        }),
      );
      return 0;
    }
    io.log(spillPruneSummary(empty, duration.label, absoluteRoot));
    return 0;
  }

  let release: (() => void) | null = null;
  if (!force) {
    try {
      release = new SessionLayout(sessionsDir).acquireWriterLock("spill gc");
    } catch (exc) {
      if (exc instanceof SessionLayoutLockedError) {
        const holder = exc.holder;
        io.error(
          `[error] spill gc refused: ${holder === null ? "the sessions directory is locked by an unknown writer" : `the sessions directory is in use by ${holder.owner} (pid ${holder.pid})`}`,
        );
        io.error(
          "Stop that writer (serve/TUI) first, or pass --force " +
            "(unsafe while it is running).",
        );
        return 1;
      }
      io.error(`[error] cannot lock ${path.resolve(sessionsDir)}: ${exc instanceof Error ? exc.message : String(exc)}`);
      return 1;
    }
  }

  let result: SpillPruneResult;
  try {
    result = new SpillStore(root).prune({ olderThanMs: duration.ms, dryRun });
  } catch (exc) {
    io.error(`[error] spill gc failed: ${exc instanceof Error ? exc.message : String(exc)}`);
    return 1;
  } finally {
    release?.();
  }

  for (const line of result.errors) io.error(`[warn] ${line}`);
  if (jsonMode) {
    io.log(
      JSON.stringify({
        root: absoluteRoot,
        older_than_ms: duration.ms,
        older_than: duration.label,
        dry_run: result.dryRun,
        removed: result.removed,
        kept: result.kept,
        bytes: result.bytes,
        failed: result.failed,
        files_before: result.filesBefore,
        files_after: result.filesAfter,
        temps_removed: result.tempsRemoved,
        temp_bytes: result.tempBytes,
        errors: result.errors,
      }),
    );
    return result.failed > 0 ? 1 : 0;
  }
  io.log(spillPruneSummary(result, duration.label, absoluteRoot));
  return result.failed > 0 ? 1 : 0;
}

/**
 * `two-brothers spill <stats|gc>`: the operator-facing retention surface. The
 * root is always `<sessions-dir>/spill`, the same convention as serve/TUI.
 */
export function doSpill(
  argv: string[],
  io: CliIO,
  style: CliStyle = plainCliStyle,
): number {
  const parsed = parseCommandArgs(argv, SPILL_OPTIONS, "spill", io, true);
  if (parsed === null) return 2;
  const { values, positionals } = parsed;
  if (isHelpRequested(values)) {
    io.log(renderCommandHelp("spill", style));
    return 0;
  }
  const sessionsDir =
    typeof values["sessions-dir"] === "string" && values["sessions-dir"].trim()
      ? values["sessions-dir"]
      : defaultSessionsDir(process.cwd());
  const jsonMode = values.json === true;
  const subcommand = positionals[0];
  if (subcommand === undefined) {
    return spillUsageError("no subcommand: spill <stats|gc> [flags]", io);
  }
  if (positionals.length > 1) {
    return spillUsageError(`unexpected argument: ${positionals.slice(1).join(" ")}`, io);
  }
  if (subcommand === "stats") {
    // stats is read-only: gc's age/dry-run/force flags are usage errors here,
    // not silently ignored options.
    const gcOnly = argv.filter(
      (arg) =>
        arg === "--older-than" ||
        arg.startsWith("--older-than=") ||
        arg === "--dry-run" ||
        arg === "--force",
    );
    if (gcOnly.length > 0) {
      return spillUsageError(
        `spill stats does not accept gc-only flag(s): ${[...new Set(gcOnly)].join(", ")}`,
        io,
      );
    }
    return spillStatsCommand(sessionsDir, jsonMode, io);
  }
  if (subcommand === "gc") {
    if (values["older-than"] === undefined) {
      return spillUsageError(
        "missing --older-than: spill gc --older-than <n>m|h|d [--dry-run] [--json] [--force]",
        io,
      );
    }
    const duration = parseSpillDuration(values["older-than"]);
    if (!duration.ok) return spillUsageError(duration.error, io);
    return spillGcCommand(
      sessionsDir,
      duration,
      values["dry-run"] === true,
      values.force === true,
      jsonMode,
      io,
    );
  }
  return spillUsageError(
    `unexpected argument '${subcommand}' (spill takes 'stats' or 'gc')`,
    io,
  );
}
