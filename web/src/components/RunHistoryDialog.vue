<script setup lang="ts">
import { ref, watch } from 'vue'
import { NButton } from 'naive-ui'
import { ApiError, getSessionRun, listSessionRuns } from '../api'
import type { RunRecord, SessionRunDetailResponse, SessionRunsListResponse } from '../types'
import {
  buildRunEventRows,
  buildRunSummaryRows,
  formatLimitedNotes,
  runHistoryStatusView,
  runRelativeAge,
} from '../runHistoryView'
import AppDialog from './AppDialog.vue'

const props = defineProps<{
  show: boolean
  sessionName: string | null
  sessionTitle?: string
}>()

const emit = defineEmits<{ 'update:show': [value: boolean]; close: [] }>()

const loading = ref(false)
const loadingDetail = ref(false)
const error = ref<string | null>(null)
const unsupported = ref(false)
const runs = ref<RunRecord[]>([])
const listNotes = ref('')
const selectedRunId = ref<string | null>(null)
const detail = ref<SessionRunDetailResponse | null>(null)

/** Monotonic tokens: a stale response must never write the current dialog state. */
let listRequest = 0
let detailRequest = 0

function resetState() {
  listRequest += 1
  detailRequest += 1
  loading.value = false
  loadingDetail.value = false
  error.value = null
  unsupported.value = false
  runs.value = []
  listNotes.value = ''
  selectedRunId.value = null
  detail.value = null
}

async function loadList() {
  if (!props.sessionName) return
  const session = props.sessionName
  const request = (listRequest += 1)
  loading.value = true
  error.value = null
  unsupported.value = false
  try {
    const res: SessionRunsListResponse = await listSessionRuns(session, 100)
    if (request !== listRequest || props.sessionName !== session || !props.show) return
    runs.value = Array.isArray(res.runs) ? res.runs : []
    listNotes.value = formatLimitedNotes({
      limited: res.limited,
      skipped_files: typeof res.skipped_files === 'number' ? res.skipped_files : undefined,
    })
    // auto-select newest if none selected
    if (!selectedRunId.value && runs.value.length > 0) {
      const first = runs.value[0]
      if (first?.run_id) await selectRun(first.run_id)
    }
  } catch (e) {
    if (request !== listRequest) return
    if (e instanceof ApiError && e.status === 404) {
      unsupported.value = true
      runs.value = []
      listNotes.value = ''
    } else {
      error.value = e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e)
      runs.value = []
    }
  } finally {
    if (request === listRequest) loading.value = false
  }
}

async function selectRun(runId: string) {
  if (!props.sessionName || !runId) return
  const session = props.sessionName
  const request = (detailRequest += 1)
  selectedRunId.value = runId
  loadingDetail.value = true
  detail.value = null
  try {
    const res = await getSessionRun(session, runId, 500)
    if (request !== detailRequest || props.sessionName !== session || selectedRunId.value !== runId) {
      return
    }
    detail.value = res
  } catch (e) {
    if (request !== detailRequest) return
    if (e instanceof ApiError && e.status === 404) {
      error.value = 'Run details not available (older backend).'
    } else {
      error.value = e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e)
    }
    detail.value = null
  } finally {
    if (request === detailRequest) loadingDetail.value = false
  }
}

function onRefresh() {
  loadList()
}

watch(
  () => [props.show, props.sessionName] as const,
  ([show, name]) => {
    if (show && name) {
      resetState()
      loadList()
    } else if (!show) {
      // keep state; reset on next open handled above
    }
  },
  { immediate: true },
)

function close() {
  emit('update:show', false)
  emit('close')
}
</script>

<template>
  <AppDialog
    :show="show"
    size="lg"
    title="Run history"
    :description="sessionTitle ? `Session: ${sessionTitle}` : (sessionName ? `Session: ${sessionName}` : undefined)"
    @update:show="(v) => emit('update:show', v)"
    @close="close"
  >
    <div class="rh-body">
      <div class="rh-toolbar">
        <n-button size="small" :disabled="loading || !sessionName" @click="onRefresh">
          {{ loading ? 'Loading…' : 'Refresh' }}
        </n-button>
        <span v-if="listNotes" class="rh-note">{{ listNotes }}</span>
      </div>

      <p v-if="unsupported" class="rh-muted">
        Run history is not available on this backend (older server) or no recorded runs were found.
      </p>
      <p v-else-if="error" class="rh-error" role="alert">{{ error }}</p>
      <p v-else-if="!loading && runs.length === 0" class="rh-muted">No recorded runs yet.</p>

      <div v-if="!unsupported && runs.length > 0" class="rh-layout">
        <div class="rh-list" role="listbox" aria-label="Persisted runs">
          <button
            v-for="r in runs"
            :key="r.run_id"
            type="button"
            class="rh-run-item"
            :class="{ 'is-active': r.run_id === selectedRunId }"
            role="option"
            :aria-selected="r.run_id === selectedRunId"
            @click="selectRun(r.run_id)"
          >
            <span class="rh-run-top">
              <span class="rh-run-status" :data-tone="runHistoryStatusView(r.status).tone">
                {{ runHistoryStatusView(r.status).label }}
              </span>
              <span class="rh-run-age">{{ runRelativeAge(r.created ?? r.started) }}</span>
            </span>
            <span class="rh-run-id">{{ r.run_id }}</span>
          </button>
        </div>
        <div class="rh-detail">
          <div v-if="loadingDetail" class="rh-muted">Loading run details…</div>
          <template v-else-if="detail">
            <div class="rh-detail-head">
              <h3 class="rh-detail-title">Run {{ detail.run.run_id }}</h3>
            </div>
            <dl class="rh-summary">
              <template v-for="row in buildRunSummaryRows(detail.run)" :key="row.label">
                <dt>{{ row.label }}</dt>
                <dd>{{ row.value }}</dd>
              </template>
            </dl>
            <p v-if="formatLimitedNotes({ limited: detail.limited, truncated: detail.truncated, skipped_files: detail.skipped_files, total_events: detail.total_events })" class="rh-note">
              {{ formatLimitedNotes({ limited: detail.limited, truncated: detail.truncated, skipped_files: detail.skipped_files, total_events: detail.total_events }) }}
            </p>
            <div class="rh-events" aria-label="Run timeline">
              <div v-if="(detail.events || []).length === 0" class="rh-muted">No events recorded.</div>
              <div v-for="(ev, idx) in buildRunEventRows(detail.events || [])" :key="idx" class="rh-event-row">
                <span class="rh-event-time">{{ ev.time || '—' }}</span>
                <span class="rh-event-type">{{ ev.type }}</span>
                <span class="rh-event-text">{{ ev.text }}</span>
              </div>
            </div>
          </template>
          <div v-else class="rh-muted">Select a run to view details.</div>
        </div>
      </div>
    </div>
  </AppDialog>
</template>

<style scoped>
.rh-body {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  min-height: 200px;
}
.rh-toolbar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.rh-note {
  font-size: 0.78rem;
  color: var(--text-secondary);
}
.rh-muted {
  font-size: 0.85rem;
  color: var(--text-secondary);
  margin: 0;
}
.rh-error {
  font-size: 0.85rem;
  color: var(--danger);
  margin: 0;
}
.rh-layout {
  display: grid;
  grid-template-columns: minmax(200px, 280px) 1fr;
  gap: 0.75rem;
  min-height: 240px;
}
@media (max-width: 720px) {
  .rh-layout {
    grid-template-columns: 1fr;
  }
}
.rh-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 50vh;
  overflow-y: auto;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  padding: 4px;
}
.rh-run-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  width: 100%;
  padding: 6px 8px;
  text-align: left;
  background: transparent;
  border: none;
  border-radius: var(--radius-sm);
  cursor: pointer;
  font: inherit;
  color: var(--text-primary);
}
.rh-run-item:hover {
  background: var(--surface-hover);
}
.rh-run-item.is-active {
  background: var(--surface-highlight);
}
.rh-run-top {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.8rem;
}
.rh-run-status[data-tone="ok"] { color: var(--ok); font-weight: 600; }
.rh-run-status[data-tone="danger"] { color: var(--danger); font-weight: 600; }
.rh-run-status[data-tone="accent"] { color: var(--accent-text); font-weight: 600; }
.rh-run-status[data-tone="warning"] { color: var(--warning); font-weight: 600; }
.rh-run-status[data-tone="neutral"] { color: var(--text-secondary); }
.rh-run-age {
  font-size: 0.75rem;
  color: var(--text-secondary);
}
.rh-run-id {
  font-size: 0.7rem;
  color: var(--text-secondary);
  font-family: var(--font-mono);
  word-break: break-all;
}
.rh-detail {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.rh-detail-title {
  margin: 0;
  font-size: 0.95rem;
}
.rh-summary {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.25rem 0.75rem;
  margin: 0;
  font-size: 0.82rem;
}
.rh-summary dt {
  color: var(--text-secondary);
}
.rh-summary dd {
  margin: 0;
  color: var(--text-primary);
}
.rh-events {
  border-top: 1px solid var(--border-subtle);
  padding-top: 0.5rem;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  max-height: 40vh;
  overflow-y: auto;
}
.rh-event-row {
  display: grid;
  grid-template-columns: 5.5rem 9rem 1fr;
  gap: 0.5rem;
  font-size: 0.78rem;
  padding: 2px 0;
}
.rh-event-time {
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
.rh-event-type {
  color: var(--text-secondary);
  word-break: break-word;
}
.rh-event-text {
  color: var(--text-primary);
  word-break: break-word;
}
</style>
