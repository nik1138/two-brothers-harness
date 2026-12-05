/**
 * Shared CLI argument-parsing helpers used by command handlers.
 *
 * Extracted as part of BE-R5 (CLI per-command modules): command modules
 * import these helpers instead of reaching into cli.ts, which keeps the
 * per-command boundary free of circular dependencies.
 */
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";

import {
  allFlagNames,
  commandUsage,
  flagCandidatesForCommand,
  renderBriefUsage,
  renderMainHelp,
  suggestCommand,
  suggestFlag,
} from "../clihelp.ts";
import {
  mergeAcceptanceConfig,
  normalizeAcceptanceCommand,
  normalizeAcceptanceConfigPatch,
  type AcceptanceConfig,
  type AcceptanceConfigPatch,
} from "../acceptance.ts";
import { ANTHROPIC_MIN_THINKING_BUDGET } from "../provider.ts";
import { plainCliStyle, type CliStyle } from "../clistyle.ts";
import { defaultSessionsDir } from "../datadir.ts";
import {
  resolvePluginSelection,
  SettingsStore,
  type PluginSelection,
} from "../settings_store.ts";
import { APPROVAL_MODES, normalizeApprovalMode } from "../permissions.ts";
import { envFlag } from "./tui_keys.ts";

/** `--help` / `-h` on every command: print the command's help, exit 0. */
export const HELP_OPTIONS = {
  help: { type: "boolean" as const, default: false },
  h: { type: "boolean" as const, default: false },
} satisfies ParseArgsOptionsConfig;

/**
 * Output sink so commands can be driven in-process by tests.
 *
 * `isTTY` is the stdout terminal signal used to turn the live transcript on:
 * it is injectable (tests/embedders can simulate a terminal) and optional —
 * a custom sink without it is treated as a pipe, so its bytes never change.
 */
export interface CliIO {
  log(line: string): void;
  error(line: string): void;
  /** True when stdout is an interactive terminal (enables live transcript). */
  readonly isTTY?: boolean;
}

/** `--help` or `-h` was passed (both `parseArgs` keys are checked). */
export function isHelpRequested(values: Record<string, any>): boolean {
  return values.help === true || values.h === true;
}

/**
 * An unknown option: `Unknown option '--x'` first (the documented diagnostic),
 * the command's usage line, the nearest known flag and the per-command help
 * pointer. `command` is undefined for a top-level option.
 */
export function reportUnknownOption(
  token: string,
  command: string | undefined,
  io: CliIO,
): void {
  io.error(`[error] Unknown option '${token}'`);
  io.error(
    `Usage: ${command !== undefined ? commandUsage(command) : "two-brothers [command] [flags]"}`,
  );
  const candidates =
    command !== undefined
      ? flagCandidatesForCommand(command)
      : [...allFlagNames(), "-h", "-v"];
  const suggestion = suggestFlag(token, candidates);
  if (suggestion !== null) io.error(`Did you mean '${suggestion}'?`);
  io.error(`Run '${command !== undefined ? `two-brothers ${command}` : "two-brothers"} --help'.`);
}

/** Parsed `parseArgs` result with positionals normalized (always an array). */
export interface ParsedCommandArgs {
  values: Record<string, any>;
  positionals: string[];
}

/**
 * `parseArgs` with the consistent CLI argument-error contract: an unknown
 * command option is exit 2 with a nearest-flag suggestion, every other
 * argument error is exit 2 with the command's usage and `--help` pointer.
 * Returns null after printing the diagnostics; the caller returns 2.
 */
export function parseCommandArgs(
  argv: string[],
  options: ParseArgsOptionsConfig,
  command: string,
  io: CliIO,
  allowPositionals = false,
): ParsedCommandArgs | null {
  try {
    const parsed = parseArgs({
      args: argv,
      options,
      ...(allowPositionals ? { allowPositionals: true } : {}),
    }) as { values: Record<string, any>; positionals?: string[] };
    return { values: parsed.values, positionals: parsed.positionals ?? [] };
  } catch (exc) {
    const message = exc instanceof Error ? exc.message : String(exc);
    const unknown = /Unknown option '([^']+)'/.exec(message);
    if (unknown !== null) {
      reportUnknownOption(unknown[1], command, io);
      return null;
    }
    io.error(`[error] ${message}`);
    io.error(`Usage: ${commandUsage(command)}`);
    io.error(`Run 'two-brothers ${command} --help'.`);
    return null;
  }
}

/**
 * Resolve the MCP config path from `--mcp-config` or
 * `TWO_BROTHERS_MCP_CONFIG`. Returns undefined when unset/blank.
 */
export function mcpConfigFromValues(
  values: Record<string, any>,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const flag = typeof values["mcp-config"] === "string" ? values["mcp-config"].trim() : "";
  if (flag !== "") return flag;
  const envFile = (env.TWO_BROTHERS_MCP_CONFIG ?? "").trim();
  return envFile !== "" ? envFile : undefined;
}

/** Flag-to-config key map used by argsToConfigArgs. */
export const FLAG_TO_CONFIG: Record<string, string> = {
  provider: "provider",
  "provider-kind": "kind",
  "senior-kind": "seniorKind",
  "junior-kind": "juniorKind",
  "base-url": "baseUrl",
  "api-key": "apiKey",
  "senior-base-url": "seniorBaseUrl",
  "senior-api-key": "seniorApiKey",
  "junior-base-url": "juniorBaseUrl",
  "junior-api-key": "juniorApiKey",
  "senior-model": "seniorModel",
  "junior-model": "juniorModel",
  "senior-system": "seniorSystem",
  "junior-system": "juniorSystem",
  "max-rounds": "maxRounds",
  "max-tokens": "maxTokens",
  "budget-max-tokens": "budgetMaxTokens",
  "budget-max-cost-nano-usd": "budgetMaxCostNanoUsd",
  "thinking-budget": "thinkingBudget",
  temperature: "temperature",
  timeout: "timeout",
  retries: "retries",
  mode: "mode",
  verbose: "verbose",
  json: "jsonOut",
  "session-file": "sessionFile",
  resume: "resume",
  compact: "compact",
  "compact-threshold": "compactThreshold",
  "compact-threshold-tokens": "compactThresholdTokens",
  "compact-keep-recent": "compactKeepRecent",
  "context-window": "contextWindow",
  "approval-mode": "approvalMode",
};

/** Non-interactive output modes: print/json stream final output; stream emits NDJSON events. */
export type OutputMode = "text" | "print" | "json" | "stream";

export function isOutputMode(value: unknown): value is "print" | "json" {
  return value === "print" || value === "json";
}

/**
 * Convert parsed CLI flag values into Config constructor args.
 * booleanConfigFlags must contain boolean flags whose parser default is false,
 * so absent flags do not override env-resolved config.
 */
export function argsToConfigArgs(
  values: Record<string, any>,
  booleanConfigFlags: ReadonlySet<string>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [flag, configKey] of Object.entries(FLAG_TO_CONFIG)) {
    // "print"/"json" are output modes for `run`, not cooperation modes —
    // leave cfg.mode at its default (or the env value) in that case
    if (flag === "mode" && isOutputMode(values[flag])) continue;
    // `--json` is also forwarded when set, so Config.jsonOut keeps reflecting
    // the flag OR its env spelling (TWO_BROTHERS_JSON) for output resolution.
    if (booleanConfigFlags.has(flag) && values[flag] !== true) continue;
    if (values[flag] !== undefined) result[configKey] = values[flag];
  }
  return result;
}

export const RUN_BUDGET_FLAG_SPECS = [
  {
    flag: "budget-max-tokens",
    env: "TWO_BROTHERS_BUDGET_MAX_TOKENS",
    label: "whole-run token budget",
  },
  {
    flag: "budget-max-cost-nano-usd",
    env: "TWO_BROTHERS_BUDGET_MAX_COST_NANO_USD",
    label: "whole-run nano-USD cost budget",
  },
] as const;

/**
 * Validate the CLI/env whole-run allowances before a command starts. An explicit
 * flag wins over its env counterpart even when the flag is zero; `resolveConfig`
 * repeats the strict check for programmatic callers and the server config path.
 */
export function runBudgetCliProblem(values: Record<string, any>): string | null {
  for (const spec of RUN_BUDGET_FLAG_SPECS) {
    const flagged = values[spec.flag] !== undefined;
    const raw = flagged ? values[spec.flag] : process.env[spec.env];
    if (raw === undefined || (!flagged && raw.trim() === "")) continue;
    const text = String(raw).trim();
    const parsed = text === "" ? Number.NaN : Number(text);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      const shown =
        text.length > 48 ? `${text.slice(0, 48)}…<clipped ${text.length} chars>` : text;
      return (
        `invalid ${spec.label}: ${shown} ` +
        `(use a non-negative safe integer; --${spec.flag} <n>)`
      );
    }
  }
  return null;
}

/** One usage-error block for a bad whole-run budget; returns exit code 2. */
export function reportRunBudgetCliProblem(command: string, problem: string, io: CliIO): number {
  io.error(`[error] ${problem}`);
  io.error(`Usage: ${commandUsage(command)}`);
  io.error(`Run 'two-brothers ${command} --help'.`);
  return 2;
}

export function pluginsDirForCli(
  values: Record<string, any>,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const flag = typeof values["plugins-dir"] === "string" ? values["plugins-dir"].trim() : "";
  const envDir = (env.TWO_BROTHERS_PLUGINS_DIR ?? "").trim();
  return path.resolve(flag || envDir || path.join(process.cwd(), "plugins"));
}

/**
 * Sessions directory for the persisted settings read: `--sessions-dir` >
 * `<cwd>/.two_brothers/sessions`. `run`/`chat`/`tui` resolve the strict opt-in plugin
 * selection from `<dir>/settings.json` (shared resolver, same as `serve`);
 * the flag does NOT redirect `--session-file` — it only picks the settings
 * store to read. Never creates the directory (a missing store reads as an
 * empty selection) and never takes the store's single-writer lock.
 */
export function sessionsDirForCli(values: Record<string, any>): string {
  const flag = typeof values["sessions-dir"] === "string" ? values["sessions-dir"].trim() : "";
  return path.resolve(flag || defaultSessionsDir(process.cwd()));
}

/**
 * The effective plugin selection for a run/chat/tui process: the persisted
 * `<sessionsDir>/settings.json` list plus the `TWO_BROTHERS_PLUGINS_*` env
 * overlay, through the same resolver `serve` uses. A missing/corrupt store
 * resolves to an empty selection — strict opt-in means no plugin code runs.
 */
export function pluginSelectionForCli(values: Record<string, any>): PluginSelection {
  return resolvePluginSelection(
    new SettingsStore(path.join(sessionsDirForCli(values), "settings.json")),
  );
}

export function printHelp(io: CliIO, style: CliStyle = plainCliStyle): void {
  io.log(renderMainHelp(style));
}

/**
 * An unknown command (or an unknown target of `help <command>`): the error,
 * a did-you-mean suggestion within edit distance 2 and the help pointer go to
 * stderr; stdout keeps the short usage block the legacy contract expects.
 * Returns exit code 2.
 */
export function reportUnknownCommand(
  target: string,
  io: CliIO,
  style: CliStyle = plainCliStyle,
): number {
  const suggestion = suggestCommand(target);
  io.error(`Unknown command: ${target}`);
  if (suggestion !== null) io.error(`Did you mean '${suggestion}'?`);
  io.error("Run 'two-brothers help' for the command list.");
  io.log(renderBriefUsage(style));
  return 2;
}

/** `--limit` parse result: absent is fine, a bad value is a usage error. */
export type LimitParse = { ok: true; limit?: number } | { ok: false };

export function parseLimit(raw: unknown, io: CliIO): LimitParse {
  if (raw === undefined) return { ok: true };
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) {
    io.error(`[error] invalid --limit: ${String(raw)} (use a non-negative integer)`);
    return { ok: false };
  }
  return { ok: true, limit: Number.parseInt(text, 10) };
}

export const OPTIONS = {
  provider: { type: "string" as const },
  "provider-kind": { type: "string" as const },
  "senior-kind": { type: "string" as const },
  "junior-kind": { type: "string" as const },
  "base-url": { type: "string" as const },
  "api-key": { type: "string" as const },
  "senior-base-url": { type: "string" as const },
  "senior-api-key": { type: "string" as const },
  "junior-base-url": { type: "string" as const },
  "junior-api-key": { type: "string" as const },
  "senior-model": { type: "string" as const },
  "junior-model": { type: "string" as const },
  "senior-system": { type: "string" as const },
  "junior-system": { type: "string" as const },
  "max-rounds": { type: "string" as const },
  "max-tokens": { type: "string" as const },
  "budget-max-tokens": { type: "string" as const },
  "budget-max-cost-nano-usd": { type: "string" as const },
  temperature: { type: "string" as const },
  timeout: { type: "string" as const },
  retries: { type: "string" as const },
  mode: { type: "string" as const },
  "accept-command": { type: "string" as const },
  "accept-timeout-ms": { type: "string" as const },
  "accept-required": { type: "boolean" as const, default: false },
  verbose: { type: "boolean" as const, default: false },
  json: { type: "boolean" as const, default: false },
  "json-events": { type: "boolean" as const, default: false },
  stream: { type: "boolean" as const, default: false },
  "stream-tokens": { type: "boolean" as const, default: false },
  "session-file": { type: "string" as const },
  resume: { type: "boolean" as const, default: false },
  compact: { type: "boolean" as const, default: false },
  "compact-threshold": { type: "string" as const },
  "compact-threshold-tokens": { type: "string" as const },
  "compact-keep-recent": { type: "string" as const },
  "context-window": { type: "string" as const },
  "mcp-config": { type: "string" as const },
  "plugins-dir": { type: "string" as const },
  "skills-dir": { type: "string" as const, multiple: true },
  "commands-dir": { type: "string" as const, multiple: true },
  /**
   * The sessions directory whose `settings.json` supplies the persisted
   * plugin selection for `run`/`chat`/`tui` (strict opt-in; default
   * `<cwd>/.two_brothers/sessions`). The store commands (`serve`, `sessions`, `spill`,
   * `doctor`, `config`, `onboard`) declare their own `--sessions-dir` with
   * the store-owning meaning. Read-only here: run/chat never take the store's
   * single-writer lock.
   */
  "sessions-dir": { type: "string" as const },
} satisfies ParseArgsOptionsConfig;

// HELP_OPTIONS lives in ./cli/args.ts (BE-R5 per-command module extraction).

/**
 * `--dry-run` is parsed by `run` and `chat` only (not part of the shared
 * `OPTIONS` table, so `serve`/`tui` reject it instead of silently ignoring
 * it). `--task-file` is a `run`-only input.
 */
export const DRY_RUN_OPTIONS = {
  "dry-run": { type: "boolean" as const, default: false },
} satisfies ParseArgsOptionsConfig;

export const TASK_FILE_OPTIONS = {
  "task-file": { type: "string" as const },
} satisfies ParseArgsOptionsConfig;

/**
 * `--approval-mode` is parsed by `run`, `chat`, `serve` and `tui`. `run`/`chat`
 * bind no workspace so the flag is inert there (the help says so honestly);
 * `serve` pins it for every web run and `tui` pins it for the TUI process
 * (both never persisted — the saved `approval_policy` setting otherwise
 * applies, and the TUI's `/permission` selector writes that setting).
 * `resolveConfig` validates the value (exit 2 on an unknown mode).
 */
export const APPROVAL_MODE_OPTIONS = {
  "approval-mode": { type: "string" as const },
} satisfies ParseArgsOptionsConfig;

/**
 * `--thinking-budget` is parsed by `run`, `chat`, `tui` and `serve` only — the
 * surfaces that build role providers and validate the option. It stays out of
 * the shared `OPTIONS` table so other commands reject it instead of silently
 * ignoring an Anthropic extended-thinking setting.
 */
export const THINKING_BUDGET_OPTIONS = {
  "thinking-budget": { type: "string" as const },
} satisfies ParseArgsOptionsConfig;

/**
 * `tui`-only flags. Like `--dry-run` they stay out of the shared `OPTIONS`
 * table, so `run`/`chat`/`serve` reject them instead of silently ignoring
 * them. `--workspace <dir>` binds every TUI turn to one confined workspace
 * (workspace tools, operator approvals and `@path` attachments). The TUI's
 * `--sessions-dir` lives in the shared `OPTIONS` table (run/chat/tui all
 * read the persisted plugin selection from `<dir>/settings.json`; the TUI
 * additionally holds the store's single-writer lock there, so a live `serve`
 * on the default `sessions/` directory never blocks a TUI pointed at its
 * own).
 */
export const TUI_OPTIONS = {
  workspace: { type: "string" as const },
  "keys-file": { type: "string" as const },
  "keys-watch": { type: "boolean" as const, default: false },
  mouse: { type: "boolean" as const, default: false },
} satisfies ParseArgsOptionsConfig;


export const BOOLEAN_CONFIG_FLAGS = new Set(
  Object.entries(OPTIONS)
    .filter(([, spec]) => (spec as { type?: string }).type === "boolean")
    .map(([flag]) => flag),
);
export const RUN_INPUT_OPTIONS = {
  ...DRY_RUN_OPTIONS,
  ...TASK_FILE_OPTIONS,
} satisfies ParseArgsOptionsConfig;


/**
 * Skill roots for a run: every `--skills-dir` (repeatable), then
 * `TWO_BROTHERS_SKILLS_DIR` (roots separated by the OS path-list separator),
 * then `<cwd>/skills`, `<sessions-dir>/skills`, and `~/.two-brothers/skills`.
 */
export function skillsRootsForCli(
  values: Record<string, any>,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const roots: string[] = [];
  const flags = Array.isArray(values["skills-dir"]) ? (values["skills-dir"] as unknown[]) : [];
  for (const raw of flags) {
    const dir = String(raw ?? "").trim();
    if (dir) roots.push(dir);
  }
  const envDirs = (env.TWO_BROTHERS_SKILLS_DIR ?? "").trim();
  if (envDirs) {
    for (const part of envDirs.split(path.delimiter)) {
      const dir = part.trim();
      if (dir) roots.push(dir);
    }
  }
  roots.push(
    path.join(process.cwd(), "skills"),
    path.join(sessionsDirForCli(values), "skills"),
    path.join(os.homedir(), ".two-brothers", "skills"),
  );
  return roots;
}

/**
 * Command roots for a REPL session: every `--commands-dir` (repeatable), then
 * `TWO_BROTHERS_COMMANDS_DIR`, then `<cwd>/commands` and `~/.two-brothers/commands`.
 */
export function commandsRootsForCli(
  values: Record<string, any>,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const roots: string[] = [];
  const flags = Array.isArray(values["commands-dir"])
    ? (values["commands-dir"] as unknown[])
    : [];
  for (const raw of flags) {
    const dir = String(raw ?? "").trim();
    if (dir) roots.push(dir);
  }
  const envDirs = (env.TWO_BROTHERS_COMMANDS_DIR ?? "").trim();
  if (envDirs) {
    for (const part of envDirs.split(path.delimiter)) {
      const dir = part.trim();
      if (dir) roots.push(dir);
    }
  }
  roots.push(
    path.join(process.cwd(), "commands"),
    path.join(os.homedir(), ".two-brothers", "commands"),
  );
  return roots;
}

export function thinkingBudgetProblem(values: Record<string, any>): string | null {
  const raw =
    typeof values["thinking-budget"] === "string" && values["thinking-budget"].trim()
      ? values["thinking-budget"].trim()
      : (process.env.TWO_BROTHERS_THINKING_BUDGET ?? "").trim();
  if (!raw) return null;
  const parsed = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : Number.NaN;
  if (!Number.isFinite(parsed) || parsed < ANTHROPIC_MIN_THINKING_BUDGET) {
    return (
      `invalid thinking budget: ${raw} (use an integer of at least ` +
      `${ANTHROPIC_MIN_THINKING_BUDGET} tokens; --thinking-budget <n>)`
    );
  }
  return null;
}

/** One usage-error block for a bad `--thinking-budget`; returns exit code 2. */
export function reportThinkingBudgetProblem(command: string, problem: string, io: CliIO): number {
  io.error(`[error] ${problem}`);
  io.error(`Usage: ${commandUsage(command)}`);
  io.error(`Run 'two-brothers ${command} --help'.`);
  return 2;
}

/** Validated CLI/env acceptance patch (flag wins; env is never persisted). */
export function acceptancePatchForCli(values: Record<string, any>): AcceptanceConfigPatch {
  const raw: Record<string, unknown> = {};
  const commandFlag = values["accept-command"];
  const hasCommandFlag = typeof commandFlag === "string";
  const commandEnv = process.env.TWO_BROTHERS_ACCEPT_COMMAND;
  const rawCommand = hasCommandFlag ? commandFlag : (commandEnv ?? "").trim();
  if (hasCommandFlag || commandEnv !== undefined) {
    if (rawCommand === "") {
      throw new TypeError(
        "--accept-command / TWO_BROTHERS_ACCEPT_COMMAND must be a non-empty JSON argv array",
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawCommand) as unknown;
    } catch {
      throw new TypeError("--accept-command / TWO_BROTHERS_ACCEPT_COMMAND must be a JSON argv array");
    }
    // Unlike request/settings patches, the CLI cannot use null to clear an
    // inherited command: its contract is an explicit non-empty argv array.
    raw.command = normalizeAcceptanceCommand(parsed);
  }
  const timeoutFlag = values["accept-timeout-ms"];
  const hasTimeoutFlag = typeof timeoutFlag === "string";
  const timeoutEnv = process.env.TWO_BROTHERS_ACCEPT_TIMEOUT_MS;
  const rawTimeout = hasTimeoutFlag ? timeoutFlag.trim() : (timeoutEnv ?? "").trim();
  if (hasTimeoutFlag || timeoutEnv !== undefined) {
    if (!/^[1-9]\d*$/.test(rawTimeout)) {
      throw new TypeError("--accept-timeout-ms / TWO_BROTHERS_ACCEPT_TIMEOUT_MS must be a positive integer");
    }
    raw.timeout_ms = Number(rawTimeout);
  }
  if (values["accept-required"] === true) {
    raw.required = true;
  } else {
    const requiredEnv = process.env.TWO_BROTHERS_ACCEPT_REQUIRED;
    if (requiredEnv !== undefined) {
      const normalized = requiredEnv.trim().toLowerCase();
      if (!["true", "1", "yes", "on", "false", "0", "no", "off"].includes(normalized)) {
        throw new TypeError(
          "--accept-required / TWO_BROTHERS_ACCEPT_REQUIRED must be a boolean " +
            "(true/1/yes/on or false/0/no/off)",
        );
      }
      // This switch only enables the requirement; false leaves saved settings
      // unchanged, matching the existing flag/env contract.
      if (envFlag(process.env, "TWO_BROTHERS_ACCEPT_REQUIRED")) raw.required = true;
    }
  }
  return normalizeAcceptanceConfigPatch(raw);
}

/** CLI runs/chat/TUI overlay their flag/env patch on the saved settings. */
export function acceptanceConfigForCli(
  values: Record<string, any>,
  sessionsDir: string,
): AcceptanceConfig {
  const saved = new SettingsStore(path.join(sessionsDir, "settings.json")).readAcceptance();
  return mergeAcceptanceConfig(saved, acceptancePatchForCli(values));
}

export function reportAcceptanceConfigProblem(command: string, problem: unknown, io: CliIO): number {
  io.error(`[error] invalid acceptance configuration: ${problem instanceof Error ? problem.message : String(problem)}`);
  io.error(`Usage: ${commandUsage(command)}`);
  io.error(`Run 'two-brothers ${command} --help'.`);
  return 2;
}

export function approvalModeProblem(values: Record<string, any>): string | null {
  const raw =
    typeof values["approval-mode"] === "string" && values["approval-mode"].trim()
      ? values["approval-mode"]
      : (process.env.TWO_BROTHERS_APPROVAL_MODE ?? "").trim();
  if (!raw) return null;
  if (normalizeApprovalMode(raw) !== null) return null;
  return `invalid approval mode: ${String(raw)} (use ${APPROVAL_MODES.join("|")})`;
}

/** One usage-error block for a bad `--approval-mode`; returns exit code 2. */
export function reportApprovalModeProblem(
  command: string,
  problem: string,
  io: CliIO,
): number {
  io.error(`[error] ${problem}`);
  io.error(`Usage: ${commandUsage(command)}`);
  io.error(`Run 'two-brothers ${command} --help'.`);
  return 2;
}

export function paintWarningPrefix(style: CliStyle, line: string): string {
  const match = /^\[warn\](\s[\s\S]*)$/.exec(line);
  if (match === null) return line;
  return `[${style.paint("warning", "warn")}]${match[1]}`;
}


export function streamTokensForCli(
  values: Record<string, any>,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return values["stream-tokens"] === true || envFlag(env, "TWO_BROTHERS_STREAM_TOKENS");
}

export function resolveOutputMode(values: Record<string, unknown>, jsonOut = false): OutputMode {
  if (values.stream === true) return "stream";
  if (values["json-events"] === true) return "json";
  // An explicit output mode wins, so the documented `--mode print --json`
  // (decision object only) keeps working. A BARE `--json` is shorthand for
  // `--mode json`: the full machine-readable object, never a print-mode
  // modifier that leaves the human transcript on stdout.
  if (isOutputMode(values.mode)) return values.mode;
  if (values.json === true) return "json";
  // `TWO_BROTHERS_JSON=1|true` is the env spelling of a bare `--json`; an
  // explicit output flag/mode above always wins over it (`--mode print` stays
  // print, `--json` flag with env `0` stays JSON).
  if (jsonOut) return "json";
  return "text";
}

/**
 * `--live` / `--no-live` win, `true` for `--live`, and `undefined` for the
 * default "on for a TTY only, never for a pipe or a machine output mode".
 */
export function liveFlag(values: Record<string, any>): boolean | undefined {
  if (values["no-live"] === true) return false;
  if (values.live === true) return true;
  return undefined;
}


/**
 * Live-transcript flags, parsed by `run` and `chat` only.
 * `--no-live` wins when both are given.
 */
export const LIVE_OPTIONS = {
  live: { type: "boolean" as const, default: false },
  "no-live": { type: "boolean" as const, default: false },
} satisfies ParseArgsOptionsConfig;
