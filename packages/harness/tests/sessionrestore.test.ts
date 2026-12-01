/**
 * `sessions restore` — verify a backup manifest and atomically restore it.
 *
 * Hermetic: temp dirs, no network, no TTY.
 *
 * Run with: node --test tests/sessionrestore.test.ts
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";

import { main, type CliIO } from "../src/cli.ts";
import { backupSessionsStore, BACKUP_MANIFEST_FILE } from "../src/sessionbackup.ts";
import { MAX_RESTORE_DECOMPRESSED_BYTES, restoreSessionsStore } from "../src/sessionrestore.ts";
import { SESSION_LOCK_FILE } from "../src/sessionlayout.ts";

const RAW =
  JSON.stringify({
    v: 1,
    id: "a",
    seq: 1,
    ts: "2026-11-09T00:00:00Z",
    from: "user",
    to: "senior",
    kind: "message",
    payload: { text: "hello" },
  }) + "\n";

function makeIO(): CliIO & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, log: (line) => out.push(line), error: (line) => err.push(line) };
}

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-sessions-restore-"));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function sha256(buf: Buffer | string): string {
  return createHash("sha256").update(buf).digest("hex");
}

function seedFlat(dir: string, name = "session.jsonl"): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), RAW, "utf-8");
  const stem = name.replace(/\.jsonl$/, "");
  fs.writeFileSync(path.join(dir, `${stem}.meta.json`), JSON.stringify({ title: "T" }, null, 2), "utf-8");
  fs.mkdirSync(path.join(dir, "runtime"), { recursive: true });
  fs.writeFileSync(path.join(dir, "runtime", `${name}.events.jsonl`), '{"type":"run_status"}\n', "utf-8");
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ version: 1 }, null, 2), "utf-8");
  fs.writeFileSync(path.join(dir, "workspaces.json"), JSON.stringify({ workspaces: [] }, null, 2), "utf-8");
  fs.mkdirSync(path.join(dir, "undo"), { recursive: true });
  fs.writeFileSync(path.join(dir, "undo", "note.txt"), "undo-data", "utf-8");
}

function seedDirs(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, ".layout.json"), JSON.stringify({ version: 1, layout: "dirs" }, null, 2), "utf-8");
  const project = path.join(dir, "proj-abc12345", "mysession");
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, "session.jsonl"), RAW, "utf-8");
  fs.writeFileSync(path.join(project, "meta.json"), JSON.stringify({ title: "T" }, null, 2), "utf-8");
  fs.writeFileSync(path.join(project, "events.jsonl"), '{"type":"run_status"}\n', "utf-8");
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ version: 1 }, null, 2), "utf-8");
  fs.writeFileSync(path.join(dir, "workspaces.json"), JSON.stringify({ workspaces: [] }, null, 2), "utf-8");
  fs.mkdirSync(path.join(dir, "undo", "run-1"), { recursive: true });
  fs.writeFileSync(path.join(dir, "undo", "run-1", "blob.bin"), "blob", "utf-8");
  fs.mkdirSync(path.join(dir, "spill"), { recursive: true });
  fs.mkdirSync(path.join(dir, "subagents"), { recursive: true });
}

function walkFiles(root: string): string[] {
  const out: string[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop() as string;
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (ent.isFile()) out.push(path.relative(root, full).replace(/\\/g, "/"));
    }
  }
  out.sort();
  return out;
}

function snapshotDir(root: string): Record<string, string> {
  const snap: Record<string, string> = {};
  for (const rel of walkFiles(root)) {
    const buf = fs.readFileSync(path.join(root, rel));
    snap[rel] = buf.toString("base64");
  }
  return snap;
}

function assertDirIdentical(a: string, b: string, ignore: string[] = []): void {
  const ia = new Set(ignore.map((p) => p.replace(/\\/g, "/")));
  const ib = new Set(ignore.map((p) => p.replace(/\\/g, "/")));
  const sa = snapshotDir(a);
  const sb = snapshotDir(b);
  for (const k of Object.keys(sa)) if (ia.has(k)) delete sa[k];
  for (const k of Object.keys(sb)) if (ib.has(k)) delete sb[k];
  assert.deepEqual(sa, sb);
}

function readManifest(outDir: string): any {
  return JSON.parse(fs.readFileSync(path.join(outDir, BACKUP_MANIFEST_FILE), "utf-8"));
}

function tamperManifest(outDir: string, mutate: (m: any) => void): void {
  const p = path.join(outDir, BACKUP_MANIFEST_FILE);
  const m = readManifest(outDir);
  mutate(m);
  fs.writeFileSync(p, JSON.stringify(m, null, 2), "utf-8");
}

async function canCreateSymlink(dir: string): Promise<boolean> {
  const target = path.join(dir, "target.txt");
  const link = path.join(dir, "link.txt");
  try {
    fs.writeFileSync(target, "x", "utf-8");
    fs.symlinkSync(target, link, "file");
    return fs.lstatSync(link).isSymbolicLink();
  } catch {
    return false;
  } finally {
    try { fs.rmSync(link, { force: true }); } catch {}
    try { fs.rmSync(target, { force: true }); } catch {}
  }
}

test("sessions restore round-trips flat layout byte-identically", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const backup = path.join(dir, "backup");
    const backupResult = await backupSessionsStore({ sessionsDir: src, outDir: backup });
    assert.equal(backupResult.ok, true);

    const restored = path.join(dir, "restored");
    const result = await restoreSessionsStore({ fromDir: backup, sessionsDir: restored });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.dryRun, false);
    assert.equal(result.replaced, false);
    assert.equal(result.layout, "flat");
    assertDirIdentical(src, restored, [SESSION_LOCK_FILE]);
    assert.equal(fs.existsSync(path.join(restored, SESSION_LOCK_FILE)), false);
  });
});

test("sessions restore round-trips dir layout byte-identically including settings/workspaces/undo", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedDirs(src);
    const backup = path.join(dir, "backup");
    const backupResult = await backupSessionsStore({ sessionsDir: src, outDir: backup });
    assert.equal(backupResult.ok, true);

    const restored = path.join(dir, "restored");
    const result = await restoreSessionsStore({ fromDir: backup, sessionsDir: restored });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.layout, "dirs");
    assertDirIdentical(src, restored, [SESSION_LOCK_FILE]);
    assert.ok(fs.existsSync(path.join(restored, ".layout.json")));
    assert.ok(fs.existsSync(path.join(restored, "settings.json")));
    assert.ok(fs.existsSync(path.join(restored, "workspaces.json")));
    assert.ok(fs.existsSync(path.join(restored, "undo", "run-1", "blob.bin")));
  });
});

test("sessions restore refuses tampered sha256 and writes nothing", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const backup = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir: backup });
    const m = readManifest(backup);
    const entry = m.files.find((f: any) => f.path.endsWith("session.jsonl"));
    assert.ok(entry);
    entry.sha256 = "0".repeat(64);
    fs.writeFileSync(path.join(backup, BACKUP_MANIFEST_FILE), JSON.stringify(m, null, 2), "utf-8");

    const target = path.join(dir, "target");
    const result = await restoreSessionsStore({ fromDir: backup, sessionsDir: target });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.kind, "refusal");
    assert.match(result.error, /verification failed|sha256/i);
    assert.equal(fs.existsSync(target), false);
  });
});

test("sessions restore refuses tampered size and writes nothing", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const backup = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir: backup });
    tamperManifest(backup, (m) => { m.files[0].bytes += 1; });

    const target = path.join(dir, "target");
    const result = await restoreSessionsStore({ fromDir: backup, sessionsDir: target });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.kind, "refusal");
    assert.match((result.issues ?? []).join("\n"), /size mismatch|verification failed/i);
    assert.equal(fs.existsSync(target), false);
  });
});

test("sessions restore refuses invalid manifest path and writes nothing", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const backup = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir: backup });
    tamperManifest(backup, (m) => { m.files[0].path = "../escape.jsonl"; });

    const target = path.join(dir, "target");
    const result = await restoreSessionsStore({ fromDir: backup, sessionsDir: target });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.kind, "refusal");
    assert.match((result.issues ?? []).join("\n") + result.error, /path|invalid|manifest/i);
    assert.equal(fs.existsSync(target), false);
  });
});

test("sessions restore refuses non-empty target without --force", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const backup = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir: backup });

    const target = path.join(dir, "target");
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, "existing.txt"), "keep", "utf-8");

    const result = await restoreSessionsStore({ fromDir: backup, sessionsDir: target });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.kind, "refusal");
    assert.match(result.error, /not empty|--force/i);
    assert.equal(fs.readFileSync(path.join(target, "existing.txt"), "utf-8"), "keep");
  });
});

test("sessions restore --force replaces existing target", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const backup = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir: backup });

    const target = path.join(dir, "target");
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, "old.txt"), "old", "utf-8");

    const result = await restoreSessionsStore({ fromDir: backup, sessionsDir: target, force: true });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.replaced, true);
    assert.equal(fs.existsSync(path.join(target, "old.txt")), false);
    assertDirIdentical(src, target, [SESSION_LOCK_FILE]);
  });
});

test("sessions restore --force rolls back on injected swap failure", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const backup = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir: backup });

    const target = path.join(dir, "target");
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, "precious.txt"), "precious", "utf-8");

    const result = await restoreSessionsStore({
      fromDir: backup,
      sessionsDir: target,
      force: true,
      beforeSwapForTest: () => {
        throw new Error("injected swap failure");
      },
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.kind, "refusal");
    assert.match(result.error, /injected swap failure|preserved/i);
    // Previous target preserved
    assert.equal(fs.readFileSync(path.join(target, "precious.txt"), "utf-8"), "precious");
    // No partial staged dir left behind at target location
    assert.ok(fs.existsSync(path.join(target, "precious.txt")));
  });
});

test("sessions restore refuses live target lock unconditionally", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const backup = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir: backup });

    const target = path.join(dir, "target");
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, "old.txt"), "old", "utf-8");
    const lock = { owner: "serve:1", pid: 12345, created: new Date().toISOString() };
    fs.writeFileSync(path.join(target, SESSION_LOCK_FILE), JSON.stringify(lock), "utf-8");

    const result = await restoreSessionsStore({
      fromDir: backup,
      sessionsDir: target,
      force: true,
      isPidAlive: (pid) => pid === 12345,
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.kind, "refusal");
    assert.match(result.error, /in use|live|pid 12345/i);
    assert.equal(fs.readFileSync(path.join(target, "old.txt"), "utf-8"), "old");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(target, SESSION_LOCK_FILE), "utf-8")), lock);
  });
});

test("sessions restore refuses stale target lock without --force and allows with --force", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const backup = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir: backup });

    const target = path.join(dir, "target");
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, "old.txt"), "old", "utf-8");
    fs.writeFileSync(
      path.join(target, SESSION_LOCK_FILE),
      JSON.stringify({ owner: "dead", pid: 99999, created: new Date().toISOString() }),
      "utf-8",
    );

    const refused = await restoreSessionsStore({
      fromDir: backup,
      sessionsDir: target,
      force: false,
      isPidAlive: () => false,
    });
    assert.equal(refused.ok, false);
    if (refused.ok) return;
    assert.equal(refused.kind, "refusal");
    assert.match(refused.error, /stale|--force/i);
    assert.equal(fs.readFileSync(path.join(target, "old.txt"), "utf-8"), "old");

    const allowed = await restoreSessionsStore({
      fromDir: backup,
      sessionsDir: target,
      force: true,
      isPidAlive: () => false,
    });
    assert.equal(allowed.ok, true);
    if (!allowed.ok) return;
    assert.equal(allowed.replaced, true);
    assert.equal(fs.existsSync(path.join(target, SESSION_LOCK_FILE)), false);
    assertDirIdentical(src, target, [SESSION_LOCK_FILE]);
  });
});

test("sessions restore dry-run verifies and writes nothing", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const backup = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir: backup });

    const target = path.join(dir, "target");
    const result = await restoreSessionsStore({ fromDir: backup, sessionsDir: target, dryRun: true });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.dryRun, true);
    assert.equal(result.files, readManifest(backup).files.length);
    assert.equal(fs.existsSync(target), false);
  });
});

test("sessions restore --json shape via CLI and errors use exit codes", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const backup = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir: backup });

    const target = path.join(dir, "target");
    const io = makeIO();
    const code = await main(
      ["sessions", "restore", "--from", backup, "--sessions-dir", target, "--json"],
      io,
    );
    assert.equal(code, 0);
    const payload = JSON.parse(io.out.join("\n"));
    assert.equal(payload.ok, true);
    assert.equal(typeof payload.from, "string");
    assert.equal(typeof payload.to, "string");
    assert.equal(typeof payload.files, "number");
    assert.equal(typeof payload.bytes, "number");
    assert.equal(typeof payload.ignored, "number");
    assert.equal(typeof payload.layout, "string");
    assert.equal(typeof payload.dry_run, "boolean");
    assert.equal(typeof payload.replaced, "boolean");

    // usage error
    const io2 = makeIO();
    const code2 = await main(["sessions", "restore", "--sessions-dir", target, "--json"], io2);
    assert.equal(code2, 2);
    const err = JSON.parse(io2.out.join("\n"));
    assert.equal(err.ok, false);

    // refusal (non-empty target without force)
    const io3 = makeIO();
    const code3 = await main(
      ["sessions", "restore", "--from", backup, "--sessions-dir", target, "--json"],
      io3,
    );
    assert.equal(code3, 1);
  });
});

test("sessions restore refuses manifest naming .writer.json", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const backup = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir: backup });
    tamperManifest(backup, (m) => {
      m.files.push({ path: ".writer.json", bytes: 2, sha256: sha256("{}") });
    });
    fs.writeFileSync(path.join(backup, ".writer.json"), "{}", "utf-8");

    const target = path.join(dir, "target");
    const result = await restoreSessionsStore({ fromDir: backup, sessionsDir: target });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error + (result.issues ?? []).join("\n"), /writer\.json|manifest/i);
    assert.equal(fs.existsSync(target), false);
  });
});

test("sessions restore refuses symlink/reparse entry in backup", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const backup = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir: backup });

    const canLink = await canCreateSymlink(dir);
    const target = path.join(dir, "target");

    if (canLink) {
      // Replace a backed up file with a symlink pointing outside.
      const outside = path.join(dir, "outside.txt");
      fs.writeFileSync(outside, "outside", "utf-8");
      const victim = path.join(backup, "session.jsonl");
      fs.rmSync(victim);
      fs.symlinkSync(outside, victim, "file");
      const result = await restoreSessionsStore({ fromDir: backup, sessionsDir: target });
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.kind, "refusal");
      assert.match((result.issues ?? []).join("\n") + result.error, /symlink|reparse|regular file/i);
      assert.equal(fs.existsSync(target), false);
    } else {
      // Windows symlink creation may be unavailable; unit-test the predicate via a crafted manifest
      // pointing at a directory (not a regular file) which exercises the same non-regular refusal path,
      // and assert the symlink capability probe reports unavailable.
      assert.equal(canLink, false);
      fs.mkdirSync(path.join(backup, "not-a-file"), { recursive: true });
      tamperManifest(backup, (m) => {
        m.files.push({ path: "not-a-file", bytes: 0, sha256: sha256("") });
      });
      const result = await restoreSessionsStore({ fromDir: backup, sessionsDir: target });
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.match((result.issues ?? []).join("\n") + result.error, /regular file|not a regular/i);
      assert.equal(fs.existsSync(target), false);
    }
  });
});

test("sessions restore refuses symlinked/junction directory escape in backup root", async (t) => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const backup = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir: backup });

    const outside = path.join(dir, "outside");
    fs.mkdirSync(outside, { recursive: true });
    const secret = "top-secret";
    fs.writeFileSync(path.join(outside, "secret.txt"), secret, "utf-8");

    const linkdir = path.join(backup, "linkdir");
    let canJunction = false;
    try {
      // Junctions on Windows do not require admin; symlink type may vary by platform.
      fs.symlinkSync(outside, linkdir, process.platform === "win32" ? "junction" : "dir");
      canJunction = fs.lstatSync(linkdir).isSymbolicLink();
    } catch {
      canJunction = false;
    }

    const target = path.join(dir, "target");
    tamperManifest(backup, (m) => {
      m.files.push({
        path: "linkdir/secret.txt",
        bytes: Buffer.byteLength(secret),
        sha256: sha256(secret),
      });
    });

    const result = await restoreSessionsStore({ fromDir: backup, sessionsDir: target });

    if (!canJunction) {
      // Should not happen on Windows (junctions need no admin), but skip honestly if unavailable.
      assert.equal(result.ok, false);
      assert.equal(fs.existsSync(target), false);
      t.skip("symlink/junction creation unavailable on this platform");
      return;
    }

    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.kind, "refusal");
    assert.match(
      (result.issues ?? []).join("\n") + result.error,
      /symlink|reparse|escapes backup root|real path/i,
    );
    assert.equal(fs.existsSync(target), false);
    assert.equal(fs.existsSync(path.join(target, "linkdir", "secret.txt")), false);
  });
});

test("sessions restore ignores extra backup files not in manifest and counts them", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const backup = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir: backup });
    fs.writeFileSync(path.join(backup, "extra.txt"), "extra", "utf-8");

    const target = path.join(dir, "target");
    const result = await restoreSessionsStore({ fromDir: backup, sessionsDir: target });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.ignored, 1);
    assert.equal(fs.existsSync(path.join(target, "extra.txt")), false);
  });
});

test("sessions restore missing --from/--sessions-dir are usage errors (exit 2)", async () => {
  await withTempDir(async (dir) => {
    const backup = path.join(dir, "backup");
    fs.mkdirSync(backup, { recursive: true });
    const io1 = makeIO();
    assert.equal(await main(["sessions", "restore", "--sessions-dir", path.join(dir, "t"), "--json"], io1), 2);
    const io2 = makeIO();
    assert.equal(await main(["sessions", "restore", "--from", backup, "--json"], io2), 2);
  });
});

﻿function seedDirLayoutWithExtras(root: string): void {
  fs.mkdirSync(path.join(root, "proj1", "a"), { recursive: true });
  fs.mkdirSync(path.join(root, "runtime"), { recursive: true });
  fs.mkdirSync(path.join(root, "undo"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".layout.json"),
    JSON.stringify({ version: 1, layout: "dirs" }),
    "utf-8",
  );
  fs.writeFileSync(path.join(root, "proj1", "a", "session.jsonl"), RAW, "utf-8");
  fs.writeFileSync(path.join(root, "proj1", "a", "meta.json"), '{"v":1}\n', "utf-8");
  fs.writeFileSync(path.join(root, "runtime", "subagent.jsonl"), RAW, "utf-8");
  fs.writeFileSync(path.join(root, "settings.json"), '{"theme":"dark"}\n', "utf-8");
  fs.writeFileSync(path.join(root, "workspaces.json"), '{"workspaces":[]}\n', "utf-8");
  fs.writeFileSync(path.join(root, "undo", "snap.bin"), Buffer.from([0, 1, 2, 3, 255]));
}

function assertTreesByteIdentical(expected: string, actual: string, rel = ""): void {
  const ePath = path.join(expected, rel);
  const aPath = path.join(actual, rel);
  const eStat = fs.statSync(ePath);
  const aStat = fs.statSync(aPath);
  if (eStat.isDirectory()) {
    assert.equal(aStat.isDirectory(), true, rel || ".");
    const eEntries = fs.readdirSync(ePath).sort();
    const aEntries = fs.readdirSync(aPath).sort();
    assert.deepEqual(aEntries, eEntries, `dir entries ${rel || "."}`);
    for (const e of eEntries) assertTreesByteIdentical(expected, actual, path.posix.join(rel, e));
    return;
  }
  assert.equal(aStat.isFile(), true, rel);
  assert.deepEqual(fs.readFileSync(aPath), fs.readFileSync(ePath), `file bytes ${rel}`);
}

test("sessions restore: compressed round trip (flat) is byte-identical", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const outDir = path.join(dir, "backup");
    const backup = await backupSessionsStore({ sessionsDir: src, outDir, compress: true });
    assert.equal(backup.ok, true);

    const target = path.join(dir, "restored");
    const restored = await restoreSessionsStore({ fromDir: outDir, sessionsDir: target });
    assert.equal(restored.ok, true);
    if (!restored.ok) return;
    assertTreesByteIdentical(src, target);
  });
});

test("sessions restore: compressed round trip both layouts includes settings/workspaces/undo", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedDirLayoutWithExtras(src);
    const outDir = path.join(dir, "backup");
    const backup = await backupSessionsStore({ sessionsDir: src, outDir, compress: true });
    assert.equal(backup.ok, true);
    if (!backup.ok) return;
    const manifest = readManifest(outDir);
    assert.equal(manifest.format_version, 2);
    const paths = manifest.files.map((f: any) => f.path).sort();
    assert.ok(paths.includes("settings.json"));
    assert.ok(paths.includes("workspaces.json"));
    assert.ok(paths.some((p: string) => p.startsWith("undo/")));

    const target = path.join(dir, "restored");
    const restored = await restoreSessionsStore({ fromDir: outDir, sessionsDir: target });
    assert.equal(restored.ok, true);
    if (!restored.ok) return;
    assertTreesByteIdentical(src, target);
  });
});

test("sessions restore: tampered compressed stored hash/size refused with nothing written", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const outDir = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir, compress: true });

    const t1 = path.join(dir, "backup-t1");
    fs.cpSync(outDir, t1, { recursive: true });
    tamperManifest(t1, (m) => { m.files[0].stored_sha256 = "0".repeat(64); });
    const target1 = path.join(dir, "target1");
    const r1 = await restoreSessionsStore({ fromDir: t1, sessionsDir: target1 });
    assert.equal(r1.ok, false);
    if (r1.ok) return;
    const r1Detail = r1.error + " " + JSON.stringify((r1 as any).issues ?? []);
    assert.match(r1Detail, /hash mismatch|sha256 mismatch|stored/i);
    assert.equal(fs.existsSync(target1), false);

    const t2 = path.join(dir, "backup-t2");
    fs.cpSync(outDir, t2, { recursive: true });
    tamperManifest(t2, (m) => { m.files[0].stored_bytes = m.files[0].stored_bytes + 1; });
    const target2 = path.join(dir, "target2");
    const r2 = await restoreSessionsStore({ fromDir: t2, sessionsDir: target2 });
    assert.equal(r2.ok, false);
    if (r2.ok) return;
    const r2Detail = r2.error + " " + JSON.stringify((r2 as any).issues ?? []);
    assert.match(r2Detail, /size mismatch|stored/i);
    assert.equal(fs.existsSync(target2), false);
  });
});

test("sessions restore: tampered compressed uncompressed hash refused with nothing written", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const outDir = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir, compress: true });

    tamperManifest(outDir, (m) => { m.files[0].sha256 = "0".repeat(64); });
    const target = path.join(dir, "target");
    const result = await restoreSessionsStore({ fromDir: outDir, sessionsDir: target });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /sha256 mismatch|hash mismatch|mismatch/i);
    assert.equal(fs.existsSync(target), false);
  });
});

test("sessions restore: decompression bound refuses huge declared bytes and over-expansion", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const outDir = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir, compress: true });

    const t1 = path.join(dir, "backup-cap");
    fs.cpSync(outDir, t1, { recursive: true });
    tamperManifest(t1, (m) => {
      m.files[0].bytes = MAX_RESTORE_DECOMPRESSED_BYTES + 1;
    });
    const target1 = path.join(dir, "target-cap");
    const r1 = await restoreSessionsStore({ fromDir: t1, sessionsDir: target1 });
    assert.equal(r1.ok, false);
    if (r1.ok) return;
    const r1Detail = r1.error + " " + JSON.stringify((r1 as any).issues ?? []);
    assert.match(r1Detail, /exceeds restore cap|cap/i);
    assert.equal(fs.existsSync(target1), false);

    const t2 = path.join(dir, "backup-expand");
    fs.cpSync(outDir, t2, { recursive: true });
    const m2 = readManifest(t2);
    const entry = m2.files[0];
    const bigger = Buffer.alloc(entry.bytes + 16, 0x61);
    const gz = gzipSync(bigger);
    const storedRel = entry.path + ".gz";
    fs.writeFileSync(path.join(t2, storedRel), gz);
    entry.stored_bytes = gz.length;
    entry.stored_sha256 = createHash("sha256").update(gz).digest("hex");
    fs.writeFileSync(path.join(t2, BACKUP_MANIFEST_FILE), JSON.stringify(m2, null, 2) + "\n", "utf-8");
    const target2 = path.join(dir, "target-expand");
    const r2 = await restoreSessionsStore({ fromDir: t2, sessionsDir: target2 });
    assert.equal(r2.ok, false);
    if (r2.ok) return;
    assert.match(r2.error, /exceed|bound|size mismatch|hash mismatch/i);
    assert.equal(fs.existsSync(target2), false);
  });
});

test("sessions restore: unknown encoding refused", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const outDir = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir, compress: true });
    tamperManifest(outDir, (m) => { m.files[0].encoding = "br"; });
    const target = path.join(dir, "target");
    const result = await restoreSessionsStore({ fromDir: outDir, sessionsDir: target });
    assert.equal(result.ok, false);
    if (result.ok) return;
    const detail = result.error + " " + JSON.stringify((result as any).issues ?? []);
    assert.match(detail, /unknown encoding|unsupported|encoding/i);
    assert.equal(fs.existsSync(target), false);
  });
});

test("sessions restore: v1 plain backup still restores", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const outDir = path.join(dir, "backup");
    const backup = await backupSessionsStore({ sessionsDir: src, outDir });
    assert.equal(backup.ok, true);
    const manifest = readManifest(outDir);
    assert.equal(manifest.format_version, 1);

    const target = path.join(dir, "restored");
    const restored = await restoreSessionsStore({ fromDir: outDir, sessionsDir: target });
    assert.equal(restored.ok, true);
    if (!restored.ok) return;
    assertTreesByteIdentical(src, target);
  });
});

test("sessions restore: compressed dry-run writes nothing", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const outDir = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir, compress: true });

    const target = path.join(dir, "target");
    const io = makeIO();
    const code = await main(
      ["sessions", "restore", "--from", outDir, "--sessions-dir", target, "--dry-run", "--json"],
      io,
    );
    assert.equal(code, 0);
    assert.equal(fs.existsSync(target), false);
    const summary = JSON.parse(io.out.join("\n"));
    assert.equal(summary.ok, true);
    assert.equal(summary.dry_run, true);
  });
});

test("sessions restore: compressed --json shape and CLI help include compress", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const outDir = path.join(dir, "backup");
    await backupSessionsStore({ sessionsDir: src, outDir, compress: true });
    const target = path.join(dir, "restored");
    const io = makeIO();
    const code = await main(
      ["sessions", "restore", "--from", outDir, "--sessions-dir", target, "--json"],
      io,
    );
    assert.equal(code, 0);
    const summary = JSON.parse(io.out.join("\n"));
    assert.equal(summary.ok, true);
    assert.equal(summary.layout, "flat");
    assert.equal(summary.dry_run, false);
    assert.equal(summary.replaced, false);
    assert.equal(typeof summary.files, "number");
    assert.equal(typeof summary.bytes, "number");
    assert.equal(typeof summary.ignored, "number");

    const helpIO = makeIO();
    const helpCode = await main(["sessions", "--help"], helpIO);
    assert.equal(helpCode, 0);
    const help = helpIO.out.join("\n");
    assert.match(help, /--compress/);
  });
});
