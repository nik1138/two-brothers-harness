/**
 * `--dry-run` plan: resolved config/tools/session without provider calls.
 *
 * Extracted as a BE-R5 slice.
 */
import * as fs from "node:fs";
import * as os from "node:os";

import { discoverCommands } from "../commands.ts";
import { validateRunConfig, type Config } from "../config.ts";
import { buildConfigView, sourceLabel, type ConfigView } from "../configview.ts";
import { defaultSessionsDir } from "../datadir.ts";
import { loadMcpToolSpecs } from "../mcp.ts";
import { discoverSkills } from "../skills.ts";
import {
  commandsRootsForCli,
  mcpConfigFromValues,
  pluginsDirForCli,
  resolveOutputMode,
  skillsRootsForCli,
  type CliIO,
} from "./args.ts";
import { PLUGIN_FILE_NAME } from "./pluginscmd.ts";
import { cliEndpoints } from "./run_common.ts";
import type { ResolvedTask } from "./run_input.ts";

interface DryRunSession {
  file: string | null;
  mode: "none" | "new" | "resume" | "exists";
  note: string;
}

interface DryRunTools {
  plugins: { dir: string; present: boolean; files: number };
  skills: { roots: string[]; count: number };
  commands: { roots: string[]; count: number };
  mcp: {
    configured: boolean;
    file: string | null;
    present: boolean;
    servers: number;
    error: string | null;
  };
}

/** The `--dry-run --json` object (one stable shape; `config` is the config view). */
interface DryRunPlan {
  dryRun: true;
  command: "run" | "chat";
  task: string | null;
  taskSource: "argument" | "stdin" | "file" | null;
  session: DryRunSession;
  tools: DryRunTools;
  problems: string[];
  config: ConfigView;
}

/**
 * Plugin-file count for the plan. Mirrors `PLUGIN_FILE_RE` in `plugins.ts`
 * (kept local: a dry run must not import/execute plugin modules, so this is
 * a filesystem glance, not a plugin load).
 */

function planPlugins(dir: string): DryRunTools["plugins"] {
  let present = false;
  let files = 0;
  try {
    present = fs.statSync(dir).isDirectory();
  } catch {
    present = false;
  }
  if (present) {
    try {
      files = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && PLUGIN_FILE_NAME.test(entry.name)).length;
    } catch {
      files = 0;
    }
  }
  return { dir, present, files };
}

/** MCP config presence/server count; never spawns a server. */
function planMcp(values: Record<string, any>): DryRunTools["mcp"] {
  const file = mcpConfigFromValues(values) ?? "";
  if (!file) {
    return { configured: false, file: null, present: false, servers: 0, error: null };
  }
  if (!fs.existsSync(file)) {
    return {
      configured: true,
      file,
      present: false,
      servers: 0,
      error: `MCP config not found: ${file}`,
    };
  }
  try {
    const specs = loadMcpToolSpecs(file);
    return {
      configured: true,
      file,
      present: true,
      servers: Object.keys(specs).length,
      error: null,
    };
  } catch (exc) {
    return {
      configured: true,
      file,
      present: true,
      servers: 0,
      error: exc instanceof Error ? exc.message : String(exc),
    };
  }
}

function planTools(values: Record<string, any>): DryRunTools {
  const skillRoots = skillsRootsForCli(values);
  const commandRoots = commandsRootsForCli(values);
  return {
    plugins: planPlugins(pluginsDirForCli(values)),
    skills: { roots: skillRoots, count: discoverSkills(skillRoots).skills.length },
    commands: {
      roots: commandRoots,
      count: discoverCommands(commandRoots).commands.length,
    },
    mcp: planMcp(values),
  };
}

/** Session-file plan: existence is read, never opened/written. */
function planSession(cfg: Config): DryRunSession {
  if (!cfg.sessionFile) {
    return {
      file: null,
      mode: "none",
      note: "no --session-file; the session stays in memory",
    };
  }
  const exists = fs.existsSync(cfg.sessionFile);
  if (cfg.resume) {
    return exists
      ? {
          file: cfg.sessionFile,
          mode: "resume",
          note: "would resume this session file",
        }
      : {
          file: cfg.sessionFile,
          mode: "new",
          note: "no file to resume; a real run warns and starts a new session",
        };
  }
  return exists
    ? {
        file: cfg.sessionFile,
        mode: "exists",
        note: "file exists; a real run exits 1 unless --resume is passed",
      }
    : {
        file: cfg.sessionFile,
        mode: "new",
        note: "would be created on the first envelope",
      };
}

/** Provider-config gaps a real run would fail on (reported, never fatal here). */
function planProblems(cfg: Config): string[] {
  try {
    validateRunConfig(cfg, cliEndpoints(cfg));
    return [];
  } catch (exc) {
    return [exc instanceof Error ? exc.message : String(exc)];
  }
}

function buildDryRunPlan(
  command: "run" | "chat",
  cfg: Config,
  values: Record<string, any>,
  task: ResolvedTask | undefined,
): DryRunPlan {
  const sessionsDir =
    typeof values["sessions-dir"] === "string" && values["sessions-dir"].trim()
      ? values["sessions-dir"].trim()
      : defaultSessionsDir(process.cwd());
  return {
    dryRun: true,
    command,
    task: task?.task ?? null,
    taskSource: task?.source ?? null,
    session: planSession(cfg),
    tools: planTools(values),
    problems: planProblems(cfg),
    config: buildConfigView({
      config: cfg,
      env: process.env,
      flags: values,
      cwd: process.cwd(),
      homeDir: os.homedir(),
      sessionsDir,
    }),
  };
}

/** Human plan text; the first line is the dry-run contract (asserted by tests). */
function renderDryRunPlan(plan: DryRunPlan): string[] {
  const { config } = plan;
  const lines: string[] = [
    "dry run — no model calls, no session written",
    `command: ${plan.command}`,
  ];
  if (plan.task !== null) {
    lines.push(`task: ${plan.task}`);
    lines.push(`task source: ${plan.taskSource}`);
  }
  lines.push(
    `mode: ${config.mode} (${sourceLabel(config.modeSource)})`,
    `provider: ${config.provider} (${sourceLabel(config.providerSource)})`,
    "roles:",
  );
  for (const role of ["senior", "junior"] as const) {
    const entry = config.roles[role];
    lines.push(
      `  ${role}: provider=${entry.provider} kind=${entry.kind} ` +
        `base-url=${entry.baseUrl || "(unset)"} model=${entry.model || "(unset)"} ` +
        `api-key=${entry.apiKey}`,
    );
  }
  const session = plan.session;
  lines.push(
    session.file === null
      ? `session: (none) — ${session.note}`
      : `session: ${session.file} (${session.mode}) — ${session.note}`,
  );
  lines.push(
    "tools:",
    `  plugins: ${plan.tools.plugins.dir} ` +
      `(${
        plan.tools.plugins.present
          ? `${plan.tools.plugins.files} plugin file(s); not loaded in a dry run`
          : "missing"
      })`,
    `  skills: ${plan.tools.skills.count} discovered from ` +
      `${plan.tools.skills.roots.join(", ")}`,
    `  commands: ${plan.tools.commands.count} discovered from ` +
      `${plan.tools.commands.roots.join(", ")}`,
  );
  const mcp = plan.tools.mcp;
  lines.push(
    !mcp.configured
      ? "  mcp: not configured"
      : `  mcp: ${mcp.file} ` +
          `(${mcp.present ? `${mcp.servers} server(s) configured` : "missing"})` +
          `${mcp.error ? ` — ${mcp.error}` : ""}`,
  );
  lines.push(
    `compaction: ${config.compaction.mode}` +
      `${config.compaction.force ? " (forced once)" : ""} — ` +
      `chars=${config.compaction.thresholdChars}, ` +
      `tokens=${config.compaction.thresholdTokens}, ` +
      `context-window=${config.compaction.contextWindow}, ` +
      `keep-recent=${config.compaction.keepRecentChars} chars, ` +
      `reserve=${config.compaction.reserveChars} chars/` +
      `${config.compaction.reserveTokens} tokens`,
  );
  lines.push(
    `whole-run budget: max-tokens=${config.runBudget.max_tokens.effective ?? "(unset)"} ` +
      `(source ${config.runBudget.max_tokens.source}), ` +
      `max-cost-nano-usd=${config.runBudget.max_cost_nano_usd.effective ?? "(unset)"} ` +
      `(source ${config.runBudget.max_cost_nano_usd.source})`,
    `limits: max-tokens=${config.limits.maxTokens ?? "(unset)"} ` +
      `retries=${config.limits.retries} timeout=${config.limits.timeoutSeconds}s`,
  );
  if (plan.problems.length === 0) {
    lines.push("problems: none");
  } else {
    lines.push("problems:");
    for (const problem of plan.problems) lines.push(`  - ${problem}`);
  }
  return lines;
}

/** `--dry-run` (+ `--json` in its JSON mode) for run/chat: exit 0, no writes. */
export function printDryRun(
  command: "run" | "chat",
  cfg: Config,
  values: Record<string, any>,
  io: CliIO,
  task: ResolvedTask | undefined,
): number {
  const plan = buildDryRunPlan(command, cfg, values, task);
  if (resolveOutputMode(values, cfg.jsonOut) === "json") {
    io.log(JSON.stringify(plan));
    return 0;
  }
  for (const line of renderDryRunPlan(plan)) io.log(line);
  return 0;
}

