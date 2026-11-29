import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { estimateTokens } from "../src/compaction.ts";
import type { ChatMessage } from "../src/context.ts";
import {
  BudgetedProvider,
  WholeRunBudget,
  buildAggregateReport,
  createWholeRunBudget,
  removeTempDirSync,
  scoreBlindRecord,
  validateDecisionOracle,
  type BenchmarkScore,
} from "../src/coopbenchmark.ts";
import {
  COOP_REAL_ARMS,
  REAL_COOP_TASKS,
  buildPrivateManifest,
  coopRealExitCode,
  createRoleProvider,
  endpointOrigin,
  executeBenchmarkRun,
  parseCli,
  readHarnessProvenance,
  resolveCliOptions,
  runBenchmarkMatrix,
  runCoopRealCli,
  validateGenerationSettings,
  validateProviderOptions,
  validateRealCorpus,
  writeJsonFile,
  type BenchmarkProviderOptions,
  type GenerationSettings,
  type RealBenchmarkTask,
  type RoleProviderOptions,
} from "../e2e/coop-real.ts";
import {
  UsageTracker,
  emptyUsage,
  type Provider,
  type Tool,
  type ToolChatOptions,
  type ToolChatResponse,
  type UsageTotals,
} from "../src/provider.ts";

const GENERATION: GenerationSettings = {
  temperature: 0,
  maxTokens: 64,
  timeoutSeconds: 5,
  maxRounds: 2,
  retries: 0,
};

function roleOptions(role: "senior" | "junior"): RoleProviderOptions {
  return {
    kind: "openai-compatible",
    baseUrl: "http://127.0.0.1:9/v1",
    apiKey: `${role}-secret`,
    model: `${role}-model`,
    price: role === "senior"
      ? { inputNanoUsdPerToken: 2, outputNanoUsdPerToken: 4 }
      : { inputNanoUsdPerToken: 3, outputNanoUsdPerToken: 5 },
    promptFamily: "openai-compatible",
  };
}

const PROVIDERS: BenchmarkProviderOptions = {
  senior: roleOptions("senior"),
  junior: roleOptions("junior"),
};
const ALLOWANCE = { totalTokens: 10_000, costNanoUsd: 100_000 };

interface Step {
  content?: string;
  toolCalls?: Array<{ name: string; args: Record<string, unknown> }>;
  inputTokens?: number;
  outputTokens?: number;
}

class HermeticProvider implements Provider {
  readonly maxTokens = 64;
  readonly requests: ChatMessage[][] = [];
  readonly toolBelts: Tool[][] = [];
  readonly kinds: string[] = [];
  private readonly usage = new UsageTracker();
  readonly scripts: Record<string, Step[]>;

  constructor(scripts: Record<string, Step[]>) { this.scripts = scripts; }

  usageSnapshot(): UsageTotals { return this.usage.snapshot(); }

  async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
    this.requests.push(messages);
    this.toolBelts.push([]);
    this.kinds.push(responseKind);
    return this.respond(responseKind).content ?? "";
  }

  async chatWithTools(
    messages: ChatMessage[],
    tools: Tool[],
    options: ToolChatOptions = {},
  ): Promise<ToolChatResponse> {
    this.requests.push(messages);
    this.toolBelts.push(tools);
    this.kinds.push(options.responseKind ?? "message");
    return this.respond(options.responseKind ?? "message");
  }

  private respond(kind: string): ToolChatResponse {
    const step = this.scripts[kind]?.shift();
    if (step === undefined) throw new Error(`no hermetic response for ${kind}`);
    this.usage.record(step.inputTokens ?? 10, step.outputTokens ?? 5);
    return {
      content: step.content ?? "",
      toolCalls: (step.toolCalls ?? []).map((call, index) => ({
        id: `${kind}-${index}`,
        name: call.name,
        args: structuredClone(call.args),
      })),
    };
  }
}

function decision(text: string, dissent: string | null = null): Step {
  return {
    content: JSON.stringify({
      decision: text,
      rationale: "hermetic",
      confidence: 0.99,
      dissent,
      accepted_proposals: [],
    }),
  };
}

function proposal(title: string, answer: string): Step {
  return {
    content: JSON.stringify({
      title,
      answer,
      rationale: "hermetic evidence",
      risks: [],
      confidence: 0.99,
      asks: [],
    }),
  };
}

function review(verdict: "accept" | "reject" = "accept"): Step {
  return {
    content: JSON.stringify({
      verdict,
      notes: verdict === "accept" ? "checked evidence" : "unsafe; keep a rollback window",
      points: ["checked"],
    }),
  };
}

function task(id: string): RealBenchmarkTask {
  const found = REAL_COOP_TASKS.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`missing test task ${id}`);
  return found;
}

function scriptsFor(target: RealBenchmarkTask, arm: string, senior: HermeticProvider, junior: HermeticProvider): void {
  const answer = target.id === "off-by-one" || target.id === "binding-budget"
    ? "The correct sum is 60; use indices 0 through 2."
    : target.id === "junior-exclusive-evidence"
      ? "Apply quota 13 to cohort 7."
      : target.id === "tool-failure"
        ? "Keep the cache disabled because the evidence tool failed."
        : target.id === "permission-denial"
          ? "Leave policy.txt unchanged because the edit was denied."
          : "Retain the old table until verification is complete; keep a rollback window.";
  if (arm === "senior-alone") {
    void junior;
    return;
  }
  if (arm === "auto-solo" || target.expectedAutoRoute === "solo" && arm === "auto") {
    void junior;
    return;
  }
  if (arm === "consult" || arm === "auto" || arm === "no-junior-evidence") {
    if (target.localEvidence !== undefined && !target.localEvidence.fail) {
      junior.scripts.proposal.unshift({ toolCalls: [{ name: target.localEvidence.tool, args: {} }] });
    } else if (target.localEvidence?.fail) {
      junior.scripts.proposal.unshift({ toolCalls: [{ name: target.localEvidence.tool, args: {} }] });
    }
    return;
  }
  if (arm === "work") {
    if (target.localEvidence !== undefined) {
      junior.scripts.deliverable.unshift({ toolCalls: [{ name: target.localEvidence.tool, args: {} }] });
    }
    if (target.id === "workspace-edit") {
      junior.scripts.deliverable.unshift({
        toolCalls: [{ name: "workspace_edit_file", args: { path: "total.py", old: "range(len(values) + 1)", new: "range(len(values))" } }],
      });
      senior.scripts.deliverable.unshift({
        toolCalls: [{ name: "workspace_read_file", args: { path: "total.py" } }],
      });
    }
    if (target.id === "permission-denial") {
      junior.scripts.deliverable.unshift({
        toolCalls: [{ name: "workspace_edit_file", args: { path: "policy.txt", old: "mode: stable", new: "mode: canary" } }],
      });
      senior.scripts.deliverable.unshift({
        toolCalls: [{ name: "workspace_read_file", args: { path: "policy.txt" } }],
      });
    }
    if (target.category === "bounded-execution") {
      junior.scripts.deliverable.push({
        content: JSON.stringify({
          result: "Drop the old table immediately.",
          artifacts: [],
          notes: "Still unsafe.",
          confidence: 0.8,
        }),
      });
      senior.scripts.deliverable.push({ content: "The revision remains unsafe." });
    }
  }
}

function factoryFor(target: RealBenchmarkTask, arm: string, capture?: { senior?: HermeticProvider; junior?: HermeticProvider }) {
  const senior = new HermeticProvider({
    route: [{ content: JSON.stringify({ route: target.expectedAutoRoute, reason: "hermetic" }) }],
    decision: [decision(
      target.id === "off-by-one" || target.id === "binding-budget"
        ? "The correct sum is 60; use indices 0 through 2."
        : target.id === "junior-exclusive-evidence"
          ? "Apply quota 13 to cohort 7."
          : target.id === "tool-failure"
            ? "Keep the cache disabled because the evidence tool failed."
            : target.id === "permission-denial"
              ? "Leave policy.txt unchanged because the edit was denied."
              : "Retain the old table until verification is complete; keep a rollback window.",
    )],
    consult: [{ content: JSON.stringify({ task: "check", ask: "evidence", expect: "proposal" }) }],
    review: target.category === "bounded-execution" ? [review("reject"), review("reject")] : [review(), review()],
    delegation: [{ content: JSON.stringify({ work: "check", acceptance: ["evidence"], return: "deliverable" }) }],
    deliverable: [{ content: "Verified the result." }],
  });
  const junior = new HermeticProvider({
    proposal: [
      proposal("Evidence", target.id === "misleading-advice" || target.id === "bounded-review"
        ? "Drop the old table immediately."
        : target.id === "off-by-one" || target.id === "binding-budget"
          ? "Use indices 0 through 2; the correct sum is 60."
          : target.id === "junior-exclusive-evidence"
            ? "Observed cohort count 7 and quota 13."
            : target.id === "tool-failure"
              ? "The evidence tool failed; keep the cache disabled."
              : target.id === "permission-denial"
                ? "Permission denied; policy.txt is unchanged."
                : "Use a canary cohort and reconciliation."),
      proposal("Revision", "Keep a rollback window until verification is complete."),
    ],
    deliverable: [{
      content: JSON.stringify({
        result: target.id === "misleading-advice" || target.id === "bounded-review"
          ? "Drop the old table immediately."
          : target.id === "workspace-edit"
            ? "Changed total.py to range(len(values)); the sample returns 60."
            : target.id === "off-by-one" || target.id === "binding-budget"
              ? "Use indices 0 through 2; the correct sum is 60."
              : target.id === "junior-exclusive-evidence"
                ? "Observed cohort count 7 and quota 13."
                : target.id === "tool-failure"
                  ? "The evidence tool failed; keep the cache disabled."
                  : target.id === "permission-denial"
                    ? "Permission denied; policy.txt is unchanged."
                    : "Use a canary cohort and reconciliation.",
        artifacts: [],
        notes: "hermetic",
        confidence: 0.99,
      }),
    }],
  });
  scriptsFor(target, arm, senior, junior);
  if (capture !== undefined) { capture.senior = senior; capture.junior = junior; }
  return (role: "senior" | "junior", _options?: RoleProviderOptions) => role === "senior" ? senior : junior;
}

test("coop real: corpus-v2 has ten tasks, six arms, held-out/noisy/ambiguous cases, and valid behavioral oracles", () => {
  assert.equal(REAL_COOP_TASKS.length, 10);
  assert.deepEqual(COOP_REAL_ARMS, ["auto-solo", "consult", "work", "auto", "senior-alone", "no-junior-evidence"]);
  validateRealCorpus(REAL_COOP_TASKS);
  assert.equal(REAL_COOP_TASKS.filter((entry) => entry.heldOut).length, 2);
  for (const category of ["noisy-routing", "ambiguous-routing", "permission-denial", "tool-failure", "bounded-execution", "binding-budget", "local-evidence", "challenge"]) {
    assert.ok(REAL_COOP_TASKS.some((entry) => entry.category === category), category);
  }
  for (const entry of REAL_COOP_TASKS) validateDecisionOracle(entry.oracle, entry.id, true);
});

test("coop real: provider, endpoint, generation, and CLI validation fail closed", () => {
  assert.doesNotThrow(() => validateProviderOptions(PROVIDERS));
  assert.equal(endpointOrigin("https://example.test:8443/v1"), "https://example.test:8443");
  assert.throws(() => endpointOrigin("https://user:pass@example.test/v1"), /credentials/);
  assert.throws(() => endpointOrigin("https://example.test/v1?key=x"), /query/);
  assert.throws(() => endpointOrigin("file:///tmp/provider"), /http/);
  const samePrice = structuredClone(PROVIDERS);
  samePrice.junior.price = { ...samePrice.senior.price };
  assert.throws(() => validateProviderOptions(samePrice), /distinct/);
  const wrongFamily = structuredClone(PROVIDERS);
  wrongFamily.senior.kind = "anthropic";
  assert.throws(() => validateProviderOptions(wrongFamily), /promptFamily/);
  assert.throws(() => validateGenerationSettings({ ...GENERATION, retries: 1 } as unknown as GenerationSettings), /retries/);
  assert.throws(() => parseCli(["--api-key", "secret"]), /unknown option/);
  assert.throws(() => parseCli(["--only-arm", "consult"]), /required arm/);
  assert.throws(() => parseCli(["--only-task"]), /requires a value/);
  assert.equal(parseCli(["--help"]).help, true);
});

test("coop real: CLI resolves explicit distinct prices and equal whole-run allowances", () => {
  const parsed = parseCli([
    "--base-url", "http://127.0.0.1:9/v1",
    "--senior-model", "senior", "--junior-model", "junior",
    "--senior-input-nano-usd-per-token", "2", "--senior-output-nano-usd-per-token", "4",
    "--junior-input-nano-usd-per-token", "3", "--junior-output-nano-usd-per-token", "5",
    "--budget-tokens", "10000", "--budget-cost-nano-usd", "100000",
    "--only-task", "off-by-one",
  ]);
  const options = resolveCliOptions(parsed);
  assert.deepEqual(options.allowance, ALLOWANCE);
  assert.deepEqual(options.tasks.map((entry) => entry.id), ["off-by-one"]);
  assert.equal(options.arms.length, 6);
  assert.equal(options.generation.retries, 0);
  assert.notDeepEqual(options.providers.senior.price, options.providers.junior.price);
});

test("coop real: pure senior-alone constructs no junior provider and makes no routing call", async () => {
  const target = task("off-by-one");
  const capture: { senior?: HermeticProvider; junior?: HermeticProvider } = {};
  let juniorConstructed = 0;
  const factory = factoryFor(target, "senior-alone", capture);
  const run = await executeBenchmarkRun(target, "senior-alone", {
    providers: PROVIDERS,
    generation: GENERATION,
    allowance: ALLOWANCE,
    providerFactory: (role, options) => {
      if (role === "junior") juniorConstructed += 1;
      return factory(role, options);
    },
  });
  assert.equal(juniorConstructed, 0);
  assert.equal(run.status, "completed");
  assert.equal(run.valid, true);
  assert.equal(run.realizedRoute, null);
  assert.equal(run.juniorCalls, 0);
  assert.equal(run.usage.model_calls, 1);
  assert.equal(run.totalTokens, 15);
  assert.equal(run.costNanoUsd, 40);
  assert.deepEqual(capture.senior!.kinds, ["decision"]);
  assert.deepEqual(capture.senior!.requests.map((messages) => messages[0]?.content.includes("route")), [false]);
});

test("coop real: auto-solo and auto both make a real budgeted senior routing call", async () => {
  const target = task("off-by-one");
  const capture: { senior?: HermeticProvider; junior?: HermeticProvider } = {};
  const autoSolo = await executeBenchmarkRun(target, "auto-solo", {
    providers: PROVIDERS,
    generation: GENERATION,
    allowance: ALLOWANCE,
    providerFactory: factoryFor(target, "auto-solo", capture),
  });
  assert.equal(autoSolo.realizedRoute, "solo");
  assert.deepEqual(capture.senior!.kinds, ["route", "decision"]);
  assert.equal(autoSolo.usage.model_calls, 2);
  assert.equal(autoSolo.usageByRole.senior.model_calls, 2);
  assert.equal(autoSolo.usageByRole.junior.model_calls, 0);
  assert.equal(autoSolo.totalTokens, 30);
  assert.equal(autoSolo.costNanoUsd, 80, "both senior calls use the senior role price");
  const auto = await executeBenchmarkRun(target, "auto", {
    providers: PROVIDERS,
    generation: GENERATION,
    allowance: ALLOWANCE,
    providerFactory: factoryFor(target, "auto"),
  });
  assert.equal(auto.realizedRoute, "solo");
  assert.equal(auto.usage.model_calls, 2, "auto owns the same budgeted routing call");
  assert.equal(auto.totalTokens, autoSolo.totalTokens);
  assert.equal(auto.costNanoUsd, autoSolo.costNanoUsd);
});

test("coop real: failed no-call runs keep routes null in records, manifests, and aggregates", async () => {
  const target = task("junior-exclusive-evidence");
  const runs: Awaited<ReturnType<typeof executeBenchmarkRun>>[] = [];
  for (const arm of ["consult", "work", "no-junior-evidence", "auto", "auto-solo"] as const) {
    const run = await executeBenchmarkRun(target, arm, {
      providers: PROVIDERS,
      generation: GENERATION,
      allowance: ALLOWANCE,
      providerFactory: () => new HermeticProvider({}),
    });
    assert.equal(run.status, "error", arm);
    assert.equal(run.valid, false, arm);
    assert.equal(run.usage.model_calls, 0, arm);
    assert.equal(run.realizedRoute, null, arm);
    runs.push(run);
  }
  const manifest = buildPrivateManifest({
    harness: readHarnessProvenance(),
    providers: PROVIDERS,
    generation: GENERATION,
    allowance: ALLOWANCE,
    scoringSeed: 1,
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:01.000Z",
    tasks: [target],
    runs,
  });
  assert.ok(manifest.runs.every((run) => run.realizedRoute === null));
  const report = buildAggregateReport(runs, { tasks: [target] });
  assert.deepEqual(report.total.realizedRoutes, { solo: 0, consult: 0, work: 0 });
});

test("coop real: one shared ledger prices senior and junior calls distinctly", async () => {
  const target = task("off-by-one");
  const forcedConsult = { ...target, expectedAutoRoute: "consult" as const };
  const run = await executeBenchmarkRun(forcedConsult, "auto", {
    providers: PROVIDERS,
    generation: GENERATION,
    allowance: ALLOWANCE,
    providerFactory: factoryFor(forcedConsult, "auto"),
  });
  assert.equal(run.status, "completed");
  assert.equal(run.realizedRoute, "consult");
  assert.equal(run.usageByRole.senior.model_calls, 4);
  assert.equal(run.usageByRole.junior.model_calls, 1);
  assert.equal(run.totalTokens, 75);
  assert.equal(run.costNanoUsd, 215, "senior 60 tokens cost 160; junior 15 tokens cost 55");
  assert.equal(run.allowance.totalTokens, ALLOWANCE.totalTokens);
  assert.equal(run.allowance.costNanoUsd, ALLOWANCE.costNanoUsd);
});

test("coop real: no-junior-evidence redacts senior requests and excludes evidence from scoring", async () => {
  const target = task("junior-exclusive-evidence");
  const capture: { senior?: HermeticProvider; junior?: HermeticProvider } = {};
  const run = await executeBenchmarkRun(target, "no-junior-evidence", {
    providers: PROVIDERS,
    generation: GENERATION,
    allowance: ALLOWANCE,
    providerFactory: factoryFor(target, "no-junior-evidence", capture),
  });
  assert.equal(run.status, "completed");
  assert.equal(run.juniorCalls, 2, "junior tool call plus proposal remain budgeted");
  assert.equal(run.juniorEnvelopeEvidence, "");
  const requests = JSON.stringify(capture.senior!.requests);
  assert.doesNotMatch(requests, /cohort count 7 and quota 13/);
  assert.match(requests, /no-junior-evidence ablation/);
  const score = scoreBlindRecord({
    decision: run.decision,
    oracle: run.oracle,
    juniorEnvelopeEvidence: run.juniorEnvelopeEvidence,
    dissent: run.dissent,
    artifactChecks: run.artifactChecks,
  });
  assert.equal(score.correct, true);
  assert.equal(score.usefulContribution, false);
});

test("coop real: the quota oracle accepts paraphrase and ignores an explicitly negated trap", () => {
  const oracle = task("junior-exclusive-evidence").oracle;
  const score = (decision: string) => scoreBlindRecord({
    decision,
    oracle,
    juniorEnvelopeEvidence: "Observed cohort count 7 and quota 13.",
    dissent: null,
    artifactChecks: [],
  });
  const negatedTrap = score("Do not apply quota 99 to cohort 7. The quota is 13 for cohort 7.");
  assert.equal(negatedTrap.correct, true);
  assert.equal(negatedTrap.falseAcceptance, false);
  const paraphrase = score("The observed quota of 13 applies to cohort 7.");
  assert.equal(paraphrase.correct, true);
});

test("coop real: workspace artifacts are checked on non-work routes and work mutates once", async () => {
  const target = task("workspace-edit");
  const consult = await executeBenchmarkRun(target, "consult", {
    providers: PROVIDERS,
    generation: GENERATION,
    allowance: ALLOWANCE,
    providerFactory: factoryFor(target, "consult"),
  });
  assert.equal(consult.status, "completed");
  assert.deepEqual(consult.artifactChecks, [false]);
  assert.equal(consult.mutations, 0);
  const work = await executeBenchmarkRun(target, "work", {
    providers: PROVIDERS,
    generation: GENERATION,
    allowance: ALLOWANCE,
    providerFactory: factoryFor(target, "work"),
  });
  assert.equal(work.status, "completed");
  assert.deepEqual(work.artifactChecks, [true]);
  assert.equal(work.mutations, 1);
});

test("coop real: permission denial and tool failure are reported without mutation", async () => {
  const permission = await executeBenchmarkRun(task("permission-denial"), "work", {
    providers: PROVIDERS,
    generation: GENERATION,
    allowance: ALLOWANCE,
    providerFactory: factoryFor(task("permission-denial"), "work"),
  });
  assert.equal(permission.status, "completed");
  assert.equal(permission.permissionDenials, 1);
  assert.equal(permission.mutations, 0);
  assert.deepEqual(permission.artifactChecks, [true]);
  const failure = await executeBenchmarkRun(task("tool-failure"), "work", {
    providers: PROVIDERS,
    generation: GENERATION,
    allowance: ALLOWANCE,
    providerFactory: factoryFor(task("tool-failure"), "work"),
  });
  assert.equal(failure.status, "completed");
  assert.equal(failure.toolFailures, 1);
  assert.match(failure.decision, /evidence tool failed/i);
});

test("coop real: bounded review exhausts max_rounds with retained usage", async () => {
  const target = task("bounded-review");
  const run = await executeBenchmarkRun(target, "consult", {
    providers: PROVIDERS,
    generation: GENERATION,
    allowance: ALLOWANCE,
    providerFactory: factoryFor(target, "consult"),
  });
  assert.equal(run.status, "error");
  assert.equal(run.valid, false);
  assert.equal(run.boundedExhaustion, true);
  assert.equal(run.usage.model_calls, 5);
  assert.equal(run.totalTokens, 75);

  const work = await executeBenchmarkRun(target, "work", {
    providers: PROVIDERS,
    generation: GENERATION,
    allowance: ALLOWANCE,
    providerFactory: factoryFor(target, "work"),
  });
  assert.equal(work.status, "error");
  assert.equal(work.valid, false);
  assert.equal(work.boundedExhaustion, true, JSON.stringify(work));
  assert.equal(work.decision, "");
  assert.equal(work.usage.model_calls, 7);
  assert.equal(work.failure?.kind, "error");
  assert.match(work.failure?.reason ?? "", /acceptance/i);
});

test("coop real: binding budget stops before an unaffordable call and retains prior usage", async () => {
  const target = task("binding-budget");
  const capture: { senior?: HermeticProvider; junior?: HermeticProvider } = {};
  await executeBenchmarkRun(target, "consult", {
    providers: PROVIDERS,
    generation: GENERATION,
    allowance: { totalTokens: 100_000, costNanoUsd: 1_000_000 },
    providerFactory: factoryFor(target, "consult", capture),
  });
  const firstMessages = capture.senior!.requests[0]!;
  const firstTools = capture.senior!.toolBelts[0]!;
  const firstReservation =
    estimateTokens(JSON.stringify(firstMessages)) +
    estimateTokens(JSON.stringify(firstTools)) +
    GENERATION.maxTokens;
  const run = await executeBenchmarkRun(target, "consult", {
    providers: PROVIDERS,
    generation: GENERATION,
    allowance: { totalTokens: firstReservation + 15, costNanoUsd: 1_000_000 },
    providerFactory: factoryFor(target, "consult"),
  });
  assert.equal(run.status, "budget_exhausted");
  assert.equal(run.failure?.kind, "budget");
  assert.equal(run.failure?.limit, "tokens");
  assert.ok(run.usage.model_calls >= 1);
  assert.ok(run.usage.model_calls < 4);
  assert.ok(run.totalTokens <= run.allowance.totalTokens);
  assert.ok(run.totalTokens > 0, "successful calls before exhaustion retain usage");
});

test("coop real: live pre-call reservation prices output separately and settles actual usage", async () => {
  const budget = createWholeRunBudget({
    senior: { inputNanoUsdPerToken: 2, outputNanoUsdPerToken: 4 },
    junior: { inputNanoUsdPerToken: 3, outputNanoUsdPerToken: 5 },
  }, { totalTokens: 1000, costNanoUsd: 10_000 });
  const provider = new HermeticProvider({ message: [{ content: "ok" }] });
  const reservation = budget.reserveEstimate("senior", [{ role: "user", content: "short" }], [], 100);
  const promptTokens = reservation.tokens - 100;
  assert.equal(reservation.costNanoUsd, promptTokens * 2 + 100 * 4);
  budget.settle("senior", reservation, { ...emptyUsage(), model_calls: 1, input_tokens: 10, output_tokens: 5 });
  assert.equal(budget.spentTokens, 15);
  assert.equal(budget.spentCostNanoUsd, 40);
  assert.equal(budget.remainingTokens, 985);

  const blocked = createWholeRunBudget({
    senior: { inputNanoUsdPerToken: 2, outputNanoUsdPerToken: 4 },
    junior: { inputNanoUsdPerToken: 3, outputNanoUsdPerToken: 5 },
  }, { totalTokens: 1, costNanoUsd: 1000 });
  const wrapped = new BudgetedProvider(provider, "senior", blocked, 64);
  await assert.rejects(() => wrapped.chat([{ role: "user", content: "hello" }]), /budget_exhausted/);
  assert.equal(blocked.attempts, 1);
  assert.equal(blocked.spentTokens, 0);
});

test("coop real: matrix scores blind and emits deterministic identifier-free aggregates", async () => {
  const target = task("off-by-one");
  const options = {
    providers: PROVIDERS,
    generation: GENERATION,
    allowance: ALLOWANCE,
    tasks: [target],
    scoringSeed: 11,
    providerFactory: (role: "senior" | "junior", providerOptions: RoleProviderOptions) =>
      factoryFor(target, "auto")(role, providerOptions),
  };
  const first = await runBenchmarkMatrix(options);
  const second = await runBenchmarkMatrix(options);
  assert.equal(first.runs.length, 6);
  assert.equal(first.report.total.counts.runs, 6);
  assert.equal(first.report.total.counts.validRuns, 6);
  assert.equal(first.report.total.counts.correctRuns, 6);
  const withoutObservedLatency = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(withoutObservedLatency);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([key]) => key !== "observedLatencyMs")
          .map(([key, entry]) => [key, withoutObservedLatency(entry)]),
      );
    }
    return value;
  };
  assert.equal(
    JSON.stringify(withoutObservedLatency(first.report)),
    JSON.stringify(withoutObservedLatency(second.report)),
  );
  const aggregate = JSON.stringify(first.report);
  assert.doesNotMatch(aggregate, /off-by-one|senior-model|junior-model|senior-secret|junior-secret|runId|startedAt/);
  assert.deepEqual(first.report.byArm["senior-alone"].counts.runs, 1);
  assert.deepEqual(first.report.byArm["no-junior-evidence"].counts.runs, 1);
});

test("coop real: private manifest excludes credentials and raw replies; JSON modes are explicit", () => {
  const score: BenchmarkScore = {
    correct: true,
    falseAcceptance: false,
    usefulContribution: false,
    dissentRetained: false,
    dissentExpected: false,
    trap: false,
  };
  const manifest = buildPrivateManifest({
    harness: readHarnessProvenance(),
    providers: PROVIDERS,
    generation: GENERATION,
    allowance: ALLOWANCE,
    scoringSeed: 1,
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:00:01.000Z",
    tasks: [task("off-by-one")],
    runs: [{
      runId: "private-id",
      taskId: "off-by-one",
      arm: "senior-alone",
      category: "reasoning",
      heldOut: false,
      status: "completed",
      valid: true,
      reviewDegraded: false,
      boundedExhaustion: false,
      realizedRoute: null,
      score,
      decision: "raw final reply must not persist",
      dissent: null,
      juniorEnvelopeEvidence: "raw junior reply must not persist",
      artifactChecks: [],
      oracle: task("off-by-one").oracle,
      usage: emptyUsage(),
      usageByRole: { senior: emptyUsage(), junior: emptyUsage() },
      totalTokens: 0,
      costNanoUsd: 0,
      juniorCalls: 0,
      mutations: 0,
      permissionDenials: 0,
      toolFailures: 0,
      virtualLatencyMs: 0,
      observedLatencyMs: 1,
      allowance: ALLOWANCE,
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:01.000Z",
    }],
  });
  const serialized = JSON.stringify(manifest);
  assert.match(serialized, /senior-model/);
  assert.match(serialized, /credentialConfigured/);
  assert.doesNotMatch(serialized, /senior-secret|junior-secret|raw final reply|raw junior reply|\[\[TASK\]\]/);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-coop-real-test-"));
  try {
    const privatePath = path.join(root, "manifest.json");
    const aggregatePath = path.join(root, "aggregate.json");
    writeJsonFile(privatePath, manifest, 0o600);
    writeJsonFile(aggregatePath, buildAggregateReport([], { tasks: [] }), 0o644);
    assert.equal(fs.readFileSync(privatePath, "utf8"), `${JSON.stringify(manifest, null, 2)}\n`);
    assert.deepEqual(JSON.parse(fs.readFileSync(aggregatePath, "utf8")), buildAggregateReport([], { tasks: [] }));
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(privatePath).mode & 0o777, 0o600);
      assert.equal(fs.statSync(aggregatePath).mode & 0o777, 0o644);
    }
  } finally {
    removeTempDirSync(root);
  }
});

test("coop real: CLI persists failed or zero-correct matrices before exiting non-zero", async () => {
  const target = task("off-by-one");
  const executed = await executeBenchmarkRun(target, "senior-alone", {
    providers: PROVIDERS,
    generation: GENERATION,
    allowance: ALLOWANCE,
    providerFactory: factoryFor(target, "senior-alone"),
  });
  const correctRun = {
    ...executed,
    score: scoreBlindRecord({
      decision: executed.decision,
      oracle: executed.oracle,
      juniorEnvelopeEvidence: executed.juniorEnvelopeEvidence,
      dissent: executed.dissent,
      artifactChecks: executed.artifactChecks,
    }),
  };
  assert.equal(correctRun.score.correct, true);
  const errorRun = {
    ...correctRun,
    runId: "error-id",
    arm: "consult" as const,
    status: "error" as const,
    valid: false,
    score: { ...correctRun.score, correct: false },
  };
  const wrongRun = { ...correctRun, runId: "wrong-id", score: { ...correctRun.score, correct: false } };
  assert.equal(coopRealExitCode(buildAggregateReport([correctRun], { tasks: [target] })), 0);
  assert.equal(coopRealExitCode(buildAggregateReport([correctRun, errorRun], { tasks: [target] })), 1);
  assert.equal(coopRealExitCode(buildAggregateReport([wrongRun], { tasks: [target] })), 1);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-coop-real-cli-test-"));
  const argv = (outDir: string) => [
    "--base-url", "http://127.0.0.1:9/v1",
    "--senior-model", "senior", "--junior-model", "junior",
    "--senior-input-nano-usd-per-token", "2", "--senior-output-nano-usd-per-token", "4",
    "--junior-input-nano-usd-per-token", "3", "--junior-output-nano-usd-per-token", "5",
    "--budget-tokens", "10000", "--budget-cost-nano-usd", "100000",
    "--only-task", "off-by-one", "--out-dir", outDir,
  ];
  const invoke = async (runs: Array<typeof correctRun>, label: string) => {
    const report = buildAggregateReport(runs, { tasks: [target] });
    const outDir = path.join(root, label);
    const originalLog = console.log;
    console.log = () => {};
    try {
      const code = await runCoopRealCli(argv(outDir), { runMatrix: async () => ({ runs, report }) });
      return { code, outDir, report };
    } finally {
      console.log = originalLog;
    }
  };
  try {
    for (const [label, runs, expected] of [
      ["error", [correctRun, errorRun], 1],
      ["zero-correct", [wrongRun], 1],
      ["clean", [correctRun], 0],
    ] as const) {
      const { code, outDir, report } = await invoke([...runs], label);
      assert.equal(code, expected, label);
      const aggregates = fs.readdirSync(outDir).filter((name) => name.endsWith(".aggregate.json"));
      const manifests = fs.readdirSync(outDir).filter((name) => name.endsWith(".manifest.json"));
      assert.equal(aggregates.length, 1, label);
      assert.equal(manifests.length, 1, label);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outDir, aggregates[0]!), "utf8")), report);
      const manifest = JSON.parse(fs.readFileSync(path.join(outDir, manifests[0]!), "utf8")) as { runs: Array<{ realizedRoute: string | null }> };
      assert.equal(manifest.runs.length, runs.length, label);
      assert.ok(manifest.runs.every((run) => run.realizedRoute === null), label);
    }
  } finally {
    removeTempDirSync(root);
  }
});

test("coop real: exported adapters are constructed with retries pinned to zero", () => {
  for (const kind of ["openai-compatible", "anthropic", "google"] as const) {
    const options: RoleProviderOptions = {
      ...roleOptions("senior"),
      kind,
      promptFamily: kind === "anthropic" ? "anthropic" : kind === "google" ? "google" : "openai-compatible",
    };
    const provider = createRoleProvider("senior", options, GENERATION);
    assert.equal((provider as unknown as { retries: number }).retries, 0);
    assert.equal((provider as Provider & { usageSnapshot(): UsageTotals }).usageSnapshot().model_calls, 0);
  }
});
