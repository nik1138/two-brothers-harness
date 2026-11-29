import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ACCEPTANCE_UNSUPPORTED_REASON,
  DEFAULT_ACCEPTANCE_TIMEOUT_MS,
  MAX_ACCEPTANCE_ARGUMENTS,
  MAX_ACCEPTANCE_ARGUMENT_CHARS,
  MAX_ACCEPTANCE_TIMEOUT_MS,
  acceptanceFormOf,
  acceptanceInputsDirty,
  acceptanceInputsOf,
  acceptancePatch,
  acceptanceSettingsOf,
  effectiveAcceptanceCommandText,
  parseAcceptanceCommand,
  parseAcceptanceTimeout,
} from '../src/acceptanceSettings.ts'
import type { AcceptanceInputs } from '../src/acceptanceSettings.ts'

const SAVED = {
  command: ['node', 'scripts/verify.mjs'],
  timeout_ms: 45_000,
  required: false,
  pinned: false,
}

function inputs(overrides: Partial<AcceptanceInputs> = {}): AcceptanceInputs {
  return {
    command: JSON.stringify(SAVED.command),
    timeoutMs: String(SAVED.timeout_ms),
    required: SAVED.required,
    ...overrides,
  }
}

test('older backends omit acceptance support without inventing a verifier', () => {
  for (const payload of [null, undefined, {}, [], { acceptance: null }]) {
    const state = acceptanceSettingsOf(payload)
    assert.equal(state.supported, false)
    assert.equal(state.command, null)
    assert.equal(state.timeoutMs, DEFAULT_ACCEPTANCE_TIMEOUT_MS)
    assert.equal(state.required, false)
    assert.equal(state.pinned, false)
  }
  assert.match(ACCEPTANCE_UNSUPPORTED_REASON, /does not support persisted acceptance/)
})

test('acceptance normalization keeps valid effective values and the pin flag', () => {
  assert.deepEqual(acceptanceSettingsOf({ acceptance: SAVED }), {
    supported: true,
    command: SAVED.command,
    timeoutMs: SAVED.timeout_ms,
    required: false,
    pinned: false,
  })
  assert.deepEqual(acceptanceSettingsOf({ acceptance: { ...SAVED, pinned: true } }), {
    supported: true,
    command: SAVED.command,
    timeoutMs: SAVED.timeout_ms,
    required: false,
    pinned: true,
  })
})

test('malformed acceptance fields normalize fail-soft', () => {
  const state = acceptanceSettingsOf({
    acceptance: {
      command: ['node', ' '],
      timeout_ms: -1,
      required: 'yes',
      pinned: 1,
    },
  })
  assert.deepEqual(state, {
    supported: true,
    command: null,
    timeoutMs: DEFAULT_ACCEPTANCE_TIMEOUT_MS,
    required: false,
    pinned: false,
  })
  assert.equal(
    acceptanceSettingsOf({ acceptance: { timeout_ms: 999_999 } }).timeoutMs,
    MAX_ACCEPTANCE_TIMEOUT_MS,
  )
})

test('the form seeds from effective values and reset text is stable', () => {
  const state = acceptanceSettingsOf({ acceptance: SAVED })
  assert.deepEqual(acceptanceInputsOf(state), inputs())
  assert.equal(effectiveAcceptanceCommandText(state), JSON.stringify(SAVED.command))
  const empty = acceptanceSettingsOf({ acceptance: { ...SAVED, command: null } })
  assert.equal(acceptanceInputsOf(empty).command, '')
  assert.equal(effectiveAcceptanceCommandText(empty), 'not configured')
})

test('command parsing accepts literal argv and blank clears it', () => {
  assert.deepEqual(parseAcceptanceCommand(''), { value: null, error: null })
  assert.deepEqual(parseAcceptanceCommand('  '), { value: null, error: null })
  assert.deepEqual(parseAcceptanceCommand('["node", "a b", "--flag"]'), {
    value: ['node', 'a b', '--flag'],
    error: null,
  })
  assert.deepEqual(parseAcceptanceCommand('[" node ", ""]'), {
    value: null,
    error: 'Argument 2 must be a non-empty string.',
  })
})

test('command parsing rejects shell strings, malformed JSON and non-string argv', () => {
  for (const raw of ['node scripts/verify.mjs', '{', '{}', '"node"', '["node", 1]']) {
    const parsed = parseAcceptanceCommand(raw)
    assert.equal(parsed.value, null, raw)
    assert.ok(parsed.error, raw)
  }
})

test('command parsing enforces argument count, NUL and length bounds', () => {
  const tooMany = Array.from({ length: MAX_ACCEPTANCE_ARGUMENTS + 1 }, () => 'x')
  assert.match(parseAcceptanceCommand(JSON.stringify(tooMany)).error ?? '', /between 1 and 32/)
  assert.match(parseAcceptanceCommand('["node", "a\\u0000b"]').error ?? '', /NUL/)
  const tooLong = 'x'.repeat(MAX_ACCEPTANCE_ARGUMENT_CHARS + 1)
  assert.match(
    parseAcceptanceCommand(JSON.stringify(['node', tooLong])).error ?? '',
    /max 4096 characters/,
  )
  const atLimit = 'x'.repeat(MAX_ACCEPTANCE_ARGUMENT_CHARS)
  assert.equal(parseAcceptanceCommand(JSON.stringify(['node', atLimit])).error, null)
})

test('timeout parsing accepts only positive safe integers within the hard maximum', () => {
  for (const [raw, value] of [
    ['1', 1],
    [' 030000 ', 30_000],
    [String(MAX_ACCEPTANCE_TIMEOUT_MS), MAX_ACCEPTANCE_TIMEOUT_MS],
  ] as const) {
    assert.deepEqual(parseAcceptanceTimeout(raw), { value, error: null })
  }
  for (const raw of ['', '0', '-1', '+1', '1.5', '1e3', 'abc', '9'.repeat(400)]) {
    const parsed = parseAcceptanceTimeout(raw)
    assert.equal(parsed.value, DEFAULT_ACCEPTANCE_TIMEOUT_MS, raw)
    assert.ok(parsed.error, raw)
  }
  assert.match(
    parseAcceptanceTimeout(String(MAX_ACCEPTANCE_TIMEOUT_MS + 1)).error ?? '',
    /must not exceed 300000/,
  )
})

test('the whole form reports inline errors and blocks invalid saves', () => {
  const form = acceptanceFormOf(inputs({ command: 'node verify.mjs', timeoutMs: '0' }))
  assert.equal(form.ok, false)
  assert.deepEqual(Object.keys(form.errors).sort(), ['command', 'timeoutMs'])
  assert.equal(form.command, null)
  assert.equal(form.timeoutMs, DEFAULT_ACCEPTANCE_TIMEOUT_MS)
})

test('save payload is omitted for old backends and complete otherwise', () => {
  const state = acceptanceSettingsOf({ acceptance: SAVED })
  const form = acceptanceFormOf(inputs({ required: true }))
  assert.deepEqual(acceptancePatch({ supported: false, pinned: false }, form), {})
  assert.deepEqual(acceptancePatch(state, form), {
    acceptance: {
      command: SAVED.command,
      timeout_ms: SAVED.timeout_ms,
      required: true,
    },
  })
  assert.deepEqual(
    acceptancePatch(state, acceptanceFormOf(inputs({ command: '' }))).acceptance?.command,
    null,
  )
})

test('partial edits can never persist an effective startup overlay', () => {
  const state = acceptanceSettingsOf({ acceptance: { ...SAVED, pinned: true } })
  const changed = acceptanceFormOf(inputs({ required: true }))
  assert.equal(acceptanceInputsDirty(inputs({ required: true }), state), false)
  assert.deepEqual(acceptancePatch(state, changed), {})
})

test('dirty tracking compares parsed values and treats invalid input as dirty', () => {
  const state = acceptanceSettingsOf({ acceptance: SAVED })
  assert.equal(acceptanceInputsDirty(inputs(), state), false)
  assert.equal(acceptanceInputsDirty(inputs({ command: '["node","scripts/verify.mjs"]' }), state), false)
  assert.equal(acceptanceInputsDirty(inputs({ timeoutMs: '045000' }), state), false)
  assert.equal(acceptanceInputsDirty(inputs({ command: '' }), state), true)
  assert.equal(acceptanceInputsDirty(inputs({ timeoutMs: '45001' }), state), true)
  assert.equal(acceptanceInputsDirty(inputs({ required: true }), state), true)
  assert.equal(acceptanceInputsDirty(inputs({ command: 'not json' }), state), true)
})
