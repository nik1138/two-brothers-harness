/**
 * Hermetic tests for the Plugins settings selection model
 * (`web/src/pluginSelection.ts`): code-plugin descriptors, missing selection
 * reporting, always-on bundle rows, and persisted-selection filtering.
 * Tolerates empty/undefined inputs.
 *
 * Run with: node --import ./tests/register-ts.mjs --test tests/pluginSelection.test.ts
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { PluginDescriptor } from '../src/api'
import {
  bundleDescriptors,
  codeDescriptors,
  missingSelection,
  withoutBundles,
} from '../src/pluginSelection'

function descriptor(
  overrides: Partial<PluginDescriptor> & Pick<PluginDescriptor, 'name' | 'kind'>,
): PluginDescriptor {
  return {
    name: overrides.name,
    description: overrides.description ?? '',
    roles: overrides.roles ?? ['shared'],
    kind: overrides.kind,
    version: overrides.version,
    file: overrides.file,
    surfaces: overrides.surfaces,
    configSchema: overrides.configSchema ?? null,
    options: overrides.options ?? {},
    toolsByScope: overrides.toolsByScope ?? { shared: [], senior: [], junior: [] },
    hooks: overrides.hooks ?? [],
    mcpServers: overrides.mcpServers ?? [],
  }
}

test('codeDescriptors returns code plugins in discovery order', () => {
  const descriptors = [
    descriptor({ name: 'notes', kind: 'code', description: 'Note keeping' }),
    descriptor({ name: 'standup', kind: 'bundle', description: 'Daily standup' }),
    descriptor({ name: 'calendar', kind: 'code' }),
  ]
  assert.deepEqual(
    codeDescriptors(descriptors).map((p) => p.name),
    ['notes', 'calendar'],
  )
})

test('bundle rows keep order/metadata', () => {
  const descriptors = [
    descriptor({ name: 'standup', kind: 'bundle', description: 'Daily standup', version: '1.0.0' }),
    descriptor({ name: 'notes', kind: 'code', description: 'Note keeping' }),
    descriptor({ name: 'retro', kind: 'bundle', description: 'Retro helpers', version: '2.3.4' }),
  ]
  const bundles = bundleDescriptors(descriptors)
  assert.deepEqual(
    bundles.map((b) => ({ name: b.name, description: b.description, version: b.version, kind: b.kind })),
    [
      { name: 'standup', description: 'Daily standup', version: '1.0.0', kind: 'bundle' },
      { name: 'retro', description: 'Retro helpers', version: '2.3.4', kind: 'bundle' },
    ],
  )
})

test('missingSelection reports selected names with no code plugin and no bundle', () => {
  const descriptors = [
    descriptor({ name: 'notes', kind: 'code' }),
    descriptor({ name: 'standup', kind: 'bundle' }),
  ]
  assert.deepEqual(missingSelection(['notes', 'gone', 'standup', 'also-gone'], descriptors), [
    'gone',
    'also-gone',
  ])
})

test('missingSelection dedups and preserves selection order', () => {
  const descriptors = [descriptor({ name: 'notes', kind: 'code' })]
  assert.deepEqual(missingSelection(['gone', 'notes', 'gone', 'later', 'later'], descriptors), [
    'gone',
    'later',
  ])
})

test('selection filtering removes bundle names from persisted toggle state', () => {
  const descriptors = [
    descriptor({ name: 'notes', kind: 'code' }),
    descriptor({ name: 'standup', kind: 'bundle' }),
    descriptor({ name: 'calendar', kind: 'code' }),
  ]
  assert.deepEqual(withoutBundles(['notes', 'standup', 'calendar', 'standup'], descriptors), [
    'notes',
    'calendar',
  ])
})

test('empty/undefined inputs tolerated', () => {
  assert.deepEqual(codeDescriptors(undefined), [])
  assert.deepEqual(codeDescriptors(null), [])
  assert.deepEqual(codeDescriptors([]), [])
  assert.deepEqual(bundleDescriptors(undefined), [])
  assert.deepEqual(bundleDescriptors(null), [])
  assert.deepEqual(bundleDescriptors([]), [])
  assert.deepEqual(missingSelection(undefined, undefined), [])
  assert.deepEqual(missingSelection(null, []), [])
  assert.deepEqual(missingSelection(['a'], undefined), ['a'])
  assert.deepEqual(withoutBundles(['notes', 'standup'], undefined), ['notes', 'standup'])
  assert.deepEqual(withoutBundles(['notes'], null), ['notes'])
  assert.deepEqual(withoutBundles(undefined, []), [])
  assert.deepEqual(withoutBundles(null, undefined), [])
})

test('mixed code/bundle ordering preserves discovery order within each kind', () => {
  const descriptors = [
    descriptor({ name: 'z-code', kind: 'code', description: 'Z' }),
    descriptor({ name: 'a-bundle', kind: 'bundle', description: 'A' }),
    descriptor({ name: 'm-code', kind: 'code', description: 'M' }),
    descriptor({ name: 'b-bundle', kind: 'bundle', description: 'B' }),
  ]
  assert.deepEqual(
    codeDescriptors(descriptors).map((p) => p.name),
    ['z-code', 'm-code'],
  )
  assert.deepEqual(
    bundleDescriptors(descriptors).map((b) => b.name),
    ['a-bundle', 'b-bundle'],
  )
})
