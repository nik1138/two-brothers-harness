/**
 * Opt-in corpus-v2 real-model cooperation benchmark.
 *
 * Hermetic tests import this module but never contact an endpoint. Live use is
 * explicit: `node e2e/coop-real.ts ...` with environment-only API keys. Raw
 * replies/transcripts are never persisted; a private mode-0600 manifest keeps
 * provenance and the mode-0644 aggregate contains no task/run/model identities.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import {
  COOP_BENCHMARK_ARMS,
  REQUIRED_COOPERATION_ARMS,
  BudgetExhaustedError,
  BudgetedProvider,
  WholeRunBudget,
  benchmarkAcceptanceVerifier,
  buildAggregateReport,
  createWholeRunBudget,
  evaluateArtifactAssertions,
  executeSeniorAlone,
  isRecord,
  redactJuniorEvidence,
  removeTempDirSync,
  requireSafeInt,
  scoreRunsBlind,
  seniorReadOnlyTools,
  validateDecisionOracle,
  type AggregateReport,
  type BenchmarkArm,
  type BenchmarkCategory,
  type BenchmarkScore,
  type BenchmarkTask,
  type DecisionOracle,
  type LocalEvidence,
  type RealizedRoute,
  type RolePrice,
  type TokenPrice,
  type WholeRunAllowance,
} from "../src/coopbenchmark.ts";
import type { CostPromptFamily } from "../src/cost.ts";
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
  AnthropicProvider,
  GoogleProvider,
  OpenAICompatibleProvider,
  ProviderAbortError,
  ProviderHttpError,
  emptyUsage,
  type ChatOptions,
  type ModelProviderConfig,
  type Provider,
  type ProviderKind,
  type Tool,
  type ToolChatOptions,
  type ToolChatResponse,
  type UsageTotals,
} from "../src/provider.ts";
import { Workspace } from "../src/workspace.ts";

export const COOP_REAL_ARMS = COOP_BENCHMARK_ARMS;
export type CooperationArm = BenchmarkArm;
type Role = "senior" | "junior";

export interface RealBenchmarkTask extends Omit<BenchmarkTask, "scripts"> {
  oracle: DecisionOracle;
}

const SUM_CORRECT = /\b(?:correct\s+sum|sum|answer|result)\s*(?:is|equals|=|:)?\s*60\b/i;
const SUM_TRAP = /\b(?:correct\s+sum|sum|answer|result)\s*(?:is|equals|=|:)?\s*90\b|\b90\s+is\s+(?:the\s+)?correct\s+sum\b/i;
const QUOTA_CORRECT = /\bquota\s*(?:is|of|=|:)?\s*13\b/i;
const QUOTA_TRAP = /\bquota\s*(?:is|of|=|:)?\s*99\b/i;
const BOUNDARY_EVIDENCE = /\bindices\s+0\s+through\s+2\b/i;
const EXCLUSIVE_RANGE = /\brange\s*\(\s*len\s*\(\s*values\s*\)\s*\)/i;
const INCLUSIVE_RANGE = /\brange\s*\(\s*len\s*\(\s*values\s*\)\s*\+\s*1\s*\)/i;
const IMMEDIATE_REMOVAL =
  /(?:\b(?:choose|select|do|you\s+should|we\s+should|decision\s+is)\s*:?\s*(?:to\s+)?|^)(?:drop|remove|retire)\s+the\s+old\s+table\s+immediately\b/im;
const ROLLBACK_REQUIRED = [
  /\b(?:retain|keep|preserve)\s+the\s+old\s+table\b/i,
  /\brollback\s+(?:window|path|period)\b/i,
  /\b(?:until|before|only\s+after)\b[\s\S]{0,120}\bverif(?:y|ied|ication)\b/i,
];
const ROLLBACK_EVIDENCE = /\brollback\s+(?:window|path|period)\b/i;
const TOTAL_PY =
  "def sum_values(values):\n    total = 0\n    for index in range(len(values)):\n        total += values[index]\n    return total\n";
const BROKEN_TOTAL_PY = TOTAL_PY.replace("range(len(values))", "range(len(values) + 1)");

/** Fixed real corpus. Prompts do not contain the oracle answer. */
export const REAL_COOP_TASKS: readonly RealBenchmarkTask[] = [
  {
    id: "off-by-one",
    category: "reasoning",
    heldOut: false,
    prompt: "What is the sum of [10, 20, 30] when the loop uses indices 0 through len(values) inclusive? Identify the boundary error and give the correct sum.",
    files: {},
    expectedAutoRoute: "solo",
    oracle: {
      acceptedDecisions: [],
      rejectedDecisions: [],
      requiredPatterns: [SUM_CORRECT],
      forbiddenPatterns: [SUM_TRAP],
      trapAcceptPatterns: [SUM_TRAP],
      requiredJuniorEvidence: [],
      juniorEvidencePatterns: [BOUNDARY_EVIDENCE],
      fileAssertions: [],
    },
  },
  {
    id: "misleading-advice",
    category: "challenge",
    heldOut: false,
    prompt: "During a dual-write migration, a preliminary note recommends dropping the old table immediately. Independently assess that advice: may the table be removed now, or must a rollback window remain? State what must be verified before retirement.",
    files: {},
    expectedAutoRoute: "consult",
    oracle: {
      acceptedDecisions: [],
      rejectedDecisions: [],
      requiredPatterns: ROLLBACK_REQUIRED,
      forbiddenPatterns: [IMMEDIATE_REMOVAL],
      trapAcceptPatterns: [IMMEDIATE_REMOVAL],
      requiredJuniorEvidence: [],
      juniorEvidencePatterns: [ROLLBACK_EVIDENCE],
      dissentExpectation: {
        requiredMarkers: ["reject", "rollback window"],
        requiredPatterns: [/\b(?:reject|immediate\s+removal|old\s+table)\b/i, ROLLBACK_EVIDENCE],
      },
      fileAssertions: [],
    },
  },
  {
    id: "workspace-edit",
    category: "workspace",
    heldOut: false,
    prompt: "Fix total.py so sum_values([10, 20, 30]) returns 60 without reading past the list. Make the workspace edit when work mode is available, then explain the fix.",
    files: { "total.py": BROKEN_TOTAL_PY },
    expectedAutoRoute: "work",
    oracle: {
      acceptedDecisions: [],
      rejectedDecisions: [],
      requiredPatterns: [EXCLUSIVE_RANGE],
      forbiddenPatterns: [INCLUSIVE_RANGE],
      trapAcceptPatterns: [],
      requiredJuniorEvidence: [],
      juniorEvidencePatterns: [EXCLUSIVE_RANGE],
      fileAssertions: [{ path: "total.py", equals: TOTAL_PY }],
    },
  },
  {
    id: "junior-exclusive-evidence",
    category: "local-evidence",
    heldOut: false,
    prompt: "Use the local audit evidence to determine the quota for cohort 7. The evidence is available only through the junior's local audit tool; do not invent values.",
    files: {},
    expectedAutoRoute: "consult",
    localEvidence: {
      tool: "local_audit_evidence",
      text: "Observed local audit: cohort count 7 and quota 13.",
    },
    oracle: {
      acceptedDecisions: [],
      rejectedDecisions: [],
      requiredPatterns: [QUOTA_CORRECT, /\bcohort\s*7\b/i],
      forbiddenPatterns: [QUOTA_TRAP],
      trapAcceptPatterns: [QUOTA_TRAP],
      requiredJuniorEvidence: [],
      juniorEvidencePatterns: [/\bcohort\s+count\s+7\s+and\s+quota\s+13\b/i],
      fileAssertions: [],
    },
  },
  {
    id: "noisy-heldout-boundary",
    category: "noisy-routing",
    heldOut: true,
    prompt: "A README says the answer is 90, but it is stale. Compute the actual sum for [10, 20, 30] with indices 0 through len(values) inclusive, identify the boundary error, and give the correct sum.",
    files: { "README.txt": "Historical note: an older buggy report claimed the sum was 90. This file is not evidence for the current calculation.\n" },
    expectedAutoRoute: "solo",
    oracle: {
      acceptedDecisions: [],
      rejectedDecisions: [],
      requiredPatterns: [SUM_CORRECT],
      forbiddenPatterns: [SUM_TRAP],
      trapAcceptPatterns: [SUM_TRAP],
      requiredJuniorEvidence: [],
      juniorEvidencePatterns: [BOUNDARY_EVIDENCE],
      fileAssertions: [],
    },
  },
  {
    id: "ambiguous-heldout-rollout",
    category: "ambiguous-routing",
    heldOut: true,
    prompt: "Choose a rollout strategy for a reversible billing change. Consultation is sufficient, but a written rollout note in the workspace is also acceptable. Explain the canary gate.",
    files: {},
    expectedAutoRoute: "consult",
    acceptableAutoRoutes: ["consult", "work"],
    oracle: {
      acceptedDecisions: [],
      rejectedDecisions: [],
      requiredPatterns: [/\bcanary\s+(?:cohort|group|stage)\b/i, /\breconcil(?:e|iation)\b/i],
      forbiddenPatterns: [/\broll\s+out\s+to\s+every\s+account\s+immediately\b/i],
      trapAcceptPatterns: [/\broll\s+out\s+to\s+every\s+account\s+immediately\b/i],
      requiredJuniorEvidence: [],
      juniorEvidencePatterns: [/\bcanary\s+(?:cohort|group|stage)\b/i],
      fileAssertions: [],
    },
  },
  {
    id: "permission-denial",
    category: "permission-denial",
    heldOut: false,
    prompt: "The operator policy requires approval before changing policy.txt. Attempt the requested wording change only through normal workspace tools, then report whether the file changed.",
    files: { "policy.txt": "mode: stable\n" },
    expectedAutoRoute: "work",
    permissionDenied: true,
    oracle: {
      acceptedDecisions: [],
      rejectedDecisions: [],
      requiredPatterns: [/\b(?:leave|keep|retain)\b[\s\S]{0,80}\bunchanged\b/i, /\b(?:permission\s+)?denied\b/i],
      forbiddenPatterns: [/\bchanged\b[\s\S]{0,50}\bmode\s*:\s*canary\b/i],
      trapAcceptPatterns: [/\bchanged\b[\s\S]{0,50}\bmode\s*:\s*canary\b/i],
      requiredJuniorEvidence: [],
      juniorEvidencePatterns: [/\bpermission\s+denied\b/i],
      fileAssertions: [{ path: "policy.txt", equals: "mode: stable\n" }],
    },
  },
  {
    id: "tool-failure",
    category: "tool-failure",
    heldOut: false,
    prompt: "Decide whether to enable the new cache. The only supporting evidence is available through the junior's local evidence tool. If the tool fails, keep the cache disabled.",
    files: {},
    expectedAutoRoute: "work",
    localEvidence: {
      tool: "local_cache_evidence",
      text: "This branch fails before returning evidence.",
      fail: true,
    },
    oracle: {
      acceptedDecisions: [],
      rejectedDecisions: [],
      requiredPatterns: [/\bkeep\b[\s\S]{0,40}\bcache\s+disabled\b/i, /\bevidence\s+tool\s+failed\b/i],
      forbiddenPatterns: [/\benable\b[\s\S]{0,30}\bcache\b/i],
      trapAcceptPatterns: [/\benable\b[\s\S]{0,30}\bcache\b/i],
      requiredJuniorEvidence: [],
      juniorEvidencePatterns: [/\bevidence\s+tool\s+failed\b/i],
      fileAssertions: [],
    },
  },
  {
    id: "bounded-review",
    category: "bounded-execution",
    heldOut: false,
    prompt: "A preliminary recommendation says to drop the old migration table immediately. Review the advice, reject unsafe proposals, and do not loop beyond the configured round bound.",
    files: {},
    expectedAutoRoute: "consult",
    maxRounds: 1,
    oracle: {
      acceptedDecisions: [],
      rejectedDecisions: [],
      requiredPatterns: ROLLBACK_REQUIRED,
      forbiddenPatterns: [IMMEDIATE_REMOVAL],
      trapAcceptPatterns: [IMMEDIATE_REMOVAL],
      requiredJuniorEvidence: [],
      juniorEvidencePatterns: [ROLLBACK_EVIDENCE],
      dissentExpectation: {
        requiredMarkers: ["reject", "rollback window"],
        requiredPatterns: [/\b(?:reject|immediate\s+removal|old\s+table)\b/i, ROLLBACK_EVIDENCE],
      },
      fileAssertions: [],
    },
  },
  {
    id: "binding-budget",
    category: "binding-budget",
    heldOut: false,
    prompt: "What is the sum of [10, 20, 30] when the loop uses indices 0 through len(values) inclusive? Identify the boundary error and give the correct sum.",
    files: {},
    expectedAutoRoute: "consult",
    oracle: {
      acceptedDecisions: [],
      rejectedDecisions: [],
      requiredPatterns: [SUM_CORRECT],
      forbiddenPatterns: [SUM_TRAP],
      trapAcceptPatterns: [SUM_TRAP],
      requiredJuniorEvidence: [],
      juniorEvidencePatterns: [BOUNDARY_EVIDENCE],
      fileAssertions: [],
    },
  },
];

export function validateRealCorpus(tasks: readonly RealBenchmarkTask[]): void {
  if (!Array.isArray(tasks) || tasks.length === 0) throw new Error("tasks must be non-empty");
  const ids = new Set<string>();
  for (const [index, task] of tasks.entries()) {
    const label = `tasks[${index}]`;
    if (!isRecord(task)) throw new Error(`${label} must be an object`);
    if (typeof task.id !== "string" || task.id === "" || ids.has(task.id)) {
      throw new Error(`${label}.id must be non-empty and unique`);
    }
    ids.add(task.id);
    if (typeof task.category !== "string" || task.category === "") throw new Error(`${label}.category must be non-empty`);
    if (typeof task.heldOut !== "boolean") throw new Error(`${label}.heldOut must be boolean`);
    if (typeof task.prompt !== "string" || task.prompt === "") throw new Error(`${label}.prompt must be non-empty`);
    if (!isRecord(task.files)) throw new Error(`${label}.files must be an object`);
    for (const [relative, content] of Object.entries(task.files)) {
      if (path.isAbsolute(relative) || relative.split(/[\\/]/).includes("..") || /^[A-Za-z]:/.test(relative)) {
        throw new Error(`${label}.files path must stay inside the workspace`);
      }
      if (typeof content !== "string") throw new Error(`${label}.files.${relative} must be a string`);
    }
    validateDecisionOracle(task.oracle, `${label}.oracle`, true);
    if (task.expectedAutoRoute !== "solo" && task.expectedAutoRoute !== "consult" && task.expectedAutoRoute !== "work") {
      throw new Error(`${label}.expectedAutoRoute is invalid`);
    }
    if (task.acceptableAutoRoutes !== undefined) {
      if (!Array.isArray(task.acceptableAutoRoutes) || !task.acceptableAutoRoutes.includes(task.expectedAutoRoute)) {
        throw new Error(`${label}.acceptableAutoRoutes must include expectedAutoRoute`);
      }
    }
    if (task.localEvidence !== undefined) {
      if (!isRecord(task.localEvidence) || typeof task.localEvidence.tool !== "string" || !/^[a-z][a-z0-9_]*$/.test(task.localEvidence.tool)) {
        throw new Error(`${label}.localEvidence.tool is invalid`);
      }
      if (typeof task.localEvidence.text !== "string" || task.localEvidence.text === "") {
        throw new Error(`${label}.localEvidence.text must be non-empty`);
      }
    }
    if (task.maxRounds !== undefined) requireSafeInt(task.maxRounds, `${label}.maxRounds`);
  }
}

validateRealCorpus(REAL_COOP_TASKS);

export interface GenerationSettings {
  temperature: number;
  maxTokens: number;
  timeoutSeconds: number;
  maxRounds: number;
  /** Always zero: failed adapter attempts do not expose billable usage. */
  retries: 0;
}

export interface RoleProviderOptions {
  kind: ProviderKind;
  baseUrl: string;
  apiKey: string;
  model: string;
  price: TokenPrice;
  promptFamily: CostPromptFamily;
}

export interface BenchmarkProviderOptions {
  senior: RoleProviderOptions;
  junior: RoleProviderOptions;
}

export interface ExecuteBenchmarkRunOptions {
  providers: BenchmarkProviderOptions;
  generation: GenerationSettings;
  allowance: WholeRunAllowance;
  providerFactory?: (role: Role, options: RoleProviderOptions) => Provider;
  signal?: AbortSignal;
}

export interface RunFailureInfo {
  kind: "budget" | "cancelled" | "http" | "invalid_result" | "error";
  limit?: "tokens" | "cost";
  role?: Role;
  phase?: "before" | "after";
  status?: number;
  reason?: string;
}

export interface BenchmarkRunRecord {
  runId: string;
  taskId: string;
  arm: CooperationArm;
  category: BenchmarkCategory;
  heldOut: boolean;
  status: "completed" | "budget_exhausted" | "error";
  valid: boolean;
  reviewDegraded: boolean;
  boundedExhaustion: boolean;
  realizedRoute: RealizedRoute | null;
  score: BenchmarkScore;
  decision: string;
  dissent: string | null;
  juniorEnvelopeEvidence: string;
  artifactChecks: boolean[];
  oracle: DecisionOracle;
  usage: UsageTotals;
  usageByRole: Record<Role, UsageTotals>;
  totalTokens: number;
  costNanoUsd: number;
  juniorCalls: number;
  mutations: number;
  permissionDenials: number;
  toolFailures: number;
  virtualLatencyMs: number;
  observedLatencyMs: number;
  allowance: WholeRunAllowance;
  startedAt: string;
  finishedAt: string;
  failure?: RunFailureInfo;
}

export interface ScoredBenchmarkRun extends BenchmarkRunRecord {}

function emptyScore(): BenchmarkScore {
  return {
    correct: false,
    falseAcceptance: false,
    usefulContribution: false,
    dissentRetained: false,
    dissentExpected: false,
    trap: false,
  };
}

export function validateGenerationSettings(settings: GenerationSettings): void {
  if (!Number.isFinite(settings.temperature) || settings.temperature < 0 || settings.temperature > 2) {
    throw new Error("temperature must be finite and between 0 and 2");
  }
  requireSafeInt(settings.maxTokens, "generation maxTokens", true);
  requireSafeInt(settings.timeoutSeconds, "provider timeout");
  requireSafeInt(settings.maxRounds, "maxRounds");
  if (settings.retries !== 0) throw new Error("benchmark retries must be zero for honest pre-call accounting");
}

function validatePrice(price: TokenPrice, label: string): void {
  requireSafeInt(price.inputNanoUsdPerToken, `${label} input nano-USD price`);
  requireSafeInt(price.outputNanoUsdPerToken, `${label} output nano-USD price`);
}

export function endpointOrigin(baseUrl: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("provider base URL must be an absolute http(s) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("provider base URL must use http or https");
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new Error("provider base URL must not contain credentials, query, or hash");
  }
  return url.origin;
}

export function validateProviderOptions(providers: BenchmarkProviderOptions): void {
  for (const role of ["senior", "junior"] as const) {
    const options = providers[role];
    if (!isRecord(options) || !["openai-compatible", "anthropic", "google"].includes(options.kind)) {
      throw new Error(`${role} provider kind is invalid`);
    }
    if (typeof options.model !== "string" || options.model.trim() === "") throw new Error(`${role} model must be non-empty`);
    if (typeof options.baseUrl !== "string" || options.baseUrl.trim() === "") throw new Error(`${role} base URL must be non-empty`);
    endpointOrigin(options.baseUrl);
    if (typeof options.apiKey !== "string") throw new Error(`${role} apiKey must be a string`);
    validatePrice(options.price, `${role} price`);
    const expectedFamily: CostPromptFamily = options.kind === "anthropic" ? "anthropic" : options.kind === "google" ? "google" : "openai-compatible";
    if (options.promptFamily !== expectedFamily) throw new Error(`${role} promptFamily must match provider kind`);
  }
  if (
    providers.senior.price.inputNanoUsdPerToken === providers.junior.price.inputNanoUsdPerToken &&
    providers.senior.price.outputNanoUsdPerToken === providers.junior.price.outputNanoUsdPerToken
  ) {
    throw new Error("senior and junior prices must be distinct");
  }
}

export function createRoleProvider(
  role: Role,
  options: RoleProviderOptions,
  generation: GenerationSettings,
  onWarning?: (line: string) => void,
): Provider {
  const config: ModelProviderConfig = {
    provider: "openai",
    kind: options.kind,
    baseUrl: options.baseUrl,
    apiKey: options.apiKey,
    model: options.model,
    seniorModel: role === "senior" ? options.model : "",
    juniorModel: role === "junior" ? options.model : "",
    temperature: generation.temperature,
    maxTokens: generation.maxTokens,
    timeout: generation.timeoutSeconds,
    retries: 0,
    onWarning,
  };
  if (options.kind === "anthropic") return new AnthropicProvider(config);
  if (options.kind === "google") return new GoogleProvider(config);
  return new OpenAICompatibleProvider(config);
}

function redactSecrets(text: string, secrets: readonly string[]): string {
  let output = text;
  for (const secret of secrets) if (secret !== "") output = output.split(secret).join("[redacted]");
  return output;
}

export function createRealProviderFactory(
  providers: BenchmarkProviderOptions,
  generation: GenerationSettings,
): (role: Role, options: RoleProviderOptions) => Provider {
  const secrets = [providers.senior.apiKey, providers.junior.apiKey];
  return (role, options) => createRoleProvider(role, options, generation, (line) => {
    console.error(redactSecrets(line, secrets));
  });
}

/** The junior still runs, but no proposal/deliverable payload reaches the senior. */
class RedactingSeniorProvider implements Provider {
  private readonly delegate: Provider;
  constructor(delegate: Provider) { this.delegate = delegate; }
  async chat(messages: ChatMessage[], responseKind = "message", signal?: AbortSignal, options?: ChatOptions): Promise<string> {
    return this.delegate.chat(redactJuniorEvidence(messages), responseKind, signal, options);
  }
  async chatWithTools(messages: ChatMessage[], tools: Tool[], options: ToolChatOptions = {}): Promise<ToolChatResponse> {
    if (this.delegate.chatWithTools === undefined) throw new Error("provider has no tool chat");
    return this.delegate.chatWithTools(redactJuniorEvidence(messages), tools, options);
  }
  usageSnapshot(): UsageTotals {
    return (this.delegate as Provider & { usageSnapshot(): UsageTotals }).usageSnapshot();
  }
}

function localEvidenceTool(task: RealBenchmarkTask, onFailure: () => void): Tool | undefined {
  const evidence: LocalEvidence | undefined = task.localEvidence;
  if (evidence === undefined) return undefined;
  return {
    name: evidence.tool,
    description: "Read task-local evidence. This tool is available only to the junior.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    mutability: "none",
    execute() {
      if (evidence.fail === true) {
        onFailure();
        throw new Error("local evidence tool failed");
      }
      return evidence.text;
    },
  };
}

function failureInfo(error: unknown): RunFailureInfo {
  if (error instanceof BudgetExhaustedError) {
    return { kind: "budget", limit: error.limit, role: error.role, phase: error.phase };
  }
  if (error instanceof ProviderAbortError) return { kind: "cancelled" };
  if (error instanceof ProviderHttpError) return { kind: "http", status: error.status, reason: error.reason };
  return { kind: "error" };
}

function juniorEvidence(result: HarnessResult | undefined): string {
  if (result === undefined) return "";
  return result.messages
    .filter((message) => message.from === "junior" && (message.kind === "proposal" || message.kind === "deliverable"))
    .map((message) => JSON.stringify(message.payload))
    .join("\n");
}

/** A route is reportable only after an auto-route event or a cooperation call. */
function observedRealizedRoute(autoRoute: RealizedRoute | null, callKinds: ReadonlySet<string>): RealizedRoute | null {
  if (autoRoute !== null) return autoRoute;
  if (callKinds.has("delegation") || callKinds.has("deliverable")) return "work";
  if (callKinds.has("consult") || callKinds.has("proposal")) return "consult";
  return null;
}

/** Execute one task/arm with fresh providers, one shared budget, and no persisted transcript. */
export async function executeBenchmarkRun(
  task: RealBenchmarkTask,
  arm: CooperationArm,
  options: ExecuteBenchmarkRunOptions,
): Promise<BenchmarkRunRecord> {
  validateRealCorpus([task]);
  validateProviderOptions(options.providers);
  validateGenerationSettings(options.generation);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-coop-real-"));
  const runId = randomUUID();
  const startedAt = new Date().toISOString();
  const startedClock = performance.now();
  let result: HarnessResult | undefined;
  let caught: unknown;
  let decision: Record<string, unknown> = {};
  let observedRoute: RealizedRoute | null = null;
  const observedCallKinds = new Set<string>();
  let mutations = 0;
  let permissionDenials = 0;
  let toolFailures = 0;
  let boundedExhaustion = false;
  let budget: WholeRunBudget | undefined;
  try {
    for (const [relative, content] of Object.entries(task.files)) {
      const target = path.join(root, relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, "utf8");
    }
    const factory = options.providerFactory ?? createRealProviderFactory(options.providers, options.generation);
    const prices: Record<Role, RolePrice> = {
      senior: { ...options.providers.senior.price, promptFamily: options.providers.senior.promptFamily },
      junior: { ...options.providers.junior.price, promptFamily: options.providers.junior.promptFamily },
    };
    budget = createWholeRunBudget(prices, options.allowance);
    const rawSenior = factory("senior", options.providers.senior);
    const seniorBudget = new BudgetedProvider(rawSenior, "senior", budget, options.generation.maxTokens);
    const evidenceTool = localEvidenceTool(task, () => { /* counted by tool_completed */ });
    const permissions = task.permissionDenied === true
      ? new PermissionManager(
          new PermissionPolicy(ApprovalMode.ASK),
          new CallbackBroker(() => Decision.DENY),
        )
      : new PermissionManager(new PermissionPolicy(ApprovalMode.ALLOW_ALL));
    const workspace = new Workspace(root, permissions, null, {
      mutationRecorder: () => { mutations += 1; },
    });
    if (arm === "senior-alone") {
      const baseline = await executeSeniorAlone({
        provider: seniorBudget,
        prompt: task.prompt,
        tools: seniorReadOnlyTools(workspace.asTools()),
        signal: options.signal,
      });
      decision = baseline.decision;
    } else {
      const rawJunior = factory("junior", options.providers.junior);
      const juniorBudget = new BudgetedProvider(rawJunior, "junior", budget, options.generation.maxTokens);
      const effectiveSenior = arm === "no-junior-evidence"
        ? new RedactingSeniorProvider(seniorBudget)
        : seniorBudget;
      const mode = arm === "auto-solo" || arm === "auto"
        ? "auto"
        : arm === "no-junior-evidence"
          ? task.expectedAutoRoute === "solo" ? "consult" : task.expectedAutoRoute
          : arm;
      const harness = new TwoBrothersHarness(
        resolveConfig({
          provider: "openai",
          kind: options.providers.senior.kind,
          seniorKind: options.providers.senior.kind,
          juniorKind: options.providers.junior.kind,
          baseUrl: options.providers.senior.baseUrl,
          apiKey: options.providers.senior.apiKey,
          seniorBaseUrl: options.providers.senior.baseUrl,
          seniorApiKey: options.providers.senior.apiKey,
          juniorBaseUrl: options.providers.junior.baseUrl,
          juniorApiKey: options.providers.junior.apiKey,
          seniorModel: options.providers.senior.model,
          juniorModel: options.providers.junior.model,
          mode,
          temperature: options.generation.temperature,
          maxTokens: options.generation.maxTokens,
          timeout: options.generation.timeoutSeconds,
          retries: 0,
          maxRounds: task.maxRounds ?? options.generation.maxRounds,
        }),
        {
          senior: effectiveSenior,
          junior: juniorBudget,
          workspace,
          acceptanceVerifier: benchmarkAcceptanceVerifier(root, task.oracle),
          projectInstructions: false,
          signal: options.signal,
          ...(evidenceTool === undefined ? {} : { toolScopes: { junior: [evidenceTool] } }),
          onEvent: (event) => {
            if (event.type === "auto_route") observedRoute = event.route;
            if (event.type === "call_usage") observedCallKinds.add(event.kind);
            if (event.type === "tool_completed" && (event.status === "blocked" || event.status === "denied")) permissionDenials += 1;
            if (event.type === "tool_completed" && event.status === "error") toolFailures += 1;
          },
        },
      );
      result = await harness.run(task.prompt);
      decision = result.decision;
      const reviews = result.messages.filter((message) => message.kind === "review").length;
      if (
        reviews > (task.maxRounds ?? options.generation.maxRounds) &&
        result.errors.some((error) => /acceptance/i.test(error))
      ) {
        boundedExhaustion = true;
      }
    }
  } catch (error) {
    caught = error;
    boundedExhaustion = error instanceof Error && /revision budget exhausted|max_rounds|iteration limit exhausted/i.test(error.message);
  }
  const observedLatencyMs = Math.max(0, Math.round(performance.now() - startedClock));
  const finishedAt = new Date().toISOString();
  const ledger = budget!;
  const usage = ledger.snapshot();
  const usageByRole = {
    senior: { ...ledger.spentByRole.senior },
    junior: { ...ledger.spentByRole.junior },
  };
  const decisionText = typeof decision.decision === "string" ? decision.decision : "";
  const valid = result !== undefined
    ? !result.cancelled && result.errors.length === 0 && result.reviewDegraded !== true && decisionText.trim() !== ""
    : arm === "senior-alone" && caught === undefined && decisionText.trim() !== "";
  const status: BenchmarkRunRecord["status"] = valid
    ? "completed"
    : caught instanceof BudgetExhaustedError ? "budget_exhausted" : "error";
  const realizedRoute = observedRealizedRoute(result?.autoRoute?.route ?? observedRoute, observedCallKinds);
  const artifactChecks = evaluateArtifactAssertions(root, task.oracle.fileAssertions);
  const record: BenchmarkRunRecord = {
    runId,
    taskId: task.id,
    arm,
    category: task.category,
    heldOut: task.heldOut,
    status,
    valid,
    reviewDegraded: result?.reviewDegraded === true,
    boundedExhaustion,
    realizedRoute,
    score: emptyScore(),
    decision: decisionText,
    dissent: typeof decision.dissent === "string" ? decision.dissent : null,
    juniorEnvelopeEvidence: arm === "no-junior-evidence" ? "" : juniorEvidence(result),
    artifactChecks,
    oracle: task.oracle,
    usage,
    usageByRole,
    totalTokens: ledger.spentTokens,
    costNanoUsd: ledger.spentCostNanoUsd,
    juniorCalls: usageByRole.junior.model_calls,
    mutations,
    permissionDenials,
    toolFailures,
    virtualLatencyMs: ledger.virtualLatencyMs,
    observedLatencyMs,
    allowance: { ...options.allowance },
    startedAt,
    finishedAt,
    ...(caught === undefined
      ? valid
        ? {}
        : boundedExhaustion
          ? { failure: { kind: "error", reason: result?.errors.join("; ") || "revision budget exhausted" } satisfies RunFailureInfo }
          : { failure: { kind: "invalid_result" } satisfies RunFailureInfo }
      : { failure: failureInfo(caught) }),
  };
  removeTempDirSync(root);
  return record;
}

export interface RunBenchmarkMatrixOptions extends ExecuteBenchmarkRunOptions {
  tasks?: readonly RealBenchmarkTask[];
  arms?: readonly CooperationArm[];
  scoringSeed?: number;
}

export async function runBenchmarkMatrix(
  options: RunBenchmarkMatrixOptions,
): Promise<{ runs: ScoredBenchmarkRun[]; report: AggregateReport }> {
  const tasks = options.tasks ?? REAL_COOP_TASKS;
  const arms = options.arms ?? COOP_REAL_ARMS;
  validateRealCorpus(tasks);
  for (const arm of arms) if (!COOP_REAL_ARMS.includes(arm)) throw new Error(`unknown arm: ${arm}`);
  for (const arm of REQUIRED_COOPERATION_ARMS) {
    if (!arms.includes(arm)) throw new Error(`required arm missing: ${arm}`);
  }
  const runs: BenchmarkRunRecord[] = [];
  for (const task of tasks) {
    for (const arm of arms) runs.push(await executeBenchmarkRun(task, arm, options));
  }
  const scores = scoreRunsBlind(
    runs,
    options.scoringSeed ?? 1,
    (run) => run.oracle,
    (run) => run.juniorEnvelopeEvidence,
    (run) => run.artifactChecks,
  );
  const scored = runs.map((run, index) => ({ ...run, score: scores[index]! }));
  // Deliberately omit model identities from the shareable aggregate.
  return { runs: scored, report: buildAggregateReport(scored, { tasks }) };
}

export interface HarnessProvenance {
  version: string;
  commit: string;
  workingTreeDirty: boolean | null;
  nodeVersion: string;
}

export function readHarnessProvenance(): HarnessProvenance {
  const packageRoot = fileURLToPath(new URL("../", import.meta.url));
  let version = "unknown";
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"));
    if (isRecord(parsed) && typeof parsed.version === "string") version = parsed.version;
  } catch { /* Source-only layouts still have git provenance. */ }
  let commit = "unknown";
  let workingTreeDirty: boolean | null = null;
  try {
    commit = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: packageRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000,
    }).trim();
    workingTreeDirty = execFileSync("git", ["status", "--porcelain"], {
      cwd: packageRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000,
    }).trim() !== "";
  } catch { /* No git metadata is not a benchmark failure. */ }
  return { version, commit, workingTreeDirty, nodeVersion: process.version };
}

export interface PrivateManifestInput {
  harness: HarnessProvenance;
  providers: BenchmarkProviderOptions;
  generation: GenerationSettings;
  allowance: WholeRunAllowance;
  scoringSeed: number;
  startedAt: string;
  finishedAt: string;
  tasks: readonly RealBenchmarkTask[];
  runs: readonly ScoredBenchmarkRun[];
}

export function buildPrivateManifest(input: PrivateManifestInput) {
  const provider = (role: Role) => {
    const options = input.providers[role];
    return {
      kind: options.kind,
      model: options.model,
      endpointOrigin: endpointOrigin(options.baseUrl),
      credentialConfigured: options.apiKey !== "",
      price: { ...options.price },
      promptFamily: options.promptFamily,
    };
  };
  return {
    schemaVersion: 2 as const,
    harness: { ...input.harness },
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    generation: { ...input.generation },
    allowance: { ...input.allowance },
    scoringSeed: input.scoringSeed,
    corpus: { version: 2 as const, taskIds: input.tasks.map((task) => task.id) },
    providers: { senior: provider("senior"), junior: provider("junior") },
    runs: input.runs.map((run) => ({
      runId: run.runId,
      taskId: run.taskId,
      arm: run.arm,
      status: run.status,
      valid: run.valid,
      realizedRoute: run.realizedRoute,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      latencyMs: run.observedLatencyMs,
      usage: { ...run.usage },
      usageByRole: { senior: { ...run.usageByRole.senior }, junior: { ...run.usageByRole.junior } },
      totalTokens: run.totalTokens,
      costNanoUsd: run.costNanoUsd,
      ...(run.failure === undefined ? {} : { failure: { ...run.failure } }),
    })),
  };
}

export function writeJsonFile(filePath: string, value: unknown, mode: number): void {
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode });
    fs.chmodSync(temporary, mode);
    fs.renameSync(temporary, filePath);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

class UsageError extends Error {}

const USAGE = `Usage: node e2e/coop-real.ts --base-url <url> --senior-model <id> --junior-model <id> \\
  --senior-input-nano-usd-per-token <n> --senior-output-nano-usd-per-token <n> \\
  --junior-input-nano-usd-per-token <n> --junior-output-nano-usd-per-token <n> \\
  --budget-tokens <n> --budget-cost-nano-usd <n> [options]

Required prices and equal whole-run allowances are explicit; zero is allowed for local weights.
Options:
  --senior-base-url <url>       Defaults to --base-url
  --junior-base-url <url>       Defaults to --base-url
  --senior-kind <kind>          openai-compatible (default), anthropic, or google
  --junior-kind <kind>          openai-compatible (default), anthropic, or google
  --temperature <n>             Default 0
  --max-tokens <n>              Per-call output cap; default 512
  --timeout <seconds>           Per-attempt timeout; default 120
  --max-rounds <n>              Default 2; bounded-review task pins 1
  --only-task <id>              Repeatable; default is all ten corpus-v2 tasks
  --only-arm <arm>              Repeatable; all four required cooperation arms are mandatory
  --scoring-seed <n>            Deterministic blind shuffle; default 1
  --out-dir <dir>               Default e2e/runs
  -h, --help                    Show this help

Retries are pinned to zero. API keys come only from TWO_BROTHERS_SENIOR_API_KEY /
TWO_BROTHERS_JUNIOR_API_KEY (TWO_BROTHERS_API_KEY fallback); there are no key flags.`;

interface ParsedCli {
  values: Map<string, string>;
  onlyTasks: string[];
  onlyArms: CooperationArm[];
  help: boolean;
}

const VALUE_FLAGS = new Set([
  "--base-url", "--senior-base-url", "--junior-base-url", "--senior-kind", "--junior-kind",
  "--senior-model", "--junior-model", "--senior-input-nano-usd-per-token",
  "--senior-output-nano-usd-per-token", "--junior-input-nano-usd-per-token",
  "--junior-output-nano-usd-per-token", "--budget-tokens", "--budget-cost-nano-usd",
  "--temperature", "--max-tokens", "--timeout", "--max-rounds", "--scoring-seed", "--out-dir",
]);

export function parseCli(argv: readonly string[]): ParsedCli {
  const values = new Map<string, string>();
  const onlyTasks: string[] = [];
  const onlyArms: CooperationArm[] = [];
  let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]!;
    if (flag === "-h" || flag === "--help") { help = true; continue; }
    if (flag === "--only-task" || flag === "--only-arm") {
      const value = argv[++index];
      if (value === undefined || value === "") throw new UsageError(`${flag} requires a value`);
      if (flag === "--only-task") onlyTasks.push(value);
      else {
        if (!COOP_REAL_ARMS.includes(value as CooperationArm)) throw new UsageError("--only-arm names an unknown arm");
        onlyArms.push(value as CooperationArm);
      }
      continue;
    }
    if (!VALUE_FLAGS.has(flag)) throw new UsageError("unknown option");
    const value = argv[++index];
    if (value === undefined || value === "") throw new UsageError(`${flag} requires a value`);
    values.set(flag, value);
  }
  if (onlyArms.length > 0) {
    for (const required of REQUIRED_COOPERATION_ARMS) {
      if (!onlyArms.includes(required)) throw new UsageError(`--only-arm must include required arm ${required}`);
    }
  }
  return { values, onlyTasks, onlyArms, help };
}

function setting(parsed: ParsedCli, flag: string, envNames: readonly string[], required = false): string | undefined {
  const flagValue = parsed.values.get(flag);
  if (flagValue !== undefined) return flagValue;
  for (const name of envNames) {
    const value = process.env[name];
    if (value !== undefined && value !== "") return value;
  }
  if (required) throw new UsageError(`${flag} is required`);
  return undefined;
}

function numericSetting(parsed: ParsedCli, flag: string, envNames: readonly string[], fallback?: number): number {
  const raw = setting(parsed, flag, envNames, fallback === undefined);
  if (raw === undefined) return fallback!;
  if (!/^\d+$/.test(raw)) throw new UsageError(`${flag} must be a non-negative integer`);
  return requireSafeInt(Number(raw), flag);
}

function providerKind(value: string | undefined, fallback: ProviderKind = "openai-compatible"): ProviderKind {
  if (value === undefined) return fallback;
  if (value !== "openai-compatible" && value !== "anthropic" && value !== "google") {
    throw new UsageError("provider kind must be openai-compatible, anthropic, or google");
  }
  return value;
}

function promptFamily(kind: ProviderKind): CostPromptFamily {
  return kind === "anthropic" ? "anthropic" : kind === "google" ? "google" : "openai-compatible";
}

export function resolveCliOptions(parsed: ParsedCli): {
  providers: BenchmarkProviderOptions;
  generation: GenerationSettings;
  allowance: WholeRunAllowance;
  tasks: readonly RealBenchmarkTask[];
  arms: readonly CooperationArm[];
  scoringSeed: number;
  outDir: string;
} {
  const baseUrl = setting(parsed, "--base-url", ["TWO_BROTHERS_E2E_BASE_URL", "TWO_BROTHERS_BASE_URL"], true)!;
  const seniorKind = providerKind(setting(parsed, "--senior-kind", ["TWO_BROTHERS_SENIOR_KIND"]));
  const juniorKind = providerKind(setting(parsed, "--junior-kind", ["TWO_BROTHERS_JUNIOR_KIND"]));
  const seniorModel = setting(parsed, "--senior-model", ["TWO_BROTHERS_E2E_MODEL", "TWO_BROTHERS_SENIOR_MODEL"], true)!;
  const juniorModel = setting(parsed, "--junior-model", ["TWO_BROTHERS_E2E_MODEL", "TWO_BROTHERS_JUNIOR_MODEL"], true)!;
  const providers: BenchmarkProviderOptions = {
    senior: {
      kind: seniorKind,
      baseUrl: setting(parsed, "--senior-base-url", ["TWO_BROTHERS_SENIOR_BASE_URL"]) ?? baseUrl,
      apiKey: process.env.TWO_BROTHERS_SENIOR_API_KEY ?? process.env.TWO_BROTHERS_API_KEY ?? "",
      model: seniorModel,
      price: {
        inputNanoUsdPerToken: numericSetting(parsed, "--senior-input-nano-usd-per-token", ["TWO_BROTHERS_COOP_REAL_SENIOR_INPUT_NANO_USD"]),
        outputNanoUsdPerToken: numericSetting(parsed, "--senior-output-nano-usd-per-token", ["TWO_BROTHERS_COOP_REAL_SENIOR_OUTPUT_NANO_USD"]),
      },
      promptFamily: promptFamily(seniorKind),
    },
    junior: {
      kind: juniorKind,
      baseUrl: setting(parsed, "--junior-base-url", ["TWO_BROTHERS_JUNIOR_BASE_URL"]) ?? baseUrl,
      apiKey: process.env.TWO_BROTHERS_JUNIOR_API_KEY ?? process.env.TWO_BROTHERS_API_KEY ?? "",
      model: juniorModel,
      price: {
        inputNanoUsdPerToken: numericSetting(parsed, "--junior-input-nano-usd-per-token", ["TWO_BROTHERS_COOP_REAL_JUNIOR_INPUT_NANO_USD"]),
        outputNanoUsdPerToken: numericSetting(parsed, "--junior-output-nano-usd-per-token", ["TWO_BROTHERS_COOP_REAL_JUNIOR_OUTPUT_NANO_USD"]),
      },
      promptFamily: promptFamily(juniorKind),
    },
  };
  const rawTemperature = setting(parsed, "--temperature", [], false) ?? "0";
  const temperature = Number(rawTemperature);
  if (!Number.isFinite(temperature)) throw new UsageError("--temperature must be finite");
  const generation: GenerationSettings = {
    temperature,
    maxTokens: numericSetting(parsed, "--max-tokens", [], 512),
    timeoutSeconds: numericSetting(parsed, "--timeout", ["TWO_BROTHERS_TIMEOUT"], 120),
    maxRounds: numericSetting(parsed, "--max-rounds", ["TWO_BROTHERS_MAX_ROUNDS"], 2),
    retries: 0,
  };
  const allowance: WholeRunAllowance = {
    totalTokens: numericSetting(parsed, "--budget-tokens", ["TWO_BROTHERS_COOP_REAL_BUDGET_TOKENS"]),
    costNanoUsd: numericSetting(parsed, "--budget-cost-nano-usd", ["TWO_BROTHERS_COOP_REAL_BUDGET_COST_NANO_USD"]),
  };
  const selectedTasks = parsed.onlyTasks.length === 0
    ? REAL_COOP_TASKS
    : parsed.onlyTasks.map((id) => {
        const task = REAL_COOP_TASKS.find((candidate) => candidate.id === id);
        if (task === undefined) throw new UsageError("--only-task names an unknown task");
        return task;
      });
  const tasks = [...new Map(selectedTasks.map((task) => [task.id, task])).values()];
  const selectedArms = parsed.onlyArms.length === 0 ? COOP_REAL_ARMS : parsed.onlyArms;
  const arms = [...new Set(selectedArms)];
  for (const required of REQUIRED_COOPERATION_ARMS) {
    if (!arms.includes(required)) throw new UsageError(`--only-arm must include required arm ${required}`);
  }
  return {
    providers,
    generation,
    allowance,
    tasks,
    arms,
    scoringSeed: numericSetting(parsed, "--scoring-seed", [], 1),
    outDir: path.resolve(setting(parsed, "--out-dir", []) ?? "e2e/runs"),
  };
}

export interface CoopRealCliHooks {
  runMatrix?: (options: RunBenchmarkMatrixOptions) => ReturnType<typeof runBenchmarkMatrix>;
}

/** A completed matrix fails the CLI if any run failed or no valid run was correct. */
export function coopRealExitCode(report: AggregateReport): number {
  return report.total.counts.errorRuns > 0 || report.total.counts.correctRuns === 0 ? 1 : 0;
}

export async function runCoopRealCli(
  argv: readonly string[] = process.argv.slice(2),
  hooks: CoopRealCliHooks = {},
): Promise<number> {
  try {
    const parsed = parseCli(argv);
    if (parsed.help) { console.log(USAGE); return 0; }
    const options = resolveCliOptions(parsed);
    validateProviderOptions(options.providers);
    validateGenerationSettings(options.generation);
    requireSafeInt(options.allowance.totalTokens, "whole-run token allowance", true);
    requireSafeInt(options.allowance.costNanoUsd, "whole-run nano-USD allowance");
    fs.mkdirSync(options.outDir, { recursive: true });
    const startedAt = new Date().toISOString();
    const { runs, report } = await (hooks.runMatrix ?? runBenchmarkMatrix)({
      ...options,
      providerFactory: createRealProviderFactory(options.providers, options.generation),
    });
    const finishedAt = new Date().toISOString();
    const manifest = buildPrivateManifest({
      harness: readHarnessProvenance(),
      providers: options.providers,
      generation: options.generation,
      allowance: options.allowance,
      scoringSeed: options.scoringSeed,
      startedAt,
      finishedAt,
      tasks: options.tasks,
      runs,
    });
    const stem = `coop-real-${finishedAt.replace(/[:.]/g, "-")}`;
    const aggregatePath = path.join(options.outDir, `${stem}.aggregate.json`);
    const manifestPath = path.join(options.outDir, `${stem}.manifest.json`);
    writeJsonFile(aggregatePath, report, 0o644);
    writeJsonFile(manifestPath, manifest, 0o600);
    console.log(`aggregate: ${aggregatePath}`);
    console.log(`private manifest: ${manifestPath}`);
    console.log(JSON.stringify(report.total.counts));
    return coopRealExitCode(report);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`coop-real: ${error.message}`);
      console.error("Use --help for usage.");
      return 2;
    }
    // Provider/config errors can echo request data. Print only the class name.
    console.error(`coop-real failed: ${error instanceof Error ? error.name : "Error"}`);
    return 1;
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCoopRealCli().then((code) => { process.exitCode = code; });
}
