/**
 * `two-brothers doctor` command.
 *
 * Extracted as a small BE-R5 slice.
 */
import * as fs from "node:fs";
import type { ParseArgsOptionsConfig } from "node:util";

import { commandUsage, renderCommandHelp } from "../clihelp.ts";
import { plainCliStyle, type CliStyle } from "../clistyle.ts";
import { resolveConfig } from "../config.ts";
import { defaultSessionsDir } from "../datadir.ts";
import { formatDoctorReport, runDoctor } from "../doctor.ts";
import {
  argsToConfigArgs,
  HELP_OPTIONS,
  isHelpRequested,
  parseCommandArgs,
  type CliIO,
} from "./args.ts";

const DOCTOR_OPTIONS = {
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
  timeout: { type: "string" as const },
  "sessions-dir": { type: "string" as const },
  json: { type: "boolean" as const, default: false },
  ...HELP_OPTIONS,
} satisfies ParseArgsOptionsConfig;

export async function doDoctor(
  argv: string[],
  io: CliIO,
  style: CliStyle = plainCliStyle,
  booleanConfigFlags: ReadonlySet<string> = new Set(),
): Promise<number> {
  const parsed = parseCommandArgs(argv, DOCTOR_OPTIONS, "doctor", io);
  if (parsed === null) return 2;
  const { values } = parsed;
  if (isHelpRequested(values)) {
    io.log(renderCommandHelp("doctor", style));
    return 0;
  }
  let cfg: ReturnType<typeof resolveConfig>;
  try {
    // exactly like run: flags and TWO_BROTHERS_* env vars resolve the config;
    // a bad value (provider, kind, mode) is a usage error, not a crash
    cfg = resolveConfig(argsToConfigArgs(values, booleanConfigFlags));
  } catch (exc) {
    io.error(`[error] ${exc instanceof Error ? exc.message : String(exc)}`);
    io.error(`Usage: ${commandUsage("doctor")}`);
    return 2;
  }
  let timeoutMs: number | undefined;
  if (values.timeout !== undefined) {
    const seconds = Number(values.timeout);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      io.error(`[error] invalid --timeout: ${String(values.timeout)} (use positive seconds)`);
      io.error(`Usage: ${commandUsage("doctor")}`);
      return 2;
    }
    timeoutMs = seconds * 1000;
  }
  const report = await runDoctor({
    config: cfg,
    sessionsDir:
      typeof values["sessions-dir"] === "string" && values["sessions-dir"].trim()
        ? values["sessions-dir"].trim()
        : defaultSessionsDir(process.cwd()),
    cwd: process.cwd(),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
  if (values.json === true) {
    io.log(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  }
  for (const line of formatDoctorReport(report, style)) io.log(line);
  const failed = report.checks.filter((check) => check.status === "fail").length;
  io.log(
    report.ok
      ? style.paint("success", "doctor: ok")
      : style.paint("error", `doctor: ${failed} failed check(s)`),
  );
  return report.ok ? 0 : 1;
}
