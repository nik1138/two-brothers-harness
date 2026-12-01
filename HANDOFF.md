# Two Brothers — handoff

Local working handoff, tracked as the checkpoint record (owner decision
2026-11-14). The frozen historical snapshot is `docs/history/handoff.md`; this
file is the current state for the next session. The previous refresh
(2026-11-30) is superseded — its detail stays in git history; release
mechanics and evidence live in `docs/release.md`.

Last updated: **2026-12-01** (third checkpoint of the day). **Checkpoint:
`acbffad`** — program 3 (serve workspace-required admission, keybinding v2
transcript actions, `sessions backup` snapshot) is merged into `main` and
**pushed**; this docs/changelog refresh is the tracked commit on top. **No
tag, publish or version bump.**

Evidence for every claim below: `.tmp/smoke-gate-763cd02.log`,
`.tmp/browser-e2e-763cd02.log`, the earlier
`.tmp/smoke-gate-952056d.log`, `.tmp/browser-e2e-952056d.log` and
`.tmp/npm-check-952056d.log`, `.tmp/review/lane-evidence-2026-11-30.md`,
`.tmp/review/fleet-inventory-2026-11-30.md`, and both sessions' independent
lane reviews. Machine: Windows, Node v24.13.0, system Edge headless.

## Current state

| Item | Value |
|---|---|
| Branch / HEAD | `main` = `origin/main` = **`acbffad`** + this docs/changelog refresh. Program 3 merged four reviewed lanes (serve workspace admission, keybinding v2, sessions backup, and the hermetic E2E fixture fix) on top of `763cd02`; `main` was pushed. **208 commits since `v0.0.2`** |
| Published | **STILL 0.0.2 on `latest` and `next`**; tags only `v0.0.1` / `v0.0.2` (`v0.0.2` at `354df89`). **No tag, publish or version bump this session.** The GitHub Release *page* for `v0.0.2` remains the one owner-manual step (no `gh` CLI) |
| This session | Implemented, independently reviewed and merged program 3: serve workspace-required admission (400 `select a workspace to start`, no materialization on refusal), keybinding schema v2 for transcript `tool-expand`/`copy`/`panel`, and the `sessions backup` snapshot command; fixed the two hermetic server E2E fixtures the merged-tree gate caught; ran the full gates and pushed `main`. **Nothing removed, no branch deleted.** |
| CI | The push triggered the GitHub workflow for the new `main`; results were **not observed** in this session (no `gh` CLI). The last observed green runs remain [45813789753](https://github.com/nik1138/two-brothers-harness/actions/runs/45813789753) at `6ba53ed` and [45821219237](https://github.com/nik1138/two-brothers-harness/actions/runs/45821219237) at `2347d7c` |
| Merged-tree package gate | Smoke **PASS**: package **3 128 tests / 3 115 pass / 0 fail / 13 skipped**; typecheck PASS; build PASS; dist selftest PASS; hermetic CLI E2E **19/19**; real-socket faults **7/7**; hermetic server E2E **PASS** (four hermetic suites, live suites skipped — no endpoint); reference selftest PASS; web **845 / 845 pass / 0 fail**; web build PASS; root `npm run check` **PASS** (pinned + runtime deps, 111 dist files) |
| Browser E2E | **46 PASS / 0 FAIL / 1 expected opt-in SKIP (`real`)** in **335.3 s** on `acbffad`; wrapper helpers **20 / 20** (web-freshness 14, skip-registry 6); no Node backend/fixture leftovers; the 9 `msedge` processes present were classified as the user's normal Edge session (no headless/e2e flags) |
| Packaging | Unchanged — no `package.json` dependency/version edit, no rehearsal / tarball smoke / `pack:check` this session. 0.0.2 figures still stand: **428 files / 1.66 MB packed / 6.77 MB unpacked** |
| Live serve | **Not running** — no listener on `:8600`. `packages/harness/sessions/.writer.json` is still a **stale lock** (`owner: serve`, `pid 85188`, `created 2026-11-26T13:51:03Z`; PID dead). Clear or deliberately own the lock before restarting |
| Provider settings | Unchanged: one encrypted provider key plus the local `lmstudio` provider and role settings in `packages/harness/sessions/settings.json`. The pre-incident store remains unrecoverable; the owner should still confirm the re-created key/roles are the intended ones |
| Worktrees | **98** registered; **nothing removed** this session. The four program-3 lane worktrees, the 11 improvement-program lane worktrees, the earlier 3 lane worktrees and the audited/superseded worktrees all remain cleanup candidates (D1) |

## Integration session (2026-12-01)

### Lanes merged (local merges, then `main` fast-forwarded)

| Branch | Tip | Merge commit | State |
|---|---|---|---|
| `fix-api-browser-regressions` | `0bb773e` | `98bfae3` — *Merge lane: fix browser-E2E run-completion race* | Independently accepted previously; merged clean |
| `fix-web-rewind-preview-revision` | `e484165` | `1c7aad5` — *Merge lane: revision-bound rewind* | Independently accepted previously; merged clean |
| `feat-web-steering-drop-notice` | `1f0ff39` | `952056d` — *Merge lane: dropped steering notice* | Independent re-review **ACCEPT** this session; merge needed conflict resolution |

The steering merge conflicted in `e2e/run.mjs` (took the branch's richer
`waitForRunEnd(page, timeout, run)` override, a superset of the accepted E2E
race fix), `web/src/App.vue` (kept the run-ledger deletion/existence guards
**and** the revision-bound `replaceSessionEvents`), and `web/src/api.ts`
(added the abort-budget `requestTimed` wrapper on top of the existing
validated `request`, preserving `allowArray` / `validate` on the polled reads).
Resolved by hand, then verified by `vue-tsc`, the focused web suites, the
full smoke gate and the browser matrix.

### Independent sign-off on the steering lane (`1f0ff39`)

A fresh independent review lane re-reviewed exactly `1f0ff39` against
`b039916` and **ACCEPTED** it; no P0/P1 findings. It substantiated both
claimed fixes: the equal-stamp ordering gates now refuse only strictly older
stamps and let the status-aware same-run rule decide ties, and
`markDeleted`/eviction now treats incarnation + tombstone + cutoff as one
unit. Evidence: focused `sessionStatus` + `steering` **33 / 33**, `vue-tsc`
exit 0, `node --check e2e/run.mjs` 0. The implementer was not the only
sign-off, satisfying the repo's acceptance rule.

### Superseded-work audit (everything else that looked unmerged)

Audited all 9 dirty WIP worktrees, the 6 old local branches, the detached
`9a96b9d` worktree, and `C:/code/tb-lane-touch`, comparing content against the
pinned `3badd69` (not the moving ref):

- **9 WIP worktrees** (budget-spend-completeness, budget-surfaces,
  coop-benchmark, integrated-core-final, integrated-hardening,
  real-coop-benchmark, whole-run-budget, work-acceptance, fail-safe-docs):
  **SUPERSEDED** — every introduced symbol, test title and feature string
  exists in `3badd69` in evolved form; no salvage candidates.
- **Old branches** `docs-goal-modules` (patch-equivalent),
  `docs-release-e2e-count`, `test-stream-scroll`, `test-stream-scroll-touch`,
  `fix-stream-follow-touch-test`: already incorporated in evolved form
  (`stream-follow` / `stream-follow-touch` scenarios and the release record
  exist on the integration line).
- **`docs-dev-reviewed-status`**: intermediate checkpoint records, superseded
  by the newer tracked handoff/todo and git history.
- **`9a96b9d` (user-message navigator)**: incorporated via `a850b54`; its
  files are byte-identical except `e2e/run.mjs`, whose scenario exists on the
  integration line.
- **`dev`**: an unrelated pre-rewrite history line (no merge base with
  `main`) — obsolete, not integrable.

**No unique work found.** Nothing was deleted; the removal call is D1.

## Improvement program (2026-12-01, second session)

Seven feature/fix slices plus a test-alignment and a web-typing lane, each in
its own worktree/branch, independently reviewed, merged with `--no-ff`:

| Slice | Lane / tip | What landed |
|---|---|---|
| Binary `@file` mentions | `fix-mention-binary` @ `edb7591` | Server and TUI refuse NUL/invalid-UTF-8 files with one bounded detail; TUI probes the whole file in 64 KiB chunks; valid/truncated text unchanged |
| Cost sibling guard | `fix-cost-prefix` @ `deba9eb` | `priceForModel` no longer prices `-lite`/`-mini`/`-nano`/`tiny`/`micro`/`small` siblings as their bigger model; dated/preview suffixes still resolve |
| Degraded compaction notice | `feat-compaction-notice` @ `0db2d82` | Additive `warnings` on run results/records/`run_end`; manual compact summarizer failure is a 200 `{degraded:true, warning}` (session unchanged); typed `CompactionSummarizationError` keeps abort/budget errors propagating and internal errors 5xx; one bounded web notice |
| TUI Home/End | `feat-tui-home-end` @ `0ab329e` | Fixed structural Home/End jump to top/latest when the composer is empty; editor/overlay/find/picker/approval precedence preserved |
| Honest bundle toggles | `feat-bundle-toggle` @ `e907922` | Bundles are read-only "Always on"; the enabled multiselect, count and save payload cover code plugins only |
| Live dropped steering | `feat-steering-live` @ `8044f61` | One bounded "so far" notice during a followed run; terminal wording replaces it; no duplicate |
| Toast fitting | `fix-toast-fit` @ `d9915ad` | Whole oldest toast boxes drop to fit the frame; newest retained; last-resort clip only for a single too-tall toast |
| Compaction test alignment | `fix-compaction-tests` @ `befa003` | The two stale tests now pin the new degraded contract (wrapper + cause identity; 200 degraded + byte-identical session) |
| Web plugin option typing | `fix-web-build-type` @ `9c7c788` | `PluginToggleOption` is a type alias so `vue-tsc -b` accepts naive-ui `SelectMixedOption[]` |

Gate history: the first smoke on `a8374f4` caught the two stale compaction
tests (fixed in `befa003`); the second on `eb742ec` caught the `vue-tsc -b`
typing failure that `vue-tsc --noEmit` had missed (fixed in `9c7c788`); the
final smoke on `763cd02` is **PASS** (package 3 095 / 3 082 / 0 / 13; web
845/845; CLI E2E 19/19; faults 7/7; server E2E PASS; check PASS) and the
browser matrix is **46 / 0 / 1** (358.4 s). Independent reviews accepted every
slice after the fixes above (the compaction lane needed two review rounds plus
the test alignment).

**Decisions recorded 2026-12-01:** B7 plugin-MCP role asymmetry is documented
(not changed); B11 preset seed windows stay absent (no sourced numbers); C2
keeps the documented advisory writer-lock contract; C4 mouse-wheel scrolling
is deferred; A3 workspace enforcement stays web-client-only for now (the
43-file `.tmp/workspace-enforcement-wip.patch` is not resumed). See
`docs/backlog.md` "Decisions recorded 2026-12-01" and `docs/plugins.md`.

## Program 3 (2026-12-01, third session)

Three independent feature lanes plus a merged-tree fixture fix, each reviewed
and merged with `--no-ff`:

| Slice | Lane / tip | What landed |
|---|---|---|
| Serve workspace-required admission | `feat-workspace-required` @ `0223a39` | `POST /api/run` and `POST /api/runs` refuse an unbound run with 400 `select a workspace to start` **before** materializing anything; explicit unknown id, linked-workspace inheritance and PATCH bind/clear semantics preserved. New `tests/workspacerequired.test.ts` + `tests/serverworkspacehelper.ts`; the 18 updated server suites keep their assertions (the helper injects only when the body lacks a `workspace_id` key). Direct CLI/TUI runs are deliberately **not** enforced yet |
| Keybinding v2 (transcript actions) | `feat-keybindings-v2` @ `001fe01` | Additive `version:2` keys document with a `transcript` section for `tool-expand`/`copy`/`panel`; v1 files unchanged; `/keys show` reports version + effective chords, reload/watch apply them, `/keys edit` covers all six rebindable commands and writes v1 for globals-only / v2 when transcript overrides exist; global-app-safe conflict validation |
| `sessions backup` | `feat-sessions-backup` @ `16e750d` | Local quiescent snapshot command with writer-lock refusal/`--force`, both layouts plus `.layout.json`/settings/workspaces/undo/spill/subagents, unknown top-level entries included conservatively, `.writer.json` excluded, manifest-last, staging + atomic rename, failed forced replacement preserves the previous output, post-copy source identity/containment re-check |
| Hermetic server E2E fixture | `fix-e2e-workspace` @ `77a9bec` | The merged-tree smoke caught `server-mode-contract` and `server-error-restart` still posting unbound runs; both now register a temp workspace and pass `workspace_id` (assertions unchanged) |

Review outcomes: A3a **ACCEPT** (P2: a now-unreachable pre-admission file-mention branch remains); C1 **ACCEPT** (minor v1-with-`transcript` tolerance note); B1 **NOT ACCEPT** on the first round (forced-replacement could delete the prior backup; TOCTOU containment claim; unknown files silently excluded) → all three fixed and re-accepted. The first merged smoke failed on the two E2E fixtures; the fix was reviewed and the gate re-ran clean.

Final gates on `acbffad`: smoke **PASS** (package 3 128 / 3 115 / 0 / 13; web 845/845; CLI E2E 19/19; faults 7/7; server E2E PASS), `npm run check` PASS, browser **46 / 0 / 1** (335.3 s), helpers 20/20.

**A3 remains split by decision:** the serve API + web are now enforcing; CLI/TUI direct `run`/`chat`/`tui` stay unchanged until a later slice (the hard `--workspace` requirement and its 40-file test ripple). `sessions backup` lands the D2 snapshot path; restore/compression/remote remain out of scope.

## What is on `main` now

The 77-commit `dev-reviewed` base (budget enforcement, executable work
acceptance, cooperation benchmark v2 + real runner, tool-mutation
authorization, credential-origin binding, shared-context/tool trust
boundaries, helper-subagent context preflight, settings-schema versioning,
session directory layout/migration, spill retention/tools, models.dev
catalog/browser status, provider model picker, workspace start gate + PATCH
binder, dropped-steering notice, revision-bound rewind, the shared browser-E2E
race fix) sits on top of the previously landed 0.0.2-era work. **178 commits
since `v0.0.2`.** Details per commit are in `packages/harness/CHANGELOG.md`
and the git log.

## Recorded residuals (not fixed)

1. **Steering `finalizeRun` gate-accepted-but-ordering-refused residual**
   (`App.vue`): usage/cost/error writes are gated on `accepted.accepted`
   rather than `recordedLast`/`recordedCompleted`; a same-second cross-run
   record can briefly overwrite a newer completion's displayed cost/usage.
   A residual of the already-recorded cross-run-stamp-inversion P2; self-heals
   on a fresh session load.
2. **Rewind P2s** (from the accepted review): `unreadable`→409 misleading
   advice, API doc drift, dialog lifecycle across session switch, E2E
   allowlist width, shape nits.
3. **TUI identical-attachment retry reuses the first task envelope**
   (pre-existing; documented in `src/tui/app.ts`).
4. **Model-facing prompt strings still say "read-only"** for the offered tools
   (`src/harness.ts` constants); prompt-byte changes need the
   `tests/modebytes` goldens regenerated → separate lane. Code comments also
   still say read-only in places.
5. **The senior-review grounding note says "workspace checks"** although the
   evidence can also come from role-scoped MCP/plugin tools — narrow wording,
   not a safety claim.

## Operational lessons (still current)

1. **Node-22 unref'd deadline timers** — a deadline timer that must settle a
   hanging promise must stay ref'd; only the WSL Node-22 merged-tree gate
   discriminates this (Windows Node 24 stays green).
2. **Lane and worktree cleanup discipline** — never point a recursive cleanup
   at the main checkout or a worktree parent; never junction `node_modules`
   into a lane worktree. Enumerate reparse points and remove each junction
   with `cmd /c rmdir <path>` before any worktree removal (two NTFS-junction
   incidents, 2026-11-14 and 2026-11-25).
3. **CHANGELOG `[Unreleased]` adjacency** — pre-check with
   `git merge-tree --write-tree --name-only`, integrate with
   `git merge-file --union` on index stages, verify byte runs in the merged
   file.
4. **The merged-tree gate catches cross-lane defects** — per-lane acceptance
   is necessary but not sufficient; keep the full merged-tree matrix before
   pushing.
5. **`web/` is NOT an npm workspace** — a fresh worktree needs `npm install`
   in `web/` for smoke's `vue-tsc`.
6. **Web-build TEMP workaround** — Vite/esbuild needs `TEMP`/`TMP` inside the
   checkout (`.tmp/build-temp`) on this machine.
7. **CI failure artifacts need auth** to download — owner-approved read-only
   stored-credential use (`git credential fill`, `GCM_INTERACTIVE=Never` /
   `GIT_TERMINAL_PROMPT=0`, token never printed or persisted).
8. **npm hoisting**: install at root. **WSL bash lacks nvm PATH** — prepend;
   `bash -lc` mangles quotes, use an LF script via `wsl -- bash /mnt/c/...`.
9. **A "failed before it finished" subagent notice can be premature** —
   verify git/CI state before replacing a lane.
10. **Free subagent routes are unevenly reliable** — pass `provider` and
    `model` together; re-launch a dead lane on a proven route instead of
    debugging the model. `iceman-contributor-free` and `hy4-flash` completed
    their lanes this session; `deepseek-v4.1-flash` remains the steady
    fallback.
11. **Commit lane work before gating** — uncommitted WIP in a worktree is the
    first risk, not the tests.

## Known loss (2026-11-25; store since re-created)

A housekeeping lane most likely followed an NTFS `node_modules` junction and
deleted 294 tracked files from the main checkout plus the gitignored
`packages/harness/sessions` store. Tracked files were restored from `HEAD`;
the **pre-incident session store and its sealed `settings.json` are gone**.
The store was re-created by the 2026-11-26 live validation and holds two
2026-11-26 sessions, `workspaces.json`, and a current `settings.json` with one
encrypted provider key plus the local `lmstudio` provider/roles.

## Unmerged worktrees awaiting the owner's decision (do not remove)

**This session's lane worktrees — commits now merged into `main`; safe to
remove in a junction-guarded hygiene pass, but not removed here:**

| Worktree | Branch / commit |
|---|---|
| `.tmp/wt-fix-api-browser-regressions` | `fix-api-browser-regressions` @ `0bb773e` (merged as `98bfae3`) |
| `.tmp/wt-web-rewind-preview-revision` | `fix-web-rewind-preview-revision` @ `e484165` (merged as `1c7aad5`) |
| `.tmp/wt-web-steering-drop-notice` | `feat-web-steering-drop-notice` @ `1f0ff39` (merged as `952056d`) |

**Earlier decision worktrees (content-audited 2026-12-01 — no unique work):**

| Worktree | Branch / commit | Audit |
|---|---|---|
| `.tmp/worktrees/release-doc-count` | `docs-release-e2e-count` @ `8dfcab5` | incorporated (release record evolved) |
| `.tmp/worktrees/stream-follow-touch` | `fix-stream-follow-touch-test` @ `638f8a4` | incorporated (scenario evolved) |
| `.tmp/worktrees/stream-scroll-test` | `test-stream-scroll` @ `ec6c998` | incorporated (scenario evolved) |
| `.tmp/worktrees/user-message-nav-acceptance` | detached @ `9a96b9d` | incorporated via `a850b54` |
| `C:/code/tb-lane-touch` | `test-stream-scroll-touch` @ `dbf0c2f` | incorporated (scenario evolved) |

The **9 superseded WIP worktrees** at `main` (budget / benchmark / acceptance
drafts) and the **`docs-dev-reviewed-status`** branch were also audited and
contain no unique work; per-worktree notes remain in
`.tmp/review/fleet-inventory-2026-11-30.md`. The unrelated orphan branch
`dev` (`715275f`) has no merge base with `main` and is obsolete. `git worktree
list` reports **84** worktrees. opencode-owned worktrees and
`Temp/tb-review-tip` are never touched.

**Before any removal:** enumerate reparse points and delete each junction with
`cmd /c rmdir <path>` (non-recursive) — never let a recursive delete traverse
one.

## Next moves

The safe autonomous queue is exhausted again; everything below is owner-gated:

1. **Release decisions (A1–A2)** — the next version (`0.1.0` recommended:
   **208 commits** since `v0.0.2`) and go-ahead; prep is not started. The
   manual GitHub Release page for `v0.0.2` is still unverified.
2. **A3b — the deferred CLI/TUI hard requirement.** The serve API and web now
   enforce a workspace; direct CLI/TUI `run`/`chat`/`tui` still allow a
   tool-less start. The remaining slice would require `--workspace`
   (`TWO_BROTHERS_WORKSPACE`) with a documented contract break and the ~40-file
   test ripple. B11 stays absent, C2 keeps the advisory lock contract, C4
   stays deferred.
3. **Remaining keybinding surfaces** — the v2 transcript slice is shipped;
   the full per-surface co-live model (composer/typing/structural keys, modal
   surfaces) is still a design epic.
4. **Housekeeping (D1–D2)** — **98** registered worktrees: the four program-3
   lane worktrees, the 11 improvement-program lane worktrees, the earlier 3
   lane worktrees, the audited decision worktrees, the 9 superseded WIP
   worktrees and the orphan `dev` branch (merge/abandon/remove; nothing was
   removed this session). `sessions backup` now provides the snapshot path;
   restore/compression/remote and an automatic backup policy remain open.
   Removal is evidence-backed but owner-gated; enumerate reparse points first.
5. **Design shelf (owner-gated):**
   `.tmp/web-wiring-consolidation-design.md`,
   `.tmp/keybinding-surfaces-design.md`, `.tmp/test-audit-report.md`,
   `.tmp/backlog-triage.md`.
6. **OAuth — deferred by the owner; do not propose.** `.tmp/oauth-design.md`
   stays reference only.

## Handoff checklist

- [ ] Read `AGENTS.md`, `docs/backlog.md`, this file, and `todo.md`.
- [ ] Confirm `git status` is clean and `git log -1` matches the pushed
      `main` (the code checkpoint is `acbffad`; this docs/changelog refresh is
      the commit on top).
- [ ] Confirm the program-3 lane branches still exist
      (`feat-workspace-required` `0223a39`, `feat-keybindings-v2` `001fe01`,
      `feat-sessions-backup` `16e750d`, `fix-e2e-workspace` `77a9bec`) plus the
      earlier 2026-12-01 lanes, until the owner decides the D1 cleanup.
- [ ] Check the CI run for the pushed `main`; report PASS/FAIL counts.
- [ ] The live `:8600` serve is **not** running and
      `packages/harness/sessions/.writer.json` is a stale lock (pid 85188,
      dead) — clear or deliberately own the lock before restarting.
- [ ] Confirm the re-created provider key and role settings are the intended
      ones — the 2026-11-25 loss destroyed the original sealed store.
- [ ] Keep `research/`, sessions, credentials and logs out of git.
- [ ] No publish/tag/version bump without explicit owner permission.
