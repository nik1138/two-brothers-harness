/**
 * Read-only helper subagents: the child store, the bounded runner, and the
 * Senior's model-facing tool. No network: providers are scripted in-process.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { resolveConfig } from "../src/config.ts";
import { SharedContext } from "../src/context.ts";
import { TwoBrothersHarness } from "../src/harness.ts";
import { SessionStore } from "../src/session.ts";
import {
  MockProvider,
  UsageTracker,
  type Provider,
  type Tool,
  type ToolChatOptions,
  type ToolChatResponse,
} from "../src/provider.ts";
import {
  deriveSubagentLabel,
  isSubagentId,
  newSubagentId,
  preflightSubagentContext,
  preflightSubagentResponse,
  runSubagent,
  SUBAGENT_CONTEXT_MAX_CHARS,
  SUBAGENT_MAX_TASK_CHARS,
  SUBAGENT_SYSTEM_PROMPT,
  SUBAGENT_TOOL_DESCRIPTION,
  SUBAGENT_TOOL_NAME,
  SUBAGENT_TOOL_PARAMETERS,
  SUBAGENT_TOOL_RESULT_MAX_CHARS,
  subagentPreflightError,
  subagentUsageRollup,
  SubagentStore,
  type SubagentPreflightMetadata,
  type SubagentRunOptions,
  type SubagentTranscriptEntry,
} from "../src/subagent.ts";
import { clipBlock } from "../src/runevents.ts";
import type { RuntimeEvent } from "../src/runevents.ts";

function tmpdir(): { root: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-subagent-"));
  return {
    root,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function fakeTool(
  name: string,
  execute: (args: Record<string, unknown>) => string | Promise<string> = () => "ok",
): Tool {
  return {
    name,
    description: `fake ${name}`,
    parameters: { type: "object", properties: {} },
    execute,
  };
}

/** A MockProvider that records the exact belt each tool-loop call offered. */
class RecordingMock extends MockProvider {
  seenToolNames: string[][] = [];
  readonly transcripts: string[] = [];

  override async chatWithTools(
    messages: Parameters<MockProvider["chatWithTools"]>[0],
    tools: Tool[],
    options: ToolChatOptions = {},
  ): Promise<ToolChatResponse> {
    this.seenToolNames.push(tools.map((tool) => tool.name));
    this.transcripts.push(JSON.stringify(messages));
    return super.chatWithTools(messages, tools, options);
  }
}

/** A provider that counts dispatches and returns one deliberately shaped reply. */
class CountingProvider implements Provider {
  private readonly usage = new UsageTracker();
  private readonly reply: unknown;
  calls = 0;

  constructor(reply: unknown) {
    this.reply = reply;
  }

  usageSnapshot() {
    return this.usage.snapshot();
  }

  async chat(): Promise<string> {
    this.calls += 1;
    return this.reply as string;
  }

  async chatWithTools(): Promise<ToolChatResponse> {
    this.calls += 1;
    return this.reply as ToolChatResponse;
  }
}

async function runPreflightChild(
  provider: Provider,
  overrides: Partial<SubagentRunOptions> = {},
) {
  return runSubagent({
    id: newSubagentId(),
    task: "Inspect the child context.",
    role: "junior",
    provider,
    tools: [],
    systemPrompt: SUBAGENT_SYSTEM_PROMPT,
    ...overrides,
  });
}

function assertBoundedPreflight(
  value: SubagentPreflightMetadata | undefined,
  code: string,
  stage: "initial" | "response",
): SubagentPreflightMetadata {
  assert.ok(value);
  assert.equal(value.code, code);
  assert.equal(value.stage, stage);
  assert.deepEqual(Object.keys(value).sort(), [
    "code",
    "limit",
    "measured",
    "source",
    "stage",
    "unit",
  ]);
  assert.ok(JSON.stringify(value).length < 300);
  return value;
}

/** First call asks for a read; second call reports. */
class ToolThenTextProvider implements Provider {
  private readonly usage = new UsageTracker();
  calls = 0;

  usageSnapshot() {
    return this.usage.snapshot();
  }

  async chat(): Promise<string> {
    this.usage.record(1, 1);
    return "plain reply";
  }

  async chatWithTools(
    _messages: Parameters<NonNullable<Provider["chatWithTools"]>>[0],
    tools: Tool[],
  ): Promise<ToolChatResponse> {
    this.calls += 1;
    this.usage.record(10, 5, 3);
    if (this.calls === 1) {
      assert.ok(tools.some((tool) => tool.name === "workspace_read_file"));
      return {
        content: "",
        toolCalls: [
          {
            id: "call-1",
            name: "workspace_read_file",
            args: { path: "notes.txt" },
          },
        ],
      };
    }
    return { content: "The file says hello.", toolCalls: [] };
  }
}

test("subagent ids are safe tokens and labels stay one line", () => {
  const id = newSubagentId();
  assert.equal(isSubagentId(id), true);
  assert.equal(isSubagentId("../../etc/passwd"), false);
  assert.equal(isSubagentId("sub-XYZ"), false);
  assert.equal(deriveSubagentLabel("  Inspect   the auth flow\nand report "), "Inspect the auth flow and report");
  assert.equal(deriveSubagentLabel("x".repeat(100)).endsWith("…"), true);
});

test("the child store round-trips meta, transcript, usage and terminal state", () => {
  const { root, cleanup } = tmpdir();
  try {
    const store = new SubagentStore(path.join(root, "subagents"));
    const id = newSubagentId();
    store.begin({
      id,
      parent_session: "parent.jsonl",
      label: "Read auth",
      role: "junior",
      model: "lfm3-1.7b",
      task: "Inspect src/auth.ts and report the exported functions.",
      started_at: 1_000,
    });
    store.append(id, {
      type: "message",
      role: "user",
      text: "Inspect src/auth.ts and report the exported functions.",
      at: 1_000,
    });
    store.append(id, {
      type: "tool",
      tool: "workspace_read_file",
      status: "completed",
      args: { path: "src/auth.ts" },
      result: "export function login() {}",
      at: 1_010,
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

    const detail = store.get(id);
    assert.ok(detail);
    assert.equal(detail.status, "completed");
    assert.equal(detail.parent_session, "parent.jsonl");
    assert.equal(detail.label, "Read auth");
    assert.equal(detail.role, "junior");
    assert.equal(detail.model, "lfm3-1.7b");
    assert.equal(detail.duration_ms, 30);
    assert.equal(detail.transcript.length, 3);
    const toolRow = detail.transcript[1];
    assert.equal(toolRow?.type, "tool");
    assert.equal(toolRow.type === "tool" ? toolRow.tool : undefined, "workspace_read_file");
    assert.equal(toolRow.type === "tool" ? toolRow.status : undefined, "completed");
    assert.equal(detail.usage?.cached_tokens, 4);
    assert.equal(detail.last_activity?.kind, "status");
    assert.equal(detail.last_activity?.status, "completed");

    const rows = store.list("parent.jsonl");
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.id, id);
    assert.equal(rows[0]?.result, "It exports login().");

    assert.equal(store.list("other.jsonl").length, 0);
    assert.equal(store.deleteForSession("parent.jsonl"), 1);
    assert.equal(store.get(id), null);
  } finally {
    cleanup();
  }
});

test("a torn child-log tail is skipped and an invalid id is never a path", () => {
  const { root, cleanup } = tmpdir();
  try {
    const directory = path.join(root, "subagents");
    const store = new SubagentStore(directory);
    const id = newSubagentId();
    store.begin({
      id,
      parent_session: "parent.jsonl",
      label: "Torn",
      role: "junior",
      model: "m",
      task: "Check the torn tail.",
      started_at: 5,
    });
    fs.appendFileSync(path.join(directory, `${id}.jsonl`), '{"type":"message"', "utf-8");
    const detail = store.get(id);
    assert.ok(detail);
    assert.equal(detail.status, "running");
    assert.equal(detail.transcript.length, 0);
    assert.equal(store.get("../../etc/passwd"), null);
  } finally {
    cleanup();
  }
});

test("the runner loops through a read-only tool and returns a bounded report", async () => {
  const { root, cleanup } = tmpdir();
  try {
    const directory = path.join(root, "subagents");
    const store = new SubagentStore(directory);
    const id = newSubagentId();
    store.begin({
      id,
      parent_session: "parent.jsonl",
      label: "Read notes",
      role: "junior",
      model: "m",
      task: "Read notes.txt.",
      started_at: 1,
    });
    const provider = new ToolThenTextProvider();
    const events: string[] = [];
    const result = await runSubagent({
      id,
      task: "Read notes.txt.",
      role: "junior",
      provider,
      tools: [fakeTool("workspace_read_file", () => "hello")],
      systemPrompt: SUBAGENT_SYSTEM_PROMPT,
      onEvent: (event) => events.push(event.kind),
      onTranscript: (entry) => store.append(id, entry),
    });
    store.finish(id, {
      status: result.status,
      ended_at: Date.now(),
      result: result.text,
      usage: result.usage,
    });
    assert.equal(result.status, "completed");
    assert.equal(result.text, "The file says hello.");
    assert.equal(result.toolCalls, 1);
    assert.equal(result.usage.model_calls, 2);
    assert.deepEqual(events, ["tool", "tool", "message", "status"]);
    const detail = store.get(id);
    assert.ok(detail);
    assert.equal(detail.status, "completed");
    assert.equal(detail.transcript.filter((entry) => entry.type === "tool").length, 2);
    const completedRow = detail.transcript.find(
      (entry) => entry.type === "tool" && entry.status === "completed",
    );
    assert.ok(completedRow?.type === "tool");
    assert.equal(completedRow.result, "hello");
  } finally {
    cleanup();
  }
});

/** First call asks for a huge read; second call reports. Captures both requests. */
class HugeToolProvider implements Provider {
  private readonly usage = new UsageTracker();
  calls = 0;
  readonly seenMessages: unknown[] = [];

  usageSnapshot() {
    return this.usage.snapshot();
  }

  async chat(): Promise<string> {
    this.usage.record(1, 1);
    return "plain reply";
  }

  async chatWithTools(
    messages: Parameters<NonNullable<Provider["chatWithTools"]>>[0],
    _tools: Tool[],
  ): Promise<ToolChatResponse> {
    this.calls += 1;
    this.seenMessages.push(messages);
    this.usage.record(10, 5, 3);
    if (this.calls === 1) {
      return {
        content: "",
        toolCalls: [{ id: "call-1", name: "big_read", args: {} }],
      };
    }
    return { content: "Summarized the blob.", toolCalls: [] };
  }
}

test("child tool results stay bounded inside the conversation, not just on the wire", async () => {
  const { root, cleanup } = tmpdir();
  try {
    const store = new SubagentStore(path.join(root, "subagents"));
    const id = newSubagentId();
    store.begin({
      id,
      parent_session: "parent.jsonl",
      label: "Read blob",
      role: "junior",
      model: "m",
      task: "Read the blob.",
      started_at: 1,
    });
    const provider = new HugeToolProvider();
    const entries: SubagentTranscriptEntry[] = [];
    const result = await runSubagent({
      id,
      task: "Read the blob.",
      role: "junior",
      provider,
      tools: [fakeTool("big_read", () => "x".repeat(100_000))],
      systemPrompt: SUBAGENT_SYSTEM_PROMPT,
      onTranscript: (entry) => {
        store.append(id, entry);
        entries.push(entry);
      },
    });
    store.finish(id, {
      status: result.status,
      ended_at: Date.now(),
      result: result.text,
      usage: result.usage,
    });
    assert.equal(result.status, "completed");

    // The single bounded copy: what the next provider request carries must be
    // exactly what the emitted/persisted transcript row carries.
    const expected = clipBlock("x".repeat(100_000), SUBAGENT_TOOL_RESULT_MAX_CHARS);
    assert.equal(expected.length, SUBAGENT_TOOL_RESULT_MAX_CHARS);
    assert.equal(expected.endsWith("…"), true);

    assert.equal(provider.seenMessages.length, 2);
    const followUpRequest = provider.seenMessages[1] as Array<{
      role: string;
      content?: string;
    }>;
    const toolMessage = followUpRequest.find((message) => message.role === "tool");
    assert.ok(toolMessage);
    assert.equal(toolMessage.content, expected);

    const completedRow = entries.find(
      (entry) => entry.type === "tool" && entry.status === "completed",
    );
    assert.ok(completedRow?.type === "tool");
    assert.equal(completedRow.result, expected);

    const detail = store.get(id);
    assert.ok(detail);
    const persistedRow = detail.transcript.find(
      (entry) => entry.type === "tool" && entry.status === "completed",
    );
    assert.ok(persistedRow?.type === "tool");
    assert.equal(persistedRow.result, expected);
  } finally {
    cleanup();
  }
});

test("the runner reports a cancelled parent signal and a provider failure honestly", async () => {
  const abort = new AbortController();
  abort.abort();
  const cancelled = await runSubagent({
    id: newSubagentId(),
    task: "Do not start.",
    role: "junior",
    provider: new MockProvider([{ text: "never" }]),
    tools: [],
    systemPrompt: SUBAGENT_SYSTEM_PROMPT,
    signal: abort.signal,
  });
  assert.equal(cancelled.status, "cancelled");
  assert.match(cancelled.error ?? "", /stopped by operator/);

  const failing: Provider = {
    async chat() {
      throw new Error("upstream exploded");
    },
  };
  const failed = await runSubagent({
    id: newSubagentId(),
    task: "Read a file.",
    role: "junior",
    provider: failing,
    tools: [],
    systemPrompt: SUBAGENT_SYSTEM_PROMPT,
  });
  assert.equal(failed.status, "failed");
  assert.match(failed.error ?? "", /upstream exploded/);
});

test("an oversized child system prompt is refused before any provider or tool call", async () => {
  const provider = new CountingProvider("must not dispatch");
  let toolCalls = 0;
  const secret = "SYSTEM-BODY-MUST-NOT-LEAK";
  const result = await runPreflightChild(provider, {
    systemPrompt: `${secret}${"s".repeat(SUBAGENT_CONTEXT_MAX_CHARS)}`,
    tools: [
      fakeTool("workspace_read_file", () => {
        toolCalls += 1;
        return "must not execute";
      }),
    ],
  });

  assert.equal(result.status, "failed");
  assert.equal(provider.calls, 0);
  assert.equal(toolCalls, 0);
  const preflight = assertBoundedPreflight(result.preflight, "context_too_large", "initial");
  assert.equal(preflight.source, "system");
  assert.equal(preflight.limit, SUBAGENT_CONTEXT_MAX_CHARS);
  assert.ok(preflight.measured > SUBAGENT_CONTEXT_MAX_CHARS);
  assert.equal(result.error, subagentPreflightError(preflight));
  assert.ok((result.error?.length ?? 0) < 200);
  assert.equal(result.error?.includes(secret), false);
  assert.equal(result.text, "");
});

test("an oversized child task is refused with a bounded diagnostic and no dispatch", async () => {
  const provider = new CountingProvider("must not dispatch");
  const secret = "TASK-BODY-MUST-NOT-LEAK";
  const task = `${secret}${"t".repeat(SUBAGENT_MAX_TASK_CHARS)}`;
  const result = await runPreflightChild(provider, { task });

  assert.equal(result.status, "failed");
  assert.equal(provider.calls, 0);
  const preflight = assertBoundedPreflight(result.preflight, "task_too_large", "initial");
  assert.equal(preflight.source, "task");
  assert.equal(preflight.measured, task.length);
  assert.equal(preflight.limit, SUBAGENT_MAX_TASK_CHARS);
  assert.equal(preflight.unit, "utf16_chars");
  assert.equal(result.error, subagentPreflightError(preflight));
  assert.equal(result.error?.includes(secret), false);
});

test("malformed or unsupported child content is refused before dispatch", async () => {
  let toolCalls = 0;
  const cyclic: Record<string, unknown> = { type: "object" };
  cyclic.self = cyclic;
  const malformedTool = fakeTool("workspace_read_file", () => {
    toolCalls += 1;
    return "must not execute";
  });
  malformedTool.parameters = cyclic;

  const cases: Array<{
    overrides: Partial<SubagentRunOptions>;
    code: string;
    source: string;
  }> = [
    { overrides: { task: "   " }, code: "invalid_task", source: "task" },
    {
      overrides: { systemPrompt: {} as unknown as string },
      code: "invalid_system_prompt",
      source: "system",
    },
    { overrides: { tools: [malformedTool] }, code: "invalid_tools", source: "tools" },
  ];
  for (const entry of cases) {
    const provider = new CountingProvider("must not dispatch");
    const result = await runPreflightChild(provider, entry.overrides);
    assert.equal(result.status, "failed");
    assert.equal(provider.calls, 0);
    assert.equal(toolCalls, 0);
    const preflight = assertBoundedPreflight(result.preflight, entry.code, "initial");
    assert.equal(preflight.source, entry.source);
    assert.equal(result.error, subagentPreflightError(preflight));
  }
});

test("task and canonical child-context limits are inclusive at the exact boundary", async () => {
  const task = "t".repeat(SUBAGENT_MAX_TASK_CHARS);
  const seedPrompt = "s";
  const seedMessages = [
    { role: "system", content: seedPrompt },
    { role: "user", content: `Task from the Senior:\n${task}` },
  ];
  const seedInitial = preflightSubagentContext({
    task,
    systemPrompt: seedPrompt,
    tools: [],
  });
  assert.ok(seedInitial.ok);
  const exactInitialPrompt = "s".repeat(SUBAGENT_CONTEXT_MAX_CHARS - seedInitial.chars + 1);
  const exactInitial = preflightSubagentContext({
    task,
    systemPrompt: exactInitialPrompt,
    tools: [],
  });
  assert.ok(exactInitial.ok);
  assert.equal(exactInitial.chars, SUBAGENT_CONTEXT_MAX_CHARS);

  const seedResponse = preflightSubagentResponse("ok", {
    task,
    systemPrompt: seedPrompt,
    tools: [],
    messages: seedMessages,
    expectedResponse: "text",
  });
  assert.ok(seedResponse.ok);
  const systemPrompt = "s".repeat(SUBAGENT_CONTEXT_MAX_CHARS - seedResponse.chars + 1);
  const exactResponse = preflightSubagentResponse("ok", {
    task,
    systemPrompt,
    tools: [],
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: `Task from the Senior:\n${task}` },
    ],
    expectedResponse: "text",
  });
  assert.ok(exactResponse.ok);
  assert.equal(exactResponse.chars, SUBAGENT_CONTEXT_MAX_CHARS);

  const provider = new CountingProvider("ok");
  const result = await runPreflightChild(provider, { task, systemPrompt });
  assert.equal(result.status, "completed");
  assert.equal(result.text, "ok");
  assert.equal(result.preflight, undefined);
  assert.equal(provider.calls, 1);
});

test("multiple follow-ups are charged once against the canonical child budget", async () => {
  const task = "Inspect the child context.";
  const firstText = "a".repeat(500);
  const secondText = "b".repeat(500);
  const firstBlock = `Follow-up from the operator:\n${firstText}`;
  const secondBlock = `Follow-up from the Senior:\n${secondText}`;
  const combined = `${firstBlock}\n\n${secondBlock}`;
  let toolCalls = 0;
  const tool = fakeTool("workspace_read_file", () => {
    toolCalls += 1;
    return "ok";
  });
  const seedMessages = [
    { role: "system", content: "s" },
    { role: "user", content: `Task from the Senior:\n${task}` },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "call-1", name: "workspace_read_file", args: { path: "notes.txt" } }],
    },
    { role: "tool", content: "ok", toolCallId: "call-1" },
    { role: "user", content: combined },
  ];
  const seed = preflightSubagentContext({
    task,
    systemPrompt: "s",
    tools: [tool],
    messages: seedMessages,
    stage: "dispatch",
  });
  assert.ok(seed.ok);
  // Leave 100 canonical chars for the final assistant response. Counting the
  // first follow-up twice would exceed the cap and drop the second one.
  const systemPrompt = "s".repeat(SUBAGENT_CONTEXT_MAX_CHARS - 100 - seed.chars + 1);
  const exact = preflightSubagentContext({
    task,
    systemPrompt,
    tools: [tool],
    messages: seedMessages.map((message) =>
      message.role === "system" ? { ...message, content: systemPrompt } : message,
    ),
    stage: "dispatch",
  });
  assert.ok(exact.ok);
  assert.equal(exact.chars, SUBAGENT_CONTEXT_MAX_CHARS - 100);

  const entries: SubagentTranscriptEntry[] = [];
  const provider = new ToolThenTextProvider();
  const result = await runPreflightChild(provider, {
    task,
    systemPrompt,
    tools: [tool],
    takeFollowUps: () => [
      { text: firstText, from: "operator", at: 1 },
      { text: secondText, from: "senior", at: 2 },
    ],
    onTranscript: (event) => entries.push(event),
  });
  assert.equal(result.status, "completed");
  assert.equal(result.text, "The file says hello.");
  assert.equal(provider.calls, 2);
  assert.equal(toolCalls, 1);
  assert.deepEqual(result.followups, { delivered: 2, dropped: 0 });
  assert.deepEqual(
    entries
      .filter((event) => event.type === "message" && event.origin !== undefined)
      .map((event) => (event.type === "message" ? event.text : "")),
    [firstText, secondText],
  );
});

test("oversized or malformed child responses are rejected before persistence or tools", async () => {
  const cyclicArgs: Record<string, unknown> = {};
  cyclicArgs.self = cyclicArgs;
  const cases = [
    {
      code: "context_too_large",
      reply: {
        content: "r".repeat(SUBAGENT_CONTEXT_MAX_CHARS),
        toolCalls: [{ id: "call-1", name: "workspace_read_file", args: { path: "big.txt" } }],
      },
    },
    {
      code: "invalid_tool_call",
      reply: {
        content: "",
        toolCalls: [{ id: "call-1", name: "workspace_read_file", args: cyclicArgs }],
      },
    },
  ];
  for (const entry of cases) {
    let toolCalls = 0;
    const entries: SubagentTranscriptEntry[] = [];
    const provider = new CountingProvider(entry.reply);
    const result = await runPreflightChild(provider, {
      tools: [
        fakeTool("workspace_read_file", () => {
          toolCalls += 1;
          return "must not execute";
        }),
      ],
      onTranscript: (event) => entries.push(event),
    });
    assert.equal(result.status, "failed");
    assert.equal(provider.calls, 1);
    assert.equal(toolCalls, 0);
    const preflight = assertBoundedPreflight(result.preflight, entry.code, "response");
    assert.equal(result.error, subagentPreflightError(preflight));
    assert.equal(
      entries.some(
        (event) => event.type === "tool" || (event.type === "message" && event.role === "assistant"),
      ),
      false,
    );
  }
});

test("the Senior's subagent tool runs one isolated child and reports it", async () => {
  const { root, cleanup } = tmpdir();
  try {
    const store = new SubagentStore(path.join(root, "subagents"));
    const events: RuntimeEvent[] = [];
    const senior = new RecordingMock([
      { tool: SUBAGENT_TOOL_NAME, args: { task: "Inspect the notes file." } },
    ]);
    const junior = new MockProvider();
    const child = new RecordingMock([
      { tool: "workspace_read_file", args: { path: "notes.txt" } },
      { text: "The notes file says hello." },
    ]);
    const readTool = { ...fakeTool("workspace_read_file", () => "hello"), mutability: "none" as const };
    const writeTool = fakeTool("workspace_write_file", () => "should not be offered");
    const shellTool = fakeTool("workspace_run_shell", () => "should not be offered");
    const harness = new TwoBrothersHarness(resolveConfig({ provider: "mock" }), {
      senior,
      junior,
      toolScopes: {
        shared: [readTool, writeTool, shellTool],
      },
      subagents: {
        store,
        parentSession: "parent.jsonl",
        providerFactory: () => child,
      },
      onEvent: (event) => events.push(event),
    });
    const parentStore = new SessionStore(path.join(root, "parent.jsonl"));
    const result = await harness.run("Plan a migration", new SharedContext(parentStore));

    assert.equal(result.cancelled, false);
    const started = events.filter((event) => event.type === "subagent_started");
    assert.equal(started.length, 1);
    assert.equal((started[0] as { role?: string }).role, "junior");
    assert.ok(events.some((event) => event.type === "subagent_activity"));
    const completed = events.filter((event) => event.type === "subagent_completed");
    assert.equal(completed.length, 1);
    assert.equal((completed[0] as { status?: string }).status, "completed");

    const rows = store.list("parent.jsonl");
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.status, "completed");
    assert.match(rows[0]?.result ?? "", /notes file says hello/);
    assert.equal(rows[0]?.usage?.model_calls, 2);
    const childDetail = store.get(rows[0]!.id);
    assert.ok(childDetail);
    assert.ok(
      childDetail.transcript.some(
        (entry) => entry.type === "tool" && entry.tool === "workspace_read_file",
      ),
    );

    // No workspace is bound here, so the child keeps the phase-1 injection
    // fallback: workspace reads only, never mutation tools, recursion or the
    // display-only plan tool. A workspace-bound child gets the full belt
    // (tests/subagentmutating.test.ts).
    const childBelt = child.seenToolNames.at(-1) ?? [];
    assert.ok(childBelt.includes("workspace_read_file"));
    assert.equal(childBelt.includes("workspace_write_file"), false);
    assert.equal(childBelt.includes("workspace_run_shell"), false);
    assert.equal(childBelt.includes(SUBAGENT_TOOL_NAME), false);
    assert.equal(childBelt.includes("todo_write"), false);
    for (const request of child.transcripts) {
      assert.equal(request.includes("Plan a migration"), false);
      assert.equal(request.includes("[[TASK]]"), false);
    }
    // The parent total stays the brothers' total; the child provider is fresh.
    assert.ok(result.usage.model_calls > rows[0]!.usage!.model_calls);
  } finally {
    cleanup();
  }
});

test("a configured helper route sets the child model independently of the role", async () => {
  const { root, cleanup } = tmpdir();
  try {
    const store = new SubagentStore(path.join(root, "subagents"));
    const events: RuntimeEvent[] = [];
    const senior = new RecordingMock([
      { tool: SUBAGENT_TOOL_NAME, args: { task: "Check the configured helper." } },
    ]);
    const harness = new TwoBrothersHarness(resolveConfig({ provider: "mock" }), {
      senior,
      junior: new MockProvider(),
      subagents: {
        store,
        parentSession: "parent.jsonl",
        endpoint: {
          provider: "mock",
          baseUrl: "http://127.0.0.1:9/v1",
          apiKey: "",
          model: "helper-model",
          kind: "openai-compatible",
        },
      },
      onEvent: (event) => events.push(event),
    });
    const result = await harness.run("Plan a migration", new SharedContext());
    assert.equal(result.cancelled, false);
    const started = events.find((event) => event.type === "subagent_started") as
      | { model?: string; role?: string }
      | undefined;
    assert.equal(started?.model, "helper-model");
    assert.equal(started?.role, "junior");
    const rows = store.list("parent.jsonl");
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.model, "helper-model");
    assert.equal(rows[0]?.status, "completed");
    // The synchronous subagent tool result (the reply to the first call)
    // carries the route model too — the no-override path resolves it.
    const messages = JSON.parse(senior.transcripts[1] ?? "[]") as {
      toolCallId?: string;
      content?: unknown;
    }[];
    const spawnResult = JSON.parse(
      String(messages.find((entry) => entry.toolCallId === "call-1")?.content ?? "{}"),
    ) as { model?: string; status?: string };
    assert.equal(spawnResult.model, "helper-model");
    assert.equal(spawnResult.status, "completed");
  } finally {
    cleanup();
  }
});

// --------------------------------------------------------------------------- //
// slice C: meta.provider_kind + the pure usage roll-up
// --------------------------------------------------------------------------- //

/** One delegation run against a helper route with the given wire family. */
async function spawnWithKind(
  store: SubagentStore,
  kind: string | undefined,
): Promise<void> {
  const senior = new RecordingMock([
    { tool: SUBAGENT_TOOL_NAME, args: { task: "Check the helper route kind." } },
  ]);
  const harness = new TwoBrothersHarness(resolveConfig({ provider: "mock" }), {
    senior,
    junior: new MockProvider(),
    subagents: {
      store,
      parentSession: "parent.jsonl",
      endpoint: {
        provider: "mock",
        baseUrl: "http://127.0.0.1:9/v1",
        apiKey: "",
        model: "helper-model",
        ...(kind !== undefined ? { kind } : {}),
      },
    },
  });
  const result = await harness.run("Plan a migration", new SharedContext());
  assert.equal(result.cancelled, false);
}

test("meta.provider_kind is omitted when equal to the role kind and present when different", async () => {
  const { root, cleanup } = tmpdir();
  try {
    const store = new SubagentStore(path.join(root, "subagents"));
    // The role's resolved kind on a bare mock config is "openai-compatible";
    // a route with the same kind records nothing (exactly like `background`).
    await spawnWithKind(store, "openai-compatible");
    const equal = store.list("parent.jsonl");
    assert.equal(equal.length, 1);
    assert.equal(equal[0]?.provider_kind, undefined);

    // A route on a different family is persisted so the roll-up can price the
    // child after a restart or a settings change.
    await spawnWithKind(store, "google");
    const different = store.list("parent.jsonl");
    assert.equal(different.length, 2);
    const row = different.find((entry) => entry.provider_kind !== undefined);
    assert.equal(row?.provider_kind, "google");
    assert.equal(row?.status, "completed");
  } finally {
    cleanup();
  }
});

test("meta.provider_kind is never recorded for a providerFactory injection", async () => {
  const { root, cleanup } = tmpdir();
  try {
    const store = new SubagentStore(path.join(root, "subagents"));
    const senior = new RecordingMock([
      { tool: SUBAGENT_TOOL_NAME, args: { task: "Check the injected child." } },
    ]);
    const harness = new TwoBrothersHarness(resolveConfig({ provider: "mock" }), {
      senior,
      junior: new MockProvider(),
      subagents: {
        store,
        parentSession: "parent.jsonl",
        providerFactory: () => new MockProvider(),
      },
    });
    const result = await harness.run("Plan a migration", new SharedContext());
    assert.equal(result.cancelled, false);
    const rows = store.list("parent.jsonl");
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.provider_kind, undefined);
  } finally {
    cleanup();
  }
});

test("a pre-slice-C child log reads exactly as before and bad kinds are dropped", () => {
  const { root, cleanup } = tmpdir();
  try {
    const directory = path.join(root, "subagents");
    fs.mkdirSync(directory, { recursive: true });
    const writeLog = (id: string, meta: Record<string, unknown>, end: Record<string, unknown>) => {
      fs.writeFileSync(
        path.join(directory, `${id}.jsonl`),
        [JSON.stringify({ type: "meta", ...meta }), JSON.stringify({ type: "end", ...end })].join(
          "\n",
        ) + "\n",
        "utf-8",
      );
    };
    const usage = {
      model_calls: 1,
      input_tokens: 20,
      output_tokens: 8,
      cached_tokens: 4,
      cache_write_tokens: 0,
    };
    // A hand-written pre-C log: no provider_kind key at all.
    writeLog(
      "sub-aaaaaaaaaaaaaaa1",
      {
        id: "sub-aaaaaaaaaaaaaaa1",
        parent_session: "parent.jsonl",
        label: "Pre-C",
        role: "junior",
        model: "m",
        task: "Old log.",
        started_at: 1,
      },
      { status: "completed", ended_at: 2, usage },
    );
    // Garbage kinds: an unknown value and an over-long one never surface.
    writeLog(
      "sub-aaaaaaaaaaaaaaa2",
      {
        id: "sub-aaaaaaaaaaaaaaa2",
        parent_session: "parent.jsonl",
        label: "Bad kind",
        role: "junior",
        model: "m",
        task: "Bad kind.",
        started_at: 1,
        provider_kind: "not-a-real-family",
      },
      { status: "completed", ended_at: 2, usage },
    );
    writeLog(
      "sub-aaaaaaaaaaaaaaa3",
      {
        id: "sub-aaaaaaaaaaaaaaa3",
        parent_session: "parent.jsonl",
        label: "Long kind",
        role: "junior",
        model: "m",
        task: "Long kind.",
        started_at: 1,
        provider_kind: `anthropic${"x".repeat(40)}`,
      },
      { status: "completed", ended_at: 2, usage },
    );

    const store = new SubagentStore(directory);
    const pre = store.get("sub-aaaaaaaaaaaaaaa1");
    assert.ok(pre);
    assert.equal(pre.provider_kind, undefined);
    assert.equal(pre.status, "completed");
    assert.equal(pre.usage?.input_tokens, 20);
    assert.equal(store.get("sub-aaaaaaaaaaaaaaa2")?.provider_kind, undefined);
    assert.equal(store.get("sub-aaaaaaaaaaaaaaa3")?.provider_kind, undefined);
  } finally {
    cleanup();
  }
});

test("subagentUsageRollup sums settled rows only and counts every status", () => {
  const usage = (input: number, output = 0, prompt?: number) => ({
    model_calls: 1,
    input_tokens: input,
    output_tokens: output,
    cached_tokens: 0,
    cache_write_tokens: 0,
    ...(prompt !== undefined ? { prompt_tokens: prompt } : {}),
  });
  const rows = [
    { status: "completed" as const, usage: usage(100, 50, 115) },
    { status: "completed" as const, usage: usage(20, 5) },
    { status: "failed" as const, usage: usage(7) },
    { status: "cancelled" as const, usage: null },
    // Defensive: a running row must never contribute tokens even if a caller
    // hands it a usage object (the store never does).
    { status: "running" as const, usage: usage(999, 999) },
    { status: "running" as const, usage: null },
  ];
  const rollup = subagentUsageRollup(rows);
  assert.deepEqual(rollup, {
    total: 6,
    running: 2,
    settled: 4,
    completed: 2,
    failed: 1,
    cancelled: 1,
    input_tokens: 127,
    output_tokens: 55,
    cached_tokens: 0,
    cache_write_tokens: 0,
    prompt_tokens: 115,
  });

  const empty = subagentUsageRollup([]);
  assert.deepEqual(empty, {
    total: 0,
    running: 0,
    settled: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    input_tokens: 0,
    output_tokens: 0,
    cached_tokens: 0,
    cache_write_tokens: 0,
    prompt_tokens: 0,
  });
});

test("the subagent tool validates the task and enforces the per-run budget", async () => {
  const { root, cleanup } = tmpdir();
  try {
    const store = new SubagentStore(path.join(root, "subagents"));
    const harness = new TwoBrothersHarness(resolveConfig({ provider: "mock" }), {
      subagents: {
        store,
        parentSession: "parent.jsonl",
        maxPerRun: 1,
        providerFactory: () => new MockProvider([{ text: "ok" }]),
      },
    });
    const tool = (harness as unknown as {
      subagentTool: (state: Record<string, unknown>) => Tool;
    }).subagentTool({
      task: "x",
      mode: "consult",
      maxRounds: 1,
      ctx: new SharedContext(),
      runEvents: [],
      rounds: 0,
      lastVerdict: "accept",
      decision: {},
      errors: [],
      verifyEvidence: [],
      verifySummary: "",
      budget: null,
      compactNow: false,
      promptAudits: [],
      approvalDenials: new Map(),
      injectedSkills: new Set(),
      todos: [],
    });
    const empty = JSON.parse(await tool.execute({ task: "   " })) as { status: string };
    assert.equal(empty.status, "error");
    const tooLong = JSON.parse(
      await tool.execute({ task: "x".repeat(SUBAGENT_MAX_TASK_CHARS + 1) }),
    ) as { status: string };
    assert.equal(tooLong.status, "error");
    const first = JSON.parse(await tool.execute({ task: "Inspect one file." })) as {
      status: string;
    };
    assert.equal(first.status, "completed");
    const second = JSON.parse(await tool.execute({ task: "Inspect another file." })) as {
      status: string;
      error: string;
    };
    assert.equal(second.status, "error");
    assert.match(second.error, /per-run limit/);
  } finally {
    cleanup();
  }
});

test("a failing child provider becomes a failed tool result, not a parent crash", async () => {
  const { root, cleanup } = tmpdir();
  try {
    const store = new SubagentStore(path.join(root, "subagents"));
    const parent = new MockProvider([
      { tool: SUBAGENT_TOOL_NAME, args: { task: "Try an impossible read." } },
    ]);
    const harness = new TwoBrothersHarness(resolveConfig({ provider: "mock" }), {
      senior: parent,
      junior: new MockProvider(),
      subagents: {
        store,
        parentSession: "parent.jsonl",
        providerFactory: () => ({
          async chat() {
            throw new Error("child endpoint unavailable");
          },
        }),
      },
    });
    const result = await harness.run("Plan a migration", new SharedContext());
    assert.equal(result.cancelled, false);
    const rows = store.list("parent.jsonl");
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.status, "failed");
    assert.match(rows[0]?.error ?? "", /child endpoint unavailable/);
  } finally {
    cleanup();
  }
});

test("a child preflight refusal stays a failed tool result and the parent run still decides", async () => {
  const { root, cleanup } = tmpdir();
  try {
    const store = new SubagentStore(path.join(root, "subagents"));
    const events: RuntimeEvent[] = [];
    const child = new CountingProvider("must not dispatch");
    let toolCalls = 0;
    const senior = new RecordingMock([
      { tool: SUBAGENT_TOOL_NAME, args: { task: "Check the child context." } },
    ]);
    const harness = new TwoBrothersHarness(resolveConfig({ provider: "mock" }), {
      senior,
      junior: new MockProvider(),
      toolScopes: {
        junior: [
          fakeTool("workspace_read_file", () => {
            toolCalls += 1;
            return "must not execute";
          }),
        ],
      },
      subagents: {
        store,
        parentSession: "parent.jsonl",
        endpoint: {
          provider: "mock",
          baseUrl: "http://127.0.0.1:9/v1",
          apiKey: "",
          model: "helper-model",
          kind: "openai-compatible",
          contextWindow: 2_000,
        },
        providerFactory: () => child,
      },
      onEvent: (event) => events.push(event),
    });

    const result = await harness.run("Plan a migration", new SharedContext());
    assert.equal(result.cancelled, false);
    assert.ok(result.decision.decision);
    assert.equal(child.calls, 0);
    assert.equal(toolCalls, 0);
    assert.ok(senior.transcripts.length >= 2);

    const rows = store.list("parent.jsonl");
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.status, "failed");
    const preflight = assertBoundedPreflight(rows[0]?.preflight, "context_window_exceeded", "initial");
    assert.equal(preflight.source, "context");
    assert.equal(preflight.unit, "tokens");
    assert.equal(rows[0]?.error, subagentPreflightError(preflight));

    const completed = events.find((event) => event.type === "subagent_completed");
    assert.ok(completed?.type === "subagent_completed");
    assert.deepEqual(completed.preflight, preflight);

    const parentTurn = JSON.parse(senior.transcripts[1] ?? "[]") as Array<{
      toolCallId?: string;
      content?: string;
    }>;
    const payload = JSON.parse(
      parentTurn.find((message) => message.toolCallId === "call-1")?.content ?? "{}",
    ) as {
      status?: string;
      error?: string;
      preflight?: SubagentPreflightMetadata;
    };
    assert.equal(payload.status, "failed");
    assert.equal(payload.error, subagentPreflightError(preflight));
    assert.deepEqual(payload.preflight, preflight);
    assert.ok(JSON.stringify(payload.preflight).length < 300);
  } finally {
    cleanup();
  }
});

test("the tool schema and description pin the per-call override surface", () => {
  // Two new optional properties, nothing required changes, no extra args:
  const schema = SUBAGENT_TOOL_PARAMETERS as {
    properties: Record<string, unknown>;
    required: string[];
    additionalProperties: boolean;
  };
  assert.deepEqual(Object.keys(schema.properties).sort(), [
    "background",
    "effort",
    "label",
    "model",
    "role",
    "task",
  ]);
  assert.deepEqual(schema.required, ["task"]);
  assert.equal(schema.additionalProperties, false);
  const model = schema.properties.model as { type: string; description: string };
  const effort = schema.properties.effort as { type: string; description: string };
  assert.equal(model.type, "string");
  assert.equal(effort.type, "string");
  assert.match(model.description, /provider, base URL and API key/i);
  // The description states the honest rule and keeps the policy/nesting
  // sentences byte-for-byte:
  assert.match(SUBAGENT_TOOL_DESCRIPTION, /`model` and `effort` arguments refine only/);
  assert.match(
    SUBAGENT_TOOL_DESCRIPTION,
    /provider, base URL and API key always come from the configured route or the role endpoint/,
  );
  assert.match(SUBAGENT_TOOL_DESCRIPTION, /cannot widen the run's policy/);
  assert.match(SUBAGENT_TOOL_DESCRIPTION, /It cannot spawn more subagents\./);
  assert.match(SUBAGENT_TOOL_DESCRIPTION, /Do not use it as a replacement for the Junior/);
  assert.doesNotMatch(SUBAGENT_TOOL_DESCRIPTION, /when set, it wins/);
});
