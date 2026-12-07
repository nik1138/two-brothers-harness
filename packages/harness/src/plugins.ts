/**
 * Local plugin system: `plugins/` tool modules for the two brothers.
 * Ports the original prototype's plugin module (removed 2026-11-04; see git
 * history — see docs/plugins.md).
 *
 * A plugin is a single trusted-by-operator ES module dropped into `plugins/`
 * (repo root by default) exposing `register(ctx)`. Plugin tools run through the
 * bounded harness path and runtime-event history, but their in-process code is
 * not workspace-confined. Model-facing mutation therefore defaults to external
 * and requires the harness operator broker; a plugin must explicitly declare a
 * read/display-only handler as non-mutating.
 *
 * **Tool scope is shared by default** (owner decision 2026-11-03:
 * adding a plugin makes it work for both agents). `add_tool` can opt a tool
 * into one scope explicitly — `{ scope: "senior" | "junior" }` — and the
 * declared scope is recorded on the registered tool so a scope-aware caller
 * (the `toolScopes` registry) can route it. The legacy positional `role`
 * argument still works: it is validated, mapped onto `scope` for inspection
 * and flagged with a deprecation note in `ctx.diagnostics` (never an error),
 * but it does not change assignment — `effectiveToolScope` keeps such tools
 * shared, so the owner decision is not silently reversed for existing
 * plugin sources.
 *
 * Three additive capabilities ride on top (research notes:
 * research/harnesses/plugins-{pi,kimi-code,deepseek-harness,opencode}.md):
 *
 * - **Hooks** (`on_hook`): `session_start`, `session_end`,
 *   `before_tool_call`, `after_tool_call`, dispatched in registration order
 *   through the pure `dispatchHook` helper. Dispatch is fail-soft — a throwing
 *   handler lands in `ctx.diagnostics` and never propagates — and a deny is
 *   monotonic: once a `before_tool_call` handler vetoes, later handlers cannot
 *   un-veto. Hooks are stored per plugin context, so a broken plugin cannot
 *   break another plugin's handlers.
 * - **Options + manifest**: settings entries may be a bare plugin path/name
 *   (`string`, the historical shape) or `{ path, options }`. Options are
 *   checked against an optional exported `configSchema` (the JSON-Schema
 *   subset from `toolschema.ts`); a rejected options object produces a
 *   diagnostic and the plugin still loads with `options = {}`. An optional
 *   exported `manifest` object is recorded (its `description` is the last
 *   fallback for the plugin description).
 * - **MCP server declarations** (`ctx.add_mcp_server(name, config)`, or an
 *   exported `mcpServers` object on the module): a declaration is shaped
 *   exactly like one `--mcp-config` `mcpServers` entry (stdio
 *   `command`/`args`/`env`/`cwd` or streamable-HTTP `url`/`headers`, plus the
 *   optional per-server `role`, default `junior`). Declarations are collected
 *   per run (`collectPluginMcpServers`, `PluginBindings.mcpServers`) and
 *   merged under the configured file by `mergeMcpConfig` (`src/mcp.ts`): a
 *   configured entry wins a name collision, then the first plugin to claim
 *   the name. Never persisted — re-registered on every load, like pi
 *   (research/harnesses/plugins-pi.md R6).
 *
 * **Declarative bundles** (`src/pluginbundle.ts`): a `plugins/<name>/plugin.json`
 *   manifest declares a slash-command directory and/or a skills root that the
 *   existing discovery engines consume. Loading a bundle never imports or
 *   evaluates anything in its directory, bundle paths are realpath-confined,
 *   and a code plugin with the same name wins the collision. See
 *   `pluginbundle.ts` for the manifest contract.
 *
 * Structured tool arguments: a tool registered with `{ parameters }` gets its
 * model-supplied arguments validated by `validateToolArgs` (the
 * `src/toolschema.ts` subset validator) before its handler runs; invalid
 * arguments become a `plugin tool error: invalid arguments: …` result instead
 * of reaching the handler. Tools registered with the legacy `params_schema`
 * shorthand are not validated (the shorthand is lossy and intentionally
 * tolerant).
 *
 * Loading is **fail-soft**: a plugin that fails to import or register is
 * skipped, its error is logged and recorded in `errors` (surfaced through
 * `GET /api/plugins`), and never breaks server startup or a run. Tool names
 * must match `^[a-z0-9_-]{1,64}$` (`add_tool` throws a `PluginError` —
 * bounded text — otherwise); names colliding with the built-in workspace
 * tools are rejected at registration — built-ins always win. A tool name
 * claimed by two plugins resolves per run in `bindingsFor`: the first
 * loaded registration wins, later duplicates are skipped with a diagnostic
 * naming both plugins (within one plugin, duplicate names fail the load).
 *
 * The manager is created once at server startup (and reloaded after a
 * settings change carrying a `plugins` section, per the design doc). Importing
 * a module happens once per load; for every run the manager re-runs
 * `register` against a fresh context bound to *that run's* Workspace, so
 * parallel runs never share plugin state and every file access is confined
 * and approval-gated through the workspace the run already uses.
 *
 * TS divergences from the Python contract (documented, the wire/API-visible
 * behavior is unchanged):
 * - Plugin files are ES modules: `[a-z0-9_]+` + `.ts`/`.mts`/`.mjs`, loaded
 *   with a plain dynamic `import()` (per the BACKLOG decision: plain dynamic
 *   import for single-process use; `.ts` needs the engines floor Node
 *   >= 22.19, where native type stripping is on by default). `.js`/`.cjs` are
 *   skipped — without a package.json `type` their module kind is ambiguous.
 *   `.ts` files under a `type`-less package.json are reparsed as ESM by Node
 *   with a one-line warning — prefer `.mts`, or give the plugins directory a
 *   `{"type": "module"}` package.json (the repo example uses `notes.mts`).
 *   `reload()` re-imports with a `?v=N` query so changed files are picked up
 *   (ESM caches by URL, like Python pops `sys.modules`).
 * - `register(ctx)` may be sync or async; `PluginManager.toolsFor` /
 *   `bindingsFor` are async because dynamic import is (the prototype's load is sync).
 * - `params_schema` has no runtime signature introspection to feed (no
 *   model adapter), so it IS the tool's argument spec: either a full JSON
 *   Schema (`{type: "object", properties: {...}}`) or the prototype-style
 *   shorthand `name -> type-name`, translated to string-typed properties so
 *   the example plugin reads identically in both ports.
 * - There is no module-docstring fallback for the plugin description (JS
 *   modules carry no docstrings) — use `ctx.set_description(...)`; an
 *   exported `description` string, then `manifest.description`, is honored as
 *   the fallback instead.
 * - `register(ctx)` keeps its single-argument signature: per-plugin settings
 *   arrive on `ctx.options` (validated against the module's exported
 *   `configSchema` when it declares one) instead of a second argument.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { isValidMcpServerName, mcpServerSpecIssue } from "./mcp.ts";
import { discoverPluginBundles, type LoadedPluginBundle } from "./pluginbundle.ts";
import type { Tool, ToolMutability } from "./provider.ts";
import { validateArgs, type JsonSchemaSubset } from "./toolschema.ts";
import type { Workspace, WorkspaceResult } from "./workspace.ts";

/** Raised for plugin contract violations (bad tool name, role, ...). */
export class PluginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginError";
  }
}

interface NormalizedAddTool {
  optionsForm: boolean;
  description: string;
  parameters?: JsonSchemaSubset;
  scope?: ToolScope;
  timeoutMs?: number;
  mutability?: PluginToolMutability;
}

/** Plugins cannot claim the Workspace-owned confinement/approval boundary. */
export type PluginToolMutability = Exclude<ToolMutability, "workspace">;

/**
 * Tell `add_tool`'s two call shapes apart and validate the options form.
 * A string (or omitted) third argument is the legacy positional description;
 * an object is the options form introduced with per-role scoping. Malformed
 * options throw PluginError, which the fail-soft loader turns into a skipped
 * plugin — exactly like a bad role did before.
 */
function normalizeAddToolOptions(
  value: string | AddToolOptions | null | undefined,
): NormalizedAddTool {
  if (typeof value === "string" || value === undefined || value === null) {
    return { optionsForm: false, description: typeof value === "string" ? value : "" };
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new PluginError("add_tool options must be an object");
  }
  const parameters = value.parameters;
  if (
    parameters !== undefined &&
    (typeof parameters !== "object" || parameters === null || Array.isArray(parameters))
  ) {
    throw new PluginError("add_tool options.parameters must be a JSON-schema object");
  }
  const scope = value.scope;
  if (scope !== undefined && !TOOL_SCOPES.includes(scope)) {
    throw new PluginError(`unknown scope: ${JSON.stringify(scope)} (use shared|senior|junior)`);
  }
  const timeoutMs = value.timeoutMs;
  if (
    timeoutMs !== undefined &&
    (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0)
  ) {
    throw new PluginError("add_tool options.timeoutMs must be a positive number of milliseconds");
  }
  const mutability = value.mutability;
  if (mutability !== undefined && mutability !== "none" && mutability !== "external") {
    throw new PluginError(
      `add_tool options.mutability must be none|external (got ${JSON.stringify(mutability)})`,
    );
  }
  return {
    optionsForm: true,
    description: typeof value.description === "string" ? value.description : "",
    parameters: parameters as JsonSchemaSubset | undefined,
    scope,
    timeoutMs,
    mutability,
  };
}

// ``Workspace.asTools()`` names — kept in sync manually; a plugin tool with
// one of these names is rejected so built-ins always win.
export const BUILTIN_TOOL_NAMES: ReadonlySet<string> = new Set([
  "workspace_read_file",
  "workspace_list_dir",
  "workspace_search_text",
  "workspace_write_file",
  "workspace_edit_file",
  "workspace_delete_file",
  "workspace_run_shell",
]);

const PLUGIN_FILE_RE = /^[a-z0-9_]+\.(?:ts|mts|mjs)$/;
/** Tool-name grammar enforced by `add_tool` (same alphabet as MCP server names). */
const TOOL_NAME_RE = /^[a-z0-9_-]{1,64}$/;
const ROLES = ["senior", "junior"] as const;
type Role = (typeof ROLES)[number];

/** Where a tool may be offered: both brothers, or exactly one of them. */
export const TOOL_SCOPES = ["shared", "senior", "junior"] as const;
export type ToolScope = (typeof TOOL_SCOPES)[number];

/** Cap for the serialized `configSchema` reported by `describe()` (chars). */
export const DESCRIBE_SCHEMA_MAX_CHARS = 8192;

/** One bounded line of plugin-facing text (diagnostics, error detail). */
const PLUGIN_TEXT_MAX_CHARS = 500;

function clipPluginText(text: string): string {
  return text.length <= PLUGIN_TEXT_MAX_CHARS
    ? text
    : `${text.slice(0, PLUGIN_TEXT_MAX_CHARS)}…`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A plugin tool handler: receives the model's arguments and an `AbortSignal`
 * as an optional second argument. The signal is the run's cancellation
 * channel (aborted when the operator cancels the turn) combined with the
 * tool's cooperative deadline (aborted when the declared or default
 * `timeoutMs` expires), so a handler that watches the signal can stop early
 * in both cases. A handler that starts a shell should pass the signal on to
 * `workspace_shell`.
 *
 * The boundary is cooperative: arbitrary in-process JS cannot be forcibly
 * killed, so a handler that neither settles nor reacts to its signal cannot
 * be stopped from the inside — the deadline only bounds how long the run
 * waits before the tool result reports `timed out after <ms> ms`.
 */
export type PluginToolHandler =
  (args: Record<string, unknown>, signal?: AbortSignal) => unknown;

/** One entry of the `errors` list surfaced through `GET /api/plugins`. */
export interface PluginErrorEntry {
  plugin: string;
  error: string;
}

/** A non-fatal note about a plugin (deprecation, rejected options, ...). */
export interface PluginDiagnosticEntry {
  plugin: string;
  message: string;
}

/**
 * One MCP server declaration contributed by a plugin.
 *
 * `config` has the shape of a single `--mcp-config` `mcpServers` entry
 * (`command`/`args`/`env`/`cwd` for stdio, `url`/`headers` for streamable
 * HTTP) plus the optional per-server `role` (`shared|senior|junior`, default
 * `junior`) and `timeoutMs`. `plugin` names the contributor so
 * `mergeMcpConfig` can explain a collision.
 */
export interface PluginMcpServer {
  /** The `mcpServers` key: `[a-z0-9_-]+`. */
  name: string;
  /** The declaration, ready to merge into `mcpServers`. */
  config: Record<string, unknown>;
  /** Name of the contributing plugin. */
  plugin: string;
}

/** Options form of `add_tool` (the positional form stays supported). */
export interface AddToolOptions {
  /** Model-facing description; `""` keeps the generated default. */
  description?: string;
  /**
   * The tool's argument schema. Declaring it opts the tool into dispatch-time
   * validation (`validateToolArgs`); it is also the schema sent to the model.
   */
  parameters?: JsonSchemaSubset;
  /**
   * Where the tool lands in the `toolScopes` registry. Omitted = `"shared"`,
   * the owner decision of 2026-11-03 (a plugin tool works for both brothers
   * unless it says otherwise).
   */
  scope?: ToolScope;
  /**
   * Mutation classification for the model-facing authorization boundary.
   * Omitted (including every legacy positional registration) = `external`,
   * requiring operator approval. Only an explicitly read/display-only handler
   * may declare `none`; plugin code is never Workspace-confined by registration.
   */
  mutability?: PluginToolMutability;
  /**
   * Cooperative deadline enforced around the handler, in milliseconds;
   * omitted = the 60 s default (`DEFAULT_PLUGIN_TOOL_TIMEOUT_MS`). The
   * handler's `AbortSignal` aborts when the deadline expires; a handler that
   * ignores the signal still surfaces as a `timed out after <ms> ms` tool
   * error once the deadline passes (the wait is bounded, the JS is not
   * killed).
   */
  timeoutMs?: number;
}

/** One tool recorded by a plugin's `register` call. */
export interface RegisteredTool {
  name: string;
  handler: PluginToolHandler;
  description: string;
  /** JSON Schema or Python-style `name -> type-name` shorthand (see header). */
  paramsSchema: Record<string, unknown>;
  /**
   * The declared scope. Omitted means `shared` (the owner decision of
   * 2026-11-03) — `add_tool` always sets it, but tools assembled by older
   * callers/tests may not. `toolsFor` returns every tool regardless; routing
   * is `effectiveToolScope(tool)` (see below), which honours an explicit
   * `{ scope }` opt-in and keeps legacy-role/default tools shared.
   */
  scope?: ToolScope;
  /** Omitted on legacy/manual records; the adapter fails closed to external. */
  mutability?: PluginToolMutability;
  /**
   * Provenance of `scope`:
   * - `"explicit"` — the plugin passed `{ scope }`: an opt-in, honoured.
   * - `"legacy-role"` — the deprecated positional `role`: mapped onto `scope`
   *   for inspection, but assignment stays `shared` so the owner decision
   *   (2026-11-03) is not silently reversed for existing plugin sources.
   * - `"default"` / absent — nothing declared: `shared`.
   */
  scopeSource?: "default" | "explicit" | "legacy-role";
  /**
   * Deprecated mirror of the positional `role` argument. Recorded for
   * plugin-source compatibility only; `scope` is authoritative.
   */
  role: Role;
  /**
   * The args schema declared through `AddToolOptions.parameters`, when any.
   * Present = dispatch-time validation is on; absent = tolerant (no check).
   */
  parameters?: JsonSchemaSubset;
  /**
   * Declared per-tool deadline in milliseconds, when any. Absent = the
   * dispatch-time default of 60 s (`DEFAULT_PLUGIN_TOOL_TIMEOUT_MS`).
   */
  timeoutMs?: number;
}

/**
 * The scope a tool is actually assigned to.
 *
 * An explicit `{ scope }` opt-in is honoured; a legacy positional `role` is
 * recorded on the tool but does not scope assignment (owner decision
 * 2026-11-03 — an existing source that says `"junior"` keeps working for both
 * brothers); everything else is `shared`.
 */
export function effectiveToolScope(tool: RegisteredTool): ToolScope {
  if (tool.scopeSource === "legacy-role") return "shared";
  return tool.scope ?? "shared";
}

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

/**
 * The minimal hook set shared by the researched harnesses (pi's `tool_call`,
 * kimi's `PreToolUse`/`SessionStart`, dsh's pre-execute tool hook and
 * opencode's `execute.before`). Deliberately small: every hook here has a
 * concrete control point in the cooperation loop.
 */
export const HOOK_NAMES = [
  "session_start",
  "session_end",
  "before_tool_call",
  "after_tool_call",
] as const;
export type HookName = (typeof HOOK_NAMES)[number];

export type HookRole = Role;

export interface SessionStartEvent {
  readonly session_id: string;
  /** Absolute workspace root when the run is workspace-bound, else null. */
  readonly workspace: string | null;
}

export interface SessionEndEvent {
  readonly session_id: string;
  /** Terminal run status (`completed`, `failed`, ...), caller-defined. */
  readonly status: string;
}

/**
 * Fires before a tool executes. `args` is mutable in place (a handler may
 * rewrite the arguments the tool will receive). Set `event.deny` or return
 * `{ deny }` to veto the call; a later handler can never clear a deny.
 */
export interface BeforeToolCallEvent {
  readonly role: HookRole;
  readonly tool: string;
  args: Record<string, unknown>;
  deny?: string;
}

/** Fires after a tool executed. `result` is mutable (redaction/rewrite). */
export interface AfterToolCallEvent {
  readonly role: HookRole;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  result: unknown;
}

export interface PluginHookEvents {
  session_start: SessionStartEvent;
  session_end: SessionEndEvent;
  before_tool_call: BeforeToolCallEvent;
  after_tool_call: AfterToolCallEvent;
}

/**
 * A hook result. Only `before_tool_call` consumes `deny`; the other hooks
 * observe/mutate the event in place and ignore a returned object.
 */
export type HookOutcome = void | { deny?: string };
export type HookHandler<K extends HookName = HookName> = (
  event: PluginHookEvents[K],
) => HookOutcome | Promise<HookOutcome>;

/** One handler, tagged with the plugin that registered it. */
export interface HookRegistration {
  readonly name: HookName;
  readonly plugin: string;
  readonly handler: HookHandler;
  /** The owning context's diagnostics sink; dispatch failures land here. */
  readonly diagnostics: string[];
  /** Extra live sink used by the run binding (a `PluginBindings.diagnostics` view). */
  readonly onError?: (message: string) => void;
}

/** Hooks are stored per plugin context and merged per run by name. */
export type HookRegistry = Record<HookName, HookRegistration[]>;

export interface HookDispatchResult {
  /** The monotonic veto: set by the first handler that denies. */
  deny?: string;
  /** Handler failures, in dispatch order; the same lines land in diagnostics. */
  errors: string[];
}

export function createHookRegistry(): HookRegistry {
  return {
    session_start: [],
    session_end: [],
    before_tool_call: [],
    after_tool_call: [],
  };
}

export function registerHook(registry: HookRegistry, registration: HookRegistration): void {
  registry[registration.name].push(registration);
}

/** Merge per-plugin hook lists in activation order, registration order within. */
export function collectHooks(contexts: Iterable<PluginContext>): HookRegistry {
  const registry = createHookRegistry();
  for (const ctx of contexts) {
    for (const registration of ctx._hooks) registerHook(registry, registration);
  }
  return registry;
}

/**
 * Flatten the MCP server declarations of a set of plugin contexts, in
 * iteration order (plugin activation order, then registration order within
 * one plugin — `ctx.add_mcp_server` calls before the module's exported
 * `mcpServers`).
 *
 * Duplicates are kept on purpose: a name contributed by two plugins is
 * resolved by `mergeMcpConfig` (`first wins` plus a diagnostic), so this
 * collection stays a faithful view of what the plugins asked for.
 */
export function collectPluginMcpServers(
  contexts: Iterable<PluginContext>,
): PluginMcpServer[] {
  const servers: PluginMcpServer[] = [];
  for (const ctx of contexts) {
    for (const server of ctx._mcpServers) servers.push(server);
  }
  return servers;
}

/**
 * Run every handler registered for `name`, in registration order.
 *
 * Fail-soft by design (a deliberate divergence from dsh, which fails loud):
 * a throwing or rejecting handler is recorded in the owning plugin context's
 * diagnostics — and returned in `errors` — and never propagates. Deny is
 * monotonic: once `event.deny` is set, a later handler clearing it (by
 * assignment or by returning `{ deny: undefined }`) is undone.
 *
 * The event object is the shared state: argument/result mutations are made in
 * place by handlers and read back by the caller.
 */
export async function dispatchHook<K extends HookName>(
  registry: HookRegistry,
  name: K,
  event: PluginHookEvents[K],
): Promise<HookDispatchResult> {
  const errors: string[] = [];
  for (const registration of registry[name] ?? []) {
    const pinned = denyOf(event);
    try {
      const outcome = await registration.handler(event);
      if (denyOf(event) === undefined && isDenyOutcome(outcome)) {
        setDeny(event, outcome.deny);
      }
    } catch (exc) {
      const message = `hook ${name} from plugin ${JSON.stringify(registration.plugin)} failed: ${formatError(exc)}`;
      errors.push(message);
      registration.diagnostics.push(message);
      registration.onError?.(message);
    } finally {
      // A deny, once given, is sticky: restore it even if the handler tried to
      // clear it by mutating the event.
      if (pinned !== undefined) setDeny(event, pinned);
    }
  }
  return { deny: denyOf(event), errors };
}

interface WithDeny {
  deny?: string;
}

function denyOf(event: unknown): string | undefined {
  const deny = (event as WithDeny).deny;
  return typeof deny === "string" && deny.trim() !== "" ? deny : undefined;
}

function setDeny(event: unknown, deny: string): void {
  (event as WithDeny).deny = deny;
}

function isDenyOutcome(outcome: HookOutcome): outcome is { deny: string } {
  return (
    typeof outcome === "object" &&
    outcome !== null &&
    typeof outcome.deny === "string" &&
    outcome.deny.trim() !== ""
  );
}

/** One successfully imported + registered plugin module. */
export interface LoadedPlugin {
  name: string;
  module: Record<string, unknown>;
  description: string;
  tools: RegisteredTool[];
  path: string;
  /** Validated options used for the load-time registration. */
  options: Record<string, unknown>;
  /** Optional exported `manifest` object (`{name, version, description}`). */
  manifest: Record<string, unknown> | null;
  /** Load-time hooks; per-run hooks come from `bindingsFor`. */
  hooks: HookRegistration[];
  /** Load-time MCP servers (`add_mcp_server` + the exported `mcpServers`). */
  mcpServers: PluginMcpServer[];
  /** Registration diagnostics (deprecations, rejected options, ...). */
  diagnostics: string[];
}

/**
 * The only object a plugin's `register(ctx)` receives.
 *
 * `add_tool` records one tool; `on_hook` records one lifecycle handler; `log`
 * writes a one-line server-log note. `diagnostics` collects non-fatal notes
 * (the legacy `role` deprecation, rejected options, hook failures) — never
 * thrown, so a plugin can read its own feedback. `options` carries the
 * validated per-plugin settings for this registration.
 *
 * The `workspace_*` helpers are thin confined bridges over the run's
 * Workspace: reads auto-allow, writes / edits / deletes / shell pass through
 * the same PermissionManager approval broker as the built-in tools. They
 * raise PluginError when the current run has no workspace. `workspace_shell`
 * takes the handler's abort signal as its optional third argument and forwards
 * it to `Workspace.run_shell`, so a cancelled turn also cancels the shell.
 *
 * Method names keep the Python `snake_case` contract verbatim (same as the
 * `Workspace` tool methods), so a plugin reads identically in both ports.
 */
export class PluginContext {
  readonly plugin_name: string;
  readonly workspace: Workspace | null;
  /** Validated per-plugin settings (`{}` when the plugin declared none). */
  readonly options: Record<string, unknown>;
  /** Non-fatal notes: deprecations, rejected options, failed hooks. */
  readonly diagnostics: string[] = [];
  description = "";
  readonly _tools: RegisteredTool[] = [];
  readonly _hooks: HookRegistration[] = [];
  readonly _mcpServers: PluginMcpServer[] = [];
  private readonly _mcpServerNames = new Set<string>();

  constructor(
    pluginName: string,
    workspace: Workspace | null = null,
    options: Record<string, unknown> = {},
  ) {
    this.plugin_name = pluginName;
    this.workspace = workspace;
    this.options = { ...options };
  }

  // -- registration ---------------------------------------------------------

  set_description(text: string): void {
    this.description = String(text);
  }

  log(message: string): void {
    console.log(`[${this.plugin_name}] ${message}`);
  }

  /**
   * Record one tool.
   *
   * The name must match `^[a-z0-9_-]{1,64}$`; anything else throws a
   * `PluginError` (the fail-soft loader then skips the plugin). Preferred
   * form: `add_tool(name, execute, { description, parameters,
   * scope, timeoutMs })`. The positional Python-parity form
   * `add_tool(name, handler, description?, paramsSchema?, role?)` still works;
   * a positional `role` is mapped onto `scope` and produces a deprecation note
   * in `diagnostics` (never an error).
   */
  add_tool(
    name: string,
    handler: PluginToolHandler,
    descriptionOrOptions?: string | AddToolOptions,
    paramsSchema?: Record<string, unknown> | null,
    role?: string,
  ): void {
    if (typeof name !== "string" || name.trim() === "") {
      throw new PluginError("tool name must be a non-empty string");
    }
    if (!TOOL_NAME_RE.test(name)) {
      throw new PluginError(
        `tool name ${shortValue(name)} must match ^[a-z0-9_-]{1,64}$`,
      );
    }
    if (typeof handler !== "function") {
      throw new PluginError(`handler for ${JSON.stringify(name)} is not callable`);
    }
    const opts = normalizeAddToolOptions(descriptionOrOptions);
    if (opts.optionsForm) {
      this._tools.push({
        name: name.trim(),
        handler,
        description: String(opts.description ?? ""),
        paramsSchema: opts.parameters ? { ...opts.parameters } : {},
        parameters: opts.parameters,
        scope: opts.scope ?? "shared",
        scopeSource: opts.scope === undefined ? "default" : "explicit",
        role: opts.scope === "senior" ? "senior" : "junior",
        timeoutMs: opts.timeoutMs,
        mutability: opts.mutability ?? "external",
      });
      return;
    }
    // Legacy positional form: `role` was validated and recorded; it now maps
    // onto the scope field, and the caller is told to switch to the options.
    if (role !== undefined) {
      if (!ROLES.includes(role as Role)) {
        throw new PluginError(`unknown role: ${JSON.stringify(role)} (use senior|junior)`);
      }
      this.diagnostics.push(
        `tool ${JSON.stringify(name.trim())}: add_tool's positional role argument is ` +
          `deprecated; pass { scope: ${JSON.stringify(role)} } to opt into per-role ` +
          "(the legacy role is recorded but assignment stays shared)",
      );
    }
    const scope: ToolScope = role === undefined ? "shared" : (role as ToolScope);
    this._tools.push({
      name: name.trim(),
      handler,
      description: String(opts.description || ""),
      paramsSchema:
        paramsSchema && typeof paramsSchema === "object" ? { ...paramsSchema } : {},
      scope,
      scopeSource: role === undefined ? "default" : "legacy-role",
      role: scope === "senior" ? "senior" : "junior",
      mutability: "external",
    });
  }

  /**
   * Register one lifecycle hook. Dispatch order is registration order (across
   * plugins: activation order first); see `dispatchHook` for the fail-soft and
   * monotonic-deny semantics.
   */
  on_hook<K extends HookName>(name: K, handler: HookHandler<K>): void {
    if (!HOOK_NAMES.includes(name)) {
      throw new PluginError(
        `unknown hook: ${JSON.stringify(name)} (use ${HOOK_NAMES.join("|")})`,
      );
    }
    if (typeof handler !== "function") {
      throw new PluginError(`hook handler for ${JSON.stringify(name)} is not callable`);
    }
    this._hooks.push({
      name,
      plugin: this.plugin_name,
      handler: handler as HookHandler,
      diagnostics: this.diagnostics,
    });
  }

  /**
   * Contribute one MCP server declaration to every run that activates this
   * plugin.
   *
   * `config` is shaped exactly like one `--mcp-config` `mcpServers` entry:
   * `command`/`args`/`env`/`cwd` for stdio or `url`/`headers` for streamable
   * HTTP, plus the optional per-server `role` (`shared|senior|junior`,
   * default `junior`) and `timeoutMs`. The declaration reaches `loadMcpTools`
   * through `mergeMcpConfig` (`src/mcp.ts`), so namespacing
   * (`mcp__<server>__<tool>`), the 20 KiB result clip and per-server role
   * routing are unchanged.
   *
   * Tolerant by contract: a name outside `[a-z0-9_-]+`, a declaration with
   * neither `command` nor `url`, a bad `role`/`timeoutMs`, or the same name
   * twice from one plugin is recorded in `diagnostics` and ignored — never
   * thrown, so one bad declaration cannot break plugin registration. A
   * configured `mcpServers` entry wins a name collision at merge time.
   */
  add_mcp_server(name: string, config: Record<string, unknown>): void {
    const label = typeof name === "string" ? JSON.stringify(name) : String(name);
    if (!isValidMcpServerName(name)) {
      this.diagnostics.push(`mcp server ${label} rejected: name must match [a-z0-9_-]+`);
      return;
    }
    const issue = mcpServerSpecIssue(config);
    if (issue !== null) {
      this.diagnostics.push(`mcp server ${label} rejected: ${issue}`);
      return;
    }
    if (this._mcpServerNames.has(name)) {
      this.diagnostics.push(
        `mcp server ${label} rejected: already registered by this plugin (first wins)`,
      );
      return;
    }
    this._mcpServerNames.add(name);
    this._mcpServers.push({ name, config: { ...config }, plugin: this.plugin_name });
  }

  // -- confined workspace helpers ---------------------------------------------

  private _require_workspace(): Workspace {
    if (this.workspace === null) {
      throw new PluginError(
        `plugin ${JSON.stringify(this.plugin_name)}: no workspace in this run; ` +
          "workspace_* helpers need a workspace-bound run",
      );
    }
    return this.workspace;
  }

  workspace_read(rel: string, maxChars = 10_000): Promise<WorkspaceResult> {
    return this._require_workspace().read_file(rel, maxChars);
  }

  workspace_list(rel = "."): Promise<WorkspaceResult> {
    return this._require_workspace().list_dir(rel);
  }

  workspace_search(pattern: string, rel = "."): Promise<WorkspaceResult> {
    return this._require_workspace().search_text(pattern, rel);
  }

  workspace_write(rel: string, content: string): Promise<WorkspaceResult> {
    return this._require_workspace().write_file(rel, content);
  }

  workspace_edit(
    rel: string,
    oldText: string,
    newText: string,
    replaceAll = false,
  ): Promise<WorkspaceResult> {
    return this._require_workspace().edit_file(rel, oldText, newText, replaceAll);
  }

  workspace_delete(rel: string): Promise<WorkspaceResult> {
    return this._require_workspace().delete_file(rel);
  }

  workspace_shell(
    command: string,
    timeout?: number,
    signal?: AbortSignal,
  ): Promise<WorkspaceResult> {
    return this._require_workspace().run_shell(command, timeout, signal);
  }
}

// ---------------------------------------------------------------------------
// Tool adapter
// ---------------------------------------------------------------------------

/** Map a Python-style `type-name` onto a JSON Schema primitive type. */
function shorthandType(name: unknown): string {
  const text = String(name).toLowerCase();
  if (text === "integer" || text === "number" || text === "boolean") return text;
  return "string"; // "str", unknown annotations, everything else — like Python
}

/**
 * The OpenAI `function.parameters` spec for a registered tool. A `params_schema`
 * carrying `type`/`properties` is a full JSON Schema and passes through
 * (defaulting `type` to "object"); anything else is read as the Python-style
 * `name -> type-name` shorthand and translated to string-typed properties.
 */
export function toolParameters(paramsSchema: Record<string, unknown>): Record<string, unknown> {
  const schema = paramsSchema && typeof paramsSchema === "object" ? paramsSchema : {};
  if ("type" in schema || "properties" in schema) {
    const full = { ...schema };
    full.type ??= "object";
    full.properties ??= {};
    return full;
  }
  const properties: Record<string, unknown> = {};
  for (const [paramName, typeName] of Object.entries(schema)) {
    properties[paramName] = { type: shorthandType(typeName) };
  }
  return { type: "object", properties };
}

/** The structured result of dispatch-time argument validation. */
export type ToolArgsCheck =
  | { ok: true; args: Record<string, unknown> }
  | { ok: false; error: string };

/**
 * Validate a plugin tool's model-supplied arguments.
 *
 * Only tools registered with `AddToolOptions.parameters` are checked; the
 * legacy `params_schema` shorthand stays tolerant (it is lossy by design).
 * The failing branch carries the model-facing error, shaped
 * `{ ok: false, error: "invalid arguments: args.code: expected string, got number" }`;
 * `asHarnessTool` prefixes it with the usual `plugin tool error:`.
 */
export function validateToolArgs(
  tool: RegisteredTool,
  args: Record<string, unknown>,
): ToolArgsCheck {
  if (tool.parameters === undefined) return { ok: true, args };
  const check = validateArgs(tool.parameters, args);
  if (check.ok) return { ok: true, args: check.value as Record<string, unknown> };
  return { ok: false, error: `invalid arguments: ${check.errors.join("; ")}` };
}

/**
 * Default cooperative deadline for a plugin tool handler that declared no
 * `timeoutMs`: 60 s. Without it, one tool that never settles would hang its
 * run indefinitely. Documented in docs/plugins.md.
 */
const DEFAULT_PLUGIN_TOOL_TIMEOUT_MS = 60_000;

/**
 * Wall-clock deadline for one plugin `register(ctx)` call: 10 s.
 *
 * `register` is ordinary in-process JS, so a plugin that awaits a promise
 * which never settles would otherwise block every caller: the load path
 * (`loadPlugins`), run admission (the per-run `bindingsFor` the server awaits
 * before starting a cooperation cycle) and `GET /api/mcp`. The bound is
 * deliberately generous for a synchronous-ish registration and fail-soft:
 * expiry is reported through the same branch as a thrown registration (the
 * plugin is skipped, no tools/hooks/MCP servers from it are adopted), never a
 * process crash and never a half-registered plugin. Overridable for tests
 * through `PluginManagerOptions.registerTimeoutMs`.
 */
export const PLUGIN_REGISTER_TIMEOUT_MS = 10_000;

/**
 * Wall-clock deadline for one plugin module `import()`: 10 s.
 *
 * A module's top-level await is evaluated by `import()`, so a plugin whose
 * module body awaits a promise that never settles blocks the load path just
 * like a hung `register(ctx)` would (the register deadline cannot cover the
 * import that never returns). The import is bounded by its own race, with the
 * same fail-soft shape: expiry rejects with a `PluginError`, the load path
 * warns and records it in `errors`, and the plugin is skipped — no tools,
 * hooks or MCP servers, never a crash and never partial state. A module that
 * settles after the deadline is discarded: the race keeps its handlers
 * attached, so a late rejection is never unhandled. Overridable for tests
 * through `PluginManagerOptions.importTimeoutMs`.
 */
export const PLUGIN_IMPORT_TIMEOUT_MS = 10_000;

/** A positive finite override, else the import default (tolerant boundary). */
function importDeadlineMs(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : PLUGIN_IMPORT_TIMEOUT_MS;
}

/** A positive finite override, else the shared default (tolerant boundary). */
function registrationDeadlineMs(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : PLUGIN_REGISTER_TIMEOUT_MS;
}

/**
 * Await one plugin `register(ctx)` under the wall-clock deadline above.
 *
 * The timer stays REF'd while pending: a deadline timer is the only thing that
 * can settle a hanging promise, so it must keep the event loop alive until it
 * fires. `unref` would let Node 22 drain the loop when a plugin's `register()`
 * returns a promise that never settles and no other ref'd handle exists, so
 * the deadline would never fire (and `node:test` would cancel the remaining
 * tests). The repo fixed this timer class twice before (`e51c54f`, `1079917` —
 * keep such timers ref'd). `clearTimeout` in `finally` keeps the fast path
 * hygienic: a registration that returns promptly leaves no live handle behind.
 * A registration that settles (or rejects) after the deadline has its result
 * discarded: the race already attached handlers to the plugin promise, so a
 * late rejection is never an unhandled rejection, and the caller drops the
 * local `ctx` — nothing the late call registers can reach the manager.
 */
async function registerWithDeadline(
  register: (ctx: PluginContext) => unknown,
  ctx: PluginContext,
  timeoutMs: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new PluginError(`registration timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    // Deliberately REF'd: this timer is the only thing that can settle a
    // hanging `register()`, so it must keep the event loop alive (Node 22
    // drains the loop before an unref'd deadline fires). Cleared in `finally`.
  });
  try {
    await Promise.race([Promise.resolve(register(ctx)), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Run one tool handler under its cooperative deadline.
 *
 * The handler receives an `AbortSignal` that combines the caller's signal
 * (operator cancel) with a deadline signal, so cancellation and timeout are
 * both cooperative through the one signal the handler contract documents
 * (`AbortSignal.any`, Node ≥ 22 — the "where supported" half; where it is
 * missing the caller's raw signal is passed and only the race below bounds
 * the wait). The deadline is additionally enforced with a wall-clock race,
 * because arbitrary in-process JS cannot be forcibly killed: a handler that
 * never settles and ignores its signal still becomes a
 * `timed out after <ms> ms` tool error once the deadline passes.
 *
 * The `work.then(...)` pair stays attached after the outer promise settles,
 * so a handler that ignored the deadline and settles (or rejects) late is
 * still handled — never an unhandled rejection.
 */
function runPluginHandler(
  tool: RegisteredTool,
  args: Record<string, unknown>,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  const deadlineMs = tool.timeoutMs ?? DEFAULT_PLUGIN_TOOL_TIMEOUT_MS;
  const deadline = new AbortController();
  let handlerSignal: AbortSignal | undefined = signal;
  if (typeof AbortSignal.any === "function") {
    handlerSignal =
      signal === undefined
        ? AbortSignal.any([deadline.signal])
        : AbortSignal.any([signal, deadline.signal]);
  }
  const work = Promise.resolve(tool.handler(args, handlerSignal));
  return new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => {
      deadline.abort();
      reject(new Error(`timed out after ${deadlineMs} ms`));
    }, deadlineMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (exc) => {
        clearTimeout(timer);
        reject(exc);
      },
    );
  });
}

/**
 * Wrap one registered tool as a harness `Tool` for the cooperation loop.
 * Tolerant at the boundary and fail-soft at run time, like the original
 * prototype's tool adapter: declared args are validated first, a string result
 * passes through, anything else is JSON-serialized, the declared `timeoutMs`
 * (default 60 s) bounds the wait for the handler, and a thrown exception
 * becomes a failed tool result — never a crashed run.
 */
export function asHarnessTool(tool: RegisteredTool): Tool {
  return {
    name: tool.name,
    description: tool.description || `Plugin tool ${tool.name}.`,
    parameters: toolParameters(tool.paramsSchema),
    // Legacy/manual records and invalid runtime values fail closed. A plugin
    // cannot claim Workspace confinement merely by registering through ctx.
    mutability: tool.mutability === "none" ? "none" : "external",
    execute: async (args, signal) => {
      const check = validateToolArgs(tool, args);
      if (!check.ok) return `plugin tool error: ${check.error}`;
      try {
        const result = await runPluginHandler(tool, check.args, signal);
        if (typeof result === "string") return result;
        return JSON.stringify(result ?? null);
      } catch (exc) {
        const message = exc instanceof Error ? exc.message : String(exc);
        return `plugin tool error: ${message}`;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Loader (fail-soft)
// ---------------------------------------------------------------------------

function formatError(exc: unknown): string {
  return exc instanceof Error ? `${exc.name}: ${exc.message}` : String(exc);
}

/**
 * One value rendered for an error/diagnostic line, capped so a hostile
 * plugin-supplied string cannot blow up a bounded message.
 */
function shortValue(value: unknown, max = 80): string {
  const text = typeof value === "string" ? JSON.stringify(value) : String(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function isModuleNamespace(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * One entry of a plugin settings list: a bare path/name (the historical
 * `plugins: string[]` shape) or `{ path, options }` (opencode's entry form).
 */
export type PluginSetting = string | { path: string; options?: Record<string, unknown> };

/** A settings entry normalized to `{path, options}`; invalid entries vanish. */
export interface PluginSettingEntry {
  path: string;
  options: Record<string, unknown>;
}

/**
 * Normalize a settings list. Tolerant boundary: blank strings, entries with a
 * non-string path, and non-object options are dropped/emptied rather than
 * thrown — a bad settings file must never break plugin discovery.
 */
export function normalizePluginSettings(
  settings: readonly PluginSetting[] = [],
): PluginSettingEntry[] {
  const out: PluginSettingEntry[] = [];
  for (const entry of settings) {
    if (typeof entry === "string") {
      const name = entry.trim();
      if (name) out.push({ path: name, options: {} });
      continue;
    }
    if (entry === null || typeof entry !== "object") continue;
    const name = typeof entry.path === "string" ? entry.path.trim() : "";
    if (!name) continue;
    const raw = entry.options;
    const options =
      raw !== null && typeof raw === "object" && !Array.isArray(raw)
        ? { ...(raw as Record<string, unknown>) }
        : {};
    out.push({ path: name, options });
  }
  return out;
}

/** Settings entries are matched to files by plugin name (extension stripped). */
export function pluginNameOf(entryPath: string): string {
  return path.basename(entryPath).replace(/\.[^.]+$/, "");
}

function optionsByName(
  settings: readonly PluginSetting[],
): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  for (const entry of normalizePluginSettings(settings)) {
    out.set(pluginNameOf(entry.path), entry.options);
  }
  return out;
}

/**
 * The plugin names (extension-stripped basenames) named by a selection list —
 * the strict opt-in import filter's key set. Names that match no discovered
 * file simply select nothing.
 */
export function pluginSelectionNames(
  settings: readonly PluginSetting[],
): Set<string> {
  return new Set(normalizePluginSettings(settings).map((entry) => pluginNameOf(entry.path)));
}

/**
 * Metadata-only code-plugin discovery: name -> absolute module path for every
 * plugin file in `pluginsDir`. No module is imported and no `register(ctx)`
 * runs, so the strict opt-in server view can list unselected plugins without
 * executing their code. Fail-soft like `loadPlugins`: a missing or unreadable
 * directory is simply empty.
 */
export function discoverCodePluginFiles(pluginsDir: string): Map<string, string> {
  const files = new Map<string, string>();
  let stat: fs.Stats;
  try {
    stat = fs.statSync(pluginsDir);
  } catch {
    return files;
  }
  if (!stat.isDirectory()) return files;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(pluginsDir, { withFileTypes: true });
  } catch {
    return files;
  }
  const names = entries
    .filter((entry) => entry.isFile() && PLUGIN_FILE_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  for (const fileName of names) {
    files.set(fileName.replace(/\.[^.]+$/, ""), path.join(pluginsDir, fileName));
  }
  return files;
}

/**
 * Check a plugin's declared options against its optional exported
 * `configSchema` (the `toolschema.ts` subset).
 *
 * Fail-soft: a rejected options object yields `options = {}` plus one
 * diagnostic, so the plugin still loads and its operator sees why the
 * settings were ignored. A plugin without a schema keeps its options as given
 * (free-form config, like opencode); a malformed `configSchema` is a
 * diagnostic that leaves the options unvalidated rather than rejecting them.
 */
export function resolvePluginOptions(
  module: Record<string, unknown>,
  rawOptions: Record<string, unknown> = {},
): { options: Record<string, unknown>; diagnostics: string[] } {
  const diagnostics: string[] = [];
  const options =
    rawOptions !== null && typeof rawOptions === "object" && !Array.isArray(rawOptions)
      ? { ...rawOptions }
      : {};
  const schema = module.configSchema;
  if (schema === undefined || schema === null) return { options, diagnostics };
  if (typeof schema !== "object" || Array.isArray(schema)) {
    diagnostics.push("configSchema is not a JSON-schema object; options were not validated");
    return { options, diagnostics };
  }
  const check = validateArgs(schema as JsonSchemaSubset, options);
  if (!check.ok) {
    diagnostics.push(
      `options rejected by configSchema (${check.errors.join("; ")}); loaded with {}`,
    );
    return { options: {}, diagnostics };
  }
  return { options, diagnostics };
}

/**
 * The module's exported `configSchema` as a JSON-safe value for
 * `GET /api/plugins`, or `null` when it is absent, not a JSON-schema object,
 * or cannot round-trip through `JSON.stringify` within the cap. The schema is
 * declared config, never executed; the round-trip also drops functions and
 * other non-serializable exports gracefully instead of failing the route.
 */
export function serializeConfigSchema(
  module: Record<string, unknown>,
): JsonSchemaSubset | null {
  const schema = module.configSchema;
  if (schema === undefined || schema === null) return null;
  if (typeof schema !== "object" || Array.isArray(schema)) return null;
  try {
    const text = JSON.stringify(schema);
    if (text === undefined || text.length > DESCRIBE_SCHEMA_MAX_CHARS) return null;
    return JSON.parse(text) as JsonSchemaSubset;
  } catch {
    return null;
  }
}

/**
 * Strict variant of the options check for the options-update API: the SAME
 * validation path `loadPlugins` uses (`resolvePluginOptions`), but the
 * diagnostics are the failure detail instead of a silent `{}` fallback.
 * Returns `{ok: true, options}` with the validated options, or
 * `{ok: false, detail}` naming why the object was rejected (bounded).
 */
export function validatePluginOptions(
  module: Record<string, unknown>,
  rawOptions: unknown,
): { ok: true; options: Record<string, unknown> } | { ok: false; detail: string } {
  const raw = isRecord(rawOptions) ? rawOptions : {};
  const resolved = resolvePluginOptions(module, raw);
  if (resolved.diagnostics.length > 0) {
    return { ok: false, detail: clipPluginText(resolved.diagnostics.join("; ")) };
  }
  return { ok: true, options: resolved.options };
}

/**
 * Import and register every plugin in `pluginsDir`.
 *
 * Returns `{plugins, errors, diagnostics}`; a broken plugin lands in `errors`
 * as `{plugin, error}` and never aborts the load. `loadCount` feeds the
 * `?v=N` cache-bust so a reload re-imports changed files (ESM caches by URL).
 * `settings` supplies per-plugin options (and does not filter discovery — the
 * enable list is the caller's business).
 *
 * `importOnly` is the strict opt-in filter used by the CLI/TUI surfaces: when
 * non-null, only plugin files whose name (extension-stripped basename) is in
 * the set is imported at all — an unselected file is never read, imported or
 * executed, so repository-discovered code cannot run without an explicit
 * persisted/env selection. It is not an error for a directory to hold
 * unselected plugins: they are skipped silently (the caller's selection is
 * the single source of truth, and a noisy skip list would just train
 * operators to ignore diagnostics). `serve` now passes the same filter with
 * `{ selectedOnly: true }`: its discovery view (`GET /api/plugins`) still
 * lists every discovered plugin, but that list comes from metadata-only
 * filesystem scanning (`discoverCodePluginFiles`) and never from importing
 * an unselected module.
 *
 * Each plugin's module is imported under `PLUGIN_IMPORT_TIMEOUT_MS` and its
 * `register(ctx)` is awaited under `PLUGIN_REGISTER_TIMEOUT_MS` (both
 * overridable through `registerTimeoutMs`/`importTimeoutMs`, used by tests):
 * an import or registration that does not settle in time fails that plugin
 * exactly like a thrown one — it is skipped, recorded in `errors`, and
 * contributes no tools, hooks or MCP servers.
 */
export async function loadPlugins(
  pluginsDir: string,
  loadCount = 0,
  settings: readonly PluginSetting[] = [],
  importOnly: ReadonlySet<string> | null = null,
  registerTimeoutMs: number = PLUGIN_REGISTER_TIMEOUT_MS,
  importTimeoutMs: number = PLUGIN_IMPORT_TIMEOUT_MS,
): Promise<{
  plugins: Map<string, LoadedPlugin>;
  errors: PluginErrorEntry[];
  diagnostics: PluginDiagnosticEntry[];
}> {
  const plugins = new Map<string, LoadedPlugin>();
  const errors: PluginErrorEntry[] = [];
  const diagnostics: PluginDiagnosticEntry[] = [];
  const optionsFor = optionsByName(settings);
  const deadlineMs = registrationDeadlineMs(registerTimeoutMs);
  const importDeadline = importDeadlineMs(importTimeoutMs);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(pluginsDir);
  } catch {
    return { plugins, errors, diagnostics }; // missing dir: no plugins, no errors
  }
  if (!stat.isDirectory()) return { plugins, errors, diagnostics };

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(pluginsDir, { withFileTypes: true });
  } catch {
    return { plugins, errors, diagnostics };
  }
  const files = entries
    .filter((entry) => entry.isFile() && PLUGIN_FILE_RE.test(entry.name))
    .map((entry) => entry.name)
    .sort();

  for (const fileName of files) {
    const name = fileName.replace(/\.[^.]+$/, "");
    if (importOnly !== null && !importOnly.has(name)) continue;
    const filePath = path.join(pluginsDir, fileName);
    try {
      const module = await importPluginModule(filePath, loadCount, importDeadline);
      const loaded = await registerModule(name, module, filePath, optionsFor.get(name) ?? {}, deadlineMs);
      for (const message of loaded.diagnostics) diagnostics.push({ plugin: name, message });
      plugins.set(name, loaded);
    } catch (exc) {
      const message = formatError(exc);
      console.warn(`[two-brothers] plugin "${name}" skipped: ${message}`);
      errors.push({ plugin: name, error: message });
    }
  }
  return { plugins, errors, diagnostics };
}

/**
 * Dynamic `import()` of one plugin file with the reload cache-bust, bounded by
 * `PLUGIN_IMPORT_TIMEOUT_MS`.
 *
 * The deadline timer stays REF'd on purpose: it is the only thing that can
 * settle a promise that never does, so it must keep the event loop alive for
 * its own deadline. `unref` is wrong here — once every other ref'd handle is
 * gone, Node 22 drains the loop before an unref'd timer fires and the load is
 * cancelled instead of skipped (the repo hit this class twice before:
 * e51c54f and 1079917, "keep such timers ref'd"). The fast path still clears
 * the timer in `finally`, so a settled import leaves no live handle behind.
 *
 * A module that settles after the deadline has its namespace discarded: the
 * race already attached handlers to the import promise, so a late rejection is
 * never an unhandled rejection, and nothing from it can reach the manager
 * because registration never runs.
 */
async function importPluginModule(
  filePath: string,
  loadCount: number,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const url = `${pathToFileURL(filePath).href}?v=${loadCount}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new PluginError(`import timed out after ${timeoutMs} ms`));
    }, timeoutMs);
  });
  let module: unknown;
  try {
    module = await Promise.race([import(url), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  if (!isModuleNamespace(module)) {
    throw new PluginError(`cannot import ${path.basename(filePath)}`);
  }
  return module;
}

/**
 * Ingest a plugin module's optional exported `mcpServers` object — the
 * declarative alternative to calling `ctx.add_mcp_server` from `register`.
 *
 * Both paths feed the same per-context registry, so
 * `collectPluginMcpServers` and `PluginBindings.mcpServers` see one list
 * (register-time declarations first, then the exported object's entries in
 * key order). Fail-soft: a non-object export or a bad entry becomes a
 * diagnostic, never a throw.
 */
function registerManifestMcpServers(
  ctx: PluginContext,
  module: Record<string, unknown>,
): void {
  const declared = module.mcpServers;
  if (declared === undefined || declared === null) return;
  if (typeof declared !== "object" || Array.isArray(declared)) {
    ctx.diagnostics.push("exported 'mcpServers' is not an object; ignored");
    return;
  }
  for (const [serverName, config] of Object.entries(declared as Record<string, unknown>)) {
    ctx.add_mcp_server(serverName, config as Record<string, unknown>);
  }
}

async function registerModule(
  name: string,
  module: Record<string, unknown>,
  filePath: string,
  rawOptions: Record<string, unknown> = {},
  registerTimeoutMs: number = PLUGIN_REGISTER_TIMEOUT_MS,
): Promise<LoadedPlugin> {
  const register = module.register;
  if (typeof register !== "function") {
    throw new PluginError("plugin has no top-level register(ctx)");
  }
  const resolved = resolvePluginOptions(module, rawOptions);
  const ctx = new PluginContext(name, null, resolved.options);
  ctx.diagnostics.push(...resolved.diagnostics);
  await registerWithDeadline(
    register as (ctx: PluginContext) => unknown,
    ctx,
    registrationDeadlineMs(registerTimeoutMs),
  );
  registerManifestMcpServers(ctx, module);
  const seen = new Set<string>();
  for (const tool of ctx._tools) {
    if (BUILTIN_TOOL_NAMES.has(tool.name)) {
      throw new PluginError(`tool name ${JSON.stringify(tool.name)} collides with a built-in tool`);
    }
    if (seen.has(tool.name)) {
      throw new PluginError(`duplicate tool name: ${JSON.stringify(tool.name)}`);
    }
    seen.add(tool.name);
  }
  // Optional manifest: recorded verbatim, never executed. Only its
  // `description` is consumed (last fallback below); version/requires are for
  // a later surface to report.
  const manifest =
    isModuleNamespace(module.manifest) && !Array.isArray(module.manifest)
      ? { ...module.manifest }
      : null;
  // No module-docstring fallback (JS modules carry no docstrings); an
  // exported `description` string is the documented stand-in, then the
  // manifest's.
  const exported = module.description;
  const exportedDescription =
    typeof exported === "string" ? exported.trim().split("\n")[0].trim() : "";
  const manifestDescription =
    manifest !== null && typeof manifest.description === "string"
      ? manifest.description.trim().split("\n")[0].trim()
      : "";
  const description = ctx.description || exportedDescription || manifestDescription;
  return {
    name,
    module,
    description,
    tools: ctx._tools,
    path: filePath,
    options: ctx.options,
    manifest,
    hooks: ctx._hooks,
    mcpServers: ctx._mcpServers,
    diagnostics: ctx.diagnostics,
  };
}

/** `plugins/` next to the repository root. */
export function defaultPluginsDir(): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(moduleDir, "..", "..", "..", "plugins");
}

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------

/** Harness tools bucketed by the scope their `RegisteredTool` declared. */
export interface ScopedTools {
  shared: Tool[];
  senior: Tool[];
  junior: Tool[];
}

/**
 * Construction options for {@link PluginManager} (both the constructor and
 * `create()`).
 */
export interface PluginManagerOptions {
  /**
   * Strict opt-in loading (owner decision for the CLI/TUI plugin-parity
   * slice, now also used by `serve`): only the plugins named by `settings` —
   * the persisted selection + env overlay resolved by
   * `settings_store.ts::resolvePluginSelection` — are imported; code files
   * discovered in the plugins directory that the operator did not select are
   * never imported or executed. Discovery views still list them from
   * metadata-only filesystem scanning, so no code runs just to be visible.
   */
  selectedOnly?: boolean;
  /**
   * Wall-clock deadline for one plugin `register(ctx)` call, in milliseconds;
   * omitted = `PLUGIN_REGISTER_TIMEOUT_MS` (10 s). A test knob for keeping the
   * deadline case fast, not an operator-facing setting: the bound is a
   * safety net, not a tuning surface. Values that are not positive finite
   * numbers fall back to the default.
   */
  registerTimeoutMs?: number;
  /**
   * Wall-clock deadline for one plugin module `import()`, in milliseconds;
   * omitted = `PLUGIN_IMPORT_TIMEOUT_MS` (10 s). A test knob for keeping the
   * never-settling top-level await case fast, not an operator-facing setting.
   * Values that are not positive finite numbers fall back to the default.
   */
  importTimeoutMs?: number;
}

/** One run's plugin contribution: tools (flat + scoped), hooks, MCP servers, diagnostics. */
export interface PluginBindings {
  /** Every tool of the active plugins, registration order (the historical shape). */
  tools: Tool[];
  /** The same `Tool` objects, bucketed by `effectiveToolScope` (one each). */
  toolsByScope: ScopedTools;
  /** Hooks of the active plugins, activation order then registration order. */
  hooks: HookRegistry;
  /**
   * MCP server declarations contributed by the active plugins, activation
   * order then registration order (register-time `add_mcp_server` calls
   * before the module's exported `mcpServers`). Collected with or without a
   * workspace; feed it to `mergeMcpConfig` (`src/mcp.ts`) before
   * `loadMcpTools`.
   */
  mcpServers: PluginMcpServer[];
  /** Per-plugin notes from this run's registration (deprecations, failures). */
  diagnostics: PluginDiagnosticEntry[];
}

/**
 * Owns the discovered plugins, their errors, and per-run tool building.
 * Created once at server startup; `reload()` re-imports everything (server
 * start and after every settings save carrying a `plugins` change).
 *
 * The optional `settings` list supplies per-plugin options
 * (`{path, options}` entries; plain strings keep the historical shape) used
 * for the load-time registration; `bindingsFor` re-resolves them per run.
 * With `{ selectedOnly: true }` (CLI/TUI and `serve`) the same list doubles as
 * the strict opt-in import filter: only the named code plugins are ever
 * imported, so unselected repository code is not executed. `describe()` still
 * lists unselected files from metadata-only discovery.
 *
 * The constructor stays synchronous and leaves the manager empty: ESM
 * `import()` is async, so the eager load Python does in `__init__` lives in
 * `create()` (or an explicit first `reload()`). Concurrent `reload()` calls
 * serialize on an internal chain — a settings save can never interleave with
 * the startup load.
 */
export class PluginManager {
  readonly pluginsDir: string;
  /** Per-plugin settings: bare names (old shape) or `{path, options}`. */
  settings: PluginSetting[];
  plugins = new Map<string, LoadedPlugin>();
  errors: PluginErrorEntry[] = [];
  /** Load-time notes (deprecations, rejected options) across plugins. */
  diagnostics: PluginDiagnosticEntry[] = [];
  /**
   * Active declarative bundles (`plugins/<name>/plugin.json`), keyed by name.
   * Loaded alongside the code plugins on every reload; a code plugin with the
   * same name wins the collision and the bundle is skipped with a diagnostic.
   */
  bundles = new Map<string, LoadedPluginBundle>();
  /**
   * Metadata-only view of every discovered code-plugin file (name -> path),
   * refreshed on each reload. Unselected code is listed here but never
   * imported, so `describe()` can keep the full discovery payload.
   */
  codePluginFiles = new Map<string, string>();
  private readonly selectedOnly: boolean;
  private readonly registerTimeoutMs: number;
  private readonly importTimeoutMs: number;
  private loadCount = 0;
  private reloadTail: Promise<void> = Promise.resolve();

  constructor(
    pluginsDir: string = defaultPluginsDir(),
    settings: readonly PluginSetting[] = [],
    options: PluginManagerOptions = {},
  ) {
    this.pluginsDir = pluginsDir;
    this.settings = [...settings];
    this.selectedOnly = options.selectedOnly === true;
    this.registerTimeoutMs = registrationDeadlineMs(options.registerTimeoutMs);
    this.importTimeoutMs = importDeadlineMs(options.importTimeoutMs);
  }

  /** Construct + load — the async equivalent of Python's eager `__init__`. */
  static async create(
    pluginsDir: string = defaultPluginsDir(),
    settings: readonly PluginSetting[] = [],
    options: PluginManagerOptions = {},
  ): Promise<PluginManager> {
    const manager = new PluginManager(pluginsDir, settings, options);
    await manager.reload();
    return manager;
  }

  /** Replace the settings used by the next `reload()` / per-run binding. */
  setSettings(settings: readonly PluginSetting[]): void {
    this.settings = [...settings];
  }

  /** (Re)import every plugin. Broken plugins are logged and skipped. */
  reload(): Promise<void> {
    const run = this.reloadTail.then(() => this.doReload());
    this.reloadTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async doReload(): Promise<void> {
    this.loadCount += 1;
    const { plugins, errors, diagnostics } = await loadPlugins(
      this.pluginsDir,
      this.loadCount,
      this.settings,
      this.selectedOnly ? pluginSelectionNames(this.settings) : null,
      this.registerTimeoutMs,
      this.importTimeoutMs,
    );
    const discovered = discoverPluginBundles(this.pluginsDir);
    this.plugins = plugins;
    this.errors = errors;
    this.diagnostics = diagnostics;
    // Filesystem/name metadata only: no import, no register(ctx). Strict
    // opt-in loading can skip unselected modules without hiding them from
    // the discovery view.
    this.codePluginFiles = discoverCodePluginFiles(this.pluginsDir);
    this.bundles = new Map();
    for (const [name, bundle] of discovered.bundles) {
      if (this.plugins.has(name)) {
        // Code plugin wins the same-name collision (owner decision for the
        // bundle slice): the bundle is skipped, with a note explaining why.
        this.diagnostics.push({
          plugin: name,
          message:
            `declarative bundle ${JSON.stringify(name)} ignored: a code plugin with the ` +
            "same name is loaded and wins",
        });
        continue;
      }
      this.bundles.set(name, bundle);
    }
    for (const entry of discovered.diagnostics) this.diagnostics.push(entry);
    this.errors.push(...discovered.errors);
    for (const entry of this.errors) {
      console.warn(`[two-brothers] plugin "${entry.plugin}" unavailable: ${entry.error}`);
    }
  }

  /**
   * The `GET /api/plugins` discovery payload.
   *
   * `roles` is the historical shared view and stays byte-compatible with the
   * shipped API: a code plugin with at least one tool reports `["shared"]`, a
   * plugin that registered nothing reports `[]` — and a declarative bundle
   * (which never registers tools) reports `[]` too. With strict opt-in
   * loading, unselected code is listed from metadata only: same entry shape,
   * empty description/roles/schema/options/tools/hooks/servers, no import.
   *
   * Additive `kind` discriminates the two plugin kinds (`"code"` | `"bundle"`)
   * and bundles carry their manifest `version` — old consumers ignore both.
   * Every entry carries its absolute `file` (the module path for code plugins,
   * the bundle directory for declarative bundles); a code plugin also reports
   * its exported `manifest.version` when that is a non-empty string.
   *
   * Additive per-plugin options surface: code plugins also report their
   * declared `configSchema` (JSON round-trip; `null` when the module exports
   * none or one that cannot serialize within the cap) and the current
   * effective `options` (the validated object the last load registered with;
   * `{}` when none were configured or a configured object was rejected), plus
   * `toolsByScope` — the per-tool scope assignment straight from
   * `effectiveToolScope` over `LoadedPlugin.tools`. Code plugins also report
   * the distinct hook names they registered and the names of their load-time
   * MCP server contributions, both in registration order. Bundles take no
   * options and register no tools, hooks or servers, so they report
   * `configSchema: null`, `options: {}`, `hooks: []`, `mcpServers: []` and
   * empty buckets; their additive `surfaces` reports whether the manifest
   * declared a commands directory and/or a skills root. `directory` is the
   * scanned plugins directory (the reload/discovery view's root).
   */
  describe(): {
    directory: string;
    plugins: Array<{
      name: string;
      description: string;
      roles: string[];
      kind: "code" | "bundle";
      file: string;
      version?: string;
      configSchema: JsonSchemaSubset | null;
      options: Record<string, unknown>;
      toolsByScope: Record<ToolScope, string[]>;
      hooks: string[];
      mcpServers: string[];
      surfaces?: { commands: boolean; skills: boolean };
    }>;
    errors: PluginErrorEntry[];
  } {
    const items: Array<{
      name: string;
      description: string;
      roles: string[];
      kind: "code" | "bundle";
      file: string;
      version?: string;
      configSchema: JsonSchemaSubset | null;
      options: Record<string, unknown>;
      toolsByScope: Record<ToolScope, string[]>;
      hooks: string[];
      mcpServers: string[];
      surfaces?: { commands: boolean; skills: boolean };
    }> = [];
    for (const name of [...this.plugins.keys()].sort()) {
      const loaded = this.plugins.get(name) as LoadedPlugin;
      const roles = loaded.tools.length > 0 ? ["shared"] : [];
      const toolsByScope: Record<ToolScope, string[]> = { shared: [], senior: [], junior: [] };
      for (const tool of loaded.tools) toolsByScope[effectiveToolScope(tool)].push(tool.name);
      const hooks: string[] = [];
      for (const hook of loaded.hooks) {
        if (!hooks.includes(hook.name)) hooks.push(hook.name);
      }
      const mcpServers: string[] = [];
      for (const server of loaded.mcpServers) {
        if (!mcpServers.includes(server.name)) mcpServers.push(server.name);
      }
      const manifestVersion =
        loaded.manifest !== null &&
        typeof loaded.manifest.version === "string" &&
        loaded.manifest.version.trim() !== ""
          ? loaded.manifest.version
          : undefined;
      items.push({
        name,
        description: loaded.description,
        roles,
        kind: "code",
        file: loaded.path,
        ...(manifestVersion !== undefined ? { version: manifestVersion } : {}),
        configSchema: serializeConfigSchema(loaded.module),
        options: { ...loaded.options },
        toolsByScope,
        hooks,
        mcpServers,
      });
    }
    // Strict opt-in leaves unselected code unimported. List it from the
    // metadata-only scan so the discovery payload still shows every plugin;
    // no schema/options/tools can be known without executing the module.
    // A selected plugin that failed to load stays in `errors` only, as
    // before, and an active bundle owns its name.
    const failedNames = new Set(this.errors.map((entry) => entry.plugin));
    for (const [name, file] of [...this.codePluginFiles.entries()].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      if (this.plugins.has(name) || this.bundles.has(name) || failedNames.has(name)) continue;
      items.push({
        name,
        description: "",
        roles: [],
        kind: "code",
        file,
        configSchema: null,
        options: {},
        toolsByScope: { shared: [], senior: [], junior: [] },
        hooks: [],
        mcpServers: [],
      });
    }
    for (const name of [...this.bundles.keys()].sort()) {
      const bundle = this.bundles.get(name) as LoadedPluginBundle;
      items.push({
        name,
        description: bundle.description,
        roles: [],
        kind: "bundle",
        file: bundle.dir,
        version: bundle.version,
        configSchema: null,
        options: {},
        toolsByScope: { shared: [], senior: [], junior: [] },
        hooks: [],
        mcpServers: [],
        surfaces: {
          commands: bundle.commandsDir !== null,
          skills: bundle.skillsDir !== null,
        },
      });
    }
    items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { directory: this.pluginsDir, plugins: items, errors: [...this.errors] };
  }

  /**
   * Harness tools of the active plugins, bound to this run's workspace.
   *
   * Every tool is returned, whatever scope it declared — the `toolScopes`
   * registry decides placement. `bindingsFor` additionally buckets by
   * `effectiveToolScope` and collects hooks, which is what a scope-aware
   * caller should use.
   *
   * `register` runs again against a fresh per-run context (import happened
   * once at load), so the handlers close over exactly the workspace — and
   * its PermissionManager — of the run invoking them. Fail-soft: a plugin
   * failing re-registration is logged and skipped for that run only. Returns
   * `[]` without a workspace (plugin tools are only offered to
   * workspace-bound runs), like Python.
   */
  async toolsFor(
    activeNames: readonly PluginSetting[],
    workspace: Workspace | null,
  ): Promise<Tool[]> {
    return (await this.bindingsFor(activeNames, workspace)).tools;
  }

  /**
   * One run's full plugin contribution: tools (flat and scope-bucketed),
   * hooks, MCP server declarations, and per-run diagnostics. This is the
   * single binding pass the `toolScopes` wiring should call; `toolsFor` is a
   * thin compatibility wrapper.
   *
   * Hooks are still collected without a workspace (they may be session-level),
   * but tools are only built for workspace-bound runs, as before.
   *
   * Entries are deduplicated by the resolved loaded plugin, not by the raw
   * setting string: one plugin selected twice (same name, a path spelling of
   * itself, or `{path, options}` plus a bare name) registers once, the first
   * selection's options win, and each skipped duplicate lands on
   * `diagnostics` with one note.
   *
   * One generation per pass: the loaded-plugin map is snapshotted up front, so
   * a settings save that triggers `reload()` while a `register` is awaited
   * cannot mix module generations (and their diagnostics) within one run.
   * Each `register` is bounded by `registerTimeoutMs`; a registration that
   * misses the deadline is skipped exactly like a throwing one, and its late
   * context is discarded — never partially adopted.
   */
  async bindingsFor(
    active: readonly PluginSetting[],
    workspace: Workspace | null,
  ): Promise<PluginBindings> {
    const bindings: PluginBindings = {
      tools: [],
      toolsByScope: { shared: [], senior: [], junior: [] },
      hooks: createHookRegistry(),
      mcpServers: [],
      diagnostics: [],
    };
    // Snapshot the loaded map: `reload()` replaces it wholesale, and a settings
    // save can land while a registration below is awaited.
    const plugins = new Map(this.plugins);
    const registerTimeoutMs = this.registerTimeoutMs;
    // per-run contexts that registered successfully, for the MCP collection
    const contexts: PluginContext[] = [];
    let builtinHere = new Set<string>(BUILTIN_TOOL_NAMES);
    if (workspace !== null) {
      try {
        builtinHere = new Set(workspace.asTools().map((tool) => tool.name));
      } catch {
        // defensive; the static set still guards — built-ins always win
      }
    }
    const settingsOptions = optionsByName(this.settings);
    // Tool name -> plugin that claimed it first this run. Cross-plugin
    // collisions resolve deterministically: built-ins always win (checked per
    // tool below), then the first loaded registration wins; later duplicates
    // are skipped with a diagnostic naming both plugins. Same-name entries of
    // one plugin are already rejected at load (registerModule), so a plugin
    // never collides with itself here.
    const claimedBy = new Map<string, string>();
    // Loaded plugin name -> the first selection entry's options. A plugin
    // selected more than once (the same name twice, or a name and a path
    // spelling of it) is one plugin: the first selection wins and later
    // duplicates are skipped with one diagnostic. Keying on the resolved
    // loaded name — not the raw entry string — keeps `plain`, `plain.ts`,
    // `./plain` and an absolute path together. The stored options let a
    // duplicate carrying different options say they were ignored.
    const selectedFirst = new Map<string, Record<string, unknown>>();
    for (const entry of normalizePluginSettings(active)) {
      const loaded = plugins.get(entry.path) ?? plugins.get(pluginNameOf(entry.path));
      if (loaded === undefined) continue;
      const firstOptions = selectedFirst.get(loaded.name);
      if (firstOptions !== undefined) {
        const optionsIgnored =
          Object.keys(entry.options).length > 0 &&
          JSON.stringify(entry.options) !== JSON.stringify(firstOptions);
        bindings.diagnostics.push({
          plugin: loaded.name,
          message:
            `plugin ${JSON.stringify(loaded.name)} is selected more than once ` +
            (optionsIgnored
              ? "(first selection wins; this duplicate is skipped and its options were ignored)"
              : "(first selection wins; this duplicate is skipped)"),
        });
        continue;
      }
      selectedFirst.set(loaded.name, entry.options);
      const hasEntryOptions = Object.keys(entry.options).length > 0;
      const rawOptions = hasEntryOptions
        ? entry.options
        : (settingsOptions.get(loaded.name) ?? loaded.options);
      const resolved = resolvePluginOptions(loaded.module, rawOptions);
      const ctx = new PluginContext(loaded.name, workspace, resolved.options);
      ctx.diagnostics.push(...resolved.diagnostics);
      try {
        const register = loaded.module.register;
        if (typeof register !== "function") throw new PluginError("register(ctx) vanished");
        await registerWithDeadline(
          register as (ctx: PluginContext) => unknown,
          ctx,
          registerTimeoutMs,
        );
      } catch (exc) {
        const message = `registration failed for a run: ${formatError(exc)}`;
        console.warn(`[two-brothers] plugin "${loaded.name}" ${message}`);
        bindings.diagnostics.push({ plugin: loaded.name, message });
        continue;
      }
      // Both MCP paths feed one registry: `register`'s add_mcp_server calls
      // came first, then the module's optional exported `mcpServers` object.
      registerManifestMcpServers(ctx, loaded.module);
      contexts.push(ctx);
      for (const message of ctx.diagnostics) {
        bindings.diagnostics.push({ plugin: loaded.name, message });
      }
      for (const registration of ctx._hooks) {
        registerHook(bindings.hooks, {
          ...registration,
          onError: (message) => bindings.diagnostics.push({ plugin: loaded.name, message }),
        });
      }
      if (workspace === null) continue;
      for (const tool of ctx._tools) {
        if (builtinHere.has(tool.name)) {
          console.warn(
            `[two-brothers] plugin "${loaded.name}" tool "${tool.name}" collides with a ` +
              "built-in tool; rejected",
          );
          continue;
        }
        const owner = claimedBy.get(tool.name);
        if (owner !== undefined && owner !== loaded.name) {
          const message =
            `tool ${JSON.stringify(tool.name)} already registered by plugin ${JSON.stringify(owner)} ` +
            "(first loaded registration wins; this one is skipped)";
          console.warn(`[two-brothers] plugin "${loaded.name}" ${message}`);
          bindings.diagnostics.push({ plugin: loaded.name, message });
          continue;
        }
        claimedBy.set(tool.name, loaded.name);
        const harnessTool = asHarnessTool(tool);
        bindings.tools.push(harnessTool);
        bindings.toolsByScope[effectiveToolScope(tool)].push(harnessTool);
      }
    }
    bindings.mcpServers = collectPluginMcpServers(contexts);
    return bindings;
  }

  /**
   * The load-time MCP server declarations of the selected plugins, plus their
   * load-time diagnostics — a read-only view for status surfaces.
   *
   * Unlike {@link bindingsFor} this never executes plugin `register` code:
   * each plugin's `LoadedPlugin.mcpServers` is the declaration set recorded
   * once at load (register-time `add_mcp_server` calls plus the module's
   * exported `mcpServers`), in the same activation order the per-run binding
   * would collect. That makes `GET /api/mcp` side-effect free with respect to
   * plugins — no repeated registrations per status poll, and no binding
   * diagnostics to discard. The map is snapshotted so the view is one load
   * generation, and unknown selection names are skipped exactly like
   * `bindingsFor`.
   */
  mcpServerDeclarations(active: readonly PluginSetting[]): {
    servers: PluginMcpServer[];
    diagnostics: PluginDiagnosticEntry[];
  } {
    const plugins = new Map(this.plugins);
    const servers: PluginMcpServer[] = [];
    const diagnostics: PluginDiagnosticEntry[] = [];
    const seen = new Set<string>();
    for (const entry of normalizePluginSettings(active)) {
      const loaded = plugins.get(entry.path) ?? plugins.get(pluginNameOf(entry.path));
      if (loaded === undefined || seen.has(loaded.name)) continue;
      seen.add(loaded.name);
      for (const server of loaded.mcpServers) servers.push(server);
      for (const message of loaded.diagnostics) diagnostics.push({ plugin: loaded.name, message });
    }
    return { servers, diagnostics };
  }
}
