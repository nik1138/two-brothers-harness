import { filterSessions } from './sessionFilter'
import type { SessionFilterResult } from './sessionFilter'
import type { SessionInfo, Workspace } from './types'

/** True only for sessions explicitly marked archived; absent/false = active. */
export function isArchived(session: Pick<SessionInfo, 'archived'>): boolean {
  return session.archived === true
}

/** Split sessions into visible (active) and archived, preserving input order. */
export function partitionSessionsByArchive(sessions: readonly SessionInfo[]): {
  active: SessionInfo[]
  archived: SessionInfo[]
} {
  const active: SessionInfo[] = []
  const archived: SessionInfo[] = []
  for (const session of sessions) {
    if (isArchived(session)) archived.push(session)
    else active.push(session)
  }
  return { active, archived }
}

/** Count archived sessions, preserving the honest total for the toggle label. */
export function archivedSessionCount(sessions: readonly SessionInfo[]): number {
  let count = 0
  for (const session of sessions) {
    if (isArchived(session)) count += 1
  }
  return count
}

export interface ArchiveVisibilityOptions {
  /** When false (default), archived sessions are hidden from the sidebar. */
  showArchived: boolean
}

/**
 * Apply archive visibility to a session list, preserving order.
 * Archived rows stay hidden unless `showArchived` is true.
 */
export function visibleSessions(
  sessions: readonly SessionInfo[],
  options: ArchiveVisibilityOptions,
): SessionInfo[] {
  if (options.showArchived) return sessions.slice()
  return sessions.filter((session) => !isArchived(session))
}

export interface ArchivedFilterResult extends SessionFilterResult {
  /** Archived sessions hidden by the archive toggle (before filter visibility). */
  hiddenArchived: number
  /** Whether archived rows are currently shown. */
  showArchived: boolean
}

/**
 * Filter sessions for the sidebar with archive visibility applied.
 *
 * Interplay choice: filtering applies to the visible set. Matching archived rows
 * stay hidden unless the "Show archived" toggle is on, so the toggle is the
 * explicit reveal for archived content. Counts exclude archived sessions unless
 * shown.
 */
export function filterSessionsWithArchive(
  sessions: SessionInfo[],
  workspaces: Workspace[],
  query: string,
  options: ArchiveVisibilityOptions,
): ArchivedFilterResult {
  const hiddenArchived = options.showArchived ? 0 : archivedSessionCount(sessions)
  const visible = visibleSessions(sessions, options)
  const filtered = filterSessions(visible, workspaces, query)
  return {
    ...filtered,
    hiddenArchived,
    showArchived: options.showArchived,
  }
}

/** Count archived sessions hidden by the toggle that match the sidebar query. */
export function hiddenArchivedMatchCount(
  sessions: SessionInfo[],
  workspaces: Workspace[],
  query: string,
  options: ArchiveVisibilityOptions,
): number {
  if (options.showArchived) return 0
  const trimmed = query.trim()
  if (!trimmed) return 0
  const archived = sessions.filter(isArchived)
  if (archived.length === 0) return 0
  return filterSessions(archived, workspaces, trimmed).sessions.length
}

/**
 * Undo one optimistic archive write after a failed request, but only while the
 * row still carries that optimistic value. A newer toggle or refresh wins.
 */
export function rollbackArchivedSession(
  sessions: readonly SessionInfo[],
  name: string,
  optimistic: boolean,
  before: boolean,
): SessionInfo[] {
  return sessions.map((session) =>
    session.name === name && isArchived(session) === optimistic
      ? { ...session, archived: before }
      : session,
  )
}
