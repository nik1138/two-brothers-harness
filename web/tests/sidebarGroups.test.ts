// Focused tests for src/sidebarGroups.ts (pure sidebar grouping/ordering) — run:
//   node --import ./tests/register-ts.mjs --test tests/sidebarGroups.test.ts
// Covers group-building, ordering, labels/keys, and the pinned-sort boundary.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildSidebarGroups } from '../src/sidebarGroups.ts'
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

function workspace(id: string, name = id): Workspace {
  return { id, name, path: `/projects/${id}` }
}

test('workspaceFilter !== "all" returns one unlabeled group preserving input order (no pinned sort)', () => {
  const sessions = [
    session({ name: 'a.jsonl', workspace_id: 'ws1', mtime: 30 }),
    session({ name: 'b.jsonl', workspace_id: 'ws1', mtime: 20, pinned: true }),
    session({ name: 'c.jsonl', workspace_id: 'ws1', mtime: 10 }),
  ]
  const groups = buildSidebarGroups(sessions, [workspace('ws1', 'One')], 'ws1')
  assert.deepEqual(groups, [
    {
      key: 'ws1',
      label: '',
      unassigned: false,
      items: sessions,
    },
  ])
  // Pinned-sort boundary: filtered-workspace view keeps the incoming order.
  assert.deepEqual(groups[0].items.map((s) => s.name), ['a.jsonl', 'b.jsonl', 'c.jsonl'])
})

test('all view groups by workspace in persisted workspace order and keeps empty workspaces', () => {
  const workspaces = [workspace('ws-b', 'Beta'), workspace('ws-a', 'Alpha')]
  const sessions = [
    session({ name: '1.jsonl', workspace_id: 'ws-a', mtime: 2 }),
    session({ name: '2.jsonl', workspace_id: 'ws-b', mtime: 1 }),
  ]
  const groups = buildSidebarGroups(sessions, workspaces, 'all')
  assert.deepEqual(groups.map((g) => ({ key: g.key, label: g.label, unassigned: g.unassigned })), [
    { key: 'ws-b', label: 'Beta', unassigned: false },
    { key: 'ws-a', label: 'Alpha', unassigned: false },
  ])
  assert.deepEqual(groups[0].items.map((s) => s.name), ['2.jsonl'])
  assert.deepEqual(groups[1].items.map((s) => s.name), ['1.jsonl'])
})

test('all view renders registered workspaces even before their first session', () => {
  const workspaces = [workspace('ws-empty', 'Empty'), workspace('ws-full', 'Full')]
  const sessions = [session({ name: '1.jsonl', workspace_id: 'ws-full' })]
  const groups = buildSidebarGroups(sessions, workspaces, 'all')
  assert.deepEqual(groups.map((g) => [g.key, g.items.length]), [
    ['ws-empty', 0],
    ['ws-full', 1],
  ])
})

test('all view sorts each group pinned-first while preserving relative order within buckets', () => {
  const workspaces = [workspace('ws1', 'One')]
  const sessions = [
    session({ name: 'a.jsonl', workspace_id: 'ws1', pinned: false }),
    session({ name: 'b.jsonl', workspace_id: 'ws1', pinned: true }),
    session({ name: 'c.jsonl', workspace_id: 'ws1', pinned: false }),
    session({ name: 'd.jsonl', workspace_id: 'ws1', pinned: true }),
  ]
  const [group] = buildSidebarGroups(sessions, workspaces, 'all')
  assert.deepEqual(group.items.map((s) => s.name), ['b.jsonl', 'd.jsonl', 'a.jsonl', 'c.jsonl'])
})

test('all view collects unknown workspace ids as "Unknown workspace" in first-seen session order', () => {
  const workspaces = [workspace('ws-known', 'Known')]
  const sessions = [
    session({ name: 'k.jsonl', workspace_id: 'ws-known' }),
    session({ name: 'u1.jsonl', workspace_id: 'ws-unknown-1' }),
    session({ name: 'u2.jsonl', workspace_id: 'ws-unknown-2' }),
    session({ name: 'u1b.jsonl', workspace_id: 'ws-unknown-1' }),
  ]
  const groups = buildSidebarGroups(sessions, workspaces, 'all')
  assert.deepEqual(groups.map((g) => ({ key: g.key, label: g.label, count: g.items.length })), [
    { key: 'ws-known', label: 'Known', count: 1 },
    { key: 'ws-unknown-1', label: 'Unknown workspace', count: 2 },
    { key: 'ws-unknown-2', label: 'Unknown workspace', count: 1 },
  ])
  assert.deepEqual(groups[1].items.map((s) => s.name), ['u1.jsonl', 'u1b.jsonl'])
})

test('all view keeps Unassigned last and only when present', () => {
  const workspaces = [workspace('ws1', 'One')]
  const sessions = [
    session({ name: 'u.jsonl' }),
    session({ name: 'k.jsonl', workspace_id: 'ws1' }),
    session({ name: 'u2.jsonl', workspace_id: '' }),
  ]
  const groups = buildSidebarGroups(sessions, [workspace('ws1', 'One')], 'all')
  assert.deepEqual(groups.map((g) => ({ key: g.key, label: g.label, unassigned: g.unassigned })), [
    { key: 'ws1', label: 'One', unassigned: false },
    { key: '', label: 'Unassigned', unassigned: true },
  ])
  assert.deepEqual(groups[1].items.map((s) => s.name), ['u.jsonl', 'u2.jsonl'])

  const noUnassigned = buildSidebarGroups([session({ name: 'k.jsonl', workspace_id: 'ws1' })], workspaces, 'all')
  assert.equal(noUnassigned.some((g) => g.unassigned), false)
})

test('all view places unknown workspaces before Unassigned and sorts each pinned-first', () => {
  const sessions = [
    session({ name: 'a.jsonl' }),
    session({ name: 'b.jsonl', workspace_id: 'ws-missing', pinned: false }),
    session({ name: 'c.jsonl', workspace_id: 'ws-missing', pinned: true }),
    session({ name: 'd.jsonl', pinned: true }),
  ]
  const groups = buildSidebarGroups(sessions, [], 'all')
  assert.deepEqual(groups.map((g) => g.label), ['Unknown workspace', 'Unassigned'])
  assert.deepEqual(groups[0].items.map((s) => s.name), ['c.jsonl', 'b.jsonl'])
  assert.deepEqual(groups[1].items.map((s) => s.name), ['d.jsonl', 'a.jsonl'])
})
