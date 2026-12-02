/**
 * `sessions gc` - bounded retention for derived session-store artifacts.
 *
 * Hermetic: temp dirs, in-process CLI (`main(argv, io)`), no network.
 * Covers the spec cases: old vs new mtimes per category, dry-run, live-lock
 * refusal, protected paths untouched, symlink/reparse not followed, invalid N
 * exit 2, JSON shape, partial unreadable fail-soft, empty-dir cleanup only
 * when empty.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { main, type CliIO } from "../src/cli.ts";
import { SessionLayout } from "../src/sessionlayout.ts";

function makeIO(): CliIO & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, log: (line) => out.push(line), error: (line) => err.push(line) };
}

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-sessions-gc-"));
  try {
    await fn(dir);
  } finally {
    try {
      // Best-effort permission restore for Windows/unix cleanup.
      restorePermissions(dir);
    } catch {
      // ignore
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function restorePermissions(root: string): void {
  if (process.platform === "win32") {
    // Remove deny ACEs and grant full control; best effort before traversal.
    spawnSync("icacls", [root, "/reset", "/T", "/C", "/Q"], {
      stdio: "ignore",
      windowsHide: true,
    });
    spawnSync("icacls", [root, "/grant", "*S-1-1-0:(OI)(CI)F", "/T", "/C", "/Q"], {
      stdio: "ignore",
      windowsHide: true,
    });
  }
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cur);
    } catch {
      continue;
    }
    try {
      fs.chmodSync(cur, 0o777);
    } catch {
      // ignore
    }
    if (st.isDirectory() && !st.isSymbolicLink()) {
      try {
        for (const e of fs.readdirSync(cur)) stack.push(path.join(cur, e));
      } catch {
        // ignore
      }
    }
  }
}

function writeFileAt(file: string, content: string, mtimeMs: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf-8");
  const d = new Date(mtimeMs);
  fs.utimesSync(file, d, d);
}

function setMtime(target: string, mtimeMs: number): void {
  const d = new Date(mtimeMs);
  fs.utimesSync(target, d, d);
}

const DAY_MS = 24 * 60 * 60 * 1000;

function oldMs(daysOld: number): number {
  return Date.now() - daysOld * DAY_MS;
}

function makeUnreadable(dir: string): boolean {
  try {
    fs.chmodSync(dir, 0o000);
  } catch {
    // ignore
  }
  if (process.platform === "win32") {
    // Deny directory listing/read on Windows; ignore failures.
    spawnSync("icacls", [dir, "/deny", "*S-1-1-0:(RD,REA,RC)", "/T", "/Q"], {
      stdio: "ignore",
      windowsHide: true,
    });
  }
  try {
    fs.readdirSync(dir);
    return false; // still readable
  } catch {
    return true;
  }
}

test("sessions gc: old vs new mtimes per category, reports counts/bytes", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    // Old files (> 10 days) and new files (< 10 days) in every category.
    writeFileAt(path.join(sessionsDir, "undo", "old.bin"), "old-undo", oldMs(20));
    writeFileAt(path.join(sessionsDir, "undo", "new.bin"), "new-undo", oldMs(2));
    writeFileAt(path.join(sessionsDir, "spill", "old.txt"), "old-spill", oldMs(11));
    writeFileAt(path.join(sessionsDir, "spill", "new.txt"), "new-spill", oldMs(1));
    writeFileAt(path.join(sessionsDir, "runtime", "old.events.jsonl"), "old-rt", oldMs(30));
    writeFileAt(path.join(sessionsDir, "runtime", "new.events.jsonl"), "new-rt", oldMs(5));
    writeFileAt(path.join(sessionsDir, "subagents", "old.log"), "old-sub", oldMs(15));
    writeFileAt(path.join(sessionsDir, "subagents", "new.log"), "new-sub", oldMs(3));

    const io = makeIO();
    const code = await main(
      ["sessions", "gc", "--sessions-dir", sessionsDir, "--older-than-days", "10", "--json"],
      io,
    );
    assert.equal(code, 0, io.err.join("\n"));
    const report = JSON.parse(io.out.join("\n"));
    assert.equal(report.olderThanDays, 10);
    assert.equal(report.dryRun, false);
    assert.equal(report.totals.files, 4);
    assert.equal(report.totals.removed, 4);
    assert.equal(report.totals.failed, 0);

    const byCat = Object.fromEntries(report.categories.map((c: any) => [c.category, c]));
    for (const cat of ["undo", "spill", "runtime", "subagents"]) {
      assert.equal(byCat[cat].files, 1, cat);
      assert.equal(byCat[cat].removed, 1, cat);
      assert.equal(byCat[cat].failed, 0, cat);
    }

    // Old gone, new kept.
    assert.equal(fs.existsSync(path.join(sessionsDir, "undo", "old.bin")), false);
    assert.equal(fs.existsSync(path.join(sessionsDir, "undo", "new.bin")), true);
    assert.equal(fs.existsSync(path.join(sessionsDir, "spill", "old.txt")), false);
    assert.equal(fs.existsSync(path.join(sessionsDir, "spill", "new.txt")), true);
    assert.equal(fs.existsSync(path.join(sessionsDir, "runtime", "old.events.jsonl")), false);
    assert.equal(fs.existsSync(path.join(sessionsDir, "runtime", "new.events.jsonl")), true);
    assert.equal(fs.existsSync(path.join(sessionsDir, "subagents", "old.log")), false);
    assert.equal(fs.existsSync(path.join(sessionsDir, "subagents", "new.log")), true);
  });
});

test("sessions gc: --dry-run reports only and leaves everything", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    const oldUndo = path.join(sessionsDir, "undo", "old.bin");
    const oldSpill = path.join(sessionsDir, "spill", "old.txt");
    const oldRt = path.join(sessionsDir, "runtime", "old.events.jsonl");
    const oldSub = path.join(sessionsDir, "subagents", "old.log");
    writeFileAt(oldUndo, "old-undo", oldMs(20));
    writeFileAt(oldSpill, "old-spill", oldMs(20));
    writeFileAt(oldRt, "old-rt", oldMs(20));
    writeFileAt(oldSub, "old-sub", oldMs(20));

    const io = makeIO();
    const code = await main(
      ["sessions", "gc", "--sessions-dir", sessionsDir, "--older-than-days", "5", "--dry-run", "--json"],
      io,
    );
    assert.equal(code, 0, io.err.join("\n"));
    const report = JSON.parse(io.out.join("\n"));
    assert.equal(report.dryRun, true);
    assert.equal(report.totals.files, 4);
    assert.equal(report.totals.removed, 0);
    assert.equal(report.totals.failed, 0);
    for (const cat of report.categories) {
      assert.equal(cat.removed, 0);
    }
    assert.equal(fs.existsSync(oldUndo), true);
    assert.equal(fs.existsSync(oldSpill), true);
    assert.equal(fs.existsSync(oldRt), true);
    assert.equal(fs.existsSync(oldSub), true);
  });
});

test("sessions gc: refuses live writer lock (exit 1)", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    writeFileAt(path.join(sessionsDir, "spill", "old.txt"), "old", oldMs(20));

    const layout = new SessionLayout(sessionsDir);
    const release = layout.acquireWriterLock("serve");
    try {
      const io = makeIO();
      const code = await main(
        ["sessions", "gc", "--sessions-dir", sessionsDir, "--older-than-days", "1", "--json"],
        io,
      );
      assert.equal(code, 1);
      const report = JSON.parse(io.out.join("\n"));
      assert.equal(report.ok, false);
      assert.equal(report.exitCode, 1);
      assert.match(String(report.error), /in use|locked|writer/i);
      // File must remain.
      assert.equal(fs.existsSync(path.join(sessionsDir, "spill", "old.txt")), true);
    } finally {
      release();
    }
  });
});

test("sessions gc: never touches sessions/meta/settings/workspaces/layout/lock/trash", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });

    // Protected files/dirs - all old mtimes where applicable.
    const protectedPaths: Array<{ p: string; content: string; isDir?: boolean }> = [
      { p: path.join(sessionsDir, "a.jsonl"), content: '{"v":1}\n' },
      { p: path.join(sessionsDir, "b.meta.json"), content: '{"title":"x"}' },
      { p: path.join(sessionsDir, "settings.json"), content: '{"version":1}' },
      { p: path.join(sessionsDir, "workspaces.json"), content: '{"version":1,"workspaces":[]}' },
      { p: path.join(sessionsDir, ".layout.json"), content: '{"version":1,"layout":"dirs"}' },
      { p: path.join(sessionsDir, ".writer.json"), content: '{"owner":"x","pid":99999999,"created":"2020-01-01T00:00:00Z"}' },
      { p: path.join(sessionsDir, "trash", "old.jsonl"), content: "trash\n" },
      { p: path.join(sessionsDir, "nested", "keep.txt"), content: "keep\n" },
    ];
    for (const item of protectedPaths) {
      fs.mkdirSync(path.dirname(item.p), { recursive: true });
      fs.writeFileSync(item.p, item.content, "utf-8");
      setMtime(item.p, oldMs(100));
    }
    // Also set dir mtimes old.
    setMtime(path.join(sessionsDir, "trash"), oldMs(100));
    setMtime(path.join(sessionsDir, "nested"), oldMs(100));

    // A GC-eligible old file so GC has work to do.
    writeFileAt(path.join(sessionsDir, "spill", "old.txt"), "old", oldMs(30));

    const io = makeIO();
    const code = await main(
      ["sessions", "gc", "--sessions-dir", sessionsDir, "--older-than-days", "1", "--json"],
      io,
    );
    // The stale .writer.json from 2020 with dead pid should not block GC (lock
    // acquisition treats dead-pid lock as reclaimable per SessionLayout), but
    // the file itself must not be deleted by GC. Acquire may reclaim it; either
    // way GC must not delete protected content. We only assert protected files
    // that are not the lock are unchanged; lock may be replaced by GC lock.
    assert.equal(code, 0, io.err.join("\n") + "\n" + io.out.join("\n"));

    for (const item of protectedPaths) {
      if (item.p.endsWith(".writer.json")) continue; // lock file managed by lock protocol
      assert.equal(fs.existsSync(item.p), true, `protected missing: ${item.p}`);
      assert.equal(fs.readFileSync(item.p, "utf-8"), item.content, `protected changed: ${item.p}`);
    }
    // GC-eligible file removed.
    assert.equal(fs.existsSync(path.join(sessionsDir, "spill", "old.txt")), false);
  });
});

test("sessions gc: symlink/reparse not followed", async (t) => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    const outside = path.join(dir, "outside");
    fs.mkdirSync(outside, { recursive: true });
    const outsideFile = path.join(outside, "important.txt");
    fs.writeFileSync(outsideFile, "do not delete", "utf-8");
    setMtime(outsideFile, oldMs(100));

    // A directory junction/symlink inside a GC category pointing outside.
    const spillDir = path.join(sessionsDir, "spill");
    fs.mkdirSync(spillDir, { recursive: true });
    const linkPath = path.join(spillDir, "escape-dir");

    let linkCreated = false;
    try {
      // junction works on Windows without admin; dir symlink on unix.
      const type = process.platform === "win32" ? "junction" : "dir";
      fs.symlinkSync(outside, linkPath, type);
      linkCreated = true;
    } catch (err) {
      t.skip(`cannot create directory symlink/junction: ${String(err)}`);
      return;
    }
    assert.equal(linkCreated, true);

    // Also try a file symlink inside the category.
    const fileLink = path.join(spillDir, "escape-file.txt");
    let fileLinkCreated = false;
    try {
      fs.symlinkSync(outsideFile, fileLink, "file");
      fileLinkCreated = true;
    } catch {
      // File symlinks may require privileges on Windows; not fatal for this test.
      fileLinkCreated = false;
    }
    if (fileLinkCreated) setMtime(fileLink, oldMs(100));

    // Add a normal old file so GC has legitimate work.
    writeFileAt(path.join(spillDir, "old.txt"), "old", oldMs(30));

    const io = makeIO();
    const code = await main(
      ["sessions", "gc", "--sessions-dir", sessionsDir, "--older-than-days", "1", "--json"],
      io,
    );
    assert.equal(code, 0, io.err.join("\n") + "\n" + io.out.join("\n"));
    const report = JSON.parse(io.out.join("\n"));

    // Outside file must survive.
    assert.equal(fs.existsSync(outsideFile), true);
    assert.equal(fs.readFileSync(outsideFile, "utf-8"), "do not delete");
    // Symlink/reparse entries themselves must not be deleted.
    assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true);
    if (fileLinkCreated) assert.equal(fs.lstatSync(fileLink).isSymbolicLink(), true);
    // Normal old file removed.
    assert.equal(fs.existsSync(path.join(spillDir, "old.txt")), false);
    // Skipped count includes the symlink(s).
    const spillCat = report.categories.find((c: any) => c.category === "spill");
    assert.ok(spillCat.skipped >= 1);
  });
});

test("sessions gc: invalid --older-than-days is exit 2", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const cases = [
      ["sessions", "gc", "--sessions-dir", sessionsDir, "--older-than-days", "0"],
      ["sessions", "gc", "--sessions-dir", sessionsDir, "--older-than-days", "-1"],
      ["sessions", "gc", "--sessions-dir", sessionsDir, "--older-than-days", "abc"],
      ["sessions", "gc", "--sessions-dir", sessionsDir, "--older-than-days", "1.5"],
      ["sessions", "gc", "--sessions-dir", sessionsDir, "--older-than-days", ""],
      ["sessions", "gc", "--sessions-dir", sessionsDir], // missing
    ];
    for (const argv of cases) {
      const io = makeIO();
      const code = await main(argv, io);
      assert.equal(code, 2, `expected exit 2 for ${argv.join(" ")} got ${code}\n${io.err.join("\n")}\n${io.out.join("\n")}`);
    }
  });
});

test("sessions gc: JSON shape", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    writeFileAt(path.join(sessionsDir, "spill", "old.txt"), "hello", oldMs(20));
    const io = makeIO();
    const code = await main(
      ["sessions", "gc", "--sessions-dir", sessionsDir, "--older-than-days", "7", "--json"],
      io,
    );
    assert.equal(code, 0, io.err.join("\n"));
    const report = JSON.parse(io.out.join("\n"));
    assert.equal(typeof report.sessionsDir, "string");
    assert.equal(report.olderThanDays, 7);
    assert.equal(typeof report.cutoffMs, "number");
    assert.equal(report.dryRun, false);
    assert.equal(typeof report.partial, "boolean");
    assert.ok(Array.isArray(report.notes));
    assert.ok(Array.isArray(report.categories));
    assert.equal(report.categories.length, 4);
    const names = report.categories.map((c: any) => c.category);
    assert.deepEqual(names, ["undo", "spill", "runtime", "subagents"]);
    for (const cat of report.categories) {
      assert.equal(typeof cat.category, "string");
      assert.equal(typeof cat.files, "number");
      assert.equal(typeof cat.bytes, "number");
      assert.equal(typeof cat.removed, "number");
      assert.equal(typeof cat.failed, "number");
      assert.equal(typeof cat.skipped, "number");
      assert.ok(Array.isArray(cat.notes));
      assert.ok(Array.isArray(cat.errors));
    }
    assert.equal(typeof report.totals.files, "number");
    assert.equal(typeof report.totals.bytes, "number");
    assert.equal(typeof report.totals.removed, "number");
    assert.equal(typeof report.totals.failed, "number");
    assert.equal(typeof report.totals.skipped, "number");
  });
});

test("sessions gc: missing sessions dir is an honest empty result", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "nope");
    const io = makeIO();
    const code = await main(
      ["sessions", "gc", "--sessions-dir", sessionsDir, "--older-than-days", "7", "--json"],
      io,
    );
    assert.equal(code, 0, io.err.join("\n"));
    const report = JSON.parse(io.out.join("\n"));
    assert.equal(report.totals.files, 0);
    assert.equal(report.totals.removed, 0);
    assert.equal(report.totals.failed, 0);
    assert.ok(report.notes.some((n: string) => /does not exist/i.test(n)));
  });
});

test("sessions gc: empty directories removed only when empty", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    // spill: empty subdir should be removed; subdir with new file should remain.
    const emptySub = path.join(sessionsDir, "spill", "empty-sub");
    fs.mkdirSync(emptySub, { recursive: true });
    setMtime(emptySub, oldMs(100));
    const nonEmptySub = path.join(sessionsDir, "spill", "keep-sub");
    writeFileAt(path.join(nonEmptySub, "new.txt"), "new", oldMs(1));
    // Old file in a subdir: file removed, then subdir becomes empty and removed.
    const becomesEmpty = path.join(sessionsDir, "spill", "becomes-empty");
    writeFileAt(path.join(becomesEmpty, "old.txt"), "old", oldMs(30));

    const io = makeIO();
    const code = await main(
      ["sessions", "gc", "--sessions-dir", sessionsDir, "--older-than-days", "7", "--json"],
      io,
    );
    assert.equal(code, 0, io.err.join("\n"));
    assert.equal(fs.existsSync(emptySub), false, "empty subdir should be removed");
    assert.equal(fs.existsSync(becomesEmpty), false, "subdir emptied by gc should be removed");
    assert.equal(fs.existsSync(nonEmptySub), true, "non-empty subdir should remain");
    assert.equal(fs.existsSync(path.join(nonEmptySub, "new.txt")), true);
    // Category root itself must remain.
    assert.equal(fs.existsSync(path.join(sessionsDir, "spill")), true);
  });
});

test("sessions gc: partial unreadable fail-soft", async (t) => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    const blocked = path.join(sessionsDir, "runtime", "blocked");
    writeFileAt(path.join(blocked, "old.events.jsonl"), "old", oldMs(30));
    // Also add a readable old file in another category to confirm GC continues.
    writeFileAt(path.join(sessionsDir, "spill", "old.txt"), "old", oldMs(30));

    const unreadable = makeUnreadable(blocked);
    if (!unreadable) {
      // Fallback: make category root a file to force a partial note (fail-soft).
      const fallbackDir = path.join(dir, "sessions2");
      fs.mkdirSync(fallbackDir, { recursive: true });
      fs.writeFileSync(path.join(fallbackDir, "runtime"), "not-a-dir", "utf-8");
      writeFileAt(path.join(fallbackDir, "spill", "old.txt"), "old", oldMs(30));
      const io2 = makeIO();
      const code2 = await main(
        ["sessions", "gc", "--sessions-dir", fallbackDir, "--older-than-days", "7", "--json"],
        io2,
      );
      assert.equal(code2, 0, io2.err.join("\n") + "\n" + io2.out.join("\n"));
      const report2 = JSON.parse(io2.out.join("\n"));
      assert.equal(report2.partial, true);
      const rt2 = report2.categories.find((c: any) => c.category === "runtime");
      assert.ok(rt2.notes.length > 0 || rt2.skipped > 0);
      assert.equal(fs.existsSync(path.join(fallbackDir, "spill", "old.txt")), false);
      t.diagnostic("unreadable dir not supported on this platform; used not-a-dir fallback");
      return;
    }

    try {
      const io = makeIO();
      const code = await main(
        ["sessions", "gc", "--sessions-dir", sessionsDir, "--older-than-days", "7", "--json"],
        io,
      );
      assert.equal(code, 0, io.err.join("\n") + "\n" + io.out.join("\n"));
      const report = JSON.parse(io.out.join("\n"));
      assert.equal(report.partial, true);
      const rt = report.categories.find((c: any) => c.category === "runtime");
      assert.ok(rt.skipped >= 1 || rt.notes.length > 0);
      // GC continued to other categories.
      assert.equal(fs.existsSync(path.join(sessionsDir, "spill", "old.txt")), false);
    } finally {
      restorePermissions(blocked);
    }
  });
});
