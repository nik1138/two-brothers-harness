/**
 * Per-role runtime settings persistence (`sessions/settings.json`).
 * Ports the original prototype's settings store (removed 2026-11-04; see git
 * history).
 *
 * Follows the WorkspaceRegistry pattern: a small JSON document next to the
 * session files, loaded at startup so operator settings survive restarts.
 * API keys are stored through `secretbox` — DPAPI (`dpapi1:`) on Windows,
 * base64 + 0o600 file (`plain1:`) elsewhere — and only ever decrypted into
 * memory. `public()` masks them behind `api_key_set`.
 *
 *     read()           -> {senior: {provider, model, base_url, api_key, ...}, ...}
 *     readSubagent()   -> {provider, model, base_url, api_key, provider_ref, effort?}
 *     readPlugins()    -> [name, ...]                        // one shared list
 *     readProviders()  -> [{name, base_url, api_key, kind, models, context_window?, catalog_id?}, ...]   // key decrypted
 *     readApprovalPolicy() -> "ask" | "readonly" | "edits" | "allow-all"
 *     readCompaction() -> {threshold_chars?, threshold_tokens?, ...}  // budgets
 *     write(settings, plugins?, providers?, subagent?)       // api_key in
 *         plaintext; encrypted for disk
 *     writeApprovalPolicy(mode)                              // strict enum, atomic
 *     writeCompaction(settings)                              // strict ints, atomic
 *     readSessionApprovals(session) -> [pair key, ...]       // "always allow"
 *     addSessionApproval(session, pairKey)                   // persist one pair
 *     clearSessionApprovals(session)                         // session delete
 *
 * Schema versioning: every write adds a top-level `"version": 1`
 * (`SETTINGS_SCHEMA_VERSION`). A file without a version is legacy v0 and reads
 * exactly like before; its next write normalizes it to v1. A document written
 * by a newer release (integer version > 1) still reads its known sections
 * tolerantly, but every write refuses with `SettingsSchemaVersionError` rather
 * than downgrading the document and dropping sections this release does not
 * know. A file that exists but cannot be read (permission, sharing violation,
 * I/O error) reads fail-soft as before, but every write refuses with
 * `SettingsReadOnlyError` and never replaces bytes it could not inspect. A
 * non-integer/negative/string version is treated as legacy/unversioned
 * for reads (fail-soft, never throwing) and normalizes to v1 on the next
 * write. Unknown top-level sections on a v0/v1 document are preserved by
 * `write()` so a same-version extension from a sibling build is never silently
 * dropped.
 *
 * The top-level `plugins` section (the active plugin list) lives in the same
 * file, unencrypted — plugin names are not secret. Entries are bare
 * name/path strings or `{path, options}` objects (per-plugin settings; both
 * shapes round-trip unchanged). Plugins are
 * shared-by-default (owner decision 2026-11-03): one list feeds both brothers,
 * replacing the old per-role `{"senior": [...], "junior": [...]}` section.
 * Reading a legacy per-role section (or legacy top-level
 * `plugins_senior`/`plugins_junior` keys) merges the names into the shared
 * list (dedup, order preserved); the next write drops the old keys. The
 * `providers` section (Stage 17: named OpenAI-compatible provider presets)
 * also lives at the top level; preset `api_key` values are protected through
 * `secretbox` exactly like role API keys.
 *
 * The `approvals` section (top level) is the persisted "always allow for this
 * session" approval scope:
 * `{"<session file>": ["<pair key>", ...]}`. A pair key is
 * `boundary\0action\0normalized-target` (`runevents.ts::approvalPairKey`) —
 * the trust boundary, action and its comparison target only, never prompts,
 * keys or other request payloads. The server appends one when the operator answers a session-scope
 * approval (persisting *before* resolving it) and reads it when a run for that
 * session starts; `clearSessionApprovals()` runs on session delete. A
 * missing/corrupt section reads as empty (fail closed: a damaged file never
 * auto-allows anything), each session list is capped at
 * `MAX_SESSION_APPROVALS` pairs (oldest dropped), and every write keeps the
 * other sections intact.
 *
 * The `approval_policy` section (top level) is the persisted operator approval
 * mode for workspace runs: `{"mode": "ask"}`. It is fail-closed on read — a
 * missing or corrupt section, or an unknown mode, reads as `ask` (never a more
 * permissive mode) — and every role-settings save preserves the section,
 * normalizing a corrupt one to the fail-closed shape. The mode gates nothing
 * secret, so the section is unencrypted. `writeApprovalPolicy()` is the only
 * write path; a per-run CLI/env choice is a server option and never reaches
 * this file.
 *
 * The `compaction` section (top level) is the persisted run-level
 * auto-compaction configuration:
 * `{"threshold_chars"?: int, "threshold_tokens"?: int,
 * "keep_recent_chars"?: int, "context_window"?: int}` (snake_case like the
 * rest of the file; every value an integer >= 0, where 0 means off/unknown).
 * It is fail-closed on read: a missing/non-object section reads as absent,
 * unknown keys are dropped, and a non-integer or negative value is dropped —
 * `readCompaction()` never throws and never invents a budget. Every
 * role-settings save preserves the section (a corrupt one normalizes to
 * absent fields). `writeCompaction()` is the only write path: it validates the
 * whole section strictly before touching disk (the server maps a rejection to
 * a 400) and writes atomically, keeping every other section. The values only
 * tune token/char budgets — never prompts, keys or session content — so the
 * section is unencrypted. A serve CLI flag/env pin wins over a persisted
 * value per field and is never written here.
 *
 * The `run_budget` section (top level) is the whole-run token/cost allowance
 * shared by senior and junior: `{"max_tokens"?: int, "max_cost_nano_usd"?: int}`.
 * Unlike compaction, zero is an active allowance. Reads retain only known
 * non-negative safe integers; `writeRunBudget()` is the strict atomic write
 * path and an empty object clears the section. Unrelated saves preserve valid
 * values, and serve CLI/env or per-request overrides are never persisted.
 * Custom per-role model prices remain programmatic-only.
 *
 * Env pinning: Python strips `TWO_BROTHERS_*`-pinned fields in
 * `server._persistence_snapshot` because the server owns RuntimeSettings.
 * This port has no server module, so `write()` strips the pinned
 * `(role, field)` pairs itself — env values are the source of truth for
 * their fields while set and must never reach settings.json (a removed var
 * would otherwise resurrect the value from disk, and an env API key must
 * never be persisted at all).
 */
import * as fs from "node:fs";
import * as path from "node:path";

import {
  DEFAULT_APPROVAL_MODE,
  normalizeApprovalMode,
  type ApprovalMode,
} from "./permissions.ts";
import { normalizeEffortValue, type EffortValue } from "./effort.ts";
import { httpUrlOrigin, normalizeEndpointBaseUrl, sameHttpOrigin } from "./credential_origin.ts";
import { defaultSecretBox, type SecretBox } from "./secretbox.ts";
import {
  acceptanceConfigFromPersisted,
  normalizeAcceptanceConfigPatch,
  type AcceptanceConfig,
  type AcceptanceConfigPatch,
} from "./acceptance.ts";

const ROLES = ["senior", "junior"] as const;
type Role = (typeof ROLES)[number];
const ROLE_FIELDS = ["provider", "model", "base_url", "api_key", "effort"] as const;
type RoleField = (typeof ROLE_FIELDS)[number];

export interface RoleSettings extends Partial<Record<RoleField | "provider_ref", string>> {
  /** Explicit operator clearance; never reattach a seed/cross-role key. */
  api_key_cleared?: boolean;
}
export type SettingsSnapshot = Partial<Record<Role, RoleSettings>>;

/** One options-carrying plugin selection entry (`plugins.ts` `PluginSetting`). */
export interface PluginSelectionEntry {
  /** Plugin name or path, matched against discovered plugin names. */
  path: string;
  /** Per-plugin settings, validated against the plugin's `configSchema`. */
  options?: Record<string, unknown>;
}

/**
 * The shared active-plugin list (both brothers receive every plugin tool).
 * Entries are either a bare name/path (the historical shape) or a
 * `{path, options}` object carrying per-plugin settings; both round-trip
 * through the store unchanged and normalize to the same shape the plugin
 * manager accepts.
 */
export type PluginSelection = Array<string | PluginSelectionEntry>;

export interface ProviderPreset {
  name: string;
  base_url: string;
  api_key: string;
  /** Environment-variable name carrying the key; never the literal secret. */
  api_key_env?: string;
  /** Normalized origin bound to the key; empty marks unknown legacy provenance. */
  credential_origin?: string;
  /** Explicit operator clearance; prevents seeded environment-key reattachment. */
  api_key_cleared?: boolean;
  /** Preset flavor; only "openai-compatible" exists today (default on read). */
  kind: string;
  /** Manual model list for the preset (model discovery is deferred; default []). */
  models: string[];
  /**
   * Additive context window in tokens for models this preset serves (snake_case
   * like `base_url`). A positive safe integer; `0`/absent means unknown. Seeds
   * may omit it, and older stored presets never carry it — absent behaves
   * exactly like 0. Reading is fail-soft: a negative, float or string value is
   * dropped (unknown), never coerced.
   */
  context_window?: number;
  /**
   * Additive models.dev provider id this preset was imported from (snake_case
   * like the other persisted fields). Absent on manual/legacy presets. It lets
   * `/api/model-efforts` keep resolving model-declared levels after the preset
   * is renamed, because the catalog id is stable while the preset name is the
   * operator's own. Bounded by {@link PROVIDER_CATALOG_ID_RE}; a value that
   * does not match is dropped on read (never coerced).
   */
  catalog_id?: string;
}

/** Preset `kind` default — additive field, tolerant at the boundary. */
export const PROVIDER_KIND_DEFAULT = "openai-compatible";

/**
 * One models.dev catalog provider id: bounded, lowercase, URL-safe. This is
 * both the route id grammar and the persisted `catalog_id` grammar, so the
 * settings store and the catalog routes can never disagree.
 */
export const PROVIDER_CATALOG_ID_RE = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const PROVIDER_API_KEY_ENV_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

function providerApiKeyEnv(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  return PROVIDER_API_KEY_ENV_RE.test(name) ? name : undefined;
}

/** Unknown/mismatched legacy provenance stays unknown so use fails closed. */
function storedCredentialOrigin(value: unknown, baseUrl: string, keyed: boolean): string | undefined {
  if (typeof value !== "string" || !value.trim()) return keyed ? "" : undefined;
  try {
    const origin = httpUrlOrigin(value, "preset credential origin");
    return sameHttpOrigin(origin, baseUrl) ? origin : keyed ? "" : undefined;
  } catch {
    return keyed ? "" : undefined;
  }
}

/** One usable preset context window: a positive safe integer, else unknown. */
function providerContextWindow(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

/** One usable preset `catalog_id`: a bounded catalog id, else absent. */
function providerCatalogId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.trim().toLowerCase();
  return PROVIDER_CATALOG_ID_RE.test(id) ? id : undefined;
}

/** Max session-allowed pairs persisted per session (oldest dropped first). */
export const MAX_SESSION_APPROVALS = 64;

/** Top-level settings section carrying the operator approval mode. */
export const APPROVAL_POLICY_SECTION = "approval_policy";

/** Top-level settings section carrying the run-level compaction budgets. */
export const COMPACTION_SECTION = "compaction";

/** Top-level settings section carrying the whole-run cross-role allowance. */
export const RUN_BUDGET_SECTION = "run_budget";

/** Top-level settings section carrying the executable acceptance gate. */
export const ACCEPTANCE_SECTION = "acceptance";

/** Persisted snake_case acceptance configuration (arguments are never secrets). */
export interface PersistedAcceptanceSettings {
  command?: string[];
  timeout_ms?: number;
  required?: boolean;
}

/** Schema version written by every settings write path. */
export const SETTINGS_SCHEMA_VERSION = 1;

/** Process-local suffix for collision-free atomic-write temp names. */
let settingsWriteTempCounter = 0;

/**
 * Optional sections for one atomic `write()` call. Present entries replace
 * their section; omitted entries keep today's preserve-when-absent behavior.
 * An empty compaction/run_budget/acceptance object clears that section.
 */
export interface SettingsWriteSections {
  approval_policy?: ApprovalMode;
  compaction?: PersistedCompactionSettings;
  run_budget?: PersistedRunBudgetSettings;
  acceptance?: PersistedAcceptanceSettings;
}

/**
 * Base class for every typed settings-write refusal. The server maps it (and
 * both subclasses) to HTTP 409 so a write never becomes a generic 500.
 */
export class SettingsWriteRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsWriteRefusedError";
  }
}

/**
 * Raised by every write path when `sessions/settings.json` carries a schema
 * version newer than this release understands. Reads stay tolerant; writes
 * refuse rather than downgrading the document (and dropping sections the newer
 * release added).
 */
export class SettingsSchemaVersionError extends SettingsWriteRefusedError {
  /** Stored schema version that this release cannot write. */
  readonly version: number;
  /** The schema version this release reads and writes. */
  readonly supported: number;

  constructor(version: number, supported: number = SETTINGS_SCHEMA_VERSION) {
    super(
      `settings.json schema version ${version} was written by a newer release ` +
        `(this release supports version ${supported}); refusing to overwrite it ` +
        `— upgrade Two Brothers or restore a backup`,
    );
    this.name = "SettingsSchemaVersionError";
    this.version = version;
    this.supported = supported;
  }
}

/**
 * Raised by every write path when `sessions/settings.json` exists but cannot
 * be read (permission, sharing violation, I/O error). Reads stay fail-soft;
 * a write must never replace a document it could not inspect, because it could
 * silently downgrade a newer version or drop sections.
 */
export class SettingsReadOnlyError extends SettingsWriteRefusedError {
  /**
   * Underlying read/stat failure description. Node error messages may name
   * the absolute settings path; they never include key material or file
   * contents, and the reason is diagnostics only.
   */
  readonly reason: string;

  constructor(reason: string) {
    super(
      `settings.json exists but cannot be read (${reason}); refusing to overwrite it ` +
        `— check file permissions/antivirus locking and retry`,
    );
    this.name = "SettingsReadOnlyError";
    this.reason = reason;
  }
}

/**
 * One settings document's schema state (`GET /api/settings` exposes it
 * additively as `schema`). `version` is the stored top-level integer, or
 * `null` when the file is legacy/invalid/unreadable; `writable` is false for a
 * version newer than this release and for an existing-but-unreadable file.
 * `readable: false` and `reason` are added only for the unreadable case, so the
 * existing shape stays byte-compatible everywhere else.
 */
export interface SettingsSchemaState {
  version: number | null;
  supported: number;
  writable: boolean;
  readable?: boolean;
  reason?: string;
}

/**
 * Top-level sections this release owns. `write()` rebuilds these (dropping
 * legacy plugin keys on purpose) and copies every other top-level section
 * through unchanged, so a same-version extension survives a save. The
 * dedicated `subagent` route is handled explicitly by `write()`'s optional
 * fourth argument and otherwise preserved by that same copy-through.
 */
const KNOWN_SECTIONS = new Set<string>([
  ...ROLES,
  "plugins",
  "plugins_senior",
  "plugins_junior",
  "providers",
  "approvals",
  APPROVAL_POLICY_SECTION,
  COMPACTION_SECTION,
  RUN_BUDGET_SECTION,
  ACCEPTANCE_SECTION,
  "version",
]);

/** The stored top-level schema version, or null when missing/invalid (legacy). */
function storedSchemaVersion(raw: Record<string, unknown>): number | null {
  const value = raw.version;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * The persisted run-level auto-compaction budgets (snake_case, like the rest
 * of the settings file). Every value is an integer >= 0; 0 means off/unknown
 * (the field behaves as if it were absent). Unknown keys never survive a read.
 */
export interface PersistedCompactionSettings {
  threshold_chars?: number;
  threshold_tokens?: number;
  keep_recent_chars?: number;
  context_window?: number;
}

/** The known fields of the `compaction` section, in a stable order. */
const COMPACTION_KEYS = [
  "threshold_chars",
  "threshold_tokens",
  "keep_recent_chars",
  "context_window",
] as const;

/** One usable persisted budget: a safe integer >= 0 (0 = off/unknown). */
function isCompactionBudget(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * The stored `compaction` section normalized to its four known keys.
 * Fail-closed and never throwing: a non-object section reads as absent,
 * unknown keys are dropped, and only safe integer budgets >= 0 survive (a
 * string, float, negative, NaN or infinite value is dropped). A section whose
 * every field is invalid reads back as absent.
 */
function compactionSection(value: unknown): PersistedCompactionSettings {
  const out: PersistedCompactionSettings = {};
  if (!isRecord(value)) return out;
  for (const key of COMPACTION_KEYS) {
    const budget = value[key];
    if (isCompactionBudget(budget)) out[key] = budget;
  }
  return out;
}

/**
 * Strict validation for a `compaction` write (a `PUT /api/settings` section):
 * the value must be an object whose every own key is one of the four known
 * fields and whose value is a safe integer >= 0. Anything else throws a
 * `TypeError` naming the offending field, before the file is touched. Unlike
 * the read path this never drops silently — a bad write is the caller's bug.
 */
export function strictCompactionSettings(value: unknown): PersistedCompactionSettings {
  if (!isRecord(value)) throw new TypeError("compaction must be an object");
  const out: PersistedCompactionSettings = {};
  for (const key of Object.keys(value)) {
    if (!(COMPACTION_KEYS as readonly string[]).includes(key)) {
      throw new TypeError(`unknown compaction field: ${key}`);
    }
    const budget = value[key];
    if (budget === undefined) continue;
    if (!isCompactionBudget(budget)) {
      throw new TypeError(
        `invalid compaction ${key}: ${String(budget)} (use an integer >= 0; 0 = off/unknown)`,
      );
    }
    out[key as keyof PersistedCompactionSettings] = budget;
  }
  return out;
}

/**
 * Persisted whole-run cross-role allowance. Zero is meaningful: it is an active
 * zero-token/nano-USD allowance, not "off". Custom per-role prices remain a
 * programmatic-only RunBudget feature and are deliberately not persisted.
 */
export interface PersistedRunBudgetSettings {
  max_tokens?: number;
  max_cost_nano_usd?: number;
}

const RUN_BUDGET_KEYS = ["max_tokens", "max_cost_nano_usd"] as const;

/** Tolerant read: retain only known, non-negative safe-integer allowances. */
function runBudgetSection(value: unknown): PersistedRunBudgetSettings {
  const out: PersistedRunBudgetSettings = {};
  if (!isRecord(value)) return out;
  for (const key of RUN_BUDGET_KEYS) {
    const budget = value[key];
    if (typeof budget === "number" && Number.isSafeInteger(budget) && budget >= 0) {
      out[key] = budget;
    }
  }
  return out;
}

/** Strict write/API validation: no coercion and no unknown budget fields. */
export function strictRunBudgetSettings(value: unknown): PersistedRunBudgetSettings {
  if (!isRecord(value)) throw new TypeError("run_budget must be an object");
  const out: PersistedRunBudgetSettings = {};
  for (const key of Object.keys(value)) {
    if (!(RUN_BUDGET_KEYS as readonly string[]).includes(key)) {
      throw new TypeError(`unknown run_budget field: ${key}`);
    }
    const budget = value[key];
    if (budget === undefined) continue;
    if (typeof budget !== "number" || !Number.isSafeInteger(budget) || budget < 0) {
      throw new TypeError(
        `invalid run_budget ${key}: ${String(budget)} (use a non-negative safe integer)`,
      );
    }
    out[key as keyof PersistedRunBudgetSettings] = budget;
  }
  return out;
}

/** Strict validation for one persisted `acceptance` section. */
export function strictPersistedAcceptanceSettings(
  value: unknown,
): PersistedAcceptanceSettings {
  if (!isRecord(value)) throw new TypeError("acceptance must be an object");
  const allowed = new Set(["command", "timeout_ms", "required"]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new TypeError(`unknown acceptance field: ${key}`);
  }
  const patch: AcceptanceConfigPatch = {};
  if (Object.hasOwn(value, "command")) patch.command = value.command as string[] | null;
  if (Object.hasOwn(value, "timeout_ms")) patch.timeoutMs = value.timeout_ms as number;
  if (Object.hasOwn(value, "required")) patch.required = value.required as boolean;
  const normalized = normalizeAcceptanceConfigPatch({
    ...(Object.hasOwn(patch, "command") ? { command: patch.command } : {}),
    ...(patch.timeoutMs !== undefined ? { timeout_ms: patch.timeoutMs } : {}),
    ...(patch.required !== undefined ? { required: patch.required } : {}),
  });
  const out: PersistedAcceptanceSettings = {};
  if (normalized.command !== undefined && normalized.command !== null) {
    out.command = [...normalized.command];
  }
  if (normalized.timeoutMs !== undefined) out.timeout_ms = normalized.timeoutMs;
  if (normalized.required !== undefined) out.required = normalized.required;
  return out;
}

/** Bound on one persisted pair key (a shell command is the longest target). */
export const MAX_APPROVAL_PAIR_KEY_CHARS = 4096;

/**
 * The stored `approval_policy` mode, fail-closed: a missing/non-object section
 * or an unknown mode value reads as `ask`. Tolerant only in shape — the mode
 * itself must be one of the exact `ApprovalMode` names.
 */
function approvalPolicyOf(value: unknown): ApprovalMode {
  if (!isRecord(value)) return DEFAULT_APPROVAL_MODE;
  return normalizeApprovalMode(value.mode) ?? DEFAULT_APPROVAL_MODE;
}

/** One `approvalPairKey`-shaped string, or null when not a usable pair key. */
function normalizeApprovalPairKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const key = value.trim();
  if (!key || key.length > MAX_APPROVAL_PAIR_KEY_CHARS) return null;
  return key;
}

/**
 * The stored `approvals` section normalized to `{session file: [pair key]}`.
 * Tolerant at the boundary: non-object sections and non-array session values
 * contribute nothing, only non-empty string entries survive, duplicates
 * collapse in order, and each list keeps at most the newest
 * `MAX_SESSION_APPROVALS` entries. A null-prototype map keeps a hostile
 * `__proto__` key from touching the object prototype.
 */
function approvalSection(value: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = Object.create(null);
  if (!isRecord(value)) return out;
  for (const [session, raw] of Object.entries(value)) {
    if (!session || path.basename(session) !== session) continue;
    if (!Array.isArray(raw)) continue;
    const seen = new Set<string>();
    const list: string[] = [];
    for (const item of raw) {
      const key = normalizeApprovalPairKey(item);
      if (key === null || seen.has(key)) continue;
      seen.add(key);
      list.push(key);
    }
    if (list.length > 0) out[session] = list.slice(-MAX_SESSION_APPROVALS);
  }
  return out;
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string" && v.length > 0);
}

/**
 * One persisted plugin entry normalized to its shared-list form, or null when
 * it carries no usable name (`{path, options}` objects keep their options).
 */
function pluginEntry(value: unknown): string | PluginSelectionEntry | null {
  if (typeof value === "string") {
    const name = value.trim();
    return name ? name : null;
  }
  if (!isRecord(value)) return null;
  const entryPath = typeof value.path === "string" ? value.path.trim() : "";
  if (!entryPath) return null;
  return isRecord(value.options)
    ? { path: entryPath, options: { ...value.options } }
    : { path: entryPath };
}

/** Dedupe key of a selection entry (the plugin name or path). */
function pluginKey(entry: string | PluginSelectionEntry): string {
  return typeof entry === "string" ? entry : entry.path;
}

/**
 * Plugin names from one persisted value. Tolerant at the boundary: the
 * current shape is the shared list (an array); the legacy per-role object
 * (`{"senior": [...], "junior": [...]}`) is merged into that list with order
 * preserved and duplicates dropped. Anything else contributes nothing.
 * String entries stay strings; `{path, options}` entries are kept as objects
 * so per-plugin settings round-trip.
 */
function pluginNames(value: unknown): PluginSelection {
  const out: PluginSelection = [];
  const seen = new Set<string>();
  const add = (item: unknown): void => {
    const entry = pluginEntry(item);
    if (entry === null) return;
    const key = pluginKey(entry);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(entry);
  };
  if (Array.isArray(value)) {
    for (const item of value) add(item);
  } else if (isRecord(value)) {
    for (const role of ROLES) {
      const list = value[role];
      if (Array.isArray(list)) for (const item of list) add(item);
    }
  }
  return out;
}

/** Operator-facing role view — no API key material, only whether one is set. */
export interface PublicRoleSettings {
  provider: string | null;
  model: string | null;
  base_url: string | null;
  api_key_set: boolean;
  provider_ref: string | null;
  effort: EffortValue | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function sealMany(box: SecretBox, texts: string[]): string[] {
  return texts.length > 0 ? box.sealMany(texts) : [];
}

function unsealMany(box: SecretBox, storeds: string[]): string[] {
  return storeds.length > 0 ? box.unsealMany(storeds) : [];
}

/**
 * `(role, field)` pairs currently forced by `TWO_BROTHERS_*` env vars.
 * Ports `server._env_pinned_pairs`.
 */
export function envPinnedPairs(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const pairs = new Set<string>();
  if (env.TWO_BROTHERS_PROVIDER === "openai" || env.TWO_BROTHERS_PROVIDER === "mock") {
    pairs.add("senior:provider");
    pairs.add("junior:provider");
  }
  for (const [envName, field] of [
    ["TWO_BROTHERS_BASE_URL", "base_url"],
    ["TWO_BROTHERS_API_KEY", "api_key"],
  ] as Array<[string, RoleField]>) {
    if (env[envName]) {
      pairs.add(`senior:${field}`);
      pairs.add(`junior:${field}`);
    }
  }
  if (env.TWO_BROTHERS_SENIOR_MODEL) pairs.add("senior:model");
  if (env.TWO_BROTHERS_JUNIOR_MODEL) pairs.add("junior:model");
  // Stage 18 per-role endpoint env vars pin their role's fields (the new
  // CLI flags' env equivalents) — same never-persisted rule as the shared pair.
  for (const role of ROLES) {
    const prefix = role === "senior" ? "TWO_BROTHERS_SENIOR" : "TWO_BROTHERS_JUNIOR";
    if (env[`${prefix}_BASE_URL`]) pairs.add(`${role}:base_url`);
    if (env[`${prefix}_API_KEY`]) pairs.add(`${role}:api_key`);
  }
  return pairs;
}

/** JSON-backed persistence of per-role Senior/Junior settings. */
export class SettingsStore {
  readonly filePath: string;
  private readonly secretBox: SecretBox;
  /** Non-null after a read where the file exists but could not be read. */
  private lastReadUnreadable: string | null = null;

  constructor(filePath: string, secretBox: SecretBox = defaultSecretBox()) {
    this.filePath = filePath;
    this.secretBox = secretBox;
  }

  private readRaw(): Record<string, unknown> {
    this.lastReadUnreadable = null;
    let text: string;
    try {
      text = fs.readFileSync(this.filePath, "utf-8");
    } catch (exc) {
      const code = (exc as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return {}; // genuinely missing
      // Existing but unreadable (EACCES, EBUSY, EISDIR, EIO, sharing
      // violation/AV lock...). Distinguish it from a missing path so a write
      // can fail closed; reads still return the fail-soft empty document.
      try {
        fs.statSync(this.filePath);
      } catch (statExc) {
        const statCode = (statExc as NodeJS.ErrnoException).code;
        // A missing path is not an unreadable document. Any other stat
        // failure leaves existence unproven, so writes stay fail-closed.
        if (statCode === "ENOENT" || statCode === "ENOTDIR") return {};
      }
      this.lastReadUnreadable = exc instanceof Error ? exc.message : String(exc);
      return {};
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return {}; // syntactically corrupt: fail-soft legacy behavior
    }
    return isRecord(raw) ? raw : {};
  }

  /**
   * The document's schema state, read fail-soft: a missing/invalid version
   * reports `null` (legacy) and is writable; an integer newer than
   * `SETTINGS_SCHEMA_VERSION` makes the document read-only, and an existing
   * file that cannot be read reports `writable: false` plus `readable: false`
   * and a reason (never throwing).
   */
  schemaState(): SettingsSchemaState {
    const raw = this.readRaw();
    const version = storedSchemaVersion(raw);
    if (this.lastReadUnreadable !== null) {
      return {
        version: null,
        supported: SETTINGS_SCHEMA_VERSION,
        writable: false,
        readable: false,
        reason: this.lastReadUnreadable,
      };
    }
    return {
      version,
      supported: SETTINGS_SCHEMA_VERSION,
      writable: version === null || version <= SETTINGS_SCHEMA_VERSION,
    };
  }

  /**
   * Refuse a document written by a newer release, or one that exists but could
   * not be read. Every write path calls this after reading the current
   * document and before writing, so a downgrade or a blind replacement can
   * never drop the newer/unread bytes.
   */
  private assertWritable(raw: Record<string, unknown>): void {
    if (this.lastReadUnreadable !== null) {
      throw new SettingsReadOnlyError(this.lastReadUnreadable);
    }
    const version = storedSchemaVersion(raw);
    if (version !== null && version > SETTINGS_SCHEMA_VERSION) {
      throw new SettingsSchemaVersionError(version);
    }
  }

  /** Decrypted settings by role. Missing/corrupt file -> `{}`. */
  read(): SettingsSnapshot {
    const raw = this.readRaw();
    const out: SettingsSnapshot = {};
    const pending: Array<{ entry: RoleSettings }> = [];
    for (const role of ROLES) {
      const data = raw[role];
      if (!isRecord(data)) continue;
      const entry: RoleSettings = {};
      for (const field of ROLE_FIELDS) {
        if (field === "effort") {
          const effort = normalizeEffortValue(data[field]);
          if (effort !== null) entry.effort = effort;
          continue;
        }
        const value = asNonEmptyString(data[field]);
        if (value !== undefined && field !== "api_key") entry[field] = value;
        else if (value !== undefined) {
          pending.push({ entry }); // api_key unsealed in one batch below
          entry.api_key = value; // placeholder position, overwritten after batch
        }
      }
      const ref = asNonEmptyString(data.provider_ref);
      if (ref !== undefined) entry.provider_ref = ref;
      if (data.api_key_cleared === true) entry.api_key_cleared = true;
      out[role] = entry;
    }
    if (pending.length > 0) {
      const unsealed = unsealMany(this.secretBox, pending.map((p) => p.entry.api_key as string));
      pending.forEach((p, i) => {
        p.entry.api_key = unsealed[i];
      });
    }
    return out;
  }

  /**
   * Decrypted dedicated helper route (`subagent` section), or `{}` when the
   * operator never configured one. The shape is the same as one role entry:
   * provider/model/base_url/api_key/provider_ref/effort, with the key unsealed.
   * A corrupt/missing section reads as absent, never as invented fields.
   */
  readSubagent(): RoleSettings {
    const data = this.readRaw().subagent;
    if (!isRecord(data)) return {};
    const entry: RoleSettings = {};
    let storedKey: string | undefined;
    for (const field of ROLE_FIELDS) {
      if (field === "effort") {
        const effort = normalizeEffortValue(data[field]);
        if (effort !== null) entry.effort = effort;
        continue;
      }
      const value = asNonEmptyString(data[field]);
      if (value === undefined) continue;
      if (field === "api_key") storedKey = value;
      else entry[field] = value;
    }
    const ref = asNonEmptyString(data.provider_ref);
    if (ref !== undefined) entry.provider_ref = ref;
    if (data.api_key_cleared === true) entry.api_key_cleared = true;
    if (storedKey !== undefined) entry.api_key = this.secretBox.unseal(storedKey);
    return entry;
  }

  /**
   * The persisted shared active-plugin list (empty when absent).
   *
   * Legacy shapes are merged in fail-soft: a per-role `{senior, junior}`
   * section and top-level `plugins_senior`/`plugins_junior` keys both
   * contribute their names in senior-then-junior order, deduplicated.
   */
  readPlugins(): PluginSelection {
    const raw = this.readRaw();
    const out = pluginNames(raw.plugins);
    const seen = new Set(out.map(pluginKey));
    for (const legacyKey of ["plugins_senior", "plugins_junior"]) {
      for (const entry of pluginNames(raw[legacyKey])) {
        const key = pluginKey(entry);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(entry);
      }
    }
    return out;
  }

  /**
   * The persisted provider presets, API keys decrypted (empty when absent).
   *
   * Tolerant at the boundary: entries missing a non-empty `name` or
   * `base_url` are dropped, unknown fields are ignored.
   */
  readProviders(): ProviderPreset[] {
    const section = this.readRaw().providers;
    if (!Array.isArray(section)) return [];
    const kept: Array<{
      name: string;
      base_url: string;
      stored: string | null;
      kind: string;
      models: string[];
      context_window?: number;
      catalog_id?: string;
      api_key_env?: string;
      credential_origin?: string;
      api_key_cleared?: boolean;
    }> = [];
    for (const item of section) {
      if (!isRecord(item)) continue;
      const name = asNonEmptyString(item.name);
      const baseUrl = asNonEmptyString(item.base_url);
      if (name === undefined || baseUrl === undefined) continue;
      const key = item.api_key;
      const stored = typeof key === "string" && key ? key : null;
      const envName = providerApiKeyEnv(item.api_key_env);
      kept.push({
        name,
        base_url: baseUrl,
        stored,
        kind: asNonEmptyString(item.kind) ?? PROVIDER_KIND_DEFAULT,
        models: asStringList(item.models),
        context_window: providerContextWindow(item.context_window),
        catalog_id: providerCatalogId(item.catalog_id),
        api_key_env: envName,
        credential_origin: storedCredentialOrigin(item.credential_origin, baseUrl, Boolean(stored || envName)),
        api_key_cleared: item.api_key_cleared === true,
      });
    }
    const unsealed = unsealMany(
      this.secretBox,
      kept.map((k) => k.stored ?? ""),
    );
    return kept.map((k, i) => ({
      name: k.name,
      base_url: k.base_url,
      api_key: k.stored ? unsealed[i] : "",
      kind: k.kind,
      models: [...k.models],
      ...(k.context_window !== undefined ? { context_window: k.context_window } : {}),
      ...(k.catalog_id !== undefined ? { catalog_id: k.catalog_id } : {}),
      ...(k.api_key_env !== undefined ? { api_key_env: k.api_key_env } : {}),
      ...(k.credential_origin !== undefined ? { credential_origin: k.credential_origin } : {}),
      ...(k.api_key_cleared === true ? { api_key_cleared: true } : {}),
    }));
  }

  /**
   * The persisted operator approval mode, fail-closed: a missing/corrupt
   * section or an unknown mode reads as `ask`. Never returns a mode the
   * operator did not explicitly persist.
   */
  readApprovalPolicy(): ApprovalMode {
    return approvalPolicyOf(this.readRaw()[APPROVAL_POLICY_SECTION]);
  }

  /**
   * Persist one operator approval mode (the only write path for the section).
   * Rejects a value outside the strict `ApprovalMode` enum before touching
   * disk — a mode can never arrive from a model or tool call, only from the
   * validated server/CLI surface. Atomic (temp file + rename); every other
   * section is preserved, and a corrupt `approval_policy` reads back as the
   * fail-closed default.
   */
  writeApprovalPolicy(mode: ApprovalMode): void {
    const normalized = normalizeApprovalMode(mode);
    if (normalized === null) {
      throw new TypeError(`invalid approval mode: ${String(mode)}`);
    }
    const raw = this.readRaw();
    this.assertWritable(raw);
    raw[APPROVAL_POLICY_SECTION] = { mode: normalized };
    this.writeRaw(raw);
  }

  /**
   * The persisted run-level compaction budgets (only valid fields; `{}` when
   * the section is missing, corrupt, or carries no usable integer). Reading
   * never throws and never writes: this is the fail-closed direction — a
   * damaged section can make compaction *less* aggressive, never sneak a
   * budget the operator did not store.
   */
  readCompaction(): PersistedCompactionSettings {
    return compactionSection(this.readRaw()[COMPACTION_SECTION]);
  }

  /**
   * Persist the run-level compaction budgets (the only write path for the
   * section). Strict: every present key must be one of the four known fields
   * with a safe integer value >= 0 — a bad value or unknown key is rejected
   * before touching disk. Atomic (temp file + rename); every other section is
   * preserved, and a corrupt `compaction` section reads back as absent. An
   * empty section removes the key entirely rather than storing `{}`.
   */
  writeCompaction(settings: PersistedCompactionSettings): void {
    const normalized = strictCompactionSettings(settings);
    const raw = this.readRaw();
    this.assertWritable(raw);
    if (Object.keys(normalized).length > 0) raw[COMPACTION_SECTION] = normalized;
    else delete raw[COMPACTION_SECTION];
    this.writeRaw(raw);
  }

  /** Stored whole-run allowance, tolerant and key-free (`{}` when unusable). */
  readRunBudget(): PersistedRunBudgetSettings {
    return runBudgetSection(this.readRaw()[RUN_BUDGET_SECTION]);
  }

  /**
   * Replace the whole-run allowance atomically. Zero is retained as an active
   * allowance; an empty object clears the section. Every other settings section
   * survives unchanged, and newer/unreadable documents still refuse the write.
   */
  writeRunBudget(settings: PersistedRunBudgetSettings): void {
    const normalized = strictRunBudgetSettings(settings);
    const raw = this.readRaw();
    this.assertWritable(raw);
    if (Object.keys(normalized).length > 0) raw[RUN_BUDGET_SECTION] = normalized;
    else delete raw[RUN_BUDGET_SECTION];
    this.writeRaw(raw);
  }

  /** Full effective acceptance config; missing/damaged fields use safe defaults. */
  readAcceptance(): AcceptanceConfig {
    return acceptanceConfigFromPersisted(this.readRaw()[ACCEPTANCE_SECTION]);
  }

  /** Replace (or with `{}`, remove) the persisted acceptance section atomically. */
  writeAcceptance(settings: PersistedAcceptanceSettings): void {
    const normalized = strictPersistedAcceptanceSettings(settings);
    const raw = this.readRaw();
    this.assertWritable(raw);
    if (Object.keys(normalized).length > 0) raw[ACCEPTANCE_SECTION] = normalized;
    else delete raw[ACCEPTANCE_SECTION];
    this.writeRaw(raw);
  }

  /**
   * Persisted session-allowed `approvalPairKey` pairs for one session file
   * (empty when the session has none, when the section is missing/corrupt, or
   * when the file cannot be read — the fail-closed direction for approvals).
   */
  readSessionApprovals(session: string): string[] {
    if (typeof session !== "string" || !session) return [];
    const section = approvalSection(this.readRaw().approvals);
    return Object.hasOwn(section, session) ? [...section[session]] : [];
  }

  /**
   * Persist one session allow pair for a session file and return the stored
   * list (newest last). `pairKey` must already be `approvalPairKey`-shaped; the
   * server derives it from the pending approval request. Additive and
   * idempotent; the write is atomic (temp file + rename) and keeps every other
   * section. Throws when the file cannot be written — the server persists
   * *before* resolving the approval, so a failed write leaves nothing
   * auto-allowed.
   */
  addSessionApproval(session: string, pairKey: string): string[] {
    const key = normalizeApprovalPairKey(pairKey);
    if (!session || key === null) return [];
    const raw = this.readRaw();
    this.assertWritable(raw);
    const section = approvalSection(raw.approvals);
    const list = Object.hasOwn(section, session) ? [...section[session]] : [];
    if (!list.includes(key)) {
      list.push(key);
      if (list.length > MAX_SESSION_APPROVALS) {
        list.splice(0, list.length - MAX_SESSION_APPROVALS);
      }
    }
    section[session] = list;
    raw.approvals = section;
    this.writeRaw(raw);
    return [...list];
  }

  /**
   * Drop one session's persisted allows (called when the session is deleted)
   * and keep every other session and section. Returns `true` when a write
   * happened; a missing session is a no-op.
   */
  clearSessionApprovals(session: string): boolean {
    if (typeof session !== "string" || !session) return false;
    const raw = this.readRaw();
    this.assertWritable(raw);
    const section = approvalSection(raw.approvals);
    if (!Object.hasOwn(section, session)) return false;
    delete section[session];
    if (Object.keys(section).length > 0) raw.approvals = section;
    else delete raw.approvals;
    this.writeRaw(raw);
    return true;
  }

  /**
   * Persist settings; `api_key` values arrive plaintext and are encrypted
   * before touching disk (all keys of this write in one secretbox batch).
   *
   * `plugins` is the shared active-plugin list, written into the top-level
   * `plugins` section unencrypted. A legacy per-role object is still
   * accepted on write and merged into that list (fail-soft for older
   * callers). When omitted, an existing section is normalized and preserved
   * so plain role-settings saves cannot wipe it — and any legacy per-role
   * keys on disk are dropped by that save. The same preserve-when-omitted
   * rule applies to `providers` (preset list, `api_key` encrypted for disk).
   * The `approvals` section (session allow lists) is always preserved here —
   * this method saves role settings, plugins and providers only. The
   * `approval_policy` section is preserved the same way when it exists on
   * disk (a corrupt one is rewritten as the fail-closed `ask`), and the
   * `compaction` section is preserved when it carries at least one valid
   * budget (a corrupt one is dropped, never rewritten with invented values).
   *
   * Fields currently pinned by `TWO_BROTHERS_*` env vars are stripped from
   * the roles being written — env values must never reach the file (see
   * module docstring). The optional `subagent` argument writes the dedicated
   * helper route in the same atomic pass (its key is sealed with the role
   * keys); omitting it preserves whatever `subagent` section is on disk.
   *
   * The optional `sections` argument replaces the approval/compaction/budget/
   * acceptance sections in the same atomic write. Omitted sections keep the
   * preserve-when-absent rules above; an empty object clears that section.
   */
  write(
    settings: Record<string, unknown>,
    plugins?: unknown,
    providers?: unknown[],
    subagent?: unknown,
    sections?: SettingsWriteSections,
  ): void {
    const raw = this.readRaw();
    this.assertWritable(raw);
    // Same-version extensions: copy every top-level section this release does
    // not own. Known sections are rebuilt below (legacy plugin keys are
    // deliberately dropped by that rebuild).
    const payload: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (!KNOWN_SECTIONS.has(key)) payload[key] = value;
    }
    const pinned = envPinnedPairs();
    const pending: Array<{ holder: Record<string, unknown> }> = [];
    const validateConnectionEntry = (
      entry: Record<string, unknown>,
      previous: unknown,
      label: string,
    ): void => {
      const baseUrl = asNonEmptyString(entry.base_url);
      const apiKey = asNonEmptyString(entry.api_key);
      if (entry.api_key_cleared === true && apiKey !== undefined) {
        throw new Error(`${label} API key and explicit key clearance are mutually exclusive`);
      }
      const normalizedBase = baseUrl !== undefined
        ? normalizeEndpointBaseUrl(baseUrl, `${label} base URL`)
        : undefined;
      if (normalizedBase !== undefined) entry.base_url = normalizedBase;
      if (
        apiKey !== undefined &&
        normalizedBase !== undefined &&
        isRecord(previous) &&
        asNonEmptyString(previous.api_key) !== undefined
      ) {
        let movedOrigin = false;
        try {
          movedOrigin = !sameHttpOrigin(
            asNonEmptyString(previous.base_url) ?? "",
            normalizedBase,
          );
        } catch {
          movedOrigin = true;
        }
        if (movedOrigin) {
          const previousKey = this.secretBox.unseal(asNonEmptyString(previous.api_key) as string);
          if (previousKey.trim() === apiKey.trim()) {
            throw new Error(
              `${label} base URL change cannot reuse the previous API key; ` +
                "set a replacement API key or explicitly clear it",
            );
          }
        }
      }
    };

    for (const role of ROLES) {
      const data = settings[role];
      if (!isRecord(data)) continue;
      const entry: Record<string, unknown> = {};
      for (const field of ROLE_FIELDS) {
        if (field === "effort") {
          const effort = normalizeEffortValue(data[field]);
          if (effort !== null) entry.effort = effort;
          continue;
        }
        const value = asNonEmptyString(data[field]);
        if (value === undefined || pinned.has(`${role}:${field}`)) continue;
        if (field === "api_key") {
          pending.push({ holder: entry }); // sealed in one batch below
        }
        entry[field] = value;
      }
      const ref = asNonEmptyString(data.provider_ref);
      if (ref !== undefined) entry.provider_ref = ref;
      if (data.api_key_cleared === true) entry.api_key_cleared = true;
      validateConnectionEntry(entry, raw[role], role);
      payload[role] = entry;
    }

    // Optional dedicated helper route. When the caller passes `undefined`, the
    // unknown-section copy above already preserved any stored `subagent`
    // section; passing an object (or `{}`) replaces it. It is deliberately not
    // a protocol role: no env pins apply, and a corrupt/missing section reads
    // back as an absent route.
    if (subagent !== undefined) {
      const entry: Record<string, unknown> = {};
      if (isRecord(subagent)) {
        for (const field of ROLE_FIELDS) {
          if (field === "effort") {
            const effort = normalizeEffortValue(subagent[field]);
            if (effort !== null) entry.effort = effort;
            continue;
          }
          const value = asNonEmptyString(subagent[field]);
          if (value === undefined) continue;
          if (field === "api_key") {
            pending.push({ holder: entry }); // sealed in one batch below
          }
          entry[field] = value;
        }
        const ref = asNonEmptyString(subagent.provider_ref);
        if (ref !== undefined) entry.provider_ref = ref;
        if (subagent.api_key_cleared === true) entry.api_key_cleared = true;
        validateConnectionEntry(entry, raw.subagent, "subagent route");
      }
      payload.subagent = entry;
    }

    if (plugins === undefined) {
      // Normalize (and thereby migrate) whatever section is already on
      // disk; write nothing when the file never carried plugins at all.
      if (
        Object.hasOwn(raw, "plugins") ||
        Object.hasOwn(raw, "plugins_senior") ||
        Object.hasOwn(raw, "plugins_junior")
      ) {
        payload.plugins = this.readPlugins();
      }
    } else {
      payload.plugins = pluginNames(plugins);
    }

    if (providers === undefined) {
      const existing = raw.providers;
      if (Array.isArray(existing)) payload.providers = existing;
    } else {
      const previousByName = new Map<string, Record<string, unknown>>();
      if (Array.isArray(raw.providers)) {
        for (const item of raw.providers) {
          if (!isRecord(item)) continue;
          const name = asNonEmptyString(item.name);
          if (name !== undefined) previousByName.set(name.toLowerCase(), item);
        }
      }
      const presets: Array<Record<string, unknown>> = [];
      for (const item of providers) {
        if (!isRecord(item)) continue;
        const name = asNonEmptyString(item.name);
        const rawBase = asNonEmptyString(item.base_url);
        if (name === undefined || rawBase === undefined) continue;
        let baseUrl: string;
        try {
          baseUrl = normalizeEndpointBaseUrl(rawBase, `preset "${name}" base URL`);
        } catch (exc) {
          if ((typeof item.api_key === "string" && item.api_key) || item.api_key_env) throw exc;
          continue;
        }
        const preset: Record<string, unknown> = {
          name,
          base_url: baseUrl,
          api_key: "",
          kind: asNonEmptyString(item.kind) ?? PROVIDER_KIND_DEFAULT,
          models: asStringList(item.models),
        };
        // Additive context window: only a positive safe integer is stored, so
        // 0/absent/invalid clears it (the preset then behaves as unknown).
        const contextWindow = providerContextWindow(item.context_window);
        if (contextWindow !== undefined) preset.context_window = contextWindow;
        // Additive catalog provenance: a bounded catalog id survives every
        // rewrite of the provider list (like the context window), so a rename
        // keeps resolving model-declared efforts.
        const catalogId = providerCatalogId(item.catalog_id);
        if (catalogId !== undefined) preset.catalog_id = catalogId;
        const key = typeof item.api_key === "string" ? item.api_key : "";
        const envName = providerApiKeyEnv(item.api_key_env);
        const cleared = item.api_key_cleared === true;
        if (cleared && (key || envName)) {
          throw new Error(`preset "${name}" cannot carry an API key and explicit key clearance together`);
        }
        const previous = previousByName.get(name.toLowerCase());
        const previousHasCredential =
          previous !== undefined &&
          (Boolean(asNonEmptyString(previous.api_key)) ||
            providerApiKeyEnv(previous.api_key_env) !== undefined ||
            asNonEmptyString(previous.credential_origin) !== undefined);
        if ((key || envName) && previousHasCredential && item.credential_origin === undefined) {
          let previousOrigin: string | undefined;
          try {
            previousOrigin = httpUrlOrigin(
              asNonEmptyString(previous?.base_url) ?? "",
              `preset "${name}" previous base URL`,
            );
          } catch {
            // An unparseable legacy endpoint has no origin that can be proven
            // equal; moving it requires an explicit replacement provenance.
          }
          if (previousOrigin !== httpUrlOrigin(baseUrl, `preset "${name}" base URL`)) {
            throw new Error(
              `preset "${name}" cannot move a stored credential to a different origin without ` +
                "binding a replacement credential_origin or explicitly clearing the API key",
            );
          }
        }
        if (key || envName) {
          let origin: string;
          if (item.credential_origin === "") {
            // Read from a legacy entry: preserve unknown provenance rather
            // than blessing an old key merely because the list was re-saved.
            origin = "";
          } else if (item.credential_origin === undefined) {
            // A caller supplying URL+key together is an explicit atomic pair.
            origin = httpUrlOrigin(baseUrl, `preset "${name}" base URL`);
          } else {
            origin = httpUrlOrigin(String(item.credential_origin), `preset "${name}" credential origin`);
            if (!sameHttpOrigin(origin, baseUrl)) {
              throw new Error(`preset "${name}" credential origin does not match its base URL`);
            }
          }
          preset.credential_origin = origin;
        } else if (item.credential_origin !== undefined) {
          // Keyless rows may retain valid provenance (for example a stored seed
          // override before its env reference is inherited). Stale legacy
          // provenance is dropped: there is no credential here to bind.
          if (item.credential_origin === "") {
            preset.credential_origin = "";
          } else {
            try {
              const origin = httpUrlOrigin(String(item.credential_origin), `preset "${name}" credential origin`);
              if (sameHttpOrigin(origin, baseUrl)) preset.credential_origin = origin;
            } catch {
              // Tolerant read/modify/write boundary for a keyless legacy row.
            }
          }
        }
        if (envName !== undefined) preset.api_key_env = envName;
        if (cleared) preset.api_key_cleared = true;
        if (key) {
          pending.push({ holder: preset });
          preset.api_key = key; // placeholder, overwritten after the batch seal
        }
        presets.push(preset);
      }
      payload.providers = presets;
    }

    const storedApprovals = approvalSection(raw.approvals);
    if (Object.keys(storedApprovals).length > 0) payload.approvals = storedApprovals;
    // Present sections replace their stored counterpart in this one write;
    // omitted ones keep the preserve-when-absent rules below. All strict
    // validation happens before writeRaw, so a bad section never half-applies.
    if (sections?.approval_policy !== undefined) {
      const mode = normalizeApprovalMode(sections.approval_policy);
      if (mode === null) {
        throw new TypeError(`invalid approval mode: ${String(sections.approval_policy)}`);
      }
      payload[APPROVAL_POLICY_SECTION] = { mode };
    } else if (Object.hasOwn(raw, APPROVAL_POLICY_SECTION)) {
      // Preserve the operator approval mode on every role-settings save; a
      // corrupt section is normalized to the fail-closed shape here.
      payload[APPROVAL_POLICY_SECTION] = { mode: approvalPolicyOf(raw[APPROVAL_POLICY_SECTION]) };
    }
    if (sections?.compaction !== undefined) {
      const normalized = strictCompactionSettings(sections.compaction);
      if (Object.keys(normalized).length > 0) payload[COMPACTION_SECTION] = normalized;
    } else {
      // Preserve the run-level compaction budgets on every role-settings save;
      // a corrupt section normalizes to absent fields (never invented values).
      const storedCompaction = compactionSection(raw[COMPACTION_SECTION]);
      if (Object.keys(storedCompaction).length > 0) {
        payload[COMPACTION_SECTION] = storedCompaction;
      }
    }
    if (sections?.run_budget !== undefined) {
      const normalized = strictRunBudgetSettings(sections.run_budget);
      if (Object.keys(normalized).length > 0) payload[RUN_BUDGET_SECTION] = normalized;
    } else {
      // A whole-run allowance survives unrelated saves. Zero is valid and
      // retained; malformed values are dropped rather than invented.
      const storedRunBudget = runBudgetSection(raw[RUN_BUDGET_SECTION]);
      if (Object.keys(storedRunBudget).length > 0) {
        payload[RUN_BUDGET_SECTION] = storedRunBudget;
      }
    }
    if (sections?.acceptance !== undefined) {
      const normalized = strictPersistedAcceptanceSettings(sections.acceptance);
      if (Object.keys(normalized).length > 0) payload[ACCEPTANCE_SECTION] = normalized;
    } else {
      // Preserve valid acceptance fields independently and exactly as stored:
      // never materialize the effective default timeout into the document. In
      // particular, a damaged command must not erase a separately persisted
      // `required: true` directive.
      const rawAcceptance = raw[ACCEPTANCE_SECTION];
      if (isRecord(rawAcceptance)) {
        const config = acceptanceConfigFromPersisted(rawAcceptance);
        const preserved: PersistedAcceptanceSettings = {};
        if (config.command !== undefined) preserved.command = [...config.command];
        if (
          typeof rawAcceptance.timeout_ms === "number" &&
          Number.isSafeInteger(rawAcceptance.timeout_ms) &&
          rawAcceptance.timeout_ms > 0
        ) {
          preserved.timeout_ms = config.timeoutMs;
        }
        if (typeof rawAcceptance.required === "boolean") {
          preserved.required = rawAcceptance.required;
        }
        if (Object.keys(preserved).length > 0) payload[ACCEPTANCE_SECTION] = preserved;
      }
    }

    if (pending.length > 0) {
      const sealed = sealMany(
        this.secretBox,
        pending.map((p) => p.holder.api_key as string),
      );
      pending.forEach((p, i) => {
        p.holder.api_key = sealed[i];
      });
    }

    this.writeRaw(payload);
  }

  /**
   * Atomic (temp file + rename) write of one settings document. Every write
   * carries the current schema version; a legacy/invalid stored value is
   * normalized here rather than copied through.
   */
  private writeRaw(payload: Record<string, unknown>): void {
    const document = { ...payload, version: SETTINGS_SCHEMA_VERSION };
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    // A directory parked at the historical temp path means this settings
    // location is unusable. Fail closed rather than silently writing under a
    // different name and hiding the broken layout. A missing/stale temp file
    // is harmless: the unique name below never reuses that path.
    let legacyTmpIsDirectory = false;
    try {
      legacyTmpIsDirectory = fs.statSync(`${this.filePath}.tmp`).isDirectory();
    } catch {
      // No legacy temp entry, or it cannot be inspected; keep writing.
    }
    if (legacyTmpIsDirectory) {
      throw new Error(`settings temp path ${this.filePath}.tmp is a directory; refusing to write`);
    }
    // A unique temp name keeps overlapping writers from clipping each other's
    // bytes; restrictive mode from creation means the file is never briefly
    // world-readable before the rename. Windows keeps the plain write path
    // because DPAPI protects the keys there.
    const suffix = `${process.pid}.${++settingsWriteTempCounter}.${Math.random()
      .toString(16)
      .slice(2)}`;
    const tmpPath = path.join(dir, `.${path.basename(this.filePath)}.${suffix}.tmp`);
    try {
      const json = JSON.stringify(document, null, 2);
      if (process.platform === "win32") {
        fs.writeFileSync(tmpPath, json, "utf-8");
      } else {
        fs.writeFileSync(tmpPath, json, { encoding: "utf-8", mode: 0o600 });
      }
      fs.renameSync(tmpPath, this.filePath);
    } catch (exc) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // best-effort cleanup only; keep the original failure
      }
      throw exc;
    }
  }

  /**
   * Operator-facing view of the persisted settings — no API key material,
   * only whether one is set (ports `RuntimeSettings.public()`).
   */
  public(): Record<Role, PublicRoleSettings> {
    const data = this.read();
    const view = (role: Role): PublicRoleSettings => {
      const entry = data[role] ?? {};
      return {
        provider: entry.provider ?? null,
        model: entry.model ?? null,
        base_url: entry.base_url ?? null,
        api_key_set: Boolean(entry.api_key),
        provider_ref: entry.provider_ref ?? null,
        effort: normalizeEffortValue(entry.effort),
      };
    };
    return { senior: view("senior"), junior: view("junior") };
  }
}


// ---------------------------------------------------------------------------
// Shared plugin-selection resolver (serve / CLI / TUI parity)
// ---------------------------------------------------------------------------

/**
 * Dedupe key of one selection entry (the plugin name or path). Shared by the
 * server, the CLI and the TUI so the three surfaces can never disagree about
 * what "the same plugin" means.
 */
export function pluginSelectionKey(entry: string | PluginSelectionEntry): string {
  return typeof entry === "string" ? entry : entry.path;
}

/**
 * Merge `names` into `target` in order, dropping duplicates (the first
 * occurrence wins, so a persisted `{path, options}` entry keeps its options
 * when an env alias repeats the bare name).
 */
export function addPluginSelectionNames(
  target: PluginSelection,
  names: readonly string[],
): PluginSelection {
  const seen = new Set(target.map(pluginSelectionKey));
  for (const name of names) {
    if (seen.has(name)) continue;
    seen.add(name);
    target.push(name);
  }
  return target;
}

/**
 * The plugin-selection env overlay: the deprecated `TWO_BROTHERS_PLUGINS_SENIOR`
 * / `TWO_BROTHERS_PLUGINS_JUNIOR` comma-separated vars stay accepted as
 * additive aliases for the one shared list (owner decision 2026-11-03 — they
 * scope no role anymore). They are an overlay only — never persisted, so
 * removing them reveals the saved list again.
 */
export function envPluginSelectionNames(env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  for (const envName of [
    "TWO_BROTHERS_PLUGINS_SENIOR",
    "TWO_BROTHERS_PLUGINS_JUNIOR",
  ] as const) {
    const raw = env[envName];
    if (!raw) continue;
    for (const part of raw.split(",")) {
      const name = part.trim();
      if (name && !out.includes(name)) out.push(name);
    }
  }
  return out;
}

/**
 * The effective plugin selection for one process: the persisted
 * `<sessionsDir>/settings.json` `plugins` list (strict opt-in; a legacy
 * per-role section or `plugins_senior`/`plugins_junior` keys are merged on
 * read, `{path, options}` entries keep their options) plus the
 * `TWO_BROTHERS_PLUGINS_SENIOR`/`_JUNIOR` env overlay. This is the single
 * resolver `serve`, `run`/`chat` and the TUI all build their `PluginManager`
 * from, so one persisted list drives every surface.
 *
 * Reading is fail-soft by construction (`SettingsStore.readPlugins` never
 * throws), so a missing/corrupt settings file resolves to an empty
 * selection — and with strict opt-in loading that means no plugin code runs.
 */
export function resolvePluginSelection(
  store: SettingsStore,
  env: NodeJS.ProcessEnv = process.env,
): PluginSelection {
  return addPluginSelectionNames(store.readPlugins(), envPluginSelectionNames(env));
}
