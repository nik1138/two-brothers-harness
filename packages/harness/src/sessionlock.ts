/**
 * Session-store writer-lock diagnostics and safe unlock.
 *
 * The lock file is `<sessionsDir>/.writer.json` (SessionLayout.SESSION_LOCK_FILE).
 * `sessions lock` reports status read-only; `sessions unlock` removes only that
 * exact file, only after identity-checking it, and only when the removal is
 * provably safe (stale/dead pid) or explicitly forced for malformed/unknown
 * cases. A live lock is never removed.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import {
  SESSION_LOCK_FILE,
  unlinkLockFileIfUnchanged,
  type SessionWriterLock,
} from "./sessionlayout.ts";

export type SessionLockState = "absent" | "live" | "stale" | "unknown" | "malformed";

export interface SessionLockStatus {
  /** Stable machine-readable state. */
  state: SessionLockState;
  /** Absolute path of the inspected lock file. */
  path: string;
  /** Lock owner when readable; otherwise null. */
  owner: string | null;
  /** Lock pid when readable as a positive integer; otherwise null. */
  pid: number | null;
  /** Lock creation timestamp when readable; otherwise null. */
  created: string | null;
  /** Bounded human-readable status line. */
  detail: string;
}

export interface SessionLockInspectOptions {
  /** Process-liveness probe. Defaults to process.kill(pid, 0). */
  isProcessAlive?: (pid: number) => boolean | "unknown";
  /** Test seam invoked after reading/snapshotting, before any removal decision. */
  beforeUnlock?: () => void;
}

export interface SessionLockUnlockOptions extends SessionLockInspectOptions {
  /** Allow removing malformed/unknown-shape or unknown-liveness locks. */
  force?: boolean;
  /**
   * Test seam invoked after the lock is inspected/snapshotted and before the
   * identity-checked unlink. Used to prove a changed lock file is left alone.
   */
  beforeUnlink?: (lockPath: string) => void;
}

export interface SessionLockUnlockResult {
  ok: boolean;
  /** "removed" | "absent" | "refused-live" | "refused-force" | "identity-changed" | "error" */
  action: "removed" | "absent" | "refused-live" | "refused-force" | "identity-changed" | "error";
  status: SessionLockStatus;
  /** Bounded human-readable outcome line. */
  detail: string;
  /** Fields of the lock that was removed, when action is "removed". */
  removed: {
    path: string;
    owner: string | null;
    pid: number | null;
    created: string | null;
  } | null;
}

function defaultIsProcessAlive(pid: number): boolean | "unknown" {
  try {
    process.kill(pid, 0);
    return true;
  } catch (exc) {
    const code = (exc as NodeJS.ErrnoException | null | undefined)?.code;
    if (code === "EPERM") return true;
    if (code === "ESRCH") return false;
    return "unknown";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundDetail(text: string, max = 280): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, Math.max(0, max - 1)) + "…";
}

export function sessionWriterLockPath(sessionsDir: string): string {
  return path.join(path.resolve(sessionsDir), SESSION_LOCK_FILE);
}

function readLockSnapshot(lockPath: string): { stat: fs.Stats; text: string } | "absent" | "error" {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(lockPath);
  } catch (exc) {
    if ((exc as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    return "error";
  }
  let text: string;
  try {
    text = fs.readFileSync(lockPath, "utf-8");
  } catch (exc) {
    if ((exc as NodeJS.ErrnoException).code === "ENOENT") return "absent";
    return "error";
  }
  return { stat, text };
}

function parseLockRecord(text: string): {
  record: SessionWriterLock | null;
  owner: string | null;
  pid: number | null;
  created: string | null;
  malformed: boolean;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { record: null, owner: null, pid: null, created: null, malformed: true };
  }
  if (!isRecord(parsed)) {
    return { record: null, owner: null, pid: null, created: null, malformed: true };
  }
  const owner = typeof parsed.owner === "string" && parsed.owner.trim() ? parsed.owner.trim() : null;
  const pidRaw = parsed.pid;
  const pid =
    typeof pidRaw === "number" && Number.isInteger(pidRaw) && pidRaw > 0 ? pidRaw : null;
  const created =
    typeof parsed.created === "string" && parsed.created.trim() ? parsed.created.trim() : null;
  const nonce = typeof parsed.nonce === "string" && parsed.nonce ? parsed.nonce : undefined;
  if (!owner || pid === null || !created) {
    return { record: null, owner, pid, created, malformed: true };
  }
  const record: SessionWriterLock = { owner, pid, created };
  if (nonce) record.nonce = nonce;
  return { record, owner, pid, created, malformed: false };
}

function lockStatusFrom(
  lockPath: string,
  snapshot: { stat: fs.Stats; text: string } | "absent" | "error",
  isProcessAlive: (pid: number) => boolean | "unknown",
): SessionLockStatus {
  if (snapshot === "absent") {
    return {
      state: "absent",
      path: lockPath,
      owner: null,
      pid: null,
      created: null,
      detail: "no writer lock (the store is unlocked)",
    };
  }
  if (snapshot === "error") {
    return {
      state: "unknown",
      path: lockPath,
      owner: null,
      pid: null,
      created: null,
      detail: boundDetail(`cannot read writer lock at ${lockPath}`),
    };
  }

  const parsed = parseLockRecord(snapshot.text);
  if (parsed.malformed) {
    const who =
      parsed.owner !== null || parsed.pid !== null || parsed.created !== null
        ? ` (owner=${parsed.owner ?? "unknown"}, pid=${parsed.pid ?? "unknown"}, created=${parsed.created ?? "unknown"})`
        : "";
    return {
      state: "malformed",
      path: lockPath,
      owner: parsed.owner,
      pid: parsed.pid,
      created: parsed.created,
      detail: boundDetail(`writer lock at ${lockPath} is malformed or has an unknown shape${who}`),
    };
  }

  const owner = parsed.owner as string;
  const pid = parsed.pid as number;
  const created = parsed.created as string;
  let alive: boolean | "unknown";
  try {
    alive = isProcessAlive(pid);
  } catch {
    alive = "unknown";
  }
  if (alive === true) {
    return {
      state: "live",
      path: lockPath,
      owner,
      pid,
      created,
      detail: boundDetail(`live writer lock: ${owner} (pid ${pid}, created ${created})`),
    };
  }
  if (alive === false) {
    return {
      state: "stale",
      path: lockPath,
      owner,
      pid,
      created,
      detail: boundDetail(
        `stale writer lock: ${owner} (pid ${pid}, created ${created}) is not running on this host`,
      ),
    };
  }
  return {
    state: "unknown",
    path: lockPath,
    owner,
    pid,
    created,
    detail: boundDetail(
      `writer lock liveness unknown: ${owner} (pid ${pid}, created ${created}); verify on the owning host before removing`,
    ),
  };
}

/**
 * Read-only writer lock status. Never removes or modifies the lock file.
 */
export function inspectSessionWriterLock(
  sessionsDir: string,
  options: SessionLockInspectOptions = {},
): SessionLockStatus {
  const lockPath = sessionWriterLockPath(sessionsDir);
  const probe = options.isProcessAlive ?? defaultIsProcessAlive;
  const snapshot = readLockSnapshot(lockPath);
  return lockStatusFrom(lockPath, snapshot, probe);
}

/**
 * Safely remove a stale/malformed/unknown writer lock. The exact inspected lock
 * file is identity-checked immediately before unlink; a changed file is left
 * alone. Live locks are always refused. Malformed or unknown-liveness locks
 * require `force`.
 */
export function unlockSessionWriterLock(
  sessionsDir: string,
  options: SessionLockUnlockOptions = {},
): SessionLockUnlockResult {
  const lockPath = sessionWriterLockPath(sessionsDir);
  const probe = options.isProcessAlive ?? defaultIsProcessAlive;
  const force = options.force === true;

  const snapshot = readLockSnapshot(lockPath);
  const status = lockStatusFrom(lockPath, snapshot, probe);
  options.beforeUnlock?.();

  if (status.state === "absent") {
    return {
      ok: true,
      action: "absent",
      status,
      detail: "no writer lock",
      removed: null,
    };
  }

  if (status.state === "live") {
    return {
      ok: false,
      action: "refused-live",
      status,
      detail: boundDetail(
        `refused: live writer lock held by ${status.owner ?? "unknown"} (pid ${status.pid ?? "unknown"}) at ${lockPath}`,
      ),
      removed: null,
    };
  }

  if (status.state === "unknown" || status.state === "malformed") {
    if (!force) {
      return {
        ok: false,
        action: "refused-force",
        status,
        detail: boundDetail(
          `refused: ${status.state} writer lock at ${lockPath} requires --force`,
        ),
        removed: null,
      };
    }
  }

  // stale, or unknown/malformed with --force: identity-checked removal only.
  if (snapshot === "absent" || snapshot === "error") {
    // Race: disappeared or became unreadable between read and decision.
    const fresh = inspectSessionWriterLock(sessionsDir, { isProcessAlive: probe });
    if (fresh.state === "absent") {
      return { ok: true, action: "absent", status: fresh, detail: "no writer lock", removed: null };
    }
    return {
      ok: false,
      action: "error",
      status: fresh,
      detail: boundDetail(`cannot safely unlock ${lockPath}: lock changed or became unreadable`),
      removed: null,
    };
  }

  options.beforeUnlink?.(lockPath);
  const removed = unlinkLockFileIfUnchanged(lockPath, snapshot.stat);
  if (!removed) {
    // If it's gone, that's an honest no-lock outcome. If it changed, refuse.
    const fresh = inspectSessionWriterLock(sessionsDir, { isProcessAlive: probe });
    if (fresh.state === "absent") {
      return {
        ok: true,
        action: "absent",
        status: fresh,
        detail: "no writer lock",
        removed: null,
      };
    }
    return {
      ok: false,
      action: "identity-changed",
      status: fresh,
      detail: boundDetail(`refused: writer lock at ${lockPath} changed since inspection; left in place`),
      removed: null,
    };
  }

  return {
    ok: true,
    action: "removed",
    status,
    detail: boundDetail(
      `removed ${status.state} writer lock at ${lockPath}` +
        ` (owner=${status.owner ?? "unknown"}, pid=${status.pid ?? "unknown"}, created=${status.created ?? "unknown"})`,
    ),
    removed: {
      path: lockPath,
      owner: status.owner,
      pid: status.pid,
      created: status.created,
    },
  };
}
