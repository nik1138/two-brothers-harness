<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { NButton, NConfigProvider, NMessageProvider, NPopover, darkTheme, lightTheme } from 'naive-ui'
import { accentThemeOverrides, darkThemeOverrides, themeOverrides } from './theme'
import {
  applyThemeAttribute,
  readThemeMode,
  resolveDark,
  saveThemeMode,
} from './themeMode'
import type { ThemeMode } from './themeMode'
import { applyDensityAttribute, readDensity, saveDensity } from './density'
import type { Density } from './density'
import { applyAccentAttribute, applyRoleThemeAttribute, readUiPrefs, saveUiPrefs } from './uiPrefs'
import type { AccentTheme, RoleTheme, UiPrefs } from './uiPrefs'
import {
  ApiError,
  answerRunApproval,
  answerRunQuestion,
  appliedApprovalScope,
  approvalOutcomeNotice,
  compactSession,
  createSession,
  forkSession,
  getRun,
  getSession,
  getSessionRuntimeEvents,
  getSubagent,
  getSettings,
  getMcpStatus,
  listCommands,
  listRuns,
  listSessionSubagents,
  listSessions,
  listWorkspaces,
  previewRunUndo,
  reorderWorkspaces,
  restoreSessionTrash,
  setSessionArchived,
  setSessionPinned,
  setSessionWorkspace,
  startRun,
  steerRun,
  forceQueuedRun as apiForceQueuedRun,
  promoteQueuedRun as apiPromoteQueuedRun,
  stopRun,
} from './api'
import type { AppliedApprovalScope, ApprovalScope } from './api'
import type {
  BaseCommand,
  CommandInfo,
  Envelope,
  RoleSettingsView,
  RunEvent,
  RunCost,
  RunCostByRole,
  RunMode,
  RunProvider,
  RunRecord,
  RunStatus,
  RunUsage,
  RunUsageByRole,
  SessionInfo,
  SessionRewindResult,
  SessionTrashRef,
  SettingsView,
  SubagentDetail,
  SubagentInfo,
  TokenEvent,
  Workspace,
  McpStatus,
} from './types'
import {
  EMPTY_QUEUE_VIEW,
  queueNextFailureNotice,
  queueNextNotice,
  withQueuedRun,
  withoutRun,
} from './queueState'
import type { SessionQueueView } from './queueState'
import { isBaseCommandAction } from './basecommands'
import type { ComposerCommandRequest } from './basecommands'
import {
  addCallUsage,
  normalizeUsageByRole,
  roleUsageViews,
} from './usageByRole'
import { canUseStopGesture, isStopGesture } from './composerKeys'
import {
  steeredNotice,
  steerAvailability,
  steerFailureNotice,
  steerTextError,
  shellSteeringDropNotice,
  canForceQueued,
  queuedForceNotice,
  forceQueueFailureNotice,
} from './steering'
import { formatCompactionWarning } from './compactionNotice'
import {
  operatorTurnIndexes,
  rewindActionFor,
  rewindOutcomeNotice,
  rewindPreview,
} from './sessionRewind'
import type { RewindAction, RewindConfirmationTarget } from './sessionRewind'
import {
  FORK_FROM_HERE_LABEL,
  forkAvailability,
  forkFailureNotice,
  forkFromHereConfirmation,
  forkRequestBody,
  forkSuccessNotice,
} from './sessionFork'
import type { ForkAvailability } from './sessionFork'
import {
  trashRestoreFailureMessage,
  trashRestoredNotice,
} from './trashView'
import {
  UNDO_ACTION_LABEL,
  undoActionHint,
  undoApplyNotice,
  undoFailureNotice,
  undoUnavailableNotice,
} from './runUndo'
import type { RunUndoApplyResult, RunUndoPreview } from './runUndo'
import {
  bindingLabel,
  detectBindingPlatform,
  matchesBinding,
  readKeybindings,
} from './keybindings'
import type { Keybindings } from './keybindings'
import { projectEnvelopes, sessionTitle, taskOf } from './chat'
import { downloadSessionExport } from './download'
import { buildPaletteItems, PALETTE_SESSION_PREFIX, PALETTE_WORKSPACE_PREFIX } from './palette'
import type { PaletteItem } from './palette'
import { contentItemSession } from './search'
import { isSameOrder, moveWorkspaceId } from './workspaceOrder'
import {
  canStartRun,
  contextWorkspaceId,
  isSelectWorkspaceMessage,
  normalizeWorkspaceId,
  runWorkspaceForSession,
} from './workspaceContext'
import {
  STREAMING_MAX_CHARS,
  applyRuntimeEvent,
  applyToken,
  createStreamingState,
  hasStreamingDraft,
  isTokenEvent,
  resetStreaming,
  streamingBlocks,
} from './streaming'
import type { StreamingState } from './streaming'
import {
  changedFilesOf,
  mergeTimeline,
  projectRuntimeEvents,
  runtimeDedupeKey,
  todosOf,
} from './runtime'
import type { ApprovalItem, PromptAuditItem } from './runtime'
import {
  deriveSessionStatus,
  loadLastSeen,
  markSessionSeen,
  pollRunSnapshot,
  pollSessionList,
  pruneLastSeen,
  RunRecordLedger,
  saveLastSeen,
  shouldApplyTerminalProjections,
} from './sessionStatus'
import { rollbackArchivedSession } from './archivedView'
import { rollbackPinnedSession } from './sessionSort'
import type {
  CompletedRunInfo,
  LastRunInfo,
  LastSeenMap,
  RunRecordAcceptance,
  RunRecordOrderHints,
  SessionStatusKind,
  SessionStatusView,
} from './sessionStatus'
import { tabTitle } from './tabTitle'
import type { TabTitleStatus } from './tabTitle'
import {
  pruneRecentWorkspaces,
  pushRecentWorkspace,
  readRecentWorkspaces,
  recordRecentWorkspace,
} from './recents'
import Sidebar from './components/Sidebar.vue'
import ChatView from './components/ChatView.vue'
import Composer from './components/Composer.vue'
import ErrorToast from './components/ErrorToast.vue'
import SettingsDialog from './components/SettingsDialog.vue'
import WorkspaceDialog from './components/WorkspaceDialog.vue'
import WorkspaceRenameDialog from './components/WorkspaceRenameDialog.vue'
import NewSessionDialog from './components/NewSessionDialog.vue'
import WorkspaceStartPrompt from './components/WorkspaceStartPrompt.vue'
import DiffReview from './components/DiffReview.vue'
import ApprovalCard from './components/ApprovalCard.vue'
import QuestionCard from './components/QuestionCard.vue'
import QueueDock from './components/QueueDock.vue'
import RewindDialog from './components/RewindDialog.vue'
import AppDialog from './components/AppDialog.vue'
import RunUndoDialog from './components/RunUndoDialog.vue'
import RecentlyDeletedDialog from './components/RecentlyDeletedDialog.vue'
import TodoPanel from './components/TodoPanel.vue'
import UsageFooter from './components/UsageFooter.vue'
import CommandPalette from './components/CommandPalette.vue'
import ShortcutHelpDialog from './components/ShortcutHelpDialog.vue'
import SessionStatusDialog from './components/SessionStatusDialog.vue'
import RunHistoryDialog from './components/RunHistoryDialog.vue'
import PermissionInfoDialog from './components/PermissionInfoDialog.vue'
import AppIcon from './components/AppIcon.vue'
import WelcomeHero from './components/WelcomeHero.vue'
import type { HeroStarter } from './components/WelcomeHero.vue'
import SubagentView from './components/SubagentView.vue'
import {
  applySubagentApprovalDetailEvent,
  applySubagentApprovalEvent,
  applySubagentDetailEvent,
  applySubagentEvent,
  helperUsageHeaderLabel,
  helperUsageTotals,
  runningSubagentCount,
  subagentActivityText,
  subagentElapsed,
  subagentStatusLabel,
  subagentTokenLabel,
} from './subagents'

const sessions = ref<SessionInfo[]>([])
const workspaces = ref<Workspace[]>([])
const workspaceFilter = ref<string>('all')
const selected = ref<string | null>(null)
const runHistorySession = ref<SessionInfo | null>(null)
/**
 * Workspace picked in the in-place "select a workspace to start" prompt. Kept
 * visible while a bind request is in flight and after it fails (an error never
 * clears the operator's selection); reset on a session switch.
 */
const pendingWorkspaceId = ref<string | null>(null)
/** Session the in-flight bind (`PATCH /api/sessions/{name}`) targets. */
const bindingSession = ref<string | null>(null)
/** One bounded bind error, rendered inside the prompt instead of a toast. */
const workspaceBindError = ref<string | null>(null)
/**
 * The backend refused a run with the documented no-workspace 400. The prompt
 * stays up until a bind succeeds, even when the cached list claimed a link.
 */
const workspacePromptForced = ref(false)
/**
 * Workspace links this tab learned from responses the sessions list has not
 * picked up yet (a bind PATCH or an accepted run on a fresh session). Removed
 * by the next refresh that reports the same link.
 */
const sessionWorkspaceOverrides = ref<Record<string, string>>({})
const events = ref<Envelope[]>([])
/**
 * Opaque exact-byte revision that belongs to `events`. Every event replacement
 * or live append goes through these helpers so a stale token can never survive
 * a transcript change. Only a session-detail response may supply a revision.
 */
const sessionRevision = ref<string | null>(null)
function replaceSessionEvents(next: Envelope[], revision: string | null = null): void {
  events.value = next
  sessionRevision.value = revision
}
function appendSessionEvent(next: Envelope): void {
  replaceSessionEvents([...events.value, next], null)
}
/** Runtime sidecar events (tool calls, approvals) for the selected session. */
const runtimeEvents = ref<RunEvent[]>([])
/** Helper subagents for the selected session (remote + live tree). */
const subagents = ref<SubagentInfo[]>([])
const subagentsOpen = ref(false)
/** The child transcript currently open in the drawer, if any. */
const viewedSubagent = ref<SubagentDetail | null>(null)
const subagentLoading = ref(false)
const subagentError = ref('')
/** The drawer's exposed follow-up-draft guard (Escape never discards typed text). */
const subagentViewRef = ref<InstanceType<typeof SubagentView> | null>(null)
const runningSubagents = computed(() => runningSubagentCount(subagents.value))
/**
 * The settled token aggregate for the helper tree header (slice C): counts
 * over every row, tokens over the settled ones only. Deliberately no cost —
 * the web has no price table and must not grow one.
 */
const subagentTotals = computed(() => helperUsageTotals(subagents.value))
const subagentHeaderLabel = computed(() => helperUsageHeaderLabel(subagentTotals.value))
/** One-second clock while a child runs, so its duration stays truthful. */
const subagentClock = ref(Date.now())
let subagentTimer: ReturnType<typeof setInterval> | null = null
watch(
  runningSubagents,
  (count) => {
    if (subagentTimer !== null) {
      clearInterval(subagentTimer)
      subagentTimer = null
    }
    if (count > 0) {
      subagentClock.value = Date.now()
      subagentTimer = setInterval(() => {
        subagentClock.value = Date.now()
      }, 1_000)
    }
  },
  { immediate: true },
)
const loading = ref(false)
interface LiveRun {
  run_id: string
  session: string
  status: RunStatus
}
/** Every live run known to this app, keyed by session — the backend pool may
 * run several sessions at once. The entry is the session's current run (the
 * FIFO head: running/waiting, else the queued head), never a queued tail. */
const liveRuns = ref<Record<string, LiveRun>>({})
/** Per-session active-run projection from the latest pool snapshot: the current
 * run plus the bounded FIFO of submissions queued behind it (queue dock). */
const queueBySession = ref<Record<string, SessionQueueView>>({})
/** Queued-run cancel requests in flight, keyed by run id (rows stay focusable). */
const queueStopping = ref<Record<string, boolean>>({})
/** Queued-run force requests in flight, keyed by run id. */
const queueForcing = ref<Record<string, boolean>>({})
/** Queued-run "Run next" promote requests in flight, keyed by run id. */
const queueNexting = ref<Record<string, boolean>>({})
const queueForceable = computed(() => canForceQueued(queueView.value.current?.status))
/** Live token draft of the followed run (ephemeral SSE `token` frames). */
const streamingState = ref<StreamingState>(createStreamingState())
/** Render-ready live draft; null sections are not shown by ChatView. */
const streamingView = computed(() => streamingBlocks(streamingState.value))
/** The run this app follows: the live run of the selected session, if any.
 * Footer, stop, and the event stream all target this run; runs on other
 * sessions keep running in the background and only appear in liveRuns. */
const activeRun = computed<LiveRun | null>(() =>
  selected.value ? (liveRuns.value[selected.value] ?? null) : null,
)
/** Newest known run record of the selected session (the /status route line). */
const selectedLastRun = computed<LastRunInfo | null>(() =>
  selected.value ? (lastRunBySession.value[selected.value] ?? null) : null,
)
/** Selected session's live queue: current run + rows queued behind it. */
const queueView = computed<SessionQueueView>(() =>
  selected.value
    ? (queueBySession.value[selected.value] ?? EMPTY_QUEUE_VIEW)
    : EMPTY_QUEUE_VIEW,
)
/** Submissions already waiting behind the selected session's current run. */
const queuedCount = computed(() => queueView.value.queuedCount)
/**
 * Polite, persistent announcement for queue changes. It is always mounted, so
 * screen readers hear a queued submission even when the dock itself is only
 * just appearing (a freshly inserted live region is often not announced).
 */
const queueAnnouncement = computed(() => {
  const count = queuedCount.value
  if (count === 0) return ''
  return count === 1
    ? '1 task queued — it starts after the current run finishes.'
    : `${count} tasks queued — they start after the current run finishes.`
})
/** Outcome of the last composer submission; the draft clears only on `accepted`. */
const submitResult = ref<{ token: number; accepted: boolean } | null>(null)
/**
 * Outcome of the last steer request (wave 23). Like `submitResult`, the
 * composer clears its draft only when the backend accepted the steer; a
 * rejection keeps the text so the operator can fix and retry.
 */
const steerResult = ref<{ token: number; accepted: boolean } | null>(null)
/** Pending steer count echoed by the last accepted steer (honest composer copy). */
const steerPending = ref(0)
/**
 * Run a stop request is currently unwinding, by run id. Keyed (not a plain
 * boolean) so stopping run A can never disable the Stop control or label the
 * activity line of session B after a switch.
 */
const stoppingRunId = ref<string | null>(null)
/** True while a stop request is in flight for the run currently followed. */
const stopping = computed(
  () => stoppingRunId.value !== null && stoppingRunId.value === activeRun.value?.run_id,
)
const errors = ref<string[]>([])
/** One submitted run request, retained so a failure can be retried verbatim. */
interface RunRequestState {
  task: string
  mode: RunMode
  provider: RunProvider | null
  session: string | null
  workspace_id: string | null
}
/** Submitted request per run id, so a failed run is retried with its own task
 * (a queued submission must never replace the current run's retry action). */
const requestByRun = ref<Record<string, RunRequestState>>({})
/** Retry action per session — survives session switches and reloads. */
const retryBySession = ref<Record<string, RunRequestState>>({})
/** Latest failure per session, rendered as an inline error card (G-5). */
const runErrorBySession = ref<Record<string, string | null>>({})
/** Below the drawer breakpoint the sidebar starts closed; it opens as an
 * accessible drawer (backdrop, Escape, focus/inert handling) over the chat. */
const MOBILE_DRAWER_QUERY = '(max-width: 768px)'
const drawerQuery =
  typeof window === 'undefined' ? null : window.matchMedia(MOBILE_DRAWER_QUERY)
const sidebarCollapsed = ref<boolean>(drawerQuery?.matches ?? false)
/** Latest known per-run usage, keyed by session (from run_end events / run records). */
const runUsageBySession = ref<Record<string, RunUsage | null>>({})
/**
 * Additive per-role split, keyed by session (feat/usage-surfaces): folded from
 * the followed run's live `call_usage` frames and replaced by the authoritative
 * `run_end` / run-record split. Null/absent = merged-only display (older
 * backend); never a fabricated zero half.
 */
const runUsageByRoleBySession = ref<Record<string, RunUsageByRole | null>>({})
/**
 * Latest known run cost estimate, keyed by session (wave 24). Null/absent is
 * honest unknown (mixed models or an unpriced model); the footer omits the
 * segment then. Cost is not in `run_end`, so it is refreshed from the run
 * record after a terminal event.
 */
const runCostBySession = ref<Record<string, RunCost | null>>({})
/**
 * Additive per-role cost, keyed by session (`feat/role-cost-surfaces`). The
 * backend prices each split half from its own model identity and returns
 * `cost_by_role` on the run record; it is not in `run_end`, so it is refreshed
 * from the record exactly like the merged `cost`. Absent = no priced half
 * (older backend / unpriced models) and the role rows keep today's bytes.
 */
const runCostByRoleBySession = ref<Record<string, RunCostByRole | null>>({})

/**
 * A new followed run must not inherit the previous run's counters: the live
 * footer now renders usage while working/waiting, so stale tokens/cache/cost
 * would claim the new run already spent them. The first `usage` event fills the
 * real values; until then the segments are absent.
 */
function forgetSessionUsage(session: string) {
  if (session in runUsageBySession.value) {
    const next = { ...runUsageBySession.value }
    delete next[session]
    runUsageBySession.value = next
  }
  if (session in runUsageByRoleBySession.value) {
    // the split belongs to the same turn: a new run must not inherit it
    const next = { ...runUsageByRoleBySession.value }
    delete next[session]
    runUsageByRoleBySession.value = next
  }
  if (session in runCostBySession.value) {
    const next = { ...runCostBySession.value }
    delete next[session]
    runCostBySession.value = next
  }
  if (session in runCostByRoleBySession.value) {
    // the per-role estimate belongs to the same turn
    const next = { ...runCostByRoleBySession.value }
    delete next[session]
    runCostByRoleBySession.value = next
  }
}

/** Newest known run record per session; terminal state survives a reload via the 5 s pool poll. */
const lastRunBySession = shallowRef<Record<string, LastRunInfo>>({})
/**
 * Newest COMPLETED run per session — the session-scoped undo preview target
 * (`/api/sessions/{name}/undo/{run_id}`). `workspace_id` is only known for runs
 * started from this browser tab; null means "unknown", and the action then
 * says so honestly instead of claiming the run touched a workspace.
 */
const latestCompletedRunBySession = shallowRef<Record<string, CompletedRunInfo>>({})
/**
 * The run-record lifecycle: monotonic request/session-list tokens, per-name
 * incarnation cutoffs, bounded deletion tombstones and both caches above. The
 * ledger owns the caches and replaces them immutably, so `onChange` only has to
 * republish the two identities. `sessionStatus.ts` documents the model; the
 * shell never mutates these maps directly.
 */
const runLedger = new RunRecordLedger({
  onChange: () => {
    lastRunBySession.value = runLedger.lastRuns
    latestCompletedRunBySession.value = runLedger.completedRuns
  },
})
/** Sessions/run ids whose undo preview answered 404: action stays hidden there. */
const undoUnavailableRun = ref<Record<string, string>>({})
/** Open undo preview (dialog state): the run and its normalized preview. */
const undoPreview = ref<{ runId: string; preview: RunUndoPreview } | null>(null)
const undoLoading = ref(false)
/** Operator's last-open stamps, persisted so unread dots survive a reload. */
const lastSeen = ref<LastSeenMap>(loadLastSeen())
/** MRU workspace ids (persisted); `recentWorkspaces` resolves them against the live list. */
const recentWorkspaceIds = ref<string[]>(readRecentWorkspaces())
/** When the followed run started working (epoch ms), driving the footer ticker. */
const runStartedAt = ref<number | null>(null)
/** Provider override actually used for sessions started from this app (only known truth). */
const providerBySession = ref<Record<string, RunProvider>>({})
const settingsOpen = ref(false)
const recentlyDeletedOpen = ref(false)
/** Section a fresh Settings mount opens on; `/permission` deep-links here. */
type SettingsSection =
  | 'models'
  | 'providers'
  | 'plugins'
  | 'mcp'
  | 'permissions'
  | 'appearance'
  | 'keyboard'
  | 'advanced'
const settingsSection = ref<SettingsSection>('models')
function openSettings(section: SettingsSection = 'models') {
  settingsSection.value = section
  settingsOpen.value = true
}
/** `/help` overlay (also `?` or the rebindable shortcut-reference chord). */
const helpOpen = ref(false)
/** `/status` overlay. */
const statusOpen = ref(false)
/** MCP status for the `/status` overlay; null = unavailable (older backend) or fetch failed. */
const mcpStatus = ref<McpStatus | null>(null)

async function loadMcpStatus(): Promise<void> {
  try {
    mcpStatus.value = await getMcpStatus()
  } catch {
    // Older backend without GET /api/mcp (or a transient failure): the status
    // dialog simply omits the MCP block.
    mcpStatus.value = null
  }
}
/** `/permission` informational overlay. */
const permissionOpen = ref(false)
interface CommandNotice {
  text: string
  actionLabel?: string
  onAction?: () => void | Promise<void>
}

/** Neutral, auto-dismissing command notice (never an error toast). */
const commandNotice = ref<CommandNotice | null>(null)
let commandNoticeTimer: ReturnType<typeof setTimeout> | null = null
/** Catalogs shown in the help overlay (refreshed when it opens from `?`). */
const helpCatalog = ref<{ baseCommands: BaseCommand[]; commands: CommandInfo[] }>({
  baseCommands: [],
  commands: [],
})
const helpCatalogState = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
/** A `/compact` request is in flight (prevents double submits). */
const compactBusy = ref(false)
/** Cooperation mode reported by the composer for the status overlay. */
const lastCommandMode = ref<RunMode>('consult')
/** Bumped on every settings save so mounted children (Composer hint) re-check. */
const settingsVersion = ref(0)
/**
 * Settings snapshot for the first-run onboarding hint. One probe on mount plus
 * one after a save — no polling. `unknown` means the probe failed, so the hint
 * stays hidden rather than guessing.
 */
const settings = ref<SettingsView | null>(null)
const settingsState = ref<'loading' | 'ready' | 'unknown'>('loading')
let settingsRequest = 0
/** Dismissal is intentionally in-memory only: it lasts for this page session. */
const onboardingDismissed = ref(false)

function onSettingsSaved() {
  settingsOpen.value = false
  settingsVersion.value++
}
/**
 * The composer's model switch saves through PUT /api/settings directly; just
 * refresh the shell's settings snapshot without closing the Settings dialog.
 */
function onComposerModelsChanged() {
  settingsVersion.value++
}
const workspaceDialogOpen = ref(false)
const newSessionOpen = ref(false)
/** Workspace whose rename dialog is open (null = closed). */
const renameWorkspaceTarget = ref<Workspace | null>(null)
/** A workspace reorder is in flight; blocks a second optimistic order change. */
const workspaceMoving = ref(false)

const items = computed(() => projectEnvelopes(events.value))
const runtimeItems = computed(() => projectRuntimeEvents(runtimeEvents.value))
/** Envelopes and runtime activity interleaved chronologically for the chat view. */
const timeline = computed(() => mergeTimeline(items.value, runtimeItems.value))
/** Files written/edited by tools, feeding the diff review area. */
const changedFiles = computed(() => changedFilesOf(runtimeItems.value))
/**
 * The selected session's current plan (the latest `todo_updated` snapshot):
 * last-write-wins over the session's runtime events. `runtimeEvents` is
 * replaced on session load (replayed from the run sidecar) and only ever
 * receives the followed run's live events, so this is per-session by
 * construction; an older backend never emits the event, so the dock stays
 * absent rather than inventing a plan.
 */
const todoPlan = computed(() => todosOf(runtimeEvents.value))
/**
 * Latest prompt-audit entry of the selected session (role, node kind, section/
 * tool names and char lengths). Feeds the composer context seat; absent until a
 * model call has been audited. Never carries prompt bodies.
 */
const latestPromptAudit = computed<PromptAuditItem | null>(() => {
  const items = runtimeItems.value
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]
    if (item.type === 'prompt_audit') return item
  }
  return null
})
const title = computed(() => {
  if (!selected.value) return ''
  const info = sessions.value.find((s) => s.name === selected.value)
  return info?.title || sessionTitle(selected.value)
})
const task = computed(() => taskOf(events.value))
/** Operator turns in the selected session: envelopes authored by the user. */
const turns = computed(() => events.value.filter((e) => e.from === 'user').length)
/** Selected session's minimal identity for the `/status` overlay. */
const selectedSessionInfo = computed<{ name: string; title?: string } | null>(() =>
  selected.value
    ? { name: selected.value, ...(title.value ? { title: title.value } : {}) }
    : null,
)
/** Selected session's workspace id (a link learned by this tab wins over a stale list). */
const selectedSessionWorkspaceId = computed<string | null>(() => {
  const name = selected.value
  if (!name) return null
  const override = normalizeWorkspaceId(sessionWorkspaceOverrides.value[name])
  if (override) return override
  const session = sessions.value.find((item) => item.name === name)
  return normalizeWorkspaceId(session?.workspace_id)
})
/** Selected session's workspace name, when it is linked to a known workspace. */
const selectedWorkspaceName = computed<string | null>(() => {
  const workspaceId = selectedSessionWorkspaceId.value
  if (!workspaceId) return null
  return workspaces.value.find((workspace) => workspace.id === workspaceId)?.name ?? null
})
/** Latest known usage for the selected session, if any. */
const usageForSelected = computed(() =>
  selected.value ? (runUsageBySession.value[selected.value] ?? null) : null,
)
/** Render-ready Senior/Junior rows; empty = merged-only (no split known). */
const roleUsagesForSelected = computed(() =>
  selected.value
    ? roleUsageViews(
        runUsageByRoleBySession.value[selected.value] ?? null,
        runCostByRoleBySession.value[selected.value] ?? null,
      )
    : [],
)
/** Latest known run cost estimate for the selected session (null = unknown). */
const costForSelected = computed(() =>
  selected.value ? (runCostBySession.value[selected.value] ?? null) : null,
)
/** The followed run is actually working — queued or running, not parked. */
const live = computed(
  () =>
    activeRun.value !== null &&
    (activeRun.value.status === 'running' || activeRun.value.status === 'queued'),
)
/** The followed run is alive (queued, running, or parked on an approval). */
const runActive = computed(
  () =>
    activeRun.value !== null &&
    (activeRun.value.status === 'queued' ||
      activeRun.value.status === 'running' ||
      activeRun.value.status === 'waiting'),
)
/** The followed run is parked on an operator approval (G-1). */
const waiting = computed(() => activeRun.value?.status === 'waiting')
/**
 * Availability of the composer's mid-run steering action (wave 23): only a
 * running run or one parked on an approval is steerable — the backend answers
 * 409 for queued/terminal runs, so no control is offered there. The help copy
 * says where the draft lands (the run's next step).
 */
const steerView = computed(() => steerAvailability(activeRun.value))
/** True when the composer must offer the explicit "Steer run" action. */
const steerable = computed(() => steerView.value.visible)
/**
 * The pending steer count belongs to ONE run: clear it whenever the followed
 * run changes (new run, terminal, session switch) so the composer title can
 * never quote a stale queue from a previous run.
 */
watch(
  () => activeRun.value?.run_id ?? null,
  () => {
    steerPending.value = 0
  },
)

// -- session rewind (wave 23) -------------------------------------------------
/** Frozen session/revision/preview snapshot for the open confirmation. */
const rewindTarget = ref<RewindConfirmationTarget | null>(null)
// The dialog is bound to the session it was opened for: a sidebar switch,
// delete, or new-session selection must drop it instead of acting on the wrong
// session. close/rewound clear the target through their own handlers.
watch(selected, (name) => {
  if (rewindTarget.value && rewindTarget.value.session !== name) {
    rewindTarget.value = null
  }
})
/**
 * What rewind is blocked by right now (the transcript action disables while a
 * run is live or a manual compaction is in flight; the backend also 409s).
 */
const rewindContext = computed(() => ({
  live: runActive.value,
  compacting: compactBusy.value,
}))
/**
 * Rewind affordances for the loaded transcript, keyed by envelope `seq` and
 * derived once per events/context change (an operator transcript can hold
 * hundreds of bubbles — the resolver must stay O(1)). The pure helper mirrors
 * the backend's operator-turn rule; a turn already folded into a compaction
 * summary is normal history, so no control is offered for it. A live run or an
 * in-flight compaction keeps the control visible but disabled with the honest
 * reason (`rewindTitle` in ChatView).
 */
const rewindActions = computed<Map<number, RewindAction>>(() => {
  const actions = new Map<number, RewindAction>()
  for (const index of operatorTurnIndexes(events.value)) {
    const action = rewindActionFor(events.value, index, rewindContext.value)
    if (action === null) continue
    if (!action.removable && action.blockedBy === 'compaction-floor') continue
    const seq = events.value[index]?.seq
    if (typeof seq === 'number') actions.set(seq, action)
  }
  return actions
})
/** Resolver prop for ChatView: the action for one operator message, if any. */
function rewindForSeq(seq: number): RewindAction | null {
  return rewindActions.value.get(seq) ?? null
}
/** Open the destructive rewind confirmation for one operator message. */
function requestRewind(seq: number): void {
  const action = rewindActions.value.get(seq)
  if (!action || !action.removable) return
  const session = selected.value
  if (!session) return
  const preview = rewindPreview(events.value, action.index, rewindContext.value)
  if (preview !== null) {
    // Capture all three coordinates now. A later session switch, detail reload
    // or SSE append must not change what this open dialog confirms.
    rewindTarget.value = Object.freeze({
      session,
      revision: sessionRevision.value,
      preview: Object.freeze(preview),
    })
  }
}
/**
 * The rewind dialog applied a cut: report the applied counts (and any clamp
 * reason) and reload the rewritten session so the transcript matches the file.
 * If the operator switched away before the response arrived, keep the current
 * selection and only refresh the session list — the dialog is already closed.
 */
async function onSessionRewound(result: SessionRewindResult): Promise<void> {
  rewindTarget.value = null
  const name = result.name || selected.value
  if (!name) return
  showNotice(rewindOutcomeNotice(result))
  await refreshSessions(false)
  if (selected.value === name) {
    await loadSession(name)
  }
}
/**
 * A session row forked its conversation: refresh the list, then open the new
 * session. The row already showed the backend-named success notice.
 */
async function onSessionForked(name: string): Promise<void> {
  await refreshSessions(false)
  if (sessions.value.some((session) => session.name === name)) {
    await loadSession(name)
  }
}

// -- fork from here (wave 26) --------------------------------------------------
/**
 * Branch the conversation at one operator message (envelope `seq`). Unlike the
 * session-row action (whole conversation, no `seq`), this always sends the
 * clicked bubble's `seq`, so the backend copies exactly that prefix into a new
 * session and leaves the source untouched. The confirmation dialog owns the
 * request; a failure stays inline and changes no session state.
 */
const forkFromHereTarget = ref<{ seq: number; session: string } | null>(null)
/** One fork request at a time; the dialog stays open (and persistent) while it runs. */
const forkFromHereBusy = ref(false)
/** Honest failure copy shown inline (the dialog is the error surface). */
const forkFromHereError = ref<string | null>(null)
/** A live run blocks the fork (the backend also 409s); a request blocks a second one. */
const forkFromHereContext = computed(() => ({
  live: runActive.value,
  busy: forkFromHereBusy.value,
}))
/** Resolver prop for ChatView: availability for one operator message. */
function forkFromHereFor(_seq: number): ForkAvailability {
  return forkAvailability(forkFromHereContext.value)
}
/** Open the fork-from-here confirmation for one operator message (`seq`). */
function requestForkFromHere(seq: number): void {
  const name = selected.value
  if (!name || forkFromHereBusy.value) return
  const state = forkAvailability(forkFromHereContext.value)
  if (!state.available) {
    showNotice(state.reason ?? 'Forking is unavailable right now.')
    return
  }
  forkFromHereError.value = null
  forkFromHereTarget.value = { seq, session: name }
}
/** Cancel the confirmation (never while the request is in flight). */
function closeForkFromHere(): void {
  if (forkFromHereBusy.value) return
  forkFromHereTarget.value = null
  forkFromHereError.value = null
}
/**
 * Confirm the prefix fork: `POST /api/sessions/{name}/fork` with `{seq}`. On
 * success the existing fork notice is shown, the list refreshes and the new
 * session opens; on failure the copy stays in the dialog and nothing is opened
 * (the source was never modified, and the backend rolled back any partial file).
 */
async function confirmForkFromHere(): Promise<void> {
  const target = forkFromHereTarget.value
  if (!target || forkFromHereBusy.value) return
  forkFromHereBusy.value = true
  forkFromHereError.value = null
  try {
    const result = await forkSession(target.session, forkRequestBody({ seq: target.seq }))
    forkFromHereTarget.value = null
    showNotice(forkSuccessNotice(result, target.session))
    await refreshSessions(false)
    if (sessions.value.some((session) => session.name === result.name)) {
      await loadSession(result.name)
    }
  } catch (e) {
    forkFromHereError.value = forkFailureNotice({
      status: e instanceof ApiError ? e.status : undefined,
      detail: errText(e),
    })
  } finally {
    forkFromHereBusy.value = false
  }
}
/** The confirmation is session-scoped: a session switch closes it. */
watch(selected, () => {
  if (forkFromHereBusy.value) return
  forkFromHereTarget.value = null
  forkFromHereError.value = null
})

// -- run-scoped file undo (wave 23) -------------------------------------------
/**
 * The newest completed run of the followed session, when its file changes can
 * be reviewed: no live run on that session and no compaction in flight. The
 * action is a plain enabled control while the preview is unknown; a 404 from
 * the preview (older backend without the route, or no undo record) hides it for
 * that run with an honest notice — never a permanently dead disabled button.
 */
const undoTarget = computed<CompletedRunInfo | null>(() => {
  const session = selected.value
  if (!session || compactBusy.value) return null
  if (liveRuns.value[session]) return null
  const run = latestCompletedRunBySession.value[session]
  if (!run) return null
  if (undoUnavailableRun.value[session] === run.run_id) return null
  return run
})
/** Action hint: names a known workspace link, or says the link is unknown. */
const undoHint = computed(() =>
  undoTarget.value ? undoActionHint(undoTarget.value.workspace_id !== null) : '',
)
/**
 * Fetch the session-scoped undo preview for the latest completed run and open
 * the review dialog. A 404 is the honest "no undo record for this run / older
 * backend" answer: hide the action for that run and say so once.
 */
async function openUndoPreview(): Promise<void> {
  const session = selected.value
  const target = undoTarget.value
  if (!session || !target || undoLoading.value) return
  undoLoading.value = true
  try {
    const preview = await previewRunUndo(session, target.run_id)
    undoPreview.value = { runId: target.run_id, preview }
  } catch (e) {
    const status = e instanceof ApiError ? e.status : undefined
    if (status === 404) {
      undoUnavailableRun.value = { ...undoUnavailableRun.value, [session]: target.run_id }
      showNotice(undoUnavailableNotice())
    } else {
      reportError(
        undoFailureNotice({ status, detail: errText(e) }),
      )
    }
  } finally {
    undoLoading.value = false
  }
}
/** Files were restored/deleted: report honestly and refresh the session list. */
function onUndoApplied(result: RunUndoApplyResult): void {
  showNotice(undoApplyNotice(result))
  refreshSessions(false)
}
/** The undo record was discarded (workspace files unchanged): refresh metadata. */
function onUndoDiscarded(): void {
  showNotice('Undo record discarded for this run; workspace files are unchanged.')
  refreshSessions(false)
}

/** The undo preview/dialog is session-scoped: a session switch closes it. */
watch(selected, () => {
  undoPreview.value = null
})
/** True while the followed run is working on the session currently on screen. */
const liveHere = computed(
  () => live.value && activeRun.value !== null && activeRun.value.session === selected.value,
)
/** True while the followed run waits for approval on the session on screen. */
const waitingHere = computed(
  () => waiting.value && activeRun.value !== null && activeRun.value.session === selected.value,
)
const activeProvider = computed(() =>
  selected.value ? providerBySession.value[selected.value] : undefined,
)
/**
 * Short status line for the chat stream while the run works. When the run is
 * parked (`waiting`) this stays null: nothing is working, and the header badge
 * plus the approval banner carry the wait state instead.
 */
const activity = computed(() => {
  if (!live.value) return null
  if (stopping.value) return 'Stopping the run…'
  return activeRun.value?.status === 'queued'
    ? 'Run queued — it starts as soon as a worker is free…'
    : 'Senior and Junior are working…'
})
/** Failure text for the selected session's newest run, if it failed (G-5). */
const runError = computed(() =>
  selected.value ? (runErrorBySession.value[selected.value] ?? null) : null,
)
/**
 * One notice from the newest run record: "so far" while non-terminal, and a
 * final notice only when no successor run is live or queued behind it.
 */
const steeringDropNotice = computed(() =>
  shellSteeringDropNotice({
    live: activeRun.value !== null,
    queued: queueView.value.current !== null,
    lastRun: selectedLastRun.value,
  }),
)
/** The selected session's unanswered approval, if any — docked above the
 * composer so Allow/Deny stay visible and clickable without scrolling. */
const pendingApproval = computed<ApprovalItem | null>(() => {
  for (const item of runtimeItems.value) {
    if (item.type === 'approval' && item.decision === undefined) return item
  }
  return null
})
/** Retry action for the selected session, when this app knows the request. */
const retryRequest = computed(() =>
  selected.value ? (retryBySession.value[selected.value] ?? null) : null,
)

const visibleSessions = computed(() =>
  workspaceFilter.value === 'all'
    ? sessions.value
    : sessions.value.filter((s) => s.workspace_id === workspaceFilter.value),
)

/**
 * The workspace the next run will carry: the selected session's own link, or
 * the explicit start-screen pick. The sidebar filter is deliberately not a
 * fallback — "select a workspace to start" means no run starts without one.
 */
const nextRunWorkspaceId = computed<string | null>(() =>
  runWorkspaceForSession(
    selected.value !== null,
    selectedSessionWorkspaceId.value,
    pendingWorkspaceId.value,
  ),
)
/** A run cannot start until a real workspace is linked (or explicitly picked). */
const workspaceRequired = computed(
  () => workspacePromptForced.value || nextRunWorkspaceId.value === null,
)
/** Display name of the next run's workspace; unknown names stay absent (never guessed). */
const nextRunWorkspaceName = computed<string | null>(() => {
  const workspaceId = nextRunWorkspaceId.value
  if (!workspaceId) return null
  return workspaces.value.find((workspace) => workspace.id === workspaceId)?.name ?? null
})

/**
 * Workspace whose files the composer's `@` picker searches: the selected
 * session's link, else the explicit pick, else the sidebar filter (a display
 * and picker fallback only — it never decides a run).
 */
const composerWorkspaceId = computed<string | null>(() =>
  contextWorkspaceId(
    selectedSessionWorkspaceId.value,
    pendingWorkspaceId.value,
    workspaceFilter.value,
  ),
)

/** Recent workspaces that still exist, newest first (the finder/dialog quick picks). */
const recentWorkspaces = computed<Workspace[]>(() => {
  const byId = new Map(workspaces.value.map((workspace) => [workspace.id, workspace]))
  const out: Workspace[] = []
  for (const id of recentWorkspaceIds.value) {
    const workspace = byId.get(id)
    if (workspace) out.push(workspace)
  }
  return out
})

/**
 * Workspace context the welcome/empty hero shows: the selected session's bound
 * workspace (the pick it is being bound to while a bind is pending), else the
 * explicit start-screen pick, else the sidebar filter.
 */
const heroWorkspaceName = computed<string | null>(() => {
  const nameOf = (id: string | null): string | null =>
    id ? (workspaces.value.find((workspace) => workspace.id === id)?.name ?? null) : null
  const picked = nameOf(pendingWorkspaceId.value)
  if (selected.value) return selectedWorkspaceName.value ?? picked
  if (picked) return picked
  if (workspaceFilter.value !== 'all') return nameOf(workspaceFilter.value)
  return null
})

/** Editable task suggestions: starters are drafted into the composer, never run directly. */
const HERO_STARTERS: readonly HeroStarter[] = [
  {
    id: 'plan',
    label: 'Plan a change',
    description: 'Prefills /plan — add the objective, then send',
    text: '/plan ',
  },
  {
    id: 'review',
    label: 'Review the workspace',
    description: 'Ask for the main risks and next steps in the linked folder',
    text: 'Review the linked workspace and report the main risks and next steps.',
  },
  {
    id: 'explain',
    label: 'Explain a change',
    description: 'Ask what changed and why it matters',
    text: 'Explain what changed recently and why it matters.',
  },
]

/** Shell-requested composer prefill from a hero starter (token = one request). */
const composerPrefill = ref<{ token: number; text: string } | null>(null)
let composerPrefillToken = 0

/** Put a starter into the task box (editable, focus at the end; nothing is sent). */
function prefillComposer(text: string): void {
  const value = typeof text === 'string' ? text.trimStart() : ''
  if (!value) return
  composerPrefillToken += 1
  composerPrefill.value = { token: composerPrefillToken, text: value }
}

/**
 * A transcript bubble asked to quote itself. ChatView captured the selection
 * (or fell back to the whole message) and formatted the Markdown blockquote;
 * the composer appends it to the unsent draft without replacing or sending it.
 */
const composerQuote = ref<{ token: number; text: string } | null>(null)
let composerQuoteToken = 0

function appendQuoteToComposer(quote: string): void {
  const value = typeof quote === 'string' ? quote : ''
  if (value.trim() === '') return
  composerQuoteToken += 1
  composerQuote.value = { token: composerQuoteToken, text: value }
}

/**
 * One row state per session, derived from state the shell already owns: the
 * live-run pool, the newest run record, in-memory errors/retries, and the
 * persisted last-open stamps. Pure — `deriveSessionStatus` owns the precedence.
 */
const sessionStatuses = computed<Record<string, SessionStatusView>>(() => {
  const out: Record<string, SessionStatusView> = {}
  for (const session of sessions.value) {
    const live = liveRuns.value[session.name] ?? null
    const record = lastRunBySession.value[session.name] ?? null
    // a retry seeded from a reloaded failure is itself evidence the last run failed
    const retryPending = Boolean(retryBySession.value[session.name])
    out[session.name] = deriveSessionStatus({
      liveStatus: live?.status ?? null,
      lastRun: record ?? (retryPending ? { status: 'failed', finished: 0 } : null),
      lastSeen: lastSeen.value[session.name] ?? null,
      active: session.name === selected.value,
      error: runErrorBySession.value[session.name] ?? null,
    })
  }
  return out
})

// -- tab title (background attention) -----------------------------------------
// The document title is the only surface that survives a backgrounded tab, so
// it mirrors what the sidebar already says: the selected session's name plus a
// marker for a live/waiting/failed run, an unread count when nothing is on
// screen, or the bare product name. `tabTitle.ts` owns the decision (markers,
// sanitizing, 120-char cap); this shell only feeds it state it already has.

/** The selected session's row state, reused so title and sidebar cannot disagree. */
const selectedStatusKind = computed<SessionStatusKind | null>(() =>
  selected.value ? (sessionStatuses.value[selected.value]?.kind ?? null) : null,
)

/** Row state -> run status the title formatter understands. */
const titleStatus = computed<TabTitleStatus>(() => {
  switch (selectedStatusKind.value) {
    case 'live':
      return 'running'
    case 'waiting':
      return 'waiting'
    case 'failed':
      return 'failed'
    default:
      return null
  }
})

/** Sessions with an unopened finished run; only used when nothing is selected. */
const unreadSessionCount = computed(
  () => Object.values(sessionStatuses.value).filter((status) => status.kind === 'unread').length,
)

const documentTitle = computed(() =>
  tabTitle({
    sessionTitle: title.value,
    status: titleStatus.value,
    unreadCount: unreadSessionCount.value,
  }),
)

// Guarded for non-DOM callers (the module is inert without a document).
watch(
  documentTitle,
  (next) => {
    if (typeof document !== 'undefined') document.title = next
  },
  { immediate: true },
)

/** A saved role route that can actually start a run — the Composer's rule. */
function roleConfigured(view: RoleSettingsView | undefined): boolean {
  if (!view) return false
  const provider = view.provider?.trim() || null
  const model = view.model?.trim() || null
  const baseUrl = view.base_url?.trim() || null
  return provider === 'mock' || Boolean(model && baseUrl)
}

const modelsUsable = computed(() => {
  const view = settings.value
  return Boolean(view && roleConfigured(view.senior) && roleConfigured(view.junior))
})

/** One inline first-run hint: settings loaded and at least one role unusable. */
const showOnboardingHint = computed(
  () => settingsState.value === 'ready' && !modelsUsable.value && !onboardingDismissed.value,
)

// -- command palette (default Ctrl/⌘+K, rebindable in Settings → Keyboard) ------
// Keyboard-first navigation: sessions, workspaces and app actions in one
// scored list. Items are rebuilt reactively from the current lists;
// CommandPalette.vue owns filtering, highlighting and the aria wiring.

/** Static app actions offered by the palette; the id is the dispatch key. */
const PALETTE_ACTIONS: PaletteItem[] = [
  {
    id: 'action:new-session',
    kind: 'action',
    label: 'New session',
    hint: 'Start a new chat',
    keywords: ['create', 'start', 'chat', 'session'],
  },
  {
    id: 'action:new-workspace',
    kind: 'action',
    label: 'New workspace',
    hint: 'Link a folder',
    keywords: ['create', 'add', 'folder', 'link', 'workspace'],
  },
  {
    id: 'action:settings',
    kind: 'action',
    label: 'Settings',
    hint: 'Roles, providers, appearance',
    keywords: ['preferences', 'config', 'provider', 'model', 'roles'],
  },
  {
    id: 'action:focus-composer',
    kind: 'action',
    label: 'Focus composer',
    hint: 'Skip straight to the task box',
    keywords: ['skip', 'composer', 'task', 'type', 'message', 'jump'],
  },
  {
    id: 'action:theme-light',
    kind: 'action',
    label: 'Theme: Light',
    hint: 'Appearance',
    keywords: ['appearance', 'color', 'scheme', 'light theme', 'day'],
  },
  {
    id: 'action:theme-dark',
    kind: 'action',
    label: 'Theme: Dark',
    hint: 'Appearance',
    keywords: ['appearance', 'color', 'scheme', 'dark theme', 'night'],
  },
  {
    id: 'action:theme-system',
    kind: 'action',
    label: 'Theme: System',
    hint: 'Appearance',
    keywords: ['appearance', 'color', 'scheme', 'auto', 'os'],
  },
  {
    id: 'action:toggle-sidebar',
    kind: 'action',
    label: 'Toggle sidebar',
    hint: 'Layout',
    keywords: ['hide', 'show', 'sessions', 'drawer', 'collapse', 'panel'],
  },
  {
    id: 'action:refresh-sessions',
    kind: 'action',
    label: 'Refresh sessions',
    hint: 'Reload the sidebar list',
    keywords: ['reload', 'update', 'list', 'sessions'],
  },
]

const paletteOpen = ref(false)
/** Device-local rebindable global chords (Settings → Keyboard); live per change. */
const keybindings = ref<Keybindings>(readKeybindings())
const bindingPlatform = detectBindingPlatform()
/** Shortcut label for the header affordance; follows the current binding. */
const paletteShortcut = computed(() => bindingLabel(keybindings.value.palette, bindingPlatform))

/** Settings → Keyboard reported a new (already validated and persisted) set. */
function onKeybindingsChange(next: Keybindings): void {
  keybindings.value = next
}

/** Persisted spacing preference (Comfortable by default); applied as data-density. */
const density = ref<Density>(readDensity())

/** Persisted conversation preferences (prompt audits are hidden by default). */
const uiPrefs = ref<UiPrefs>(readUiPrefs())
const showPromptAudits = computed(() => uiPrefs.value.showPromptAudits)

/** Settings → Advanced toggle; applies immediately and persists per device. */
function setShowPromptAudits(next: boolean): void {
  if (uiPrefs.value.showPromptAudits === next) return
  uiPrefs.value = saveUiPrefs({ showPromptAudits: next })
}

// -- accent theme -------------------------------------------------------------
// Blue (the :root palette) or a violet/teal/amber variant from Settings →
// Appearance. The choice is persisted beside the other UI preferences and
// applied as `data-accent` on <html>; tokens.css owns every variant value.
const accent = computed(() => uiPrefs.value.accent)

function syncAccent(): void {
  applyAccentAttribute(uiPrefs.value.accent)
}

function setAccent(next: AccentTheme): void {
  if (uiPrefs.value.accent !== next) {
    uiPrefs.value = saveUiPrefs({ accent: next })
  }
  // always re-apply: a stale attribute (e.g. another tab) self-heals on use
  syncAccent()
}

// apply before the first paint, like the theme/density attributes below
syncAccent()

// -- role colour palette ------------------------------------------------------
// Default (the :root role tokens) or the contrast/neutral palettes from
// Settings → Appearance. Persisted beside the other UI preferences and applied
// as `data-roles` on <html>; tokens.css owns every palette value.
const roleTheme = computed(() => uiPrefs.value.roleTheme)

function syncRoleTheme(): void {
  applyRoleThemeAttribute(uiPrefs.value.roleTheme)
}

function setRoleTheme(next: RoleTheme): void {
  if (uiPrefs.value.roleTheme !== next) {
    uiPrefs.value = saveUiPrefs({ roleTheme: next })
  }
  // always re-apply: a stale attribute (e.g. another tab) self-heals on use
  syncRoleTheme()
}

// apply before the first paint, beside the accent attribute
syncRoleTheme()

/** Density is exposed from the palette and from Settings → Appearance; the
 * hint marks the active mode. */
const densityPaletteActions = computed<PaletteItem[]>(() =>
  (['compact', 'comfortable'] as const).map((value) => ({
    id: `action:density-${value}`,
    kind: 'action' as const,
    label: `Density: ${value === 'compact' ? 'Compact' : 'Comfortable'}`,
    hint:
      density.value === value
        ? 'Current density'
        : value === 'compact'
          ? 'Tighter rows'
          : 'Default spacing',
    keywords:
      value === 'compact'
        ? ['density', 'spacing', 'rows', 'appearance', 'compact', 'tight', 'dense']
        : ['density', 'spacing', 'rows', 'appearance', 'comfortable', 'default', 'roomy'],
  })),
)

/** Rebuilt whenever sessions/workspaces change; cheap (pure array building). */
const paletteItems = computed(() =>
  buildPaletteItems({
    sessions: sessions.value,
    workspaces: workspaces.value,
    actions: [...PALETTE_ACTIONS, ...densityPaletteActions.value],
  }),
)

/** Global shortcut: toggle the palette, but never from inside it (double-toggle). */
function onPaletteShortcut(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.repeat) return
  if (!matchesBinding(e, keybindings.value.palette)) return
  const target = e.target instanceof Element ? e.target : null
  if (target?.closest('[data-command-palette]')) return
  e.preventDefault()
  paletteOpen.value = !paletteOpen.value
}

/** Dispatch one palette selection; the palette is already closed by then. */
function onPaletteSelect(item: PaletteItem) {
  paletteOpen.value = false
  switch (item.kind) {
    case 'session': {
      const name = item.id.startsWith(PALETTE_SESSION_PREFIX)
        ? item.id.slice(PALETTE_SESSION_PREFIX.length)
        : ''
      // loadSession closes the mobile drawer exactly like a sidebar pick
      if (name) void loadSession(name)
      return
    }
    case 'content': {
      // a message hit opens the session it belongs to (exact-message scroll is
      // intentionally out of scope — one clean jump is enough)
      const name = contentItemSession(item)
      if (name) void loadSession(name)
      return
    }
    case 'workspace': {
      const id = item.id.startsWith(PALETTE_WORKSPACE_PREFIX)
        ? item.id.slice(PALETTE_WORKSPACE_PREFIX.length)
        : ''
      if (!id) return
      onFilterWorkspace(id)
      // a workspace pick dismisses the drawer, like a session pick
      if (drawerQuery?.matches && !sidebarCollapsed.value) sidebarCollapsed.value = true
      return
    }
    case 'action':
      runPaletteAction(item.id)
      return
  }
}

function runPaletteAction(id: string) {
  switch (id) {
    case 'action:new-session':
      newSessionOpen.value = true
      break
    case 'action:new-workspace':
      workspaceDialogOpen.value = true
      break
    case 'action:settings':
      openSettings()
      break
    case 'action:focus-composer':
      skipToComposer()
      break
    case 'action:density-compact':
      setDensity('compact')
      break
    case 'action:density-comfortable':
      setDensity('comfortable')
      break
    case 'action:theme-light':
      onThemeChange('light')
      break
    case 'action:theme-dark':
      onThemeChange('dark')
      break
    case 'action:theme-system':
      onThemeChange('system')
      break
    case 'action:toggle-sidebar':
      sidebarCollapsed.value = !sidebarCollapsed.value
      break
    case 'action:refresh-sessions':
      void refreshSessions(false)
      break
  }
}

/**
 * Skip-to-composer, shared by the skip link (first focusable element) and the
 * palette action. The focus move waits one tick so the palette's modal has
 * deactivated its focus trap — otherwise the trap would pull focus back.
 */
function focusComposer() {
  const el = document.getElementById('composer-input')
  if (!(el instanceof HTMLTextAreaElement)) return
  el.scrollIntoView({ block: 'nearest' })
  el.focus({ preventScroll: true })
}

function skipToComposer() {
  if (paletteOpen.value) paletteOpen.value = false
  void nextTick(focusComposer)
}

// -- run event stream ---------------------------------------------------------
// The backend buffers typed runtime events per run; we resume with ?after=N
// (N = the SSE Last-Event-ID) after a dropped connection.

let es: EventSource | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let sidebarTimer: ReturnType<typeof setInterval> | null = null
/** SSE resume cursor per run, so switching sessions and back resumes where
 * that run's stream left off (`?after=N`). */
let lastEventIdByRun = new Map<string, number>()
let reconnectAttemptsByRun = new Map<string, number>()
/** Highest protocol seq appended to events, per loaded session (dedup on replay). */
let maxSeq = 0
/** Exact runtime-event keys already shown, so sidecar history and live events merge without duplicates. */
let runtimeSeen = new Set<string>()

const MAX_RECONNECTS = 6
/**
 * After the fast retry budget is gone, a still-active run keeps this slow
 * reconnect cadence (reconciled against the run record each round) instead of
 * being finalized with an invented status.
 */
const SLOW_RECONNECT_MS = 5000

function getLastEventId(runId: string): number {
  return lastEventIdByRun.get(runId) ?? 0
}

function setLastEventId(runId: string, n: number) {
  lastEventIdByRun.set(runId, n)
}

function getReconnectAttempts(runId: string): number {
  return reconnectAttemptsByRun.get(runId) ?? 0
}

function setReconnectAttempts(runId: string, n: number) {
  reconnectAttemptsByRun.set(runId, n)
}

function forgetRunStream(runId: string) {
  lastEventIdByRun.delete(runId)
  reconnectAttemptsByRun.delete(runId)
}

function closeStream() {
  es?.close()
  es = null
  if (reconnectTimer) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
}

// -- live token draft (ephemeral SSE `token` frames) -------------------------
// The followed run's stream also emits named `token` frames while a model is
// generating (reasoning + reply deltas). They are not replayed, carry no id, and
// never touch the typed-event cursor: they only feed a disposable draft. Token
// batches are coalesced onto the next animation frame so a fast stream cannot
// re-render the transcript once per delta; the queue itself is bounded too, so
// a hidden tab (no animation frames) cannot grow it without limit.

let streamFrame: number | null = null
let pendingStreamTokens: TokenEvent[] = []
let pendingStreamChars = 0

/** Apply the buffered token delta batch to the draft right now. */
function flushStreamTokens(): void {
  if (streamFrame !== null) {
    window.cancelAnimationFrame(streamFrame)
    streamFrame = null
  }
  if (pendingStreamTokens.length === 0) return
  const batch = pendingStreamTokens
  pendingStreamTokens = []
  pendingStreamChars = 0
  let next = streamingState.value
  for (const token of batch) next = applyToken(next, token)
  streamingState.value = next
}

/** Clear the live draft and drop any buffered tokens/frame. */
function resetStreamingDraft(): void {
  pendingStreamTokens = []
  pendingStreamChars = 0
  if (streamFrame !== null) {
    window.cancelAnimationFrame(streamFrame)
    streamFrame = null
  }
  if (hasStreamingDraft(streamingState.value)) streamingState.value = resetStreaming()
}

/** Queue one live token for the followed run; ignores other runs entirely. */
function queueStreamToken(token: TokenEvent): void {
  const run = activeRun.value
  if (!run || token.run_id !== run.run_id) return
  pendingStreamTokens.push(token)
  pendingStreamChars += token.delta.length
  // a hidden/backgrounded tab may never run an animation frame: flush early
  if (pendingStreamChars > STREAMING_MAX_CHARS) {
    flushStreamTokens()
    return
  }
  if (streamFrame !== null) return
  streamFrame = window.requestAnimationFrame(() => {
    streamFrame = null
    flushStreamTokens()
  })
}

/**
 * Fold the typed runtime events that end a live draft into the streaming state:
 * a completed envelope replaces its role's draft, terminal events clear it.
 */
function applyStreamingEvent(event: RunEvent): void {
  if (!event) return
  if (event.type !== 'envelope' && event.type !== 'run_end' && event.type !== 'run_error') return
  flushStreamTokens()
  const next = applyRuntimeEvent(streamingState.value, event)
  if (next !== streamingState.value) streamingState.value = next
}

function reportError(message: string) {
  errors.value = [...errors.value.filter((e) => e !== message), message].slice(-3)
  window.setTimeout(() => {
    errors.value = errors.value.filter((e) => e !== message)
  }, 12000)
}

function errText(e: unknown): string {
  return e instanceof ApiError ? e.message : String(e)
}

/** Remember the usage of the session's newest completed run, if the backend
 * reports one; clears a stale entry when the newest run predates usage tracking. */
async function refreshUsageForSession(session: string) {
  if (activeRun.value?.session === session) return
  const request = runLedger.beginRunRead(session)
  try {
    const runs = await listRuns(session)
    const completed = runs
      .filter((r) => r.status === 'completed')
      .sort((a, b) => (b.finished || b.created || 0) - (a.finished || a.created || 0))
    const latest = completed[0]
    if (!latest) return
    // The newest completed record is also the session-scoped undo target. It is
    // discovered via the pool poll, so it cannot carry a workspace link; the
    // action copy says the link is unknown rather than pretending.
    const accepted = recordRun(latest, request, { completed: true })
    // Terminal projection gate invariant: a rejected reply (deleted/unproven/
    // superseded session) proves nothing, and an accepted-but-superseded
    // same-second record (recordedLast/recordedCompleted both false) must not
    // overwrite a newer completion's newest-run projections. Leave the current
    // display untouched on either skip; only ledger finish / refresh side
    // effects below still run.
    if (!shouldApplyTerminalProjections(accepted)) return
    runUsageBySession.value = { ...runUsageBySession.value, [session]: latest.usage ?? null }
    // Additive per-role split: a rebuilt pre-feature record omits the field,
    // so this clears to null instead of keeping another run's split.
    runUsageByRoleBySession.value = {
      ...runUsageByRoleBySession.value,
      [session]: normalizeUsageByRole(latest.usage_by_role),
    }
    runCostBySession.value = { ...runCostBySession.value, [session]: latest.cost ?? null }
    // Additive per-role cost: same record, priced per half by the backend. An
    // old/unpriced record omits it (null → no role cost segment).
    runCostByRoleBySession.value = {
      ...runCostByRoleBySession.value,
      [session]: latest.cost_by_role ?? null,
    }
  } catch {
    // usage stats are best-effort; never block session loading on them
  } finally {
    runLedger.finishRunRead(request)
  }
}

function setRunError(session: string, message: string) {
  runErrorBySession.value = { ...runErrorBySession.value, [session]: message }
}

function clearRunError(session: string) {
  if (runErrorBySession.value[session] == null) return
  runErrorBySession.value = { ...runErrorBySession.value, [session]: null }
}

function clearRetryAction(session: string) {
  if (!retryBySession.value[session]) return
  const next = { ...retryBySession.value }
  delete next[session]
  retryBySession.value = next
}

/**
 * Surface the selected session's newest run outcome (G-5). The runtime sidecar
 * has no error entry, so the run record is the only source that survives a
 * page reload. Also seeds the Retry action from the failed record's task and
 * mode, so a reloaded failure is retried with its original request; a record
 * without a mode (rebuilt from the sidecar after a backend restart) falls back
 * to `consult`, which performs no workspace mutations.
 */
async function syncRunOutcome(session: string) {
  const request = runLedger.beginRunRead(session)
  try {
    const runs = await listRuns(session)
    const latest = [...runs].sort(
      (a, b) => (b.finished || b.created || 0) - (a.finished || a.created || 0),
    )[0]
    if (!latest) return
    const accepted = recordRun(latest, request, {
      newest: true,
      completed: latest.status === 'completed',
    })
    // Terminal projection gate invariant: the error card and retry action
    // describe the newest run of this session. A rejected reply proves nothing,
    // and an accepted-but-superseded same-second record (recordedLast/
    // recordedCompleted both false) must not write or clear them — leave the
    // current display untouched so a newer completion's projections survive.
    // Only ledger finish / refresh side effects below still run.
    if (!shouldApplyTerminalProjections(accepted)) return
    if (latest.status === 'failed') {
      setRunError(session, latest.error || runErrorBySession.value[session] || 'Run failed')
      if (!retryBySession.value[session]) {
        retryBySession.value = {
          ...retryBySession.value,
          [session]: {
            task: latest.task,
            // a record rebuilt from the sidecar carries mode "" — never guess
            mode: latest.mode || 'consult',
            provider: providerBySession.value[session] ?? null,
            session,
            // unknown for a rebuilt record: startNewRun re-resolves the session's
            // bound workspace (or shows the prompt) and never submits this value
            workspace_id: null,
          },
        }
      }
    } else if (latest.status === 'completed' || latest.status === 'cancelled') {
      clearRunError(session)
      clearRetryAction(session)
    }
  } catch {
    // the inline error card is best-effort — never block session loading on it
  } finally {
    runLedger.finishRunRead(request)
  }
}

function onEnvelope(env: Envelope) {
  if (!activeRun.value || selected.value !== activeRun.value.session) return
  if (env.seq <= maxSeq) return
  maxSeq = env.seq
  // The detail revision described the persisted snapshot before this append;
  // it cannot authorize a preview computed from the now-larger live transcript.
  appendSessionEvent(env)
}

/** Append one runtime event, skipping exact duplicates (sidecar vs live replay). */
function ingestRuntimeEvent(ev: RunEvent) {
  const key = runtimeDedupeKey(ev)
  if (runtimeSeen.has(key)) return
  runtimeSeen.add(key)
  runtimeEvents.value = [...runtimeEvents.value, ev]
  // Child-tagged approvals park/resume a helper: patch the live tree row and,
  // when its drawer is open, the transcript row. An event without a helper id
  // (every brother approval, and every old backend) is a no-op.
  if (ev.type === 'approval_requested' || ev.type === 'approval_resolved') {
    subagents.value = applySubagentApprovalEvent(subagents.value, ev)
    if (viewedSubagent.value !== null) {
      viewedSubagent.value = applySubagentApprovalDetailEvent(viewedSubagent.value, ev)
    }
  }
}

/** Replace the runtime history (session load); later live events merge via dedupe. */
function setRuntimeHistory(list: RunEvent[]) {
  runtimeSeen = new Set(list.map(runtimeDedupeKey))
  runtimeEvents.value = list
}

/** Replace the helper tree from the backend (session load/reload). */
function setSubagentHistory(list: SubagentInfo[]) {
  subagents.value = list
  if (viewedSubagent.value && !list.some((row) => row.id === viewedSubagent.value?.id)) {
    closeSubagent()
  }
}

/** One tree row's elapsed clock (touches the ticker so a running child counts up). */
function subagentElapsedText(row: SubagentInfo): string {
  void subagentClock.value
  return subagentElapsed(row.started_at, row.ended_at)
}

function subagentActivityLabel(row: SubagentInfo): string {
  return subagentActivityText(row.last_activity, row.status)
}

/**
 * Monotonic helper-open token and the id it belongs to: only the newest open
 * may commit its detail/error/loading state, so a slow response (or failure)
 * for helper A can never overwrite a newer selection of helper B.
 */
let subagentRequest = 0
let pendingSubagentId: string | null = null

/** Open one helper's isolated transcript; the tree panel closes first. */
async function openSubagent(id: string) {
  const request = ++subagentRequest
  pendingSubagentId = id
  subagentsOpen.value = false
  subagentError.value = ''
  subagentLoading.value = true
  viewedSubagent.value = null
  try {
    const detail = await getSubagent(id)
    // a newer open superseded this one: never clobber its drawer state
    if (request !== subagentRequest || pendingSubagentId !== id) return
    if (detail === null) {
      subagentError.value = 'Subagent transcript not found.'
      return
    }
    viewedSubagent.value = detail
  } catch (e) {
    if (request !== subagentRequest || pendingSubagentId !== id) return
    subagentError.value = errText(e)
  } finally {
    // only the newest open owns the loading flag
    if (request === subagentRequest && pendingSubagentId === id) subagentLoading.value = false
  }
}

function closeSubagent() {
  // invalidate any in-flight open so its late response commits nothing
  subagentRequest += 1
  pendingSubagentId = null
  viewedSubagent.value = null
  subagentLoading.value = false
  subagentError.value = ''
}

function onSubagentEscape(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented) return
  if (!viewedSubagent.value && !subagentLoading.value) return
  // A typed follow-up draft is the topmost layer: Escape must not close the
  // drawer and discard it (design §7.1). An empty field closes as before.
  if (subagentFollowUpDraftOpen()) {
    // Mark the key handled so it also never arms the double-Escape stop.
    e.preventDefault()
    lastEscapeAt = null
    return
  }
  e.preventDefault()
  e.stopPropagation()
  // The Escape that closed the drawer must not arm the double-Esc stop.
  lastEscapeAt = null
  closeSubagent()
}

/** Read the drawer's exposed draft guard; absent once the drawer unmounted. */
function subagentFollowUpDraftOpen(): boolean {
  const view = subagentViewRef.value as unknown as
    | { hasFollowUpDraft?: () => boolean }
    | null
  return view?.hasFollowUpDraft?.() === true
}

/** Fold one live helper event into the tree and the open child drawer. */
function ingestSubagentEvent(ev: RunEvent) {
  if (
    ev.type !== 'subagent_started' &&
    ev.type !== 'subagent_activity' &&
    ev.type !== 'subagent_completed'
  ) {
    return
  }
  subagents.value = applySubagentEvent(subagents.value, ev)
  if (viewedSubagent.value?.id === ev.subagent_id) {
    viewedSubagent.value = applySubagentDetailEvent(viewedSubagent.value, ev)
    if (ev.type === 'subagent_completed') {
      // The terminal event carries a bounded preview; replace it with the
      // persisted transcript so the drawer's final report is complete.
      const id = ev.subagent_id
      void getSubagent(id)
        .then((detail) => {
          if (detail !== null && viewedSubagent.value?.id === id) {
            viewedSubagent.value = detail
          }
        })
        .catch(() => undefined)
    }
  }
}

/** Update one live run in place (immutable write-through to the map). */
function patchLiveRun(runId: string, patch: Partial<LiveRun>) {
  for (const [session, run] of Object.entries(liveRuns.value)) {
    if (run.run_id === runId) {
      liveRuns.value = { ...liveRuns.value, [session]: { ...run, ...patch } }
      return
    }
  }
}

function finalizeRun(
  runId: string,
  status: RunStatus,
  error: string | null,
  authoritativeCompleted = true,
) {
  const entry = Object.values(liveRuns.value).find((r) => r.run_id === runId)
  if (!entry) return
  const wasFollowed = entry.session === selected.value
  if (wasFollowed) {
    closeStream()
    // the draft is ephemeral: the persisted transcript/timeline takes over now
    resetStreamingDraft()
  }
  const rest = { ...liveRuns.value }
  delete rest[entry.session]
  liveRuns.value = rest
  forgetRunStream(runId)
  // terminal now: the row leaves the queue, and the next queued run (if any)
  // must be adopted/followed immediately instead of on the next 5 s pool poll
  queueBySession.value = withoutRun(queueBySession.value, runId)
  void refreshLiveRuns()
  // a failed run is retried with its own submitted task, never with a newer
  // submission queued behind it
  const request = requestByRun.value[runId] ?? null
  if (requestByRun.value[runId]) {
    const nextRequests = { ...requestByRun.value }
    delete nextRequests[runId]
    requestByRun.value = nextRequests
  }
  if (status === 'failed') {
    // G-5: keep the failure visible after the toast expires (and after reload,
    // via syncRunOutcome); a later successful run clears it again.
    const message = error ?? runErrorBySession.value[entry.session] ?? 'Run failed'
    setRunError(entry.session, message)
    if (request) {
      retryBySession.value = { ...retryBySession.value, [entry.session]: request }
    }
  } else {
    clearRunError(entry.session)
    clearRetryAction(entry.session)
  }
  if (!wasFollowed) {
    // a background run finished without us watching it: refresh the sidebar
    refreshSessions()
    return
  }
  // the operator watched this run end — it is read, not "unread" on the next switch
  markSeen(entry.session)
  if (stoppingRunId.value === runId) stoppingRunId.value = null
  runStartedAt.value = null
  if (status === 'failed') reportError(error ?? 'Run failed')
  else if (status === 'cancelled') reportError('Run stopped')
  // pick up the persisted usage counters and the run record's error when the
  // stream did not deliver them (reconnect fallback, stop) — best-effort
  // Clear the previous run's estimate before the fetch: run_end has already
  // installed the new run's usage, so a slow/failed getRun must never pair that
  // usage with the old cost. The record's cost (or null) overwrites it on the
  // applied path. An accepted-but-superseded record must not write projections
  // and must not wipe a newer completion's displayed cost, so capture and restore
  // the previous cost when the projection gate skips; a fetch failure leaves the
  // cleared cost in place to preserve the pairing invariant.
  const prevRunCost = runCostBySession.value[entry.session] ?? null
  const prevRunCostByRole = runCostByRoleBySession.value[entry.session] ?? null
  runCostBySession.value = { ...runCostBySession.value, [entry.session]: null }
  runCostByRoleBySession.value = { ...runCostByRoleBySession.value, [entry.session]: null }
  const restoreRunCost = () => {
    // Only restore the values we cleared: a concurrent write wins.
    if (runCostBySession.value[entry.session] === null) {
      runCostBySession.value = { ...runCostBySession.value, [entry.session]: prevRunCost }
    }
    if (runCostByRoleBySession.value[entry.session] === null) {
      runCostByRoleBySession.value = {
        ...runCostByRoleBySession.value,
        [entry.session]: prevRunCostByRole,
      }
    }
  }
  const recordRequest = runLedger.beginRunRead(entry.session)
  getRun(runId)
    .then((rec) => {
      // the record carries the authoritative finished timestamp for unread
      const accepted = recordRun(rec, recordRequest, {
        completed: authoritativeCompleted && rec.status === 'completed',
      })
      // Terminal projections (usage, usage_by_role, cost, cost_by_role, error
      // card) describe the newest run. A record the ledger rejected (deleted or
      // superseded session) proves nothing, and a record it accepted but refused
      // to record as the newest/completed projection (same-second cross-run
      // ordering: accepted but recordedLast/recordedCompleted both false) is a
      // superseded run — neither may overwrite a newer completion's projections.
      // Restore cost cleared before the fetch so a skipped projection does not
      // leave the session showing wiped cost.
      if (!accepted.accepted) {
        restoreRunCost()
        return
      }
      if (!shouldApplyTerminalProjections(accepted)) {
        restoreRunCost()
        return
      }
      if (rec.usage) {
        runUsageBySession.value = { ...runUsageBySession.value, [entry.session]: rec.usage }
      }
      // The finished record is authoritative for the additive split too: an
      // old backend omits it (null → merged-only), never a stale mix.
      runUsageByRoleBySession.value = {
        ...runUsageByRoleBySession.value,
        [entry.session]: normalizeUsageByRole(rec.usage_by_role),
      }
      // Cost is computed by the backend at run completion (not in run_end), so
      // the terminal record is its only source.
      runCostBySession.value = { ...runCostBySession.value, [entry.session]: rec.cost ?? null }
      // Per-role cost rides the same terminal record (absent = unpriced/old).
      runCostByRoleBySession.value = {
        ...runCostByRoleBySession.value,
        [entry.session]: rec.cost_by_role ?? null,
      }
      if (rec.status === 'failed' && rec.error && !runErrorBySession.value[entry.session]) {
        setRunError(entry.session, rec.error)
      }
    })
    .catch(() => undefined)
    .finally(() => runLedger.finishRunRead(recordRequest))
  // make sure the view holds everything the run persisted (also covers a
  // stream we gave up on) and pick up the derived metadata title
  if (selected.value === entry.session) {
    getSession(entry.session)
      .then((d) => {
        // A slow detail response for a session we already left must not replace
        // the current transcript (or pair another session's revision with it).
        if (selected.value !== entry.session) return
        replaceSessionEvents(d.events, typeof d.revision === 'string' ? d.revision : null)
        maxSeq = d.events.reduce((m, e) => Math.max(m, e.seq), 0)
      })
      .catch(() => undefined)
    // merge the persisted runtime sidecar; dedupe skips events we already saw live
    getSessionRuntimeEvents(entry.session)
      .then((r) => {
        for (const ev of r.events) {
          if (
            ev.type === 'subagent_started' ||
            ev.type === 'subagent_activity' ||
            ev.type === 'subagent_completed'
          ) {
            continue // the dedicated tree API is authoritative after settle
          }
          ingestRuntimeEvent(ev)
        }
      })
      .catch(() => undefined)
    // the persisted child tree is authoritative once the run settles
    listSessionSubagents(entry.session)
      .then((list) => {
        if (selected.value === entry.session) setSubagentHistory(list)
      })
      .catch(() => undefined)
  }
  refreshSessions()
}

function handleRunEvent(runId: string, raw: string, eventId: string) {
  const run = activeRun.value
  if (!run || run.run_id !== runId) return
  setReconnectAttempts(runId, 0)
  if (eventId) setLastEventId(runId, Number(eventId))
  let data: RunEvent
  try {
    data = JSON.parse(raw) as RunEvent
  } catch {
    return
  }
  // keep the live draft in step with the typed events (envelope completes a
  // draft, run_end/run_error clear it) before the switch handles the event
  applyStreamingEvent(data)
  switch (data.type) {
    case 'run_status':
      if (data.status === 'queued' || data.status === 'running' || data.status === 'waiting') {
        if (data.status === 'running' && run.status === 'queued') {
          // the run actually started working now — restart the elapsed clock
          runStartedAt.value = Date.now()
        }
        patchLiveRun(runId, { status: data.status })
      }
      break
    case 'envelope':
      onEnvelope(data.envelope)
      break
    case 'tool_started':
    case 'tool_completed':
      ingestRuntimeEvent(data)
      break
    case 'prompt_audit':
      // per-call audit row; cheap, and it pairs with nothing
      ingestRuntimeEvent(data)
      break
    case 'usage':
      // Live counters: update the footer without inventing a timeline row.
      if (data.usage) {
        runUsageBySession.value = { ...runUsageBySession.value, [run.session]: data.usage }
      }
      break
    case 'call_usage':
      // Additive per-call attribution (newer backends only): fold it into the
      // session's split so the footer/status dialog can show Senior vs Junior
      // while the run works. Older backends never send this frame.
      runUsageByRoleBySession.value = {
        ...runUsageByRoleBySession.value,
        [run.session]: addCallUsage(
          runUsageByRoleBySession.value[run.session] ?? null,
          data.role,
          data.usage,
        ),
      }
      break
    case 'subagent_started':
    case 'subagent_activity':
    case 'subagent_completed':
      ingestSubagentEvent(data)
      break
    case 'todo_updated':
      // display-only plan snapshot: the projection keeps the latest write
      ingestRuntimeEvent(data)
      break
    case 'approval_requested':
    case 'approval_resolved':
      // the stream mirrors the park and its resolution on run_status
      ingestRuntimeEvent(data)
      break
    case 'run_error':
      setRunError(run.session, String(data.message ?? 'run error'))
      reportError(String(data.message ?? 'run error'))
      break
    case 'run_end': {
      // Live SSE run_end is authoritative for the followed run (not a polled
      // run record), so it writes usage/split here and then finalizes; the
      // terminal projection gate applies only to run-record reads, not this path.
      if (data.usage) {
        runUsageBySession.value = { ...runUsageBySession.value, [run.session]: data.usage }
      }
      // The terminal split is authoritative when present; a pre-feature
      // backend omits it, so the accumulators are cleared rather than kept.
      runUsageByRoleBySession.value = {
        ...runUsageByRoleBySession.value,
        [run.session]: normalizeUsageByRole(data.usage_by_role),
      }
      finalizeRun(runId, data.status, runErrorBySession.value[run.session] ?? null)
      const warning = Array.isArray(data.warnings)
        ? data.warnings.find((item): item is string => typeof item === 'string' && item.trim().length > 0)
        : undefined
      if (warning) showNotice(formatCompactionWarning(warning))
      break
    }
  }
}

function connectEvents(runId: string) {
  es?.close()
  const source = new EventSource(`/api/runs/${runId}/events?after=${getLastEventId(runId)}`)
  es = source
  source.onmessage = (ev) => handleRunEvent(runId, ev.data, ev.lastEventId)
  // ephemeral live tokens arrive as a NAMED event: they carry no id and are not
  // replayed, so they never feed the `?after` cursor used above
  source.addEventListener('token', (event: Event) => {
    let parsed: unknown
    try {
      parsed = JSON.parse((event as MessageEvent<string>).data)
    } catch {
      return
    }
    if (isTokenEvent(parsed)) queueStreamToken(parsed)
  })
  source.onerror = () => {
    source.close()
    if (es !== source) return
    es = null
    scheduleReconnect(runId)
  }
}

function scheduleReconnect(runId: string) {
  if (activeRun.value?.run_id !== runId) return
  const attempts = getReconnectAttempts(runId) + 1
  setReconnectAttempts(runId, attempts)
  if (attempts > MAX_RECONNECTS) {
    // the fast retry budget is gone: reconcile once against the run record —
    // a terminal status is only ever taken from the backend, never invented
    if (attempts === MAX_RECONNECTS + 1) reportError('Lost the live event stream for this run')
    reconcileDroppedStream(runId)
    return
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    // probe the run state first so we never reconnect to a finished stream
    const recordRequest = runLedger.beginRunRead(activeRun.value?.session)
    getRun(runId)
      .then((rec) => {
        // the terminal record is also the source of the unread timestamp; a
        // rejected record (deleted/superseded session) must not finalize either
        const accepted = recordRun(rec, recordRequest, { completed: rec.status === 'completed' })
        // 'waiting' = parked on an operator approval; the stream must go on
        if (rec.status === 'queued' || rec.status === 'running' || rec.status === 'waiting')
          connectEvents(runId)
        else if (accepted.accepted) finalizeRun(runId, rec.status, rec.error ?? null)
      })
      .catch(() => connectEvents(runId))
      .finally(() => runLedger.finishRunRead(recordRequest))
  }, 1200)
}

/**
 * Final reconciliation once the fast retry budget is gone. The run record is
 * the only honest source of the run's state: a still-active run keeps a slow
 * reconnect cadence (the next cycle reconciles again), a terminal record
 * finalizes the run with that real status, and a failed probe keeps the slow
 * cadence — the app never finalizes a run the backend still reports active.
 */
function reconcileDroppedStream(runId: string) {
  const recordRequest = runLedger.beginRunRead(activeRun.value?.session)
  getRun(runId)
    .then((rec) => {
      if (activeRun.value?.run_id !== runId) return
      // the terminal record is also the source of the unread timestamp; a
      // rejected record (deleted/superseded session) must not finalize either
      const accepted = recordRun(rec, recordRequest, { completed: rec.status === 'completed' })
      if (rec.status === 'queued' || rec.status === 'running' || rec.status === 'waiting') {
        slowReconnect(runId)
      } else if (accepted.accepted) {
        finalizeRun(runId, rec.status, rec.error ?? null)
      }
      // A terminal record the ledger gate rejected is intentionally left alone:
      // no finalize and no reconnect timer. The 5 s run-record poll recovers the
      // run once a record of the current incarnation arrives; finalizing from a
      // dead incarnation's record would resurrect a deleted session's state.
    })
    .catch(() => {
      if (activeRun.value?.run_id !== runId) return
      slowReconnect(runId)
    })
    .finally(() => runLedger.finishRunRead(recordRequest))
}

/** One slow reconnect round after the fast retry budget is gone. */
function slowReconnect(runId: string) {
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    connectEvents(runId)
  }, SLOW_RECONNECT_MS)
}

// -- adopted-run clock ------------------------------------------------------
// A run adopted from the backend (a reload, or a run started in another tab)
// has no local start time; the footer ticker needs one. One record fetch per
// adoption seeds it — the stream only restarts the clock on queued -> running.

/** Seed `runStartedAt` from the run record, once, for the followed run. */
function seedRunStartedAt(runId: string) {
  getRun(runId)
    .then((rec) => {
      const current = activeRun.value
      if (!current || current.run_id !== runId) return
      if (runStartedAt.value === null && rec.started > 0) runStartedAt.value = rec.started * 1000
    })
    .catch(() => undefined)
}

// Follow the run of the selected session: exactly one event stream at a time,
// opened when the followed run appears (started here or discovered live) and
// closed when it ends or the selection moves to another session. Runs on
// other sessions are not streamed; their liveness is tracked by the pool poll
// below, and selecting their session starts following them.
watch(
  () => activeRun.value?.run_id ?? null,
  (runId, prev) => {
    // switching the followed run (or its session) drops the previous draft
    if (prev !== runId) resetStreamingDraft()
    if (prev && prev !== runId) closeStream()
    if (!runId) {
      closeStream()
      return
    }
    setReconnectAttempts(runId, 0)
    connectEvents(runId)
    // a reload can land on a run that is already working — its record is the
    // only place the original start time survives
    seedRunStartedAt(runId)
  },
)

/**
 * Reconcile the live-run map and the per-session queue projection with the
 * backend pool: adopt the current run of every active session (another
 * session, a reload, or the FIFO head that just took over after a finish) and
 * drop runs that reached a terminal state while unattended.
 *
 * `GET /api/runs` returns records newest first; `pollRunSnapshot` folds them
 * through the ledger — which filters records of deleted/unproven names and
 * rejects a response a newer poll already superseded — and `sessionQueueViews`
 * restores the per-session FIFO, so an adopted run is always the session's
 * current run and never one queued behind it. Only active records are
 * projected — an older backend that returns none simply yields an empty dock.
 */
async function refreshLiveRuns() {
  const snapshot = await pollRunSnapshot(runLedger, () => listRuns(null), liveRuns.value)
  // null = the fetch failed (keep the last known state, retry next poll) or a
  // newer poll/deletion superseded this response (commit nothing at all)
  if (snapshot === null) return
  queueBySession.value = snapshot.views
  if (snapshot.liveChanged) {
    for (const session of snapshot.adopted) {
      // a new head run (the one before it finished): follow it, so the next
      // queued run's stream, transcript and Stop control take over
      forgetSessionUsage(session)
    }
    liveRuns.value = snapshot.live
  }
  for (const { session, run_id } of snapshot.unattended) {
    // finished (or replaced) while unattended — fetch the terminal state.
    // This predecessor read is not a newest-first ordering authority: a
    // newer equal-second completion may already be in the completed cache.
    const terminalRequest = runLedger.beginRunRead(session)
    getRun(run_id)
      .then((rec) => {
        // a rejected record (deleted/superseded session) proves nothing: the
        // run's terminal teardown must not resurrect its error card or retry
        if (recordRun(rec, terminalRequest).accepted)
          finalizeRun(run_id, rec.status, rec.error ?? null, false)
      })
      .catch(() => undefined)
      .finally(() => runLedger.finishRunRead(terminalRequest))
  }
}

// -- data loading ---------------------------------------------------------

/** Probe settings once (mount) and after each save; no polling is involved. */
async function probeSettings() {
  const request = ++settingsRequest
  try {
    const next = await getSettings()
    if (request !== settingsRequest) return
    settings.value = next
    settingsState.value = 'ready'
  } catch {
    if (request !== settingsRequest) return
    settings.value = null
    settingsState.value = 'unknown'
  }
}

/** Mark one session read at `now`, persisting the bounded stamp map. */
function markSeen(name: string | null) {
  if (!name) return
  const next = markSessionSeen(name, lastSeen.value)
  if (next === lastSeen.value) return
  lastSeen.value = next
  saveLastSeen(next)
}

/** Drop stamps for sessions the backend no longer lists (deleted sessions). */
function pruneSeen(validNames: string[]) {
  const next = pruneLastSeen(lastSeen.value, validNames)
  if (next === lastSeen.value) return
  lastSeen.value = next
  saveLastSeen(next)
}

/**
 * Fold one run-record reply through the ledger and report whether it was
 * accepted. Every caller gates its associated mutations (usage, cost, error,
 * retry, undo target) on `accepted` — a rejected reply is evidence about a
 * session that no longer exists or a response that was superseded, so nothing
 * may be written next to it.
 */
function recordRun(
  run: RunRecord,
  request: number,
  order: RunRecordOrderHints = {},
): RunRecordAcceptance {
  return runLedger.acceptRun(run, request, order)
}

/** Drop the local "undo preview answered 404" marks of departed sessions. */
function pruneUndoUnavailable(validNames: string[]) {
  const valid = new Set(validNames)
  let changed = false
  const next: Record<string, string> = {}
  for (const [key, runId] of Object.entries(undoUnavailableRun.value)) {
    if (valid.has(key)) next[key] = runId
    else changed = true
  }
  if (changed) undoUnavailableRun.value = next
}

/** Record a workspace selection in the persisted MRU list (memory survives blocked storage). */
function noteRecentWorkspace(id: string | null | undefined) {
  const value = typeof id === 'string' ? id.trim() : ''
  if (!value) return
  const stored = recordRecentWorkspace(value)
  recentWorkspaceIds.value = stored.length
    ? stored
    : pushRecentWorkspace(recentWorkspaceIds.value, value)
}

/** Drop recent ids the backend no longer lists, preserving MRU order. */
function pruneRecents(validIds: string[]) {
  recentWorkspaceIds.value = pruneRecentWorkspaces(recentWorkspaceIds.value, validIds)
}

/** Sidebar/palette workspace filter: a real workspace pick becomes recent. */
function onFilterWorkspace(id: string) {
  workspaceFilter.value = id
  if (id !== 'all') noteRecentWorkspace(id)
}

/**
 * Record a workspace link this tab just learned (a bind PATCH or an accepted
 * run on a fresh session), in both the session list and the override map the
 * next list refresh prunes. This is what unblocks the composer immediately.
 */
function bindSessionLocally(name: string, workspaceId: string | null | undefined) {
  const id = normalizeWorkspaceId(workspaceId)
  if (!id) return
  sessionWorkspaceOverrides.value = { ...sessionWorkspaceOverrides.value, [name]: id }
  sessions.value = sessions.value.map((session) =>
    session.name === name ? { ...session, workspace_id: id } : session,
  )
}

/** Forget a session's cached link (the backend refused a run for lack of one). */
function markSelectedSessionUnbound() {
  const name = selected.value
  if (!name) return
  const overrides = { ...sessionWorkspaceOverrides.value }
  delete overrides[name]
  sessionWorkspaceOverrides.value = overrides
  sessions.value = sessions.value.map((session) => {
    if (session.name !== name || session.workspace_id === undefined) return session
    const next = { ...session }
    delete next.workspace_id
    return next
  })
}

/**
 * Bind the picked workspace to the selected session through the documented
 * `PATCH /api/sessions/{name}` `{workspace_id}`. The pick stays visible on a
 * failure (one bounded inline error), and the composer stays blocked until a
 * bind actually succeeds — no silent/optimistic binding.
 */
async function bindSelectedSessionWorkspace(workspaceId: string) {
  const name = selected.value
  const id = normalizeWorkspaceId(workspaceId)
  if (!name || !id || bindingSession.value !== null) return
  bindingSession.value = name
  workspaceBindError.value = null
  try {
    const saved = await setSessionWorkspace(name, id)
    const savedId = normalizeWorkspaceId(saved.workspace_id) ?? id
    bindSessionLocally(name, savedId)
    if (selected.value === name) {
      pendingWorkspaceId.value = null
      workspacePromptForced.value = false
      workspaceBindError.value = null
      noteRecentWorkspace(savedId)
      // the prompt (and the focused radio) disappears: hand focus to the composer
      nextTick(() => document.getElementById('composer-input')?.focus())
    }
  } catch (e) {
    if (selected.value === name) workspaceBindError.value = errText(e).slice(0, 240)
  } finally {
    if (bindingSession.value === name) bindingSession.value = null
  }
}

/**
 * Workspace pick from the in-place prompt: bind an existing session at once, or
 * stage the explicit start-screen pick the first run will carry (the backend
 * links the new session when that run is accepted).
 */
function onWorkspaceStartSelect(workspaceId: string) {
  const id = normalizeWorkspaceId(workspaceId)
  if (!id) return
  pendingWorkspaceId.value = id
  workspaceBindError.value = null
  noteRecentWorkspace(id)
  if (selected.value) {
    void bindSelectedSessionWorkspace(id)
  } else {
    workspacePromptForced.value = false
  }
}

/**
 * At most one session-list read is in flight at a time. Callers that await a
 * refresh (`onCreateSession`, the fork/rewind flows) rely on the list they get
 * back being the COMMITTED one, and serializing is also what lets the monotonic
 * token below mean exactly one thing: "a deletion superseded this response".
 */
let sessionListQueue: Promise<void> = Promise.resolve()

function refreshSessions(silent = true): Promise<void> {
  const task = sessionListQueue.then(
    () => refreshSessionsNow(silent),
    () => refreshSessionsNow(silent),
  )
  sessionListQueue = task
  return task
}

async function refreshSessionsNow(silent: boolean): Promise<void> {
  try {
    // Monotonic, deletion-aware response token: a stale pre-delete list can
    // never commit after the deletion that superseded it, and the commit is
    // also what proves every listed name for the ledger's incarnation model.
    const next = await pollSessionList(runLedger, listSessions)
    if (next === null) return
    sessions.value = next
    const names = next.map((session) => session.name)
    pruneSeen(names)
    pruneUndoUnavailable(names)
    // drop overrides the list now reports identically (and vanished sessions)
    const overrides = sessionWorkspaceOverrides.value
    if (Object.keys(overrides).length > 0) {
      const byName = new Map(next.map((session) => [session.name, session]))
      const pruned: Record<string, string> = {}
      for (const [name, id] of Object.entries(overrides)) {
        const entry = byName.get(name)
        if (entry && normalizeWorkspaceId(entry.workspace_id) !== id) pruned[name] = id
      }
      if (Object.keys(pruned).length !== Object.keys(overrides).length) {
        sessionWorkspaceOverrides.value = pruned
      }
    }
  } catch (e) {
    if (!silent || errors.value.length === 0) reportError(errText(e))
  }
}

async function refreshWorkspaces(silent = true) {
  try {
    const next = await listWorkspaces()
    workspaces.value = next
    pruneRecents(next.map((workspace) => workspace.id))
    // a simultaneously running rename could otherwise point at a deleted workspace
    const renaming = renameWorkspaceTarget.value
    if (renaming && !next.some((workspace) => workspace.id === renaming.id)) {
      renameWorkspaceTarget.value = null
    }
  } catch (e) {
    if (!silent || errors.value.length === 0) reportError(errText(e))
  }
}

/**
 * Monotonic session-load token: only the newest load may commit events,
 * selection, loading and seen state, so a slow response for session A can
 * never overwrite a newer switch to session B.
 */
let sessionLoadRequest = 0

/** Session pick or create: close the mobile drawer, then load. */
async function loadSession(name: string) {
  const request = ++sessionLoadRequest
  // The ledger's incarnation of this name at issue time. A deletion while this
  // read is in flight bumps it, and the load must then commit nothing: a late
  // session load can never reselect — or revalidate — a deleted name.
  const incarnation = runLedger.incarnationOf(name)
  // a session choice (row click or create) dismisses the mobile drawer
  if (drawerQuery?.matches && !sidebarCollapsed.value) sidebarCollapsed.value = true
  // never show the previous session's live draft while this one loads
  resetStreamingDraft()
  // an in-place workspace pick belongs to the session it was made for
  pendingWorkspaceId.value = null
  bindingSession.value = null
  workspaceBindError.value = null
  workspacePromptForced.value = false
  loading.value = true
  // Until the matching detail arrives, no revision can authorize a rewind of
  // the transcript currently on screen (including a failed/superseded load).
  sessionRevision.value = null
  closeSubagent()
  try {
    const [detail, runtime, helpers] = await Promise.all([
      getSession(name),
      getSessionRuntimeEvents(name).catch(() => ({ name, events: [] as RunEvent[] })),
      listSessionSubagents(name).catch(() => [] as SubagentInfo[]),
    ])
    // a newer load superseded this one: its commits are the only ones that count
    if (request !== sessionLoadRequest) return
    // deleted while this load was in flight: nothing below may commit
    if (runLedger.incarnationOf(name) !== incarnation) return
    // This successful detail read is an EXISTENCE PROOF: the name is usable
    // again, and only for the incarnation the ledger now holds.
    runLedger.proveSession(name)
    replaceSessionEvents(
      detail.events,
      typeof detail.revision === 'string' ? detail.revision : null,
    )

    maxSeq = detail.events.reduce((m, e) => Math.max(m, e.seq), 0)
    setRuntimeHistory(runtime.events)
    setSubagentHistory(helpers)
    // the detail read is authoritative for the link; the list refresh may lag
    if (detail.workspace_id) bindSessionLocally(name, detail.workspace_id)
    selected.value = name
    // opening a session consumes its unread dot (persisted for the next reload)
    markSeen(name)
    errors.value = []
    refreshUsageForSession(name)
    // the run record is the only place a failure survives a reload (G-5)
    syncRunOutcome(name)
  } catch (e) {
    // a superseded load's failure is noise for the session now on screen
    if (request === sessionLoadRequest) reportError(errText(e))
  } finally {
    // only the newest load owns the loading flag
    if (request === sessionLoadRequest) loading.value = false
  }
}

// -- actions ---------------------------------------------------------------

/**
 * Submit one task. A live run on the selected session is no longer a blocker:
 * the backend keeps its per-session FIFO, so the request queues behind it. The
 * composer shows honest "runs after the current run finishes" copy, and clears
 * its draft only when this call reports the submission accepted.
 */
async function startNewRun(payload: {
  task: string
  mode: RunMode
  provider: RunProvider | null
  /** Composer submission token; its acceptance outcome drives the draft clear. */
  token?: number
}) {
  errors.value = []
  // "select a workspace to start": never submit a run without a bound workspace.
  const workspaceId = nextRunWorkspaceId.value
  if (workspaceRequired.value || !workspaceId) {
    // keep the in-place prompt (and the operator's pick) up; clear only the
    // composer's pending-submit marker so the draft stays editable
    workspacePromptForced.value = true
    if (typeof payload.token === 'number') {
      submitResult.value = { token: payload.token, accepted: false }
    }
    return
  }
  const request: RunRequestState = {
    task: payload.task,
    mode: payload.mode,
    provider: payload.provider,
    session: selected.value,
    // The run carries the bound workspace only: a session's own link, or the
    // explicit start-screen pick. The sidebar filter is never a run fallback.
    workspace_id: workspaceId,
  }
  let accepted = false
  try {
    const res = await startRun({
      task: request.task,
      mode: request.mode,
      provider: request.provider,
      session: request.session,
      workspace_id: request.workspace_id,
      // opt into the ephemeral live `token` frames for the followed run
      stream_tokens: true,
    })
    accepted = true
    // The backend accepted a run for this session: that is an existence proof
    // (it also covers a name recreated after a deletion), and the new run
    // supersedes every cached or in-flight outcome recorded before it.
    runLedger.proveSession(res.session)
    runLedger.supersedeRun(res.session)
    // The backend links a fresh session to this workspace; mirror it locally so
    // the composer never flashes the prompt while the list refresh is in flight.
    bindSessionLocally(res.session, request.workspace_id)
    if (pendingWorkspaceId.value === request.workspace_id) pendingWorkspaceId.value = null
    workspaceBindError.value = null
    workspacePromptForced.value = false
    requestByRun.value = { ...requestByRun.value, [res.run_id]: request }
    // The run record itself carries no workspace link; the ledger consumes this
    // when the completed record arrives so the undo action can name it honestly.
    runLedger.captureWorkspace(res.run_id, request.workspace_id)
    setLastEventId(res.run_id, 0)
    setReconnectAttempts(res.run_id, 0)
    // A session without a followed run gets this one; a submission behind a
    // working run joins the queue and must never replace the run currently
    // being followed and streamed.
    if (!liveRuns.value[res.session]) {
      resetStreamingDraft()
      forgetSessionUsage(res.session)
      liveRuns.value = {
        ...liveRuns.value,
        [res.session]: { run_id: res.run_id, session: res.session, status: res.status },
      }
      // no stop can be in flight for this session here — its run would still
      // be live — and another session's in-flight stop (keyed by run id) must
      // survive this branch, so stoppingRunId needs no reset
      runStartedAt.value = Date.now()
      if (res.session !== selected.value) {
        // a fresh session: the stream will replay everything from the start
        selected.value = res.session
        replaceSessionEvents([])
        maxSeq = 0
        setRuntimeHistory([])
      }
    } else if (res.status === 'queued') {
      // Show the accepted run immediately; the pool snapshot requested below
      // replaces this projection with the authoritative FIFO (deduped by id).
      queueBySession.value = withQueuedRun(queueBySession.value, {
        run_id: res.run_id,
        session: res.session,
        task: request.task,
        status: res.status,
        created: Math.floor(Date.now() / 1000),
      })
    }
    // a run started under a workspace is a strong recency signal
    if (request.workspace_id) noteRecentWorkspace(request.workspace_id)
    // a new attempt supersedes the previous failure and its error card
    clearRunError(res.session)
    clearRetryAction(res.session)
    if (payload.provider) {
      providerBySession.value = { ...providerBySession.value, [res.session]: payload.provider }
    }
    // the activeRun watcher opens the stream for a newly followed run; the
    // pool refresh adopts the next queued run as soon as the current one ends
    void refreshLiveRuns()
    refreshSessions()
  } catch (e) {
    // The request never became a run: nothing was consumed (the composer
    // clears only an accepted submission), so the draft stays exactly as typed.
    if (e instanceof ApiError && isSelectWorkspaceMessage(e.message)) {
      // Forward-compatible net for the documented no-workspace refusal: this
      // client already preempts the case, so an enforcing backend must land on
      // the same in-place picker rather than a toast. The bound link is
      // forgotten so the next pick re-resolves it.
      markSelectedSessionUnbound()
      workspacePromptForced.value = true
    } else {
      reportError(errText(e))
    }
  } finally {
    if (typeof payload.token === 'number') {
      submitResult.value = { token: payload.token, accepted }
    }
  }
}

/** Retry the selected session's failed run (the inline error card's action). */
async function retryLastRun() {
  const request = retryRequest.value
  if (!request || runActive.value) return
  if (request.session && request.session !== selected.value) selected.value = request.session
  // The retry carries the session's current bound workspace (or shows the
  // in-place prompt); it never re-uses a stale request workspace or the filter.
  await startNewRun({ task: request.task, mode: request.mode, provider: request.provider })
}

/** Answer a pending approval; the card flips when the approval_resolved event
 * arrives on the run stream (or is recorded locally when we are not following
 * that run — e.g. answering from a reopened session). An optional `scope`
 * asks the backend to remember the pair for this session; the applied scope
 * is read back from the response, so an older backend that ignored the field
 * is reported honestly as one-shot instead of pretending it stuck. */
async function resolveApproval(
  runId: string,
  approvalId: string,
  allow: boolean,
  scope: ApprovalScope = 'once',
): Promise<boolean> {
  let applied: AppliedApprovalScope
  try {
    const result = await answerRunApproval(runId, approvalId, { allow, scope })
    applied = appliedApprovalScope(result)
  } catch (e) {
    reportError(errText(e))
    return false
  }
  if (scope === 'session') {
    const notice = approvalOutcomeNotice(scope, applied)
    if (notice) showNotice(notice)
  }
  const followed = activeRun.value
  if (!followed || followed.run_id !== runId) {
    // not following that run (e.g. answering from a reopened session): record
    // the resolution locally so the card flips
    const helperId = runtimeItems.value.find(
      (item): item is ApprovalItem =>
        item.type === 'approval' && item.approvalId === approvalId,
    )?.subagentId
    ingestRuntimeEvent({
      type: 'approval_resolved',
      approval_id: approvalId,
      decision: allow ? 'allow' : 'deny',
      run_id: runId,
      at: Math.floor(Date.now() / 1000),
      ...(helperId !== undefined ? { subagent_id: helperId } : {}),
    })
  } else if (followed.status === 'waiting') {
    // optimistic: the run resumes as soon as the backend accepts the decision;
    // the stream's next run_status re-parks it if another approval shows up
    patchLiveRun(runId, { status: 'running' })
  }
  return true
}

/**
 * Answer a structured operator question (the additive `decision: "answer"`
 * body on the approvals route). Mirrors `resolveApproval`: the card flips when
 * the `approval_resolved` event arrives on the run stream, or is recorded
 * locally when this app is not following that run.
 */
async function answerQuestion(
  runId: string,
  approvalId: string,
  labels: string[],
): Promise<boolean> {
  try {
    await answerRunQuestion(runId, approvalId, labels)
  } catch (e) {
    reportError(errText(e))
    return false
  }
  const followed = activeRun.value
  if (!followed || followed.run_id !== runId) {
    // not following that run: record the resolution locally so the card flips
    const helperId = runtimeItems.value.find(
      (item): item is ApprovalItem =>
        item.type === 'approval' && item.approvalId === approvalId,
    )?.subagentId
    ingestRuntimeEvent({
      type: 'approval_resolved',
      approval_id: approvalId,
      decision: 'answer',
      run_id: runId,
      at: Math.floor(Date.now() / 1000),
      ...(helperId !== undefined ? { subagent_id: helperId } : {}),
    })
  } else if (followed.status === 'waiting') {
    // optimistic: the run resumes as soon as the backend accepts the answer
    patchLiveRun(runId, { status: 'running' })
  }
  return true
}

async function requestStop() {
  const run = activeRun.value
  if (!run || stopping.value) return
  stoppingRunId.value = run.run_id
  try {
    const res = await stopRun(run.run_id)
    // a queued run is cancelled immediately; a running run unwinds and the
    // run_end event finishes the flow. Tokens may stall mid-stop: drop the
    // draft (only if we still follow this run — a switch must not clear the
    // new session's just-started draft).
    if (activeRun.value?.run_id === run.run_id) resetStreamingDraft()
    if (res.status === 'cancelled') finalizeRun(run.run_id, 'cancelled', null)
  } catch (e) {
    if (stoppingRunId.value === run.run_id) stoppingRunId.value = null
    reportError(errText(e))
  }
}

/**
 * Queue one explicit operator steer on the followed run (wave 23): the text is
 * applied at the run's NEXT step — it never starts or queues a task. The
 * backend's 200 is the only acceptance; the composer clears its draft from
 * `steerResult`, and the confirmation says plainly that the text is queued for
 * the next step (the transcript entry arrives over the run SSE stream later).
 */
async function steerActiveRun(payload: { text: string; token: number }) {
  const run = activeRun.value
  const text = payload.text.trim()
  if (!run || !steerAvailability(run).visible || steerTextError(text) !== null) {
    steerResult.value = { token: payload.token, accepted: false }
    return
  }
  try {
    const result = await steerRun(run.run_id, text)
    steerPending.value = result.pending
    steerResult.value = { token: payload.token, accepted: true }
    showNotice(steeredNotice(result))
  } catch (e) {
    steerResult.value = { token: payload.token, accepted: false }
    reportError(
      steerFailureNotice({
        status: e instanceof ApiError ? e.status : undefined,
        detail: errText(e),
      }),
    )
  }
}

/**
 * Cancel one run queued behind the current run (`POST /api/runs/{id}/stop`).
 * The backend cancels a queued run immediately; the row leaves the projection
 * right away and the pool refresh confirms it. The button stays focusable
 * while the request is in flight, so cancellation never drops keyboard focus.
 */
async function stopQueuedRun(runId: string) {
  if (!runId || queueStopping.value[runId]) return
  const hadFocus = document.activeElement?.getAttribute('data-queued-run') === runId
  queueStopping.value = { ...queueStopping.value, [runId]: true }
  try {
    const res = await stopRun(runId)
    if (res.status === 'cancelled' || res.status === 'completed' || res.status === 'failed') {
      queueBySession.value = withoutRun(queueBySession.value, runId)
      if (requestByRun.value[runId]) {
        const requests = { ...requestByRun.value }
        delete requests[runId]
        requestByRun.value = requests
      }
    }
  } catch (e) {
    // a 404 means it already left the queue; either way the refresh reconciles
    reportError(errText(e))
  } finally {
    const nextStopping = { ...queueStopping.value }
    delete nextStopping[runId]
    queueStopping.value = nextStopping
    void refreshLiveRuns()
    if (hadFocus) {
      // the row disappears with this update — never strand focus on <body>
      void nextTick(() => {
        if (document.activeElement === document.body) {
          document.getElementById('composer-input')?.focus()
        }
      })
    }
  }
}

async function forceQueuedTask(runId: string) {
  if (!runId || queueForcing.value[runId]) return
  const row = queueView.value.rows.find((r) => r.run_id === runId)
  const position = row?.position ?? 1
  queueForcing.value = { ...queueForcing.value, [runId]: true }
  try {
    const result = await apiForceQueuedRun(runId)
    steerPending.value = result.pending
    showNotice(queuedForceNotice(position))
    // Do NOT remove the row optimistically; backend cancels only when applied.
    setTimeout(() => {
      void refreshLiveRuns()
    }, 600)
  } catch (e) {
    showNotice(
      forceQueueFailureNotice({
        status: e instanceof ApiError ? e.status : 0,
        detail: e instanceof ApiError ? e.message : String(e),
      }),
    )
  } finally {
    const nextForcing = { ...queueForcing.value }
    delete nextForcing[runId]
    queueForcing.value = nextForcing
  }
}

/**
 * Move one queued run to the front of its own session's waiting queue
 * ("Run next", `POST /api/runs/{run_id}/run-next`). This is a reorder, never a
 * cancellation: the current run keeps going and the promoted task starts next
 * for that session. Rows are NOT reordered optimistically (the record list
 * keeps submission order), so a successful promote simply refreshes the live
 * pool and the dock reconciles statuses/terminal rows from that snapshot.
 */
async function promoteQueuedTask(runId: string) {
  if (!runId || queueNexting.value[runId]) return
  const row = queueView.value.rows.find((r) => r.run_id === runId)
  const position = row?.position ?? 1
  queueNexting.value = { ...queueNexting.value, [runId]: true }
  try {
    await apiPromoteQueuedRun(runId)
    showNotice(queueNextNotice(position))
    // Authoritative order: replace the local projection with the pool snapshot.
    await refreshLiveRuns()
  } catch (e) {
    showNotice(
      queueNextFailureNotice({
        status: e instanceof ApiError ? e.status : 0,
        detail: e instanceof ApiError ? e.message : String(e),
      }),
    )
  } finally {
    const nextNexting = { ...queueNexting.value }
    delete nextNexting[runId]
    queueNexting.value = nextNexting
  }
}

/** Workspace dialog closed (created or cancelled): re-list so the sidebar filter and
 * the New Session dialog see the latest workspaces without a page reload. */
function onWorkspaceDialogClose() {
  workspaceDialogOpen.value = false
  refreshWorkspaces()
}

// -- workspace rename & reorder ----------------------------------------------
// The sidebar group header menu targets one registered workspace at a time;
// the shell owns the API calls, the optimistic list state and the toasts.

/** Open the rename dialog for a registered workspace. */
function openWorkspaceRename(workspace: Workspace) {
  renameWorkspaceTarget.value = workspace
}

function closeWorkspaceRename() {
  renameWorkspaceTarget.value = null
}

/** The dialog saved a new name: swap it into the list in place (order intact). */
function onWorkspaceRenamed(workspace: Workspace) {
  workspaces.value = workspaces.value.map((item) =>
    item.id === workspace.id ? { ...item, ...workspace } : item,
  )
  renameWorkspaceTarget.value = null
}

/** Rename failed: the dialog shows it inline; the shell also raises the toast. */
function onWorkspaceRenameError(message: string) {
  reportError(`Rename failed: ${message}`)
}

/**
 * Move one workspace up/down in the persisted order. The local list reorders
 * immediately; the server response (or a background reload) is the truth. On
 * failure the previous order is restored and the standard toast reports it, so
 * an older backend without the endpoint degrades to "action offered, nothing
 * changes".
 */
async function onMoveWorkspace(id: string, delta: number) {
  if (workspaceMoving.value) return
  const previous = workspaces.value
  const current = previous.map((workspace) => workspace.id)
  const next = moveWorkspaceId(current, id, delta)
  if (isSameOrder(current, next)) return

  const byId = new Map(previous.map((workspace) => [workspace.id, workspace] as const))
  const optimistic: Workspace[] = []
  for (const workspaceId of next) {
    const workspace = byId.get(workspaceId)
    if (workspace) optimistic.push(workspace)
  }
  workspaces.value = optimistic
  workspaceMoving.value = true
  try {
    const saved = await reorderWorkspaces(next)
    // a well-formed response is the persisted order; keep the optimistic one if
    // the backend returned an empty/unexpected body
    if (saved.length) workspaces.value = saved
  } catch (e) {
    workspaces.value = previous
    reportError(`Reorder failed: ${errText(e)}`)
  } finally {
    workspaceMoving.value = false
  }
}

// -- composer commands, shortcut help & stop gesture --------------------------
// The `/` menu's first-party actions are performed here; every result is an
// honest neutral notice (or the standard error toast for real failures).

function dismissNotice(): void {
  if (commandNoticeTimer) {
    clearTimeout(commandNoticeTimer)
    commandNoticeTimer = null
  }
  commandNotice.value = null
}

async function runCommandNoticeAction(): Promise<void> {
  const action = commandNotice.value?.onAction
  dismissNotice()
  if (action) await action()
}

/** Show one neutral, auto-dismissing notice (command results and usage hints). */
function showNotice(
  message: string,
  opts?: { actionLabel?: string; onAction?: () => void | Promise<void> },
): void {
  const text = message.trim()
  if (!text) return
  commandNotice.value = {
    text,
    ...(opts?.actionLabel && opts.onAction
      ? { actionLabel: opts.actionLabel, onAction: opts.onAction }
      : {}),
  }
  if (commandNoticeTimer) clearTimeout(commandNoticeTimer)
  commandNoticeTimer = setTimeout(() => {
    commandNoticeTimer = null
    commandNotice.value = null
  }, 6000)
}

/** Remember a catalogue for the help overlay (base + discovered commands). */
function setHelpCatalog(baseCommands: BaseCommand[], commands: CommandInfo[]): void {
  helpCatalog.value = { baseCommands, commands }
  helpCatalogState.value = 'ready'
}

/** Fetch the command catalogue for `?`/Ctrl+⌘+/ opens (fail-soft). */
async function loadHelpCatalog(): Promise<void> {
  if (helpCatalogState.value === 'loading') return
  helpCatalogState.value = 'loading'
  try {
    const catalog = await listCommands()
    setHelpCatalog(catalog.baseCommands, catalog.commands)
  } catch {
    helpCatalogState.value = 'error'
  }
}

function openShortcutHelp(baseCommands?: BaseCommand[], commands?: CommandInfo[]): void {
  if (Array.isArray(baseCommands) && Array.isArray(commands)) {
    setHelpCatalog(baseCommands, commands)
  }
  helpOpen.value = true
  if (helpCatalogState.value !== 'ready') void loadHelpCatalog()
}

/** `/compact`: compact the selected session in place, then reload its transcript. */
async function runCompactCommand(): Promise<void> {
  const name = selected.value
  if (!name) {
    showNotice('Open a session before using /compact.')
    return
  }
  if (compactBusy.value) {
    showNotice('A compaction is already running.')
    return
  }
  compactBusy.value = true
  try {
    const result = await compactSession(name)
    if (result.compacted) {
      const counts =
        typeof result.before_events === 'number' && typeof result.after_events === 'number'
          ? ` (${result.before_events} → ${result.after_events} events)`
          : ''
      await loadSession(name)
      showNotice(`Session compacted${counts}.`)
    } else if (result.degraded || typeof result.warning === 'string') {
      showNotice(formatCompactionWarning(result.warning))
    } else {
      showNotice(
        result.reason
          ? `Not compacted: ${result.reason}.`
          : 'Not compacted — there was nothing to compact.',
      )
    }
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      showNotice('A run is live on this session — stop it or wait for it to finish, then compact.')
    } else if (e instanceof ApiError && e.status === 404) {
      // the session may have been deleted, or this backend may not serve /compact
      showNotice('Compaction is unavailable for this session (missing session or older backend).')
    } else {
      reportError(`Compaction failed: ${errText(e)}`)
    }
  } finally {
    compactBusy.value = false
  }
}

/** `/export`: reuse the shared session export download flow (Markdown). */
async function runExportCommand(): Promise<void> {
  const name = selected.value
  if (!name) {
    showNotice('Open a session before using /export.')
    return
  }
  try {
    await downloadSessionExport(name, 'markdown')
    showNotice('Markdown export downloaded.')
  } catch (e) {
    reportError(`Export failed: ${errText(e)}`)
  }
}

/** One first-party base action chosen from the `/` menu or typed directly. */
function onComposerCommand(request: ComposerCommandRequest): void {
  lastCommandMode.value = request.mode
  const action = request.action
  if (!isBaseCommandAction(action)) {
    showNotice(`/${request.name} is not available in the web workspace yet.`)
    return
  }
  switch (action) {
    case 'compact':
      void runCompactCommand()
      break
    case 'export':
      void runExportCommand()
      break
    case 'help':
      openShortcutHelp(request.baseCommands, request.commands)
      break
    case 'status':
      if (!selected.value) {
        showNotice('Open a session to see its status.')
        break
      }
      lastCommandMode.value = request.mode
      statusOpen.value = true
      void loadMcpStatus()
      break
    case 'permission':
      permissionOpen.value = true
      break
    case 'mode':
      showNotice('Use the Mode control next to the composer to switch cooperation modes.')
      break
    case 'new':
      newSessionOpen.value = true
      break
  }
}

/** `?` (fixed alias) or the current shortcut-reference chord opens the reference. */
function onHelpShortcut(e: KeyboardEvent): void {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat) return
  // The plain `?` alias is deliberately fixed; only the modifier chord is
  // rebindable (Settings → Keyboard).
  const questionMarkAlias =
    e.key === '?' && e.ctrlKey !== true && e.metaKey !== true && e.altKey !== true
  const boundChord = matchesBinding(e, keybindings.value['shortcut-help'])
  if (!questionMarkAlias && !boundChord) return
  const target = e.target instanceof Element ? e.target : null
  const editable = !!target?.closest('input, textarea, [contenteditable="true"]')
  // `?` typed inside a text field is just a question mark; a modifier chord is safe
  if (editable && !e.ctrlKey && !e.metaKey) return
  // a dialog already owns the screen (help itself included)
  if (document.querySelector('[role="dialog"]')) return
  e.preventDefault()
  openShortcutHelp()
}

let lastEscapeAt: number | null = null

/** Double Escape (≤500 ms) inside the conversation stops the followed run. */
function onStopShortcut(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return
  const target = e.target instanceof Element ? e.target : null
  const approvalFocused = !!target?.closest('.approval, .approval-dock, [role="dialog"]')
  const inConversation =
    !target || target === document.body || !!target.closest('.chat-shell')
  const usable = canUseStopGesture({
    runActive: runActive.value,
    composing: e.isComposing || e.keyCode === 229,
    repeat: e.repeat,
    defaultPrevented: e.defaultPrevented,
    dialogOpen: !!document.querySelector('[role="dialog"]'),
    approvalFocused,
    drawerOpen: drawerQuery?.matches === true && !sidebarCollapsed.value,
    outsideConversation: !inConversation,
  })
  if (!usable) {
    lastEscapeAt = null
    return
  }
  const now = Date.now()
  if (isStopGesture(lastEscapeAt, now)) {
    lastEscapeAt = null
    // the existing stop endpoint; requestStop is fail-soft (error toast only)
    void requestStop()
  } else {
    lastEscapeAt = now
  }
}

/** Open the read-only persisted run-history dialog for one session. */
function openRunHistory(session: SessionInfo): void {
  runHistorySession.value = session
}

/** Pin/unpin a session optimistically; roll back and report one bounded error on failure. */
async function onSessionPinned(name: string, pinned: boolean): Promise<void> {
  const before = sessions.value.find((session) => session.name === name)?.pinned === true
  if (!sessions.value.some((session) => session.name === name)) return
  sessions.value = sessions.value.map((session) =>
    session.name === name ? { ...session, pinned } : session,
  )
  try {
    await setSessionPinned(name, pinned)
  } catch (e) {
    // Reconcile against the server (the authoritative list); only when that
    // refresh itself fails fall back to the captured prior value, and only
    // while this optimistic write is still the row's current state.
    try {
      await refreshSessions()
    } catch {
      sessions.value = rollbackPinnedSession(sessions.value, name, pinned, before)
    }
    const detail = e instanceof ApiError ? e.message : 'request failed'
    showNotice(`Could not ${pinned ? 'pin' : 'unpin'} session: ${detail}`)
  }
}

/** Archive/unarchive a session optimistically; roll back and report one bounded error on failure. */
async function onSessionArchived(name: string, archived: boolean): Promise<void> {
  const before = sessions.value.find((session) => session.name === name)?.archived === true
  if (!sessions.value.some((session) => session.name === name)) return
  sessions.value = sessions.value.map((session) =>
    session.name === name ? { ...session, archived } : session,
  )
  try {
    await setSessionArchived(name, archived)
  } catch (e) {
    // Reconcile against the server (the authoritative list); only when that
    // refresh itself fails fall back to the captured prior value, and only
    // while this optimistic write is still the row's current state.
    try {
      await refreshSessions()
    } catch {
      sessions.value = rollbackArchivedSession(sessions.value, name, archived, before)
    }
    const detail = e instanceof ApiError ? e.message : 'request failed'
    showNotice(`Could not ${archived ? 'archive' : 'unarchive'} session: ${detail}`)
  }
}

async function undoDeletedSession(trash: SessionTrashRef): Promise<void> {
  try {
    const result = await restoreSessionTrash(trash.id)
    await refreshSessions()
    // Restoring returns the session to the list; never silently reopen it.
    showNotice(trashRestoredNotice(result?.name ?? 'session'))
  } catch (e) {
    const status = e instanceof ApiError ? e.status : undefined
    const detail = e instanceof ApiError ? e.message : String(e)
    showNotice(trashRestoreFailureMessage(status, detail))
  }
}

/** Sidebar deleted a session: drop the selection/view state if it was open, then re-list. */
function onSessionDeleted(name: string, trash?: SessionTrashRef) {
  if (rewindTarget.value?.session === name) rewindTarget.value = null
  if (selected.value === name) {
    selected.value = null
    replaceSessionEvents([])
    setRuntimeHistory([])
    setSubagentHistory([])
    closeSubagent()
  }
  // Run ids this tab knows belong to the DEAD incarnation: the ledger keeps
  // them as a cutoff so a recreated session with the same name can never adopt
  // a record the backend retained for the deleted one.
  const staleRunIds = new Set<string>()
  const live = liveRuns.value[name]
  if (live) staleRunIds.add(live.run_id)
  for (const row of queueBySession.value[name]?.rows ?? []) staleRunIds.add(row.run_id)
  const lastRun = lastRunBySession.value[name]
  if (lastRun) staleRunIds.add(lastRun.run_id)
  const completedRun = latestCompletedRunBySession.value[name]
  if (completedRun) staleRunIds.add(completedRun.run_id)
  if (queueBySession.value[name]) {
    const queues = { ...queueBySession.value }
    delete queues[name]
    queueBySession.value = queues
  }
  // the live run of a deleted session can never finalize or be followed again
  if (live) {
    if (stoppingRunId.value === live.run_id) stoppingRunId.value = null
    const rest = { ...liveRuns.value }
    delete rest[name]
    liveRuns.value = rest
  }
  // submission bookkeeping for the deleted session can never finalize
  const staleRequests = Object.entries(requestByRun.value).filter(
    ([, request]) => request.session === name,
  )
  if (staleRequests.length > 0) {
    const requests = { ...requestByRun.value }
    for (const [runId] of staleRequests) delete requests[runId]
    requestByRun.value = requests
  }
  const restUsage = { ...runUsageBySession.value }
  delete restUsage[name]
  runUsageBySession.value = restUsage
  // the split belongs to the deleted session too; never resurrect it
  const splits = { ...runUsageByRoleBySession.value }
  delete splits[name]
  runUsageByRoleBySession.value = splits
  // the estimate belongs to the deleted session too; never resurrect it
  const costs = { ...runCostBySession.value }
  delete costs[name]
  runCostBySession.value = costs
  // the per-role estimate belongs to the deleted session too
  const roleCosts = { ...runCostByRoleBySession.value }
  delete roleCosts[name]
  runCostByRoleBySession.value = roleCosts
  if (lastSeen.value[name] !== undefined) {
    const seen = { ...lastSeen.value }
    delete seen[name]
    lastSeen.value = seen
    saveLastSeen(seen)
  }
  if (undoUnavailableRun.value[name]) {
    const unavailable = { ...undoUnavailableRun.value }
    delete unavailable[name]
    undoUnavailableRun.value = unavailable
  }
  // Bumps the name's incarnation, tombstones it, drops both run-record caches
  // for it and supersedes every outstanding session-list read — so neither a
  // stale pre-delete list nor a late run-record reply can commit afterwards.
  runLedger.deleteSession(name, staleRunIds)
  clearRunError(name)
  clearRetryAction(name)
  refreshSessions()
  if (trash?.id) {
    showNotice(`Deleted "${name}".`, {
      actionLabel: 'Undo',
      onAction: () => undoDeletedSession(trash),
    })
  }
}

async function onCreateSession(payload: { title: string; workspace_id: string }) {
  // "select a workspace to start": the dialog disables Create, this is the guard.
  if (!canStartRun(payload.workspace_id)) return
  try {
    const created = await createSession({
      title: payload.title || undefined,
      workspace_id: payload.workspace_id,
    })
    noteRecentWorkspace(payload.workspace_id)
    bindSessionLocally(created.name, payload.workspace_id)
    // The backend created this name: an existence proof, so a same-named
    // session deleted earlier in this tab starts a clean, usable incarnation.
    runLedger.proveSession(created.name)
    newSessionOpen.value = false
    await refreshSessions()
    await loadSession(created.name)
  } catch (e) {
    reportError(errText(e))
  }
}

// -- mobile drawer --------------------------------------------------------------
// Below 768px the sidebar overlays the transcript (style.css). Opening it is
// only possible via the expand button, so it can take focus; while open the
// chat shell is inert, Escape or the backdrop closes it, and choosing a
// session closes it too. Selecting a session closes the drawer (see
// onSelectSession).

const chatShellEl = ref<HTMLElement | null>(null)

function syncShellInert() {
  const el = chatShellEl.value
  if (!el) return
  if (!sidebarCollapsed.value && drawerQuery?.matches) el.setAttribute('inert', '')
  else el.removeAttribute('inert')
}

watch([sidebarCollapsed, () => drawerQuery?.matches], syncShellInert)

function expandSidebar() {
  sidebarCollapsed.value = false
  // move focus into the drawer so keyboard users land on its controls
  nextTick(() => {
    document.querySelector<HTMLElement>('.sidebar button[aria-label="Collapse sidebar"]')?.focus()
  })
}

function collapseDrawer() {
  if (sidebarCollapsed.value) return
  sidebarCollapsed.value = true
  // the same Escape that closed the drawer must not arm the double-Esc stop
  lastEscapeAt = null
  if (drawerQuery?.matches) {
    // the expand button is re-created by v-if — focus the fresh element
    nextTick(() => {
      document.querySelector<HTMLElement>('button.sidebar-expand')?.focus()
    })
  }
}

/**
 * Escape dismisses exactly one layer, topmost first: palette → dialogs →
 * mobile drawer. The palette and dialogs dismiss themselves — their focus
 * traps only let the topmost one react — so this handler is the drawer's last
 * resort and only acts while the drawer is the layer on top. An Escape already
 * handled elsewhere (`defaultPrevented`, e.g. clearing the sidebar search) is
 * left alone rather than also closing the drawer.
 */
function topmostEscapeLayer(): 'palette' | 'dialog' | 'drawer' | null {
  if (paletteOpen.value) return 'palette'
  if (document.querySelector('[role="dialog"]')) return 'dialog'
  if (!sidebarCollapsed.value && drawerQuery?.matches) return 'drawer'
  return null
}

function onDrawerEscape(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented) return
  if (topmostEscapeLayer() !== 'drawer') return
  e.stopPropagation()
  collapseDrawer()
}

// -- theme mode ---------------------------------------------------------------
// The OS scheme drives the design tokens in style.css by default. The footer
// selector and the Settings → Appearance radio group pin light/dark by writing
// `data-theme` on <html>, or return to 'system' (attribute removed, media query
// authoritative); the choice is persisted in localStorage, and naive-ui's theme
// follows `isDark`.
const schemeQuery = window.matchMedia('(prefers-color-scheme: dark)')
const systemDark = ref(schemeQuery.matches)
const themeMode = ref<ThemeMode>(readThemeMode())
const isDark = computed(() => resolveDark(themeMode.value, systemDark.value))

function syncTheme() {
  applyThemeAttribute(themeMode.value, isDark.value)
}

function onSchemeChange(e: MediaQueryListEvent) {
  systemDark.value = e.matches
}

/** Footer selector or Settings Appearance changed the theme; keep shell + naive-ui in sync. */
function onThemeChange(mode: ThemeMode) {
  themeMode.value = mode
  saveThemeMode(mode)
}

// apply before the first paint so a pinned scheme does not flash the OS one
syncTheme()
watch([themeMode, isDark], syncTheme)

/**
 * naive-ui overrides for the current scheme plus the operator-selected accent:
 * the static base palette provides every non-accent value, and the accent
 * mapping from ./theme overrides the primary family so NATIVE naive-ui primary
 * controls (n-button type=primary, switches, input focus borders, …) follow
 * Settings → Appearance exactly like the CSS-token chrome. Computed, so an
 * accent or light/dark change re-renders native controls immediately.
 */
const configThemeOverrides = computed(() => {
  const scheme = isDark.value ? 'dark' : 'light'
  const base = isDark.value ? darkThemeOverrides : themeOverrides
  return {
    ...base,
    common: { ...base.common, ...accentThemeOverrides(accent.value, scheme).common },
  }
})
// settings saves can turn the onboarding hint on or off; no interval, only a save
watch(settingsVersion, () => {
  void probeSettings()
})

// -- density ------------------------------------------------------------------
// Comfortable (default) or Compact: a persisted, spacing-only preference written
// as `data-density` on <html>; style.css owns every rule, the shell only keeps
// the attribute and the stored value in step. Exposed from the palette.
// (`density` itself is declared with the palette actions above.)

function syncDensity() {
  applyDensityAttribute(density.value)
}

function setDensity(next: Density) {
  if (density.value !== next) {
    density.value = next
    saveDensity(next)
  }
  // always re-apply: a stale attribute (e.g. another tab) self-heals on use
  syncDensity()
}

// apply before the first paint, like the theme attribute above
syncDensity()

onMounted(() => {
  schemeQuery.addEventListener('change', onSchemeChange)
  window.addEventListener('keydown', onSubagentEscape)
  window.addEventListener('keydown', onDrawerEscape)
  window.addEventListener('keydown', onPaletteShortcut)
  window.addEventListener('keydown', onHelpShortcut)
  window.addEventListener('keydown', onStopShortcut)
  refreshSessions(false)
  refreshWorkspaces(false)
  refreshLiveRuns()
  void probeSettings()
  syncShellInert()
  sidebarTimer = setInterval(() => {
    refreshSessions()
    refreshLiveRuns()
  }, 5000)
})

onUnmounted(() => {
  schemeQuery.removeEventListener('change', onSchemeChange)
  window.removeEventListener('keydown', onSubagentEscape)
  window.removeEventListener('keydown', onDrawerEscape)
  window.removeEventListener('keydown', onPaletteShortcut)
  window.removeEventListener('keydown', onHelpShortcut)
  window.removeEventListener('keydown', onStopShortcut)
  if (sidebarTimer) clearInterval(sidebarTimer)
  if (subagentTimer) clearInterval(subagentTimer)
  if (reconnectTimer) clearTimeout(reconnectTimer)
  if (commandNoticeTimer) clearTimeout(commandNoticeTimer)
  settingsRequest++
  resetStreamingDraft()
  es?.close()
  // leave the tab with the product name, never a stale session/status marker
  if (typeof document !== 'undefined') document.title = tabTitle()
})
</script>

<template>
  <n-config-provider
    :theme="isDark ? darkTheme : lightTheme"
    :theme-overrides="configThemeOverrides"
  >
    <n-message-provider>
    <div class="workspace" :class="{ 'sidebar-collapsed': sidebarCollapsed }">
    <!-- First focusable element: Tab reveals it, Enter jumps to the composer. -->
    <a class="skip-link" href="#composer-input" @click.prevent="skipToComposer">
      Skip to composer
    </a>
    <Sidebar
      v-if="!sidebarCollapsed"
      :sessions="visibleSessions"
      :workspaces="workspaces"
      :workspace-filter="workspaceFilter"
      :selected="selected"
      :live="runActive && activeRun ? activeRun.session : null"
      :live-sessions="Object.keys(liveRuns)"
      :statuses="sessionStatuses"
      @select="loadSession"
      @refresh="refreshSessions(false)"
      @collapse="sidebarCollapsed = true"
      @add-workspace="workspaceDialogOpen = true"
      @new-session="newSessionOpen = true"
      @filter-workspace="onFilterWorkspace"
      @deleted="onSessionDeleted"
      @forked="onSessionForked"
      @set-pinned="onSessionPinned"
      @set-archived="onSessionArchived"
      @open-run-history="openRunHistory"
      @rename-workspace="openWorkspaceRename"
      @move-workspace="onMoveWorkspace"
      :theme-mode="themeMode"
      @open-settings="openSettings()"
      @open-recently-deleted="recentlyDeletedOpen = true"
      @theme-change="onThemeChange"
    />
    <button
      v-else
      class="icon-btn sidebar-expand"
      title="Show sessions"
      aria-label="Show sessions"
      @click="expandSidebar"
    >
      <span aria-hidden="true">⇥</span>
    </button>

    <button
      v-if="!sidebarCollapsed"
      class="sidebar-backdrop"
      aria-label="Hide sessions"
      tabindex="-1"
      @click="collapseDrawer"
    ></button>

    <div ref="chatShellEl" class="chat-shell">
      <header class="chat-header">
        <div class="chat-title-block">
          <h1 v-if="selected" class="chat-title">{{ title }}</h1>
          <h1 v-else class="chat-title muted">Two Brothers</h1>
          <p v-if="task" class="chat-task muted">{{ task }}</p>
        </div>
        <div class="chat-header-side">
          <button
            type="button"
            class="palette-chip"
            title="Search sessions, workspaces and actions"
            :aria-label="`Open command palette (${paletteShortcut})`"
            @click="paletteOpen = true"
          >
            <AppIcon name="search" class="palette-chip-icon" />
            <span class="palette-chip-label">Search</span>
            <kbd class="palette-chip-keys">{{ paletteShortcut }}</kbd>
          </button>
          <div class="participants" aria-label="Participants">
            <span class="participant"><span class="dot dot-senior" aria-hidden="true"></span>Senior</span>
            <span class="participant-sep" aria-hidden="true">×</span>
            <span class="participant"><span class="dot dot-junior" aria-hidden="true"></span>Junior</span>
          </div>
          <n-popover
            v-if="selected && subagents.length > 0"
            v-model:show="subagentsOpen"
            trigger="click"
            placement="bottom-end"
            :content-style="{ maxWidth: '420px' }"
          >
            <template #trigger>
              <button
                type="button"
                class="subagent-chip"
                aria-haspopup="true"
                aria-controls="subagent-tree"
                :aria-expanded="subagentsOpen"
                :aria-label="`Subagents: ${subagents.length} total, ${runningSubagents} running`"
              >
                <span
                  class="subagent-chip-dot"
                  :class="{ 'is-running': runningSubagents > 0 }"
                  aria-hidden="true"
                ></span>
                Subagents · {{ subagents.length }}
                <span v-if="runningSubagents" class="subagent-chip-running">
                  {{ runningSubagents }} running
                </span>
              </button>
            </template>
            <section id="subagent-tree" class="subagent-tree" aria-label="Subagents">
              <header class="subagent-tree-head">
                <p class="subagent-tree-title">Helpers</p>
                <p class="subagent-tree-sub">
                  {{ subagentHeaderLabel }}
                </p>
              </header>
              <ul class="subagent-tree-list">
                <li v-for="row in subagents" :key="row.id">
                  <button
                    type="button"
                    class="subagent-tree-row"
                    :aria-label="`Open subagent ${row.label}`"
                    @click="openSubagent(row.id)"
                  >
                    <span
                      class="subagent-tree-dot"
                      :class="`is-${row.status}`"
                      aria-hidden="true"
                    ></span>
                    <span class="subagent-tree-main">
                      <span class="subagent-tree-label">{{ row.label }}</span>
                      <span class="subagent-tree-activity">
                        {{ subagentActivityLabel(row) }}
                      </span>
                    </span>
                    <span class="subagent-tree-side">
                      <span class="subagent-tree-status">{{ subagentStatusLabel(row.status) }}</span>
                      <span v-if="subagentElapsedText(row)">{{ subagentElapsedText(row) }}</span>
                      <span v-if="subagentTokenLabel(row.usage)">{{
                        subagentTokenLabel(row.usage)
                      }}</span>
                    </span>
                  </button>
                </li>
              </ul>
            </section>
          </n-popover>
          <span v-if="activeProvider" class="provider-chip">{{ activeProvider }}</span>
          <span v-if="live && activeRun?.status === 'queued'" class="provider-chip">queued</span>
          <span v-if="queuedCount > 0" class="provider-chip">
            {{ queuedCount === 1 ? '1 queued' : `${queuedCount} queued` }}
          </span>
          <span v-if="live && activeRun?.status === 'running'" class="live-badge">live</span>
          <span v-if="waiting" class="approval-badge" role="status">awaiting approval</span>
        </div>
      </header>

      <aside
        v-if="showOnboardingHint"
        class="onboarding-hint"
        role="status"
        aria-label="Model setup needed"
      >
        <span class="onboarding-hint-text">
          <strong>No model route yet.</strong>
          Set a provider and model for Senior and Junior to start a run.
        </span>
        <button
          type="button"
          class="onboarding-hint-action"
          @click="openSettings()"
        >
          Open Models &amp; roles
        </button>
        <button
          type="button"
          class="onboarding-hint-dismiss"
          title="Dismiss"
          aria-label="Dismiss model setup hint"
          @click="onboardingDismissed = true"
        >
          <AppIcon name="x" class="onboarding-hint-icon" />
        </button>
      </aside>

      <ChatView
        v-if="selected"
        :key="selected"
        :session-id="selected"
        :timeline="timeline"
        :loading="loading"
        :activity="activity"
        :streaming="streamingView"
        :show-prompt-audits="showPromptAudits"
        :find-binding="keybindings.find"
        :rewind-for="rewindForSeq"
        :on-rewind="requestRewind"
        :fork-from-here-for="forkFromHereFor"
        :on-fork-from-here="requestForkFromHere"
        :on-quote="appendQuoteToComposer"
        :live-run-id="activeRun?.run_id ?? null"
        :resolve-approval="resolveApproval"
        :answer-question="answerQuestion"
        :docked-approval-id="pendingApproval?.approvalId ?? null"
        :run-error="runError"
        :steering-drop-notice="steeringDropNotice"
        :on-retry="retryLastRun"
      >
        <!-- Empty transcript: the hero replaces the bare hint. Slot content is
             compiled in App scope, so its actions reach the shell state. -->
        <template #empty>
          <WelcomeHero
            variant="empty"
            :workspace-name="heroWorkspaceName"
            :workspace-count="workspaces.length"
            :session-title="title"
            :models-ready="modelsUsable"
            :starters="HERO_STARTERS"
            @starter="prefillComposer"
            @new-session="newSessionOpen = true"
            @add-workspace="workspaceDialogOpen = true"
            @open-help="openShortcutHelp()"
            @open-settings="openSettings()"
            :palette-label="paletteShortcut"
          />
        </template>
      </ChatView>
      <div v-else class="chat-scroll welcome">
        <WelcomeHero
          variant="start"
          :workspace-name="heroWorkspaceName"
          :workspace-count="workspaces.length"
          :models-ready="modelsUsable"
          :starters="HERO_STARTERS"
          @starter="prefillComposer"
          @new-session="newSessionOpen = true"
          @add-workspace="workspaceDialogOpen = true"
          @open-help="openShortcutHelp()"
          @open-settings="openSettings()"
          :palette-label="paletteShortcut"
        />
      </div>

      <!-- Queue changes are announced from a persistent live region: the dock
           appears/disappears with the queue, and an inserted live region is
           often not read until it changes. -->
      <p class="visually-hidden" role="status" aria-live="polite">
        {{ queueAnnouncement }}
      </p>

      <DiffReview v-if="selected && changedFiles.length" :files="changedFiles" />

      <!-- Run-scoped file undo for the newest completed run: only offered when
           no run is live and no compaction is in flight, and hidden for a run
           whose preview answered 404 (older backend / no record) — never a
           permanently dead disabled control. -->
      <div
        v-if="selected && undoTarget"
        class="run-undo-bar"
        role="group"
        aria-label="Undo this run's file changes"
      >
        <span class="run-undo-bar-text">{{ undoHint }}</span>
        <button
          type="button"
          class="run-undo-open"
          :disabled="undoLoading"
          @click="openUndoPreview"
        >
          {{ undoLoading ? 'Loading file changes…' : UNDO_ACTION_LABEL }}
        </button>
      </div>

      <!-- The model's plan: display-only and per session (the runtime sidecar
           replays it on reload). An older backend never emits it → no dock. -->
      <TodoPanel
        v-if="selected"
        :todos="todoPlan"
        :session="selected"
      />

      <div v-if="pendingApproval" class="approval-dock">
        <p class="approval-dock-label" role="status">
          <span class="approval-dock-dot" aria-hidden="true"></span>
          <template v-if="pendingApproval.kind === 'question'">
            Waiting for your answer — the run stays paused until you answer or decline.
          </template>
          <template v-else>
            Waiting for your approval — the run stays paused until you allow or deny.
          </template>
        </p>
        <QuestionCard
          v-if="pendingApproval.kind === 'question'"
          :item="pendingApproval"
          :resolve="resolveApproval"
          :answer="answerQuestion"
        />
        <ApprovalCard v-else :item="pendingApproval" :resolve="resolveApproval" />
      </div>

      <!-- Submissions accepted while a run works wait in the backend FIFO; the
           dock shows the bounded queue behind the current run, never "steering". -->
      <QueueDock
        v-if="selected && queueView.queuedCount > 0"
        :rows="queueView.waiting"
        :hidden="queueView.hidden"
        :stopping="queueStopping"
        :forceable="queueForceable"
        :forcing="queueForcing"
        :nexting="queueNexting"
        @stop="stopQueuedRun"
        @force="forceQueuedTask"
        @next="promoteQueuedTask"
      />

      <UsageFooter
        :live="liveHere"
        :waiting="waitingHere"
        :started-at="runStartedAt"
        :turns="turns"
        :usage="usageForSelected"
        :role-usages="roleUsagesForSelected"
        :cost="costForSelected"
      />
      <div class="composer-inert" :inert="viewedSubagent !== null || subagentLoading">
        <!-- "select a workspace to start": in-place composer state, never a
             toast or a dialog. Picking binds an existing session through
             PATCH /api/sessions/{name}; the start screen stages the pick the
             first run will carry. -->
        <WorkspaceStartPrompt
          v-if="workspaceRequired"
          :context="selected ? 'session' : 'start'"
          :workspaces="workspaces"
          :selected-id="pendingWorkspaceId"
          :busy="selected !== null && bindingSession === selected"
          :error="workspaceBindError"
          @select="onWorkspaceStartSelect"
          @add-workspace="workspaceDialogOpen = true"
        />
        <Composer
          :session-id="selected"
          :workspace-id="composerWorkspaceId"
          :workspace-name="nextRunWorkspaceName"
          :workspace-required="workspaceRequired"
          :busy="live"
          :queued-count="queuedCount"
          :waiting="waiting"
          :compacting="compactBusy"
          :stopping="stopping"
          :settings-version="settingsVersion"
          :submit-result="submitResult"
          :steerable="steerable"
          :steer-help="steerView.help"
          :steer-pending="steerPending"
          :steer-result="steerResult"
          :latest-audit="latestPromptAudit"
          :prefill="composerPrefill"
          :quote="composerQuote"
          @submit="startNewRun"
          @steer="steerActiveRun"
          @stop="requestStop"
          @open-settings="openSettings()"
          @open-permissions="openSettings('permissions')"
          @models-changed="onComposerModelsChanged"
          @command="onComposerCommand"
          @notice="showNotice"
        />
      </div>

      <!-- Helper transcript: covers the chat body/composer so the
           open child can never accidentally receive a submission. -->
      <SubagentView
        v-if="viewedSubagent || subagentLoading || subagentError"
        ref="subagentViewRef"
        :detail="viewedSubagent"
        :loading="subagentLoading"
        :error="subagentError"
        @back="closeSubagent"
      />
    </div>

    <ErrorToast :messages="errors" @dismiss="(i) => errors.splice(i, 1)" />

    <div v-if="commandNotice" class="command-notice" role="status" aria-live="polite">
      <span class="command-notice-text">{{ commandNotice.text }}</span>
      <button
        v-if="commandNotice.actionLabel && commandNotice.onAction"
        type="button"
        class="command-notice-action"
        @click="void runCommandNoticeAction()"
      >
        {{ commandNotice.actionLabel }}
      </button>
      <button
        type="button"
        class="command-notice-close"
        title="Dismiss"
        aria-label="Dismiss notice"
        @click="dismissNotice"
      >
        ×
      </button>
    </div>

    <SettingsDialog
      v-if="settingsOpen"
      :initial-section="settingsSection"
      :theme-mode="themeMode"
      :density="density"
      :accent="accent"
      :role-theme="roleTheme"
      :show-prompt-audits="showPromptAudits"
      :keybindings="keybindings"
      @close="settingsOpen = false"
      @saved="onSettingsSaved"
      @theme-change="onThemeChange"
      @density-change="setDensity"
      @accent-change="setAccent"
      @role-theme-change="setRoleTheme"
      @show-prompt-audits-change="setShowPromptAudits"
      @keybindings-change="onKeybindingsChange"
    />
    <WorkspaceDialog v-if="workspaceDialogOpen" @close="onWorkspaceDialogClose" />
    <RewindDialog
      v-if="rewindTarget"
      :target="rewindTarget"
      @close="rewindTarget = null"
      @rewound="onSessionRewound"
      @error="reportError"
    />
    <AppDialog
      v-if="forkFromHereTarget"
      :show="true"
      size="sm"
      title="Fork from here?"
      :description="`Session ${forkFromHereTarget.session}`"
      :persistent="forkFromHereBusy"
      initial-focus=".fork-from-here-cancel"
      @close="closeForkFromHere"
    >
      <div class="fork-from-here-body">
        <p class="fork-from-here-copy">
          {{ forkFromHereConfirmation(forkFromHereTarget) }}
        </p>
        <p class="fork-from-here-hint">
          The new fork opens when it is ready; the original keeps its place in the sidebar.
        </p>
        <p v-if="forkFromHereError" class="fork-from-here-error" role="alert">
          {{ forkFromHereError }}
        </p>
      </div>

      <template #footer>
        <n-button
          attr-type="button"
          class="fork-from-here-cancel"
          :disabled="forkFromHereBusy"
          @click="closeForkFromHere"
        >
          Cancel
        </n-button>
        <n-button
          attr-type="button"
          type="primary"
          class="fork-from-here-confirm"
          :loading="forkFromHereBusy"
          @click="confirmForkFromHere"
        >
          {{ forkFromHereBusy ? 'Forking…' : FORK_FROM_HERE_LABEL }}
        </n-button>
      </template>
    </AppDialog>
    <RunUndoDialog
      v-if="undoPreview && selected"
      :session="selected"
      :run-id="undoPreview.runId"
      :preview="undoPreview.preview"
      @close="undoPreview = null"
      @applied="onUndoApplied"
      @discarded="onUndoDiscarded"
      @error="reportError"
    />
    <RecentlyDeletedDialog
      v-if="recentlyDeletedOpen"
      @close="recentlyDeletedOpen = false"
      @changed="refreshSessions()"
      @notice="showNotice"
    />
    <WorkspaceRenameDialog
      v-if="renameWorkspaceTarget"
      :workspace="renameWorkspaceTarget"
      @close="closeWorkspaceRename"
      @renamed="onWorkspaceRenamed"
      @error="onWorkspaceRenameError"
    />
    <NewSessionDialog
      v-if="newSessionOpen"
      :workspaces="workspaces"
      :recent-workspaces="recentWorkspaces"
      :default-workspace="workspaceFilter !== 'all' ? workspaceFilter : null"
      @close="newSessionOpen = false"
      @create="onCreateSession"
      @workspace-created="refreshWorkspaces()"
    />
    <CommandPalette
      :visible="paletteOpen"
      :items="paletteItems"
      @close="paletteOpen = false"
      @select="onPaletteSelect"
    />
    <ShortcutHelpDialog
      v-if="helpOpen"
      :base-commands="helpCatalog.baseCommands"
      :commands="helpCatalog.commands"
      :catalog-state="helpCatalogState"
      :keybindings="keybindings"
      @close="helpOpen = false"
    />
    <SessionStatusDialog
      v-if="statusOpen"
      :session="selectedSessionInfo"
      :workspace-name="selectedWorkspaceName"
      :mode="lastCommandMode"
      :run-status="activeRun?.status ?? null"
      :roles="settings"
      :usage="usageForSelected"
      :role-usages="roleUsagesForSelected"
      :turns="turns"
      :events="events.length"
      :route="selectedLastRun?.route ?? null"
      :route-reason="selectedLastRun?.route_reason ?? null"
      :mcp="mcpStatus"
      @close="statusOpen = false"
    />
    <PermissionInfoDialog
      v-if="permissionOpen"
      @close="permissionOpen = false"
      @open-settings="permissionOpen = false; openSettings('permissions')"
    />
    <RunHistoryDialog
      v-if="runHistorySession"
      :show="!!runHistorySession"
      :session-name="runHistorySession.name"
      :session-title="runHistorySession.title || runHistorySession.name"
      @update:show="(v) => { if (!v) runHistorySession = null }"
      @close="runHistorySession = null"
    />
    </div>
    </n-message-provider>
  </n-config-provider>
</template>

<style scoped>
/* Skip link: the first focusable element in the app, kept off-screen until it
   is keyboard-focused. It is fixed, so it never takes part in the shell layout,
   and it appears instantly — a skip affordance should never animate. */
.skip-link {
  position: fixed;
  top: 8px;
  left: 8px;
  z-index: 4000;
  padding: 0.4rem 0.7rem;
  font-size: var(--text-md);
  font-weight: 600;
  color: var(--text-on-accent);
  background: var(--accent);
  border-radius: var(--radius-sm);
  box-shadow: var(--shadow-raised);
  text-decoration: none;
  transform: translateY(calc(-100% - 12px));
}

.skip-link:focus-visible {
  transform: translateY(0);
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

/* The helper drawer is absolutely positioned inside this shell. */
.chat-shell {
  position: relative;
}

/* Keep the composer in the layout but remove it from the focus/click order
   while a helper transcript covers the chat. */
.composer-inert {
  display: contents;
}

/* Subagent tree trigger: a quiet header chip that only appears after the
   Senior has spawned at least one helper in this session. */
.subagent-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.12rem var(--space-2);
  font: inherit;
  font-size: 0.72rem;
  color: var(--text-secondary);
  background: var(--surface-panel);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-pill);
  cursor: pointer;
}

.subagent-chip:hover {
  color: var(--text-primary);
  background: var(--surface-hover);
}

.subagent-chip:focus-visible {
  outline: var(--focus-ring-width) solid var(--focus-ring);
  outline-offset: var(--focus-ring-offset);
}

.subagent-chip-dot,
.subagent-tree-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-tertiary);
}

.subagent-chip-dot.is-running,
.subagent-tree-dot.is-running {
  background: var(--accent);
  animation: subagent-chip-pulse 1.4s ease-in-out infinite;
}

.subagent-tree-dot.is-completed {
  background: var(--ok);
}

.subagent-tree-dot.is-failed {
  background: var(--danger);
}

.subagent-chip-running {
  padding-left: 0.3rem;
  color: var(--accent);
  border-left: 1px solid var(--border-subtle);
}

.subagent-tree {
  width: 360px;
  max-width: min(420px, 92vw);
}

.subagent-tree-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-2);
  padding-bottom: var(--space-2);
  border-bottom: 1px solid var(--border-subtle);
}

.subagent-tree-title {
  margin: 0;
  font-size: 0.82rem;
  font-weight: 650;
  color: var(--text-primary);
}

.subagent-tree-sub {
  margin: 0;
  font-size: 0.7rem;
  color: var(--text-secondary);
}

.subagent-tree-list {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  max-height: 46vh;
  margin: var(--space-2) 0 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}

.subagent-tree-row {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  width: 100%;
  padding: 0.4rem 0.35rem;
  font: inherit;
  text-align: left;
  background: transparent;
  border: 0;
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.subagent-tree-row:hover {
  background: var(--surface-hover);
}

.subagent-tree-row:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--focus-ring);
}

.subagent-tree-row > .subagent-tree-dot {
  margin-top: 0.35rem;
}

.subagent-tree-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  gap: 0.1rem;
}

.subagent-tree-label {
  overflow: hidden;
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.subagent-tree-activity {
  overflow: hidden;
  font-size: 0.7rem;
  color: var(--text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.subagent-tree-side {
  display: flex;
  flex: none;
  flex-direction: column;
  align-items: flex-end;
  gap: 0.1rem;
  font-size: 0.66rem;
  color: var(--text-tertiary);
}

.subagent-tree-status {
  color: var(--text-secondary);
}

@keyframes subagent-chip-pulse {
  50% {
    opacity: 0.3;
  }
}

@media (prefers-reduced-motion: reduce) {
  .subagent-chip-dot.is-running,
  .subagent-tree-dot.is-running {
    animation: none;
  }
}

/* First-run model hint: one compact inline row above the transcript. */
.onboarding-hint {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.6rem;
  padding: 0.4rem 0.7rem;
  font-size: 0.78rem;
  color: var(--text-primary);
  background: var(--warning-soft);
  border-bottom: 1px solid var(--border-subtle);
}

.onboarding-hint-text {
  flex: 1;
  min-width: 0;
  line-height: 1.35;
}

.onboarding-hint-text strong {
  font-weight: 650;
}

.onboarding-hint-action {
  flex: none;
  height: 26px;
  padding: 0 0.55rem;
  font: inherit;
  font-size: 0.76rem;
  font-weight: 600;
  color: var(--text-on-accent);
  background: var(--accent);
  border: 1px solid var(--accent);
  border-radius: var(--radius-sm);
  cursor: pointer;
  white-space: nowrap;
}

.onboarding-hint-action:hover {
  opacity: 0.9;
}

.onboarding-hint-action:focus-visible {
  outline-offset: 2px;
}

.onboarding-hint-dismiss {
  flex: none;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  color: var(--text-secondary);
  background: transparent;
  border: none;
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.onboarding-hint-dismiss:hover {
  color: var(--text-primary);
  background: var(--surface-hover);
}

.onboarding-hint-dismiss:focus-visible {
  outline-offset: 0;
}

.onboarding-hint-icon {
  width: 13px;
  height: 13px;
}

@media (max-width: 640px) {
  .onboarding-hint {
    flex-wrap: wrap;
  }

  .onboarding-hint-text {
    flex-basis: 100%;
  }
}

/* Header affordance for the keyboard-first palette (default Ctrl/⌘+K; the
   label follows the rebindable binding). It is a
   button as well, so the palette is discoverable without knowing the chord. */
.palette-chip {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 0.35rem;
  padding: 0.18rem var(--space-2);
  font-size: 0.75rem;
  color: var(--text-secondary);
  background: transparent;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-pill);
  cursor: pointer;
  white-space: nowrap;
}

.palette-chip:hover {
  color: var(--text-primary);
  background: var(--surface-hover);
}

.palette-chip-icon {
  width: 13px;
  height: 13px;
  flex: none;
}

.palette-chip-keys {
  padding: 0.02rem 0.28rem;
  font-family: var(--font-mono);
  font-size: 0.68rem;
  color: var(--text-secondary);
  background: var(--surface-canvas);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-xs);
}

@media (max-width: 640px) {
  .palette-chip-label {
    display: none;
  }
}

/* Run-scoped file undo bar: a quiet row above the composer, present only when
   the newest completed run's changes can be reviewed (never during a run). */
.run-undo-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.35rem 0.6rem;
  margin: 0 auto;
  width: 100%;
  max-width: var(--composer-max-width, 880px);
  padding: 0.4rem var(--space-3);
  color: var(--text-secondary);
  background: var(--surface-panel);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
}

.run-undo-bar-text {
  flex: 1 1 16rem;
  min-width: 0;
  font-size: 0.76rem;
  line-height: 1.35;
}

.run-undo-open {
  flex: none;
  padding: 0.2rem 0.7rem;
  font: inherit;
  font-size: 0.76rem;
  color: var(--text-primary);
  background: var(--surface-canvas);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.run-undo-open:hover:not(:disabled) {
  background: var(--surface-hover);
}

.run-undo-open:disabled {
  cursor: progress;
  opacity: 0.6;
}

/* Fork-from-here confirmation: the copy names the cut and the untouched
   source; a failed request stays inline (role=alert) so nothing looks forked. */
.fork-from-here-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  font-size: 0.82rem;
  line-height: 1.5;
}

.fork-from-here-copy {
  margin: 0;
  color: var(--text-primary);
}

.fork-from-here-hint {
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.78rem;
}

.fork-from-here-error {
  margin: 0;
  color: var(--danger);
  font-size: 0.78rem;
  line-height: 1.4;
}
</style>
