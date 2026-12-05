/**
 * `two-brothers config` command.
 *
 * Extracted as a small BE-R5 slice.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ParseArgsOptionsConfig } from "node:util";

import { commandUsage, renderCommandHelp } from "../clihelp.ts";
import { plainCliStyle, type CliStyle } from "../clistyle.ts";
import { resolveConfig } from "../config.ts";
import { buildConfigView, renderConfigView } from "../configview.ts";
import { defaultSessionsDir } from "../datadir.ts";
import { mergeSeedPresets } from "../presets.ts";
import { SettingsStore } from "../settings_store.ts";
import {
  argsToConfigArgs,
  HELP_OPTIONS,
  isHelpRequested,
  parseCommandArgs,
  reportRunBudgetCliProblem,
  runBudgetCliProblem,
  type CliIO,
} from "./args.ts";

const CONFIG_OPTIONS = {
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
  "max-tokens": { type: "string" as const },
  "budget-max-tokens": { type: "string" as const },
  "budget-max-cost-nano-usd": { type: "string" as const },
  retries: { type: "string" as const },
  timeout: { type: "string" as const },
  mode: { type: "string" as const },
  "sessions-dir": { type: "string" as const },
  json: { type: "boolean" as const, default: false },
  ...HELP_OPTIONS,
} satisfies ParseArgsOptionsConfig;

export function doConfig(
  argv: string[],
  io: CliIO,
  style: CliStyle = plainCliStyle,
  booleanConfigFlags: ReadonlySet<string> = new Set(),
): number {
  const parsed = parseCommandArgs(argv, CONFIG_OPTIONS, "config", io);
  if (parsed === null) return 2;
  const { values } = parsed;
  if (isHelpRequested(values)) {
    io.log(renderCommandHelp("config", style));
    return 0;
  }
  const budgetProblem = runBudgetCliProblem(values);
  if (budgetProblem !== null) return reportRunBudgetCliProblem("config", budgetProblem, io);
  let cfg: ReturnType<typeof resolveConfig>;
  try {
    cfg = resolveConfig(argsToConfigArgs(values, booleanConfigFlags));
  } catch (exc) {
    io.error(`[error] ${exc instanceof Error ? exc.message : String(exc)}`);
    io.error(`Usage: ${commandUsage("config")}`);
    io.error("Run 'two-brothers config --help'.");
    return 2;
  }
  const sessionsDir =
    typeof values["sessions-dir"] === "string" && values["sessions-dir"].trim()
      ? values["sessions-dir"].trim()
      : defaultSessionsDir(process.cwd());
  const store = new SettingsStore(path.join(sessionsDir, "settings.json"));
  const view = buildConfigView({
    config: cfg,
    env: process.env,
    settings: store.read(),
    runBudget: store.readRunBudget(),
    flags: values,
    presets: mergeSeedPresets(store.readProviders()),
    cwd: process.cwd(),
    homeDir: os.homedir(),
    sessionsDir,
    settingsFile: store.filePath,
    settingsPresent: fs.existsSync(store.filePath),
  });
  if (values.json === true) {
    io.log(JSON.stringify(view));
    return 0;
  }
  for (const line of renderConfigView(view)) io.log(line);
  return 0;
}
