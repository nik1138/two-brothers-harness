import type {
  AcceptanceSettingsView,
  ApprovalAnswerRequest,
  ApprovalDecisionView,
  ApprovalMode,
  ApprovalPolicyView,
  CommandInfo,
  CommandListResponse,
  CompactionSettingsView,
  DeleteSessionResult,
  Envelope,
  FsBrowseResult,
  McpConfiguredServer,
  McpLastRun,
  McpRunServer,
  McpStatus,
  MetricsSnapshot,
  ModelEffortInfo,
  ProviderPreset,
  RunApprovalsView,
  RunEvent,
  RunRecord,
  RunRequest,
  RunStart,
  RunSteerResult,
  RunForceResult,
  RunNextResult,
  SearchResult,
  SessionCreateRequest,
  SessionCompactResult,
  SessionDetail,
  SessionExportFormat,
  SessionForkResult,
  SessionInfo,
  SessionRewindResult,
  SessionRunDetailResponse,
  SessionRunsListResponse,
  SessionRuntimeEvents,
  SessionTrashListResponse,
  SessionTrashPurgeManyResult,
  SessionTrashPurgeResult,
  SessionTrashRestoreResult,
  SettingsView,
  SkillInfo,
  SkillListResponse,
  SubagentDetail,
  SubagentInfo,
  TokenEvent,
  Workspace,
  WorkspaceCreateRequest,
  WorkspaceFileEntry,
  WorkspaceFileSearchResponse,
} from './types'
import { clampSearchLimit } from './search'
import { clampFileQueryLimit } from './mentions'
import { isTokenEvent } from './streaming'
import { normalizeSubagentDetail, normalizeSubagentList } from './subagents'
import { normalizeUndoApplyResult, normalizeUndoPreview } from './runUndo'
import type {
  RunUndoApplyResult,
  RunUndoDiscardResult,
  RunUndoPreview,
} from './runUndo'

export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

/**
 * Perform one API request and map transport/HTTP failures onto `ApiError`.
 * Resolves to the raw `Response` for callers that do not want JSON (exports).
 */
async function requestRaw(url: string, init?: RequestInit): Promise<Response> {
  let res: Response
  try {
    res = await fetch(url, init)
  } catch {
    throw new ApiError('API is unreachable — is the backend running on port 8600?', 0)
  }
  if (!res.ok) {
    let detail = `HTTP ${res.status}`
    try {
      const body = await res.json()
      if (body && typeof body.detail === 'string') detail = body.detail
    } catch {
      // keep default message
    }
    throw new ApiError(detail, res.status)
  }
  return res
}

interface JsonRequestOptions {
  allowNull?: boolean
  allowArray?: boolean
  validate?: (body: unknown) => boolean
}

function endpointLabel(url: string): string {
  const path = url.split(/[?#]/, 1)[0] || url
  return path.length > 160 ? `${path.slice(0, 159)}…` : path
}

async function request<T>(
  url: string,
  init?: RequestInit,
  options: JsonRequestOptions = {},
): Promise<T> {
  const res = await requestRaw(url, init)
  const endpoint = endpointLabel(url)
  let body: unknown
  try {
    body = await res.json()
  } catch {
    throw new ApiError(`API returned invalid JSON for ${endpoint} (HTTP ${res.status})`, res.status)
  }
  const validShape =
    body === null
      ? options.allowNull === true
      : typeof body === 'object' && (options.allowArray === true || !Array.isArray(body))
  if (!validShape || (options.validate && !options.validate(body))) {
    throw new ApiError(`API returned an invalid response for ${endpoint} (HTTP ${res.status})`, res.status)
  }
  return body as T
}

/**
 * Abort budget for the polled run/session reads (`GET /api/sessions`,
 * `GET /api/sessions/{name}`, `GET /api/runs`, `GET /api/runs/{id}`). Matches
 * `RUN_READ_TIMEOUT_MS` in `sessionStatus.ts`: the ledger expires its in-flight
 * slot on the same budget, so one hung read can neither pin a slot nor retain
 * deletion tombstones indefinitely.
 */
export const READ_TIMEOUT_MS = 30_000

/**
 * One JSON GET that aborts itself after `timeoutMs`. The abort surfaces as an
 * `ApiError` with status 0 — the same "backend did not answer" class every
 * caller of these polled reads already tolerates fail-soft.
 */
async function requestTimed<T>(
  url: string,
  timeoutMs = READ_TIMEOUT_MS,
  options: JsonRequestOptions = {},
): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await request<T>(url, { signal: controller.signal }, options)
  } catch (e) {
    // The controller only ever aborts on this timer, so a rejection while the
    // signal is aborted IS the timeout — map the raw AbortError to the same
    // bounded "backend did not answer" ApiError the callers tolerate.
    if (controller.signal.aborted) {
      throw new ApiError(
        `The backend did not answer within ${Math.round(timeoutMs / 1000)} s`,
        0,
      )
    }
    throw e
  } finally {
    clearTimeout(timer)
  }
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

// -- sessions ---------------------------------------------------------------

export async function listSessions(workspaceId?: string | null): Promise<SessionInfo[]> {
  const q = workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : ''
  return requestTimed<SessionInfo[]>(`/api/sessions${q}`, READ_TIMEOUT_MS, { allowArray: true, validate: Array.isArray })

}

export async function getSession(name: string): Promise<SessionDetail> {
  return requestTimed<SessionDetail>(`/api/sessions/${encodeURIComponent(name)}`)
}

/** Runtime sidecar (tool/approval/run events) for a session; empty for legacy sessions. */
export async function getSessionRuntimeEvents(name: string): Promise<SessionRuntimeEvents> {
  return request<SessionRuntimeEvents>(`/api/sessions/${encodeURIComponent(name)}/events`)
}

/** Helper children recorded for one parent session, newest first. */
export async function listSessionSubagents(name: string): Promise<SubagentInfo[]> {
  const body = await request<unknown>(
    `/api/sessions/${encodeURIComponent(name)}/subagents`,
    undefined,
    { allowArray: true },
  )
  return normalizeSubagentList(body)
}

/** One child's bounded transcript; null for an unknown/invalid id. */
export async function getSubagent(id: string): Promise<SubagentDetail | null> {
  const body = await request<{ subagent?: unknown }>(
    `/api/subagents/${encodeURIComponent(id)}`,
  )
  return normalizeSubagentDetail(body?.subagent)
}

/** Result of the operator's child interrupt (`POST /api/subagents/{id}/interrupt`). */
export interface SubagentInterruptResult {
  subagent_id: string
  /** `interrupting` for a live child; `already_finished` is the idempotent answer. */
  status: 'interrupting' | 'already_finished'
}

/**
 * Abort one live helper only. The parent run is untouched. An old backend
 * without the route answers 404 — callers latch the capability off instead of
 * showing an error toast.
 */
export async function interruptSubagent(id: string): Promise<SubagentInterruptResult> {
  return request<SubagentInterruptResult>(
    `/api/subagents/${encodeURIComponent(id)}/interrupt`,
    { method: 'POST' },
  )
}

/** Result of one operator follow-up (`POST /api/subagents/{id}/messages`). */
export interface SubagentMessageResult {
  subagent_id: string
  /**
   * Always `queued`: the helper reads the text at its next provider step, so the
   * response never claims delivery.
   */
  status: 'queued'
  /** Follow-ups pending after this one (1-based). */
  pending: number
}

/**
 * Queue one bounded follow-up for a live helper (sync or background). A 404
 * means an old backend without the route (the drawer latches the capability
 * off); a 409 is an honest refusal (finished / queue full / context full) and
 * its detail belongs inline in the drawer.
 */
export async function sendSubagentMessage(
  id: string,
  text: string,
): Promise<SubagentMessageResult> {
  return request<SubagentMessageResult>(
    `/api/subagents/${encodeURIComponent(id)}/messages`,
    json('POST', { text }),
  )
}

export async function createSession(body: SessionCreateRequest): Promise<SessionInfo> {
  return request<SessionInfo>('/api/sessions', json('POST', body))
}

/** Result of `PATCH /api/sessions/{name}` — the saved metadata sidecar. */
export interface SessionRenameResult {
  name: string
  title?: string
  workspace_id?: string
  created?: number
  updated?: number
}

/** Set a session's readable title (the session file itself is untouched). */
export async function renameSession(name: string, title: string): Promise<SessionRenameResult> {
  return request<SessionRenameResult>(
    `/api/sessions/${encodeURIComponent(name)}`,
    json('PATCH', { title }),
  )
}

/**
 * Bind a workspace to an existing session (`PATCH /api/sessions/{name}`
 * `{workspace_id}`). The client-side gate is what stops a run without a
 * workspace today; once an enforcing backend lands, POST /api/runs refuses
 * such a run, and this bind is how an unlinked session gains one. The saved
 * sidecar comes back.
 */
export async function setSessionWorkspace(
  name: string,
  workspaceId: string,
): Promise<SessionRenameResult> {
  return request<SessionRenameResult>(
    `/api/sessions/${encodeURIComponent(name)}`,
    json('PATCH', { workspace_id: workspaceId }),
  )
}

/** Pin or unpin a session; pinned rows sort first in the sidebar. */
export async function setSessionPinned(
  name: string,
  pinned: boolean,
): Promise<SessionRenameResult> {
  return request<SessionRenameResult>(
    `/api/sessions/${encodeURIComponent(name)}`,
    json('PATCH', { pinned }),
  )
}

/** Archive or unarchive a session; archived sessions are hidden by default. */
export async function setSessionArchived(
  name: string,
  archived: boolean,
): Promise<SessionRenameResult> {
  return request<SessionRenameResult>(
    `/api/sessions/${encodeURIComponent(name)}`,
    json('PATCH', { archived }),
  )
}

/** Remove a session plus its metadata/runtime sidecars (stops a live run first). */
export async function deleteSession(name: string): Promise<DeleteSessionResult> {
  return request<DeleteSessionResult>(`/api/sessions/${encodeURIComponent(name)}`, {
    method: 'DELETE',
  })
}

/** List recently-deleted sessions that can still be restored or purged. */
export async function listSessionTrash(): Promise<SessionTrashListResponse> {
  return request<SessionTrashListResponse>('/api/sessions/trash')
}

/** Restore one deleted session by trash id. */
export async function restoreSessionTrash(
  id: string,
): Promise<SessionTrashRestoreResult> {
  return request<SessionTrashRestoreResult>(
    `/api/sessions/trash/${encodeURIComponent(id)}/restore`,
    { method: 'POST' },
  )
}

/** Permanently delete one trash entry. */
export async function purgeSessionTrashEntry(
  id: string,
): Promise<SessionTrashPurgeResult> {
  return request<SessionTrashPurgeResult>(`/api/sessions/trash/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

/** Purge trash entries older than the given age in days. */
export async function purgeSessionTrash(
  olderThanDays: number,
): Promise<SessionTrashPurgeManyResult> {
  return request<SessionTrashPurgeManyResult>('/api/sessions/trash/purge', json('POST', {
    older_than_days: olderThanDays,
  }))
}

/**
 * Optional body of `POST /api/sessions/{name}/fork` (wave 23, fork-by-copy):
 * both fields are optional — omit both to copy the whole session under a
 * generated `<stem>-fork-<k>` name. `seq` is the last source envelope to copy;
 * `name` is the explicit new session name.
 */
export interface SessionForkOptions {
  seq?: number
  name?: string
}

/**
 * Fork a session by copy (`POST /api/sessions/{name}/fork`). The source file and
 * its sidecar are left byte-identical; the response names the new session, its
 * title, the copied envelope count and the recorded lineage link.
 */
export async function forkSession(
  name: string,
  options: SessionForkOptions = {},
): Promise<SessionForkResult> {
  return request<SessionForkResult>(
    `/api/sessions/${encodeURIComponent(name)}/fork`,
    json('POST', options),
  )
}

/**
 * Rewind a session in place (`POST /api/sessions/{name}/rewind`): remove the
 * last `turns` operator tasks and everything after them from the JSONL. The
 * backend validates the depth (1..100), refuses while the session has an
 * active run, and returns the applied cut with an honest clamp reason.
 *
 * `revision` is the opaque token from the exact session-detail snapshot that
 * produced the preview. Omitting it preserves the legacy tokenless API body;
 * the web confirmation deliberately fails closed instead of omitting it.
 */
export async function rewindSession(
  name: string,
  turns: number,
  revision?: string,
): Promise<SessionRewindResult> {
  return request<SessionRewindResult>(
    `/api/sessions/${encodeURIComponent(name)}/rewind`,
    json('POST', revision === undefined ? { turns } : { turns, expected_revision: revision }),
  )
}

// -- session content search & export -------------------------------------------

/**
 * Full-text search across all session documents (`GET /api/search`).
 *
 * The backend rejects queries shorter than two characters with a 400, so
 * callers must gate on `shouldSearchContent` (in `./search`) before calling;
 * `limit` is clamped here so a bad caller cannot ask for an absurd page.
 */
export async function searchSessions(query: string, limit?: number): Promise<SearchResult> {
  const q = encodeURIComponent(query)
  return request<SearchResult>(`/api/search?q=${q}&limit=${clampSearchLimit(limit)}`)
}

/**
 * Download one session as Markdown or JSON (`GET /api/sessions/{name}/export`).
 * Resolves to the raw body text; the browser needs the caller to save it as a
 * file (the server also sends `Content-Disposition`).
 */
export async function exportSession(
  name: string,
  format: SessionExportFormat,
): Promise<string> {
  const res = await requestRaw(
    `/api/sessions/${encodeURIComponent(name)}/export?format=${format}`,
  )
  return res.text()
}

// -- workspaces ---------------------------------------------------------------

export async function listWorkspaces(): Promise<Workspace[]> {
  return request<Workspace[]>('/api/workspaces', undefined, {
    allowArray: true,
    validate: Array.isArray,
  })
}

export async function addWorkspace(body: WorkspaceCreateRequest): Promise<Workspace> {
  return request<Workspace>('/api/workspaces', json('POST', body))
}

export async function removeWorkspace(id: string): Promise<{ removed: string }> {
  return request<{ removed: string }>(`/api/workspaces/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

/** Rename a registered workspace (`PATCH /api/workspaces/{id}`). */
export async function renameWorkspace(id: string, name: string): Promise<Workspace> {
  return request<Workspace>(
    `/api/workspaces/${encodeURIComponent(id)}`,
    json('PATCH', { name }),
  )
}

/**
 * Persist the workspace order (`PUT /api/workspaces/order`). `ids` must be an
 * exact permutation of the registered workspace ids; the response carries the
 * workspaces in the new order.
 */
export async function reorderWorkspaces(ids: string[]): Promise<Workspace[]> {
  const body = await request<{ workspaces?: Workspace[] }>(
    '/api/workspaces/order',
    json('PUT', { ids: [...ids] }),
  )
  return Array.isArray(body?.workspaces) ? body.workspaces : []
}

// -- skills, slash commands & workspace files ---------------------------------

/**
 * Discovered skills (`GET /api/skills`). Metadata only — bodies are injected by
 * the server into a run, never served here.
 */
export async function listSkills(): Promise<SkillListResponse> {
  const body = await request<SkillListResponse | SkillInfo[]>(
    '/api/skills',
    undefined,
    { allowArray: true },
  )
  if (Array.isArray(body)) return { skills: body, diagnostics: [] }
  return {
    skills: Array.isArray(body?.skills) ? body.skills : [],
    diagnostics: Array.isArray(body?.diagnostics) ? body.diagnostics : [],
  }
}

/** Discovered slash commands and first-party base commands (`GET /api/commands`). */
export async function listCommands(): Promise<CommandListResponse> {
  const body = await request<CommandListResponse | CommandInfo[]>(
    '/api/commands',
    undefined,
    { allowArray: true },
  )
  if (Array.isArray(body)) return { commands: body, baseCommands: [], diagnostics: [] }
  const record = (body ?? {}) as Partial<CommandListResponse>
  return {
    commands: Array.isArray(record.commands) ? record.commands : [],
    // additive: an older backend simply does not send base commands
    baseCommands: Array.isArray(record.baseCommands) ? record.baseCommands : [],
    diagnostics: Array.isArray(record.diagnostics) ? record.diagnostics : [],
  }
}

/**
 * Compact one session's context in place (`POST /api/sessions/{name}/compact`).
 * A live run rejects with 409; the response reports whether anything changed.
 */
export async function compactSession(name: string): Promise<SessionCompactResult> {
  const body = await request<Partial<SessionCompactResult>>(
    `/api/sessions/${encodeURIComponent(name)}/compact`,
    { method: 'POST' },
  )
  const record = (body ?? {}) as Partial<SessionCompactResult>
  const result: SessionCompactResult = { compacted: record.compacted === true }
  if (typeof record.before_events === 'number') result.before_events = record.before_events
  if (typeof record.after_events === 'number') result.after_events = record.after_events
  if (typeof record.reason === 'string' && record.reason) result.reason = record.reason
  if (record.degraded === true) result.degraded = true
  if (typeof record.warning === 'string' && record.warning) result.warning = record.warning
  return result
}

/**
 * Search the files of one registered workspace (`GET /api/workspaces/{id}/files`).
 * `query` is ranked server-side; a missing endpoint (older backend) rejects with
 * an `ApiError` whose status lets callers hide the Files group gracefully.
 */
export async function listWorkspaceFiles(
  workspaceId: string,
  query?: string,
  limit?: number,
): Promise<WorkspaceFileSearchResponse> {
  const q = typeof query === 'string' ? query.trim() : ''
  const suffix = `?limit=${clampFileQueryLimit(limit)}${q ? `&q=${encodeURIComponent(q)}` : ''}`
  const body = await request<Partial<WorkspaceFileSearchResponse> | WorkspaceFileEntry[]>(
    `/api/workspaces/${encodeURIComponent(workspaceId)}/files${suffix}`,
    undefined,
    { allowArray: true },
  )
  if (Array.isArray(body)) {
    return { workspace_id: workspaceId, files: body, truncated: false, total: body.length }
  }
  return {
    workspace_id: typeof body?.workspace_id === 'string' ? body.workspace_id : workspaceId,
    files: Array.isArray(body?.files) ? body.files : [],
    truncated: body?.truncated === true,
    total:
      typeof body?.total === 'number' && Number.isFinite(body.total) ? body.total : 0,
  }
}

// -- settings ---------------------------------------------------------------

/** Per-role settings patch accepted by `PUT /api/settings`. */
export interface RoleSettingsPatch {
  provider?: string
  model?: string
  base_url?: string
  /** Write-only: the backend stores it and never echoes it back. */
  api_key?: string
  /** Explicitly remove the stored key; mutually exclusive with a nonblank api_key. */
  clear_api_key?: boolean
  /** Provider preset name supplying base_url/api_key; "" clears it. */
  provider_ref?: string
  /** Model-declared effort token; "" clears it to the provider default. */
  effort?: string
}

/**
 * The shared plugin selection (`plugins` section of GET/PUT /api/settings).
 * One list: every enabled plugin is available to both Senior and Junior
 * (owner decision 2026-11-03).
 */
export type PluginSelection = Array<string | { path: string; options: Record<string, unknown> }>

/** Legacy per-role plugin selection; read fail-soft and merged. */
export interface LegacyPluginSelection {
  senior?: string[]
  junior?: string[]
}

/** Either selection shape the backend may return (old builds: per-role). */
export type PluginSelectionPayload = PluginSelection | LegacyPluginSelection

/**
 * Normalize either selection shape into the shared list (dedup, order
 * preserved: list order, or senior then junior for the legacy object).
 */
export function normalizePluginSelection(value: unknown): string[] {
  const out: string[] = []
  const add = (item: unknown): void => {
    if (typeof item !== 'string') return
    const name = item.trim()
    if (name && !out.includes(name)) out.push(name)
  }
  if (Array.isArray(value)) {
    // Entries may be bare names or `{path, options}` objects (per-plugin
    // settings); only the name feeds the enable-list editor — the options
    // ride the dedicated `PUT /api/plugins/{name}/options` route.
    for (const item of value) {
      if (typeof item === 'string') add(item)
      else if (item !== null && typeof item === 'object') {
        const path = (item as Record<string, unknown>).path
        if (typeof path === 'string') add(path)
      }
    }
  } else if (value !== null && typeof value === 'object') {
    const legacy = value as Record<string, unknown>
    for (const role of ['senior', 'junior'] as const) {
      const list = legacy[role]
      if (Array.isArray(list)) list.forEach(add)
    }
  }
  return out
}

export interface SettingsPatch {
  senior?: RoleSettingsPatch
  junior?: RoleSettingsPatch
  /**
   * Additive dedicated helper route (`subagent` section). Omit on an older
   * backend: the app only sends it when GET reported the section.
   */
  subagent?: RoleSettingsPatch
  /** Omit to leave the persisted plugin selection untouched. */
  plugins?: PluginSelection
  /**
   * Additive operator approval mode (`approval_policy` section). Omit on an
   * older backend: an unknown key is ignored at best, and the section is
   * brand new, so the app only sends it when GET reported support.
   */
  approval_policy?: { mode: ApprovalMode }
  /**
   * Additive run-level compaction budgets (`compaction` section). Omit on an
   * older backend: the app only sends it when GET reported support.
   */
  compaction?: {
    threshold_chars?: number
    threshold_tokens?: number
    keep_recent_chars?: number
    context_window?: number
  }
  /** Additive executable acceptance section; omitted for older backends. */
  acceptance?: {
    command?: string[] | null
    timeout_ms?: number
    required?: boolean
  }
}

/**
 * `GET/PUT /api/settings` response: role views, the plugin selection and the
 * additive approval, compaction and acceptance sections (older backends omit them).
 */
export type SettingsResponse = SettingsView & {
  plugins?: PluginSelectionPayload
  approval_policy?: ApprovalPolicyView
  compaction?: CompactionSettingsView
  acceptance?: AcceptanceSettingsView
}

export async function getSettings(): Promise<SettingsResponse> {
  return request<SettingsResponse>('/api/settings')
}

export async function updateSettings(patch: SettingsPatch): Promise<SettingsResponse> {
  return request<SettingsResponse>('/api/settings', json('PUT', patch))
}

/**
 * Save role settings together with the shared plugin selection in one PUT.
 * The plugin list is read back after the backend reloads the plugin set.
 */
export async function updateSettingsWithPlugins(
  patch: SettingsPatch & { plugins: PluginSelection },
): Promise<SettingsResponse> {
  return request<SettingsResponse>('/api/settings', json('PUT', patch))
}

// -- plugins ------------------------------------------------------------------

/** One discovered plugin (`GET /api/plugins`). */
export interface PluginDescriptor {
  name: string
  description: string
  roles: string[]
  /** Additive: "code" (default when an older backend omits it) or "bundle". */
  kind?: PluginKind
  /** Additive: bundle manifest version. */
  version?: string
  /** Additive: absolute path to the plugin module/bundle manifest. */
  file?: string
  /** Additive: surfaces a declarative bundle provides. */
  surfaces?: { commands: boolean; skills: boolean }
  /**
   * Additive: the plugin's exported options schema (`null` when it declares
   * none or one that cannot serialize).
   */
  configSchema?: PluginConfigSchema | null
  /** Additive: the current effective options of the last load (`{}` when none). */
  options?: Record<string, unknown>
  /** Additive: per-scope tool names; empty buckets for bundles. */
  toolsByScope?: PluginToolsByScope
  /** Additive: hook names registered by the plugin, in registration order. */
  hooks?: string[]
  /** Additive: MCP server names contributed by the plugin, in registration order. */
  mcpServers?: string[]
}

export type PluginKind = 'code' | 'bundle'

export interface PluginToolsByScope {
  shared: string[]
  senior: string[]
  junior: string[]
}

/**
 * The JSON-Schema subset a plugin may export as its `configSchema` (same
 * subset as tool parameter schemas). Only the shapes the options editor
 * understands are typed here; everything else is ignored by the mapping.
 */
export interface PluginConfigSchema {
  type?: string
  properties?: Record<string, PluginConfigSchema>
  required?: string[]
  description?: string
  default?: unknown
  enum?: unknown[]
  oneOf?: PluginConfigSchema[]
  const?: unknown
  additionalProperties?: boolean
}

/** A plugin that failed to load; fail-soft, the rest keep working. */
export interface PluginLoadError {
  plugin: string
  error: string
}

export interface PluginsView {
  plugins: PluginDescriptor[]
  errors: PluginLoadError[]
  /** Additive: absolute plugin directory path reported by the backend. */
  directory?: string
  /** Additive: top-level load-time notes. */
  diagnostics?: string[]
}

/**
 * Tolerant read of one `GET /api/plugins` entry: additive fields fall back to
 * empty defaults so an older backend (names/descriptions only) keeps working
 * and the section renders the "no configurable options" note.
 */
export function normalizePluginDescriptor(value: unknown): PluginDescriptor | null {
  if (value === null || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (typeof raw.name !== 'string' || !raw.name.trim()) return null
  const scopeList = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : []
  const rawScopes =
    raw.toolsByScope !== null && typeof raw.toolsByScope === 'object'
      ? (raw.toolsByScope as Record<string, unknown>)
      : {}
  const file = typeof raw.file === 'string' && raw.file.trim() ? raw.file : undefined
  let surfaces: { commands: boolean; skills: boolean } | undefined
  if (raw.surfaces !== null && typeof raw.surfaces === 'object' && !Array.isArray(raw.surfaces)) {
    const s = raw.surfaces as Record<string, unknown>
    if (typeof s.commands === 'boolean' && typeof s.skills === 'boolean') {
      surfaces = { commands: s.commands, skills: s.skills }
    }
  }
  return {
    name: raw.name,
    description: typeof raw.description === 'string' ? raw.description : '',
    roles: scopeList(raw.roles),
    kind: raw.kind === 'bundle' ? 'bundle' : 'code',
    version: typeof raw.version === 'string' ? raw.version : undefined,
    file,
    surfaces,
    configSchema:
      raw.configSchema !== null && typeof raw.configSchema === 'object'
        ? (raw.configSchema as PluginConfigSchema)
        : null,
    options:
      raw.options !== null && typeof raw.options === 'object' && !Array.isArray(raw.options)
        ? { ...(raw.options as Record<string, unknown>) }
        : {},
    toolsByScope: {
      shared: scopeList(rawScopes.shared),
      senior: scopeList(rawScopes.senior),
      junior: scopeList(rawScopes.junior),
    },
    hooks: scopeList(raw.hooks),
    mcpServers: scopeList(raw.mcpServers),
  }
}

function normalizePluginErrors(value: unknown): PluginLoadError[] {
  if (!Array.isArray(value)) return []
  return value.filter(
    (e): e is PluginLoadError =>
      e !== null &&
      typeof e === 'object' &&
      typeof (e as PluginLoadError).plugin === 'string' &&
      typeof (e as PluginLoadError).error === 'string',
  )
}

/** Normalize a `GET /api/plugins` or `POST /api/plugins/reload` response. */
export function normalizePluginsView(body: unknown): PluginsView {
  const raw = body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const plugins = Array.isArray(raw.plugins)
    ? raw.plugins
        .map(normalizePluginDescriptor)
        .filter((p): p is PluginDescriptor => p !== null)
    : []
  const diagnostics = Array.isArray(raw.diagnostics)
    ? raw.diagnostics.filter((d): d is string => typeof d === 'string')
    : []
  return {
    plugins,
    errors: normalizePluginErrors(raw.errors),
    directory: typeof raw.directory === 'string' ? raw.directory : '',
    diagnostics,
  }
}

export async function listPlugins(): Promise<PluginsView> {
  const body = await request<unknown>('/api/plugins')
  return normalizePluginsView(body)
}

/** Re-import plugin modules; returns the same payload shape as listPlugins. */
export async function reloadPlugins(): Promise<PluginsView> {
  const body = await request<unknown>('/api/plugins/reload', { method: 'POST' })
  return normalizePluginsView(body)
}

export interface PluginOptionsUpdate {
  name: string
  options: Record<string, unknown>
}

/**
 * Validate + persist per-plugin options through the dedicated route. The
 * server answers 200 `{name, options}` (post-reload effective values);
 * failures carry `{detail}`: 400 (schema rejection / malformed body /
 * declarative bundle), 404 (unknown plugin), 409 (plugin in errors[]).
 */
export async function updatePluginOptions(
  name: string,
  options: Record<string, unknown>,
): Promise<PluginOptionsUpdate> {
  return request<PluginOptionsUpdate>(
    `/api/plugins/${encodeURIComponent(name)}/options`,
    json('PUT', { options }),
  )
}

// -- MCP ----------------------------------------------------------------------

/**
 * Tolerant boundary for GET /api/mcp: coerces field types, drops malformed
 * entries and fills defaults so an older or partial backend payload never
 * breaks the settings/status surfaces.
 */
export function normalizeMcpStatus(value: unknown): McpStatus {
  const str = (v: unknown): string => (typeof v === 'string' ? v : '')
  const configured: McpConfiguredServer[] = []
  if (value === null || typeof value !== 'object') {
    return { configured, lastRun: null }
  }
  const raw = value as Record<string, unknown>
  if (Array.isArray(raw.configured)) {
    for (const item of raw.configured) {
      if (item === null || typeof item !== 'object') continue
      const entry = item as Record<string, unknown>
      if (typeof entry.name !== 'string' || !entry.name.trim()) continue
      configured.push({
        name: entry.name,
        source: entry.source === 'plugin' ? 'plugin' : 'config',
        plugin: typeof entry.plugin === 'string' ? entry.plugin : null,
        role:
          entry.role === 'senior' || entry.role === 'junior' ? entry.role : 'shared',
        transport:
          entry.transport === 'stdio' || entry.transport === 'http' || entry.transport === 'invalid'
            ? entry.transport
            : 'invalid',
        target: str(entry.target),
      })
    }
  }
  let run: McpLastRun | null = null
  if (raw.lastRun !== null && typeof raw.lastRun === 'object') {
    const rawRun = raw.lastRun as Record<string, unknown>
    const servers: McpRunServer[] = []
    if (Array.isArray(rawRun.servers)) {
      for (const item of rawRun.servers) {
        if (item === null || typeof item !== 'object') continue
        const entry = item as Record<string, unknown>
        if (typeof entry.name !== 'string' || !entry.name.trim()) continue
        const failed = entry.status !== 'connected'
        servers.push({
          name: entry.name,
          status: failed ? 'failed' : 'connected',
          ...(failed && typeof entry.error === 'string' && entry.error
            ? { error: entry.error }
            : {}),
          toolCount:
            typeof entry.toolCount === 'number' && Number.isFinite(entry.toolCount)
              ? entry.toolCount
              : 0,
        })
      }
    }
    run = {
      at: str(rawRun.at),
      session: str(rawRun.session),
      runId: str(rawRun.runId),
      servers,
    }
  }
  return { configured, lastRun: run }
}

/** Configured MCP servers plus the last run's per-server outcomes. */
export async function getMcpStatus(): Promise<McpStatus> {
  const body = await request<unknown>('/api/mcp')
  return normalizeMcpStatus(body)
}

// -- background runs ----------------------------------------------------------

export async function startRun(body: RunRequest): Promise<RunStart> {
  return request<RunStart>('/api/runs', json('POST', body))
}

/**
 * Lists run records, newest first. Without a session the whole pool is
 * returned; with one, only that session's runs (the backend filters).
 */
export async function listRuns(session?: string | null): Promise<RunRecord[]> {
  const q = session ? `?session=${encodeURIComponent(session)}` : ''
  // tolerate either a bare array or an object wrapping one
  const body = await requestTimed<RunRecord[] | { runs?: RunRecord[] }>(`/api/runs${q}`, READ_TIMEOUT_MS, { allowArray: true })

  return Array.isArray(body) ? body : (body.runs ?? [])
}

export async function getRun(runId: string): Promise<RunRecord> {
  return requestTimed<RunRecord>(`/api/runs/${encodeURIComponent(runId)}`)
}

export async function stopRun(runId: string): Promise<{ run_id: string; status: string }> {
  return request<{ run_id: string; status: string }>(
    `/api/runs/${encodeURIComponent(runId)}/stop`,
    { method: 'POST' },
  )
}

/**
 * Queue one operator steering text on an ACTIVE run (wave 23,
 * `POST /api/runs/{run_id}/steer`).
 *
 * Resolves when the backend accepted the text into the run's bounded pending
 * queue — it is applied at the run's next step, not immediately, and the
 * transcript entry arrives later over the run SSE stream. An empty/oversized
 * text is a 400, an unknown run a 404 and a queued/terminal run or a full
 * pending queue a 409; those reject with an `ApiError` whose `status` and
 * `message` (the backend's detail) are honest.
 */
export async function steerRun(runId: string, text: string): Promise<RunSteerResult> {
  return request<RunSteerResult>(
    `/api/runs/${encodeURIComponent(runId)}/steer`,
    json('POST', { text }),
  )
}

/**
 * Force a queued run into the active run's steering queue
 * (`POST /api/runs/{run_id}/force`). No body. On success the queued run is
 * cancelled only once the harness applies the text; if the active run ends
 * first, the queued run remains queued.
 */
export async function forceQueuedRun(runId: string): Promise<RunForceResult> {
  return request<RunForceResult>(
    `/api/runs/${encodeURIComponent(runId)}/force`,
    { method: 'POST' },
  )
}

/**
 * Move a queued run to the front of its own session's waiting queue
 * (`POST /api/runs/{run_id}/run-next`). No body. The promoted run starts next
 * once that session's current run finishes — a running/waiting run is never
 * pre-empted and the moved run is not cancelled. An unknown run is a 404; a
 * non-queued run or one already starting is a 409 with the backend's honest
 * detail (both surface as `ApiError`).
 */
export async function promoteQueuedRun(runId: string): Promise<RunNextResult> {
  return request<RunNextResult>(
    `/api/runs/${encodeURIComponent(runId)}/run-next`,
    { method: 'POST' },
  )
}

/**
 * Preview the run-scoped workspace undo (wave 23, session-scoped contract:
 * `GET /api/sessions/{name}/undo/{run_id}`): how each file the run mutated
 * would fare if undone now. Read-only — nothing in the workspace changes.
 *
 * A 404 means the session/run has no undo record (or an older backend has no
 * such route at all): the caller hides the action with an honest reason, it
 * never pretends the feature exists. 409 = the record's workspace is not
 * registered / the record is corrupt / an in-memory run owns it; 422 = store
 * error.
 */
export async function previewRunUndo(
  session: string,
  runId: string,
): Promise<RunUndoPreview> {
  const body = await request<unknown>(
    `/api/sessions/${encodeURIComponent(session)}/undo/${encodeURIComponent(runId)}`,
  )
  return normalizeUndoPreview(body) ?? { statuses: [] }
}

/**
 * Apply the run-scoped workspace undo (`POST /api/sessions/{name}/undo/{run_id}`):
 * restores write/edit pre-images, deletes files the run created, and refuses any
 * file whose live content changed since the run. The returned rows carry every
 * file's applied / refused / failed outcome — refused files are never reported
 * as undone (see `runUndo.ts::undoApplyNotice`).
 */
export async function applyRunUndo(
  session: string,
  runId: string,
): Promise<RunUndoApplyResult> {
  const body = await request<unknown>(
    `/api/sessions/${encodeURIComponent(session)}/undo/${encodeURIComponent(runId)}`,
    { method: 'POST' },
  )
  return normalizeUndoApplyResult(body) ?? { applied: 0, refused: 0, failed: 0, files: [] }
}

/**
 * Discard a run's undo record (`DELETE /api/sessions/{name}/undo/{run_id}`):
 * the explicit cleanup step after an apply (or when the operator does not want
 * the recorded history kept). Content-addressed blobs stay for sharing across
 * runs; garbage collection is a later phase.
 */
export async function discardRunUndo(
  session: string,
  runId: string,
): Promise<RunUndoDiscardResult> {
  const body = await request<Partial<RunUndoDiscardResult> | null>(
    `/api/sessions/${encodeURIComponent(session)}/undo/${encodeURIComponent(runId)}`,
    { method: 'DELETE' },
    { allowNull: true },
  )
  return {
    discarded: body?.discarded === true,
    session,
    run_id: runId,
  }
}

/** Result of the legacy synchronous `POST /api/run` (replays the whole run). */
export interface RunSyncResult {
  session: string
  events: Envelope[]
  decision?: Record<string, unknown> | null
  errors: string[]
}

/** Legacy synchronous run; prefer `startRun` + the event stream. */
export async function runSync(body: RunRequest): Promise<RunSyncResult> {
  return request<RunSyncResult>('/api/run', json('POST', body))
}

// -- operator approvals -------------------------------------------------------

/**
 * Scope of one operator approval answer: `once` resolves this request only,
 * `session` also remembers its `(action, target)` pair for the rest of the
 * session. Older backends ignore the additive field and answer once.
 */
export type ApprovalScope = 'once' | 'session'

/** The scope a backend actually applied (a missing/unknown field is `once`). */
export type AppliedApprovalScope = 'once' | 'session'

export interface ApprovalAnswerRequestWithScope extends ApprovalAnswerRequest {
  scope?: ApprovalScope
}

export interface ApprovalDecisionResponse extends ApprovalDecisionView {
  /** Additive echo of the applied scope; absent on older backends. */
  scope?: string
}

/**
 * The scope a backend actually applied: only an explicit `scope: "session"`
 * echo counts, so a backend that ignored the field is honestly reported as
 * one-shot. Never infers session scope from a successful response.
 */
export function appliedApprovalScope(
  response: { scope?: unknown } | null | undefined,
): AppliedApprovalScope {
  return response?.scope === 'session' ? 'session' : 'once'
}

/**
 * The honest operator-facing outcome line for one answer, or null when the
 * plain one-shot outcome needs no extra copy. A session request the backend
 * answered one-shot is reported as such instead of pretending it stuck.
 */
export function approvalOutcomeNotice(
  requested: ApprovalScope,
  applied: AppliedApprovalScope,
): string | null {
  if (requested !== 'session') return null
  return applied === 'session'
    ? 'Allowed for this session — identical requests will not ask again.'
    : 'Allowed once — this backend does not support session scope.'
}

export async function getRunApprovals(runId: string): Promise<RunApprovalsView> {
  return request<RunApprovalsView>(`/api/runs/${encodeURIComponent(runId)}/approvals`)
}

export async function answerRunApproval(
  runId: string,
  approvalId: string,
  body: ApprovalAnswerRequestWithScope,
): Promise<ApprovalDecisionResponse> {
  return request<ApprovalDecisionResponse>(
    `/api/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(approvalId)}`,
    json('POST', body),
  )
}

/**
 * Answer a structured operator question (additive `decision: "answer"` on the
 * same approvals route the allow/deny pair uses). `labels` are the picked
 * option labels — exactly one unless the question was multi-select. Old
 * backends reject the body (their approval contract knows only allow/deny);
 * callers surface that as the card's error line, matching a declined answer.
 */
export async function answerRunQuestion(
  runId: string,
  approvalId: string,
  labels: string[],
): Promise<ApprovalDecisionResponse> {
  return request<ApprovalDecisionResponse>(
    `/api/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(approvalId)}`,
    json('POST', { allow: true, decision: 'answer', labels }),
  )
}


// -- session run history -------------------------------------------------------

/** List persisted runs for a session (newest-first). Write-tolerant: 404 => older backend. */
export async function listSessionRuns(session: string, limit?: number): Promise<SessionRunsListResponse> {
  const q = typeof limit === 'number' && Number.isFinite(limit) ? `?limit=${limit}` : ''
  return requestTimed<SessionRunsListResponse>(
    `/api/sessions/${encodeURIComponent(session)}/runs${q}`,
    READ_TIMEOUT_MS,
    { validate: (b) => b !== null && typeof b === 'object' && Array.isArray((b as any).runs) },
  )
}

/** Get one persisted run detail for a session. Write-tolerant: 404 => older backend. */
export async function getSessionRun(session: string, runId: string, limit?: number): Promise<SessionRunDetailResponse> {
  const q = typeof limit === 'number' && Number.isFinite(limit) ? `?limit=${limit}` : ''
  return requestTimed<SessionRunDetailResponse>(
    `/api/sessions/${encodeURIComponent(session)}/runs/${encodeURIComponent(runId)}${q}`,
    READ_TIMEOUT_MS,
    { validate: (b) => b !== null && typeof b === 'object' && typeof (b as any).run === 'object' && (b as any).run !== null },
  )
}
// -- run event stream (SSE) -----------------------------------------------------

/** SSE URL for a run; `after` is the last SSE event id already seen. */
export function runEventsUrl(runId: string, after = 0): string {
  const cursor = Number.isFinite(after) ? Math.max(0, Math.floor(after)) : 0
  return `/api/runs/${encodeURIComponent(runId)}/events?after=${cursor}`
}

export interface RunEventMeta {
  /** SSE event id of this frame (`0` when the frame carried none). */
  eventId: number
  /** Raw JSON text, for callers that log or debug the wire format. */
  raw: string
}

export interface RunEventStreamOptions {
  /** Resume cursor; the server replays every event after it. */
  after?: number
  onEvent: (event: RunEvent, meta: RunEventMeta) => void
  /**
   * Ephemeral live token deltas (named SSE `token` frames). They carry no event
   * id and are not replayed on reconnect, so they never move the cursor.
   */
  onToken?: (event: TokenEvent) => void
  /** Fired when the connection drops or the server closes the stream. */
  onError?: (cause: Event) => void
}

export interface RunEventStream {
  /** Stop the stream and cancel EventSource's own auto-reconnect. */
  close: () => void
  /** Highest SSE event id observed so far (the `?after=N` resume cursor). */
  lastEventId: () => number
}

/**
 * Opens the typed event stream for one run. The server closes the stream
 * after `run_end`, so callers should `close()` in `onError`/on completion and
 * reconnect with a fresh `after` cursor if the run is still active.
 *
 * Live `token` frames arrive as a separate NAMED event (`event: token`), so
 * they are handed to `onToken` without touching the default `message` handler,
 * the `lastEventId` cursor or the reconnect behaviour.
 */
export function openRunEventStream(
  runId: string,
  options: RunEventStreamOptions,
): RunEventStream {
  let last = Number.isFinite(options.after) ? Math.max(0, Math.floor(options.after ?? 0)) : 0
  const source = new EventSource(runEventsUrl(runId, last))
  source.onmessage = (ev: MessageEvent<string>) => {
    const parsed = Number.parseInt(ev.lastEventId, 10)
    if (Number.isFinite(parsed)) last = parsed
    let data: RunEvent
    try {
      data = JSON.parse(ev.data) as RunEvent
    } catch {
      return
    }
    options.onEvent(data, { eventId: Number.isFinite(parsed) ? parsed : last, raw: ev.data })
  }
  /** `event: token` frames are ephemeral; malformed payloads are dropped. */
  const handleToken = (ev: Event): void => {
    if (!options.onToken) return
    let data: unknown
    try {
      data = JSON.parse((ev as MessageEvent<string>).data)
    } catch {
      return
    }
    if (!data || typeof data !== 'object') return
    if (!isTokenEvent(data)) return
    options.onToken(data)
  }
  source.addEventListener('token', handleToken)
  source.onerror = (ev) => options.onError?.(ev)
  return {
    close: () => {
      source.removeEventListener('token', handleToken)
      source.close()
    },
    lastEventId: () => last,
  }
}

/**
 * Legacy session-file envelope stream (`GET /api/stream?session=`) — replays
 * every persisted envelope and then follows the JSONL file. Prefer the run
 * event stream for live runs.
 */
export interface EnvelopeStream {
  close: () => void
}

export function openSessionEnvelopeStream(
  session: string,
  onEnvelope: (envelope: Envelope) => void,
  onError?: (cause: Event) => void,
): EnvelopeStream {
  const source = new EventSource(`/api/stream?session=${encodeURIComponent(session)}`)
  source.onmessage = (ev: MessageEvent<string>) => {
    let envelope: Envelope
    try {
      envelope = JSON.parse(ev.data) as Envelope
    } catch {
      return
    }
    onEnvelope(envelope)
  }
  source.onerror = (ev) => onError?.(ev)
  return { close: () => source.close() }
}

// -- filesystem browsing --------------------------------------------------------

/** Result of `POST /api/fs/pick-directory` (OS native folder dialog). */
export interface PickDirectoryResult {
  path?: string
  cancelled?: boolean
}

/** List directories at `path` (server cwd when omitted; drive roots on Windows when empty). */
export async function browseFs(path?: string): Promise<FsBrowseResult> {
  const q = path ? `?path=${encodeURIComponent(path)}` : ''
  return request<FsBrowseResult>(`/api/fs/browse${q}`)
}

/**
 * Open the OS native folder dialog on the local server host. A picked folder
 * returns `{ path }`; a dismissed dialog returns `{ cancelled: true }`. The
 * response is normalized tolerantly so an older or partial backend never throws
 * on shape alone.
 */
export async function pickDirectory(initialPath?: string): Promise<PickDirectoryResult> {
  const body = await request<Record<string, unknown> | null>(
    '/api/fs/pick-directory',
    json('POST', initialPath ? { initial_path: initialPath } : {}),
    { allowNull: true },
  )
  const path = typeof body?.path === 'string' && body.path ? body.path : undefined
  const cancelled = body?.cancelled === true
  if (path !== undefined) return { path }
  if (cancelled) return { cancelled: true }
  return {}
}

/**
 * Abort the active OS native folder dialog
 * (`POST /api/fs/pick-directory/cancel`, no request body). Resolves to
 * `{ cancelled: true }` when a dialog was aborted. A 409 means no dialog was
 * open (it already closed or timed out) and is reported like any other
 * `ApiError`, so callers can settle gracefully without refreshing anything.
 */
export async function cancelPickDirectory(): Promise<PickDirectoryResult> {
  const body = await request<Record<string, unknown> | null>(
    '/api/fs/pick-directory/cancel',
    json('POST', {}),
    { allowNull: true },
  )
  return body?.cancelled === true ? { cancelled: true } : {}
}

// -- provider presets -----------------------------------------------------------

export interface ProviderCreateRequest {
  name: string
  base_url: string
  /** Write-only; responses only report `api_key_set`. */
  api_key?: string
  /** Preset flavor; only "openai-compatible" exists today. */
  kind?: string
  models?: string[]
  /** Context window in tokens; 0/absent = unknown. */
  context_window?: number
  /** Additive: the models.dev provider id this preset was imported from. */
  catalog_id?: string
}

export interface ProviderPatchRequest {
  base_url?: string
  /** Omitted or empty keeps the stored key. */
  api_key?: string
  /** Explicitly remove the stored key; mutually exclusive with a nonblank api_key. */
  clear_api_key?: boolean
  kind?: string
  models?: string[]
  /** Context window in tokens; 0 clears it (unknown). */
  context_window?: number
  /** Omitted keeps the provenance; null clears it. */
  catalog_id?: string | null
}

export async function listProviders(): Promise<ProviderPreset[]> {
  const res = await request<{ providers: ProviderPreset[] }>('/api/providers')
  return res.providers
}

/**
 * The model's own reasoning-effort levels, fetched from the backend catalog
 * (models.dev, cached). A failed/offline lookup returns no efforts — the UI
 * then offers no effort control instead of inventing levels.
 */
export async function getModelEfforts(
  provider: string,
  model: string,
): Promise<ModelEffortInfo> {
  const query = new URLSearchParams({ provider, model }).toString()
  const body = await request<Partial<ModelEffortInfo>>(`/api/model-efforts?${query}`)
  return {
    provider: typeof body?.provider === 'string' ? body.provider : provider,
    model: typeof body?.model === 'string' ? body.model : model,
    reasoning: body?.reasoning === true,
    efforts: Array.isArray(body?.efforts)
      ? body.efforts.filter((value): value is string => typeof value === 'string' && value !== '')
      : [],
    source: typeof body?.source === 'string' ? body.source : 'unavailable',
  }
}

export async function createProvider(body: ProviderCreateRequest): Promise<ProviderPreset> {
  const res = await request<{ provider: ProviderPreset }>('/api/providers', json('POST', body))
  return res.provider
}

export async function updateProvider(
  name: string,
  patch: ProviderPatchRequest,
): Promise<ProviderPreset> {
  const res = await request<{ provider: ProviderPreset }>(
    `/api/providers/${encodeURIComponent(name)}`,
    json('PUT', patch),
  )
  return res.provider
}

/** Restore a customized built-in seed without changing any role provider_ref. */
export async function resetProvider(name: string): Promise<ProviderPreset> {
  const res = await request<{ provider: ProviderPreset }>(
    `/api/providers/${encodeURIComponent(name)}/reset`,
    { method: 'POST' },
  )
  return res.provider
}

export async function deleteProvider(name: string): Promise<{ removed: string }> {
  return request<{ removed: string }>(`/api/providers/${encodeURIComponent(name)}`, {
    method: 'DELETE',
  })
}

/**
 * Draft values for a discovery probe. Every field is optional: omitted values
 * fall back server-side to the stored preset (the key only when `api_key` is
 * empty). The typed key is write-only — this app never sees it again.
 */
export interface ProviderDiscoverRequest {
  base_url?: string
  kind?: string
  api_key?: string
}

/** Raw `POST /api/providers/{name}/discover` body; model entries are normalized by the caller. */
export interface ProviderDiscoverResponse {
  /** Endpoint-reported models (`{id, owned_by?}` objects or bare id strings). */
  models: unknown[]
  /** Additive echo of the endpoint that was actually probed. */
  base_url?: string
  kind?: string
}

/**
 * Probe the CURRENT DRAFT of one provider without saving anything
 * (`POST /api/providers/{name}/discover`). Explicit operator action only: the
 * response is informational, and an empty `models` list is a valid answer.
 */
export async function discoverProviderModels(
  name: string,
  draft: ProviderDiscoverRequest = {},
): Promise<ProviderDiscoverResponse> {
  const body = await request<Partial<ProviderDiscoverResponse> | null>(
    `/api/providers/${encodeURIComponent(name)}/discover`,
    json('POST', draft),
    { allowNull: true },
  )
  return {
    models: Array.isArray(body?.models) ? body.models : [],
    ...(typeof body?.base_url === 'string' ? { base_url: body.base_url } : {}),
    ...(typeof body?.kind === 'string' ? { kind: body.kind } : {}),
  }
}

/**
 * Probe an UNSAVED provider draft (`POST /api/providers/discover`) — the Add
 * card flow. Name-agnostic: no preset is consulted server-side, so no stored
 * or env-backed credential can be attached; only the typed draft key is used
 * (write-only, one request, never echoed). An empty `models` list is a valid
 * answer.
 */
export async function discoverDraftProviderModels(
  draft: ProviderDiscoverRequest = {},
): Promise<ProviderDiscoverResponse> {
  const body = await request<Partial<ProviderDiscoverResponse> | null>(
    `/api/providers/discover`,
    json('POST', draft),
    { allowNull: true },
  )
  return {
    models: Array.isArray(body?.models) ? body.models : [],
    ...(typeof body?.base_url === 'string' ? { base_url: body.base_url } : {}),
    ...(typeof body?.kind === 'string' ? { kind: body.kind } : {}),
  }
}

// -- models.dev catalog browse (read-only) -------------------------------------

/** Listed models per wire family as the backend reports them. */
export interface ModelsDevFamilies {
  'openai-compatible': number
  anthropic: number
  google: number
  unsupported: number
}

/** One provider row of `GET /api/models-dev/providers` (no model arrays). */
export interface ModelsDevProviderSummary {
  id: string
  name: string
  /** Usable base URL, or null when the catalog entry has none. */
  api: string | null
  /** Env-var NAMES only (display; never values). */
  env: string[]
  /** Resolved wire family; null when the entry is not importable. */
  kind: string | null
  kind_source: string | null
  rejected: boolean
  reject_reason: string | null
  needs_base_url: boolean
  model_count: number
  families: ModelsDevFamilies
}

/** One model row of `GET /api/models-dev/providers/{id}`. */
export interface ModelsDevModelEntry {
  id: string
  name: string
  /** Resolved family; null = unsupported protocol. */
  kind: string | null
  mixed_family: boolean
  base_url: string | null
  /** Context window in tokens; 0 = unknown. */
  context_window: number
  reasoning: boolean
  efforts: string[]
}

/** One provider's detail (summary fields plus the bounded model list). */
export interface ModelsDevProviderDetail extends ModelsDevProviderSummary {
  truncated: boolean
  models: ModelsDevModelEntry[]
}

/** `GET /api/models-dev/providers` body. */
export interface ModelsDevProvidersResponse {
  source: string
  fetched_at: number | null
  upstream_error?: string
  disabled?: boolean
  truncated: boolean
  providers: ModelsDevProviderSummary[]
}

/** `GET /api/models-dev/providers/{id}` body. */
export interface ModelsDevProviderDetailResponse {
  source: string
  fetched_at: number | null
  upstream_error?: string
  disabled?: boolean
  provider: ModelsDevProviderDetail
}

/**
 * Read-only provider summaries from the models.dev catalog. The backend does
 * the fetch (server-side, no credentials) and falls back to the curated seed
 * list when the catalog is unreachable; normalization lives in `modelsDev.ts`.
 */
export async function listModelsDevProviders(): Promise<ModelsDevProvidersResponse> {
  return request<ModelsDevProvidersResponse>('/api/models-dev/providers')
}

/** Read-only detail of one catalog provider (its models and wire families). */
export async function getModelsDevProvider(
  id: string,
): Promise<ModelsDevProviderDetailResponse> {
  return request<ModelsDevProviderDetailResponse>(
    `/api/models-dev/providers/${encodeURIComponent(id)}`,
  )
}

/**
 * Read-only in-memory process metrics from the serve backend. Older backends
 * return 404; callers should treat that as "unsupported".
 */
export async function getMetrics(): Promise<MetricsSnapshot> {
  return request<MetricsSnapshot>('/api/metrics')
}
