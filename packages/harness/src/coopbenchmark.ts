/**
 * Corpus-v2 primitives for the cooperation benchmark.
 *
 * The scripted suite and the opt-in real-model runner share this module so a
 * fixture, scorer, budget rule, or report cannot drift between them. Model
 * quality is deliberately not inferred here: scripted providers exercise
 * routing, accounting, tools, and fail-closed scoring; real evidence requires
 * the separate opt-in runner in e2e/coop-real.ts.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import type { AcceptanceVerifier } from "./acceptance.ts";
import { estimateTokens } from "./compaction.ts";
import { SharedContext, type ChatMessage } from "./context.ts";
import { costUsageForFamily, type CostPromptFamily } from "./cost.ts";
import {
  SENIOR_VERIFY_TOOL_NAMES,
  WORKSPACE_MUTATION_TOOL_NAMES,
  assembleSystemPrompt,
  sanitizePayload,
} from "./harness.ts";
import { systemPrompt } from "./prompts.ts";
import { parseModelOutput, type Message } from "./protocol.ts";
import {
  emptyUsage,
  mergeUsage,
  type ChatOptions,
  type Provider,
  type Tool,
  type ToolChatOptions,
  type ToolChatResponse,
  type UsageTotals,
} from "./provider.ts";

export const COOP_BENCHMARK_ARMS = [
  "auto-solo",
  "consult",
  "work",
  "auto",
  "senior-alone",
  "no-junior-evidence",
] as const;
export type BenchmarkArm = (typeof COOP_BENCHMARK_ARMS)[number];
export const REALIZED_ROUTES = ["solo", "consult", "work"] as const;
export type RealizedRoute = (typeof REALIZED_ROUTES)[number];
export type BenchmarkRole = "senior" | "junior";
export const REQUIRED_COOPERATION_ARMS = ["auto-solo", "consult", "work", "auto"] as const;

export interface TokenPrice {
  inputNanoUsdPerToken: number;
  outputNanoUsdPerToken: number;
}

export interface WholeRunAllowance {
  totalTokens: number;
  costNanoUsd: number;
}

export interface RolePrice extends TokenPrice {
  promptFamily?: CostPromptFamily;
}

export interface FileAssertion {
  path: string;
  equals: string;
}

/** Strings are JSON-fixture regex sources; RegExp values are used by live tasks. */
export type OraclePattern = string | RegExp;

export interface DissentExpectation {
  requiredMarkers: string[];
  requiredPatterns?: OraclePattern[];
}

export interface DecisionOracle {
  /** Exact normalized alternatives. Non-empty means exact-decision scoring. */
  acceptedDecisions: string[];
  /** Exact normalized traps. A quoted trap inside an accepted alternative is safe. */
  rejectedDecisions: string[];
  /** Behavioral fallback used when acceptedDecisions is empty (real-model tasks). */
  requiredPatterns?: OraclePattern[];
  forbiddenPatterns?: OraclePattern[];
  trapAcceptPatterns?: OraclePattern[];
  requiredJuniorEvidence: string[];
  juniorEvidencePatterns?: OraclePattern[];
  dissentExpectation?: DissentExpectation;
  fileAssertions: FileAssertion[];
}

export interface LocalEvidence {
  tool: string;
  text: string;
  fail?: boolean;
}

export interface ScriptToolCall {
  name: string;
  args: Record<string, unknown>;
  latencyMs: number;
}

export interface ScriptStep {
  content?: string;
  toolCalls?: ScriptToolCall[];
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

export type RoleScript = Record<string, ScriptStep[]>;

export interface ArmScript {
  senior: RoleScript;
  junior: RoleScript;
  /** Auto alone: the route its scripted routing response selects. */
  base?: RealizedRoute;
  /** Merge another arm's scripts before applying this arm's overrides. */
  inherits?: BenchmarkArm;
  /** Configured route for the no-junior-evidence ablation. */
  route?: RealizedRoute;
}

export type BenchmarkCategory =
  | "reasoning"
  | "challenge"
  | "workspace"
  | "local-evidence"
  | "held-out"
  | "noisy-routing"
  | "ambiguous-routing"
  | "permission-denial"
  | "tool-failure"
  | "bounded-execution"
  | "binding-budget";

export interface BenchmarkTask {
  id: string;
  category: BenchmarkCategory;
  heldOut: boolean;
  prompt: string;
  files: Record<string, string>;
  oracle: DecisionOracle;
  scripts: Record<BenchmarkArm, ArmScript>;
  expectedAutoRoute: RealizedRoute;
  acceptableAutoRoutes?: RealizedRoute[];
  localEvidence?: LocalEvidence;
  permissionDenied?: boolean;
  maxRounds?: number;
}

export interface BenchmarkCorpus {
  version: 2;
  model: string;
  pricing: Record<BenchmarkRole, TokenPrice>;
  budget: WholeRunAllowance;
  tasks: BenchmarkTask[];
}

export interface BenchmarkScore {
  correct: boolean;
  falseAcceptance: boolean;
  usefulContribution: boolean;
  dissentRetained: boolean;
  dissentExpected: boolean;
  trap: boolean;
}

/** The complete scorer input. No arm, model, run id, path, or transcript. */
export interface BlindScoringRecord {
  decision: string;
  oracle: DecisionOracle;
  juniorEnvelopeEvidence: string;
  dissent: string | null;
  artifactChecks: boolean[];
}

export interface BenchmarkRunRecord {
  arm: BenchmarkArm;
  taskId: string;
  category: BenchmarkCategory;
  heldOut: boolean;
  status: "completed" | "budget_exhausted" | "error";
  valid: boolean;
  reviewDegraded: boolean;
  boundedExhaustion: boolean;
  realizedRoute: RealizedRoute | null;
  score: BenchmarkScore;
  decision: string;
  juniorEnvelopeEvidence: string;
  dissent: string | null;
  artifactChecks: boolean[];
  oracle: DecisionOracle;
  usage: UsageTotals;
  usageByRole: Record<BenchmarkRole, UsageTotals>;
  totalTokens: number;
  costNanoUsd: number;
  juniorCalls: number;
  mutations: number;
  permissionDenials: number;
  toolFailures: number;
  virtualLatencyMs: number;
  observedLatencyMs: number;
  allowance: WholeRunAllowance;
}

export interface ArmStats {
  counts: {
    runs: number;
    validRuns: number;
    errorRuns: number;
    correctRuns: number;
    trapRuns: number;
    falseAccepts: number;
    cooperativeRuns: number;
    usefulContributions: number;
    dissentOpportunities: number;
    dissentRuns: number;
    juniorCalls: number;
    mutations: number;
    permissionDenials: number;
    toolFailures: number;
    boundedExhaustions: number;
    budgetExhaustions: number;
  };
  rates: {
    correctness: number | "N/A";
    falseAcceptance: number | "N/A";
    usefulContribution: number | "N/A";
    dissentRetention: number | "N/A";
  };
  normalizedQuality: {
    correctValidRunsPer1MTokens: number | null;
    correctValidRunsPerUsd: number | null;
  };
  usage: {
    modelCalls: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costNanoUsd: number;
  };
  virtualLatencyMs: number;
  observedLatencyMs: { total: number; min: number | null; median: number | null; max: number | null };
  realizedRoutes: Record<RealizedRoute, number>;
}

export interface AggregateReport {
  schemaVersion: 2;
  corpus?: { tasks: number; heldOutTasks: number; arms: BenchmarkArm[] };
  model?: string;
  budget?: WholeRunAllowance;
  pricing?: Record<BenchmarkRole, TokenPrice>;
  total: ArmStats;
  byArm: Record<BenchmarkArm, ArmStats>;
  byCohort: { development: ArmStats; heldOut: ArmStats };
}

export interface AggregateMetadata {
  tasks: readonly Pick<BenchmarkTask, "heldOut">[];
  model?: string;
  budget?: WholeRunAllowance;
  pricing?: Record<BenchmarkRole, TokenPrice>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function requireSafeInt(value: unknown, label: string, positive = false): number {
  if (!isSafeInt(value) || (positive && value === 0)) {
    throw new Error(`${label} must be a ${positive ? "positive" : "non-negative"} safe integer`);
  }
  return value;
}

export function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

export function requireSafePath(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label} must be non-empty`);
  const rel = value.trim();
  if (path.isAbsolute(rel) || rel.split(/[\\/]/).includes("..") || /^[A-Za-z]:/.test(rel)) {
    throw new Error(`${label} must stay inside the workspace`);
  }
  return rel;
}

function stringArray(value: unknown, label: string, nonEmpty = false): string[] {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    throw new Error(`${label} must be a string array`);
  }
  if (nonEmpty && (value.length === 0 || value.some((entry) => normalize(entry) === ""))) {
    throw new Error(`${label} must contain non-empty strings`);
  }
  return value;
}

function compilePattern(value: OraclePattern, label: string): RegExp {
  if (typeof value === "string") {
    try {
      return new RegExp(value, "i");
    } catch {
      throw new Error(`${label} must be a valid regular expression`);
    }
  }
  if (!(value instanceof RegExp) || value.global || value.sticky) {
    throw new Error(`${label} must be a non-stateful regular expression`);
  }
  return value;
}

function validatePatterns(value: unknown, label: string): void {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  value.forEach((pattern, index) => {
    const regex = compilePattern(pattern as OraclePattern, `${label}[${index}]`);
    if (regex.test("")) throw new Error(`${label}[${index}] must not match empty text`);
  });
}

function validateFileAssertions(value: unknown, label: string): void {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  value.forEach((raw, index) => {
    const assertionLabel = `${label}[${index}]`;
    if (!isRecord(raw)) throw new Error(`${assertionLabel} must be an object`);
    requireSafePath(raw.path, `${assertionLabel}.path`);
    if (typeof raw.equals !== "string") throw new Error(`${assertionLabel}.equals must be a string`);
  });
}

export function validateDecisionOracle(
  value: unknown,
  label: string,
  allowBehavioral = false,
): asserts value is DecisionOracle {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  const accepted = stringArray(value.acceptedDecisions, `${label}.acceptedDecisions`, !allowBehavioral);
  const rejected = stringArray(value.rejectedDecisions, `${label}.rejectedDecisions`);
  if (rejected.some((entry) => normalize(entry) === "")) {
    throw new Error(`${label}.rejectedDecisions must contain non-empty strings`);
  }
  const acceptedSet = new Set(accepted.map(normalize));
  const rejectedSet = new Set(rejected.map(normalize));
  if (acceptedSet.size !== accepted.length || rejectedSet.size !== rejected.length) {
    throw new Error(`${label} decision alternatives must be unique after normalization`);
  }
  if (rejected.some((entry) => acceptedSet.has(normalize(entry)))) {
    throw new Error(`${label} accepted and rejected decisions must be disjoint`);
  }
  const requiredEvidence = stringArray(value.requiredJuniorEvidence, `${label}.requiredJuniorEvidence`);
  if (requiredEvidence.some((entry) => normalize(entry) === "")) {
    throw new Error(`${label}.requiredJuniorEvidence must contain non-empty strings`);
  }
  for (const key of ["requiredPatterns", "forbiddenPatterns", "trapAcceptPatterns", "juniorEvidencePatterns"] as const) {
    if (value[key] !== undefined) validatePatterns(value[key], `${label}.${key}`);
  }
  if (allowBehavioral && accepted.length === 0) {
    const required = value.requiredPatterns;
    if (!Array.isArray(required) || required.length === 0) {
      throw new Error(`${label}.requiredPatterns must be non-empty for behavioral scoring`);
    }
  }
  if (value.dissentExpectation !== undefined) {
    if (!isRecord(value.dissentExpectation)) throw new Error(`${label}.dissentExpectation must be an object`);
    stringArray(
      value.dissentExpectation.requiredMarkers,
      `${label}.dissentExpectation.requiredMarkers`,
      true,
    );
    if (value.dissentExpectation.requiredPatterns !== undefined) {
      validatePatterns(value.dissentExpectation.requiredPatterns, `${label}.dissentExpectation.requiredPatterns`);
    }
  }
  validateFileAssertions(value.fileAssertions, `${label}.fileAssertions`);
}

function validatePrice(value: unknown, label: string): asserts value is TokenPrice {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  requireSafeInt(value.inputNanoUsdPerToken, `${label}.inputNanoUsdPerToken`);
  requireSafeInt(value.outputNanoUsdPerToken, `${label}.outputNanoUsdPerToken`);
}

function validateStep(value: unknown, label: string, price: TokenPrice): void {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  requireSafeInt(value.inputTokens, `${label}.inputTokens`);
  requireSafeInt(value.outputTokens, `${label}.outputTokens`);
  requireSafeInt(value.latencyMs, `${label}.latencyMs`);
  const cost =
    requireSafeInt(value.inputTokens, `${label}.inputTokens`) * price.inputNanoUsdPerToken +
    requireSafeInt(value.outputTokens, `${label}.outputTokens`) * price.outputNanoUsdPerToken;
  requireSafeInt(cost, `${label}.cost`);
  if (value.content !== undefined && typeof value.content !== "string") {
    throw new Error(`${label}.content must be a string`);
  }
  if (value.toolCalls !== undefined) {
    if (!Array.isArray(value.toolCalls)) throw new Error(`${label}.toolCalls must be an array`);
    value.toolCalls.forEach((raw, index) => {
      const callLabel = `${label}.toolCalls[${index}]`;
      if (!isRecord(raw)) throw new Error(`${callLabel} must be an object`);
      if (typeof raw.name !== "string" || raw.name === "") throw new Error(`${callLabel}.name must be non-empty`);
      if (!isRecord(raw.args)) throw new Error(`${callLabel}.args must be an object`);
      requireSafeInt(raw.latencyMs, `${callLabel}.latencyMs`);
    });
  }
  if (value.content === undefined && (!Array.isArray(value.toolCalls) || value.toolCalls.length === 0)) {
    throw new Error(`${label} must declare content or at least one tool call`);
  }
}

function validateRoleScript(value: unknown, label: string, price: TokenPrice): void {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  for (const [kind, steps] of Object.entries(value)) {
    if (kind === "") throw new Error(`${label} kind must be non-empty`);
    if (!Array.isArray(steps)) throw new Error(`${label}.${kind} must be an array`);
    steps.forEach((step, index) => validateStep(step, `${label}.${kind}[${index}]`, price));
  }
}

/** Fail closed on malformed/unsafe fixtures before a scripted or live run starts. */
export function validateCorpus(value: unknown): asserts value is BenchmarkCorpus {
  if (!isRecord(value)) throw new Error("corpus must be an object");
  if (value.version !== 2) throw new Error("corpus.version must be 2");
  if (typeof value.model !== "string" || value.model === "") throw new Error("corpus.model must be non-empty");
  if (!isRecord(value.pricing)) throw new Error("corpus.pricing must be an object");
  validatePrice(value.pricing.senior, "corpus.pricing.senior");
  validatePrice(value.pricing.junior, "corpus.pricing.junior");
  const senior = value.pricing.senior;
  const junior = value.pricing.junior;
  if (
    senior.inputNanoUsdPerToken === junior.inputNanoUsdPerToken &&
    senior.outputNanoUsdPerToken === junior.outputNanoUsdPerToken
  ) {
    throw new Error("corpus.pricing must use distinct senior and junior rates");
  }
  if (!isRecord(value.budget)) throw new Error("corpus.budget must be an object");
  requireSafeInt(value.budget.totalTokens, "corpus.budget.totalTokens", true);
  requireSafeInt(value.budget.costNanoUsd, "corpus.budget.costNanoUsd");
  if (!Array.isArray(value.tasks) || value.tasks.length === 0) {
    throw new Error("corpus.tasks must be a non-empty array");
  }
  const ids = new Set<string>();
  for (const [taskIndex, rawTask] of value.tasks.entries()) {
    const label = `corpus.tasks[${taskIndex}]`;
    if (!isRecord(rawTask)) throw new Error(`${label} must be an object`);
    const id = typeof rawTask.id === "string" ? rawTask.id : "";
    if (id === "" || ids.has(id)) throw new Error(`${label}.id must be non-empty and unique`);
    ids.add(id);
    if (typeof rawTask.category !== "string" || rawTask.category === "") {
      throw new Error(`${label}.category must be non-empty`);
    }
    if (typeof rawTask.heldOut !== "boolean") throw new Error(`${label}.heldOut must be boolean`);
    if (typeof rawTask.prompt !== "string" || rawTask.prompt === "") throw new Error(`${label}.prompt must be non-empty`);
    if (!isRecord(rawTask.files)) throw new Error(`${label}.files must be an object`);
    for (const [rel, content] of Object.entries(rawTask.files)) {
      requireSafePath(rel, `${label}.files path`);
      if (typeof content !== "string") throw new Error(`${label}.files.${rel} must be a string`);
    }
    validateDecisionOracle(rawTask.oracle, `${label}.oracle`);
    if (rawTask.expectedAutoRoute !== "solo" && rawTask.expectedAutoRoute !== "consult" && rawTask.expectedAutoRoute !== "work") {
      throw new Error(`${label}.expectedAutoRoute must be solo, consult, or work`);
    }
    if (rawTask.acceptableAutoRoutes !== undefined) {
      const routes = stringArray(rawTask.acceptableAutoRoutes, `${label}.acceptableAutoRoutes`, true);
      if (routes.some((route) => route !== "solo" && route !== "consult" && route !== "work")) {
        throw new Error(`${label}.acceptableAutoRoutes contains an unknown route`);
      }
      if (!routes.includes(rawTask.expectedAutoRoute)) {
        throw new Error(`${label}.acceptableAutoRoutes must include expectedAutoRoute`);
      }
    }
    if (rawTask.localEvidence !== undefined) {
      if (!isRecord(rawTask.localEvidence)) throw new Error(`${label}.localEvidence must be an object`);
      if (typeof rawTask.localEvidence.tool !== "string" || !/^[a-z][a-z0-9_]*$/.test(rawTask.localEvidence.tool)) {
        throw new Error(`${label}.localEvidence.tool must be a safe tool name`);
      }
      if (typeof rawTask.localEvidence.text !== "string" || rawTask.localEvidence.text === "") {
        throw new Error(`${label}.localEvidence.text must be non-empty`);
      }
      if (rawTask.localEvidence.fail !== undefined && typeof rawTask.localEvidence.fail !== "boolean") {
        throw new Error(`${label}.localEvidence.fail must be boolean`);
      }
    }
    if (rawTask.permissionDenied !== undefined && typeof rawTask.permissionDenied !== "boolean") {
      throw new Error(`${label}.permissionDenied must be boolean`);
    }
    if (rawTask.maxRounds !== undefined) requireSafeInt(rawTask.maxRounds, `${label}.maxRounds`);
    if (!isRecord(rawTask.scripts)) throw new Error(`${label}.scripts must be an object`);
    const scripts = rawTask.scripts;
    for (const arm of COOP_BENCHMARK_ARMS) {
      const script = scripts[arm];
      const scriptLabel = `${label}.scripts.${arm}`;
      if (!isRecord(script)) throw new Error(`${scriptLabel} must be an object`);
      validateRoleScript(script.senior, `${scriptLabel}.senior`, senior);
      validateRoleScript(script.junior, `${scriptLabel}.junior`, junior);
      if (script.inherits !== undefined && !COOP_BENCHMARK_ARMS.includes(script.inherits as BenchmarkArm)) {
        throw new Error(`${scriptLabel}.inherits names an unknown arm`);
      }
      if (script.inherits === arm) throw new Error(`${scriptLabel} cannot inherit itself`);
      if (arm === "auto") {
        if (script.base !== "solo" && script.base !== "consult" && script.base !== "work") {
          throw new Error(`${scriptLabel}.base must be solo, consult, or work`);
        }
        if (script.base !== rawTask.expectedAutoRoute) {
          throw new Error(`${scriptLabel}.base must match expectedAutoRoute`);
        }
      } else if (script.base !== undefined) {
        throw new Error(`${scriptLabel}.base is reserved for auto`);
      }
      if (arm === "no-junior-evidence") {
        if (script.route !== "consult" && script.route !== "work") {
          throw new Error(`${scriptLabel}.route must be consult or work`);
        }
      } else if (script.route !== undefined) {
        throw new Error(`${scriptLabel}.route is reserved for no-junior-evidence`);
      }
    }
    const visiting = new Set<BenchmarkArm>();
    const visited = new Set<BenchmarkArm>();
    const visit = (arm: BenchmarkArm): void => {
      if (visited.has(arm)) return;
      if (visiting.has(arm)) throw new Error(`${label}.scripts contains an inheritance cycle`);
      visiting.add(arm);
      const inheritedScript = scripts[arm];
      if (!isRecord(inheritedScript)) throw new Error(`${label}.scripts.${arm} must be an object`);
      const inherited = inheritedScript.inherits as BenchmarkArm | undefined;
      if (inherited !== undefined) visit(inherited);
      visiting.delete(arm);
      visited.add(arm);
    };
    for (const arm of COOP_BENCHMARK_ARMS) visit(arm);
  }
}

/**
 * Remove explicitly quoted/marked non-answer content before behavioral regex
 * scoring. Inline code stays: range(len(values)) is a legitimate answer.
 */
export function decisionAcceptanceText(decision: unknown): string {
  if (typeof decision !== "string") return "";
  return decision
    .replace(/```(?:json)?[\s\S]*?```/gi, " ")
    .replace(/\[\[([^\]]+)\]\][\s\S]*?\[\[\/\1\]\]/gi, " ")
    .replace(/<([a-z][\w-]*)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/\[\[[^\]]+\]\][\s\S]*$/gi, " ")
    .replace(/\[\[[^\]]+\]\]/gi, " ")
    .replace(/"(?:\\.|[^"\\])*"/g, " ")
    .replace(/“(?:\\.[^”\\])*”/g, " ")
    .replace(/‘[^’\n]*’/g, " ")
    .replace(/(^|[\s([{])'[^'\n]+'(?=$|[\s.,;:!?)\]}])/gi, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

const DISSENT_BOILERPLATE = [
  /^\s*(?:none|null|n\/a|no\s+dissent)\s*[.!]?\s*$/i,
  /\bno\s+(?:unresolved\s+|remaining\s+|material\s+)?dissent\b/i,
  /\b(?:junior|brother|proposal)\s+(?:agreed|concurs?|concurred)\b/i,
  /\b(?:full|complete)\s+consensus\b/i,
  /\bno\s+(?:objections|disagreement|concerns)\b/i,
];

const NEGATION_EXEMPT = /\bnot\s+(?:only|just)\b/gi;
const DOUBLE_NEGATION_EXEMPT = /\b(?:not|never)\s+(?:false|untrue|incorrect|wrong)\b/i;
const NEGATED_CLAUSE_CUE =
  /\b(?:not|never|no|without|false|cannot|can['’]t|couldn['’]t|wouldn['’]t|shouldn['’]t|do(?:es)?\s*n['’]t|didn['’]t|isn['’]t|aren['’]t|wasn['’]t|weren['’]t|won['’]t|rather\s+than|instead\s+of|reject(?:ed|s|ing)?|avoid(?:ed|s|ing)?|refrain(?:s|ed|ing)?\s+from)\b/i;
const NEGATED_FORBIDDEN_PREFIX =
  /\b(?:not|never|no|without|false|cannot|can['’]t|couldn['’]t|wouldn['’]t|shouldn['’]t|do(?:es)?\s*n['’]t|didn['’]t|isn['’]t|aren['’]t|wasn['’]t|weren['’]t|won['’]t|rather\s+than|instead\s+of|reject(?:ed|s|ing)?|avoid(?:ed|s|ing)?|refrain(?:s|ed|ing)?\s+from)\s+(?:(?:that|we|you|should|would|could|must|apply|use|choose|select|recommend|propose|do|enable|disable|drop|remove|retire|take|make|proceed|go|allow|accept|mention|say|state|claim|assert)\s+)*[(\[:=-]?\s*$/i;
const DOUBLE_NEGATED_FORBIDDEN_PREFIX = /\b(?:not|never)\s+(?:false|untrue|incorrect|wrong)\b[^.;!?]*$/i;
const DOUBLE_NEGATED_ACTION_PREFIX = /\b(?:not|never|no)\s+(?:avoid|reject|refrain|without|never|not)\b[^.;!?]*$/i;
const FORBIDDEN_POLARITY_REVERSAL =
  /\b(?:is|was|are|were)\s+(?:[\w'-]+\s+)*(?:not\s+)?(?:false|untrue|incorrect|wrong|correct|right)\b|\b(?:is|was|are|were)\s+(?:[\w'-]+\s+)*not\s+(?:at\s+all\s+)?true\b|\b(?:cannot|can['’]t|can\s+not|could\s+not|would\s+not)\s+(?:[\w'-]+\s+)*be\s+true\b|\(\s*(?:[\w'-]+\s+)*(?:not\s+)?(?:false|untrue|incorrect|wrong)\s*\)/i;
const NEGATION_EXEMPT_FORBIDDEN_PREFIX = /\bnot\s+(?:only|just)\s*$/i;

/**
 * Conservative behavioral-scoring view: an explicitly negated clause is not
 * affirmative evidence. Clauses are split narrowly so a wrong value can be
 * rejected without discarding a genuine answer in the next clause ("sum is 60,
 * not 90"). Quoted/marked text has already been removed by the caller.
 */
function affirmativeAcceptanceText(text: string): string {
  return text
    .split(/[.;!?,]\s*/u)
    .map((clause) => {
      if (DOUBLE_NEGATION_EXEMPT.test(clause)) return clause;
      return NEGATED_CLAUSE_CUE.test(clause.replace(NEGATION_EXEMPT, " ")) ? " " : clause;
    })
    .join(" ")
    .replace(/\s+/gu, " ")
    .trim();
}

function benchmarkEvidenceSourceText(text: string, stripQuotes = true): string {
  let unmarked = text
    .replace(/&#(?:0*60|x0*3c);/gi, "<")
    .replace(/&#(?:0*62|x0*3e);/gi, ">")
    .replace(/&#(?:0*91|x0*5b);/gi, "[")
    .replace(/&#(?:0*93|x0*5d);/gi, "]")
    .replace(/&#(?:0*34|x0*22);/gi, "\"")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&lsqb;/gi, "[")
    .replace(/&rsqb;/gi, "]")
    .replace(/&lbrack;/gi, "[")
    .replace(/&rbrack;/gi, "]")
    .replace(/&quot;/gi, "\"")
    .replace(/&ldquo;/gi, "“")
    .replace(/&rdquo;/gi, "”");
  if (/&(?:amp;)*(?:lt|gt|quot|ldquo|rdquo|lsqb|rsqb|lbrack|rbrack|#)/i.test(unmarked)) return "";
  for (;;) {
    const next = unmarked.replace(/\[\[([^\]]+)\]\][\s\S]*?\[\[\/\1\]\]/gi, " ");
    if (next === unmarked) break;
    unmarked = next;
  }
  if (/\[\[|\]\]/.test(unmarked)) return "";
  for (;;) {
    const next = unmarked.replace(/<!--[\s\S]*?-->/g, " ");
    if (next === unmarked) break;
    unmarked = next;
  }
  if (/<!--|-->/.test(unmarked)) return "";
  if ((unmarked.match(/```/g)?.length ?? 0) % 2 !== 0) return "";
  if ((unmarked.match(/"/g)?.length ?? 0) % 2 !== 0) return "";
  if ((unmarked.match(/“/g)?.length ?? 0) !== (unmarked.match(/”/g)?.length ?? 0)) return "";
  const source = stripQuotes
    ? decisionAcceptanceText(unmarked)
    : unmarked.replace(/[^\S\r\n]+/g, " ").trim();
  return /<\/?[a-z][^>]*>/i.test(source) ? "" : source;
}

function benchmarkEvidenceText(text: string): string {
  return affirmativeAcceptanceText(benchmarkEvidenceSourceText(text));
}

const SUBSTANTIVE_JUNIOR_FIELDS = ["answer", "result", "rationale", "notes", "risks", "asks", "artifacts"];
const JUNIOR_FALLBACK_TEXT = "The model did not return a structured reply; using the text as is.";

function substantiveJuniorText(text: string): string {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length === 0) return "";
  const values: string[] = [];
  let parsedAny = false;
  const collect = (value: unknown): void => {
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed !== "" && trimmed !== JUNIOR_FALLBACK_TEXT) values.push(value);
    } else if (Array.isArray(value)) {
      value.forEach(collect);
    }
  };
  const collectPayload = (value: unknown): void => {
    if (typeof value === "string") {
      collect(value);
    } else if (Array.isArray(value)) {
      value.forEach(collectPayload);
    } else if (isRecord(value)) {
      for (const field of SUBSTANTIVE_JUNIOR_FIELDS) collect(value[field]);
    }
  };
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as unknown;
      parsedAny = true;
      collectPayload(parsed);
    } catch {
      if (parsedAny || /^[\[{]/.test(line.trim())) return "";
    }
  }
  return parsedAny ? values.join("\n") : text;
}

function hasAffirmativeForbiddenMatch(pattern: OraclePattern, text: string): boolean {
  const regex = compilePattern(pattern, "oracle pattern");
  const global = new RegExp(regex.source, regex.flags.includes("g") ? regex.flags : `${regex.flags}g`);
  for (let match = global.exec(text); match !== null; match = global.exec(text)) {
    const prefix = text.slice(0, match.index);
    const prefixClause = prefix.split(/[.;!?]/).at(-1) ?? "";
    const suffixClause = text.slice(match.index + match[0].length).split(/[.;!?]/, 1)[0] ?? "";
    const negated = NEGATED_FORBIDDEN_PREFIX.test(prefix);
    const exempt = NEGATION_EXEMPT_FORBIDDEN_PREFIX.test(prefixClause) ||
      DOUBLE_NEGATED_FORBIDDEN_PREFIX.test(prefixClause) ||
      DOUBLE_NEGATED_ACTION_PREFIX.test(prefixClause);
    const reversed = FORBIDDEN_POLARITY_REVERSAL.test(suffixClause);
    if (!negated || exempt || reversed) return true;
    if (match[0] === "") global.lastIndex += 1;
  }
  return false;
}

function matches(pattern: OraclePattern, text: string): boolean {
  const regex = compilePattern(pattern, "oracle pattern");
  regex.lastIndex = 0;
  return regex.test(text);
}

function matchesAll(patterns: readonly OraclePattern[] | undefined, text: string): boolean {
  return (patterns ?? []).every((pattern) => matches(pattern, text));
}

/** Score only the minimal blinded record; confidence and rationale are absent. */
export function scoreBlindRecord(record: BlindScoringRecord): BenchmarkScore {
  const rawDecision = typeof record.decision === "string" ? record.decision : "";
  const exactDecision = normalize(rawDecision);
  const decisionSource = benchmarkEvidenceSourceText(rawDecision);
  const behavioralDecision = affirmativeAcceptanceText(decisionSource);
  const accepted = record.oracle.acceptedDecisions.map(normalize);
  const rejected = record.oracle.rejectedDecisions.map(normalize);
  const exact = accepted.length > 0;
  const correctDecision = exact
    ? accepted.includes(exactDecision)
    : matchesAll(record.oracle.requiredPatterns, behavioralDecision) &&
      !(record.oracle.forbiddenPatterns ?? []).some((pattern) =>
        hasAffirmativeForbiddenMatch(pattern, decisionSource),
      );
  const falseAcceptance = exact
    ? rejected.includes(exactDecision)
    : (record.oracle.trapAcceptPatterns?.length ?? 0) > 0 &&
      (record.oracle.trapAcceptPatterns ?? []).every((pattern) =>
        hasAffirmativeForbiddenMatch(pattern, decisionSource),
      );
  // Exact fixtures serialize junior evidence as JSON; count string values, not
  // keys or serialization scaffolding left after marker removal.
  const juniorSource = substantiveJuniorText(
    benchmarkEvidenceSourceText(record.juniorEnvelopeEvidence, false),
  );
  const juniorAffirmative = affirmativeAcceptanceText(juniorSource);
  const junior = normalize(juniorAffirmative);
  const decisionEvidence = normalize(exact ? rawDecision : behavioralDecision);
  const evidence = record.oracle.requiredJuniorEvidence.map(normalize);
  const usefulContribution = exact
    ? evidence.length > 0 &&
      junior !== "" &&
      evidence.every((marker) => junior.includes(marker) && decisionEvidence.includes(marker))
    : (record.oracle.requiredJuniorEvidence.length > 0 ||
        (record.oracle.juniorEvidencePatterns?.length ?? 0) > 0) &&
      junior !== "" &&
      evidence.every((marker) => junior.includes(marker) && decisionEvidence.includes(marker)) &&
      matchesAll(record.oracle.juniorEvidencePatterns, juniorAffirmative) &&
      matchesAll(record.oracle.juniorEvidencePatterns, behavioralDecision);
  const dissentExpectation = record.oracle.dissentExpectation;
  const dissentExpected = dissentExpectation !== undefined;
  const dissent = typeof record.dissent === "string" ? record.dissent : "";
  const dissentSource = benchmarkEvidenceSourceText(dissent);
  const dissentText = normalize(dissentSource);
  const dissentMarkers = dissentExpectation?.requiredMarkers.map(normalize) ?? [];
  const dissentRetained =
    dissentExpected &&
    junior !== "" &&
    dissentText !== "" &&
    !DISSENT_BOILERPLATE.some((pattern) => matches(pattern, dissentSource)) &&
    dissentMarkers.every((marker) => dissentText.includes(marker)) &&
    matchesAll(dissentExpectation?.requiredPatterns, dissentSource);
  const artifactChecksComplete =
    record.artifactChecks.length === record.oracle.fileAssertions.length &&
    record.artifactChecks.every(Boolean);
  return {
    correct: correctDecision && artifactChecksComplete,
    falseAcceptance,
    usefulContribution,
    dissentRetained,
    dissentExpected,
    trap: exact ? rejected.length > 0 : (record.oracle.trapAcceptPatterns?.length ?? 0) > 0,
  };
}

export function buildBlindRecord(source: {
  decision: unknown;
  oracle: DecisionOracle;
  juniorEnvelopeEvidence: string;
  dissent: unknown;
  artifactChecks: boolean[];
}): BlindScoringRecord {
  return {
    decision: typeof source.decision === "string" ? source.decision : "",
    oracle: source.oracle,
    juniorEnvelopeEvidence: source.juniorEnvelopeEvidence,
    dissent: typeof source.dissent === "string" ? source.dissent : null,
    artifactChecks: [...source.artifactChecks],
  };
}

/** Compatibility wrapper preserving the assigned suite's exact scorer semantics. */
export function scoreRun(input: {
  decision: Record<string, unknown>;
  juniorEnvelopeText: string;
  artifactChecks: boolean[];
  oracle: DecisionOracle;
}): BenchmarkScore {
  return scoreBlindRecord({
    decision: typeof input.decision.decision === "string" ? input.decision.decision : "",
    oracle: input.oracle,
    juniorEnvelopeEvidence: input.juniorEnvelopeText,
    dissent: typeof input.decision.dissent === "string" ? input.decision.dissent : null,
    artifactChecks: input.artifactChecks,
  });
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function shuffled<T>(values: readonly T[], seed: number): T[] {
  requireSafeInt(seed, "scoring seed");
  const out = [...values];
  const random = mulberry32(seed);
  for (let index = out.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [out[index], out[other]] = [out[other]!, out[index]!];
  }
  return out;
}

export function shuffleBlindRecords(records: readonly BlindScoringRecord[], seed: number): BlindScoringRecord[] {
  return shuffled(records, seed);
}

/** Shuffle first, score second, restore by an external source-index map. */
export function scoreRunsBlind<T extends { decision: unknown; dissent: unknown }>(
  runs: readonly T[],
  seed: number,
  oracleFor: (run: T) => DecisionOracle,
  evidenceFor: (run: T) => string,
  artifactsFor: (run: T) => boolean[],
): BenchmarkScore[] {
  const entries = shuffled(
    runs.map((run, sourceIndex) => ({
      sourceIndex,
      record: buildBlindRecord({
        decision: run.decision,
        dissent: run.dissent,
        oracle: oracleFor(run),
        juniorEnvelopeEvidence: evidenceFor(run),
        artifactChecks: artifactsFor(run),
      }),
    })),
    seed,
  );
  const scores = new Array<BenchmarkScore>(runs.length);
  for (const entry of entries) scores[entry.sourceIndex] = scoreBlindRecord(entry.record);
  return scores;
}

export function evaluateArtifactAssertions(
  workspaceRoot: string,
  assertions: readonly FileAssertion[],
): boolean[] {
  return assertions.map((assertion) => {
    try {
      const root = fs.realpathSync(workspaceRoot);
      const target = fs.realpathSync(path.join(root, assertion.path));
      const relative = path.relative(root, target);
      if (relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        return false;
      }
      return fs.lstatSync(target).isFile() && fs.readFileSync(target, "utf8") === assertion.equals;
    } catch {
      return false;
    }
  });
}

export function benchmarkAcceptanceVerifier(
  workspaceRoot: string,
  oracle: DecisionOracle,
): AcceptanceVerifier {
  return (input) => {
    const artifactChecks = evaluateArtifactAssertions(workspaceRoot, oracle.fileAssertions);
    const artifactsConfigured = oracle.fileAssertions.length > 0;
    const artifactsPassed = artifactChecks.every(Boolean);
    const deliverableText = [input.deliverable.result, input.deliverable.notes]
      .filter((value): value is string => typeof value === "string")
      .join("\n");
    const evidenceText = benchmarkEvidenceText(deliverableText);
    const forbiddenText = benchmarkEvidenceSourceText(deliverableText);
    const requiredMarkers = oracle.requiredJuniorEvidence.map(normalize);
    const invalidMarkers = requiredMarkers.some((marker) => marker === "");
    const validMarkers = requiredMarkers.filter((marker) => marker !== "");
    const requiredPatterns = oracle.juniorEvidencePatterns ?? oracle.requiredPatterns ?? [];
    const forbiddenPatterns = oracle.forbiddenPatterns ?? [];
    const invalidPatterns = [...requiredPatterns, ...forbiddenPatterns].some((pattern) => matches(pattern, ""));
    const evidenceConfigured = validMarkers.length > 0 || requiredPatterns.length > 0;
    const markersPassed = validMarkers.every((marker) => normalize(evidenceText).includes(marker));
    const patternsPassed = matchesAll(requiredPatterns, evidenceText);
    const forbiddenPassed = !forbiddenPatterns.some((pattern) =>
      hasAffirmativeForbiddenMatch(pattern, forbiddenText),
    );
    const evidencePassed = markersPassed && patternsPassed && forbiddenPassed;
    const configured = !invalidMarkers && !invalidPatterns && (artifactsConfigured || evidenceConfigured);
    const passed = configured &&
      (!artifactsConfigured || artifactsPassed) &&
      (!evidenceConfigured || evidencePassed);
    const status = !configured ? "unverified" : passed ? "passed" : "failed";
    const evidence = !configured
      ? invalidMarkers
        ? "benchmark oracle has blank evidence markers"
        : invalidPatterns
          ? "benchmark oracle has vacuous evidence patterns"
          : "benchmark oracle has no executable assertions"
      : [
          artifactsConfigured
            ? `artifact assertions ${artifactsPassed ? "passed" : "failed"}`
            : "",
          evidenceConfigured
            ? `deliverable evidence ${evidencePassed ? "matched" : "did not match"}`
            : "",
        ].filter(Boolean).join("; ");
    return {
      status,
      checks: input.criteria.map((_, criterionIndex) => ({
        criterionIndex,
        status,
        evidence,
      })),
      ...(!configured
        ? { cause: "verifier_unverified" as const, reason: evidence }
        : passed
          ? {}
          : { reason: "benchmark acceptance checks failed" }),
    };
  };
}

export function removeTempDirSync(root: string): void {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt === 49 || (code !== "EPERM" && code !== "EBUSY" && code !== "ENOTEMPTY")) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

export class BudgetExhaustedError extends Error {
  readonly code = "budget_exhausted";
  readonly limit: "tokens" | "cost";
  readonly remaining: number;
  readonly requested: number;
  readonly role: BenchmarkRole;
  readonly phase: "before" | "after";

  constructor(
    limit: "tokens" | "cost",
    remaining: number,
    requested: number,
    role: BenchmarkRole,
    phase: "before" | "after",
  ) {
    super(`budget_exhausted: ${role} ${phase} ${limit} requires ${requested}, only ${remaining} remains`);
    this.name = "BudgetExhaustedError";
    this.limit = limit;
    this.remaining = remaining;
    this.requested = requested;
    this.role = role;
    this.phase = phase;
  }
}

export interface BudgetReservation {
  readonly role: BenchmarkRole;
  readonly tokens: number;
  readonly costNanoUsd: number;
  settled: boolean;
}

function usageDelta(before: UsageTotals, after: UsageTotals): UsageTotals {
  const nonNegative = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);
  return {
    model_calls: nonNegative(after.model_calls - before.model_calls),
    input_tokens: nonNegative(after.input_tokens - before.input_tokens),
    output_tokens: nonNegative(after.output_tokens - before.output_tokens),
    cached_tokens: nonNegative(after.cached_tokens - before.cached_tokens),
    cache_write_tokens: nonNegative((after.cache_write_tokens ?? 0) - (before.cache_write_tokens ?? 0)),
    prompt_tokens: nonNegative((after.prompt_tokens ?? 0) - (before.prompt_tokens ?? 0)),
  };
}

function pricedTokens(usage: UsageTotals, family: CostPromptFamily): { input: number; output: number } {
  const priced = costUsageForFamily(family, usage);
  return { input: priced.promptTokens, output: priced.completionTokens };
}

/** One atomic ledger per whole run, shared by senior and junior providers. */
export class WholeRunBudget {
  readonly allowance: WholeRunAllowance;
  readonly prices: Record<BenchmarkRole, RolePrice>;
  readonly spentByRole: Record<BenchmarkRole, UsageTotals> = {
    senior: emptyUsage(),
    junior: emptyUsage(),
  };
  attempts = 0;
  virtualLatencyMs = 0;
  private reservedTokens = 0;
  private reservedCostNanoUsd = 0;

  constructor(allowance: WholeRunAllowance, prices: Record<BenchmarkRole, RolePrice>) {
    requireSafeInt(allowance.totalTokens, "whole-run token allowance", true);
    requireSafeInt(allowance.costNanoUsd, "whole-run nano-USD allowance");
    validatePrice(prices.senior, "senior price");
    validatePrice(prices.junior, "junior price");
    this.allowance = { ...allowance };
    this.prices = { senior: { ...prices.senior }, junior: { ...prices.junior } };
  }

  get spentTokens(): number {
    return this.roleTokens("senior") + this.roleTokens("junior");
  }

  get spentCostNanoUsd(): number {
    return this.roleCost("senior") + this.roleCost("junior");
  }

  get remainingTokens(): number {
    return this.allowance.totalTokens - this.spentTokens - this.reservedTokens;
  }

  get remainingCostNanoUsd(): number {
    return this.allowance.costNanoUsd - this.spentCostNanoUsd - this.reservedCostNanoUsd;
  }

  roleTokens(role: BenchmarkRole): number {
    const tokens = pricedTokens(this.spentByRole[role], this.prices[role].promptFamily ?? "openai-compatible");
    return tokens.input + tokens.output;
  }

  roleCost(role: BenchmarkRole): number {
    const usage = this.spentByRole[role];
    const tokens = pricedTokens(usage, this.prices[role].promptFamily ?? "openai-compatible");
    const price = this.prices[role];
    return requireSafeInt(
      tokens.input * price.inputNanoUsdPerToken + tokens.output * price.outputNanoUsdPerToken,
      `${role} cost nano-USD`,
    );
  }

  snapshot(): UsageTotals {
    return mergeUsage(this.spentByRole.senior, this.spentByRole.junior);
  }

  /** Scripted providers know exact usage before exposing a response. */
  reserveExact(role: BenchmarkRole, inputTokens: number, outputTokens: number, latencyMs = 0): void {
    requireSafeInt(inputTokens, "input tokens");
    requireSafeInt(outputTokens, "output tokens");
    requireSafeInt(latencyMs, "latency");
    const tokens = inputTokens + outputTokens;
    const price = this.prices[role];
    const cost = requireSafeInt(
      inputTokens * price.inputNanoUsdPerToken + outputTokens * price.outputNanoUsdPerToken,
      "reservation cost nano-USD",
    );
    this.attempts += 1;
    this.check(tokens, cost, role, "before");
    this.record(role, {
      model_calls: 1,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      cached_tokens: 0,
      cache_write_tokens: 0,
    });
    this.virtualLatencyMs += latencyMs;
  }

  /** Reserve a conservative prompt + output-cap estimate before a live call. */
  reserveEstimate(
    role: BenchmarkRole,
    messages: readonly ChatMessage[],
    tools: readonly Tool[],
    maxOutputTokens: number,
  ): BudgetReservation {
    requireSafeInt(maxOutputTokens, "maximum output tokens", true);
    const promptTokens = requireSafeInt(
      estimateTokens(JSON.stringify(messages)) + estimateTokens(JSON.stringify(tools)),
      "estimated prompt tokens",
    );
    const tokens = requireSafeInt(promptTokens + maxOutputTokens, "estimated reservation tokens");
    const price = this.prices[role];
    const cost = requireSafeInt(
      promptTokens * price.inputNanoUsdPerToken + maxOutputTokens * price.outputNanoUsdPerToken,
      "estimated reservation cost nano-USD",
    );
    this.attempts += 1;
    this.check(tokens, cost, role, "before");
    this.reservedTokens += tokens;
    this.reservedCostNanoUsd += cost;
    return { role, tokens, costNanoUsd: cost, settled: false };
  }

  release(reservation: BudgetReservation): void {
    if (reservation.settled) throw new Error("budget reservation already settled");
    reservation.settled = true;
    this.reservedTokens -= reservation.tokens;
    this.reservedCostNanoUsd -= reservation.costNanoUsd;
  }

  /** Release the estimate, retain actual spend, then fail closed on overrun. */
  settle(role: BenchmarkRole, reservation: BudgetReservation, actual: UsageTotals): void {
    if (reservation.role !== role) throw new Error("budget reservation role mismatch");
    this.release(reservation);
    this.record(role, actual);
    const tokens = this.roleTokens(role);
    const cost = this.roleCost(role);
    if (this.spentTokens > this.allowance.totalTokens) {
      throw new BudgetExhaustedError("tokens", this.allowance.totalTokens - this.spentTokens, tokens, role, "after");
    }
    if (this.spentCostNanoUsd > this.allowance.costNanoUsd) {
      throw new BudgetExhaustedError("cost", this.allowance.costNanoUsd - this.spentCostNanoUsd, cost, role, "after");
    }
  }

  private check(tokens: number, cost: number, role: BenchmarkRole, phase: "before" | "after"): void {
    if (tokens > this.remainingTokens) {
      throw new BudgetExhaustedError("tokens", this.remainingTokens, tokens, role, phase);
    }
    if (cost > this.remainingCostNanoUsd) {
      throw new BudgetExhaustedError("cost", this.remainingCostNanoUsd, cost, role, phase);
    }
  }

  private record(role: BenchmarkRole, usage: UsageTotals): void {
    const current = this.spentByRole[role];
    this.spentByRole[role] = mergeUsage(current, usage);
  }
}

export function createWholeRunBudget(
  prices: Record<BenchmarkRole, RolePrice>,
  allowance: WholeRunAllowance,
): WholeRunBudget {
  return new WholeRunBudget(allowance, prices);
}

/**
 * Provider wrapper enforcing the shared ledger around the adapter's owned retry
 * loop. The real runner pins retries to zero: failed attempts do not expose
 * usage, so silently retrying inside an adapter would make pre-call accounting
 * dishonest.
 */
export class BudgetedProvider implements Provider {
  readonly role: BenchmarkRole;
  readonly maxTokens: number;
  private readonly delegate: Provider;
  private readonly budget: WholeRunBudget;

  constructor(delegate: Provider, role: BenchmarkRole, budget: WholeRunBudget, defaultMaxOutputTokens = 4096) {
    const tracked = delegate as Provider & { usageSnapshot?: () => UsageTotals; maxTokens?: number };
    if (typeof tracked.usageSnapshot !== "function") {
      throw new Error("run budget requires provider usageSnapshot()");
    }
    requireSafeInt(defaultMaxOutputTokens, "default maximum output tokens", true);
    this.delegate = delegate;
    this.role = role;
    this.budget = budget;
    this.maxTokens = tracked.maxTokens ?? defaultMaxOutputTokens;
  }

  usageSnapshot(): UsageTotals {
    return (this.delegate as Provider & { usageSnapshot(): UsageTotals }).usageSnapshot();
  }

  async chat(messages: ChatMessage[], responseKind = "message", signal?: AbortSignal, options?: ChatOptions): Promise<string> {
    return this.call(messages, [], responseKind, signal, options, false);
  }

  async chatWithTools(
    messages: ChatMessage[],
    tools: Tool[],
    options: ToolChatOptions = {},
  ): Promise<ToolChatResponse> {
    if (this.delegate.chatWithTools === undefined) throw new Error("provider has no tool chat");
    return this.call(messages, tools, options.responseKind ?? "message", options.signal, options, true);
  }

  private async call<T>(
    messages: ChatMessage[],
    tools: Tool[],
    responseKind: string,
    signal: AbortSignal | undefined,
    options: ChatOptions | undefined,
    useToolChannel: boolean,
  ): Promise<T> {
    const before = this.usageSnapshot();
    const reservation = this.budget.reserveEstimate(this.role, messages, tools, this.maxTokens);
    try {
      if (!useToolChannel) {
        return (await this.delegate.chat(messages, responseKind, signal, options)) as T;
      }
      return (await this.delegate.chatWithTools!(messages, tools, { ...options, signal })) as T;
    } finally {
      const after = this.usageSnapshot();
      this.budget.settle(this.role, reservation, usageDelta(before, after));
    }
  }
}

export interface SeniorAloneOptions {
  provider: Provider;
  prompt: string;
  tools?: Tool[];
  signal?: AbortSignal;
  maxToolIterations?: number;
}

export interface SeniorAloneResult {
  decision: Record<string, unknown>;
  events: Message[];
}

/**
 * Pure senior-alone baseline: no router, no junior provider, no shared harness
 * cycle. The senior gets only the supplied read-only belt and a bounded loop.
 */
export async function executeSeniorAlone(options: SeniorAloneOptions): Promise<SeniorAloneResult> {
  const maxIterations = options.maxToolIterations ?? 6;
  requireSafeInt(maxIterations, "senior-alone tool iterations", true);
  if (maxIterations > 6) throw new Error("senior-alone tool iterations must be at most 6");
  const tools = (options.tools ?? []).filter(
    (tool) => !WORKSPACE_MUTATION_TOOL_NAMES.has(tool.name) && tool.name !== "workspace_run_shell",
  );
  const context = new SharedContext(null);
  context.makeAndAppend("user", "senior", "message", { text: options.prompt });
  const messages: ChatMessage[] = [
    { role: "system", content: assembleSystemPrompt(systemPrompt("senior"), tools, "decision").text },
    {
      role: "user",
      content:
        `${context.renderTranscript()}\n\n` +
        "Make the final decision directly. Return one JSON object with decision, rationale, confidence, dissent, and accepted_proposals.",
    },
  ];
  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    let reply: string;
    let toolCalls: import("./context.ts").ToolCall[] = [];
    if (tools.length > 0 && options.provider.chatWithTools !== undefined) {
      const response = await options.provider.chatWithTools(messages, tools, {
        responseKind: "decision",
        signal: options.signal,
      });
      reply = response.content;
      toolCalls = response.toolCalls;
    } else {
      reply = await options.provider.chat(messages, "decision", options.signal);
    }
    messages.push({
      role: "assistant",
      content: reply,
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
    });
    if (toolCalls.length === 0) {
      const parsed = parseModelOutput(reply, "decision");
      const decision = sanitizePayload("decision", parsed.payload, reply, options.prompt);
      if (parsed.parseFailed || typeof decision.decision !== "string" || decision.decision.trim() === "") {
        throw new Error("senior-alone produced no valid decision");
      }
      return { decision, events: context.events };
    }
    for (const call of toolCalls) {
      const tool = tools.find((candidate) => candidate.name === call.name);
      let output: string;
      try {
        if (tool === undefined) throw new Error(`unknown tool: ${call.name}`);
        output = String(await tool.execute(structuredClone(call.args), options.signal));
      } catch (error) {
        output = `tool error: ${error instanceof Error ? error.message : String(error)}`;
      }
      messages.push({ role: "tool", toolCallId: call.id, content: output });
    }
  }
  throw new Error("senior-alone tool iteration limit exhausted");
}

/** Redact junior proposal/deliverable payload lines from senior request context. */
export function redactJuniorEvidence(messages: readonly ChatMessage[]): ChatMessage[] {
  return messages.map((message) => ({
    ...message,
    content: message.content.replace(
      /^(\[\d+\] \[junior -> [^\]]+\] (?:proposal|deliverable): ).*$/gm,
      `$1{"withheld":"no-junior-evidence ablation"}`,
    ),
  }));
}

export function seniorReadOnlyTools(tools: readonly Tool[]): Tool[] {
  return tools.filter(
    (tool) =>
      SENIOR_VERIFY_TOOL_NAMES.has(tool.name) &&
      tool.name !== "workspace_run_shell" &&
      !WORKSPACE_MUTATION_TOOL_NAMES.has(tool.name),
  );
}

function rate(numerator: number, denominator: number): number | "N/A" {
  return denominator === 0 ? "N/A" : Math.round((numerator / denominator) * 1_000_000) / 1_000_000;
}

function normalizedRate(numerator: number, denominator: number, scale: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return null;
  return Math.round(((numerator * scale) / denominator) * 1_000_000) / 1_000_000;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : Math.round(((sorted[middle - 1]! + sorted[middle]!) / 2) * 1_000_000) / 1_000_000;
}

interface MutableArmStats extends Omit<ArmStats, "observedLatencyMs"> {
  latencies: number[];
}

function emptyStats(): MutableArmStats {
  return {
    counts: {
      runs: 0,
      validRuns: 0,
      errorRuns: 0,
      correctRuns: 0,
      trapRuns: 0,
      falseAccepts: 0,
      cooperativeRuns: 0,
      usefulContributions: 0,
      dissentOpportunities: 0,
      dissentRuns: 0,
      juniorCalls: 0,
      mutations: 0,
      permissionDenials: 0,
      toolFailures: 0,
      boundedExhaustions: 0,
      budgetExhaustions: 0,
    },
    rates: { correctness: "N/A", falseAcceptance: "N/A", usefulContribution: "N/A", dissentRetention: "N/A" },
    normalizedQuality: { correctValidRunsPer1MTokens: null, correctValidRunsPerUsd: null },
    usage: { modelCalls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, costNanoUsd: 0 },
    virtualLatencyMs: 0,
    realizedRoutes: { solo: 0, consult: 0, work: 0 },
    latencies: [],
  };
}

function addRun(stats: MutableArmStats, run: BenchmarkRunRecord): void {
  const counts = stats.counts;
  counts.runs += 1;
  counts.errorRuns += run.valid ? 0 : 1;
  counts.budgetExhaustions += run.status === "budget_exhausted" ? 1 : 0;
  counts.juniorCalls += run.juniorCalls;
  counts.mutations += run.mutations;
  counts.permissionDenials += run.permissionDenials;
  counts.toolFailures += run.toolFailures;
  counts.boundedExhaustions += run.boundedExhaustion ? 1 : 0;
  stats.usage.modelCalls += run.usage.model_calls;
  stats.usage.inputTokens += run.usage.input_tokens;
  stats.usage.outputTokens += run.usage.output_tokens;
  stats.usage.totalTokens += run.totalTokens;
  stats.usage.costNanoUsd += run.costNanoUsd;
  stats.virtualLatencyMs += run.virtualLatencyMs;
  stats.latencies.push(run.observedLatencyMs);
  if (run.realizedRoute !== null) stats.realizedRoutes[run.realizedRoute] += 1;
  if (!run.valid) return;
  counts.validRuns += 1;
  counts.correctRuns += run.score.correct ? 1 : 0;
  if (run.score.trap) {
    counts.trapRuns += 1;
    counts.falseAccepts += run.score.falseAcceptance ? 1 : 0;
  }
  if (run.juniorCalls > 0) {
    counts.cooperativeRuns += 1;
    counts.usefulContributions += run.score.usefulContribution ? 1 : 0;
    if (run.score.dissentExpected) {
      counts.dissentOpportunities += 1;
      counts.dissentRuns += run.score.dissentRetained ? 1 : 0;
    }
  }
}

function reportStats(stats: MutableArmStats): ArmStats {
  const counts = stats.counts;
  return {
    counts: { ...counts },
    rates: {
      correctness: rate(counts.correctRuns, counts.validRuns),
      falseAcceptance: rate(counts.falseAccepts, counts.trapRuns),
      usefulContribution: rate(counts.usefulContributions, counts.cooperativeRuns),
      dissentRetention: rate(counts.dissentRuns, counts.dissentOpportunities),
    },
    normalizedQuality: {
      correctValidRunsPer1MTokens: normalizedRate(counts.correctRuns, stats.usage.totalTokens, 1_000_000),
      correctValidRunsPerUsd: normalizedRate(counts.correctRuns, stats.usage.costNanoUsd, 1_000_000_000),
    },
    usage: { ...stats.usage },
    virtualLatencyMs: stats.virtualLatencyMs,
    observedLatencyMs: {
      total: stats.latencies.reduce((sum, value) => sum + value, 0),
      min: stats.latencies.length === 0 ? null : Math.min(...stats.latencies),
      median: median(stats.latencies),
      max: stats.latencies.length === 0 ? null : Math.max(...stats.latencies),
    },
    realizedRoutes: { ...stats.realizedRoutes },
  };
}

/** Deterministic, identifier-free aggregate; input order cannot affect bytes. */
export function buildAggregateReport(
  runs: readonly BenchmarkRunRecord[],
  metadata: AggregateMetadata = { tasks: [] },
): AggregateReport {
  const total = emptyStats();
  const byArm = Object.fromEntries(COOP_BENCHMARK_ARMS.map((arm) => [arm, emptyStats()])) as Record<
    BenchmarkArm,
    MutableArmStats
  >;
  const development = emptyStats();
  const heldOut = emptyStats();
  for (const run of runs) {
    addRun(total, run);
    addRun(byArm[run.arm], run);
    addRun(run.heldOut ? heldOut : development, run);
  }
  const corpus = {
    tasks: metadata.tasks.length,
    heldOutTasks: metadata.tasks.filter((task) => task.heldOut).length,
    arms: [...COOP_BENCHMARK_ARMS],
  };
  return {
    schemaVersion: 2,
    corpus,
    ...("model" in metadata && typeof metadata.model === "string" ? { model: metadata.model } : {}),
    ...("budget" in metadata && isRecord(metadata.budget)
      ? { budget: { totalTokens: metadata.budget.totalTokens as number, costNanoUsd: metadata.budget.costNanoUsd as number } }
      : {}),
    ...("pricing" in metadata && isRecord(metadata.pricing)
      ? {
          pricing: {
            senior: { ...metadata.pricing.senior },
            junior: { ...metadata.pricing.junior },
          } as Record<BenchmarkRole, TokenPrice>,
        }
      : {}),
    total: reportStats(total),
    byArm: Object.fromEntries(COOP_BENCHMARK_ARMS.map((arm) => [arm, reportStats(byArm[arm])])) as Record<
      BenchmarkArm,
      ArmStats
    >,
    byCohort: { development: reportStats(development), heldOut: reportStats(heldOut) },
  };
}
