/**
 * Structured serve log (--log-file) tests.
 *
 * Run with: node tests/run-all.ts (or node --test tests/)
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { resolveConfig, type Config } from "../src/config.ts";
import { createServer, type ServerHandle, type ServerOptions } from "../src/server.ts";
import { attachTestWorkspace, withRunWorkspace } from "./serverworkspacehelper.ts";

function tmpdir(prefix: string): { root: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function mockConfig(extra: Record<string, unknown> = {}): () => Config {
  return () => resolveConfig({ provider: "mock", mode: "consult", ...extra });
}

interface RunningServer {
  base: string;
  handle: ServerHandle;
  dir: string;
  logFile: string;
  close(): Promise<void>;
  cleanup(): void;
}

async function startServer(
  options: ServerOptions & { logFile: string },
): Promise<RunningServer> {
  const tmp = tmpdir("tb-srvlog-");
  const logFile = path.resolve(options.logFile);
  const handle = createServer({
    configFactory: mockConfig(),
    webDist: null,
    ...options,
    sessionsDir: options.sessionsDir ? path.resolve(options.sessionsDir) : tmp.root,
    logFile,
  });
  const server = await handle.listen("127.0.0.1", 0);
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  await attachTestWorkspace(base);
  return {
    base,
    handle,
    dir: options.sessionsDir ? path.resolve(options.sessionsDir) : tmp.root,
    logFile,
    close: async () => {
      await handle.close();
    },
    cleanup: () => tmp.cleanup(),
  };
}

async function api<T = unknown>(
  base: string,
  method: string,
  route: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: T; text: string }> {
  const runBody = withRunWorkspace(base, method, route, body);
  const res = await fetch(`${base}${route}`, {
    method,
    headers: {
      ...(runBody === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: runBody === undefined ? undefined : JSON.stringify(runBody),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json: json as T, text };
}

function readLogLines(logFile: string): Array<Record<string, unknown>> {
  const raw = fs.readFileSync(logFile, "utf-8");
  return raw
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function waitForRunTerminal(base: string, runId: string, timeoutMs = 10_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await api<Record<string, unknown>>(base, "GET", `/api/runs/${encodeURIComponent(runId)}`);
    if (res.status === 200) {
      const status = String(res.json.status ?? "");
      if (["completed", "failed", "cancelled"].includes(status)) return res.json;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`run ${runId} did not reach terminal state within ${timeoutMs}ms`);
}

test("serve log writes start/request/run/stop line shapes", async () => {
  const tmp = tmpdir("tb-log-shape-");
  const logFile = path.join(tmp.root, "serve.jsonl");
  const srv = await startServer({ logFile });
  try {
    // Request with query string - query must be stripped in log.
    const health = await api(srv.base, "GET", "/api/health?secret=token&access=1");
    assert.equal(health.status, 200);

    const submit = await api<Record<string, unknown>>(srv.base, "POST", "/api/runs", {
      task: "log shape task",
      session: "log-shape.jsonl",
    });
    assert.ok(submit.status === 200 || submit.status === 202, `unexpected status ${submit.status}`);
    const runId = String(submit.json.run_id ?? submit.json.id ?? "");
    assert.ok(runId.length > 0);
    await waitForRunTerminal(srv.base, runId);

    await srv.close();
    const lines = readLogLines(logFile);
    assert.ok(lines.length >= 4, `expected >=4 lines, got ${lines.length}`);

    for (const line of lines) {
      assert.equal(typeof line.ts, "string");
      assert.ok(/\d{4}-\d{2}-\d{2}T/.test(String(line.ts)));
      assert.equal(typeof line.event, "string");
      // Every line must be bounded.
      assert.ok(JSON.stringify(line).length <= 4096);
    }

    const start = lines.find((l) => l.event === "server_start");
    assert.ok(start, "missing server_start");
    assert.equal(typeof start.pid, "number");
    assert.equal(typeof start.port, "number");
    assert.equal(typeof start.sessions_dir, "string");
    assert.equal(typeof start.version, "string");

    const request = lines.find((l) => l.event === "request" && l.path === "/api/health");
    assert.ok(request, "missing request for /api/health");
    assert.equal(request.method, "GET");
    assert.equal(request.status, 200);
    assert.equal(typeof request.duration_ms, "number");
    assert.equal(typeof request.bytes, "number");
    // Query must be stripped.
    assert.equal(request.path, "/api/health");

    const phases = lines
      .filter((l) => l.event === "run" && l.run_id === runId)
      .map((l) => String(l.phase));
    assert.ok(phases.includes("submitted"), `missing submitted phase: ${phases.join(",")}`);
    assert.ok(
      phases.includes("finished") || phases.includes("failed") || phases.includes("cancelled"),
      `missing terminal phase: ${phases.join(",")}`,
    );
    for (const runLine of lines.filter((l) => l.event === "run" && l.run_id === runId)) {
      assert.equal(runLine.session, "log-shape.jsonl");
      assert.equal(typeof runLine.run_id, "string");
    }

    const stop = lines.find((l) => l.event === "server_stop");
    assert.ok(stop, "missing server_stop");
    assert.equal(typeof stop.reason, "string");
    assert.equal(typeof stop.uptime_ms, "number");
  } finally {
    try {
      await srv.close();
    } catch {
      // already closed
    }
    srv.cleanup();
    tmp.cleanup();
  }
});

test("serve log strips query and never logs sensitive fields", async () => {
  const tmp = tmpdir("tb-log-privacy-");
  const logFile = path.join(tmp.root, "serve.jsonl");
  const secretHeader = "Bearer super-secret-token";
  const secretTask = "task contains sk-live-secret and password=hunter2";
  const srv = await startServer({ logFile });
  try {
    await api(
      srv.base,
      "GET",
      "/api/health?api_key=sk-live-secret&token=hunter2",
      undefined,
      { Authorization: secretHeader, Cookie: "session=secret-cookie" },
    );
    const submit = await api<Record<string, unknown>>(srv.base, "POST", "/api/runs", {
      task: secretTask,
      session: "privacy.jsonl",
    });
    assert.ok(submit.status === 200 || submit.status === 202, `unexpected status ${submit.status}`);
    await waitForRunTerminal(srv.base, String(submit.json.run_id ?? submit.json.id ?? ""));

    await srv.close();
    const raw = fs.readFileSync(logFile, "utf-8");
    assert.ok(!raw.includes(secretHeader), "Authorization leaked into log");
    assert.ok(!raw.includes("secret-cookie"), "cookie leaked into log");
    assert.ok(!raw.includes("sk-live-secret"), "secret leaked into log");
    assert.ok(!raw.includes("hunter2"), "secret leaked into log");
    assert.ok(!raw.includes(secretTask), "task text leaked into log");
    assert.ok(!raw.includes("api_key="), "query string leaked into log");

    const lines = readLogLines(logFile);
    const requestLines = lines.filter((l) => l.event === "request");
    for (const line of requestLines) {
      const p = String(line.path ?? "");
      assert.ok(!p.includes("?"), `query not stripped: ${p}`);
      assert.ok(!p.includes("@"), `userinfo not stripped: ${p}`);
    }
  } finally {
    try {
      await srv.close();
    } catch {
      // already closed
    }
    srv.cleanup();
    tmp.cleanup();
  }
});

test("serve log clips long string fields and never emits unbounded line", async () => {
  const tmp = tmpdir("tb-log-clip-");
  const logFile = path.join(tmp.root, "serve.jsonl");
  const srv = await startServer({ logFile });
  try {
    const longPath = "/api/health/" + "a".repeat(6000);
    // The route may 404; we only care that the log line is bounded and valid.
    await api(srv.base, "GET", longPath);
    await srv.close();
    const raw = fs.readFileSync(logFile, "utf-8");
    const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
    assert.ok(lines.length > 0);
    for (const line of lines) {
      assert.ok(line.length <= 4096, `line exceeded 4096 chars: ${line.length}`);
      const parsed = JSON.parse(line) as Record<string, unknown>;
      assert.equal(typeof parsed.event, "string");
    }
    // The long request should have produced a clipped path or a bounded line.
    const requestLines = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((l) => l.event === "request");
    assert.ok(requestLines.length > 0);
  } finally {
    try {
      await srv.close();
    } catch {
      // already closed
    }
    srv.cleanup();
    tmp.cleanup();
  }
});

test("serve log is fail-soft after a later write failure", async () => {
  const tmp = tmpdir("tb-log-failsoft-");
  const logFile = path.join(tmp.root, "serve.jsonl");
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  let srv: RunningServer | undefined;
  try {
    srv = await startServer({ logFile });
    // Ensure startup wrote at least server_start.
    const initial = readLogLines(logFile);
    assert.ok(initial.some((l) => l.event === "server_start"));

    // Sabotage the log path after startup: replace file with a directory so
    // appendFileSync fails on Windows and POSIX.
    fs.rmSync(logFile, { force: true });
    fs.mkdirSync(logFile, { recursive: true });

    const res = await api(srv.base, "GET", "/api/health");
    assert.equal(res.status, 200, "server should keep serving after log failure");
    // Give the close-event log write a chance to happen.
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(
      warnings.some((w) => w.includes("serve log write failed")),
      `expected stderr warning, got: ${warnings.join(" | ")}`,
    );
  } finally {
    console.warn = originalWarn;
    try {
      await srv?.close();
    } catch {
      // already closed
    }
    srv?.cleanup();
    tmp.cleanup();
  }
});

test("serve log rejects invalid startup path", async () => {
  const tmp = tmpdir("tb-log-badpath-");
  try {
    const dirPath = path.join(tmp.root, "as-dir");
    fs.mkdirSync(dirPath, { recursive: true });
    assert.throws(
      () =>
        createServer({
          configFactory: mockConfig(),
          webDist: null,
          sessionsDir: path.join(tmp.root, "sessions"),
          logFile: dirPath,
        }),
      /directory/,
    );
  } finally {
    tmp.cleanup();
  }
});
