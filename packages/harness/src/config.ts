/**
 * Configuration: CLI flags > environment variables > defaults.
 * Mirrors the original prototype's config (removed 2026-11-04; see git
 * history) and PROTOCOL.md section 7.
 *
 * base_url and the models default to empty: an `openai` run fails fast with
 * a clear error until they are configured (flags/env), so no endpoint is
 * ever contacted by surprise. `mock` runs need nothing.
 */
import type { RunBudget } from "./budget.ts";
import type { CompactionSettings } from "./compaction.ts";
import type {
  PersistedCompactionSettings,
  PersistedRunBudgetSettings,
} from "./settings_store.ts";
import {
  ANTHROPIC_MIN_THINKING_BUDGET,
  DEFAULT_PROVIDER_KIND,
  isProviderKind,
  PROVIDER_KIND_HINT,
} from "./provider.ts";
import {
  APPROVAL_MODES,
  DEFAULT_APPROVAL_MODE,
  isApprovalMode,
  type ApprovalMode,
} from "./permissions.ts";

/**
 * Which compaction knobs an explicit source (CLI flag or `TWO_BROTHERS_*` env
 * var) set. Recorded by `resolveConfig`; see `Config.compactionExplicit`.
 */
export interface CompactionExplicitFields {
  thresholdChars: boolean;
  keepRecentChars: boolean;
  thresholdTokens: boolean;
  contextWindow: boolean;
}

/** Which whole-run allowance fields an explicit flag/env source set. */
export interface RunBudgetExplicitFields {
  maxTokens: boolean;
  maxCostNanoUsd: boolean;
}

export interface Config {
  provider: string;
  /**
   * True when `provider` came from an explicit source — the `--provider` flag
   * or the `TWO_BROTHERS_PROVIDER` env var — instead of the built-in default.
   * `resolveConfig` records it; the TUI's provider resolution uses it so an
   * explicitly requested default-valued provider (e.g. `--provider openai`)
   * beats a persisted non-default one. A hand-built `Config` may omit it: an
   * absent flag then keeps the documented non-default heuristic.
   */
  providerExplicit?: boolean;
  /**
   * Wire family for `openai` roles (`--provider-kind`): openai-compatible,
   * anthropic or google. Role kinds win over this run-level default.
   */
  kind: string;
  /** Per-role wire family overrides (`--senior-kind` / `--junior-kind`). */
  seniorKind: string;
  juniorKind: string;
  baseUrl: string;
  apiKey: string;
  /** Stage 18 per-role endpoint overrides (CLI flags/env; never persisted). */
  seniorBaseUrl: string;
  seniorApiKey: string;
  juniorBaseUrl: string;
  juniorApiKey: string;
  seniorModel: string;
  juniorModel: string;
  seniorSystem: string;
  juniorSystem: string;
  maxRounds: number;
  temperature: number;
  /**
   * Per-attempt provider timeout in seconds. Must be a finite integer >= 0
   * (0 stays legal: existing test seams and `TWO_BROTHERS_TIMEOUT=0` pin an
   * immediate timeout); `resolveConfig` rejects anything else before a run.
   * A value above `MAX_PROVIDER_TIMEOUT_SECONDS` (24 h) is accepted here and
   * clamped by the provider before it arms its per-attempt timer, so an
   * oversized `--timeout`/`TWO_BROTHERS_TIMEOUT` can never overflow Node's
   * 32-bit timer delay (which would fire a 1 ms timer and fail every attempt
   * as if it had timed out).
   */
  timeout: number;
  /**
   * Retries after a failed model call. Must be a finite integer between 0
   * and {@link MAX_CONFIG_RETRIES}: the provider precomputes a backoff delay
   * array of `retries` entries, so an unbounded value could allocate an
   * enormous array before the first request. `resolveConfig` rejects
   * anything else before a run.
   */
  retries: number;
  mode: "consult" | "work" | "auto";
  verbose: boolean;
  jsonOut: boolean;
  sessionFile: string;
  /**
   * Runtime-only per-conversation id for providers that route by session
   * (OpenCode's `x-opencode-session`). Set by the server to the session name
   * and by the TUI/CLI from the session file stem; never a flag/env input and
   * never persisted.
   */
  sessionId?: string;
  resume: boolean;
  /** `--compact`: compact the context once before the run starts. */
  compact: boolean;
  /** Auto-compact when the rendered context passes this many chars (0 = off). */
  compactThreshold: number;
  /** Chars of recent envelopes kept verbatim when compacting. */
  compactKeepRecent: number;
  /**
   * Auto-compact when the estimated transcript passes this many tokens
   * (0 = unset). Setting it — or a context window — switches compaction to
   * token mode, where the char flags are ignored.
   */
  compactThresholdTokens: number;
  /**
   * Run-level provider context window in tokens (`--context-window`). Feeds
   * compaction only: with it known, the auto trigger is
   * `contextWindow - reserveTokens` estimated tokens and budgets derive in
   * tokens. 0 = unknown (char mode unless `compactThresholdTokens` is set).
   */
  contextWindow: number;
  /**
   * Provenance for the compaction knobs: true when an explicit `--compact-*` /
   * `--context-window` flag or its `TWO_BROTHERS_*` env var set the field,
   * even when it repeats the built-in default. The server's persisted
   * `compaction` merge uses it so an *unset* flag never shadows a saved
   * value (`keepRecentChars` has a non-zero default, so "non-zero" alone is
   * not proof of an explicit choice). A hand-built `Config` may omit it: the
   * merge then falls back to "differs from the built-in default".
   */
  compactionExplicit?: CompactionExplicitFields;
  /**
   * Output-token cap (`--max-tokens`, env `TWO_BROTHERS_MAX_TOKENS`). Sent as
   * `max_tokens` / Anthropic `max_tokens` / Gemini `maxOutputTokens` when
   * set; undefined leaves the provider default (Anthropic's 4096).
   */
  maxTokens?: number;
  /**
   * Whole-run family-aware token allowance shared by senior and junior. This is
   * distinct from the per-call output cap above. `undefined` = unset; zero is an
   * active zero allowance. The core also requires positive role output caps so
   * every pre-dispatch reservation has a finite maximum completion size.
   */
  budgetMaxTokens?: number;
  /**
   * Whole-run estimated spend allowance shared by both roles, in nano-USD.
   * `undefined` = unset; zero is active. Cost budgets fail closed when either
   * role's model has no known price (custom prices are programmatic-only).
   */
  budgetMaxCostNanoUsd?: number;
  /** Provenance for the two whole-run limits (including an explicit zero). */
  budgetExplicit?: RunBudgetExplicitFields;
  /**
   * Per-role output caps (env `TWO_BROTHERS_SENIOR_MAX_TOKENS` /
   * `TWO_BROTHERS_JUNIOR_MAX_TOKENS`). 0 = unset: the role uses
   * `maxTokens`. Applied by the CLI's provider construction; the shared
   * settings/server path carries only the run-level cap.
   */
  seniorMaxTokens: number;
  juniorMaxTokens: number;
  /**
   * Anthropic extended-thinking budget in tokens (`--thinking-budget`, env
   * `TWO_BROTHERS_THINKING_BUDGET`). 0 = unset: no `thinking` field is sent and
   * the Anthropic request stays byte-identical to before the option existed.
   * When > 0 the Anthropic Messages adapter sends
   * `thinking: {type: "enabled", budget_tokens: N}` on every request and the
   * tool loop echoes the signed thinking blocks back verbatim. Other provider
   * families ignore it. Must be at least `ANTHROPIC_MIN_THINKING_BUDGET`
   * (1024); when it does not fit under the effective `max_tokens`, the adapter
   * raises that request cap with one honest warning.
   */
  thinkingBudget: number;
  /**
   * Operator approval mode for workspace actions (`--approval-mode`, env
   * `TWO_BROTHERS_APPROVAL_MODE`). Only a surface that binds a
   * `PermissionManager` (the web `serve` runs, the TUI workspace) acts on it;
   * `ask` is the fail-closed default. Flags/env pin it — never persisted, and
   * `resolveConfig` rejects an unknown value before any run starts.
   */
  approvalMode: ApprovalMode;
}

export const DEFAULTS: Omit<Config, "seniorSystem" | "juniorSystem"> = {
  provider: "openai",
  kind: DEFAULT_PROVIDER_KIND,
  seniorKind: "",
  juniorKind: "",
  baseUrl: "",
  apiKey: "",
  seniorBaseUrl: "",
  seniorApiKey: "",
  juniorBaseUrl: "",
  juniorApiKey: "",
  seniorModel: "",
  juniorModel: "",
  maxRounds: 3,
  temperature: 0.4,
  timeout: 120,
  retries: 6,
  mode: "consult",
  verbose: false,
  jsonOut: false,
  sessionFile: "",
  resume: false,
  compact: false,
  compactThreshold: 0,
  compactKeepRecent: 40000,
  compactThresholdTokens: 0,
  contextWindow: 0,
  maxTokens: undefined,
  budgetMaxTokens: undefined,
  budgetMaxCostNanoUsd: undefined,
  seniorMaxTokens: 0,
  juniorMaxTokens: 0,
  thinkingBudget: 0,
  approvalMode: DEFAULT_APPROVAL_MODE,
};

/**
 * Upper bound for `--retries` / `TWO_BROTHERS_RETRIES`. The provider
 * precomputes a backoff delay array with `retries` entries before its first
 * request, so an unbounded value could allocate an enormous array (and a
 * runaway backoff schedule) from a single typo. `resolveConfig` rejects
 * values above this cap.
 */
export const MAX_CONFIG_RETRIES = 32;

const ENV_KEYS: Record<string, string> = {
  provider: "TWO_BROTHERS_PROVIDER",
  kind: "TWO_BROTHERS_PROVIDER_KIND",
  seniorKind: "TWO_BROTHERS_SENIOR_KIND",
  juniorKind: "TWO_BROTHERS_JUNIOR_KIND",
  baseUrl: "TWO_BROTHERS_BASE_URL",
  apiKey: "TWO_BROTHERS_API_KEY",
  seniorBaseUrl: "TWO_BROTHERS_SENIOR_BASE_URL",
  seniorApiKey: "TWO_BROTHERS_SENIOR_API_KEY",
  juniorBaseUrl: "TWO_BROTHERS_JUNIOR_BASE_URL",
  juniorApiKey: "TWO_BROTHERS_JUNIOR_API_KEY",
  seniorModel: "TWO_BROTHERS_SENIOR_MODEL",
  juniorModel: "TWO_BROTHERS_JUNIOR_MODEL",
  seniorSystem: "TWO_BROTHERS_SENIOR_SYSTEM",
  juniorSystem: "TWO_BROTHERS_JUNIOR_SYSTEM",
  maxRounds: "TWO_BROTHERS_MAX_ROUNDS",
  temperature: "TWO_BROTHERS_TEMPERATURE",
  timeout: "TWO_BROTHERS_TIMEOUT",
  retries: "TWO_BROTHERS_RETRIES",
  mode: "TWO_BROTHERS_MODE",
  verbose: "TWO_BROTHERS_VERBOSE",
  jsonOut: "TWO_BROTHERS_JSON",
  sessionFile: "TWO_BROTHERS_SESSION_FILE",
  resume: "TWO_BROTHERS_RESUME",
  compact: "TWO_BROTHERS_COMPACT",
  compactThreshold: "TWO_BROTHERS_COMPACT_THRESHOLD",
  compactKeepRecent: "TWO_BROTHERS_COMPACT_KEEP_RECENT",
  compactThresholdTokens: "TWO_BROTHERS_COMPACT_THRESHOLD_TOKENS",
  contextWindow: "TWO_BROTHERS_CONTEXT_WINDOW",
  maxTokens: "TWO_BROTHERS_MAX_TOKENS",
  budgetMaxTokens: "TWO_BROTHERS_BUDGET_MAX_TOKENS",
  budgetMaxCostNanoUsd: "TWO_BROTHERS_BUDGET_MAX_COST_NANO_USD",
  seniorMaxTokens: "TWO_BROTHERS_SENIOR_MAX_TOKENS",
  juniorMaxTokens: "TWO_BROTHERS_JUNIOR_MAX_TOKENS",
  thinkingBudget: "TWO_BROTHERS_THINKING_BUDGET",
  approvalMode: "TWO_BROTHERS_APPROVAL_MODE",
};

const BOOL_FIELDS = ["verbose", "jsonOut", "resume", "compact"] as const;
const INT_FIELDS = [
  "maxRounds",
  "timeout",
  "retries",
  "compactThreshold",
  "compactKeepRecent",
  "compactThresholdTokens",
  "contextWindow",
  "maxTokens",
  "seniorMaxTokens",
  "juniorMaxTokens",
  "thinkingBudget",
] as const;
const FLOAT_FIELDS = ["temperature"] as const;

/**
 * `Config` field -> the compaction budget it feeds. `resolveConfig` uses it to
 * record which knobs an explicit flag/env var set (see
 * `Config.compactionExplicit`).
 */
const COMPACTION_EXPLICIT_FIELDS: Record<string, keyof CompactionExplicitFields> = {
  compactThreshold: "thresholdChars",
  compactKeepRecent: "keepRecentChars",
  compactThresholdTokens: "thresholdTokens",
  contextWindow: "contextWindow",
};

const RUN_BUDGET_EXPLICIT_FIELDS: Record<string, keyof RunBudgetExplicitFields> = {
  budgetMaxTokens: "maxTokens",
  budgetMaxCostNanoUsd: "maxCostNanoUsd",
};

const RUN_BUDGET_CONFIG_FIELDS = new Set(Object.keys(RUN_BUDGET_EXPLICIT_FIELDS));

function coerce(field: string, value: unknown): unknown {
  if ((BOOL_FIELDS as readonly string[]).includes(field)) {
    if (typeof value === "boolean") return value;
    return String(value).trim().toLowerCase() === "true" ||
      String(value).trim().toLowerCase() === "1" ||
      String(value).trim().toLowerCase() === "yes" ||
      String(value).trim().toLowerCase() === "on";
  }
  // Retry/timeout and whole-run allowances parse strictly: a silently truncated
  // "2.5" or "12abc" must never become a different safety limit. Every other int
  // field keeps the historical tolerant parseInt.
  if (field === "timeout" || field === "retries" || RUN_BUDGET_CONFIG_FIELDS.has(field)) {
    const text = String(value).trim();
    if (text === "") return Number.NaN;
    const parsed = Number(text);
    // On failure keep the operator's original spelling (a string): the
    // rejection below renders it, so the error names what was actually
    // written instead of a coerced shadow like "1e+100".
    return Number.isInteger(parsed) ? parsed : text;
  }
  if ((INT_FIELDS as readonly string[]).includes(field)) return Number.parseInt(String(value), 10);
  if ((FLOAT_FIELDS as readonly string[]).includes(field)) return Number.parseFloat(String(value));
  return value;
}

export interface Args {
  [key: string]: unknown;
}

/** Raised by `validateRunConfig` — an incomplete openai run config. */
export class RunConfigError extends Error {}

/**
 * Structural endpoint view used by `openaiRoleProblem` — `RoleEndpoint`
 * (runtime.ts) is assignable. All fields optional: provider/base URL/model
 * presence checks fall back to the shared `Config`; credential pairing is
 * enforced separately by the runtime resolver and provider boundary.
 */
export interface RoleEndpointView {
  provider?: string;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  /** Preset wire flavor when the connection came from a named preset. */
  kind?: string;
}

/**
 * The wire family a role actually uses: its own kind, else the run-level
 * kind, else "openai-compatible".
 */
function roleKind(cfg: Config, role: "senior" | "junior"): string {
  return (
    (role === "senior" ? cfg.seniorKind : cfg.juniorKind) ||
    cfg.kind ||
    DEFAULT_PROVIDER_KIND
  ).trim();
}

/**
 * Readable reason an `openai`-backed role cannot start, or `null`.
 * Ports `config.openai_role_problem`. With a resolved `endpoint` (Stage 18
 * per-role endpoints) each role is checked against its own effective
 * provider/baseUrl/model, falling back per field to the shared `Config`;
 * without one the shared fields are checked, as before. Native families
 * (anthropic/google) are covered by `providerKindProblem` instead, so a role
 * is never reported by both.
 */
export function openaiRoleProblem(
  cfg: Config,
  role: "senior" | "junior",
  endpoint?: RoleEndpointView,
): string | null {
  const provider = endpoint?.provider || cfg.provider;
  if (provider !== "openai") return null;
  if (roleKind(cfg, role) !== DEFAULT_PROVIDER_KIND) return null;
  if (!(endpoint?.baseUrl || cfg.baseUrl)) {
    const roleFlag = role === "senior" ? "--senior-base-url" : "--junior-base-url";
    const roleEnv =
      role === "senior" ? "TWO_BROTHERS_SENIOR_BASE_URL" : "TWO_BROTHERS_JUNIOR_BASE_URL";
    return (
      `no base_url configured for the ${role} role — set it in the ` +
      "Settings dialog (`two-brothers serve`), or pass --base-url / " +
      `${roleFlag} / set TWO_BROTHERS_BASE_URL / ${roleEnv}`
    );
  }
  const model = endpoint?.model || (role === "senior" ? cfg.seniorModel : cfg.juniorModel);
  if (!model) {
    const modelFlag = role === "senior" ? "--senior-model" : "--junior-model";
    const modelEnv =
      role === "senior" ? "TWO_BROTHERS_SENIOR_MODEL" : "TWO_BROTHERS_JUNIOR_MODEL";
    return (
      `no model configured for the ${role} role — set it in the ` +
      `Settings dialog (\`two-brothers serve\`), or pass ${modelFlag} / ` +
      `set ${modelEnv}`
    );
  }
  return null;
}

/**
 * Readable reason an anthropic/google role cannot start, or `null`. Same
 * endpoint fallback as `openaiRoleProblem`; the message names the family so a
 * missing endpoint reads differently from a missing OpenAI one.
 */
export function providerKindProblem(
  cfg: Config,
  role: "senior" | "junior",
  endpoint?: RoleEndpointView,
): string | null {
  const provider = endpoint?.provider || cfg.provider;
  if (provider !== "openai") return null;
  // A preset's kind is intrinsic to its base_url — it wins over the
  // run-level kinds when the connection came from a preset.
  const kind = endpoint?.kind || roleKind(cfg, role);
  if (kind === DEFAULT_PROVIDER_KIND) return null;
  if (!isProviderKind(kind)) {
    return `unknown provider kind "${kind}" for the ${role} role (use ${PROVIDER_KIND_HINT})`;
  }
  if (!(endpoint?.baseUrl || cfg.baseUrl)) {
    const roleFlag = role === "senior" ? "--senior-base-url" : "--junior-base-url";
    const roleEnv =
      role === "senior" ? "TWO_BROTHERS_SENIOR_BASE_URL" : "TWO_BROTHERS_JUNIOR_BASE_URL";
    return (
      `no base_url configured for the ${role} role (provider kind ${kind}) — ` +
      "set it in the Settings dialog (`two-brothers serve`), or pass --base-url / " +
      `${roleFlag} / set TWO_BROTHERS_BASE_URL / ${roleEnv}`
    );
  }
  const model = endpoint?.model || (role === "senior" ? cfg.seniorModel : cfg.juniorModel);
  if (!model) {
    const modelFlag = role === "senior" ? "--senior-model" : "--junior-model";
    const modelEnv =
      role === "senior" ? "TWO_BROTHERS_SENIOR_MODEL" : "TWO_BROTHERS_JUNIOR_MODEL";
    return (
      `no model configured for the ${role} role (provider kind ${kind}) — ` +
      `set it in the Settings dialog (\`two-brothers serve\`), or pass ${modelFlag} / ` +
      `set ${modelEnv}`
    );
  }
  return null;
}

/**
 * The output-token cap a role should send: its own env override
 * (`TWO_BROTHERS_SENIOR/JUNIOR_MAX_TOKENS`), else the run-level
 * `--max-tokens`/`TWO_BROTHERS_MAX_TOKENS`. `undefined` = unset.
 */
export function maxTokensForRole(cfg: Config, role: "senior" | "junior"): number | undefined {
  const roleValue = role === "senior" ? cfg.seniorMaxTokens : cfg.juniorMaxTokens;
  if (Number.isFinite(roleValue) && roleValue > 0) return Math.trunc(roleValue);
  const value = cfg.maxTokens;
  return value !== undefined && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : undefined;
}

/**
 * The Anthropic extended-thinking budget a role should send. Run-level today —
 * there is no per-role thinking override — and `undefined` = unset, so the
 * request carries no `thinking` field. Kept as a per-role function so a future
 * override slots in exactly like {@link maxTokensForRole}.
 */
export function thinkingBudgetForRole(
  cfg: Config,
  _role: "senior" | "junior",
): number | undefined {
  return Number.isFinite(cfg.thinkingBudget) && cfg.thinkingBudget > 0
    ? Math.trunc(cfg.thinkingBudget)
    : undefined;
}

/** Where one effective whole-run allowance came from. */
export type RunBudgetFieldSource = "request" | "options" | "config" | "persisted" | "absent";

/** One allowance as reported by `GET/PUT /api/settings`. */
export interface RunBudgetFieldView {
  persisted: number | null;
  effective: number | null;
  source: RunBudgetFieldSource;
}

export interface RunBudgetSettingsView {
  max_tokens: RunBudgetFieldView;
  max_cost_nano_usd: RunBudgetFieldView;
  /** A serve flag/env or embedding option pins at least one field. */
  pinned: boolean;
}

function checkedBudgetValue(value: number | undefined, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`invalid ${label}: ${configErrorValue(value)} (use a non-negative safe integer)`);
  }
  return value;
}

/** The explicit CLI/env allowance carried by a resolved config. */
export function runBudgetFromConfig(cfg: Config): RunBudget | undefined {
  const maxTokens = checkedBudgetValue(cfg.budgetMaxTokens, "whole-run token budget");
  const maxCostNanoUsd = checkedBudgetValue(
    cfg.budgetMaxCostNanoUsd,
    "whole-run nano-USD cost budget",
  );
  if (maxTokens === undefined && maxCostNanoUsd === undefined) return undefined;
  return {
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(maxCostNanoUsd !== undefined ? { maxCostNanoUsd } : {}),
  };
}

/** Convert the key-free persisted snake_case section to the programmatic shape. */
export function runBudgetFromPersisted(
  persisted: PersistedRunBudgetSettings | undefined,
): RunBudget | undefined {
  const maxTokens = checkedBudgetValue(persisted?.max_tokens, "persisted whole-run token budget");
  const maxCostNanoUsd = checkedBudgetValue(
    persisted?.max_cost_nano_usd,
    "persisted whole-run nano-USD cost budget",
  );
  if (maxTokens === undefined && maxCostNanoUsd === undefined) return undefined;
  return {
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(maxCostNanoUsd !== undefined ? { maxCostNanoUsd } : {}),
  };
}

interface MergedRunBudget {
  budget: RunBudget | undefined;
  sources: Record<keyof Pick<RunBudget, "maxTokens" | "maxCostNanoUsd">, RunBudgetFieldSource>;
}

/**
 * Per-field serve/TUI merge: per-request > embedding options > explicit CLI/env
 * > freshly persisted settings > absent. Undefined never shadows a lower layer;
 * zero does, because it is a real allowance. HTTP and persisted settings never
 * carry custom prices; an embedding option may supply them programmatically,
 * and they ride along when at least one numeric allowance is active.
 */
function mergeRunBudget(
  cfg: Config,
  persisted: PersistedRunBudgetSettings | undefined,
  explicit?: RunBudget,
  request?: RunBudget,
): MergedRunBudget {
  const fromConfig = runBudgetFromConfig(cfg);
  const saved = runBudgetFromPersisted(persisted);
  const pick = (
    key: "maxTokens" | "maxCostNanoUsd",
  ): { value: number | undefined; source: RunBudgetFieldSource } => {
    if (request?.[key] !== undefined) {
      return {
        value: checkedBudgetValue(request[key], `request whole-run ${key}`),
        source: "request",
      };
    }
    if (explicit?.[key] !== undefined) {
      return {
        value: checkedBudgetValue(explicit[key], `whole-run ${key}`),
        source: "options",
      };
    }
    const configValue = fromConfig?.[key];
    if (configValue !== undefined && cfg.budgetExplicit?.[key] !== false) {
      return { value: configValue, source: "config" };
    }
    if (saved?.[key] !== undefined) return { value: saved[key], source: "persisted" };
    return { value: undefined, source: "absent" };
  };
  const maxTokens = pick("maxTokens");
  const maxCostNanoUsd = pick("maxCostNanoUsd");
  const budget =
    maxTokens.value === undefined && maxCostNanoUsd.value === undefined
      ? undefined
      : {
          ...(maxTokens.value !== undefined ? { maxTokens: maxTokens.value } : {}),
          ...(maxCostNanoUsd.value !== undefined
            ? { maxCostNanoUsd: maxCostNanoUsd.value }
            : {}),
          ...(explicit?.prices !== undefined ? { prices: explicit.prices } : {}),
        };
  return {
    budget,
    sources: {
      maxTokens: maxTokens.source,
      maxCostNanoUsd: maxCostNanoUsd.source,
    },
  };
}

/** Effective serve/TUI allowance, or undefined when no layer configured one. */
export function runBudgetForServe(
  cfg: Config,
  persisted: PersistedRunBudgetSettings | undefined,
  explicit?: RunBudget,
  request?: RunBudget,
): RunBudget | undefined {
  return mergeRunBudget(cfg, persisted, explicit, request).budget;
}

/** Key-free stored/effective/source view for the settings API and config CLI. */
export function runBudgetSettingsView(
  cfg: Config,
  persisted: PersistedRunBudgetSettings | undefined,
  explicit?: RunBudget,
): RunBudgetSettingsView {
  const { budget, sources } = mergeRunBudget(cfg, persisted, explicit);
  const field = (
    key: "maxTokens" | "maxCostNanoUsd",
    storedKey: "max_tokens" | "max_cost_nano_usd",
  ): RunBudgetFieldView => ({
    persisted: persisted?.[storedKey] ?? null,
    effective: budget?.[key] ?? null,
    source: sources[key],
  });
  return {
    max_tokens: field("maxTokens", "max_tokens"),
    max_cost_nano_usd: field("maxCostNanoUsd", "max_cost_nano_usd"),
    pinned: Object.values(sources).some((source) => source === "config" || source === "options"),
  };
}

/**
 * Fail fast before a run: raise `RunConfigError` listing every gap, so a
 * missing base_url/model surfaces within seconds instead of reaching the
 * network. Ports `config.validate_run_config`; with per-role `endpoints`
 * each role is reported against its own effective settings (the message
 * names the misconfigured role), otherwise against the shared config.
 */
export function validateRunConfig(
  cfg: Config,
  endpoints?: Record<"senior" | "junior", RoleEndpointView | undefined>,
): void {
  const problems = (["senior", "junior"] as const)
    .flatMap((role) => [
      openaiRoleProblem(cfg, role, endpoints?.[role]),
      providerKindProblem(cfg, role, endpoints?.[role]),
    ])
    .filter((problem): problem is string => problem !== null);
  if (problems.length > 0) throw new RunConfigError(problems.join("; "));
}

export function resolveConfig(args: Args = {}): Config {
  const values: Record<string, unknown> = { ...DEFAULTS };
  // Provenance of the run-level provider: both the flag and the env var are
  // explicit operator requests, even when they repeat the built-in default.
  // The TUI needs this to distinguish `--provider openai` from no flag at all.
  const providerExplicit =
    ("provider" in args && args.provider !== undefined && args.provider !== null) ||
    (process.env.TWO_BROTHERS_PROVIDER !== undefined &&
      process.env.TWO_BROTHERS_PROVIDER !== "");

  // Same provenance for the compaction knobs: the server's persisted-section
  // merge must tell "the operator pinned 40000" from "40000 is the default".
  const compactionExplicit: CompactionExplicitFields = {
    thresholdChars: false,
    keepRecentChars: false,
    thresholdTokens: false,
    contextWindow: false,
  };
  const budgetExplicit: RunBudgetExplicitFields = {
    maxTokens: false,
    maxCostNanoUsd: false,
  };

  for (const [field, envName] of Object.entries(ENV_KEYS)) {
    const raw = process.env[envName];
    if (raw === undefined || raw === "") continue;
    values[field] = coerce(field, raw);
    const compactKey = COMPACTION_EXPLICIT_FIELDS[field];
    if (compactKey !== undefined) compactionExplicit[compactKey] = true;
    const budgetKey = RUN_BUDGET_EXPLICIT_FIELDS[field];
    if (budgetKey !== undefined) budgetExplicit[budgetKey] = true;
  }

  for (const field of Object.keys(DEFAULTS)) {
    if (field in args && args[field] !== undefined && args[field] !== null) {
      values[field] = coerce(field, args[field]);
      const compactKey = COMPACTION_EXPLICIT_FIELDS[field];
      if (compactKey !== undefined) compactionExplicit[compactKey] = true;
      const budgetKey = RUN_BUDGET_EXPLICIT_FIELDS[field];
      if (budgetKey !== undefined) budgetExplicit[budgetKey] = true;
    }
  }
  if ("seniorSystem" in args && args.seniorSystem) values.seniorSystem = args.seniorSystem;
  if ("juniorSystem" in args && args.juniorSystem) values.juniorSystem = args.juniorSystem;

  const cfg = values as unknown as Config;
  cfg.providerExplicit = providerExplicit;
  cfg.compactionExplicit = compactionExplicit;
  cfg.budgetExplicit = budgetExplicit;
  if (!["consult", "work", "auto"].includes(cfg.mode)) {
    throw new Error(`invalid mode: ${cfg.mode} (use consult|work|auto)`);
  }
  if (!["openai", "mock"].includes(cfg.provider)) {
    throw new Error(`invalid provider: ${cfg.provider} (use openai|mock)`);
  }
  // A strict enum: an unknown mode would otherwise silently act like `ask` on
  // some surfaces and be ignored on others. Fail before any run starts.
  if (!isApprovalMode(cfg.approvalMode)) {
    throw new Error(
      `invalid approval mode: ${String(cfg.approvalMode)} (use ${APPROVAL_MODES.join("|")})`,
    );
  }
  // An empty per-role kind inherits the run-level kind; a non-empty one must
  // name a family we can actually speak — a typo fails here, before any run.
  for (const [field, value] of [
    ["provider kind", cfg.kind],
    ["senior provider kind", cfg.seniorKind],
    ["junior provider kind", cfg.juniorKind],
  ] as const) {
    if (value === "") continue;
    if (!isProviderKind(value)) {
      throw new Error(`invalid ${field}: ${value} (use ${PROVIDER_KIND_HINT})`);
    }
  }
  // 0 means "unset" for the env-driven per-role caps; the run-level cap is
  // optional and must be a positive integer when present.
  if (cfg.maxTokens !== undefined && (!Number.isFinite(cfg.maxTokens) || cfg.maxTokens <= 0)) {
    throw new Error(
      `invalid max tokens: ${String(cfg.maxTokens)} (use a positive integer; --max-tokens <n>)`,
    );
  }
  for (const [field, value] of [
    ["whole-run token budget", cfg.budgetMaxTokens],
    ["whole-run nano-USD cost budget", cfg.budgetMaxCostNanoUsd],
  ] as const) {
    if (
      value !== undefined &&
      (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    ) {
      throw new Error(
        `invalid ${field}: ${configErrorValue(value)} ` +
          "(use a non-negative safe integer; 0 is an active zero allowance)",
      );
    }
  }
  for (const [field, value] of [
    ["senior max tokens", cfg.seniorMaxTokens],
    ["junior max tokens", cfg.juniorMaxTokens],
  ] as const) {
    if (!Number.isFinite(value) || value < 0) {
      throw new Error(`invalid ${field}: ${String(value)} (use a positive integer or 0 for unset)`);
    }
  }
  // Anthropic extended thinking: 0 = unset (today's byte-identical request).
  // A set budget must be a positive integer and at least the API minimum; the
  // adapter handles the max_tokens relationship (it must exceed the budget)
  // with an honest raised-cap warning, so every surface reaches a valid
  // request without new error plumbing.
  if (!Number.isFinite(cfg.thinkingBudget) || cfg.thinkingBudget < 0) {
    throw new Error(
      `invalid thinking budget: ${String(cfg.thinkingBudget)} ` +
        "(use a positive integer or 0 for unset; --thinking-budget <n>)",
    );
  }
  if (cfg.thinkingBudget > 0 && cfg.thinkingBudget < ANTHROPIC_MIN_THINKING_BUDGET) {
    throw new Error(
      `invalid thinking budget: ${cfg.thinkingBudget} (Anthropic requires at least ` +
        `${ANTHROPIC_MIN_THINKING_BUDGET} tokens; --thinking-budget <n>)`,
    );
  }
  // Per-attempt timeout and the retry budget feed the provider's retry loop
  // (its backoff schedule is an array of `retries` delays), so both must be
  // finite integers in range. Without this, a bare parseInt let "abc" become
  // NaN — silently zero retries, or a timeout the registry could not classify
  // — and an enormous retries value could allocate a huge backoff array
  // before the first request. 0 stays legal for both (single attempt /
  // existing test seams).
  if (
    typeof cfg.timeout !== "number" ||
    !Number.isInteger(cfg.timeout) ||
    cfg.timeout < 0
  ) {
    throw new Error(
      `invalid timeout: ${configErrorValue(cfg.timeout)} ` +
        "(use a non-negative integer of seconds; --timeout <s> / TWO_BROTHERS_TIMEOUT)",
    );
  }
  if (
    typeof cfg.retries !== "number" ||
    !Number.isInteger(cfg.retries) ||
    cfg.retries < 0 ||
    cfg.retries > MAX_CONFIG_RETRIES
  ) {
    throw new Error(
      `invalid retries: ${configErrorValue(cfg.retries)} ` +
        `(use an integer from 0 to ${MAX_CONFIG_RETRIES}; ` +
        "--retries <n> / TWO_BROTHERS_RETRIES)",
    );
  }
  return cfg;
}

/**
 * Render one rejected config value inside an error message, clipped so an
 * enormous env var cannot produce an unbounded diagnostic.
 */
function configErrorValue(value: unknown): string {
  const text = typeof value === "string" ? value : String(value);
  return text.length > 48 ? `${text.slice(0, 48)}…<clipped ${text.length} chars>` : text;
}

/**
 * Every positive compaction budget the resolved config carries, with no
 * enable gate: `force` plus the four budgets, copied only when set. Callers
 * that must act on a *manual* compaction request use this directly (the
 * budgets are meaningful even while auto compaction is off); callers that ask
 * "should this run compact at all?" use {@link compactionSettingsFromConfig}.
 */
export function compactionFieldsFromConfig(cfg: Config): CompactionSettings {
  return {
    ...(cfg.compact ? { force: true } : {}),
    ...(cfg.compactThreshold > 0 ? { thresholdChars: cfg.compactThreshold } : {}),
    ...(cfg.compactKeepRecent > 0 ? { keepRecentChars: cfg.compactKeepRecent } : {}),
    ...(cfg.compactThresholdTokens > 0 ? { thresholdTokens: cfg.compactThresholdTokens } : {}),
    ...(cfg.contextWindow > 0 ? { contextWindow: cfg.contextWindow } : {}),
  };
}

/**
 * Compaction settings derived from the resolved config — the single mapping
 * behind every auto-compaction surface (`run`/`chat`, `tui`, `serve`).
 *
 * `--compact` (and `TWO_BROTHERS_COMPACT`) becomes `force`; the budgets come
 * from {@link compactionFieldsFromConfig}, so the positive-only field mapping
 * exists once. `undefined` when nothing enables compaction is deliberate: the
 * harness then never compacted before this helper and its options stay
 * byte-identical (no default-behavior change). `keepRecentChars` alone does not
 * enable compaction — it only shapes a compaction that some trigger asked for.
 *
 * The `CompactionSettings` import is type-only, so there is no runtime import
 * cycle with `compaction.ts` (which does not import `config.ts`).
 */
export function compactionSettingsFromConfig(cfg: Config): CompactionSettings | undefined {
  if (
    !cfg.compact &&
    cfg.compactThreshold <= 0 &&
    cfg.compactThresholdTokens <= 0 &&
    cfg.contextWindow <= 0
  ) {
    return undefined;
  }
  return compactionFieldsFromConfig(cfg);
}

// ---------------------------------------------------------------------------
// persisted compaction merge (serve runs + manual compaction)
// ---------------------------------------------------------------------------

/**
 * Where one effective compaction budget came from.
 *
 * `preset` is the additive run-level fallback (wave 26): the context window
 * declared by the roles' named provider presets (the smaller of the two). It
 * only ever applies to `context_window` when no explicit flag/env/config value
 * and no persisted `compaction.context_window` is set, and an explicit
 * `ServerOptions.compaction` still owns every field wholesale.
 */
export type CompactionFieldSource =
  | "options"
  | "flag"
  | "persisted"
  | "preset"
  | "absent";

/**
 * One compaction field as the settings API reports it: the stored section
 * value, the value a serve run would actually use, and where that value came
 * from. `effective` is 0 when nothing configures the field; the harness then
 * applies its own documented default (e.g. `DEFAULT_KEEP_RECENT_CHARS` for
 * `keep_recent_chars`), so 0 means "not configured", not "a budget of zero".
 */
export interface CompactionFieldView {
  /** The stored `compaction` section value (0 = not stored). */
  persisted: number;
  /** The merged value a run/manual compaction receives (0 = not configured). */
  effective: number;
  source: CompactionFieldSource;
}

/**
 * The additive `compaction` view on `GET/PUT /api/settings`. Unrelated to the
 * stored section shape: the API uses snake_case fields, each with its stored
 * value, its effective value and a source, so the UI can show an honest
 * "CLI flag wins" state without guessing.
 */
export interface CompactionSettingsView {
  threshold_chars: CompactionFieldView;
  threshold_tokens: CompactionFieldView;
  keep_recent_chars: CompactionFieldView;
  context_window: CompactionFieldView;
  /** `--compact` / `TWO_BROTHERS_COMPACT`: compact once before the run starts. */
  force: boolean;
  /** True when a serve flag/env pin (or `ServerOptions.compaction`) owns a field. */
  pinned: boolean;
}

/** Built-in values a hand-built `Config` may carry without explicit provenance. */
const COMPACTION_DEFAULTS: Record<keyof CompactionExplicitFields, number> = {
  thresholdChars: DEFAULTS.compactThreshold,
  keepRecentChars: DEFAULTS.compactKeepRecent,
  thresholdTokens: DEFAULTS.compactThresholdTokens,
  contextWindow: DEFAULTS.contextWindow,
};

/** A persisted budget reduced to its merge meaning (0 = absent). */
function persistedBudget(value: number | undefined): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/**
 * True when the resolved config explicitly pins this compaction field. Zero is
 * never a pin (it means off/unset and must not shadow a persisted value). With
 * recorded provenance that is exact — even an explicit value equal to the
 * built-in default counts. A hand-built `Config` without provenance falls back
 * to "differs from the built-in default", which is why `resolveConfig` records
 * it (the `keepRecentChars` default is non-zero).
 */
function configPinsCompactionField(
  cfg: Config,
  key: keyof CompactionExplicitFields,
  value: number,
): boolean {
  if (!(Number.isFinite(value) && value > 0)) return false;
  const explicit = cfg.compactionExplicit?.[key];
  if (explicit !== undefined) return explicit;
  return value !== COMPACTION_DEFAULTS[key];
}

interface MergedCompactionFields {
  settings: CompactionSettings;
  sources: Record<keyof CompactionExplicitFields, CompactionFieldSource>;
}

/**
 * The one merge behind serve runs, manual compaction and the settings view.
 *
 * Precedence: an explicit `ServerOptions.compaction` wins wholesale (an embed
 * or test pin, unchanged behavior); otherwise each field independently takes
 * the non-zero CLI-flag/env config value (through
 * {@link compactionFieldsFromConfig}, so the zero/unset mapping exists once),
 * then the persisted `compaction` section value, then — for `context_window`
 * only — the resolved preset window (`presetWindow`, the smaller of the two
 * roles' named-preset windows), then nothing. `--compact`'s `force` rides
 * along from the config layer only — a persisted force is deliberately out of
 * scope.
 */
function mergeCompactionFields(
  cfg: Config,
  persisted: PersistedCompactionSettings | undefined,
  explicit: CompactionSettings | undefined,
  presetWindow = 0,
): MergedCompactionFields {
  if (explicit !== undefined) {
    const settings = { ...explicit };
    const source = (value: number | undefined): CompactionFieldSource =>
      (value ?? 0) > 0 ? "options" : "absent";
    return {
      settings,
      sources: {
        thresholdChars: source(settings.thresholdChars),
        keepRecentChars: source(settings.keepRecentChars),
        thresholdTokens: source(settings.thresholdTokens),
        contextWindow: source(settings.contextWindow),
      },
    };
  }
  const fromConfig = compactionFieldsFromConfig(cfg);
  const stored = persisted ?? {};
  const pick = (
    key: keyof CompactionExplicitFields,
    configValue: number | undefined,
    storedValue: number | undefined,
  ): { value: number; source: CompactionFieldSource } => {
    const flag = configValue ?? 0;
    if (flag > 0 && configPinsCompactionField(cfg, key, flag)) {
      return { value: flag, source: "flag" };
    }
    const saved = persistedBudget(storedValue);
    if (saved > 0) return { value: saved, source: "persisted" };
    // The preset window is the last resort, and only for the window itself:
    // it is derived from the roles' named presets, not a stored run-level
    // value, so it must never shadow a flag/env or persisted choice.
    if (key === "contextWindow" && presetWindow > 0) {
      return { value: presetWindow, source: "preset" };
    }
    return { value: 0, source: "absent" };
  };
  const thresholdChars = pick("thresholdChars", fromConfig.thresholdChars, stored.threshold_chars);
  const keepRecentChars = pick(
    "keepRecentChars",
    fromConfig.keepRecentChars,
    stored.keep_recent_chars,
  );
  const thresholdTokens = pick(
    "thresholdTokens",
    fromConfig.thresholdTokens,
    stored.threshold_tokens,
  );
  const contextWindow = pick("contextWindow", fromConfig.contextWindow, stored.context_window);
  return {
    settings: {
      ...(fromConfig.force ? { force: true } : {}),
      ...(thresholdChars.value > 0 ? { thresholdChars: thresholdChars.value } : {}),
      ...(keepRecentChars.value > 0 ? { keepRecentChars: keepRecentChars.value } : {}),
      ...(thresholdTokens.value > 0 ? { thresholdTokens: thresholdTokens.value } : {}),
      ...(contextWindow.value > 0 ? { contextWindow: contextWindow.value } : {}),
    },
    sources: {
      thresholdChars: thresholdChars.source,
      keepRecentChars: keepRecentChars.source,
      thresholdTokens: thresholdTokens.source,
      contextWindow: contextWindow.source,
    },
  };
}

/**
 * Merged, **ungated** compaction fields for a serve surface: explicit options
 * wholesale, else CLI/env per field, then the persisted section. Callers that
 * must act on an explicit manual compaction request use this (budgets are
 * meaningful while auto compaction is off); a zero result means "nothing
 * configured".
 */
export function compactionFieldsForServe(
  cfg: Config,
  persisted: PersistedCompactionSettings | undefined,
  explicit?: CompactionSettings,
  presetWindow = 0,
): CompactionSettings {
  return mergeCompactionFields(cfg, persisted, explicit, presetWindow).settings;
}

/**
 * Auto-compaction settings for a serve run: {@link compactionFieldsForServe},
 * gated exactly like {@link compactionSettingsFromConfig} — `undefined` when
 * no force and no char/token/window trigger is configured, so a run with
 * nothing configured keeps byte-identical harness options. An explicit
 * `ServerOptions.compaction` is passed through wholesale, never gated.
 */
export function serveCompactionSettings(
  cfg: Config,
  persisted: PersistedCompactionSettings | undefined,
  explicit?: CompactionSettings,
  presetWindow = 0,
): CompactionSettings | undefined {
  if (explicit !== undefined) return { ...explicit };
  const fields = compactionFieldsForServe(cfg, persisted, undefined, presetWindow);
  if (
    !fields.force &&
    (fields.thresholdChars ?? 0) <= 0 &&
    (fields.thresholdTokens ?? 0) <= 0 &&
    (fields.contextWindow ?? 0) <= 0
  ) {
    return undefined;
  }
  return fields;
}

/**
 * The additive settings-API view of the merged compaction configuration (see
 * {@link CompactionSettingsView}). Read-only; it never writes or normalizes
 * the stored section.
 */
export function compactionSettingsView(
  cfg: Config,
  persisted: PersistedCompactionSettings | undefined,
  explicit?: CompactionSettings,
  presetWindow = 0,
): CompactionSettingsView {
  const { settings, sources } = mergeCompactionFields(cfg, persisted, explicit, presetWindow);
  const stored = persisted ?? {};
  const field = (
    key: keyof CompactionExplicitFields,
    storedKey: keyof PersistedCompactionSettings,
  ): CompactionFieldView => ({
    persisted: persistedBudget(stored[storedKey]),
    effective: settings[key] ?? 0,
    source: sources[key],
  });
  return {
    threshold_chars: field("thresholdChars", "threshold_chars"),
    threshold_tokens: field("thresholdTokens", "threshold_tokens"),
    keep_recent_chars: field("keepRecentChars", "keep_recent_chars"),
    context_window: field("contextWindow", "context_window"),
    force: settings.force === true,
    pinned: Object.values(sources).some((source) => source === "flag" || source === "options"),
  };
}

// ---------------------------------------------------------------------------
// provider preset seeds
// ---------------------------------------------------------------------------

/**
 * Seeded provider presets (see `src/presets.ts`): curated well-known
 * endpoints offered on top of the user's stored presets.
 *
 * The server integration is wired: `server.ts` serves
 * `mergeSeedPresets(settingsStore.readProviders())` on `GET /api/providers`,
 * uses the merged table for `provider_ref` validation/resolution and resolves
 * env-backed keys through `presetApiKey(preset)` (the key is never echoed).
 * `SettingsStore.write()` is unchanged — seeds are never persisted, so a
 * stored same-name preset overrides its seed.
 */
export {
  mergeSeedPresets,
  presetApiKey,
  presetById,
  presetIds,
  seedPresets,
  type Preset,
} from "./presets.ts";
