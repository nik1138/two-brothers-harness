/**
 * Unit tests for the trash view model (`web/src/trashView.ts`).
 * Run with: node --import ./tests/register-ts.mjs --test tests/trashView.test.ts
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  formatTrashBytes,
  formatTrashDeletedAt,
  normalizeTrashEntry,
  sortTrashEntriesNewestFirst,
  trashEntryMissingMessage,
  trashListLoadFailureMessage,
  trashPurgeFailureMessage,
  trashRestoreFailureMessage,
  trashRestoredNotice,
  trashUnsupportedMessage,
} from '../src/trashView'

test('normalizeTrashEntry tolerates bad input and keeps good fields', () => {
  assert.equal(normalizeTrashEntry(null), null)
  assert.equal(normalizeTrashEntry('nope'), null)
  assert.equal(normalizeTrashEntry({}), null)
  assert.equal(normalizeTrashEntry({ id: '', name: 'a' }), null)
  assert.equal(normalizeTrashEntry({ id: 'x', name: '' }), null)
  const ok = normalizeTrashEntry({ id: ' abc ', name: 'sess.jsonl', deleted_at: '2026-01-01T00:00:00Z', bytes: 1234 })
  assert.ok(ok)
  assert.equal(ok!.id, 'abc')
  assert.equal(ok!.name, 'sess.jsonl')
  assert.equal(ok!.deletedAt, '2026-01-01T00:00:00Z')
  assert.equal(ok!.bytes, 1234)
  const noBytes = normalizeTrashEntry({ id: 'x', name: 'n', deleted_at: 't', bytes: -5 })
  assert.ok(noBytes)
  assert.equal(noBytes!.bytes, null)
})

test('sortTrashEntriesNewestFirst sorts by deleted_at descending', () => {
  const sorted = sortTrashEntriesNewestFirst([
    { id: '1', name: 'a', deletedAt: '2026-01-01T00:00:00Z', bytes: null },
    { id: '2', name: 'b', deletedAt: '2026-01-03T00:00:00Z', bytes: null },
    { id: '3', name: 'c', deletedAt: '2026-01-02T00:00:00Z', bytes: null },
  ])
  assert.deepEqual(sorted.map((e) => e.id), ['2', '3', '1'])
})

test('formatTrashBytes formats sizes', () => {
  assert.equal(formatTrashBytes(null), 'size unknown')
  assert.equal(formatTrashBytes(0), '0 B')
  assert.equal(formatTrashBytes(512), '512 B')
  assert.equal(formatTrashBytes(2048), '2.0 KB')
  assert.equal(formatTrashBytes(1536), '1.5 KB')
})

test('formatTrashDeletedAt handles empty/invalid gracefully', () => {
  assert.equal(formatTrashDeletedAt(''), 'unknown time')
  assert.equal(formatTrashDeletedAt('not-a-date'), 'not-a-date')
})

test('failure messages are honest and distinguish 404 contexts', () => {
  assert.match(trashUnsupportedMessage(), /not available/)
  // List 404 means the backend does not support trash routes.
  assert.match(trashListLoadFailureMessage(404), /not available/)
  assert.doesNotMatch(trashListLoadFailureMessage(404), /no longer available/)

  // Restore/purge 404 on a supporting backend means the entry is gone/stale.
  assert.match(trashEntryMissingMessage(), /no longer available/)
  assert.match(trashRestoreFailureMessage(404), /no longer available/)
  assert.doesNotMatch(trashRestoreFailureMessage(404), /not available on this backend/)
  assert.match(trashPurgeFailureMessage(404), /no longer available/)
  assert.doesNotMatch(trashPurgeFailureMessage(404), /not available on this backend/)

  assert.match(trashRestoreFailureMessage(409), /already exists/)
  assert.equal(trashRestoredNotice('foo.jsonl'), 'Restored "foo.jsonl" to the session list.')
})