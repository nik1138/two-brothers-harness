/**
 * `two-brothers completions <bash|zsh|fish|powershell>` command.
 *
 * Extracted as a small BE-R5 slice: pure command handler with explicit deps.
 */
import {
  allFlagNames,
  commandHelp,
  commandNames,
  commandUsage,
  flagCandidatesForCommand,
  renderCommandHelp,
} from "../clihelp.ts";
import { plainCliStyle, type CliStyle } from "../clistyle.ts";
import {
  COMPLETION_SHELLS,
  generateCompletions,
  type CompletionShell,
  type CompletionSpec,
} from "../completions.ts";
import {
  HELP_OPTIONS,
  isHelpRequested,
  parseCommandArgs,
  type CliIO,
} from "./args.ts";

function completionSpec(): CompletionSpec {
  return {
    program: "two-brothers",
    commands: commandNames().map((name) => {
      const help = commandHelp(name);
      return {
        name,
        ...(help ? { description: help.summary } : {}),
        flags: flagCandidatesForCommand(name),
      };
    }),
    globalFlags: allFlagNames(),
  };
}

/**
 * Print the generated shell-completion script on stdout. A missing or unknown
 * shell is a usage error (exit 2).
 */
export function doCompletions(
  argv: string[],
  io: CliIO,
  style: CliStyle = plainCliStyle,
): number {
  const parsed = parseCommandArgs(argv, HELP_OPTIONS, "completions", io, true);
  if (parsed === null) return 2;
  const { values, positionals } = parsed;
  if (isHelpRequested(values)) {
    io.log(renderCommandHelp("completions", style));
    return 0;
  }
  if (positionals.length > 1) {
    io.error(`[error] unexpected argument: ${positionals.slice(1).join(" ")}`);
    io.error(`Usage: ${commandUsage("completions")}`);
    io.error("Run 'two-brothers completions --help'.");
    return 2;
  }
  const shell = (positionals[0] ?? "").trim().toLowerCase();
  if (!shell) {
    io.error(`[error] no shell given: completions <${COMPLETION_SHELLS.join("|")}>`);
    io.error(`Usage: ${commandUsage("completions")}`);
    io.error("Run 'two-brothers completions --help'.");
    return 2;
  }
  if (!(COMPLETION_SHELLS as readonly string[]).includes(shell)) {
    io.error(
      `[error] unknown shell: ${shell} (choose one of ${COMPLETION_SHELLS.join(", ")})`,
    );
    io.error(`Usage: ${commandUsage("completions")}`);
    io.error("Run 'two-brothers completions --help'.");
    return 2;
  }
  const script = generateCompletions(shell as CompletionShell, completionSpec());
  // the generator returns exactly one trailing newline; `io.log` adds one
  io.log(script.endsWith("\n") ? script.slice(0, -1) : script);
  return 0;
}
