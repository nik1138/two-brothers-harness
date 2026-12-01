/**
 * Executable-acceptance server/API/settings surfaces. Hermetic: real loopback
 * HTTP + SSE, the mock provider, temp session stores and a Node-only verifier.
 *
 * Run with: node --test tests/acceptanceserver.test.ts
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { resolveConfig } from "../src/config.ts";
import { createServer, type ServerHandle, type ServerOptions } from "../src/server.ts";
import { attachTestWorkspace, withRunWorkspace } from "./serverworkspacehelper.ts";


const FIXTURE = fileURLToPath(new URL("./fixtures/acceptance-verifier.mjs", import.meta.url));
const PASS_COMMAND = [process.execPath, FIXTURE, "pass"];
const FAIL_COMMAND = [process.execPath, FIXTURE, "fail"];

function tmpdir(): { root: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-acceptance-server-"));
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

interface RunningServer {
  base: string;
  handle: ServerHandle;
  close(): Promise<void>;
}

async function startServer(root: string, options: ServerOptions = {}): Promise<RunningServer> {
  const handle = createServer({
    configFactory: () => resolveConfig({ provider: "mock", mode: "work", maxRounds: 0 }),
    sessionsDir: root,
    webDist: null,
    pluginsDir: path.join(root, "missing-plugins"),
    skillsDirs: [],
    commandsDirs: [],
    ...options,
  });
  const server = await handle.listen("127.0.0.1", 0);
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  await attachTestWorkspace(base);
  return {
    base,
    handle,
    close: () => handle.close(),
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

async function waitTerminal(base: string, runId: string): Promise<Record<string, any>> {
  assert.match(runId, /^[0-9a-f]{12}$/, `invalid run id: ${String(runId)}`);
  const deadline = Date.now() + 15_000;
  for (;;) {
    const { body } = await api<Record<string, any>>(base, "GET", `/api/runs/${runId}`);
    if (["completed", "failed", "cancelled"].includes(String(body.status))) return body;
    if (Date.now() > deadline) throw new Error(`run ${runId} did not finish in time`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function readSse(base: string, runId: string): Promise<Array<Record<string, any>>> {
  const response = await fetch(`${base}/api/runs/${runId}/events?after=0`, {
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200);
  const text = await response.text();
  return text
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice(6)) as Record<string, any>);
}

function readSession(root: string, name: string): Array<Record<string, any>> {
  return fs
    .readFileSync(path.join(root, name), "utf-8")
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Record<string, any>);
}

function reviewPoints(root: string, name: string): string[] {
  const review = readSession(root, name).filter((event) => event.kind === "review").at(-1);
  assert.ok(review, "session JSONL contains a review envelope");
  return review.payload.points as string[];
}

function seedAcceptance(root: string, command: string[], timeoutMs = 30_000): void {
  fs.writeFileSync(
    path.join(root, "settings.json"),
    JSON.stringify({
      version: 1,
      acceptance: { command, timeout_ms: timeoutMs, required: true },
    }),
    "utf-8",
  );
}

test("server failed acceptance is terminal failed in API, SSE, sidecar and session JSONL", async () => {
  const dir = tmpdir();
  seedAcceptance(dir.root, PASS_COMMAND);
  const srv = await startServer(dir.root, {
    acceptance: { command: FAIL_COMMAND, timeoutMs: 10_000, required: true },
  });
  try {
    const started = await api<{ run_id: string; session: string }>(srv.base, "POST", "/api/runs", {
      task: "Fail executable acceptance",
      mode: "work",
      session: "acceptance-failed.jsonl",
    });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const runId = started.body.run_id;
    assert.match(runId, /^[0-9a-f]{12}$/, JSON.stringify(started.body));
    const record = await waitTerminal(srv.base, runId);
    assert.equal(record.status, "failed");
    assert.equal(record.error, "work acceptance not passed (failed); decision withheld: missing artifact");
    assert.equal(record.acceptance.status, "failed");
    assert.equal(record.acceptance.criteria_count, 2);
    assert.equal(record.acceptance.checks.length, 2);
    assert.equal(record.decision, undefined);

    const events = await readSse(srv.base, runId);
    const completed = events.filter((event) => event.type === "acceptance_completed");
    assert.equal(completed.length, 1);
    assert.equal(completed[0].status, "failed");
    const runError = events.filter((event) => event.type === "run_error");
    assert.equal(runError.length, 1);
    assert.equal(runError[0].message, record.error);
    assert.equal(events.at(-1)?.type, "run_end");
    assert.equal(events.at(-1)?.status, "failed");
    assert.equal(events.at(-1)?.acceptance.status, "failed");

    const sidecar = srv.handle.state.runtimeEvents.load(started.body.session);
    assert.equal(sidecar.filter((event) => event.type === "acceptance_completed").length, 1);
    assert.equal(sidecar.filter((event) => event.type === "run_error").length, 1);
    assert.equal(reviewPoints(dir.root, started.body.session)[0], "acceptance: failed (0/2 checks passed); missing artifact");
  } finally {
    await srv.close();
    dir.cleanup();
  }
});

test("server per-run acceptance overrides ServerOptions and a passing run completes", async () => {
  const dir = tmpdir();
  seedAcceptance(dir.root, FAIL_COMMAND);
  const srv = await startServer(dir.root, {
    acceptance: { command: FAIL_COMMAND, timeoutMs: 10_000, required: true },
  });
  try {
    const started = await api<{ run_id: string; session: string }>(srv.base, "POST", "/api/runs", {
      task: "Pass executable acceptance",
      mode: "work",
      session: "acceptance-passed.jsonl",
      acceptance: { command: PASS_COMMAND, timeout_ms: 10_000 },
    });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const runId = started.body.run_id;
    assert.match(runId, /^[0-9a-f]{12}$/, JSON.stringify(started.body));
    const record = await waitTerminal(srv.base, runId);
    assert.equal(record.status, "completed");
    assert.equal(record.error, undefined);
    assert.equal(record.acceptance.status, "passed");
    assert.ok(record.decision.decision);

    const events = await readSse(srv.base, runId);
    assert.equal(events.filter((event) => event.type === "acceptance_completed").length, 1);
    assert.equal(events.find((event) => event.type === "acceptance_completed")?.status, "passed");
    assert.equal(events.some((event) => event.type === "run_error"), false);
    assert.equal(events.at(-1)?.status, "completed");
    const sidecar = srv.handle.state.runtimeEvents.load(started.body.session);
    assert.equal(sidecar.find((event) => event.type === "acceptance_completed")?.status, "passed");
    assert.equal(reviewPoints(dir.root, started.body.session)[0], "acceptance: passed (2/2 checks passed)");
  } finally {
    await srv.close();
    dir.cleanup();
  }
});

test("run API command null still clears an inherited verifier and fails closed", async () => {
  const dir = tmpdir();
  seedAcceptance(dir.root, FAIL_COMMAND);
  const srv = await startServer(dir.root);
  try {
    const started = await api<{ run_id: string }>(srv.base, "POST", "/api/runs", {
      task: "Clear the inherited acceptance command",
      mode: "work",
      session: "acceptance-cleared.jsonl",
      acceptance: { command: null },
    });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const record = await waitTerminal(srv.base, started.body.run_id);
    assert.equal(record.status, "failed");
    assert.equal(record.acceptance.status, "unverified");
    assert.equal(record.acceptance.cause, "not_configured");
    assert.equal(record.decision, undefined);
    const events = await readSse(srv.base, started.body.run_id);
    const completed = events.filter((event) => event.type === "acceptance_completed");
    assert.equal(completed.length, 1);
    assert.equal(completed[0].cause, "not_configured");
  } finally {
    await srv.close();
    dir.cleanup();
  }
});

test("settings acceptance defaults, PUT/GET round-trip, restart and non-persisted ServerOptions overlay", async () => {
  const dir = tmpdir();
  let srv = await startServer(dir.root);
  try {
    const initial = await api<Record<string, any>>(srv.base, "GET", "/api/settings");
    assert.deepEqual(initial.body.acceptance, { timeout_ms: 30_000, required: false, pinned: false });
  } finally {
    await srv.close();
  }

  srv = await startServer(dir.root, {
    acceptance: { command: FAIL_COMMAND, timeoutMs: 22_222, required: false },
  });
  try {
    const pinned = await api<Record<string, any>>(srv.base, "GET", "/api/settings");
    assert.deepEqual(pinned.body.acceptance, {
      command: FAIL_COMMAND,
      timeout_ms: 22_222,
      required: false,
      pinned: true,
    });
    const saved = { command: PASS_COMMAND, timeout_ms: 12_345, required: true };
    const put = await api<Record<string, any>>(srv.base, "PUT", "/api/settings", { acceptance: saved });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.deepEqual(put.body.acceptance, { ...saved, command: FAIL_COMMAND, timeout_ms: 22_222, required: false, pinned: true });
    const onDisk = JSON.parse(fs.readFileSync(path.join(dir.root, "settings.json"), "utf-8")) as Record<string, any>;
    assert.deepEqual(onDisk.acceptance, saved, "only the operator save is persisted");
  } finally {
    await srv.close();
  }

  srv = await startServer(dir.root);
  try {
    const restarted = await api<Record<string, any>>(srv.base, "GET", "/api/settings");
    assert.deepEqual(restarted.body.acceptance, {
      command: PASS_COMMAND,
      timeout_ms: 12_345,
      required: true,
      pinned: false,
    });
  } finally {
    await srv.close();
  }
});

test("settings acceptance rejects invalid sections without mutating the saved value", async () => {
  const dir = tmpdir();
  const srv = await startServer(dir.root);
  try {
    const saved = { command: PASS_COMMAND, timeout_ms: 12_345, required: true };
    assert.equal((await api(srv.base, "PUT", "/api/settings", { acceptance: saved })).status, 200);
    const settingsFile = path.join(dir.root, "settings.json");
    const before = fs.readFileSync(settingsFile, "utf-8");
    const invalid: unknown[] = [
      null,
      [],
      "pass",
      { command: "node" },
      { command: [] },
      { command: [process.execPath, 3] },
      { command: [process.execPath, ""] },
      { timeout_ms: 0 },
      { timeout_ms: 1.5 },
      { timeout_ms: "1000" },
      { required: "true" },
      { unknown: true },
    ];
    for (const acceptance of invalid) {
      const response = await api(srv.base, "PUT", "/api/settings", { acceptance });
      assert.equal(response.status, 400, `${JSON.stringify(acceptance)}: ${JSON.stringify(response.body)}`);
      assert.equal(fs.readFileSync(settingsFile, "utf-8"), before);
    }
    const after = await api<Record<string, any>>(srv.base, "GET", "/api/settings");
    assert.deepEqual(after.body.acceptance, { ...saved, pinned: false });
  } finally {
    await srv.close();
    dir.cleanup();
  }
});

test("run API validates per-run acceptance before creating a run", async () => {
  const dir = tmpdir();
  const srv = await startServer(dir.root);
  try {
    for (const acceptance of [{ command: "node" }, { timeout_ms: 0 }, { required: "yes" }]) {
      const response = await api(srv.base, "POST", "/api/runs", {
        task: "Invalid acceptance",
        mode: "work",
        acceptance,
      });
      assert.equal(response.status, 400, JSON.stringify(response.body));
    }
    const runs = await api<unknown[]>(srv.base, "GET", "/api/runs");
    assert.deepEqual(runs.body, []);
  } finally {
    await srv.close();
    dir.cleanup();
  }
});
