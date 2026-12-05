/**
 * `two-brothers support` command.
 *
 * Extracted as a small BE-R5 slice.
 */
import type { ParseArgsOptionsConfig } from "node:util";

import { commandUsage, renderCommandHelp } from "../clihelp.ts";
import { plainCliStyle, type CliStyle } from "../clistyle.ts";
import { defaultSessionsDir } from "../datadir.ts";
import { formatSupportBundleResult, writeSupportBundle } from "../supportbundle.ts";
import {
  HELP_OPTIONS,
  isHelpRequested,
  parseCommandArgs,
  type CliIO,
} from "./args.ts";

const SUPPORT_OPTIONS = {
  "sessions-dir": { type: "string" as const },
  out: { type: "string" as const },
  force: { type: "boolean" as const, default: false },
  json: { type: "boolean" as const, default: false },
  ...HELP_OPTIONS,
} satisfies ParseArgsOptionsConfig;

export async function doSupport(
  argv: string[],
  io: CliIO,
  style: CliStyle = plainCliStyle,
): Promise<number> {
  const parsed = parseCommandArgs(argv, SUPPORT_OPTIONS, "support", io);
  if (parsed === null) return 2;
  const { values } = parsed;
  if (isHelpRequested(values)) {
    io.log(renderCommandHelp("support", style));
    return 0;
  }
  const sessionsDir =
    typeof values["sessions-dir"] === "string" && values["sessions-dir"].trim()
      ? values["sessions-dir"].trim()
      : defaultSessionsDir(process.cwd());
  const out = typeof values.out === "string" ? values.out : undefined;
  const force = values.force === true;
  try {
    const result = await writeSupportBundle({
      cwd: process.cwd(),
      sessionsDir,
      ...(out !== undefined ? { out } : {}),
      force,
    });
    if (values.json === true) {
      io.log(JSON.stringify({ path: result.path, bytes: result.bytes }));
      return 0;
    }
    for (const line of formatSupportBundleResult(result, style)) io.log(line);
    return 0;
  } catch (exc) {
    io.error(`[error] ${exc instanceof Error ? exc.message : String(exc)}`);
    io.error(`Usage: ${commandUsage("support")}`);
    return 2;
  }
}
