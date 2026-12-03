# Two Brothers — working TODO (what is left)

Local working plan, tracked as the checkpoint record alongside `HANDOFF.md`
(owner decision 2026-11-14). Landed work is **not** listed here — see
`HANDOFF.md`, `docs/backlog.md`, `docs/release.md`, and the git log.

Last updated: **2026-12-03** (program 13: queue Run next, picker cancel,
plugin scaffold/install, TUI `/plugins` and `/workspace`, workspace CLI,
TUI app-namespace keybindings, trash retention).

## Current state

- `main` = `origin/main` at the program-13 checkpoint, **424 commits since
  `v0.0.2`**. Program 13 merged: queue **Run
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
- **0.0.2 shipped**: tag `v0.0.2` at `354df89`; `latest` = `next` = **0.0.2**.
  **No tag, publish, or version bump this session.** The GitHub Release *page*
  remains the one owner-manual step.
- **CI**: results were **not observed** (no `gh` CLI). Last observed green runs
  remain `6ba53ed` (run 45813789753) and `2347d7c` (run 45821219237).
- **A live `serve` is running** on `127.0.0.1:8600` (pid **151372**, restarted
  2026-12-03T11:03:30Z from the rebuilt dist with the `.two_brothers` default)
  and legitimately holds `packages/harness/.two_brothers/sessions/.writer.json`.
  The previous server was stopped, its stale lock removed with `sessions
  unlock --sessions-dir sessions`, and the legacy store moved to
  `.two_brothers/sessions`. `sessions lock` reports `live`; **do not
  unlock/remove it**.
- **Merged-tree gates (Windows)**: package **3 464 tests / 3 450 pass / 0 fail
  / 14 skipped**, typecheck + build PASS; web **928/928**, `vue-tsc`/Vite
  build PASS; browser **56 PASS / 0 FAIL / 1 opt-in `real` SKIP** in **380.5 s**
  over **55 registry labels / 56 result names**; hermetic CLI E2E **20/20** on
  sources and `--dist`; faults **7/7**; root `npm run check` PASS (125 dist
  files); release rehearsal **PASS 7/7**. **WSL (before the Windows-only
  picker fix): 3 449 / 3 445 pass / 0 fail / 4 Windows-only skips** +
  typecheck PASS; the data-directory change was not re-run on WSL.
- Packaging metadata unchanged: **428 files / 1.66 MB packed / 6.77 MB
  unpacked** (`docs/release.md` figures stay current).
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
- [ ] **Confirm the live provider key and role settings** (see the shape audit
  above). The app is currently pointed at the local `lmstudio` endpoint; if the
  intended models differ, change them in Settings.
- [ ] **Trash/GC housekeeping:** `sessions trash list` is empty today; a
  `sessions gc --older-than-days 30 --dry-run` on a copy of the store (the live
  serve holds the real lock) reported nothing older than 30 days. Decide a
  routine purge cadence; nothing is automatic.
- [ ] **D1 cleanup:** decide whether the 5 unmerged worktrees/branches above
  should be merged, kept, or removed. Never delete without enumerating each
  worktree's reparse points first (the 2026-11-14/25 junction incidents).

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
remains: the **full per-surface keybinding co-live model** (modal surfaces and
cross-namespace chord reuse; the app/transcript slices shipped), a
server-side **run-history pane** (the TUI `/runs` overlay and web dialog already
exist; clarify whether a pane is still wanted), and the deferred/broad items
below. Do not start OAuth.

## Deferred register (technical reasons; do not start without a payoff)

- **Workspace enforcement (CLI/TUI/serve)** — reverted broad attempt preserved
  at `.tmp/workspace-enforcement-wip.patch` (≈370 KB, 43 files). **A3 decision
  recorded 2026-12-01: stay web-client-only for now; the patch is not
  resumed.** The serve slice shipped (`0223a39`); A3b (CLI/TUI hard
  `--workspace` and its ~40-file test ripple) is deferred and release-timed.
- **F forked-context children / D depth > 1** — own designs required.
- **Structural candidates** TUI-R1–R5/R7, CHAT-R1–R4, SET-S1/S2/S4/S5,
  BE-R1–R5 — broad extraction risk not justified without a concrete payoff.
- **Hypotheses** CHAT-F4, SET-H1/H2, TUI-H1–H4, BE-F5, BE-F6b — unconfirmed or
  negligible; revisit only with a reproduced symptom or owner decision.
- Full evidence tables: git history of this file (2026-11-14 record).

## Smaller / deferred

- [ ] Full per-surface keybinding co-live model (modal surfaces + reuse); the
      three globals, transcript actions and app-namespace actions are rebindable.
- [ ] Clarify/implement a run-history pane if still wanted (TUI overlay and web
      dialog exist).
- [ ] Finish the D1 worktree decision (see Operational).
- [ ] Real Windows dialog manual check (see Operational).
