/**
 * Pure helpers for the Plugins settings section: declarative bundles are always
 * discovered and not toggleable, so the Enabled-plugins multiselect covers code
 * plugins only. Tolerates empty/undefined descriptor lists.
 */
import type { PluginDescriptor } from './api'

export interface PluginToggleOption {
  label: string
  value: string
}

function asDescriptors(
  descriptors: readonly PluginDescriptor[] | null | undefined,
): readonly PluginDescriptor[] {
  return Array.isArray(descriptors) ? descriptors : []
}

/** NSelect options for toggleable (code) plugins, preserving discovery order. */
export function toggleOptions(
  descriptors?: readonly PluginDescriptor[] | null,
): PluginToggleOption[] {
  return asDescriptors(descriptors)
    .filter((p) => p.kind !== 'bundle')
    .map((p) => ({
      label: p.description ? `${p.name} — ${p.description}` : p.name,
      value: p.name,
    }))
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
