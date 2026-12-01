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
import {
  createServer,
  SERVE_LOG_ROTATE_BYTES,
  type ServerHandle,
  type ServerOptions,
} from "../src/server.ts";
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

test("serve log records HEAD responses with bytes 0", async () => {
  const tmp = tmpdir("tb-log-head-");
  const logFile = path.join(tmp.root, "serve.jsonl");
  const srv = await startServer({ logFile });
  try {
    const head = await api(srv.base, "HEAD", "/api/health");
    assert.ok(head.status > 0, "HEAD request should return a status");
    // Server must remain healthy after HEAD.
    const get = await api(srv.base, "GET", "/api/health");
    assert.equal(get.status, 200);
    await srv.close();
    const lines = readLogLines(logFile);
    const headLine = lines.find((l) => l.event === "request" && l.method === "HEAD" && l.path === "/api/health");
    assert.ok(headLine, "missing HEAD request log line");
    assert.equal(headLine.status, head.status);
    assert.equal(headLine.bytes, 0);
  } finally {
    try { await srv.close(); } catch { /* already closed */ }
    srv.cleanup();
    tmp.cleanup();
  }
});

test("serve log records SSE request once on close with duration", async () => {
  const tmp = tmpdir("tb-log-sse-");
  const logFile = path.join(tmp.root, "serve.jsonl");
  const srv = await startServer({ logFile });
  try {
    // /api/stream requires an existing session.
    fs.writeFileSync(path.join(srv.dir, "sse.jsonl"), "", "utf-8");
    const controller = new AbortController();
    const res = await fetch(`${srv.base}/api/stream?session=sse.jsonl`, {
      signal: controller.signal,
      headers: { accept: "text/event-stream" },
    });
    assert.equal(res.status, 200);
    // Read a bit to ensure the long-lived response is established, then close.
    const reader = res.body?.getReader();
    if (reader) {
      await reader.read();
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    controller.abort();
    try { await reader?.cancel(); } catch { /* abort */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
    await srv.close();
    const lines = readLogLines(logFile);
    const sseLines = lines.filter((l) => l.event === "request" && l.path === "/api/stream");
    assert.equal(sseLines.length, 1, `expected exactly one /api/stream log line, got ${sseLines.length}`);
    assert.equal(sseLines[0].method, "GET");
    assert.equal(sseLines[0].status, 200);
    assert.equal(typeof sseLines[0].duration_ms, "number");
    assert.ok(Number(sseLines[0].duration_ms) >= 0);
  } finally {
    try { await srv.close(); } catch { /* already closed */ }
    srv.cleanup();
    tmp.cleanup();
  }
});

test("serve log records concurrent requests as independent valid lines", async () => {
  const tmp = tmpdir("tb-log-concurrent-");
  const logFile = path.join(tmp.root, "serve.jsonl");
  const srv = await startServer({ logFile });
  try {
    const [a, b] = await Promise.all([
      api(srv.base, "GET", "/api/health?x=1"),
      api(srv.base, "GET", "/api/plugins?y=2"),
    ]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    await srv.close();
    const lines = readLogLines(logFile);
    const reqA = lines.find((l) => l.event === "request" && l.path === "/api/health");
    const reqB = lines.find((l) => l.event === "request" && l.path === "/api/plugins");
    assert.ok(reqA, "missing /api/health request log line");
    assert.ok(reqB, "missing /api/plugins request log line");
    for (const line of [reqA, reqB]) {
      assert.equal(typeof line.status, "number");
      assert.equal(typeof line.duration_ms, "number");
      assert.equal(typeof line.bytes, "number");
      // Each line must be independently valid JSON and bounded.
      assert.ok(JSON.stringify(line).length <= 4096);
    }
    // Query must be stripped on both.
    assert.equal(reqA.path, "/api/health");
    assert.equal(reqB.path, "/api/plugins");
  } finally {
    try { await srv.close(); } catch { /* already closed */ }
    srv.cleanup();
    tmp.cleanup();
  }
});

test("serve log records writeHead-with-headers responses and accurate byte length", async () => {
  const tmp = tmpdir("tb-log-bytes-");
  const logFile = path.join(tmp.root, "serve.jsonl");
  const srv = await startServer({ logFile });
  try {
    const res = await api(srv.base, "GET", "/api/health");
    assert.equal(res.status, 200);
    assert.ok(res.text.length > 0);
    await srv.close();
    const lines = readLogLines(logFile);
    const req = lines.find((l) => l.event === "request" && l.method === "GET" && l.path === "/api/health");
    assert.ok(req, "missing /api/health request log line");
    assert.equal(req.status, 200);
    // writeHead is used with a headers object by writeJson; the line is still logged.
    assert.equal(typeof req.bytes, "number");
    // Byte accounting should match the actual UTF-8 byte length of the response body.
    assert.equal(req.bytes, Buffer.byteLength(res.text, "utf8"));
  } finally {
    try { await srv.close(); } catch { /* already closed */ }
    srv.cleanup();
    tmp.cleanup();
  }
});

test("serve log rotates at or over threshold and starts a fresh file", async () => {
  const tmp = tmpdir("tb-log-rotate-");
  const logFile = path.join(tmp.root, "serve.jsonl");
  const oldLine = JSON.stringify({ ts: "2000-01-01T00:00:00.000Z", event: "old" }) + "\n";
  fs.writeFileSync(logFile, oldLine, "utf-8");
  assert.equal(SERVE_LOG_ROTATE_BYTES, 10 * 1024 * 1024);
  const srv = await startServer({ logFile, logRotateBytes: Buffer.byteLength(oldLine, "utf8") });
  try {
    await srv.close();
    assert.ok(fs.existsSync(`${logFile}.1`), "rotated .1 file should exist");
    assert.equal(fs.readFileSync(`${logFile}.1`, "utf-8"), oldLine);
    const lines = readLogLines(logFile);
    assert.ok(lines.some((l) => l.event === "server_start"), "fresh log should contain server_start");
    assert.ok(!lines.some((l) => l.event === "old"), "fresh log should not contain rotated content");
  } finally {
    try { await srv.close(); } catch { /* already closed */ }
    srv.cleanup();
    tmp.cleanup();
  }
});

test("serve log rotation replaces an existing .1 file", async () => {
  const tmp = tmpdir("tb-log-rotate-replace-");
  const logFile = path.join(tmp.root, "serve.jsonl");
  const oldLine = JSON.stringify({ ts: "2000-01-01T00:00:00.000Z", event: "old" }) + "\n";
  fs.writeFileSync(logFile, oldLine, "utf-8");
  fs.writeFileSync(`${logFile}.1`, "stale-backup\n", "utf-8");
  const srv = await startServer({ logFile, logRotateBytes: Buffer.byteLength(oldLine, "utf8") });
  try {
    await srv.close();
    assert.equal(fs.readFileSync(`${logFile}.1`, "utf-8"), oldLine);
    const lines = readLogLines(logFile);
    assert.ok(lines.some((l) => l.event === "server_start"));
  } finally {
    try { await srv.close(); } catch { /* already closed */ }
    srv.cleanup();
    tmp.cleanup();
  }
});

test("serve log below threshold is left untouched", async () => {
  const tmp = tmpdir("tb-log-rotate-below-");
  const logFile = path.join(tmp.root, "serve.jsonl");
  const oldLine = JSON.stringify({ ts: "2000-01-01T00:00:00.000Z", event: "old" }) + "\n";
  fs.writeFileSync(logFile, oldLine, "utf-8");
  const srv = await startServer({ logFile, logRotateBytes: Buffer.byteLength(oldLine, "utf8") + 1 });
  try {
    await srv.close();
    assert.ok(!fs.existsSync(`${logFile}.1`), "below-threshold log should not rotate");
    const lines = readLogLines(logFile);
    assert.ok(lines.some((l) => l.event === "old"), "old content should remain");
    assert.ok(lines.some((l) => l.event === "server_start"), "new content should append");
  } finally {
    try { await srv.close(); } catch { /* already closed */ }
    srv.cleanup();
    tmp.cleanup();
  }
});

test("serve log rotation failure warns once and keeps serving original file", async () => {
  const tmp = tmpdir("tb-log-rotate-fail-");
  const logFile = path.join(tmp.root, "serve.jsonl");
  const oldLine = JSON.stringify({ ts: "2000-01-01T00:00:00.000Z", event: "old" }) + "\n";
  fs.writeFileSync(logFile, oldLine, "utf-8");
  // Make .1 unremovable: directory containing an open file handle (Windows-safe).
  const rotatedPath = `${logFile}.1`;
  fs.mkdirSync(rotatedPath, { recursive: true });
  const lockedPath = path.join(rotatedPath, "locked");
  fs.writeFileSync(lockedPath, "locked", "utf-8");
  const lockedFd = fs.openSync(lockedPath, "r");
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  let srv: RunningServer | undefined;
  try {
    srv = await startServer({ logFile, logRotateBytes: Buffer.byteLength(oldLine, "utf8") });
    const res = await api(srv.base, "GET", "/api/health");
    assert.equal(res.status, 200, "server should keep serving after rotation failure");
    await srv.close();
    srv = undefined;
    const rotationWarnings = warnings.filter((w) => w.includes("serve log rotation failed"));
    assert.equal(rotationWarnings.length, 1, `expected one rotation warning, got: ${warnings.join(" | ")}`);
    const lines = readLogLines(logFile);
    assert.ok(lines.some((l) => l.event === "old"), "original content should be preserved");
    assert.ok(lines.some((l) => l.event === "server_start"), "server should continue appending");
  } finally {
    console.warn = originalWarn;
    try { await srv?.close(); } catch { /* already closed */ }
    try { fs.closeSync(lockedFd); } catch { /* already closed */ }
    srv?.cleanup();
    tmp.cleanup();
  }
});
