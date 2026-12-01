import type { SessionInfo } from './types'

/**
 * Sort sessions with pinned rows first, preserving relative order within the
 * pinned and unpinned groups. The backend returns sessions in mtime-descending
 * order; this keeps that order intact inside each group so the sort is stable
 * and does not disturb unrelated rows.
 */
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
