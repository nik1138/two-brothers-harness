/**
 * Executable work-acceptance verification.
 *
 * Criteria are opaque operator/model-authored strings: this module never
 * interprets them and never executes them. It only validates the verifier's
 * structured report, bounds persisted evidence, and enforces timeout/abort
 * behavior. The cooperation state machine decides when a deliverable revision
 * is ready for verification.
 */
import { spawn, type ChildProcess } from "node:child_process";

import { sanitizeOutput } from "./output.ts";
import { parseModelOutput } from "./protocol.ts";
import { resolveTaskkillPath } from "./shell.ts";
import type { Workspace } from "./workspace.ts";

export type AcceptanceStatus = "passed" | "failed" | "unverified";
export type AcceptanceUnverifiedCause =
  | "not_configured"
  | "timeout"
  | "cancelled"
  | "incomplete"
  | "input_too_large"
  | "verifier_unverified";

export interface AcceptanceCheck {
  /** Zero-based index into the delegation's acceptance criteria. */
  criterionIndex: number;
  status: AcceptanceStatus;
  /** Bounded, sanitized evidence supplied by the verifier. */
  evidence: string;
}

export interface AcceptanceReport {
  status: AcceptanceStatus;
  checks: AcceptanceCheck[];
  /** Machine-readable explanation for an `unverified` report. */
  cause?: AcceptanceUnverifiedCause;
  reason?: string;
}

/** Bounded additive projection used by runtime events and API run records. */
export interface AcceptanceEventProjection {
  status: AcceptanceStatus;
  criteria_count: number;
  checks: AcceptanceCheck[];
  checks_truncated?: boolean;
  cause?: AcceptanceUnverifiedCause;
  reason?: string;
}

/** Validated public configuration shared by CLI, settings and server requests. */
export interface AcceptanceConfig {
  /** Executable + literal argv; spawned directly, never through a shell. */
  command?: string[];
  /** One invocation's timeout in milliseconds (default 30 s, hard max 5 min). */
  timeoutMs: number;
  /** Fail closed with `unverified` when no command is configured. */
  required: boolean;
}

/** Partial patch: `command: null` clears an inherited command. */
export interface AcceptanceConfigPatch {
  command?: string[] | null;
  timeoutMs?: number;
  required?: boolean;
}

export interface AcceptanceHarnessOptions {
  acceptanceVerifier?: AcceptanceVerifier;
  requireAcceptanceVerification?: boolean;
  acceptanceTimeoutMs?: number;
}

export interface AcceptanceVerifierInput {
  task: string;
  criteria: string[];
  delegation: Record<string, unknown>;
  deliverable: Record<string, unknown>;
  workspace: Workspace | undefined;
  /** Aborted by the operator or by the bounded acceptance timeout. */
  signal: AbortSignal;
}

export type AcceptanceVerifier = (
  input: AcceptanceVerifierInput,
) => AcceptanceReport | Promise<AcceptanceReport>;

/** Default bound for one verifier invocation. */
export const DEFAULT_ACCEPTANCE_TIMEOUT_MS = 30_000;
/** Hard upper bound; an oversized option is clamped rather than overflowing a timer. */
export const MAX_ACCEPTANCE_TIMEOUT_MS = 300_000;
/** Maximum checks copied into one persisted acceptance_completed event. */
export const ACCEPTANCE_EVENT_MAX_CHECKS = 50;
/** Maximum characters retained per check's evidence. */
export const ACCEPTANCE_EVIDENCE_MAX_CHARS = 500;
/** Maximum characters retained for a report reason. */
export const ACCEPTANCE_REASON_MAX_CHARS = 500;
/** Maximum deterministic acceptance lines appended to one review. */
export const ACCEPTANCE_REVIEW_MAX_LINES = 12;
/** Maximum argv entries in a public acceptance command. */
export const ACCEPTANCE_COMMAND_MAX_ARGS = 32;
/** Maximum UTF-16 code units in one argv entry. */
export const ACCEPTANCE_COMMAND_MAX_ARG_CHARS = 4096;
/** Maximum total UTF-8 bytes serialized to verifier stdin. */
export const ACCEPTANCE_STDIN_MAX_BYTES = 1024 * 1024;
/** Maximum verifier stdout buffered before the child is killed. */
export const ACCEPTANCE_STDOUT_MAX_BYTES = 1024 * 1024;
/** Maximum verifier stderr retained in a failure reason. */
export const ACCEPTANCE_STDERR_MAX_BYTES = 64 * 1024;
/** Grace period before a POSIX verifier process group is force-killed. */
const ACCEPTANCE_KILL_GRACE_MS = 500;
/** Maximum wait for verifier pipes to close after cleanup starts. */
const ACCEPTANCE_DRAIN_TIMEOUT_MS = 1_000;
/** Maximum wait for the Windows taskkill tree-termination helper. */
const ACCEPTANCE_TASKKILL_TIMEOUT_MS = 5_000;

const STATUSES: ReadonlySet<string> = new Set(["passed", "failed", "unverified"]);
const UNVERIFIED_CAUSES: ReadonlySet<string> = new Set([
  "not_configured",
  "timeout",
  "cancelled",
  "incomplete",
  "input_too_large",
  "verifier_unverified",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function boundedText(value: string, maxChars: number): string {
  const sanitized = sanitizeOutput(value);
  // boundOutput reserves space for a marker in addition to its content cap;
  // acceptance evidence promises a strict total-character bound instead.
  return sanitized.length <= maxChars ? sanitized : sanitized.slice(0, maxChars - 1) + "…";
}

function oneLine(value: string, maxChars: number): string {
  const collapsed = sanitizeOutput(value).replace(/\s+/g, " ").trim();
  return collapsed.length <= maxChars ? collapsed : collapsed.slice(0, maxChars - 1) + "…";
}

function reportForCriteria(
  criteria: readonly string[],
  status: AcceptanceStatus,
  reason: string,
  cause?: AcceptanceUnverifiedCause,
): AcceptanceReport {
  const boundedReason = boundedText(reason, ACCEPTANCE_REASON_MAX_CHARS);
  return {
    status,
    checks: criteria.map((_, criterionIndex) => ({
      criterionIndex,
      status,
      evidence: boundedReason,
    })),
    ...(status === "unverified" && cause !== undefined ? { cause } : {}),
    reason: boundedReason,
  };
}

/**
 * Normalize an untrusted verifier return value. Every criterion gets exactly
 * one check. Any malformed, missing, duplicate, or unknown check fails the
 * whole report closed, even when the verifier forged a `passed` aggregate.
 */
export function normalizeAcceptanceReport(
  value: unknown,
  criteria: readonly string[],
): AcceptanceReport {
  if (criteria.length === 0) {
    return reportForCriteria(criteria, "failed", "acceptance criteria must be non-empty");
  }
  if (!isRecord(value)) {
    return reportForCriteria(criteria, "failed", "acceptance verifier returned a malformed report");
  }

  const issues: string[] = [];
  const rawStatus = value.status;
  if (typeof rawStatus !== "string" || !STATUSES.has(rawStatus)) {
    issues.push("invalid aggregate status");
  }
  if (value.reason !== undefined && typeof value.reason !== "string") {
    issues.push("invalid report reason");
  }
  const validCause =
    value.cause === undefined ||
    (typeof value.cause === "string" && UNVERIFIED_CAUSES.has(value.cause));
  if (!validCause) issues.push("invalid unverified cause");
  if (value.cause !== undefined && rawStatus !== "unverified") {
    issues.push("cause is only valid for an unverified report");
  }

  const byIndex = new Map<number, AcceptanceCheck>();
  if (!Array.isArray(value.checks)) {
    issues.push("checks must be an array");
  } else {
    for (const rawCheck of value.checks) {
      if (!isRecord(rawCheck)) {
        issues.push("malformed check");
        continue;
      }
      const criterionIndex = rawCheck.criterionIndex;
      if (
        typeof criterionIndex !== "number" ||
        !Number.isInteger(criterionIndex) ||
        criterionIndex < 0 ||
        criterionIndex >= criteria.length
      ) {
        issues.push("unknown or out-of-range criterion index");
        continue;
      }
      if (byIndex.has(criterionIndex)) {
        issues.push(`duplicate check for criterion ${criterionIndex}`);
        continue;
      }
      const status = rawCheck.status;
      const evidence = rawCheck.evidence;
      const validStatus = typeof status === "string" && STATUSES.has(status);
      const validEvidence =
        typeof evidence === "string" && sanitizeOutput(evidence).trim().length > 0;
      if (!validStatus) issues.push(`invalid status for criterion ${criterionIndex}`);
      if (!validEvidence) issues.push(`invalid evidence for criterion ${criterionIndex}`);
      byIndex.set(criterionIndex, {
        criterionIndex,
        status: validStatus ? (status as AcceptanceStatus) : "failed",
        evidence: validEvidence
          ? boundedText(evidence, ACCEPTANCE_EVIDENCE_MAX_CHARS)
          : `invalid acceptance check for criterion ${criterionIndex}`,
      });
    }
  }

  const checks: AcceptanceCheck[] = criteria.map((_, criterionIndex) => {
    const check = byIndex.get(criterionIndex);
    if (check !== undefined) return check;
    issues.push(`missing check for criterion ${criterionIndex}`);
    return {
      criterionIndex,
      status: "failed",
      evidence: `missing acceptance check for criterion ${criterionIndex}`,
    };
  });

  const everyCheckPassed = checks.every((check) => check.status === "passed");
  if (rawStatus === "passed" && !everyCheckPassed) {
    issues.push("passed aggregate requires every check to pass");
  }

  let status: AcceptanceStatus;
  if (issues.length > 0) {
    status = "failed";
  } else if (rawStatus === "passed" && everyCheckPassed) {
    status = "passed";
  } else if (rawStatus === "failed") {
    status = "failed";
  } else {
    status = "unverified";
  }

  const suppliedReason =
    typeof value.reason === "string" && value.reason.trim() !== ""
      ? boundedText(value.reason, ACCEPTANCE_REASON_MAX_CHARS)
      : undefined;
  const reason =
    suppliedReason ??
    (issues.length > 0
      ? boundedText(issues.join("; "), ACCEPTANCE_REASON_MAX_CHARS)
      : status === "passed"
        ? undefined
        : `acceptance ${status}`);
  return {
    status,
    checks,
    ...(status === "unverified"
      ? {
          cause:
            validCause && typeof value.cause === "string"
              ? (value.cause as AcceptanceUnverifiedCause)
              : "verifier_unverified",
        }
      : {}),
    ...(reason !== undefined ? { reason } : {}),
  };
}

/** Resolve a positive, finite timeout and clamp it to the hard upper bound. */
export function resolveAcceptanceTimeoutMs(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_ACCEPTANCE_TIMEOUT_MS;
  }
  return Math.min(MAX_ACCEPTANCE_TIMEOUT_MS, Math.max(1, Math.floor(value)));
}

export interface AcceptanceExecution {
  report: AcceptanceReport;
  /** True only when the operator's run signal caused the unwind. */
  cancelled: boolean;
}

/**
 * Invoke a verifier exactly once with a timeout-composed signal. The race is
 * necessary because a verifier that ignores its signal must still not pin the
 * run forever; the late promise remains handled by Promise.race.
 */
export async function executeAcceptanceVerifier(
  verifier: AcceptanceVerifier | undefined,
  input: Omit<AcceptanceVerifierInput, "signal">,
  timeoutMs: number,
  parentSignal?: AbortSignal,
): Promise<AcceptanceExecution> {
  // Snapshot operator criteria before crossing the callback boundary. A
  // verifier may mutate its input, but it must not alter the report's index
  // space or the fail-closed normalization that follows it.
  const criteria = [...input.criteria];
  if (criteria.length === 0 || criteria.some((criterion) => criterion.trim() === "")) {
    return {
      report: reportForCriteria(
        criteria,
        "failed",
        "acceptance criteria must be a non-empty list of non-empty strings",
      ),
      cancelled: false,
    };
  }
  if (parentSignal?.aborted) {
    return {
      report: reportForCriteria(criteria, "unverified", "acceptance verification cancelled", "cancelled"),
      cancelled: true,
    };
  }
  if (typeof verifier !== "function") {
    return {
      report: reportForCriteria(
        criteria,
        "unverified",
        "acceptance verification required but no verifier is configured",
        "not_configured",
      ),
      cancelled: false,
    };
  }

  const controller = new AbortController();
  let timedOut = false;
  let cancelled = false;
  let rejectAbort: ((error: Error) => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const onParentAbort = (): void => {
    cancelled = true;
    controller.abort(parentSignal?.reason);
    rejectAbort?.(new Error("acceptance verification cancelled"));
  };
  parentSignal?.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error("acceptance verification timed out"));
    rejectAbort?.(new Error("acceptance verification timed out"));
  }, resolveAcceptanceTimeoutMs(timeoutMs));

  try {
    const pending = Promise.resolve().then(() =>
      verifier({ ...input, criteria: [...criteria], signal: controller.signal }),
    );
    const raw: unknown = await Promise.race([pending, aborted]);
    // Cancellation wins a race with a verifier that resolved in the same turn.
    if (parentSignal?.aborted || cancelled) {
      return {
        report: reportForCriteria(criteria, "unverified", "acceptance verification cancelled", "cancelled"),
        cancelled: true,
      };
    }
    return { report: normalizeAcceptanceReport(raw, criteria), cancelled: false };
  } catch (error) {
    if (parentSignal?.aborted || cancelled) {
      return {
        report: reportForCriteria(criteria, "unverified", "acceptance verification cancelled", "cancelled"),
        cancelled: true,
      };
    }
    if (timedOut) {
      return {
        report: reportForCriteria(criteria, "unverified", "acceptance verification timed out", "timeout"),
        cancelled: false,
      };
    }
    const detail = error instanceof Error ? error.message : String(error);
    return {
      report: reportForCriteria(
        criteria,
        "failed",
        `acceptance verifier failed: ${detail}`,
      ),
      cancelled: false,
    };
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener("abort", onParentAbort);
  }
}

/** Defensive copy used on results so consumers cannot mutate gate state. */
export function cloneAcceptanceReport(report: AcceptanceReport): AcceptanceReport {
  return {
    status: report.status,
    checks: report.checks.map((check) => ({ ...check })),
    ...(report.cause !== undefined ? { cause: report.cause } : {}),
    ...(report.reason !== undefined ? { reason: report.reason } : {}),
  };
}

/** Bounded additive projection persisted as `acceptance_completed`. */
export function acceptanceEventProjection(report: AcceptanceReport): AcceptanceEventProjection {
  return {
    status: report.status,
    criteria_count: report.checks.length,
    checks: report.checks
      .slice(0, ACCEPTANCE_EVENT_MAX_CHECKS)
      .map((check) => ({ ...check })),
    ...(report.checks.length > ACCEPTANCE_EVENT_MAX_CHECKS
      ? { checks_truncated: true }
      : {}),
    ...(report.cause !== undefined ? { cause: report.cause } : {}),
    ...(report.reason !== undefined
      ? { reason: boundedText(report.reason, ACCEPTANCE_REASON_MAX_CHARS) }
      : {}),
  };
}

/** Deterministic, single-line evidence appended to `review.points`. */
export function acceptanceEvidenceLines(report: AcceptanceReport): string[] {
  const passed = report.checks.filter((check) => check.status === "passed").length;
  const cause = report.cause === undefined ? "" : `; cause=${report.cause}`;
  const reason = report.reason === undefined ? "" : `; ${oneLine(report.reason, ACCEPTANCE_REASON_MAX_CHARS)}`;
  const lines = [
    `acceptance: ${report.status} (${passed}/${report.checks.length} checks passed)${cause}${reason}`,
  ];
  for (const check of report.checks.slice(0, ACCEPTANCE_REVIEW_MAX_LINES - 1)) {
    lines.push(
      `acceptance[${check.criterionIndex}]: ${check.status} — ${oneLine(check.evidence, ACCEPTANCE_EVIDENCE_MAX_CHARS)}`,
    );
  }
  return lines;
}

/** One bounded human/TUI line for the latest acceptance outcome. */
export function acceptanceSummaryLine(report: AcceptanceReport): string {
  return acceptanceEvidenceLines(report)[0]!;
}

/** Stable terminal error for a non-passing executable gate. */
export function acceptanceFailureError(report: AcceptanceReport): string {
  const cause = report.cause === undefined ? "" : `; cause=${report.cause}`;
  const reason = report.reason === undefined ? "" : `: ${oneLine(report.reason, ACCEPTANCE_REASON_MAX_CHARS)}`;
  return `work acceptance not passed (${report.status}${cause}); decision withheld${reason}`;
}

/** Validate a literal executable + argv. No shell string is ever accepted. */
export function normalizeAcceptanceCommand(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TypeError("acceptance command must be a non-empty argv array");
  }
  if (value.length > ACCEPTANCE_COMMAND_MAX_ARGS) {
    throw new TypeError(
      `acceptance command has too many arguments (max ${ACCEPTANCE_COMMAND_MAX_ARGS})`,
    );
  }
  const command = value.map((argument, index) => {
    if (typeof argument !== "string" || argument.trim() === "" || argument.includes("\0")) {
      throw new TypeError(
        `acceptance command argument ${index} must be a non-empty string without NUL bytes`,
      );
    }
    if (argument.length > ACCEPTANCE_COMMAND_MAX_ARG_CHARS) {
      throw new TypeError(
        `acceptance command argument ${index} is too long ` +
          `(max ${ACCEPTANCE_COMMAND_MAX_ARG_CHARS} chars)`,
      );
    }
    return argument;
  });
  return command;
}

/** Strict validation for CLI JSON, `ServerOptions`, settings and run requests. */
export function normalizeAcceptanceConfigPatch(value: unknown): AcceptanceConfigPatch {
  if (!isRecord(value)) throw new TypeError("acceptance must be an object");
  const allowed = new Set(["command", "timeout_ms", "required"]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new TypeError(`unknown acceptance field: ${key}`);
  }
  const patch: AcceptanceConfigPatch = {};
  if (Object.hasOwn(value, "command")) {
    patch.command = value.command === null ? null : normalizeAcceptanceCommand(value.command);
  }
  if (Object.hasOwn(value, "timeout_ms")) {
    const timeout = value.timeout_ms;
    if (typeof timeout !== "number" || !Number.isSafeInteger(timeout) || timeout <= 0) {
      throw new TypeError("acceptance timeout_ms must be a positive integer");
    }
    patch.timeoutMs = Math.min(MAX_ACCEPTANCE_TIMEOUT_MS, timeout);
  }
  if (Object.hasOwn(value, "required")) {
    if (typeof value.required !== "boolean") {
      throw new TypeError("acceptance required must be a boolean");
    }
    patch.required = value.required;
  }
  return patch;
}

/** Merge a partial public patch over a full configuration. */
export function mergeAcceptanceConfig(
  base: AcceptanceConfig | undefined,
  patch: AcceptanceConfigPatch,
): AcceptanceConfig {
  const merged: AcceptanceConfig = {
    ...(base?.command !== undefined ? { command: [...base.command] } : {}),
    timeoutMs: base?.timeoutMs ?? DEFAULT_ACCEPTANCE_TIMEOUT_MS,
    required: base?.required ?? false,
  };
  if (patch.command === null) delete merged.command;
  else if (patch.command !== undefined) merged.command = [...patch.command];
  if (patch.timeoutMs !== undefined) merged.timeoutMs = patch.timeoutMs;
  if (patch.required !== undefined) merged.required = patch.required;
  return merged;
}

/** Snake-case settings/request representation of a full configuration. */
export function acceptanceConfigToPersisted(config: AcceptanceConfig): {
  command?: string[];
  timeout_ms: number;
  required: boolean;
} {
  return {
    ...(config.command !== undefined ? { command: [...config.command] } : {}),
    timeout_ms: config.timeoutMs,
    required: config.required,
  };
}

/**
 * Tolerant settings read: retain valid fields independently. A valid
 * `required` directive survives a damaged command.
 */
export function acceptanceConfigFromPersisted(value: unknown): AcceptanceConfig {
  const config: AcceptanceConfig = {
    timeoutMs: DEFAULT_ACCEPTANCE_TIMEOUT_MS,
    required: false,
  };
  if (!isRecord(value)) return config;
  if (value.command !== undefined && value.command !== null) {
    try {
      config.command = normalizeAcceptanceCommand(value.command);
    } catch {
      // A damaged command cannot vouch for work. A separately valid
      // `required: true` still produces an unverified, decision-withheld run.
    }
  }
  if (
    typeof value.timeout_ms === "number" &&
    Number.isSafeInteger(value.timeout_ms) &&
    value.timeout_ms > 0
  ) {
    config.timeoutMs = Math.min(MAX_ACCEPTANCE_TIMEOUT_MS, value.timeout_ms);
  }
  if (typeof value.required === "boolean") config.required = value.required;
  return config;
}

/** Build the absolute System32 taskkill command used by Windows cleanup. */
export function acceptanceTaskkillCommand(
  pid: number,
  env: NodeJS.ProcessEnv = process.env,
): { file: string; args: string[] } {
  return {
    file: resolveTaskkillPath(env),
    args: ["/PID", String(pid), "/T", "/F"],
  };
}

/**
 * Spawn one operator-configured verifier directly (shell: false). stdin receives
 * bounded JSON; stdout is parsed as one tolerant structured report. Every exit
 * path shares one idempotent cleanup routine so timeout/abort cannot leave a
 * verifier descendant, pipe, or escalation timer behind.
 */
export function createCommandAcceptanceVerifier(
  commandValue: unknown,
): AcceptanceVerifier {
  const command = normalizeAcceptanceCommand(commandValue);
  return async (input: AcceptanceVerifierInput): Promise<AcceptanceReport> => {
    if (input.signal.aborted) {
      throw new Error("acceptance verification cancelled");
    }
    const serialized = JSON.stringify({
      task: input.task,
      criteria: input.criteria,
      delegation: input.delegation,
      deliverable: input.deliverable,
      workspace: input.workspace?.root ?? null,
    });
    if (Buffer.byteLength(serialized, "utf8") > ACCEPTANCE_STDIN_MAX_BYTES) {
      return reportForCriteria(
        input.criteria,
        "unverified",
        `acceptance verifier input exceeded ${ACCEPTANCE_STDIN_MAX_BYTES} bytes`,
        "input_too_large",
      );
    }

    return new Promise<AcceptanceReport>((resolve, reject) => {
      let child: ChildProcess | undefined;
      let stdout = "";
      let stderr = "";
      let stdoutBytes = 0;
      let settled = false;
      let cleanupStarted = false;
      let killGraceTimer: NodeJS.Timeout | undefined;
      let drainTimer: NodeJS.Timeout | undefined;
      let taskkillTimer: NodeJS.Timeout | undefined;
      let taskkillStarted = false;
      let windowsCleanupPromise: Promise<void> | undefined;

      const signalProcessGroup = (signal: NodeJS.Signals): boolean => {
        if (child?.pid === undefined) return false;
        try {
          process.kill(-child.pid, signal);
          return true;
        } catch {
          return false;
        }
      };
      const processGroupExists = (): boolean => {
        if (child?.pid === undefined) return false;
        try {
          process.kill(-child.pid, 0);
          return true;
        } catch (error) {
          return (error as NodeJS.ErrnoException).code === "EPERM";
        }
      };
      const killDirectChild = (signal: NodeJS.Signals): void => {
        if (child?.exitCode === null && child.signalCode === null) child.kill(signal);
      };
      const terminateWindowsTree = (): Promise<void> | undefined => {
        const pid = child?.pid;
        if (pid === undefined || taskkillStarted) return;
        taskkillStarted = true;
        let fallbackTried = false;
        const fallback = (): void => {
          if (fallbackTried) return;
          fallbackTried = true;
          killDirectChild("SIGKILL");
        };
        return new Promise<void>((resolve) => {
          let killer: ChildProcess | undefined;
          let finished = false;
          const finish = (): void => {
            if (finished) return;
            finished = true;
            if (taskkillTimer !== undefined) clearTimeout(taskkillTimer);
            taskkillTimer = undefined;
            resolve();
          };
          try {
            const { file, args } = acceptanceTaskkillCommand(pid);
            killer = spawn(file, args, {
              shell: false,
              windowsHide: true,
              stdio: "ignore",
            });
          } catch {
            fallback();
            finish();
            return;
          }
          taskkillTimer = setTimeout(() => {
            taskkillTimer = undefined;
            killer?.kill();
            fallback();
            finish();
          }, ACCEPTANCE_TASKKILL_TIMEOUT_MS);
          killer.once("error", () => {
            fallback();
            finish();
          });
          killer.once("close", (code) => {
            if (code !== 0) fallback();
            finish();
          });
        });
      };
      const cleanup = (): void => {
        if (cleanupStarted) return;
        cleanupStarted = true;
        input.signal.removeEventListener("abort", onAbort);
        child?.stdin?.destroy();
        if (child?.pid === undefined) {
          child?.stdout?.destroy();
          child?.stderr?.destroy();
          return;
        }
        if (process.platform === "win32") {
          windowsCleanupPromise = terminateWindowsTree();
        } else {
          if (!signalProcessGroup("SIGTERM")) killDirectChild("SIGTERM");
          killGraceTimer = setTimeout(() => {
            killGraceTimer = undefined;
            if (!signalProcessGroup("SIGKILL")) killDirectChild("SIGKILL");
          }, ACCEPTANCE_KILL_GRACE_MS);
        }
        drainTimer = setTimeout(() => {
          drainTimer = undefined;
          child?.stdin?.destroy();
          child?.stdout?.destroy();
          child?.stderr?.destroy();
        }, ACCEPTANCE_DRAIN_TIMEOUT_MS);
      };
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };
      const onAbort = (): void => fail(new Error("acceptance verification cancelled"));

      try {
        child = spawn(command[0]!, command.slice(1), {
          cwd: input.workspace?.root,
          env: process.env,
          shell: false,
          windowsHide: true,
          detached: process.platform !== "win32",
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        fail(new Error(`acceptance verifier could not start: ${detail}`));
        return;
      }
      input.signal.addEventListener("abort", onAbort, { once: true });
      child.on("error", (error) => {
        fail(new Error(`acceptance verifier could not start: ${error.message}`));
      });
      child.stdout?.on("data", (chunk: Buffer | string) => {
        if (settled) return;
        stdoutBytes += Buffer.byteLength(chunk);
        if (stdoutBytes > ACCEPTANCE_STDOUT_MAX_BYTES) {
          fail(
            new Error(
              `acceptance verifier stdout exceeded ${ACCEPTANCE_STDOUT_MAX_BYTES} bytes`,
            ),
          );
          return;
        }
        stdout += chunk.toString();
      });
      child.stdout?.on("error", (error) => fail(error));
      child.stderr?.on("data", (chunk: Buffer | string) => {
        if (settled) return;
        const text = chunk.toString();
        stderr = (stderr + text).slice(0, ACCEPTANCE_STDERR_MAX_BYTES);
      });
      child.stderr?.on("error", (error) => fail(error));
      // EPIPE is common when a verifier exits before consuming stdin; its close
      // event carries the authoritative exit status. Other stream errors fail.
      child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code !== "EPIPE") fail(error);
      });
      // The leader exiting does not prove its descendants exited. Start cleanup
      // on exit, then keep draining stdout/stderr until close or the hard bound.
      child.on("exit", () => cleanup());
      child.on("close", async (code, signal) => {
        cleanup();
        if (drainTimer !== undefined) clearTimeout(drainTimer);
        drainTimer = undefined;
        if (
          process.platform !== "win32" &&
          killGraceTimer !== undefined &&
          !processGroupExists()
        ) {
          clearTimeout(killGraceTimer);
          killGraceTimer = undefined;
        }
        if (settled) return;
        if (windowsCleanupPromise !== undefined) await windowsCleanupPromise;
        if (settled) return;
        settled = true;
        if (code !== 0) {
          const detail = stderr.trim() === "" ? "" : `: ${stderr.trim()}`;
          reject(
            new Error(
              `acceptance verifier exited with ${signal === null ? `code ${code}` : `signal ${signal}`}${detail}`,
            ),
          );
          return;
        }
        const parsed = parseModelOutput(stdout);
        if (parsed.parseFailed) {
          reject(new Error("acceptance verifier returned malformed JSON"));
          return;
        }
        // The executable boundary is untrusted; executeAcceptanceVerifier
        // performs the fail-closed report normalization immediately after this.
        resolve(parsed.payload as unknown as AcceptanceReport);
      });
      if (child.stdin === null) {
        fail(new Error("acceptance verifier stdin pipe was not available"));
        return;
      }
      child.stdin.end(serialized);
    });
  };
}

/** Convert validated public configuration into the existing harness options. */
export function harnessAcceptanceOptions(
  config: AcceptanceConfig | undefined,
): AcceptanceHarnessOptions {
  if (config === undefined || (config.command === undefined && !config.required)) return {};
  return {
    ...(config.command !== undefined
      ? { acceptanceVerifier: createCommandAcceptanceVerifier(config.command) }
      : {}),
    requireAcceptanceVerification: config.required,
    acceptanceTimeoutMs: config.timeoutMs,
  };
}
