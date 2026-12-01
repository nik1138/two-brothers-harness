# Two Brothers — handoff

Local working handoff, tracked as the checkpoint record (owner decision
2026-11-14). The frozen historical snapshot is `docs/history/handoff.md`; this
file is the current state for the next session. The previous refresh
(2026-11-30) is superseded — its detail stays in git history; release
mechanics and evidence live in `docs/release.md`.

Last updated: **2026-12-01** (sixth checkpoint of the day). **Checkpoint:
`603c9d0`** — program 6 (doctor storage report, served-app security/caching
headers with an externalized pre-paint script, web delete/recreate isolation +
browser coverage, `sessions import`, `sessions repair`) is merged into `main`;
this docs/changelog refresh is the tracked commit on top and `main` is pushed.
**No tag, publish or version bump.**

Evidence for every claim below: `.tmp/smoke-program6b.log` (final merged-tree
smoke; `.tmp/smoke-program6.log` is the first one, which caught the stale
wide-help assertion), `.tmp/browser-e2e-program6.log`, the five independent
lane reviews recorded in this file, and `git log` on `main`.
Machine: Windows, Node v24.13.0, system Edge headless.

## Current state

| Item | Value |
|---|---|
| Branch / HEAD | `main` = `origin/main` = **`603c9d0`** + this docs/changelog refresh. Program 6 merged five reviewed lanes (doctor storage, served-app headers/CSP + prepaint externalization, web delete/recreate isolation, `sessions import`, `sessions repair`) plus a merged-tree wide-help alignment; `main` is pushed. **262 commits since `v0.0.2`** |
| Published | **STILL 0.0.2 on `latest` and `next`**; tags only `v0.0.1` / `v0.0.2` (`v0.0.2` at `354df89`). **No tag, publish or version bump this session.** The GitHub Release *page* for `v0.0.2` remains the one owner-manual step (no `gh` CLI) |
| This session | Program 6 ("recovery completion & served-app hardening"): `sessions repair` (torn trailing JSONL only, writer-lock + identity recheck, no-good-line refusal), `sessions import` (export JSON/raw JSONL, strict validation, dense renumbering, observation-only dry-run), served-app CSP + nosniff/frame/referrer/COOP headers with hash-gated immutable assets and an externalized `prepaint.js`, a read-only `doctor` `storage` footprint check, and a hermetic browser `session-delete-recreate` scenario plus the same-second cutoff fix. Reviews: headers needed one round (CSP vs inline prepaint script; unenforced asset hashing), import one (dry-run materialized dirs; seq/`__proto__`), repair one (no-good-line wipe; advisory lock TOCTOU), delete one (falsified historical docs evidence); storage accepted first round. **Nothing removed, no branch deleted.** |
| CI | The push triggered the GitHub workflow for the new `main`; results were **not observed** in this session (no `gh` CLI). The last observed green runs remain [45813789753](https://github.com/nik1138/two-brothers-harness/actions/runs/45813789753) at `6ba53ed` and [45821219237](https://github.com/nik1138/two-brothers-harness/actions/runs/45821219237) at `2347d7c` |
| Merged-tree package gate | Smoke **PASS** (`603c9d0`): package **3 240 tests / 3 227 pass / 0 fail / 13 skipped**; typecheck PASS; build PASS; dist selftest PASS; hermetic CLI E2E **20/20**; real-socket faults **7/7**; hermetic server E2E **PASS** (live suites skipped — no endpoint); reference selftest PASS; web **853 / 853 pass / 0 fail**; web build PASS; root `npm run check` **PASS** (pinned + runtime deps, 114 dist files) |
| Browser E2E | **47 PASS / 0 FAIL / 1 expected opt-in SKIP (`real`)** in **348.2 s** on `603c9d0`; wrapper helpers **20 / 20** (web-freshness 14, skip-registry 6); no Node backend/fixture leftovers |
| Packaging | Unchanged — no `package.json` dependency/version edit, no rehearsal / tarball smoke / `pack:check` this session. 0.0.2 figures still stand: **428 files / 1.66 MB packed / 6.77 MB unpacked** |
| Live serve | **Not running** — no listener on `:8600`. `packages/harness/sessions/.writer.json` is still a **stale lock** (`owner: serve`, `pid 85188`, `created 2026-11-26T13:51:03Z`; PID dead). `two-brothers doctor` reports it as `writer-lock: warn` (host-qualified stale guidance), `sessions-integrity` reports store health, `storage` reports the footprint, and `GET /api/health` reports the lock once a server runs. Clear or deliberately own the lock before restarting |
| Provider settings | Unchanged: one encrypted provider key plus the local `lmstudio` provider and role settings in `packages/harness/sessions/settings.json`. The pre-incident store remains unrecoverable; the owner should still confirm the re-created key/roles are the intended ones |
| Worktrees | **118** registered; **nothing removed** this session. Five new program-6 lane worktrees plus the wide-help fix hold merged commits; the program-5/4/3, improvement, earlier lane and audited/superseded worktrees remain cleanup candidates (D1) |

## Integration session (2026-12-01)

### Lanes merged (local merges, then `main` fast-forwarded)

| Branch | Tip | Merge commit | State |
|---|---|---|---|
| `fix-api-browser-regressions` | `0bb773e` | `98bfae3` — *Merge lane: fix browser-E2E run-completion race* | Independently accepted previously; merged clean |
| `fix-web-rewind-preview-revision` | `e484165` | `1c7aad5` — *Merge lane: revision-bound rewind* | Independently accepted previously; merged clean |
| `feat-web-steering-drop-notice` | `1f0ff39` | `952056d` — *Merge lane: dropped steering notice* | Independent re-review **ACCEPT** this session; merge needed conflict resolution |

The steering merge conflicted in `e2e/run.mjs` (took the branch's richer
`waitForRunEnd(page, timeout, run)` override, a superset of the accepted E2E
race fix), `web/src/App.vue` (kept the run-ledger deletion/existence guards
**and** the revision-bound `replaceSessionEvents`), and `web/src/api.ts`
(added the abort-budget `requestTimed` wrapper on top of the existing
validated `request`, preserving `allowArray` / `validate` on the polled reads).
Resolved by hand, then verified by `vue-tsc`, the focused web suites, the
full smoke gate and the browser matrix.

### Independent sign-off on the steering lane (`1f0ff39`)

A fresh independent review lane re-reviewed exactly `1f0ff39` against
`b039916` and **ACCEPTED** it; no P0/P1 findings. It substantiated both
claimed fixes: the equal-stamp ordering gates now refuse only strictly older
stamps and let the status-aware same-run rule decide ties, and
`markDeleted`/eviction now treats incarnation + tombstone + cutoff as one
unit. Evidence: focused `sessionStatus` + `steering` **33 / 33**, `vue-tsc`
exit 0, `node --check e2e/run.mjs` 0. The implementer was not the only
sign-off, satisfying the repo's acceptance rule.

### Superseded-work audit (everything else that looked unmerged)

Audited all 9 dirty WIP worktrees, the 6 old local branches, the detached
`9a96b9d` worktree, and `C:/code/tb-lane-touch`, comparing content against the
pinned `3badd69` (not the moving ref):

- **9 WIP worktrees** (budget-spend-completeness, budget-surfaces,
  coop-benchmark, integrated-core-final, integrated-hardening,
  real-coop-benchmark, whole-run-budget, work-acceptance, fail-safe-docs):
  **SUPERSEDED** — every introduced symbol, test title and feature string
  exists in `3badd69` in evolved form; no salvage candidates.
- **Old branches** `docs-goal-modules` (patch-equivalent),
  `docs-release-e2e-count`, `test-stream-scroll`, `test-stream-scroll-touch`,
  `fix-stream-follow-touch-test`: already incorporated in evolved form
  (`stream-follow` / `stream-follow-touch` scenarios and the release record
  exist on the integration line).
- **`docs-dev-reviewed-status`**: intermediate checkpoint records, superseded
  by the newer tracked handoff/todo and git history.
- **`9a96b9d` (user-message navigator)**: incorporated via `a850b54`; its
  files are byte-identical except `e2e/run.mjs`, whose scenario exists on the
  integration line.
- **`dev`**: an unrelated pre-rewrite history line (no merge base with
  `main`) — obsolete, not integrable.

**No unique work found.** Nothing was deleted; the removal call is D1.

## Improvement program (2026-12-01, second session)

Seven feature/fix slices plus a test-alignment and a web-typing lane, each in
its own worktree/branch, independently reviewed, merged with `--no-ff`:

| Slice | Lane / tip | What landed |
|---|---|---|
| Binary `@file` mentions | `fix-mention-binary` @ `edb7591` | Server and TUI refuse NUL/invalid-UTF-8 files with one bounded detail; TUI probes the whole file in 64 KiB chunks; valid/truncated text unchanged |
| Cost sibling guard | `fix-cost-prefix` @ `deba9eb` | `priceForModel` no longer prices `-lite`/`-mini`/`-nano`/`tiny`/`micro`/`small` siblings as their bigger model; dated/preview suffixes still resolve |
| Degraded compaction notice | `feat-compaction-notice` @ `0db2d82` | Additive `warnings` on run results/records/`run_end`; manual compact summarizer failure is a 200 `{degraded:true, warning}` (session unchanged); typed `CompactionSummarizationError` keeps abort/budget errors propagating and internal errors 5xx; one bounded web notice |
| TUI Home/End | `feat-tui-home-end` @ `0ab329e` | Fixed structural Home/End jump to top/latest when the composer is empty; editor/overlay/find/picker/approval precedence preserved |
| Honest bundle toggles | `feat-bundle-toggle` @ `e907922` | Bundles are read-only "Always on"; the enabled multiselect, count and save payload cover code plugins only |
| Live dropped steering | `feat-steering-live` @ `8044f61` | One bounded "so far" notice during a followed run; terminal wording replaces it; no duplicate |
| Toast fitting | `fix-toast-fit` @ `d9915ad` | Whole oldest toast boxes drop to fit the frame; newest retained; last-resort clip only for a single too-tall toast |
| Compaction test alignment | `fix-compaction-tests` @ `befa003` | The two stale tests now pin the new degraded contract (wrapper + cause identity; 200 degraded + byte-identical session) |
| Web plugin option typing | `fix-web-build-type` @ `9c7c788` | `PluginToggleOption` is a type alias so `vue-tsc -b` accepts naive-ui `SelectMixedOption[]` |

Gate history: the first smoke on `a8374f4` caught the two stale compaction
tests (fixed in `befa003`); the second on `eb742ec` caught the `vue-tsc -b`
typing failure that `vue-tsc --noEmit` had missed (fixed in `9c7c788`); the
final smoke on `763cd02` is **PASS** (package 3 095 / 3 082 / 0 / 13; web
845/845; CLI E2E 19/19; faults 7/7; server E2E PASS; check PASS) and the
browser matrix is **46 / 0 / 1** (358.4 s). Independent reviews accepted every
slice after the fixes above (the compaction lane needed two review rounds plus
the test alignment).

**Decisions recorded 2026-12-01:** B7 plugin-MCP role asymmetry is documented
(not changed); B11 preset seed windows stay absent (no sourced numbers); C2
keeps the documented advisory writer-lock contract; C4 mouse-wheel scrolling
is deferred; A3 workspace enforcement stays web-client-only for now (the
43-file `.tmp/workspace-enforcement-wip.patch` is not resumed). See
`docs/backlog.md` "Decisions recorded 2026-12-01" and `docs/plugins.md`.

## Program 3 (2026-12-01, third session)

Three independent feature lanes plus a merged-tree fixture fix, each reviewed
and merged with `--no-ff`:

| Slice | Lane / tip | What landed |
|---|---|---|
| Serve workspace-required admission | `feat-workspace-required` @ `0223a39` | `POST /api/run` and `POST /api/runs` refuse an unbound run with 400 `select a workspace to start` **before** materializing anything; explicit unknown id, linked-workspace inheritance and PATCH bind/clear semantics preserved. New `tests/workspacerequired.test.ts` + `tests/serverworkspacehelper.ts`; the 18 updated server suites keep their assertions (the helper injects only when the body lacks a `workspace_id` key). Direct CLI/TUI runs are deliberately **not** enforced yet |
| Keybinding v2 (transcript actions) | `feat-keybindings-v2` @ `001fe01` | Additive `version:2` keys document with a `transcript` section for `tool-expand`/`copy`/`panel`; v1 files unchanged; `/keys show` reports version + effective chords, reload/watch apply them, `/keys edit` covers all six rebindable commands and writes v1 for globals-only / v2 when transcript overrides exist; global-app-safe conflict validation |
| `sessions backup` | `feat-sessions-backup` @ `16e750d` | Local quiescent snapshot command with writer-lock refusal/`--force`, both layouts plus `.layout.json`/settings/workspaces/undo/spill/subagents, unknown top-level entries included conservatively, `.writer.json` excluded, manifest-last, staging + atomic rename, failed forced replacement preserves the previous output, post-copy source identity/containment re-check |
| Hermetic server E2E fixture | `fix-e2e-workspace` @ `77a9bec` | The merged-tree smoke caught `server-mode-contract` and `server-error-restart` still posting unbound runs; both now register a temp workspace and pass `workspace_id` (assertions unchanged) |

Review outcomes: A3a **ACCEPT** (P2: a now-unreachable pre-admission file-mention branch remains); C1 **ACCEPT** (minor v1-with-`transcript` tolerance note); B1 **NOT ACCEPT** on the first round (forced-replacement could delete the prior backup; TOCTOU containment claim; unknown files silently excluded) → all three fixed and re-accepted. The first merged smoke failed on the two E2E fixtures; the fix was reviewed and the gate re-ran clean.

Final gates on `acbffad`: smoke **PASS** (package 3 128 / 3 115 / 0 / 13; web 845/845; CLI E2E 19/19; faults 7/7; server E2E PASS), `npm run check` PASS, browser **46 / 0 / 1** (335.3 s), helpers 20/20.

**A3 remains split by decision:** the serve API + web are now enforcing; CLI/TUI direct `run`/`chat`/`tui` stay unchanged until a later slice (the hard `--workspace` requirement and its 40-file test ripple). `sessions backup` landed the D2 snapshot path and program 4 closed the restore half; compression/remote remain out of scope.

## Program 4 (2026-12-01, fourth session)

Five feature/fix lanes plus one merged-tree test alignment, each in its own
worktree, independently reviewed and merged with `--no-ff`:

| Slice | Lane / tip | What landed |
|---|---|---|
| `sessions restore` | `feat-sessions-restore` @ `953d305` | `sessions restore --from <backup-dir> --sessions-dir <target> [--dry-run] [--json] [--force]`: validates `backup-manifest.json` (safe relative paths, regular files only, size + SHA-256), refuses symlink/reparse components **and** re-checks real-path containment before hashing/copying (the review's P0), ignores extra backup files, refuses a non-empty target without `--force` and a live target writer lock in every case, allows stale/malformed locks only with `--force`, stages same-volume and swaps atomically with rollback, preserves `.layout.json` + unknown top-level entries |
| Web terminal-projection gate | `fix-web-finalize-ledger` @ `c68cc74` | `shouldApplyTerminalProjections(acceptance)` in `web/src/sessionStatus.ts`; `finalizeRun` writes usage/`usage_by_role`/cost/`cost_by_role`/error only when the ledger recorded the reply as newest or newest-completed, and restores the pre-fetch cost slots on both skip paths (a rejected reply and an accepted-but-superseded one). The normal newest-failed/newest-completed paths are unchanged |
| Rewind polish | `fix-rewind-p2` @ `21a3784` | Token-bound `unreadable` outcomes now map through `verifiedRewindRefusal` to 422 `session file is unreadable; nothing was deleted` instead of the misleading 409 stale-preview copy; stale/missing stay 409, corrupt stays 422, every refusal writes nothing. `docs/cli-reference.md` documents the additive `expected_revision` token and the real status split; the web rewind dialog closes on a session switch/delete and only reloads a still-selected session on `rewound` |
| TUI repeat-task turn | `fix-tui-repeat-task` @ `0c27e7f` | An attachment-bearing repeat submission now always appends a fresh task `user`/`message` envelope (the previous `hasMessage(task)` guard plus `dedupeInitialTask` silently reused the first task envelope); identical skill/file attachment blocks stay deduped and `dedupeInitialTask: true` still prevents a double append. Regression in `tests/tuiintegration.test.ts` |
| `doctor` writer lock | `feat-doctor-writer-lock` @ `e88fa59` | Read-only `writer-lock` check (after `sessions-dir`): absent = pass; live = warn naming owner/pid/created; stale = warn with host-qualified removal guidance (a sessions dir shared across machines must be verified on the owning host first); malformed/unknown-shape/unknown-liveness = warn with no removal advice; injectable liveness seam. Docs: `docs/troubleshooting.md`, `docs/cli-reference.md` |
| Wide-help alignment | `fix-clistyle-summary` @ `e69138a` | The merged-tree smoke caught the `clistyle` assertion still expecting the old `sessions` summary; the restore command's longer summary now fits the wide-help row at 200 columns, and the test pins that width. Test-only |

Review outcomes: the web gate was **NOT ACCEPT** on round 1 (P1: the
pre-fetch cost clear still wiped a newer completion's cost on the
accepted-but-superseded path) → fixed in `c68cc74` and re-accepted; restore was
**NOT ACCEPT** on round 1 (P0: a symlinked/junction directory inside the backup
root let a crafted manifest read outside the backup) → fixed in `953d305`
(component-wise `lstat` refusal + realpath containment, regression with a
junction) and re-accepted; `doctor` was **NOT ACCEPT** on round 1 (P1: stale
guidance was unsafe for a sessions dir shared across hosts) → fixed in
`e88fa59` and re-accepted. Rewind and TUI were **ACCEPT** on the first round.

Final gates on `59a3fe5`: smoke **PASS** (package 3 155 / 3 142 / 0 / 13; web
847/847; CLI E2E 19/19; faults 7/7; server E2E PASS; selftest/build/typecheck
PASS), root `npm run check` **PASS** (112 dist files), browser **46 / 0 / 1**
(328.2 s), helpers 20/20.

## Program 5 (2026-12-01, fifth session)

Seven lanes in parallel worktrees, each independently reviewed and merged with
`--no-ff` (plus a work-mode fixup merge):

| Slice | Lane / tip | What landed |
|---|---|---|
| `doctor` store integrity | `feat-doctor-integrity` @ `7570f0f` | Read-only `sessions-integrity` check (after `sessions-dir`): bounded scan (500 files / 4 MiB per file / 16 MiB total) of both layouts, classifying `ok` / `torn-trailing` / `interior-corrupt` / `unreadable`, detecting interrupted backup/restore staging leftovers; `pass` when clean, `warn` otherwise (never fail), counts + ≤3 examples, additive JSON; docs + troubleshooting |
| Web projection completion | `fix-web-projection-complete` @ `2b0e9f9` | `refreshUsageForSession` and `syncRunOutcome` now gate usage/cost/splits/error/retry writes on `shouldApplyTerminalProjections`, leaving a newer projection untouched on rejected or accepted-but-superseded replies; the live `run_end` SSE path stays intentionally authoritative |
| Work-mode honesty | `fix-work-mode-honesty` @ `7ef8754` | Explicit `work` mode with no bound workspace emits exactly one stable `WORK_MODE_NO_WORKSPACE_WARNING` through `result.warnings`, the thrown-failure path (`runFailureWarnings`), runtime failed record/`run_end`, server rebuild and the CLI stderr; no behavior fallback, auto/consult/workspace paths untouched; work-mode golden fixtures regenerated (only `warnings` changed) |
| TUI mouse wheel | `feat-tui-mouse-wheel` @ `7f09dbe` | Opt-in `tui --mouse` / `TWO_BROTHERS_TUI_MOUSE=1` (default off): SGR `?1000h`+`?1006h` tracking, wheel up/down scrolls 3 rows through the existing transcript model, ignored over modals/pickers/approvals, mixed-chunk parser preserves non-mouse bytes, `?1006l`+`?1000l` restored exactly once on every exit path incl. suspend/resume |
| `GET /api/health` | `feat-api-health` @ `c209651` | Additive read-only liveness probe: `ok`, `name`, package version, `started_at`, `uptime_s`, `runs {active, queued}` (active = running+waiting), `writer_lock {status, owner?}`; no session reads, no lock acquisition, no paths/secrets; non-GET 405; docs |
| Compressed backups | `feat-backup-compress` @ `425eb4c` | `sessions backup --compress` writes gzip `format_version: 2` entries (`encoding`, uncompressed `bytes`/`sha256`, `stored_bytes`/`stored_sha256`, `<path>.gz`); restore accepts v1 unchanged and v2 with bounded decompression (manifest bytes + 512 MiB cap) and uncompressed-hash verification; plain v1 output stays byte-identical (including JSON) |
| Backup/restore E2E + docs | `fix-backup-e2e-docs` @ `033f4cb` | Hermetic CLI E2E scenario `sessions-backup-restore` (backup → restore byte-identical, dry-run no-write, non-empty target refused; 20 scenarios total) and a `quickstart.md` “Back up and restore the session store” section limited to checks that exist on the tree |

Review outcomes: work-mode was **NOT ACCEPT** twice (first: warning lost on
thrown failures; then the full merged-tree smoke caught the `main()`
catch-and-return contract change plus modebytes/compactionv2 expectation
ripple) → fixed, goldens regenerated with the sanctioned script, full suite
green; mouse was **NOT ACCEPT** once (mixed mouse+text chunks dropped typed
bytes) → fixed with regression tests and re-accepted; compress was **NOT
ACCEPT** once (plain `--json` gained `compressed:false`) → fixed to additive-only
and re-accepted. Integrity, health, projection completion and the backup E2E
were accepted on the first round.

Final gates on `bfbbd63`: smoke **PASS** (package 3 201 / 3 188 / 0 / 13; web
850/850; CLI E2E 20/20; faults 7/7; server E2E PASS; selftest/build/typecheck
PASS), root `npm run check` **PASS** (112 dist files), browser **46 / 0 / 1**
(327.2 s), helpers 20/20.

**Decisions recorded:** C4 mouse-wheel is now an **opt-in** feature (default
off) rather than deferred — the enter/leave restoration proof is in
`tests/tuimouse.test.ts`; backup compression shipped (compression is no longer
“out of scope”, remote upload/scheduling still are); A3b stays deferred (the
work-mode warning is the additive honesty slice, not the hard break); D1
worktree cleanup still open (111 registered, nothing removed).

## Program 6 (2026-12-01, sixth session)

Five lanes in parallel worktrees, each independently reviewed and merged with
`--no-ff` (plus two merged-tree fixes: the wide-help alignment and the
delete-scenario click path):

| Slice | Lane / tip | What landed |
|---|---|---|
| `doctor` storage footprint | `feat-doctor-storage` @ `4fa9b85` | Read-only `storage` check (after `sessions-integrity`/before `writer-lock`): session count/bytes split by layout via `SessionLayout.list()` + stat (no content reads), bounded `spill`/`undo`/`subagents`/`runtime` bytes (2000 entries, depth 8, 512 MiB scan; symlinks never followed, skips counted); missing subdirs 0, missing sessions dir skip, partial scan warn; docs + troubleshooting |
| Served-app headers + prepaint | `feat-static-headers` @ `56dbb27` | Static responses get `nosniff`, `no-referrer`, `X-Frame-Options: DENY`, `COOP: same-origin`; HTML gets `no-cache` + strict CSP (inline styles allowed for naive-ui, no inline/eval scripts) because the pre-paint theme/density script is now `web/public/prepaint.js`; Vite-hashed `/assets/*` get `immutable`, non-hashed get `no-cache`; API/SSE untouched; HEAD parity; docs |
| Web delete/recreate isolation | `fix-web-delete-recreate` @ `e11f5fe` | Same-second cutoff fix (`createdSec <= cutoff.createdFloorSec`) so a dead-incarnation record cannot resurrect after recreate; unit coverage for expired-read teardown, cross-tab delete and the cutoff; hermetic browser `session-delete-recreate` scenario (delete → clean shell → fresh session → complete a run); registry/docs counts updated without falsifying past evidence |
| `sessions import` | `feat-sessions-import` @ `7621a87` | Export-object or raw-JSONL import with strict envelope validation (positive integer `seq`, protocol roles/kinds, object payload, bounded strings, prototype-pollution keys refused), dense `1..N` renumbering, atomic write, name rules, `--force`, live-lock refusal, layout honored, observation-only `--dry-run` (new read-only `SessionLayout.plan()`), JSON/exit codes |
| `sessions repair` | `feat-sessions-repair` @ `e1801f9` | Explicit repair for exactly a torn trailing JSONL record: both layouts, atomic truncate to the last complete good line, store writer lock acquired around read-classify-write plus file-identity recheck before rename, refuses interior/multiple/no-good-line/ambiguity/read errors/concurrent write, never renumbers seq or touches sidecars; `--dry-run`/`--json` |
| Wide-help alignment | `fix-clistyle-summary2` @ `d4f0cdd` | The merged-tree smoke caught the `clistyle` assertion still expecting the pre-import/repair `sessions` summary; test-only alignment |
| Delete-scenario click fix | `fix-delete-e2e-click` @ `d40eac1` | The first full browser run showed the new scenario's pointer click on the row-menu trigger being intercepted by the session row; the scenario now opens the menu through the documented keyboard path (focus + ArrowDown), matching the other delete scenarios |

Review outcomes: headers was **NOT ACCEPT** on round 1 (P1: CSP blocked the
app's real inline pre-paint script; P1: "hashed asset immutable" was applied to
any `/assets/*`) → fixed in `56dbb27`; import **NOT ACCEPT** round 1 (P1: dry-run
materialized dirs; P2: non-positive `seq`, prototype-pollution keys) → fixed in
`7621a87`; repair **NOT ACCEPT** round 1 (P1: a no-good-line file was wiped to
empty; P1: advisory lock TOCTOU) → fixed in `e1801f9`; delete **NOT ACCEPT**
round 1 (P1: docs/testing historical run evidence falsified) → fixed in
`e11f5fe`. Storage was accepted on the first round. The first merged-tree smoke
failed only the wide-help assertion (fixed in `cc1d46c`); the first full browser
run failed only the new delete scenario's pointer click on the row-menu trigger
(fixed by the documented keyboard path in `603c9d0`), and the re-run was
**47 PASS / 0 FAIL / 1 opt-in skip**.

Final gates on `603c9d0`: smoke **PASS** (package 3 240 / 3 227 / 0 / 13; web
853/853; CLI E2E 20/20; faults 7/7; server E2E PASS; selftest/build/typecheck
PASS), root `npm run check` **PASS** (114 dist files), browser **47 / 0 / 1**
(348.2 s), helpers 20/20.

**Decisions recorded:** served-app security headers + strict CSP are now the
default (the pre-paint script is an external same-origin file); session-store
tooling now covers backup (plain/compressed), restore, integrity, storage,
import and torn-trailing repair; browser coverage grew to 47 hermetic results
(+ the opt-in `real` skip); A3b remains deferred and D1 worktree cleanup remains
open (117 registered, nothing removed).

## What is on `main` now

The 77-commit `dev-reviewed` base (budget enforcement, executable work
acceptance, cooperation benchmark v2 + real runner, tool-mutation
authorization, credential-origin binding, shared-context/tool trust
boundaries, helper-subagent context preflight, settings-schema versioning,
session directory layout/migration, spill retention/tools, models.dev
catalog/browser status, provider model picker, workspace start gate + PATCH
binder, dropped-steering notice, revision-bound rewind, the shared browser-E2E
race fix) sits on top of the previously landed 0.0.2-era work. **265 commits
since `v0.0.2`.** Details per commit are in `packages/harness/CHANGELOG.md`
and the git log.

## Recorded residuals (not fixed)

1. **Live `run_end` writes stay ungated by design.** `finalizeRun`,
   `refreshUsageForSession` and `syncRunOutcome` now gate record-derived
   projections (programs 4–5); the live `run_end` SSE handler remains the
   authoritative live source and writes usage/split directly. Recorded as an
   intentional trust boundary, not an open defect.
2. **Rewind P2 leftovers:** only the E2E allowlist width and shape nits
   remain; the `unreadable`→422 mapping, the API doc and the dialog lifecycle
   shipped in program 4.
3. **Model-facing prompt strings still say "read-only"** for the offered tools
   (`src/harness.ts` constants); prompt-byte changes need the
   `tests/modebytes` goldens regenerated → separate lane. Code comments also
   still say read-only in places.
4. **The senior-review grounding note says "workspace checks"** although the
   evidence can also come from role-scoped MCP/plugin tools — narrow wording,
   not a safety claim.

## Operational lessons (still current)

1. **Node-22 unref'd deadline timers** — a deadline timer that must settle a
   hanging promise must stay ref'd; only the WSL Node-22 merged-tree gate
   discriminates this (Windows Node 24 stays green).
2. **Lane and worktree cleanup discipline** — never point a recursive cleanup
   at the main checkout or a worktree parent; never junction `node_modules`
   into a lane worktree. Enumerate reparse points and remove each junction
   with `cmd /c rmdir <path>` before any worktree removal (two NTFS-junction
   incidents, 2026-11-14 and 2026-11-25).
3. **CHANGELOG `[Unreleased]` adjacency** — pre-check with
   `git merge-tree --write-tree --name-only`, integrate with
   `git merge-file --union` on index stages, verify byte runs in the merged
   file.
4. **The merged-tree gate catches cross-lane defects** — per-lane acceptance
   is necessary but not sufficient; keep the full merged-tree matrix before
   pushing.
5. **`web/` is NOT an npm workspace** — a fresh worktree needs `npm install`
   in `web/` for smoke's `vue-tsc`.
6. **Web-build TEMP workaround** — Vite/esbuild needs `TEMP`/`TMP` inside the
   checkout (`.tmp/build-temp`) on this machine.
7. **CI failure artifacts need auth** to download — owner-approved read-only
   stored-credential use (`git credential fill`, `GCM_INTERACTIVE=Never` /
   `GIT_TERMINAL_PROMPT=0`, token never printed or persisted).
8. **npm hoisting**: install at root. **WSL bash lacks nvm PATH** — prepend;
   `bash -lc` mangles quotes, use an LF script via `wsl -- bash /mnt/c/...`.
9. **A "failed before it finished" subagent notice can be premature** —
   verify git/CI state before replacing a lane.
10. **Free subagent routes are unevenly reliable** — pass `provider` and
    `model` together; re-launch a dead lane on a proven route instead of
    debugging the model. `iceman-contributor-free` and `hy4-flash` completed
    their lanes this session; `deepseek-v4.1-flash` remains the steady
    fallback.
11. **Commit lane work before gating** — uncommitted WIP in a worktree is the
    first risk, not the tests.

## Known loss (2026-11-25; store since re-created)

A housekeeping lane most likely followed an NTFS `node_modules` junction and
deleted 294 tracked files from the main checkout plus the gitignored
`packages/harness/sessions` store. Tracked files were restored from `HEAD`;
the **pre-incident session store and its sealed `settings.json` are gone**.
The store was re-created by the 2026-11-26 live validation and holds two
2026-11-26 sessions, `workspaces.json`, and a current `settings.json` with one
encrypted provider key plus the local `lmstudio` provider/roles.

## Unmerged worktrees awaiting the owner's decision (do not remove)

**Program 6 lane worktrees (this checkpoint — merged; safe to remove in a
junction-guarded hygiene pass, but not removed here):**

| Worktree | Branch / commit |
|---|---|
| `.tmp/wt-doctor-storage` | `feat-doctor-storage` @ `4fa9b85` (merged as `41cd3fd`) |
| `.tmp/wt-static-headers` | `feat-static-headers` @ `56dbb27` (merged as `2f4c098`) |
| `.tmp/wt-web-delete-recreate` | `fix-web-delete-recreate` @ `e11f5fe` (merged as `fa49783`) |
| `.tmp/wt-sessions-import` | `feat-sessions-import` @ `7621a87` (merged as `10c7763`) |
| `.tmp/wt-sessions-repair` | `feat-sessions-repair` @ `e1801f9` (merged as `31e91c4`) |
| `.tmp/wt-clistyle-summary2` | `fix-clistyle-summary2` @ `d4f0cdd` (merged as `cc1d46c`) |
| `.tmp/wt-delete-e2e-fix` | `fix-delete-e2e-click` @ `d40eac1` (merged as `603c9d0`) |

**Earlier lane worktrees (also merged; same cleanup decision):** the seven
program-5 worktrees (`feat-doctor-integrity` `7570f0f`,
`fix-web-projection-complete` `2b0e9f9`, `fix-work-mode-honesty` `7ef8754`,
`feat-tui-mouse-wheel` `7f09dbe`, `feat-api-health` `c209651`,
`feat-backup-compress` `425eb4c`, `fix-backup-e2e-docs` `033f4cb`), the six
program-4 worktrees (`feat-sessions-restore` `953d305`,
`fix-web-finalize-ledger` `c68cc74`, `fix-rewind-p2` `21a3784`,
`fix-tui-repeat-task` `0c27e7f`, `feat-doctor-writer-lock` `e88fa59`,
`fix-clistyle-summary` `e69138a`), the four program-3 worktrees
(`feat-workspace-required` `0223a39`, `feat-keybindings-v2` `001fe01`,
`feat-sessions-backup` `16e750d`, `fix-e2e-workspace` `77a9bec`), the 11
improvement-program worktrees, and the 2026-12-01 integration worktrees
(`fix-api-browser-regressions` `0bb773e`, `fix-web-rewind-preview-revision`
`e484165`, `feat-web-steering-drop-notice` `1f0ff39`).

**Earlier decision worktrees (content-audited 2026-12-01 — no unique work):**

| Worktree | Branch / commit | Audit |
|---|---|---|
| `.tmp/worktrees/release-doc-count` | `docs-release-e2e-count` @ `8dfcab5` | incorporated (release record evolved) |
| `.tmp/worktrees/stream-follow-touch` | `fix-stream-follow-touch-test` @ `638f8a4` | incorporated (scenario evolved) |
| `.tmp/worktrees/stream-scroll-test` | `test-stream-scroll` @ `ec6c998` | incorporated (scenario evolved) |
| `.tmp/worktrees/user-message-nav-acceptance` | detached @ `9a96b9d` | incorporated via `a850b54` |
| `C:/code/tb-lane-touch` | `test-stream-scroll-touch` @ `dbf0c2f` | incorporated (scenario evolved) |

The **9 superseded WIP worktrees** at `main` (budget / benchmark / acceptance
drafts) and the **`docs-dev-reviewed-status`** branch were also audited and
contain no unique work; per-worktree notes remain in
`.tmp/review/fleet-inventory-2026-11-30.md`. The unrelated orphan branch
`dev` (`715275f`) has no merge base with `main` and is obsolete. `git worktree
list` reports **118** worktrees. opencode-owned worktrees and
`Temp/tb-review-tip` are never touched.

**Before any removal:** enumerate reparse points and delete each junction with
`cmd /c rmdir <path>` (non-recursive) — never let a recursive delete traverse
one.

## Next moves

The safe autonomous queue is exhausted again; everything below is owner-gated:

1. **Release decisions (A1–A2)** — the next version (`0.1.0` recommended:
   **265 commits** since `v0.0.2`) and go-ahead; prep is not started. The
   manual GitHub Release page for `v0.0.2` is still unverified.
2. **A3b — the deferred CLI/TUI hard requirement.** The serve API and web now
   enforce a workspace, and explicit `work` mode without one now warns
   honestly; direct CLI/TUI `run`/`chat`/`tui` still allow a tool-less start.
   The remaining slice would require `--workspace`
   (`TWO_BROTHERS_WORKSPACE`) with a documented contract break and the ~40-file
   test ripple. B11 stays absent, C2 keeps the advisory lock contract, C4 is
   now shipped as opt-in `--mouse`.
3. **Remaining keybinding surfaces** — the v2 transcript slice is shipped;
   the full per-surface co-live model (composer/typing/structural keys, modal
   surfaces) is still a design epic.
4. **Housekeeping (D1–D2)** — **118** registered worktrees: the six program-6
   lane worktrees, the seven program-5 lane worktrees, the six program-4 lane
   worktrees, the four program-3 lane worktrees, the 11 improvement-program
   lane worktrees, the earlier 3 lane worktrees, the audited decision
   worktrees, the 9 superseded WIP worktrees and the orphan `dev` branch
   (merge/abandon/remove; nothing was removed this session). `sessions backup`
   (plain or `--compress`) + `sessions restore` cover the snapshot/restore
   path, `sessions import`/`sessions repair` cover single-session recovery, and
   `doctor` reports integrity/storage/lock state; remote upload and an
   automatic backup policy remain open. Removal is evidence-backed but
   owner-gated; enumerate reparse points first.
5. **Design shelf (owner-gated):**
   `.tmp/web-wiring-consolidation-design.md`,
   `.tmp/keybinding-surfaces-design.md`, `.tmp/test-audit-report.md`,
   `.tmp/backlog-triage.md`.
6. **OAuth — deferred by the owner; do not propose.** `.tmp/oauth-design.md`
   stays reference only.

## Handoff checklist

- [ ] Read `AGENTS.md`, `docs/backlog.md`, this file, and `todo.md`.
- [ ] Confirm `git status` is clean and `git log -1` matches the pushed
      `main` (the code checkpoint is `603c9d0`; this docs/changelog refresh is
      the commit on top).
- [ ] Confirm the program-6 lane branches still exist
      (`feat-doctor-storage` `4fa9b85`, `feat-static-headers` `56dbb27`,
      `fix-web-delete-recreate` `e11f5fe`, `feat-sessions-import` `7621a87`,
      `feat-sessions-repair` `e1801f9`, `fix-clistyle-summary2` `d4f0cdd`,
      `fix-delete-e2e-click` `d40eac1`) plus the program-3/4/5 and earlier
      2026-12-01 lanes, until the owner decides the D1 cleanup.
- [ ] Check the CI run for the pushed `main`; report PASS/FAIL counts.
- [ ] The live `:8600` serve is **not** running and
      `packages/harness/sessions/.writer.json` is a stale lock (pid 85188,
      dead) — `two-brothers doctor` reports `writer-lock: warn`,
      `sessions-integrity` reports store health and `storage` the footprint;
      clear or deliberately own the lock before restarting (never remove a
      live lock).
- [ ] Confirm the re-created provider key and role settings are the intended
      ones — the 2026-11-25 loss destroyed the original sealed store.
- [ ] Keep `research/`, sessions, credentials and logs out of git.
- [ ] No publish/tag/version bump without explicit owner permission.
