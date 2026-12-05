/**
 * Pure plugin stats/count helper shared by the TUI surfaces that report
 * plugin discovery: the side-panel discovery object, the permission/status
 * lines, the rich `/plugins` renderer and the side-panel compact value.
 *
 * The helper only computes counts; each caller keeps its own report
 * formatting (loaded/errors plus tools, hooks, directory, compact error
 * text as appropriate). A missing manager (discovery failed) reads as
 * `undefined` so callers can preserve their honest "discovery failed" /
 * "unknown" states instead of inventing zeros.
 */
import type { PluginManager } from "../../plugins.ts";
import type { SidePanelPlugins } from "./sidepanel.ts";

/** Plugin discovery counts shared across the TUI surfaces. */
export interface PluginStats {
  /** Number of code plugins successfully loaded. */
  loaded: number;
  /** Number of plugin load errors. */
  errors: number;
}

/**
 * Compute the shared plugin counts for a manager or an already-projected
 * discovery object. Returns `undefined` for a missing/unknown input so the
 * caller can keep its honest failure state.
 */
export function pluginStats(
  input: PluginManager | SidePanelPlugins | null | undefined,
): PluginStats | undefined {
  if (input == null) return undefined;
  // A loaded plugin manager: count from its live maps.
  if (typeof input === "object" && "plugins" in input && input.plugins instanceof Map) {
    const manager = input as PluginManager;
    return { loaded: manager.plugins.size, errors: manager.errors.length };
  }
  // An already-projected discovery object: pass the counts through.
  const projected = input as SidePanelPlugins;
  if (
    typeof projected.loaded === "number" &&
    Number.isFinite(projected.loaded) &&
    typeof projected.errors === "number" &&
    Number.isFinite(projected.errors)
  ) {
    return { loaded: projected.loaded, errors: projected.errors };
  }
  return undefined;
}
