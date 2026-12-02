# Two Brothers — working TODO (what is left)

Local working plan, tracked as the checkpoint record alongside `HANDOFF.md`
(owner decision 2026-11-14). Landed work is **not** listed here — see
`HANDOFF.md`, `docs/backlog.md`, `docs/release.md`, and the git log.

Last updated: **2026-12-02** (program 11 merged).

## Current state

- `main` = `origin/main` = **`626dc0b`** + this docs refresh, **pushed**.
  Program 11 merged queued-task **Send now**: backend force API with
  cancel-only-after-apply, queue-dock action, steer bubble chip, browser
  scenario and docs. **377 commits since `v0.0.2`.**
- **0.0.2 shipped**: tag `v0.0.2` at `354df89`; `latest` = `next` = **0.0.2**.
  **No tag, publish, or version bump this session.** The GitHub Release
  *page* remains the one owner-manual step.
- **CI**: the push triggered the GitHub workflow for the new `main`; results
  were **not observed** in this session (no `gh` CLI). The last observed green
  runs remain `6ba53ed` (run 45813789753) and `2347d7c` (run 45821219237).
- **Program 11 is merged.** A queued run gets **Send now** while the current
  run is running or approval-parked; `POST /api/runs/{run_id}/force` steers its
  task text into that run and cancels the queued run only once the text is
  applied. Duplicate forces are rejected; only task text transfers. Steering
  envelopes render with a **steer** chip and no raw marker. New browser
  scenario `queue-force`.
- **Programs 8–10 and earlier are merged**: plugin management UX, session
  trash/Undo, `sessions gc`, TUI `/runs`, archive, run-history API/dialog,
  lock, pin/filter, serve log/rotation, metrics, support, runs CLI/report, and
  the program 3–6 recovery/security/operator work.
- **Every other unmerged worktree/branch was re-audited against `3badd69` and
  contains no unique work.** Nothing was removed — cleanup is D1. Program
  10/11 lane and review worktrees remain (153 registered in total).
- **Merged-tree gates (on `626dc0b`)** — package suite **PASS**:
  **3 391 tests / 3 377 pass / 0 fail / 14 skipped**; web **914/914**; web
  build PASS; browser **54 PASS / 0 FAIL / 1 opt-in SKIP** in **356.8 s**.
  **WSL Ubuntu-24.04**: **3 391 / 3 387 / 0 / 4 Windows-only skips** and
  typecheck PASS; CLI E2E **20/20**, faults **7/7**, reference selftest PASS.
  Root `npm run check` **PASS** (122 dist files); offline smoke **PASS**. No
  release rehearsal this program (no packaging/version change).
- Packaging metadata unchanged since `8baae35`: tarball **428 files /
  1.66 MB packed / 6.77 MB unpacked**. `docs/release.md` figures stay current.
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

Nothing is running and nothing is half-edited. All program-11 lanes are
finished; worktree cleanup has **not** started.

## Completed this checkpoint (2026-12-02, queue Send now)

- [x] **Backend force semantics** — `RunManager.forceQueued`, per-steer
      applied callbacks, `HarnessOptions.onSteerApplied`, `POST
      /api/runs/{run_id}/force`, duplicate/stale guards, honest 404/409s.
- [x] **Cancel only after apply** — the queued run is cancelled by the applied
      callback; if the active run ends first the task stays queued and runs.
- [x] **Web queue action** — per-row **Send now** with availability/forcing
      states, no optimistic removal, honest notices, pending count.
- [x] **Steering rendering** — operator steering shows as text with a **steer**
      chip; raw `[[OPERATOR STEER]]` marker stripped (composer steering too).
- [x] **Browser coverage** — hermetic `queue-force` (53 labels / 54 results);
      full matrix 54 PASS / 0 FAIL / 1 skip.
- [x] **Test determinism** — `session-pin` ordering waits; `queue-force`
      queues through the API rather than racing the composer lock.
- [x] **Docs** — quickstart queue/steering, testing evidence, CHANGELOG,
      backlog decisions.
- [x] **Final gates** — package 3 391/3 377/14, web 914/914, browser 54/0/1 in
      356.8 s, WSL 3 391/3 387/4, CLI E2E 20/20, faults 7/7, smoke/check PASS.

## Next engineering work

The safe integration queue is exhausted. The immediate sequence is
owner-gated: release decisions A1–A2 → D1 worktree cleanup → A3b (only if the
owner accepts the CLI/TUI contract break) → the design shelf. Optional
polish, not blockers: a "Run next" queue reorder action, transferring
mode/workspace on force (deliberately unsupported today), a TUI queue force
surface, plugin scaffold/install, promoting run-history to a TUI/route pane,
the full per-surface keybinding co-live model, rewind E2E allowlist/shape
nits. Do not start OAuth.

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

- [x] **CLOSED 2026-12-02 — program 11** (queue Send now): see above.
- [ ] Per-surface keybinding conflict model (only the three global chords are
      rebindable today).
- [ ] Trash retention defaults/observability; promote run-history to a
      TUI/route pane; rewind E2E allowlist/shape nits.
- [ ] Plugin scaffold/install flow and a TUI plugin surface (explicitly not
      shipped in program 10).
