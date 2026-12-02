/**
 * Hermetic tests for the native folder-picker API client (`web/src/api.ts`):
 * `pickDirectory` posts to `/api/fs/pick-directory`, sends `initial_path` only
 * when provided, normalizes the 200 picked/cancelled shapes tolerantly, and
 * propagates backend failures as `ApiError` with the original status.
 *
 * `fetch` is stubbed — no network, no backend.
 *
 * Run with: node --import ./tests/register-ts.mjs --test tests/fsPickApi.test.ts
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ApiError, pickDirectory } from '../src/api'

interface CapturedCall {
  url: string
  method: string
  body?: unknown
}

function stubFetch(responses: Array<{ status?: number; body: unknown }>): {
  calls: CapturedCall[]
  restore: () => void
} {
  const original = globalThis.fetch
  const calls: CapturedCall[] = []
  let index = 0
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    })
    const response = responses[Math.min(index, responses.length - 1)] ?? { body: {} }
    index += 1
    return new Response(JSON.stringify(response.body ?? {}), {
      status: response.status ?? 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch
  return {
    calls,
    restore: () => {
      globalThis.fetch = original
    },
  }
}

test('pickDirectory posts to /api/fs/pick-directory with {} when no initial path is given', async () => {
  const stub = stubFetch([{ body: { cancelled: true } }])
  try {
    const result = await pickDirectory()
    assert.deepEqual(result, { cancelled: true })
    assert.equal(stub.calls.length, 1)
    assert.equal(stub.calls[0].url, '/api/fs/pick-directory')
    assert.equal(stub.calls[0].method, 'POST')
    assert.deepEqual(stub.calls[0].body, {})
  } finally {
    stub.restore()
  }
})

test('pickDirectory includes initial_path when an initial path is provided', async () => {
  const stub = stubFetch([{ body: { path: 'C:\\Users\\alice\\repo' } }])
  try {
    const result = await pickDirectory('C:\\Users\\alice')
    assert.deepEqual(result, { path: 'C:\\Users\\alice\\repo' })
    assert.equal(stub.calls.length, 1)
    assert.equal(stub.calls[0].url, '/api/fs/pick-directory')
    assert.equal(stub.calls[0].method, 'POST')
    assert.deepEqual(stub.calls[0].body, { initial_path: 'C:\\Users\\alice' })
  } finally {
    stub.restore()
  }
})

test('pickDirectory normalizes a picked 200 response', async () => {
  const stub = stubFetch([{ body: { path: '/home/alice/project' } }])
  try {
    const result = await pickDirectory('/home/alice')
    assert.deepEqual(result, { path: '/home/alice/project' })
  } finally {
    stub.restore()
  }
})

test('pickDirectory normalizes a cancelled 200 response', async () => {
  const stub = stubFetch([{ body: { cancelled: true } }])
  try {
    const result = await pickDirectory('/home/alice')
    assert.deepEqual(result, { cancelled: true })
  } finally {
    stub.restore()
  }
})

test('pickDirectory propagates ApiError status for 501/409/408', async () => {
  for (const [status, detail] of [
    [501, 'Native folder picker is not supported on this platform'],
    [409, 'A folder picker dialog is already open'],
    [408, 'The folder picker dialog timed out'],
  ] as const) {
    const stub = stubFetch([{ status, body: { detail } }])
    try {
      await assert.rejects(pickDirectory('/tmp'), (e: unknown) => {
        assert.ok(e instanceof ApiError)
        assert.equal(e.status, status)
        assert.equal(e.message, detail)
        return true
      })
    } finally {
      stub.restore()
    }
  }
})
