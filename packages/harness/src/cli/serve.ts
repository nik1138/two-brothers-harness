/**
 * `two-brothers serve` command.
 *
 * Extracted as a BE-R5 slice.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { ParseArgsOptionsConfig } from "node:util";

import { commandUsage, renderCommandHelp } from "../clihelp.ts";
import { plainCliStyle, type CliStyle } from "../clistyle.ts";
import { type AcceptanceConfigPatch } from "../acceptance.ts";
import { resolveConfig } from "../config.ts";
import { defaultSessionsDir } from "../datadir.ts";
import {
  APPROVAL_MODES,
  approvalModeWarning,
  normalizeApprovalMode,
  type ApprovalMode,
} from "../permissions.ts";
import { createServer } from "../server.ts";
import {
  APPROVAL_MODE_OPTIONS,
  BOOLEAN_CONFIG_FLAGS,
  HELP_OPTIONS,
  OPTIONS,
  THINKING_BUDGET_OPTIONS,
  acceptancePatchForCli,
  argsToConfigArgs,
  commandsRootsForCli,
  isHelpRequested,
  mcpConfigFromValues,
  parseCommandArgs,
  reportAcceptanceConfigProblem,
  reportRunBudgetCliProblem,
  reportThinkingBudgetProblem,
  runBudgetCliProblem,
  skillsRootsForCli,
  thinkingBudgetProblem,
  type CliIO,
} from "./args.ts";

const SERVE_PORT_MIN = 1;
const SERVE_PORT_MAX = 65535;
const SERVE_WORKERS_MIN = 1;
const SERVE_WORKERS_MAX = 1024;

function parseServeInteger(raw: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : null;
}

function reportServeIntegerProblem(
  label: "port" | "workers",
  raw: string,
  min: number,
  max: number,
  io: CliIO,
): number {
  io.error(`[error] invalid ${label}: ${raw} (use an integer from ${min} to ${max})`);
  io.error(`Usage: ${commandUsage("serve")}`);
  io.error("Run 'two-brothers serve --help'.");
  return 2;
}

export async function doServe(
  argv: string[],
  io: CliIO,
  style: CliStyle = plainCliStyle,
): Promise<number> {
  const parsed = parseCommandArgs(
    argv,
    {
      ...OPTIONS,
      host: { type: "string" as const },
      port: { type: "string" as const },
      workers: { type: "string" as const },
      "spill-retention-days": { type: "string" as const },
      "log-file": { type: "string" as const },
      ...APPROVAL_MODE_OPTIONS,
      ...THINKING_BUDGET_OPTIONS,
      ...HELP_OPTIONS,
    },
    "serve",
    io,
  );
  if (parsed === null) return 2;
  const { values } = parsed;
  if (isHelpRequested(values)) {
    io.log(renderCommandHelp("serve", style));
    return 0;
  }
  const budgetProblem = runBudgetCliProblem(values);
  if (budgetProblem !== null) return reportRunBudgetCliProblem("serve", budgetProblem, io);
  const host = values.host ?? "127.0.0.1";
  const portRaw = String(values.port ?? "8600");
  const port = parseServeInteger(portRaw, SERVE_PORT_MIN, SERVE_PORT_MAX);
  const workersRaw = values.workers !== undefined ? String(values.workers) : undefined;
  let workers: number | undefined;
  if (workersRaw !== undefined) {
    const parsedWorkers = parseServeInteger(workersRaw, SERVE_WORKERS_MIN, SERVE_WORKERS_MAX);
    if (parsedWorkers === null) {
      return reportServeIntegerProblem(
        "workers",
        workersRaw,
        SERVE_WORKERS_MIN,
        SERVE_WORKERS_MAX,
        io,
      );
    }
    workers = parsedWorkers;
  }
  // Opt-in startup retention: absent means no automatic deletion. The value is
  // a positive whole number of days; gc's duration syntax stays a CLI-only
  // convenience for the manual command.
  let spillRetentionDays: number | undefined;
  if (values["spill-retention-days"] !== undefined) {
    const raw = String(values["spill-retention-days"]).trim();
    if (!/^[1-9]\d*$/.test(raw)) {
      io.error(
        `[error] invalid --spill-retention-days: ${String(values["spill-retention-days"])} ` +
          "(use a positive integer number of days)",
      );
      io.error(`Usage: ${commandUsage("serve")}`);
      io.error("Run 'two-brothers serve --help'.");
      return 2;
    }
    const days = Number.parseInt(raw, 10);
    if (!Number.isSafeInteger(days) || !Number.isSafeInteger(days * 86_400_000)) {
      io.error(`[error] invalid --spill-retention-days: ${raw} (number of days is too large)`);
      return 2;
    }
    spillRetentionDays = days;
  }

  let logFile: string | undefined;
  if (values["log-file"] !== undefined) {
    const raw = String(values["log-file"]);
    if (raw.trim() === "") {
      io.error("[error] invalid --log-file: path must not be empty");
      return 2;
    }
    logFile = path.resolve(raw);
    try {
      const st = fs.statSync(logFile, { throwIfNoEntry: false });
      if (st?.isDirectory()) {
        io.error(`[error] invalid --log-file: ${raw} is a directory`);
        return 2;
      }
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      const fd = fs.openSync(logFile, "a");
      fs.closeSync(fd);
    } catch (exc) {
      const detail = exc instanceof Error ? exc.message : String(exc);
      io.error(`[error] invalid --log-file: ${raw} (${detail})`);
      return 2;
    }
  }

  // Pinned approval mode: an explicit --approval-mode (or its env counterpart)
  // pins every run this server starts. The pin is in-memory only and never
  // reaches sessions/settings.json; without either, the persisted
  // approval_policy setting (or the fail-closed `ask`) applies.
  const rawApprovalMode =
    (typeof values["approval-mode"] === "string" && values["approval-mode"].trim()) ||
    (process.env.TWO_BROTHERS_APPROVAL_MODE ?? "").trim();
  let approvalPolicy: ApprovalMode | undefined;
  if (rawApprovalMode) {
    const normalized = normalizeApprovalMode(rawApprovalMode);
    if (normalized === null) {
      io.error(
        `[error] invalid approval mode: ${rawApprovalMode} (use ${APPROVAL_MODES.join("|")})`,
      );
      return 2;
    }
    approvalPolicy = normalized;
    const warning = approvalModeWarning(normalized);
    if (warning !== null) io.error(`[warn] ${warning}`);
  }
  if (port === null) {
    return reportServeIntegerProblem("port", portRaw, SERVE_PORT_MIN, SERVE_PORT_MAX, io);
  }
  const thinkingProblem = thinkingBudgetProblem(values);
  if (thinkingProblem !== null) return reportThinkingBudgetProblem("serve", thinkingProblem, io);
  let acceptancePatch: AcceptanceConfigPatch;
  try {
    acceptancePatch = acceptancePatchForCli(values);
  } catch (exc) {
    return reportAcceptanceConfigProblem("serve", exc, io);
  }
  // Explicit --plugins-dir (or TWO_BROTHERS_PLUGINS_DIR) wins; otherwise the
  // server keeps its module-relative default (`<repo>/plugins`), which is what
  // existing checkouts and tests rely on. Skill roots follow the same
  // convention as run/chat.
  const pluginsDirFlag =
    (typeof values["plugins-dir"] === "string" && values["plugins-dir"].trim()) ||
    (process.env.TWO_BROTHERS_PLUGINS_DIR ?? "").trim();
  // `--mcp-config` > `TWO_BROTHERS_MCP_CONFIG`; the server treats the file as
  // the per-run MCP base (a missing file warns and keeps plugin servers).
  const mcpConfig = mcpConfigFromValues(values);
  const app = createServer({
    // CLI flags (applied per run via the config factory) > env > persisted.
    configFactory: () => resolveConfig(argsToConfigArgs(values, BOOLEAN_CONFIG_FLAGS)),
    sessionsDir:
      typeof values["sessions-dir"] === "string" && values["sessions-dir"].trim()
        ? values["sessions-dir"].trim()
        : defaultSessionsDir(process.cwd()),
    workers: workers !== undefined && Number.isFinite(workers) ? workers : undefined,
    ...(pluginsDirFlag ? { pluginsDir: path.resolve(pluginsDirFlag) } : {}),
    skillsDirs: skillsRootsForCli(values),
    commandsDirs: commandsRootsForCli(values),
    ...(mcpConfig !== undefined ? { mcpConfig } : {}),
    ...(approvalPolicy !== undefined ? { approvalPolicy } : {}),
    acceptance: acceptancePatch,
    ...(spillRetentionDays !== undefined ? { spillRetentionDays } : {}),
    ...(logFile !== undefined ? { logFile } : {}),
  });
  const server = await app.listen(host, port);
  const resolvedSessionsDir =
    typeof values["sessions-dir"] === "string" && values["sessions-dir"].trim()
      ? path.resolve(values["sessions-dir"].trim())
      : defaultSessionsDir(process.cwd());
  io.log(
    `Two Brothers server on http://${host}:${port} ` +
      `(sessions: ${resolvedSessionsDir})`,
  );
  // Serve until interrupted. SIGINT/SIGTERM (and SIGHUP on POSIX) run a
  // graceful shutdown: cooperatively cancel in-flight runs, end SSE
  // connections, close the server — then fall through to the normal
  // exit-code path instead of dying in the signal default. A `close` from any
  // other source (an embedder calling app.close()) resolves the loop the same
  // way.
  const posixSignals = process.platform !== "win32";
  await new Promise<void>((resolve) => {
    let shutdownStarted = false;
    const finish = (): void => {
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
      if (posixSignals) process.off("SIGHUP", onSighup);
      resolve();
    };
    const beginShutdown = (signal: string | null): void => {
      if (shutdownStarted) return;
      shutdownStarted = true;
      if (signal !== null) io.error(`[two-brothers] ${signal} received — shutting down`);
      void shutdownServe(app)
        .catch((exc) => {
          io.error(
            `[two-brothers] shutdown error: ${exc instanceof Error ? exc.message : String(exc)}`,
          );
        })
        .finally(finish);
    };
    const onSigint = (): void => beginShutdown("SIGINT");
    const onSigterm = (): void => beginShutdown("SIGTERM");
    const onSighup = (): void => beginShutdown("SIGHUP");
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    // SIGHUP rides the same idempotent beginShutdown path on POSIX. Windows
    // can emit it on console close but force-terminates ~10 s later; the
    // deliberate omission avoids claiming a cleanup window we cannot keep.
    if (posixSignals) process.on("SIGHUP", onSighup);
    server.on("close", () => beginShutdown(null));
  });
  return 0;
}

/** Grace window for in-flight runs to unwind after a cooperative stop. */
export const SERVE_SHUTDOWN_GRACE_MS = 5_000;

type ServeApp = ReturnType<typeof createServer>;

/**
 * Graceful `serve` shutdown, shared by the CLI signal handlers: stop
 * accepting new requests by closing the HTTP server(s), cooperatively cancel
 * queued/running/waiting runs (a stop resolves pending approvals as deny, so
 * no mutation parks mid-approval), give in-flight runs a bounded grace window
 * to unwind their resources (MCP clients close in the run's finally), and end
 * every SSE connection. Already-flushed session JSONL is never touched —
 * envelopes are written per append, so shutdown loses no recorded history.
 */
export async function shutdownServe(
  app: ServeApp,
  graceMs: number = SERVE_SHUTDOWN_GRACE_MS,
): Promise<void> {
  const runs = app.state.runs;
  const activeStatuses = new Set(["queued", "running", "waiting"]);
  for (const record of runs.list()) {
    if (activeStatuses.has(String(record.status))) {
      runs.stop(String(record.run_id));
    }
  }
  const idleDeadline = Date.now() + graceMs;
  while (Date.now() < idleDeadline) {
    const stillActive = runs
      .list()
      .some((record) => activeStatuses.has(String(record.status)));
    if (!stillActive) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await app.close();
}


