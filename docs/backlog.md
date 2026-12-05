# Backlog

Deferred work and design requirements, ordered by priority. Items here are
not in the active goal; pull them into goals or pick them up directly.
Update this file when an item ships or changes shape.

## Decisions recorded 2026-12-03 (queue reorder, picker cancel, plugins, workspace picker, keybindings, trash)

- **Run next is a queue reorder, not a pre-emption.** `POST /api/runs/{run_id}/run-next`
  moves one queued run to the front of *its own session's* waiting queue; it
  never stops/steers a running run, never cancels the moved run and emits no
  runtime event. Active records expose an additive `queue_position` (`GET
  /api/runs`, `GET /api/runs/{run_id}`) so the dock re-renders the authoritative
  order; terminal records omit the field. Unknown run = 404; non-queued or
  already-starting = 409. The web dock gained **Run next** with no optimistic
  reorder (the refreshed backend order wins).
- **Native dialog cancel is a loopback-only abort.** `POST
  /api/fs/pick-directory/cancel` aborts the active OS dialog; the pick route
  resolves `{cancelled:true}` (cancellation is never a timeout/failure). The
  single-flight slot is released at cancel time, so a second cancel is 409 even
  while the aborted spawn unwinds. The web keeps **Choose folder…** and adds
  **Cancel the system folder dialog** with the same stale-pick token.
- **Plugin scaffold/install is local and strict-opt-in-preserving.** `plugins
  scaffold <name>` writes a minimal `.mts` template; `plugins install <source>`
  copies a code file or a `plugin.json` bundle directory. Symlinked sources are
  refused, existing destinations need `--force`, and installing never enables a
  plugin. The TUI `/plugins` command is read-only (directory, selection, loaded
  plugins/bundles, bounded diagnostics).
- **TUI `/workspace` is a registered-workspace picker, not a rebind of
  `--workspace`.** A startup `--workspace` is fixed for the run (read-only
  report). Without it, the picker lists `<sessions-dir>/workspaces.json` plus an
  unbind row, applies the choice from the next turn, and refuses while a turn or
  compaction runs. `workspaces list|add|remove|rename` manages the same registry
  (with `add --pick` using the native dialog); removing never touches files.
- **TUI keybindings: app-namespace slice.** v2 `bindings` now accepts `find`,
  `agents`, `steer` and `external-edit` in addition to the three globals; v1
  stays globals-only. Uniqueness is still global across `bindings` and
  `transcript`; modal surfaces stay fixed, and cross-namespace co-live reuse
  (R6) is still not enabled. The full per-surface co-live model remains a
  design epic.
- **Trash retention has a 30-day advisory default.** `sessions trash purge`
  without `--older-than-days` uses 30 (reported as default); nothing is deleted
  automatically, and `trash list` shows the count/oldest age/retention window.
- **The Windows folder dialog is forced topmost.** `serve` spawns the picker as
  a background process, so Windows would not give the dialog foreground rights;
  it could exist behind a fullscreen app. The Windows helper now uses plain
  `ShowDialog()` plus a bounded C# promoter that sets `WS_EX_TOPMOST` on the
  real `#32770` dialog and attempts keyboard focus (corrected
  `AttachThreadInput` fallback). The dialog is a topmost window for its
  lifetime; cancel/path/initial-path/New-Folder contracts are unchanged. See
  `HANDOFF.md` “Windows folder-dialog fix”.
- **Runtime data is project-local under `.two_brothers`.** The default store is
  `<workspace-cwd>/.two_brothers/sessions` (layout unchanged); explicit
  `--sessions-dir` still overrides. Existing `sessions/` stores are never
  auto-moved; the migration is a documented one-time move. `.two_brothers` is
  a sensitive workspace directory for model tools. See
  `docs/session-storage.md`.


## Design requirements

### Role-scoped tool context (requirement for MCP + plugins)

> **Status: shipped for MCP and plugins** (`packages/harness`, 2026-11-01 /
> 2026-11-02; plugin scope opt-in 2026-11-04 — `toolScopes` registry in
> `src/harness.ts`; MCP per-server `role` in `src/mcp.ts`; plugins
> shared-by-default via `PluginManager.bindingsFor(activeNames, workspace)`
> feeding `toolsByScope`, `src/plugins.ts`). Per-role plugin scoping shipped
> as an explicit per-tool opt-in; shared-by-default stands as the product
> decision (owner decision 2026-11-03).

MCP servers and plugins must be assignable per role, in three scopes:

- **shared** — tool/context visible to both brothers at once (e.g. a
  shared memory tool both can read and write).
- **senior-only** — e.g. verification aids the junior must not see.
- **junior-only** — e.g. destructive workspace operations reserved for
  the delegated worker.

Design anchors that already exist:

- `packages/harness/src/harness.ts`: junior `tools` belt + `seniorTools`
  (joins the verify slice unfiltered today) + verify-time name
  filtering via `SENIOR_VERIFY_TOOL_NAMES`. Generalize this into an
  explicit role-scoped tool registry (shared / senior / junior) instead
  of ad-hoc parameters.
- Historical baseline: the original prototype's plugin module did per-role
  plugin assignment, and its MCP client was junior-only — the TS port was to
  support all three scopes for MCP from the start, not copy the junior-only
  limitation. (Shipped in the TS package: MCP servers take an optional
  `"role"` field, default `"junior"` so plain configs keep the junior-only
  behavior.)
- Tool context (not just the tools themselves) follows the same scoping:
  a shared memory tool sees the same store from both roles; per-role
  tools stay isolated per role.

## Later goals / items

- **Crash-torn session resume (vendor scout F3)** — the pi/opencode scout
  reported that a session file whose last JSONL line was half-written when the
  process died is not resumed cleanly; the reference fix is to truncate to the
  last complete line and say so once. Reproduce hermetically first (write a
  session, cut the final line mid-object, `--resume`), then make the reader
  drop the torn trailing record instead of failing the session, keeping dense
  `seq` intact and never rewriting the file behind the operator's back.
  **Shipped in wave 25 (2026-11-08):** a read ignores only a torn *trailing*
  record in memory (reported once; the search document carries additive
  `recovered`/`dropped_bytes`), `--resume` repairs the file atomically before
  appending with dense `seq`, interior corruption stays a typed error, and
  read-only listing/search/export never rewrite. The brief above is kept for
  context. **The recover-vs-refuse policy question is settled:** recover the
  torn trailing record, never guess at interior corruption, and keep read-only
  paths read-only; destructive rewind keeps the strict reader and refuses
  before rewriting.
- **Detached POSIX children on TUI shutdown (vendor scout F4)** — shipped in
  wave 24 for the cooperative paths: the TUI now waits for the running turn to
  unwind `run_shell`'s kill/drain (bounded by the shared
  `SHELL_DRAIN_BUDGET_MS`) before restoring the terminal, and plugin tools
  receive the run's abort signal with `ctx.workspace_shell` forwarding it, so
  a cancelled plugin-initiated shell is cancellable. CLI per-turn abort and
  SIGINT/SIGTERM/SIGHUP coverage shipped in wave 25 (`src/turnsignal.ts`, exit
  codes 130/143/129, bounded drain wait); TUI steering shipped as `Ctrl+N`.
  Remaining: real POSIX hardware validation of `killpg` when the leader already
  exited (this machine is Windows; the Windows tests prove abort/drain
  propagation only).
- **npm publish prep** — verify `@two-brothers/harness` name availability
  (fallbacks), publishConfig + provenance (OIDC), `publint`/`attw` gates,
  and pi's supply-chain practices (exact-version pins + check script,
  lockfile-commit guard, AST runtime-deps check, tarball-install smoke
  into temp consumers, per-package CHANGELOG with `[Unreleased]`).
  **Shipped 2026-11-02** — `publishConfig` (public + provenance), `pack:check`
  (`publint` + `attw`), the `scripts/check-*.mjs` + `tarball-smoke.mjs`
  checks, `.husky/pre-commit` lockfile guard, `packages/harness/CHANGELOG.md`,
  and `.github/workflows/publish.yml` (OIDC Trusted Publisher, `--tag next`)
  all landed (see `docs/history/handoff.md`, TypeScript npm-package port section). The
  one-time npm org / Trusted Publisher linkage described in the workflow is in
  place — 0.0.2 was published and promoted on 2026-11-18 (see `docs/release.md`).
- **Plugins port** — the original prototype's `plugins/` loader (`register(ctx)`
  contract, `PluginContext` with confined workspace helpers, fail-soft loader)
  as an npm-shareable format. Borrow chord's discovery manifest-checklist
  and esbuild-bundle-per-plugin-with-external-host-packages patterns
  (research/harnesses/pi-durable-mcp-chord.md); keep our `register(ctx)`
  contract; plain dynamic `import()` loader for single-process use.
  **Shipped 2026-11-02** — `src/plugins.ts` (loader + `PluginContext` +
  `PluginManager`), shared-by-default assignment into the `toolScopes`
  registry (one settings list; every plugin tool works for both brothers,
  owner decision 2026-11-03 — per-role scoping moved to its own backlog
  item below), real `GET /api/plugins`, settings-`plugins` enable/disable
  with deprecated per-role env aliases, example `plugins/notes.mts`; no
  new runtime deps (see `docs/history/ts-rewrite-plan.md` for the documented TS
  divergences).
- **Per-role plugin scoping** — **Shipped 2026-11-04 (capability; the
  shared-by-default product decision stands).** `ctx.add_tool(name,
  handler, { scope: "shared" | "senior" | "junior" })` opts a tool into one
  belt; `effectiveToolScope` keeps a legacy positional `role` (and any tool
  with no explicit scope) shared, `RegisteredTool.scope`/`scopeSource`
  record provenance, `PluginManager.bindingsFor` buckets tools into
  `toolsByScope`, and the server/CLI merge those buckets into the run's
  `toolScopes` (junior belt = shared + junior; senior verify slice =
  shared + senior). Provenance kept so existing plugin sources change
  nothing. Settings stay one shared plugin list — no per-role
  enable/disable UI, by design. Tests: `tests/plugincore.test.ts`,
  `tests/integration.test.ts`.
- **Context compaction** — re-implement pi-durable's compaction
  algorithm (`selectCut`, `serializeConversation`, summarization prompt,
  ~150 LOC of logic) onto our envelope format for long sessions
  (research/harnesses/pi-durable-mcp-chord.md).
  **Shipped 2026-11-02** — `src/compaction.ts` (cut-point selection,
  transcript serialization with the 2000-char cap, pi's pinned
  summarization prompts verbatim, char-budget policy in
  `CompactionSettings`), wired into the harness loop as
  `HarnessOptions.compaction` (auto trigger between nodes at
  `--compact-threshold <chars>`, one-shot `--compact`, fail-soft with a
  warning), CLI flags + `TWO_BROTHERS_COMPACT*` env vars, session-store
  rewrite (temp-file + rename) so compacted sessions resume like any
  other; the summary rides as a marked `message` envelope (protocol
  untouched). The original prototype had no compaction — a documented TS-first
  divergence; 14 tests, no new runtime deps (see
  `docs/history/ts-rewrite-plan.md`).
  **Persisted compaction settings shipped in wave 25 (2026-11-08):** the
  top-level `compaction` section of `sessions/settings.json` stores
  `threshold_chars`, `threshold_tokens`, `keep_recent_chars` and
  `context_window`; `GET/PUT /api/settings` carry it additively (per-field
  `{persisted, effective, source}` plus `force`/`pinned`) and the web
  Settings → Advanced **Auto-compaction** card edits it. Precedence:
  explicit `ServerOptions.compaction` > an explicitly-set non-zero CLI/env
  field (provenance-tracked, so the 40 000 keep-recent default never shadows a
  saved value) > persisted > absent, with `0` meaning off/unknown.
- **Executable work acceptance (TS package)** — **Shipped 2026-11-26;
  mandatory for workspace-bound work:** an argv verifier checks each actual
  `work` deliverable revision exactly once before senior review, normalizes a
  three-state `passed|failed|unverified` report, appends bounded evidence to
  `review.points`, and withholds the decision on every non-passed result.
  Workspace-bound work without a verifier reports `unverified` with
  `cause: "not_configured"`, forces `revise`, fails the run and withholds the
  final decision. Non-workspace work keeps legacy behavior unless a verifier or
  `--accept-required` is configured; the flag extends the requirement beyond
  workspace-bound work. CLI flags/env, persisted settings, per-run API overrides,
  `ServerOptions`, run records, SSE/sidecars, and TUI summaries expose the gate;
  `tests/acceptance*.test.ts` cover the core and surfaces. Independent review
  hardening adds a pre-spawn 1 MiB stdin cap with `cause: "input_too_large"`,
  fail-closed CLI/env validation with per-field flag precedence, and bounded
  POSIX process-group / Windows taskkill tree cleanup (including a direct-child
  spawn-error path). On Windows cleanup also runs after the verifier leader
  exits normally, and a passed report waits for bounded cleanup (independent
  review ACCEPT at `cd45492`). Hermetic browser acceptance-fixture coverage is
  implemented at `92e5e0f`; dedicated web Settings → Advanced acceptance controls
  are independently reviewed at `541a3ba` and integrated at `f05a719`. The card
  validates JSON argv/timeout input, supports reset and command removal, and
  renders a startup overlay read-only without persisting it implicitly. Web
  Models & roles / Providers also expose confirmed saved-key clearance with
  blank-input preservation. The final browser matrix is 46 pass / 0 fail / 1
  expected real-model skip; no protocol change or new runtime dependency.
- **Print/JSON automation mode** — pi's `print-mode.ts` pattern (~170
  LOC): non-interactive `run --json` event stream for scripting/CI
  (research/harnesses/pi-product-shell.md).
  **Shipped 2026-11-02** — `run --mode print|json` / `--json-events` on the
  TS CLI (decision-only stdout / one machine-readable object, diagnostics on
  stderr, exit 0/1/2); output bounding below shipped in the same stage.
- **Multi-provider fetch adapters** — Anthropic/Gemini `Provider`
  implementations informed by pi-ai's wire/usage mapping
  (`api/anthropic-messages.ts`, `api/google-shared.ts`), preserving the
  owned 2/4/8/16/30s retry + `UsageTracker` contracts byte-for-byte
  (research/harnesses/pi-ai-agent.md).
  **Shipped 2026-11-03** — `AnthropicProvider` + `GoogleProvider` in
  `src/provider.ts` behind `ProviderKind` (`openai-compatible` default;
  `--provider-kind`/`--senior-kind`/`--junior-kind` + env; preset `kind`
  rides `RoleEndpoint` to the adapter on the server path). Error
  classification rows added for both families (retryable overloads /
  fatal rejected rows / overflow shapes -> `ProviderContextOverflowError`);
  usage mapped per family (Anthropic cache-read, Gemini cached-content
  math). 29 hermetic tests in `tests/adapters.test.ts`; the
  OpenAI-compatible path is byte-stable. Follow-ups: ~~`--max-tokens` flag
  (Anthropic output cap is a constant 4096 today)~~ **shipped 2026-11-04**
  (`Config.maxTokens`/`maxTokensForRole`, per-role env overrides, forwarded
  on the endpoint/server path too — see "Shipped 2026-11-04" below);
  live-endpoint smoke needs provider keys.
- **Output bounding** — vendor chord's `output.ts` (bounded head/tail
  windows + ANSI/control-char sanitize) for tool output before it enters
  JSONL stores/transcripts (zero-dep, MIT).
  **Shipped 2026-11-02** — `src/output.ts` (20k head+tail read window,
  20k search aggregate, 400-entry list cap, ANSI sanitize-first) applied
  to the workspace tool results.
- **Telemetry contracts** — pi-telemetry's explicit-context shape
  (typed metrics, in-memory impl, no-op default); skip a package dependency,
  copy the shape. (The server + runtime manager this was waiting on have
  shipped in `packages/harness` — product-shell modules 2–3.)
- **Web-run status contract polish** (from the Wave-1 web UI work,
  2026-11-02): (1) emit `run_status: waiting` on the SSE stream so the UI
  needs no 2 s poll to show approval-parked runs; (2) expose `mode` on
  `RunRecord` so a reloaded failed run can be retried with its exact
  original mode; (3) persist the terminal run error (runtime sidecar or
  session metadata) — run records are in-memory, so a backend restart
  still loses the inline error after reload.
  **Shipped 2026-11-02** — `packages/harness` only, protocol envelopes
  untouched: `RunManager` emits `run_status: waiting` after
  `approval_requested` (and `run_status: running` after
  `approval_resolved`) via the existing typed-event buffer/sidecar;
  `RunRecord.mode` carries the request's mode (or the resolved config
  default) through `POST /api/runs` → `GET /api/runs[/{id}]`; a failed
  run's error survives a restart because `GET /api/runs/{id}` falls back
  to `RuntimeEventStore.findRun()` and rebuilds a minimal terminal record
  from the per-session sidecar (`task`/`mode` are not event fields and
  come back as ""). The web UI dropped its 2 s followed-run
  `probeFollowedRun` poll and the client-side `waiting` patch on
  `approval_requested` (the stream carries the state) — shipped 2026-11-03
  in `8a196cb`, verified 10/10 browser E2E; the 5 s pool poll
  stays for adopting unattended runs.
- **Prompt sections: tool-use instructions per role** (from the first
  real-model E2E against LM Studio, 2026-11-03, `lfm3-1.7b` junior +
  `spark-x2.6-4b@q4_k_m` senior): in `--mode work` the junior received the
  workspace tool belt but never invoked a tool — it hallucinated the
  directory listing instead (reported `README.md, main.py, notes.txt` for
  an actual `app.py, notes.md`), so the delegated file write never
  happened. Root cause verified in `shared/prompts.json`: neither the
  senior nor the junior system prompt mentions tools at all (0
  occurrences), so small models answer from the transcript text instead
  of using the attached tools. Fix is part of the planned structured
  prompt-sections work (Wave 2 sub-wave B2): an explicit available-tools
  section per role plus a use-these-tools directive on delegated
  (deliverable) turns. Note the harness degraded honestly throughout —
  sanitize-fallback warnings on all four nodes and exit code 1 from
  `result.errors`, no crash.

  **Shipped 2026-11-03** — `packages/harness` only, `shared/prompts.json`
  (both copies) byte-identical and protocol envelopes untouched:
  `harness.ts::assembleSystemPrompt` appends pi-style `## Available tools`
  (the call's actual model-facing belt — MCP namespacing applied, one line
  per tool; "You have no tools; answer from the transcript." when empty)
  and `## Using tools` to the role's base prompt, and the junior's
  work-mode deliverable message carries `DELEGATION_DIRECTIVE` after the
  byte-stable transcript. Every provider call now records a
  `PromptAuditEntry` (role, node kind, section names, tool names,
  system/user char lengths only) on `HarnessResult.promptAudits`;
  `--verbose` prints the trail. **Follow-up shipped (same day):** the
  audit is also a `prompt_audit` typed runtime event, emitted right
  before each call, so `two-brothers serve` SSE consumers (the web
  workspace timeline) see it live; additive only — the event
  store/sidecar, protocol envelopes and the schema are untouched.
  Tests: `tests/promptsections.test.ts`, `tests/server.test.ts`, and
  the hermetic `e2e/server-prompt-audit.ts`. Real-model re-check
  against LM Studio (2026-11-03, `lfm3-1.7b` junior + MCP filesystem
  server, work mode): the junior listed the real directory via
  `mcp__filesystem__list_directory`, recovered from a confinement-denied
  first write, wrote the deliverable file, and recorded `tool:` evidence
  in the deliverable exactly as the sections direct — no hallucination
  (pre-fix baseline had it inventing file names). Node payloads still
  sanitize-fallback on these small models (their own recorded gap).

## New items (2026-11-03, from the spark frontier-model runs)

- **Structured-payload discipline (the strict-parse gap)** — evidence from
  every real model tested so far: `lfm3-1.7b` and `spark-x2.6-4b` (LM
  Studio) and the frontier `spark-x2.6` (xhtoken, 2026-11-03) ALL emit node
  payloads outside the strict parser, so every node records
  "unstructured model reply" and a real run exits 1 — even though the
  sanitize bridge produces good decisions (a spark consult run correctly
  refused to invent project facts with no tools and asked for a file
  listing instead). The cooperation loop works; the strict payload
  contract is what no model meets. Candidate fixes, in preference order:
  (1) a **repair pass** — feed the strict-parser violation back and re-ask
  once per node (pi-style), keeping sanitize as the last resort;
  (2) **relaxed strict parse** — accept bare JSON objects / fenced blocks
  without the byte-stable markers when they validate against the zod
  schema (markers stay for byte-stable transcript rendering);
  (3) **few-shot payload exemplars** appended to the section assembly.
  Note: `--max-rounds` interplay must stay bounded so a repair attempt
  cannot loop the revise cycle.

  **Shipped 2026-11-04 — fixes (1) repair pass + (3) few-shot exemplars**
  (`packages/harness` only; protocol envelopes, the schema and
  `shared/prompts.json` untouched): every structured node reply (`consult`,
  `proposal`, `delegation`, `deliverable`, `review`, `decision`) is checked
  against the strict zod schema after the tolerant parse; a failure gets
  exactly ONE repair re-ask. The repair turn is a marked `message` envelope
  from "user" (`[[REPAIR_REQUEST]]` … `[[/REPAIR_REQUEST]]`, the
  compaction-summary convention) appended to the shared context and the
  session JSONL, and the request resends the conversation OpenAI-style (bad
  reply as an assistant turn, repair instruction as a user turn) with the
  zod issue paths/messages clipped to ~500 chars. A still-bad reply falls
  back to sanitize + defaults + the one existing "unstructured model reply"
  warning — the tolerant payload boundary itself does not throw, and the repair
  consumes no revise round. A degraded `review` is forced to `revise`, and
  terminal `revise`/`reject` fails before a decision. Each role's kind-specific
  prompt assembly also appends one tiny, strict-valid fenced payload example
  per kind (wave 30 moved this block
  from the system prompt to the transcript user turn; the audit section names
  stay stable). Adjacent fix needed by the repair path:
  `toolLoop` now returns the model's final reply — it used to return the
  last conversation message (the last tool result, or the prompt itself), so
  a structured deliverable was discarded whenever a tool ran. Tests:
  `tests/payloadrepair.test.ts`. **Follow-up fix (2) relaxed strict parse —
  shipped 2026-11-04** (`relaxedStrictPayload` in `src/payloads.ts`, checked
  before the repair re-ask): a reply that is a bare JSON object or a fenced
  block without the byte-stable markers is accepted when it passes the same
  strict zod validation — extraction is relaxed, the schema is not (markers
  stay for byte-stable transcript rendering). Tests:
  `tests/relaxedparse.test.ts`.

## Shipped 2026-11-04 (Wave 4 feature lanes + integration)

- **Payload repair + exemplars** (S1) — see the strict-parse item above:
  one marked repair re-ask per structured node, `PAYLOAD_EXAMPLES`
  few-shot block per kind, `toolLoop` final-reply fix. Exports:
  `REPAIR_REQUEST_PREFIX/SUFFIX`, `REPAIR_ISSUE_CHARS`,
  `STRUCTURED_PAYLOAD_KINDS`, `strictPayloadIssues`, `buildRepairRequest`,
  `PAYLOAD_EXAMPLES`.
- **Plugins v2** (S2a) — per-tool scope opt-in, typed fail-soft hooks
  (`session_start`/`session_end`/`before_tool_call`/`after_tool_call`,
  monotonic deny), dispatch-time argument validation
  (`toolschema.ts`), per-tool timeouts, per-plugin `{path, options}` +
  `configSchema`, manifest, `bindingsFor` and diagnostics. Plugin tools
  now route to the senior/junior belts per scope; legacy positional roles
  stay shared. See `docs/plugins.md`.
- **Skills system** (S2b + integration) — `src/skills.ts`:
  `discoverSkills` over `SKILL.md` trees and loose `.md`, hand-rolled
  frontmatter (`name`/`description`/`scope`/`tools`), role scoping
  (`shared`/`senior`/`junior`), `renderSkillsSection` (pi-style
  `## Available skills`) and `renderSkillBody`. `HarnessOptions.skills`
  adds the section + one invocation line to the assembled prompt only for
  roles that have skills; `--skills-dir` / `TWO_BROTHERS_SKILLS_DIR` /
  `<cwd>/skills` / `<sessionsDir>/skills` / `~/.two-brothers/skills` are the roots; the server
  serves metadata at `GET /api/skills`. A `<skill name="…">` request in a
  structured reply injects the body once as a `<skill-loaded>` message
  (`deliverSkillRequest`; at most three per run, each skill once, only
  skills visible to the acting role).
- **Onboarding** (S2d + integration) — seeded provider presets
  (`src/presets.ts`; env-var key names only), `mergeSeedPresets` layered
  under stored presets in `GET /api/providers` / `provider_ref`
  validation / endpoint resolution / preset edits, `two-brothers models`
  (`provider.listModels()`), and `two-brothers onboard` (interactive or
  `--non-interactive`, piped-stdin safe) writing per-role settings.
- **Cost visibility** (S2d) — `src/cost.ts` price table +
  `estimateCost`/`priceForModel`; `run` prints a `cost:` line when both
  roles share one priced model; `--mode json` carries `cost`.
- **`--max-tokens`** (S2d + integration) — run-level and per-role output
  caps forwarded by the CLI's providers and by `providerFromEndpoint`.
- **CLI + server integration** — `run`/`chat`/`serve` load plugins
  (`--plugins-dir`, `TWO_BROTHERS_PLUGINS_DIR`, default `<cwd>/plugins`,
  fail-soft, verbose-only diagnostics), merge plugin scopes into
  `toolScopes`, pass hooks into `HarnessOptions`, and build the skills
  catalog; the server switches to `bindingsFor`, passes hooks + skills to
  every run, exposes `GET /api/skills` and additive `/api/plugins`
  `diagnostics`, and applies per-plugin options via `setSettings` before
  the reload. Tests: `tests/integration.test.ts`; every suite is now
  registered in `tests/run-all.ts`.

## Shipped 2026-11-04 (Wave 4, S3a — streaming run events)

- **Streaming run events + `run --stream`** — `packages/harness/src/runstream.ts`
  is the in-process NDJSON vocabulary behind `HarnessOptions.onStreamEvent`:
  `run_status` (started / completed / failed / cancelled), one `envelope`
  per appended envelope, `repair`, `tool_call` / `tool_result`
  (`ok` / `error` / `blocked`), and a terminal `result` (decision, usage,
  warning count, session file). Commit-point-only emission (no token
  streaming — records come from state the harness already reached),
  bounded lines (`STREAM_FIELD_CHARS` 8192 / `STREAM_LINE_CHARS` 32768,
  chars not bytes), `toNdjsonLine`, and CLI `run --stream` (its own output
  mode; `--json`/`--mode print|json` conflict exits 2; the human summary
  and cost line are suppressed). Design from
  `research/harnesses/plugins-deepseek-harness.md` §R3. Tests:
  `tests/streaming.test.ts`. See `packages/harness/CHANGELOG.md`
  `[Unreleased]`.

## Shipped 2026-11-04 (consumer journey fixes)

- **Bare `run --json` is an output mode** — `resolveOutputMode` treats
  `--json` without an explicit `--mode print|json` as `--mode json`
  (one `{task, events, decision, usage, cost, rounds, errors}` object),
  no longer the human transcript plus a final decision line. `--mode
  print --json` keeps its decision-object behavior; `--help` documents
  `--json` separately from `--verbose`.
- **Approval-deny repeat cap** — per run, `(action, target)` pairs for
  the workspace mutation tools are counted on `status: "denied"` results;
  after `APPROVAL_DENY_LIMIT` (2) operator denials the next identical
  request is auto-denied in `invokeTool` before the workspace's
  `PermissionManager` broker is reached. Different targets/actions still
  ask. The cap uses the workspace's `denied` result shape (+
  `auto_denied: true`). Tests: `tests/approvaldeny.test.ts`. **Scope
  note:** the cap lives in the harness's built-in workspace-tool path;
  approvals requested by plugin/MCP code through the same broker are not
  capped (see the open item below).
- **Provider timeout warnings** — one `[warn] … retrying (attempt k/n)
  — consider --timeout for slow models` per timed-out retry, stderr only,
  at most `MAX_TIMEOUT_WARNINGS` (3) per provider instance and three per
  CLI run; visible without `--verbose`; `serve --help` documents
  `--timeout`. Tests: `tests/providerwarnings.test.ts`.
- **`rebuilt` marker on recovered runs** — `GET /api/runs/{id}` sidecar
  fallback returns `"rebuilt": true`; live records omit it. Tests:
  `tests/server.test.ts`.

## Shipped 2026-11-06 (search/export, TUI find, workspace order, TUI styling, broker cap)

- **Session search and export** — `src/sessionsearch.ts` (search over titles +
  payload text, Markdown/JSON exporters, fail-soft corpus loading),
  `sessions search`/`sessions export` on the CLI, `GET /api/search` and
  `GET|HEAD /api/sessions/{name}/export` on the server, Ctrl+K content search
  and row export in the web workspace. See `docs/cli-reference.md`.
- **TUI find-in-transcript** — `Ctrl+F` / `/find [query]`, inline bar with
  wrap navigation, gutters and scroll-to-block; `src/tui/view/findbar.ts`.
- **TUI span-level Markdown emphasis** — `src/tui/markdownstyle.ts` styled
  lines/spans + `Theme.paintEmphasis`; `plainTheme`/`NO_COLOR` output stays
  byte-identical. This closes the long-deferred "inline emphasis styling"
  item.
- **Workspace rename and operator ordering** — `WorkspaceRegistry.rename()` /
  `reorder()`, `PATCH /api/workspaces/{id}` and
  `PUT /api/workspaces/order`, plus the web sidebar actions menu (rename
  dialog, move up/down, optimistic reorder).
- **Broker-level approval-repeat cap** — see the open-items note above; the
  broker now covers plugin/MCP approval consumers and emits an additive
  `approval_auto_denied` event.

## Shipped 2026-11-07 (composer mentions, live thinking streaming)

- **Composer mentions and slash commands** — `src/mentions.ts` (token
  scanning/blocks/path normalization), `src/workspacefiles.ts` (bounded file
  index + picker ranking), `GET /api/workspaces/{id}/files`, run-submission
  slash expansion and `@skill:`/`@file` context injection in the server, web
  composer `@`/`/` pickers, TUI `/` and `@skill:` pickers with injection. See
  `docs/cli-reference.md` → "Composer mentions and slash commands".
- **Thinking/response streaming** — provider reasoning deltas
  (`ChatOptions.onThinkingDelta`, OpenAI-compatible/Anthropic/Google
  adapters), harness/runstream `token.kind`, `POST /api/runs
  {"stream_tokens": true}` with named ephemeral SSE `event: token` frames,
  web live Thinking/Response blocks and the TUI live `THINKING` block. See
  `packages/harness/CHANGELOG.md`.

## Shipped 2026-11-07 (first-party base commands + command-surface cleanup)

- **Base-command catalogue** — `src/basecommands.ts`: the built-in slash
  commands adapted from deepseek-harness's six builtin identities and
  kimi-code's TUI slash-command registry, split into `prompt` templates
  (`plan`, `goal`, `feedback`; literal `$ARGUMENTS` expansion, `consult` mode,
  `requiresArguments` usage errors) and `action` commands a surface performs
  (`compact`, `export`, `permission`, `status`, `mode`, `new`, `help`).
  English + reference Chinese aliases, priority ordering, serializable
  metadata for `GET /api/commands`; a discovered `<name>.md` shadows a base
  name. `expandTemplate` is shared with discovered commands so both render
  identical task bytes.
- **Server** — additive `baseCommands` in `GET /api/commands`; base prompt
  expansion + mode override and an actionable 400 for action commands in run
  submission (both `POST /api/runs` and legacy `/api/run`);
  `POST /api/sessions/{name}/compact` for on-demand compaction (404/400/409/
  honest no-op/502, dense-`seq` in-place rewrite). See
  `docs/cli-reference.md` → "Built-in commands".
- **Web** — built-in group in the composer `/` menu (priority order, action
  badges, alias/description search, discovered-shadows-base, old-backend
  fallback), local action dispatch (compact via the new route with reload,
  export via the shared download, help/status/permission dialogs, mode, new),
  a commands & shortcuts overlay (`/help`, `?`, `Ctrl/⌘+/`), the composer key
  contract (IME/repeat-safe submit, `Ctrl/⌘+Enter`, picker `Tab`/`Shift+Tab`,
  `Esc` layering) and 500 ms double-`Esc` stop.
- **TUI** — built-in commands in the `/` picker and help overlay with honest
  local actions (compact/export/status/permission, refusals where a surface
  cannot act), native keymap commands still winning, picker grouping/badges/
  alias search/hint footer, and `Tab`/`Shift+Tab` accept/dismiss in the
  pickers.
- **CLI** — the `chat` REPL dispatches prompt commands (plan/goal/feedback
  with mode override and usage errors) and performs `/compact`, `/export`,
  `/status`, `/permission`, `/mode`, `/help`/`/commands` locally; `/new` is
  refused with guidance; `help chat` documents the surface.

## Shipped 2026-11-07 (provider reset, folded tool previews)

- **Provider preset reset-to-default** — `POST /api/providers/{name}/reset`
  removes only a customized built-in seed's stored override (legacy
  case-variant duplicates included), keeps both roles' `provider_ref`,
  unrelated settings/plugins and other providers, and returns the canonical
  seed (`seed: true`, `customized: false`). Errors: unknown name 404, custom
  (non-seed) provider 400, pristine seed/no stored override 409
  (`provider is not customized: <name>`). `DELETE` keeps its existing
  remove-and-clear-refs behavior. The web Settings → Providers master–detail
  card shows **Reset to default** only for a customized built-in seed, with a
  confirmation that the stored override (including its API key) is discarded
  while Senior/Junior assignments stay; against an older backend without the
  route, the client shows an unsupported message and changes nothing. Tests:
  `tests/server.test.ts`, `web/tests/providerSettings.test.ts`. See
  `docs/cli-reference.md` and `docs/quickstart.md`.
- **TUI folded tool-result previews by visual rows** — a collapsed tool row
  now keeps the first `maxToolRows` (default six) visual rows after
  width-aware wrapping instead of raw logical lines, so one long line cannot
  fill the screen; the `… +N more lines` marker counts hidden visual rows.
  `Ctrl+T` still toggles the most recent result between the preview and its
  complete text; expansion remains per tool row, and the model keeps the full
  result. The visual-row truncation follows pi's visual-truncate approach
  (MIT); reimplemented locally with no substantial block copied (NOTICE
  unchanged).
  Tests: `tests/tuivisualmodel.test.ts`. See `docs/cli-reference.md` and
  `docs/quickstart.md`.

## Shipped 2026-11-07 (provider discovery, queue visibility, session approvals, terminal polish)

- **Provider model discovery** — `POST /api/providers/{name}/discover` probes
  the current draft (additive `base_url`/`kind` and a one-shot typed `api_key`;
  the stored/env-backed key is used only when the draft URL is the preset's own
  endpoint) through `provider.ts::listModels` and returns
  `200 {models, base_url, kind}`. It never persists or applies anything, never
  stores/echoes the typed key, treats an empty list as a valid answer (a saved
  catalog is never erased), and answers 404 for an unknown provider, 400 for an
  invalid body or an unsupported wire kind, and 502 for an upstream failure;
  only OpenAI-compatible endpoints expose a `/models` listing. Settings →
  Providers gains **Refresh models** with
  loading/ready/empty/error/unsupported states, a monotonic stale-token guard,
  an explicit **Add N to draft** (Save changes still required) and old-backend
  fail-soft (404 → unsupported message, nothing changed). Files:
  `src/server.ts`, `web/src/providerSettings.ts`,
  `web/src/components/settings/ProvidersSection.vue`; tests
  `tests/server.test.ts` (discovery section, hermetic loopback) and
  `web/tests/providerSettings.test.ts`. The offline path stays
  `two-brothers models --base-url <url>`.
- **Queue visibility (web)** — the composer stays usable while a run works:
  the send control reads **Queue**, `POST /api/runs` accepts the submission
  behind the session's FIFO with `status: "queued"`, and a bounded queue dock
  above the composer lists `#N` positions, task snippets, queued-at times and a
  per-row **Stop** (queued cancel is immediate through the existing stop
  route), with a `+N more` tail, an aria-live summary and honest queue copy;
  mid-run steering is a separate explicit action (wave 23:
  `POST /api/runs/{run_id}/steer` plus the composer **Steer run**/`Alt+Enter`),
  never a queued task. The next queued run
  is adopted/followed on `run_end`, and an older backend with no active run
  records shows no dock. Files: `web/src/queueState.ts`,
  `web/src/components/QueueDock.vue`, `web/src/App.vue`,
  `web/src/components/Composer.vue`; tests `web/tests/queueState.test.ts`.
- **`allow_session` approval scope** — a third "Always allow this session"
  decision on the approval card (button; `a` on a focused card, `y`/`n`
  unchanged). The broker records the `(action, normalized target)` pair for the
  run, checks it before the denial cap and resolves ALLOW without parking,
  emitting one additive `approval_auto_allowed` event `{action, target}`
  instead of `approval_requested`; a stopped run still denies. The route takes
  `scope: "once" | "session"` (strict enum, 400 invalid or session+deny) and
  echoes `{approval_id, decision, scope}`. Grants persist in
  `sessions/settings.json` top-level
  `"approvals": {"<session file>": ["<pair key>", ...]}` (newest-last, cap 64
  per session, atomic write, corrupt/missing section reads as empty = fail
  closed, cleared on session delete; seeded into the broker at run submit and
  again at start so queued runs see them) — never in the session JSONL. A shell
  pair stores the full command string, the same trust domain as the runtime
  sidecar. An older backend falls back honestly to a one-shot allow with a
  notice; fail-closed defaults and the denial cap are unchanged. Files:
  `src/runevents.ts`, `src/settings_store.ts`, `src/server.ts`,
  `web/src/api.ts`, `web/src/components/ApprovalCard.vue`, `web/src/App.vue`;
  tests `tests/approvalbrokerdeny.test.ts`, `tests/settings.test.ts`,
  `tests/server.test.ts`, `web/tests/approvalSession.test.ts`.
- **Human CLI text layout (terminal polish slice 2)** — `run`/`chat` text mode
  prints blank-line-separated envelope blocks, a width-capped
  `── decision ──` rule, width-safe Markdown bodies (the TUI's
  `tui/markdownstyle.ts` renderer; model control/ANSI bytes sanitized first)
  and the compact footer `tokens N in / M out · cache n% · K calls · cost $…`
  when usage exists; generated help columns scale with the TTY width (non-TTY
  keeps 96 columns). `src/clilayout.ts` is the new pure layout module,
  `src/clistyle.ts` gained `paintEmphasis`. Machine modes
  (`--json`, `--json-events`, `--stream`, `--mode print`, `--dry-run`) stay
  byte-identical and the print-mode `tokens:`/`cost:` stderr lines are
  unchanged. Tests: `tests/clistyle.test.ts` (22),
  `tests/cli.test.ts` (20), the hermetic CLI E2E human anchors.
- **TUI polish deltas** — palette/help overlays paint their inner rows through
  the theme (headers, chords, descriptions, group labels, selected row;
  `plainTheme` byte-identical), the composer's duplicate MODE/SENIOR/JUNIOR meta
  row is gone (the status bar is the single source for mode and models), a
  transcript window that starts mid-block shows a dim `⋯` gutter marker, and
  the status-bar hint segment moved up in priority (activity → hints → context
  → tokens → cache → cost → elapsed → settings warning), so `Ctrl+T expand
  tool` and the default hints fit at ordinary widths (~120 columns). TUI suites:
  301 tests. Files under `src/tui/`; see `docs/cli-reference.md` and
  `docs/quickstart.md`.

## Shipped 2026-11-07 (TUI workspace + approvals, CLI live, web folding/seats/hero, plan function)

- **TUI workspace-bound runs, approval panel and `@file` mentions** —
  `tui --workspace <dir>` binds every turn to one confined root: the junior
  gets the `workspace_*` belt, the senior the verification slice, plugins
  bind workspace-bound and the composer `@path` picker/attachments read from
  it. A parked write/edit/delete/shell replaces the composer with a docked
  approval panel (action/target/command/reason, bounded diff summary; numbered
  `1 Allow once` / `2 Always allow this session` / `3 Deny`, mnemonics
  `y`/`a`/`n`, Up/Down + Enter, `Esc` = deny once, `Ctrl+E` full-screen
  diff/command preview). The session allow is in-memory for that TUI process
  only — never persisted to settings; stopping/cancelling denies all pending
  requests (fail closed); the broker denial cap is unchanged. The additive
  `ApprovalRequestedEvent` carries optional `reason`/`detail`
  (`ApprovalDetail` diff/command preview). `@path` mentions attach workspace
  files under the server caps (5 files / 20 000 chars each / 100 000 total,
  text only); invalid roots exit 2 before the screen opens; `/permission` now
  states the real bound-workspace policy. Files: `src/tui/app.ts`,
  `src/tui/view/approval.ts` (new), `src/tui/view/screen.ts`,
  `src/tui/keymap.ts`, `src/tui/view/mentionpicker.ts`, `src/permissions.ts`,
  `src/runevents.ts`, `src/workspace.ts`, `src/cli.ts`, `src/clihelp.ts`;
  tests `tests/tuiworkspace.test.ts` (20). See `docs/keyboard.md` and
  `docs/cli-reference.md`.
- **Live TTY transcript for `run`/`chat`** — on an interactive stdout each
  envelope block streams as produced, with dim `· …` activity rows from
  `prompt_audit` and tool events; the decision rule and compact footer still
  print once. New `--live`/`--no-live` flags (`run`/`chat` only; `--no-live`
  wins, `--live` cannot force a pipe); piped human output and every machine
  mode stay byte-identical (asserted in the hermetic CLI E2E, including piped
  bytes under both flags). The per-envelope renderer moved to
  `src/clilayout.ts` so the finished and live projections cannot drift;
  `CliIO` gained an optional `isTTY`. Tests: `tests/cli.test.ts` (26),
  `tests/clistyle.test.ts` (27).
- **Web step folding, composer status seats and welcome hero** — completed-run
  tool/prompt-audit rows fold into one muted disclosure row
  (`… N tool calls · expand`, plus `in M runs` when a group spans several runs;
  a real button with `aria-expanded`; single rows stay open, conversation rows
  never fold, the followed run stays open, collapsed rows leave the DOM so
  find/copy match the render). The
  composer gained truthful status seats: models (hidden until settings load),
  the real permission expectation, and the latest prompt audit's exact
  system/context char counts + offered-tool count (never fabricated tokens;
  unknown seats are absent). Empty sessions and the no-session landing state
  show a welcome hero with workspace context, actions and starter suggestions
  that only prefill the editable composer. Files:
  `web/src/components/ChatView.vue`, `App.vue`, `Composer.vue`,
  `folding.ts` (new), `composerStatus.ts` (new),
  `components/WelcomeHero.vue` (new), `style.css`; tests
  `web/tests/folding.test.ts` (16), `web/tests/composerStatus.test.ts` (9).
- **Plan/todo function (`todo_write`)** — a built-in tool both brothers
  receive (no approval, never touches the workspace) that replaces the whole
  plan in one call (`{todos: [{content, status}]}`, tolerant sanitize, ≤50
  entries, last write wins), returns compact text and emits one additive
  `todo_updated` runtime event `{todos}` (persisted in the run sidecar,
  SSE + replay; no protocol envelope change), with `HarnessResult.todos`
  carrying the final snapshot. The TUI docks a compact plan panel above the
  composer (✓/▸/○, ≤4 rows + honest `+N more`, display-only, replayed from the
  sidecar on resume/switch when the session has one) and the web renders a
  Plan dock with the same bounded selection, an expand button and an aria-live
  announcement. Files: `src/todos.ts` (new),
  `src/harness.ts`, `src/runevents.ts`, `src/index.ts`,
  `src/tui/view/todo.ts` (new), `src/tui/app.ts`,
  `web/src/components/TodoPanel.vue` (new), `web/src/runtime.ts`,
  `web/src/types.ts`, `web/src/App.vue`; tests `tests/todos.test.ts` (17),
  `tests/tuitodo.test.ts` (12), `web/tests/todo.test.ts` (11). See
  `docs/cli-reference.md` → "Plan and todo function".

## Shipped 2026-11-07 (wave 3: TUI provider connect, footer tips, plan durability, browser E2E)

- **TUI provider connection (owner bug fix)** — the TUI used to build role
  providers from CLI flags/env only and silently ignored the provider
  configuration saved by the web Settings, `serve` or `onboard`
  (`<sessions-dir>/settings.json`). It now loads that store at startup and
  re-resolves before every turn/compaction through the same
  `SettingsStore`/`RuntimeSettings`/`resolveRoleEndpoints` stack `serve` uses,
  so persisted presets, manual fields and decrypted stored keys drive the turn
  harness, the `/compact` provider, model pickers, status bar and welcome.
  Precedence: explicit CLI flags/env pairs (role pair > shared pair,
  all-or-nothing; an explicit connection pair clears a named ref, and an
  explicit non-default `--provider` overrides the persisted role providers) >
  persisted role
  settings (manual fields, else a named `provider_ref` through the merged
  seed+stored preset table) > built-in seed presets > harness per-field
  fallback; env-pinned fields are never persisted and a dangling ref warns and
  falls back instead of crashing. New in-TUI `/provider` (also `/settings` →
  **Connect provider…**; `/settings` is in Ctrl+P) shows a key-free per-role
  summary then a preset-or-manual connect; saving is one atomic encrypted
  settings write, failures keep the dialog with the real error and change
  nothing, and a failed turn points at `/provider`/the endpoint flags while
  keeping the provider error. Keys are masked while typing and never appear in
  frames, transcripts, history or sidecars. Files: `src/tui/providers.ts`
  (new), `src/tui/view/provider.ts` (new), `src/tui/app.ts`,
  `src/tui/keymap.ts`; tests `tests/tuiproviders.test.ts` (23, registered in
  `tests/run-all.ts`).
- **TUI status-bar tip rotation + transient hint channel** — the status bar's
  hint slot now rotates one registry-derived, high-value tip per accepted turn
  (`Ctrl+T fold tool output`, `Ctrl+F find in transcript`, `Ctrl+P commands`,
  `? keys and help`, `Ctrl+R search prompt history`, `Ctrl+B status panel`, and
  `Esc stop the turn` while running), deterministic from an app turn counter
  (no clock/randomness), with unavailable commands skipped and the tool-fold
  action leading (and excluded from the rotation) whenever a tool row is on
  screen. A new transient slot outranks the rotation for a bounded render
  budget (6 renders): `turn stopped — Ctrl+C ×2 exits` after a stopped turn,
  and always `deny to continue — Ctrl+C stops the turn after it resolves` while
  a workspace approval is parked (the panel owns the decision keys, so Ctrl+C
  is inert until answered). The transient hint is clipped into the remaining
  cells instead of dropped and never displaces the activity segment; no
  binding changed. Files: `src/tui/keymap.ts` (`FOOTER_TIPS`, `footerTips`,
  `rotatingFooterTip`, `composeStatusHints`), `src/tui/view/statusbar.ts`
  (`transientHint`, `APPROVAL_PARKED_HINT`, clipped fitting),
  `src/tui/app.ts`; tests `tests/tuiviewlane.test.ts`,
  `tests/tuistyle.test.ts`, `tests/tuiintegration.test.ts`.
- **TUI plan durability** — a TUI turn now persists each plan change as one
  `todo_updated` event in the session's runtime sidecar
  `sessions/runtime/<session-file>.events.jsonl` (same store/directory/key
  convention as `serve`: session file name unchanged, extension included), via
  the new fail-soft `src/tui/todoPersist.ts`; restarting the TUI with the same
  `--session-file` replays the last snapshot (last write wins, a cleared plan
  stays cleared). Only plan snapshots are written — tool/approval/envelope
  events still are not — and an in-memory session has nothing durable to write
  to. Tests: `tests/tuitodo.test.ts` (round-trip through a real store,
  restart/last-wins/clear, one line per write and nothing else, torn-line
  tolerance, fail-soft store path, compact event shape).
- **Approval reasons and a web approval-detail preview** — shell and delete
  approvals carry fixed honest reasons (`SHELL_APPROVAL_REASON`,
  `DELETE_APPROVAL_REASON`); write/edit stay reason-free because their diff is
  the explanation. The web card shows the reason while pending and keeps it
  after Allow/Deny (a resolution reason such as `cancelled` wins), the TUI
  panel shows its reason row, and the pending card gained a
  collapsed-by-default **Preview the change** / **Preview the command** toggle
  (real button with `aria-expanded`/`aria-controls`, `+N -M` counts, a
  `clipped` badge at the 20 000-char cap, plain-text `<pre>` diff/command, no
  HTML); older backends degrade to the previous card. Additive `reason`/
  `detail` on the wire only — no protocol envelope change. Files:
  `src/workspace.ts`, `web/src/components/ApprovalCard.vue`,
  `web/src/runtime.ts`, `web/src/types.ts`; tests
  `web/tests/approvalSession.test.ts` (19), `tests/workspace.test.ts`,
  `tests/approvalbrokerdeny.test.ts`.
- **Browser E2E coverage for the new web UX** — the hermetic Playwright suite
  is now 13 offline scenarios plus the opt-in `real` skip (**13 PASS, 0 FAIL,
  1 SKIP**): `chat`, `resume`, `approval-allow`, `approval-deny`, `stop`,
  `mobile`, `appearance-density`, `provider-reset`, plus this round's
  `folding`, `plan-dock`, `composer-seats`, `hero-starters` and
  `approval-reason`. The scripted fixture server/README were extended so the
  new scenarios exercise real projection/annotation/approval-detail paths; the
  suite stays fully hermetic (temp dirs, free ports, system Edge headless, no
  network). Tests only.

## Shipped 2026-11-08 (wave 4: tools for both brothers, composer recall, approval modes, web tokens, follow-ups)

- **Tool calling for both brothers** — in consult mode the senior's opening,
  the junior's proposal/revision and the senior's review may now call the
  role's consult belt before emitting the structured reply, reusing
  the bounded `toolLoop` (`MAX_CONSULT_TOOL_ITERATIONS` = 4). The consult belt
  is the role's belt minus `WORKSPACE_MUTATION_TOOL_NAMES`
  (`workspace_write_file`/`workspace_edit_file`/`workspace_delete_file`/
  `workspace_run_shell`) and the display-only plan tool, so a consult node is
  never offered the built-in workspace mutations (operator-installed
  role-scoped `shared`/`senior`/`junior` MCP/plugin tools keep their own
  behavior); `senior_decide` deliberately stays a plain call (the review
  immediately before it already ran the checks). A node only loops when its
  belt is non-empty AND the provider implements `chatWithTools` — tool-less
  configurations keep the exact pre-tools request path (no tools on the wire,
  no extra calls, same prompt-audit sections). Work mode is unchanged
  (delegation, junior mutating deliverable loop, senior approval-brokered
  verify slice and its `run_shell` carve-out). Files: `src/harness.ts`;
  tests `tests/toolcalling.test.ts` (10).
- **Up/Down previous-message recall in the TUI and web composers** — both
  composers walk accepted submissions newest first and preserve/restore the
  live draft byte-exactly; only submitted tasks are recallable and navigation
  never appends. TUI (persisted prompt history): single-line drafts recall
  immediately, multiline drafts only at their very edges, so interior caret
  movement never replaces text mid-draft. Web: new pure `web/src/recall.ts`
  (versioned bounded `localStorage` blob
  `two-brothers.composerHistory.v1`, newest first, 100 entries, consecutive
  dedupe, fail-soft) wired through `Composer.vue`/`composerKeys.ts`; recall is
  suppressed while a picker is open and a recalled entry never becomes a saved
  draft. Also: `/provider` is a native registry command now, so a discovered
  `provider.md` template cannot shadow the connect surface (native wins the
  name; the template is dropped from the catalog with a diagnostic). Files:
  `src/tui/editor.ts`, `src/tui/app.ts`, `src/tui/keymap.ts`,
  `web/src/recall.ts` (new), `web/src/components/Composer.vue`,
  `web/src/composerKeys.ts`; tests `tests/tuirecall.test.ts` (3),
  `web/tests/recall.test.ts` (7), extended `tuieditor`/`tuiintegration`.
- **Approval modes and guardrails** — four honest operator modes for workspace
  actions: `ask` (default: reads free, mutations/shell ask), `readonly` (only
  reads run; mutations and shell denied without asking), `edits` (reads/writes/
  edits free; deletes and shell ask) and `allow-all` (everything runs without
  asking; explicit opt-in with a visible warning). The policy is a fixed
  decision table in `PermissionPolicy`; persisted top-level in
  `sessions/settings.json` as `approval_policy` through the atomic, validated
  `SettingsStore.writeApprovalPolicy` (missing/corrupt/unknown reads as `ask`;
  other sections preserved); exposed additively on `GET/PUT /api/settings`
  (`{mode, pinned}`; strict enum → 400, failed write → 500) and applied to
  every new run. CLI: `--approval-mode` + `TWO_BROTHERS_APPROVAL_MODE` on
  `run`/`chat`/`serve`/`tui` (invalid = exit 2; `serve` pins its web runs,
  `tui` pins the process, both never persisted; `run`/`chat` inert without a
  workspace; `allow-all` warns visibly). The TUI's `/permission` dialog states
  the mode, its description and the allow-all warning, persists a chosen mode,
  states a flag/env pin honestly (only Close then) and accepts a typed
  `/permission <mode>`; every workspace turn reads the mode fresh. The web
  Settings gains **Approvals** with honest copy, inline danger warning and
  pinned/old-backend read-only states (an old backend omits the field; the
  client shows Ask and never sends a patch). Guardrails: a mode never bypasses
  workspace confinement/sensitive-path refusal (they run before permissions),
  `readonly` denies even with a broker, broker answers can only choose
  allow/ask/deny, broker-null stays fail-closed, session-allow pairs/denial
  cap/overlay-close semantics unchanged, and the model/tools can never set the
  mode. Files: `src/permissions.ts`, `src/config.ts`, `src/settings_store.ts`,
  `src/server.ts`, `src/cli.ts`, `src/clihelp.ts`, `src/index.ts`,
  `src/tui/app.ts`; web `src/approvalPolicy.ts`,
  `components/settings/ApprovalPolicySection.vue`, `SettingsDialog.vue`,
  `api.ts`, `types.ts`; tests `tests/approvalmodes.test.ts` (19),
  `tests/tuiapprovalmodes.test.ts` (6), extended
  `settings`/`server`/`approvalbrokerdeny`, `web/tests/approvalPolicy.test.ts`
  (12).
- **Wave-3 follow-ups** — (a) explicit `--provider` provenance: `Config`
  records whether the run-level provider came from the flag/env, so an
  explicit default-valued `--provider openai` now overrides a persisted
  non-default provider while an absent flag keeps persisted settings (flags >
  env; env pins never persisted); (b) the TUI provider connect view clips its
  box title to the real budget, so 20/25/29-column frames stay width-safe;
  (c) the browser E2E runner guards the packaged `packages/harness/web` copy
  against `web/dist` by path set + content and auto-resyncs a stale copy
  (`e2e/web-freshness.mjs`, 12 pure tests), failing actionably when the build
  is missing or the sync cannot converge; (d) `/provider` native shadowing
  fixed; (e) the `approval-reason` browser scenario now clicks the pending
  card's preview toggle through expand/collapse, asserting plain-text content
  (literal HTML stays escaped text, no handler runs), `aria-expanded`, and the
  resolved card dropping the pending-only preview. Tests:
  `tests/cliproviderprovenance.test.ts` (10), extended
  `tests/tuiproviders.test.ts` (26) and `tests/tuieditor`/`tuiintegration`,
  `e2e/web-freshness.test.mjs` (12), browser suite unchanged at 13 offline
  scenarios (+1 opt-in skip).
- **Web design-token layer** — the web chrome now reads one semantic
  custom-property layer, `web/src/tokens.css` (imported first by `main.ts`):
  93 tokens — 45 semantic colour tokens with full light/dark parity (surfaces,
  three text tiers, borders, intent accents with the role colours
  operator/senior/junior, diff add/remove, find hits, thinking, elevation) and
  48 scheme-independent tokens (radii, a rem spacing scale, type,
  duration/easing, focus-ring geometry, layout contract). The dark palette
  still ships twice (prefers-color-scheme + pinned `data-theme='dark'`) and a
  deterministic test pins the two declarations identical. `style.css` and the
  owned chrome components (Sidebar, SessionGroup, SessionRow, WelcomeHero)
  were migrated value-for-value (literal colours/radii/spacing/focus-ring →
  `var(--token)`), with zero visual difference; naming was translated from
  kimi-code's token layer (MIT reference — attribution row added). Files:
  `web/src/tokens.css` (new), `web/src/style.css`, `web/src/main.ts`, the four
  owned components; tests `web/tests/tokens.test.ts` (7).
- **Approval-mode-aware composer seat** (wave 4 follow-up) — the web composer's
  permission status seat now names the effective workspace approval mode
  (`Ask in app` / `Read only` / `Edits auto` / `Allow all`) from the additive
  `approval_policy` settings field, with a truthful tooltip per mode, and
  keeps the fail-closed `ask` copy for an older backend that omits the
  section. Files: `web/src/composerStatus.ts`,
  `web/src/components/Composer.vue`; tests
  `web/tests/composerStatus.test.ts`.

## Shipped 2026-11-08 (wave 5: browser recall coverage, diff tokens, load suite)

- **Browser coverage for web composer recall** — new hermetic `composer-recall`
  scenario (two accepted submissions, newest-first Up/Down recall in the real
  textarea, byte-exact draft restore, multiline edge rule, no accidental
  submit, reload persistence); the browser suite is now 14 offline scenarios
  plus the opt-in `real` skip. The web `/help` shortcut table also lists the
  Up/Down recall gesture (a discoverability gap the lane reported).
- **Diff views consume the design tokens** — `DiffView.vue`/`DiffReview.vue`
  switched from `--ok`/`--danger`/`color-mix` to the dedicated
  `--diff-add-*`/`--diff-del-*` tokens; the wave-4 diff token values were
  reconciled to the colours the views actually rendered (they had never been
  consumed), so the visual result is identical. The provider connect view's
  redundant caller-side title pre-clip was removed now that `renderBox` owns
  the title budget.
- **Hermetic load/scale suite** — new `tests/load.test.ts` (5 tests, about
  1 s): 1,500-envelope session resume, bounded 400-block transcript
  projection, 200-session listing, 8 concurrent `RunManager` runs behind a
  barrier, and repeated compaction keeping exactly one summary with a
  bounded, non-growing transcript. Deterministic and wall-clock-free
  (closes the hermetic part of the "no load tests" gap; real-network
  load/fault injection remains open).

## Shipped 2026-11-08 (wave 6: shell-approval caution, recall key fall-through)

- **Shell-approval caution after a denied mutation** — the `RunApprovalBroker`
  tracks whether the operator already denied a write/edit/delete in the run;
  a subsequently parked `workspace_run_shell` request's existing additive
  `reason` gains one bounded caution sentence ("a file change was denied
  earlier in this run — review this command closely") so the web card, TUI
  panel, approvals API and plugin/MCP consumers all show it. Display-only: no
  decision, pair key, denial-cap, session-allow or event-shape change; base
  reasons stay byte-identical when nothing was denied, and `readonly`
  (which denies shell) never parks. Tests: `tests/approvalshellcaution.test.ts`
  (15).
- **Web composer recall key fall-through** — when recall is inactive (nothing
  to recall at the caret), `↑`/`↓` are no longer consumed: the textarea keeps
  its native caret movement instead of a swallowed no-op. Active recall
  semantics are unchanged (newest-first Up, Down stepping and byte-exact draft
  restore, multiline absolute edges, IME/repeat/modifier/selection/picker
  guards), and the hermetic `composer-recall` browser scenario now asserts the
  native fall-through in the real UI. Docs state that recall history is global
  while unsaved drafts are per-session.

## Shipped 2026-11-08 (wave 7: persisted reasoning replay, token migration, fault injection)

- **Persisted reasoning replay (part 1)** — when token streaming is active the
  harness buffers the sanitized reasoning per provider call and emits one
  additive `{type: "reasoning", role, kind, text, truncated}` runtime event
  (bounded at 10,000 chars head+tail, ANSI/control stripped); `RunManager`
  persists it to the session runtime sidecar automatically (no protocol or
  session-JSONL change), and the web replays a collapsed-by-default
  **Thinking · replayed** row after a reload (tolerant of malformed/oversized/
  old-backend rows; TUI replay shipped in wave 8). Honest limitation:
  capture requires streaming (web always opts in; CLI/TUI need
  `--stream-tokens`) because the plain provider contract returns no reasoning
  text. Files: `src/harness.ts`, `src/runevents.ts`, `src/index.ts`; web
  `types.ts`, `runtime.ts`, `ChatView.vue`, `folding.ts`; tests
  `tests/thinkingpersist.test.ts` (7) + web timeline (+4).
- **Remaining web chrome sheets on the design tokens** — nine more component
  sheets (CommandPalette, ToolActivity, ApprovalCard, UsageFooter,
  ContextMeter, PromptAudit, CommandResult, SidebarFooter, WorkspaceFinder)
  migrated canonical radii and scale spacing to the existing token layer (45
  value-for-value replacements, token inventory still 93, zero visual delta);
  `web/tests/tokens.test.ts` now covers 14 migrated sheets and bans canonical
  radius/scale-spacing literals there.
- **Real-socket fault-injection E2E** — new opt-in
  `packages/harness/e2e/faults.ts` (`npm run test:e2e:faults`) drives the real
  retry/timeout/overflow machinery over actual loopback TCP through a
  scripted `node:http` server: seven deterministic scenarios (429+Retry-After,
  transient 5xx, per-attempt timeout, overflow fail-fast, genuine
  compact-and-retry recovery, bounded always-overflow, fatal quota), ~0.3 s,
  PASS/FAIL exit contract, evidence in the gitignored `e2e/runs/`. The full
  offline smoke gate now runs it; real external-network load/fault injection
  remains an open item.

## Shipped 2026-11-08 (wave 8: TUI reasoning replay, JSON env alignment, token completion)

- **TUI replay of persisted reasoning** — a session carrying persisted
  `reasoning` sidecar events now shows a bounded, dim
  `THINKING (replayed) · ROLE · kind` section in the TUI transcript on
  load/resume/session switch (sidecar order; ≤4 preview rows per record with
  `… +N lines` / `… clipped for length` markers, ≤24 records with older ones
  collapsed behind a count). Read-only, fail-soft on missing/torn/malformed
  rows, never writes reasoning events; live thinking unchanged; frames without
  replay payload are byte-identical. Files: `src/tui/reasoningPersist.ts`,
  `src/tui/view/reasoning.ts` (new), `app.ts`, `view/transcript.ts`,
  `view/screen.ts`; tests `tests/tuireasoningreplay.test.ts` (14).
- **`TWO_BROTHERS_JSON` aligned with `--json`** — the env var now selects the
  same single machine-readable output object as a bare `--json` (for `run`,
  `--dry-run` plans and each `chat` turn, with REPL decoration suppressed),
  instead of the retired legacy "decision JSON on the last line after the
  transcript". Precedence stays unchanged (`--stream`, `--json-events`,
  explicit `--mode` and explicit flags win); PROTOCOL.md §7's env row is
  updated with no envelope/schema change; the reference `typescript/` tree got
  the same 6-line fix (it had the identical flag-default shadowing bug).
  Migration note documented (parse the new object's `decision` key, or use
  `--mode print` / `--mode print --json`). Tests: `printmode` (+5), `cli`
  (+1 spawned parity).
- **Final web chrome sheets on the design tokens** — `App.vue`,
  `ChatView.vue`, `Composer.vue` migrated their canonical radii/scale spacing
  to the token layer (32 value-for-value replacements, token inventory still
  93, zero visual delta); `web/tests/tokens.test.ts` now guards 17 migrated
  sheets. The design-token migration is complete; only documented one-off
  values stay literal.

## Shipped 2026-11-08 (wave 9: drag-and-drop reordering, vue-tsc 3.3)

- **Drag-and-drop workspace reordering (web)** — each sidebar workspace group
  has a dedicated pointer-only grip handle; dropping it on another header
  shows an honest insert indicator and reorders optimistically through the
  existing `PUT /api/workspaces/order` path (revert-with-toast on failure).
  The whole header is not a drag source, the handle is out of the tab order
  with an `aria-describedby` instruction, dragging is disabled while
  filtering, touch devices use the menu, and the group `⋯` menu
  Move up/Move down remains the keyboard path. Pure helpers
  `dropReorderDelta`/`dropReorderIds` in `web/src/workspaceOrder.ts` (clamped,
  no-op-aware); `web/tests/workspaceOrder.test.ts` 21 tests (+6); new
  hermetic browser scenario `workspace-drag` (sidebar order + persisted API
  order + click/expand/fallback assertions) — the browser suite is now
  15 offline scenarios + the opt-in `real` skip.
- **`vue-tsc` 3.3 bump** — the web devDependency moves from the 2026-11-04
  advisory pin `~3.0.2` (resolved 3.0.11) to `~3.3.0` (resolved 3.3.14):
  zero template-scope diagnostics in a forced `vue-tsc -b` across all 38
  SFCs, web suite 329/329, `npm run build` green, and only the web-local
  `web/package-lock.json` subtree changed (the web app is not an npm
  workspace). Closes the follow-up; future web dependency bumps must run npm
  inside `web/`.

## Shipped 2026-11-08 (wave 10: Anthropic extended thinking, reasoning-replay browser coverage)

- **Anthropic extended thinking (reasoning passback part 2)** —
  `--thinking-budget <n>` / `TWO_BROTHERS_THINKING_BUDGET` (pinned, never
  persisted; min 1024; other providers ignore it) makes Anthropic Messages
  roles request `thinking: {type:"enabled", budget_tokens:n}` (plain,
  streaming, tool loops); `temperature` is omitted while enabled and a cap
  that does not exceed the budget is raised to budget + 1024 with one honest
  warning. Signed thinking blocks (streamed `thinking_delta`/`signature_delta`
  or non-streamed; `redacted_thinking` payloads included) are captured and
  echoed verbatim as the first blocks of tool-loop assistant turns, so
  Anthropic accepts multi-round tool loops; they never enter the protocol
  transcript, session JSONL or other adapters, and unset keeps requests
  byte-identical. Tests: `tests/thinkingpassback.test.ts` (13).
- **Browser coverage for persisted reasoning replay** — new hermetic
  `reasoning-replay` scenario: the e2e scripted fixture streams real
  `delta.reasoning_content` chunks, the run sidecar must hold four bounded
  `reasoning` runtime events (while a plain session holds none), and after a
  page reload the collapsed `Thinking · replayed` rows expand to sanitized
  plain text (injected HTML-looking payload stays escaped text, no handler
  runs), the over-long record is head+tail bounded with the clipping marker,
  and the plain session shows no replay rows. The browser suite is now
  16 offline scenarios + the opt-in `real` skip. Files: `e2e/run.mjs`,
  `e2e/fixtures/scripted-server.mjs` (+ README).

## Shipped 2026-11-08 (wave 11: CI hardening, thinking coverage, real-network load runner)

- **CI workflow brought in line with the hermetic gates** — `.github/workflows/ci.yml`
  now runs the real-socket fault-injection runner (`node e2e/faults.ts`) and
  the packaged-web freshness unit tests (`node --test e2e/web-freshness.test.mjs`)
  on both Node 22/24 matrix legs (validated locally on both versions; browser
  E2E and live/real-network layers remain opt-in/manual), so a future push
  exercises the wave-5/7 additions.
- **Anthropic thinking coverage polish** — `tests/thinkingpassback.test.ts`
  13 → 17 tests: a streamed `redacted_thinking` block is asserted to be
  echoed verbatim (opaque payload byte-identical) as the first content block
  of the next tool-loop request without leaking into envelopes, and mixed
  per-role wire kinds (senior-Anthropic/junior-OpenAI and the inverse) prove
  the run-level budget reaches both role providers while only the Anthropic
  role's request body carries `thinking` (the other role's raw request bytes
  are identical to the no-budget control).
- **Opt-in real-network load runner** — new `packages/harness/e2e/load.ts`
  (`npm run test:e2e:load`): bounded-concurrency pool of real CLI runs against
  an operator-provided OpenAI-compatible endpoint, per-run PASS/FAIL + wall
  times, honest summary (observed concurrency, failures/exit codes, latency
  min/median/max), exit 0/1/2, child cleanup, never in `npm test`/smoke/CI.
  Recorded against the owner's LM Studio `lfm3-1.7b` (2026-11-08, concurrency
  2 / runs 3): 3/3 PASS, 78.7–93.7 s per run, 157.6 s wall. The hermetic fault
  counterpart remains `e2e/faults.ts`; a `serve` RunManager/worker-pool soak
  is deliberately manual-only.

## Shipped 2026-11-08 (wave 12: serve-level load/soak tooling, naive-ui guard investigation)

- **Opt-in serve-level load/soak runner** — new
  `packages/harness/e2e/serve-load.ts` (`npm run test:e2e:serve-load`): starts
  the real `serve` backend (hermetic `--mock` self-test or real
  `--base-url`/`--model` with env fallbacks), registers a temp workspace,
  creates one session per run (the protocol serializes same-session runs, so
  `--workers > 1` only helps across sessions), submits bounded-concurrency
  runs and polls `GET /api/runs`, cross-checking transitions against the
  persisted runtime sidecars. Per-run PASS/FAIL with `queued → running →
  completed` + queue/run/submit timings, honest summary (observed in-flight
  max, peak queued/running, persisted-sequence count, terminal states,
  latency min/median/max, total wall), exit 0/1/2, child/temp cleanup and
  signal handling; needs a build + endpoint (unless `--mock`) and is never in
  `npm test`/smoke/CI. Recorded evidence (2026-11-08): mock `--runs 3
  --workers 1` → 3/3 completed (0.3–2.8 s depending on machine load; the persisted sidecar sequence is the queueing evidence, not submit latency); owner LM Studio
  `lfm3-1.7b`, `--runs 2 --workers 1` → 2/2 in 230.8 s (run 2 queued 117.7 s
  behind run 1; 7 vs 8 model calls), peak queued/running 1. Long soaks remain
  an operator choice.
- **Stacked-dialog guard investigation (no change)** — version-bounded
  evidence: `naive-ui` 2.45.3 is the latest published release (2026-08-27)
  and its modal implementation still fires `mask-click` for clicks inside a
  stacked second dialog (unconditional capture-phase `clickoutside` in
  `BodyWrapper`; `Modal.handleClickoutside` calls `onMaskClick` for every
  outside click; the `evtd` trap only checks the first dialog's own body),
  while the 2.45.2 fix explicitly reverted the earlier mask-level click
  design. The `web/src/modal.ts` guard therefore stays; re-check after a
  naive-ui release > 2.45.3 that makes mask clicks attributable/stacking
  aware.

## Shipped 2026-11-08 (wave 13: accent themes, Windows CI leg, docs↔CLI drift guard)

- **Operator-selectable web accent themes** — Settings → Appearance gains an
  accessible native radio group for the accent: **Blue (default)**, Violet,
  Teal, Amber. The variants are token-layer scoped overrides
  (`:root[data-accent=…]` plus matching media/pinned dark blocks) of exactly
  eight accent/focus/selected tokens, including a new `--accent-text` (the
  now-94-token inventory, light/dark parity, per-variant completeness and the
  untouched role identity colours are test-enforced). Accent-coloured text
  uses `--accent-text`: in the light scheme it equals the accent (no visual
  change), while the dark schemes and variants use lightened values (blue
  `#6c9bff`, violet `#a78bfa`, teal `#5eead4`, amber `#fbbf24`) verified to
  clear WCAG AA 4.5:1 against the dark surfaces by the token test; fills,
  borders and focus rings stay on `--accent`. The choice persists in the
  versioned `two-brothers.ui-prefs.v1` blob (unknown → Blue) and applies
  immediately as `data-accent`; new hermetic browser scenario
  `appearance-accent` covers keyboard-only selection, computed
  `--accent`/`--accent-text` in light/dark (including the dark contrast),
  reload persistence and restoring Blue (browser suite 17 offline scenarios,
  web suite 336 tests). The original limitation — native naive-ui primary
  controls keeping the brand blue because of naive-ui's static theme
  overrides — is closed in wave 14 (see the wave-14 shipped section).
- **Windows CI leg** — `.github/workflows/ci.yml` now runs the hermetic gates
  on a `windows-latest` Node 24 job as well as the ubuntu Node 22/24 matrix:
  reference selftest/tests, package typecheck/build/tests/dist selftest/mock,
  CLI E2E sources + dist, fault injection, web install/tests/build and the
  packaged-web freshness tests, with Git Bash prepended to `PATH` for the
  shell-spawning suites. The Node-22-only release rehearsal stays on ubuntu;
  browser E2E and live/real-network layers remain opt-in/manual. Locally
  validated step by step on Windows (15/15 commands green).
- **Docs↔CLI drift guard** — new `packages/harness/tests/clidocs.test.ts`
  (6 tests, part of `npm test`) keeps `docs/cli-reference.md` in sync with
  the code-owned CLI catalogue: two-way env-var coverage against
  `clihelp.ts::ENVIRONMENT`, env→flag mapping, two-way long-flag coverage for
  the run/chat/tui/serve accepted flags, and a tolerant command-heading
  check, with sorted set-diff failures and a skip when the reference file is
  absent (bare npm tarball). Proven to bite by temporarily introducing a
  divergent row and observing the exact failure before reverting.

## Shipped 2026-11-08 (wave 14: native accent controls, per-command docs guard)

- **Native naive-ui controls follow the accent theme** — closes the wave-13
  limitation. `web/src/theme.ts` carries a pure
  `accentThemeOverrides(accent, scheme)` mapping plus the canonical
  `ACCENT_NAIVE_PALETTES` table for blue/violet/teal/amber in light and dark
  (naive-ui primaryColor/hover/pressed/suppl = the same hexes as the CSS
  `--accent*` tokens); `App.vue` merges it into `NConfigProvider` reactively so
  native primary controls follow the operator accent immediately on an accent
  or theme switch (no reload). A drift test parses `tokens.css` and fails if
  the JS mapping and the tokens diverge (tokens suite 13 tests); the
  `appearance-accent` browser scenario asserts the native Settings primary
  button's computed background through Blue → Violet (light) → Violet (dark) →
  Blue. Non-primary intents stay static by design.
- **Per-command docs↔CLI flag audit** — `tests/clidocs.test.ts` (6 → 8 tests)
  now audits command-scoped flag tables: a `Flag` table under a command
  heading may document only flags that command accepts, and every
  run/chat/tui/serve accepted flag must be documented in the command's table
  or the shared `## Flags` pool; failures are per-command sorted diffs
  (`serve: documented-but-not-accepted: …; accepted-but-undocumented: …`).
  Fence-aware parsing; the header states the intentional non-coverage
  (prose/code-example flags, shared-table scope notes, `--help`, runtime-only
  env rows). Proven to bite by mis-scoping a documented flag and reverting
  byte-identically.

## Shipped 2026-11-08 (wave 15: test-enforced AA floors for accent text)

- **Accessibility floors closed** — value-only changes plus test-enforced WCAG
  AA: accent-coloured text now clears 4.5:1 on every surface it is actually
  used on in both schemes (panel/canvas, hovered and selected rows, soft accent
  chips; light soft/selected tints lightened imperceptibly — blue 4.42→4.58,
  amber 4.49→4.57, highlight 4.497→4.59; violet/teal and light hover surfaces
  already passed), and white text on native naive-ui primary/hover/pressed
  clears AA for all four accents in both schemes. To get there the dark accent
  hover deepens instead of lightening for blue/violet/teal (white 3.80→5.61,
  4.23→6.38, 4.02→5.22; amber keeps its lighter hover, already 5.02), with CSS
  `--accent-hover` and the naive palette changed in tandem so the drift test
  stays green; hover/pressed stay visibly distinct from primary. The token
  suite (14 tests) documents the accent-text surfaces, computes the floors with
  exact failure messages, and was proven to bite by temporarily reverting each
  value (byte-identical revert). Token inventory unchanged at 94; web suite
  338.

## Shipped 2026-11-08 (wave 16: configurable web key bindings, first slice)

- **Configurable web key bindings (three global chords)** — Settings → Keyboard
  rebinds the command palette (default Ctrl/⌘+K), find in the conversation
  (default Ctrl/⌘+F) and the shortcut reference (default Ctrl/⌘+/, `?` stays a
  fixed alias), persisted per device in a versioned bounded fail-soft store
  (`two-brothers.keybindings.v1`). A pure module owns the binding model (one
  platform Mod; Ctrl and ⌘ match each other so one binding travels), strict
  validation (Mod + one printable key; duplicate/Alt/plain/browser-reserved
  chords refused inline), event parsing/matching and platform-aware labels.
  One reactive keybindings ref drives App/ChatView/Settings/`/help` (dynamic
  current chords, rebindable badges, fixed-keys note; existing guards kept).
  The capture UI uses native buttons, `role=status` announcements, inline
  `role=alert` conflicts, per-row/global reset, and Escape cancels capture
  without closing Settings. Tests: `web/tests/keybindings.test.ts` (13) and
  the hermetic browser scenario `keybindings` (offline suite 18). All other
  shortcuts stay fixed in this slice.

## Shipped 2026-11-08 (wave 19: file-configured TUI key rebinding, global slice)

- **TUI rebinding for the three global chords** — `tui --keys-file <path>` /
  `TWO_BROTHERS_TUI_KEYS_FILE` (pinned, never persisted; default
  `~/.two-brothers/tui-keys.json`, missing = defaults) reads a versioned JSON
  document (`{"version":1,"bindings":{…}}`) that rebinds only the command
  palette (`palette`), shortcut reference (`help`) and draft stash (`stash`).
  `src/tui/keyoverrides.ts` parses the chord grammar
  (`[ctrl+][shift+][alt+]key`, one named terminal key or one printable
  character), validates against the allowlist and the fixed registry
  (unmodified letters/digits, structural keys, `Ctrl+C/Z/Q/S`, duplicates and
  fixed-chord collisions refused), bounds the file (16 KiB) and resolves a
  fresh command table; every read/parse/validation problem prints one
  `[tui keys]` stderr diagnostic and keeps the defaults (the TUI starts).
  `TuiAppOptions.commands` threads the resolved table through matching,
  palette/help listings and handlers, status hints, composer/welcome/status
  bar, find bar, mention picker, approval panel, provider connect, history
  search, side panel, input guard, slash resolution and `tui --help`; lane
  hint builders gained optional `commands` parameters (defaults keep the
  previous frames byte-identical). CLI/`clihelp.ts` catalogue the flag/env so
  the docs↔CLI drift guard stays green. Tests: `tests/tuikeys.test.ts` (25) +
  2 injected-override `tests/tuiintegration.test.ts` cases. The in-TUI
  key-binding editor landed later in `7834514`, and keys-file hot reload in
  wave 23 (`tui --keys-watch`) — see the Remaining key-binding surfaces item.
  Remaining surfaces stay fixed by design: typing/composer keys, Escape/quit
  layering, picker/overlay navigation, approval keys, the find bar.

## Shipped 2026-11-08 (wave 21: role-colour palettes, web theming gap closed)

- **Operator-selectable role-colour palettes (web)** — Settings → Appearance's
  native **Role colours** radio group offers Default (the historic
  blue/teal/grey identity colours, unchanged look), High contrast and Neutral
  (muted labels-only), for the Senior/Junior/Operator colours independent of
  the accent theme. Persisted additively in the versioned `uiPrefs` blob and
  applied as `data-roles`; the token blocks override only
  `--senior`/`--junior`/`--operator` in light + both dark blocks (inventory
  stays 94). Contrast palettes: light senior/junior/operator
  `#2456d2/#0f6d5a/#545c6a`, dark `#7d9fdd/#46baa0/#a3abba` (worst computed
  role-text AA 5.45/5.41/5.83 light and 5.36/5.98/6.19 dark over the
  documented host surfaces); neutral palettes are muted AA greys. Tests:
  token-suite role-palette parity + computed AA floors (15 tests), uiPrefs
  9→13; new hermetic `appearance-roles` browser scenario (offline suite 19).
  The historic Default palette is unchanged (not AA on every documented
  surface in either scheme, worst in dark — the documented reason for the
  alternatives); role avatar/dot fills stay decorative (in the dark accessible
  palettes the aria-hidden initials sit white-on-light while the labels carry
  identity), with a fill/text token split recorded as an optional follow-up.

## Shipped 2026-11-08 (wave 22: TUI `/keys` show + live reload)

- **TUI `/keys` built-in** — a chordless `keys` command (Settings group,
  `/keys [show|reload]`) now exposes the file-configured global chords inside
  the TUI: `/keys show` reports the effective palette/help/stash chords plus
  the captured keys-file path, origin (flag/env/default), honest load state
  and one bounded last-diagnostic line (never claiming overrides that are not
  active); `/keys reload` re-reads the startup-captured path (env/flag changes
  need a restart), validates with the existing fail-soft resolver and
  live-swaps the active command table so matching, palette/help listings and
  hints use the new chords immediately. Failures keep the **last good table**
  and post one bounded diagnostic; absent files keep the current chords with
  an informational notice, and a file absent at startup loads on a later
  reload. Files: `src/tui/keyoverrides.ts` (additive reload/describe helpers),
  `src/tui/app.ts`, `src/tui/keymap.ts`, `src/cli.ts` (origin/state capture);
  tests `tests/tuikeys.test.ts` (+3) and `tests/tuiintegration.test.ts` (+1);
  all 21 `tui*.test.ts` suites stay green with no changed listing/frame
  assertions. Remaining: rebinding beyond the three global chords (a per-surface
  conflict model is required) — see the Remaining key-binding surfaces item.

## Shipped 2026-11-08 (wave 23: web role fill tokens, TUI keys auto-reload)

- **Role fill/text token split (web)** — closes the open item of the same
  name. Three decorative fill companions join the token layer —
  `--senior-fill`/`--junior-fill`/`--operator-fill` (inventory 94 → 97) — in
  every palette block with light/dark parity. The role tokens keep their text
  meaning (identity labels, markers; the confidence bar keeps `--junior`);
  avatars, role dots and `.dot-*` backgrounds paint the fills. The default
  palette's fills equal its role tokens (byte-identical default look); the
  accessible contrast/neutral palettes get dedicated fills (dark contrast
  `#3b64c9`/`#1a7a66`/`#666e7c`, dark neutral
  `#575e6a`/`#616874`/`#6b727e`) so white initials/glyphs on every fill clear
  WCAG AA 4.5:1 in both schemes. Files: `web/src/tokens.css`,
  `web/src/style.css`, `web/src/components/settings/RoleEditor.vue`; tests
  `web/tests/tokens.test.ts` (16: fill set/parity, default equality, computed
  white-on-fill AA floors with pair+ratio messages, distinctness) and the
  hermetic `appearance-roles` browser scenario now asserts the rendered dots
  follow the fills in light and dark. Web suite 356/356, build green.
- **TUI keys-file auto-reload (opt-in)** — `tui --keys-watch` /
  `TWO_BROTHERS_TUI_KEYS_WATCH=1` (pinned, startup-captured, never persisted,
  off by default) polls the captured keys file with `fs.watchFile` (500 ms
  interval, 200 ms debounce/coalesce) and applies each detected change through
  the same validated `reloadTuiCommands` path as `/keys reload`: a valid edit
  live-swaps the command table (matching, palette/help listings, status hints)
  with one bounded notice naming the new chords; an invalid/unreadable file
  keeps the last good table with one bounded warning per detected change
  (no repeat spam while unchanged); absence keeps the current chords with an
  informational notice, and a later-created file loads on the next change.
  `/keys show` reports the honest watch state (`on`/`off`/`unavailable`) and
  the watcher is stopped/unwatched on every exit path; without the flag/env
  the default startup frames are byte-identical. Files: `src/tui/app.ts`,
  `src/tui/keyoverrides.ts`, `src/cli.ts`, `src/clihelp.ts`; tests
  `tests/tuikeys.test.ts` (40: catalogue/env, the full 6/6 load-state matrix,
  watch state, defaults, valid/invalid/absent/stop/debounce/uninstallable) and
  `tests/tuiintegration.test.ts` (25: assembled-app last-good auto-reload,
  embedded `unavailable`). Package suite 1 572 tests (1 570 pass, 2
  environment skips); typecheck green. The in-TUI key-binding editor landed
  later in `7834514` (see the Remaining key-binding surfaces item).

## Shipped 2026-11-08 (wave 23: steering, session lineage/rewind, file undo, prompt caching)

- **Mid-run operator steering** — the operator can steer a working
  cooperation cycle instead of only queueing the next task. A steer rides the
  shared context as an ordinary `message` envelope from `user` to `senior`
  (payload `{text}` prefixed with the documented `[[OPERATOR STEER]] `
  marker, dense `seq`, session JSONL included), so no protocol kind/field or
  session-format change exists; the harness drains a bounded in-memory queue
  (8 pending texts of at most 4 000 characters) at every state-machine node
  boundary (after `maybeCompact`) and tool-loop iteration, re-rendering the
  opening transcript inside a tool loop so the in-flight wire conversation
  stays legal for Anthropic/Google. At most 16 steer envelopes apply per run;
  an additive `steering_dropped` runtime event plus the run record's
  `steering_dropped`/`steering_pending` fields keep a cap drop honest, a
  broken drain callback is fail-soft, and nothing is appended after a stop.
  `POST /api/runs/{run_id}/steer` accepts a text only for `running` or
  approval-parked (`waiting`) runs; the web composer exposes **Steer run** /
  `Alt+Enter` and clears the draft only on a 200. Files: `src/harness.ts`,
  `src/runtime.ts`, `src/server.ts`, `src/runevents.ts`, `src/index.ts`,
  `web/src/steering.ts`, `web/src/api.ts`, `web/src/types.ts`,
  `web/src/App.vue`, `web/src/components/Composer.vue`,
  `web/src/shortcuts.ts`; tests `tests/steering.test.ts` (20) and
  `web/tests/steering.test.ts` (6). TUI steering shipped in wave 25
  (`Ctrl+N`); remaining: real-provider validation — the hermetic
  `cooperation-surfaces` browser scenario (`db070f4`) already covers the steer
  acceptance/rejection paths.
- **Session fork + self-contained HTML export** — `POST
  /api/sessions/{name}/fork` and `sessions fork <name> [--at <seq>] [--name
  <new>]` copy a session prefix byte-for-byte into a NEW session file (dense
  `seq` preserved, source untouched), title `<source> (fork)`, local-only
  `parent: {name, seq}` sidecar link, and typed 400/404/409/422/500 errors; a
  fork does not inherit `workspace_id` or copy the runtime-event sidecar.
  `GET /api/sessions/{name}/export?format=html` and `sessions export <name>
  --format html` render one self-contained page (inline CSS, escaped
  payloads, no scripts/links/external URLs; 20 000-char per-payload and
  2 000 000-char document caps with an explicit truncation note), while
  markdown/json output stays byte-identical. Files: `src/sessionfork.ts`,
  `src/sessionsearch.ts`, `src/metadata.ts`, `src/server.ts`, `src/cli.ts`,
  `src/clihelp.ts`; tests `tests/sessionfork.test.ts` (20) plus the HTML
  export cases in `tests/sessionsearch.test.ts` (35); the web session row menu
  ships `Fork session…` and `Export as HTML`
  (forking is unavailable while a run is active). Wave 26 added the transcript's
  **Fork from here…** (`{seq}`) action; the TUI fork surface shipped in
  `3f8367f` — `/fork [--at <seq>] [new-name]` runs this same service on the
  current session and switches the app to the copy through the `/sessions`
  switch machinery, with the source file and sidecar untouched
  (`src/tui/forkcommand.ts`, `src/tui/app.ts`; `tests/tuifork.test.ts`).
  Remaining for this item: none.
- **Session rewind** — `POST /api/sessions/{name}/rewind` (`{turns}` 1–100)
  and `sessions rewind <name> --turns <n>` drop the last N operator turns, so
  a better task can be retyped without a growing context or a new session.
  The kept prefix is rewritten atomically with dense `seq` intact; harness
  context (compaction summaries, repair requests, operator steers, skill/file
  attachment blocks) is never counted as a turn; a compaction summary is a
  hard floor with an honest `stopped_at_compaction`/`stops_before`/`reason`
  clamp; nothing-to-cut is a 200 with `rewritten: false`. The route refuses a
  live run or manual compaction (409) and takes a read CAS against concurrent
  writers; a successful rewrite also clears the session's runtime-event
  sidecar (`sessions/runtime/<name>.jsonl.events.jsonl`) — tool/approval
  history for the removed runs is gone, the kept transcript remains, and the
  response reports `runtime_events_cleared`. Files: `src/sessionrewind.ts`,
  `src/server.ts`, `src/cli.ts`, `src/clihelp.ts`; tests
  `tests/sessionrewind.test.ts` (19). The web transcript offers **Rewind** on
  operator messages (destructive confirmation; blocked while a run is
  active/compacting, and at a compaction floor). The TUI surface shipped in
  `185ece2` — `/rewind [--turns <n>]` (Session group, also in `Ctrl+P`/`?` and
  `tui --help`) runs this same service on the current session after an explicit
  confirmation whose preview names the removed operator turns/envelopes and
  their `seq` range (Cancel preselected, `Esc` cancels with the file
  byte-identical), then clears the removed runs' runtime-event sidecar, reloads
  the session through the `/sessions` switch machinery and reports one bounded
  notice (`src/tui/rewindcommand.ts`, `src/tui/app.ts`;
  `tests/tuirewind.test.ts`, 20). Remaining for this item: none.
- **Run-scoped workspace edit undo** — after a workspace-bound `serve` run,
  the operator can revert exactly the files that run mutated through
  `workspace_write_file`/`workspace_edit_file`/`workspace_delete_file` (shell
  commands, external edits and untracked files are never touched). The run
  captures bounded content-addressed pre/post images under `<sessions>/undo`
  (a restart-resilient session side artifact, never protocol JSONL; one entry
  per file = the net effect; capture is fail-soft and closes in the run's
  `finally`). `GET /api/sessions/{name}/undo/{run_id}` previews every recorded
  file against the live workspace (`applicable`/`created`/`deleted`/
  `changed-since`/`skipped`/`missing` + counts), `POST` applies the reversible
  entries (each file re-classified immediately before it is touched, so a file
  changed since the run is refused, never overwritten) and reports
  `applied`/`refused`/`failed`, and `DELETE` discards the record. Errors: 404
  unknown session/record, 409 a still-active in-memory run or an unusable
  record (corrupt/oversized/unsupported version/its workspace no longer
  registered), 422 store IO. The web workspace shows **Undo file changes…**
  for the newest completed run of the selected session (hidden with an honest
  notice on 404, unavailable while a run is live or a compaction is in
  flight) with a per-file preview/apply dialog. Files:
  `src/workspacehistory.ts`, `src/workspace.ts` (capture seam),
  `src/server.ts`, `src/index.ts`, `web/src/runUndo.ts`,
  `web/src/components/RunUndoDialog.vue`, `web/src/api.ts`, `web/src/App.vue`,
  `web/src/types.ts`; tests `tests/workspaceundo.test.ts` (28),
  `tests/serverundo.test.ts` (8), `web/tests/runUndo.test.ts` (12).
  **Closed in wave 26 (2026-11-08):** bounded retention plus orphan-blob GC,
  POSIX mode restoration (best-effort ownership), and a CLI `sessions undo`
  preview/apply/discard surface. A TUI undo surface is still absent because TUI
  runs do not capture.
- **Anthropic prompt caching + honest cache accounting** — every Anthropic
  Messages request carries up to three `cache_control:{type:"ephemeral"}`
  breakpoints (merged system prompt, last tool definition, newest conversation
  turn), so the repeated prefix of a cooperation cycle is read from the
  5-minute prompt cache on the 2nd..Nth call; multi-call runs save latency and
  input cost, a single-call run pays the write premium, and prompts below the
  model's cache minimum ignore the markers. No flag/setting; OpenAI-compatible
  and Gemini bodies are byte-identical. `cache_read_input_tokens` →
  `cached_tokens` makes the existing `cache N%` footer meaningful (writes are
  not hits; absent reports stay 0). Files: `src/provider.ts`; tests
  `tests/anthropiccache.test.ts` (9) with the intentional wire change pinned
  in `tests/adapters.test.ts`/`tests/thinkingpassback.test.ts`. Remaining:
  real-model cache-hit evidence and `ttl`/opt-out (cached-input pricing shipped
  in wave 24, `3c37a31`).

## Shipped 2026-11-08 (wave 24: serve config-derived auto-compaction, work-mode warning)

- **Shipped in wave 24 — `serve` config-derived auto-compaction (medium
  finding, verified 2026-11-08)** — `two-brothers serve` accepts `--compact`,
  `--compact-threshold <chars>`, `--compact-threshold-tokens <n>`,
  `--compact-keep-recent <chars>` and `--context-window` (plus the
  `TWO_BROTHERS_COMPACT*` env vars) but its runs never receive the resulting
  compaction settings: only the manual `POST /api/sessions/{name}/compact`
  route falls back to the resolved config, so the documented proactive
  auto-compaction never fires on the primary (serve/web) surface. Evidence and
  a decision-complete fix sketch (one shared `compactionSettingsFromConfig`
  helper used by `run`/`chat`/`tui`/`serve`, explicit `ServerOptions`
  still winning) are in `.tmp/research/wave24-proposals.md` §A1: the A/B probe
  `.tmp/research/probe-serve-auto-compact.mjs` reports config-only
  `{envelopes: 5, summaries: 0}` vs an explicit `compaction` option
  `{envelopes: 4, summaries: 1}`, and a real
  `serve --compact-threshold 200` run produced a session with 0 summaries
  while the identical CLI `run` produced 1. Not fixed here. Shipped in wave 24:
  `serve` now derives the same settings, see `src/server.ts` and
  `docs/cli-reference.md`.
- **Shipped in wave 24, refined — explicit `work` mode without a workspace is
  tool-less** (medium finding, verified 2026-11-08) — the CLI has no workspace
  surface (`--workspace` is TUI-only; `serve` is the workspace-bound path), so
  a `run --mode work` gives the junior an empty tool belt while the senior's
  review/decision can still accept a fabricated deliverable as verified. Live
  evidence: `.tmp/livecheck/wave23/REPORT.md` §S2 / finding F1 — against LM
  Studio `lfm3-1.7b`, the run exited 0 with the deliverable "Created
  /workspace/hello.txt …", the review verdict `accept` and the decision "File
  creation verified and accepted", yet no file existed and no tool was called.
  The harness now emits one stable `result.warnings` entry
  (`WORK_MODE_NO_WORKSPACE_WARNING`) when requested/effective mode is `work`
  and no workspace is bound (not for `auto`, `consult`, or a bound workspace);
  CLI/serve/TUI surfaces print/carry it through the existing warning paths.
  `cli.ts::workModeWithoutToolsWarning` remains the stable predicate helper.
  Tests: `packages/harness/tests/harness.test.ts`,
  `packages/harness/tests/cli.test.ts`; docs: `docs/cli-reference.md` §Modes.

## Shipped 2026-11-08 (wave 25: crash-torn resume, TUI steering, persisted compaction, signals, tab title)

- **Crash-torn session resume (F3)** — `SessionStore.load` ignores only a
  malformed **final** JSONL fragment in memory and reports it once;
  `--resume` repairs the file atomically (temp file + rename, or truncation to
  the last complete line) before appending, keeping dense `seq`. Interior
  corruption remains a typed `SessionError`, destructive rewind keeps the
  strict reader, and `sessions`, `show`, `search`, export and the server's read
  routes never rewrite. The search document carries additive
  `recovered`/`dropped_bytes`; CLI/TUI resume prints one bounded warning. Files:
  `src/session.ts`, `src/sessionsearch.ts`, `src/server.ts`; tests
  `tests/session.test.ts` (12), `tests/sessionsearch.test.ts` (36) and
  `tests/sessionapi.test.ts` (10). See `docs/cli-reference.md` → “Sessions”.
- **TUI steering** — `Ctrl+N` (also the `Ctrl+P` palette's **Steer the running
  turn** row) queues composer text for the running turn at its next step; at
  most 4 000 characters and 8 pending texts; blank/oversized/full-queue inputs
  are refused, the draft clears only on acceptance, and the copy distinguishes
  a queued steer from still-pending leftovers (an applied steer appears in the
  transcript). `Enter` while a turn runs keeps its
  refusal and names the chord. Files: `src/tui/steering.ts` (new),
  `src/tui/app.ts`, `src/tui/keymap.ts`; tests `tests/tuisteering.test.ts` (8),
  `tests/tuikeymap.test.ts` (19) and `tests/tuiintegration.test.ts` (27). See
  `docs/keyboard.md` → “Steering a running turn”.
- **Persisted compaction settings** — the top-level `compaction` section of
  `sessions/settings.json` (`threshold_chars`, `threshold_tokens`,
  `keep_recent_chars`, `context_window`) is served additively by
  `GET /api/settings` and accepted by `PUT`; the web Settings → Advanced
  **Auto-compaction** card edits it. Precedence: `ServerOptions.compaction` >
  explicitly-set non-zero CLI/env field > persisted > absent; `0` = off/unknown.
  Files: `src/settings_store.ts`, `src/server.ts`, `src/config.ts`,
  `src/index.ts`, `web/src/compactionSettings.ts` (new), the Advanced card;
  tests `tests/settings.test.ts` (42), `tests/serverbase.test.ts` (15) and
  `web/tests/compactionSettings.test.ts` (12). See `docs/cli-reference.md` →
  `serve` and `GET/PUT /api/settings`.
- **Cooperative CLI cancellation** — `SIGINT`/`SIGTERM` during `run`/`chat`
  abort the turn, wait a bounded cleanup, then exit (`SIGINT` = 130,
  `SIGTERM` = 143, POSIX `SIGHUP` = 129); a second signal force-exits.
  `serve` joins shutdown on `SIGHUP` too (idempotent; no second-signal force
  path). Machine stdout stays clean and an idle `chat` Ctrl+C is unchanged.
  Files: `src/turnsignal.ts` (new), `src/cli.ts`, `src/shell.ts`; tests
  `tests/cliwiring.test.ts` (+8) and `tests/serveshutdown.test.ts`. See
  `docs/cli-reference.md` → “Signals”.
- **Web tab title** — `▶` running/queued, `!` waiting, `… (failed)`, `(N)`
  unread without a selection, plain `Two Brothers` default; sanitized and
  capped at 120 characters. Files: `web/src/tabTitle.ts` (new),
  `web/src/App.vue`; tests `web/tests/tabTitle.test.ts` (16). See
  `docs/quickstart.md` → step 4.

## Shipped 2026-11-08 (wave 26: browser coverage, TUI clipboard/attention/editor, undo lifecycle, fork-from-here, hardening, doctor MCP, preset windows)

- **Browser E2E for the wave-25 web surfaces** — two hermetic scenarios close
  the coverage gap without a product-source change: `tab-title` (running
  `▶`, real-approval `!`, plain after completion, and the unread/selection
  rules; the full matrix including queued/`(failed)` stays unit-covered) and
  `settings-advanced` (the Auto-compaction card's four inputs, effective/source
  lines, inline validation blocking Save, one PUT, persistence and reload).
  Files: `e2e/run.mjs`, `e2e/fixtures/scripted-server.mjs` (and README). See
  `docs/testing.md`.
- **TUI clipboard and terminal attention** — `Ctrl+X` copies the newest
  committed decision (or newest completed senior reply) as plain text, native
  clipboard first with an OSC 52 fallback and an honest route-specific notice.
  The OSC 0 title carries `Two Brothers — <session> · working|approval|done|failed`,
  is restored on every exit path, and a parked approval emits one OSC 9/BEL
  notification (tmux DCS passthrough inside `tmux`). Files:
  `src/tui/clipboard.ts`, `src/tui/copytext.ts`, `src/tui/attention.ts` (new),
  `src/tui/terminal.ts`, `src/tui/app.ts`, `src/tui/keymap.ts`; tests
  `tests/tuicopy.test.ts` (18), `tests/tuiattention.test.ts` (11) and
  `tests/tuiintegration.test.ts`. See `docs/keyboard.md` → “Copying and
  terminal attention”.
- **TUI external editor** — `Ctrl+G` opens the draft in `$VISUAL`/`$EDITOR`
  (Windows notepad fallback, POSIX refusal), resolves an absolute executable,
  refuses workspace binary planting, spawns without a shell, caps the read-back
  at 256 KiB, normalizes BOM/CRLF/final newline, and restores the terminal on
  every path. Idle-only. Files: `src/tui/externaleditor.ts` (new),
  `src/tui/terminal.ts`, `src/tui/app.ts`, `src/tui/keymap.ts`; tests
  `tests/tuiexternaleditor.test.ts` (20). See `docs/keyboard.md` → “Compose and
  send”.
- **Undo lifecycle** — bounded retention (newest 20 per session, 30-day age),
  orphan-blob GC with shared-blob survival, POSIX mode restoration
  (best-effort ownership), and
  `sessions undo <name> [--run <id>] [--apply|--discard] [--json]` previewing by
  default; `DELETE` returns additive `blobs_removed?`/`gc_diagnostics?`. Files:
  `src/workspacehistory.ts`, `src/server.ts`, `src/cli.ts`, `src/clihelp.ts`;
  tests `tests/workspaceundo.test.ts` (42), `tests/serverundo.test.ts` (9),
  `tests/sessionscommands.test.ts` (18). See `docs/cli-reference.md` →
  `sessions undo` and “Run-scoped file undo”.
- **Web Fork from here…** — an operator bubble sends `{seq}` to the existing
  fork route and opens the new session; the source stays byte-identical, the
  lineage link and `<source> (fork)` title are unchanged, and the action is
  unavailable while a run is live. Files: `web/src/sessionFork.ts`,
  `web/src/components/ChatView.vue`, `web/src/App.vue`; tests
  `web/tests/sessionFork.test.ts` (9). See `docs/quickstart.md` → step 7.
- **Session-recovery hardening** — the torn-tail repair is a full
  `{size, mtimeMs, ino}` compare-and-swap before rename (mismatch throws a
  retryable `SessionError` and leaves every byte intact), and a fork of a
  torn-tail source copies only the complete-line prefix byte-exactly; interior
  corruption still fails 422. Files: `src/session.ts`, `src/sessionfork.ts`;
  tests `tests/session.test.ts` (14), `tests/sessionfork.test.ts` (23),
  `tests/sessionapi.test.ts` (11).
- **Doctor MCP config + MCP env wiring** — `doctor` gains a read-only
  `mcp-config` check (unset = skip, invalid = bounded warn, valid = pass with
  sorted server names; never starts a server or prints spec values), and
  `TWO_BROTHERS_MCP_CONFIG` is now honored by `run`/`chat`/`tui`/`serve`/
  `--dry-run` (flag > env, blank = not configured). Files: `src/doctor.ts`,
  `src/clihelp.ts`, `src/cli.ts`; tests `tests/doctor.test.ts` (45),
  `tests/cliergonomics.test.ts` (48).
- **Per-preset context windows** — provider presets gain additive
  `context_window` (positive safe integer; 0/absent = unknown), validated on
  GET/PUT/POST and preserved across unrelated saves. Compaction precedence:
  explicit `ServerOptions.compaction` > run-level flag/env > persisted >
  smaller of the two resolved preset windows, reported honestly as
  `source: "preset"`. Settings → Providers gains the labelled input. Files:
  `src/presets.ts`, `src/settings_store.ts`, `src/config.ts`,
  `src/runtime.ts`, `src/server.ts`, the web provider/compaction model and
  `ProvidersSection.vue`; tests 143 backend + 45 web focused. See
  `docs/quickstart.md` → step 3 and `docs/cli-reference.md` → `GET/PUT
  /api/settings`.

## Shipped 2026-11-09 (wave 27: session directory layout)

`src/sessionlayout.ts` adds the opt-in project/session directory store
(`<project>/<stem>/session.jsonl` + `meta.json` + `events.jsonl`), a compat
reader for the legacy flat layout, and `sessions migrate` (copy-first,
workspace-grouped, idempotent, conflict-reporting). The server materialises a
session directory before the run manager persists its first event; metadata,
runtime sidecars, the TUI picker, search/export, fork/rewind and the web API
all follow both layouts. Flat stores remain the default until migrated; the
public session name and envelope bytes are unchanged. Tests:
`sessionlayout`, `serverlayout`, `sessionsmigrate`.

## Shipped 2026-11-09 (wave 28: settings schema versioning)

`sessions/settings.json` now carries a top-level `"version": 1` on every write
(`SETTINGS_SCHEMA_VERSION`) and exposes it additively as `schema` on
`GET /api/settings` as `{version, supported, writable}`. A legacy v0 file reads
exactly as before and normalizes on its next save; invalid/negative/string
versions read fail-soft and normalize too; unknown top-level sections survive a
v0/v1 write. A document from a newer release stays readable (known sections and
`GET` keep working) but every settings write refuses with
`SettingsSchemaVersionError` (HTTP 409 from the server's settings write routes)
instead of downgrading it. An existing-but-unreadable document additionally
reports `readable: false`/`reason`, reads fail-soft, and refuses every write
with `SettingsReadOnlyError` (HTTP 409) without touching its bytes.
Tests: `tests/settingsschema.test.ts` (new), `tests/settings.test.ts` and
`tests/server.test.ts`. See `docs/cli-reference.md` → `GET/PUT
/api/settings`, `docs/session-storage.md` → "Settings file schema" and
`docs/troubleshooting.md`.

Also shipped in wave 28:

- **Spill retention** — `SpillStore.stats()`/`prune()`, `two-brothers spill
  stats|gc --older-than <n>m|h|d [--dry-run] [--json] [--force]`, and the
  opt-in `serve --spill-retention-days <n>` startup pass. The gc pass takes
  the store's single-writer lock and deletes only validated regular spill
  files strictly older than the cutoff.
- **Line-ranged `workspace_read_file`** — optional 1-based `offset` and
  `limit` page through a large file with bounded memory; results add
  `lines`/`total_lines`/`eof`/`next_offset`, while calls without either keep
  the historical byte-identical head+tail result. A page that clips its first
  line keeps `next_offset` on that line and adds `next_char_offset`, passed
  back as `char_offset` to recover the rest of the line and then the following
  lines; `eof` stays honest and no surrogate pair is split.
- **Advisory repeat-tool guard** — ported from deepseek-harness's
  `repeat-tool-reminder` (MIT); identical consecutive calls get a gentle
  reminder at 3 and detailed reminders at 5/8, appended only to the
  model-facing tool result. `TWO_BROTHERS_REPEAT_GUARD=off` disables it.
- **Workspace instructions** — workspace-bound runs load root-level
  `AGENTS.md` then `CLAUDE.md` (bounded, deduped, quote-neutralized, framed as
  untrusted project guidance) into a `## Workspace instructions` prompt
  section; `TWO_BROTHERS_PROJECT_INSTRUCTIONS=off` disables it.
- **Web message quotes** — assistant/operator bubbles gain a selection-aware
  `quote` action that appends a capped Markdown blockquote to the current
  unsent composer draft, never replacing it or submitting.

Wave 28 review hardening (same release): a symlink/junction spill root is
refused instead of followed (a same-user swap during a pass is outside the
check); a failed writer-lock write removes only the file it created, and
reclaim/release compare file identity plus a per-acquisition nonce so racing
writers cannot delete each other's lock; an existing unreadable `settings.json`
reads fail-soft but refuses writes with 409; a character-clipped
`workspace_read_file` line continues through `next_offset` plus a
`next_char_offset` relative to it, and every page advances at least one whole
code point; session deletion
requires a writable settings document and refuses with 409 under a
future-version or unreadable one (keeping the session); `spill stats` rejects
gc-only flags; `spill gc` human output reports stale temp files with the
correct dry-run wording; and the startup spill retention runs after a
successful bind.

Deferred follow-ups: a settings backend choice (JSON now, optional
`node:sqlite`), session-format version headers plus frozen adjacent
migrations, optional compression, projection caches for large corpora,
optional per-cwd grouping for unlinked sessions (the current directory layout
uses `_global`), and a migration backup/rollback helper.

## Shipped 2026-11-10 (wave 29: permission presets, prompt rewrite, live cache)

- **Permission presets in TUI and Web** — deepseek-harness-style named presets
  now sit over the existing persisted `approval_policy.mode`; the mode remains
  the only enforcement/wire value. `read-only` → `readonly`, `ask` (Always
  ask) → `ask`, `workspace-write` → `edits`, `danger-full-access` → `allow-all`;
  `custom` is derived-only for a future unmatched value. `PermissionPreset` /
  `PERMISSION_PRESET_INFO` / `normalizePermissionPreset` live in
  `packages/harness/src/permissions.ts`; the web mirror is
  `web/src/approvalPolicy.ts`. The TUI `/permission` dialog and buttons now
  speak presets (legacy mode names stay accepted), `/settings` shows the
  effective preset and gains a **Permissions…** action, and the web Settings
  section is renamed **Permissions** with preset cards, the stored mode named
  on each card, the inline full-access warning, an `initialSection` deep-link,
  and a clickable composer permissions seat. No protocol/PUT change: the API
  still accepts the four modes only.
- **System prompts optimized** — `shared/prompts.json` (and the packaged copy,
  byte-identical) now states the actual fixed cycle (consult/delegation →
  proposal/deliverable → review → decision), the payload-only contract, the
  required numeric `confidence`/array types, the review `points` revision
  path, decision `dissent`/`accepted_proposals`, and one coherent reply
  format: one JSON object, a fenced JSON block accepted (removing the old
  "no markdown wrappers" vs fenced-example contradiction). Tool headings and
  payload examples stay code-owned; the base file intentionally contains no
  literal fenced JSON block so node-kind inference cannot confuse a
  file-provided block with the generated example (wave 30 moved the example to
  the user turn; `e2e/faults.ts` reads the structural `Requested payload:`
  marker first).
- **Live cache percentage** — an additive `usage` runtime/stream event is
  emitted after every cooperation node, before `run_end` (same counters as the
  terminal event). `RunManager` folds it into the live run record, the web
  footer shows tokens/cache % while a run works or waits, and the TUI status
  bar/side panel/result line show `cache N%` (clamped; writes are never
  counted as hits). `usage.prompt_tokens` is the family-normalized prompt
  total (Anthropic: uncached + read + written; Gemini: prompt count;
  OpenAI-compatible omits it because input already includes cache reads), so
  the percentage is `cached / prompt_tokens` rather than the old
  `cached / input_tokens` that inflated Anthropic/Gemini and could exceed
  100%; `cache_write_tokens` is shown as `write N` when billed. Anthropic's
  three `cache_control` breakpoints and the provider-family cache accounting
  are unchanged.

Tests: `tests/approvalmodes.test.ts` (+3 preset tests),
`tests/tuiapprovalmodes.test.ts` (7, presets + `/settings` link),
`tests/harness.test.ts` (live usage event), `tests/runtime.test.ts` (live
record usage), `tests/prompts.test.ts` (payload-format/no-fence contract),
`web/tests/approvalPolicy.test.ts` (+4 preset tests),
`web/tests/composerStatus.test.ts`, `web/tests/permissionsUi.test.ts` (4
source-level wiring assertions), `web/tests/usageCache.test.ts` (4
family-normalized percentage tests). See `docs/cli-reference.md` → Approval modes,
`docs/quickstart.md`, `docs/troubleshooting.md` → Permissions/Tokens and
prompt cache, and `docs/keyboard.md`.

## Shipped 2026-11-12 (wave 30: kind-stable system prompts for cache reuse)

The per-node few-shot payload block moved from the system prompt onto the
request's transcript user turn. `REPLY_FORMAT_MARKER` (`Requested payload:
<kind>`), `replyFormatBlock` and `withReplyFormat` live in
`packages/harness/src/harness.ts` and are exported for embedders. With the same
role, tool belt, skills and workspace instructions, consult → review → decision
now sends a byte-identical system prompt, so OpenAI/DeepSeek implicit caching
and Anthropic's system breakpoint can reuse the prefix. A different belt (the
senior's verify slice vs. its empty-belt decision call) still starts a new
prefix. The block rides on the opening transcript turn; in tool loops it stays
there while tool results follow, and `DELEGATION_DIRECTIVE` remains the final
suffix of the junior work request. On a repair re-ask the block is appended to
the repair instruction itself, closest to the requested reply. `e2e/faults.ts`
parses the last structural marker first and keeps the old
system-fence/transcript fallbacks. Tests:
`tests/payloadrepair.test.ts` (strict-valid block, no system fence,
non-mutating/replacing helper, marker-collision and directive preservation,
one system prompt per role with the same belt, repair-tail coverage); focused
suites plus the full package suite, CLI E2E and fault injection.

Also shipped in wave 30:

- **Failed-run partial usage** — a non-abort harness failure now carries the
  merged usage of the provider calls that already succeeded as a non-enumerable
  `usage` property (`HarnessRunFailure` / `runFailureUsage`), and
  `RunManager` folds it onto the failed record before `run_error`/`run_end`.
  Failed runs therefore keep real spend/cache evidence on the live record,
  in the terminal event, and after a sidecar-rebuild restart; a failure before
  any call still reports zeros, never invented numbers. Tests:
  `tests/graph.test.ts`, `tests/runtime.test.ts`, `tests/server.test.ts`.
- **Full-access risk confirmation (web)** — selecting Full access in Settings →
  Permissions no longer switches immediately. A deepseek-style confirmation
  panel requires the acknowledgement checkbox before `allow-all` is emitted;
  Cancel keeps the previous preset. The TUI keeps its explicit-button plus
  warning-toast flow, and a typed `/permission danger-full-access` remains
  explicit consent. Tests: `web/tests/permissionsUi.test.ts` (source-level
  confirmation wiring), web suite/build.

## Shipped 2026-11-12 (real `auto` + Senior solo decision)

Todo item 4 is shipped: `auto` is no longer a consult alias. The owner-approved
design (`.tmp/research/auto-solo-design.md`, six owner decisions recorded in
its §10) landed as model-declared routing with deterministic harness
guardrails:

- **Routing** — a new `senior_route` entry node runs ONLY when the mode is
  `auto`: one plain senior call requesting the code-only `route` payload
  `{route: "solo"|"consult"|"work", reason}` (strict schema, relaxed strict
  parse, exactly one repair re-ask). An unparseable route fails closed to
  `consult` with ONE warning (exit 0); a provider failure fails the run
  normally with usage attached. Guardrail G1 downgrades work→consult when no
  workspace is bound (recorded in the marker, the event and a warning); G2
  always honors solo (bounded by the consult belt); G3 routes once per run
  and consumes no rounds; G4 leaves operator precedence unchanged.
- **Solo** — `senior_route → senior_solo → END`: the senior answers alone on
  its consult belt (helpers kept, the built-in mutations and `todo_write`
  filtered; tool-less configs keep the exact plain path), bounded by
  `MAX_CONSULT_TOOL_ITERATIONS`. The code-only `SOLO_DECISION_DIRECTIVE`
  forbids claiming unperformed work. Legal per PROTOCOL.md §5 ("decide on its
  own"); zero protocol/schema/prompts.json changes.
- **Recording** — the route WHY rides a `[[AUTO ROUTE]] <route> — <reason>`
  marked message envelope (compaction/steer convention), the additive
  `auto_route` runtime event, `HarnessResult.autoRoute`, the CLI `--json`
  `auto_route` key, and the run record's additive `route`/`route_reason`
  fields (derived from the persisted event, so they survive a sidecar
  rebuild; `mode` keeps the requested `auto`).
- **Surfaces** — `/mode` accepts `auto` in chat/TUI/web/base commands;
  command frontmatter may pin `auto`; the web projects the marker as a
  neutral "Auto · Senior chose …" activity (the runtime event covers the
  live window and is shadowed once the envelope lands), the solo decision
  renders through the existing highlighted decision row, and the composer's
  Auto copy is truthful. Rewind excludes the marker in both the backend and
  the web mirror, so cuts never land mid-cycle.
- **Byte-stability** — explicit consult/work runs never enter routing; the
  `tests/modebytes.test.ts` golden suite (captured on the pre-change tree)
  pins their full provider requests, transcripts and envelope logs. The mock
  provider is UNCHANGED (PROTOCOL.md §11): mock auto deterministically
  demonstrates the fail-closed consult path; solo demos use scripted
  providers (the `auto-solo` browser scenario).

Tests: `tests/autoroute.test.ts` (31), `tests/solo.test.ts` (24),
`tests/modebytes.test.ts` (12), server/runtime/CLI/TUI/web extensions and the
`auto-solo` browser scenario. No new runtime dependencies.

## Shipped 2026-11-12 (CI red window: hermetic replay, watcher, smoke gate)

- **Ubuntu CI red window closed (runs 80–89)** — the hermetic
  `e2e/server-prompt-audit` replay check assumed a fixed decision + `run_end`
  tail, but c6e41b4's additive `usage` runtime event also lands for the decision
  node (tail decision → usage → run_end); the check now anchors on the decision
  frame and asserts the whole persisted tail replays verbatim after `?after=`.
  A pre-existing `tests/tuikeys.test.ts` watcher race (a keys-file write issued
  in the same tick as `fs.watchFile` could become libuv's asynchronous stat
  baseline under parallel `node --test` load) waits for the baseline before the
  first mutation. The offline smoke gate now runs the hermetic server E2E
  (`node e2e/run.ts` from `packages/harness` with
  `TWO_BROTHERS_E2E_BASE_URL=http://127.0.0.1:9/v1`, restored afterwards), so
  the live-model suites skip and the server-status/prompt-audit suites run; the
  regression that only the ubuntu matrix could see now fails in the offline
  smoke gate too. Files: `packages/harness/e2e/server-prompt-audit.ts`,
  `packages/harness/tests/tuikeys.test.ts`, `scripts/smoke-test.ps1`; docs
  `docs/testing.md`, `packages/harness/e2e/AGENTS.md`, `scripts/AGENTS.md`.

## Shipped 2026-11-13 (models.dev catalog browse/import)

Todo item 5 is shipped: Settings → Providers → **Browse models.dev…** reads the
public catalog through two read-only routes — `GET /api/models-dev/providers`
(bounded summaries, ≤ 400) and `GET /api/models-dev/providers/{id}` (≤ 300
models with a per-model resolved wire family) — and prefills the existing
Add-provider form. The browse routes write nothing and no new write route
exists; saving still goes through `POST /api/providers`.

What landed, as recorded behavior:

- **One shared download.** `src/modelcatalog.ts` owns one compact index built
  per successful fetch (the raw ~6 MB document is dropped) and serves it to
  `/api/model-efforts` and both browse routes. Cache: 1 h TTL, 60 s failure
  back-off, 10 s timeout, single-flight, stale-on-error (`source:"stale"` plus
  `upstream_error`), payload guards; every failure is fail-soft.
- **Curated fallback.** With no snapshot (offline, first fetch failed, or
  `TWO_BROTHERS_MODEL_EFFORTS=off`) the summary is a `200 source:"curated"`
  view built from `seedPresets()` — no shipped snapshot — and a detail id that
  exists only in the live catalog answers `503 catalog-unavailable`. The UI
  labels the fallback.
- **Wire-family inference** (`inferProviderKind`/`inferModelKind`): explicit
  `type` → SDK `npm` markers → id markers; proprietary protocols rejected
  (`bedrock`/`cohere`/`vertex`/`azure`/`cloudflare`/…); unknown npm guessed
  OpenAI-compatible with a visible `guessed` source.
- **Mixed-family split (OpenCode Go).** The detail exposes each model's
  resolved `kind`, `mixed_family` and per-model `base_url`; the dialog groups
  models by family, imports one family at a time, suffixes a secondary
  family's suggested name (`opencode-go-anthropic`, `-google`) and never
  offers a protocol we do not speak.
- **Import = prefill only.** The dialog preselects NO models (owner decision
  §15.6): explicit **Select all** / per-model toggles choose the import, and an
  empty selection is refused with an inline notice. The Add card gains one
  field — **Context window (tokens)** in Advanced — prefilled with the smallest
  positive window of the selection; the operator presses **Add provider** as
  before. No key is ever requested or supplied by the catalog.
- **`catalog_id` provenance** (owner decision §15.5). Imported presets store
  the catalog provider id (additive, invisible field; `POST`/`PUT` accept it
  and `PUT` clears it), so `/api/model-efforts` keeps resolving after a rename;
  manual/legacy presets resolve exactly as before through the name/alias path.
- **Tests** are hermetic: `tests/fixtures/models-dev.json`, an extended
  `tests/modelcatalog.test.ts` and a `models-dev catalog` section in
  `tests/server.test.ts` (route shapes, one-fetch sharing, curated/400/404/503
  mapping, settings byte-identical, no key material, `catalog_id` flows), plus
  `web/tests/modelsDev.test.ts`, `web/tests/modelsDevWiring.test.ts` and
  `web/tests/providerSettings.test.ts` additions. The follow-up hermetic
  `settings-provider-catalog` browser scenario intercepts the catalog routes and
  covers browse/import/save, role selection, missing provider URLs and
  model-level URL fallback; it is registered in `e2e/scenario-registry.mjs`.
- No new runtime dependency, no protocol/schema/`typescript/` change, no new
  write route, no automatic save or background sync, no shipped snapshot.

## Shipped 2026-11-13 (declarative plugin bundles)

A plugin can now be **data instead of code**: `plugins/<name>/plugin.json`
declares a slash-command directory and/or a skills root that the existing
discovery engines consume, and nothing inside a bundle directory is ever
imported or executed on load/activation. Sources: `src/pluginbundle.ts`
(`discoverPluginBundles`, `loadPluginBundle`, `bundleSkillRoots`,
`mergeBundleSkills`, `mergeBundleCommands`), manager integration in
`src/plugins.ts`; tests: `tests/pluginbundle.test.ts`.

- **Manifest contract.** `plugin.json` ≤ 64 KiB, a JSON object whose `name`
  matches `^[a-z0-9_-]+$` and the directory name; optional `description` /
  `version` (reported verbatim by the API). `commands` / `skills` are
  bundle-relative `./` paths, resolved and **realpath-confined** to the
  bundle directory — absolute paths, `../` traversal and escaping symlinks
  fail the bundle; missing/non-directory targets are info diagnostics.
  Code-plugin runtime fields (`tools`, `hooks`, `mcpServers`/`mcp_servers`,
  `options`, `register`, `configSchema`) are info diagnostics and ignored;
  unknown fields are ignored silently.
- **No execution.** Loading parses the manifest with `JSON.parse` only; a
  bundle cannot register tools, hooks, MCP servers or per-plugin options and
  takes no `register(ctx)` — proven by a side-effect-marker test.
- **Commands** are namespaced `<bundle>:<command>` and reuse the command
  engine unchanged (literal expansion, `argument-hint`, `mode` override on
  run submission); `matchCommand` accepts one optional colon segment.
  **Skills** ride with bundle roots after the operator roots, so an operator
  skill shadows a same-named bundle skill; role scoping and `<skill>`
  invocation delivery are the existing `skills.ts` behavior.
- **Caps and collisions, fail-soft.** Bundle markdowns (command templates,
  `SKILL.md`) over 64 KiB are skipped with a diagnostic; the bundle stays
  active. A code plugin wins a same-name bundle collision (the bundle is
  skipped with a diagnostic).
- **Surfaces.** `PluginManager` loads/reloads bundles with the code plugins;
  `GET /api/plugins` gains the additive `kind` (`"code"`/`"bundle"`, bundle
  entries also carry `version`) and bundle load notes ride the existing
  additive `diagnostics`; `GET /api/skills` / `GET /api/commands` include the
  bundle contributions and run submission expands `/bundle:command` tasks;
  CLI (`run`/`chat`) and the TUI fold bundle skills/commands into their
  catalogs with `--verbose` bundle counts. No protocol/session-envelope
  change, no web source change, no new runtime dependency.

## Shipped 2026-11-19 (Gemini tool-schema whitelist widening)

- **Shipped 2026-11-19 — Gemini tool-schema whitelist widening (provider,
  non-blocker; `eb7ec74`)** — noted 2026-11-18 during the
  `additionalProperties` 400 hotfix (shipped as the `geminiSafeSchema`
  whitelist in `packages/harness/src/provider.ts`; the earlier citation
  `52f7359` was a pre-rebase lane SHA, not on `main`): the whitelist had kept
  only the fields of the Gemini `Schema` proto
  (`type/format/description/nullable/enum/maxItems/minItems/properties/
  required/items`), so keywords the proto *does* support (`anyOf`, `pattern`,
  `minLength`/`maxLength`, `minimum`/`maximum`) were dropped and tool
  parameter hints degraded to unconstrained on the Gemini path (requests
  succeeded; validation hints weakened). The widening keeps exactly those six
  keywords (`anyOf`, `pattern`, `minLength`, `maxLength`, `minimum`,
  `maximum`) while everything else stays byte-stable; values still pass through
  unchanged (no reshaping, coercion or reordering), unsupported keys
  (`additionalProperties`, `$schema`, `$ref`) are still dropped, and the same
  whitelist recurses into `properties`/`items`/`anyOf`. Tests:
  `packages/harness/tests/adapters.test.ts`.

## Open items (deferred)

- **OAuth-only subscription sign-in (large)** — GitHub Copilot, OpenAI Codex
  (ChatGPT Plus/Pro) and the Kimi Code managed login use OAuth/device-code
  flows and token refresh, not a static API key. Supporting them means a login
  flow, a refresh-locked token store and provider-specific request headers;
  the subscription seeds deliberately cover API-key plans only.
- **Per-turn prompt-cache statistics** — pi's `cache-stats.ts` exposes
  per-turn cache-miss/write stats beyond the run total. **Shipped slice
  (feat/usage-by-role, additive):** every provider request's usage is
  attributed to the acting role and node kind — `PromptAuditEntry.usage`,
  `HarnessResult.usageByRole`, the display-only `call_usage` runtime event, the
  `--json` `usage_by_role` key, the human per-role split block(s) and the
  `--verbose` per-call token segment — so a cache read/write is attributable to
  a node and tool belt, and the run total is split Senior vs Junior with each
  role's own family normalization. **Follow-up shipped (feat/usage-surfaces,
  additive):** `RunRecord`/`GET /api/runs[/{id}]` and the terminal `run_end`
  event carry `usage_by_role` (`{senior, junior}`; omitted for a pre-feature or
  untracked run, and rebuilt by summing the sidecar's `call_usage` events when
  the terminal event has no split, so old sessions stay merged-only), and the
  web UsageFooter + `/status` dialog and the TUI Ctrl+B status panel render the
  Senior/Junior split with each role's tokens in/out and cache reads/writes.
  The status bar, footer tips, keymap and machine CLI outputs are unchanged.
  **Follow-up shipped (feat/usage-followups, additive):** per-role cost is
  estimated from each role's own model and split counters — a `cost` segment on
  the human per-role split lines and the additive `cost_by_role` key in
  `--json` (absent unless at least one role's model is priced; the merged
  `cost` keeps its single-model rule and stays `null` on a mixed-model run), and
  the derived cache-miss count (prompt minus cache reads, shown only when the
  role recorded a cache read) is displayed in the CLI split lines, the web
  usage footer and `/status` rows, and the TUI Ctrl+B per-role rows without a
  new wire field. **Follow-up shipped (feat/role-cost-surfaces, additive,
  commit `5593274`):** each measured `usage_by_role` half on the terminal
  `run_end` and on `RunRecord` now carries its own model identity (`model` and
  `family`, attached at the harness attribution seam; omitted for a
  mock/untracked provider, a blank model or old data), and the record derives
  the additive `cost_by_role` = `{senior, junior}` with the shared
  `cost.ts::estimateRoleCostsFromSplit` (a null half for an unmeasured or
  unpriced role; the key is omitted entirely when no half is priced). The web
  usage footer and `/status` rows and the TUI Ctrl+B `SENIOR USE`/`JUNIOR USE`
  rows therefore show each role's own cost when priced and keep today's
  merged/split bytes otherwise; a sidecar-rebuilt record recovers the persisted
  identity and re-derives the cost. The pinned `call_usage` event, the merged
  `usage`/`cost`, the CLI surfaces (its `--json` `cost_by_role` is unchanged)
  and the status bar, keymap and footer tips are untouched.
  **Remaining:** a failed run's per-role split
  is not attached to the thrown error (the live/rebuilt record still carries
  the calls it measured), and pi's cache-miss/eviction *deltas* between turns
  (rather than per-call token accounting) are still absent. Subagent (helper)
  usage stays a separate tier by design.
- **Remaining key-binding surfaces** — wave 16 shipped the web's three
  modifier global chords (command palette, find, shortcut reference) with the
  Settings → Keyboard capture UI, and wave 19 shipped the TUI's three global
  chords (command palette, shortcut reference, draft stash) via
  `tui --keys-file`/`TWO_BROTHERS_TUI_KEYS_FILE`. Two more slices shipped:
  `/keys edit` (commit `7834514`) opens a dialog that captures a chord for
  each of the three globals, validates it through the existing keys-file
  grammar and `resolveTuiCommands`, saves atomically (0600 temp-file +
  rename), refuses fixed-key/other-global conflicts in place and has a
  trailing reset-all row (`src/tui/view/keyseditor.ts`,
  `tests/tuikeyseditor.test.ts`; `docs/keyboard.md` "In-app editing
  (/keys edit)"), plus wave 23's opt-in automatic reload of the captured
  file (`tui --keys-watch` / `TWO_BROTHERS_TUI_KEYS_WATCH=1`, off by
  default) beside `/keys show` and `/keys reload`. What remains is rebinding
  **beyond** the three global chords, which needs a per-surface conflict
  model; a read-only scouting brief is local-only at
  `.tmp/keybinding-surfaces-design.md` (not committed): key uniqueness is a
  property of co-live namespaces rather than the whole app, schema v2 adds a
  `surfaces` section while v1 files stay compatible, and the approval panel is
  permanently closed. **Shipped 2026-12-01:** schema v2 (additive; v1 files
  unchanged) rebinds the transcript read-side actions `tool-expand`, `copy`
  and `panel` through the `bindings`/`transcript` sections, with `/keys show`,
  reload/watch and the `/keys edit` editor (`docs/keyboard.md`); the
  conflict model stays global-app-safe. **Shipped 2026-12-03:** v2 `bindings`
  also accepts the app-namespace commands `find`, `agents`, `steer` and
  `external-edit` (v1 stays globals-only). **S2 verified 2026-12-03:**
  rebound `find`/`agents` openers toggle-close correctly inside the find bar
  and helpers overlay (tests in `packages/harness/tests/tuifind.test.ts`,
  `packages/harness/tests/tuihelpers.test.ts`; targeted key suites 173 pass /
  0 fail / 1 skip, `tuiintegration` 61/61, typecheck+build PASS).
  **Deferred by owner decision 2026-12-03 (do not implement now; backlog):**
  S3 composer non-typing actions (`steer`, `external-edit`, `history-search`;
  `history-search` hardcoded, needs registry lookup conversion; medium-high),
  S4 transcript scroll `PgUp/PgDn` structural relaxation (per-surface
  reservation, real `scroll` dispatch case; high), S5 overlay/find/mention
  conversion (owner-gated, one surface at a time; convert hardcoded
  `historysearch`/`dialog`/`provider`/`keyseditor` handlers; R6 required;
  very high). `approval` is permanently out of scope. Owner decisions required
  before resuming: §8 in `.tmp/keybinding-surfaces-design.md` (surface order,
  R6 cross-namespace reuse, overlay-above-approval rule, structural keys,
  printable-veto generalization, reset semantics, fixed-alias policy,
  per-section atomicity, minimum-expressive-version writer).
  **Web parity decision (2026-12-03):** no schema parity. The web model is
  structurally different (`Mod`+printable only, no named keys, browser-reserved
  refusal, no `Alt`, device-local storage) while TUI is file-backed with named
  keys/`Alt`/per-surface namespaces. Keep the web at its three chords; document
  the TUI divergence in `docs/keyboard.md`. Any parity work is a separate lane.
  Still fixed by design: composer/typing keys (IME- and picker-sensitive),
  picker/overlay navigation, the **web's** dual-Escape stop
  (`web/src/composerKeys.ts`, `web/src/App.vue`; the TUI cancels a turn on a
  single `Esc` and arms quit with Esc-Esc, `src/tui/app.ts`
  `cancelKey`/`requestQuit`, pinned by `tests/tuiintegration.test.ts` "safe key
  precedence"), `?`/search/scroll keys, approval-panel keys and the find bar.
- **WAN fault / long-soak coverage (manual)** — WAN latency/load and
  real-provider fault injection are not covered by the offline gates, and long
  soaks are an operator choice; keep those manual (they need a real endpoint
  and real time budget). The serve-level tooling exists:
  `packages/harness/e2e/serve-load.ts` (`npm run test:e2e:serve-load`)
  exercises the real RunManager/worker pool/queue over HTTP in mock or real
  modes; recorded 2026-11-08 against the owner's LM Studio (workers 1,
  runs 2): 2/2 completed in 230.8 s, run 2 queued 117.7 s behind run 1.
- **Subagents** — **phase 1 shipped 2026-11-12 for `serve`/web:** the Senior
  can spawn one isolated read-only single-role helper through the `subagent`
  tool. The child has its own context, a fresh provider instance, read-only
  workspace tools, a bounded task/report and a durable transcript under
  `<sessions-dir>/subagents/`; the parent stream carries `subagent_*` events
  and the web header shows a live tree with a read-only child drawer.
  **Phase 2 slice 1 shipped 2026-11-12 for `serve`/web:** a workspace-bound
  helper now gets the seven workspace built-ins (three reads plus
  write/edit/delete/shell, plus `spill_read` when offered); every child
  mutation is an ordinary operator approval on the parent run's broker, tagged
  with the helper's identity (`subagent_id`/`subagent_label` on
  `approval_requested` and `pending()`, `subagent_id` on `approval_resolved`
  and on a stop's cancellation); the `(action, target)` session-allow pair and
  the denial cap stay shared with the brothers. Child writes land in the
  run-scoped undo record through a shared capture seam, the child transcript
  carries bounded approval rows (`pending` → `allowed`/`denied`/`cancelled`),
  and the web approval card, tree and child drawer name the helper.
  **Slice A1 (operator child interrupt) shipped 2026-11-13 for `serve`/web:**
  each helper runs on its own `AbortController` composed with the parent run
  signal, so `POST /api/subagents/{id}/interrupt` and the drawer-only **Stop
  helper** cancel exactly one helper without touching the parent run (a parked
  child approval is withdrawn as `deny`/`interrupted`); the terminal event and
  the child log's `end` row carry the additive `cancelled_by`
  (`operator`/`parent_run`/`restart`), and a log a crash left without an `end`
  row is reconciled to `cancelled`/`restart` at the next `serve` startup.
  **Slice A2 (operator follow-ups) shipped 2026-11-13 for `serve`/web:** each
  live helper has a bounded follow-up queue (8 pending, 4 000 chars each, 8
  applied per child). `POST /api/subagents/{id}/messages` accepts an operator
  text and answers `queued` with the pending count (never "delivered"), and the
  queue is drained only between child provider steps (step >= 1, never step 0,
  never inside a parked approval wait): the text arrives as an ordinary user
  turn in the child's isolated conversation, with an additive `origin`
  (`operator`/`senior`) row in the child log, and never in the brothers'
  transcript. A follow-up that would push the child's estimated context past
  80 000 chars is refused up front (409 `helper context is full (… chars)`) or
  counted as dropped at the delivery point; there is no compaction inside a
  child. The terminal row gains additive `end.followups {delivered, dropped}`
  only when at least one follow-up was queued, and an interrupted child's
  queued texts are dropped and counted. The drawer gains the follow-up field
  (Enter sends, Shift+Enter inserts a newline, Escape never discards a typed
  draft); a 404 from an old backend hides the whole control family with one
  inline sentence.
  **Slice B (opt-in background children + the model-facing control surface)
  shipped 2026-11-13 for `serve`/web:** `subagent({background:true})` returns
  `{status:"started"}` before the child settles, and the parent's next provider
  call proceeds while the helper runs (the synchronous default — absent or
  `background:false` — stays byte-identical, gated by a golden fixture captured
  before the change). The Senior gains four helper-control tools, added only
  when `HarnessOptions.subagents` is set and never on a child or the Junior:
  `list_agents` (bounded rows with no task text), `send_message` (queued, never
  "delivered"), `interrupt_agent` and `subagent_report` (an honest running
  status, then the full bounded report, idempotent). A report reaches the parent
  only as the tool result of an explicit `subagent_report` call: poll-only, no
  wake, no envelope, no new run status and no `waiting_for_child`. A shared
  control-call budget (40 per run) and the `maxActive` cap (4, the 5th spawn
  names `list_agents`) keep polling and fan-out bounded; every still-running
  background child is cancelled at run end (`cancelled_by:"parent_run"`, one
  `subagent_completed` before `run_end`, bounded 2 s settle grace), and
  `RunManager.stop` reaps the same way. `background` is additive on `meta`,
  `SubagentInfo` and `subagent_started`, and the drawer shows a `Background`
  badge.
  **Slice O1 (TUI helper observation) shipped 2026-11-13:** a TUI turn now
  enables the same helper tier in process (`HarnessOptions.subagents` with the
  process-wide `SubagentStore`, a live-child control registry and the
  operator's Settings → Subagent route resolved through
  `resolveSubagentEndpoint`, ending the silent route divergence from `serve`),
  and observes it without touching the brothers' transcript. `Ctrl+Y` /
  `/agents` (app scope, not idle-only) opens a modal `HELPERS` overlay: a
  newest-first list (status glyph, label, elapsed, live activity, tokens, 20
  rows plus `+N older`) and the selected child's bounded transcript
  (task/replies/tool previews/approvals/follow-up origin/report, newest 400
  rows, follow-tail with PgUp/PgDn). `Esc` layers child → list → closed; an
  in-memory session is live-only and says so. A live helper adds one
  `helpers N running · M done` status-bar segment after `cost` and a side-panel
  `HELPERS` row (both byte-absent without helpers), and a child-tagged approval
  names the helper in one dim `helper: <label>` row (decision keys unchanged).
  A startup orphan sweep under the writer lock prevents phantom `running`
  helpers. The views read the child store in process, append no envelope and
  change no transcript byte; child usage stays out of the parent numbers. No
  new timer, no new flag/env, no protocol change; tests
  `tests/tuihelpers.test.ts` plus `tuiintegration`/`tuikeymap` cases.
  Remaining phases: async completion/wake (delivery stays poll-only),
  forked-context children and deeper nesting (each deferred to its own
  design). The protocol stays unchanged; children are internal executions, not
  second protocol peers.
  **Slice O2 (TUI helper controls) shipped 2026-11-13:** inside the open
  child transcript, `i` interrupts the helper through the same in-process
  `SubagentControlHandle` the web routes use (`interrupt("operator")` — the
  child only, never the parent run) and `m` drafts a one-line follow-up in
  the overlay's own editor state (cap 4000 chars, newline disabled),
  submitted with `Enter` through `handle.send(text, "operator")`. The row
  never flips optimistically — the copy says `interrupting — the helper's
  terminal event is the truth` and the terminal event settles it; a
  settled/missing child reads `helper already finished`. An accepted send
  reads `queued · N pending` with a live `N pending` header badge from
  `pendingFollowUps()`; refusals read `queue is full (8 pending)` /
  `context is full (NNN chars)`. The transcript gains no local row and
  delivery is never claimed — the `Follow-up · operator` log row appears
  only when the child's next provider step consumes the queue. `Esc`
  cancels only the draft, then layers detail → list → closed as before.
  Both controls are overlay-scope registry commands (palette-hidden,
  documented in the key guide), resolved only inside the HELPERS overlay —
  no global dispatch, no key stealing, no new timer; the answers render as
  an in-overlay notice because toasts are suppressed under modal overlays.
  A parent transcript is byte-identical across every control interaction
  (integration-asserted). Tests: `tests/tuihelpers.test.ts` (copy, draft
  cap, Esc precedence, pending badge, chord collisions),
  `tests/tuikeymap.test.ts`, `tests/tuiintegration.test.ts` (interrupt a
  hanging child with the parent completing; queue → deliver at the child's
  next step).
  **Slice M (per-call `model`/`effort` overrides) shipped 2026-11-13:** the
  `subagent` tool gains optional `model` (non-empty, ≤200 chars,
  `^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$`) and `effort` (≤32 chars, a
  model-declared token, stored normalized) arguments. Resolution: the
  validated override wins, else the dedicated helper route's model, else the
  role endpoint's, else the run config's role model. The connection is pinned:
  the provider, base URL, API key, wire family (`kind`) and context window
  always come from the resolved route/role endpoint — with no endpoint at all,
  an override synthesizes the connection from the run's own config — so an
  argument can choose which model runs on the operator's connection, never
  whose connection. Both arguments are validated before the per-run/active
  budget counters: an invalid value is a bounded JSON tool error with no spawn
  and no counter change. The resolved model flows through `control.model` to
  the tool result, `subagent_started`, `list_agents`, `subagent_report` and
  the tree/drawer; without an override every one of those bytes (and the wire
  request) is unchanged. No Settings toggle, no allowlist, no protocol or
  event-shape change. Tests: `tests/subagentoverrides.test.ts` (14);
  `tests/subagent.test.ts` pins; the hermetic browser `subagent-mutation`
  scenario delegates with `e2e-helper-fast` and asserts the drawer shows the
  override.
  **Slice C (helper usage/cache/cost roll-up) shipped 2026-11-13:** one
  persistent addition, `meta.provider_kind` on the child log — a known
  `ProviderKind`, ≤40 chars, recorded only when the child's resolved family
  differs from the role's (and never for a `providerFactory` injection), so a
  helper stays priceable after a restart or a settings change; pre-C logs read
  exactly as before and no event byte changes. `subagentUsageRollup` (pure,
  exported from `subagent.ts`) sums tokens and every status count over settled
  rows only — a running child counts but contributes no tokens. The TUI
  composes the aggregate family-normalized (`costUsageForFamily`) and priced
  per child with `estimateCost(row.model)`; the helper cost is all-or-nothing
  — `cost unknown` when any settled token-bearing child is unpriced — and the
  web shows no helper cost at all (it has no price table). Placement is a
  separate `helpers` surface, never merged into the brothers' footer: the
  status-bar `helpers` segment extends after `cost` (so the fitter drops it
  first) and the side panel gains `HELPER TOK`/`HELPER COST` rows; the web
  helper tree header shows `n total · r running · tok` over settled rows
  only. Helper-free frames stay byte-identical, no new timer, and the
  parent's `result.usage`, context meter and run footer are untouched.
  Tests: `tests/subagent.test.ts` (+4), `tests/tuihelpers.test.ts` (+5),
  `tests/tuiintegration.test.ts` (+1), `web/tests/subagents.test.ts` (+4) and
  the hermetic browser `subagents` scenario (exact aggregate + no-cost pin).
  **Model precedence corrected 2026-11-14:** an unset helper model now always
  inherits the current Junior model — including `role:"senior"` helpers and
  calls with no resolved route — replacing the old per-role Senior/Junior
  fallback; an explicit route model or a per-call `model` override still
  wins. The web copy states the absolute Junior rule (the drawer labels the
  persona `Senior role`/`Junior role`, never a model) and the Settings note
  and quickstart describe the same precedence.
- **Stacked-dialog mask-click (web, non-blocker)** — **blocked on upstream**
  (evidence updated 2026-11-08): naive-ui fires `mask-click` for clicks that
  land inside a stacked second dialog, so every dialog's handler must ignore
  those via the `web/src/modal.ts` guard. Installed and latest published
  naive-ui are both 2.45.3 (2026-08-27); its `BodyWrapper` unconditionally
  binds a capture-phase `clickoutside`, `Modal.handleClickoutside` calls
  `onMaskClick` for every outside click, and the `evtd` trap only checks the
  first dialog's own body — while the 2.45.2 release explicitly reverted the
  earlier mask-level click design. Re-check after the next naive-ui release
  (> 2.45.3); optionally file an upstream repro (stacked `n-modal`s: a click
  inside the second fires the first's `on-mask-click`).
- **Whole-run cross-role budget (shipped, this lane)** — one ledger per run
  (`src/budget.ts`) covers both roles, the compaction summarizer and every
  helper subagent: each provider call and each HTTP attempt inside it reserves
  worst-case tokens/nano-USD before dispatch and settles from the reported
  counters (prompt tokens priced at the worst of the input / cached-input /
  cache-write rates; helper usage charged once with its own per-call
  overrides). Under an active budget usage is validated strictly, so a missing
  or malformed usage block fails closed; exhaustion raises
  `RunBudgetExceededError`, the run fails with its measured usage attached and
  `serve` answers `422`. Fields: `max_tokens` / `max_cost_nano_usd` — CLI
  `--budget-max-tokens` / `--budget-max-cost-nano-usd` (accepted by
  `run`/`chat`/`tui`/`serve`/`config`), env
  `TWO_BROTHERS_BUDGET_MAX_TOKENS` / `TWO_BROTHERS_BUDGET_MAX_COST_NANO_USD`,
  persisted `run_budget` settings section, per-request `budget`, precedence
  request > `ServerOptions.budget` > explicit flag > env > persisted;
  `two-brothers config` and `run --dry-run` report the effective values.
  Documented in `docs/cli-reference.md` ("Whole-run budget (TS package)").
  Tests: `tests/runbudget.test.ts`, `tests/budgetsurfaces.test.ts`,
  `tests/cliwiring.test.ts`, `tests/clidocs.test.ts`, `tests/adapters.test.ts`
  (per-attempt settlement), `tests/streamingtokens.test.ts`.

## Decisions recorded 2026-12-01

- **B11 preset seed windows — leave as-is.** The pinned "seeds never invent a
  window" choice stays; adding windows needs sourced per-model numbers.
- **C2 CLI writer lock — keep the documented advisory contract.** CLI writes
  are not refused while a live writer owns the store; the docs remain the
  contract; revisit only if the contract changes.
- **C4 mouse-wheel scrolling — shipped as opt-in (program 5).** `tui --mouse`
  / `TWO_BROTHERS_TUI_MOUSE=1` enables SGR `?1000h`+`?1006h` tracking, maps
  wheel up/down to 3 transcript rows through the existing scroll model, ignores
  overlays/pickers/approvals, and restores `?1006l`+`?1000l` exactly once on
  every exit path; default off and mouse-off frames stay byte-identical. The
  enter/leave restoration proof is `tests/tuimouse.test.ts`.
- **A3 workspace enforcement — the serve slice shipped, the CLI/TUI slice is
  deferred.** Since 2026-12-01 the serve API refuses an unbound
  `POST /api/run`/`POST /api/runs` with 400 `select a workspace to start`
  before materializing anything; the web client was already the enforcing
  client. Direct CLI/TUI `run`/`chat`/`tui` still allow a tool-less start; the
  ~40-file hard `--workspace` requirement is tracked as A3b and needs the owner
  to accept the contract break. **Still deferred after program 5** (program 5
  added the additive honesty warning instead: explicit `work` mode with no
  workspace emits one stable warning through every run path, including thrown
  failures). The contract break should be timed with the next release decision,
  not slipped into a patch program.
- **D2 session-store backup — shipped, with restore and compression.** `sessions
  backup` produces a lock-aware, layout-aware, manifest-backed local snapshot
  with atomic finalize; `sessions restore` (program 4) verifies that manifest
  (`backup-manifest.json`: safe relative paths, regular files only, size +
  SHA-256, symlink/reparse components refused, real-path containment), refuses
  a non-empty target without `--force` and a live target writer lock in every
  case, stages on the same volume and swaps atomically with rollback, and
  preserves `.layout.json` plus unknown top-level entries. `sessions backup
  --compress` (program 5) writes gzip `format_version: 2` entries with
  uncompressed + stored hashes; restore verifies the stored hash first,
  decompresses with a manifest-bytes + 512 MiB bound and re-verifies the
  uncompressed hash; plain v1 snapshots stay byte-identical. Remote upload and
  scheduled snapshots remain out of scope; a manual snapshot outside the
  checkout stays the policy default.
- **Program 5 (2026-12-01, fifth session) — operator integrity & honesty.**
  Shipped and independently accepted: `doctor` `sessions-integrity` (bounded
  read-only scan for torn/interior-corrupt/unreadable sessions and interrupted
  restore/backup staging leftovers), the work-mode honesty warning
  (`result.warnings` + thrown-failure carriage + runtime/`run_end`/CLI),
  `GET /api/health` (additive bounded status, no lock acquisition), the
  completed web projection gate (`refreshUsageForSession`/`syncRunOutcome`),
  compressed backups, and the hermetic CLI E2E backup→restore scenario with a
  quickstart section. Reviews: work-mode needed two rounds plus a merged-tree
  fixup (`main()` contract + modebytes/compactionv2 expectations), mouse one
  (mixed-chunk byte loss), compress one (plain `--json` drift). The live
  `run_end` write remains the intentional live trust boundary. D1 worktree
  cleanup remains open (111 registered; nothing removed).
- **Program 6 (2026-12-01, sixth session) — recovery completion & served-app
  hardening.** Shipped and independently accepted: `sessions repair` (torn
  trailing JSONL only; store writer lock around read-classify-write plus file
  identity recheck; refuses interior/multiple/no-good-line/concurrent-write),
  `sessions import` (export JSON or raw JSONL, strict envelope validation,
  dense `1..N` renumbering, observation-only `--dry-run` via a read-only
  `SessionLayout.plan()`), served-app security headers + a strict CSP with the
  pre-paint script externalized to `web/public/prepaint.js` and hash-gated
  immutable asset caching, a read-only `doctor` `storage` footprint check, and
  the web delete/recreate isolation (same-second cutoff fix + expired-read and
  cross-tab coverage) with a hermetic browser `session-delete-recreate`
  scenario (47 hermetic results + the opt-in `real` skip). Reviews: headers,
  import, repair and delete each needed one round (CSP/inline script and
  unenforced asset hashing; dry-run side effects, non-positive `seq`,
  prototype-pollution keys; no-good-line wipe and advisory lock TOCTOU;
  falsified historical docs evidence). D1 worktree cleanup remains open (117
  registered; nothing removed).
- **Keybinding surfaces — the transcript and app slices shipped.** Schema v2
  (additive, v1 compatible) rebinds `tool-expand`/`copy`/`panel` and the
  app-namespace `find`/`agents`/`steer`/`external-edit`; the full per-surface
  co-live model remains a design epic.
- **B7 — the plugin MCP default-role asymmetry is documented** (see
  [Plugin system — Contributed MCP servers](plugins.md#contributed-mcp-servers)),
  not changed; a v2 change would be a deliberate break.

## Decisions recorded 2026-12-02

- **Program 7 (2026-12-02, night shift) вЂ” operate, observe, resume.** Shipped
  and independently reviewed in two waves. Wave 1: structured
  `serve --log-file` JSONL (bounded lines, query/userinfo stripped, fail-soft
  writes), read-only `runs list|show` over both store layouts (streamed parse,
  per-file/total byte budgets with an honest `limited` marker, no writer
  lock), in-memory `GET /api/metrics` (fixed keys, `no-store`, no PII, no
  lock) wired to run/tool/approval/token/SSE observations, per-session
  `pinned` metadata with HTTP/CLI/web surfaces, a curated read-only `support`
  diagnostics bundle, and an always-visible client-side sidebar filter.
  Wave 2: serve-log startup rotation at 10 MiB, a read-only web Telemetry card,
  a `runs show --format markdown` report with atomic `--out`, support
  writer-lock liveness `state`, web pin UI with pinned-first sorting and
  server-authoritative reconciliation, and a `docs/operations.md` hub.
  Review fixes: bounded runs scan, SSE gauge idempotence, search-hook/e2e
  alignment, default-name reservation, shared `FLAGS.format` help preserved,
  pin rollback race, extreme-timestamp guards. The integration audit found no
  P0/P1 on a real serve process; its two P2 clarity gaps (support lock state,
  `server_stop` graceful-only wording) were fixed. Gates: package
  **3 295 / 3 282 / 0 / 13**, web **876/876**, CLI E2E **20/20**, faults
  **7/7**, server E2E PASS, browser **47 / 0 / 1** in **345.8 s**. No tag,
  publish or version bump; D1 cleanup remains open (130 worktrees, nothing
  removed).
- **Session pinning is metadata, not a settings list.** `pinned` lives in
  `meta.json`, defaults false, is preserved across metadata edits/renames, and
  is exposed additively by `GET /api/sessions[/{name}]` and
  `PATCH /api/sessions/{name}`. The server keeps its mtime-descending order;
  the web client sorts pinned-first stably. The CLI adds `sessions pin|unpin`.
- **Run history is a bounded read-only projection.** `runs list|show` reads
  runtime sidecars without acquiring the store writer lock, skips over-cap
  files with an explicit `limited`/`skipped_files` report, and can emit a
  shareable Markdown report; `--json` stays an alias for `--format json`, and
  default text output is byte-stable.
- **Metrics are in-process and fixed-key.** `GET /api/metrics` reports only
  the documented counters/gauges with `Cache-Control: no-store`, never acquires
  the lock, never includes prompts/tasks/model output, and returns before any
  run. The web Telemetry card is read-only (one fetch on Settings mount plus a
  manual Refresh; no polling) and treats a 404 as an older-backend unsupported
  state.
- **The serve log is opt-in, bounded and privacy-scoped.** One JSON line per
  event, 4096-char cap, query/userinfo stripped, no headers/cookies/secrets/
  task-or-prompt text/tool output/session payloads. `server_stop` is written
  on a graceful close only (a hard kill cannot); a startup rotation at 10 MiB
  keeps `<path>.1` bounded without a new flag, and rotation failure is
  fail-soft.
- **The support bundle is a whitelist, not a dump.** It includes local doctor
  checks (no endpoint probe), storage counts, curated settings booleans/names,
  env var names only, and an additive writer-lock `state`
  (`none|live|stale|unknown`); it never includes keys/tokens/passwords/
  encrypted blobs/session payloads/task text, never creates the store, and
  never acquires or removes the lock.
- **The sidebar filter is client-side.** It is visible whenever sessions
  exist, matches title/workspace/stem, shows `N of M`, restores focus on
  `Escape`/clear, and does not change the `Ctrl/вЊ+K` palette, API calls, or
  keyboard shortcuts. Pin/unpin is the row-menu action; pinned-first sorting
  composes with the filter.

## Decisions recorded 2026-12-02 (program 8)

- **Program 8 (2026-12-02, day shift) вЂ” session organization & history.**
  Shipped and reviewed: per-session `archived` metadata with HTTP/CLI/web
  surfaces (server list keeps mtime order; the web hides archived by default
  behind a "Show archived (N)" toggle, with an all-archived empty state, a
  hidden-archived filter hint and a row Archive/Unarchive action), read-only
  session-scoped run-history routes (`GET /api/sessions/{name}/runs` and
  `/runs/{run_id}`, 50/200 + 200/500 limits, `no-store`, no writer lock) and a
  web Run-history dialog with stale-response guards, plus `sessions lock` /
  `sessions unlock` (status + identity-checked stale removal) and two hermetic
  browser scenarios (`session-pin`, `settings-telemetry`). Gates: package
  **3 322 / 3 309 / 0 / 13**, web **899/899**, browser **49 / 0 / 1** in
  **354.2 s**, WSL Linux **3 322 / 3 318 / 0 / 4 Windows-only skips**, CLI E2E
  **20/20**, reference **35/35**, faults **7/7**. No tag, publish or version
  bump; D1 cleanup remains open (136 worktrees, nothing removed).
- **Archive is metadata, not a server-side filter.** `archived` lives in
  `meta.json` (additive, default false, preserved across edits/rename),
  `GET /api/sessions[/{name}]` and `PATCH` expose it, and the server keeps its
  mtime-descending order. The web client hides archived sessions by default;
  the toggle is component-local, filtering applies to the visible set, and a
  filter with hidden archived matches says so. Archiving never deletes.
- **Run history stays a bounded read-only projection.** The new HTTP routes
  reuse the `runs` reader, are strictly session-scoped (unknown session or
  cross-session run id = 404), clamp to the CLI limits, set `no-store`, and
  never acquire the writer lock. The dialog is read-only and treats a 404 as
  an older backend.
- **`sessions lock` is diagnostic; `sessions unlock` is explicit.** Only a
  provably stale lock (dead pid on this host) is removed without `--force`;
  live locks are refused, malformed/unknown-shape/unknown-liveness locks need
  `--force`, and the unlink is identity-checked (dev/ino/size/mtime). An
  unreadable lock cannot be safely removed and stays fail-closed.
- **Browser coverage is 48 registry labels / 49 hermetic result names.** The
  new `session-pin` and `settings-telemetry` scenarios are hermetic and
  offline; the full matrix remains 49 PASS / 0 FAIL / 1 opt-in `real` skip.

## Decisions recorded 2026-12-02 (program 9)

- **Program 9 (2026-12-02, night shift) вЂ” deletion safety, retention and
  terminal history.** Shipped and reviewed: restorable session trash
  (move-on-delete for flat/dirs stores with a v1 manifest, `/api/sessions/trash`
  list/restore/purge routes, `sessions trash` CLI, web Undo + Recently deleted
  dialog), `sessions gc` for derived artifacts only, a chordless read-only TUI
  `/runs` overlay, and three hermetic browser scenarios (archive, run-history,
  trash). Reviews closed two trash P1s before merge (manifest ownership and a
  dirs project redirect), a TUI P1 (approval/stale-async races) and web P2s
  (404 context, dead imports); the first full browser matrix exposed a footer
  selector collision that `158d82d` fixed. Gates: package
  **3 368 / 3 354 / 0 / 14**, web **904/904**, browser **52 / 0 / 1** in
  **385.8 s**, WSL Linux **3 368 / 3 364 / 0 / 4 Windows-only skips**, CLI E2E
  **20/20**, reference **35/35**, faults **7/7**. No tag, publish or version
  bump; D1 cleanup remains open (142 worktrees, nothing removed).
- **Delete is restorable by default.** `DELETE /api/sessions/{name}` moves the
  session (flat or dirs layout, including metadata and the runtime sidecar)
  into `<sessions-dir>/trash/<id>/` with a manifest; the server exposes
  list/restore/purge and the web offers Undo/Recently deleted. Restore is
  byte-identical, never overwrites, validates the manifest's canonical
  owned-file set, layout/name/project-stem consistency, and restores dirs
  entries only into `_global` or an existing non-symlink project directory
  (missing project is refused with the entry kept). Permanent deletion is an
  explicit purge/confirmation.
- **GC is derived-artifact-only.** `sessions gc --older-than-days N` prunes
  `undo/`, `spill/`, `runtime/` and `subagents/` only, requires a positive
  integer age, takes the writer lock and refuses a live writer, never follows
  symlinks/reparse points, and reports per-category counts/bytes honestly.
  Session files, metadata, settings, workspaces, layout/lock markers and trash
  are never touched.
- **Run history has a terminal surface.** TUI `/runs` is a chordless built-in
  opening a read-only overlay over the bounded sidecar projection for the
  current session, with a detail timeline, refresh and honest
  no-session/no-store/no-runs states. Approval arrival closes it; async
  open/detail/refresh responses are identity-guarded.
- **Browser coverage is 51 registry labels / 52 hermetic result names.** The
  new `session-archive`, `run-history` and `session-trash` scenarios are
  hermetic and offline; the suite remains 52 PASS / 0 FAIL / 1 opt-in `real`
  skip.

## Decisions recorded 2026-12-02 (plugin UX)

- **Program 10 (2026-12-02, plugin UX) — plugin management surfaces.** Shipped
  and documented: additive plugin discovery metadata (`directory`, per-plugin
  `file`, code `version`, `hooks`, `mcpServers`, bundle `surfaces`) with
  `diagnostics` still present only when non-empty; `POST /api/plugins/reload`
  (re-imports modules/bundles, clears previous run binding notes, same payload
  as `GET /api/plugins`, no settings write/selection change); a web Settings →
  Plugins panel (directory, reload with status, discovery cards with staged
  enable and immediate options validated by `configSchema`, missing-selection
  warning, always-on bundle cards, plugin notes, load-error details); and
  read-only `two-brothers plugins list|check` CLI diagnostics. Evidence:
  browser matrix **53 PASS / 0 FAIL / 1 opt-in `real` SKIP** in **363.1 s**,
  web **910/910**, package **3 384 / 3 370 pass / 0 fail / 14 skipped**
  (Windows), WSL Ubuntu-24.04 **3 384 / 3 380 pass / 0 fail / 4 Windows-only
  skips**, CLI E2E **20/20**, faults **7/7**, typecheck/build green. No tag,
  publish or version bump.
- **Explicit reload action.** Plugin file edits are picked up by an explicit
  **Reload plugins** action (or process restart), not by hot reload during a
  normal run. Reload re-imports plugin modules and bundles and clears previous
  run binding notes; it does not write settings or change the enabled selection.
- **Discovery-first cards, staged enable, immediate options.** The web panel
  lists every discovered code plugin as a card. Enablement is staged until
  **Save** so settings changes remain explicit; per-plugin options apply
  immediately through `PUT /api/plugins/{name}/options` and are validated
  against `configSchema`. Only an enabled plugin exposes its options editor,
  and the route returns `409` for a plugin outside the persisted selection, so
  applying options can never opt a plugin in as a side effect.
- **Bundles stay always on.** Declarative bundles remain read-only/always-on in
  the panel, with version and surfaces shown; they take no options and cannot be
  disabled.
- **CLI is read-only diagnostics.** `plugins list|check` inspect and report;
  there is no `enable`/`disable`/`scaffold`/install command. `check` exits `1`
  on load errors or selected-but-missing names; `--all` is an explicit
  code-execution diagnostic for unselected discovered code plugins.
- **Strict opt-in preserved.** Unselected code plugins are never imported by
  default. `--all` executes plugin code only when explicitly requested; it does
  not change default run/chat/tui/serve loading.
- **Flag-docs guard remains per command.** The `plugins` command flags are
  documented in `docs/cli-reference.md` and guarded by the existing CLI-docs
  test, scoped to the command's flag surface.
- **Open follow-ups (not shipped).** Plugin scaffold/install flows and a TUI
  plugin management surface remain backlog items; this program does not claim
  them shipped.

## Decisions recorded 2026-12-02 (queue Send now)

- **Send now is a steering force, not a queue reorder.** `POST /api/runs/{run_id}/force` takes a queued task's text and queues it as ordinary operator steering on the active running or approval-parked run of the same session. It does not move the queued run to the front of the FIFO, start a new run, or mutate queue order.
- **Cancel only after apply.** The queued run is cancelled only when the harness actually applies the steered text. If the active run ends before applying it, the queued task stays queued and runs normally; the operator does not lose the queued work.
- **Duplicates rejected while pending.** A Send now request for a queued task whose text is already pending against a still-active run is rejected with an honest 409 (`already_forced` / "this queued task was already sent to the current run"), so the same task is not steered twice.
- **Only task text transfers.** The forced path carries the queued task text only. The queued task's mode, workspace and other request fields are not transferred to the active run. Unapplied forced text stays queued as the original task; this is a deliberate limit, not a silent fallback.
- **Honest 409 contract.** The route returns 409 for not-queued targets, no active running/approval-parked run in the session, empty or over-limit task text, a full steering queue, and already-forced tasks; unknown runs return 404.
- **Browser coverage.** The hermetic `queue-force` browser scenario queues a task while the first run works, waits for the approval park, clicks **Send now**, verifies the forced run stays queued before approval, allows the approval, observes the operator bubble and **steer** chip, verifies the queued run is cancelled only after apply, and confirms the run completes.

## Decisions recorded 2026-12-02 (native folder picker)

- **Local server, loopback-only.** The native folder picker runs on the local server host and `POST /api/fs/pick-directory` is served only to loopback requests; non-local requests receive `403`.
- **One dialog at a time.** The server keeps a single in-flight picker; a second request while one is open returns `409` so the operator finishes or cancels the existing dialog.
- **Bounded wait.** The picker waits at most 4 minutes for the OS dialog; an expired wait returns `408` with guidance to use the in-app browser.
- **Platform helpers, honest fallback.** Windows uses `System.Windows.Forms.FolderBrowserDialog` with `ShowNewFolderButton`; macOS uses `osascript choose folder`; Linux tries `zenity` then `kdialog`. When no helper is available the route returns `501` and the web UI keeps the in-app browser as the fallback.
- **System dialog primary, browser fallback.** **Choose folder…** is the primary action in the workspace finder; the in-app folder browser remains available everywhere and is the fallback on platforms or hosts where the system dialog is unavailable.
- **Picked path selected for confirmation.** A successful pick becomes the current and selected folder so the operator can add it immediately; cancel leaves the current folder unchanged.
- **Browser E2E stubs the OS dialog.** The hermetic `workspace-system-picker` scenario intercepts `POST /api/fs/pick-directory` and never opens a real OS dialog, because CI cannot show one.
- **Headless/remote limitation.** A dialog opened on a headless or remote server cannot be seen by the operator; the route returns `501`/`408` guidance and the in-app browser remains usable.
