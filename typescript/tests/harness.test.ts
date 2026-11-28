/** Harness cooperation-loop tests. Mirrors the original prototype's suite
 * (removed 2026-11-04; see git history). */
import { test } from "node:test";
import assert from "node:assert/strict";

import { TwoBrothersHarness, sanitizePayload } from "../src/harness.ts";
import { resolveConfig } from "../src/config.ts";
import { MockProvider } from "../src/provider.ts";
import { SharedContext, type ChatMessage } from "../src/context.ts";

class ReviseProvider {
  async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
    if (responseKind === "review") {
      return '{"verdict": "revise", "notes": "needs rework", "points": ["details"]}';
    }
    return new MockProvider().chat(messages, responseKind);
  }
}

class MalformedVerdictProvider extends MockProvider {
  private readonly verdict: unknown;

  constructor(verdict: unknown) {
    super();
    this.verdict = verdict;
  }

  override async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
    if (responseKind === "review") return JSON.stringify({ verdict: this.verdict });
    return super.chat(messages, responseKind);
  }
}

test("consult loop produces a decision", async () => {
  const harness = new TwoBrothersHarness(resolveConfig({ provider: "mock", mode: "consult" }));
  const result = await harness.run("build a catalog");
  assert.ok(result.decision.decision);
  assert.equal(result.decision.confidence, 0.82);
  assert.equal(result.rounds, 0);
});

test("message kinds in consult mode", async () => {
  const harness = new TwoBrothersHarness(resolveConfig({ provider: "mock", mode: "consult" }));
  const result = await harness.run("build a catalog");
  assert.deepEqual(
    result.messages.map((m) => m.kind),
    ["message", "consult", "proposal", "review", "decision"],
  );
});

test("user task is first", async () => {
  const harness = new TwoBrothersHarness(resolveConfig({ provider: "mock", mode: "consult" }));
  const result = await harness.run("first task");
  assert.equal(result.messages[0].from, "user");
  assert.equal(result.messages[0].payload.text, "first task");
});

test("shared context is identical for both roles", async () => {
  const harness = new TwoBrothersHarness(resolveConfig({ provider: "mock", mode: "consult" }));
  const result = await harness.run("shared context");
  const ctx = result.context;
  const seniorView = ctx.renderForRole("senior", "SYSTEM_S");
  const juniorView = ctx.renderForRole("junior", "SYSTEM_J");
  assert.equal(seniorView[1].content, juniorView[1].content);
  assert.notEqual(seniorView[0].content, juniorView[0].content);
});

test("mock reads task from context", async () => {
  const harness = new TwoBrothersHarness(resolveConfig({ provider: "mock", mode: "consult" }));
  const result = await harness.run("unique-task-marker-123");
  const joined = result.messages
    .map((m) => Object.values(m.payload).join(" "))
    .join(" ");
  assert.ok(joined.includes("unique-task-marker-123"));
});

test("work mode delegates and delivers", async () => {
  const harness = new TwoBrothersHarness(resolveConfig({ provider: "mock", mode: "work" }));
  const result = await harness.run("do part of the work");
  assert.deepEqual(
    result.messages.map((m) => m.kind),
    ["message", "delegation", "deliverable", "review", "decision"],
  );
  assert.ok(result.decision.decision);
});

test("terminal revise fails before a decision", async () => {
  const harness = new TwoBrothersHarness(
    resolveConfig({ provider: "mock", mode: "consult", maxRounds: 2 }),
  );
  harness.providers.senior = new ReviseProvider() as unknown as TwoBrothersHarness["providers"]["senior"];
  const context = new SharedContext();
  await assert.rejects(
    () => harness.run("rework the decision", context),
    /review did not accept after revision budget exhausted \(verdict: revise\)/,
  );
  const kinds = context.events.map((event) => event.kind);
  assert.equal(kinds.filter((kind) => kind === "review").length, 3);
  assert.equal(kinds.includes("decision"), false);
});

test("non-string review verdicts sanitize to revise", () => {
  for (const verdict of [["accept"], { value: "accept" }, null, 42, true]) {
    assert.equal(sanitizePayload("review", { verdict }, "text").verdict, "revise");
  }
});

test("array and object review verdicts cannot reach a decision", async () => {
  for (const verdict of [["accept"], { value: "accept" }]) {
    const harness = new TwoBrothersHarness(
      resolveConfig({ provider: "mock", mode: "consult", maxRounds: 0 }),
    );
    harness.providers.senior = new MalformedVerdictProvider(verdict);
    const context = new SharedContext();
    await assert.rejects(() => harness.run("reject malformed review", context), /verdict: revise/);
    const reviews = context.events.filter((event) => event.kind === "review");
    assert.equal(reviews.at(-1)?.payload.verdict, "revise");
    assert.equal(context.events.some((event) => event.kind === "decision"), false);
  }
});

test("sanitizePayload keeps protocol shape", () => {
  const out = sanitizePayload("decision", { decision: "d" }, "text");
  assert.equal(out.decision, "d");
  assert.equal(out.confidence, 0.5);
});

test("config env override", () => {
  const prevMode = process.env.TWO_BROTHERS_MODE;
  const prevProvider = process.env.TWO_BROTHERS_PROVIDER;
  process.env.TWO_BROTHERS_MODE = "work";
  process.env.TWO_BROTHERS_PROVIDER = "mock";
  try {
    const cfg = resolveConfig();
    assert.equal(cfg.mode, "work");
    assert.equal(cfg.provider, "mock");
  } finally {
    if (prevMode === undefined) delete process.env.TWO_BROTHERS_MODE;
    else process.env.TWO_BROTHERS_MODE = prevMode;
    if (prevProvider === undefined) delete process.env.TWO_BROTHERS_PROVIDER;
    else process.env.TWO_BROTHERS_PROVIDER = prevProvider;
  }
});

test("config flag overrides env", () => {
  const prevMode = process.env.TWO_BROTHERS_MODE;
  process.env.TWO_BROTHERS_MODE = "consult";
  try {
    const cfg = resolveConfig({ mode: "work" });
    assert.equal(cfg.mode, "work");
  } finally {
    if (prevMode === undefined) delete process.env.TWO_BROTHERS_MODE;
    else process.env.TWO_BROTHERS_MODE = prevMode;
  }
});

test("invalid mode throws", () => {
  assert.throws(() => resolveConfig({ mode: "bad" }), /invalid mode/);
});
