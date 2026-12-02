# Two Brothers — working TODO (what is left)

Local working plan, tracked as the checkpoint record alongside `HANDOFF.md`
(owner decision 2026-11-14). Landed work is **not** listed here — see
`HANDOFF.md`, `docs/backlog.md`, `docs/release.md`, and the git log.

Last updated: **2026-12-02** (program 8 merged).

## Current state

- `main` = `origin/main` = **`da3aa3f`** + this docs/changelog refresh,
  **pushed**. Program 8 merged session archive (metadata/API/CLI/web),
  persisted run-history HTTP routes + a web Run-history dialog, `sessions
  lock`/`unlock`, two new browser scenarios, and an independent WSL/Linux
  verification. **322 commits since `v0.0.2`.**
- **0.0.2 shipped**: tag `v0.0.2` at `354df89`; `latest` = `next` = **0.0.2**.
  **No tag, publish, or version bump this session.** The GitHub Release
  *page* remains the one owner-manual step.
- **CI**: the push triggered the GitHub workflow for the new `main`; results
  were **not observed** in this session (no `gh` CLI). The last observed green
  runs remain `6ba53ed` (run 45813789753) and `2347d7c` (run 45821219237).
- **Program 8 is merged and independently reviewed.** Features: session
  archive (hidden-by-default web toggle; CLI `sessions archive|unarchive`;
  additive `archived` in list/detail/PATCH), read-only run history
  (`GET /api/sessions/{name}/runs[/{run_id}]` plus the row-menu web dialog),
  `sessions lock`/`sessions unlock` (status + identity-checked stale removal),
  and the `session-pin`/`settings-telemetry` browser scenarios.
  Review fixes: runs-API CHANGELOG/run-all hygiene + session-scoped
  `showRun`; archive filter hint; merged run-history dialog wiring, URL
  template literals and type imports; stale-response guards. The WSL/Linux
  pass is green.
- **Program 7 and earlier are merged**: structured serve log + rotation,
  runs CLI + Markdown report, `GET /api/metrics` + web Telemetry card,
  session pinning, support bundle, web filter, operations docs; and the
  program 3–6 recovery/security/operator work.
- **Every other unmerged worktree/branch was re-audited against `3badd69` and
  contains no unique work.** Nothing was removed — cleanup is D1.
- **Merged-tree gates (on `da3aa3f`)** — package suite **PASS**:
  **3 322 tests / 3 309 pass / 0 fail / 13 skipped**; web **899/899**; web
  build PASS; browser **49 PASS / 0 FAIL / 1 opt-in SKIP** in **354.2 s** (379.3 s in the rehearsal).
  **WSL Ubuntu-24.04** (package tree at `4bb8cdf`): **3 322 / 3 318 / 0 / 4
  Windows-only skips**, CLI E2E **20/20**, reference **35/35**, faults
  **7/7**. The final release rehearsal (no publish) is recorded in
  `HANDOFF.md` and the final commit evidence.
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
      `writer-lock: warn`, `support` reports `state: "stale"`, and the new
      `sessions lock` shows it explicitly. After verifying the pid is dead
      on this host, `sessions unlock` removes it (identity-checked); never
      remove a live lock.
- [ ] **Confirm the re-created provider key and role settings** — the sealed
      `sessions/settings.json` was destroyed by the 2026-11-25 incident and a
      new one exists with one encrypted provider key plus the local LM Studio
      provider (roles point at `ternary-bonsai-2.5-27b`). Verify these are the
      intended live-app settings before relying on them.

## In flight

Nothing is running and nothing is half-edited. All program-8 lanes are merged
into `main`; worktree cleanup has **not** started.

## Completed this checkpoint (2026-12-02, day)

- [x] **Session archive** — server metadata/API/CLI plus the hidden-by-default
      web UI, Show archived toggle, filter hint, row action and docs.
- [x] **Run history** — bounded read-only HTTP routes (session-scoped,
      50/200 + 200/500 limits, `no-store`, no writer lock) and the web
      Run-history dialog with stale-response guards.
- [x] **`sessions lock` / `sessions unlock`** — read-only status and
      identity-checked stale-lock removal; doctor/troubleshooting/session
      storage docs updated.
- [x] **Browser scenarios** — `session-pin` and `settings-telemetry` added to
      the hermetic registry (48 labels / 49 result names); full matrix green.
- [x] **Linux/WSL verification** — clean-tree full package suite, CLI E2E,
      reference and faults all PASS.
- [x] **Merge repairs and reviews** — run-history dialog wiring/templates/URLs,
      missing imports, stale-response guards, archive icon/format tidy.
- [x] **Final gates** — package 3 322/3 309/0/13, web 899/899, browser
      49/0/1 in 354.2 s; release rehearsal **PASS 7/7** (873.1 s, no publish) recorded in `HANDOFF.md`.

## Next engineering work

The safe integration queue is exhausted. The immediate sequence is
owner-gated: release decisions A1–A2 → D1 worktree cleanup → A3b (only if the
owner accepts the CLI/TUI contract break) → the design shelf. Optional
polish, not blockers: a browser scenario covering archive/run-history,
a TUI run-history surface, promoting the run-history dialog to a route/pane if
usage grows, the full per-surface keybinding co-live model, rewind E2E
allowlist/shape nits. Do not start OAuth.

## Deferred register (technical reasons; do not start without a payoff)

- **Workspace enforcement (CLI/TUI/serve)** — reverted broad attempt
  preserved at `.tmp/workspace-enforcement-wip.patch` (≈370 KB, 43 files).
  **A3 decision recorded 2026-12-01: stay web-client-only for now; the patch
  is not resumed.** The serve slice shipped (`0223a39`); A3b (CLI/TUI hard
  `--workspace` and its ~40-file test ripple) is deferred and release-timed.
- **F forked-context children / D depth > 1** — own designs required.
- **Structural candidates** TUI-R1–R5/R7, CHAT-R1–R4, SET-S1/S2/S4/S5,
  BE-R1–R5 — broad extraction risk not justified without a concrete payoff
  (R6 `7f28044`, S3 `d0b851b` landed).
- **Hypotheses** CHAT-F4, SET-H1/H2, TUI-H1–H4, BE-F5, BE-F6b — unconfirmed
  or negligible; revisit only with a reproduced symptom or owner decision.
- Full evidence tables: git history of this file (2026-11-14 record).

## Smaller / deferred

- [x] **CLOSED 2026-12-02 — program 8** (session organization & history;
      see `HANDOFF.md` "Program 8").
- [x] **CLOSED 2026-12-02 — program 7** (operability, session control,
      diagnostics).
- [x] **CLOSED 2026-12-01 — programs 4, 5 and 6** (restore/rewind/TUI retry;
      integrity/health/mouse/compression; import/repair/headers/storage).
- [ ] Stacked-dialog mask-click guard — blocked on naive-ui > 2.45.3.
- [ ] WAN fault injection / long soaks — deliberately manual.
- [ ] POSIX hardware validation — detached `run_shell` group reaping / real
      signal semantics (WSL covers the suite; hardware signal behavior is
      still manual).
- [ ] Release A1/A2, D1 cleanup, and the GitHub Release page for `v0.0.2`.
