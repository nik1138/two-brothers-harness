#!/usr/bin/env node
/**
 * CLI for the Two Brothers harness. Mirrors the original prototype's CLI
 * (removed 2026-11-04; see git history).
 *
 *   node src/cli.ts run "<task>" [flags]
 *   node src/cli.ts run - [flags]                (task from stdin, max 1 MiB)
 *   node src/cli.ts run --task-file <path> [flags]
 *   node src/cli.ts chat [flags]
 *   node src/cli.ts tui [task] [flags]
 *   node src/cli.ts help [command | --all]
 *   node src/cli.ts sessions [--sessions-dir <dir>] [--json] [--limit N]
 *   node src/cli.ts sessions show <name> [--json] [--limit N]
 *   node src/cli.ts config [--json] [provider flags]
 *   node src/cli.ts selftest
 *   node src/cli.ts models --base-url <url> [--api-key <key>] [--json]
 *   node src/cli.ts onboard [--sessions-dir <dir>] [--preset <id>] [--non-interactive]
 *   node src/cli.ts doctor [--json] [--sessions-dir <dir>] [--timeout <s>]
 *   node src/cli.ts completions <bash|zsh|fish|powershell>
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { fileURLToPath } from "node:url";

import {
  resolveConfig,
  type Config,
} from "./config.ts";

import {
  plainCliStyle,
  resolveCliStyle,
  type CliStyle,
} from "./clistyle.ts";
import {
  isHelpRequested,
  mcpConfigFromValues,
  parseCommandArgs,
  BOOLEAN_CONFIG_FLAGS,
  commandsRootsForCli,
  paintWarningPrefix,
  pluginSelectionForCli,
  pluginsDirForCli,
  printHelp,
  reportUnknownCommand,
  reportUnknownOption,
  sessionsDirForCli,
  skillsRootsForCli,
  streamTokensForCli,
  type CliIO,
  type OutputMode,
  type ParsedCommandArgs,
} from "./cli/args.ts";
export { addPickedWorkspace, commandsRootsForCli, deriveTitle, mcpConfigFromValues, pluginSelectionForCli, pluginsDirForCli, sessionsDirForCli, skillsRootsForCli, streamTokensForCli };
export { loadRunResources, mergePluginScopes, type CliRunResources };
export { costLine, estimateRunCost, estimateRunCostByRole, usageLine, workModeWithoutToolsWarning };
export type { RoleCostView, RunOnceOptions };
export { scanSessionFile } from "./cli/sessions.ts";
export { SERVE_SHUTDOWN_GRACE_MS, shutdownServe };
export {
  resolveTuiKeyCommandsForCli,
  tuiKeysFileForCli,
  tuiKeysWatchForCli,
  tuiMouseForCli,
  type CliTuiKeysFile,
};
import { doCompletions } from "./cli/completionscmd.ts";
import { doConfig } from "./cli/configcmd.ts";
import { doDoctor } from "./cli/doctorcmd.ts";
import { doHelp } from "./cli/helpcmd.ts";
import { doMcp } from "./cli/mcp.ts";
import { doModels } from "./cli/modelscmd.ts";
import { doOnboard } from "./cli/onboard.ts";
import { doPlugins } from "./cli/pluginscmd.ts";
import { doRuns } from "./cli/runs.ts";
import { doSelftest } from "./cli/selftestcmd.ts";
import {
  doServe,
  SERVE_SHUTDOWN_GRACE_MS,
  shutdownServe,
} from "./cli/serve.ts";
import { doSessions } from "./cli/sessions.ts";
import { doSpill } from "./cli/spill.ts";
import { doTui } from "./cli/tui.ts";

import { doRun } from "./cli/run.ts";
import {
  doChat,
  packageVersion,
} from "./cli/chat.ts";
import {
  loadRunResources,
  mergePluginScopes,
  type CliRunResources,
} from "./cli/run_common.ts";

import {
  costLine,
  estimateRunCost,
  estimateRunCostByRole,
  usageLine,
  workModeWithoutToolsWarning,
  type RoleCostView,
  type RunOnceOptions,
} from "./cli/run_once.ts";
import { doSupport } from "./cli/support.ts";
import {
  addPickedWorkspace,
  doWorkspaces,
} from "./cli/workspacescmd.ts";
import {
  resolveTuiKeyCommandsForCli,
  tuiKeysFileForCli,
  tuiKeysWatchForCli,
  tuiMouseForCli,
  type CliTuiKeysFile,
} from "./cli/tui_keys.ts";
import {
  renderMessages,
} from "./clilayout.ts";
import {
  runFailureWarnings,
} from "./harness.ts";

import { deriveTitle } from "./metadata.ts";

import {
  ANTHROPIC_MIN_THINKING_BUDGET,
} from "./provider.ts";

/**
 * The shared `run` / `chat` / `tui` / `serve` flag table. Exported so the
 * help catalog (`src/clihelp.ts`) can be checked for parity and so shell
 * completions can be generated from the same source.
 */
import {
  OPTIONS,
  DRY_RUN_OPTIONS,
  TASK_FILE_OPTIONS,
  APPROVAL_MODE_OPTIONS,
  THINKING_BUDGET_OPTIONS,
  TUI_OPTIONS,
  RUN_INPUT_OPTIONS,
} from "./cli/args.ts";
export { OPTIONS, DRY_RUN_OPTIONS, TASK_FILE_OPTIONS, APPROVAL_MODE_OPTIONS, THINKING_BUDGET_OPTIONS, TUI_OPTIONS, RUN_INPUT_OPTIONS };

/**
 * Validate an explicit `--approval-mode` (or its `TWO_BROTHERS_APPROVAL_MODE`
 * env counterpart) before `resolveConfig` runs: an unknown mode is a usage
 * error the caller reports as exit 2, not a rejected run. `null` = valid or
 * absent (the default applies).
 */
/**
 * Validate an explicit `--thinking-budget` (or its
 * `TWO_BROTHERS_THINKING_BUDGET` env counterpart) before `resolveConfig` runs:
 * it must be a positive integer of at least `ANTHROPIC_MIN_THINKING_BUDGET`
 * (1024). `null` = valid or absent. A budget that does not fit under the
 * effective `max_tokens` is not an error here: the Anthropic adapter keeps the
 * request valid by raising that cap with one honest warning (the
 * budget < max_tokens relationship is a provider-api detail the adapter owns).
 */
export type { CliIO, OutputMode } from "./cli/args.ts";

const defaultIO: CliIO = {
  log: (line) => console.log(line),
  error: (line) => console.error(line),
  // A getter, not a snapshot: `main` is called once per process but tests and
  // embedders can flip the terminal state; the live decision must read it then.
  get isTTY() {
    return process.stdout.isTTY === true;
  },
};

// --------------------------------------------------------------------------- //
// help + argument-error plumbing (all help text lives in src/clihelp.ts)
// --------------------------------------------------------------------------- //

// isHelpRequested lives in ./cli/args.ts (BE-R5 per-command module extraction).

/** Paint the leading `[warn]` marker of a diagnostic line, leaving text intact. */
/** Print the concise grouped top-level help (bare invocation, `--help`, ...). */
// reportUnknownOption, ParsedCommandArgs, parseCommandArgs live in
// ./cli/args.ts (BE-R5 per-command module extraction).

// renderPromptAudits and auditUsageSuffix moved to cli/run_once.ts (BE-R5).

// The per-envelope renderer, the finished-transcript renderer and the live TTY
// projection live together in `src/clilayout.ts`, so one implementation feeds
// piped output, tests and the incremental path. `renderMessages` stays part of
// this module's surface for existing importers.
export { renderMessages };

/**
 * Boolean parser flags (`--compact`, `--resume`, `--json`, …). Their parser
 * default is `false`, so forwarding that default as a config arg would override
 * a true `TWO_BROTHERS_*` env value (resolveConfig merges env before args).
 * They are forwarded only when the flag is actually set.
 */

/**
 * Resolve the non-interactive output mode. Explicit output flags and modes
 * come first (`--stream` > `--json-events` > `--mode print|json` > bare
 * `--json`), then `Config.jsonOut` — the bare `--json` flag or its env
 * spelling `TWO_BROTHERS_JSON` (aligned by contract) — then the human text
 * default.
 */

/**
 * Per-role endpoints from the four Stage 18 CLI flags (and their
 * `TWO_BROTHERS_SENIOR_*` / `TWO_BROTHERS_JUNIOR_*` env equivalents, picked
 * up by `resolveConfig`). Env/flags pin these — they are never persisted
 * (the CLI has no settings store). The harness resolves each endpoint against
 * the shared credential pair atomically: a URL-only override may inherit a
 * shared key only on the same origin, while a complete pair wins. Returns
 * undefined when no per-role field is set (the shared-config path).
 */

// nativeProviders moved to cli/run_once.ts (BE-R5).

// --------------------------------------------------------------------------- //
// plugins + skills for run/chat (the server owns the same wiring in server.ts)
// --------------------------------------------------------------------------- //

/**
 * Plugin directory for a run: `--plugins-dir` > `TWO_BROTHERS_PLUGINS_DIR`
 * > `<cwd>/plugins` (the repo convention). Env and flags are pinned like
 * every other `TWO_BROTHERS_*` value — never persisted.
 */

/**
 * MCP config file for an invocation: `--mcp-config` > the pinned
 * `TWO_BROTHERS_MCP_CONFIG` environment variable (`clihelp.ts` and
 * `docs/cli-reference.md` map the two to each other). A blank/whitespace
 * value on either layer means "not configured"; a blank flag falls back to
 * the env value. The path is returned as given — the MCP loader resolves
 * relative paths — and flag/env are pinned like every other `TWO_BROTHERS_*`
 * value, never persisted.
 */
/** Truthy `TWO_BROTHERS_*` boolean env value (the `coerce` convention). */
/**
 * Token-level streaming request: the `--stream-tokens` flag or its pinned
 * env default `TWO_BROTHERS_STREAM_TOKENS`. Only meaningful with `--stream`
 * (the run-stream NDJSON sink is what carries the `token` records), so the
 * caller treats it as a usage error otherwise.
 */
/** One `run`/`chat` process's plugin + skill resources. */
/**
 * Honest work-mode notice, or `null` when no warning applies. Work mode
 * without a workspace leaves the junior with no workspace tools, so file
 * changes and commands are unavailable. The harness emits the same warning in
 * `result.warnings`; this helper keeps the condition stable for tests/CLI.
 */

// --------------------------------------------------------------------------- //
// chat REPL: first-party base commands (src/basecommands.ts)
// --------------------------------------------------------------------------- //

export async function main(
  argv: string[],
  io: CliIO = defaultIO,
  style?: CliStyle,
): Promise<number> {
  const cliStyle = style ?? (io === defaultIO ? resolveCliStyle() : plainCliStyle);
  if (argv.length === 0) {
    // Modern-CLI convention: an interactive terminal opens the full TUI
    // (like opencode/kimi bare invocations); piped or CI invocations get
    // the usage screen so scripts keep working.
    if (process.stdin.isTTY === true) return doTui([], io, cliStyle);
    printHelp(io, cliStyle);
    return 0;
  }
  const command = argv[0];
  if (command === "help") return doHelp(argv.slice(1), io, cliStyle);
  if (command === "--help" || command === "-h") {
    printHelp(io, cliStyle);
    return 0;
  }
  if (command === "--version" || command === "-v") {
    io.log(packageVersion());
    return 0;
  }
  try {
    if (command === "selftest") return await doSelftest(argv.slice(1), io, cliStyle);
    if (command === "sessions") return await doSessions(argv.slice(1), io, cliStyle);
    if (command === "runs") return await doRuns(argv.slice(1), io, cliStyle);
    if (command === "spill") return await doSpill(argv.slice(1), io, cliStyle);
    if (command === "workspaces") return await doWorkspaces(argv.slice(1), io, cliStyle);
    if (command === "mcp") return await doMcp(argv.slice(1), io, cliStyle);
    if (command === "plugins") return await doPlugins(argv.slice(1), io, cliStyle);
    if (command === "run") return await doRun(argv.slice(1), io, cliStyle);
    if (command === "chat") return await doChat(argv.slice(1), io, cliStyle);
    if (command === "tui") return await doTui(argv.slice(1), io, cliStyle);
    if (command === "serve") return await doServe(argv.slice(1), io, cliStyle);
    if (command === "models") return await doModels(argv.slice(1), io, cliStyle);
    if (command === "onboard") return await doOnboard(argv.slice(1), io, cliStyle);
    if (command === "doctor") return await doDoctor(argv.slice(1), io, cliStyle, BOOLEAN_CONFIG_FLAGS);
    if (command === "support") return await doSupport(argv.slice(1), io, cliStyle);
    if (command === "config") return await doConfig(argv.slice(1), io, cliStyle, BOOLEAN_CONFIG_FLAGS);
    if (command === "completions") return await doCompletions(argv.slice(1), io, cliStyle);
    // An option in the command position (`two-brothers --bogus`) is an unknown
    // option; anything else is an unknown command (both exit 2 with a hint).
    if (command.startsWith("-")) {
      reportUnknownOption(command, undefined, io);
      return 2;
    }
    return reportUnknownCommand(command, io, cliStyle);
  } catch (err) {
    const warnings = runFailureWarnings(err) ?? [];
    if (warnings.length > 0) {
      for (const warning of warnings) {
        io.error(paintWarningPrefix(cliStyle, `[warn] ${warning}`));
      }
      try {
        Object.defineProperty(err, "__tbWarningsPrinted", {
          value: true,
          configurable: true,
        });
      } catch {
        // ignore: best-effort guard against double-print in script entry
      }
    }
    throw err;
  }
}

/**
 * True when this module is the process entry point. npm's POSIX `.bin`
 * entries are symlinks: `process.argv[1]` keeps the symlink path while
 * `import.meta.url` is already resolved to the real file, so a plain string
 * comparison misses. Compare canonical real paths on both sides instead
 * (also correct under `node --preserve-symlinks`, where the module URL keeps
 * the link path too). A missing entry path or unreadable file is not us.
 */
export function isCliEntry(moduleUrl: string, argv1: string | undefined): boolean {
  if (argv1 === undefined) return false;
  try {
    return fs.realpathSync(fileURLToPath(moduleUrl)) === fs.realpathSync(argv1);
  } catch {
    return false;
  }
}

const invokedAsScript = isCliEntry(import.meta.url, process.argv[1]);

if (invokedAsScript) {
  main(process.argv.slice(2))
    .then((code) => {
      // Set exit code without force-killing the loop (keeps libuv handles clean).
      process.exitCode = code;
    })
    .catch((err) => {
      const alreadyPrinted = Boolean(
        err && typeof err === "object" && (err as { __tbWarningsPrinted?: unknown }).__tbWarningsPrinted,
      );
      if (!alreadyPrinted) {
        for (const warning of runFailureWarnings(err) ?? []) {
          console.error(`[warn] ${warning}`);
        }
      }
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
