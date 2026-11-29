import type { AcceptanceSettingsView } from './types'

export const DEFAULT_ACCEPTANCE_TIMEOUT_MS = 30_000
export const MAX_ACCEPTANCE_TIMEOUT_MS = 300_000
export const MAX_ACCEPTANCE_ARGUMENTS = 32
export const MAX_ACCEPTANCE_ARGUMENT_CHARS = 4096

export const ACCEPTANCE_UNSUPPORTED_REASON =
  'This backend does not support persisted acceptance settings yet. Restart it from a current ' +
  '@two-brothers/harness build to configure a verifier here.'

export interface AcceptanceState {
  supported: boolean
  command: string[] | null
  timeoutMs: number
  required: boolean
  pinned: boolean
}

export interface AcceptanceInputs {
  command: string
  timeoutMs: string
  required: boolean
}

export interface AcceptanceErrors {
  command?: string
  timeoutMs?: string
}

export interface AcceptanceForm {
  command: string[] | null
  timeoutMs: number
  required: boolean
  errors: AcceptanceErrors
  ok: boolean
}

export interface AcceptanceSettingsPatch {
  acceptance?: {
    command: string[] | null
    timeout_ms: number
    required: boolean
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function commandOf(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ACCEPTANCE_ARGUMENTS) {
    return null
  }
  const command: string[] = []
  for (const argument of value) {
    if (
      typeof argument !== 'string' ||
      argument.trim() === '' ||
      argument.includes('\0') ||
      argument.length > MAX_ACCEPTANCE_ARGUMENT_CHARS
    ) {
      return null
    }
    command.push(argument)
  }
  return command
}

function timeoutOf(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    return DEFAULT_ACCEPTANCE_TIMEOUT_MS
  }
  return Math.min(value, MAX_ACCEPTANCE_TIMEOUT_MS)
}

export function acceptanceSettingsOf(settings: unknown): AcceptanceState {
  const section = record(settings)?.acceptance
  if (!record(section)) {
    return {
      supported: false,
      command: null,
      timeoutMs: DEFAULT_ACCEPTANCE_TIMEOUT_MS,
      required: false,
      pinned: false,
    }
  }
  const view = section as Partial<AcceptanceSettingsView> & Record<string, unknown>
  return {
    supported: true,
    command: commandOf(view.command),
    timeoutMs: timeoutOf(view.timeout_ms),
    required: view.required === true,
    pinned: view.pinned === true,
  }
}

export function acceptanceInputsOf(state: AcceptanceState): AcceptanceInputs {
  return {
    command: state.command === null ? '' : JSON.stringify(state.command),
    timeoutMs: String(state.timeoutMs),
    required: state.required,
  }
}

export function parseAcceptanceCommand(raw: string): {
  value: string[] | null
  error: string | null
} {
  const text = String(raw ?? '').trim()
  if (text === '') return { value: null, error: null }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return {
      value: null,
      error: 'Enter one JSON argv array, for example ["node", "scripts/verify.mjs"].',
    }
  }
  if (!Array.isArray(parsed)) {
    return { value: null, error: 'The acceptance command must be a JSON argv array.' }
  }
  if (parsed.length === 0 || parsed.length > MAX_ACCEPTANCE_ARGUMENTS) {
    return {
      value: null,
      error: `Use between 1 and ${MAX_ACCEPTANCE_ARGUMENTS} arguments.`,
    }
  }
  const command: string[] = []
  for (const [index, argument] of parsed.entries()) {
    if (typeof argument !== 'string' || argument.trim() === '') {
      return {
        value: null,
        error: `Argument ${index + 1} must be a non-empty string.`,
      }
    }
    if (argument.includes('\0')) {
      return { value: null, error: `Argument ${index + 1} must not contain NUL bytes.` }
    }
    if (argument.length > MAX_ACCEPTANCE_ARGUMENT_CHARS) {
      return {
        value: null,
        error: `Argument ${index + 1} is too long (max ${MAX_ACCEPTANCE_ARGUMENT_CHARS} characters).`,
      }
    }
    command.push(argument)
  }
  return { value: command, error: null }
}

export function parseAcceptanceTimeout(raw: string): {
  value: number
  error: string | null
} {
  const text = String(raw ?? '').trim()
  if (!/^\d+$/.test(text)) {
    return {
      value: DEFAULT_ACCEPTANCE_TIMEOUT_MS,
      error: 'Enter a whole-number timeout in milliseconds.',
    }
  }
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value <= 0) {
    return {
      value: DEFAULT_ACCEPTANCE_TIMEOUT_MS,
      error: 'The timeout must be a positive whole number.',
    }
  }
  if (value > MAX_ACCEPTANCE_TIMEOUT_MS) {
    return {
      value: MAX_ACCEPTANCE_TIMEOUT_MS,
      error: `The timeout must not exceed ${MAX_ACCEPTANCE_TIMEOUT_MS} ms (5 minutes).`,
    }
  }
  return { value, error: null }
}

export function acceptanceFormOf(inputs: AcceptanceInputs): AcceptanceForm {
  const command = parseAcceptanceCommand(inputs.command)
  const timeout = parseAcceptanceTimeout(inputs.timeoutMs)
  const errors: AcceptanceErrors = {}
  if (command.error !== null) errors.command = command.error
  if (timeout.error !== null) errors.timeoutMs = timeout.error
  return {
    command: command.value,
    timeoutMs: timeout.value,
    required: inputs.required === true,
    errors,
    ok: Object.keys(errors).length === 0,
  }
}

export function acceptancePatch(
  state: Pick<AcceptanceState, 'supported' | 'pinned'>,
  form: AcceptanceForm,
): AcceptanceSettingsPatch {
  if (!state.supported || state.pinned) return {}
  return {
    acceptance: {
      command: form.command === null ? null : [...form.command],
      timeout_ms: form.timeoutMs,
      required: form.required,
    },
  }
}

function sameCommand(left: string[] | null, right: string[] | null): boolean {
  if (left === null || right === null) return left === right
  return left.length === right.length && left.every((argument, index) => argument === right[index])
}

export function acceptanceInputsDirty(
  inputs: AcceptanceInputs,
  state: AcceptanceState,
): boolean {
  if (state.pinned) return false
  const form = acceptanceFormOf(inputs)
  if (!form.ok) return true
  return (
    !sameCommand(form.command, state.command) ||
    form.timeoutMs !== state.timeoutMs ||
    form.required !== state.required
  )
}

export function effectiveAcceptanceCommandText(state: AcceptanceState): string {
  return state.command === null ? 'not configured' : JSON.stringify(state.command)
}
