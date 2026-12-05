import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ApiError } from '../src/api'
import { errorText } from '../src/errorText'

test('errorText returns ApiError message', () => {
  assert.equal(errorText(new ApiError('backend said no', 503)), 'backend said no')
})

test('errorText returns Error message', () => {
  assert.equal(errorText(new Error('plain failure')), 'plain failure')
})

test('errorText stringifies unknown values', () => {
  assert.equal(errorText('raw string'), 'raw string')
  assert.equal(errorText(42), '42')
  assert.equal(errorText({ reason: 'bad' }), '[object Object]')
  assert.equal(errorText(null), 'null')
  assert.equal(errorText(undefined), 'undefined')
})