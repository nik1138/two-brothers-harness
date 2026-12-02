/**
 * Stage 2 runtime: role settings and the background run manager. Ports the
 * original prototype's runtime (removed 2026-11-04; see git history).
 *
 * `RuntimeSettings` holds the per-role Senior/Junior provider/model/API-key
 * configuration the operator sets through the UI, overlaying an optional
 * `SettingsStore` (in-memory state is hydrated from the store on construction
 * and written through on `update()` — the TS analogue of the prototype's
 * server-side persistence snapshot). API keys live in memory only: `public()`
 * masks them behind `api_key_set`. Role fields keep the prototype's
 * settings.json field names
 * (`base_url`, `api_key`, `provider_ref`); the overlay target `Config` keeps
 * the TS camelCase names.
 *
 * `RunManager` executes cooperation runs on a **worker pool** (default 2
 * workers, `TWO_BROTHERS_WORKERS` / `workers` option): runs for *different*
 * sessions execute concurrently, while runs for the *same* session stay
 * strictly serialized — the session file is a shared context, so overlapping
 * runs on it would corrupt the envelope sequence (a protocol invariant; the
 * harness itself also holds a same-session mutex). A run submitted while the
 * pool is saturated stays observable in the `queued` state; there is no
 * rejection. Every run emits typed runtime events (`run_status` / `envelope` /
 * tool/approval events / `run_error` / `run_end`) carrying `run_id`/`at`; the
 * buffer is kept in memory so a dropped SSE connection can reconnect with
 * `?after=N`. Terminal records are retained only up to
 * {@link MAX_TERMINAL_RUNS} (see the constant): the buffers of a long-lived
 * backend stay bounded while every active run and the recent run list remain
 * fully replayable. `run_status` covers the approval park too: `waiting` when
 * the run parks on an operator approval, back to `running` once it resolves, so a
 * client watching the stream needs no separate poll for the parked state. An
 * optional `persist` hook (e.g. `RuntimeEventStore.asPersist()`) additionally
 * writes every event to a per-session sidecar file.
 *
 * Concurrency model: Python uses `workers` daemon threads fed from a dispatch
 * queue; here N persistent async worker loops pull from a promise queue — the
 * single-threaded event loop makes every state transition atomic, so no locks
 * are needed. Cancellation is an `AbortController` per run (the `AbortSignal`
 * replaces Python's `threading.Event`).
 */
import { randomUUID } from "node:crypto";

import {
  acceptanceEventProjection,
  acceptanceFailureError,
  type AcceptanceEventProjection,
  type AcceptanceReport,
} from "./acceptance.ts";
import type { Config } from "./config.ts";
import {
  assertCompleteCredentialPair,
  httpUrlOrigin,
  normalizeEndpointBaseUrl,
  resolveCredentialPair,
  sameHttpOrigin,
} from "./credential_origin.ts";
import { normalizeEffortValue, type EffortValue } from "./effort.ts";
import { runFailureUsage, runFailureWarnings } from "./harness.ts";
import { emptyUsage, ProviderAbortError, type UsageTotals } from "./provider.ts";
import type { ApprovalBroker } from "./permissions.ts";
import type { MetricsRegistry } from "./metrics.ts";
import type { RunApprovalBroker, RunEndEvent, RuntimeEvent, UsageByRole } from "./runevents.ts";
import { isCostPromptFamily } from "./cost.ts";
import type { SettingsStore } from "./settings_store.ts";
import type { TokenStreamEvent } from "./runstream.ts";

export const ACTIVE_STATES: ReadonlySet<string> = new Set(["queued", "running", "waiting"]);
export const TERMINAL_STATES: ReadonlySet<string> = new Set(["completed", "failed", "cancelled"]);
const VALID_PROVIDERS: ReadonlySet<string> = new Set(["openai", "mock"]);

/**
 * Bounded terminal-run retention: a `RunManager` keeps at most this many
 * TERMINAL records in memory, on top of every active/queued/waiting run.
 * Chosen from the existing scale expectations: the serve load runner batches
 * at most 50 runs per pass (`MAX_RUNS` in `e2e/serve-load.ts`) and the
 * hermetic scale suites drive hundreds of runs through one manager, so 100
 * retained terminal runs cover the web run list and the run API with
 * headroom while bounding the per-record event buffers (`RunRecord.events`,
 * including the replayed `envelope` tail) a long-lived backend would
 * otherwise accumulate forever.
 *
 * Eviction drops the record from the manager's registry only; an open SSE
 * consumer holding the record keeps a stable object and its `?after` replay
 * stays intact until it disconnects. An evicted id behaves exactly like an
 * id unknown to the in-memory pool: `GET /api/runs/{id}` rebuilds a minimal
 * terminal record from the persisted runtime sidecar where one exists, and
 * returns the documented unknown response otherwise. Eviction runs when a
 * run finishes and on `submit()` — a quiet backend keeps its history until
 * the next run lands or completes.
 */
export const MAX_TERMINAL_RUNS = 100;

/**
 * Run statuses that accept mid-run operator steering (wave 23). Both are
 * honestly steerable: a `running` run drains at its next node boundary /
 * tool-loop iteration; a `waiting` run is parked on an operator approval and
 * drains at the next boundary after the approval resolves. `queued` runs have
 * not started the cooperation cycle (steering there would only pre-seed a run
 * the operator can still cancel) and `TERMINAL_STATES` are over — both are a
 * 409 on the HTTP route. Deliberately NOT `ACTIVE_STATES`: a queued run is
 * observable but not steerable.
 */
export const STEERABLE_STATES: ReadonlySet<string> = new Set(["running", "waiting"]);

/**
 * Largest single steering text accepted (characters, after trimming). Shared
 * with the HTTP route (`POST /api/runs/{run_id}/steer`) so a 400 there and a
 * rejected `RunRecord.steer` agree; deliberately small — a steer is an
 * operator aside, not a new task.
 */
export const STEER_TEXT_MAX_CHARS = 4000;

/**
 * Pending steering texts a run may hold before the operator gets a 409. The
 * harness drains the queue at least once per node boundary / tool-loop
 * iteration, so a full queue means the model call in flight is long; the
 * operator can retry after the next step.
 */
export const STEER_QUEUE_MAX = 8;

/**
 * One run's estimated USD cost (wave 24, web run-cost visibility). A run-level
 * projection only — `total` is the estimate for the run's MERGED usage, so it
 * is computed only when both roles resolve to the same priced model id; every
 * other run reports `null` rather than a fabricated split.
 */
export interface RunCost {
  currency: "USD";
  /** Estimated total in USD (input + output; cache subsets priced honestly). */
  total: number;
  /** The resolved price-table row the model id matched (e.g. `gpt-4o`). */
  model: string;
}

/**
 * One run's estimated USD cost per role (additive, `feat/role-cost-surfaces`).
 * Each half is priced from that role's OWN model identity + split counters via
 * `cost.ts::estimateRoleCostsFromSplit`, so a mixed-model run reports both
 * halves while the merged `cost` keeps its single-model rule and stays `null`.
 * A half is `null` when that role measured no call or its model is unpriced —
 * never `$0` for an unknown model. The whole field is omitted when neither
 * half is priced.
 */
export interface RunCostByRole {
  senior: RunCost | null;
  junior: RunCost | null;
}

/** What a run job returns: decision + errors + optional usage totals + cost. */
export interface RunJobResult {
  cancelled?: boolean;
  decision?: Record<string, unknown>;
  errors?: string[];
  /** Latest executable gate report; absent when the gate was not active. */
  acceptance?: AcceptanceReport;
  usage?: UsageTotals;
  /**
   * Additive per-role split of `usage` (`HarnessResult.usageByRole`). Absent
   * when no provider call was measured, so the record and `run_end` stay
   * merged-only for untracked providers. Each measured half may carry the
   * additive model identity it was measured against.
   */
  usageByRole?: UsageByRole;
  /**
   * Additive per-run cost estimate, or `null` when it cannot be attributed
   * honestly (mixed models, unknown price row, mixed provider families with
   * cache counters). Absent behaves like `null`.
   */
  cost?: RunCost | null;
  /**
   * Additive per-role cost estimate for the split above, or absent/`null` when
   * no half can be priced honestly. Derived from the split's own identity by
   * the job (the only place the resolved config is in scope).
   */
  costByRole?: RunCostByRole | null;
  /**
   * Additive fail-soft warnings (e.g. degraded compaction). Absent when there
   * were none so pre-feature records keep their shape.
   */
  warnings?: string[];
}

export type EnvelopeHook = (message: unknown) => void;
/** Ephemeral live-token listener (the server's SSE bridge); never persisted. */
export type LiveTokenListener = (event: TokenStreamEvent) => void;
/** Push one live token delta to a record's ephemeral listeners (fail-soft). */
export type LiveTokenHook = LiveTokenListener;
// The third argument is additive: a job that declares only `(signal, onEnvelope)`
// stays assignable (fewer parameters are allowed), so existing job builders and
// tests keep compiling unchanged. Only runs created with live tokens enabled
// have a record that fans the tokens out; for every other run `onToken` is a
// no-op at the record.
export type RunJob = (
  signal: AbortSignal,
  onEnvelope: EnvelopeHook,
  onToken: LiveTokenHook,
) => Promise<RunJobResult>;
export type PersistHook = (session: string, event: RuntimeEvent) => void;

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function shortId(): string {
  return randomUUID().replace(/-/g, "").slice(0, 12);
}

// ---------------------------------------------------------------------------
// Role settings (API keys never leave the backend)
// ---------------------------------------------------------------------------

/** One role's effective settings; field names match settings.json. */
export interface RuntimeRoleSettings {
  provider: string;
  model: string;
  base_url: string;
  api_key: string;
  provider_ref: string;
  /** Explicit operator clearance; prevents seed/cross-role key reattachment. */
  api_key_cleared?: boolean;
  /** `""` = provider default; otherwise a model-declared effort token. */
  effort?: string;
}

function emptyRole(): RuntimeRoleSettings {
  return { provider: "", model: "", base_url: "", api_key: "", provider_ref: "", effort: "" };
}

/** Operator-facing role view — no API key material, only whether one is set. */
export interface PublicRuntimeRoleSettings {
  provider: string | null;
  model: string | null;
  base_url: string | null;
  api_key_set: boolean;
  provider_ref: string | null;
  /** null = provider default (no reasoning-effort control is sent). */
  effort: EffortValue | null;
}

export type PublicRuntimeSettings = Record<"senior" | "junior", PublicRuntimeRoleSettings>;
export type RuntimeSettingsSnapshot = Record<"senior" | "junior", RuntimeRoleSettings>;
/** The dedicated helper route has the same fields but is not a protocol role. */
export type PublicRuntimeSubagentSettings = PublicRuntimeRoleSettings;
export type RuntimeSubagentSnapshot = RuntimeRoleSettings;

const ROLE_FIELDS = ["provider", "model", "base_url", "api_key", "provider_ref", "effort"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// Per-role usage attribution (additive; the run record's `usage_by_role`)
// ---------------------------------------------------------------------------

/**
 * Add one raw usage object's counters into `target`, tolerantly: only finite
 * numeric fields are folded, missing fields keep the accumulator's value, and
 * a malformed value contributes nothing (a broken event must never invent a
 * number). `prompt_tokens` stays absent unless some delta reported it, so an
 * OpenAI-compatible aggregate keeps the field's documented omission.
 */
function addUsageCounts(target: UsageTotals, raw: unknown): void {
  if (!isRecord(raw)) return;
  for (const key of [
    "model_calls",
    "input_tokens",
    "output_tokens",
    "cached_tokens",
    "cache_write_tokens",
  ] as const) {
    const value = Number(raw[key]);
    if (Number.isFinite(value)) target[key] = (target[key] ?? 0) + Math.trunc(value);
  }
  if (raw.prompt_tokens !== undefined) {
    const value = Number(raw.prompt_tokens);
    if (Number.isFinite(value)) {
      target.prompt_tokens = (target.prompt_tokens ?? 0) + Math.trunc(value);
    }
  }
}

/**
 * Copy one half's additive model identity (`model`, `family`) when the wire
 * value carries a usable one; absent/blank/malformed fields stay omitted. The
 * identity is never derived here — it is only carried, so an old record or a
 * mock/untracked run stays identity-free instead of gaining a guess.
 */
function copyRoleIdentity(target: UsageByRole["senior"], raw: Record<string, unknown>): void {
  if (typeof raw.model === "string" && raw.model.trim() !== "") target.model = raw.model.trim();
  if (isCostPromptFamily(raw.family)) target.family = raw.family;
}

/**
 * Tolerant read of a `{senior, junior}` usage split (the `run_end`
 * `usage_by_role` / the run record field / `HarnessResult.usageByRole`).
 * Returns null unless at least one half is an object, so a malformed or
 * missing value is omitted rather than rendered as fabricated zeros. A
 * present-but-partial split fills the missing half with zero counters, the
 * same convention the harness uses for a role that made no calls. Each half's
 * additive model identity is carried through when present (`feat/role-cost-surfaces`).
 */
export function normalizeUsageByRole(value: unknown): UsageByRole | null {
  if (!isRecord(value)) return null;
  const senior = isRecord(value.senior) ? value.senior : null;
  const junior = isRecord(value.junior) ? value.junior : null;
  if (senior === null && junior === null) return null;
  const split: UsageByRole = { senior: emptyUsage(), junior: emptyUsage() };
  if (senior !== null) {
    addUsageCounts(split.senior, senior);
    copyRoleIdentity(split.senior, senior);
  }
  if (junior !== null) {
    addUsageCounts(split.junior, junior);
    copyRoleIdentity(split.junior, junior);
  }
  return split;
}

/**
 * Fold one `call_usage` event's usage into a split, pure and incremental (a
 * fresh object each time). An unknown role or malformed usage leaves the
 * current value untouched, so a live record never gains a fabricated half.
 */
export function addCallUsage(
  current: UsageByRole | null,
  role: unknown,
  usage: unknown,
): UsageByRole | null {
  if ((role !== "senior" && role !== "junior") || !isRecord(usage)) return current;
  const split: UsageByRole =
    current === null
      ? { senior: emptyUsage(), junior: emptyUsage() }
      : { senior: { ...current.senior }, junior: { ...current.junior } };
  addUsageCounts(split[role], usage);
  return split;
}

/**
 * Honest recovery of a per-role split from a persisted event stream: sum the
 * sidecar's `call_usage` events per role. Returns null when the stream has
 * none (a pre-feature session), so a rebuilt record stays merged-only instead
 * of reporting a fabricated `0/0` split.
 */
export function usageByRoleFromEvents(
  events: readonly Record<string, unknown>[],
): UsageByRole | null {
  let split: UsageByRole | null = null;
  for (const event of events) {
    if (event.type !== "call_usage") continue;
    split = addCallUsage(split, event.role, event.usage);
  }
  return split;
}


// ---------------------------------------------------------------------------
// Per-role endpoint resolution (Stage 18: python per-role parity)
// ---------------------------------------------------------------------------

/**
 * One role's effective connection settings: which provider implementation to
 * use and the endpoint/key/model it talks to. When consumed by the harness,
 * an empty endpoint inherits the shared credential pair atomically; a URL-only
 * override may inherit a shared key only on the same origin.
 */
export interface RoleEndpoint {
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Explicit no-auth choice; prevents shared credentials from being reattached. */
  apiKeyCleared?: boolean;
  /**
   * Wire flavor when the connection came from a named preset (the preset's
   * `kind`). Unset for env/manual-field sources — consumers fall back to the
   * run-level config kinds. Must follow the preset: a preset's base_url only
   * speaks its own wire format.
   */
  kind?: string;
  /**
   * Additive context window (tokens) when the connection came from a named
   * preset that declares one. Unset for env/manual-field sources and for
   * presets without a window; `0` is never carried (unknown == absent). This
   * only feeds compaction — provider wire requests are unchanged.
   */
  contextWindow?: number;
  /** Per-role reasoning effort; absent = provider default (no control sent). */
  effort?: EffortValue;
}

/** Named provider preset shape the resolver needs (SettingsStore presets qualify). */
export interface EndpointPreset {
  name: string;
  base_url: string;
  api_key: string;
  /** Origin to which the preset's literal/environment credential is bound. */
  credential_origin?: string;
  /** Explicit operator clearance; blocks seed environment-key reattachment. */
  api_key_cleared?: boolean;
  /** Preset wire flavor (anthropic/google/openai-compatible); additive. */
  kind?: string;
  /** Preset context window in tokens (positive; absent = unknown). Additive. */
  context_window?: number;
}

/** Run-level fallbacks for the resolver (flags/env config, before role overlays). */
export interface RoleEndpointDefaults {
  /** Run-level provider (`openai`/`mock`); role settings override it per role. */
  provider?: string;
  seniorModel?: string;
  juniorModel?: string;
}

/** The resolver result: one effective endpoint per role + non-fatal warnings. */
export interface RoleEndpoints {
  senior: RoleEndpoint;
  junior: RoleEndpoint;
  /** Non-fatal problems (e.g. a dangling provider_ref) — warn, never fail. */
  warnings: string[];
}

const SHARED_ENV_PAIR: ReadonlyArray<readonly [string, string]> = [
  ["TWO_BROTHERS_BASE_URL", "TWO_BROTHERS_API_KEY"],
];

function roleEnvPair(role: "senior" | "junior"): readonly [string, string] {
  const prefix = role === "senior" ? "TWO_BROTHERS_SENIOR" : "TWO_BROTHERS_JUNIOR";
  return [`${prefix}_BASE_URL`, `${prefix}_API_KEY`];
}

interface ResolvedPair {
  baseUrl: string;
  apiKey: string;
  kind?: string;
  contextWindow?: number;
  keyCleared: boolean;
}

/** Validate a persisted/manual pair without inventing missing provenance. */
function validatedPair(
  baseUrl: string,
  apiKey: string,
  label: string,
  credentialOrigin?: string,
  keyCleared = false,
): Pick<ResolvedPair, "baseUrl" | "apiKey" | "keyCleared"> {
  const base = baseUrl ? normalizeEndpointBaseUrl(baseUrl, `${label} base URL`) : "";
  const keyed = apiKey.trim() !== "";
  if (keyed && keyCleared) {
    throw new Error(`${label} API key and explicit key clearance are mutually exclusive`);
  }
  if (keyed && !base) {
    throw new Error(`${label} API key has no base URL; set the base URL or explicitly clear the API key`);
  }
  if (
    keyed &&
    credentialOrigin !== undefined &&
    credentialOrigin !== "" &&
    httpUrlOrigin(credentialOrigin, `${label} credential origin`) !==
      httpUrlOrigin(base, `${label} base URL`)
  ) {
    throw new Error(
      `${label} API key is bound to a different endpoint origin; set a replacement API key or explicitly clear it`,
    );
  }
  if (keyed && (credentialOrigin === undefined || credentialOrigin === "")) {
    throw new Error(
      `${label} API key has no verified endpoint origin; set a replacement API key or explicitly clear it`,
    );
  }
  return { baseUrl: base, apiKey: keyed ? apiKey : "", keyCleared: keyCleared && !keyed };
}

/**
 * Resolve one role's effective `(baseUrl, apiKey)` pair. Precedence per role:
 * role env pair (all-or-nothing) > shared env pair (all-or-nothing) > named
 * preset (provider_ref) > role manual fields. A dangling `provider_ref` warns
 * and falls back to the role manual fields.
 */
function resolvePresetPair(
  data: Partial<RuntimeRoleSettings>,
  presets: ReadonlyArray<EndpointPreset>,
  warnings: string[],
  roleLabel: string,
  fallbackLabel: string,
): ResolvedPair {
  const ref = data.provider_ref ?? "";
  if (ref) {
    const preset = presets.find((p) => p.name === ref);
    if (preset) {
      const window =
        typeof preset.context_window === "number" &&
        Number.isSafeInteger(preset.context_window) &&
        preset.context_window > 0
          ? preset.context_window
          : undefined;
      return {
        ...validatedPair(
          preset.base_url,
          preset.api_key,
          `preset "${preset.name}"`,
          preset.credential_origin,
          preset.api_key_cleared === true,
        ),
        kind: preset.kind,
        contextWindow: window,
      };
    }
    warnings.push(
      `provider_ref "${ref}" for the ${roleLabel} has no matching preset; ` +
        `falling back to the ${fallbackLabel}`,
    );
  }
  return {
    ...validatedPair(
      data.base_url ?? "",
      data.api_key ?? "",
      roleLabel,
      data.base_url ? httpUrlOrigin(data.base_url, `${roleLabel} base URL`) : undefined,
      data.api_key_cleared === true,
    ),
  };
}

function resolvePair(
  role: "senior" | "junior",
  snapshot: RuntimeSettingsSnapshot,
  presets: ReadonlyArray<EndpointPreset>,
  env: NodeJS.ProcessEnv,
  warnings: string[],
): ResolvedPair {
  const roleEnv = roleEnvPair(role);
  const roleEnvBase = env[roleEnv[0]] ?? "";
  const roleEnvKey = env[roleEnv[1]] ?? "";
  if (roleEnvBase || roleEnvKey) {
    assertCompleteCredentialPair(roleEnvBase, roleEnvKey, `${role} environment`);
    return {
      baseUrl: normalizeEndpointBaseUrl(roleEnvBase, `${role} environment base URL`),
      apiKey: roleEnvKey,
      keyCleared: false,
    };
  }
  const envBase = env[SHARED_ENV_PAIR[0][0]] ?? "";
  const envKey = env[SHARED_ENV_PAIR[0][1]] ?? "";
  if (envBase || envKey) {
    assertCompleteCredentialPair(envBase, envKey, "shared environment");
    return {
      baseUrl: normalizeEndpointBaseUrl(envBase, "shared environment base URL"),
      apiKey: envKey,
      keyCleared: false,
    };
  }
  const roleData = snapshot[role] ?? ({} as RuntimeRoleSettings);
  return resolvePresetPair(roleData, presets, warnings, `${role} role`, "role's manual fields");
}

/**
 * Effective per-role endpoints: env vars > named preset > role manual fields,
 * with run-level provider/model fallbacks. Empty connections inherit a complete
 * pair from the other role. A missing key may be filled only on the same
 * origin; cross-origin borrowing is refused before provider construction.
 */
export function resolveRoleEndpoints(
  snapshot: RuntimeSettingsSnapshot,
  presets: ReadonlyArray<EndpointPreset>,
  env: NodeJS.ProcessEnv = process.env,
  defaults: RoleEndpointDefaults = {},
  roleProviders = true,
): RoleEndpoints {
  const warnings: string[] = [];
  const endpointFor = (role: "senior" | "junior"): RoleEndpoint & { keyCleared: boolean } => {
    const roleData = snapshot[role] ?? ({} as RuntimeRoleSettings);
    const pair = resolvePair(role, snapshot, presets, env, warnings);
    const provider = (roleProviders ? roleData.provider : "") || defaults.provider || "";
    const model = roleData.model || (role === "senior" ? defaults.seniorModel : defaults.juniorModel) || "";
    const effort = normalizeEffortValue(roleData.effort);
    return {
      provider,
      baseUrl: pair.baseUrl,
      apiKey: pair.apiKey,
      model,
      keyCleared: pair.keyCleared,
      ...(effort ? { effort } : {}),
      ...(pair.kind ? { kind: pair.kind } : {}),
      ...(pair.contextWindow !== undefined ? { contextWindow: pair.contextWindow } : {}),
    };
  };
  const senior = endpointFor("senior");
  const junior = endpointFor("junior");
  if (!senior.baseUrl && junior.baseUrl) {
    senior.baseUrl = junior.baseUrl;
    senior.kind = junior.kind;
    if (!senior.keyCleared) senior.apiKey = junior.apiKey;
  }
  if (!junior.baseUrl && senior.baseUrl) {
    junior.baseUrl = senior.baseUrl;
    junior.kind = senior.kind;
    if (!junior.keyCleared) junior.apiKey = senior.apiKey;
  }
  for (const role of ["senior", "junior"] as const) {
    const borrowing = role === "senior" ? senior : junior;
    const source = role === "senior" ? junior : senior;
    if (!borrowing.apiKey && !borrowing.keyCleared && source.apiKey && borrowing.baseUrl && source.baseUrl) {
      if (!sameHttpOrigin(borrowing.baseUrl, source.baseUrl)) {
        throw new Error(
          `${role} has no API key for its endpoint origin; ` +
            "set that role's API key or explicitly clear it — credentials are not borrowed across origins",
        );
      }
      borrowing.apiKey = source.apiKey;
    }
  }
  const seniorPublic: RoleEndpoint = {
    ...senior,
    apiKeyCleared: senior.keyCleared || undefined,
  };
  const juniorPublic: RoleEndpoint = {
    ...junior,
    apiKeyCleared: junior.keyCleared || undefined,
  };
  return { senior: seniorPublic, junior: juniorPublic, warnings };
}

/**
 * Resolve the dedicated helper route. Unlike the two protocol roles it has no
 * per-role env pair: a named preset (`provider_ref`) or the route's manual
 * fields supply the connection, with the run-level provider fallback. The
 * resolved model is exactly what the operator configured — an empty model
 * stays empty here; the runtime default (the Junior role's current model) is
 * applied by the harness at spawn time, never by this resolver, so the
 * resolved endpoint always reflects the persisted route. Returns null when
 * the operator never configured a route (no ref, base URL or model), so the
 * harness keeps its existing `role` argument fallback.
 */
export function resolveSubagentEndpoint(
  settings: Partial<RuntimeSubagentSnapshot> | undefined,
  presets: ReadonlyArray<EndpointPreset>,
  defaults: RoleEndpointDefaults = {},
  warnings: string[] = [],
): RoleEndpoint | null {
  const data = settings ?? emptyRole();
  const ref = data.provider_ref ?? "";
  if (!ref && !data.base_url && !data.model) return null;
  const pair = resolvePresetPair(
    data,
    presets,
    warnings,
    "subagent route",
    "route's manual fields",
  );
  const provider = data.provider || defaults.provider || "";
  const model = data.model || "";
  const effort = normalizeEffortValue(data.effort);
  return {
    provider,
    baseUrl: pair.baseUrl,
    apiKey: pair.apiKey,
    apiKeyCleared: pair.keyCleared || undefined,
    model,
    ...(effort ? { effort } : {}),
    ...(pair.kind ? { kind: pair.kind } : {}),
    ...(pair.contextWindow !== undefined ? { contextWindow: pair.contextWindow } : {}),
  };
}

/**
 * The run-level context window implied by the resolved per-role presets, in
 * tokens.
 *
 * The smaller of the two non-zero preset windows (compacting at the smaller
 * model's limit is the safe choice: a summary sized for the larger window can
 * overflow the smaller one). When only one role's preset declares a window,
 * that window is used; when neither does (or the connection came from env or
 * manual fields), the result is 0 = unknown. This is a fallback only — an
 * explicit run-level flag/env or a persisted `compaction.context_window`
 * always wins (see `config.ts::mergeCompactionFields`).
 */
export function presetContextWindow(
  endpoints:
    | {
        senior?: { contextWindow?: number };
        junior?: { contextWindow?: number };
      }
    | null
    | undefined,
): number {
  const windows = [endpoints?.senior?.contextWindow, endpoints?.junior?.contextWindow].filter(
    (value): value is number =>
      typeof value === "number" && Number.isSafeInteger(value) && value > 0,
  );
  return windows.length > 0 ? Math.min(...windows) : 0;
}

/**
 * In-memory Senior/Junior model/provider settings over an optional
 * `SettingsStore`. Python keeps `RuntimeSettings` purely in memory and lets
 * the server persist a snapshot; folding the store in here keeps that
 * contract in one place (env-pinned stripping stays in `SettingsStore.write`).
 *
 * The shared plugin selection is deliberately **not** role settings: it
 * lives in the store's top-level `plugins` list and is held by the server
 * (`createServer`), which re-persists it explicitly. `update()` writes the
 * role snapshot with `plugins` omitted, which `SettingsStore.write` preserves
 * (and normalizes, migrating legacy per-role sections on save).
 */
export class RuntimeSettings {
  private senior: RuntimeRoleSettings = emptyRole();
  private junior: RuntimeRoleSettings = emptyRole();
  /** Dedicated helper route; empty = the tool's role fallback. */
  private subagent: RuntimeRoleSettings = emptyRole();
  private readonly store: SettingsStore | null;

  constructor(store: SettingsStore | null = null) {
    this.store = store;
    if (store !== null) {
      const snapshot = store.read();
      for (const role of ["senior", "junior"] as const) {
        const saved = snapshot[role];
        if (saved === undefined) continue;
        for (const field of ROLE_FIELDS) {
          const value = saved[field];
          if (typeof value === "string" && value) this[role][field] = value;
        }
        this[role].api_key_cleared = saved.api_key_cleared === true;
      }
      const savedSubagent = store.readSubagent();
      for (const field of ROLE_FIELDS) {
        const value = savedSubagent[field];
        if (typeof value === "string" && value) this.subagent[field] = value;
      }
      this.subagent.api_key_cleared = savedSubagent.api_key_cleared === true;
    }
  }

  /** Operator-facing view — no API key material, only whether one is set. */
  public(): PublicRuntimeSettings {
    return { senior: this.viewOf(this.senior), junior: this.viewOf(this.junior) };
  }

  /** Operator-facing view of the dedicated helper route. */
  publicSubagent(): PublicRuntimeSubagentSettings {
    return this.viewOf(this.subagent);
  }

  private viewOf(rs: RuntimeRoleSettings): PublicRuntimeRoleSettings {
    return {
      provider: rs.provider || null,
      model: rs.model || null,
      base_url: rs.base_url || null,
      api_key_set: Boolean(rs.api_key),
      provider_ref: rs.provider_ref || null,
      effort: normalizeEffortValue(rs.effort),
    };
  }

  /**
   * Full in-memory view **including api_key** — persistence input only;
   * never serialize this into an API response.
   */
  snapshot(): RuntimeSettingsSnapshot {
    const copy = (rs: RuntimeRoleSettings): RuntimeRoleSettings => ({ ...rs });
    return { senior: copy(this.senior), junior: copy(this.junior) };
  }

  /** Full in-memory helper route **including api_key** — persistence only. */
  snapshotSubagent(): RuntimeSubagentSnapshot {
    return { ...this.subagent };
  }

  /**
   * Patch role fields in memory only; invalid providers are rejected exactly
   * like `update()`. Used for the startup env overlay when the persisted store
   * was written by a newer release and is read-only for this one.
   */
  applyInMemory(data: unknown): void {
    const next = this.patchedRoles(data);
    this.senior = next.senior;
    this.junior = next.junior;
  }

  private patchedRoles(data: unknown): RuntimeSettingsSnapshot {
    const senior = { ...this.senior };
    const junior = { ...this.junior };
    if (isRecord(data)) {
      for (const [role, target] of [["senior", senior], ["junior", junior]] as const) {
        const patch = data[role];
        if (isRecord(patch)) this.applyRoleFields(target, patch);
      }
    }
    return { senior, junior };
  }

  /** Validate the helper patch without mutating any in-memory route. */
  validateSubagentPatch(data: unknown): void {
    if (!isRecord(data)) return;
    this.applyRoleFields({ ...this.subagent }, data);
  }

  /** Patch the dedicated helper route in memory only (env overlay/test seam). */
  applySubagentInMemory(data: unknown): void {
    if (!isRecord(data)) return;
    this.applyRoleFields(this.subagent, data);
  }

  private applyRoleFields(target: RuntimeRoleSettings, patch: Record<string, unknown>): void {
    const oldBase = target.base_url;
    const baseTouched = typeof patch.base_url === "string";
    const typedKey = typeof patch.api_key === "string" && patch.api_key.trim() !== "";
    const clearTouched = patch.clear_api_key !== undefined && patch.clear_api_key !== null;
    if (clearTouched && typeof patch.clear_api_key !== "boolean") {
      throw new Error("clear_api_key must be a boolean");
    }
    if (patch.clear_api_key === true && typedKey) {
      throw new Error("api_key and clear_api_key cannot be used together");
    }
    for (const field of ROLE_FIELDS) {
      const value = patch[field];
      if (value === undefined || value === null) continue;
      if (field === "provider" && !VALID_PROVIDERS.has(String(value))) {
        throw new Error(`invalid provider: ${String(value)} (use openai|mock)`);
      }
      if (field === "effort") {
        const effort = normalizeEffortValue(value);
        if (String(value) !== "" && effort === null) {
          throw new Error(
            `invalid effort: ${String(value)} (use the model's reported level, or empty for the provider default)`,
          );
        }
        target.effort = effort ?? "";
        continue;
      }
      // A blank form value means "unchanged". Clearance is an explicit action.
      if (field === "api_key" && typeof value === "string" && value.trim() === "") continue;
      target[field] = field === "base_url" ? String(value).trim() : String(value);
    }
    if (patch.clear_api_key === true) {
      target.api_key = "";
      target.api_key_cleared = true;
    } else if (typedKey) {
      target.api_key_cleared = false;
    }
    if (!baseTouched && !typedKey && patch.clear_api_key !== true) return;
    const base = target.base_url
      ? normalizeEndpointBaseUrl(target.base_url, "role base URL")
      : "";
    if (target.api_key && !base) {
      throw new Error("role API key has no base URL; set the base URL or explicitly clear the API key");
    }
    if (base) target.base_url = base;
    if (baseTouched && target.api_key && !typedKey && patch.clear_api_key !== true) {
      if (!oldBase || !sameHttpOrigin(oldBase, base)) {
        throw new Error(
          "a role base URL change requires a replacement API key or explicit clear_api_key; " +
            "the existing credential is bound to its previous origin",
        );
      }
    }
    if (typedKey && !base) {
      throw new Error("role API key has no base URL; set the base URL or explicitly clear the API key");
    }
  }

  /** Patch role fields; invalid providers are rejected; persists when backed. */
  update(data: unknown): PublicRuntimeSettings {
    const next = this.patchedRoles(data);
    this.store?.write(next);
    this.senior = next.senior;
    this.junior = next.junior;
    return this.public();
  }

  /** Patch the dedicated helper route and persist it with the roles. */
  updateSubagent(data: unknown): PublicRuntimeSubagentSettings {
    const next = { ...this.subagent };
    if (isRecord(data)) this.applyRoleFields(next, data);
    this.store?.write(this.snapshot(), undefined, undefined, next);
    this.subagent = next;
    return this.publicSubagent();
  }

  /**
   * Overlay stored settings on a run config (unset fields keep their value):
   * models per role, provider per role (when `allowProvider`), and the
   * connection fields onto the shared ones — senior first, then junior,
   * matching Python's loop order. The server no longer uses the connection
   * overlay (Stage 18, design decision 4): effective per-role endpoints come
   * from `resolveRoleEndpoints` instead. Kept for legacy callers; the
   * shared-config fallback now lives in the resolver's cross-role gap fill.
   */
  apply(cfg: Config, allowProvider = true): Config {
    for (const role of ["senior", "junior"] as const) {
      const rs = this[role];
      if (rs.model) {
        if (role === "senior") cfg.seniorModel = rs.model;
        else cfg.juniorModel = rs.model;
      }
      if (rs.base_url || rs.api_key) {
        const pair = resolveCredentialPair(
          { baseUrl: rs.base_url, apiKey: rs.api_key },
          { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey },
          `${role} role`,
          rs.api_key_cleared === true,
        );
        cfg.baseUrl = pair.baseUrl;
        cfg.apiKey = pair.apiKey;
      }
      if (allowProvider && rs.provider) cfg.provider = rs.provider;
    }
    return cfg;
  }
}

// ---------------------------------------------------------------------------
// Background run manager
// ---------------------------------------------------------------------------

/** One submitted run. Active state is in-memory for the process lifetime; a
 * terminal record may later be evicted under the manager's
 * {@link MAX_TERMINAL_RUNS} retention bound (the record object itself is
 * never mutated — consumers already holding it keep a consistent view). */
export class RunRecord {
  readonly runId: string;
  readonly session: string;
  readonly task: string;
  /**
   * Effective run mode (`consult`/`work`/`auto`), or "" when the submitter
   * supplied none and the config default could not be resolved.
   */
  readonly mode: string;
  created = nowSeconds();
  status = "queued";
  started = 0;
  finished = 0;
  error = "";
  decision: Record<string, unknown> | null = null;
  /** Bounded executable-gate outcome; null when the gate was not active. */
  acceptance: AcceptanceEventProjection | null = null;
  usage: UsageTotals = emptyUsage();
  /**
   * Additive per-role split of `usage`, accumulated from this run's
   * `call_usage` events and replaced by the job's authoritative split when it
   * reports one. Null until a measured call exists; `public()` then omits
   * `usage_by_role` entirely (merged-only record, as before the feature).
   */
  usageByRole: UsageByRole | null = null;
  /**
   * Additive run cost estimate (wave 24); `null` until the job reports one —
   * unknown stays unknown, never `$0`. Returned by `public()` on every record
   * so the web footer can render it or omit the segment honestly.
   */
  cost: RunCost | null = null;
  /**
   * Additive per-role cost estimate (`feat/role-cost-surfaces`); `null` until
   * the job reports one. `public()` omits `cost_by_role` entirely when null so
   * an unpriced/old run keeps its historical record shape.
   */
  costByRole: RunCostByRole | null = null;
  /** Additive fail-soft warnings (e.g. degraded compaction). */
  warnings: string[] = [];
  readonly events: RuntimeEvent[] = [];
  readonly controller = new AbortController();
  readonly done: Promise<boolean>;
  job: RunJob | null = null;
  /** Set by the submitter (the server's analogue); stop() denyAll()s it. */
  approvals: RunApprovalBroker | ApprovalBroker | null = null;
  /** Bounded pending operator steering texts, oldest first (in-memory only). */
  private readonly _steering: Array<{ text: string; onApplied?: () => void }> = [];
  /**
   * Steering entries already returned by `drainSteering()` and waiting for the
   * harness to report that they were actually appended. `noteSteeringApplied`
   * resolves the matching callback; terminal cleanup drops them without
   * invoking (the harness accounts cap drops via its own steering_dropped
   * event, and an undrained queue is counted in `_steeringUnused`).
   */
  private readonly _drainedSteering: Array<{ text: string; onApplied?: () => void }> = [];
  /**
   * Bounded steering texts discarded because the record reached a terminal
   * state (or was drained while terminal) before the harness could apply them.
   * Folded into `public().steering_dropped`, so a text accepted during the
   * final model call is never lost without accounting (it is not appended to
   * the transcript either: the cycle that could apply it already ended).
   */
  private _steeringUnused = 0;

  private _resolveDone!: (finished: boolean) => void;
  private _doneFlag = false;
  /**
   * Ephemeral live-token fan-out (SSE only). Never persisted: tokens bypass
   * `events`, the runtime sidecar and `public()`. Closed on `finish()`, so a
   * listener registered after the terminal state is never called.
   */
  private readonly _liveTokenListeners = new Set<LiveTokenListener>();
  private _liveTokensOpen: boolean;

  constructor(runId: string, session: string, task: string, mode = "", liveTokens = false) {
    this.runId = runId;
    this.session = session;
    this.task = task;
    this.mode = mode;
    this._liveTokensOpen = liveTokens;
    this.done = new Promise<boolean>((resolve) => {
      this._resolveDone = resolve;
    });
  }

  /** Signal observed by the job for cooperative cancellation. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /**
   * Subscribe to this run's live token deltas. Returns an idempotent
   * unsubscribe. Only runs submitted with live tokens enabled ever fan out;
   * a run without them (or one already terminal) returns a no-op unsubscribe
   * and never calls the listener. Multiple listeners are supported — the
   * server's SSE route is one per open connection.
   */
  onLiveToken(listener: LiveTokenListener): () => void {
    if (!this._liveTokensOpen) return () => {};
    this._liveTokenListeners.add(listener);
    return () => {
      this._liveTokenListeners.delete(listener);
    };
  }

  /**
   * Push one token to every live listener, fail-soft: a throwing listener is
   * isolated from the other listeners and from the run, and a listener added
   * or removed during the fan-out cannot corrupt the iteration. No-op once the
   * run is terminal (or when live tokens were never enabled).
   *
   * @internal Used by the RunManager job plumbing and the SSE bridge; tokens
   * are deliberately outside `events`/the sidecar.
   */
  emitLiveToken(event: TokenStreamEvent): void {
    if (!this._liveTokensOpen) return;
    for (const listener of [...this._liveTokenListeners]) {
      try {
        listener(event);
      } catch {
        // a broken SSE consumer never breaks the run
      }
    }
  }

  /** Drop every live listener; a terminal run accepts no token writes. */
  private _closeLiveTokens(): void {
    this._liveTokensOpen = false;
    this._liveTokenListeners.clear();
  }

  /** Terminal-state notification; resolves `true` once, like `threading.Event`. */
  finish(): void {
    if (this._doneFlag) return;
    // Terminal first: no token frame may follow run_end, and listeners are
    // dropped so a late token (or a late subscriber) is a no-op.
    this._closeLiveTokens();
    this._doneFlag = true;
    // Nothing will ever drain a terminal run's steering queue, so it must not
    // outlive the run: the texts are dropped with the record (a later `steer`
    // cannot revive them, and `public()` reports no pending text). The drop is
    // accounted, not silent: the leftover count is folded into the record's
    // `steering_dropped` view, so a text accepted while the final call was in
    // flight is reported exactly like a text dropped at the per-run cap.
    // Drained callbacks are also dropped without invoking: the harness either
    // already applied them, dropped them at the per-run cap (accounted by its
    // own steering_dropped event), or the run ended before it could report.
    this._steeringUnused += this._steering.length;
    this._steering.length = 0;
    this._drainedSteering.length = 0;
    this._resolveDone(true);
  }

  /** Synchronous terminal-state probe (the SSE endpoint's `done.is_set()`). */
  get isDone(): boolean {
    return this._doneFlag;
  }

  // -- mid-run operator steering (wave 23) ------------------------------------

  /** How many steer texts are waiting for the harness to pick up. */
  get pendingSteering(): number {
    return this._steering.length;
  }

  /**
   * Queue one operator steering text: trimmed, non-empty, at most
   * {@link STEER_TEXT_MAX_CHARS}, accepted only while the run is active (not
   * aborted, not terminal) and while the queue is below {@link STEER_QUEUE_MAX}.
   * Returns true when accepted. The optional `onApplied` callback fires once
   * (fail-soft) when the harness reports that this exact text was actually
   * appended to the run context via `noteSteeringApplied`; it is never invoked
   * on terminal drops, cap drops, or a run that ends before applying the text.
   * The harness drains in submission order at the next node boundary / tool-loop
   * iteration (`drainSteering`); this method never touches the context or the
   * events — the envelope appears only when the harness actually appends it. A
   * stopped/finished run refuses here, so a text can never be accepted into a
   * queue nothing will drain.
   */
  steer(text: unknown, onApplied?: () => void): boolean {
    if (this._doneFlag || this.signal.aborted) return false;
    if (typeof text !== "string") return false;
    const trimmed = text.trim();
    if (trimmed === "" || trimmed.length > STEER_TEXT_MAX_CHARS) return false;
    if (this._steering.length >= STEER_QUEUE_MAX) return false;
    this._steering.push(onApplied ? { text: trimmed, onApplied } : { text: trimmed });
    return true;
  }

  /**
   * Drain the pending steering texts in submission order (the
   * `HarnessOptions.steering` callback). Returns-and-clears, matching the
   * harness's drain-once contract. Drained entries move to an internal applied
   * wait-list so `noteSteeringApplied` can resolve their callbacks. A
   * terminal/cancelled run drains to an empty list and drops whatever was still
   * queued or waiting for applied confirmation: nothing may be appended after
   * the cycle ended, and callbacks are never invoked on such drops.
   */
  drainSteering(): string[] {
    if (this._doneFlag || this.signal.aborted) {
      // Nothing may be appended after the cycle ended: the leftovers are
      // dropped unused and counted on the public view (never silently).
      // Drained callbacks are also dropped without invoking.
      this._steeringUnused += this._steering.length;
      this._steering.length = 0;
      this._drainedSteering.length = 0;
      return [];
    }
    const drained = this._steering.splice(0, this._steering.length);
    this._drainedSteering.push(...drained);
    return drained.map((entry) => entry.text);
  }

  /**
   * True while this exact text is still queued for the next drain. A text that
   * was already drained (applied, awaiting `noteSteeringApplied`, or dropped at
   * the harness cap) is not pending: callers use this to avoid treating a
   * cap-dropped force as still in flight.
   */
  hasQueuedSteering(text: string): boolean {
    const trimmed = text.trim();
    return this._steering.some((entry) => entry.text === trimmed);
  }

  /**
   * Mark one drained steering text as actually appended by the harness. Finds
   * the first matching drained entry, invokes its `onApplied` callback
   * (swallowing a throwing callback), and removes it. Idempotent/no-op for
   * unknown or already-finished records.
   */
  noteSteeringApplied(text: string): void {
    if (this._doneFlag) return;
    const index = this._drainedSteering.findIndex((entry) => entry.text === text);
    if (index < 0) return;
    const [entry] = this._drainedSteering.splice(index, 1);
    if (!entry?.onApplied) return;
    try {
      entry.onApplied();
    } catch {
      // An applied callback must never break the harness/run accounting.
    }
  }

  public(): Record<string, unknown> {
    const out: Record<string, unknown> = {
      run_id: this.runId,
      session: this.session,
      task: this.task,
      mode: this.mode,
      status: this.status,
      created: this.created,
      started: this.started,
      finished: this.finished,
    };
    if (this.error) out.error = this.error;
    if (this.decision !== null) out.decision = this.decision;
    if (this.acceptance !== null) {
      out.acceptance = {
        ...this.acceptance,
        checks: this.acceptance.checks.map((check) => ({ ...check })),
      };
    }
    out.usage = { ...this.usage };
    // Additive per-role split (feat/usage-surfaces): present only when a
    // measured call exists, so a pre-feature or untracked run keeps the
    // historical merged-only record byte-for-byte.
    if (this.usageByRole !== null) {
      out.usage_by_role = {
        senior: { ...this.usageByRole.senior },
        junior: { ...this.usageByRole.junior },
      };
    }
    // Additive run cost (wave 24): always present, honestly null when the run
    // is not attributable to one priced model (mirrors the CLI/TUI rule).
    out.cost = this.cost === null ? null : { ...this.cost };
    // Additive per-role cost (`feat/role-cost-surfaces`): derived from the
    // split's own model identity, so it is a RECORD projection like `cost` and
    // deliberately absent from the event stream. Omitted when no half prices.
    if (this.costByRole !== null) {
      out.cost_by_role = {
        senior: this.costByRole.senior === null ? null : { ...this.costByRole.senior },
        junior: this.costByRole.junior === null ? null : { ...this.costByRole.junior },
      };
    }
    if (this.warnings.length > 0) out.warnings = [...this.warnings];
    // Mid-run steering honesty (wave 23): a client polling the record learns
    // that texts were dropped at the per-run harness cap (aggregated from the
    // typed events), that texts are still waiting, or that accepted texts were
    // discarded unused when the run went terminal before the harness could
    // drain them — no extra route and no faked event. All fields are additive
    // and only present when they carry information.
    let steeringDropped = this._steeringUnused;
    for (const event of this.events) {
      if (event.type === "steering_dropped") steeringDropped += event.dropped;
    }
    if (steeringDropped > 0) out.steering_dropped = steeringDropped;
    if (!this._doneFlag && this._steering.length > 0) out.steering_pending = this._steering.length;
    // Auto-mode routing honesty (additive): the effective route and its reason
    // are derived from the persisted `auto_route` event exactly like
    // steering_dropped, so they survive a sidecar-rebuilt terminal record after
    // a backend restart. `mode` keeps reporting the REQUESTED mode ("auto");
    // the route is the new additive field. Absent on non-auto runs and on
    // pre-feature sidecars — old clients ignore it.
    for (const event of this.events) {
      if (event.type === "auto_route") {
        out.route = event.route;
        out.route_reason = event.reason;
        break;
      }
    }
    return out;
  }

  emit(event: RuntimeEvent): void {
    this.events.push(event);
  }
}

/** Minimal promise FIFO: workers block on `take()` until a record appears. */
class DispatchQueue {
  private readonly _items: RunRecord[] = [];
  private readonly _waiters: Array<(record: RunRecord) => void> = [];

  put(record: RunRecord): void {
    const waiter = this._waiters.shift();
    if (waiter !== undefined) waiter(record);
    else this._items.push(record);
  }

  take(): Promise<RunRecord> {
    const item = this._items.shift();
    if (item !== undefined) return Promise.resolve(item);
    return new Promise<RunRecord>((resolve) => {
      this._waiters.push(resolve);
    });
  }
}

/**
 * Why one steering attempt was rejected (the HTTP route maps these onto its
 * honest 400/404/409 contract):
 * - `unknown_run` — no such in-memory run (404);
 * - `not_active` — the run is queued or terminal, so no cooperation cycle can
 *   apply the text (409, with the run's real status);
 * - `queue_full` — {@link STEER_QUEUE_MAX} texts are already pending (409);
 * - `invalid_text` — empty/oversized/non-string text (400; the route rejects
 *   these before calling the manager, this is the defensive result).
 */
export type SteerRejection = "unknown_run" | "not_active" | "queue_full" | "invalid_text";

/** One `RunManager.steer` outcome: accepted (+ pending count) or a rejection. */
export interface SteerResult {
  accepted: boolean;
  /** The targeted record, or null for `unknown_run`. */
  record: RunRecord | null;
  /** Pending steering texts after this call (the accepted 200's `pending`). */
  pending: number;
  /** Set exactly when `accepted` is false. */
  reason?: SteerRejection;
}

/**
 * Why a queued-run force was rejected:
 * - `unknown_run` — no such in-memory run;
 * - `not_queued` — the target exists but is not currently queued;
 * - `no_active_run` — the target session has no running/waiting run to receive it;
 * - `queue_full` — the active run's steering queue is at capacity;
 * - `invalid_text` — the queued task is empty or over {@link STEER_TEXT_MAX_CHARS};
 * - `already_forced` — the queued task was already steered into a still-active run.
 */
export type ForceQueuedRejection =
  | "unknown_run"
  | "not_queued"
  | "no_active_run"
  | "queue_full"
  | "invalid_text"
  | "already_forced";

/** Outcome of `RunManager.forceQueued`: steer a queued task into the active run. */
export interface ForceQueuedResult {
  accepted: boolean;
  /** The queued run record, or null for `unknown_run`. */
  record: RunRecord | null;
  /** The active running/waiting run that received (or would receive) the text. */
  into: RunRecord | null;
  /** Pending steering texts on the active run after this call. */
  pending: number;
  /** Set exactly when `accepted` is false. */
  reason?: ForceQueuedRejection;
}

/**
 * Why a queued-run promotion was rejected:
 * - `unknown_run` — no such in-memory run (404);
 * - `not_queued` — the target exists but is not currently queued (409, with the
 *   record's real status);
 * - `not_pending` — the target is still `queued` but its record already left the
 *   waiting FIFO (a worker loop has taken it: it is starting, so it can no
 *   longer be reordered — 409).
 */
export type PromoteQueuedRejection = "unknown_run" | "not_queued" | "not_pending";

/** Outcome of `RunManager.promoteQueued`: move a queued task to its session's front. */
export interface PromoteQueuedResult {
  accepted: boolean;
  /** The queued run record, or null for `unknown_run`. */
  record: RunRecord | null;
  /**
   * 1-based position in the session's waiting queue after this call: `1` on
   * acceptance, `0` when nothing was reordered (`accepted` false).
   */
  position: number;
  /** Set exactly when `accepted` is false. */
  reason?: PromoteQueuedRejection;
}

/**
 * Worker-pool background runner; run state is in-memory for the process
 * lifetime (Python parity).
 *
 * Runs are dispatched to `workers` async worker loops. Two scheduling rules:
 * a run starts only when a worker slot is free *and* no other run for the
 * same session is in flight — same-session runs stay strictly serialized
 * because the session file is a shared context (envelope `seq` continuity is
 * a protocol invariant, and the harness holds its own same-session mutex as
 * a second line of defence). A run that cannot be dispatched yet stays in
 * `queued` state; there is no rejection.
 *
 * `persist(session, event)` — when given — writes every typed event to the
 * session's runtime sidecar (best effort; a failing sink never breaks a run).
 *
 * Live token deltas are a separate, deliberately EPHEMERAL channel: a run
 * submitted with `streamTokens` fans provider `token` stream events out to
 * `RunRecord.onLiveToken` subscribers (the server's SSE bridge), in memory
 * only. They never enter `record.events`, the sidecar, `public()` or the
 * replayable `?after` cursor, and the registry is closed at `finish()`.
 *
 * Mid-run operator steering is likewise in-memory only: `steer(runId, text)`
 * queues a bounded text on the run's `RunRecord`; the job's harness drains it
 * and appends an ordinary envelope (see `RunRecord.steer`/`drainSteering`).
 * The manager never emits an early event for a queued text.
 *
 * Terminal-run retention is bounded ({@link MAX_TERMINAL_RUNS}): every
 * active/queued/waiting run is kept, plus the most recent terminal records;
 * older terminal records are evicted from the registry on submit (their
 * sidecar persistence and any open consumer's replay are unaffected — see
 * `_pruneTerminalRuns`).
 */
export class RunManager {
  private readonly _workers: number;
  private readonly _records = new Map<string, RunRecord>();
  private readonly _order: string[] = [];
  private readonly _pending: RunRecord[] = [];
  private readonly _activeSessions = new Set<string>();
  private _inflight = 0;
  private readonly _dispatch = new DispatchQueue();
  private _workerLoops = 0;
  private readonly _persist: PersistHook | null;
  private readonly _metrics: MetricsRegistry | null;
  /** queued run id -> active run id for force-queued requests awaiting apply. */
  private readonly _forcedInto = new Map<string, string>();

  constructor(options: { persist?: PersistHook; workers?: number; metrics?: MetricsRegistry } = {}) {
    const fromEnv = Number.parseInt(process.env.TWO_BROTHERS_WORKERS ?? "", 10);
    const configured = options.workers ?? (Number.isFinite(fromEnv) ? fromEnv : 2);
    // Python parity: max(1, int(workers)) - 0/negative clamp to 1
    this._workers = Number.isFinite(configured) ? Math.max(1, configured) : 2;
    this._persist = options.persist ?? null;
    this._metrics = options.metrics ?? null;
    this._syncRunGauges();
  }

  // -- submission / queries ---------------------------------------------------

  /**
   * Submit a background run. `options.streamTokens` opts this record into the
   * ephemeral live-token fan-out (`onLiveToken`/`emitLiveToken`); the job is
   * always handed an `onToken` hook, but a record without that flag silently
   * drops it, so only runs that asked for streaming reach SSE listeners.
   */
  submit(
    task: string,
    session: string,
    job: RunJob,
    mode = "",
    options: { streamTokens?: boolean } = {},
  ): RunRecord {
    const record = new RunRecord(
      shortId(),
      session,
      task,
      mode,
      options.streamTokens === true,
    );
    record.job = job;
    this._records.set(record.runId, record);
    this._order.push(record.runId);
    this._pending.push(record);
    this._metrics?.increment("runs_submitted");
    this._emit(record, { type: "run_status", status: "queued" });
    this._pump();
    this._pruneTerminalRuns();
    return record;
  }

  get(runId: string): RunRecord | null {
    return this._records.get(runId) ?? null;
  }

  /** Newest first, like Python's `reversed(self._order)`. */
  list(): Array<Record<string, unknown>> {
    const ordered = [...this._order].reverse();
    return ordered.map((runId) => {
      const record = this._records.get(runId) as RunRecord;
      const view = record.public();
      // Additive queue position for ACTIVE records only: terminal/unknown runs
      // keep their historical public shape byte-for-byte (a client can tell
      // "not live" by the field's absence, not by a made-up number).
      if (ACTIVE_STATES.has(record.status)) {
        const position = this.queuePosition(runId);
        if (position !== null) view.queue_position = position;
      }
      return view;
    });
  }

  /**
   * 1-based FIFO position of one run among ALL active runs of its session:
   * a `running`/`waiting` run is the session's current run (1), and a `queued`
   * run is 1 + its index among that session's records in `_pending`, so the
   * first waiter is 2. Null for an unknown/terminal run, and for a `queued`
   * record that already left `_pending` (a worker owns it: it is starting and
   * can no longer be positioned honestly). Read-only — this never reorders or
   * mutates anything. `list()` adds it as the additive `queue_position` field
   * (and `GET /api/runs/{id}` mirrors it), so a UI can show the promoted order
   * that `promoteQueued` established instead of the submission order.
   */
  queuePosition(runId: string): number | null {
    const record = this._records.get(runId);
    if (record === undefined) return null;
    if (record.status === "running" || record.status === "waiting") return 1;
    if (record.status !== "queued") return null;
    let position = 2;
    for (const entry of this._pending) {
      if (entry.session !== record.session) continue;
      if (entry === record) return position;
      position += 1;
    }
    return null;
  }

  /**
   * Live run counts for the additive `/api/health` endpoint. "active" counts
   * runs currently executing or parked on an operator approval (`running` +
   * `waiting`) - both are doing work from the operator's perspective, but
   * `waiting` is parked rather than consuming a provider call. "queued" counts
   * runs accepted but not yet dispatched. Terminal runs are excluded.
   * "waiting" is the subset of active runs currently parked on an approval.
   */
  counts(): { active: number; queued: number; waiting: number } {
    let active = 0;
    let queued = 0;
    let waiting = 0;
    for (const record of this._records.values()) {
      if (record.status === "running" || record.status === "waiting") active += 1;
      if (record.status === "waiting") waiting += 1;
      else if (record.status === "queued") queued += 1;
    }
    return { active, queued, waiting };
  }

  private _syncRunGauges(): void {
    if (this._metrics === null) return;
    const c = this.counts();
    this._metrics.set("runs_active", c.active);
    this._metrics.set("runs_queued", c.queued);
    this._metrics.set("runs_awaiting_approval", c.waiting);
  }

  /**
   * Enforce {@link MAX_TERMINAL_RUNS}: evict the oldest terminal records past
   * the cap so a long-lived backend's `_records`/`_order` and the per-record
   * event buffers stay bounded. Only TERMINAL records are candidates — every
   * queued/running/waiting run stays, and so does a terminal record still
   * sitting in `_pending` (a stopped queued run has not unwound yet).
   *
   * Eviction removes the id from the registry only; the record object itself
   * is untouched, so a consumer already holding it (an open SSE replay loop)
   * keeps a consistent view, and `stop`/`get`/`wait` on an evicted id answer
   * exactly like an unknown id (null/false — the server's run route then
   * falls back to the persisted sidecar, which is unaffected). The session
   * JSONL and the runtime sidecar are never touched here.
   */
  private _pruneTerminalRuns(): void {
    let terminal = 0;
    for (const runId of this._order) {
      const record = this._records.get(runId);
      if (record !== undefined && TERMINAL_STATES.has(record.status)) terminal += 1;
    }
    for (let i = 0; i < this._order.length && terminal > MAX_TERMINAL_RUNS; ) {
      const runId = this._order[i];
      const record = this._records.get(runId);
      if (
        record !== undefined &&
        TERMINAL_STATES.has(record.status) &&
        !this._pending.includes(record)
      ) {
        this._order.splice(i, 1);
        this._records.delete(runId);
        terminal -= 1;
      } else {
        i += 1;
      }
    }
  }

  /**
   * Request a cooperative stop; status flips to cancelled on unwind.
   * A stopped run must never leave a mutation parked mid-approval, so a
   * registered approval broker resolves every pending wait as *deny*.
   */
  stop(runId: string): RunRecord | null {
    const record = this._records.get(runId);
    if (record === undefined) return null;
    record.controller.abort();
    const broker = record.approvals as RunApprovalBroker | null;
    if (broker !== null && typeof (broker as RunApprovalBroker).denyAll === "function") {
      (broker as RunApprovalBroker).denyAll("cancelled");
    }
    if (record.status === "queued") {
      record.status = "cancelled";
      record.finished = nowSeconds();
      record.finish();
    }
    this._syncRunGauges();
    return record;
  }

  /**
   * Queue one operator steering text on an active run (the HTTP route and
   * tests share this). Accepted only for {@link STEERABLE_STATES} while the
   * record is neither done nor aborted — `stop()` (which leaves the status
   * `running` until the job unwinds) and a terminal `finish()` win the race, so
   * a POST after stop can never be a 200 for text nothing will drain. A
   * queued/terminal run is `not_active`. Text bounds and the pending cap live
   * on `RunRecord.steer`. No runtime event is emitted here: the client's 200 is
   * the acceptance, and SSE consumers see the envelope only once the harness
   * appends it.
   */
  steer(runId: string, text: unknown): SteerResult {
    const record = this._records.get(runId);
    if (record === undefined) {
      return { accepted: false, record: null, pending: 0, reason: "unknown_run" };
    }
    if (!STEERABLE_STATES.has(record.status) || record.isDone || record.signal.aborted) {
      return {
        accepted: false,
        record,
        pending: record.pendingSteering,
        reason: "not_active",
      };
    }
    if (!record.steer(text)) {
      return {
        accepted: false,
        record,
        pending: record.pendingSteering,
        reason: record.pendingSteering >= STEER_QUEUE_MAX ? "queue_full" : "invalid_text",
      };
    }
    return { accepted: true, record, pending: record.pendingSteering };
  }

  /**
   * Force a queued run's task into the active (running/waiting) run of the same
   * session as operator steering. The queued run is cancelled only when the
   * harness actually applies the steered text (`noteSteeringApplied` fires the
   * callback); if the active run ends before applying it, the queued run stays
   * queued and runs normally. Duplicate forces while the same text is still
   * pending against a still-active run are rejected as `already_forced`; if that
   * active run ended before applying, the stale mapping is cleared and a new
   * active run may receive the text.
   */
  forceQueued(runId: string): ForceQueuedResult {
    const record = this._records.get(runId);
    if (record === undefined) {
      return { accepted: false, record: null, into: null, pending: 0, reason: "unknown_run" };
    }
    if (record.status !== "queued") {
      return { accepted: false, record, into: null, pending: 0, reason: "not_queued" };
    }

    const mappedIntoId = this._forcedInto.get(runId);
    if (mappedIntoId !== undefined) {
      const mappedInto = this._records.get(mappedIntoId);
      if (
        mappedInto !== undefined &&
        STEERABLE_STATES.has(mappedInto.status) &&
        !mappedInto.isDone &&
        !mappedInto.signal.aborted &&
        mappedInto.hasQueuedSteering(record.task)
      ) {
        return {
          accepted: false,
          record,
          into: mappedInto,
          pending: mappedInto.pendingSteering,
          reason: "already_forced",
        };
      }
      // The mapped run is gone, or the text is no longer queued (already
      // applied, or dropped at the per-run steering cap): a retry may force it
      // into the current active run.
      this._forcedInto.delete(runId);
    }

    const into = this._findActiveRunForSession(record.session);
    if (into === null) {
      return { accepted: false, record, into: null, pending: 0, reason: "no_active_run" };
    }

    const trimmed = record.task.trim();
    if (trimmed === "" || trimmed.length > STEER_TEXT_MAX_CHARS) {
      return {
        accepted: false,
        record,
        into,
        pending: into.pendingSteering,
        reason: "invalid_text",
      };
    }

    const ok = into.steer(trimmed, () => {
      this._forcedInto.delete(runId);
      const target = this._records.get(runId);
      if (target?.status === "queued") this.stop(runId);
    });
    if (!ok) {
      return {
        accepted: false,
        record,
        into,
        pending: into.pendingSteering,
        reason: into.pendingSteering >= STEER_QUEUE_MAX ? "queue_full" : "invalid_text",
      };
    }
    this._forcedInto.set(runId, into.runId);
    return { accepted: true, record, into, pending: into.pendingSteering };
  }

  /**
   * Move a queued run to the front of its OWN session's waiting queue, so it is
   * the first task that session starts once its current run finishes. This is a
   * reorder, not a cancellation and never a pre-emption: a running/waiting run
   * keeps its slot, `_dispatch`/`_activeSessions`/`_inflight` are untouched, no
   * runtime event is emitted (the HTTP 200 is the acceptance) and the run's
   * record, task and status stay exactly as submitted.
   *
   * Only a record still sitting in the `_pending` FIFO can move. A `queued`
   * record already handed to a worker loop is starting (`not_pending`), and a
   * non-queued record is `not_queued` — both honestly refused rather than
   * silently misreported. Other sessions keep their relative FIFO order: the
   * promoted record is removed from its slot and re-inserted immediately before
   * the first remaining pending record of its session (or at the head of the
   * queue when its session has no other waiter). Promoting an already-first
   * waiter is a no-op that still accepts (idempotent, position `1`).
   *
   * The `_pending` order is the only thing this method writes: the pump's own
   * per-session serialization guarantees the promoted record starts next for
   * its session once that session's active run unwinds.
   */
  promoteQueued(runId: string): PromoteQueuedResult {
    const record = this._records.get(runId);
    if (record === undefined) {
      return { accepted: false, record: null, position: 0, reason: "unknown_run" };
    }
    if (record.status !== "queued") {
      return { accepted: false, record, position: 0, reason: "not_queued" };
    }
    const index = this._pending.indexOf(record);
    if (index < 0) {
      // Still `queued`, but _pump already moved it onto the dispatch queue: a
      // worker owns it now and its start is imminent — reordering would lie.
      return { accepted: false, record, position: 0, reason: "not_pending" };
    }
    const firstSame = this._pending.findIndex((entry) => entry.session === record.session);
    if (firstSame === index) {
      // Already this session's first waiter: accept without reordering.
      return { accepted: true, record, position: 1 };
    }
    this._pending.splice(index, 1);
    const insertAt = this._pending.findIndex((entry) => entry.session === record.session);
    if (insertAt < 0) this._pending.unshift(record);
    else this._pending.splice(insertAt, 0, record);
    return { accepted: true, record, position: 1 };
  }

  private _findActiveRunForSession(session: string): RunRecord | null {
    for (const id of this._order) {
      const record = this._records.get(id);
      if (
        record !== undefined &&
        record.session === session &&
        STEERABLE_STATES.has(record.status) &&
        !record.isDone &&
        !record.signal.aborted
      ) {
        return record;
      }
    }
    return null;
  }

  /** Test/CLI helper: block until the run reaches a terminal state. */
  async wait(runId: string, timeoutMs = 10000): Promise<boolean> {
    const record = this._records.get(runId);
    if (record === undefined) return false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        record.done,
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  // -- worker -----------------------------------------------------------------

  /** Start worker loops until the pool is at capacity (they never die). */
  private _ensureWorkers(): void {
    while (this._workerLoops < this._workers) {
      this._workerLoops += 1;
      void this._work();
    }
  }

  /**
   * Move dispatchable pending runs onto the pool. A run is dispatchable when
   * a worker slot is free and its session has no run currently in flight;
   * everything else waits in `queued` state. FIFO within those constraints.
   */
  private _pump(): void {
    while (this._inflight < this._workers) {
      const record = this._pending.find((r) => !this._activeSessions.has(r.session));
      if (record === undefined) break;
      this._pending.splice(this._pending.indexOf(record), 1);
      this._activeSessions.add(record.session);
      this._inflight += 1;
      this._dispatch.put(record);
    }
    this._ensureWorkers();
  }

  private async _work(): Promise<void> {
    // The loop body never rejects (run errors are captured into run_error
    // events by _runRecord), so the pool cannot silently drain.
    for (;;) {
      const record = await this._dispatch.take();
      try {
        if (record.status === "cancelled") {
          // stop() landed while the record sat on the dispatch queue
          this._emit(record, this._runEnd(record));
        } else {
          await this._runRecord(record);
        }
      } finally {
        this._inflight -= 1;
        this._activeSessions.delete(record.session);
        this._pump();
        // The run that just finished (or was cancelled) may have pushed the
        // terminal records past the retention bound — a synchronous burst of
        // submits alone never triggers pruning, since no run is terminal
        // until the event loop turns.
        this._pruneTerminalRuns();
      }
    }
  }

  private async _runRecord(record: RunRecord): Promise<void> {
    if (record.signal.aborted) {
      // a stop landed between dequeue and start — honor it instead of
      // clobbering the cancelled status with "running"
      record.status = "cancelled";
      this._emit(record, this._runEnd(record));
      return;
    }
    record.status = "running";
    record.started = nowSeconds();
    this._emit(record, { type: "run_status", status: "running" });

    const onEnvelope: EnvelopeHook = (msg) => {
      if (isRecord(msg) && typeof msg.type === "string") {
        // already a typed runtime event (tool/approval); pass through, then
        // mirror the approval park on `run_status` (cause first, transition
        // second). An already-aborted wait resolves immediately, so it never
        // counts as a park and emits no `waiting`.
        const type = msg.type;
        if (type === "usage") {
          // Live usage belongs on the record too, so a client that polls the
          // run (or reloads mid-run) sees the same counters as the SSE stream.
          const usage = (msg as { usage?: unknown }).usage;
          if (isRecord(usage)) {
            record.usage = { ...emptyUsage(), ...(usage as Partial<UsageTotals>) };
          }
        }
        if (type === "call_usage") {
          // Live per-role attribution: the record folds the events it already
          // persists, so a polled record shows the split while the run works
          // and a failed/cancelled run keeps the spend it measured.
          record.usageByRole = addCallUsage(
            record.usageByRole,
            (msg as { role?: unknown }).role,
            (msg as { usage?: unknown }).usage,
          );
        }
        this._emit(record, msg as unknown as RuntimeEvent);
        if (type === "approval_requested") {
          if (!record.signal.aborted && (record.status === "queued" || record.status === "running")) {
            this._setStatus(record, "waiting");
          }
        } else if (type === "approval_resolved" && record.status === "waiting") {
          // a stop resolves the park as deny; that unwind ends `cancelled` and
          // must not report a phantom return to `running`
          if (!record.signal.aborted) this._setStatus(record, "running");
        }
        return;
      }
      const envelope = isRecord(msg) ? msg : {};
      this._emit(record, {
        type: "envelope",
        seq: typeof envelope.seq === "number" ? envelope.seq : record.events.length,
        envelope: msg,
      });
    };

    const job = record.job;
    if (job === null) {
      record.status = "failed";
      record.error = "run has no job";
      record.finished = nowSeconds();
      this._emit(record, { type: "run_error", message: record.error });
      this._emit(record, this._runEnd(record));
      record.finish();
      return;
    }

    let result: RunJobResult;
    try {
      // The token hook is always supplied; records not submitted with
      // `streamTokens` drop it (`emitLiveToken` is a no-op then), so a job can
      // forward unconditionally without deciding about streaming itself.
      result = await job(record.signal, onEnvelope, (event) => record.emitLiveToken(event));
    } catch (exc) {
      record.finished = nowSeconds();
      if (record.signal.aborted || exc instanceof ProviderAbortError) {
        // stop landed during an in-flight model call (or the harness bailed
        // on the abort): the call erroring out is a consequence of the stop,
        // not an independent failure — no run_error event (Python parity:
        // RunCancelled unwinds silently)
        record.status = "cancelled";
        if (!(exc instanceof ProviderAbortError)) record.error = String(exc);
      } else {
        record.status = "failed";
        record.error = String(exc);
        // A harness failure carries the merged usage of the provider calls
        // that already succeeded (additive metadata on the thrown error). Fold
        // it onto the failed record BEFORE the terminal events, so
        // `run_error`/`run_end`, `public()` and the sidecar-rebuilt record all
        // report real spend/cache evidence instead of zeros. A failure with no
        // usage keeps the record's existing counters (zero, or the last live
        // `usage` frame) — nothing is invented.
        const failureUsage = runFailureUsage(exc);
        if (failureUsage !== undefined) record.usage = failureUsage;
        const failureWarnings = runFailureWarnings(exc);
        if (Array.isArray(failureWarnings) && failureWarnings.length > 0) {
          record.warnings = failureWarnings.filter(
            (warning): warning is string => typeof warning === "string" && warning.length > 0,
          );
        }
        this._emit(record, { type: "run_error", message: String(exc) });
      }
      this._emit(record, this._runEnd(record));
      record.finish();
      return;
    }

    record.finished = nowSeconds();
    if (result.acceptance !== undefined) {
      record.acceptance = acceptanceEventProjection(result.acceptance);
    }
    const acceptanceFailed =
      result.acceptance !== undefined && result.acceptance.status !== "passed";
    if (result.cancelled || record.signal.aborted) {
      record.status = "cancelled";
    } else if (acceptanceFailed) {
      record.status = "failed";
      record.error = acceptanceFailureError(result.acceptance!);
      // A returned result is not necessarily a successful run: the executable
      // gate withholds the decision and surfaces a real terminal failure.
      this._emit(record, { type: "run_error", message: record.error });
    } else {
      record.status = "completed";
      record.decision = result.decision ?? {};
    }
    if (result.usage !== undefined && isRecord(result.usage)) {
      record.usage = { ...emptyUsage(), ...(result.usage as Partial<UsageTotals>) };
    }
    // The job's own split is authoritative when it reports one; a job that
    // reports none keeps the split already folded from its `call_usage`
    // events (never a fabricated zero half).
    const resultSplit = normalizeUsageByRole(result.usageByRole);
    if (resultSplit !== null) record.usageByRole = resultSplit;
    // Additive run cost (wave 24): the job computes it where the resolved
    // config/endpoints are in scope. A job that reports none leaves the record
    // honestly null; a terminal failed/cancelled unwind already stayed null.
    record.cost = result.cost ?? null;
    // Additive per-role cost: the job prices each half from the split's own
    // identity (the same rule the CLI uses per role). Absent stays null, so an
    // unpriced run keeps the record's pre-feature shape.
    record.costByRole = result.costByRole ?? null;
    record.warnings = Array.isArray(result.warnings)
      ? result.warnings.filter((warning): warning is string => typeof warning === "string" && warning.length > 0)
      : [];
    const end: RunEndEvent = this._runEnd(record);
    if (record.decision !== null) {
      end.decision = record.decision;
    }
    this._emit(record, end);
    record.finish();
  }

  /**
   * The terminal `run_end` event for one record: the merged `usage` stays
   * byte-stable and the additive `usage_by_role` is present only when the run
   * measured a split.
   */
  private _runEnd(record: RunRecord): RunEndEvent {
    const end: RunEndEvent = {
      type: "run_end",
      status: record.status,
      usage: { ...record.usage },
    };
    if (record.usageByRole !== null) {
      end.usage_by_role = {
        senior: { ...record.usageByRole.senior },
        junior: { ...record.usageByRole.junior },
      };
    }
    if (record.acceptance !== null) {
      end.acceptance = {
        ...record.acceptance,
        checks: record.acceptance.checks.map((check) => ({ ...check })),
      };
    }
    if (record.warnings.length > 0) end.warnings = [...record.warnings];
    return end;
  }

  /** Flip the status and emit exactly one matching `run_status` event. */
  private _setStatus(record: RunRecord, status: string): void {
    if (record.status === status) return;
    record.status = status;
    this._emit(record, { type: "run_status", status });
  }

  private _emit(record: RunRecord, event: RuntimeEvent): void {
    const withMeta = event as RuntimeEvent & { run_id?: string; at?: number };
    if (withMeta.run_id === undefined) withMeta.run_id = record.runId;
    if (withMeta.at === undefined) withMeta.at = nowSeconds();
    this._observeMetrics(withMeta);
    record.emit(withMeta);
    if (this._persist !== null) {
      try {
        this._persist(record.session, withMeta);
      } catch {
        // the sidecar must never break a run
      }
    }
  }

  private _observeMetrics(event: RuntimeEvent & { run_id?: string; at?: number }): void {
    const m = this._metrics;
    if (m === null) return;
    const e = event as unknown as Record<string, unknown>;
    switch (e.type) {
      case "run_status":
        this._syncRunGauges();
        break;
      case "run_end": {
        const status = String(e.status ?? "");
        if (status === "completed") m.increment("runs_completed");
        else if (status === "failed") m.increment("runs_failed");
        else if (status === "cancelled") m.increment("runs_cancelled");
        this._syncRunGauges();
        break;
      }
      case "tool_completed": {
        m.increment("tool_calls");
        if (e.status === "error") m.increment("tool_errors");
        break;
      }
      case "approval_requested":
        m.increment("approvals_requested");
        break;
      case "approval_auto_allowed":
        m.increment("approvals_allowed");
        break;
      case "approval_auto_denied":
        m.increment("approvals_denied");
        break;
      case "approval_resolved": {
        const decision = String(e.decision ?? "");
        if (decision === "allow") m.increment("approvals_allowed");
        else if (decision === "deny") m.increment("approvals_denied");
        break;
      }
      case "call_usage": {
        const usage = e.usage;
        if (usage && typeof usage === "object") {
          const u = usage as Record<string, unknown>;
          const inp = Number(u.input_tokens);
          const out = Number(u.output_tokens);
          if (Number.isFinite(inp) && inp > 0) m.increment("tokens_input", Math.trunc(inp));
          if (Number.isFinite(out) && out > 0) m.increment("tokens_output", Math.trunc(out));
        }
        break;
      }
      default:
        break;
    }
  }
}
