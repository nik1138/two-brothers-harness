/**
 * Session pinning (metadata, HTTP API, CLI).
 *
 * Hermetic: temp dirs, real loopback server, no network.
 * Run with: node --test tests/sessionpin.test.ts
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { resolveConfig } from "../src/config.ts";
import { SessionMetadataStore } from "../src/metadata.ts";
import { SessionLayout } from "../src/sessionlayout.ts";
import { createServer, type ServerHandle } from "../src/server.ts";
import { attachTestWorkspace, withRunWorkspace } from "./serverworkspacehelper.ts";

function tmpdir(prefix: string): { root: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

interface RunningServer {
  base: string;
  handle: ServerHandle;
  close(): Promise<void>;
}

async function startServer(root: string): Promise<RunningServer> {
  const handle = createServer({
    configFactory: () => resolveConfig({ provider: "mock", mode: "consult", maxRounds: 0 }),
    sessionsDir: root,
    webDist: null,
    pluginsDir: path.join(root, "missing-plugins"),
    skillsDirs: [],
    commandsDirs: [],
  });
  const server = await handle.listen("127.0.0.1", 0);
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  await attachTestWorkspace(base);
  return { base, handle, close: () => handle.close() };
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
  const response = await fetch(base + route, init);
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: response.status, body: parsed as T };
}

function writeSession(root: string, name: string, text = "hello"): string {
  const file = path.join(root, name.endsWith(".jsonl") ? name : `${name}.jsonl`);
  const event = {
    v: 1,
    id: "evt-1",
    seq: 1,
    ts: "2026-11-06T12:00:00Z",
    from: "user",
    to: "senior",
    kind: "message",
    payload: { text },
  };
  fs.writeFileSync(file, JSON.stringify(event) + "\n", "utf-8");
  return file;
}

function runCli(args: string[], cwd: string) {
  const cli = path.resolve(import.meta.dirname, "../src/cli.ts");
  return spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf-8",
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
  });
}

test("metadata roundtrip and preservation", () => {
  const { root, cleanup } = tmpdir("tb-pin-meta-");
  try {
    writeSession(root, "s1.jsonl");
    const store = new SessionMetadataStore(root);
    store.save("s1.jsonl", { title: "T", workspaceId: "ws-1" });
    store.save("s1.jsonl", { pinned: true });

    const meta = store.get("s1.jsonl");
    assert.equal(meta?.pinned, true);
    assert.equal(meta?.title, "T");
    assert.equal(meta?.workspace_id, "ws-1");

    store.save("s1.jsonl", { title: "T2" });
    const afterTitle = store.get("s1.jsonl");
    assert.equal(afterTitle?.pinned, true);
    assert.equal(afterTitle?.title, "T2");
    assert.equal(afterTitle?.workspace_id, "ws-1");

    store.save("s1.jsonl", { workspaceId: "ws-2" });
    const afterWs = store.get("s1.jsonl");
    assert.equal(afterWs?.pinned, true);
    assert.equal(afterWs?.workspace_id, "ws-2");

    // Unknown fields preserved.
    const metaPath = path.join(root, "s1.meta.json");
    const raw = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as Record<string, unknown>;
    raw.custom = { keep: true };
    fs.writeFileSync(metaPath, JSON.stringify(raw), "utf-8");
    store.save("s1.jsonl", { pinned: false });
    const preserved = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as Record<string, unknown>;
    assert.equal(preserved.pinned, false);
    assert.deepEqual(preserved.custom, { keep: true });

    // Reads default false when absent.
    const raw2 = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as Record<string, unknown>;
    delete raw2.pinned;
    fs.writeFileSync(metaPath, JSON.stringify(raw2), "utf-8");
    assert.equal(store.get("s1.jsonl")?.pinned, undefined);
    assert.equal(store.attach("s1.jsonl").pinned, false);
  } finally {
    cleanup();
  }
});

test("rename keeps pin", () => {
  const { root, cleanup } = tmpdir("tb-pin-rename-");
  try {
    writeSession(root, "old.jsonl");
    const store = new SessionMetadataStore(root);
    store.save("old.jsonl", { title: "Keep", pinned: true });

    fs.renameSync(path.join(root, "old.jsonl"), path.join(root, "new.jsonl"));
    fs.renameSync(path.join(root, "old.meta.json"), path.join(root, "new.meta.json"));

    const meta = new SessionMetadataStore(root).get("new.jsonl");
    assert.equal(meta?.pinned, true);
    assert.equal(meta?.title, "Keep");
  } finally {
    cleanup();
  }
});

test("server PATCH/list/show pin variants", async () => {
  const { root, cleanup } = tmpdir("tb-pin-srv-");
  const srv = await startServer(root);
  try {
    writeSession(root, "s1.jsonl");
    writeSession(root, "s2.jsonl");

    const before = await api<Array<Record<string, unknown>>>(srv.base, "GET", "/api/sessions");
    assert.equal(before.status, 200);
    assert.ok(before.body.every((row) => row.pinned === false));

    const pin = await api<Record<string, unknown>>(srv.base, "PATCH", "/api/sessions/s1.jsonl", { pinned: true });
    assert.equal(pin.status, 200);
    assert.equal(pin.body.pinned, true);

    const show = await api<Record<string, unknown>>(srv.base, "GET", "/api/sessions/s1.jsonl");
    assert.equal(show.status, 200);
    assert.equal(show.body.pinned, true);

    const list = await api<Array<Record<string, unknown>>>(srv.base, "GET", "/api/sessions");
    const s1 = list.body.find((row) => row.name === "s1.jsonl");
    const s2 = list.body.find((row) => row.name === "s2.jsonl");
    assert.equal(s1?.pinned, true);
    assert.equal(s2?.pinned, false);

    // Combined with title.
    const combined = await api<Record<string, unknown>>(srv.base, "PATCH", "/api/sessions/s2.jsonl", {
      pinned: true,
      title: "Renamed",
    });
    assert.equal(combined.status, 200);
    assert.equal(combined.body.pinned, true);
    assert.equal(combined.body.title, "Renamed");

    // Wrong type.
    const badType = await api<Record<string, unknown>>(srv.base, "PATCH", "/api/sessions/s1.jsonl", { pinned: "yes" });
    assert.equal(badType.status, 400);

    // Unknown name.
    const missing = await api<Record<string, unknown>>(srv.base, "PATCH", "/api/sessions/nope.jsonl", { pinned: true });
    assert.equal(missing.status, 404);

    // No recognized field still 400.
    const empty = await api<Record<string, unknown>>(srv.base, "PATCH", "/api/sessions/s1.jsonl", { nope: true });
    assert.equal(empty.status, 400);

    // Idempotent unpin.
    const unpin = await api<Record<string, unknown>>(srv.base, "PATCH", "/api/sessions/s1.jsonl", { pinned: false });
    assert.equal(unpin.status, 200);
    assert.equal(unpin.body.pinned, false);
  } finally {
    await srv.close();
    cleanup();
  }
});

test("CLI pin/unpin/idempotence/JSON and list/show flags", () => {
  const { root, cleanup } = tmpdir("tb-pin-cli-");
  try {
    writeSession(root, "a.jsonl", "A");
    writeSession(root, "b.jsonl", "B");
    const sessionsDir = root;

    const pin = runCli(["sessions", "pin", "a", "--sessions-dir", sessionsDir, "--json"], process.cwd());
    assert.equal(pin.status, 0, pin.stderr || pin.stdout);
    assert.deepEqual(JSON.parse(pin.stdout), { name: "a.jsonl", pinned: true });

    const pinAgain = runCli(["sessions", "pin", "a.jsonl", "--sessions-dir", sessionsDir, "--json"], process.cwd());
    assert.equal(pinAgain.status, 0, pinAgain.stderr || pinAgain.stdout);
    assert.deepEqual(JSON.parse(pinAgain.stdout), { name: "a.jsonl", pinned: true });

    const listJson = runCli(["sessions", "--json", "--sessions-dir", sessionsDir], process.cwd());
    assert.equal(listJson.status, 0, listJson.stderr || listJson.stdout);
    const rows = JSON.parse(listJson.stdout) as Array<Record<string, unknown>>;
    assert.equal(rows.find((r) => r.name === "a.jsonl")?.pinned, true);
    assert.equal(rows.find((r) => r.name === "b.jsonl")?.pinned, false);

    const listHuman = runCli(["sessions", "--sessions-dir", sessionsDir], process.cwd());
    assert.equal(listHuman.status, 0, listHuman.stderr || listHuman.stdout);
    assert.match(listHuman.stdout, /\* a\.jsonl/);

    const showJson = runCli(["sessions", "show", "a", "--json", "--sessions-dir", sessionsDir], process.cwd());
    assert.equal(showJson.status, 0, showJson.stderr || showJson.stdout);
    const shown = JSON.parse(showJson.stdout) as Record<string, unknown>;
    assert.equal(shown.pinned, true);

    const showHuman = runCli(["sessions", "show", "a", "--sessions-dir", sessionsDir], process.cwd());
    assert.equal(showHuman.status, 0, showHuman.stderr || showHuman.stdout);
    assert.match(showHuman.stdout, /^pinned: true$/m);

    const unpin = runCli(["sessions", "unpin", "a", "--sessions-dir", sessionsDir, "--json"], process.cwd());
    assert.equal(unpin.status, 0, unpin.stderr || unpin.stdout);
    assert.deepEqual(JSON.parse(unpin.stdout), { name: "a.jsonl", pinned: false });

    const missing = runCli(["sessions", "pin", "nope", "--sessions-dir", sessionsDir, "--json"], process.cwd());
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr + missing.stdout, /session not found/);
  } finally {
    cleanup();
  }
});
test("compatibility: no-meta sidecar, legacy title-only PATCH, list order unchanged", async () => {
  const { root, cleanup } = tmpdir("tb-pin-compat-");
  const srv = await startServer(root);
  try {
    const older = writeSession(root, "older.jsonl", "older");
    const newer = writeSession(root, "newer.jsonl", "newer");
    // Force deterministic mtime ordering (newer first).
    const now = Date.now() / 1000;
    fs.utimesSync(older, now - 100, now - 100);
    fs.utimesSync(newer, now, now);

    // No meta sidecar: list still reports pinned false.
    const list = await api<Array<Record<string, unknown>>>(srv.base, "GET", "/api/sessions");
    assert.equal(list.status, 200);
    const olderRow = list.body.find((row) => row.name === "older.jsonl");
    const newerRow = list.body.find((row) => row.name === "newer.jsonl");
    assert.equal(olderRow?.pinned, false);
    assert.equal(newerRow?.pinned, false);

    // Order remains mtime descending (unchanged).
    assert.deepEqual(
      list.body.map((row) => row.name),
      ["newer.jsonl", "older.jsonl"],
    );

    // Legacy title-only PATCH succeeds and keeps existing fields plus additive pinned.
    const patched = await api<Record<string, unknown>>(srv.base, "PATCH", "/api/sessions/older.jsonl", {
      title: "Legacy title",
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.name, "older.jsonl");
    assert.equal(patched.body.title, "Legacy title");
    assert.equal(patched.body.pinned, false);

    const show = await api<Record<string, unknown>>(srv.base, "GET", "/api/sessions/older.jsonl");
    assert.equal(show.status, 200);
    assert.equal(show.body.name, "older.jsonl");
    assert.equal(show.body.title, "Legacy title");
    assert.equal(show.body.pinned, false);
  } finally {
    await srv.close();
    cleanup();
  }
});
