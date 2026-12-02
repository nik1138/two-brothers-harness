<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { ComponentPublicInstance } from 'vue'
import { NButton, NModal } from 'naive-ui'
import {
  ApiError,
  getModelEfforts,
  getSettings,
  listPlugins,
  listProviders,
  normalizePluginSelection,
  updateSettingsWithPlugins,
} from '../api'
import { withoutBundles } from '../pluginSelection'
import type { PluginDescriptor, PluginLoadError, PluginSelection, PluginsView, RoleSettingsPatch, SettingsPatch } from '../api'
import { effortSupported } from '../modelEfforts'
import { applyRolePatch } from '../rolePresetSync'
import type { ProviderPreset, RoleSettingsView } from '../types'
import { clickInModalBody } from '../modal'
import { applyThemeAttribute, readThemeMode, resolveDark, saveThemeMode } from '../themeMode'
import type { ThemeMode } from '../themeMode'
import { applyDensityAttribute, readDensity, saveDensity } from '../density'
import type { Density } from '../density'
import { applyAccentAttribute, applyRoleThemeAttribute, readUiPrefs, saveUiPrefs } from '../uiPrefs'
import type { AccentTheme, RoleTheme } from '../uiPrefs'
import ModelsRolesSection from './settings/ModelsRolesSection.vue'
import ProvidersSection from './settings/ProvidersSection.vue'
import PluginsSection from './settings/PluginsSection.vue'
import McpSection from './settings/McpSection.vue'
import PermissionsSection from './settings/PermissionsSection.vue'
import AppearanceSection from './settings/AppearanceSection.vue'
import KeyboardSection from './settings/KeyboardSection.vue'
import AdvancedSection from './settings/AdvancedSection.vue'
import type { Keybindings } from '../keybindings'
import {
  DEFAULT_APPROVAL_MODE,
  approvalPolicyOf,
  approvalPolicyPatch,
} from '../approvalPolicy'
import type { ApprovalPolicyState } from '../approvalPolicy'
import {
  compactionFormOf,
  compactionInputsOf,
  compactionPatch,
  compactionSettingsOf,
} from '../compactionSettings'
import type {
  CompactionFieldKey,
  CompactionInputs,
  CompactionState,
} from '../compactionSettings'
import type { ApprovalMode } from '../types'
import {
  acceptanceFormOf,
  acceptanceInputsDirty,
  acceptanceInputsOf,
  acceptancePatch,
  acceptanceSettingsOf,
} from '../acceptanceSettings'
import type {
  AcceptanceErrors,
  AcceptanceInputs,
  AcceptanceState,
} from '../acceptanceSettings'
import { credentialPatchOf } from '../credentialPatch'

/** Optional controlled theme mode, density and audit preference. When
 *  supplied, the host owns live application and this panel only emits the
 *  change events. */
const props = defineProps<{
  themeMode?: ThemeMode
  density?: Density
  accent?: AccentTheme
  roleTheme?: RoleTheme
  showPromptAudits?: boolean
  /** Current rebindable key bindings; omitted = the panel reads the device store. */
  keybindings?: Keybindings
  /** Section shown when the dialog opens (defaults to Models & roles). */
  initialSection?: SectionId
}>()

const emit = defineEmits<{
  close: []
  saved: []
  'theme-change': [ThemeMode]
  'density-change': [Density]
  'accent-change': [AccentTheme]
  'role-theme-change': [RoleTheme]
  'show-prompt-audits-change': [boolean]
  'keybindings-change': [Keybindings]
}>()

function onMaskClick(e: MouseEvent) {
  if (clickInModalBody(e)) return
  emit('close')
}

interface RoleForm {
  provider: string
  model: string
  base_url: string
  api_key: string
  clearApiKey: boolean
  providerRef: string
  effort: string
}

type RoleKey = 'senior' | 'junior' | 'subagent'

const loading = ref(true)
const settingsLoaded = ref(false)
const saving = ref(false)
const error = ref<string | null>(null)
const notice = ref<string | null>(null)
const panelRef = ref<HTMLElement | null>(null)

const senior = reactive<RoleForm>({
  provider: '',
  model: '',
  base_url: '',
  api_key: '',
  clearApiKey: false,
  providerRef: '',
  effort: '',
})
const junior = reactive<RoleForm>({
  provider: '',
  model: '',
  base_url: '',
  api_key: '',
  clearApiKey: false,
  providerRef: '',
  effort: '',
})
const subagent = reactive<RoleForm>({
  provider: '',
  model: '',
  base_url: '',
  api_key: '',
  clearApiKey: false,
  providerRef: '',
  effort: '',
})
/** An older backend omits the additive `subagent` route; hide the card. */
const subagentSupported = ref(false)
const keySet = reactive({ senior: false, junior: false, subagent: false })

// Plugin selection (Stage 15): discovered descriptors come from GET /api/plugins,
// the active code-plugin list rides the settings GET/PUT under `plugins`.
// Declarative bundles are always on and are not toggleable. Plugins are
// shared-by-default (owner decision 2026-11-03): one multi-select feeds
// both brothers; a legacy per-role response is merged fail-soft.
const pluginErrors = ref<PluginLoadError[]>([])
const plugins = ref<string[]>([])
/** Last loaded/saved code-plugin selection (enable edits are staged until Save). */
const savedPlugins = ref<string[]>([])
/**
 * Full `GET /api/plugins` descriptors (additive fields tolerated as absent on
 * an older backend); feeds the per-plugin options editors and tool-scope
 * display in the plugins section.
 */
const pluginDescriptors = ref<PluginDescriptor[]>([])
const pluginDirectory = ref('')
const pluginDiagnostics = ref<string[]>([])
/**
 * Effective options per plugin, learned from the settings payload and from
 * successful options applies. A plain settings save re-attaches them as
 * `{path, options}` entries so it never wipes persisted plugin options.
 */
const pluginOptionEntries = ref<Record<string, Record<string, unknown>>>({})

function absorbPluginOptionEntries(payload: unknown): void {
  if (!Array.isArray(payload)) return
  const next: Record<string, Record<string, unknown>> = {}
  for (const item of payload) {
    if (item === null || typeof item !== 'object') continue
    const entry = item as { path?: unknown; options?: unknown }
    if (
      typeof entry.path === 'string' &&
      entry.options !== null &&
      typeof entry.options === 'object' &&
      !Array.isArray(entry.options)
    ) {
      next[entry.path] = { ...(entry.options as Record<string, unknown>) }
    }
  }
  pluginOptionEntries.value = next
}

function onPluginOptionsUpdated(name: string, options: Record<string, unknown>): void {
  pluginOptionEntries.value = { ...pluginOptionEntries.value, [name]: options }
}

function onPluginsRefreshed(view: PluginsView): void {
  pluginDescriptors.value = view.plugins
  pluginErrors.value = view.errors
  pluginDirectory.value = typeof view.directory === 'string' ? view.directory : ''
  pluginDiagnostics.value = Array.isArray(view.diagnostics) ? view.diagnostics : []
}

/** Shared list for the settings save: names plus `{path, options}` entries.
 *  Bundles are always on and are filtered out of the persisted toggle state. */
function pluginSelectionPayload(): PluginSelection {
  return withoutBundles(plugins.value, pluginDescriptors.value).map((name) => {
    const options = pluginOptionEntries.value[name]
    return options && Object.keys(options).length > 0 ? { path: name, options } : name
  })
}

// Connection presets (Stage 17): the per-role "connection" select picks a
// provider preset (which supplies base URL + API key) or "Manual".
const providers = ref<ProviderPreset[]>([])
const providersError = ref<string | null>(null)
/** Providers load independently after the role settings; the section shows this. */
const providersLoading = ref(false)

// Operator approval mode (Wave 4): an additive top-level `approval_policy`
// section, fail-soft for an older backend (unsupported -> show Ask, never
// send the field) and honest about a serve flag/env pin (pinned -> read-only).
const approvalPolicy = ref<ApprovalPolicyState>({
  mode: DEFAULT_APPROVAL_MODE,
  supported: false,
  pinned: false,
})

function onApprovalModeChange(mode: ApprovalMode) {
  if (approvalPolicy.value.pinned || !approvalPolicy.value.supported) return
  approvalPolicy.value = { ...approvalPolicy.value, mode }
}

// Run-level context budgets (Wave 25): an additive top-level `compaction`
// section saved with the rest of the settings form. `null` means the settings
// request has not finished (or the dialog has no state yet); an older backend
// answers without the section and the card explains why it is read-only.
const compaction = ref<CompactionState | null>(null)
const compactionInputs = ref<CompactionInputs | null>(null)
const compactionErrors = ref<Partial<Record<CompactionFieldKey, string>>>({})

function applyCompaction(view: unknown) {
  const state = compactionSettingsOf(view)
  compaction.value = state
  compactionInputs.value = compactionInputsOf(state)
  compactionErrors.value = {}
}

function onCompactionInput(key: CompactionFieldKey, value: string) {
  if (compactionInputs.value === null) return
  compactionInputs.value = { ...compactionInputs.value, [key]: value }
  if (compactionErrors.value[key] !== undefined) {
    const next = { ...compactionErrors.value }
    delete next[key]
    compactionErrors.value = next
  }
}

const acceptance = ref<AcceptanceState | null>(null)
const acceptanceInputs = ref<AcceptanceInputs | null>(null)
const acceptanceErrors = ref<AcceptanceErrors>({})

function applyAcceptance(view: unknown) {
  const state = acceptanceSettingsOf(view)
  acceptance.value = state
  acceptanceInputs.value = acceptanceInputsOf(state)
  acceptanceErrors.value = {}
}

function onAcceptanceCommand(value: string) {
  if (acceptanceInputs.value === null) return
  acceptanceInputs.value = { ...acceptanceInputs.value, command: value }
  if (acceptanceErrors.value.command !== undefined) {
    const next = { ...acceptanceErrors.value }
    delete next.command
    acceptanceErrors.value = next
  }
}

function onAcceptanceTimeout(value: string) {
  if (acceptanceInputs.value === null) return
  acceptanceInputs.value = { ...acceptanceInputs.value, timeoutMs: value }
  if (acceptanceErrors.value.timeoutMs !== undefined) {
    const next = { ...acceptanceErrors.value }
    delete next.timeoutMs
    acceptanceErrors.value = next
  }
}

function onAcceptanceRequired(value: boolean) {
  if (acceptanceInputs.value === null) return
  acceptanceInputs.value = { ...acceptanceInputs.value, required: value }
}

function resetAcceptance() {
  if (acceptance.value === null) return
  acceptanceInputs.value = acceptanceInputsOf(acceptance.value)
  acceptanceErrors.value = {}
}

const connectionOptions = computed(() => [
  { label: 'Manual', value: '' },
  ...providers.value.map((p) => ({ label: `${p.name} — ${p.base_url}`, value: p.name })),
])

// -- section navigation -------------------------------------------------------

type SectionId =
  | 'models'
  | 'providers'
  | 'plugins'
  | 'mcp'
  | 'permissions'
  | 'appearance'
  | 'keyboard'
  | 'advanced'

const sections: {
  id: SectionId
  label: string
  description: string
}[] = [
  {
    id: 'models',
    label: 'Models & roles',
    description: 'Each brother keeps its own provider connection and model.',
  },
  {
    id: 'providers',
    label: 'Providers',
    description: 'Reusable connections that supply a base URL and API key.',
  },
  {
    id: 'plugins',
    label: 'Plugins',
    description: 'Tools both brothers can use; the enabled list is shared.',
  },
  {
    id: 'mcp',
    label: 'MCP',
    description: 'External tool servers from the MCP config file or plugins.',
  },
  {
    id: 'permissions',
    label: 'Permissions',
    description: 'What a model may do in a workspace without asking you.',
  },
  {
    id: 'appearance',
    label: 'Appearance',
    description: 'Choose how the workspace looks on this device.',
  },
  {
    id: 'keyboard',
    label: 'Keyboard',
    description: 'Rebind the three global modifier chords on this device.',
  },
  {
    id: 'advanced',
    label: 'Advanced',
    description: 'Acceptance, compaction, environment pins, stored settings and test transports.',
  },
]

const activeId = ref<SectionId>(props.initialSection ?? 'models')
const activeSection = computed(
  () => sections.find((section) => section.id === activeId.value) ?? sections[0]!,
)

// The dialog is remounted per open in App.vue, so the prop is normally the
// initial value only. Watching also keeps a host that reuses the instance able
// to deep-link ("/permission" → Open settings) without a stale pane.
watch(
  () => props.initialSection,
  (section) => {
    if (section !== undefined) activeId.value = section
  },
)

const navRefs = ref<HTMLButtonElement[]>([])

function setNavRef(el: Element | ComponentPublicInstance | null, index: number) {
  if (el instanceof HTMLButtonElement) navRefs.value[index] = el
}

function onNavKeydown(event: KeyboardEvent, index: number) {
  const step =
    event.key === 'ArrowDown' || event.key === 'ArrowRight'
      ? 1
      : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
        ? -1
        : 0
  if (!step && event.key !== 'Home' && event.key !== 'End') return
  event.preventDefault()
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? sections.length - 1
        : (index + step + sections.length) % sections.length
  activeId.value = sections[next]!.id
  void nextTick(() => navRefs.value[next]?.focus())
}

// -- theme -------------------------------------------------------------------

/** Mirror used only while no `themeMode` prop is bound (standalone mount). */
const fallbackTheme = ref<ThemeMode>(readThemeMode())
const activeTheme = computed(() => props.themeMode ?? fallbackTheme.value)

function onThemeChange(mode: ThemeMode) {
  if (props.themeMode === undefined) {
    // No host binding yet: persist through the existing theme API and apply
    // the token attribute so the choice survives. The shell must pass
    // `themeMode` and handle `theme-change` for naive-ui to follow live.
    saveThemeMode(mode)
    const systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches
    applyThemeAttribute(mode, resolveDark(mode, systemDark))
    fallbackTheme.value = mode
  }
  emit('theme-change', mode)
}

// -- density -----------------------------------------------------------------

/** Mirror used only while no `density` prop is bound (standalone mount). */
const fallbackDensity = ref<Density>(readDensity())
const activeDensity = computed(() => props.density ?? fallbackDensity.value)

function onDensityChange(density: Density) {
  if (props.density === undefined) {
    // No host binding yet: persist and apply locally, like the theme fallback.
    saveDensity(density)
    applyDensityAttribute(density)
    fallbackDensity.value = density
  }
  emit('density-change', density)
}

// -- accent theme ---------------------------------------------------------------

/** Mirror used only while no `accent` prop is bound (standalone mount). */
const fallbackAccent = ref<AccentTheme>(readUiPrefs().accent)
const activeAccent = computed(() => props.accent ?? fallbackAccent.value)

function onAccentChange(accent: AccentTheme) {
  if (props.accent === undefined) {
    // No host binding yet: persist and apply locally, like the other fallbacks.
    saveUiPrefs({ accent })
    applyAccentAttribute(accent)
    fallbackAccent.value = accent
  }
  emit('accent-change', accent)
}

// -- role colour palette --------------------------------------------------------

/** Mirror used only while no `roleTheme` prop is bound (standalone mount). */
const fallbackRoleTheme = ref<RoleTheme>(readUiPrefs().roleTheme)
const activeRoleTheme = computed(() => props.roleTheme ?? fallbackRoleTheme.value)

function onRoleThemeChange(roleTheme: RoleTheme) {
  if (props.roleTheme === undefined) {
    // No host binding yet: persist and apply locally, like the other fallbacks.
    saveUiPrefs({ roleTheme })
    applyRoleThemeAttribute(roleTheme)
    fallbackRoleTheme.value = roleTheme
  }
  emit('role-theme-change', roleTheme)
}

// -- data --------------------------------------------------------------------

function errText(e: unknown): string {
  return e instanceof ApiError ? e.message : String(e)
}

function roleForm(role: RoleKey): RoleForm {
  if (role === 'senior') return senior
  if (role === 'junior') return junior
  return subagent
}

function fill(role: RoleKey, view: RoleSettingsView) {
  const form = roleForm(role)
  form.provider = view.provider ?? ''
  form.model = view.model ?? ''
  form.base_url = view.base_url ?? ''
  form.providerRef = view.provider_ref ?? ''
  form.effort = view.effort ?? ''
  form.clearApiKey = false
  keySet[role] = view.api_key_set
}

// Model-declared effort levels: fetched per provider/model, debounced while the
// operator types a model id. Unknown/unavailable metadata offers no control.
const effortOptions = reactive<Record<RoleKey, string[]>>({
  senior: [],
  junior: [],
  subagent: [],
})
const effortLoading = reactive<Record<RoleKey, boolean>>({
  senior: false,
  junior: false,
  subagent: false,
})
const effortErrors = reactive<Record<RoleKey, string>>({
  senior: '',
  junior: '',
  subagent: '',
})
const effortRequests: Record<RoleKey, number> = { senior: 0, junior: 0, subagent: 0 }
const effortTimers: Record<RoleKey, ReturnType<typeof setTimeout> | null> = {
  senior: null,
  junior: null,
  subagent: null,
}

async function refreshEffortOptions(role: RoleKey): Promise<void> {
  const form = roleForm(role)
  const provider = form.providerRef
  const model = form.model.trim()
  const request = ++effortRequests[role]
  effortErrors[role] = ''
  if (provider === '' || model === '') {
    effortOptions[role] = []
    effortLoading[role] = false
    return
  }
  effortLoading[role] = true
  try {
    const info = await getModelEfforts(provider, model)
    if (request !== effortRequests[role]) return
    effortOptions[role] = [...info.efforts]
    // The catalog answered: a saved level the model does not report is no
    // longer safe to send, so clear it (an offline lookup never clears).
    if (info.source === 'models.dev' && !effortSupported(info, form.effort)) {
      form.effort = ''
    }
  } catch (e) {
    if (request !== effortRequests[role]) return
    effortOptions[role] = []
    effortErrors[role] = errText(e)
  } finally {
    if (request === effortRequests[role]) effortLoading[role] = false
  }
}

function scheduleEffortOptions(role: RoleKey): void {
  const timer = effortTimers[role]
  if (timer !== null) clearTimeout(timer)
  effortTimers[role] = setTimeout(() => {
    effortTimers[role] = null
    void refreshEffortOptions(role)
  }, 250)
}

onBeforeUnmount(() => {
  for (const role of ['senior', 'junior', 'subagent'] as const) {
    if (effortTimers[role] !== null) clearTimeout(effortTimers[role])
    effortTimers[role] = null
  }
})

function updateSenior(patch: Partial<RoleForm>) {
  applyRolePatch(senior, patch, providers.value)
  if ('providerRef' in patch || 'model' in patch) scheduleEffortOptions('senior')
}

function updateJunior(patch: Partial<RoleForm>) {
  applyRolePatch(junior, patch, providers.value)
  if ('providerRef' in patch || 'model' in patch) scheduleEffortOptions('junior')
}

function updateSubagent(patch: Partial<RoleForm>) {
  applyRolePatch(subagent, patch, providers.value)
  if ('providerRef' in patch || 'model' in patch) scheduleEffortOptions('subagent')
}

async function refreshProviders() {
  providers.value = await listProviders()
}

function onProvidersUpdated(next: ProviderPreset[]) {
  providers.value = next
  providersError.value = null
}

function onProviderDeleted(name: string) {
  // the backend clears a deleted preset's role refs; re-sync the form so a
  // stranded select value doesn't fail the next save with a 400
  for (const role of ['senior', 'junior', 'subagent'] as const) {
    if (roleForm(role).providerRef === name) roleForm(role).providerRef = ''
  }
}

watch(loading, async (isLoading) => {
  if (isLoading || !settingsLoaded.value) return
  await nextTick()
  if (activeId.value === 'models') {
    // `autofocus` only applies at parse time; this form mounts after the data
    // load completes, so focus the first field (Senior connection) programmatically
    panelRef.value?.querySelector<HTMLElement>('.role-card input')?.focus()
  } else {
    // The models pane is hidden via v-show on every other section, so its
    // role-card input is not focusable; land on the active nav button instead.
    const index = sections.findIndex((section) => section.id === activeId.value)
    navRefs.value[index]?.focus()
  }
})

onMounted(async () => {
  try {
    const [view, discovered] = await Promise.all([getSettings(), listPlugins()])
    fill('senior', view.senior)
    fill('junior', view.junior)
    subagentSupported.value = view.subagent !== undefined && view.subagent !== null
    if (view.subagent) fill('subagent', view.subagent)
    pluginDescriptors.value = discovered.plugins
    pluginDirectory.value = typeof discovered.directory === 'string' ? discovered.directory : ''
    pluginDiagnostics.value = Array.isArray(discovered.diagnostics) ? discovered.diagnostics : []
    plugins.value = withoutBundles(normalizePluginSelection(view.plugins), discovered.plugins)
    savedPlugins.value = plugins.value.slice()
    absorbPluginOptionEntries(view.plugins)
    approvalPolicy.value = approvalPolicyOf(view)
    applyCompaction(view)
    applyAcceptance(view)
    pluginErrors.value = discovered.errors
    settingsLoaded.value = true
    void refreshEffortOptions('senior')
    void refreshEffortOptions('junior')
    if (subagentSupported.value) void refreshEffortOptions('subagent')
  } catch (e) {
    error.value = errText(e)
  } finally {
    loading.value = false
  }
  // presets load independently so a missing /api/providers still shows roles
  providersLoading.value = true
  try {
    await refreshProviders()
  } catch (e) {
    providersError.value = errText(e)
  } finally {
    providersLoading.value = false
  }
})

async function save() {
  if (loading.value || saving.value || !settingsLoaded.value) return
  notice.value = null
  const acceptanceForm =
    acceptanceInputs.value !== null ? acceptanceFormOf(acceptanceInputs.value) : null
  if (acceptanceForm !== null && !acceptanceForm.ok) {
    acceptanceErrors.value = acceptanceForm.errors
    error.value = 'Fix the highlighted executable-acceptance values before saving.'
    return
  }
  // Validate the auto-compaction inputs before any request: inline errors are
  // shown in the card and a bad budget never reaches the backend.
  const compactionForm =
    compactionInputs.value !== null ? compactionFormOf(compactionInputs.value) : null
  if (compactionForm !== null && !compactionForm.ok) {
    compactionErrors.value = compactionForm.errors
    error.value = 'Fix the highlighted auto-compaction values before saving.'
    return
  }
  saving.value = true
  error.value = null
  const patch: SettingsPatch = {}
  for (const role of ['senior', 'junior'] as const) {
    const form = roleForm(role)
    const entry: RoleSettingsPatch = {
      model: form.model.trim(),
      base_url: form.base_url.trim(),
      provider_ref: form.providerRef,
      effort: form.effort,
    }
    if (form.provider) entry.provider = form.provider
    try {
      Object.assign(
        entry,
        credentialPatchOf({ apiKey: form.api_key, clearApiKey: form.clearApiKey }),
      )
    } catch (e) {
      error.value = errText(e)
      return
    }
    patch[role] = entry
  }
  if (subagentSupported.value) {
    const form = subagent
    const entry: RoleSettingsPatch = {
      model: form.model.trim(),
      base_url: form.base_url.trim(),
      provider_ref: form.providerRef,
      effort: form.effort,
    }
    if (form.provider) entry.provider = form.provider
    try {
      Object.assign(
        entry,
        credentialPatchOf({ apiKey: form.api_key, clearApiKey: form.clearApiKey }),
      )
    } catch (e) {
      error.value = errText(e)
      return
    }
    patch.subagent = entry
  }
  try {
    // Role settings, plugins, approval, compaction and acceptance travel in
    // one PUT. Unsupported older-backend sections stay omitted.
    const view = await updateSettingsWithPlugins({
      ...patch,
      plugins: pluginSelectionPayload(),
      ...approvalPolicyPatch(approvalPolicy.value),
      ...(compaction.value !== null && compactionForm !== null
        ? compactionPatch(compaction.value, compactionForm.values)
        : {}),
      ...(acceptance.value !== null &&
        !acceptance.value.pinned &&
        acceptanceForm !== null &&
        acceptanceInputs.value !== null &&
        acceptanceInputsDirty(acceptanceInputs.value, acceptance.value)
        ? acceptancePatch(acceptance.value, acceptanceForm)
        : {}),
    })
    fill('senior', view.senior)
    fill('junior', view.junior)
    if (view.subagent) fill('subagent', view.subagent)
    plugins.value = withoutBundles(normalizePluginSelection(view.plugins), pluginDescriptors.value)
    savedPlugins.value = plugins.value.slice()
    absorbPluginOptionEntries(view.plugins)
    approvalPolicy.value = approvalPolicyOf(view)
    applyCompaction(view)
    applyAcceptance(view)
    senior.api_key = ''
    junior.api_key = ''
    subagent.api_key = ''
    notice.value = 'Settings saved.'
    emit('saved')
    // reflects server-side reloads (plugin descriptions/errors/diagnostics)
    try {
      const discovered = await listPlugins()
      pluginDescriptors.value = discovered.plugins
      pluginErrors.value = discovered.errors
      pluginDirectory.value = typeof discovered.directory === 'string' ? discovered.directory : ''
      pluginDiagnostics.value = Array.isArray(discovered.diagnostics) ? discovered.diagnostics : []
    } catch {
      // Keep the last known plugin view; the save itself succeeded.
    }
    // reflects preset renames/deletes made while the dialog was open
    try {
      await refreshProviders()
    } catch (e) {
      providersError.value = errText(e)
    }
  } catch (e) {
    error.value = errText(e)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <n-modal :show="true" @mask-click="onMaskClick" @esc="emit('close')">
    <div
      ref="panelRef"
      class="settings-panel"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-dialog-title"
    >
      <aside class="settings-rail">
        <div class="settings-brand">
          <span class="settings-eyebrow">Two Brothers</span>
          <h2 id="settings-dialog-title">Settings</h2>
        </div>
        <nav class="settings-nav" aria-label="Settings sections">
          <button
            v-for="(section, index) in sections"
            :key="section.id"
            :ref="(el) => setNavRef(el, index)"
            type="button"
            class="settings-nav-item"
            :class="{ active: activeId === section.id }"
            :aria-current="activeId === section.id ? 'page' : undefined"
            :tabindex="activeId === section.id ? 0 : -1"
            @click="activeId = section.id"
            @keydown="onNavKeydown($event, index)"
          >
            <svg
              v-if="section.id === 'models'"
              class="settings-nav-icon"
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-linecap="round"
              aria-hidden="true"
              focusable="false"
            >
              <path d="M2 4.5h12M2 11.5h12" />
              <circle cx="5.5" cy="4.5" r="1.5" fill="currentColor" stroke="none" />
              <circle cx="10.5" cy="11.5" r="1.5" fill="currentColor" stroke="none" />
            </svg>
            <svg
              v-else-if="section.id === 'providers'"
              class="settings-nav-icon"
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              stroke-width="1.3"
              stroke-linecap="round"
              aria-hidden="true"
              focusable="false"
            >
              <rect x="2.5" y="2.5" width="11" height="4.4" rx="1.2" />
              <rect x="2.5" y="9.1" width="11" height="4.4" rx="1.2" />
              <path d="M4.9 4.7h.01M4.9 11.3h.01" />
            </svg>
            <svg
              v-else-if="section.id === 'plugins'"
              class="settings-nav-icon"
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              stroke-width="1.3"
              aria-hidden="true"
              focusable="false"
            >
              <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
              <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
              <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
              <rect x="9" y="9" width="4.5" height="4.5" rx="1" />
            </svg>
            <svg
              v-else-if="section.id === 'mcp'"
              class="settings-nav-icon"
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              stroke-width="1.3"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
              focusable="false"
            >
              <path d="M6.2 2.5v3.2M9.8 2.5v3.2" />
              <path d="M4.2 5.7h7.6v2.6a3.8 3.8 0 0 1-7.6 0V5.7Z" />
              <path d="M8 12.1v1.4" />
            </svg>
            <svg
              v-else-if="section.id === 'permissions'"
              class="settings-nav-icon"
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              stroke-width="1.3"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
              focusable="false"
            >
              <path d="M8 2 3.5 3.6v4.2c0 2.6 1.9 4.9 4.5 5.7 2.6-.8 4.5-3.1 4.5-5.7V3.6L8 2Z" />
              <path d="m6 8 1.4 1.4L10.5 6.3" />
            </svg>
            <svg
              v-else-if="section.id === 'appearance'"
              class="settings-nav-icon"
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              stroke-width="1.3"
              stroke-linecap="round"
              aria-hidden="true"
              focusable="false"
            >
              <circle cx="8" cy="8" r="3" />
              <path
                d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1"
              />
            </svg>
            <svg
              v-else-if="section.id === 'keyboard'"
              class="settings-nav-icon"
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              stroke-width="1.3"
              stroke-linecap="round"
              aria-hidden="true"
              focusable="false"
            >
              <rect x="2" y="4" width="12" height="8" rx="1.6" />
              <path d="M4.4 7h.01M6.8 7h.01M9.2 7h.01M11.6 7h.01M4.4 9.4h.01M6.8 9.4h4.8" />
            </svg>
            <svg
              v-else
              class="settings-nav-icon"
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
              focusable="false"
            >
              <path d="M5.5 4 2 8l3.5 4M10.5 4 14 8l-3.5 4" />
            </svg>
            <span class="settings-nav-label">{{ section.label }}</span>
          </button>
        </nav>
      </aside>

      <form id="settings-form" class="settings-main" @submit.prevent="save">
        <header class="settings-header">
          <div class="settings-heading">
            <h3>{{ activeSection.label }}</h3>
            <p>{{ activeSection.description }}</p>
          </div>
          <button
            type="button"
            class="settings-close"
            aria-label="Close settings"
            @click="emit('close')"
          >
            <svg
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              aria-hidden="true"
              focusable="false"
            >
              <path d="m4 4 8 8M12 4l-8 8" />
            </svg>
          </button>
        </header>

        <div class="settings-body" :aria-busy="loading">
          <div v-if="loading" class="settings-loading" role="status">
            <span class="settings-spinner" aria-hidden="true"></span>
            Loading settings…
          </div>
          <template v-else>
            <div
              v-show="activeId === 'models'"
              class="settings-pane"
              role="region"
              aria-label="Models & roles"
            >
              <ModelsRolesSection
                :senior="senior"
                :junior="junior"
                :subagent="subagent"
                :subagent-supported="subagentSupported"
                :key-set="keySet"
                :connection-options="connectionOptions"
                :providers="providers"
                :effort-options="{
                  senior: effortOptions.senior,
                  junior: effortOptions.junior,
                  subagent: effortOptions.subagent,
                }"
                :effort-loading="{
                  senior: effortLoading.senior,
                  junior: effortLoading.junior,
                  subagent: effortLoading.subagent,
                }"
                :effort-errors="{
                  senior: effortErrors.senior,
                  junior: effortErrors.junior,
                  subagent: effortErrors.subagent,
                }"
                @update:senior="updateSenior"
                @update:junior="updateJunior"
                @update:subagent="updateSubagent"
              />
            </div>

            <div
              v-show="activeId === 'providers'"
              class="settings-pane"
              role="region"
              aria-label="Providers"
            >
              <ProvidersSection
                :providers="providers"
                :initial-error="providersError"
                :loading="providersLoading"
                :senior-provider-ref="senior.providerRef"
                :junior-provider-ref="junior.providerRef"
                :subagent-provider-ref="subagentSupported ? subagent.providerRef : null"
                @update:providers="onProvidersUpdated"
                @deleted="onProviderDeleted"
              />
            </div>

            <div
              v-show="activeId === 'plugins'"
              class="settings-pane"
              role="region"
              aria-label="Plugins"
            >
              <PluginsSection
                :plugins="plugins"
                :saved-plugins="savedPlugins"
                :errors="pluginErrors"
                :descriptors="pluginDescriptors"
                :directory="pluginDirectory"
                :diagnostics="pluginDiagnostics"
                @update:plugins="plugins = $event"
                @options-updated="onPluginOptionsUpdated"
                @plugins-refreshed="onPluginsRefreshed"
              />
            </div>

            <div
              v-show="activeId === 'mcp'"
              class="settings-pane"
              role="region"
              aria-label="MCP"
            >
              <McpSection />
            </div>

            <div
              v-show="activeId === 'permissions'"
              class="settings-pane"
              role="region"
              aria-label="Permissions"
            >
              <PermissionsSection
                :mode="approvalPolicy.mode"
                :supported="approvalPolicy.supported"
                :pinned="approvalPolicy.pinned"
                @update:mode="onApprovalModeChange"
              />
            </div>

            <div
              v-show="activeId === 'appearance'"
              class="settings-pane"
              role="region"
              aria-label="Appearance"
            >
              <AppearanceSection
                :mode="activeTheme"
                :density="activeDensity"
                :accent="activeAccent"
                :role-theme="activeRoleTheme"
                @change="onThemeChange"
                @density-change="onDensityChange"
                @accent-change="onAccentChange"
                @role-theme-change="onRoleThemeChange"
              />
            </div>

            <div
              v-show="activeId === 'keyboard'"
              class="settings-pane"
              role="region"
              aria-label="Keyboard"
            >
              <KeyboardSection
                :bindings="keybindings"
                @keybindings-change="emit('keybindings-change', $event)"
              />
            </div>

            <div
              v-show="activeId === 'advanced'"
              class="settings-pane"
              role="region"
              aria-label="Advanced"
            >
              <AdvancedSection
                :show-prompt-audits="showPromptAudits ?? false"
                :compaction="compaction"
                :compaction-inputs="compactionInputs"
                :compaction-errors="compactionErrors"
                :acceptance="acceptance"
                :acceptance-inputs="acceptanceInputs"
                :acceptance-errors="acceptanceErrors"
                @update:show-prompt-audits="emit('show-prompt-audits-change', $event)"
                @update:compaction-input="onCompactionInput"
                @update:acceptance-command="onAcceptanceCommand"
                @update:acceptance-timeout="onAcceptanceTimeout"
                @update:acceptance-required="onAcceptanceRequired"
                @reset-acceptance="resetAcceptance"
              />
            </div>
          </template>
        </div>

        <footer class="settings-footer">
          <p v-if="error" class="settings-footer-error" role="alert">{{ error }}</p>
          <p v-else-if="notice" class="settings-footer-hint" role="status">{{ notice }}</p>
          <p v-else class="settings-footer-hint">
            Role, plugin, approval, compaction and acceptance changes save together. Provider, theme,
            density, accent and keyboard-binding changes apply immediately.
          </p>
          <div class="settings-footer-actions">
            <n-button attr-type="button" @click="emit('close')">Cancel</n-button>
            <n-button
              attr-type="submit"
              type="primary"
              :disabled="saving || loading || !settingsLoaded"
            >
              {{ saving ? 'Saving…' : 'Save' }}
            </n-button>
          </div>
        </footer>
      </form>
    </div>
  </n-modal>
</template>

<style scoped>
/* Shared 800x800 settings surface: a 188px section rail beside one scrolling
   section. The title header and Save/Cancel footer stay pinned while the
   section body scrolls; below 768px the panel fills the viewport and the rail
   turns into a horizontal strip. */
.settings-panel {
  display: flex;
  width: min(800px, calc(100vw - 32px));
  height: min(800px, calc(100dvh - 32px));
  max-width: calc(100vw - 32px);
  max-height: calc(100dvh - 32px);
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background: var(--surface-panel);
  box-shadow: var(--shadow-raised);
  color: var(--text-primary);
}

.settings-rail {
  flex: 0 0 188px;
  width: 188px;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--border-subtle);
  background: var(--surface-canvas);
}

.settings-brand {
  flex: none;
  padding: 22px 18px 10px;
}

.settings-eyebrow {
  display: block;
  font-size: 0.68rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.settings-brand h2 {
  margin: 3px 0 0;
  font-size: 1rem;
  font-weight: 600;
  line-height: 1.3;
}

.settings-nav {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 4px 12px 16px;
  overflow-y: auto;
}

.settings-nav-item {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  min-height: 38px;
  padding: 8px 10px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 0.85rem;
  line-height: 1.3;
  text-align: left;
  cursor: pointer;
}

.settings-nav-item:hover {
  background: var(--surface-hover);
}

.settings-nav-item.active {
  background: var(--surface-hover);
  box-shadow: inset 3px 0 0 var(--accent);
  font-weight: 600;
}

.settings-nav-icon {
  flex: none;
  opacity: 0.75;
}

.settings-nav-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.settings-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.settings-header {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 20px 18px 14px 24px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-panel);
}

.settings-heading {
  flex: 1;
  min-width: 0;
}

.settings-heading h3 {
  margin: 0;
  font-size: 1rem;
  font-weight: 600;
  line-height: 1.35;
}

.settings-heading p {
  margin: 3px 0 0;
  font-size: 0.76rem;
  line-height: 1.4;
  color: var(--text-secondary);
}

.settings-close {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}

.settings-close:hover {
  background: var(--surface-hover);
  color: var(--text-primary);
}

.settings-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 18px 24px 26px;
}

.settings-pane {
  display: flex;
  flex-direction: column;
}

.settings-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 12rem;
  font-size: 0.82rem;
  color: var(--text-secondary);
}

.settings-spinner {
  width: 14px;
  height: 14px;
  border: 2px solid var(--border-strong);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: settings-spin 0.8s linear infinite;
}

@keyframes settings-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .settings-spinner {
    animation: none;
  }
}

.settings-footer {
  flex: none;
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 11px 18px 12px 24px;
  border-top: 1px solid var(--border-subtle);
  background: var(--surface-panel);
}

.settings-footer-hint,
.settings-footer-error {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 0.74rem;
  line-height: 1.4;
}

.settings-footer-hint {
  color: var(--text-secondary);
}

.settings-footer-error {
  color: var(--danger);
  overflow-wrap: anywhere;
}

.settings-footer-actions {
  flex: none;
  display: flex;
  gap: 8px;
  margin-left: auto;
}

@media (max-width: 767px) {
  .settings-panel {
    flex-direction: column;
    width: 100vw;
    max-width: none;
    height: 100dvh;
    max-height: none;
    border: none;
    border-radius: 0;
  }

  .settings-rail {
    flex: none;
    width: 100%;
    border-right: none;
    border-bottom: 1px solid var(--border-subtle);
  }

  .settings-brand {
    padding: 12px 16px 6px;
  }

  .settings-eyebrow {
    display: none;
  }

  .settings-brand h2 {
    margin: 0;
    font-size: 0.95rem;
  }

  .settings-nav {
    flex: none;
    flex-direction: row;
    gap: 4px;
    padding: 0 12px 8px;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
  }

  .settings-nav::-webkit-scrollbar {
    display: none;
  }

  .settings-nav-item {
    flex: 1 0 auto;
    justify-content: center;
    min-width: 108px;
    min-height: 34px;
    padding: 6px 12px;
    box-shadow: none;
  }

  .settings-nav-item.active {
    box-shadow: inset 0 -2px 0 var(--accent);
  }

  .settings-nav-icon {
    display: none;
  }

  .settings-header {
    padding: 13px 16px 10px;
  }

  .settings-body {
    padding: 14px 16px 20px;
  }

  .settings-footer {
    padding: 10px 16px calc(10px + env(safe-area-inset-bottom));
  }
}
</style>