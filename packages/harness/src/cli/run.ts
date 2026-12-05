/**
 * `two-brothers run` command.
 *
 * Extracted as a BE-R5 slice.
 */
import * as process from "node:process";

import type { AcceptanceConfig } from "../acceptance.ts";
import { resolveConfig } from "../config.ts";
import { commandUsage, renderCommandHelp } from "../clihelp.ts";
import { plainCliStyle, type CliStyle } from "../clistyle.ts";
import { defaultSessionsDir } from "../datadir.ts";
import { SessionError } from "../session.ts";
import {
  HELP_OPTIONS,
  LIVE_OPTIONS,
  OPTIONS,
  RUN_INPUT_OPTIONS,
  APPROVAL_MODE_OPTIONS,
  THINKING_BUDGET_OPTIONS,
  BOOLEAN_CONFIG_FLAGS,
  acceptanceConfigForCli,
  approvalModeProblem,
  argsToConfigArgs,
  isHelpRequested,
  isOutputMode,
  liveFlag,
  mcpConfigFromValues,
  parseCommandArgs,
  reportAcceptanceConfigProblem,
  reportApprovalModeProblem,
  reportRunBudgetCliProblem,
  reportThinkingBudgetProblem,
  resolveOutputMode,
  runBudgetCliProblem,
  streamTokensForCli,
  thinkingBudgetProblem,
  type CliIO,
} from "./args.ts";
import { printDryRun } from "./dry_run.ts";
import { loadRunResources, openSession } from "./run_common.ts";
import { TaskInputError, resolveRunTask, type ResolvedTask } from "./run_input.ts";
import { runOnce } from "./run_once.ts";

export async function doRun(
  argv: string[],
  io: CliIO,
  style: CliStyle = plainCliStyle,
): Promise<number> {
  const parsed = parseCommandArgs(
    argv,
    { ...OPTIONS, ...HELP_OPTIONS, ...RUN_INPUT_OPTIONS, ...LIVE_OPTIONS, ...APPROVAL_MODE_OPTIONS, ...THINKING_BUDGET_OPTIONS },
    "run",
    io,
    true,
  );
  if (parsed === null) return 2;
  const { values, positionals } = parsed;
  if (isHelpRequested(values)) {
    io.log(renderCommandHelp("run", style));
    return 0;
  }
  const approvalProblem = approvalModeProblem(values);
  if (approvalProblem !== null) return reportApprovalModeProblem("run", approvalProblem, io);
  const thinkingProblem = thinkingBudgetProblem(values);
  if (thinkingProblem !== null) return reportThinkingBudgetProblem("run", thinkingProblem, io);
  const budgetProblem = runBudgetCliProblem(values);
  if (budgetProblem !== null) return reportRunBudgetCliProblem("run", budgetProblem, io);
  let acceptance: AcceptanceConfig;
  try {
    acceptance = acceptanceConfigForCli(
      values,
      typeof values["sessions-dir"] === "string" && values["sessions-dir"].trim()
        ? values["sessions-dir"].trim()
        : defaultSessionsDir(process.cwd()),
    );
  } catch (exc) {
    return reportAcceptanceConfigProblem("run", exc, io);
  }
  const cfg = resolveConfig(argsToConfigArgs(values, BOOLEAN_CONFIG_FLAGS));
  if (
    values.stream === true &&
    (values.json === true || values["json-events"] === true || isOutputMode(values.mode))
  ) {
    io.error(
      "Error: --stream is its own non-interactive output mode; pick one of --stream, --json/--json-events or --mode print|json.",
    );
    return 2;
  }
  // Token-level streaming rides the run stream: without --stream there is no
  // consumer, so it mirrors the --stream × --json usage-error pattern.
  const streamTokens = streamTokensForCli(values);
  if (streamTokens && values.stream !== true) {
    io.error(
      "Error: --stream-tokens only applies to --stream; add --stream (env TWO_BROTHERS_STREAM_TOKENS is pinned like a flag).",
    );
    return 2;
  }
  const dryRun = values["dry-run"] === true;
  if (dryRun && values.stream === true) {
    io.error(
      "Error: --dry-run makes no model calls, so it cannot combine with --stream; drop one of them.",
    );
    return 2;
  }
  let resolved: ResolvedTask;
  try {
    resolved = await resolveRunTask(positionals, values);
  } catch (exc) {
    if (exc instanceof TaskInputError) {
      io.error(`[error] ${exc.message}`);
      io.error(`Usage: ${commandUsage("run")}`);
      io.error("Run 'two-brothers run --help'.");
      return 2;
    }
    throw exc;
  }
  if (dryRun) return printDryRun("run", cfg, values, io, resolved);
  const mcpConfig = mcpConfigFromValues(values);
  try {
    const context = openSession(cfg, io);
    const resources = await loadRunResources(cfg, values, io);
    // `--resume` restored the session context and its task envelopes, so the
    // historical same-task dedupe stays for this run. A fresh run (no resume,
    // or a resume that found no file) leaves the harness default: the task is
    // always appended, so a repeated prompt is a real new turn.
    const resumed = cfg.resume === true && context.events.length > 0;
    return await runOnce(cfg, resolved.task, io, context, {
      ...(mcpConfig !== undefined ? { mcpConfig } : {}),
      outputMode: resolveOutputMode(values, cfg.jsonOut),
      jsonDecision: values.json === true,
      resources,
      streamTokens,
      acceptance,
      style,
      live: liveFlag(values),
      ...(resumed ? { dedupeInitialTask: true } : {}),
    });
  } catch (exc) {
    if (exc instanceof SessionError) {
      io.error(`[error] ${exc.message}`);
      return 1;
    }
    throw exc;
  }
}
