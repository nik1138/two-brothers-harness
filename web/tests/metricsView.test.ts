/**
 * Tests for web/src/metricsView.ts — pure Telemetry card helpers
 * (uptime/since formatting, stable ordered rows, normalization) plus a thin
 * API wiring check for getMetrics(). No DOM.
 *
 * Run: node --import ./tests/register-ts.mjs --test tests/metricsView.test.ts
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ApiError, getMetrics } from '../src/api'
import {
  COUNTER_ROWS,
  GAUGE_ROWS,
  METRICS_UNSUPPORTED_REASON,
  counterRows,
  formatSince,
  formatUptime,
  gaugeRows,
  hasAnyActivity,
  normalizeMetricsSnapshot,
} from '../src/metricsView'
import type { MetricsSnapshot } from '../src/types'

function snapshot(overrides: Partial<MetricsSnapshot> = {}): MetricsSnapshot {
  return {
    version: 1,
    since: '2026-12-01T10:00:00.000Z',
    uptime_seconds: 3661,
    counters: {
      runs_submitted: 0,
      runs_completed: 0,
      runs_failed: 0,
      runs_cancelled: 0,
      tool_calls: 0,
      tool_errors: 0,
      approvals_requested: 0,
      approvals_allowed: 0,
      approvals_denied: 0,
      tokens_input: 0,
      tokens_output: 0,
    },
    gauges: {
      runs_active: 0,
      runs_queued: 0,
      runs_awaiting_approval: 0,
      sse_clients: 0,
    },
    ...overrides,
  }
}

test('formatUptime renders compact human durations', () => {
  assert.equal(formatUptime(0), '0s')
  assert.equal(formatUptime(-5), '0s')
  assert.equal(formatUptime(5), '5s')
  assert.equal(formatUptime(65), '1m 5s')
  assert.equal(formatUptime(3661), '1h 1m 1s')
  assert.equal(formatUptime(90061), '1d 1h 1m 1s')
  assert.equal(formatUptime(86400), '1d 0h 0m 0s')
})

test('formatSince renders ISO timestamps readably and keeps invalid strings honest', () => {
  assert.equal(formatSince('2026-12-01T10:00:00.000Z'), '2026-12-01 10:00:00Z')
  assert.equal(formatSince(''), '—')
  assert.equal(formatSince('not-a-date'), 'not-a-date')
})

test('counter and gauge rows keep the fixed backend key order and labels', () => {
  assert.deepEqual(
    COUNTER_ROWS.map((r) => r.key),
    [
      'runs_submitted',
      'runs_completed',
      'runs_failed',
      'runs_cancelled',
      'tool_calls',
      'tool_errors',
      'approvals_requested',
      'approvals_allowed',
      'approvals_denied',
      'tokens_input',
      'tokens_output',
    ],
  )
  assert.deepEqual(
    GAUGE_ROWS.map((r) => r.key),
    ['runs_active', 'runs_queued', 'runs_awaiting_approval', 'sse_clients'],
  )
  assert.deepEqual(
    COUNTER_ROWS.map((r) => r.label),
    [
      'Runs submitted',
      'Runs completed',
      'Runs failed',
      'Runs cancelled',
      'Tool calls',
      'Tool errors',
      'Approvals requested',
      'Approvals allowed',
      'Approvals denied',
      'Input tokens',
      'Output tokens',
    ],
  )
  assert.deepEqual(
    GAUGE_ROWS.map((r) => r.label),
    ['Active runs', 'Queued runs', 'Runs awaiting approval', 'SSE clients'],
  )
})

test('counterRows/gaugeRows project snapshot values in stable order', () => {
  const snap = snapshot({
    counters: {
      runs_submitted: 10,
      runs_completed: 7,
      runs_failed: 2,
      runs_cancelled: 1,
      tool_calls: 42,
      tool_errors: 3,
      approvals_requested: 5,
      approvals_allowed: 4,
      approvals_denied: 1,
      tokens_input: 1234,
      tokens_output: 567,
    },
    gauges: {
      runs_active: 2,
      runs_queued: 3,
      runs_awaiting_approval: 1,
      sse_clients: 4,
    },
  })
  assert.deepEqual(counterRows(snap).map((r) => [r.key, r.value]), [
    ['runs_submitted', 10],
    ['runs_completed', 7],
    ['runs_failed', 2],
    ['runs_cancelled', 1],
    ['tool_calls', 42],
    ['tool_errors', 3],
    ['approvals_requested', 5],
    ['approvals_allowed', 4],
    ['approvals_denied', 1],
    ['tokens_input', 1234],
    ['tokens_output', 567],
  ])
  assert.deepEqual(gaugeRows(snap).map((r) => [r.key, r.value]), [
    ['runs_active', 2],
    ['runs_queued', 3],
    ['runs_awaiting_approval', 1],
    ['sse_clients', 4],
  ])
})

test('normalizeMetricsSnapshot tolerates missing/invalid fields and ignores unknown keys', () => {
  assert.equal(normalizeMetricsSnapshot(null), null)
  assert.equal(normalizeMetricsSnapshot('junk'), null)
  const normalized = normalizeMetricsSnapshot({
    version: 1,
    since: '2026-12-01T10:00:00.000Z',
    uptime_seconds: 12.9,
    counters: {
      runs_submitted: 3,
      runs_completed: -1,
      tool_calls: 'nope',
      extra_counter: 999,
    },
    gauges: { runs_active: 2, sse_clients: 1.7, extra_gauge: 5 },
  })
  assert.ok(normalized)
  assert.equal(normalized.version, 1)
  assert.equal(normalized.since, '2026-12-01T10:00:00.000Z')
  assert.equal(normalized.uptime_seconds, 12)
  assert.equal(normalized.counters.runs_submitted, 3)
  assert.equal(normalized.counters.runs_completed, 0)
  assert.equal(normalized.counters.tool_calls, 0)
  assert.equal(normalized.counters.tokens_output, 0)
  assert.equal(normalized.gauges.runs_active, 2)
  assert.equal(normalized.gauges.sse_clients, 1)
  assert.equal(normalized.gauges.runs_queued, 0)
  assert.equal((normalized.counters as Record<string, unknown>).extra_counter, undefined)
})

test('hasAnyActivity is false for all-zero snapshots and true for any non-zero value', () => {
  assert.equal(hasAnyActivity(snapshot()), false)
  assert.equal(
    hasAnyActivity(snapshot({ counters: { ...snapshot().counters, tool_calls: 1 } })),
    true,
  )
  assert.equal(
    hasAnyActivity(snapshot({ gauges: { ...snapshot().gauges, sse_clients: 1 } })),
    true,
  )
})

test('METRICS_UNSUPPORTED_REASON names the endpoint and upgrade path', () => {
  assert.match(METRICS_UNSUPPORTED_REASON, /\/api\/metrics/)
  assert.match(METRICS_UNSUPPORTED_REASON, /@two-brothers\/harness/)
})

test('getMetrics fetches /api/metrics and surfaces 404 as ApiError', async () => {
  const original = globalThis.fetch
  const calls: string[] = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    calls.push(url)
    if (url.endsWith('/api/metrics')) {
      return new Response(JSON.stringify(snapshot()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ detail: 'not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch
  try {
    const got = await getMetrics()
    assert.deepEqual(calls, ['/api/metrics'])
    assert.equal(got.version, 1)
    assert.equal(got.uptime_seconds, 3661)

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ detail: 'nope' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch
    await assert.rejects(getMetrics(), (e: unknown) => {
      assert.ok(e instanceof ApiError)
      assert.equal(e.status, 404)
      return true
    })
  } finally {
    globalThis.fetch = original
  }
})
