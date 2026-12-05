/**
 * `two-brothers runs` command.
 *
 * Extracted as a BE-R5 slice.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { ParseArgsOptionsConfig } from "node:util";

import { commandUsage, renderCommandHelp } from "../clihelp.ts";
import { plainCliStyle, type CliStyle } from "../clistyle.ts";
import { defaultSessionsDir } from "../datadir.ts";
import {
  RUNS_LIST_DEFAULT_LIMIT,
  RUNS_LIST_MAX_LIMIT,
  RUNS_SHOW_DEFAULT_LIMIT,
  RUNS_SHOW_MAX_LIMIT,
  formatRunListHuman,
  formatRunShowHuman,
  formatRunShowMarkdown,
  listRuns,
  showRun,
} from "../runhistory.ts";
import {
  HELP_OPTIONS,
  isHelpRequested,
  parseCommandArgs,
  parseLimit,
  type CliIO,
} from "./args.ts";

const RUNS_OPTIONS = {
  "sessions-dir": { type: "string" as const },
  session: { type: "string" as const },
  status: { type: "string" as const },
  limit: { type: "string" as const },
  format: { type: "string" as const },
  out: { type: "string" as const },
  force: { type: "boolean" as const, default: false },
  json: { type: "boolean" as const, default: false },
  ...HELP_OPTIONS,
} satisfies ParseArgsOptionsConfig;

function runsUsageError(message: string, io: CliIO): number {
  io.error(`[error] ${message}`);
  io.error(`Usage: ${commandUsage("runs")}`);
  io.error("Run 'two-brothers runs --help'.");
  return 2;
}

export async function doRuns(
  argv: string[],
  io: CliIO,
  style: CliStyle = plainCliStyle,
): Promise<number> {
  const parsed = parseCommandArgs(argv, RUNS_OPTIONS, "runs", io, true);
  if (parsed === null) return 2;
  const { values, positionals } = parsed;
  if (isHelpRequested(values)) {
    io.log(renderCommandHelp("runs", style));
    return 0;
  }
  const sessionsDir =
    typeof values["sessions-dir"] === "string" && values["sessions-dir"].trim()
      ? values["sessions-dir"].trim()
      : defaultSessionsDir(process.cwd());
  const jsonMode = values.json === true;
  const formatRaw = typeof values.format === "string" ? values.format.trim().toLowerCase() : "";
  const outRaw = typeof values.out === "string" ? values.out.trim() : "";
  const force = values.force === true;
  const limitResult = parseLimit(values.limit, io);
  if (!limitResult.ok) return 2;
  if (formatRaw !== "" && formatRaw !== "text" && formatRaw !== "json" && formatRaw !== "markdown") {
    return runsUsageError(
      `unknown format: ${String(values.format)} (use text, json or markdown)`,
      io,
    );
  }
  if (jsonMode && formatRaw !== "" && formatRaw !== "json") {
    return runsUsageError(
      `conflicting format: --json conflicts with --format ${formatRaw}`,
      io,
    );
  }
  const subcommand = positionals[0];
  if (subcommand === undefined) {
    return runsUsageError("no subcommand: runs <list|show> [flags]", io);
  }
  if (subcommand === "list") {
    if (positionals.length > 1) {
      return runsUsageError(`unexpected argument: ${positionals.slice(1).join(" ")}`, io);
    }
    if (formatRaw !== "" && formatRaw !== "json" && formatRaw !== "text") {
      return runsUsageError(
        `unsupported format for runs list: ${formatRaw} (use text or json)`,
        io,
      );
    }
    if (outRaw) {
      return runsUsageError("--out is only supported for runs show", io);
    }
    const sessionFilter = typeof values.session === "string" ? values.session.trim() : "";
    const statusFilter = typeof values.status === "string" ? values.status.trim() : "";
    const limit = limitResult.limit === undefined
      ? RUNS_LIST_DEFAULT_LIMIT
      : Math.min(Math.max(0, limitResult.limit), RUNS_LIST_MAX_LIMIT);
    const result = await listRuns({
      sessionsDir,
      session: sessionFilter || undefined,
      status: statusFilter || undefined,
      limit,
    });
    const listJson = jsonMode || formatRaw === "json";
    if (listJson) {
      io.log(JSON.stringify({
        runs: result.runs,
        limited: result.limited,
        skipped_files: result.skipped_files,
        scanned_bytes: result.scanned_bytes,
        max_file_bytes: result.max_file_bytes,
        max_total_bytes: result.max_total_bytes,
      }));
      return 0;
    }
    io.log(formatRunListHuman(result.runs));
    if (result.limited) {
      io.error(`[note] scan limited: skipped ${result.skipped_files} over-cap sidecar file(s); results may be incomplete`);
    }
    return 0;
  }
  if (subcommand === "show") {
    const runId = positionals[1];
    if (!runId) {
      return runsUsageError("no run id: runs show <run_id> [flags]", io);
    }
    if (positionals.length > 2) {
      return runsUsageError(`unexpected argument: ${positionals.slice(2).join(" ")}`, io);
    }
    const format = jsonMode || formatRaw === "json" ? "json" : formatRaw === "markdown" ? "markdown" : "text";
    const limit = limitResult.limit === undefined
      ? RUNS_SHOW_DEFAULT_LIMIT
      : Math.min(Math.max(0, limitResult.limit), RUNS_SHOW_MAX_LIMIT);
    const detail = await showRun({ sessionsDir, runId, limit });
    if (detail === null) {
      io.error(`run ${runId} not found`);
      return 1;
    }
    let body: string;
    if (format === "json") {
      body = JSON.stringify({
        run: detail.run,
        events: detail.events,
        limited: detail.limited,
        skipped_files: detail.skipped_files,
      });
    } else if (format === "markdown") {
      body = formatRunShowMarkdown(detail);
    } else {
      body = formatRunShowHuman(detail);
    }
    if (outRaw) {
      const outPath = path.resolve(outRaw);
      if (fs.existsSync(outPath) && !force) {
        io.error(`[error] output file exists: ${outPath} (use --force to overwrite)`);
        return 1;
      }
      const outDir = path.dirname(outPath);
      const tmpPath = path.join(
        outDir,
        `.tmp-runs-show-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      );
      try {
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(tmpPath, body.endsWith("\n") ? body : body + "\n", "utf-8");
        try {
          fs.renameSync(tmpPath, outPath);
        } catch (renameExc) {
          if (force && fs.existsSync(outPath)) {
            fs.rmSync(outPath, { force: true });
            fs.renameSync(tmpPath, outPath);
          } else {
            throw renameExc;
          }
        }
      } catch (exc) {
        try {
          fs.rmSync(tmpPath, { force: true });
        } catch {
          // ignore cleanup failure
        }
        io.error(
          `[error] cannot write ${outPath}: ${exc instanceof Error ? exc.message : String(exc)}`,
        );
        return 1;
      }
      io.log(outPath);
      return 0;
    }
    io.log(body);
    if (format === "text" && detail.limited) {
      io.error(`[note] scan limited: skipped ${detail.skipped_files} over-cap sidecar file(s); results may be incomplete`);
    }
    return 0;
  }
  return runsUsageError(`unknown subcommand: ${subcommand} (runs takes 'list' or 'show')`, io);
}

