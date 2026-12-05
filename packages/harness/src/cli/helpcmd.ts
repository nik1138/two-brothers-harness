/**
 * `two-brothers help` command.
 *
 * Extracted as a small BE-R5 slice.
 */
import { commandHelp, renderFullHelp } from "../clihelp.ts";
import { plainCliStyle, type CliStyle } from "../clistyle.ts";
import {
  HELP_OPTIONS,
  isHelpRequested,
  parseCommandArgs,
  printHelp,
  reportUnknownCommand,
  type CliIO,
} from "./args.ts";
import { commandHelpFor, resolveTuiKeyCommandsForCli } from "./tui_keys.ts";

export function doHelp(
  argv: string[],
  io: CliIO,
  style: CliStyle = plainCliStyle,
): number {
  const parsed = parseCommandArgs(
    argv,
    { all: { type: "boolean" as const, default: false }, ...HELP_OPTIONS },
    "help",
    io,
    true,
  );
  if (parsed === null) return 2;
  const { values, positionals } = parsed;
  if (values.all === true) {
    io.log(renderFullHelp(style));
    return 0;
  }
  if (isHelpRequested(values)) {
    printHelp(io, style);
    return 0;
  }
  const target = positionals[0];
  if (target === undefined) {
    printHelp(io, style);
    return 0;
  }
  if (positionals.length > 1) {
    io.error(`[error] unexpected argument: ${positionals.slice(1).join(" ")}`);
    io.error("Usage: two-brothers help [command]");
    io.error("Run 'two-brothers help --help'.");
    return 2;
  }
  if (commandHelp(target) === undefined) return reportUnknownCommand(target, io, style);
  if (target === "tui") {
    // `help tui` has no `--keys-file` flag context, so it resolves the same
    // env/default precedence `tui --help` uses when no flag is passed: an
    // invalid/unreadable configured file prints the same one-line diagnostic
    // and falls back to the default chords (a missing default file is silent).
    const resolved = resolveTuiKeyCommandsForCli({});
    if (resolved.diagnostics.length > 0) {
      io.error(`[tui keys] ${resolved.diagnostics.join("; ")}`);
    }
    io.log(commandHelpFor(target, style, resolved.commands));
    io.log("");
    io.log(
      'note: this key guide uses the env/default TUI keys file (TWO_BROTHERS_TUI_KEYS_FILE ' +
        'or ~/.two-brothers/tui-keys.json); run "two-brothers tui --help --keys-file <path>" ' +
        "to show a flag-selected file.",
    );
    return 0;
  }
  io.log(commandHelpFor(target, style));
  return 0;
}
