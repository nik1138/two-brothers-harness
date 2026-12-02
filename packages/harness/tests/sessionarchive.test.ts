/**
 * Session archive metadata, server PATCH/list routes, and CLI archive/unarchive.
 *
 * Mirrors the pinned feature: `archived` lives in the per-session meta
 * sidecar, defaults to false, is preserved across title/workspace/pinned edits
 * and rename, and is removed with the session.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

import { SessionMetadataStore } from "../src/metadata.ts";
import { SessionLayout } from "../src/sessionlayout.ts";
import { createServer, type ServerHandle } from "../src/server.ts";
import { main } from "../src/cli.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PACKAGE_ROOT = path.resolve(__dirname, "..");
const TSCONFIG = path.join(PACKAGE_ROOT, "tsconfig.json");

type JsonResponse = {
  status: number;
  body: any;
};

async function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-archive-"));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function makeIO() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      log: (msg: string) => out.push(msg),
      error: (msg: string) => err.push(msg),
    },
    out,
    err,
  };
}

async function request(
  port: number,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<JsonResponse> {
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path: pathname,
        headers: payload
          ? {
              "content-type": "application/json",
              "content-length": String(payload.length),
            }
          : {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf-8");
          let parsed: any = null;
          if (text.length > 0) {
            try {
              parsed = JSON.parse(text);
            } catch {
              parsed = text;
            }
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function makeSession(dir: string, name: string, title = "session"): void {
  const file = path.join(dir, name);
  fs.writeFileSync(
    file,
    JSON.stringify({
      seq: 1,
      ts: "2026-01-01T00:00:00.000Z",
      from: "user",
      to: "senior",
      kind: "message",
      payload: { text: title },
    }) + "\n",
    "utf-8",
  );
}

async function withServer<T>(
  sessionsDir: string,
  fn: (port: number) => Promise<T>,
): Promise<T> {
  const handle: ServerHandle = createServer({ sessionsDir, webDist: null });
  const server = await handle.listen("127.0.0.1", 0);
  const port = (server.address() as AddressInfo).port;
  try {
    return await fn(port);
  } finally {
    await handle.close();
  }
}

test("session archive: metadata roundtrip and preservation", async () => {
  await withTempDir(async (dir) => {
    const layout = new SessionLayout(dir);
    const store = new SessionMetadataStore(dir, layout);
    const name = "sess.jsonl";
    makeSession(dir, name, "hello");

    store.save(name, { title: "hello", archived: true });
    assert.equal(store.get(name)?.archived, true);

    store.save(name, { title: "renamed" });
    assert.equal(store.get(name)?.archived, true, "title save preserves archived");

    store.save(name, { pinned: true });
    assert.equal(store.get(name)?.archived, true, "pinned save preserves archived");
    assert.equal(store.get(name)?.pinned, true);

    store.save(name, { archived: false });
    assert.equal(store.get(name)?.archived, false);

    const attached = store.attach(name);
    assert.equal(attached.archived, false);
  });
});

test("session archive: no-meta attach defaults to false and unknown fields preserved", async () => {
  await withTempDir(async (dir) => {
    const layout = new SessionLayout(dir);
    const store = new SessionMetadataStore(dir, layout);
    const name = "legacy.jsonl";
    makeSession(dir, name, "legacy");

    const attached = store.attach(name);
    assert.equal(attached.archived, false);

    store.save(name, { title: "Legacy" });
    const metaPath = path.join(dir, "legacy.meta.json");
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as Record<string, unknown>;
    meta.custom = { keep: true };
    fs.writeFileSync(metaPath, JSON.stringify(meta), "utf-8");
    store.save(name, { archived: true });
    const saved = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as Record<string, unknown>;
    assert.equal(saved.archived, true);
    assert.deepEqual(saved.custom, { keep: true });
  });
});

test("session archive: rename preserves archived and delete removes sidecar", async () => {
  await withTempDir(async (dir) => {
    const layout = new SessionLayout(dir);
    const store = new SessionMetadataStore(dir, layout);
    makeSession(dir, "old.jsonl", "old");
    store.save("old.jsonl", { title: "old", archived: true });

    fs.renameSync(path.join(dir, "old.jsonl"), path.join(dir, "new.jsonl"));
    fs.renameSync(path.join(dir, "old.meta.json"), path.join(dir, "new.meta.json"));

    assert.equal(store.get("old.jsonl"), null);
    assert.equal(store.get("new.jsonl")?.archived, true);

    store.delete("new.jsonl");
    assert.equal(store.get("new.jsonl"), null);
  });
});

test("session archive: server PATCH/list/detail and validation", async () => {
  await withTempDir(async (dir) => {
    makeSession(dir, "a.jsonl", "A");
    makeSession(dir, "b.jsonl", "B");
    await withServer(dir, async (port) => {
      const archived = await request(port, "PATCH", "/api/sessions/a.jsonl", { archived: true });
      assert.equal(archived.status, 200);
      assert.equal(archived.body.name, "a.jsonl");
      assert.equal(archived.body.archived, true);
      assert.equal(archived.body.pinned, false);

      const detail = await request(port, "GET", "/api/sessions/a.jsonl");
      assert.equal(detail.status, 200);
      assert.equal(detail.body.archived, true);
      assert.equal(detail.body.pinned, false);

      const list = await request(port, "GET", "/api/sessions");
      assert.equal(list.status, 200);
      const rows = list.body as Array<Record<string, unknown>>;
      assert.ok(rows.every((r) => typeof r.archived === "boolean"));
      assert.equal(rows.find((r) => r.name === "a.jsonl")?.archived, true);
      assert.equal(rows.find((r) => r.name === "b.jsonl")?.archived, false);

      const combined = await request(port, "PATCH", "/api/sessions/a.jsonl", {
        title: "A2",
        pinned: true,
        archived: true,
      });
      assert.equal(combined.status, 200);
      assert.equal(combined.body.title, "A2");
      assert.equal(combined.body.pinned, true);
      assert.equal(combined.body.archived, true);

      const badType = await request(port, "PATCH", "/api/sessions/a.jsonl", { archived: "yes" });
      assert.equal(badType.status, 400);
      assert.match(String(badType.body?.detail ?? badType.body), /archived must be a boolean/);

      const unknown = await request(port, "PATCH", "/api/sessions/nope.jsonl", { archived: true });
      assert.equal(unknown.status, 404);

      const unarchived = await request(port, "PATCH", "/api/sessions/a.jsonl", { archived: false });
      assert.equal(unarchived.status, 200);
      assert.equal(unarchived.body.archived, false);
      assert.equal(unarchived.body.pinned, true, "unarchive preserves pinned");
    });
  });
});

test("session archive: server PATCH accepts archived with workspace_id and preserves on clear", async () => {
  await withTempDir(async (dir) => {
    makeSession(dir, "s.jsonl", "S");
    const wsPath = path.join(dir, "ws");
    fs.mkdirSync(wsPath, { recursive: true });
    await withServer(dir, async (port) => {
      const ws = await request(port, "POST", "/api/workspaces", { path: wsPath, name: "WS" });
      assert.equal(ws.status, 201);
      const workspaceId = String(ws.body.id);

      const bound = await request(port, "PATCH", "/api/sessions/s.jsonl", {
        workspace_id: workspaceId,
        archived: true,
      });
      assert.equal(bound.status, 200);
      assert.equal(bound.body.workspace_id, workspaceId);
      assert.equal(bound.body.archived, true);

      const cleared = await request(port, "PATCH", "/api/sessions/s.jsonl", {
        workspace_id: null,
      });
      assert.equal(cleared.status, 200);
      assert.equal(cleared.body.workspace_id, undefined);
      assert.equal(cleared.body.archived, true, "workspace clear preserves archived");
    });
  });
});

test("session archive: CLI archive/unarchive idempotent, unknown, and JSON", async () => {
  await withTempDir(async (dir) => {
    makeSession(dir, "a.jsonl", "A");
    const json1 = makeIO();
    assert.equal(
      await main(["sessions", "archive", "a.jsonl", "--sessions-dir", dir, "--json"], json1.io),
      0,
    );
    assert.deepEqual(JSON.parse(json1.out[0]), { name: "a.jsonl", archived: true });

    const json2 = makeIO();
    assert.equal(
      await main(["sessions", "archive", "a.jsonl", "--sessions-dir", dir, "--json"], json2.io),
      0,
    );
    assert.deepEqual(JSON.parse(json2.out[0]), { name: "a.jsonl", archived: true });

    const human = makeIO();
    assert.equal(await main(["sessions", "archive", "a.jsonl", "--sessions-dir", dir], human.io), 0);
    assert.match(human.out.join("\n"), /archived a\.jsonl/);

    const listJson = makeIO();
    assert.equal(await main(["sessions", "--sessions-dir", dir, "--json"], listJson.io), 0);
    const rows = JSON.parse(listJson.out[0]) as Array<Record<string, unknown>>;
    assert.equal(rows[0].archived, true);

    const showJson = makeIO();
    assert.equal(await main(["sessions", "show", "a.jsonl", "--sessions-dir", dir, "--json"], showJson.io), 0);
    assert.equal(JSON.parse(showJson.out[0]).archived, true);

    const unJson = makeIO();
    assert.equal(
      await main(["sessions", "unarchive", "a.jsonl", "--sessions-dir", dir, "--json"], unJson.io),
      0,
    );
    assert.deepEqual(JSON.parse(unJson.out[0]), { name: "a.jsonl", archived: false });

    const missing = makeIO();
    assert.equal(
      await main(["sessions", "archive", "missing.jsonl", "--sessions-dir", dir, "--json"], missing.io),
      1,
    );
    assert.match(missing.err.join("\n"), /session not found: missing\.jsonl/);
  });
});

test("session archive: compatibility no-meta case and list order unchanged", async () => {
  await withTempDir(async (dir) => {
    makeSession(dir, "old.jsonl", "Old");
    makeSession(dir, "new.jsonl", "New");
    const oldPath = path.join(dir, "old.jsonl");
    const newPath = path.join(dir, "new.jsonl");
    const now = Date.now() / 1000;
    fs.utimesSync(oldPath, now - 100, now - 100);
    fs.utimesSync(newPath, now, now);

    await withServer(dir, async (port) => {
      const list = await request(port, "GET", "/api/sessions");
      assert.equal(list.status, 200);
      const rows = list.body as Array<Record<string, unknown>>;
      assert.deepEqual(rows.map((r) => r.name), ["new.jsonl", "old.jsonl"]);
      assert.ok(rows.every((r) => r.archived === false));

      const patched = await request(port, "PATCH", "/api/sessions/old.jsonl", { title: "Legacy title" });
      assert.equal(patched.status, 200);
      assert.equal(patched.body.archived, false);
      assert.equal(patched.body.pinned, false);
    });
  });
});
