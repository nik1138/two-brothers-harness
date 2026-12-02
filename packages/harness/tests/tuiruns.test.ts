import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { EventEmitter } from "node:events";

import { resolveConfig } from "../src/config.ts";
import { MockProvider } from "../src/provider.ts";
import { runTuiApp, type TuiAppOptions } from "../src/tui/app.ts";
import { stripAnsi } from "../src/tui/screen.ts";
import { ANSI } from "../src/tui/render.ts";
import {
  RUNS_DETAIL_MAX_EVENTS,
  clipRunHistoryText,
  closeRunHistoryDetail,
  createRunHistoryState,
  formatRunDuration,
  formatRunTokens,
  formatRunToolsApprovals,
  moveRunHistorySelection,
  openRunHistoryDetail,
  projectRunHistoryDetail,
  projectRunHistoryRow,
  projectRunHistoryRows,
  runHistoryEmptyCopy,
  selectedRun,
  shortRunId,
} from "../src/tui/runshistory.ts";
import type { RunDetail, RunSummary } from "../src/runhistory.ts";

function mkRun(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    run_id: "run-abcdefghijklmnop",
    session: "2026-01-01-1-test.jsonl",
    status: "completed",
    started_at: 1_700_000_000,
    ended_at: 1_700_000_090,
    last_at: 1_700_000_090,
    duration_s: 90,
    tools: 3,
    approvals: 1,
    tokens: { input_tokens: 1200, output_tokens: 340 },
    ...overrides,
  };
}

function mkDetail(overrides: Partial<RunDetail> = {}): RunDetail {
  return {
    run: mkRun(),
    events: [
      { type: "run_start", at: 1_700_000_000, status: "running", run_id: "run-abcdefghijklmnop" },
      { type: "tool_started", at: 1_700_000_010, tool_name: "read_file" },
      { type: "tool_completed", at: 1_700_000_020, tool_name: "read_file", status: "ok" },
      { type: "run_end", at: 1_700_000_090, status: "completed" },
    ],
    total_events: 4,
    truncated: false,
    limited: false,
    skipped_files: 0,
    ...overrides,
  };
}

test("runshistory row projection formats short id, status, age, duration, tools/approvals, tokens", () => {
  const nowSec = 1_700_000_120;
  const row = projectRunHistoryRow(mkRun(), nowSec);
  assert.equal(row.shortId, "run-abcdefg…");
  assert.equal(row.status, "completed");
  assert.equal(row.age, "30s");
  assert.equal(row.duration, "1m30s");
  assert.equal(row.toolsApprovals, "3/1");
  assert.equal(row.tokens, "1200/340");
});

test("runshistory formatting helpers handle missing values", () => {
  assert.equal(shortRunId("short"), "short");
  assert.equal(formatRunDuration(undefined), "-");
  assert.equal(formatRunDuration(0.04), "0s");
  assert.equal(formatRunDuration(59.96), "1m");
  assert.equal(formatRunDuration(3600), "1h");
  assert.equal(formatRunTokens(undefined), "");
  assert.equal(formatRunTokens({ total_tokens: 42 }), "42");
  assert.equal(formatRunToolsApprovals(mkRun({ tools: undefined, approvals: undefined })), "0/0");
  assert.equal(clipRunHistoryText("hello\nworld\t!", 8), "hello w…");
});

test("runshistory selection arithmetic wraps and clamps", () => {
  const runs = [mkRun({ run_id: "r1" }), mkRun({ run_id: "r2" }), mkRun({ run_id: "r3" })];
  let state = createRunHistoryState({ runs, selected: 0 });
  state = moveRunHistorySelection(state, 1);
  assert.equal(selectedRun(state)?.run_id, "r2");
  state = moveRunHistorySelection(state, 1);
  assert.equal(selectedRun(state)?.run_id, "r3");
  state = moveRunHistorySelection(state, 1);
  assert.equal(selectedRun(state)?.run_id, "r1", "wrap forward");
  state = moveRunHistorySelection(state, -1);
  assert.equal(selectedRun(state)?.run_id, "r3", "wrap backward");
  const empty = createRunHistoryState({ runs: [], emptyKind: "no-runs" });
  assert.equal(moveRunHistorySelection(empty, 1).selected, 0);
});

test("runshistory detail projection clips timeline and evidence", () => {
  const events = Array.from({ length: RUNS_DETAIL_MAX_EVENTS + 5 }, (_, i) => ({
    type: "tool_completed",
    at: 1_700_000_000 + i,
    status: "ok",
    tool_name: "read_file",
    message: "x".repeat(200),
  }));
  const detail = mkDetail({ events, total_events: events.length, truncated: false });
  const proj = projectRunHistoryDetail(detail);
  assert.equal(proj.events.length, RUNS_DETAIL_MAX_EVENTS);
  assert.equal(proj.truncated, true);
  for (const ev of proj.events) {
    assert.ok(ev.evidence.length <= 120);
  }
});

test("runshistory empty-state copy covers honest states", () => {
  assert.match(runHistoryEmptyCopy("no-session").body, /in-memory/);
  assert.match(runHistoryEmptyCopy("no-sessions-dir", "/tmp/sessions").body, /\/tmp\/sessions/);
  assert.match(runHistoryEmptyCopy("no-runs").title, /No recorded runs/);
  assert.match(runHistoryEmptyCopy("missing-sidecar").body, /no runtime sidecar/i);
  assert.match(runHistoryEmptyCopy("unreadable-sidecar", "boom").body, /boom/);
});

test("runshistory detail open/close preserves list selection", () => {
  const runs = [mkRun({ run_id: "r1" }), mkRun({ run_id: "r2" })];
  let state = createRunHistoryState({ runs, selected: 1 });
  state = openRunHistoryDetail(state, mkDetail({ run: mkRun({ run_id: "r2" }) }));
  assert.equal(state.view, "detail");
  assert.equal(state.detailRunId, "r2");
  state = closeRunHistoryDetail(state);
  assert.equal(state.view, "list");
  assert.equal(state.selected, 1);
  assert.equal(state.detail, null);
});

// --- app-level tests ---

class FakeInput extends EventEmitter {
  isTTY = true;
  rawMode = false;
  setRawMode(mode: boolean): this { this.rawMode = mode; return this; }
  resume(): this { return this; }
  pause(): this { return this; }
  ref(): this { return this; }
  unref(): this { return this; }
  setEncoding(): void {}
  type(text: string): void { this.emit("data", Buffer.from(text, "utf8")); }
  key(name: string): void {
    const seq = name === "escape" ? "\x1b"
      : name === "return" || name === "enter" ? "\r"
      : name === "up" ? "\x1b[A"
      : name === "down" ? "\x1b[B"
      : name;
    this.emit("data", Buffer.from(seq, "utf8"));
  }
}

class FakeOutput extends EventEmitter {
  isTTY = true;
  columns = 100;
  rows = 30;
  data = "";
  write(chunk: string): boolean { this.data += String(chunk); return true; }
}

interface AppHarness { app: Promise<number>; input: FakeInput; output: FakeOutput; }

function startApp(root: string, extra: Partial<TuiAppOptions> = {}): AppHarness {
  const input = new FakeInput();
  const output = new FakeOutput();
  const { cfg, ...rest } = extra;
  const app = runTuiApp({
    cfg: cfg ?? resolveConfig({ provider: "mock" }),
    io: { log: () => {}, error: () => {} },
    input: input as unknown as NodeJS.ReadStream,
    output: output as unknown as NodeJS.WriteStream,
    pluginsDir: path.join(root, "plugins"),
    sessionsDir: path.join(root, "sessions"),
    ...rest,
  });
  return { app, input, output };
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return predicate();
}

const textOf = (output: FakeOutput): string => stripAnsi(output.data);
const tailOf = (output: FakeOutput, n = 8000): string => stripAnsi(output.data.slice(-n));
const lastFrameText = (output: FakeOutput): string =>
  stripAnsi(output.data.split(ANSI.cursorHome).at(-1) ?? "");
function tempDir(prefix: string): string { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

async function quit(input: FakeInput, app: Promise<number>): Promise<number> {
  for (let i = 0; i < 8; i += 1) {
    input.key("escape");
    const settled = await Promise.race([
      app.then((code) => code as number | "pending"),
      new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), 600)),
    ]);
    if (settled !== "pending") return settled;
  }
  input.emit("data", Buffer.from("\x03", "utf8"));
  return await Promise.race([
    app,
    new Promise<number>((_, reject) => setTimeout(() => reject(new Error("tui did not exit")), 5000)),
  ]);
}

function writeSessionFile(sessionsDir: string, name: string): string {
  fs.mkdirSync(sessionsDir, { recursive: true });
  const file = path.join(sessionsDir, name);
  fs.writeFileSync(file, "", "utf8");
  return file;
}

function writeRunSidecar(sessionsDir: string, sessionName: string, events: unknown[]): void {
  const runtimeDir = path.join(sessionsDir, "runtime");
  fs.mkdirSync(runtimeDir, { recursive: true });
  const file = path.join(runtimeDir, `${sessionName}.events.jsonl`);
  fs.writeFileSync(file, events.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
}

test("tui /runs shows no-session state for in-memory session", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-tuiruns-nosession-"));
  const harness = startApp(root, { cfg: resolveConfig({ provider: "mock", sessionFile: "" }) });
  try {
    assert.ok(await waitFor(() => textOf(harness.output).includes("Two Brothers")));
    harness.input.type("/runs");
    harness.input.key("enter");
    assert.ok(await waitFor(() => textOf(harness.output).includes("No session file")));
    assert.ok(textOf(harness.output).toLowerCase().includes("in-memory"));
  } finally {
    await quit(harness.input, harness.app);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tui /runs shows no-runs state when session has no recorded runs", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-tuiruns-noruns-"));
  const sessionsDir = path.join(root, "sessions");
  const sessionName = "2026-01-01-1-test.jsonl";
  const sessionFile = writeSessionFile(sessionsDir, sessionName);
  writeRunSidecar(sessionsDir, sessionName, []);
  const harness = startApp(root, { sessionsDir, cfg: resolveConfig({ provider: "mock", sessionFile, resume: true }) });
  try {
    assert.ok(await waitFor(() => textOf(harness.output).includes("Two Brothers")));
    harness.input.type("/runs");
    harness.input.key("enter");
    assert.ok(await waitFor(() => textOf(harness.output).includes("No recorded runs")));
  } finally {
    await quit(harness.input, harness.app);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tui /runs opens, navigates, opens detail, closes detail then overlay, and refreshes", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-tuiruns-nav-"));
  const sessionsDir = path.join(root, "sessions");
  const sessionName = "2026-01-01-1-test.jsonl";
  const sessionFile = writeSessionFile(sessionsDir, sessionName);
  const base = 1_700_000_000;
  writeRunSidecar(sessionsDir, sessionName, [
    { type: "run_start", run_id: "run-111111111111", session: sessionName, at: base, status: "running" },
    { type: "tool_started", run_id: "run-111111111111", session: sessionName, at: base + 1, tool_name: "read_file" },
    { type: "tool_completed", run_id: "run-111111111111", session: sessionName, at: base + 2, tool_name: "read_file", status: "ok" },
    { type: "run_end", run_id: "run-111111111111", session: sessionName, at: base + 10, status: "completed", usage: { input_tokens: 10, output_tokens: 5 } },
    { type: "run_start", run_id: "run-222222222222", session: sessionName, at: base + 20, status: "running" },
    { type: "run_end", run_id: "run-222222222222", session: sessionName, at: base + 30, status: "failed" },
  ]);
  const harness = startApp(root, { sessionsDir, cfg: resolveConfig({ provider: "mock", sessionFile, resume: true }) });
  try {
    assert.ok(await waitFor(() => textOf(harness.output).includes("Two Brothers")));
    harness.input.type("/runs");
    harness.input.key("enter");
    assert.ok(await waitFor(() => textOf(harness.output).includes("RUNS")));
    assert.ok(await waitFor(() => textOf(harness.output).includes("run-2222222")));
    assert.ok(textOf(harness.output).includes("run-1111111"));

    // navigate
    harness.input.key("down");
    assert.ok(await waitFor(() => /›\s+run-1111111/.test(textOf(harness.output))));

    // open detail
    harness.input.key("enter");
    assert.ok(await waitFor(() => textOf(harness.output).includes("RUN DETAIL")));
    assert.ok(textOf(harness.output).includes("run-111111111111"));

    // Esc closes detail, stays in runs list
    harness.input.key("escape");
    assert.ok(await waitFor(() => tailOf(harness.output).includes("Session runs (newest first)") && !tailOf(harness.output).includes("RUN DETAIL")));

    // refresh
    writeRunSidecar(sessionsDir, sessionName, [
      { type: "run_start", run_id: "run-333333333333", session: sessionName, at: base + 40, status: "running" },
      { type: "run_end", run_id: "run-333333333333", session: sessionName, at: base + 50, status: "completed" },
    ]);
    harness.input.type("r");
    assert.ok(await waitFor(() => tailOf(harness.output).includes("run-3333333")));

    // Esc closes overlay
    harness.input.key("escape");
    assert.ok(await waitFor(() => !tailOf(harness.output).includes("Session runs (newest first)")));
  } finally {
    await quit(harness.input, harness.app);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tui /runs deferred open + Esc before resolve stays closed", async () => {
  const root = tempDir("tb-tui-runs-deferred-open-");
  const sessionsDir = path.join(root, "sessions");
  const sessionFile = path.join(root, "session.jsonl");
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.writeFileSync(sessionFile, "", "utf8");
  let resolveList!: (v: any) => void;
  let listCalled = false;
  const deferred = new Promise<any>((r) => { resolveList = r; });
  const harness = startApp(root, {
    sessionsDir,
    cfg: resolveConfig({ provider: "mock", sessionFile, resume: true }),
    runHistory: { listRuns: async () => { listCalled = true; return deferred; } },
  });
  try {
    assert.ok(await waitFor(() => textOf(harness.output).includes("Two Brothers")));
    harness.input.type("/runs");
    harness.input.key("enter");
    assert.ok(await waitFor(() => listCalled), "listRuns called");
    harness.input.key("escape");
    await new Promise((r) => setTimeout(r, 700));
    resolveList({ runs: [], limited: false, skipped_files: 0 });
    await new Promise((r) => setTimeout(r, 150));
    const tail = tailOf(harness.output);
    assert.ok(!tail.includes("Session runs (newest first)"), "runs overlay must stay closed");
    assert.ok(!tail.includes("No recorded runs in this session"));
  } finally {
    await quit(harness.input, harness.app);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tui /runs deferred detail + selection change ignores stale detail", async () => {
  const root = tempDir("tb-tui-runs-stale-detail-");
  const sessionsDir = path.join(root, "sessions");
  const sessionName = "sess-stale-detail";
  const sessionFile = path.join(root, `${sessionName}.jsonl`);
  const base = Date.now();
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(sessionFile, "", "utf8");
  writeRunSidecar(sessionsDir, sessionName, [
    { type: "run_start", run_id: "run-aaaaaaaaaaaa", session: sessionName, at: base, status: "running" },
    { type: "run_end", run_id: "run-aaaaaaaaaaaa", session: sessionName, at: base + 10, status: "completed" },
    { type: "run_start", run_id: "run-bbbbbbbbbbbb", session: sessionName, at: base + 20, status: "running" },
    { type: "run_end", run_id: "run-bbbbbbbbbbbb", session: sessionName, at: base + 30, status: "failed" },
  ]);
  let resolveDetail!: (v: any) => void;
  let detailCalled = false;
  const deferredDetail = new Promise<any>((r) => { resolveDetail = r; });
  const harness = startApp(root, {
    sessionsDir,
    cfg: resolveConfig({ provider: "mock", sessionFile, resume: true }),
    runHistory: { showRun: async () => { detailCalled = true; return deferredDetail; } },
  });
  try {
    assert.ok(await waitFor(() => textOf(harness.output).includes("Two Brothers")));
    harness.input.type("/runs");
    harness.input.key("enter");
    assert.ok(await waitFor(() => tailOf(harness.output).includes("Session runs (newest first)")));
    assert.ok(await waitFor(() => tailOf(harness.output).includes("run-bbbbbbb")));
    // open detail for currently selected run (newest first = run-bbb...)
    harness.input.key("enter");
    assert.ok(await waitFor(() => detailCalled), "showRun called");
    // change selection while detail is pending
    harness.input.key("down");
    await new Promise((r) => setTimeout(r, 80));
    resolveDetail({
      run: { run_id: "run-bbbbbbbbbbbb", session: sessionName, status: "failed", started_at: base + 20, ended_at: base + 30 },
      events: [],
      limited: false,
      truncated: false,
    });
    await new Promise((r) => setTimeout(r, 150));
    const tail = tailOf(harness.output);
    assert.ok(!tail.includes("RUN DETAIL"), "stale detail must not open");
    assert.ok(tail.includes("Session runs (newest first)"), "list view remains");
  } finally {
    await quit(harness.input, harness.app);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tui /runs refresh after closing detail keeps list view", async () => {
  const root = tempDir("tb-tui-runs-refresh-close-");
  const sessionsDir = path.join(root, "sessions");
  const sessionName = "sess-refresh-close";
  const sessionFile = path.join(root, `${sessionName}.jsonl`);
  const base = Date.now();
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(sessionFile, "", "utf8");
  writeRunSidecar(sessionsDir, sessionName, [
    { type: "run_start", run_id: "run-cccccccccccc", session: sessionName, at: base, status: "running" },
    { type: "run_end", run_id: "run-cccccccccccc", session: sessionName, at: base + 10, status: "completed" },
  ]);
  let resolveRefreshDetail!: (v: any) => void;
  let showRunCalls = 0;
  const harness = startApp(root, {
    sessionsDir,
    cfg: resolveConfig({ provider: "mock", sessionFile, resume: true }),
    runHistory: {
      showRun: async (opts: any) => {
        showRunCalls += 1;
        if (showRunCalls === 1) {
          return {
            run: { run_id: opts.runId, session: sessionName, status: "completed", started_at: base, ended_at: base + 10 },
            events: [{ type: "run_start", at: base, status: "running" }],
            limited: false,
            truncated: false,
          };
        }
        return new Promise<any>((r) => { resolveRefreshDetail = r; });
      },
    },
  });
  try {
    assert.ok(await waitFor(() => textOf(harness.output).includes("Two Brothers")));
    harness.input.type("/runs");
    harness.input.key("enter");
    assert.ok(await waitFor(() => tailOf(harness.output).includes("Session runs (newest first)")));
    harness.input.key("enter");
    assert.ok(await waitFor(() => tailOf(harness.output).includes("RUN DETAIL")));
    // refresh while in detail, defer detail fetch
    harness.input.type("r");
    assert.ok(await waitFor(() => showRunCalls >= 2), "refresh detail fetch started");
    // close detail before refresh resolves
    harness.input.key("escape");
    assert.ok(await waitFor(() => tailOf(harness.output).includes("Session runs (newest first)") && !tailOf(harness.output).includes("RUN DETAIL")));
    resolveRefreshDetail({
      run: { run_id: "run-cccccccccccc", session: sessionName, status: "completed", started_at: base, ended_at: base + 10 },
      events: [{ type: "run_start", at: base, status: "running" }],
      limited: false,
      truncated: false,
    });
    await new Promise((r) => setTimeout(r, 150));
    const tail = tailOf(harness.output);
    assert.ok(!tail.includes("RUN DETAIL"), "must not return to detail");
    assert.ok(tail.includes("Session runs (newest first)"), "list view remains");
  } finally {
    await quit(harness.input, harness.app);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("tui /runs closes when approval parks and approval keys answer", async () => {
  const root = tempDir("tb-tui-runs-approval-");
  const sessionsDir = path.join(root, "sessions");
  const workspace = path.join(root, "ws");
  const sessionName = "sess-approval";
  const sessionFile = path.join(root, `${sessionName}.jsonl`);
  const base = Date.now();
  fs.mkdirSync(workspace, { recursive: true });
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(sessionFile, "", "utf8");
  writeRunSidecar(sessionsDir, sessionName, [
    { type: "run_start", run_id: "run-dddddddddddd", session: sessionName, at: base, status: "running" },
    { type: "run_end", run_id: "run-dddddddddddd", session: sessionName, at: base + 10, status: "completed" },
  ]);

  class DelayedJunior extends MockProvider {
    private calls = 0;
    override async chatWithTools(
      messages: any,
      tools: any,
      options: any = {},
    ): Promise<any> {
      this.calls += 1;
      if (this.calls === 1) {
        // Work phase: delay then return a write that parks on approval.
        await new Promise((r) => setTimeout(r, 1500));
        return {
          content: "",
          toolCalls: [{ id: "call-1", name: "workspace_write_file", args: { path: "notes.txt", content: "hello" } }],
        };
      }
      // After tool result: return a deliverable.
      return {
        content: JSON.stringify({ result: "wrote notes", artifacts: ["notes.txt"], notes: "", confidence: 0.8 }),
        toolCalls: [],
      };
    }
  }

  const junior = new DelayedJunior();
  const senior = new MockProvider();
  const harness = startApp(root, {
    cfg: resolveConfig({ provider: "mock", mode: "work", sessionFile, resume: true }),
    sessionsDir,
    workspaceRoot: workspace,
    providerOverrides: { senior, junior },
  });
  try {
    assert.ok(await waitFor(() => textOf(harness.output).includes("Two Brothers")));

    // Start a turn that will park on approval after a delay.
    harness.input.type("write notes");
    harness.input.key("enter");
    await new Promise((r) => setTimeout(r, 300));

    // Open /runs while the turn is running; approval should close it.
    harness.input.type("\x10"); // Ctrl+P palette
    await new Promise((r) => setTimeout(r, 150));
    harness.input.type("runs");
    await new Promise((r) => setTimeout(r, 100));
    harness.input.key("enter");
    assert.ok(await waitFor(() => tailOf(harness.output).includes("Session runs (newest first)")));

    assert.ok(
      await waitFor(() => lastFrameText(harness.output).includes("APPROVAL REQUIRED"), 30_000),
      "approval parked",
    );
    const frame = lastFrameText(harness.output);
    assert.ok(!frame.includes("Session runs (newest first)"), "runs overlay closed");
    assert.ok(frame.includes("APPROVAL REQUIRED"));

    harness.input.key("n");
    assert.ok(
      await waitFor(() => !lastFrameText(harness.output).includes("APPROVAL REQUIRED"), 30_000),
      "approval answered",
    );
  } finally {
    await quit(harness.input, harness.app);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
