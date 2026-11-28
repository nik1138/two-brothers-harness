import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import {
  RunBudgetExceededError,
  RunBudgetLedger,
  RunBudgetUsageError,
  type RunBudget,
} from "../src/budget.ts";
import { estimateTokens } from "../src/compaction.ts";
import { resolveConfig, runBudgetFromConfig } from "../src/config.ts";
import { SharedContext, type ChatMessage } from "../src/context.ts";
import { TwoBrothersHarness, runFailureUsage } from "../src/harness.ts";
import { RunBudgetUsageError as PublicRunBudgetUsageError } from "../src/index.ts";
import { SUBAGENT_TOOL_NAME, SubagentStore } from "../src/subagent.ts";
import {
  MockProvider,
  ProviderAbortError,
  ProviderContextOverflowError,
  USAGE_KEYS,
  UsageTracker,
  type ChatOptions,
  type Provider,
  type Tool,
  type ToolChatOptions,
  type ToolChatResponse,
  type UsageTotals,
} from "../src/provider.ts";

interface Call {
  kind: string;
  tools: string[];
}

class MeteredProvider implements Provider {
  readonly calls: Call[] = [];
  private readonly usage = new UsageTracker();
  private readonly delegate: Provider;
  private readonly inputTokens: number;
  private readonly outputTokens: number;
  private readonly transform?: (text: string, kind: string) => string;

  constructor(
    delegate: Provider,
    inputTokens: number,
    outputTokens: number,
    transform?: (text: string, kind: string) => string,
  ) {
    this.delegate = delegate;
    this.inputTokens = inputTokens;
    this.outputTokens = outputTokens;
    this.transform = transform;
  }

  async chat(
    messages: ChatMessage[],
    responseKind = "message",
    signal?: AbortSignal,
    options?: ChatOptions,
  ): Promise<string> {
    this.calls.push({ kind: responseKind, tools: [] });
    const text = await this.delegate.chat(messages, responseKind, signal, options);
    this.usage.record(this.inputTokens, this.outputTokens, 0);
    return this.transform === undefined ? text : this.transform(text, responseKind);
  }

  async chatWithTools(
    messages: ChatMessage[],
    tools: Tool[],
    options: ToolChatOptions = {},
  ): Promise<ToolChatResponse> {
    this.calls.push({ kind: options.responseKind ?? "message", tools: tools.map((tool) => tool.name) });
    if (this.delegate.chatWithTools === undefined) throw new Error("delegate has no tool chat");
    const response = await this.delegate.chatWithTools(messages, tools, options);
    this.usage.record(this.inputTokens, this.outputTokens, 0);
    return response;
  }

  usageSnapshot(): UsageTotals {
    return this.usage.snapshot();
  }
}

class SnapshotUsageProvider extends MeteredProvider {
  snapshots = 0;
  private readonly snapshotHook: (snapshot: number, usage: UsageTotals) => UsageTotals;

  constructor(
    delegate: Provider,
    inputTokens: number,
    outputTokens: number,
    snapshotHook: (snapshot: number, usage: UsageTotals) => UsageTotals,
    transform?: (text: string, kind: string) => string,
  ) {
    super(delegate, inputTokens, outputTokens, transform);
    this.snapshotHook = snapshotHook;
  }

  override usageSnapshot(): UsageTotals {
    this.snapshots += 1;
    return this.snapshotHook(this.snapshots, super.usageSnapshot());
  }
}

function config(mode: "consult" | "work" = "consult", maxTokens: number | undefined = 5) {
  return resolveConfig({ provider: "mock", mode, ...(maxTokens === undefined ? {} : { maxTokens }) });
}

function compactionContext(): SharedContext {
  const context = new SharedContext();
  context.makeAndAppend("junior", "senior", "message", { text: "prior evidence" });
  return context;
}

function expectBudget(
  expected: Pick<RunBudgetExceededError, "role" | "kind" | "unit" | "phase">,
): (error: unknown) => boolean {
  return (error) => {
    assert.ok(error instanceof RunBudgetExceededError);
    assert.equal(error.role, expected.role, error.message);
    assert.equal(error.kind, expected.kind, error.message);
    assert.equal(error.unit, expected.unit, error.message);
    assert.equal(error.phase, expected.phase, error.message);
    return true;
  };
}

test("CLI-config budget values keep zero active and nano-USD units unchanged", () => {
  const cfg = resolveConfig({
    provider: "mock",
    maxTokens: 5,
    budgetMaxTokens: 0,
    budgetMaxCostNanoUsd: 1_000_000_000,
  });
  const budget = runBudgetFromConfig(cfg);
  assert.deepEqual(budget, { maxTokens: 0, maxCostNanoUsd: 1_000_000_000 });

  const roles = {
    senior: {
      family: "openai-compatible" as const,
      maxOutputTokens: 5,
      price: { model: "local", inputPer1M: 0, outputPer1M: 0 },
    },
    junior: {
      family: "openai-compatible" as const,
      maxOutputTokens: 5,
      price: { model: "local", inputPer1M: 0, outputPer1M: 0 },
    },
  };
  const zeroTokens = new RunBudgetLedger({ maxTokens: 0 }, roles);
  assert.throws(
    () => zeroTokens.reserve("senior", "consult", [], []),
    expectBudget({ role: "senior", kind: "consult", unit: "tokens", phase: "before" }),
  );

  const nanoUsd = new RunBudgetLedger({ maxCostNanoUsd: budget!.maxCostNanoUsd! }, roles);
  const reservation = nanoUsd.reserve("senior", "consult", [], []);
  assert.equal(reservation.costNanoUsd, 0, "zero-priced local weights cost zero nano-USD");
});

test("no run budget preserves the ordinary consult call sequence and usage", async () => {
  const senior = new MeteredProvider(new MockProvider(), 10, 5);
  const junior = new MeteredProvider(new MockProvider(), 10, 5);
  const harness = new TwoBrothersHarness(config(), { senior, junior });
  const result = await harness.run("ordinary run");
  assert.deepEqual(
    senior.calls.map((call) => call.kind),
    ["consult", "review", "decision"],
  );
  assert.deepEqual(
    junior.calls.map((call) => call.kind),
    ["proposal"],
  );
  assert.deepEqual(result.usage, {
    model_calls: 4,
    input_tokens: 40,
    output_tokens: 20,
    cached_tokens: 0,
    cache_write_tokens: 0,
  });
});

test("token budget is shared across roles and rejects before the junior call", async () => {
  const senior = new MeteredProvider(new MockProvider(), 9500, 5);
  const junior = new MeteredProvider(new MockProvider(), 0, 0);
  const harness = new TwoBrothersHarness(config(), {
    senior,
    junior,
    budget: { maxTokens: 10_000 },
  });
  await assert.rejects(
    () => harness.run("shared token limit"),
    expectBudget({ role: "junior", kind: "proposal", unit: "tokens", phase: "before" }),
  );
  assert.equal(senior.calls.length, 1);
  assert.equal(junior.calls.length, 0);
});

test("cross-role token refusal retains the spend already incurred", async () => {
  const senior = new MeteredProvider(new MockProvider(), 9500, 5);
  const junior = new MeteredProvider(new MockProvider(), 0, 0);
  const harness = new TwoBrothersHarness(config(), {
    senior,
    junior,
    budget: { maxTokens: 10_000 },
  });
  const error = await harness.run("retain failed usage").catch((caught) => caught);
  assert.ok(error instanceof RunBudgetExceededError);
  assert.deepEqual(runFailureUsage(error), {
    model_calls: 1,
    input_tokens: 9500,
    output_tokens: 5,
    cached_tokens: 0,
    cache_write_tokens: 0,
  });
});

test("nano-USD budget uses explicit per-role prices before dispatch", async () => {
  const senior = new MeteredProvider(new MockProvider(), 9500, 5);
  const junior = new MeteredProvider(new MockProvider(), 0, 0);
  const price = { model: "synthetic", inputPer1M: 1, outputPer1M: 1 };
  const harness = new TwoBrothersHarness(config(), {
    senior,
    junior,
    budget: { maxCostNanoUsd: 10_000_000, prices: { senior: price, junior: price } },
  });
  await assert.rejects(
    () => harness.run("shared cost limit"),
    expectBudget({ role: "junior", kind: "proposal", unit: "nanoUsd", phase: "before" }),
  );
  assert.equal(senior.calls.length, 1);
  assert.equal(junior.calls.length, 0);
});

test("a repair re-ask is admitted against the same whole-run ledger", async () => {
  const senior = new MeteredProvider(new MockProvider(), 9500, 5, () => "not json");
  const junior = new MeteredProvider(new MockProvider(), 0, 0);
  const harness = new TwoBrothersHarness(config(), {
    senior,
    junior,
    budget: { maxTokens: 10_000 },
  });
  const error = await harness.run("repair budget").catch((caught) => caught);
  assert.ok(error instanceof RunBudgetExceededError);
  assert.equal(error.role, "senior");
  assert.equal(error.kind, "consult");
  assert.equal(error.phase, "before");
  assert.equal(senior.calls.length, 1);
  assert.equal(junior.calls.length, 0);
  assert.deepEqual(runFailureUsage(error), {
    model_calls: 1,
    input_tokens: 9500,
    output_tokens: 5,
    cached_tokens: 0,
    cache_write_tokens: 0,
  });
});

test("every tool-loop iteration is admitted before dispatch", async () => {
  const senior = new MeteredProvider(new MockProvider(), 0, 0);
  const junior = new MeteredProvider(
    new MockProvider([{ tool: "note", args: {} }, { text: "done" }]),
    9500,
    5,
  );
  let executions = 0;
  const note: Tool = {
    name: "note",
    description: "Record a note",
    parameters: { type: "object", properties: {} },
    mutability: "none",
    execute: () => {
      executions += 1;
      return "noted";
    },
  };
  const harness = new TwoBrothersHarness(config("work"), {
    senior,
    junior,
    toolScopes: { junior: [note] },
    budget: { maxTokens: 10_000 },
  });
  const error = await harness.run("tool loop budget").catch((caught) => caught);
  assert.ok(error instanceof RunBudgetExceededError);
  assert.equal(error.role, "junior");
  assert.equal(error.kind, "deliverable");
  assert.equal(error.phase, "before");
  assert.equal(senior.calls.length, 1);
  assert.equal(junior.calls.length, 1);
  assert.equal(executions, 1);
  assert.deepEqual(runFailureUsage(error), {
    model_calls: 2,
    input_tokens: 9500,
    output_tokens: 5,
    cached_tokens: 0,
    cache_write_tokens: 0,
  });
});

test("compaction admission fails the run instead of degrading to a warning", async () => {
  const senior = new MeteredProvider(new MockProvider(), 0, 0);
  const junior = new MeteredProvider(new MockProvider(), 0, 0);
  const harness = new TwoBrothersHarness(config(), {
    senior,
    junior,
    compaction: { force: true, keepRecentChars: 1 },
    budget: { maxTokens: 1 },
  });
  const context = new SharedContext();
  context.makeAndAppend("junior", "senior", "message", { text: "prior evidence" });
  await assert.rejects(
    () => harness.run("compaction budget", context),
    expectBudget({ role: "senior", kind: "compaction", unit: "tokens", phase: "before" }),
  );
  assert.equal(senior.calls.length, 0);
  assert.equal(junior.calls.length, 0);
});

test("actual provider usage above the limit fails after the call", async () => {
  const senior = new MeteredProvider(new MockProvider(), 6000, 5);
  const junior = new MeteredProvider(new MockProvider(), 0, 0);
  const harness = new TwoBrothersHarness(config(), {
    senior,
    junior,
    budget: { maxTokens: 5000 },
  });
  const error = await harness.run("actual overrun").catch((caught) => caught);
  assert.ok(error instanceof RunBudgetExceededError);
  assert.equal(error.phase, "after");
  assert.equal(error.role, "senior");
  assert.deepEqual(runFailureUsage(error), {
    model_calls: 1,
    input_tokens: 6000,
    output_tokens: 5,
    cached_tokens: 0,
    cache_write_tokens: 0,
  });
});

test("budget refusal reports the allowance left after prior spend", () => {
  const ledger = new RunBudgetLedger(
    { maxTokens: 15 },
    {
      senior: { family: "openai-compatible", maxOutputTokens: 5 },
      junior: { family: "openai-compatible", maxOutputTokens: 5 },
    },
  );
  const first = ledger.reserve("senior", "consult", [], []);
  ledger.settle(
    [first],
    { model_calls: 1, input_tokens: 10, output_tokens: 0, cached_tokens: 0, cache_write_tokens: 0 },
    "senior",
    "consult",
  );
  assert.throws(
    () => ledger.reserve("junior", "proposal", [], []),
    (error: unknown) => {
      assert.ok(error instanceof RunBudgetExceededError);
      assert.equal(error.remaining, 5);
      assert.equal(error.required, 7);
      return true;
    },
  );
});

test("actual token settlement includes each provider family's cache counters", () => {
  for (const [family, total] of [
    ["anthropic", 95],
    ["google", 55],
  ] as const) {
    const ledger = new RunBudgetLedger(
      { maxTokens: 50 },
      {
        senior: { family, maxOutputTokens: 5 },
        junior: { family, maxOutputTokens: 5 },
      },
    );
    const reservation = ledger.reserve("senior", "consult", [], []);
    assert.throws(
      () =>
        ledger.settle(
          [reservation],
          {
            model_calls: 1,
            input_tokens: 20,
            output_tokens: 5,
            cached_tokens: 30,
            cache_write_tokens: 40,
          },
          "senior",
          "consult",
        ),
      (error: unknown) => {
        assert.ok(error instanceof RunBudgetExceededError);
        assert.equal(error.phase, "after");
        assert.equal(error.required, total);
        return true;
      },
    );
  }
});

test("actual nano-USD settlement prices cache reads and writes separately", () => {
  const price = {
    model: "synthetic",
    inputPer1M: 1,
    outputPer1M: 1,
    cachedInputPer1M: 0.1,
    cacheWritePer1M: 1.25,
  };
  const ledger = new RunBudgetLedger(
    { maxCostNanoUsd: 77_000 },
    {
      senior: { family: "anthropic", maxOutputTokens: 5, price },
      junior: { family: "anthropic", maxOutputTokens: 5, price },
    },
  );
  const reservation = ledger.reserve("senior", "consult", [], []);
  assert.throws(
    () =>
      ledger.settle(
        [reservation],
        {
          model_calls: 1,
          input_tokens: 20,
          output_tokens: 5,
          cached_tokens: 30,
          cache_write_tokens: 40,
        },
        "senior",
        "consult",
      ),
    (error: unknown) => {
      assert.ok(error instanceof RunBudgetExceededError);
      assert.equal(error.unit, "nanoUsd");
      assert.equal(error.phase, "after");
      assert.equal(error.required, 78_000);
      return true;
    },
  );
});

test("a budgeted run fails closed when usage becomes unreadable", async () => {
  class UnreadableUsageProvider extends MeteredProvider {
    private snapshots = 0;

    constructor() {
      super(new MockProvider(), 0, 0);
    }

    override usageSnapshot(): UsageTotals {
      this.snapshots += 1;
      if (this.snapshots > 1) throw new Error("usage unavailable");
      return super.usageSnapshot();
    }
  }
  const senior = new UnreadableUsageProvider();
  const harness = new TwoBrothersHarness(config(), {
    senior,
    junior: new MeteredProvider(new MockProvider(), 0, 0),
    budget: { maxTokens: 10_000 },
  });
  await assert.rejects(() => harness.run("unreadable usage"), /usage unavailable/);
  assert.equal(senior.calls.length, 1);
});

test("budgeted calls reject malformed, missing, non-finite, negative, and unsafe usage", async () => {
  const invalidCases: Array<{ name: string; apply: (usage: UsageTotals) => unknown }> = [
    { name: "null snapshot", apply: () => null },
    { name: "empty snapshot", apply: () => ({}) },
    { name: "array snapshot", apply: () => [] },
  ];
  for (const key of USAGE_KEYS) {
    invalidCases.push(
      {
        name: `missing ${key}`,
        apply: (usage) => {
          const copy: Record<string, unknown> = { ...usage };
          delete copy[key];
          return copy;
        },
      },
      { name: `NaN ${key}`, apply: (usage) => ({ ...usage, [key]: Number.NaN }) },
      { name: `negative ${key}`, apply: (usage) => ({ ...usage, [key]: -1 }) },
      { name: `infinite ${key}`, apply: (usage) => ({ ...usage, [key]: Number.POSITIVE_INFINITY }) },
      {
        name: `unsafe ${key}`,
        apply: (usage) => ({ ...usage, [key]: Number.MAX_SAFE_INTEGER + 1 }),
      },
    );
  }
  invalidCases.push({
    name: "NaN optional prompt_tokens",
    apply: (usage) => ({ ...usage, prompt_tokens: Number.NaN }),
  });

  for (const invalid of invalidCases) {
    const senior = new SnapshotUsageProvider(new MockProvider(), 10, 5, (snapshot, usage) =>
      snapshot === 1 ? usage : (invalid.apply(usage) as UsageTotals),
    );
    const harness = new TwoBrothersHarness(config(), {
      senior,
      junior: new MeteredProvider(new MockProvider(), 0, 0),
      budget: { maxTokens: 1_000_000 },
    });
    const error = await harness.run(invalid.name).catch((caught) => caught);
    assert.ok(error instanceof RunBudgetUsageError, `${invalid.name}: ${String(error)}`);
    assert.equal(senior.calls.length, 1, `${invalid.name} fails before another model call`);
  }
});

test("a budget rejects malformed pre-call usage before dispatch", async () => {
  const senior = new SnapshotUsageProvider(new MockProvider(), 10, 5, () => ({}) as UsageTotals);
  const harness = new TwoBrothersHarness(config(), {
    senior,
    junior: new MeteredProvider(new MockProvider(), 0, 0),
    budget: { maxTokens: 1_000_000 },
  });
  await assert.rejects(() => harness.run("bad before snapshot"), RunBudgetUsageError);
  assert.equal(senior.calls.length, 0);
});

test("a budget rejects a decreasing cumulative counter instead of charging zero", async () => {
  const senior = new SnapshotUsageProvider(new MockProvider(), 10, 5, (snapshot, usage) =>
    snapshot === 1 ? { ...usage, input_tokens: 100 } : usage,
  );
  const harness = new TwoBrothersHarness(config(), {
    senior,
    junior: new MeteredProvider(new MockProvider(), 0, 0),
    budget: { maxTokens: 1_000_000 },
  });
  await assert.rejects(
    () => harness.run("reset usage counter"),
    (error: unknown) =>
      error instanceof RunBudgetUsageError && /input_tokens decreased/.test(error.message),
  );
  assert.equal(senior.calls.length, 1);
});

test("malformed usage remains fail-soft without a budget", async () => {
  const senior = new SnapshotUsageProvider(new MockProvider(), 10, 5, (snapshot, usage) =>
    snapshot === 2 ? { ...usage, input_tokens: Number.NaN } : usage,
  );
  const harness = new TwoBrothersHarness(config(), {
    senior,
    junior: new MeteredProvider(new MockProvider(), 0, 0),
  });
  const result = await harness.run("unbudgeted malformed usage");
  assert.ok(result.decision.decision);
  assert.equal(result.usage.model_calls, 4);
  assert.equal(result.usage.input_tokens, 30, "the provider's later readable cumulative total survives");
});

test("compaction post-call usage failures propagate only with an active budget", async () => {
  for (const budgeted of [false, true]) {
    const senior = new SnapshotUsageProvider(
      new MockProvider(),
      10,
      5,
      (snapshot, usage) => {
        if (snapshot === 2) throw new Error("usage unavailable");
        return usage;
      },
    );
    const harness = new TwoBrothersHarness(config(), {
      senior,
      junior: new MeteredProvider(new MockProvider(), 0, 0),
      compaction: { force: true, keepRecentChars: 1 },
      ...(budgeted ? { budget: { maxTokens: 1_000_000 } } : {}),
    });
    if (budgeted) {
      await assert.rejects(
        () => harness.run("budgeted compaction usage", compactionContext()),
        (error: unknown) =>
          error instanceof RunBudgetUsageError && /usage unavailable/.test(error.message),
      );
      assert.deepEqual(senior.calls.map((call) => call.kind), ["compaction"]);
    } else {
      const result = await harness.run("unbudgeted compaction usage", compactionContext());
      assert.equal(result.warnings.length, 0);
      assert.equal(senior.calls[0]?.kind, "compaction");
      assert.equal(result.usage.model_calls, 5, "the run continues and measures later calls");
    }
  }
});

test("ordinary compaction failures stay fail-soft and settle recorded usage with or without a budget", async () => {
  for (const budgeted of [false, true]) {
    const senior = new MeteredProvider(new MockProvider(), 10, 5, (text, kind) => {
      if (kind === "compaction") throw new Error("summarizer failed");
      return text;
    });
    const harness = new TwoBrothersHarness(config(), {
      senior,
      junior: new MeteredProvider(new MockProvider(), 0, 0),
      compaction: { force: true, keepRecentChars: 1 },
      ...(budgeted ? { budget: { maxTokens: 1_000_000 } } : {}),
    });
    const result = await harness.run("ordinary compaction failure", compactionContext());
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0]!, /context compaction failed \(summarizer failed\)/);
    assert.equal(senior.calls[0]?.kind, "compaction");
    assert.equal(result.usage.model_calls, 5, "the failed summarizer's recorded call is still charged");
    assert.equal(result.usageByRole?.senior.model_calls, 4);
  }
});

test("unbudgeted node usage snapshots are fail-soft while budgeted snapshots fail closed", async () => {
  for (const budgeted of [false, true]) {
    const senior = new SnapshotUsageProvider(new MockProvider(), 10, 5, (snapshot, usage) => {
      if (snapshot >= 3) throw new Error("usage unavailable");
      return usage;
    });
    const harness = new TwoBrothersHarness(config(), {
      senior,
      junior: new MeteredProvider(new MockProvider(), 0, 0),
      ...(budgeted ? { budget: { maxTokens: 1_000_000 } } : {}),
    });
    if (budgeted) {
      await assert.rejects(
        () => harness.run("budgeted node snapshot"),
        (error: unknown) =>
          error instanceof RunBudgetUsageError && /usage unavailable/.test(error.message),
      );
      assert.equal(senior.calls.length, 1, "the first node completed before its usage snapshot failed");
    } else {
      const result = await harness.run("unbudgeted node snapshot");
      assert.ok(result.decision.decision);
      assert.equal(senior.calls.length, 3);
    }
  }
});

test("unbudgeted result usage snapshots are fail-soft while budgeted snapshots fail closed", async () => {
  for (const budgeted of [false, true]) {
    let finalNodeUsageEmitted = false;
    const senior = new SnapshotUsageProvider(new MockProvider(), 10, 5, (_snapshot, usage) => {
      if (finalNodeUsageEmitted) throw new Error("usage unavailable");
      return usage;
    });
    const harness = new TwoBrothersHarness(config(), {
      senior,
      junior: new MeteredProvider(new MockProvider(), 0, 0),
      onEvent: (event) => {
        if (event.type === "usage" && event.usage.model_calls === 4) finalNodeUsageEmitted = true;
      },
      ...(budgeted ? { budget: { maxTokens: 1_000_000 } } : {}),
    });
    if (budgeted) {
      await assert.rejects(
        () => harness.run("budgeted result snapshot"),
        (error: unknown) =>
          error instanceof RunBudgetUsageError && /usage unavailable/.test(error.message),
      );
    } else {
      const result = await harness.run("unbudgeted result snapshot");
      assert.equal(finalNodeUsageEmitted, true, "the failure is armed only after the final node");
      assert.ok(result.decision.decision);
    }
  }
});

test("unbudgeted cancellation usage snapshots are fail-soft while budgeted snapshots fail closed", async () => {
  for (const budgeted of [false, true]) {
    const controller = new AbortController();
    const senior = new SnapshotUsageProvider(
      new MockProvider(),
      10,
      5,
      (snapshot, usage) => {
        if (snapshot >= 3) throw new Error("usage unavailable");
        return usage;
      },
      () => {
        controller.abort();
        throw new ProviderAbortError();
      },
    );
    const harness = new TwoBrothersHarness(config(), {
      senior,
      junior: new MeteredProvider(new MockProvider(), 0, 0),
      signal: controller.signal,
      ...(budgeted ? { budget: { maxTokens: 1_000_000 } } : {}),
    });
    if (budgeted) {
      await assert.rejects(
        () => harness.run("budgeted cancellation snapshot"),
        (error: unknown) =>
          error instanceof RunBudgetUsageError && /usage unavailable/.test(error.message),
      );
    } else {
      const result = await harness.run("unbudgeted cancellation snapshot");
      assert.equal(result.cancelled, true);
      assert.deepEqual(result.errors, ["stopped by operator"]);
      assert.equal(senior.calls.length, 1);
    }
  }
});

test("invalid settlement releases its reservation without inventing spend", () => {
  const roles = {
    senior: { family: "openai-compatible" as const, maxOutputTokens: 5 },
    junior: { family: "openai-compatible" as const, maxOutputTokens: 5 },
  };
  const probe = new RunBudgetLedger({ maxTokens: 1000 }, roles);
  const required = probe.reserve("senior", "consult", [], []).tokens;
  const ledger = new RunBudgetLedger({ maxTokens: required }, roles);
  const reservation = ledger.reserve("senior", "consult", [], []);

  assert.throws(
    () => ledger.settle([reservation], {} as UsageTotals, "senior", "consult"),
    RunBudgetUsageError,
  );
  const replacement = ledger.reserve("senior", "consult", [], []);
  assert.equal(replacement.tokens, required, "the invalid settlement left the full allowance");
  ledger.release([replacement]);
});

test("budget configuration fails closed before any model call", async () => {
  const noCap = new TwoBrothersHarness(resolveConfig({ provider: "mock", mode: "consult" }), {
    senior: new MeteredProvider(new MockProvider(), 0, 0),
    junior: new MeteredProvider(new MockProvider(), 0, 0),
    budget: { maxTokens: 10_000 },
  });
  await assert.rejects(() => noCap.run("missing cap"), /requires a positive maxTokens cap/);

  const noPrice = new TwoBrothersHarness(config(), {
    senior: new MeteredProvider(new MockProvider(), 0, 0),
    junior: new MeteredProvider(new MockProvider(), 0, 0),
    budget: { maxCostNanoUsd: 1000 },
  });
  await assert.rejects(() => noPrice.run("missing price"), /requires a price for the senior model/);

  class UntrackedProvider implements Provider {
    private readonly delegate = new MockProvider();
    async chat(messages: ChatMessage[], kind = "message"): Promise<string> {
      return this.delegate.chat(messages, kind);
    }
  }
  const untracked = new TwoBrothersHarness(config(), {
    senior: new UntrackedProvider(),
    junior: new MeteredProvider(new MockProvider(), 0, 0),
    budget: { maxTokens: 10_000 },
  });
  await assert.rejects(() => untracked.run("untracked"), /requires usage tracking for the senior provider/);
});

test("RunBudgetUsageError is part of the package public API", () => {
  assert.equal(PublicRunBudgetUsageError, RunBudgetUsageError);
});

test("budget admission uses the provider's effective output cap", async () => {
  class HeadroomProvider extends MeteredProvider {
    readonly maxTokens = 1024;
    readonly maxOutputTokens = 2048;
    readonly prompts: ChatMessage[][] = [];

    constructor() {
      super(new MockProvider(), 0, 0);
    }

    override async chat(
      messages: ChatMessage[],
      responseKind = "message",
      signal?: AbortSignal,
      options?: ChatOptions,
    ): Promise<string> {
      this.prompts.push(messages);
      return super.chat(messages, responseKind, signal, options);
    }
  }
  const probe = new HeadroomProvider();
  await new TwoBrothersHarness(config(), {
    senior: probe,
    junior: new MeteredProvider(new MockProvider(), 0, 0),
  }).run("probe effective output cap");
  const promptTokens =
    estimateTokens(JSON.stringify(probe.prompts[0]!)) + estimateTokens(JSON.stringify([]));
  const cap = promptTokens + 1500;
  const senior = new HeadroomProvider();
  const harness = new TwoBrothersHarness(config(), {
    senior,
    junior: new MeteredProvider(new MockProvider(), 0, 0),
    budget: { maxTokens: cap },
  });
  await assert.rejects(
    () => harness.run("effective output cap"),
    (error: unknown) => {
      assert.ok(error instanceof RunBudgetExceededError);
      assert.equal(error.unit, "tokens");
      assert.equal(error.phase, "before");
      assert.equal(error.limit, cap);
      assert.ok(error.required > cap, "the effective 2048-token cap cannot fit the allowance");
      return true;
    },
  );
  assert.equal(senior.calls.length, 0, "the under-reserved request never reaches the provider");
});

test("malformed explicit role prices fail closed before dispatch", async () => {
  const validPrice = { model: "synthetic", inputPer1M: 1, outputPer1M: 1 };
  const invalidPrices: Array<{ name: string; price: unknown; pattern: RegExp }> = [
    { name: "empty object", price: {}, pattern: /inputPer1M/ },
    { name: "null", price: null, pattern: /price|model/ },
    { name: "array", price: [], pattern: /object|inputPer1M/ },
    { name: "missing output rate", price: { inputPer1M: 1 }, pattern: /outputPer1M/ },
    { name: "string rate", price: { inputPer1M: "1", outputPer1M: 1 }, pattern: /inputPer1M/ },
    { name: "NaN rate", price: { inputPer1M: Number.NaN, outputPer1M: 1 }, pattern: /inputPer1M/ },
    {
      name: "infinite rate",
      price: { inputPer1M: 1, outputPer1M: Number.POSITIVE_INFINITY },
      pattern: /outputPer1M/,
    },
    { name: "negative rate", price: { inputPer1M: -1, outputPer1M: 1 }, pattern: /inputPer1M/ },
    {
      name: "invalid cache-read rate",
      price: { ...validPrice, cachedInputPer1M: -1 },
      pattern: /cachedInputPer1M/,
    },
    {
      name: "invalid cache-write rate",
      price: { ...validPrice, cacheWritePer1M: Number.NaN },
      pattern: /cacheWritePer1M/,
    },
  ];
  for (const invalid of invalidPrices) {
    const senior = new MeteredProvider(new MockProvider(), 0, 0);
    const harness = new TwoBrothersHarness(config(), {
      senior,
      junior: new MeteredProvider(new MockProvider(), 0, 0),
      budget: {
        maxCostNanoUsd: 1_000_000,
        prices: { senior: invalid.price, junior: validPrice } as RunBudget["prices"],
      },
    });
    await assert.rejects(() => harness.run(invalid.name), invalid.pattern, invalid.name);
    assert.equal(senior.calls.length, 0, `${invalid.name} fails before dispatch`);
  }
});

test("unsafe computed nano-USD reservations fail closed", async () => {
  for (const inputPer1M of [100_000_000_000, Number.MAX_VALUE]) {
    const senior = new MeteredProvider(new MockProvider(), 0, 0);
    const price = { model: "synthetic", inputPer1M, outputPer1M: inputPer1M };
    const harness = new TwoBrothersHarness(config(), {
      senior,
      junior: new MeteredProvider(new MockProvider(), 0, 0),
      budget: { maxCostNanoUsd: Number.MAX_SAFE_INTEGER, prices: { senior: price, junior: price } },
    });
    await assert.rejects(() => harness.run("unsafe nano-USD"), RunBudgetUsageError);
    assert.equal(senior.calls.length, 0);
  }
});

test("cost admission reserves the worst cache-write prompt rate", () => {
  const price = {
    model: "synthetic",
    inputPer1M: 1,
    outputPer1M: 1,
    cachedInputPer1M: 0.1,
    cacheWritePer1M: 10,
  };
  const roles = {
    senior: { family: "anthropic" as const, maxOutputTokens: 5, price },
    junior: { family: "anthropic" as const, maxOutputTokens: 5, price },
  };
  const messages: ChatMessage[] = [{ role: "user", content: "cache-write admission" }];
  const promptTokens = estimateTokens(JSON.stringify(messages)) + estimateTokens(JSON.stringify([]));
  const required = (promptTokens * 10 + 5) * 1000;
  const ledger = new RunBudgetLedger({ maxCostNanoUsd: required - 1 }, roles);
  assert.throws(
    () => ledger.reserve("senior", "consult", messages, []),
    (error: unknown) => {
      assert.ok(error instanceof RunBudgetExceededError);
      assert.equal(error.unit, "nanoUsd");
      assert.equal(error.required, required);
      return true;
    },
  );
  const exact = new RunBudgetLedger({ maxCostNanoUsd: required }, roles);
  exact.release([exact.reserve("senior", "consult", messages, [])]);
});

class OverflowOnFirstCompactionProvider extends MeteredProvider {
  readonly compactionMessages: ChatMessage[][] = [];
  private compactions = 0;

  constructor() {
    super(new MockProvider(), 145, 5);
  }

  override async chat(
    messages: ChatMessage[],
    responseKind = "message",
    signal?: AbortSignal,
    options?: ChatOptions,
  ): Promise<string> {
    if (responseKind === "compaction") this.compactionMessages.push(messages);
    const text = await super.chat(messages, responseKind, signal, options);
    if (responseKind === "compaction" && this.compactions++ === 0) {
      throw new ProviderContextOverflowError(400, "synthetic summarizer overflow");
    }
    return text;
  }
}

function largeCompactionContext(): SharedContext {
  const context = new SharedContext();
  for (let index = 0; index < 6; index += 1) {
    context.makeAndAppend("junior", "senior", "message", {
      text: `evidence ${index}: ${"x".repeat(1900)}`,
    });
  }
  return context;
}

test("compaction retry is admitted after the failed attempt settles", async () => {
  const compaction = { force: true, keepRecentChars: 1, thresholdChars: 2500, reserveChars: 1 };
  const probeSenior = new OverflowOnFirstCompactionProvider();
  const probe = new TwoBrothersHarness(config(), {
    senior: probeSenior,
    junior: new MeteredProvider(new MockProvider(), 0, 0),
    compaction,
  });
  await probe.run("probe compaction reservations", largeCompactionContext());
  assert.equal(probeSenior.compactionMessages.length, 2);
  const retryMessages = probeSenior.compactionMessages[1]!;
  const retryReservation =
    estimateTokens(JSON.stringify(retryMessages)) + estimateTokens(JSON.stringify([])) + 5;
  const firstActualUsage = 150;
  const cap = firstActualUsage + retryReservation;

  const senior = new OverflowOnFirstCompactionProvider();
  const harness = new TwoBrothersHarness(config(), {
    senior,
    junior: new MeteredProvider(new MockProvider(), 0, 0),
    compaction,
    budget: { maxTokens: cap },
  });
  const error = await harness.run("sequential compaction admission", largeCompactionContext()).catch(
    (caught) => caught,
  );
  assert.ok(error instanceof RunBudgetExceededError);
  assert.equal(error.role, "senior");
  assert.equal(
    error.kind,
    "consult",
    `${error.phase}: required ${error.required}, limit ${error.limit}, remaining ${error.remaining}`,
  );
  assert.equal(error.phase, "before");
  assert.deepEqual(
    senior.calls.map((call) => call.kind),
    ["compaction", "compaction"],
    "the tighter retry fits after the first reservation and its actual usage settle",
  );
  assert.equal(senior.compactionMessages[1]?.length, retryMessages.length);
});

class RetryingProvider implements Provider {
  readonly supportsAttemptAccounting = true;
  attempts = 0;
  private readonly usage = new UsageTracker();

  async chat(
    messages: ChatMessage[],
    responseKind = "message",
    signal?: AbortSignal,
    options?: ChatOptions,
  ): Promise<string> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const accounting = options?.attemptAccounting;
      assert.ok(accounting, "the harness supplied per-attempt accounting");
      const reservation = accounting.reserve(messages, []);
      this.attempts += 1;
      const usage: UsageTotals = {
        model_calls: 1,
        input_tokens: attempt === 0 ? 9500 : 10,
        output_tokens: 5,
        cached_tokens: 0,
        cache_write_tokens: 0,
      };
      this.usage.record(usage.input_tokens, usage.output_tokens, 0);
      if (attempt === 0) {
        accounting.settle(reservation, usage, new Error("synthetic retryable failure"));
        continue;
      }
      accounting.settle(reservation, usage, undefined);
      return new MockProvider().chat(messages, responseKind, signal, options);
    }
    throw new Error("unreachable retry state");
  }

  usageSnapshot(): UsageTotals {
    return this.usage.snapshot();
  }
}

test("each retry attempt is admitted and failed-attempt usage remains charged", async () => {
  const senior = new RetryingProvider();
  const harness = new TwoBrothersHarness(config(), {
    senior,
    junior: new MeteredProvider(new MockProvider(), 0, 0),
    budget: { maxTokens: 10_000 },
  });
  const error = await harness.run("retry admission").catch((caught) => caught);
  assert.ok(error instanceof RunBudgetExceededError);
  assert.equal(error.role, "senior");
  assert.equal(error.kind, "consult");
  assert.equal(error.phase, "before");
  assert.equal(senior.attempts, 1, "the second HTTP attempt is refused before dispatch");
  assert.deepEqual(runFailureUsage(error), {
    model_calls: 1,
    input_tokens: 9500,
    output_tokens: 5,
    cached_tokens: 0,
    cache_write_tokens: 0,
  });
});

class RecordingMeteredProvider extends MeteredProvider {
  readonly requests: Array<{ messages: ChatMessage[]; tools: Tool[] }> = [];

  override async chat(
    messages: ChatMessage[],
    responseKind = "message",
    signal?: AbortSignal,
    options?: ChatOptions,
  ): Promise<string> {
    this.requests.push({ messages, tools: [] });
    return super.chat(messages, responseKind, signal, options);
  }

  override async chatWithTools(
    messages: ChatMessage[],
    tools: Tool[],
    options: ToolChatOptions = {},
  ): Promise<ToolChatResponse> {
    this.requests.push({ messages, tools });
    return super.chatWithTools(messages, tools, options);
  }
}

class SubagentThenFailProvider extends MockProvider {
  readonly requests: Array<{ messages: ChatMessage[]; tools: Tool[] }> = [];
  private calls = 0;

  constructor() {
    super([{ tool: SUBAGENT_TOOL_NAME, args: { task: "Inspect one file." } }]);
  }

  override async chatWithTools(
    messages: ChatMessage[],
    tools: Tool[],
    options: ToolChatOptions = {},
  ): Promise<ToolChatResponse> {
    this.requests.push({ messages, tools });
    if (this.calls++ === 0) return super.chatWithTools(messages, tools, options);
    throw new Error("parent provider failed after helper");
  }
}

test("helper provider calls consume the same parent whole-run ledger", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-helper-budget-"));
  try {
    const makeHarness = (budget?: { maxTokens: number }) => {
      const parent = new SubagentThenFailProvider();
      const child = new RecordingMeteredProvider(
        new MockProvider([{ text: "helper report" }]),
        5000,
        5,
      );
      const harness = new TwoBrothersHarness(config(), {
        senior: parent,
        junior: new MeteredProvider(new MockProvider(), 0, 0),
        subagents: {
          store: new SubagentStore(path.join(root, `subagents-${Math.random()}`)),
          parentSession: "parent.jsonl",
          providerFactory: () => child,
        },
        ...(budget === undefined ? {} : { budget }),
      });
      return { harness, parent, child };
    };

    const probe = makeHarness();
    await probe.harness.run("probe helper reservation").catch(() => undefined);
    assert.equal(probe.parent.requests.length, 2);
    assert.equal(probe.child.requests.length, 1);
    const helper = probe.child.requests[0]!;
    const helperReservation =
      estimateTokens(JSON.stringify(helper.messages)) +
      estimateTokens(JSON.stringify(helper.tools)) +
      5;
    const firstParent = probe.parent.requests[0]!;
    const firstParentReservation =
      estimateTokens(JSON.stringify(firstParent.messages)) +
      estimateTokens(JSON.stringify(firstParent.tools)) +
      5;
    const cap = firstParentReservation + helperReservation;

    const actual = makeHarness({ maxTokens: cap });
    const error = await actual.harness.run("helper ledger").catch((caught) => caught);
    assert.ok(error instanceof RunBudgetExceededError, String(error));
    assert.equal(error.role, "junior");
    assert.equal(error.kind, "subagent");
    assert.equal(error.phase, "after");
    assert.equal(actual.parent.requests.length, 1, "the helper ran inside the parent's first tool call");
    assert.deepEqual(runFailureUsage(error), {
      model_calls: 2,
      input_tokens: 5010,
      output_tokens: 10,
      cached_tokens: 0,
      cache_write_tokens: 0,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
