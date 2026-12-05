import { pluginStats } from "./pluginstats.ts";
/**
 * Pure renderer for the TUI `/plugins` command.
 *
 * Reports the effective plugin state for the current TUI session: loaded code
 * plugins, active declarative bundles, the resolved strict-opt-in selection, and
 * load/binding diagnostics. The output is bounded plain text (no raw SGR) so it
 * can be appended as transcript notices like `/keys show`.
 */
import { clipDisplay } from "../screen.ts";
import type { PluginDiagnosticEntry, PluginErrorEntry, PluginManager } from "../../plugins.ts";
import type { PluginSelection } from "../../settings_store.ts";
import type { CommandCatalog } from "../../commands.ts";
import type { SkillCatalog } from "../../skills.ts";

/** Max diagnostics rendered before truncating with a `+N more` line. */
export const PLUGIN_VIEW_MAX_DIAGNOSTICS = 8;

/** Plain-data input for the renderer (kept small and pure). */
export interface PluginsViewInput {
  /** Effective manager, or null when plugin discovery failed at startup. */
  manager: PluginManager | null;
  /** Resolved strict-opt-in selection for this session. */
  selection: PluginSelection;
  /** Discovered command catalog (for bundle command counts). */
  commands?: CommandCatalog;
  /** Discovered skill catalog (for bundle skill counts). */
  skills?: SkillCatalog;
  /** Startup load diagnostics captured when the manager is unavailable. */
  startupDiagnostics?: readonly (PluginDiagnosticEntry | PluginErrorEntry | string)[];
}

interface NormalizedDiagnostic {
  plugin: string;
  message: string;
}

function normalizeDiagnostic(
  entry: PluginDiagnosticEntry | PluginErrorEntry | string,
): NormalizedDiagnostic {
  if (typeof entry === "string") return { plugin: "", message: entry };
  if ("error" in entry) return { plugin: entry.plugin, message: entry.error };
  return { plugin: entry.plugin, message: entry.message };
}

function selectionName(entry: PluginSelection[number]): string {
  return typeof entry === "string" ? entry : entry.path;
}

function clipLine(text: string, width: number): string {
  const safeWidth = Number.isFinite(width) && width > 0 ? Math.floor(width) : 1;
  return clipDisplay(text, safeWidth);
}

function countBundleCommands(bundleName: string, commands: CommandCatalog | undefined): number | undefined {
  if (!commands) return undefined;
  const prefix = `${bundleName}:`;
  let count = 0;
  for (const command of commands.commands) {
    if (command.name.startsWith(prefix)) count += 1;
  }
  return count;
}

function isWithinDir(dir: string, file: string): boolean {
  const normalizedDir = dir.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const normalizedFile = file.replace(/\\/g, "/").toLowerCase();
  return normalizedFile === normalizedDir || normalizedFile.startsWith(`${normalizedDir}/`);
}

function countBundleSkills(
  bundle: { skillsDir: string | null },
  skills: SkillCatalog | undefined,
): number | undefined {
  if (!skills || bundle.skillsDir === null) return bundle.skillsDir === null ? undefined : 0;
  let count = 0;
  for (const skill of skills.skills) {
    if (isWithinDir(bundle.skillsDir, skill.file)) count += 1;
  }
  return count;
}

function bundleSurfaces(
  bundle: { commandsDir: string | null; skillsDir: string | null },
  commandCount: number | undefined,
  skillCount: number | undefined,
): string {
  const parts: string[] = [];
  if (bundle.commandsDir !== null) {
    parts.push(commandCount === undefined ? "commands" : `commands ${commandCount}`);
  }
  if (bundle.skillsDir !== null) {
    parts.push(skillCount === undefined ? "skills" : `skills ${skillCount}`);
  }
  return parts.length > 0 ? parts.join(", ") : "no surfaces";
}

/**
 * Render the effective plugin state as bounded, plain-text lines.
 *
 * Pure and width-safe: no I/O, no mutation, no raw SGR. Each line is clipped to
 * `width` columns.
 */
export function renderPluginsView(input: PluginsViewInput, width: number): string[] {
  const lines: string[] = [];
  const push = (text: string): void => {
    lines.push(clipLine(text, width));
  };

  const { manager, selection } = input;
  const selectionNames = selection.map(selectionName);

  if (manager === null) {
    push("plugins: discovery failed");
    push("plugin dir: (unavailable)");
    push(
      selectionNames.length > 0
        ? `selection: ${selectionNames.join(", ")} (code plugins are strict opt-in)`
        : "selection: none selected (code plugins are strict opt-in)",
    );
    const diagnostics = (input.startupDiagnostics ?? []).map(normalizeDiagnostic);
    if (diagnostics.length === 0) {
      push("no plugins loaded");
    } else {
      renderDiagnostics(lines, diagnostics, width, push);
    }
    return lines;
  }

  const loadedPlugins = [...manager.plugins.values()].sort((a, b) => a.name.localeCompare(b.name));
  const bundles = [...manager.bundles.values()].sort((a, b) => a.name.localeCompare(b.name));
  const errorCount = manager.errors.length;

  const ps = pluginStats(manager);
  push(`plugins: ${ps?.loaded ?? loadedPlugins.length} loaded · ${ps?.errors ?? errorCount} error(s) · ${manager.pluginsDir || "default plugins directory"}`);
  push(
    selectionNames.length > 0
      ? `selection: ${selectionNames.join(", ")} (code plugins are strict opt-in)`
      : "selection: none selected (code plugins are strict opt-in)",
  );

  if (loadedPlugins.length === 0 && bundles.length === 0) {
    push("no plugins loaded");
  } else {
    for (const plugin of loadedPlugins) {
      const toolCount = plugin.tools.length;
      const hookCount = plugin.hooks.length;
      push(`plugin: ${plugin.name} · ${toolCount} tool(s) · ${hookCount} hook(s)`);
    }
    for (const bundle of bundles) {
      const commandCount = countBundleCommands(bundle.name, input.commands);
      const skillCount = countBundleSkills(bundle, input.skills);
      const version = bundle.version.trim() !== "" ? ` v${bundle.version}` : "";
      push(`bundle: ${bundle.name}${version} · ${bundleSurfaces(bundle, commandCount, skillCount)}`);
    }
  }

  const diagnostics = [
    ...manager.errors.map(normalizeDiagnostic),
    ...manager.diagnostics.map(normalizeDiagnostic),
  ];
  renderDiagnostics(lines, diagnostics, width, push);

  return lines;
}

function renderDiagnostics(
  lines: string[],
  diagnostics: readonly NormalizedDiagnostic[],
  width: number,
  push: (text: string) => void,
): void {
  if (diagnostics.length === 0) return;
  const limit = PLUGIN_VIEW_MAX_DIAGNOSTICS;
  const shown = diagnostics.slice(0, limit);
  push(`diagnostics: ${diagnostics.length}`);
  for (const entry of shown) {
    const prefix = entry.plugin ? `[${entry.plugin}] ` : "";
    push(`  - ${prefix}${entry.message}`);
  }
  if (diagnostics.length > shown.length) {
    push(`  +${diagnostics.length - shown.length} more`);
  }
}
