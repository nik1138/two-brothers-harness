# Two Brothers — handoff

Local working handoff, tracked as the checkpoint record (owner decision
2026-11-14). The frozen historical snapshot is `docs/history/handoff.md`; this
file is the current state for the next session. The previous refresh
(2026-12-02 day) is superseded — its detail stays in git history; release
mechanics and evidence live in `docs/release.md`.

Last updated: **2026-12-02** (program 9, night shift). **Checkpoint:
`158d82d`** — program 9 is merged into `main` (restorable session trash with
web undo/dialog, derived-artifact GC, a TUI `/runs` overlay, and three new
browser scenarios); this docs/changelog refresh is the tracked commit on top
and `main` is pushed. **No tag, publish or version bump.**

Evidence: `.tmp/package-test-program9.log` (full package suite),
`.tmp/browser-e2e-program9b.log` (final matrix; the first run is
`.tmp/browser-e2e-program9.log`), the lane reports in git history, and the
final release rehearsal recorded below. Machine: Windows, Node v24.13.0,
system Edge headless; WSL Ubuntu-24.04 with Node v24.16.0.

## Current state

| Item | Value |
|---|---|
| Branch / HEAD | `main` = `origin/main` = **`158d82d`** + this docs/changelog refresh. Program 9 merged six lanes (trash backend, web trash UI, GC, TUI runs, archive/run-history scenarios, trash scenario) plus targeted fixes; `main` is pushed. **346 commits since `v0.0.2`** |
| Published | **STILL 0.0.2 on `latest` and `next`**; tags only `v0.0.1` / `v0.0.2` (`v0.0.2` at `354df89`). **No tag, publish or version bump this session.** The GitHub Release *page* for `v0.0.2` remains the one owner-manual step (no `gh` CLI) |
| This session | Program 9 ("deletion safety, retention, terminal history"): session delete now moves to a restorable trash (`/api/sessions/trash` routes, `sessions trash list|restore|purge`, web Undo + Recently deleted dialog), `sessions gc` prunes only derived artifacts (`undo/`, `spill/`, `runtime/`, `subagents/`), a chordless TUI `/runs` overlay reads the persisted run history, and the browser matrix gained `session-archive`, `run-history` and `session-trash`. Review fixes: trash manifest ownership + dirs project constraints, web 404/dead-import cleanup, TUI approval/stale-async guards, web build and footer-selector repairs. **Nothing removed, no branch deleted.** |
| CI | The push triggered the GitHub workflow for the new `main`; results were **not observed** in this session (no `gh` CLI). The last observed green runs remain [45813789753](https://github.com/nik1138/two-brothers-harness/actions/runs/45813789753) at `6ba53ed` and [45821219237](https://github.com/nik1138/two-brothers-harness/actions/runs/45821219237) at `2347d7c` |
| Merged-tree package gate | Full package suite **PASS** (`9a1b409`): **3 368 tests / 3 354 pass / 0 fail / 14 skipped**; typecheck/build PASS. Web suite **904/904**, web build PASS. Browser matrix **52 PASS / 0 FAIL / 1 opt-in `real` SKIP** in **385.8 s** standalone and **412.5 s** in the rehearsal over the 51 registry labels. Root `npm run check` **PASS** (122 dist files). **Release rehearsal PASS 7/7** (933.2 s, no publish): clean tree, build + dependency gate, smoke, tarball install, `publint`/`attw` `pack:check`, browser E2E, clean final tree |
| Linux / WSL | **PASS** on the clean package tree at `7f2e1a1` (package code unchanged since except the web-only/e2e fixes): full suite **3 368 / 3 364 pass / 0 fail / 4 Windows-only skips** in 367.5 s, CLI E2E **20/20**, reference selftest **PASS**, reference **35/35**, faults **7/7** |
| Packaging | No dependency/version edit. 0.0.2 figures still stand: **428 files / 1.66 MB packed / 6.77 MB unpacked**; the release rehearsal re-packs locally (no publish) |
| Live serve | **Not running** — no listener on `:8600`. `packages/harness/sessions/.writer.json` is still a stale lock (`owner: serve`, `pid 85188`, dead); `doctor` reports `writer-lock: warn`, `support` reports `state: "stale"`, and `sessions lock` shows it explicitly. `sessions unlock` can remove it after the usual operator check |
| Provider settings | Unchanged since 2026-11-26: one encrypted provider key plus the local `lmstudio` provider and role settings in `packages/harness/sessions/settings.json`; the owner should still confirm the re-created key/roles are intended |
| Worktrees | **142** registered; **nothing removed** this session. The six program-9 lane worktrees plus all earlier program-3/4/5/6/7/8, improvement, audited and superseded worktrees remain cleanup candidates (D1) |

## Program 9 (2026-12-02, night shift)

| Branch / tip | Merge | What landed |
|---|---|---|
| `feat-sessions-trash` @ `071361e` | `b098392` | `DELETE /api/sessions/{name}` moves the session (flat/dirs layout, meta + runtime sidecar) into `<sessions-dir>/trash/<id>/` with a v1 manifest and returns `{deleted, trash}`; routes `GET /api/sessions/trash`, `POST …/{id}/restore`, `DELETE …/{id}`, `POST …/purge`; CLI `sessions trash list|restore|purge`; byte-identical restore, no overwrite, rollback on partial move, strict id/path/symlink validation, canonical-manifest ownership and existing-project constraints |
| `feat-sessions-gc` @ `42006f9` | `3051634` | `sessions gc --older-than-days N [--dry-run] [--json]`: bounded retention for `undo/`, `spill/`, `runtime/`, `subagents/` only; writer lock, symlink-safe walk, per-category counts/bytes, never touches sessions/meta/settings/workspaces/lock/trash |
| `feat-web-trash` @ `c1e83ba` | `ff6c168` | Delete now shows an **Undo** notice when the backend returns trash metadata; sidebar footer **Recently deleted…** dialog lists entries with Restore and confirmed permanent delete; tolerant of old backends; 404 context split (list vs entry-missing) |
| `feat-tui-runs` @ `d9e72d0` | `7f2e1a1` | Chordless `/runs` overlay in the TUI: current session's persisted runs newest-first, Enter for a bounded timeline, `r` refresh, Esc layering; honest no-session/no-store/no-runs states; approval- and stale-response-safe; read-only |
| `test-e2e-archive-runs` @ `8c4d4d6` | `963c299` | Hermetic `session-archive` (hidden/reveal/reload/unarchive/all-archived) and `run-history` (dialog, persisted run, timeline, Refresh refetch, close) scenarios |
| `test-e2e-trash` @ `2ad2752` | `6ec64cb` | Hermetic `session-trash`: delete → Undo restores, Recently deleted dialog restore, permanent delete, `/api/sessions/trash` assertions |

Fixes: `2aca867` removed an unused web type import that failed the Vite
build; `158d82d` targeted the Settings footer action explicitly after the new
“Recently deleted…” footer button broke 15 existing browser scenarios.

### Reviews and fixes

- Trash backend: two P1s found and closed before merge — restore trusted
  `manifest.files` (extra file could be created in the sessions root), then a
  dirs manifest could redirect canonical files into an arbitrary new project
  directory. Final model: canonical owned-file sets per layout, required
  session file, name/project/stem consistency, `_global` or an existing
  non-symlink project directory only; a missing project is refused with the
  entry kept.
- GC: review found no P0/P1/P2; scope/isolation verified.
- Web trash: accepted after fixing 404-context ambiguity and unused imports;
  permanent delete is two-step with an explicit confirmation.
- TUI `/runs`: P1 fixed — the async open could resurrect after Esc and the
  overlay could own keys while an approval was parked; now a monotonic request
  token, approval-first key precedence, overlay close on approval arrival, and
  stale detail/refresh identity guards.
- Browser: the first full matrix exposed the new footer button's selector
  collision (15 settings scenarios); `158d82d` targets the Settings action and
  the rerun is 52 PASS / 0 FAIL / 1 skip.

### Gates on the merged tree

- Package **3 368 tests / 3 354 pass / 0 fail / 14 skipped**; typecheck,
  build and dist selftest PASS.
- Web **904/904**, `vue-tsc`/Vite build PASS.
- Browser **52 PASS / 0 FAIL / 1 expected opt-in SKIP (`real`)** in
  **385.8 s** over the 51 registry labels.
- WSL/Linux: full suite **3 368 / 3 364 pass / 0 fail / 4 Windows-only skips**,
  CLI E2E **20/20**, reference **35/35**, faults **7/7**.
- Root `npm run check` **PASS** (122 dist files) and **release rehearsal PASS
  7/7** (933.2 s, no publish, `.tmp/release-rehearsal-program9.log`): clean
  tree → build + dependency gate → smoke (package **3 368 / 3 354 / 0 / 14**,
  web **904/904**, CLI E2E 20/20, faults 7/7, server E2E, reference) → tarball
  install smoke → `publint`/`attw` `pack:check` → browser E2E (**52 PASS /
  0 FAIL / 1 skip** in 412.5 s) → clean final tree.

## Decisions recorded 2026-12-02 (program 9)

- **Session delete is restorable by default.** A delete moves the session and
  its sidecars into `<sessions-dir>/trash/` and never destroys bytes
  immediately. The server exposes list/restore/purge; the web offers Undo and
  Recently deleted; the CLI offers the same. Restore is byte-identical, never
  overwrites, is identity-checked and canonical-manifest-validated, and dirs
  entries restore only into `_global` or an existing project directory.
  Permanent removal is explicit (`trash purge` / dialog confirmation).
- **GC is derived-artifact-only.** `sessions gc` never touches session JSONL,
  metadata, settings, workspaces, layout/lock markers or trash; it takes the
  writer lock and refuses a live writer, and `--older-than-days` is required
  and strictly positive.
- **Run history has a terminal surface.** The TUI `/runs` overlay is
  chordless, read-only, bounded, approval-safe and honest about missing
  sessions/stores/sidecars; it never acquires the writer lock.
- **Browser coverage is 51 registry labels / 52 hermetic result names**; the
  new scenarios are archive, run-history and trash. The suite remains fully
  hermetic/offline with one opt-in real-model skip.
- **A3b, D1 cleanup, OAuth and release remain owner-gated/deferred**, exactly
  as recorded in `todo.md`/`docs/backlog.md`.

## Next steps (owner-gated unless noted)

- Release decisions A1–A2 (bump/notes/rehearsal → tag → publish → promote; the
  GitHub Release page for `v0.0.2` is still manual).
- D1: decide the unmerged/merged worktrees (enumerate reparse points first;
  never recursive-delete).
- Optional polish: a TUI archive/delete surface, a `sessions trash` CLI E2E
  scenario, trash retention defaults/observability, A3b only if the CLI/TUI
  contract break is accepted, keybinding per-surface epic.
