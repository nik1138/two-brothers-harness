import type { RunEvent, RunRecord } from './types'

export type RunStatusTone = 'neutral' | 'ok' | 'warning' | 'danger' | 'accent'

export interface RunHistoryStatusView {
  label: string
  tone: RunStatusTone
}

export function runHistoryStatusView(status: string | undefined | null): RunHistoryStatusView {
  const s = (status ?? '').toLowerCase()
  if (s === 'completed') return { label: 'Completed', tone: 'ok' }
  if (s === 'failed') return { label: 'Failed', tone: 'danger' }
  if (s === 'cancelled' || s === 'canceled') return { label: 'Cancelled', tone: 'neutral' }
  if (s === 'running') return { label: 'Running', tone: 'accent' }
  if (s === 'queued') return { label: 'Queued', tone: 'accent' }
  if (s === 'waiting') return { label: 'Waiting', tone: 'warning' }
  return { label: s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Unknown', tone: 'neutral' }
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

export function formatRunTime(unixSeconds: number | null | undefined): string {
  if (!isFiniteNumber(unixSeconds) || unixSeconds <= 0) return 'Unknown time'
  try {
    const d = new Date(unixSeconds * 1000)
    return d.toLocaleString()
  } catch {
    return 'Unknown time'
  }
}

export function runRelativeAge(unixSeconds: number | null | undefined, nowMs = Date.now()): string {
  if (!isFiniteNumber(unixSeconds) || unixSeconds <= 0) return 'unknown age'
  const diffSec = Math.max(0, Math.floor((nowMs - unixSeconds * 1000) / 1000))
  if (diffSec < 5) return 'just now'
  if (diffSec < 60) return `${diffSec}s ago`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 48) return `${diffHr}h ago`
  const diffDay = Math.floor(diffHr / 24)
  return `${diffDay}d ago`
}

export function formatRunDuration(started: number | null | undefined, finished: number | null | undefined): string {
  if (!isFiniteNumber(started) || started <= 0 || !isFiniteNumber(finished) || finished <= 0) return 'Duration unknown'
  const secs = Math.max(0, Math.floor(finished - started))
  if (secs < 60) return `${secs}s`
  const mins = Math.floor(secs / 60)
  const rem = secs % 60
  if (mins < 60) return `${mins}m ${rem}s`
  const hrs = Math.floor(mins / 60)
  const remMin = mins % 60
  return remMin > 0 ? `${hrs}h ${remMin}m` : `${hrs}h 0m`
}

export interface RunSummaryRow {
  label: string
  value: string
}

export function buildRunSummaryRows(run: RunRecord): RunSummaryRow[] {
  const rows: RunSummaryRow[] = []
  const st = runHistoryStatusView(run.status)
  rows.push({ label: 'Status', value: st.label })
  if (run.created) rows.push({ label: 'Created', value: formatRunTime(run.created) })
  if (run.started) rows.push({ label: 'Started', value: formatRunTime(run.started) })
  if (run.finished) rows.push({ label: 'Finished', value: formatRunTime(run.finished) })
  const dur = formatRunDuration(run.started, run.finished)
  if (dur !== 'Duration unknown') rows.push({ label: 'Duration', value: dur })
  const usage = run.usage
  if (usage) {
    const parts: string[] = []
    if (isFiniteNumber(usage.model_calls)) parts.push(`${usage.model_calls} calls`)
    if (isFiniteNumber(usage.input_tokens) || isFiniteNumber(usage.output_tokens)) {
      const inp = isFiniteNumber(usage.input_tokens) ? usage.input_tokens : 0
      const out = isFiniteNumber(usage.output_tokens) ? usage.output_tokens : 0
      parts.push(`tokens ${inp} in / ${out} out`)
    }
    if (parts.length) rows.push({ label: 'Usage', value: parts.join(', ') })
  }
  if (run.error) rows.push({ label: 'Error', value: String(run.error) })
  return rows
}

export interface RunEventRow {
  time: string
  type: string
  text: string
}

function eventTimeLabel(at: unknown): string {
  if (!isFiniteNumber(at) || at <= 0) return ''
  try {
    const d = new Date(at * 1000)
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  } catch {
    return ''
  }
}

export function buildRunEventRows(events: RunEvent[]): RunEventRow[] {
  return (events ?? []).map((ev: any) => {
    const t = eventTimeLabel(ev.at)
    const type = String(ev.type ?? 'event')
    let text = type
    if (type === 'run_status' && ev.status) text = `status: ${ev.status}`
    else if (type === 'run_end' && ev.status) text = `ended: ${ev.status}`
    else if (type === 'run_error' && ev.message) text = String(ev.message)
    else if (type === 'tool_started' && ev.tool) text = `tool started: ${ev.tool}`
    else if (type === 'tool_completed' && ev.tool) text = `tool completed: ${ev.tool} (${String(ev.status ?? 'done')})`
    else if (type === 'approval_requested') text = `approval requested: ${String(ev.action ?? 'action')} ${String(ev.target ?? '')}`.trim()
    else if (type === 'approval_resolved') text = `approval resolved: ${String(ev.decision ?? '')}`.trim()
    else if (type === 'envelope') text = 'message envelope'
    return { time: t, type, text }
  })
}

export interface LimitedNotes {
  limited?: boolean
  truncated?: boolean
  skipped_files?: number
  total_events?: number
}

export function formatLimitedNotes(notes: LimitedNotes): string {
  const parts: string[] = []
  if (notes.limited) parts.push('Results may be limited by the server.')
  if (notes.truncated) parts.push('Timeline truncated (showing partial events).')
  if (typeof notes.skipped_files === 'number' && notes.skipped_files > 0) {
    parts.push(`${notes.skipped_files} file(s) skipped by server.`)
  }
  if (typeof notes.total_events === 'number' && notes.total_events > 0 && notes.truncated) {
    parts.push(`Total events: ${notes.total_events}.`)
  }
  return parts.join(' ')
}