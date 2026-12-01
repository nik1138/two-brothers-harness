# Two Brothers — working TODO (what is left)

Local working plan, tracked as the checkpoint record alongside `HANDOFF.md`
(owner decision 2026-11-14). Landed work is **not** listed here — see
`HANDOFF.md`, `docs/backlog.md`, `docs/release.md`, and the git log.

Last updated: **2026-12-02** (program 7 merged).

## Current state

- `main` = `origin/main` = **`0762dcb`** (docs commit `2ace935` plus the steering-notice fix),
  **pushed**. Program 7 merged six wave-1 lanes (web filter, session pin,
  metrics, support bundle, runs history, structured serve log), six wave-2
  lanes (operations docs, log rotation, Telemetry card, support lock state,
  web pin UI, runs Markdown report), and the merged-tree fixes
  (`cbab83a`, `1cb6bf0`). **304 commits since `v0.0.2`.**
- **0.0.2 shipped**: tag `v0.0.2` at `354df89`; `latest` = `next` = **0.0.2**.
  **No tag, publish, or version bump this session.** The GitHub Release
  *page* remains the one owner-manual step.
- **CI**: the push triggered the GitHub workflow for the new `main`; results
  were **not observed** in this session (no `gh` CLI). The last observed green
  runs remain `6ba53ed` (run 45813789753) and `2347d7c` (run 45821219237).
- **Program 7 is merged and independently reviewed.** Wave 1:
  `serve --log-file` JSONL, `runs list|show` (bounded, read-only), `GET
  /api/metrics`, session pinning (meta/API/CLI), `support` bundle, web sidebar
  filter. Wave 2: log rotation, web Telemetry card, web pin UI, runs Markdown
  report, support lock `state`, operations docs. Reviews found real issues
  (unbounded sidecar reads, SSE gauge drift, CSP/search-hook/e2e alignment,
  default-name race, `FLAGS.format` regression, pin rollback race,
  extreme-timestamp crash) — every one was fixed before merge; the integration
  audit found two clarity gaps (support lock state, `server_stop` wording)
  that were also fixed.
- **Program 6 is merged and independently reviewed:** `sessions repair`
  (torn trailing record only, writer-lock + identity recheck, no-good-line
  refusal), `sessions import` (export JSON/raw JSONL, strict validation,
  dense renumbering, observation-only dry-run), served-app CSP +
  nosniff/frame/referrer/COOP headers with hash-gated immutable assets and an
  externalized `prepaint.js`, a read-only `doctor` `storage` footprint check,
  and a hermetic browser `session-delete-recreate` scenario plus the
  same-second cutoff fix.
- **Programs 3–5 are merged**: serve workspace admission, keybinding v2,
  `sessions backup`/`restore`/`--compress`, `doctor` writer-lock/integrity/
  storage, `/api/health`, work-mode honesty warning, TUI `--mouse`, the web
  projection gate, and the earlier improvement program.
- **Every other unmerged worktree/branch was re-audited against `3badd69` and
  contains no unique work** (9 superseded WIP worktrees, 6 old branches,
  detached `9a96b9d`, `C:/code/tb-lane-touch`; `dev` is an unrelated
  pre-rewrite history line). Nothing was removed — cleanup is D1.
- **Merged-tree gates (on `0762dcb`)** — smoke **PASS**: package
  **3 295 tests / 3 282 pass / 0 fail / 13 skipped**, typecheck + build PASS,
  selftest PASS, hermetic CLI E2E **20/20**, faults **7/7**, hermetic server
  E2E PASS (live suites skipped — no endpoint), reference selftest PASS, web
  **877/877**, web build PASS. Browser E2E **47 PASS / 0 FAIL / 1 opt-in
  SKIP** in **345.8 s** / **348.3 s** in the final rehearsal. Root `npm run check` (117 dist files) and the release rehearsal (7/7 PASS, 720.3 s, no publish) are
  recorded in the final checkpoint evidence.
- Packaging metadata unchanged since `8baae35`: tarball **428 files /
  1.66 MB packed / 6.77 MB unpacked**. `docs/release.md` figures stay current;
  the rehearsal re-packs locally (no publish).
- **Known loss (2026-11-25):** a housekeeping lane most likely followed an
  NTFS `node_modules` junction and deleted 294 tracked files from the main
  checkout and the gitignored `packages/harness/sessions` store (including
  the sealed `settings.json`). Tracked files were restored from `HEAD`; the
  pre-incident sessions are gone. The store was re-created by the 2026-11-26
  live validation: two 2026-11-26 sessions, `workspaces.json`, and a
  `settings.json` with one encrypted provider key plus the local `lmstudio`
  provider/role settings.

## Operational (do first)

- [ ] **No live server is running.** Nothing listens on `:8600`, and
      `packages/harness/sessions/.writer.json` is a **stale lock**
      (`owner: serve`, `pid 85188`, dead). `doctor` reports it as
      `writer-lock: warn`, `support` reports `state: "stale"`, and neither
      deletes it. A restart must clear or deliberately own the lock — do not
      leave both a new serve and the stale file in place.
- [ ] **Confirm the re-created provider key and role settings** — the sealed
      `sessions/settings.json` was destroyed by the 2026-11-25 incident and a
      new one exists with one encrypted provider key plus the local LM Studio
      provider (roles point at `ternary-bonsai-2.5-27b`). Verify these are the
      intended live-app settings before relying on them.

## In flight

Nothing is running and nothing is half-edited. All program-7 lanes are merged
into `main`; worktree cleanup has **not** started.

## Completed this checkpoint (2026-12-02)

- [x] **Wave 1 — six parallel feature lanes** (web filter, pin, metrics,
      support, runs, serve log): implemented, independently reviewed, fixed
      where the review found a real defect, merged, and covered by focused
      suites and the merged-tree gates.
- [x] **Wave 2 — six follow-on lanes** (operations docs, log rotation, web
      Telemetry card, support lock state, web pin UI, runs Markdown report),
      plus the review fixes `4bfa31b` (pin reconciliation) and `8938b0f`
      (shared format help + extreme timestamps).
- [x] **Merged-tree repairs**: `cbab83a` (unused sidebar helper broke
      `vue-tsc -b`), `1cb6bf0` (stale sessions-key and PATCH-message tests).
- [x] **Independent integration audit** on a real `serve` process
      (`.tmp/audit-p7/report.md`): all wave-1 claims passed; two P2 clarity
      gaps fixed.
- [x] **Gates**: smoke PASS (package 3 295/3 282/0/13, web 877/877, CLI E2E
      20/20, faults 7/7, server E2E PASS, reference selftest PASS, builds
      PASS); browser matrix 47/0/1 in 345.8 s (348.3 s in rehearsal); release rehearsal 7/7 PASS.
- [x] **Documentation**: `docs/operations.md` hub (indexed and linked),
      `docs/cli-reference.md` for runs/support/serve log/metrics/pin,
      `docs/session-storage.md` `pinned`, `docs/troubleshooting.md` serve log
      and support guidance, `docs/keyboard.md` filter contract, CHANGELOG
      entries for every feature.

## Next engineering work

The safe integration queue is exhausted. The immediate sequence is
owner-gated: release decisions A1–A2 → D1 worktree cleanup → A3b (only if the
owner accepts the CLI/TUI contract break) → the design shelf. Optional
polish, not blockers: dedicated browser scenarios for pin/telemetry; a TUI
surface for run history; the full per-surface keybinding co-live model; the
rewind E2E allowlist/shape nits; the steering live `run_end` write remains the
intentional live trust boundary. Do not start OAuth.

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

- [x] **CLOSED 2026-12-02 — program 7** (12 feature/docs lanes plus fixes;
      see `HANDOFF.md` "Program 7").
- [x] **CLOSED 2026-12-01 — program 6** (recovery completion & served-app
      hardening).
- [x] **CLOSED 2026-12-01 — program 5** (operator integrity & honesty) and
      **program 4** (restore, finalize ledger, rewind, TUI retry,
      writer-lock, wide-help).
- [x] **CLOSED 2026-12-01 — the 77-commit integration base + the three lanes**
      (drop-steering notice, revision-bound rewind, shared E2E-race fix).
- [ ] Stacked-dialog mask-click guard — blocked on naive-ui > 2.45.3.
- [ ] WAN fault injection / long soaks — deliberately manual.
- [ ] POSIX hardware validation — detached `run_shell` group reaping / real
      SIGTERM/lock behavior (Windows cannot prove signal semantics).
- [ ] Release A1/A2, D1 cleanup, and the GitHub Release page for `v0.0.2`.
