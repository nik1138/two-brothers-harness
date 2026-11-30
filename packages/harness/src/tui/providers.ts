/**
 * TUI provider connection state: the persisted settings, the effective
 * per-role endpoints and the `/provider` save path.
 *
 * The TUI used to build role endpoints from CLI flags/env only, so a provider
 * configured by the web Settings, `two-brothers onboard` or a previous `serve`
 * (persisted in `<sessionsDir>/settings.json`, API keys encrypted at rest) was
 * silently ignored and a turn hit the default endpoint. This module reads the
 * same `SettingsStore` the backend uses and resolves the same effective
 * per-role endpoints with `runtime.ts::resolveRoleEndpoints`, so the TUI, the
 * web workspace and the API produce the same connection.
 *
 * Precedence (the operator's most explicit request first):
 *
 *   1. `TWO_BROTHERS_*` env pairs (`TWO_BROTHERS_SENIOR_BASE_URL`/`_API_KEY`,
 *      then the shared `TWO_BROTHERS_BASE_URL`/`_API_KEY`) — all-or-nothing,
 *      exactly like `serve`; env-pinned fields are never persisted by the
 *      store. `TWO_BROTHERS_PROVIDER` is applied at this tier too and is
 *      explicit by provenance (even its default value wins over settings).
 *   2. Explicit CLI flags (`--base-url`/`--api-key`, the per-role
 *      `--senior-*`/`--junior-*` flags, `--provider`, `--senior-model`/
 *      `--junior-model`) — also all-or-nothing per pair. The resolved `Config`
 *      already merged flags > env, so a non-empty connection field is an
 *      explicit request. `--provider` rides `Config.providerExplicit`, so a
 *      flag repeating the default (e.g. `--provider openai`) still overrides a
 *      persisted non-default provider; without flag or env, stored providers
 *      survive unchanged.
 *   3. Persisted role settings (manual fields, or a named `provider_ref` that
 *      resolves through the merged seed+stored preset table).
 *   4. Built-in seed presets (`presets.ts`) through the resolver's preset
 *      lookup, and finally the harness's atomic run-config pair fallback.
 *
 * Security: API keys are only carried in memory for provider construction and
 * storage writes. Everything this module exposes for display is a
 * {@link ProviderRoleSummary}/{@link ProviderPresetChoice} with
 * `apiKeySet: boolean` and no key material — the value is never formatted,
 * logged, echoed into the transcript, or put into prompt history.
 */
import * as path from "node:path";

import { DEFAULTS, type Config } from "../config.ts";
import {
  assertCompleteCredentialPair,
  normalizeEndpointBaseUrl,
  resolveCredentialPair,
} from "../credential_origin.ts";
import { mergeSeedPresets, presetApiKey, presetById, type Preset } from "../presets.ts";
import { DEFAULT_PROVIDER_KIND } from "../provider.ts";
import {
  resolveRoleEndpoints,
  resolveSubagentEndpoint,
  RuntimeSettings,
  type RoleEndpoint,
  type RoleEndpoints,
  type RuntimeSettingsSnapshot,
  type RuntimeSubagentSnapshot,
} from "../runtime.ts";
import {
  envPinnedPairs,
  SettingsStore,
  type ProviderPreset,
} from "../settings_store.ts";

// --------------------------------------------------------------------------- //
// load + resolve
// --------------------------------------------------------------------------- //

/** One role's effective connection as the TUI shows it (never the key value). */
export interface ProviderRoleSummary {
  role: "senior" | "junior";
  /** Display label ("Senior" / "Junior"). */
  label: "Senior" | "Junior";
  /** Effective provider implementation (`openai` / `mock`). */
  provider: string;
  /** Effective model id ('' when unset). */
  model: string;
  /** Effective base URL ('' when unset). */
  baseUrl: string;
  /** Effective wire family (preset kind, else the run-config kind chain). */
  kind: string;
  /** True when a stored/env-backed/preset key resolves — never the value. */
  apiKeySet: boolean;
  /** True only when the persisted role record contains a manual key. */
  storedApiKeySet: boolean;
  /** Persisted `provider_ref` currently in effect ('' for manual fields). */
  providerRef: string;
  /** Role fields currently forced by `TWO_BROTHERS_*` env vars. */
  pinned: string[];
}

/** One selectable provider preset (seed or stored override) for the dialog. */
export interface ProviderPresetChoice {
  name: string;
  kind: string;
  baseUrl: string;
  /** True when the preset resolves an API key (seed env var or stored key). */
  apiKeySet: boolean;
  models: string[];
  /** Built-in seed name (vs an operator-created preset). */
  seed: boolean;
}

/** One pickable model id plus the preset that advertises it. */
export interface ProviderModelChoice {
  model: string;
  preset: string;
  seed: boolean;
}

/** Effective provider state the TUI holds for one process. */
export interface TuiProviderState {
  /** Persisted role snapshot (decrypted keys included — never display this). */
  snapshot: RuntimeSettingsSnapshot;
  /** Key-free provenance for the explicit saved-key clearance action. */
  storedApiKeySet: Record<"senior" | "junior", boolean>;
  /** Seed presets with stored overrides layered on top (keys resolved). */
  presets: Preset[];
  /** Effective endpoints handed to the harness / provider construction. */
  endpoints: RoleEndpoints;
  /**
   * The operator's dedicated helper route (Settings → Models & roles →
   * Subagent), resolved with the same `resolveSubagentEndpoint` call shape
   * `serve` uses. `null` when no route is configured, so the harness keeps its
   * `role` argument fallback. Without this the TUI would silently ignore the
   * configured helper route while a `serve` child uses it.
   */
  subagentEndpoint: RoleEndpoint | null;
  /** Non-fatal resolution warnings (dangling refs, …) — shown honestly. */
  warnings: string[];
  /** Set when the settings file could not be read (fail-soft, never thrown). */
  loadError?: string;
}

/** Inputs for the pure resolution step (tests drive these directly). */
export interface ResolveTuiProviderOptions {
  snapshot: RuntimeSettingsSnapshot;
  storedPresets: readonly ProviderPreset[];
  cfg: Config;
  env?: NodeJS.ProcessEnv;
  /** `/models` picker choices for this TUI process; never persisted. */
  modelOverrides?: Partial<Record<"senior" | "junior", string>>;
  /**
   * The persisted helper-route section (`sessions/settings.json` → `subagent`).
   * Absent means no route was ever configured.
   */
  subagentSnapshot?: Partial<RuntimeSubagentSnapshot>;
  /** Fail-soft load note carried into the state. */
  loadError?: string;
}

/** An empty persisted snapshot (used after a corrupt/missing store read). */
export function emptyRuntimeSnapshot(): RuntimeSettingsSnapshot {
  const emptyRole = (): RuntimeSettingsSnapshot["senior"] => ({
    provider: "",
    model: "",
    base_url: "",
    api_key: "",
    provider_ref: "",
  });
  return { senior: emptyRole(), junior: emptyRole() };
}

/** `sessions/settings.json` for a TUI sessions directory. */
export function providerSettingsPath(sessionsDir: string): string {
  return path.join(sessionsDir, "settings.json");
}

/** The store the TUI resolves from and persists `/provider` changes through. */
export function createProviderStore(sessionsDir: string): SettingsStore {
  return new SettingsStore(providerSettingsPath(sessionsDir));
}

function copySnapshot(snapshot: RuntimeSettingsSnapshot): RuntimeSettingsSnapshot {
  const role = (value: RuntimeSettingsSnapshot["senior"]): RuntimeSettingsSnapshot["senior"] => ({
    provider: value.provider ?? "",
    model: value.model ?? "",
    base_url: value.base_url ?? "",
    api_key: value.api_key ?? "",
    provider_ref: value.provider_ref ?? "",
    ...(value.api_key_cleared === true ? { api_key_cleared: true } : {}),
  });
  return { senior: role(snapshot.senior), junior: role(snapshot.junior) };
}

/**
 * Apply the `TWO_BROTHERS_*` env overlay exactly like `serve`'s
 * `applyEnvOverrides`: env values win over the persisted snapshot, and a
 * connection env pair is all-or-nothing (it also clears the `provider_ref`, so
 * the resolver cannot pair a preset key with an env URL).
 */
function applyEnvOverlay(
  snapshot: RuntimeSettingsSnapshot,
  env: NodeJS.ProcessEnv,
): RuntimeSettingsSnapshot {
  const out = copySnapshot(snapshot);
  const provider = env.TWO_BROTHERS_PROVIDER;
  if (provider === "openai" || provider === "mock") {
    out.senior.provider = provider;
    out.junior.provider = provider;
  }
  const sharedBase = env.TWO_BROTHERS_BASE_URL ?? "";
  const sharedKey = env.TWO_BROTHERS_API_KEY ?? "";
  if (sharedBase || sharedKey) {
    assertCompleteCredentialPair(sharedBase, sharedKey, "shared environment");
  }
  for (const role of ["senior", "junior"] as const) {
    const prefix = role === "senior" ? "TWO_BROTHERS_SENIOR" : "TWO_BROTHERS_JUNIOR";
    const roleBase = env[`${prefix}_BASE_URL`] ?? "";
    const roleKey = env[`${prefix}_API_KEY`] ?? "";
    if (roleBase || roleKey) {
      assertCompleteCredentialPair(roleBase, roleKey, `${role} environment`);
      out[role].base_url = normalizeEndpointBaseUrl(roleBase, `${role} environment base URL`);
      out[role].api_key = roleKey;
      out[role].api_key_cleared = false;
      out[role].provider_ref = "";
    } else if (sharedBase || sharedKey) {
      out[role].base_url = normalizeEndpointBaseUrl(sharedBase, "shared environment base URL");
      out[role].api_key = sharedKey;
      out[role].api_key_cleared = false;
      out[role].provider_ref = "";
    }
    const model = env[`${prefix}_MODEL`];
    if (model) out[role].model = model;
  }
  return out;
}

/**
 * Apply the resolved `Config` explicit sources on top of the env overlay.
 * `Config` already merged flags > env, so a non-empty connection field is an
 * operator request; role flags beat the shared pair (the CLI's
 * `seniorBaseUrl || baseUrl` order). A pair also clears `provider_ref` for the
 * same reason as env: a preset key must never travel with a foreign URL.
 */
function applyExplicitConfigOverlay(
  snapshot: RuntimeSettingsSnapshot,
  cfg: Config,
  overrides?: Partial<Record<"senior" | "junior", string>>,
): RuntimeSettingsSnapshot {
  const out = copySnapshot(snapshot);
  const sharedSet = cfg.baseUrl !== "" || cfg.apiKey !== "";
  const seniorSet = cfg.seniorBaseUrl !== "" || cfg.seniorApiKey !== "";
  const juniorSet = cfg.juniorBaseUrl !== "" || cfg.juniorApiKey !== "";
  if (sharedSet) {
    const pair = resolveCredentialPair(
      { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey },
      null,
      "shared config",
    );
    for (const role of ["senior", "junior"] as const) {
      out[role].base_url = pair.baseUrl;
      out[role].api_key = pair.apiKey;
      out[role].api_key_cleared = false;
      out[role].provider_ref = "";
    }
  }
  for (const [role, set, baseUrl, apiKey] of [
    ["senior", seniorSet, cfg.seniorBaseUrl, cfg.seniorApiKey],
    ["junior", juniorSet, cfg.juniorBaseUrl, cfg.juniorApiKey],
  ] as const) {
    if (!set) continue;
    const pair = resolveCredentialPair(
      { baseUrl, apiKey },
      { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey },
      `${role} config`,
    );
    out[role].base_url = pair.baseUrl;
    out[role].api_key = pair.apiKey;
    out[role].api_key_cleared = false;
    out[role].provider_ref = "";
  }
  // An explicit run-level provider (`--provider`, even when it repeats the
  // default, or `TWO_BROTHERS_PROVIDER`) is a direct operator request and beats
  // persisted role providers. `resolveConfig` records that provenance; a
  // hand-built Config without it falls back to the older heuristic (a
  // non-default provider looks explicit, the default does not).
  if (cfg.providerExplicit === true || cfg.provider !== DEFAULTS.provider) {
    out.senior.provider = cfg.provider;
    out.junior.provider = cfg.provider;
  }
  // Explicit role models (flags/env) beat persisted models; then the current
  // session's `/models` choice (still the operator's request).
  for (const role of ["senior", "junior"] as const) {
    const flagged = role === "senior" ? cfg.seniorModel : cfg.juniorModel;
    if (flagged !== "") out[role].model = flagged;
  }
  if (overrides) {
    for (const role of ["senior", "junior"] as const) {
      const override = overrides[role];
      if (override !== undefined && override !== "") out[role].model = override;
    }
  }
  return out;
}

/** Merge seed and stored presets while keeping credentials bound to their origin. */
export function mergeTuiPresets(stored: readonly ProviderPreset[]): Preset[] {
  return mergeSeedPresets(stored);
}

/** Presets with each key resolved for the resolver (never display these). */
function resolvablePresets(
  presets: readonly Preset[],
  env: NodeJS.ProcessEnv,
  requiredNames: ReadonlySet<string>,
): Array<{
  name: string;
  base_url: string;
  api_key: string;
  credential_origin?: string;
  api_key_cleared?: boolean;
  kind: string;
}> {
  return presets.map((preset) => ({
    name: preset.name,
    base_url: preset.base_url,
    api_key: requiredNames.has(preset.name) ? presetApiKey(preset, env) : "",
    ...(preset.credential_origin !== undefined
      ? { credential_origin: preset.credential_origin }
      : {}),
    ...(preset.api_key_cleared === true ? { api_key_cleared: true } : {}),
    kind: preset.kind,
  }));
}

/**
 * Pure effective-state resolution: persisted snapshot + env + explicit
 * `Config` → the same per-role endpoints `serve` would build.
 */
export function resolveTuiProviderState(options: ResolveTuiProviderOptions): TuiProviderState {
  const env = options.env ?? process.env;
  const presets = mergeTuiPresets(options.storedPresets);
  const snapshot = applyExplicitConfigOverlay(
    applyEnvOverlay(options.snapshot, env),
    options.cfg,
    options.modelOverrides,
  );
  const requiredNames = new Set(
    [snapshot.senior.provider_ref, snapshot.junior.provider_ref, options.subagentSnapshot?.provider_ref]
      .filter((name): name is string => Boolean(name)),
  );
  const resolvedPresets = resolvablePresets(presets, env, requiredNames);
  const presetNames = new Set(presets.map((preset) => preset.name));
  const endpoints = resolveRoleEndpoints(
    snapshot,
    resolvedPresets,
    // The env tier is already folded into the snapshot above (all-or-nothing
    // pairing included), so the resolver must not read the env a second time.
    {},
    {
      provider: options.cfg.provider,
      seniorModel: options.cfg.seniorModel,
      juniorModel: options.cfg.juniorModel,
    },
  );
  // Dedicated helper route: no per-role env pair; a named preset or the route's
  // manual fields win, with the run-level provider fallback. The route's model
  // is carried exactly as configured (empty stays empty) — the harness applies
  // the junior-model default at spawn time. An absent route leaves the
  // harness's `role` argument fallback intact (serve parity).
  const subagentWarnings: string[] = [];
  const subagentEndpoint = resolveSubagentEndpoint(
    options.subagentSnapshot,
    resolvedPresets,
    {
      provider: options.cfg.provider,
      seniorModel: options.cfg.seniorModel,
      juniorModel: options.cfg.juniorModel,
    },
    subagentWarnings,
  );
  return {
    snapshot,
    storedApiKeySet: {
      senior: Boolean(options.snapshot.senior.api_key) && !presetNames.has(snapshot.senior.provider_ref),
      junior: Boolean(options.snapshot.junior.api_key) && !presetNames.has(snapshot.junior.provider_ref),
    },
    presets,
    endpoints,
    subagentEndpoint,
    warnings: [...endpoints.warnings, ...subagentWarnings],
    ...(options.loadError !== undefined ? { loadError: options.loadError } : {}),
  };
}

/**
 * Read the TUI's persisted settings and resolve the effective endpoints.
 * Fail-soft by design: a missing/corrupt/unreadable store yields the empty
 * snapshot (flags/env still apply) and an honest `loadError` — the TUI never
 * crashes because of provider settings.
 */
export function loadTuiProviderState(options: {
  store: SettingsStore;
  cfg: Config;
  env?: NodeJS.ProcessEnv;
  modelOverrides?: Partial<Record<"senior" | "junior", string>>;
}): TuiProviderState {
  let snapshot: RuntimeSettingsSnapshot = emptyRuntimeSnapshot();
  let storedPresets: ProviderPreset[] = [];
  let subagentSnapshot: Partial<RuntimeSubagentSnapshot> = {};
  let loadError: string | undefined;
  try {
    const settings = new RuntimeSettings(options.store);
    snapshot = settings.snapshot();
    subagentSnapshot = settings.snapshotSubagent();
  } catch (exc) {
    loadError = `cannot read role settings: ${messageOf(exc)}`;
  }
  try {
    storedPresets = options.store.readProviders();
  } catch (exc) {
    loadError ??= `cannot read provider presets: ${messageOf(exc)}`;
  }
  try {
    return resolveTuiProviderState({
      snapshot,
      storedPresets,
      cfg: options.cfg,
      subagentSnapshot,
      ...(options.env !== undefined ? { env: options.env } : {}),
      ...(options.modelOverrides !== undefined ? { modelOverrides: options.modelOverrides } : {}),
      ...(loadError !== undefined ? { loadError } : {}),
    });
  } catch (exc) {
    const resolutionError = `cannot resolve provider settings: ${messageOf(exc)}`;
    const empty = emptyRuntimeSnapshot();
    const endpoints = resolveRoleEndpoints(empty, [], {}, {
      provider: options.cfg.provider,
      seniorModel: options.cfg.seniorModel,
      juniorModel: options.cfg.juniorModel,
    });
    return {
      snapshot: empty,
      storedApiKeySet: { senior: false, junior: false },
      presets: mergeTuiPresets(storedPresets),
      endpoints,
      subagentEndpoint: null,
      warnings: [resolutionError],
      loadError: loadError ?? resolutionError,
    };
  }
}

function messageOf(exc: unknown): string {
  return exc instanceof Error ? exc.message : String(exc);
}

// --------------------------------------------------------------------------- //
// display views (redacted)
// --------------------------------------------------------------------------- //

/** The wire family a role actually uses (endpoint kind, else the cfg chain). */
export function effectiveProviderKind(
  endpoint: Pick<RoleEndpoint, "kind"> | undefined,
  cfg: Pick<Config, "kind" | "seniorKind" | "juniorKind">,
  role: "senior" | "junior",
): string {
  const roleKind = (role === "senior" ? cfg.seniorKind : cfg.juniorKind) || cfg.kind;
  return (endpoint?.kind || roleKind || DEFAULT_PROVIDER_KIND).trim() || DEFAULT_PROVIDER_KIND;
}

/** Role fields pinned by `TWO_BROTHERS_*` env vars, in display order. */
export function pinnedFields(
  role: "senior" | "junior",
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const pinned = envPinnedPairs(env);
  return (["provider", "model", "base_url", "api_key"] as const).filter((field) =>
    pinned.has(`${role}:${field}`),
  );
}

/** The atomically resolved run-config credential pair used for display fallback. */
function configFallback(
  cfg: Config,
  role: "senior" | "junior",
): { provider: string; baseUrl: string; apiKey: string; model: string } {
  const baseUrl = role === "senior" ? cfg.seniorBaseUrl : cfg.juniorBaseUrl;
  const apiKey = role === "senior" ? cfg.seniorApiKey : cfg.juniorApiKey;
  try {
    const pair = resolveCredentialPair(
      { baseUrl, apiKey },
      { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey },
      `${role} config`,
    );
    return {
      provider: cfg.provider,
      baseUrl: pair.baseUrl,
      apiKey: pair.apiKey,
      model: role === "senior" ? cfg.seniorModel : cfg.juniorModel,
    };
  } catch {
    // Display the selected URL but never claim a refused credential is usable.
    return {
      provider: cfg.provider,
      baseUrl: baseUrl || cfg.baseUrl,
      apiKey: "",
      model: role === "senior" ? cfg.seniorModel : cfg.juniorModel,
    };
  }
}

/**
 * Redacted per-role view for the status bar, the settings dialog and the
 * `/provider` summary. The API key is reduced to `apiKeySet`; the value never
 * appears in this object.
 */
export function providerRoleSummary(
  state: TuiProviderState,
  cfg: Config,
  role: "senior" | "junior",
  env: NodeJS.ProcessEnv = process.env,
): ProviderRoleSummary {
  const endpoint = state.endpoints[role];
  const fallback = configFallback(cfg, role);
  let pair: { baseUrl: string; apiKey: string };
  try {
    pair = resolveCredentialPair(endpoint, fallback, `${role} endpoint`, endpoint.apiKeyCleared === true);
  } catch {
    pair = { baseUrl: endpoint.baseUrl || fallback.baseUrl, apiKey: "" };
  }
  return {
    role,
    label: role === "senior" ? "Senior" : "Junior",
    provider: endpoint.provider || fallback.provider || DEFAULTS.provider,
    model: endpoint.model || fallback.model,
    baseUrl: pair.baseUrl,
    kind: effectiveProviderKind(endpoint, cfg, role),
    apiKeySet: Boolean(pair.apiKey),
    storedApiKeySet: state.storedApiKeySet[role],
    providerRef: state.snapshot[role].provider_ref ?? "",
    pinned: pinnedFields(role, env),
  };
}

/** Both role summaries in display order (Senior first). */
export function providerRoleSummaries(
  state: TuiProviderState,
  cfg: Config,
  env: NodeJS.ProcessEnv = process.env,
): [ProviderRoleSummary, ProviderRoleSummary] {
  return [
    providerRoleSummary(state, cfg, "senior", env),
    providerRoleSummary(state, cfg, "junior", env),
  ];
}

/** True when a role's effective model is actually configured (or mock). */
export function providerRoleConfigured(summary: ProviderRoleSummary): boolean {
  return summary.provider === "mock" || (summary.baseUrl !== "" && summary.model !== "");
}

/** Selectable presets for the dialog (seed order with stored overrides in place). */
export function providerPresetChoices(
  state: TuiProviderState,
  env: NodeJS.ProcessEnv = process.env,
): ProviderPresetChoice[] {
  return state.presets.map((preset) => {
    let apiKeySet = false;
    try {
      apiKeySet = Boolean(presetApiKey(preset, env));
    } catch {
      // Legacy or mismatched provenance is not a usable credential. Keep the
      // preset visible so an operator can correct it explicitly.
    }
    return {
      name: preset.name,
      kind: preset.kind || DEFAULT_PROVIDER_KIND,
      baseUrl: preset.base_url,
      apiKeySet,
      models: [...preset.models],
      seed: presetById(preset.name) !== undefined,
    };
  });
}

/** Unique model ids advertised by the merged presets, preset order preserved. */
export function providerModelChoices(
  state: TuiProviderState,
  presetName?: string,
): ProviderModelChoice[] {
  const wanted = presetName?.trim().toLowerCase();
  const out: ProviderModelChoice[] = [];
  const seen = new Set<string>();
  for (const preset of state.presets) {
    if (wanted !== undefined && wanted !== "" && preset.name.toLowerCase() !== wanted) continue;
    for (const raw of preset.models) {
      const model = raw.trim();
      if (!model || seen.has(model)) continue;
      seen.add(model);
      out.push({ model, preset: preset.name, seed: presetById(preset.name) !== undefined });
    }
  }
  return out;
}

/**
 * Multi-line, key-free connection summary for the Settings dialog / `/provider`
 * overview: one block per role plus the preset count.
 */
export function providerSummaryLines(
  state: TuiProviderState,
  cfg: Config,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const lines: string[] = [];
  for (const summary of providerRoleSummaries(state, cfg, env)) {
    lines.push(
      `${summary.label.toUpperCase()} · ${summary.provider} · ${
        summary.model || "(no model)"
      } · ${summary.kind}`,
    );
    lines.push(
      `  ${summary.baseUrl || "(no base URL)"} · API key: ${
        summary.apiKeySet ? "set" : "not set"
      }${summary.providerRef !== "" ? ` · preset: ${summary.providerRef}` : ""}`,
    );
    if (summary.pinned.length > 0) {
      lines.push(`  pinned by env: ${summary.pinned.join(", ")}`);
    }
  }
  const presets = providerPresetChoices(state, env);
  const stored = presets.filter((preset) => !preset.seed).length;
  lines.push("");
  lines.push(
    `${presets.length} provider preset(s) available` +
      (stored > 0 ? ` (${stored} custom)` : "") +
      " — press p or run /provider to connect.",
  );
  if (state.warnings.length > 0) lines.push(`warning: ${state.warnings[0]}`);
  if (state.loadError !== undefined) lines.push(`settings error: ${state.loadError}`);
  return lines;
}

// --------------------------------------------------------------------------- //
// /provider save path (the same atomic store the backend uses)
// --------------------------------------------------------------------------- //

/** A named-preset connect: `provider_ref` plus the chosen model. */
export interface ConnectViaPreset {
  name: string;
  model: string;
}

/** A manual connect: fields written to the role, `provider_ref` cleared. */
export interface ConnectManual {
  provider?: string;
  baseUrl: string;
  model: string;
  /** Empty/absent keeps the currently stored key (never type-blanks a key). */
  apiKey?: string;
  /** Explicitly remove the stored key; incompatible with a typed replacement. */
  clearApiKey?: boolean;
}

/** One `/provider` save request. */
export interface ProviderConnectRequest {
  role: "senior" | "junior";
  preset?: ConnectViaPreset;
  manual?: ConnectManual;
  /** Clear only the persisted role key without rewriting connection fields. */
  clearApiKey?: boolean;
}

/** Outcome of a `/provider` save; a failure changed nothing on disk. */
export interface ProviderConnectResult {
  ok: boolean;
  error?: string;
  state?: TuiProviderState;
  warnings?: string[];
}

const VALID_PROVIDERS: readonly string[] = ["openai", "mock"];

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Persist one `/provider` connection through `RuntimeSettings.update` (one
 * atomic `SettingsStore.write`: temp file + rename, keys sealed in one
 * secretbox batch, env-pinned fields stripped). Validation happens before any
 * mutation, and a failed write leaves the persisted document untouched — the
 * caller keeps showing the previous state.
 */
export function saveTuiProviderConnection(
  store: SettingsStore,
  request: ProviderConnectRequest,
  options: {
    cfg: Config;
    env?: NodeJS.ProcessEnv;
    modelOverrides?: Partial<Record<"senior" | "junior", string>>;
  },
): ProviderConnectResult {
  const env = options.env ?? process.env;
  const role = request.role === "junior" ? "junior" : "senior";
  // Validate everything BEFORE touching the store: one update == one write.
  let patch: Record<string, string | boolean>;
  if (request.clearApiKey === true) {
    if (request.preset !== undefined || request.manual !== undefined) {
      return { ok: false, error: "key clearance cannot be combined with preset or manual fields" };
    }
    if (envPinnedPairs(env).has(`${role}:api_key`)) {
      return {
        ok: false,
        error: `${role} API key is pinned by a TWO_BROTHERS_* env var and cannot be changed here`,
      };
    }
    patch = { clear_api_key: true };
  } else if (request.preset !== undefined) {
    if (request.manual !== undefined) {
      return { ok: false, error: "choose either a preset or manual fields, not both" };
    }
    const name = cleanText(request.preset.name);
    if (name === "") return { ok: false, error: "a preset name is required" };
    let presets: Preset[];
    try {
      presets = mergeTuiPresets(store.readProviders());
    } catch (exc) {
      return { ok: false, error: `cannot read provider presets: ${messageOf(exc)}` };
    }
    const preset = presets.find((candidate) => candidate.name === name);
    if (preset === undefined) return { ok: false, error: `unknown provider preset: ${name}` };
    const model = cleanText(request.preset.model);
    if (model === "") return { ok: false, error: "choose a model for the selected preset" };
    try {
      normalizeEndpointBaseUrl(preset.base_url, "preset base URL");
      presetApiKey(preset, env);
    } catch (exc) {
      return { ok: false, error: `preset is not usable: ${messageOf(exc)}` };
    }
    patch = { provider: "openai", provider_ref: preset.name, model };
    // The resolver reads the preset's base_url/key: do not copy them into the
    // role (an empty literal could shadow the preset and would persist a stale
    // endpoint copy). `update` skips only undefined, so the keys are absent.
  } else if (request.manual !== undefined) {
    const provider = cleanText(request.manual.provider) || "openai";
    if (!VALID_PROVIDERS.includes(provider)) {
      return { ok: false, error: `invalid provider: ${provider} (use openai|mock)` };
    }
    const rawBaseUrl = cleanText(request.manual.baseUrl);
    if (rawBaseUrl === "") return { ok: false, error: "Base URL must not be empty." };
    let baseUrl: string;
    try {
      baseUrl = normalizeEndpointBaseUrl(rawBaseUrl, "Base URL");
    } catch (exc) {
      return { ok: false, error: messageOf(exc) };
    }
    const model = cleanText(request.manual.model);
    if (model === "") return { ok: false, error: "Model must not be empty." };
    const apiKey = cleanText(request.manual.apiKey);
    const clearApiKey = request.manual.clearApiKey === true;
    if (clearApiKey && apiKey !== "") {
      return { ok: false, error: "API key and explicit key clearance cannot be used together" };
    }
    if ((apiKey !== "" || clearApiKey) && envPinnedPairs(env).has(`${role}:api_key`)) {
      // Honest: env wins and the store would strip the value anyway.
      return {
        ok: false,
        error: `${role} API key is pinned by a TWO_BROTHERS_* env var and cannot be changed here`,
      };
    }
    patch = {
      provider,
      provider_ref: "",
      base_url: baseUrl,
      model,
      ...(apiKey !== "" ? { api_key: apiKey } : {}),
      ...(clearApiKey ? { clear_api_key: true } : {}),
    };
  } else {
    return { ok: false, error: "choose a provider preset or enter manual connection fields" };
  }

  try {
    new RuntimeSettings(store).update({ [role]: patch });
  } catch (exc) {
    return { ok: false, error: `cannot save provider settings: ${messageOf(exc)}` };
  }
  const state = loadTuiProviderState({
    store,
    cfg: options.cfg,
    env,
    ...(options.modelOverrides !== undefined ? { modelOverrides: options.modelOverrides } : {}),
  });
  return { ok: true, state, warnings: [...state.warnings] };
}

// --------------------------------------------------------------------------- //
// failure guidance
// --------------------------------------------------------------------------- //

const CONNECTION_ERROR_PATTERN =
  /cannot reach|fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EPIPE|socket hang up|getaddrinfo|network error|timed out|timeout/i;

/** True when a turn failure reads like a provider connection problem. */
export function isProviderConnectionError(message: string): boolean {
  return CONNECTION_ERROR_PATTERN.test(message);
}

/**
 * Post-failure guidance for a turn whose provider could not be reached. `null`
 * when the failure is not connection-shaped (the caller keeps its generic
 * error copy); the provider error itself always stays visible.
 */
export function providerFailureHint(message: string): string | null {
  if (!isProviderConnectionError(message)) return null;
  return (
    "Provider connection failed — run /provider to connect a provider (saved " +
    "with the same settings the web Settings use), or start the TUI with " +
    "--base-url/--api-key (or --senior-base-url/--junior-base-url)."
  );
}
