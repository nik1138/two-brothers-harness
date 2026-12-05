/**
 * `two-brothers selftest` command.
 *
 * Extracted as a small BE-R5 slice.
 */
import { renderCommandHelp } from "../clihelp.ts";
import { plainCliStyle, type CliStyle } from "../clistyle.ts";
import { selftest } from "../selftest.ts";
import {
  HELP_OPTIONS,
  isHelpRequested,
  parseCommandArgs,
  type CliIO,
} from "./args.ts";

/** `two-brothers selftest [--help]`: the offline protocol/provider gate. */
export async function doSelftest(
  argv: string[],
  io: CliIO,
  style: CliStyle = plainCliStyle,
): Promise<number> {
  const parsed = parseCommandArgs(argv, HELP_OPTIONS, "selftest", io);
  if (parsed === null) return 2;
  if (isHelpRequested(parsed.values)) {
    io.log(renderCommandHelp("selftest", style));
    return 0;
  }
  return selftest();
}
