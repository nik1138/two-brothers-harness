<script setup lang="ts">
/**
 * Queue dock: the queued runs waiting behind the current run of the selected
 * session. Purely presentational — the FIFO projection, bounds and honest
 * counts come from `queueState.ts`, the state and stop calls from `App.vue`.
 *
 * Queued runs normally start after the one before them finishes. When the
 * current run is active, **Send now** can move a queued task into that run's
 * steering queue at its next step (backend applies it when ready). **Run next**
 * always reorders the session's own waiting queue: the chosen task becomes the
 * first waiter and starts next once the current run finishes — it never
 * pre-empts the running run and never cancels the moved task.
 */
import { computed } from 'vue'
import type { QueuedRunRow } from '../queueState'

const props = defineProps<{
  /** Waiting rows behind the current run, FIFO, already bounded by the projection. */
  rows: QueuedRunRow[]
  /** Waiting runs that did not fit the bound (rendered as an honest tail count). */
  hidden: number
  /** Run ids with a cancel request in flight (rows stay keyboard-reachable). */
  stopping?: Record<string, boolean>
  /** True when the current run can accept forced queued tasks (running/waiting). */
  forceable: boolean
  /** Run ids with a force request in flight. */
  forcing?: Record<string, boolean>
  /** Run ids with a "Run next" promote request in flight. */
  nexting?: Record<string, boolean>
}>()

const emit = defineEmits<{
  stop: [runId: string]
  force: [runId: string]
  next: [runId: string]
}>()

/** Visible + hidden waiting runs; the summary states the true total. */
const total = computed(() => props.rows.length + Math.max(0, props.hidden || 0))

/**
 * Visible queue summary. Announcements live in a persistent shell live region
 * (App.vue), so inserting this dock does not double-announce.
 */
const summary = computed(() => {
  const count = total.value
  const noun = count === 1 ? 'task queued' : 'tasks queued'
  if (props.forceable) {
    const verb = count === 1 ? 'it runs' : 'they run'
    return `${count} ${noun} — ${verb} automatically in order after the current run finishes, or use Send now to apply a queued task to the current run at its next step; Run next moves one to the front of this session's queue.`
  }
  const verb = count === 1 ? 'it starts' : 'they start'
  return `${count} ${noun} — ${verb} automatically, in order, after the current run finishes. Use Run next to move one to the front.`
})

/** Local wall-clock time of the submission; '' when the record has none. */
function queuedAt(created: number): string {
  if (!Number.isFinite(created) || created <= 0) return ''
  return new Date(created * 1000).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function isoTime(created: number): string | undefined {
  if (!Number.isFinite(created) || created <= 0) return undefined
  return new Date(created * 1000).toISOString()
}

function isStopping(row: QueuedRunRow): boolean {
  return props.stopping?.[row.run_id] === true
}

function isForcing(row: QueuedRunRow): boolean {
  return props.forcing?.[row.run_id] === true
}

function isNexting(row: QueuedRunRow): boolean {
  return props.nexting?.[row.run_id] === true
}

/**
 * "Run next" is refused when this row is already the current run (position 1),
 * while its own promote is in flight, and while ANOTHER promote is in flight
 * (the backend ordering must stay a single authoritative request at a time).
 */
function nextBlocked(row: QueuedRunRow): boolean {
  if (row.position <= 1) return true
  const nexting = props.nexting ?? {}
  if (nexting[row.run_id] === true) return true
  return Object.keys(nexting).some(
    (runId) => runId !== row.run_id && nexting[runId] === true,
  )
}

function onStop(row: QueuedRunRow): void {
  if (isStopping(row)) return
  emit('stop', row.run_id)
}

function onForce(row: QueuedRunRow): void {
  if (!props.forceable || isForcing(row)) return
  emit('force', row.run_id)
}

function onNext(row: QueuedRunRow): void {
  if (nextBlocked(row)) return
  emit('next', row.run_id)
}
</script>

<template>
  <section class="queue-dock" aria-label="Queued runs">
    <p class="queue-dock-summary">{{ summary }}</p>
    <ul class="queue-dock-list">
      <li v-for="row in rows" :key="row.run_id" class="queue-row">
        <span class="queue-position" aria-hidden="true">#{{ row.position }}</span>
        <span class="visually-hidden">Position {{ row.position }} in the queue.</span>
        <span class="queue-task" :title="row.task">{{ row.task || 'Untitled task' }}</span>
        <time
          v-if="queuedAt(row.created)"
          class="queue-time"
          :datetime="isoTime(row.created)"
        >
          <span class="visually-hidden">queued at </span>{{ queuedAt(row.created) }}
        </time>
        <button
          type="button"
          class="queue-next"
          :data-next-run="row.run_id"
          :aria-disabled="nextBlocked(row) ? 'true' : undefined"
          :aria-label="`Move queued task #${row.position} to the front of this session's queue (it starts next): ${row.task || 'untitled task'}`"
          @click="onNext(row)"
        >
          {{ isNexting(row) ? 'Moving…' : 'Run next' }}
        </button>
        <button
          type="button"
          class="queue-force"
          :data-force-run="row.run_id"
          :aria-disabled="!forceable || isForcing(row) ? 'true' : undefined"
          :aria-label="`Send queued task #${row.position} to the current run at its next step: ${row.task || 'untitled task'}`"
          @click="onForce(row)"
        >
          {{ isForcing(row) ? 'Sending…' : 'Send now' }}
        </button>
        <button
          type="button"
          class="queue-stop"
          :data-queued-run="row.run_id"
          :aria-label="`Stop queued task #${row.position}: ${row.task || 'untitled task'}`"
          :aria-disabled="isStopping(row) ? 'true' : undefined"
          @click="onStop(row)"
        >
          {{ isStopping(row) ? 'Stopping…' : 'Stop' }}
        </button>
      </li>
    </ul>
    <p v-if="hidden > 0" class="queue-more">
      +{{ hidden }} more {{ hidden === 1 ? 'task' : 'tasks' }} queued (not shown).
    </p>
  </section>
</template>

<style scoped>
/* Same dock geometry as the approval dock above it: pinned above the composer
   so the queue is visible at any transcript position. */
.queue-dock {
  flex: 0 0 auto;
  width: calc(100% - 2.5rem);
  max-width: var(--composer-max-width);
  margin: 0.35rem auto 0;
  padding: 0.45rem 0.65rem 0.5rem;
  background: var(--surface-panel);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
}

.queue-dock-summary {
  margin: 0 0 0.35rem;
  font-size: 0.78rem;
  line-height: 1.35;
  color: var(--text-secondary);
}

.queue-dock-list {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.queue-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
  font-size: 0.78rem;
}

.queue-position {
  flex: none;
  min-width: 1.9rem;
  font-variant-numeric: tabular-nums;
  font-weight: 700;
  color: var(--text-secondary);
}

.queue-task {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.queue-time {
  flex: none;
  font-size: 0.72rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-secondary);
}

.queue-next {
  flex: none;
  height: 22px;
  padding: 0 0.5rem;
  font: inherit;
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--text-primary);
  background: var(--surface-canvas);
  border: 1px solid var(--accent);
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.queue-next:hover:not([aria-disabled='true']) {
  background: var(--surface-hover);
  border-color: var(--accent);
}

.queue-next:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}

.queue-next[aria-disabled='true'] {
  cursor: default;
  opacity: 0.55;
}

.queue-force {
  flex: none;
  height: 22px;
  padding: 0 0.5rem;
  font: inherit;
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--text-primary);
  background: var(--surface-canvas);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.queue-force:hover:not([aria-disabled='true']) {
  background: var(--surface-hover);
  border-color: var(--accent);
}

.queue-force:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}

.queue-force[aria-disabled='true'] {
  cursor: default;
  opacity: 0.55;
}

.queue-stop {
  flex: none;
  height: 22px;
  padding: 0 0.5rem;
  font: inherit;
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--danger);
  background: transparent;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.queue-stop:hover {
  background: var(--danger-soft);
  border-color: var(--danger);
}

.queue-stop:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}

.queue-stop[aria-disabled='true'] {
  cursor: default;
  opacity: 0.55;
}

.queue-more {
  margin: 0.3rem 0 0;
  font-size: 0.72rem;
  color: var(--text-secondary);
}

/* Narrow screens: the task snippet keeps the row; the clock is secondary. */
@media (max-width: 640px) {
  .queue-time {
    display: none;
  }
}
</style>
