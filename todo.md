# Two Brothers — working TODO (what is left)

Local working plan, tracked as the checkpoint record alongside `HANDOFF.md`
(owner decision 2026-11-14). Landed work is **not** listed here — see
`HANDOFF.md`, `docs/backlog.md`, `docs/release.md`, and the git log. The
2026-11-14 risk-ranked findings queue is fully resolved; its full table
stays in git history, and the deferral register is condensed below.

Last updated: **2026-12-01** (program 6 merged).

## Current state

- `main` = `origin/main` = **`603c9d0`** + this docs/changelog refresh,
  **pushed**. Program 6 merged five reviewed lanes on top of `31cdc56`:
  doctor storage footprint, served-app security/caching headers (with the
  pre-paint script externalized), web delete/recreate isolation + browser
  coverage, `sessions import`, and `sessions repair`, plus the wide-help
  alignment and the delete-scenario click fix. **265 commits since `v0.0.2`.**
  No merge, push or cleanup happened on any other branch.
- **0.0.2 shipped**: tag `v0.0.2` at `354df89`; `latest` = `next` = **0.0.2**.
  **No tag, publish, or version bump this session.** The GitHub Release
  *page* remains the one owner-manual step.
- **CI**: the push triggered the GitHub workflow for the new `main`;
  results were **not observed** in this session (no `gh` CLI). The last
  observed green runs remain `6ba53ed` (run 45813789753) and `2347d7c`
  (run 45821219237): `harness (22)`, `harness (24)`, `harness-windows`,
  each with a green **"Dependency checks"** step.
- **Program 6 is merged and independently reviewed:** `sessions repair`
  (torn trailing record only, writer-lock + identity recheck, no-good-line
  refusal), `sessions import` (export JSON/raw JSONL, strict validation,
  dense renumbering, observation-only dry-run), served-app CSP +
  nosniff/frame/referrer/COOP headers with hash-gated immutable assets and an
  externalized `prepaint.js`, a read-only `doctor` `storage` footprint check,
  and a hermetic browser `session-delete-recreate` scenario plus the
  same-second cutoff fix. Headers, import, repair and delete each needed one
  review round; storage was accepted first. See `HANDOFF.md` "Program 6".
- **Program 5 is merged and independently reviewed:** `doctor` gained a
  read-only `sessions-integrity` scan (torn/corrupt/unreadable sessions and
  interrupted staging leftovers); the web projection gate now covers
  `refreshUsageForSession`/`syncRunOutcome`; explicit `work` mode without a
  workspace warns through every run path; `tui --mouse` gives opt-in SGR wheel
  scrolling; `GET /api/health` is an additive read-only probe; `sessions
  backup --compress` adds gzip v2 snapshots; and a hermetic CLI E2E covers
  backup→restore.
- **Program 4 is merged and independently reviewed:** `sessions restore`
  verifies a `sessions backup` manifest and restores it atomically (path and
  symlink containment, live-lock refusal, rollback); rewind maps `unreadable`
  to 422 and documents `expected_revision`; the TUI retries an identical
  attachment task as a new turn; and `doctor` reports the session-store writer
  lock (live vs stale).
- **Program 3 is merged and independently reviewed:** the serve API refuses
  an unbound run (400 `select a workspace to start`) before materializing
  anything; the TUI keys schema v2 rebinds the transcript
  `tool-expand`/`copy`/`panel` actions; `sessions backup` snapshots the store
  with a lock, manifest and atomic finalize.
- **The earlier improvement program is also merged** (`763cd02`): binary
  `@file` refusal, cost sibling guard, degraded-compaction notice, TUI
  Home/End, honest bundle toggles, live dropped-steering notice and toast
  fitting.
- **Every other unmerged worktree/branch was re-audited against `3badd69`
  and contains no unique work** (9 superseded WIP worktrees, 6 old branches,
  detached `9a96b9d`, `C:/code/tb-lane-touch`; `dev` is an unrelated
  pre-rewrite history line). Nothing was removed — cleanup is D1.
- **Merged-tree gates (on `603c9d0`)** — smoke **PASS**: package
  **3 240 tests / 3 227 pass / 0 fail / 13 skipped**, typecheck + build PASS,
  selftest PASS, hermetic CLI E2E **20/20**, faults **7/7**, hermetic server
  E2E PASS (live suites skipped — no endpoint), reference selftest PASS, web
  **853/853**, web build PASS, root `npm run check` PASS (114 dist files).
  Browser E2E **47 PASS / 0 FAIL / 1 opt-in SKIP** in **348.2 s**; wrapper
  helpers **20/20**.
- Packaging metadata unchanged since `8baae35`: tarball **428 files /
  1.66 MB packed / 6.77 MB unpacked**. `docs/release.md` figures are current;
  no rehearsal / tarball smoke / `pack:check` this session.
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
      (`owner: serve`, `pid 85188`, `created 2026-11-26T13:51:03Z`; that PID
      is dead). `two-brothers doctor` now reports it as `writer-lock: warn`
      (host-qualified stale guidance) and never deletes it. A restart must
      clear or deliberately own the lock — do not leave both a new serve and
      the stale file in place.
- [ ] **Confirm the re-created provider key and role settings** — the sealed
      `sessions/settings.json` was destroyed by the 2026-11-25 incident and a
      new one exists with one encrypted provider key plus the local LM Studio
      provider (roles point at `ternary-bonsai-2.5-27b`). Verify these are
      the intended live-app settings before relying on them.

## In flight

Nothing is running and nothing is half-edited. Program 4's five lanes and the
wide-help fix are merged into `main`; worktree cleanup has **not** started.

## Completed this checkpoint (2026-12-01)

- [x] **M1 — merge the three lanes into the integration line.** Merged in the
      suggested order: `0bb773e` (E2E-race fix, clean), `e484165`
      (revision-bound rewind, clean), `1f0ff39` (dropped-steering notice;
      conflicts in `e2e/run.mjs`, `web/src/App.vue`, `web/src/api.ts`
      resolved by combining the ledger guards with the revision-bound load
      path and the validated + aborted read wrapper). `main` then
      fast-forwarded to `952056d` and pushed.
- [x] **M2 — independent sign-off on `1f0ff39`.** Fresh review lane:
      **ACCEPT**, no P0/P1; both claimed fixes substantiated; focused
      `sessionStatus` + `steering` **33/33**; `vue-tsc` exit 0.
- [x] **D1 evidence — no unique work in any other unmerged worktree/branch.**
      9 superseded WIP worktrees, 6 old branches, detached `9a96b9d` and
      `C:/code/tb-lane-touch` all content-audited against `3badd69`; `dev` is
      unrelated/orphan. No salvage candidates. Nothing removed.
- [x] **B5–B11 / C1–C4 improvement slices.** Shipped, reviewed and merged:
      B5 honest bundle toggles, B6 cost sibling guard, B8 degraded-compaction
      notice, B9 live dropped-steering notice, B10 binary `@file` refusal,
      C1 toast fitting, C3 TUI Home/End. Decisions recorded: B7 documented,
      B11 left as-is, C2 keeps the advisory contract, C4 deferred, A3 stays
      web-only. Evidence: `HANDOFF.md` "Improvement program (2026-12-01,
      second session)" and `docs/backlog.md`.
- [x] **Program 3 (2026-12-01).** Serve workspace-required admission
      (`feat-workspace-required` `0223a39`), keybinding v2 transcript actions
      (`feat-keybindings-v2` `001fe01`), `sessions backup` (`feat-sessions-backup`
      `16e750d`) and the hermetic server E2E workspace fixture
      (`fix-e2e-workspace` `77a9bec`) all reviewed and merged. The first
      merged-tree smoke caught the two E2E fixtures; the fix was reviewed and
      the gate re-ran clean. Evidence: `HANDOFF.md` "Program 3".

- [x] **Program 4 (2026-12-01).** `sessions restore`
      (`feat-sessions-restore` `953d305`), the web terminal-projection gate
      (`fix-web-finalize-ledger` `c68cc74`), rewind 422/docs/dialog polish
      (`fix-rewind-p2` `21a3784`), the TUI repeat-task turn
      (`fix-tui-repeat-task` `0c27e7f`) and the `doctor` writer-lock check
      (`feat-doctor-writer-lock` `e88fa59`) all reviewed and merged; the
      merged-tree smoke's wide-help assertion was aligned
      (`fix-clistyle-summary` `e69138a`). Three lanes needed a review round
      (P1 cost wipe, P0 symlink escape, P1 stale-lock wording). Evidence:
      `HANDOFF.md` "Program 4".

- [x] **Program 5 (2026-12-01).** `doctor` `sessions-integrity`
      (`feat-doctor-integrity` `7570f0f`), web projection completion
      (`fix-web-projection-complete` `2b0e9f9`), the work-mode honesty warning
      (`fix-work-mode-honesty` `7ef8754`), opt-in TUI mouse wheel
      (`feat-tui-mouse-wheel` `7f09dbe`), `GET /api/health`
      (`feat-api-health` `c209651`), compressed backups
      (`feat-backup-compress` `425eb4c`) and the backup/restore E2E + quickstart
      (`fix-backup-e2e-docs` `033f4cb`) all reviewed and merged; the work-mode
      lane needed a merged-tree fixup (`bfbbd63`) for the `main()` contract and
      golden expectations. Evidence: `HANDOFF.md` "Program 5".

- [x] **Program 6 (2026-12-01).** `doctor` `storage`
      (`feat-doctor-storage` `4fa9b85`), served-app security/caching headers +
      externalized prepaint (`feat-static-headers` `56dbb27`), web
      delete/recreate isolation + browser scenario (`fix-web-delete-recreate`
      `e11f5fe`), `sessions import` (`feat-sessions-import` `7621a87`) and
      `sessions repair` (`feat-sessions-repair` `e1801f9`) all reviewed and
      merged; the merged-tree smoke's wide-help assertion was aligned
      (`fix-clistyle-summary2` `d4f0cdd`) and the browser delete-scenario
      click fix (`fix-delete-e2e-click` `d40eac1`) were merged; headers,
      import, repair and delete needed one review round each. Evidence:
      `HANDOFF.md` "Program 6".

## Owner items

### New at this checkpoint

1. [x] **M1 — merge the three lanes** — done 2026-12-01 (`98bfae3`,
       `1c7aad5`, `952056d`; `main` = `952056d` + docs refresh, pushed).
2. [x] **M2 — independent sign-off on `1f0ff39`** — done: fresh review
       **ACCEPT**; not the implementer.

### Earlier open items (numbering unchanged)

3. [ ] **A1 — next release version + go-ahead.** `0.1.0` recommended
       (**265 commits** on `main` since `v0.0.2`); `0.0.3` if treated as
       incremental; or hold and keep shipping `next`. Prep is **not started**
       (no bump commit, notes or rehearsal on this tip); publishing is
       owner-run via tag → `publish.yml` → promote.
4. [ ] **A2 — GitHub Release page for `v0.0.2`.** Manual (no `gh` CLI); npm
       side complete; still unverified.
5. [x] **A3 — resume the deferred workspace-enforcement slice
       (CLI/TUI/serve)?** A broad attempt was reverted and preserved as
       `.tmp/workspace-enforcement-wip.patch` (≈370 KB; 43 files, including
       40+ server/CLI test files): `--workspace` required for CLI
       `run`/`chat`, a tool-less TUI start refused, and the serve-side 400
       `select a workspace to start` for an unbound run. The web gate +
       PATCH binder already shipped. Options: **resume the patch as its own
       slice (recommended)**, **web-only for now**, or **stop**. The ripple
       is why it did not land in one step; a dedicated lane can absorb it,
       but the CLI change is a visible contract break and should be timed
       with the next release decision. **Server slice shipped 2026-12-01**
       (`0223a39`: unbound serve runs now 400 before any materialization,
       with tests/docs). **A3b remains open:** the CLI/TUI hard `--workspace`
       requirement and its ~40-file test ripple are deferred.
6. [x] **B5 — bundle enable/disable is not authoritative** (`plugins.ts`,
       web "Enabled plugins" multiselect): make the selection authoritative,
       exclude bundles from the toggle list and label them "always on", or
       leave it.
7. [x] **B6 — cost prefix matching prices a sibling model**
       (`gemini-2.5-flash-lite` → the flash price): refuse a `-lite`/`-mini`/
       `-nano` prefix cross, add the missing rows, or leave it.
8. [x] **B7 — plugin-contributed MCP servers default to `role: "junior"`**
       while plugin tools are shared-by-default: document the asymmetry
       (default), change it as a deliberate v2 break, or leave it.
9. [x] **B8 — a degraded compaction gives the operator no truncation
       notice**: add one `result.warnings`/notice line, stay silent, or stamp
       the summary envelope.
10. [x] **B9 — the web UI never shows dropped steering** — the terminal-run
        notice + unread dot shipped with `1f0ff39`; the remaining gap (notice
        during a followed run) is a decision: address it or leave it.
11. [x] **B10 — `@file` mention injection drops the `binary` marker**: one
        `binary="true"` attribute on the tag, refuse a non-UTF-8 `@file`
        mention, or leave it.
12. [x] **B11 — preset seed window values.** Reverses the pinned "seeds never
        invent a window" choice; product call needing sourced per-model
        numbers.
13. [x] **C1 — a full toast stack loses head and tail symmetrically**
        (320-char ceiling, centered overlay): top-align toasts, cap the stack
        to 2, or lower the ceiling.
14. [x] **C2 — CLI write paths bypass the advisory writer lock.** A check
        would turn today-succeeding invocations into refusals and contradict
        a documented contract unless the docs change too: keep the docs as
        the contract, or make CLI writes refuse while a live writer owns the
        store.
15. [x] **C3 — no Home/End transcript jump.** Bind Home/End to top/latest, a
        chorded form, or leave it (fixed structural keys are the keybinding
        design's area).
16. [x] **C4 — no mouse-wheel scrolling.** Defer for this release (default),
        or add SGR mouse tracking + wheel with an enter/leave restoration
        proof.
17. [ ] **D1 — decide the unmerged worktrees** (merge/abandon/remove; never
        remove without the call). The three lane worktrees are now merged
        (`fix-api-browser-regressions` `0bb773e`, `fix-web-rewind-preview-
        revision` `e484165`, `feat-web-steering-drop-notice` `1f0ff39`).
        The five earlier decision worktrees were content-audited and contain
        no unique work: `.tmp/worktrees/release-doc-count` (`8dfcab5`),
        `.tmp/worktrees/stream-follow-touch` (`638f8a4`),
        `.tmp/worktrees/stream-scroll-test` (`ec6c998`),
        `.tmp/worktrees/user-message-nav-acceptance` (detached `9a96b9d`,
        incorporated via `a850b54`), `C:/code/tb-lane-touch` (`dbf0c2f`).
        The **9 superseded WIP worktrees** at `main` also contain no unique
        work, and `dev` (`715275f`) is an unrelated orphan history.
        The 11 improvement-program lane worktrees are now merged too
        (`fix-cost-prefix` `deba9eb`, `fix-mention-binary` `edb7591`,
        `feat-compaction-notice` `0db2d82`, `feat-tui-home-end` `0ab329e`,
        `feat-bundle-toggle` `e907922`, `feat-steering-live` `8044f61`,
        `fix-toast-fit` `d9915ad`, `fix-compaction-tests` `befa003`,
        `fix-web-build-type` `9c7c788` and the docs lane).
        The six program-4 lane worktrees are merged as well
        (`feat-sessions-restore` `953d305`, `fix-web-finalize-ledger`
        `c68cc74`, `fix-rewind-p2` `21a3784`, `fix-tui-repeat-task` `0c27e7f`,
        `feat-doctor-writer-lock` `e88fa59`, `fix-clistyle-summary` `e69138a`).
        The seven program-5 lane worktrees are merged too
        (`feat-doctor-integrity` `7570f0f`, `fix-web-projection-complete`
        `2b0e9f9`, `fix-work-mode-honesty` `7ef8754`, `feat-tui-mouse-wheel`
        `7f09dbe`, `feat-api-health` `c209651`, `feat-backup-compress`
        `425eb4c`, `fix-backup-e2e-docs` `033f4cb`).
        The five program-6 lane worktrees plus the wide-help fix are merged as
        well (`feat-doctor-storage` `4fa9b85`, `feat-static-headers` `56dbb27`,
        `fix-web-delete-recreate` `e11f5fe`, `feat-sessions-import` `7621a87`,
        `feat-sessions-repair` `e1801f9`, `fix-clistyle-summary2` `d4f0cdd`,
        `fix-delete-e2e-click` `d40eac1`).
        `git worktree list` reports **118** worktrees. Removal is now
        evidence-backed but still owner-gated (and must enumerate reparse
        points first).
18. [x] **D2 — session-store backup policy** (the gitignored store was lost
        a second time): accept as disposable, periodic manual backup outside
        the checkout (default), or a `sessions export` snapshot step.
        **2026-12-01: `sessions backup` shipped** (`16e750d`: lock-aware,
        layout-aware, manifest + atomic finalize), **`sessions restore`
        shipped in program 4** (`953d305`: manifest verification, path and
        symlink containment, live-lock refusal, atomic rollback), and
        **`sessions backup --compress` shipped in program 5** (`425eb4c`: gzip
        v2 format with bounded verified restore; plain v1 unchanged), and
        **program 6 added `sessions import` and `sessions repair`** for
        single-session recovery (strict import with dense renumbering;
        torn-trailing-only repair with writer-lock + identity recheck).
        Remote upload and scheduling remain out of scope; schedule a manual
        snapshot outside the checkout as the policy default.
19. [ ] **Design shelf — unimplemented, owner-gated.**
        `.tmp/web-wiring-consolidation-design.md` (789 lines: 43 blocks,
        40 genuine contracts, 9 slices, net −17 → 735 tests; decisions
        D1–D9), `.tmp/keybinding-surfaces-design.md` (schema v2, S1 =
        transcript read-side chords), `.tmp/test-audit-report.md`,
        `.tmp/backlog-triage.md`. Execute only with approval.
20. [ ] **OAuth — DEFERRED by the owner** ("I think we don't need this
        now"). `.tmp/oauth-design.md` stays reference only; **do not propose
        or implement**.

## Next engineering work

The safe integration queue is exhausted. The immediate sequence is
owner-gated: release decisions A1–A2 → D1 worktree cleanup → A3b (only if the
owner accepts the CLI/TUI contract break) → the design shelf. The
B11/C2/C4 decisions are recorded (leave, advisory, C4 now shipped as opt-in
`--mouse`); D2 now has `sessions backup` (plain or `--compress`),
`sessions restore`, `sessions import` and `sessions repair`; the keybinding v2
transcript slice is shipped, with the full per-surface co-live model still a
design epic. Do not start OAuth. The recorded lane P2s are optional polish,
not blockers: rewind keeps only the E2E allowlist width and shape nits; the
steering record-projection gates shipped with the live `run_end` write
recorded as intentional; the same-second cutoff was fixed and expired-read
teardown/cross-tab delete/browser delete-recreate coverage landed in program 6.

## Deferred register (technical reasons; do not start without a payoff)

- **Workspace enforcement (CLI/TUI/serve)** — reverted broad attempt
  preserved at `.tmp/workspace-enforcement-wip.patch` (≈370 KB, 43 files).
  **A3 decision recorded 2026-12-01: stay web-client-only for now; the patch
  is not resumed.** The web gate + PATCH binder are landed.
- **F forked-context children / D depth > 1** — own designs required.
- **Structural candidates** TUI-R1–R5/R7, CHAT-R1–R4, SET-S1/S2/S4/S5,
  BE-R1–R5 — broad extraction risk not justified without a concrete payoff
  (R6 `7f28044`, S3 `d0b851b` landed).
- **Hypotheses** CHAT-F4, SET-H1/H2, TUI-H1–H4, BE-F5, BE-F6b — unconfirmed
  or negligible; revisit only with a reproduced symptom or owner decision.
- Full evidence tables: git history of this file (2026-11-14 record).

## Smaller / deferred

- [x] **CLOSED — TUI external editor / copy polish**; **`CANCELLED_TURN_HINT`
      non-bug**.
- [x] **CLOSED 2026-11-25 — the 2026-11-25 audit SAFE batch** (the
      `b1fc2c5` → `12e3097` 16 commits) **and its B1–B4 follow-up batch**
      (`bf1826f` → `b0b150e`, 11 commits); earlier discovery A1–A5, the CAS
      fix, the fork echo and the backlog nits also landed.
- [x] **CLOSED 2026-11-26 — provider-model picker** (`fdd9519`, `6ba53ed`)
      **and the workspace start gate + PATCH binder** (`04a9fb3`,
      `ce4595d`, `2347d7c`).
- [x] **CLOSED 2026-12-01 — the 77-commit integration base + the three lanes**
      (drop-steering notice, revision-bound rewind, shared E2E-race fix)
      merged into `main`; no tag/publish.
- [ ] Stacked-dialog mask-click guard — blocked on naive-ui > 2.45.3.
- [ ] WAN fault injection / long soaks — deliberately manual.
- [ ] POSIX hardware validation — detached `run_shell` group reaping / real
      SIGHUP Windows-unproven.
- [ ] True variable-height web transcript virtualization — design epic.
- [ ] Third sibling / more protocol roles — protocol-level, not on backlog.

## Parked notes (recorded residuals — not open work)

- **Model-facing prompt strings still say "read-only"** for the offered
  tools (e.g. `src/harness.ts` prompt constants). Changing prompt bytes
  needs the `tests/modebytes` goldens regenerated → separate lane. Code
  comments also still say read-only in places (not user-visible).
- **The senior-review grounding note says "workspace checks"** although the
  evidence can also come from role-scoped MCP/plugin tools — narrow wording,
  not a safety claim; optional later tweak.
- **Steering projection gate shipped for record paths** — `finalizeRun`,
  `refreshUsageForSession` and `syncRunOutcome` now gate on
  `recordedLast`/`recordedCompleted` (programs 4–5); the live `run_end` SSE
  handler remains the authoritative live source and writes usage/split
  directly. Intentional trust boundary, not open work.

## Local hygiene

- [x] **DONE 2026-11-25:** `tools/AGENTS.md` deleted (owner-approved);
      `.tmp/wt-temp` KEPT (owner choice). Earlier merged lane worktrees +
      branches were removed in junction-guarded passes (`-d`/cherry `-D`),
      ≈3.0 GiB; keep-set intact (23/23).
- [ ] **2026-12-01: nothing was removed or pruned.** The five program-6 lane
      worktrees plus the wide-help fix, the seven program-5 lane worktrees,
      the six program-4 lane worktrees, the four program-3 lane worktrees, the
      11 improvement-program lane worktrees and the earlier three lane
      worktrees now hold merged commits; the five earlier decision
      worktrees and the 9 superseded WIP worktrees were content-audited and
      contain no unique work (D1). Full inventory in
      `.tmp/review/fleet-inventory-2026-11-30.md` (now **118** worktrees).
- [ ] This window's merged lane/acceptance worktrees are still present
      (`.tmp/wt-default-workspace`, `.tmp/wt-provider-model-picker`,
      `.tmp/wt-web-workspace`, `.tmp/accept-provider-picker`,
      `.tmp/accept-web-workspace`); remove them only in a hygiene pass that
      enumerates reparse points first — do not prune outside one known
      directory (the prune went wrong once; see "Known loss").
- [ ] `.tmp/` holds gate logs + design artifacts — prune inside that one
      directory only (NTFS-junction lesson).
- [ ] Keep `research/`, sessions, credentials, logs out of git. The
      pre-incident `sessions/` content is gone (2026-11-25) and is not
      recoverable; today's store holds only the live-validation sessions.
- [ ] Do not widen `TEMP`/`TMP` = `.tmp/build-temp` beyond web builds +
      `e2e-test.ps1`; smoke/package tests use ambient TEMP.
- [ ] npm install at root; **`web/` is NOT a workspace** (fresh worktree
      needs `npm install` in `web/`). WSL bash needs nvm PATH prepended.

## Constraints

- Shared-context Senior/Junior cooperation; `PROTOCOL.md` byte-stable
  markers; runtime events/web types additive only.
- Subagents are a helper tier, never protocol peers; no forked context or
  depth > 1 without a design.
- No new runtime dependencies without a ledger entry; web stays Vue 3 +
  naive-ui and must keep building; `typescript/` stays zero-dependency.
- Conventional Commits; independent acceptance before merge.
- The web client is the only workspace enforcement point until A3; do not
  claim the serve/CLI side refuses an unbound run.
- Pushing verified `main` is approved; **never tag, publish, or bump the
  version without fresh explicit owner permission.**
