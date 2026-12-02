import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { EventEmitter } from "node:events";

import { resolveConfig } from "../src/config.ts";
import { runTuiApp, type TuiAppOptions } from "../src/tui/app.ts";
import { stripAnsi } from "../src/tui/screen.ts";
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
