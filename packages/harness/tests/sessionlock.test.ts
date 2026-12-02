/**
 * `sessions lock` / `sessions unlock` — writer lock diagnostics and safe removal.
 *
 * Hermetic: temp dirs, injectable liveness probe, no network. Covers status
 * shapes, live refusal, stale removal, --force for malformed/unknown, identity
 * change seam, no other file touched, idempotent absent, and JSON purity.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { main, type CliIO } from "../src/cli.ts";
import { SESSION_LOCK_FILE } from "../src/sessionlayout.ts";
import {
  inspectSessionWriterLock,
  unlockSessionWriterLock,
  type SessionLockStatus,
} from "../src/sessionlock.ts";

function tmpdir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "two-brothers-sessionlock-"));
}

function cleanup(root: string): void {
  fs.rmSync(root, { recursive: true, force: true });
}

function cliIO(): CliIO & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, log: (line) => out.push(line), error: (line) => err.push(line) };
}

function writeLock(root: string, value: unknown): string {
  fs.mkdirSync(root, { recursive: true });
  const lockPath = path.join(root, SESSION_LOCK_FILE);
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2) + "\n";
  fs.writeFileSync(lockPath, text, "utf-8");
  return lockPath;
}

function liveLock(pid = process.pid): Record<string, unknown> {
  return {
    owner: "serve",
    pid,
    created: "2026-01-01T00:00:00.000Z",
    nonce: "test-nonce",
  };
}

function stalePid(): number {
  // Very large pid; ESRCH on Windows/Linux when not running.
  return 2_147_483_647;
}

function assertStatusShape(status: SessionLockStatus, state: SessionLockStatus["state"]): void {
  assert.equal(status.state, state);
  assert.equal(typeof status.path, "string");
  assert.ok(path.isAbsolute(status.path));
  assert.ok(status.detail.length > 0);
  assert.ok(status.detail.length <= 300);
  assert.ok(status.owner === null || typeof status.owner === "string");
  assert.ok(status.pid === null || (Number.isInteger(status.pid) && status.pid > 0));
  assert.ok(status.created === null || typeof status.created === "string");
}

// ---------------------------------------------------------------------------
// status shapes
// ---------------------------------------------------------------------------

test("lock status: absent", () => {
  const root = tmpdir();
  try {
    const status = inspectSessionWriterLock(root);
    assertStatusShape(status, "absent");
    assert.equal(status.owner, null);
    assert.equal(status.pid, null);
    assert.equal(status.created, null);
    assert.match(status.detail, /no writer lock/i);
  } finally {
    cleanup(root);
  }
});

test("lock status: live", () => {
  const root = tmpdir();
  try {
    writeLock(root, liveLock(process.pid));
    const status = inspectSessionWriterLock(root, { isProcessAlive: () => true });
    assertStatusShape(status, "live");
    assert.equal(status.owner, "serve");
    assert.equal(status.pid, process.pid);
    assert.equal(status.created, "2026-01-01T00:00:00.000Z");
    assert.match(status.detail, /live/i);
  } finally {
    cleanup(root);
  }
});

test("lock status: stale", () => {
  const root = tmpdir();
  try {
    writeLock(root, liveLock(stalePid()));
    const status = inspectSessionWriterLock(root, { isProcessAlive: () => false });
    assertStatusShape(status, "stale");
    assert.equal(status.owner, "serve");
    assert.equal(status.pid, stalePid());
    assert.equal(status.created, "2026-01-01T00:00:00.000Z");
    assert.match(status.detail, /stale/i);
  } finally {
    cleanup(root);
  }
});

test("lock status: unknown liveness reported honestly", () => {
  const root = tmpdir();
  try {
    writeLock(root, liveLock(4242));
    const status = inspectSessionWriterLock(root, { isProcessAlive: () => "unknown" });
    assertStatusShape(status, "unknown");
    assert.equal(status.owner, "serve");
    assert.equal(status.pid, 4242);
    assert.equal(status.created, "2026-01-01T00:00:00.000Z");
    assert.match(status.detail, /unknown/i);
  } finally {
    cleanup(root);
  }
});

test("lock status: malformed JSON and unknown shape", () => {
  const root = tmpdir();
  try {
    writeLock(root, "{not json");
    const malformed = inspectSessionWriterLock(root);
    assertStatusShape(malformed, "malformed");
    assert.equal(malformed.owner, null);
    assert.equal(malformed.pid, null);
    assert.equal(malformed.created, null);
    assert.match(malformed.detail, /malformed|unknown shape/i);

    writeLock(root, { owner: "serve", pid: "nope", created: 123 });
    const badShape = inspectSessionWriterLock(root);
    assertStatusShape(badShape, "malformed");
    assert.equal(badShape.owner, "serve");
    assert.equal(badShape.pid, null);
    assert.equal(badShape.created, null);
  } finally {
    cleanup(root);
  }
});

test("lock status: malformed lock reports liveness honestly when pid is unknown", () => {
  const root = tmpdir();
  try {
    writeLock(root, { owner: "serve" }); // missing pid/created
    const status = inspectSessionWriterLock(root, { isProcessAlive: () => "unknown" });
    assertStatusShape(status, "malformed");
    assert.equal(status.owner, "serve");
    assert.equal(status.pid, null);
    assert.equal(status.created, null);
    // No liveness claim that depends on an unknown pid.
    assert.doesNotMatch(status.detail, /\blive\b/i);
    assert.doesNotMatch(status.detail, /\bstale\b/i);
  } finally {
    cleanup(root);
  }
});

// ---------------------------------------------------------------------------
// unlock
// ---------------------------------------------------------------------------

test("unlock refuses live lock with clear error", () => {
  const root = tmpdir();
  try {
    const lockPath = writeLock(root, liveLock(process.pid));
    const before = fs.readFileSync(lockPath, "utf-8");
    const result = unlockSessionWriterLock(root, { isProcessAlive: () => true });
    assert.equal(result.ok, false);
    assert.equal(result.action, "refused-live");
    assertStatusShape(result.status, "live");
    assert.match(result.detail, /live/i);
    assert.equal(result.removed, null);
    assert.equal(fs.readFileSync(lockPath, "utf-8"), before);
  } finally {
    cleanup(root);
  }
});

test("unlock removes stale lock and reports what was removed", () => {
  const root = tmpdir();
  try {
    const lockPath = writeLock(root, liveLock(stalePid()));
    const result = unlockSessionWriterLock(root, { isProcessAlive: () => false });
    assert.equal(result.ok, true);
    assert.equal(result.action, "removed");
    assertStatusShape(result.status, "stale");
    assert.equal(fs.existsSync(lockPath), false);
    assert.deepEqual(result.removed, {
      path: lockPath,
      owner: "serve",
      pid: stalePid(),
      created: "2026-01-01T00:00:00.000Z",
    });
    assert.match(result.detail, /removed/i);
  } finally {
    cleanup(root);
  }
});

test("unlock requires --force for malformed and unknown-liveness locks", () => {
  const root = tmpdir();
  try {
    const lockPath = writeLock(root, "{not json");
    const malformedRefusal = unlockSessionWriterLock(root, { force: false });
    assert.equal(malformedRefusal.ok, false);
    assert.equal(malformedRefusal.action, "refused-force");
    assertStatusShape(malformedRefusal.status, "malformed");
    assert.equal(fs.existsSync(lockPath), true);

    const malformedForced = unlockSessionWriterLock(root, { force: true });
    assert.equal(malformedForced.ok, true);
    assert.equal(malformedForced.action, "removed");
    assert.equal(fs.existsSync(lockPath), false);

    const lockPath2 = writeLock(root, liveLock(4242));
    const unknownRefusal = unlockSessionWriterLock(root, {
      force: false,
      isProcessAlive: () => "unknown",
    });
    assert.equal(unknownRefusal.ok, false);
    assert.equal(unknownRefusal.action, "refused-force");
    assertStatusShape(unknownRefusal.status, "unknown");
    assert.equal(fs.existsSync(lockPath2), true);

    const unknownForced = unlockSessionWriterLock(root, {
      force: true,
      isProcessAlive: () => "unknown",
    });
    assert.equal(unknownForced.ok, true);
    assert.equal(unknownForced.action, "removed");
    assert.equal(fs.existsSync(lockPath2), false);
  } finally {
    cleanup(root);
  }
});

test("unlock identity change between snapshot and unlink leaves file in place", () => {
  const root = tmpdir();
  try {
    const lockPath = writeLock(root, liveLock(stalePid()));
    const replacement = JSON.stringify(liveLock(process.pid), null, 2) + "\n";
    const result = unlockSessionWriterLock(root, {
      isProcessAlive: (pid) => (pid === process.pid ? true : false),
      beforeUnlink: (p) => {
        // Replace the lock with a different live lock between inspection and unlink.
        fs.writeFileSync(p, replacement, "utf-8");
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.action, "identity-changed");
    assert.equal(fs.existsSync(lockPath), true);
    assert.equal(fs.readFileSync(lockPath, "utf-8"), replacement);
    assertStatusShape(result.status, "live");
  } finally {
    cleanup(root);
  }
});

test("unlock touches no other file", () => {
  const root = tmpdir();
  try {
    const lockPath = writeLock(root, liveLock(stalePid()));
    const keepPath = path.join(root, "keep.txt");
    const sessionPath = path.join(root, "session.jsonl");
    fs.writeFileSync(keepPath, "keep", "utf-8");
    fs.writeFileSync(sessionPath, '{"seq":1}\n', "utf-8");
    const keepBefore = fs.readFileSync(keepPath, "utf-8");
    const sessionBefore = fs.readFileSync(sessionPath, "utf-8");

    const result = unlockSessionWriterLock(root, { isProcessAlive: () => false });
    assert.equal(result.ok, true);
    assert.equal(result.action, "removed");
    assert.equal(fs.existsSync(lockPath), false);
    assert.equal(fs.readFileSync(keepPath, "utf-8"), keepBefore);
    assert.equal(fs.readFileSync(sessionPath, "utf-8"), sessionBefore);
  } finally {
    cleanup(root);
  }
});

test("unlock is idempotent when absent", () => {
  const root = tmpdir();
  try {
    const first = unlockSessionWriterLock(root);
    assert.equal(first.ok, true);
    assert.equal(first.action, "absent");
    assert.equal(first.removed, null);
    const second = unlockSessionWriterLock(root);
    assert.equal(second.ok, true);
    assert.equal(second.action, "absent");
    assert.equal(second.removed, null);
  } finally {
    cleanup(root);
  }
});

// ---------------------------------------------------------------------------
// CLI / JSON purity
// ---------------------------------------------------------------------------

test("sessions lock --json is pure JSON with stable shape", async () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    writeLock(sessionsDir, liveLock(stalePid()));

    const io = cliIO();
    const code = await main(["sessions", "lock", "--sessions-dir", sessionsDir, "--json"], io);
    assert.equal(code, 0);
    assert.deepEqual(io.err, []);
    assert.equal(io.out.length, 1);
    const parsed = JSON.parse(io.out[0]) as SessionLockStatus;
    assert.equal(parsed.state, "stale");
    assert.equal(parsed.owner, "serve");
    assert.equal(parsed.pid, stalePid());
    assert.equal(parsed.created, "2026-01-01T00:00:00.000Z");
    assert.equal(typeof parsed.detail, "string");
    assert.equal(parsed.path, path.join(path.resolve(sessionsDir), SESSION_LOCK_FILE));
  } finally {
    cleanup(root);
  }
});

test("sessions lock/unlock human and JSON CLI behavior", async () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });

    // absent
    const absentIO = cliIO();
    const absentCode = await main(["sessions", "lock", "--sessions-dir", sessionsDir], absentIO);
    assert.equal(absentCode, 0);
    assert.deepEqual(absentIO.err, []);
    assert.match(absentIO.out.join("\n"), /no writer lock/i);

    // stale lock, unlock should remove it
    writeLock(sessionsDir, liveLock(stalePid()));
    const unlockIO = cliIO();
    const unlockCode = await main(["sessions", "unlock", "--sessions-dir", sessionsDir, "--json"], unlockIO);
    assert.equal(unlockCode, 0);
    assert.deepEqual(unlockIO.err, []);
    const unlockParsed = JSON.parse(unlockIO.out.join("\n"));
    assert.equal(unlockParsed.ok, true);
    assert.equal(unlockParsed.action, "removed");
    assert.equal(unlockParsed.status.state, "stale");
    assert.equal(unlockParsed.removed.owner, "serve");
    assert.equal(unlockParsed.removed.pid, stalePid());
    assert.equal(fs.existsSync(path.join(sessionsDir, SESSION_LOCK_FILE)), false);

    // idempotent absent
    const againIO = cliIO();
    const againCode = await main(["sessions", "unlock", "--sessions-dir", sessionsDir, "--json"], againIO);
    assert.equal(againCode, 0);
    const againParsed = JSON.parse(againIO.out.join("\n"));
    assert.equal(againParsed.ok, true);
    assert.equal(againParsed.action, "absent");
  } finally {
    cleanup(root);
  }
});

test("sessions unlock refuses live lock via CLI and keeps lock file", async () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const lockPath = writeLock(sessionsDir, liveLock(process.pid));
    const io = cliIO();
    const code = await main(["sessions", "unlock", "--sessions-dir", sessionsDir, "--json"], io);
    assert.equal(code, 1);
    const parsed = JSON.parse(io.out.join("\n"));
    assert.equal(parsed.ok, false);
    assert.equal(parsed.action, "refused-live");
    assert.equal(parsed.status.state, "live");
    assert.equal(fs.existsSync(lockPath), true);
  } finally {
    cleanup(root);
  }
});

test("sessions unlock --force removes malformed lock via CLI", async () => {
  const root = tmpdir();
  try {
    const sessionsDir = path.join(root, "sessions");
    const lockPath = writeLock(sessionsDir, "{broken-json");
    const noForceIO = cliIO();
    const noForceCode = await main(["sessions", "unlock", "--sessions-dir", sessionsDir, "--json"], noForceIO);
    assert.equal(noForceCode, 1);
    const noForce = JSON.parse(noForceIO.out.join("\n"));
    assert.equal(noForce.ok, false);
    assert.equal(noForce.action, "refused-force");
    assert.equal(fs.existsSync(lockPath), true);

    const forceIO = cliIO();
    const forceCode = await main(
      ["sessions", "unlock", "--sessions-dir", sessionsDir, "--force", "--json"],
      forceIO,
    );
    assert.equal(forceCode, 0);
    const forced = JSON.parse(forceIO.out.join("\n"));
    assert.equal(forced.ok, true);
    assert.equal(forced.action, "removed");
    assert.equal(forced.status.state, "malformed");
    assert.equal(fs.existsSync(lockPath), false);
  } finally {
    cleanup(root);
  }
});
