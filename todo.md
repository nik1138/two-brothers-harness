# Two Brothers — working TODO (what is left)

Local working plan, tracked as the checkpoint record alongside `HANDOFF.md`
(owner decision 2026-11-14). Landed work is **not** listed here — see
`HANDOFF.md`, `docs/backlog.md`, `docs/release.md`, and the git log.

Last updated: **2026-12-05** (release 0.1.0 preparation: the pending refactor
committed, version + CHANGELOG cut, release gates run; no tag, publish or push).

## Current state

- `main` = **local 0.1.0 release-prep commits** on top of the program-13
  checkpoint, **431 commits since `v0.0.2`** (6 prep commits; not pushed).
  Program 13 merged: queue **Run
  next** + authoritative `queue_position`; native-dialog **Cancel**; plugin
  `scaffold`/`install` and the read-only TUI `/plugins`; `workspaces` CLI and
  TUI `/workspace` picker; TUI app-namespace keybindings (v2 `bindings` adds
  `find`/`agents`/`steer`/`external-edit`); 30-day trash retention default and
  list summary. Post-program: the Windows folder-dialog topmost fix and the
  project-local **`.two_brothers`** data directory.
- **Project-local data root**: default store is now
  `<workspace-cwd>/.two_brothers/sessions` (all session JSONL, settings,
  workspaces registry, trash, spill, undo, runtime, subagents). Explicit
  `--sessions-dir` still wins. `.two_brothers` is a sensitive workspace path
  for model tools. The live store was moved there on 2026-12-03.
- **0.0.2 is still the published release**: tag `v0.0.2` at `354df89`;
  `latest` = `next` = **0.0.2**. **0.1.0 is prepared** — version 0.1.0 in
  `packages/harness/package.json`, lockfile synced, `CHANGELOG.md`
  `[0.1.0] — 2026-12-05` cut, release gates run — but **not tagged, pushed or
  published**. `docs/release.md` carries the publish/promote steps; the GitHub
  Release pages remain owner-manual steps.
- **CI**: results were **not observed** (no `gh` CLI). Last observed green runs
  remain `6ba53ed` (run 45813789753) and `2347d7c` (run 45821219237).
- **A live `serve` is running** on `127.0.0.1:8600` (pid **151372**, restarted
  2026-12-03T11:03:30Z from the rebuilt dist with the `.two_brothers` default)
  and legitimately holds `packages/harness/.two_brothers/sessions/.writer.json`.
  The previous server was stopped, its stale lock removed with `sessions
  unlock --sessions-dir sessions`, and the legacy store moved to
  `.two_brothers/sessions`. `sessions lock` reports `live`; **do not
  unlock/remove it**.
- **Merged-tree gates (Windows, 0.1.0 prep, 2026-12-05)**: package **3 471
  tests / 3 457 pass / 0 fail / 14 skipped** in both `npm test` and
  `test:spawn`, typecheck + build PASS; web **947/947**, `vue-tsc`/Vite build
  PASS; hermetic CLI E2E **20/20** on sources and `--dist`; faults **7/7**;
  selftest PASS; root `npm run check` PASS (171 dist files); `publint` +
  `attw` PASS; **full rehearsal PASS 7/7 in 702.5 s at `38662b8`** (smoke
  337.2 s, tarball smoke 10.3 s / 7/7, `pack:check` 7.9 s, browser matrix
  **63 PASS / 0 FAIL / 1 opt-in `real` SKIP** in 343.5 s, final tree clean).
  **Not rerun for this cut:** independent subagent E2E lanes and WSL/Linux.
  Last recorded WSL run (2026-12-03 tree): 3 449 / 3 445 pass / 0 fail / 4
  Windows-only skips + typecheck PASS.
- Packaging: 0.1.0 tarball **693 files / 1.96 MB packed / 8.16 MB unpacked**
  (342 `.map` files = 2.70 MiB); `docs/release.md` figures updated.
- **Live serve (2026-12-05):** not running — pid 151372 exited and
  `127.0.0.1:8600` is unreachable. `sessions lock` reports **stale** for
  `packages/harness/.two_brothers/sessions/.writer.json`; the file was not
  removed or unlocked here (the next `serve`/TUI replaces it).
- **D1 audit (read-only):** **170** registered worktrees (158 pre-existing + 12
  program-13/Windows/data-dir lanes). The inventory at
  `.tmp/d1-inventory-2026-12-03.md` found
  **5 worktrees/branches with commits not on `main`** — `test-stream-scroll-touch`,
  `docs-release-e2e-count`, `fix-stream-follow-touch-test`, `test-stream-scroll`,
  `docs-dev-reviewed-status` — plus the old `dev` branch (75 unmerged commits).
  None were removed. This contradicts the 2026-12-02 claim that every unmerged
  worktree had no unique work; audit again before any D1 cleanup.
- **Provider settings (shape audit, 2026-12-03):** roles are `lmstudio` +
  `http://localhost:1234/v1` + model `lfm3-1.7b`; one encrypted `opencode-go`
  provider key and the `lmstudio` provider (models include
  `spark-x2.6-4b@q4_k_m`, `lfm3-1.7b`, `ternary-bonsai-2.5-27b`) are stored.
  The owner should confirm this is the intended live-app configuration.

## Operational (do first)

- [x] **Try the real Windows system dialog once** — done 2026-12-03 after the
  topmost fix: the web **Choose folder…** flow opened the native dialog above
  the fullscreen app (topmost/foreground), accepting it returned the picked
  path, cancel left the current folder intact, and the new **Cancel the system
  folder dialog** button settled the request. Independent browser passes 6/7
  and the lead's live API probe proved it; the earlier manual attempt found
  the original behind-the-app bug.
- [x] **Writer-lock state** — the previous live servers were stopped for the
  dialog upgrade and the `.two_brothers` migration; each dead-pid lock was
  verified stale and removed with `sessions unlock`; the current `serve`
  (pid 151372) holds a live lock in `.two_brothers/sessions`.
- [x] **Move the live store under `.two_brothers`** — stopped the server,
  unlocked the legacy store, created `packages/harness/.two_brothers`, moved
  `sessions` to `.two_brothers/sessions`, restarted from the rebuilt dist; the
  API lists all 5 sessions and `/api/health` is OK.
- [x] **Confirm the live provider key and role settings** (see the shape audit
  above). Verified 2026-12-03: stored config is internally consistent and matches
  the documented shape audit — roles `lmstudio` + `http://localhost:1234/v1` +
  `lfm3-1.7b` (senior/junior), subagent `ternary-bonsai-2.5-27b` effort `low`;
  `opencode-go` preset carries one encrypted key (`dpapi1:…`) and ~38 models;
  `lmstudio` preset carries `spark-x2.6-4b@q4_k_m`, `lfm3-1.7b`,
  `ternary-bonsai-2.5-27b`; schema valid v1; secret encrypted at rest. Owner
  confirmed intended. Storage: `packages/harness/.two_brothers/sessions/settings.json`;
  inspect via `config --json` or `GET /api/settings`. No changes made.
- [x] **Trash/GC housekeeping:** `sessions trash list` is empty today; a
  `sessions gc --older-than-days 30 --dry-run` on a copy of the store (the live
  serve holds the real lock) reported nothing older than 30 days. Adopted routine
  2026-12-03 (owner accepted): keep 30-day defaults and explicit-only deletion.
  Weekly: `sessions trash list` + `sessions gc --older-than-days 30 --dry-run --json`
  (against a copy or stop serve only for an actual purge). Purge trash only when
  oldest age ≥ 30 days, first with `--dry-run`. Run `sessions gc --older-than-days 30`
  monthly, or sooner if dry-run shows substantial volume; always `--dry-run` first.
  Optional non-deleting weekly notification reminder; no automatic purge. Derived
  artifacts only (undo/spill/runtime/subagents); session JSONL/metadata/settings/
  lock/trash never touched. Evidence: trash 0 entries/oldest_days null; GC 0 files
  /0 bytes in all four categories; runtime 4 files ~983 KB oldest 2026-11-26;
  spill 1 file ~20 KB; subagents 2 files ~3 KB.
- [x] **D1 cleanup:** decided 2026-12-03 (owner approved). Removed 5 branches/
  worktrees: `test-stream-scroll-touch` (C:/code/tb-lane-touch), `docs-release-e2e-count`
  (.tmp/worktrees/release-doc-count), `fix-stream-follow-touch-test`
  (.tmp/worktrees/stream-follow-touch), `test-stream-scroll`
  (.tmp/worktrees/stream-scroll-test), and old `dev` (75 unmerged commits, orphaned).
  Junctions in the two e2e worktrees were removed first with `cmd /c rmdir`
  (non-recursive, link-only) before `git worktree remove --force`. Kept
  `docs-dev-reviewed-status` as historical record (not merged). Evidence:
  D1 audit subagent report; worktree directories verified absent; branches deleted.

## Release 0.1.0 (2026-12-05)

- [x] **Commit the pending refactor** — harness module split (`src/cli/*` plus
  provider/server/workspace/TUI helper modules; 64 files) and web split
  (`MarkdownBlocks`, `ModelSwitchMenu`, `useTranscriptFind`, `useEffortOptions`,
  `settingsPatch`, `fsPath`/`sidebarGroups`/`errorText` with unit suites;
  23 files), plus the deferred-keybinding/web-parity docs record.
- [x] **Bump to 0.1.0** — `packages/harness/package.json` and the lockfile
  workspace entry (version-only diff).
- [x] **Cut the CHANGELOG** — `[Unreleased]` → `## [0.1.0] — 2026-12-05` with a
  Highlights block; the never-published `0.1.0` pre-publication entry is now
  `0.1.0-dev (unpublished)`.
- [x] **Refresh `docs/release.md`** — status line, 0.1.0 publish/promote steps,
  gate evidence, measured 0.1.0 tarball figures; README/quickstart/package
  README stay at 0.0.2 until 0.1.0 is promoted to `latest`.
- [x] **Release gates** — package 3 471 / 3 457 pass / 0 fail / 14 skipped in
  `npm test` and `test:spawn`; typecheck + build; web 947/947 + build; CLI E2E
  20/20 sources and 20/20 `--dist`; faults 7/7; selftest; root check (171 dist
  files); publint + attw; **full rehearsal PASS 7/7 (702.5 s) at `38662b8`**
  including the browser matrix (63 PASS / 0 FAIL / 1 opt-in SKIP).
- [x] **Repair CP1251 mojibake** (`38662b8`) — restored corrupted dashes,
  ellipses, arrows, `⌘` and the seat chevron in `Composer.vue`/
  `ModelSwitchMenu.vue` (introduced by the extraction; caught by
  `composer-seats`) and pre-existing occurrences in `docs/keyboard.md`,
  `docs/backlog.md`, `src/metrics.ts`, `src/cli/chat.ts`, `src/cli/sessions.ts`.
- [x] **Independent subagent E2E lanes on `ace3544`** — CLI E2E **20/20**
  sources + **20/20** `dist`, faults **7/7**, selftest PASS (gate-cli2);
  browser matrix **56 PASS / 0 FAIL / 1 SKIP** `real` (gate-browser);
  packed-tarball smoke **7/7** + `pack:check` exit 0 (gate-tarball).
- [ ] **Owner: WSL/Linux pass** — BLOCKED: Ubuntu-24.04 has no Linux Node >= 22;
  install Node 22/24 in WSL and run typecheck + full suite (see
  `.tmp/gate-linux-evidence.md`).
- [ ] **Owner: publish 0.1.0** — `git tag v0.1.0 && git push origin v0.1.0`
  (or Actions → publish → Run workflow), verify `@next`, promote to `latest`,
  update README/quickstart/package README, create the GitHub Release page.

## Completed this checkpoint (2026-12-03, program 13)

- [x] **Queue Run next** — `POST /api/runs/{run_id}/run-next`; additive
  `queue_position` on active run records; web dock action with authoritative
  refresh; browser `queue-run-next` scenario.
- [x] **Native picker cancel** — `AbortSignal` in `fspick`, loopback-only
  `POST /api/fs/pick-directory/cancel`, single-flight slot released at cancel,
  web **Cancel the system folder dialog** action, tests (second cancel is 409).
- [x] **Windows native dialog visibility fix** — the picker dialog was created
  but stayed behind a fullscreen app (background process, no foreground
  rights). Removed the offscreen owner form; a bounded `Add-Type` C# promoter
  now forces the real `#32770` dialog `WS_EX_TOPMOST` + `BringWindowToTop`
  with a corrected `AttachThreadInput` foreground fallback. Verified from the
  actual web UI on the live server (dialog topmost/foreground above DSH;
  Enter returned `C:\code`; Escape/cancel returned `{"cancelled":true}`);
  Windows-only compile-probe test added.
- [x] **Plugin scaffold/install** — `plugins scaffold`, `plugins install`
  (code file or bundle, symlink refusal, dry-run, force), tests; `clihelp`.
- [x] **TUI `/plugins`** — read-only directory/selection/loaded/bundles/
  diagnostics report.
- [x] **Workspace CLI + TUI picker** — `workspaces list|add|remove|rename` and
  `add --pick`; TUI `/workspace` read-only when `--workspace` pinned, picker
  with unbind when not; idle-only.
- [x] **TUI app-namespace keybindings** — v2 `bindings` accepts `find`,
  `agents`, `steer`, `external-edit`; default chords die after rebind; modal
  scopes stay fixed; `/keys show` reports app overrides.
- [x] **Trash retention** — 30-day default for `trash purge` when the flag is
  omitted; list summary (count, oldest age, window); no automatic deletion.
- [x] **Rewind E2E hardening** — documented JSON shape, derived counts, 1/100
  allowlist boundaries, non-integer/JSON-injection rejection.
- [x] **Project-local `.two_brothers` data directory** — default store
  `<cwd>/.two_brothers/sessions`; explicit `--sessions-dir` wins; live store
  migrated; `.two_brothers` refused by workspace tools; docs/tests updated.
- [x] **Docs + evidence** — cli-reference, quickstart, plugins, keyboard,
  session-storage, troubleshooting, testing, backlog decisions, CHANGELOG,
  HANDOFF, this file.

## Next engineering work

Owner-gated: release decisions A1–A2 → D1 cleanup → A3b (only if the owner
accepts the CLI/TUI contract break) → the design shelf. Optional polish that
remains: a server-side **run-history pane** (kept deferred by owner decision
2026-12-03; current modal/overlay surfaces sufficient). The **full per-surface
keybinding co-live model** (S3–S5) is deferred by owner decision 2026-12-03 and
recorded in [docs/backlog.md](docs/backlog.md); do not implement now. Do not start
OAuth.

## Deferred register (technical reasons; do not start without a payoff)

- **Workspace enforcement (CLI/TUI/serve)** — reverted broad attempt preserved
  at `.tmp/workspace-enforcement-wip.patch` (≈370 KB, 43 files). **A3 decision
  recorded 2026-12-01: stay web-client-only for now; the patch is not
  resumed.** The serve slice shipped (`0223a39`); A3b (CLI/TUI hard
  `--workspace` and its ~40-file test ripple) is deferred and release-timed.
- **F forked-context children / D depth > 1** — own designs required.
- **Structural candidates** — largely landed in the 0.1.0 refactor: TUI-R1–R5,
  CHAT-R2/R3, SET-S2/S3/S4, BE-R1, BE-R5 and the safe BE-R2/BE-R3/BE-R4 slices
  are extracted and covered by the existing suites. Still deferred (risk, not
  payoff): **TUI-R7** (68 overlay assignments with async stale guards),
  **SET-S1** (large, tightly coupled settings section), **CHAT-R1 residual**
  (duplicate warning surfaces; settings source already shared) and
  **CHAT-R4** (no clear same-semantics target), **SET-S5 residual** (different
  error-handling semantics in `SubagentView`/`PluginsSection`), and the
  **coupled cores** of BE-R2 (adapter/stream/retry/timeout wiring), BE-R3
  (`createServer` closure routes/lifecycle/SSE) and BE-R4 (mutation pipeline,
  permissions, edit planning).
- **Hypotheses** CHAT-F4, SET-H1/H2, TUI-H1–H4, BE-F5, BE-F6b — unconfirmed or
  negligible; revisit only with a reproduced symptom or owner decision.
- Full evidence tables: git history of this file (2026-11-14 record).

## Smaller / deferred

- [ ] Full per-surface keybinding co-live model (modal surfaces + reuse); the
      three globals, transcript actions and app-namespace actions are rebindable.
      — S0 shipped 2026-12-03 (namespace metadata + policies + co-liveness table;
      pure, no behavior change); S1 already shipped; S2 verified 2026-12-03
      (find/agents rebound opener chords toggle-close inside find bar and helpers
      overlay; tests added in tuifind.test.ts + tuihelpers.test.ts; targeted key
      suites 173 pass/0 fail/1 skip, tuiintegration 61/61, typecheck+build PASS).
      **Deferred by owner decision 2026-12-03 (do not implement now):** S3–S5
      moved to [docs/backlog.md](docs/backlog.md) with scope, risks, and required
      §8 owner decisions. Web parity decision: no schema parity (TUI file-backed
      named keys/Alt/namespaces vs web Mod+printable/device-local); divergence
      documented in [docs/keyboard.md](docs/keyboard.md).
- [ ] Clarify/implement a run-history pane if still wanted (TUI overlay and web
      dialog exist) — kept deferred 2026-12-03 (owner decision: current modal/
      overlay surfaces sufficient; a pane would be a new unspecified persistent
      surface).
- [x] Finish the D1 worktree decision (see Operational) — completed 2026-12-03:
  removed 5 branches/worktrees, kept docs-dev-reviewed-status.
- [x] Real Windows dialog manual check (see Operational) — completed 2026-12-03.
  Evidence: HANDOFF.md "Windows folder-dialog fix" — probe topmost=true (0x10109),
  foreground=true, dialog z=5 vs DSH z=13; Escape→{"cancelled":true} (2574 ms),
  Enter→{"path":"C:\\code"} (2600 ms); independent browser passes 6/7 on live server
  (pid 199764) reproduced topmost/foreground + clean cancels twice. Hermetic coverage:
  Windows-only Add-Type compile probe + contract assertions in
  packages/harness/tests/fspick.test.ts; browser scenario workspace-system-picker
  stubs the OS dialog (docs/backlog.md). No automated real-dialog test by design.
