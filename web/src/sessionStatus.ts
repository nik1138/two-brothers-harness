/**
 * Session status semantics for the sidebar (P1).
 *
 * A row shows at most one state, in this precedence order:
 *
 *   waiting  — the session's live run is parked on an operator approval;
 *   live     — the session's live run is queued or working;
 *   failed   — the newest known run ended with an error;
 *   unread   — a run completed after the operator last opened the session;
 *   read     — nothing to flag (the row keeps its timestamp).
 *
 * The derivation in `deriveSessionStatus` is pure: App.vue feeds it the maps
 * the shell already maintains (`liveRuns`, the 5 s run-record poll, the
 * in-memory run error) plus the persisted `lastSeen` map. There is no extra
 * polling here — this module only interprets state that already exists.
 *
 * `lastSeen` is a bounded `session id -> epoch ms` map in one versioned
 * localStorage entry. Like `drafts.ts`, every storage access is best-effort
 * (injectable `StorageLike`, corrupted/blocked storage tolerated), so a
 * broken localStorage only costs the unread dots.
 *
 * This module also owns `RunRecordLedger` — the bounded request/incarnation
 * lifecycle behind the run-record caches (see its class comment) — plus the
 * two poll helpers (`pollSessionList`, `pollRunSnapshot`) the shell runs on its
 * 5 s timer. Both are plain async functions over injected fetchers, so the
 * delete/recreate races are unit-tested against real delayed responses.
 */

import type { StorageLike } from './drafts'
import { sessionQueueViews } from './queueState'
import type { QueuedRunRow, SessionQueueView } from './queueState'
import { TERMINAL_RUN_STATUSES } from './steering'
import type { RunRecord, RunStatus } from './types'

/** True for the run statuses whose record is final (matches the notice model). */
function isTerminalRun(status: unknown): boolean {
  return TERMINAL_RUN_STATUSES.includes(String(status))
}

export type SessionStatusKind = 'live' | 'waiting' | 'failed' | 'unread' | 'read'

/** Palette token name a consumer maps to CSS (ok / warning / danger / accent / muted). */
export type SessionStatusTone = 'ok' | 'warning' | 'danger' | 'accent' | 'muted'

export interface SessionStatusView {
  kind: SessionStatusKind
  /** Short visible label for the compact row indicator ('' for read). */
  label: string
  /** Detailed tooltip text — always accurate for this state. */
  title: string
  /** Screen-reader text for the indicator. */
  ariaLabel: string
  tone: SessionStatusTone
}

export interface SessionStatusInput {
  /** Status of this session's live run (queued/running/waiting), if any. */
  liveStatus?: RunStatus | null
  /** Newest known run record for the session (any terminal state), if any. */
  lastRun?: Pick<RunRecord, 'status' | 'finished' | 'error'> | null
  /** Epoch ms when the operator last opened the session; absent = never. */
  lastSeen?: number | null
  /** The session is currently on screen (never flagged as unread). */
  active?: boolean
  /** In-memory failure text from this app (may be newer than the run record). */
  error?: string | null
}

const MAX_ERROR_CHARS = 160
const MAX_SESSION_ID_CHARS = 256

/** Versioned key: bump the suffix when the stored shape changes incompatibly. */
export const SESSION_SEEN_STORAGE_KEY = 'two-brothers.sessionSeen.v1'

/** Most sessions remembered; the oldest `lastSeen` stamps fall off first. */
export const MAX_LAST_SEEN = 200

export type LastSeenMap = Record<string, number>

export interface LastSeenOptions {
  /**
   * Storage backend. Omitted = `window.localStorage` when it is reachable;
   * explicit `null` disables persistence (tests and non-DOM callers).
   */
  storage?: StorageLike | null
}

function cleanError(value: unknown): string {
  if (typeof value !== 'string') return ''
  const text = value.replace(/\s+/g, ' ').trim()
  if (!text) return ''
  return text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS - 1)}…` : text
}

const LIVE_VIEW: SessionStatusView = {
  kind: 'live',
  label: 'live',
  title: 'A run is live in this session — Senior and Junior are working.',
  ariaLabel: 'Live run in this session',
  tone: 'ok',
}

const WAITING_VIEW: SessionStatusView = {
  kind: 'waiting',
  label: 'waiting',
  title: 'Waiting for your approval — the run is paused until you allow or deny.',
  ariaLabel: 'Waiting for your approval in this session',
  tone: 'warning',
}

const UNREAD_VIEW: SessionStatusView = {
  kind: 'unread',
  label: 'new',
  title: 'A run finished since you last opened this session.',
  ariaLabel: 'Unread run result in this session',
  tone: 'accent',
}

const READ_VIEW: SessionStatusView = {
  kind: 'read',
  label: '',
  title: 'No new activity.',
  ariaLabel: 'No new activity',
  tone: 'muted',
}

function failedView(error: string): SessionStatusView {
  return {
    kind: 'failed',
    label: 'failed',
    title: error ? `Last run failed: ${error}` : 'The last run ended with an error.',
    ariaLabel: 'Last run failed in this session',
    tone: 'danger',
  }
}

/** Epoch ms a run record finished at, or 0 when the backend did not report it. */
export function runFinishedAtMs(run: Pick<RunRecord, 'finished'> | null | undefined): number {
  const finished = run?.finished
  if (typeof finished !== 'number' || !Number.isFinite(finished) || finished <= 0) return 0
  return finished * 1000
}

/** Identity, response order and observed status retained for projections. */
export interface RunRecordOrder {
  run_id: string
  created: number
  finished: number
  request: number
  /**
   * The status the record was observed with — `running`/`queued` as well as a
   * terminal one; the equal-stamp ordering rule cares whether it is terminal.
   */
  status: RunStatus
}

/** Copy the identity/order/status fields retained by the newest-run projection. */
export function runRecordOrder(
  run: Pick<RunRecord, 'run_id' | 'created' | 'finished' | 'status'>,
  request: number,
): RunRecordOrder {
  return {
    run_id: run.run_id,
    created: run.created,
    finished: run.finished,
    request,
    status: run.status,
  }
}

/**
 * Accept only the latest issued response for a session. Backend timestamps have
 * one-second resolution, so records from the same newest-first snapshot keep the
 * first run on an equal stamp instead of letting an older sibling replace it.
 *
 * Same-run rules: an EARLIER-issued reply may still deliver a newer state of
 * the SAME run (a newest-first snapshot can cache the run while it is still
 * running; the finished record arrives on a read issued before it). An
 * equal-stamp same-run update is accepted only when it is the terminal
 * transition — a backend second can hold both the running and the finished
 * record of one run, and a later running snapshot must never regress a
 * terminal one (the notice/status/unread projection would flip back).
 */
export function shouldRecordRun(
  prev: RunRecordOrder | null | undefined,
  next: Pick<RunRecord, 'run_id' | 'created' | 'finished' | 'status'>,
  request: number,
  authoritativeNewest = false,
): boolean {
  if (!prev) return true
  const stamp = next.finished || next.created || 0
  const prevStamp = prev.finished || prev.created || 0
  if (request < prev.request) {
    // An earlier-issued reply may not swap runs or deliver an older state of
    // the same run. A same-run equal stamp is the legitimate running ->
    // terminal transition inside one backend second, so the status-aware rule
    // below (not this request-order guard) decides it.
    if (prev.run_id !== next.run_id || stamp < prevStamp) return false
  }
  if (stamp < prevStamp) return false
  if (stamp === prevStamp) {
    if (prev.run_id !== next.run_id) return authoritativeNewest && request > prev.request
    return isTerminalRun(next.status) || !isTerminalRun(prev.status)
  }
  return true
}

/** Newest known run record of one session (sidebar status + drop notice source). */
export interface LastRunInfo extends RunRecordOrder {
  error?: string
  /** Additive auto-mode routing fields (absent on non-auto runs/old backends). */
  route?: 'solo' | 'consult' | 'work'
  route_reason?: string
  /** Additive aggregate from the newest run; absent means no known drop. */
  steering_dropped?: number
}

/**
 * Newest COMPLETED run of one session — the session-scoped undo target
 * (`/api/sessions/{name}/undo/{run_id}`). `workspace_id` is only known for runs
 * this tab submitted; null means "unknown".
 */
export interface CompletedRunInfo extends RunRecordOrder {
  workspace_id: string | null
}

/** One live run as the shell tracks it (the session's current run). */
export interface LiveRunState {
  run_id: string
  session: string
  status: RunStatus
}

/** Most run/session reads tracked at once; the oldest are dropped past this. */
export const MAX_PENDING_RUN_READS = 32

/** Most deleted-name tombstones retained; the oldest are evicted past this. */
export const MAX_SESSION_TOMBSTONES = 64

/** Most run ids remembered per deleted name as belonging to that incarnation. */
export const MAX_STALE_RUN_IDS = 64

/** Most captured run→workspace links retained; the oldest drop past it. */
export const MAX_CAPTURED_WORKSPACES = 64

/**
 * A read older than this is expired: its reply is rejected and its slot is
 * released, so one permanently hung request can neither grow the in-flight set
 * nor pin tombstones forever. `api.ts` aborts the underlying fetch on the same
 * budget; this is the ledger-side backstop.
 */
export const RUN_READ_TIMEOUT_MS = 30_000

function positive(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback
}

/** Why one run record reply was not accepted (`ok` when it was). */
export type RunRecordRejection =
  | 'ok'
  | 'unknown-read'
  | 'expired-read'
  | 'deleted'
  | 'unproven'
  | 'stale-incarnation'
  | 'stale-order'
  | 'stale-record'

/**
 * Explicit acceptance result of one run-record reply. Callers MUST gate every
 * associated mutation (usage, cost, error, retry, undo target) on `accepted`:
 * a rejected reply proves nothing about the session, so writing anything next
 * to it would resurrect state from a deleted or superseded incarnation.
 */
export interface RunRecordAcceptance {
  accepted: boolean
  /** The newest-run projection was written. */
  recordedLast: boolean
  /** The completed/undo projection was written. */
  recordedCompleted: boolean
  reason: RunRecordRejection
}

/**
 * Whether a terminal run record may write the session's newest-run projections
 * (usage, usage_by_role, cost, cost_by_role, error card, retry). These describe
 * the newest run, so a record the ledger accepted but refused to record as the
 * newest/completed projection (an accepted-but-superseded same-second record)
 * must write nothing. The normal path is unchanged: the newest failed run
 * records `recordedLast`, and the newest completed run records
 * `recordedCompleted`.
 */
export function shouldApplyTerminalProjections(accepted: RunRecordAcceptance): boolean {
  return accepted.accepted && (accepted.recordedLast || accepted.recordedCompleted)
}

function rejection(reason: RunRecordRejection): RunRecordAcceptance {
  return { accepted: false, recordedLast: false, recordedCompleted: false, reason }
}

/** Ordering hints from the read that produced a record. */
export interface RunRecordOrderHints {
  /** The record is the first (newest) of its session in a newest-first list. */
  newest?: boolean
  /** The record is the newest COMPLETED run of its session in that list/read. */
  completed?: boolean
}

/** One in-flight read: the session it targets (null = global) and its deadline. */
interface PendingRead {
  session: string | null
  /** Incarnation of `session` when the read was issued (-1 for a global read). */
  incarnation: number
  deadline: number
}

/** What the next incarnation of a deleted name may still accept. */
interface IncarnationCutoff {
  incarnation: number
  /** Backend `created` floor (epoch seconds) of the new incarnation. */
  createdFloorSec: number
  /** Run ids that provably belong to the deleted incarnation. */
  staleRunIds: Set<string>
  /** Epoch ms recorded; drives the tombstone's bounded lifetime. */
  at: number
}

export interface RunRecordLedgerOptions {
  /** Injectable clock (epoch ms) — tests drive expiry deterministically. */
  now?: () => number
  maxPendingReads?: number
  maxTombstones?: number
  readTimeoutMs?: number
  /** Called after any cache object is replaced, so a host can invalidate. */
  onChange?: () => void
}

/**
 * Run-record request lifecycle, session incarnation cutoffs and the two
 * run-record caches, in one bounded place.
 *
 * The model, in one paragraph: every session NAME can be deleted and later
 * recreated, and the backend deliberately keeps `RunManager` records after a
 * deletion (`packages/harness/src/server.ts`), so `GET /api/runs` can keep
 * reporting a session that no longer exists. Each name therefore carries an
 * incarnation counter; a deletion bumps it, tombstones the name and records a
 * cutoff (a `created` floor plus every run id known to belong to the dead
 * incarnation). A name is only usable again after an EXISTENCE PROOF — an
 * accepted (newest-token) `/api/sessions` list naming it, a successful
 * `GET /api/sessions/{name}`, or an accepted `POST /api/runs` for it. Issuing a
 * read is never a proof. Global `/api/runs` snapshots are authoritative only
 * for proven, current incarnations, so a retained record for an absent or
 * deleted name is filtered instead of imported — while genuine cross-session
 * discovery (a listed session this tab never opened) is untouched.
 *
 * Everything here is bounded independently of any single request: in-flight
 * reads are capped and expire, tombstones are capped and expire, and per-name
 * stale-run-id sets are capped.
 */
export class RunRecordLedger {
  private readonly now: () => number
  private readonly maxPendingReads: number
  private readonly maxTombstones: number
  private readonly readTimeoutMs: number
  private readonly onChange: () => void

  private sequence = 0
  private readonly pending = new Map<number, PendingRead>()
  private latestListToken = 0
  private latestGlobalToken = 0
  private hasListProof = false
  private provenAt = new Map<string, number>()
  private readonly incarnations = new Map<string, number>()
  private readonly tombstones = new Map<string, number>()
  private readonly cutoffs = new Map<string, IncarnationCutoff>()
  private readonly issued = new Map<string, number>()
  private snapshotRunIds = new Map<string, string[]>()
  private lastRunCache: Record<string, LastRunInfo> = {}
  private completedRunCache: Record<string, CompletedRunInfo> = {}
  private readonly workspaceByRunId = new Map<string, string | null>()

  constructor(options: RunRecordLedgerOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.maxPendingReads = positive(options.maxPendingReads, MAX_PENDING_RUN_READS)
    this.maxTombstones = positive(options.maxTombstones, MAX_SESSION_TOMBSTONES)
    this.readTimeoutMs = positive(options.readTimeoutMs, RUN_READ_TIMEOUT_MS)
    this.onChange = options.onChange ?? (() => undefined)
  }

  // -- introspection ---------------------------------------------------------

  /** In-flight reads currently tracked (bounded by `maxPendingReads`). */
  get pendingReadCount(): number {
    return this.pending.size
  }

  /** Deleted names still tombstoned (bounded by `maxTombstones`). */
  get tombstoneCount(): number {
    return this.tombstones.size
  }

  /** Captured run→workspace links currently retained (bounded). */
  get capturedWorkspaceCount(): number {
    return this.workspaceByRunId.size
  }

  /** Newest-run projection; a fresh object identity on every change. */
  get lastRuns(): Record<string, LastRunInfo> {
    return this.lastRunCache
  }

  /** Completed/undo projection; a fresh object identity on every change. */
  get completedRuns(): Record<string, CompletedRunInfo> {
    return this.completedRunCache
  }

  /** Current incarnation of one name (0 = never deleted here). */
  incarnationOf(session: string): number {
    return this.incarnations.get(session) ?? 0
  }

  /**
   * Whether a name currently has an existence proof. Before the first session
   * list commits there is no authority yet, so every name counts as proven —
   * the first commit then prunes whatever the backend does not list.
   */
  isProven(session: string): boolean {
    return !this.hasListProof || this.provenAt.has(session)
  }

  // -- session-list lifecycle ------------------------------------------------

  /**
   * Issue one session-list read. The returned token is monotonic; only the
   * newest issued token may commit, so a stale pre-delete list can never land
   * after the deletion that superseded it.
   */
  beginSessionList(): number {
    const token = ++this.sequence
    this.latestListToken = token
    return token
  }

  /**
   * Invalidate every outstanding session-list read without issuing a new one.
   * A deletion calls this so an in-flight pre-delete list cannot commit.
   */
  supersedeSessionLists(): void {
    this.latestListToken = ++this.sequence
  }

  /**
   * Commit one session list. False when a newer read (or a deletion) superseded
   * this response — the caller must then change nothing.
   */
  commitSessionList(token: number, names: Iterable<string>): boolean {
    if (token !== this.latestListToken) return false
    const valid = new Set(names)
    this.hasListProof = true
    // Every name this ledger holds state for that the backend no longer lists
    // is gone: treat it exactly like an explicit deletion.
    const known = new Set<string>([
      ...this.provenAt.keys(),
      ...this.issued.keys(),
      ...this.snapshotRunIds.keys(),
      ...Object.keys(this.lastRunCache),
      ...Object.keys(this.completedRunCache),
    ])
    for (const name of known) {
      if (valid.has(name)) continue
      const proof = this.provenAt.get(name)
      // proven after this list read was issued → the list simply predates it
      if (proof !== undefined && proof >= token) continue
      this.markDeleted(name)
    }
    const next = new Map<string, number>()
    for (const name of valid) {
      const proof = this.provenAt.get(name)
      next.set(name, proof !== undefined && proof >= token ? proof : token)
    }
    for (const [name, proof] of this.provenAt) {
      if (!next.has(name) && proof >= token) next.set(name, proof)
    }
    this.provenAt = next
    this.pruneExpired()
    return true
  }

  /**
   * Record a successful existence proof for one name (a session detail read, an
   * accepted run start, an explicit create). This — and only this — clears a
   * deletion tombstone and starts the name's new incarnation usable again. The
   * incarnation cutoff stays in place, so records of the deleted incarnation
   * are still filtered.
   */
  proveSession(session: string): void {
    this.tombstones.delete(session)
    this.provenAt.set(session, this.sequence)
  }

  // -- deletion --------------------------------------------------------------

  /**
   * One name was deleted. Bumps its incarnation, tombstones it, drops every
   * cached projection for it, records the incarnation cutoff and supersedes all
   * outstanding session-list reads. `extraRunIds` lets the caller add run ids it
   * knows belong to the dead incarnation (live/queued rows).
   */
  deleteSession(session: string, extraRunIds?: Iterable<string>): void {
    this.markDeleted(session, extraRunIds)
    this.supersedeSessionLists()
  }

  private markDeleted(session: string, extraRunIds?: Iterable<string>): void {
    const incarnation = this.incarnationOf(session) + 1
    // Re-insert the incarnation too (delete-then-set, exactly like the
    // tombstone and cutoff below): a delete -> recreate -> delete-again name
    // must move to the back of the eviction order, or its incarnation entry is
    // evicted while the freshly re-inserted tombstone/cutoff survive — which
    // would disarm the stale-record filter once the tombstone ages out.
    this.incarnations.delete(session)
    this.incarnations.set(session, incarnation)
    // re-insert so Map order stays "least recently deleted first" for eviction
    this.tombstones.delete(session)
    this.tombstones.set(session, this.now())
    this.cutoffs.delete(session)
    this.provenAt.delete(session)
    this.issued.delete(session)

    const stale = new Set<string>()
    for (const id of this.snapshotRunIds.get(session) ?? []) stale.add(id)
    const last = this.lastRunCache[session]
    if (last) stale.add(last.run_id)
    const priorCompleted = this.completedRunCache[session]
    if (priorCompleted) stale.add(priorCompleted.run_id)
    for (const id of extraRunIds ?? []) {
      if (typeof id === 'string' && id) stale.add(id)
    }
    this.cutoffs.set(session, {
      incarnation,
      createdFloorSec: Math.floor(this.now() / 1000),
      staleRunIds: boundRunIds(stale, MAX_STALE_RUN_IDS),
      at: this.now(),
    })
    this.snapshotRunIds.delete(session)

    let changed = false
    if (session in this.lastRunCache) {
      const next = { ...this.lastRunCache }
      delete next[session]
      this.lastRunCache = next
      changed = true
    }
    if (session in this.completedRunCache) {
      const next = { ...this.completedRunCache }
      delete next[session]
      this.completedRunCache = next
      changed = true
    }
    this.evictBounded()
    if (changed) this.onChange()
  }

  // -- run reads -------------------------------------------------------------

  /**
   * Issue one run-record read. A scoped read records the session's CURRENT
   * incarnation so a reply that lands after a delete/recreate is rejected; it
   * deliberately does NOT clear deletion state — only an existence proof does.
   */
  beginRunRead(session?: string): number {
    this.pruneExpired()
    const token = ++this.sequence
    this.pending.set(token, {
      session: session ?? null,
      incarnation: session === undefined ? -1 : this.incarnationOf(session),
      deadline: this.now() + this.readTimeoutMs,
    })
    // A hung read must not grow the set without bound: drop the oldest slots.
    while (this.pending.size > this.maxPendingReads) {
      const oldest = this.pending.keys().next()
      if (oldest.done === true) break
      this.pending.delete(oldest.value)
    }
    return token
  }

  /** Issue the newest global (`GET /api/runs`) snapshot read. */
  beginGlobalRunRead(): number {
    const token = this.beginRunRead()
    this.latestGlobalToken = token
    return token
  }

  /** Settle one read; releases tombstones no outstanding read can reach. */
  finishRunRead(token: number): void {
    this.pending.delete(token)
    this.pruneExpired()
  }

  /**
   * Fold one newest-first global snapshot. Null when a newer global read
   * superseded this response — the caller must then change nothing. Records of
   * absent/deleted/unproven names are filtered out of `accepted`, so both the
   * run caches and the live/queue projection stay on current incarnations only.
   */
  acceptSnapshot(
    runs: readonly RunRecord[],
    token: number,
  ): { accepted: RunRecord[]; rejected: RunRecord[] } | null {
    if (token !== this.latestGlobalToken) return null
    const accepted: RunRecord[] = []
    const rejected: RunRecord[] = []
    const seen = new Set<string>()
    const completed = new Set<string>()
    const ids = new Map<string, string[]>()
    for (const run of runs) {
      const list = ids.get(run.session)
      if (list) {
        if (list.length < MAX_STALE_RUN_IDS) list.push(run.run_id)
      } else {
        ids.set(run.session, [run.run_id])
      }
      const newest = !seen.has(run.session)
      seen.add(run.session)
      const newestCompleted = run.status === 'completed' && !completed.has(run.session)
      if (newestCompleted) completed.add(run.session)
      const result = this.acceptRun(run, token, { newest, completed: newestCompleted })
      if (result.accepted) accepted.push(run)
      else rejected.push(run)
    }
    this.snapshotRunIds = ids
    return { accepted, rejected }
  }

  /**
   * Accept (and cache) one run record reply, or reject it with an explicit
   * reason. Every caller gates its associated mutations on `accepted`.
   */
  acceptRun(
    run: RunRecord,
    token: number,
    order: RunRecordOrderHints = {},
  ): RunRecordAcceptance {
    const gate = this.gate(run, token)
    if (gate !== 'ok') return rejection(gate)
    const issued = this.issued.get(run.session)
    if (issued === undefined || token > issued) this.issued.set(run.session, token)

    let recordedLast = false
    let recordedCompleted = false
    const prev = this.lastRunCache[run.session]
    if (shouldRecordRun(prev, run, token, order.newest === true)) {
      this.lastRunCache = {
        ...this.lastRunCache,
        [run.session]: {
          ...runRecordOrder(run, token),
          status: run.status,
          error: run.error,
          ...(typeof run.steering_dropped === 'number'
            ? { steering_dropped: run.steering_dropped }
            : {}),
          ...(run.route !== undefined ? { route: run.route } : {}),
          ...(run.route_reason !== undefined ? { route_reason: run.route_reason } : {}),
        },
      }
      recordedLast = true
    }
    if (run.status === 'completed') {
      const prior = this.completedRunCache[run.session]
      if (shouldRecordRun(prior, run, token, order.completed === true)) {
        const captured = this.workspaceByRunId.get(run.run_id)
        if (captured !== undefined) this.workspaceByRunId.delete(run.run_id)
        this.completedRunCache = {
          ...this.completedRunCache,
          [run.session]: {
            ...runRecordOrder(run, token),
            // A record discovered by the pool poll cannot know the workspace
            // link; keep what this tab captured, else a same-run prior value.
            workspace_id:
              captured ?? (prior?.run_id === run.run_id ? prior.workspace_id : null),
          },
        }
        recordedCompleted = true
      }
    } else if (isTerminalRun(run.status)) {
      // A terminal non-completed record can never become the undo target:
      // release the captured link so failed/cancelled submissions do not pin
      // their entries forever.
      this.workspaceByRunId.delete(run.run_id)
    }
    if (recordedLast || recordedCompleted) this.onChange()
    return { accepted: true, recordedLast, recordedCompleted, reason: 'ok' }
  }

  /**
   * A newly accepted run supersedes every cached or in-flight outcome before
   * it: the newest-run projection is dropped and older replies are locked out.
   * `issued` advances to a FRESH sequence value, so every read issued before
   * the submission (including one still in flight at the same token) is
   * strictly older and hits the gate's earlier-issued lockout below. Unlike
   * the old tracker this never touches deletion state.
   */
  supersedeRun(session: string): void {
    this.issued.set(session, ++this.sequence)
    if (!(session in this.lastRunCache)) return
    const next = { ...this.lastRunCache }
    delete next[session]
    this.lastRunCache = next
    this.onChange()
  }

  /** Remember the workspace link this tab submitted a run with. */
  captureWorkspace(runId: string, workspaceId: string | null): void {
    if (!runId) return
    this.workspaceByRunId.set(runId, workspaceId)
    // Bounded even when a run's record never arrives (backend lost mid-run):
    // the oldest captured link drops past the cap.
    while (this.workspaceByRunId.size > MAX_CAPTURED_WORKSPACES) {
      const oldest = this.workspaceByRunId.keys().next()
      if (oldest.done === true) break
      this.workspaceByRunId.delete(oldest.value)
    }
  }

  /** The one lifecycle gate behind `acceptRun`; `ok` means "may cache". */
  private gate(
    run: Pick<RunRecord, 'session' | 'run_id' | 'created' | 'finished'>,
    token: number,
  ): RunRecordRejection {
    const { session, run_id: runId, created } = run
    const read = this.pending.get(token)
    if (!read) return 'unknown-read'
    if (this.now() > read.deadline) {
      this.pending.delete(token)
      return 'expired-read'
    }
    const incarnation = this.incarnationOf(session)
    // A scoped read issued for a previous incarnation proves nothing now.
    if (read.session === session && read.incarnation !== incarnation) {
      return 'stale-incarnation'
    }
    const cutoff = this.cutoffs.get(session)
    if (this.tombstones.has(session)) {
      // Learn every retained id we can while the name is dead: they can never
      // belong to the incarnation that follows.
      if (cutoff && cutoff.incarnation === incarnation && !cutoff.staleRunIds.has(runId)) {
        if (cutoff.staleRunIds.size < MAX_STALE_RUN_IDS) cutoff.staleRunIds.add(runId)
      }
      return 'deleted'
    }
    if (cutoff && cutoff.incarnation === incarnation) {
      const createdSec = typeof created === 'number' && Number.isFinite(created) ? created : 0
      // Same-second is ambiguous (backend timestamps are whole seconds): a
      // dead-incarnation record created in the deletion second is
      // indistinguishable from a new-incarnation record by timestamp alone, so
      // the cutoff rejects it unless the run id is already known to belong to
      // the new incarnation (it is not in staleRunIds and was never seen
      // before this deletion — but we can't prove that here). Rejecting <= the
      // floor is the safe choice; the staleRunIds set catches known ids, and
      // genuine new-incarnation runs land at a later second.
      if (cutoff.staleRunIds.has(runId) || createdSec <= cutoff.createdFloorSec) {
        if (!cutoff.staleRunIds.has(runId) && cutoff.staleRunIds.size < MAX_STALE_RUN_IDS) {
          cutoff.staleRunIds.add(runId)
        }
        return 'stale-record'
      }
    }
    if (!this.isProven(session)) return 'unproven'
    const issued = this.issued.get(session)
    if (issued !== undefined && token < issued) {
      // An older-issued reply may only UPDATE the run the session already
      // shows, and only with a state at least as new as the projected one: a
      // newest-first snapshot can cache the run while it is still running, and
      // the finished record (authoritative usage/cost/identity and the terminal
      // fields) arrives on a read issued before that snapshot — often created
      // and finished within the SAME backend second, so an equal stamp must
      // reach the status-aware ordering below. Strictly older stamps, a
      // different run and an EMPTY cache stay refused (`supersedeRun` clears
      // the cache, so a pre-submission reply for the previous run must not
      // repopulate it). The per-cache `shouldRecordRun` rule then decides each
      // write: it takes running -> terminal on an equal stamp and refuses
      // terminal -> running.
      const prev = this.lastRunCache[session]
      if (prev === undefined || prev.run_id !== runId) return 'stale-order'
      const stamp = run.finished || run.created || 0
      const prevStamp = prev.finished || prev.created || 0
      if (stamp < prevStamp) return 'stale-order'
    }
    return 'ok'
  }

  // -- bounds ----------------------------------------------------------------

  /** Drop expired reads, then tombstones/cutoffs no live read can reach. */
  private pruneExpired(): void {
    const now = this.now()
    if (this.pending.size > 0) {
      for (const [token, read] of this.pending) {
        if (now > read.deadline) this.pending.delete(token)
      }
    }
    if (this.tombstones.size === 0 && this.cutoffs.size === 0) return
    // No read issued before `now - readTimeoutMs` can still be pending, so a
    // tombstone older than that is unconditionally releasable — independently
    // of whether some other request is hung.
    const horizon = now - this.readTimeoutMs
    let oldestPending = Number.POSITIVE_INFINITY
    for (const read of this.pending.values()) {
      oldestPending = Math.min(oldestPending, read.deadline - this.readTimeoutMs)
    }
    for (const [session, at] of this.tombstones) {
      if (at <= horizon || at < oldestPending) this.tombstones.delete(session)
    }
    this.evictBounded()
  }

  /** Hard caps, applied oldest-first (Map iteration order is insertion order). */
  private evictBounded(): void {
    // The tombstone layer may release a name before its cutoff (an existence
    // proof clears the tombstone but keeps filtering that incarnation's
    // records), so it is bounded on its own.
    while (this.tombstones.size > this.maxTombstones) {
      const oldest = this.tombstones.keys().next()
      if (oldest.done === true) break
      this.tombstones.delete(oldest.value)
    }
    // A cutoff and its incarnation are one eviction unit: while any cutoff
    // exists its incarnation entry must too, or the stale-record filter
    // (`cutoff.incarnation !== incarnationOf(name)`) skips silently and
    // imports a dead incarnation's run. Evicting them together (plus the
    // tombstone, if still present) releases the name's WHOLE deletion layer at
    // once — the "deleted" refusal, the stale-record filter and the scoped-read
    // incarnation check — and only for the oldest names past the cap, i.e.
    // exactly when the bound releases that state; the name then reads as a
    // normal session again. Tombstone keys are a subsequence of the cutoffs in
    // insertion order, so the layers cannot desync here.
    while (this.cutoffs.size > this.maxTombstones) {
      const oldest = this.cutoffs.keys().next()
      if (oldest.done === true) break
      this.cutoffs.delete(oldest.value)
      this.tombstones.delete(oldest.value)
      this.incarnations.delete(oldest.value)
    }
  }
}

function boundRunIds(ids: Iterable<string>, max: number): Set<string> {
  const bounded = new Set<string>()
  for (const id of ids) {
    if (bounded.size >= max) break
    bounded.add(id)
  }
  return bounded
}

// -- poll helpers shared with the shell ---------------------------------------

/**
 * Fetch and commit one session list. Resolves to the committed rows, or null
 * when a newer list read — or a deletion — superseded this response, in which
 * case the caller must commit nothing at all.
 */
export async function pollSessionList<T extends { name: string }>(
  ledger: RunRecordLedger,
  listSessions: () => Promise<T[]>,
): Promise<T[] | null> {
  const token = ledger.beginSessionList()
  const sessions = await listSessions()
  if (!ledger.commitSessionList(token, sessions.map((session) => session.name))) return null
  return sessions
}

/** One accepted global run snapshot, projected for the shell. */
export interface RunSnapshotResult {
  /** Records that passed the lifecycle gate (deleted/absent names filtered). */
  accepted: RunRecord[]
  /** Records rejected by the gate — never projected anywhere. */
  rejected: RunRecord[]
  /** Per-session FIFO projection of `accepted`. */
  views: Record<string, SessionQueueView>
  /** Next live-run map: adopted heads, patched statuses, dropped dead names. */
  live: Record<string, LiveRunState>
  /** True when `live` differs from the map that was passed in. */
  liveChanged: boolean
  /** Sessions whose live entry was adopted (the caller forgets their usage). */
  adopted: string[]
  /** Live runs that left the pool; the caller reads their terminal record. */
  unattended: Array<{ session: string; run_id: string }>
}

/**
 * One `GET /api/runs` poll: fetch, fold through the ledger (which filters
 * records of absent/deleted/unproven names), then project the queue views and
 * the next live-run map. Null when the fetch failed or a newer poll superseded
 * this response — the caller then changes nothing.
 */
export async function pollRunSnapshot(
  ledger: RunRecordLedger,
  listRuns: () => Promise<RunRecord[]>,
  current: Record<string, LiveRunState>,
): Promise<RunSnapshotResult | null> {
  const token = ledger.beginGlobalRunRead()
  try {
    let runs: RunRecord[]
    try {
      runs = await listRuns()
    } catch {
      // fail-soft: keep the last known state and retry on the next poll
      return null
    }
    const folded = ledger.acceptSnapshot(runs, token)
    if (folded === null) return null
    const views = sessionQueueViews(folded.accepted)
    const activeBySession = new Map<string, QueuedRunRow>()
    for (const [session, view] of Object.entries(views)) {
      if (view.current) activeBySession.set(session, view.current)
    }
    const live: Record<string, LiveRunState> = { ...current }
    let liveChanged = false
    const adopted: string[] = []
    const unattended: Array<{ session: string; run_id: string }> = []
    for (const [session, run] of Object.entries(current)) {
      const known = activeBySession.get(session)
      if (known && known.run_id === run.run_id) {
        if (known.status !== run.status) {
          live[session] = { ...run, status: known.status }
          liveChanged = true
        }
        continue
      }
      if (!ledger.isProven(session)) {
        // deleted (or never proven): drop it and never chase its terminal record
        delete live[session]
        liveChanged = true
        continue
      }
      unattended.push({ session, run_id: run.run_id })
    }
    for (const [session, row] of activeBySession) {
      if (!ledger.isProven(session)) continue
      const entry = live[session]
      if (!entry || entry.run_id !== row.run_id) {
        live[session] = { run_id: row.run_id, session, status: row.status }
        adopted.push(session)
        liveChanged = true
      }
    }
    return {
      accepted: folded.accepted,
      rejected: folded.rejected,
      views,
      live,
      liveChanged,
      adopted,
      unattended,
    }
  } finally {
    ledger.finishRunRead(token)
  }
}

/** True when a finished run postdates the operator's last open of the session. */
export function isRunUnread(finishedMs: number, lastSeenMs: number | null | undefined): boolean {
  if (!(finishedMs > 0)) return false
  const seen =
    typeof lastSeenMs === 'number' && Number.isFinite(lastSeenMs) && lastSeenMs > 0
      ? lastSeenMs
      : 0
  return finishedMs > seen
}

/**
 * Derive the one row state from state the shell already has. Precedence:
 * waiting > live > failed > unread > read. A live run hides an older failure
 * (the retry superseded it); the on-screen session is never "unread".
 */
export function deriveSessionStatus(input: SessionStatusInput = {}): SessionStatusView {
  const liveStatus = input.liveStatus ?? null
  if (liveStatus === 'waiting') return WAITING_VIEW
  if (liveStatus === 'queued' || liveStatus === 'running') return LIVE_VIEW

  const lastRun = input.lastRun ?? null
  const error =
    cleanError(input.error) || (lastRun?.status === 'failed' ? cleanError(lastRun.error) : '')
  if (lastRun?.status === 'failed' || error) return failedView(error)

  // Only a completed run is interesting enough to flag; a cancelled run is the
  // operator's own stop and a failed one already shows the failure state.
  if (!input.active && lastRun?.status === 'completed') {
    if (isRunUnread(runFinishedAtMs(lastRun), input.lastSeen)) return UNREAD_VIEW
  }
  return READ_VIEW
}

// -- lastSeen persistence --------------------------------------------------------

/** A browser `localStorage` if it exists and reading it does not throw. */
export function defaultSeenStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined') return null
    return window.localStorage ?? null
  } catch {
    return null
  }
}

function resolveStorage(options: LastSeenOptions): StorageLike | null {
  return options.storage === undefined ? defaultSeenStorage() : options.storage
}

/** Normalize a session id; null/undefined/empty all mean "no session". */
function normalizeSession(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const id = value.trim()
  if (!id) return null
  return id.slice(0, MAX_SESSION_ID_CHARS)
}

function emptyMap(): LastSeenMap {
  return Object.create(null) as LastSeenMap
}

/** Keep the newest `MAX_LAST_SEEN` stamps (deterministic tie-break by id). */
function boundSeen(map: LastSeenMap): LastSeenMap {
  const keys = Object.keys(map)
  if (keys.length <= MAX_LAST_SEEN) return map
  keys.sort((a, b) => {
    const delta = map[a] - map[b]
    if (delta !== 0) return delta
    return a < b ? -1 : a > b ? 1 : 0
  })
  const pruned = emptyMap()
  for (const key of keys.slice(keys.length - MAX_LAST_SEEN)) pruned[key] = map[key]
  return pruned
}

/** Parse a stored lastSeen blob tolerantly; unusable entries are dropped. */
export function parseLastSeen(raw: string | null): LastSeenMap {
  if (!raw) return emptyMap()
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return emptyMap()
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyMap()
  const map = emptyMap()
  for (const [session, value] of Object.entries(parsed as Record<string, unknown>)) {
    const id = normalizeSession(session)
    if (!id) continue
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue
    map[id] = Math.floor(value)
  }
  return boundSeen(map)
}

/** Load the map; blocked storage and corrupted JSON both yield an empty map. */
export function loadLastSeen(options: LastSeenOptions = {}): LastSeenMap {
  const storage = resolveStorage(options)
  if (!storage) return emptyMap()
  try {
    return parseLastSeen(storage.getItem(SESSION_SEEN_STORAGE_KEY))
  } catch {
    return emptyMap()
  }
}

/** Persist the map; quota errors and blocked storage are swallowed. */
export function saveLastSeen(map: LastSeenMap, options: LastSeenOptions = {}): void {
  const storage = resolveStorage(options)
  if (!storage) return
  try {
    if (Object.keys(map).length === 0) storage.removeItem(SESSION_SEEN_STORAGE_KEY)
    else storage.setItem(SESSION_SEEN_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // quota exceeded / blocked storage: the in-memory map still works
  }
}

/**
 * Mark one session read at `now` (epoch ms). Pure aside from the clock default
 * (`Date.now()`); returns a new map, bounded like the stored one.
 */
export function markSessionSeen(
  session: string | null | undefined,
  map: LastSeenMap,
  now: number = Date.now(),
): LastSeenMap {
  const id = normalizeSession(session)
  if (!id) return map
  const stamp =
    typeof now === 'number' && Number.isFinite(now) && now > 0 ? Math.floor(now) : Date.now()
  const next = emptyMap()
  for (const [key, value] of Object.entries(map ?? {})) next[key] = value
  next[id] = stamp
  return boundSeen(next)
}

/**
 * Drop stamps for sessions that no longer exist. Returns the same map instance
 * when nothing was removed, so callers can skip a write.
 */
export function pruneLastSeen(
  map: LastSeenMap,
  validSessions: Iterable<string>,
): LastSeenMap {
  const valid = new Set<string>()
  for (const session of validSessions) {
    const id = normalizeSession(session)
    if (id) valid.add(id)
  }
  let changed = false
  for (const key of Object.keys(map ?? {})) {
    if (!valid.has(key)) {
      changed = true
      break
    }
  }
  if (!changed) return map
  const next = emptyMap()
  for (const [key, value] of Object.entries(map)) {
    if (valid.has(key)) next[key] = value
  }
  return next
}
