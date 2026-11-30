# Two Brothers — handoff

Current working checkpoint for the next session. The frozen historical snapshot
is `docs/history/handoff.md`; this file and `todo.md` are the current state.
Release mechanics live in `docs/release.md`, shipped detail in
`packages/harness/CHANGELOG.md`, and the broader deferred-work catalogue in
`docs/backlog.md`.

Last updated: **2026-11-29**. **Reviewed integration base: `e940c17`.** This
refresh changes only `HANDOFF.md` and `todo.md`; it adds no product behavior.

## Current state

| Item | Value |
|---|---|
| Main checkout | `main` = `origin/main` = `6cfbdf12e9414350d274c80f1c8db9ec4c4c16af`; clean at this checkpoint |
| Reviewed integration | `integrate-reviewed-lanes` = `e940c17f4c6b5d61757315086a323e8016f3de15`; 66 commits ahead of `main` before this docs refresh |
| Current docs lane | `docs-current-handoff-todo`, based on `e940c17`; local only |
| Release | Verified 2026-11-29: npm `latest` and `next` are **0.0.2**; the [`v0.0.2` GitHub Release page](https://github.com/nik1138/two-brothers-harness/releases/tag/v0.0.2) exists, is marked **Latest**, was published 18 November, and lists three assets. Local tags are `v0.0.1` and `v0.0.2`; recheck before future release work |
| Release side effects | **None in this program:** no push, merge to `main`, tag, publish, or version bump |
| Engineering program | Complete on the reviewed integration branch |
| Empirical P0 | **Open:** marginal cooperation value is not demonstrated on capable real models |
| Architecture | No refactor was justified by the available integration and real-model evidence |

## Accepted engineering state

The pre-distribution program is complete as engineering work:

- fail-safe review and explicit terminal non-acceptance;
- mandatory executable acceptance for workspace-bound work, including Windows
  verifier cleanup and hermetic browser fixtures;
- whole-run cross-role budgets and budget-spend completeness;
- shared-context data and tool trust-boundary hardening, credential-origin
  binding, and helper-context preflight;
- equal-budget six-arm blind benchmark infrastructure and non-vacuous scoring;
- reproducible asymmetric onboarding and documentation;
- independent Windows, WSL, package, CLI, tarball, and browser gates on the
  final core candidate.

The focused web operator-controls follow-up is also complete:

- Settings → Advanced → Executable acceptance validates JSON argv and timeout,
  supports reset/removal, and never persists a startup overlay implicitly;
- Models & roles / Providers expose confirmed saved-key clearance;
- blank API-key input still means unchanged;
- pinned acceptance controls are read-only;
- focused unit and browser coverage is integrated.

Web acceptance controls were independently accepted at `541a3ba` and integrated
at `f05a719`. Their documentation was accepted at `e7d4eb0` and integrated at
`e940c17`.

## Evidence by SHA

| Scope | SHA | Evidence |
|---|---|---|
| Final core release candidate | `1dd28f4` | Windows rehearsal **7/7**; package `npm test` and `test:spawn` each **3052 total / 3039 pass / 0 fail / 13 skip**; typecheck/build/selftest/dependency checks PASS; smoke PASS; CLI source **19/19** and dist **19/19**; faults **7/7**; server E2E **4/4**; web **780/780** + build; browser **44 pass / 0 fail / 1 expected real skip**; freshness **14/14**; registry **6/6**; tarball **7/7**; `pack:check` PASS |
| WSL parity on final core | `1dd28f4` | Ubuntu-24.04 Node **22.23.5** and **24.16.0**: typecheck PASS; package **3052 total / 3048 pass / 0 fail / 4 Windows-only skips**; focused acceptance **29 total / 27 pass / 0 fail / 2 Windows-only skips**; reference selftest + **35/35** |
| Web-controls accepted lane | `541a3ba` | Package **3052 total / 3039 pass / 0 fail / 13 skip** in both modes; web **796/796** + build; reference **35/35**; CLI **19/19** source and dist; tarball **7/7**; full browser **46 pass / 0 fail / 1 expected real skip**; independent review ACCEPT |
| Web-controls post-merge | `f05a719` | Web **796/796** + build; package typecheck; root dependency checks; freshness **14/14**; registry **6/6**; all nine settings browser scenarios PASS |
| Docs post-merge | `e940c17` | CLI/docs drift **10/10**; package typecheck PASS; independent docs review ACCEPT (web **796/796**, reference **35/35**, registry helpers **20/20**, focused backend checks) |

The core matrix is recorded in `docs/distribution-readiness.md`; the web-control
matrix is recorded in `docs/testing.md`. A new release still needs one exact
final-SHA gate or an explicitly approved evidence-inheritance decision. These
results are not publish approval and do not establish real-model cooperation
value.

## Open P0: empirical value

A capable frontier senior plus a small/local/task-adapted junior is still
required. On 2026-11-29 the reachable local endpoint served only `lfm3-1.7b`;
Ollama was down and no capable provider key was configured. Recorded six-arm
runs contain **zero valid cooperative runs**. Valid solo results do not prove
marginal cooperation value.

Before any future evaluation:

1. probe endpoint availability and key presence without printing secrets;
2. use at least a 2048 output cap for `lfm3-1.7b` reasoning runs;
3. run repeated six-arm, equal-budget, blind-scored evaluations on the final
   tree;
4. retain manifests and identity-free aggregates, including negative or mixed
   results;
5. keep the claim open unless repeated valid cooperative gains are demonstrated.

The owner may instead explicitly narrow the distribution claim. Do not convert
the current engineering completion into a product-value or publish claim.

## In flight and lane state

- `main` is untouched and clean.
- `integrate-reviewed-lanes` holds the accepted engineering and web-controls
  work; it is not merged to `main`.
- This docs-only lane is the only active lane in this program. Other registered
  worktrees may contain uncommitted leftovers; inventory them before any cleanup.
  This lane must be independently reviewed before local integration.
- No release work is in flight.

## Next moves

1. Finish independent review and local integration of this handoff/TODO refresh.
2. Owner chooses the next release version and whether to merge the reviewed
   integration branch to `main`; no push/tag/publish without fresh explicit
   approval.
3. Supply a capable real-model endpoint/key and approve the shared-context data
   exposure, or explicitly narrow the empirical claim.
4. Run one final-SHA release matrix after the release tree is fixed.
5. Work the prioritized owner-gated queue in `todo.md`; do not start OAuth.

## Operational constraints and lessons

- Never edit `main` directly. One concern per isolated worktree; independent
  ACCEPT before integration.
- Never junction a worktree's `node_modules`. Before removing any worktree,
  enumerate reparse points and remove each junction non-recursively. The
  gitignored session store has been lost twice; it is not recoverable from git.
- Do not modify a worktree while its test runner is active. Do not run package
  `npm test` and `test:spawn` concurrently in one worktree.
- `web/` is not an npm workspace; install its dependencies separately in a
  fresh worktree. Windows Vite builds may need worktree-local `TEMP`/`TMP`.
- Preserve byte-stable transcript markers, tolerant model-output parsing, and
  the zero-dependency `typescript/` reference.
- Keep credentials out of command lines and tracked files; use environment
  indirection such as `--api-key-env`.
- Keep `research/`, sessions, credentials, logs, and generated artifacts out of
  git.
- No push, merge to `main`, tag, publish, force-push, or shared-worktree deletion
  without fresh explicit owner approval.

## Commands

```powershell
# package
cd packages/harness
npm run typecheck
npm test
npm run test:spawn
npm run build
node dist/selftest.js
node e2e/cli.ts
node e2e/cli.ts --dist

# reference
cd ../../typescript
node src/selftest.ts
node tests/run-all.ts

# web and browser
cd ../web
npm test
npm run build
cd ../e2e
npm test

# root gates
cd ..
npm run check
node scripts/tarball-smoke.mjs
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/smoke-test.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/e2e-test.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/release-rehearsal.ps1
```

## Handoff checklist

- [ ] Read `AGENTS.md`, this file, `todo.md`, and `docs/backlog.md`.
- [ ] Verify `main`, `integrate-reviewed-lanes`, and the active lane HEADs.
- [ ] Confirm no test runner is active in the worktree being edited.
- [ ] Re-probe real-model availability before repeating evaluation work.
- [ ] Recheck npm dist-tags and GitHub Release state before release work.
- [ ] Run the required gates on the exact final SHA and record commands/counts.
- [ ] Keep release side effects owner-gated.
