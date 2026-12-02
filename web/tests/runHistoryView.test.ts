import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  runHistoryStatusView,
  formatRunTime,
  runRelativeAge,
  formatRunDuration,
  buildRunSummaryRows,
  buildRunEventRows,
  formatLimitedNotes,
} from '../src/runHistoryView.ts'
import type { RunRecord, RunEvent } from '../src/types.ts'

describe('runHistoryView', () => {
  it('maps status to label and tone', () => {
    assert.deepEqual(runHistoryStatusView('completed'), { label: 'Completed', tone: 'ok' })
    assert.deepEqual(runHistoryStatusView('failed'), { label: 'Failed', tone: 'danger' })
    assert.deepEqual(runHistoryStatusView('cancelled'), { label: 'Cancelled', tone: 'neutral' })
    assert.deepEqual(runHistoryStatusView('running'), { label: 'Running', tone: 'accent' })
    assert.equal(runHistoryStatusView(undefined).label, 'Unknown')
  })

  it('formats run time safely', () => {
    assert.equal(formatRunTime(null), 'Unknown time')
    assert.equal(formatRunTime(0), 'Unknown time')
    // a real timestamp should return a non-empty string
    const s = formatRunTime(1700000000)
    assert.ok(typeof s === 'string' && s.length > 0)
  })

  it('computes relative age', () => {
    const now = 1700000100 * 1000
    assert.equal(runRelativeAge(1700000100 - 1, now), 'just now')
    assert.equal(runRelativeAge(1700000100 - 30, now), '30s ago')
    assert.equal(runRelativeAge(null, now), 'unknown age')
  })

  it('formats duration', () => {
    assert.equal(formatRunDuration(100, 160), '1m 0s')
    assert.equal(formatRunDuration(100, 130), '30s')
    assert.equal(formatRunDuration(null, null), 'Duration unknown')
  })

  it('builds summary rows tolerantly', () => {
    const run: RunRecord = {
      run_id: 'r1',
      session: 's1',
      task: 't',
      status: 'completed',
      created: 1700000000,
      started: 1700000001,
      finished: 1700000061,
      error: undefined,
    }
    const rows = buildRunSummaryRows(run)
    assert.ok(rows.some(r => r.label === 'Status' && r.value === 'Completed'))
    assert.ok(rows.some(r => r.label === 'Duration'))
  })

  it('builds event rows', () => {
    const events: RunEvent[] = [
      { type: 'run_status', status: 'running', run_id: 'r1', at: 1700000000 } as any,
      { type: 'run_error', message: 'boom', run_id: 'r1', at: 1700000001 } as any,
    ]
    const rows = buildRunEventRows(events)
    assert.equal(rows.length, 2)
    assert.ok(rows[0].text.includes('status'))
    assert.ok(rows[1].text.includes('boom'))
  })

  it('formats limited notes', () => {
    assert.equal(formatLimitedNotes({}), '')
    const msg = formatLimitedNotes({ limited: true, truncated: true, skipped_files: 2, total_events: 10 })
    assert.ok(msg.includes('limited'))
    assert.ok(msg.includes('truncated'))
    assert.ok(msg.includes('skipped'))
  })
})
