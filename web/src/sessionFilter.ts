import { sessionTitle } from './chat'
import type { SessionInfo, Workspace } from './types'

export interface SessionFilterResult {
  /** Sessions that matched the query, preserving the input order. */
  sessions: SessionInfo[]
  /** Total sessions considered before filtering. */
  total: number
  /** Trimmed query that was applied. */
  query: string
  /** True when a non-empty query narrowed the list. */
  active: boolean
}

/** File-name stem used as a stable session identifier in the sidebar. */
export function sessionStem(name: string): string {
  return name.replace(/\.jsonl$/i, '')
}

/** Effective human title shown in the sidebar. */
export function effectiveSessionTitle(session: SessionInfo): string {
  const title = session.title?.trim()
  if (title) return title
  return sessionTitle(session.name)
}

/**
 * Case-insensitive substring filter over session title, workspace name, and
 * session stem. Trims the query; an empty query returns every session.
 */
export function filterSessions(
  sessions: SessionInfo[],
  workspaces: Workspace[],
  query: string,
): SessionFilterResult {
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const total = sessions.length
  if (!normalizedQuery) {
    return { sessions: sessions.slice(), total, query: '', active: false }
  }

  const workspaceNameById = new Map<string, string>()
  for (const workspace of workspaces) {
    workspaceNameById.set(workspace.id, workspace.name.toLocaleLowerCase())
  }

  const matched = sessions.filter((session) => {
    const title = effectiveSessionTitle(session).toLocaleLowerCase()
    if (title.includes(normalizedQuery)) return true
    const stem = sessionStem(session.name).toLocaleLowerCase()
    if (stem.includes(normalizedQuery)) return true
    const workspaceId = session.workspace_id
    if (workspaceId) {
      const workspaceName = workspaceNameById.get(workspaceId)
      if (workspaceName?.includes(normalizedQuery)) return true
    }
    return false
  })

  return { sessions: matched, total, query: query.trim(), active: true }
}
