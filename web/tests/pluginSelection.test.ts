/**
 * Hermetic tests for the Plugins settings selection model
 * (`web/src/pluginSelection.ts`): code-plugin toggles, always-on bundle rows,
 * and persisted-selection filtering. Tolerates empty/undefined descriptors.
 *
 * Run with: node --import ./tests/register-ts.mjs --test tests/pluginSelection.test.ts
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { PluginDescriptor } from '../src/api'
import { bundleDescriptors, toggleOptions, withoutBundles } from '../src/pluginSelection'

function descriptor(overrides: Partial<PluginDescriptor> & Pick<PluginDescriptor, 'name' | 'kind'>): PluginDescriptor {
  return {
    name: overrides.name,
    description: overrides.description ?? '',
    roles: overrides.roles ?? ['shared'],
    kind: overrides.kind,
    version: overrides.version,
    configSchema: overrides.configSchema ?? null,
    options: overrides.options ?? {},
    toolsByScope: overrides.toolsByScope ?? { shared: [], senior: [], junior: [] },
  }
}

test('toggle options exclude bundles', () => {
  const descriptors = [
    descriptor({ name: 'notes', kind: 'code', description: 'Note keeping' }),
    descriptor({ name: 'standup', kind: 'bundle', description: 'Daily standup' }),
    descriptor({ name: 'calendar', kind: 'code' }),
  ]
  assert.deepEqual(toggleOptions(descriptors), [
    { label: 'notes — Note keeping', value: 'notes' },
    { label: 'calendar', value: 'calendar' },
  ])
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

test('empty/undefined descriptors tolerated', () => {
  assert.deepEqual(toggleOptions(undefined), [])
  assert.deepEqual(toggleOptions(null), [])
  assert.deepEqual(toggleOptions([]), [])
  assert.deepEqual(bundleDescriptors(undefined), [])
  assert.deepEqual(bundleDescriptors(null), [])
  assert.deepEqual(bundleDescriptors([]), [])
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
    toggleOptions(descriptors).map((o) => o.value),
    ['z-code', 'm-code'],
  )
  assert.deepEqual(
    bundleDescriptors(descriptors).map((b) => b.name),
    ['a-bundle', 'b-bundle'],
  )
})
