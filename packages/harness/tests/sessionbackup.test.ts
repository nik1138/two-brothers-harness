/**
 * `sessions backup` quiescent snapshot command and core backup logic.
 *
 * Hermetic: temp dirs, no network, no TTY. Covers flat and dir layouts,
 * manifest fields, lock refusal/--force, --dry-run, non-empty out, output-inside-source,
 * .writer.json exclusion, source unchanged, failure leaves no final tree, missing/corrupt store.
 *
 * Run with: node --test tests/sessionbackup.test.ts
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { main, type CliIO } from "../src/cli.ts";
import { backupSessionsStore, BACKUP_MANIFEST_FILE } from "../src/sessionbackup.ts";
import { SESSION_LOCK_FILE, SessionLayout, projectKeyFor } from "../src/sessionlayout.ts";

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-sessions-backup-"));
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
  fs.mkdirSync(path.join(dir, "undo"), { recursive: true });
  fs.writeFileSync(path.join(dir, "undo", "note.txt"), "undo", "utf-8");
  fs.mkdirSync(path.join(dir, "spill"), { recursive: true });
  fs.mkdirSync(path.join(dir, "subagents"), { recursive: true });
}

function readManifest(outDir: string): any {
  return JSON.parse(fs.readFileSync(path.join(outDir, BACKUP_MANIFEST_FILE), "utf-8"));
}

test("sessions backup flat layout copies files and writes manifest", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const out = path.join(dir, "backup");
    seedFlat(src);
    const before = fs.readFileSync(path.join(src, "session.jsonl"), "utf-8");
    const io = makeIO();
    const code = await main(["sessions", "backup", "--sessions-dir", src, "--out", out, "--json"], io);
    assert.equal(code, 0, io.err.join("\n"));
    const summary = JSON.parse(io.out.join("\n"));
    assert.equal(summary.ok, true);
    assert.equal(summary.dryRun, false);
    assert.equal(summary.manifest.layout, "flat");
    assert.equal(summary.manifest.source, path.resolve(src));
    assert.equal(typeof summary.manifest.format_version, "number");
    assert.equal(typeof summary.manifest.created_at, "string");
    assert.equal(typeof summary.manifest.package_version, "string");
    assert.ok(Array.isArray(summary.manifest.files));
    assert.ok(summary.manifest.totals.files >= 5);
    assert.ok(summary.manifest.totals.bytes > 0);
    // manifest exists last in out
    const manifest = readManifest(out);
    const file = manifest.files.find((f: any) => f.path === "session.jsonl");
    assert.ok(file);
    assert.equal(file.bytes, Buffer.byteLength(RAW));
    assert.equal(file.sha256, sha256(RAW));
    // source unchanged
    assert.equal(fs.readFileSync(path.join(src, "session.jsonl"), "utf-8"), before);
    assert.equal(fs.existsSync(path.join(src, SESSION_LOCK_FILE)), false);
  });
});

test("sessions backup dir layout includes project/session files and reserved dirs", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const out = path.join(dir, "backup");
    seedDirs(src);
    const io = makeIO();
    const code = await main(["sessions", "backup", "--sessions-dir", src, "--out", out, "--json"], io);
    assert.equal(code, 0, io.err.join("\n"));
    const summary = JSON.parse(io.out.join("\n"));
    assert.equal(summary.manifest.layout, "dirs");
    const paths = summary.manifest.files.map((f: any) => f.path);
    assert.ok(paths.includes(".layout.json"));
    assert.ok(paths.includes("settings.json"));
    assert.ok(paths.includes("workspaces.json"));
    assert.ok(paths.some((p: string) => p.endsWith("session.jsonl")));
    assert.ok(paths.some((p: string) => p.endsWith("meta.json")));
    assert.ok(paths.some((p: string) => p.endsWith("events.jsonl")));
    assert.ok(paths.includes("undo/note.txt"));
    // reserved dirs reported
    const roots = summary.manifest.included_roots.map((r: any) => r.path);
    assert.ok(roots.includes("undo"));
    assert.ok(roots.includes("spill"));
    assert.ok(roots.includes("subagents"));
  });
});

test("sessions backup --dry-run writes nothing and reports lock status", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const out = path.join(dir, "backup");
    seedFlat(src);
    const io = makeIO();
    const code = await main(["sessions", "backup", "--sessions-dir", src, "--out", out, "--dry-run", "--json"], io);
    assert.equal(code, 0, io.err.join("\n"));
    const summary = JSON.parse(io.out.join("\n"));
    assert.equal(summary.ok, true);
    assert.equal(summary.dryRun, true);
    assert.equal("compressed" in summary, false);
    assert.ok(Array.isArray(summary.notes));
    assert.ok(summary.notes.some((n: string) => /lock/i.test(n)));
    assert.equal(fs.existsSync(out), false);
    // source unchanged
    assert.equal(fs.existsSync(path.join(src, "session.jsonl")), true);
  });
});

test("sessions backup refuses live writer lock without --force", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const out = path.join(dir, "backup");
    seedFlat(src);
    const layout = new SessionLayout(src);
    const release = layout.acquireWriterLock("test");
    try {
      const io = makeIO();
      const code = await main(["sessions", "backup", "--sessions-dir", src, "--out", out, "--json"], io);
      assert.equal(code, 1);
      const err = JSON.parse(io.out.join("\n"));
      assert.equal(err.ok, false);
      assert.match(err.error, /in use|locked/i);
    } finally {
      release();
    }
  });
});

test("sessions backup --force bypasses lock", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const out = path.join(dir, "backup");
    seedFlat(src);
    const layout = new SessionLayout(src);
    const release = layout.acquireWriterLock("test");
    try {
      const io = makeIO();
      const code = await main(["sessions", "backup", "--sessions-dir", src, "--out", out, "--force", "--json"], io);
      assert.equal(code, 0, io.err.join("\n"));
      const summary = JSON.parse(io.out.join("\n"));
      assert.equal(summary.ok, true);
      assert.ok(summary.notes.some((n: string) => /--force/i.test(n)));
      assert.equal(fs.existsSync(path.join(out, BACKUP_MANIFEST_FILE)), true);
    } finally {
      release();
    }
  });
});

test("sessions backup refuses non-empty --out unless --force", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const out = path.join(dir, "backup");
    seedFlat(src);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, "existing.txt"), "x", "utf-8");
    const io = makeIO();
    const code = await main(["sessions", "backup", "--sessions-dir", src, "--out", out, "--json"], io);
    assert.equal(code, 1);
    const err = JSON.parse(io.out.join("\n"));
    assert.equal(err.ok, false);
    assert.match(err.error, /not empty|--force/i);
    // existing file untouched
    assert.equal(fs.readFileSync(path.join(out, "existing.txt"), "utf-8"), "x");
  });
});

test("sessions backup --force replaces non-empty --out safely", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const out = path.join(dir, "backup");
    seedFlat(src);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, "old.txt"), "old", "utf-8");
    const io = makeIO();
    const code = await main(["sessions", "backup", "--sessions-dir", src, "--out", out, "--force", "--json"], io);
    assert.equal(code, 0, io.err.join("\n"));
    assert.equal(fs.existsSync(path.join(out, BACKUP_MANIFEST_FILE)), true);
    assert.equal(fs.existsSync(path.join(out, "old.txt")), false);
  });
});

test("sessions backup --force failed replacement preserves prior output", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const out = path.join(dir, "backup");
    seedFlat(src);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, "old.txt"), "old", "utf-8");
    const result = await backupSessionsStore({
      sessionsDir: src,
      outDir: out,
      force: true,
      beforeRenameForTest: (_staging, outDir) => {
        // Block rename by occupying the destination with a non-empty directory.
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, "blocker"), "x", "utf-8");
      },
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /previous backup preserved at:/);
    const m = result.error.match(/previous backup preserved at: (.+?)( \(|$)/);
    assert.ok(m, result.error);
    const preserved = m[1].trim();
    assert.equal(fs.existsSync(preserved), true);
    assert.equal(fs.readFileSync(path.join(preserved, "old.txt"), "utf-8"), "old");
    // No partial final tree at out
    assert.equal(fs.existsSync(path.join(out, BACKUP_MANIFEST_FILE)), false);
  });
});

test("sessions backup refuses output inside source", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const out = path.join(src, "backup");
    const io = makeIO();
    const code = await main(["sessions", "backup", "--sessions-dir", src, "--out", out, "--json"], io);
    assert.equal(code, 1);
    const err = JSON.parse(io.out.join("\n"));
    assert.equal(err.ok, false);
    assert.match(err.error, /inside|--out|--sessions-dir/i);
    assert.equal(fs.existsSync(out), false);
  });
});

test("sessions backup excludes .writer.json and never copies live lock", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const out = path.join(dir, "backup");
    seedFlat(src);
    // create a stale lock file (no live process owns it in this test's sense? use a dead pid)
    fs.writeFileSync(path.join(src, SESSION_LOCK_FILE), JSON.stringify({ owner: "test", pid: 999999999, created: new Date().toISOString() }), "utf-8");
    const io = makeIO();
    const code = await main(["sessions", "backup", "--sessions-dir", src, "--out", out, "--json"], io);
    assert.equal(code, 0, io.err.join("\n"));
    assert.equal(fs.existsSync(path.join(out, SESSION_LOCK_FILE)), false);
    const summary = JSON.parse(io.out.join("\n"));
    const excluded = summary.manifest.excluded;
    assert.ok(excluded.some((e: any) => e.path === SESSION_LOCK_FILE));
  });
});

test("sessions backup leaves source unchanged", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const out = path.join(dir, "backup");
    seedFlat(src);
    const before = fs.readdirSync(src).sort();
    const beforeContent = fs.readFileSync(path.join(src, "session.jsonl"), "utf-8");
    const io = makeIO();
    const code = await main(["sessions", "backup", "--sessions-dir", src, "--out", out, "--json"], io);
    assert.equal(code, 0, io.err.join("\n"));
    const after = fs.readdirSync(src).sort();
    assert.deepEqual(after, before);
    assert.equal(fs.readFileSync(path.join(src, "session.jsonl"), "utf-8"), beforeContent);
  });
});

test("sessions backup on failure leaves no final tree", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    // Make staging creation fail: parent of --out is a regular file.
    const blocker = path.join(dir, "not-a-dir");
    fs.writeFileSync(blocker, "x", "utf-8");
    const out = path.join(blocker, "backup");
    const io = makeIO();
    const code = await main(["sessions", "backup", "--sessions-dir", src, "--out", out, "--json"], io);
    assert.notEqual(code, 0);
    assert.equal(fs.existsSync(out), false);
  });
});

test("sessions backup missing sessions dir fails cleanly", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "missing");
    const out = path.join(dir, "backup");
    const io = makeIO();
    const code = await main(["sessions", "backup", "--sessions-dir", src, "--out", out, "--json"], io);
    assert.equal(code, 2);
    const err = JSON.parse(io.out.join("\n"));
    assert.equal(err.ok, false);
    assert.match(err.error, /not found|missing/i);
    assert.equal(fs.existsSync(out), false);
  });
});

test("sessions backup corrupt store fails cleanly", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const out = path.join(dir, "backup");
    fs.mkdirSync(src, { recursive: true });
    // corrupt layout marker
    fs.writeFileSync(path.join(src, ".layout.json"), "{not json", "utf-8");
    const io = makeIO();
    const code = await main(["sessions", "backup", "--sessions-dir", src, "--out", out, "--json"], io);
    // layout detection should be tolerant ("unknown") or fail cleanly; either way no partial final tree
    if (code === 0) {
      const summary = JSON.parse(io.out.join("\n"));
      assert.ok(["flat", "dirs", "unknown"].includes(summary.manifest.layout));
    } else {
      assert.equal(fs.existsSync(path.join(out, BACKUP_MANIFEST_FILE)), false);
    }
  });
});


test("sessions backup includes unknown top-level file as unknown-included", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const out = path.join(dir, "backup");
    seedFlat(src);
    fs.writeFileSync(path.join(src, "mystery.bin"), "hello", "utf-8");
    const io = makeIO();
    const code = await main(["sessions", "backup", "--sessions-dir", src, "--out", out, "--json"], io);
    assert.equal(code, 0, io.err.join("\n"));
    const summary = JSON.parse(io.out.join("\n"));
    const paths = summary.manifest.files.map((f: any) => f.path);
    assert.ok(paths.includes("mystery.bin"));
    const root = summary.manifest.included_roots.find((r: any) => r.path === "mystery.bin");
    assert.ok(root);
    assert.equal(root.kind, "unknown-included");
  });
});

test("sessions backup refuses source inside --out", async () => {
  await withTempDir(async (dir) => {
    const out = path.join(dir, "out");
    const src = path.join(out, "sessions");
    seedFlat(src);
    const io = makeIO();
    const code = await main(["sessions", "backup", "--sessions-dir", src, "--out", out, "--json"], io);
    assert.equal(code, 1);
    const err = JSON.parse(io.out.join("\n"));
    assert.equal(err.ok, false);
    assert.match(err.error, /inside|--sessions-dir|--out/i);
  });
});

test("sessions backup skips symlink escaping sessions root", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const out = path.join(dir, "backup");
    seedFlat(src);
    const outside = path.join(dir, "outside.txt");
    fs.writeFileSync(outside, "outside", "utf-8");
    const linkPath = path.join(src, "escape-link.txt");
    try {
      fs.symlinkSync(outside, linkPath, "file");
    } catch {
      return; // skip if cannot create symlink (no privilege)
    }
    const io = makeIO();
    const code = await main(["sessions", "backup", "--sessions-dir", src, "--out", out, "--json"], io);
    assert.equal(code, 0, io.err.join("\n"));
    const summary = JSON.parse(io.out.join("\n"));
    assert.ok(summary.manifest.excluded.some((e: any) => e.path === "escape-link.txt" && /escapes|symlink/i.test(e.reason)));
    assert.ok(!summary.manifest.files.some((f: any) => f.path === "escape-link.txt"));
  });
});

test("sessions backup missing --out is usage error exit 2", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const io = makeIO();
    const code = await main(["sessions", "backup", "--sessions-dir", src, "--json"], io);
    assert.equal(code, 2);
  });
});

test("sessions backup missing --sessions-dir is usage error exit 2", async () => {
  await withTempDir(async (dir) => {
    const out = path.join(dir, "backup");
    const io = makeIO();
    const code = await main(["sessions", "backup", "--out", out, "--json"], io);
    assert.equal(code, 2);
  });
});

test("sessions backup --compress writes v2 manifest with gzip entries and .gz files", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const outDir = path.join(dir, "backup");

    const result = await backupSessionsStore({ sessionsDir: src, outDir, compress: true });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.compressed, true);

    const manifest = readManifest(outDir);
    assert.equal(manifest.format_version, 2);
    assert.equal(manifest.compressed, true);
    assert.equal(typeof manifest.totals.stored_bytes, "number");
    assert.ok(manifest.totals.stored_bytes > 0);
    assert.ok(manifest.files.length > 0);
    for (const f of manifest.files) {
      assert.equal(f.encoding, "gzip");
      assert.equal(typeof f.stored_bytes, "number");
      assert.match(f.stored_sha256, /^[a-f0-9]{64}$/);
      // Logical path stored; compressed file is on disk with .gz suffix.
      assert.equal(fs.existsSync(path.join(outDir, f.path)), false);
      assert.equal(fs.existsSync(path.join(outDir, f.path + ".gz")), true);
      const stored = fs.readFileSync(path.join(outDir, f.path + ".gz"));
      assert.equal(stored.length, f.stored_bytes);
      assert.equal(sha256(stored), f.stored_sha256);
    }
  });
});

test("sessions backup plain stays v1 byte-identical shape (no compression fields)", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const outDir = path.join(dir, "backup");

    const result = await backupSessionsStore({ sessionsDir: src, outDir });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.compressed, false);

    const manifest = readManifest(outDir);
    assert.equal(manifest.format_version, 1);
    assert.equal(manifest.compressed, undefined);
    assert.equal(manifest.totals.stored_bytes, undefined);
    for (const f of manifest.files) {
      assert.equal(f.encoding, undefined);
      assert.equal(f.stored_bytes, undefined);
      assert.equal(f.stored_sha256, undefined);
      assert.deepEqual(Object.keys(f).sort(), ["bytes", "path", "sha256"].sort());
      // Plain copy is byte-identical.
      const srcBytes = fs.readFileSync(path.join(src, f.path));
      const outBytes = fs.readFileSync(path.join(outDir, f.path));
      assert.deepEqual(outBytes, srcBytes);
    }
  });
});

test("sessions backup --compress --dry-run reports compressed mode and writes nothing", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const outDir = path.join(dir, "backup");
    const io = makeIO();
    const code = await main(
      ["sessions", "backup", "--sessions-dir", src, "--out", outDir, "--compress", "--dry-run", "--json"],
      io,
    );
    assert.equal(code, 0);
    assert.equal(fs.existsSync(outDir), false);
    const summary = JSON.parse(io.out.join("\n"));
    assert.equal(summary.ok, true);
    assert.equal(summary.dryRun, true);
    assert.equal(summary.compressed, true);
    assert.equal(summary.manifest.format_version, 2);
    assert.equal(summary.manifest.compressed, true);
    for (const f of summary.manifest.files) {
      assert.equal(f.encoding, "gzip");
      assert.equal(typeof f.stored_bytes, "number");
      assert.equal(typeof f.stored_sha256, "string");
    }
  });
});

test("sessions backup --compress --json reports compressed true and per-file encoding", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const outDir = path.join(dir, "backup");
    const io = makeIO();
    const code = await main(
      ["sessions", "backup", "--sessions-dir", src, "--out", outDir, "--compress", "--json"],
      io,
    );
    assert.equal(code, 0);
    const summary = JSON.parse(io.out.join("\n"));
    assert.equal(summary.compressed, true);
    assert.equal(summary.manifest.format_version, 2);
    for (const f of summary.manifest.files) assert.equal(f.encoding, "gzip");
  });
});

test("sessions backup --compress with existing non-empty --out keeps refuse/--force behavior", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src);
    const outDir = path.join(dir, "backup");
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, "keep.txt"), "x", "utf-8");

    const refused = await backupSessionsStore({ sessionsDir: src, outDir, compress: true });
    assert.equal(refused.ok, false);
    if (refused.ok) return;
    assert.equal(refused.kind, "refusal");
    assert.match(refused.error, /--force/);

    const forced = await backupSessionsStore({ sessionsDir: src, outDir, compress: true, force: true });
    assert.equal(forced.ok, true);
    assert.equal(fs.existsSync(path.join(outDir, "keep.txt")), false);
    assert.equal(readManifest(outDir).format_version, 2);
  });
});
