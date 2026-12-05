<script setup lang="ts">
/**
 * "Recently deleted…" dialog: shows restorable trashed sessions. Read-only
 * unless the operator explicitly restores or permanently deletes an entry.
 * Old backends that do not expose the trash routes degrade to an honest
 * unsupported state (404).
 */
import { onMounted, ref } from 'vue'
import { NButton } from 'naive-ui'
import { ApiError, listSessionTrash, purgeSessionTrashEntry, restoreSessionTrash } from '../api'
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
} from '../trashView'
import type { TrashViewEntry } from '../trashView'
import AppDialog from './AppDialog.vue'
import { errorText } from '../errorText'

const emit = defineEmits<{
  close: []
  /** Sessions changed (restore/purge) — the shell should refresh the session list. */
  changed: []
  notice: [message: string]
}>()

const loading = ref(false)
const unsupported = ref(false)
const error = ref<string | null>(null)
const entries = ref<TrashViewEntry[]>([])
const busyId = ref<string | null>(null)
/** Per-entry confirmation for permanent delete; no accidental default. */
const confirmPurgeId = ref<string | null>(null)

function errStatus(e: unknown): number | undefined {
  return e instanceof ApiError ? e.status : undefined
}

function errDetail(e: unknown): string {
  return errorText(e)
}

async function refresh(): Promise<void> {
  if (loading.value) return
  loading.value = true
  error.value = null
  confirmPurgeId.value = null
  try {
    const res = await listSessionTrash()
    const rawEntries = Array.isArray(res?.entries) ? res.entries : []
    entries.value = sortTrashEntriesNewestFirst(
      rawEntries.map(normalizeTrashEntry).filter((e): e is TrashViewEntry => e !== null),
    )
    unsupported.value = false
  } catch (e) {
    const status = errStatus(e)
    if (status === 404) {
      unsupported.value = true
      entries.value = []
      error.value = null
    } else {
      error.value = trashListLoadFailureMessage(status)
    }
  } finally {
    loading.value = false
  }
}

async function restore(entry: TrashViewEntry): Promise<void> {
  if (busyId.value) return
  busyId.value = entry.id
  error.value = null
  confirmPurgeId.value = null
  try {
    const result = await restoreSessionTrash(entry.id)
    entries.value = entries.value.filter((e) => e.id !== entry.id)
    emit('changed')
    emit('notice', trashRestoredNotice(result?.name ?? entry.name))
  } catch (e) {
    const status = errStatus(e)
    const detail = errDetail(e)
    if (status === 404) {
      await refresh()
      if (!unsupported.value) error.value = trashEntryMissingMessage()
    } else {
      error.value = trashRestoreFailureMessage(status, detail)
    }
  } finally {
    busyId.value = null
  }
}

function askPurge(entry: TrashViewEntry): void {
  if (busyId.value) return
  confirmPurgeId.value = confirmPurgeId.value === entry.id ? null : entry.id
}

async function purge(entry: TrashViewEntry): Promise<void> {
  if (busyId.value) return
  if (confirmPurgeId.value !== entry.id) return
  busyId.value = entry.id
  error.value = null
  try {
    await purgeSessionTrashEntry(entry.id)
    entries.value = entries.value.filter((e) => e.id !== entry.id)
    confirmPurgeId.value = null
    emit('changed')
  } catch (e) {
    const status = errStatus(e)
    const detail = errDetail(e)
    if (status === 404) {
      await refresh()
      if (!unsupported.value) error.value = trashEntryMissingMessage()
    } else {
      error.value = trashPurgeFailureMessage(status, detail)
    }
  } finally {
    busyId.value = null
  }
}

onMounted(() => {
  void refresh()
})
</script>

<template>
  <AppDialog
    :show="true"
    title="Recently deleted"
    size="md"
    @close="emit('close')"
  >
    <div class="trash-dialog">
      <div class="trash-toolbar">
        <p class="trash-hint">Deleted sessions can be restored or permanently removed.</p>
        <NButton size="small" :loading="loading" :disabled="loading || busyId !== null" @click="refresh">
          Refresh
        </NButton>
      </div>

      <p v-if="unsupported" class="trash-state" role="status">{{ trashUnsupportedMessage() }}</p>
      <p v-else-if="error" class="trash-error" role="alert">{{ error }}</p>

      <div v-if="!unsupported && !loading && entries.length === 0 && !error" class="trash-state" role="status">
        No recently deleted sessions.
      </div>

      <ul v-if="!unsupported && entries.length > 0" class="trash-list">
        <li v-for="entry in entries" :key="entry.id" class="trash-row">
          <div class="trash-meta">
            <div class="trash-name" :title="entry.name">{{ entry.name }}</div>
            <div class="trash-details">
              <span>{{ formatTrashDeletedAt(entry.deletedAt) }}</span>
              <span aria-hidden="true">·</span>
              <span>{{ formatTrashBytes(entry.bytes) }}</span>
            </div>
          </div>
          <div class="trash-actions">
            <NButton
              size="small"
              :disabled="busyId !== null"
              :loading="busyId === entry.id && confirmPurgeId !== entry.id"
              @click="restore(entry)"
            >
              Restore
            </NButton>
            <NButton
              v-if="confirmPurgeId === entry.id"
              size="small"
              type="error"
              secondary
              :disabled="busyId !== null"
              :loading="busyId === entry.id"
              @click="purge(entry)"
            >
              Confirm delete permanently
            </NButton>
            <NButton
              v-else
              size="small"
              quaternary
              :disabled="busyId !== null"
              @click="askPurge(entry)"
            >
              Delete permanently
            </NButton>
          </div>
        </li>
      </ul>
    </div>
  </AppDialog>
</template>

<style scoped>
.trash-dialog {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.trash-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.trash-hint,
.trash-state,
.trash-error {
  margin: 0;
  font-size: 0.8rem;
  color: var(--text-secondary);
}

.trash-error {
  color: var(--danger, #d14343);
}

.trash-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  max-height: min(50vh, 28rem);
  overflow: auto;
}

.trash-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-2) 0;
  border-bottom: 1px solid var(--border-subtle);
}

.trash-row:last-child {
  border-bottom: none;
}

.trash-meta {
  min-width: 0;
  flex: 1;
}

.trash-name {
  font-size: 0.84rem;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.trash-details {
  display: flex;
  gap: 0.35rem;
  font-size: 0.74rem;
  color: var(--text-secondary);
  margin-top: 0.15rem;
}

.trash-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--space-2);
  flex: none;
}
</style>