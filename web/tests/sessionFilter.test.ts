import assert from 'node:assert/strict'
import { test } from 'node:test'

import { effectiveSessionTitle, filterSessions, sessionStem } from '../src/sessionFilter.ts'
import type { SessionInfo, Workspace } from '../src/types.ts'

const workspaces: Workspace[] = [
  { id: 'ws-a', name: 'Alpha Repo', path: '/a' },
  { id: 'ws-b', name: 'Beta Service', path: '/b' },
]

const sessions: SessionInfo[] = [
  { name: '20260101-fix-login.jsonl', title: 'Fix login bug', workspace_id: 'ws-a', size: 1, mtime: 1 },
  { name: '20260102-deploy.jsonl', title: 'Deploy pipeline', workspace_id: 'ws-b', size: 1, mtime: 2 },
  { name: '20260103-notes.jsonl', workspace_id: 'ws-a', size: 1, mtime: 3 },
  { name: '20260104-unassigned.jsonl', title: 'Scratch pad', size: 1, mtime: 4 },
]

test('sessionStem strips a .jsonl suffix case-insensitively', () => {
  assert.equal(sessionStem('20260101-fix-login.jsonl'), '20260101-fix-login')
  assert.equal(sessionStem('SESSION.JSONL'), 'SESSION')
  assert.equal(sessionStem('plain-name'), 'plain-name')
})

test('effectiveSessionTitle prefers explicit title and falls back to sessionTitle', () => {
  assert.equal(
    effectiveSessionTitle({ name: '20260101-fix-login.jsonl', title: '  Fix login bug  ', size: 1, mtime: 1 }),
    'Fix login bug',
  )
  assert.equal(
    effectiveSessionTitle({ name: '20260101-fix-login.jsonl', size: 1, mtime: 1 }),
    '20260101 fix login',
  )
})

test('filterSessions returns all sessions for an empty or whitespace query', () => {
  const empty = filterSessions(sessions, workspaces, '')
  assert.equal(empty.active, false)
  assert.equal(empty.query, '')
  assert.equal(empty.total, 4)
  assert.deepEqual(empty.sessions.map((s) => s.name), sessions.map((s) => s.name))
  assert.notEqual(empty.sessions, sessions)

  const spaces = filterSessions(sessions, workspaces, '   ')
  assert.equal(spaces.active, false)
  assert.equal(spaces.total, 4)
  assert.equal(spaces.sessions.length, 4)
})

test('filterSessions trims query and matches case-insensitively', () => {
  const result = filterSessions(sessions, workspaces, '  LOGIN  ')
  assert.equal(result.active, true)
  assert.equal(result.query, 'LOGIN')
  assert.equal(result.total, 4)
  assert.deepEqual(result.sessions.map((s) => s.name), ['20260101-fix-login.jsonl'])
})

test('filterSessions matches session title, workspace name, and session stem', () => {
  const byTitle = filterSessions(sessions, workspaces, 'deploy')
  assert.deepEqual(byTitle.sessions.map((s) => s.name), ['20260102-deploy.jsonl'])

  const byWorkspace = filterSessions(sessions, workspaces, 'alpha')
  assert.deepEqual(byWorkspace.sessions.map((s) => s.name), [
    '20260101-fix-login.jsonl',
    '20260103-notes.jsonl',
  ])

  const byStem = filterSessions(sessions, workspaces, '20260104')
  assert.deepEqual(byStem.sessions.map((s) => s.name), ['20260104-unassigned.jsonl'])
})

test('filterSessions matches any field and preserves input order', () => {
  const result = filterSessions(sessions, workspaces, 'a')
  // "Fix login bug" (a), "Alpha Repo" workspace for ws-a sessions (a), "Deploy pipeline" (a),
  // "Beta Service"? has 'a', "Scratch pad" (a)
  const names = result.sessions.map((s) => s.name)
  assert.equal(names[0], '20260101-fix-login.jsonl')
  assert.ok(names.includes('20260102-deploy.jsonl'))
  assert.ok(names.includes('20260103-notes.jsonl'))
  assert.ok(names.includes('20260104-unassigned.jsonl'))
  assert.equal(result.total, 4)
})

test('filterSessions returns an empty list when nothing matches', () => {
  const result = filterSessions(sessions, workspaces, 'zzzz-nope')
  assert.equal(result.active, true)
  assert.equal(result.query, 'zzzz-nope')
  assert.equal(result.total, 4)
  assert.deepEqual(result.sessions, [])
})

test('filterSessions ignores unknown workspace ids without throwing', () => {
  const withUnknown: SessionInfo[] = [
    { name: '20260105-mystery.jsonl', title: 'Mystery', workspace_id: 'missing', size: 1, mtime: 1 },
  ]
  const result = filterSessions(withUnknown, workspaces, 'alpha')
  assert.deepEqual(result.sessions, [])
  const byTitle = filterSessions(withUnknown, workspaces, 'mystery')
  assert.equal(byTitle.sessions.length, 1)
})
