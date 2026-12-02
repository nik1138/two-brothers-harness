/**
 * Session trash: restorable soft-delete for sessions.
 *
 * Covers: flat/dirs round-trip byte-identical incl. sidecars, manifest shape,
 * partial-failure rollback (rename seam), collision on restore (409), purge by age,
 * dry-run, id validation/path traversal refusal, symlink/reparse refusal,
 * no unrelated files touched, server routes, CLI list/restore/purge/JSON,
 * live-lock refusal.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { main, type CliIO } from "../src/cli.ts";
import { resolveConfig, type Config } from "../src/config.ts";
import { SessionLayout, SESSION_LOCK_FILE } from "../src/sessionlayout.ts";
import { createServer, type ServerHandle, type ServerOptions } from "../src/server.ts";
import {
  moveSessionToTrash,
  restoreTrashEntry,
  purgeTrash,
  listTrash,
  SessionTrashError,
  SESSION_TRASH_MANIFEST,
  SESSION_TRASH_RETENTION_DAYS,
  summarizeTrash,
  trashRoot,
} from "../src/sessionstrash.ts";
import { attachTestWorkspace, withRunWorkspace } from "./serverworkspacehelper.ts";
import type { AddressInfo } from "node:net";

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

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-sessions-trash-"));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function seedFlat(dir: string, name = "session.jsonl"): { session: string; meta: string; events: string } {
  fs.mkdirSync(dir, { recursive: true });
  const session = path.join(dir, name);
  const stem = name.replace(/\.jsonl$/, "");
  const meta = path.join(dir, `${stem}.meta.json`);
  const eventsDir = path.join(dir, "runtime");
  const events = path.join(eventsDir, `${name}.events.jsonl`);
  fs.mkdirSync(eventsDir, { recursive: true });
  fs.writeFileSync(session, RAW, "utf-8");
  fs.writeFileSync(meta, JSON.stringify({ title: "T" }, null, 2), "utf-8");
  fs.writeFileSync(events, '{"type":"run_status"}\n', "utf-8");
  return { session, meta, events };
}

function seedDirs(dir: string): { sessionDir: string; session: string; meta: string; events: string } {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".layout.json"),
    JSON.stringify({ version: 1, layout: "dirs" }, null, 2),
    "utf-8",
  );
  const project = "proj-abc12345";
  const stem = "mysession";
  const sessionDir = path.join(dir, project, stem);
  fs.mkdirSync(sessionDir, { recursive: true });
  const session = path.join(sessionDir, "session.jsonl");
  const meta = path.join(sessionDir, "meta.json");
  const events = path.join(sessionDir, "events.jsonl");
  fs.writeFileSync(session, RAW, "utf-8");
  fs.writeFileSync(meta, JSON.stringify({ title: "T" }, null, 2), "utf-8");
  fs.writeFileSync(events, '{"type":"run_status"}\n', "utf-8");
  return { sessionDir, session, meta, events };
}

function readBytes(file: string): Buffer {
  return fs.readFileSync(file);
}

function mockConfig(extra: Record<string, unknown> = {}): () => Config {
  return () => resolveConfig({ provider: "mock", mode: "consult", ...extra });
}

interface RunningServer {
  base: string;
  handle: ServerHandle;
  dir: string;
  close(): Promise<void>;
}

async function startServer(options: ServerOptions = {}): Promise<RunningServer> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tb-trash-srv-"));
  const sessionsDir = options.sessionsDir ? path.resolve(options.sessionsDir) : tmpRoot;
  const handle = createServer({
    configFactory: mockConfig(),
    webDist: null,
    ...options,
    sessionsDir,
  });
  const server = await handle.listen("127.0.0.1", 0);
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  await attachTestWorkspace(base);
  return {
    base,
    handle,
    dir: sessionsDir,
    close: async () => {
      await handle.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    },
  };
}

async function api<T = unknown>(
  base: string,
  method: string,
  route: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  body = withRunWorkspace(base, method, route, body);
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(base + route, init);
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed as T };
}

const post = <T = unknown>(base: string, route: string, body?: unknown) =>
  api<T>(base, "POST", route, body);
const get = <T = unknown>(base: string, route: string) => api<T>(base, "GET", route);
const del = <T = unknown>(base: string, route: string) => api<T>(base, "DELETE", route);

test("trash flat layout move/restore round-trip byte-identical incl. sidecars", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const files = seedFlat(src, "alpha.jsonl");
    const before = {
      session: readBytes(files.session),
      meta: readBytes(files.meta),
      events: readBytes(files.events),
    };
    const moved = moveSessionToTrash(src, "alpha.jsonl", { now: new Date("2026-01-02T03:04:05.006Z") });
    assert.match(moved.id, /^\d{8}T\d{9}Z-[a-z0-9]{8}$/);
    assert.equal(moved.deleted_at, "2026-01-02T03:04:05.006Z");
    assert.equal(fs.existsSync(files.session), false);
    assert.equal(fs.existsSync(files.meta), false);
    assert.equal(fs.existsSync(files.events), false);

    const listed = listTrash(src);
    assert.equal(listed.limited, false);
    assert.equal(listed.entries.length, 1);
    assert.equal(listed.entries[0].name, "alpha.jsonl");

    const restored = restoreTrashEntry(src, moved.id);
    assert.deepEqual(restored, { name: "alpha.jsonl", restored: true });
    assert.deepEqual(readBytes(files.session), before.session);
    assert.deepEqual(readBytes(files.meta), before.meta);
    assert.deepEqual(readBytes(files.events), before.events);
    assert.equal(fs.existsSync(path.join(trashRoot(src), moved.id)), false);
  });
});

test("trash dirs layout move/restore round-trip byte-identical incl. sidecars", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const files = seedDirs(src);
    const before = {
      session: readBytes(files.session),
      meta: readBytes(files.meta),
      events: readBytes(files.events),
    };
    const moved = moveSessionToTrash(src, "mysession.jsonl");
    assert.equal(fs.existsSync(files.session), false);
    assert.equal(fs.existsSync(files.meta), false);
    assert.equal(fs.existsSync(files.events), false);

    fs.mkdirSync(path.join(src, "proj-abc12345"), { recursive: true });
    const restored = restoreTrashEntry(src, moved.id);
    assert.equal(restored.name, "mysession.jsonl");
    assert.deepEqual(readBytes(files.session), before.session);
    assert.deepEqual(readBytes(files.meta), before.meta);
    assert.deepEqual(readBytes(files.events), before.events);
  });
});

test("trash manifest shape", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src, "alpha.jsonl");
    const moved = moveSessionToTrash(src, "alpha.jsonl", { now: new Date("2026-01-02T03:04:05.006Z") });
    const manifestPath = path.join(trashRoot(src), moved.id, SESSION_TRASH_MANIFEST);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
    assert.equal(manifest.version, 1);
    assert.equal(manifest.name, "alpha.jsonl");
    assert.equal(manifest.deleted_at, "2026-01-02T03:04:05.006Z");
    assert.equal(manifest.layout, "flat");
    assert.equal(manifest.stem, "alpha");
    assert.deepEqual(manifest.files.sort(), ["alpha.jsonl", "alpha.meta.json", "runtime/alpha.jsonl.events.jsonl"].sort());
  });
});

test("trash partial-failure rollback leaves session intact", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const files = seedFlat(src, "alpha.jsonl");
    const before = {
      session: readBytes(files.session),
      meta: readBytes(files.meta),
      events: readBytes(files.events),
    };
    let calls = 0;
    assert.throws(
      () =>
        moveSessionToTrash(src, "alpha.jsonl", {
          renameForTest: (s, d) => {
            calls += 1;
            if (calls === 2) throw new Error("injected rename failure");
            fs.mkdirSync(path.dirname(d), { recursive: true });
            fs.renameSync(s, d);
          },
        }),
      /injected rename failure/,
    );
    assert.deepEqual(readBytes(files.session), before.session);
    assert.deepEqual(readBytes(files.meta), before.meta);
    assert.deepEqual(readBytes(files.events), before.events);
    // no trash entry left behind with moved files
    const root = trashRoot(src);
    if (fs.existsSync(root)) {
      for (const e of fs.readdirSync(root)) {
        const manifest = path.join(root, e, SESSION_TRASH_MANIFEST);
        // entry may exist but should not contain moved session files after rollback cleanup
        if (fs.existsSync(manifest)) {
          const m = JSON.parse(fs.readFileSync(manifest, "utf-8"));
          assert.notEqual(m.name, "alpha.jsonl");
        }
      }
    }
  });
});

test("trash restore collision returns conflict and never overwrites", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src, "alpha.jsonl");
    const moved = moveSessionToTrash(src, "alpha.jsonl");
    // recreate conflicting session
    seedFlat(src, "alpha.jsonl");
    const conflicting = readBytes(path.join(src, "alpha.jsonl"));
    assert.throws(
      () => restoreTrashEntry(src, moved.id),
      (err: unknown) => err instanceof SessionTrashError && err.code === "conflict",
    );
    // existing session untouched
    assert.deepEqual(readBytes(path.join(src, "alpha.jsonl")), conflicting);
    // trash entry still exists
    assert.equal(fs.existsSync(path.join(trashRoot(src), moved.id, SESSION_TRASH_MANIFEST)), true);
  });
});

test("trash purge by age and dry-run", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src, "old.jsonl");
    const old = moveSessionToTrash(src, "old.jsonl", { now: new Date("2026-01-01T00:00:00.000Z") });
    seedFlat(src, "new.jsonl");
    const fresh = moveSessionToTrash(src, "new.jsonl", { now: new Date("2026-01-10T00:00:00.000Z") });

    const dry = purgeTrash(src, 5, { now: new Date("2026-01-12T00:00:00.000Z"), dryRun: true });
    assert.equal(dry.purged, 1);
    assert.ok(dry.bytes > 0);
    assert.equal(fs.existsSync(path.join(trashRoot(src), old.id)), true);
    assert.equal(fs.existsSync(path.join(trashRoot(src), fresh.id)), true);

    const real = purgeTrash(src, 5, { now: new Date("2026-01-12T00:00:00.000Z") });
    assert.equal(real.purged, 1);
    assert.equal(fs.existsSync(path.join(trashRoot(src), old.id)), false);
    assert.equal(fs.existsSync(path.join(trashRoot(src), fresh.id)), true);
  });
});

test("trash default retention is 30 days", () => {
  assert.equal(SESSION_TRASH_RETENTION_DAYS, 30);
});

test("trash purge with default retention removes only entries older than 30 days", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const day = 24 * 60 * 60 * 1000;
    const now = new Date("2026-02-01T00:00:00.000Z");
    const ago = (days: number) => new Date(now.getTime() - days * day);

    seedFlat(src, "old.jsonl");
    const old = moveSessionToTrash(src, "old.jsonl", { now: ago(31) });
    seedFlat(src, "boundary.jsonl");
    const boundary = moveSessionToTrash(src, "boundary.jsonl", { now: ago(30) });
    seedFlat(src, "fresh.jsonl");
    const fresh = moveSessionToTrash(src, "fresh.jsonl", { now: ago(10) });

    const result = purgeTrash(src, SESSION_TRASH_RETENTION_DAYS, { now });
    assert.equal(result.purged, 1);
    assert.ok(result.bytes > 0);
    // Strictly older than the cutoff: exactly 30 days is kept.
    assert.equal(fs.existsSync(path.join(trashRoot(src), old.id)), false);
    assert.equal(fs.existsSync(path.join(trashRoot(src), boundary.id)), true);
    assert.equal(fs.existsSync(path.join(trashRoot(src), fresh.id)), true);
  });
});

test("trash purge keeps explicit smaller and larger windows", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const day = 24 * 60 * 60 * 1000;
    const now = new Date("2026-02-01T00:00:00.000Z");
    const ago = (days: number) => new Date(now.getTime() - days * day);

    seedFlat(src, "old.jsonl");
    const old = moveSessionToTrash(src, "old.jsonl", { now: ago(40) });
    seedFlat(src, "fresh.jsonl");
    const fresh = moveSessionToTrash(src, "fresh.jsonl", { now: ago(1) });

    const smallDry = purgeTrash(src, 3, { now, dryRun: true });
    assert.equal(smallDry.purged, 1);
    assert.equal(fs.existsSync(path.join(trashRoot(src), old.id)), true);
    assert.equal(fs.existsSync(path.join(trashRoot(src), fresh.id)), true);

    const large = purgeTrash(src, 36500, { now });
    assert.equal(large.purged, 0);
    assert.equal(fs.existsSync(path.join(trashRoot(src), old.id)), true);

    const small = purgeTrash(src, 3, { now });
    assert.equal(small.purged, 1);
    assert.equal(fs.existsSync(path.join(trashRoot(src), old.id)), false);
    assert.equal(fs.existsSync(path.join(trashRoot(src), fresh.id)), true);
  });
});

test("trash summary counts entries and oldest whole-day age", () => {
  const now = new Date("2026-02-01T00:00:00.000Z");
  const day = 24 * 60 * 60 * 1000;
  const entries = [
    { deleted_at: new Date(now.getTime() - 10 * day).toISOString() },
    { deleted_at: new Date(now.getTime() - 45 * day).toISOString() },
    { deleted_at: new Date(now.getTime() - 1.5 * day).toISOString() },
    { deleted_at: "not-a-date" },
  ];
  assert.deepEqual(summarizeTrash(entries, now), { entries: 4, oldest_days: 45 });
  assert.deepEqual(summarizeTrash([], now), { entries: 0, oldest_days: null });
  assert.deepEqual(summarizeTrash([{ deleted_at: "nope" }], now), { entries: 1, oldest_days: null });
  // Clock skew into the future clamps to 0, never a negative age.
  assert.deepEqual(
    summarizeTrash([{ deleted_at: new Date(now.getTime() + day).toISOString() }], now),
    { entries: 1, oldest_days: 0 },
  );
});

test("trash id validation and path traversal refusal", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src, "alpha.jsonl");
    moveSessionToTrash(src, "alpha.jsonl");

    for (const bad of ["../x", "..\\x", "20260101T000000000Z-ABCDEFGH", "20260101T000000000Z-abcd123", "foo", "20260101T000000000Z-abcd1234/../../x"]) {
      assert.throws(
        () => restoreTrashEntry(src, bad),
        (err: unknown) => err instanceof SessionTrashError && err.code === "invalid-id",
        `expected invalid-id for ${bad}`,
      );
    }

    const listed = listTrash(src);
    assert.equal(listed.entries.length, 1);
  });
});

test("trash symlink/reparse refusal", async (t) => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const files = seedFlat(src, "alpha.jsonl");
    const target = path.join(dir, "outside.txt");
    fs.writeFileSync(target, "outside", "utf-8");
    // Replace meta with symlink; on Windows this may require privileges.
    fs.rmSync(files.meta);
    try {
      fs.symlinkSync(target, files.meta);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EACCES") {
        t.skip(`symlink creation not permitted: ${code}`);
        return;
      }
      throw err;
    }
    assert.throws(
      () => moveSessionToTrash(src, "alpha.jsonl"),
      (err: unknown) => err instanceof SessionTrashError && err.code === "unsafe",
    );
    // session should remain intact
    assert.equal(fs.existsSync(files.session), true);
  });
});

test("trash move touches no unrelated files", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src, "alpha.jsonl");
    seedFlat(src, "beta.jsonl");
    const betaBefore = readBytes(path.join(src, "beta.jsonl"));
    const betaMetaBefore = readBytes(path.join(src, "beta.meta.json"));
    moveSessionToTrash(src, "alpha.jsonl");
    assert.deepEqual(readBytes(path.join(src, "beta.jsonl")), betaBefore);
    assert.deepEqual(readBytes(path.join(src, "beta.meta.json")), betaMetaBefore);
  });
});

test("server DELETE moves session to trash and returns trash info", async () => {
  const srv = await startServer();
  try {
    const created = await post<any>(srv.base, "/api/sessions", { title: "t" });
    assert.equal(created.status, 201);
    const name = String(created.body.name);
    seedFlat(srv.dir, name); // ensure file exists with known content; createSession already wrote it, but overwrite is fine for test
    // but better not overwrite; just delete
    const res = await del<any>(srv.base, `/api/sessions/${encodeURIComponent(name)}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.deleted, name);
    assert.equal(typeof res.body.trash?.id, "string");
    assert.match(res.body.trash.id, /^\d{8}T\d{9}Z-[a-z0-9]{8}$/);
    assert.equal(typeof res.body.trash?.deleted_at, "string");
    // session gone from list
    const listed = await get<any>(srv.base, "/api/sessions");
    assert.equal(listed.status, 200);
    const sessions = Array.isArray(listed.body) ? listed.body : listed.body.sessions;
    assert.ok(!sessions.some((s: any) => s.name === name));
  } finally {
    await srv.close();
  }
});

test("server trash routes: list, restore, conflict, delete, purge", async () => {
  const srv = await startServer();
  try {
    const c1 = await post<any>(srv.base, "/api/sessions", { title: "one" });
    const c2 = await post<any>(srv.base, "/api/sessions", { title: "two" });
    assert.equal(c1.status, 201);
    assert.equal(c2.status, 201);
    const n1 = String(c1.body.name);
    const n2 = String(c2.body.name);

    const d1 = await del<any>(srv.base, `/api/sessions/${encodeURIComponent(n1)}`);
    const d2 = await del<any>(srv.base, `/api/sessions/${encodeURIComponent(n2)}`);
    assert.equal(d1.status, 200);
    assert.equal(d2.status, 200);

    const list = await get<any>(srv.base, "/api/sessions/trash");
    assert.equal(list.status, 200);
    assert.equal(list.body.limited, false);
    assert.equal(list.body.entries.length, 2);
    for (const e of list.body.entries) {
      assert.equal(typeof e.id, "string");
      assert.equal(typeof e.name, "string");
      assert.equal(typeof e.deleted_at, "string");
      assert.equal(typeof e.bytes, "number");
    }

    const id1 = d1.body.trash.id as string;
    const restore = await post<any>(srv.base, `/api/sessions/trash/${encodeURIComponent(id1)}/restore`);
    assert.equal(restore.status, 200);
    assert.deepEqual(restore.body, { name: n1, restored: true });

    // conflict: n2 still exists? no, n2 was deleted; restore n1 again not possible. Create conflict by restoring then recreating.
    const conflict = await post<any>(srv.base, `/api/sessions/trash/${encodeURIComponent(id1)}/restore`);
    assert.equal(conflict.status, 404);

    // restore n2, then create a session with same name? easier: delete n2 again, create conflicting file via API create not possible with same name. We'll create new session and rename? No. Instead: restore n2, then try restore trash entry for another session with same name by crafting - not easy. Use direct conflict: move n1 to trash, create n1 again, attempt restore via route.
    const d1b = await del<any>(srv.base, `/api/sessions/${encodeURIComponent(n1)}`);
    assert.equal(d1b.status, 200);
    // create session with same name by posting? createSession generates name; can't force. So create a file manually in store - but server has own view. Easier to just check 409 via direct function in route context by creating file on disk.
    fs.writeFileSync(path.join(srv.dir, n1), RAW, "utf-8");
    const conflict2 = await post<any>(srv.base, `/api/sessions/trash/${encodeURIComponent(d1b.body.trash.id)}/restore`);
    assert.equal(conflict2.status, 409);
    fs.rmSync(path.join(srv.dir, n1), { force: true });

    // delete/purge one
    const delEntry = await del<any>(srv.base, `/api/sessions/trash/${encodeURIComponent(d1b.body.trash.id)}`);
    assert.equal(delEntry.status, 200);
    const missing = await del<any>(srv.base, `/api/sessions/trash/${encodeURIComponent(d1b.body.trash.id)}`);
    assert.equal(missing.status, 404);

    // purge by age
    const badPurge = await post<any>(srv.base, "/api/sessions/trash/purge", { older_than_days: 0 });
    assert.equal(badPurge.status, 400);
    const purge = await post<any>(srv.base, "/api/sessions/trash/purge", { older_than_days: 36500 });
    assert.equal(purge.status, 200);
    assert.equal(typeof purge.body.purged, "number");
    assert.equal(typeof purge.body.bytes, "number");
  } finally {
    await srv.close();
  }
});

test("CLI sessions trash list/restore/purge JSON and live-lock refusal", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src, "alpha.jsonl");
    seedFlat(src, "beta.jsonl");

    const io1 = makeIO();
    // delete via core move to create trash entries
    const m1 = moveSessionToTrash(src, "alpha.jsonl", { now: new Date("2026-01-01T00:00:00.000Z") });
    const m2 = moveSessionToTrash(src, "beta.jsonl", { now: new Date("2026-01-10T00:00:00.000Z") });

    const listIo = makeIO();
    const listCode = await main(["sessions", "trash", "list", "--sessions-dir", src, "--json"], listIo);
    assert.equal(listCode, 0, listIo.err.join("\n"));
    const list = JSON.parse(listIo.out.join("\n"));
    assert.equal(list.limited, false);
    assert.equal(list.entries.length, 2);
    assert.equal(list.retention_days, 30);
    assert.equal(list.summary.entries, list.entries.length);
    assert.equal(typeof list.summary.oldest_days, "number");
    assert.ok(list.entries.some((e: any) => e.id === m1.id && e.name === "alpha.jsonl"));
    assert.ok(list.entries.some((e: any) => e.id === m2.id && e.name === "beta.jsonl"));

    // restore
    const restoreIo = makeIO();
    const restoreCode = await main(["sessions", "trash", "restore", m1.id, "--sessions-dir", src, "--json"], restoreIo);
    assert.equal(restoreCode, 0, restoreIo.err.join("\n"));
    assert.deepEqual(JSON.parse(restoreIo.out.join("\n")), { name: "alpha.jsonl", restored: true });
    assert.equal(fs.existsSync(path.join(src, "alpha.jsonl")), true);

    // purge dry-run
    const dryIo = makeIO();
    const dryCode = await main(["sessions", "trash", "purge", "--sessions-dir", src, "--older-than-days", "5", "--dry-run", "--json"], dryIo);
    assert.equal(dryCode, 0, dryIo.err.join("\n"));
    const dry = JSON.parse(dryIo.out.join("\n"));
    assert.equal(dry.dry_run, true);
    assert.equal(dry.purged, 1); // alpha was restored, beta is old? beta is 2026-01-10, now is real - better control via direct purge in unit; CLI uses now. So just assert shape and that dry-run doesn't delete.
    assert.equal(fs.existsSync(path.join(trashRoot(src), m2.id)), true);

    // live-lock refusal for restore/purge
    const layout = new SessionLayout(src);
    const release = layout.acquireWriterLock("test");
    try {
      // create a trash entry to restore
      seedFlat(src, "gamma.jsonl");
      const m3 = moveSessionToTrash(src, "gamma.jsonl");
      // moveSessionToTrash does not take lock; that's fine. Now restore under lock should refuse.
      // But we hold lock - restore via CLI should refuse.
      const lockIo = makeIO();
      const lockCode = await main(["sessions", "trash", "restore", m3.id, "--sessions-dir", src, "--json"], lockIo);
      assert.equal(lockCode, 1);
      assert.match(lockIo.err.join("\n") + lockIo.out.join("\n"), /in use|locked/i);

      const purgeLockIo = makeIO();
      const purgeLockCode = await main(["sessions", "trash", "purge", "--sessions-dir", src, "--older-than-days", "1", "--json"], purgeLockIo);
      assert.equal(purgeLockCode, 1);
      assert.match(purgeLockIo.err.join("\n") + purgeLockIo.out.join("\n"), /in use|locked/i);
    } finally {
      release();
    }

    // actual purge with explicit old entry
    const oldIo = makeIO();
    // m2 still exists; purge with large days should not remove it, small days relative to real now may. Use 36500 to purge nothing, 0 invalid.
    const purgeNone = await main(["sessions", "trash", "purge", "--sessions-dir", src, "--older-than-days", "36500", "--json"], oldIo);
    assert.equal(purgeNone, 0, oldIo.err.join("\n"));
  });
});

test("CLI sessions trash retention: optional flag, default messaging, JSON shape and exit codes", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const day = 24 * 60 * 60 * 1000;
    const nowMs = Date.now();

    seedFlat(src, "oldish.jsonl");
    const old = moveSessionToTrash(src, "oldish.jsonl", { now: new Date(nowMs - 60 * day) });
    seedFlat(src, "fresh.jsonl");
    const fresh = moveSessionToTrash(src, "fresh.jsonl", { now: new Date(nowMs - 2 * day) });

    // list --json is additive: entries/limited keep their shape, new fields appear.
    const listIo = makeIO();
    const listCode = await main(["sessions", "trash", "list", "--sessions-dir", src, "--json"], listIo);
    assert.equal(listCode, 0, listIo.err.join("\n"));
    const list = JSON.parse(listIo.out.join("\n"));
    assert.equal(list.retention_days, 30);
    assert.deepEqual(list.summary, { entries: 2, oldest_days: 60 });
    assert.equal(list.limited, false);
    assert.equal(list.entries.length, 2);
    assert.ok(list.entries.every((e: any) => typeof e.id === "string" && typeof e.bytes === "number"));

    // Human list gains a bounded footer, no byte claims beyond each entry's own line.
    const humanIo = makeIO();
    assert.equal(await main(["sessions", "trash", "list", "--sessions-dir", src], humanIo), 0, humanIo.err.join("\n"));
    assert.match(
      humanIo.out.join("\n"),
      /retention: 30 days — 2 entries, oldest 60 days, purge with: sessions trash purge --older-than-days 30/,
    );

    // Purge with the flag omitted: defaults to 30; --dry-run still writes nothing.
    const dryIo = makeIO();
    const dryCode = await main(
      ["sessions", "trash", "purge", "--sessions-dir", src, "--dry-run", "--json"],
      dryIo,
    );
    assert.equal(dryCode, 0, dryIo.err.join("\n"));
    const dry = JSON.parse(dryIo.out.join("\n"));
    assert.equal(dry.dry_run, true);
    assert.equal(dry.defaulted, true);
    assert.equal(dry.retention_days, 30);
    assert.equal(dry.purged, 1);
    assert.ok(dry.bytes > 0);
    assert.equal(fs.existsSync(path.join(trashRoot(src), old.id)), true);
    assert.equal(fs.existsSync(path.join(trashRoot(src), fresh.id)), true);

    // Real default purge: human output names the default and only old entries go.
    const defaultIo = makeIO();
    const defaultCode = await main(["sessions", "trash", "purge", "--sessions-dir", src], defaultIo);
    assert.equal(defaultCode, 0, defaultIo.err.join("\n"));
    assert.match(defaultIo.out.join("\n"), /retention: 30 days \(default\)/);
    assert.equal(fs.existsSync(path.join(trashRoot(src), old.id)), false);
    assert.equal(fs.existsSync(path.join(trashRoot(src), fresh.id)), true);

    // Explicit windows still work and report defaulted:false.
    const explicitIo = makeIO();
    const explicitCode = await main(
      ["sessions", "trash", "purge", "--sessions-dir", src, "--older-than-days", "36500", "--json"],
      explicitIo,
    );
    assert.equal(explicitCode, 0, explicitIo.err.join("\n"));
    const explicit = JSON.parse(explicitIo.out.join("\n"));
    assert.equal(explicit.defaulted, false);
    assert.equal(explicit.retention_days, 36500);
    assert.equal(explicit.purged, 0);
    assert.equal(fs.existsSync(path.join(trashRoot(src), fresh.id)), true);

    // Explicit invalid windows remain usage errors (exit 2), as before.
    for (const bad of ["0", "-1", "abc", "1.5"]) {
      const badIo = makeIO();
      const code = await main(
        ["sessions", "trash", "purge", "--sessions-dir", src, "--older-than-days", bad],
        badIo,
      );
      assert.equal(code, 2, `expected usage error (exit 2) for --older-than-days ${bad}`);
    }
  });
});

test("CLI sessions trash list on empty trash keeps the JSON shape and shows a retention footer", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    fs.mkdirSync(src, { recursive: true });

    const jsonIo = makeIO();
    const jsonCode = await main(["sessions", "trash", "list", "--sessions-dir", src, "--json"], jsonIo);
    assert.equal(jsonCode, 0, jsonIo.err.join("\n"));
    const parsed = JSON.parse(jsonIo.out.join("\n"));
    assert.deepEqual(parsed.entries, []);
    assert.equal(parsed.limited, false);
    assert.equal(parsed.retention_days, 30);
    assert.deepEqual(parsed.summary, { entries: 0, oldest_days: null });

    const humanIo = makeIO();
    const humanCode = await main(["sessions", "trash", "list", "--sessions-dir", src], humanIo);
    assert.equal(humanCode, 0, humanIo.err.join("\n"));
    const out = humanIo.out.join("\n");
    assert.match(out, /no trash entries/);
    assert.match(out, /retention: 30 days — 0 entries, purge with: sessions trash purge --older-than-days 30/);
    assert.doesNotMatch(out, /oldest/);
  });
});

test("trash restore refuses extra unknown file in manifest and leaves target unchanged", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src, "alpha.jsonl");
    const moved = moveSessionToTrash(src, "alpha.jsonl");
    const entry = path.join(trashRoot(src), moved.id);
    const manifestPath = path.join(entry, SESSION_TRASH_MANIFEST);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
    fs.writeFileSync(path.join(entry, "evil.jsonl"), RAW, "utf-8");
    manifest.files.push("evil.jsonl");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");

    assert.throws(
      () => restoreTrashEntry(src, moved.id),
      (err: unknown) => err instanceof SessionTrashError && err.code === "unsafe",
    );
    assert.equal(fs.existsSync(path.join(src, "alpha.jsonl")), false);
    assert.equal(fs.existsSync(path.join(src, "evil.jsonl")), false);
  });
});

test("trash restore refuses manifest file paths with traversal, absolute, or directory shape", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src, "alpha.jsonl");
    const moved = moveSessionToTrash(src, "alpha.jsonl");
    const entry = path.join(trashRoot(src), moved.id);
    const manifestPath = path.join(entry, SESSION_TRASH_MANIFEST);
    const base = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));

    for (const bad of ["../evil.jsonl", "/abs.jsonl", "C:\\\\evil.jsonl", "runtime"]) {
      const manifest = { ...base, files: [base.files[0], bad] };
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");
      if (bad === "runtime") {
        fs.mkdirSync(path.join(entry, "runtime-dir"), { recursive: true });
        manifest.files = [base.files[0], "runtime-dir"];
        fs.mkdirSync(path.join(entry, "runtime-dir"), { recursive: true });
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");
      }
      assert.throws(
        () => restoreTrashEntry(src, moved.id),
        (err: unknown) => err instanceof SessionTrashError && err.code === "unsafe",
        `expected unsafe for ${bad}`,
      );
      assert.equal(fs.existsSync(path.join(src, "alpha.jsonl")), false);
    }
  });
});

test("trash restore refuses manifest missing required session file", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src, "alpha.jsonl");
    const moved = moveSessionToTrash(src, "alpha.jsonl");
    const entry = path.join(trashRoot(src), moved.id);
    const manifestPath = path.join(entry, SESSION_TRASH_MANIFEST);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
    manifest.files = manifest.files.filter((f: string) => f !== "alpha.jsonl");
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");
    assert.throws(
      () => restoreTrashEntry(src, moved.id),
      (err: unknown) => err instanceof SessionTrashError && err.code === "unsafe",
    );
    assert.equal(fs.existsSync(path.join(src, "alpha.jsonl")), false);
  });
});

test("trash restore refuses wrong layout/name/project-stem mismatch", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedDirs(src);
    const moved = moveSessionToTrash(src, "mysession.jsonl");
    const entry = path.join(trashRoot(src), moved.id);
    const manifestPath = path.join(entry, SESSION_TRASH_MANIFEST);
    const base = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));

    const badCases: Array<Record<string, unknown>> = [
      { ...base, layout: "flat" },
      { ...base, name: "other.jsonl" },
      { ...base, project: "../escape" },
      { ...base, stem: "wrongstem" },
    ];
    for (const manifest of badCases) {
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");
      assert.throws(
        () => restoreTrashEntry(src, moved.id),
        (err: unknown) => err instanceof SessionTrashError && (err.code === "unsafe" || err.code === "invalid-id"),
      );
      assert.equal(fs.existsSync(path.join(src, "proj-abc12345", "mysession", "session.jsonl")), false);
    }
  });
});

test("trash valid flat and dirs restore still round-trip byte-identically after ownership validation", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const flat = seedFlat(src, "alpha.jsonl");
    const flatBefore = { s: readBytes(flat.session), m: readBytes(flat.meta), e: readBytes(flat.events) };
    const movedFlat = moveSessionToTrash(src, "alpha.jsonl");
    restoreTrashEntry(src, movedFlat.id);
    assert.deepEqual(readBytes(flat.session), flatBefore.s);
    assert.deepEqual(readBytes(flat.meta), flatBefore.m);
    assert.deepEqual(readBytes(flat.events), flatBefore.e);

    const dirs = seedDirs(src);
    const dirBefore = { s: readBytes(dirs.session), m: readBytes(dirs.meta), e: readBytes(dirs.events) };
    const movedDirs = moveSessionToTrash(src, "mysession.jsonl");
    fs.mkdirSync(path.join(src, "proj-abc12345"), { recursive: true });
    restoreTrashEntry(src, movedDirs.id);
    assert.deepEqual(readBytes(dirs.session), dirBefore.s);
    assert.deepEqual(readBytes(dirs.meta), dirBefore.m);
    assert.deepEqual(readBytes(dirs.events), dirBefore.e);
  });
});

test("trash restore refuses canonical file path that is a directory", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedFlat(src, "alpha.jsonl");
    const moved = moveSessionToTrash(src, "alpha.jsonl");
    const entry = path.join(trashRoot(src), moved.id);
    const sessionFile = path.join(entry, "alpha.jsonl");
    fs.rmSync(sessionFile);
    fs.mkdirSync(sessionFile);
    assert.throws(
      () => restoreTrashEntry(src, moved.id),
      (err: unknown) => err instanceof SessionTrashError && err.code === "unsafe",
    );
    assert.equal(fs.existsSync(path.join(src, "alpha.jsonl")), false);
  });
});

test("trash dirs restore refuses unknown project and leaves sessions root unchanged", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedDirs(src); // creates proj-abc12345/mysession
    const beforeRoot = fs.readdirSync(src).sort();
    const moved = moveSessionToTrash(src, "mysession.jsonl");
    const entry = path.join(trashRoot(src), moved.id);
    const manifestPath = path.join(entry, SESSION_TRASH_MANIFEST);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
    manifest.project = "proj-evil";
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");

    assert.throws(
      () => restoreTrashEntry(src, moved.id),
      (err: unknown) => err instanceof SessionTrashError && err.code === "unsafe",
    );
    assert.equal(fs.existsSync(path.join(src, "proj-evil")), false);
    // no new top-level project dirs created beyond what existed (trash dir is expected)
    const afterRoot = fs.readdirSync(src).sort();
    assert.deepEqual(afterRoot, beforeRoot.filter((n) => n !== "proj-abc12345").concat(afterRoot.includes("trash") ? ["trash"] : []).sort());
  });
});

test("trash dirs restore works for existing project and normal stem", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    const files = seedDirs(src);
    const before = { s: readBytes(files.session), m: readBytes(files.meta), e: readBytes(files.events) };
    const moved = moveSessionToTrash(src, "mysession.jsonl");
    // project dir may have been removed if empty; recreate it as existing project
    fs.mkdirSync(path.join(src, "proj-abc12345"), { recursive: true });
    const restored = restoreTrashEntry(src, moved.id);
    assert.equal(restored.name, "mysession.jsonl");
    assert.deepEqual(readBytes(files.session), before.s);
    assert.deepEqual(readBytes(files.meta), before.m);
    assert.deepEqual(readBytes(files.events), before.e);
  });
});

test("trash dirs restore works for _global project", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    fs.mkdirSync(path.join(src, "_global", "mysession"), { recursive: true });
    fs.writeFileSync(path.join(src, ".layout.json"), JSON.stringify({ version: 1, layout: "dirs" }, null, 2), "utf-8");
    const session = path.join(src, "_global", "mysession", "session.jsonl");
    const meta = path.join(src, "_global", "mysession", "meta.json");
    const events = path.join(src, "_global", "mysession", "events.jsonl");
    fs.writeFileSync(session, RAW, "utf-8");
    fs.writeFileSync(meta, JSON.stringify({ title: "T" }, null, 2), "utf-8");
    fs.writeFileSync(events, '{"type":"run_status"}\n', "utf-8");
    const before = { s: readBytes(session), m: readBytes(meta), e: readBytes(events) };
    const moved = moveSessionToTrash(src, "mysession.jsonl");
    const restored = restoreTrashEntry(src, moved.id);
    assert.equal(restored.name, "mysession.jsonl");
    assert.deepEqual(readBytes(session), before.s);
    assert.deepEqual(readBytes(meta), before.m);
    assert.deepEqual(readBytes(events), before.e);
  });
});

test("trash dirs restore refuses symlinked project dir", async (t) => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedDirs(src);
    const moved = moveSessionToTrash(src, "mysession.jsonl");
    const realProject = path.join(dir, "real-project");
    fs.mkdirSync(realProject, { recursive: true });
    const projectLink = path.join(src, "proj-abc12345");
    // remove if exists (move may have removed it)
    fs.rmSync(projectLink, { recursive: true, force: true });
    try {
      fs.symlinkSync(realProject, projectLink, "junction");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EACCES") {
        t.skip(`symlink/junction creation not permitted: ${code}`);
        return;
      }
      throw err;
    }
    assert.throws(
      () => restoreTrashEntry(src, moved.id),
      (err: unknown) => err instanceof SessionTrashError && err.code === "unsafe",
    );
    assert.equal(fs.existsSync(path.join(src, "proj-abc12345", "mysession", "session.jsonl")), false);
  });
});

test("trash dirs restore refuses missing project even with key-shaped name", async () => {
  await withTempDir(async (dir) => {
    const src = path.join(dir, "sessions");
    seedDirs(src);
    const moved = moveSessionToTrash(src, "mysession.jsonl");
    const entry = path.join(trashRoot(src), moved.id);
    const manifestPath = path.join(entry, SESSION_TRASH_MANIFEST);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
    manifest.project = "proj-missing-00000000";
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");

    assert.throws(
      () => restoreTrashEntry(src, moved.id),
      (err: unknown) =>
        err instanceof SessionTrashError &&
        err.code === "unsafe" &&
        /does not exist/.test(err.message),
    );
    assert.equal(fs.existsSync(path.join(src, "proj-missing-00000000")), false);
    assert.equal(fs.existsSync(path.join(src, "proj-missing-00000000", "mysession", "session.jsonl")), false);
  });
});
