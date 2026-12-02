<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { NButton, NInput } from 'naive-ui'
import type { InputInst } from 'naive-ui'
import { ApiError, browseFs, cancelPickDirectory, listWorkspaces, pickDirectory } from '../api'
import { readRecentWorkspaces, recordRecentWorkspace } from '../recents'
import { pathCrumbs, separatorFor } from '../fsPath'
import type { FsEntry, Workspace } from '../types'

/**
 * Folder-finder surface shared by the workspace dialogs: breadcrumbs, an
 * editable path (secondary), a responsive folder list and an explicit
 * confirmation. It is deliberately NOT a modal — the owning dialog renders
 * one NModal around it so the workspace flow never stacks two dialogs.
 */

const props = withDefaults(
  defineProps<{
    /** First listing; empty means the server default (drive roots / cwd). */
    initialPath?: string
    confirmLabel?: string
    busyLabel?: string
    cancelLabel?: string
    /** Optional workspace display name collected before confirmation. */
    nameField?: boolean
    namePlaceholder?: string
    /** The owner's create call is in flight: the finder freezes. */
    busy?: boolean
    /** Error text reported by the owner's create call. */
    serverError?: string | null
    label?: string
  }>(),
  {
    initialPath: '',
    confirmLabel: 'Select this folder',
    busyLabel: 'Working…',
    cancelLabel: 'Cancel',
    nameField: true,
    namePlaceholder: 'Defaults to the folder name',
    busy: false,
    serverError: null,
    label: 'Folder finder',
  },
)

const emit = defineEmits<{
  confirm: [payload: { path: string; name: string }]
  cancel: []
}>()

/** ids for aria-activedescendant; useId may contain characters CSS escapes. */
const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
const nameId = `wsf-name-${uid}`
const listId = `wsf-list-${uid}`

const displayPath = ref('')
const parentPath = ref<string | null>(null)
const entries = ref<FsEntry[]>([])
const truncated = ref(false)
const loading = ref(false)
const ready = ref(false)
const error = ref<string | null>(null)
const pathEditing = ref(false)
const draft = ref('')
const selectedPath = ref<string | null>(null)
const activeIndex = ref(-1)
const name = ref('')
/** MRU workspaces offered as quick picks above the folder list. */
const recentWorkspaces = ref<Workspace[]>([])
/** The path the last listing asked for (`null` = server default), for Retry. */
const lastRequested = ref<string | null>(null)
/** Native folder dialog in flight (the in-app listing stays usable). */
const picking = ref(false)
/** A cancel request for the native dialog is in flight. */
const cancelling = ref(false)
/** Outcome of the last system folder dialog action; cleared on navigation. */
const systemNotice = ref<string | null>(null)
const systemNoticeAlert = ref(false)

const listEl = ref<HTMLElement | null>(null)
const crumbsEl = ref<HTMLElement | null>(null)
const pathInput = ref<InputInst | null>(null)
const pickButtonEl = ref<HTMLButtonElement | null>(null)
const cancelPickEl = ref<HTMLButtonElement | null>(null)

/** Monotonic request token: a slow response from an earlier navigation must
 * never overwrite the listing of a newer one (double-click / Enter spam). */
let loadSeq = 0
/** A system-dialog result is only applied while it is still the newest action. */
let pickSeq = 0
let alive = true

onBeforeUnmount(() => {
  alive = false
  loadSeq += 1
})

function errText(e: unknown): string {
  return e instanceof ApiError ? e.message : String(e)
}

const crumbs = computed(() => pathCrumbs(displayPath.value))
const targetPath = computed(() => selectedPath.value ?? (displayPath.value || null))
const canConfirm = computed(
  () => ready.value && !!targetPath.value && !props.busy && !loading.value && !error.value,
)
const listLabel = computed(() =>
  displayPath.value ? `Folders in ${displayPath.value}` : 'Folders',
)
const activeDescendant = computed(() =>
  activeIndex.value >= 0 ? optionId(activeIndex.value) : undefined,
)

function optionId(index: number): string {
  return `${listId}-${index}`
}

async function scrollCrumbsToTail(): Promise<void> {
  await nextTick()
  const el = crumbsEl.value
  if (el) el.scrollLeft = el.scrollWidth
}

async function load(next?: string, selectPath?: string): Promise<void> {
  const seq = ++loadSeq
  lastRequested.value = next ?? null
  systemNotice.value = null
  systemNoticeAlert.value = false
  loading.value = true
  error.value = null
  try {
    const res = await browseFs(next)
    if (!alive || seq !== loadSeq) return
    displayPath.value = res.path
    parentPath.value = res.parent
    entries.value = res.entries
    truncated.value = res.truncated
    selectedPath.value = selectPath ?? null
    activeIndex.value = -1
    pathEditing.value = false
    ready.value = true
    await scrollCrumbsToTail()
  } catch (e) {
    if (!alive || seq !== loadSeq) return
    error.value = errText(e)
    entries.value = []
    truncated.value = false
    selectedPath.value = null
    activeIndex.value = -1
    ready.value = false
  } finally {
    if (seq === loadSeq && alive) loading.value = false
  }
}

function retry(): void {
  if (props.busy || loading.value) return
  pickSeq += 1
  void load(lastRequested.value ?? undefined)
}

async function onSystemPick(): Promise<void> {
  if (props.busy || loading.value || picking.value) return
  const seq = ++pickSeq
  picking.value = true
  systemNotice.value = null
  systemNoticeAlert.value = false
  await nextTick()
  // The Choose button disables while the dialog is open, so hand focus to the
  // action that is still available.
  cancelPickEl.value?.focus()
  try {
    const result = await pickDirectory(selectedPath.value ?? (displayPath.value || undefined))
    if (!alive || seq !== pickSeq) return
    if (typeof result.path === 'string' && result.path) {
      await load(result.path, result.path)
      if (!alive || seq !== pickSeq) return
      systemNotice.value = 'Selected with the system dialog.'
      systemNoticeAlert.value = false
    } else if (result.cancelled === true) {
      systemNotice.value = 'No folder selected.'
      systemNoticeAlert.value = false
    }
  } catch (e) {
    if (!alive || seq !== pickSeq) return
    if (e instanceof ApiError) {
      if (e.status === 501) {
        systemNotice.value = 'The system folder dialog is not available here — browse below.'
      } else if (e.status === 409) {
        systemNotice.value = 'Another system folder dialog is already open.'
      } else if (e.status === 408) {
        systemNotice.value = 'The system folder dialog timed out.'
      } else {
        systemNotice.value = e.message
      }
    } else {
      systemNotice.value = String(e)
    }
    systemNoticeAlert.value = true
  } finally {
    if (alive) {
      // The cancel button (the focused element while pending) leaves the DOM
      // with the pending state; hand focus back to Choose instead of <body>.
      const cancelHadFocus =
        cancelPickEl.value !== null && document.activeElement === cancelPickEl.value
      picking.value = false
      if (cancelHadFocus) {
        await nextTick()
        pickButtonEl.value?.focus()
      }
    }
  }
}

/**
 * Abort the open system dialog instead of waiting for the 4-minute timeout.
 * The monotonic pick token makes a late pick result stale, so a cancelled
 * dialog can never navigate or overwrite the current folder. A 409 means the
 * dialog already closed on its own: settle quietly and refresh nothing.
 */
async function onSystemCancel(): Promise<void> {
  if (props.busy || !picking.value || cancelling.value) return
  cancelling.value = true
  // This is now the newest system-picker action: any in-flight result is stale.
  pickSeq += 1
  try {
    await cancelPickDirectory()
    if (!alive) return
    picking.value = false
    systemNotice.value = 'System folder dialog cancelled.'
    systemNoticeAlert.value = false
    await nextTick()
    pickButtonEl.value?.focus()
  } catch (e) {
    if (!alive) return
    if (e instanceof ApiError && e.status === 409) {
      // The dialog already closed (dismissed, answered or timed out): the
      // current folder stays intact and there is nothing to refresh.
      picking.value = false
      systemNotice.value = 'The system folder dialog already closed.'
      systemNoticeAlert.value = false
      await nextTick()
      pickButtonEl.value?.focus()
      return
    }
    // The cancel request itself failed: the dialog may still be open, so keep
    // the pending state and let the operator retry.
    systemNotice.value = errText(e)
    systemNoticeAlert.value = true
    await nextTick()
    cancelPickEl.value?.focus()
  } finally {
    if (alive) cancelling.value = false
  }
}

function navigate(path?: string): void {
  if (props.busy) return
  pickSeq += 1
  pathEditing.value = false
  void load(path)
}

function goParent(): void {
  if (props.busy || loading.value) return
  if (parentPath.value === null) return
  navigate(parentPath.value)
}

function goHome(): void {
  if (props.busy || loading.value) return
  navigate(undefined)
}

/** Best-effort MRU quick picks: recent ids resolved against the live workspace list. */
async function loadRecentWorkspaces(): Promise<void> {
  const ids = readRecentWorkspaces()
  if (!ids.length) return
  try {
    const all = await listWorkspaces()
    if (!alive) return
    const byId = new Map(all.map((workspace) => [workspace.id, workspace]))
    const out: Workspace[] = []
    for (const id of ids) {
      const workspace = byId.get(id)
      if (workspace) out.push(workspace)
    }
    recentWorkspaces.value = out
  } catch {
    // quick picks are a convenience; the finder works without them
  }
}

/** Jump to a recent workspace folder and refresh its MRU position. */
function openRecent(workspace: Workspace): void {
  if (props.busy || loading.value) return
  pickSeq += 1
  recordRecentWorkspace(workspace.id)
  navigate(workspace.path)
}

async function startPathEdit(): Promise<void> {
  if (props.busy || loading.value) return
  const base = selectedPath.value ?? displayPath.value
  pathEditing.value = true
  if (!base) {
    draft.value = ''
  } else {
    const sep = separatorFor(base)
    draft.value = base.endsWith(sep) ? base : `${base}${sep}`
  }
  await nextTick()
  pathInput.value?.focus()
}

function commitPath(): void {
  const next = draft.value.trim()
  if (!next || props.busy) return
  pickSeq += 1
  pathEditing.value = false
  void load(next)
  void nextTick(() => listEl.value?.focus())
}

function cancelPathEdit(): void {
  pathEditing.value = false
  void nextTick(() => listEl.value?.focus())
}

function setActive(index: number): void {
  activeIndex.value = index
  selectedPath.value = entries.value[index]?.path ?? null
}

function clearSelection(): void {
  selectedPath.value = null
  activeIndex.value = -1
  listEl.value?.focus()
}

function openSelected(): void {
  if (activeIndex.value >= 0) openRow(activeIndex.value)
}

function onRowClick(index: number): void {
  if (props.busy || loading.value) return
  pathEditing.value = false
  listEl.value?.focus()
  setActive(index)
}

function openRow(index: number): void {
  if (props.busy || loading.value) return
  const entry = entries.value[index]
  if (!entry) return
  navigate(entry.path)
}

function onListKeydown(e: KeyboardEvent): void {
  if (props.busy || loading.value) return
  // Ctrl/Cmd+Enter is the surface-wide confirm, never "open this row".
  if (e.ctrlKey || e.metaKey) return
  const count = entries.value.length
  if (!count) return
  switch (e.key) {
    case 'ArrowDown':
      e.preventDefault()
      setActive(activeIndex.value < 0 ? 0 : Math.min(count - 1, activeIndex.value + 1))
      break
    case 'ArrowUp':
      e.preventDefault()
      setActive(activeIndex.value < 0 ? count - 1 : Math.max(0, activeIndex.value - 1))
      break
    case 'Home':
      e.preventDefault()
      setActive(0)
      break
    case 'End':
      e.preventDefault()
      setActive(count - 1)
      break
    case 'ArrowRight':
    case 'Enter':
      if (activeIndex.value >= 0) {
        e.preventDefault()
        openRow(activeIndex.value)
      }
      break
    case 'ArrowLeft':
      e.preventDefault()
      goParent()
      break
    case ' ':
      if (activeIndex.value >= 0) {
        e.preventDefault()
        setActive(activeIndex.value)
      }
      break
  }
}

/** Ctrl/Cmd+Enter confirms from anywhere in the surface (footer hint). */
function onSurfaceKeydown(e: KeyboardEvent): void {
  if (e.isComposing) return
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault()
    confirm()
  }
}

function confirm(): void {
  if (!canConfirm.value) return
  const path = targetPath.value
  if (!path) return
  emit('confirm', { path, name: name.value.trim() })
}

function onNameEnter(e: KeyboardEvent): void {
  if (e.isComposing || e.ctrlKey || e.metaKey) return
  e.preventDefault()
  confirm()
}

watch(activeIndex, async (index) => {
  if (index < 0) return
  await nextTick()
  listEl.value
    ?.querySelector<HTMLElement>(`#${optionId(index)}`)
    ?.scrollIntoView({ block: 'nearest' })
})

onMounted(() => {
  void nextTick(() => listEl.value?.focus())
  void load(props.initialPath || undefined)
  void loadRecentWorkspaces()
})
</script>

<template>
  <div class="wsf" role="group" :aria-label="label" @keydown="onSurfaceKeydown">
    <div class="wsf-system">
      <div class="wsf-system-main">
        <button
          ref="pickButtonEl"
          type="button"
          class="wsf-system-pick"
          :disabled="busy || loading || picking"
          @click="onSystemPick"
        >
          <svg class="wsf-system-pick-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path
              d="M1.8 4.4c0-.6.4-1 1-1h3l1.3 1.3h5.1c.6 0 1 .4 1 1v6c0 .6-.4 1-1 1h-9.4c-.6 0-1-.4-1-1z"
              fill="none"
              stroke="currentColor"
              stroke-width="1.2"
              stroke-linejoin="round"
            />
          </svg>
          <span>{{ picking ? 'Waiting for the dialog…' : 'Choose folder…' }}</span>
        </button>
        <button
          v-if="picking"
          ref="cancelPickEl"
          type="button"
          class="wsf-system-cancel"
          :disabled="busy || cancelling"
          @click="onSystemCancel"
        >
          Cancel the system folder dialog
        </button>
        <p class="wsf-system-hint">Opens the system folder dialog — you can create a new folder there.</p>
      </div>
      <p v-if="picking" class="wsf-system-notice" role="status">
        Waiting for the system folder dialog… Cancel stops waiting without changing the current folder.
      </p>
      <p
        v-else-if="systemNotice"
        class="wsf-system-notice"
        :class="{ 'is-alert': systemNoticeAlert }"
        :role="systemNoticeAlert ? 'alert' : 'status'"
      >
        {{ systemNotice }}
      </p>
    </div>

    <section
      v-if="recentWorkspaces.length"
      class="wsf-recents"
      role="group"
      aria-label="Recent workspaces"
    >
      <span class="wsf-recents-label">Recent</span>
      <div class="wsf-recents-list">
        <button
          v-for="workspace in recentWorkspaces"
          :key="workspace.id"
          type="button"
          class="wsf-recent"
          :class="{ 'is-current': displayPath === workspace.path }"
          :title="workspace.path"
          :aria-label="`Recent workspace ${workspace.name} — ${workspace.path}`"
          :aria-current="displayPath === workspace.path ? 'location' : undefined"
          :disabled="busy || loading"
          @click="openRecent(workspace)"
        >
          <svg class="wsf-recent-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.2" />
            <path
              d="M8 4.8V8l2.2 1.3"
              fill="none"
              stroke="currentColor"
              stroke-width="1.2"
              stroke-linecap="round"
            />
          </svg>
          <span class="wsf-recent-name">{{ workspace.name }}</span>
        </button>
      </div>
    </section>

    <div class="wsf-nav">
      <button
        type="button"
        class="wsf-icon-btn"
        aria-label="Parent folder"
        title="Parent folder"
        :disabled="parentPath === null || busy || loading"
        @click="goParent"
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path
            d="M8 3v10M4.5 6.5 8 3l3.5 3.5"
            fill="none"
            stroke="currentColor"
            stroke-width="1.4"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
      <button
        type="button"
        class="wsf-icon-btn"
        aria-label="Home"
        title="Home — drives on Windows, the server working directory elsewhere"
        :disabled="busy || loading"
        @click="goHome"
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path
            d="M2.5 7.2 8 2.8l5.5 4.4M4 6.6v6.1h8V6.6"
            fill="none"
            stroke="currentColor"
            stroke-width="1.3"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
      <nav ref="crumbsEl" class="wsf-crumbs" aria-label="Folder path">
        <template v-if="pathEditing">
          <n-input
            ref="pathInput"
            v-model:value="draft"
            class="wsf-path-input"
            size="small"
            placeholder="Enter an absolute folder path"
            :input-props="{ 'aria-label': 'Folder path' }"
            :disabled="busy"
            @keydown.enter.prevent="commitPath"
            @keydown.esc.stop="cancelPathEdit"
          />
          <n-button
            size="tiny"
            attr-type="button"
            :disabled="!draft.trim() || busy"
            @click="commitPath"
          >
            Go
          </n-button>
        </template>
        <template v-else>
          <span v-if="!crumbs.length" class="wsf-crumb-static">Drives</span>
          <template v-for="(crumb, index) in crumbs" :key="crumb.path">
            <span v-if="index > 0" class="wsf-crumb-sep" aria-hidden="true">
              <svg viewBox="0 0 16 16" focusable="false">
                <path
                  d="m6.5 3.5 4.5 4.5-4.5 4.5"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.4"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </span>
            <button
              type="button"
              class="wsf-crumb"
              :aria-current="index === crumbs.length - 1 ? 'page' : undefined"
              :disabled="busy || loading"
              @click="navigate(crumb.path)"
            >
              {{ crumb.label }}
            </button>
          </template>
        </template>
      </nav>
      <button
        v-if="!pathEditing"
        type="button"
        class="wsf-icon-btn"
        aria-label="Edit path"
        title="Edit path"
        :disabled="busy || loading"
        @click="startPathEdit"
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path
            d="m3 13 7.9-7.9M9.4 3.6l3 3"
            fill="none"
            stroke="currentColor"
            stroke-width="1.3"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
    </div>

    <div
      :id="listId"
      ref="listEl"
      class="wsf-list"
      :class="{ 'is-loading': loading && entries.length > 0 }"
      role="listbox"
      tabindex="0"
      :aria-label="listLabel"
      :aria-busy="loading"
      :aria-activedescendant="activeDescendant"
      @keydown="onListKeydown"
    >
      <div v-if="loading && !entries.length" class="wsf-status" role="status">
        <span class="wsf-spinner" aria-hidden="true" />
        <p>Loading folders…</p>
      </div>
      <div v-else-if="error" class="wsf-status wsf-status-error" role="alert">
        <p>{{ error }}</p>
        <n-button size="small" attr-type="button" :disabled="busy" @click="retry">
          Retry
        </n-button>
      </div>
      <div v-else-if="!entries.length" class="wsf-status">
        <p>No subfolders here.</p>
        <p class="wsf-status-hint">You can still select this folder.</p>
      </div>
      <template v-else>
        <div
          v-for="(entry, index) in entries"
          :id="optionId(index)"
          :key="entry.path"
          class="wsf-row"
          :class="{ 'is-selected': selectedPath === entry.path, 'is-active': activeIndex === index }"
          role="option"
          :aria-selected="selectedPath === entry.path"
          @click="onRowClick(index)"
          @dblclick="openRow(index)"
        >
          <svg class="wsf-row-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path
              d="M1.8 4.4c0-.6.4-1 1-1h3l1.3 1.3h5.1c.6 0 1 .4 1 1v6c0 .6-.4 1-1 1h-9.4c-.6 0-1-.4-1-1z"
              fill="none"
              stroke="currentColor"
              stroke-width="1.2"
              stroke-linejoin="round"
            />
          </svg>
          <span class="wsf-entry-name">{{ entry.name }}</span>
          <svg class="wsf-chevron" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path
              d="m6.5 3.5 4.5 4.5-4.5 4.5"
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </div>
      </template>
    </div>

    <div class="wsf-meta">
      <span v-if="loading && entries.length" role="status">Loading…</span>
      <span v-else-if="truncated">Listing truncated — showing the first folders.</span>
      <span v-else />
      <span class="wsf-hint-inline">Double-click or Enter opens a folder</span>
    </div>

    <div class="wsf-current" aria-live="polite">
      <span class="wsf-current-label">
        {{ selectedPath ? 'Selected folder' : 'Current folder' }}
      </span>
      <span class="wsf-current-path" :title="targetPath ?? undefined">
        {{ targetPath ?? 'Choose a drive' }}
      </span>
      <button
        v-if="selectedPath"
        type="button"
        class="wsf-clear"
        aria-label="Open selected folder"
        :disabled="busy || loading"
        @click="openSelected"
      >
        Open
      </button>
      <button
        v-if="selectedPath"
        type="button"
        class="wsf-clear"
        :disabled="busy || loading"
        @click="clearSelection"
      >
        Clear
      </button>
    </div>

    <div v-if="nameField" class="wsf-name">
      <label class="wsf-name-label" :for="nameId">
        Workspace name <span>(optional)</span>
      </label>
      <n-input
        v-model:value="name"
        size="small"
        :input-props="{ id: nameId }"
        :placeholder="namePlaceholder"
        :disabled="busy"
        @keydown.enter="onNameEnter"
      />
    </div>

    <p v-if="serverError" class="modal-error" role="alert">{{ serverError }}</p>

    <div class="wsf-actions">
      <span class="wsf-hint">↑↓ select · → open · ← up · Enter open · Ctrl+Enter confirm</span>
      <div class="wsf-action-buttons">
        <n-button attr-type="button" :disabled="busy" @click="emit('cancel')">
          {{ cancelLabel }}
        </n-button>
        <n-button
          attr-type="button"
          type="primary"
          :disabled="!canConfirm"
          :loading="busy"
          @click="confirm"
        >
          {{ busy ? busyLabel : confirmLabel }}
        </n-button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.wsf {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 0.55rem;
  min-height: 0;
}

.wsf-system {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 0.3rem;
  padding: 0.55rem 0.65rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-raised, transparent);
}

.wsf-system-main {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.55rem var(--space-3);
}

.wsf-system-pick {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 0.45rem;
  min-height: 2rem;
  padding: 0.45rem 0.8rem;
  border: 1px solid var(--accent);
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  color: var(--accent-text);
  font: inherit;
  font-size: 0.84rem;
  font-weight: 600;
  cursor: pointer;
}

.wsf-system-pick:hover:not(:disabled) {
  background: var(--surface-hover);
  border-color: var(--accent-text);
}

.wsf-system-pick:disabled {
  opacity: 0.55;
  cursor: default;
}

.wsf-system-pick-icon {
  flex: none;
  width: 1rem;
  height: 1rem;
}

.wsf-system-cancel {
  display: inline-flex;
  flex: none;
  align-items: center;
  min-height: 2rem;
  padding: 0.45rem 0.8rem;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 0.84rem;
  font-weight: 600;
  cursor: pointer;
}

.wsf-system-cancel:hover:not(:disabled) {
  background: var(--surface-hover);
}

.wsf-system-cancel:disabled {
  opacity: 0.55;
  cursor: default;
}

.wsf-system-hint {
  flex: 1;
  min-width: 12rem;
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.76rem;
  line-height: 1.35;
}

.wsf-system-notice {
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.76rem;
}

.wsf-system-notice.is-alert {
  color: var(--danger);
}

/* MRU workspace quick picks: one compact chip row above the breadcrumbs. */
.wsf-recents {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.45rem;
  min-width: 0;
  padding: 0 0.15rem;
}

.wsf-recents-label {
  flex: none;
  color: var(--text-secondary);
  font-size: 0.72rem;
  font-weight: 600;
  letter-spacing: 0.01em;
}

.wsf-recents-list {
  display: flex;
  flex: 1;
  gap: 0.3rem;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}

.wsf-recents-list::-webkit-scrollbar {
  display: none;
}

.wsf-recent {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 0.3rem;
  max-width: 14rem;
  height: 1.9rem;
  padding: 0 0.55rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 0.78rem;
  cursor: pointer;
}

.wsf-recent:hover:not(:disabled) {
  background: var(--surface-hover);
  border-color: var(--border-strong);
}

.wsf-recent.is-current {
  border-color: var(--accent);
  color: var(--accent-text);
}

.wsf-recent:disabled {
  opacity: 0.5;
  cursor: default;
}

.wsf-recent-icon {
  flex: none;
  width: 0.85rem;
  height: 0.85rem;
  color: var(--text-secondary);
}

.wsf-recent.is-current .wsf-recent-icon {
  color: var(--accent-text);
}

.wsf-recent-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wsf-nav {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.15rem;
  min-width: 0;
  padding: 0.12rem 0.2rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
}

.wsf-icon-btn {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 1.8rem;
  height: 1.8rem;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}

.wsf-icon-btn svg {
  width: 1rem;
  height: 1rem;
}

.wsf-icon-btn:hover:not(:disabled) {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.wsf-icon-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.wsf-crumbs {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 0.1rem;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}

.wsf-crumbs::-webkit-scrollbar {
  display: none;
}

.wsf-crumb {
  flex: none;
  max-width: 11rem;
  padding: 0.1rem var(--space-1);
  overflow: hidden;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  font-size: 0.82rem;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.wsf-crumb:hover:not(:disabled) {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.wsf-crumb[aria-current='page'] {
  color: var(--text-primary);
  font-weight: 600;
}

.wsf-crumb:disabled {
  opacity: 0.65;
  cursor: default;
}

.wsf-crumb-sep {
  display: inline-flex;
  flex: none;
  color: var(--text-secondary);
  opacity: 0.65;
}

.wsf-crumb-sep svg {
  width: 0.7rem;
  height: 0.7rem;
}

.wsf-crumb-static {
  padding: 0 0.3rem;
  color: var(--text-secondary);
  font-size: 0.82rem;
  white-space: nowrap;
}

.wsf-path-input {
  flex: 1;
  min-width: 0;
}

.wsf-list {
  flex: 1;
  align-content: start;
  display: grid;
  gap: 0.125rem;
  min-height: 4.5rem;
  padding: 0.3rem;
  overflow-y: auto;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  grid-template-columns: repeat(auto-fill, minmax(11.5rem, 1fr));
  outline: none;
}

.wsf-list:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.wsf-list.is-loading {
  opacity: 0.55;
}

.wsf-row {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  min-width: 0;
  padding: 0.4rem var(--space-2);
  border-radius: var(--radius-sm);
  font-size: 0.85rem;
  cursor: pointer;
  user-select: none;
}

.wsf-row:hover {
  background: var(--surface-hover);
}

.wsf-row.is-selected {
  background: var(--accent-soft);
}

.wsf-row.is-active {
  box-shadow: inset 0 0 0 1.5px var(--accent);
}

.wsf-row-icon {
  flex: none;
  width: 1rem;
  height: 1rem;
  color: var(--text-secondary);
}

.wsf-row.is-selected .wsf-row-icon {
  color: var(--accent-text);
}

.wsf-entry-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wsf-chevron {
  flex: none;
  width: 0.75rem;
  height: 0.75rem;
  color: var(--text-secondary);
  opacity: 0;
}

.wsf-row:hover .wsf-chevron {
  opacity: 0.8;
}

.wsf-status {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.45rem;
  padding: 1.6rem var(--space-4);
  color: var(--text-secondary);
  font-size: 0.85rem;
  text-align: center;
  grid-column: 1 / -1;
}

.wsf-status p {
  margin: 0;
}

.wsf-status-hint {
  font-size: 0.78rem;
  opacity: 0.85;
}

.wsf-status-error {
  color: var(--danger);
}

.wsf-spinner {
  width: 0.9rem;
  height: 0.9rem;
  border: 2px solid var(--border-strong);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: wsf-spin 0.8s linear infinite;
}

@keyframes wsf-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .wsf-spinner {
    animation: none;
  }
}

.wsf-meta {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  min-height: 0.9rem;
  padding: 0 0.15rem;
  color: var(--text-secondary);
  font-size: 0.72rem;
}

.wsf-hint-inline {
  margin-left: auto;
}

.wsf-current {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.45rem;
  min-width: 0;
  font-size: 0.78rem;
}

.wsf-current-label {
  flex: none;
  color: var(--text-secondary);
}

.wsf-current-path {
  min-width: 0;
  overflow: hidden;
  color: var(--text-primary);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 0.76rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wsf-clear {
  flex: none;
  padding: 0.1rem var(--space-1);
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--accent-text);
  font-size: 0.76rem;
  cursor: pointer;
}

.wsf-clear:hover:not(:disabled) {
  background: var(--surface-hover);
}

.wsf-name {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: var(--space-1);
}

.wsf-name-label {
  color: var(--text-secondary);
  font-size: 0.78rem;
}

.wsf-name-label span {
  opacity: 0.8;
}

.wsf-actions {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
}

.wsf-hint {
  margin-right: auto;
  color: var(--text-secondary);
  font-size: 0.72rem;
}

.wsf-action-buttons {
  display: flex;
  gap: var(--space-2);
  margin-left: auto;
}

@media (max-width: 720px) {
  .wsf-hint,
  .wsf-hint-inline {
    display: none;
  }
}

@media (max-width: 480px) {
  .wsf-list {
    grid-template-columns: 1fr;
  }

  .wsf-action-buttons {
    width: 100%;
    justify-content: flex-end;
  }
}
</style>