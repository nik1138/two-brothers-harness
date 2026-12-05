/**
 * CLI TUI key-file helpers.
 *
 * Extracted as part of BE-R5 to keep command modules small and avoid cycles.
 */
import * as os from "node:os";
import * as path from "node:path";

import { renderCommandHelp } from "../clihelp.ts";
import { plainCliStyle, type CliStyle } from "../clistyle.ts";
import type { CliIO } from "./args.ts";
import {
  defaultTuiKeysPath,
  loadTuiKeyCommands,
  type TuiKeysLoadState,
  type TuiKeysOrigin,
  type TuiKeysSource,
} from "../tui/keyoverrides.ts";
import { tuiHelpLines, TUI_COMMANDS, type TuiCommand } from "../tui/keymap.ts";

export function envFlag(env: NodeJS.ProcessEnv, name: string): boolean {
  const raw = (env[name] ?? "").trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes" || raw === "on";
}

/** Resolved TUI keys-file choice (`--keys-file` > env > default path). */
export interface CliTuiKeysFile {
  path: string;
  /** Where the path came from (`help tui`/`/keys show` report this honestly). */
  origin: TuiKeysOrigin;
  /** The operator named the path (flag or env), so a missing file is reported. */
  explicit: boolean;
}

/**
 * The TUI keys file for one invocation: `--keys-file` > the pinned
 * `TWO_BROTHERS_TUI_KEYS_FILE` environment variable > the default
 * `~/.two-brothers/tui-keys.json`. Flag and env are pinned like every other
 * `TWO_BROTHERS_*` value — never persisted.
 */
export function tuiKeysFileForCli(
  values: Record<string, any>,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): CliTuiKeysFile {
  const flag = typeof values["keys-file"] === "string" ? values["keys-file"].trim() : "";
  if (flag !== "") return { path: path.resolve(flag), origin: "flag", explicit: true };
  const envFile = (env.TWO_BROTHERS_TUI_KEYS_FILE ?? "").trim();
  if (envFile !== "") return { path: path.resolve(envFile), origin: "env", explicit: true };
  return { path: defaultTuiKeysPath(home), origin: "default", explicit: false };
}

/**
 * Opt-in keys-file watching for the TUI: `tui --keys-watch` or the pinned
 * `TWO_BROTHERS_TUI_KEYS_WATCH` environment variable (`1`/`true`/`yes`/`on`,
 * the usual boolean convention). Pinned like every other env value — never
 * persisted; off by default, so an invocation without either behaves exactly
 * like the on-demand-only TUI.
 */
export function tuiKeysWatchForCli(
  values: Record<string, any>,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return values["keys-watch"] === true || envFlag(env, "TWO_BROTHERS_TUI_KEYS_WATCH");
}

/**
 * Opt-in SGR mouse reporting + wheel scrolling for the TUI: `tui --mouse` or
 * the pinned `TWO_BROTHERS_TUI_MOUSE` environment variable. Pinned like every
 * other env value — never persisted; off by default.
 */
export function tuiMouseForCli(
  values: Record<string, any>,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return values.mouse === true || envFlag(env, "TWO_BROTHERS_TUI_MOUSE");
}

/**
 * The effective TUI command table for one invocation. Fail-soft by contract: a
 * missing default file is silent, while an unreadable/invalid file (or an
 * explicitly named one that is absent) yields the default commands plus one
 * honest diagnostic line, never a crash or a half-applied table.
 */
export function resolveTuiKeyCommandsForCli(
  values: Record<string, any>,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
): {
  commands: readonly TuiCommand[];
  diagnostics: readonly string[];
  file: CliTuiKeysFile;
  state: TuiKeysLoadState;
  version: 1 | 2 | null;
} {
  const file = tuiKeysFileForCli(values, env, home);
  const source: TuiKeysSource = { path: file.path, origin: file.origin };
  const loaded = loadTuiKeyCommands(source);
  return {
    commands: loaded.commands,
    diagnostics: loaded.diagnostics,
    file,
    state: loaded.state,
    version: loaded.version,
  };
}


export function commandHelpFor(
  command: string,
  style: CliStyle = plainCliStyle,
  commands: readonly TuiCommand[] = TUI_COMMANDS,
): string {
  const text = renderCommandHelp(command, style);
  if (command !== "tui") return text;
  // tuiHelpLines() already starts with its own "Keys:" heading.
  return `${text}\n\n${tuiHelpLines(commands).join("\n")}`;
}

/** `tui --help`: the clihelp spec plus the generated key guide. */
export function printTuiHelp(
  io: CliIO,
  style: CliStyle = plainCliStyle,
  commands: readonly TuiCommand[] = TUI_COMMANDS,
): void {
  io.log(commandHelpFor("tui", style, commands));
}
