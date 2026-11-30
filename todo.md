# Two Brothers — working TODO (what is left)

Current improvement queue. Landed work is recorded in `HANDOFF.md`,
`docs/backlog.md`, `packages/harness/CHANGELOG.md`, and git history, not repeated
here. Each open item states the next action and the evidence required to close
it. Owner-gated items do not start without an explicit decision.

Last updated: **2026-11-29**. **Reviewed integration base: `e940c17`**.

## Current state

- `main` = `origin/main` = `6cfbdf1`; clean and untouched by this program.
- `integrate-reviewed-lanes` = `e940c17`; accepted engineering and web operator
  controls, not merged to `main`.
- Engineering safety/executability work is complete. Real-model marginal
  cooperation value remains unproven.
- Release state verified 2026-11-29: npm `latest` = `next` = **0.0.2**; the
  [`v0.0.2` GitHub Release page](https://github.com/nik1138/two-brothers-harness/releases/tag/v0.0.2)
  exists, is marked **Latest**, was published 18 November, and lists three
  assets. Local tags `v0.0.1` / `v0.0.2`; recheck before release work.
- No push, merge to `main`, tag, publish, or version bump is authorized by this
  TODO.

## P0 — release and evidence blockers

- [ ] **P0-1 — Prove marginal cooperation value on capable real models.**
  **Status:** the six-arm equal-budget blind runner and scorer are integrated,
  but recorded runs contain zero valid cooperative results. Only `lfm3-1.7b`
  was reachable on 2026-11-29; Ollama was down and no capable provider key was
  configured. **Owner:** supply a capable frontier senior plus a
  small/local/task-adapted junior and approve shared-context data exposure.
  **Engineering:** run repeated evaluations on the final tree, retaining
  manifests and identity-free aggregates for correctness, false acceptance,
  useful contribution, dissent, tokens/cost/latency, and negative/mixed
  outcomes. **Accept:** repeated valid cooperative gains, or an explicit owner
  decision to narrow distribution claims. Refs: `docs/distribution-readiness.md`,
  `packages/harness/src/coopbenchmark.ts`, `packages/harness/e2e/coop-real.ts`.

- [ ] **P0-2 — Choose the release tree/version and produce final-SHA evidence.**
  **Status:** core package/release evidence is at `1dd28f4`, web-control evidence
  at `f05a719`, and `e940c17` is their docs merge. `docs/testing.md` and
  `docs/release.md` still contain older baselines. **Owner:** choose merge/version
  (`0.1.0` if the accumulated changes warrant it, `0.0.3` if incremental, or
  hold on `next`) and authorize any release-side effects separately.
  **Engineering/acceptance:** record one exact-final-SHA matrix or an explicitly
  approved inheritance decision, then refresh the stale docs. **Accept:** clean
  tree; CI green on all three legs; rehearsal 7/7; package/web counts; CLI 19+19;
  faults 7/7; browser 46/0/1; tarball 7/7; WSL PASS; exact commands and counts.
  No tag/publish without fresh owner permission. Refs: `docs/release.md`,
  `docs/testing.md`, `docs/distribution-readiness.md`.

## P1 — product and operator gaps

- [ ] **P1-1 — Decide workspace enforcement outside web (A3).** Web refuses
  unbound starts, but CLI `run`/`chat`, TUI workspace selection, and `serve` can
  still run without a workspace. **Owner:** resume the deferred slice, remain
  web-only, or stop. If resumed, land it incrementally rather than reviving the
  whole 370 KB patch at once. **Accept:** CLI/TUI/serve reject unbound work
  before network I/O with actionable errors; non-work behavior stays compatible;
  server/CLI/TUI E2E covers the ripple. Local-only artifact in the original
  checkout: `C:\code\two-brothers-harness\.tmp\workspace-enforcement-wip.patch`.
  Refs: `packages/harness/src/cli.ts`,
  `packages/harness/src/server.ts`, `packages/harness/src/tui/app.ts`.

- [ ] **P1-2 — Add explicit saved-key clearance to the TUI `/provider` form.**
  The save layer supports `clear_api_key`, but the visible manual form only
  submits `apiKey`; blank therefore means unchanged. **Next:** add a confirmed
  clear action while preserving environment-pin refusals and replacement/clear
  mutual exclusion. **Accept:** fake-TTY cancel/confirm tests, encrypted-store
  removal, no key echo, and conflict regressions. Refs:
  `packages/harness/src/tui/providers.ts`, `packages/harness/src/tui/view/provider.ts`.

- [ ] **P1-3 — Stop sibling-model cost mispricing (B6).** Longest-prefix matching
  prices `gemini-2.5-flash-lite` as `gemini-2.5-flash`. **Owner:** add sourced
  rows and reject ambiguous `-lite`/`-mini`/`-nano` sibling matches, or
  deliberately return unknown. **Accept:** table-driven suffix and dated-model
  tests plus CLI/budget/API cost assertions. Refs: `packages/harness/src/cost.ts`,
  `packages/harness/tests/cost.test.ts`.

- [ ] **P1-4 — Make plugin-bundle selection authoritative or label bundles
  always-on (B5).** All discovered bundles load regardless of the web Enabled
  plugins selection, while bundles appear in that multiselect. **Owner:** choose
  authoritative selection or exclude bundles from the toggle. **Accept:**
  serve/CLI/TUI command-and-skill availability matches the chosen control, with
  persistence and UI tests. Refs: `packages/harness/src/plugins.ts`,
  `web/src/components/settings/PluginsSection.vue`.

- [ ] **P1-5 — Surface dropped steering in web (B9).** The backend emits
  `steering_dropped` and records the count, but web has no consumer. **Next:**
  show one bounded terminal/run-card notice that does not imply delivery.
  **Accept:** web unit and browser tests for cap-drop, replay, and no-drop
  cases. Refs: `packages/harness/src/harness.ts`, `packages/harness/src/runtime.ts`,
  `web/src/steering.ts`.

- [ ] **P1-6 — Decide TUI run-scoped undo parity.** `serve` captures workspace
  mutations for run-scoped undo; TUI workspace construction does not, so TUI
  runs cannot use the same undo surface. **Next:** share the capture seam and add
  a TUI surface, or explicitly document intentional absence. **Accept:** TUI
  preview/apply/discard tests, shell exclusion, restart resilience, and
  changed-since-run refusal. Refs: `docs/backlog.md`,
  `packages/harness/src/server.ts`, `packages/harness/src/tui/app.ts`.

- [ ] **P1-7 — Expose degraded-compaction truncation to the operator (B8).**
  Truncation markers enter the summarizer request, but `compactContext` returns
  only a boolean and does not notify the operator. **Owner:** choose a
  `result.warnings` line, a summary notice, or deliberate silence. **Accept:**
  oversized-entry/source/summary tests assert the chosen behavior and no false
  warning. Refs: `packages/harness/src/compaction.ts`.

- [ ] **P1-8 — Decide CLI writer-lock hardening (C2).** `run`/`chat` deliberately
  bypass the store lock, so concurrent CLI writes can race `serve`/TUI.
  **Owner:** keep the documented current contract or refuse CLI writes while a
  live writer owns the store. **Accept:** concurrent-writer, stale-lock,
  no-partial-write, migration, and CLI E2E tests; update
  `docs/session-storage.md` with the decision. Refs: `packages/harness/src/cli.ts`,
  `docs/session-storage.md`.

- [ ] **P1-9 — Preserve binary/non-UTF-8 `@file` provenance (B10).** Workspace
  reads expose `binary`, but mention injection drops it; TUI decoding can turn
  non-UTF-8 bytes into replacement characters. **Owner:** add `binary="true"` or
  refuse non-UTF-8 mentions consistently. **Accept:** server and TUI fixtures for
  NUL, UTF-16, Latin-1/cp1251, truncation, and no replacement-text injection.
  Refs: `packages/harness/src/workspace.ts`, `packages/harness/src/mentions.ts`,
  `packages/harness/src/tui/app.ts`.

- [ ] **P1-10 — Confirm live settings and adopt a session backup policy (D2).**
  The gitignored store was lost twice; re-created provider/role settings remain
  unconfirmed. **Owner/operator:** verify settings through masked UI/doctor;
  choose external periodic backup, export, or disposable-store policy; perform a
  restore drill. **Accept:** documented location/schedule, successful restored
  session/settings/undo data, and no secret exposure. Refs: `AGENTS.md`,
  `docs/session-storage.md`.

- [ ] **P1-11 — Design multiple clarification/revision rounds within one run.**
  `--max-rounds` limits revise cycles, but the senior cannot ask several
  questions in a row or clarify details without starting a new cycle.
  **Owner:** decide whether this limitation is acceptable or commission a
  bounded dialogue design. **Accept:** state-machine tests for multi-question
  clarification, revision-budget exhaustion, whole-run budget accounting, and
  termination; no unbounded Senior/Junior loop. Refs: `docs/design-review.md`,
  `packages/harness/src/harness.ts`.

- [ ] **P1-12 — Bind web rewind confirmation to a session revision.** The web
  preview is client-side and sends only `{turns}`; backend CAS protects the
  request read/rewrite window but cannot detect a change between preview and
  confirmation. **Next:** design a revision/signature token or refreshed preview
  before destructive confirmation. **Accept:** stale-preview refusal with no
  rewrite, an actionable refresh prompt, and API/browser tests for concurrent
  session changes. Refs: `web/src/sessionRewind.ts`, `web/src/api.ts`,
  `packages/harness/src/server.ts`.

## P2 — hardening, refactors, and quality shelf

These items need a reproduced symptom, measured bottleneck, or explicit owner
priority. No architectural refactor is currently justified.

- [ ] **P2-1 — Design provider/model fallback for 429/5xx.** Retries stay on the
  same provider; no fallback exists. **Next:** design ordered fallback endpoints
  and models with budget/usage attribution. **Accept:** scripted fallback,
  exhaustion, cancellation, retry-amplification, and cost tests. Refs:
  `docs/design-review.md`, `packages/harness/src/provider.ts`.

- [ ] **P2-2 — Complete failure usage and cache residuals.** Thrown failures
  carry merged usage but not the per-role split; inter-turn cache-miss/eviction
  deltas are absent. **Next:** attach split usage to failures; add cache deltas
  only with a concrete consumer. **Accept:** failed-run CLI/API tests and
  deterministic cache-delta fixtures. Refs: `docs/backlog.md`,
  `packages/harness/src/harness.ts`.

- [ ] **P2-3 — Prioritize interaction polish (C1/C3/C4).** Open ideas: TUI
  Home/End transcript jumps, mouse-wheel scrolling, a per-surface key-conflict
  model beyond three global chords, toast-stack overflow, and true variable-height
  web transcript virtualization. **Owner:** choose a navigation/UX design before
  implementation. **Accept:** conflict tests, 40/60/80-column frames,
  wheel/touch browser proofs, toast-viewport tests, and virtualization benchmarks.
  Refs: `docs/backlog.md`, `packages/harness/src/tui/keymap.ts`,
  `packages/harness/src/tui/terminal.ts`, `web/src/App.vue`.

- [ ] **P2-4 — Commission helper/multi-role architecture only if needed.** Async
  completion/wake, forked-context children, deeper nesting, third/more roles,
  and cross-language transport need separate protocol and isolation designs.
  **Accept:** approved design, protocol-impact analysis, isolation/budget/
  cancellation tests, and migration plan. Refs: `docs/backlog.md`,
  `docs/design-review.md`.

- [ ] **P2-5 — Reproduce a storage/scale/telemetry need before refactoring.**
  Shelf: optional SQLite, session-format headers/migrations, compression,
  projection caches, per-cwd grouping, migration rollback, typed telemetry, and
  production-size wall-clock context benchmarks. **Accept:** baseline/target
  metrics plus migration, rollback, cache-invalidation, and no-secret telemetry
  tests. Refs: `docs/backlog.md`, `docs/testing.md`,
  `docs/distribution-readiness.md`.

- [ ] **P2-6 — Close manual evidence gaps.** WAN/real-provider faults, long soaks,
  POSIX `killpg`/SIGHUP hardware, real steering validation, and Anthropic
  cache-hit/TTL/opt-out evidence remain open. **Owner:** supply endpoint/time and
  POSIX hardware. **Accept:** exact configurations, non-skipped counts,
  process-reaping proof, cache counters, and latency/soak reports. Refs:
  `docs/backlog.md`, `docs/testing.md`.

- [ ] **P2-7 — Decide provider-default product calls (B7/B11).**
  Plugin-contributed MCP servers still default to `role: "junior"` while plugin
  tools are shared-by-default; the asymmetry is documented. Seed context windows
  remain deliberately omitted. **Owner:** leave/document, source seed windows,
  or make a versioned breaking scope change. **Accept:** sourced model-window
  tests or a compatibility/migration plan. Refs: `docs/plugins.md`,
  `packages/harness/src/mcp.ts`, `packages/harness/src/presets.ts`.

- [ ] **P2-8 — Revisit the stacked-dialog upstream guard after a naive-ui
  upgrade.** Installed naive-ui is 2.45.3 and the guard remains necessary.
  **Next:** re-check newer releases and optionally file an upstream repro.
  **Accept:** upgraded dependency plus stacked-modal browser proof before removing
  `modal.ts` protection. Refs: `web/package-lock.json`, `docs/backlog.md`,
  `web/src/modal.ts`.

- [ ] **P2-9 — Decide restart-recovery policy.** Active runs and pending
  approvals are in-memory; terminal records can be rebuilt by id. **Owner:**
  choose durable active/approval recovery or explicit documented loss.
  **Accept:** crash/restart tests proving preserved state or honest refusal,
  dense `seq`, and no duplicate execution. Refs: `packages/harness/src/runtime.ts`,
  `docs/testing.md`.

- [ ] **P2-10 — Keep the design/refactor shelf owner-gated.** Local-only
  artifacts in the original checkout:
  `C:\code\two-brothers-harness\.tmp\web-wiring-consolidation-design.md`,
  `C:\code\two-brothers-harness\.tmp\keybinding-surfaces-design.md`,
  `C:\code\two-brothers-harness\.tmp\test-audit-report.md`, and
  `C:\code\two-brothers-harness\.tmp\backlog-triage.md`. Structural candidates
  TUI-R1–R5/R7, CHAT-R1–R4, SET-S1/S2/S4/S5, BE-R1–R5 and unconfirmed hypotheses
  remain parked. **Accept:** approved design or benchmark, updated goldens where
  bytes change, width tests, and focused regressions.

- [ ] **P2-11 — Reconcile docs and release-page hygiene.** The models.dev
  browser scenario is complete; only remove its stale backlog wording and do not
  reimplement it. Refresh old baselines in `docs/testing.md`/`docs/release.md`
  during P0-2. The `v0.0.2` GitHub Release page was verified on 2026-11-29:
  it exists, is marked **Latest**, was published 18 November, and lists three
  assets. **Accept:** current docs match the registry and final SHA, and the
  release URL remains confirmed. Refs: `docs/backlog.md`,
  `e2e/scenario-registry.mjs`, `docs/testing.md`, `docs/release.md`.

- [ ] **P2-12 — Decide worktree and local-artifact hygiene (D1).** Five older
  unmerged worktrees in the original checkout still need merge/abandon/keep
  decisions: `C:\code\two-brothers-harness\.tmp\worktrees\release-doc-count`
  (`8dfcab5`),
  `C:\code\two-brothers-harness\.tmp\worktrees\stream-follow-touch` (`638f8a4`),
  `C:\code\two-brothers-harness\.tmp\worktrees\stream-scroll-test` (`ec6c998`),
  `C:\code\two-brothers-harness\.tmp\worktrees\user-message-nav-acceptance`
  (`9a96b9d`), and `C:/code/tb-lane-touch` (`dbf0c2f`). Many newer
  lane/acceptance worktrees also remain. **Owner:** record keep/merge/abandon
  calls. **Accept:** approved inventory, reparse-point enumeration before
  removal, updated `git worktree list`, and no opencode-owned or unknown
  worktree touched.

- [ ] **P2-13 — Map successful non-JSON API responses to bounded errors.**
  `web/src/api.ts` currently lets `res.json()` throw a raw `SyntaxError` after a
  successful HTTP status. **Next:** convert malformed success bodies into a
  bounded `ApiError` with endpoint/status context and no response-body leak.
  **Accept:** unit tests for empty, HTML, truncated JSON, and wrong-shape bodies,
  plus one UI error-path regression. Refs: `web/src/api.ts`.

## Recorded residuals — not open work without a new decision

- TUI identical-attachment retry reuses the first task envelope by design.
- Model-facing prompt strings still say “read-only” in places; changing them
  requires regenerating `tests/modebytes` goldens in a separate lane.
- The Senior review grounding note says “workspace checks” although evidence can
  also come from role-scoped MCP/plugin tools.
- Notice bounds are character-based, not display-width-based.
- OAuth is deferred by the owner. Do not propose or implement it.
- Forked-context children, depth > 1, and third/more protocol roles are not on
  the active backlog.

## Constraints

- Shared-context Senior/Junior cooperation; subagents are a helper tier, never
  protocol peers.
- Preserve byte-stable transcript markers and tolerant model-output parsing.
- Runtime events and web types remain additive unless a protocol change is
  explicitly approved.
- No new runtime dependency without a ledger entry; web stays Vue 3 + Vite +
  naive-ui and must keep building; `typescript/` stays zero-dependency.
- One concern per isolated worktree; independent ACCEPT before integration.
- Never junction a worktree's `node_modules`; enumerate reparse points before
  cleanup.
- Do not edit a worktree while its test runner is active; do not run package
  `npm test` and `test:spawn` concurrently in one worktree.
- Keep credentials, sessions, research, logs, and generated artifacts out of
  git.
- No push, merge to `main`, tag, publish, force-push, version bump, or shared
  worktree deletion without fresh explicit owner approval.
