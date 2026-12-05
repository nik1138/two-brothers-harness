<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { NButton, NCheckbox } from 'naive-ui'

import { ApiError, getMetrics } from '../../api'
import {
  ACCEPTANCE_UNSUPPORTED_REASON,
  acceptanceFormOf,
  acceptanceInputsDirty,
  effectiveAcceptanceCommandText,
} from '../../acceptanceSettings'
import type {
  AcceptanceErrors,
  AcceptanceInputs,
  AcceptanceState,
} from '../../acceptanceSettings'
import {
  COMPACTION_FIELDS,
  COMPACTION_UNSUPPORTED_REASON,
  COMPACTION_ZERO_HELP,
  compactionInputsDirty,
  effectiveCompactionText,
} from '../../compactionSettings'
import type {
  CompactionFieldKey,
  CompactionInputs,
  CompactionState,
} from '../../compactionSettings'
import {
  METRICS_UNSUPPORTED_REASON,
  counterRows,
  formatSince,
  formatUptime,
  gaugeRows,
  normalizeMetricsSnapshot,
} from '../../metricsView'
import type { MetricsSnapshot } from '../../types'
import { errorText } from '../../errorText'

/**
 * Advanced settings. The conversation preference here is device-local (a
 * persisted web pref, not a server setting): prompt audits are developer
 * annotations, so they are off by default and the transcript stays clean.
 *
 * The Auto-compaction card edits the server's persisted run-level context
 * budgets (the `compaction` section of `sessions/settings.json`). The inputs
 * are plain labelled number fields; each shows the value a run would actually
 * use and where it comes from, so a serve CLI flag/env pin is never hidden.
 * Saving rides the dialog's one Save action with the other server settings;
 * invalid values are inline `role="alert"` errors and block the save.
 */
const props = withDefaults(
  defineProps<{
    showPromptAudits?: boolean
    /** Server compaction state; null while the settings request is in flight. */
    compaction?: CompactionState | null
    /** Editable input text, one per budget; null while loading. */
    compactionInputs?: CompactionInputs | null
    /** Inline validation errors, one per budget. */
    compactionErrors?: Partial<Record<CompactionFieldKey, string>>
    /** Server acceptance state; null while the settings request is in flight. */
    acceptance?: AcceptanceState | null
    acceptanceInputs?: AcceptanceInputs | null
    acceptanceErrors?: AcceptanceErrors
  }>(),
  {
    showPromptAudits: false,
    compaction: null,
    compactionInputs: null,
    compactionErrors: () => ({}),
    acceptance: null,
    acceptanceInputs: null,
    acceptanceErrors: () => ({}),
  },
)

const emit = defineEmits<{
  'update:show-prompt-audits': [boolean]
  'update:compaction-input': [CompactionFieldKey, string]
  'update:acceptance-command': [string]
  'update:acceptance-timeout': [string]
  'update:acceptance-required': [boolean]
  'reset-acceptance': []
}>()

const dirty = computed(
  () =>
    props.compaction !== null &&
    props.compactionInputs !== null &&
    props.compaction.supported &&
    compactionInputsDirty(props.compactionInputs, props.compaction),
)

const acceptanceDirty = computed(
  () =>
    props.acceptance !== null &&
    props.acceptanceInputs !== null &&
    props.acceptance.supported &&
    acceptanceInputsDirty(props.acceptanceInputs, props.acceptance),
)
const acceptanceForm = computed(() =>
  props.acceptanceInputs !== null ? acceptanceFormOf(props.acceptanceInputs) : null,
)
const acceptanceMissingCommand = computed(
  () =>
    acceptanceForm.value?.required === true &&
    acceptanceForm.value.command === null &&
    acceptanceForm.value.errors.command === undefined,
)

function onAcceptanceCommand(event: Event) {
  const target = event.target as HTMLTextAreaElement | null
  emit('update:acceptance-command', target?.value ?? '')
}

function onAcceptanceTimeout(event: Event) {
  const target = event.target as HTMLInputElement | null
  emit('update:acceptance-timeout', target?.value ?? '')
}

function inputValue(key: CompactionFieldKey): string {
  if (props.compactionInputs !== null) return props.compactionInputs[key] ?? ''
  return props.compaction !== null ? String(props.compaction.values[key]) : '0'
}

function onInput(key: CompactionFieldKey, event: Event) {
  const target = event.target as HTMLInputElement | null
  emit('update:compaction-input', key, target?.value ?? '')
}

const metrics = ref<MetricsSnapshot | null>(null)
const metricsLoading = ref(false)
const metricsError = ref<string | null>(null)
const metricsUnsupported = ref(false)

async function loadMetrics() {
  metricsLoading.value = true
  metricsError.value = null
  metricsUnsupported.value = false
  try {
    const snapshot = normalizeMetricsSnapshot(await getMetrics())
    if (snapshot === null) {
      metrics.value = null
      metricsError.value = 'The backend returned an invalid metrics snapshot.'
      return
    }
    metrics.value = snapshot
  } catch (e) {
    metrics.value = null
    if (e instanceof ApiError && e.status === 404) {
      metricsUnsupported.value = true
      return
    }
    metricsError.value = errorText(e)
  } finally {
    metricsLoading.value = false
  }
}

onMounted(() => {
  void loadMetrics()
})
</script>

<template>
  <div class="advanced-section">
    <section class="advanced-card">
      <h3>Conversation</h3>
      <n-checkbox
        :checked="props.showPromptAudits"
        @update:checked="emit('update:show-prompt-audits', $event)"
      >
        Show prompt audits in the conversation
      </n-checkbox>
      <p class="advanced-helper">
        Adds one annotation per model call to the transcript; off by default.
      </p>
    </section>

    <section class="advanced-card" aria-labelledby="advanced-compaction-heading">
      <h3 id="advanced-compaction-heading">Auto-compaction</h3>
      <p class="advanced-helper">
        Context budgets for server runs, stored in <code>sessions/settings.json</code> under the
        sessions directory. They shape proactive compaction of long conversations; leaving every
        budget at 0 keeps compaction off.
      </p>
      <p v-if="props.compaction === null" class="compaction-note" role="status">
        Loading saved context budgets…
      </p>
      <p
        v-else-if="!props.compaction.supported"
        class="compaction-note"
        role="status"
      >
        {{ COMPACTION_UNSUPPORTED_REASON }}
      </p>
      <template v-else>
        <div class="compaction-grid">
          <div v-for="field in COMPACTION_FIELDS" :key="field.key" class="compaction-field">
            <label :for="`compaction-${field.key}`">{{ field.label }}</label>
            <input
              :id="`compaction-${field.key}`"
              type="number"
              min="0"
              step="1"
              inputmode="numeric"
              :value="inputValue(field.key)"
              :aria-invalid="props.compactionErrors[field.key] ? 'true' : undefined"
              :aria-describedby="`compaction-${field.key}-effective`"
              @input="onInput(field.key, $event)"
            />
            <p
              :id="`compaction-${field.key}-effective`"
              class="compaction-effective"
              :class="{ pinned: props.compaction.fields[field.key].source === 'flag' }"
            >
              {{ effectiveCompactionText(props.compaction.fields[field.key]) }}
            </p>
            <p class="compaction-help">{{ field.help }}</p>
            <p
              v-if="props.compactionErrors[field.key]"
              class="compaction-error"
              role="alert"
            >
              {{ props.compactionErrors[field.key] }}
            </p>
          </div>
        </div>
        <p class="advanced-helper">{{ COMPACTION_ZERO_HELP }}</p>
        <p v-if="dirty" class="compaction-dirty" role="status">
          Unsaved auto-compaction changes — Save applies them.
        </p>
        <p v-if="props.compaction.force" class="advanced-helper">
          The server runs with <code>--compact</code>: every run compacts once before it starts.
        </p>
      </template>
    </section>

    <section class="advanced-card" aria-labelledby="advanced-acceptance-heading">
      <h3 id="advanced-acceptance-heading">Executable acceptance</h3>
      <p class="advanced-helper">
        Verifies every delegated work deliverable before the Senior can accept it. The command is
        spawned directly as literal argv, never through a shell, and receives the task, criteria,
        delegation, deliverable and workspace path as JSON on stdin.
      </p>
      <p v-if="props.acceptance === null" class="acceptance-note" role="status">
        Loading saved acceptance settings…
      </p>
      <p v-else-if="!props.acceptance.supported" class="acceptance-note" role="status">
        {{ ACCEPTANCE_UNSUPPORTED_REASON }}
      </p>
      <template v-else>
        <div class="acceptance-field">
          <label for="acceptance-command">Verifier command (JSON argv)</label>
          <textarea
            id="acceptance-command"
            rows="3"
            spellcheck="false"
            :value="props.acceptanceInputs?.command ?? ''"
            :aria-invalid="props.acceptanceErrors.command ? 'true' : undefined"
            :aria-describedby="'acceptance-command-help'"
            :disabled="props.acceptance.pinned"
            placeholder='["node", "scripts/verify.mjs"]'
            @input="onAcceptanceCommand"
          />
          <p id="acceptance-command-help" class="acceptance-help">
            Leave blank to remove the saved command. Arguments are literal; do not put API keys or
            other secrets here. Read secrets from the verifier's environment instead.
          </p>
          <p v-if="props.acceptanceErrors.command" class="acceptance-error" role="alert">
            {{ props.acceptanceErrors.command }}
          </p>
        </div>

        <div class="acceptance-field acceptance-timeout">
          <label for="acceptance-timeout">Timeout (milliseconds)</label>
          <input
            id="acceptance-timeout"
            type="number"
            min="1"
            max="300000"
            step="1"
            inputmode="numeric"
            :value="props.acceptanceInputs?.timeoutMs ?? ''"
            :aria-invalid="props.acceptanceErrors.timeoutMs ? 'true' : undefined"
            aria-describedby="acceptance-timeout-help"
            :disabled="props.acceptance.pinned"
            @input="onAcceptanceTimeout"
          />
          <p id="acceptance-timeout-help" class="acceptance-help">
            Positive whole milliseconds, at most 300000 (5 minutes).
          </p>
          <p v-if="props.acceptanceErrors.timeoutMs" class="acceptance-error" role="alert">
            {{ props.acceptanceErrors.timeoutMs }}
          </p>
        </div>

        <n-checkbox
          :checked="props.acceptanceInputs?.required ?? false"
          :disabled="props.acceptance.pinned"
          @update:checked="emit('update:acceptance-required', $event)"
        >
          Require acceptance for every work run
        </n-checkbox>
        <p class="acceptance-help">
          Workspace-bound work already requires a passing report. This extends the fail-closed rule
          to work runs without a workspace; a missing or non-passing verifier withholds the decision.
        </p>
        <p v-if="acceptanceMissingCommand" class="acceptance-error" role="alert">
          No verifier command is configured for these settings. Required work runs will be
          unverified and end without a decision.
        </p>
        <p class="acceptance-effective">
          Effective command: <code>{{ effectiveAcceptanceCommandText(props.acceptance) }}</code>
        </p>
        <p v-if="props.acceptance.pinned" class="acceptance-pinned" role="status">
          Pinned by this server process's startup options. The displayed command, timeout and
          required flag are the effective overlay and are read-only. Remove the startup overlay and
          restart the server to edit the saved acceptance settings.
        </p>
        <div class="acceptance-actions">
          <n-button
            attr-type="button"
            size="small"
            :disabled="props.acceptance.pinned || !acceptanceDirty"
            @click="emit('reset-acceptance')"
          >
            Reset to displayed values
          </n-button>
          <span v-if="acceptanceDirty" class="acceptance-dirty" role="status">
            Unsaved acceptance changes — Save applies them.
          </span>
        </div>
      </template>
    </section>

    <section class="advanced-card" aria-labelledby="advanced-telemetry-heading">
      <div class="telemetry-head">
        <h3 id="advanced-telemetry-heading">Telemetry</h3>
        <n-button
          attr-type="button"
          size="small"
          :loading="metricsLoading"
          :disabled="metricsLoading"
          @click="loadMetrics"
        >
          Refresh
        </n-button>
      </div>
      <p class="advanced-helper">
        Read-only process metrics from <code>GET /api/metrics</code>. Nothing is written and no
        settings are changed.
      </p>
      <p v-if="metricsLoading && metrics === null" class="telemetry-note" role="status">
        Loading telemetry…
      </p>
      <p v-else-if="metricsUnsupported" class="telemetry-note" role="status">
        {{ METRICS_UNSUPPORTED_REASON }}
      </p>
      <p v-else-if="metricsError" class="telemetry-error" role="alert">{{ metricsError }}</p>
      <template v-else-if="metrics !== null">
        <dl class="telemetry-meta">
          <div class="telemetry-meta-row">
            <dt>Uptime</dt>
            <dd>{{ formatUptime(metrics.uptime_seconds) }}</dd>
          </div>
          <div class="telemetry-meta-row">
            <dt>Since</dt>
            <dd><code>{{ formatSince(metrics.since) }}</code></dd>
          </div>
        </dl>
        <div class="telemetry-groups">
          <div class="telemetry-group">
            <h4 class="telemetry-group-title">Counters</h4>
            <dl class="telemetry-list">
              <div v-for="row in counterRows(metrics)" :key="row.key" class="telemetry-row">
                <dt>{{ row.label }}</dt>
                <dd>{{ row.value }}</dd>
              </div>
            </dl>
          </div>
          <div class="telemetry-group">
            <h4 class="telemetry-group-title">Gauges</h4>
            <dl class="telemetry-list">
              <div v-for="row in gaugeRows(metrics)" :key="row.key" class="telemetry-row">
                <dt>{{ row.label }}</dt>
                <dd>{{ row.value }}</dd>
              </div>
            </dl>
          </div>
        </div>
      </template>
    </section>

    <section class="advanced-card">
      <h3>Development transport</h3>
      <p>
        Runs normally use the providers saved on the Models &amp; roles and Providers sections.
        The backend also accepts a <code>mock</code> provider override for offline and hermetic
        tests. It is chosen per run in the composer's development path, is never stored as a
        setting, and is deliberately not offered here as a normal configuration choice.
      </p>
    </section>

    <section class="advanced-card">
      <h3>Environment pins</h3>
      <p>
        A <code>TWO_BROTHERS_*</code> environment variable <strong>pins</strong> its field: the
        environment value wins, and a value saved here for a pinned field is ignored. Pinned values
        are never written to disk. Recognized settings variables include:
      </p>
      <ul class="advanced-env-list">
        <li><code>TWO_BROTHERS_PROVIDER</code></li>
        <li><code>TWO_BROTHERS_BASE_URL</code>, <code>TWO_BROTHERS_API_KEY</code></li>
        <li><code>TWO_BROTHERS_SENIOR_MODEL</code>, <code>TWO_BROTHERS_JUNIOR_MODEL</code></li>
        <li>
          <code>TWO_BROTHERS_SENIOR_BASE_URL</code>, <code>TWO_BROTHERS_SENIOR_API_KEY</code>,
          <code>TWO_BROTHERS_JUNIOR_BASE_URL</code>, <code>TWO_BROTHERS_JUNIOR_API_KEY</code>
        </li>
        <li>
          <code>TWO_BROTHERS_COMPACT_THRESHOLD</code>,
          <code>TWO_BROTHERS_COMPACT_THRESHOLD_TOKENS</code>,
          <code>TWO_BROTHERS_COMPACT_KEEP_RECENT</code>,
          <code>TWO_BROTHERS_CONTEXT_WINDOW</code>
        </li>
        <li>
          <code>TWO_BROTHERS_ACCEPT_COMMAND</code>,
          <code>TWO_BROTHERS_ACCEPT_TIMEOUT_MS</code>,
          <code>TWO_BROTHERS_ACCEPT_REQUIRED</code>
        </li>
      </ul>
      <p>
        The backend reports the effective auto-compaction values above and marks a pinned
        acceptance overlay in its card; other pinned fields are not marked individually. Unset the
        variable and restart the server to edit that field again.
      </p>
    </section>

    <section class="advanced-card">
      <h3>Stored settings</h3>
      <p>
        Role settings, provider presets, the shared plugin selection, the approval mode, the context
        budgets and the acceptance command are stored in <code>sessions/settings.json</code> under
        the server's sessions directory. API keys are encrypted at rest and are never sent back to this app;
        typing a new key replaces the stored one only when settings are saved.
      </p>
    </section>
  </div>
</template>

<style scoped>
.advanced-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.advanced-card {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 12px 14px;
}

.advanced-card h3 {
  margin: 0 0 6px;
  font-size: 0.85rem;
  font-weight: 600;
}

.advanced-card p {
  margin: 0;
  font-size: 0.78rem;
  line-height: 1.55;
  color: var(--text-secondary);
}

/* Helper copy directly under the conversation toggle. */
.advanced-card .advanced-helper {
  margin-top: 6px;
}

.advanced-card p + p {
  margin-top: 8px;
}

.advanced-card strong {
  color: var(--text-primary);
  font-weight: 600;
}

/* Auto-compaction: one labelled number field per budget. */
.compaction-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px;
  margin-top: 10px;
}

.compaction-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.compaction-field label {
  font-size: 0.76rem;
  font-weight: 600;
  color: var(--text-primary);
}

.compaction-field input {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  padding: 5px 8px;
  background: var(--surface-canvas);
  color: var(--text-primary);
  font: inherit;
  font-size: 0.78rem;
}

.compaction-field input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.compaction-field input[aria-invalid='true'] {
  border-color: var(--danger);
}

.compaction-effective,
.compaction-help {
  font-size: 0.7rem;
  line-height: 1.4;
  color: var(--text-secondary);
}

.compaction-effective.pinned {
  color: var(--text-primary);
  font-weight: 600;
}

.compaction-error {
  font-size: 0.72rem;
  line-height: 1.4;
  color: var(--danger);
}

.compaction-note {
  margin-top: 8px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 8px 10px;
  color: var(--text-primary);
}

.compaction-dirty {
  margin-top: 8px;
  font-size: 0.72rem;
  color: var(--text-primary);
}

.acceptance-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 10px;
}

.acceptance-field label {
  font-size: 0.76rem;
  font-weight: 600;
  color: var(--text-primary);
}

.acceptance-field textarea,
.acceptance-field input {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  padding: 6px 8px;
  background: var(--surface-canvas);
  color: var(--text-primary);
  font: inherit;
  font-size: 0.78rem;
}

.acceptance-field textarea {
  resize: vertical;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
}

.acceptance-timeout input {
  max-width: 180px;
}

.acceptance-field textarea:focus-visible,
.acceptance-field input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.acceptance-field textarea[aria-invalid='true'],
.acceptance-field input[aria-invalid='true'] {
  border-color: var(--danger);
}

.acceptance-help,
.acceptance-effective,
.acceptance-pinned,
.acceptance-dirty {
  font-size: 0.72rem;
  line-height: 1.45;
  color: var(--text-secondary);
}

.acceptance-help {
  margin: 0;
}

.acceptance-effective,
.acceptance-pinned {
  margin: 8px 0 0;
}

.acceptance-pinned,
.acceptance-dirty {
  color: var(--text-primary);
}

.acceptance-error,
.acceptance-note {
  margin: 8px 0 0;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 8px 10px;
  font-size: 0.74rem;
  line-height: 1.45;
}

.acceptance-error {
  border-color: var(--danger);
  color: var(--danger);
}

.acceptance-note {
  color: var(--text-primary);
}

.acceptance-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}

code {
  border: 1px solid var(--border-subtle);
  border-radius: 5px;
  padding: 0 4px;
  background: var(--surface-canvas);
  color: var(--text-primary);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 0.72rem;
  overflow-wrap: anywhere;
}

.advanced-env-list {
  margin: 8px 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  color: var(--text-secondary);
  font-size: 0.76rem;
}

.advanced-env-list li {
  line-height: 1.5;
}

.telemetry-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 6px;
}

.telemetry-head h3 {
  margin: 0;
}

.telemetry-note,
.telemetry-error {
  margin: 8px 0 0;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 8px 10px;
  font-size: 0.74rem;
  line-height: 1.45;
}

.telemetry-note {
  color: var(--text-primary);
}

.telemetry-error {
  border-color: var(--danger);
  color: var(--danger);
  overflow-wrap: anywhere;
}

.telemetry-meta {
  margin: 10px 0 0;
  display: grid;
  gap: 4px;
}

.telemetry-meta-row,
.telemetry-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}

.telemetry-meta-row dt,
.telemetry-row dt {
  font-size: 0.74rem;
  color: var(--text-secondary);
}

.telemetry-meta-row dd,
.telemetry-row dd {
  margin: 0;
  font-size: 0.74rem;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.telemetry-groups {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
  margin-top: 12px;
}

.telemetry-group-title {
  margin: 0 0 6px;
  font-size: 0.76rem;
  font-weight: 600;
  color: var(--text-primary);
}

.telemetry-list {
  margin: 0;
  display: grid;
  gap: 4px;
}
</style>
