/**
 * Single source of truth for the Two Brothers CLI's help surface.
 *
 * `cli.ts` consumes this module for:
 *
 * - the concise, grouped top-level help (`two-brothers help`, `--help`, bare
 *   invocation on a non-TTY stdin),
 * - per-command help (`two-brothers help <command>` and
 *   `two-brothers <command> --help` / `-h`),
 * - `two-brothers help --all`, the full command/flag/environment reference,
 * - the usage lines printed on argument errors,
 * - did-you-mean suggestions for unknown commands (edit distance ≤ 2) and
 *   unknown options (nearest known flag for that command).
 *
 * Rendering is pure: the only process state consulted is the wrapping width,
 * which defaults to `terminalWidth()` (96 columns unless stdout is a real TTY).
 * The optional `CliStyle` paints semantic tokens (`cli.ts` passes the resolved
 * terminal style); every renderer defaults to `plainCliStyle`, so tests,
 * pipes and machine consumers see exactly the same bytes as before. Keep every
 * command and flag in this file — `cli.ts` must not hard-code help text of
 * its own.
 */
import {
  FALLBACK_TERMINAL_WIDTH,
  plainCliStyle,
  terminalWidth,
  type CliStyle,
} from "./clistyle.ts";

const DESCRIPTION_INDENT = 2;

/** One CLI flag: the long name, an optional value placeholder and a one-line
 * help text. `aliases` are short names rendered as `-h, --help`. */
export interface FlagHelp {
  /** Long flag name without the leading dashes (the `parseArgs` key). */
  name: string;
  /** Value placeholder shown after the flag, e.g. `"<url>"`; omitted for booleans. */
  value?: string;
  /** One-line description (rendered wrapped when long). */
  description: string;
  /** Short aliases without the leading dash, e.g. `["h"]`. */
  aliases?: string[];
}

/** One command's help entry. */
export interface CommandHelp {
  /** Command name as typed on the command line. */
  name: string;
  /** One-line summary used in the grouped top-level help. */
  summary: string;
  /** Command form shown in the top-level Commands list, e.g.
   * `two-brothers run "<task>" [flags]` (the `two-brothers` prefix included). */
  commandLine: string;
  /**
   * The line(s) after `Usage: `. The first is the primary form used by
   * argument-error messages; extra lines document alternate forms
   * (`sessions show <name>`, manual `onboard`, ...).
   */
  usage: string[];
  /** Longer description rendered under the usage block. */
  description: string;
  /** Flags shown in this command's help, in display order (`help` is appended
   * automatically when absent). */
  flags: readonly string[];
  /** Every flag `parseArgs` accepts for this command (defaults to `flags`);
   * used for unknown-option suggestions and shell completions. */
  acceptedFlags?: readonly string[];
  /** Command-specific description overrides for a shared flag. */
  flagNotes?: Record<string, string>;
  /** Example invocations (without the leading `two-brothers`). */
  examples: string[];
  /** Extra lines rendered between the description and the flags (REPL
   * commands, notes about accepted values, ...). */
  details?: string[];
}

// --------------------------------------------------------------------------- //
// flags
// --------------------------------------------------------------------------- //

/**
 * Every flag the CLI parses, keyed by its long name. Keep this table in sync
 * with `OPTIONS` in `cli.ts` (the cliergonomics test asserts the parity).
 */
export const FLAGS: Record<string, FlagHelp> = {
  provider: {
    name: "provider",
    value: "<openai|mock>",
    description: "provider family (default openai; mock is fully offline)",
  },
  "provider-kind": {
    name: "provider-kind",
    value: "<openai-compatible|anthropic|google>",
    description: "wire family for openai roles (default openai-compatible)",
  },
  kind: {
    name: "kind",
    value: "<openai-compatible|google>",
    description: "wire family for model discovery (default openai-compatible; anthropic has no listing)",
  },
  "senior-kind": {
    name: "senior-kind",
    value: "<kind>",
    description: "per-role wire family override for the senior",
  },
  "junior-kind": {
    name: "junior-kind",
    value: "<kind>",
    description: "per-role wire family override for the junior",
  },
  "base-url": {
    name: "base-url",
    value: "<url>",
    description: "OpenAI-compatible base URL shared by both roles",
  },
  "api-key": {
    name: "api-key",
    value: "<key>",
    description: "API key (may be empty for a local server)",
  },
  "senior-base-url": {
    name: "senior-base-url",
    value: "<url>",
    description: "per-role endpoint override: senior base URL (empty falls back to --base-url)",
  },
  "senior-api-key": {
    name: "senior-api-key",
    value: "<key>",
    description: "per-role endpoint override: senior API key",
  },
  "junior-base-url": {
    name: "junior-base-url",
    value: "<url>",
    description: "per-role endpoint override: junior base URL (empty falls back to --base-url)",
  },
  "junior-api-key": {
    name: "junior-api-key",
    value: "<key>",
    description: "per-role endpoint override: junior API key",
  },
  "senior-model": {
    name: "senior-model",
    value: "<m>",
    description: "senior model id",
  },
  "junior-model": {
    name: "junior-model",
    value: "<m>",
    description: "junior model id",
  },
  "senior-system": {
    name: "senior-system",
    value: "<text>",
    description: "override the senior system prompt",
  },
  "junior-system": {
    name: "junior-system",
    value: "<text>",
    description: "override the junior system prompt",
  },
  "max-rounds": {
    name: "max-rounds",
    value: "<n>",
    description: "maximum revise rounds (default 3)",
  },
  "max-tokens": {
    name: "max-tokens",
    value: "<n>",
    description: "output-token cap for both roles (env TWO_BROTHERS_MAX_TOKENS)",
  },
  "budget-max-tokens": {
    name: "budget-max-tokens",
    value: "<n>",
    description:
      "whole-run token allowance shared by both roles and every helper subagent; " +
      "non-negative safe integer, 0 is active (run/chat/tui/serve/config; env " +
      "TWO_BROTHERS_BUDGET_MAX_TOKENS)",
  },
  "budget-max-cost-nano-usd": {
    name: "budget-max-cost-nano-usd",
    value: "<n>",
    description:
      "whole-run cost allowance in nano-USD (1 USD = 1 000 000 000), shared by both " +
      "roles and every helper subagent; non-negative safe integer, 0 is active for " +
      "local weights (run/chat/tui/serve/config; env TWO_BROTHERS_BUDGET_MAX_COST_NANO_USD)",
  },
  "thinking-budget": {
    name: "thinking-budget",
    value: "<n>",
    description:
      "Anthropic extended-thinking budget in tokens (min 1024; other providers ignore it; " +
      "env TWO_BROTHERS_THINKING_BUDGET)",
  },
  temperature: {
    name: "temperature",
    value: "<f>",
    description: "sampling temperature (default 0.4)",
  },
  timeout: {
    name: "timeout",
    value: "<s>",
    description:
      "per-attempt provider timeout in seconds (default 120); raise it for slow local models",
  },
  retries: {
    name: "retries",
    value: "<n>",
    description: "retries after a failed model call (default 6; env TWO_BROTHERS_RETRIES)",
  },
  mode: {
    name: "mode",
    value: "<consult|work|auto>",
    description: "cooperation mode (default consult)",
  },
  "accept-command": {
    name: "accept-command",
    value: "<json-argv>",
    description:
      "literal executable acceptance verifier as a JSON argv array (env TWO_BROTHERS_ACCEPT_COMMAND; no shell)",
  },
  "accept-timeout-ms": {
    name: "accept-timeout-ms",
    value: "<ms>",
    description:
      "acceptance verifier timeout in milliseconds (default 30000; max 300000; env TWO_BROTHERS_ACCEPT_TIMEOUT_MS)",
  },
  "accept-required": {
    name: "accept-required",
    description:
      "fail closed when no acceptance verifier is configured (env TWO_BROTHERS_ACCEPT_REQUIRED)",
  },
  "approval-mode": {
    name: "approval-mode",
    value: "<mode>",
    description:
      "workspace approval mode: ask|readonly|edits|allow-all (default ask; env TWO_BROTHERS_APPROVAL_MODE)",
  },
  verbose: {
    name: "verbose",
    description: "extra diagnostics: payloads, prompt audits, plugin load notes",
  },
  json: {
    name: "json",
    description: "run output mode: one machine-readable JSON object on stdout",
  },
  "json-events": {
    name: "json-events",
    description: "alias for --mode json (run only)",
  },
  stream: {
    name: "stream",
    description: "run output mode: NDJSON run events on stdout as they happen",
  },
  "stream-tokens": {
    name: "stream-tokens",
    description:
      "with --stream: one token NDJSON record per provider text delta (env TWO_BROTHERS_STREAM_TOKENS)",
  },
  live: {
    name: "live",
    description:
      "stream the human transcript live on a terminal (the default for a TTY; never changes piped or machine output)",
  },
  "no-live": {
    name: "no-live",
    description:
      "disable live streaming; print the finished transcript once (the piped behavior); wins over --live",
  },
  "dry-run": {
    name: "dry-run",
    description:
      "resolve the run (config, tools, session) and print the plan; no model calls, no session written",
  },
  pick: {
    name: "pick",
    description:
      "workspaces add: open the native OS folder dialog and register the chosen directory (no path argument)",
  },
  force: {
    name: "force",
    description:
      "bypass the sessions-store single-writer lock (migrate, backup, restore; spill gc; unsafe while serve/TUI is running); " +
      "for `support`, overwrite an existing --out target; for `runs show`, overwrite an existing --out report file",
  },
  compress: {
    name: "compress",
    description:
      "sessions backup: gzip each stored file and write a v2 manifest (restore verifies and decompresses)",
  },
  "task-file": {
    name: "task-file",
    value: "<path>",
    description:
      "read the task from a file (run only); a task of `-` on the command line reads stdin (max 1 MiB)",
  },
  "session-file": {
    name: "session-file",
    value: "<path>",
    description: "JSONL file that persists every protocol envelope",
  },
  resume: {
    name: "resume",
    description: "resume --session-file instead of starting a new session",
  },
  compact: {
    name: "compact",
    description: "compact the context once before the run starts",
  },
  "compact-threshold": {
    name: "compact-threshold",
    value: "<chars>",
    description: "auto-compact when the rendered context passes this size (0 = off)",
  },
  "compact-threshold-tokens": {
    name: "compact-threshold-tokens",
    value: "<n>",
    description:
      "auto-compact at this token estimate (env TWO_BROTHERS_COMPACT_THRESHOLD_TOKENS)",
  },
  "compact-keep-recent": {
    name: "compact-keep-recent",
    value: "<chars>",
    description: "chars of recent envelopes kept verbatim when compacting (default 40000)",
  },
  "context-window": {
    name: "context-window",
    value: "<n>",
    description: "provider context window in tokens; enables token-mode auto-compaction",
  },
  "mcp-config": {
    name: "mcp-config",
    value: "<file>",
    description: 'JSON file with MCP server definitions ({"mcpServers": {...}})',
  },
  "plugins-dir": {
    name: "plugins-dir",
    value: "<dir>",
    description: "plugin directory for run/chat/serve (default <cwd>/plugins; env TWO_BROTHERS_PLUGINS_DIR)",
  },
  "skills-dir": {
    name: "skills-dir",
    value: "<path>",
    description: "extra skills root, repeatable (env TWO_BROTHERS_SKILLS_DIR)",
  },
  "commands-dir": {
    name: "commands-dir",
    value: "<path>",
    description: "extra slash-command root, repeatable (env TWO_BROTHERS_COMMANDS_DIR)",
  },
  workspace: {
    name: "workspace",
    value: "<dir>",
    description:
      "bind a tui run to one confined workspace: workspace tools for the junior, " +
      "the verification slice for the senior, and an approval panel for writes/shell " +
      "(tui only)",
  },
  "keys-file": {
    name: "keys-file",
    value: "<path>",
    description:
      "JSON file with TUI key overrides (palette, help, draft stash, tool expand, " +
      "copy, panel; v1 globals or v2 globals+transcript; default " +
      "~/.two-brothers/tui-keys.json; env TWO_BROTHERS_TUI_KEYS_FILE; missing file = " +
      "defaults; invalid file prints one diagnostic and keeps the defaults; tui only)",
  },
  "keys-watch": {
    name: "keys-watch",
    description:
      "poll the TUI keys file and apply valid chord edits automatically " +
      "(env TWO_BROTHERS_TUI_KEYS_WATCH; tui only; never persisted)",
  },
  mouse: {
    name: "mouse",
    description:
      "enable SGR mouse tracking and wheel scrolling of the transcript " +
      "(env TWO_BROTHERS_TUI_MOUSE; tui only; opt-in, default off; never persisted)",
  },
  host: {
    name: "host",
    value: "<addr>",
    description: "bind address for serve (default 127.0.0.1)",
  },
  port: {
    name: "port",
    value: "<n>",
    description: "port for serve (default 8600)",
  },
  workers: {
    name: "workers",
    value: "<n>",
    description: "background run workers for serve (env TWO_BROTHERS_WORKERS)",
  },
  "sessions-dir": {
    name: "sessions-dir",
    value: "<dir>",
    description: "sessions directory (default <cwd>/.two_brothers/sessions)",
  },
  "older-than": {
    name: "older-than",
    value: "<n>m|h|d",
    description:
      "spill gc: required age threshold as a positive integer with m (minutes), " +
      "h (hours) or d (days)",
  },
  "older-than-days": {
    name: "older-than-days",
    value: "<n>",
    description:
      "sessions gc / sessions trash purge: required age threshold in whole days (positive integer; trash purge removes entries older than n days)",
  },
  "spill-retention-days": {
    name: "spill-retention-days",
    value: "<n>",
    description:
      "serve: prune spill files older than n days once after a successful bind " +
      "(default off; files are never deleted automatically without it)",
  },
  "log-file": {
    name: "log-file",
    value: "<path>",
    description:
      "serve: append one bounded JSON object per line (structured serve log) " +
      "to <path>; default off, no behavior change without it. Rotates to <path>.1 " +
      "at startup when at or above 10 MiB (fail-soft on rotation failure)",
  },
  limit: {
    name: "limit",
    value: "<n>",
    description: "limit the number of rows or events printed",
  },
  session: {
    name: "session",
    value: "<name>",
    description: "filter runs by session name",
  },
  status: {
    name: "status",
    value: "<status>",
    description: "filter runs by status",
  },
  format: {
    name: "format",
    value: "<markdown|json|html>",
    description: "sessions export format (default markdown)",
  },
  output: {
    name: "output",
    value: "<path>",
    description: "write the sessions export to a file instead of stdout ('-' = stdout)",
  },
  out: {
    name: "out",
    value: "<path>",
    description:
      "output path: destination directory for `sessions backup`, file path for `support`, report file for `runs show`",
  },
  from: {
    name: "from",
    value: "<dir>",
    description: "sessions restore: backup directory containing backup-manifest.json",
  },
  at: {
    name: "at",
    value: "<seq>",
    description: "fork the source session up to this envelope seq (default: the whole session)",
  },
  name: {
    name: "name",
    value: "<name>",
    description: "explicit new session name for a fork (default <source>-fork-<k>)",
  },
  turns: {
    name: "turns",
    value: "<n>",
    description: "number of operator turns to rewind (1-100)",
  },
  run: {
    name: "run",
    value: "<id>",
    description:
      "undo: run id whose captured file mutations are previewed/applied (default: the newest " +
      "record of that session)",
  },
  apply: {
    name: "apply",
    description: "undo: apply the reversible files (without it the command only previews)",
  },
  discard: {
    name: "discard",
    description: "undo: drop the run's undo record and collect now-unreferenced blobs",
  },
  preset: {
    name: "preset",
    value: "<id>",
    description:
      "seeded provider preset id (openai, deepseek, anthropic, gemini, openrouter, lmstudio, custom)",
  },
  "api-key-env": {
    name: "api-key-env",
    value: "<VAR>",
    description: "read the API key from an environment variable instead of --api-key",
  },
  "non-interactive": {
    name: "non-interactive",
    description: "don't prompt; take every value from flags and the preset",
  },
  all: {
    name: "all",
    description: "plugins check only: import every discovered code plugin (executes plugin code)",
  },
  help: {
    name: "help",
    description: "show this help and exit",
    aliases: ["h"],
  },
};

/**
 * The flags every `run` / `chat` / `tui` invocation parses (the shared
 * `OPTIONS` table in `cli.ts`), in display order. `serve` accepts these too
 * plus its own server flags.
 */
export const SHARED_FLAGS: readonly string[] = [
  "provider",
  "provider-kind",
  "senior-kind",
  "junior-kind",
  "base-url",
  "api-key",
  "senior-base-url",
  "senior-api-key",
  "junior-base-url",
  "junior-api-key",
  "senior-model",
  "junior-model",
  "senior-system",
  "junior-system",
  "max-rounds",
  "max-tokens",
  "budget-max-tokens",
  "budget-max-cost-nano-usd",
  "temperature",
  "timeout",
  "retries",
  "mode",
  "accept-command",
  "accept-timeout-ms",
  "accept-required",
  "verbose",
  "json",
  "json-events",
  "stream",
  "stream-tokens",
  "session-file",
  "resume",
  "compact",
  "compact-threshold",
  "compact-threshold-tokens",
  "compact-keep-recent",
  "context-window",
  "mcp-config",
  "plugins-dir",
  "skills-dir",
  "commands-dir",
  "sessions-dir",
];

/** Output-related shared flags (`run` only, listed separately in `run --help`). */
const RUN_OUTPUT_FLAGS = ["json", "json-events", "stream", "stream-tokens", "verbose"];

// --------------------------------------------------------------------------- //
// commands
// --------------------------------------------------------------------------- //

const COMMAND_TABLE: Record<string, CommandHelp> = {};

function defineCommand(spec: CommandHelp): void {
  COMMAND_TABLE[spec.name] = spec;
}

defineCommand({
  name: "run",
  summary: "one cooperation cycle: task -> decision",
  commandLine: 'two-brothers run "<task>" [flags]',
  usage: [
    'run "<task>" [flags]',
    "run - [flags]",
    "run --task-file <path> [flags]",
  ],
  description:
    "Run one task through the two-brother loop: the senior either consults the " +
    "junior for a proposal or delegates work and receives a deliverable, reviews " +
    "it and makes the final decision. Prints the human transcript as separated, " +
    "Markdown-rendered envelope blocks with a compact token-usage footer; when " +
    "both roles resolve to the same priced model the footer also carries the " +
    "estimated cost. On an interactive terminal each block streams as it is " +
    "produced, with dim activity lines between blocks (--no-live prints the " +
    "finished transcript once instead; piped output always does). " +
    "The task comes from the positional argument; a task of `-` reads it from " +
    "stdin (bounded to 1 MiB) and --task-file reads it from a file. --dry-run " +
    "resolves the whole run and prints the plan without calling a model or " +
    "writing a session.",
  flags: [
    "provider",
    "provider-kind",
    "senior-kind",
    "junior-kind",
    "base-url",
    "api-key",
    "senior-base-url",
    "senior-api-key",
    "junior-base-url",
    "junior-api-key",
    "senior-model",
    "junior-model",
    "senior-system",
    "junior-system",
    "max-rounds",
    "max-tokens",
    "budget-max-tokens",
    "budget-max-cost-nano-usd",
    "thinking-budget",
    "temperature",
    "timeout",
    "retries",
    "mode",
    "accept-command",
    "accept-timeout-ms",
    "accept-required",
    ...RUN_OUTPUT_FLAGS,
    "live",
    "no-live",
    "dry-run",
    "task-file",
    "session-file",
    "resume",
    "compact",
    "compact-threshold",
    "compact-threshold-tokens",
    "compact-keep-recent",
    "context-window",
    "mcp-config",
    "plugins-dir",
    "skills-dir",
    "sessions-dir",
    "approval-mode",
    "help",
  ],
  acceptedFlags: [
    ...SHARED_FLAGS,
    "live",
    "no-live",
    "dry-run",
    "task-file",
    "thinking-budget",
    "approval-mode",
  ],
  flagNotes: {
    mode: "cooperation mode consult|work|auto; run also accepts the output modes print|json",
    "dry-run":
      "print the resolved plan (roles with sources, tools, session, compaction) " +
      "and exit 0; invalid with --stream (usage error)",
    "sessions-dir":
      "sessions directory whose settings.json supplies the persisted plugin " +
      "selection (strict opt-in: only selected plugins load; default <cwd>/.two_brothers/sessions); " +
      "does not redirect --session-file",
    "approval-mode":
      "workspace approval mode ask|readonly|edits|allow-all; no workspace is bound " +
      "on this surface, so the mode changes nothing here; `serve` pins it for its " +
      "web runs (never persisted)",
  },
  examples: [
    'two-brothers run "Plan a migration from Redis to Valkey" --provider mock',
    'two-brothers run "Pick a testing scheme" --provider mock --mode json',
    'two-brothers run "List the files" --provider mock --mode work --stream',
    'two-brothers run - --provider mock --dry-run < task.txt',
    "two-brothers run --task-file task.txt --provider mock",
  ],
});

defineCommand({
  name: "chat",
  summary: "REPL: many tasks in one shared session",
  commandLine: "two-brothers chat [flags]",
  usage: ["chat [flags]"],
  description:
    "Line-based REPL over the cooperation harness. Every non-command line is a " +
    "task; the shared context and an optional --session-file carry across turns. " +
    "Built-in commands are available on every surface: /plan, /goal and " +
    "/feedback expand to a task (with a per-turn mode), while /compact, /export, " +
    "/status, /permission, /mode and /help are performed by the REPL itself. " +
    "On an interactive terminal each turn streams its transcript live like " +
    "`run` (--no-live prints the finished turn once; piped stdin always does). " +
    "An empty line, exit, quit, q, /exit or /quit leaves the REPL. --dry-run " +
    "prints the resolved plan and exits without starting the REPL.",
  flags: [
    "provider",
    "provider-kind",
    "senior-kind",
    "junior-kind",
    "base-url",
    "api-key",
    "senior-base-url",
    "senior-api-key",
    "junior-base-url",
    "junior-api-key",
    "senior-model",
    "junior-model",
    "senior-system",
    "junior-system",
    "max-rounds",
    "max-tokens",
    "budget-max-tokens",
    "budget-max-cost-nano-usd",
    "thinking-budget",
    "temperature",
    "timeout",
    "retries",
    "mode",
    "accept-command",
    "accept-timeout-ms",
    "accept-required",
    "verbose",
    "live",
    "no-live",
    "dry-run",
    "session-file",
    "resume",
    "compact",
    "compact-threshold",
    "compact-threshold-tokens",
    "compact-keep-recent",
    "context-window",
    "mcp-config",
    "plugins-dir",
    "skills-dir",
    "commands-dir",
    "sessions-dir",
    "approval-mode",
    "help",
  ],
  acceptedFlags: [
    ...SHARED_FLAGS,
    "live",
    "no-live",
    "dry-run",
    "thinking-budget",
    "approval-mode",
  ],
  flagNotes: {
    mode: "cooperation mode consult|work|auto, or an output mode print|json for machine turns (chat accepts the run output modes too)",
    "compact-keep-recent":
      "recent chars kept verbatim by auto-compaction and by the REPL /compact action",
    "sessions-dir":
      "sessions directory whose settings.json supplies the persisted plugin " +
      "selection (strict opt-in: only selected plugins load; default <cwd>/.two_brothers/sessions); " +
      "does not redirect --session-file",
    "approval-mode":
      "workspace approval mode ask|readonly|edits|allow-all; no workspace is bound " +
      "on this surface, so the mode changes nothing here; `serve` pins it for its " +
      "web runs (never persisted)",
  },
  details: [
    "REPL commands:",
    "  /help, /h        this list (built-in and discovered commands)",
    "  /commands        list built-in and discovered slash commands",
    "  /config          resolved provider/model/base-url per role",
    "  /mode [consult|work|auto]  show or set the cooperation mode for following turns",
    "  /exit, /quit     leave (empty line, exit, quit, q also work)",
    "built-in commands:",
    "  prompt   /plan <objective>, /goal <objective>, /feedback [notes]",
    "           expand to a task and run this turn (mode override per turn)",
    "  action   /compact, /export [path], /status, /permission, /new, /help",
    "           performed by the REPL, never submitted as a task",
    "  aliases  /objective, /review, /bug, /clear, /h and the reference",
    "           Chinese spellings resolve to the same built-in commands",
    "discovered commands:",
    "  /<name> [args]   expand a template from the commands roots",
    "                   (a discovered name wins over a same-named built-in)",
  ],
  examples: [
    "two-brothers chat --provider mock",
    "two-brothers chat --provider mock --session-file session.jsonl",
  ],
});

defineCommand({
  name: "tui",
  summary: "full-screen terminal chat (needs an interactive terminal)",
  commandLine: "two-brothers tui [task] [flags]",
  usage: ["tui [initial task] [flags]"],
  description:
    "Full-screen interactive chat in the terminal's alternate screen over the same " +
    "cooperation harness as run/chat (mock or real providers). A bare " +
    '"two-brothers" in an interactive terminal opens this TUI; a piped stdin is ' +
    "refused with exit 2 (use chat for scripts). With --workspace <dir> every turn " +
    "is bound to that confined workspace: the junior gets the workspace_* tool " +
    "belt, the senior the verification slice, writes/edits/deletes/shell park " +
    "the run on an approval panel (1/Y allow once, 2/A allow for this TUI session, " +
    "3/N/Esc deny, Ctrl+E preview), and composer @path mentions attach workspace " +
    "files read read-only. The workspace approval policy is the saved " +
    "approval_policy setting (see /permission; ask|readonly|edits|allow-all) " +
    "unless --approval-mode/env pins it for this process. The key guide printed below is " +
    "generated from the same registry that powers the in-app command palette and " +
    "help overlay; the global chords (palette, help, draft stash) and transcript " +
    "read-side actions (tool expand, copy, panel) can be rebound from a versioned " +
    "JSON file with --keys-file (env TWO_BROTHERS_TUI_KEYS_FILE; v1 globals or v2 " +
    "globals+transcript), and --keys-watch (env TWO_BROTHERS_TUI_KEYS_WATCH) keeps " +
    "watching that file so valid edits apply without a restart (/keys reload " +
    "applies one edit on demand; the watcher is started by the flag or env and is " +
      "captured at startup). --mouse (env TWO_BROTHERS_TUI_MOUSE) enables SGR mouse " +
      "tracking and wheel scrolling of the transcript (opt-in, default off; native " +
      "text selection is a tradeoff while mouse reporting is on).",
  flags: [
    "provider",
    "provider-kind",
    "senior-kind",
    "junior-kind",
    "base-url",
    "api-key",
    "senior-base-url",
    "senior-api-key",
    "junior-base-url",
    "junior-api-key",
    "senior-model",
    "junior-model",
    "senior-system",
    "junior-system",
    "max-rounds",
    "max-tokens",
    "budget-max-tokens",
    "budget-max-cost-nano-usd",
    "thinking-budget",
    "temperature",
    "timeout",
    "retries",
    "mode",
    "accept-command",
    "accept-timeout-ms",
    "accept-required",
    "verbose",
    "session-file",
    "resume",
    "compact",
    "compact-threshold",
    "compact-threshold-tokens",
    "compact-keep-recent",
    "context-window",
    "mcp-config",
    "plugins-dir",
    "skills-dir",
    "commands-dir",
    "workspace",
    "sessions-dir",
    "keys-file",
    "keys-watch",
    "mouse",
    "stream-tokens",
    "approval-mode",
    "help",
  ],
  acceptedFlags: [
    ...SHARED_FLAGS,
    "workspace",
    "keys-file",
    "keys-watch",
    "mouse",
    "thinking-budget",
    "approval-mode",
  ],
  flagNotes: {
    mode: "cooperation mode consult|work|auto (print/json are run output modes)",
    workspace:
      "confined workspace root for this TUI run (workspace tools + operator approvals)",
    "sessions-dir":
      "sessions directory for this TUI process (session JSONL files, settings, " +
      "runtime sidecars; the TUI holds the store's single-writer lock there; " +
      "default <cwd>/.two_brothers/sessions)",
    "keys-file":
      "user-authored JSON with chord overrides for the palette, help and draft-stash " +
      "commands (env TWO_BROTHERS_TUI_KEYS_FILE; missing file = defaults; invalid file " +
      "prints one diagnostic and keeps the defaults; never persisted; read at startup, " +
      "re-read by /keys reload or by --keys-watch)",
    "keys-watch":
      "keep polling the keys file and live-apply valid edits through the same " +
      "validated reload path; invalid/absent files keep the last good chords with " +
      "one bounded notice (env TWO_BROTHERS_TUI_KEYS_WATCH; captured at startup, " +
      "never persisted)",
    "approval-mode":
      "pin the approval mode for this TUI process (never persisted); without it " +
      "the saved approval_policy setting (or ask) applies and /permission writes it",
  },
  examples: [
    "two-brothers tui --provider mock",
    "two-brothers tui --workspace ./repo --provider mock",
    'two-brothers tui "Plan a migration from Redis to Valkey" --provider mock',
  ],
});

defineCommand({
  name: "serve",
  summary: "web workspace backend (JSON API + SSE + the built web UI)",
  commandLine: "two-brothers serve [flags]",
  usage: ["serve [flags]"],
  description:
    "Start the local single-user web workspace backend: a plain node:http JSON " +
    "API with SSE for live run events, serving the built web app at / (the repo's " +
    "web/dist in a checkout, the packaged copy in the npm tarball). SIGINT/SIGTERM " +
    "run a graceful shutdown: in-flight runs are cooperatively stopped, SSE " +
    "connections ended and the server closed.",
  flags: [
    "host",
    "port",
    "workers",
    "sessions-dir",
    "spill-retention-days",
    "log-file",
    "timeout",
    "provider",
    "base-url",
    "api-key",
    "senior-base-url",
    "senior-api-key",
    "junior-base-url",
    "junior-api-key",
    "senior-model",
    "junior-model",
    "max-tokens",
    "budget-max-tokens",
    "budget-max-cost-nano-usd",
    "accept-command",
    "accept-timeout-ms",
    "accept-required",
    "thinking-budget",
    "compact",
    "compact-threshold",
    "compact-threshold-tokens",
    "compact-keep-recent",
    "context-window",
    "plugins-dir",
    "skills-dir",
    "commands-dir",
    "mcp-config",
    "approval-mode",
    "verbose",
    "help",
  ],
  acceptedFlags: [
    ...SHARED_FLAGS,
    "host",
    "port",
    "workers",
    "thinking-budget",
    "approval-mode",
    "spill-retention-days",
    "log-file",
  ],
  flagNotes: {
    timeout:
      "per-provider-attempt timeout in seconds (default 120; env TWO_BROTHERS_TIMEOUT); " +
      "raise this for slow local models",
    compact:
      "force one compaction in every web run; `--compact-threshold` and the " +
      "other budgets also size the manual POST /api/sessions/{name}/compact",
    "compact-threshold":
      "character trigger for web-run auto-compaction, and the threshold a manual " +
      "compaction reports (env TWO_BROTHERS_COMPACT_THRESHOLD); without any " +
      "compaction flag or env, web runs never auto-compact",
    "approval-mode":
      "pin the approval mode for every web run of this server (never persisted); " +
      "without the flag/env the saved approval_policy setting (or ask) applies",
    "spill-retention-days":
      "prune <sessions-dir>/spill files older than n days once at startup " +
      "(the server already holds the writer lock); default off, so spill files " +
      "are only ever deleted by an explicit retention setting or `spill gc`",
    "log-file":
      "append one bounded JSON object per line for operator diagnosis (server_start, " +
      "request, run, server_stop, log_error); default off, no behavior change without it. " +
      "At startup, a log at or above 10 MiB is rotated to <path>.1 (fail-soft on rotation failure)",
  },
  examples: [
    "two-brothers serve",
    "two-brothers serve --host 127.0.0.1 --port 8600 --sessions-dir sessions",
    "two-brothers serve --approval-mode readonly",
    "two-brothers serve --spill-retention-days 7",
  ],
});

defineCommand({
  name: "sessions",
  summary: "list, read, search, export, fork, rewind, repair, undo, migrate, import, back up, restore, gc, trash, inspect lock and unlock stored sessions",
  commandLine: "two-brothers sessions [--sessions-dir <dir>] [--json] [--limit <n>]",
  usage: [
    "sessions [--sessions-dir <dir>] [--json] [--limit <n>]",
    "sessions show <name> [--json] [--limit <n>]",
    "sessions search <query> [--json] [--limit <n>]",
    "sessions export <name> [--format markdown|json|html] [--output <path>]",
    "sessions fork <name> [--at <seq>] [--name <new>] [--json]",
    "sessions rewind <name> --turns <n> [--json]",
    "sessions repair <name> [--sessions-dir <dir>] [--dry-run] [--json]",
    "sessions undo <name> [--run <id>] [--apply] [--discard] [--json]",
    "sessions migrate [--sessions-dir <dir>] [--dry-run] [--force] [--json]",
    "sessions import <file> [--name <name>] [--sessions-dir <dir>] [--force] [--dry-run] [--json]",
    "sessions backup --sessions-dir <dir> --out <dir> [--dry-run] [--json] [--force] [--compress]",
    "sessions restore --from <backup-dir> --sessions-dir <target-dir> [--dry-run] [--json] [--force]",
    "sessions gc [--sessions-dir <dir>] --older-than-days <n> [--dry-run] [--json]",
    "sessions trash list [--sessions-dir <dir>] [--json]",
    "sessions trash restore <id> [--sessions-dir <dir>] [--json]",
    "sessions trash purge [--sessions-dir <dir>] --older-than-days <n> [--dry-run] [--json]",
    "sessions pin <name> [--sessions-dir <dir>] [--json]",
    "sessions unpin <name> [--sessions-dir <dir>] [--json]",
    "sessions archive <name> [--sessions-dir <dir>] [--json]",
    "sessions unarchive <name> [--sessions-dir <dir>] [--json]",
    "sessions lock [--sessions-dir <dir>] [--json]",
    "sessions unlock [--sessions-dir <dir>] [--force] [--json]",
  ],
  description:
    "List the JSONL session files of a sessions directory with readable titles " +
    "(derived from the first operator message), envelope counts and the " +
    "last-modified time. Mostly read-only: listing, show, search, export and " +
    "lock never change a file; `sessions pin`, `sessions unpin`, `sessions " +
    "archive` and `sessions unarchive` update session metadata, `sessions " +
    "fork` creates a new session file (the " +
    "source is never modified), `sessions rewind` rewrites one, dropping the " +
    "removed runs' tool/approval history sidecar while keeping the transcript " +
    "that remains, `sessions import` validates and writes one exported " +
    "session into the store, `sessions repair <name>` repairs exactly one " +
    "repairable corruption: a torn trailing JSONL record (the last non-empty " +
    "line fails to parse and every earlier line parses). Repair acquires the " +
    "store writer lock, re-checks file identity before rename, and refuses " +
    "interior corruption, multiple bad lines, no good prefix, ambiguity, read " +
    "errors, unknown names, concurrent write, and writer locks it cannot " +
    "acquire; `--dry-run` reports the planned repair without writing. " +
    "`sessions lock` reports the writer lock as absent/live/stale/unknown/" +
    "malformed with owner/pid/created and a bounded human line (exit 0); " +
    "`sessions unlock` removes only a provably stale lock (dead pid on this " +
    "host), refuses a live lock, requires `--force` for malformed/unknown-" +
    "shape or unknown-liveness locks, and never deletes anything but " +
    "`.writer.json`. " +

    "Subcommands: `sessions show <name>` prints one session's summary and its " +
    "protocol envelopes, `sessions search <query>` full-text searches every " +
    "session (title and envelope text), `sessions export <name>` renders one " +
    "session as a Markdown, JSON or self-contained HTML document, `sessions " +
    "fork <name>` copies a session (or a prefix) into a new session file with a " +
    "local lineage link, `sessions rewind <name> --turns <n>` drops the last n " +
    "operator turns from a session, `sessions import <file>` brings one " +
    "exported session into the store (strict validation, dense seq renumbering, " +
    "atomic write; no metadata sidecar), `sessions repair <name>` repairs a " +
    "torn trailing record, `sessions pin <name>` / `sessions unpin <name>` " +
    "set the session's pinned metadata flag (idempotent), and `sessions archive <name>` / " +
    "`sessions unarchive <name>` set the session's archived metadata flag (idempotent). `sessions undo <name>` " +
    "previews/apply/discards a workspace-bound run's captured file mutations " +
    "through the session's linked workspace. `sessions migrate` moves flat " +
    "`<sessions-dir>/<name>.jsonl` files into the project/session directory " +
    "layout (`<project>/<name>/session.jsonl` plus `meta.json` and " +
    "`events.jsonl`), preserving bytes and sidecars; `--dry-run` reports the " +
    "plan. `sessions backup` takes a quiescent local snapshot of the sessions " +
    "store into `--out`, writing `backup-manifest.json` last (no remote " +
    "upload). `--compress` gzips each file and writes a v2 manifest (plain " +
    "backups stay v1). `--dry-run` reports what would be copied. " +
    "`sessions restore` verifies a backup manifest and restores it atomically " +
    "into `--sessions-dir`; stored hashes/sizes are verified first, compressed " +
    "entries are decompressed with a bounded output, and uncompressed hashes " +
    "are verified before anything replaces the target. Verification or lock " +
    "refusal writes nothing, and `--force` replaces a non-empty target but " +
    "preserves the previous target on failure. `sessions gc` prunes derived " +
    "store artifacts (`undo/`, `spill/`, `runtime/`, `subagents/`) older than " +
    "`--older-than-days` N (positive integer). It holds the store writer lock " +
    "around scan+delete, refuses a live writer, never touches session JSONL, " +
    "metadata, settings, layout/lock markers, or `trash/`, and reports " +
    "per-category counts/bytes with honest partial/unreadable notes; " +
    "`--dry-run` reports only. `sessions trash list` shows deleted sessions " +
    "that can be restored, `sessions trash restore <id>` restores one entry " +
    "without overwriting an existing session, and `sessions trash purge " +
    "--older-than-days <n>` removes old trash entries (with `--dry-run` to " +
    "report without deleting). Trash mutations take the store writer lock and " +
    "refuse a live writer. Session names resolve with or without the .jsonl " +
    "suffix.",
  flags: [
    "sessions-dir",
    "json",
    "limit",
    "format",
    "output",
    "out",
    "from",
    "at",
    "name",
    "turns",
    "run",
    "older-than-days",
    "apply",
    "discard",
    "dry-run",
    "force",
    "compress",
    "older-than-days",
    "help",
  ],
  flagNotes: {
    json: "print JSON instead of human text: a list array, a show object, or the search/fork/rewind/repair/undo/migrate/import/backup/restore/gc/trash/lock/unlock result",
    limit:
      "list: cap the rows; show: cap the envelopes printed; search: cap the hits (1-100)",
    format: "export format: markdown (default), json, or a self-contained html page",
    output:
      "export destination path; '-' or omitted writes to stdout and prints a 'wrote <path>' note to stderr",
    out: "backup: destination directory for the snapshot (required)",
    from: "restore: backup directory containing backup-manifest.json (required)",
    at: "fork: last envelope seq to copy (1..last; default the whole session)",
    name: "fork/import: explicit session name (fork default <source>-fork-<k>; import default export name or input file stem; never overwrites without --force on import)",
    turns: "rewind: number of operator turns to remove (strict integer 1-100)",
    run: "undo: run id (default: the session's newest undo record)",
    "older-than-days":
      "gc: required positive integer age threshold in days; files older than N days are eligible",
    apply: "undo: restore/delete the reversible files instead of previewing",
    discard: "undo: drop the record and collect unreferenced blobs (cannot combine with --apply)",
    "dry-run": "repair/migrate/import/backup/restore/gc: report the plan without writing",
    force:
      "migrate/import/backup/restore: bypass the sessions-store single-writer lock where allowed (unsafe; stop the writer first); import may replace an existing session atomically; backup may replace a non-empty --out, restore may replace a non-empty target but never overrides a live target lock and preserves the previous target on failure; unlock: remove a malformed/unknown-shape or unknown-liveness lock (live locks are still refused)",
  },
  details: [
    "Subcommands:",
    "  (none)          list session files (default)",
    "  show <name>     one session's summary and protocol envelopes",
    "  search <query>  full-text search across every session document",
    "  export <name>   download one session (markdown, json or html)",
    "  fork <name>     copy a session/prefix into a new session file",
    "  rewind <name>   drop the last operator turns from a session",
    "  repair <name>   repair a torn trailing JSONL record (safe, explicit)",
    "  undo <name>     preview/apply/discard a run's captured file changes",
    "  migrate         move flat sessions into the directory layout",
    "  import <file>   validate and import one exported session into the store",
    "  backup          snapshot the sessions store into --out (quiescent, local)",
    "  restore         verify and atomically restore a backup into --sessions-dir",
    "  gc              prune old derived artifacts (undo/spill/runtime/subagents)",
    "  pin <name>      mark a session as pinned in its metadata",
    "  unpin <name>    clear a session's pinned metadata flag",
    "  archive <name>  mark a session as archived in its metadata",
    "  unarchive <name> clear a session's archived metadata flag",
    "  lock            show writer-lock status (absent/live/stale/unknown/malformed)",
    "  unlock          safely remove a stale writer lock (identity-checked)",
  ],
  examples: [
    "two-brothers sessions",
    "two-brothers sessions --sessions-dir sessions --json",
    "two-brothers sessions show s",
    "two-brothers sessions show s.jsonl --json --limit 20",
    'two-brothers sessions search "redis migration"',
    "two-brothers sessions search redis --json --limit 5",
    "two-brothers sessions export s --output session.md",
    "two-brothers sessions export s.jsonl --format json",
    "two-brothers sessions export s --format html --output session.html",
    "two-brothers sessions fork s --at 4 --name branch-a",
    "two-brothers sessions rewind s --turns 1",
    "two-brothers sessions repair s",
    "two-brothers sessions repair s --dry-run --json",
    "two-brothers sessions undo s",
    "two-brothers sessions undo s --run run-1 --json",
    "two-brothers sessions undo s --run run-1 --apply",
    "two-brothers sessions undo s --run run-1 --discard",
    "two-brothers sessions migrate --dry-run",
    "two-brothers sessions migrate --json",
    "two-brothers sessions import session.json --sessions-dir sessions",
    "two-brothers sessions import session.jsonl --name imported --dry-run --json",
    "two-brothers sessions import session.json --force --sessions-dir sessions",
    "two-brothers sessions backup --sessions-dir sessions --out sessions-backup",
    "two-brothers sessions backup --sessions-dir sessions --out sessions-backup --compress",
    "two-brothers sessions backup --sessions-dir sessions --out sessions-backup --dry-run --json",
    "two-brothers sessions restore --from sessions-backup --sessions-dir sessions-restored",
    "two-brothers sessions restore --from sessions-backup --sessions-dir sessions --force --json",
    "two-brothers sessions gc --older-than-days 30",
    "two-brothers sessions gc --older-than-days 7 --dry-run --json --sessions-dir sessions",
    "two-brothers sessions lock --sessions-dir sessions",
    "two-brothers sessions lock --json --sessions-dir sessions",
    "two-brothers sessions unlock --sessions-dir sessions",
    "two-brothers sessions unlock --force --json --sessions-dir sessions",
  ],
});

defineCommand({
  name: "workspaces",
  summary: "list, register, rename or remove workspace directories",
  commandLine: "two-brothers workspaces <list|add|remove|rename> [flags]",
  usage: [
    "workspaces <list|add|remove|rename> [flags]",
    "workspaces list [--sessions-dir <dir>] [--json]",
    "workspaces add <path> [--name <name>] [--sessions-dir <dir>] [--json]",
    "workspaces add --pick [--name <name>] [--sessions-dir <dir>] [--json]",
    "workspaces remove <id> [--sessions-dir <dir>] [--dry-run] [--json]",
    "workspaces rename <id> <name> [--sessions-dir <dir>] [--json]",
  ],
  description:
    "Manage the workspace registry at `<sessions-dir>/workspaces.json` — the " +
    "same file `serve` and the TUI read, so a directory registered here is " +
    "immediately pickable in the web workspace and in the TUI `/workspace` " +
    "picker. `--sessions-dir` defaults to `<cwd>/.two_brothers/sessions`. `workspaces list` " +
    "prints the registered workspaces in registry (operator) order: id, name " +
    "and path, or JSON {workspaces: [{id, name, path}]}. `workspaces add " +
    "<path>` registers an existing directory (the path is resolved and the " +
    "name defaults to its basename); a missing/non-directory path, an " +
    "already-registered path and a blank `--name` are errors (exit 1). " +
    "`workspaces add --pick` opens the native OS folder dialog on this host " +
    "(the same dialog the web's Choose folder uses) and registers the chosen " +
    "directory; a cancelled dialog is a clean no-op (exit 0, `cancelled` " +
    "line) and an unavailable/failed dialog reports its real message (exit 1). " +
    "`workspaces remove <id>` deletes only the registry entry — every file in " +
    "the directory is untouched; `--dry-run` prints the plan and writes " +
    "nothing. `workspaces rename <id> <name>` changes only the display name " +
    "(trimmed, capped at 120 characters) and keeps the registration order. " +
    "This command is separate from `sessions`: it manages workspace " +
    "directories, not session files.",
  flags: ["sessions-dir", "json", "name", "pick", "dry-run", "help"],
  acceptedFlags: ["sessions-dir", "json", "name", "pick", "dry-run"],
  flagNotes: {
    "sessions-dir":
      "directory whose workspaces.json is read/written (default `<cwd>/.two_brothers/sessions`)",
    json:
      "print one JSON object instead of human text (list: {workspaces: [...]}; add/remove/rename: the entry; remove --dry-run: {dry_run, remove})",
    name: "add: display name for the registered directory (default: its basename)",
    pick:
      "add: open the native OS folder dialog instead of taking a <path> argument",
    "dry-run": "remove: print the plan; the registry file is not written",
  },
  details: [
    "Subcommands:",
    "  list            registered workspaces in registry order (default action)",
    "  add <path>      register an existing directory (--name <name> optional)",
    "  add --pick      register the directory chosen in the native folder dialog",
    "  remove <id>     remove the registry entry only; never touches files",
    "  rename <id> <name>  rename one registered workspace",
    "Never deleted: files inside a workspace directory; only workspaces.json changes.",
  ],
  examples: [
    "two-brothers workspaces list",
    "two-brothers workspaces list --sessions-dir sessions --json",
    "two-brothers workspaces add C:/code/project",
    "two-brothers workspaces add ./project --name Project --json",
    "two-brothers workspaces add --pick",
    "two-brothers workspaces remove project-1a2b3c4d --dry-run",
    "two-brothers workspaces rename project-1a2b3c4d Client",
  ],
});

defineCommand({
  name: "runs",
  summary: "inspect run history from session runtime sidecars",
  commandLine: "two-brothers runs <list|show> [flags]",
  usage: [
    "runs list [--sessions-dir <dir>] [--session <name>] [--status <status>] [--limit <n>] [--json]",
    "runs show <run_id> [--sessions-dir <dir>] [--format text|json|markdown] [--out <path>] [--force] [--limit <n>] [--json]",
  ],
  description:
    "Read-only run history over session runtime sidecars " +
    "(<sessions-dir>/runtime/<session>.events.jsonl and the directory-layout " +
    "equivalent). After a serve/TUI restart the in-memory RunManager is gone, " +
    "but the sidecars still hold run_status, tool, approval and result events. " +
    "`runs list` groups events by run id (newest first, default limit 50, capped " +
    "at 500) and prints a human table or JSON {runs, limited, ...}; a " +
    "missing store prints an honest empty list and exits 0. `runs show <run_id>` " +
    "prints one run's bounded event timeline (default 200 events, capped at 500) as " +
    "text (default, byte-stable), JSON, or a self-contained Markdown report; " +
    "`--json` is an alias for `--format json`. `--out <path>` writes the rendered " +
    "report atomically (temp + rename), refuses an existing target unless `--force`, " +
    "and prints the path; without `--out` the report goes to stdout. An unknown id " +
    "exits 1 with `run <id> not found`. Scanning is bounded by per-file and total byte " +
    "caps; skipped over-cap files are reported as `limited` with a count. Neither " +
    "subcommand acquires the store writer lock and both work while a live server owns the store.",
  flags: ["sessions-dir", "session", "status", "limit", "format", "out", "force", "json", "help"],
  flagNotes: {
    json: "print JSON instead of human text: list emits {runs, limited, skipped_files, scanned_bytes, max_file_bytes, max_total_bytes}; show emits {run, events, limited, skipped_files}; alias for --format json",
    limit: "list: cap the rows (default 50, max 500); show: cap the timeline events (default 200, max 500)",
    session: "list: only runs from this session name (with or without .jsonl)",
    status: "list: only runs whose derived status matches this value",
    format: "show: output format (text, json or markdown; default text); --json is an alias for --format json",
    out: "show: write the rendered report to this path atomically (temp + rename) and print the path",
    force: "show: overwrite an existing --out target",
  },
  examples: [
    "two-brothers runs list --sessions-dir sessions",
    "two-brothers runs list --session my-session --status completed --json",
    "two-brothers runs show run-abc123 --sessions-dir sessions",
    "two-brothers runs show run-abc123 --format markdown --out run-report.md",
    "two-brothers runs show run-abc123 --json --limit 50",
  ],
});

defineCommand({
  name: "spill",
  summary: "inspect and prune spilled tool-output files",
  commandLine: "two-brothers spill <stats|gc> [flags]",
  usage: [
    "spill <stats|gc> [flags]",
    "spill stats [--sessions-dir <dir>] [--json]",
    "spill gc [--sessions-dir <dir>] --older-than <n>m|h|d [--dry-run] [--json] [--force]",
  ],
  description:
    "Operate the tool-output spill store at <sessions-dir>/spill (the same " +
    "root serve and the TUI use). `spill stats` is read-only and reports the " +
    "number and total bytes of valid <id>.txt artifacts (it rejects gc-only " +
    "flags). `spill gc` deletes valid artifacts whose mtime is older than " +
    "--older-than (strictly older than the cutoff) and stale .tmp-<id> save " +
    "files of the same age; the age is required, so there is no accidental " +
    "delete-everything default. `--dry-run` reports the same counts without " +
    "deleting. `gc` takes the sessions-store single-writer lock and refuses " +
    "while serve/TUI holds it; --force bypasses the lock (unsafe). Only " +
    "regular files with a validated lowercase-hex id and a .txt suffix are " +
    "artifact candidates; symlinks, directories and malformed names are " +
    "skipped, and a missing root is an empty store. A symlink/junction root " +
    "(or any non-directory root) is refused instead of followed.",
  flags: ["sessions-dir", "older-than", "dry-run", "force", "json", "help"],
  acceptedFlags: ["sessions-dir", "older-than", "dry-run", "force", "json"],
  flagNotes: {
    "sessions-dir": "sessions directory whose spill/ subdirectory is inspected (default <cwd>/.two_brothers/sessions)",
    "older-than":
      "gc: required positive age with a unit: 30m (minutes), 24h (hours), 7d (days); " +
      "files strictly older than now minus this age are deleted",
    "dry-run": "gc: print what would be removed without deleting anything",
    force:
      "gc: bypass the sessions-store single-writer lock (unsafe while serve/TUI is running)",
    json:
      "print one JSON object (stats: {root, files, bytes}; gc: the prune counts) instead of human text",
  },
  details: [
    "Subcommands:",
    "  stats   report valid spill files and their total size (read-only, no lock)",
    "  gc      delete valid spill files older than the required --older-than age",
    "Never deleted: symlinks, directories, malformed ids and temp names outside .tmp-<id>.",
  ],
  examples: [
    "two-brothers spill stats",
    "two-brothers spill stats --sessions-dir ./sessions --json",
    "two-brothers spill gc --older-than 7d --dry-run",
    "two-brothers spill gc --older-than 24h --json",
    "two-brothers spill gc --older-than 30m --force",
  ],
});

defineCommand({
  name: "models",
  summary: "list the models an endpoint reports",
  commandLine:
    "two-brothers models --base-url <url> [--kind <kind>] [--api-key <key>] [--json]",
  usage: [
    "models --base-url <url> [--api-key <key> | --api-key-env <VAR>] [--kind <kind>] [--json]",
  ],
  description:
    "Ask an endpoint for its model list and print the ids (with owned_by when " +
    "the endpoint reports it). The default kind is OpenAI-compatible (GET " +
    "{base}/models, Bearer auth); --kind google probes the Gemini listing " +
    "(GET {base}/v1beta/models) with the x-goog-api-key header instead. " +
    "anthropic has no model listing and fails honestly. --json prints the " +
    "parsed list as one JSON array. The API key never appears in output.",
  flags: ["base-url", "kind", "api-key", "api-key-env", "timeout", "json", "help"],
  flagNotes: {
    json: "print the model list as one JSON array instead of the human table",
  },
  examples: [
    "two-brothers models --base-url https://api.deepseek.com/v1",
    "two-brothers models --base-url https://api.deepseek.com/v1 --api-key-env DEEPSEEK_API_KEY",
    "two-brothers models --base-url http://localhost:1234/v1 --json",
    "two-brothers models --base-url https://generativelanguage.googleapis.com --kind google --api-key-env GEMINI_API_KEY",
  ],
});

defineCommand({
  name: "mcp",
  summary: "list the MCP servers named by the MCP config file",
  commandLine: "two-brothers mcp [list] [--mcp-config <file>] [--json]",
  usage: ["mcp [list] [--mcp-config <file>] [--json]"],
  description:
    "Offline listing of the MCP servers named by the config file --mcp-config " +
    "or TWO_BROTHERS_MCP_CONFIG resolves (the same resolution run/chat/tui/" +
    "serve use; the flag wins). The file is read only — nothing is started or " +
    "contacted, so the command is always local and exits 0 for a valid file " +
    "(there is no live connected/failed status column; see doctor for a " +
    "config-shape check). A bare `mcp` behaves as `mcp list`. When no config " +
    "is set it prints a hint naming --mcp-config / TWO_BROTHERS_MCP_CONFIG " +
    "(exit 0); a missing, unparseable or wrong-shaped file is a bounded " +
    "error (exit 2), matching doctor's posture. One line per server, sorted " +
    "by name: name, transport (stdio|http|invalid), the effective role " +
    "(an unset server role defaults to junior, like the loader) and the " +
    "target (the command plus args, or the URL). Env and header VALUES are " +
    "never printed — key names only. --json prints one machine-readable " +
    "object {servers: [{name, transport, role, target, envKeys, headerKeys}]} " +
    "with sorted key-name arrays.",
  flags: ["mcp-config", "json", "help"],
  acceptedFlags: ["mcp-config", "json"],
  flagNotes: {
    "mcp-config":
      "MCP config JSON file (default: the TWO_BROTHERS_MCP_CONFIG env var); " +
      "the flag wins when both are set",
    json: "print {servers: [...]} instead of the aligned table (values never included)",
  },
  details: [
    "Subcommands:",
    "  list   list the configured MCP servers (the default action; the only subcommand)",
  ],
  examples: [
    "two-brothers mcp list",
    "two-brothers mcp list --mcp-config ./mcp.json",
    "two-brothers mcp list --json",
  ],
});

defineCommand({
  name: "plugins",
  summary: "list, diagnose, scaffold, and install plugins",
  commandLine: "two-brothers plugins <list|check|scaffold|install> [flags]",
  usage: [
    "plugins <list|check|scaffold|install> [flags]",
    "plugins list [--plugins-dir <dir>] [--sessions-dir <dir>] [--json]",
    "plugins check [--plugins-dir <dir>] [--sessions-dir <dir>] [--json] [--all]",
    "plugins scaffold <name> [--plugins-dir <dir>] [--force] [--json]",
    "plugins install <source> [--plugins-dir <dir>] [--name <name>] [--force] [--dry-run] [--json]",
  ],
  description:
    "Plugin inspection and local developer convenience. Plugins are " +
    "discovered from the plugins directory (--plugins-dir, env " +
    "TWO_BROTHERS_PLUGINS_DIR, or <cwd>/plugins). Plugin loading is strict " +
    "opt-in: the persisted <sessions-dir>/settings.json selection plus the " +
    "TWO_BROTHERS_PLUGINS_SENIOR/JUNIOR env overlay decides which code " +
    "plugins are imported; unselected code plugins are never imported. " +
    "`plugins list` reports the discovered code plugins, bundles, errors, " +
    "diagnostics and missing selections and exits 0. `plugins check` prints " +
    "the same data and exits 1 when any plugin error or missing selection is " +
    "present, else 0. `plugins scaffold <name>` creates a minimal .mts plugin " +
    "template in the plugins directory. `plugins install <source>` copies a " +
    "single .ts/.mts/.mjs plugin file or a bundle directory containing " +
    "plugin.json into the plugins directory. `--all` imports every discovered " +
    "code plugin (executes plugin code) instead of only the selected ones, so " +
    "it can diagnose unselected plugins too.",
  flags: ["plugins-dir", "sessions-dir", "json", "all", "name", "force", "dry-run", "help"],
  acceptedFlags: ["plugins-dir", "sessions-dir", "json", "all", "name", "force", "dry-run"],
  flagNotes: {
    "plugins-dir": "plugin directory to inspect/scaffold/install into (default <cwd>/plugins; env TWO_BROTHERS_PLUGINS_DIR)",
    "sessions-dir":
      "sessions directory whose settings.json provides the strict opt-in plugin selection (default <cwd>/.two_brothers/sessions; list/check)",
    json: "print machine-readable JSON instead of human text",
    all: "plugins check only: import every discovered code plugin (executes plugin code)",
    name: "plugins install: destination plugin name (default: source stem/directory name)",
    force: "scaffold/install: overwrite an existing destination",
    "dry-run": "plugins install: return the plan without writing files",
  },
  details: [
    "Subcommands:",
    "  list                  list discovered plugins, bundles, errors and missing selections (exit 0)",
    "  check                 same report; exit 1 when errors or missing selections are present, else 0",
    "  scaffold <name>       create a minimal .mts plugin template in the plugins directory",
    "  install <source>      copy a plugin file (.ts/.mts/.mjs) or bundle directory (plugin.json) into the plugins directory",
  ],
  examples: [
    "two-brothers plugins list",
    "two-brothers plugins list --plugins-dir ./plugins --sessions-dir ./sessions --json",
    "two-brothers plugins check",
    "two-brothers plugins check --all --json",
    "two-brothers plugins scaffold my_tool --plugins-dir ./plugins",
    "two-brothers plugins install ./my_tool.mts --plugins-dir ./plugins",
    "two-brothers plugins install ./my-bundle --name my_bundle --dry-run --json",
  ],
});

defineCommand({
  name: "onboard",
  summary: "write per-role provider settings to sessions/settings.json",
  commandLine: "two-brothers onboard [flags]",
  usage: [
    "onboard [--sessions-dir <dir>] [--preset <id>] [--non-interactive]",
    "onboard --base-url <url> [--api-key <key>] --senior-model <m> " +
      "[--junior-model <m>] [--non-interactive]",
  ],
  description:
    "Write per-role provider settings to <sessions-dir>/settings.json from a " +
    "seeded preset (openai, deepseek, anthropic, gemini, openrouter, lmstudio, " +
    "custom) or manual fields. Interactive by default; --non-interactive takes " +
    "every value from flags. The key is encrypted at rest and only its presence " +
    "is printed back.",
  flags: [
    "sessions-dir",
    "preset",
    "base-url",
    "api-key",
    "api-key-env",
    "senior-model",
    "junior-model",
    "provider-kind",
    "non-interactive",
    "help",
  ],
  examples: [
    "two-brothers onboard",
    "two-brothers onboard --preset lmstudio --non-interactive",
    "two-brothers onboard --base-url http://localhost:1234/v1 " +
      "--senior-model model-a --junior-model model-b --non-interactive",
  ],
});

defineCommand({
  name: "doctor",
  summary: "local environment and provider diagnostics",
  commandLine: "two-brothers doctor [--json] [flags]",
  usage: ["doctor [--json] [--sessions-dir <dir>] [--timeout <s>] [provider flags]"],
  description:
    "Run a fixed, local diagnostic pass in a stable order: Node engine, settings " +
    "file, sessions-directory writability, the sessions-store writer lock " +
    "(.writer.json, read-only), per-role provider configuration, the " +
    "provider endpoint (skipped for mock), built web assets, the plugins " +
    "directory, the TUI keys and prompt-history files, and the MCP config file " +
    "named by TWO_BROTHERS_MCP_CONFIG (read only — no MCP server is started). " +
    "Every check prints one [pass]/[warn]/[fail]/[skip] line; the " +
    "command exits 0 when no check failed and 1 otherwise (warnings never fail). " +
    "The endpoint probe is bounded by --timeout.",
  flags: [
    "provider",
    "provider-kind",
    "senior-kind",
    "junior-kind",
    "base-url",
    "api-key",
    "senior-base-url",
    "senior-api-key",
    "junior-base-url",
    "junior-api-key",
    "senior-model",
    "junior-model",
    "timeout",
    "sessions-dir",
    "json",
    "help",
  ],
  acceptedFlags: [
    "provider",
    "provider-kind",
    "senior-kind",
    "junior-kind",
    "base-url",
    "api-key",
    "senior-base-url",
    "senior-api-key",
    "junior-base-url",
    "junior-api-key",
    "senior-model",
    "junior-model",
    "timeout",
    "sessions-dir",
    "json",
  ],
  flagNotes: {
    timeout: "endpoint-probe timeout in seconds (default 5)",
    "sessions-dir": "sessions directory to inspect (default <cwd>/.two_brothers/sessions)",
    json: "print one JSON object {ok, checks} instead of the human report",
  },
  examples: [
    "two-brothers doctor --provider mock",
    "two-brothers doctor --provider openai --timeout 10",
    "two-brothers doctor --json --sessions-dir ./sessions",
  ],
});

defineCommand({
  name: "support",
  summary: "write a read-only local diagnostics bundle for sharing",
  commandLine: "two-brothers support [--sessions-dir <dir>] [--out <path>] [--json] [--force]",
  usage: ["support [--sessions-dir <dir>] [--out <path>] [--json] [--force]"],
  description:
    "Collect a local, read-only diagnostics bundle as one JSON file. The bundle " +
    "includes generated_at, package version, node/platform/arch, absolute " +
    "sessions_dir, layout, store lock state (read only, never acquired; locked, " +
    "additive state none/live/stale/unknown, and owner/pid/created when " +
    "present), local doctor checks (writer-lock, sessions-integrity, storage, " +
    "roles, web-assets, plugins, tui-keys) with no network/endpoint probe, a " +
    "session-storage counts/bytes summary, a curated settings summary, and " +
    "TWO_BROTHERS_* environment variable names only (never values). It never " +
    "includes API keys, tokens, secrets, passwords, encrypted blobs, session " +
    "payloads, task text, prompt text, or tool output. The default output is " +
    "two-brothers-support-<UTC yyyyMMdd-HHmmss>.json in the current directory; " +
    "default name collisions append -1. --out names the file and refuses to " +
    "overwrite an existing target unless --force is set. The command does not " +
    "create the sessions directory, mutate settings, or acquire the writer lock, " +
    "and it works with a missing store.",
  flags: ["sessions-dir", "out", "force", "json", "help"],
  flagNotes: {
    out: "write the bundle to this file path (default: two-brothers-support-<UTC yyyyMMdd-HHmmss>.json in cwd)",
    force: "overwrite an existing --out target",
    json: "print only {path, bytes} as JSON",
    "sessions-dir": "sessions directory to inspect (default <cwd>/.two_brothers/sessions)",
  },
  examples: [
    "two-brothers support",
    "two-brothers support --sessions-dir ./sessions --out support.json --force",
    "two-brothers support --json",
  ],
});

defineCommand({
  name: "config",
  summary: "resolved configuration: roles, sources, roots and limits",
  commandLine: "two-brothers config [--json] [provider flags]",
  usage: ["config [--json] [--sessions-dir <dir>] [provider flags]"],
  description:
    "Print the resolved configuration without making a model call: per role the " +
    "provider, wire kind, base URL, model and API-key presence, each with the " +
    "layer that supplied it (flag > role env > shared env > preset > settings > " +
    "default), then the cooperation mode, sessions directory, plugin/skills/" +
    "commands roots, compaction settings, the whole-run budget and the " +
    "token/retry/timeout limits. " +
    "API keys are only ever reported as set or not set — a value never leaves " +
    "the process. The settings and preset layers come from " +
    "<sessions-dir>/settings.json (the serve store); run/chat/tui resolve flags " +
    "and TWO_BROTHERS_* env only. --json prints one stable object instead of " +
    "the aligned table.",
  flags: [
    "provider",
    "provider-kind",
    "senior-kind",
    "junior-kind",
    "base-url",
    "api-key",
    "senior-base-url",
    "senior-api-key",
    "junior-base-url",
    "junior-api-key",
    "senior-model",
    "junior-model",
    "max-tokens",
    "budget-max-tokens",
    "budget-max-cost-nano-usd",
    "retries",
    "timeout",
    "mode",
    "sessions-dir",
    "json",
    "help",
  ],
  acceptedFlags: [
    "provider",
    "provider-kind",
    "senior-kind",
    "junior-kind",
    "base-url",
    "api-key",
    "senior-base-url",
    "senior-api-key",
    "junior-base-url",
    "junior-api-key",
    "senior-model",
    "junior-model",
    "max-tokens",
    "budget-max-tokens",
    "budget-max-cost-nano-usd",
    "retries",
    "timeout",
    "mode",
    "sessions-dir",
    "json",
  ],
  flagNotes: {
    json: "print one stable JSON object instead of the human table (keys stay masked)",
    "sessions-dir": "sessions directory whose settings.json and defaults are inspected",
  },
  examples: [
    "two-brothers config",
    "two-brothers config --json",
    "two-brothers config --provider mock --sessions-dir ./sessions",
    "two-brothers config --provider openai --base-url https://api.deepseek.com/v1 --senior-model deepseek-chat",
  ],
});

defineCommand({
  name: "completions",
  summary: "shell completion scripts (bash|zsh|fish|powershell)",
  commandLine: "two-brothers completions <shell>",
  usage: ["completions <bash|zsh|fish|powershell>"],
  description:
    "Print a ready-to-source completion script for one shell on stdout. The " +
    "script is generated from the same command and flag catalog as help, so every " +
    "command (including doctor and completions) completes like the rest. Install " +
    "with: bash `source <(two-brothers completions bash)`; zsh " +
    "`two-brothers completions zsh > \"$fpath[1]/_two-brothers\"` (or source it " +
    "after compinit); fish " +
    "`two-brothers completions fish > ~/.config/fish/completions/two-brothers.fish`; " +
    "PowerShell `two-brothers completions powershell | Out-String | Invoke-Expression`.",
  flags: ["help"],
  examples: [
    "two-brothers completions bash",
    "two-brothers completions zsh > _two-brothers",
    "two-brothers completions powershell | Out-String | Invoke-Expression",
  ],
});

defineCommand({
  name: "selftest",
  summary: "offline check of the protocol, providers and cooperation loop",
  commandLine: "two-brothers selftest",
  usage: ["selftest"],
  description:
    "Run the bundled offline self-test: protocol envelopes, tolerant payload " +
    "parsing, the mock provider and one full cooperation loop. Prints " +
    "SELFTEST: PASS and exits 0 on success, 1 on failure.",
  flags: ["help"],
  examples: ["two-brothers selftest"],
});

defineCommand({
  name: "help",
  summary: "command help; `help --all` for the full reference",
  commandLine: "two-brothers help [command]",
  usage: ["help [command]", "help --all"],
  description:
    "Without an argument print the grouped overview; with a command name print " +
    "that command's usage, flags and examples; with --all print the complete " +
    "command/flag/environment reference.",
  flags: ["all", "help"],
  acceptedFlags: ["all", "help"],
  flagNotes: {
    all: "print the full command/flag/environment reference",
  },
  examples: [
    "two-brothers help",
    "two-brothers help run",
    "two-brothers help --all",
  ],
});

/** Command display order for the grouped help, `help --all` and completions. */
export const COMMAND_ORDER: readonly string[] = [
  "run",
  "chat",
  "tui",
  "serve",
  "sessions",
  "workspaces",
  "runs",
  "spill",
  "models",
  "mcp",
  "plugins",
  "onboard",
  "doctor",
  "support",
  "config",
  "completions",
  "selftest",
  "help",
];

/** Known command names, in display order. */
export function commandNames(): string[] {
  return [...COMMAND_ORDER];
}

/** The help spec for a known command, or `undefined`. */
export function commandHelp(name: string): CommandHelp | undefined {
  return COMMAND_TABLE[name];
}

/** The primary usage line for a command, used by argument-error messages. */
export function commandUsage(name: string): string {
  const spec = COMMAND_TABLE[name];
  if (spec === undefined) return "two-brothers [command] [flags]";
  return `two-brothers ${spec.usage[0]}`;
}

// --------------------------------------------------------------------------- //
// rendering
// --------------------------------------------------------------------------- //

/** The 96-column column widths the piped CLI has always rendered (the anchor). */
const LEGACY_HELP_WIDTH = FALLBACK_TERMINAL_WIDTH;
const LEGACY_COMMAND_COLUMN = 40;
const LEGACY_FLAG_COLUMN = 40;
const LEGACY_VARIABLE_COLUMN = 48;

/** Nothing wider than these makes a generated help table more readable. */
const MAX_COMMAND_COLUMN = 70;
const MAX_FLAG_COLUMN = 40;
const MAX_VARIABLE_COLUMN = 48;

/** Generated help table widths for one terminal width. */
export interface HelpColumns {
  /** Column where a command's summary starts in the grouped help. */
  command: number;
  /** Widest flag-label column before a description wraps to the next row. */
  flag: number;
  /** Widest environment-variable column in the full reference. */
  variable: number;
}

/** Scale one legacy column with the terminal width, clamped to its bounds. */
function scaledColumn(legacy: number, width: number, floor: number, cap: number): number {
  const scaled = Math.round((legacy * width) / LEGACY_HELP_WIDTH);
  return Math.max(floor, Math.min(cap, scaled));
}

/**
 * The generated help table columns for `width`. The 96-column piped fallback
 * (and therefore every non-TTY caller) gets the historical columns exactly;
 * a wider TTY widens the command/label columns so summaries align beside
 * their commands, and a narrow TTY shrinks them so flag descriptions keep
 * room to wrap.
 */
export function helpColumns(width: number = terminalWidth()): HelpColumns {
  const columns =
    Number.isFinite(width) && width >= 1 ? Math.floor(width) : LEGACY_HELP_WIDTH;
  const longestCommand = Math.max(
    2,
    ...COMMAND_ORDER.map((name) => COMMAND_TABLE[name]?.commandLine.length ?? 0),
  );
  return {
    command: scaledColumn(
      LEGACY_COMMAND_COLUMN,
      columns,
      20,
      Math.min(MAX_COMMAND_COLUMN, longestCommand + 2),
    ),
    flag: scaledColumn(LEGACY_FLAG_COLUMN, columns, 16, MAX_FLAG_COLUMN),
    variable: scaledColumn(LEGACY_VARIABLE_COLUMN, columns, 20, MAX_VARIABLE_COLUMN),
  };
}

/**
 * Word-wrap `text` to `width` columns, returning bare lines. Words wider than
 * the column (an env-var name, a long metavar) are hard-split at code-point
 * boundaries, so a narrow terminal never overflows on one long token.
 */
function wrapText(text: string, width: number): string[] {
  const columns = Math.max(1, Math.floor(width));
  const words = text.split(/\s+/).filter((word) => word.length > 0);
  const lines: string[] = [];
  let current = "";
  const placeOverlong = (word: string): void => {
    let rest = Array.from(word);
    while (rest.length > columns) {
      lines.push(rest.slice(0, columns).join(""));
      rest = rest.slice(columns);
    }
    current = rest.join("");
  };
  for (const word of words) {
    if (current !== "" && current.length + 1 + word.length <= columns) {
      current += ` ${word}`;
      continue;
    }
    if (current !== "") {
      lines.push(current);
      current = "";
    }
    if (Array.from(word).length <= columns) current = word;
    else placeOverlong(word);
  }
  if (current) lines.push(current);
  return lines;
}

/** Render a paragraph with a hanging indent, one logical line per element. */
function renderParagraphs(
  texts: string[],
  style: CliStyle,
  width: number,
  indent = DESCRIPTION_INDENT,
): string[] {
  const lines: string[] = [];
  const pad = " ".repeat(indent);
  for (const text of texts) {
    for (const line of wrapText(text, Math.max(20, width - indent))) {
      lines.push(pad + style.paint("muted", line));
    }
  }
  return lines;
}

/** A flag's rendered form, e.g. `--retries <n>` or `-h, --help`. */
function flagLabel(flag: FlagHelp): string {
  const long = `--${flag.name}${flag.value ? ` ${flag.value}` : ""}`;
  const short = flag.aliases?.map((alias) => `-${alias}`).join(", ");
  return short ? `${short}, ${long}` : long;
}

/** Paint a `--flag <metavar>` label: flag names accent, metavars dim. */
function paintFlagLabel(label: string, style: CliStyle): string {
  const match = /^((?:-[^,\s]+, )?--\S+)(\s.*)?$/.exec(label);
  if (match === null) return style.paint("accent", label);
  const head = style.paint("accent", match[1]);
  const tail = match[2] ?? "";
  const gap = /^\s+/.exec(tail)?.[0] ?? "";
  const meta = tail.slice(gap.length);
  return head + gap + (meta === "" ? "" : style.paint("dim", meta));
}

/**
 * Inline tokens in prose: the program name, flags and slash commands are
 * `accent`; `<metavars>` and `[flags]` groups are `dim`; env vars are
 * `accent`. Plain text is untouched.
 */
const INLINE_TOKEN =
  /(two-brothers|--?[A-Za-z][\w-]*|<[^>]+>|\[--?[^\]]*\]|TWO_BROTHERS_[A-Z0-9_]+|\/[a-z][\w-]*)/g;

function paintInline(text: string, style: CliStyle): string {
  if (!style.color) return text;
  return text.replace(INLINE_TOKEN, (token) =>
    token.startsWith("<") || token.startsWith("[")
      ? style.paint("dim", token)
      : style.paint("accent", token),
  );
}

/** Paint a rendered invocation, e.g. `two-brothers run "<task>" [flags]`. */
function paintInvocation(text: string, style: CliStyle): string {
  const match = /^(two-brothers(?: [a-z][\w-]*)?)([\s\S]*)$/.exec(text);
  if (match === null) return paintInline(text, style);
  return style.paint("accent", match[1]) + paintInline(match[2], style);
}

/**
 * Paint one already-indented help line: a `Heading:` line is `strong`, any
 * other line has its inline tokens painted with the semantic tokens.
 */
function paintHelpLine(line: string, style: CliStyle): string {
  const indent = /^\s*/.exec(line)?.[0] ?? "";
  const body = line.slice(indent.length);
  if (/^[A-Za-z][^:]*:$/.test(body)) return indent + style.paint("strong", body);
  return indent + paintInline(body, style);
}

/** Paint an example line, preserving its leading indentation. */
function paintExampleLine(line: string, style: CliStyle): string {
  const indent = /^\s*/.exec(line)?.[0] ?? "";
  return indent + paintInvocation(line.slice(indent.length), style);
}

/** Render the `Flags:` block for a command spec. */
function renderFlags(spec: CommandHelp, style: CliStyle, width: number): string[] {
  const names = spec.flags.includes("help") ? spec.flags : [...spec.flags, "help"];
  const entries = names
    .map((name) => {
      const flag = FLAGS[name];
      if (flag === undefined) throw new Error(`help: unknown flag spec '${name}' for '${spec.name}'`);
      const description = spec.flagNotes?.[name] ?? flag.description;
      return { label: flagLabel(flag), description };
    });
  const naturalLabelWidth = Math.max(2, ...entries.map((entry) => entry.label.length));
  // Responsive label column: keep at least 20 columns for the description on
  // this width, and never widen past the scaled/capped column.
  const labelWidth = Math.min(
    helpColumns(width).flag,
    Math.max(2, width - 24),
    naturalLabelWidth,
  );
  const lines: string[] = [style.paint("strong", "Flags:")];
  for (const entry of entries) {
    // A label too long for the width to leave a usable description column
    // gets its own row and the description wraps below it.
    if (2 + entry.label.length + 2 + 20 > width) {
      lines.push(`  ${paintFlagLabel(entry.label, style)}`);
      for (const row of wrapText(entry.description, Math.max(20, width - 4))) {
        lines.push(`    ${style.paint("muted", row)}`);
      }
      continue;
    }
    const prefix = `  ${entry.label.padEnd(labelWidth)}  `;
    const paintedPrefix =
      `  ${paintFlagLabel(entry.label, style)}` +
      " ".repeat(Math.max(0, labelWidth - entry.label.length) + 2);
    const continuation = " ".repeat(prefix.length);
    const descriptionWidth = Math.max(20, width - prefix.length);
    const wrapped = wrapText(entry.description, descriptionWidth);
    lines.push(paintedPrefix + style.paint("muted", wrapped[0]));
    for (const extra of wrapped.slice(1)) {
      lines.push(continuation + style.paint("muted", extra));
    }
  }
  return lines;
}

/** Render a command's help body (usage, description, details, flags, examples). */
function commandHelpBody(spec: CommandHelp, style: CliStyle, width: number): string[] {
  const lines: string[] = [];
  spec.usage.forEach((usage, index) => {
    const invocation = paintInvocation(`two-brothers ${usage}`, style);
    lines.push(
      index === 0
        ? `${style.paint("strong", "Usage:")} ${invocation}`
        : `${"       "}${invocation}`,
    );
  });
  lines.push("");
  lines.push(...renderParagraphs([spec.description], style, width));
  if (spec.details && spec.details.length > 0) {
    lines.push("");
    for (const detail of spec.details) lines.push(paintHelpLine(detail, style));
  }
  lines.push("");
  lines.push(...renderFlags(spec, style, width));
  if (spec.examples.length > 0) {
    lines.push("");
    lines.push(style.paint("strong", "Examples:"));
    for (const example of spec.examples) lines.push(`  ${paintExampleLine(example, style)}`);
  }
  return lines;
}

/**
 * `two-brothers help <command>` / `<command> --help`: usage, description,
 * flags and examples for one command, on stdout, exit 0.
 */
export function renderCommandHelp(
  name: string,
  style: CliStyle = plainCliStyle,
  width: number = terminalWidth(),
): string {
  const spec = COMMAND_TABLE[name];
  if (spec === undefined) throw new Error(`help: unknown command '${name}'`);
  return [
    ...commandHelpBody(spec, style, width),
    "",
    paintInline("Run 'two-brothers help --all' for the full reference.", style),
  ].join("\n");
}

/** The concise, grouped top-level help screen. */
export function renderMainHelp(
  style: CliStyle = plainCliStyle,
  width: number = terminalWidth(),
): string {
  const lines: string[] = [
    style.paint(
      "strong",
      "Two Brothers: a senior (arbiter) and a junior (advisor/executor) sharing one context.",
    ),
    "",
    style.paint("strong", "Commands:"),
  ];
  const commandColumn = helpColumns(width).command;
  for (const name of COMMAND_ORDER) {
    const spec = COMMAND_TABLE[name];
    if (spec === undefined) continue;
    const commandLine = spec.commandLine;
    // A command wider than the column keeps a two-space separator instead of
    // butting its summary against the invocation.
    const fitsColumn = commandLine.length < commandColumn;
    const cell = fitsColumn ? commandLine.padEnd(commandColumn) : `${commandLine}  `;
    if (2 + cell.length + spec.summary.length <= width) {
      lines.push(
        `  ${style.paint("accent", cell)}` + style.paint("muted", spec.summary),
      );
    } else {
      // A summary that cannot share the row wraps under the command at the
      // description indent — never parked at a column that does not fit.
      lines.push(`  ${style.paint("accent", commandLine)}`);
      for (const row of wrapText(spec.summary, Math.max(20, width - 2 - DESCRIPTION_INDENT))) {
        lines.push(
          `${" ".repeat(2 + DESCRIPTION_INDENT)}${style.paint("muted", row)}`,
        );
      }
    }
  }
  lines.push(
    `  ${style.paint("accent", "two-brothers --version".padEnd(commandColumn))}` +
      style.paint("muted", "print the @two-brothers/harness version"),
    "",
    style.paint("strong", "Common flows:"),
    paintExampleLine(
      '  two-brothers run "Plan a migration from Redis to Valkey" --provider mock',
      style,
    ),
    paintExampleLine(
      '  two-brothers run "Pick a testing scheme" --provider mock --mode json > out.json',
      style,
    ),
    paintExampleLine("  two-brothers chat --provider mock", style),
    paintExampleLine("  two-brothers tui --provider mock", style),
    paintExampleLine("  two-brothers onboard --preset lmstudio --non-interactive", style),
    paintExampleLine("  two-brothers sessions --sessions-dir ./sessions", style),
    paintExampleLine("  two-brothers doctor --provider mock", style),
    "",
    style.paint("strong", "Output modes:"),
    paintHelpLine(
      "  run: --json / --json-events  one machine-readable JSON object on stdout",
      style,
    ),
    paintHelpLine(
      "       --stream              NDJSON run events on stdout as they happen",
      style,
    ),
    paintHelpLine("       --mode print          only the final decision text", style),
    paintHelpLine(
      "       --stream-tokens       with --stream: token deltas as NDJSON records",
      style,
    ),
    paintHelpLine(
      "       --verbose             payloads and diagnostics; warnings always go to stderr",
      style,
    ),
    paintHelpLine(
      "       --live / --no-live    stream the transcript live on a TTY (default)",
      style,
    ),
    paintHelpLine("                             or print it once (piped output always does)", style),
    paintHelpLine("       --dry-run             resolve the run and print the plan; no model calls,", style),
    paintHelpLine("                             no session written (invalid with --stream)", style),
    paintHelpLine("       --task-file <path>    read the task from a file; `run -` reads stdin", style),
    "",
    style.paint("strong", "Provider & models:"),
    paintHelpLine(
      "  --provider <openai|mock>   --base-url <url>   --api-key <key>",
      style,
    ),
    paintHelpLine(
      "  --senior-* / --junior-*    per-role endpoints, models and system prompts",
      style,
    ),
    paintHelpLine(
      "  --provider-kind / --senior-kind / --junior-kind   wire family",
      style,
    ),
    paintHelpLine(
      "  --timeout <s>              per-attempt HTTP timeout (default 120; raise for slow local models)",
      style,
    ),
    paintHelpLine(
      "  --retries <n>              retries after a failed model call (default 6; env TWO_BROTHERS_RETRIES)",
      style,
    ),
    paintHelpLine(
      "  --max-tokens <n>           output-token cap for both roles (env TWO_BROTHERS_MAX_TOKENS)",
      style,
    ),
    paintHelpLine(
      "  --budget-max-tokens <n>    whole-run token allowance for both roles and helpers",
      style,
    ),
    paintHelpLine(
      "  --budget-max-cost-nano-usd <n>  whole-run cost allowance (1 USD = 1 000 000 000 nano-USD)",
      style,
    ),
    paintHelpLine(
      "  --thinking-budget <n>      Anthropic extended-thinking budget in tokens (min 1024;",
      style,
    ),
    paintHelpLine(
      "                             other providers ignore it; env TWO_BROTHERS_THINKING_BUDGET)",
      style,
    ),
    paintHelpLine(
      "  --max-rounds <n>   --temperature <f>   --mode consult|work|auto",
      style,
    ),
    "",
    style.paint("strong", "Sessions & context:"),
    paintHelpLine("  --session-file <path>  --resume  --sessions-dir <dir>", style),
    paintHelpLine(
      "  --compact  --compact-threshold <chars>  --compact-threshold-tokens <n>",
      style,
    ),
    paintHelpLine(
      "  --compact-keep-recent <chars>  --context-window <n>",
      style,
    ),
    "",
    style.paint("strong", "Workspace safety:"),
    paintHelpLine(
      "  --approval-mode <ask|readonly|edits|allow-all>   policy for workspace",
      style,
    ),
    paintHelpLine(
      "                                 mutations and shell commands (default ask);",
      style,
    ),
    paintHelpLine(
      "                                 serve pins it for its web runs, never persisted",
      style,
    ),
    "",
    style.paint("strong", "Extensions:"),
    paintHelpLine(
      "  --mcp-config <file>  --plugins-dir <dir>  --skills-dir <path>",
      style,
    ),
    paintHelpLine("  --commands-dir <path>", style),
    "",
    style.paint("strong", "Diagnostics & shell integration:"),
    paintHelpLine(
      "  two-brothers config [--json]   resolved roles with their sources, roots,",
      style,
    ),
    paintHelpLine(
      "                                 compaction and limits; keys never printed",
      style,
    ),
    paintHelpLine(
      "  two-brothers doctor [--json]   check the engine, settings, sessions, writer",
      style,
    ),
    paintHelpLine(
      "                                 lock, roles,",
      style,
    ),
    paintHelpLine(
      "                                 endpoint, web assets and plugins; exit 1 on a",
      style,
    ),
    paintHelpLine(
      "                                 failing check, 0 otherwise (warnings pass)",
      style,
    ),
    paintHelpLine(
      "  two-brothers completions <shell>   bash|zsh|fish|powershell completion script",
      style,
    ),
    paintHelpLine(
      "                                    on stdout, generated from this catalog",
      style,
    ),
    "",
    style.paint("strong", "Environment:"),
    paintHelpLine(
      "  Each flag has a TWO_BROTHERS_* counterpart that pins the value for the",
      style,
    ),
    paintHelpLine(
      "  invocation: TWO_BROTHERS_PROVIDER, TWO_BROTHERS_BASE_URL,",
      style,
    ),
    paintHelpLine(
      "  TWO_BROTHERS_API_KEY, TWO_BROTHERS_SENIOR_* / TWO_BROTHERS_JUNIOR_*,",
      style,
    ),
    paintHelpLine(
      "  TWO_BROTHERS_MAX_ROUNDS, TWO_BROTHERS_TEMPERATURE, TWO_BROTHERS_TIMEOUT,",
      style,
    ),
    paintHelpLine(
      "  TWO_BROTHERS_RETRIES, TWO_BROTHERS_MODE, TWO_BROTHERS_SESSION_FILE,",
      style,
    ),
    paintHelpLine(
      "  TWO_BROTHERS_ACCEPT_COMMAND, TWO_BROTHERS_ACCEPT_TIMEOUT_MS,",
      style,
    ),
    paintHelpLine(
      "  TWO_BROTHERS_ACCEPT_REQUIRED, TWO_BROTHERS_MAX_TOKENS,",
      style,
    ),
    paintHelpLine(
      "  TWO_BROTHERS_THINKING_BUDGET, TWO_BROTHERS_MCP_CONFIG,",
      style,
    ),
    paintHelpLine(
      "  TWO_BROTHERS_BUDGET_MAX_TOKENS, TWO_BROTHERS_BUDGET_MAX_COST_NANO_USD,",
      style,
    ),
    paintHelpLine(
      "  TWO_BROTHERS_PLUGINS_DIR, TWO_BROTHERS_SKILLS_DIR, TWO_BROTHERS_COMMANDS_DIR,",
      style,
    ),
    paintHelpLine(
      "  TWO_BROTHERS_STREAM_TOKENS, TWO_BROTHERS_APPROVAL_MODE.",
      style,
    ),
    "",
    paintInline(
      "Run 'two-brothers help <command>' for one command's flags and examples,",
      style,
    ),
    paintInline(
      "or 'two-brothers help --all' for the full flag and environment reference.",
      style,
    ),
  );
  return lines.join("\n");
}

/**
 * The short usage block printed to stdout for an unknown command. The legacy
 * contract (`tests/cli.test.ts`) expects `two-brothers run "<task>"` on stdout
 * while the diagnostics belong on stderr — keep this brief instead of dumping
 * the whole help screen.
 */
export function renderBriefUsage(style: CliStyle = plainCliStyle): string {
  return [
    style.paint("strong", "Two Brothers: a senior (arbiter) and a junior (advisor/executor)."),
    "",
    style.paint("strong", "Usage:"),
    "  " +
      paintInvocation('two-brothers run "<task>" [flags]', style) +
      style.paint("muted", "   one cooperation cycle: task -> decision"),
    "",
    paintInline("Run 'two-brothers help' for the command list.", style),
  ].join("\n");
}

/** One environment variable and the flag it mirrors. */
export interface EnvironmentHelp {
  variable: string;
  flag: string;
  /** Optional extra note (`per-role`, `boolean`, ...). */
  note?: string;
}

/** `help --all` environment table. Keep in sync with `config.ts`/`docs`. */
export const ENVIRONMENT: readonly EnvironmentHelp[] = [
  { variable: "TWO_BROTHERS_PROVIDER", flag: "--provider" },
  { variable: "TWO_BROTHERS_BASE_URL", flag: "--base-url" },
  { variable: "TWO_BROTHERS_API_KEY", flag: "--api-key" },
  { variable: "TWO_BROTHERS_SENIOR_BASE_URL", flag: "--senior-base-url" },
  { variable: "TWO_BROTHERS_SENIOR_API_KEY", flag: "--senior-api-key" },
  { variable: "TWO_BROTHERS_JUNIOR_BASE_URL", flag: "--junior-base-url" },
  { variable: "TWO_BROTHERS_JUNIOR_API_KEY", flag: "--junior-api-key" },
  { variable: "TWO_BROTHERS_SENIOR_MODEL", flag: "--senior-model" },
  { variable: "TWO_BROTHERS_JUNIOR_MODEL", flag: "--junior-model" },
  { variable: "TWO_BROTHERS_PROVIDER_KIND", flag: "--provider-kind" },
  { variable: "TWO_BROTHERS_SENIOR_KIND", flag: "--senior-kind" },
  { variable: "TWO_BROTHERS_JUNIOR_KIND", flag: "--junior-kind" },
  { variable: "TWO_BROTHERS_SENIOR_SYSTEM", flag: "--senior-system" },
  { variable: "TWO_BROTHERS_JUNIOR_SYSTEM", flag: "--junior-system" },
  { variable: "TWO_BROTHERS_MAX_ROUNDS", flag: "--max-rounds" },
  { variable: "TWO_BROTHERS_TEMPERATURE", flag: "--temperature" },
  { variable: "TWO_BROTHERS_TIMEOUT", flag: "--timeout" },
  { variable: "TWO_BROTHERS_RETRIES", flag: "--retries" },
  { variable: "TWO_BROTHERS_MODE", flag: "--mode" },
  { variable: "TWO_BROTHERS_ACCEPT_COMMAND", flag: "--accept-command" },
  { variable: "TWO_BROTHERS_ACCEPT_TIMEOUT_MS", flag: "--accept-timeout-ms" },
  { variable: "TWO_BROTHERS_ACCEPT_REQUIRED", flag: "--accept-required", note: "boolean" },
  { variable: "TWO_BROTHERS_VERBOSE", flag: "--verbose", note: "boolean" },
  { variable: "TWO_BROTHERS_JSON", flag: "--json", note: "boolean" },
  { variable: "TWO_BROTHERS_SESSION_FILE", flag: "--session-file" },
  { variable: "TWO_BROTHERS_RESUME", flag: "--resume", note: "boolean" },
  { variable: "TWO_BROTHERS_COMPACT", flag: "--compact", note: "boolean" },
  { variable: "TWO_BROTHERS_COMPACT_THRESHOLD", flag: "--compact-threshold" },
  {
    variable: "TWO_BROTHERS_COMPACT_THRESHOLD_TOKENS",
    flag: "--compact-threshold-tokens",
  },
  { variable: "TWO_BROTHERS_CONTEXT_WINDOW", flag: "--context-window" },
  { variable: "TWO_BROTHERS_COMPACT_KEEP_RECENT", flag: "--compact-keep-recent" },
  { variable: "TWO_BROTHERS_MAX_TOKENS", flag: "--max-tokens" },
  {
    variable: "TWO_BROTHERS_BUDGET_MAX_TOKENS",
    flag: "--budget-max-tokens",
    note: "run/chat/tui/serve/config",
  },
  {
    variable: "TWO_BROTHERS_BUDGET_MAX_COST_NANO_USD",
    flag: "--budget-max-cost-nano-usd",
    note: "run/chat/tui/serve/config",
  },
  { variable: "TWO_BROTHERS_THINKING_BUDGET", flag: "--thinking-budget" },
  {
    variable: "TWO_BROTHERS_SENIOR_MAX_TOKENS",
    flag: "--max-tokens",
    note: "per-role override",
  },
  {
    variable: "TWO_BROTHERS_JUNIOR_MAX_TOKENS",
    flag: "--max-tokens",
    note: "per-role override",
  },
  { variable: "TWO_BROTHERS_MCP_CONFIG", flag: "--mcp-config" },
  { variable: "TWO_BROTHERS_PLUGINS_DIR", flag: "--plugins-dir" },
  { variable: "TWO_BROTHERS_SKILLS_DIR", flag: "--skills-dir" },
  { variable: "TWO_BROTHERS_COMMANDS_DIR", flag: "--commands-dir" },
  { variable: "TWO_BROTHERS_STREAM_TOKENS", flag: "--stream-tokens", note: "boolean" },
  { variable: "TWO_BROTHERS_APPROVAL_MODE", flag: "--approval-mode" },
  { variable: "TWO_BROTHERS_TUI_KEYS_FILE", flag: "--keys-file", note: "tui" },
  { variable: "TWO_BROTHERS_TUI_KEYS_WATCH", flag: "--keys-watch", note: "boolean, tui" },
  { variable: "TWO_BROTHERS_TUI_MOUSE", flag: "--mouse", note: "boolean, tui" },
  { variable: "TWO_BROTHERS_WORKERS", flag: "--workers", note: "serve" },
];

/**
 * `two-brothers help --all`: the complete command/flag/environment reference.
 * Every command's block, then the environment table and the return codes.
 */
export function renderFullHelp(
  style: CliStyle = plainCliStyle,
  width: number = terminalWidth(),
): string {
  const lines: string[] = [
    style.paint("strong", "Two Brothers CLI — full reference."),
    "",
    style.paint("strong", "Global invocations:"),
    paintExampleLine(
      "  two-brothers --version, -v        print the @two-brothers/harness version",
      style,
    ),
    paintExampleLine(
      "  two-brothers help [command]       this reference, one command, or the overview",
      style,
    ),
    paintExampleLine(
      "  two-brothers                      an interactive terminal opens the TUI;",
      style,
    ),
    paintExampleLine(
      "                                    piped stdin prints the overview",
      style,
    ),
    "",
  ];
  for (const name of COMMAND_ORDER) {
    const spec = COMMAND_TABLE[name];
    if (spec === undefined) continue;
    lines.push(
      `${style.paint("accent", spec.name)} — ${style.paint("muted", spec.summary)}`,
      "",
    );
    lines.push(
      ...commandHelpBody(spec, style, width).map((line) => (line ? `  ${line}` : "")),
    );
    lines.push("");
  }
  lines.push(
    style.paint("strong", "Environment variables (CLI flags win; env vars pin the value):"),
  );
  const variableWidth = Math.min(
    helpColumns(width).variable,
    Math.max(2, ...ENVIRONMENT.map((entry) => entry.variable.length)),
  );
  for (const entry of ENVIRONMENT) {
    const note = entry.note ? `  (${entry.note})` : "";
    lines.push(
      `  ${style.paint("accent", entry.variable.padEnd(variableWidth))}  ` +
        `${style.paint("accent", entry.flag)}${style.paint("dim", note)}`,
    );
  }
  lines.push(
    "",
    style.paint("strong", "Return codes:"),
    paintHelpLine("  0  success (including doctor with no failing check)", style),
    paintHelpLine(
      "  1  run error (the errors array is non-empty in --mode json) / selftest FAIL /",
      style,
    ),
    paintHelpLine("     doctor found a failing check", style),
    paintHelpLine(
      "  2  usage error: unknown command or option, missing task, shell or argument",
      style,
    ),
    "",
  );
  return lines.join("\n");
}

// --------------------------------------------------------------------------- //
// suggestions
// --------------------------------------------------------------------------- //

/** Levenshtein edit distance (no transposition shortcut: distance ≤ 2 is the
 * documented command-suggestion threshold). */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + cost,
      );
    }
    previous = current;
  }
  return previous[b.length];
}

/**
 * Did-you-mean suggestion for an unknown command: the closest known command
 * within edit distance 2 (ties keep the first command in display order), or
 * `null`.
 */
export function suggestCommand(unknown: string): string | null {
  const target = unknown.trim().toLowerCase();
  if (!target) return null;
  let best: { name: string; distance: number } | null = null;
  for (const name of COMMAND_ORDER) {
    const distance = editDistance(target, name);
    if (distance > 2) continue;
    if (best === null || distance < best.distance) best = { name, distance };
  }
  return best?.name ?? null;
}

/**
 * Nearest-flag suggestion for an unknown option. Compares the bare names
 * (leading dashes stripped), accepts a transposition/typo within edit
 * distance 2, and treats a prefix of a known flag as a near match (so
 * `--prov` suggests `--provider`).
 */
export function suggestFlag(unknown: string, candidates: readonly string[]): string | null {
  const target = unknown.replace(/^-+/, "").toLowerCase();
  if (!target) return null;
  let best: { flag: string; distance: number } | null = null;
  for (const candidate of candidates) {
    const name = candidate.replace(/^-+/, "").toLowerCase();
    if (!name) continue;
    let distance = editDistance(target, name);
    const prefix = name.startsWith(target) || target.startsWith(name);
    if (prefix && Math.min(name.length, target.length) >= 2) distance = Math.min(distance, 1);
    if (distance > 2) continue;
    if (best === null || distance < best.distance || (distance === best.distance && candidate < best.flag)) {
      best = { flag: candidate, distance };
    }
  }
  return best?.flag ?? null;
}

/** Every flag name a command's `parseArgs` accepts, as `--flag` strings (plus
 * short aliases), for unknown-option suggestions and shell completions. */
export function flagCandidatesForCommand(commandName: string): string[] {
  const spec = COMMAND_TABLE[commandName];
  const names = new Set<string>(spec?.acceptedFlags ?? spec?.flags ?? []);
  // Every command accepts `--help` / `-h`, even when its displayed flag list
  // is a subset of the shared table (run/chat/tui/serve declare shared
  // `acceptedFlags` without repeating `help`).
  names.add("help");
  const out: string[] = [];
  for (const name of names) {
    const flag = FLAGS[name];
    out.push(`--${name}`);
    for (const alias of flag?.aliases ?? []) out.push(`-${alias}`);
  }
  return out;
}

/** All long flag names known to the CLI (`--flag` form), sorted. */
export function allFlagNames(): string[] {
  return Object.keys(FLAGS)
    .sort()
    .map((name) => `--${name}`);
}
