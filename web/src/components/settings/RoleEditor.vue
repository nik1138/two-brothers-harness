<script setup lang="ts">
import { computed, ref } from 'vue'
import { NButton, NForm, NFormItem, NInput, NSelect } from 'naive-ui'
import { effortLabel } from '../../modelEfforts'
import { presetModelsFor, roleModelSelectOptions } from '../../rolePresetSync'
import type { ProviderPreset } from '../../types'
import AppDialog from '../AppDialog.vue'

interface RoleForm {
  provider: string
  model: string
  base_url: string
  api_key: string
  clearApiKey: boolean
  providerRef: string
  effort: string
}

const props = defineProps<{
  role: 'senior' | 'junior' | 'subagent'
  form: RoleForm
  keySet: boolean
  connectionOptions: { label: string; value: string }[]
  /** Provider presets; the selected one supplies the searchable model list. */
  providers: ProviderPreset[]
  /** Model-declared levels (`GET /api/model-efforts`); empty = no control. */
  effortOptions: string[]
  effortLoading?: boolean
  effortError?: string
}>()

const emit = defineEmits<{ 'update:form': [Partial<RoleForm>] }>()
const pendingClear = ref(false)

const label = computed(() =>
  props.role === 'senior' ? 'Senior' : props.role === 'junior' ? 'Junior' : 'Subagent',
)
const clearDescription = computed(() =>
  props.role === 'subagent'
    ? "Removes only Subagent's stored manual key. A selected provider preset may still supply credentials; the helper route has no environment pair."
    : `Removes only ${label.value}'s stored manual key. A selected provider preset, the shared TWO_BROTHERS_BASE_URL/TWO_BROTHERS_API_KEY pair, or this role's environment pin may still supply credentials.`,
)
const description = computed(() =>
  props.role === 'senior'
    ? 'Arbitrates the exchange and makes the final decision.'
    : props.role === 'junior'
      ? 'Explores, implements, and reports back to the Senior.'
      : 'Isolated helper spawned by the Senior; it can request approved workspace changes. The role picks its persona, not a model: with no route model here the helper always inherits the current Junior model; a configured route model or a per-call override wins.',
)
const presetActive = computed(() => Boolean(props.form.providerRef))
/** Models declared by the selected preset; null = Manual/unknown ref. */
const presetModels = computed(() => presetModelsFor(props.providers, props.form.providerRef))
/**
 * Searchable selector when the preset declares models; free text for Manual
 * connections and for presets that have not fetched a list yet. The current
 * value always survives as an explicit "(custom)" option, never rewritten.
 */
const modelSelectOptions = computed(() =>
  roleModelSelectOptions(presetModels.value ?? [], props.form.model).map((option) => ({
    label: option.label,
    value: option.value,
  })),
)
const useModelSelect = computed(
  () => presetModels.value !== null && presetModels.value.length > 0,
)
const showEffort = computed(
  () => props.effortOptions.length > 0 || props.form.effort !== '' || props.effortLoading === true,
)
const effortSelectOptions = computed(() => {
  const options = [
    { label: 'Default', value: '' },
    ...props.effortOptions.map((level) => ({ label: effortLabel(level), value: level })),
  ]
  const current = props.form.effort
  if (current !== '' && !props.effortOptions.includes(current)) {
    options.push({ label: `${effortLabel(current)} (saved, not reported)`, value: current })
  }
  return options
})

function patch(change: Partial<RoleForm>) {
  emit('update:form', change)
}

function onConnection(value: unknown) {
  patch({ providerRef: typeof value === 'string' ? value : '' })
}

function onModel(value: string) {
  patch({ model: value })
}

function onBaseUrl(value: string) {
  patch({ base_url: value })
}

function onApiKey(value: string) {
  patch({ api_key: value, clearApiKey: false })
}

function requestClearKey() {
  if (!props.keySet || presetActive.value || props.form.clearApiKey) return
  pendingClear.value = true
}

function cancelClearKey() {
  pendingClear.value = false
}

function confirmClearKey() {
  patch({ api_key: '', clearApiKey: true })
  pendingClear.value = false
}

function undoClearKey() {
  patch({ clearApiKey: false })
}

function onEffort(value: string) {
  patch({ effort: value })
}
</script>

<template>
  <section class="role-card" :class="`role-card--${role}`" :aria-label="`${label} connection`">
    <header class="role-card-head">
      <span class="role-dot" aria-hidden="true"></span>
      <div class="role-card-copy">
        <h3>{{ label }}</h3>
        <p>{{ description }}</p>
      </div>
      <span v-if="presetActive" class="role-chip">preset</span>
    </header>

    <n-form label-placement="top" :show-require-mark="false">
      <n-form-item label="Connection">
        <n-select
          :value="form.providerRef"
          :options="connectionOptions"
          :consistent-menu-width="false"
          @update:value="onConnection"
        />
      </n-form-item>
      <n-form-item label="Model">
        <n-select
          v-if="useModelSelect"
          :value="form.model"
          :options="modelSelectOptions"
          filterable
          tag
          :consistent-menu-width="false"
          placeholder="Search or type a model id"
          @update:value="onModel"
        />
        <n-input
          v-else
          :value="form.model"
          placeholder="e.g. spark-x2.6-4b@q4_k_m"
          @update:value="onModel"
        />
        <template #feedback>
          <span v-if="presetModels !== null && presetModels.length === 0">
            This preset declares no models yet — fetch its model list in Providers.
          </span>
          <span v-else-if="useModelSelect">
            Models declared by the selected preset; type any id to use a custom model.
          </span>
        </template>
      </n-form-item>
      <n-form-item v-if="showEffort" label="Effort">
        <n-select
          :value="form.effort"
          :options="effortSelectOptions"
          :loading="effortLoading === true"
          :consistent-menu-width="false"
          @update:value="onEffort"
        />
        <template #feedback>
          <span v-if="effortError">{{ effortError }}</span>
          <span v-else-if="effortLoading">Loading model-reported levels…</span>
          <span v-else-if="effortOptions.length === 0">
            This model reports no selectable effort levels; Default sends no reasoning control.
          </span>
          <span v-else>Levels reported by the selected model.</span>
        </template>
      </n-form-item>
      <n-form-item label="Base URL">
        <n-input
          :value="form.base_url"
          placeholder="http://127.0.0.1:1234/v1"
          :disabled="presetActive"
          @update:value="onBaseUrl"
        />
        <template #feedback>
          <span v-if="presetActive">Supplied by the selected provider preset.</span>
        </template>
      </n-form-item>
      <n-form-item label="API key">
        <n-input
          :value="form.api_key"
          type="password"
          show-password-on="click"
          autocomplete="off"
          :placeholder="keySet ? 'set — type a new value to replace' : 'not set'"
          :disabled="presetActive"
          @update:value="onApiKey"
        />
        <div v-if="keySet && !presetActive && !form.clearApiKey" class="role-key-actions">
          <n-button
            attr-type="button"
            size="tiny"
            quaternary
            type="error"
            :aria-label="`Clear saved ${label} API key`"
            @click="requestClearKey"
          >
            Clear saved key
          </n-button>
        </div>
        <p v-if="form.clearApiKey" class="role-key-pending" role="status">
          Clearance pending — Save settings to remove this role's stored key.
          <button type="button" class="role-key-undo" @click="undoClearKey">Undo</button>
        </p>
        <template #feedback>
          <span v-if="presetActive">
            Supplied by the selected provider preset; clear that key in Providers.
          </span>
          <span v-else-if="keySet && !form.clearApiKey">
            A key is stored on the backend; it is never sent back to this app. Blank input leaves it
            unchanged.
          </span>
        </template>
      </n-form-item>
    </n-form>
  </section>

  <AppDialog
    :show="pendingClear"
    size="sm"
    :title="`Clear ${label} API key?`"
    :description="clearDescription"
    initial-focus=".role-key-clear-cancel"
    @close="cancelClearKey"
  >
    <p class="role-key-confirm-copy">
      The key is removed only when you save Settings. It is never displayed by this app.
    </p>
    <template #footer>
      <n-button
        class="role-key-clear-cancel"
        attr-type="button"
        @click="cancelClearKey"
      >
        Cancel
      </n-button>
      <n-button attr-type="button" type="error" @click="confirmClearKey">
        Clear saved key
      </n-button>
    </template>
  </AppDialog>
</template>

<style scoped>
.role-card {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 14px 16px 0;
  background: var(--surface-panel);
}

.role-card-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-bottom: 12px;
}

.role-dot {
  flex: none;
  width: 8px;
  height: 8px;
  margin-top: 7px;
  border-radius: 50%;
  background: var(--senior-fill);
}

.role-card--junior .role-dot {
  background: var(--junior-fill);
}

.role-card--subagent .role-dot {
  background: var(--accent);
}

.role-card-copy {
  min-width: 0;
}

.role-card-copy h3 {
  margin: 0;
  font-size: 0.9rem;
  font-weight: 600;
}

.role-card-copy p {
  margin: 2px 0 0;
  font-size: 0.75rem;
  line-height: 1.4;
  color: var(--text-secondary);
}

.role-chip {
  flex: none;
  margin-left: auto;
  border: 1px solid var(--border-subtle);
  border-radius: 999px;
  padding: 1px 8px;
  font-size: 0.7rem;
  color: var(--text-secondary);
  background: var(--surface-canvas);
}

:deep(.n-form-item) {
  margin-bottom: 6px;
}

:deep(.n-form-item-feedback-wrapper) {
  min-height: 1.1rem;
}

:deep(.n-form-item-feedback) {
  font-size: 0.72rem;
  color: var(--text-secondary);
}

.role-key-actions {
  margin-top: 4px;
}

.role-key-pending {
  margin: 6px 0 0;
  font-size: 0.72rem;
  line-height: 1.45;
  color: var(--text-primary);
}

.role-key-undo {
  border: 0;
  padding: 0;
  margin-left: 4px;
  background: transparent;
  color: var(--accent);
  font: inherit;
  text-decoration: underline;
  cursor: pointer;
}

.role-key-undo:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.role-key-confirm-copy {
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.5;
  color: var(--text-secondary);
}
</style>
