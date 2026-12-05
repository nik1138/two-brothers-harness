<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { NPopover } from 'naive-ui'
import {
  getModelEfforts,
  getSettings,
  listProviders,
  updateSettings,
} from '../api'
import type { SettingsResponse } from '../api'
import {
  effortChoices,
  effortLabel,
  effortSupported,
  modelEffortKey,
  withModelEfforts,
} from '../modelEfforts'
import type { ModelEffortInfo } from '../types'
import {
  filterModelGroups,
  hiddenKeylessGroupCount,
  isCurrentModelChoice,
  modelChoiceCount,
  modelChoiceKey,
  modelChoicePatch,
  modelGroupsForRole,
  routeNeedsKey,
  visibleModelGroups as visibleModelGroupsForDisplay,
} from '../modelSwitch'
import type { ModelChoice, ModelRole } from '../modelSwitch'
import { normalizeProviders } from '../providerSettings'
import type { ProviderView } from '../providerSettings'
import { errorText } from '../errorText'

const props = defineProps<{
  settingsVersion?: number
  /** When a dev/provider override supplies the run route, suppress the missing-settings chip. */
  suppressMissing?: boolean
  /** Optional external settings source to avoid duplicate fetches. */
  settings?: SettingsResponse | null
  settingsState?: 'loading' | 'ready' | 'unknown'
}>()
const emit = defineEmits<{
  modelsChanged: []
  notice: [message: string]
  openSettings: []
}>()

interface RoleRoute {
  provider: string | null
  model: string | null
  providerRef: string | null
  baseUrl: string | null
  apiKeySet: boolean
  effort: string
}

const localSettings = ref<SettingsResponse | null>(null)
/** Loading until the first settings response; unknown when the request failed. */
const localSettingsState = ref<'loading' | 'ready' | 'unknown'>('loading')
let settingsRequest = 0

const hasExternalSettings = computed(() => props.settings !== undefined)
const settings = computed<SettingsResponse | null>(() =>
  hasExternalSettings.value ? (props.settings ?? null) : localSettings.value,
)
const settingsState = computed<'loading' | 'ready' | 'unknown'>(() => {
  if (hasExternalSettings.value) {
    if (props.settingsState) return props.settingsState
    return props.settings ? 'ready' : 'loading'
  }
  return localSettingsState.value
})

function routeFor(role: 'senior' | 'junior'): RoleRoute | null {
  const view = settings.value?.[role]
  if (!view) return null
  return {
    provider: view.provider?.trim() || null,
    model: view.model?.trim() || null,
    providerRef: view.provider_ref?.trim() || null,
    baseUrl: view.base_url?.trim() || null,
    apiKeySet: view.api_key_set === true,
    effort: view.effort?.trim().toLowerCase() ?? '',
  }
}

const seniorRoute = computed(() => routeFor('senior'))
const juniorRoute = computed(() => routeFor('junior'))

function roleConfigured(route: RoleRoute | null): boolean {
  return Boolean(
    route && (route.provider === 'mock' || (route.model && route.baseUrl)),
  )
}

function missingRoles(): Array<'senior' | 'junior'> {
  if (settingsState.value !== 'ready') return []
  return (['senior', 'junior'] as const).filter(
    (role) => !roleConfigured(role === 'senior' ? seniorRoute.value : juniorRoute.value),
  )
}

const settingsMissing = computed(
  () => !props.suppressMissing && missingRoles().length > 0,
)
const missingLabel = computed(() => {
  const roles = missingRoles()
  if (roles.length === 2) return 'Senior and Junior models'
  if (roles.length === 1) return `${roles[0] === 'senior' ? 'Senior' : 'Junior'} model`
  return 'models'
})

function modelLabel(route: RoleRoute | null): string {
  if (route?.model) return route.model
  if (route?.provider === 'mock') return 'built-in'
  return 'not set'
}

const routeAriaLabel = computed(() => {
  const describe = (role: string, route: RoleRoute | null): string => {
    const model = route?.model || (route?.provider === 'mock' ? 'built-in model' : 'no model set')
    const source = route?.providerRef ? `, ${route.providerRef} preset` : ''
    const effort = route?.effort ? `, ${effortLabel(route.effort)} effort` : ''
    return `${role}: ${model}${source}${effort}`
  }
  return `Model switch вЂ” ${describe('Senior', seniorRoute.value)}; ${describe(
    'Junior',
    juniorRoute.value,
  )}. Opens model choices for the message input.`
})

async function checkSettings() {
  if (hasExternalSettings.value) return
  const request = ++settingsRequest
  if (!localSettings.value) localSettingsState.value = 'loading'
  try {
    const next = await getSettings()
    if (request !== settingsRequest) return
    localSettings.value = next
    localSettingsState.value = 'ready'
  } catch {
    if (request !== settingsRequest) return
    localSettings.value = null
    localSettingsState.value = 'unknown'
  }
}

const settingsHint = computed(
  () => `Set the ${missingLabel.value} in Settings to start a run.`,
)

// -- model switch (inside the message input) ---------------------------------
//
// The chip opens a two-level menu borrowed from the vendor model pickers:
// the root lists the Senior and Junior routes; each drills into a searchable,
// provider-grouped model list with the current row checked. Selecting writes
// that role's `provider_ref` + `model` through PUT /api/settings, so the base
// URL, wire kind and key follow the chosen preset. The menu labels the choice
// "saved for new runs" вЂ” it is a persisted setting, not a one-shot override.

const modelOpen = ref(false)
const modelTrigger = ref<HTMLButtonElement | null>(null)
const modelRoot = ref<HTMLElement | null>(null)
const modelList = ref<HTMLElement | null>(null)
const modelSearch = ref<HTMLInputElement | null>(null)
const modelPane = ref<'root' | ModelRole | 'effort'>('root')
const effortRole = ref<ModelRole>('senior')
const modelQuery = ref('')
const modelSaving = ref(false)
const modelSaveError = ref<string | null>(null)
const modelProviders = ref<ProviderView[]>([])
const modelProvidersState = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
const modelProvidersError = ref('')
const effortInfo = ref<Record<string, ModelEffortInfo>>({})
const effortLoading = ref(false)
const effortError = ref('')
let modelProvidersRequest = 0
let effortRequest = 0

const activeModelRole = computed<ModelRole>(() => {
  if (modelPane.value === 'effort') return effortRole.value
  return modelPane.value === 'junior' ? 'junior' : 'senior'
})
const activeModelRoleLabel = computed(() =>
  activeModelRole.value === 'junior' ? 'Junior' : 'Senior',
)
/** The current route of the role shown in the model/effort pane. */
const activeRoleRoute = computed(() =>
  activeModelRole.value === 'junior' ? juniorRoute.value : seniorRoute.value,
)
const activeEffortInfo = computed<ModelEffortInfo | null>(() => {
  const route = activeRoleRoute.value
  if (!route?.providerRef || !route.model) return null
  return effortInfo.value[modelEffortKey(route.providerRef, route.model)] ?? null
})
const activeEffort = computed(() => activeRoleRoute.value?.effort ?? '')
const activeEffortChoices = computed(() => {
  const choices = effortChoices(activeEffortInfo.value)
  const current = activeEffort.value
  if (current !== '' && !choices.some((choice) => choice.value === current)) {
    choices.push({ value: current, label: `${effortLabel(current)} (saved)` })
  }
  return choices
})
const activeEffortUnsupported = computed(
  () =>
    activeEffort.value !== '' &&
    activeEffortInfo.value !== null &&
    !effortSupported(activeEffortInfo.value, activeEffort.value),
)
const showEffortRow = computed(
  () =>
    activeEffort.value !== '' ||
    (activeEffortInfo.value?.efforts.length ?? 0) > 0,
)
const modelGroups = computed(() =>
  modelPane.value === 'root'
    ? []
    : modelGroupsForRole(settings.value, modelProviders.value, activeModelRole.value),
)
/**
 * Keyless providers are hidden by default (vendor behavior): the composer
 * offers models that can run now, not the whole seed catalog. The current
 * route is always visible, and the explicit toggle reveals the rest.
 */
const showKeylessModels = ref(false)
const displayedModelGroups = computed(() =>
  visibleModelGroupsForDisplay(modelGroups.value, showKeylessModels.value),
)
const filteredModelGroups = computed(() =>
  filterModelGroups(displayedModelGroups.value, modelQuery.value),
)
const modelChoiceTotal = computed(() => modelChoiceCount(displayedModelGroups.value))
/** Vendor parity: search appears for catalogs above four choices. */
const showModelSearch = computed(() => modelChoiceTotal.value > 4)
const hiddenKeylessCount = computed(() => hiddenKeylessGroupCount(modelGroups.value))
const keylessToggleLabel = computed(() =>
  hiddenKeylessCount.value === 1
    ? 'Show 1 provider without keys'
    : `Show ${hiddenKeylessCount.value} providers without keys`,
)
const modelEmptyText = computed(() => {
  if (modelProvidersState.value === 'loading') return 'Loading modelsвЂ¦'
  if (modelQuery.value.trim()) {
    return hiddenKeylessCount.value > 0
      ? 'No keyed models match. Show providers without keys to search the full catalog.'
      : 'No models match.'
  }
  if (hiddenKeylessCount.value > 0) {
    return 'No keyed models for this role. Show providers without keys to browse the catalog.'
  }
  return 'No models are configured for this role вЂ” use Configure providers.'
})


function modelSourceLabel(route: RoleRoute | null): string {
  if (!route) return 'not configured'
  if (route.provider === 'mock') return 'built-in'
  return route.providerRef ? `${route.providerRef} preset` : 'manual connection'
}

/** Source text for accessible names; the visual row adds a `no key` badge. */
function modelSourceText(route: RoleRoute | null): string {
  const source = modelSourceLabel(route)
  return routeNeedsKeyFor(route) ? `${source}, no key configured` : source
}

/**
 * The role view's `api_key_set` describes the role's own manual key, not a
 * preset's stored/env key. Use the loaded preset's flag when available; while
 * the provider list is still loading, do not flash a false `no key` warning.
 */
function routeNeedsKeyFor(route: RoleRoute | null): boolean {
  if (!route || !route.providerRef) return routeNeedsKey(route)
  if (modelProvidersState.value === 'loading') return false
  const preset = modelProviders.value.find(
    (provider) =>
      provider.name.trim().toLowerCase() === route.providerRef!.trim().toLowerCase(),
  )
  return routeNeedsKey(
    preset ? { ...route, apiKeySet: preset.api_key_set === true } : route,
  )
}

async function loadModelProviders(force = false): Promise<void> {
  if (modelProvidersState.value === 'loading') return
  if (!force && modelProvidersState.value === 'ready') return
  const request = ++modelProvidersRequest
  modelProvidersState.value = 'loading'
  modelProvidersError.value = ''
  try {
    const next = await listProviders()
    if (request !== modelProvidersRequest) return
    modelProviders.value = normalizeProviders(next)
    modelProvidersState.value = 'ready'
  } catch (e) {
    if (request !== modelProvidersRequest) return
    modelProvidersState.value = 'error'
    modelProvidersError.value = errorText(e)
  }
}

/**
 * Load the model-declared effort levels for one role's current model. The
 * backend serves models.dev metadata (cached); a failed/offline lookup leaves
 * the control hidden rather than inventing levels.
 */
async function ensureModelEfforts(role: ModelRole, force = false): Promise<void> {
  const route = role === 'senior' ? seniorRoute.value : juniorRoute.value
  const provider = route?.providerRef
  const model = route?.model
  if (!provider || !model) return
  const key = modelEffortKey(provider, model)
  if (!force && effortInfo.value[key] !== undefined) return
  const request = ++effortRequest
  effortLoading.value = true
  effortError.value = ''
  try {
    const info = await getModelEfforts(provider, model)
    if (request !== effortRequest) return
    effortInfo.value = withModelEfforts(effortInfo.value, info)
  } catch (e) {
    if (request !== effortRequest) return
    effortError.value = errorText(e)
  } finally {
    if (request === effortRequest) effortLoading.value = false
  }
}

function onModelShow(show: boolean) {
  modelOpen.value = show
  if (!show) return
  modelPane.value = 'root'
  modelQuery.value = ''
  modelSaveError.value = null
  showKeylessModels.value = false
  void loadModelProviders()
  void nextTick(() => {
    modelRoot.value?.querySelector<HTMLButtonElement>('.model-role-row')?.focus()
  })
}

function onModelKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  e.preventDefault()
  e.stopPropagation()
  if (modelPane.value === 'effort') backToRoleModels()
  else if (modelPane.value !== 'root') backToModelRoot()
  else closeModels(true)
}

function closeModels(restoreFocus = false) {
  modelOpen.value = false
  modelPane.value = 'root'
  showKeylessModels.value = false
  if (restoreFocus) void nextTick(() => modelTrigger.value?.focus())
}

function configureModels() {
  modelOpen.value = false
  emit('openSettings')
}

function openRoleModels(role: ModelRole) {
  modelPane.value = role
  modelQuery.value = ''
  modelSaveError.value = null
  void loadModelProviders()
  void ensureModelEfforts(role)
  void nextTick(() => {
    if (showModelSearch.value) {
      modelSearch.value?.focus()
      return
    }
    const list = modelList.value
    const target =
      list?.querySelector<HTMLButtonElement>('.model-choice.is-current:not(:disabled)') ??
      list?.querySelector<HTMLButtonElement>('.model-choice:not(:disabled)')
    target?.focus()
  })
}

/** Drill from a role's model list into its model-declared effort levels. */
function openRoleEffort(role: ModelRole) {
  effortRole.value = role
  modelPane.value = 'effort'
  modelQuery.value = ''
  modelSaveError.value = null
  effortError.value = ''
  void ensureModelEfforts(role)
  void nextTick(() => {
    const list = modelRoot.value?.querySelector<HTMLElement>('.model-effort-list')
    const checked = list?.querySelector<HTMLButtonElement>('.model-effort-choice.is-current')
    ;(checked ?? list?.querySelector<HTMLButtonElement>('.model-effort-choice'))?.focus()
  })
}

/** Back from the effort pane to that role's model list. */
function backToRoleModels() {
  modelPane.value = effortRole.value
  modelQuery.value = ''
  modelSaveError.value = null
  void nextTick(() => {
    modelRoot.value?.querySelector<HTMLButtonElement>('.model-effort-row')?.focus()
  })
}

function backToModelRoot() {
  modelPane.value = 'root'
  modelQuery.value = ''
  modelSaveError.value = null
  void nextTick(() => {
    modelRoot.value?.querySelector<HTMLButtonElement>('.model-role-row')?.focus()
  })
}

function moveModelFocus(delta: number) {
  const items = Array.from(
    modelList.value?.querySelectorAll<HTMLButtonElement>('.model-choice:not(:disabled)') ?? [],
  )
  if (items.length === 0) return
  const active = items.indexOf(document.activeElement as HTMLButtonElement)
  const next =
    active < 0
      ? delta > 0
        ? 0
        : items.length - 1
      : (active + delta + items.length) % items.length
  items[next]?.focus()
}

function onModelListKeydown(e: KeyboardEvent) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  e.preventDefault()
  moveModelFocus(e.key === 'ArrowDown' ? 1 : -1)
}

function focusFirstModel() {
  moveModelFocus(1)
}

async function chooseModel(choice: ModelChoice) {
  if (modelSaving.value || modelPane.value !== 'senior' && modelPane.value !== 'junior') return
  const role = activeModelRole.value
  if (isCurrentModelChoice(settings.value?.[role], choice)) {
    closeModels(true)
    return
  }
  const patch = modelChoicePatch(role, choice)
  if (patch === null) {
    closeModels(true)
    return
  }
  // A different model can declare different effort levels; never carry a
  // value the new model may not accept. The effort row then starts at Default.
  const hadEffort = (settings.value?.[role]?.effort?.trim() ?? '') !== ''
  if (hadEffort) patch[role] = { ...patch[role], effort: '' }
  modelSaving.value = true
  modelSaveError.value = null
  try {
    const next = await updateSettings(patch)
    localSettings.value = next
    localSettingsState.value = 'ready'
    emit('modelsChanged')
    emit(
      'notice',
      `${role === 'senior' ? 'Senior' : 'Junior'} model set to ${choice.model} вЂ” saved for new runs.` +
        (hadEffort ? ' Effort reset to Default.' : ''),
    )
    modelSaving.value = false
    closeModels(true)
  } catch (e) {
    modelSaving.value = false
    modelSaveError.value = errorText(e)
  }
}

/** Persist one model-declared effort level (`""` = provider default). */
async function chooseEffort(value: string) {
  if (modelSaving.value || modelPane.value !== 'effort') return
  const role = activeModelRole.value
  const current = settings.value?.[role]?.effort?.trim().toLowerCase() ?? ''
  if (current === value) {
    closeModels(true)
    return
  }
  modelSaving.value = true
  modelSaveError.value = null
  try {
    const next = await updateSettings({ [role]: { effort: value } })
    localSettings.value = next
    localSettingsState.value = 'ready'
    emit('modelsChanged')
    emit(
      'notice',
      value === ''
        ? `${role === 'senior' ? 'Senior' : 'Junior'} effort uses the provider default вЂ” saved for new runs.`
        : `${role === 'senior' ? 'Senior' : 'Junior'} effort set to ${effortLabel(value)} вЂ” saved for new runs.`,
    )
    modelSaving.value = false
    closeModels(true)
  } catch (e) {
    modelSaving.value = false
    modelSaveError.value = errorText(e)
  }
}

const MODEL_MENU_STYLE = {
  padding: '0.4rem',
  width: 'min(24rem, calc(100vw - 2rem))',
}

watch(() => props.settingsVersion, () => {
  modelProvidersState.value = 'idle'
  if (modelOpen.value) void loadModelProviders(true)
  void checkSettings()
})

onMounted(() => {
  void checkSettings()
})
</script>

<template>
          <button
            v-if="settingsMissing"
            type="button"
            class="composer-chip is-warn"
            :aria-label="`${settingsHint} Open settings.`"
            :title="settingsHint"
            @click="emit('openSettings')"
          >
            <span class="chip-caption">Models</span>
            <span class="chip-value">Configure models</span>
          </button>

          <n-popover
            v-else
            v-model:show="modelOpen"
            trigger="click"
            placement="top-start"
            :content-style="MODEL_MENU_STYLE"
            @update:show="onModelShow"
          >
            <template #trigger>
              <button
                ref="modelTrigger"
                type="button"
                class="composer-chip route-chip"
                :aria-label="routeAriaLabel"
                aria-haspopup="true"
                aria-controls="composer-model-route"
                :aria-expanded="modelOpen"
              >
                <span class="chip-caption">Models</span>
                <span v-if="settings" class="chip-value route-pair">
                  <span class="route-role is-senior">S</span>
                  <span class="route-model">{{ modelLabel(seniorRoute) }}</span>
                  <span v-if="seniorRoute?.effort" class="route-effort">{{
                    effortLabel(seniorRoute.effort)
                  }}</span>
                  <span class="route-sep" aria-hidden="true">В·</span>
                  <span class="route-role is-junior">J</span>
                  <span class="route-model">{{ modelLabel(juniorRoute) }}</span>
                  <span v-if="juniorRoute?.effort" class="route-effort">{{
                    effortLabel(juniorRoute.effort)
                  }}</span>
                </span>
                <span v-else class="chip-value">
                  {{ settingsState === 'loading' ? 'Loading modelsвЂ¦' : 'Models from settings' }}
                </span>
                <svg class="chip-chevron" viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="M4 6l4 4 4-4"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
              </button>
            </template>

            <div
              id="composer-model-route"
              ref="modelRoot"
              class="model-menu model-switch"
              role="group"
              aria-label="Model switch"
              @keydown="onModelKeydown"
            >
              <template v-if="modelPane === 'root'">
                <p class="menu-heading">Models</p>
                <p class="model-switch-note">Saved for new runs</p>

                <template v-if="settingsState === 'loading'">
                  <p class="menu-empty">Loading model settingsвЂ¦</p>
                </template>
                <template v-else-if="settingsState === 'unknown'">
                  <p class="menu-empty">Model settings could not be loaded.</p>
                </template>
                <template v-else>
                  <button
                    type="button"
                    class="model-role-row"
                    :aria-label="`Choose the Senior model. Current: ${modelLabel(seniorRoute)}. ${modelSourceText(seniorRoute)}.`"
                    @click="openRoleModels('senior')"
                  >
                    <span class="model-role">Senior</span>
                    <span class="model-role-main">
                      <span class="model-name">{{ modelLabel(seniorRoute) }}</span>
                      <span class="model-source-row">
                        <span class="model-source">{{ modelSourceLabel(seniorRoute) }}</span>
                        <span v-if="seniorRoute?.effort" class="model-effort-badge">
                          {{ effortLabel(seniorRoute.effort) }} effort
                        </span>
                        <span
                          v-if="routeNeedsKeyFor(seniorRoute)"
                          class="model-key-warn"
                          title="No usable API key for this preset; runs will fail until one is added."
                        >
                          no key
                        </span>
                      </span>
                    </span>
                    <svg class="model-role-chevron" viewBox="0 0 16 16" aria-hidden="true">
                      <path
                        d="m6 3 5 5-5 5"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.5"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                    </svg>
                  </button>
                  <button
                    type="button"
                    class="model-role-row"
                    :aria-label="`Choose the Junior model. Current: ${modelLabel(juniorRoute)}. ${modelSourceText(juniorRoute)}.`"
                    @click="openRoleModels('junior')"
                  >
                    <span class="model-role">Junior</span>
                    <span class="model-role-main">
                      <span class="model-name">{{ modelLabel(juniorRoute) }}</span>
                      <span class="model-source-row">
                        <span class="model-source">{{ modelSourceLabel(juniorRoute) }}</span>
                        <span v-if="juniorRoute?.effort" class="model-effort-badge">
                          {{ effortLabel(juniorRoute.effort) }} effort
                        </span>
                        <span
                          v-if="routeNeedsKeyFor(juniorRoute)"
                          class="model-key-warn"
                          title="No usable API key for this preset; runs will fail until one is added."
                        >
                          no key
                        </span>
                      </span>
                    </span>
                    <svg class="model-role-chevron" viewBox="0 0 16 16" aria-hidden="true">
                      <path
                        d="m6 3 5 5-5 5"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.5"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      />
                    </svg>
                  </button>
                </template>

                <p v-if="modelProvidersState === 'loading'" class="menu-empty">
                  Loading provider modelsвЂ¦
                </p>
                <p v-else-if="modelProvidersError" class="model-error" role="alert">
                  {{ modelProvidersError }}
                  <button
                    type="button"
                    class="model-retry"
                    @click="loadModelProviders(true)"
                  >
                    Retry
                  </button>
                </p>

                <div class="menu-divider" role="presentation"></div>
                <button
                  type="button"
                  class="menu-action"
                  @click="configureModels"
                >
                  Configure providers
                </button>
              </template>

              <template v-else-if="modelPane !== 'effort'">
                <div class="model-pane-head">
                  <button
                    type="button"
                    class="model-back"
                    aria-label="Back to roles"
                    title="Back to roles"
                    @click="backToModelRoot"
                  >
                    вЂ№
                  </button>
                  <p class="menu-heading">{{ activeModelRoleLabel }} model</p>
                </div>

                <button
                  v-if="showEffortRow"
                  type="button"
                  class="model-effort-row"
                  :aria-label="`Choose the ${activeModelRoleLabel} effort. Current: ${effortLabel(activeEffort)}.`"
                  @click="openRoleEffort(activeModelRole)"
                >
                  <span class="model-effort-caption">Effort</span>
                  <span class="model-effort-current">{{ effortLabel(activeEffort) }}</span>
                  <svg class="model-role-chevron" viewBox="0 0 16 16" aria-hidden="true">
                    <path
                      d="m6 3 5 5-5 5"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.5"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    />
                  </svg>
                </button>
                <p v-else-if="effortLoading" class="model-effort-note">
                  Loading effort levelsвЂ¦
                </p>
                <p v-else-if="effortError" class="model-effort-note">
                  Effort levels unavailable.
                </p>

                <input
                  v-if="showModelSearch"
                  ref="modelSearch"
                  v-model="modelQuery"
                  class="model-search"
                  type="search"
                  placeholder="Search models"
                  aria-label="Search models"
                  autocomplete="off"
                  spellcheck="false"
                  @keydown.down.prevent="focusFirstModel"
                  @keydown.up.prevent="moveModelFocus(-1)"
                />

                <div
                  id="composer-model-list"
                  ref="modelList"
                  class="model-list"
                  role="radiogroup"
                  :aria-label="`${activeModelRoleLabel} model`"
                  :aria-busy="modelSaving"
                  @keydown="onModelListKeydown"
                >
                  <div
                    v-for="group in filteredModelGroups"
                    :key="group.provider"
                    class="model-group"
                  >
                    <p class="model-group-label">
                      <span>{{ group.provider }}</span>
                      <span
                        v-if="!group.hasKey"
                        class="model-key-warn"
                        title="No API key is configured for this provider"
                      >
                        no key
                      </span>
                    </p>
                    <button
                      v-for="choice in group.models"
                      :key="modelChoiceKey(choice)"
                      type="button"
                      class="model-choice"
                      :class="{ 'is-current': choice.current }"
                      role="radio"
                      :aria-checked="choice.current"
                      :disabled="modelSaving"
                      @click="chooseModel(choice)"
                    >
                      <span class="model-choice-name">{{ choice.model }}</span>
                      <span v-if="choice.current" class="model-check" aria-hidden="true">вњ“</span>
                    </button>
                  </div>
                  <p v-if="!filteredModelGroups.length" class="menu-empty">
                    {{ modelEmptyText }}
                  </p>
                </div>

                <button
                  v-if="hiddenKeylessCount > 0"
                  type="button"
                  class="model-keyless-toggle"
                  :aria-pressed="showKeylessModels"
                  aria-controls="composer-model-list"
                  @click="showKeylessModels = !showKeylessModels"
                >
                  {{ showKeylessModels ? 'Hide providers without keys' : keylessToggleLabel }}
                </button>

                <p v-if="modelSaveError" class="model-error" role="alert">{{ modelSaveError }}</p>
                <p v-if="modelProvidersError" class="model-error" role="alert">
                  {{ modelProvidersError }}
                </p>

                <div class="menu-divider" role="presentation"></div>
                <button
                  type="button"
                  class="menu-action"
                  @click="configureModels"
                >
                  Configure providers
                </button>
              </template>

              <template v-else>
                <div class="model-pane-head">
                  <button
                    type="button"
                    class="model-back"
                    aria-label="Back to models"
                    title="Back to models"
                    @click="backToRoleModels"
                  >
                    вЂ№
                  </button>
                  <p class="menu-heading">{{ activeModelRoleLabel }} effort</p>
                </div>

                <p class="model-effort-note">
                  Levels reported by {{ modelLabel(activeRoleRoute) }}; Default sends no
                  effort control.
                </p>

                <p v-if="effortLoading" class="menu-empty">Loading effort levelsвЂ¦</p>
                <p v-else-if="effortError" class="model-error" role="alert">{{ effortError }}</p>
                <div
                  v-else
                  class="model-effort-list"
                  role="radiogroup"
                  :aria-label="`${activeModelRoleLabel} effort`"
                >
                  <button
                    v-for="choice in activeEffortChoices"
                    :key="choice.value || 'default'"
                    type="button"
                    class="model-effort-choice"
                    :class="{ 'is-current': choice.value === activeEffort }"
                    role="radio"
                    :aria-checked="choice.value === activeEffort"
                    :disabled="modelSaving"
                    @click="chooseEffort(choice.value)"
                  >
                    <span>{{ choice.label }}</span>
                    <span
                      v-if="choice.value === activeEffort"
                      class="model-check"
                      aria-hidden="true"
                    >
                      вњ“
                    </span>
                  </button>
                  <p v-if="activeEffortUnsupported" class="model-error" role="alert">
                    The saved effort вЂњ{{ effortLabel(activeEffort) }}вЂќ is not reported by this
                    model. Choose a level or Default.
                  </p>
                </div>

                <p v-if="modelSaveError" class="model-error" role="alert">{{ modelSaveError }}</p>

                <div class="menu-divider" role="presentation"></div>
                <button
                  type="button"
                  class="menu-action"
                  @click="configureModels"
                >
                  Configure providers
                </button>
              </template>
            </div>
          </n-popover>
</template>

<style scoped>
.composer {
  flex: 0 0 auto;
  width: 100%;
  max-width: var(--composer-max-width, 880px);
  margin: 0 auto;
  padding: 0 var(--space-5) var(--space-4);
  display: block;
}



/* Keyboard focus on the text area: the surface owns the visible ring (the
   textarea itself has no border to outline), using the shared focus token. */


/* Compaction in flight: drafting stays possible, sending is locked. */







/* Composer status seats: one compact second row of run facts below the input.
   Each seat is a label/value pair; absent data removes the seat entirely, so
   the row never reserves empty placeholders. */




.seat-button:hover .seat-value,

/* The permissions seat is the one actionable seat: give it a visible pill so
   the current preset reads as a control, not as passive run metadata. */

.composer-seat.is-permissions .seat-button:hover,


.seat-button:hover .seat-chevron,



/* Narrow widths: the context breakdown is the most verbose seat; hiding it
   keeps the row a single deterministic line (models + permissions remain). */
@media (max-width: 640px) {
  .composer-seat.is-context {
    display: none;
  }
}

.composer-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  min-width: 0;
  height: 1.9rem;
  padding: 0 var(--space-2);
  font: inherit;
  font-size: 0.78rem;
  color: var(--text-secondary);
  background: transparent;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.composer-chip:hover:not(:disabled) {
  color: var(--text-primary);
  background: var(--surface-hover);
  border-color: var(--border-strong);
}

.composer-chip:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}

.composer-chip:disabled {
  opacity: 0.55;
  cursor: default;
}

.composer-chip.is-warn {
  color: var(--warning);
  border-color: var(--warning);
  background: var(--warning-soft);
}

.composer-chip.is-warn:hover {
  color: var(--warning);
  background: var(--warning-soft);
  border-color: var(--warning);
}

.chip-caption {
  flex: none;
  color: var(--text-tertiary, var(--text-secondary));
}

.chip-value {
  min-width: 0;
  overflow: hidden;
  font-weight: 500;
  color: var(--text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.composer-chip.is-warn .chip-caption,
.composer-chip.is-warn .chip-value {
  color: inherit;
}

.chip-chevron {
  flex: none;
  width: 0.75rem;
  height: 0.75rem;
  opacity: 0.6;
}

.route-chip {
  max-width: 100%;
}

.route-pair {
  display: inline-flex;
  align-items: baseline;
  gap: var(--space-1);
}

.route-role {
  flex: none;
  font-size: 0.68rem;
  font-weight: 700;
  letter-spacing: 0.03em;
}

.route-role.is-senior {
  color: var(--senior, var(--accent-text));
}

.route-role.is-junior {
  color: var(--junior, var(--ok));
}

.route-model {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.route-effort {
  flex: none;
  font-size: 0.68rem;
  color: var(--text-tertiary, var(--text-secondary));
}

.route-sep {
  flex: none;
  color: var(--text-tertiary, var(--text-secondary));
}

.composer-send,

/* The explicit steer action sits next to Stop/Send; a neutral button keeps it
   visually subordinate to the primary send/queue action. */




/* @ mention / / command picker: anchored above the composer surface so it
   never pushes the transcript layout; the textarea keeps focus. */










/* `/` action rows: a small chip keeps run-local actions distinct from prompts. */








/* popover content (teleported by naive-ui) */
.menu-heading {
  margin: 0;
  padding: 0.2rem var(--space-2) 0.35rem;
  font-size: 0.68rem;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--text-tertiary, var(--text-secondary));
}

.mode-menu,
.model-menu {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
}













.model-role {
  flex: none;
  min-width: 3.4rem;
  font-size: 0.68rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-secondary);
}

.model-name {
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.model-source {
  font-size: 0.72rem;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

/* Model switch (inside the message input): a two-level menu borrowed from the
   vendor model pickers. The root lists the two role routes; the drilled pane
   is a provider-grouped, searchable model list. */
.model-switch-note {
  margin: -0.15rem 0 var(--space-1);
  padding: 0 var(--space-2);
  font-size: 0.7rem;
  color: var(--text-tertiary, var(--text-secondary));
}

.model-role-row {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  width: 100%;
  padding: var(--space-2);
  font: inherit;
  color: inherit;
  text-align: left;
  background: transparent;
  border: 0;
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.model-role-row:hover {
  background: var(--surface-hover);
}

.model-role-row:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--focus-ring);
}

.model-role-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 0.05rem;
  min-width: 0;
}

.model-role-row .model-name {
  overflow: hidden;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-role-row .model-source {
  overflow: hidden;
  font-size: 0.7rem;
  color: var(--text-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-source-row {
  display: flex;
  align-items: baseline;
  gap: 0.35rem;
  min-width: 0;
}

.model-source-row .model-key-warn {
  flex: none;
}

.model-effort-badge {
  flex: none;
  padding: 0 0.3rem;
  font-size: 0.65rem;
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-pill);
}

.model-effort-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  margin: 0.15rem 0;
  padding: 0.35rem var(--space-2);
  font: inherit;
  font-size: 0.78rem;
  color: var(--text-primary);
  text-align: left;
  background: var(--surface-panel);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.model-effort-row:hover {
  background: var(--surface-hover);
}

.model-effort-row:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -1px;
}

.model-effort-caption {
  color: var(--text-secondary);
}

.model-effort-current {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-effort-note {
  margin: 0.15rem 0;
  padding: 0 var(--space-2);
  font-size: 0.72rem;
  line-height: 1.4;
  color: var(--text-secondary);
}

.model-effort-list {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
}

.model-effort-choice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  width: 100%;
  padding: 0.4rem var(--space-2);
  font: inherit;
  font-size: 0.8rem;
  color: var(--text-primary);
  text-align: left;
  background: transparent;
  border: 0;
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.model-effort-choice:hover {
  background: var(--surface-hover);
}

.model-effort-choice:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--focus-ring);
}

.model-effort-choice.is-current {
  background: var(--surface-highlight);
}

.model-effort-choice:disabled {
  cursor: default;
  opacity: 0.6;
}

.model-role-chevron {
  flex: none;
  width: 0.75rem;
  height: 0.75rem;
  opacity: 0.55;
}

.model-role-row:hover .model-role-chevron,
.model-role-row:focus-visible .model-role-chevron {
  opacity: 0.9;
}

.model-pane-head {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  padding: 0 0.15rem;
}

.model-pane-head .menu-heading {
  padding-left: 0;
}

.model-back {
  flex: none;
  width: 1.5rem;
  height: 1.5rem;
  padding: 0;
  font-size: 1.1rem;
  line-height: 1;
  color: var(--text-secondary);
  background: transparent;
  border: 0;
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.model-back:hover,
.model-back:focus-visible {
  color: var(--text-primary);
  background: var(--surface-hover);
}

.model-back:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -1px;
}

.model-search {
  width: 100%;
  margin: 0.15rem 0 var(--space-1);
  padding: 0.4rem var(--space-2);
  font: inherit;
  font-size: 0.8rem;
  color: var(--text-primary);
  background: var(--surface-panel);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
}

.model-search:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -1px;
}

.model-list {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  max-height: 17rem;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.model-keyless-toggle {
  align-self: flex-start;
  margin: 0.1rem 0 0;
  padding: 0.35rem var(--space-2);
  font: inherit;
  font-size: 0.75rem;
  color: var(--text-secondary);
  text-align: left;
  background: transparent;
  border: 0;
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.model-keyless-toggle:hover {
  color: var(--text-primary);
  background: var(--surface-hover);
}

.model-keyless-toggle:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -1px;
}

.model-group + .model-group {
  margin-top: 0.15rem;
}

.model-group-label {
  position: sticky;
  top: 0;
  display: flex;
  align-items: center;
  gap: 0.4rem;
  margin: 0;
  padding: 0.35rem var(--space-2) 0.2rem;
  font-size: 0.68rem;
  font-weight: 650;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  color: var(--text-tertiary, var(--text-secondary));
  background: var(--surface-panel);
}

.model-key-warn {
  font-size: 0.62rem;
  font-weight: 600;
  letter-spacing: 0;
  text-transform: none;
  color: var(--warning);
}

.model-choice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  width: 100%;
  padding: 0.4rem var(--space-2);
  font: inherit;
  font-size: 0.8rem;
  color: var(--text-primary);
  text-align: left;
  background: transparent;
  border: 0;
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.model-choice:hover {
  background: var(--surface-hover);
}

.model-choice:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--focus-ring);
}

.model-choice.is-current {
  background: var(--surface-highlight);
}

.model-choice:disabled {
  cursor: default;
  opacity: 0.6;
}

.model-choice-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-check {
  flex: none;
  font-weight: 700;
  color: var(--accent-text);
}

.model-error {
  margin: 0;
  padding: 0.3rem var(--space-2);
  font-size: 0.75rem;
  line-height: 1.4;
  color: var(--danger);
}

.model-retry {
  margin-left: 0.35rem;
  padding: 0;
  font: inherit;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--accent-text);
  text-decoration: underline;
  background: transparent;
  border: 0;
  cursor: pointer;
}

.menu-empty {
  margin: 0;
  padding: 0.35rem var(--space-2);
  font-size: 0.78rem;
  color: var(--text-secondary);
}

.menu-divider {
  height: 1px;
  margin: var(--space-1) 0.4rem;
  background: var(--border-subtle);
}

.menu-action {
  padding: 0.45rem var(--space-2);
  font: inherit;
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--accent-text);
  text-align: left;
  background: transparent;
  border: none;
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.menu-action:hover {
  background: var(--surface-hover);
}

.menu-action:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -1px;
}

@media (prefers-reduced-motion: reduce) {
  .composer-surface {
    transition: none;
  }
}

@media (max-width: 620px) {
  .composer {
    padding: 0 var(--space-3) var(--space-3);
  }

  .chip-caption {
    display: none;
  }

  .mention-picker {
    max-height: min(16rem, 46vh);
  }
}
</style>
