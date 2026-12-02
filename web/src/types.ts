export type Role = 'senior' | 'junior' | 'user'

export type EnvelopeKind =
  | 'message'
  | 'consult'
  | 'proposal'
  | 'delegation'
  | 'deliverable'
  | 'review'
  | 'decision'

export interface Envelope {
  v: number
  id: string
  seq: number
  ts: string
  from: Role
  to: Role
  kind: EnvelopeKind
  payload: Record<string, unknown>
}

export interface SessionInfo {
  name: string
  size: number
  mtime: number
  /** Readable title from the metadata sidecar (may be absent for legacy files). */
  title?: string
  /** Linked workspace, if any. */
  workspace_id?: string
  /** Operator-pinned for quick access; pinned rows sort first in the sidebar. */
  pinned?: boolean
  /** Archived out of the active list; hidden by default in the sidebar. */
  archived?: boolean
}

export interface SessionDetail {
  name: string
  events: Envelope[]
  /** Opaque name-bound exact-byte revision for preview/confirm rewinds. */
  revision?: string
  title?: string
  workspace_id?: string
}

/** Where a `/api/search` hit matched: the session title or an envelope body. */
export type SearchHitField = 'title' | 'message' | 'decision'

/** One content-search hit over all session documents (`GET /api/search`). */
export interface SearchHit {
  /** Session file name, e.g. "20260101-120000.jsonl". */
  session: string
  /** Readable session title; may be empty for legacy sessions. */
  title: string
  field: SearchHitField
  /** Envelope seq for message/decision hits; null for title hits. */
  seq: number | null
  /** Envelope author (`from`) for message hits; null for title hits. */
  role: string | null
  /** Envelope kind (`message`, `decision`, …); null for title hits. */
  kind: string | null
  /** Bounded single-line context around the match. */
  snippet: string
  /** Envelope timestamp, when present. */
  ts: string | null
}

/** Response of `GET /api/search?q=<query>&limit=<n>`. */
export interface SearchResult {
  /** Trimmed query the backend actually searched. */
  query: string
  /** Number of session files scanned (may be capped by the backend). */
  scanned_sessions: number
  /** True when a cap clipped the scan or the hit list. */
  truncated: boolean
  hits: SearchHit[]
}

/** Download format of `GET /api/sessions/{name}/export?format=…`. */
/** Download formats the session export endpoint renders (wave 23 adds HTML). */
export type SessionExportFormat = 'markdown' | 'json' | 'html'

/**
 * `POST /api/sessions/{name}/fork` result (wave 23, fork-by-copy): the new
 * session file name, its sidecar title, the number of envelopes copied and the
 * local lineage link recorded in the new session's `.meta.json`.
 */
export interface SessionForkResult {
  /** New session file name, including `.jsonl`. */
  name: string
  /** Sidecar title actually saved (`<source title> (fork)` by default). */
  title: string
  /** Number of envelopes copied (the source prefix length). */
  events: number
  forked_from: { name: string; seq: number }
}

/**
 * `POST /api/sessions/{name}/rewind` result (wave 23 session rewind): the
 * applied cut. `seq` stays dense because only a suffix of the JSONL is dropped;
 * `stopped_at_compaction`/`reason` carry the backend's honest clamp wording.
 */
export interface SessionRewindResult {
  /** The session name the rewrite targeted (canonical `.jsonl` file name). */
  name: string
  /** True when the session file was rewritten; false for a no-op cut. */
  rewritten: boolean
  /** Envelopes kept by the rewrite. */
  kept: number
  /** Envelopes removed by the rewrite. */
  removed: number
  /** Operator turns actually removed (the clamped depth). */
  turns: number
  /** The depth the client asked for, before clamping. */
  requested_turns: number
  /** True when the compaction floor, not the requested depth, limited the cut. */
  stopped_at_compaction: boolean
  /** Which boundary determined the cut. */
  stops_before: 'operator-turn' | 'compaction-summary' | 'session-start' | string
  /** One honest, bounded human sentence describing the outcome. */
  reason: string
  /** Whether the runtime-event sidecar for the session was cleared too. */
  runtime_events_cleared?: boolean
  /** Why the sidecar clear failed, when it did (disclosed, never hidden). */
  runtime_events_clear_error?: string | null
}

/** Trash metadata returned by a backend that supports restorable session deletes. */
export interface SessionTrashRef {
  id: string
  deleted_at: string
}

/** Result of `DELETE /api/sessions/{name}` (trash metadata is optional). */
export interface DeleteSessionResult {
  deleted: string
  trash?: SessionTrashRef
}

/** One recently-deleted session entry from `GET /api/sessions/trash`. */
export interface SessionTrashEntry {
  id: string
  name: string
  deleted_at: string
  bytes: number
}

/** Response of `GET /api/sessions/trash`. */
export interface SessionTrashListResponse {
  entries: SessionTrashEntry[]
  limited?: boolean
}

/** Response of `POST /api/sessions/trash/{id}/restore`. */
export interface SessionTrashRestoreResult {
  name: string
  restored: boolean
}

/** Response of `DELETE /api/sessions/trash/{id}`. */
export interface SessionTrashPurgeResult {
  purged: boolean | number
  id?: string
}

/** Response of `POST /api/sessions/trash/purge`. */
export interface SessionTrashPurgeManyResult {
  purged: number
  bytes: number
}

export interface Workspace {
  id: string
  name: string
  path: string
}

export type RunMode = 'consult' | 'work' | 'auto'
export type RunProvider = 'mock' | 'openai'

export interface RunRequest {
  task: string
  mode?: RunMode | null
  /** Omit (null) to use the per-role providers from /api/settings. */
  provider?: RunProvider | null
  /** Existing session for a follow-up; omit to start a new session. */
  session?: string | null
  workspace_id?: string | null
  /**
   * Ask the server to emit ephemeral live `token` SSE frames for this run
   * (named event, not replayed on reconnect). The web client always opts in.
   */
  stream_tokens?: boolean
}

/**
 * Run lifecycle as reported by `/api/runs`. `waiting` means the run is parked
 * on an operator approval: it is alive, but neither working nor finished. The
 * backend (`packages/harness`) streams `run_status: waiting` when a
 * run parks and `running` again once the approval resolves, so the followed
 * run needs no polling; the 5 s pool poll now only reconciles runs this app
 * does not stream.
 */
export type RunStatus = 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled'

/**
 * Per-run model usage counters. Pre-upgrade runs and the first moments of a
 * live run may omit them; a current backend updates the run record after each
 * cooperation node, so a live stream can show them before `run_end`.
 */
export interface RunUsage {
  model_calls: number
  input_tokens: number
  output_tokens: number
  cached_tokens: number
  /**
   * Prompt tokens written to a provider cache (wave 24, Anthropic's
   * `cache_creation_input_tokens`). Optional: pre-wave-24 records omit it —
   * render/read code must treat a missing value as 0.
   */
  cache_write_tokens?: number
  /**
   * Total prompt tokens when `input_tokens` is uncached-only (Anthropic:
   * input + cached + write; Gemini: input + cached). OpenAI-compatible runs
   * omit it because `input_tokens` is already the prompt total. Use this as
   * the cache-hit denominator when present.
   */
  prompt_tokens?: number
}

/**
 * One role's split counters plus its additive model identity
 * (`feat/role-cost-surfaces`). `model`/`family` are present only on a newer
 * backend and only for a role that measured a call against a real model; an
 * old record or a mock/untracked provider omits them. The web never prices a
 * role itself — the backend projects `cost_by_role` — so the identity is
 * carried for display/typing and the cost segment comes from that field.
 */
export interface RoleRunUsage extends RunUsage {
  /** That role's effective model id; absent = unknown. */
  model?: string
  /** That role's wire family; absent = unresolved. */
  family?: 'openai-compatible' | 'anthropic' | 'google'
}

/**
 * Additive Senior/Junior split of a run's usage (feat/usage-surfaces). Present
 * on newer backends only; both halves always exist when the field does (a role
 * that made no call reports zero counters). Absent = merged-only display.
 */
export interface RunUsageByRole {
  senior: RoleRunUsage
  junior: RoleRunUsage
}

/**
 * Estimated USD cost of one run (wave 24). Present on a run record only when
 * both roles resolved to the same priced model; `null` means unknown, never
 * `$0`. `model` is the price-table row the id matched.
 */
export interface RunCost {
  currency: 'USD'
  total: number
  model: string
}

/**
 * Additive per-role cost projection on the run record (`feat/role-cost-surfaces`).
 * Priced by the backend from each split half's own model identity; a `null`
 * half means that role's cost is unknown (no call, no identity, or an unpriced
 * model) and the UI renders no cost segment for it. The field itself is absent
 * when no half is priced, so an old/unpriced record keeps its shape.
 */
export interface RunCostByRole {
  senior: RunCost | null
  junior: RunCost | null
}

export interface RunStart {
  run_id: string
  session: string
  status: RunStatus
}

/**
 * `POST /api/runs/{run_id}/steer` acceptance (wave 23): the run id, the
 * status the steer was accepted against (`running`, or `waiting` for a run
 * parked on an approval) and how many steering texts are now waiting for the
 * run's next step. The transcript entry itself arrives later over the run SSE
 * stream — this response never fakes it.
 */
export interface RunSteerResult {
  run_id: string
  status: RunStatus
  /** Steering texts pending for the next step (1..8 on acceptance). */
  pending: number
}

/** `POST /api/runs/{run_id}/force` acceptance: queued task moved into active run steering. */
export interface RunForceResult {
  run_id: string
  /** Target run/into identifier returned by backend (opaque string). */
  into: string
  /** Steering messages pending on the target run after the force. */
  pending: number
}

/**
 * `POST /api/runs/{run_id}/run-next` acceptance: the queued run was moved to
 * the front of its own session's waiting queue. `position` is 1 — it is the
 * next task that session starts once its current run finishes. The route never
 * pre-empts a running run and emits no event; a later pool poll is the
 * authoritative queue order.
 */
export interface RunNextResult {
  run_id: string
  /** Session whose waiting queue was reordered (the run's own session). */
  session: string
  /** 1-based position in that session's waiting queue (1 on acceptance). */
  position: number
}

export interface RunRecord {
  run_id: string
  session: string
  task: string
  status: RunStatus
  /**
   * Additive backend live-queue position for an ACTIVE record (newer backends
   * only; omitted for terminal/unknown runs): 1-based among the session's
   * running/waiting/queued runs — the current run is 1 and the first waiter is
   * 2. It reflects a "Run next" promotion, so the queue projection orders by it
   * when every active row of a session carries one. Absent = fall back to
   * submission order (older backend).
   */
  queue_position?: number
  /**
   * Effective mode the run was started with, so a reloaded failure can be
   * retried as submitted. Empty when the backend rebuilt the record from the
   * runtime sidecar (`mode` is not an event field).
   */
  mode?: RunMode | ''
  created: number
  started: number
  finished: number
  error?: string
  decision?: Record<string, unknown>
  usage?: RunUsage | null
  /**
   * Additive per-role split of `usage` (newer backends only; omitted for a
   * pre-feature run or a provider that tracks no usage). The footer/status
   * dialog render it when present and stay merged-only otherwise.
   */
  usage_by_role?: RunUsageByRole | null
  /** Additive run cost estimate; `null`/absent = unknown (omit the segment). */
  cost?: RunCost | null
  /**
   * Additive per-role cost estimate (`feat/role-cost-surfaces`); absent when no
   * half is priced, a null half = that role's cost is unknown.
   */
  cost_by_role?: RunCostByRole | null
  /**
   * Additive auto-mode routing fields, derived from the persisted `auto_route`
   * event (present only on auto runs; absent on pre-feature sidecars). `mode`
   * keeps the REQUESTED mode; `route` is the effective decision.
   */
  route?: 'solo' | 'consult' | 'work'
  route_reason?: string
  /** Additive aggregate of accepted steering texts this run did not apply. */
  steering_dropped?: number
}

/** One model's model-declared reasoning effort levels (`GET /api/model-efforts`). */
export interface ModelEffortInfo {
  provider: string
  model: string
  reasoning: boolean
  /** The exact tokens the model reports (low, high, max, …); empty = no control. */
  efforts: string[]
  /** `models.dev` when the lookup succeeded, `unavailable` otherwise. */
  source: 'models.dev' | 'unavailable' | string
}

/** Operator-facing role settings — never contains API key material. */
export interface RoleSettingsView {
  provider: string | null
  model: string | null
  base_url: string | null
  api_key_set: boolean
  /** Provider preset name driving this role's base_url/api_key; null/"" = manual. */
  provider_ref?: string | null
  /** Model-declared effort token; null/"" = provider default. */
  effort?: string | null
}

export type SettingsView = Record<'senior' | 'junior', RoleSettingsView> & {
  /** Additive dedicated helper route; older backends omit it. */
  subagent?: RoleSettingsView
}

/**
 * Operator approval mode for workspace mutations and shell commands
 * (`approval_policy` section of `GET/PUT /api/settings`). Mirrors the backend
 * `ApprovalMode` enum in `packages/harness/src/permissions.ts`.
 */
export type ApprovalMode = 'ask' | 'readonly' | 'edits' | 'allow-all'

/**
 * Additive `approval_policy` section. Older backends omit it (the web app
 * then shows the fail-closed `ask` and never sends an approval patch).
 */
export interface ApprovalPolicyView {
  mode: ApprovalMode
  /** True when a serve flag/env pin overrides the persisted mode. */
  pinned?: boolean
}

/**
 * Where one effective compaction budget came from (`compaction` section of
 * `GET/PUT /api/settings`). Mirrors `CompactionFieldSource` in
 * `packages/harness/src/config.ts`: `flag` = serve CLI flag/env pin,
 * `options` = an explicit server option, `persisted` = the saved section,
 * `preset` = the smaller context window declared by the roles' provider
 * presets (a fallback that only applies when nothing run-level is set),
 * `absent` = not configured (the harness default, if any, applies).
 */
export type CompactionFieldSource = 'options' | 'flag' | 'persisted' | 'preset' | 'absent'

/** One compaction budget: stored value, effective value and its source. */
export interface CompactionFieldView {
  /** The stored `compaction` section value (0 = not stored). */
  persisted: number
  /** The merged value a serve run receives (0 = not configured). */
  effective: number
  source: CompactionFieldSource
}

/**
 * Additive `compaction` section on `GET/PUT /api/settings`. Older backends
 * omit it (the web app then disables the card and never sends the section).
 */
export interface CompactionSettingsView {
  threshold_chars: CompactionFieldView
  threshold_tokens: CompactionFieldView
  keep_recent_chars: CompactionFieldView
  context_window: CompactionFieldView
  /** `--compact` on the server: compact once before a run starts. */
  force: boolean
  /** True when a serve flag/env pin (or server option) owns a field. */
  pinned: boolean
}

/** Effective executable acceptance configuration from `GET/PUT /api/settings`. */
export interface AcceptanceSettingsView {
  /** Literal executable + argv; absent/null means no verifier is configured. */
  command?: string[] | null
  timeout_ms: number
  required: boolean
  /** True when a server startup overlay wins over the persisted section. */
  pinned: boolean
}

/** Compact diff summary inside a workspace tool result. */
export interface ToolDiffSummary {
  added_lines: number
  removed_lines: number
  unified: string
}

/** Field-by-field summary of a workspace tool result (runevents.compact_tool_result). */
export interface ToolResultCompact {
  status?: string
  path?: string
  command?: string
  exit_code?: number | null
  error?: string
  bytes_written?: number
  replaced?: boolean
  deleted?: boolean
  truncated?: boolean
  duration_ms?: number
  timed_out?: boolean
  cancelled?: boolean
  stdout?: string
  stderr?: string
  diff?: ToolDiffSummary
  /**
   * Additive bounded plain-text display preview for workspace read/list/search
   * results (file-content head, directory entries, match paths). Older
   * backends omit it; the card then keeps its historical collapsed shape.
   */
  preview?: string
  [key: string]: unknown
}

export interface ToolStartedEvent {
  type: 'tool_started'
  tool: string
  args: Record<string, unknown>
  actor?: Role
  run_id: string
  at: number
}

export interface ToolCompletedEvent {
  type: 'tool_completed'
  tool: string
  status: string
  result: unknown
  actor?: Role
  run_id: string
  at: number
}

/**
 * Additive bounded preview of a pending mutation, mirroring the harness's
 * `ApprovalDetail` (`packages/harness/src/permissions.ts`). Every field except
 * `kind` is optional; the backend clips `diff` to its own cap before sending
 * it. Old backends and broker-only requests simply omit the whole object.
 */
export interface ApprovalDetail {
  /** `write` / `edit` / `delete` / `shell` (the requested action). */
  kind: string
  /** Unified diff of the change for write/edit/delete (bounded by the backend). */
  diff?: string
  /** Diff line counts, when the backend knows them. */
  addedLines?: number
  removedLines?: number
  /** Shell command to run (shell detail). */
  command?: string
  /** True when the backend clipped the diff to its size cap. */
  truncated?: boolean
}

/**
 * One answerable option of a structured operator question (the additive
 * `question` payload of an `approval_requested` event with `kind: "question"`).
 */
export interface ApprovalQuestionOption {
  label: string
  description?: string
  /** Machine-readable tag for the answer; rendered as a badge only. */
  intent?: string
}

/**
 * Structured mid-run operator question. Old backends never send it; the web
 * app normalizes it tolerantly at the boundary (`question.ts::normalizeQuestion`).
 */
export interface ApprovalQuestion {
  header?: string
  text: string
  options: ApprovalQuestionOption[]
  /** Additive: several labels may be answered at once (default single-select). */
  multi_select?: boolean
}

export interface ApprovalRequestedEvent {
  type: 'approval_requested'
  approval_id: string
  action: string
  target: string
  command?: string | null
  reason?: string | null
  /** Additive bounded preview; omitted by old backends and broker-only events. */
  detail?: ApprovalDetail
  /** Additive helper identity; absent for a brother's request and old backends. */
  subagent_id?: string
  subagent_label?: string
  /**
   * Additive request kind: absent ⇒ a regular approval (old backends). A
   * `"question"` request parks the run like an approval but asks the operator
   * to pick from `question.options` instead of allowing an action. The raw
   * payload is normalized by `normalizeQuestion` before it reaches the UI.
   */
  kind?: 'approval' | 'question'
  /** Additive structured question (only with `kind: "question"`). */
  question?: unknown
  run_id: string
  at: number
}

export interface ApprovalResolvedEvent {
  type: 'approval_resolved'
  approval_id: string
  decision: string
  reason?: string | null
  /** Additive: set when the wait belonged to a helper. */
  subagent_id?: string
  run_id: string
  at: number
}

/**
 * One provider call's prompt/tool-belt audit — the runtime mirror of
 * `HarnessResult.promptAudits` in `packages/harness`: names and lengths only,
 * never prompt bodies. Emitted immediately before the call, so it precedes
 * that call's tool events and the envelope it produces.
 */
export interface PromptAuditEvent {
  type: 'prompt_audit'
  role: 'senior' | 'junior'
  /** Node kind the call answers (consult / delegation / deliverable / verify / review / decision). */
  kind: string
  /** Assembled system-prompt section names, in order. */
  sections: string[]
  /** Model-facing tool names offered on this call. */
  tools: string[]
  /** Characters in the assembled system prompt. */
  systemChars: number
  /** Characters in the rendered user message (the shared context). */
  userChars: number
  run_id: string
  at: number
}

/**
 * A repeat approval request for an `(action, target)` pair the operator has
 * already denied `count` times: the broker auto-denies it without waking the
 * operator (the run cannot park on the same question forever).
 */
export interface ApprovalAutoDeniedEvent {
  type: 'approval_auto_denied'
  action: string
  target: string
  /** Operator denials recorded for the pair when the cap tripped. */
  count: number
  /** Configured deny limit (default 2). */
  limit: number
  run_id: string
  at: number
}

/**
 * An identical approval request auto-allowed because the operator answered
 * "Always allow this session" for its `(action, target)` pair (or the server
 * seeded the pair from persisted session approvals): it never parked and no
 * `approval_requested` was emitted for it.
 */
export interface ApprovalAutoAllowedEvent {
  type: 'approval_auto_allowed'
  action: string
  target: string
  run_id: string
  at: number
}

/**
 * Lifecycle state of one plan/todo entry (the package's `TodoStatus`).
 */
export type TodoStatus = 'pending' | 'in_progress' | 'completed'

/**
 * One entry in the model-maintained plan. The backend sends the complete
 * sanitized list on every write, so entries need no id (last write wins).
 */
export interface TodoItem {
  /** Short imperative task line (already trimmed/bounded by the backend). */
  content: string
  status: TodoStatus
}

/**
 * Additive runtime event: the model replaced its whole plan through the
 * built-in `todo_write` tool. Display state only — never a protocol envelope —
 * and the latest snapshot on replay is the current plan. Older backends never
 * emit it, which is why the TodoPanel simply stays absent for them.
 */
export interface TodoUpdatedEvent {
  type: 'todo_updated'
  todos: TodoItem[]
  run_id: string
  at: number
}

/**
 * One live token delta from the run's named SSE `token` frame. Ephemeral:
 * never persisted to the run record/sidecar and never replayed by `?after`.
 * `thinking` deltas are observational reasoning; the reply arrives as the
 * normal `envelope` event (a missing/unknown `kind` is treated as `text`).
 */
export interface TokenEvent {
  type: 'token'
  run_id: string
  role: 'senior' | 'junior' | 'user'
  kind: 'text' | 'thinking'
  delta: string
  at: number
}

/**
 * Additive runtime event: one provider call's bounded, sanitized reasoning
 * (thinking) text, persisted in the session's runtime sidecar. Capture is
 * streaming-only (the backend only receives reasoning through its token
 * stream), so non-streaming runs simply have none, exactly like an older
 * backend. `text` is already ANSI/control-sanitized and bounded by the
 * backend; `truncated` marks a clipped record. Never a protocol envelope.
 */
export interface ReasoningEvent {
  type: 'reasoning'
  role: 'senior' | 'junior'
  /** Node kind the call answered (consult / proposal / review / decision / …). */
  kind: string
  /** Sanitized, bounded reasoning text (plain text — never markup). */
  text: string
  /** True when the backend clipped the stream to its size cap. */
  truncated?: boolean
  run_id: string
  at: number
}

/**
 * Additive live usage snapshot: one per cooperation node, before `run_end`.
 * The same counters as `run_end.usage`, so the footer can show tokens and the
 * cache-hit percentage while the run is still working. Older clients that do
 * not know the frame can ignore it.
 */
export interface UsageEvent {
  type: 'usage'
  usage: RunUsage
  run_id: string
  at: number
}

/**
 * Additive per-call usage attribution (display-only): the tokens ONE provider
 * request consumed, attributed to the acting role and the node kind it
 * answered. Emitted after the request by newer backends only (kind
 * `compaction` covers summarizer passes); older backends never send it, so a
 * consumer that ignores the type keeps working.
 */
export interface CallUsageEvent {
  type: 'call_usage'
  role: 'senior' | 'junior'
  kind: string
  usage: RunUsage
  run_id: string
  at: number
}

/**
 * Additive auto-mode routing pre-decision (`auto_route`): the EFFECTIVE route
 * after the harness guardrails, the Senior's one-sentence reason, and the
 * requested mode (always 'auto'). `downgraded_from` is present only when the
 * work→consult guardrail fired (no workspace bound). Emitted once per auto
 * run before the `[[AUTO ROUTE]]` marker envelope; older clients ignore it.
 * Mirrors `packages/harness/src/runevents.ts::AutoRouteEvent`.
 */
export interface AutoRouteEvent {
  type: 'auto_route'
  route: 'solo' | 'consult' | 'work'
  reason: string
  requested: 'auto'
  downgraded_from?: 'work'
  run_id: string
  at: number
}

/** One helper started by the Senior (`subagent_started`). */
export interface SubagentStartedEvent {
  type: 'subagent_started'
  subagent_id: string
  label: string
  role: 'senior' | 'junior'
  model: string
  /** Bounded task preview; the full brief lives in the child transcript. */
  task: string
  /** Epoch milliseconds, for a stable elapsed time across reloads. */
  started_at: number
  /**
   * Additive: true only for a background spawn (the Senior did not wait for the
   * report). Older backends omit it, so the drawer shows no badge.
   */
  background?: boolean
  run_id: string
  at: number
}

/** One live child message/tool/status step (`subagent_activity`). */
export interface SubagentActivityEvent {
  type: 'subagent_activity'
  subagent_id: string
  label: string
  activity: 'message' | 'tool' | 'status'
  text?: string
  tool?: string
  status?: string
  args?: Record<string, unknown>
  result?: unknown
  run_id: string
  at: number
}

/** One child settled (`subagent_completed`). */
export interface SubagentCompletedEvent {
  type: 'subagent_completed'
  subagent_id: string
  label: string
  status: 'completed' | 'failed' | 'cancelled'
  result?: string
  error?: string
  usage?: RunUsage | null
  duration_ms: number
  /** Epoch milliseconds. */
  ended_at: number
  /**
   * Additive: present only on a cancelled child, naming the cause (operator
   * interrupt, the Senior, the parent run stopping, or a restart
   * reconciliation). Older backends omit it; the tree/drawer read `status`.
   */
  cancelled_by?: 'operator' | 'senior' | 'parent_run' | 'restart'
  run_id: string
  at: number
}

export type SubagentStatus = 'running' | 'completed' | 'failed' | 'cancelled'
export type SubagentRole = 'senior' | 'junior'

/** One display-only activity row in the parent tree / child header. */
export interface SubagentActivity {
  kind: 'message' | 'tool' | 'status'
  text?: string
  tool?: string
  status?: string
  at: number
}

/** One bounded row in the child transcript. */
export interface SubagentMessageEntry {
  type: 'message' | 'tool'
  role?: 'user' | 'assistant'
  /**
   * Additive: on a delivered follow-up's user row, who sent it. Absent on the
   * initial task row and on every pre-A2 log.
   */
  origin?: 'operator' | 'senior'
  text?: string
  tool?: string
  status?: 'started' | 'completed' | 'error'
  args?: Record<string, unknown>
  result?: string
  at: number
}

/** Lifecycle of one helper approval request, as persisted in the child log. */
export type SubagentApprovalStatus = 'pending' | 'allowed' | 'denied' | 'cancelled'

/** One approval-lifecycle row in the child transcript. */
export interface SubagentApprovalEntry {
  type: 'approval'
  status: SubagentApprovalStatus
  /** `write` / `edit` / `delete` / `shell`. */
  action: string
  /** Workspace-relative path, when the request named one. */
  target?: string
  /** Shell command, when present. */
  command?: string
  /** Existing approval reason, when present. */
  reason?: string
  at: number
}

/** One bounded row in the child transcript: a message/tool step or an approval. */
export type SubagentTranscriptEntry = SubagentMessageEntry | SubagentApprovalEntry

/** `GET /api/sessions/{name}/subagents` row (no transcript). */
export interface SubagentInfo {
  id: string
  parent_session: string
  label: string
  role: SubagentRole
  model: string
  task: string
  status: SubagentStatus
  started_at: number
  ended_at?: number
  duration_ms?: number
  last_activity?: SubagentActivity | null
  usage?: RunUsage | null
  result?: string | null
  error?: string | null
  /**
   * Additive: true when the helper was spawned with `background:true` (the
   * parent continued without waiting). Absent for every sync child and every
   * pre-slice-B backend, so the drawer stays badge-free there.
   */
  background?: boolean
  /**
   * Additive (slice C): the wire family the helper's provider actually used,
   * recorded by the backend only when it differs from the role's resolved
   * kind. Absent for pre-slice-C helpers and role-kind helpers; the web shows
   * no helper cost, so this only normalizes the settled token aggregate.
   */
  provider_kind?: string
}

/** `GET /api/subagents/{id}` detail (the full bounded transcript). */
export interface SubagentDetail extends SubagentInfo {
  transcript: SubagentTranscriptEntry[]
}

/** Typed runtime events streamed from GET /api/runs/{id}/events. */
export interface SteeringDroppedEvent {
  type: 'steering_dropped'
  dropped: number
  applied: number
  limit: number
  run_id: string
  at: number
}

export type RunEvent =
  | { type: 'run_status'; status: 'queued' | 'running' | 'waiting'; run_id: string; at: number }
  | { type: 'envelope'; seq: number; envelope: Envelope; run_id: string; at: number }
  | { type: 'run_error'; message: string; run_id: string; at: number }
  | {
      type: 'run_end'
      status: 'completed' | 'failed' | 'cancelled'
      decision?: Record<string, unknown>
      usage?: RunUsage | null
      /** Additive per-role split; omitted/absent on older backends. */
      usage_by_role?: RunUsageByRole | null
      /** Additive fail-soft warnings (e.g. degraded compaction). */
      warnings?: string[]
      run_id: string
      at: number
    }
  | TokenEvent
  | ToolStartedEvent
  | ToolCompletedEvent
  | ApprovalRequestedEvent
  | ApprovalResolvedEvent
  | ApprovalAutoDeniedEvent
  | ApprovalAutoAllowedEvent
  | TodoUpdatedEvent
  | PromptAuditEvent
  | ReasoningEvent
  | UsageEvent
  | CallUsageEvent
  | SteeringDroppedEvent
  | AutoRouteEvent
  | SubagentStartedEvent
  | SubagentActivityEvent
  | SubagentCompletedEvent

/** Response of GET /api/sessions/{name}/events — the runtime sidecar. */
export interface SessionRuntimeEvents {
  name: string
  events: RunEvent[]
}

/** One unanswered approval request from GET /api/runs/{id}/approvals. */
export interface PendingApproval {
  approval_id: string
  action: string
  target: string
  command?: string | null
  reason?: string | null
  /** Additive request kind; absent ⇒ regular approval (older backends). */
  kind?: 'approval' | 'question'
  /** Additive structured question payload (raw; normalized before use). */
  question?: unknown
}

export interface RunApprovalsView {
  run_id: string
  pending: PendingApproval[]
}

export interface ApprovalAnswerRequest {
  allow: boolean
  /** Additive question decision: answer with the picked option labels. */
  decision?: 'answer'
  /** Picked option labels (1 unless the question was multi-select). */
  labels?: string[]
}

export interface ApprovalDecisionView {
  approval_id: string
  decision: string
}

export interface SessionCreateRequest {
  title?: string
  workspace_id?: string
}

export interface WorkspaceCreateRequest {
  path: string
  name?: string
}

export type ReviewVerdict = 'accept' | 'revise' | 'reject'

/** One directory entry from GET /api/fs/browse (directories only). */
export interface FsEntry {
  name: string
  path: string
}

/** Response of GET /api/fs/browse. */
export interface FsBrowseResult {
  path: string
  parent: string | null
  entries: FsEntry[]
  truncated: boolean
}

/** Scope a discovered skill is offered under (`shared` = both roles). */
export type SkillScope = 'shared' | 'senior' | 'junior'

/** One discovered skill from GET /api/skills (metadata only, no body). */
export interface SkillInfo {
  name: string
  description: string
  scope: SkillScope
  tools: string[]
  file: string
}

/** Response of GET /api/skills. */
export interface SkillListResponse {
  skills: SkillInfo[]
  diagnostics: string[]
}

/** Cooperation mode a slash command can pin for its turn. */
export type CommandMode = 'consult' | 'work' | 'auto'

/** One discovered slash command from GET /api/commands (metadata only). */
export interface CommandInfo {
  name: string
  description: string
  /** Frontmatter `argument-hint`, shown beside the name; `""` when absent. */
  argumentHint: string
  /** Optional frontmatter `mode` the expanded command runs in. */
  mode?: CommandMode
  file: string
}

/**
 * What a surface does for a first-party base command. `prompt` commands just
 * submit their expanded text; `action` commands are performed locally.
 */
export type BaseCommandAction =
  | 'compact'
  | 'export'
  | 'permission'
  | 'help'
  | 'status'
  | 'mode'
  | 'new'

/** `prompt` commands expand to a task; `action` commands are local effects. */
export type BaseCommandKind = 'prompt' | 'action'

/**
 * One first-party slash command (`GET /api/commands` → `baseCommands`,
 * metadata only — never template bodies).
 */
export interface BaseCommand {
  name: string
  /** Extra typed spellings (English synonyms + the reference Chinese names). */
  aliases: string[]
  description: string
  /** Argument placeholder, e.g. `"<objective>"`; `""` when none. */
  argumentHint: string
  kind: BaseCommandKind
  /** Present for `kind: "action"`: what a surface performs. */
  action?: BaseCommandAction
  /** Empty arguments are a usage error when true. */
  requiresArguments: boolean
  /** Higher sorts first; ties break on name. */
  priority: number
}

/** Response of GET /api/commands (base commands are additive). */
export interface CommandListResponse {
  commands: CommandInfo[]
  baseCommands: BaseCommand[]
  diagnostics: string[]
}

/** Response of POST /api/sessions/{name}/compact. */
export interface SessionCompactResult {
  compacted: boolean
  /** Envelope counts around a successful compaction. */
  before_events?: number
  after_events?: number
  /** Why nothing was compacted (`compacted: false`). */
  reason?: string
  /** True when compaction degraded fail-soft and the session was left unchanged. */
  degraded?: boolean
  /** Bounded operator-facing warning for a degraded fail-soft compaction. */
  warning?: string
}

/** One workspace file from GET /api/workspaces/{id}/files. */
export interface WorkspaceFileEntry {
  /** Path relative to the workspace root, forward slashes. */
  path: string
  size: number
  mtime: number
}

/** Response of GET /api/workspaces/{id}/files. */
export interface WorkspaceFileSearchResponse {
  workspace_id: string
  files: WorkspaceFileEntry[]
  truncated: boolean
  total: number
}

/** Operator-facing provider preset — never contains API key material. */
export interface ProviderPreset {
  name: string
  base_url: string
  api_key_set: boolean
  /** Preset flavor; only "openai-compatible" exists today. */
  kind: string
  /** Manual model list (model discovery is deferred). */
  models: string[]
  /**
   * Additive (`GET/PUT /api/providers`): context window in tokens for the
   * models this preset serves. Positive; `0`/absent means unknown. Older
   * backends omit it (treat as 0).
   */
  context_window?: number
  /**
   * Additive (`GET /api/providers`): the models.dev provider id this preset was
   * imported from. Absent on manual/legacy presets; it only drives catalog
   * effort lookups, so the UI carries it invisibly (no editable field).
   */
  catalog_id?: string
  /**
   * Additive (`GET /api/providers`): the name comes from the built-in seed
   * table. Older backends omit it — treat a missing flag as `false`.
   */
  seed?: boolean
  /**
   * Additive: a stored entry exists for this name (a PUT-created override of a
   * seed, or a POST-created custom provider). Older backends omit it — treat a
   * missing flag as `true` so an old backend still renders.
   */
  customized?: boolean
}

// -- MCP ---------------------------------------------------------------------
// Response of GET /api/mcp (mirrors the frozen backend contract; the client
// normalizes tolerantly in api.ts, older backends get no route at all).

export type McpServerSource = 'config' | 'plugin'
export type McpServerRole = 'shared' | 'senior' | 'junior'
export type McpTransport = 'stdio' | 'http' | 'invalid'

/** One configured MCP server (from the config file or a plugin declaration). */
export interface McpConfiguredServer {
  name: string
  source: McpServerSource
  /** Plugin name when source === 'plugin', else null. */
  plugin: string | null
  role: McpServerRole
  transport: McpTransport
  /** Command+args or URL, pre-truncated server-side. */
  target: string
}

export type McpRunServerStatus = 'connected' | 'failed'

/** One server's outcome inside a recorded MCP run. */
export interface McpRunServer {
  name: string
  status: McpRunServerStatus
  /** Bounded failure detail (failed servers only). */
  error?: string
  toolCount: number
}

/** The most recent run that initialized MCP servers, if any. */
export interface McpLastRun {
  at: string
  session: string
  runId: string
  servers: McpRunServer[]
}

/** Response of GET /api/mcp. */
export interface McpStatus {
  configured: McpConfiguredServer[]
  lastRun: McpLastRun | null
}

/** Monotonic counters from GET /api/metrics (fixed key set, never reset). */
export interface MetricsCounters {
  runs_submitted: number
  runs_completed: number
  runs_failed: number
  runs_cancelled: number
  tool_calls: number
  tool_errors: number
  approvals_requested: number
  approvals_allowed: number
  approvals_denied: number
  tokens_input: number
  tokens_output: number
}

/** Point-in-time gauges from GET /api/metrics (fixed key set). */
export interface MetricsGauges {
  runs_active: number
  runs_queued: number
  runs_awaiting_approval: number
  sse_clients: number
}

/** Read-only in-memory metrics snapshot from GET /api/metrics. */
export interface MetricsSnapshot {
  version: number
  since: string
  uptime_seconds: number
  counters: MetricsCounters
  gauges: MetricsGauges
}

/** Persisted run history listing for a session (GET /api/sessions/{name}/runs). */
export interface SessionRunsListResponse {
  runs: RunRecord[]
  limited?: boolean
  skipped_files?: number
  scanned_bytes?: number
  [key: string]: unknown
}

/** Persisted run history detail for a session (GET /api/sessions/{name}/runs/{run_id}). */
export interface SessionRunDetailResponse {
  run: RunRecord
  events: RunEvent[]
  total_events?: number
  truncated?: boolean
  limited?: boolean
  skipped_files?: number
  [key: string]: unknown
}
