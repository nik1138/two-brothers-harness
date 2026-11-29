import assert from 'node:assert/strict'
import { test } from 'node:test'

import { credentialPatchOf } from '../src/credentialPatch.ts'

test('blank API-key input means unchanged', () => {
  assert.deepEqual(credentialPatchOf({ apiKey: '', clearApiKey: false }), {})
  assert.deepEqual(credentialPatchOf({ apiKey: '   ', clearApiKey: false }), {})
})

test('a nonblank API key is sent write-only without trimming its value', () => {
  assert.deepEqual(credentialPatchOf({ apiKey: ' sk-test ', clearApiKey: false }), {
    api_key: ' sk-test ',
  })
})

test('explicit clearance sends only clear_api_key', () => {
  assert.deepEqual(credentialPatchOf({ apiKey: '', clearApiKey: true }), {
    clear_api_key: true,
  })
  assert.deepEqual(credentialPatchOf({ apiKey: '   ', clearApiKey: true }), {
    clear_api_key: true,
  })
})

test('replacement and clearance are mutually exclusive', () => {
  assert.throws(
    () => credentialPatchOf({ apiKey: 'sk-test', clearApiKey: true }),
    /cannot be used together/,
  )
})
