/**
 * Server tests: real HTTP against the TS server, started in-process on an
 * ephemeral port (no subprocess spawning). Ports the hermetic coverage of the
 * original prototype's server and HTTP E2E tests (removed 2026-11-04; see git
 * history):
 * sessions CRUD + rename, synchronous runs, background run lifecycle over
 * SSE, approvals resolved over HTTP, follow-ups, cooperative stop, settings
 * round-trip + masking + env pinning, provider presets, fs/browse, static
 * serving, and 400s on invalid bodies.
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
import { pathToFileURL } from "node:url";

import { isCompactionSummary } from "../src/compaction.ts";
import { SessionStore } from "../src/session.ts";
import {
  SESSION_REWIND_STALE_DETAIL,
  SESSION_REWIND_UNREADABLE_DETAIL,
  sessionRevisionForBytes,
} from "../src/sessionrewind.ts";
import { resolveConfig, type Config } from "../src/config.ts";
import type { ChatMessage } from "../src/context.ts";
import type { McpTransport } from "@earendil-works/pi-mcp";
import { createInMemoryTransportPair } from "@earendil-works/pi-mcp/testing";
import { ModelEffortCatalog, ModelsDevCatalog } from "../src/modelcatalog.ts";
import { presetById } from "../src/presets.ts";
import {
  MockProvider,
  UsageTracker,
  type ChatOptions,
  type MockScriptStep,
  type Provider,
  type Tool,
  type ToolChatOptions,
  type ToolChatResponse,
  type UsageTotals,
} from "../src/provider.ts";
import {
  createServer,
  newSessionName,
  resolveDefaultWebDist,
  type ServerHandle,
  type ServerOptions,
} from "../src/server.ts";
import { attachTestWorkspace, withRunWorkspace } from "./serverworkspacehelper.ts";
import type { RunCost } from "../src/runtime.ts";
import { SettingsStore } from "../src/settings_store.ts";
import { ASK_USER_TOOL_NAME } from "../src/harness.ts";
import { PASS_ACCEPTANCE_COMMAND } from "./fixtures/acceptance-pass.ts";
import {
  INTERRUPT_AGENT_TOOL_NAME,
  LIST_AGENTS_TOOL_NAME,
  SEND_MESSAGE_TOOL_NAME,
  SUBAGENT_REPORT_TOOL_NAME,
  newSubagentId,
  SUBAGENT_TOOL_NAME,
  SubagentStore,
} from "../src/subagent.ts";

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tmpdir(prefix: string): { root: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** Mock-provider config, like Python's `lambda: Config(provider="mock", ...)`. */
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
  const tmp = tmpdir("tb-srv-");
  const handle = createServer({
    configFactory: mockConfig(),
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
    dir: options.sessionsDir ? path.resolve(options.sessionsDir) : tmp.root,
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

async function getRaw(base: string, route: string): Promise<{ status: number; headers: Record<string, string>; text: string }> {
  const res = await fetch(base + route, { method: "GET" });
  const text = await res.text();
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  return { status: res.status, headers, text };
}
async function headRaw(base: string, route: string): Promise<{ status: number; headers: Record<string, string>; text: string }> {
  const res = await fetch(base + route, { method: "HEAD" });
  const text = await res.text();
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  return { status: res.status, headers, text };
}

/** SSE reader: collects `data:` events until `stop` holds or the stream ends. */
function sseEvents(
  base: string,
  route: string,
  stop: (events: Array<Record<string, unknown>>) => boolean = () => false,
  timeoutMs = 20000,
): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolve, reject) => {
    const events: Array<Record<string, unknown>> = [];
    const req = http.get(base + route, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`SSE GET ${route} -> HTTP ${res.statusCode}`));
        res.resume();
        return;
      }
      let buf = "";
      let done = false;
      const finish = (): void => {
        if (!done) {
          done = true;
          resolve(events);
        }
      };
      res.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf-8");
        let idx: number;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          if (line.startsWith("data: ")) {
            events.push(JSON.parse(line.slice(6)) as Record<string, unknown>);
            if (stop(events)) {
              res.destroy();
              finish();
              return;
            }
          }
        }
      });
      res.on("end", finish);
      res.on("error", finish);
    });
    req.on("error", (exc) => {
      if (events.length > 0 && stop(events)) resolve(events);
      else reject(exc);
    });
    setTimeout(() => {
      req.destroy();
      reject(
        new Error(`SSE ${route} timed out; last events: ${JSON.stringify(events.slice(-3))}`),
      );
    }, timeoutMs).unref();
  });
}

/** Read the run-event stream until `run_end` (the server closes it). */
function runUntilEnd(base: string, runId: string, after = 0): Promise<Array<Record<string, unknown>>> {
  return sseEvents(base, `/api/runs/${runId}/events?after=${after}`, (events) =>
    events.some((e) => e.type === "run_end"),
  );
}

async function waitTerminal(
  base: string,
  runId: string,
  timeoutMs = 15000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { body } = await get<Record<string, unknown>>(base, `/api/runs/${runId}`);
    if (["completed", "failed", "cancelled"].includes(String(body.status))) return body;
    if (Date.now() > deadline) throw new Error(`run ${runId} did not finish in time`);
    await sleep(50);
  }
}

async function waitActive(
  base: string,
  session: string,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const records = await get<Array<Record<string, unknown>>>(
      base,
      `/api/runs?session=${encodeURIComponent(session)}`,
    );
    if (
      records.body.some((record) =>
        ["queued", "running", "waiting"].includes(String(record.status)),
      )
    ) {
      return;
    }
    if (Date.now() > deadline) throw new Error(`run for ${session} never became active`);
    await sleep(20);
  }
}

/** A provider that sleeps before every mock answer (cooperative-stop window). */
function slowProvider(delayMs: number): Provider {
  const inner = new MockProvider();
  return {
    async chat(messages: ChatMessage[], responseKind?: string, signal?: AbortSignal) {
      await sleep(delayMs);
      return inner.chat(messages, responseKind);
    },
    async chatWithTools(messages: ChatMessage[], tools: Tool[], options?: ToolChatOptions) {
      await sleep(delayMs);
      return inner.chatWithTools(messages, tools, options) as Promise<ToolChatResponse>;
    },
  };
}

/**
 * A mock provider with deterministic per-call usage, including cache counters
 * (wave 24 cost mapping tests). The harness reads `usageSnapshot()` after the
 * run, so this wrapper's tracker — not the inner MockProvider's — is the run's
 * usage source.
 */
function meteredMockProvider(
  input: number,
  output: number,
  cached: number,
  cacheWrite: number,
): Provider & { usageSnapshot(): UsageTotals } {
  const inner = new MockProvider();
  const tracker = new UsageTracker();
  const record = (): void => tracker.record(input, output, cached, cacheWrite);
  return {
    async chat(messages: ChatMessage[], responseKind?: string, _signal?: AbortSignal) {
      record();
      return inner.chat(messages, responseKind);
    },
    async chatWithTools(messages: ChatMessage[], tools: Tool[], options?: ToolChatOptions) {
      record();
      return inner.chatWithTools(messages, tools, options) as Promise<ToolChatResponse>;
    },
    usageSnapshot: () => tracker.snapshot(),
  };
}

/**
 * A metered provider that succeeds once (recording that call's usage), then
 * throws on every later call. A run using it fails only AFTER real spending,
 * which is the partial usage a failed record must keep.
 */
function failAfterOneMeteredCallProvider(
  input: number,
  output: number,
  cached: number,
  cacheWrite: number,
): Provider & { usageSnapshot(): UsageTotals } {
  const inner = new MockProvider();
  const tracker = new UsageTracker();
  let calls = 0;
  const recordOrThrow = (): void => {
    calls += 1;
    if (calls > 1) throw new Error("provider failed after one successful call");
    tracker.record(input, output, cached, cacheWrite);
  };
  return {
    async chat(messages: ChatMessage[], responseKind?: string, _signal?: AbortSignal) {
      recordOrThrow();
      return inner.chat(messages, responseKind);
    },
    async chatWithTools(messages: ChatMessage[], tools: Tool[], options?: ToolChatOptions) {
      recordOrThrow();
      return inner.chatWithTools(messages, tools, options) as Promise<ToolChatResponse>;
    },
    usageSnapshot: () => tracker.snapshot(),
  };
}

/** One consult cycle with the deterministic mock: 5 envelopes, usage 40/20. */
const CONSULT_KINDS = ["message", "consult", "proposal", "review", "decision"];
const EXPECTED_USAGE = {
  model_calls: 4,
  input_tokens: 40,
  output_tokens: 20,
  cached_tokens: 0,
  cache_write_tokens: 0,
};

// ---------------------------------------------------------------------------
// Stage 1: session files + synchronous run
// ---------------------------------------------------------------------------

test("list sessions: empty, then one entry after a sync run", async () => {
  const srv = await startServer();
  try {
    assert.deepEqual((await get(srv.base, "/api/sessions")).body, []);
    const res = await post(srv.base, "/api/run", { task: "build a catalog" });
    assert.equal(res.status, 200);
    const sessions = (await get<Array<Record<string, unknown>>>(srv.base, "/api/sessions")).body;
    assert.equal(sessions.length, 1);
    assert.ok(String(sessions[0].name).endsWith(".jsonl"));
  } finally {
    await srv.close();
  }
});

test("sync run persists envelopes", async () => {
  const srv = await startServer();
  try {
    const res = await post<Record<string, any>>(srv.base, "/api/run", {
      task: "build a catalog",
      mode: "consult",
    });
    assert.equal(res.status, 200);
    const kinds = (res.body.events as Array<Record<string, unknown>>).map((e) => e.kind);
    assert.deepEqual(kinds, CONSULT_KINDS);
    assert.ok(res.body.decision.decision);

    const detail = await get<Record<string, any>>(srv.base, `/api/sessions/${res.body.session}`);
    assert.equal(detail.status, 200);
    assert.equal((detail.body.events as unknown[]).length, 5);
  } finally {
    await srv.close();
  }
});

test("sync run: server compaction option compacts the persisted context", async () => {
  // Force is a one-shot consumed at the first loop iteration (agent-designed:
  // a fresh session is only the task envelope — nothing worth compacting), so
  // seed the session with a first run; the follow-up run then restores a
  // compactable context and the forced compaction lands in the session JSONL
  // as an ordinary envelope with dense seqs after the atomic rewrite.
  const srv = await startServer({ compaction: { force: true, keepRecentChars: 10 } });
  try {
    const first = await post<Record<string, any>>(srv.base, "/api/run", {
      task: "build a catalog",
      mode: "consult",
      session: "compacted",
    });
    assert.equal(first.status, 200);

    const second = await post<Record<string, any>>(srv.base, "/api/run", {
      task: "extend the catalog",
      mode: "consult",
      session: "compacted",
    });
    assert.equal(second.status, 200);
    assert.ok(second.body.decision.decision);

    const detail = await get<Record<string, any>>(srv.base, "/api/sessions/compacted.jsonl");
    assert.equal(detail.status, 200);
    const events = detail.body.events as Array<Record<string, any>>;
    assert.ok(
      events.some((event) => isCompactionSummary(event as never)),
      "expected a compaction summary envelope in the persisted session",
    );
    assert.deepEqual(
      events.map((event) => event.seq),
      Array.from({ length: events.length }, (_, index) => index + 1),
    );
  } finally {
    await srv.close();
  }
});

test("sync run: 400 on blank task / bad mode / bad provider", async () => {
  const srv = await startServer();
  try {
    assert.equal((await post(srv.base, "/api/run", { task: "  " })).status, 400);
    assert.equal((await post(srv.base, "/api/run", { task: "x", mode: "bad" })).status, 400);
    assert.equal((await post(srv.base, "/api/run", { task: "x", provider: "nope" })).status, 400);
    assert.equal((await post(srv.base, "/api/run", { mode: "consult" })).status, 400);
    assert.equal((await api(srv.base, "POST", "/api/run", "not json")).status, 400);
  } finally {
    await srv.close();
  }
});

test("session detail: 404 for unknown session", async () => {
  const srv = await startServer();
  try {
    assert.equal((await get(srv.base, "/api/sessions/nope.jsonl")).status, 404);
  } finally {
    await srv.close();
  }
});

test("named session appends with dense seq", async () => {
  const srv = await startServer();
  try {
    await post(srv.base, "/api/run", { task: "task one", session: "demo" });
    const res = await post<Record<string, any>>(srv.base, "/api/run", {
      task: "task two",
      session: "demo.jsonl",
    });
    assert.equal((res.body.events as unknown[]).length, 5);
    const detail = await get<Record<string, any>>(srv.base, "/api/sessions/demo.jsonl");
    const events = detail.body.events as Array<Record<string, unknown>>;
    assert.equal(events.length, 10);
    assert.deepEqual(
      events.map((e) => e.seq),
      Array.from({ length: 10 }, (_, i) => i + 1),
    );
  } finally {
    await srv.close();
  }
});

test("api/stream replays existing session events", async () => {
  const srv = await startServer();
  try {
    const res = await post<Record<string, unknown>>(srv.base, "/api/run", { task: "stream me" });
    const name = res.body.session;
    const events = await sseEvents(
      srv.base,
      `/api/stream?session=${encodeURIComponent(String(name))}`,
      (all) => all.length >= 1,
      5000,
    );
    assert.ok(events.length >= 1);
    assert.equal((events[0] as Record<string, unknown>).kind, "message");
  } finally {
    await srv.close();
  }
});

test("api/stream answers with the standard SSE headers", async () => {
  const srv = await startServer();
  try {
    const res = await post<Record<string, unknown>>(srv.base, "/api/run", { task: "stream me" });
    const name = String(res.body.session);
    const headers = await new Promise<http.IncomingHttpHeaders>((resolve, reject) => {
      const req = http.get(
        `${srv.base}/api/stream?session=${encodeURIComponent(name)}`,
        (incoming) => {
          incoming.once("data", () => {
            req.destroy();
            resolve(incoming.headers);
          });
          incoming.on("error", () => {
            // the destroyed socket may error after the headers were captured
          });
        },
      );
      req.on("error", reject);
    });
    assert.equal(headers["content-type"], "text/event-stream");
    assert.equal(headers["cache-control"], "no-cache");
    assert.equal(headers["x-accel-buffering"], "no");
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// Workspaces
// ---------------------------------------------------------------------------

test("a run inherits the session's linked workspace for tool calling", async () => {
  const srv = await startServer({
    providerOverrides: {
      junior: new MockProvider([
        { tool: "workspace_list_dir", args: { path: "." } },
        {
          text: JSON.stringify({
            result: "listed the linked workspace",
            artifacts: ["notes.txt"],
            notes: "",
            confidence: 0.8,
          }),
        },
      ]),
    },
  });
  const ws = tmpdir("tb-linked-tools-");
  try {
    fs.writeFileSync(path.join(ws.root, "notes.txt"), "hello from the linked workspace");
    const registered = await post<Record<string, any>>(srv.base, "/api/workspaces", {
      path: ws.root,
      name: "linked-tools",
    });
    assert.equal(registered.status, 201);
    const session = await post<Record<string, any>>(srv.base, "/api/sessions", {
      title: "linked tools",
      workspace_id: registered.body.id,
    });
    assert.equal(session.status, 201);

    // Exact web-composer shape when the sidebar filter is "all": the session
    // link is the only workspace source, so the run must inherit it.
    const started = await post<Record<string, any>>(srv.base, "/api/runs", {
      task: "List the files in the folder",
      mode: "work",
      provider: "mock",
      session: session.body.name,
      workspace_id: null,
      acceptance: { command: PASS_ACCEPTANCE_COMMAND },
    });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const events = await runUntilEnd(srv.base, started.body.run_id);
    assert.equal(events.at(-1)?.status, "completed");

    const audit = events.find(
      (event) => event.type === "prompt_audit" && event.role === "junior",
    );
    assert.ok(audit, "expected a junior prompt audit");
    assert.ok(
      (audit.tools as string[]).includes("workspace_list_dir"),
      `offered tools: ${JSON.stringify(audit.tools)}`,
    );
    const completed = events.find(
      (event) => event.type === "tool_completed" && event.tool === "workspace_list_dir",
    );
    assert.equal(completed?.status, "ok", JSON.stringify(completed));
  } finally {
    await srv.close();
    ws.cleanup();
  }
});

test("a file mention on a linked session reads through its workspace", async () => {
  const srv = await startServer();
  const ws = tmpdir("tb-linked-mention-");
  try {
    fs.writeFileSync(path.join(ws.root, "notes.txt"), "hello from the linked workspace");
    const registered = await post<Record<string, any>>(srv.base, "/api/workspaces", {
      path: ws.root,
      name: "linked-mention",
    });
    const session = await post<Record<string, any>>(srv.base, "/api/sessions", {
      title: "linked mention",
      workspace_id: registered.body.id,
    });

    // `workspace_id: null` is the explicit no-choice shape: the suite's
    // run-post helper must not inject its shared test workspace here, so the
    // session's linked workspace is the only source.
    const started = await post<Record<string, any>>(srv.base, "/api/runs", {
      task: "Use @./notes.txt",
      provider: "mock",
      session: session.body.name,
      workspace_id: null,
    });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const events = await runUntilEnd(srv.base, started.body.run_id);
    assert.equal(events.at(-1)?.status, "completed");

    const detail = await get<Record<string, any>>(
      srv.base,
      `/api/sessions/${encodeURIComponent(session.body.name)}`,
    );
    const first = detail.body.events[0] as Record<string, any>;
    assert.match(
      String(first?.payload?.text),
      /^<file path="notes.txt">\nhello from the linked workspace\n<\/file>$/,
    );
  } finally {
    await srv.close();
    ws.cleanup();
  }
});

test("legacy /api/run inherits the linked workspace for tools and file mentions", async () => {
  const srv = await startServer({
    providerOverrides: {
      junior: new MockProvider([
        { tool: "workspace_list_dir", args: { path: "." } },
        {
          text: JSON.stringify({
            result: "listed the linked workspace",
            artifacts: [],
            notes: "",
            confidence: 0.8,
          }),
        },
      ]),
    },
  });
  const ws = tmpdir("tb-sync-linked-");
  try {
    fs.writeFileSync(path.join(ws.root, "notes.txt"), "hello from the linked workspace");
    const registered = await post<Record<string, any>>(srv.base, "/api/workspaces", {
      path: ws.root,
      name: "sync-linked",
    });
    const session = await post<Record<string, any>>(srv.base, "/api/sessions", {
      title: "sync linked",
      workspace_id: registered.body.id,
    });

    const res = await post<Record<string, any>>(srv.base, "/api/run", {
      task: "Use @./notes.txt then list the files",
      mode: "work",
      provider: "mock",
      session: session.body.name,
      workspace_id: null,
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));

    const events = res.body.events as Array<Record<string, any>>;
    const detail = await get<Record<string, any>>(
      srv.base,
      `/api/sessions/${encodeURIComponent(session.body.name)}`,
    );
    assert.match(
      String((detail.body.events[0] as Record<string, any>)?.payload?.text),
      /^<file path="notes.txt">\nhello from the linked workspace\n<\/file>$/,
    );
    const review = events.find((event) => event.kind === "review");
    assert.ok(review, JSON.stringify(events.map((event) => event.kind)));
    const points = review.payload.points as string[];
    assert.ok(
      points.some((line) => line.startsWith("junior-tool: workspace_list_dir")),
      JSON.stringify(points),
    );
  } finally {
    await srv.close();
    ws.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Session metadata (create / rename / listing titles)
// ---------------------------------------------------------------------------

test("run gets a readable title in the listing", async () => {
  const srv = await startServer();
  try {
    await post(srv.base, "/api/run", { task: "build a readable catalog today" });
    const sessions = (await get<Array<Record<string, unknown>>>(srv.base, "/api/sessions")).body;
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].title, "build a readable catalog today");
    assert.ok(String(sessions[0].name).endsWith(".jsonl"));
    assert.ok("size" in sessions[0]);
    assert.ok("mtime" in sessions[0]);
  } finally {
    await srv.close();
  }
});

test("create and rename session", async () => {
  const srv = await startServer();
  try {
    const ws = await post<Record<string, unknown>>(srv.base, "/api/workspaces", {
      path: srv.dir,
      name: "meta-ws",
    });
    const created = await post<Record<string, any>>(srv.base, "/api/sessions", {
      title: "my session",
      workspace_id: ws.body.id,
    });
    assert.equal(created.status, 201);
    const name = created.body.name as string;
    assert.equal(created.body.title, "my session");

    const detail = await get<Record<string, any>>(srv.base, `/api/sessions/${name}`);
    assert.equal(detail.body.title, "my session");
    assert.equal(detail.body.workspace_id, ws.body.id);
    assert.deepEqual(detail.body.events, []);

    const renamed = await api<Record<string, unknown>>(
      srv.base,
      "PATCH",
      `/api/sessions/${name}`,
      { title: "renamed" },
    );
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.title, "renamed");
    const after = await get<Record<string, any>>(srv.base, `/api/sessions/${name}`);
    assert.equal(after.body.title, "renamed");

    assert.equal((await api(srv.base, "PATCH", `/api/sessions/${name}`, { title: "   " })).status, 400);
    assert.equal((await api(srv.base, "PATCH", "/api/sessions/nope.jsonl", { title: "x" })).status, 404);
    assert.equal((await post(srv.base, "/api/sessions", { workspace_id: "nope" })).status, 400);
  } finally {
    await srv.close();
  }
});

test("create without title falls back to the file stem", async () => {
  const srv = await startServer();
  try {
    const created = await post<Record<string, any>>(srv.base, "/api/sessions", {});
    assert.equal(created.status, 201);
    const name = created.body.name as string;
    const stem = name.replace(/\.jsonl$/, "");
    assert.equal(created.body.title, stem);
    const listing = (await get<Array<Record<string, unknown>>>(srv.base, "/api/sessions")).body;
    assert.equal(listing.find((s) => s.name === name)?.title, stem);
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

test("settings: never expose the api key", async () => {
  const srv = await startServer();
  try {
    const res = await api<Record<string, any>>(srv.base, "PUT", "/api/settings", {
      senior: {
        provider: "openai",
        model: "m-senior",
        base_url: "http://127.0.0.1:1234/v1",
        api_key: "secret-key",
      },
      junior: { model: "m-junior" },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.senior.model, "m-senior");
    assert.equal(res.body.senior.api_key_set, true);
    assert.equal(res.body.junior.api_key_set, false);

    const leaked = JSON.stringify((await get(srv.base, "/api/settings")).body);
    assert.ok(!leaked.includes("secret-key"));
    // ... and not into any other response body either
    assert.ok(!JSON.stringify((await get(srv.base, "/api/runs")).body).includes("secret-key"));
    assert.equal(
      (await api(srv.base, "PUT", "/api/settings", { senior: { provider: "bad" } })).status,
      400,
    );
  } finally {
    await srv.close();
  }
});

test("settings: effort is validated and model levels come from the catalog", async () => {
  const modelEfforts = new ModelEffortCatalog({
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          "opencode-go": {
            models: {
              "deepseek-v4.1-flash": {
                reasoning: true,
                reasoning_options: [{ type: "effort", values: ["low", "high", "max"] }],
              },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch,
    now: () => 1_000,
  });
  const srv = await startServer({ modelEfforts });
  try {
    const put = await api<Record<string, any>>(srv.base, "PUT", "/api/settings", {
      senior: { effort: "XHIGH" },
    });
    assert.equal(put.status, 200);
    assert.equal(put.body.senior.effort, "xhigh");
    assert.equal(
      (await api(srv.base, "PUT", "/api/settings", { senior: { effort: "high effort" } })).status,
      400,
    );

    const info = await get<Record<string, any>>(
      srv.base,
      "/api/model-efforts?provider=opencode-go&model=deepseek-v4.1-flash",
    );
    assert.equal(info.status, 200);
    assert.deepEqual(info.body.efforts, ["low", "high", "max"]);
    assert.equal(info.body.source, "models.dev");
    assert.deepEqual(
      (await get<Record<string, any>>(
        srv.base,
        "/api/model-efforts?provider=opencode-go&model=not-a-model",
      )).body.efforts,
      [],
    );
    assert.equal(
      (await get(srv.base, "/api/model-efforts?provider=opencode-go")).status,
      400,
    );
  } finally {
    await srv.close();
  }
});

test("settings: subagent route is validated, masked and preserved", async () => {
  const srv = await startServer();
  try {
    const secret = "helper-secret-9c1d";
    const put = await api<Record<string, any>>(srv.base, "PUT", "/api/settings", {
      subagent: {
        provider_ref: "opencode-go",
        base_url: "https://opencode.ai/inference/go/openai/v1",
        model: "helper-model",
        effort: "HIGH",
        api_key: secret,
      },
    });
    assert.equal(put.status, 200);
    assert.equal(put.body.subagent.provider_ref, "opencode-go");
    assert.equal(put.body.subagent.model, "helper-model");
    assert.equal(put.body.subagent.effort, "high");
    assert.equal(put.body.subagent.api_key_set, true);
    assert.ok(!JSON.stringify(put.body).includes(secret));

    const got = await get<Record<string, any>>(srv.base, "/api/settings");
    assert.equal(got.status, 200);
    assert.equal(got.body.subagent.model, "helper-model");
    assert.equal(got.body.subagent.api_key_set, true);
    assert.ok(!JSON.stringify(got.body).includes(secret));

    // A normal role save preserves the helper route.
    const roleSave = await api<Record<string, any>>(srv.base, "PUT", "/api/settings", {
      senior: { model: "senior-after-helper" },
    });
    assert.equal(roleSave.status, 200);
    assert.equal(roleSave.body.subagent.model, "helper-model");
    assert.equal(roleSave.body.subagent.provider_ref, "opencode-go");
    assert.equal(roleSave.body.subagent.api_key_set, true);

    // Strict ref/effort validation; a bad patch is a 400 and changes nothing.
    assert.equal(
      (await api(srv.base, "PUT", "/api/settings", {
        subagent: { provider_ref: "no-such-provider" },
      })).status,
      400,
    );
    assert.equal(
      (await api(srv.base, "PUT", "/api/settings", {
        subagent: { effort: "high effort" },
      })).status,
      400,
    );
    assert.equal(
      (await get<Record<string, any>>(srv.base, "/api/settings")).body.subagent.model,
      "helper-model",
    );

    const raw = fs.readFileSync(path.join(srv.dir, "settings.json"), "utf-8");
    assert.ok(!raw.includes(secret), "the helper key is sealed on disk");
    assert.ok(raw.includes('"subagent"'));
  } finally {
    await srv.close();
  }
});

test("deleting a provider clears its subagent route reference", async () => {
  const srv = await startServer();
  try {
    const created = await api<Record<string, any>>(srv.base, "POST", "/api/providers", {
      name: "helper-provider",
      base_url: "https://helper.example/v1",
      models: ["helper-model"],
    });
    assert.equal(created.status, 201);
    assert.equal(
      (await api(srv.base, "PUT", "/api/settings", {
        subagent: { provider_ref: "helper-provider", model: "helper-model" },
      })).status,
      200,
    );
    assert.equal(
      (await api(srv.base, "DELETE", "/api/providers/helper-provider")).status,
      200,
    );
    const after = await get<Record<string, any>>(srv.base, "/api/settings");
    assert.equal(after.body.subagent.provider_ref, null);
    assert.equal(after.body.subagent.model, "helper-model");
  } finally {
    await srv.close();
  }
});

test("settings: roundtrip across server restart (persisted, masked)", async () => {
  const tmp = tmpdir("tb-persist-");
  try {
    const srv = await startServer({ sessionsDir: tmp.root });
    const key = "sk-e2e-distinctive-key-7f3a9b1c";
    const put = await api<Record<string, any>>(srv.base, "PUT", "/api/settings", {
      senior: {
        provider: "mock",
        model: "senior-e2e-model",
        base_url: "http://127.0.0.1:59999/v1",
        api_key: key,
      },
      junior: { provider: "mock", model: "junior-e2e-model", base_url: "http://127.0.0.1:59998/v1" },
    });
    assert.equal(put.status, 200);
    assert.ok(!JSON.stringify(put.body).includes(key));
    await srv.close();

    const srv2 = await startServer({ sessionsDir: tmp.root });
    const after = (await get<Record<string, any>>(srv2.base, "/api/settings")).body;
    assert.equal(after.senior.provider, "mock");
    assert.equal(after.senior.model, "senior-e2e-model");
    assert.equal(after.senior.base_url, "http://127.0.0.1:59999/v1");
    assert.equal(after.senior.api_key_set, true);
    assert.equal(after.junior.model, "junior-e2e-model");
    assert.ok(!JSON.stringify(after).includes(key));
    await srv2.close();
  } finally {
    tmp.cleanup();
  }
});

test("settings: env-pinned values win at startup and are never persisted", async () => {
  const tmp = tmpdir("tb-envpin-");
  const saved = {
    TWO_BROTHERS_BASE_URL: process.env.TWO_BROTHERS_BASE_URL,
    TWO_BROTHERS_API_KEY: process.env.TWO_BROTHERS_API_KEY,
    TWO_BROTHERS_SENIOR_MODEL: process.env.TWO_BROTHERS_SENIOR_MODEL,
  };
  process.env.TWO_BROTHERS_BASE_URL = "http://127.0.0.1:59997/v1";
  process.env.TWO_BROTHERS_API_KEY = "env-pinned-secret";
  process.env.TWO_BROTHERS_SENIOR_MODEL = "env-senior-model";
  try {
    const srv = await startServer({ sessionsDir: tmp.root });
    try {
      // the startup overlay exposes the env values (env wins while set)
      const view = (await get<Record<string, any>>(srv.base, "/api/settings")).body;
      assert.equal(view.senior.base_url, "http://127.0.0.1:59997/v1");
      assert.equal(view.senior.model, "env-senior-model");
      assert.equal(view.senior.api_key_set, true);
      assert.equal(view.junior.base_url, "http://127.0.0.1:59997/v1");

      // a PUT carrying manual values updates the in-memory state (Python
      // parity — pinning protects persistence and the startup overlay, not
      // later operator edits)
      const res = await api<Record<string, any>>(srv.base, "PUT", "/api/settings", {
        senior: { model: "manual-model", base_url: "http://127.0.0.1:1/v1", api_key: "manual-key" },
      });
      assert.equal(res.status, 200);
      assert.ok(!JSON.stringify(res.body).includes("manual-key"));
      const after = (await get<Record<string, any>>(srv.base, "/api/settings")).body;
      assert.equal(after.senior.model, "manual-model");
      assert.equal(after.senior.base_url, "http://127.0.0.1:1/v1");

      // ... but neither the env values nor the pinned manual values reached
      // settings.json — env stays the source of truth for its fields
      const onDisk = fs.readFileSync(path.join(tmp.root, "settings.json"), "utf-8");
      for (const forbidden of [
        "env-pinned-secret",
        "http://127.0.0.1:59997",
        "env-senior-model",
        "manual-key",
        "manual-model",
        "http://127.0.0.1:1",
      ]) {
        assert.ok(!onDisk.includes(forbidden), `settings.json must not contain ${forbidden}`);
      }
    } finally {
      await srv.close();
    }
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    tmp.cleanup();
  }
});

test("settings: one-sided shared env pairs refuse startup instead of borrowing a stored half", () => {
  const tmp = tmpdir("tb-srv-env-pair-");
  const savedBase = process.env.TWO_BROTHERS_BASE_URL;
  const savedKey = process.env.TWO_BROTHERS_API_KEY;
  try {
    new SettingsStore(path.join(tmp.root, "settings.json")).write({
      senior: { provider: "openai", model: "m", base_url: "http://stored.example/v1", api_key: "synthetic-stored-key" },
    });
    delete process.env.TWO_BROTHERS_BASE_URL;
    process.env.TWO_BROTHERS_API_KEY = "synthetic-env-only-key";
    assert.throws(
      () => createServer({ configFactory: mockConfig(), sessionsDir: tmp.root, webDist: null }),
      /shared environment base URL and API key must be supplied together/,
    );

    delete process.env.TWO_BROTHERS_API_KEY;
    process.env.TWO_BROTHERS_BASE_URL = "http://env-only.example/v1";
    assert.throws(
      () => createServer({ configFactory: mockConfig(), sessionsDir: tmp.root, webDist: null }),
      /shared environment base URL and API key must be supplied together/,
    );
  } finally {
    if (savedBase === undefined) delete process.env.TWO_BROTHERS_BASE_URL;
    else process.env.TWO_BROTHERS_BASE_URL = savedBase;
    if (savedKey === undefined) delete process.env.TWO_BROTHERS_API_KEY;
    else process.env.TWO_BROTHERS_API_KEY = savedKey;
    tmp.cleanup();
  }
});

test("settings: schema state is additive and future-version writes are 409", async () => {
  const tmp = tmpdir("tb-settings-schema-");
  const settingsPath = path.join(tmp.root, "settings.json");
  try {
    // No file: a legacy/unversioned store is writable and reports null; the
    // first save creates a v1 document.
    const empty = await startServer({ sessionsDir: tmp.root });
    try {
      const view = await get<Record<string, any>>(empty.base, "/api/settings");
      assert.equal(view.status, 200);
      assert.deepEqual(view.body.schema, { version: null, supported: 1, writable: true });
      const put = await api<Record<string, any>>(empty.base, "PUT", "/api/settings", {
        junior: { model: "first-model" },
      });
      assert.equal(put.status, 200);
      assert.deepEqual((await get<Record<string, any>>(empty.base, "/api/settings")).body.schema, {
        version: 1,
        supported: 1,
        writable: true,
      });
      assert.equal(
        (JSON.parse(fs.readFileSync(settingsPath, "utf-8")) as Record<string, unknown>).version,
        1,
      );
    } finally {
      await empty.close();
    }

    // A legacy file keeps reading its known sections; the startup normalization
    // (and any later write) stamps v1 while preserving a same-version extension.
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({ senior: { model: "legacy-model" }, future_extension: { keep: true } }),
      "utf-8",
    );
    const legacy = await startServer({ sessionsDir: tmp.root });
    try {
      const view = await get<Record<string, any>>(legacy.base, "/api/settings");
      assert.equal(view.status, 200);
      assert.deepEqual(view.body.schema, { version: 1, supported: 1, writable: true });
      assert.equal(view.body.senior.model, "legacy-model");
      const put = await api<Record<string, any>>(legacy.base, "PUT", "/api/settings", {
        junior: { model: "junior-model" },
      });
      assert.equal(put.status, 200);
      assert.deepEqual((await get<Record<string, any>>(legacy.base, "/api/settings")).body.schema, {
        version: 1,
        supported: 1,
        writable: true,
      });
      const onDisk = JSON.parse(fs.readFileSync(settingsPath, "utf-8")) as Record<string, any>;
      assert.equal(onDisk.version, 1);
      assert.deepEqual(onDisk.future_extension, { keep: true });
    } finally {
      await legacy.close();
    }

    // A newer release's document: reads work, every settings write is a 409.
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        version: 2,
        senior: { model: "future-model" },
        future_extension: { from: "newer-release" },
      }),
      "utf-8",
    );
    const future = await startServer({ sessionsDir: tmp.root });
    try {
      const view = await get<Record<string, any>>(future.base, "/api/settings");
      assert.equal(view.status, 200);
      assert.deepEqual(view.body.schema, { version: 2, supported: 1, writable: false });
      assert.equal(view.body.senior.model, "future-model");

      const before = fs.readFileSync(settingsPath, "utf-8");
      const writes: Array<[string, string, unknown?]> = [
        ["PUT", "/api/settings", { senior: { model: "downgraded" } }],
        ["PUT", "/api/settings", { approval_policy: { mode: "allow-all" } }],
        ["PUT", "/api/settings", { compaction: { threshold_chars: 1 } }],
        ["POST", "/api/providers", { name: "new", base_url: "https://new.example/v1" }],
        ["DELETE", "/api/providers/acme"],
      ];
      for (const [method, route, body] of writes) {
        const res = await api<Record<string, unknown>>(future.base, method, route, body);
        assert.equal(res.status, 409, `${method} ${route} must refuse a future document`);
        assert.match(String(res.body.detail), /newer release/);
        assert.match(String(res.body.detail), /version 2/);
        assert.equal(
          fs.readFileSync(settingsPath, "utf-8"),
          before,
          `${method} ${route} must leave the newer document byte-identical`,
        );
      }
      assert.equal(fs.existsSync(settingsPath + ".tmp"), false);

      // An unknown session is still a 404, not a settings refusal.
      const unknown = await api<Record<string, unknown>>(
        future.base,
        "DELETE",
        "/api/sessions/s.jsonl",
      );
      assert.equal(unknown.status, 404);

      // Deleting a session clears its persisted approvals, so a read-only
      // document refuses even a session with no known approvals and keeps the
      // file: this release cannot prove a future shape has nothing to clear.
      fs.writeFileSync(path.join(tmp.root, "plain.jsonl"), "{}\n", "utf-8");
      const plain = await api<Record<string, unknown>>(
        future.base,
        "DELETE",
        "/api/sessions/plain.jsonl",
      );
      assert.equal(plain.status, 409);
      assert.match(String(plain.body.detail), /newer release/);
      assert.equal(fs.existsSync(path.join(tmp.root, "plain.jsonl")), true);

      const blockedDoc = { ...(JSON.parse(before) as Record<string, unknown>) };
      blockedDoc.approvals = { "blocked.jsonl": ["write\u0000hello.txt"] };
      fs.writeFileSync(settingsPath, JSON.stringify(blockedDoc), "utf-8");
      const blockedBefore = fs.readFileSync(settingsPath, "utf-8");
      fs.writeFileSync(path.join(tmp.root, "blocked.jsonl"), "{}\n", "utf-8");
      const blocked = await api<Record<string, unknown>>(
        future.base,
        "DELETE",
        "/api/sessions/blocked.jsonl",
      );
      assert.equal(blocked.status, 409);
      assert.match(String(blocked.body.detail), /newer release/);
      assert.equal(fs.existsSync(path.join(tmp.root, "blocked.jsonl")), true);
      assert.equal(fs.readFileSync(settingsPath, "utf-8"), blockedBefore);
    } finally {
      await future.close();
    }
  } finally {
    tmp.cleanup();
  }
});

test("settings: an unreadable document serves reads but refuses writes with 409", async () => {
  const tmp = tmpdir("tb-settings-unreadable-");
  try {
    const settingsPath = path.join(tmp.root, "settings.json");
    fs.mkdirSync(settingsPath);
    const sentinel = path.join(settingsPath, "keep.txt");
    fs.writeFileSync(sentinel, "untouched", "utf-8");
    const sessionFile = path.join(tmp.root, "session.jsonl");
    fs.writeFileSync(sessionFile, "{}\n", "utf-8");

    const server = await startServer({ sessionsDir: tmp.root });
    try {
      const view = await get<Record<string, any>>(server.base, "/api/settings");
      assert.equal(view.status, 200);
      assert.equal(view.body.schema.version, null);
      assert.equal(view.body.schema.supported, 1);
      assert.equal(view.body.schema.writable, false);
      assert.equal(view.body.schema.readable, false);
      assert.ok(String(view.body.schema.reason).length > 0);

      const put = await api<Record<string, unknown>>(server.base, "PUT", "/api/settings", {
        junior: { model: "must-not-write" },
      });
      assert.equal(put.status, 409);
      assert.match(String(put.body.detail), /cannot be read/);

      // The session delete would have to clear persisted approvals it cannot
      // inspect, so the destructive route fails closed and keeps the file.
      const del = await api<Record<string, unknown>>(
        server.base,
        "DELETE",
        "/api/sessions/session.jsonl",
      );
      assert.equal(del.status, 409);
      assert.equal(fs.existsSync(sessionFile), true);

      assert.equal(fs.statSync(settingsPath).isDirectory(), true);
      assert.equal(fs.readFileSync(sentinel, "utf-8"), "untouched");
    } finally {
      await server.close();
    }
  } finally {
    tmp.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Background runs + SSE
// ---------------------------------------------------------------------------

test("background run completes and persists", async () => {
  const srv = await startServer();
  try {
    const started = await post<Record<string, unknown>>(srv.base, "/api/runs", {
      task: "run one",
    });
    assert.equal(started.status, 202);
    assert.ok(["queued", "running"].includes(String(started.body.status)));
    const record = await waitTerminal(srv.base, String(started.body.run_id));
    assert.equal(record.status, "completed");
    assert.ok((record.decision as Record<string, unknown>).decision);

    const detail = await get<Record<string, any>>(srv.base, `/api/sessions/${record.session}`);
    assert.equal((detail.body.events as unknown[]).length, 5);
  } finally {
    await srv.close();
  }
});

test("follow-up continues the session", async () => {
  const srv = await startServer();
  try {
    const first = await post<Record<string, any>>(srv.base, "/api/runs", {
      task: "first task",
      session: "chat",
    });
    await waitTerminal(srv.base, first.body.run_id);
    const second = await post<Record<string, any>>(srv.base, "/api/runs", {
      task: "second task",
      session: first.body.session,
    });
    assert.equal(second.body.session, first.body.session);
    await waitTerminal(srv.base, second.body.run_id);
    const detail = await get<Record<string, any>>(srv.base, `/api/sessions/${first.body.session}`);
    const events = detail.body.events as Array<Record<string, unknown>>;
    assert.deepEqual(
      events.map((e) => e.seq),
      Array.from({ length: 10 }, (_, i) => i + 1),
    );
  } finally {
    await srv.close();
  }
});

test("run events SSE replays envelopes and ends with run_end", async () => {
  const srv = await startServer();
  try {
    const started = await post<Record<string, any>>(srv.base, "/api/runs", {
      task: "streamed task",
    });
    const record = await waitTerminal(srv.base, started.body.run_id);
    const data = await runUntilEnd(srv.base, started.body.run_id);
    const envelopes = data.filter((e) => e.type === "envelope");
    assert.deepEqual(
      envelopes.map((e) => (e.envelope as Record<string, unknown>).kind),
      CONSULT_KINDS,
    );
    assert.equal(data.at(-1)?.type, "run_end");
    assert.equal(data.at(-1)?.status, "completed");
    // run identity is threaded through every event
    assert.ok(data.every((e) => e.run_id === started.body.run_id));
    assert.equal(record.session, started.body.session);
  } finally {
    await srv.close();
  }
});

test("run events SSE reconnect with after=N replays only the tail", async () => {
  const srv = await startServer();
  try {
    const started = await post<Record<string, any>>(srv.base, "/api/runs", {
      task: "reconnect task",
    });
    await waitTerminal(srv.base, started.body.run_id);
    const full = await runUntilEnd(srv.base, started.body.run_id);
    const tail = await runUntilEnd(srv.base, started.body.run_id, full.length - 2);
    assert.deepEqual(tail, full.slice(-2));
    assert.equal(tail.at(-1)?.type, "run_end");
    assert.equal(tail[0]?.type, "usage", "the live usage frame precedes run_end");
  } finally {
    await srv.close();
  }
});

test("run events SSE replay waits for socket drain under backpressure", async () => {
  const srv = await startServer();
  const originalWrite = http.ServerResponse.prototype.write;
  try {
    const started = await post<Record<string, any>>(srv.base, "/api/runs", {
      task: "backpressure task",
    });
    const runId = String(started.body.run_id);
    await waitTerminal(srv.base, runId);
    const record = srv.handle.state.runs.get(runId)!;
    const totalFrames = record.events.length;
    assert.ok(totalFrames >= 4, "the run buffered enough typed events to replay");

    // Deterministic backpressure: the first two replayed event frames are
    // handed to the socket but reported as not flushed. A real kernel buffer
    // fills on a slow consumer; here the false return value stands in for it,
    // so the server must pause the replay until the socket emits "drain".
    let withheld = 2;
    const stalled: { res: http.ServerResponse | null } = { res: null };
    (http.ServerResponse.prototype as { write: unknown }).write = function (
      this: http.ServerResponse,
      chunk: unknown,
      ...rest: unknown[]
    ): boolean {
      const flushed = (originalWrite as (...args: unknown[]) => boolean).apply(this, [chunk, ...rest]);
      if (withheld > 0 && typeof chunk === "string" && chunk.startsWith("id: ")) {
        withheld -= 1;
        stalled.res = this;
        return false;
      }
      return flushed;
    };

    const seen: number[] = [];
    let lastFrame = "";
    const streamDone = new Promise<void>((resolve, reject) => {
      const req = http.get(`${srv.base}/api/runs/${runId}/events?after=0`, (res) => {
        let buffer = "";
        res.on("data", (chunk: Buffer) => {
          buffer += chunk.toString("utf-8");
          let index = buffer.indexOf("\n\n");
          while (index !== -1) {
            const frame = buffer.slice(0, index);
            buffer = buffer.slice(index + 2);
            const idLine = frame.split("\n").find((line) => line.startsWith("id: "));
            if (idLine !== undefined) {
              seen.push(Number(idLine.slice(3).trim()));
              lastFrame = frame;
            }
            index = buffer.indexOf("\n\n");
          }
        });
        res.on("end", () => resolve());
      });
      req.on("error", reject);
    });

    // The first false write stalls the replay after frame 1: no further
    // event frames may be pushed until the socket drains.
    const deadline1 = Date.now() + 5000;
    while (stalled.res === null && Date.now() < deadline1) await sleep(10);
    assert.ok(stalled.res !== null, "the replay reached the first false write");
    await sleep(300);
    assert.deepEqual(seen, [1], "replay pauses until drain, no unbounded push");

    // Draining resumes the replay; the second false write stalls it again.
    stalled.res!.emit("drain");
    const deadline2 = Date.now() + 5000;
    while (withheld > 0 && Date.now() < deadline2) await sleep(10);
    assert.equal(withheld, 0, "the replay reached the second false write");
    await sleep(300);
    assert.deepEqual(seen, [1, 2], "second stall honors backpressure too");

    // After the final drain the whole tail replays in order and ends.
    stalled.res!.emit("drain");
    await streamDone;
    assert.deepEqual(
      seen,
      Array.from({ length: totalFrames }, (_, i) => i + 1),
      "every buffered frame replayed, in id order, with none lost",
    );
    assert.ok(lastFrame.includes('"type":"run_end"'), "run_end is still the last frame");
  } finally {
    http.ServerResponse.prototype.write = originalWrite;
    await srv.close();
  }
});

test("prompt_audit event rides the run SSE stream, one frame per provider call", async () => {
  const srv = await startServer();
  try {
    const started = await post<Record<string, any>>(srv.base, "/api/runs", { task: "audit me" });
    const record = await waitTerminal(srv.base, started.body.run_id);
    const data = await runUntilEnd(srv.base, started.body.run_id);

    const audits = data.filter((e) => e.type === "prompt_audit");
    assert.equal(audits.length, EXPECTED_USAGE.model_calls, "one frame per provider call");
    assert.deepEqual(
      audits.map((audit) => `${audit.role}/${audit.kind}`),
      ["senior/consult", "junior/proposal", "senior/review", "senior/decision"],
    );
    for (const [index, audit] of audits.entries()) {
      assert.equal(audit.run_id, started.body.run_id);
      assert.equal(typeof audit.at, "number");
      assert.ok(Array.isArray(audit.sections) && audit.sections.includes("base"));
      // A serve/web run with a bound workspace enables read-only workspace
      // tools, the read-only spill helper and ask_user on every belt; the
      // Senior's consult/review calls also get the helper subagent surface.
      // The Junior proposal gets the shared read-only tools; the final
      // decision stays plain. The audit reports the exact belt offered.
      const expectedTools =
        index === 0 || index === 2
          ? [
              "workspace_read_file",
              "workspace_list_dir",
              "workspace_search_text",
              "spill_read",
              ASK_USER_TOOL_NAME,
              SUBAGENT_TOOL_NAME,
              LIST_AGENTS_TOOL_NAME,
              SEND_MESSAGE_TOOL_NAME,
              INTERRUPT_AGENT_TOOL_NAME,
              SUBAGENT_REPORT_TOOL_NAME,
            ]
          : index === 1
            ? [
                "workspace_read_file",
                "workspace_list_dir",
                "workspace_search_text",
                "spill_read",
                ASK_USER_TOOL_NAME,
              ]
            : [];
      assert.deepEqual(audit.tools, expectedTools, `index=${index} kind=${audit.kind}`);
      assert.ok(Number(audit.systemChars) > 0 && Number(audit.userChars) > 0);
      // names and lengths only — the prompt bodies never cross the wire
      assert.deepEqual(Object.keys(audit).sort(), [
        "at",
        "kind",
        "role",
        "run_id",
        "sections",
        "systemChars",
        "tools",
        "type",
        "userChars",
      ]);
    }

    // each audit precedes the envelope produced by the call it describes
    const followingEnvelopeKinds = audits.map((audit) => {
      const at = data.indexOf(audit);
      const next = data.findIndex((event, index) => index > at && event.type === "envelope");
      assert.ok(next > at, `${String(audit.role)}/${String(audit.kind)}: no envelope after the audit`);
      return (data[next].envelope as Record<string, unknown>).kind;
    });
    assert.deepEqual(followingEnvelopeKinds, ["consult", "proposal", "review", "decision"]);
    assert.equal(data.at(-1)?.type, "run_end");

    // the sidecar and the session events endpoint carry the same frames
    const sidecar = path.join(srv.dir, "runtime", `${record.session}.events.jsonl`);
    const persisted = fs
      .readFileSync(sidecar, "utf-8")
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((event) => event.type === "prompt_audit");
    assert.equal(persisted.length, audits.length);
    const sessionEvents = await get<Record<string, any>>(
      srv.base,
      `/api/sessions/${record.session}/events`,
    );
    assert.equal(
      (sessionEvents.body.events as Array<Record<string, unknown>>).filter(
        (event) => event.type === "prompt_audit",
      ).length,
      audits.length,
    );
    // protocol envelopes stay untouched: the audit is a runtime event only
    const detail = await get<Record<string, any>>(srv.base, `/api/sessions/${record.session}`);
    assert.ok(
      (detail.body.events as Array<Record<string, unknown>>).every(
        (event) => !("type" in event),
      ),
    );
  } finally {
    await srv.close();
  }
});

test("stop a running run cancels it", async () => {
  const srv = await startServer({ providerOverrides: { senior: slowProvider(300) } });
  try {
    const started = await post<Record<string, any>>(srv.base, "/api/runs", { task: "stop me" });
    // wait until the run is actually running
    const deadline = Date.now() + 10000;
    let record: Record<string, unknown> = {};
    for (;;) {
      record = (await get<Record<string, unknown>>(srv.base, `/api/runs/${started.body.run_id}`))
        .body;
      if (record.status === "running") break;
      if (Date.now() > deadline) throw new Error("run never reached running");
      await sleep(20);
    }
    const stopped = await post<Record<string, unknown>>(
      srv.base,
      `/api/runs/${started.body.run_id}/stop`,
    );
    assert.equal(stopped.status, 200);
    const final = await waitTerminal(srv.base, started.body.run_id);
    assert.equal(final.status, "cancelled");
    const events = await runUntilEnd(srv.base, started.body.run_id);
    assert.equal(events.at(-1)?.type, "run_end");
    assert.equal(events.at(-1)?.status, "cancelled");
  } finally {
    await srv.close();
  }
});

test("stop: 404 for unknown run", async () => {
  const srv = await startServer();
  try {
    assert.equal((await post(srv.base, "/api/runs/nope/stop", {})).status, 404);
  } finally {
    await srv.close();
  }
});

test("background run: 400 on blank task / bad mode / bad provider", async () => {
  const srv = await startServer();
  try {
    assert.equal((await post(srv.base, "/api/runs", { task: " " })).status, 400);
    assert.equal((await post(srv.base, "/api/runs", { task: "x", mode: "bad" })).status, 400);
    assert.equal((await post(srv.base, "/api/runs", { task: "x", provider: "nope" })).status, 400);
    assert.equal((await post(srv.base, "/api/runs", { task: "x", workspace_id: "nope" })).status, 400);
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// Usage reaches the record, run_end and the runtime sidecar
// ---------------------------------------------------------------------------

test("usage reaches run record, run_end, sidecar and session events endpoint", async () => {
  const srv = await startServer();
  try {
    const started = await post<Record<string, any>>(srv.base, "/api/runs", { task: "meter me" });
    const record = await waitTerminal(srv.base, started.body.run_id);
    assert.equal(record.status, "completed");
    assert.deepEqual(record.usage, EXPECTED_USAGE);

    const data = await runUntilEnd(srv.base, started.body.run_id);
    assert.deepEqual(data.at(-1)?.usage, EXPECTED_USAGE);

    const sidecar = path.join(srv.dir, "runtime", `${record.session}.events.jsonl`);
    assert.ok(fs.existsSync(sidecar));
    const sidecarEvents = fs
      .readFileSync(sidecar, "utf-8")
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const ends = sidecarEvents.filter((e) => e.type === "run_end");
    assert.deepEqual(ends.at(-1)?.usage, EXPECTED_USAGE);

    const body = await get<Record<string, any>>(
      srv.base,
      `/api/sessions/${record.session}/events`,
    );
    const sessionEnds = (body.body.events as Array<Record<string, unknown>>).filter(
      (e) => e.type === "run_end",
    );
    assert.deepEqual(sessionEnds.at(-1)?.usage, EXPECTED_USAGE);
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// Run cost (wave 24): additive USD estimate on the run public view, honestly
// null when the merged usage cannot be attributed to one priced model
// ---------------------------------------------------------------------------

test("run cost: same priced model on both roles yields an additive USD estimate", async () => {
  const srv = await startServer({
    configFactory: mockConfig({ seniorModel: "gpt-4o", juniorModel: "gpt-4o" }),
  });
  try {
    const started = await post<Record<string, any>>(srv.base, "/api/runs", { task: "price me" });
    const record = await waitTerminal(srv.base, started.body.run_id);
    assert.equal(record.status, "completed");
    assert.ok(record.cost, "same-model priced run should carry a cost estimate");
    const cost = record.cost as RunCost;
    assert.equal(cost.currency, "USD");
    assert.equal(cost.model, "gpt-4o");
    // mock usage: 4 calls × (10 in / 5 out) = 40/20 at gpt-4o's $2.5/$10 per 1M
    assert.ok(
      Math.abs(cost.total - 0.0003) < 1e-9,
      `unexpected cost total: ${String(cost.total)}`,
    );
    // the public view is shared by the list route (same shape, same value)
    const listed = await get<Array<Record<string, any>>>(
      srv.base,
      `/api/runs?session=${encodeURIComponent(String(record.session))}`,
    );
    assert.deepEqual(listed.body.find((r) => r.run_id === record.run_id)?.cost, record.cost);
  } finally {
    await srv.close();
  }
});

test("run cost: different role models stay honestly null", async () => {
  const srv = await startServer({
    configFactory: mockConfig({ seniorModel: "gpt-4o", juniorModel: "gpt-4o-mini" }),
  });
  try {
    const started = await post<Record<string, any>>(srv.base, "/api/runs", { task: "mixed" });
    const record = await waitTerminal(srv.base, started.body.run_id);
    assert.equal(record.status, "completed");
    // the field is always present (additive public view), but never invented
    assert.ok("cost" in record);
    assert.equal(record.cost, null);
  } finally {
    await srv.close();
  }
});

test("run cost: an unknown price row stays null (never $0)", async () => {
  const srv = await startServer({
    configFactory: mockConfig({
      seniorModel: "unpriced-model-xyz",
      juniorModel: "unpriced-model-xyz",
    }),
  });
  try {
    const started = await post<Record<string, any>>(srv.base, "/api/runs", { task: "unknown" });
    const record = await waitTerminal(srv.base, started.body.run_id);
    assert.equal(record.status, "completed");
    assert.equal(record.cost, null);
  } finally {
    await srv.close();
  }
});

test("run cost: cache counters are priced with the run's provider family", async () => {
  // Anthropic semantics: input_tokens is uncached-only, cache reads/writes are
  // disjoint counters, and the total prompt is input + reads + writes.
  const srv = await startServer({
    configFactory: mockConfig({
      provider: "mock",
      kind: "anthropic",
      seniorModel: "claude-sonnet-4",
      juniorModel: "claude-sonnet-4",
    }),
    providerOverrides: {
      senior: meteredMockProvider(1000, 100, 800, 100),
      junior: meteredMockProvider(1000, 100, 800, 100),
    },
  });
  try {
    const started = await post<Record<string, any>>(srv.base, "/api/runs", { task: "cache me" });
    const record = await waitTerminal(srv.base, started.body.run_id);
    assert.equal(record.status, "completed");
    assert.deepEqual(record.usage, {
      model_calls: 4,
      input_tokens: 4000,
      output_tokens: 400,
      cached_tokens: 3200,
      cache_write_tokens: 400,
    });
    assert.ok(record.cost);
    const cost = record.cost as RunCost;
    assert.equal(cost.model, "claude-sonnet-4");
    // total prompt 7600 = 4000 uncached × $3 + 3200 reads × $0.30 + 400
    // writes × $3.75, plus 400 completion tokens × $15 (all per 1M).
    const expected = (4000 * 3 + 3200 * 0.3 + 400 * 3.75 + 400 * 15) / 1_000_000;
    assert.ok(
      Math.abs(cost.total - expected) < 1e-12,
      `expected ${String(expected)}, got ${String(cost.total)}`,
    );
  } finally {
    await srv.close();
  }
});

test("run cost: sidecar-rebuilt record recomputes from current models + usage", async () => {
  const tmp = tmpdir("tb-cost-recover-");
  const options: ServerOptions = {
    configFactory: mockConfig({ seniorModel: "gpt-4o", juniorModel: "gpt-4o" }),
    sessionsDir: tmp.root,
    webDist: null,
  };
  try {
    const first = createServer(options);
    const serverA = await first.listen("127.0.0.1", 0);
    const baseA = `http://127.0.0.1:${(serverA.address() as AddressInfo).port}`;
    await attachTestWorkspace(baseA);
    const started = await post<Record<string, any>>(baseA, "/api/runs", { task: "recover cost" });
    const live = await waitTerminal(baseA, started.body.run_id);
    assert.equal(live.status, "completed");
    assert.ok(live.cost);
    const liveCost = live.cost as RunCost;
    await first.close();

    // same config after the restart → the recomputation matches the live record
    const second = createServer(options);
    const serverB = await second.listen("127.0.0.1", 0);
    const baseB = `http://127.0.0.1:${(serverB.address() as AddressInfo).port}`;
    try {
      const recovered = await get<Record<string, any>>(baseB, `/api/runs/${started.body.run_id}`);
      assert.equal(recovered.status, 200);
      assert.equal(recovered.body.rebuilt, true);
      assert.deepEqual(recovered.body.usage, live.usage);
      assert.deepEqual(recovered.body.cost, live.cost);
    } finally {
      await second.close();
    }

    // A model change between the run and the read can change the estimate (the
    // persisted usage counters are never rewritten) — documented behavior.
    const third = createServer({
      ...options,
      configFactory: mockConfig({ seniorModel: "gpt-4o-mini", juniorModel: "gpt-4o-mini" }),
    });
    const serverC = await third.listen("127.0.0.1", 0);
    const baseC = `http://127.0.0.1:${(serverC.address() as AddressInfo).port}`;
    try {
      const repriced = await get<Record<string, any>>(baseC, `/api/runs/${started.body.run_id}`);
      assert.deepEqual(repriced.body.usage, live.usage);
      assert.equal(repriced.body.cost.model, "gpt-4o-mini");
      assert.notEqual(repriced.body.cost.total, liveCost.total);
    } finally {
      await third.close();
    }
  } finally {
    tmp.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Web-run status contract: waiting on the stream, mode on the record, and a
// terminal error that survives a backend restart
// ---------------------------------------------------------------------------

test("approval park emits run_status waiting and returns to running", async () => {
  const srv = await startServer({
    providerOverrides: {
      junior: new MockProvider([
        { tool: "workspace_write_file", args: { path: "status.txt", content: "ok" } },
        {
          text: JSON.stringify({
            result: "the status file is written",
            artifacts: ["status.txt"],
            confidence: 0.8,
          }),
        },
      ]),
    },
  });
  const wsDir = tmpdir("tb-status-wait-");
  try {
    const ws = await post<Record<string, any>>(srv.base, "/api/workspaces", {
      path: wsDir.root,
      name: "status-wait",
    });
    const runId = await startApprovalRun(srv, ws.body.id, "status-wait");
    // read until the park is visible on run_status (not just the approval)
    const events = await sseEvents(
      srv.base,
      `/api/runs/${runId}/events?after=0`,
      (all) => all.some((e) => e.type === "run_status" && e.status === "waiting"),
      15000,
    );
    const requested = events.findIndex((e) => e.type === "approval_requested");
    const parked = events.findIndex((e) => e.type === "run_status" && e.status === "waiting");
    assert.ok(requested >= 0, "expected an approval_requested event");
    assert.ok(requested < parked, "expected the park transition after the request");
    assert.equal(
      (await get<Record<string, any>>(srv.base, `/api/runs/${runId}`)).body.status,
      "waiting",
    );

    const approval = events[requested] as Record<string, any>;
    const answer = await post<Record<string, unknown>>(
      srv.base,
      `/api/runs/${runId}/approvals/${approval.approval_id}`,
      { allow: true },
    );
    assert.equal(answer.status, 200);

    const rest = await runUntilEnd(srv.base, runId, events.length);
    const all = [...events, ...rest];
    assert.equal(all.at(-1)?.type, "run_end");
    assert.equal(all.at(-1)?.status, "completed");
    assert.deepEqual(
      all.filter((e) => e.type === "run_status").map((e) => e.status),
      ["queued", "running", "waiting", "running"],
    );
    // the return to running follows the resolution, before the run ends
    const resolved = all.findIndex((e) => e.type === "approval_resolved");
    const resumed = all.findIndex(
      (e, i) => i > parked && e.type === "run_status" && e.status === "running",
    );
    assert.ok(resolved >= 0 && resolved < resumed);
  } finally {
    await srv.close();
    wsDir.cleanup();
  }
});

test("run record carries the requested mode", async () => {
  const srv = await startServer();
  try {
    const started = await post<Record<string, any>>(srv.base, "/api/runs", {
      task: "mode round trip",
      mode: "work",
    });
    assert.equal(started.status, 202);
    const runId = String(started.body.run_id);
    assert.equal(
      (await get<Record<string, any>>(srv.base, `/api/runs/${runId}`)).body.mode,
      "work",
    );
    const record = await waitTerminal(srv.base, runId);
    assert.equal(record.mode, "work");
    // live in-memory records carry no rebuild marker
    assert.equal("rebuilt" in record, false);
    const listed = await get<Array<Record<string, any>>>(
      srv.base,
      `/api/runs?session=${encodeURIComponent(String(record.session))}`,
    );
    assert.equal(listed.body.find((r) => r.run_id === runId)?.mode, "work");

    // an omitted mode records the config default the job actually runs with
    const fallback = await post<Record<string, any>>(srv.base, "/api/runs", {
      task: "default mode",
    });
    assert.equal((await waitTerminal(srv.base, fallback.body.run_id)).mode, "consult");
  } finally {
    await srv.close();
  }
});

test("failed run error survives a backend restart (sidecar recovery)", async () => {
  const tmp = tmpdir("tb-restart-");
  const options: ServerOptions = {
    configFactory: mockConfig({ provider: "openai", retries: 0 }),
    sessionsDir: tmp.root,
    webDist: null,
  };
  try {
    const first = createServer(options);
    const serverA = await first.listen("127.0.0.1", 0);
    const baseA = `http://127.0.0.1:${(serverA.address() as AddressInfo).port}`;
    await attachTestWorkspace(baseA);
    const started = await post<Record<string, any>>(baseA, "/api/runs", {
      task: "will fail",
      mode: "auto",
    });
    assert.equal(started.status, 202);
    const failed = await waitTerminal(baseA, started.body.run_id);
    assert.equal(failed.status, "failed");
    assert.ok(String(failed.error).includes("no base_url configured"));
    assert.equal(failed.mode, "auto");
    await first.close();

    // simulate a restart: a fresh server/manager over the same sessions dir,
    // so the in-memory record map is empty and the sidecar is all that is left
    const second = createServer(options);
    const serverB = await second.listen("127.0.0.1", 0);
    const baseB = `http://127.0.0.1:${(serverB.address() as AddressInfo).port}`;
    try {
      assert.equal(second.state.runs.get(String(started.body.run_id)), null);
      const recovered = await get<Record<string, any>>(
        baseB,
        `/api/runs/${started.body.run_id}`,
      );
      assert.equal(recovered.status, 200);
      assert.equal(recovered.body.status, "failed");
      assert.equal(recovered.body.error, failed.error);
      assert.equal(recovered.body.session, failed.session);
      assert.deepEqual(recovered.body.usage, failed.usage);
      // task and mode are not part of the event stream; the rebuild marker
      // tells the UI why they are blank (live records omit it)
      assert.equal(recovered.body.task, "");
      assert.equal(recovered.body.mode, "");
      assert.equal(recovered.body.rebuilt, true);
      assert.equal("rebuilt" in failed, false);
      // unknown ids still 404
      assert.equal((await get(baseB, "/api/runs/nope")).status, 404);
    } finally {
      await second.close();
    }
  } finally {
    tmp.cleanup();
  }
});

test("failed run keeps partial usage on record, run_end, sidecar and rebuilt record", async () => {
  const tmp = tmpdir("tb-restart-usage-");
  const expected = {
    model_calls: 2,
    input_tokens: 1010,
    output_tokens: 105,
    cached_tokens: 800,
    cache_write_tokens: 100,
  };
  const options: ServerOptions = {
    configFactory: mockConfig({ provider: "mock", retries: 0 }),
    sessionsDir: tmp.root,
    webDist: null,
    // one successful senior call (1000/100, cache 800/100), then the review
    // call throws; the junior's deterministic mock call adds 10/5.
    providerOverrides: { senior: failAfterOneMeteredCallProvider(1000, 100, 800, 100) },
  };
  try {
    const first = createServer(options);
    const serverA = await first.listen("127.0.0.1", 0);
    const baseA = `http://127.0.0.1:${(serverA.address() as AddressInfo).port}`;
    await attachTestWorkspace(baseA);
    const started = await post<Record<string, any>>(baseA, "/api/runs", {
      task: "partial spend",
      mode: "consult",
    });
    assert.equal(started.status, 202);
    const failed = await waitTerminal(baseA, started.body.run_id);
    assert.equal(failed.status, "failed");
    assert.ok(String(failed.error).includes("provider failed after one successful call"));
    // the live record no longer reports zeros for a run that really spent
    assert.deepEqual(failed.usage, expected);

    const data = await runUntilEnd(baseA, started.body.run_id);
    const end = data.at(-1) as Record<string, any>;
    assert.equal(end.type, "run_end");
    assert.equal(end.status, "failed");
    assert.deepEqual(end.usage, expected);

    const sidecar = path.join(tmp.root, "runtime", `${failed.session}.events.jsonl`);
    const persisted = fs
      .readFileSync(sidecar, "utf-8")
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line) as Record<string, any>);
    assert.deepEqual(
      persisted.filter((event) => event.type === "run_end").at(-1)?.usage,
      expected,
    );
    await first.close();

    // simulate a restart: the minimal record is rebuilt from the terminal
    // run_end, so the partial usage survives with the error.
    const second = createServer(options);
    const serverB = await second.listen("127.0.0.1", 0);
    const baseB = `http://127.0.0.1:${(serverB.address() as AddressInfo).port}`;
    try {
      const recovered = await get<Record<string, any>>(
        baseB,
        `/api/runs/${started.body.run_id}`,
      );
      assert.equal(recovered.status, 200);
      assert.equal(recovered.body.status, "failed");
      assert.equal(recovered.body.error, failed.error);
      assert.equal(recovered.body.rebuilt, true);
      assert.deepEqual(recovered.body.usage, expected);
    } finally {
      await second.close();
    }
  } finally {
    tmp.cleanup();
  }
});

// ---------------------------------------------------------------------------
// OpenAI config guard
// ---------------------------------------------------------------------------

test("openai guard: sync run 400, background run fails fast, mock override ok", async () => {
  const tmp = tmpdir("tb-openai-");
  try {
    const handle = createServer({
      configFactory: mockConfig({ provider: "openai", retries: 0 }),
      sessionsDir: tmp.root,
      webDist: null,
    });
    const server = await handle.listen("127.0.0.1", 0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await attachTestWorkspace(base);
    try {
      const res = await post<Record<string, unknown>>(base, "/api/run", { task: "hello" });
      assert.equal(res.status, 400);
      assert.ok(String(res.body.detail).includes("base_url"));

      const bg = await post<Record<string, any>>(base, "/api/runs", { task: "hello" });
      assert.equal(bg.status, 202); // accepted; the run itself fails
      const record = await waitTerminal(base, bg.body.run_id);
      assert.equal(record.status, "failed");
      assert.ok(String(record.error).includes("no base_url configured for the senior role"));
      assert.ok(String(record.error).includes("Settings"));

      const mock = await post<Record<string, any>>(base, "/api/runs", {
        task: "hello",
        provider: "mock",
      });
      assert.equal(mock.status, 202);
      const mockRecord = await waitTerminal(base, mock.body.run_id);
      assert.equal(mockRecord.status, "completed");

      // saved settings satisfy validation; the unreachable endpoint then
      // fails as an ordinary run error
      await api(base, "PUT", "/api/settings", {
        senior: { provider: "openai", model: "m-senior", base_url: "http://127.0.0.1:9/v1" },
        junior: { model: "m-junior" },
      });
      const saved = await post<Record<string, any>>(base, "/api/runs", { task: "hello" });
      const savedRecord = await waitTerminal(base, saved.body.run_id, 30000);
      assert.equal(savedRecord.status, "failed");
      assert.ok(!String(savedRecord.error).includes("no base_url configured"));
    } finally {
      await handle.close();
    }
  } finally {
    tmp.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Per-role endpoints (Stage 18): distinct endpoints per role end-to-end
// ---------------------------------------------------------------------------

interface RecordedOpenAiRequest {
  model: string;
  authorization: string | null;
}

/** Recording OpenAI-compatible endpoint with a canned per-call script. */
async function startRoleEndpoint(script: string[]): Promise<{
  baseUrl: string;
  requests: RecordedOpenAiRequest[];
  close(): Promise<void>;
}> {
  const requests: RecordedOpenAiRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c as Buffer));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf-8")) as Record<string, any>;
      requests.push({
        model: String(body.model ?? ""),
        authorization: (req.headers.authorization as string | undefined) ?? null,
      });
      const content = script.length > 1 ? (script.shift() as string) : script[0];
      res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
      res.end(
        JSON.stringify({
          choices: [{ message: { content } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    requests,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

test("per-role endpoints: senior and junior run on different openai-compatible endpoints", async () => {
  const tmp = tmpdir("tb-roleep-");
  const seniorEp = await startRoleEndpoint([
    JSON.stringify({ task: "t", ask: "a", expect: "proposal" }),
    JSON.stringify({ verdict: "accept", notes: "ok" }),
    JSON.stringify({ decision: "done", confidence: 0.8 }),
  ]);
  const juniorEp = await startRoleEndpoint([
    JSON.stringify({ title: "P", answer: "A", confidence: 0.7 }),
  ]);
  try {
    const handle = createServer({
      configFactory: mockConfig({ provider: "openai", retries: 0 }),
      sessionsDir: tmp.root,
      webDist: null,
    });
    const server = await handle.listen("127.0.0.1", 0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await attachTestWorkspace(base);
    try {
      // senior via a named preset (provider_ref), junior via manual fields —
      // the two roles must talk to two different endpoints with two keys
      const preset = await post<Record<string, any>>(base, "/api/providers", {
        name: "Acme",
        base_url: seniorEp.baseUrl,
        api_key: "preset-key",
      });
      assert.equal(preset.status, 201);
      const settings = await api<Record<string, any>>(base, "PUT", "/api/settings", {
        senior: { provider: "openai", model: "spark-x", provider_ref: "Acme" },
        junior: { provider: "openai", model: "lfm3", base_url: juniorEp.baseUrl, api_key: "junior-key" },
      });
      assert.equal(settings.status, 200);

      const run = await post<Record<string, any>>(base, "/api/runs", { task: "cooperate" });
      assert.equal(run.status, 202);
      const record = await waitTerminal(base, run.body.run_id);
      assert.equal(record.status, "completed", JSON.stringify(record));

      // senior: consult, review, decision on the preset endpoint with the preset key
      assert.deepEqual(
        seniorEp.requests.map((r) => [r.model, r.authorization]),
        [["spark-x", "Bearer preset-key"], ["spark-x", "Bearer preset-key"], ["spark-x", "Bearer preset-key"]],
      );
      // junior: one proposal on its own endpoint with its own key
      assert.deepEqual(
        juniorEp.requests.map((r) => [r.model, r.authorization]),
        [["lfm3", "Bearer junior-key"]],
      );
    } finally {
      await handle.close();
    }
  } finally {
    await seniorEp.close();
    await juniorEp.close();
    tmp.cleanup();
  }
});

test("per-role endpoints: 400 names the misconfigured role (mixed providers)", async () => {
  const tmp = tmpdir("tb-rolemix-");
  try {
    const handle = createServer({
      configFactory: mockConfig({ provider: "openai", retries: 0 }),
      sessionsDir: tmp.root,
      webDist: null,
    });
    const server = await handle.listen("127.0.0.1", 0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await attachTestWorkspace(base);
    try {
      // senior is mock (needs nothing); junior is openai with a model but
      // no endpoint anywhere — the error must name the junior role only
      const settings = await api<Record<string, any>>(base, "PUT", "/api/settings", {
        senior: { provider: "mock", model: "m-senior" },
        junior: { provider: "openai", model: "m-junior" },
      });
      assert.equal(settings.status, 200);

      const res = await post<Record<string, unknown>>(base, "/api/run", { task: "hello" });
      assert.equal(res.status, 400);
      const detail = String(res.body.detail);
      assert.match(detail, /no base_url configured for the junior role/);
      assert.doesNotMatch(detail, /senior role/);

      const bg = await post<Record<string, any>>(base, "/api/runs", { task: "hello" });
      const record = await waitTerminal(base, bg.body.run_id);
      assert.equal(record.status, "failed");
      assert.match(String(record.error), /no base_url configured for the junior role/);
    } finally {
      await handle.close();
    }
  } finally {
    tmp.cleanup();
  }
});



test("newSessionName: unique, filesystem-safe, short", () => {
  const names = new Set(Array.from({ length: 50 }, () => newSessionName()));
  assert.equal(names.size, 50);
  const name = newSessionName();
  assert.match(name, /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}-[0-9a-f]{6}\.jsonl$/);
  assert.ok(name.length <= 40);
  const now = new Date();
  const pad = (n: number): string => String(n).padStart(2, "0");
  const prefix =
    `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T` +
    `${pad(now.getHours())}-${pad(now.getMinutes())}`;
  assert.ok(name.startsWith(prefix));
});

// ---------------------------------------------------------------------------
// Delete session (all traces)
// ---------------------------------------------------------------------------

test("subagent routes: parent tree and one child transcript", async () => {
  const srv = await startServer();
  try {
    const store = new SubagentStore(path.join(srv.dir, "subagents"));
    const id = newSubagentId();
    store.begin({
      id,
      parent_session: "parent.jsonl",
      label: "Read auth",
      role: "junior",
      model: "lfm3-1.7b",
      task: "Inspect src/auth.ts.",
      started_at: 1_000,
    });
    store.append(id, {
      type: "message",
      role: "user",
      text: "Inspect src/auth.ts.",
      at: 1_000,
    });
    store.append(id, {
      type: "message",
      role: "assistant",
      text: "It exports login().",
      at: 1_020,
    });
    store.finish(id, {
      status: "completed",
      ended_at: 1_030,
      result: "It exports login().",
      usage: {
        model_calls: 1,
        input_tokens: 20,
        output_tokens: 8,
        cached_tokens: 4,
        cache_write_tokens: 0,
      },
    });

    const list = await get<Record<string, any>>(
      srv.base,
      "/api/sessions/parent.jsonl/subagents",
    );
    assert.equal(list.status, 200);
    assert.equal(list.body.subagents.length, 1);
    assert.equal(list.body.subagents[0].id, id);
    assert.equal(list.body.subagents[0].status, "completed");
    assert.equal(list.body.subagents[0].result, "It exports login().");
    assert.equal("transcript" in list.body.subagents[0], false);

    const detail = await get<Record<string, any>>(srv.base, `/api/subagents/${id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.subagent.label, "Read auth");
    assert.equal(detail.body.subagent.transcript.length, 2);
    assert.equal(detail.body.subagent.usage.cached_tokens, 4);

    assert.equal((await get(srv.base, "/api/subagents/sub-00000000")).status, 404);
    assert.equal((await get(srv.base, "/api/subagents/not-an-id")).status, 404);
    assert.equal(
      (await get<Record<string, any>>(srv.base, "/api/sessions/other.jsonl/subagents")).body
        .subagents.length,
      0,
    );
  } finally {
    await srv.close();
  }
});

test("delete session removes jsonl, metadata and runtime sidecar", async () => {
  const srv = await startServer();
  try {
    const started = await post<Record<string, any>>(srv.base, "/api/runs", { task: "delete me" });
    await waitTerminal(srv.base, started.body.run_id);
    const name = started.body.session as string;
    const stem = name.replace(/\.jsonl$/, "");
    const subStore = new SubagentStore(path.join(srv.dir, "subagents"));
    const childId = newSubagentId();
    subStore.begin({
      id: childId,
      parent_session: name,
      label: "Child",
      role: "junior",
      model: "m",
      task: "Check deletion.",
      started_at: 1,
    });
    const traces = () => ({
      jsonl: fs.existsSync(path.join(srv.dir, name)),
      meta: fs.existsSync(path.join(srv.dir, `${stem}.meta.json`)),
      runtime: fs.existsSync(path.join(srv.dir, "runtime", `${name}.events.jsonl`)),
      subagent: subStore.get(childId) !== null,
    });
    assert.ok(Object.values(traces()).every(Boolean));

    const res = await api<Record<string, unknown>>(srv.base, "DELETE", `/api/sessions/${name}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.deleted, name);
    assert.equal(typeof (res.body.trash as any)?.id, "string");
    assert.equal(typeof (res.body.trash as any)?.deleted_at, "string");
    assert.ok(!Object.values(traces()).some(Boolean));
    assert.equal(subStore.get(childId), null);
    assert.equal((await get(srv.base, `/api/sessions/${name}`)).status, 404);
    assert.deepEqual((await get(srv.base, "/api/sessions")).body, []);
  } finally {
    await srv.close();
  }
});

test("delete: 404 for unknown session", async () => {
  const srv = await startServer();
  try {
    assert.equal((await api(srv.base, "DELETE", "/api/sessions/nope.jsonl")).status, 404);
  } finally {
    await srv.close();
  }
});

test("delete: traversal attempts stay inside the sessions dir", async () => {
  const srv = await startServer();
  try {
    const keep = (await post<Record<string, any>>(srv.base, "/api/sessions", { title: "keep" }))
      .body.name as string;
    // encoded ".." reaches the handler; nested/escaped names are flattened to
    // a bare file name by the store, so they can only address files inside
    // sessions_dir — nothing gets deleted
    for (const raw of ["%2E%2E", "nested%2Fescape.jsonl", "..%5Cescape.jsonl"]) {
      const res = await fetch(`${srv.base}/api/sessions/${raw}`, { method: "DELETE" });
      assert.ok([404, 405].includes(res.status), `${raw} -> ${res.status}`);
    }
    assert.ok(fs.existsSync(path.join(srv.dir, keep)));
    assert.equal((await get<Array<Record<string, unknown>>>(srv.base, "/api/sessions")).body[0].name, keep);
    assert.ok(!fs.existsSync(path.join(srv.dir, "escape.jsonl")));
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// Session-concurrency reservations (sync runs vs maintenance guards / delete)
// ---------------------------------------------------------------------------

/**
 * A provider whose calls park on a gate until released and signal when the
 * first call reaches the gate: tests can hold a run live inside the provider
 * while they probe the maintenance routes. `rearm()` replaces the gate with a
 * fresh parked one (and a fresh `started`), so a later run can be held too.
 */
function parkedMock(): {
  provider: Provider;
  started: Promise<void>;
  release: () => void;
  rearm: () => void;
} {
  const inner = new MockProvider();
  let release!: () => void;
  let current: Promise<void>;
  const newGate = (): void => {
    current = new Promise<void>((resolve) => {
      release = resolve;
    });
  };
  newGate();
  let markStarted!: () => void;
  let started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  let first = true;
  const park = async (): Promise<void> => {
    if (first) {
      first = false;
      markStarted();
    }
    await current;
  };
  return {
    provider: {
      async chat(messages: ChatMessage[], responseKind?: string) {
        await park();
        return inner.chat(messages, responseKind);
      },
      async chatWithTools(messages: ChatMessage[], tools: Tool[], options?: ToolChatOptions) {
        await park();
        return inner.chatWithTools(messages, tools, options) as Promise<ToolChatResponse>;
      },
    },
    get started() {
      return started;
    },
    release: () => release(),
    rearm: () => {
      newGate();
      first = true;
      started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
    },
  };
}

/** A provider that parks every call and IGNORES the abort signal (unstoppable). */
function stubbornMock(): { provider: Provider; release: () => void } {
  const inner = new MockProvider();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    provider: {
      async chat(messages: ChatMessage[], responseKind?: string) {
        await gate;
        return inner.chat(messages, responseKind);
      },
      async chatWithTools(messages: ChatMessage[], tools: Tool[], options?: ToolChatOptions) {
        await gate;
        return inner.chatWithTools(messages, tools, options) as Promise<ToolChatResponse>;
      },
    },
    release: () => release(),
  };
}

function readJsonl(dir: string, name: string): Array<Record<string, any>> {
  return fs
    .readFileSync(path.join(dir, name), "utf-8")
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, any>);
}

function assertDenseSeq(events: Array<Record<string, any>>, what: string): void {
  assert.deepEqual(
    events.map((event) => event.seq),
    Array.from({ length: events.length }, (_, index) => index + 1),
    `${what}: dense seq`,
  );
}

test("session races: a live sync run makes compact/fork/rewind/delete 409s and the JSONL stays byte-identical", async () => {
  const gate = parkedMock();
  const srv = await startServer({
    providerOverrides: { senior: gate.provider, junior: gate.provider },
  });
  try {
    const syncRes = post<Record<string, any>>(srv.base, "/api/run", {
      task: "guarded sync task",
      session: "guards.jsonl",
    });
    await gate.started;
    const file = path.join(srv.dir, "guards.jsonl");
    const beforeBytes = fs.readFileSync(file, "utf-8");

    const compact = await post<{ detail?: string }>(
      srv.base,
      "/api/sessions/guards.jsonl/compact",
    );
    assert.equal(compact.status, 409);
    assert.equal(compact.body.detail, "a run is active for this session; stop it before compacting");

    const fork = await post<{ detail?: string }>(srv.base, "/api/sessions/guards.jsonl/fork", {
      name: "guards-copy.jsonl",
    });
    assert.equal(fork.status, 409);
    assert.equal(
      fork.body.detail,
      "a run is active for this session; stop it before forking it",
    );

    const rewind = await post<{ detail?: string }>(srv.base, "/api/sessions/guards.jsonl/rewind", {
      turns: 1,
    });
    assert.equal(rewind.status, 409);
    assert.equal(
      rewind.body.detail,
      "a run is active for this session; stop it before rewinding it",
    );

    // Delete waits out the unwind window and then refuses, keeping the file.
    const del = await api<{ detail?: string }>(srv.base, "DELETE", "/api/sessions/guards.jsonl");
    assert.equal(del.status, 409);
    assert.equal(
      del.body.detail,
      "a run is still active for this session; stop it before deleting",
    );

    assert.equal(
      fs.readFileSync(file, "utf-8"),
      beforeBytes,
      "no maintenance route touched the session while the sync run was live",
    );

    gate.release();
    const done = await syncRes;
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assertDenseSeq(readJsonl(srv.dir, "guards.jsonl"), "after the sync run");
  } finally {
    await srv.close();
  }
});

test("rewind: token-bound stale/missing/corrupt outcomes fail closed with honest HTTP statuses", async () => {
  const srv = await startServer();
  try {
    const run = await post<Record<string, any>>(srv.base, "/api/run", {
      task: "build a catalog",
      mode: "consult",
      session: "rewind-stale.jsonl",
    });
    assert.equal(run.status, 200, JSON.stringify(run.body));

    const detail = await get<Record<string, any>>(srv.base, "/api/sessions/rewind-stale.jsonl");
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    const revision = String(detail.body.revision ?? "");
    assert.match(revision, /^rev1:[0-9a-f]{64}$/);
    const beforeBytes = fs.readFileSync(path.join(srv.dir, "rewind-stale.jsonl"), "utf-8");

    // Stale preview: the session bytes changed after the preview revision.
    fs.appendFileSync(
      path.join(srv.dir, "rewind-stale.jsonl"),
      '{"v":1,"id":"extra","seq":999,"ts":"2026-01-01T00:00:00Z","from":"user","to":"senior","kind":"message","payload":{"text":"extra"}}\n',
    );
    const stale = await post<{ detail?: string }>(
      srv.base,
      "/api/sessions/rewind-stale.jsonl/rewind",
      { turns: 1, expected_revision: revision },
    );
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.equal(stale.body.detail, SESSION_REWIND_STALE_DETAIL);

    // Restore the exact previewed bytes so the deleted-after-preview case
    // exercises the missing path from a known revision, not a stale one.
    fs.writeFileSync(path.join(srv.dir, "rewind-stale.jsonl"), beforeBytes, "utf-8");
    fs.unlinkSync(path.join(srv.dir, "rewind-stale.jsonl"));
    const missing = await post<{ detail?: string }>(
      srv.base,
      "/api/sessions/rewind-stale.jsonl/rewind",
      { turns: 1, expected_revision: revision },
    );
    assert.equal(missing.status, 409, JSON.stringify(missing.body));
    assert.equal(missing.body.detail, SESSION_REWIND_STALE_DETAIL);

    // Corrupt bytes: a torn/invalid JSONL whose exact bytes match the supplied
    // revision is 422 before any rewrite (no refresh-stale wording).
    const corruptBytes = Buffer.from('{"v":1,\n', "utf-8");
    const corruptName = "rewind-corrupt.jsonl";
    fs.writeFileSync(path.join(srv.dir, corruptName), corruptBytes);
    const corruptRevision = sessionRevisionForBytes(corruptName, corruptBytes);
    const corrupt = await post<{ detail?: string }>(
      srv.base,
      `/api/sessions/${corruptName}/rewind`,
      { turns: 1, expected_revision: corruptRevision },
    );
    assert.equal(corrupt.status, 422, JSON.stringify(corrupt.body));
    assert.equal(corrupt.body.detail, "session file cannot be read; it may be corrupt");
    assert.deepEqual(
      fs.readFileSync(path.join(srv.dir, corruptName)),
      corruptBytes,
      "corrupt rewind refusal must not rewrite the session file",
    );
  } finally {
    await srv.close();
  }
});

test("rewind: malformed expected_revision is a 400 and unreadable mapping is unit-tested", async () => {
  const srv = await startServer();
  try {
    const run = await post<Record<string, any>>(srv.base, "/api/run", {
      task: "build a catalog",
      mode: "consult",
      session: "rewind-bad-rev.jsonl",
    });
    assert.equal(run.status, 200, JSON.stringify(run.body));
    const beforeBytes = fs.readFileSync(path.join(srv.dir, "rewind-bad-rev.jsonl"), "utf-8");

    const bad = await post<{ detail?: string }>(
      srv.base,
      "/api/sessions/rewind-bad-rev.jsonl/rewind",
      { turns: 1, expected_revision: "rev1:not-a-hash" },
    );
    assert.equal(bad.status, 400, JSON.stringify(bad.body));
    assert.match(String(bad.body.detail ?? ""), /expected_revision/);

    assert.equal(
      fs.readFileSync(path.join(srv.dir, "rewind-bad-rev.jsonl"), "utf-8"),
      beforeBytes,
      "a malformed revision must be rejected before any rewrite",
    );
    // Unreadable is mapped by verifiedRewindRefusal (sessionrewind.test.ts):
    // forcing a permission-denied read is not portable on Windows, so the route
    // relies on the pure mapping helper and the token-bound path's no-write
    // guarantee.
    assert.equal(SESSION_REWIND_UNREADABLE_DETAIL, "session file is unreadable; nothing was deleted");
  } finally {
    await srv.close();
  }
});

test("manual compaction: a fail-soft summarizer failure returns a degraded warning and leaves the session unchanged", async () => {
  class FailingCompactionProvider extends MockProvider {
    override async chat(
      messages: ChatMessage[],
      kind = "message",
      signal?: AbortSignal,
      options?: ChatOptions,
    ): Promise<string> {
      if (kind === "compaction") throw new Error("summarizer endpoint down");
      return super.chat(messages, kind, signal, options);
    }
  }
  const srv = await startServer({
    compaction: { keepRecentChars: 1 },
    providerOverrides: {
      senior: new FailingCompactionProvider(),
      junior: new FailingCompactionProvider(),
    },
  });
  try {
    const run = await post<Record<string, any>>(srv.base, "/api/run", {
      task: "build a catalog",
      mode: "consult",
      session: "degraded.jsonl",
    });
    assert.equal(run.status, 200);
    const file = path.join(srv.dir, "degraded.jsonl");
    const beforeBytes = fs.readFileSync(file, "utf-8");

    const compact = await post<Record<string, any>>(
      srv.base,
      "/api/sessions/degraded.jsonl/compact",
    );
    assert.equal(compact.status, 200, JSON.stringify(compact.body));
    assert.equal(compact.body.compacted, false);
    assert.equal(compact.body.degraded, true);
    assert.equal(compact.body.reason, "compaction failed");
    assert.match(String(compact.body.warning ?? ""), /context compaction failed/);
    assert.match(String(compact.body.warning ?? ""), /summarizer endpoint down/);
    assert.match(String(compact.body.warning ?? ""), /the session was not compacted/);
    assert.equal(
      fs.readFileSync(file, "utf-8"),
      beforeBytes,
      "a fail-soft manual compaction must leave the session byte-identical",
    );
  } finally {
    await srv.close();
  }
});

test("manual compaction: unexpected internal rewrite failure stays 5xx", async () => {
  const srv = await startServer({ compaction: { keepRecentChars: 1 } });
  const origRewrite = SessionStore.prototype.rewrite;
  try {
    const run = await post<Record<string, any>>(srv.base, "/api/run", {
      task: "build a catalog",
      mode: "consult",
      session: "rewrite-fail.jsonl",
    });
    assert.equal(run.status, 200);
    const file = path.join(srv.dir, "rewrite-fail.jsonl");
    const beforeBytes = fs.readFileSync(file, "utf-8");

    SessionStore.prototype.rewrite = function () {
      throw new Error("disk exploded");
    } as typeof SessionStore.prototype.rewrite;

    const compact = await post<Record<string, any>>(
      srv.base,
      "/api/sessions/rewrite-fail.jsonl/compact",
    );
    assert.equal(compact.status, 502, JSON.stringify(compact.body));
    assert.match(String(compact.body.detail ?? ""), /disk exploded/);
    assert.equal(compact.body.degraded, undefined);
    assert.equal(
      fs.readFileSync(file, "utf-8"),
      beforeBytes,
      "an unexpected internal compaction failure must leave the session byte-identical",
    );
  } finally {
    SessionStore.prototype.rewrite = origRewrite;
    await srv.close();
  }
});

test("run-time compaction warning is surfaced in the run record and run_end event", async () => {
  class FailingCompactionProvider extends MockProvider {
    override async chat(
      messages: ChatMessage[],
      kind = "message",
      signal?: AbortSignal,
      options?: ChatOptions,
    ): Promise<string> {
      if (kind === "compaction") throw new Error("summarizer endpoint down");
      return super.chat(messages, kind, signal, options);
    }
  }
  const srv = await startServer({
    compaction: { thresholdChars: 1, keepRecentChars: 1 },
    providerOverrides: {
      senior: new FailingCompactionProvider(),
      junior: new FailingCompactionProvider(),
    },
  });
  try {
    const start = await post<Record<string, any>>(srv.base, "/api/runs", {
      task: "build a catalog",
      mode: "consult",
      session: "warned.jsonl",
    });
    assert.equal(start.status, 202);
    const runId = String(start.body.run_id);
    // Poll until terminal.
    let record: Record<string, any> | null = null;
    for (let i = 0; i < 100; i++) {
      const got = await get<Record<string, any>>(srv.base, `/api/runs/${runId}`);
      assert.equal(got.status, 200);
      record = got.body;
      if (["completed", "failed", "cancelled"].includes(String(record.status))) break;
      await sleep(20);
    }
    assert.ok(record, "run record");
    assert.ok(["completed", "failed", "cancelled"].includes(String(record.status)));
    const warnings = Array.isArray(record.warnings) ? record.warnings.map(String) : [];
    assert.ok(
      warnings.some((w) => /context compaction failed/.test(w)),
      `expected a compaction warning in run record, got: ${JSON.stringify(warnings)}`,
    );
  } finally {
    await srv.close();
  }
});

test("session races: a second sync run while one is live is a 409 and the seq stays dense", async () => {
  const gate = parkedMock();
  const srv = await startServer({
    providerOverrides: { senior: gate.provider, junior: gate.provider },
  });
  try {
    const first = post<Record<string, any>>(srv.base, "/api/run", {
      task: "first twin task",
      session: "twins.jsonl",
    });
    await gate.started;

    // The first run is parked inside the provider: admission must refuse the
    // overlapping submission before any write.
    const second = await post<{ detail?: string }>(srv.base, "/api/run", {
      task: "second twin task",
      session: "twins.jsonl",
    });
    assert.equal(second.status, 409);
    assert.equal(
      second.body.detail,
      "a run is in progress for this session; retry in a moment",
    );

    gate.release();
    const firstRes = await first;
    assert.equal(firstRes.status, 200, JSON.stringify(firstRes.body));

    const events = readJsonl(srv.dir, "twins.jsonl");
    assertDenseSeq(events, "overlapping sync runs");
    const texts = events.map((event) => String(event.payload?.text ?? ""));
    assert.ok(texts.includes("first twin task"), "the admitted run's task is persisted");
    assert.ok(!texts.includes("second twin task"), "the rejected run never touched the session");
  } finally {
    await srv.close();
  }
});

test("session races: a sync run and a background run cannot overlap on one session", async () => {
  const gate = parkedMock();
  const srv = await startServer({
    providerOverrides: { senior: gate.provider, junior: gate.provider },
  });
  try {
    // Sync live, background refused: the sync reservation is the only visible
    // sign of the run (no RunManager record).
    const syncP = post<Record<string, any>>(srv.base, "/api/run", {
      task: "mix sync task",
      session: "mix.jsonl",
    });
    await gate.started;
    const bg = await post<{ detail?: string }>(srv.base, "/api/runs", {
      task: "mix background task",
      session: "mix.jsonl",
    });
    assert.equal(bg.status, 409);
    assert.equal(bg.body.detail, "a run is in progress for this session; retry in a moment");
    gate.release();
    const syncRes = await syncP;
    assert.equal(syncRes.status, 200, JSON.stringify(syncRes.body));

    let events = readJsonl(srv.dir, "mix.jsonl");
    assertDenseSeq(events, "sync live vs background admission");
    assert.ok(
      events.some((event) => event.payload?.text === "mix sync task"),
      "the sync run's task is persisted",
    );
    assert.ok(
      !events.some((event) => event.payload?.text === "mix background task"),
      "the refused background run never touched the session",
    );

    // Background live, sync refused: the queued/running/waiting record is
    // visible to the sync admission gate.
    gate.rearm();
    const bg2 = await post<{ run_id: string }>(srv.base, "/api/runs", {
      task: "mix background task two",
      session: "mix.jsonl",
    });
    assert.equal(bg2.status, 202, JSON.stringify(bg2.body));
    await gate.started;
    await waitActive(srv.base, "mix.jsonl");
    const sync2 = await post<{ detail?: string }>(srv.base, "/api/run", {
      task: "mix sync task two",
      session: "mix.jsonl",
    });
    assert.equal(sync2.status, 409);
    assert.equal(sync2.body.detail, "a run is in progress for this session; retry in a moment");
    gate.release();
    await waitTerminal(srv.base, bg2.body.run_id);

    events = readJsonl(srv.dir, "mix.jsonl");
    assertDenseSeq(events, "background live vs sync admission");
    const texts = events.map((event) => String(event.payload?.text ?? ""));
    assert.ok(texts.includes("mix background task two"), "the background run appends after");
    assert.ok(!texts.includes("mix sync task two"), "the refused sync run never wrote");
  } finally {
    await srv.close();
  }
});

test("session races: delete past the unwind deadline is a 409 and the session stays intact", async () => {
  const gate = stubbornMock();
  const srv = await startServer({
    providerOverrides: { senior: gate.provider, junior: gate.provider },
  });
  try {
    const started = await post<{ run_id: string }>(srv.base, "/api/runs", {
      task: "stubborn task",
      session: "stubborn.jsonl",
    });
    assert.equal(started.status, 202);
    await waitActive(srv.base, "stubborn.jsonl");

    // The run ignores its abort signal, so the delete's 2.5 s unwind window
    // expires: the session must survive, and once the run is really gone the
    // delete must succeed.
    const blocked = await api<{ detail?: string }>(
      srv.base,
      "DELETE",
      "/api/sessions/stubborn.jsonl",
    );
    assert.equal(blocked.status, 409);
    assert.equal(
      blocked.body.detail,
      "a run is still active for this session; stop it before deleting",
    );
    assert.ok(fs.existsSync(path.join(srv.dir, "stubborn.jsonl")), "session file intact");
    assert.equal((await get(srv.base, "/api/sessions/stubborn.jsonl")).status, 200);

    gate.release();
    const record = await waitTerminal(srv.base, started.body.run_id);
    assert.equal(record.status, "cancelled");

    const deleted = await api<Record<string, unknown>>(
      srv.base,
      "DELETE",
      "/api/sessions/stubborn.jsonl",
    );
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.deleted, "stubborn.jsonl");
    assert.equal(typeof (deleted.body.trash as any)?.id, "string");
  } finally {
    await srv.close();
  }
});

test("session races: run admission and a second delete are 409 while a delete is unwinding", async () => {
  const gate = stubbornMock();
  const srv = await startServer({
    providerOverrides: { senior: gate.provider, junior: gate.provider },
  });
  try {
    const started = await post<{ run_id: string }>(srv.base, "/api/runs", {
      task: "delete-window task",
      session: "deleting.jsonl",
    });
    assert.equal(started.status, 202);
    await waitActive(srv.base, "deleting.jsonl");

    const pending = api<{ detail?: string }>(srv.base, "DELETE", "/api/sessions/deleting.jsonl");
    // Give the delete route time to enter its unwind wait loop.
    await sleep(400);

    const background = await post<{ detail?: string }>(srv.base, "/api/runs", {
      task: "intruder during delete",
      session: "deleting.jsonl",
    });
    assert.equal(background.status, 409);
    assert.equal(background.body.detail, "this session is being deleted; retry in a moment");

    const sync = await post<{ detail?: string }>(srv.base, "/api/run", {
      task: "legacy intruder during delete",
      session: "deleting.jsonl",
    });
    assert.equal(sync.status, 409);
    assert.equal(sync.body.detail, "this session is being deleted; retry in a moment");

    const secondDelete = await api<{ detail?: string }>(
      srv.base,
      "DELETE",
      "/api/sessions/deleting.jsonl",
    );
    assert.equal(secondDelete.status, 409);
    assert.equal(secondDelete.body.detail, "this session is being deleted; retry in a moment");

    const outcome = await pending;
    assert.equal(outcome.status, 409);
    assert.equal(
      outcome.body.detail,
      "a run is still active for this session; stop it before deleting",
    );
    assert.ok(fs.existsSync(path.join(srv.dir, "deleting.jsonl")), "session file intact");

    gate.release();
    await waitTerminal(srv.base, started.body.run_id);
  } finally {
    await srv.close();
  }
});

test("session races: reservations release — back-to-back sync runs and a delete succeed", async () => {
  const srv = await startServer();
  try {
    const first = await post<Record<string, any>>(srv.base, "/api/run", {
      task: "first normal task",
      session: "normal.jsonl",
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));

    // The sync reservation released in `finally`: a second sync run on the
    // same session is admitted and appends with continuing dense seq.
    const second = await post<Record<string, any>>(srv.base, "/api/run", {
      task: "second normal task",
      session: "normal.jsonl",
    });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    const events = readJsonl(srv.dir, "normal.jsonl");
    assertDenseSeq(events, "back-to-back sync runs");
    assert.ok(events.some((event) => event.payload?.text === "second normal task"));

    // And with nothing live or reserved, the delete takes the normal path.
    const deleted = await api<Record<string, unknown>>(
      srv.base,
      "DELETE",
      "/api/sessions/normal.jsonl",
    );
    assert.equal(deleted.status, 200);
    assert.equal(deleted.body.deleted, "normal.jsonl");
    assert.equal(typeof (deleted.body.trash as any)?.id, "string");
    assert.deepEqual((await get(srv.base, "/api/sessions")).body, []);
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// Approvals over HTTP resolve a parked tool
// ---------------------------------------------------------------------------

async function startApprovalRun(
  srv: RunningServer,
  wsId: string,
  session: string,
): Promise<string> {
  const started = await post<Record<string, any>>(srv.base, "/api/runs", {
    task: "Create the hello file",
    mode: "work",
    provider: "mock",
    workspace_id: wsId,
    session,
    acceptance: { command: PASS_ACCEPTANCE_COMMAND },
  });
  assert.equal(started.status, 202);
  return started.body.run_id;
}

async function awaitApproval(
  srv: RunningServer,
  runId: string,
): Promise<{ events: Array<Record<string, unknown>>; approval: Record<string, any> }> {
  const events = await sseEvents(
    srv.base,
    `/api/runs/${runId}/events?after=0`,
    (all) => all.some((e) => e.type === "approval_requested"),
    15000,
  );
  const requested = events.filter((e) => e.type === "approval_requested");
  assert.equal(requested.length, 1);
  return { events, approval: requested[0] as Record<string, any> };
}

test("approval allow writes the file; deny leaves it absent; stop denies", async () => {
  const srv = await startServer({
    // One (write call, deliverable text) pair per approval run — the three
    // runs below consume them in order (allow, deny, stop).
    providerOverrides: {
      junior: new MockProvider([
        { tool: "workspace_write_file", args: { path: "hello.txt", content: "hello content" } },
        { text: JSON.stringify({ result: "the hello file is written", artifacts: ["hello.txt"], confidence: 0.8 }) },
        { tool: "workspace_write_file", args: { path: "hello.txt", content: "hello content" } },
        { text: JSON.stringify({ result: "the hello file is written", artifacts: ["hello.txt"], confidence: 0.8 }) },
        { tool: "workspace_write_file", args: { path: "hello.txt", content: "hello content" } },
        { text: JSON.stringify({ result: "the hello file is written", artifacts: ["hello.txt"], confidence: 0.8 }) },
      ]),
    },
  });
  const wsDir = tmpdir("tb-approval-");
  try {
    const ws = await post<Record<string, any>>(srv.base, "/api/workspaces", {
      path: wsDir.root,
      name: "e2e-approval",
    });
    const hello = path.join(wsDir.root, "hello.txt");

    // -- allow: the write proceeds, the file appears, the run completes
    let runId = await startApprovalRun(srv, ws.body.id, "e2e-approval");
    let { events, approval } = await awaitApproval(srv, runId);
    assert.equal(approval.action, "write");
    assert.equal(approval.target, "hello.txt");

    const pending = await get<Record<string, any>>(srv.base, `/api/runs/${runId}/approvals`);
    assert.deepEqual(
      (pending.body.pending as Array<Record<string, unknown>>).map((p) => p.approval_id),
      [approval.approval_id],
    );

    const answer = await api<Record<string, unknown>>(
      srv.base,
      "POST",
      `/api/runs/${runId}/approvals/${approval.approval_id}`,
      { allow: true },
    );
    assert.equal(answer.status, 200);
    assert.equal(answer.body.decision, "allow");

    let rest = await runUntilEnd(srv.base, runId, events.length);
    const allEvents = [...events, ...rest];
    assert.equal(rest.at(-1)?.status, "completed");
    const completed = allEvents
      .filter((e) => e.type === "tool_completed")
      .map((e) => [e.tool, e.status]);
    assert.ok(completed.some(([tool, status]) => tool === "workspace_write_file" && status === "ok"));
    assert.equal(fs.readFileSync(hello, "utf-8"), "hello content");
    // already-resolved approvals answer 404
    assert.equal(
      (await post(srv.base, `/api/runs/${runId}/approvals/${approval.approval_id}`, { allow: true }))
        .status,
      404,
    );

    // -- deny: the write is refused, the file stays absent, the denial is
    //          visible in the tool/approval history
    fs.rmSync(hello);
    runId = await startApprovalRun(srv, ws.body.id, "e2e-approval-deny");
    ({ events, approval } = await awaitApproval(srv, runId));
    const deny = await api<Record<string, unknown>>(
      srv.base,
      "POST",
      `/api/runs/${runId}/approvals/${approval.approval_id}`,
      { allow: false },
    );
    assert.equal(deny.status, 200);
    assert.equal(deny.body.decision, "deny");

    rest = await runUntilEnd(srv.base, runId, events.length);
    const allDeny = [...events, ...rest];
    assert.equal(rest.at(-1)?.status, "completed");
    assert.ok(!fs.existsSync(hello));
    assert.ok(
      allDeny.some((e) => e.type === "tool_completed" && e.status === "denied"),
      "expected a denied tool_completed event",
    );
    assert.ok(
      allDeny.some(
        (e) => e.type === "approval_resolved" && e.decision === "deny" && e.approval_id === approval.approval_id,
      ),
      "expected an approval_resolved deny event",
    );

    // -- stop: a parked approval is resolved as deny and the run cancels
    runId = await startApprovalRun(srv, ws.body.id, "e2e-approval-stop");
    ({ events, approval } = await awaitApproval(srv, runId));
    const stopped = await post<Record<string, unknown>>(srv.base, `/api/runs/${runId}/stop`);
    assert.equal(stopped.status, 200);
    rest = await runUntilEnd(srv.base, runId, events.length);
    const allStopped = [...events, ...rest];
    assert.equal(rest.at(-1)?.type, "run_end");
    assert.equal(rest.at(-1)?.status, "cancelled");
    assert.ok(
      allStopped.some(
        (e) => e.type === "approval_resolved" && e.decision === "deny" && e.approval_id === approval.approval_id,
      ),
      "expected the stop to resolve the parked approval as deny",
    );
  } finally {
    await srv.close();
    wsDir.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Folder explorer
// ---------------------------------------------------------------------------

test("fs/browse: dirs only, parent, truncation-free, 400s", async () => {
  const srv = await startServer();
  const root = tmpdir("tb-browse-");
  try {
    fs.mkdirSync(path.join(root.root, "alpha"));
    fs.mkdirSync(path.join(root.root, "Beta"));
    fs.writeFileSync(path.join(root.root, "file.txt"), "x");

    const res = await get<Record<string, any>>(srv.base, `/api/fs/browse?path=${encodeURIComponent(root.root)}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.path, path.resolve(root.root));
    assert.equal(res.body.truncated, false);
    assert.deepEqual(
      (res.body.entries as Array<Record<string, unknown>>).map((e) => e.name),
      ["alpha", "Beta"], // case-insensitive sort
    );
    for (const entry of res.body.entries as Array<Record<string, unknown>>) {
      assert.ok(fs.statSync(String(entry.path)).isDirectory());
    }
    const parent = res.body.parent as string;
    assert.equal(parent, path.dirname(path.resolve(root.root)));

    assert.equal((await get(srv.base, `/api/fs/browse?path=${encodeURIComponent(path.join(root.root, "file.txt"))}`)).status, 400);
    assert.equal((await get(srv.base, "/api/fs/browse?path=/no/such/dir")).status, 400);

    if (process.platform === "win32") {
      const drives = await get<Record<string, any>>(srv.base, "/api/fs/browse");
      assert.equal(drives.status, 200);
      assert.equal(drives.body.path, "");
      assert.equal(drives.body.parent, null);
      assert.ok(Array.isArray(drives.body.entries));
      assert.ok((drives.body.entries as unknown[]).length >= 1);
      for (const entry of drives.body.entries as Array<Record<string, unknown>>) {
        assert.match(String(entry.name), /^[A-Z]:\\$/);
      }
    } else {
      const cwd = await get<Record<string, any>>(srv.base, "/api/fs/browse");
      assert.equal(cwd.body.path, process.cwd());
    }
  } finally {
    await srv.close();
    root.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Approval scope: once | session ("always allow for this session")
// ---------------------------------------------------------------------------

/** A mock junior scripted for one workspace write + its deliverable. */
function writeDeliverableScript(): MockScriptStep[] {
  return [
    { tool: "workspace_write_file", args: { path: "hello.txt", content: "hello content" } },
    {
      text: JSON.stringify({
        result: "the hello file is written",
        artifacts: ["hello.txt"],
        confidence: 0.8,
      }),
    },
  ];
}

test("approval route: strict scope validation, one-shot default, unknown ids", async () => {
  const srv = await startServer({
    providerOverrides: { junior: new MockProvider(writeDeliverableScript()) },
  });
  const wsDir = tmpdir("tb-approval-scope-");
  try {
    const ws = await post<Record<string, any>>(srv.base, "/api/workspaces", {
      path: wsDir.root,
      name: "scope-validation",
    });
    const runId = await startApprovalRun(srv, ws.body.id, "e2e-approval-scope");
    const { events, approval } = await awaitApproval(srv, runId);
    const route = `/api/runs/${runId}/approvals/${approval.approval_id}`;

    // -- invalid bodies never resolve the pending request
    for (const body of [
      { allow: true, scope: "always" },
      { allow: true, scope: 1 },
      { allow: true, scope: {} },
      { allow: false, scope: "session" }, // a session deny does not exist
      { allow: "yes" },
    ]) {
      const rejected = await post(srv.base, route, body);
      assert.equal(rejected.status, 400, `expected 400 for ${JSON.stringify(body)}`);
    }
    const stillPending = await get<Record<string, any>>(srv.base, `/api/runs/${runId}/approvals`);
    assert.deepEqual(
      (stillPending.body.pending as Array<Record<string, unknown>>).map((p) => p.approval_id),
      [approval.approval_id],
      "rejected answers leave the approval pending",
    );

    // -- unknown run / approval ids are 404s (and persist nothing)
    assert.equal(
      (await post(srv.base, "/api/runs/no-such-run/approvals/x", { allow: true })).status,
      404,
    );
    assert.equal(
      (await post(srv.base, `/api/runs/${runId}/approvals/no-such-approval`, { allow: true })).status,
      404,
    );
    assert.equal(
      (
        await post(srv.base, `/api/runs/${runId}/approvals/no-such-approval`, {
          allow: true,
          scope: "session",
        })
      ).status,
      404,
      "a session-scope answer for an unknown id persists nothing",
    );

    // -- a failed settings write is a 500 and leaves the approval pending:
    //    the in-memory auto-allow must never run ahead of the persisted list.
    const store = srv.handle.state.settingsStore;
    const realAdd = store.addSessionApproval.bind(store);
    store.addSessionApproval = () => {
      throw new Error("disk full");
    };
    try {
      const failed = await post<Record<string, any>>(srv.base, route, {
        allow: true,
        scope: "session",
      });
      assert.equal(failed.status, 500);
      assert.match(String(failed.body.detail), /persist/);
    } finally {
      store.addSessionApproval = realAdd;
    }
    const afterFailedWrite = await get<Record<string, any>>(srv.base, `/api/runs/${runId}/approvals`);
    assert.deepEqual(
      (afterFailedWrite.body.pending as Array<Record<string, unknown>>).map((p) => p.approval_id),
      [approval.approval_id],
      "the failed session answer did not resolve the request",
    );
    assert.deepEqual(store.readSessionApprovals("e2e-approval-scope.jsonl"), []);

    // -- the old body (no scope) keeps the one-shot behavior, echoed as "once"
    const answer = await post<Record<string, any>>(srv.base, route, { allow: true });
    assert.equal(answer.status, 200);
    assert.deepEqual(Object.keys(answer.body).sort(), ["approval_id", "decision", "scope"]);
    assert.equal(answer.body.decision, "allow");
    assert.equal(answer.body.scope, "once");

    // One-shot never persists anything for later runs.
    assert.deepEqual(store.readSessionApprovals("e2e-approval-scope.jsonl"), []);
    // and an already-answered approval stays a 404
    assert.equal((await post(srv.base, route, { allow: true })).status, 404);

    const rest = await runUntilEnd(srv.base, runId, events.length);
    assert.equal(rest.at(-1)?.status, "completed");
  } finally {
    await srv.close();
    wsDir.cleanup();
  }
});

test("session-scope approval persists first, auto-allows repeats, isolates sessions, survives restart", async () => {
  const sessions = tmpdir("tb-approval-session-");
  const wsDir = tmpdir("tb-approval-session-ws-");
  let srv: RunningServer | null = await startServer({
    sessionsDir: sessions.root,
    providerOverrides: {
      junior: new MockProvider([
        ...writeDeliverableScript(),
        ...writeDeliverableScript(),
        ...writeDeliverableScript(),
      ]),
    },
  });
  try {
    const ws = await post<Record<string, any>>(srv.base, "/api/workspaces", {
      path: wsDir.root,
      name: "session-approval",
    });
    const session = "e2e-session-allow";
    const hello = path.join(wsDir.root, "hello.txt");

    // -- run 1: park, then answer "always allow this session"
    let runId = await startApprovalRun(srv, ws.body.id, session);
    let { events, approval } = await awaitApproval(srv, runId);
    const answer = await post<Record<string, any>>(
      srv.base,
      `/api/runs/${runId}/approvals/${approval.approval_id}`,
      { allow: true, scope: "session" },
    );
    assert.equal(answer.status, 200);
    assert.equal(answer.body.decision, "allow");
    assert.equal(answer.body.scope, "session");
    let rest = await runUntilEnd(srv.base, runId, events.length);
    assert.equal(rest.at(-1)?.status, "completed");
    assert.equal(fs.readFileSync(hello, "utf-8"), "hello content");

    // Persisted immediately, keyed by the session file; the value is the
    // boundary + action + target pair only (no request payload, no secret).
    const pair = "workspace\u0000write\u0000hello.txt";
    assert.deepEqual(srv.handle.state.settingsStore.readSessionApprovals(`${session}.jsonl`), [pair]);
    const rawSettings = JSON.parse(
      fs.readFileSync(path.join(sessions.root, "settings.json"), "utf-8"),
    ) as Record<string, unknown>;
    assert.deepEqual(rawSettings.approvals, { [`${session}.jsonl`]: [pair] });

    // -- run 2: identical request in the same session never parks
    fs.rmSync(hello);
    runId = await startApprovalRun(srv, ws.body.id, session);
    const autoEvents = await runUntilEnd(srv.base, runId);
    assert.equal(autoEvents.at(-1)?.status, "completed");
    assert.ok(
      !autoEvents.some((event) => event.type === "approval_requested"),
      "no second prompt for the allowed pair",
    );
    const auto = autoEvents.filter((event) => event.type === "approval_auto_allowed");
    assert.equal(auto.length, 1);
    assert.deepEqual(Object.keys(auto[0]).sort(), ["action", "at", "run_id", "target", "type"]);
    assert.equal(auto[0].action, "write");
    assert.equal(auto[0].target, "hello.txt");
    assert.equal(fs.readFileSync(hello, "utf-8"), "hello content");

    // -- cross-session: the allow is per session, a different session asks
    runId = await startApprovalRun(srv, ws.body.id, "e2e-session-other");
    ({ events, approval } = await awaitApproval(srv, runId));
    assert.equal(approval.action, "write");
    assert.equal(approval.target, "hello.txt");
    const denied = await post(srv.base, `/api/runs/${runId}/approvals/${approval.approval_id}`, {
      allow: false,
    });
    assert.equal(denied.status, 200);
    rest = await runUntilEnd(srv.base, runId, events.length);
    assert.equal(rest.at(-1)?.type, "run_end");
    assert.deepEqual(
      srv.handle.state.settingsStore.readSessionApprovals("e2e-session-other.jsonl"),
      [],
      "another session's answer never writes this session's allow list",
    );

    // -- survive a backend restart against the same sessions directory
    const before = srv.handle.state.settingsStore.readSessionApprovals(`${session}.jsonl`);
    assert.deepEqual(before, [pair]);
    await srv.close();
    srv = null;
    srv = await startServer({ sessionsDir: sessions.root });
    assert.deepEqual(
      srv.handle.state.settingsStore.readSessionApprovals(`${session}.jsonl`),
      before,
    );
  } finally {
    if (srv !== null) await srv.close();
    sessions.cleanup();
    wsDir.cleanup();
  }
});

test("deleting a session clears its persisted session allows and keeps other sections", async () => {
  const srv = await startServer();
  try {
    const store = srv.handle.state.settingsStore;
    store.write({ senior: { model: "kept-model" } }, ["notes"]);
    store.addSessionApproval("gone.jsonl", "write\u0000hello.txt");
    store.addSessionApproval("kept.jsonl", "shell\u0000echo hi");
    // The delete route requires an existing session file.
    fs.writeFileSync(path.join(srv.dir, "gone.jsonl"), "");

    const deleted = await api<Record<string, unknown>>(
      srv.base,
      "DELETE",
      "/api/sessions/gone.jsonl",
    );
    assert.equal(deleted.status, 200);
    assert.deepEqual(store.readSessionApprovals("gone.jsonl"), []);
    assert.deepEqual(store.readSessionApprovals("kept.jsonl"), ["shell\u0000echo hi"]);
    // The clear is a normal settings write: every other section survives.
    assert.deepEqual(store.readPlugins(), ["notes"]);
    assert.equal(store.read().senior?.model, "kept-model");
    // The settings API stays secret-free and does not expose the allow lists.
    const view = await get<Record<string, unknown>>(srv.base, "/api/settings");
    assert.equal("approvals" in view.body, false);
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// Provider presets
// ---------------------------------------------------------------------------

test("provider presets: CRUD, masking, duplicate 409, ref clearing", async () => {
  const srv = await startServer();
  try {
    // The curated seed table is always listed (seeded presets, `presets.ts`);
    // a fresh server has no stored presets on top of it.
    const seeded = (await get<Record<string, any>>(srv.base, "/api/providers")).body
      .providers as Array<Record<string, any>>;
    const seedNames = seeded.map((preset) => preset.name);
    for (const name of ["openai", "deepseek", "lmstudio", "custom"]) {
      assert.ok(seedNames.includes(name), `seed "${name}" is listed`);
    }
    assert.ok(!seedNames.includes("LocalLLM"), "no stored presets on a fresh server");

    const created = await post<Record<string, any>>(srv.base, "/api/providers", {
      name: "LocalLLM",
      base_url: "http://127.0.0.1:1234/v1",
      api_key: "preset-secret",
      kind: "openai-compatible",
      models: ["spark-x", "lfm3"],
    });
    assert.equal(created.status, 201);
    assert.deepEqual(created.body.provider, {
      name: "LocalLLM",
      base_url: "http://127.0.0.1:1234/v1",
      api_key_set: true,
      kind: "openai-compatible",
      models: ["spark-x", "lfm3"],
    });

    // public view never carries key material
    const listed = await get<Record<string, any>>(srv.base, "/api/providers");
    assert.equal(listed.body.providers.length, seeded.length + 1);
    assert.ok(
      (listed.body.providers as Array<Record<string, any>>).some(
        (preset) => preset.name === "LocalLLM",
      ),
    );
    assert.ok(!JSON.stringify(listed.body).includes("preset-secret"));

    // duplicate (case-insensitive) -> 409
    assert.equal(
      (await post(srv.base, "/api/providers", { name: "localllm", base_url: "http://x/v1" })).status,
      409,
    );
    assert.equal((await post(srv.base, "/api/providers", { name: "", base_url: "http://x/v1" })).status, 400);
    assert.equal((await post(srv.base, "/api/providers", { name: "x" })).status, 400);

    // A cross-origin URL edit invalidates the stale literal key.
    const updated = await api<Record<string, any>>(srv.base, "PUT", "/api/providers/LocalLLM", {
      base_url: "http://127.0.0.1:4321/v1",
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.provider.base_url, "http://127.0.0.1:4321/v1");
    assert.equal(updated.body.provider.api_key_set, false);
    // kind/models round-trip through PUT; omitted fields keep stored values
    const meta = await api<Record<string, any>>(srv.base, "PUT", "/api/providers/LocalLLM", {
      kind: "openai-compatible",
      models: ["spark-x2"],
    });
    assert.equal(meta.status, 200);
    assert.equal(meta.body.provider.kind, "openai-compatible");
    assert.deepEqual(meta.body.provider.models, ["spark-x2"]);
    // defaults when kind/models are never sent (fresh preset without them)
    const bare = await post<Record<string, any>>(srv.base, "/api/providers", {
      name: "Bare",
      base_url: "http://127.0.0.1:9/v1",
    });
    assert.equal(bare.status, 201);
    assert.equal(bare.body.provider.kind, "openai-compatible");
    assert.deepEqual(bare.body.provider.models, []);
    await api(srv.base, "DELETE", "/api/providers/Bare");
    assert.equal(
      (await post(srv.base, "/api/providers", { name: "k", base_url: "http://x/v1", kind: 42 })).status,
      400,
    );
    assert.equal((await api(srv.base, "PUT", "/api/providers/nope", { base_url: "http://y/v1" })).status, 404);

    // a role pointing at the preset resolves through it (settings accept the ref)
    const settings = await api<Record<string, any>>(srv.base, "PUT", "/api/settings", {
      senior: { provider_ref: "LocalLLM" },
    });
    assert.equal(settings.status, 200);
    assert.equal(settings.body.senior.provider_ref, "LocalLLM");
    // unknown preset ref -> 400
    assert.equal(
      (await api(srv.base, "PUT", "/api/settings", { senior: { provider_ref: "Ghost" } })).status,
      400,
    );

    // deleting the preset clears the dangling ref (persisted); the seeds stay
    const removed = await api<Record<string, unknown>>(srv.base, "DELETE", "/api/providers/LocalLLM");
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.body, { removed: "LocalLLM" });
    const afterDelete = (await get<Record<string, any>>(srv.base, "/api/providers")).body
      .providers as Array<Record<string, any>>;
    assert.ok(!afterDelete.some((preset) => preset.name === "LocalLLM"));
    assert.ok(afterDelete.some((preset) => preset.name === "openai"), "seeds remain");
    const after = (await get<Record<string, any>>(srv.base, "/api/settings")).body;
    assert.equal(after.senior.provider_ref, null);
    const onDisk = fs.readFileSync(path.join(srv.dir, "settings.json"), "utf-8");
    assert.ok(!onDisk.includes("LocalLLM"));
  } finally {
    await srv.close();
  }
});

test("provider presets: explicit no-auth survives same-origin edits and blocks seed-key reattachment", async () => {
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "synthetic-seed-openai-key";
  const srv = await startServer();
  try {
    const cleared = await api<Record<string, any>>(srv.base, "PUT", "/api/providers/openai", {
      clear_api_key: true,
    });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    assert.equal(cleared.body.provider.api_key_set, false);

    const sameOrigin = await api<Record<string, any>>(srv.base, "PUT", "/api/providers/openai", {
      base_url: "https://api.openai.com/proxy/v1",
    });
    assert.equal(sameOrigin.status, 200, JSON.stringify(sameOrigin.body));
    assert.equal(sameOrigin.body.provider.api_key_set, false);
    const stored = srv.handle.state.settingsStore.readProviders().find((preset) => preset.name === "openai");
    assert.equal(stored?.api_key, "");
    assert.equal(stored?.api_key_env, undefined);
    assert.equal(stored?.api_key_cleared, true);
    const raw = fs.readFileSync(path.join(srv.dir, "settings.json"), "utf-8");
    assert.ok(!raw.includes("synthetic-seed-openai-key"));
  } finally {
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
    await srv.close();
  }
});

test("provider preset and discovery routes reject malformed origins before writing or fetching", async () => {
  const srv = await startServer();
  try {
    const malformed = "http:///ambiguous/v1";
    const created = await post<Record<string, any>>(srv.base, "/api/providers", {
      name: "Malformed",
      base_url: malformed,
    });
    assert.equal(created.status, 400);
    assert.match(String(created.body.detail), /unambiguous/);
    assert.ok(!fs.existsSync(path.join(srv.dir, "settings.json")));

    const discovered = await post<Record<string, any>>(srv.base, "/api/providers/discover", {
      base_url: malformed,
    });
    assert.equal(discovered.status, 400);
    assert.match(String(discovered.body.detail), /unambiguous/);
    assert.ok(!fs.existsSync(path.join(srv.dir, "settings.json")));
  } finally {
    await srv.close();
  }
});

test("provider presets: context_window round-trips, validates and clears", async () => {
  const srv = await startServer();
  try {
    const created = await post<Record<string, any>>(srv.base, "/api/providers", {
      name: "Windowed",
      base_url: "http://127.0.0.1:1234/v1",
      context_window: 8192,
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.provider.context_window, 8192);

    // GET exposes the window; seed rows that never set one omit the field, so
    // the old response shape stays byte-compatible.
    const list = (await get<Record<string, any>>(srv.base, "/api/providers")).body
      .providers as Array<Record<string, any>>;
    assert.equal(list.find((preset) => preset.name === "Windowed")?.context_window, 8192);
    assert.ok(
      !("context_window" in (list.find((preset) => preset.name === "openai") ?? {})),
      "a preset without a window keeps the old shape",
    );

    // omitting the field keeps it; sending a new value updates it
    const kept = await api<Record<string, any>>(srv.base, "PUT", "/api/providers/Windowed", {
      models: ["m"],
    });
    assert.equal(kept.status, 200);
    assert.equal(kept.body.provider.context_window, 8192);
    const changed = await api<Record<string, any>>(srv.base, "PUT", "/api/providers/Windowed", {
      context_window: 16384,
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.provider.context_window, 16384);

    // invalid values are 400s and never touch the stored window
    for (const bad of [-1, 1.5, "8192", true, Number.MAX_SAFE_INTEGER + 1]) {
      assert.equal(
        (
          await api(srv.base, "PUT", "/api/providers/Windowed", {
            context_window: bad,
          })
        ).status,
        400,
        `PUT context_window=${String(bad)}`,
      );
      assert.equal(
        (
          await post(srv.base, "/api/providers", {
            name: `bad-${String(bad).replace(/[^a-z0-9]/gi, "")}`,
            base_url: "http://127.0.0.1:9/v1",
            context_window: bad,
          })
        ).status,
        400,
        `POST context_window=${String(bad)}`,
      );
    }
    const afterBad = (await get<Record<string, any>>(srv.base, "/api/providers")).body
      .providers as Array<Record<string, any>>;
    assert.equal(afterBad.find((preset) => preset.name === "Windowed")?.context_window, 16384);

    // 0 clears the window (unknown == absent)
    const cleared = await api<Record<string, any>>(srv.base, "PUT", "/api/providers/Windowed", {
      context_window: 0,
    });
    assert.equal(cleared.status, 200);
    assert.ok(!("context_window" in cleared.body.provider));
    const afterClear = (await get<Record<string, any>>(srv.base, "/api/providers")).body
      .providers as Array<Record<string, any>>;
    assert.ok(!("context_window" in (afterClear.find((preset) => preset.name === "Windowed") ?? {})));
  } finally {
    await srv.close();
  }
});

test("provider presets: GET exposes additive seed/customized flags", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-provider-flags-"));
  try {
    const first = await startServer({ sessionsDir: dir });
    try {
      // Fresh server: every listed row is an untouched seed, and the two flags
      // are appended after the existing fields (order and values unchanged).
      const seeded = (await get<Record<string, any>>(first.base, "/api/providers")).body
        .providers as Array<Record<string, any>>;
      const openai = seeded.find((preset) => preset.name === "openai");
      assert.ok(openai);
      assert.deepEqual(Object.keys(openai), [
        "name",
        "base_url",
        "api_key_set",
        "kind",
        "models",
        "seed",
        "customized",
      ]);
      assert.equal(openai.seed, true);
      assert.equal(openai.customized, false);
      assert.equal(seeded.find((preset) => preset.name === "custom")?.seed, true);
      assert.equal(seeded.find((preset) => preset.name === "custom")?.customized, false);

      // A POST-created provider is not a seed; its key is masked, never echoed.
      const created = await post<Record<string, any>>(first.base, "/api/providers", {
        name: "Mine",
        base_url: "http://127.0.0.1:5555/v1",
        api_key: "provider-secret",
        models: ["m1"],
      });
      assert.equal(created.status, 201);
      const withCustom = (await get<Record<string, any>>(first.base, "/api/providers")).body
        .providers as Array<Record<string, any>>;
      const mine = withCustom.find((preset) => preset.name === "Mine");
      assert.ok(mine);
      assert.equal(mine.seed, false);
      assert.equal(mine.customized, true);
      assert.equal(mine.api_key_set, true);
      assert.ok(!JSON.stringify(withCustom).includes("provider-secret"));

      // PUT-editing a seed materializes a stored override: still a seed row,
      // now customized, and the edited values win in place.
      const edited = await api<Record<string, any>>(
        first.base,
        "PUT",
        "/api/providers/DeepSeek",
        { base_url: "https://proxy.example/v1", models: ["deepseek-chat"] },
      );
      assert.equal(edited.status, 200);
      const afterEdit = (await get<Record<string, any>>(first.base, "/api/providers")).body
        .providers as Array<Record<string, any>>;
      const deepseek = afterEdit.find((preset) => preset.name === "deepseek");
      assert.ok(deepseek);
      assert.equal(deepseek.seed, true);
      assert.equal(deepseek.customized, true);
      assert.equal(deepseek.base_url, "https://proxy.example/v1");
      assert.deepEqual(deepseek.models, ["deepseek-chat"]);
      assert.equal(
        afterEdit.filter((preset) => preset.name.toLowerCase() === "deepseek").length,
        1,
        "the override replaces the seed row instead of duplicating it",
      );
    } finally {
      await first.close();
    }

    // The stored override survives a restart over the same sessions directory.
    const second = await startServer({ sessionsDir: dir });
    try {
      const restarted = (await get<Record<string, any>>(second.base, "/api/providers")).body
        .providers as Array<Record<string, any>>;
      const deepseek = restarted.find((preset) => preset.name === "deepseek");
      assert.ok(deepseek);
      assert.equal(deepseek.seed, true);
      assert.equal(deepseek.customized, true);
      assert.equal(deepseek.base_url, "https://proxy.example/v1");
      assert.deepEqual(deepseek.models, ["deepseek-chat"]);
      assert.equal(restarted.find((preset) => preset.name === "Mine")?.customized, true);
      assert.equal(restarted.find((preset) => preset.name === "Mine")?.seed, false);

      // Deleting the override restores the pristine seed row (values included).
      assert.equal((await api(second.base, "DELETE", "/api/providers/deepseek")).status, 200);
      const restored = (await get<Record<string, any>>(second.base, "/api/providers")).body
        .providers as Array<Record<string, any>>;
      const seedAgain = restored.find((preset) => preset.name === "deepseek");
      assert.ok(seedAgain);
      assert.equal(seedAgain.seed, true);
      assert.equal(seedAgain.customized, false);
      assert.equal(seedAgain.base_url, "https://api.deepseek.com/v1");
      assert.deepEqual(seedAgain.models, ["deepseek-chat", "deepseek-reasoner"]);

      // Deleting the custom provider removes the row entirely.
      assert.equal((await api(second.base, "DELETE", "/api/providers/mine")).status, 200);
      const final = (await get<Record<string, any>>(second.base, "/api/providers")).body
        .providers as Array<Record<string, any>>;
      assert.ok(!final.some((preset) => preset.name === "Mine"));
      assert.ok(
        final.every((preset) => preset.customized === false),
        "only pristine seed rows remain",
      );
    } finally {
      await second.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("provider presets: reset restores the canonical seed and preserves refs/settings/plugins", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-provider-reset-"));
  const savedEnvKey = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "reset-env-secret";
  const canonical = {
    name: "deepseek",
    base_url: "https://api.deepseek.com/v1",
    api_key_set: true,
    kind: "openai-compatible",
    models: ["deepseek-chat", "deepseek-reasoner"],
    seed: true,
    customized: false,
  };
  let expectedSettings: Record<string, any> = {};
  let expectedNames: string[] = [];
  try {
    const first = await startServer({ sessionsDir: dir });
    try {
      const initial = await get<Record<string, any>>(first.base, "/api/providers");
      assert.equal(initial.status, 200);
      const seeded = initial.body.providers as Array<Record<string, any>>;
      const seedNames = seeded.map((preset) => preset.name);
      assert.deepEqual(seeded.find((preset) => preset.name === "deepseek"), canonical);

      const unrelated = await post<Record<string, any>>(first.base, "/api/providers", {
        name: "Unrelated",
        base_url: "http://127.0.0.1:5555/v1",
        api_key: "unrelated-provider-secret",
        models: ["unrelated-model"],
      });
      assert.equal(unrelated.status, 201);
      const configured = await api<Record<string, any>>(first.base, "PUT", "/api/settings", {
        senior: {
          provider: "mock",
          model: "senior-before-reset",
          base_url: "http://127.0.0.1:6001/v1",
          api_key: "senior-role-secret",
          provider_ref: "deepseek",
        },
        junior: {
          provider: "mock",
          model: "junior-before-reset",
          provider_ref: "deepseek",
        },
        plugins: ["notes"],
      });
      assert.equal(configured.status, 200);
      expectedSettings = configured.body;
      assert.equal(expectedSettings.senior.provider_ref, "deepseek");
      assert.equal(expectedSettings.junior.provider_ref, "deepseek");
      // GET adds the additive schema view on top of the PUT response shape.
      expectedSettings.schema = { version: 1, supported: 1, writable: true };

      const customized = await api<Record<string, any>>(first.base, "PUT", "/api/providers/deepseek", {
        base_url: "https://proxy.example/v1",
        api_key: "reset-override-secret",
        kind: "anthropic",
        models: ["proxy-model", "proxy-model-2"],
      });
      assert.equal(customized.status, 200);
      assert.equal(customized.body.provider.api_key_set, true);

      // Legacy files may contain more than one case-variant override. Reset
      // must remove all of them, not merely the row that currently wins.
      const stored = first.handle.state.settingsStore.readProviders();
      const override = stored.find((preset) => preset.name.toLowerCase() === "deepseek");
      assert.ok(override);
      first.handle.state.settingsStore.write(first.handle.state.settings.snapshot(), undefined, [
        ...stored,
        { ...override, name: "DeepSeek", api_key: "" },
        {
          ...override,
          name: "DEEPSEEK",
          base_url: "https://legacy.example/v1",
          api_key: "",
          models: ["legacy-model"],
        },
      ]);

      const reset = await post<Record<string, any>>(first.base, "/api/providers/DeepSeek/reset");
      assert.equal(reset.status, 200);
      assert.deepEqual(reset.body, { provider: canonical });
      assert.deepEqual(Object.keys(reset.body), ["provider"]);
      assert.deepEqual(Object.keys(reset.body.provider), [
        "name",
        "base_url",
        "api_key_set",
        "kind",
        "models",
        "seed",
        "customized",
      ]);
      const serializedReset = JSON.stringify(reset.body);
      for (const secret of ["reset-env-secret", "reset-override-secret"]) {
        assert.ok(!serializedReset.includes(secret), "reset response must not contain key material");
      }

      // Both role refs survive in memory and through the public settings view.
      assert.equal(first.handle.state.settings.public().senior.provider_ref, "deepseek");
      assert.equal(first.handle.state.settings.public().junior.provider_ref, "deepseek");
      const settingsAfter = await get<Record<string, any>>(first.base, "/api/settings");
      assert.deepEqual(settingsAfter.body, expectedSettings);

      const onDisk = fs.readFileSync(path.join(dir, "settings.json"), "utf-8");
      for (const secret of [
        "reset-env-secret",
        "reset-override-secret",
        "unrelated-provider-secret",
        "senior-role-secret",
      ]) {
        assert.ok(!onDisk.includes(secret), "settings.json must not contain plaintext key material");
      }
      const raw = JSON.parse(onDisk) as Record<string, any>;
      assert.equal(raw.senior.provider_ref, "deepseek");
      assert.equal(raw.junior.provider_ref, "deepseek");
      assert.deepEqual(raw.plugins, ["notes"]);
      const rawProviders = raw.providers as Array<Record<string, any>>;
      assert.ok(!rawProviders.some((preset) => preset.name.toLowerCase() === "deepseek"));
      assert.equal(rawProviders.filter((preset) => preset.name === "Unrelated").length, 1);
      assert.equal(rawProviders[0].base_url, "http://127.0.0.1:5555/v1");

      const listed = await get<Record<string, any>>(first.base, "/api/providers");
      const providers = listed.body.providers as Array<Record<string, any>>;
      expectedNames = [...seedNames, "Unrelated"];
      assert.deepEqual(providers.map((preset) => preset.name), expectedNames);
      assert.deepEqual(providers.find((preset) => preset.name === "deepseek"), canonical);
      assert.deepEqual(providers.find((preset) => preset.name === "Unrelated"), {
        name: "Unrelated",
        base_url: "http://127.0.0.1:5555/v1",
        api_key_set: true,
        kind: "openai-compatible",
        models: ["unrelated-model"],
        seed: false,
        customized: true,
      });
    } finally {
      await first.close();
    }

    // A fresh server over the same directory sees the pristine seed and the
    // unchanged role refs/settings; no canonical seed override was persisted.
    const second = await startServer({ sessionsDir: dir });
    try {
      const restartedSettings = await get<Record<string, any>>(second.base, "/api/settings");
      assert.deepEqual(restartedSettings.body, expectedSettings);
      assert.equal(second.handle.state.settings.public().senior.provider_ref, "deepseek");
      assert.equal(second.handle.state.settings.public().junior.provider_ref, "deepseek");
      const restarted = await get<Record<string, any>>(second.base, "/api/providers");
      const providers = restarted.body.providers as Array<Record<string, any>>;
      assert.deepEqual(providers.map((preset) => preset.name), expectedNames);
      assert.deepEqual(providers.find((preset) => preset.name === "deepseek"), canonical);
    } finally {
      await second.close();
    }
  } finally {
    if (savedEnvKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = savedEnvKey;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("provider presets: reset errors are stable and DELETE semantics are unchanged", async () => {
  const srv = await startServer();
  try {
    const pristine = await post<Record<string, any>>(srv.base, "/api/providers/openai/reset");
    assert.equal(pristine.status, 409);
    assert.deepEqual(pristine.body, { detail: "provider is not customized: openai" });

    const unknown = await post<Record<string, any>>(srv.base, "/api/providers/Ghost/reset");
    assert.equal(unknown.status, 404);
    assert.deepEqual(unknown.body, { detail: "not found" });

    const created = await post<Record<string, any>>(srv.base, "/api/providers", {
      name: "Mine",
      base_url: "http://127.0.0.1:5555/v1",
    });
    assert.equal(created.status, 201);
    const nonSeed = await post<Record<string, any>>(srv.base, "/api/providers/mine/reset");
    assert.equal(nonSeed.status, 400);
    assert.deepEqual(nonSeed.body, { detail: "only built-in provider presets can be reset: mine" });

    // A failed reset does not remove a custom provider or change DELETE's
    // existing custom-provider ref clearing behavior.
    assert.equal(
      (await api(srv.base, "PUT", "/api/settings", { senior: { provider_ref: "Mine" } })).status,
      200,
    );
    const removedCustom = await api<Record<string, any>>(srv.base, "DELETE", "/api/providers/mine");
    assert.equal(removedCustom.status, 200);
    assert.deepEqual(removedCustom.body, { removed: "mine" });
    assert.equal((await get<Record<string, any>>(srv.base, "/api/settings")).body.senior.provider_ref, null);

    // DELETE of a seed override still restores the seed and clears refs; the
    // new reset route is the non-destructive operation that preserves them.
    assert.equal(
      (await api(srv.base, "PUT", "/api/providers/openai", { base_url: "https://proxy.example/v1" })).status,
      200,
    );
    assert.equal(
      (await api(srv.base, "PUT", "/api/settings", { senior: { provider_ref: "openai" } })).status,
      200,
    );
    const removedOverride = await api<Record<string, any>>(srv.base, "DELETE", "/api/providers/OpenAI");
    assert.equal(removedOverride.status, 200);
    assert.deepEqual(removedOverride.body, { removed: "OpenAI" });
    assert.equal((await get<Record<string, any>>(srv.base, "/api/settings")).body.senior.provider_ref, null);
    const providers = (await get<Record<string, any>>(srv.base, "/api/providers")).body
      .providers as Array<Record<string, any>>;
    const openai = providers.find((preset) => preset.name === "openai");
    assert.equal(openai?.base_url, "https://api.openai.com/v1");
    assert.equal(openai?.seed, true);
    assert.equal(openai?.customized, false);
    assert.equal((await api(srv.base, "DELETE", "/api/providers/Ghost")).status, 404);
  } finally {
    await srv.close();
  }
});

test("provider presets: reset clears a literal stored key and reports the env-backed key as unset", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-provider-reset-env-"));
  // Env isolation: the deepseek seed resolves DEEPSEEK_API_KEY at use time, so
  // the variable must be absent for this test only (restored in the finally).
  const savedEnvKey = process.env.DEEPSEEK_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  const literalSecret = "reset-literal-secret";
  const canonical = {
    name: "deepseek",
    base_url: "https://api.deepseek.com/v1",
    api_key_set: false,
    kind: "openai-compatible",
    models: ["deepseek-chat", "deepseek-reasoner"],
    seed: true,
    customized: false,
  };
  try {
    const first = await startServer({ sessionsDir: dir });
    try {
      // A literal stored key on the seed override reports as set even though
      // the seed's env-backed key is absent.
      const customized = await api<Record<string, any>>(
        first.base,
        "PUT",
        "/api/providers/deepseek",
        {
          base_url: "https://proxy.example/v1",
          api_key: literalSecret,
          models: ["proxy-model"],
        },
      );
      assert.equal(customized.status, 200);
      assert.equal(customized.body.provider.api_key_set, true);
      assert.ok(!JSON.stringify(customized.body).includes(literalSecret));

      const stored = first.handle.state.settingsStore.readProviders();
      assert.equal(
        stored.find((preset) => preset.name.toLowerCase() === "deepseek")?.api_key,
        literalSecret,
        "the literal key is stored (decrypted in memory)",
      );
      const beforeDisk = fs.readFileSync(path.join(dir, "settings.json"), "utf-8");
      assert.ok(!beforeDisk.includes(literalSecret), "settings.json encrypts the stored key");

      const before = await get<Record<string, any>>(first.base, "/api/providers");
      const beforePreset = (before.body.providers as Array<Record<string, any>>).find(
        (preset) => preset.name === "deepseek",
      );
      assert.equal(beforePreset?.api_key_set, true);
      assert.equal(beforePreset?.customized, true);
      assert.ok(!JSON.stringify(before.body).includes(literalSecret));

      const reset = await post<Record<string, any>>(first.base, "/api/providers/DeepSeek/reset");
      assert.equal(reset.status, 200);
      // Back to the canonical seed: no stored key and no env key -> unset.
      assert.deepEqual(reset.body, { provider: canonical });
      assert.equal(reset.body.provider.api_key_set, false);
      assert.ok(
        !JSON.stringify(reset.body).includes(literalSecret),
        "the reset response must not echo key material",
      );

      const after = await get<Record<string, any>>(first.base, "/api/providers");
      const afterPreset = (after.body.providers as Array<Record<string, any>>).find(
        (preset) => preset.name === "deepseek",
      );
      assert.deepEqual(afterPreset, canonical);
      assert.ok(!JSON.stringify(after.body).includes(literalSecret));

      const onDisk = fs.readFileSync(path.join(dir, "settings.json"), "utf-8");
      assert.ok(
        !onDisk.includes(literalSecret),
        "settings.json must not contain plaintext key material",
      );
      const raw = JSON.parse(onDisk) as Record<string, any>;
      assert.deepEqual(raw.providers, [], "the canonical seed is never persisted");
    } finally {
      await first.close();
    }

    // Still unset after a restart: neither the override nor an env key came back.
    const second = await startServer({ sessionsDir: dir });
    try {
      const restarted = await get<Record<string, any>>(second.base, "/api/providers");
      const deepseek = (restarted.body.providers as Array<Record<string, any>>).find(
        (preset) => preset.name === "deepseek",
      );
      assert.deepEqual(deepseek, canonical);
    } finally {
      await second.close();
    }
  } finally {
    if (savedEnvKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = savedEnvKey;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("provider presets: reset preserves options-carrying plugin entries in memory and on disk", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-provider-reset-plugins-"));
  // The store accepts `{path, options}` entries; reset rewrites only the
  // provider section, so the exact entry (options included) must survive.
  const pluginEntry = { path: "notes", options: { foo: 1 } };
  try {
    const first = await startServer({ sessionsDir: dir });
    try {
      const configured = await api<Record<string, any>>(first.base, "PUT", "/api/settings", {
        plugins: [pluginEntry],
      });
      assert.equal(configured.status, 200);
      assert.deepEqual(configured.body.plugins, [pluginEntry]);
      assert.deepEqual(first.handle.state.pluginSelection, [pluginEntry]);

      const customized = await api<Record<string, any>>(
        first.base,
        "PUT",
        "/api/providers/deepseek",
        { base_url: "https://proxy.example/v1", models: ["proxy-model"] },
      );
      assert.equal(customized.status, 200);
      const beforeRaw = JSON.parse(
        fs.readFileSync(path.join(dir, "settings.json"), "utf-8"),
      ) as Record<string, any>;
      assert.deepEqual(beforeRaw.plugins, [pluginEntry]);

      const reset = await post<Record<string, any>>(first.base, "/api/providers/DeepSeek/reset");
      assert.equal(reset.status, 200);
      const resetPreset = reset.body.provider;
      assert.equal(resetPreset.name, "deepseek");
      assert.equal(resetPreset.customized, false);
      assert.equal(resetPreset.base_url, "https://api.deepseek.com/v1");
      assert.deepEqual(resetPreset.models, ["deepseek-chat", "deepseek-reasoner"]);

      // In memory: the manager's selection and the stored list keep the exact
      // options-carrying entry (never flattened to a bare name).
      assert.deepEqual(first.handle.state.pluginSelection, [pluginEntry]);
      assert.deepEqual(first.handle.state.settingsStore.readPlugins(), [pluginEntry]);
      const settingsAfter = await get<Record<string, any>>(first.base, "/api/settings");
      assert.deepEqual(settingsAfter.body.plugins, [pluginEntry]);

      // On disk: the same entry, and the seed override is gone.
      const onDisk = JSON.parse(
        fs.readFileSync(path.join(dir, "settings.json"), "utf-8"),
      ) as Record<string, any>;
      assert.deepEqual(onDisk.plugins, [pluginEntry]);
      assert.ok(
        !(onDisk.providers as Array<Record<string, any>>).some(
          (preset) => preset.name.toLowerCase() === "deepseek",
        ),
      );
    } finally {
      await first.close();
    }

    // The plugin entry also round-trips through a fresh server over the same dir.
    const second = await startServer({ sessionsDir: dir });
    try {
      assert.deepEqual(second.handle.state.settingsStore.readPlugins(), [pluginEntry]);
      assert.deepEqual(second.handle.state.pluginSelection, [pluginEntry]);
      const restarted = await get<Record<string, any>>(second.base, "/api/settings");
      assert.deepEqual(restarted.body.plugins, [pluginEntry]);
      const providers = (await get<Record<string, any>>(second.base, "/api/providers")).body
        .providers as Array<Record<string, any>>;
      const deepseek = providers.find((preset) => preset.name === "deepseek");
      assert.equal(deepseek?.customized, false);
      assert.equal(deepseek?.base_url, "https://api.deepseek.com/v1");
    } finally {
      await second.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Provider model discovery (`POST /api/providers/{name}/discover`)
// ---------------------------------------------------------------------------

interface FakeModelsEndpoint {
  baseUrl: string;
  requests: Array<{ url: string; authorization: string | undefined }>;
  close(): Promise<void>;
}

/**
 * Hermetic OpenAI-compatible `/models` endpoint on a loopback ephemeral port.
 * Records every request so a test can assert which endpoint was probed and
 * which credential header arrived — no real network.
 */
async function startFakeModelsEndpoint(
  handler?: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<FakeModelsEndpoint> {
  const requests: Array<{ url: string; authorization: string | undefined }> = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url ?? "", authorization: req.headers.authorization });
    if (handler) {
      handler(req, res);
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
    res.end(JSON.stringify({ data: [{ id: "model-a" }, { id: "model-b", owned_by: "org" }] }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

test("provider model discovery: probes the stored endpoint/key and persists nothing", async () => {
  const srv = await startServer();
  const fake = await startFakeModelsEndpoint();
  try {
    const created = await post<Record<string, any>>(srv.base, "/api/providers", {
      name: "LocalLLM",
      base_url: fake.baseUrl,
      api_key: "stored-secret",
      models: ["manual-model"],
    });
    assert.equal(created.status, 201);
    const settingsPath = path.join(srv.dir, "settings.json");
    const settingsBefore = fs.readFileSync(settingsPath, "utf-8");

    // No body at all: the stored base URL + stored key are the probe source.
    const discovered = await post<Record<string, any>>(srv.base, "/api/providers/localllm/discover");
    assert.equal(discovered.status, 200);
    assert.deepEqual(discovered.body.models, [
      { id: "model-a" },
      { id: "model-b", owned_by: "org" },
    ]);
    assert.equal(discovered.body.base_url, fake.baseUrl);
    assert.equal(discovered.body.kind, "openai-compatible");
    // One `GET {base}/models` with the stored key as a Bearer token.
    assert.equal(fake.requests.length, 1);
    assert.equal(fake.requests[0]?.url, "/v1/models");
    assert.equal(fake.requests[0]?.authorization, "Bearer stored-secret");
    // A blank/whitespace typed key is "no replacement": the stored key is used.
    const blankKey = await post<Record<string, any>>(srv.base, "/api/providers/LocalLLM/discover", {
      api_key: "   ",
    });
    assert.equal(blankKey.status, 200);
    assert.equal(fake.requests.length, 2);
    assert.equal(fake.requests[1]?.authorization, "Bearer stored-secret");
    // Paths and trailing slashes do not change the origin, so the stored key
    // still applies to a same-origin draft.
    const slashVariant = await post<Record<string, any>>(
      srv.base,
      "/api/providers/LocalLLM/discover",
      { base_url: `${fake.baseUrl}///` },
    );
    assert.equal(slashVariant.status, 200);
    assert.equal(fake.requests.length, 3);
    assert.equal(fake.requests[2]?.authorization, "Bearer stored-secret");
    const pathVariant = await post<Record<string, any>>(
      srv.base,
      "/api/providers/LocalLLM/discover",
      { base_url: `${fake.baseUrl}/proxy` },
    );
    assert.equal(pathVariant.status, 200);
    assert.equal(fake.requests.length, 4);
    assert.equal(fake.requests[3]?.url, "/v1/proxy/models");
    assert.equal(fake.requests[3]?.authorization, "Bearer stored-secret");
    // Discovery is not Apply: settings are byte-identical and no key is echoed.
    assert.equal(fs.readFileSync(settingsPath, "utf-8"), settingsBefore);
    assert.ok(!JSON.stringify(discovered.body).includes("stored-secret"));
    const listed = (await get<Record<string, any>>(srv.base, "/api/providers")).body
      .providers as Array<Record<string, any>>;
    const provider = listed.find((entry) => entry.name === "LocalLLM");
    assert.deepEqual(provider?.models, ["manual-model"], "the catalog is never rewritten");
    assert.equal(provider?.base_url, fake.baseUrl);
    assert.equal(provider?.api_key_set, true);
  } finally {
    await fake.close();
    await srv.close();
  }
});

test("provider model discovery: a saved key never goes to a different endpoint origin", async () => {
  const srv = await startServer();
  const storedEndpoint = await startFakeModelsEndpoint();
  const otherEndpoint = await startFakeModelsEndpoint();
  try {
    await post(srv.base, "/api/providers", {
      name: "Mine",
      base_url: storedEndpoint.baseUrl,
      api_key: "stored-secret",
      models: ["keep-me"],
    });
    // Different URL + no typed key: a clear 400, and neither endpoint is
    // contacted — the saved secret cannot leak to another host.
    const refused = await post<Record<string, any>>(srv.base, "/api/providers/Mine/discover", {
      base_url: otherEndpoint.baseUrl,
    });
    assert.equal(refused.status, 400);
    assert.equal(
      refused.body.detail,
      "a typed API key is required when probing a different endpoint origin",
    );
    assert.equal(otherEndpoint.requests.length, 0, "the other endpoint is not contacted");
    assert.equal(storedEndpoint.requests.length, 0);
    assert.ok(!JSON.stringify(refused.body).includes("stored-secret"));
    // The draft catalog is untouched by the refusal.
    const listed = (await get<Record<string, any>>(srv.base, "/api/providers")).body
      .providers as Array<Record<string, any>>;
    assert.deepEqual(listed.find((entry) => entry.name === "Mine")?.models, ["keep-me"]);

    // The typed one-shot key path is unchanged: an explicit key may probe a
    // different URL, and only that endpoint is contacted.
    const typed = await post<Record<string, any>>(srv.base, "/api/providers/Mine/discover", {
      base_url: otherEndpoint.baseUrl,
      api_key: "typed-secret",
    });
    assert.equal(typed.status, 200);
    assert.deepEqual(typed.body.models, [
      { id: "model-a" },
      { id: "model-b", owned_by: "org" },
    ]);
    assert.equal(otherEndpoint.requests.length, 1);
    assert.equal(otherEndpoint.requests[0]?.authorization, "Bearer typed-secret");
    assert.equal(storedEndpoint.requests.length, 0);
    assert.ok(!JSON.stringify(typed.body).includes("typed-secret"));

    // A keyless preset has no stored/env secret to protect, so probing a
    // different origin stays unauthenticated instead of demanding a key.
    await post(srv.base, "/api/providers", {
      name: "Local",
      base_url: storedEndpoint.baseUrl,
      models: [],
    });
    const keyless = await post<Record<string, any>>(srv.base, "/api/providers/Local/discover", {
      base_url: otherEndpoint.baseUrl,
    });
    assert.equal(keyless.status, 200);
    assert.equal(otherEndpoint.requests.length, 2);
    assert.equal(otherEndpoint.requests[1]?.authorization, undefined);
  } finally {
    await storedEndpoint.close();
    await otherEndpoint.close();
    await srv.close();
  }
});

test("provider model discovery: draft URL and one-shot key are used, never stored or echoed", async () => {
  const srv = await startServer();
  const storedEndpoint = await startFakeModelsEndpoint();
  const draftEndpoint = await startFakeModelsEndpoint((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
    res.end(JSON.stringify({ models: ["draft-model"] }));
  });
  try {
    const created = await post<Record<string, any>>(srv.base, "/api/providers", {
      name: "Mine",
      base_url: storedEndpoint.baseUrl,
      api_key: "stored-secret",
      models: [],
    });
    assert.equal(created.status, 201);

    const discovered = await post<Record<string, any>>(srv.base, "/api/providers/Mine/discover", {
      base_url: draftEndpoint.baseUrl,
      api_key: "typed-secret",
      kind: "openai-compatible",
    });
    assert.equal(discovered.status, 200);
    assert.deepEqual(discovered.body.models, [{ id: "draft-model" }]);
    assert.equal(discovered.body.base_url, draftEndpoint.baseUrl);
    // The draft endpoint receives the typed one-shot key; the stored endpoint
    // is never contacted.
    assert.equal(draftEndpoint.requests.length, 1);
    assert.equal(draftEndpoint.requests[0]?.authorization, "Bearer typed-secret");
    assert.equal(storedEndpoint.requests.length, 0);
    // Neither the response nor the persisted settings file contains the key.
    assert.ok(!JSON.stringify(discovered.body).includes("typed-secret"));
    const settingsPath = path.join(srv.dir, "settings.json");
    assert.ok(!fs.readFileSync(settingsPath, "utf-8").includes("typed-secret"));
    const listed = (await get<Record<string, any>>(srv.base, "/api/providers")).body
      .providers as Array<Record<string, any>>;
    const provider = listed.find((entry) => entry.name === "Mine");
    assert.equal(provider?.base_url, storedEndpoint.baseUrl, "the stored URL is unchanged");
    assert.equal(provider?.api_key_set, true);
    assert.deepEqual(provider?.models, []);
  } finally {
    await storedEndpoint.close();
    await draftEndpoint.close();
    await srv.close();
  }
});

test("provider model discovery: an empty answer is valid and leaves the catalog untouched", async () => {
  const srv = await startServer();
  const empty = await startFakeModelsEndpoint((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
    res.end(JSON.stringify({ data: [] }));
  });
  try {
    await post(srv.base, "/api/providers", {
      name: "Empty",
      base_url: empty.baseUrl,
      models: ["keep-me"],
    });
    const discovered = await post<Record<string, any>>(srv.base, "/api/providers/Empty/discover");
    assert.equal(discovered.status, 200);
    assert.deepEqual(discovered.body.models, []);
    assert.equal(discovered.body.base_url, empty.baseUrl);
    // An empty result must never erase the saved catalog (the client decides).
    const listed = (await get<Record<string, any>>(srv.base, "/api/providers")).body
      .providers as Array<Record<string, any>>;
    const provider = listed.find((entry) => entry.name === "Empty");
    assert.deepEqual(provider?.models, ["keep-me"]);
  } finally {
    await empty.close();
    await srv.close();
  }
});

test("provider model discovery: unsupported wire kinds are an honest 400", async () => {
  const srv = await startServer();
  try {
    // Built-in seed with a native wire family: no model listing exists, so
    // probing is refused BEFORE any request is attempted. (The gemini seed
    // speaks the Google listing now — covered by the google tests below on a
    // loopback endpoint, never the real API.)
    for (const [name, kind] of [["anthropic", "anthropic"]] as const) {
      const res = await post<Record<string, any>>(srv.base, `/api/providers/${name}/discover`);
      assert.equal(res.status, 400);
      assert.match(String(res.body.detail), /not supported/);
      assert.match(String(res.body.detail), new RegExp(kind));
      assert.match(String(res.body.detail), /openai-compatible\|anthropic\|google/);
    }
    // A draft kind override is checked the same way, even on an OpenAI kind.
    const viaDraft = await post<Record<string, any>>(srv.base, "/api/providers/lmstudio/discover", {
      kind: "anthropic",
    });
    assert.equal(viaDraft.status, 400);
    assert.match(String(viaDraft.body.detail), /not supported for the anthropic provider kind/);
    // An unknown kind value is rejected with the accepted values.
    const unknown = await post<Record<string, any>>(srv.base, "/api/providers/lmstudio/discover", {
      kind: "wat",
    });
    assert.equal(unknown.status, 400);
    assert.match(String(unknown.body.detail), /unknown provider kind: wat/);
    assert.match(String(unknown.body.detail), /openai-compatible\|anthropic\|google/);
  } finally {
    await srv.close();
  }
});

test("provider model discovery: unknown provider 404 and invalid bodies 400", async () => {
  const srv = await startServer();
  try {
    const unknown = await post<Record<string, any>>(srv.base, "/api/providers/Ghost/discover");
    assert.equal(unknown.status, 404);
    assert.deepEqual(unknown.body, { detail: "not found" });

    const typedKey = await post<Record<string, any>>(srv.base, "/api/providers/lmstudio/discover", {
      api_key: 42,
    });
    assert.equal(typedKey.status, 400);
    assert.deepEqual(typedKey.body, { detail: "invalid request body" });

    const kindType = await post<Record<string, any>>(srv.base, "/api/providers/lmstudio/discover", {
      kind: ["anthropic"],
    });
    assert.equal(kindType.status, 400);
    assert.deepEqual(kindType.body, { detail: "invalid request body" });

    const emptyUrl = await post<Record<string, any>>(srv.base, "/api/providers/lmstudio/discover", {
      base_url: "   ",
    });
    assert.equal(emptyUrl.status, 400);
    assert.match(String(emptyUrl.body.detail), /base_url must not be empty/);

    const scheme = await post<Record<string, any>>(srv.base, "/api/providers/lmstudio/discover", {
      base_url: "localhost:1234/v1",
    });
    assert.equal(scheme.status, 400);
    assert.match(String(scheme.body.detail), /must use http or https/);

    // Non-object JSON bodies are the generic 400 (readBody contract).
    const arrayBody = await post<Record<string, any>>(srv.base, "/api/providers/lmstudio/discover", []);
    assert.equal(arrayBody.status, 400);
    assert.deepEqual(arrayBody.body, { detail: "invalid request body" });
  } finally {
    await srv.close();
  }
});

test("provider model discovery: upstream failures are a clean 502 with no key material", async () => {
  const srv = await startServer();
  try {
    const http500 = await startFakeModelsEndpoint((_req, res) => {
      res.writeHead(500, { "Content-Type": "text/plain", Connection: "close" });
      res.end("boom");
    });
    try {
      await post(srv.base, "/api/providers", {
        name: "Failing",
        base_url: http500.baseUrl,
        api_key: "stored-secret",
      });
      const failed = await post<Record<string, any>>(srv.base, "/api/providers/Failing/discover", {
        api_key: "typed-secret",
      });
      assert.equal(failed.status, 502);
      assert.match(String(failed.body.detail), /model discovery failed/);
      assert.match(String(failed.body.detail), /HTTP 500/);
      assert.ok(!JSON.stringify(failed.body).includes("typed-secret"));
      assert.ok(!JSON.stringify(failed.body).includes("stored-secret"));
    } finally {
      await http500.close();
    }

    const notJson = await startFakeModelsEndpoint((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain", Connection: "close" });
      res.end("definitely not json");
    });
    try {
      const bad = await post<Record<string, any>>(srv.base, "/api/providers/Failing/discover", {
        base_url: notJson.baseUrl,
        // a different endpoint needs an explicit one-shot key (saved-key guard)
        api_key: "typed-secret",
      });
      assert.equal(bad.status, 502);
      assert.match(String(bad.body.detail), /not JSON/);
    } finally {
      await notJson.close();
    }

    const unexpectedShape = await startFakeModelsEndpoint((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
      res.end(JSON.stringify({ unexpected: true }));
    });
    try {
      const bad = await post<Record<string, any>>(srv.base, "/api/providers/Failing/discover", {
        base_url: unexpectedShape.baseUrl,
        // a different endpoint needs an explicit one-shot key (saved-key guard)
        api_key: "typed-secret",
      });
      assert.equal(bad.status, 502);
      assert.match(String(bad.body.detail), /expected an array/);
    } finally {
      await unexpectedShape.close();
    }

    // A refused connection is an upstream failure too, not a 500.
    const gone = await startFakeModelsEndpoint();
    const goneUrl = gone.baseUrl;
    await gone.close();
    const unreachable = await post<Record<string, any>>(
      srv.base,
      "/api/providers/Failing/discover",
      // a different endpoint needs an explicit one-shot key (saved-key guard)
      { base_url: goneUrl, api_key: "typed-secret" },
    );
    assert.equal(unreachable.status, 502);
    assert.match(String(unreachable.body.detail), /cannot reach/);
  } finally {
    await srv.close();
  }
});

test("provider model discovery: a seed URL edit binds only its replacement key", async () => {
  const srv = await startServer();
  const fake = await startFakeModelsEndpoint();
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "env-openai-secret";
  try {
    // Moving a seed to another origin invalidates its env credential; the
    // replacement key is bound to the new URL and used by same-endpoint discovery.
    const customized = await api<Record<string, any>>(srv.base, "PUT", "/api/providers/openai", {
      base_url: fake.baseUrl,
      api_key: "replacement-openai-secret",
    });
    assert.equal(customized.status, 200);
    assert.equal(customized.body.provider.api_key_set, true);
    const discovered = await post<Record<string, any>>(srv.base, "/api/providers/OpenAI/discover");
    assert.equal(discovered.status, 200);
    assert.equal(fake.requests.length, 1);
    assert.equal(fake.requests[0]?.authorization, "Bearer replacement-openai-secret");
    assert.ok(!JSON.stringify(discovered.body).includes("replacement-openai-secret"));
    assert.ok(!JSON.stringify(discovered.body).includes("env-openai-secret"));
    const settingsPath = path.join(srv.dir, "settings.json");
    assert.ok(!fs.readFileSync(settingsPath, "utf-8").includes("replacement-openai-secret"));
    assert.ok(!fs.readFileSync(settingsPath, "utf-8").includes("env-openai-secret"));
  } finally {
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
    await fake.close();
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// Name-agnostic draft discovery (`POST /api/providers/discover`, the Add card)
// ---------------------------------------------------------------------------

test("draft model discovery: keyless probe works with a keyed preset and persists nothing", async () => {
  const srv = await startServer();
  const storedEndpoint = await startFakeModelsEndpoint();
  const draftEndpoint = await startFakeModelsEndpoint();
  try {
    // A keyed preset exists (the old anchor flow would have demanded a typed
    // key here); the draft route never consults it.
    await post(srv.base, "/api/providers", {
      name: "Keyed",
      base_url: storedEndpoint.baseUrl,
      api_key: "stored-secret",
      models: ["keep-me"],
    });
    const settingsPath = path.join(srv.dir, "settings.json");
    const settingsBefore = fs.readFileSync(settingsPath, "utf-8");

    const discovered = await post<Record<string, any>>(srv.base, "/api/providers/discover", {
      base_url: draftEndpoint.baseUrl,
      kind: "openai-compatible",
    });
    assert.equal(discovered.status, 200);
    assert.deepEqual(discovered.body.models, [
      { id: "model-a" },
      { id: "model-b", owned_by: "org" },
    ]);
    assert.equal(discovered.body.base_url, draftEndpoint.baseUrl);
    assert.equal(discovered.body.kind, "openai-compatible");
    // The draft endpoint is probed UNAUTHENTICATED; the keyed preset's own
    // endpoint is never contacted.
    assert.equal(draftEndpoint.requests.length, 1);
    assert.equal(draftEndpoint.requests[0]?.url, "/v1/models");
    assert.equal(draftEndpoint.requests[0]?.authorization, undefined);
    assert.equal(storedEndpoint.requests.length, 0);
    // Nothing is written and nothing secret is echoed.
    assert.equal(fs.readFileSync(settingsPath, "utf-8"), settingsBefore);
    assert.ok(!JSON.stringify(discovered.body).includes("stored-secret"));
    const listed = (await get<Record<string, any>>(srv.base, "/api/providers")).body
      .providers as Array<Record<string, any>>;
    assert.deepEqual(
      listed.find((entry) => entry.name === "Keyed")?.models,
      ["keep-me"],
      "the stored catalog is never rewritten",
    );
  } finally {
    await storedEndpoint.close();
    await draftEndpoint.close();
    await srv.close();
  }
});

test("draft model discovery: the typed key goes only to the draft URL, never stored or echoed", async () => {
  const srv = await startServer();
  const storedEndpoint = await startFakeModelsEndpoint();
  const draftEndpoint = await startFakeModelsEndpoint();
  try {
    await post(srv.base, "/api/providers", {
      name: "Keyed",
      base_url: storedEndpoint.baseUrl,
      api_key: "stored-secret",
      models: [],
    });
    const discovered = await post<Record<string, any>>(srv.base, "/api/providers/discover", {
      base_url: draftEndpoint.baseUrl,
      api_key: "typed-secret",
    });
    assert.equal(discovered.status, 200);
    assert.equal(draftEndpoint.requests.length, 1);
    assert.equal(draftEndpoint.requests[0]?.authorization, "Bearer typed-secret");
    assert.equal(storedEndpoint.requests.length, 0, "only the draft URL is contacted");
    assert.ok(!JSON.stringify(discovered.body).includes("typed-secret"));
    assert.ok(!JSON.stringify(discovered.body).includes("stored-secret"));
    const settingsPath = path.join(srv.dir, "settings.json");
    const onDisk = fs.readFileSync(settingsPath, "utf-8");
    assert.ok(!onDisk.includes("typed-secret"), "the one-shot key is never persisted");
    // The keyed preset is untouched: still keyed, still on its own endpoint.
    const listed = (await get<Record<string, any>>(srv.base, "/api/providers")).body
      .providers as Array<Record<string, any>>;
    const keyed = listed.find((entry) => entry.name === "Keyed");
    assert.equal(keyed?.api_key_set, true);
    assert.equal(keyed?.base_url, storedEndpoint.baseUrl);
  } finally {
    await storedEndpoint.close();
    await draftEndpoint.close();
    await srv.close();
  }
});

test("draft model discovery: no stored or env-backed credential is ever resolved", async () => {
  const srv = await startServer();
  const fake = await startFakeModelsEndpoint();
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "env-openai-secret";
  try {
    // The env-backed seed exists but is never customized: the draft route
    // must not resolve its credential and must not demand one either.
    const discovered = await post<Record<string, any>>(srv.base, "/api/providers/discover", {
      base_url: fake.baseUrl,
    });
    assert.equal(discovered.status, 200);
    assert.equal(fake.requests.length, 1);
    assert.equal(
      fake.requests[0]?.authorization,
      undefined,
      "the env-backed seed key is never attached",
    );
    assert.ok(!JSON.stringify(discovered.body).includes("env-openai-secret"));
    // And the route works with no stored/custom presets at all (fresh server,
    // nothing persisted): no preset lookup happens, seeded or not.
    const settingsPath = path.join(srv.dir, "settings.json");
    assert.ok(!fs.existsSync(settingsPath), "no settings file is created by a probe");
  } finally {
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
    await fake.close();
    await srv.close();
  }
});

test("draft model discovery: invalid input and unsupported kinds are honest 400s", async () => {
  const srv = await startServer();
  const fake = await startFakeModelsEndpoint();
  try {
    const missing = await post<Record<string, any>>(srv.base, "/api/providers/discover", {});
    assert.equal(missing.status, 400);
    assert.match(String(missing.body.detail), /base_url must not be empty/);

    const blank = await post<Record<string, any>>(srv.base, "/api/providers/discover", {
      base_url: "   ",
    });
    assert.equal(blank.status, 400);
    assert.match(String(blank.body.detail), /base_url must not be empty/);

    const scheme = await post<Record<string, any>>(srv.base, "/api/providers/discover", {
      base_url: "localhost:1234/v1",
    });
    assert.equal(scheme.status, 400);
    assert.match(String(scheme.body.detail), /must use http or https/);

    for (const kind of ["anthropic"]) {
      const res = await post<Record<string, any>>(srv.base, "/api/providers/discover", {
        base_url: fake.baseUrl,
        kind,
      });
      assert.equal(res.status, 400);
      assert.match(String(res.body.detail), new RegExp(`not supported for the ${kind}`));
      assert.match(String(res.body.detail), /openai-compatible\|anthropic\|google/);
    }

    const unknown = await post<Record<string, any>>(srv.base, "/api/providers/discover", {
      base_url: fake.baseUrl,
      kind: "wat",
    });
    assert.equal(unknown.status, 400);
    assert.match(String(unknown.body.detail), /unknown provider kind: wat/);

    const keyType = await post<Record<string, any>>(srv.base, "/api/providers/discover", {
      base_url: fake.baseUrl,
      api_key: 42,
    });
    assert.equal(keyType.status, 400);
    assert.deepEqual(keyType.body, { detail: "invalid request body" });

    const arrayBody = await post<Record<string, any>>(srv.base, "/api/providers/discover", []);
    assert.equal(arrayBody.status, 400);
    assert.deepEqual(arrayBody.body, { detail: "invalid request body" });

    // Nothing was probed for any refused request.
    assert.equal(fake.requests.length, 0);
  } finally {
    await fake.close();
    await srv.close();
  }
});

test("draft model discovery: an empty answer is valid and an upstream failure is a clean 502", async () => {
  const srv = await startServer();
  const empty = await startFakeModelsEndpoint((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
    res.end(JSON.stringify({ data: [] }));
  });
  try {
    const discovered = await post<Record<string, any>>(srv.base, "/api/providers/discover", {
      base_url: empty.baseUrl,
      api_key: "typed-secret",
    });
    assert.equal(discovered.status, 200);
    assert.deepEqual(discovered.body.models, []);
  } finally {
    await empty.close();
  }

  const http500 = await startFakeModelsEndpoint((_req, res) => {
    res.writeHead(500, { "Content-Type": "text/plain", Connection: "close" });
    res.end("boom");
  });
  try {
    const failed = await post<Record<string, any>>(srv.base, "/api/providers/discover", {
      base_url: http500.baseUrl,
      api_key: "typed-secret",
    });
    assert.equal(failed.status, 502);
    assert.match(String(failed.body.detail), /model discovery failed/);
    assert.match(String(failed.body.detail), /HTTP 500/);
    assert.ok(!JSON.stringify(failed.body).includes("typed-secret"));
  } finally {
    await http500.close();
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// Google/Gemini model discovery (`kind: google` on both discovery routes)
// ---------------------------------------------------------------------------

interface FakeGoogleEndpoint {
  baseUrl: string;
  requests: Array<{ url: string; googKey: string | undefined; authorization: string | undefined }>;
  close(): Promise<void>;
}

/**
 * Hermetic Gemini `GET /v1beta/models` endpoint on a loopback port. Serves
 * the queued `{models, nextPageToken}` pages in order (the last one repeats)
 * and records the URL plus both credential headers per request.
 */
async function startFakeGoogleEndpoint(
  ...pages: unknown[]
): Promise<FakeGoogleEndpoint> {
  const queue = pages.flatMap((page) => (Array.isArray(page) ? page : [page]));
  const requests: FakeGoogleEndpoint["requests"] = [];
  let seen = 0;
  const server = http.createServer((req, res) => {
    requests.push({
      url: req.url ?? "",
      googKey: req.headers["x-goog-api-key"] as string | undefined,
      authorization: req.headers.authorization,
    });
    const page = queue[Math.min(seen, queue.length - 1)];
    seen += 1;
    res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
    res.end(JSON.stringify(page ?? { models: [] }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

test("google model discovery (edit route): v1beta listing, stored key as x-goog-api-key, no Bearer, prefix stripped", async () => {
  const srv = await startServer();
  const fake = await startFakeGoogleEndpoint({
    models: [{ name: "models/gemini-2.5-pro" }, { name: "models/gemini-2.0-flash" }],
  });
  try {
    await post(srv.base, "/api/providers", {
      name: "Gem",
      base_url: fake.baseUrl,
      api_key: "stored-goog",
      kind: "google",
      models: ["keep-me"],
    });
    const settingsPath = path.join(srv.dir, "settings.json");
    const settingsBefore = fs.readFileSync(settingsPath, "utf-8");

    const discovered = await post<Record<string, any>>(srv.base, "/api/providers/Gem/discover");
    assert.equal(discovered.status, 200);
    assert.deepEqual(discovered.body.models, [{ id: "gemini-2.5-pro" }, { id: "gemini-2.0-flash" }]);
    assert.equal(discovered.body.base_url, fake.baseUrl);
    assert.equal(discovered.body.kind, "google");
    // Gemini auth: x-goog-api-key header, never an Authorization Bearer,
    // never a key= query parameter.
    assert.equal(fake.requests.length, 1);
    assert.match(fake.requests[0]?.url ?? "", /^\/v1beta\/models\?pageSize=\d+/);
    assert.equal(fake.requests[0]?.googKey, "stored-goog");
    assert.equal(fake.requests[0]?.authorization, undefined);
    assert.ok(!fake.requests[0]?.url.includes("stored-goog"), "the key never rides in the URL");
    // Nothing written, nothing echoed.
    assert.equal(fs.readFileSync(settingsPath, "utf-8"), settingsBefore);
    assert.ok(!JSON.stringify(discovered.body).includes("stored-goog"));
  } finally {
    await fake.close();
    await srv.close();
  }
});

test("google model discovery (edit route): the stored-key same-origin guard still applies", async () => {
  const srv = await startServer();
  const own = await startFakeGoogleEndpoint({ models: [{ name: "models/own" }] });
  const other = await startFakeGoogleEndpoint({ models: [{ name: "models/other" }] });
  try {
    await post(srv.base, "/api/providers", {
      name: "Gem",
      base_url: own.baseUrl,
      api_key: "stored-goog",
      kind: "google",
    });
    // Different URL + no typed key: refused before any request, same as the
    // OpenAI-compatible guard.
    const refused = await post<Record<string, any>>(srv.base, "/api/providers/Gem/discover", {
      base_url: other.baseUrl,
    });
    assert.equal(refused.status, 400);
    assert.match(String(refused.body.detail), /a typed API key is required/);
    assert.equal(own.requests.length, 0);
    assert.equal(other.requests.length, 0);
    // The typed one-shot key probes the draft URL as x-goog-api-key.
    const typed = await post<Record<string, any>>(srv.base, "/api/providers/Gem/discover", {
      base_url: other.baseUrl,
      api_key: "typed-goog",
    });
    assert.equal(typed.status, 200);
    assert.deepEqual(typed.body.models, [{ id: "other" }]);
    assert.equal(other.requests.length, 1);
    assert.equal(other.requests[0]?.googKey, "typed-goog");
    assert.equal(other.requests[0]?.authorization, undefined);
    assert.equal(own.requests.length, 0);
    assert.ok(!JSON.stringify(typed.body).includes("typed-goog"));
  } finally {
    await own.close();
    await other.close();
    await srv.close();
  }
});

test("google model discovery (draft route): typed key only to the draft URL, keyless works with keyed presets", async () => {
  const srv = await startServer();
  const keyed = await startFakeGoogleEndpoint({ models: [{ name: "models/keyed" }] });
  const draft = await startFakeGoogleEndpoint({ models: [{ name: "models/draft" }] });
  try {
    // A keyed google preset exists; the name-agnostic route must not resolve
    // or demand its credential.
    await post(srv.base, "/api/providers", {
      name: "Gem",
      base_url: keyed.baseUrl,
      api_key: "stored-goog",
      kind: "google",
    });
    const settingsPath = path.join(srv.dir, "settings.json");
    const settingsBefore = fs.readFileSync(settingsPath, "utf-8");

    const withKey = await post<Record<string, any>>(srv.base, "/api/providers/discover", {
      base_url: draft.baseUrl,
      kind: "google",
      api_key: "typed-goog",
    });
    assert.equal(withKey.status, 200);
    assert.deepEqual(withKey.body.models, [{ id: "draft" }]);
    assert.equal(draft.requests.length, 1);
    assert.equal(draft.requests[0]?.googKey, "typed-goog");
    assert.equal(draft.requests[0]?.authorization, undefined);
    assert.match(draft.requests[0]?.url ?? "", /^\/v1beta\/models\?/);

    const keyless = await post<Record<string, any>>(srv.base, "/api/providers/discover", {
      base_url: draft.baseUrl,
      kind: "google",
    });
    assert.equal(keyless.status, 200);
    assert.equal(draft.requests.length, 2);
    assert.equal(draft.requests[1]?.googKey, undefined, "no credential is invented keyless");
    assert.equal(draft.requests[1]?.authorization, undefined);
    // The keyed preset's endpoint is never contacted; nothing is written.
    assert.equal(keyed.requests.length, 0);
    assert.equal(fs.readFileSync(settingsPath, "utf-8"), settingsBefore);
  } finally {
    await keyed.close();
    await draft.close();
    await srv.close();
  }
});

test("google model discovery: nextPageToken pages are combined into one list", async () => {
  const srv = await startServer();
  const fake = await startFakeGoogleEndpoint(
    { models: [{ name: "models/a" }], nextPageToken: "tok-2" },
    { models: [{ name: "models/b" }] },
  );
  try {
    const discovered = await post<Record<string, any>>(srv.base, "/api/providers/discover", {
      base_url: fake.baseUrl,
      kind: "google",
      api_key: "typed-goog",
    });
    assert.equal(discovered.status, 200);
    assert.deepEqual(discovered.body.models, [{ id: "a" }, { id: "b" }]);
    assert.equal(fake.requests.length, 2);
    assert.ok(!fake.requests[0]?.url.includes("pageToken"));
    assert.match(fake.requests[1]?.url ?? "", /pageToken=tok-2/);
  } finally {
    await fake.close();
    await srv.close();
  }
});

test("google model discovery: upstream failures are a clean 502 without key material", async () => {
  const srv = await startServer();
  const failing = await new Promise<FakeGoogleEndpoint>((resolve, reject) => {
    const requests: FakeGoogleEndpoint["requests"] = [];
    const server = http.createServer((req, res) => {
      requests.push({
        url: req.url ?? "",
        googKey: req.headers["x-goog-api-key"] as string | undefined,
        authorization: req.headers.authorization,
      });
      res.writeHead(500, { "Content-Type": "text/plain", Connection: "close" });
      res.end("boom");
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        requests,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
  try {
    const failed = await post<Record<string, any>>(srv.base, "/api/providers/discover", {
      base_url: failing.baseUrl,
      kind: "google",
      api_key: "typed-goog",
    });
    assert.equal(failed.status, 502);
    assert.match(String(failed.body.detail), /model discovery failed/);
    assert.match(String(failed.body.detail), /HTTP 500/);
    assert.ok(!JSON.stringify(failed.body).includes("typed-goog"));
    assert.equal(failing.requests[0]?.googKey, "typed-goog");
    assert.equal(failing.requests[0]?.authorization, undefined);
  } finally {
    await failing.close();
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// Misc contract endpoints
// ---------------------------------------------------------------------------

test("plugins endpoint lists default-dir plugins via metadata-only discovery", async () => {
  // The default plugins dir is the repo-root plugins/ (python
  // default_plugins_dir parity), which ships the notes example. With strict
  // opt-in, that unselected module is listed but never imported.
  const srv = await startServer();
  try {
    const res = await get<{
      plugins: Array<{
        name: string;
        description: string;
        roles: string[];
        kind: string;
        file: string;
      }>;
      errors: Array<{ plugin: string; error: string }>;
    }>(srv.base, "/api/plugins");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.errors, []);
    const notes = res.body.plugins.find((p) => p.name === "notes");
    assert.ok(notes, "notes plugin is discovered");
    assert.equal(notes.kind, "code");
    assert.ok(notes.file.length > 0, "metadata-only entry has a file path");
    assert.equal(notes.description, "");
    assert.deepEqual(notes.roles, []);
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// /api/health (additive, read-only)
// ---------------------------------------------------------------------------

test("GET /api/health returns 200 shape and types", async () => {
  const srv = await startServer();
  try {
    const res = await get<Record<string, any>>(srv.base, "/api/health");
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.name, "two-brothers");
    const expectedVersion = JSON.parse(
      fs.readFileSync(new URL("../package.json", import.meta.url), "utf-8"),
    ).version as string;
    assert.equal(res.body.version, expectedVersion);
    assert.equal(typeof res.body.started_at, "string");
    assert.ok(!Number.isNaN(Date.parse(res.body.started_at)), "started_at is ISO-8601");
    assert.equal(typeof res.body.uptime_s, "number");
    assert.ok(Number.isInteger(res.body.uptime_s));
    assert.ok(res.body.uptime_s >= 0);
    assert.deepEqual(Object.keys(res.body.runs).sort(), ["active", "queued"]);
    assert.equal(typeof res.body.runs.active, "number");
    assert.equal(typeof res.body.runs.queued, "number");
    assert.ok(Number.isInteger(res.body.runs.active) && res.body.runs.active >= 0);
    assert.ok(Number.isInteger(res.body.runs.queued) && res.body.runs.queued >= 0);
    assert.ok(["none", "live", "stale"].includes(res.body.writer_lock.status));
    const body = JSON.stringify(res.body);
    assert.equal(/[A-Za-z]:[\\/]/.test(body), false, "no Windows absolute path");
    assert.equal(/\/(Users|home|var|tmp|private)\//.test(body), false, "no Unix absolute path");
    for (const key of ["api_key", "apikey", "secret", "password", "token"]) {
      assert.equal(key in res.body, false, `no ${key} field`);
    }
  } finally {
    await srv.close();
  }
});

test("GET /api/health reports run counts (active=running+waiting, queued)", async () => {
  const srv = await startServer({
    workers: 1,
    providerOverrides: {
      junior: new MockProvider([
        { tool: "workspace_write_file", args: { path: "health.txt", content: "ok" } },
        {
          text: JSON.stringify({
            result: "written",
            artifacts: ["health.txt"],
            confidence: 0.8,
          }),
        },
      ]),
    },
  });
  const wsDir = tmpdir("tb-health-runs-");
  try {
    const ws = await post<Record<string, any>>(srv.base, "/api/workspaces", {
      path: wsDir.root,
      name: "health-runs",
    });
    const first = await startApprovalRun(srv, ws.body.id, "health-runs");
    await awaitApproval(srv, first);
    // The first run is parked waiting (counted as active). With workers=1 it
    // holds the only slot, so the second stays queued.
    const second = await post<Record<string, any>>(srv.base, "/api/runs", {
      task: "queued behind the parked run",
      mode: "consult",
      provider: "mock",
      workspace_id: ws.body.id,
      session: "health-runs-queued",
    });
    assert.equal(second.status, 202);
    assert.equal(second.body.status, "queued");

    const health = await get<Record<string, any>>(srv.base, "/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.body.runs.active, 1);
    assert.equal(health.body.runs.queued, 1);
  } finally {
    // Best-effort cleanup: stopping cancels queued runs and resolves parked
    // approvals as deny so the worker unwinds before close.
    for (const id of srv.handle.state.runs.list().map((r) => String((r as any).run_id))) {
      try { srv.handle.state.runs.stop(id); } catch { /* best effort */ }
    }
    await srv.close();
    wsDir.cleanup();
  }
});

test("GET /api/health reports writer_lock none/live/stale and leaves lock file unchanged", async () => {
  const srv = await startServer();
  try {
    const lockPath = path.join(srv.dir, ".writer.json");

    // none: no lock file
    try { fs.rmSync(lockPath); } catch { /* absent */ }
    let res = await get<Record<string, any>>(srv.base, "/api/health");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.writer_lock, { status: "none" });

    // live: lock owned by this process
    const liveLock = {
      owner: "test-live",
      pid: process.pid,
      created: new Date().toISOString(),
      nonce: "live-nonce",
    };
    fs.writeFileSync(lockPath, JSON.stringify(liveLock));
    const liveBefore = fs.readFileSync(lockPath, "utf-8");
    res = await get<Record<string, any>>(srv.base, "/api/health");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.writer_lock, { status: "live", owner: "test-live" });
    assert.equal(fs.readFileSync(lockPath, "utf-8"), liveBefore);

    // stale: dead/absurd pid
    const staleLock = {
      owner: "test-stale",
      pid: 999999999,
      created: new Date().toISOString(),
      nonce: "stale-nonce",
    };
    fs.writeFileSync(lockPath, JSON.stringify(staleLock));
    const staleBefore = fs.readFileSync(lockPath, "utf-8");
    res = await get<Record<string, any>>(srv.base, "/api/health");
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.writer_lock, { status: "stale", owner: "test-stale" });
    assert.equal(fs.readFileSync(lockPath, "utf-8"), staleBefore);
  } finally {
    await srv.close();
  }
});

test("POST /api/health follows existing non-GET behavior", async () => {
  const srv = await startServer();
  try {
    const res = await post<Record<string, unknown>>(srv.base, "/api/health", {});
    assert.equal(res.status, 405);
    assert.deepEqual(res.body, { detail: "Method Not Allowed" });
  } finally {
    await srv.close();
  }
});

test("method mismatch answers 405", async () => {
  const srv = await startServer();
  try {
    const res = await fetch(`${srv.base}/api/sessions`, { method: "DELETE" });
    assert.equal(res.status, 405);
  } finally {
    await srv.close();
  }
});

test("unknown api route answers 404", async () => {
  const srv = await startServer();
  try {
    const res = await get<Record<string, unknown>>(srv.base, "/api/definitely-not-here");
    assert.equal(res.status, 404);
    assert.deepEqual(res.body, { detail: "Not Found" });
  } finally {
    await srv.close();
  }
});

test("static web/dist is served at / with an SPA fallback", async () => {
  const dist = tmpdir("tb-dist-");
  try {
    fs.mkdirSync(path.join(dist.root, "assets"));
    fs.writeFileSync(path.join(dist.root, "index.html"), '<div id="app">Two Brothers</div>');
    fs.writeFileSync(path.join(dist.root, "assets", "app.js"), "console.log(1)");

    const srv = await startServer({ webDist: dist.root });
    try {
      const index = await fetch(`${srv.base}/`);
      assert.equal(index.status, 200);
      assert.match(await index.text(), /<div id="app">Two Brothers<\/div>/);

      const asset = await fetch(`${srv.base}/assets/app.js`);
      assert.equal(asset.status, 200);
      assert.match(await asset.text(), /console\.log/);

      const spa = await fetch(`${srv.base}/some/client/route`);
      assert.equal(spa.status, 200);
      assert.match(await spa.text(), /<div id="app">/);

      const missingAsset = await fetch(`${srv.base}/assets/missing.js`);
      assert.equal(missingAsset.status, 404);
    } finally {
      await srv.close();
    }
  } finally {
    dist.cleanup();
  }
});

test("static HEAD answers the GET status and headers with no body", async () => {
  const dist = tmpdir("tb-dist-head-");
  const indexBody = '<div id="app">Two Brothers</div>';
  const assetBody = "console.log(1)";
  try {
    fs.mkdirSync(path.join(dist.root, "assets"));
    fs.writeFileSync(path.join(dist.root, "index.html"), indexBody);
    fs.writeFileSync(path.join(dist.root, "assets", "app.js"), assetBody);

    const srv = await startServer({ webDist: dist.root });
    try {
      // `/` (index.html): same status/type/length, empty body; GET unchanged.
      const indexGet = await fetch(`${srv.base}/`);
      const indexHead = await fetch(`${srv.base}/`, { method: "HEAD" });
      assert.equal(indexGet.status, 200);
      assert.equal(indexHead.status, 200);
      assert.equal(await indexGet.text(), indexBody);
      assert.equal(indexHead.headers.get("content-type"), indexGet.headers.get("content-type"));
      assert.equal(indexHead.headers.get("content-length"), indexGet.headers.get("content-length"));
      assert.equal(indexHead.headers.get("content-length"), String(Buffer.byteLength(indexBody)));
      assert.equal(await indexHead.text(), "");

      // `/assets/*` (real file): same status/type/length, empty body.
      const assetGet = await fetch(`${srv.base}/assets/app.js`);
      const assetHead = await fetch(`${srv.base}/assets/app.js`, { method: "HEAD" });
      assert.equal(assetGet.status, 200);
      assert.equal(assetHead.status, 200);
      assert.equal(await assetGet.text(), assetBody);
      assert.equal(assetHead.headers.get("content-type"), assetGet.headers.get("content-type"));
      assert.equal(assetHead.headers.get("content-type"), "text/javascript; charset=utf-8");
      assert.equal(assetHead.headers.get("content-length"), assetGet.headers.get("content-length"));
      assert.equal(assetHead.headers.get("content-length"), String(Buffer.byteLength(assetBody)));
      assert.equal(await assetHead.text(), "");

      // Unknown asset: the 404 parity is status/type without the JSON body.
      const missingGet = await fetch(`${srv.base}/assets/missing.js`);
      const missingHead = await fetch(`${srv.base}/assets/missing.js`, { method: "HEAD" });
      assert.equal(missingGet.status, 404);
      assert.equal(missingHead.status, 404);
      assert.equal(
        missingHead.headers.get("content-type"),
        missingGet.headers.get("content-type"),
      );
      assert.equal(missingHead.headers.get("content-type"), "application/json");
      assert.equal(await missingHead.text(), "");

      // SPA fallback applies to HEAD too (index.html headers, no body).
      const spaHead = await fetch(`${srv.base}/some/client/route`, { method: "HEAD" });
      assert.equal(spaHead.status, 200);
      assert.equal(spaHead.headers.get("content-type"), indexGet.headers.get("content-type"));
      assert.equal(spaHead.headers.get("content-length"), String(Buffer.byteLength(indexBody)));
      assert.equal(await spaHead.text(), "");
    } finally {
      await srv.close();
    }
  } finally {
    dist.cleanup();
  }
});

test("default web dist: packaged <package>/web wins, repo web/dist is the fallback", () => {
  const tmp = tmpdir("tb-webdist-");
  try {
    const packageDir = path.join(tmp.root, "nested", "harness");
    fs.mkdirSync(path.join(packageDir, "dist"), { recursive: true });
    const moduleUrl = pathToFileURL(path.join(packageDir, "dist", "server.js")).href;

    assert.equal(resolveDefaultWebDist(moduleUrl), null);

    // packageDir/../.. is tmp.root, so this is the repo-checkout layout.
    const repoDist = path.join(tmp.root, "web", "dist");
    fs.mkdirSync(repoDist, { recursive: true });
    fs.writeFileSync(path.join(repoDist, "index.html"), "repo build");
    assert.equal(resolveDefaultWebDist(moduleUrl), repoDist);

    const packaged = path.join(packageDir, "web");
    fs.mkdirSync(packaged, { recursive: true });
    fs.writeFileSync(path.join(packaged, "index.html"), "packaged build");
    assert.equal(resolveDefaultWebDist(moduleUrl), packaged);
  } finally {
    tmp.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Run list filtering
// ---------------------------------------------------------------------------

test("run list: ?session= filters, empty means all", async () => {
  const srv = await startServer();
  try {
    const a = await post<Record<string, any>>(srv.base, "/api/runs", { task: "task a", session: "sa" });
    const b = await post<Record<string, any>>(srv.base, "/api/runs", { task: "task b", session: "sb" });
    await waitTerminal(srv.base, a.body.run_id);
    await waitTerminal(srv.base, b.body.run_id);

    const all = (await get<Array<Record<string, unknown>>>(srv.base, "/api/runs")).body;
    assert.equal(all.length, 2);
    const filtered = (
      await get<Array<Record<string, unknown>>>(srv.base, `/api/runs?session=${a.body.session}`)
    ).body;
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].session, a.body.session);
    const empty = (await get<Array<Record<string, unknown>>>(srv.base, "/api/runs?session=")).body;
    assert.equal(empty.length, 2);
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// Approval policy (Wave 4, lane C): settings API + run seeding
// ---------------------------------------------------------------------------

test("settings: approval_policy defaults to ask and roundtrips across a restart", async () => {
  const tmp = tmpdir("tb-approval-policy-");
  try {
    const srv = await startServer({ sessionsDir: tmp.root });
    const initial = await get<Record<string, any>>(srv.base, "/api/settings");
    assert.equal(initial.status, 200);
    assert.deepEqual(initial.body.approval_policy, { mode: "ask", pinned: false });
    // reading never writes a settings file
    assert.equal(fs.existsSync(path.join(tmp.root, "settings.json")), false);

    const put = await api<Record<string, any>>(srv.base, "PUT", "/api/settings", {
      approval_policy: { mode: "readonly" },
    });
    assert.equal(put.status, 200);
    assert.deepEqual(put.body.approval_policy, { mode: "readonly", pinned: false });
    // the additive section rides the same PUT as the role settings
    assert.equal(put.body.senior.provider, null);
    const onDisk = JSON.parse(
      fs.readFileSync(path.join(tmp.root, "settings.json"), "utf-8"),
    ) as Record<string, unknown>;
    assert.deepEqual(onDisk.approval_policy, { mode: "readonly" });
    assert.ok(!JSON.stringify(onDisk).includes("secret"), "the policy section is secret-free");
    await srv.close();

    const restarted = await startServer({ sessionsDir: tmp.root });
    try {
      const after = await get<Record<string, any>>(restarted.base, "/api/settings");
      assert.deepEqual(after.body.approval_policy, { mode: "readonly", pinned: false });
    } finally {
      await restarted.close();
    }
  } finally {
    tmp.cleanup();
  }
});

test("settings: invalid approval_policy bodies are 400s and change nothing", async () => {
  const srv = await startServer();
  try {
    assert.equal(
      (await api(srv.base, "PUT", "/api/settings", { approval_policy: { mode: "edits" } })).status,
      200,
    );
    for (const bad of [
      { approval_policy: { mode: "auto" } },
      { approval_policy: { mode: "ASK" } },
      { approval_policy: { mode: 42 } },
      { approval_policy: { mode: "" } },
      { approval_policy: { mode: null } },
      { approval_policy: {} },
      { approval_policy: "readonly" },
      { approval_policy: null },
      { approval_policy: ["edits"] },
    ]) {
      const res = await api(srv.base, "PUT", "/api/settings", bad);
      assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(bad)}`);
    }
    // neither a bad body nor a body without the section changes the stored mode
    assert.equal(
      (await api(srv.base, "PUT", "/api/settings", { senior: { model: "m-model" } })).status,
      200,
    );
    const after = await get<Record<string, any>>(srv.base, "/api/settings");
    assert.deepEqual(after.body.approval_policy, { mode: "edits", pinned: false });
  } finally {
    await srv.close();
  }
});

test("readonly serve run: the workspace write is denied with no parked approval", async () => {
  const srv = await startServer({
    providerOverrides: { junior: new MockProvider(writeDeliverableScript()) },
  });
  const wsDir = tmpdir("tb-mode-readonly-");
  try {
    assert.equal(
      (await api(srv.base, "PUT", "/api/settings", { approval_policy: { mode: "readonly" } }))
        .status,
      200,
    );
    const ws = await post<Record<string, any>>(srv.base, "/api/workspaces", {
      path: wsDir.root,
      name: "mode-readonly",
    });
    const runId = await startApprovalRun(srv, ws.body.id, "mode-readonly-run");
    const events = await runUntilEnd(srv.base, runId);
    assert.equal(events.at(-1)?.type, "run_end");
    assert.equal(events.at(-1)?.status, "completed", "the run finishes, it never parks");
    assert.equal(
      events.filter((event) => event.type === "approval_requested").length,
      0,
      "readonly never asks the operator",
    );
    assert.equal(
      events.filter((event) => event.type === "run_status" && event.status === "waiting").length,
      0,
    );
    const completed = events
      .filter((event) => event.type === "tool_completed")
      .map((event) => [event.tool, event.status]);
    assert.ok(
      completed.some(([tool, status]) => tool === "workspace_write_file" && status === "denied"),
      `expected a denied write, got ${JSON.stringify(completed)}`,
    );
    assert.equal(fs.existsSync(path.join(wsDir.root, "hello.txt")), false);
  } finally {
    await srv.close();
    wsDir.cleanup();
  }
});

test("allow-all serve run: the workspace write proceeds without any approval", async () => {
  const srv = await startServer({
    providerOverrides: { junior: new MockProvider(writeDeliverableScript()) },
  });
  const wsDir = tmpdir("tb-mode-allow-all-");
  try {
    assert.equal(
      (await api(srv.base, "PUT", "/api/settings", { approval_policy: { mode: "allow-all" } }))
        .status,
      200,
    );
    const ws = await post<Record<string, any>>(srv.base, "/api/workspaces", {
      path: wsDir.root,
      name: "mode-allow-all",
    });
    const runId = await startApprovalRun(srv, ws.body.id, "mode-allow-all-run");
    const events = await runUntilEnd(srv.base, runId);
    assert.equal(events.at(-1)?.status, "completed");
    assert.equal(events.filter((event) => event.type === "approval_requested").length, 0);
    const completed = events
      .filter((event) => event.type === "tool_completed")
      .map((event) => [event.tool, event.status]);
    assert.ok(
      completed.some(([tool, status]) => tool === "workspace_write_file" && status === "ok"),
      `expected an ok write, got ${JSON.stringify(completed)}`,
    );
    assert.equal(fs.readFileSync(path.join(wsDir.root, "hello.txt"), "utf-8"), "hello content");
  } finally {
    await srv.close();
    wsDir.cleanup();
  }
});

test("default ask serve run still parks: an explicit ask policy keeps the operator in the loop", async () => {
  const srv = await startServer({
    providerOverrides: { junior: new MockProvider(writeDeliverableScript()) },
  });
  const wsDir = tmpdir("tb-mode-ask-");
  try {
    assert.equal(
      (await api(srv.base, "PUT", "/api/settings", { approval_policy: { mode: "ask" } })).status,
      200,
    );
    const ws = await post<Record<string, any>>(srv.base, "/api/workspaces", {
      path: wsDir.root,
      name: "mode-ask",
    });
    const runId = await startApprovalRun(srv, ws.body.id, "mode-ask-run");
    const { events, approval } = await awaitApproval(srv, runId);
    assert.equal(approval.action, "write");
    assert.equal(approval.target, "hello.txt");
    const answer = await api<Record<string, unknown>>(
      srv.base,
      "POST",
      `/api/runs/${runId}/approvals/${approval.approval_id}`,
      { allow: true },
    );
    assert.equal(answer.status, 200);
    const rest = await runUntilEnd(srv.base, runId, events.length);
    assert.equal(rest.at(-1)?.status, "completed");
    assert.equal(fs.readFileSync(path.join(wsDir.root, "hello.txt"), "utf-8"), "hello content");
  } finally {
    await srv.close();
    wsDir.cleanup();
  }
});

test("a pinned server approval mode wins over the persisted setting and is never persisted", async () => {
  // No flag/env reaches settings.json: the pin lives only in ServerOptions.
  const srv = await startServer({
    approvalPolicy: "readonly",
    providerOverrides: { junior: new MockProvider(writeDeliverableScript()) },
  });
  const wsDir = tmpdir("tb-mode-pinned-");
  try {
    const view = await get<Record<string, any>>(srv.base, "/api/settings");
    assert.deepEqual(view.body.approval_policy, { mode: "readonly", pinned: true });
    // An operator save is stored but cannot unpin the running server.
    const put = await api<Record<string, any>>(srv.base, "PUT", "/api/settings", {
      approval_policy: { mode: "allow-all" },
    });
    assert.equal(put.status, 200);
    assert.deepEqual(put.body.approval_policy, { mode: "readonly", pinned: true });
    const onDisk = JSON.parse(
      fs.readFileSync(path.join(srv.dir, "settings.json"), "utf-8"),
    ) as Record<string, unknown>;
    assert.deepEqual(onDisk.approval_policy, { mode: "allow-all" }, "the save is persisted");
    // ... and the pinned readonly still denies the write.
    const ws = await post<Record<string, any>>(srv.base, "/api/workspaces", {
      path: wsDir.root,
      name: "mode-pinned",
    });
    const runId = await startApprovalRun(srv, ws.body.id, "mode-pinned-run");
    const events = await runUntilEnd(srv.base, runId);
    assert.equal(events.at(-1)?.status, "completed");
    assert.equal(events.filter((event) => event.type === "approval_requested").length, 0);
    assert.equal(fs.existsSync(path.join(wsDir.root, "hello.txt")), false);
  } finally {
    await srv.close();
    wsDir.cleanup();
  }
});

test("serve spill retention is opt-in and prunes only files older than the configured days", async () => {
  const tmp = tmpdir("tb-srv-spill-retention-");
  try {
    const spillRoot = path.join(tmp.root, "spill");
    fs.mkdirSync(spillRoot, { recursive: true });
    const oldId = "a".repeat(32);
    const freshId = "b".repeat(32);
    const oldFile = path.join(spillRoot, `${oldId}.txt`);
    const freshFile = path.join(spillRoot, `${freshId}.txt`);
    fs.writeFileSync(oldFile, "old artifact");
    fs.writeFileSync(freshFile, "fresh artifact");
    const oldDate = new Date(Date.now() - 3 * 86_400_000);
    fs.utimesSync(oldFile, oldDate, oldDate);

    // Default off: a served process deletes nothing.
    const plain = createServer({
      sessionsDir: tmp.root,
      configFactory: mockConfig(),
      webDist: null,
    });
    await plain.listen("127.0.0.1", 0);
    await plain.close();
    assert.equal(fs.existsSync(oldFile), true, "no retention without the option");

    // Opt-in: the old file is removed after a successful bind, the fresh one
    // kept. A failed bind never prunes (the retention pass runs in listen()).
    const pruned = createServer({
      sessionsDir: tmp.root,
      configFactory: mockConfig(),
      webDist: null,
      spillRetentionDays: 1,
    });
    try {
      await pruned.listen("127.0.0.1", 0);
      assert.equal(fs.existsSync(oldFile), false, "old artifact pruned at startup");
      assert.equal(fs.existsSync(freshFile), true, "fresh artifact kept");
      assert.equal(fs.readFileSync(freshFile, "utf8"), "fresh artifact");
    } finally {
      await pruned.close();
    }

    // A failed bind must not run the destructive startup pass.
    const failingOld = path.join(spillRoot, `${"c".repeat(32)}.txt`);
    fs.writeFileSync(failingOld, "keep on failed bind");
    const oldDate2 = new Date(Date.now() - 3 * 86_400_000);
    fs.utimesSync(failingOld, oldDate2, oldDate2);
    const blocker = http.createServer(() => undefined);
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", () => resolve()));
    const port = (blocker.address() as AddressInfo).port;
    const failed = createServer({
      sessionsDir: tmp.root,
      configFactory: mockConfig(),
      webDist: null,
      spillRetentionDays: 1,
    });
    try {
      await assert.rejects(failed.listen("127.0.0.1", port));
    } finally {
      await failed.close();
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
    assert.equal(fs.existsSync(failingOld), true, "failed bind must not delete spill files");
  } finally {
    tmp.cleanup();
  }
});

// ---------------------------------------------------------------------------
// Auto-mode routing: the record keeps the REQUESTED mode, the additive
// route/route_reason fields carry the effective decision, SSE streams the
// auto_route event, and the sidecar-rebuilt record still reports the route.
// ---------------------------------------------------------------------------

/** A plain scripted senior: per-kind reply queues, strict-valid fallback. */
function routeScriptedSenior(scripts: Record<string, string[]>): Provider {
  const queues: Record<string, string[]> = Object.fromEntries(
    Object.entries(scripts).map(([kind, replies]) => [kind, [...replies]]),
  );
  const valid: Record<string, Record<string, unknown>> = {
    consult: { task: "t", ask: "a", expect: "proposal", deadline_hint: "today" },
    review: { verdict: "accept", notes: "", points: [] },
    decision: { decision: "D", rationale: "", confidence: 0.7, dissent: null, accepted_proposals: [] },
  };
  return {
    async chat(_messages: ChatMessage[], responseKind = "message") {
      const queue = queues[responseKind];
      if (queue !== undefined && queue.length > 0) return queue.shift()!;
      return JSON.stringify(valid[responseKind] ?? { text: "ok" });
    },
  };
}

const SOLO_ROUTE_REPLY = JSON.stringify({ route: "solo", reason: "the server can answer this alone" });

test("auto run: record keeps mode auto and adds route/route_reason; SSE carries auto_route", async () => {
  const srv = await startServer({
    providerOverrides: { senior: routeScriptedSenior({ route: [SOLO_ROUTE_REPLY] }) },
  });
  try {
    const started = await post<Record<string, any>>(srv.base, "/api/runs", {
      task: "auto solo over http",
      mode: "auto",
    });
    assert.equal(started.status, 202);
    const runId = String(started.body.run_id);
    const events = await runUntilEnd(srv.base, runId);
    const routeEvent = events.find((event) => event.type === "auto_route") as Record<string, any>;
    assert.ok(routeEvent !== undefined, "SSE carries the additive auto_route event");
    assert.equal(routeEvent.route, "solo");
    assert.equal(routeEvent.reason, "the server can answer this alone");
    assert.equal(routeEvent.requested, "auto");
    // The event precedes the marker envelope on the stream.
    const routeIndex = events.findIndex((event) => event.type === "auto_route");
    const markerIndex = events.findIndex(
      (event) =>
        event.type === "envelope" &&
        String((event.envelope as any)?.payload?.text ?? "").startsWith("[[AUTO ROUTE]]"),
    );
    assert.ok(markerIndex > routeIndex);
    assert.equal(events.at(-1)?.type, "run_end");

    const record = await waitTerminal(srv.base, runId);
    assert.equal(record.mode, "auto", "the record keeps the REQUESTED mode");
    assert.equal(record.route, "solo");
    assert.equal(record.route_reason, "the server can answer this alone");
    assert.equal(record.status, "completed");
    assert.equal((record.decision as any).decision, "D");
    // The listed records carry the same additive fields.
    const listed = await get<Array<Record<string, any>>>(
      srv.base,
      `/api/runs?session=${encodeURIComponent(String(record.session))}`,
    );
    const listedRun = listed.body.find((entry) => entry.run_id === runId);
    assert.equal(listedRun?.route, "solo");
    assert.equal(listedRun?.route_reason, "the server can answer this alone");
  } finally {
    await srv.close();
  }
});

test("auto run: mock provider fails closed to consult with the honest reason", async () => {
  const srv = await startServer();
  try {
    const started = await post<Record<string, any>>(srv.base, "/api/runs", {
      task: "auto mock demo",
      mode: "auto",
    });
    assert.equal(started.status, 202);
    const record = await waitTerminal(srv.base, started.body.run_id);
    assert.equal(record.status, "completed");
    assert.equal(record.mode, "auto");
    assert.equal(record.route, "consult");
    assert.equal(record.route_reason, "unstructured model reply for route");
    assert.ok((record.decision as any)?.decision, "the full consult cycle still decided");
  } finally {
    await srv.close();
  }
});

test("auto run: explicit consult/work records carry no route fields", async () => {
  const srv = await startServer();
  try {
    for (const mode of ["consult", "work"]) {
      const started = await post<Record<string, any>>(srv.base, "/api/runs", {
        task: `explicit ${mode}`,
        mode,
      });
      const record = await waitTerminal(srv.base, started.body.run_id);
      assert.equal(record.mode, mode);
      assert.equal("route" in record, false);
      assert.equal("route_reason" in record, false);
    }
  } finally {
    await srv.close();
  }
});

test("auto run: invalid mode stays 400 (solo is not a mode)", async () => {
  const srv = await startServer();
  try {
    const bad = await post<Record<string, any>>(srv.base, "/api/runs", {
      task: "bad mode",
      mode: "solo",
    });
    assert.equal(bad.status, 400);
  } finally {
    await srv.close();
  }
});

test("auto run: sidecar-rebuilt terminal record still reports the route", async () => {
  const tmp = tmpdir("tb-auto-rebuild-");
  const options: ServerOptions = {
    configFactory: mockConfig(),
    sessionsDir: tmp.root,
    webDist: null,
    providerOverrides: { senior: routeScriptedSenior({ route: [SOLO_ROUTE_REPLY] }) },
  };
  try {
    const first = createServer(options);
    const serverA = await first.listen("127.0.0.1", 0);
    const baseA = `http://127.0.0.1:${(serverA.address() as AddressInfo).port}`;
    await attachTestWorkspace(baseA);
    const started = await post<Record<string, any>>(baseA, "/api/runs", {
      task: "route survives restart",
      mode: "auto",
    });
    assert.equal(started.status, 202);
    const runId = String(started.body.run_id);
    const live = await waitTerminal(baseA, runId);
    assert.equal(live.route, "solo");
    await first.close();

    // Restart: a fresh server over the same sessions dir; the sidecar is all
    // that is left, and the rebuilt record derives route/route_reason from it.
    const second = createServer(options);
    const serverB = await second.listen("127.0.0.1", 0);
    const baseB = `http://127.0.0.1:${(serverB.address() as AddressInfo).port}`;
    try {
      const rebuilt = await get<Record<string, any>>(baseB, `/api/runs/${runId}`);
      assert.equal(rebuilt.status, 200);
      assert.equal(rebuilt.body.rebuilt, true);
      assert.equal(rebuilt.body.status, "completed");
      assert.equal(rebuilt.body.route, "solo");
      assert.equal(rebuilt.body.route_reason, "the server can answer this alone");
      // The requested mode is not an event field; it stays blank on rebuild.
      assert.equal(rebuilt.body.mode, "");
    } finally {
      await second.close();
    }
  } finally {
    tmp.cleanup();
  }
});

test("auto run: legacy sync POST /api/run routes the same way (parity)", async () => {
  const srv = await startServer({
    providerOverrides: { senior: routeScriptedSenior({ route: [SOLO_ROUTE_REPLY] }) },
  });
  try {
    // The legacy route is synchronous: it returns the envelope log directly
    // (no run record), so parity means the same routing behavior — the marker
    // envelope and the solo decision — through the shared preparation path.
    const ran = await post<Record<string, any>>(srv.base, "/api/run", {
      task: "legacy auto parity",
      mode: "auto",
    });
    assert.equal(ran.status, 200);
    assert.deepEqual(ran.body.errors, []);
    const kinds = (ran.body.events as Array<{ kind: string }>).map((event) => event.kind);
    assert.deepEqual(kinds, ["message", "message", "decision"]);
    const marker = (ran.body.events as Array<{ payload: { text?: string } }>)[1];
    assert.equal(
      marker.payload.text,
      "[[AUTO ROUTE]] solo — the server can answer this alone",
    );
    assert.equal(ran.body.decision.decision, "D");
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// models.dev catalog (read-only browse/import)
// ---------------------------------------------------------------------------

const CATALOG_FIXTURE = JSON.parse(
  fs.readFileSync(new URL("./fixtures/models-dev.json", import.meta.url), "utf-8"),
) as Record<string, unknown>;

/** A fixture-serving fetch that counts downloads (no network). */
function catalogFetch(
  payload: unknown = CATALOG_FIXTURE,
): { fetchImpl: typeof fetch; calls: () => number } {
  let calls = 0;
  return {
    calls: () => calls,
    fetchImpl: (async () => {
      calls += 1;
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch,
  };
}

function fixtureModelsDev(now = 1_000): {
  catalog: ModelsDevCatalog;
  calls: () => number;
} {
  const source = catalogFetch();
  return {
    catalog: new ModelsDevCatalog({ fetchImpl: source.fetchImpl, now: () => now }),
    calls: source.calls,
  };
}

test("models-dev catalog: summary/detail shapes, caps and a read-only settings file", async () => {
  const { catalog, calls } = fixtureModelsDev();
  const srv = await startServer({ modelsDev: catalog });
  try {
    // A stored key proves the catalog responses never echo settings material.
    const secret = "catalog-secret-4e1f";
    const created = await post<Record<string, any>>(srv.base, "/api/providers", {
      name: "keyed",
      base_url: "http://127.0.0.1:9/v1",
      api_key: secret,
    });
    assert.equal(created.status, 201);
    const settingsPath = path.join(srv.dir, "settings.json");
    const before = fs.readFileSync(settingsPath, "utf-8");

    const summary = await get<Record<string, any>>(srv.base, "/api/models-dev/providers");
    assert.equal(summary.status, 200);
    assert.equal(summary.body.source, "network");
    assert.equal(summary.body.fetched_at, 1_000);
    assert.equal(summary.body.truncated, false);
    assert.equal(summary.body.upstream_error, undefined);
    assert.equal(summary.body.disabled, undefined);
    assert.deepEqual(Object.keys(summary.body), [
      "source",
      "fetched_at",
      "truncated",
      "providers",
    ]);
    const providers = summary.body.providers as Array<Record<string, any>>;
    assert.ok(providers.length > 0);
    const go = providers.find((provider) => provider.id === "opencode-go");
    assert.ok(go);
    assert.deepEqual(Object.keys(go ?? {}), [
      "id",
      "name",
      "api",
      "env",
      "kind",
      "kind_source",
      "rejected",
      "reject_reason",
      "needs_base_url",
      "model_count",
      "families",
    ]);
    assert.deepEqual(go?.families, {
      "openai-compatible": 3,
      anthropic: 2,
      google: 1,
      unsupported: 1,
    });
    assert.equal(go?.model_count, 7);
    assert.equal(go?.needs_base_url, false);
    assert.equal("models" in (go ?? {}), false);
    assert.ok(!JSON.stringify(summary.body).includes(secret));

    const detail = await get<Record<string, any>>(
      srv.base,
      "/api/models-dev/providers/opencode-go",
    );
    assert.equal(detail.status, 200);
    assert.equal(detail.body.source, "cache");
    assert.equal(detail.body.fetched_at, 1_000);
    assert.deepEqual(Object.keys(detail.body), ["source", "fetched_at", "provider"]);
    const provider = detail.body.provider as Record<string, any>;
    assert.deepEqual(Object.keys(provider), [
      "id",
      "name",
      "api",
      "env",
      "kind",
      "kind_source",
      "rejected",
      "reject_reason",
      "needs_base_url",
      "model_count",
      "families",
      "truncated",
      "models",
    ]);
    assert.equal(provider.id, "opencode-go");
    assert.equal(provider.kind_source, "npm");
    assert.equal(provider.truncated, false);
    const models = provider.models as Array<Record<string, any>>;
    assert.deepEqual(Object.keys(models[0] ?? {}), [
      "id",
      "name",
      "kind",
      "mixed_family",
      "base_url",
      "context_window",
      "reasoning",
      "efforts",
    ]);
    assert.deepEqual(
      models.map((model) => model.id),
      [
        "bedrock-model",
        "claude-haiku-5-5",
        "claude-opus-5",
        "deepseek-v4.1-flash",
        "gemini-3-pro",
        "glm-5.2",
        "unknown-npm-model",
      ],
    );
    const haiku = models.find((model) => model.id === "claude-haiku-5-5");
    assert.equal(haiku?.kind, "anthropic");
    assert.equal(haiku?.mixed_family, true);
    assert.equal(haiku?.base_url, "https://opencode.ai/inference/go/anthropic/v1");
    assert.equal(haiku?.context_window, 1_000_000);
    assert.deepEqual(
      models.find((model) => model.id === "glm-5.2")?.efforts,
      ["high", "max"],
    );
    assert.equal(models.find((model) => model.id === "bedrock-model")?.kind, null);
    assert.ok(!JSON.stringify(detail.body).includes(secret));

    // an uppercase id is normalized and the canonical id comes back
    const upper = await get<Record<string, any>>(
      srv.base,
      "/api/models-dev/providers/OPENCODE-GO",
    );
    assert.equal(upper.status, 200);
    assert.equal(upper.body.provider.id, "opencode-go");

    // within the TTL the summary is a memory read
    const cached = await get<Record<string, any>>(srv.base, "/api/models-dev/providers");
    assert.equal(cached.body.source, "cache");

    // read-only proof: both GETs left settings.json byte-identical, one fetch
    assert.equal(fs.readFileSync(settingsPath, "utf-8"), before);
    assert.equal(calls(), 1);
  } finally {
    await srv.close();
  }
});

test("models-dev catalog: one download serves summary, detail and effort routes", async () => {
  const { catalog, calls } = fixtureModelsDev(5_000);
  const srv = await startServer({ modelsDev: catalog });
  try {
    assert.equal((await get(srv.base, "/api/models-dev/providers")).status, 200);
    assert.equal(
      (await get(srv.base, "/api/models-dev/providers/zai-coding-plan")).status,
      200,
    );
    const effort = await get<Record<string, any>>(
      srv.base,
      "/api/model-efforts?provider=zai-coding-plan&model=glm-5.3",
    );
    assert.equal(effort.status, 200);
    assert.deepEqual(effort.body.efforts, ["low", "high"]);
    assert.equal(calls(), 1, "one catalog download serves all three routes");
  } finally {
    await srv.close();
  }
});

test("models-dev catalog: 400/404/503 and the curated/disabled fallbacks", async () => {
  const { catalog } = fixtureModelsDev();
  const healthy = await startServer({ modelsDev: catalog });
  try {
    const malformed = await get<Record<string, any>>(
      healthy.base,
      "/api/models-dev/providers/Bad%20Id",
    );
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.detail, "invalid catalog provider id");

    const missing = await get<Record<string, any>>(
      healthy.base,
      "/api/models-dev/providers/no-such-provider",
    );
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, "catalog-provider-not-found");
    assert.equal(missing.body.detail, "not found");

    // read-only routes: a write method on the path is a 405, never a write
    assert.equal((await post(healthy.base, "/api/models-dev/providers", {})).status, 405);

    // A live snapshot answers 404 for an id it does not carry — the curated
    // seed fallback is only for the no-snapshot case.
    const seedMissing = await get<Record<string, any>>(
      healthy.base,
      "/api/models-dev/providers/lmstudio",
    );
    assert.equal(seedMissing.status, 404);
    assert.equal(seedMissing.body.code, "catalog-provider-not-found");
  } finally {
    await healthy.close();
  }

  // First fetch failed (offline): the summary and seed details stay usable.
  const offline = await startServer({
    modelsDev: new ModelsDevCatalog({
      fetchImpl: (async () => {
        throw new Error("HTTP 503");
      }) as typeof fetch,
      now: () => 1_000,
    }),
  });
  try {
    const summary = await get<Record<string, any>>(offline.base, "/api/models-dev/providers");
    assert.equal(summary.status, 200);
    assert.equal(summary.body.source, "curated");
    assert.equal(summary.body.fetched_at, null);
    assert.equal(summary.body.upstream_error, "HTTP 503");
    assert.equal(summary.body.disabled, undefined);
    assert.ok(
      (summary.body.providers as Array<{ id: string }>).some(
        (provider) => provider.id === "lmstudio",
      ),
    );

    const seed = await get<Record<string, any>>(offline.base, "/api/models-dev/providers/lmstudio");
    assert.equal(seed.status, 200);
    assert.equal(seed.body.source, "curated");
    assert.equal(seed.body.upstream_error, "HTTP 503");
    assert.deepEqual(
      (seed.body.provider.models as Array<{ id: string }>).map((model) => model.id),
      presetById("lmstudio")?.models,
    );

    // an id that exists only in the unreachable live catalog is a 503
    const unavailable = await get<Record<string, any>>(
      offline.base,
      "/api/models-dev/providers/zai-coding-plan",
    );
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.body.code, "catalog-unavailable");
    assert.equal(unavailable.body.detail, "models.dev catalog unavailable");
    assert.equal(unavailable.body.upstream_error, "HTTP 503");
  } finally {
    await offline.close();
  }

  // A disabled catalog answers curated with the flag and never fetches.
  const disabledFetch = catalogFetch();
  const disabled = await startServer({
    modelsDev: new ModelsDevCatalog({ fetchImpl: disabledFetch.fetchImpl, enabled: false }),
  });
  try {
    const summary = await get<Record<string, any>>(disabled.base, "/api/models-dev/providers");
    assert.equal(summary.status, 200);
    assert.equal(summary.body.source, "curated");
    assert.equal(summary.body.disabled, true);
    const seed = await get<Record<string, any>>(disabled.base, "/api/models-dev/providers/openai");
    assert.equal(seed.status, 200);
    assert.equal(seed.body.source, "curated");
    assert.equal(seed.body.disabled, true);
    const unavailable = await get<Record<string, any>>(
      disabled.base,
      "/api/models-dev/providers/zai-coding-plan",
    );
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.body.code, "catalog-unavailable");
    assert.equal(disabledFetch.calls(), 0, "a disabled catalog never fetches");
  } finally {
    await disabled.close();
  }
});

test("provider catalog_id: survives flows, drives efforts and clears on demand", async () => {
  const tmp = tmpdir("tb-catalog-id-");
  try {
    const { catalog } = fixtureModelsDev();
    const srv = await startServer({ sessionsDir: tmp.root, modelsDev: catalog });
    try {
      // Import-shaped create: the preset name differs from the catalog id.
      const imported = await post<Record<string, any>>(srv.base, "/api/providers", {
        name: "renamed-go",
        base_url: "https://opencode.ai/inference/go/openai/v1",
        kind: "openai-compatible",
        models: ["glm-5.2"],
        context_window: 131072,
        catalog_id: "opencode-go",
      });
      assert.equal(imported.status, 201);
      assert.equal(imported.body.provider.catalog_id, "opencode-go");
      assert.equal(imported.body.provider.context_window, 131072);

      const listed = (await get<Record<string, any>>(srv.base, "/api/providers")).body
        .providers as Array<Record<string, any>>;
      assert.equal(
        listed.find((preset) => preset.name === "renamed-go")?.catalog_id,
        "opencode-go",
      );
      assert.ok(
        !("catalog_id" in (listed.find((preset) => preset.name === "openai") ?? {})),
        "a seed without provenance keeps the old response shape",
      );

      // The stored catalog id wins over the (renamed) preset name.
      const viaCatalog = await get<Record<string, any>>(
        srv.base,
        "/api/model-efforts?provider=renamed-go&model=glm-5.2",
      );
      assert.deepEqual(viaCatalog.body.efforts, ["high", "max"]);
      assert.equal(viaCatalog.body.provider, "renamed-go");

      // A legacy preset without catalog_id resolves exactly as today (alias).
      const legacy = await get<Record<string, any>>(
        srv.base,
        "/api/model-efforts?provider=zai-coding&model=glm-5.3",
      );
      assert.deepEqual(legacy.body.efforts, ["low", "high"]);

      // The stored catalog_id wins over the name-alias table: a customized seed
      // whose name maps elsewhere still resolves through its provenance.
      const aliased = await api<Record<string, any>>(srv.base, "PUT", "/api/providers/kimi-coding", {
        catalog_id: "opencode-go",
      });
      assert.equal(aliased.status, 200);
      const viaAlias = await get<Record<string, any>>(
        srv.base,
        "/api/model-efforts?provider=kimi-coding&model=glm-5.2",
      );
      assert.deepEqual(viaAlias.body.efforts, ["high", "max"]);

      // PUT without the field keeps it.
      const kept = await api<Record<string, any>>(srv.base, "PUT", "/api/providers/renamed-go", {
        models: ["glm-5.2", "deepseek-v4.1-flash"],
      });
      assert.equal(kept.status, 200);
      assert.equal(kept.body.provider.catalog_id, "opencode-go");

      // Resetting another provider rewrites the list; provenance survives.
      const customizedSeed = await api(srv.base, "PUT", "/api/providers/openai", {
        models: ["gpt-4o"],
      });
      assert.equal(customizedSeed.status, 200);
      const reset = await post<Record<string, any>>(srv.base, "/api/providers/openai/reset");
      assert.equal(reset.status, 200);
      const afterReset = (await get<Record<string, any>>(srv.base, "/api/providers")).body
        .providers as Array<Record<string, any>>;
      assert.equal(
        afterReset.find((preset) => preset.name === "renamed-go")?.catalog_id,
        "opencode-go",
      );
      const onDisk = JSON.parse(
        fs.readFileSync(path.join(tmp.root, "settings.json"), "utf-8"),
      ) as Record<string, any>;
      assert.equal(
        (onDisk.providers as Array<Record<string, any>>).find(
          (preset) => preset.name === "renamed-go",
        )?.catalog_id,
        "opencode-go",
      );

      // An explicit null clears the provenance; the name is then no catalog id.
      const cleared = await api<Record<string, any>>(srv.base, "PUT", "/api/providers/renamed-go", {
        catalog_id: null,
      });
      assert.equal(cleared.status, 200);
      assert.ok(!("catalog_id" in cleared.body.provider));
      const afterClear = await get<Record<string, any>>(
        srv.base,
        "/api/model-efforts?provider=renamed-go&model=glm-5.2",
      );
      assert.deepEqual(afterClear.body.efforts, []);

      // Invalid catalog ids are 400s and change nothing.
      for (const bad of ["Bad Id", "x".repeat(101), 7, "-leading"]) {
        const res = await post(srv.base, "/api/providers", {
          name: `bad-${String(bad).replace(/[^a-z0-9]/gi, "")}`,
          base_url: "http://127.0.0.1:9/v1",
          catalog_id: bad,
        });
        assert.equal(res.status, 400, `catalog_id=${String(bad)}`);
      }

      // Deleting the preset removes the provenance with it.
      await api(srv.base, "PUT", "/api/providers/renamed-go", { catalog_id: "opencode-go" });
      assert.equal((await api(srv.base, "DELETE", "/api/providers/renamed-go")).status, 200);
      const gone = (await get<Record<string, any>>(srv.base, "/api/providers")).body
        .providers as Array<Record<string, any>>;
      assert.equal(gone.some((preset) => preset.name === "renamed-go"), false);
      assert.equal(
        fs.readFileSync(path.join(tmp.root, "settings.json"), "utf-8").includes('"renamed-go"'),
        false,
      );
    } finally {
      await srv.close();
    }

    // Persisted across a restart, not just in memory.
    const first = await startServer({
      sessionsDir: tmp.root,
      modelsDev: fixtureModelsDev().catalog,
    });
    try {
      const created = await post<Record<string, any>>(first.base, "/api/providers", {
        name: "restart-go",
        base_url: "https://opencode.ai/inference/go/openai/v1",
        catalog_id: "opencode-go",
      });
      assert.equal(created.status, 201);
    } finally {
      await first.close();
    }
    const second = await startServer({
      sessionsDir: tmp.root,
      modelsDev: fixtureModelsDev().catalog,
    });
    try {
      const listed = (await get<Record<string, any>>(second.base, "/api/providers")).body
        .providers as Array<Record<string, any>>;
      assert.equal(
        listed.find((preset) => preset.name === "restart-go")?.catalog_id,
        "opencode-go",
      );
      const eff = await get<Record<string, any>>(
        second.base,
        "/api/model-efforts?provider=restart-go&model=glm-5.2",
      );
      assert.deepEqual(eff.body.efforts, ["high", "max"]);
    } finally {
      await second.close();
    }
  } finally {
    tmp.cleanup();
  }
});

test("models-dev catalog routes serve a read-only (newer-schema) settings document", async () => {
  const tmp = tmpdir("tb-catalog-readonly-");
  try {
    const settingsPath = path.join(tmp.root, "settings.json");
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({ version: 2, senior: { model: "future-model" } }),
      "utf-8",
    );
    const { catalog } = fixtureModelsDev();
    const srv = await startServer({ sessionsDir: tmp.root, modelsDev: catalog });
    try {
      const before = fs.readFileSync(settingsPath, "utf-8");
      const summary = await get<Record<string, any>>(srv.base, "/api/models-dev/providers");
      assert.equal(summary.status, 200);
      const detail = await get<Record<string, any>>(
        srv.base,
        "/api/models-dev/providers/opencode-go",
      );
      assert.equal(detail.status, 200);
      assert.equal(fs.readFileSync(settingsPath, "utf-8"), before);
      // ...while a provider write still refuses (409): the routes are read-only.
      assert.equal(
        (
          await post(srv.base, "/api/providers", {
            name: "blocked",
            base_url: "https://blocked.example/v1",
          })
        ).status,
        409,
      );
      assert.equal(fs.readFileSync(settingsPath, "utf-8"), before);
    } finally {
      await srv.close();
    }
  } finally {
    tmp.cleanup();
  }
});

// ---------------------------------------------------------------------------
// bounded MCP run-end close: a wedged server transport must not pin the slot
// ---------------------------------------------------------------------------

/**
 * An in-memory MCP transport pair whose client side answers `initialize` /
 * `tools/list` (empty tool list) but whose `close()` never settles — the
 * wedged-server defect this lane fixes.
 */
function wedgingMcpTransport(): McpTransport {
  const { client, server } = createInMemoryTransportPair();
  void server.start().catch(() => undefined);
  server.onMessage((message) => {
    const msg = message as Record<string, any>;
    if (msg.id === undefined || msg.id === null) return;
    if (msg.method === "initialize") {
      void server.send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion: msg.params?.protocolVersion ?? "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: "wedged-mcp", version: "1.0.0" },
        },
      } as never);
    } else if (msg.method === "tools/list") {
      void server.send({ jsonrpc: "2.0", id: msg.id, result: { tools: [] } } as never);
    } else {
      void server.send({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: `method not found: ${msg.method}` },
      } as never);
    }
  });
  return {
    start: () => client.start(),
    send: (m) => client.send(m),
    // the wedge: the server's close never resolves, so neither does the run's
    close: () => new Promise<void>(() => undefined),
    onMessage: (cb) => client.onMessage(cb),
    onError: (cb) => client.onError(cb),
    onClose: (cb) => client.onClose(cb),
  };
}

test("wedged MCP client close: the run still reaches terminal state and releases the slot", async () => {
  const tmp = tmpdir("tb-srv-mcp-close-");
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  let srv: RunningServer | null = null;
  try {
    const configPath = path.join(tmp.root, "mcp.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify({ mcpServers: { wedged: { command: "unused" } } }),
      "utf-8",
    );
    srv = await startServer({
      mcpConfig: configPath,
      mcpLoadOptions: { transportFor: () => wedgingMcpTransport() },
    });
    const started = await post<Record<string, any>>(srv.base, "/api/runs", { task: "close me" });
    assert.equal(started.status, 202);
    const record = await waitTerminal(srv.base, String(started.body.run_id), 15_000);
    assert.equal(record.status, "completed", "the run result is untouched by the wedged close");
    assert.ok(
      warnings.some((line) => line.includes("MCP client close did not settle")),
      `expected an honest close-timeout warning, got:\n${warnings.join("\n")}`,
    );
    assert.ok(
      warnings.some((line) => line.includes(`run ${String(record.session)}`)),
      "the warning names the session it released",
    );
    // the slot really came free: a follow-up run on the same server completes
    const second = await post<Record<string, any>>(srv.base, "/api/runs", { task: "again" });
    assert.equal(second.status, 202);
    const secondRecord = await waitTerminal(srv.base, String(second.body.run_id), 15_000);
    assert.equal(secondRecord.status, "completed");
  } finally {
    console.warn = originalWarn;
    if (srv) await srv.close();
    else tmp.cleanup();
  }
});

test("static web responses include security headers and caching rules", async () => {
  const webTmp = tmpdir("tb-srv-web-");
  try {
    fs.mkdirSync(path.join(webTmp.root, "assets"), { recursive: true });
    fs.writeFileSync(path.join(webTmp.root, "index.html"), "<!doctype html><html><head></head><body>hi</body></html>", "utf-8");
    fs.writeFileSync(path.join(webTmp.root, "assets", "main-abc12345.js"), "console.log('ok');", "utf-8");
    fs.writeFileSync(path.join(webTmp.root, "assets", "main.js"), "console.log('nohash');", "utf-8");
    const srv = await startServer({ webDist: webTmp.root, configFactory: mockConfig() });
    try {
      const rRoot = await getRaw(srv.base, "/");
      assert.equal(rRoot.status, 200);
      assert.equal(rRoot.headers["x-content-type-options"], "nosniff");
      assert.equal(rRoot.headers["referrer-policy"], "no-referrer");
      assert.equal(rRoot.headers["x-frame-options"], "DENY");
      assert.equal(rRoot.headers["cross-origin-opener-policy"], "same-origin");
      assert.equal(rRoot.headers["cache-control"], "no-cache");
      assert.equal(
        rRoot.headers["content-security-policy"],
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      );
      assert.ok(String(rRoot.headers["content-type"] ?? "").includes("text/html"));

      const hRoot = await headRaw(srv.base, "/");
      assert.equal(hRoot.status, 200);
      assert.equal(hRoot.headers["x-content-type-options"], "nosniff");
      assert.equal(hRoot.headers["cache-control"], "no-cache");
      assert.equal(
        hRoot.headers["content-security-policy"],
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      );

      // Vite-hashed asset: immutable
      const rAssetHashed = await getRaw(srv.base, "/assets/main-abc12345.js");
      assert.equal(rAssetHashed.status, 200);
      assert.equal(rAssetHashed.headers["x-content-type-options"], "nosniff");
      assert.equal(rAssetHashed.headers["cache-control"], "public, max-age=31536000, immutable");

      const hAssetHashed = await headRaw(srv.base, "/assets/main-abc12345.js");
      assert.equal(hAssetHashed.status, 200);
      assert.equal(hAssetHashed.headers["cache-control"], "public, max-age=31536000, immutable");

      // Non-hashed asset under /assets/: must NOT be immutable
      const rAssetPlain = await getRaw(srv.base, "/assets/main.js");
      assert.equal(rAssetPlain.status, 200);
      assert.equal(rAssetPlain.headers["cache-control"], "no-cache");

      const rSpa = await getRaw(srv.base, "/some/deep/path");
      assert.equal(rSpa.status, 200);
      assert.equal(rSpa.headers["cache-control"], "no-cache");
      assert.equal(
        rSpa.headers["content-security-policy"],
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      );

      const hSpa = await headRaw(srv.base, "/another/path");
      assert.equal(hSpa.status, 200);
      assert.equal(hSpa.headers["cache-control"], "no-cache");

      const r404 = await getRaw(srv.base, "/assets/missing.js");
      assert.equal(r404.status, 404);
      assert.equal(r404.headers["cache-control"], "no-cache");
      assert.equal(r404.headers["x-content-type-options"], "nosniff");

      const h404 = await headRaw(srv.base, "/assets/missing.js");
      assert.equal(h404.status, 404);
      assert.equal(h404.headers["cache-control"], "no-cache");

      const rHealth = await getRaw(srv.base, "/api/health");
      assert.equal(rHealth.status, 200);
      assert.equal(rHealth.headers["content-security-policy"], undefined);
    } finally {
      await srv.close();
    }
  } finally {
    webTmp.cleanup();
  }
});
