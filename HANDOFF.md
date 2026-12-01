# Two Brothers — handoff

Local working handoff, tracked as the checkpoint record (owner decision
2026-11-14). The frozen historical snapshot is `docs/history/handoff.md`; this
file is the current state for the next session. The previous refresh
(2026-12-01) is superseded — its detail stays in git history; release
mechanics and evidence live in `docs/release.md`.

Last updated: **2026-12-02** (program 7, night shift). **Checkpoint:
`0762dcb`** — program 7 is merged into `main` (six wave-1 lanes, six wave-2
lanes, one follow-up fix lane, two merged-tree fixes and one browser-flake
fix); the docs/changelog refresh is `2ace935` below the final fix and `main` is
pushed. **No tag, publish or version bump.**

Evidence: `.tmp/smoke-program7b.log` (first merged-tree smoke, caught the
stale pin assertions and the unused sidebar helper), `.tmp/smoke-program7c.log`
(final merged-tree smoke), `.tmp/browser-e2e-program7.log`,
`.tmp/audit-p7/report.md` (independent integration audit), and `git log` on
`main`. Machine: Windows, Node v24.13.0, system Edge headless.

## Current state

| Item | Value |
|---|---|
| Branch / HEAD | `main` = `origin/main` = **`0762dcb`** + this docs refresh. Program 7 merged twelve feature/docs lanes, a follow-up fix lane, two merged-tree fixes and the steering-notice flake fix; `main` is pushed. **304 commits since `v0.0.2`** |
| Published | **STILL 0.0.2 on `latest` and `next`**; tags only `v0.0.1` / `v0.0.2` (`v0.0.2` at `354df89`). **No tag, publish or version bump this session.** The GitHub Release *page* for `v0.0.2` remains the one owner-manual step (no `gh` CLI) |
| This session | Program 7 ("operate, observe, resume"): structured `serve --log-file` JSONL with startup rotation, read-only `runs list|show` (bounded sidecar scan, markdown report, atomic `--out`), in-memory metrics at `GET /api/metrics` plus a read-only web Telemetry card, session pinning (meta flag, API, CLI, web pin/Unpin + pinned-first sorting), a `support` diagnostics bundle with a curated privacy whitelist, an always-visible web sidebar session filter, and a docs/operations hub. Audit/rehearsal-driven fixes: support writer-lock `state`, `server_stop` graceful-only docs, pin rollback reconciliation, extreme-timestamp guards, and a deterministic steering-drop gate that removed the one browser-matrix flake. **Nothing removed, no branch deleted.** |
| CI | The push triggered the GitHub workflow for the new `main`; results were **not observed** in this session (no `gh` CLI). The last observed green runs remain [45813789753](https://github.com/nik1138/two-brothers-harness/actions/runs/45813789753) at `6ba53ed` and [45821219237](https://github.com/nik1138/two-brothers-harness/actions/runs/45821219237) at `2347d7c` |
| Merged-tree package gate | Smoke **PASS** (`0762dcb`): package **3 295 tests / 3 282 pass / 0 fail / 13 skipped**; typecheck PASS; build PASS; dist selftest PASS; hermetic CLI E2E **20/20**; real-socket faults **7/7**; hermetic server E2E **PASS** (live suites skipped — no endpoint); reference selftest PASS; web **877 / 877 pass / 0 fail**; web build PASS. Root `npm run check` **PASS** (117 dist files); release rehearsal **PASS 7/7** (build + dependency gate, smoke, tarball install, publint/attw `pack:check`, browser E2E, clean final tree; 720.3 s) |
| Browser E2E | **47 PASS / 0 FAIL / 1 expected opt-in SKIP (`real`)** in **345.8 s** on `2f81c0a` and **348.3 s** in the final rehearsal on `0762dcb`; no Node backend/fixture leftovers |
| Packaging | No dependency/version edit. 0.0.2 figures still stand: **428 files / 1.66 MB packed / 6.77 MB unpacked**; the release rehearsal below re-packs locally |
| Live serve | **Not running** — no listener on `:8600`. `packages/harness/sessions/.writer.json` is still a **stale lock** (`owner: serve`, `pid 85188`, dead). `doctor` reports `writer-lock: warn` (host-qualified stale guidance), `sessions-integrity` and `storage` report store health, and `support` now adds an additive `state: "stale"` to its writer-lock section |
| Provider settings | Unchanged since 2026-11-26: one encrypted provider key plus the local `lmstudio` provider and role settings in `packages/harness/sessions/settings.json`; the owner should still confirm the re-created key/roles are intended |
| Worktrees | **130** registered; **nothing removed** this session. The 13 program-7 lane worktrees plus the earlier program-3/4/5/6, improvement, audited and superseded worktrees remain cleanup candidates (D1) |

## Program 7 (2026-12-02, night shift)

### Wave 1 — six parallel lanes (merged first)

| Branch / tip | Merge | What landed |
|---|---|---|
| `feat-web-session-filter` @ `84d8498` | `570fc92` | Always-visible sidebar filter (title/workspace/stem, `N of M`, Escape/clear with focus restore, `No sessions match`); e2e script and `docs/keyboard.md` aligned with the removed search toggle |
| `feat-session-pin` @ `c1da292` | `1390b70` | Additive per-session `pinned` in `meta.json`; `GET /api/sessions[/{name}]` expose it (order unchanged, mtime desc); `PATCH` accepts `{pinned}` alone or combined; CLI `sessions pin|unpin`, list marker and JSON field |
| `feat-api-metrics` @ `7b44390` | `ab6c5d3` | `MetricsRegistry` (fixed keys, injectable clock, monotonic counters) wired to run/tool/approval/token/SSE observations; `GET /api/metrics` with `no-store`, no PII, no lock; SSE gauge idempotent on close/error/finish |
| `feat-support-bundle` @ `fe5ba0c` | `141eec6` | `support [--sessions-dir] [--out] [--json] [--force]`: read-only curated diagnostics (local doctor only, storage summary, settings whitelist, env names only), atomic write with exclusive default-name reservation, never creates the store or acquires the lock |
| `feat-runs-cli` @ `3a8ca49` | `5ec5649` | Read-only `runs list|show`: both layouts, streamed JSONL parse, torn/malformed tolerance, newest-first, per-file 64 MiB / total 256 MiB budgets with honest `limited`/`skipped_files`, no writer lock |
| `feat-serve-log` @ `06c586f` | `3f92ec0` | Opt-in `serve --log-file` JSONL (`server_start`, `request`, `run`, `server_stop`, `log_error`), 4096-char cap, query/userinfo stripped, no headers/task text/secrets, fail-soft writes, startup path validation |

Merged-tree fixes: `cbab83a` removed an unused sidebar helper that failed
`vue-tsc -b`; `1cb6bf0` aligned two stale package tests (`sessions --json`
key list, PATCH validation message) with the merged pin contract.

### Wave 2 — follow-on lanes

| Branch / tip | Merge | What landed |
|---|---|---|
| `docs-operations` @ `c4dc023` | `5020145` | New `docs/operations.md` operator hub (diagnose, inspect runs, support bundle, session hygiene, routine checklist), linked from the docs index and quickstart; anchor fix after review |
| `feat-serve-log-rotate` @ `7b7f8de` | `d725d17` | Startup rotation of `--log-file` at 10 MiB to `<path>.1` (Windows-safe replacement), fail-soft failure, no new flag, existing format/privacy unchanged |
| `feat-web-metrics` @ `ba9a286` | `48a4728` | Settings → Advanced Telemetry card: one fetch on Settings mount + manual Refresh (no polling), loading/error/404-unsupported/all-zero states, pure formatting model |
| `fix-support-lock-state` @ `d44804a` | `dd28c02` | `support` writer_lock gains additive `state: none|live|stale|unknown` via doctor-equivalent liveness; docs clarify `server_stop` is graceful-close only |
| `feat-web-pin` @ `4bfa31b` | `516c780` | Sidebar Pin/Unpin menu action and indicator, optimistic update with server-authoritative reconciliation on failure, stable pinned-first sort per workspace group and in filter results; pure sort/rollback helpers |
| `feat-runs-report` @ `8938b0f` | `2f81c0a` | `runs show --format text|json|markdown [--out --force]`: escaped self-contained Markdown report, honest truncated/limited notes, atomic output, strict format validation; extreme timestamps degrade to `-` |

### Reviews and audit

- Wave 1 independent reviews: server log (missing HEAD/SSE/concurrency/bytes
  coverage), runs (unbounded whole-file reads), metrics (SSE gauge only on
  close), pin (additive-claim wording), support (default-name overwrite race),
  filter (stale search hooks in the browser matrix) — all fixed and
  re-accepted. Metrics/pin/support/filter were accepted after one round;
  server log and runs after the bounds/edge-test round.
- Wave 2 reviews: metrics card and log rotation **ACCEPT**; docs needed one
  anchor fix; support lock state **ACCEPT**; web pin **ACCEPT** with a P2
  rollback race (fixed in `4bfa31b`); runs report **NOT ACCEPT** (shared
  `FLAGS.format` help regression + extreme-timestamp `RangeError`) — fixed in
  `8938b0f` and re-run against `sessionscommands`/`clidocs`.
- Independent integration audit (`.tmp/audit-p7/report.md`) exercised a real
  `serve` process: all wave-1 claims PASS; it found the support lock-state
  clarity gap and the `server_stop` hard-kill wording, both fixed.

### Gates on the merged tree

- Smoke **PASS** (`0762dcb`, rehearsal log `.tmp/release-rehearsal-program7b.log`):
  package **3 295 tests / 3 282 pass / 0 fail / 13 skipped**; web **877/877**;
  CLI E2E **20/20**; faults **7/7**; server E2E PASS; reference selftest PASS;
  typecheck/build/selftest/web build PASS.
- Browser E2E **47 PASS / 0 FAIL / 1 expected opt-in SKIP (`real`)** in
  **345.8 s** (`.tmp/browser-e2e-program7.log`) and **348.3 s** in the final
  rehearsal. The first rehearsal on `2f81c0a` failed once on
  `cooperation-surfaces` under load; the deterministic gate in `0762dcb`
  removes that race (3/3 isolated runs plus the final matrix green).
- **Release rehearsal PASS 7/7** (720.3 s, no publish): clean tree, build +
  root `npm run check` (117 dist files), smoke, tarball install smoke,
  `publint`/`attw` `pack:check`, browser E2E, clean final tree.
  `.tmp/release-rehearsal-program7.log` is the first run (browser flake);
  `.tmp/release-rehearsal-program7b.log` is the green run.

## Decisions recorded 2026-12-02

- **Session pinning is per-session metadata**, not a settings list: the server
  list order stays mtime-descending and the web client applies pinned-first
  sorting. `pinned` defaults false and is additive for tolerant clients.
- **Run history is a bounded read-only projection** over runtime sidecars; the
  CLI never holds the writer lock, skips over-cap files with an explicit
  `limited` marker, and can render a shareable Markdown report.
- **Metrics are in-process and fixed-key** (no persistence, no labels, no task
  text); `GET /api/metrics` is additive beside `/api/health`, `no-store`, and
  never acquires the writer lock.
- **The serve log is opt-in** and bounded: one JSON line per event, query and
  userinfo stripped, no task/prompt/payload text; a 10 MiB startup rotation
  keeps it from growing without a new flag; `server_stop` is graceful-close
  only (a hard kill cannot write it).
- **The support bundle is a curated read-only whitelist**, never a settings
  dump: keys/tokens/passwords/encrypted blobs/session payloads/task text are
  excluded by construction, env values are never included, and the writer lock
  is reported with a liveness `state` but never acquired or removed.
- **The web sidebar filter is client-side and always visible when sessions
  exist**; it matches title/workspace/stem and does not add a shortcut or an
  API call. Pinning is the row-menu action; filtering and pinned-first sorting
  compose.
- **A3b (CLI/TUI hard `--workspace`) remains deferred** and release-timed; D1
  worktree cleanup remains open (130 registered); OAuth remains deferred. No
  tag/publish/version bump.

## Next steps (owner-gated unless noted)

- Release decisions A1–A2 (bump/notes/rehearsal → tag → publish → promote;
  GitHub Release page for `v0.0.2` is still manual).
- D1: decide the unmerged worktrees (enumerate reparse points first; never
  recursive-delete).
- Optional polish: browser scenarios dedicated to pin/telemetry; more TUI
  surfaces for run history; A3b only if the CLI/TUI contract break is
  accepted; keybinding per-surface epic.
