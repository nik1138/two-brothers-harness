/**
 * `two-brothers tui` command.
 *
 * Extracted as a BE-R5 slice.
 */
import type { ParseArgsOptionsConfig } from "node:util";

import { renderCommandHelp } from "../clihelp.ts";
import { plainCliStyle, type CliStyle } from "../clistyle.ts";
import { resolveConfig, type Config } from "../config.ts";
import { defaultSessionsDir } from "../datadir.ts";
import {
  approvalModeWarning,
  normalizeApprovalMode,
} from "../permissions.ts";
import { runTuiApp } from "../tui/app.ts";
import {
  APPROVAL_MODE_OPTIONS,
  BOOLEAN_CONFIG_FLAGS,
  HELP_OPTIONS,
  OPTIONS,
  THINKING_BUDGET_OPTIONS,
  TUI_OPTIONS,
  acceptanceConfigForCli,
  approvalModeProblem,
  argsToConfigArgs,
  commandsRootsForCli,
  isHelpRequested,
  isOutputMode,
  mcpConfigFromValues,
  paintWarningPrefix,
  parseCommandArgs,
  pluginsDirForCli,
  reportAcceptanceConfigProblem,
  reportApprovalModeProblem,
  reportRunBudgetCliProblem,
  reportThinkingBudgetProblem,
  runBudgetCliProblem,
  skillsRootsForCli,
  streamTokensForCli,
  thinkingBudgetProblem,
  type CliIO,
} from "./args.ts";
import {
  printTuiHelp,
  resolveTuiKeyCommandsForCli,
  tuiKeysWatchForCli,
  tuiMouseForCli,
} from "./tui_keys.ts";
import type { AcceptanceConfig } from "../acceptance.ts";

export async function doTui(
  argv: string[],
  io: CliIO,
  style: CliStyle = plainCliStyle,
): Promise<number> {
  const parsed = parseCommandArgs(
    argv,
    { ...OPTIONS, ...TUI_OPTIONS, ...APPROVAL_MODE_OPTIONS, ...THINKING_BUDGET_OPTIONS, ...HELP_OPTIONS },
    "tui",
    io,
    true,
  );
  if (parsed === null) return 2;
  const { values, positionals } = parsed;
  // The keys file is read once at startup: the same resolved table drives
  // `--help`, matching, labels, the palette/help listings and the status hints.
  // An unreadable/invalid file prints one honest line and keeps the defaults.
  // `--keys-watch`/TWO_BROTHERS_TUI_KEYS_WATCH then keeps watching the captured
  // path and applies valid edits through the same validated reload path.
  const keyResolution = resolveTuiKeyCommandsForCli(values);
  if (keyResolution.diagnostics.length > 0) {
    io.error(`[tui keys] ${keyResolution.diagnostics.join("; ")}`);
  }
  if (isHelpRequested(values)) {
    printTuiHelp(io, style, keyResolution.commands);
    return 0;
  }
  const approvalProblem = approvalModeProblem(values);
  if (approvalProblem !== null) return reportApprovalModeProblem("tui", approvalProblem, io);
  const thinkingProblem = thinkingBudgetProblem(values);
  if (thinkingProblem !== null) return reportThinkingBudgetProblem("tui", thinkingProblem, io);
  const budgetProblem = runBudgetCliProblem(values);
  if (budgetProblem !== null) return reportRunBudgetCliProblem("tui", budgetProblem, io);
  if (isOutputMode(values.mode)) {
    io.error(
      "Error: tui is interactive; --mode takes consult|work|auto (print/json are run output modes).",
    );
    return 2;
  }
  let cfg: Config;
  try {
    cfg = resolveConfig(argsToConfigArgs(values, BOOLEAN_CONFIG_FLAGS));
  } catch (exc) {
    io.error(`[error] ${exc instanceof Error ? exc.message : String(exc)}`);
    return 2;
  }
  const initialTask = positionals.join(" ").trim();
  const workspace = typeof values.workspace === "string" ? values.workspace.trim() : "";
  // `--sessions-dir <dir>` overrides the default `<cwd>/.two_brothers/sessions` store for this
  // TUI process (the store whose single-writer lock the TUI holds).
  const sessionsDir =
    typeof values["sessions-dir"] === "string" ? values["sessions-dir"].trim() : "";
  let acceptance: AcceptanceConfig;
  try {
    acceptance = acceptanceConfigForCli(
      values,
      sessionsDir !== "" ? sessionsDir : defaultSessionsDir(process.cwd()),
    );
  } catch (exc) {
    return reportAcceptanceConfigProblem("tui", exc, io);
  }
  // A `--approval-mode`/env value pins the policy for THIS TUI process only
  // (never persisted): without one the saved `approval_policy` setting is read
  // per turn and `/permission` writes it. The pin is reported honestly in the
  // `/permission` dialog, and `allow-all` gets the same visible warning the CLI
  // run path prints.
  const rawApprovalMode =
    (typeof values["approval-mode"] === "string" && values["approval-mode"].trim()) ||
    (process.env.TWO_BROTHERS_APPROVAL_MODE ?? "").trim();
  const pinnedApprovalMode = rawApprovalMode
    ? (normalizeApprovalMode(rawApprovalMode) ?? undefined)
    : undefined;
  if (pinnedApprovalMode !== undefined) {
    const warning = approvalModeWarning(pinnedApprovalMode);
    if (warning !== null) io.error(paintWarningPrefix(style, `[warn] ${warning}`));
  }
  // `--mcp-config` > `TWO_BROTHERS_MCP_CONFIG`, pinned for this TUI process only.
  const mcpConfig = mcpConfigFromValues(values);
  return runTuiApp({
    cfg,
    io,
    commands: keyResolution.commands,
    keysSource: { path: keyResolution.file.path, origin: keyResolution.file.origin },
    keysState: keyResolution.state,
    keysDiagnostics: keyResolution.diagnostics,
    keysVersion: keyResolution.version,
    ...(tuiKeysWatchForCli(values) ? { keysWatch: true } : {}),
    ...(tuiMouseForCli(values) ? { mouse: true } : {}),
    pluginsDir: pluginsDirForCli(values),
    skillsRoots: skillsRootsForCli(values),
    commandsRoots: commandsRootsForCli(values),
    ...(workspace !== "" ? { workspaceRoot: workspace } : {}),
    ...(sessionsDir !== "" ? { sessionsDir } : {}),
    ...(pinnedApprovalMode !== undefined ? { approvalMode: pinnedApprovalMode } : {}),
    ...(mcpConfig !== undefined ? { mcpConfig } : {}),
    acceptance,
    ...(streamTokensForCli(values) ? { streamTokens: true } : {}),
    ...(initialTask ? { initialTask } : {}),
  });
}

// --------------------------------------------------------------------------- //
// sessions: list session JSONL files with derived titles
// --------------------------------------------------------------------------- //

