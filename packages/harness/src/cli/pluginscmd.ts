/**
 * `two-brothers plugins` command.
 *
 * Extracted as a small BE-R5 slice.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { ParseArgsOptionsConfig } from "node:util";

import { commandUsage, renderCommandHelp } from "../clihelp.ts";
import { plainCliStyle, type CliStyle } from "../clistyle.ts";
import {
  normalizePluginSettings,
  PluginManager,
  pluginNameOf,
  type PluginDiagnosticEntry,
  type PluginErrorEntry,
} from "../plugins.ts";
import {
  installPlugin,
  PluginScaffoldError,
  scaffoldErrorExitCode,
  scaffoldPlugin,
} from "../pluginscaffold.ts";
import {
  HELP_OPTIONS,
  isHelpRequested,
  parseCommandArgs,
  pluginSelectionForCli,
  pluginsDirForCli,
  sessionsDirForCli,
  type CliIO,
} from "./args.ts";

/** Mirrors `PLUGIN_FILE_RE` in `plugins.ts`: code plugin file name. */
export const PLUGIN_FILE_NAME = /^[a-z0-9_]+\.(?:ts|mts|mjs)$/;

const PLUGINS_OPTIONS = {
  "plugins-dir": { type: "string" as const },
  "sessions-dir": { type: "string" as const },
  name: { type: "string" as const },
  force: { type: "boolean" as const, default: false },
  "dry-run": { type: "boolean" as const, default: false },
  json: { type: "boolean" as const, default: false },
  all: { type: "boolean" as const, default: false },
  ...HELP_OPTIONS,
} satisfies ParseArgsOptionsConfig;

interface PluginsListCodeEntry {
  name: string;
  enabled: boolean;
  description: string;
  file: string;
  toolsByScope: Record<string, string[]>;
  options: Record<string, unknown>;
}

interface PluginsListUnselectedEntry {
  name: string;
  file: string;
}

interface PluginsListBundleEntry {
  name: string;
  description: string;
  version: string;
  commands: boolean;
  skills: boolean;
}

interface PluginsListReport {
  directory: string;
  settingsFile: string;
  selected: string[];
  missing: string[];
  code: PluginsListCodeEntry[];
  unselected: PluginsListUnselectedEntry[];
  bundles: PluginsListBundleEntry[];
  errors: PluginErrorEntry[];
  diagnostics: PluginDiagnosticEntry[];
  ok: boolean;
}

/** Shared `plugins` subcommand usage diagnostic: exit 2. */
function pluginsUsageError(message: string, io: CliIO): number {
  io.error(`[error] ${message}`);
  io.error(`Usage: ${commandUsage("plugins")}`);
  io.error("Run 'two-brothers plugins --help'.");
  return 2;
}

/**
 * Scan `<dir>` for discovered code plugin files without importing any code.
 * Mirrors `PLUGIN_FILE_NAME` / `PLUGIN_FILE_RE` in `plugins.ts` (2026-12-02):
 * a read-only filesystem glance, never a module load. Only regular directory
 * entries count, matching the loader's `entry.isFile()` filter (a symlinked
 * plugin file is not discovered by the loader either).
 */
function scanPluginsDir(dir: string): {
  codeFiles: Array<{ name: string; file: string }>;
} {
  const codeFiles: Array<{ name: string; file: string }> = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return { codeFiles };
  }
  for (const entry of entries) {
    if (!entry.isFile() || !PLUGIN_FILE_NAME.test(entry.name)) continue;
    const full = path.join(dir, entry.name);
    codeFiles.push({ name: pluginNameOf(full), file: path.resolve(full) });
  }
  codeFiles.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { codeFiles };
}

async function buildPluginsReport(
  values: Record<string, any>,
): Promise<PluginsListReport> {
  const dir = pluginsDirForCli(values);
  const sessionsDir = sessionsDirForCli(values);
  const selection = pluginSelectionForCli(values);
  const selectedNames = normalizePluginSettings(selection).map((entry) => pluginNameOf(entry.path));
  const selectedNameSet = new Set(selectedNames);
  const settingsFile = path.join(sessionsDir, "settings.json");

  const manager = await PluginManager.create(dir, selection, {
    selectedOnly: values.all !== true,
  });
  const described = manager.describe();
  const errors = [...manager.errors];
  const diagnostics = [...manager.diagnostics];

  const loadedPluginNames = new Set(manager.plugins.keys());
  const errorNames = new Set(errors.map((entry) => entry.plugin));
  const bundleNames = new Set(manager.bundles.keys());

  const scanned = scanPluginsDir(dir);

  const missing = selectedNames.filter(
    (name) => !loadedPluginNames.has(name) && !bundleNames.has(name) && !errorNames.has(name),
  );

  const unselected = scanned.codeFiles.filter(
    (file) => !loadedPluginNames.has(file.name) && !errorNames.has(file.name),
  );

  const code: PluginsListCodeEntry[] = described.plugins
    .filter((plugin) => plugin.kind === "code")
    .map((plugin) => ({
      name: plugin.name,
      enabled: selectedNameSet.has(plugin.name),
      description: plugin.description,
      file: path.resolve(path.join(dir, `${plugin.name}`)),
      toolsByScope: plugin.toolsByScope,
      options: plugin.options,
    }));

  // Use the real loaded plugin paths when available.
  for (const entry of code) {
    const loaded = manager.plugins.get(entry.name);
    if (loaded) entry.file = path.resolve(loaded.path);
  }
  code.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const bundles: PluginsListBundleEntry[] = [...manager.bundles.values()]
    .map((bundle) => ({
      name: bundle.name,
      description: bundle.description,
      version: bundle.version,
      commands: bundle.commandsDir !== null,
      skills: bundle.skillsDir !== null,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const ok = errors.length === 0 && missing.length === 0;
  return {
    directory: path.resolve(dir),
    settingsFile: path.resolve(settingsFile),
    selected: selectedNames,
    missing,
    code,
    unselected: unselected.map((file) => ({ name: file.name, file: file.file })),
    bundles,
    errors,
    diagnostics,
    ok,
  };
}

function renderPluginsListHuman(report: PluginsListReport, style: CliStyle): string[] {
  const lines: string[] = [];
  lines.push(`plugins directory: ${report.directory}`);
  lines.push(`settings: ${report.settingsFile}`);
  if (report.selected.length > 0) {
    lines.push(`selected: ${report.selected.join(", ")}`);
  } else {
    lines.push("selected: (none)");
  }
  if (report.code.length === 0) {
    lines.push("code plugins: (none)");
  } else {
    lines.push("code plugins:");
    for (const plugin of report.code) {
      const state = plugin.enabled ? style.paint("success", "enabled") : style.paint("muted", "disabled");
      const tools = (["shared", "senior", "junior"] as const)
        .map((scope) => `${scope}=${plugin.toolsByScope[scope]?.length ?? 0}`)
        .join(", ");
      const desc = plugin.description ? ` — ${plugin.description}` : "";
      lines.push(`  ${state} ${plugin.name} [${tools}] ${plugin.file}${desc}`);
    }
  }
  if (report.unselected.length > 0) {
    lines.push("unselected:");
    for (const plugin of report.unselected) {
      lines.push(
        `  ${style.paint("muted", "unselected")} ${plugin.name} ${plugin.file} (not loaded; enable in web Settings)`,
      );
    }
  }
  if (report.bundles.length > 0) {
    lines.push("bundles:");
    for (const bundle of report.bundles) {
      const surfaces = [bundle.commands ? "commands" : null, bundle.skills ? "skills" : null]
        .filter((value): value is string => value !== null)
        .join(", ");
      const version = bundle.version ? ` v${bundle.version}` : "";
      const desc = bundle.description ? ` — ${bundle.description}` : "";
      lines.push(`  ${bundle.name}${version}${surfaces ? ` [${surfaces}]` : ""}${desc}`);
    }
  }
  for (const missing of report.missing) {
    lines.push(style.paint("warning", `[missing] selected plugin "${missing}" was not found`));
  }
  for (const entry of report.errors) {
    lines.push(style.paint("error", `[error] ${entry.plugin}: ${entry.error}`));
  }
  for (const entry of report.diagnostics) {
    lines.push(style.paint("warning", `[note] ${entry.plugin}: ${entry.message}`));
  }
  return lines;
}

function renderPluginsCheckHuman(report: PluginsListReport, style: CliStyle, allMode: boolean): string[] {
  const summary =
    `plugins check: ${report.code.length} code plugin(s), ${report.bundles.length} bundle(s), ` +
    `${report.errors.length} error(s), ${report.missing.length} missing selection(s)`;
  const lines = [report.ok ? style.paint("success", summary) : style.paint("error", summary)];
  if (allMode) {
    lines.push(style.paint("muted", "[note] --all: every discovered code plugin was imported"));
  }
  for (const missing of report.missing) {
    lines.push(style.paint("warning", `[warn] selected plugin "${missing}" was not found`));
  }
  for (const entry of report.errors) {
    lines.push(style.paint("error", `[error] ${entry.plugin}: ${entry.error}`));
  }
  for (const entry of report.diagnostics) {
    lines.push(style.paint("warning", `[note] ${entry.plugin}: ${entry.message}`));
  }
  return lines;
}

function pluginsScaffoldError(err: unknown, io: CliIO): number {
  if (err instanceof PluginScaffoldError) {
    const code = scaffoldErrorExitCode(err.code);
    io.error(`[error] ${err.message}`);
    return code;
  }
  const message = err instanceof Error ? err.message : String(err);
  io.error(`[error] ${message}`);
  return 1;
}

export async function doPlugins(
  argv: string[],
  io: CliIO,
  style: CliStyle = plainCliStyle,
): Promise<number> {
  const parsed = parseCommandArgs(argv, PLUGINS_OPTIONS, "plugins", io, true);
  if (parsed === null) return 2;
  const { values, positionals } = parsed;
  if (isHelpRequested(values)) {
    io.log(renderCommandHelp("plugins", style));
    return 0;
  }
  const subcommand = positionals[0];
  if (subcommand === undefined) {
    return pluginsUsageError(
      "no subcommand: plugins <list|check|scaffold|install> [flags]",
      io,
    );
  }
  if (
    subcommand !== "list" &&
    subcommand !== "check" &&
    subcommand !== "scaffold" &&
    subcommand !== "install"
  ) {
    return pluginsUsageError(
      `unexpected argument '${subcommand}' (plugins takes 'list', 'check', 'scaffold', or 'install')`,
      io,
    );
  }

  if (subcommand === "scaffold") {
    if (positionals.length < 2) {
      return pluginsUsageError("plugins scaffold requires <name>", io);
    }
    if (positionals.length > 2) {
      return pluginsUsageError(`unexpected argument: ${positionals.slice(2).join(" ")}`, io);
    }
    const name = positionals[1];
    try {
      const result = scaffoldPlugin({
        name,
        pluginsDir: typeof values["plugins-dir"] === "string" ? values["plugins-dir"] : undefined,
        cwd: process.cwd(),
        force: values.force === true,
      });
      if (values.json === true) {
        io.log(JSON.stringify({ path: result.path, kind: "code", created: result.created }));
      } else {
        io.log(`created plugin scaffold: ${result.path}`);
      }
      return 0;
    } catch (err) {
      return pluginsScaffoldError(err, io);
    }
  }

  if (subcommand === "install") {
    if (positionals.length < 2) {
      return pluginsUsageError("plugins install requires <source>", io);
    }
    if (positionals.length > 2) {
      return pluginsUsageError(`unexpected argument: ${positionals.slice(2).join(" ")}`, io);
    }
    const source = positionals[1];
    try {
      const result = installPlugin({
        source,
        pluginsDir: typeof values["plugins-dir"] === "string" ? values["plugins-dir"] : undefined,
        cwd: process.cwd(),
        name: typeof values.name === "string" ? values.name : undefined,
        force: values.force === true,
        dryRun: values["dry-run"] === true,
      });
      if (values.json === true) {
        io.log(
          JSON.stringify({
            target: result.target,
            kind: result.kind,
            copied: result.copied,
          }),
        );
      } else {
        const verb = result.copied ? "installed" : "would install";
        const kindLabel = result.kind === "bundle" ? "bundle" : "plugin";
        io.log(`${verb} ${kindLabel}: ${result.target}`);
      }
      return 0;
    } catch (err) {
      return pluginsScaffoldError(err, io);
    }
  }

  if (positionals.length > 1) {
    return pluginsUsageError(`unexpected argument: ${positionals.slice(1).join(" ")}`, io);
  }
  if (subcommand === "list" && values.all === true) {
    return pluginsUsageError("plugins list does not accept --all (use plugins check --all)", io);
  }
  const report = await buildPluginsReport(values);
  const jsonMode = values.json === true;
  if (jsonMode) {
    io.log(JSON.stringify(report));
  } else if (subcommand === "list") {
    for (const line of renderPluginsListHuman(report, style)) io.log(line);
  } else {
    for (const line of renderPluginsCheckHuman(report, style, values.all === true)) io.log(line);
  }
  if (subcommand === "check") return report.ok ? 0 : 1;
  return 0;
}

// --------------------------------------------------------------------------- //
// doctor: local environment + provider diagnostics
// --------------------------------------------------------------------------- //

/**
 * The config flags `doctor` resolves (a focused subset of the shared run
 * flags: diagnostics read the provider, endpoints, models and wire kinds, and
 * nothing else). `--timeout` doubles as the endpoint-probe timeout below.
 */

// --------------------------------------------------------------------------- //
// config: the resolved configuration, with per-field provenance
// --------------------------------------------------------------------------- //

/**
 * The config command's flags: the provider subset `doctor` accepts plus the
 * store location and `--json`. It resolves exactly like `run` (flags > env >
 * defaults) and layers the persisted settings/presets from `<sessions-dir>`
 * for the serve path.
 */
// --------------------------------------------------------------------------- //
// completions: shell completion scripts from the clihelp catalog
// --------------------------------------------------------------------------- //

