# Plugin system

Status: implemented in the **TypeScript package** —
`packages/harness/src/plugins.ts` (module 4 of the port), with tests in
`packages/harness/tests/plugins.test.ts` (v1 surface),
`packages/harness/tests/plugincore.test.ts` (scopes, hooks, validation,
options) and `packages/harness/tests/integration.test.ts` (wiring into the
cooperative run). Declarative bundles live in
`packages/harness/src/pluginbundle.ts` with tests in
`packages/harness/tests/pluginbundle.test.ts`. This is where new plugin work
lands. The original prototype's
Python implementation was removed from the repository on 2026-11-04 (it lives
in git history); its plugin contract is recorded in the divergences section
below. The repo example is `plugins/notes.mts`; the loader does not read `.py`
files.

## What a plugin is

A plugin is a single ES module dropped into a `plugins/` directory (repo
root by default) that **registers tools, lifecycle hooks
and MCP servers** the brothers share. A tool is a typed function invoked
through the same bounded execution path as the built-in coding tools
(workspace confinement, permission broker, approval flow, runtime-event
history).

Plugins are **local and trusted-by-operator**: dropping a file into
`plugins/` is an explicit act by the machine's user. They run in-process
with the harness's privileges — the same trust model as any operator-installed
local tooling. Do not load plugins from network locations or other users'
directories.

## Module contract (v2)

A plugin module exports a top-level `register` function, sync or async:

```ts
export function register(ctx: PluginContext): void { ... }
```

`PluginContext` (exported by `src/plugins.ts`) offers:

- `ctx.add_tool(name, handler, options?)` — register one tool. The tool name
  must match `^[a-z0-9_-]{1,64}$`; anything else throws a `PluginError` with a
  bounded message at registration, and the fail-soft loader skips the plugin
  (the error lands in `errors[]`). The options form is:
  - `description` — model-facing description (`""` keeps the default).
  - `parameters` — the tool's argument schema (the JSON-Schema subset from
    `src/toolschema.ts`). Declaring it also **turns on dispatch-time
    validation**: a model-supplied argument object that fails the schema
    never reaches the handler and becomes a
    `plugin tool error: invalid arguments: args.code: expected string, got number`
    result, so the model can repair the call.
  - `scope` — `"shared"` (default), `"senior"` or `"junior"`.
  - `timeoutMs` — cooperative deadline around the handler, in milliseconds.
    Default **60 000 ms** when omitted. When the deadline expires the
    handler's `AbortSignal` aborts and the run stops waiting, surfacing a
    `plugin tool error: timed out after <ms> ms` result. The deadline is
    cooperative: a handler that never settles and ignores its signal cannot
    be forcibly killed (in-process JS offers no such thing), so the deadline
    bounds the wait, not the execution.
- `handler(args, signal?)` receives the model's arguments as one object and
  an `AbortSignal` as an optional second argument — aborted when the
  operator cancels the turn and when the tool's `timeoutMs` deadline expires
  — and returns the tool result: a string, or any
  JSON-serializable value (objects let the graph surface a structured status
  such as `"denied"`); a thrown exception becomes a failed tool result, never
  a crashed run.
- The legacy positional form `add_tool(name, handler, description?,
  paramsSchema?, role?)` still loads for plugin-source compatibility. Its
  `role` is validated and recorded but **does not scope assignment**
  (see "Scopes"), with a deprecation note in `ctx.diagnostics`; the
  `paramsSchema` shorthand (`name -> type-name`) stays unvalidated because
  it is lossy by design.
- `ctx.on_hook(name, handler)` — register a lifecycle hook (see "Hooks").
- `ctx.add_mcp_server(name, config)` — contribute an MCP server
  declaration for this plugin (see "Contributed MCP servers").
- `ctx.options` — the validated per-plugin settings object for this
  registration (`{}` when none were configured).
- `ctx.diagnostics` — non-fatal notes (deprecations, rejected options,
  failed hooks). Readable by the plugin; also surfaced by the manager.
- `ctx.log(message)` — write a one-line note into the server log
  (`[<plugin>] <message>`).
- `ctx.set_description(text)` — the plugin-level description shown by
  `GET /api/plugins`; an exported `description` string or the manifest's
  `description` is the fallback (JS modules have no docstrings).
- Confined workspace helpers bound to the *current run's* workspace:
  `ctx.workspace_read/list/search/write/edit/delete/shell`. They are thin
  bridges over `Workspace` — same confinement, same `PermissionManager`
  approval broker. `ctx.workspace_shell(command, timeout?, signal?)` forwards
  the handler's abort signal, so a cancelled turn cancels the shell. They
  raise `PluginError` when the run has no workspace (plugin tools are only
  offered to workspace-bound runs).

Optional module exports:

- `configSchema` — a JSON-Schema object (same subset) validating the
  plugin's settings. A rejected options object produces a diagnostic and
  the plugin still loads with `options = {}`. No schema = free-form
  options.
- `manifest` — `{name, version, description, …}`, recorded verbatim and
  never executed; `description` is the last description fallback.

Registration mechanics: the module is imported once per load (server start,
a settings save carrying a `plugins` change, and CLI `run`/`chat`/`serve`
start; a reload re-imports with a `?v=N` cache-bust so changed files are
picked up). For each run, the loader re-runs `register` against a fresh
per-run context bound to that run's workspace, so parallel runs never share
per-run context state and every file access goes through the run's own
approval broker. (The module *object* is shared: module-level globals and
two concurrent `register` calls see each other — keep plugin state in the
ctx closure, not in module globals.)

Loading rules:

- File name `[a-z0-9_]+` with a `.ts`, `.mts`, or `.mjs` extension (others
  ignored, including `.js`/`.cjs`, whose module kind is ambiguous without a
  package.json `type`).
- `.ts` plugin files are reparsed as ESM by Node under a `type`-less
  package.json (with a one-line warning) — prefer `.mts`, or give the
  plugins directory a `{"type": "module"}` package.json. The repo example
  uses `plugins/notes.mts`.
- **Fail-soft**: a plugin that throws on import or registration is skipped
  with its error recorded in the server log and listed in
  `GET /api/plugins` `errors[]`; other plugins and the built-in tools keep
  working. A plugin failing re-registration during a run is logged and
  skipped for that run only. In the CLI a load failure never blocks a run,
  and load diagnostics print only under `--verbose`.
- A plugin whose tool name collides with a built-in workspace tool fails
  registration (built-ins win — the plugin is skipped and listed in
  `errors[]`); the check also runs at run time against the live workspace
  tool set, where the colliding tool is skipped.
- **Cross-plugin collisions resolve deterministically, first wins.** When two
  active plugins register the same tool name, the first loaded registration
  (activation order) keeps the name and the later duplicate is skipped for
  that run — its plugin's other tools still register. The skip is surfaced
  through the run diagnostics (`bindingsFor(...).diagnostics`) and the server
  log, naming both plugins. Within one plugin, duplicate tool names fail the
  load as before.
- **A plugin selected twice is one plugin.** Selection is deduplicated by the
  resolved loaded plugin — the same name twice, or a name plus a path spelling
  of itself (`./notes`, `notes.ts`, an absolute path) — so its tools register
  once and its hooks run once; the first selection wins (its per-entry options
  apply) and each later duplicate is skipped with one diagnostic.
- No new runtime dependencies: a plugin may use only Node's standard library
  **and** the packages the harness already pins (e.g. `zod`). There is no
  plugin-level dependency installation.

## Declarative plugin bundles (no code)

A **bundle** is a plugin without code: a directory `plugins/<name>/` whose
`plugin.json` manifest declares a slash-command directory and/or a skills
root that the existing discovery engines consume. Loading a bundle never
imports or evaluates anything inside its directory — the manifest is parsed
with `JSON.parse` and its paths are realpath-confined, so a bundle gets the
command/skill surfaces only. Sources: `packages/harness/src/pluginbundle.ts`
with tests in `packages/harness/tests/pluginbundle.test.ts`.

Manifest contract (`plugin.json`):

```json
{
  "name": "standup",
  "description": "Daily standup helpers",
  "version": "1.0.0",
  "commands": "./commands",
  "skills": "./skills"
}
```

- At most **64 KiB**; a larger manifest fails the bundle (listed in
  `GET /api/plugins` `errors[]`).
- `name` (required) must match `^[a-z0-9_-]+$` and equal the directory
  name. `description` and `version` are optional strings.
- `commands` / `skills` are optional bundle-relative directory paths that
  **must start with `./`**. They are resolved against the bundle directory
  and realpath-confined: an absolute path, `../` traversal or an escaping
  symlink fails the bundle; a missing/non-directory target is an info
  diagnostic and the field is ignored.
- Runtime fields from the code-plugin surface (`tools`, `hooks`,
  `mcpServers`/`mcp_servers`, `options`, `register`, `configSchema`) are
  **info diagnostics and ignored** — bundles never execute code, register
  tools, hooks or MCP servers, and take no per-plugin options. Unknown fields
  are ignored silently.

Contribution rules:

- **Commands** are discovered from the bundle's `commands` directory and
  namespaced `<bundle>:<command>` (`/standup:triage the reports`). Expansion
  (`$ARGUMENTS`, `$1`..`$9`, `$$`), `argument-hint` and `mode` behave exactly
  like operator commands — including the `mode` override on run submission —
  because the bundle reuses `commands.ts` unchanged. The namespace can never
  collide with an operator command (their names never carry `:`).
- **Skills** are discovered from the bundle's `skills` root with bundle roots
  ordered **after** the operator roots, so an operator skill shadows a
  same-named bundle skill (first root wins, one diagnostic). Role scoping,
  prompt advertisement and `<skill>`-invocation delivery are the existing
  `skills.ts` behavior.
- A bundle markdown file (command template or `SKILL.md`) over **64 KiB** is
  skipped with a diagnostic; the bundle stays active (fail-soft).
- A bundle directory named the same as a code plugin file
  (`plugins/notes.mts` vs `plugins/notes/`) loses: the code plugin keeps the
  name and the bundle is skipped with a diagnostic.
- Reloads ride the same path as code plugins (server start, a settings save
  carrying `plugins`, CLI process start); bundle load notes surface in
  `GET /api/plugins` `diagnostics` and in the CLI/TUI under `--verbose`.

Bundles are local and trusted-by-operator like code plugins, but the
no-execution rule makes them the right shape for sharing command/skill packs
without reviewing executable code.

## Managing plugins

The plugin directory is `<cwd>/plugins` by default. Override it with
`--plugins-dir` or `TWO_BROTHERS_PLUGINS_DIR`; the server keeps its
module-relative default unless one of those is set.

### Web panel (Settings → Plugins)

The Settings dialog shows the plugin directory and a **Reload plugins**
button with a status line. Reload re-imports plugin modules and bundles,
clears the previous run's binding notes, and refreshes the panel; it does
not write settings or change the enabled selection.

- **Discover and enable.** Every discovered code plugin appears as a card
  with an enable checkbox (staged until **Save**), description, per-scope
  tool lines, hooks/MCP lines and version. Only an enabled-and-saved plugin
  shows its options editor; a disabled card asks you to enable and Save it
  first, and a checked-but-unsaved enable asks for Save first.
  Options apply immediately when you use **Apply options** and are
  validated against the plugin's `configSchema`. A missing-selection
  warning appears when settings name a plugin that is not in the directory.
- **Bundles.** Declarative bundles are always on. They appear as read-only
  bundle cards with version and surfaces; bundles take no options and
  cannot be disabled.
- **Notes and errors.** Plugin notes (diagnostics) and load-error details
  are shown in their own lists so a broken plugin does not hide the rest.

### CLI (`plugins list` / `plugins check` / scaffold / install)

Use the CLI for inspection, CI checks and local scaffolding. See
[`plugins` in the CLI reference](cli-reference.md#plugins) for flags and
the JSON shape.

```powershell
two-brothers plugins list
two-brothers plugins check
two-brothers plugins check --all --json
two-brothers plugins scaffold my_tool --plugins-dir ./plugins
two-brothers plugins install ./my_tool.mts --plugins-dir ./plugins
two-brothers plugins install ./my-bundle --name my_bundle --dry-run
```

- `plugins list` reports discovered code plugins, bundles, errors,
  diagnostics, missing selections and unselected discovered code files.
  It exits `0` (a listing, even when errors or missing selections are
  present).
- `plugins check` prints the same report and exits `1` when any plugin
  error or missing selection is present, else `0`. With `--json` the same
  JSON object is printed and the exit code still reflects errors/missing.
- `--all` imports every discovered code plugin (executes plugin code),
  including unselected ones, so it can diagnose plugins that would
  otherwise never be imported. Default behavior remains strict opt-in:
  unselected code plugins are never imported.
- `plugins scaffold <name>` writes a minimal `<name>.mts` with one example
  tool. It refuses an existing file unless `--force`; the name must match
  `^[a-z][a-z0-9_]{0,31}$`.
- `plugins install <source>` copies a single `.ts`/`.mts`/`.mjs` file or a
  bundle directory (containing `plugin.json`) into the plugin directory.
  Symlinked sources/entries are refused, an existing destination needs
  `--force`, and `--dry-run` returns the plan without writing. Installing a
  plugin does **not** enable it: select it in Settings → Plugins (or the
  persisted selection), which remains strict opt-in.

### TUI (`/plugins`)

The chordless `/plugins` command reports the effective state for the current
TUI session: the plugin directory, the strict-opt-in selection, each loaded
code plugin with its tool/hook counts, active bundles with version and
surfaces, and bounded load/binding diagnostics. It is read-only — no reload,
enable/disable or file writes; use `/keys reload` for chords and the web panel
or a restart to change plugin selection.

### Troubleshooting

| Symptom | Next step |
|---|---|
| Plugin not listed | Confirm the file is in the plugin directory (`--plugins-dir` / `TWO_BROTHERS_PLUGINS_DIR` / `<cwd>/plugins`), has a supported code-plugin name/extension or a bundle `plugin.json`, then use **Reload plugins** or `two-brothers plugins list`. |
| Plugin failed to load | Open the load-error details in Settings → Plugins or run `two-brothers plugins check`; fix the reported import/register error and reload. |
| Plugin options rejected | Check the inline options error; the value must satisfy the plugin's `configSchema`. Fix the value and apply again. If the card says the plugin is disabled, enable it and **Save** first: applying options never enables a plugin implicitly. |
| "Selected plugin was not found" | The saved selection names a plugin that is not discovered. Re-enable an existing plugin, remove the stale name from settings, or restore the plugin file, then reload/check. |
| Plugin file change not picked up | Click **Reload plugins** in Settings → Plugins, or restart the CLI/TUI process; normal runs do not hot-reload plugin files. |

## Scopes: shared by default, per-tool opt-in

**Adding a plugin makes it work for both agents unless a tool says
otherwise** (owner decision 2026-11-03). Settings keep one shared
active-plugin list:

```json
"plugins": ["notes", "calendar"]
```

`{ path: "notes", options: { ... } }` entries are the options-carrying form
(see "Per-plugin options").

- **Default / legacy tools → `shared`.** A tool registered without
  `scope`, and a tool registered with the legacy positional `role`, joins
  the `shared` scope of the `toolScopes` registry
  (`packages/harness/src/harness.ts`): the Junior's full tool belt and the
  Senior's bounded verification slice both receive it.
  `effectiveToolScope(tool)` is the single authority — it returns
  `"shared"` for `scopeSource === "legacy-role"` and otherwise
  `tool.scope ?? "shared"`.
- **Explicit `{ scope: "senior" }`** routes a tool to the Senior's verify
  slice only (verification aids the junior must not see).
- **Explicit `{ scope: "junior" }`** routes a tool to the Junior's
  delegation belt only (destructive work reserved for the delegated
  worker).
- `PluginManager.bindingsFor(activeNames, workspace)` returns
  `{tools, toolsByScope: {shared, senior, junior}, hooks, diagnostics}`;
  the server merges the buckets into the run's `toolScopes` and the CLI
  does the same through `mergePluginScopes`. `toolsFor()` remains the flat
  compatibility view (every tool, regardless of scope).
- **Senior plugins and mutation.** The Senior's built-in workspace tools are
  still filtered to the verification slice (`SENIOR_VERIFY_TOOL_NAMES`),
  but scoped/shared *plugin* tools join unfiltered — an operator-installed
  plugin tool may mutate from either role. Writes that go through the
  plugin's `ctx.workspace_*` bridge still pass through the `PermissionManager`
  broker (deny-on-stop applies); a plugin's own side effects outside that
  bridge are not brokered (see Confinement and permissions).

## Hooks

`ctx.on_hook(name, handler)` registers one handler; `HOOK_NAMES` is the
complete set:

| Hook | Event | May change |
|---|---|---|
| `session_start` | `{session_id, workspace}` | observe only |
| `session_end` | `{session_id, status}` (`completed`/`cancelled`/`failed`) | observe only |
| `before_tool_call` | `{role, tool, args}` | `args` in place; `deny` / `return {deny}` veto |
| `after_tool_call` | `{role, tool, args, result}` | `result` in place |

Semantics (`dispatchHook`):

- Handlers run in registration order (plugin activation order first).
- **Fail-soft**: a throwing/rejecting handler is recorded on its plugin's
  diagnostics (and in the dispatch result's `errors`) and never propagates.
- **Deny is monotonic**: once a handler denies, a later handler cannot
  clear it.
- A `before_tool_call` deny emits `tool_completed` with status `blocked`
  and the denial text is returned as the tool result, so the model sees the
  policy reason in its next turn. `after_tool_call` runs before the result
  is compacted and emitted, so a rewrite is what the transcript and the
  evidence lines carry.

`HarnessOptions.hooks` is the wiring seam; the server passes every run's
binding registry and the CLI passes its loaded registry.

## Contributed MCP servers

A plugin can bring its own MCP server — the same declaration `--mcp-config`
accepts, in either of two equivalent forms:

```ts
import type { PluginContext } from "@two-brothers/harness";

export function register(ctx: PluginContext): void {
  // imperative: recorded while the plugin loads
  ctx.add_mcp_server("calendar", {
    command: "npx",
    args: ["-y", "@example/calendar-mcp"],
    role: "shared", // "shared" | "senior" | "junior" (default "junior")
    timeoutMs: 30_000,
  });
}

// declarative alternative, ingested after register() ran
export const mcpServers = {
  notes: {
    url: "https://example.com/mcp",
    headers: { Authorization: "Bearer ${NOTES_TOKEN}" },
  },
};
```

- A name must match `[a-z0-9_-]+` and the config is exactly one
  `mcpServers` entry: stdio `command`/`args`/`env`/`cwd`, or streamable-HTTP
  `url`/`headers`, plus the optional `role` and `timeoutMs`. `${VAR}` in
  `env`/`headers` expands from the environment at connect time.
- Bad names and malformed configs become diagnostics, never throws; the rest
  of the plugin keeps loading. `loadPlugins` ingests the exported object
  after `register`, so register-time calls come first.
- Both forms feed `PluginBindings.mcpServers`; each run folds them under the
  configured `--mcp-config` base with `mergeMcpConfig`: a configured server
  wins a name collision, then the first plugin to contribute the name, and
  every collision is reported (stderr in the CLI, the server log in `serve`).
- Wiring: `run`/`chat` merge the declarations per run; `serve` does the same
  (the CLI forwards `--mcp-config` to the server) and closes the MCP client
  after the run. The merged servers' tools join the `shared`/`senior`/
  `junior` scopes, so namespacing (`mcp__<server>__<tool>`), the 20 KiB
  result clip and the per-call timeout apply unchanged. A missing configured
  file warns and keeps the plugin-contributed servers.
- **Default role asymmetry.** Plugin tools are `shared` by default (an
  `add_tool` call with no `scope`; see [Scopes](#scopes-shared-by-default-per-tool-opt-in)),
  but a plugin-contributed MCP server defaults to `role: "junior"` when `role`
  is omitted (applied in `packages/harness/src/mcp.ts` `loadMcpTools` as
  `spec.role ?? "junior"`; `packages/harness/src/plugins.ts` `add_mcp_server`
  validates and stores the declaration). MCP servers are role-scoped
  declarations, so the conservative default keeps a contributed server off the
  Senior unless the author opts in. To make a contributed server visible to both
  roles, set `role: "shared"`; to restrict it to the Senior, set
  `role: "senior"`. The `role` field accepts `shared`, `senior`, or `junior`;
  there is no separate opt-up mechanism beyond setting `role`.

## Per-plugin options

Settings entries may carry per-plugin settings:

```json
"plugins": [
  "notes",
  { "path": "calendar", "options": { "timezone": "Europe/Berlin" } }
]
```

- Options are validated against the plugin's optional exported
  `configSchema`; a rejected object loads as `{}` plus one diagnostic.
- `PluginManager.setSettings(...)` + `reload()` apply new load-time options.
  The server's settings save hands each entry to the manager before the
  reload; per-run `bindingsFor` re-resolves them (an explicit entry's
  options win over the manager's).
- The store round-trips both shapes (`PluginSelection = Array<string |
  {path, options}>`); legacy per-role plugin sections merge into the same
  list on read.

## Persistence, env and API

- **Persistence.** The list lives in `sessions/settings.json` as the
  top-level `plugins` array (same store as the role settings; not
  encrypted — plugin names and options are not secrets). A legacy per-role
  section (`"plugins": {"senior": [...], "junior": [...]}`) or legacy
  top-level `plugins_senior` / `plugins_junior` keys are merged into the
  shared list on read — deduplicated, senior names before junior names —
  and the old keys are dropped on the next save.
  `SettingsStore.readPlugins()` returns the merged selection; `write()`
  accepts either shape.
- **UI.** Settings → Plugins shows the plugin directory, a **Reload plugins**
  action with a status line, and discovery cards for every code plugin.
  Each code-plugin card has an enable checkbox (staged until **Save**),
  description, per-scope tool lines, hooks/MCP lines and version. Only an
  enabled-and-saved plugin shows its per-plugin options editor; **Apply
  options** changes take effect immediately and are validated against
  `configSchema`. The panel also shows missing-selection warnings,
  always-on bundle cards with version and surfaces, plugin notes
  (diagnostics), and load-error details.
- **Env aliases (deprecated).** `TWO_BROTHERS_PLUGINS_SENIOR` /
  `TWO_BROTHERS_PLUGINS_JUNIOR` (comma-separated) are still accepted as
  additive aliases merged into the shared set; like the other
  `TWO_BROTHERS_*` env values they are an overlay and are never persisted.
  The plugin **directory** is `--plugins-dir`, else
  `TWO_BROTHERS_PLUGINS_DIR`, else `<cwd>/plugins` for the CLI; the server
  keeps its module-relative default unless one of those is set.
- **API.**
  - `GET /api/plugins` → `{directory, plugins: [...], errors: [{plugin, error}]}`.
    `directory` is the scanned plugin directory. Each plugin entry carries
    `name`, `description`, `roles`, `kind` (`"code"` or `"bundle"`),
    `configSchema`, `options`, `toolsByScope`, `file`, `hooks`, and
    `mcpServers`. `file` is the absolute module path for a code plugin or the
    bundle directory for a declarative bundle. Code plugins report `version`
    when the exported manifest `version` is a non-empty string; bundles carry
    their manifest `version` and `surfaces: {commands, skills}`. `hooks`
    lists distinct hook names; `mcpServers` lists contributed MCP server
    names. `roles` stays `["shared"]` for any tool-carrying code plugin
    (`[]` when it registered none, and for bundles) — the byte-compatible
    historical view. `configSchema` is the serialized JSON schema (`null`
    when absent or not serializable) and `options` is the current effective
    validated object (`{}` when none/rejected). `toolsByScope` is the
    per-tool scope assignment from `effectiveToolScope`
    (`{shared, senior, junior}` tool-name lists); bundles report
    `configSchema: null`, `options: {}`, empty scope buckets, `hooks: []`,
    and `mcpServers: []`. When there are notes, an additive top-level
    `diagnostics: string[]` carries load-time notes plus the last run's
    binding notes (`plugin: message`); it is omitted when empty so the
    shipped fields stay byte-compatible.
  - `POST /api/plugins/reload` re-imports plugin modules and bundles,
    clears the previous run's binding notes, and returns the same payload as
    `GET /api/plugins`. It does not write settings or change the enabled
    selection.
  - `GET /api/mcp` → `{configured, lastRun}` (the opencode MCP visibility
    model). `configured` lists every merged server — config file plus plugin
    contributions, config winning name collisions — as
    `{name, source, plugin, role, transport, target}`: `source` is `"config"`
    or `"plugin"` (`plugin` names the contributor, else `null`), `role` is
    the effective role exactly as the loader computes it, `transport` is
    `"stdio" | "http" | "invalid"`, and `target` is the bounded (200 chars)
    command line or URL — env maps and header values never appear. `lastRun`
    is `null` until a run whose merged server set was non-empty finishes its
    MCP load, then `{at, session, runId, servers}` with one
    `{name, status: "connected" | "failed", error?, toolCount}` per merged
    server (`error` bounded to 300 chars, present only on failure). A run
    with nothing configured leaves `lastRun` untouched.
  - `PUT /api/plugins/{name}/options` with body `{options: {...}}` validates
    the object against the plugin's exported `configSchema` through the same
    path `loadPlugins` uses, persists it as the `{path, options}` entry in
    the shared `plugins` settings list, and reloads the manager so the new
    options apply to the next run (the same trigger as a plugins-carrying
    settings save). The plugin must already be in the persisted selection;
    the route never enables a plugin as a side effect. Responses:
    `200 {name, options}` on success; `400` for options rejected by the
    schema, a malformed body, or a declarative bundle (bundles take no
    options); `404` for an unknown plugin; `409` when the plugin is not
    enabled or is in `errors[]` (unavailable), with the reason as the
    detail.
  - `GET /api/settings` and the `PUT` response carry the effective shared
    selection under the top-level `plugins` key. `PUT /api/settings`
    accepts the shared list (with `{path, options}` entries) and a legacy
    per-role object (merged); a save carrying `plugins` updates the
    manager settings and reloads it.
- **CLI parity (strict opt-in).** `run`, `chat`, `tui` and `serve` all read
  the same persisted selection — `sessions/settings.json` (resolve it with
  `SettingsStore.readPlugins()` / the shared
  `settings_store.ts::resolvePluginSelection`, which adds the env overlay) —
  and `run`/`chat`/`tui` load **only the selected code plugins**
  (`PluginManager` `{ selectedOnly: true }`): a code file merely discovered
  in the plugin directory is never imported or executed unless the operator
  persisted it (web Settings / `PUT /api/settings`) or named it in the
  `TWO_BROTHERS_PLUGINS_SENIOR`/`_JUNIOR` env overlay. There are no
  `--plugin` flags. `--sessions-dir` on `run`/`chat` (default
  `<cwd>/.two_brothers/sessions`) picks the settings store to read; it does not redirect
  `--session-file`. The read-only `plugins list|check` commands provide the
  same discovery/diagnostics view from the CLI (see
  [Managing plugins](#managing-plugins)); strict opt-in is unchanged, and
  `plugins check --all` is an explicit code-execution diagnostic, not a
  change to default loading. The server keeps importing every discovered
  plugin so `GET /api/plugins` can list them all; its per-run binding is
  opt-in through `bindingsFor`. Hooks apply to every run; plugin **tools**
  are only offered to workspace-bound runs, so `serve` runs over a
  workspace and a `tui --workspace <dir>` run get them, while a plain CLI
  run (no workspace concept) gets hooks/skills only. Declarative bundles
  flow through the same manager on every surface and never execute code.

## Confinement and permissions

- Plugin tools operate inside the same `Workspace` confinement as the coding
  tools: any file access must go through the workspace root, and writes /
  shell-like side effects that go through the workspace bridge
  (`ctx.workspace_*`) pass through the `PermissionManager` approval broker
  exactly like built-in tools (operator approval required by default, deny on
  stop, sensitive paths refused). The effective
  [approval mode](cli-reference.md#approval-modes) applies to those bridged
  plugin actions too — `readonly` denies their mutations without asking,
  `edits` auto-allows writes/edits, and `allow-all` runs everything (with its
  visible warning); a mode never bypasses workspace confinement or the
  sensitive-path refusal, and a plugin can neither read nor change the policy.
  A plugin that performs side effects outside the workspace bridge (its own
  network calls, arbitrary paths) is out of scope — plugins are workspace
  tools, not agents.

## Example

A plugin with a scoped tool, validated args, an option, and a hook:

```ts
import type { PluginContext, JsonSchemaSubset } from "@two-brothers/harness";

export const description = "Note keeping with a review audit trail";

export const configSchema: JsonSchemaSubset = {
  type: "object",
  properties: { maxChars: { type: "integer", minimum: 1 } },
  additionalProperties: false,
};

export function register(ctx: PluginContext): void {
  const maxChars = Number(ctx.options.maxChars ?? 500);

  ctx.add_tool(
    "write_note",
    async (args) => {
      const text = String(args.text).slice(0, maxChars);
      const result = await ctx.workspace_write(String(args.filename ?? "notes.txt"), text);
      return result.status === "ok" ? `note saved` : result;
    },
    {
      description: "Write (overwrite) a short note file inside the workspace",
      parameters: {
        type: "object",
        properties: { text: { type: "string" }, filename: { type: "string" } },
        required: ["text"],
        additionalProperties: false,
      },
      scope: "junior",
      timeoutMs: 10_000,
    },
  );

  // senior-only read-only audit helper
  ctx.add_tool(
    "audit_notes",
    () => ctx.workspace_read("notes.txt"),
    { description: "Audit the junior's notes", scope: "senior" },
  );

  ctx.on_hook("before_tool_call", (event) => {
    if (event.tool === "workspace_run_shell" && /\brm\b/.test(String(event.args.command ?? ""))) {
      return { deny: "destructive shell commands are disabled by this plugin" };
    }
  });
}
```

The repo's `plugins/notes.mts` is the minimal shipped example: the options
call shape with an explicit `scope: "junior"` (no options, hooks, or MCP
servers — just the scoped tool above).

## Divergences from the original prototype's plugin contract

These are deliberate, documented differences from the removed prototype's
plugin module; the wire/API-visible behavior is unchanged.

- Plugin files are **ES modules** (`register` may be sync or async), not
  Python modules; `PluginManager.bindingsFor`/`toolsFor` are async and take
  `(activeNames, workspace)` because dynamic `import()` is async. Scope
  routing, hooks, argument validation and per-plugin options are TS-first
  additions; the prototype kept its per-role lists.
- `params_schema` **is** the argument spec: there is no runtime signature
  introspection of the model adapter, so a full JSON Schema is used
  directly and the shorthand is translated to typed properties. Only the
  options-form `parameters` schema is validated at dispatch time.
- No module-docstring fallback for the description — use
  `ctx.set_description(...)`, export a `description` string, or set
  `manifest.description`.
- Method names keep the prototype's `snake_case` contract verbatim (same as
  the `Workspace` tool methods), so a plugin reads identically to the original.

## Out of scope (today)

Remote/marketplace plugins, dependency installation, per-plugin permission
grants, UI for plugin I/O beyond tool calls in the chat. Plugin-contributed
MCP servers are shipped (see "Contributed MCP servers"; slash commands live
in `packages/harness/src/commands.ts`).