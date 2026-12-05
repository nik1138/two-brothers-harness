import type { PluginDescriptor, PluginSelection, RoleSettingsPatch, SettingsPatch } from './api'
import {
  acceptanceFormOf,
  acceptanceInputsDirty,
  acceptancePatch,
} from './acceptanceSettings'
import type { AcceptanceErrors, AcceptanceInputs, AcceptanceState } from './acceptanceSettings'
import { approvalPolicyPatch } from './approvalPolicy'
import type { ApprovalPolicyState } from './approvalPolicy'
import {
  compactionFormOf,
  compactionPatch,
} from './compactionSettings'
import type { CompactionFieldKey, CompactionInputs, CompactionState } from './compactionSettings'
import { credentialPatchOf } from './credentialPatch'
import { errorText as errText } from './errorText'
import { withoutBundles } from './pluginSelection'

/** The role-form fields needed to build a settings patch. */
export interface SettingsPatchRoleForm {
  provider: string
  model: string
  base_url: string
  api_key: string
  clearApiKey: boolean
  providerRef: string
  effort: string
}

export interface BuildSettingsPatchInput {
  senior: SettingsPatchRoleForm
  junior: SettingsPatchRoleForm
  subagent: SettingsPatchRoleForm
  subagentSupported: boolean
  plugins: string[]
  pluginDescriptors: readonly PluginDescriptor[]
  pluginOptionEntries: Readonly<Record<string, Record<string, unknown>>>
  approvalPolicy: ApprovalPolicyState
  compaction: CompactionState | null
  compactionInputs: CompactionInputs | null
  acceptance: AcceptanceState | null
  acceptanceInputs: AcceptanceInputs | null
}

export type BuildSettingsPatchResult =
  | { ok: true; patch: SettingsPatch & { plugins: PluginSelection } }
  | {
      ok: false
      error: string
      acceptanceErrors?: AcceptanceErrors
      compactionErrors?: Partial<Record<CompactionFieldKey, string>>
    }

function pluginSelectionPayload(
  plugins: string[],
  pluginDescriptors: readonly PluginDescriptor[],
  pluginOptionEntries: Readonly<Record<string, Record<string, unknown>>>,
): PluginSelection {
  return withoutBundles(plugins, pluginDescriptors).map((name) => {
    const options = pluginOptionEntries[name]
    return options && Object.keys(options).length > 0 ? { path: name, options } : name
  })
}

function rolePatch(form: SettingsPatchRoleForm): RoleSettingsPatch {
  const entry: RoleSettingsPatch = {
    model: form.model.trim(),
    base_url: form.base_url.trim(),
    provider_ref: form.providerRef,
    effort: form.effort,
  }
  if (form.provider) entry.provider = form.provider
  Object.assign(
    entry,
    credentialPatchOf({ apiKey: form.api_key, clearApiKey: form.clearApiKey }),
  )
  return entry
}

/**
 * Build the deterministic settings save payload, or return validation errors.
 * Network/state-sync orchestration stays in the caller.
 */
export function buildSettingsPatch(input: BuildSettingsPatchInput): BuildSettingsPatchResult {
  const acceptanceForm =
    input.acceptanceInputs !== null ? acceptanceFormOf(input.acceptanceInputs) : null
  if (acceptanceForm !== null && !acceptanceForm.ok) {
    return {
      ok: false,
      error: 'Fix the highlighted executable-acceptance values before saving.',
      acceptanceErrors: acceptanceForm.errors,
    }
  }

  const compactionForm =
    input.compactionInputs !== null ? compactionFormOf(input.compactionInputs) : null
  if (compactionForm !== null && !compactionForm.ok) {
    return {
      ok: false,
      error: 'Fix the highlighted auto-compaction values before saving.',
      compactionErrors: compactionForm.errors,
    }
  }

  const patch: SettingsPatch = {}
  try {
    patch.senior = rolePatch(input.senior)
    patch.junior = rolePatch(input.junior)
    if (input.subagentSupported) {
      patch.subagent = rolePatch(input.subagent)
    }
  } catch (e) {
    return { ok: false, error: errText(e) }
  }

  return {
    ok: true,
    patch: {
      ...patch,
      plugins: pluginSelectionPayload(
        input.plugins,
        input.pluginDescriptors,
        input.pluginOptionEntries,
      ),
      ...approvalPolicyPatch(input.approvalPolicy),
      ...(input.compaction !== null && compactionForm !== null
        ? compactionPatch(input.compaction, compactionForm.values)
        : {}),
      ...(input.acceptance !== null &&
        !input.acceptance.pinned &&
        acceptanceForm !== null &&
        input.acceptanceInputs !== null &&
        acceptanceInputsDirty(input.acceptanceInputs, input.acceptance)
        ? acceptancePatch(input.acceptance, acceptanceForm)
        : {}),
    },
  }
}
