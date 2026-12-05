import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildSettingsPatch } from '../src/settingsPatch'

const baseInput = () => ({
  senior: {
    provider: 'openai',
    model: 'gpt-4o',
    base_url: '',
    api_key: '',
    clearApiKey: false,
    providerRef: 'openai-main',
    effort: 'high',
  },
  junior: {
    provider: 'openai',
    model: 'gpt-4o-mini',
    base_url: '',
    api_key: '',
    clearApiKey: false,
    providerRef: 'openai-main',
    effort: '',
  },
  subagent: {
    provider: 'openai',
    model: 'gpt-4o-mini',
    base_url: '',
    api_key: '',
    clearApiKey: false,
    providerRef: 'openai-main',
    effort: '',
  },
  subagentSupported: true,
  plugins: [],
  pluginDescriptors: [],
  pluginOptionEntries: {},
  approvalPolicy: { mode: 'ask' as const },
  compaction: null,
  compactionInputs: null,
  acceptance: null,
  acceptanceInputs: null,
})

test('buildSettingsPatch builds role patches and gates subagent by support', () => {
  const result = buildSettingsPatch(baseInput())
  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.equal(result.patch.senior?.model, 'gpt-4o')
  assert.equal(result.patch.senior?.provider_ref, 'openai-main')
  assert.equal(result.patch.senior?.effort, 'high')
  assert.equal(result.patch.junior?.model, 'gpt-4o-mini')
  assert.ok(result.patch.subagent)

  const noSub = buildSettingsPatch({ ...baseInput(), subagentSupported: false })
  assert.equal(noSub.ok, true)
  if (!noSub.ok) return
  assert.equal(noSub.patch.subagent, undefined)
})

test('buildSettingsPatch reports compaction validation errors', () => {
  const field = (stored: number) => ({ stored, effective: stored, source: 'stored' as const })
  const result = buildSettingsPatch({
    ...baseInput(),
    compaction: {
      supported: true,
      values: { threshold_chars: 0, threshold_tokens: 0, keep_recent_chars: 0, context_window: 0 },
      fields: {
        threshold_chars: field(0),
        threshold_tokens: field(0),
        keep_recent_chars: field(0),
        context_window: field(0),
      },
      force: false,
    },
    compactionInputs: {
      threshold_chars: 'bad',
      threshold_tokens: '0',
      keep_recent_chars: '0',
      context_window: '0',
    },
  })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.match(result.error, /auto-compaction/i)
  assert.ok(result.compactionErrors)
})
