/**
 * Shared run/chat runtime helpers.
 *
 * Extracted as a BE-R5 slice. Grows incrementally as core commands are split.
 */
import type { Config } from "../config.ts";
import type { RoleEndpoint } from "../runtime.ts";
import { SharedContext } from "../context.ts";
import { SessionError, SessionStore, restoreContextResult, sessionRecoveryWarning } from "../session.ts";
import type { CliIO } from "./args.ts";
import { discoverSkills, type SkillCatalog } from "../skills.ts";
import { bundleSkillRoots, mergeBundleSkills } from "../pluginbundle.ts";
import { PluginManager, type PluginBindings } from "../plugins.ts";
import type { PluginSelection } from "../settings_store.ts";
import type { Tool } from "../provider.ts";
import type { ToolScopes } from "../harness.ts";
import { pluginsDirForCli, pluginSelectionForCli, skillsRootsForCli } from "./args.ts";


export function openSession(cfg: Config, io: CliIO): SharedContext {
  if (!cfg.sessionFile) return new SharedContext();
  const store = new SessionStore(cfg.sessionFile);
  if (store.exists() && !cfg.resume) {
    throw new SessionError(
      `session file already exists: ${cfg.sessionFile} ` +
        "(use --resume to continue it, or delete it to start a new session)",
    );
  }
  if (cfg.resume) {
    if (store.exists()) {
      const restored = restoreContextResult(store);
      // A torn final line (crash mid-append) is repaired by the resume path;
      // surface it once on stderr, never on machine stdout.
      if (restored.recovered) {
        io.error(`[warn] ${sessionRecoveryWarning(cfg.sessionFile, restored)}`);
      }
      return restored.context;
    }
    io.error(`[warn] no session to resume at ${cfg.sessionFile}; starting a new session`);
    return new SharedContext(store);
  }
  return new SharedContext(store);
}


export function cliEndpoints(cfg: Config): { senior: RoleEndpoint; junior: RoleEndpoint } | undefined {
  if (!cfg.seniorBaseUrl && !cfg.seniorApiKey && !cfg.juniorBaseUrl && !cfg.juniorApiKey) {
    return undefined;
  }
  return {
    senior: {
      provider: cfg.provider,
      baseUrl: cfg.seniorBaseUrl,
      apiKey: cfg.seniorApiKey,
      model: cfg.seniorModel,
    },
    junior: {
      provider: cfg.provider,
      baseUrl: cfg.juniorBaseUrl,
      apiKey: cfg.juniorApiKey,
      model: cfg.juniorModel,
    },
  };
}

export interface CliRunResources {
  /** Loaded plugin manager, or null when discovery failed (fail-soft). */
  plugins: PluginManager | null;
  /**
   * The effective plugin selection this process bound with: the persisted
   * `<sessionsDir>/settings.json` list + env overlay, through the shared
   * resolver `serve` uses. Strict opt-in — a plugin not named here was never
   * imported (and never executed).
   */
  pluginSelection: PluginSelection;
  /** Discovered skills (possibly empty; diagnostics ride along). */
  skills: SkillCatalog;
}

/**
 * Load the CLI's plugins and skills once per process (run = one; chat =
 * shared by every turn). Fail-soft by contract: a missing/broken plugins
 * directory never blocks a run, and diagnostics are printed only under
 * `--verbose` so normal output stays byte-stable.
 *
 * Plugin loading is strict opt-in and server-parity: the manager imports
 * only the plugins named by the persisted `<sessionsDir>/settings.json`
 * selection (+ the `TWO_BROTHERS_PLUGINS_*` env overlay) — code files merely
 * discovered in the plugins directory are never imported or executed. There
 * are deliberately no `--plugin` flags: the persisted list (via web Settings
 * or `PUT /api/settings`, or the env overlay) is the only opt-in. Active
 * declarative plugin bundles contribute their skills roots after the
 * operator roots, so an operator skill shadows a same-named bundle skill, and
 * bundle markdowns over the 64 KiB cap are skipped — the catalog is folded by
 * `mergeBundleSkills`, exactly like `serve`.
 */
export async function loadRunResources(
  cfg: Config,
  values: Record<string, any>,
  io: CliIO,
): Promise<CliRunResources> {
  const dir = pluginsDirForCli(values);
  const pluginSelection = pluginSelectionForCli(values);
  let plugins: PluginManager | null = null;
  try {
    plugins = await PluginManager.create(dir, pluginSelection, { selectedOnly: true });
  } catch (exc) {
    if (cfg.verbose) {
      const message = exc instanceof Error ? exc.message : String(exc);
      io.error(`[plugin] cannot load ${dir}: ${message}`);
    }
  }
  const operatorSkillRoots = skillsRootsForCli(values);
  // The same fold `serve` uses: the bundle roots ride after the operator roots
  // (operator shadows bundle) and bundle markdowns over the 64 KiB cap skip
  // fail-soft, so all three surfaces agree on the catalog.
  const skills = mergeBundleSkills(
    discoverSkills(operatorSkillRoots),
    plugins?.bundles.values() ?? [],
  );
  if (cfg.verbose) {
    for (const entry of plugins?.errors ?? []) io.error(`[plugin] ${entry.plugin}: ${entry.error}`);
    for (const entry of plugins?.diagnostics ?? []) {
      io.error(`[plugin] ${entry.plugin}: ${entry.message}`);
    }
    if (plugins !== null && plugins.plugins.size > 0) {
      io.error(`[plugin] ${plugins.plugins.size} loaded from ${dir}`);
    }
    if (plugins !== null && plugins.bundles.size > 0) {
      io.error(`[plugin] ${plugins.bundles.size} bundle(s) active`);
    }
    for (const line of skills.diagnostics) io.error(`[skills] ${line}`);
    if (skills.skills.length > 0) {
      const bundleRoots = bundleSkillRoots(plugins?.bundles.values() ?? []);
      io.error(
        `[skills] ${skills.skills.length} discovered from ` +
          [...operatorSkillRoots, ...bundleRoots].join(", "),
      );
    }
  }
  return { plugins, pluginSelection, skills };
}

/**
 * Fold a binding pass's scope buckets into the MCP-derived `toolScopes`
 * registry. A `shared` plugin tool joins both belts; `senior` / `junior`
 * tools stay on their own side (legacy positional roles already bucketed as
 * shared by `effectiveToolScope`). Empty buckets are dropped so the harness
 * keeps its "no scopes configured" defaults.
 */
export function mergePluginScopes(
  scopes: ToolScopes,
  bindings: PluginBindings,
): ToolScopes {
  const merge = (current: Tool[] | undefined, extra: Tool[]): Tool[] | undefined => {
    const merged = [...(current ?? []), ...extra];
    return merged.length > 0 ? merged : undefined;
  };
  return {
    shared: merge(scopes.shared, bindings.toolsByScope.shared),
    senior: merge(scopes.senior, bindings.toolsByScope.senior),
    junior: merge(scopes.junior, bindings.toolsByScope.junior),
  };
}

