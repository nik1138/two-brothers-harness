# Two Brothers — handoff

Local working handoff, tracked as the checkpoint record (owner decision
2026-11-14). The frozen historical snapshot is `docs/history/handoff.md`; this
file is the current state for the next session. The previous refresh
(2026-12-02 evening, program 10) is superseded — its detail stays in git
history; release mechanics and evidence live in `docs/release.md`.

Last updated: **2026-12-02** (program 11, queue Send now). **Checkpoint:
`626dc0b`** — program 11 is merged into `main` (forced queue-to-chat steering
with applied-callback safety, queue-dock Send now action, steer bubble chip,
browser scenario, docs); this docs refresh is the tracked commit on top and
`main` is pushed. **No tag, publish or version bump.**

Evidence: `.tmp/package-test-p11.log` (full package suite),
`.tmp/browser-e2e-p11c.log` (final matrix),
`.tmp/smoke-p11.log` (offline smoke), `.tmp/wsl-p11.log` (Linux/WSL), the lane
reports in git history, and the review lane report. Machine: Windows, Node
v24.13.0, system Edge headless; WSL Ubuntu-24.04 with Node v24.16.0.

## Current state

| Item | Value |
|---|---|
| Branch / HEAD | `main` = `origin/main` = **`626dc0b`** + this docs refresh. Program 11 merged the backend force API, web Send now action, browser scenario and docs, plus review P3 fixes and test determinism fixes; `main` is pushed. **377 commits since `v0.0.2`** |
| Published | **STILL 0.0.2 on `latest` and `next`**; tags only `v0.0.1` / `v0.0.2` (`v0.0.2` at `354df89`). **No tag, publish or version bump this session.** The GitHub Release *page* for `v0.0.2` remains the one owner-manual step (no `gh` CLI) |
| This session | Program 11 ("force a queued message into chat"): a queued run gets **Send now** in the queue dock; `POST /api/runs/{run_id}/force` steers its task text into the session's active running/approval-parked run and cancels the queued run only when the harness actually applies the text (otherwise the queued task stays queued). Duplicate forces are rejected; only task text transfers. Operator steering now renders as a `You` bubble with a **steer** chip and the raw `[[OPERATOR STEER]]` marker stripped. Browser scenario `queue-force`; `session-pin` ordering assertions made condition-based after a flake. **Nothing removed, no branch deleted.** |
| CI | The push triggered the GitHub workflow for the new `main`; results were **not observed** in this session (no `gh` CLI). The last observed green runs remain [45813789753](https://github.com/nik1138/two-brothers-harness/actions/runs/45813789753) at `6ba53ed` and [45821219237](https://github.com/nik1138/two-brothers-harness/actions/runs/45821219237) at `2347d7c` |
| Merged-tree package gate | Full package suite **PASS**: **3 391 tests / 3 377 pass / 0 fail / 14 skipped**; typecheck/build PASS. Web suite **914/914**, `vue-tsc`/Vite build PASS. Browser matrix **54 PASS / 0 FAIL / 1 opt-in `real` SKIP** in **356.8 s** over **53 registry labels / 54 hermetic result names**. Root `npm run check` **PASS** (122 dist files). Offline smoke **PASS**. Release rehearsal was **not run** (no packaging/version change) |
| Linux / WSL | **PASS** on the merged tree: full suite **3 391 / 3 387 pass / 0 fail / 4 Windows-only skips** in 320.6 s and typecheck PASS. CLI E2E **20/20** and faults **7/7** were run on Windows against the same sources |
| Packaging | No dependency/version edit. 0.0.2 figures still stand: **428 files / 1.66 MB packed / 6.77 MB unpacked**; no publish rehearsal this program |
| Live serve | **Not running** — no listener on `:8600`. `packages/harness/sessions/.writer.json` is still a stale lock (`owner: serve`, `pid 85188`, dead); `doctor` reports `writer-lock: warn`, `support` reports `state: "stale"`, and `sessions lock` shows it explicitly. `sessions unlock` can remove it after the usual operator check |
| Provider settings | Unchanged since 2026-11-26: one encrypted provider key plus the local `lmstudio` provider and role settings in `packages/harness/sessions/settings.json`; the owner should still confirm the re-created key/roles are intended |
| Worktrees | **153** registered; **nothing removed** this session. The program-10/11 lane and review worktrees remain, as do all earlier program-3–9, improvement, audited and superseded worktrees (cleanup is D1) |

## Program 11 (2026-12-02, queue Send now)

| Branch / tip | Merge | What landed |
|---|---|---|
| `feat-queue-force` @ `0c2b983` | `d18b30d` | `RunRecord.steer(text, onApplied?)` + `noteSteeringApplied`, drained-entry callbacks dropped on terminal/cap; `HarnessOptions.onSteerApplied` fires only after a steer envelope is appended; `RunManager.forceQueued` with `_forcedInto` duplicate guard; `POST /api/runs/{run_id}/force` returning `{run_id, into, pending}` and honest 404/409s; tests for callback lifecycle, manager outcomes, duplicate/stale mapping and a gated-provider HTTP run proving transcript appearance + cancel-after-apply |
| `feat-web-queue-force` @ `b4f8e63` | `03d9f47` | `RunForceResult`/`forceQueuedRun` client; `canForceQueued`, `queuedForceNotice`, `forceQueueFailureNotice`; QueueDock per-row **Send now** with forceable/forcing states and accessible labels; App wiring (no optimistic row removal, delayed reconcile, honest failure notices, pending count); unit tests |
| `test-e2e-queue-force` @ `c46a905` (+ `85a5d11`, `4baf198`) | `70325c0` | Hermetic `queue-force` scenario: API-queues a second task while the first run works (deterministic, no composer-race), waits for the approval park, clicks Send now, asserts the forced run is still queued, allows, sees the operator bubble + steer chip, asserts cancel-after-apply and normal completion; `session-pin` ordering assertions now wait instead of asserting one tick early |
| `docs-queue-force` @ `3a61802` | `8e06d9e` | Quickstart queue/steering section (Send now semantics, 409 cases, text-only transfer, steer chip), testing.md Program 11 evidence (53 labels / 54 results), CHANGELOG, backlog decision record |

Lead fix `8cfa13a`: operator steering envelopes are projected without the raw
`[[OPERATOR STEER]]` marker and get a **steer** chip in the bubble header
(existing composer steering benefits too); no protocol/session-format change.

### Reviews and fixes

- Independent review lane `review-p11` (base `34c673e..8e06d9e`): **ACCEPT**
  with no P0/P1/P2. It verified callback timing/cap drops, duplicate-force
  mapping, route mapping, argument threading, web state handling, E2E
  determinism and docs, and ran the targeted suites plus the `queue-force`
  and `session-pin` scenarios.
- P3 fixes in `626dc0b`: (1) a text dropped by the per-run steering cap no
  longer blocks a later **Send now** as `already_forced` — the duplicate check
  now requires the exact text to still be queued for the next drain
  (`hasQueuedSteering`); (2) the force button uses `aria-disabled` like the
  adjacent Stop control so focus is not dropped mid-click; (3) the
  `queue-force` scenario now asserts the **steer** chip and the stripped raw
  marker instead of leaving that claim to docs alone.
- Flake found during the first full matrix: `session-pin` asserted pinned
  ordering one tick before the sidebar refresh; `4baf198` turns all three
  ordering assertions into condition-based waits (5/5 standalone after).
- First `queue-force` scenario run queued through the composer and raced the
  approval-park lock; `85a5d11` queues via the API instead (3/3 standalone,
  then 54/54 in the full matrix).

### Gates on the merged tree

- Package **3 391 tests / 3 377 pass / 0 fail / 14 skipped**; typecheck,
  build and dist selftest PASS.
- Web **914/914**, `vue-tsc`/Vite build PASS.
- Browser **54 PASS / 0 FAIL / 1 expected opt-in SKIP (`real`)** in
  **356.8 s** over **53 registry labels / 54 hermetic result names**.
- WSL/Linux: full suite **3 391 / 3 387 pass / 0 fail / 4 Windows-only skips**
  and typecheck PASS; Windows CLI E2E **20/20**, faults **7/7**, reference
  selftest PASS.
- Root `npm run check` **PASS** (122 dist files); offline smoke **PASS**. No
  release rehearsal (no packaging change).

## Decisions recorded 2026-12-02 (queue Send now)

- **Send now is a steering force, not a queue reorder.** A queued task's text
  becomes ordinary operator steering on the active running/approval-parked run
  of the same session; the queue order is unchanged and no new run starts.
- **Cancel only after apply.** The queued run is cancelled only once the
  harness actually appends the steered text. If the active run ends first, the
  queued task stays queued and runs normally — no lost task, no duplicate.
- **Duplicates rejected while pending.** A second Send now for the same queued
  task against a still-active run is an honest 409 (`already_forced`); a stale
  mapping is cleared once that run ends so a later active run can receive it.
- **Only task text transfers.** Mode, workspace and other request fields stay
  with the queued run; the forced text carries the task text only.
- **Honest 409 contract.** Not queued, no active run, empty/overlong task, full
  steering queue and already-forced are 409s; unknown runs are 404.
- **Steering is visible without protocol markers.** Steering envelopes render
  as a `You` message with a **steer** chip; the raw marker is stripped.
- **A3b, D1 cleanup, OAuth and release remain owner-gated/deferred**, exactly
  as recorded in `todo.md`/`docs/backlog.md`.

## Next steps (owner-gated unless noted)

- Release decisions A1–A2 (bump/notes/rehearsal → tag → publish → promote; the
  GitHub Release page for `v0.0.2` is still manual).
- D1: decide the unmerged/merged worktrees (enumerate reparse points first;
  never recursive-delete).
- Optional polish: a "Run next" queue reorder action, richer queued-row
  identity (mode/workspace transfer is deliberately unsupported), a TUI queue
  force surface, plugin scaffold/install, A3b only if the CLI/TUI contract
  break is accepted, per-surface keybinding epic.
