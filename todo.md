# Two Brothers — working TODO (what is left)

Local working plan, tracked as the checkpoint record alongside `HANDOFF.md`
(owner decision 2026-11-14). Landed work is **not** listed here — see
`HANDOFF.md`, `docs/backlog.md`, `docs/release.md`, and the git log.

Last updated: **2026-12-02** (program 12 merged).

## Current state

- `main` = `origin/main` = **`1a52968`** + this docs refresh, **pushed**.
  Program 12 merged the native system folder picker for workspaces: a
  loopback-only OS-dialog endpoint (Windows/macOS/Linux), the web **Choose
  folder…** action with in-app fallback, a hermetic browser scenario, review
  hardening and docs. **391 commits since `v0.0.2`.**
- **0.0.2 shipped**: tag `v0.0.2` at `354df89`; `latest` = `next` = **0.0.2**.
  **No tag, publish, or version bump this session.** The GitHub Release
  *page* remains the one owner-manual step.
- **CI**: the push triggered the GitHub workflow for the new `main`; results
  were **not observed** in this session (no `gh` CLI). The last observed green
  runs remain `6ba53ed` (run 45813789753) and `2347d7c` (run 45821219237).
- **Program 12 is merged.** `POST /api/fs/pick-directory` opens the OS folder
  dialog on the local server host (New Folder supported), loopback-only,
  single-flight, 4-minute bound, 501 when no helper; the workspace finder
  leads with **Choose folder…**, selects the picked path and keeps the in-app
  browser as fallback. Stale pick results cannot overwrite later navigation.
- **Programs 8–11 and earlier are merged**: queue Send now, plugin management
  UX, session trash/Undo, `sessions gc`, TUI `/runs`, archive, run-history,
  lock, pin/filter, serve log/rotation, metrics, support, runs CLI/report, and
  the program 3–6 recovery/security/operator work.
- **Every other unmerged worktree/branch was re-audited against `3badd69` and
  contains no unique work.** Nothing was removed — cleanup is D1. Program
  10–12 lane and review worktrees remain (158 registered in total).
- **Merged-tree gates (on `1a52968`)** — package suite **PASS**:
  **3 409 tests / 3 395 pass / 0 fail / 14 skipped**; web **919/919**; web
  build PASS; browser **55 PASS / 0 FAIL / 1 opt-in SKIP** in **380.0 s**.
  **WSL Ubuntu-24.04**: **3 409 / 3 405 / 0 / 4 Windows-only skips** and
  typecheck PASS; CLI E2E **20/20** (sources and `--dist`), faults **7/7**,
  dist selftest PASS. Root `npm run check` **PASS** (123 dist files); offline
  smoke **PASS**. No release rehearsal this program (no packaging change).
- Packaging metadata unchanged since `8baae35`: tarball **428 files /
  1.66 MB packed / 6.77 MB unpacked**. `docs/release.md` figures stay current.
- **Known loss (2026-11-25):** a housekeeping lane most likely followed an
  NTFS `node_modules` junction and deleted 294 tracked files from the main
  checkout and the gitignored `packages/harness/sessions` store (including
  the sealed `settings.json`). Tracked files were restored from `HEAD`; the
  pre-incident sessions are gone. The store was re-created by the 2026-11-26
  live validation.

## Operational (do first)

- [ ] **Try the real system dialog once on Windows:** Add workspace →
  **Choose folder…**; confirm it comes to the front, supports New Folder,
  returns the picked path, and cancel leaves the current folder intact.
  Automation cannot open a native dialog, so this is the one manual check.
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

Nothing is running and nothing is half-edited. All program-12 lanes are
finished; worktree cleanup has **not** started.

## Completed this checkpoint (2026-12-02, native folder picker)

- [x] **Native picker backend** — `src/fspick.ts` command/runner for
      Windows/macOS/Linux, loopback-only single-flight route, 4-minute bound,
      cancel-vs-failure distinction, ENOENT fallback, bounded output and
      timeout settlement.
- [x] **Web Choose folder…** — prominent action in the workspace finder,
      new-folder support via the OS dialog, picked path selected for immediate
      confirmation, 501/409/408/cancel notices, in-app fallback, stale-pick
      token.
- [x] **Browser coverage** — hermetic `workspace-system-picker` (cancel,
      pick/add, 501); matrix 55 PASS / 0 FAIL / 1 skip.
- [x] **Docs** — quickstart, troubleshooting, testing evidence, CHANGELOG,
      backlog decisions; timeout wording aligned with the shipped 4-minute
      bound.
- [x] **Review hardening** — independent review **CHANGES REQUESTED** with no
      P0/P1; all P2/P3 findings (cancel vs failure, timeout collision, child
      settlement, AppleScript control chars, stale pick) fixed.
- [x] **Final gates** — package 3 409/3 395/14, web 919/919, browser 55/0/1 in
      380.0 s, WSL 3 409/3 405/4, CLI E2E 20/20 ×2, faults 7/7, smoke/check
      PASS.

## Next engineering work

The safe integration queue is exhausted. The immediate sequence is
owner-gated: release decisions A1–A2 → D1 worktree cleanup → A3b (only if the
owner accepts the CLI/TUI contract break) → the design shelf. Optional
polish, not blockers: a server-side picker cancel action, TUI/CLI workspace
picker, plugin scaffold/install, a "Run next" queue reorder action, promoting
run-history to a TUI/route pane, the full per-surface keybinding co-live
model, rewind E2E allowlist/shape nits. Do not start OAuth.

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

- [x] **CLOSED 2026-12-02 — program 12** (native folder picker): see above.
- [ ] Per-surface keybinding conflict model (only the three global chords are
      rebindable today).
- [ ] Trash retention defaults/observability; promote run-history to a
      TUI/route pane; rewind E2E allowlist/shape nits.
- [ ] Plugin scaffold/install flow and a TUI plugin surface (explicitly not
      shipped in program 10).
