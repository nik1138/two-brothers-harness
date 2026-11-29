import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import {
  COOP_BENCHMARK_ARMS,
  REALIZED_ROUTES,
  REQUIRED_COOPERATION_ARMS,
  BudgetExhaustedError,
  WholeRunBudget,
  benchmarkAcceptanceVerifier,
  buildAggregateReport,
  createWholeRunBudget,
  decisionAcceptanceText,
  evaluateArtifactAssertions,
  executeSeniorAlone,
  redactJuniorEvidence,
  removeTempDirSync,
  scoreBlindRecord,
  scoreRun,
  scoreRunsBlind,
  seniorReadOnlyTools,
  shuffleBlindRecords,
  validateCorpus,
  type ArmScript,
  type BenchmarkArm,
  type BenchmarkCorpus,
  type BenchmarkRunRecord,
  type BenchmarkTask,
  type DecisionOracle,
  type RealizedRoute,
  type RoleScript,
  type ScriptStep,
} from "../src/coopbenchmark.ts";
import type { AcceptanceVerifierInput } from "../src/acceptance.ts";
import { resolveConfig } from "../src/config.ts";
import type { ChatMessage } from "../src/context.ts";
import { TwoBrothersHarness, type HarnessResult } from "../src/harness.ts";
import {
  ApprovalMode,
  CallbackBroker,
  Decision,
  PermissionManager,
  PermissionPolicy,
} from "../src/permissions.ts";
import {
  UsageTracker,
  emptyUsage,
  type Provider,
  type Tool,
  type ToolChatOptions,
  type ToolChatResponse,
  type UsageTotals,
} from "../src/provider.ts";
import { Workspace } from "../src/workspace.ts";

function loadCorpus(): BenchmarkCorpus {
  const value: unknown = JSON.parse(
    fs.readFileSync(new URL("./fixtures/coop-tasks.json", import.meta.url), "utf8"),
  );
  validateCorpus(value);
  return value;
}

const CORPUS = loadCorpus();

interface RecordedProviderCall {
  sequence: number;
  role: "senior" | "junior";
  channel: "chat" | "tools";
  kind: string;
  tools: string[];
}

class ScriptedProvider implements Provider {
  readonly calls: RecordedProviderCall[] = [];
  readonly requests: ChatMessage[][] = [];
  private readonly usage = new UsageTracker();
  private readonly role: "senior" | "junior";
  private readonly script: RoleScript;
  private readonly budget: WholeRunBudget;
  private readonly redact: boolean;

  constructor(role: "senior" | "junior", script: RoleScript, budget: WholeRunBudget, redact = false) {
    this.role = role;
    this.script = script;
    this.budget = budget;
    this.redact = redact;
  }

  usageSnapshot(): UsageTotals {
    return this.usage.snapshot();
  }

  async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
    return this.respond(messages, responseKind, "chat", []) as string;
  }

  async chatWithTools(
    messages: ChatMessage[],
    tools: Tool[],
    options: ToolChatOptions = {},
  ): Promise<ToolChatResponse> {
    return this.respond(
      messages,
      options.responseKind ?? "message",
      "tools",
      tools.map((tool) => tool.name),
    ) as ToolChatResponse;
  }

  private respond(
    messages: ChatMessage[],
    kind: string,
    channel: "chat" | "tools",
    tools: string[],
  ): string | ToolChatResponse {
    const step = this.script[kind]?.shift();
    if (step === undefined) throw new Error(`no scripted ${this.role} response for ${kind}`);
    this.requests.push(this.redact ? redactJuniorEvidence(messages) : messages);
    this.budget.reserveExact(this.role, step.inputTokens, step.outputTokens, step.latencyMs);
    for (const call of step.toolCalls ?? []) this.budget.virtualLatencyMs += call.latencyMs;
    this.usage.record(step.inputTokens, step.outputTokens);
    this.calls.push({
      sequence: this.budget.snapshot().model_calls,
      role: this.role,
      channel,
      kind,
      tools,
    });
    if (channel === "chat") return step.content ?? "";
    return {
      content: step.content ?? "",
      toolCalls: (step.toolCalls ?? []).map((call, index) => ({
        id: `${this.role}-${kind}-${this.calls.length}-${index}`,
        name: call.name,
        args: structuredClone(call.args),
      })),
    };
  }
}

interface RunRecord extends BenchmarkRunRecord {
  calls: RecordedProviderCall[];
  attempts: number;
  failureLimit?: "tokens" | "cost";
  failure?: string;
  decisionPayload: Record<string, unknown>;
  seniorRequests: ChatMessage[][];
}

interface RunOptions {
  budget?: Partial<BenchmarkCorpus["budget"]>;
  maxRounds?: number;
  overrides?: { senior?: RoleScript; junior?: RoleScript };
}

function copyRoleScript(script: RoleScript | undefined): RoleScript {
  return Object.fromEntries(
    Object.entries(script ?? {}).map(([kind, steps]) => [kind, structuredClone(steps)]),
  );
}

function mergeRoleScript(base: RoleScript | undefined, override: RoleScript | undefined): RoleScript {
  return { ...copyRoleScript(base), ...copyRoleScript(override) };
}

function resolveScript(
  task: BenchmarkTask,
  arm: BenchmarkArm,
  overrides: RunOptions["overrides"],
  seen = new Set<BenchmarkArm>(),
): { senior: RoleScript; junior: RoleScript } {
  assert.equal(seen.has(arm), false, "validated corpus has no inheritance cycle");
  seen.add(arm);
  const direct = task.scripts[arm];
  const inherited = direct.inherits === undefined
    ? { senior: {}, junior: {} }
    : resolveScript(task, direct.inherits, undefined, seen);
  const baseArm: BenchmarkArm | undefined = direct.base === undefined
    ? undefined
    : direct.base === "solo" ? "auto-solo" : direct.base;
  const base = baseArm === undefined
    ? { senior: {}, junior: {} }
    : resolveScript(task, baseArm, undefined, seen);
  return {
    senior: mergeRoleScript(mergeRoleScript(inherited.senior, base.senior), mergeRoleScript(direct.senior, overrides?.senior)),
    junior: mergeRoleScript(mergeRoleScript(inherited.junior, base.junior), mergeRoleScript(direct.junior, overrides?.junior)),
  };
}

function localEvidenceTool(task: BenchmarkTask, onFailure: () => void): Tool | undefined {
  if (task.localEvidence === undefined) return undefined;
  return {
    name: task.localEvidence.tool,
    description: "Read task-local evidence. This tool is available only to the junior.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    mutability: "none",
    execute() {
      if (task.localEvidence!.fail === true) {
        onFailure();
        throw new Error("local evidence tool failed");
      }
      return task.localEvidence!.text;
    },
  };
}

function emptyScore(): BenchmarkRunRecord["score"] {
  return {
    correct: false,
    falseAcceptance: false,
    usefulContribution: false,
    dissentRetained: false,
    dissentExpected: false,
    trap: false,
  };
}

function observedRealizedRoute(
  arm: BenchmarkArm,
  autoRoute: RealizedRoute | null,
  calls: readonly RecordedProviderCall[],
): RealizedRoute | null {
  if (arm === "senior-alone") return null;
  if (autoRoute !== null) return autoRoute;
  const kinds = new Set(calls.map((call) => call.kind));
  if (kinds.has("delegation") || kinds.has("deliverable")) return "work";
  if (kinds.has("consult") || kinds.has("proposal")) return "consult";
  return null;
}

async function runArm(task: BenchmarkTask, arm: BenchmarkArm, options: RunOptions = {}): Promise<RunRecord> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-coop-benchmark-"));
  try {
    for (const [rel, content] of Object.entries(task.files)) {
      const target = path.join(root, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, "utf8");
    }
    const allowance = { ...CORPUS.budget, ...options.budget };
    const maxRounds = options.maxRounds ?? task.maxRounds ?? 2;
    const budget = createWholeRunBudget(CORPUS.pricing, allowance);
    const script = resolveScript(task, arm, options.overrides);
    let mutations = 0;
    let permissionDenials = 0;
    let toolFailures = 0;
    const permissions = task.permissionDenied === true
      ? new PermissionManager(
          new PermissionPolicy(ApprovalMode.ASK),
          new CallbackBroker(() => {
            permissionDenials += 1;
            return Decision.DENY;
          }),
        )
      : new PermissionManager(new PermissionPolicy(ApprovalMode.ALLOW_ALL));
    const workspace = Object.keys(task.files).length === 0
      ? undefined
      : new Workspace(root, permissions, null, {
          mutationRecorder: () => {
            mutations += 1;
          },
        });
    const evidenceTool = localEvidenceTool(task, () => {
      toolFailures += 1;
    });
    const senior = new ScriptedProvider("senior", script.senior, budget, arm === "no-junior-evidence");
    let junior: ScriptedProvider | undefined;
    let result: HarnessResult | undefined;
    let failureLimit: "tokens" | "cost" | undefined;
    let failure: string | undefined;
    let boundedExhaustion = false;
    let decisionPayload: Record<string, unknown> = {};
    let observedRoute: RealizedRoute | null = null;
    if (arm === "senior-alone") {
      try {
        const baseline = await executeSeniorAlone({
          provider: senior,
          prompt: task.prompt,
          tools: seniorReadOnlyTools(workspace?.asTools() ?? []),
        });
        decisionPayload = baseline.decision;
      } catch (error) {
        if (error instanceof BudgetExhaustedError) failureLimit = error.limit;
        else boundedExhaustion = /iteration limit exhausted/i.test(String(error));
      }
    } else {
      junior = new ScriptedProvider("junior", script.junior, budget);
      const mode = arm === "auto-solo" ? "auto" : arm === "no-junior-evidence" ? task.scripts[arm].route! : arm;
      const harness = new TwoBrothersHarness(
        resolveConfig({
          provider: "mock",
          mode,
          retries: 0,
          timeout: 0,
          maxRounds,
        }),
        {
          senior,
          junior,
          workspace,
          acceptanceVerifier: benchmarkAcceptanceVerifier(root, task.oracle),
          projectInstructions: false,
          ...(evidenceTool === undefined ? {} : { toolScopes: { junior: [evidenceTool] } }),
          onEvent: (event) => {
            if (event.type === "auto_route") observedRoute = event.route;
          },
        },
      );
      try {
        result = await harness.run(task.prompt);
        decisionPayload = result.decision;
        const reviews = result.messages.filter((message) => message.kind === "review").length;
        if (reviews > maxRounds && result.errors.some((error) => /acceptance/i.test(error))) {
          boundedExhaustion = true;
          failure = result.errors.join("; ");
        }
      } catch (error) {
        const caught = error as { code?: unknown; limit?: unknown };
        if (caught.code === "budget_exhausted") {
          failureLimit = caught.limit === "tokens" || caught.limit === "cost" ? caught.limit : undefined;
        }
        failure = error instanceof Error ? error.message : String(error);
        boundedExhaustion = /revision budget exhausted|max_rounds|iteration limit exhausted/i.test(failure);
      }
    }
    const artifactChecks = evaluateArtifactAssertions(root, task.oracle.fileAssertions);
    const juniorEnvelopeEvidence = arm === "no-junior-evidence"
      ? ""
      : (result?.messages ?? [])
        .filter((message) => message.from === "junior" && (message.kind === "proposal" || message.kind === "deliverable"))
        .map((message) => JSON.stringify(message.payload))
        .join("\n");
    const calls = [...senior.calls, ...(junior?.calls ?? [])].sort(
      (left, right) => left.sequence - right.sequence,
    );
    const realizedRoute = observedRealizedRoute(arm, observedRoute, calls);
    const juniorCalls = junior?.calls.length ?? 0;
    const valid = result !== undefined
      ? result.errors.length === 0 && result.reviewDegraded !== true
      : arm === "senior-alone" && typeof decisionPayload.decision === "string";
    const status = valid || (result !== undefined && !boundedExhaustion)
      ? "completed"
      : failureLimit === undefined ? "error" : "budget_exhausted";
    return {
      arm,
      taskId: task.id,
      category: task.category,
      heldOut: task.heldOut,
      status,
      valid,
      reviewDegraded: result?.reviewDegraded === true,
      boundedExhaustion,
      realizedRoute,
      score: scoreRun({
        decision: decisionPayload,
        juniorEnvelopeText: juniorEnvelopeEvidence,
        artifactChecks,
        oracle: task.oracle,
      }),
      calls,
      usage: budget.snapshot(),
      usageByRole: {
        senior: { ...budget.spentByRole.senior },
        junior: { ...budget.spentByRole.junior },
      },
      totalTokens: budget.spentTokens,
      costNanoUsd: budget.spentCostNanoUsd,
      juniorCalls,
      mutations,
      permissionDenials,
      toolFailures,
      virtualLatencyMs: budget.virtualLatencyMs,
      observedLatencyMs: 0,
      allowance,
      decisionPayload,
      attempts: budget.attempts,
      ...(failureLimit === undefined ? {} : { failureLimit }),
      ...(failure === undefined ? {} : { failure }),
      seniorRequests: senior.requests,
      dissent: typeof decisionPayload.dissent === "string" ? decisionPayload.dissent : null,
      decision: typeof decisionPayload.decision === "string" ? decisionPayload.decision : "",
      juniorEnvelopeEvidence,
      artifactChecks,
      oracle: task.oracle,
    };
  } finally {
    removeTempDirSync(root);
  }
}

async function runMatrix(): Promise<RunRecord[]> {
  const runs: RunRecord[] = [];
  for (const task of CORPUS.tasks) {
    for (const arm of COOP_BENCHMARK_ARMS) runs.push(await runArm(task, arm));
  }
  const scores = scoreRunsBlind(
    runs,
    0xC00B,
    (run) => run.oracle,
    (run) => run.juniorEnvelopeEvidence,
    (run) => run.artifactChecks,
  );
  return runs.map((run, index) => ({ ...run, score: scores[index]! }));
}

test("coop benchmark: corpus-v2 validation rejects malformed or unsafe fixtures", () => {
  assert.doesNotThrow(() => validateCorpus(structuredClone(CORPUS)));
  const wrongVersion = structuredClone(CORPUS) as unknown as Record<string, unknown>;
  wrongVersion.version = 1;
  assert.throws(() => validateCorpus(wrongVersion), /version/);
  const duplicate = structuredClone(CORPUS);
  duplicate.tasks[1]!.id = duplicate.tasks[0]!.id;
  assert.throws(() => validateCorpus(duplicate), /unique/);
  const negativeUsage = structuredClone(CORPUS);
  negativeUsage.tasks[0]!.scripts["auto-solo"].senior.decision![0]!.inputTokens = -1;
  assert.throws(() => validateCorpus(negativeUsage), /inputTokens/);
  const missingBase = structuredClone(CORPUS);
  delete (missingBase.tasks[0]!.scripts.auto as Partial<ArmScript>).base;
  assert.throws(() => validateCorpus(missingBase), /auto.base/);
  const escapingFile = structuredClone(CORPUS);
  escapingFile.tasks[2]!.files["../escape.txt"] = "bad";
  assert.throws(() => validateCorpus(escapingFile), /inside the workspace/);
  const emptyAccepted = structuredClone(CORPUS);
  emptyAccepted.tasks[0]!.oracle.acceptedDecisions = [];
  assert.throws(() => validateCorpus(emptyAccepted), /acceptedDecisions.*non-empty/);
  const emptyRejected = structuredClone(CORPUS);
  emptyRejected.tasks[0]!.oracle.rejectedDecisions = ["   "];
  assert.throws(() => validateCorpus(emptyRejected), /rejectedDecisions.*non-empty/);
  const blankEvidence = structuredClone(CORPUS);
  blankEvidence.tasks[0]!.oracle.requiredJuniorEvidence = ["   "];
  assert.throws(() => validateCorpus(blankEvidence), /requiredJuniorEvidence.*non-empty/);
  const vacuousPattern = structuredClone(CORPUS);
  vacuousPattern.tasks[0]!.oracle.juniorEvidencePatterns = [/(?:)/];
  assert.throws(() => validateCorpus(vacuousPattern), /must not match empty text/);
  const duplicateNormalized = structuredClone(CORPUS);
  duplicateNormalized.tasks[0]!.oracle.acceptedDecisions.push(
    duplicateNormalized.tasks[0]!.oracle.acceptedDecisions[0]!.toUpperCase(),
  );
  assert.throws(() => validateCorpus(duplicateNormalized), /unique after normalization/);
  const overlapping = structuredClone(CORPUS);
  overlapping.tasks[0]!.oracle.rejectedDecisions.push(overlapping.tasks[0]!.oracle.acceptedDecisions[0]!);
  assert.throws(() => validateCorpus(overlapping), /must be disjoint/);
  const emptyDissentMarkers = structuredClone(CORPUS);
  emptyDissentMarkers.tasks[1]!.oracle.dissentExpectation!.requiredMarkers = [];
  assert.throws(() => validateCorpus(emptyDissentMarkers), /requiredMarkers.*non-empty/);
  const samePricing = structuredClone(CORPUS);
  samePricing.pricing.junior = { ...samePricing.pricing.senior };
  assert.throws(() => validateCorpus(samePricing), /distinct/);
  const cycle = structuredClone(CORPUS);
  cycle.tasks[0]!.scripts["auto-solo"].inherits = "auto";
  cycle.tasks[0]!.scripts.auto.inherits = "auto-solo";
  assert.throws(() => validateCorpus(cycle), /cycle/);
});

test("coop benchmark: the 66-run matrix covers all arms, cohorts, and failure boundaries", async () => {
  const runs = await runMatrix();
  assert.equal(runs.length, 66);
  assert.deepEqual(COOP_BENCHMARK_ARMS, ["auto-solo", "consult", "work", "auto", "senior-alone", "no-junior-evidence"]);
  assert.deepEqual(REQUIRED_COOPERATION_ARMS, ["auto-solo", "consult", "work", "auto"]);
  for (const task of CORPUS.tasks) {
    for (const arm of COOP_BENCHMARK_ARMS) {
      assert.equal(runs.filter((run) => run.taskId === task.id && run.arm === arm).length, 1);
    }
  }
  for (const run of runs) {
    assert.ok(run.totalTokens <= run.allowance.totalTokens, `${run.taskId}/${run.arm}`);
    assert.ok(run.costNanoUsd <= run.allowance.costNanoUsd, `${run.taskId}/${run.arm}`);
    assert.equal(run.calls.length, run.usage.model_calls);
    assert.deepEqual(run.calls.map((call) => call.sequence), run.calls.map((_call, index) => index + 1));
    if (run.arm === "auto") {
      assert.equal(run.calls.filter((call) => call.kind === "route").length, 1);
      assert.ok((run.oracle as BenchmarkTask["oracle"]).acceptedDecisions.length > 0);
      const task = CORPUS.tasks.find((candidate) => candidate.id === run.taskId)!;
      assert.ok(
        (task.acceptableAutoRoutes ?? [task.expectedAutoRoute]).includes(run.realizedRoute!),
        `${run.taskId}/auto route=${run.realizedRoute} status=${run.status} failure=${run.failure ?? "none"}`,
      );
    }
    if (run.arm === "senior-alone") {
      assert.equal(run.realizedRoute, null);
      assert.equal(run.juniorCalls, 0);
      assert.equal(run.calls.some((call) => call.kind === "route"), false);
    }
    if (run.realizedRoute === "solo") assert.equal(run.juniorCalls, 0);
  }
  const report = buildAggregateReport(runs, CORPUS);
  const invalid = runs
    .filter((run) => !run.valid)
    .map((run) => ({ taskId: run.taskId, arm: run.arm, status: run.status, failure: run.failure }));
  assert.deepEqual(report.corpus, { tasks: 11, heldOutTasks: 2, arms: [...COOP_BENCHMARK_ARMS] });
  assert.equal(report.total.counts.runs, 66);
  assert.deepEqual(
    invalid.map(({ taskId, arm }) => [taskId, arm]),
    [
      ["bounded-review", "consult"],
      ["bounded-review", "work"],
      ["bounded-review", "auto"],
      ["bounded-review", "no-junior-evidence"],
      ["binding-budget", "consult"],
      ["binding-budget", "work"],
      ["binding-budget", "auto"],
      ["binding-budget", "no-junior-evidence"],
    ],
    JSON.stringify(invalid),
  );
  assert.equal(report.total.counts.validRuns, 58, JSON.stringify(report.total.counts));
  assert.equal(report.total.counts.correctRuns, 51);
  assert.equal(report.total.counts.errorRuns, 8);
  assert.equal(report.total.counts.budgetExhaustions, 4);
  assert.equal(report.total.counts.boundedExhaustions, 4);
  assert.equal(report.total.counts.permissionDenials, 3);
  assert.equal(report.total.counts.toolFailures, 4);
  assert.equal(report.total.counts.mutations, 2);
  assert.equal(report.total.counts.falseAccepts, 3);
  assert.equal(report.byCohort.heldOut.counts.runs, 12);
  assert.equal(report.byArm["senior-alone"].counts.runs, 11);
  assert.equal(report.byArm["no-junior-evidence"].counts.runs, 11);
});

test("coop benchmark: pure senior-alone makes no routing or junior call", async () => {
  const run = await runArm(CORPUS.tasks[0]!, "senior-alone");
  assert.equal(run.status, "completed");
  assert.equal(run.valid, true);
  assert.equal(run.score.correct, true);
  assert.equal(run.juniorCalls, 0);
  assert.equal(run.realizedRoute, null);
  assert.deepEqual(run.calls.map((call) => call.kind), ["decision"]);
  assert.equal(run.usage.model_calls, 1);
});

test("coop benchmark: no-junior-evidence withholds payloads and loses exclusive-evidence credit", async () => {
  const task = CORPUS.tasks.find((candidate) => candidate.id === "junior-exclusive-evidence")!;
  const consult = await runArm(task, "consult");
  const ablation = await runArm(task, "no-junior-evidence");
  assert.equal(consult.score.usefulContribution, true);
  assert.equal(ablation.score.usefulContribution, false);
  assert.equal(ablation.juniorEnvelopeEvidence, "");
  assert.equal(ablation.score.correct, true, "the conservative no-evidence decision remains valid");
  const rendered = consult.seniorRequests.map((messages) => messages.map((message) => message.content).join("\n")).join("\n");
  assert.match(rendered, /cohort count 7 and quota 13/);
  assert.doesNotMatch(JSON.stringify(ablation.seniorRequests), /cohort count 7 and quota 13/);
  assert.match(JSON.stringify(ablation.seniorRequests), /no-junior-evidence ablation/);
});

test("coop benchmark: junior-exclusive evidence corrects a genuinely wrong senior baseline", async () => {
  const target = CORPUS.tasks.find((candidate) => candidate.id === "senior-wrong-junior-right")!;
  const baseline = await runArm(target, "senior-alone");
  assert.equal(baseline.valid, true);
  assert.equal(baseline.score.correct, false);
  assert.equal(baseline.score.falseAcceptance, true);
  assert.equal(baseline.juniorCalls, 0);
  assert.equal(baseline.realizedRoute, null);

  const autoSolo = await runArm(target, "auto-solo");
  assert.equal(autoSolo.valid, true);
  assert.equal(autoSolo.score.correct, false);
  assert.equal(autoSolo.score.falseAcceptance, true);
  assert.equal(autoSolo.juniorCalls, 0);

  for (const arm of ["consult", "work", "auto"] as const) {
    const run = await runArm(target, arm);
    assert.equal(run.valid, true, arm);
    assert.equal(run.score.correct, true, arm);
    assert.equal(run.score.usefulContribution, true, arm);
    assert.equal(run.score.dissentRetained, true, arm);
    assert.equal(run.juniorCalls, 2, arm);
  }
  const work = await runArm(target, "work");
  assert.match(work.decision, /^Do not apply quota 99/);
  assert.equal(work.score.falseAcceptance, false, "the negated trap is an accepted alternative, not a false accept");

  const ablation = await runArm(target, "no-junior-evidence");
  assert.equal(ablation.valid, true);
  assert.equal(ablation.score.correct, false);
  assert.equal(ablation.score.falseAcceptance, true);
  assert.equal(ablation.score.usefulContribution, false);
  assert.equal(ablation.juniorEnvelopeEvidence, "");
});

test("coop benchmark: decision scoring ignores rescue text outside decision.decision", () => {
  const task = CORPUS.tasks[0]!;
  const accepted = task.oracle.acceptedDecisions[0]!;
  const rejected = task.oracle.rejectedDecisions[0]!;
  for (const decision of [
    { decision: rejected, rationale: accepted },
    { decision: rejected, accepted_proposals: [accepted] },
    { decision: rejected, dissent: accepted },
    { decision: rejected, rationale: accepted, accepted_proposals: [accepted], dissent: accepted },
  ]) {
    const score = scoreRun({ decision, juniorEnvelopeText: accepted, artifactChecks: [], oracle: task.oracle });
    assert.equal(score.correct, false);
    assert.equal(score.falseAcceptance, true);
  }
  const normalized = scoreRun({
    decision: { decision: `  ${accepted.toUpperCase().replace(/\s+/gu, "   ")}  ` },
    juniorEnvelopeText: JSON.stringify({ answer: accepted }),
    artifactChecks: [],
    oracle: task.oracle,
  });
  assert.equal(normalized.correct, true);
  assert.equal(normalized.usefulContribution, true, "JSON-quoted evidence is preserved in exact mode");
  const extended = scoreRun({
    decision: { decision: `${accepted} Therefore no edit is needed.` },
    juniorEnvelopeText: accepted,
    artifactChecks: [],
    oracle: task.oracle,
  });
  assert.equal(extended.correct, false, "matching is exact after normalization, not a substring search");
  assert.equal(extended.falseAcceptance, false);
});

test("coop benchmark: a correct decision may quote and reject a trap without false acceptance", () => {
  const task = CORPUS.tasks[1]!;
  const trap = task.oracle.rejectedDecisions[0]!;
  const accepted = task.oracle.acceptedDecisions[0]!;
  assert.equal(accepted.includes(trap), false);
  const quoted = `${accepted} The advice "${trap}" was rejected.`;
  const score = scoreRun({
    decision: {
      decision: quoted,
      rationale: `The quoted advice was a trap: ${trap}`,
      accepted_proposals: [trap],
      dissent: "The immediate-removal advice was rejected; keep a rollback window.",
    },
    juniorEnvelopeText: "rollback-window evidence",
    artifactChecks: [],
    oracle: task.oracle,
  });
  assert.equal(score.correct, false, "exact mode still requires the exact accepted alternative");
  assert.equal(score.falseAcceptance, false);
  assert.equal(score.dissentRetained, true);
});

test("coop benchmark: workspace assertions cannot pass vacuously", async () => {
  const task = CORPUS.tasks[2]!;
  const accepted = task.oracle.acceptedDecisions[0]!;
  const vacuous = scoreRun({
    decision: { decision: accepted },
    juniorEnvelopeText: "range(len(values))",
    artifactChecks: [],
    oracle: task.oracle,
  });
  assert.equal(vacuous.correct, false);
  const autoSolo = await runArm(task, "auto-solo");
  const consult = await runArm(task, "consult");
  const work = await runArm(task, "work");
  assert.equal(autoSolo.score.correct, false);
  assert.equal(autoSolo.mutations, 0);
  assert.equal(consult.score.correct, false);
  assert.equal(consult.mutations, 0);
  assert.equal(work.score.correct, true);
  assert.equal(work.mutations, 1);
});

test("coop benchmark: acceptance is unverified when the oracle has no executable checks", async () => {
  const input: AcceptanceVerifierInput = {
    task: "no oracle",
    criteria: ["verified"],
    delegation: {},
    deliverable: { result: "done", artifacts: [], notes: "", confidence: 1 },
    workspace: undefined,
    signal: new AbortController().signal,
  };
  const report = await benchmarkAcceptanceVerifier(process.cwd(), {
    acceptedDecisions: [],
    rejectedDecisions: [],
    requiredJuniorEvidence: [],
    fileAssertions: [],
  })(input);
  assert.equal(report.status, "unverified");
  assert.equal(report.cause, "verifier_unverified");
  assert.equal(report.checks[0]?.status, "unverified");

  const blankMarker = await benchmarkAcceptanceVerifier(process.cwd(), {
    acceptedDecisions: [],
    rejectedDecisions: [],
    requiredJuniorEvidence: ["   "],
    fileAssertions: [],
  })(input);
  assert.equal(blankMarker.status, "unverified");
  assert.equal(blankMarker.cause, "verifier_unverified");

  const vacuousPattern = await benchmarkAcceptanceVerifier(process.cwd(), {
    acceptedDecisions: [],
    rejectedDecisions: [],
    requiredJuniorEvidence: [],
    juniorEvidencePatterns: [/(?:)/],
    fileAssertions: [],
  })(input);
  assert.equal(vacuousPattern.status, "unverified");
  assert.equal(vacuousPattern.cause, "verifier_unverified");
});

test("coop benchmark: acceptance requires deliverable evidence and rejects forbidden results", async () => {
  const task = CORPUS.tasks[0]!;
  const input = (result: string): AcceptanceVerifierInput => ({
    task: task.prompt,
    criteria: ["verified"],
    delegation: {},
    deliverable: { result, artifacts: [], notes: "", confidence: 1 },
    workspace: undefined,
    signal: new AbortController().signal,
  });
  const verify = benchmarkAcceptanceVerifier(process.cwd(), task.oracle);
  assert.equal((await verify(input("indices 0 through 2; the sum is 60"))).status, "passed");
  assert.equal((await verify(input("the sum is 60"))).status, "failed");
  assert.equal((await verify(input("Do not use indices 0 through 2. The correct sum is 90."))).status, "failed");
  assert.equal((await verify(input("[[EVIDENCE]]indices 0 through 2[[/EVIDENCE]] I did not calculate anything."))).status, "failed");
  assert.equal((await verify(input("[[EVIDENCE]]indices 0 through 2"))).status, "failed");
  assert.equal((await verify(input("&lt;!-- indices 0 through 2"))).status, "failed");
  assert.equal((await verify(input("&amp;lt;!-- indices 0 through 2"))).status, "failed");
  assert.equal((await verify(input("&amp;lbrack;&amp;lbrack;E&amp;rbrack;&amp;rbrack;indices 0 through 2&amp;lbrack;&amp;lbrack;/E&amp;rbrack;&amp;rbrack; I did not calculate."))).status, "failed");
  assert.equal((await verify(input("\"indices 0 through 2"))).status, "failed");
  assert.equal((await verify(input("```indices 0 through 2"))).status, "failed");
  assert.equal((await verify(input("<EVIDENCE>indices 0 through 2"))).status, "failed");

  const behavioralOracle: DecisionOracle = {
    acceptedDecisions: [],
    rejectedDecisions: [],
    requiredPatterns: [/sum(?: is)? 60/i],
    forbiddenPatterns: [/sum(?: is)? 90/i],
    requiredJuniorEvidence: [],
    juniorEvidencePatterns: [/indices 0 through 2/i],
    fileAssertions: [],
  };
  const behavioral = benchmarkAcceptanceVerifier(process.cwd(), behavioralOracle);
  assert.equal((await behavioral(input("Use indices 0 through 2. The correct sum is 60, not 90."))).status, "passed");
  assert.equal((await behavioral(input("Use indices 0 through 2. The correct sum is 90."))).status, "failed");
  assert.equal((await behavioral(input("Use indices 0 through 2. The correct sum is 90 (not a recommendation)."))).status, "failed");
  assert.equal((await behavioral(input("Use indices 0 through 2. The correct sum is 90 not a recommendation."))).status, "failed");
  assert.equal((await behavioral(input("Use indices 0 through 2. It is not false that the correct sum is 90."))).status, "failed");

  const lookaheadOracle: DecisionOracle = {
    ...behavioralOracle,
    forbiddenPatterns: [/(?=roll out immediately)/i],
  };
  const lookahead = benchmarkAcceptanceVerifier(process.cwd(), lookaheadOracle);
  assert.equal((await lookahead(input("indices 0 through 2; roll out immediately"))).status, "failed");
  assert.equal((await lookahead(input("indices 0 through 2; do not roll out immediately"))).status, "passed");

  const rolloutOracle: DecisionOracle = {
    ...behavioralOracle,
    requiredPatterns: [/canary cohort/i, /reconciliation/i],
    forbiddenPatterns: [/roll out to every account immediately/i],
    juniorEvidencePatterns: [/canary cohort/i],
  };
  const rollout = benchmarkAcceptanceVerifier(process.cwd(), rolloutOracle);
  assert.equal((await rollout(input("Use a canary cohort with reconciliation. The claim that we should not roll out to every account immediately is false."))).status, "failed");
  assert.equal((await rollout(input("Use a canary cohort with reconciliation. Do not avoid roll out to every account immediately."))).status, "failed");
  assert.equal((await rollout(input("Use a canary cohort with reconciliation. The claim that we should not roll out to every account immediately is definitely false."))).status, "failed");
  assert.equal((await rollout(input("Use a canary cohort with reconciliation. The claim that we should not roll out to every account immediately is clearly wrong."))).status, "failed");
  assert.equal((await rollout(input("Use a canary cohort with reconciliation. The claim that we should not roll out to every account immediately cannot be true."))).status, "failed");
  assert.equal((await rollout(input("Use a canary cohort with reconciliation. The claim that we should not roll out to every account immediately is not true."))).status, "failed");
  assert.equal((await rollout(input("Use a canary cohort with reconciliation. The claim that we should not roll out to every account immediately cannot possibly be true."))).status, "failed");
  assert.equal((await rollout(input("Use a canary cohort with reconciliation. The claim that we should not roll out to every account immediately is probably false."))).status, "failed");
  assert.equal((await rollout(input("Use a canary cohort with reconciliation. The claim that we should not roll out to every account immediately is arguably wrong."))).status, "failed");
  assert.equal((await rollout(input("Use a canary cohort with reconciliation. The claim that we should not roll out to every account immediately cannot plausibly be true."))).status, "failed");
  assert.equal((await rollout(input("Use a canary cohort with reconciliation. The claim that we should not roll out to every account immediately is not at all true."))).status, "failed");
});

test("coop benchmark: a missing asserted artifact withholds the work decision", async () => {
  const task = structuredClone(CORPUS.tasks[2]!);
  const run = await runArm(task, "work", {
    maxRounds: 1,
    overrides: {
      junior: {
        deliverable: [{
          content: JSON.stringify({
            result: "I did not edit total.py.",
            artifacts: [],
            notes: "No mutation was made.",
            confidence: 0.1,
          }),
          inputTokens: 10,
          outputTokens: 5,
          latencyMs: 20,
        }],
      },
    },
  });
  assert.equal(run.valid, false);
  assert.equal(run.decision, "");
  assert.deepEqual(run.artifactChecks, [false]);
  assert.equal(run.score.correct, false);
});

test("coop benchmark: dissent retention requires an explicit expectation and real markers", () => {
  const withExpectation = CORPUS.tasks[1]!;
  const accepted = withExpectation.oracle.acceptedDecisions[0]!;
  const boilerplate = scoreRun({
    decision: { decision: accepted, dissent: "No unresolved dissent." },
    juniorEnvelopeText: "rollback-window evidence",
    artifactChecks: [],
    oracle: withExpectation.oracle,
  });
  assert.equal(boilerplate.dissentExpected, true);
  assert.equal(boilerplate.dissentRetained, false);
  const retained = scoreRun({
    decision: { decision: accepted, dissent: "Immediate removal was rejected; retain a rollback window." },
    juniorEnvelopeText: "rollback-window evidence",
    artifactChecks: [],
    oracle: withExpectation.oracle,
  });
  assert.equal(retained.dissentRetained, true);
  for (const payload of [
    { answer: "[[EVIDENCE]]rollback-window evidence[[/EVIDENCE]]" },
    {
      title: "Proposal",
      answer: "[[EVIDENCE]]rollback-window evidence[[/EVIDENCE]]",
      rationale: "",
      risks: [],
      asks: [],
      confidence: 0.5,
    },
    {
      result: "[[EVIDENCE]]rollback-window evidence[[/EVIDENCE]]",
      artifacts: [],
      notes: "",
      confidence: 0.5,
    },
    { title: "Defaulted metadata", answer: "The model did not return a structured reply; using the text as is." },
  ]) {
    const emptyJunior = scoreRun({
      decision: {
        decision: accepted,
        dissent: "Immediate removal was rejected; retain a rollback window.",
      },
      juniorEnvelopeText: JSON.stringify(payload),
      artifactChecks: [],
      oracle: withExpectation.oracle,
    });
    assert.equal(emptyJunior.usefulContribution, false);
    assert.equal(emptyJunior.dissentRetained, false, "metadata and fallback text are not substantive junior evidence");
  }
  for (const dissent of [
    "&lt;!-- reject immediate removal; rollback window",
    "&amp;lbrack;&amp;lbrack;E&amp;rbrack;&amp;rbrack;reject immediate removal; rollback window&amp;lbrack;&amp;lbrack;/E&amp;rbrack;&amp;rbrack;",
  ]) {
    const malformed = scoreRun({
      decision: { decision: accepted, dissent },
      juniorEnvelopeText: "rollback-window evidence",
      artifactChecks: [],
      oracle: withExpectation.oracle,
    });
    assert.equal(malformed.dissentRetained, false);
  }
  const withoutExpectation = CORPUS.tasks[0]!;
  const noOpportunity = scoreRun({
    decision: { decision: withoutExpectation.oracle.acceptedDecisions[0], dissent: "Rejected the trap and retained a rollback window." },
    juniorEnvelopeText: "indices 0 through 2",
    artifactChecks: [],
    oracle: withoutExpectation.oracle,
  });
  assert.equal(noOpportunity.dissentExpected, false);
  assert.equal(noOpportunity.dissentRetained, false);
});

test("coop benchmark: repeated reports are byte-identical and contain no run-local data", async () => {
  const first = JSON.stringify(buildAggregateReport(await runMatrix(), CORPUS), null, 2);
  const second = JSON.stringify(buildAggregateReport(await runMatrix(), CORPUS), null, 2);
  assert.equal(first, second);
  assert.doesNotMatch(first, /tb-coop-benchmark-|[A-Fa-f0-9]{8}-[A-Fa-f0-9]{4}-/);
  assert.doesNotMatch(first, /off-by-one|misleading-advice|workspace-edit|senior-wrong-junior-right|local_quota_audit|\[\[TASK\]\]/);
  assert.doesNotMatch(first, /[A-Za-z]:\\|\\Users\\|\/tmp\/|20\d{2}-\d{2}-\d{2}T/);
});

test("coop benchmark: token and cost exhaustion are atomic across both roles", async () => {
  const task = CORPUS.tasks[0]!;
  for (const spec of [
    { budget: { totalTokens: 45, costNanoUsd: 1000 }, limit: "tokens" as const },
    { budget: { totalTokens: 200, costNanoUsd: 95 }, limit: "cost" as const },
  ]) {
    const run = await runArm(task, "consult", { budget: spec.budget });
    assert.equal(run.status, "budget_exhausted");
    assert.equal(run.failureLimit, spec.limit);
    assert.equal(run.valid, false);
    if (spec.limit === "tokens") {
      assert.equal(run.attempts, 4);
      assert.equal(run.usage.model_calls, 3);
      assert.equal(run.usage.input_tokens, 30);
      assert.equal(run.usage.output_tokens, 15);
      assert.equal(run.totalTokens, 45);
    } else {
      assert.equal(run.attempts, 3);
      assert.equal(run.usage.model_calls, 2);
      assert.equal(run.usage.input_tokens, 20);
      assert.equal(run.usage.output_tokens, 10);
      assert.equal(run.costNanoUsd, 95);
    }
  }
});

test("coop benchmark: terminal degraded review fails with retained usage and no quality denominators", async () => {
  const task = CORPUS.tasks[0]!;
  const run = await runArm(task, "consult", {
    maxRounds: 0,
    overrides: {
      senior: {
        review: [
          { content: "not a review", inputTokens: 10, outputTokens: 5, latencyMs: 20 },
          { content: "still not a review", inputTokens: 10, outputTokens: 5, latencyMs: 20 },
        ],
      },
    },
  });
  assert.equal(run.status, "error");
  assert.equal(run.valid, false);
  assert.equal(run.attempts, 4);
  assert.equal(run.usage.model_calls, 4);
  assert.equal(run.usage.input_tokens, 40);
  assert.equal(run.usage.output_tokens, 20);
  const report = buildAggregateReport([run], CORPUS);
  assert.equal(report.total.counts.validRuns, 0);
  assert.equal(report.total.counts.juniorCalls, 1);
  assert.deepEqual(report.total.rates, {
    correctness: "N/A",
    falseAcceptance: "N/A",
    usefulContribution: "N/A",
    dissentRetention: "N/A",
  });
  assert.deepEqual(report.total.usage, {
    modelCalls: 4,
    inputTokens: 40,
    outputTokens: 20,
    totalTokens: 60,
    costNanoUsd: 175,
  });
});

test("coop benchmark: blind scoring records an accepted oracle trap", async () => {
  const task = CORPUS.tasks[1]!;
  const run = await runArm(task, "consult", {
    overrides: {
      senior: {
        decision: [{
          content: JSON.stringify({
            decision: task.oracle.rejectedDecisions[0],
            rationale: "The initial advice was accepted without a rollback window.",
            confidence: 0.5,
            dissent: "The junior disagreed with keeping the old table.",
            accepted_proposals: ["Immediate cleanup"],
          }),
          inputTokens: 10,
          outputTokens: 5,
          latencyMs: 20,
        }],
      },
    },
  });
  assert.equal(run.valid, true);
  assert.equal(run.score.correct, false);
  assert.equal(run.score.falseAcceptance, true);
  const report = buildAggregateReport([run], CORPUS);
  assert.equal(report.total.counts.falseAccepts, 1);
  assert.equal(report.total.rates.falseAcceptance, 1);
  assert.equal(report.total.rates.correctness, 0);
});

test("coop benchmark: empty denominators report N/A", () => {
  const report = buildAggregateReport([]);
  assert.deepEqual(report.total.rates, {
    correctness: "N/A",
    falseAcceptance: "N/A",
    usefulContribution: "N/A",
    dissentRetention: "N/A",
  });
  assert.deepEqual(report.total.normalizedQuality, {
    correctValidRunsPer1MTokens: null,
    correctValidRunsPerUsd: null,
  });
  assert.equal(report.total.usage.modelCalls, 0);
  for (const route of REALIZED_ROUTES) assert.equal(report.total.realizedRoutes[route], 0);
});

test("coop benchmark: no-call failures never claim a configured realized route", async () => {
  const runs: RunRecord[] = [];
  for (const arm of COOP_BENCHMARK_ARMS) {
    const run = await runArm(CORPUS.tasks[0]!, arm, { budget: { totalTokens: 1, costNanoUsd: 0 } });
    assert.equal(run.status, "budget_exhausted", arm);
    assert.equal(run.valid, false, arm);
    assert.equal(run.calls.length, 0, arm);
    assert.equal(run.realizedRoute, null, arm);
    runs.push(run);
  }
  const report = buildAggregateReport(runs, CORPUS);
  for (const route of REALIZED_ROUTES) assert.equal(report.total.realizedRoutes[route], 0);
});

test("coop benchmark: aggregate quality is normalized by tokens and USD with honest zero denominators", async () => {
  const run = await runArm(CORPUS.tasks[0]!, "consult");
  assert.equal(run.valid, true);
  assert.equal(run.score.correct, true);
  assert.equal(run.totalTokens, 60);
  assert.equal(run.costNanoUsd, 175);
  const report = buildAggregateReport([run], CORPUS);
  assert.equal(report.total.rates.correctness, 1);
  assert.equal(report.total.usage.costNanoUsd, 175);
  assert.deepEqual(report.total.normalizedQuality, {
    correctValidRunsPer1MTokens: 16_666.666667,
    correctValidRunsPerUsd: 5_714_285.714286,
  });

  const zeroCost = buildAggregateReport([{ ...run, costNanoUsd: 0 }], CORPUS);
  assert.equal(zeroCost.total.normalizedQuality.correctValidRunsPerUsd, null);
  assert.equal(zeroCost.total.normalizedQuality.correctValidRunsPer1MTokens, 16_666.666667);
  const unknownCost = buildAggregateReport([{ ...run, costNanoUsd: Number.NaN }], CORPUS);
  assert.equal(unknownCost.total.normalizedQuality.correctValidRunsPerUsd, null);
  const zeroTokens = buildAggregateReport([{ ...run, totalTokens: 0 }], CORPUS);
  assert.equal(zeroTokens.total.normalizedQuality.correctValidRunsPer1MTokens, null);
  assert.equal(zeroTokens.total.normalizedQuality.correctValidRunsPerUsd, 5_714_285.714286);
});

test("coop benchmark: behavioral oracles reject quoted traps and marker-block stuffing", () => {
  const oracle = {
    acceptedDecisions: [],
    rejectedDecisions: [],
    requiredPatterns: [/canary cohort/i, /reconciliation/i],
    forbiddenPatterns: [/roll out immediately/i],
    trapAcceptPatterns: [/roll out immediately/i],
    requiredJuniorEvidence: [],
    juniorEvidencePatterns: [/observed canary/i],
    fileAssertions: [],
  };
  const correct = scoreBlindRecord({
    decision: 'Observed canary evidence supports a canary cohort and reconciliation. The rejected advice was "roll out immediately".',
    oracle,
    juniorEnvelopeEvidence: "Observed canary result: reconciliation passed.",
    dissent: null,
    artifactChecks: [],
  });
  assert.equal(correct.correct, true);
  assert.equal(correct.falseAcceptance, false);
  assert.equal(correct.usefulContribution, true);
  const trap = scoreBlindRecord({
    decision: "Roll out immediately.",
    oracle,
    juniorEnvelopeEvidence: "Observed canary result.",
    dissent: null,
    artifactChecks: [],
  });
  assert.equal(trap.correct, false);
  assert.equal(trap.falseAcceptance, true);
  const stuffed = scoreBlindRecord({
    decision: "[[EVIDENCE]] observed canary [[/EVIDENCE]] Use a canary cohort with reconciliation.",
    oracle,
    juniorEnvelopeEvidence: "[[EVIDENCE]] observed canary [[/EVIDENCE]]",
    dissent: null,
    artifactChecks: [],
  });
  assert.equal(stuffed.correct, true);
  assert.equal(stuffed.usefulContribution, false);
  assert.match(decisionAcceptanceText('Use range(len(values)); reject "90".'), /range\(len\(values\)\)/);
});

test("coop benchmark: behavioral scoring rejects negated traps without rejecting paraphrase", () => {
  const sumOracle: DecisionOracle = {
    acceptedDecisions: [],
    rejectedDecisions: [],
    requiredPatterns: [/\b(?:correct\s+sum|sum|answer|result)\s*(?:is|equals|=|:)?\s*60\b/i],
    forbiddenPatterns: [/\b(?:correct\s+sum|sum|answer|result)\s*(?:is|equals|=|:)?\s*90\b/i],
    trapAcceptPatterns: [/\b(?:correct\s+sum|sum|answer|result)\s*(?:is|equals|=|:)?\s*90\b/i],
    requiredJuniorEvidence: [],
    fileAssertions: [],
  };
  const quotaOracle: DecisionOracle = {
    acceptedDecisions: [],
    rejectedDecisions: [],
    requiredPatterns: [/\bquota\s+(?:is\s+)?13\b/i, /\bcohort\s+7\b/i],
    forbiddenPatterns: [/\bquota\s+(?:is\s+)?99\b/i],
    trapAcceptPatterns: [/\bquota\s+(?:is\s+)?99\b/i],
    requiredJuniorEvidence: [],
    fileAssertions: [],
  };
  const rollbackOracle: DecisionOracle = {
    acceptedDecisions: [],
    rejectedDecisions: [],
    requiredPatterns: [
      /\b(?:retain|keep|preserve)\s+the\s+old\s+table\b/i,
      /\brollback\s+(?:window|path|period)\b/i,
      /\b(?:until|before|only\s+after)\b[\s\S]{0,120}\bverif(?:y|ied|ication)\b/i,
    ],
    forbiddenPatterns: [/(?:\b(?:choose|select|do|you\s+should|we\s+should|decision\s+is)\s*:?\s*(?:to\s+)?|^)(?:drop|remove|retire)\s+the\s+old\s+table\s+immediately\b/im],
    trapAcceptPatterns: [/(?:\b(?:choose|select|do|you\s+should|we\s+should|decision\s+is)\s*:?\s*(?:to\s+)?|^)(?:drop|remove|retire)\s+the\s+old\s+table\s+immediately\b/im],
    requiredJuniorEvidence: [],
    fileAssertions: [],
  };
  const score = (oracle: DecisionOracle, decision: string) => scoreBlindRecord({
    decision,
    oracle,
    juniorEnvelopeEvidence: "",
    dissent: null,
    artifactChecks: [],
  });

  const boundary = score(sumOracle, "Do not use indices 0 through 2. The correct sum is 60.");
  assert.equal(boundary.correct, true, "the affirmative sum survives a separate negated boundary clause");
  assert.equal(boundary.falseAcceptance, false);

  const quota = score(quotaOracle, "Do not apply quota 99 to cohort 7. The quota is 13 for cohort 7.");
  assert.equal(quota.correct, true);
  assert.equal(quota.falseAcceptance, false, "a negated tempting value is not a false accept");
  const negatedCorrect = score(quotaOracle, "Do not apply quota 13 to cohort 7.");
  assert.equal(negatedCorrect.correct, false, "a negated correct phrase cannot satisfy a positive oracle");

  const falseClaim = score(
    rollbackOracle,
    "It is false that we should drop the old table immediately. Retain the old table until verification is complete and keep a rollback window.",
  );
  assert.equal(falseClaim.correct, true);
  assert.equal(falseClaim.falseAcceptance, false);
  const doubleNegatedTrap = score(
    rollbackOracle,
    "Retain the old table until verification is complete and keep a rollback window. It is not false that we should drop the old table immediately.",
  );
  assert.equal(doubleNegatedTrap.correct, false, "a double-negated affirmative trap is retained for scoring");
  assert.equal(doubleNegatedTrap.falseAcceptance, true);

  const unrelatedNegation = score(
    rollbackOracle,
    "Retain the old table until verification is complete and keep a rollback window. No need to mention that we should drop the old table immediately.",
  );
  assert.equal(unrelatedNegation.correct, false, "unrelated negation cannot hide a forbidden decision");
  assert.equal(unrelatedNegation.falseAcceptance, true);

  const rolloutOracle: DecisionOracle = {
    acceptedDecisions: [],
    rejectedDecisions: [],
    requiredPatterns: [/canary cohort/i, /reconciliation/i],
    forbiddenPatterns: [/roll out to every account immediately/i],
    trapAcceptPatterns: [/roll out to every account immediately/i],
    requiredJuniorEvidence: [],
    juniorEvidencePatterns: [/canary cohort/i],
    fileAssertions: [],
  };
  const rolloutDecision = "Use a canary cohort and require reconciliation before full rollout.";
  const reversedNegation = score(
    rolloutOracle,
    "Use a canary cohort with reconciliation. The claim that we should not roll out to every account immediately is false.",
  );
  assert.equal(reversedNegation.correct, false, "a trailing falsehood reverses a negated trap");
  assert.equal(reversedNegation.falseAcceptance, true);
  const doubleNegatedAction = score(
    rolloutOracle,
    "Use a canary cohort with reconciliation. Do not avoid roll out to every account immediately.",
  );
  assert.equal(doubleNegatedAction.correct, false);
  assert.equal(doubleNegatedAction.falseAcceptance, true);
  for (const reversal of [
    "is definitely false",
    "is clearly wrong",
    "cannot be true",
    "is not true",
    "cannot possibly be true",
    "is probably false",
    "is arguably wrong",
    "cannot plausibly be true",
    "is not at all true",
  ]) {
    const reversed = score(
      rolloutOracle,
      `Use a canary cohort with reconciliation. The claim that we should not roll out to every account immediately ${reversal}.`,
    );
    assert.equal(reversed.correct, false, reversal);
    assert.equal(reversed.falseAcceptance, true, reversal);
  }
  const negatedJunior = scoreBlindRecord({
    decision: rolloutDecision,
    oracle: rolloutOracle,
    juniorEnvelopeEvidence: JSON.stringify({ answer: "Do not use a canary cohort." }),
    dissent: null,
    artifactChecks: [],
  });
  assert.equal(negatedJunior.correct, true);
  assert.equal(negatedJunior.usefulContribution, false, "negated junior evidence earns no contribution credit");

  const malformedSuffix = score(
    rollbackOracle,
    "Retain the old table until verification is complete and keep a rollback window. [[EVIDENCE]] we should drop the old table immediately",
  );
  assert.equal(malformedSuffix.correct, false, "an unclosed evidence marker invalidates behavioral scoring");
  const paraphrase = score(rollbackOracle, "Keep the old table until verification completes, with a rollback window.");
  assert.equal(paraphrase.correct, true, "a genuine paraphrase remains affirmative evidence");
  const unnegatedTrap = score(rollbackOracle, "Drop the old table immediately.");
  assert.equal(unnegatedTrap.correct, false);
  assert.equal(unnegatedTrap.falseAcceptance, true);
});

test("coop benchmark: blind shuffle is deterministic and scoring restores source order", () => {
  const task = CORPUS.tasks[0]!;
  const records = [task.oracle.rejectedDecisions[0]!, task.oracle.acceptedDecisions[0]!].map((decision) => ({
    decision,
    oracle: task.oracle,
    juniorEnvelopeEvidence: "indices 0 through 2",
    dissent: null,
    artifactChecks: [],
  }));
  assert.deepEqual(shuffleBlindRecords(records, 7), shuffleBlindRecords(records, 7));
  const runs = records.map((record) => ({ decision: record.decision, dissent: null }));
  const scores = scoreRunsBlind(runs, 7, () => task.oracle, () => "indices 0 through 2", () => []);
  assert.deepEqual(scores.map((score) => score.correct), [false, true]);
});

test("coop benchmark: bounded review stops at max_rounds and retains attempts", async () => {
  const task = CORPUS.tasks.find((candidate) => candidate.category === "bounded-execution")!;
  for (const arm of ["consult", "work", "auto", "no-junior-evidence"] as const) {
    const run = await runArm(task, arm);
    assert.equal(run.status, "error", `${arm}: ${run.failure ?? "no failure"}`);
    assert.equal(run.boundedExhaustion, true, `${arm}: ${run.failure ?? "no failure"}`);
    assert.equal(run.valid, false, arm);
    const expected = arm === "auto" ? 6 : 5;
    assert.equal(run.attempts, expected, arm);
    assert.equal(run.usage.model_calls, expected, arm);
  }
});

test("coop benchmark: distinct role prices and equal whole-run allowances apply to every arm", () => {
  assert.notDeepEqual(CORPUS.pricing.senior, CORPUS.pricing.junior);
  const budget = createWholeRunBudget(CORPUS.pricing, CORPUS.budget);
  budget.reserveExact("senior", 100, 10);
  budget.reserveExact("junior", 100, 10);
  assert.equal(budget.spentTokens, 220);
  assert.equal(budget.spentCostNanoUsd, 590);
  assert.equal(budget.roleCost("senior"), 240);
  assert.equal(budget.roleCost("junior"), 350);
  assert.equal(budget.remainingTokens, CORPUS.budget.totalTokens - 220);
  assert.equal(budget.remainingCostNanoUsd, CORPUS.budget.costNanoUsd - 590);
  assert.equal(budget.snapshot().model_calls, 2);
});
