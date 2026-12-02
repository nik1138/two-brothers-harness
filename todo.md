# Two Brothers — working TODO (what is left)

Local working plan, tracked as the checkpoint record alongside `HANDOFF.md`
(owner decision 2026-11-14). Landed work is **not** listed here — see
`HANDOFF.md`, `docs/backlog.md`, `docs/release.md`, and the git log.

Last updated: **2026-12-02** (program 9 merged).

## Current state

- `main` = `origin/main` = **`158d82d`** + this docs/changelog refresh,
  **pushed**. Program 9 merged restorable session trash (backend/CLI/web),
  `sessions gc` for derived artifacts, the TUI `/runs` overlay, and browser
  scenarios for archive, run-history and trash. **346 commits since
  `v0.0.2`.**
- **0.0.2 shipped**: tag `v0.0.2` at `354df89`; `latest` = `next` = **0.0.2**.
  **No tag, publish, or version bump this session.** The GitHub Release
  *page* remains the one owner-manual step.
- **CI**: the push triggered the GitHub workflow for the new `main`; results
  were **not observed** in this session (no `gh` CLI). The last observed green
  runs remain `6ba53ed` (run 45813789753) and `2347d7c` (run 45821219237).
- **Program 9 is merged and reviewed.** Session delete now moves to
  `<sessions-dir>/trash/` (`/api/sessions/trash` list/restore/purge, CLI
  `sessions trash …`, web Undo + Recently deleted). Restore is byte-identical,
  never overwrites, validates the manifest's owned files/layout and restores
  dirs entries only into `_global` or an existing project directory.
  `sessions gc --older-than-days N` prunes only `undo/`, `spill/`, `runtime/`,
  `subagents/`. The TUI `/runs` overlay is read-only and approval-safe. Three
  new browser scenarios cover archive, run history and trash.
- **Program 8 and earlier are merged**: session archive, run-history API/dialog,
  `sessions lock`/`unlock`, pin/filter, serve log/rotation, metrics, support,
  runs CLI/report, and the program 3–6 recovery/security/operator work.
- **Every other unmerged worktree/branch was re-audited against `3badd69` and
  contains no unique work.** Nothing was removed — cleanup is D1.
- **Merged-tree gates (on `158d82d`)** — package suite **PASS**:
  **3 368 tests / 3 354 pass / 0 fail / 14 skipped**; web **904/904**; web
  build PASS; browser **52 PASS / 0 FAIL / 1 opt-in SKIP** in **385.8 s** (412.5 s in the rehearsal).
  **WSL Ubuntu-24.04** (clean tree at `7f2e1a1`): **3 368 / 3 364 / 0 / 4
  Windows-only skips**, CLI E2E **20/20**, reference **35/35**, faults
  **7/7**. The final release rehearsal (no publish) is recorded in
  `HANDOFF.md`.
- Packaging metadata unchanged since `8baae35`: tarball **428 files /
  1.66 MB packed / 6.77 MB unpacked**. `docs/release.md` figures stay current;
  the rehearsal re-packs locally (no publish).
- **Known loss (2026-11-25):** a housekeeping lane most likely followed an
  NTFS `node_modules` junction and deleted 294 tracked files from the main
  checkout and the gitignored `packages/harness/sessions` store (including
  the sealed `settings.json`). Tracked files were restored from `HEAD`; the
  pre-incident sessions are gone. The store was re-created by the 2026-11-26
  live validation.

## Operational (do first)

- [ ] **No live server is running.** Nothing listens on `:8600`, and
      `packages/harness/sessions/.writer.json` is a **stale lock**
      (`owner: serve`, `pid 85188`, dead). `doctor` reports
      `writer-lock: warn`, `support` reports `state: "stale"`, and
      `sessions lock` shows it. After verifying the pid is dead on this host,
      `sessions unlock` removes it (identity-checked); never remove a live
      lock.
- [ ] **Confirm the re-created provider key and role settings** — the sealed
      `sessions/settings.json` was destroyed by the 2026-11-25 incident and a
      new one exists with one encrypted provider key plus the local LM Studio
      provider (roles point at `ternary-bonsai-2.5-27b`). Verify these are the
      intended live-app settings before relying on them.
- [ ] **Trash/GC housekeeping:** sessions deleted before program 9 are gone
      (hard-deleted); new deletes are restorable. Decide a trash retention
      default (`sessions trash purge --older-than-days N`) and run
      `sessions gc --dry-run --older-than-days N` to inspect derived artifacts.

## In flight

Nothing is running and nothing is half-edited. All program-9 lanes are merged
into `main`; worktree cleanup has **not** started.

## Completed this checkpoint (2026-12-02, night)

- [x] **Restorable session trash** — move-on-delete for flat/dirs stores,
      manifest, restore/purge routes + CLI, web Undo and Recently deleted
      dialog; two P1 security findings fixed (canonical manifest ownership,
      existing-project constraint) before merge.
- [x] **`sessions gc`** — derived-artifact-only retention with dry-run,
      writer lock, symlink-safe walk and per-category reporting.
- [x] **TUI `/runs`** — chordless read-only overlay with detail, refresh and
      honest states; approval/stale-async guards.
- [x] **Browser coverage** — `session-archive`, `run-history`, `session-trash`
      added (51 labels / 52 results); the footer-selector collision fix
      (`158d82d`) restored the 15 affected settings scenarios.
- [x] **Linux/WSL** — clean-tree full suite, CLI E2E, reference and faults all
      PASS.
- [x] **Final gates** — package 3 368/3 354/14, web 904/904, browser 52/0/1 in
      385.8 s; release rehearsal **PASS 7/7** (933.2 s, no publish) recorded in `HANDOFF.md`.

## Next engineering work

The safe integration queue is exhausted. The immediate sequence is
owner-gated: release decisions A1–A2 → D1 worktree cleanup → A3b (only if the
owner accepts the CLI/TUI contract break) → the design shelf. Optional
polish, not blockers: TUI archive/delete surface, a CLI E2E trash scenario,
trash retention defaults/observability, promoting run-history to a TUI/route
pane, the full per-surface keybinding co-live model, rewind E2E allowlist/
shape nits. Do not start OAuth.

## Deferred register (technical reasons; do not start without a payoff)

- **Workspace enforcement (CLI/TUI/serve)** — reverted broad attempt
  preserved at `.tmp/workspace-enforcement-wip.patch` (≈370 KB, 43 files).
  **A3 decision recorded 2026-12-01: stay web-client-only for now; the patch
  is not resumed.** The serve slice shipped (`0223a39`); A3b (CLI/TUI hard
  `--workspace` and its ~40-file test ripple) is deferred and release-timed.
- **F forked-context children / D depth > 1** — own designs required.
- **Structural candidates** TUI-R1–R5/R7, CHAT-R1–R4, SET-S1/S2/S4/S5,
  BE-R1–R5 — broad extraction risk not justified without a concrete payoff.
- **Hypotheses** CHAT-F4, SET-H1/H2, TUI-H1–H4, BE-F5, BE-F6b — unconfirmed
  or negligible; revisit only with a reproduced symptom or owner decision.
- Full evidence tables: git history of this file (2026-11-14 record).

## Smaller / deferred

- [x] **CLOSED 2026-12-02 — program 9** (deletion safety, retention, terminal
      history; see `HANDOFF.md` "Program 9").
- [x] **CLOSED 2026-12-02 — program 8** (archive, run history, lock tooling).
- [x] **CLOSED 2026-12-02 — program 7** (serve log, runs, metrics, pin,
      support, filter).
- [ ] Stacked-dialog mask-click guard — blocked on naive-ui > 2.45.3.
- [ ] WAN fault injection / long soaks — deliberately manual.
- [ ] POSIX hardware validation — detached `run_shell` group reaping / real
      signal semantics (WSL covers the suite; hardware signal behavior is
      still manual).
- [ ] Release A1/A2, D1 cleanup, and the GitHub Release page for `v0.0.2`.
