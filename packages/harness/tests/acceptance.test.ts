/**
 * Executable work-acceptance gate (mandatory for workspace work, fail-closed).
 *
 * Hermetic scripted providers exercise the real cooperation state machine:
 * every actual work deliverable revision is verified once before senior
 * verification/review, review evidence is deterministic, and a final decision
 * is impossible without a passed report for the latest revision.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import {
  acceptanceTaskkillCommand,
  executeAcceptanceVerifier,
} from "../src/acceptance.ts";
import { resolveConfig } from "../src/config.ts";
import type { ChatMessage, ToolCall } from "../src/context.ts";
import { SharedContext } from "../src/context.ts";
import { TwoBrothersHarness, type HarnessOptions } from "../src/harness.ts";
import {
  ACCEPTANCE_EVENT_MAX_CHECKS,
  ACCEPTANCE_EVIDENCE_MAX_CHARS,
  ACCEPTANCE_REVIEW_MAX_LINES,
  ACCEPTANCE_STDIN_MAX_BYTES,
  acceptanceEvidenceLines,
  acceptanceEventProjection,
  createCommandAcceptanceVerifier,
  type AcceptanceReport,
  type AcceptanceVerifierInput,
} from "../src/index.ts";
import type { Provider, Tool, ToolChatOptions, ToolChatResponse } from "../src/provider.ts";
import type { AcceptanceCompletedEvent, RuntimeEvent } from "../src/runevents.ts";
import { RuntimeEventStore } from "../src/runevents.ts";
import { RunManager, type RunJob } from "../src/runtime.ts";
import { SessionStore } from "../src/session.ts";
import { Workspace } from "../src/workspace.ts";

const TASK = "Ship the verified widget";

const VALID: Record<string, Record<string, unknown>> = {
  consult: { task: "t", ask: "a", expect: "proposal", deadline_hint: null },
  proposal: { title: "P", answer: "A", rationale: "R", risks: [], confidence: 0.7, asks: [] },
  delegation: { work: "W", acceptance: ["file exists", "content matches"], return: "deliverable", notes: "" },
  deliverable: { result: "R", artifacts: [], notes: "", confidence: 0.8 },
  review: { verdict: "accept", notes: "checked", points: [] },
  decision: { decision: "D", rationale: "accepted", confidence: 0.8, dissent: null, accepted_proposals: [] },
};

function validReply(kind: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ ...VALID[kind], ...extra });
}

function passedReport(criteria: readonly string[], prefix = "observed"): AcceptanceReport {
  return {
    status: "passed",
    checks: criteria.map((_, criterionIndex) => ({
      criterionIndex,
      status: "passed",
      evidence: `${prefix} ${criterionIndex}`,
    })),
  };
}

interface ToolRound {
  toolCalls?: ToolCall[];
  text?: string;
}

interface RecordedCall {
  channel: "chat" | "tools";
  kind: string;
  messages: ChatMessage[];
  tools: string[];
}

class ScriptedProvider implements Provider {
  readonly role: "senior" | "junior";
  readonly calls: RecordedCall[] = [];
  private readonly chatQueues: Record<string, string[]>;
  private readonly toolQueues: Record<string, ToolRound[]>;

  constructor(
    role: "senior" | "junior",
    script: { chat?: Record<string, string[]>; tools?: Record<string, ToolRound[]> } = {},
  ) {
    this.role = role;
    this.chatQueues = Object.fromEntries(
      Object.entries(script.chat ?? {}).map(([kind, replies]) => [kind, [...replies]]),
    );
    this.toolQueues = Object.fromEntries(
      Object.entries(script.tools ?? {}).map(([kind, rounds]) => [kind, [...rounds]]),
    );
  }

  async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
    this.calls.push({ channel: "chat", kind: responseKind, messages, tools: [] });
    const queue = this.chatQueues[responseKind];
    return queue !== undefined && queue.length > 0 ? queue.shift()! : validReply(responseKind);
  }

  async chatWithTools(
    messages: ChatMessage[],
    tools: Tool[],
    options: ToolChatOptions = {},
  ): Promise<ToolChatResponse> {
    const kind = options.responseKind ?? "deliverable";
    this.calls.push({ channel: "tools", kind, messages, tools: tools.map((tool) => tool.name) });
    const queue = this.toolQueues[kind];
    const round = queue?.shift();
    return round === undefined
      ? { content: validReply(kind), toolCalls: [] }
      : { content: round.text ?? "", toolCalls: round.toolCalls ?? [] };
  }

  callsOf(kind: string, channel?: "chat" | "tools"): RecordedCall[] {
    return this.calls.filter(
      (call) => call.kind === kind && (channel === undefined || call.channel === channel),
    );
  }
}

function workHarness(
  options: HarnessOptions = {},
  extra: { senior?: Provider; junior?: Provider; maxRounds?: number } = {},
): TwoBrothersHarness {
  return new TwoBrothersHarness(
    resolveConfig({ provider: "mock", mode: "work", maxRounds: extra.maxRounds ?? 0 }),
    {
      senior: extra.senior ?? new ScriptedProvider("senior"),
      junior: extra.junior ?? new ScriptedProvider("junior"),
      ...options,
    },
  );
}

function acceptanceEvents(events: RuntimeEvent[]): AcceptanceCompletedEvent[] {
  return events.filter(
    (event): event is AcceptanceCompletedEvent => event.type === "acceptance_completed",
  );
}

function reviewEnvelope(result: { messages: Array<{ kind: string; payload: Record<string, unknown> }> }) {
  return result.messages.filter((message) => message.kind === "review").at(-1)!;
}

// ---------------------------------------------------------------------------
// pass path + ordering + input/result/event evidence
// ---------------------------------------------------------------------------

test("acceptance pass: exact input, one invocation before senior verify/review, evidence and result", async () => {
  const senior = new ScriptedProvider("senior", {
    tools: { deliverable: [{ text: validReply("deliverable", { result: "senior checked" }) }] },
  });
  const junior = new ScriptedProvider("junior");
  const events: RuntimeEvent[] = [];
  const order: string[] = [];
  let seen: AcceptanceVerifierInput | undefined;
  const verifier = async (input: AcceptanceVerifierInput): Promise<AcceptanceReport> => {
    seen = input;
    order.push("acceptance");
    return passedReport(input.criteria);
  };
  const harness = workHarness(
    {
      senior,
      junior,
      acceptanceVerifier: verifier,
      seniorTools: [
        {
          name: "workspace_read_file",
          description: "read",
          parameters: { type: "object", properties: {} },
          mutability: "none",
          execute: () => "ok",
        },
      ],
      onEvent: (event) => {
        events.push(event);
        if (event.type === "acceptance_completed") order.push("acceptance_event");
        if (event.type === "prompt_audit" && event.kind === "verify") order.push("senior_verify");
        if (event.type === "prompt_audit" && event.kind === "review") order.push("senior_review");
        if (event.type === "prompt_audit" && event.kind === "decision") order.push("decision");
      },
      onEnvelope: (message) => {
        if (message.kind === "review") order.push("review_envelope");
      },
    },
    { senior, junior },
  );

  const result = await harness.run(TASK);
  assert.equal(result.cancelled, false);
  assert.equal(result.acceptance?.status, "passed");
  assert.deepEqual(result.acceptance, passedReport(["file exists", "content matches"]));
  assert.ok(seen !== undefined);
  assert.equal(seen.task, TASK);
  assert.deepEqual(seen.criteria, ["file exists", "content matches"]);
  assert.deepEqual(seen.delegation.acceptance, ["file exists", "content matches"]);
  assert.equal(seen.deliverable.result, "R");
  assert.equal(seen.workspace, undefined);
  assert.ok(seen.signal instanceof AbortSignal);
  assert.equal(seen.signal.aborted, false);

  assert.deepEqual(order, [
    "acceptance",
    "acceptance_event",
    "senior_verify",
    "senior_review",
    "review_envelope",
    "decision",
  ]);
  assert.equal(senior.callsOf("verify").length, 0, "verify keeps its historical wire kind");
  assert.equal(senior.callsOf("deliverable", "tools").length, 1);
  assert.equal(senior.callsOf("decision", "chat").length, 1);
  assert.deepEqual(reviewEnvelope(result).payload.points, [
    "acceptance: passed (2/2 checks passed)",
    "acceptance[0]: passed — observed 0",
    "acceptance[1]: passed — observed 1",
  ]);
  const completed = acceptanceEvents(events);
  assert.equal(completed.length, 1);
  assert.equal(completed[0].deliverable_revision, 1);
  assert.equal(completed[0].round, 0);
  assert.equal(completed[0].status, "passed");
  assert.equal(completed[0].criteria_count, 2);
});

test("acceptance pass executes exactly once across senior review and decision", async () => {
  let calls = 0;
  const events: RuntimeEvent[] = [];
  const harness = workHarness({
    acceptanceVerifier: (input) => {
      calls += 1;
      return passedReport(input.criteria);
    },
    onEvent: (event) => events.push(event),
  });
  const result = await harness.run(TASK);
  assert.equal(calls, 1);
  assert.equal(acceptanceEvents(events).length, 1);
  assert.ok(result.decision.decision);
});

// ---------------------------------------------------------------------------
// fail-closed report validation
// ---------------------------------------------------------------------------

test("acceptance failed report forces revise and withholds the final decision", async () => {
  const senior = new ScriptedProvider("senior");
  const events: RuntimeEvent[] = [];
  const harness = workHarness(
    {
      senior,
      acceptanceVerifier: (input) => ({
        status: "failed",
        checks: input.criteria.map((_, criterionIndex) => ({
          criterionIndex,
          status: "failed",
          evidence: `criterion ${criterionIndex} not met`,
        })),
        reason: "missing artifact",
      }),
      onEvent: (event) => events.push(event),
    },
    { senior },
  );
  const result = await harness.run(TASK);
  assert.equal(result.acceptance?.status, "failed");
  assert.equal(reviewEnvelope(result).payload.verdict, "revise");
  assert.equal(senior.callsOf("decision").length, 0);
  assert.deepEqual(result.decision, {});
  assert.ok(
    result.errors.includes(
      "work acceptance not passed (failed); decision withheld: missing artifact",
    ),
  );
  assert.equal(acceptanceEvents(events).length, 1);
});

test("requireAcceptanceVerification without a verifier produces unverified and fails closed", async () => {
  const senior = new ScriptedProvider("senior");
  const harness = workHarness({ senior, requireAcceptanceVerification: true }, { senior });
  const result = await harness.run(TASK);
  assert.equal(result.acceptance?.status, "unverified");
  assert.equal(result.acceptance?.checks.length, 2);
  assert.match(result.acceptance?.reason ?? "", /no verifier/i);
  assert.equal(reviewEnvelope(result).payload.verdict, "revise");
  assert.equal(senior.callsOf("decision").length, 0);
});

test("workspace-bound work without a verifier produces unverified and fails closed", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-acceptance-workspace-"));
  try {
    const senior = new ScriptedProvider("senior");
    const events: RuntimeEvent[] = [];
    const harness = workHarness(
      { senior, workspace: new Workspace(root), onEvent: (event) => events.push(event) },
      { senior },
    );
    const result = await harness.run(TASK);
    assert.equal(result.acceptance?.status, "unverified");
    assert.equal(result.acceptance?.cause, "not_configured");
    assert.equal(result.acceptance?.checks.length, 2);
    assert.match(result.acceptance?.reason ?? "", /no verifier/i);
    assert.equal(reviewEnvelope(result).payload.verdict, "revise");
    assert.deepEqual(result.decision, {});
    assert.equal(senior.callsOf("decision").length, 0);
    assert.equal(acceptanceEvents(events).length, 1);
    assert.ok(result.errors.some((error) => /acceptance/i.test(error)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("workspace-bound work with a verifier passes and records the workspace", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-acceptance-workspace-"));
  try {
    const senior = new ScriptedProvider("senior");
    const events: RuntimeEvent[] = [];
    let seen: AcceptanceVerifierInput | undefined;
    const harness = workHarness(
      {
        senior,
        workspace: new Workspace(root),
        acceptanceVerifier: (input) => {
          seen = input;
          return passedReport(input.criteria);
        },
        onEvent: (event) => events.push(event),
      },
      { senior },
    );
    const result = await harness.run(TASK);
    assert.equal(result.acceptance?.status, "passed");
    assert.equal(seen?.workspace?.root, root);
    assert.ok(result.decision.decision);
    assert.equal(acceptanceEvents(events).length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("empty acceptance criteria fail closed without invoking the verifier", async () => {
  const senior = new ScriptedProvider("senior", {
    chat: { delegation: [validReply("delegation", { acceptance: [] })] },
  });
  let calls = 0;
  const harness = workHarness(
    {
      senior,
      acceptanceVerifier: () => {
        calls += 1;
        return passedReport([]);
      },
    },
    { senior },
  );
  const result = await harness.run(TASK);
  assert.equal(calls, 0);
  assert.equal(result.acceptance?.status, "failed");
  assert.deepEqual(result.acceptance?.checks, []);
  assert.match(result.acceptance?.reason ?? "", /non-empty/i);
  assert.equal(reviewEnvelope(result).payload.verdict, "revise");
});

const malformedCases: Array<{
  name: string;
  report: (criteria: string[]) => unknown;
  reason: RegExp;
}> = [
  {
    name: "missing checks",
    report: () => ({
      status: "passed",
      checks: [{ criterionIndex: 0, status: "passed", evidence: "only one" }],
    }),
    reason: /missing check/i,
  },
  {
    name: "duplicate checks",
    report: () => ({
      status: "passed",
      checks: [
        { criterionIndex: 0, status: "passed", evidence: "first" },
        { criterionIndex: 0, status: "passed", evidence: "duplicate" },
      ],
    }),
    reason: /duplicate check/i,
  },
  {
    name: "unknown and out-of-range checks",
    report: () => ({
      status: "passed",
      checks: [
        { criterionIndex: 0, status: "passed", evidence: "valid" },
        { criterionIndex: 2, status: "passed", evidence: "out of range" },
        { criterionIndex: -1, status: "passed", evidence: "unknown" },
      ],
    }),
    reason: /out-of-range/i,
  },
  {
    name: "malformed checks",
    report: () => ({
      status: "passed",
      checks: [
        { criterionIndex: 0, status: "passed", evidence: 42 },
        { criterionIndex: "1", status: "passed", evidence: "wrong index type" },
        null,
      ],
    }),
    reason: /invalid evidence/i,
  },
  {
    name: "forged passed aggregate with a failed check",
    report: () => ({
      status: "passed",
      checks: [
        { criterionIndex: 0, status: "passed", evidence: "ok" },
        { criterionIndex: 1, status: "failed", evidence: "not ok" },
      ],
    }),
    reason: /every check/i,
  },
];

for (const malformed of malformedCases) {
  test(`acceptance ${malformed.name} fail closed with one normalized check per criterion`, async () => {
    let calls = 0;
    const harness = workHarness({
      acceptanceVerifier: (input) => {
        calls += 1;
        return malformed.report(input.criteria) as AcceptanceReport;
      },
    });
    const result = await harness.run(TASK);
    assert.equal(calls, 1);
    assert.equal(result.acceptance?.status, "failed");
    assert.deepEqual(
      result.acceptance?.checks.map((check) => check.criterionIndex),
      [0, 1],
    );
    assert.match(result.acceptance?.reason ?? "", malformed.reason);
    assert.equal(reviewEnvelope(result).payload.verdict, "revise");
    assert.deepEqual(result.decision, {});
  });
}

// ---------------------------------------------------------------------------
// revise produces and re-verifies a fresh tool-backed deliverable
// ---------------------------------------------------------------------------

test("work acceptance revise creates another tool-backed deliverable and verifies it exactly once", async () => {
  let writes = 0;
  const writeTool: Tool = {
    name: "workspace_write_file",
    description: "write",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"],
    },
    mutability: "workspace",
    execute: () => {
      writes += 1;
      return `write ${writes} ok`;
    },
  };
  const senior = new ScriptedProvider("senior", {
    chat: { review: [validReply("review"), validReply("review")] },
  });
  const junior = new ScriptedProvider("junior", {
    tools: {
      deliverable: [
        {
          toolCalls: [{ id: "w1", name: "workspace_write_file", args: { path: "widget.txt", content: "one" } }],
        },
        { text: validReply("deliverable", { result: "revision one" }) },
        {
          toolCalls: [{ id: "w2", name: "workspace_write_file", args: { path: "widget.txt", content: "two" } }],
        },
        { text: validReply("deliverable", { result: "revision two" }) },
      ],
    },
  });
  const seenResults: unknown[] = [];
  const events: RuntimeEvent[] = [];
  let calls = 0;
  const harness = workHarness(
    {
      senior,
      junior,
      tools: [writeTool],
      maxRounds: 1,
      acceptanceVerifier: (input) => {
        calls += 1;
        seenResults.push(input.deliverable.result);
        return calls === 1
          ? {
              status: "failed",
              checks: input.criteria.map((_, criterionIndex) => ({
                criterionIndex,
                status: "failed",
                evidence: "revision one rejected",
              })),
            }
          : passedReport(input.criteria, "revision two observed");
      },
      onEvent: (event) => events.push(event),
    },
    { senior, junior, maxRounds: 1 },
  );

  const result = await harness.run(TASK);
  assert.equal(writes, 2, "both actual deliverables used the mutating tool loop");
  assert.equal(calls, 2);
  assert.deepEqual(seenResults, ["revision one", "revision two"]);
  assert.deepEqual(
    result.messages.filter((message) => message.kind === "deliverable").map((message) => message.payload.result),
    ["revision one", "revision two"],
  );
  assert.equal(result.messages.some((message) => message.kind === "proposal"), false);
  assert.deepEqual(
    acceptanceEvents(events).map((event) => event.deliverable_revision),
    [1, 2],
  );
  assert.equal(result.rounds, 1);
  assert.equal(result.acceptance?.status, "passed");
  assert.ok(result.decision.decision);
});

// ---------------------------------------------------------------------------
// exception / timeout / cancellation never pass
// ---------------------------------------------------------------------------

test("acceptance verifier exception fails closed", async () => {
  const harness = workHarness({
    acceptanceVerifier: () => {
      throw new Error("verifier exploded");
    },
  });
  const result = await harness.run(TASK);
  assert.equal(result.acceptance?.status, "failed");
  assert.match(result.acceptance?.reason ?? "", /verifier exploded/);
  assert.equal(reviewEnvelope(result).payload.verdict, "revise");
  assert.deepEqual(result.decision, {});
});

test("acceptance timeout aborts the callback signal and remains unverified", async () => {
  let callbackSignal: AbortSignal | undefined;
  const harness = workHarness({
    acceptanceTimeoutMs: 10,
    acceptanceVerifier: (input) => {
      callbackSignal = input.signal;
      return new Promise<AcceptanceReport>((_, reject) => {
        input.signal.addEventListener(
          "abort",
          () => reject(new Error("callback observed timeout")),
          { once: true },
        );
      });
    },
  });
  const result = await harness.run(TASK);
  assert.equal(callbackSignal?.aborted, true);
  assert.equal(result.acceptance?.status, "unverified");
  assert.match(result.acceptance?.reason ?? "", /timed out/i);
  assert.equal(reviewEnvelope(result).payload.verdict, "revise");
  assert.deepEqual(result.decision, {});
});

test("acceptance cancellation returns a cancelled result with an unverified report and event", async () => {
  const controller = new AbortController();
  let started!: () => void;
  const verifierStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  let callbackSignal: AbortSignal | undefined;
  const events: RuntimeEvent[] = [];
  const harness = workHarness({
    signal: controller.signal,
    acceptanceVerifier: (input) => {
      callbackSignal = input.signal;
      started();
      return new Promise<AcceptanceReport>((_, reject) => {
        input.signal.addEventListener(
          "abort",
          () => reject(new Error("callback observed cancellation")),
          { once: true },
        );
      });
    },
    onEvent: (event) => events.push(event),
  });
  const pending = harness.run(TASK);
  await verifierStarted;
  controller.abort();
  const result = await pending;
  assert.equal(result.cancelled, true);
  assert.equal(callbackSignal?.aborted, true);
  assert.equal(result.acceptance?.status, "unverified");
  assert.match(result.acceptance?.reason ?? "", /cancelled/i);
  assert.equal(acceptanceEvents(events).length, 1);
  assert.equal(acceptanceEvents(events)[0].status, "unverified");
  assert.deepEqual(result.decision, {});
});

// ---------------------------------------------------------------------------
// executable verifier bounds and process-tree cleanup
// ---------------------------------------------------------------------------

test("command acceptance caps stdin at 1 MiB before spawning the verifier", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tb-acceptance-stdin-"));
  const marker = path.join(tmp, "verifier-invoked");
  try {
    const verifier = createCommandAcceptanceVerifier([
      process.execPath,
      "-e",
      "require('node:fs').writeFileSync(process.argv[1], 'invoked')",
      marker,
    ]);
    const execution = await executeAcceptanceVerifier(
      verifier,
      {
        task: "x".repeat(2 * 1024 * 1024),
        criteria: ["done"],
        delegation: { work: "bounded input" },
        deliverable: { result: "ready" },
        workspace: undefined,
      },
      1_000,
    );
    assert.equal(execution.cancelled, false);
    assert.equal(execution.report.status, "unverified");
    assert.equal(execution.report.cause, "input_too_large");
    assert.equal(execution.report.checks.length, 1);
    assert.equal(execution.report.checks[0]?.status, "unverified");
    assert.match(execution.report.reason ?? "", new RegExp(`${ACCEPTANCE_STDIN_MAX_BYTES} bytes`));
    assert.equal(fs.existsSync(marker), false, "oversized input must not invoke the verifier");
    const event = acceptanceEventProjection(execution.report);
    assert.equal(event.status, "unverified");
    assert.equal(event.cause, "input_too_large");
    assert.match(acceptanceEvidenceLines(execution.report)[0]!, /cause=input_too_large/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("command acceptance spawn failure fails closed", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tb-acceptance-spawn-"));
  try {
    const verifier = createCommandAcceptanceVerifier([path.join(tmp, "missing-verifier")]);
    const execution = await executeAcceptanceVerifier(
      verifier,
      {
        task: TASK,
        criteria: ["done"],
        delegation: {},
        deliverable: {},
        workspace: undefined,
      },
      1_000,
    );
    assert.equal(execution.report.status, "failed");
    assert.match(execution.report.reason ?? "", /could not start/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("acceptance taskkill command prefers an absolute SystemRoot", () => {
  const command = acceptanceTaskkillCommand(4321, {
    SystemRoot: "D:\\Windows",
    WINDIR: "E:\\Other",
  });
  assert.deepEqual(command, {
    file: "D:\\Windows\\System32\\taskkill.exe",
    args: ["/PID", "4321", "/T", "/F"],
  });
  assert.equal(path.win32.isAbsolute(command.file), true);
});

test("acceptance taskkill command uses an absolute WINDIR when SystemRoot is untrusted", () => {
  const command = acceptanceTaskkillCommand(4322, {
    SystemRoot: ".\\workspace",
    WINDIR: "E:\\Windows",
  });
  assert.equal(command.file, "E:\\Windows\\System32\\taskkill.exe");
  assert.equal(path.win32.isAbsolute(command.file), true);
});

test("acceptance taskkill command ignores relative roots and uses the safe fallback", () => {
  for (const env of [
    {},
    { SystemRoot: ".\\workspace", WINDIR: "relative-root", windir: "..\\elsewhere" },
    { SystemRoot: "C:relative-root" },
  ]) {
    const command = acceptanceTaskkillCommand(4323, env);
    assert.equal(command.file, "C:\\Windows\\System32\\taskkill.exe");
    assert.equal(path.win32.isAbsolute(command.file), true);
  }
});

test("acceptance taskkill command preserves exact argv", () => {
  assert.deepEqual(acceptanceTaskkillCommand(987654321, {}).args, [
    "/PID",
    "987654321",
    "/T",
    "/F",
  ]);
});

interface VerifierPids {
  parent: number;
  descendant: number;
}

function writeProcessTreeFixture(root: string): string {
  const script = path.join(root, "acceptance-process-tree.mjs");
  fs.writeFileSync(
    script,
    `import process from "node:process";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const mode = process.argv[2];
process.on("SIGTERM", () => {});
if (mode === "child") {
  setInterval(() => {}, 1000);
} else {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "child"], {
    stdio: "ignore",
  });
  writeFileSync(process.argv[3], JSON.stringify({ parent: process.pid, descendant: child.pid }));
  if (mode === "normal") {
    process.stdout.write(JSON.stringify({
      status: "passed",
      checks: [{ criterionIndex: 0, status: "passed", evidence: "tree completed" }],
    }), () => process.exit(0));
  } else {
    setInterval(() => {}, 1000);
  }
}
`,
    "utf-8",
  );
  return script;
}

async function readVerifierPids(file: string): Promise<VerifierPids> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    try {
      const value = JSON.parse(fs.readFileSync(file, "utf-8")) as Partial<VerifierPids>;
      if (
        typeof value.parent === "number" &&
        Number.isInteger(value.parent) &&
        typeof value.descendant === "number" &&
        Number.isInteger(value.descendant)
      ) {
        return { parent: value.parent, descendant: value.descendant };
      }
    } catch {
      // The fixture writes the small PID file before entering its wait loop.
    }
    if (Date.now() >= deadline) assert.fail(`verifier did not publish PIDs to ${file}`);
    await delay(20);
  }
}

function verifierPidRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
  if (process.platform === "linux") {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf-8");
      const state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
      if (state === "Z") return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    }
  }
  return true;
}

async function waitForVerifierTreeGone(pids: VerifierPids): Promise<void> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    if (!verifierPidRunning(pids.parent) && !verifierPidRunning(pids.descendant)) return;
    if (Date.now() >= deadline) {
      assert.fail(`verifier process tree survived cleanup: ${JSON.stringify(pids)}`);
    }
    await delay(25);
  }
}

function cleanupResourceCounts(): { childProcesses: number; timeouts: number } {
  const resources = process.getActiveResourcesInfo();
  return {
    childProcesses: resources.filter((resource) => resource === "ChildProcess").length,
    timeouts: resources.filter((resource) => resource === "Timeout").length,
  };
}

async function exerciseProcessTreeCleanup(mode: "timeout" | "abort" | "normal"): Promise<void> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tb-acceptance-tree-"));
  const pidFile = path.join(tmp, "pids.json");
  let pids: VerifierPids | undefined;
  try {
    const script = writeProcessTreeFixture(tmp);
    const verifier = createCommandAcceptanceVerifier([
      process.execPath,
      script,
      mode,
      pidFile,
    ]);
    const controller = new AbortController();
    const before = cleanupResourceCounts();
    const pending = executeAcceptanceVerifier(
      verifier,
      {
        task: TASK,
        criteria: ["done"],
        delegation: {},
        deliverable: {},
        workspace: undefined,
      },
      mode === "timeout" ? 2_000 : 10_000,
      mode === "abort" ? controller.signal : undefined,
    );
    pids = await readVerifierPids(pidFile);
    if (mode === "abort") controller.abort();
    const execution = await pending;
    if (mode === "normal") {
      assert.equal(execution.report.status, "passed");
      if (process.platform === "win32") {
        assert.equal(verifierPidRunning(pids.descendant), false, "passed acceptance must not leave a live descendant");
      }
    } else {
      assert.equal(execution.report.status, "unverified");
      assert.equal(execution.report.cause, mode === "timeout" ? "timeout" : "cancelled");
    }
    await waitForVerifierTreeGone(pids);

    const deadline = Date.now() + 2_000;
    for (;;) {
      const after = cleanupResourceCounts();
      if (
        after.childProcesses <= before.childProcesses &&
        after.timeouts <= before.timeouts
      ) {
        break;
      }
      if (Date.now() >= deadline) {
        assert.fail(`verifier cleanup left timers or handles: ${JSON.stringify({ before, after })}`);
      }
      await delay(25);
    }
  } finally {
    if (pids !== undefined) {
      if (process.platform !== "win32") {
        try {
          process.kill(-pids.parent, "SIGKILL");
        } catch {
          // Best-effort test cleanup after an assertion failure.
        }
      }
      for (const pid of [pids.parent, pids.descendant]) {
        try {
          if (verifierPidRunning(pid)) process.kill(pid, "SIGKILL");
        } catch {
          // Best-effort test cleanup after an assertion failure.
        }
      }
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

for (const mode of ["timeout", "abort", "normal"] as const) {
  test(
    `POSIX command acceptance ${mode} cleans up a SIGTERM-ignoring verifier and descendant`,
    { skip: process.platform === "win32" ? "POSIX process-group regression" : false, timeout: 20_000 },
    async () => exerciseProcessTreeCleanup(mode),
  );
}

for (const mode of ["abort", "normal"] as const) {
  test(
    `Windows command acceptance ${mode} terminates the verifier process tree with taskkill`,
    { skip: process.platform === "win32" ? false : "Windows taskkill regression", timeout: 20_000 },
    async () => exerciseProcessTreeCleanup(mode),
  );
}

// ---------------------------------------------------------------------------
// bounded persistence + legacy compatibility
// ---------------------------------------------------------------------------

test("acceptance_completed is bounded and persists through RunManager with run metadata", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tb-acceptance-"));
  try {
    const sessionName = "acceptance-session.jsonl";
    const ctx = new SharedContext(new SessionStore(path.join(tmp, sessionName)));
    const sidecar = new RuntimeEventStore(path.join(tmp, "runtime"));
    const manager = new RunManager({ persist: sidecar.asPersist() });
    const criteria = Array.from({ length: 60 }, (_, index) => `criterion ${index}`);
    const reviewLines = acceptanceEvidenceLines(passedReport(criteria));
    assert.equal(reviewLines.length, ACCEPTANCE_REVIEW_MAX_LINES);
    assert.match(reviewLines.at(-1)!, /^acceptance\[10\]: passed — observed 10$/);
    const senior = new ScriptedProvider("senior", {
      chat: {
        delegation: [validReply("delegation", { acceptance: criteria })],
      },
    });
    const job: RunJob = async (signal, onEnvelope) => {
      const harness = workHarness({
        senior,
        signal,
        acceptanceVerifier: (input) => ({
          status: "passed",
          checks: input.criteria.map((_, criterionIndex) => ({
            criterionIndex,
            status: "passed",
            evidence: "x".repeat(1_000),
          })),
        }),
        onEvent: (event) => onEnvelope(event),
        onEnvelope: (message) => onEnvelope(message),
      });
      const result = await harness.run(TASK, ctx);
      assert.equal(result.acceptance?.checks.length, 60);
      return { cancelled: result.cancelled, decision: result.decision, errors: result.errors };
    };
    const record = manager.submit(TASK, sessionName, job, "work");
    assert.equal(await manager.wait(record.runId), true);
    assert.equal(record.status, "completed");

    const persisted = sidecar
      .load(sessionName)
      .filter((event) => event.type === "acceptance_completed");
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].run_id, record.runId);
    assert.equal(typeof persisted[0].at, "number");
    assert.equal(persisted[0].checks_truncated, true);
    assert.equal((persisted[0].checks as unknown[]).length, ACCEPTANCE_EVENT_MAX_CHECKS);
    for (const check of persisted[0].checks as Array<{ evidence: string }>) {
      assert.ok(check.evidence.length <= ACCEPTANCE_EVIDENCE_MAX_CHARS);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("legacy work run without gate options keeps proposal-only revise behavior and no acceptance field", async () => {
  const senior = new ScriptedProvider("senior", {
    chat: { review: [validReply("review", { verdict: "revise" }), validReply("review")] },
  });
  const events: RuntimeEvent[] = [];
  const harness = workHarness(
    { senior, maxRounds: 1, onEvent: (event) => events.push(event) },
    { senior, maxRounds: 1 },
  );
  const result = await harness.run(TASK);
  assert.deepEqual(
    result.messages.map((message) => message.kind),
    ["message", "delegation", "deliverable", "review", "proposal", "review", "decision"],
  );
  assert.equal(Object.hasOwn(result, "acceptance"), false);
  assert.equal(acceptanceEvents(events).length, 0);
  assert.ok(result.decision.decision);
});
