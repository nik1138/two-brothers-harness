import assert from 'node:assert/strict'
import test from 'node:test'

import { COMPACTION_WARNING_NOTICE_MAX, formatCompactionWarning } from '../src/compactionNotice.ts'

test('formatCompactionWarning returns one bounded operator notice', () => {
  assert.equal(
    formatCompactionWarning('context compaction failed (boom); the session was not compacted'),
    'context compaction failed (boom); the session was not compacted',
  )
})

test('formatCompactionWarning trims and bounds long warnings', () => {
  const warning = `  ${'x'.repeat(COMPACTION_WARNING_NOTICE_MAX + 50)}  `
  const notice = formatCompactionWarning(warning)
  assert.equal(notice.length, COMPACTION_WARNING_NOTICE_MAX)
  assert.ok(notice.endsWith('…'))
  assert.equal(notice, `${'x'.repeat(COMPACTION_WARNING_NOTICE_MAX - 1)}…`)
})

test('formatCompactionWarning falls back when warning is missing or empty', () => {
  const fallback = 'Context compaction degraded; the session was not compacted.'
  assert.equal(formatCompactionWarning(undefined), fallback)
  assert.equal(formatCompactionWarning(null), fallback)
  assert.equal(formatCompactionWarning(''), fallback)
  assert.equal(formatCompactionWarning('   '), fallback)
  assert.equal(formatCompactionWarning(42), fallback)
})
