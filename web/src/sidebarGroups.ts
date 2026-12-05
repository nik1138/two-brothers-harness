import { sortSessionsPinnedFirst } from './sessionSort'
import type { SessionInfo, Workspace } from './types'
import { orderedWorkspaces } from './workspaceOrder'

/** One workspace bucket in the sidebar session list. */
export interface DisplayGroup {
  key: string
  label: string
  unassigned: boolean
  items: SessionInfo[]
}

/**
 * Build the sidebar session groups for the current workspace filter.
 *
 * - `workspaceFilter !== 'all'`: a single unlabeled group for that filter,
 *   preserving the incoming session order (pinned sort is not applied here,
 *   matching the filtered-workspace view).
 * - `workspaceFilter === 'all'`: groups in persisted workspace order. Every
 *   registered workspace gets a group, even when empty, so rename/reorder stay
 *   reachable and the visible order matches the real order. Sessions whose
 *   `workspace_id` is not in the registered list go to an "Unknown workspace"
 *   group (one per unknown id, in first-seen session order). Sessions with no
 *   workspace go to "Unassigned" last, only when present.
 *
 * Within each 'all'-view group, items are sorted pinned-first while preserving
 * relative order inside the pinned and unpinned buckets
 * (`sortSessionsPinnedFirst`). This is the pinned-sort boundary: grouping owns
 * the per-group sort so callers get display-ready groups.
 */
export function buildSidebarGroups(
  sessions: readonly SessionInfo[],
  workspaces: readonly Workspace[],
  workspaceFilter: string,
): DisplayGroup[] {
  if (workspaceFilter !== 'all') {
    return [{ key: workspaceFilter, label: '', unassigned: false, items: sessions.slice() }]
  }

  const sessionsByKey = new Map<string, SessionInfo[]>()
  for (const s of sessions) {
    const key = s.workspace_id ?? ''
    const list = sessionsByKey.get(key)
    if (list) list.push(s)
    else sessionsByKey.set(key, [s])
  }

  const out: DisplayGroup[] = []
  for (const workspace of orderedWorkspaces(workspaces)) {
    out.push({
      key: workspace.id,
      label: workspace.name,
      unassigned: false,
      items: sortSessionsPinnedFirst(sessionsByKey.get(workspace.id) ?? []),
    })
    sessionsByKey.delete(workspace.id)
  }

  for (const [key, items] of sessionsByKey) {
    if (!key) continue
    out.push({ key, label: 'Unknown workspace', unassigned: false, items: sortSessionsPinnedFirst(items) })
  }

  const unassigned = sessionsByKey.get('')
  if (unassigned?.length) {
    out.push({ key: '', label: 'Unassigned', unassigned: true, items: sortSessionsPinnedFirst(unassigned) })
  }

  return out
}
