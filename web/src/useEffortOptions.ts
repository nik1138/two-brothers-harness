import { onBeforeUnmount, reactive } from 'vue'
import { getModelEfforts } from './api'
import { errorText as errText } from './errorText'
import { effortSupported } from './modelEfforts'

export type EffortRoleKey = 'senior' | 'junior' | 'subagent'

/** The role-form fields the effort picker reads and may clear. */
export interface EffortRoleForm {
  providerRef: string
  model: string
  effort: string
}

export interface EffortOptionsState {
  effortOptions: Record<EffortRoleKey, string[]>
  effortLoading: Record<EffortRoleKey, boolean>
  effortErrors: Record<EffortRoleKey, string>
  refreshEffortOptions: (role: EffortRoleKey) => Promise<void>
  scheduleEffortOptions: (role: EffortRoleKey) => void
}

/**
 * Model-declared effort levels per role: fetches `GET /api/model-efforts`
 * per provider/model, debounced while the operator types a model id.
 * Unknown/unavailable metadata offers no control; a models.dev answer that
 * no longer reports the saved level clears it.
 */
export function useEffortOptions(
  roleForm: (role: EffortRoleKey) => EffortRoleForm,
): EffortOptionsState {
  const effortOptions = reactive<Record<EffortRoleKey, string[]>>({
    senior: [],
    junior: [],
    subagent: [],
  })
  const effortLoading = reactive<Record<EffortRoleKey, boolean>>({
    senior: false,
    junior: false,
    subagent: false,
  })
  const effortErrors = reactive<Record<EffortRoleKey, string>>({
    senior: '',
    junior: '',
    subagent: '',
  })
  const effortRequests: Record<EffortRoleKey, number> = { senior: 0, junior: 0, subagent: 0 }
  const effortTimers: Record<EffortRoleKey, ReturnType<typeof setTimeout> | null> = {
    senior: null,
    junior: null,
    subagent: null,
  }

  async function refreshEffortOptions(role: EffortRoleKey): Promise<void> {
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

  function scheduleEffortOptions(role: EffortRoleKey): void {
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

  return {
    effortOptions,
    effortLoading,
    effortErrors,
    refreshEffortOptions,
    scheduleEffortOptions,
  }
}
