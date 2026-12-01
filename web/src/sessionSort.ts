import type { SessionInfo } from './types'

/**
 * Sort sessions with pinned rows first, preserving relative order within the
 * pinned and unpinned groups. The backend returns sessions in mtime-descending
 * order; this keeps that order intact inside each group so the sort is stable
 * and does not disturb unrelated rows.
 */
/**
 * Undo one optimistic pin write after a failed request, but only while the row
 * still carries that optimistic value. A newer toggle (or a refreshed list)
 * wins: this never clobbers state the user changed after the failed request.
 */
export function rollbackPinnedSession(
  sessions: readonly SessionInfo[],
  name: string,
  optimistic: boolean,
  before: boolean,
): SessionInfo[] {
  return sessions.map((session) =>
    session.name === name && (session.pinned === true) === optimistic
      ? { ...session, pinned: before }
      : session,
  )
}

export function sortSessionsPinnedFirst(sessions: readonly SessionInfo[]): SessionInfo[] {
  const pinned: SessionInfo[] = []
  const unpinned: SessionInfo[] = []
  for (const session of sessions) {
    if (session.pinned === true) pinned.push(session)
    else unpinned.push(session)
  }
  if (pinned.length === 0) return sessions.slice()
  return pinned.concat(unpinned)
}
