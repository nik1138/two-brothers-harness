import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ApiError,
  discardRunUndo,
  discoverDraftProviderModels,
  discoverProviderModels,
  exportSession,
  getSession,
  listSessions,
  listWorkspaces,
  searchSessions,
} from '../src/api'

async function withResponse(
  body: string | null,
  run: (calls: string[]) => Promise<void>,
  status = 200,
): Promise<void> {
  const original = globalThis.fetch
  const calls: string[] = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    calls.push(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
    return new Response(body, {
      status,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch
  try {
    await run(calls)
  } finally {
    globalThis.fetch = original
  }
}

function isApiError(error: unknown, message: string, status = 200): boolean {
  assert.ok(error instanceof ApiError)
  assert.equal(error.name, 'ApiError')
  assert.equal(error.status, status)
  assert.equal(error.message, message)
  return true
}

test('empty, HTML, and truncated success bodies become bounded ApiErrors', async (t) => {
  const cases = [
    { name: 'empty', body: null },
    { name: 'HTML', body: '<html><body>PRIVATE_RESPONSE_MARKER</body></html>' },
    { name: 'truncated JSON', body: '{"sessions":[' },
  ]
  for (const entry of cases) {
    await t.test(entry.name, async () => {
      await withResponse(entry.body, async (calls) => {
        await assert.rejects(
          () => listSessions(),
          (error: unknown) =>
            isApiError(
              error,
              'API returned invalid JSON for /api/sessions (HTTP 200)',
            ) && !(error as Error).message.includes('PRIVATE_RESPONSE_MARKER'),
        )
        assert.deepEqual(calls, ['/api/sessions'])
      })
    })
  }
})

test('wrong top-level shapes become ApiErrors without response-body leaks', async (t) => {
  const cases = [
    { name: 'JSON string', body: '"PRIVATE_RESPONSE_MARKER"' },
    { name: 'JSON number', body: '42' },
    { name: 'JSON boolean', body: 'true' },
    { name: 'JSON null', body: 'null' },
    { name: 'object for array endpoint', body: '{"sessions":[]}' },
    { name: 'array for object endpoint', body: '[]' },
  ]
  for (const entry of cases) {
    await t.test(entry.name, async () => {
      const arrayEndpoint = entry.name === 'object for array endpoint'
      const endpoint = arrayEndpoint ? '/api/sessions' : '/api/sessions/chat.jsonl'
      await withResponse(entry.body, async () => {
        await assert.rejects(
          () => (arrayEndpoint ? listSessions() : getSession('chat.jsonl')),
          (error: unknown) =>
            isApiError(
              error,
              `API returned an invalid response for ${endpoint} (HTTP 200)`,
            ) && !(error as Error).message.includes('PRIVATE_RESPONSE_MARKER'),
        )
      })
    })
  }
})

test('error context is bounded and omits query strings', async () => {
  const privateQuery = 'PRIVATE_QUERY_MARKER'
  await withResponse('<html>PRIVATE_RESPONSE_MARKER</html>', async () => {
    await assert.rejects(
      () => searchSessions(privateQuery),
      (error: unknown) => {
        assert.ok(error instanceof ApiError)
        assert.equal(error.message, 'API returned invalid JSON for /api/search (HTTP 200)')
        assert.ok(error.message.length < 240)
        assert.ok(!error.message.includes(privateQuery))
        assert.ok(!error.message.includes('PRIVATE_RESPONSE_MARKER'))
        return true
      },
    )
  })

  const longName = 'x'.repeat(1000)
  await withResponse('{', async () => {
    await assert.rejects(
      () => getSession(longName),
      (error: unknown) => {
        assert.ok(error instanceof ApiError)
        assert.ok(error.message.startsWith('API returned invalid JSON for /api/sessions/'))
        assert.ok(error.message.endsWith('… (HTTP 200)'))
        assert.ok(error.message.length < 240)
        return true
      },
    )
  })
})

test('valid arrays and objects keep their existing response contract', async () => {
  await withResponse('[]', async () => {
    assert.deepEqual(await listSessions(), [])
    assert.deepEqual(await listWorkspaces(), [])
  })
  await withResponse('{"name":"chat.jsonl"}', async () => {
    assert.deepEqual(await getSession('chat.jsonl'), { name: 'chat.jsonl' })
  })
})

test('explicitly nullable endpoints still accept JSON null', async () => {
  await withResponse('null', async () => {
    assert.deepEqual(await discardRunUndo('chat.jsonl', 'run-1'), {
      discarded: false,
      session: 'chat.jsonl',
      run_id: 'run-1',
    })
    assert.deepEqual(await discoverProviderModels('lmstudio'), { models: [] })
    assert.deepEqual(await discoverDraftProviderModels(), { models: [] })
  })
})

test('raw text exports do not pass through the JSON boundary', async () => {
  await withResponse('<html>export marker</html>', async () => {
    assert.equal(await exportSession('chat.jsonl', 'markdown'), '<html>export marker</html>')
  })
})

test('HTTP failures keep their status and bounded detail contract', async () => {
  await withResponse('{"detail":"not found"}', async () => {
    await assert.rejects(
      () => getSession('missing.jsonl'),
      (error: unknown) => isApiError(error, 'not found', 404),
    )
  }, 404)
})
