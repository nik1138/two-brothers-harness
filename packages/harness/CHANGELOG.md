# Changelog

All notable changes to `@two-brothers/harness` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- `@earendil-works/pi-mcp` 1.5.0 → 1.8.0 (cross-spawn 7.0.x → 7.1.2), clearing
  the Windows command-injection advisories in the MCP runtime dependency
  chain. Lockfile-reviewed; the full gate is re-run before 0.1.0.

## [0.1.0] — 2026-12-05

First minor release after 0.0.2 (2026-11-18). The entries below record every
change since the 0.0.1 release section; 0.0.2 was cut from this range and has
no separate section of its own.

### Highlights

- **TUI is the interactive product:** session fork (`/fork`), rewind
  (`/rewind`), run history (`/runs`), plugin report (`/plugins`), a workspace
  picker (`/workspace`), keys-file schema v2 with app-namespace and transcript
  actions rebindable, the in-TUI `/keys edit` editor, `/keys show|reload`,
  opt-in `--keys-watch`, Home/End transcript jump, opt-in SGR mouse-wheel
  scrolling, memoized transcript rendering, a parked-content indicator,
  persisted-reasoning replay, the provider-connect view and the plan/todo panel.
- **Web workspace:** queue **Run next** with an authoritative `queue_position`,
  **Send now** steering for queued tasks, workspace-required runs, a composer
  model switch and per-role reasoning effort, permission presets with a
  full-access confirmation, plugin management with reload and per-plugin
  options, explicit provider-discovery selection, session pin/archive/filter
  and the trash dialog, run-history and run-undo dialogs, the telemetry card,
  served-app security headers with a strict CSP, accessible palettes and accent
  themes, configurable keybindings, markdown quoting/mentions and touch-safe
  transcript actions.
- **Session store:** soft-delete trash with restore/purge (30-day retention
  default, nothing automatic), `backup`/`restore` (plain and gzip manifests),
  `gc`, `lock`/`unlock`, `repair`, `import`, self-contained HTML export, opt-in
  directory layout, and the project-local `.two_brothers/` default data
  directory (treated as sensitive by workspace tools).
- **CLI:** `support` diagnostics bundle, `runs list|show` (text/json/markdown,
  atomic `--out`), `plugins list|check|scaffold|install`, `workspaces
  list|add|remove|rename` (+ `--pick`), the `sessions` trash/gc/lock/unlock/
  repair/import commands, the expanded `doctor` checks (session-store
  integrity, storage footprint, writer lock, roles, web assets, plugins, TUI
  keys), structured `serve --log-file` with startup rotation, and the
  `GET /api/health` / `GET /api/metrics` observability endpoints.
- **Providers and cooperation:** per-role endpoints resolved from presets or
  explicit fields, per-role model identity plus usage and cost on run records
  and in the web/TUI surfaces, subscription provider presets, model discovery,
  per-model reasoning effort, Anthropic prompt caching with honest cache
  accounting and extended-thinking passback, retry-after/jitter handling with
  the provider error registry, mutating and read-only helper subagents with
  approvals, real `auto` routing (solo/consult/work), mid-run operator
  steering, and the `ask_user` operator-question tool.
- **Safety and robustness:** workspace-required serve runs, spill retention and
  bounds, non-UTF-8 refusals for reads and edits, plugin import/registration
  deadlines, settings schema versioning with downgrade protection, the
  local-request guards, and the Windows native-dialog visibility/cancel fixes.
- **Verification:** two-platform CI (ubuntu Node 22/24 + Windows Node 24), the
  docs↔CLI drift guard, real-socket fault injection, the browser E2E matrix,
  the hermetic scale suite, and this release's behavior-preserving structural
  split of `cli.ts`, `provider.ts`, `server.ts`, `workspace.ts` and the TUI view
  modules into focused modules.

### Fixed

- **Windows folder dialog opened behind the app:** the native picker is spawned by the background `serve`/TUI process, so Windows refused it foreground rights; the dialog could exist but stay behind a fullscreen app while the web showed “Waiting for the dialog…”. The Windows helper no longer uses an offscreen owner form. It compiles a bounded C# promoter (`Add-Type`) that finds the real visible `#32770` dialog of the picker process and re-asserts `WS_EX_TOPMOST` with `SetWindowPos`/`BringWindowToTop`, with a best-effort foreground/`AttachThreadInput` fallback; the dialog now appears above the app and accepts keyboard focus. Cancel (exit 2), initial path, New Folder, the 4-minute bound and the `PickDirectoryOutcome` contract are unchanged. A Windows-only hermetic `Add-Type` compile test covers the embedded helper.

### Added

- **Project-local `.two_brothers/` data directory:** Two Brothers runtime data for a workspace now defaults to `<cwd>/.two_brothers/`, with the sessions store at `<cwd>/.two_brothers/sessions/` (same store layout as before: `settings.json`, `workspaces.json`, session JSONL/meta/runtime/spill/undo/subagents/trash, writer/layout files). Explicit `--sessions-dir`, `ServerOptions.sessionsDir`, and TUI `sessionsDir` continue to win byte-for-byte. Existing `sessions/` stores are never auto-moved or auto-copied; migrate once with `New-Item -ItemType Directory -Force .two_brothers; Move-Item sessions .two_brothers\sessions` (PowerShell) or `mkdir -p .two_brothers && mv sessions .two_brothers/sessions` (sh), or keep using `--sessions-dir sessions`. Because `.two_brothers/` lives inside the model workspace, workspace tools now treat it as a sensitive directory (case-insensitive) and refuse/skip reads, listings, search, and file indexing there to prevent model access to transcripts/settings/keys. `.gitignore` ignores `/.two_brothers/` and `/packages/harness/.two_brothers/` while keeping the legacy `/sessions/` ignores.
- **Queue Run next:** `POST /api/runs/{run_id}/run-next` moves one queued run to the front of its own session's waiting queue (a reorder only: a running/waiting run is never pre-empted or cancelled, and no runtime event is emitted). `200 {run_id, session, position}`; 404 unknown; 409 for a non-queued run (naming its status) or one already starting. Active runs expose an additive `queue_position` on `GET /api/runs` and `GET /api/runs/{run_id}` (1 = running/waiting; queued waiters 2, 3, …), so the web queue dock can show the authoritative order. The web dock gained a per-row **Run next** action with no optimistic reorder (the refreshed backend order wins).
- **Cancel the native folder dialog:** `POST /api/fs/pick-directory/cancel` aborts the active loopback-only OS dialog and returns `{cancelled:true}` (409 when none is open). `pickDirectory` accepts an `AbortSignal`; cancellation is distinct from timeout/failure, releases the single-flight slot at cancel time, and the pick route resolves `{cancelled:true}`. The web **Choose folder…** flow now offers **Cancel the system folder dialog**, keeps the current folder intact, and shows an honest notice (409 is settled as already closed).
- **Plugin scaffold/install and TUI `/plugins`:** `plugins scaffold <name>` writes a minimal `.mts` template; `plugins install <source>` copies a `.ts`/`.mts`/`.mjs` plugin file or a `plugin.json` bundle directory into the plugins directory (symlinked sources refused, existing destinations need `--force`, `--dry-run` plans only). Installing never enables a plugin. The read-only TUI `/plugins` command reports the directory, strict-opt-in selection, loaded code plugins with tool/hook counts, active bundles, and bounded diagnostics.
- **Workspace CLI and TUI picker:** `two-brothers workspaces list|add|remove|rename` manages `<sessions-dir>/workspaces.json` (the same registry serve and the TUI read); `workspaces add --pick` opens the native folder dialog, and removal never touches files. The TUI `/workspace` command reports a `--workspace` binding read-only, or opens a picker of registered workspaces plus an unbind row when no startup flag pinned one; the chosen root applies from the next turn (idle-only, refused while compaction runs).
- **TUI keybindings (app-namespace slice):** schema v2 `bindings` now also accepts `find`, `agents`, `steer` and `external-edit` (v1 stays globals-only). Rebinding replaces the command's default chord, defaults become dead, and uniqueness stays global across `bindings` and `transcript`; modal surfaces remain fixed and cross-namespace co-live reuse is not enabled. `/keys show` reports the app overrides.
- **Session-trash retention default and observability:** `sessions trash purge` without `--older-than-days` applies the 30-day default (reported as default; explicit values still work), and `sessions trash list` reports the retention window, entry count and oldest entry age. Nothing is deleted automatically.

- **Native system folder picker:** added `POST /api/fs/pick-directory` (local loopback-only, one dialog at a time, 4-minute timeout, `501` when no platform helper is available; Windows uses `System.Windows.Forms.FolderBrowserDialog` with `ShowNewFolderButton`, macOS uses `osascript choose folder`, Linux tries `zenity` then `kdialog`). The web workspace finder now shows a prominent **Choose folder…** action with an in-app browser fallback, and a picked folder is selected for immediate confirmation; the system dialog also supports creating a new folder.
- **Queued-task Send now:** `POST /api/runs/{run_id}/force` steers a queued task's text into the active running or approval-parked run of the same session as ordinary operator steering. The queued run is cancelled only after the steered text is actually applied; if the active run ends first, the queued task stays queued and runs normally. Duplicate Send now requests while the same task is still pending against a still-active run are rejected as already forced. The web queue dock exposes the action, and forced steering appears in the transcript as a `You` message with a **steer** chip (the raw `[[OPERATOR STEER]]` marker stripped). Only the task text is transferred; the queued task's mode, workspace and other request fields are not.

- **Plugin discovery metadata and reload:** `GET /api/plugins` now reports the scanned plugin `directory` and, per plugin, the absolute `file` (module path or bundle directory), code `version` (exported manifest `version` when non-empty), distinct `hooks`, contributed `mcpServers`, and bundle `surfaces: {commands, skills}`. The additive top-level `diagnostics` field is still present only when non-empty. `POST /api/plugins/reload` re-imports plugin modules and bundles, clears the previous run's binding notes, and returns the same payload as `GET /api/plugins` without writing settings or changing the enabled selection.
- **Web plugin management panel:** Settings → Plugins shows the plugin directory, a **Reload plugins** action with a status line, discovery cards for every code plugin (enable checkbox staged until Save, description, per-scope tool lines, hooks/MCP lines, version, and a per-plugin options editor for enabled plugins whose options apply immediately and are validated by `configSchema`), missing-selection warnings, always-on bundle cards with version/surfaces, plugin notes (diagnostics), and load-error details. `PUT /api/plugins/{name}/options` now refuses a plugin that is not in the persisted selection with a `409` instead of enabling it implicitly, so options can never opt a plugin in as a side effect.
- **Plugin CLI diagnostics:** added read-only `two-brothers plugins list` and `plugins check` commands (`--plugins-dir`, `--sessions-dir`, `--json`; `check --all` imports every discovered code plugin and executes plugin code). `list` exits `0`; `check` exits `1` on load errors or selected-but-missing names. Default behavior remains strict opt-in: unselected code plugins are never imported.
- **Plugin management docs:** documented the plugin management workflow, API fields/reload route, CLI diagnostics, troubleshooting, and final program-10 validation evidence in `docs/plugins.md`, `docs/quickstart.md`, `docs/troubleshooting.md`, `docs/testing.md`, and `docs/backlog.md`.

- **Session trash:** `DELETE /api/sessions/{name}` now moves a session to `<sessions-dir>/trash/` instead of unlinking it and returns `{deleted, trash: {id, deleted_at}}`. Added `GET /api/sessions/trash`, `POST /api/sessions/trash/{id}/restore`, `DELETE /api/sessions/trash/{id}`, and `POST /api/sessions/trash/purge` (`older_than_days`, positive integer). CLI adds `sessions trash list`, `sessions trash restore <id>`, and `sessions trash purge --older-than-days <n> [--dry-run]` (mutating commands take the store writer lock and refuse a live writer; restore never overwrites). Trash entries preserve flat/dir session files and sidecars, roll back partial moves, refuse symlink/reparse paths, and validate ids against the trash root. Docs: `docs/cli-reference.md`, `docs/session-storage.md`, `docs/troubleshooting.md`.

- **`sessions lock` / `sessions unlock`:** `sessions lock` reports the sessions-store writer lock as `absent`, `live`, `stale`, `unknown`, or `malformed` with owner/pid/created, a bounded human line, and stable `--json` output (exit 0). Liveness uses `process.kill(pid, 0)` with `EPERM`=live, `ESRCH`=stale, other/throw=unknown; no other signal is sent. `sessions unlock` removes only the exact inspected `.writer.json` after an identity snapshot (dev/ino/size/mtime) and re-lstat before unlink; it removes provably stale locks (dead pid on this host), refuses live locks (exit 1), requires `--force` for malformed/unknown-shape or unknown-liveness locks, never deletes anything but `.writer.json`, and reports an honest no-lock exit 0. Docs updated in `docs/cli-reference.md`, `docs/session-storage.md`, and `docs/troubleshooting.md`.
- **`sessions gc`:** bounded retention for derived session-store artifacts. `sessions gc [--sessions-dir <dir>] --older-than-days <n> [--dry-run] [--json]` prunes only `undo/`, `spill/`, `runtime/`, and `subagents/` files older than `n` days (positive integer required; `0`/invalid exit `2`). It acquires the store writer lock around scan+delete and refuses a live writer (exit `1`), never touches session JSONL, `meta.json`, `settings.json`, `workspaces.json`, `.layout.json`, `.writer.json`, or `trash/`, never follows symlinks/reparse points, and reports per-category counts/bytes with honest partial/unreadable notes. `--dry-run` reports only; deletions are fail-soft per file but counted, and the command exits `1` if any deletion failed. A missing sessions dir is an honest empty result. Docs: `docs/cli-reference.md`, `docs/session-storage.md`, `docs/troubleshooting.md`.
- **Web sidebar session filter:** the session sidebar shows a compact `Filter sessions` input whenever at least one session exists. Filtering is client-side, case-insensitively matches session title, workspace name, or session stem, shows an `N of M` count while active, preserves selection and keyboard focus, and shows `No sessions match` when nothing matches. `Escape` or the clear button clears the filter and restores focus to the input. No API, server, or `Ctrl/⌘+K` search-overlay behavior changes.
- Session pinning: per-session metadata now stores an optional `pinned` boolean
  (additive, default `false`, preserved across metadata edits and layout moves);
  the sessions list/detail HTTP routes expose `pinned` as an additive field so
  existing consumers that ignore unknown fields are unaffected, and
  `GET /api/sessions` order remains unchanged (mtime descending).
  `PATCH /api/sessions/{name}` accepts `{"pinned": boolean}` alone or combined
  with `title`/`workspace_id`; the CLI adds `sessions pin|unpin <name>`, marks
  pinned rows in human list output, and reports `pinned` in JSON list/show
  output. The web sidebar adds a Pin/Unpin row action with optimistic update,
  rollback and a bounded error on failure, an always-visible pin indicator,
  and pinned-first sorting within each workspace group (stable; filter,
  group, collapse and selection state preserved).
- **Web session archive:** sessions can be archived from the row menu and hidden from the sidebar by default; a "Show archived (N)" toggle reveals archived rows (muted, with an archive marker), preserves pinning and pinned-first ordering within the visible set, and keeps the selected archived session open even when hidden. Filtering applies to the visible set while the toggle is off, and archived rows can be unarchived from the same menu with optimistic update and rollback on failure.
- **Web soft-delete awareness:** deleting a session shows an Undo notice when the backend returns trash metadata, and the sidebar footer opens a "Recently deleted…" dialog to restore or permanently delete trashed sessions with honest degradation on older backends.
- **`GET /api/metrics` in-memory observability endpoint:** the `serve` backend now exposes an additive read-only `GET /api/metrics` endpoint returning `200` with `Cache-Control: no-store` and a fixed-key JSON snapshot `{version, since, uptime_seconds, counters, gauges}`. Counters are monotonic: `runs_submitted`, `runs_completed`, `runs_failed`, `runs_cancelled`, `tool_calls`, `tool_errors`, `approvals_requested`, `approvals_allowed`, `approvals_denied`, `tokens_input`, `tokens_output`. Gauges are point-in-time: `runs_active`, `runs_queued`, `runs_awaiting_approval`, `sse_clients`. The endpoint never acquires the writer lock, returns before any run, and contains no prompt/task/model-output content. Docs: `docs/cli-reference.md`.
- **Web Settings Telemetry card:** Settings → Advanced now shows a read-only Telemetry card that fetches `GET /api/metrics` on open and on manual Refresh (no polling). It displays uptime, since, and the fixed counter/gauge keys as a compact labeled list, treats all-zero snapshots as valid, reports errors inline, and shows an unsupported state for 404 responses from older backends. No settings are written.
- **`support` diagnostics bundle:** `two-brothers support [--sessions-dir <dir>] [--out <path>] [--json] [--force]` writes a read-only local diagnostics JSON bundle for sharing. The bundle includes `generated_at`, package name/version, node/platform/arch, absolute `sessions_dir`, layout, read-only writer lock state, local doctor checks (`sessions-integrity`, `storage`, `writer-lock`, `roles`, `web-assets`, `plugins`, `tui-keys`) with no network/endpoint probe, a session-storage counts/bytes summary, a curated settings summary, and `TWO_BROTHERS_*` environment variable names only (never values). It never includes API keys, tokens, secrets, passwords, encrypted blobs, session payloads, task text, prompt text, or tool output. Default output is `two-brothers-support-<UTC yyyyMMdd-HHmmss>.json` in cwd with `-1` collision suffixes; `--out` refuses overwrite unless `--force`; writes are atomic. The command does not create the sessions directory, mutate settings, or acquire the writer lock, and works with a missing store. Human output prints path, bytes, and a review-before-sharing line; `--json` prints only `{path, bytes}`. Docs: `docs/cli-reference.md`, `docs/troubleshooting.md`.
- **`runs` history CLI:** Added read-only `two-brothers runs list` and `runs show <run_id>` commands that project run history from session runtime sidecars across both store layouts, with tolerant JSONL parsing, bounded limits, `--json` output, and no writer-lock acquisition. `runs show` now also supports `--format text|json|markdown` (`--json` remains an alias for `--format json`), with a self-contained Markdown report (escaped table cells, honest `limited`/`skipped_files`/`truncated` notes) and atomic `--out <path>` writing with `--force` overwrite protection.
- **Persisted run-history HTTP routes:** Added read-only `GET /api/sessions/{name}/runs?limit=N` (default 50, max 200) and `GET /api/sessions/{name}/runs/{run_id}?limit=N` (default 200 events, max 500) on the serve backend. Responses project runtime sidecars through the same bounded `runhistory` reader, keep session scope strict (no directory materialization, unknown session/run 404), return honest empty lists when no sidecar exists, require no writer lock, and send `Cache-Control: no-store`.
- **TUI run-history overlay:** Added a read-only `/runs` overlay (chordless, in the built-in command registry/help) for the current session's persisted run history. It lists runs newest first (short run id, status, age, duration, tools/approvals, tokens when present), supports `↑`/`↓` navigation, `Enter` for bounded detail timeline, `Esc` to close detail then the overlay, and `r` to refresh. The overlay reads through the bounded `runhistory` reader only, never acquires the writer lock, never writes session state, and reports honest states for in-memory sessions, missing sessions dir, no recorded runs, missing/unreadable sidecars, and limited/skipped scans.
- **Structured serve log (`serve --log-file`):** opt-in `serve --log-file <path>` appends one bounded JSON object per line for operator diagnosis (`server_start`, `request`, `run`, `server_stop`, `log_error`), default off with no behavior change. Request paths strip query/userinfo and the log never records headers, cookies, secrets, task/prompt text, tool output, approval detail, or session payloads; `session` is the session file name only. Each line is capped at 4096 chars by clipping string fields. A later write failure warns once on stderr and serving continues (fail-soft), while an invalid startup path (directory/unwritable) fails startup with exit code 2. Docs: `docs/cli-reference.md`, `docs/troubleshooting.md`.
- **Serve log startup rotation:** when `--log-file <path>` exists and is at or above `SERVE_LOG_ROTATE_BYTES` (10 MiB) at startup, the server removes an existing `<path>.1` (Windows-safe) and renames the current log to `<path>.1`, then starts a fresh `<path>`. Below the threshold nothing changes. A rotation failure is fail-soft: one stderr warning and serving continues appending to the original file; startup path validation keeps its current contract. No flag, no format change, no privacy-rule change. Docs: `docs/cli-reference.md`, `docs/troubleshooting.md`.
- **Served web app security headers and caching:** the `serve` backend now sets security and caching headers on served static app files (`GET`/`HEAD` identical). All served app files include `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, and `Cross-Origin-Opener-Policy: same-origin`. HTML responses (`/`, SPA fallback, any `.html`) set `Cache-Control: no-cache` and a strict CSP (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`) because naive-ui injects inline styles; `connect-src 'self'` covers same-origin API/SSE, and the app's pre-paint theme/density script is now an external same-origin file (`web/public/prepaint.js`) so `script-src 'self'` holds. Vite-hashed `/assets/*` responses (basename with a content hash, e.g. `name-<hash>.<ext>`) set `Cache-Control: public, max-age=31536000, immutable`; non-hashed `/assets/*` responses set `Cache-Control: no-cache`. `/assets/*` 404s and other non-hashed static files use conservative `Cache-Control: no-cache` and do not claim immutability. API and SSE responses are unchanged. Docs: `docs/troubleshooting.md`.
- **`sessions import`:** `two-brothers sessions import <file>` brings one
  exported session into a store. Accepts the JSON export object produced by
  `sessions export --format json` (top-level `envelopes` array) or raw JSONL
  (one envelope per line, blank lines skipped). Every envelope is strictly
  validated (object, positive integer `seq`, protocol `from`/`to`/`kind`,
  object `payload`, bounded string fields, prototype-pollution keys refused);
  the whole import is rejected with up to 5 bounded issues and no payload echo
  on validation failure. Accepted envelopes are renumbered densely `1..N` in
  input order and written atomically; the target name follows the server's
  flattened session-name rules, existing targets require `--force`, a live
  writer lock is refused, and the store layout (`.layout.json` dirs or flat
  default) is honored. `--dry-run` is observation-only (no directories
  materialized); `--json` emits
  `{ok,name,path,layout,envelopes,renumbered,dry_run,replaced}`. No
  metadata/title sidecars are created. Docs: `docs/cli-reference.md`,
  `docs/session-storage.md`.

- **`GET /api/health` liveness/readiness probe:** the `serve` backend now exposes
  an additive, read-only `GET /api/health` endpoint returning bounded JSON with
  `ok`, `name` (`"two-brothers"`), package `version`, `started_at`, integer
  `uptime_s`, `runs {active, queued}` (`active` = `running`+`waiting`,
  `queued` = queued; terminal runs excluded), and `writer_lock {status, owner?}`
  (`live`/`stale`/`none`; dead-pid lock is `stale`, absent/malformed is `none`;
  the probe never acquires or deletes the lock). The endpoint does not read
  session content and keeps `ok: true` with a bounded `error` if the sessions
  dir is missing/unreadable. No secrets, no absolute filesystem paths; non-GET
  methods follow normal routing (405). Docs: `docs/cli-reference.md`.
- **`doctor` session-store integrity check:** `two-brothers doctor` now
  includes a read-only `sessions-integrity` check (deterministic order, after
  `sessions-dir`) that scans session JSONL files in both layouts (flat and
  `<project>/<stem>/session.jsonl`), bounded to 500 files, 4 MiB per file and
  16 MiB total. It classifies `ok`, `torn-trailing` (only the final non-empty
  line fails to parse), `interior-corrupt`, and `unreadable`, and detects
  leftover interrupted `sessions backup`/`restore` staging entries at the store
  root. Missing sessions dir is skipped (the `sessions-dir` check owns it). Any
  issue or leftover warns (never fails), with scanned/skipped counts, per-class
  counts, up to three example names and leftover count. No files are written or
  deleted. Docs: `docs/cli-reference.md`, `docs/troubleshooting.md`, `docs/session-storage.md`.
- **`doctor` session-store footprint check:** `two-brothers doctor` now
  includes a read-only `storage` check (deterministic order, after
  `sessions-integrity` and before `writer-lock`) that reports session count and
  bytes split by layout (flat/dirs) using `SessionLayout.list()`/`stat` (no file
  reads), plus bytes under each existing `spill`, `undo`, `subagents`, and
  `runtime` subdirectory via a bounded walk (capped entries/depth/total scan,
  skipped entries counted, symlinks/reparse points never followed). Missing
  subdirectories count as `0`. A missing/non-directory sessions dir is skipped
  (the `sessions-dir` check owns it); a partial/unreadable scan warns and names
  the skipped part. No files are written or deleted and no size-threshold
  warnings are invented. Docs: `docs/cli-reference.md`,
  `docs/troubleshooting.md`, `docs/session-storage.md`.
- **`sessions repair <name>`:** explicit, safe repair for the one repairable
  corruption `doctor` reports — a torn trailing JSONL record. The command
  resolves `<name>` strictly in both layouts (flat and directory), reads raw
  bytes (a single trailing EOF newline is not a record), and repairs only when
  exactly the last non-empty line fails to parse and every earlier line parses.
  It acquires the store writer lock around the read-classify-write window and
  re-checks file identity (size/mtime/dev/ino) before rename. It truncates to
  the byte offset after the last complete good line (keeping one trailing
  newline), rewrites atomically in the same directory (temp + rename), reports
  dropped bytes, and never renumbers `seq` or touches runtime sidecars,
  metadata, the layout marker, or other sessions. It refuses unknown names,
  interior corruption, multiple bad lines, no good prefix to keep
  (`no-good-lines`), ambiguity/read errors, concurrent writes detected by
  identity recheck, and writer locks it cannot acquire (live holders; stale
  locks are reclaimed; recent malformed locks may refuse). `--dry-run` reports
  the planned repair without writing; `--json` emits one bounded object
  `{ok,name,path,layout,repaired,dropped_bytes,dry_run,reason?}`. CLI
  `run`/`chat` bypass the advisory store lock, so exclusion is with
  lock-honoring writers plus a best-effort identity recheck, not an OS-level
  CAS. Exit codes: 0 success/no-op/dry-run plan, 1 refusal/failure, 2 usage.
  Docs: `docs/cli-reference.md`, `docs/troubleshooting.md`,
  `docs/session-storage.md`.
- **Explicit work mode without a workspace warns:** when requested/effective
  mode is `work` and no workspace is bound, the harness adds one stable
  `result.warnings` entry (`WORK_MODE_NO_WORKSPACE_WARNING`) stating the junior
  has no workspace tools and file changes/commands are unavailable. The warning
  is not emitted for `auto` (which has its own downgrade warning), `consult`,
  or a bound workspace; CLI/serve/TUI surfaces carry it through their existing
  warning paths, including the thrown-failure path (`runFailureWarnings`).
- **TUI opt-in SGR mouse wheel scrolling:** `tui --mouse` or
  `TWO_BROTHERS_TUI_MOUSE=1` (startup-captured, pinned like other env vars,
  never persisted; default off) enables SGR mouse reporting
  (`ESC[?1000h` + `ESC[?1006h`) and maps wheel-up (button 64) / wheel-down
  (button 65) to transcript scrolling by 3 rows, reusing the existing transcript
  scroll model so the parked/`⋯ n more` indicator and bottom-follow state stay
  correct. Non-wheel buttons and malformed/oversized sequences are ignored and
  never inserted into the composer, history, transcript or paste buffer; wheel
  events are ignored while a modal overlay, picker or approval panel owns the
  screen. Mouse reporting is disabled (`ESC[?1006l` + `ESC[?1000l`) exactly
  once on every exit path, together with bracketed paste, including suspend/resume
  for child editors; non-TTY refusal stays exit 2 with no escape bytes, and
  `--mouse` off keeps frames byte-identical. This records the decision change
  from the earlier "deferred because an SGR mouse-tracking slice needs an
  enter/leave restoration proof" note: the slice is now opt-in and proven, with
  the native terminal text-selection tradeoff documented.
  Tests: `tests/tuimouse.test.ts`; docs: `docs/cli-reference.md`,
  `docs/keyboard.md`.

- **`doctor` reports the sessions-store writer lock:** `two-brothers doctor`
  now includes a read-only `writer-lock` check (deterministic order, after
  `sessions-dir`) for `<sessions-dir>/.writer.json`. An absent lock passes; a
  live lock warns naming the owner/pid/created and never suggests deletion; a
  stale lock (dead pid on this host) warns with host-qualified guidance (if the
  sessions directory is shared across machines, verify on the owning host before
  removing; otherwise remove the file only when no `serve`/TUI writer is
  running, or let the next `serve`/TUI replace it); unreadable, malformed,
  unknown-shape or unknown-liveness locks warn and never fail doctor, and
  unknown-liveness gives no removal advice. The check is read-only and takes an
  additive injectable `isProcessAlive(pid)` seam for hermetic tests. Docs:
  `docs/cli-reference.md`, `docs/troubleshooting.md`.

- **Serve runs require a workspace:** `POST /api/run` and `POST /api/runs`
  now refuse an unbound run (no explicit `workspace_id` and no session-linked
  workspace) with HTTP **400** and detail exactly `select a workspace to
  start`, before any session file, run record or runtime sidecar is
  materialized. An explicit unknown id keeps the existing `unknown
  workspace_id` 400 and is never retargeted; a session-linked workspace is
  still inherited; `PATCH /api/sessions/{name}` bind/clear semantics are
  unchanged (after a clear the next unbound run is refused until a workspace
  is selected). The web client already sends the bound id and recognizes the
  message; direct CLI/TUI runs are **not** enforced yet (a later slice).
  Tests: `tests/workspacerequired.test.ts`, `tests/serverworkspacehelper.ts`,
  the updated server suites and the hermetic `e2e/server-status.ts`.
- **Keys schema v2 — transcript actions are rebindable:** `tui --keys-file` /
  `TWO_BROTHERS_TUI_KEYS_FILE` accept an additive
  `{"version":2,"bindings":{…},"transcript":{"tool-expand":[…],"copy":[…],
  "panel":[…]}}` document while every `version:1` file keeps its exact
  behavior. `/keys show` reports the schema version and effective transcript
  chords, `/keys reload` and the opt-in `--keys-watch` apply them, and
  `/keys edit` covers all six rebindable commands — writing v1 for a
  globals-only state and v2 when a transcript override exists. Validation
  stays global-app-safe (typing/fixed/modal chords and duplicates refused);
  modal, composer, find-bar, picker and approval keys remain fixed. Tests:
  `tests/tuikeysv2.test.ts`, `tests/tuikeys.test.ts`,
  `tests/tuikeyseditor.test.ts`, `tests/tuiintegration.test.ts`; docs:
  `docs/keyboard.md`.
- **`sessions backup` local snapshot:** `two-brothers sessions backup
  --sessions-dir <dir> --out <dir> [--dry-run] [--json] [--force] [--compress]`
  takes the store writer lock (refusing a live writer unless `--force`), copies
  both session layouts plus `.layout.json`, `settings.json`, `workspaces.json`,
  `undo/`, `spill/`, `subagents/` and conservatively includes unknown top-level
  entries, excludes `.writer.json`, writes `backup-manifest.json` last, stages
  and atomically renames, refuses an inside-source or non-empty output (unless
  forced) and preserves the previous output on a failed forced replacement.
  Plain backups write `format_version: 1` with byte-identical file copies and
  `{path, bytes, sha256}` entries. `--compress` gzips each stored file on disk
  as `<path>.gz` (the manifest `path` keeps the logical uncompressed relative
  path) and writes `format_version: 2` with `encoding: "gzip"`, uncompressed
  `bytes`/`sha256`, and `stored_bytes`/`stored_sha256`; dry-run/JSON include
  `compressed: true` and per-file encoding for compressed backups (plain v1
  backups omit `compressed`). There is no remote upload. Tests:
  `tests/sessionbackup.test.ts`; docs: `docs/session-storage.md`,
  `docs/cli-reference.md`.
- **`sessions restore` backup restore:** `two-brothers sessions restore
  --from <backup-dir> --sessions-dir <target-dir> [--dry-run] [--json]
  [--force]` validates `backup-manifest.json` (v1 or v2), verifies every
  manifest entry's stored file is a regular file with matching stored
  size/sha256, refuses manifests naming `.writer.json`, ignores extra backup
  files not in the manifest, refuses unknown encodings, and for v2 gzip entries
  decompresses only after stored verification passes with a bounded output
  (refuses when decompressed bytes exceed the manifest `bytes` or the 512 MiB
  per-file cap, or when the uncompressed sha256 mismatches) before writing
  verified uncompressed bytes. It refuses a non-empty target without `--force`,
  refuses a live target writer lock unconditionally, allows stale/malformed
  target locks only with `--force`, stages verified files in a same-volume
  sibling directory, atomically swaps into place, moves the previous target
  aside on `--force` and restores it on failure, and preserves `.layout.json`
  plus unknown top-level entries. Tests: `tests/sessionrestore.test.ts`; docs:
  `docs/session-storage.md`, `docs/cli-reference.md`.

- **TUI transcript render memoization:** the transcript window no longer
  re-wraps every block on every frame. `view/transcript.ts` memoizes the
  positioned rows in a module-level `WeakMap` keyed by the model's `blocks`
  array, comparing width, theme, the tool-expansion flags, the active find
  block, the replayed-reasoning section/hidden bound and the live reasoning
  buffer, so a frame with unchanged inputs reuses the previous wrap while any
  input change re-renders. `scrollTranscript` also drops its second
  `positionedRows` pass (the frame hands back the rows it windowed). Measured on
  Node 24 with the repo's block builders (width 100, height 32; 100/250/500
  turns): a repeated frame drops from ~38/117/224 ms to ~0.2 ms and a repeated
  PgUp from ~79/242/467 ms to ~0.2/0.2/0.3 ms. Frames with a changed document
  (streaming deltas, new blocks) keep their old cost and stay byte-identical;
  no app.ts change and no new dependencies. Tests:
  `tests/tuitranscriptview.test.ts`.
- **TUI parked transcript indicator:** a transcript window parked above the
  newest content now marks its bottom gutter row with a dim `⋯ n more` (the
  exact count of visual rows below it) instead of leaving the operator to guess
  that output is accumulating off-screen. The mark reuses the
  `markTopSliceRow` cell-for-cell gutter swap: rows keep their exact width, the
  row body is untouched, `NO_COLOR` output carries only the marker characters,
  a block label row on the bottom is preserved (the mark moves up to the nearest
  continuation/blank gutter row), and a followed window renders
  byte-identically to before. Display-only: no key binding, scroll math or
  renderer change. Tests: `tests/tuitranscriptview.test.ts`.
- **Per-role model identity + per-role cost on run records (additive):** each
  measured `usage_by_role` half on the terminal `run_end` event and on
  `RunRecord` (`GET /api/runs[/{id}]`) now carries its own `model` (the role's
  effective model id) and `family` (`openai-compatible`/`anthropic`/`google`)
  when known, attached at the harness attribution seam from the per-role
  endpoint/config identity. The server derives the additive record-only
  `cost_by_role` = `{senior, junior}` with the new shared
  `cost.ts::estimateRoleCostsFromSplit` (one `estimateRoleCost` per half; a
  `null` half for an unmeasured or unpriced role and the whole key omitted when
  nothing is priced), so the web usage footer and `/status` rows and the TUI
  Ctrl+B `SENIOR USE`/`JUNIOR USE` rows show each role's own cost when priced
  and keep today's bytes otherwise. Identity is never fabricated: mock/untracked
  providers, blank models and old records/sidecars omit it (so old data gains
  no cost), and a sidecar-rebuilt record recovers the persisted identity and
  re-derives the cost. The pinned `call_usage` event, the merged
  `usage`/`cost`/`cost_by_role` CLI outputs, the status bar, keymap and footer
  tips are untouched; no protocol/schema change and no new runtime
  dependencies. Tests: `tests/rolecostidentity.test.ts`,
  `tests/tuisidepanelusage.test.ts`, `web/tests/usageByRole.test.ts`, and the
  `tool-preview` browser scenario (identity present / cost absent for the
  unpriced fixture models).
- **TUI session fork (`/fork`):** the TUI gains a chordless `/fork
  [--at <seq>] [new-name]` command (Session group, discoverable in `Ctrl+P`
  and `?`) that copies the current session through the existing `forkSession`
  service — byte-exact prefix, dense `seq`, the `parent: {name, seq}` sidecar
  link and the `<source title> (fork)` title — and then switches the app to
  the copy through the same machinery `/sessions` uses. The source file and
  its sidecar are never modified. It refuses while a turn or compaction runs
  (the existing refusal patterns), when no session file is open ("no session
  file to fork"), when the current file has no saved session yet, and when the
  current file is not a session of the TUI's sessions directory (so a
  same-named stranger is never forked); the service's real name-collision,
  corrupt-source and store IO errors surface as one bounded notice and leave
  the current session selected. Tests: `tests/tuifork.test.ts` (11: argument
  grammar and notices, whole and prefix forks with switch and source-untouched
  byte checks, the mid-turn and compaction refusals, the no-current/absent/
  outside-store refusals, name collision and corrupt source). No protocol
  change, no new runtime dependencies.
- **TUI session rewind (`/rewind`):** the TUI gains a chordless `/rewind
  [--turns <n>]` command (Session group, discoverable in `Ctrl+P` and `?`, and
  listed by `tui --help`) that drops the last operator turn (default one) from
  the current session through the existing `src/sessionrewind.ts` service — the
  same cut/floor/dense-`seq` semantics as the HTTP route and `sessions rewind`.
  Destructive, so it is explicitly two-step: the service's pure
  `computeRewindCut` produces the preview, and a confirmation dialog names the
  removed operator turns/envelopes and their removed `seq` range, the kept
  envelopes and the selected task with **Cancel preselected**; `Esc` (or
  `Enter` on Cancel) closes it with the session file byte-identical, and only
  "Rewind and delete" calls the service. On success the removed runs'
  runtime-event sidecar is cleared (a failed clear is disclosed), the session
  is reloaded through the same `adoptSession` path `/sessions` and `/fork`
  use, and one bounded notice names the removed turn, the kept dense `seq`,
  the sidecar and the kept transcript. It refuses while a turn or compaction
  runs (idleOnly registry plus guards), with no current session file, and
  outside the TUI's sessions directory (the `/fork` guards); a no-op cut, a
  compaction-floor/session-start clamp, a corrupt session and a malformed
  depth all surface honestly and leave the file untouched. Tests:
  `tests/tuirewind.test.ts` (20: argument grammar and bounded notices,
  preview/confirmation/clamp honesty, confirm accept with sidecar clear, dense
  seq, kept transcript and reload, Escape and preselected-Cancel cancels with
  zero bytes changed, the compaction floor, malformed args, the mid-turn and
  compaction refusals, the no-current/absent/outside-store refusals, corrupt
  source, and 60-column width safety). No protocol change, no new runtime
  dependencies.

- **Per-role cost API on the public entry:** `estimateRoleCost` and its
  `RoleCostInput` input type are now re-exported from `src/index.ts` beside
  `estimateCost` / `estimateRunCostFromUsage`, so a consumer can price one
  role's split counters without deep-importing `cost.ts`. No behavior change,
  no wire change and no new runtime dependencies. Tests: `tests/cost.test.ts`.

- **In-TUI key-binding editor (`/keys edit`):** the three rebindable global
  chords (command palette, shortcut reference, draft stash) can now be changed
  from a small **KEY BINDINGS** dialog instead of hand-editing JSON: pick a
  slot, press the new combination, and the chord is validated by the same
  keys-file schema and written atomically through the same document the loader
  reads, so the active table swaps immediately and `/keys reload` /
  `--keys-watch` observe the same bytes. Conflict rules are the file's own —
  fixed native keys and the other two global chords are refused inline with the
  reason and nothing on disk changes, while capture stays active for another
  try; `Esc` (or `Ctrl+C`) cancels a capture without closing the dialog. Each
  slot takes one chord; a trailing row resets all three to their defaults.
  Typing keys, Escape/quit layering, pickers/overlays, the approval panel and
  the find bar stay fixed by design. The dialog states the captured
  path/origin, creates a missing file (and its directory) on save, and refuses
  honestly when no keys-file source was captured (guidance to
  `--keys-file`/`TWO_BROTHERS_TUI_KEYS_FILE`) or when the existing file is
  invalid (fix or remove it, then `/keys reload`) — it never overwrites content
  it could not validate. Auto-repeat, bare modifier presses and pastes never
  become bindings, and the terminal's own report is what gets stored. Tests:
  `tests/tuikeyseditor.test.ts` (26) plus extended `tuiintegration` (existing
  `/keys show`/`/keys reload` behavior unchanged). No new runtime dependencies.

- **Per-turn Senior/Junior usage + cache split (additive):** every provider
  request's family-mapped counters (input/output, cache reads, cache writes,
  normalized prompt) are attributed to the acting role and node kind by
  snapshotting the role provider before and after the call, and aggregated per
  turn and per role. Surfaces, all additive: `HarnessResult.usageByRole`
  (`{senior, junior}`, omitted when the provider tracks no usage),
  `PromptAuditEntry.usage` (that call's delta; overflow retries get their own
  row, the compaction summarizer has none), a display-only `call_usage`
  runtime event (`{role, kind, usage}`, after each request — `kind:
  "compaction"` for summarizer passes), the `--json` `usage_by_role` key, a
  per-role split block in human `run`/`chat` output
  (`senior: 100 in / 20 out · cache 40% · write 7 · 2 calls`) and the same
  lines on stderr in `--mode print`, plus a per-call token segment on
  `--verbose` prompt-audit rows. The merged `usage` counters, the compact
  footer bytes, `--stream`, the protocol envelopes, both `prompts.json` copies
  and `provider.ts` are untouched; no new runtime dependencies. Tests:
  `tests/usagebyrole.test.ts`.
- **Per-role usage on run records and in the web/TUI surfaces (additive):**
  `RunRecord` (`GET /api/runs[/{id}]`) and the terminal `run_end` runtime event
  carry `usage_by_role` = `{senior, junior}` with the same counters as `usage`;
  it is omitted for a run that measured no provider call, and a sidecar-rebuilt
  record prefers the terminal event's split and otherwise sums the persisted
  `call_usage` events per role (a pre-feature session stays merged-only). The
  web usage footer and `/status` dialog render a Senior/Junior row each (tokens
  in/out, cache %, cache writes) and degrade to today's merged display when no
  split is present; the footer keeps the merged counters at the drawer
  breakpoint (growing it mid-run would shift the transcript viewport) and the
  `/status` dialog carries the split at every width. The TUI Ctrl+B status
  panel gains `SENIOR USE` / `JUNIOR
  USE` rows under the merged TOKENS/CACHE rows, only for roles that answered a
  call. Status-bar segments, footer tips, the keymap, the machine CLI outputs
  and the merged `usage`/`run_end` fields are unchanged. Tests:
  `tests/usagebyrolesurfaces.test.ts`, `tests/tuisidepanelusage.test.ts`,
  `web/tests/usageByRole.test.ts`, and the `tool-preview` browser scenario.

- **Per-role cost + derived cache-miss display (additive):** each Senior/Junior
  split line can now carry its own `cost` segment, priced from that role's own
  model and split counters (`cost.ts::estimateRoleCost`), and `--json` gains the
  additive `cost_by_role` key when at least one half is priced — the merged
  `cost` keeps its single-model rule and stays `null` on a mixed-model run,
  while an unpriced half is `null` and an all-unpriced run omits the key. The
  same split lines, the web usage footer and `/status` rows, and the TUI Ctrl+B
  `SENIOR USE`/`JUNIOR USE` rows also show the derived cache-miss count
  (`prompt - cached`, the tokens not served from the provider cache), displayed
  only when that role recorded a cache read so cache-free output keeps its
  bytes. No wire fields: the `call_usage` event and its usage record,
  `usage_by_role`, the merged footer/`cost:` bytes, the status bar and
  `--stream` are untouched. Tests: `tests/cost.test.ts` (+3),
  `tests/usagebyrole.test.ts`, `tests/tuisidepanelusage.test.ts`,
  `web/tests/usageByRole.test.ts`, and the `tool-preview` browser scenario.

- **Real `auto` mode + Senior solo decision:** `auto` is no longer a consult
  alias. A new `senior_route` entry node (auto runs only) makes ONE plain
  senior call requesting the code-only `route` payload
  `{route: "solo"|"consult"|"work", reason}` — strict schema, relaxed strict
  parse, exactly one repair re-ask, then fail-closed `consult` with one
  warning (exit 0); a provider failure fails the run normally with usage
  attached. Guardrails: work→consult downgrade when no workspace is bound
  (recorded in marker/event/warning), solo always honored (structurally
  read-only), one route per run consuming no rounds, operator precedence
  unchanged. The solo branch (`senior_route → senior_solo → END`) answers on
  the senior's read-only consult belt (helpers kept; tool-less configs keep
  the exact plain path) with a code-only directive forbidding claims of
  unperformed work. The route WHY rides a `[[AUTO ROUTE]] <route> — <reason>`
  marked message envelope, the additive `auto_route` runtime event,
  `HarnessResult.autoRoute`, the `--json` `auto_route` key, and the run
  record's additive `route`/`route_reason` fields (sidecar-rebuild safe;
  `mode` keeps the requested `auto`). `/mode` accepts `auto` in
  chat/TUI/web/base commands; command frontmatter may pin `auto`; the web
  shows a neutral "Auto · Senior chose …" activity and the existing
  highlighted decision row; rewind excludes the marker (backend + web
  mirror). Explicit consult/work runs never route — the `tests/modebytes`
  golden suite pins their bytes. The mock provider is unchanged
  (PROTOCOL.md §11): mock auto demonstrates the fail-closed consult path.
  PROTOCOL.md, the JSON schema, both prompts.json copies and `typescript/`
  are untouched; no new runtime dependencies. Tests: `tests/autoroute`,
  `tests/solo`, `tests/modebytes`, server/runtime/CLI/TUI/web extensions,
  and the `auto-solo` browser scenario.
- **Mutating helper subagents (phase 2 slice 1, `serve`/web):** a
  workspace-bound helper now receives the seven workspace built-ins — the three
  reads plus write/edit/delete/shell — from a child view of the run's
  workspace, plus `spill_read` when the parent offers it. Every child mutation
  is an ordinary operator approval on the parent run's broker, tagged with the
  helper's identity (`subagent_id`/`subagent_label` on `approval_requested`
  and `pending()`, `subagent_id` on `approval_resolved` and on a stop's
  cancellation), so the run's permission mode decides exactly what a helper may
  do. The `(action, target)` session-allow pair and the denial cap are
  unchanged, so one allow or cap spans both brothers and every helper.
  `PermissionManager.childView` snapshots the run's policy at spawn
  (fail-closed with no broker) and `Workspace.childView` shares the run's undo
  capture seam, so a child write lands in the existing run-scoped undo record.
  The child transcript gains bounded append-only `approval` rows (`pending`,
  then `allowed`/`denied`/`cancelled`), and the web approval card, subagent
  tree, child drawer and Settings copy name the helper instead of calling it
  read-only. No protocol envelope, schema or `prompts.json` change; the child
  still cannot recurse or receive follow-ups. Files: `src/subagent.ts`,
  `src/permissions.ts`, `src/workspace.ts`, `src/harness.ts`,
  `src/runevents.ts`, `web/src/subagents.ts`, `web/src/runtime.ts`,
  `web/src/types.ts`, `web/src/api.ts`, `web/src/App.vue`,
  `web/src/components/ApprovalCard.vue`, `web/src/components/SubagentView.vue`,
  `web/src/components/settings/ModelsRolesSection.vue`,
  `web/src/components/settings/RoleEditor.vue`; tests
  `tests/subagentmutating.test.ts`, `tests/subagentapprovals.test.ts`,
  `tests/subagent.test.ts`, `web/tests/subagentapprovals.test.ts`,
  `web/tests/subagents.test.ts` and the `subagent-mutation` browser scenario.
- **Plugins selected twice register once:** `PluginManager.bindingsFor`
  deduplicates its active list by the resolved loaded plugin — the same name
  twice, or a name and a path spelling of itself (`./notes`, `notes.ts`, an
  absolute path) — so one plugin's tools no longer collide with themselves and
  its hooks are no longer appended twice. The first selection wins (its
  per-entry options apply); each skipped duplicate records exactly one
  `bindingsFor(...).diagnostics` note naming the plugin and the first-selection
  rule, adding that the duplicate's options were ignored when they differ.
  `normalizePluginSettings` and persisted settings semantics are unchanged.
  Tests: `tests/plugincore.test.ts`.
- **Web provider discovery is an explicit picker:** Settings → Providers no
  longer bulk-adds every model an endpoint reports. The existing provider's
  **Refresh models** result and the **Add provider** card's **Fetch models**
  result both render the reported ids as checkboxes that start unchecked; only
  the checked ids are appended to the model draft (discovered order, no
  duplicates), and the Add card can still be saved with zero models. A fresh
  Add draft selects nothing, while a re-fetch keeps the reported ids already
  in the draft selected so an existing choice is never silently dropped. Ids
  already in the draft render disabled as "in draft" and stay out of the
  "N of M selected" add count; **Add selected (N)** announces the result, and
  a reported list longer than eight ids gets a case-insensitive **Filter
  models** input (Select all applies to the visible rows, Clear clears the
  selection). No backend, protocol or dependency change. Files:
  `web/src/providerSettings.ts`,
  `web/src/components/settings/ProvidersSection.vue`,
  `web/tests/providerSettings.test.ts`,
  `web/tests/providerDiscovery.test.ts`; E2E `settings-provider-setup`
  scenario.
- **Web: a run requires a workspace ("select a workspace to start"):** the
  New session dialog no longer offers "No workspace" and keeps Create disabled
  until a registered workspace is picked (its add-folder finder stays the way
  to create one); an existing session with no metadata link shows an in-place
  composer prompt (submit disabled with an accessible reason) that binds the
  chosen workspace through `PATCH /api/sessions/{name}` `{workspace_id}` and
  unblocks the composer; every run carries the bound id (the sidebar filter is
  only a display/`@`-picker fallback) and the client never posts a run without
  one; a no-workspace refusal from an enforcing backend maps to that same
  prompt instead of a toast; the bound workspace is named in the composer
  status seats plus the existing hero/`/status` surfaces. Tests:
  `web/tests/workspaceStart.test.ts`, the `hero-starters` browser scenario.
- **TUI Home/End transcript jump:** plain `Home`/`End` now jump the transcript
  to the top/latest when the composer is empty and no overlay, find bar,
  mention picker or approval owns input; with text in the composer the editor
  keeps its own Home/End behavior, and `Ctrl+Home/End` are unchanged. The keys
  are fixed structural transcript commands (not in the palette, not
  rebindable). Tests: `tests/tuikeymap.test.ts`,
  `tests/tuiintegration.test.ts`; docs: `docs/keyboard.md`.
- **Live dropped-steering notice on the web:** a followed run now shows one
  bounded notice as soon as its polled/folded run record carries
  `steering_dropped > 0` ("N steering messages were dropped so far in this
  run."), and the existing final wording replaces it when the run becomes
  terminal — one status article, no duplicate. Display-only; no protocol or
  backend change. Tests: `web/tests/steering.test.ts`,
  `web/tests/sessionStatus.test.ts`.
- **Degraded compaction is surfaced to the operator (additive):** a run whose
  compaction fails fail-soft now carries `warnings?: string[]` on
  `RunJobResult`/`RunRecord` and the terminal `run_end` event (omitted when
  empty), and a manual `POST /api/sessions/{name}/compact` summarizer failure
  answers `200 {compacted:false, degraded:true, warning, reason:"compaction
  failed"}` instead of a bare 502 (the session stays byte-identical;
  unexpected internal errors remain 5xx). The web renders one bounded notice
  for either path. Tests: `tests/server.test.ts`,
  `tests/compaction.test.ts`, `web/tests/compactionNotice.test.ts`.
- **Honest plugin bundle toggles (web):** declarative bundles are always on
  and are no longer offered as disableable "Enabled plugins" rows; the
  multiselect and its "N of M discovered" feedback cover code plugins only,
  bundle names are filtered from the saved selection, and the section lists
  the bundles in a read-only "Always on" list. No backend change. Tests:
  `web/tests/pluginSelection.test.ts`; docs: `docs/plugins.md`.

- **Web: Run history dialog** — Session row menu action "Run history…" opens a read-only dialog for the current session: lists persisted runs (newest-first) with status/age/duration/usage when present, loads a bounded timeline on selection, shows honest empty/loading/error and limited/truncated/skipped notes; tolerant of older backends (404 shows an unsupported/empty state). Pure formatting in web/src/runHistoryView.ts with unit tests.

### Changed

- **Serve run admission is workspace-gated:** an unbound `POST /api/run` /
  `POST /api/runs` now returns the documented 400 instead of running with no
  workspace tools; the refusal happens before any store mutation, so a direct
  API caller must register/select a workspace (or bind the session via
  `PATCH /api/sessions/{name}`) first. CLI/TUI direct runs keep their current
  tool-less behavior until the deferred enforcement slice lands.
- **Manual compaction of a summarizer failure is a degraded 200, not a 502:**
  the summarizer-phase failure class (`CompactionSummarizationError`, with the
  original error as `cause`) is now the machine-readable signal for a
  fail-soft compaction; control-flow errors (operator abort, budget stops)
  still propagate unchanged, and unexpected internal rewrite/IO errors keep
  the previous 5xx behavior. Existing 409/404/422/499 semantics are
  unchanged. The response gains the additive `degraded`/`warning` fields; old
  clients that special-cased 502 for this case must read them.

### Fixed

- **Web session delete/recreate run-state isolation:** the run-record ledger now
  rejects a same-second deleted-incarnation record (`created <= cutoff second`)
  so a recreated session name cannot resurrect a dead-incarnation record whose
  run id was unknown; the browser E2E scenario `session-delete-recreate` covers
  delete → recreate → clean state → successful run, and unit coverage pins
  expired pending-read teardown (`RUN_READ_TIMEOUT_MS` releases slots),
  cross-tab delete rejection, and same-second cutoff filtering in
  `web/tests/sessionStatus.test.ts`.

- **TUI identical-attachment retry is a real new turn:** submitting the same
  task with the same `@file`/`@skill:` attachments through the TUI app submit
  path now always appends the task `user`/`message` envelope, even when
  identical task text already exists in the shared context, so the harness runs
  a new turn instead of reusing the first task envelope. Identical skill/file
  attachment blocks stay deduped (a retry does not re-attach them), and the
  TUI turn still sets `dedupeInitialTask: true` so `harness.run` never appends
  a second copy of the pre-appended task. Tests:
  `tests/tuiintegration.test.ts`.
- **A superseded terminal run record no longer overwrites newer web projections:**
  the web's `finalizeRun` now writes usage, `usage_by_role`, `cost`,
  `cost_by_role` and the session error card only when the run-record ledger
  actually recorded the reply as the newest (or newest-completed) projection —
  `shouldApplyTerminalProjections(acceptance)` — not merely when the reply was
  accepted. A same-second cross-run record that the ordering gate refused
  therefore leaves a newer completion's displayed numbers untouched, and the
  cost slots are restored on both skip paths (a rejected reply and an
  accepted-but-superseded one) instead of being left cleared; a failed
  terminal-record fetch still clears them, preserving the usage/cost pairing
  invariant. Latent same-class writes in `refreshUsageForSession`,
  `syncRunOutcome` and the live `run_end` path are unchanged and recorded.
  Tests: `web/tests/sessionStatus.test.ts`.
- **Web (terminal projection gate completed):** `refreshUsageForSession` and
  `syncRunOutcome` now apply the same `shouldApplyTerminalProjections`
  gate as `finalizeRun`: after a run record is accepted by the ledger, they
  write usage/`usage_by_role`/cost/`cost_by_role` or the error card/retry
  action only when the record was recorded as the newest or newest-completed
  projection. An accepted-but-superseded same-second reply leaves the current
  display untouched (no write, no clear), preserving each caller's order hints
  and non-projection side effects (refresh, ledger finish). The live `run_end`
  SSE handler is intentionally unchanged because it is an authoritative live
  source, not a polled run-record projection. Tests:
  `web/tests/sessionStatus.test.ts`.
- **A rewind failure says "unreadable", not "changed":** a token-bound rewind
  whose session file cannot be read (permission/IO) is now HTTP **422** with
  the bounded detail `session file is unreadable; nothing was deleted` instead
  of the misleading 409 stale-preview advice. Stale (changed) and
  deleted-after-preview sessions keep the 409 refresh copy, corrupt files keep
  422, and every refusal still writes nothing and leaves the runtime sidecar
  alone (`verifiedRewindRefusal`). The rewind API documentation now records the
  additive optional `expected_revision` preview token and the real status
  split, and the web rewind dialog closes when the selected session changes or
  is deleted; the `rewound` reload targets only the still-selected session.
  Tests: `tests/sessionrewind.test.ts`, `tests/server.test.ts`,
  `web/tests/sessionRewind.test.ts`; docs: `docs/cli-reference.md`.
- **Cost matching never prices a `-lite`/`-mini`/`-nano` sibling as its
  bigger model:** the longest-prefix fallback in `priceForModel` now rejects
  a candidate when the requested id continues with a sibling size segment
  (`lite`, `mini`, `nano`, `tiny`, `micro`, `small`), so
  `gemini-2.5-flash-lite` is honestly unknown instead of inheriting the
  `gemini-2.5-flash` rate. Legitimate dated/preview suffixes
  (`gpt-4o-mini-2024-07-18`, `claude-sonnet-4-20250514`,
  `gemini-2.5-flash-preview-05-20`) still resolve. Tests:
  `tests/cost.test.ts`.
- **Binary/non-UTF-8 `@file` mentions are refused instead of injected:** the
  server and TUI mention paths now check the whole file for NUL bytes or
  invalid UTF-8 (the TUI probes in 64 KiB chunks, so late invalid bytes are
  caught) and return one clear bounded detail — `@file mentions only attach
  UTF-8 text files; <rel> is binary` — before rendering any `<file>` block;
  valid text files, including truncated large ones, keep their existing
  behavior. Tests: `tests/mentionswiring.test.ts`,
  `tests/tuiworkspace.test.ts`.
- **TUI toast stacks fit whole boxes on short terminals:** toast overlays are
  now fitted to the frame height by dropping whole oldest boxes (newest
  retained) instead of letting the centred overlay slice the head and tail of
  the stack; only a single toast taller than the frame is clipped as a last
  resort. The 320-char text ceiling is unchanged. Tests:
  `tests/tuiviewlane.test.ts`.
- **Plugin deadline timers stay ref'd while pending (Node 22):** the plugin
  `register(ctx)` deadline timer introduced with the lifecycle hardening was
  `unref`'d, so on Node 22 a plugin whose `register()` returns a promise that
  never settles let the event loop drain before the deadline fired whenever no
  other ref'd handle existed. The hang was then never reported and `node:test`
  cancelled the remaining tests (1863 cancelled in the full suite); Node 24
  masked it. A deadline timer is the only thing that can settle a hanging
  promise, so it must keep the loop alive: the timer now stays REF'd while
  pending, and `clearTimeout` in `finally` still clears it on every outcome, so
  a normal load leaves no live handle behind. This is the class the repo fixed
  twice before (`e51c54f`, `1079917` — keep such timers ref'd). Tests:
  `tests/plugins.test.ts`.
- **`models --timeout` shares the provider's timeout ceiling:** model
  discovery armed its own timer from `timeoutSeconds ?? MODELS_TIMEOUT_SECONDS`
  and never passed through the 24 h `MAX_PROVIDER_TIMEOUT_SECONDS` clamp, so an
  operator-supplied oversized `--timeout` overflowed Node's 32-bit timer and
  aborted the probe after 1 ms. Discovery now clamps to the same ceiling and
  emits the same single `[warn]` line (through the new
  `ListModelsOptions.onWarning` sink, stderr by default); the 10 s default and
  normal values are unchanged. Tests: `tests/providerwarnings.test.ts`.
- **Plugin module `import()` is bounded by a deadline:** a plugin file whose
  top-level await never settled blocked `loadPlugins`/`PluginManager` forever —
  the register deadline could not cover an import that never returns. Each
  module import now runs under `PLUGIN_IMPORT_TIMEOUT_MS` (10 s, overridable
  for tests through the new `PluginManagerOptions.importTimeoutMs`) with the
  same fail-soft shape as a registration timeout: the load path warns, records
  the plugin in `errors`, and skips it — nothing from it is adopted, and the
  process never crashes or hangs. The deadline timer stays ref'd by design (it
  is the only thing that can settle a never-settling import, so it must keep
  the loop alive for its own deadline — see e51c54f/1079917) and is cleared on
  both outcomes, and a module that settles after the deadline is discarded (its
  late rejection stays handled). Tests: `tests/plugins.test.ts`.
- **`read_file`'s binary marker now covers paged and streamed reads:** the
  additive `binary: true` marker (added with the edit-encoding refusal) was
  attached only by the whole-file at/below-2-MiB path, so a model paging
  through a Latin-1/UTF-16 or binary file with `offset`/`limit`, or reading one
  above the 2 MiB source bound, got the decoded view with no hint that
  `edit_file` would refuse it. Both paths now validate the bytes they already
  stream (strict incremental UTF-8 plus a NUL sniff, the streaming twin of
  `decodeUtf8Text`) and attach the same marker; the decoded content, line
  ranges, page bookkeeping and the oversize head+tail window are unchanged,
  and a valid UTF-8 read still carries no marker. Tests:
  `tests/readrange.test.ts`.
- **TUI transcript memoization is no longer defeated while a tool row is
  expanded:** `withToolExpansion` (`src/tui/transcript.ts`) now memoizes its
  derivation on the source `blocks` array identity plus the expansion key-set
  identity, so a frame whose expanded set has not changed reuses the derived
  model and its `blocks` array. The transcript view's positioned-rows memo is
  keyed on that array, so deriving a fresh one per frame missed it and paid the
  full re-wrap for as long as the fold state stayed non-empty; a repeated warm
  frame with a stable expanded tool row now costs ~0.2 ms instead of
  23 ms @100 turns / 55 ms @250 turns (measured on the `withToolExpansion` +
  `transcriptView` frame path: 27.76 → 0.26 ms @100 turns, 67.30 → 0.17 ms
  @250 turns). The derived blocks are still fresh whenever the expansion set or
  the source document changes, and a cache hit carries the current live
  reasoning buffer and next id, so a reasoning delta (same `blocks`, new
  buffer) never renders stale. Frames are byte-identical to an uncached
  derivation across expansion states; no `app.ts` change and no row-memo key
  change. Tests: `tests/tuimemoexpansion.test.ts`.
- **Workspace edits refuse non-UTF-8 files instead of corrupting them:**
  `edit_file` decoded the whole target as UTF-8 and wrote it back with no
  round-trip check, so a Latin-1/cp1251 or UTF-16 file had every unmappable
  byte rewritten as `EF BF BD` (U+FFFD) — and the approval diff was computed
  after the decode, so the damage was invisible to the operator. The edit now
  fails closed with an explicit error naming the encoding problem and pointing
  at `write_file`, leaving the bytes untouched; a whole-file `read_file` of such
  content carries the additive `binary: true` marker so the model can see why a
  read looks garbled. Valid UTF-8 text keeps the byte-exact BOM/line-ending
  behavior and the edit ladder unchanged (the guard only rejects content that
  does not round-trip or contains NUL). `run_shell` also honors its documented
  contract again: a non-positive model-supplied `timeout` now arms no timer
  instead of being clamped to 1 s (positive values keep the 1–600 s clamp and
  the 30 s default). Tests: `tests/editqueue.test.ts`, `tests/readrange.test.ts`,
  `tests/security.test.ts`.
- **Provider hardening (three safe fixes):** `--timeout` /
  `TWO_BROTHERS_TIMEOUT` is now clamped to `MAX_PROVIDER_TIMEOUT_SECONDS`
  (86 400 s = 24 h) before the per-attempt timer is armed, with one honest
  `[warn]` line naming the requested and the effective value — a larger delay
  used to overflow Node's 32-bit timer (a 1 ms timer, so every attempt "timed
  out" for the wrong reason); the 120 s default and the deliberate
  `timeout: 0` immediate timeout are unchanged. A Gemini 429 whose body carries
  `error.details[]` `RetryInfo.retryDelay` (`"5s"`/`"0.5s"`) now feeds the same
  exact-wait retry path as `Retry-After`, capped at the existing 120 s ceiling
  (a `retry-after-ms`/`Retry-After` header still wins; wire requests are
  untouched). And `resolveRoleEndpoints` adds one diagnostic warning when a
  role's API key is borrowed across roles whose base URLs differ — the
  cross-role fill precedence itself is unchanged. Tests:
  `tests/providerwarnings.test.ts`, `tests/adapters.test.ts`,
  `tests/roleendpoints.test.ts`. No protocol change; no new dependencies.
- **Plugin lifecycle hardening — bounded `register`, read-only MCP status:**
  a plugin's `register(ctx)` now runs under `PLUGIN_REGISTER_TIMEOUT_MS`
  (10 s, overridable through `PluginManagerOptions.registerTimeoutMs` for
  tests) on both the load path and the per-run binding, so a registration that
  never settles is skipped fail-soft with a `registration timed out after … ms`
  error/diagnostic instead of blocking run admission or the server; the timer
  stays ref'd while pending and is cleared on every outcome, so a normal load
  leaves no live handle behind, and a late registration's context is discarded.
  `GET /api/mcp` reads the selected plugins' load-time declarations through
  `PluginManager.mcpServerDeclarations()` instead of re-executing `register`
  per status poll (an additive `diagnostics` list only when non-empty; the
  shipped `{configured, lastRun}` shape is unchanged), and `bindingsFor`
  snapshots the loaded-plugin map so a reload during a binding pass cannot mix
  module generations. Tests: `tests/plugins.test.ts`,
  `tests/mcpstatus.test.ts`.

- **Core run robustness (steering accounting + fail-soft event/control sinks):**
  a steering text accepted while the final model call is in flight is no longer
  silent: `RunRecord.finish()` (and a drain on a terminal record) counts the
  queued leftovers into the record's additive `steering_dropped` view instead
  of clearing them unaccounted, without appending anything to the transcript,
  emitting a faked event or changing the queue/cap/envelope contract. The typed
  `HarnessOptions.onEvent` sink is now fail-soft like the additive stream sink
  (a throwing consumer never fails a run; call order and payloads unchanged),
  and `runChild`'s `finally` guards the embedder-supplied
  `SubagentControlSink.release` (the active budget is decremented first, so a
  throwing sink neither masks the child's result/error nor leaks the per-run
  helper budget). Tests: `tests/steering.test.ts`, `tests/graph.test.ts`,
  `tests/subagentcontrols.test.ts`.
- **Bundle skills now behave identically on `serve`, the CLI and the TUI:** the
  `run`/`chat` resource loader (`src/cli.ts::loadRunResources`) and the TUI
  session loader (`src/tui/app.ts::loadTuiResources`) fold active bundles
  through the same `mergeBundleSkills` path `serve` uses instead of a plain
  `discoverSkills([...operatorRoots, ...bundleRoots])`. The documented 64 KiB
  per-bundle markdown cap is therefore enforced on every surface — an oversized
  bundle `SKILL.md` is skipped with one diagnostic instead of being advertised
  and injectable under `run`/`tui` — and operator-over-bundle shadowing plus the
  name-sorted ordering are identical across the three surfaces. The already
  loaded bundle set is reused (no re-discovery); discovery roots and
  `--verbose` diagnostics are otherwise unchanged. Tests:
  `tests/pluginbundle.test.ts` (cross-surface parity).
- **Compaction size safety: the token-mode trigger counts the static prompt
  prefix, and the summarizer request is bounded.** Two audit fixes.
  (1) Token-mode auto-compaction compared `estimateTokens(renderTranscript())`
  alone, so the assembled system prompt + tool schemas — thousands of tokens
  that ride every request — were unmeasured and proactive compaction fired
  late, leaving the run to overflow recovery. The trigger now adds the
  estimated tokens of the acting role's assembled system prompt (through the
  same `assemblePrompt`/belt seam the calls use) plus its tool-schema JSON
  (`{name, description, parameters}`, the fields every adapter sends), taken
  as the larger of the two roles' full belts, to the transcript measurement.
  The trigger formula (`window`/`thresholdTokens` − reserve), the reserve and
  tail/summary derivation, and char mode (still the rendered transcript's char
  length, the documented back-compatible unit) are unchanged; `--verbose`
  failure warnings report the combined measured figure.
  (2) Overflow-recovery compaction could overflow the summarizer itself: char
  mode sent the whole serialized prefix in one uncapped request, so on a
  small-window model with no `--context-window`/preset window the summarizer
  overflowed too, `compactionFailed` surfaced the original overflow and an
  otherwise recoverable run was unrecoverable. The serialized conversation is
  now bounded through `summarizerSourceBudget`: by the configured char trigger
  when the caller declared one, else `DEFAULT_SUMMARIZER_SOURCE_CHARS` =
  64 000 chars (≈16k estimated tokens, leaving room for the default 20k-char
  summary inside a ~32k-token window), using the existing head+tail
  serialization and the existing explicit truncation marker (no new marker).
  A summarizer `ProviderContextOverflowError` in char mode gets exactly one
  tighter (halved, never below one entry cap) retry; a second failure stays
  fail-soft — the full context is kept and one warning is recorded. Token mode
  (known window) keeps its pre-existing uncapped request bytes and budgets.
  No protocol/schema/session-format change; no new dependencies. Tests:
  `tests/compactionsafety.test.ts` (8: the F4 recovery/retry/fail-soft cases
  and the F2 cross-point probe).
- **TUI `/rewind` refuses a session changed during the confirmation:** the
  preview now captures the session file's `size:mtimeMs:ino` signature (the
  server rewind route's own identity, extracted unchanged to
  `src/sessionrewind.ts::sessionFileSignature`) and the accept path re-stats and
  compares it before the destructive re-read/rewrite. A file changed by another
  writer while the operator decides — the store's `.writer.json` lock is
  advisory, so `run --session-file`, `chat --resume` and `sessions rewind` can
  share the file — now refuses with a bounded "the session changed since the
  preview — nothing was deleted; re-run /rewind to preview again" notice and
  zero bytes written, instead of silently applying a cut the operator never saw.
  The strict re-read, the idle re-check and the sidecar clear on success are
  unchanged; no HTTP body or wire change. Tests: `tests/tuirewind.test.ts`,
  `tests/sessionrewind.test.ts`.
- **Long `/fork` and `/rewind` outcome notices stay whole in the transcript:**
  the TUI no longer applies the `/fork`/`/rewind` notice helpers at the app's
  composition sites, so every composed failure/outcome notice reaches
  `baseNotice` whole and the transcript keeps it byte-for-byte; the display
  bound stays at the toast sink (`boundToastText` in `pushToast`, still
  head-and-tail at 320 chars). A notice over 320 chars now keeps its
  actionable middle clause in the transcript instead of losing it to the
  toast's elided middle, and a long notice is painted in the transcript before
  its bounded toast covers the newest rows. The parser usage echoes keep their
  composition-time head-and-tail bound, so `— usage: …` still survives a long
  echoed operator token. No protocol change; display only. Tests:
  `tests/tuirewind.test.ts` ("keeps a long outcome notice whole in the
  transcript while the toast is bounded"; the sidecar-disclosure contract
  stays green).
- **Web transcript actions on touch devices:** the per-message action bar
  (`.bubble-actions` in `web/src/components/ChatView.vue`: copy, quote, fork,
  rewind) was revealed only by `:hover`/`:focus-within`, so a `(hover: none)`
  device could neither see nor tap those controls. A new `@media (hover: none)`
  block mirrors the sidebar's established rule (`SessionRow.vue`,
  `SessionGroup.vue`): the bar stays `opacity: 1; pointer-events: auto` and
  each action keeps a 28px tap target, while pointer devices keep the
  hover/focus reveal unchanged. Tests: the touch-reachability contract in
  `web/tests/tokens.test.ts` and the `mobile` browser scenario, now a
  `hasTouch` context that asserts the bar is visible and that a tap on copy
  reaches the clipboard. No protocol/API change; no new dependencies.
- **TUI notices are bounded where they are displayed:** every toast is now
  bounded to 320 chars keeping the head and the tail (only the middle is
  elided), so a long notice can no longer be top-cropped by the toast overlay
  and lose its actionable `— usage: …` clause or diagnostic tail — the
  transcript notice keeps the full text. The `/fork` and `/rewind` usage
  refusals are bounded at composition with the same head-and-tail rule (a
  long operator token echo now keeps `— usage: /fork …` on screen), and the
  `/rewind` help row names the `--turns <n>` depth it advertises. No protocol
  change; display only. Tests: `tests/tuifork.test.ts`,
  `tests/tuirewind.test.ts`, `tests/tuikeymap.test.ts`,
  `tests/tuibasecommands.test.ts`.
- **`HEAD` on the served web app:** the static handler answered `GET` only, so
  `HEAD /assets/*` fell through to the router's 404 while `GET` returned 200
  with the exact bytes. `HEAD` now takes the same `/`, `/assets/*` and SPA
  fallback path as `GET` and answers the same status, `Content-Type` and
  `Content-Length` headers with no body (the `/assets/*` 404 keeps its status
  and `Content-Type` without the JSON body). `GET` responses are unchanged and
  JSON API routes keep their GET-only method handling. Tests:
  `tests/server.test.ts` ("static HEAD answers the GET status and headers with
  no body"). No protocol or API change; no new runtime dependencies.
- **TUI OSC 52 copy honesty:** the `Ctrl+X` fallback sink now throws when the
  terminal driver suppresses attention output — a plain (`TERM=dumb`)
  terminal, a non-TTY output, or a driver that is restoring/suspended — instead
  of silently writing nothing, so the copy reports an honest
  `copy failed: OSC 52: attention output is suppressed …` toast rather than
  claiming `via OSC 52` after zero escape bytes. New seam:
  `app.ts::createTerminalClipboardWriter` (also keeps the writer testable
  without a real clipboard) over `Terminal.writeClipboardSequence`; the
  suppression policy (`attentionEnabled`/`writeAttention`) and the
  `clipboard.ts` contract are unchanged, and a normal terminal still writes
  exactly one sequence. The documented 100 000-encoded-character OSC 52 cap is
  now stated in `docs/keyboard.md` and `docs/cli-reference.md`, and the
  `copy` key description no longer says "system clipboard" when OSC 52 may be
  the only route. Tests: `tests/tuicopyhonesty.test.ts`.
- **Gemini tool-schema whitelist widened:** `geminiSafeSchema`
  (`src/provider.ts`) now keeps the remaining Gemini `Schema` proto
  constraint keywords — `anyOf`, `pattern`, `minLength`, `maxLength`,
  `minimum`, `maximum` — so tool parameter hints reach the Gemini wire
  instead of being dropped. Keywords the proto does not define
  (`additionalProperties`, `$schema`, `$ref`) are still stripped. The strip
  stays a pure key whitelist: values pass through unchanged (no reshaping, no
  coercion, no reordering), and the same whitelist recurses into
  `properties`/`items`/`anyOf`. OpenAI-compatible and Anthropic paths are
  byte-identical. Tests: `tests/adapters.test.ts`.
- **Browser-E2E session-switch race:** `createSession()` returned as soon as
  the New-session dialog closed, while the app still had to refresh the session
  list and load the new session before the composer's target moved, so a send
  or a DOM assertion in that window raced the switch. The helper now waits for
  the new session's chat title (the switch's rendered marker) before returning,
  the folding assertion keeps a bounded fold-count wait, and the
  reasoning-replay sidecar wait is split into "run appears" then "run_end" so a
  run registered in the wrong session fails honestly. This fixes the
  pre-existing reasoning-replay wrong-session submission (the plain run was
  posted into the reasoning session, whose sidecar then never reached
  `run_end`) and the folding stale-fold-count flake; both reproduced on base
  c445eee. The assertions themselves are unchanged — only the waits in front of
  them. File: `e2e/run.mjs`; no product-source change.
- **Hermetic server E2E replay, watcher baseline and the smoke gate:** the
  ubuntu CI red window (runs 80–89) came from the hermetic
  `e2e/server-prompt-audit` replay check, which assumed a fixed decision +
  `run_end` tail; the additive `usage` runtime event from c6e41b4 is emitted
  for the decision node too, so the persisted tail is
  decision → usage → run_end. The check now anchors on the decision frame and
  asserts the whole persisted tail replays verbatim through `?after=`, so
  additive per-node events cannot break the durability assertion again (the
  Windows leg stayed green only because it does not run `e2e/run.ts`). A
  pre-existing `tests/tuikeys.test.ts` watcher race — a keys-file write issued
  in the same tick as `fs.watchFile` could become libuv's asynchronous stat
  baseline, losing the change under `node --test`'s parallel load — now yields
  past a couple of poll intervals before the first mutation. The offline smoke
  gate runs the hermetic runner (`node e2e/run.ts` from `packages/harness` with
  `TWO_BROTHERS_E2E_BASE_URL=http://127.0.0.1:9/v1`, the closed loopback port
  CI uses, restored afterwards), so the live-model suites SKIP, the
  server-status/prompt-audit suites run and the detection gap that kept this
  regression invisible locally is closed. Files:
  `packages/harness/e2e/server-prompt-audit.ts`,
  `packages/harness/tests/tuikeys.test.ts`, `scripts/smoke-test.ps1`; docs
  `docs/testing.md`, `packages/harness/e2e/AGENTS.md`, `scripts/AGENTS.md`.
- **OpenCode Go/Zen requests carry the required session header:** every
  provider request to `opencode.ai` now sends a stable `x-opencode-session`
  (the web session name, the session-file stem, or a per-provider UUID for
  in-memory runs), plus a `two-brothers-harness` user agent and
  `x-opencode-client`. This fixes the HTTP 400 `MissingSessionID` from OpenCode
  Go. The header is applied in `BaseHttpProvider`, so the OpenAI-compatible,
  Anthropic and Google wire families are all covered; other endpoints' request
  headers stay byte-identical. Files: `src/provider.ts`,
  `src/harness.ts`, `src/server.ts`, `src/tui/app.ts`, `src/cli.ts`;
  tests `tests/providers.test.ts`, `tests/adapters.test.ts`.
- **Spill root can no longer be redirected outside the store:** `SpillStore`
  now accepts only a missing root (created lazily) or an existing real
  directory. A symlink/junction root makes `stats`/`prune` throw and
  `save`/`read` reject with `SpillRootUnsafeError` before any scan or write, so
  a link present when the store is entered cannot redirect a pass (a same-user
  root swap during an in-flight pass is outside this check). Stale `.tmp-<id>`
  save files older than the cutoff are pruned and reported separately
  (`temps_removed`/`temp_bytes`); `spill stats` rejects gc-only flags with exit
  2 and both CLI commands exit 1 with a clear message on an unsafe root.
- **`spill gc` human output reports stale temp files honestly:** a temp-only
  pass says what was removed instead of "no spill files", and a dry run says
  "would be removed" rather than claiming a deletion.
- **A failed writer-lock write no longer wedges the store:** a write/fsync
  failure after `.writer.json` is created removes only the exact file that
  attempt created (identity-checked), and a malformed/empty lock is reclaimed
  only after a 5-second grace based on its mtime (a fresh one still refuses,
  because a concurrent writer may be mid-write). Reclaim and release compare the
  inspected file identity plus a per-acquisition `nonce`, so two processes
  racing over one stale lock cannot delete each other's fresh lock.
  `SessionLayoutLockedError` messages are unchanged.
- **An existing-but-unreadable `settings.json` is never overwritten:**
  `readRaw()` distinguishes a missing file from a path that exists but cannot
  be read. Reads stay fail-soft, while `schemaState()` reports
  `writable: false` with additive `readable: false`/`reason`; every write path
  throws `SettingsReadOnlyError` and leaves the bytes untouched (server write
  routes answer 409). Missing and syntactically corrupt files keep their
  existing fail-soft behavior.
- **Character-clipped `workspace_read_file` lines are recoverable:**
  range mode now returns `next_char_offset` and accepts `char_offset` when the
  first requested line is clipped, keeping `next_offset` on that line until its
  tail is delivered and then continuing into following lines. `next_offset`
  names the line and `next_char_offset` is relative to it; a line completed by
  the delivered astral pair advances instead of asking for an empty
  continuation. `eof` stays false while any line or character tail remains,
  and a surrogate pair is never split; every page advances at least one whole
  code point, so `max_chars: 1` on an astral first character delivers that
  pair (2 UTF-16 units) instead of returning an empty page forever.
- **Session deletion requires a writable settings document:** deleting a
  session clears its persisted approvals before the file disappears, so a
  future-version (or existing-but-unreadable) `settings.json` refuses the
  delete with HTTP 409 and keeps the session (unknown sessions stay 404).
  This also covers approval shapes a newer release may add, which this release
  cannot fully inspect.
- **Startup spill retention runs after a successful bind:** `serve
  --spill-retention-days` no longer prunes when `listen()` fails (the pass runs
  in the listen success callback while the writer lock is held).
- **Session store hardening (review follow-up):** `serve`/TUI take a
  single-writer lock (`<sessions-dir>/.writer.json`) and `sessions migrate`
  refuses while a live writer holds it (`--force` is the explicit unsafe
  override), so migration can no longer split a transcript a live run is still
  appending to. Read-only routes no longer materialize empty session
  directories (a 404 GET leaves the store untouched), and a later run lands in
  the requested workspace project. Directory sessions keep their public name
  in TUI plan/reasoning sidecars and export instead of collapsing to
  `session.jsonl`. Migration adoption compares metadata/runtime sidecars and
  refuses divergent copies instead of deleting them, and dry-run mirrors the
  non-empty-target conflict. Explicit project keys are validated as one safe
  path segment.
- **Windows shell selection and stdio drain:** `probeBash()` now skips the
  Windows WSL launcher and continues scanning PATH for a native bash (Git
  Bash/MSYS2/Cygwin); an explicit `bash` option can still select any path
  (including WSL) or `null` forces the platform shell. The post-exit stdio
  `close` grace is now 2 s (was 250 ms): a loaded machine can deliver the last
  stdout chunks after `exit`, and the old bound dropped real output.
- **Node 22 compatibility for the wave-26 shell/clipboard paths:**
  `ShellRunner` now waits for the child's stdio `close` (bounded to 250 ms
  after `exit`) before assembling output, so a fast exit cannot return empty
  or partial stdout on Node 22; the clipboard writer's per-writer deadline is
  referenced, so a stuck writer always resolves as a timeout instead of
  leaving a pending promise when the event loop empties.
- **Workspace tool results are visible in the web tool cards:**
  `compactToolResult` now adds one additive, bounded `preview` string for
  `workspace_list_dir` (`type name` rows), `workspace_read_file` (sanitized
  content head) and `workspace_search_text` (`path:line` rows). The preview is
  capped at 500 characters / 20 rows, ANSI- and control-sanitized, and never
  includes a whole file; unsupported and empty results keep their previous
  compact shape. `ToolActivity.vue` makes a preview-bearing card expandable
  through the existing keyboard-operable toggle and renders the preview as
  interpolated plain text in a `<pre>`. Files: `src/runevents.ts`,
  `src/index.ts`, `tests/runevents.test.ts`; web `src/types.ts`,
  `src/toolPreview.ts`, `src/components/ToolActivity.vue`,
  `tests/toolPreview.test.ts`; E2E `tool-preview` scenario.

### Added

- **Dedicated helper-subagent route (Settings):** the operator can now pin the
  read-only helper's model independently of Senior/Junior. Settings → Models &
  roles gains a third **Subagent** card with the same connection/preset, model,
  base URL, API-key and model-declared effort controls; the route is persisted
  as the top-level `subagent` section of `sessions/settings.json` (its key is
  sealed like role keys) and is echoed additively by `GET/PUT /api/settings`.
  A configured route wins over the tool's `role` argument; an empty route keeps
  the existing Junior/Senior fallback. Deleting a provider clears a matching
  helper `provider_ref`, and a role save or provider save preserves the helper
  section. Files: `src/settings_store.ts`, `src/runtime.ts`,
  `src/harness.ts`, `src/server.ts`, `src/subagent.ts`,
  `web/src/components/SettingsDialog.vue`,
  `web/src/components/settings/ModelsRolesSection.vue`,
  `web/src/components/settings/RoleEditor.vue`, `web/src/api.ts`,
  `web/src/types.ts`; tests `tests/settings.test.ts`, `tests/runtime.test.ts`,
  `tests/subagent.test.ts`, `tests/server.test.ts`,
  `web/tests/settingsSubagent.test.ts`.
- **Read-only helper subagents (serve/web):** the Senior can now call a
  model-facing `subagent` tool to spawn one isolated single-role helper for a
  focused side task. The child has its own context and a fresh provider
  instance (so its usage is not folded into the parent footer), receives only
  `workspace_read_file` / `workspace_list_dir` / `workspace_search_text` (plus
  `spill_read` when configured), cannot mutate, run shell, or spawn another
  child, and returns a bounded report as the tool result. Tasks are capped at
  4 000 chars, the child loop at six steps, and a parent run at eight children
  (four active), with a 12 000-char report cap. The child transcript is
  persisted under `<sessions-dir>/subagents/<id>.jsonl` with a torn-tail-
  tolerant reader; `GET /api/sessions/{name}/subagents` serves the tree and
  `GET /api/subagents/{id}` one transcript. The parent runtime stream carries
  additive `subagent_started` / `subagent_activity` / `subagent_completed`
  events (persisted in the session sidecar), and the web header gains a
  `Subagents · N` chip: a live tree with status, current activity, elapsed time
  and tokens, and a read-only child drawer (the parent composer is inert while
  it is open). Children never appear in the session sidebar, and deleting the
  parent removes its child logs. Files: `src/subagent.ts`,
  `src/harness.ts`, `src/runevents.ts`, `src/server.ts`,
  `src/sessionlayout.ts`, `web/src/subagents.ts`,
  `web/src/components/SubagentView.vue`, `web/src/App.vue`, `web/src/api.ts`,
  `web/src/types.ts`; tests `tests/subagent.test.ts`,
  `web/tests/subagents.test.ts`, server route/delete coverage and the
  `subagents` browser scenario. Scope: `serve`/web only in this slice; mutating
  child tools, follow-up messages, async completion/wake, a TUI tree and
  forked-context children remain later phases.
- **Model switch in the message input (web):** the composer's Models chip now
  opens a two-level switch instead of a read-only summary. The root lists the
  Senior and Junior routes; each drills into a searchable, provider-grouped
  model list with the current row checked. Selecting writes that role's
  `provider_ref` + `model` through `PUT /api/settings`, so the base URL, wire
  kind and key follow the chosen preset, and refreshes the shell without
  closing Settings. The list shows providers with a usable key (stored or
  `api_key_env`-backed) and always keeps the current route visible; the rest of
  the seed catalog is behind an explicit **Show providers without keys** toggle
  and marked `no key`. A manual connection keeps a first `Current connection`
  row and stays a no-op; a role row whose preset has no usable key is marked
  `no key` too. Search appears above four choices, Arrow keys move
  through the list, Escape backs out one level, and the menu is labelled "saved
  for new runs" (a persisted setting, not a one-shot override). Files:
  `web/src/modelSwitch.ts`, `web/src/components/Composer.vue`,
  `web/src/App.vue`; tests `web/tests/modelSwitch.test.ts`.
- **Model-declared reasoning effort per role (web/Settings):** effort levels
  are a property of the model, not a fixed product list. The server lazily
  fetches models.dev `reasoning_options`, caches them in memory and serves
  `GET /api/model-efforts`; a failed/offline lookup returns no levels and the
  UI then offers no effort control instead of inventing one. The composer's
  model pane gains an **Effort** row and a Default/Low/High/... list only for
  models that report levels; Settings → Models & roles gets the same select.
  Default sends no control (requests stay byte-identical). OpenAI-compatible
  requests send `reasoning_effort`; Anthropic maps known levels to a thinking
  budget (an explicit `--thinking-budget` still wins); Google maps to
  `generationConfig.thinkingConfig.thinkingBudget`. Selecting a different
  model clears a stale effort. Files: `src/effort.ts`, `src/modelcatalog.ts`,
  settings/runtime/provider/server wiring, `web/src/modelEfforts.ts`,
  `web/src/components/Composer.vue`, Settings role editor; tests
  `tests/effort.test.ts`, `tests/modelcatalog.test.ts`, provider/adapter and
  `web/tests/modelEfforts.test.ts`.
- **Subscription provider presets:** the seed table now includes OpenCode
  Zen/Go, Kimi For Coding, the Z.AI coding plans, the Qwen and Xiaomi token
  plans, Moonshot and MiniMax, using the endpoint/environment-key pairs from
  dsh/pi and model IDs verified against models.dev. They appear in Settings →
  Providers, `onboard --preset`, the TUI `/provider` flow and role
  `provider_ref` resolution. One preset speaks one wire family, so a plan model
  served on another protocol needs its own provider entry. Files:
  `src/presets.ts`, `tests/presets.test.ts`; docs `README.md`,
  `docs/cli-reference.md`.
- **Visible permissions control in the web composer:** the permission seat now
  renders as a bordered pill — `Permissions · Always ask ›` — with an explicit
  chevron, hover/focus accent and `aria-haspopup="dialog"`, so the current
  preset reads as an actionable control instead of passive run metadata. It
  still deep-links to Settings → Permissions, keeps every preset/tooltip
  truthful, and uses the shared `--radius-pill` token. Files:
  `web/src/components/Composer.vue`, `web/tests/permissionsUi.test.ts`.
- **Kind-stable system prompts for prompt-cache reuse:** the per-node
  few-shot payload block (`PAYLOAD_EXAMPLES`) moved out of the system prompt
  and onto the request's transcript user turn via the exported
  `replyFormatBlock` / `withReplyFormat` helpers, prefixed with the stable
  `Requested payload: <kind>` marker. Consult → review → decision now send a
  byte-identical system prefix (same role, tool belt, skills and workspace
  instructions), so OpenAI/DeepSeek implicit caching and Anthropic's system
  breakpoint can reuse it. `withReplyFormat` replaces only a genuine trailing
  block — a task or tool result mentioning the marker is never truncated — and
  keeps a trailing `DELEGATION_DIRECTIVE`. The repair re-ask carries the block
  on its own last user turn; the senior verify loop keeps its historical
  `deliverable` provider response kind while its format kind (`verify`) adds
  no example. The offline fault suite parses the last structural marker first.
  Files: `src/harness.ts`, `src/index.ts`, `e2e/faults.ts`; tests
  `tests/payloadrepair.test.ts`, `tests/promptsections.test.ts`; docs
  `docs/cli-reference.md`, `README.md`, `packages/harness/README.md`,
  `packages/harness/AGENTS.md`, `shared/AGENTS.md`,
  `docs/troubleshooting.md`.
- **Failed-run partial usage:** a non-abort harness failure now keeps the
  merged usage from the provider calls that already succeeded. The error
  carries a non-enumerable `usage` (`HarnessRunFailure`, read via
  `runFailureUsage`), and `RunManager` folds it onto the failed record before
  `run_error`/`run_end`, so the live record, terminal event, sidecar and a
  restart-rebuilt record report real spend/cache evidence instead of zeros.
  A failure before any call reports zeros, never invented numbers. Files:
  `src/harness.ts`, `src/runtime.ts`, `src/index.ts`; tests
  `tests/graph.test.ts`, `tests/runtime.test.ts`, `tests/server.test.ts`.
- **Web Full-access risk confirmation:** selecting the Full access preset now
  opens a checkbox-gated confirmation instead of immediately emitting
  `allow-all`; Cancel keeps the previous preset. The TUI keeps its explicit
  button plus warning toast, and typed `/permission danger-full-access` remains
  explicit consent. Files: `web/src/components/settings/PermissionsSection.vue`;
  tests `web/tests/permissionsUi.test.ts`.
- **Permission presets in the TUI and web Settings:** four named presets
  (`read-only`, `ask` / Always ask, `workspace-write`, `danger-full-access` /
  Full access) now alias the existing persisted `approval_policy.mode` values
  (`readonly`, `ask`, `edits`, `allow-all`); the mode remains the only wire and
  enforcement value. `PermissionPreset`, `PERMISSION_PRESETS`,
  `PERMISSION_PRESET_INFO`, `normalizePermissionPreset` (preset ids + legacy
  mode aliases), `permissionPresetOf`, `currentPermissionPreset` and
  `permissionPresetWarning` are exported from `src/permissions.ts`.
  `/permission <preset>` and the dialog buttons apply a preset, `/settings`
  shows the effective preset and gains a **Permissions…** action, and the web
  Settings section is renamed **Permissions** with preset cards, a stored-mode
  label and an `initialSection` deep-link. Files: `src/permissions.ts`,
  `src/index.ts`, `src/basecommands.ts`, `src/tui/app.ts`; web
  `src/approvalPolicy.ts`, `src/components/SettingsDialog.vue`,
  `src/components/settings/PermissionsSection.vue` (renamed),
  `src/components/PermissionInfoDialog.vue`, `src/components/Composer.vue`,
  `src/composerStatus.ts`, `src/App.vue`; tests
  `tests/approvalmodes.test.ts`, `tests/tuiapprovalmodes.test.ts`,
  `web/tests/approvalPolicy.test.ts`, `web/tests/composerStatus.test.ts`,
  `web/tests/permissionsUi.test.ts`.
- **Live usage/cache events:** the harness emits an additive `usage` runtime
  and stream event after each cooperation node, before `run_end`.
  `RunManager` folds it into the live run record, so the web footer shows
  tokens and the cache-hit percentage while a run works or waits, and the TUI
  status bar/side panel/result line show `cache N%` (writes never count as
  hits). The optional `usage.prompt_tokens` counter is the family-normalized
  prompt total (Anthropic: uncached + read + written; Gemini: prompt count;
  OpenAI-compatible omits it because input is already the total), so
  `cached / prompt_tokens` no longer inflates or exceeds 100% on
  Anthropic/Gemini. `cache_write_tokens` is rendered as `write N` when billed.
  Files: `src/provider.ts`, `src/runstream.ts`, `src/runevents.ts`,
  `src/harness.ts`, `src/runtime.ts`, `src/cli.ts`, `src/clilayout.ts`,
  `src/tui/app.ts`, `src/tui/model.ts`, `src/tui/view/statusbar.ts`,
  `src/tui/view/sidepanel.ts`; web `src/types.ts`, `src/App.vue`,
  `src/components/UsageFooter.vue`, `src/components/SessionStatusDialog.vue`,
  `src/usageCache.ts` (new); tests `tests/harness.test.ts`,
  `tests/runtime.test.ts`, `tests/anthropiccache.test.ts`,
  `tests/usagecache.test.ts`, `tests/adapters.test.ts`,
  `tests/streamingtokens.test.ts`, `tests/thinkingstream.test.ts`,
  `tests/streamfallback.test.ts`, `web/tests/usageCache.test.ts` (new),
  `web/tests/permissionsUi.test.ts`.
- **Optimized senior/junior system prompts:** `shared/prompts.json` now names
  the real fixed cycle, the payload-only reply contract, the numeric
  `confidence`/array field rules, the review `points` revision path and the
  decision `dissent`/`accepted_proposals` fields, and uses one coherent reply
  format (one JSON object; a fenced JSON block accepted) instead of the old
  "no markdown wrappers" contradiction with the code-appended fenced example.
  Both prompt copies stay byte-identical and the base file contains no literal
  fenced JSON block (the offline fault suite identifies node kinds by the last
  example). Files: `shared/prompts.json`,
  `packages/harness/shared/prompts.json`, `packages/harness/tests/prompts.test.ts`,
  `shared/AGENTS.md`; docs `docs/backlog.md`.
- **Quote a message into the composer (web):** assistant and operator bubbles
  expose a hover/focus `quote` action beside `copy`. A selection that
  intersects the bubble body is quoted as-is; otherwise the whole message uses
  the same text source as `copy`. The action appends an ordinary Markdown
  blockquote to the current unsent draft (one blank line before it; an empty
  draft becomes the quote), focuses the composer and puts the caret after the
  quote — it never replaces a draft or submits. `quoteBlock` caps the source at
  4 000 characters with an honest truncation marker and never splits a
  surrogate pair; blank lines stay `>`. Files: `web/src/messageQuote.ts`,
  `web/src/components/ChatView.vue`, `web/src/components/Composer.vue`,
  `web/src/App.vue`; tests `web/tests/messageQuote.test.ts`; E2E `chat`
  coverage.
- **Workspace instructions:** a workspace-bound harness (`tui --workspace`,
  `serve` runs linked to a workspace) now loads root-level `AGENTS.md` then
  `CLAUDE.md` once in the constructor and appends a bounded
  `## Workspace instructions` block LAST in both roles' system prompts. Only
  regular files directly under the workspace root are read (missing,
  directory, symlink, empty, binary and unreadable files are skipped; nothing
  outside the root is ever read; a candidate larger than 1 MiB is skipped
  entirely and the skip is logged on serve and shown in the TUI); normalized
  content is de-duplicated, capped
  at 16 Ki characters per file and 32 Ki characters in total, and truncation
  names the file and omitted-character count. The fixed warning marks the
  text as untrusted project guidance that never overrides system/operator
  instructions or grants permissions, and every source line is quote-prefixed
  so it cannot forge a prompt section heading. The audit trail adds an
  `instructions` section with labels/lengths only. No files leaves the prompt
  bytes unchanged; `TWO_BROTHERS_PROJECT_INSTRUCTIONS=off` or
  `HarnessOptions.projectInstructions: false` disables it, and an options
  object overrides `files`, `maxChars` and `maxTotalChars`. Files:
  `src/instructions.ts` (new), `src/harness.ts`, `src/index.ts`,
  `src/tui/app.ts`, `src/server.ts`; tests `tests/instructions.test.ts` (new),
  `tests/promptsections.test.ts`; docs `docs/cli-reference.md`,
  `docs/quickstart.md`, `docs/attribution.md`.
- **Spill retention (operator-managed):** `SpillStore.stats()` reports the
  number and total bytes of valid `<id>.txt` artifacts (regular files only,
  `lstat`, symlinks/temp files/malformed ids ignored, a missing root is an
  empty store), and `SpillStore.prune({olderThanMs, now?, dryRun?})` deletes
  valid artifacts strictly older than the cutoff and returns honest
  removed/kept/bytes/failed counts; a non-positive/non-finite age is rejected,
  a dry run deletes nothing, and an unlink failure is counted instead of
  aborting the pass. New CLI: `two-brothers spill stats [--json]` and
  `two-brothers spill gc --older-than <n>m|h|d [--dry-run] [--json] [--force]`
  over `<sessions-dir>/spill`; `gc` requires the age, takes the store's
  single-writer lock (naming the holder when refused) and `--force` bypasses
  it. New opt-in `serve --spill-retention-days <n>` prunes at startup (default
  off, fail-soft, count logged). Files: `src/spill.ts`, `src/cli.ts`,
  `src/clihelp.ts`, `src/server.ts`, `src/index.ts`; tests
  `tests/spill.test.ts`, `tests/spillcli.test.ts`, `tests/server.test.ts`;
  docs `docs/spill.md`, `docs/cli-reference.md`.
- **Line-ranged `workspace_read_file`:** the tool now accepts optional
  `offset` (1-based first line, default 1) and `limit` (default 2 000, clamped
  to 1–5 000) to page through a text file instead of seeing only the bounded
  head+tail window. Range results additively carry `offset`, `lines`,
  `total_lines`, `eof` and `next_offset`; `max_chars` still bounds the page,
  a character-clipped page reports `truncated: true` with `eof: false` and the
  next undelivered line, and a giant line is head-clipped on a code-point
  boundary. The file is streamed line by line (only the page and current-line
  prefix are retained) while the whole file is scanned to count lines. Calls
  without `offset`/`limit` keep the historical byte-identical whole-file
  result. Files: `src/workspace.ts`, `src/index.ts`; tests
  `tests/readrange.test.ts`.
- **Settings schema versioning and downgrade safety:** `sessions/settings.json`
  now carries top-level `"version": 1` on every write
  (`SETTINGS_SCHEMA_VERSION`). A legacy file without a version reads exactly
  as before and normalizes on its next save; an invalid/negative/string
  version also reads fail-soft and normalizes to 1. Unknown top-level sections
  survive a v0/v1 write, while a document written by a newer release stays
  readable (known role/plugin/provider/approval/compaction sections, `GET
  /api/settings` with additive `schema: {version, supported, writable}`) but
  refuses every write with the typed `SettingsSchemaVersionError` — served as
  HTTP 409 by settings write routes — instead of downgrading the file. Files:
  `src/settings_store.ts`, `src/server.ts`, `src/runtime.ts`, `src/index.ts`;
  tests `tests/settingsschema.test.ts` (new) and `tests/server.test.ts`.
- **Advisory repeat-tool-call guard** (port of deepseek-harness's
  `packages/guard/repeat-tool-reminder`, MIT): every tool loop counts
  consecutive identical calls (tool name + deep-key-sorted canonical
  arguments) and appends a gentle reminder to the model-facing tool result at
  3 repeats, then detailed reminders at 5 and 8. It never blocks a call;
  unknown tools and denied calls count, untracked tools (`include`/`exclude`
  `*`-wildcard patterns) are transparent, and a new node or user message starts
  a fresh chain. Runtime `tool_completed`, stream `tool_result` and protocol
  envelopes keep the tool's own output. Enabled by default;
  `TWO_BROTHERS_REPEAT_GUARD=off` (`run`/`chat`/`tui`/`serve`) or
  `HarnessOptions.repeatToolGuard: false` disables it. Files:
  `src/repeatguard.ts`, `src/harness.ts`, `src/cli.ts`, `src/server.ts`,
  `src/tui/app.ts`, `src/index.ts`; tests `tests/repeatguard.test.ts`.
- **Provider retries: `retry-after-ms` and bounded backoff jitter** (port of
  pi-ai's `utils/provider-retry.ts`, MIT): a retryable response's
  `retry-after-ms` header (finite milliseconds) now wins over `Retry-After`
  (seconds or HTTP-date), with both capped at the existing 120 s; malformed
  values fall through to the next source and then to the scheduled backoff.
  Exponential waits now carry a bounded 0–25% reduction (never an increase,
  injectable RNG for tests), while provider-supplied delays are honored
  exactly. The public retry contract is unchanged: default 6 retries, base
  2 s, cap 30 s, abortable waits and per-attempt timeout. Files:
  `src/provider.ts`, `src/index.ts`; tests `tests/retryregistry.test.ts` and
  new `tests/retryjitter.test.ts`.
- **Session storage v2 (opt-in, wave 27):** `src/sessionlayout.ts` adds a
  project/session directory layout alongside the legacy flat store. A migrated
  store (`<sessions-dir>/.layout.json` with `{"version":1,"layout":"dirs"}`)
  writes `<project>/<stem>/session.jsonl` with `meta.json` and `events.jsonl`
  inside the session directory; project keys are a slug plus a short hash of
  the normalised workspace path (`_global` when unlinked). Readers always
  accept both layouts, directory sessions win a name clash, and the public
  session name, envelope bytes and API payloads are unchanged. `sessions
  migrate [--dry-run] [--json]` moves flat sessions copy-first, groups by the
  metadata workspace link, adopts identical interrupted targets, reports
  conflicts without overwriting, and writes the marker only after a clean
  pass. Metadata and runtime-event stores take an optional `SessionLayout`;
  the server materialises a session directory before the run manager persists
  its first event. The CLI resolves the public session name in both layouts
  (`show`/`export`/`fork`/`rewind`/`undo`), so a directory session never
  surfaces as `session.jsonl`. Event-only session directories are scanned for
  restart recovery even when a failed run never wrote a transcript. Tests:
  `tests/sessionlayout.test.ts`, `tests/serverlayout.test.ts`,
  `tests/sessionsmigrate.test.ts`.
- **Bounded tool-output spill:** oversized plain-text tool results are saved in
  full under a private spill root and the model receives a bounded head/tail
  preview plus a `[[SPILL id=... chars=...]]` marker and one `spill_read`
  instruction line. The new `spill_read` tool (`{id, offset?, max_chars?}`)
  returns at most 16 KiB per call, validates random-hex ids before touching the
  filesystem, and can never read an arbitrary path. `HarnessOptions.spill`
  (`{root, maxInlineChars?, maxReadChars?}`, default budget 20,000 chars)
  enables it; `serve` uses `<sessionsDir>/spill`, while the CLI and TUI use the
  session-file directory when one is configured (a run without a session file
  keeps the historical clipping). MCP results are handed to the spill layer
  unbounded when spill is on and keep the existing 20 KiB clip when it is not.
  Storage failure is fail-soft: the result falls back to the existing
  `...[truncated N chars]...` marker and the run records one warning. Spill
  files persist until the operator deletes them or enables the opt-in
  retention above; no new runtime dependency.
- **Wave 26: browser coverage for the wave-25 web surfaces, TUI clipboard and
  attention, an external editor, the undo lifecycle, fork-from-here, session
  hardening, a doctor MCP check and per-preset context windows:**
  - **Browser E2E for the wave-25 web surfaces:** two hermetic scenarios close
    the wave-25 coverage gap without a product-source change. `tab-title`
    drives one scripted run through the running marker (`▶`), the real
    approval parking (`!`) and the plain title after completion, then asserts
    the unread/selection rules — a selected session never carries the unread
    count, deleting the open session shows `(1) Two Brothers`, and opening the
    unread session consumes it. The full title matrix (queued, `(failed)`,
    sanitize/cap) is covered by `web/tests/tabTitle.test.ts` (16).
    `settings-advanced` asserts the Settings → Advanced **Auto-compaction**
    card end to end: the four labelled inputs, per-field effective/source
    lines, native `min=0` blocking of a negative value, inline `role="alert"`
    validation (with `aria-invalid` and a footer alert) blocking Save, exactly
    one `PUT /api/settings` for a valid save, persistence in
    `sessions/settings.json`, and survival after reload. Files: `e2e/run.mjs`,
    `e2e/fixtures/scripted-server.mjs` (and its README); no product source
    change.
  - **TUI clipboard and terminal attention:** `Ctrl+X` copies the last
    completed reply as plain text — the newest committed decision, or the
    newest completed outgoing senior reply when there is no decision (junior
    proposals, tool results, notices, streaming drafts and operator text are
    never selected). Native clipboard writers are tried first (PowerShell or
    `clip.exe` on Windows, `pbcopy` on macOS, `wl-copy`/`xclip`/`xsel` on
    Linux/BSD); where there is no OS clipboard to reach (remote/SSH, a
    container, WSL without WSLg) or every native writer fails, the TUI writes
    one OSC 52 sequence, capped at 100 000 base64 characters, and reports the
    route honestly instead of claiming a clipboard write. Each writer has a
    5 s timeout; an empty transcript answers `nothing to copy yet`. `Ctrl+X` is
    a fixed app-scope binding (not one of the three rebindable global chords)
    and appears in the `Ctrl+P` palette, the `?`/`F1` overlay and `tui --help`.
    The terminal driver now sets an OSC 0 title
    (`Two Brothers — <session> · working|approval|done|failed`, plain when
    idle, `Two Brothers` with no session; sanitized, ≤120 chars) on session
    start/switch and run transitions, restores `Two Brothers` on exit when it
    changed the title, and emits exactly one OSC 9/BEL notification per parked
    approval id (never on a normal turn end or a cancelled run; tmux gets a DCS
    passthrough). Non-TTY and `TERM=dumb` sessions write nothing. Files:
    `src/tui/clipboard.ts`, `src/tui/copytext.ts`, `src/tui/attention.ts` (new),
    `src/tui/terminal.ts`, `src/tui/app.ts`, `src/tui/keymap.ts`; tests
    `tests/tuicopy.test.ts` (18), `tests/tuiattention.test.ts` (11) and the
    assembled-app cases in `tests/tuiintegration.test.ts`.
  - **TUI external editor:** `Ctrl+G` opens the composer draft in
    `$VISUAL`/`$EDITOR` (Windows falls back to the system `notepad.exe` only
    when neither is set; POSIX with neither refuses honestly). The executable
    resolves through `PATH`/`PATHEXT` to an absolute path, a hit inside the
    workspace is refused (binary planting), arguments are tokenized without a
    shell, and Windows `.cmd`/`.bat` shims use an absolute `cmd.exe /d /s /c`
    wrapper. A mode-0600 temp file is spawned asynchronously with inherited
    stdio; a nonzero exit, signal, spawn error or oversized draft leaves the
    draft untouched, and the temp directory is always removed. On success the
    saved text is read back at most 256 KiB, one BOM is stripped, CRLF is
    normalized to LF and one final newline is dropped. `Ctrl+G` is idle-only
    (it refuses during a turn/compaction or while an overlay/find/approval owns
    the keyboard); the terminal driver gains idempotent `suspend()`/`resume()`
    so a failed editor never leaves the screen broken, and default frames stay
    byte-identical when the feature is unused. Files:
    `src/tui/externaleditor.ts` (new), `src/tui/terminal.ts`, `src/tui/app.ts`,
    `src/tui/keymap.ts`; tests `tests/tuiexternaleditor.test.ts` (20), plus
    `tests/tuiintegration.test.ts` and `tests/tuikeymap.test.ts` cases.
  - **Undo lifecycle:** the run-scoped workspace undo store under
    `<sessions>/undo` is now bounded. When a capture closes, the newest 20
    records per session are kept and records older than 30 days are pruned
    (age pruning can be disabled; the count cap still applies), and blobs no
    surviving record references are deleted in the same pass — a deduped blob
    survives while any record needs it, and a corrupt/unreadable record refuses
    the whole blob pass rather than guessing. A prune/GC failure is one bounded
    diagnostic and never breaks a run or an apply; pruning never touches
    workspace files, it only makes an old run stop being undoable. Active runs
    are never pruned. On apply, a restored POSIX file regains the permission
    bits recorded at capture time, and ownership is restored only where the
    process may set it (best effort, disclosed per file; it never turns a byte
    restore into a failed apply). A delete records the live file's mode at the
    mutation seam, so a delete-first run restores bytes and permission bits.
    The CLI gains `sessions undo <name> [--run <id>] [--apply | --discard] [--json]`
    — preview by default against the session's linked workspace, the line-mode
    counterpart of the `GET`/`POST`/`DELETE .../undo/{run_id}` routes — and
    `DELETE` now returns additive `blobs_removed?`/`gc_diagnostics?`. Files:
    `src/workspacehistory.ts`, `src/server.ts`, `src/cli.ts`, `src/clihelp.ts`;
    tests `tests/workspaceundo.test.ts` (42), `tests/serverundo.test.ts` (9),
    `tests/sessionscommands.test.ts` (18) and `tests/cliergonomics.test.ts`
    additions. Record format version stays 1; all new fields are additive.
  - **Web Fork from here…:** an operator message bubble exposes a compact
    `fork` button whose accessible name is **Fork from here…** (the full label
    and reason are announced while disabled). It calls the existing
    `POST /api/sessions/{name}/fork` with that bubble's `{seq}` — so the new
    session is the conversation up to and including that message — and opens
    the new fork; the source JSONL and sidecar stay byte-identical, the fork
    keeps its `parent` lineage link and `<source title> (fork)` title, and the
    action is unavailable while a run is active for the session. Failure
    (404/409/422/other) stays inline in the confirmation with no local state
    change or partial refresh. Files: `web/src/sessionFork.ts`,
    `web/src/components/ChatView.vue`, `web/src/App.vue`; tests
    `web/tests/sessionFork.test.ts` (9).
  - **Session-recovery hardening:** the torn-tail repair is now a full
    compare-and-swap. `SessionStore.scan()` captures `{size, mtimeMs, ino}`
    immediately before reading, and `rewritePrefixAtomically` re-stats and
    compares all three fields immediately before the atomic rename; any
    mismatch (or a missing re-stat/signature) removes the temp file and throws
    a `SessionError` with the additive `retryable: true`, leaving every
    original byte — including a concurrent appender's — intact. The documented
    single-writer assumption is unchanged, and the test-only `beforeRename`
    seam was added. Forking a crash-torn source now mirrors the reader: an
    unterminated final fragment that fails JSON parsing is dropped, so the fork
    copies only the complete-line prefix byte-exactly with dense `seq`;
    newline-terminated corruption, interior corruption and parseable
    non-objects still fail `source-unreadable` (422). Files:
    `src/session.ts`, `src/sessionfork.ts`; tests `tests/session.test.ts` (14),
    `tests/sessionfork.test.ts` (23) and `tests/sessionapi.test.ts` (11).
  - **Doctor MCP configuration check:** `doctor` gains one deterministic,
    read-only `mcp-config` row after the TUI checks. It resolves
    `TWO_BROTHERS_MCP_CONFIG` against the working directory; unset/blank is a
    skip (`TWO_BROTHERS_MCP_CONFIG not set`, not a failure), a missing/unreadable/invalid-JSON/
    wrong-shape file is a `warn` with one bounded reason, and a valid file
    passes with `N servers: …` (names sorted, at most eight listed). It never
    starts a server, never makes a network call and never prints a spec value
    (command, args, URL, env or header value). Files: `src/doctor.ts`,
    `src/clihelp.ts`; tests `tests/doctor.test.ts` (45).
  - **MCP env wiring:** `TWO_BROTHERS_MCP_CONFIG` is now actually honored by
    `run`, `chat`, `tui`, `serve` and `--dry-run` through one helper — a
    non-blank `--mcp-config` wins, a blank flag falls back to the env, and
    blank on both means "not configured". This closes the pre-existing
    docs/CLI drift the doctor check exposed. File: `src/cli.ts`; tests
    `tests/cliergonomics.test.ts` (48).
  - **Per-preset context windows:** provider presets gain the additive
    `context_window?: number` (tokens; a positive safe integer, `0`/absent =
    unknown). Seeds omit it; stored overrides survive unrelated saves and
    corrupt values fail soft; `GET /api/providers` exposes it only when
    positive (old rows stay byte-compatible), and `PUT`/`POST` validate it
    strictly (an explicit `0` clears; absent/null on an update keeps the stored
    value; negative/float/string/boolean/unsafe is a 400). Endpoint resolution carries the window from the role's named preset,
    and compaction adds it as the last fallback after an explicit
    `ServerOptions.compaction`, the run-level `--context-window`/
    `TWO_BROTHERS_CONTEXT_WINDOW` and the persisted
    `compaction.context_window` in `serve` runs (CLI `run`/`chat`/`tui` use
    their configured budgets only): when both roles resolve to a window the
    **smaller** one applies (a summary sized for the larger model must not
    overflow the smaller one), and the settings view reports the honest
    `preset` source. Settings → Providers gains a labelled **Context window
    (tokens)** input (0 = unknown) with the same strict validation and a
    preset-aware explanation. Provider wire requests are unchanged. Files:
    `src/presets.ts`, `src/settings_store.ts`, `src/config.ts`,
    `src/runtime.ts`, `src/server.ts`, `web/src/types.ts`,
    `web/src/providerSettings.ts`, `web/src/api.ts`,
    `web/src/compactionSettings.ts`,
    `web/src/components/settings/ProvidersSection.vue`; tests
    `tests/presets.test.ts`, `tests/settings.test.ts`, `tests/server.test.ts`,
    `tests/serverbase.test.ts` and the web provider/compaction suites.

  Package suite `1 912 tests` (1 906 pass and 6 platform skips on Windows; the
  WSL Linux pass is 1 911 pass with 1 skip); web suite `459/459`; the
  browser-E2E matrix is `21` offline scenario blocks (22 PASS lines — the
  `chat/resume` block reports chat and resume separately) plus the opt-in
  `real` skip (`22 PASS, 0 FAIL, 1 SKIP`). No protocol or session-format
  change (all record/API additions are optional), and no new runtime
  dependency.

- **Wave 25: crash-torn session resume, TUI steering, persisted compaction
  settings, cooperative CLI cancellation and a live tab title:**
  - **Crash-torn session resume:** a session whose final JSONL line was
    half-written when the process died no longer fails as a whole. A read
    ignores only that torn trailing fragment in memory; `--resume` repairs the
    file atomically (temp file + rename) before the first append — truncating
    to the last complete line, or adding the one missing newline after a valid
    final envelope — so the next envelope continues the dense `seq` with no
    duplicate and no lost record. Non-trailing corruption is still a typed
    `SessionError`, and destructive rewind stays strict; read-only listing,
    search and export never rewrite the file, and the search document carries
    additive `recovered`/`dropped_bytes`. CLI/TUI resume prints one bounded
    warning (`recovered session …: dropped a torn final line N (B bytes) and
    truncated to the last complete envelope`). Files: `src/session.ts`,
    `src/sessionsearch.ts`, `src/server.ts`; tests `tests/session.test.ts`
    (12), `tests/sessionsearch.test.ts` (36) and `tests/sessionapi.test.ts`
    (10).
  - **TUI steering:** while a turn runs, `Ctrl+N` queues the composer text for
    that turn and applies it at the run's next step — it never starts or
    queues a task. The queue uses the runtime's bounds: at most 8 pending
    texts of at most 4 000 characters each (trimmed; a blank/oversized text
    and a full queue are refused with an honest notice, never silently
    truncated), the draft clears only on acceptance, and the notices
    distinguish a queued steer (with the pending count) from still-pending
    leftovers after the turn ends (an applied steer appears in the transcript). `Enter` while a turn runs keeps its
    refusal and names `Ctrl+N`. The action is a registry command, so `Ctrl+P`,
    `?` and `tui --help` list it; a terminal that keeps `Ctrl+S` for XOFF can
    use the palette instead. Files: `src/tui/steering.ts` (new),
    `src/tui/app.ts`, `src/tui/keymap.ts`; tests
    `tests/tuisteering.test.ts` (8), a `tests/tuikeymap.test.ts` case and the
    assembled-app case in `tests/tuiintegration.test.ts`.
  - **Persisted compaction settings:** the top-level `compaction` section of
    `sessions/settings.json` now carries `threshold_chars`,
    `threshold_tokens`, `keep_recent_chars` and `context_window`; `GET
    /api/settings` returns it additively as per-field `{persisted, effective,
    source}` plus `force`/`pinned`, and `PUT` accepts it (0 = off for a
    threshold, 0 = unknown for the context window; strict integer validation,
    400 before any mutation, 500 on a failed atomic write). Precedence is an
    explicit `ServerOptions.compaction` > an explicitly-set non-zero CLI/env
    field (`Config.compactionExplicit` provenance, so the 40 000 keep-recent
    default never shadows a saved value) > the persisted section > absent.
    The web Settings → Advanced **Auto-compaction** card edits the same
    values and shows a pinned field honestly; an older backend renders an
    unsupported state and sends nothing. Files: `src/settings_store.ts`,
    `src/server.ts`, `src/config.ts`, `src/index.ts`,
    `web/src/compactionSettings.ts` (new), the Advanced card,
    `web/src/api.ts`, `web/src/types.ts`; tests `tests/settings.test.ts` (42),
    `tests/serverbase.test.ts` (15) and
    `web/tests/compactionSettings.test.ts` (12).
  - **Cooperative CLI cancellation:** `SIGINT`/`SIGTERM` during a `run`/`chat`
    turn abort the in-flight provider call and shell process tree, wait a
    bounded cleanup budget (`TURN_CANCEL_BUDGET_MS = SHELL_DRAIN_BUDGET_MS +
    1 000`), then exit; a second signal force-exits. `SIGINT` exits `130`,
    `SIGTERM` `143`, and on POSIX `SIGHUP` follows the same path and exits
    `129`; `serve` joins its graceful shutdown on `SIGHUP` as well as
    `SIGINT`/`SIGTERM`. An idle `chat` REPL keeps its prior Ctrl+C behavior.
    Notices stay on stderr, so `--json`/`--json-events`/`--stream`/`--mode
    print` stdout remains clean. Files: `src/turnsignal.ts` (new),
    `src/cli.ts`, `src/shell.ts`; tests `tests/cliwiring.test.ts` (+8) and
    `tests/serveshutdown.test.ts`.
  - **Web tab title:** `document.title` mirrors the selected session and its
    run state — `▶ <session> — Two Brothers` while running/queued,
    `! <session> — Two Brothers` while waiting on an approval,
    `<session> (failed) — Two Brothers` for a failed run, `(N) Two Brothers`
    when finished runs are unread and no session is selected, and plain
    `Two Brothers` otherwise. The title is sanitized (control/bidi characters
    stripped, whitespace collapsed) and capped at 120 characters; the selected
    session's unread state is never double-counted and the product name is
    restored on unmount. Files: `web/src/tabTitle.ts` (new),
    `web/src/App.vue`; tests `web/tests/tabTitle.test.ts` (16).

  Package suite **1 811 tests (1 809 pass, 2 environment skips)**; web suite
  **451/451**; the
  browser-E2E matrix is **20 offline scenarios plus the opt-in `real` skip**.
  No protocol/session-format change; no new runtime dependency.

- **Wave 24: serve compaction parity, doctor TUI checks, cache-aware cost
  accounting, web transcript paging and run cost, TUI session picker, CLI
  work-mode warning, and bounded shell output with reliable process-tree kill:**
  - **Serve compaction configuration parity:** `createServer` resolves
    compaction settings from config (`compactionSettingsFromConfig`) when
    `ServerOptions.compaction` is not supplied, so `serve` runs honor the same
    `compact`, `compactThreshold`, `compactKeepRecent`,
    `compactThresholdTokens` and `contextWindow` settings as CLI runs.
  - **Doctor TUI-file checks:** `doctor` adds `tui-keys` and `tui-history`
    checks in deterministic order (with injectable `env`/`home`). `tui-keys`
    reports the effective path (`TWO_BROTHERS_TUI_KEYS_FILE` or
    `~/.two-brothers/tui-keys.json`); `tui-history` reports
    `TWO_BROTHERS_TUI_HISTORY_FILE` or `~/.two-brothers/tui-history.json`, and a
    missing history file passes because the TUI creates it on the first
    submit. API keys are never rendered.
  - **Cache-aware cost and cache-write accounting:** `estimateCost` treats
    prompt-cache writes separately from cache reads (`cache_write_tokens`;
    Anthropic `cache_creation_input_tokens` maps to `cache_write_tokens`;
    OpenAI-compatible and Gemini report zero). Cache reads price at
    `cachedInputPer1M` (falling back to the full input rate) and cache writes
    at `cacheWritePer1M` (falling back to the full input rate). An unknown
    model returns `null`, so the UI omits the estimate instead of showing a
    made-up value.
  - **Web transcript paging and run-cost estimate:** the conversation view
    windows large transcripts (`TRANSCRIPT_PAGE_SIZE` 200,
    `TRANSCRIPT_CHUNK_SIZE` 100) and prepends earlier messages with **Show
    earlier**; in-transcript find searches only the messages currently loaded
    (messages inside a collapsed group are searched once the group is
    expanded). The usage footer can show a run-cost estimate
    (`~$X.XXXX est.`) only for a finite, non-negative USD total with a
    non-empty model; a `null`, absent or malformed cost omits the segment.
  - **TUI session picker:** the `/sessions` resume picker shows a readable
    title instead of the raw file stem — the metadata sidecar title, else the
    first operator message read from a bounded JSONL prefix (64 KiB, 20
    events), else the stem — plus a short age (`2h ago`) with `(unknown time)`
    when the stat failed. The raw file name stays searchable.
  - **CLI work-mode no-tools warning:** `run`/`chat` in `work` mode with no
    tools bound prints one `[warn]` line to stderr before the run starts
    (stdout and exit codes unchanged). The warning states that CLI runs are
    not workspace-bound, so the junior cannot read, edit or run commands and
    deliverables cannot be verified.
  - **Bounded shell output and reliable process-tree kill:** `run_shell`
    captures output as a bounded head+tail stream (UTF-8 safe across chunks)
    with O(cap) memory and reports truncation with a marker. On Windows,
    timeout or cancellation kills the full process tree via the absolute
    `%SystemRoot%\System32\taskkill.exe` with a bounded wait
    (`TASKKILL_TIMEOUT_MS` 5000 ms) and a `child.kill()` fallback, so detached
    descendants do not outlive the run.
  - **TUI shutdown waits for shell cleanup; plugin shells are cancellable:**
    quitting or cancelling a TUI turn now waits for the turn to unwind
    `run_shell`'s kill/drain, bounded by the shared `SHELL_DRAIN_BUDGET_MS`
    (7 s) plus a small margin, with a live `stopping…` status; the terminal is
    still restored when the budget expires, so exit never hangs and a turn-free
    exit stays immediate. Plugin tool handlers now receive the run's
    `AbortSignal`, and `ctx.workspace_shell(command, timeout?, signal?)`
    forwards it to the existing cancellable shell path (one-argument handlers
    keep working). Windows-verified abort/drain propagation only; a detached
    POSIX process group still needs POSIX hardware validation.
  - **Browser coverage for the cooperation surfaces:** one hermetic
    `cooperation-surfaces` scenario joins the browser matrix. It previews and
    applies the run-scoped file undo (the run-created marker is gone), forks a
    two-turn session while the source JSONL stays byte-identical, rewinds the
    fork's second turn (UI and file), and exercises both a rejected steer
    (draft kept, honest error) and an accepted steer (draft cleared, queued
    copy). The scripted fixture gained a marker-writing run and a slow steering
    run; the scenario opens the row menu through the keyboard path because the
    full-width select button wins the pointer hit-test in headless Edge.

  Package suite **1 776 tests (1 774 pass, 2 environment skips)**; web suite
  **423/423**; the browser matrix is now **20 offline scenarios** (20 PASS +
  the opt-in `real` skip). No protocol/session-format change; no new runtime
  dependency.

- **Mid-run operator steering (wave 23):** the operator can steer a
  cooperation cycle that is already working instead of only queueing the next
  task. A steer is protocol-compatible by construction: it is appended to the
  shared context as an ordinary `message` envelope from `user` to `senior`
  (payload `{text}`, dense `seq`, session JSONL included) whose payload text
  starts with the documented marker `[[OPERATOR STEER]] `, so the model can
  tell it from the task and no protocol kind, field or session record changes.
  `HarnessOptions.steering` is a return-and-clear drain callback read once per
  state-machine node boundary (after `maybeCompact`, so a summary produced by
  that boundary cannot fold the steer away) and once per tool-loop iteration;
  in a tool loop the opening system+user pair is re-rendered from the shared
  context so the next request carries the steer inside the canonical
  transcript (never a second consecutive user turn, which Anthropic/Google
  reject; hermetic wire tests cover both). The runtime keeps a bounded
  in-memory pending queue per run (8 texts of at most 4 000 characters, each
  trimmed) and applies at most 16 steer envelopes per run; reaching that
  run-lifetime cap emits one additive `steering_dropped` runtime event
  (`{dropped, applied, limit}`) and the run record aggregates it as
  `steering_dropped`, so a text accepted with a `200` is never dropped
  silently (the record also reports `steering_pending`). A throwing/malformed
  drain callback is fail-soft (one warning, the run continues) and nothing is
  appended after a stop. `POST /api/runs/{run_id}/steer` accepts `{text}` for
  a `running` run or one parked on an approval (`waiting`) and answers
  `200 {run_id, status, pending}`; `400` for an empty/oversized text (or a
  non-string `text`), `404` for an unknown run, and `409` for a queued/terminal
  run (the detail names the real status) or a full pending queue — it never
  fakes an SSE event on acceptance. In the web composer an explicit
  **Steer run** action (and `Alt+Enter`) appears only while the followed run
  is steerable; `Enter`/Send keep queueing byte-identically, the draft clears
  only after a `200`, and the confirmation says "Steer queued — it is applied
  at the run's next step" (naming the pending count when above one). Files:
  `src/harness.ts`, `src/runtime.ts`, `src/server.ts`, `src/runevents.ts`,
  `src/index.ts`, `web/src/steering.ts`, `web/src/api.ts`,
  `web/src/types.ts`, `web/src/App.vue`, `web/src/components/Composer.vue`,
  `web/src/shortcuts.ts`; tests `tests/steering.test.ts` (+20 package) and
  `web/tests/steering.test.ts` (+6 web). No protocol/session-format change, no
  new runtime dependency, `NOTICE` unchanged. Idea from pi's
  `steer`/`followUp` queues (design only; see `docs/attribution.md`).
  Remaining: TUI steering, a browser E2E scenario, real-provider validation.
- **Session fork + self-contained HTML export (wave 23):** a persisted session
  can be branched by copy: `POST /api/sessions/{name}/fork` (body
  `{seq?: integer, name?: string}`) and
  `sessions fork <name> [--at <seq>] [--name <new>]` copy the first N
  envelopes (default: the whole session) byte-for-byte into a NEW session
  file, so the copied prefix keeps its exact envelope bytes and dense `seq`
  numbering and `--resume` keeps working; the source file and sidecar are
  never modified. The new session gets `<source title> (fork)` (bounded) and a
  local-only additive `.meta.json` lineage link `parent: {name, seq}` (never a
  protocol record); without `--name` the smallest free `<source>-fork-<k>` is
  used and an existing session is never overwritten, and a fork deliberately
  does not inherit the source's `workspace_id` or copy the runtime-event
  sidecar (a branch starts with a clean tool/approval trail). Errors are
  typed: 400 invalid seq/name, 404 unknown source, 409 name taken or a live
  run/manual compaction on the session, 422 corrupt source, 500 unwritable
  sessions directory (a partial file is rolled back). The export route and CLI
  gain a third format: `GET /api/sessions/{name}/export?format=html` and
  `sessions export <name> --format html` render ONE self-contained HTML
  document — inlined stylesheet, no scripts/links/external URLs, escaped
  title/metadata and payloads (hostile markup stays literal text, ANSI/C0/C1
  bytes stripped via the display sanitizer), one section per envelope with
  `seq`/`from`/`to`/`kind` labels, an optional timestamp and the payload in a
  `<pre>`. Caps are honest: the same 20 000-character per-payload bound as
  Markdown plus a 2 000 000-character whole-document cap applied at envelope
  boundaries, with a visible `showing N of M envelopes` note when envelopes
  are omitted (JSON stays the complete form); markdown and JSON output stay
  byte-identical, and the download filename helper adds `.html`. Files:
  `src/sessionfork.ts` (new), `src/sessionsearch.ts`
  (`sessionToHtmlString`), `src/metadata.ts` (`deriveForkTitle`,
  `SessionParentLink`), `src/server.ts`, `src/cli.ts`, `src/clihelp.ts`;
  tests `tests/sessionfork.test.ts` (20) plus the HTML export cases in
  `tests/sessionsearch.test.ts` (35). No protocol/session-format change, no new
  runtime dependency, `NOTICE` unchanged (the renderer is hand-rolled; no
  third-party template/library copied). The web session row menu ships
  `Fork session…` and `Export as HTML` (the original is untouched and forking
  is unavailable while a run is active for the session). Remaining: TUI
  surfaces. Idea from pi's branched sessions/export-html
  and kimi's `/fork` UX (design only; see `docs/attribution.md`).
- **Session rewind (wave 23):** `POST /api/sessions/{name}/rewind`
  (`{turns}`, strict integer 1–100) and `sessions rewind <name> --turns <n>`
  drop the last N operator turns — each operator task plus every envelope the
  brothers produced for it — from a persisted session, so a better task can
  be retyped without a growing context or a new session file. The kept prefix
  is written back atomically (`SessionStore.rewrite`, temp file + rename) with
  its dense `seq` intact, so `--resume` keeps working; metadata is untouched.
  Harness-generated context is never counted as a turn (compaction summaries,
  structured-payload repair requests, mid-run operator steers, and
  `<skill-loaded>`/`<file>` attachment blocks), continuation attachment blocks
  immediately in front of the earliest removed task are removed with it, and a
  compaction summary is a hard floor: the cut never crosses it and reports an
  honest clamp (`stopped_at_compaction`, `stops_before`, `reason`; a request
  deeper than the session clamps at session start). A cut that removes nothing
  is a 200 with `rewritten: false` and a `reason`, never a fake error. The
  route refuses a session with a live run or a manual compaction (409, the
  same reservation the compact route uses) and takes a size+mtime+inode CAS
  around the read so a concurrently changed file is a 409 instead of a stale
  rewrite; a corrupt file is 422 before any write. **A successful rewrite also
  clears the session's runtime-event sidecar**
  (`sessions/runtime/<name>.jsonl.events.jsonl`): tool and approval history
  for the removed runs is gone while the kept transcript remains, and the
  response/CLI report `runtime_events_cleared` (a clear failure is disclosed
  as `runtime_events_clear_error` instead of pretending success). Files:
  `src/sessionrewind.ts` (new), `src/server.ts`, `src/cli.ts`,
  `src/clihelp.ts`; tests `tests/sessionrewind.test.ts` (19). No
  protocol/session-format change, no new runtime dependency, `NOTICE`
  unchanged. The web transcript offers **Rewind** on operator messages (a
  destructive confirmation, blocked while a run is active/compacting and at a
  compaction floor). Remaining: a TUI rewind surface. Design from kimi
  conversation undo and opencode session revert (no code copied; see
  `docs/attribution.md`).
- **Run-scoped workspace edit undo (wave 23):** after a workspace-bound
  `serve` run, the operator can revert exactly the files that run mutated
  through the workspace tools
  (`workspace_write_file`/`workspace_edit_file`/`workspace_delete_file`) —
  shell commands, external edits and untracked files are never touched. Each
  such run
  captures the exact pre/post bytes under `<sessions>/undo` (a session side
  artifact, never a protocol envelope or session-JSONL record; content-addressed
  blobs are shared across runs, one entry per file records the net effect), with
  honest bounds (2 MiB per side, 64 entries per run, 8 MiB of new blob bytes per
  run; capture limits, budget skips and duplicate entries become `skipped`
  entries, never silent drops). Capture is fail-soft: a recorder error is one
  diagnostic and the tool call/run still succeeds, the capture closes in the
  run's `finally`, and a capture that cannot start leaves the run unchanged.
  Three restart-resilient routes operate over the live workspace:
  `GET /api/sessions/{name}/undo/{run_id}` previews every recorded file against
  the LIVE workspace (`applicable`, `created`, `deleted`, `changed-since`,
  `skipped`, `missing` plus counts, `workspace_root`, `created_at`),
  `POST` the same path applies the reversible entries — re-classifying each file
  immediately before touching it, so a file changed after the preview is
  refused rather than overwritten — and returns per-file
  `applied`/`refused`/`failed` rows plus counts, and `DELETE` discards the
  record (content-addressed blobs stay for sharing; garbage collection is a
  later phase). Errors are honest: 404 unknown session/record, 409 while a run
  for that id is still active in memory or the record itself is unusable
  (corrupt, oversized, unsupported version, or its recorded workspace is no
  longer registered — the record is matched to a registered workspace by
  canonical path on every request), 422 unexpected store IO. Files:
  `src/workspacehistory.ts` (new), `src/workspace.ts` (the additive
  `WorkspaceOptions.mutationRecorder` capture seam), `src/server.ts`,
  `src/index.ts`, `web/src/runUndo.ts` (new), `web/src/api.ts`,
  `web/src/App.vue`, `web/src/types.ts`,
  `web/src/components/RunUndoDialog.vue` (new); tests
  `tests/workspaceundo.test.ts` (28), `tests/serverundo.test.ts` (8) and
  `web/tests/runUndo.test.ts` (12). The web workspace shows an **Undo file
  changes…** bar for the newest completed run of the selected session (only
  while no run is live and no compaction is in flight; a 404 hides the action
  with one honest notice instead of a dead control), and the dialog lists every
  file's preview status and the applied/refused/failed outcome. No CLI or TUI
  undo surface yet (those runs do not capture), and restored files get default
  filesystem mode/ownership (mode is not captured or restored). Design from
  opencode's content-addressed snapshot + revert model (no code copied; see
  `docs/attribution.md`).
- **Anthropic prompt caching + honest cache accounting (wave 23):** every
  Anthropic Messages request now carries up to three
  `cache_control: {type: "ephemeral"}` breakpoints — the merged system prompt
  (as one text block), the last tool definition, and the last content block of
  the newest conversation turn — so the repeated prefix of a cooperation cycle
  (system + tool schemas + growing transcript) is served from Anthropic's
  5-minute prompt cache on the 2nd..Nth provider call: multi-call runs
  (`run`/`serve`) get lower latency and lower input cost, while a single-call
  run pays the 1.25× cache-write premium on the marked prefix (prompts below
  the model's cache minimum are accepted with the markers ignored). Caching is
  unconditional — there is no new flag, setting or protocol field — and the
  OpenAI-compatible/Google request bodies stay byte-identical
  (`cache_control` never appears there). `cache_read_input_tokens` was already
  mapped to `cached_tokens`; it is now actually populated by real Anthropic
  traffic, so the existing `cache N%` usage/footer segment becomes meaningful
  for Anthropic (cache writes are not counted as hits; an absent report maps
  to 0 — no invented hits). Files: `src/provider.ts` (the breakpoint constant
  and the newest-turn/tool/system placement); tests
  `tests/anthropiccache.test.ts` (new, 9 tests: exact marker placement, plain
  vs tool-loop, marker movement, no empty system block, streaming parity,
  cached-read accounting, OpenAI/Google byte identity), with the intentional
  Anthropic wire change pinned in `tests/adapters.test.ts` and
  `tests/thinkingpassback.test.ts`. No real-model cache-hit evidence recorded
  yet; cache retention (`ttl`), a per-run opt-out and the cost-table
  cached-input discount are follow-ups.
- **TUI keys-file auto-reload, opt-in** (wave 23): `tui --keys-watch` (or the
  pinned `TWO_BROTHERS_TUI_KEYS_WATCH=1` boolean env; both captured at
  startup, never persisted) keeps polling the startup-captured keys file and
  applies valid edits without a restart. The new
  `src/tui/keyoverrides.ts::watchTuiKeysFile` uses `node:fs.watchFile`
  (500 ms stat-poll interval — portable on Windows; notices an editor's
  save-by-rename and the creation of an absent file), debounces/coalesces each
  detected change (200 ms) and reloads through the same validated
  `reloadTuiCommands` path as `/keys reload`, so both surfaces share one
  last-good-table rule and one bounded notice: a valid edit live-swaps the
  active command table (matching, palette/help listings, status hints) and
  posts one bounded info notice naming the new chords; an invalid/unreadable
  file keeps the last good table with one bounded warning per detected change
  (no repeat spam while the file stays unchanged); an absent file keeps the
  current chords with an informational notice, and one created later loads on
  the next detected change. `/keys show` reports the honest watch state
  (`on` / `off` / `unavailable` — an embedded session with no captured source
  reports `unavailable`) next to the effective chords, the captured
  path/origin and the last load state, and never claims overrides that are not
  active. The watcher is stopped and unwatched on every TUI exit path (the
  `finally`, so no leaked timers or polls), and a session without the flag/env
  keeps byte-identical default startup behavior and frames. `src/cli.ts`
  resolves the opt-in (`tuiKeysWatchForCli`) and threads it through
  `TuiAppOptions.keysWatch`; `src/clihelp.ts` catalogues the flag/env so the
  docs↔CLI drift guard stays green. Tests: `tests/tuikeys.test.ts` 29 → 40
  (flag/env catalogue + resolution, watch defaults and honest copy, the full
  6/6 `/keys show` load-state/override matrix, the watch-state line, and
  valid/invalid/absent/stop/debounce/uninstallable watcher cases) and
  `tests/tuiintegration.test.ts` 23 → 25 (assembled-app last-good auto-reload;
  an embedded session reporting `unavailable`), with the wave-22 review's
  post-reload status-hint/footer assertions. Package suite: 1 572 tests
  (1 570 pass, 2 environment skips). No new runtime dependencies; no protocol
  or default-behavior change.
- **Role fill/text token split (web)** (wave 23): the web token layer gains
  three decorative fill companions — `--senior-fill`, `--junior-fill`,
  `--operator-fill` (token inventory 94 → 97) — so the accessible role
  palettes can tune role text for WCAG AA without leaving white initials on a
  light decorative fill. The role text tokens keep their meaning (provider
  role labels and other identity text keep `--senior`/`--junior`/
  `--operator`; the confidence bar deliberately keeps `--junior`), while
  avatars, role dots and `.dot-*` backgrounds paint the fill tokens
  (`web/src/style.css`, `web/src/components/settings/RoleEditor.vue`). Every
  palette block defines the fills with light/dark parity: the default palette's
  fills equal its role tokens, so the default look is byte-identical; the
  accessible contrast/neutral palettes get dedicated fills (the light palettes
  reuse values that already clear the floor, the dark contrast fills are
  `#3b64c9`/`#1a7a66`/`#666e7c` and the dark neutral fills
  `#575e6a`/`#616874`/`#6b727e`) so white initials/glyphs on every fill clear
  WCAG AA 4.5:1 in both schemes. `web/tests/tokens.test.ts` 15 → 16 tests:
  the palette declaration set now covers the three fill companions, their
  light/dark parity and distinctness, the default palette's fill equality with
  the role tokens, and the computed white-on-fill AA floors with the pair and
  ratio in every failure message. The hermetic `appearance-roles` browser
  scenario additionally asserts that the rendered role dots follow the fill
  tokens in light and dark. Web suite 356/356 and `npm run build` green. Files:
  `web/src/tokens.css`, `web/src/style.css`,
  `web/src/components/settings/RoleEditor.vue`, `web/tests/tokens.test.ts`,
  `e2e/run.mjs`.
- **TUI `/keys` command (show + live reload)** (wave 22): the TUI gains a
  built-in, chordless `keys` command (Settings group, `/keys [show|reload]`)
  so the file-configured global chords can be inspected and reloaded without a
  restart. `/keys`/`/keys show` posts bounded info notices with the three
  effective global chords (`palette … · help … · stash …`), the captured
  keys-file path and origin (flag / env / default), the honest load state
  (`loaded`, `loaded; defaults active (no overrides)`, `absent; defaults
  active`, `invalid; defaults active`, plus the `previous chords kept`
  variants) and one bounded last-diagnostic line — it never claims overrides
  that are not active (embedded callers without a captured source see
  `keys file: none …`). `/keys reload` re-reads the same startup-captured
  path/origin (env/flag changes need a restart), validates with the existing
  fail-soft loader and live-swaps the app's active command table so key
  matching, the palette/help listings, status hints and all footer surfaces
  immediately use the new chords; a failed read/parse/validation keeps the
  last good table and posts one bounded
  `keys reload failed: … — keeping the current chords` warning, while an
  absent file keeps the chords with an informational notice and a file absent
  at startup loads on a later reload. CLI now tracks the keys-file origin and
  state and passes `keysSource`/`keysState`/`keysDiagnostics` into
  `TuiAppOptions`; new additive helpers in `src/tui/keyoverrides.ts`
  (`loadTuiKeyCommands`, `reloadTuiCommands`, `describeTuiKeys`,
  `globalKeySummary`). Registry entry appears exactly once in the palette,
  `?` overlay and `tui --help`/`help tui`. Tests: `tests/tuikeys.test.ts` +3
  (registry/discoverability/non-rebindability, status wording/overclaim
  rules, reload success/failure/absence/last-good) and
  `tests/tuiintegration.test.ts` +1 (on-disk edit + `/keys reload`; corrupt
  file keeps the previous table); all 21 `tui*.test.ts` suites stay green and
  no existing listing/byte-stability assertions needed changes.
- **Role-colour palettes (web)** (wave 21): Settings → Appearance gains a
  native **Role colours** radio group — Default (the previous blue/teal/grey
  identity colours), **High contrast** (WCAG-AA-tuned role-text colours in
  light and dark) and **Neutral** (muted labels-only greys) — for the
  Senior/Junior/Operator identity colours, independent of the accent theme
  and persisted per device in the versioned `uiPrefs` blob (old/unknown values
  read as Default). Applied as `data-roles="contrast|neutral"` on the root;
  the token blocks override only `--senior`/`--junior`/`--operator` in the
  light and both dark scheme blocks (the token inventory stays 94). The token
  suite pins the variant sets, light/dark parity and computed WCAG-AA
  role-text floors across the documented surfaces (panel/canvas/hover and
  every accent theme's soft/selected tints; worst ratios ≥4.85 light and
  ≥5.11 dark for the accessible palettes), and a new hermetic
  `appearance-roles` browser scenario covers keyboard-only High contrast,
  light/dark computed role tokens and rendered role dots, reload persistence,
  Neutral and the Default restore. The historic Default palette is unchanged
  and deliberately not AA on every documented surface in either scheme (worst
  in dark — the reason the two accessible palettes exist); role avatar/dot
  fills remain decorative (in the dark accessible palettes the aria-hidden
  initials sit white-on-light while the adjacent labels carry identity) and a
  split fill/text token pair is recorded as an optional follow-up. Files:
  `web/src/tokens.css`, `uiPrefs.ts`, `App.vue`, Settings → Appearance;
  tests `web/tests/tokens.test.ts` (15), `uiPrefs.test.ts` (13), browser
  suite 19 scenarios.
- **TUI key rebinding (global slice)** (wave 19): `tui --keys-file <path>` /
  `TWO_BROTHERS_TUI_KEYS_FILE` (pinned, never persisted; default
  `~/.two-brothers/tui-keys.json`, missing = defaults) reads a versioned JSON
  document (`{"version":1,"bindings":{…}}`) that rebinds only the three
  global chords — command palette (`palette`), shortcut reference (`help`) and
  draft stash (`stash`). A new pure `src/tui/keyoverrides.ts` parses the
  chord grammar (`[ctrl+][shift+][alt+]key`, one named terminal key or one
  printable character), validates against the allowlist and the fixed
  registry (unmodified letters/digits, structural keys, `Ctrl+C/Z/Q/S`,
  duplicates and fixed-chord collisions are refused), bounds the file
  (16 KiB) and resolves a fresh command table; invalid/oversized/wrong-version/
  unreadable/unknown/duplicate/conflicting files print one `[tui keys]`
  diagnostic on stderr and keep the defaults (the TUI still starts).
  `TuiAppOptions.commands` threads the resolved table through matching, the
  palette/help listings and handlers, the status hints, composer/welcome/
  status-bar, find bar, mention picker, approval panel, provider connect,
  history search, side panel, input guard, slash resolution and
  `tui --help`; lane hint builders gained optional `commands` parameters
  (defaults keep the previous behavior byte-identical). `clihelp.ts`
  catalogues the flag/env so the docs↔CLI drift guard stays green. Tests:
  `tests/tuikeys.test.ts` (25) plus two injected-override
  `tests/tuiintegration.test.ts` cases (a rebound palette chord opens while
  the default stops working; the help overlay lists the effective chords).
  Files: `src/tui/keyoverrides.ts` (new), `src/tui/app.ts`,
  `src/tui/view/*`, `src/cli.ts`, `src/clihelp.ts`, `tests/run-all.ts`.
  Remaining surfaces (composer/typing keys, Escape/quit layering,
  picker/overlay navigation, approval keys, an in-TUI editor and hot reload)
  stay fixed by design.
- **Configurable web key bindings (first slice)** (wave 16): the three
  modifier-based global chords — command palette (default Ctrl/⌘+K), find in
  the conversation (default Ctrl/⌘+F) and the shortcut reference (default
  Ctrl/⌘+/, with plain `?` kept as a fixed alias) — are rebindable per device
  through Settings → Keyboard. A pure module (`web/src/keybindings.ts`) owns
  the structured binding model (one platform "Mod": Ctrl outside macOS, ⌘ on
  macOS; matching accepts either so one binding travels), validation (Mod plus
  one printable key; duplicate chords, Alt combos, plain keys and documented
  browser-reserved chords refused with inline conflict copy), a versioned,
  bounded, injectable fail-soft store (`two-brothers.keybindings.v1`,
  JSON-duplicate-aware repair back to defaults), event parsing/matching, and
  platform-aware label rendering. One reactive keybindings ref in `App.vue`
  drives the palette/find/help handlers (existing guards preserved), the header
  palette-chip label, `ChatView`'s find handler, the Settings dialog and the
  `/help` overlay, which now renders the current chords and badges only the
  three rebindable entries while noting that every other shortcut is fixed.
  Settings → Keyboard uses native Change/Reset buttons and a window-capture
  keydown handler (announced via `role=status`; conflicts via `role=alert`;
  Escape cancels a capture without closing the dialog; per-row and global
  reset) with semantic tokens only. Tests: `web/tests/keybindings.test.ts`
  (13) + the hermetic browser scenario `keybindings` (offline suite 17→18).
  Files: `web/src/keybindings.ts`, `web/src/components/settings/KeyboardSection.vue`,
  `web/src/App.vue`, `web/src/components/ChatView.vue`,
  `web/src/components/ShortcutHelpDialog.vue`, `web/src/shortcuts.ts`,
  `e2e/run.mjs`. The remaining key-binding surfaces (composer/picker/fixed
  keys, TUI rebinding) stay open in `docs/backlog.md`.
- **Operator-selectable web accent themes** (wave 13): Settings → Appearance
  gains an accessible native radio group for the web app's accent — Blue
  (default, the previous look) plus Violet, Teal and Amber. Each variant
  overrides only the accent/focus/selected semantic tokens
  (`--accent`, `-hover`, `-pressed`, `-soft`, `--focus-ring`,
  `--border-focus`, `--surface-highlight`, plus the new `--accent-text`) in
  the light and both dark scheme blocks with byte-identical dark variants;
  the light/dark parity and per-variant token-set completeness are
  test-enforced, and role identity colours deliberately stay stable. Accent
  text uses a dedicated `--accent-text` token (94-token inventory): in the
  light scheme it equals the accent (no visual change), while the dark
  schemes and variants use lightened values (blue `#6c9bff`, violet
  `#a78bfa`, teal `#5eead4`, amber `#fbbf24`) that clear WCAG AA 4.5:1 on
  the dark surfaces — computed in the token test, which also pins the
  94-token inventory — while fills, borders and focus rings stay on
  `--accent`. The choice persists in the versioned
  `two-brothers.ui-prefs.v1` blob (additive, unknown values normalize to
  Blue) and is applied immediately as `data-accent` on the root; a hermetic
  browser scenario covers keyboard-only selection, the computed `--accent`
  and `--accent-text` in light and dark (including its dark contrast),
  reload persistence and restoring Blue. Files: `web/src/tokens.css`,
  `uiPrefs.ts`, `App.vue`, `SettingsDialog.vue`, Appearance section and the
  12 sheets whose accent text moved to `--accent-text`; tests
  `web/tests/tokens.test.ts` (12), `uiPrefs.test.ts` (9), browser suite
  17 scenarios. Native naive-ui primary controls originally kept the brand
  blue in this slice; wave 14 threads the accent into naive-ui's primary
  theme overrides (see the wave-14 Changed entry).
- **Opt-in serve-level load/soak runner** (wave 12): new
  `packages/harness/e2e/serve-load.ts` (`npm run test:e2e:serve-load`) starts
  the real `serve` backend (hermetic `--mock` self-test or real
  `--base-url`/`--model` with env fallbacks; requires a build, warns before
  falling back to sources), registers a temp workspace, creates one session
  per run (same-session runs serialize by protocol, so `--workers > 1` only
  parallelizes across sessions), submits bounded-concurrency runs through
  `POST /api/runs`, polls `GET /api/runs` and cross-checks the persisted
  runtime sidecars for authoritative `queued → running → completed`
  transitions. It prints per-run PASS/FAIL with queue/run/submit timings and
  an honest summary (observed max in-flight POSTs, peak queued/running,
  persisted-sequence count, terminal states, latency min/median/max, total
  wall), exits 0/1/2, stops the server child on SIGINT/SIGTERM and normal
  exit, removes temp dirs unless `--keep`, forwards the opt-in
  `TWO_BROTHERS_E2E_API_KEY` to the serve child as `TWO_BROTHERS_API_KEY` for
  authenticated endpoints (ambient switches are scrubbed), and is deliberately
  never wired into `npm test`, the smoke gate or CI. Recorded evidence (2026-11-08):
  mock `--runs 3 --workers 1` → 3/3 completed (0.3–2.8 s depending on
  machine load; the persisted sidecar sequence is the queueing evidence, not
  submit latency); owner LM Studio `lfm3-1.7b`, `--runs 2 --workers 1` → 2/2
  completed in 230.8 s (run 2 queued 117.7 s behind run 1). Long soaks remain
  an operator choice; WAN/real-provider fault injection stays manual.
- **Opt-in real-network load runner** (wave 11): new
  `packages/harness/e2e/load.ts` (`npm run test:e2e:load`) drives a bounded
  concurrency pool of real `dist/cli.js run` subprocesses against an
  operator-provided OpenAI-compatible endpoint (`--base-url`/`--model` with
  env fallbacks, `--concurrency` ≤16, `--runs` ≤100, `--mode`, `--timeout`,
  `--retries`, `--task`), printing per-run PASS/FAIL with wall times and an
  honest summary (observed max concurrency, successes/failures + exit codes,
  measured latency min/median/max, total wall). Exit 0/1/2, kills children on
  SIGINT/SIGTERM, sweeps stragglers, prefers the built CLI (warns and falls
  back to sources), and is deliberately never part of `npm test`, the smoke
  gate or CI. Recorded against the owner's LM Studio `lfm3-1.7b` (2026-11-08,
  concurrency 2 / runs 3): 3/3 PASS, 78.7–93.7 s per run, 157.6 s wall. The
  hermetic fault counterpart is `e2e/faults.ts`; a `serve` RunManager soak
  remains manual-only.
- **Anthropic extended thinking + signed passback** (wave 10): new
  `--thinking-budget <n>` / `TWO_BROTHERS_THINKING_BUDGET` (pinned, never
  persisted; min 1024, other providers ignore it) makes Anthropic Messages
  roles request `thinking: {type:"enabled", budget_tokens:n}` on plain,
  streaming and tool-loop calls. When an Anthropic provider's effective
  `--max-tokens` does not exceed the budget, that provider's request cap is
  raised to budget + 1024 with one honest warning per provider instance (an
  explicit `--max-tokens` is otherwise untouched), and
  `temperature` is omitted while thinking is enabled (API incompatibility).
  Signed thinking blocks — streamed (`thinking_delta` + `signature_delta`) or
  non-streamed, `redacted_thinking` payloads included — are captured and
  echoed verbatim as the first content blocks of subsequent tool-loop
  assistant turns, so Anthropic accepts multi-round tool loops; they never
  enter the protocol transcript, session JSONL or other adapters. Unset keeps
  every request byte-identical. Files: `src/provider.ts`, `src/context.ts`
  (internal additive `ChatMessage.thinkingBlocks`), `src/harness.ts`,
  `src/config.ts`, `src/cli.ts`, `src/clihelp.ts`, `src/index.ts`; tests
  `tests/thinkingpassback.test.ts` (13).
- **Drag-and-drop workspace reordering (web)** (wave 9): each sidebar workspace
  group now has a dedicated pointer-only grip handle; dragging a group and
  dropping it on another header shows an honest insert indicator (accent line
  before/after, source dimmed), optimistically reorders the sidebar through the
  existing `PUT /api/workspaces/order` path and reverts with an error toast if
  the backend rejects it. The whole header is not a drag source, the handle is
  out of the tab order with an `aria-describedby` instruction, click/expand and
  session selection are untouched, dragging is disabled while filtering, and
  the menu **Move up / Move down** actions remain the keyboard path (touch
  devices see the menu only). Pure helpers `dropReorderDelta` /
  `dropReorderIds` (`web/src/workspaceOrder.ts`) define the clamped,
  no-op-aware move; the hermetic browser suite gained the `workspace-drag`
  scenario (sidebar order + persisted API order + fallback assertions).
  Files: `web/src/components/SessionGroup.vue`, `Sidebar.vue`,
  `web/src/workspaceOrder.ts`; tests `web/tests/workspaceOrder.test.ts` (21,
  +6) and `e2e/run.mjs`.
- **TUI replay of persisted reasoning** (wave 8): a session that carries
  persisted `reasoning` sidecar events now shows a bounded, dim
  `THINKING (replayed) · <ROLE> · <kind>` section in the TUI transcript on
  load/resume/session switch (sidecar append order = run order): up to four
  wrapped preview rows per record with honest `… +N lines` / `… clipped for
  length` markers, at most 24 records (older ones collapse behind one count
  marker), one record per provider call. It is read-only and fail-soft (no
  sidecar, torn/malformed/oversized rows => no crash, nothing invented), the
  TUI never writes reasoning events, live thinking is unchanged, and frames
  without replay payload are byte-identical (plainTheme/NO_COLOR too). Files:
  `src/tui/reasoningPersist.ts` (new), `src/tui/view/reasoning.ts` (new),
  `src/tui/app.ts`, `src/tui/view/transcript.ts`,
  `src/tui/view/screen.ts`; tests `tests/tuireasoningreplay.test.ts` (14).
- **Persisted reasoning replay** (wave 7): thinking/reasoning deltas are no
  longer live-only. When token streaming is active, the harness buffers the
  sanitized reasoning per provider call and emits one additive
  `{type: "reasoning", role, kind, text, truncated}` runtime event (bound
  `REASONING_EVENT_MAX_CHARS` = 10,000, head+tail with the shared truncation
  marker; ANSI/control bytes stripped); `RunManager`'s existing sidecar
  persister writes it to `sessions/runtime/*.events.jsonl` automatically, so
  no protocol envelope or session-JSONL change is needed. The web replays the
  record after reload as a collapsed-by-default
  **Thinking · replayed · Senior/Junior** disclosure row (plain text, bounded,
  tolerant of malformed/oversized rows; older backends simply have none). The
  record spans one node call seam: an internal overflow-recovery retry merges
  both attempts' deltas into that record, and a failed/cancelled call keeps
  the reasoning it streamed so far.
  Honest limitation: capture is streaming-only (the web always opts in;
  `run`/`chat`/TUI need `--stream-tokens`) because the plain provider contract
  returns no reasoning text, and TUI replay is not implemented (live thinking
  unchanged). Files: `src/harness.ts`, `src/runevents.ts`, `src/index.ts`
  (`ReasoningEvent`, `REASONING_EVENT_MAX_CHARS`); web `src/types.ts`,
  `src/runtime.ts`, `src/components/ChatView.vue`, `src/folding.ts`
  (reasoning rows stay non-foldable). Tests: `tests/thinkingpersist.test.ts`
  (7) + web `tests/timeline.test.ts` (+4).
- **Real-socket fault-injection E2E** (wave 7): new opt-in
  `packages/harness/e2e/faults.ts` (`npm run test:e2e:faults`) starts a
  scripted `node:http` server on a loopback ephemeral port and drives the real
  retry/timeout/overflow machinery over actual TCP/fetch — no fetch stubs and
  no external network. Seven deterministic scenarios assert attempt counts and
  classification: 429 + `Retry-After` then success; transient 500/503 then
  success; a 150 ms per-attempt timeout then success with the documented
  warning; context-overflow fail-fast (one attempt); a genuine compact-and-
  retry recovery over a seeded ~92 KB session (cycle completes, one summary,
  JSONL restores with dense seq); an always-overflow server bounded to 3
  requests then the documented error; and fatal quota/billing
  (`provider-limit`, zero waits). Per-scenario 10 s watchdog, <30 s total
  (~0.3 s typical), PASS/FAIL summary, exit 1 on failure, evidence in the
  gitignored `e2e/runs/`. The full offline smoke gate now runs it.
- **Consult-mode tool loops for both brothers** (wave 4, lane A): the
  senior's consult opening and the consult-mode junior proposal/revision now
  ground themselves with a read-only workspace belt before emitting the
  structured reply — they run the same bounded `toolLoop` the work-mode
  deliverable uses (`MAX_CONSULT_TOOL_ITERATIONS` = 4 rounds). The read-only
  belt is the role's normal belt minus `WORKSPACE_MUTATION_TOOL_NAMES`
  (`workspace_write_file` / `workspace_edit_file` /
  `workspace_delete_file` / `workspace_run_shell`) and minus the
  display-only plan tool, so a consult node is never offered a workspace
  mutation tool (operator-installed MCP/plugin tools scoped to the role stay
  as that scope grants them — their own side effects are outside the
  workspace permission layer, unchanged);
  the senior's review also grounds itself in consult mode and appends the
  clipped tool lines to its points/notes like the work-mode verify evidence.
  A node only loops when the belt is non-empty AND the role's provider
  implements `chatWithTools` — a tool-less configuration keeps the exact
  pre-tools request path (no tools on the wire, no extra provider calls, the
  same prompt-audit section names). `senior_decide` deliberately stays a
  plain call (the review immediately before it already ran the read-only
  checks); work mode is unchanged (delegation, the junior's mutating
  deliverable loop, the senior's approval-brokered verify slice and the
  work-mode review/decision calls keep their behavior). Files:
  `src/harness.ts` (`WORKSPACE_MUTATION_TOOL_NAMES`,
  `MAX_CONSULT_TOOL_ITERATIONS`, `consultToolSet`, `consultNode`,
  `consultWithTools`, `toolLoop`'s `wireKind`). Tests:
  `tests/toolcalling.test.ts` (10: read-before-reply for senior consult,
  junior proposal and senior review, mutation-free belts, tool-less
  byte-identical requests, the non-`chatWithTools` gate, bounded loop +
  repair-after-loop, cancel mid-round, unknown-tool recovery, no mutating
  belt in any node).
- **Workspace approval modes and guardrails** (wave 4, lane C): a new honest
  operator policy selects a fixed decision table for workspace actions —
  `ask` (default: reads free, writes/edits/deletes/shell ask), `readonly`
  (only reads run; every mutation and shell command is denied without
  asking), `edits` (reads/writes/edits free; deletes and shell ask) and
  `allow-all` (everything runs without asking; explicit opt-in only, with a
  visible danger warning). `PermissionPolicy` applies the mode; a mode never
  bypasses workspace confinement or the sensitive-path refusal (those run
  before permissions), `readonly` denies deterministically even with a broker
  present, a broker answer can only choose allow/ask/deny (never widen the
  policy), and the per-session allow pairs, denial cap and broker-null
  fail-closed behavior are unchanged. The mode persists top-level in
  `sessions/settings.json` as `{"approval_policy": {"mode": "ask"}}` through
  the atomic `SettingsStore.writeApprovalPolicy` (read is fail-closed:
  missing/corrupt/unknown → `ask`; every other section is preserved).
  `GET /api/settings` additively returns `approval_policy: {mode, pinned}`
  (a serve flag/env pin overrides the persisted mode and reports
  `pinned: true`); `PUT /api/settings` accepts the additive
  `{"approval_policy": {"mode": "…"}}` (strict enum, 400 invalid, 500 when
  the write fails; absent leaves the persisted mode untouched) and every run
  seeds its `PermissionManager` from the effective mode. CLI:
  `--approval-mode <ask|readonly|edits|allow-all>` (+ pinned env
  `TWO_BROTHERS_APPROVAL_MODE`) on `run`, `chat`, `serve` and `tui`; an
  unknown value is a usage error (exit 2), `serve` pins the mode for every
  web run and `tui` for the TUI process (both never persisted), `run`/`chat`
  bind no workspace so the flag is inert there, and `allow-all` prints one
  visible `[warn]` line per run/startup. The TUI's `/permission` dialog now
  states the effective mode with its description and the allow-all warning,
  offers the four modes as persistent buttons (or only Close when a
  flag/env pin owns the mode and says so honestly), and `/permission <mode>`
  applies one directly (unknown values are refused with the allowed list);
  every workspace turn reads the mode fresh and shows one warning toast in
  `allow-all`. The web Settings gains an **Approvals** section (honest copy
  per mode, a destructive-warning banner for `allow-all`, pinned and
  old-backend states read-only with the reason; a backend without the field
  shows `ask` and never receives an approval patch). Files:
  `src/permissions.ts`, `src/config.ts`, `src/settings_store.ts`,
  `src/server.ts`, `src/cli.ts`, `src/clihelp.ts`, `src/index.ts`,
  `src/tui/app.ts`; web `src/approvalPolicy.ts`,
  `src/components/settings/ApprovalPolicySection.vue`,
  `src/components/SettingsDialog.vue`, `src/api.ts`, `src/types.ts`. Tests:
  `tests/approvalmodes.test.ts` (19: the per-mode decision matrix with and
  without a broker, readonly/edits/ask/allow-all workspace behavior,
  confinement-before-permissions even under allow-all, and the CLI
  flag/env/help/warning/invalid-exit-2 cases; the persisted-section
  fail-closed round-trip lives in `tests/settings.test.ts`, the
  `GET`/`PUT` route and run-path mode matrix in `tests/server.test.ts`),
  `tests/tuiapprovalmodes.test.ts` (6), `tests/settings.test.ts` (now 31),
  `tests/server.test.ts` (now 65) and
  `tests/approvalbrokerdeny.test.ts` (now 28) extensions,
  `web/tests/approvalPolicy.test.ts` (12).
- **Up/Down previous-message recall in the TUI and the web composer**
  (wave 4, lane B): Up/Down now walks the operator's earlier accepted tasks
  in both composers, with the live draft preserved byte-exactly and restored
  when stepping past the newest entry. TUI: a single-line draft recalls
  immediately; a multiline draft only leaves the composer at its very edges
  (Up at the start, Down at the end) — interior caret movement keeps the
  draft and never recalls; only accepted task submissions (typed,
  slash-template or `tui "<task>"`) are recallable, the pre-recall draft is
  restored exactly, persisted prompt history loaded at startup is available,
  and recall navigation never appends to the history file. Web: a new pure
  `web/src/recall.ts` (versioned bounded `localStorage` blob
  `two-brothers.composerHistory.v1`, newest first, 100 entries, 16 384 chars
  each, consecutive dedupe, fail-soft on corrupt/blocked storage; draft
  stashing/restoring as a pure state machine and an IME/repeat/modifier-safe
  key classifier) wired into `Composer.vue`/`composerKeys.ts`: recall only
  applies while no picker is open, a recalled entry is never treated as a
  draft edit (the drafts store keeps the stashed live draft, including across
  session switches), only accepted submissions join the history, and the
  final Down restores the preserved draft. Also: `/provider` is now a native
  registry command, so a discovered `provider.md` template can no longer
  shadow the provider connect surface (it is dropped from the TUI command
  catalog with a diagnostic, and the native command wins its name, like
  `/help`). Files: `src/tui/editor.ts`, `src/tui/app.ts`,
  `src/tui/keymap.ts`, `src/tui/basecommands.ts` (existing token helper),
  `web/src/recall.ts` (new), `web/src/components/Composer.vue`,
  `web/src/composerKeys.ts`. Tests: `tests/tuirecall.test.ts` (3, through
  the assembled fake-TTY app), `web/tests/recall.test.ts` (7), plus the
  extended `tests/tuieditor.test.ts` and `tests/tuiintegration.test.ts`.
- **Browser E2E packaged-web freshness guard** (wave 4, lane D): the browser
  suite serves the packaged `packages/harness/web` copy first (that is what
  the server prefers in a checkout and what the npm tarball ships), so a
  stale copy could silently test old UI after a `web/` rebuild. The runner
  now compares the packaged copy against `web/dist` by relative-path set and
  file content before any scenario and re-runs the publisher's copy (the
  `scripts/sync-web.mjs` `cpSync`, building nothing) when the trees differ,
  logging `packaged web: fresh (N files)` or
  `packaged web: resynced … (N files; reasons)`. Missing `web/dist` fails
  with the exact build command; `sync: false` and a non-converging sync fail
  with the publisher command and the remaining differences. Offline,
  synchronous, dependency-free (`e2e/web-freshness.mjs`, pure
  `compareWebTrees`); tests: `e2e/web-freshness.test.mjs` (12). The
  `approval-reason` scenario also gained the click-through of the pending
  card's preview toggle: collapsed by default (`aria-expanded="false"`,
  stable `aria-controls`, `+N -M` counts), expands the unified diff as
  plain text (literal HTML in the removed line stays text, becomes an
  escaped `&lt;` node and runs no handler), labels the toggle
  "Hide preview", collapses again, and the resolved card drops the
  pending-only preview. No new browser scenario (the suite stays 13 offline
  scenarios + the opt-in `real` skip).

- **TUI provider connection (owner bug fix)**: the TUI used to build role
  providers from CLI flags/env only, silently ignoring the provider
  configuration saved by the web Settings, `serve` or `onboard`
  (`<sessions-dir>/settings.json`, keys encrypted at rest). It now loads that
  store through the same `SettingsStore`/`RuntimeSettings`/
  `resolveRoleEndpoints` stack `serve` uses — at startup and re-resolved before
  every turn and compaction — so persisted presets, manual fields and decrypted
  stored keys drive the turn harness, the `/compact` provider, the model
  pickers, the status bar and the welcome screen. Precedence is explicit
  CLI flags/env pairs (role pair > shared pair, all-or-nothing; an explicit
  `--provider` clears a named ref) > persisted role settings (manual fields,
  else a named `provider_ref` resolved through the merged seed+stored preset
  table) > built-in seed presets > the harness's per-field fallback;
  env-pinned fields are never persisted, and a dangling `provider_ref` warns at
  startup and falls back to the manual fields instead of crashing. New in-TUI
  connect surface `/provider` (also reached through `/settings` →
  **Connect provider…**; `/settings` is in the Ctrl+P palette) shows the
  effective per-role summary — provider · model · kind · base URL ·
  `API key: set|not set`, never the value — then a preset-or-manual connect
  (preset + model, or Base URL / model / optional key). Saving goes through one
  atomic `SettingsStore.write` with the key encrypted at rest; a failed save
  keeps the dialog with the real error and changes nothing. A turn that fails
  to connect points the operator at `/provider` and the
  `--base-url`/`--api-key` flags while keeping the provider's own error
  visible; typed keys are masked while typing and never appear in frames,
  transcripts, prompt history or sidecars. Files: `src/tui/providers.ts` (new),
  `src/tui/view/provider.ts` (new), `src/tui/app.ts`, `src/tui/keymap.ts`.
  Tests: `tests/tuiproviders.test.ts` (23, registered in `tests/run-all.ts`).
- **Approval reasons and a web approval-detail preview**: shell and delete
  approvals now carry fixed, honest operator reasons — shell: "runs arbitrary
  shell code inside the workspace — its effects cannot be previewed and may
  change any file the process can reach"
  (`SHELL_APPROVAL_REASON`); delete: "permanently removes the file from the
  workspace — deletion cannot be undone" (`DELETE_APPROVAL_REASON`). Write/edit
  approvals stay reason-free because their unified diff is the explanation. The
  web approval card shows the reason while pending (`.approval-reason`) and
  keeps it after Allow/Deny (`.approval-note`; a resolution reason such as
  `cancelled` wins when present), and the TUI approval panel shows its reason
  row. The pending web card also gained a collapsed-by-default **Preview the
  change** / **Preview the command** toggle — a real button with
  `aria-expanded`/`aria-controls`, `+N -M` diff counts and a `clipped` badge
  when the backend clipped the detail at 20 000 chars — rendering the bounded
  unified diff or shell command as plain text in a `<pre>` (no HTML,
  horizontal/vertical scroll, nothing rendered when the backend sends no
  detail); an older backend degrades to the previous card. The additive
  `reason`/`detail` fields are unchanged on the wire and no protocol envelope
  changed. Files: `src/workspace.ts`,
  `web/src/components/ApprovalCard.vue`, `web/src/runtime.ts`,
  `web/src/types.ts`. Tests: `web/tests/approvalSession.test.ts` (19 tests),
  `tests/workspace.test.ts`, `tests/approvalbrokerdeny.test.ts`, and the
  browser `approval-reason` scenario.
- **Browser E2E coverage for the new web UX**: the hermetic Playwright suite
  now has 13 offline scenarios plus the opt-in `real` one — **13 PASS, 0 FAIL,
  1 SKIP** on the canonical run: `chat`, `resume`, `approval-allow`,
  `approval-deny`, `stop`, `mobile`, `appearance-density`, `provider-reset`,
  and new this round `folding` (folded completed-run tool rows:
  `aria-expanded` disclosure, followed run stays open, expand/collapse in
  place, per-session reset), `plan-dock` (counts/markers/bounded `+N more`
  expand and the polite announcements, including "Plan cleared."),
  `composer-seats` (role models + prompt-audit context seat, no token wording),
  `hero-starters` (landing/empty-session hero; starters prefill only an empty
  composer and a preserved draft wins with a notice) and `approval-reason`
  (delete approval shows the documented reason; Allow removes the file; the
  resolved history card keeps the reason verbatim, no raw markers). The
  scripted OpenAI-compatible fixture server and its README were extended so
  the new scenarios exercise real projection/annotation/approval-detail paths
  through the backend; the suite stays fully hermetic (temp dirs, free ports,
  system Edge headless, no network). Tests only — no product behavior change
  in this entry.
- **TUI status-bar footer tips and a transient hint channel**: the status bar's
  hint slot now rotates through high-value tips derived from the single keymap
  registry — one tip per accepted turn, deterministic (a turn counter, never a
  clock or randomness), highest value first: `Ctrl+T fold tool output`,
  `Ctrl+F find in transcript`, `Ctrl+P commands`, `? keys and help`,
  `Ctrl+R search prompt history`, `Ctrl+B status panel`, plus
  `Esc stop the turn` while a turn runs. A tip is skipped when its command is
  unknown, unbound or disabled, so the footer never advertises an action the
  operator cannot take, and one cycle shows each available action once; while
  a tool row is on screen the tool-fold action leads and is excluded from the
  rotation (the same chord never appears twice). A new transient slot outranks
  the rotating tip for a bounded number of renders: after a stopped turn it
  says `turn stopped — Ctrl+C ×2 exits`, and while a workspace approval is
  parked it always says `deny to continue — Ctrl+C stops the turn after it
  resolves` — the approval panel owns the decision keys, so Ctrl+C is inert
  until the request is answered (copy only; no binding changes). The transient
  hint is clipped into the remaining cells (real ellipsis, never mid-grapheme)
  instead of being dropped whole, and it never displaces the activity segment;
  `plainTheme` output changes only in the new tips/transient copy. Files:
  `src/tui/keymap.ts` (`FOOTER_TIPS`, `footerTips`, `rotatingFooterTip`,
  `composeStatusHints`), `src/tui/view/statusbar.ts` (`transientHint`,
  `APPROVAL_PARKED_HINT`, clipped fitting), `src/tui/app.ts` (one tip per
  accepted turn, `TRANSIENT_HINT_RENDERS` = 6 one-shot budget). Tests:
  `tests/tuiviewlane.test.ts`, `tests/tuistyle.test.ts`,
  `tests/tuiintegration.test.ts`.
- **TUI plan durability**: a TUI turn now persists its plan — one
  `todo_updated` event per plan change — to the session's runtime sidecar
  `sessions/runtime/<session-file>.events.jsonl`, using the same store,
  directory and key convention `serve` uses (the session file name unchanged,
  extension included). Restarting the TUI with the same `--session-file`
  replays the last snapshot; last write wins, so a later snapshot — including a
  cleared list — replaces the earlier plan, exactly like a serve-written
  sidecar. Only plan snapshots are written: a TUI turn still does not persist
  tool, approval or envelope events, and an in-memory session (no
  `--session-file`) has nothing durable to write to. Fail-soft through the new
  `src/tui/todoPersist.ts` (a failed write warns only under `--verbose` and
  never breaks a turn); the in-process cache still makes session switching
  instant. Tests: `tests/tuitodo.test.ts` (round-trip through a real runtime
  store, restart/last-wins/clear semantics, exactly one line per plan write and
  nothing else, torn-line tolerance, an uncreatable store path failing soft,
  the compact sanitized event shape).
- **TUI workspace binding, approval panel and `@file` mentions**
  (`tui --workspace <dir>`): every turn binds one confined root — the junior
  gets the `workspace_*` tool belt, the senior the read-only verify slice,
  plugins bind workspace-bound, and the composer `@path` picker/attachments
  read from it. When a write/edit/delete/shell parks the run, a docked approval
  panel replaces the composer with the action/target/command/reason and a
  bounded diff summary; decisions are numbered `1 Allow once`,
  `2 Always allow this session`, `3 Deny` (mnemonics `y`/`a`/`n`), with
  Up/Down + Enter and `Esc` = deny exactly once, and `Ctrl+E` opens the
  full-screen diff/command preview (closing a preview never answers the
  request). "Always allow this session" is in-memory for that TUI process only
  — never persisted to settings; stopping/cancelling the turn denies every
  pending request (fail closed) and the broker's denial cap is unchanged.
  `ApprovalRequestedEvent` additively carries optional `reason` and a bounded
  `detail` (`ApprovalDetail`: diff for write/edit/delete, command for shell,
  line counts, `truncated`), so a UI can show what will change before
  approving. Composer `@path` mentions attach workspace files as
  `<file path="…">` context blocks under the server's caps (≤5 files, 20 000
  chars each, 100 000 total, text files only, no absolute/`..`/sensitive
  paths), resolved before the turn starts; an invalid workspace root is a
  startup error (exit 2) before the alternate screen opens, and `/permission`
  now states the bound root, the real ask-before-mutating policy and the
  in-memory session allows. Files: `src/tui/app.ts`,
  `src/tui/view/approval.ts` (new), `src/tui/view/screen.ts`,
  `src/tui/keymap.ts` (the `approval` key scope),
  `src/tui/view/mentionpicker.ts`, `src/permissions.ts`, `src/runevents.ts`,
  `src/workspace.ts`, `src/cli.ts`, `src/clihelp.ts`. Tests:
  `tests/tuiworkspace.test.ts` (20).
- **Live TTY transcript for `run`/`chat`** (`--live` / `--no-live`): on an
  interactive stdout each envelope block streams as the harness produces it,
  with dim `· <role> <verb>…` activity rows between blocks (`prompt_audit`
  fires before each provider call, `tool_started` and failed/blocked
  `tool_completed` mirror tool work); the final decision rule and the compact
  footer still print exactly once. The flags are `run`/`chat` only:
  `--no-live` prints the finished transcript once (the piped behavior) and
  wins when both are given; `--live` cannot force a pipe to stream. Piped human
  output and every machine mode (`--json`, `--json-events`, `--stream`,
  `--mode print`, `--dry-run`) stay byte-identical — the hermetic CLI E2E
  compares piped bytes under `--live`/`--no-live`. The per-envelope renderer
  moved into `src/clilayout.ts` (finished and live projections share it;
  dropping the `· ` activity rows from live output leaves the finished
  transcript bytes plus the footer) and `CliIO` gained an optional `isTTY`
  signal. Files: `src/cli.ts`, `src/clilayout.ts`, `src/clihelp.ts`,
  `e2e/cli.ts`. Tests: `tests/cli.test.ts` (26), `tests/clistyle.test.ts` (27).
- **Web UX: step folding, composer status seats, welcome hero**: transcript
  tool/prompt-audit rows of completed runs (any run that is not the followed
  one) fold into one muted disclosure row — `… N tool calls · expand` (the
  label gains `in M runs` when a folded group spans several runs), a real
  button with `aria-expanded`; a single row stays open,
  conversation rows never fold, and collapsed rows leave the DOM so find/copy
  see exactly what the transcript renders (the find cache is invalidated on
  toggle). The composer gained a compact status-seat row built only from data
  the app holds: models (hidden until role settings load), the real permission
  expectation ("Ask in app" with a linked workspace, "No workspace" without),
  and the latest prompt audit's exact system/context character counts plus the
  offered tool count — never a fabricated token count; a seat with unknown data
  is absent instead of showing a placeholder. Empty sessions and the no-session
  landing state show a welcome hero with workspace context, New session /
  Add workspace / Set up models / Keyboard shortcuts actions and three starter
  suggestions that only prefill the editable composer (never auto-send).
  Files: `web/src/components/ChatView.vue`, `App.vue`, `Composer.vue`,
  `folding.ts` (new), `composerStatus.ts` (new),
  `components/WelcomeHero.vue` (new), `style.css`. Tests:
  `web/tests/folding.test.ts` (16), `web/tests/composerStatus.test.ts` (9);
  web 275/275.
- **Plan/todo function (`todo_write`)**: a built-in tool both brothers receive
  (junior belt and senior verify slice, no approval, never touches the
  workspace) that records or replaces the plan in one call —
  `{todos: [{content, status: "pending" | "in_progress" | "completed"}]}`,
  tolerant at the model boundary (non-object entries and empty content dropped,
  unknown status → `pending`, content collapsed to one bounded line, ≤50
  entries; a call with no usable entries is a JSON error result and never loses
  the previous plan). A valid call replaces the run's snapshot (last write
  wins), returns a compact text result and emits exactly one additive
  `todo_updated` runtime event `{todos}` — persisted by the run sidecar,
  streamed over SSE and replayed on reload, with `HarnessResult.todos` carrying
  the final snapshot; no protocol envelope or session-JSONL change. The TUI
  docks a compact plan panel above the composer (✓ completed / ▸ in progress /
  ○ pending, ≤4 rows plus an honest `+N more (…)` tail, `TODO · n/m done`
  title; display-only, no new key), and replays the session's latest sidecar
  snapshot on session resume/switch. The web
  renders a Plan dock
  with the same selection
  rules, a real expand button and a polite live announcement. Files:
  `src/todos.ts` (new), `src/harness.ts`, `src/runevents.ts`, `src/index.ts`,
  `src/tui/view/todo.ts` (new), `src/tui/app.ts`,
  `web/src/components/TodoPanel.vue` (new), `web/src/runtime.ts`,
  `web/src/types.ts`, `web/src/App.vue`. Tests: `tests/todos.test.ts` (17),
  `tests/tuitodo.test.ts` (12), `web/tests/todo.test.ts` (11).
- **Provider model discovery**: `POST /api/providers/{name}/discover` probes an
  explicit draft — `{base_url?, kind?, api_key?}` — through
  `provider.ts::listModels` and returns `200 {models, base_url, kind}` with the
  ids the endpoint reported (`{id, owned_by?}` objects; an empty list is a
  valid answer). It is deliberately separate from Apply: it never writes
  settings or run state, never applies the draft, never persists or echoes the
  typed key, and resolves the preset's stored/env-backed key server-side only
  when the probed base URL is the preset's own (trimmed, trailing slashes
  ignored) — probing a different URL with a saved key and no typed key is a 400
  so a secret is never sent elsewhere. Unknown provider 404, invalid body or a
  non-OpenAI-compatible wire kind 400 (only OpenAI-compatible endpoints expose
  a `/models` listing), upstream failure 502. Settings → Providers gains
  **Refresh models** on the open detail card: loading/ready/empty/error/
  unsupported states, a monotonic token so a stale response cannot overwrite a
  newer probe or a switched draft, an explicit **Add N to draft** (never
  auto-applies — Save changes is still required), and old-backend fail-soft
  (404 → unsupported message, nothing changed). Tests: `tests/server.test.ts`
  discovery section (+7 hermetic loopback tests; suite 59) and
  `web/tests/providerSettings.test.ts` (+9; suite 29; web 239/239).
- **`allow_session` approval scope**: an explicit operator decision "Always
  allow this session" next to allow/deny. `RunApprovalBroker` keeps an
  in-memory set of `action\0normalized-target` pairs for the run: a matching
  request resolves ALLOW without parking — the check runs before the denial
  cap — and emits one additive `approval_auto_allowed` runtime event
  `{action, target}` instead of `approval_requested`. A stopped/aborted run
  still denies (the shortcut never bypasses cancellation), and one-shot
  allows/denials keep their counters. `POST /api/runs/{run_id}/approvals/{id}`
  accepts an additive `scope: "once" | "session"` (default `once`; anything
  else, or `session` with a deny, is a 400) and echoes the applied
  `{approval_id, decision, scope}`. Session scope persists FIRST in
  `sessions/settings.json` top-level
  `"approvals": {"<session file>": ["<pair key>", ...]}` (newest-last, capped
  at 64 per session, atomic write, corrupt/missing section reads as empty = fail
  closed, cleared on session delete; a run seeds its broker at submit and again
  at start so a queued run sees allows granted meanwhile) — never in the
  session JSONL. A shell pair's key contains the full command string, so
  `settings.json` carries that much of an approved command — the same trust
  domain as the runtime sidecar; it never contains a key or a prompt body. The
  web card adds the third button (and `a` on a focused card; `y`/`n` unchanged);
  an older backend that ignores `scope` is reported honestly as "Allowed once —
  this backend does not support session scope." Tests:
  `tests/approvalbrokerdeny.test.ts` (25), `tests/settings.test.ts`,
  `tests/server.test.ts` approvals section, `web/tests/approvalSession.test.ts`
  (8; web 239/239).
- **Web queue visibility**: the composer no longer locks while a run works — a
  submission joins the backend's per-session FIFO and the send control reads
  **Queue**; `POST /api/runs` answers `202 {run_id, session, status}` with
  `status: "queued"` when the session already has a live run. A bounded queue
  dock above the composer lists the waiting runs with 1-based `#N` positions, a
  task snippet, a queued-at time and a per-row **Stop** (a queued run is
  cancelled immediately through the existing stop route; focus is restored when
  the row disappears), a "+N more" tail beyond the bound, an aria-live summary
  and honest copy ("they start automatically, in order, after the current run
  finishes" — never "steering"; there is no mid-turn injection). The next queued
  run is adopted/followed as soon as the current one ends, run submission
  bookkeeping is per run id (a failed queued run retries its own task), and an
  older backend that returns no active run records simply shows no dock. Files:
  `web/src/queueState.ts` (pure projection),
  `web/src/components/QueueDock.vue`, `web/src/App.vue`,
  `web/src/components/Composer.vue`; tests `web/tests/queueState.test.ts`
  (19; web 239/239).
- **TTY-gated semantic color for the human CLI** (`src/clistyle.ts`, reusing
  the existing `src/tui/theme.ts` token layer; no TUI layout changes): the
  non-TUI human surfaces now paint semantic tokens — `clihelp` headings,
  flag labels, metavars and descriptions; the `run` transcript (`[user]` /
  `[role -> role]` headers, dim kind labels and payload keys, the bold
  `decision` value, dissent/errors and risk warnings); the `usageLine` /
  `costLine` footers and prompt audits; the `chat` banner and `/help`
  headings; and `doctor` status tags (pass=success, warn=warning,
  fail=error, skip=dim) with strong labels. Color is opt-in and
  terminal-gated: piped output, a non-empty `NO_COLOR`, `TERM=dumb` and a
  0/1 color depth stay plain; 2/4/8-bit TTYs get the 16-color palette and a
  24-bit TTY the dark/light truecolor palette (`TWO_BROTHERS_THEME` selects
  dark, light or ansi16); `FORCE_COLOR=1|2|3` forces color at
  16/256/truecolor even when piped and wins over `NO_COLOR`, while
  `FORCE_COLOR=0|false` stays plain even on a TTY. Machine output modes
  (`--json`/`--json-events`, `--stream`, `--mode print|json`) are always
  escape-free; every printer defaults to the identity style, so piped output
  and existing tests stay byte-identical and `stripAnsi(colored) === plain`
  holds for every surface. Tests: `tests/clistyle.test.ts` plus the hermetic
  CLI E2E `style` scenario (`e2e/cli.ts`).
- **Provider reset to default**: `POST /api/providers/{name}/reset` restores a
  customized built-in seed by deleting only its stored override (legacy
  case-variant duplicates included) — both roles' `provider_ref`, unrelated
  settings/plugins and other providers stay intact. Returns
  `200 {provider: {name, base_url, api_key_set, kind, models, seed: true, customized: false}}`;
  unknown name 404 `{"detail": "not found"}`, custom (non-seed) provider 400
  (`only built-in provider presets can be reset: <name>`), pristine seed/no
  stored override 409 `{"detail": "provider is not customized: <name>"}`.
  `DELETE /api/providers/{name}` keeps its existing remove-and-clear-refs
  behavior. Settings → Providers shows **Reset to default** only for a
  customized built-in seed; the confirmation warns that customized values and
  the stored override API key are discarded while Senior/Junior role
  assignments stay unchanged; against an older backend without the route, the
  client shows an unsupported message and changes nothing. Tests:
  `tests/server.test.ts`, `web/tests/providerSettings.test.ts` (web 203/203).
- **Provider presets master–detail in Settings → Providers**: the preset list
  is now identity-only (name, Senior/Junior role badges, key-state dot,
  `Customized`/`custom` tags), and the selected provider's settings appear
  inline directly below its row — Base URL, masked write-only API key, model
  ids as editable tags, an `Advanced` wire-kind disclosure, dirty-gated
  `Save changes`, an inline add card, and a delete confirm that names the
  roles which would switch to Manual. `GET /api/providers` gained additive
  `seed` and `customized` booleans so a client can tell a pristine built-in
  seed from an edited override or a custom entry (all other fields and
  routes unchanged). Pure model in `web/src/providerSettings.ts`, tested in
  `web/tests/providerSettings.test.ts` (web 195/195).
- **First-party base commands** (`src/basecommands.ts`): the built-in slash
  commands adapted from the two reference harnesses — prompt templates
  `plan`, `goal`, `feedback` (literal `$ARGUMENTS`/`$1..$9`/`$$` expansion,
  `consult` mode, `requiresArguments` usage errors) and action commands
  `compact`, `export`, `permission`, `status`, `mode`, `new`, `help` that a
  surface performs instead of submitting a task. English plus the reference
  Chinese aliases, priority ordering, `baseCommandUsage`, and
  `baseCommandMetadata()` for `GET /api/commands`. `expandTemplate` is shared
  with discovered commands (`expandCommand` delegates), so a `<name>.md`
  template and a base command with the same body render byte-identical task
  text; a discovered name shadows its base namesake. Tests:
  `tests/basecommands.test.ts`.
- **Server base-command surface**: `GET /api/commands` additively returns
  `baseCommands` (metadata only); run submission (`POST /api/runs` and legacy
  `POST /api/run`) expands base prompt commands with their mode override,
  answers a missing required argument with `400 usage: /plan <objective>`, and
  answers an action command with a 400 that points at the surface action
  instead of creating an empty turn; unknown/path-like slash lines stay
  verbatim. New `POST /api/sessions/{name}/compact` compacts one session on
  demand (404/400/409 while a run is live, `200 {compacted:true,
  before_events, after_events}`, an honest `compacted:false` no-op, 502 on
  summarizer failure with nothing written) and rewrites the JSONL with dense
  `seq`. Tests: `tests/serverbase.test.ts`, `tests/apicommands.test.ts`.
- **Web composer command surface and UI cleanup**: the `/` menu merges the
  built-in catalogue (priority order, `action` badges, alias/description
  search) with discovered templates (a discovered name shadows its base
  namesake) and degrades to discovered-only against an older backend; prompt
  commands insert `/name ` and expand server-side, action commands are
  performed locally (`/compact` via the new route with a transcript reload,
  `/export` via the shared download flow, `/help`/`/status`/`/permission`
  dialogs, `/mode`, `/new`) and never submitted as runs. A single-source
  commands-and-shortcuts overlay opens on `/help`, `?` and `Ctrl/⌘+/`; the
  composer key contract is IME- and repeat-safe with `Ctrl/⌘+Enter`
  accelerated send, picker `Tab`/`Shift+Tab`, escape layering, and a 500 ms
  double-`Esc` stop. Pure modules `web/src/basecommands.ts`,
  `composerKeys.ts`, `shortcuts.ts`, `download.ts`; tests `web/tests/
  basecommands.test.ts`, `web/tests/composerKeys.test.ts` (web 177/177).
- **TUI built-in commands and picker cleanup**: `src/tui/basecommands.ts`
  adapts the shared catalogue (native keymap commands keep their names,
  discovered templates shadow base ones, built-ins ordered by priority),
  `src/tui/inputguard.ts` stops a held `Enter`/`Tab` from repeat-submitting,
  and the `/` picker groups `TUI commands -> Built-in prompts -> Built-in
  actions -> Slash commands` with `builtin`/`action`/`template` badges,
  alias search, a highlighted-row usage footer and `Tab`/`Shift+Tab`
  accept/dismiss. Prompt commands expand with the exact shared bytes and mode
  override; `/compact` runs a real in-process compaction between turns and
  rewrites the session, `/export [path]` writes canonical Markdown, `/status`
  and `/permission` show real state only, `/new` starts a fresh in-memory
  session, and refusals are explicit. The help overlay lists the built-ins.
  Tests: `tests/tuibasecommands.test.ts` (all TUI suites 289/289).
- **CLI chat REPL built-in commands**: `chat` dispatches the shared catalogue
  before discovered templates — prompt commands run with their mode override
  and usage errors, action commands are performed by the REPL (`/compact`
  with the configured summarizer and resume-safe dense-`seq` rewrite,
  `/export [path]`, `/status`, `/permission`, `/mode`, `/help`/`/commands`),
  `/new` is refused with guidance, and `help chat` documents the surface.
  Tests: `tests/cliwiring.test.ts`.
- **Relaxed strict payload parse** (payload fix 2): `relaxedStrictPayload`
  (`src/payloads.ts`) runs before the repair re-ask — a node reply that is a
  bare JSON object or a fenced block without the byte-stable markers is
  accepted when it passes the same strict zod validation; extraction is
  relaxed, the schema is not. Tests: `tests/relaxedparse.test.ts`.
- **Graceful `serve` shutdown**: SIGINT/SIGTERM run `shutdownServe` — stop
  accepting connections, cooperatively cancel queued/running/waiting runs
  (a stop resolves pending approvals as deny), give in-flight runs a bounded
  5 s grace window, then end SSE connections and close; flushed session
  JSONL is never touched. Tests: `tests/serveshutdown.test.ts`.
- **Session search and export**: `src/sessionsearch.ts` searches session
  titles and envelope payload strings (case-insensitive literal substring,
  whitespace-collapsed, bounded single-line snippets, newest sessions first,
  per-session and overall hit caps with an honest `truncated` flag) and
  renders a session as Markdown (header + one section per envelope, payloads
  bounded to 20 000 chars) or stable pretty JSON. `loadSessionDocs` reads
  `<sessions-dir>/*.jsonl` newest-first with metadata titles attached,
  skipping corrupt files fail-soft. CLI: `sessions search <query> [--json]
  [--limit N]` and `sessions export <name> [--format markdown|json]
  [--output <path>]`. Server: `GET /api/search?q=&limit=` and
  `GET|HEAD /api/sessions/{name}/export?format=` (download headers;
  400/404 as documented). The web workspace searches message content from
  the Ctrl+K palette and exports a session from its row menu. Tests:
  `tests/sessionsearch.test.ts`, `tests/serversearch.test.ts`,
  `tests/sessionscommands.test.ts`; CLI E2E grew to 16 scenarios.
- **TUI find-in-transcript**: `Ctrl+F` (or `/find [query]`) opens an inline
  find bar over the transcript — live literal case-insensitive filtering,
  `current/total` with an honest `+N` cap, `Enter`/`Down` next and
  `Shift+Enter`/`Up` previous (wrap), the active match marked in the block
  gutter and scrolled into view (block anchor), and `Esc` restoring the
  composer draft and scroll position exactly. `src/tui/view/findbar.ts` is the
  pure state/render module; the command and its scoped keys live in the shared
  keymap registry, so `?`/F1 help, `Ctrl+P` and `tui --help` list them.
  Tests: `tests/tuifind.test.ts`.
- **TUI span-level Markdown emphasis**: `src/tui/markdownstyle.ts` is now the
  single Markdown parser producing width-safe styled lines/spans (bold,
  italic, inline code, links, headings, lists, quotes, fences, diff markers),
  and `src/tui/transcript.ts` paints those spans on top of each row's tone
  through `Theme.paintEmphasis` (all SGR stays in `theme.ts`). Span-preserving
  wrapping in `src/tui/text.ts` keeps grapheme/East-Asian/emoji widths exact.
  `plainTheme`/`NO_COLOR` output is byte-identical to the previous plain
  renderer (frozen baselines plus a 1,200-document fuzz check); a color theme
  never changes row content or width. Tests: `tests/tuistyle.test.ts`,
  `tests/tuivisualmodel.test.ts`.
- **Workspace rename and operator ordering**: `WorkspaceRegistry.rename()`
  (trimmed, 120-character cap, order unchanged) and `reorder()` (exact
  permutation validation before any mutation) persist to
  `sessions/workspaces.json`, and `GET /api/workspaces` returns the operator
  order. Server: `PATCH /api/workspaces/{id}` and
  `PUT /api/workspaces/order` (400/404 as documented). The web sidebar gained
  a per-workspace actions menu (rename dialog, move up/down, optimistic
  reorder with rollback). Tests: `tests/workspaceorder.test.ts`,
  `tests/serverworkspaces.test.ts`, `web/tests/workspaceOrder.test.ts`.
- **Broker-level approval-repeat cap**: `RunApprovalBroker` now counts
  operator denials per identical `(action, target)` pair (the shell command
  for shell approvals; target normalization shared with the harness layer)
  and, after `APPROVAL_DENY_LIMIT` (default 2) denials, auto-denies the next
  identical request immediately — no pending entry, no `approval_requested` —
  emitting one additive `approval_auto_denied` runtime event
  (`{type, action, target, count, limit}`). This covers plugin/MCP approval
  consumers that the harness-level workspace-tool cap cannot see; the
  harness cap and its `auto_denied` result shape are unchanged, and
  allows/cancellations never count. New API: `RunApprovalBrokerOptions`,
  `approvalPairKey`, `approvalMatchTarget`, `normalizeApprovalTarget`,
  `broker.autoDenials()`. Tests: `tests/approvalbrokerdeny.test.ts`.
- **Composer mentions (`@`) and slash commands (`/`)**: run tasks may now
  carry `@skill:<name>` and workspace-file mentions (`@<relative/path>`,
  root-level files serialize as `@./name`). `src/mentions.ts` scans tokens
  strictly at word boundaries (emails/`@media` are never mentions), renders
  the byte-stable `<skill-loaded name="…">` and `<file path="…">` blocks
  with bounded content and truncation markers, and normalizes paths;
  `src/workspacefiles.ts` provides a bounded, fail-soft workspace file index
  (hidden/node_modules/sensitive/symlinks excluded, depth/count caps) plus
  ranking for the `@` picker. Server: `GET /api/workspaces/{id}/files`,
  and `POST /api/runs` / `POST /api/run` expand a known leading `/name`
  command (`matchCommand`/`expandCommand`, per-run mode override; unknown
  slash lines submit verbatim) and inject validated shared-skill and
  workspace-file blocks into the shared context before the task (role-scoped
  skills and unsafe paths are refused with actionable 400s, caps
  `MENTION_MAX_SKILLS`/`MENTION_MAX_FILES`/`MENTION_MAX_TOTAL_CHARS`). The web
  composer gained accessible `@`/`/` pickers (skills, workspace files,
  command templates; debounced file search, stale-response guard) and the
  TUI gained inline `/` and `@skill:` pickers with submit-time validation and
  context injection. Tests: `tests/mentions.test.ts`,
  `tests/workspacefiles.test.ts`, `tests/mentionswiring.test.ts`,
  `tests/tuipicker.test.ts`, `web/tests/mentions.test.ts`.
- **Thinking and response streaming**: providers now report reasoning deltas
  separately from visible text — `ChatOptions.onThinkingDelta`,
  `StreamState.thinking`, `ChatDeltaKind`, and per-adapter mapping
  (OpenAI-compatible `reasoning_content`/`reasoning`, Anthropic
  `thinking_delta`, Google `thought` parts; `MockProvider` streams
  `MOCK_REASONING` when a reasoning sink is present). `HarnessOptions.streamTokens`
  emits runstream `token` events with `kind: "text" | "thinking"` in arrival
  order from the single provider seam (plain calls, tool loops, overflow
  retries, repair re-asks); reasoning is observational and never enters the
  reply, usage, envelopes or session JSONL. Server:
  `POST /api/runs {"stream_tokens": true}` (strict boolean, default off) and
  `GET /api/runs/{run_id}/events` additionally writes named, id-less SSE
  frames `event: token` with `{type, run_id, role, kind, delta, at}` — the
  existing typed-event `id`/`?after` replay contract is untouched and tokens
  are never persisted. The web chat renders a collapsible live **Thinking**
  block and a streaming **Response** block (markdown, caret) that resolve
  into the projected envelope when it arrives; the TUI renders a bounded,
  dim live `THINKING` block above the streaming response. Tests:
  `tests/thinkingstream.test.ts`, `tests/servertokens.test.ts`,
  `tests/tuithinking.test.ts`, `web/tests/streaming.test.ts`.

### Fixed

- **`help tui` keys parity** (wave 20): `two-brothers help tui` now resolves
  the effective TUI key commands from `TWO_BROTHERS_TUI_KEYS_FILE` or the
  default `~/.two-brothers/tui-keys.json` like `tui --help` does (the `help`
  command has no `--keys-file` flag; a one-line note points at
  `tui --help --keys-file <path>` for a flag-selected file), so an invalid
  file prints the same one-line `[tui keys]` diagnostic and falls back to the
  defaults while `tui --help` behavior is unchanged. A printable rebound help
  chord now has integration coverage: it opens the help overlay on an empty
  composer and types into a non-empty draft instead. Tests:
  `tests/tuikeys.test.ts` (+2) and `tests/tuiintegration.test.ts` (+1).

### Changed

- **Test-enforced WCAG AA floors for accent text and native primary states**
  (wave 15): value-only accessibility hardening that closes the two remaining
  contrast gaps. Accent-coloured text now clears 4.5:1 on every surface it is
  actually used on in both schemes (panel/canvas, hovered and selected rows,
  soft accent chips): the light soft/selected tints were lightened
  imperceptibly (base `--accent-soft` #e8eefb→#ecf2fd, amber soft
  #fdf1dc→#fdf3e2, base `--surface-highlight` #eaf0fc→#edf2fd; blue 4.42→4.58,
  amber 4.49→4.57, highlight 4.497→4.59) while violet/teal and the light hover
  surfaces already passed. White text on native naive-ui
  `primaryColor`/`primaryColorHover`/`primaryColorPressed` now clears AA for
  all four accents in both schemes: the dark accent hover *deepens* instead of
  lightening for blue/violet/teal (blue #4f7fe8→#2b5fd9, white 3.80→5.61;
  violet #8b5cf6→#7433e0, 4.23→6.38; teal #0e8aa8→#0e7692, 4.02→5.22; amber
  keeps its lighter hover and already passed) with the CSS `--accent-hover`
  tokens and `ACCENT_NAIVE_PALETTES`/base dark overrides changed in tandem so
  the drift test stays green; hover/pressed remain visibly distinct from
  primary (naive uses them for switch rails and input focus borders). The
  token suite (13→14 tests) computes the floors, documents the surfaces that
  host accent text (deliberately excluding the currently-unused
  `--surface-active`), and fails with the exact pair and ratio; the 94-token
  inventory, variant parity and existing AA floors are unchanged.
- **Native naive-ui controls follow the accent; per-command docs guard**
  (wave 14): `web/src/theme.ts` gains the pure
  `accentThemeOverrides(accent, scheme)` mapping and the canonical
  `ACCENT_NAIVE_PALETTES` table (blue/violet/teal/amber × light/dark), mapping
  naive-ui's primary family (`primaryColor`, hover, pressed, suppl) to the same
  hexes as the CSS `--accent*` tokens; `App.vue` merges it into
  `NConfigProvider` reactively, so native primary controls (buttons, switches,
  input focus borders) follow the operator accent in light and dark and update
  immediately on an accent or theme switch without a reload. A new drift test
  parses `tokens.css` and fails if the JS mapping and CSS tokens diverge
  (tokens suite 12 → 13; foreign hexes rejected), and the `appearance-accent`
  browser scenario now polls the native Settings primary button's computed
  background through Blue → Violet (light) → Violet (dark) → Blue (±2/channel,
  transition-aware). Non-primary intents (error/success/warning) deliberately
  stay static. In the package, `tests/clidocs.test.ts` grew from 6 to 8 tests
  with a **per-command flag audit**: a `Flag` table under a command heading may
  document only flags that command accepts, every run/chat/tui/serve accepted
  flag must be documented in its table or the shared `## Flags` table, and
  failures name the command and both directions; the parser is fence-aware and
  the header documents what is intentionally outside the audit.
- **Two-platform CI and a docs↔CLI drift guard** (wave 13):
  `.github/workflows/ci.yml` now runs the hermetic gates on two platforms — the
  existing ubuntu matrix (Node 22/24) plus a `windows-latest` Node 24 leg
  (this project's development platform) that prepends Git Bash to `PATH` for
  the shell-spawning suites, runs the same reference/package/CLI-E2E/fault/
  web/freshness gates, and deliberately skips the Node-22-only release
  rehearsal to stay bounded. Locally validated step-by-step on Windows
  (15/15 commands green). New `tests/clidocs.test.ts` (6 tests, part of
  `npm test`) keeps `docs/cli-reference.md` in sync with the code-owned CLI
  catalogue: two-way env-var coverage against `clihelp.ts::ENVIRONMENT`,
  env→flag mapping, two-way long-flag coverage for the
  run/chat/tui/serve accepted flags, and a tolerant command-heading check,
  with sorted set-diff failures and a skip when the reference file is absent.
- **CI runs the new hermetic gates; Anthropic thinking coverage extended**
  (wave 11): `.github/workflows/ci.yml` now also executes the real-socket
  fault-injection runner (`node e2e/faults.ts`) and the packaged-web
  freshness unit tests (`node --test e2e/web-freshness.test.mjs`) on both
  Node 22/24 matrix legs; browser E2E and live/real-network layers remain
  deliberately opt-in/manual. `tests/thinkingpassback.test.ts` grew from 13
  to 17 tests: a streamed `redacted_thinking` block is asserted to be echoed
  verbatim (opaque payload unchanged) as the first content block of the next
  tool-loop request, and mixed per-role wire kinds prove the run-level
  budget reaches both role providers while only the Anthropic role's body
  carries the `thinking` field (the other role's raw request bytes stay
  identical).
- **`vue-tsc` bumped to 3.3.x** (wave 9): the web workspace devDependency moves
  from the 2026-11-04 advisory pin `~3.0.2` (resolved 3.0.11) to `~3.3.0`
  (resolved 3.3.14), pulling `@vue/language-core` 3.3.14 and
  `@volar/typescript` 2.4.30 plus their subtree in the web-local
  `web/package-lock.json` (the web app is not an npm workspace, so this
  lockfile is separate from the root one). The template-scope behavior the old
  pin was waiting on is clean: a forced `vue-tsc -b` over all 38 SFCs produces
  zero diagnostics, the web suite (329/329) and `npm run build` pass with no
  code changes. This closes the vue-tsc 3.3 follow-up.
- **Final web chrome sheets use the design tokens** (wave 8): `App.vue`,
  `ChatView.vue` and `Composer.vue` — the last large component sheets — moved
  their canonical radii and scale spacing to the existing
  `--radius-*`/`--space-*` tokens (32 value-for-value replacements), so the
  deterministic token test now covers all 17 migrated sheets and bans
  canonical radius/scale-spacing literals there. Token inventory is unchanged
  (93); dark parity untouched; zero visual delta (CSS-only, expansion
  byte-equality verified). Files: the three sheets + `web/tests/tokens.test.ts`.
- **`TWO_BROTHERS_JSON` now means `--json`** (wave 8, contract alignment): the
  env var selects the same single machine-readable output object as a bare
  `--json` (`{task, events, decision, usage, cost, rounds, errors}` on stdout,
  diagnostics on stderr) instead of the retired legacy behavior (the human
  transcript followed by the decision JSON on the last line); it applies to
  `run` (and its `--dry-run` plan) and to each `chat` REPL turn, whose banner
  and blank separators are suppressed in machine modes. Precedence is
  unchanged: `--stream`, `--json-events` and an explicit `--mode print|json`
  win over the env var, explicit flags win over an env `0`/`false`, and the
  env var is not a JSON modifier on `--mode print` (use the `--json` flag
  there). Also fixes the flag-default bug that made the env var inert through
  the CLI (`argsToConfigArgs` no longer forwards a default `json: false`).
  `PROTOCOL.md` §7's env row is updated; no envelope or JSON-Schema change,
  and `Config.jsonOut` parsing stays stable for embedders. Migration: parse the
  new object's `decision` key, or use `--mode print` for the decision text /
  `--mode print --json` for the decision-only object. Tests:
  `tests/printmode.test.ts` (+5), `tests/cli.test.ts` (+1 spawned-CLI parity).
- **Remaining web chrome sheets use the design tokens** (wave 7): nine more
  component sheets (`CommandPalette`, `ToolActivity`, `ApprovalCard`,
  `UsageFooter`, `ContextMeter`, `PromptAudit`, `CommandResult`,
  `SidebarFooter`, `WorkspaceFinder`) migrated their canonical radii and scale
  spacing to the existing `--radius-*`/`--space-*` tokens (45 value-for-value
  replacements; token inventory unchanged at 93 because every value already
  had a token — no colour literals remained in scope). A new deterministic
  token-test invariant bans canonical radius/scale-spacing literals in the now
  14 migrated sheets; the wave-4 policy keeps genuinely one-off values literal.
- **Shell approvals warn after a denied file change** (wave 6): the
  `RunApprovalBroker` now tracks whether the operator denied a
  write/edit/delete earlier in the same run; a subsequently parked
  `workspace_run_shell` approval appends one bounded caution sentence to its
  existing additive `reason` — "a file change was denied earlier in this run
  — review this command closely" — so the web card, TUI panel, approvals API
  and plugin/MCP consumers all surface it. Display-only: no decision table,
  pair key, denial-cap, session-allow or event-shape change; base reasons
  (including the fixed shell reason) stay byte-identical when no mutation was
  denied, cancellations never arm it, and `readonly`/`allow-all` never park.
  Files: `src/runevents.ts` (`SHELL_DENIED_MUTATION_CAUTION`); tests
  `tests/approvalshellcaution.test.ts` (15).
- **Web composer recall keys fall through when idle** (wave 6): with the
  recall wiring inactive (nothing to recall at the caret), Up/Down are no
  longer `preventDefault`ed — a non-empty single-line draft's ArrowDown now
  performs the textarea's native caret-to-end movement instead of a swallowed
  no-op. Active recall is unchanged (newest-first Up, Down stepping and
  byte-exact draft restore, multiline absolute edges, IME/repeat/modifier/
  selection/picker guards); `classifyComposerRecall` takes an explicit
  `ComposerRecallContext {pickerOpen, recallActive, historyCount}` and returns
  `null` for a pass-through. The hermetic `composer-recall` browser scenario
  additionally asserts the native fall-through in the real UI. Files:
  `web/src/composerKeys.ts`, `web/src/components/Composer.vue`; tests
  `web/tests/composerKeys.test.ts` (+4) and the updated
  `web/tests/recall.test.ts`.
- **Web diff views now consume the semantic diff tokens** (wave 5): the
  admin/changed-file diff chrome in `web/src/components/DiffView.vue` and
  `DiffReview.vue` switched from `--ok`/`--danger` (plus `color-mix` for the
  line fills) to the dedicated `--diff-add-fg`/`--diff-add-bg` and
  `--diff-del-fg`/`--diff-del-bg` tokens. The wave-4 token values had never
  been rendered and were reconciled to the colours the views actually showed
  (`color-mix(in srgb, C 12%, transparent)` ≡ `rgb(C / 12%)`, fg tokens equal
  to the previous intent colours per scheme), so the visual result is
  identical. The provider connect view's redundant caller-side title
  pre-clip was removed now that `renderBox` owns the title budget
  (`inner - 3`). Files: the two components, `web/src/tokens.css`,
  `packages/harness/src/tui/view/provider.ts`. The web `/help` shortcut
  table also gained the composer Up/Down recall gesture
  (`web/src/shortcuts.ts`), closing a discoverability gap in the wave-4
  feature.
- **Hermetic scale/load test suite** (wave 5): new
  `packages/harness/tests/load.test.ts` (5 tests, about 1 s total) covers
  1,500-envelope session resume/restore with dense seq and no re-append, a
  400-block TUI transcript projection bounded to exact height/width with
  in-range paging, a 200-session listing through the in-process `sessions`
  path with stable repeats and no filesystem-handle growth, 8 concurrent
  `RunManager` runs behind a barrier proving genuine concurrency with no
  cross-session mixing, and five repeated compaction rounds keeping exactly
  one summary while the rendered transcript stays bounded and non-growing.
  It asserts bounded behavior, never wall-clock correctness; real-network
  load/fault injection remains a separate open item. The browser E2E suite
  gained the hermetic `composer-recall` scenario (two accepted submissions,
  newest-first Up/Down recall in the real textarea, byte-exact draft
  restore, multiline edge rule, no accidental submit, reload persistence) —
  the suite is now 14 offline scenarios plus the opt-in `real` skip.
- **Approval-mode-aware web composer seat** (wave 4 follow-up): the composer's
  permission status seat now names the effective workspace approval mode from
  `GET /api/settings` — `ask` shows "Ask in app", `readonly` "Read only",
  `edits` "Edits auto" and `allow-all` "Allow all" — each with a truthful
  tooltip instead of always claiming the generic ask behaviour. A backend that
  omits the additive `approval_policy` section still reads as the fail-closed
  `ask` it applies. Files: `web/src/composerStatus.ts`,
  `web/src/components/Composer.vue`; tests:
  `web/tests/composerStatus.test.ts`.
- **Explicit `--provider` provenance** (wave 4, lane D): `resolveConfig`
  now records whether the run-level provider came from an explicit source —
  the `--provider` flag or `TWO_BROTHERS_PROVIDER` — in
  `Config.providerExplicit`. The TUI's provider resolution uses it, so an
  explicitly requested default-valued provider (`--provider openai`) now
  overrides a persisted non-default provider, while an absent flag keeps
  today's behavior (persisted providers survive) and a hand-built `Config`
  without the field keeps the older non-default heuristic. Flags still beat
  env; env-pinned fields are still never persisted. Files:
  `src/config.ts`, `src/tui/providers.ts`. Tests:
  `tests/cliproviderprovenance.test.ts` (10: provenance for flag/env/absent,
  TUI resolution for explicit-default/absent/env/flag>env/hand-built,
  persisted-store load, env-pinned save).
- **Web design-token layer** (wave 4, lane E): the web chrome now reads one
  semantic custom-property layer, `web/src/tokens.css` (imported first by
  `main.ts`): 93 tokens — 45 semantic colour tokens with full light/dark
  parity (surfaces, three text tiers, borders, intent accents incl. the
  senior/junior/operator role colours, diff add/remove, find hits, thinking,
  elevation) and 48 scheme-independent tokens (radii, a rem spacing scale,
  type, duration/easing, focus-ring geometry, layout contract). The dark
  palette still ships twice (prefers-color-scheme and the pinned
  `data-theme='dark'`) and a new deterministic test pins the two blocks
  identical. `style.css` and the owned chrome components (Sidebar,
  SessionGroup, SessionRow, WelcomeHero) were migrated to the tokens
  (literal radii/spacing/focus-ring values → `var(--token)`); no colour
  literal remains in those sheets and the change is value-for-value — zero
  visual difference (verified by expanding every migrated token back to its
  literal, and the token-copy check in the new test). Naming was translated
  from kimi-code's token layer (MIT reference, see `docs/attribution.md`).
  Files: `web/src/tokens.css` (new), `web/src/style.css`,
  `web/src/main.ts`, the four owned components. Tests:
  `web/tests/tokens.test.ts` (7: reference closure, light + both dark blocks,
  identical dark blocks, colour-literal ban, ordered spacing scale,
  `theme.ts` ↔ token mapping).
- **Human CLI text layout**: `run` (and every `chat` turn) renders the
  transcript as blank-line-separated envelope blocks, rules off the final
  decision with a width-capped `── decision ──` label, renders model prose as
  width-safe Markdown (the TUI's `tui/markdownstyle.ts` renderer; model ANSI and
  control bytes are sanitized before layout), and replaces the terminal
  `tokens:`/`cost:` lines with one compact footer
  (`tokens N in / M out · cache n% · K calls · cost $…`) that appears only when
  usage exists. New pure module `src/clilayout.ts` (layout, footer, width-capped
  rule; it spells no escape sequence of its own), `src/clistyle.ts` gains
  `paintEmphasis`, and generated help tables scale their
  command/flag/variable columns with the terminal width on a TTY (piped output
  keeps the historical 96-column column widths; over-long summaries now wrap
  within that width instead of overflowing it).
  Piped/`NO_COLOR` text stays plain and `stripAnsi(colored) === plain` still
  holds; the machine modes (`--json`, `--json-events`, `--stream`,
  `--mode print`, `--dry-run`) are byte-identical and keep their legacy
  `tokens:`/`cost:` diagnostics on stderr. Tests: `tests/clistyle.test.ts` (22),
  `tests/cli.test.ts` (20), and the hermetic CLI E2E human anchors.
- **TUI polish**: the palette and help overlays paint their inner rows through
  the theme (headers, chords, descriptions, group labels, unavailable rows, and
  the selected row as one inverse bar), so they follow the app's palette while
  `plainTheme` output stays byte-identical; the composer's duplicate
  `MODE … SENIOR … JUNIOR …` meta row is gone (the two-line status bar is the
  single source for mode and models); a transcript window that starts inside a
  block marks the cut with a dim `⋯` in the label gutter (width-safe, the only
  plain-theme byte change); and the status-bar hint segment moved up in
  priority (activity → hints → context → tokens → cache → cost → elapsed →
  settings warning), so `Ctrl+T expand tool` and the default hints appear at
  ordinary widths (~120 columns). TUI suites: 301 tests.
- **TUI folded tool-result previews by visual rows**: a collapsed tool row
  now keeps the first `maxToolRows` (default 6) visual rows after width-aware
  wrapping instead of raw logical lines, so one long line cannot fill the
  screen; the `… +N more lines` marker counts hidden visual rows. `Ctrl+T`
  still toggles the most recent result between the preview and its complete
  text; expansion remains per tool row, and the model keeps the full result.
  The visual-row truncation follows pi's `visual-truncate.ts` (coding-agent
  `modes/interactive/components/`, MIT, Copyright (c) 2025 Mario Zechner);
  reimplemented locally with no substantial block copied, so the NOTICE files
  are unchanged. Tests: `tests/tuivisualmodel.test.ts`.
- **Quieter, simpler conversation view**: per-model-call prompt-audit
  annotations are developer information and are hidden from the transcript by
  default — a new persisted device preference (`showPromptAudits`, versioned
  key `two-brothers.ui-prefs.v1`) is exposed as Settings → Advanced →
  `Show prompt audits in the conversation`, and when off the rows are absent
  from the DOM (no gaps, not reachable by find/scroll). The live **Thinking**
  row now starts folded and never auto-opens when the reply begins — the
  reader expands it. The operator's messages read **You** everywhere visible
  (bubble header and avatar, search/palette role hints, approval
  "awaiting you", status dialog, welcome copy), while the internal speaker id
  stays `operator`. Pure modules `web/src/uiPrefs.ts` and the new
  `chat.ts` speaker-label helpers; tests `web/tests/uiPrefs.test.ts` +
  `web/tests/chat.test.ts` (web 201/201), and the browser E2E role
  expectations follow the new label.

### Security

- **Server local-request guards**: while every binding is loopback,
  requests with a non-loopback `Host` header (DNS-rebinding defense) and
  state-changing requests with a non-local browser `Origin` are refused
  with 403; binding a non-loopback address logs a warning that the guards
  are off. Session routes accept only flattened `.jsonl` names.
  Tests: `tests/security.test.ts`.
- **`run_shell` timeout clamp**: model-supplied timeouts are clamped to
  1–600 s (default stays 30 s; non-positive means no timer), so a huge
  model-invented value cannot park a run.

### Fixed

- **fspick dialog settlement on Node 22**: the timeout, kill and abort
  fallbacks in `src/fspick.ts` now stay referenced until `finish()` clears
  them instead of being `unref`'d, so Node 22 can no longer cancel the
  timeout/abort tests before they settle (`tests/fspick.test.ts`).
- **TUI rewind startup after a restored compaction summary**: the rewind tests
  now accept summary-first startup (`SUMMARY context compacted`) as well as
  the welcome screen when a session resumes from a compaction summary, so
  `tests/tuirewind.test.ts` exercises the real startup order instead of
  timing out on the welcome marker.
- **TUI provider connect view at narrow widths** (wave 4, lane D): the
  dialog's box title could widen the top border by one column at very narrow
  terminals because `renderBox` decorates and clips it only to the inner
  width. The title is now clipped to the real budget (with an ellipsis) and
  omitted when there is no room, so frames at 20/25/29 columns keep every
  row within the terminal width; tests extend `tests/tuiproviders.test.ts`.
- **Settings → Appearance cards collapsed under Compact density**: the
  global compact-density rule targeting the sidebar footer's `.theme-option`
  switch also matched the Appearance dialog's cards (same class name), so with
  Compact active every card was forced to 24px and its labels/descriptions
  overflowed the border. The Appearance section now uses its own
  `.appearance-*` classes and the density rule is scoped to
  `html[data-density='compact'] .sidebar .theme-option`; a browser-E2E
  `appearance-density` scenario pins the card geometry in both densities and
  the preference across a reload.
- **Manual compaction/run mutual exclusion** (audit P1): `POST
  /api/sessions/{name}/compact` now reserves the session synchronously before
  the summarizer call and releases it in `finally`; run submission for a
  session being compacted is a 409 that creates nothing. Previously a run
  accepted during the summarizer window could have its envelopes dropped by
  the compaction rewrite (lost task line, non-dense `seq`). Two concurrent
  compacts are also serialized (one 200, one 409).
- **Compact route honesty**: the manual budgets derive from the resolved run
  config when `ServerOptions.compaction` is unset (serve-level `--compact-*`
  and `TWO_BROTHERS_COMPACT*` now apply); a client disconnect aborts the
  provider call (internal 499, no fake 502, no unhandled rejection); a corrupt
  session file is a stable 422 without leaking paths.
- **Typed non-ASCII aliases**: the web and the TUI no longer submit/run a
  typed `/目标 …`-style line (the shared ASCII slash parser can never resolve
  it) — they show a notice naming the canonical spelling and keep the draft.
- **Compaction summaries render neutrally**: the web transcript projects a
  `<summary>…</summary>` envelope as a quiet "Context compacted" system
  activity (collapsible, clipped, excluded from find/copy), and the TUI shows
  it as a dim `SUMMARY` block — never as an operator message; a resumed
  compacted session seeds the same marker in the TUI.
- **Web `/mode <arg>` and compaction lock**: typed `/mode consult|work`
  applies the composer mode (invalid/missing shows the usage and submits
  nothing), and the composer is honestly locked while a compaction runs.
- **Web workspace (UI shipped in the tarball)**: accessibility and
  keyboard-focus improvements across the chat, sidebar, composer, and
  Settings dialog, plus visible summaries of the effective per-role
  settings.
- **Web tooling**: `vue-tsc` pinned to `~3.0.2`, eliminating the minimatch
  advisory; `npm run build` keeps passing. A follow-up bump to 3.3 is
  tracked in `docs/backlog.md`.
- **Legacy SSE endpoint**: `GET /api/stream?session=<name>` now sends the
  standard SSE headers (`Content-Type: text/event-stream`,
  `Cache-Control: no-cache`, `X-Accel-Buffering: no`), so proxies and
  EventSource clients treat the legacy tail as a proper event stream.
- **Installed CLI entry**: POSIX/npm `.bin` symlinks now resolve real paths
  correctly (`isCliEntry` compares canonical paths on both sides), so an
  installed `two-brothers` executes instead of silently exiting without
  output; regression coverage included.
- **Docs: the read-only consult claim now matches the actual belt** (built-in
  mutations excluded; role-scoped MCP/plugin tools may mutate): the reference
  no longer calls the consult belt read-only. It excludes the harness's own
  workspace mutation tools (write/edit/delete/shell), while role-scoped
  (`shared`/`senior`/`junior`) MCP and plugin tools remain in it and may
  mutate through their handlers; approval prompts cover the built-in
  mutation/shell paths, not those tools.

### Added

- **Degraded reviews are visible**: a review reply that fails the strict payload
  check and its one repair re-ask still degrades fail-soft to the tolerant
  boundary's default verdict (`accept` when nothing usable survives; a
  `verdict` the reply did emit can survive sanitize, e.g. `revise`) — unchanged
  behavior, never a run error, the existing
  `unstructured model reply for review` entry still fires once — but the
  degradation is no longer silent to machine consumers. The run records it on
  its state and exposes the additive `HarnessResult.reviewDegraded?: boolean`
  — present only when the run's FINAL review was degraded, so a degraded review
  followed by a clean revised review that completes the run omits it and a clean
  run's result stays byte-identical. One additive typed runtime event
  `{type: "review_degraded", round, verdict}` is emitted per degraded review
  (the `auto_route`/`steering_dropped` pattern: the run manager stamps
  `run_id`/`at` and the sidecar replay needs no extra code), and the flag
  surfaces as `review_degraded` in the CLI `--json`/`--mode json` object and as
  `reviewDegraded` on the `--stream` `result` record — both omitted when clean.
  No protocol envelope, schema or session-format change; no new runtime
  dependencies. Tests: `tests/reviewdegraded.test.ts`.
- **Fresh tasks are no longer swallowed by the same-task dedupe:**
  `harness.run` dropped a submitted task whenever an identical `user`/`message`
  envelope already existed anywhere in the context, so an operator repeating a
  prompt (including a second identical `serve` submission) silently got no new
  turn. The new additive `HarnessOptions.dedupeInitialTask` (default `false`)
  makes `run` always append the task envelope; `true` keeps the historical
  check and is wired only where the context already legitimately carries the
  task — `run`/`chat` on `--resume` (the loaded session) and the TUI's
  attachment pre-append path. `serve` keeps the default, so a repeated prompt
  creates a real new envelope, and `renderTranscript`'s `[[TASK]]` marker still
  wraps the first user message. Tests: `tests/graph.test.ts`,
  `tests/session.test.ts`.
- **PATCH can bind a workspace to an existing session:** `PATCH
  /api/sessions/{name}` now accepts `{title?, workspace_id?}` (at least one
  field). `title` keeps the historical rename contract; `workspace_id` must
  name a registered workspace (the persisted sidecar link is set, so
  later runs that omit the id inherit it) and `workspace_id: null` clears the
  link (the key is removed). Unknown ids are a 400 `unknown workspace_id`, a
  blank id/title a 400, an unknown session a 404. Existing title-only clients
  keep their exact behavior. Tests: `tests/sessionworkspacepatch.test.ts`.
- **Web chat decision layout:** a final decision now opens its own group, so
  its `DECISION` chip (and a verdict chip, when present) rides the speaker/time
  header line inline instead of a chip row boxed inside the bubble; the
  decision body loses its accent card (no fill, border or horizontal padding)
  and spans the full transcript column, marked only by a quiet token-coloured
  rule under the header, with `Details`/copy/quote as compact controls under
  the text. Grouping for every other kind is unchanged and the
  `.bubble-highlight` class stays on the article. Tests:
  `web/tests/chat.test.ts`, `e2e/run.mjs` (`chat`, `real`).

## [0.0.1] — 2026-11-04

First public release.

### Added

- **Structured-payload repair + few-shot exemplars** (Wave 4, S1): every
  structured node reply (`consult`, `proposal`, `delegation`,
  `deliverable`, `review`, `decision`) is checked against the strict zod
  schema after the tolerant parse and gets exactly ONE repair re-ask. The
  repair turn is a byte-stable marked `message` envelope from `"user"`
  (`[[REPAIR_REQUEST]]` … `[[/REPAIR_REQUEST]]`) appended to the shared
  context and session JSONL; the retry resends the conversation
  OpenAI-style and a still-bad reply falls back to sanitize + defaults + a
  warning, without touching `--max-rounds`. Each kind's prompt assembly
  appends one tiny strict-valid `PAYLOAD_EXAMPLES` block (code only —
  `shared/prompts.json` stays byte-identical). New exports:
  `REPAIR_REQUEST_PREFIX`, `REPAIR_REQUEST_SUFFIX`, `REPAIR_ISSUE_CHARS`,
  `STRUCTURED_PAYLOAD_KINDS`, `strictPayloadIssues`, `buildRepairRequest`,
  `PAYLOAD_EXAMPLES`. Tests: `tests/payloadrepair.test.ts`.
- **Plugins v2: scopes, hooks, argument validation, options** (Wave 4,
  S2a): `add_tool(name, handler, { description, parameters, scope,
  timeoutMs })` — an explicit `{ scope: "senior" | "junior" }` routes a
  tool to one belt (`effectiveToolScope`; legacy positional `role` and
  scope-less tools stay shared per the 2026-11-03 owner decision);
  `parameters` (the `toolschema.ts` JSON-Schema subset) turns on
  dispatch-time validation (`validateToolArgs`); `ctx.on_hook` registers
  `session_start` / `session_end` / `before_tool_call` / `after_tool_call`
  handlers dispatched fail-soft with monotonic deny (`dispatchHook`,
  `HOOK_NAMES`, `collectHooks`); settings entries may be
  `{path, options}` validated against an optional exported `configSchema`;
  `PluginManager.bindingsFor` returns `{tools, toolsByScope, hooks,
  diagnostics}`, and `GET /api/plugins` gains an additive `diagnostics`
  list. `HarnessOptions.hooks` wires hooks into a run: `before_tool_call`
  may rewrite args or deny (a `blocked` tool result carrying the denial
  text), `after_tool_call` may rewrite the result, session hooks bracket
  the run. Tests: `tests/plugincore.test.ts`, `tests/integration.test.ts`.
- **Skills** (Wave 4, S2b + integration): `src/skills.ts` discovers
  `SKILL.md` trees and loose `.md` files (`discoverSkills`, hand-rolled
  frontmatter with `name`/`description`/`scope`/`tools`, fail-soft
  diagnostics), renders the pi-style `## Available skills` section per
  role (`renderSkillsSection`) and a `<skill name="…">` body block
  (`renderSkillBody`). `HarnessOptions.skills` adds the section plus one
  invocation line to a role's assembled prompt only when that role has
  skills (prompt bytes unchanged otherwise). CLI roots: repeatable
  `--skills-dir`, `TWO_BROTHERS_SKILLS_DIR` (OS path list),
  `<cwd>/skills`, `~/.two-brothers/skills`; the server serves metadata
  (never bodies) at `GET /api/skills`. Tests: `tests/skills.test.ts`,
  `tests/integration.test.ts`.
- **Seeded provider presets + onboarding commands** (Wave 4, S2d +
  integration): `src/presets.ts` (openai, deepseek, anthropic, gemini,
  openrouter, lmstudio, custom — env-var key NAMES only, never literals),
  `mergeSeedPresets` (stored presets override seeds by name),
  `presetById`, `presetApiKey`. The server lists the merged table at
  `GET /api/providers` (masking unchanged, `api_key_set` reflects env-backed
  keys), accepts seed ids as `provider_ref`, and materializes a stored
  override when a seed is edited. New CLI: `models --base-url <url>
  [--api-key|--api-key-env]` (`provider.listModels()`) and `onboard`
  (`--preset`, interactive or `--non-interactive`, piped-stdin safe).
  Tests: `tests/presets.test.ts`, `tests/cliergonomics.test.ts`,
  `tests/integration.test.ts`.
- **Cost estimation** (Wave 4, S2d): `src/cost.ts` — `MODEL_PRICES`
  (USD per 1M tokens), `priceForModel` (exact, last `/` segment, longest
  prefix), `estimateCost` (null for unknown models). `run` prints a
  `cost:` line when both roles share one priced model; `--mode json`
  carries `cost`.
- **`--max-tokens` output caps** (Wave 4, S2d + integration):
  `Config.maxTokens` (env `TWO_BROTHERS_MAX_TOKENS`) plus per-role
  overrides (`maxTokensForRole`); forwarded to OpenAI `max_tokens`,
  Anthropic `max_tokens` and Gemini `maxOutputTokens`, by the CLI's
  providers and by `providerFromEndpoint` (server / preset runs).
- **CLI + server wiring for plugins and skills** (Wave 4, integration):
  `run`/`chat`/`serve` load plugins (`--plugins-dir`, env
  `TWO_BROTHERS_PLUGINS_DIR`, default `<cwd>/plugins`; fail-soft,
  diagnostics only under `--verbose`), merge `toolsByScope` into the run's
  `toolScopes`, pass hooks into `HarnessOptions`, and build the skills
  catalog; the server uses `bindingsFor`, hands hooks + skills to every
  run, serves `GET /api/skills`, and applies per-plugin options with
  `setSettings` before reloading. New public exports for all four lanes;
  `tests/run-all.ts` registers every suite, with the hermetic
  `tests/integration.test.ts` covering the seams end-to-end.
- **The built web workspace ships in the npm tarball**: `scripts/sync-web.mjs`
  copies the repo's `web/dist` into `<package>/web` (pure Node, no deps), the
  `prepack` hook builds `dist/` and runs it, and `files` includes `web`. The
  server resolves the default static root from the module location — packaged
  `<package>/web` first, then the repo's `web/dist` — so `npx two-brothers
  serve` works without a separate frontend build. `resolveDefaultWebDist` is
  exported for hermetic tests.
- **Token-based compaction accounting** (Wave 3, 3b): compaction budgets
  can now track tokens against a provider's context window instead of
  chars. `estimateTokens(text)` (calibrated zero-dep heuristic, rounded
  up — documented as an estimate); `ProviderConfig.contextWindow`
  (`--context-window`, env `TWO_BROTHERS_CONTEXT_WINDOW`) feeds pi's
  trigger model: fire at `contextWindow - reserveTokens` estimated
  tokens, auto budgets derive in tokens (tail ≤ trigger/2, summary ≤
  trigger/4, reserve default 2000, clamped to half the threshold); the
  overflow→compact-and-retry recovery compacts to token budgets sized
  `contextWindow - reserveTokens` when a window is known. Explicit
  `--compact-threshold-tokens` (env `TWO_BROTHERS_COMPACT_THRESHOLD_TOKENS`)
  forces token mode with a custom threshold. With no window/threshold
  configured, today's char behavior runs unchanged (full back-compat —
  `--compact-threshold <chars>` keeps char semantics; serialization caps
  stay char-based as output shaping). New exports: `estimateTokens`,
  `selectCutPointTokens`, `CompactionUnit`, `compactionUnit`,
  `CompactionBudgets`, `compactionBudgets`, `compactionTriggerTokens`,
  `DEFAULT_RESERVE_TOKENS`, `DEFAULT_KEEP_RECENT_TOKENS`. Tests:
  `tests/compactiontokens.test.ts` (estimator rows, token trigger,
  budget derivation, reserve clamp, overflow recovery in token mode,
  char back-compat).
- **Multi-provider adapters** (Wave 3, W3-2): Anthropic Messages and
  Google Gemini adapters behind the existing `Provider` interface —
  `kind` (`openai-compatible`/`anthropic`/`google`) selects the wire
  adapter per role via `--provider-kind`/`--senior-kind`/`--junior-kind`
  (env `TWO_BROTHERS_PROVIDER_KIND`, `TWO_BROTHERS_SENIOR_KIND`,
  `TWO_BROTHERS_JUNIOR_KIND`), and on the server path a preset's `kind`
  rides `RoleEndpoint` to the adapter (kind pairs with a borrowed
  baseUrl only). Adapter errors classify through the Wave-2 registry
  (Anthropic `overloaded`/`rate_limit`/`api_error`, Google
  `RESOURCE_EXHAUSTED`/`UNAVAILABLE`/etc. retryable; rejected/auth rows
  fatal; overflow shapes → `ProviderContextOverflowError`); usage maps
  per family incl. Anthropic cache-read and Gemini cached-content math.
  `tests/adapters.test.ts` — 29 hermetic stub-fetch tests; the
  OpenAI-compatible path stays byte-stable.
- **Plugins shared by default** (Wave 3, W3-1): when a plugin is added
  it works for both brothers — plugin tools always join the shared
  scope; settings carry one top-level `plugins: string[]` (legacy
  per-role shapes and `TWO_BROTHERS_PLUGINS_SENIOR`/`_JUNIOR` merge
  fail-soft and are never persisted); the web SettingsDialog has a
  single Plugins multi-select. Per-role scoping is a documented future
  refinement.
- **Structured prompt sections + per-call prompt audit** (Wave 2, B2):
  `assembleSystemPrompt(base, tools)` appends pi-style `## Available
  tools` (the call's actual model-facing belt — MCP namespacing applied,
  one line per tool; explicit "You have no tools; answer from the
  transcript." when empty) and `## Using tools` directives to each role's
  base prompt, assembled in code — `shared/prompts.json` stays
  byte-identical; the work-mode junior's deliverable message carries a
  delegation directive after the byte-stable transcript. Every provider
  request records a `PromptAuditEntry` (role, node kind, section names,
  tool names, system/user char lengths — never prompt bodies) on
  `HarnessResult.promptAudits`; `--verbose` prints the trail. Motivated
  by a real-model LM Studio finding: with no tool mentions in prompts a
  small-model junior improvised workspace facts; with sections it either
  uses its tools or reports their absence.
- **Per-call prompt audits on the wire** (Wave 2, B2 follow-up): the
  audit entry is now also a typed runtime event — `RuntimeEvent` gains
  `prompt_audit` (additive; payload identical to `PromptAuditEntry` plus
  the usual `run_id`/`at`), emitted immediately before every provider
  call. `GET /api/runs/{id}/events` streams it live (the event store and
  its sidecar need no shape change; protocol envelopes and the protocol
  schema are untouched), and the web workspace's activity timeline shows
  a collapsible per-call row (role, node kind, section/tool counts, char
  lengths, name lists on expand). Tests: unit in
  `tests/promptsections.test.ts`, SSE in `tests/server.test.ts`, and the
  hermetic `e2e/server-prompt-audit.ts` suite (frame order around the
  tool/approval round, sidecar persistence, `?after=` replay).
- **Provider error classification + Retry-After** (Wave 2, A; port of
  pi-ai's `utils/{retry,provider-retry,overflow}.ts`, MIT): ordered
  `PROVIDER_ERROR_REGISTRY` — 408/409/429/5xx and transport wording
  retry; other 4xx, quota/billing exhaustion, context overflow and
  unclassified errors fail fast with the provider's message instead of
  burning the retry budget. A retryable response's `Retry-After`
  (delta-seconds or HTTP-date, capped at 120 s) replaces that attempt's
  fixed backoff. `ProviderContextOverflowError` (never retried) on
  overflow-shaped payloads. Retry contract otherwise unchanged (6
  retries, 2/4/8/16/30 s cap, abort-aware waits). New public exports
  including the registry, classifiers and `parseRetryAfterSeconds`.
- **Web-run status contract** (Wave 2, A): `RunManager` emits
  `run_status: waiting` when a run parks on an operator approval and
  `run_status: running` on resolution (cause event first) over SSE;
  `RunRecord` carries `mode` (request mode or resolved config default);
  `GET /api/runs/{id}` falls back to a sorted sidecar scan and rebuilds
  a minimal terminal record from `run_end` + `run_error`, so a failed
  run's error survives a backend restart. The web UI's polling
  workarounds were dropped on top of this contract (probe poll and
  client-side waiting patches removed; retry reuses the recorded mode).
- **Robust workspace edits + per-file mutation queue** (Wave 2, A; port
  of pi's `edit-diff.ts` + `file-mutation-queue.ts`, MIT): three-tier
  edit matching (byte-exact → normalized LF/NFKC/trailing-whitespace/
  Unicode-punctuation view → indentation-flexible whole-line blocks with
  re-based replacement), BOM and line-ending style preserved, ambiguous
  matches fail with line-numbered errors unless `replace_all`;
  write/edit/delete serialize through a module-level promise queue keyed
  by realpath (call order, symlink-aware, Windows case-folded); reads
  never take the queue.
- **Context compaction v2** (Wave 2, B1; pi port): split-payload cuts —
  an oversized envelope is serialized head+tail with an explicit
  middle-truncation marker, so a single huge delegation can no longer
  make a session uncompactable; incremental `<previous-summary>`
  chaining under pi's verbatim update prompt when re-compacting; reserve
  margin in the auto trigger (`reserveChars`, default 8000, clamped to
  half the threshold) so a post-compaction reply has headroom; overflow
  → compact-and-retry — a `ProviderContextOverflowError` from chat or
  tool calls compacts once and retries; a second overflow propagates.
  New exports: `selectCutPoint`, `compactionTriggerChars`,
  `compactionSummaryText`, `DEFAULT_RESERVE_CHARS`,
  `UPDATE_SUMMARIZATION_PROMPT`, `SerializeOptions`.
- **MCP hardening** (Wave 2, A): model-facing tool names are namespaced
  `mcp__<server>__<tool>` (sanitized, 64-char cap, stable sha256 suffix
  on truncation/collision; wire calls keep raw names) with a readable
  `server/tool` display mapping; results clipped to 20 KiB with the
  shared truncation marker; per-call timeout (60 s default, per-server
  `timeoutMs` override).
- **CLI first-run UX (modern-CLI conventions):** bare `two-brothers` on an
  interactive terminal drops straight into the `chat` REPL (piped/CI
  invocations still get the usage screen); `help`, `--help`, and `-h` print
  usage with exit 0; the REPL greets with the resolved provider/model/base
  URL per role and accepts `/help`, `/config`, `/exit`, `/quit` (the REPL
  loop reads stdin via async iteration, so piped scripts can drive it — the
  old question-per-line loop dropped lines that arrived mid-run).
- **Streaming run events + `run --stream`** (Wave 4, S3a): `src/runstream.ts`
  adds the in-process run stream — `StreamEvent` (`run_status`
  started/completed/failed/cancelled, one `envelope` per appended envelope,
  `repair`, `tool_call`/`tool_result` with `ok`/`error`/`blocked`, and a
  terminal `result` summary of decision + usage + warning count + session
  file) with `HarnessOptions.onStreamEvent` as the sink (named apart from
  the existing `onEvent` `RuntimeEvent` hook; the server SSE path and
  `onEnvelope` are untouched). Emission is fail-soft: a throwing consumer
  never changes a run's outcome. `toNdjsonLine` serializes one record per
  line under the dsh §R3 bounds — a field over `STREAM_FIELD_CHARS`
  (8192 chars) becomes `<clipped N chars>`, and a line over
  `STREAM_LINE_CHARS` (32768 chars) has its longest fields clipped until
  it fits (chars, not bytes — documented divergence). CLI `run --stream`
  prints those lines as events arrive and exits 0/1 per the usual status
  semantics; the human summary and cost line are suppressed (the `result`
  record carries usage, so consumers call `estimateCost`). `--stream` is
  its own output mode and exits 2 when combined with `--json`,
  `--json-events` or `--mode print|json`. New exports: `StreamEvent`,
  `HarnessResultSummary`, `toNdjsonLine`, `STREAM_FIELD_CHARS`,
  `STREAM_LINE_CHARS`, `clippedMarker`, the five record interfaces and
  their status unions. Tests: `tests/streaming.test.ts`. No new runtime
  deps.
- **Approval-deny repeat cap** (consumer-journey fix, 2026-11-04): a run
  tracks denied `(action, target)` pairs for the workspace mutation tools
  (`write` / `edit` / `delete` / `shell`). Once the operator has denied the
  same pair `APPROVAL_DENY_LIMIT` (2) times, the next identical request is
  auto-denied in the harness's tool path without invoking the workspace's
  `PermissionManager` broker, so a stubborn model cannot park a run in
  `waiting` indefinitely. Different targets and actions still reach the
  operator. The auto-denial reuses the workspace's `status: "denied"`
  representation (plus additive `auto_denied: true` and an explanatory
  `error`; `tool_completed` status `denied`, stream `tool_result` status
  `error`). Tracking is per run — a fresh `run()` starts with an empty map.
  New exports: `APPROVAL_DENY_LIMIT`, `approvalPair`. Tests:
  `tests/approvaldeny.test.ts`.
- **Provider timeout diagnostics** (consumer-journey fix, 2026-11-04):
  `BaseHttpProvider` emits ONE `[warn] provider attempt timed out after
  Ns; retrying (attempt k/n) — consider --timeout for slow models` line per
  timed-out attempt that will be retried, capped at
  `MAX_TIMEOUT_WARNINGS` (3) per provider instance. The sink is
  `ProviderConfig.onWarning` (default `console.error`: stderr only, so
  stdout stays parseable under `--mode json` / `--json` / `--stream`); the
  CLI passes `CliIO.error` through a three-per-run cap, so the warning
  appears WITHOUT `--verbose`. `ProviderTimeoutError` is the new typed
  per-attempt timeout (retryable; message unchanged). `serve --help` now
  documents `--timeout` and its retry warning. Tests:
  `tests/providerwarnings.test.ts`.
- **`GET /api/runs/{id}` rebuild marker** (consumer-journey fix,
  2026-11-04): a record rebuilt from the runtime sidecar after a backend
  restart carries the additive `"rebuilt": true` field; live in-memory
  records omit it, so the web UI can explain its blank `task` / `mode`
  fields. Tests: `tests/server.test.ts` (sidecar recovery section).
- **Plugin-contributed MCP servers** (research note
  `plugins-pi.md` R6): a plugin can now bring its own MCP server.
  `PluginContext.add_mcp_server(name, config)` records a declaration shaped
  exactly like one `--mcp-config` `mcpServers` entry (stdio
  `command`/`args`/`env`/`cwd` or streamable-HTTP `url`/`headers`, plus the
  optional per-server `role` — default `junior` — and `timeoutMs`); an
  exported `mcpServers` object on the plugin module is the declarative
  alternative and is ingested by `loadPlugins`. Both paths feed one
  per-context registry, and bad names/configs become diagnostics, never
  throws. New exports: `PluginMcpServer`,
  `collectPluginMcpServers`, `PluginBindings.mcpServers`,
  `LoadedPlugin.mcpServers`, `mergeMcpConfig`,
  `McpConfigFileShape`, `isValidMcpServerName`, `mcpServerSpecIssue`
  (`src/mcp.ts`): a configured entry wins a name collision, then the first
  plugin to contribute the name; collisions are reported. The merged
  `{mcpServers}` feeds `loadMcpTools` unchanged, so `mcp__<server>__<tool>`
  namespacing, the 20 KiB result clip and per-server role routing are
  untouched. Library level only — CLI/server wiring is a follow-up. Tests:
  `tests/pluginmcp.test.ts`. No new runtime deps.
- **Skill invocation** (Wave 4, S2b follow-up): the advertised
  `<skill name="…">` grammar now does something. After each structured
  reply is parsed (the `structuredReply` pass, after the payload-repair
  attempt), `deliverSkillRequest` scans the raw reply text for the request
  and appends the skill's markdown as a `message` envelope from `"user"`:
  `<skill-loaded name="…">` … `</skill-loaded>` (kimi-code's delivery
  convention; the body is used directly so it is not double-wrapped in
  `renderSkillBody`'s `<skill>` element). The envelope rides the ordinary
  append path — dense `seq`, session JSONL, `onEnvelope`, "Context events:"
  — so no new stream/runtime event types exist. Guards: at most three
  deliveries per run, each skill at most once, only catalog skills visible
  to the acting role (`shared` or the role's own scope), unknown names
  inject nothing, and the pass never throws. The node's own outcome is
  unchanged: the payload was parsed before delivery, which only enriches
  later turns. Tests: `tests/skillinvoke.test.ts`. No new runtime deps.
- **Token streaming** (Wave 4, provider lane): providers can now stream
  their reply as it is generated. `Provider.chat` gains an optional fourth
  argument (`ChatOptions { onDelta }`), and `ToolChatOptions` extends it, so
  `chatWithTools` streams too. When `onDelta` is set, each adapter requests
  the provider's SSE stream and calls the sink once per TEXT delta, in
  arrival order: OpenAI-compatible sends `stream: true` +
  `stream_options.include_usage` (deltas from `choices[0].delta.content`,
  usage from the final chunk), Anthropic sends `stream: true`
  (`content_block_delta` text, `message_start` + `message_delta` usage,
  `message_stop`), Gemini switches to
  `:streamGenerateContent?alt=sse` (`parts[].text` +
  `usageMetadata`; auth stays the `x-goog-api-key` header). Tool-call
  fragments reassemble per family. The resolved value, usage accounting and
  the retry loop are unchanged — the stream is assembled into the same
  response shape the non-streaming path parses. The per-attempt
  `AbortController` timeout bounds the WHOLE stream, and a mid-stream
  transport failure is classified by the existing
  `PROVIDER_ERROR_REGISTRY` (retryable transport wording) with deltas
  already delivered staying delivered. With no `onDelta` the request is
  byte-identical to before. `runstream.ts` gains
  `TokenStreamEvent` (`{type: "token", role, delta, at}`), and
  `HarnessOptions.streamTokens` (default false; active only with
  `onStreamEvent`) threads one delta sink through every role call —
  plain `chat`, the repair re-ask and the tool loop — so `token` records
  are additive to the existing envelope/lifecycle records. A giant delta is
  are clipped by `toNdjsonLine` like any field. New types/helpers:
  `ChatOptions`, `TokenStreamEvent`, `MOCK_DELTA_CHARS`,
  `emitMockDeltas` (`MockProvider` fakes a chunked stream when asked).
  Tests: `tests/streamingtokens.test.ts`. No new runtime deps.
- **TUI: a zero-dependency full-screen chat** (Wave 5, TUI lane):
  `two-brothers tui [task]` opens an alternate-screen chat over the same
  harness (`mock` or real providers), with a header bar, a bottom-anchored
  transcript, an input line and a status bar. The split keeps the tested
  core pure: `src/tui/render.ts` has no I/O (`wrapLine` colors by line
  kind without counting ANSI width, `renderFrame` windows wrapped rows
  from the bottom with `scrollOffset`, and same-state renders are
  byte-identical); `src/tui/terminal.ts` is a thin driver
  (alternate screen, cursor visibility, raw keypresses via
  `readline.emitKeypressEvents`, and `isTtyOk`) that refuses a non-TTY
  stdin; `src/tui/app.ts` owns the state machine and the per-turn harness
  construction (same config/session/plugin/MCP/hook/skill/compaction path
  as `chat`). Keys: Enter sends, Backspace edits, PgUp/PgDn scroll,
  Esc/Ctrl+C twice quits after a confirm hint. Slash input reuses
  `commands.ts` (`/help`, `/commands`, `/mode consult|work`, `/exit`, plus
  discovered commands); `--stream-tokens` appends token deltas in place,
  and `run_status` completed/failed updates the status bar. A piped stdin
  exits 2 with a clean message and no escape bytes. New exports:
  `renderFrame`, `wrapLine`, `pushLine`, `appendText`, `KIND_STYLE`,
  `RESET`, `ANSI`; `reduceStreamEvent`, `resolveTuiInput`,
  `envelopeToLine`, `runTuiApp`, `isTtyOk`, `createTerminal`. Tests:
  `tests/tui.test.ts`. No new runtime deps.
- **Wiring: slash commands in chat REPL, `--stream-tokens`, plugin-MCP
  merge in run/chat/serve, `GET /api/commands`** (Wave 5, wiring lane):
  the polish-wave modules are reachable from the product surface —
  the chat REPL dispatches `/name args` through `matchCommand` /
  `expandCommand` (a command's `mode` overrides that turn only; an unknown
  name is a hint, never a task), `run --stream --stream-tokens` emits
  `token` NDJSON records, `run`/`chat`/`serve` merge plugin-contributed MCP
  servers under `--mcp-config` (`mergeMcpConfig`, plugin tool scopes fold
  into `toolScopes`, `serve` closes the MCP client in a `finally`), and
  the server serves command metadata at `GET /api/commands`. The TUI lane
  reuses the same command catalog and token stream. Tests:
  `tests/cliwiring.test.ts`, `tests/pluginmcp.test.ts`,
  `tests/apicommands.test.ts`, `tests/tui.test.ts`.

### Changed

- **Plugins are shared by default** (owner decision 2026-11-03): every
  plugin tool joins the `shared` `toolScopes` scope, so both the senior
  verify slice and the junior belt receive it. Settings carry one shared
  top-level `plugins: string[]` list (persisted in `sessions/settings.json`
  and used by the single plugins multi-select in the Settings dialog).
  Legacy per-role sections (`{"senior": [...], "junior": [...]}`) and
  legacy top-level `plugins_senior`/`plugins_junior` keys are merged on
  read (dedup, order preserved) and dropped on the next save; the
  deprecated `TWO_BROTHERS_PLUGINS_SENIOR`/`_JUNIOR` env vars stay
  accepted as additive aliases merged into the shared set (never
  persisted). `PluginManager.toolsFor` now takes
  `(activeNames, workspace)`; `ctx.add_tool`'s `role` argument is still
  accepted for plugin-source compatibility but no longer scopes
  assignment, and `GET /api/plugins` reports `roles: ["shared"]`.
  `PUT /api/settings` still accepts the legacy per-role object (merged),
  so older clients/scripts keep working. Per-role plugin scoping is
  recorded as a future refinement in `docs/develop/BACKLOG.md`.
- **Bare `run --json` is an output mode, not a print-mode modifier**
  (consumer-journey fix, 2026-11-04): `--json` without an explicit
  `--mode print|json` now selects the machine-readable `--mode json`
  object (`{task, events, decision, usage, cost, rounds, errors}`) instead
  of printing the human transcript plus one final decision line. An
  explicit `--mode print --json` still narrows print mode to the decision
  object, and `--json` keeps composing with a cooperation mode
  (`--mode work --json`). `--help` documents `--json` on its own line
  instead of grouping it with `--verbose` under the print-mode note. The
  `TWO_BROTHERS_JSON` env var keeps its `PROTOCOL.md` contract (print the
  final decision as JSON on the last line) — only the flag changed.

## 0.1.0-dev - 2026-11-02 (unpublished)

Unpublished pre-publication numbering for the TypeScript port; the same code
shipped as `0.0.1` on 2026-11-04. Kept for the record, not a published
version.

### Added

- **Core + execution tier ported from the Python implementation**
  (`python/two_brothers/`) to a publishable TypeScript npm package:
  protocol envelopes with tolerant `parse_model_output` → strict zod
  validation → sanitizing bridge; byte-stable transcript rendering
  (`[[TASK]]`/`[[/TASK]]`, "Context events:"); JSONL session store with
  flush-per-append, dense `seq`, and resume without re-appending history.
- **Provider layer:** mock provider at parity with Python, plus an
  OpenAI-compatible `fetch` client with a harness-owned retry loop
  (exponential backoff 2/4/8/16/30 s), abort-aware cancellation, per-attempt
  timeout, and usage tracking (input/output/cached tokens, model-call count).
- **Cooperation state machine** (`harness.ts`): senior consult → junior
  answer/proposal → senior verify (read-only tool slice) → senior review →
  junior revise loop → senior decision; confined workspace tools
  (read/list/search/write/edit/delete with unified diffs, symlink-aware root
  confinement), fail-closed permission manager with an operator approval
  broker, bounded cancellable shell runner (process-tree kill on Windows and
  POSIX); `tool:`/`verify:` evidence and usage snapshot in payloads.
- **CLI parity** (`run`/`chat`/`sessions`/`selftest`/`serve`) from the built
  `dist/`, byte-identical mock output vs the Python CLI including the
  `tokens:` usage footer; shebang-verified `two-brothers` bin.
- **Product shell** (server/runtime/settings tier, no new runtime deps):
  settings + secret stores (`settings_store.ts`, `secretbox.ts`; per-role +
  provider-preset persistence, DPAPI/`plain1:` sealed API keys, env-pinned
  values never persisted); worker-pool run manager with typed events,
  same-session serialization, cooperative stop, and JSONL runtime event
  sidecars; FastAPI-compatible HTTP + SSE server on plain `node:http`
  (sessions CRUD, background runs, mid-stream approvals, `/api/fs/browse`,
  static serving with SPA fallback); workspace registry + metadata sidecars.
- **MCP tool loading** (`mcp.ts`) on `@earendil-works/pi-mcp` with
  role-scoped server assignment (`shared`/`senior`/`junior`) feeding the
  tool-scope registry.
- **Context compaction** (`compaction.ts`) — pi-durable's algorithm
  ported onto the envelope format: cut-point selection that never loses
  the original task, plain-text transcript serialization (2000-char
  entry cap), and pi's pinned structured-summary prompt. Auto trigger
  when the rendered context passes `--compact-threshold <chars>` (with
  capped budgets so a compacted context lands under the threshold),
  one-shot `--compact`, `--compact-keep-recent <chars>` verbatim tail
  (default 40000), `TWO_BROTHERS_COMPACT*` env vars. The summary is
  produced by the configured provider (senior by default) and carried as
  a clearly-marked `message` envelope, so protocol envelopes and the
  session JSONL shape stay byte-valid; compacted sessions resume through
  the new temp-file + rename `SessionStore.rewrite()`. Fail-soft by
  contract: a summarization failure logs a warning and keeps the full
  context. Python has no compaction — a documented TS-first divergence.
- **E2E suites** (`e2e/`): connection probe, consult, work-with-approvals,
  resume, Python-parity, and server-over-HTTP suites — hermetic with a mock
  provider, SKIPs cleanly when the real-model endpoint is unreachable, and
  green against LM Studio on both the `.ts` sources and the built `dist/`.
- 313 unit tests on the core tier (+ settings/runtime/server/MCP/plugins/
  compaction coverage), all green; offline selftest is the fast gate.

### Changed

- `typescript/` remains the zero-dependency protocol reference; the
  publishable build is `tsc` → `dist/` (ES2022, Node ≥ 22.19, declarations on).
- `@earendil-works/pi-mcp` exact pin 1.4.0 → 1.5.0 (lockfile-reviewed;
  same `McpTimeoutError` / `McpRequestOptions.timeoutMs` surface; upstream
  fixes OAuth URL-scheme validation and an HTTP error-body leak).

## [0.0.1] - 2026-11-02

Publish preparation for the first npm release (supply-chain hardening, after
earendil-works/pi, MIT):

### Added

- `scripts/check-pinned-deps.mjs` (wired into the root `npm run check`):
  every runtime dependency of `packages/harness` must be an exact version.
- `scripts/check-runtime-deps.mjs` (wired into the root `npm run check`):
  every bare import in the built `dist/*.js` must be declared in
  `package.json` dependencies — no phantom imports, no missing deps.
- `scripts/tarball-smoke.mjs` (root `npm run check:tarball-smoke`, run
  manually pre-release): packs the tarball, installs it into a fresh temp
  dir, and smoke-runs `dist/selftest.js` (expects `SELFTEST: PASS`) and
  `dist/cli.js run "smoke" --provider mock` (expects exit 0 + `tokens:`
  footer).
- `.husky/pre-commit`: blocks `package-lock.json` commits unless
  `ALLOW_LOCKFILE_CHANGE=1` is set.
- This changelog.

[Unreleased]: https://github.com/nik1138/two-brothers-harness/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/nik1138/two-brothers-harness/releases/tag/v0.1.0
[0.0.1]: https://github.com/nik1138/two-brothers-harness/releases/tag/v0.0.1
