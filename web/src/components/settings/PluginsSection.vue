<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ApiError } from '../../api'
import type { PluginDescriptor, PluginLoadError, PluginsView } from '../../api'
import { reloadPlugins, updatePluginOptions } from '../../api'
import type { PluginOptionField } from '../../pluginOptions'
import { buildOptions, fieldsFromSchema, initialDraft } from '../../pluginOptions'
import { bundleDescriptors, codeDescriptors, missingSelection } from '../../pluginSelection'

const props = defineProps<{
  plugins: string[]
  /** Selection as last loaded/saved; `plugins` may carry unsaved enable edits. */
  savedPlugins: string[]
  errors: PluginLoadError[]
  /** Full `GET /api/plugins` descriptors (additive fields tolerated as absent). */
  descriptors: PluginDescriptor[]
  /** Absolute plugin directory reported by the backend; "unknown" when absent. */
  directory?: string
  /** Top-level load-time notes. */
  diagnostics: string[]
}>()

const emit = defineEmits<{
  'update:plugins': [string[]]
  /** Fired after a successful options apply, with the effective values. */
  'options-updated': [name: string, options: Record<string, unknown>]
  /** Fired after a successful reload with the fresh plugin payload. */
  'plugins-refreshed': [view: PluginsView]
}>()

const codePlugins = computed(() => codeDescriptors(props.descriptors))
const bundles = computed(() => bundleDescriptors(props.descriptors))
const missing = computed(() => missingSelection(props.plugins, props.descriptors))
const directoryLabel = computed(() => {
  const value = typeof props.directory === 'string' ? props.directory.trim() : ''
  return value || 'unknown'
})

const selectedCode = computed(() => new Set(props.plugins))
const savedCode = computed(() => new Set(props.savedPlugins))

function isEnabled(name: string): boolean {
  return selectedCode.value.has(name)
}

function isSavedEnabled(name: string): boolean {
  return savedCode.value.has(name)
}

function onToggle(name: string, checked: boolean) {
  const next = props.plugins.slice()
  const index = next.indexOf(name)
  if (checked && index < 0) next.push(name)
  if (!checked && index >= 0) next.splice(index, 1)
  emit('update:plugins', next)
}

// -- reload --------------------------------------------------------------------

const reloading = ref(false)
const reloadStatus = ref<{ kind: 'ok' | 'error'; text: string } | null>(null)

async function onReload() {
  if (reloading.value) return
  reloading.value = true
  reloadStatus.value = null
  try {
    const view = await reloadPlugins()
    emit('plugins-refreshed', view)
    const codeCount = view.plugins.filter((p) => p.kind !== 'bundle').length
    const bundleCount = view.plugins.filter((p) => p.kind === 'bundle').length
    const errorCount = view.errors.length
    reloadStatus.value = {
      kind: 'ok',
      text: `Reloaded: ${codeCount} code plugin${codeCount === 1 ? '' : 's'}, ${bundleCount} bundle${bundleCount === 1 ? '' : 's'}, ${errorCount} load error${errorCount === 1 ? '' : 's'}.`,
    }
  } catch (e) {
    reloadStatus.value = {
      kind: 'error',
      text: e instanceof Error ? e.message : String(e),
    }
  } finally {
    reloading.value = false
  }
}

// -- per-plugin options editors ------------------------------------------------

interface EditorState {
  saving: boolean
  /** Bounded inline error (400 schema rejection / local validation). */
  error: string | null
}

const drafts = reactive<Record<string, Record<string, string | boolean>>>({})
const editorState = reactive<Record<string, EditorState>>({})
/** 404/409 style failures: shown in the error-list area, like load errors. */
const applyErrors = ref<PluginLoadError[]>([])

function fieldsFor(descriptor: PluginDescriptor): PluginOptionField[] {
  return fieldsFromSchema(descriptor.configSchema ?? null)
}

function stateFor(name: string): EditorState {
  if (!editorState[name]) editorState[name] = { saving: false, error: null }
  return editorState[name]
}

// Pre-populate drafts for every code plugin (enabled or not) so options can be
// configured before enabling. Keep existing keystrokes; adopt newly reported
// values for untouched/empty fields.
watch(
  codePlugins,
  (list) => {
    for (const descriptor of list) {
      const fields = fieldsFor(descriptor)
      if (fields.length === 0) continue
      const existing = drafts[descriptor.name]
      const fresh = initialDraft(fields, descriptor.options ?? {})
      if (!existing) {
        drafts[descriptor.name] = fresh
        continue
      }
      for (const field of fields) {
        if (existing[field.key] === undefined || existing[field.key] === '') {
          existing[field.key] = fresh[field.key]
        }
      }
    }
  },
  { immediate: true, deep: true },
)

interface ToolScopeLine {
  scope: string
  line: string
}

function toolScopeLines(descriptor: PluginDescriptor): ToolScopeLine[] {
  const scopes = descriptor.toolsByScope
  if (!scopes) return []
  const lines: ToolScopeLine[] = []
  for (const scope of ['shared', 'senior', 'junior'] as const) {
    const tools = scopes[scope]
    if (Array.isArray(tools) && tools.length > 0) {
      lines.push({ scope, line: `${scope}: ${tools.join(', ')}` })
    }
  }
  return lines
}

function formatSurfaces(descriptor: PluginDescriptor): string {
  const surfaces = descriptor.surfaces
  const commands = surfaces?.commands === true
  const skills = surfaces?.skills === true
  if (commands && skills) return 'provides commands and skills'
  if (commands) return 'provides commands'
  if (skills) return 'provides skills'
  return 'provides no command/skill surfaces'
}

function missingLine(names: string[]): string {
  if (names.length === 1) {
    return `Selected plugin ${names[0]} was not found in the plugin directory.`
  }
  return `Selected plugins ${names.join(', ')} were not found in the plugin directory.`
}

async function applyOptions(descriptor: PluginDescriptor) {
  const name = descriptor.name
  const fields = fieldsFor(descriptor)
  const state = stateFor(name)
  const built = buildOptions(fields, drafts[name] ?? {})
  if (!built.ok) {
    state.error = built.error
    return
  }
  state.error = null
  state.saving = true
  try {
    const result = await updatePluginOptions(name, built.options)
    drafts[name] = initialDraft(fields, result.options)
    applyErrors.value = applyErrors.value.filter((e) => e.plugin !== name)
    emit('options-updated', name, result.options)
  } catch (e) {
    if (e instanceof ApiError && e.status === 400) {
      state.error = e.message
    } else if (e instanceof ApiError) {
      applyErrors.value = [
        ...applyErrors.value.filter((entry) => entry.plugin !== name),
        { plugin: name, error: e.message },
      ]
    } else {
      state.error = e instanceof Error ? e.message : String(e)
    }
  } finally {
    state.saving = false
  }
}
</script>

<template>
  <div class="plugins-section">
    <p class="settings-lead">
      Plugins extend both brothers. Code plugins are opt-in; declarative bundles are always on. Enable
      changes apply with Save. Option changes apply immediately.
    </p>

    <div class="plugin-directory-row">
      <span class="plugin-directory-label">Plugin directory</span>
      <code class="plugin-directory-path">{{ directoryLabel }}</code>
      <button
        type="button"
        class="plugin-reload"
        :disabled="reloading"
        @click="onReload"
      >
        {{ reloading ? 'Reloading…' : 'Reload plugins' }}
      </button>
    </div>
    <p
      v-if="reloadStatus"
      class="plugin-reload-status"
      :class="reloadStatus.kind === 'error' ? 'plugin-reload-status-error' : 'plugin-reload-status-ok'"
      :role="reloadStatus.kind === 'error' ? 'alert' : 'status'"
    >
      {{ reloadStatus.text }}
    </p>

    <p v-if="missing.length" class="plugin-missing" role="status">
      {{ missingLine(missing) }}
    </p>

    <section class="plugin-code-section" aria-label="Code plugins">
      <div class="plugin-section-head">
        <h3 class="plugin-section-title">Code plugins</h3>
        <span class="plugin-section-count">
          {{ codePlugins.length }} plugin{{ codePlugins.length === 1 ? '' : 's' }}
        </span>
      </div>

      <p v-if="codePlugins.length === 0" class="plugin-empty">
        No code plugins found in <code>{{ directoryLabel }}</code>. Add a <code>.mts</code> file exporting
        <code>register(ctx)</code> to get started.
      </p>

      <div v-else class="plugin-editor-list">
        <article
          v-for="descriptor in codePlugins"
          :key="descriptor.name"
          class="plugin-card"
          :class="{ 'plugin-card-disabled': !isEnabled(descriptor.name) }"
          :data-plugin="descriptor.name"
          :data-enabled="isEnabled(descriptor.name) ? 'true' : 'false'"
        >
          <header class="plugin-card-head">
            <div class="plugin-card-heading">
              <h4 class="plugin-card-title">{{ descriptor.name }}</h4>
              <span class="plugin-kind">code</span>
              <span
                class="plugin-state"
                :class="isEnabled(descriptor.name) ? 'plugin-state-on' : 'plugin-state-off'"
              >
                {{ isEnabled(descriptor.name) ? 'enabled' : 'disabled' }}
              </span>
              <span v-if="descriptor.version" class="plugin-card-version">{{ descriptor.version }}</span>
            </div>
            <label class="plugin-enable-label">
              <input
                type="checkbox"
                class="plugin-enable"
                :checked="isEnabled(descriptor.name)"
                @change="onToggle(descriptor.name, ($event.target as HTMLInputElement).checked)"
              />
              <span>Enabled for both roles</span>
            </label>
          </header>

          <p v-if="descriptor.description" class="plugin-card-desc">{{ descriptor.description }}</p>

          <div class="plugin-tools" aria-label="Registered tools">
            <p
              v-for="scope in toolScopeLines(descriptor)"
              :key="scope.scope"
              class="plugin-tool-scope"
              :data-scope="scope.scope"
            >
              {{ scope.line }}
            </p>
            <p v-if="toolScopeLines(descriptor).length === 0" class="plugin-tool-scope plugin-tool-none">
              registers no tools
            </p>
          </div>

          <p v-if="(descriptor.hooks?.length ?? 0) > 0" class="plugin-hooks">
            hooks: {{ descriptor.hooks!.join(', ') }}
          </p>
          <p v-if="(descriptor.mcpServers?.length ?? 0) > 0" class="plugin-mcp">
            MCP servers: {{ descriptor.mcpServers!.join(', ') }}
          </p>

          <p v-if="!isSavedEnabled(descriptor.name)" class="plugin-no-options">
            {{
              isEnabled(descriptor.name)
                ? 'Save your enable change to load this plugin.'
                : 'Enable and Save this plugin to load its details and options.'
            }}
          </p>
          <p v-else-if="fieldsFor(descriptor).length === 0" class="plugin-no-options">
            This plugin declares no configurable options.
          </p>

          <div v-else class="plugin-options-form">
            <div v-for="field in fieldsFor(descriptor)" :key="field.key" class="plugin-field">
              <label class="plugin-field-label" :for="`plugin-opt-${descriptor.name}-${field.key}`">
                {{ field.label }}
                <span v-if="field.required" class="plugin-field-required">required</span>
              </label>
              <select
                v-if="field.kind === 'select'"
                :id="`plugin-opt-${descriptor.name}-${field.key}`"
                v-model="(drafts[descriptor.name][field.key] as string)"
                class="plugin-field-input"
              >
                <option value="">(not set)</option>
                <option v-for="choice in field.choices" :key="choice.key" :value="choice.key">
                  {{ choice.label }}
                </option>
              </select>
              <input
                v-else-if="field.kind === 'boolean'"
                :id="`plugin-opt-${descriptor.name}-${field.key}`"
                v-model="drafts[descriptor.name][field.key]"
                type="checkbox"
                class="plugin-field-check"
              />
              <textarea
                v-else-if="field.kind === 'json'"
                :id="`plugin-opt-${descriptor.name}-${field.key}`"
                v-model="(drafts[descriptor.name][field.key] as string)"
                class="plugin-field-input plugin-field-json"
                rows="3"
                spellcheck="false"
              ></textarea>
              <input
                v-else
                :id="`plugin-opt-${descriptor.name}-${field.key}`"
                v-model="(drafts[descriptor.name][field.key] as string)"
                class="plugin-field-input"
                :type="field.kind === 'string' ? 'text' : 'number'"
              />
              <p v-if="field.description" class="plugin-field-help">{{ field.description }}</p>
            </div>
            <p v-if="stateFor(descriptor.name).error" class="plugin-apply-error" role="alert">
              {{ stateFor(descriptor.name).error }}
            </p>
            <button
              type="button"
              class="plugin-apply-button"
              :disabled="stateFor(descriptor.name).saving"
              @click="applyOptions(descriptor)"
            >
              {{ stateFor(descriptor.name).saving ? 'Applying…' : 'Apply options' }}
            </button>
          </div>
        </article>
      </div>
    </section>

    <section v-if="bundles.length" class="bundle-list" aria-label="Always-on bundles">
      <div class="plugin-section-head">
        <h3 class="plugin-section-title">Always on</h3>
        <span class="plugin-section-count">
          {{ bundles.length }} bundle{{ bundles.length === 1 ? '' : 's' }}
        </span>
      </div>
      <p class="bundle-list-lead">Bundles cannot be disabled and take no options.</p>
      <div class="bundle-list-items">
        <article v-for="bundle in bundles" :key="bundle.name" class="bundle-list-item">
          <header class="plugin-card-head">
            <div class="plugin-card-heading">
              <h4 class="bundle-list-name">{{ bundle.name }}</h4>
              <span class="plugin-kind plugin-kind-bundle">bundle</span>
              <span v-if="bundle.version" class="plugin-card-version">{{ bundle.version }}</span>
            </div>
          </header>
          <p v-if="bundle.description" class="bundle-list-desc">{{ bundle.description }}</p>
          <p class="bundle-surfaces">{{ formatSurfaces(bundle) }}</p>
        </article>
      </div>
    </section>

    <section
      v-if="diagnostics.length > 0"
      class="plugin-diagnostics"
      aria-label="Plugin notes"
    >
      <h3 class="plugin-diagnostics-title">Plugin notes ({{ diagnostics.length }})</h3>
      <ul class="plugin-diagnostics-list">
        <li v-for="(note, index) in diagnostics" :key="`${index}-${note}`" class="plugin-diagnostic">
          {{ note }}
        </li>
      </ul>
    </section>

    <div v-if="applyErrors.length" class="plugin-errors" role="status">
      <p class="plugin-errors-title">
        {{ applyErrors.length }} plugin option{{ applyErrors.length === 1 ? '' : 's' }} could not be
        saved.
      </p>
      <details v-for="entry in applyErrors" :key="entry.plugin" class="plugin-error">
        <summary>{{ entry.plugin }}</summary>
        <p>{{ entry.error }}</p>
      </details>
    </div>

    <div v-if="errors.length" class="plugin-errors" role="status">
      <p class="plugin-errors-title">
        {{ errors.length }} plugin{{ errors.length === 1 ? '' : 's' }} failed to load. The rest keep
        working.
      </p>
      <details v-for="entry in errors" :key="entry.plugin" class="plugin-error">
        <summary>{{ entry.plugin }}</summary>
        <p>{{ entry.error }}</p>
      </details>
    </div>
  </div>
</template>

<style scoped>
.plugins-section {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.settings-lead {
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

.plugin-directory-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.plugin-directory-label {
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-primary);
}

.plugin-directory-path {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 0.74rem;
  color: var(--text-secondary);
  background: var(--surface-raised);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  padding: 2px 6px;
  overflow-wrap: anywhere;
}

.plugin-reload {
  margin-left: auto;
  font: inherit;
  font-size: 0.76rem;
  padding: 4px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
  color: var(--text-primary);
  cursor: pointer;
}

.plugin-reload:hover:not(:disabled) {
  background: var(--surface-hover);
}

.plugin-reload:disabled {
  opacity: 0.6;
  cursor: default;
}

.plugin-reload-status {
  margin: 0;
  font-size: 0.75rem;
  line-height: 1.5;
}

.plugin-reload-status-ok {
  color: var(--text-secondary);
}

.plugin-reload-status-error {
  color: var(--danger, var(--warning));
}

.plugin-missing {
  margin: 0;
  font-size: 0.76rem;
  line-height: 1.5;
  color: var(--warning);
}

.plugin-code-section,
.bundle-list,
.plugin-diagnostics {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.plugin-section-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.plugin-section-title,
.plugin-diagnostics-title {
  margin: 0;
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--text-primary);
}

.plugin-section-count {
  font-size: 0.72rem;
  color: var(--text-secondary);
}

.plugin-empty {
  margin: 0;
  font-size: 0.76rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

.plugin-empty code {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 0.72rem;
}

.plugin-editor-list,
.bundle-list-items {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.plugin-card,
.bundle-list-item {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  background: var(--surface-panel);
}

.plugin-card-disabled {
  opacity: 0.72;
}

.plugin-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.plugin-card-heading {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.plugin-card-title,
.bundle-list-name {
  margin: 0;
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--text-primary);
}

.plugin-kind {
  font-size: 0.68rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  padding: 1px 5px;
  background: var(--surface-raised);
}

.plugin-state {
  font-size: 0.68rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  border-radius: var(--radius-sm);
  padding: 1px 5px;
  border: 1px solid var(--border-subtle);
}

.plugin-state-on {
  color: var(--accent);
  border-color: var(--accent);
}

.plugin-state-off {
  color: var(--text-secondary);
  background: var(--surface-raised);
}

.plugin-card-version {
  font-size: 0.72rem;
  color: var(--text-secondary);
}

.plugin-enable-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 0.75rem;
  color: var(--text-secondary);
  cursor: pointer;
  white-space: nowrap;
}

.plugin-enable {
  width: 14px;
  height: 14px;
  margin: 0;
}

.plugin-card-desc,
.bundle-list-desc,
.bundle-surfaces,
.plugin-tools,
.plugin-hooks,
.plugin-mcp,
.plugin-no-options,
.bundle-list-lead {
  margin: 0;
  font-size: 0.76rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

.plugin-tools {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.plugin-tool-scope,
.plugin-hooks,
.plugin-mcp {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 0.72rem;
  margin: 0;
}

.plugin-tool-none,
.plugin-no-options {
  font-style: italic;
  font-family: inherit;
  font-size: 0.76rem;
}

.plugin-options-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 2px;
}

.plugin-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.plugin-field-label {
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--text-primary);
}

.plugin-field-required {
  font-weight: 400;
  font-size: 0.7rem;
  color: var(--text-secondary);
  margin-left: 6px;
}

.plugin-field-input {
  font: inherit;
  font-size: 0.8rem;
  padding: 6px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
  color: var(--text-primary);
}

.plugin-field-input:focus-visible,
.plugin-reload:focus-visible,
.plugin-apply-button:focus-visible,
.plugin-enable:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.plugin-field-json {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 0.75rem;
  resize: vertical;
}

.plugin-field-check {
  width: 14px;
  height: 14px;
  align-self: flex-start;
}

.plugin-field-help {
  margin: 0;
  font-size: 0.72rem;
  line-height: 1.5;
  color: var(--text-secondary);
}

.plugin-apply-error {
  margin: 0;
  font-size: 0.75rem;
  color: var(--danger, var(--warning));
}

.plugin-apply-button {
  align-self: flex-start;
  font: inherit;
  font-size: 0.78rem;
  padding: 5px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
  color: var(--text-primary);
  cursor: pointer;
}

.plugin-apply-button:hover:not(:disabled) {
  background: var(--surface-hover);
}

.plugin-apply-button:disabled {
  opacity: 0.6;
  cursor: default;
}

.plugin-diagnostics {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 10px 12px;
  background: var(--surface-raised);
}

.plugin-diagnostics-list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.plugin-diagnostic {
  font-size: 0.75rem;
  line-height: 1.5;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.plugin-errors {
  border: 1px solid var(--warning);
  border-radius: var(--radius-md);
  background: var(--warning-soft);
  padding: 10px 12px;
}

.plugin-errors-title {
  margin: 0 0 6px;
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--warning);
}

.plugin-error {
  border-top: 1px solid var(--border-subtle);
  padding: 6px 0;
  font-size: 0.76rem;
}

.plugin-error:first-of-type {
  border-top: none;
}

.plugin-error summary {
  cursor: pointer;
  color: var(--text-primary);
  font-weight: 600;
}

.plugin-error p {
  margin: 4px 0 0 14px;
  color: var(--text-secondary);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 0.72rem;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
</style>
