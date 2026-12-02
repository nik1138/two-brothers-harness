/**
 * Queue visibility projection (pure).
 *
 * The backend `RunManager` stays truthful about its per-session FIFO: one run
 * is `running` (or parked `waiting` on an operator approval) and every further
 * submission for that session stays `queued` until the one before it finishes.
 * `GET /api/runs` exposes those records (newest first); this module restores
 * submission order, drops everything that is not live and assigns 1-based FIFO
 * positions so the shell can render the queue without inventing anything.
 *
 * Rules:
 * - only `queued` / `running` / `waiting` records are part of a queue;
 * - the first active run of a session is its current run (position 1), the
 *   rest wait behind it (positions 2, 3, ...);
 * - when every active record of a session carries the backend's additive
 *   `queue_position` (newer backend), that live FIFO order wins — a promoted
 *   run reports 2 and is shown as the first waiter; a session with any missing
 *   or invalid position keeps the submission-order fallback (older backend);
 * - a missing / malformed / unknown record produces no row, so an older
 *   backend that returns no active records simply shows no dock;
 * - rows never cross sessions: grouping is always by the record's own session.
 *
 * No DOM or Vue dependency: the projection is unit-tested directly.
 */

import type { RunStatus } from './types'

/** Statuses that mean the run is still part of its session's live queue. */
export const ACTIVE_RUN_STATUSES: readonly RunStatus[] = ['queued', 'running', 'waiting']

/** Queue-dock rows rendered before the honest "+N more" tail. */
export const QUEUE_DOCK_MAX_ROWS = 5

/** Longest single-line task preview in a dock row, in code points (ellipsis included). */
export const QUEUE_TASK_PREVIEW_CHARS = 120

/** One active run as the queue UI shows it. */
export interface QueuedRunRow {
  /** Run id — the stable key for a row (stop/list reconciliation). */
  run_id: string
  /** Session the run belongs to (the backend filters by it, we group by it). */
  session: string
  /** Bounded single-line task preview; never HTML (Vue interpolates as text). */
  task: string
  status: RunStatus
  /** Submission time from the run record, epoch seconds (0 when unknown). */
  created: number
  /** 1-based FIFO position in the session's active queue (1 = the current run). */
  position: number
}

/** Active runs of one session, projected for the composer's queue dock. */
export interface SessionQueueView {
  /** Every active run of the session, FIFO (position 1 = current). */
  rows: QueuedRunRow[]
  /** The run the session is on right now (or the head queued run, if no worker). */
  current: QueuedRunRow | null
  /** Rows behind `current`, FIFO, bounded to {@link QUEUE_DOCK_MAX_ROWS}. */
  waiting: QueuedRunRow[]
  /** Waiting runs beyond the bound (0 when everything fits). */
  hidden: number
  /** Total runs queued behind `current` (`waiting.length + hidden`). */
  queuedCount: number
}

/** Empty projection; shared read-only fallback, never mutated. */
export const EMPTY_QUEUE_VIEW: SessionQueueView = {
  rows: [],
  current: null,
  waiting: [],
  hidden: 0,
  queuedCount: 0,
}

/** Tolerant guard: a run is part of a live queue only in an active status. */
export function isActiveRunStatus(status: unknown): status is RunStatus {
  return (
    status === 'queued' || status === 'running' || status === 'waiting'
  )
}

/**
 * Collapse arbitrary task text into one bounded line: control characters and
 * whitespace runs become single spaces, and an over-long string is clipped on
 * a code-point boundary with a trailing ellipsis.
 */
export function taskPreview(
  task: unknown,
  max: number = QUEUE_TASK_PREVIEW_CHARS,
): string {
  if (typeof task !== 'string') return ''
  const collapsed = task
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (collapsed.length === 0) return ''
  const limit =
    Number.isFinite(max) && max > 0 ? Math.floor(max) : QUEUE_TASK_PREVIEW_CHARS
  const chars = Array.from(collapsed)
  if (chars.length <= limit) return collapsed
  return `${chars.slice(0, Math.max(0, limit - 1)).join('')}…`
}

/** A well-formed active run record, normalized; null for anything else. */
interface ActiveRecord {
  run_id: string
  session: string
  task: string
  status: RunStatus
  created: number
  /** Additive backend live-queue position; null when absent/invalid. */
  queue_position: number | null
}

/**
 * Parse the additive `queue_position` field: only a positive integer is a real
 * position. Older backends omit the field (null), and a queued record that is
 * already starting is omitted too, so the caller must fall back per session.
 */
function queuePositionOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

function activeRecord(value: unknown): ActiveRecord | null {
  if (value === null || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const runId = typeof record.run_id === 'string' ? record.run_id.trim() : ''
  const session = typeof record.session === 'string' ? record.session.trim() : ''
  if (runId.length === 0 || session.length === 0) return null
  if (!isActiveRunStatus(record.status)) return null
  const created =
    typeof record.created === 'number' && Number.isFinite(record.created)
      ? record.created
      : 0
  return {
    run_id: runId,
    session,
    task: typeof record.task === 'string' ? record.task : '',
    status: record.status,
    created,
    queue_position: queuePositionOf(record.queue_position),
  }
}

/**
 * One active run plus its additive backend queue position (null = unknown).
 * Kept internal: the exported row carries the resolved `position` only.
 */
interface ParsedActiveRow {
  row: QueuedRunRow
  queuePosition: number | null
}

/**
 * Apply the additive backend order per session, preserving the submission-order
 * fallback everywhere else.
 *
 * A session's rows are reordered only when EVERY one of its active rows reports
 * a valid `queue_position` (the backend's live FIFO, which reflects a promoted
 * run). Rows are written back into the slots their session already occupied, so
 * another session's rows never move relative to each other. A session with any
 * missing/invalid position keeps the rest of the projection's behavior: the
 * existing submission-order fallback. Final 1-based positions are recomputed on
 * the resulting list.
 */
function orderActiveRows(parsed: readonly ParsedActiveRow[]): QueuedRunRow[] {
  const slotsBySession = new Map<string, number[]>()
  parsed.forEach((entry, index) => {
    const slots = slotsBySession.get(entry.row.session)
    if (slots) slots.push(index)
    else slotsBySession.set(entry.row.session, [index])
  })
  const ordered = parsed.map((entry) => entry.row)
  for (const slots of slotsBySession.values()) {
    const entries = slots.map((slot) => parsed[slot]!)
    if (!entries.every((entry) => entry.queuePosition !== null)) continue
    const sorted = [...entries].sort(
      (left, right) => (left.queuePosition as number) - (right.queuePosition as number),
    )
    slots.forEach((slot, offset) => {
      ordered[slot] = sorted[offset]!.row
    })
  }
  return ordered.map((row, index) => ({ ...row, position: index + 1 }))
}

/**
 * Active runs from one backend list, with positions assigned. `runs` must be
 * the `GET /api/runs` array (documented newest first); walking it backwards
 * restores the server's submission order even when several runs share a
 * `created` second. When an active record carries the additive
 * `queue_position` (newer backends), each session's rows follow that live FIFO
 * order instead — a promoted run reports 2 and therefore becomes the first
 * waiter. A session with any missing/invalid position keeps submission order,
 * so an older backend's projection is unchanged. Duplicate run ids keep the
 * first (oldest) occurrence; terminal and malformed records are dropped.
 */
export function activeQueueRows(
  runs: readonly unknown[],
  session?: string,
): QueuedRunRow[] {
  if (!Array.isArray(runs) || runs.length === 0) return []
  const parsed: ParsedActiveRow[] = []
  const seen = new Set<string>()
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const record = activeRecord(runs[index])
    if (record === null) continue
    if (session !== undefined && record.session !== session) continue
    if (seen.has(record.run_id)) continue
    seen.add(record.run_id)
    parsed.push({
      row: {
        run_id: record.run_id,
        session: record.session,
        task: taskPreview(record.task),
        status: record.status,
        created: record.created,
        position: parsed.length + 1,
      },
      queuePosition: record.queue_position,
    })
  }
  return orderActiveRows(parsed)
}

/**
 * Project one session's FIFO rows (position 1 = current) into the bounded
 * dock view. Recomputes positions, so it is also the rebuild step after an
 * optimistic insert/remove. An empty list yields {@link EMPTY_QUEUE_VIEW}.
 */
export function queueViewForRows(rows: readonly QueuedRunRow[]): SessionQueueView {
  if (!Array.isArray(rows) || rows.length === 0) return EMPTY_QUEUE_VIEW
  const ordered = rows.map((row, index) => ({ ...row, position: index + 1 }))
  const waiting = ordered.slice(1, 1 + QUEUE_DOCK_MAX_ROWS)
  const queuedCount = ordered.length - 1
  return {
    rows: ordered,
    current: ordered[0],
    waiting,
    hidden: queuedCount - waiting.length,
    queuedCount,
  }
}

/**
 * Group a backend run list into per-session queue views. Only sessions with at
 * least one active run get an entry — no active records means no dock.
 */
export function sessionQueueViews(
  runs: readonly unknown[],
): Record<string, SessionQueueView> {
  const grouped = new Map<string, QueuedRunRow[]>()
  for (const row of activeQueueRows(runs)) {
    const list = grouped.get(row.session)
    if (list) list.push(row)
    else grouped.set(row.session, [row])
  }
  // Object.fromEntries creates own data properties, so a pathological session
  // name (e.g. "__proto__") can never mutate the result's prototype.
  return Object.fromEntries(
    [...grouped].map(([session, rows]) => [session, queueViewForRows(rows)]),
  ) as Record<string, SessionQueueView>
}

/** One run a surface knows was just accepted by the backend (optimistic row). */
export interface QueuedRunInput {
  run_id: string
  session: string
  task?: unknown
  status?: unknown
  created?: unknown
}

/**
 * Add one accepted run to the projection. This is only for a submission the
 * server already confirmed (HTTP 202) behind a live run; the next pool poll
 * replaces the whole projection with the authoritative snapshot. Idempotent by
 * `run_id` (a poll may already have delivered it) and never mutates `views`.
 */
export function withQueuedRun(
  views: Record<string, SessionQueueView>,
  input: QueuedRunInput,
): Record<string, SessionQueueView> {
  const record = activeRecord({
    run_id: input.run_id,
    session: input.session,
    task: input.task,
    status: input.status ?? 'queued',
    created: input.created,
  })
  if (record === null) return views
  for (const view of Object.values(views)) {
    if (view.rows.some((row) => row.run_id === record.run_id)) return views
  }
  const existing = views[record.session]
  const rows = existing ? [...existing.rows] : []
  rows.push({
    run_id: record.run_id,
    session: record.session,
    task: taskPreview(record.task),
    status: record.status,
    created: record.created,
    position: rows.length + 1,
  })
  return { ...views, [record.session]: queueViewForRows(rows) }
}

/**
 * Drop one run from the projection (a confirmed cancel). Removes the session
 * entry when nothing is left, repositions the rest and is idempotent; `views`
 * is never mutated and an unchanged projection is returned by reference.
 */
export function withoutRun(
  views: Record<string, SessionQueueView>,
  runId: string,
): Record<string, SessionQueueView> {
  if (typeof runId !== 'string' || runId.length === 0) return views
  let changed = false
  const next: Record<string, SessionQueueView> = {}
  for (const [session, view] of Object.entries(views)) {
    const rows = view.rows.filter((row) => row.run_id !== runId)
    if (rows.length === view.rows.length) {
      next[session] = view
      continue
    }
    changed = true
    if (rows.length > 0) next[session] = queueViewForRows(rows)
  }
  return changed ? next : views
}

/**
 * Notice shown after the backend accepted a "Run next" promotion. The promoted
 * task is first in ITS session's waiting queue and starts next once that
 * session's current run finishes — this is a reorder, never a cancellation or
 * a pre-emption of the running run. It deliberately names no position: the
 * dock re-renders from the backend's live order, so a printed row number could
 * go stale as soon as the refresh lands.
 */
export function queueNextNotice(): string {
  return "Queued task moved to the front of this session's queue — it starts next."
}

/**
 * Bounded, honest notice for a failed "Run next" request (the same failure
 * pattern as the queued-force action): transport, unknown run and conflict each
 * get their own sentence, and the backend's detail wins for a 409 so "already
 * starting" / "run is completed" reaches the operator verbatim.
 */
export function queueNextFailureNotice(
  input: { status?: number; detail?: string } | null | undefined,
): string {
  const status = typeof input?.status === 'number' ? input.status : 0
  const detail = typeof input?.detail === 'string' ? input.detail.trim() : ''
  if (status === 0) return 'The backend is unreachable — the queued task was not moved.'
  if (status === 404) {
    return 'That queued task is no longer known — it may have already run or been removed.'
  }
  if (status === 409) return detail || 'That queued task cannot be moved next right now.'
  return detail || `Could not move the queued task (HTTP ${status}).`
}
