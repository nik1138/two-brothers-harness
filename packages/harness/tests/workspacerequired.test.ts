/**
 * Serve-run admission: `POST /api/run` and `POST /api/runs` refuse an unbound
 * run before anything is materialized.
 *
 * Contract (serve API only; CLI/TUI enforcement is a later slice): an omitted
 * `workspace_id` inherits the session's linked workspace; when neither resolves,
 * the route returns 400 `select a workspace to start` before creating a session
 * file, run record, runtime sidecar or leaving a reservation behind. An explicit
 * unknown `workspace_id` keeps 400 `unknown workspace_id` and is never
 * retargeted. Binding a workspace through PATCH unblocks the session; clearing
 * it re-refuses the next unbound run.
 *
 * Hermetic: mock providers over an in-process server on an ephemeral loopback
 * port; temp sessions/workspace dirs.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { resolveConfig } from "../src/config.ts";
import { MockProvider } from "../src/provider.ts";
import { createServer, type ServerHandle, type ServerOptions } from "../src/server.ts";
import { PASS_ACCEPTANCE_COMMAND } from "./fixtures/acceptance-pass.ts";

function tmpdir(prefix: string): { root: string; cleanup(): void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

interface RunningServer {
  base: string;
  sessionsDir: string;
  handle: ServerHandle;
  close(): Promise<void>;
}

async function startServer(options: ServerOptions = {}): Promise<RunningServer> {
  const tmp = tmpdir("tb-ws-required-");
  const sessionsDir = options.sessionsDir ? path.resolve(options.sessionsDir) : tmp.root;
  const handle = createServer({
    configFactory: () => resolveConfig({ provider: "mock", mode: "consult" }),
    webDist: null,
    ...options,
    sessionsDir,
  });
  const server = await handle.listen("127.0.0.1", 0);
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}`,
    sessionsDir,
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
): Promise<{ status: number; body: T }> {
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
const patch = <T = unknown>(base: string, route: string, body?: unknown) =>
  api<T>(base, "PATCH", route, body);

async function waitTerminal(
  base: string,
  runId: string,
  timeoutMs = 15_000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { body } = await get<Record<string, unknown>>(base, `/api/runs/${runId}`);
    if (["completed", "failed", "cancelled"].includes(String(body.status))) return body;
    if (Date.now() > deadline) throw new Error(`run ${runId} did not finish in time`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function registerWorkspace(base: string, root: string): Promise<string> {
  const created = await post<Record<string, unknown>>(base, "/api/workspaces", {
    path: root,
    name: "ws",
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return String(created.body.id);
}

function sessionArtifacts(sessionsDir: string, name: string): string[] {
  const stem = name.replace(/\.jsonl$/, "");
  const hits: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.includes(stem)) hits.push(path.relative(sessionsDir, full));
    }
  };
  if (fs.existsSync(sessionsDir)) walk(sessionsDir);
  return hits.sort();
}

test("POST /api/runs refuses an unbound run before anything is materialized", async () => {
  const srv = await startServer();
  try {
    const session = "fresh-unbound.jsonl";
    const refused = await post<Record<string, unknown>>(srv.base, "/api/runs", {
      task: "hello",
      session,
    });
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.equal(refused.body.detail, "select a workspace to start");

    const runs = await get<unknown[]>(srv.base, "/api/runs");
    assert.equal(runs.status, 200);
    assert.deepEqual(runs.body, [], "no run record was created");

    const sessions = await get<Array<Record<string, unknown>>>(srv.base, "/api/sessions");
    assert.equal(sessions.status, 200);
    assert.equal(sessions.body.some((s) => s.name === session), false, "no session was created");
    assert.deepEqual(sessionArtifacts(srv.sessionsDir, session), [], "no session file or sidecar");
  } finally {
    await srv.close();
  }
});

test("POST /api/run refuses an unbound run and leaves no sync reservation behind", async () => {
  const ws = tmpdir("tb-ws-required-sync-ws-");
  const srv = await startServer();
  try {
    const session = "fresh-sync-unbound.jsonl";
    const refused = await post<Record<string, unknown>>(srv.base, "/api/run", {
      task: "hello",
      session,
    });
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.equal(refused.body.detail, "select a workspace to start");
    assert.deepEqual(sessionArtifacts(srv.sessionsDir, session), [], "no session file or sidecar");

    // The refusal released any sync reservation: a bound sync run can proceed.
    const workspaceId = await registerWorkspace(srv.base, ws.root);
    const bound = await post<Record<string, unknown>>(srv.base, "/api/run", {
      task: "hello",
      session,
      workspace_id: workspaceId,
    });
    assert.equal(bound.status, 200, JSON.stringify(bound.body));
    assert.equal(bound.body.session, session);
  } finally {
    await srv.close();
    ws.cleanup();
  }
});

test("explicit unknown workspace_id stays unknown and is never silently retargeted", async () => {
  const ws = tmpdir("tb-ws-required-unknown-ws-");
  const srv = await startServer();
  try {
    const workspaceId = await registerWorkspace(srv.base, ws.root);
    const created = await post<Record<string, unknown>>(srv.base, "/api/sessions", {
      title: "linked",
      workspace_id: workspaceId,
    });
    assert.equal(created.status, 201);
    const session = String(created.body.name);

    for (const route of ["/api/runs", "/api/run"] as const) {
      const res = await post<Record<string, unknown>>(srv.base, route, {
        task: "hello",
        session,
        workspace_id: "ws-missing",
      });
      assert.equal(res.status, 400, `${route} ${JSON.stringify(res.body)}`);
      assert.equal(res.body.detail, "unknown workspace_id");
    }

    const runs = await get<unknown[]>(srv.base, "/api/runs");
    assert.deepEqual(runs.body, [], "the refused background run left no record");
  } finally {
    await srv.close();
    ws.cleanup();
  }
});

test("a session-linked workspace is inherited when workspace_id is omitted", async () => {
  const ws = tmpdir("tb-ws-required-inherit-ws-");
  const srv = await startServer({
    providerOverrides: {
      junior: new MockProvider([
        { tool: "workspace_list_dir", args: { path: "." } },
        {
          text: JSON.stringify({
            result: "listed",
            artifacts: ["notes.txt"],
            notes: "",
            confidence: 0.8,
          }),
        },
      ]),
    },
  });
  try {
    fs.writeFileSync(path.join(ws.root, "notes.txt"), "hello");
    const workspaceId = await registerWorkspace(srv.base, ws.root);
    const created = await post<Record<string, unknown>>(srv.base, "/api/sessions", {
      title: "linked",
      workspace_id: workspaceId,
    });
    const session = String(created.body.name);

    const started = await post<Record<string, unknown>>(srv.base, "/api/runs", {
      task: "List the files",
      mode: "work",
      provider: "mock",
      session,
      acceptance: { command: PASS_ACCEPTANCE_COMMAND },
    });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const record = await waitTerminal(srv.base, String(started.body.run_id));
    assert.equal(record.status, "completed", JSON.stringify(record));
  } finally {
    await srv.close();
    ws.cleanup();
  }
});

test("PATCH bind unblocks an unbound session and PATCH clear re-refuses it", async () => {
  const ws = tmpdir("tb-ws-required-patch-ws-");
  const srv = await startServer();
  try {
    const workspaceId = await registerWorkspace(srv.base, ws.root);
    const created = await post<Record<string, unknown>>(srv.base, "/api/sessions", {
      title: "unbound",
    });
    assert.equal(created.status, 201);
    const session = String(created.body.name);

    const refused = await post<Record<string, unknown>>(srv.base, "/api/runs", {
      task: "hello",
      session,
    });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.detail, "select a workspace to start");

    const bound = await patch<Record<string, unknown>>(
      srv.base,
      `/api/sessions/${session}`,
      { workspace_id: workspaceId },
    );
    assert.equal(bound.status, 200, JSON.stringify(bound.body));
    assert.equal(bound.body.workspace_id, workspaceId);

    const started = await post<Record<string, unknown>>(srv.base, "/api/runs", {
      task: "hello",
      session,
    });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const record = await waitTerminal(srv.base, String(started.body.run_id));
    assert.equal(["completed", "failed", "cancelled"].includes(String(record.status)), true);

    const cleared = await patch<Record<string, unknown>>(
      srv.base,
      `/api/sessions/${session}`,
      { workspace_id: null },
    );
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    assert.equal("workspace_id" in cleared.body, false);

    const refusedAgain = await post<Record<string, unknown>>(srv.base, "/api/runs", {
      task: "hello again",
      session,
    });
    assert.equal(refusedAgain.status, 400, JSON.stringify(refusedAgain.body));
    assert.equal(refusedAgain.body.detail, "select a workspace to start");
  } finally {
    await srv.close();
    ws.cleanup();
  }
});
