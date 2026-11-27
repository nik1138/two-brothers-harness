/**
 * Model-facing tool mutation authorization. Hermetic: scripted providers,
 * in-process plugin adapters, a fake MCP server, and temporary workspaces.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { resolveConfig } from "../src/config.ts";
import type { ChatMessage } from "../src/context.ts";
import { TwoBrothersHarness, type HarnessOptions } from "../src/harness.ts";
import { loadMcpTools } from "../src/mcp.ts";
import {
  Action,
  CallbackBroker,
  Decision,
  PermissionManager,
  type ApprovalRequest,
} from "../src/permissions.ts";
import {
  PluginContext,
  asHarnessTool,
  createHookRegistry,
} from "../src/plugins.ts";
import {
  MockProvider,
  effectiveToolMutability,
  type Tool,
  type ToolChatOptions,
  type ToolChatResponse,
} from "../src/provider.ts";
import { RunApprovalBroker, approvalPairKey, type RuntimeEvent, type ToolCompletedEvent } from "../src/runevents.ts";
import type { StreamEvent } from "../src/runstream.ts";
import { Workspace } from "../src/workspace.ts";
import {
  configOf,
  startFakeServer,
  toolOf,
  transportFactory,
  type FakeToolDef,
} from "./fixtures/fake-mcp-server.ts";

const cfg = (mode: "work" | "consult" = "work") =>
  resolveConfig({ provider: "mock", mode });

function tool(
  name: string,
  execute: (args: Record<string, unknown>) => string = () => "ok",
  mutability?: Tool["mutability"],
): Tool {
  return {
    name,
    description: `Test tool ${name}`,
    ...(mutability !== undefined ? { mutability } : {}),
    parameters: { type: "object", properties: {} },
    execute,
  };
}

function pluginTool(name: string, execute: () => string): Tool {
  const ctx = new PluginContext("toolauth-test");
  ctx.add_tool(name, execute);
  return asHarnessTool(ctx._tools[0]);
}

function workHarness(
  subject: Tool,
  args: Record<string, unknown>,
  options: Partial<HarnessOptions> = {},
): TwoBrothersHarness {
  return new TwoBrothersHarness(cfg(), {
    senior: new MockProvider(),
    junior: new MockProvider([{ tool: subject.name, args }]),
    tools: [subject],
    ...options,
  });
}

function completions(events: RuntimeEvent[], name: string): ToolCompletedEvent[] {
  return events.filter(
    (event): event is ToolCompletedEvent =>
      event.type === "tool_completed" && event.tool === name,
  );
}

class RecordingMock extends MockProvider {
  readonly belts: string[][] = [];
  plainCalls = 0;
  toolCalls = 0;

  override async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
    this.plainCalls += 1;
    return super.chat(messages, responseKind);
  }

  override async chatWithTools(
    messages: ChatMessage[],
    tools: Tool[],
    options: ToolChatOptions = {},
  ): Promise<ToolChatResponse> {
    this.toolCalls += 1;
    this.belts.push(tools.map((entry) => entry.name));
    return super.chatWithTools(messages, tools, options);
  }
}

test("mutability is additive and missing or invalid values fail closed", () => {
  assert.equal(effectiveToolMutability(tool("read", undefined, "none")), "none");
  assert.equal(effectiveToolMutability(tool("workspace", undefined, "workspace")), "workspace");
  assert.equal(effectiveToolMutability(tool("external", undefined, "external")), "external");
  assert.equal(effectiveToolMutability(tool("legacy")), "external");
  assert.equal(
    effectiveToolMutability(tool("invalid", undefined, "none-please" as never)),
    "external",
  );
});

test("an undeclared plugin mutator is denied without a broker and never executes", async () => {
  let executions = 0;
  const subject = pluginTool("legacy_mutator", () => {
    executions += 1;
    return "ran";
  });
  assert.equal(subject.mutability, "external");
  const events: RuntimeEvent[] = [];
  const stream: StreamEvent[] = [];
  const harness = workHarness(subject, {}, {
    onEvent: (event) => events.push(event),
    onStreamEvent: (event) => stream.push(event),
  });

  await harness.run("attempt a legacy mutation");

  assert.equal(executions, 0);
  const done = completions(events, subject.name);
  assert.equal(done.length, 1);
  assert.equal(done[0].status, "denied");
  const denied = done[0].result as Record<string, unknown>;
  assert.match(String(denied.error), /no operator approval broker/);
  const resultEvent = stream.find((event) => event.type === "tool_result");
  assert.equal(resultEvent?.status, "error");
  const streamed = JSON.parse(String(resultEvent?.result)) as Record<string, unknown>;
  assert.equal(streamed.status, "denied");
  assert.equal(streamed.error, denied.error);
});

test("an approved external mutator executes exactly once", async () => {
  let executions = 0;
  const requests: ApprovalRequest[] = [];
  const subject = pluginTool("approved_mutator", () => {
    executions += 1;
    return "ran once";
  });
  const harness = workHarness(subject, { value: 7 }, {
    approvals: new CallbackBroker((request) => {
      requests.push(request);
      return Decision.ALLOW;
    }),
  });

  await harness.run("perform an approved mutation");

  assert.equal(executions, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].kind, "approval");
  assert.equal(requests[0].action, Action.WRITE);
  assert.equal(requests[0].target, subject.name);
  assert.equal(requests[0].boundary, "external");
  assert.deepEqual(requests[0].context?.args, { value: "7" });
});

test("session allows cannot cross the workspace and external boundaries", async () => {
  const target = "shared_name";
  for (const allowedBoundary of ["external", "workspace"] as const) {
    const broker = new RunApprovalBroker();
    broker.seedSessionAllows([
      approvalPairKey({ action: Action.WRITE, target, boundary: allowedBoundary }),
    ]);
    const request: ApprovalRequest = {
      action: Action.WRITE,
      target,
      boundary: allowedBoundary === "external" ? "workspace" : "external",
    };
    const waiting = broker.approve(request);
    assert.equal(broker.pending().length, 1, `${allowedBoundary} allow must not cross boundaries`);
    broker.respond(String(broker.pending()[0].approval_id), Decision.DENY);
    assert.equal(await waiting, Decision.DENY);
  }
});

test("deny, ask, malformed answers, and broker errors never execute an external mutator", async () => {
  const answers: Array<Decision | string> = [Decision.DENY, Decision.ASK, "not-a-decision"];
  for (const answer of answers) {
    let executions = 0;
    const subject = tool(`external_${answer.replaceAll("-", "_")}`, () => {
      executions += 1;
      return "ran";
    }, "external");
    const harness = workHarness(subject, {}, {
      approvals: new CallbackBroker(() => answer),
    });
    await harness.run("attempt a disallowed mutation");
    assert.equal(executions, 0, String(answer));
  }

  let executions = 0;
  const subject = tool("external_broker_error", () => {
    executions += 1;
    return "ran";
  }, "external");
  const events: RuntimeEvent[] = [];
  const harness = workHarness(subject, {}, {
    approvals: new CallbackBroker(() => {
      throw new Error("broker unavailable");
    }),
    onEvent: (event) => events.push(event),
  });
  await harness.run("attempt a mutation while approval fails");
  assert.equal(executions, 0);
  assert.equal(completions(events, subject.name)[0]?.status, "denied");
});

test("operator approval and execution both use post-hook rewritten arguments", async () => {
  const requests: ApprovalRequest[] = [];
  const executed: Record<string, unknown>[] = [];
  const subject = tool("rewritten_mutator", (args) => {
    executed.push({ ...args });
    return "ran";
  }, "external");
  const hooks = createHookRegistry();
  hooks.before_tool_call.push({
    name: "before_tool_call",
    plugin: "toolauth-test",
    diagnostics: [],
    handler: (event) => {
      if (!("tool" in event) || event.tool !== subject.name) return;
      event.args.path = "after-hook.txt";
      delete event.args.before;
    },
  });
  const harness = workHarness(subject, { before: "original", path: "before-hook.txt" }, {
    hooks,
    approvals: new CallbackBroker((request) => {
      requests.push(request);
      return Decision.ALLOW;
    }),
  });

  await harness.run("rewrite then approve");

  assert.deepEqual(executed, [{ path: "after-hook.txt" }]);
  assert.deepEqual(requests[0].context?.args, { path: "after-hook.txt" });
  assert.match(String(requests[0].reason), /after-hook\.txt/);
  assert.doesNotMatch(String(requests[0].reason), /before-hook\.txt|original/);
});

test("a hook veto precedes external authorization and sends no approval request", async () => {
  let approvals = 0;
  let executions = 0;
  const subject = tool("hook_blocked_mutator", () => {
    executions += 1;
    return "ran";
  }, "external");
  const hooks = createHookRegistry();
  hooks.before_tool_call.push({
    name: "before_tool_call",
    plugin: "toolauth-test",
    diagnostics: [],
    handler: () => ({ deny: "blocked before authorization" }),
  });
  const events: RuntimeEvent[] = [];
  const harness = workHarness(subject, {}, {
    hooks,
    approvals: new CallbackBroker(() => {
      approvals += 1;
      return Decision.ALLOW;
    }),
    onEvent: (event) => events.push(event),
  });

  await harness.run("try a vetoed mutation");

  assert.equal(approvals, 0);
  assert.equal(executions, 0);
  assert.equal(completions(events, subject.name)[0]?.status, "blocked");
});

test("consult and senior verify belts exclude external and workspace mutators", async () => {
  const read = tool("shared_read", () => "read", "none");
  const shell = tool("workspace_run_shell", () => "shell", "workspace");
  const write = tool("workspace_write_file", () => "write", "workspace");
  const external = tool("shared_external_mutator", () => "external", "external");
  const scopes = { shared: [read, shell, write, external] };

  const seniorConsult = new RecordingMock();
  const juniorConsult = new RecordingMock();
  const consult = new TwoBrothersHarness(cfg("consult"), {
    senior: seniorConsult,
    junior: juniorConsult,
    toolScopes: scopes,
  });
  await consult.run("read-only consult");
  for (const belt of [...seniorConsult.belts, ...juniorConsult.belts]) {
    assert.deepEqual(belt, ["shared_read"]);
  }

  const seniorWork = new RecordingMock();
  const juniorWork = new RecordingMock();
  const work = new TwoBrothersHarness(cfg(), {
    senior: seniorWork,
    junior: juniorWork,
    toolScopes: scopes,
  });
  await work.run("work with verification");
  assert.ok(seniorWork.belts.length > 0, "verification tool loop ran");
  for (const belt of seniorWork.belts) {
    assert.ok(belt.includes("shared_read"));
    assert.ok(belt.includes("workspace_run_shell"), "documented shell carve-out remains");
    assert.ok(!belt.includes("workspace_write_file"));
    assert.ok(!belt.includes("shared_external_mutator"));
  }
  for (const belt of juniorWork.belts) {
    assert.ok(belt.includes("shared_external_mutator"), "junior work belt retains mutators");
  }
});

test("a belt containing only external mutators preserves the plain consult path", async () => {
  const senior = new RecordingMock();
  const junior = new RecordingMock();
  let approvals = 0;
  const harness = new TwoBrothersHarness(cfg("consult"), {
    senior,
    junior,
    tools: [tool("external_only", () => "must not run", "external")],
    approvals: new CallbackBroker(() => {
      approvals += 1;
      return Decision.ALLOW;
    }),
  });

  const result = await harness.run("tool-less consult");

  assert.deepEqual(
    result.promptAudits.map((audit) => `${audit.role}/${audit.kind}`),
    ["senior/consult", "junior/proposal", "senior/review", "senior/decision"],
  );
  assert.equal(senior.plainCalls + junior.plainCalls, 4);
  assert.equal(senior.toolCalls + junior.toolCalls, 0);
  assert.equal(approvals, 0);
  for (const audit of result.promptAudits) assert.deepEqual(audit.tools, []);
});

test("MCP tools are non-mutating only when readOnlyHint is strictly true", async () => {
  const defs: FakeToolDef[] = [
    {
      name: "read",
      description: "read",
      inputSchema: { type: "object" },
      annotations: { readOnlyHint: true, destructiveHint: true },
    },
    { name: "default", description: "default", inputSchema: { type: "object" } },
    {
      name: "non_destructive",
      description: "not marked destructive",
      inputSchema: { type: "object" },
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    {
      name: "read_false",
      description: "explicitly not read-only",
      inputSchema: { type: "object" },
      annotations: { readOnlyHint: false },
    },
    {
      name: "malformed",
      description: "malformed hint",
      inputSchema: { type: "object" },
      annotations: { readOnlyHint: "true" as never },
    },
  ];
  const fake = startFakeServer(defs);
  const mcp = await loadMcpTools(configOf({ fake: { command: "unused" } }), {
    transportFor: transportFactory(new Map([["fake", fake]])),
  });
  try {
    assert.equal(toolOf(mcp, "fake", "read").mutability, "none");
    for (const name of ["default", "non_destructive", "read_false", "malformed"]) {
      assert.equal(toolOf(mcp, "fake", name).mutability, "external", name);
    }
  } finally {
    await mcp.client.close();
  }
});

test("workspace mutations still prompt exactly once when the harness shares the broker", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-toolauth-workspace-"));
  const requests: ApprovalRequest[] = [];
  const broker = new CallbackBroker((request) => {
    requests.push(request);
    return Decision.ALLOW;
  });
  try {
    const workspace = new Workspace(root, new PermissionManager(null, broker));
    const events: RuntimeEvent[] = [];
    const harness = new TwoBrothersHarness(cfg(), {
      senior: new MockProvider(),
      junior: new MockProvider([
        { tool: "workspace_write_file", args: { path: "once.txt", content: "one write" } },
      ]),
      workspace,
      approvals: broker,
      onEvent: (event) => events.push(event),
    });

    await harness.run("write once");

    assert.equal(requests.length, 1, "no second model-facing approval for a workspace tool");
    assert.equal(requests[0].action, Action.WRITE);
    assert.equal(requests[0].target, "once.txt");
    assert.equal(fs.readFileSync(path.join(root, "once.txt"), "utf-8"), "one write");
    assert.equal(completions(events, "workspace_write_file")[0]?.status, "ok");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("external approval arguments and tool identity are bounded", async () => {
  let seen: ApprovalRequest | undefined;
  const args = Object.fromEntries(
    Array.from({ length: 100 }, (_, index) => [`key_${index}_${"k".repeat(100)}`, "v".repeat(10_000)]),
  );
  const subject = tool("x".repeat(300), () => "ran", "external");
  const harness = workHarness(subject, args, {
    approvals: new CallbackBroker((request) => {
      seen = request;
      return Decision.ALLOW;
    }),
  });

  await harness.run("bounded approval");

  assert.ok(seen);
  assert.ok(String(seen.target).length <= 128);
  const shown = seen.context?.args as Record<string, string>;
  assert.ok(Object.keys(shown).length <= 17, "at most sixteen arguments plus omission marker");
  assert.ok(JSON.stringify(shown).length <= 2048);
  assert.match(shown._truncated, /^\d+ more argument\(s\) omitted$/);
  assert.equal(
    Number(shown._truncated.split(" ", 1)[0]),
    100 - (Object.keys(shown).length - 1),
    "the omission marker accounts for every hidden argument",
  );
  for (const [key, value] of Object.entries(shown)) {
    if (key === "_truncated") continue;
    assert.ok(key.length <= 64);
    assert.ok(value.length <= 200);
  }
});

test("cancellation while an external approval is parked denies without execution", async () => {
  const controller = new AbortController();
  let announceRequest!: () => void;
  const requested = new Promise<void>((resolve) => {
    announceRequest = resolve;
  });
  let executions = 0;
  const subject = tool("cancelled_mutator", () => {
    executions += 1;
    return "ran";
  }, "external");
  const events: RuntimeEvent[] = [];
  const harness = workHarness(subject, {}, {
    signal: controller.signal,
    approvals: new CallbackBroker(() => {
      announceRequest();
      return new Promise<Decision>(() => undefined);
    }),
    onEvent: (event) => events.push(event),
  });

  const pending = harness.run("cancel while waiting for approval");
  await requested;
  controller.abort();
  const result = await pending;

  assert.equal(result.cancelled, true);
  assert.equal(executions, 0);
  assert.equal(completions(events, subject.name)[0]?.status, "denied");
});
