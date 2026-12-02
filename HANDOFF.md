# Two Brothers — handoff

Local working handoff, tracked as the checkpoint record (owner decision
2026-11-14). The frozen historical snapshot is `docs/history/handoff.md`; this
file is the current state for the next session. The previous refresh
(2026-12-02 evening, program 9) is superseded — its detail stays in git
history; release mechanics and evidence live in `docs/release.md`.

Last updated: **2026-12-02** (program 10, plugin UX). **Checkpoint:
`1690cab`** — program 10 is merged into `main` (plugin discovery/reload API,
web plugin-management panel, read-only `plugins list|check` CLI, browser
scenario, docs); this docs refresh is the tracked commit on top and `main` is
pushed. **No tag, publish or version bump.**

Evidence: `.tmp/package-test-p10b.log` (full package suite),
`.tmp/browser-e2e-p10-final2.log` (final matrix; earlier runs are
`.tmp/browser-e2e-p10.log` and `…-final.log`), `.tmp/smoke-p10.log` (offline
smoke), `.tmp/wsl-p10b.log` (Linux/WSL), `.tmp/plugins-panel.png` (visual
check), the lane reports in git history, and the review lane reports.
Machine: Windows, Node v24.13.0, system Edge headless; WSL Ubuntu-24.04 with
Node v24.16.0.

## Current state

| Item | Value |
|---|---|
| Branch / HEAD | `main` = `origin/main` = **`1690cab`** + this docs refresh. Program 10 merged five lanes (API, web panel, CLI, browser scenario, docs) plus lead fixes; `main` is pushed. **364 commits since `v0.0.2`** |
| Published | **STILL 0.0.2 on `latest` and `next`**; tags only `v0.0.1` / `v0.0.2` (`v0.0.2` at `354df89`). **No tag, publish or version bump this session.** The GitHub Release *page* for `v0.0.2` remains the one owner-manual step (no `gh` CLI) |
| This session | Program 10 ("plugin UX"): `GET /api/plugins` now reports the plugin directory, per-plugin file/version/hooks/MCP servers and bundle surfaces; `POST /api/plugins/reload` re-imports modules/bundles without touching settings; Settings → Plugins is a discovery panel (cards, staged enable, enabled-only options editor, reload, notes, missing-selection warning, always-on bundles); `two-brothers plugins list\|check` provide read-only CLI diagnostics with strict opt-in preserved; a hermetic `plugins` browser scenario. Review fixes: options can no longer enable a plugin implicitly (409 + UI gating), dead CLI scan code removed, docs/testing history preserved. **Nothing removed, no branch deleted.** |
| CI | The push triggered the GitHub workflow for the new `main`; results were **not observed** in this session (no `gh` CLI). The last observed green runs remain [45813789753](https://github.com/nik1138/two-brothers-harness/actions/runs/45813789753) at `6ba53ed` and [45821219237](https://github.com/nik1138/two-brothers-harness/actions/runs/45821219237) at `2347d7c` |
| Merged-tree package gate | Full package suite **PASS**: **3 384 tests / 3 370 pass / 0 fail / 14 skipped**; typecheck/build PASS. Web suite **910/910**, `vue-tsc`/Vite build PASS. Browser matrix **53 PASS / 0 FAIL / 1 opt-in `real` SKIP** in **363.1 s** over the 52 registry labels. Root `npm run check` **PASS** (122 dist files). Offline smoke **PASS** (package + reference selftest + web). Release rehearsal was **not run** this program (no packaging/version change); smoke, tarball-independent CLI E2E, browser and WSL cover the change |
| Linux / WSL | **PASS** on the merged tree: full suite **3 384 / 3 380 pass / 0 fail / 4 Windows-only skips** in 308.5 s and typecheck PASS. CLI E2E **20/20** and faults **7/7** were run on Windows against the same sources |
| Packaging | No dependency/version edit. 0.0.2 figures still stand: **428 files / 1.66 MB packed / 6.77 MB unpacked**; no publish rehearsal this program |
| Live serve | **Not running** — no listener on `:8600`. `packages/harness/sessions/.writer.json` is still a stale lock (`owner: serve`, `pid 85188`, dead); `doctor` reports `writer-lock: warn`, `support` reports `state: "stale"`, and `sessions lock` shows it explicitly. `sessions unlock` can remove it after the usual operator check |
| Provider settings | Unchanged since 2026-11-26: one encrypted provider key plus the local `lmstudio` provider and role settings in `packages/harness/sessions/settings.json`; the owner should still confirm the re-created key/roles are intended |
| Worktrees | **148** registered; **nothing removed** this session. The program-10 lanes (`p10-plugins-api`, `p10-plugins-cli`, `p10-web-plugins`, `p10-docs-plugins`, `p10-review`, `p10-review2`) remain, as do all earlier program-3–9, improvement, audited and superseded worktrees (cleanup is D1) |

## Program 10 (2026-12-02, plugin UX)

| Branch / tip | Merge | What landed |
|---|---|---|
| `feat-plugins-api` @ `a99fe52` | `a9b2353` | `PluginManager.describe()` reports top-level `directory`, per-plugin `file` (module/bundle dir), code `manifest.version`, distinct `hooks`, contributed `mcpServers`, and bundle `surfaces`; `GET /api/plugins` uses one discovery payload helper; new `POST /api/plugins/reload` re-imports modules/bundles, clears the previous run's binding notes and returns the same payload with no settings write; tests cover metadata, reload of an on-disk edit, error repair, diagnostics omission and concurrent reloads |
| `feat-web-plugins` @ `04b24f8` | `7cff17c` | Settings → Plugins rebuilt: directory row + **Reload plugins** with status, discovery cards for every code plugin (enable checkbox staged until Save, code/state badges, description, per-scope tools, hooks/MCP lines, version, enabled-only options editor), missing-selection warning, always-on bundle cards with version/surfaces, plugin notes, load-error details, empty state; `SettingsDialog` refreshes descriptors after Save/reload; tolerant API client fields (`directory`, `diagnostics`, `file`, `surfaces`, `hooks`, `mcpServers`) and a `reloadPlugins()` POST client |
| `feat-plugins-cli` @ `ea1ee3d` (`d0ad075` + docs follow-up) | `5a102cc` | `two-brothers plugins list` (listing, exit 0) and `plugins check` (exit 1 on load error or selected-but-missing name) with `--plugins-dir`, `--sessions-dir`, `--json`, and `check --all` (explicitly imports every discovered code plugin); default strict opt-in is untouched (unselected code never imported); human and JSON reports; docs/cli-reference section; the docs↔CLI flag guard was scoped per command so a command outside run/chat/tui/serve can document its own flag |
| `test-e2e-plugins` @ `d24442a` | `f3a6fd6` | Hermetic `plugins` browser scenario: temp plugins dir (code plugin with schema, broken plugin, command+skill bundle), discovery assertions, enable+Save, options apply, on-disk edit + Reload, error disappearance, API agreement, console guard; `startBackend` forwards `--plugins-dir` |
| `docs-plugins-ux` @ `2d15f1e` (`373ef48` + fix) | `b42555d` | `docs/plugins.md` "Managing plugins" (web panel, CLI, troubleshooting), API/UI/CLI-parity updates, quickstart, troubleshooting entries, `docs/testing.md` program-10 evidence, CHANGELOG, backlog decisions |

Lead fixes: `2515a16` described the discovery payload in code; `bb97859`
added enabled/disabled state badges and plural section counts after a visual
check; `1dd500f` closed a review P1 — an options save on a **disabled** plugin
used to append it to the selection, silently opting it in. The route now
returns `409 … is not enabled` and the panel only shows the options editor for
an enabled-and-saved plugin (disabled and staged-enable cards ask for Save).
`1690cab` closed the staged-enable papercut and simplified the CLI scan.

### Reviews and fixes

- Independent review lane (branch `review-p10`, base `6184cd0..b42555d`):
  **CHANGES REQUESTED** for one P1 — the web options editor was shown on
  disabled cards, and `PUT /api/plugins/{name}/options` added the plugin to
  `savedPluginSelection`, so a click silently enabled/executed it. Also two P3s:
  dead `bundleDirs` + symlink-following scan, and a nested `<form>` (verified
  harmless in Edge/Chromium, but normalized).
- Fix `1dd500f` added the server 409 guard (no selection side effect, new
  regression test), gated the editor on saved enablement, replaced the inner
  form with a `<div>`/button, removed the dead scan code, and extended the
  browser scenario to assert the disabled/staged states.
- Re-review of `1dd500f` (`review-p10b`): **ACCEPT** — P1 closed at server,
  UI and E2E layers; both P3s resolved; no test weakened. One non-blocking
  papercut (staged enable could reach the 409) was closed by `1690cab`.
- No product security issue remains: reload never writes settings, strict
  opt-in is preserved, and no new dependencies or protocol changes landed.

### Gates on the merged tree

- Package **3 384 tests / 3 370 pass / 0 fail / 14 skipped**; typecheck,
  build and dist selftest PASS.
- Web **910/910**, `vue-tsc`/Vite build PASS.
- Browser **53 PASS / 0 FAIL / 1 expected opt-in SKIP (`real`)** in
  **363.1 s** over **52 registry labels / 53 hermetic result names**.
- WSL/Linux: full suite **3 384 / 3 380 pass / 0 fail / 4 Windows-only skips**
  and typecheck PASS; Windows CLI E2E **20/20**, faults **7/7**, reference
  selftest PASS.
- Root `npm run check` **PASS** (122 dist files); offline smoke **PASS**
  (package, reference, web). No release rehearsal (no packaging change).

## Decisions recorded 2026-12-02 (plugin UX)

- **Explicit reload, not hot reload.** Plugin file edits are picked up by the
  **Reload plugins** action (or a process restart). Reload re-imports modules
  and bundles, clears previous run binding notes, and never writes settings or
  changes the enabled selection.
- **Discovery-first cards, staged enable, immediate options.** Every
  discovered code plugin is visible as a card. Enablement is staged until
  **Save**; options apply immediately and are schema-validated. Only an
  enabled-and-saved plugin exposes its options editor, and the options route
  returns `409` outside the persisted selection, so options can never opt a
  plugin in.
- **Bundles stay always on.** Declarative bundles are read-only cards with
  version/surfaces; they take no options and cannot be disabled.
- **CLI is read-only diagnostics.** `plugins list|check` inspect and report;
  there is no enable/disable/scaffold/install command. Default strict opt-in is
  unchanged; `check --all` is the explicit code-execution diagnostic.
- **Browser coverage is 52 registry labels / 53 hermetic result names**; the
  new scenario is `plugins`. The suite remains hermetic/offline with one
  opt-in real-model skip.
- **A3b, D1 cleanup, OAuth and release remain owner-gated/deferred**, exactly
  as recorded in `todo.md`/`docs/backlog.md`.

## Next steps (owner-gated unless noted)

- Release decisions A1–A2 (bump/notes/rehearsal → tag → publish → promote; the
  GitHub Release page for `v0.0.2` is still manual).
- D1: decide the unmerged/merged worktrees (147 lane/legacy worktrees plus the
  review lanes; enumerate reparse points first; never recursive-delete).
- Optional polish: plugin scaffold/install flow, a TUI plugin surface, a CLI
  E2E scenario for `plugins`, promote the options 409 detail inline, A3b only
  if the CLI/TUI contract break is accepted, per-surface keybinding epic.
