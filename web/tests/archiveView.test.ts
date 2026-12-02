import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  archivedSessionCount,
  filterSessionsWithArchive,
  hiddenArchivedMatchCount,
  isArchived,
  partitionSessionsByArchive,
  rollbackArchivedSession,
  visibleSessions,
} from '../src/archivedView.ts'
import type { SessionInfo, Workspace } from '../src/types.ts'

function session(overrides: Partial<SessionInfo> & Pick<SessionInfo, 'name'>): SessionInfo {
  return {
    name: overrides.name,
    size: overrides.size ?? 1,
    mtime: overrides.mtime ?? 1,
    title: overrides.title,
    workspace_id: overrides.workspace_id,
    pinned: overrides.pinned,
    archived: overrides.archived,
  }
}

const workspaces: Workspace[] = [
  { id: 'ws-a', name: 'Alpha', path: '/a' },
  { id: 'ws-b', name: 'Beta', path: '/b' },
]

test('isArchived treats only true as archived', () => {
  assert.equal(isArchived({ archived: true }), true)
  assert.equal(isArchived({ archived: false }), false)
  assert.equal(isArchived({}), false)
  assert.equal(isArchived({ archived: undefined }), false)
})

test('partitionSessionsByArchive preserves input order in both buckets', () => {
  const input = [
    session({ name: 'a.jsonl', mtime: 4 }),
    session({ name: 'b.jsonl', mtime: 3, archived: true }),
    session({ name: 'c.jsonl', mtime: 2 }),
    session({ name: 'd.jsonl', mtime: 1, archived: true }),
  ]
  const out = partitionSessionsByArchive(input)
  assert.deepEqual(out.active.map((s) => s.name), ['a.jsonl', 'c.jsonl'])
  assert.deepEqual(out.archived.map((s) => s.name), ['b.jsonl', 'd.jsonl'])
  assert.notEqual(out.active, input)
})

test('archivedSessionCount returns honest count', () => {
  assert.equal(archivedSessionCount([]), 0)
  assert.equal(
    archivedSessionCount([
      session({ name: 'a.jsonl' }),
      session({ name: 'b.jsonl', archived: true }),
      session({ name: 'c.jsonl', archived: false }),
      session({ name: 'd.jsonl', archived: true }),
    ]),
    2,
  )
})

test('visibleSessions hides archived by default and preserves stable order', () => {
  const input = [
    session({ name: 'a.jsonl', archived: true }),
    session({ name: 'b.jsonl' }),
    session({ name: 'c.jsonl', archived: true }),
    session({ name: 'd.jsonl' }),
  ]
  assert.deepEqual(
    visibleSessions(input, { showArchived: false }).map((s) => s.name),
    ['b.jsonl', 'd.jsonl'],
  )
  assert.deepEqual(
    visibleSessions(input, { showArchived: true }).map((s) => s.name),
    ['a.jsonl', 'b.jsonl', 'c.jsonl', 'd.jsonl'],
  )
})

test('filterSessionsWithArchive applies filter to visible set when archived hidden', () => {
  const sessions = [
    session({ name: '1.jsonl', title: 'Alpha note', workspace_id: 'ws-a', mtime: 40 }),
    session({ name: '2.jsonl', title: 'Alpha archived', workspace_id: 'ws-a', mtime: 30, archived: true }),
    session({ name: '3.jsonl', title: 'Alpha other', workspace_id: 'ws-a', mtime: 20 }),
  ]
  const hidden = filterSessionsWithArchive(sessions, workspaces, 'alpha', { showArchived: false })
  assert.equal(hidden.active, true)
  assert.equal(hidden.showArchived, false)
  assert.equal(hidden.hiddenArchived, 1)
  assert.deepEqual(hidden.sessions.map((s) => s.name), ['1.jsonl', '3.jsonl'])
  assert.equal(hidden.total, 2)

  const shown = filterSessionsWithArchive(sessions, workspaces, 'alpha', { showArchived: true })
  assert.equal(shown.showArchived, true)
  assert.equal(shown.hiddenArchived, 0)
  assert.deepEqual(shown.sessions.map((s) => s.name), ['1.jsonl', '2.jsonl', '3.jsonl'])
  assert.equal(shown.total, 3)
})

test('filterSessionsWithArchive keeps matching archived hidden unless toggle is on', () => {
  const sessions = [
    session({ name: '1.jsonl', title: 'Needle', archived: true }),
    session({ name: '2.jsonl', title: 'Needle visible' }),
  ]
  const hidden = filterSessionsWithArchive(sessions, workspaces, 'needle', { showArchived: false })
  assert.deepEqual(hidden.sessions.map((s) => s.name), ['2.jsonl'])
  const shown = filterSessionsWithArchive(sessions, workspaces, 'needle', { showArchived: true })
  assert.deepEqual(shown.sessions.map((s) => s.name), ['1.jsonl', '2.jsonl'])
})

test('filterSessionsWithArchive preserves stable order and empty query behavior', () => {
  const sessions = [
    session({ name: 'a.jsonl', title: 'A', archived: true, mtime: 4 }),
    session({ name: 'b.jsonl', title: 'B', mtime: 3 }),
    session({ name: 'c.jsonl', title: 'C', archived: true, mtime: 2 }),
  ]
  const out = filterSessionsWithArchive(sessions, workspaces, '', { showArchived: true })
  assert.equal(out.active, false)
  assert.deepEqual(out.sessions.map((s) => s.name), ['a.jsonl', 'b.jsonl', 'c.jsonl'])
})

test('filterSessionsWithArchive reports hidden archived count when all are archived', () => {
  const sessions = [
    session({ name: 'a.jsonl', archived: true }),
    session({ name: 'b.jsonl', archived: true }),
  ]
  const out = filterSessionsWithArchive(sessions, workspaces, '', { showArchived: false })
  assert.deepEqual(out.sessions, [])
  assert.equal(out.hiddenArchived, 2)
  assert.equal(out.total, 0)
})

test('rollbackArchivedSession restores only an unchanged optimistic write', () => {
  const rows = [
    session({ name: 'a.jsonl', archived: true }),
    session({ name: 'b.jsonl', archived: false }),
  ]
  const restored = rollbackArchivedSession(rows, 'a.jsonl', true, false)
  assert.equal(restored[0].archived, false)
  assert.equal(restored[1].archived, false)

  // A newer toggle wins.
  const newer = [session({ name: 'a.jsonl', archived: false })]
  assert.equal(rollbackArchivedSession(newer, 'a.jsonl', true, false)[0].archived, false)

  // Missing row stays as-is.
  assert.deepEqual(rollbackArchivedSession([], 'a.jsonl', true, false), [])
})

test('rollbackArchivedSession leaves unrelated rows untouched', () => {
  const rows = [
    session({ name: 'a.jsonl', archived: true }),
    session({ name: 'b.jsonl', archived: true }),
  ]
  const out = rollbackArchivedSession(rows, 'z.jsonl', true, false)
  assert.equal(out[0], rows[0])
  assert.equal(out[1], rows[1])
})

test('hiddenArchivedMatchCount returns 0 when archived are shown', () => {
  const sessions = [
    { name: 'a.jsonl', title: 'Deploy alpha', archived: true },
    { name: 'b.jsonl', title: 'Deploy beta' },
  ] as any
  assert.equal(hiddenArchivedMatchCount(sessions, [], 'deploy', { showArchived: true }), 0)
})

test('hiddenArchivedMatchCount returns 0 for an empty or whitespace query', () => {
  const sessions = [
    { name: 'a.jsonl', title: 'Deploy alpha', archived: true },
  ] as any
  assert.equal(hiddenArchivedMatchCount(sessions, [], '', { showArchived: false }), 0)
  assert.equal(hiddenArchivedMatchCount(sessions, [], '   ', { showArchived: false }), 0)
})

test('hiddenArchivedMatchCount counts only hidden archived sessions matching the query', () => {
  const sessions = [
    { name: 'a.jsonl', title: 'Deploy alpha', archived: true },
    { name: 'b.jsonl', title: 'Deploy beta', archived: true },
    { name: 'c.jsonl', title: 'Deploy gamma' },
    { name: 'd.jsonl', title: 'Other', archived: true },
  ] as any
  assert.equal(hiddenArchivedMatchCount(sessions, [], 'deploy', { showArchived: false }), 2)
})

test('hiddenArchivedMatchCount returns 0 when no hidden archived session matches', () => {
  const sessions = [
    { name: 'a.jsonl', title: 'Deploy alpha', archived: true },
    { name: 'b.jsonl', title: 'Visible beta' },
  ] as any
  assert.equal(hiddenArchivedMatchCount(sessions, [], 'missing', { showArchived: false }), 0)
  assert.equal(hiddenArchivedMatchCount(sessions, [], 'visible', { showArchived: false }), 0)
})

test('hiddenArchivedMatchCount uses the same matching semantics as session filter', () => {
  const workspaces = [{ id: 'w1', name: 'Backend' }] as any
  const sessions = [
    { name: 'session-alpha.jsonl', title: 'Something else', archived: true, workspace_id: 'w1' },
    { name: 'stem-match.jsonl', title: 'Nope', archived: true },
    { name: 'other.jsonl', title: 'Nope', archived: true },
  ] as any
  assert.equal(hiddenArchivedMatchCount(sessions, workspaces, 'backend', { showArchived: false }), 1)
  assert.equal(hiddenArchivedMatchCount(sessions, workspaces, 'stem-match', { showArchived: false }), 1)
})
