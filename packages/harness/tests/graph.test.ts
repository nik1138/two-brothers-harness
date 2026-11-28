/**
 * Graph cooperation-loop tests (the state machine, mock/scripted providers).
 * Ports the original prototype's graph tests (removed 2026-11-04; see git
 * history; and its retry/usage tests) to node:test. Fake/stub tools stand in
 * for the real workspace tools (Stage 5). Run with: node tests/run-all.ts
 * (or node --test tests/)
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { resolveConfig } from "../src/config.ts";
import { SharedContext, type ChatMessage, type ToolCall } from "../src/context.ts";
import {
  SENIOR_VERIFY_TOOL_NAMES,
  TwoBrothersHarness,
  runFailureUsage,
  type HarnessResult,
  type HarnessRunFailure,
} from "../src/harness.ts";
import { CLIP_ARG_CHARS, CLIP_EVIDENCE_CHARS, MAX_EVIDENCE_ENTRIES } from "../src/runevents.ts";
import {
  MockProvider,
  ProviderAbortError,
  type Provider,
  type Tool,
  type ToolChatOptions,
  type ToolChatResponse,
  type UsageTotals,
} from "../src/provider.ts";
import { restoreContext, SessionStore } from "../src/session.ts";
import { TODO_TOOL_NAME } from "../src/todos.ts";
import { runTuiApp } from "../src/tui/app.ts";
import { stripAnsi } from "../src/tui/screen.ts";

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const cfg = (extra: Record<string, unknown> = {}) =>
  resolveConfig({ provider: "mock", ...extra });

function fakeTool(
  name: string,
  execute?: (args: Record<string, unknown>) => string,
  mutability: Tool["mutability"] = "none",
): Tool {
  return {
    name,
    mutability,
    description: `fake ${name}`,
    parameters: { type: "object", properties: {} },
    execute: execute ?? (() => "ok"),
  };
}

/** A MockProvider that records the tool names of every chatWithTools call. */
class ToolRecordingMock extends MockProvider {
  seenToolNames: string[][] = [];

  override async chatWithTools(
    messages: ChatMessage[],
    tools: Tool[],
    options: ToolChatOptions = {},
  ): Promise<ToolChatResponse> {
    this.seenToolNames.push(tools.map((t) => t.name));
    return super.chatWithTools(messages, tools, options);
  }
}

/** Mock provider whose review always revises (forces the revise loop). */
class ReviseProvider extends MockProvider {
  override async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
    if (responseKind === "review") {
      await super.chat(messages, responseKind);
      return '{"verdict": "revise", "notes": "needs rework", "points": ["details"]}';
    }
    return super.chat(messages, responseKind);
  }
}

/**
 * Succeeds once with the deterministic mock usage, then throws on the next
 * call — the partial-usage failure a real provider mid-run produces.
 */
class FailAfterOneCallProvider implements Provider {
  private readonly inner = new MockProvider();
  private calls = 0;

  async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
    this.calls += 1;
    if (this.calls > 1) throw new Error("provider failed after one call");
    return this.inner.chat(messages, responseKind);
  }

  usageSnapshot(): UsageTotals {
    return this.inner.usageSnapshot();
  }
}

/** Scripted tool-calling provider: `rounds` responses with multi tool calls each. */
class MultiCallProvider implements Provider {
  calls = 0;
  private readonly rounds: number;
  private readonly names: string[];

  constructor(rounds: number, names: string[]) {
    this.rounds = rounds;
    this.names = names;
  }

  async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
    return new MockProvider().chat(messages, responseKind);
  }

  async chatWithTools(
    _messages: ChatMessage[],
    _tools: Tool[],
  ): Promise<ToolChatResponse> {
    this.calls += 1;
    if (this.calls <= this.rounds) {
      const toolCalls: ToolCall[] = this.names.map((name, i) => ({
        id: `c${this.calls}-${i}`,
        name,
        args: {},
      }));
      return { content: "", toolCalls };
    }
    return {
      content: JSON.stringify({ result: "done", artifacts: [], notes: "", confidence: 0.9 }),
      toolCalls: [],
    };
  }
}

function kinds(result: HarnessResult): string[] {
  return result.messages.map((m) => m.kind);
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The full junior tool belt: read-only slice + mutating tools. */
function workspaceLikeTools(exec: (name: string, args: Record<string, unknown>) => string): Tool[] {
  return [
    fakeTool("workspace_read_file", (args) => exec("workspace_read_file", args)),
    fakeTool("workspace_list_dir", (args) => exec("workspace_list_dir", args)),
    fakeTool("workspace_search_text", (args) => exec("workspace_search_text", args)),
    fakeTool("workspace_run_shell", (args) => exec("workspace_run_shell", args), "workspace"),
    fakeTool("workspace_write_file", (args) => exec("workspace_write_file", args), "workspace"),
    fakeTool("workspace_edit_file", (args) => exec("workspace_edit_file", args), "workspace"),
    fakeTool("workspace_delete_file", (args) => exec("workspace_delete_file", args), "workspace"),
  ];
}

// ---------------------------------------------------------------------------
// context / envelope sequencing (ports ConsultLoopTest details)
// ---------------------------------------------------------------------------

test("seq is dense across the run", async () => {
  const harness = new TwoBrothersHarness(cfg({ mode: "consult" }));
  const result = await harness.run("numbered events");
  assert.deepEqual(
    result.messages.map((m) => m.seq),
    [1, 2, 3, 4, 5],
  );
});

test("continuing a context keeps seq dense (resume)", async () => {
  const harness = new TwoBrothersHarness(cfg({ mode: "consult" }));
  const first = await harness.run("task one");
  const ctx = new SharedContext();
  for (const event of first.context.events) ctx.append(event);
  const second = await harness.run("task two", ctx);
  assert.deepEqual(
    second.context.events.map((e) => e.seq),
    Array.from({ length: 10 }, (_, i) => i + 1),
  );
  assert.equal(second.context.events[5].payload.text, "task two");
});

test("a repeated prompt is a fresh turn: the default appends a second task envelope", async () => {
  const harness = new TwoBrothersHarness(cfg({ mode: "consult" }));
  const ctx = new SharedContext();
  await harness.run("same task", ctx);
  const second = await harness.run("same task", ctx);
  // Two independent submissions of the same prompt: 5 + 5 envelopes, dense seq.
  assert.equal(ctx.events.length, 10, "the second run appends its own task envelope");
  assert.deepEqual(
    ctx.events.map((e) => e.seq),
    Array.from({ length: 10 }, (_, i) => i + 1),
  );
  const userMessages = ctx.events.filter((e) => e.from === "user" && e.kind === "message");
  assert.equal(userMessages.length, 2, "the identical prompt appears twice");
  assert.equal(second.messages[0]?.payload.text, "same task");
  assert.deepEqual(
    second.messages.map((m) => m.kind),
    ["message", "consult", "proposal", "review", "decision"],
  );
  // renderTranscript keeps its contract: the FIRST user message is the task
  // marker, the repeated message stays an ordinary context event.
  const transcript = ctx.renderTranscript();
  assert.equal(transcript.match(/\[\[TASK\]\]/g)?.length, 1, "one [[TASK]] marker");
  assert.equal(transcript.match(/\[\[\/TASK\]\]/g)?.length, 1, "one [[/TASK]] marker");
  assert.ok(
    transcript.startsWith("[[TASK]]\nsame task\n[[/TASK]]\n\nContext events:"),
    "the first user message is the task block",
  );
});

test("dedupeInitialTask keeps the resume behavior: an identical task is not re-appended", async () => {
  const harness = new TwoBrothersHarness(cfg({ mode: "consult" }), {
    dedupeInitialTask: true,
  });
  const ctx = new SharedContext();
  await harness.run("same task", ctx);
  const second = await harness.run("same task", ctx);
  assert.equal(ctx.events.length, 9, "the second run reuses the existing task envelope");
  assert.deepEqual(
    ctx.events.map((e) => e.seq),
    Array.from({ length: 9 }, (_, i) => i + 1),
  );
  assert.equal(second.messages.length, 4, "no second task envelope");
  assert.deepEqual(
    second.messages.map((m) => m.kind),
    ["consult", "proposal", "review", "decision"],
  );
  assert.equal(second.messages[0]?.seq, 6);
  assert.equal(
    ctx.events.filter((e) => e.from === "user" && e.kind === "message").length,
    1,
  );
  const transcript = ctx.renderTranscript();
  assert.equal(transcript.match(/\[\[TASK\]\]/g)?.length, 1, "one [[TASK]] marker");
  assert.ok(transcript.startsWith("[[TASK]]\nsame task\n[[/TASK]]\n\nContext events:"));
});

// ---------------------------------------------------------------------------
// TUI attachment pre-append (the app appends the task itself)
// ---------------------------------------------------------------------------

class FakeTuiInput extends EventEmitter {
  isTTY = true;
  setRawMode(): void {}
  resume(): void {}
  pause(): void {}
  setEncoding(): void {}
  unref(): void {}

  type(text: string): void {
    for (const char of text) {
      this.emit("keypress", char, {
        name: char,
        ctrl: false,
        shift: char !== char.toLowerCase(),
      });
    }
  }

  key(name: string): void {
    this.emit("keypress", "", { name, ctrl: false, shift: false });
  }

  enter(): void {
    this.emit("keypress", "\r", { name: "return", ctrl: false, shift: false });
  }
}

class FakeTuiOutput extends EventEmitter {
  isTTY = true;
  columns = 80;
  rows = 24;
  data = "";

  write(chunk: string): boolean {
    this.data += chunk;
    return true;
  }
}

const tuiText = (output: FakeTuiOutput): string => stripAnsi(output.data);

async function waitUntil(predicate: () => boolean, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return predicate();
}

test("TUI attachment path appends exactly one task envelope and one [[TASK]] marker", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-task-dedupe-tui-"));
  const sessionFile = path.join(root, "session.jsonl");
  const skillsRoot = path.join(root, "skills");
  fs.mkdirSync(path.join(skillsRoot, "checklist"), { recursive: true });
  fs.writeFileSync(
    path.join(skillsRoot, "checklist", "SKILL.md"),
    [
      "---",
      "name: checklist",
      "description: Check the tests first",
      "scope: shared",
      "---",
      "",
      "Always check the tests first.",
      "",
    ].join("\n"),
    "utf8",
  );
  const input = new FakeTuiInput();
  const output = new FakeTuiOutput();
  // Injected streams keep the app away from the host home directory (no
  // history file, no real TTY); the session file is the evidence.
  const app = runTuiApp({
    cfg: resolveConfig({ provider: "mock", sessionFile }),
    io: { log: () => {}, error: () => {} },
    input: input as unknown as NodeJS.ReadStream,
    output: output as unknown as NodeJS.WriteStream,
    pluginsDir: path.join(root, "plugins"),
    sessionsDir: path.join(root, "sessions"),
    skillsRoots: [skillsRoot],
  });
  try {
    assert.ok(await waitUntil(() => tuiText(output).includes("Two Brothers")));
    const task = "@skill:checklist please verify";
    input.type(task);
    input.enter();
    assert.ok(await waitUntil(() => tuiText(output).includes("decision:"), 30_000));
    assert.ok(await waitUntil(() => tuiText(output).includes("turn completed")));
    const restored = restoreContext(new SessionStore(sessionFile));
    const taskEnvelopes = restored.events.filter(
      (event) => event.from === "user" && event.kind === "message" && event.payload.text === task,
    );
    assert.equal(taskEnvelopes.length, 1, "exactly one task envelope (no duplicate)");
    // Pre-append order: task first, then the canonical skill block.
    assert.equal(restored.events[0]?.payload.text, task);
    assert.ok(String(restored.events[1]?.payload.text ?? "").includes("<skill-loaded"));
    const transcript = restored.renderTranscript();
    assert.equal(transcript.match(/\[\[TASK\]\]/g)?.length, 1, "one [[TASK]] marker");
    assert.ok(
      transcript.startsWith(`[[TASK]]\n${task}\n[[/TASK]]\n\nContext events:`),
      "the pre-appended task is the rendered [[TASK]] block",
    );
  } finally {
    let settled = false;
    for (let press = 0; press < 8; press += 1) {
      input.key("escape");
      settled = await Promise.race([
        app.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 200)),
      ]);
      if (settled) break;
    }
    if (!settled) {
      const code = await Promise.race([
        app,
        new Promise<number>((resolve) => {
          // Only the hang fallback arms a timer; it is unref'd so it can never
          // keep the test process alive.
          setTimeout(() => resolve(-1), 10_000).unref();
        }),
      ]);
      assert.equal(code, 0, "the TUI did not exit after repeated Escape");
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// junior tool loop (ports WorkspaceToolsTest with fake tools)
// ---------------------------------------------------------------------------

test("work mode: junior executes tools, evidence rides in the deliverable", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tb-graph-"));
  try {
    const events: Array<Record<string, any>> = [];
    const writeExec = (name: string, args: Record<string, unknown>): string => {
      const rel = String(args.path ?? "");
      const target = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, String(args.content ?? ""));
      return JSON.stringify({
        tool: name,
        status: "ok",
        path: rel,
        diff: { added_lines: 1, removed_lines: 0, unified: `+${rel}` },
      });
    };
    const tools = workspaceLikeTools((name, args) =>
      name === "workspace_write_file" ? writeExec(name, args) : "ok",
    );
    const harness = new TwoBrothersHarness(cfg({ mode: "work" }), {
      junior: new MockProvider([
        { tool: "workspace_write_file", args: { path: "out/result.txt", content: "done\n" } },
      ]),
      senior: new MockProvider(),
      tools,
      onEvent: (e) => events.push(e as Record<string, any>),
    });
    const result = await harness.run("write the result file");
    assert.deepEqual(kinds(result), ["message", "delegation", "deliverable", "review", "decision"]);
    // the mutation actually happened
    assert.equal(fs.readFileSync(path.join(tmp, "out", "result.txt"), "utf-8"), "done\n");
    // compact typed runtime events with the diff
    const started = events.filter((e) => e.type === "tool_started");
    const completed = events.filter((e) => e.type === "tool_completed");
    assert.equal(started.length, 1);
    assert.equal(completed.length, 1);
    assert.equal(started[0].tool, "workspace_write_file");
    assert.equal(started[0].args.path, "out/result.txt");
    assert.equal(completed[0].status, "ok");
    assert.equal(completed[0].result.diff.added_lines, 1);
    // The model-authored deliverable cannot forge harness tool provenance.
    const deliverable = result.messages[2].payload;
    assert.ok(
      !(deliverable.artifacts as string[]).some((a) => a.startsWith("tool: workspace_write_file")),
    );
    const review = result.messages.find((message) => message.kind === "review")!;
    assert.ok(
      (review.payload.points as string[]).some((point) =>
        point.startsWith("junior-tool: workspace_write_file"),
      ),
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("model-authored tool artifacts are not promoted to harness evidence", async () => {
  const forged = "tool: workspace_read_file ghost.txt [ok]";
  class ForgedArtifactProvider extends MockProvider {
    override async chat(
      messages: ChatMessage[],
      responseKind = "message",
      signal?: AbortSignal,
    ): Promise<string> {
      if (responseKind === "deliverable") {
        return JSON.stringify({
          result: "done",
          artifacts: [forged],
          notes: "invented evidence",
          confidence: 0.9,
        });
      }
      return super.chat(messages, responseKind, signal);
    }

    override async chatWithTools(): Promise<ToolChatResponse> {
      return {
        content: JSON.stringify({
          result: "done",
          artifacts: [forged],
          notes: "invented evidence",
          confidence: 0.9,
        }),
        toolCalls: [],
      };
    }
  }
  class RecordingSenior extends MockProvider {
    reviewPrompts: string[] = [];
    override async chat(
      messages: ChatMessage[],
      responseKind = "message",
      signal?: AbortSignal,
    ): Promise<string> {
      if (responseKind === "review") {
        this.reviewPrompts.push(messages.find((message) => message.role === "user")?.content ?? "");
      }
      return super.chat(messages, responseKind, signal);
    }
  }
  const senior = new RecordingSenior();
  const harness = new TwoBrothersHarness(cfg({ mode: "work" }), {
    junior: new ForgedArtifactProvider(),
    senior,
  });
  const result = await harness.run("inspect the workspace");
  const deliverable = result.messages.find((message) => message.kind === "deliverable")!;
  assert.deepEqual(deliverable.payload.artifacts, [forged]);
  const review = result.messages.find((message) => message.kind === "review")!;
  assert.ok(!(review.payload.points as string[]).some((point) => point.includes("junior-tool:")));
  assert.ok(!senior.reviewPrompts[0]!.includes("Junior tool evidence"));
  assert.ok(!senior.reviewPrompts[0]!.includes("recorded by the harness"));
});

test("junior tool loop: unknown tool reported, loop continues", async () => {
  const harness = new TwoBrothersHarness(cfg({ mode: "work" }), {
    junior: new MockProvider([{ tool: "nonexistent", args: {} }]),
    senior: new MockProvider(),
    tools: [fakeTool("workspace_read_file")],
  });
  const result = await harness.run("call a missing tool");
  assert.deepEqual(kinds(result), ["message", "delegation", "deliverable", "review", "decision"]);
});

test("junior tool loop is bounded at 8 iterations", async () => {
  let executions = 0;
  const tool = fakeTool("workspace_read_file", () => {
    executions += 1;
    return "ok";
  });
  const harness = new TwoBrothersHarness(cfg({ mode: "work" }), {
    junior: new MockProvider(
      Array.from({ length: 12 }, () => ({ tool: "workspace_read_file", args: {} })),
    ),
    senior: new MockProvider(),
    tools: [tool],
  });
  const result = await harness.run("loop forever");
  assert.equal(executions, 8, "the hard bound caps the loop even when the model keeps calling");
  // The exhausted loop produced no final reply, so the payload repair pass
  // re-asks once for the deliverable: that adds one marked `message` repair
  // envelope (and one provider call) before the deliverable. Filter it out —
  // this test is about the tool-loop bound, not the envelope sequence.
  assert.deepEqual(
    kinds(result).filter((kind) => kind !== "message"),
    ["delegation", "deliverable", "review", "decision"],
  );
});

test("tool evidence is clipped and capped at 12 entries", async () => {
  let n = 0;
  const mk = (name: string): Tool =>
    fakeTool(name, () => {
      n += 1;
      return `result-${n}`;
    });
  const names = ["workspace_read_file", "workspace_list_dir", "workspace_search_text"];
  const harness = new TwoBrothersHarness(cfg({ mode: "work" }), {
    junior: new MultiCallProvider(6, names), // 6 rounds x 3 calls = 18 lines
    senior: new MockProvider(),
    tools: names.map(mk),
  });
  const result = await harness.run("lots of checks");
  const review = result.messages.find((message) => message.kind === "review")!;
  const toolLines = (review.payload.points as string[]).filter((line) =>
    line.startsWith("junior-tool: "),
  );
  assert.equal(toolLines.length, MAX_EVIDENCE_ENTRIES);
  for (const line of toolLines) {
    assert.ok(line.length <= "junior-tool: ".length + CLIP_EVIDENCE_CHARS);
  }
});

test("tool_started args are clipped and tool results compacted", async () => {
  const events: Array<Record<string, any>> = [];
  const longArg = "y".repeat(500);
  const longOut = "z".repeat(1000);
  const tool = fakeTool(
    "workspace_run_shell",
    () => JSON.stringify({ tool: "workspace_run_shell", status: "ok", stdout: longOut, exit_code: 0 }),
    "workspace",
  );
  const harness = new TwoBrothersHarness(cfg({ mode: "work" }), {
    junior: new MockProvider([{ tool: "workspace_run_shell", args: { command: longArg } }]),
    senior: new MockProvider(),
    tools: [tool],
    onEvent: (e) => events.push(e as Record<string, any>),
  });
  await harness.run("noisy output");
  const started = events.find((e) => e.type === "tool_started");
  const completed = events.find((e) => e.type === "tool_completed");
  assert.ok(started);
  assert.ok(completed);
  assert.equal((started.args.command as string).length, CLIP_ARG_CHARS);
  assert.equal((completed.result.stdout as string).length, 800);
});

test("a throwing onEvent consumer never breaks the run (fail-soft typed sink)", async () => {
  // The typed RuntimeEvent hook is an observability seam, exactly like the
  // additive stream sink: a broken consumer (pipe, SSE writer, serializer) must
  // not change the run's outcome or its envelopes.
  let calls = 0;
  const harness = new TwoBrothersHarness(cfg({ mode: "consult" }), {
    onEvent: (event) => {
      calls += 1;
      throw new Error(`runtime event consumer blew up on ${event.type}`);
    },
  });
  const result = await harness.run("events are observational");
  assert.equal(result.cancelled, false);
  assert.deepEqual(kinds(result), ["message", "consult", "proposal", "review", "decision"]);
  assert.ok(calls > 0, "the sink really was called (and threw)");
});

// ---------------------------------------------------------------------------
// senior verification (ports SeniorVerificationTest)
// ---------------------------------------------------------------------------

test("senior verifies the deliverable with the read-only tool slice", async () => {
  const events: Array<Record<string, any>> = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tb-graph-"));
  try {
    const exec = (name: string, args: Record<string, unknown>): string => {
      if (name === "workspace_write_file") {
        const target = path.join(tmp, String(args.path ?? ""));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, String(args.content ?? ""));
      }
      return JSON.stringify({ tool: name, status: "ok", path: String(args.path ?? "") });
    };
    const tools = workspaceLikeTools(exec);
    const senior = new ToolRecordingMock([
      { tool: "workspace_read_file", args: { path: "out/result.txt" } },
    ]);
    const harness = new TwoBrothersHarness(cfg({ mode: "work" }), {
      senior,
      junior: new MockProvider([
        { tool: "workspace_write_file", args: { path: "out/result.txt", content: "done\n" } },
      ]),
      tools,
      onEvent: (e) => events.push(e as Record<string, any>),
    });
    const result = await harness.run("write the result file");
    // no new envelope kinds: the verification rides inside the review
    assert.deepEqual(kinds(result), ["message", "delegation", "deliverable", "review", "decision"]);
    // the senior got only the read-only workspace slice (no write/edit/delete)
    // plus the shared built-in plan tool
    const verifyCalls = senior.seenToolNames.filter((names) => names.length > 0);
    assert.deepEqual(
      new Set(verifyCalls[verifyCalls.length - 1]),
      new Set([...SENIOR_VERIFY_TOOL_NAMES, TODO_TOOL_NAME]),
    );
    // tool events attribute activity to both brothers
    const actors = new Set(
      events.filter((e) => e.type === "tool_started" || e.type === "tool_completed").map((e) => e.actor),
    );
    assert.deepEqual(actors, new Set(["junior", "senior"]));
    const juniorCompleted = events.filter((e) => e.type === "tool_completed" && e.actor === "junior");
    const seniorCompleted = events.filter((e) => e.type === "tool_completed" && e.actor === "senior");
    assert.equal(juniorCompleted[0].tool, "workspace_write_file");
    assert.equal(seniorCompleted[0].tool, "workspace_read_file");
    // the review payload is grounded in the senior's actual checks
    const review = result.messages[3].payload;
    assert.equal(review.verdict, "accept");
    assert.ok((review.points as string[]).some((p) => p.startsWith("verify: workspace_read_file")));
    assert.match(String(review.notes), /verification/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("senior verification loop is bounded at 6 iterations", async () => {
  let executions = 0;
  const tools = [fakeTool("workspace_list_dir", () => {
    executions += 1;
    return "ok";
  })];
  const harness = new TwoBrothersHarness(cfg({ mode: "work" }), {
    junior: new MockProvider(),
    senior: new MockProvider(
      Array.from({ length: 10 }, () => ({ tool: "workspace_list_dir", args: {} })),
    ),
    tools,
  });
  const result = await harness.run("verify forever");
  assert.equal(executions, 6);
  assert.deepEqual(kinds(result), ["message", "delegation", "deliverable", "review", "decision"]);
});

test("no verify-slice tools skips verification (work mode, mutating belt only)", async () => {
  const events: Array<Record<string, any>> = [];
  const senior = new ToolRecordingMock();
  const harness = new TwoBrothersHarness(cfg({ mode: "work" }), {
    senior,
    junior: new MockProvider(),
    tools: [fakeTool("workspace_write_file", undefined, "workspace")],
    onEvent: (e) => events.push(e as Record<string, any>),
  });
  const result = await harness.run("no read-only tools here");
  assert.deepEqual(kinds(result), ["message", "delegation", "deliverable", "review", "decision"]);
  assert.equal(senior.seenToolNames.length, 0, "senior never entered a tool loop");
  assert.ok(!events.some((e) => e.actor === "senior"));
  const review = result.messages[3].payload;
  assert.ok(!(review.points as string[]).some((p) => p.startsWith("verify:")));
});

test("explicitly non-mutating plugin-style extra tools join the verify slice", async () => {
  const senior = new ToolRecordingMock();
  const harness = new TwoBrothersHarness(cfg({ mode: "work" }), {
    senior,
    junior: new MockProvider(),
    tools: [fakeTool("workspace_read_file")],
    seniorTools: [fakeTool("notes_save")],
  });
  await harness.run("senior with an extension tool");
  const verifyCalls = senior.seenToolNames.filter((names) => names.length > 0);
  assert.deepEqual(
    verifyCalls[verifyCalls.length - 1].sort(),
    ["notes_save", "workspace_read_file", TODO_TOOL_NAME].sort(),
  );
});

// ---------------------------------------------------------------------------
// revise loop / routing
// ---------------------------------------------------------------------------

test("revise verdict at max_rounds fails without a decision (options.maxRounds)", async () => {
  const harness = new TwoBrothersHarness(cfg({ mode: "consult" }), {
    senior: new ReviseProvider(),
    maxRounds: 2,
  });
  const ctx = new SharedContext();
  await assert.rejects(
    () => harness.run("rework the decision", ctx),
    /review did not accept after revision budget exhausted \(verdict: revise\)/,
  );
  const ks = kinds({ messages: ctx.events } as HarnessResult);
  assert.equal(ks.filter((kind) => kind === "review").length, 3);
  assert.equal(ks.filter((kind) => kind === "proposal").length, 3);
  assert.equal(ks.at(-1), "review");
  assert.ok(!ks.includes("decision"));
});

test("reject verdict with no revision budget fails without a decision", async () => {
  class RejectProvider extends MockProvider {
    override async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
      if (responseKind === "review") {
        await super.chat(messages, responseKind);
        return '{"verdict": "reject", "notes": "unsafe", "points": []}';
      }
      return super.chat(messages, responseKind);
    }
  }
  const harness = new TwoBrothersHarness(cfg({ mode: "consult" }), {
    senior: new RejectProvider(),
    maxRounds: 0,
  });
  const ctx = new SharedContext();
  await assert.rejects(
    () => harness.run("reject this plan", ctx),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(
        error.message,
        "review did not accept after revision budget exhausted (verdict: reject)",
      );
      assert.deepEqual(runFailureUsage(error), {
        model_calls: 3,
        input_tokens: 30,
        output_tokens: 15,
        cached_tokens: 0,
        cache_write_tokens: 0,
      });
      return true;
    },
  );
  const ks = kinds({ messages: ctx.events } as HarnessResult);
  assert.deepEqual(ks, ["message", "consult", "proposal", "review"]);
});

// ---------------------------------------------------------------------------
// usage snapshot (ports GraphUsageTest)
// ---------------------------------------------------------------------------

test("mock consult run aggregates usage onto the result", async () => {
  const harness = new TwoBrothersHarness(cfg({ mode: "consult" }));
  const result = await harness.run("Count the tokens");
  assert.deepEqual(result.usage, {
    model_calls: 4,
    input_tokens: 40,
    output_tokens: 20,
    cached_tokens: 0,
    cache_write_tokens: 0,
  });
});

test("mock work run aggregates usage", async () => {
  const harness = new TwoBrothersHarness(cfg({ mode: "work" }));
  const result = await harness.run("Delegate the tokens");
  assert.deepEqual(kinds(result), ["message", "delegation", "deliverable", "review", "decision"]);
  assert.equal(result.usage.model_calls, 4);
});

test("tool-loop calls count toward the usage snapshot", async () => {
  const harness = new TwoBrothersHarness(cfg({ mode: "work" }), {
    junior: new MockProvider([{ tool: "workspace_read_file", args: { path: "a.txt" } }]),
    senior: new MockProvider([{ tool: "workspace_list_dir", args: {} }]),
    tools: [fakeTool("workspace_read_file"), fakeTool("workspace_list_dir")],
  });
  const result = await harness.run("Count tool-loop tokens");
  // senior: delegation + 2 verify calls + review + decision = 5
  // junior: 2 tool-loop calls = 2
  assert.equal(result.usage.model_calls, 7);
  assert.equal(result.usage.input_tokens, 70);
  assert.equal(result.usage.output_tokens, 35);
});

test("custom providers without usage tracking report zeros", async () => {
  const bare: Provider = {
    async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
      return new MockProvider().chat(messages, responseKind);
    },
  };
  const harness = new TwoBrothersHarness(cfg({ mode: "consult" }), {
    senior: bare,
    junior: bare,
  });
  const result = await harness.run("No meters here");
  assert.deepEqual(result.usage, {
    model_calls: 0,
    input_tokens: 0,
    output_tokens: 0,
    cached_tokens: 0,
    cache_write_tokens: 0,
  });
});

test("a failed run's error carries the usage merged from successful calls", async () => {
  const harness = new TwoBrothersHarness(cfg({ mode: "consult" }), {
    senior: new FailAfterOneCallProvider(),
  });
  await assert.rejects(
    () => harness.run("fail after one successful call"),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      // the real failure is not swallowed or reworded
      assert.equal(error.message, "provider failed after one call");
      assert.ok("usage" in error, "the failed error carries usage");
      // additive: the property stays out of enumeration/JSON
      assert.equal(Object.prototype.propertyIsEnumerable.call(error, "usage"), false);
      const failure = error as HarnessRunFailure;
      // the first senior call (10/5) plus the junior's one call (10/5); the
      // failing senior call added nothing.
      assert.deepEqual(failure.usage, {
        model_calls: 2,
        input_tokens: 20,
        output_tokens: 10,
        cached_tokens: 0,
        cache_write_tokens: 0,
      });
      assert.deepEqual(runFailureUsage(error), failure.usage);
      return true;
    },
  );
});

test("a run failing before any provider call attaches zero usage", async () => {
  const failing: Provider = {
    async chat(): Promise<string> {
      throw new Error("no successful calls");
    },
  };
  const harness = new TwoBrothersHarness(cfg({ mode: "consult" }), { senior: failing });
  await assert.rejects(
    () => harness.run("fail immediately"),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "no successful calls");
      const failure = error as HarnessRunFailure;
      // tracked providers report zeros; nothing is invented
      assert.deepEqual(failure.usage, {
        model_calls: 0,
        input_tokens: 0,
        output_tokens: 0,
        cached_tokens: 0,
        cache_write_tokens: 0,
      });
      return true;
    },
  );
});

// ---------------------------------------------------------------------------
// cancellation (ports CancellationTest)
// ---------------------------------------------------------------------------

test("cancel before the start raises and writes nothing", async () => {
  const controller = new AbortController();
  controller.abort();
  const ctx = new SharedContext();
  const harness = new TwoBrothersHarness(cfg({ mode: "consult" }), { signal: controller.signal });
  await assert.rejects(() => harness.run("must not start", ctx), ProviderAbortError);
  assert.equal(ctx.events.length, 0);
});

test("cancel mid-run returns the partial envelopes", async () => {
  const controller = new AbortController();
  const cancelAfterAnswer: Provider = {
    async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
      controller.abort(); // stop before the *next* model call
      return new MockProvider().chat(messages, responseKind);
    },
  };
  const harness = new TwoBrothersHarness(cfg({ mode: "consult" }), {
    junior: cancelAfterAnswer,
    signal: controller.signal,
  });
  const result = await harness.run("partial run");
  assert.equal(result.cancelled, true);
  // user message + consult + proposal were emitted before the stop took
  // effect at the next check (before senior_review)
  assert.deepEqual(kinds(result), ["message", "consult", "proposal"]);
  assert.deepEqual(result.decision, {});
  assert.ok(result.errors.includes("stopped by operator"));
  // no partial state beyond the envelopes already appended
  assert.equal(result.context.events.length, 3);
});

test("cancel after a revise round reports the rounds completed before the stop", async () => {
  const controller = new AbortController();
  let reviewCalls = 0;
  const senior: Provider = {
    async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
      if (responseKind === "review") {
        reviewCalls += 1;
        if (reviewCalls === 2) {
          // the revise round completed (junior_revise already counted it);
          // the operator stops the run at this next review call
          controller.abort();
          throw new ProviderAbortError();
        }
        return '{"verdict": "revise", "notes": "needs rework", "points": []}';
      }
      return new MockProvider().chat(messages, responseKind);
    },
  };
  const harness = new TwoBrothersHarness(cfg({ mode: "consult", maxRounds: 3 }), {
    senior,
    signal: controller.signal,
  });
  const result = await harness.run("rework then stop");
  assert.equal(result.cancelled, true);
  // one full revise iteration finished before the stop; the cancelled result
  // must report it, not zero
  assert.equal(result.rounds, 1);
  // the in-flight review envelope is never appended: the stop took effect
  // inside that node's provider call
  assert.deepEqual(
    kinds(result),
    ["message", "consult", "proposal", "review", "proposal"],
  );
});

// ---------------------------------------------------------------------------
// same-session serialization (RunManager rule, ported as an in-process mutex)
// ---------------------------------------------------------------------------

test("concurrent runs on one context serialize (seq stays dense)", async () => {
  const ctx = new SharedContext();
  let releaseSenior!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseSenior = resolve;
  });
  class GatedSenior extends MockProvider {
    override async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
      if (responseKind === "consult") await gate;
      return super.chat(messages, responseKind);
    }
  }
  const harness = new TwoBrothersHarness(cfg({ mode: "consult" }), {
    senior: new GatedSenior(),
  });
  const first = harness.run("task one", ctx);
  await tick();
  await tick();
  const second = harness.run("task two", ctx);
  await tick();
  await tick();
  assert.equal(
    ctx.events.length,
    1,
    "the second run must wait for the session mutex before appending",
  );
  releaseSenior();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.cancelled, false);
  assert.equal(b.cancelled, false);
  assert.deepEqual(
    ctx.events.map((e) => e.seq),
    Array.from({ length: 10 }, (_, i) => i + 1),
    "no interleaved appends: seq stays dense",
  );
});

test("concurrent runs on one session-backed context serialize and leave a clean JSONL", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tb-graph-"));
  try {
    const store = new SessionStore(path.join(tmp, "s.jsonl"));
    const ctx = new SharedContext(store);
    let releaseSenior!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSenior = resolve;
    });
    class GatedSenior extends MockProvider {
      override async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
        if (responseKind === "consult") await gate;
        return super.chat(messages, responseKind);
      }
    }
    const harness = new TwoBrothersHarness(cfg({ mode: "consult" }), {
      senior: new GatedSenior(),
    });
    const first = harness.run("task one", ctx);
    await tick();
    await tick();
    const second = harness.run("task two", ctx);
    await tick();
    await tick();
    assert.equal(ctx.events.length, 1, "the second run must wait for the session mutex");
    releaseSenior();
    await Promise.all([first, second]);
    const loaded = store.load();
    assert.deepEqual(
      loaded.map((e) => e.seq),
      Array.from({ length: 10 }, (_, i) => i + 1),
    );
    assert.equal(loaded[0].payload.text, "task one");
    assert.equal(loaded[5].payload.text, "task two");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
