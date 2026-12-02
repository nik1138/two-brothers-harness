/**
 * Pure helpers for the Plugins settings section: declarative bundles are always
 * discovered and not toggleable, so the panel renders code plugins as cards and
 * bundles as read-only "Always on" entries. Tolerates empty/undefined inputs.
 */
import type { PluginDescriptor } from './api'

function asDescriptors(
  descriptors: readonly PluginDescriptor[] | null | undefined,
): readonly PluginDescriptor[] {
  return Array.isArray(descriptors) ? descriptors : []
}

/** All code plugins, preserving discovery order. */
export function codeDescriptors(
  descriptors?: readonly PluginDescriptor[] | null,
): PluginDescriptor[] {
  return asDescriptors(descriptors).filter((p) => p.kind !== 'bundle')
}

/** Declarative bundles, preserving discovery order and metadata. */
export function bundleDescriptors(
  descriptors?: readonly PluginDescriptor[] | null,
): PluginDescriptor[] {
  return asDescriptors(descriptors).filter((p) => p.kind === 'bundle')
}

/** Filter bundle names out of a plugin selection (save payload / toggle state). */
export function withoutBundles(
  selection: readonly string[] | null | undefined,
  descriptors?: readonly PluginDescriptor[] | null,
): string[] {
  const names = Array.isArray(selection) ? selection : []
  const bundles = new Set(bundleDescriptors(descriptors).map((p) => p.name))
  if (bundles.size === 0) return names.slice()
  return names.filter((name) => !bundles.has(name))
}

/**
 * Selected names with no matching code plugin and no matching bundle, deduped
 * and preserving selection order.
 */
export function missingSelection(
  selection: readonly string[] | null | undefined,
  descriptors?: readonly PluginDescriptor[] | null,
): string[] {
  const names = Array.isArray(selection) ? selection : []
  const known = new Set(asDescriptors(descriptors).map((p) => p.name))
  const out: string[] = []
  const seen = new Set<string>()
  for (const name of names) {
    if (known.has(name) || seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out
}
