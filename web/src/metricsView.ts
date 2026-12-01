/**
 * Pure formatting and view-model helpers for the read-only Settings → Advanced
 * Telemetry card. No DOM, no Vue, no fetch: `tests/metricsView.test.ts` covers
 * formatting, ordering, normalization and unsupported detection.
 *
 * The backend key list is fixed (packages/harness/src/metrics.ts,
 * docs/cli-reference.md GET /api/metrics). Keep labels/units aligned with that
 * contract; unknown keys are ignored so an older/newer snapshot degrades safely.
 */

import type { MetricsCounters, MetricsGauges, MetricsSnapshot } from './types'

export const METRICS_UNSUPPORTED_REASON =
  'This backend does not expose /api/metrics yet. Restart it from a current @two-brothers/harness build to view telemetry here.'

export interface MetricsRow {
  key: string
  label: string
  value: number
}

/** Stable counter display order, matching the backend's fixed key list. */
export const COUNTER_ROWS: ReadonlyArray<{ key: keyof MetricsCounters; label: string }> = [
  { key: 'runs_submitted', label: 'Runs submitted' },
  { key: 'runs_completed', label: 'Runs completed' },
  { key: 'runs_failed', label: 'Runs failed' },
  { key: 'runs_cancelled', label: 'Runs cancelled' },
  { key: 'tool_calls', label: 'Tool calls' },
  { key: 'tool_errors', label: 'Tool errors' },
  { key: 'approvals_requested', label: 'Approvals requested' },
  { key: 'approvals_allowed', label: 'Approvals allowed' },
  { key: 'approvals_denied', label: 'Approvals denied' },
  { key: 'tokens_input', label: 'Input tokens' },
  { key: 'tokens_output', label: 'Output tokens' },
]

/** Stable gauge display order, matching the backend's fixed key list. */
export const GAUGE_ROWS: ReadonlyArray<{ key: keyof MetricsGauges; label: string }> = [
  { key: 'runs_active', label: 'Active runs' },
  { key: 'runs_queued', label: 'Queued runs' },
  { key: 'runs_awaiting_approval', label: 'Runs awaiting approval' },
  { key: 'sse_clients', label: 'SSE clients' },
]

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function nonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
}

function counterValue(counters: Record<string, unknown>, key: keyof MetricsCounters): number {
  return nonNegativeInt(counters[key])
}

function gaugeValue(gauges: Record<string, unknown>, key: keyof MetricsGauges): number {
  return nonNegativeInt(gauges[key])
}

/**
 * Tolerant normalization of a /api/metrics payload. Returns null when the value
 * is not an object at all; missing/invalid fields fall back to safe defaults so
 * the card renders honest zeros rather than crashing.
 */
export function normalizeMetricsSnapshot(value: unknown): MetricsSnapshot | null {
  const rec = asRecord(value)
  if (!rec) return null
  const countersRec = asRecord(rec.counters) ?? {}
  const gaugesRec = asRecord(rec.gauges) ?? {}
  const counters = {} as MetricsCounters
  for (const row of COUNTER_ROWS) counters[row.key] = counterValue(countersRec, row.key)
  const gauges = {} as MetricsGauges
  for (const row of GAUGE_ROWS) gauges[row.key] = gaugeValue(gaugesRec, row.key)
  return {
    version: nonNegativeInt(rec.version),
    since: typeof rec.since === 'string' ? rec.since : '',
    uptime_seconds: nonNegativeInt(rec.uptime_seconds),
    counters,
    gauges,
  }
}

/** Format uptime seconds as a compact human duration (s, m, h, d). */
export function formatUptime(seconds: number): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const parts: string[] = []
  if (days > 0) parts.push(`${days}d`)
  if (hours > 0 || days > 0) parts.push(`${hours}h`)
  if (minutes > 0 || hours > 0 || days > 0) parts.push(`${minutes}m`)
  parts.push(`${secs}s`)
  return parts.join(' ')
}

/** Format the snapshot's since timestamp for display; empty/invalid => em dash. */
export function formatSince(since: string): string {
  if (typeof since !== 'string' || since.trim() === '') return '—'
  const ms = Date.parse(since)
  if (Number.isNaN(ms)) return since
  return new Date(ms).toISOString().replace('T', ' ').replace('.000Z', 'Z')
}

export function counterRows(snapshot: MetricsSnapshot): MetricsRow[] {
  return COUNTER_ROWS.map((row) => ({
    key: row.key,
    label: row.label,
    value: nonNegativeInt(snapshot.counters[row.key]),
  }))
}

export function gaugeRows(snapshot: MetricsSnapshot): MetricsRow[] {
  return GAUGE_ROWS.map((row) => ({
    key: row.key,
    label: row.label,
    value: nonNegativeInt(snapshot.gauges[row.key]),
  }))
}

export function hasAnyActivity(snapshot: MetricsSnapshot): boolean {
  return (
    COUNTER_ROWS.some((row) => nonNegativeInt(snapshot.counters[row.key]) > 0) ||
    GAUGE_ROWS.some((row) => nonNegativeInt(snapshot.gauges[row.key]) > 0)
  )
}
