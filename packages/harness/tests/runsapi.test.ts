/**
 * Read-only persisted run-history HTTP routes (wave p8).
 *
 * Hermetic: temp sessions dir, in-process loopback HTTP, scripted/mock server.
 * No writer lock required; sidecars are read-only fixtures on disk.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { resolveConfig } from "../src/config.ts";
import { createServer, type ServerOptions } from "../src/server.ts";
import { attachTestWorkspace, withRunWorkspace } from "./serverworkspacehelper.ts";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tmpdir(prefix: string): { root: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

async function api<T = unknown>(
  base: string,
  method: string,
  route: string,
  body?: unknown,
): Promise<{ status: number; headers: Headers; body: T }> {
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
  return { status: res.status, headers: res.headers, body: parsed as T };
}

const get = <T = unknown>(base: string, route: string) => api<T>(base, "GET", route);

interface ServerFixture {
  base: string;
  close(): Promise<void>;
}

async function startServer(sessionsDir: string, options: Partial<ServerOptions> = {}): Promise<ServerFixture> {
  const handle = createServer({
    configFactory: () => resolveConfig({ provider: "mock", mode: "consult" }),
    webDist: null,
    workers: 1,
    sessionsDir,
    ...options,
  });
  const server = await handle.listen("127.0.0.1", 0);
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  await attachTestWorkspace(base);
  return { base, close: () => handle.close() };
}

function writeJsonl(file: string, lines: unknown[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf-8");
}

function ensureSession(sessionsDir: string, name: string): string {
  const file = path.join(sessionsDir, name.endsWith(".jsonl") ? name : `${name}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, "", "utf-8");
  return file;
}

function snapshotTree(root: string): string[] {
  if (!fs.existsSync(root)) return [];
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).replace(/\\/g, "/");
      if (entry.isDirectory()) {
        out.push(rel + "/");
        walk(full);
      } else if (entry.isFile()) {
        out.push(rel + ":" + fs.statSync(full).size + ":" + fs.readFileSync(full, "utf-8"));
      }
    }
  };
  walk(root);
  out.sort();
  return out;
}

test("runs list: shape, session scope, limit/default/max clamp, empty, 404, no-store", async () => {
  const tmp = tmpdir("tb-runsapi-");
  try {
    const sessionsDir = tmp.root;
    ensureSession(sessionsDir, "alpha.jsonl");
    ensureSession(sessionsDir, "beta.jsonl");
    writeJsonl(path.join(sessionsDir, "runtime", "alpha.events.jsonl"), [
      { type: "run_status", status: "started", run_id: "run-1", at: 100 },
      { type: "tool_started", tool: "read_file", run_id: "run-1", at: 110 },
      { type: "run_end", status: "completed", run_id: "run-1", at: 120, usage: { input_tokens: 1 } },
      { type: "run_status", status: "started", run_id: "run-2", at: 200 },
      { type: "run_end", status: "failed", run_id: "run-2", at: 210 },
    ]);
    writeJsonl(path.join(sessionsDir, "runtime", "beta.events.jsonl"), [
      { type: "run_status", status: "started", run_id: "run-3", at: 300 },
      { type: "run_end", status: "completed", run_id: "run-3", at: 310 },
    ]);

    const srv = await startServer(sessionsDir);
    try {
      const res = await get<Record<string, any>>(srv.base, "/api/sessions/alpha.jsonl/runs");
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.deepEqual(Object.keys(res.body).sort(), [
        "limited",
        "max_file_bytes",
        "max_total_bytes",
        "runs",
        "scanned_bytes",
        "skipped_files",
      ]);
      assert.equal(res.body.limited, false);
      assert.equal(res.body.skipped_files, 0);
      assert.equal(typeof res.body.scanned_bytes, "number");
      assert.equal(typeof res.body.max_file_bytes, "number");
      assert.equal(typeof res.body.max_total_bytes, "number");
      assert.equal(res.body.runs.length, 2);
      assert.deepEqual(res.body.runs.map((r: any) => r.run_id), ["run-2", "run-1"]); // newest first
      for (const run of res.body.runs) {
        assert.equal(run.session, "alpha");
      }
      assert.equal(res.body.runs[1].tools, 1);
      assert.deepEqual(res.body.runs[1].tokens, { input_tokens: 1 });

      // limit clamp: 1
      const limited = await get<Record<string, any>>(srv.base, "/api/sessions/alpha.jsonl/runs?limit=1");
      assert.equal(limited.status, 200);
      assert.equal(limited.body.runs.length, 1);
      assert.equal(limited.body.runs[0].run_id, "run-2");

      // max clamp at 200 (request larger)
      const huge = await get<Record<string, any>>(srv.base, "/api/sessions/alpha.jsonl/runs?limit=9999");
      assert.equal(huge.status, 200);
      assert.equal(huge.body.runs.length, 2);

      // empty for existing session with no sidecar
      ensureSession(sessionsDir, "empty.jsonl");
      const empty = await get<Record<string, any>>(srv.base, "/api/sessions/empty.jsonl/runs");
      assert.equal(empty.status, 200);
      assert.deepEqual(empty.body.runs, []);
      assert.equal(empty.body.limited, false);
      assert.equal(empty.headers.get("cache-control"), "no-store");

      // unknown session -> 404
      const missing = await get<Record<string, any>>(srv.base, "/api/sessions/nope.jsonl/runs");
      assert.equal(missing.status, 404);
    } finally {
      await srv.close();
    }
  } finally {
    tmp.cleanup();
  }
});

test("runs detail: shape, limit, 404s, session scope, no-store", async () => {
  const tmp = tmpdir("tb-runsapi-");
  try {
    const sessionsDir = tmp.root;
    ensureSession(sessionsDir, "alpha.jsonl");
    ensureSession(sessionsDir, "beta.jsonl");
    writeJsonl(path.join(sessionsDir, "runtime", "alpha.events.jsonl"), [
      { type: "run_status", status: "started", run_id: "run-1", at: 100 },
      { type: "tool_started", tool: "read_file", run_id: "run-1", at: 110 },
      { type: "tool_completed", tool: "read_file", status: "ok", run_id: "run-1", at: 111 },
      { type: "run_end", status: "completed", run_id: "run-1", at: 120 },
    ]);
    writeJsonl(path.join(sessionsDir, "runtime", "beta.events.jsonl"), [
      { type: "run_status", status: "started", run_id: "run-b", at: 100 },
      { type: "run_end", status: "completed", run_id: "run-b", at: 120 },
    ]);

    const srv = await startServer(sessionsDir);
    try {
      const res = await get<Record<string, any>>(srv.base, "/api/sessions/alpha.jsonl/runs/run-1");
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "no-store");
      assert.deepEqual(Object.keys(res.body).sort(), [
        "events",
        "limited",
        "run",
        "skipped_files",
        "total_events",
        "truncated",
      ]);
      assert.equal(res.body.run.run_id, "run-1");
      assert.equal(res.body.run.session, "alpha");
      assert.equal(res.body.run.status, "completed");
      assert.equal(res.body.total_events, 4);
      assert.equal(res.body.events.length, 4);
      assert.equal(res.body.truncated, false);
      assert.equal(res.body.limited, false);
      assert.equal(res.body.skipped_files, 0);

      // limit
      const limited = await get<Record<string, any>>(srv.base, "/api/sessions/alpha.jsonl/runs/run-1?limit=2");
      assert.equal(limited.status, 200);
      assert.equal(limited.body.events.length, 2);
      assert.equal(limited.body.total_events, 4);
      assert.equal(limited.body.truncated, true);

      // unknown run -> 404
      const noRun = await get<Record<string, any>>(srv.base, "/api/sessions/alpha.jsonl/runs/missing");
      assert.equal(noRun.status, 404);

      // unknown session -> 404
      const noSession = await get<Record<string, any>>(srv.base, "/api/sessions/nope.jsonl/runs/run-1");
      assert.equal(noSession.status, 404);

      // cross-session run id must be 404
      const cross = await get<Record<string, any>>(srv.base, "/api/sessions/alpha.jsonl/runs/run-b");
      assert.equal(cross.status, 404);
    } finally {
      await srv.close();
    }
  } finally {
    tmp.cleanup();
  }
});

test("runs routes: read-only snapshot, no lock required, bounded limited marker", async () => {
  const tmp = tmpdir("tb-runsapi-");
  try {
    const sessionsDir = tmp.root;
    ensureSession(sessionsDir, "alpha.jsonl");
    writeJsonl(path.join(sessionsDir, "runtime", "alpha.events.jsonl"), [
      { type: "run_status", status: "completed", run_id: "run-1", at: 10 },
      { type: "run_end", status: "completed", run_id: "run-1", at: 10 },
    ]);
    // Create a sparse oversized sidecar to trigger limited/skipped_files marker.
    // This is larger than default per-file cap (64MiB) but sparse on NTFS.
    const bigPath = path.join(sessionsDir, "runtime", "big.events.jsonl");
    fs.mkdirSync(path.dirname(bigPath), { recursive: true });
    const fd = fs.openSync(bigPath, "w");
    try {
      const line = JSON.stringify({ type: "run_status", status: "completed", run_id: "run-big", at: 20 }) + "\n";
      fs.writeSync(fd, line);
      // Extend beyond 64MiB so stat.size exceeds RUNS_MAX_FILE_BYTES.
      fs.ftruncateSync(fd, 64 * 1024 * 1024 + 1024);
    } finally {
      fs.closeSync(fd);
    }
    // Ensure the oversized file is scanned first so showRun records the limited marker.
    const future = (Date.now() + 10_000) / 1000;
    fs.utimesSync(bigPath, future, future);

    const srv = await startServer(sessionsDir);
    try {
      // Temp writer lock file held - read-only routes should still work.
      // Overwrite the server lock temporarily; restore before close so the
      // server can release its own lock cleanly.
      const lockPath = path.join(sessionsDir, ".writer.json");
      const originalLock = fs.existsSync(lockPath) ? fs.readFileSync(lockPath, "utf-8") : null;
      fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, nonce: "temp-held" }));

      const before = snapshotTree(sessionsDir);

      const listRes = await get<Record<string, any>>(srv.base, "/api/sessions/alpha.jsonl/runs");
      assert.equal(listRes.status, 200);
      assert.equal(listRes.headers.get("cache-control"), "no-store");
      assert.equal(listRes.body.limited, true);
      assert.ok(listRes.body.skipped_files >= 1);
      assert.ok(listRes.body.runs.some((r: any) => r.run_id === "run-1"));

      const detailRes = await get<Record<string, any>>(srv.base, "/api/sessions/alpha.jsonl/runs/run-1");
      assert.equal(detailRes.status, 200);
      assert.equal(detailRes.headers.get("cache-control"), "no-store");
      // Session-scoped detail scans only that session's sidecars; bounded/limited
      // markers are still reported.
      assert.equal(typeof detailRes.body.limited, "boolean");
      assert.equal(typeof detailRes.body.skipped_files, "number");

      const after = snapshotTree(sessionsDir);
      assert.deepEqual(after, before);

      if (originalLock === null) fs.rmSync(lockPath, { force: true });
      else fs.writeFileSync(lockPath, originalLock, "utf-8");
    } finally {
      await srv.close();
    }
  } finally {
    tmp.cleanup();
  }
});

test("runs detail: duplicate run_id in newer other-session sidecar returns target session", async () => {
  const tmp = tmpdir("tb-runsapi-");
  try {
    const sessionsDir = tmp.root;
    ensureSession(sessionsDir, "target.jsonl");
    ensureSession(sessionsDir, "other.jsonl");
    // Older target sidecar contains the run we want.
    const targetSidecar = path.join(sessionsDir, "runtime", "target.events.jsonl");
    writeJsonl(targetSidecar, [
      { type: "run_status", status: "started", run_id: "dup-run", at: 100 },
      { type: "run_end", status: "completed", run_id: "dup-run", at: 120 },
    ]);
    // Newer other-session sidecar contains a duplicate run_id.
    const otherSidecar = path.join(sessionsDir, "runtime", "other.events.jsonl");
    writeJsonl(otherSidecar, [
      { type: "run_status", status: "started", run_id: "dup-run", at: 200 },
      { type: "run_end", status: "failed", run_id: "dup-run", at: 220 },
      { type: "run_status", status: "started", run_id: "only-other", at: 300 },
      { type: "run_end", status: "completed", run_id: "only-other", at: 320 },
    ]);
    const now = Date.now() / 1000;
    fs.utimesSync(targetSidecar, now - 100, now - 100);
    fs.utimesSync(otherSidecar, now + 100, now + 100);

    const srv = await startServer(sessionsDir);
    try {
      const res = await get<Record<string, any>>(srv.base, "/api/sessions/target.jsonl/runs/dup-run");
      assert.equal(res.status, 200);
      assert.equal(res.body.run.run_id, "dup-run");
      assert.equal(res.body.run.session, "target");
      assert.equal(res.body.run.status, "completed");
      assert.equal(res.body.total_events, 2);

      // A run that exists only in the other session is still 404 when requested from target.
      const cross = await get<Record<string, any>>(srv.base, "/api/sessions/target.jsonl/runs/only-other");
      assert.equal(cross.status, 404);
    } finally {
      await srv.close();
    }
  } finally {
    tmp.cleanup();
  }
});
