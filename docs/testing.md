# Testing

The **implementation is the TypeScript package** (`packages/harness/`,
`@two-brothers/harness`): its gates are what decide whether the product is
green, and new tests land there. The `typescript/` tree is the zero-dependency
protocol reference; its suite is kept as a contract check.

## Quick check

```powershell
cd two-brothers-harness
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/smoke-test.ps1
```

(`pwsh` is not installed on this machine; use Windows PowerShell as above.)
The script runs:

1. `packages/harness` `npm run typecheck`
2. `packages/harness` `npm run build`
3. `packages/harness` `npm test`
4. `node dist/selftest.js`
5. a demo run through the built CLI on `mock`
6. the hermetic CLI E2E (`node e2e/cli.ts`)
7. the real-socket fault-injection runner (`node e2e/faults.ts` — loopback
   only, seven retry/timeout/overflow/quota scenarios)
8. the hermetic server E2E (`node e2e/run.ts` with
   `TWO_BROTHERS_E2E_BASE_URL=http://127.0.0.1:9/v1`; the closed port fails the
   endpoint probe at once, so the live-model suites SKIP and the hermetic
   server-status/prompt-audit suites run)
9. the `typescript/` reference selftest
10. the `web/` unit tests (`npm test` — chat, timeline, drafts, palette,
    session-status, recents, density, find, content-search, mentions, provider
    settings and model discovery, queue visibility, session-scope approvals,
    step folding, composer status seats, plan docks, streaming, composer prompt
    recall, the approval-policy model, the design-token layer, mid-run steering,
    session fork/rewind, run-scoped file undo, the HTML export helpers,
    transcript windowing and the run-cost footer, the persisted compaction card,
    the tab-title model, the models.dev catalog browse model and the
    fork-from-here request model)
11. the `web/` build

Expected final line: `SMOKE TEST: PASS`. It is an offline pre-flight, not the
whole product gate — run the package gates below for that. **HISTORICAL:**
the `9f353c4` run (smoke gate PASS, package suite 2 488 tests: 2 480 pass,
0 fail, 8 skips; fault injection 7/7; hermetic server suites 4/4) is older
evidence, not the current release gate. For current 0.1.0 release evidence
see `docs/release.md`: release-candidate code `3ce7c20` (docs on top change
no tested code), as of 2026-12-07, package suite
3 494 total / 3 480 pass / 0 fail / 14 skipped, web 947/947, CLI E2E 20/20,
Windows rehearsal PASS 7/7 (browser matrix included), WSL Ubuntu-24.04
3 494 total / 3 489 pass / 0 fail / 5 skipped.

Stop a local `serve`/web backend that uses `packages/harness/sessions` before
running the gate: the TUI tests take the same single-writer lock, and a live
server makes them exit with `sessions directory is in use by serve (pid …)`
instead of reaching their assertions.

## Release gate: independent subagent E2E

A release is not ready because its implementers ran focused tests. Before
publishing, spawn **separate** subagent lanes on the merged tree and require
PASS from each:

1. browser E2E — `scripts/e2e-test.ps1` (or `e2e/run.mjs`) with the full
   offline matrix plus `e2e/web-freshness.test.mjs` and
   `e2e/skip-registry.test.mjs`;
2. hermetic CLI E2E — `node e2e/cli.ts` and `node e2e/cli.ts --dist`;
3. tarball flow — `scripts/tarball-smoke.mjs` (pack → install → run) and
   `npm run pack:check` in `packages/harness`;
4. clean-install smoke — install the packed tarball into an empty temp project
   and run `two-brothers --version`, `doctor` and a mock `run`;
5. Linux parity — on WSL (Ubuntu, Node 24) run `npm run typecheck` and the full
   package suite so POSIX-only mode/ownership tests actually execute (on
   Windows they skip). The worktree is on `/mnt/c`, so chmod semantics differ
   from ext4; CI's ubuntu legs remain the final POSIX evidence. Final result
   at `3fe647f` (not yet re-run for the goal-integration wave): both Node 22.22.2 and 24.16.0 passed typecheck, `npm test`
   and `npm run test:spawn` each ran 2 483 tests (2 482 pass, 0 fail, 1
   intentional Windows-only skip), and the hermetic server E2E passed 4/4 —
   the live suites skipped because the local endpoint lacked the required
   model. The WSL Node 22 pass on a `/mnt/c` worktree ended with a post-test
   socket `TypeError` in teardown with zero failed assertions; the identical
   suite passed clean on a native ext4 worktree. The WSL Node 24 pass saw one
   TUI timing flake that passed on rerun.

Each lane reports the exact command, scenario/test counts and PASS/FAIL; one
FAIL blocks the publish. The subagent must not be the author of the feature
under test when that is avoidable, and its evidence is recorded in the lane
report (or the release PR).

## CI coverage

`.github/workflows/ci.yml` runs on every push and pull request to `main` on
two platforms: an **ubuntu matrix** (Node 22 and 24 — the `engines` floor and
the next supported release) and a **Windows leg** (Node 24 on
`windows-latest` — the platform this project is developed and gated on).
Both legs run the same hermetic gates, in this order:

1. `typescript/`: `node src/selftest.ts`, then `node tests/run-all.ts`
   (no install step: the reference is zero-dependency);
2. `packages/harness`: typecheck, build, then — from the repo root —
   `npm run check` (the dependency gates: exact pins on the package's runtime
   dependencies plus undeclared bare imports in the built `dist/`, which is
   why it follows the build), `npm test`, `npm run test:spawn` (ubuntu only —
   the same suites run in-process on Windows), `node dist/selftest.js`, and
   the mock CLI run;
3. `packages/harness`: the hermetic CLI E2E — `node e2e/cli.ts` (sources)
   and then `node e2e/cli.ts --dist` (the built CLI);
4. `packages/harness`: the real-socket fault-injection runner
   (`node e2e/faults.ts` — loopback only, seven retry/timeout/overflow/quota
   scenarios over real TCP);
5. ubuntu only — `packages/harness`: `node e2e/run.ts` with
   `TWO_BROTHERS_E2E_BASE_URL=http://127.0.0.1:9/v1`. The closed port makes
   the endpoint probe fail immediately: the runner logs one `E2E SKIP:` line
   (and records a synthetic `connection` SKIP entry), omits the live-model
   suites, then runs the hermetic server-status and prompt-audit suites and
   exits 0;
6. `web/`: `npm ci`, `npm test`, `npm run build`;
7. at the repo root: the browser-E2E helper unit tests
   (`node --test e2e/web-freshness.test.mjs e2e/skip-registry.test.mjs` — plain
   `node:test`, no deps and no browser): the packaged-web freshness guard and
   the missing-backend SKIP-registry parity guard (20/20 — 14 freshness +
   6 registry — re-validated on the goal-integration merge `9f353c4`);
8. ubuntu Node 22 only, after the web build: `node scripts/tarball-smoke.mjs` at
   the repo root and `npm run pack:check` in `packages/harness`. Both trigger
   the package `prepack` (build + `sync-web`), which is why they need
   `web/dist`; the packed artifact is identical on both matrix legs, so the
   heavier release checks run once, on the engines floor.

The Windows leg (`windows-latest`, Node 24) runs the same hermetic gates
(items 1–4 and 6–7) and prepends Git Bash to `PATH` before the suite so the
package's shell-spawning tests resolve it deterministically; it deliberately
skips `test:spawn`, the ubuntu-only server E2E and the Node-22 release
rehearsal, keeping the job bounded. The Windows leg and the shared gate
commands are validated locally on the repository's own platform (Windows);
the ubuntu matrix is validated by CI only — it cannot be executed on this
host.

npm caching covers the root and `web/` lockfiles (`setup-node`); the
reference tree needs none. Network use is limited to npm (`npm ci` and the
tarball smoke's dependency install) — no CI step talks to a live model
endpoint. Browser E2E (Playwright + system Edge) and the live-endpoint /
LM Studio / real-network-load layers are intentionally not in CI; they stay
opt-in and manual (`scripts/e2e-test.ps1`, `npm run test:e2e`,
`npm run test:e2e:load`).

**Docs ↔ CLI drift guard:** `packages/harness/tests/clidocs.test.ts` (part of
`npm test`) keeps `docs/cli-reference.md` in sync with the code-owned CLI
catalogue: two-way env-var coverage against `clihelp.ts::ENVIRONMENT`, the
env→flag mapping, two-way long-flag coverage for the run/chat/tui/serve
accepted flags, and a tolerant command-heading check. It also audits
command-scoped flag tables per command: a `Flag` table under a command heading
(today `### serve`) may document only flags that command accepts, and every
run/chat/tui/serve accepted flag must be documented in the command's own table
or the shared `## Flags` table; failures name the command and both directions
(`serve: documented-but-not-accepted: --workspace; accepted-but-undocumented:
--host`). Parsing ignores fenced code blocks; prose/code-example flag
mentions, the shared table's per-row scope notes, `--help` (covered once
globally) and env rows mapped to `—` (runtime-only) are intentionally outside
the comparison. A missing reference file (bare npm tarball) skips instead of
failing. Run it alone with `node --test tests/clidocs.test.ts`.

## TypeScript package (primary)

```powershell
cd packages/harness
npm install
npm run typecheck
npm run build
npm run selftest        # node dist/selftest.js (after build)
npm test                # in-process node:test runner
npm run test:spawn      # node --test tests/ (child processes allowed)
```

**HISTORICAL:** the canonical integrated run for this round was validated at
commit `9f353c4` (the goal-integration code merge; the docs-only cleanup
`92af62a` after it does not change tested code): the package suite was
**2 488 tests: 2 480 pass, 0 fail, 8 skipped** (exit 0) in both `npm test`
and `npm run test:spawn`; the eight skips were environment/platform-gated and
never failures. `npm run typecheck`
and `npm run build` passed, the hermetic CLI E2E was 19/19 on sources and 19/19
against `--dist`; the tarball smoke (7/7, `pack:check` passing) was last run
at `3fe647f` and not re-run for the goal wave. The tarball smoke pins its own consumer manifest inside the temp dir, so it also
passes when `TEMP`/`TMP` points inside the checkout (the documented Windows
Vite workaround).

For current 0.1.0 release evidence see `docs/release.md`: release-candidate
code `3ce7c20` (docs on top change no tested code), as of 2026-12-07,
package suite **3 494 total / 3 480 pass / 0
fail / 14 skipped**, web **947/947**, CLI E2E **20/20** (sources and
`--dist`), Windows rehearsal **PASS 7/7** (browser matrix included), WSL
Ubuntu-24.04 **3 494 total / 3 489 pass / 0 fail / 5 skipped**.

Wave 24 added or extended, all hermetic: `tests/usagecache.test.ts`
(cache-write usage extraction/merge/tracking, cache-aware estimation and the
additive key's optional shape), `tests/tuisessionpick.test.ts` (bounded JSONL
prefix parsing and title/age resolution), `tests/shell.test.ts` (bounded
head+tail output across chunk and UTF-8 boundaries, plus the injectable
`taskkill`/child-spawn seams), `tests/doctor.test.ts` (the `tui-keys` /
`tui-history` rows through injectable `env`/`home`), `tests/serverbase.test.ts`
(compaction settings derived from config), `tests/server.test.ts` (run cost and
serve compaction) and `tests/cli.test.ts` (one work-mode warning, unchanged
stdout/exit code; the predicate looks at the junior belt only).
`tests/tuiintegration.test.ts` covers the bounded TUI drain wait (a turn that
resolves after the old 1500 ms cap still delays terminal restore, and a
never-settling turn still exits) and `tests/plugincore.test.ts` the plugin
abort-signal forwarding through `ctx.workspace_shell`. The web workspace adds
`tests/transcriptWindow.test.ts` and `tests/usageFooter.test.ts`.

Environment note (Windows): the shell-execution tests spawn the `bash` found on
`PATH`; the documented/verified environment is Git Bash
(`C:\Program Files\Git\bin`). A WSL `bash.exe` earlier on `PATH` can hold the
temp directory handle and make cleanup-only assertions fail — the unchanged
baseline fails the same way, so that is an environment quirk, not a product
failure. The smoke script itself prepends `C:\Program Files\Git\bin` to `PATH`
when Git Bash is installed (and prints which `bash`-capable directory it
chose), so the documented command works without manual PATH edits; the
prerequisite still matters when running the package suites directly.

Coverage: envelope and payload validation (zod), model output parsing,
`sanitize_payload`, the consult/work/revise state machine, byte-stable
transcript markers, session persistence (`--session-file` / `--resume`,
dense `seq`), context compaction, MCP loading and role scoping, the plugin
loader, the HTTP/SSE server and its run-status contract, the
provider error-classification registry, and the workspace tools
(`tests/workspace.test.ts`, 46 tests — 45 pass + 1 environment skip — covering
confinement, robust edits, mutations, diffs, and the shell/delete approval
reasons). Provider presets are covered by
`tests/server.test.ts`: the additive `seed`/`customized` flags, the
non-destructive `POST /api/providers/{name}/reset` (stored override removed;
role refs, settings and plugins intact; 404/400/409 paths), and the unchanged
`DELETE` remove-and-clear-refs behavior. Provider model discovery is covered by
the `tests/server.test.ts` discovery section (+7 hermetic loopback tests — a
local fake endpoint, no real network): the stored/env-backed key used only for
the preset's own URL, the different-URL-with-saved-key 400, a one-shot typed key
that is never stored or echoed, an empty answer that leaves the catalog intact,
the unsupported-wire-kind 400, unknown-provider 404/invalid-body 400 and the
clean upstream 502. The name-agnostic draft variant (`POST
/api/providers/discover`, the web Add card) adds +5 hermetic loopback tests:
keyless probing with a keyed preset, the typed key forwarded only to the draft
URL, no stored/env credential ever resolved, honest invalid-input 400s, and an
empty answer / clean 502. The `google` kind adds +5 more (loopback Gemini
`/v1beta/models` fakes): stored and typed keys sent as `x-goog-api-key` (never
a Bearer, never in the URL), the same-URL stored-key guard, `models/` prefix
normalization, bounded `nextPageToken` pagination, and a clean 502 without key
material — plus +8 `listModels` unit tests (fetch-stubbed: URL/versioning,
keyless, pagination bound, honest kind refusals, error hygiene) in
`tests/providers.test.ts` and +3 CLI `--kind google` tests in
`tests/cliergonomics.test.ts` (suite now 111 tests). The models.dev catalog browse/import
slice is hermetic through an injected fetch and the fixed
`tests/fixtures/models-dev.json`: `tests/modelcatalog.test.ts` (now 27 tests —
index building, the provider/model inference matrix, mixed-family overrides and
base URLs, catalog filtering and caps, curated seed fallback, TTL/cache,
single-flight, stale-on-error, failure back-off, timeout, disabled mode and
malformed payloads) plus a `models-dev catalog` section in
`tests/server.test.ts` (summary/detail shapes, one download shared by the three
routes, 400/404/503 mapping, curated/disabled fallbacks, settings.json
byte-identical before/after both GETs, no key material, and the `catalog_id`
rename/reset/delete/legacy flows). No test touches the network or the default
catalog; the browser matrix is unchanged (no new scenario in this slice —
the catalog URL is a module constant). The `allow_session` approval scope is
covered across layers: `tests/approvalbrokerdeny.test.ts` (28 tests — a
seeded pair auto-allows without parking with one event per call, the check
precedes the denial cap, one-shot counters are untouched, an aborted run still
denies), `tests/settings.test.ts` (round-trip, dedupe/isolation, cap, atomic
write, corrupt-section fail-soft, secret-free; 31 tests), and `tests/server.test.ts`
(strict scope validation, persist-before-resolve, restart survival, session
delete clears, auto-allow on a repeated identical request). The CLI text layout
is covered by `tests/clistyle.test.ts` (now 27 tests) and `tests/cli.test.ts`
(now 27) — block separation, the ruled decision, Markdown bodies and their
sanitization, the compact footer's presence rules,
`stripAnsi(colored) === plain`, machine modes escape-free, responsive help
columns, and live TTY streaming: a TTY sink streams each block and prints the
footer once, `--no-live`/a non-TTY sink/machine modes keep the finished render,
colored live output strips back to the plain one, and the layout tests pin that
dropping the `· ` activity rows leaves the finished transcript bytes. The
CLI-ergonomics suites cover the help catalog,
`sessions --json` / `sessions show`, `models` and `onboard`;
`tests/doctor.test.ts` covers the `doctor` diagnostics (injected transport and
clock, API keys never rendered), `tests/completions.test.ts` the deterministic
bash/zsh/fish/PowerShell completion generator, and
`tests/reliability.test.ts` the hermetic concurrency, restart, approval-race
and compaction-stress paths. Session search/export is covered by
`tests/sessionsearch.test.ts` (the pure module: matching, snippets, caps,
Markdown/JSON export shapes, tolerant loading), `tests/serversearch.test.ts`
(the `GET /api/search` and per-session export endpoints over a real
loopback server) and `tests/sessionscommands.test.ts` (the CLI subcommands and
their exit codes). Composer mentions/slash commands are covered by
`tests/mentions.test.ts` (token scanning, blocks, path normalization),
`tests/workspacefiles.test.ts` (bounded file index + picker ranking),
`tests/mentionswiring.test.ts` (the files endpoint and run-submission
expansion/injection over loopback) and `tests/tuipicker.test.ts` (the TUI
pickers + skill-attachment validation). The plan/todo function is covered by
`tests/todos.test.ts` (17 tests: tolerant `sanitizeTodos`, summary/result
grammar, the model-facing schema, valid/invalid/empty calls, exactly one
`todo_updated` per write with last-write-wins, the tool joining the junior and
senior belts without enabling a tool-less verify pass, no approval/workspace
side effect, and sidecar replay) and `tests/tuitodo.test.ts` (18 tests: the
docked panel's markers/title, bounded selection and honest `+N more`, empty-plan
omission, width safety at 40/60/80/120 incl. CJK/emoji, NO_COLOR/theme
byte-stability, sidecar replay keyed by the session file name (`x.jsonl` ->
`sessions/runtime/x.jsonl.events.jsonl`), and the frame keeping its size; plus
TUI plan durability — a snapshot round-trip through a real runtime store,
restart/last-wins/clear semantics, exactly one sidecar line per plan write and
nothing else persisted, torn-line tolerance, a fail-soft uncreatable store path,
and the compact sanitized event shape). TUI workspace-bound runs are covered by
`tests/tuiworkspace.test.ts` (20 tests:
`--workspace` startup errors, `@file` mention resolution and refusals, the
workspace-file picker rows/trigger, the approval panel's exact-width rendering
and key handling, `Ctrl+E` preview, the panel replacing the composer, and the
real broker allow/deny/allow-session/abort paths with a bounded diff detail).
TUI provider connection is covered by `tests/tuiproviders.test.ts` (26 tests,
registered in `tests/run-all.ts`): flags/env vs persisted-settings precedence
per pair, `provider_ref` resolution through the stored preset, a dangling ref
warning with manual fallback, corrupt settings failing soft, a session
`/models` choice never being persisted, the `/provider` views carrying only
`api_key_set` (never the key), manual/preset saves writing through the encrypted
store (env-pinned fields stripped, validation/write failures changing nothing),
a real TUI turn using the endpoints persisted by the web Settings/`onboard`
(the root-cause regression), and the failure guidance naming `/provider` while
keeping the provider error visible.
Thinking/response streaming is covered
by `tests/thinkingstream.test.ts` (provider splits for all three wire families
and harness token kinds), `tests/servertokens.test.ts` (named live token SSE
frames, no persistence/replay) and `tests/tuithinking.test.ts` (the TUI live
THINKING block). The first-party command surface is covered by
`tests/basecommands.test.ts` (catalogue invariants, alias resolution incl. the
reference Chinese spellings, the `$ARGUMENTS` expansion grammar, usage errors,
metadata wire form, and byte equality with `expandCommand`),
`tests/serverbase.test.ts` (additive `baseCommands` in `GET /api/commands`,
prompt expansion + mode override + usage/action 400s in run submission,
discovered-template shadowing, and the manual compact route's
404/400/409/no-op/success/502 paths with an in-place dense-`seq` rewrite),
`tests/apicommands.test.ts` (the metadata-only catalogue with empty roots),
`tests/cliwiring.test.ts` section (iv) (the chat REPL prompt/action commands)
and `tests/tuibasecommands.test.ts` (TUI shadowing/precedence, picker
grouping/badges, Tab/Shift+Tab, the held-key guard, and fake-TTY action
flows). Workspace rename/ordering is covered by
`tests/workspaceorder.test.ts` (registry unit tests, persistence across
reload, permutation validation) and `tests/serverworkspaces.test.ts` (the
`PATCH`/`PUT` endpoints over loopback); the broker approval-repeat cap by
`tests/approvalbrokerdeny.test.ts`. The TUI lanes (`tests/tui*.test.ts`) cover
the editor, the keymap registry, the terminal, the views, prompt history, the
find-in-transcript overlay, span-level Markdown styling, the theme-painted
palette/help overlay rows, the composer's meta-row removal, the mid-block `⋯`
transcript slice marker, the status-bar hint priority and its clipped transient
slot, the rotating footer tips (one registry-derived tip per accepted turn, full
cycle coverage, fold action leading without repeating, the stopped-turn and
approval-parked transient copy; `tests/tuiviewlane.test.ts` 32 tests,
`tests/tuistyle.test.ts` 18 tests, also pinning byte-identical NO_COLOR
output, and the assembled `tests/tuiintegration.test.ts` 19 tests), the
docked plan panel with its durable sidecar writes (`tests/tuitodo.test.ts`,
18 tests) and workspace-bound runs with the approval
panel and `@file` mentions (`tests/tuiworkspace.test.ts`, 20 tests). Other TUI
lanes are unchanged
in size: `tests/tui.test.ts` 37, `tests/tuikeymap.test.ts` 18,
`tests/tuibasecommands.test.ts` 19. The TUI lanes and the doctor,
completions, reliability, search/export, workspace-order and broker-cap suites
are registered in `tests/run-all.ts` (including the new `tuiproviders` suite).

Wave 4 adds five suites and extends six existing ones (all registered in
`tests/run-all.ts`): `tests/toolcalling.test.ts` (10 tests: the senior's
consult opening, the junior's consult proposal and the senior's consult
review each call a read tool before emitting their structured reply; consult
belts never contain the workspace mutations; a tool-less configuration
produces byte-identical requests with no extra calls; the loop is bounded and
still repairs once after exhaustion; cancel mid-round, unknown-tool
recovery); `tests/approvalmodes.test.ts` (19 tests: the per-mode decision
matrix for read/write/delete/shell with and without a broker, `readonly`
denying with no parked approval, `edits` auto-allowing writes while deletes
still park, `ask` parking a write, `allow-all` skipping the broker, workspace
confinement and sensitive-path refusal still running first, and the CLI
flag/env/help/warning/invalid-exit-2 cases; the persisted section's
fail-closed/corrupt round-trip and other-section preservation live in
`tests/settings.test.ts`, while the `GET`/`PUT /api/settings` round-trip with
an invalid mode as 400 and the run path honoring the mode live in
`tests/server.test.ts`); `tests/tuiapprovalmodes.test.ts` (7 tests: the default
dialog states the Always ask preset and offers the four presets, a chosen
preset is written through the settings store, `/settings` states the effective
preset and links to the Permissions dialog, Enter on a freshly opened dialog
only closes it without persisting, a persisted Full access shows its danger
warning, a pinned mode offers only Close, and typed `/permission <preset|mode>`
applies valid values while refusing unknown ones); `tests/tuirecall.test.ts` (3 tests through
the assembled fake-TTY app: loaded history recall, byte-exact draft
stash/restore, history file never appended by navigation, only accepted
submissions recorded, and the multiline only-at-the-edges rule);
`tests/cliproviderprovenance.test.ts` (10 tests: flag/env/absent provenance,
explicit default-valued `--provider` beating a persisted non-default provider,
absent flag keeping persisted settings, flag > env, the hand-built-Config
heuristic, and the persisted-store load/save paths). The extended suites are
`tests/settings.test.ts` (31), `tests/server.test.ts` (65),
`tests/approvalbrokerdeny.test.ts` (28), `tests/tuiproviders.test.ts` (26,
including the 20/25/29-column frame checks for the provider connect view),
`tests/tuieditor.test.ts` (17) and `tests/tuiintegration.test.ts` (19).
`e2e/web-freshness.test.mjs` covers the browser suite's packaged-web
freshness guard (12 pure tests: fresh, missing, changed, extra and
non-converging trees, the `sync: false` refusal, and the actionable error
copy).

Wave 5 adds the hermetic scale coverage: `tests/load.test.ts` (5 tests, about
1 s total) drives the real seams at scale — 1,500-envelope session
resume/restore with dense seq and no re-append, a 400-block TUI transcript
projection bounded to the exact height/width with in-range paging, a
200-session listing through the in-process `sessions` path with stable
repeats and no filesystem-handle growth, 8 concurrent `RunManager` runs
behind a barrier proving genuine concurrency with no cross-session mixing,
and five repeated compaction rounds that keep exactly one summary while the
rendered transcript stays bounded and non-growing. It asserts bounded
behavior, never wall-clock correctness.

Wave 6 adds `tests/approvalshellcaution.test.ts` (15 tests: the shell-approval
caution fires only after an operator-denied write/edit/delete in the same run,
allow/cancel/session-allow paths never arm it, the base reason stays
byte-identical when nothing was denied, and the pair key, denial cap and
event shape are unchanged) and extends the web composer-key suite by four
tests for the recall key pass-through (inactive arrows fall through to native
caret movement, Up is history-gated, browsing Down still steps/restores).
The package suite is now 1 474 tests (1 472 pass, 2 environment skips) and the
web suite 318.

Wave 7 adds `tests/thinkingpersist.test.ts` (7 tests: the new additive
`reasoning` runtime event is emitted once per streaming provider call, is
sanitized and bounded (`REASONING_EVENT_MAX_CHARS` = 10,000, head+tail), is
persisted to a real run sidecar via `RunManager`, never appears without
streaming, never leaks into envelopes/decisions, and orders correctly across
tool-loop rounds; the web timeline projection tolerates malformed/oversized/
old-backend rows and renders replayed thinking collapsed-by-default) and
extends the web timeline suite by four replay-projection tests. It also adds
the design-token migration invariants: `web/tests/tokens.test.ts` now covers
17 migrated component sheets and bans canonical radius/scale-spacing literals
in them (9 tests). The package suite is now 1 481 tests (1 479 pass, 2
environment skips) and the web suite 323.

Wave 8 adds `tests/tuireasoningreplay.test.ts` (14 tests: read-only sidecar
reasoning extraction/order/role/kind, malformed/torn/oversized tolerance, the
bounded width-safe `THINKING (replayed)` renderer incl. CJK/emoji and
plain/NO_COLOR equality, the screen option's welcome-vs-transcript gate with
byte-identical frames when no replay payload exists, and the assembled TUI on
load/resume at 40/80/120 columns with unchanged sidecar bytes) and the
`TWO_BROTHERS_JSON` contract-alignment tests (`tests/printmode.test.ts` +5:
env/flag byte parity, truthy/falsey spellings, explicit-mode-over-env matrix,
dry-run equality, per-turn chat; `tests/cli.test.ts` +1 spawned-CLI parity
with FORCE_COLOR purity). The final token migration adds `App.vue`,
`ChatView.vue` and `Composer.vue` to `web/tests/tokens.test.ts`, which now
guards 17 migrated sheets. The package suite is now 1 501 tests (1 499 pass, 2
environment skips); the web suite stays 323 and the reference tree 33/33
(its `TWO_BROTHERS_JSON` handling was updated with the same alignment fix).

Wave 9 closes the tooling and reordering backlog: `vue-tsc` moves from the
advisory `~3.0.2` pin to `~3.3.0` (resolved 3.3.14) with a forced
`vue-tsc -b` over all 38 SFCs producing zero template-scope diagnostics, the
web suite green, and only the web-local lockfile subtree changed; the sidebar
gained pointer-only drag-and-drop workspace reordering (pure helpers
`dropReorderDelta`/`dropReorderIds`, +6 `web/tests/workspaceOrder.test.ts`
tests → 21) with the new hermetic browser scenario above. The web suite is now
329 tests; the package suite and reference tree are unchanged (the wave-9
lanes touched web/e2e/docs/tooling only).

Wave 10 adds `tests/thinkingpassback.test.ts` (13 tests: Anthropic
extended-thinking requests are byte-identical when unset and carry
`thinking: {type:"enabled", budget_tokens:n}` (with `temperature` omitted)
when enabled; a scripted two-round SSE tool loop captures signed
`thinking`/`signature` blocks (and `redacted_thinking` payloads) and echoes
them verbatim as the first assistant content blocks of the next request;
non-Anthropic adapters ignore the option and keep byte-identical requests;
budget validation/usage errors; no reasoning text enters the protocol
envelopes) and the new hermetic browser scenario above. It also closes the
wave-7/8 replay-coverage gap with `reasoning-replay` (fixture streams real
`delta.reasoning_content` SSE chunks; the sidecar holds four bounded
`reasoning` records, a plain session holds none; after reload the collapsed
`Thinking · replayed` rows expand to sanitized plain text with the injected
HTML-looking payload escaped, the over-long record shows the clipping marker
and stays bounded, and the console guard is clean). The browser suite is now
16 offline scenarios + the opt-in `real` skip. The package suite is now
1 514 tests (1 512 pass, 2 environment skips); web stays 329 and the
reference tree 33/33 (the wave-10 lanes touched the package core + e2e
fixtures/docs only).

Wave 11 hardens the gates and closes the last reliability-coverage item: CI
now also runs the real-socket fault-injection runner and the packaged-web
freshness unit tests on both Node matrix legs (browser E2E and
live/real-network layers stay opt-in/manual); the `thinkingpassback` suite
grew from 13 to 17 tests (a `<redacted_thinking>` block is asserted to be
echoed verbatim on the next tool-loop request, and mixed per-role wire kinds
prove only the Anthropic role's body carries `thinking` while the other
role's raw request bytes stay identical). The opt-in manual real-network load
runner `packages/harness/e2e/load.ts` (`npm run test:e2e:load`) was added and
recorded against the owner's LM Studio endpoint (concurrency 2 / runs 3:
3/3 PASS, 78.7–93.7 s per run, 157.6 s wall) — it is never part of
`npm test`, the smoke gate or CI. Package suite: **1 518 tests
(1 516 pass, 2 environment skips)**; web/reference unchanged.

### Real-socket fault injection (in the smoke gate)

`cd packages/harness && npm run test:e2e:faults` (`node e2e/faults.ts`) is a
fully offline, deterministic runner that starts a scripted `node:http` server
on a loopback ephemeral port and drives the real retry/timeout/overflow paths
over actual TCP (`fetch`) — no fetch stubs and no external network. Seven
scenarios assert attempt counts and classification: 429 + `Retry-After` then
success; transient 500/503 then success; a 400 ms per-attempt timeout then
success with the documented warning; context-overflow fail-fast
(`ProviderContextOverflowError`, one attempt); a real compact-and-retry
recovery over a seeded ~92 KB session (the cycle completes, one summary
survives, the JSONL restores with dense `seq`); an always-overflow server
bounded to 3 requests then the documented error; and fatal quota/billing
(`provider-limit`, zero waits). It is bounded (10 s per-scenario watchdog,
<30 s total, typically ~0.3 s — backoff waits are compressed through the
provider's injectable sleeper seam), prints PASS/FAIL per scenario, exits 1 on
failure, and writes evidence to the gitignored `e2e/runs/`. The full offline
smoke gate runs it, and `docs/design-review.md` §9 distinguishes this loopback
fault layer from real external-network behaviour.

### Real-network load (opt-in, manual)

`cd packages/harness && npm run test:e2e:load` (`node e2e/load.ts`) is an
opt-in load runner for an operator-provided OpenAI-compatible endpoint. It
requires `--base-url` and `--model` (with `TWO_BROTHERS_E2E_BASE_URL` /
`TWO_BROTHERS_E2E_MODEL` fallbacks), supports `--concurrency` (≤16, default 3),
`--runs` (≤100, default = concurrency), `--mode consult|work`, `--timeout`,
`--retries` and `--task`, and spawns that many real `dist/cli.js run`
subprocesses through a bounded-concurrency pool against the endpoint (a build
is required; it warns and falls back to `src/cli.ts` if `dist/` is missing).
It prints PASS/FAIL per run with wall times, then an honest summary (observed
max concurrency, successes/failures + exit codes, latency min/median/max,
total wall); exit 0 iff every run exits 0, 1 otherwise, 2 on misuse; children
are killed on SIGINT/SIGTERM and stragglers are swept on exit. It sends real
model calls and is **never** run by `npm test`, the smoke gate or CI — the
hermetic counterpart for fault behaviour is `e2e/faults.ts` above. Recorded
run against the owner's LM Studio (`lfm3-1.7b`, 2026-11-08): concurrency 2 /
runs 3 → 3/3 PASS, 78.7–93.7 s per run, 157.6 s wall.

### serve-level load/soak (opt-in, manual)

`cd packages/harness && npm run test:e2e:serve-load`
(`node e2e/serve-load.ts`) starts the real `serve` backend (hermetic `--mock`
mode, or real `--base-url`/`--model` with env fallbacks; a build is required
and the script warns before falling back to `src/cli.ts`), registers a
temporary workspace through `POST /api/workspaces`, creates one session per
run (the protocol serializes same-session runs, so `--workers > 1` only
parallelizes across sessions), submits bounded-concurrency runs and polls
`GET /api/runs`; transitions are cross-checked against the persisted runtime
sidecars (`run_status`/`run_end`) so fast states cannot be missed by polling.
It prints per-run PASS/FAIL with `queued → running → completed` and
queue/run/submit timings, then an honest summary (observed max in-flight
POSTs, observed peak queue/running, persisted-sequence count,
successes/terminal states, queue/exec/submit latency min/median/max, total
wall — measured only), exits 0 iff every run completed (1 failure, 2 misuse),
stops the server child on SIGINT/SIGTERM and normal exit, and removes temp
dirs unless `--keep`. Arguments: `--runs` (default 3, max 50), `--workers`
(default 1, passed to `serve`), `--concurrency` (default = runs), `--port`
(default 8631, fail-fast if busy), `--timeout`, `--retries`, `--task`,
`--keep`. It needs a reachable endpoint unless `--mock` and is **never** run
by `npm test`, the smoke gate or CI. Recorded evidence (2026-11-08): mock
self-test `--runs 3 --workers 1` → 3/3 completed (0.3–2.8 s depending on
machine load; submit latency was load-dependent and is not the queueing
proof — the persisted sidecar sequence is); owner LM Studio `lfm3-1.7b`,
`--runs 2 --workers 1` → 2/2 completed in 230.8 s, run 2 queued 117.7 s
behind run 1 (228.3 s / 7 calls vs 112.9 s / 8 calls), peak queued/running 1.
Long soaks remain an operator choice; a WAN/real-provider fault gate is still
deliberately manual. Wave 12 adds only this opt-in runner (plus an
evidence-only naive-ui investigation that kept the stacked-dialog guard — see
`docs/backlog.md`); the package suite count is unchanged (1 518 tests:
1 516 pass, 2 environment skips) and web/reference are untouched.

Wave 13 adds operator-selectable web **accent themes** (Blue default plus
Violet/Teal/Amber; light and both dark scheme blocks override only the
accent/focus/selected tokens, role identity colours stay stable; the choice
is persisted in the versioned `uiPrefs` blob and applied as `data-accent`,
with the browser scenario listed below) and a **Windows CI leg** (Node 24) alongside
the ubuntu matrix, plus `tests/clidocs.test.ts` (6 tests, part of
`npm test`) guarding the docs↔CLI flag/env contract described under
[CI coverage](#ci-coverage). Package suite: **1 524 tests (1 522 pass,
2 environment skips)**; web suite 336 (tokens 12, uiPrefs 9; the token suite
pins the 94-token inventory and the accent-text WCAG-AA contrast floor);
browser suite
17 offline scenarios + the opt-in `real` skip; reference tree unchanged at
33/33. The wave-13 slice covered the token-consuming chrome; wave 14 threads
the accent into naive-ui's primary overrides so native primary controls follow
it too (below), while non-primary intents stay static.

Wave 14 closes that limitation and strengthens the documentation guard:
`web/src/theme.ts` gains a pure `accentThemeOverrides(accent, scheme)` table
(blue/violet/teal/amber × light/dark, the naive-ui primary family mapped to
the same hexes as the CSS `--accent*` tokens) and `App.vue` merges it into
`NConfigProvider` reactively, so native naive-ui primary controls (buttons,
switches, input focus borders) follow the operator accent in light and dark
and update on an accent or theme switch without a reload. A drift test parses
`tokens.css` and fails if the JS mapping and CSS tokens diverge (tokens suite
13 tests; foreign hexes are rejected); the `appearance-accent` scenario now
also polls the native Settings primary button's computed background through
Blue → Violet (light) → Violet (dark) → Blue. In the package, `clidocs.test.ts`
grew to 8 tests with the per-command flag audit described above. Package
suite: **1 526 tests (1 524 pass, 2 environment skips)**; web suite 337
(tokens 13, uiPrefs 9); browser suite 17 offline scenarios + the opt-in `real`
skip; reference tree unchanged at 33/33.

Wave 15 closes the remaining contrast gaps with test-enforced WCAG AA floors
(value-only changes): accent-coloured text now clears 4.5:1 on every surface it
is actually used on in both schemes (panel/canvas, hovered and selected rows,
and the soft accent chips; the light soft/selected tints were lightened
imperceptibly to move blue 4.42→4.58, amber 4.49→4.57 and the base highlight
4.497→4.59, while violet/teal and the light hover surfaces already passed), and
**white text on native naive-ui primary, hover and pressed states clears AA
for all four accents in both schemes** (the token test computes the floors and
fails with the pair and ratio; hover/pressed must stay distinct from primary).
To make dark native hover AA-compliant without changing the light look, the
dark accent hover now *deepens* instead of lightening for blue/violet/teal
(white 3.80→5.61, 4.23→6.38, 4.02→5.22; amber already passed at 5.02), with
the CSS `--accent-hover` tokens and the naive palette changed in tandem so the
drift test stays green; amber keeps its lighter hover. The token suite (14
tests) documents the surfaces that host accent text and excludes
`--surface-active` deliberately (no such rule today; it would need adding if
one is introduced). Web suite 338 (tokens 14, uiPrefs 9); package suite and
browser scenarios unchanged this wave.

Wave 16 ships the first slice of **configurable key bindings** (web): the
three modifier global chords — command palette (default Ctrl/⌘+K), find in
the conversation (default Ctrl/⌘+F) and the shortcut reference (default
Ctrl/⌘+/, with plain `?` kept as a fixed alias) — are rebindable per device
through Settings → Keyboard. A pure module (`web/src/keybindings.ts`) owns the
binding model (one platform "Mod"), validation (Mod plus one printable key;
duplicate chords, Alt combos, plain keys and documented browser-reserved
chords refused), a versioned bounded fail-soft store
(`two-brothers.keybindings.v1`), event parsing/matching (either Ctrl or Meta
matches "Mod"; labels follow the detected platform) and label rendering;
App.vue/ChatView/Settings/`/help` share one reactive keybindings ref, so a
rebind applies immediately and the help overlay renders the current chords
(rebindable entries badged, fixed keys noted). Settings → Keyboard uses a
window-capture key handler with `role=status` announcements, inline
`role=alert` conflicts, per-row/global reset, and Escape cancels a capture
without closing the dialog. All other shortcuts stay fixed. Web suite 350
(keybindings 13 new); browser suite 18 offline scenarios. The remaining
key-binding surfaces (composer/picker/fixed keys, TUI rebinding) stay open in
`docs/backlog.md`.

Waves 17–19 were release-readiness work plus the TUI half of that epic. Wave 17
ran three independent read-only audits (docs consistency, hygiene/security,
live re-validation on HEAD; no P1), fixed the tarball smoke for a repo-local
`TEMP`, widened the publish gate (CLI E2E + faults + web tests) and added a
tag↔version guard. Wave 18 added the one-command
`scripts/release-rehearsal.ps1` (7 timed fail-soft steps: clean tree → build +
`npm run check` → smoke → tarball smoke → `pack:check` → browser E2E →
clean-tree check; PASS/FAIL + timings, `-SkipBrowser`/`-SkipTarball` for fast
iterations; validated full **PASS (7/7)**), with publish dry-run evidence on
HEAD. Wave 19 made the three global TUI chords — command palette, shortcut
reference and draft stash — rebindable from a versioned JSON file via
`tui --keys-file <path>` / `TWO_BROTHERS_TUI_KEYS_FILE` (default
`~/.two-brothers/tui-keys.json`; path/origin captured at startup, never
persisted): a pure
resolver (`src/tui/keyoverrides.ts`) validates the allowlist, chord grammar,
reserved/typing/duplicate/fixed-conflict rules fail-softly (one `[tui keys]`
diagnostic and defaults) and threads the resolved command table through
matching, palette/help listings, status hints and `tui --help`
(`tests/tuikeys.test.ts` 25 + 2 `tuiintegration` cases). Wave 20 closed the
TUI-key residuals and converged the docs: `help tui` now resolves the same
env/default keys file as `tui --help` (identical effective key rows; one
stdout note points at `tui --help --keys-file` for a flag-selected file; an
invalid file prints one `[tui keys]` diagnostic and falls back to defaults),
and the printable-rebound-help typing rule has integration coverage (opens
help on an empty composer, types into a non-empty draft). Wave 21 closes the
theming epic's last gap with operator-selectable **role-colour palettes** for
the web workspace: Default (the previous look), High contrast (WCAG-AA tuned
role-text colours in light and dark) and Neutral (muted labels-only), persisted
in `uiPrefs` and applied via `data-roles` token blocks that override only
`--senior`/`--junior`/`--operator` (token inventory unchanged at 94); the token
suite pins the variant sets, light/dark parity and computed WCAG-AA role-text
floors, and the browser suite covers `appearance-roles` (19 offline scenarios).
Package suite: **1 555 tests (1 553 pass, 2 environment skips)**; web suite
**355 tests** (tokens 15, uiPrefs 13, keybindings 13); browser 19 offline
scenarios.

Wave 22 adds the TUI's `/keys` built-in: `/keys show` reports the effective
palette/help/stash chords plus the captured keys-file path, origin
(flag/env/default) and last load state with a bounded diagnostic line, and
`/keys reload` re-reads the startup-captured file and live-swaps the active
command table (matching, palette/help listings, hints) — a failed reload keeps
the last good table and prints one bounded diagnostic, an absent file keeps
the chords with an informational notice, and a file absent at startup loads on
a later reload. `tests/tuikeys.test.ts` covers the registry entry
(non-rebindable, discoverable once), the status wording/overclaim rules and
the reload last-good semantics; `tests/tuiintegration.test.ts` covers an
on-disk edit + `/keys reload` (new chord works, old stops, listings update)
and a corrupt-file reload that keeps the previous table. Package suite:
**1 559 tests (1 557 pass, 2 environment skips)**; web suite 355 and browser
19 offline scenarios are unchanged. The Default role palette keeps the historic look (documented as not
AA on every documented surface in either scheme — worst in dark — which is why
the two accessible palettes exist); role avatar/dot fills stay decorative
(aria-hidden, with the adjacent labels carrying identity — in the dark
accessible palettes the initials sit white-on-light), with a split fill/text
token pair left as a documented follow-up.

Wave 23 adds two feature slices. (1) The web **role fill/text token split**
adds the three decorative fill companions `--senior-fill`/`--junior-fill`/
`--operator-fill` to the token layer (inventory 94 → 97): every palette block
defines them with light/dark parity, the default palette's fills equal its
role tokens (byte-identical default look), and the accessible contrast/neutral
palettes get dedicated fills (dark contrast `#3b64c9`/`#1a7a66`/`#666e7c`,
dark neutral `#575e6a`/`#616874`/`#6b727e`) so the white avatar/dot initials
clear WCAG AA 4.5:1 in both schemes while role text keeps its identity tokens
(the confidence bar deliberately keeps `--junior`); avatars, role dots and
`.dot-*` backgrounds paint the fills. `web/tests/tokens.test.ts` 15 → 16 tests
(fill set + light/dark parity, default equality to the role tokens, computed
white-on-fill AA floors with the pair and ratio, fill distinctness) and the
hermetic `appearance-roles` browser scenario now asserts the rendered dots
follow the fills in light and dark; web suite 356/356, build green. (2) The
TUI gains **opt-in keys-file auto-reload**: `tui --keys-watch` /
`TWO_BROTHERS_TUI_KEYS_WATCH` (startup-captured, never persisted, off by
default) polls the captured keys file with `fs.watchFile` (500 ms interval,
200 ms debounce/coalesce) and applies each detected change through the same
validated `reloadTuiCommands` path as `/keys reload` — a valid edit live-swaps
the command table (matching, palette/help listings, status hints) with one
bounded info notice naming the new chords; an invalid/unreadable file keeps
the last good table with one bounded warning per detected change (no repeat
spam while unchanged); absence keeps the chords with an informational notice.
`/keys show` reports the honest watch state (`on`/`off`/`unavailable`), the
watcher is stopped and unwatched on every exit path, and a session without the
flag/env keeps byte-identical default startup behavior and frames.
`tests/tuikeys.test.ts` 29 → 40 (+11: flag/env catalogue and resolution, watch
defaults/copy, the full 6/6 `/keys show` load-state matrix, the watch-state
line, and valid/invalid/absent/stop/debounce/uninstallable watcher cases) and
`tests/tuiintegration.test.ts` 23 → 25 (+2: assembled-app last-good
auto-reload, honest embedded `unavailable`), alongside the wave-22 review's
post-reload status-hint/footer assertions. Package suite: **1 572 tests
(1 570 pass, 2 environment skips)**; `npm run typecheck` green.

Wave 23 also ships the cooperation-core and user-facing slices.
**Mid-run operator steering:** `tests/steering.test.ts` (20 tests: bounded
queue/drain contract, node-boundary and tool-loop delivery, the
8-pending/4 000-character/16-envelope bounds, the `steering_dropped` runtime
event and run-record fields, the fail-soft callback, no append after a stop,
and Anthropic/Google wire legality for a steer drained inside a tool loop) and
`web/tests/steering.test.ts` (6: steerable statuses only, draft-safe
accept/reject, honest pending/clamp and confirmation copy). **Anthropic prompt
caching:** `tests/anthropiccache.test.ts` (9: exact breakpoint placement,
plain vs tool-loop, newest-turn marker movement, no empty system block,
streaming parity, cached-read vs cache-write accounting, OpenAI/Google body
byte identity), with the intentional Anthropic wire change pinned in
`tests/adapters.test.ts` and `tests/thinkingpassback.test.ts`. **Wave 29
permission presets, prompt contract and live cache:** `tests/approvalmodes.test.ts`
(+3: preset catalog/mode mapping, aliases, fail-closed unknown), the TUI suite
above, `tests/prompts.test.ts` (+1: one JSON-object contract, no literal
example fence, no code-owned tool headings), `tests/harness.test.ts` (+1:
`usage` events precede the result and match the final counters),
`tests/runtime.test.ts` (+1: the live record updates before `run_end`), the
web preset/composer tests above, `web/tests/permissionsUi.test.ts` and
`web/tests/usageCache.test.ts` (4: OpenAI fallback, Anthropic/Gemini
prompt-total denominator, fully cached 100%, malformed/clamped counters).
**Session fork
and self-contained HTML export:** `tests/sessionfork.test.ts` (20: verbatim
prefix copy, dense-`seq`/resume, generated and explicit names/titles, the
`parent` sidecar link, typed errors, metadata-write rollback, empty-session
fork) and `tests/sessionsearch.test.ts` (35 now: the HTML renderer's
escaping/sanitizing, self-contained shape, per-payload and whole-document caps
with the truncation note, filename helper, HEAD/route behaviour). **Session
rewind:** `tests/sessionrewind.test.ts` (19: operator-turn detection with the
harness-context exclusions and attachment absorption, the compaction floor and
honest clamps, session-start clamping, atomic rewrite with dense `seq` and
resume, no-op and corrupt-input handling). **Run-scoped workspace edit undo:**
`tests/workspaceundo.test.ts` (28: capture bounds and net-effect entries,
status classification, per-file refusals re-checked at apply, binary content,
corrupt pre-images, blob dedupe, record-version/traversal/workspace-mismatch
handling, discard) and `tests/serverundo.test.ts` (8: preview/apply/discard
route contracts, active-run/record-unusable/store-IO statuses, session
scoping, restart resilience). Web models: `web/tests/sessionFork.test.ts` (5),
`sessionRewind.test.ts` (14), `runUndo.test.ts` (12) and
`sessionExport.test.ts` (2). Final measured totals: package suite **1 693
tests (1 691 pass, 2 environment skips)**, web suite **403/403**, hermetic CLI
E2E **19/19** on sources and `--dist`, browser E2E **19 offline scenarios + 1
opt-in `real` skip** (no new browser scenario this wave), `npm run typecheck`
green.

Wave 25 adds crash-torn resume, TUI steering, persisted compaction settings,
signal-aware CLI runs and the web tab title, all hermetic: `tests/session.test.ts`
(12: a cut-mid-object final fragment is ignored on read, `--resume` repairs the
file atomically before appending with dense `seq`, a valid final line without a
newline gets exactly one, interior corruption stays a line-numbered typed error,
and empty/whitespace files stay byte-identical), `tests/sessionsearch.test.ts`
(36: a torn-tail session stays in listing/search with additive
`recovered`/`dropped_bytes` and unchanged bytes/mtime) and
`tests/sessionapi.test.ts` (10: the web list/detail read routes keep a torn
session, never rewrite it, and rewind still refuses it with 422);
`tests/tuisteering.test.ts` (8: chord queue bounds, trim/empty/oversized/full
copy, drain order and abort clearing, turn-end leftovers) plus the
`tests/tuikeymap.test.ts` registry/scope case and the assembled-app case in
`tests/tuiintegration.test.ts` (composer clears only on acceptance, the steer
envelope appears once at the next boundary, no second task);
`tests/settings.test.ts` (42) and `tests/serverbase.test.ts` (15: fail-closed
read, strict write, section preservation, additive per-field
`{persisted, effective, source}` + `force`/`pinned`, strict `PUT` validation,
explicit `ServerOptions` > explicitly-set non-zero flag/env > persisted >
absent, and the manual `/compact` merge) with
`web/tests/compactionSettings.test.ts` (12: fail-soft old-backend state, strict
input parsing, save payload, dirty tracking, pinned/effective copy);
`tests/cliwiring.test.ts` (+8, driving the `src/turnsignal.ts` seam: first/second SIGINT, SIGTERM `143`, SIGHUP
POSIX-gated with its absence asserted on win32 and force code `129`, dispose
idempotence, the REPL emitter, bounded-wait behavior and the budget floor) plus
the serve `SIGHUP` path in `tests/serveshutdown.test.ts`; and
`web/tests/tabTitle.test.ts` (16: the full title matrix and precedence, the
unread-only-when-unselected rule, control/bidi sanitizing, blank/non-string
inputs, the 120-character cap per shape including surrogate safety). Real POSIX
signal delivery still needs POSIX hardware; the hermetic tests drive the
injected platform/emitter seam. Web suite **451/451**; the browser-E2E matrix
is unchanged at **19 offline scenarios plus the opt-in `real` skip**. The
full-gate package total is recorded in the wave-25 CHANGELOG entry.

Wave 26 adds browser coverage for the wave-25 web surfaces plus the TUI
clipboard/attention, external-editor, undo-lifecycle, fork-from-here,
session-hardening, doctor-MCP and preset-window lanes, all hermetic:
`e2e/run.mjs` gains `tab-title` (one scripted run: plain title, `▶` running,
`!` waiting on the real approval, plain after completion, plus the
unread/selection rules — a selected session never carries the unread count,
deleting the open session shows `(1) Two Brothers`, and opening the unread
session consumes it; the full title matrix including queued and `(failed)` is
unit-covered by `web/tests/tabTitle.test.ts`) and `settings-advanced` (the
Settings → Advanced card's four labelled inputs, per-field effective/source
lines, native `min=0` blocking of a negative value, inline `role="alert"`
validation blocking Save, exactly one `PUT /api/settings` for a valid save,
persistence in `sessions/settings.json`, and survival after reload). The TUI
lane adds
`tests/tuicopy.test.ts` (18: selection of the newest committed
decision/senior reply, native-first transport ordering, OSC 52 fallback and
caps, empty/refusal notices), `tests/tuiattention.test.ts` (11: title grammar,
sanitize/cap, OSC 9 allow-list and tmux DCS wrap, one notification per
approval id) and `tests/tuiexternaleditor.test.ts` (20: editor resolution and
refusal, PATH/PATHEXT and workspace refusal, shim wrapping, injected-spawn
success/failure, BOM/CRLF/oversize/cleanup, terminal suspend/resume), plus
assembled-app and keymap cases in `tests/tuiintegration.test.ts` and
`tests/tuikeymap.test.ts`. The undo lane extends
`tests/workspaceundo.test.ts` (42: count/age retention, active-run protection,
shared-blob survival, orphan collection, corrupt-store fail-soft, close-time
trigger, POSIX mode capture/restore including delete-first runs, failed-unlink
blob safety, old-record compatibility, mode-failure disclosure, record
listing), `tests/serverundo.test.ts` (9: discard + GC, the active-run guard on
all three verbs and the additive response), `tests/sessionscommands.test.ts`
(18: `sessions undo` preview/apply/discard, `--run`, JSON shapes and exit
codes) and `tests/cliergonomics.test.ts` (48). Fork-from-here extends
`web/tests/sessionFork.test.ts` (9: bubble selection, `{seq}` body,
confirmation copy, source-level wiring). Session hardening extends
`tests/session.test.ts` (14: append-race and same-size in-place rewrite CAS,
retryable error, untouched bytes, clean retry), `tests/sessionfork.test.ts`
(23: torn-tail full/prefix fork, byte-identical source, valid no-newline fork,
interior corruption still failing) and `tests/sessionapi.test.ts` (11).
Doctor extends `tests/doctor.test.ts` (45: unset/valid/missing/unreadable/
invalid-JSON/wrong-shape/oversized, secret-looking values never rendered,
deterministic order, additive `--json`); the MCP env wiring adds those cases to
`tests/cliergonomics.test.ts`. The preset-window lane extends
`tests/presets.test.ts`, `tests/settings.test.ts`, `tests/server.test.ts` and
`tests/serverbase.test.ts` (143 focused: schema/validation, stored-override
preservation, run-level > persisted > smaller-preset precedence, old presets
byte-compatible) and the web provider/compaction suites (45 focused).
Package suite **2 043 tests** (2 036 pass and 7 platform skips on Windows; the
WSL Linux pass is 2 042 pass with 1 skip); web suite **478/478**; the browser
matrix is **22 hermetic scenario blocks** (23 PASS lines — the `chat/resume`
block reports chat and resume separately) plus the opt-in `real` skip
(**23 PASS, 0 FAIL, 1 SKIP**).

Wave 27–28 add the opt-in session directory layout and its migration, spill
retention with root safety, line-ranged reads with `char_offset` continuation,
settings schema v1 (including the unreadable-file write refusal), the advisory
repeat-tool guard, workspace instruction loading and web message quotes. Tests:
`tests/sessionlayout.test.ts`, `tests/serverlayout.test.ts`,
`tests/sessionsmigrate.test.ts`, `tests/spill.test.ts`,
`tests/spillcli.test.ts`, `tests/readrange.test.ts`,
`tests/settingsschema.test.ts`, `tests/repeatguard.test.ts`,
`tests/instructions.test.ts` and `web/tests/messageQuote.test.ts`, plus
extended session/server/workspace suites. The review hardening adds concurrent
lock-reclaim/stalled-write tests (`tests/sessionlayout.test.ts`) and multi-line
astral continuation tests (`tests/readrange.test.ts`). Wave 29 added the
permission presets, prompt-contract tests and live usage/cache coverage; wave 30
adds kind-stable prompt blocks (`tests/payloadrepair.test.ts`), failed-run
partial usage (`tests/graph.test.ts`, `tests/runtime.test.ts`,
`tests/server.test.ts`) and the web Full-access confirmation
(`web/tests/permissionsUi.test.ts`). Wave 30 also hardens the prompt block
(marker collisions, repair tails, verify kind; `tests/promptsections.test.ts`
pins belt-stable prefixes). Final measured totals for the merged tree,
validated at commit `9f353c4` (the goal-integration code merge; the
docs-only cleanup `92af62a` after it does not change tested code):
package suite **2 488 tests** (2 480 pass, 0 fail, 8 skips on Windows, in both
`npm test` and `npm run test:spawn`), web
suite **668/668**, hermetic CLI E2E **19/19** on sources and `--dist`, fault
injection **7/7**, hermetic server E2E **4/4**, browser E2E **41 PASS, 0 FAIL,
1 opt-in `real` skip** in the raw log over the 40 hermetic scenario blocks
(the `chat/resume` block reports chat and resume as separate lines),
browser-E2E helper tests **20/20** (14 freshness + 6 registry), offline smoke
**PASS**, `npm run typecheck`
green. The last WSL Linux pass remains the `3fe647f` run (on
WSL/Ubuntu, both Node 22.22.2 and 24.16.0 passed typecheck, `npm test` and
`npm run test:spawn` each 2 483 tests (2 482 pass, 0 fail, 1 intentional
Windows-only skip), hermetic server E2E 4/4 — live suites skipped); it was
not re-run for the goal wave. The WSL Node 22 pass on
a `/mnt/c` worktree hit a post-test socket `TypeError` in teardown with zero
failed assertions; the identical suite passed clean on a native ext4
worktree, and the WSL Node 24 pass saw one TUI timing flake that passed on
rerun. The composer model switch adds
`web/tests/modelSwitch.test.ts` and a `model-switch` browser scenario; the
OpenCode session-header fix adds five provider tests
(`tests/providers.test.ts`, `tests/adapters.test.ts`); model-declared effort
adds `tests/effort.test.ts`, `tests/modelcatalog.test.ts` and
`web/tests/modelEfforts.test.ts`; read-only helper subagents add
`tests/subagent.test.ts`, server route/delete coverage,
`web/tests/subagents.test.ts` and the `subagents` browser scenario, and the
dedicated helper route adds `tests/settings.test.ts`,
`tests/runtime.test.ts`, `tests/server.test.ts`,
`web/tests/settingsSubagent.test.ts` and the `settings-subagent` browser
scenario. The Wave 30 WSL Linux pass was **2 082 pass with 1 POSIX-specific
skip** before these additions (Windows reported 2 076 pass with 7 platform
skips then).

Hermetic offline CLI E2E: `npm run test:e2e:cli` (sources) /
`npm run test:e2e:cli:dist` (built `dist/cli.js`) drive the CLI as a
subprocess against the mock provider — **20 scenarios**: consult, chat-repl,
help, work, session+resume, mcp, serve, doctor (`--json`), completions
(`bash`), config (`--json`, masked keys), dry-run (plan text/JSON, no session
file), stdin (`run -`), sessions-json, sessions-show, sessions-search
(human and `--json`, short-query exit 2), sessions-export (Markdown
stdout, `--output` file, missing session exit 1), sessions-fork (whole-session
and `--at` prefix copies, dense `seq`, `parent` sidecar, source untouched,
`--json` result), sessions-rewind (two-turn session rewound honestly, the
session's runtime sidecar cleared while another session's sidecar is
untouched, `--json` summary), sessions-backup-restore (quiescent
`sessions backup` manifest + session files, `sessions restore` byte-identical
round trip, `--dry-run` restore writes nothing, non-empty target without
`--force` refused) and style (FORCE_COLOR/
NO_COLOR paint matrix, `stripAnsi` byte-identity, machine modes escape-free,
palette pinning). Both runners pass all 20 scenarios (`node e2e/cli.ts` and
`--dist`). The human consult scenario's anchors follow the text
layout — separated envelope blocks, the `── decision ──` rule, the compact
`tokens … in / … out · … calls` footer and no `tokens:` line on stdout — and
piped output is compared under `--live` and `--no-live` (both must be
byte-identical to the un-flagged run on stdout and stderr, with no activity
rows and zero escape bytes), while the machine-mode scenarios stay
byte-identical. The canonical gate also diffed the piped human output against a
pristine `957d11b` worktree (identical for consult and work), with
`--mode print`/`--dry-run` byte-identical and `--json` identical apart from
random envelope ids. CI runs both (see [CI coverage](#ci-coverage)).

The CLI-ergonomics suite also covers `config`'s provenance precedence
(flag > role env > shared env > preset > settings > default) and key masking,
`run --dry-run` (no session write, no provider call), `run --task-file`, and
`run -` over piped stdin (spawned subprocess, blank/oversized input exits 2).

## Web workspace (`web/`)

```powershell
cd web
npm test                # every web suite below (node:test, offline)
```

The suite (`tests/chat.test.ts`, `tests/timeline.test.ts`,
`tests/drafts.test.ts`, `tests/palette.test.ts`, `tests/sessionStatus.test.ts`,
`tests/recents.test.ts`, `tests/density.test.ts`, `tests/find.test.ts`,
`tests/search.test.ts`, `tests/workspaceOrder.test.ts`,
`tests/mentions.test.ts`, `tests/streaming.test.ts`,
`tests/basecommands.test.ts`, `tests/composerKeys.test.ts`,
`tests/keybindings.test.ts`,
`tests/providerSettings.test.ts`, `tests/uiPrefs.test.ts`,
`tests/queueState.test.ts`, `tests/approvalSession.test.ts`,
`tests/folding.test.ts`, `tests/composerStatus.test.ts`,
`tests/todo.test.ts`, `tests/recall.test.ts`,
`tests/approvalPolicy.test.ts`, `tests/steering.test.ts`,
`tests/sessionFork.test.ts`, `tests/sessionRewind.test.ts`,
`tests/runUndo.test.ts`, `tests/sessionExport.test.ts`,
`tests/compactionSettings.test.ts`, `tests/acceptanceSettings.test.ts`,
`tests/credentialPatch.test.ts`, `tests/tokens.test.ts`) covers the
envelope→group-chat projection, the runtime-event timeline merge, per-session
unsent drafts, palette building/scoring/filtering, sidebar row status, the MRU
workspace list, the persisted UI density preference, find-in-transcript
matching, content-search result shaping plus export helpers, the workspace
ordering helpers, the composer mention trigger/filter/insert model, the
bounded live-token streaming accumulator, the base-command catalogue merge
(sorting, discovered-shadowing, alias search, typed-command resolution,
compact request shape, old-backend fallback), the pure composer key
contract (IME/repeat-safe submit, `Ctrl/⌘+Enter`, picker accept/dismiss,
double-`Esc` window), the Settings → Providers preset model (tolerant
`seed`/`customized` normalization, inline detail open/selection, draft dirty
tracking, role usage badges, delete/reset eligibility and impact copy, reset
response merge, add-form validation, keyboard arithmetic) plus model discovery
(only OpenAI-compatible kinds are probeable, the monotonic stale-token guard,
ready/empty/error/unsupported states including the old-backend 404, tolerant
model-id parsing, and the explicit Add-to-draft merge — 29 tests), the
acceptance-settings model (fail-soft old-backend reads, strict JSON argv and
timeout bounds, reset/dirty tracking, and pinned overlays that can never be
persisted), the credential patch model (blank means unchanged, replacement and
clear are mutually exclusive, and explicit clearance sends no key material),
the queue-visibility projection (`tests/queueState.test.ts`, 19 tests: FIFO order
and 1-based positions from the newest-first backend list, per-session grouping,
bounded rows and the honest hidden count, single-line task previews, optimistic
insert/remove, and no dock for an old backend without active records), the
approval answer/scope helpers and the additive approval preview
(`tests/approvalSession.test.ts`, 19 tests: the applied-scope echo, the honest
one-shot fallback notice for an older backend, scope resolution never inferring
session scope, `approvalDetailOf`/`approvalPreviewOf` keeping and bounding the
additive detail, the runtime projection carrying it (old backends keep no
field), plain-text-only preview content (HTML-looking text round-trips verbatim,
no HTML built), and the request reason retained on the resolved card), step
folding
(`tests/folding.test.ts`, 16 tests: stable ids, which rows fold (completed-run
tool/audit only, never conversation or the followed run), single-row and
`minRows` behavior, hidden-audit/docked-approval handling, expansion order and
offset-aware keys, honest pluralized summaries), composer status seats
(`tests/composerStatus.test.ts`, 10 tests: no-data means no seat, models gated on
loaded settings, the permission seat naming the effective approval mode per
workspace context (and the fail-closed `ask` fallback), exact audit
char/tool counts, defensive formatting, ordering and `formatCharCount`
bounds), the plan projection (`tests/todo.test.ts`, 11 tests: last
`todo_updated` wins, empty list is a real clear, malformed/oversized snapshots
are tolerated, bounded selection with truthful hidden counts, summary counts,
and no plan leaking across sessions), the speaker labels (the
operator reads "You"), the persisted conversation preferences + transcript
visibility filter (prompt audits are opt-in), the composer prompt-history
recall (`tests/recall.test.ts`, 7 tests: the versioned bounded store with
consecutive dedupe, the fail-soft read of corrupt/wrong-version/blocked
storage, record-only-on-acceptance, the newest-first browsing state machine
with byte-exact draft stash/restore, and the caret/IME/repeat/modifier-safe
key classifier), the Settings → Permissions model
(`tests/approvalPolicy.test.ts`, 16 tests: the four-preset catalog and its
stored-mode mapping, the honest copy per preset, the Full access danger
warning, strict preset/mode alias normalization, the fail-soft
`GET /api/settings` section (old backend = unsupported + Ask), the save
patch omitted for an unsupported backend and for a server-pinned mode (a
pin is never persisted by a normal save), and the pinned/unsupported
read-only reasons), the source-level Permissions wiring
(`tests/permissionsUi.test.ts`, 4 tests: renamed Settings section +
initial-section prop, preset cards with stored mode/danger, App/Composer
deep-links, and the live `usage` frame updating the footer rather than the
timeline), the keybinding store/model (`tests/keybindings.test.ts`,
13 tests: defaults and canonical chords, validation (Mod required, printable
key, Alt/duplicate/reserved refusal with the complete documented reserved set
pinned by a table-driven test), the versioned bounded fail-soft store and its
repair rules, event parsing/matching with Ctrl/Cmd equivalence, conflict-aware
rebinds, platform labels, and the dynamic `/help` entries), and the
design-token layer (`tests/tokens.test.ts`, 16
tests: every `var(--x)` reference in `style.css` and the 17 migrated component
sheets is defined, every core colour token exists in the light block and both
dark blocks — which must stay identical —, the spacing scale is complete and
ordered, no colour literal is left in the migrated sheets, canonical
radius/scale-spacing literals are banned there too, `theme.ts`
stays mapped to the colour tokens, the 97-token inventory is pinned, the
accent variants and their light/dark parity are checked, the role palettes
override the three role tokens and their three decorative fill companions
(the default palette's fills equal its role tokens) and are held to the
computed white-on-fill WCAG-AA floor, and the accent-text
WCAG-AA floors plus the computed naive-ui primary-family contrast floors fail
with the exact pair and ratio), and the wave-23 web models: mid-run steering
availability/help/notice copy (`tests/steering.test.ts`, 6), session fork
request/success/refusal copy + availability (`tests/sessionFork.test.ts`, 5),
the rewind action/preview/outcome model including the compaction floor and
sidecar-clear disclosure (`tests/sessionRewind.test.ts`, 14), the run-scoped
file-undo preview/apply/discard vocabulary and notices
(`tests/runUndo.test.ts`, 12), and the self-contained HTML export helpers
(`tests/sessionExport.test.ts`, 2); 796/796 web tests. The modules are
dependency-free at runtime, so plain `node --test` runs them
via the `tests/register-ts.mjs` bootstrap (a tiny resolve hook for the
extensionless imports); `npm test` wires that up. The full `web/` gate also
includes `npm run build` (see the smoke test above).

## TypeScript reference (`typescript/`)

Zero-dependency; documents the `PROTOCOL.md` contract and is not modified by
feature work.

```powershell
cd typescript
node src/selftest.ts
node tests/run-all.ts
```

`node --test tests/` also works where spawning child processes is allowed
(in sandboxes it can fail with `EPERM` — use `run-all.ts` there). On the
canonical run the reference selftest passes and `node tests/run-all.ts` is
**35/35**.

Coverage: envelope and payload validation, model output parsing, `sanitize_payload`,
the consult/work/revise loop, configuration precedence, and session persistence
(`tests/session.test.ts` — JSONL round-trip, resume with dense seq numbering,
missing/corrupt files). The `selftest` also includes an offline persistence
round-trip.

## End-to-end (E2E)

Two automated E2E layers complement the unit suites. Both are hermetic:
temp dirs, free ports, mock/scripted providers only, child processes reaped
after every run.

**Browser E2E** — `e2e/` (own package; `playwright` is the only dependency).
It drives the installed Edge headless, so no browser download is needed:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/e2e-test.ps1
# or directly (repo root):
node e2e/run.mjs
```

The backend serves the packaged `packages/harness/web` copy before the repo's
`web/dist`, so a stale packaged copy could shadow a fresh build. The runner
now guards this itself: before any scenario it compares the two trees by
relative-path set and file content and, when they differ, re-runs the
publisher's copy from `web/dist` (the same `cpSync` as `npm run sync-web`,
building nothing) and logs `packaged web: resynced … (N files; reasons)`;
a missing `web/dist` fails with the exact build command. The comparison is
the pure `compareWebTrees` in `e2e/web-freshness.mjs`, covered by
`e2e/web-freshness.test.mjs` (14 tests, including the E2E-G1 regression
pinning `e2e-test.ps1` to fail fast on web build errors, `ca1d8dd`) —
offline and deterministic.
`scripts/e2e-test.ps1` runs those freshness tests before the browser
scenarios, so a guard regression fails the E2E gate too (the browser run is
the last step).
The guard mirrors an existing build; it never rebuilds `web/`, so rebuild
after a web change before a browser run.
`npm run sync-web` (from `packages/harness`) remains the command for
refreshing the copy that ships in the npm tarball.

Scenarios, in suite order: `chat` (group-chat run with the mock provider —
distinct role bubbles, no raw-protocol leakage), `resume` (reload/continue),
`approval-allow` and `approval-deny` (approval card → file on disk →
changed-file diff, allow and deny paths), `stop`, `mobile` (the 390 px drawer
starts closed, chat inert while open, Escape/backdrop close it, focus returns to
the trigger), `appearance-density` (Settings → Appearance cards keep their
natural height and unclipped copy under compact density while the sidebar footer
theme switch shrinks, and the density choice survives a reload),
`provider-reset`, `folding` (completed-run tool rows fold into an
`aria-expanded` disclosure, the followed run stays open, expand/collapse in
place, per-session reset), `plan-dock` (Plan dock counts/markers/bounded
`+N more` expand and the polite announcements, including "Plan cleared."),
`composer-seats` (role models plus the prompt-audit context seat, with no token
wording), `model-switch` (the composer's Models chip opens the two-level
switch: Senior/Junior root rows, the current model checked, a searchable
provider-grouped catalog with keyless providers hidden behind an explicit
toggle, and selecting a seeded preset persists
`provider_ref` + `model` through `PUT /api/settings` with the chip and check
mark refreshing; Escape backs out one level), `subagents` (a seeded read-only
helper appears as a `Subagents · N` header chip; the tree shows its status,
activity, elapsed time and tokens; clicking a row opens the read-only
transcript drawer with the task, tool call and final report; the parent
composer is inert while the drawer is open and Escape restores it), `settings-subagent` (Settings → Models & roles shows the third Subagent card; a manual model/base URL/key saves through the dialog, persists the helper route, keeps the key masked and sealed on disk, and a reload seeds the card with the key marked set), `hero-starters` (landing and empty-session hero; starters prefill only
an empty composer, a preserved draft wins with a notice) and `approval-reason`
(a delete approval shows the documented reason on the pending card; its
collapsed-by-default preview toggle exposes the bounded diff as plain text —
`aria-expanded`/`aria-controls`, `+N -M` counts, literal HTML in the removed
line stays escaped text and runs no handler — collapses again, the resolved
history card keeps the same reason verbatim and drops the pending-only
preview, Allow removes the file, no raw markers), plus `composer-recall`
(after two accepted submissions, Up/Down recall walks them newest-first in the
real textarea, the pre-recall draft is restored byte-exactly, multiline recall
fires only at the absolute edges, an inactive ArrowDown falls through to the
native caret-to-end movement, nothing submits during navigation, and the
history survives a page reload), plus `workspace-drag` (three API-created
workspaces render as sidebar groups; dragging one group onto another header
via its grip handle shows the insert indicator and source dimming, reorders
the sidebar optimistically, persists the new order through
`PUT /api/workspaces/order`, clears the indicators, leaves session
selection/filtering and header collapse untouched, hides the handles while
filtering, and the group menu Move up/Move down fallback still reorders and
And another wave-10 browser addition: `reasoning-replay` (a fixture-backed
streaming run whose scripted server emits `delta.reasoning_content`; the
session sidecar must hold bounded `reasoning` runtime events and a plain
session must hold none; after a page reload the collapsed
`Thinking · replayed` rows match the sidecar, expanding shows escaped plain
text — an injected `<img onerror=…>` payload stays text and runs no handler —
the over-long record keeps its head+tail plus the clipping marker and stays
bounded, and switching to the plain session shows no replay rows), plus
`appearance-accent` (Settings → Appearance's native Accent radio group:
a keyboard-only move to Violet flips the root `data-accent` attribute and the
computed `--accent`/`--accent-text` tokens in light and after switching to
dark (the dark accent text clears WCAG AA 4.5:1 against the panel surface), a
native naive-ui primary control (the Settings primary action) follows the
accent in light and dark and returns to the base blue after restoring it, the
choice survives a reload, restoring Blue returns the base palette, and the
theme/density cards keep their count and measurements), plus `keybindings`
(Settings → Keyboard rebinds the three modifier global chords: capture
Control+Shift+P for the command palette via real key events, the row and the
header chip update and the choice is persisted in the versioned
`two-brothers.keybindings.v1` document; a conflicting binding is rejected with
an inline `role=alert` message and is not saved; Escape cancels capture
without closing Settings; the rebound chord opens the palette while the old
Ctrl+K no longer does; `?` still opens `/help`, whose palette row shows the
custom chord and a rebindable badge while Esc/Esc stays fixed; after a reload
the custom chord is live and the old one dead; Reset all restores Ctrl+K and
the defaults and the custom chord stops working; console guard clean), plus
`appearance-roles` (Settings → Appearance's native Role colours radio group:
the theme/density `.appearance-card` count stays 5; a keyboard-only move to
High contrast flips the root `data-roles` attribute and the computed
`--senior`/`--junior` role tokens, their
`--senior-fill`/`--junior-fill`/`--operator-fill` companions and the rendered
role dots in light and after switching to dark (the dark contrast palette's
dedicated darker fills keep the white initials at AA while staying distinct
from its lightened role text tokens), the default palette's fill companions
equal its role tokens (unchanged look), the choice survives a
reload, Neutral shows the muted labels-only palette, and restoring Default
returns the base role colours), plus `cooperation-surfaces` (a run-created
file is previewed as "will be deleted" and is gone after applying
"Undo file changes…"; the session row's "Fork session…" opens a copied
two-turn session while the source session file stays byte-identical; rewinding
the fork's second turn removes it and everything after it from the transcript
and the session file; and a rejected mid-run steer keeps the draft while an
accepted Alt+Enter steer clears it and reports the queued notice), plus
`tab-title` (the selected session's `document.title` is
`<session title> — Two Brothers`; a fixture-held model opening makes the
documented `▶ ` running marker observable with a deterministic poll, the parked
real approval shows `! `, completion returns to the plain title, a selected
session never carries the unread count even when another session has an
unread run, deleting the open session leaves no selection so
`(1) Two Brothers` shows, and opening the unread session consumes it), and
`settings-advanced` (Settings → Advanced's Auto-compaction card lists its four
labelled budgets and their effective-value lines; a negative value is refused
by the number input's native floor and sends no `PUT /api/settings`, while a
native-valid but non-whole value is an inline `role=alert` with `aria-invalid`
that blocks the save before any PUT; a corrected save rides the dialog's single
Save action, persists the budgets in `sessions/settings.json`, and the
persisted values plus their effective lines survive a reload; the executable
acceptance overlay is visible and read-only, and even a programmatic partial
edit cannot put `acceptance` in the PUT), `settings-acceptance` (plain backend:
invalid shell-string argv and timeout block before PUT; valid argv/timeout/
required persist and reload; reset restores displayed values; blank command
clears the saved verifier), `settings-key-clear` (manual Senior key: blank input
preserves it, cancelling confirmation sends nothing, confirmed Save sends only
`clear_api_key: true`, and the key is gone from the response), plus
`stream-follow` (a scripted fixture seeds a 200-turn session and paces the
run's opening as genuinely paced SSE content chunks, so the stream draft grows
frame by frame; a reader who wheels up keeps the anchored row and its distance
from the bottom while the draft grows, and a reader parked at the bottom
follows the same growth — sampled in-page once per animation frame, since
cross-process polling cannot bracket a live stream), plus
`stream-follow-touch` (on a hasTouch 390×844 context, a native CDP touch swipe
up the history clears the bottom pin: token growth while the finger is held
still must never yank the reader back to the bottom, the post-swipe scrollTop
must reach quiescence, and subsequent token/scrollHeight growth must keep the
topmost visible user row's viewport offset stable within ±2px while the
bottom edge recedes — anchor-row offset stability, not a constant scrollTop —
while the pre-swipe phase proves at-bottom streaming still follows), plus
`session-delete-recreate` (delete a session that has completed a run, then
create a fresh session and assert retired run record/usage/error/unread/queue/
composer/transcript/footer state is not imported; the fresh session can submit
and complete a run). The
hermetic scenario list is owned by `e2e/scenario-registry.mjs`
(`HERMETIC_LABELS`) — the single source of truth for `e2e/run.mjs` and its
missing-backend SKIP report, guarded by `e2e/skip-registry.test.mjs`; it
currently holds **55 labels** (56 hermetic result names, with `queue-run-next` after `queue-force`). The prose above narrates the recent waves, not
every scenario, so it is neither the count nor the enumeration. The last
**full-matrix** validated run is the web-controls integration merge `f05a719` —
**46 PASS, 0 FAIL, 1 expected real-model SKIP** over those 45 blocks (the
`chat/resume` block prints one line for chat and one for resume), with
browser-E2E helper suites **20/20** (14 freshness + 6 registry), web suite
**796/796**, and `npm run build` green. Program 6 added the
`session-delete-recreate` hermetic scenario to the current registry (46 labels,
47 hermetic result names) and re-validated the full matrix on the merged tree
at `603c9d0`: **47 PASS, 0 FAIL, 1 opt-in `real` skip** in **348.2 s** over
those 46 blocks, with browser-E2E helper suites **20/20** (14 freshness + 6
registry), web suite **853/853**, and `npm run build` green; the `f05a719`
figures above remain the historical record for that commit. Program 7 added no
browser scenario (the web pin/filter/Telemetry surfaces are covered by the
existing matrix plus their unit suites) and re-validated the full matrix on the
merged tree at `2f81c0a`: **47 PASS, 0 FAIL, 1 opt-in `real` skip** in
**345.8 s** over those 46 blocks (and **47 PASS / 0 FAIL / 1 skip** in **348.3 s** in the final release rehearsal, which also passed tarball install and `pack:check`), with web suite **877/877** and
`npm run build` green; the merged-tree smoke recorded package
**3 295 tests / 3 282 pass / 0 fail / 13 skipped**, web **877/877**, CLI E2E
**20/20**, faults **7/7**, reference selftest PASS, and the new suites
`serverlog`, `runhistory`, `runsreport`, `metrics`, `metricsapi`,
`sessionpin`, `supportbundle`, `sessionFilter`, `sessionPin` and
`metricsView`. Program 9 added three more hermetic scenarios (`session-archive`,
`run-history`, `session-trash`; 51 labels, 52 hermetic result names) and
re-validated the full matrix on the merged tree at `158d82d`: **52 PASS,
0 FAIL, 1 opt-in `real` skip** in **385.8 s** (and **52 PASS / 0 FAIL / 1
skip** in **412.5 s** in the final release rehearsal, which also passed
tarball install and `pack:check`), with web suite **904/904**,
the merged-tree package suite **3 368 tests / 3 354 pass / 0 fail / 13
skipped**, CLI E2E **20/20**, faults **7/7**, reference **35/35**, and
`npm run build` green. An independent WSL Ubuntu-24.04 pass on the clean tree
ran the full package suite (**3 368 / 3 364 pass / 0 fail / 4 Windows-only
skips**), CLI E2E **20/20**, reference **35/35**, and faults **7/7**; the new
suites `sessionstrash`, `sessionsgc`, `tuiruns`, `trashView`, `archiveView`
and `runHistoryView` are registered. Program 10 added the `plugins` hermetic scenario to the current registry (52 labels, 53 hermetic result names) and re-validated the full matrix on the merged tree: **53 PASS / 0 FAIL / 1 opt-in `real` skip** in **363.1 s**, web suite **910/910**, merged-tree package suite **3 384 tests / 3 370 pass / 0 fail / 14 skipped**; WSL Ubuntu-24.04 **3 384 / 3 380 pass / 0 fail / 4 Windows-only skips**; CLI E2E **20/20**; faults **7/7**; typecheck/build green. The `plugins` scenario covers plugin discovery cards, enable + Save, per-plugin options, reload, a load error, and a declarative bundle. Program 11 added the `queue-force` hermetic scenario to the current registry (53 labels, 54 hermetic result names) and re-validated the full matrix on the merged tree: **54 PASS / 0 FAIL / 1 opt-in `real` skip** in **356.8 s**, web suite **914/914**, package suite **3 391 tests / 3 377 pass / 0 fail / 14 skipped** (Windows); WSL Ubuntu-24.04 **3 391 / 3 387 pass / 0 fail / 4 Windows-only skips** + typecheck; hermetic CLI E2E **20/20**; faults **7/7**; offline smoke PASS; typecheck/build green. The `queue-force` scenario covers queueing a task while the first run works, waiting for the approval park, sending the queued task into the current run with **Send now**, verifying the forced run stays queued before approval, allowing the approval, seeing the operator bubble and **steer** chip, verifying the queued run is cancelled only after the steer is applied, and the run completing. Program 12 added the `workspace-system-picker` hermetic scenario to the current registry (54 labels, 55 hermetic result names) and re-validated the full matrix on the merged tree: **55 PASS / 0 FAIL / 1 opt-in `real` skip** in **380.0 s**, web suite **919/919**, package suite **3 409 tests / 3 395 pass / 0 fail / 14 skipped** (Windows); WSL Ubuntu-24.04 **3 409 / 3 405 pass / 0 fail / 4 Windows-only skips** + typecheck; hermetic CLI E2E **20/20**; faults **7/7**; smoke/check PASS; typecheck/build green. The `workspace-system-picker` scenario covers cancel, a successful pick and add to workspace, and the 501 fallback. Program 13 (2026-12-03) added the `queue-run-next` hermetic scenario (55 labels, 56 result names) and extended `workspace-system-picker` with the cancel-while-pending phase; on the merged tree the full matrix passed **56 PASS / 0 FAIL / 1 opt-in `real` SKIP** in **380.5 s**, web suite **928/928**, and the package suite **3 449 tests / 3 435 pass / 0 fail / 14 skipped** (Windows). The `queue-run-next` scenario covers queueing two waiters behind a held mock work run, clicking **Run next**, asserting the 200/projection and notice, and proving the promoted task starts next (the other waiter stays queued). WSL Ubuntu-24.04 on the same tree: **3 449 / 3 445 pass / 0 fail / 4 Windows-only skips** in 327.8 s and `tsc --noEmit` PASS; the full release rehearsal passed **7/7** (785.5 s, browser 379.3 s / 0 failures, tarball 7/7, pack:check). The post-program Windows folder-dialog fix (`88cc359`/`755ec39`) added a Windows-only `Add-Type` compile test; targeted picker suite **25/25**, full package suite **3 451 / 3 437 pass / 0 fail / 14 skipped** (exit 0), and independent browser passes on the restarted live server showed the dialog topmost/foreground above the DSH window, with Enter returning `C:\code` and Escape/cancel returning `{"cancelled":true}`. The project-local `.two_brothers` data-directory change added `tests/datadir.test.ts` and workspace sensitive-path cases; merged package suite **3 464 / 3 450 pass / 0 fail / 14 skipped**, CLI E2E **20/20**, typecheck/build PASS. Program 8 added two more hermetic scenarios (`session-pin` and
`settings-telemetry`; 48 labels, 49 hermetic result names) and re-validated
the full matrix on the merged tree at `0e9bc3b`: **49 PASS, 0 FAIL, 1 opt-in
`real` skip** in **354.2 s** (and **49 PASS / 0 FAIL / 1 skip** in **379.3 s**
in the final release rehearsal, which also passed tarball install and
`pack:check`), with web suite **899/899**, the merged-tree
package suite **3 322 tests / 3 309 pass / 0 fail / 13 skipped**, CLI E2E
**20/20**, faults **7/7**, reference selftest **35/35**, and `npm run build`
green. An independent WSL Ubuntu-24.04 pass on the package tree at `4bb8cdf` ran the full
package suite (**3 322 / 3 318 pass / 0 fail / 4 Windows-only skips**), CLI
E2E **20/20**, reference **35/35**, and faults **7/7**; the new suites
`sessionarchive`, `sessionlock`, `runsapi`, `archiveView` and
`runHistoryView` are registered. The `settings-provider-setup` scenario
also cancels and then confirms provider-key clearance, asserts the PUT carries
`clear_api_key` without `api_key`, and verifies `api_key_set` becomes false. The
queue dock and the session-scope approval decisions remain covered by the web
unit suites, not by separate browser scenarios. The
default suite is fully offline; the
opt-in `real` scenario (below) reports `SKIP` unless an endpoint is configured.
For iteration, `TWO_BROTHERS_E2E_ONLY=<substring>` runs only scenario blocks
whose label contains the substring.
Every scenario runs against the TypeScript backend
(`packages/harness/dist/cli.js serve`, built from this checkout). Fixture-backed
scenarios drive a scripted OpenAI-compatible model server
(`e2e/fixtures/scripted-server.mjs`) through the real approval broker, and skip
(never fail) when the built CLI is missing. The suite's temp dirs live under
`<repo>/.e2e-tmp/` (gitignored).

### Package real-model E2E (opt-in)

`packages/harness/e2e/` drives the TypeScript package against LM Studio
(`npm run test:e2e` on sources, `npm run test:e2e:dist` on the built
`dist/`). Same models and endpoint as below; reports land in
`packages/harness/e2e/runs/`. An unreachable endpoint prints `E2E SKIP:` and
exits 0, so the suite stays safe on a machine without LM Studio. CI takes
exactly that path on every push: with
`TWO_BROTHERS_E2E_BASE_URL=http://127.0.0.1:9/v1` the live suites skip and
the hermetic server-status/prompt-audit suites still run (see
[CI coverage](#ci-coverage)).

### Browser real-model E2E (opt-in)

The suite also has a `real` scenario that makes genuine model calls. It is
**off by default** — the normal suite stays fully offline:

```powershell
# Git Bash
TWO_BROTHERS_REAL_E2E=1 node e2e/run.mjs

# Windows PowerShell
$env:TWO_BROTHERS_REAL_E2E = '1'; node e2e/run.mjs
```

Requirements: an OpenAI-compatible endpoint serving both models, pointed at
with `TWO_BROTHERS_LM_BASE` — for example a local LM Studio server at
`http://localhost:1234/v1` (the default baked into the suite is
machine-specific; always set the variable for your setup). The models default
to `spark-x2.6-4b@q4_k_m` (senior) and `lfm3-1.7b` (junior) and can be
overridden with `TWO_BROTHERS_E2E_SENIOR_MODEL` and
`TWO_BROTHERS_E2E_JUNIOR_MODEL`; the wall-clock deadline defaults to 10
minutes and is overridden with `TWO_BROTHERS_E2E_DEADLINE_MS`. The suite only
probes the endpoint you give it — it never starts a model server for you, so
with nothing serving it reports `SKIP`.

What it proves, end to end through the real backend and the browser UI:

- per-role provider/model settings (`PUT /api/settings`) drive a run with no
  provider override ("from settings");
- the full consult cycle (senior consult → junior proposal → senior review →
  decision) renders as the same chat groups as the mock scenario;
- the run's SSE stream ends with `run_end status=completed`, and the run
  record carries a numeric `usage` object (`model_calls`, `input_tokens`,
  `output_tokens`, `cached_tokens`);
- total wall time stays under a 10-minute deadline.

Runtime: minutes, not seconds — two real models each answer several times,
so expect roughly 2–5 minutes for the scenario on this machine (the deadline
is 10 minutes). If LM Studio is unreachable or a model is missing, the
scenario reports `SKIP` (never `FAIL`), exactly like a missing fixture.
Without the flag it prints `SKIP real (set TWO_BROTHERS_REAL_E2E=1)`.

## Why spark-x2.6 is not in the CLI

`spark-x2.6` is only reachable through the DSH `xhtoken` provider; it has no
HTTP endpoint, and direct internet access from the sandbox is blocked. The full
cycle on it was run through a `subagent` and captured in
`SPARK-TRANSCRIPT.md`; the capture remains in git history at commit
`157c952`.

## What is not covered by tests

- Real network errors / timeouts / 429s are driven over real loopback TCP by
  the fault-injection runner (`packages/harness/e2e/faults.ts`, part of the
  smoke gate), and real endpoints are exercised only by the opt-in manual
  runners (`e2e/load.ts`, `e2e/serve-load.ts`); WAN latency/load and
  real-provider fault injection stay deliberate manual coverage.
- Production-scale long contexts: the compaction stress suite covers
  cut/serialization and the token-mode budgets, but a wall-clock benchmark on
  true production-size contexts is not in the gates.
- Full parallelism: the web backend is single-user and runs cooperate on one
  FIFO worker (runs queue); the hermetic load suite covers eight concurrent
  queued runs, and the opt-in `serve-load.ts` measures the real pool but is
  not a gate.
- Restart recovery: session JSONL, `*.meta.json`, and
  `sessions/runtime/*.events.jsonl` survive a backend restart, but in-memory
  run state (run records, pending approvals) does not.
