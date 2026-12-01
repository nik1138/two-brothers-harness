// Focused tests for session pinning UI helpers — run directly:
//   node --import ./tests/register-ts.mjs --test tests/sessionPin.test.ts
// Covers the pure pinned-first sort contract and filter interplay. Component
// wiring is covered by the web build/typecheck and browser E2E.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { filterSessions } from '../src/sessionFilter.ts'
import { rollbackPinnedSession, sortSessionsPinnedFirst } from '../src/sessionSort.ts'
import type { SessionInfo, Workspace } from '../src/types.ts'

function session(overrides: Partial<SessionInfo> & Pick<SessionInfo, 'name'>): SessionInfo {
  return {
    name: overrides.name,
    size: overrides.size ?? 1,
    mtime: overrides.mtime ?? 1,
    title: overrides.title,
    workspace_id: overrides.workspace_id,
    pinned: overrides.pinned,
  }
}

test('sortSessionsPinnedFirst puts pinned rows first and preserves relative order', () => {
  const input = [
    session({ name: 'a.jsonl', pinned: false, mtime: 40 }),
    session({ name: 'b.jsonl', pinned: true, mtime: 30 }),
    session({ name: 'c.jsonl', pinned: false, mtime: 20 }),
    session({ name: 'd.jsonl', pinned: true, mtime: 10 }),
  ]
  const out = sortSessionsPinnedFirst(input)
  assert.deepEqual(out.map((s) => s.name), ['b.jsonl', 'd.jsonl', 'a.jsonl', 'c.jsonl'])
  // Stable within groups: pinned kept their original relative order, unpinned too.
  assert.deepEqual(
    sortSessionsPinnedFirst(input).filter((s) => s.pinned === true).map((s) => s.name),
    ['b.jsonl', 'd.jsonl'],
  )
  assert.deepEqual(
    sortSessionsPinnedFirst(input).filter((s) => s.pinned !== true).map((s) => s.name),
    ['a.jsonl', 'c.jsonl'],
  )
})

test('sortSessionsPinnedFirst preserves unpinned order when nothing is pinned', () => {
  const input = [
    session({ name: 'a.jsonl', mtime: 3 }),
    session({ name: 'b.jsonl', mtime: 2 }),
    session({ name: 'c.jsonl', mtime: 1 }),
  ]
  const out = sortSessionsPinnedFirst(input)
  assert.deepEqual(out.map((s) => s.name), ['a.jsonl', 'b.jsonl', 'c.jsonl'])
  assert.notEqual(out, input)
  assert.deepEqual(input.map((s) => s.name), ['a.jsonl', 'b.jsonl', 'c.jsonl'])
})

test('sortSessionsPinnedFirst returns empty array for empty list', () => {
  const out = sortSessionsPinnedFirst([])
  assert.deepEqual(out, [])
})

test('sortSessionsPinnedFirst treats only true as pinned', () => {
  const input = [
    session({ name: 'a.jsonl', pinned: undefined }),
    session({ name: 'b.jsonl', pinned: false }),
    session({ name: 'c.jsonl', pinned: true }),
  ]
  assert.deepEqual(sortSessionsPinnedFirst(input).map((s) => s.name), ['c.jsonl', 'a.jsonl', 'b.jsonl'])
})

test('filter interplay: filter preserves matches and pinned-first sort applies within results', () => {
  const workspaces: Workspace[] = [
    { id: 'ws-a', name: 'Alpha', path: '/a' },
    { id: 'ws-b', name: 'Beta', path: '/b' },
  ]
  const sessions: SessionInfo[] = [
    session({ name: '20260101-a.jsonl', title: 'Alpha note', workspace_id: 'ws-a', mtime: 40 }),
    session({ name: '20260102-b.jsonl', title: 'Alpha pinned', workspace_id: 'ws-a', mtime: 30, pinned: true }),
    session({ name: '20260103-c.jsonl', title: 'Alpha other', workspace_id: 'ws-a', mtime: 20 }),
    session({ name: '20260104-d.jsonl', title: 'Beta only', workspace_id: 'ws-b', mtime: 10 }),
  ]
  const filtered = filterSessions(sessions, workspaces, 'alpha')
  assert.equal(filtered.active, true)
  assert.deepEqual(filtered.sessions.map((s) => s.name), [
    '20260101-a.jsonl',
    '20260102-b.jsonl',
    '20260103-c.jsonl',
  ])
  const sorted = sortSessionsPinnedFirst(filtered.sessions)
  assert.deepEqual(sorted.map((s) => s.name), [
    '20260102-b.jsonl',
    '20260101-a.jsonl',
    '20260103-c.jsonl',
  ])
  // Unpinned matches keep their filtered relative order.
  assert.deepEqual(sorted.filter((s) => s.pinned !== true).map((s) => s.name), [
    '20260101-a.jsonl',
    '20260103-c.jsonl',
  ])
})

test('rollbackPinnedSession restores only an unchanged optimistic write', () => {
  const rows = [
    session({ name: 'a.jsonl', pinned: true }),
    session({ name: 'b.jsonl', pinned: false }),
  ]
  const restored = rollbackPinnedSession(rows, 'a.jsonl', true, false)
  assert.equal(restored[0].pinned, false)
  assert.equal(restored[1].pinned, false)

  // A newer toggle (the row no longer carries our optimistic value) wins.
  const newer = [session({ name: 'a.jsonl', pinned: false })]
  assert.equal(rollbackPinnedSession(newer, 'a.jsonl', true, false)[0].pinned, false)

  // A refreshed list that already dropped the row stays as-is.
  assert.deepEqual(rollbackPinnedSession([], 'a.jsonl', true, false), [])
})

test('rollbackPinnedSession leaves unrelated rows untouched', () => {
  const rows = [
    session({ name: 'a.jsonl', pinned: true }),
    session({ name: 'b.jsonl', pinned: true }),
  ]
  const out = rollbackPinnedSession(rows, 'z.jsonl', true, false)
  assert.equal(out[0], rows[0])
  assert.equal(out[1], rows[1])
})
