/**
 * Pure request-parsing and public-view helpers extracted from `server.ts`
 * (BE-R3). These have no dependency on server state and are shared by the
 * HTTP route handlers.
 */

import * as http from "node:http";
import * as path from "node:path";
import { runBudgetFromPersisted } from "./config.ts";
import { type RunBudget } from "./budget.ts";
import {
  normalizeAcceptanceConfigPatch,
  type AcceptanceConfigPatch,
} from "./acceptance.ts";
import {
  addPluginSelectionNames,
  strictRunBudgetSettings,
  type PersistedRunBudgetSettings,
  type PluginSelection,
} from "./settings_store.ts";
import { SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT } from "./sessionsearch.ts";
import type { WorkspaceFileEntry } from "./workspacefiles.ts";
import { presetApiKey, type Preset } from "./presets.ts";
import { PROVIDER_KIND_DEFAULT } from "./settings_store.ts";
import { CATALOG_PROVIDER_ID_RE } from "./modelcatalog.ts";
import type { ToolScopes } from "./harness.ts";
import type { PluginBindings } from "./plugins.ts";

export const MODES = new Set(["consult", "work", "auto"]);
export const PROVIDERS = new Set(["openai", "mock"]);
export const ROLES = ["senior", "junior"] as const;

/** FastAPI-style HTTP error: `{"detail": ...}` with a status code. */
export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, detail: string) {
    super(detail);
    this.status = status;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function errorDetail(exc: unknown): string {
  return exc instanceof Error ? exc.message : String(exc);
}

export function invalidBody(): HttpError {
  return new HttpError(400, "invalid request body");
}

export interface RunRequestData {
  task: string;
  mode?: string;
  session?: string;
  provider?: string;
  workspace_id?: string;
  /** Strict per-run whole-run allowance; omitted fields inherit lower layers. */
  budget?: RunBudget;
  /** Partial executable acceptance override for this run (snake_case JSON). */
  acceptance?: AcceptanceConfigPatch;
  /**
   * Additive `POST /api/runs` option: stream provider thinking/text deltas as
   * ephemeral namespaced SSE frames (`event: token`). Strictly boolean when
   * present; default false (no token frames, wire behavior unchanged).
   */
  stream_tokens?: boolean;
}

export function optionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw invalidBody();
  return value;
}

/** Strict nested request budget; never coerce a malformed safety limit. */
export function requestRunBudget(body: Record<string, unknown>): RunBudget | undefined {
  if (body.budget === undefined) return undefined;
  let persisted: PersistedRunBudgetSettings;
  try {
    persisted = strictRunBudgetSettings(body.budget);
  } catch (exc) {
    throw new HttpError(400, errorDetail(exc));
  }
  return runBudgetFromPersisted(persisted);
}

export function parseRunRequest(body: unknown): RunRequestData {
  if (!isRecord(body) || typeof body.task !== "string") throw invalidBody();
  const req: RunRequestData = { task: body.task };
  req.mode = optionalString(body, "mode");
  req.session = optionalString(body, "session");
  req.provider = optionalString(body, "provider");
  req.workspace_id = optionalString(body, "workspace_id");
  req.budget = requestRunBudget(body);
  if (body.acceptance !== undefined) {
    try {
      req.acceptance = normalizeAcceptanceConfigPatch(body.acceptance);
    } catch (exc) {
      throw new HttpError(400, errorDetail(exc));
    }
  }
  return req;
}

export function parseRunRequestStrict(body: unknown): RunRequestData {
  const req = parseRunRequest(body);
  const task = req.task.trim();
  if (!task) throw new HttpError(400, "task must not be empty");
  req.task = task;
  if (req.mode !== undefined && !MODES.has(req.mode)) {
    throw new HttpError(400, "invalid mode");
  }
  if (req.provider !== undefined && !PROVIDERS.has(req.provider)) {
    throw new HttpError(400, "invalid provider");
  }
  // `stream_tokens` is an additive background-run option (the sync /api/run
  // route has no SSE and ignores it). Absent = default false; anything other
  // than a boolean (null included) is the generic 400.
  const raw = body as Record<string, unknown>;
  if (raw.stream_tokens !== undefined) {
    if (typeof raw.stream_tokens !== "boolean") throw invalidBody();
    req.stream_tokens = raw.stream_tokens;
  }
  return req;
}

/**
 * Validate a name that must already denote a session file: basename-flattened
 * (never a path) and ending in `.jsonl`, so the session endpoints cannot touch
 * the settings/provider JSON or the registry file living next to the sessions.
 * `sessionName()` appends the extension for run submissions; these handlers
 * require it to be present instead.
 */
export function sessionFileName(raw: string): string {
  const name = path.basename(raw);
  if (name === "." || name === ".." || name === "" || !name.endsWith(".jsonl")) {
    throw new HttpError(400, "invalid session name");
  }
  return name;
}

/**
 * Filesystem-safe session name: if `raw` is falsy, uses `newName()`; otherwise
 * basename-flattens and appends `.jsonl` when missing. Mirrors the original
 * server behavior (throws HttpError 400 on invalid names like "."/"..").
 */
export function sessionName(
  raw: string | null | undefined,
  newName: () => string,
): string {
  if (raw === "." || raw === "..") throw new HttpError(400, "invalid session name");
  const name = raw ? path.basename(raw) : newName();
  if (name === "." || name === ".." || name === "") {
    throw new HttpError(400, "invalid session name");
  }
  return name.endsWith(".jsonl") ? name : `${name}.jsonl`;
}

/** `GET /api/workspaces/{id}/files` page size: default and hard ceiling. */
export const FILE_SEARCH_DEFAULT_LIMIT = 50;
export const FILE_SEARCH_MAX_LIMIT = 200;

/**
 * `GET /api/workspaces/{id}/files` limit: an integer clamped to 1..200 and
 * defaulting to 50 when absent or non-numeric (same parsing style as
 * `searchLimit`).
 */
export function fileSearchLimit(raw: string | null): number {
  const parsed = raw === null || raw.trim() === "" ? Number.NaN : Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return FILE_SEARCH_DEFAULT_LIMIT;
  return Math.min(FILE_SEARCH_MAX_LIMIT, Math.max(1, parsed));
}

/**
 * Matching-entry count before the page limit. `searchWorkspaceFiles` ranks
 * exact basename > basename prefix > basename substring > full-path
 * substring; every basename tier is also a full-path substring, so a
 * path-substring count is exactly its match set (a blank query matches all).
 */
export function countWorkspaceFileMatches(
  files: readonly WorkspaceFileEntry[],
  query: string,
): number {
  if (query === "") return files.length;
  const needle = query.toLowerCase();
  let total = 0;
  for (const file of files) {
    if (file.path.replace(/\\/g, "/").toLowerCase().includes(needle)) total += 1;
  }
  return total;
}

/**
 * `GET /api/search` limit param: an integer clamped to `1..SEARCH_MAX_LIMIT`,
 * defaulting to `SEARCH_DEFAULT_LIMIT` when absent or non-numeric.
 */
export function searchLimit(raw: string | null): number {
  const parsed = raw === null || raw.trim() === "" ? Number.NaN : Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return SEARCH_DEFAULT_LIMIT;
  return Math.min(SEARCH_MAX_LIMIT, Math.max(1, parsed));
}

/**
 * Tolerant at the boundary: keep unique, non-empty entries, drop the rest.
 * Entries are plugin names/paths or `{path, options}` objects (per-plugin
 * settings); a malformed object is dropped rather than failing the save.
 */
export function uniquePluginNames(items: unknown[]): PluginSelection {
  const out: PluginSelection = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (typeof item === "string") {
      const name = item.trim();
      if (name && !seen.has(name)) {
        seen.add(name);
        out.push(name);
      }
      continue;
    }
    if (!isRecord(item)) continue;
    const entryPath = typeof item.path === "string" ? item.path.trim() : "";
    if (!entryPath || seen.has(entryPath)) continue;
    seen.add(entryPath);
    out.push(
      isRecord(item.options) ? { path: entryPath, options: { ...item.options } } : { path: entryPath },
    );
  }
  return out;
}

/**
 * The `PUT /api/settings` plugin selection. The current shape is one shared
 * list (bare names or `{path, options}` entries); the legacy per-role object
 * (`{senior: [...], junior: [...]}`) is still accepted and merged into that
 * list (dedup, order preserved) so an older operator script or cached web
 * client keeps working.
 */
export function cleanPluginSelection(value: unknown): PluginSelection {
  if (Array.isArray(value)) return uniquePluginNames(value);
  if (isRecord(value)) {
    const merged: unknown[] = [];
    for (const role of ROLES) {
      if (!(role in value)) continue;
      const list = value[role];
      if (!Array.isArray(list)) {
        throw new HttpError(400, "plugins.<role> must be a list of plugin names");
      }
      merged.push(...list);
    }
    return uniquePluginNames(merged);
  }
  throw new HttpError(400, "plugins must be a list of plugin names");
}

/**
 * Merge names into `target` in order, dropping duplicates. Thin local wrapper
 * over the shared `settings_store.ts` resolver helpers so this file's PUT and
 * startup paths read exactly like the CLI/TUI code they mirror.
 */
export function addPluginNames(target: PluginSelection, names: string[]): void {
  addPluginSelectionNames(target, names);
}

/** Tolerant at the boundary: keep unique non-empty strings, drop the rest. */
export function cleanModelList(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalidBody();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const name = item.trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * Strict provider-preset `context_window` from a request body.
 *
 * Returns `undefined` when the field is absent/null (leave the stored value
 * unchanged), `0` when it is present as 0 (explicitly clear -> unknown), and
 * the positive value otherwise. A negative, float, string, boolean or
 * non-safe-integer value is a 400 — the preset window is operator data, never
 * model output, so unlike the settings-file reader this path never silently
 * coerces. `0` and absent are equivalent downstream (unknown).
 */
export function providerContextWindowPatch(body: Record<string, unknown>): number | undefined {
  if (!("context_window" in body)) return undefined;
  const value = body.context_window;
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new HttpError(400, "context_window must be an integer >= 0 (0 = unknown)");
  }
  return value;
}

/**
 * Strict provider-preset `catalog_id` from a request body.
 *
 * Returns `undefined` when the field is absent (leave the stored value
 * unchanged), `null` when it is explicitly cleared, and the bounded lowercase
 * id otherwise. A non-string or out-of-grammar value is a 400: the import
 * form carries this id invisibly, so a bad value is a client bug rather than
 * operator data.
 */
export function providerCatalogIdPatch(
  body: Record<string, unknown>,
): string | null | undefined {
  if (!("catalog_id" in body)) return undefined;
  const value = body.catalog_id;
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new HttpError(400, "catalog_id must be a models.dev catalog provider id");
  }
  const id = value.trim().toLowerCase();
  if (id === "") return null;
  if (!CATALOG_PROVIDER_ID_RE.test(id)) {
    throw new HttpError(400, "catalog_id must be a models.dev catalog provider id");
  }
  return id;
}

/** Public preset view — key material is never echoed back. */
export function publicProvider(preset: {
  name: string;
  base_url: string;
  api_key: string;
  kind: string;
  models: string[];
  context_window?: number;
  catalog_id?: string;
}): {
  name: string;
  base_url: string;
  api_key_set: boolean;
  kind: string;
  models: string[];
  context_window?: number;
  catalog_id?: string;
} {
  return {
    name: preset.name,
    base_url: preset.base_url,
    api_key_set: Boolean(preset.api_key),
    kind: preset.kind || PROVIDER_KIND_DEFAULT,
    models: [...preset.models],
    // Additive: omitted when unknown (0/absent), so presets that never set a
    // window stay byte-compatible with the pre-wave-26 response.
    ...(typeof preset.context_window === "number" &&
    Number.isSafeInteger(preset.context_window) &&
    preset.context_window > 0
      ? { context_window: preset.context_window }
      : {}),
    // Additive catalog provenance: omitted for manual/legacy presets, so their
    // response shape is unchanged.
    ...(typeof preset.catalog_id === "string" && preset.catalog_id
      ? { catalog_id: preset.catalog_id }
      : {}),
  };
}

/**
 * Public view of a merged preset. `presetApiKey` resolves a seed's
 * `api_key_env` at use time, so `api_key_set` reflects an env-backed key
 * without the value ever leaving the server.
 */
export function publicPreset(preset: Preset): ReturnType<typeof publicProvider> {
  let apiKey = "";
  try {
    apiKey = presetApiKey(preset);
  } catch {
    // Legacy/unknown provenance remains listed but unusable and masked.
  }
  return publicProvider({
    name: preset.name,
    base_url: preset.base_url,
    api_key: apiKey,
    kind: preset.kind,
    models: preset.models,
    context_window: preset.context_window,
    catalog_id: preset.catalog_id,
  });
}

export interface Ctx {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  params: Record<string, string>;
  query: URLSearchParams;
  /** Parsed JSON object body; non-objects and bad JSON -> 400. */
  json(): Promise<Record<string, unknown>>;
}

export type RouteHandler = (ctx: Ctx) => unknown | Promise<unknown>;

export interface Route {
  method: string;
  regex: RegExp;
  keys: string[];
  handler: RouteHandler;
}

export function compileRoute(method: string, pattern: string, handler: RouteHandler): Route {
  const keys: string[] = [];
  const parts = pattern.split("/").filter((part) => part.length > 0);
  const regex =
    "^/" +
    parts
      .map((part) => {
        if (part.startsWith("{") && part.endsWith("}")) {
          keys.push(part.slice(1, -1));
          return "([^/]+)";
        }
        return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      })
      .join("/") +
    "/?$";
  return { method, regex: new RegExp(regex), keys, handler };
}

export function normalizeServerAcceptanceOptions(
  value: AcceptanceConfigPatch | undefined,
): AcceptanceConfigPatch | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new TypeError("acceptance must be an object");
  const raw: Record<string, unknown> = {};
  if (Object.hasOwn(value, "command")) raw.command = value.command;
  if (Object.hasOwn(value, "timeoutMs")) raw.timeout_ms = value.timeoutMs;
  if (Object.hasOwn(value, "required")) raw.required = value.required;
  return normalizeAcceptanceConfigPatch(raw);
}

export function mergeScopeBuckets(
  scopes: ToolScopes | undefined,
  buckets: PluginBindings["toolsByScope"],
): ToolScopes | undefined {
  const merged: ToolScopes = {};
  for (const scope of ["shared", "senior", "junior"] as const) {
    const list = [...(scopes?.[scope] ?? []), ...buckets[scope]];
    if (list.length > 0) merged[scope] = list;
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

export function userMessageEvent(text: string): Array<Record<string, unknown>> {
  return [{ from: "user", kind: "message", payload: { text } }];
}
