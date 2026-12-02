# Two Brothers — handoff

Local working handoff, tracked as the checkpoint record (owner decision
2026-11-14). The frozen historical snapshot is `docs/history/handoff.md`; this
file is the current state for the next session. The previous refresh
(2026-12-02 night) is superseded — its detail stays in git history; release
mechanics and evidence live in `docs/release.md`.

Last updated: **2026-12-02** (program 8, day shift). **Checkpoint:
`da3aa3f`** — program 8 is merged into `main` (session archive, persisted
run-history API + web dialog, safe `sessions lock` tooling, two new browser
scenarios, an independent WSL/Linux verification, and merge repairs); this
docs/changelog refresh is the tracked commit on top and `main` is pushed. **No
tag, publish or version bump.**

Evidence: `.tmp/browser-e2e-program8.log` (full matrix, 49/0/1),
`.tmp/package-test-program8.log` (full package suite), the lane reports in git
history, and `git log` on `main`. Machine: Windows, Node v24.13.0, system Edge
headless; WSL Ubuntu-24.04 with Node v24.16.0.

## Current state

| Item | Value |
|---|---|
| Branch / HEAD | `main` = `origin/main` = **`da3aa3f`** + this docs/changelog refresh. Program 8 merged five feature/test lanes plus a WSL verification and two merge repairs; `main` is pushed. **322 commits since `v0.0.2`** |
| Published | **STILL 0.0.2 on `latest` and `next`**; tags only `v0.0.1` / `v0.0.2` (`v0.0.2` at `354df89`). **No tag, publish or version bump this session.** The GitHub Release *page* for `v0.0.2` remains the one owner-manual step (no `gh` CLI) |
| This session | Program 8 ("session organization & history"): per-session `archived` metadata with HTTP/CLI/web surfaces (hidden-by-default sidebar + Show archived toggle, row archive action), read-only persisted run-history HTTP routes and a web Run-history dialog, `sessions lock`/`unlock` diagnostics with identity-checked stale removal, two new hermetic browser scenarios (`session-pin`, `settings-telemetry`), and a clean-tree Linux/WSL verification. Merge repairs: run-history dialog wiring/URL/template repair, stale-response guards, archive/run-history menu composition, package/test-script formatting. **Nothing removed, no branch deleted.** |
| CI | The push triggered the GitHub workflow for the new `main`; results were **not observed** in this session (no `gh` CLI). The last observed green runs remain [45813789753](https://github.com/nik1138/two-brothers-harness/actions/runs/45813789753) at `6ba53ed` and [45821219237](https://github.com/nik1138/two-brothers-harness/actions/runs/45821219237) at `2347d7c` |
| Merged-tree package gate | Full package suite **PASS** (`ff15d70`): **3 322 tests / 3 309 pass / 0 fail / 13 skipped**; typecheck/build PASS. Web suite **899/899**, web build PASS. Browser matrix **49 PASS / 0 FAIL / 1 opt-in `real` SKIP** in **354.2 s** standalone and **379.3 s** in the rehearsal. Root `npm run check` **PASS** (118 dist files). **Release rehearsal PASS 7/7** (873.1 s, no publish): clean tree, build + dependency gate, smoke, tarball install, `publint`/`attw` `pack:check`, browser E2E, clean final tree |
| Linux / WSL | **PASS** on the package tree at `4bb8cdf` (package code unchanged since): full suite **3 322 / 3 318 pass / 0 fail / 4 Windows-only skips** in 300.7 s, CLI E2E **20/20**, reference selftest **PASS**, reference suite **35/35**, faults **7/7** |
| Packaging | No dependency/version edit. 0.0.2 figures still stand: **428 files / 1.66 MB packed / 6.77 MB unpacked**; the release rehearsal re-packs locally (no publish) |
| Live serve | **Not running** — no listener on `:8600`. `packages/harness/sessions/.writer.json` is still a stale lock (`owner: serve`, `pid 85188`, dead); `doctor` reports `writer-lock: warn`, `support` reports `state: "stale"`, and `sessions lock` now shows it explicitly. `sessions unlock` can remove it after the usual operator check |
| Provider settings | Unchanged since 2026-11-26: one encrypted provider key plus the local `lmstudio` provider and role settings in `packages/harness/sessions/settings.json`; the owner should still confirm the re-created key/roles are intended |
| Worktrees | **136** registered; **nothing removed** this session. The six program-8 lane worktrees plus all earlier program-3/4/5/6/7, improvement, audited and superseded worktrees remain cleanup candidates (D1) |

## Program 8 (2026-12-02, day shift)

| Branch / tip | Merge | What landed |
|---|---|---|
| `feat-session-archive` @ `f412fd7` | `83f3688` | Additive per-session `archived` in `meta.json`; `GET /api/sessions[/{name}]` expose it (order unchanged); `PATCH` accepts `{archived}` alone or combined; CLI `sessions archive|unarchive`, list/show markers |
| `feat-runs-api` @ `d741940` | `d98a7ea` | Read-only `GET /api/sessions/{name}/runs` and `/runs/{run_id}` backed by the bounded run-history reader; strict session resolution, 404 for unknown/cross-session, limits 50/200 and 200/500, `no-store`, no writer lock; `showRun` gained a session-scoped scan |
| `feat-sessions-lock` @ `4a67ceb` | `d1a095f` | `sessions lock` status (absent/live/stale/unknown/malformed) and `sessions unlock [--force]`: only an identity-checked provably-stale `.writer.json` is removed; live refused; malformed/unknown need `--force`; shared identity-checked unlink extracted from `SessionLayout` |
| `feat-web-archive` @ `deca697` | `a05a2c1` | Sidebar hides archived by default; "Show archived (N)" toggle, muted rows/marker, all-archived empty state, hidden-archived filter hint, row Archive/Unarchive with optimistic server reconciliation; pinned-first sort preserved |
| `feat-web-runs` @ `ca3c8b3` | `57b5ffd` | Row "Run history…" opens a read-only dialog: persisted run list (status/age/duration/tools/tokens) + bounded timeline; Refresh, empty/error/404-old-backend states, stale-response guards, no writes |
| `test-e2e-surfaces` @ `6216cd4` | `4bb8cdf` | Hermetic `session-pin` (menu pin, pinned-first order, reload persistence, unpin restore) and `settings-telemetry` (card labels/values, Refresh refetch, no console error) scenarios; registry count 46 → 48 labels |

Merge repairs: `0e9bc3b` repaired the run-history dialog wiring (menu item,
SessionGroup/Sidebar passthrough, dialog inside the providers), the corrupted
API template literals, missing type imports and an unused archive computed;
`da3aa3f` added stale-response guards to the dialog and tidied the test-script
formatting and archive icon.

### Reviews and verification

- runs API: P1 hygiene (whole-file CHANGELOG/run-all rewrite) and P2
  `showRun` cross-session duplicate-id scan both fixed; review re-ran the
  suites green.
- archive backend: full package suite **3 302 / 3 289 pass / 0 fail / 13
  skipped** before merge; web archive UI reviewed with one P2 filter-hint fix
  and a base/parallel-backend gap resolved by merging the archive backend first.
- lock: reviewer found no P0/P1/P2, one P3 note (an unreadable-but-present lock
  cannot be force-removed because there is no safe identity snapshot; the tool
  stays fail-closed).
- merged web review: P2 stale run-history responses after a session switch and
  a test-script formatting artifact, both fixed in `da3aa3f`; the row-menu
  wiring and dialog placement were verified.
- The e2e lane's two scenarios were accepted on code review and then run in
  the full matrix (both PASS); the reviewer could not execute them in its
  isolated worktree.
- Independent WSL/Linux pass on the clean package tree: all gates PASS (above).
- **Release rehearsal PASS 7/7** (873.1 s, no publish,
  `.tmp/release-rehearsal-program8.log`): clean tree → build + root dependency
  gate (118 dist files) → offline smoke (package **3 322 / 3 309 / 0 / 13**,
  web **899/899**, CLI E2E 20/20, faults 7/7, server E2E, reference) → tarball
  install smoke → `publint`/`attw` `pack:check` → browser E2E (**49 PASS /
  0 FAIL / 1 skip** in 379.3 s) → clean final tree. The earlier standalone
  matrix on the same code ran in 354.2 s.

## Decisions recorded 2026-12-02 (program 8)

- **Archive is a metadata flag, not a server-side list filter.** `archived`
  lives in `meta.json`, defaults false, and the server list keeps mtime order;
  the web client hides archived sessions by default behind an explicit toggle.
  Archiving never deletes; the CLI can always list/show archived sessions.
- **Run history is exposed read-only over the existing bounded sidecar
  projection.** The routes are session-scoped (404 unknown/cross-session), keep
  the CLI's 50/200 and 200/500 limits, never take the writer lock, and never
  read the session JSONL. The web dialog is read-only and tolerates an older
  backend (404 = unsupported).
- **`sessions lock` is diagnostic; `sessions unlock` is explicit and
  identity-checked.** Only a provably stale lock (dead pid on this host) is
  removed without `--force`; malformed/unknown-shape/unknown-liveness locks
  require `--force`; live locks are always refused. An unreadable lock cannot
  be safely removed (no snapshot) and remains fail-closed.
- **New browser coverage:** `session-pin` and `settings-telemetry` are hermetic
  registry scenarios; the matrix is now 48 labels / 49 result names.
- **A3b, D1 cleanup, OAuth and release remain owner-gated/deferred**, exactly
  as recorded in `todo.md`/`docs/backlog.md`.

## Next steps (owner-gated unless noted)

- Release decisions A1–A2 (bump/notes/rehearsal → tag → publish → promote;
  the GitHub Release page for `v0.0.2` is still manual).
- D1: decide the unmerged/merged worktrees (enumerate reparse points first;
  never recursive-delete).
- Optional polish: a browser scenario for archive/run-history, TUI run-history
  surface, moving the run-history dialog into a route/pane if usage grows,
  A3b only if the CLI/TUI contract break is accepted, keybinding per-surface
  epic.
