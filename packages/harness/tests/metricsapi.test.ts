/**
 * GET /api/metrics server-level tests: snapshot shape, no-store, counters
 * reflect observed run/tool activity, and unrelated routes remain unaffected.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { resolveConfig } from "../src/config.ts";
import { COUNTER_KEYS, GAUGE_KEYS, METRIC_VERSION } from "../src/metrics.ts";
import { createServer, type ServerHandle, type ServerOptions } from "../src/server.ts";
import { attachTestWorkspace, withRunWorkspace } from "./serverworkspacehelper.ts";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tmpdir(prefix: string): { root: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

interface RunningServer {
  base: string;
  handle: ServerHandle;
  close(): Promise<void>;
}

async function startServer(options: ServerOptions = {}): Promise<RunningServer> {
  const tmp = tmpdir("tb-metrics-");
  const handle = createServer({
    configFactory: () => resolveConfig({ provider: "mock", mode: "consult" }),
    webDist: null,
    ...options,
    sessionsDir: options.sessionsDir ? path.resolve(options.sessionsDir) : tmp.root,
  });
  const server = await handle.listen("127.0.0.1", 0);
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  await attachTestWorkspace(base);
  return {
    base,
    handle,
    close: async () => {
      await handle.close();
      tmp.cleanup();
    },
  };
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
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, headers: res.headers, body: parsed as T };
}

async function waitRunTerminal(base: string, runId: string): Promise<Record<string, any>> {
  for (let i = 0; i < 200; i++) {
    const res = await api<Record<string, any>>(base, "GET", `/api/runs/${runId}`);
    if (res.status === 200 && ["completed", "failed", "cancelled"].includes(String(res.body.status))) {
      return res.body;
    }
    await sleep(25);
  }
  throw new Error(`run ${runId} did not reach terminal state`);
}

test("GET /api/metrics returns JSON snapshot with no-store and fixed keys", async () => {
  const srv = await startServer();
  try {
    const res = await api<Record<string, any>>(srv.base, "GET", "/api/metrics");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.body.version, METRIC_VERSION);
    assert.equal(typeof res.body.since, "string");
    assert.ok(!Number.isNaN(Date.parse(res.body.since)));
    assert.equal(typeof res.body.uptime_seconds, "number");
    assert.ok(Number.isInteger(res.body.uptime_seconds) && res.body.uptime_seconds >= 0);
    assert.deepEqual(Object.keys(res.body.counters).sort(), [...COUNTER_KEYS].sort());
    assert.deepEqual(Object.keys(res.body.gauges).sort(), [...GAUGE_KEYS].sort());
    for (const key of COUNTER_KEYS) assert.equal(typeof res.body.counters[key], "number");
    for (const key of GAUGE_KEYS) assert.equal(typeof res.body.gauges[key], "number");
  } finally {
    await srv.close();
  }
});

test("GET /api/metrics reflects finished mock run counters", async () => {
  const srv = await startServer();
  try {
    const before = await api<Record<string, any>>(srv.base, "GET", "/api/metrics");
    assert.equal(before.status, 200);
    const startSubmitted = before.body.counters.runs_submitted;

    const submitted = await api<Record<string, any>>(srv.base, "POST", "/api/runs", {
      task: "metrics smoke",
      mode: "consult",
      provider: "mock",
    });
    assert.equal(submitted.status, 202);
    const runId = String(submitted.body.run_id);
    const terminal = await waitRunTerminal(srv.base, runId);
    assert.equal(terminal.status, "completed");

    const after = await api<Record<string, any>>(srv.base, "GET", "/api/metrics");
    assert.equal(after.status, 200);
    assert.equal(after.headers.get("cache-control"), "no-store");
    assert.ok(after.body.counters.runs_submitted >= startSubmitted + 1);
    assert.ok(after.body.counters.runs_completed >= 1);
    assert.equal(after.body.gauges.runs_active, 0);
    assert.equal(after.body.gauges.runs_queued, 0);
    assert.equal(after.body.gauges.runs_awaiting_approval, 0);
  } finally {
    await srv.close();
  }
});

test("GET /api/metrics does not affect unrelated routes", async () => {
  const srv = await startServer();
  try {
    const metrics = await api<Record<string, any>>(srv.base, "GET", "/api/metrics");
    assert.equal(metrics.status, 200);

    const health = await api<Record<string, any>>(srv.base, "GET", "/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
    assert.deepEqual(Object.keys(health.body.runs).sort(), ["active", "queued"]);

    const sessions = await api<unknown[]>(srv.base, "GET", "/api/sessions");
    assert.equal(sessions.status, 200);
    assert.ok(Array.isArray(sessions.body));

    const missing = await api<Record<string, unknown>>(srv.base, "GET", "/api/definitely-not-here");
    assert.equal(missing.status, 404);
  } finally {
    await srv.close();
  }
});
