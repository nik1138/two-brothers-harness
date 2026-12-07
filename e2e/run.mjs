// Two Brothers — browser end-to-end suite (plain Node runner + Playwright).
//
// Scenarios (each hermetic, deterministic, offline unless noted):
//   chat           mock provider: full cooperation cycle in the group chat
//   resume         reload after chat: session list + conversation history
//   history-nav    seeded session (no model run): 120 operator messages in a
//                  paged transcript (newest-200 window hides the first 40 rows);
//                  the navigator lists all of them chronologically, keyboard
//                  open/arrows/Escape with focus return, jumping to a rendered
//                  message scrolls it into view and focuses it with the active
//                  entry mirrored by aria-current (non-color cue), jumping to a
//                  hidden message grows the window until it renders, and a
//                  session without user messages shows the honest empty state
//   approval-allow scripted fixture: approve a workspace write -> file exists, UI shows diff
//   approval-deny  scripted fixture: deny the write -> file absent
//   approval-reduced-motion scripted fixture under Playwright's emulated
//                  `prefers-reduced-motion: reduce`: the reveal that pulls the
//                  pending card into view scrolls immediately (behavior 'auto',
//                  never 'smooth'), the fresh highlight still applies, and the
//                  allow path still writes the file
//   stop           scripted fixture: stop a slow run -> cancelled state
//   mobile         390px hasTouch drawer: open/close/Escape/focus and session
//                  select, plus the transcript actions staying visible and
//                  accepting a copy tap without hover
//   appearance-density mock provider: Settings -> Appearance cards stay readable
//                  under compact density; the footer theme switch shrinks and the
//                  preference survives a reload
//   appearance-accent mock provider: Settings -> Appearance accent radio group
//                  changes the root `data-accent` attribute and the effective
//                  accent token (keyboard-selected Violet), survives a reload,
//                  and restores the default blue palette
//   appearance-roles mock provider: Settings -> Appearance role-colour radio
//                  group changes the root `data-roles` attribute and the role
//                  identity + decorative fill tokens (keyboard-selected High
//                  contrast in light and dark, then the Neutral muted palette;
//                  the rendered role dots follow the fill tokens), survives a
//                  reload, and restores the default palette
//   keybindings   mock provider: Settings -> Keyboard rebinds the palette chord
//                  from a real Ctrl+Shift+P capture (applied immediately, old
//                  Ctrl+K dead, header + /help follow); a duplicate is rejected
//                  inline and Escape cancels capture without closing Settings;
//                  the custom chord survives a reload and "Reset all to
//                  defaults" restores Ctrl+K
//   provider-reset mock provider: a built-in seed customized through the API is
//                  reset in Settings -> Providers; pristine flags and both role
//                  assignments survive (offline, no model run)
//   folding        scripted fixture: two work-mode runs whose junior writes two
//                  plan snapshots each; the older run's tool cards fold into a
//                  summary disclosure row (aria-expanded, expand/collapse in
//                  place) while the followed run stays open
//   plan-dock      scripted fixture: three work-mode runs write a 3-item plan,
//                  a 6-item plan (bounded list + "+N more" expand) and an empty
//                  list; the composer-adjacent Plan dock and its polite live
//                  region are asserted ("Plan updated", "Plan cleared.")
//   composer-seats mock provider: the composer status seats show the role model
//                  names from settings and a prompt-audit context breakdown
//                  (chars, no invented token counts); the context seat is
//                  absent until an audit exists
//   hero-starters  mock provider: the welcome/empty hero renders with workspace
//                  context + starters; a starter drafts into an empty composer
//                  (editable, not sent) and never overwrites an existing draft;
//                  the New session dialog has no "No workspace" option and keeps
//                  Create disabled until a real workspace is picked; an existing
//                  unbound session shows the in-place "Select a workspace to
//                  start" state, blocks submit, binds through PATCH with the
//                  documented {workspace_id} body (an injected failure stays in
//                  place with the pick kept), and only then starts a run that
//                  carries the bound workspace id
//   composer-recall mock provider: two accepted submissions are recalled with
//                  ArrowUp (newest first, unsent draft stashed and restored
//                  exactly); a multiline draft only recalls at its absolute
//                  start; recall never submits a run or opens the `/` picker,
//                  and the versioned localStorage history survives a reload
//   approval-reason scripted fixture: a delete approval carries the documented
//                  reason text and the pending card renders it verbatim; its
//                  preview toggle expands the diff as plain text (aria-expanded,
//                  no HTML injection) and collapses again; the allow path still
//                  removes the file
//   subagents      mock provider: a seeded parent session's helper chip/tree
//                  opens the isolated child drawer (task, tool rows, final
//                  report, usage) and the parent composer is inert while open
//   subagent-mutation scripted fixture: the Senior delegates to the `subagent`
//                  tool, the helper's workspace write parks a child-tagged
//                  approval (helper row + note on the card, "waiting for
//                  approval" in the tree), Allow once writes the file, the
//                  drawer keeps the allowed approval row + the real tool row,
//                  the run's undo preview lists the child-created file, and a
//                  reload replays the approval row from the child store
//   subagent-controls scripted fixture: the same parked helper, but the operator
//                  opens the drawer and clicks the drawer-only Stop helper; the
//                  approval is withdrawn as "interrupted", no file is written,
//                  the tree/drawer say cancelled while the parent run completes,
//                  the child log ends with cancelled_by "operator", and a reload
//                  keeps the terminal row
//   subagent-followups scripted fixture: the same parked helper, but the operator
//                  types a follow-up in the drawer (Escape keeps a typed draft,
//                  Enter queues it with the honest "queued … next step" copy),
//                  the parked card is untouched, Allow once runs the write and
//                  the follow-up is delivered at the helper's next step (origin
//                  row + end.followups), the composer disappears once settled,
//                  and the text stays out of the brothers' transcript
//   tool-preview  scripted fixture: a workspace_list_dir result's additive
//                  bounded `preview` makes the completed tool card expandable;
//                  its toggle is keyboard-operable (aria-expanded), the plain-
//                  text <pre> lists entry types/names, and collapsing hides it
//                  again. The fixture reports role-distinct usage counters, so
//                  the backend attributes a real Senior/Junior split: the usage
//                  footer and the /status dialog render exactly the run
//                  record's `usage_by_role` rows (and no rows before a run)
//   workspace-drag mock provider: three registered workspaces (API) show group
//                  headers; dragging a group by its dedicated handle reorders
//                  the sidebar optimistically and persists through
//                  PUT /api/workspaces/order, with an honest drop indicator,
//                  no accidental session selection/filter change, plain clicks
//                  still collapsing/selecting, and the menu Move up/down
//                  fallback still working
//   reasoning-replay scripted fixture: a marked task is answered with SSE
//                  `delta.reasoning_content` chunks, so the backend persists
//                  bounded `reasoning` runtime events; after a reload the web
//                  replays them as collapsed "Thinking · replayed" rows —
//                  expandable plain text (literal HTML stays escaped text), the
//                  over-long record clipped with the honest marker, and a plain
//                  reply (no reasoning events) shows no row at all
//   cooperation-surfaces scripted fixture: a run-created file is previewed and
//                  undone, "Fork session…" opens a copied session and leaves
//                  the source byte-identical, the fork's second turn is rewound
//                  away, and a mid-run steer proves rejected drafts survive
//                  while an accepted Alt+Enter POST clears the composer
//   auto-solo      scripted fixture: auto mode's senior routing call declares
//                  the solo route; the transcript shows the neutral "Auto ·
//                  Senior chose solo" activity (exactly once) and the
//                  highlighted decision, no junior rows exist, the composer's
//                  Auto copy is truthful, and the run record keeps mode "auto"
//                  with the additive route/route_reason fields
//   tab-title      scripted fixture: the selected session's document title is
//                  "<session> — Two Brothers", gains the documented `▶ ` marker
//                  while the run is live and `! ` while it waits for an
//                  approval, and returns to the plain title when it completes;
//                  the unread `(N) Two Brothers` count appears only with no
//                  session selected (opening the unread session consumes it)
//   session-pin    mock provider: pin a session via the row ⋯ menu keyboard
//                  path; assert pinned-first ordering within its workspace
//                  group, the always-visible pin indicator, reload persistence
//                  of server `pinned`, and unpin restoring order/marker
//   settings-advanced mock provider: Settings → Advanced shows the
//                  Auto-compaction card with its four labelled budgets; a
//                  negative value is refused by the input's native floor
//                  (no PUT), a native-valid but non-whole value is an inline
//                  `role=alert` that blocks the save before any PUT, and a
//                  valid save persists the `compaction` section through the
//                  real /api/settings route (and sessions/settings.json) and
//                  survives a reload
//   settings-telemetry mock provider: Settings → Advanced shows the Telemetry
//                  card; uptime/since and the fixed counter/gauge labels render
//                  (all-zero valid), Refresh refetches /api/metrics, and there
//                  is no console error
//   settings-subagent mock provider: Settings → Subagent surfaces the persisted
//                  helper-route default with honest "no helper model" copy and
//                  the provider-less warning (offline, no model run)
//   settings-preset-sync mock provider: selecting the lmstudio preset in a role
//                  card syncs the (previously stale) Base URL field to the
//                  preset URL; the save persists provider_ref + the preset URL
//                  (never the stale Manual URL) and survives a reload
//   settings-mcp   mock provider: Settings → MCP shows the empty state when no
//                  config names a server; booted again with `--mcp-config`
//                  pointing at a fast-failing local stub server, the section
//                  lists the configured row (name/transport/role) and after a
//                  mock run the /status dialog's MCP block records the failed
//                  server (✗ + bounded error + "1 failed"); GET /api/mcp
//                  matches the documented contract in both boots
//   session-switch-race mock provider: with session A's detail response held,
//                  a rapid A→B switch keeps B on screen — the stale A load must
//                  not commit selection/transcript
//   subagent-switch-race mock provider: with helper A's detail response held,
//                  opening A then B keeps B's drawer — the stale A detail/error
//                  must not overwrite the newer selection
//   reconnect-exhaustion scripted fixture: with every run-event stream request
//                  aborted, reconnect exhaustion must not invent "completed" —
//                  the run stays live and stoppable while the backend works,
//                  then settles on the real terminal status
//   stop-switch-leak scripted fixture: with A's stop response held, switching
//                  to session B must not inherit A's stopping state — B's Stop
//                  control stays enabled and B's run keeps running
//   stream-follow  scripted fixture: seeded 200-turn session with all history
//                  loaded (window starts at row 0, so every live append
//                  unmounts a top row); the fixture paces the run's senior
//                  opening as genuinely paced SSE content chunks, so the run's
//                  .stream-md draft grows frame by frame (the built-in mock
//                  provider finishes a whole run between two animation frames
//                  and never renders a stream). A reader who wheeled up keeps
//                  the anchored row and the distance from the bottom while the
//                  draft grows, then a reader parked at the bottom follows the
//                  same growth (sampled in-page once per animation frame —
//                  cross-process polling cannot bracket a live stream)
//   stream-follow-touch scripted `stream-follow` fixture: a paced SSE stream
//                  grows the transcript live on a hasTouch 390x844 context; a
//                  native CDP touch swipe up the history must clear the pin —
//                  while the finger is held still, live growth must never
//                  yank the reader back to the bottom (the unfixed app
//                  re-pins within one ~12 ms chunk period), and subsequent
//                  token/scrollHeight growth must leave the reader's anchored
//                  row in place while the bottom edge recedes; the pre-swipe
//                  phase proves at-bottom streaming still follows
//   settings-provider-setup scripted `provider-discovery` fixture: the
//                  Add-provider card fetches models from an unsaved
//                  OpenAI-compatible endpoint (Clear/Select all/subset
//                  checkboxes + one custom id), saves them; a Google-kind
//                  draft probes the Gemini listing and the ids arrive without
//                  the models/ prefix (the fixture's request log proves the
//                  x-goog-api-key header and no Authorization); the
//                  discovered models appear in the Senior role's preset
//                  selector while an explicitly set model survives as (custom)
//   settings-provider-catalog mock provider: the models.dev browser (catalog
//                  responses injected by route interception) imports an entry
//                  with a catalog URL, an entry without one (import blocked
//                  until a valid http(s) URL is typed) and an entry whose
//                  model-level baseUrl is the fallback; the imported provider
//                  is then assigned to the Junior role and persists
//   real           opt-in (TWO_BROTHERS_REAL_E2E=1): real models via LM Studio
//
// Backend: every scenario runs against the TypeScript server
// (node packages/harness/dist/cli.js serve) with TWO_BROTHERS_PROVIDER=mock or
// a scripted model server, depending on the scenario.
//
// Web build: before any scenario, the runner refreshes the packaged
// `packages/harness/web` copy from `web/dist` when it is stale. The server
// serves the packaged copy first, so a stale copy would silently test old UI
// (see web-freshness.mjs; offline copy, nothing built here).
//
// Fixture-based scenarios drive fixtures/scripted-server.mjs (a scripted
// OpenAI-compatible model server the TS server talks to via
// TWO_BROTHERS_PROVIDER=openai + TWO_BROTHERS_BASE_URL); they are SKIPPED
// (not failed) while the built CLI is missing.
// The real scenario is SKIPPED (not failed) unless TWO_BROTHERS_REAL_E2E=1
// and both LM Studio models are listed by /v1/models.
// Iteration aid (mirrors packages/harness/e2e): TWO_BROTHERS_E2E_ONLY=<substr>
// runs only scenario blocks whose label contains the substring.

import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { createServer, Socket } from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

import { ensurePackagedWebFresh } from './web-freshness.mjs'
import { HERMETIC_LABELS, hermeticResultNames } from './scenario-registry.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
/**
 * The built CLI. `TWO_BROTHERS_E2E_CLI` is an optional iteration seam that
 * points at a different built package layout (the default is the repo's
 * `packages/harness/dist`); the packaged web copy is then resolved next to
 * that layout, exactly like `resolveDefaultWebDist` does for the server.
 */
const TS_CLI = process.env.TWO_BROTHERS_E2E_CLI
  ? path.resolve(process.env.TWO_BROTHERS_E2E_CLI)
  : path.join(ROOT, 'packages', 'harness', 'dist', 'cli.js')
const NODE_SCRIPTED = path.join(HERE, 'fixtures', 'scripted-server.mjs')
const ACCEPTANCE_FIXTURE = path.resolve(HERE, 'fixtures', 'acceptance-pass.mjs')
const ACCEPTANCE_DELAYED_FIXTURE = path.resolve(HERE, 'fixtures', 'acceptance-delayed.mjs')
const WEB_DIST_INDEX = path.join(ROOT, 'web', 'dist', 'index.html')
const WEB_DIST_DIR = path.join(ROOT, 'web', 'dist')
/** The copy the TS server serves first in a checkout (see server.ts). */
const PACKAGED_WEB_DIR = path.resolve(path.dirname(TS_CLI), '..', 'web')
const TASK_TEXT = 'Plan a migration from Redis to Valkey'
const HELLO_FILE = 'e2e-hello.txt'

// -- backend -----------------------------------------------------------------
// The built TypeScript CLI is the only backend; without it every scenario is
// reported as SKIP instead of being attempted.
const tsAvailable = fs.existsSync(TS_CLI)

// -- real-model scenario (opt-in) ------------------------------------------------
// LM Studio serves both roles over the OpenAI-compatible API; no api_key needed.
const LMSTUDIO_BASE = process.env.TWO_BROTHERS_LM_BASE || 'http://172.18.0.1:1234/v1'
// Role model ids default to the LM Studio pair; any OpenAI-compatible endpoint
// can be driven by overriding them (and TWO_BROTHERS_LM_BASE).
const SENIOR_MODEL = process.env.TWO_BROTHERS_E2E_SENIOR_MODEL || 'spark-x2.6-4b@q4_k_m'
const JUNIOR_MODEL = process.env.TWO_BROTHERS_E2E_JUNIOR_MODEL || 'lfm3-1.7b'
const REAL_TASK = 'In one sentence: what is a reversible migration?'
const REAL_DEADLINE_MS = Number(process.env.TWO_BROTHERS_E2E_DEADLINE_MS) || 10 * 60 * 1000
const LM_PROBE_MS = 5000

// Optional iteration filter for scenario blocks (empty = the full suite).
const ONLY_SCENARIO = (process.env.TWO_BROTHERS_E2E_ONLY ?? '').trim().toLowerCase()
const scenarioSelected = (label) => !ONLY_SCENARIO || label.toLowerCase().includes(ONLY_SCENARIO)

/** In-scenario skip: reported as SKIP (never FAIL), like a missing fixture. */
class SkipError extends Error {}

const results = []
const children = new Set()
let browser = null
let browserLabel = ''

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// All E2E temp dirs live under <repo>/.e2e-tmp (gitignored), not os.tmpdir().
// `TWO_BROTHERS_E2E_TMP_ROOT` is an optional iteration seam for a sealed
// workspace where the default root is not writable; it never leaves the repo.
const TMP_ROOT = process.env.TWO_BROTHERS_E2E_TMP_ROOT
  ? path.resolve(process.env.TWO_BROTHERS_E2E_TMP_ROOT)
  : path.join(ROOT, '.e2e-tmp')
function tmpDir(prefix) {
  fs.mkdirSync(TMP_ROOT, { recursive: true })
  return fs.mkdtempSync(path.join(TMP_ROOT, `${prefix}-`))
}

/**
 * Temp dirs created by shared helpers (the workspace folder added inside the
 * New session dialog). Scenario-specific dirs keep their own finally cleanup;
 * these are removed by the end-of-run sweep so a helper can stay self-contained.
 */
const scratchDirs = new Set()
function scratchDir(prefix) {
  const dir = tmpDir(prefix)
  scratchDirs.add(dir)
  return dir
}

// Node's fs.rmSync(..., {recursive:true}) silently no-ops on this machine
// (OneDrive-synced tree); walking + unlink + rmdir works. Retry for handles
// released shortly after the backend process is killed.
function rmTree(target, attempts = 5) {
  for (let i = 0; i < attempts; i++) {
    try {
      walkRemove(target)
      return
    } catch (e) {
      if (i === attempts - 1) throw e
      // synchronous 300 ms pause
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300)
    }
  }
}

function walkRemove(target) {
  if (!fs.existsSync(target)) return
  const st = fs.lstatSync(target)
  if (st.isDirectory() && !st.isSymbolicLink()) {
    for (const entry of fs.readdirSync(target)) walkRemove(path.join(target, entry))
    fs.rmdirSync(target)
  } else {
    fs.unlinkSync(target)
  }
}

function log(msg) {
  process.stdout.write(msg + '\n')
}

// -- browser console guard ------------------------------------------------------
// Every scenario attaches this collector and asserts before passing, so any
// app-side console error / uncaught page error (e.g. a TypeError inside a Vue
// computed) fails the scenario instead of passing silently.
function attachRunTracker(page) {
  if (page.__tbRunTrackerAttached) return
  page.__tbRunTrackerAttached = true
  page.__tbSubmittedRun = null
  page.on('response', (res) => {
    let url
    try {
      url = new URL(res.url())
    } catch {
      return
    }
    if (res.request().method() !== 'POST' || url.pathname !== '/api/runs') return
    page.__tbPendingSubmission = false
    if (!res.ok()) {
      page.__tbSubmittedRun = null
      return
    }
    void res
      .json()
      .then((body) => {
        if (body && typeof body === 'object' && typeof body.run_id === 'string') {
          page.__tbSubmittedRun = { origin: url.origin, runId: body.run_id }
        }
      })
      .catch(() => undefined)
  })
}

function attachConsoleGuard(page) {
  const errors = []
  attachRunTracker(page)
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`)
  })
  page.on('pageerror', (e) => {
    errors.push(`pageerror: ${e.message ?? String(e)}`)
  })
  return {
    /**
     * Assert no console/page errors, optionally allowing explicitly expected
     * diagnostics. Use `allow` only for a deliberate synthetic response the
     * scenario itself injects (Chromium logs one "Failed to load resource"
     * console error per 4xx/5xx fetch); never for an app-side TypeError.
     */
    assertClean(allow = []) {
      const unexpected = errors.filter((error) => !allow.some((re) => re.test(error)))
      assert.ok(
        unexpected.length === 0,
        `browser console must stay clean — got ${unexpected.length} error(s):\n${unexpected.join('\n')}`,
      )
    },
  }
}

/**
 * One browser context + page + console guard for a scenario. The caller closes
 * the context (and kills the backend) in its `finally`.
 */
async function newScenarioPage() {
  const context = await browser.newContext()
  const page = await context.newPage()
  const consoleGuard = attachConsoleGuard(page)
  return { context, page, consoleGuard }
}

/** Resolve a session file name from its readable title (API-side event checks). */
async function sessionNameByTitle(base, title) {
  const sessions = await (await fetch(`${base}/api/sessions`)).json()
  const match = sessions.find((session) => session.title === title)
  assert.ok(match, `session titled "${title}" missing from /api/sessions`)
  return match.name
}

// -- web build ----------------------------------------------------------------

async function ensureWebBuild() {
  if (fs.existsSync(WEB_DIST_INDEX)) return
  log('web/dist missing — running `npm run build` in web/ ...')
  await new Promise((resolve, reject) => {
    const p = spawn('npm', ['run', 'build'], {
      cwd: path.join(ROOT, 'web'),
      stdio: 'inherit',
      windowsHide: true,
    })
    children.add(p)
    p.on('exit', (code) => {
      children.delete(p)
      code === 0 ? resolve() : reject(new Error(`web build failed (exit ${code})`))
    })
  })
  if (!fs.existsSync(WEB_DIST_INDEX)) throw new Error('web build produced no dist/index.html')
}

/**
 * The backend serves the packaged `packages/harness/web` copy before the repo's
 * `web/dist` (see `packages/harness/src/server.ts`), so a stale packaged copy
 * silently shadows a fresh web build and the suite would test old UI. Compare
 * the trees by path set + file content and re-run the publisher's copy (the same
 * `cpSync` as `scripts/sync-web.mjs`, building nothing) when they differ. This
 * is a local file copy — still offline, hermetic and deterministic — and fresh
 * trees are a no-op; a missing build fails with the exact command to run.
 */
function ensureFreshPackagedWeb() {
  const freshness = ensurePackagedWebFresh({
    sourceDir: WEB_DIST_DIR,
    targetDir: PACKAGED_WEB_DIR,
  })
  if (freshness.synced) {
    log(
      `packaged web: resynced packages/harness/web from web/dist ` +
        `(${freshness.files} files; ${freshness.reasons.join('; ')})`,
    )
  } else {
    log(`packaged web: fresh (${freshness.files} files)`)
  }
}

// -- free ports ----------------------------------------------------------------

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

async function portFree(port, timeoutMs = 5000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const free = await new Promise((resolve) => {
      const sock = new Socket()
      sock.setTimeout(800)
      sock.once('connect', () => {
        sock.destroy()
        resolve(false)
      })
      sock.once('timeout', () => {
        sock.destroy()
        resolve(false)
      })
      sock.once('error', () => resolve(true))
      sock.connect(port, '127.0.0.1')
    })
    if (free) return true
    await sleep(250)
  }
  return false
}

// -- backend process management -------------------------------------------------

/**
 * Every server handle spawnServer() has produced and no killBackend()/sweep has
 * reaped yet. The end-of-run cleanup and the signal/fatal paths walk this
 * registry, so an interrupted scenario can never leave a backend behind; a
 * handle removes itself on kill().
 */
const servers = new Set()

/**
 * Kill a process together with its whole tree. Windows has no POSIX process
 * groups, so this shells out to `taskkill /T /F` (the same tree-kill the
 * per-scenario cleanup already used); elsewhere it kills the child directly
 * (the spawned servers have no children of their own). Always resolves — a
 * dead PID is the outcome either way, and a stale PID must never fail the run.
 */
function killPidTree(pid, child = null) {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve())
    } else {
      try {
        if (child) child.kill('SIGKILL')
        else process.kill(pid, 'SIGKILL')
      } catch {}
      resolve()
    }
  })
}

/** Spawn a server process; returns an idempotent handle whose kill() reaps the tree. */
function spawnServer(args, label, { bin = process.execPath, env = process.env } = {}) {
  const p = spawn(bin, args, { cwd: ROOT, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  children.add(p)
  p.stderr?.on('data', () => {})
  p.stdout?.on('data', () => {})
  const handle = {
    pid: p.pid,
    killed: false,
    async kill() {
      if (this.killed) return
      this.killed = true
      servers.delete(handle)
      if (p.exitCode === null && !p.signalCode) await killPidTree(p.pid, p)
      // reap zombies / stragglers
      for (let i = 0; i < 20 && p.exitCode === null; i++) await sleep(100)
    },
  }
  servers.add(handle)
  p.on('exit', () => children.delete(p))
  return handle
}

async function waitForServer(port, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  let lastErr = null
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/sessions`)
      if (res.ok) return
      lastErr = new Error(`HTTP ${res.status}`)
    } catch (e) {
      lastErr = e
    }
    await sleep(250)
  }
  throw new Error(`server on :${port} did not become ready (${lastErr?.message ?? 'timeout'})`)
}

/** Poll the scripted model server's /v1/models until it answers. */
async function waitForModelServer(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  let lastErr = null
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/v1/models`)
      if (res.ok) return
      lastErr = new Error(`HTTP ${res.status}`)
    } catch (e) {
      lastErr = e
    }
    await sleep(250)
  }
  throw new Error(`scripted model server on :${port} did not become ready (${lastErr?.message ?? 'timeout'})`)
}

/** Ambient TWO_BROTHERS_* env must never leak into a TS run: every scenario
 *  pins exactly the provider/compaction/approval settings it needs. */
function tsEnv(overrides = {}) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.startsWith('TWO_BROTHERS_')) delete env[key]
  }
  return { ...env, TWO_BROTHERS_MODEL_EFFORTS: 'off', ...overrides }
}

/**
 * Start the TypeScript backend; waits for readiness; always pair with
 * killBackend().
 *   kind     'mock'     -> the backend's built-in deterministic mock provider
 *            'fixture'  -> scripted deterministic responses:
 *                          fixtures/scripted-server.mjs is an
 *                          OpenAI-compatible model server the backend talks to
 *                          (provider=openai)
 *   scenario fixture scenario name (approval | slow | plan | folding | delete |
 *            reasoning | cooperation)
 *   lingerMs optional --linger-ms forwarded to the fixture (slow's first
 *            answer delay; folding's second-run deliverable delay; cooperation's
 *            `e2e-steer` opening delay)
 *   helperModel optional --helper-model forwarded to the fixture (the
 *            `helper-write` delegation's per-call model override and the child
 *            request's model id; default leaves the fixture's `e2e-helper`)
 *   streamChunkMs optional --stream-chunk-ms forwarded to the fixture (the
 *            `stream-follow` paced opening's chunk cadence; the touch scenario
 *            pins it explicitly)
 *   recordFile optional --record-file forwarded to the fixture (the
 *            `provider-discovery` scenario asserts the request headers the
 *            harness sent, e.g. x-goog-api-key on the Google probe)
 *   mcpConfig optional --mcp-config path forwarded to `serve` (the
 *            `settings-mcp` scenario points it at a fixture config naming a
 *            fast-failing local stub server)
 *   pluginsDir optional --plugins-dir forwarded to `serve` (scenarios that
 *            exercise plugin discovery/load against a temp plugins directory)
 *   acceptanceDelayMs optional: swap the executable-acceptance command for
 *            fixtures/acceptance-delayed.mjs with that hold, so a mock work run
 *            stays `running` long enough to queue tasks behind it (0/absent =
 *            the fixed acceptance-pass fixture every other scenario uses)
 * The returned handle may carry a `modelServer` (fixture runs) that
 * killBackend() tears down with the backend itself, plus its `modelBase`
 * (the OpenAI-compatible `/v1` URL a helper route can point at).
 */
async function startBackend({ kind, scenario, lingerMs, helperModel, streamChunkMs, recordFile, mcpConfig, pluginsDir, acceptanceDelayMs }) {
  const port = await freePort()
  const dir = tmpDir('tb-e2e-ts')
  // Every handle spawned below; on failure the scenario never sees a backend
  // handle, so this function must reap its own processes and temp dir before
  // rethrowing — otherwise a never-ready backend is orphaned.
  const spawned = []
  let modelServer = null
  let modelBase = null
  let env
  try {
    if (kind === 'mock') {
      env = tsEnv({ TWO_BROTHERS_PROVIDER: 'mock' })
    } else {
      const modelPort = await freePort()
      const modelArgs = [NODE_SCRIPTED, '--port', String(modelPort), '--scenario', scenario]
      if (Number.isFinite(lingerMs)) modelArgs.push('--linger-ms', String(lingerMs))
      if (Number.isFinite(streamChunkMs)) modelArgs.push('--stream-chunk-ms', String(streamChunkMs))
      if (typeof helperModel === 'string' && helperModel !== '')
        modelArgs.push('--helper-model', helperModel)
      if (typeof recordFile === 'string' && recordFile !== '')
        modelArgs.push('--record-file', recordFile)
      modelServer = spawnServer(modelArgs, 'ts-model')
      spawned.push(modelServer)
      await waitForModelServer(modelPort)
      modelBase = `http://127.0.0.1:${modelPort}/v1`
      env = tsEnv({
        TWO_BROTHERS_PROVIDER: 'openai',
        TWO_BROTHERS_BASE_URL: modelBase,
        // Origin binding requires the shared URL/key pair; the fixture ignores the key.
        TWO_BROTHERS_API_KEY: 'e2e-key',
        TWO_BROTHERS_SENIOR_MODEL: 'e2e-senior',
        TWO_BROTHERS_JUNIOR_MODEL: 'e2e-junior',
      })
    }
    const serveArgs = [
      TS_CLI,
      'serve',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--sessions-dir',
      dir,
    ]
    // The executable-acceptance gate: the fixed pass fixture, or the delayed
    // variant when a scenario needs a mock work run held `running`.
    const acceptanceCommand =
      Number.isFinite(acceptanceDelayMs) && acceptanceDelayMs > 0
        ? [process.execPath, ACCEPTANCE_DELAYED_FIXTURE, String(acceptanceDelayMs)]
        : [process.execPath, ACCEPTANCE_FIXTURE]
    serveArgs.push('--accept-command', JSON.stringify(acceptanceCommand))
    if (typeof mcpConfig === 'string' && mcpConfig !== '')
      serveArgs.push('--mcp-config', mcpConfig)
    if (typeof pluginsDir === 'string' && pluginsDir !== '')
      serveArgs.push('--plugins-dir', pluginsDir)
    const server = spawnServer(serveArgs, `ts-${kind}`, { env })
    spawned.push(server)
    await waitForServer(port)
    return { port, dir, server, modelServer, modelBase, base: `http://127.0.0.1:${port}` }
  } catch (e) {
    for (const handle of spawned.reverse()) await handle.kill().catch(() => {})
    rmTree(dir)
    throw e
  }
}

async function killBackend(be) {
  await be.server.kill()
  if (be.modelServer) await be.modelServer.kill()
  if (!(await portFree(be.port))) {
    throw new Error(`port ${be.port} still occupied after kill`)
  }
}

/** Sibling of startBackend() for a plain `serve` — no --provider mock,
 *  no scripted fixture; role models come from PUT /api/settings instead.
 *  Same self-cleanup contract as startBackend() on readiness failure. */
async function startPlainBackend() {
  const port = await freePort()
  const dir = tmpDir('tb-e2e-real')
  const server = spawnServer(
    [TS_CLI, 'serve', '--host', '127.0.0.1', '--port', String(port), '--sessions-dir', dir],
    'real',
    { env: tsEnv() },
  )
  try {
    await waitForServer(port)
  } catch (e) {
    await server.kill().catch(() => {})
    rmTree(dir)
    throw e
  }
  return { port, dir, server, modelServer: null, base: `http://127.0.0.1:${port}` }
}

// -- real-model probes ------------------------------------------------------------

/** Model ids advertised by LM Studio, or an empty set on any failure. */
async function probeLmStudio() {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), LM_PROBE_MS)
  try {
    const res = await fetch(`${LMSTUDIO_BASE}/models`, { signal: ctrl.signal })
    if (!res.ok) return new Set()
    const data = await res.json()
    return new Set((data.data ?? []).map((m) => m.id))
  } catch {
    return new Set()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Follow /api/runs/{run_id}/events until the run_end event (or the deadline).
 *
 * The single-shot fetch proved flaky on this machine: Windows severs the
 * long-lived SSE socket mid-run (undici `TypeError: terminated`), and a
 * silently hung connection otherwise sat until the deadline. This follower
 * therefore mirrors the app's own EventSource contract: it tracks the SSE
 * `id:` cursor and reconnects with `?after=N` after any error or premature
 * close, while keeping the hard overall deadline unchanged. A stall is
 * reported with the run record's status so a slow/stuck model (product
 * behavior) is distinguishable from a lost test-client stream.
 */
async function followRunEvents(base, runId, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  const events = []
  let after = 0
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      let record = 'unreachable'
      try {
        const rec = await (await fetch(`${base}/api/runs/${runId}`)).json()
        record = `${rec.status}${rec.error ? ` (${String(rec.error).slice(0, 200)})` : ''}`
      } catch {}
      throw new Error(
        `run ${runId} did not reach run_end within ${Math.round(timeoutMs / 60000)} min ` +
          `(run record at deadline: ${record})`,
      )
    }
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), remaining)
    try {
      const res = await fetch(`${base}/api/runs/${runId}/events?after=${after}`, {
        signal: ctrl.signal,
      })
      if (!res.ok || !res.body) throw new Error(`GET events -> HTTP ${res.status}`)
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let sep
        while ((sep = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, sep)
          buf = buf.slice(sep + 2)
          const idLine = block.split('\n').find((l) => l.startsWith('id: '))
          const cursor = idLine ? Number(idLine.slice(4)) : NaN
          for (const line of block.split('\n')) {
            if (!line.startsWith('data: ')) continue
            if (Number.isFinite(cursor)) after = cursor
            const ev = JSON.parse(line.slice('data: '.length))
            events.push(ev)
            if (ev.type === 'run_end') return events
          }
        }
      }
      // The backend closes the response only after delivering run_end; an
      // early close is a dropped connection — reconnect from the cursor.
      log(`[real] SSE stream closed before run_end (after=${after}) — reconnecting`)
    } catch (e) {
      if (e?.name === 'AbortError') {
        // overall deadline — diagnosed at the top of the next iteration
      } else {
        log(`[real] SSE follow error: ${e.message} — reconnecting after=${after}`)
      }
    } finally {
      clearTimeout(timer)
    }
  }
}

// -- browser --------------------------------------------------------------------

async function launchBrowser() {
  const attempts = [
    { label: 'msedge (headless)', opts: { channel: 'msedge', headless: true } },
    { label: 'chrome (headless)', opts: { channel: 'chrome', headless: true } },
    { label: 'msedge (headful)', opts: { channel: 'msedge', headless: false } },
    { label: 'chrome (headful)', opts: { channel: 'chrome', headless: false } },
  ]
  const errors = []
  for (const a of attempts) {
    try {
      browser = await chromium.launch(a.opts)
      browserLabel = a.label
      return
    } catch (e) {
      errors.push(`${a.label}: ${e.message.split('\n')[0]}`)
    }
  }
  throw new Error(`no browser could be launched:\n  ${errors.join('\n  ')}`)
}

// -- waiting helper ---------------------------------------------------------------

async function waitFor(fn, { timeout = 15000, interval = 250, desc = 'condition' } = {}) {
  const start = Date.now()
  let lastErr = null
  while (Date.now() - start < timeout) {
    try {
      const v = await fn()
      if (v) return v
    } catch (e) {
      lastErr = e
    }
    await sleep(interval)
  }
  throw new Error(
    `timeout (${timeout} ms) waiting for ${desc}${lastErr ? ` — last error: ${lastErr.message}` : ''}`,
  )
}

// -- shared UI steps ----------------------------------------------------------------

async function addWorkspaceViaDialog(page, dirPath) {
  await page.click('button[aria-label="Add workspace"]')
  const dialog = page.locator('[role="dialog"][aria-label="Add workspace"]')
  await dialog.waitFor({ state: 'visible' })
  // the workspace finder: edit the path directly, then confirm the current folder
  await dialog.locator('button[aria-label="Edit path"]').click()
  const pathInput = dialog.locator('input[aria-label="Folder path"]')
  await pathInput.fill(dirPath)
  await pathInput.press('Enter')
  await waitFor(
    async () =>
      (await dialog.locator('.wsf-current-path').innerText()).trim() === dirPath,
    { desc: 'finder to list the target folder' },
  )
  await dialog.getByRole('button', { name: 'Add workspace', exact: true }).click()
  await dialog.waitFor({ state: 'hidden', timeout: 10000 })
}

async function workspaceOptions(page) {
  return page.locator('select[title="Filter sessions by workspace"] option').allInnerTexts()
}

/** Ensure the sidebar filter offers `name`; add the workspace via the UI if
 *  not. App.vue refreshes the workspace list on `workspace-created`, so no
 *  page reload is needed after adding. */
async function ensureWorkspace(page, dirPath, name) {
  const opts = await workspaceOptions(page)
  if (opts.includes(name)) return
  await addWorkspaceViaDialog(page, dirPath)
  await waitFor(async () => (await workspaceOptions(page)).includes(name), {
    desc: `workspace "${name}" in filter`,
  })
}

async function selectWorkspaceFilter(page, name) {
  await page.locator('select[title="Filter sessions by workspace"]').selectOption({ label: name })
}

/**
 * Add a workspace folder from inside the already-open New session dialog: its
 * "Add folder…" action swaps the modal to the finder step, and confirming
 * returns to the choose step with the new workspace picked.
 */
async function addWorkspaceInSessionDialog(dialog) {
  const dir = scratchDir('tb-e2e-ws-dialog')
  await dialog.locator('button[data-focus-target="add-folder"]').click()
  await dialog.locator('button[aria-label="Edit path"]').click()
  const pathInput = dialog.locator('input[aria-label="Folder path"]')
  await pathInput.fill(dir)
  await pathInput.press('Enter')
  await waitFor(async () => (await dialog.locator('.wsf-current-path').innerText()).trim() === dir, {
    desc: 'the dialog finder to list the new workspace folder',
  })
  await dialog.getByRole('button', { name: 'Add workspace', exact: true }).click()
  await waitFor(async () => (await dialog.locator('.ns-workspaces').count()) === 1, {
    desc: 'the New session dialog to return to its workspace list',
  })
  return dir
}

/** Register a workspace through the API (a hermetic temp folder). */
async function createApiWorkspace(base, dir, name) {
  const created = await apiCall(base, 'POST', '/api/workspaces', {
    path: dir,
    ...(name ? { name } : {}),
  })
  assert.equal(created.status, 201, `POST /api/workspaces -> HTTP ${created.status}: ${created.text}`)
  assert.ok(created.json?.id, 'POST /api/workspaces returned no id')
  return created.json.id
}

/**
 * Bind a directly seeded (flat) session to a workspace through its metadata
 * sidecar. The seeded-run scenarios write the session JSONL themselves and must
 * keep the flat layout, so they seed the link the same way they seed the log.
 */
function bindSeededWorkspace(be, sessionName, workspaceId) {
  const stem = sessionName.replace(/\.jsonl$/, '')
  const metaPath = path.join(be.dir, `${stem}.meta.json`)
  const meta = fs.existsSync(metaPath)
    ? JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
    : {}
  fs.writeFileSync(
    metaPath,
    JSON.stringify({ ...meta, workspace_id: workspaceId }, null, 2),
    'utf-8',
  )
}

async function createSession(page, title) {
  await page.click('button[aria-label="New session"]')
  const dialog = page.locator('[role="dialog"][aria-label="New session"]')
  await dialog.waitFor({ state: 'visible' })
  // A session always needs a workspace ("select a workspace to start"). With an
  // empty registry, add one through the dialog's own "Add folder…" finder; when
  // the registry has entries but none is preselected, pick one explicitly — the
  // same choices an operator makes. Create is never clicked while disabled.
  if ((await dialog.locator('.ns-workspaces .ns-ws').count()) === 0) {
    await addWorkspaceInSessionDialog(dialog)
  } else if ((await dialog.locator('.ns-workspaces input[type="radio"]:checked').count()) === 0) {
    await dialog.locator('.ns-workspaces .ns-ws').first().click()
  }
  if (title) await dialog.locator('input').first().fill(title)
  await dialog.getByRole('button', { name: 'Create' }).click()
  await dialog.waitFor({ state: 'hidden', timeout: 10000 })
  await page.locator('.chat-scroll').waitFor({ state: 'visible' })
  // The dialog closes before App.vue's onCreateSession finishes
  // (`await refreshSessions()` then `await loadSession(name)`), so for a few
  // milliseconds `selected` — and therefore the composer's target session —
  // still points at the PREVIOUS session. A send or a DOM assertion issued in
  // that window races the switch: reasoning-replay posted its plain run into
  // the reasoning session (whose sidecar therefore never saw it) and folding
  // counted the previous session's `.fold-toggle` rows. Both flakes reproduce
  // on base c445eee. The new session's title only renders once loadSession()
  // has installed its transcript and `selected`, so it is the switch's own
  // "rendered" marker; wait for it before returning.
  if (title) {
    await waitFor(
      async () => (await page.locator('.chat-title').innerText()).trim() === title,
      { desc: `the new session "${title}" to become the rendered session` },
    )
  }
}

const MODE_LABELS = { consult: 'Consult', work: 'Work', auto: 'Auto' }

/** Open the composer's cooperation-mode popover and pick a mode. */
async function chooseMode(page, mode) {
  await page.locator('button[data-testid="composer-mode"]').click()
  const menu = page.locator('#composer-mode-menu')
  await menu.waitFor({ state: 'visible' })
  await menu.locator(`.mode-option:has(.mode-title:text-is("${MODE_LABELS[mode]}"))`).click()
}

/**
 * Send a task. The provider is never chosen in the composer anymore: it comes
 * from the backend environment (TWO_BROTHERS_PROVIDER / scripted fixture) or
 * the `?provider=` dev URL flag — scenarios pin it via startBackend's env.
 */
async function sendTask(page, task, { mode = 'consult' } = {}) {
  if (mode !== 'consult') await chooseMode(page, mode)
  if (page.__tbRunTrackerAttached) {
    page.__tbPendingSubmission = true
    page.__tbSubmittedRun = null
  }
  await page.locator('textarea.composer-input').fill(task)
  await page.locator('textarea.composer-input').press('Enter')
}

async function isTrackedRunTerminal(run) {
  try {
    const res = await fetch(`${run.origin}/api/runs/${encodeURIComponent(run.runId)}`)
    if (!res.ok) return false
    const record = await res.json()
    return ['completed', 'failed', 'cancelled'].includes(record?.status)
  } catch {
    return false
  }
}

/**
 * Wait until the followed run finishes (Stop button gone, Send visible again).
 *
 * `run` ({origin, runId}) overrides the submission tracker: wait for ONE
 * explicit backend run instead of the last submitted one. Needed when a
 * queued successor re-arms the tracker while the scenario still waits on the
 * run it just stopped — the tracker would otherwise gate on the successor,
 * which the pool promotes and finishes in the meantime, and the wait would
 * pass only after the successor is already gone.
 */
async function waitForRunEnd(page, timeout = 90000, run = null) {
  await waitFor(
    async () => {
      if (!run && page.__tbPendingSubmission) return false
      const tracked = run ?? page.__tbSubmittedRun

      if (tracked && !(await isTrackedRunTerminal(tracked))) return false
      return (
        (await page.locator('form[aria-label="New task"] button:has-text("Stop")').count()) === 0 &&
        (await page.locator('form[aria-label="New task"] button[type="submit"]').count()) === 1
      )
    },
    { timeout, desc: 'run to finish (tracked backend record terminal and Send button back)' },
  )
  if (!run && page.__tbRunTrackerAttached) page.__tbSubmittedRun = null

}

// -- scenario: chat + resume --------------------------------------------------------

async function scenarioChat(runner) {
  const be = await startBackend({ kind: 'mock' })
  const wsDir = tmpDir("tb-e2e-ws-chat")
  const wsName = path.basename(wsDir)
  const context = await browser.newContext()
  const page = await context.newPage()
  const consoleGuard = attachConsoleGuard(page)
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, 'E2E chat session')

    await sendTask(page, TASK_TEXT)
    await waitForRunEnd(page)

    // the run-end reload of persisted envelopes is async — wait for content first
    const decision = page.locator('.chat-group.side-senior .bubble.bubble-highlight')
    await decision.waitFor({ timeout: 15000 })

    // three distinct speakers
    for (const side of ['side-operator', 'side-senior', 'side-junior']) {
      assert.ok(
        (await page.locator(`.chat-group.${side}`).count()) >= 1,
        `expected at least one .chat-group.${side}`,
      )
    }
    const speakers = new Set(
      await page.locator('.chat-group .speaker-name').allInnerTexts(),
    )
    for (const who of ['You', 'Senior', 'Junior']) {
      assert.ok(speakers.has(who), `speaker "${who}" missing (got: ${[...speakers].join(', ')})`)
    }

    // final senior decision, highlighted; its chip rides the group header
    assert.equal(await decision.count(), 1, 'expected exactly one highlighted senior decision')
    const decisionGroup = page.locator('.chat-group.side-senior:has(.bubble.bubble-highlight)')
    const kindChip = await decisionGroup.locator('.group-header .kind-chip').innerText()
    assert.equal(kindChip.trim().toLowerCase(), 'decision')

    const decisionLayout = await decisionGroup.evaluate((group) => {
      const box = (el) => {
        const r = el.getBoundingClientRect()
        return {
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
        }
      }
      const header = group.querySelector('.group-header')
      const bubble = group.querySelector('.bubble.bubble-highlight')
      const body = bubble.querySelector('.bubble-body')
      const content = group.querySelector('.group-content')
      const plainBody = [
        ...document.querySelectorAll(
          '.chat-group.side-senior .bubble:not(.bubble-highlight) .bubble-body',
        ),
      ].find((el) => (el.textContent || '').trim().length > 0)
      const style = getComputedStyle(bubble)
      return {
        header: box(header),
        name: box(header.querySelector('.speaker-name')),
        time: header.querySelector('time') ? box(header.querySelector('time')) : null,
        chip: box(header.querySelector('.kind-chip')),
        body: box(body),
        content: box(content),
        plainBody: plainBody ? box(plainBody) : null,
        background: style.backgroundColor,
        borderTop: style.borderTopWidth,
        borderLeft: style.borderLeftWidth,
        paddingLeft: style.paddingLeft,
        paddingRight: style.paddingRight,
      }
    })
    const centerY = (r) => (r.top + r.bottom) / 2

    // the header line reads name → time → DECISION, all on one row
    assert.ok(decisionLayout.time, 'the decision header must keep the time visible')
    assert.ok(
      decisionLayout.name.right <= decisionLayout.time.left + 0.5,
      `the speaker name must precede the time (name right ${decisionLayout.name.right}, time left ${decisionLayout.time.left})`,
    )
    assert.ok(
      decisionLayout.time.right <= decisionLayout.chip.left + 0.5,
      `the decision chip must follow the time (time right ${decisionLayout.time.right}, chip left ${decisionLayout.chip.left})`,
    )
    assert.ok(
      Math.abs(centerY(decisionLayout.chip) - centerY(decisionLayout.name)) <= 2,
      `the decision chip must sit on the speaker/time line ` +
        `(chip center ${centerY(decisionLayout.chip)}, name center ${centerY(decisionLayout.name)})`,
    )
    assert.ok(
      decisionLayout.chip.top >= decisionLayout.header.top - 0.5 &&
        decisionLayout.chip.bottom <= decisionLayout.header.bottom + 0.5,
      'the decision chip must stay inside the group header',
    )

    // the decision body owns the transcript column: no boxed inset, full width
    assert.ok(decisionLayout.plainBody, 'a sibling plain senior bubble must exist for the column edge')
    assert.ok(
      Math.abs(decisionLayout.body.left - decisionLayout.plainBody.left) <= 1,
      `the decision body must start at the message column edge ` +
        `(decision ${decisionLayout.body.left}, plain ${decisionLayout.plainBody.left})`,
    )
    assert.ok(
      Math.abs(decisionLayout.body.right - decisionLayout.content.right) <= 1,
      `the decision body must use the full column width ` +
        `(body right ${decisionLayout.body.right}, column right ${decisionLayout.content.right})`,
    )
    assert.equal(decisionLayout.background, 'rgba(0, 0, 0, 0)', 'the decision bubble must not paint a box')
    assert.equal(decisionLayout.borderTop, '0px', 'the decision bubble must not draw a border')
    assert.equal(decisionLayout.borderLeft, '0px', 'the decision bubble must not draw a border')
    assert.equal(decisionLayout.paddingLeft, '0px', 'the decision body must not be inset')
    assert.equal(decisionLayout.paddingRight, '0px', 'the decision body must not be inset')

    // no raw protocol JSON / transcript markers leaked into the UI
    const transcript = await page.locator('.chat-scroll').innerText()
    assert.ok(!transcript.includes('{"v":1'), 'raw protocol JSON visible in chat')
    assert.ok(!transcript.includes('[[TASK]]'), 'raw [[TASK]] marker visible in chat')
    assert.ok(
      !transcript.includes('[[REPAIR_REQUEST]]'),
      'raw [[REPAIR_REQUEST]] marker visible in chat',
    )

    // -- per-message actions never cover the bubble (visual regression) ------
    // A one-word operator turn reproduces the tightest layout: the fork,
    // rewind and copy controls must sit beside the bubble, never over "OK".
    await sendTask(page, 'OK')
    await waitForRunEnd(page)
    await waitFor(
      async () => (await page.locator('.chat-group.side-operator').count()) === 2,
      { desc: 'the second operator turn after the short task' },
    )
    const shortTurn = page.locator('.chat-group.side-operator').last()
    await shortTurn.scrollIntoViewIfNeeded()
    const shortWrap = shortTurn.locator('.bubble-wrap')
    await shortWrap.hover()
    const toolbar = shortTurn.locator('.bubble-actions')
    await toolbar.waitFor({ state: 'visible' })
    await waitFor(
      async () => (await toolbar.evaluate((el) => getComputedStyle(el).opacity)) === '1',
      { desc: 'the per-message toolbar to appear on hover' },
    )
    const actionLayout = await shortTurn.evaluate((group) => {
      const bubble = group.querySelector('.bubble')
      const body = bubble.querySelector('.bubble-body') ?? bubble
      const actions = group.querySelector('.bubble-actions')
      const textRange = document.createRange()
      textRange.selectNodeContents(body)
      const rect = (el) => el.getBoundingClientRect().toJSON()
      return {
        text: body.textContent.trim(),
        bubble: rect(bubble),
        textRect: textRange.getBoundingClientRect().toJSON(),
        actions: rect(actions),
        buttons: [...actions.querySelectorAll('button')].map((button) => ({
          label: button.textContent.trim(),
          ...rect(button),
        })),
      }
    })
    assert.equal(actionLayout.text, 'OK', 'the short operator turn must stay a one-word bubble')
    assert.ok(
      actionLayout.actions.right <= actionLayout.bubble.left + 0.5,
      `the action row must sit outside the bubble (row=${JSON.stringify(actionLayout.actions)}, bubble=${JSON.stringify(actionLayout.bubble)})`,
    )
    for (const button of actionLayout.buttons) {
      assert.ok(
        !rectsOverlap(button, actionLayout.textRect),
        `the ${button.label} action overlaps the message text (button=${JSON.stringify(button)}, text=${JSON.stringify(actionLayout.textRect)})`,
      )
    }
    for (let i = 0; i < actionLayout.buttons.length; i++) {
      for (let j = i + 1; j < actionLayout.buttons.length; j++) {
        assert.ok(
          !rectsOverlap(actionLayout.buttons[i], actionLayout.buttons[j]),
          `per-message actions overlap each other: ${actionLayout.buttons[i].label}/${actionLayout.buttons[j].label}`,
        )
      }
    }
    // Keyboard focus reveals the same toolbar (no hover required).
    await page.mouse.move(0, 0)
    await waitFor(
      async () => (await toolbar.evaluate((el) => getComputedStyle(el).opacity)) === '0',
      { desc: 'the toolbar to hide when the pointer leaves' },
    )
    await toolbar.locator('button').first().focus()
    await waitFor(
      async () => (await toolbar.evaluate((el) => getComputedStyle(el).opacity)) === '1',
      { desc: 'the toolbar to appear for keyboard focus' },
    )

    // -- quote appends to the unsent draft (never replaces, never sends) ------
    const composerInput = page.locator('textarea.composer-input')
    await composerInput.fill('Keep this draft')
    await shortWrap.hover()
    await shortTurn.locator('.bubble-quote').click()
    const quotedWhole = await composerInput.inputValue()
    assert.equal(
      quotedWhole,
      'Keep this draft\n\n> OK\n\n',
      `the whole-message quote must append after the draft (got ${JSON.stringify(quotedWhole)})`,
    )
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      'composer-input',
      'quoting must focus the composer',
    )
    assert.equal(
      await composerInput.evaluate((el) => el.selectionStart),
      quotedWhole.length,
      'the caret must sit after the inserted quote',
    )

    // A live selection inside the bubble body is quoted instead of the whole
    // message; the action must read it before the browser clears it.
    await composerInput.fill('Selection draft')
    const decisionBubble = decision.first()
    const decisionWrap = decisionBubble.locator('xpath=..')
    const decisionBody = decisionBubble.locator('.bubble-body')
    await decisionBubble.scrollIntoViewIfNeeded()
    await decisionWrap.hover()
    const selectedText = await decisionBody.evaluate((body) => {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
      let node = walker.nextNode()
      while (node && !node.textContent) node = walker.nextNode()
      if (!node || !node.textContent) return ''
      const range = document.createRange()
      range.setStart(node, 0)
      range.setEnd(node, Math.min(24, node.textContent.length))
      const selection = window.getSelection()
      if (!selection) return ''
      selection.removeAllRanges()
      selection.addRange(range)
      return selection.toString()
    })
    assert.ok(selectedText.trim().length > 0, 'the selection probe must select decision text')
    await decisionWrap.locator('.bubble-quote').click()
    const quotedSelection = await composerInput.inputValue()
    // Build the exact expected blockquote from the selected text. This proves
    // the selection branch ran; the whole-message fallback would produce a
    // different (much longer) quote and fail this equality.
    const expectedQuote =
      selectedText
        .replace(/\r\n?|[\u2028\u2029]/gu, '\n')
        .trim()
        .split('\n')
        .map((line) => (line.trim() === '' ? '>' : `> ${line}`))
        .join('\n') + '\n\n'
    assert.equal(
      quotedSelection,
      `Selection draft\n\n${expectedQuote}`,
      `the selection quote must append the exact selected block (got ${JSON.stringify(quotedSelection)})`,
    )
    assert.ok(
      !quotedSelection.includes('> OK'),
      'a fresh selection must not reuse the earlier whole-message quote',
    )

    consoleGuard.assertClean()
    runner.pass('chat')

    // -- resume: reload, session list + history
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    const item = page.locator('.session-item', { hasText: 'E2E chat session' })
    assert.ok((await item.count()) === 1, 'session with readable title missing after reload')
    await item.first().click()
    await page.locator('.chat-group.side-senior .bubble.bubble-highlight').first().waitFor()
    const history = await page.locator('.chat-scroll').innerText()
    assert.ok(history.includes(TASK_TEXT.slice(0, 20)), 'conversation history not rendered')
    assert.ok(!history.includes('{"v":1'), 'raw protocol JSON visible after reload')
    assert.ok(!history.includes('[[REPAIR_REQUEST]]'), 'raw [[REPAIR_REQUEST]] marker after reload')

    // -- rewind preview revision: external append refuses, refresh succeeds ---
    const listResponse = await fetch(`${be.base}/api/sessions`)
    assert.equal(listResponse.status, 200, 'session list must remain readable')
    const sessionNames = (await listResponse.json())
      .map((session) => session.name)
      .filter((name) => typeof name === 'string' && name.endsWith('.jsonl'))
    assert.equal(sessionNames.length, 1, 'the chat scenario owns exactly one persisted session')
    const sessionName = sessionNames[0]
    const sessionFile = path.join(be.dir, sessionName)
    const sidecarFile = path.join(be.dir, 'runtime', `${sessionName}.events.jsonl`)
    const detailPath = `/api/sessions/${encodeURIComponent(sessionName)}`
    const rewindPath = `${detailPath}/rewind`
    const openRewindConfirmation = async () => {
      const turn = page.locator('.chat-group.side-operator').filter({ hasText: 'OK' })
      await turn.waitFor({ state: 'visible' })
      await turn.locator('.bubble-wrap').hover()
      const button = turn.locator('button.bubble-rewind')
      await button.waitFor({ state: 'visible' })
      await waitFor(async () => !(await button.isDisabled()), {
        desc: 'the selected turn to become rewindable',
      })
      await button.click()
      const dialog = page.locator('.app-dialog').filter({
        has: page.locator('.app-dialog__title', { hasText: 'Rewind conversation to here?' }),
      })
      await dialog.waitFor({ state: 'visible' })
      return dialog
    }

    // A missing revision (older backend or malformed detail) must disable the
    // destructive confirmation and never degrade into a tokenless POST.
    let stripRevision = true
    const detailWithoutRevision = async (route) => {
      if (!stripRevision) return route.continue()
      const response = await route.fetch()
      const body = await response.json()
      delete body.revision
      await route.fulfill({ response, json: body })
    }
    await page.route(`**${detailPath}`, detailWithoutRevision)
    const missingRevisionResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname === detailPath,
    )
    await item.first().click()
    await missingRevisionResponse
    await waitFor(
      async () => (await page.locator('.chat-group.side-operator').count()) === 2,
      { desc: 'the session to reload without a preview revision' },
    )
    const missingRevisionDialog = await openRewindConfirmation()
    const missingConfirm = missingRevisionDialog.locator('button.rewind-confirm')
    assert.equal(await missingConfirm.isDisabled(), true, 'missing revision must disable confirmation')
    assert.match(
      await missingRevisionDialog.locator('.rewind-error[role="alert"]').innerText(),
      /Refresh the session and preview again before rewinding/,
    )
    await page.evaluate(() => {
      const original = globalThis.fetch
      globalThis.__rewindFetchProbe = { original, calls: 0 }
      globalThis.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        if (
          (init?.method ?? 'GET') === 'POST' &&
          new URL(url, globalThis.location.href).pathname.endsWith('/rewind')
        ) {
          globalThis.__rewindFetchProbe.calls += 1
        }
        return original.call(globalThis, input, init)
      }
    })
    await missingConfirm.evaluate((button) => button.click())
    assert.equal(
      await page.evaluate(() => globalThis.__rewindFetchProbe.calls),
      0,
      'a missing revision must not send even a tokenless rewind request',
    )
    await page.evaluate(() => {
      globalThis.fetch = globalThis.__rewindFetchProbe.original
      delete globalThis.__rewindFetchProbe
    })
    await missingRevisionDialog.locator('button.rewind-cancel').click()
    stripRevision = false
    await page.unroute(`**${detailPath}`, detailWithoutRevision)
    const restoredRevisionResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname === detailPath,
    )
    await item.first().click()
    await restoredRevisionResponse

    const previewResponse = await fetch(`${be.base}${detailPath}`)
    assert.equal(previewResponse.status, 200, 'session detail must expose a preview revision')
    const previewDetail = await previewResponse.json()
    assert.match(previewDetail.revision, /^rev1:[0-9a-f]{64}$/)
    assert.ok(fs.existsSync(sidecarFile), 'the completed run must have a runtime sidecar')

    const rewindDialog = await openRewindConfirmation()
    const maxSeq = Math.max(...previewDetail.events.map((event) => event.seq))
    const external = {
      v: 1,
      id: `msg-external-${maxSeq + 1}`,
      seq: maxSeq + 1,
      ts: '2026-11-30T00:00:00Z',
      from: 'user',
      to: 'senior',
      kind: 'message',
      payload: { text: 'External append after the rewind preview' },
    }
    // Deterministic external writer: no timing sleep and no model/run admission.
    fs.appendFileSync(sessionFile, `${JSON.stringify(external)}\n`, 'utf-8')
    const appendedBytes = fs.readFileSync(sessionFile)
    const sidecarBytes = fs.readFileSync(sidecarFile)

    const conflictResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === rewindPath,
    )
    await rewindDialog.locator('button.rewind-confirm').click()
    const conflictResponse = await conflictResponsePromise
    assert.equal(conflictResponse.status(), 409, 'an append after preview must be refused')
    const conflictBody = await conflictResponse.json()
    assert.match(conflictBody.detail, /session changed since preview; refresh the session and preview again/)
    assert.equal(
      conflictResponse.request().postDataJSON().expected_revision,
      previewDetail.revision,
      'confirmation must send the frozen preview revision',
    )
    const conflictError = rewindDialog.locator('.rewind-error[role="alert"]')
    await conflictError.waitFor({ state: 'visible' })
    assert.match(await conflictError.innerText(), /refresh the session and preview again/i)
    assert.equal(
      await page.locator('.command-notice', { hasText: 'Rewound:' }).count(),
      0,
      'a stale preview must never report success',
    )
    assert.deepEqual(fs.readFileSync(sessionFile), appendedBytes, '409 must not rewrite the JSONL')
    assert.deepEqual(fs.readFileSync(sidecarFile), sidecarBytes, '409 must not clear the sidecar')

    // Refresh the exact session, derive a new preview from the appended log,
    // then confirm the same selected task successfully with the new token.
    await rewindDialog.locator('button.rewind-cancel').click()
    const refreshResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        new URL(response.url()).pathname === detailPath,
    )
    await item.first().click()
    const refreshedDetail = await (await refreshResponsePromise).json()
    assert.match(refreshedDetail.revision, /^rev1:[0-9a-f]{64}$/)
    assert.notEqual(refreshedDetail.revision, previewDetail.revision)
    await waitFor(
      async () => (await page.locator('.chat-group.side-operator').count()) === 3,
      { desc: 'the externally appended task to appear after refresh' },
    )
    const refreshedDialog = await openRewindConfirmation()
    const successResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === rewindPath,
    )
    await refreshedDialog.locator('button.rewind-confirm').click()
    const successResponse = await successResponsePromise
    assert.equal(successResponse.status(), 200, 'the refreshed matching preview must succeed')
    assert.equal(
      successResponse.request().postDataJSON().expected_revision,
      refreshedDetail.revision,
      'the re-preview must send its own fresh revision',
    )
    const rewindNotice = page.locator('.command-notice', { hasText: 'Rewound:' })
    await rewindNotice.waitFor({ timeout: 10000 })
    await waitFor(
      async () => {
        const text = await page.locator('.chat-scroll').innerText()
        return text.includes(TASK_TEXT) && !text.includes('OK')
      },
      { desc: 'the refreshed rewind to keep the first task and remove the selected suffix' },
    )
    const finalEvents = fs
      .readFileSync(sessionFile, 'utf-8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    assert.ok(finalEvents.some((event) => event.payload?.text === TASK_TEXT))
    assert.ok(!finalEvents.some((event) => event.payload?.text === 'OK'))
    assert.ok(!finalEvents.some((event) => event.payload?.text === external.payload.text))
    assert.equal(fs.existsSync(sidecarFile), false, 'success clears the runtime sidecar')

    consoleGuard.assertClean([
      /Failed to load resource: the server responded with a status of 409 \(Conflict\)/,
    ])
    runner.pass('resume')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: user-message navigator ------------------------------------------------
//
// The transcript is seeded directly through the on-disk store (the same flat
// JSONL the backend serves), so the scenario stays hermetic and instant: 120
// operator messages alternating with senior replies project to 240 rows, and
// the newest-200 window hides the first 40.

async function scenarioHistoryNav(runner) {
  const be = await startBackend({ kind: 'mock' })
  const { context, page, consoleGuard } = await newScenarioPage()
  /** seq of user message i (1-based): the seed writes two envelopes per turn. */
  const userSeq = (i) => 2 * i - 1
  try {
    const created = await apiCall(be.base, 'POST', '/api/sessions', {
      title: 'E2E history nav',
    })
    assert.ok(created.json?.name, `create session -> HTTP ${created.status}`)
    const session = created.json.name
    const rows = []
    const t0 = Date.UTC(2026, 10, 10, 12, 0, 0)
    let seq = 1
    for (let i = 1; i <= 120; i += 1) {
      const text = `Nav probe ${String(i).padStart(3, '0')} — alpha bravo charlie delta echo`
      rows.push({
        v: 1,
        id: `msg-${seq}`,
        seq,
        ts: new Date(t0 + (seq - 1) * 30_000).toISOString(),
        from: 'user',
        to: 'senior',
        kind: 'message',
        payload: { text },
      })
      seq += 1
      rows.push({
        v: 1,
        id: `msg-${seq}`,
        seq,
        ts: new Date(t0 + (seq - 1) * 30_000).toISOString(),
        from: 'senior',
        to: 'user',
        kind: 'message',
        payload: { text: `Acknowledged probe ${i}.` },
      })
      seq += 1
    }
    fs.writeFileSync(
      path.join(be.dir, session),
      rows.map((row) => JSON.stringify(row)).join('\n') + '\n',
      'utf-8',
    )

    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await page
      .locator('nav[aria-label="Sessions"]')
      .getByText('E2E history nav', { exact: true })
      .click()
    await page.locator('.chat-scroll').waitFor()

    // the transcript is paged: 40 of 240 rows hide behind "show earlier"
    await page.locator('button.show-earlier').waitFor({ state: 'visible' })

    const trigger = page.locator('.history-nav-trigger')
    await trigger.waitFor({ state: 'visible' })
    assert.equal(await trigger.getAttribute('aria-label'), 'Your messages (120)')

    // -- list: all operator messages, chronological, single-line excerpts ------
    await trigger.click()
    const panel = page.locator('#history-nav-panel')
    await panel.waitFor({ state: 'visible' })
    const items = panel.locator('.history-nav-item')
    assert.equal(await items.count(), 120, 'every operator message is listed')
    assert.match(
      await items.first().locator('.history-nav-excerpt').innerText(),
      /Nav probe 001/,
      'the first entry is the oldest message',
    )
    assert.match(
      await items.nth(99).locator('.history-nav-excerpt').innerText(),
      /Nav probe 100/,
      'entries are chronological by message, not by group',
    )
    assert.match(
      await items.last().locator('.history-nav-excerpt').innerText(),
      /Nav probe 120/,
      'the last entry is the newest message',
    )

    // -- keyboard: open focuses an item, arrows move, Escape returns focus ------
    await waitFor(
      async () =>
        page.evaluate(() =>
          document.activeElement?.classList.contains('history-nav-item'),
        ),
      { desc: 'focus to land inside the navigator on open' },
    )
    const focusedExcerpt = async () =>
      page.evaluate(
        () => document.activeElement?.querySelector('.history-nav-excerpt')?.textContent ?? '',
      )
    const firstFocused = await focusedExcerpt()
    await page.keyboard.press('ArrowDown')
    await waitFor(
      async () => (await focusedExcerpt()) !== firstFocused,
      { desc: 'ArrowDown to move between entries' },
    )
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden', timeout: 10000 })
    assert.equal(
      await page.evaluate(() => document.activeElement === document.querySelector('.history-nav-trigger')),
      true,
      'Escape returns focus to the trigger',
    )

    // -- jump to a rendered message: scroll + focus + active mirror -------------
    await trigger.click()
    await panel.waitFor({ state: 'visible' })
    await panel.locator('.history-nav-item', { hasText: 'Nav probe 100' }).click()
    await panel.waitFor({ state: 'hidden', timeout: 10000 })
    const target = page.locator(`[data-history-nav-target="${userSeq(100)}"]`)
    await waitFor(
      async () =>
        page.evaluate(
          (seq) => document.activeElement?.getAttribute('data-history-nav-target') === seq,
          String(userSeq(100)),
        ),
      { desc: 'the jumped-to bubble to hold focus' },
    )
    await waitFor(
      async () =>
        target.evaluate((el) => {
          const sc = el.closest('.chat-scroll')
          if (!sc) return false
          const r = el.getBoundingClientRect()
          const v = sc.getBoundingClientRect()
          return r.top >= v.top - 1 && r.bottom <= v.bottom + 1
        }),
      { desc: 'the jumped-to bubble to be scrolled into view' },
    )
    const distanceFromBottom = await page.evaluate(() => {
      const el = document.querySelector('.chat-scroll')
      return el.scrollHeight - el.scrollTop - el.clientHeight
    })
    assert.ok(
      distanceFromBottom > 200,
      `jumping to history must leave the bottom pin (distance ${distanceFromBottom})`,
    )

    // the active entry mirrors the visible message, marked by more than color
    await trigger.click()
    await panel.waitFor({ state: 'visible' })
    const current = panel.locator('.history-nav-item[aria-current="true"]')
    assert.match(await current.innerText(), /Nav probe 100/, 'aria-current mirrors the visible message')
    assert.equal(
      await current.evaluate((el) => getComputedStyle(el).fontWeight),
      '600',
      'the active entry carries a non-color cue',
    )
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden', timeout: 10000 })

    // -- jump to a hidden message: the paged window grows until it renders ------
    await trigger.click()
    await panel.waitFor({ state: 'visible' })
    await panel.locator('.history-nav-item', { hasText: 'Nav probe 001' }).click()
    await waitFor(
      async () => (await page.locator('button.show-earlier').count()) === 0,
      { desc: 'the window to grow until nothing is hidden' },
    )
    const firstTarget = page.locator(`[data-history-nav-target="${userSeq(1)}"]`)
    await firstTarget.waitFor({ state: 'visible' })
    await waitFor(
      async () =>
        page.evaluate(
          (seq) => document.activeElement?.getAttribute('data-history-nav-target') === seq,
          String(userSeq(1)),
        ),
      { desc: 'the first message to hold focus after window growth' },
    )
    assert.match(await firstTarget.innerText(), /Nav probe 001/)
    await waitFor(
      async () =>
        firstTarget.evaluate((el) => {
          const sc = el.closest('.chat-scroll')
          const r = el.getBoundingClientRect()
          const v = sc.getBoundingClientRect()
          return r.top >= v.top - 1 && r.bottom <= v.bottom + 1
        }),
      { desc: 'the grown-window target to be scrolled into view' },
    )

    // -- empty state: a session without operator messages is honest -------------
    const empty = await apiCall(be.base, 'POST', '/api/sessions', {
      title: 'E2E history nav empty',
    })
    assert.ok(empty.json?.name, `create empty session -> HTTP ${empty.status}`)
    const emptyRows = [1, 2].map((n) => ({
      v: 1,
      id: `only-${n}`,
      seq: n,
      ts: new Date(t0 + n * 30_000).toISOString(),
      from: 'senior',
      to: 'user',
      kind: 'message',
      payload: { text: `Senior note ${n}.` },
    }))
    fs.writeFileSync(
      path.join(be.dir, empty.json.name),
      emptyRows.map((row) => JSON.stringify(row)).join('\n') + '\n',
      'utf-8',
    )
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await page
      .locator('nav[aria-label="Sessions"]')
      .getByText('E2E history nav empty', { exact: true })
      .click()
    const emptyTrigger = page.locator('.history-nav-trigger')
    await emptyTrigger.waitFor({ state: 'visible' })
    assert.equal(await emptyTrigger.getAttribute('aria-label'), 'Your messages (0)')
    await emptyTrigger.click()
    const emptyPanel = page.locator('#history-nav-panel')
    await emptyPanel.waitFor({ state: 'visible' })
    assert.match(
      await emptyPanel.locator('.history-nav-empty').innerText(),
      /No messages from you/,
      'the no-user-message state says so honestly',
    )
    assert.equal(await emptyPanel.locator('.history-nav-item').count(), 0)
    await page.keyboard.press('Escape')
    await emptyPanel.waitFor({ state: 'hidden', timeout: 10000 })

    consoleGuard.assertClean()
    runner.pass('history-nav')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- scenario: transcript scroll stability --------------------------------------------
//
// Regression: with more rows than the render window and earlier history
// loaded, a live append advances the window start and unmounts the top rows
// without scroll compensation, yanking the reader. The transcript is seeded
// through the on-disk store (400 rows), the reader loads one earlier chunk
// (window = 300 rows) and scrolls away from the bottom; a live mock run then
// appends rows. The anchored row must keep its viewport position.

async function scenarioTranscriptStability(runner) {
  const be = await startBackend({ kind: 'mock' })
  const wsDir = tmpDir('tb-e2e-ws-stability')
  const { context, page, consoleGuard } = await newScenarioPage()
  /** seq of user message i (1-based): the seed writes two envelopes per turn. */
  const userSeq = (i) => 2 * i - 1
  const ANCHOR_TURN = 75
  try {
    // A run never starts without a workspace; the seed stays flat (direct JSONL
    // write) and gets the link through its metadata sidecar.
    const workspaceId = await createApiWorkspace(be.base, wsDir, 'e2e stability ws')
    const created = await apiCall(be.base, 'POST', '/api/sessions', {
      title: 'E2E transcript stability',
    })
    assert.ok(created.json?.name, `create session -> HTTP ${created.status}`)
    const session = created.json.name
    const rows = []
    const t0 = Date.UTC(2026, 10, 10, 12, 0, 0)
    let seq = 1
    for (let i = 1; i <= 200; i += 1) {
      const text = `Stability probe ${String(i).padStart(3, '0')} — alpha bravo charlie delta echo`
      rows.push({
        v: 1,
        id: `msg-${seq}`,
        seq,
        ts: new Date(t0 + (seq - 1) * 30_000).toISOString(),
        from: 'user',
        to: 'senior',
        kind: 'message',
        payload: { text },
      })
      seq += 1
      rows.push({
        v: 1,
        id: `msg-${seq}`,
        seq,
        ts: new Date(t0 + (seq - 1) * 30_000).toISOString(),
        from: 'senior',
        to: 'user',
        kind: 'message',
        payload: { text: `Acknowledged probe ${i}.` },
      })
      seq += 1
    }
    fs.writeFileSync(
      path.join(be.dir, session),
      rows.map((row) => JSON.stringify(row)).join('\n') + '\n',
      'utf-8',
    )
    bindSeededWorkspace(be, session, workspaceId)

    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await page
      .locator('nav[aria-label="Sessions"]')
      .getByText('E2E transcript stability', { exact: true })
      .click()
    await page.locator('.chat-scroll').waitFor()

    // 400 rows hide the oldest 200 behind "show earlier"
    const earlier = page.locator('button.show-earlier')
    await earlier.waitFor({ state: 'visible' })
    assert.match(await earlier.innerText(), /\(200 more\)/, 'the seed hides 200 rows')

    // load one chunk: the window renders rows 101..400
    await earlier.click()
    await waitFor(async () => /\(100 more\)/.test(await earlier.innerText()), {
      desc: 'one earlier chunk to load',
    })

    // anchor on a row safely below the top chunk a few appends will unmount,
    // parked a quarter viewport down, away from the bottom pin
    const anchorSeq = String(userSeq(ANCHOR_TURN))
    const anchor = page.locator(`[data-history-nav-target="${anchorSeq}"]`)
    await anchor.waitFor({ state: 'visible' })
    const measure = () =>
      page.evaluate((s) => {
        const sc = document.querySelector('.chat-scroll')
        const a = sc?.querySelector(`[data-history-nav-target="${s}"]`)
        if (!sc || !a) return null
        return {
          offset: a.getBoundingClientRect().top - sc.getBoundingClientRect().top,
          fromBottom: sc.scrollHeight - sc.scrollTop - sc.clientHeight,
        }
      }, anchorSeq)
    await page.evaluate((s) => {
      const sc = document.querySelector('.chat-scroll')
      const a = sc.querySelector(`[data-history-nav-target="${s}"]`)
      const delta = a.getBoundingClientRect().top - sc.getBoundingClientRect().top
      sc.scrollTop = sc.scrollTop + delta - sc.clientHeight * 0.25
    }, anchorSeq)
    const before = await measure()
    assert.ok(before, 'anchor measurable before the run')
    assert.ok(
      before.fromBottom > 200,
      `the reader must be away from the bottom before the run (fromBottom ${before.fromBottom})`,
    )

    // a live run appends envelopes; the window start advances and the top
    // rows unmount — the anchored row must not move in the viewport
    await sendTask(page, 'Stability live append probe')
    await waitForRunEnd(page)
    const decision = page.locator('.chat-group.side-senior .bubble.bubble-highlight')
    await decision.waitFor({ timeout: 15000 })
    const labelBefore = '(100 more)'
    await waitFor(async () => (await earlier.innerText()) !== labelBefore, {
      desc: 'live growth to advance the window (top rows unmounted)',
    })

    await anchor.waitFor({ state: 'visible' })
    const after = await measure()
    assert.ok(after, 'anchor still rendered after the run')
    assert.ok(
      Math.abs(after.offset - before.offset) <= 1,
      `the anchored row must keep its viewport position ` +
        `(before ${before.offset.toFixed(2)}, after ${after.offset.toFixed(2)})`,
    )
    assert.ok(
      after.fromBottom > 200,
      `the reader must not be yanked toward the bottom (fromBottom ${after.fromBottom})`,
    )
    assert.match(await anchor.innerText(), /Stability probe 075/, 'the anchor row is intact')

    // the transcript is still paged and honest after the growth
    assert.match(await earlier.innerText(), /Show earlier messages \(\d+ more\)/)

    consoleGuard.assertClean()
    runner.pass('transcript-stability')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: streaming scroll follow ------------------------------------------------
//
// Companion to transcript-stability for the streaming phase of a run. The
// transcript is seeded through the on-disk store (200 turns -> 400 rows) and
// the reader pages in all of it, so the rendered window starts at row 0 and
// every live append unmounts a top row. The scripted model server paces the
// run's senior opening as genuinely paced SSE content chunks (see
// fixtures/scripted-server.mjs), so the run's ephemeral `.stream-md` draft
// grows over hundreds of milliseconds while an in-page sampler records one
// sample per animation frame: the draft's text length, the anchored row's
// viewport offset and the reader's distance from the bottom. Cross-process
// polling cannot reliably bracket a live stream, so the sampler runs in the
// page and the scenario analyzes the recorded frames:
//
//   1. a reader who wheeled up away from the bottom must keep the anchored
//      row at its viewport offset while `.stream-md` grows — growth below the
//      viewport must not yank the reader (offset stable, fromBottom never
//      collapses toward the bottom pin) — and must still be parked after the
//      run-end envelope burst;
//   2. after scrolling back to the bottom, the same run shape must follow:
//      every streamed frame finds the reader pinned at the bottom.

async function scenarioStreamFollow(runner) {
  const be = await startBackend({ kind: 'fixture', scenario: 'stream-follow' })
  const wsDir = tmpDir('tb-e2e-ws-stream-follow')
  const { context, page, consoleGuard } = await newScenarioPage()
  /** seq of user message i (1-based): the seed writes two envelopes per turn. */
  const userSeq = (i) => 2 * i - 1
  const ANCHOR_TURN = 150
  /** Consecutive streamed frames where the draft text grew. */
  const growthPairs = (samples) => {
    const pairs = []
    for (let i = 1; i < samples.length; i += 1) {
      const prev = samples[i - 1]
      const cur = samples[i]
      if (cur.hasStream && prev.hasStream && cur.len > prev.len) pairs.push([prev, cur])
    }
    return pairs
  }
  try {
    // A run never starts without a workspace; the seed stays flat (direct JSONL
    // write) and gets the link through its metadata sidecar.
    const workspaceId = await createApiWorkspace(be.base, wsDir, 'e2e stream follow ws')
    const created = await apiCall(be.base, 'POST', '/api/sessions', {
      title: 'E2E stream follow',
    })
    assert.ok(created.json?.name, `create session -> HTTP ${created.status}`)
    const session = created.json.name
    const rows = []
    const t0 = Date.UTC(2026, 10, 10, 12, 0, 0)
    let seq = 1
    for (let i = 1; i <= 200; i += 1) {
      const text = `Stream probe ${String(i).padStart(3, '0')} — alpha bravo charlie delta echo`
      rows.push({
        v: 1,
        id: `msg-${seq}`,
        seq,
        ts: new Date(t0 + (seq - 1) * 30_000).toISOString(),
        from: 'user',
        to: 'senior',
        kind: 'message',
        payload: { text },
      })
      seq += 1
      rows.push({
        v: 1,
        id: `msg-${seq}`,
        seq,
        ts: new Date(t0 + (seq - 1) * 30_000).toISOString(),
        from: 'senior',
        to: 'user',
        kind: 'message',
        payload: { text: `Acknowledged probe ${i}.` },
      })
      seq += 1
    }
    fs.writeFileSync(
      path.join(be.dir, session),
      rows.map((row) => JSON.stringify(row)).join('\n') + '\n',
      'utf-8',
    )
    bindSeededWorkspace(be, session, workspaceId)

    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await page
      .locator('nav[aria-label="Sessions"]')
      .getByText('E2E stream follow', { exact: true })
      .click()
    await page.locator('.chat-scroll').waitFor()

    // open all the history: two chunks bring the window start to row 0, so a
    // live append unmounts a top row instead of merely growing the DOM
    const earlier = page.locator('button.show-earlier')
    await earlier.waitFor({ state: 'visible' })
    assert.match(await earlier.innerText(), /\(200 more\)/, 'the seed hides 200 rows')
    await earlier.click()
    await waitFor(async () => /\(100 more\)/.test(await earlier.innerText()), {
      desc: 'the first earlier chunk to load',
    })
    await earlier.click()
    await waitFor(async () => (await earlier.count()) === 0, {
      desc: 'the second earlier chunk to load (nothing hidden)',
    })

    // anchor on a row safely below the top rows a live run will unmount,
    // parked a quarter viewport down, away from the bottom pin
    const anchorSeq = String(userSeq(ANCHOR_TURN))
    const anchor = page.locator(`[data-history-nav-target="${anchorSeq}"]`)
    await anchor.waitFor({ state: 'visible' })
    const measure = () =>
      page.evaluate((s) => {
        const sc = document.querySelector('.chat-scroll')
        const a = sc?.querySelector(`[data-history-nav-target="${s}"]`)
        if (!sc || !a) return null
        return {
          offset: a.getBoundingClientRect().top - sc.getBoundingClientRect().top,
          fromBottom: sc.scrollHeight - sc.scrollTop - sc.clientHeight,
        }
      }, anchorSeq)
    await page.evaluate((s) => {
      const sc = document.querySelector('.chat-scroll')
      const a = sc.querySelector(`[data-history-nav-target="${s}"]`)
      const delta = a.getBoundingClientRect().top - sc.getBoundingClientRect().top
      sc.scrollTop = sc.scrollTop + delta - sc.clientHeight * 0.25
    }, anchorSeq)

    // detach the bottom pin with a real wheel scroll over the transcript
    const scBox = (await page.locator('.chat-scroll').boundingBox()) ?? {}
    assert.ok(scBox.width > 0, 'the transcript must be wheel-scrollable')
    await page.mouse.move(scBox.x + scBox.width / 2, scBox.y + scBox.height / 2)
    await page.mouse.wheel(0, -600)
    await sleep(200)
    const parked = await measure()
    assert.ok(parked, 'anchor measurable after the wheel')
    assert.ok(
      parked.fromBottom > 200,
      `wheeling up must park the reader away from the bottom (fromBottom ${parked.fromBottom})`,
    )

    // frame-accurate in-page sampler: one sample per animation frame for the
    // whole scenario (see the scenario header for why it lives in the page)
    await page.evaluate((sel) => {
      const sc = document.querySelector('.chat-scroll')
      const samples = []
      window.__streamScrollSamples = samples
      const tick = () => {
        const a = sc.querySelector(sel)
        const md = document.querySelector('.stream-md')
        samples.push({
          len: md ? md.textContent.length : 0,
          hasStream: md !== null,
          offset: a ? a.getBoundingClientRect().top - sc.getBoundingClientRect().top : null,
          fromBottom: sc.scrollHeight - sc.scrollTop - sc.clientHeight,
        })
        window.__streamScrollRaf = requestAnimationFrame(tick)
      }
      window.__streamScrollRaf = requestAnimationFrame(tick)
    }, `[data-history-nav-target="${anchorSeq}"]`)
    const peekSamples = () => page.evaluate(() => window.__streamScrollSamples)
    const readSamples = () =>
      page.evaluate(() => {
        cancelAnimationFrame(window.__streamScrollRaf)
        return window.__streamScrollSamples
      })
    /** Push a labelled marker into the sample stream (phase attribution). */
    const markSample = (label) =>
      page.evaluate((l) => {
        window.__streamScrollSamples.push({ mark: l })
      }, label)
    /** Consecutive real samples whose anchored-row offset jumped (> 1.5 px). */
    const driftEvents = (samples) => {
      const events = []
      let prev = null
      let mark = 'start'
      for (const s of samples) {
        if (s.mark !== undefined) {
          mark = s.mark
          continue
        }
        if (s.offset === null) {
          prev = null
          continue
        }
        if (prev && Math.abs(s.offset - prev.offset) > 1.5) {
          events.push(
            `${mark}#${events.length} ${prev.offset.toFixed(2)}->${s.offset.toFixed(2)} ` +
              `(stream=${s.hasStream} len=${s.len} fromBottom=${s.fromBottom.toFixed(2)})`,
          )
        }
        prev = s
      }
      return events.slice(0, 4)
    }

    // -- phase A: a scrolled-up reader is not yanked by stream growth --------
    await markSample('send-one')
    await sendTask(page, 'Stream scroll probe one')
    // wait for the run to be adopted before waiting on its end — the composer
    // shows Send again until then, which would let waitForRunEnd pass early
    await page
      .locator('form[aria-label="New task"] button:has-text("Stop")')
      .waitFor({ timeout: 30000 })
    await waitForRunEnd(page)
    const decision = page.locator('.chat-group.side-senior .bubble.bubble-highlight')
    await decision.waitFor({ timeout: 15000 })
    const samplesA = await peekSamples()
    const markB = samplesA.length

    const streamedA = samplesA.filter((s) => s.hasStream)
    assert.ok(
      streamedA.length >= 2,
      `the run's stream draft was not sampled (${streamedA.length} streamed frames)`,
    )
    const growthA = growthPairs(samplesA)
    assert.ok(
      growthA.length >= 1,
      `the stream draft never grew across sampled frames ` +
        `(streamed frames ${streamedA.length}, lengths ${streamedA.map((s) => s.len).join(',')})`,
    )
    for (const [prev, cur] of growthA) {
      assert.ok(
        prev.offset !== null && cur.offset !== null,
        'the anchored row unmounted while the stream grew',
      )
      assert.ok(
        Math.abs(cur.offset - prev.offset) <= 1.5,
        `stream growth moved the anchored row ` +
          `(offset ${prev.offset.toFixed(2)} -> ${cur.offset.toFixed(2)})`,
      )
      assert.ok(
        cur.fromBottom >= prev.fromBottom - 2,
        `stream growth collapsed the distance from the bottom ` +
          `(fromBottom ${prev.fromBottom.toFixed(2)} -> ${cur.fromBottom.toFixed(2)})`,
      )
    }
    const minFromBottomA = Math.min(...streamedA.map((s) => s.fromBottom))
    assert.ok(
      minFromBottomA > 200,
      `a scrolled-up reader must stay away from the bottom while streaming ` +
        `(minimum fromBottom ${minFromBottomA.toFixed(2)})`,
    )
    // the run-end envelope burst (window advance + unmount) must leave the
    // parked reader where the stream phase left them
    const lastA = samplesA[samplesA.length - 1]
    assert.ok(lastA.offset !== null, 'the anchored row unmounted during the run')
    assert.ok(
      Math.abs(lastA.offset - parked.offset) <= 3,
      `the run must not yank the parked reader ` +
        `(offset before ${parked.offset.toFixed(2)}, after ${lastA.offset.toFixed(2)}; ` +
        `drift events: ${driftEvents(samplesA).join(' | ') || 'none'})`,
    )
    assert.match(await anchor.innerText(), /Stream probe 150/, 'the anchor row is intact')

    // -- phase B: an at-bottom reader follows the same stream ----------------
    await markSample('to-bottom')
    await page.evaluate(() => {
      const sc = document.querySelector('.chat-scroll')
      sc.scrollTop = sc.scrollHeight
    })
    await sleep(200)
    const bottomProbe = await page.evaluate(() => {
      const sc = document.querySelector('.chat-scroll')
      return sc.scrollHeight - sc.scrollTop - sc.clientHeight
    })
    assert.ok(bottomProbe <= 1, `the reader must be back at the bottom (fromBottom ${bottomProbe})`)

    await markSample('send-two')
    await sendTask(page, 'Stream scroll probe two')
    // the composer shows Send again until the run is adopted — wait for the
    // Stop control first so waitForRunEnd cannot pass in that window (the
    // same discipline as the stop scenario)
    await page
      .locator('form[aria-label="New task"] button:has-text("Stop")')
      .waitFor({ timeout: 30000 })
    await waitForRunEnd(page)
    await decision.first().waitFor({ timeout: 15000 })
    const samplesB = (await readSamples()).slice(markB)

    const streamedB = samplesB.filter((s) => s.hasStream)
    assert.ok(
      streamedB.length >= 2,
      `the second run's stream draft was not sampled (${streamedB.length} streamed frames)`,
    )
    assert.ok(
      growthPairs(samplesB).length >= 1,
      `the second run's stream draft never grew across sampled frames ` +
        `(lengths ${streamedB.map((s) => s.len).join(',')})`,
    )
    for (const s of streamedB) {
      assert.ok(
        s.fromBottom <= 10,
        `an at-bottom reader must follow the stream (fromBottom ${s.fromBottom.toFixed(2)})`,
      )
    }

    consoleGuard.assertClean()
    runner.pass('stream-follow')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: streaming follow under a native touch swipe --------------------------------
//
// Touch lane for the streaming-scroll regression: with a paced scripted stream
// (fixtures/scripted-server.mjs, scenario `stream-follow`) growing the
// transcript live on a frame-floor cadence, a native touch swipe up the
// history (CDP Input.dispatchTouchEvent, hasTouch 390x844 context) must clear
// the bottom pin for good, and the live growth that follows must leave the
// reader parked.
//
// Why the fast cadence: on the unfixed app the follow flag is recomputed only
// inside the asynchronously dispatched scroll handler, so a streaming token's
// bottom pin re-arms follow whenever it lands between the gesture's scroll
// application and that scroll event (~one frame). At the old 250 ms cadence
// the scroll event won that race nearly every time — the swipe escaped follow
// by luck and the scenario passed vacuously on the unfixed base. At ~12 ms
// (client-observed ~17 ms) a token lands in the race window of essentially
// every gesture, and the re-pin becomes directly observable: while the finger
// is held still up-history, a token pin yanks the reader back to the bottom
// within one chunk period. Each swipe round therefore holds the finger still
// and polls for that yank — a bounded, observation-driven check with no
// wall-clock assertion on the gesture — and several independent rounds make a
// lucky-escape vacuous pass astronomically unlikely instead of the default.
//
// On the fixed app the gesture handlers disengage follow synchronously from
// the touchmove itself, so pins stand down from the first move on, every
// round's hold observes the reader staying parked while the transcript grows,
// and the post-growth assertions measure a genuinely settled position (two
// stable readings, never a fixed sleep). Those tail assertions anchor on a
// visible user row: window recycling rewrites scrollTop to preserve the
// reader's view during massive growth, so the honest invariant is the anchor
// row's viewport offset (plus the bottom edge receding), not a constant
// scrollTop.

/** Two consecutive scrollTop readings `stableMs` apart within `tolerance` px
 *  (bounded by `timeout`): the scroll position has actually settled, whatever
 *  the machine's gesture/inertia timing. */
async function waitForScrollQuiescence(
  measure,
  { stableMs = 100, tolerance = 0.5, timeout = 5000, desc = 'the scroll position to settle' } = {},
) {
  const start = Date.now()
  let prev = await measure()
  while (Date.now() - start < timeout) {
    await sleep(stableMs)
    const cur = await measure()
    if (Math.abs(cur.scrollTop - prev.scrollTop) <= tolerance) return cur
    prev = cur
  }
  throw new Error(
    `timeout (${timeout} ms) waiting for ${desc}: scrollTop keeps moving (last ${prev.scrollTop})`,
  )
}

/** Poll while the finger is held still after a swipe round. On the unfixed app
 *  a token pin re-pins the transcript within one chunk period (the autoscroll
 *  re-pin bug); on the fixed app the reader only drifts further up-history as
 *  the transcript grows. Returns the yanked measurement or null. */
async function pollForGestureRePin(measure, fromBottom, { windowMs = 500, intervalMs = 25, thresholdPx = 60 } = {}) {
  const start = Date.now()
  while (Date.now() - start < windowMs) {
    await sleep(intervalMs)
    const m = await measure()
    if (fromBottom(m) < thresholdPx) return m
  }
  return null
}

async function scenarioStreamFollowTouch(runner) {
  // Frame-floor cadence: keeps a live token in the application/scroll-event
  // race window on the unfixed app (see the scenario header and the fixture).
  const be = await startBackend({
    kind: 'fixture',
    scenario: 'stream-follow',
    streamChunkMs: 12,
  })
  const wsDir = tmpDir('tb-e2e-ws-stream-touch')
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  })
  const page = await context.newPage()
  const consoleGuard = attachConsoleGuard(page)
  const measure = () =>
    page.evaluate(() => {
      const el = document.querySelector('.chat-scroll')
      return {
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
      }
    })
  const fromBottom = (m) => m.scrollHeight - m.scrollTop - m.clientHeight
  try {
    // seed a scrollable transcript: 60 operator/senior turns stay inside the
    // newest-200 window (no paging compensation involved) and are tall enough
    // to remain >150px of history above the fold after the swipe.
    // A run never starts without a workspace: the flat seed gets its link
    // through the metadata sidecar (the JSONL stays directly written).
    const workspaceId = await createApiWorkspace(be.base, wsDir, 'e2e stream touch ws')
    const created = await apiCall(be.base, 'POST', '/api/sessions', {
      title: 'E2E stream follow touch',
    })
    assert.ok(created.json?.name, `create session -> HTTP ${created.status}`)
    const session = created.json.name
    const rows = []
    const t0 = Date.UTC(2026, 10, 10, 12, 0, 0)
    let seq = 1
    for (let i = 1; i <= 60; i += 1) {
      const text = `Touch probe ${String(i).padStart(3, '0')} — alpha bravo charlie delta echo`
      rows.push({
        v: 1,
        id: `msg-${seq}`,
        seq,
        ts: new Date(t0 + (seq - 1) * 30_000).toISOString(),
        from: 'user',
        to: 'senior',
        kind: 'message',
        payload: { text },
      })
      seq += 1
      rows.push({
        v: 1,
        id: `msg-${seq}`,
        seq,
        ts: new Date(t0 + (seq - 1) * 30_000).toISOString(),
        from: 'senior',
        to: 'user',
        kind: 'message',
        payload: { text: `Acknowledged probe ${i}.` },
      })
      seq += 1
    }
    fs.writeFileSync(
      path.join(be.dir, session),
      rows.map((row) => JSON.stringify(row)).join('\n') + '\n',
      'utf-8',
    )
    bindSeededWorkspace(be, session, workspaceId)

    await page.goto(be.base)
    // below 768px the sidebar starts closed: open the drawer to reach the seed
    await page.locator('button[aria-label="Show sessions"]').click()
    await page
      .locator('nav[aria-label="Sessions"]')
      .getByText('E2E stream follow touch', { exact: true })
      .click()
    await page.locator('.chat-scroll').waitFor()

    // the seeded transcript is tall and lands bottom-pinned
    await waitFor(
      async () => {
        const m = await measure()
        return m.scrollHeight - m.clientHeight > 900 ? m : null
      },
      { desc: 'the seeded transcript to exceed the viewport' },
    )
    const landed = await waitFor(
      async () => {
        const m = await measure()
        return fromBottom(m) <= 1 ? m : null
      },
      { desc: 'the seeded transcript to land bottom-pinned' },
    )

    // -- at-bottom streaming follows: the pin tracks live growth -------------
    await sendTask(page, 'Stream-follow touch probe')
    await page.locator('.stream-live').waitFor({ timeout: 30000 })
    await waitFor(
      async () => {
        const m = await measure()
        return m.scrollHeight >= landed.scrollHeight + 120 ? m : null
      },
      { timeout: 20000, desc: 'the paced stream to grow the transcript' },
    )
    await waitFor(
      async () => (await measure().then(fromBottom)) <= 1,
      { timeout: 5000, desc: 'the bottom pin to track the streaming growth' },
    )

    // -- native touch swipe up the history ------------------------------------
    // A downward finger drag inside .chat-scroll reveals earlier messages
    // (scrollTop decreases); the gesture is a native touch sequence, not a
    // wheel event or a programmatic scrollTop assignment. Each round moves the
    // finger a little and then holds it still while polling for the re-pin:
    // the unfixed app yanks the reader back to the bottom within one chunk
    // period, which is the bug this scenario exists to catch.
    const box = await page.locator('.chat-scroll').boundingBox()
    assert.ok(box, '.chat-scroll must have a bounding box')
    const startX = box.x + box.width / 2
    let fingerY = box.y + box.height * 0.4
    const cdp = await page.context().newCDPSession(page)
    const ROUND_MOVES = 4
    const ROUND_PX = 100
    const ROUNDS = 5
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: startX, y: fingerY, id: 1 }],
    })
    for (let round = 1; round <= ROUNDS; round += 1) {
      for (let i = 1; i <= ROUND_MOVES; i += 1) {
        fingerY += ROUND_PX / ROUND_MOVES
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: startX, y: fingerY, id: 1 }],
        })
        await sleep(25)
      }
      const yanked = await pollForGestureRePin(measure, fromBottom, { windowMs: 500 })
      if (yanked) {
        assert.fail(
          `round ${round}: live token growth re-pinned the transcript mid-gesture ` +
            `(reader yanked to ${fromBottom(yanked).toFixed(1)}px from the bottom while the ` +
            'finger was held still) — the autoscroll re-pin bug',
        )
      }
    }
    // the finger rested through every hold, so the gesture carries no fling
    // velocity; end it and let the scroll position settle for real (two stable
    // readings) before the parked baseline is measured
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const settled = await waitForScrollQuiescence(measure, { desc: 'the swipe to settle' })
    assert.ok(
      fromBottom(settled) > 150,
      `the swipe must park the reader away from the bottom (fromBottom ${fromBottom(settled)})`,
    )

    // anchor on the topmost visible user row: growth below the parked reader
    // slides the rendered window and rewrites scrollTop to keep that row's
    // viewport position, so the honest invariant is the ANCHOR staying put
    // (and the bottom edge receding), not a constant scrollTop
    const anchorSeq = await page.evaluate(() => {
      const sc = document.querySelector('.chat-scroll')
      const scTop = sc.getBoundingClientRect().top
      for (const el of sc.querySelectorAll('[data-history-nav-target]')) {
        const offset = el.getBoundingClientRect().top - scTop
        if (offset > -50 && offset < sc.clientHeight * 0.6) {
          return el.getAttribute('data-history-nav-target')
        }
      }
      return null
    })
    assert.ok(anchorSeq, 'a visible user row must anchor the parked reader')
    const measureAnchor = () =>
      page.evaluate((s) => {
        const sc = document.querySelector('.chat-scroll')
        const a = sc?.querySelector(`[data-history-nav-target="${s}"]`)
        if (!sc || !a) return null
        const r = a.getBoundingClientRect()
        return {
          offset: r.top - sc.getBoundingClientRect().top,
          fromBottom: sc.scrollHeight - sc.scrollTop - sc.clientHeight,
          scrollHeight: sc.scrollHeight,
        }
      }, anchorSeq)
    const parked = await measureAnchor()
    assert.ok(parked, 'the anchor row must be measured')

    // -- subsequent live growth must not move the reader ----------------------------
    // While the paced stream keeps appending rows, the anchored row must keep
    // its viewport offset (the bottom pin cleared on the reader's own gesture
    // and token growth never yanks the transcript), and the bottom edge must
    // recede as the transcript grows. A re-pin would collapse fromBottom back
    // toward zero — the same bug the rounds catch mid-gesture.
    const grown = await (async () => {
      const start = Date.now()
      while (Date.now() - start < 20000) {
        await sleep(50)
        const m = await measureAnchor()
        assert.ok(m, 'the anchor row unmounted during live growth')
        assert.ok(
          m.fromBottom >= 60,
          `live growth re-pinned the transcript (fromBottom collapsed to ${m.fromBottom.toFixed(1)}px)`,
        )
        if (m.scrollHeight >= parked.scrollHeight + 150) return m
      }
      throw new Error('timeout (20000 ms) waiting for the live stream to keep growing the transcript')
    })()
    assert.ok(
      Math.abs(grown.offset - parked.offset) <= 2,
      `live growth moved the anchored row: offset ${parked.offset.toFixed(2)} -> ${grown.offset.toFixed(2)}`,
    )
    assert.ok(
      grown.fromBottom >= parked.fromBottom + 100,
      `live growth must push the bottom edge further away (fromBottom ${parked.fromBottom.toFixed(1)} -> ${grown.fromBottom.toFixed(1)})`,
    )

    // the run-end envelope burst must not move the parked reader either
    await waitForRunEnd(page)
    await waitForScrollQuiescence(measure, { desc: 'the run-end reload to settle' })
    const settledEnd = await measureAnchor()
    assert.ok(settledEnd, 'the anchor row must survive the run-end reload')
    assert.ok(
      Math.abs(settledEnd.offset - grown.offset) <= 2,
      `the run-end reload moved the anchored row: offset ${grown.offset.toFixed(2)} -> ${settledEnd.offset.toFixed(2)}`,
    )

    consoleGuard.assertClean()
    runner.pass('stream-follow-touch')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

/** Assert a locator's box lies fully inside the viewport (nothing clipped
 *  by composer/footer chrome). */
async function assertFullyVisible(page, locator, label) {
  const box = await locator.boundingBox()
  const vp = page.viewportSize()
  assert.ok(box && vp, `${label}: element has no bounding box`)
  assert.ok(
    box.y >= 0 && box.y + box.height <= vp.height && box.x >= 0 && box.x + box.width <= vp.width,
    `${label} not fully visible in viewport (box=${JSON.stringify(box)}, viewport=${vp.width}x${vp.height})`,
  )
}

/** True when two DOMRects overlap by more than a sub-pixel seam. */
function rectsOverlap(a, b, tolerance = 0.5) {
  return (
    a.left < b.right - tolerance &&
    b.left < a.right - tolerance &&
    a.top < b.bottom - tolerance &&
    b.top < a.bottom - tolerance
  )
}

// -- scenario: approval (allow / deny) ------------------------------------------------

async function approvalFlow(runner, decision) {
  const wsDir = tmpDir(`tb-e2e-ws-appr-${decision}`)
  const wsName = path.basename(wsDir)
  const be = await startBackend({ kind: 'fixture', scenario: 'approval' })
  const context = await browser.newContext()
  const page = await context.newPage()
  const consoleGuard = attachConsoleGuard(page)
  const helloPath = path.join(wsDir, HELLO_FILE)
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, `E2E approval ${decision}`)
    // let the scripted server drive: provider comes from the backend env
    await sendTask(page, 'Write the hello file in the workspace', { mode: 'work' })

    const card = page.locator('article.approval', { hasText: 'awaiting you' })
    await card.first().waitFor({ timeout: 30000 })

    // the active request is docked above the composer, fully visible and
    // clickable — never clipped behind the composer or the usage footer
    const dock = page.locator('.approval-dock')
    await dock.waitFor({ state: 'visible', timeout: 10000 })
    assert.equal(
      await card.count(),
      1,
      `expected exactly one pending approval card (dock + timeline duplicate?), got ${await card.count()}`,
    )
    const decideBtn = dock.locator(
      'button.approval-btn',
      { hasText: decision === 'allow' ? 'Allow' : 'Deny' },
    )
    await assertFullyVisible(page, dock.locator('article.approval'), 'docked approval card')
    await assertFullyVisible(page, decideBtn, `${decision} button`)

    // the scripted fixture answers a structured reply badly once, so the run
    // emits a REPAIR_REQUEST envelope: it must surface as a neutral system
    // activity, never as a raw marker / operator bubble
    const systemActivity = page.locator('.system-activity')
    await systemActivity.first().waitFor({ timeout: 10000 })
    const activityText = await systemActivity.first().innerText()
    assert.ok(
      !activityText.includes('[[REPAIR_REQUEST]]'),
      'raw [[REPAIR_REQUEST]] marker visible in the repair activity',
    )
    const transcriptNow = await page.locator('.chat-scroll').innerText()
    assert.ok(
      !transcriptNow.includes('[[REPAIR_REQUEST]]'),
      'raw [[REPAIR_REQUEST]] marker visible in chat',
    )

    await decideBtn.click()

    await waitForRunEnd(page)

    if (decision === 'allow') {
      assert.ok(fs.existsSync(helloPath), `${helloPath} was not written after approval`)
      const diffPath = page.locator(
        'section[aria-label="Changed files"] .diff-review-file-path',
        { hasText: HELLO_FILE },
      )
      await diffPath.first().waitFor({ timeout: 10000 })
    } else {
      assert.ok(!fs.existsSync(helloPath), `${helloPath} exists although the write was denied`)
      await page
        .locator('article.approval .approval-status.approval-rejected')
        .first()
        .waitFor({ timeout: 10000 })
    }
    consoleGuard.assertClean()
    runner.pass(`approval-${decision}`)
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: approval under reduced motion ----------------------------------------------
// The reveal that pulls a pending approval card into view must not force smooth
// scrolling on reduced-motion users: under Playwright's emulated
// `prefers-reduced-motion: reduce` the card's scrollIntoView uses behavior
// 'auto' (immediate), while the highlight/approval semantics stay intact.

async function scenarioApprovalReducedMotion(runner) {
  const wsDir = tmpDir('tb-e2e-ws-appr-rm')
  const wsName = path.basename(wsDir)
  const be = await startBackend({ kind: 'fixture', scenario: 'approval' })
  const context = await browser.newContext({ reducedMotion: 'reduce' })
  await context.addInitScript(() => {
    const calls = []
    window.__approvalScrollCalls = calls
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (options) {
      calls.push({ options: options ?? null, className: String(this.className) })
      return original.call(this, options)
    }
  })
  const page = await context.newPage()
  const consoleGuard = attachConsoleGuard(page)
  const helloPath = path.join(wsDir, HELLO_FILE)
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, 'E2E approval reduced motion')
    await sendTask(page, 'Write the hello file in the workspace', { mode: 'work' })

    const card = page.locator('article.approval', { hasText: 'awaiting you' })
    await card.first().waitFor({ timeout: 30000 })

    assert.equal(
      await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches),
      true,
      'the scenario context must emulate prefers-reduced-motion: reduce',
    )

    // the reveal ran and honored the preference: every approval-card
    // scrollIntoView was immediate ('auto'), never 'smooth'
    await page.waitForFunction(() => window.__approvalScrollCalls.length > 0, null, {
      timeout: 10000,
    })
    const approvalScrolls = (await page.evaluate(() => window.__approvalScrollCalls)).filter(
      (call) => call.className.includes('approval'),
    )
    assert.ok(approvalScrolls.length > 0, 'the approval reveal never called scrollIntoView')
    for (const call of approvalScrolls) {
      assert.equal(
        call.options?.behavior,
        'auto',
        `approval reveal forced behavior=${JSON.stringify(call.options?.behavior)} under reduced motion`,
      )
      assert.equal(call.options?.block, 'nearest')
    }

    // highlight + approval semantics are unchanged (the CSS kills only the
    // animation under reduce, not the fresh marker)
    await page
      .locator('article.approval.approval-fresh')
      .first()
      .waitFor({ state: 'visible', timeout: 5000 })

    await page
      .locator('.approval-dock')
      .locator('button.approval-btn', { hasText: 'Allow' })
      .click()
    await waitForRunEnd(page)
    assert.ok(fs.existsSync(helloPath), `${helloPath} was not written after approval`)
    consoleGuard.assertClean()
    runner.pass('approval-reduced-motion')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: stop --------------------------------------------------------------------

async function scenarioStop(runner) {
  const wsDir = tmpDir('tb-e2e-ws-stop')
  const wsName = path.basename(wsDir)
  const be = await startBackend({ kind: 'fixture', scenario: 'slow' })
  const context = await browser.newContext()
  const page = await context.newPage()
  const consoleGuard = attachConsoleGuard(page)
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, 'E2E stop')
    await sendTask(page, 'Start a long-running task', { mode: 'consult' })

    const stopBtn = page.locator('form[aria-label="New task"] button:has-text("Stop")')
    await stopBtn.waitFor({ timeout: 30000 })
    // let the run actually start before stopping it
    await sleep(1500)
    await stopBtn.click()

    await page
      .locator('.toast', { hasText: 'Run stopped' })
      .first()
      .waitFor({ timeout: 20000 })

    // backend agrees the run is no longer running
    const runs = await (await fetch(`${be.base}/api/runs`)).json()
    assert.ok(
      runs.every((r) => r.status !== 'running' && r.status !== 'queued'),
      `backend still reports an active run: ${JSON.stringify(runs.map((r) => r.status))}`,
    )
    consoleGuard.assertClean()
    runner.pass('stop')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: queue-force ---------------------------------------------------------------
// A queued task can be forced into the current approval-parked run via the
// queue dock. The forced text lands in the transcript as an operator steer,
// the queued run is cancelled only after the steer is applied, and the run
// still completes normally.

async function scenarioQueueForce(runner) {
  const wsDir = tmpDir('tb-e2e-ws-queue-force')
  const wsName = path.basename(wsDir)
  const be = await startBackend({ kind: 'fixture', scenario: 'approval' })
  const context = await browser.newContext()
  const page = await context.newPage()
  const consoleGuard = attachConsoleGuard(page)
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, 'E2E queue force')

    await sendTask(page, 'Write the hello file in the workspace', { mode: 'work' })

    // Queue the next task through the API so the scenario never races the
    // composer's "sending locks while parked on an approval" rule: the first
    // run is still running here, so the second submission joins its session
    // FIFO deterministically.
    const FORCED_TASK = 'Forced queue task check'
    const queueSession = await sessionNameByTitle(be.base, 'E2E queue force')
    const queuedResponse = await fetch(`${be.base}/api/runs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ task: FORCED_TASK, session: queueSession, mode: 'work' }),
    })
    assert.equal(queuedResponse.status, 202, `POST /api/runs (queued) -> HTTP ${queuedResponse.status}`)
    const queuedBody = await queuedResponse.json()
    const forcedRunId = String(queuedBody.run_id)

    const queueRow = page.locator('.queue-row', { hasText: FORCED_TASK })
    await queueRow.first().waitFor({ timeout: 20000 })

    const approvalCard = page.locator('.approval-dock article.approval')
    await approvalCard.first().waitFor({ timeout: 30000 })
    assert.equal(
      await queueRow.locator('[data-force-run]').first().getAttribute('data-force-run'),
      forcedRunId,
      'queue row exposes the queued run id',
    )

    const forceButton = queueRow.locator('.queue-force').first()
    await waitFor(
      async () => (await forceButton.isEnabled()) && (await forceButton.innerText()).trim() === 'Send now',
      { timeout: 15000, desc: 'queue-force button enabled with Send now label' },
    )
    assert.equal(await forceButton.getAttribute('aria-disabled'), null, 'force button is enabled')

    await forceButton.click()
    await waitFor(
      async () => {
        const notice = page.locator('.command-notice-text', { hasText: 'Send requested' })
        if ((await notice.count()) > 0) return true
        const toast = page.locator('.toast', { hasText: 'Send requested' })
        return (await toast.count()) > 0
      },
      { timeout: 15000, desc: 'Send requested notice after forcing queued task' },
    )

    const beforeAllow = await apiCall(be.base, 'GET', `/api/runs/${encodeURIComponent(forcedRunId)}`)
    assert.equal(beforeAllow.status, 200, `GET /api/runs/${forcedRunId} before approval: HTTP ${beforeAllow.status}`)
    assert.equal(
      beforeAllow.json?.status,
      'queued',
      `forced run should remain queued before approval resolves, got ${JSON.stringify(beforeAllow.json?.status)}`,
    )

    await page.locator('.approval-dock button.approval-btn', { hasText: 'Allow' }).click()

    const forcedBubble = page
      .locator('.chat-group.side-operator')
      .filter({ hasText: FORCED_TASK })
      .first()
    await forcedBubble.waitFor({ timeout: 30000 })
    await forcedBubble.locator('.steer-chip').waitFor({ timeout: 10000 })
    assert.ok(
      !(await forcedBubble.innerText()).includes('[[OPERATOR STEER]]'),
      'forced steering bubble strips the raw operator-steer marker',
    )

    await queueRow.first().waitFor({ state: 'detached', timeout: 30000 })

    await waitFor(
      async () => {
        const after = await apiCall(be.base, 'GET', `/api/runs/${encodeURIComponent(forcedRunId)}`)
        return after.status === 200 && after.json?.status === 'cancelled'
      },
      { timeout: 30000, desc: 'forced queued run cancelled after steer is applied' },
    )

    await page
      .locator('.chat-group.side-senior .bubble.bubble-highlight')
      .first()
      .waitFor({ timeout: 90000 })

    consoleGuard.assertClean()
    runner.pass('queue-force')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: queue-run-next ------------------------------------------------------------
// "Run next" reorders one session's waiting queue without touching the running
// run: the promoted task becomes the first waiter and starts next once the
// current run finishes. The action is NOT a cancel/force — no row disappears —
// the running run keeps going, and the promoted run really is the next one to
// start. The backend's additive `queue_position` on active records drives the
// dock order, so the refresh after the POST re-renders the promoted task as the
// first waiter; the client never reorders rows optimistically.

const QUEUE_NEXT_TITLE = 'E2E queue run-next'
const QUEUE_NEXT_ACTIVE = 'Queue next active run'
const QUEUE_NEXT_SECOND = 'Queue next second task'
const QUEUE_NEXT_PROMOTED = 'Queue next promoted task'

async function scenarioQueueRunNext(runner) {
  const wsDir = tmpDir('tb-e2e-ws-queue-next')
  const wsName = path.basename(wsDir)
  // The built-in mock provider finishes a whole run between two animation
  // frames. The delayed executable-acceptance fixture holds every work run at
  // the acceptance gate, so the first run stays `running` while two same-session
  // waiters queue behind it — the exact state the reorder acts on.
  const be = await startBackend({ kind: 'mock', acceptanceDelayMs: 25000 })
  const context = await browser.newContext()
  const page = await context.newPage()
  const consoleGuard = attachConsoleGuard(page)
  try {
    const workspaceId = await createApiWorkspace(be.base, wsDir, wsName)
    const created = await apiCall(be.base, 'POST', '/api/sessions', {
      title: QUEUE_NEXT_TITLE,
      workspace_id: workspaceId,
    })
    assert.equal(
      created.status,
      201,
      `POST /api/sessions -> HTTP ${created.status}: ${created.text}`,
    )
    const sessionName = String(created.json.name)

    // One active run + two waiters, all in the same session. Work mode is what
    // makes the acceptance gate apply, which is what holds the run open.
    const postRun = async (task) => {
      const res = await apiCall(be.base, 'POST', '/api/runs', {
        task,
        session: sessionName,
        workspace_id: workspaceId,
        mode: 'work',
      })
      assert.equal(res.status, 202, `POST /api/runs (${task}) -> HTTP ${res.status}: ${res.text}`)
      return String(res.json.run_id)
    }
    const activeId = await postRun(QUEUE_NEXT_ACTIVE)
    await waitFor(
      async () =>
        (await apiCall(be.base, 'GET', `/api/runs/${activeId}`)).json?.status === 'running',
      { timeout: 20000, desc: 'the first run to become active' },
    )
    const secondId = await postRun(QUEUE_NEXT_SECOND)
    const promotedId = await postRun(QUEUE_NEXT_PROMOTED)
    await waitFor(
      async () => {
        const [second, promoted] = await Promise.all([
          apiCall(be.base, 'GET', `/api/runs/${secondId}`),
          apiCall(be.base, 'GET', `/api/runs/${promotedId}`),
        ])
        return second.json?.status === 'queued' && promoted.json?.status === 'queued'
      },
      { timeout: 20000, desc: 'both waiters queued behind the active run' },
    )

    // Open the app only once the queue exists: the shell's mount refresh reads
    // the authoritative pool snapshot, so no extra poll wait is required.
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await page
      .locator('.session-row', {
        has: page.locator(`.session-title:text-is("${QUEUE_NEXT_TITLE}")`),
      })
      .first()
      .click()
    const queueDock = page.locator('.queue-dock')
    await queueDock.waitFor({ timeout: 20000 })
    const queueRows = queueDock.locator('.queue-row')
    await waitFor(async () => (await queueRows.count()) === 2, {
      timeout: 20000,
      desc: 'two queued rows in the dock',
    })

    const promotedRow = queueRows.filter({ hasText: QUEUE_NEXT_PROMOTED })
    await promotedRow.waitFor({ timeout: 10000 })
    const nextButton = promotedRow.locator('button.queue-next')
    await waitFor(async () => await nextButton.isEnabled(), {
      timeout: 15000,
      desc: 'Run next button enabled for a waiting row',
    })
    assert.equal(await nextButton.getAttribute('aria-disabled'), null, 'Run next is enabled')

    const [promoteResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          response.url().includes(`/api/runs/${promotedId}/run-next`),
        { timeout: 20000 },
      ),
      nextButton.click(),
    ])
    assert.equal(
      promoteResponse.status(),
      200,
      `POST run-next -> HTTP ${promoteResponse.status()}`,
    )
    assert.deepEqual(await promoteResponse.json(), {
      run_id: promotedId,
      session: sessionName,
      position: 1,
    })

    // Honest notice: the task was MOVED to the front, not delivered/started.
    const notice = page.locator('.command-notice-text', {
      hasText: "moved to the front of this session's queue",
    })
    await notice.waitFor({ timeout: 15000 })
    assert.doesNotMatch((await notice.innerText()).toLowerCase(), /delivered|cancelled/)

    // No row is removed by the reorder: both waiting tasks are still listed.
    await waitFor(async () => (await queueRows.count()) === 2, {
      timeout: 15000,
      desc: 'both queued rows still present after the reorder',
    })

    // The dock re-renders from the backend's additive `queue_position` after the
    // refresh (never optimistically from the click): the promoted task becomes
    // the first waiter (#2; #1 is the running run) and the other follows.
    await waitFor(
      async () => (await queueRows.first().innerText()).includes(QUEUE_NEXT_PROMOTED),
      { timeout: 15000, desc: 'the promoted row to become the first waiting row' },
    )
    assert.equal(
      (await queueRows.first().locator('.queue-position').innerText()).trim(),
      '#2',
      'the promoted row is the first waiter (the current run stays #1)',
    )
    assert.ok(
      (await queueRows.last().innerText()).includes(QUEUE_NEXT_SECOND),
      'the other waiter follows the promoted one',
    )
    assert.equal(
      (await apiCall(be.base, 'GET', `/api/runs/${promotedId}`)).json?.queue_position,
      2,
      'the promoted run reports the first waiting position',
    )
    assert.equal(
      (await apiCall(be.base, 'GET', `/api/runs/${activeId}`)).json?.status,
      'running',
      'Run next never pre-empts the running run',
    )

    // The promotion did not pre-empt the running run; stop it explicitly, then
    // the promoted task (not the other waiter) must start next.
    const stopped = await apiCall(be.base, 'POST', `/api/runs/${activeId}/stop`)
    assert.equal(stopped.status, 200, `POST stop -> HTTP ${stopped.status}: ${stopped.text}`)
    await waitFor(
      async () =>
        ['cancelled', 'completed'].includes(
          String((await apiCall(be.base, 'GET', `/api/runs/${activeId}`)).json?.status),
        ),
      { timeout: 30000, desc: 'the active run to end after stop' },
    )
    await waitFor(
      async () =>
        (await apiCall(be.base, 'GET', `/api/runs/${promotedId}`)).json?.status === 'running',
      { timeout: 30000, desc: 'the promoted run to start next' },
    )
    assert.equal(
      (await apiCall(be.base, 'GET', `/api/runs/${secondId}`)).json?.status,
      'queued',
      'the other waiter must not start before the promoted task',
    )

    // In the UI the promoted task is now the followed run: its task bubble is in
    // the transcript and the dock keeps exactly the other waiter.
    await page
      .locator('.chat-group.side-operator', { hasText: QUEUE_NEXT_PROMOTED })
      .first()
      .waitFor({ timeout: 30000 })
    await waitFor(
      async () => {
        const remaining = page.locator('.queue-row')
        if ((await remaining.count()) !== 1) return false
        return (await remaining.first().innerText()).includes(QUEUE_NEXT_SECOND)
      },
      { timeout: 30000, desc: 'the promoted task leaves the waiting dock, the other stays' },
    )

    consoleGuard.assertClean()
    runner.pass('queue-run-next')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: mobile drawer (390px) -----------------------------------------------------
// Below 768px the sidebar starts closed, opens as an accessible drawer
// (Escape / backdrop / inert chat / focus), and closes on session select.
// The hasTouch context also pins the `(hover: none)` transcript rule: message
// actions stay visible and accept a tap without a preceding hover.

const TOUCH_MESSAGE_TEXT = 'Touch action probe'

async function scenarioMobile(runner) {
  const wsDir = tmpDir('tb-e2e-ws-mobile')
  const wsName = path.basename(wsDir)
  const be = await startBackend({ kind: 'mock' })
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  })
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const page = await context.newPage()
  const consoleGuard = attachConsoleGuard(page)
  try {
    // Seed one operator turn so the transcript has per-message actions to
    // reach; the touch rules must show them before any hover or focus.
    const seeded = await apiCall(be.base, 'POST', '/api/sessions', {
      title: 'E2E mobile touch actions',
    })
    assert.ok(seeded.json?.name, `seed session -> HTTP ${seeded.status}`)
    fs.writeFileSync(
      path.join(be.dir, seeded.json.name),
      JSON.stringify({
        v: 1,
        id: 'msg-1',
        seq: 1,
        ts: new Date(Date.UTC(2026, 10, 10, 12, 0, 0)).toISOString(),
        from: 'user',
        to: 'senior',
        kind: 'message',
        payload: { text: TOUCH_MESSAGE_TEXT },
      }) + '\n',
      'utf-8',
    )

    await page.goto(be.base)
    const nav = page.locator('nav[aria-label="Sessions"]')
    const expand = page.locator('button[aria-label="Show sessions"]')

    // initial viewport below 768px: the sidebar starts closed
    assert.equal(await nav.count(), 0, 'sidebar must start closed on a 390px viewport')
    await expand.waitFor({ state: 'visible' })

    // open: drawer visible, chat inert, backdrop present
    await expand.click()
    await nav.waitFor({ state: 'visible' })
    assert.ok(
      await page.evaluate(() =>
        document.querySelector('.chat-shell')?.hasAttribute('inert'),
      ),
      'chat shell must be inert while the drawer is open',
    )
    await page.locator('.sidebar-backdrop').waitFor({ state: 'visible' })

    // Escape closes and restores focus to the trigger
    await page.keyboard.press('Escape')
    await nav.waitFor({ state: 'hidden' })
    assert.ok(
      await page.evaluate(
        () => document.activeElement === document.querySelector('button.sidebar-expand'),
      ),
      'focus must return to the expand button after Escape closes the drawer',
    )

    // backdrop click closes (click beside the drawer, not under it)
    await expand.click()
    await nav.waitFor({ state: 'visible' })
    await page
      .locator('.sidebar-backdrop')
      .click({ position: { x: 380, y: 420 } })
    await nav.waitFor({ state: 'hidden' })

    // creating a session loads it and closes the drawer
    await expand.click()
    await nav.waitFor({ state: 'visible' })
    await ensureWorkspace(page, wsDir, wsName)
    await createSession(page, 'E2E mobile session')
    await nav.waitFor({ state: 'hidden' })
    assert.ok(
      !(await page.evaluate(() =>
        document.querySelector('.chat-shell')?.hasAttribute('inert'),
      )),
      'chat shell must not stay inert after the drawer closes',
    )

    // selecting a session from the drawer closes it too
    await expand.click()
    await nav.waitFor({ state: 'visible' })
    await page.locator('.session-item', { hasText: 'E2E mobile session' }).first().click()
    await nav.waitFor({ state: 'hidden' })
    await page.locator('.chat-scroll').waitFor({ state: 'visible' })

    // -- touch: message actions stay reachable without hover -----------------
    // The app hides the per-message toolbar until `:hover`/`:focus-within` on
    // pointer devices; this context reports `(hover: none)`, so the touch block
    // must keep it visible and the tap must land on the copied message.
    assert.ok(
      await page.evaluate(() => matchMedia('(hover: none)').matches),
      'the mobile context must report (hover: none)',
    )
    await expand.click()
    await nav.waitFor({ state: 'visible' })
    await page.locator('.session-item', { hasText: 'E2E mobile touch actions' }).first().click()
    await nav.waitFor({ state: 'hidden' })
    const touchTurn = page.locator('.chat-group.side-operator').first()
    await touchTurn.locator('.bubble').first().waitFor({ state: 'visible' })
    const touchActions = touchTurn.locator('.bubble-actions')
    await touchActions.waitFor({ state: 'visible' })
    const reach = await touchActions.evaluate((el) => {
      const style = getComputedStyle(el)
      return { opacity: style.opacity, pointerEvents: style.pointerEvents }
    })
    assert.equal(
      reach.opacity,
      '1',
      `the message actions must stay visible on touch (opacity ${reach.opacity})`,
    )
    assert.equal(
      reach.pointerEvents,
      'auto',
      `the message actions must accept taps on touch (pointer-events ${reach.pointerEvents})`,
    )
    const copyButton = touchActions.locator('button[aria-label="Copy message"]')
    // A tap (touch input only — no mouse move) must be accepted by the button.
    await copyButton.tap()
    await waitFor(
      async () => (await copyButton.innerText()).trim() === 'copied',
      { desc: 'the tap on the touch copy action to be accepted' },
    )
    assert.equal(
      (await page.evaluate(() => navigator.clipboard.readText())).trim(),
      TOUCH_MESSAGE_TEXT,
      'the tapped copy action must put its message on the clipboard',
    )

    consoleGuard.assertClean()
    runner.pass('mobile')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: Settings -> Appearance under compact density (regression) ---------------
// Compact density may shrink the sidebar footer theme switch only. The
// Settings -> Appearance cards (theme + density) must keep their natural
// height and never clip their copy in either density, and the density choice
// must survive a reload (the pre-paint bootstrap in index.html restores it).

/** Open Settings -> Appearance and return the dialog + visible section pane. */
async function openAppearanceSettings(page) {
  await page.locator('button.footer-action[title="Settings"]').click()
  const dialog = page.locator('[role="dialog"][aria-labelledby="settings-dialog-title"]')
  await dialog.waitFor({ state: 'visible' })
  await dialog.getByRole('button', { name: 'Appearance' }).click()
  const pane = dialog.locator('[role="region"][aria-label="Appearance"]')
  await pane.waitFor({ state: 'visible' })
  await pane.locator('.appearance-card').first().waitFor({ state: 'visible' })
  return { dialog, pane }
}

/** Measure the Appearance cards and the sidebar footer theme switch. */
async function measureAppearanceDensity(page) {
  return page.evaluate(() => {
    const round = (value) => Math.round(value * 10) / 10
    const cards = [
      ...document.querySelectorAll(
        '[role="region"][aria-label="Appearance"] .appearance-card',
      ),
    ]
    const footer = [...document.querySelectorAll('.sidebar .theme-switch .theme-option')]
    return {
      density: document.documentElement.getAttribute('data-density'),
      cards: cards.map((card) => {
        const box = card.getBoundingClientRect()
        const copy = card.querySelector('.appearance-copy')
        const copyBox = copy ? copy.getBoundingClientRect() : null
        return {
          firstWord: (card.textContent ?? '').trim().split(/\s+/)[0] ?? '',
          height: round(box.height),
          overflowY: card.scrollHeight - card.clientHeight,
          copyInside:
            copyBox === null ||
            (copyBox.top >= box.top - 0.5 && copyBox.bottom <= box.bottom + 0.5),
        }
      }),
      footerHeights: footer.map((option) => round(option.getBoundingClientRect().height)),
    }
  })
}

async function scenarioAppearanceDensity(runner) {
  const be = await startBackend({ kind: 'mock' })
  const context = await browser.newContext()
  const page = await context.newPage()
  const consoleGuard = attachConsoleGuard(page)
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    // comfortable is the default: the shell writes the attribute on mount
    const { pane } = await openAppearanceSettings(page)
    const comfortable = await measureAppearanceDensity(page)
    assert.equal(comfortable.density, 'comfortable', 'comfortable density is the default')
    assert.equal(
      comfortable.cards.length,
      5,
      `expected 3 theme + 2 density cards, got ${comfortable.cards.length}`,
    )
    for (const card of comfortable.cards) {
      assert.ok(
        card.height >= 48,
        `comfortable Appearance card "${card.firstWord}" is ${card.height}px (expected >= 48)`,
      )
      assert.ok(
        card.overflowY <= 1,
        `comfortable Appearance card "${card.firstWord}" overflows by ${card.overflowY}px`,
      )
      assert.ok(card.copyInside, `comfortable Appearance card "${card.firstWord}" clips its copy`)
    }
    const comfortableFooter = comfortable.footerHeights
    assert.equal(comfortableFooter.length, 3, 'expected three footer theme options')
    assert.ok(comfortableFooter.every((height) => height > 0), 'footer theme options are measurable')

    // switch density through the Appearance card itself
    await pane.locator('.appearance-card', { hasText: 'Compact' }).first().click()
    await page.waitForFunction(
      () => document.documentElement.getAttribute('data-density') === 'compact',
      null,
      { timeout: 5000 },
    )
    const compact = await measureAppearanceDensity(page)
    assert.equal(compact.density, 'compact', 'compact density must be applied')
    for (const card of compact.cards) {
      assert.ok(
        card.height >= 48,
        `compact density squashed the Appearance card "${card.firstWord}" to ${card.height}px`,
      )
      assert.ok(
        card.overflowY <= 1,
        `compact Appearance card "${card.firstWord}" overflows by ${card.overflowY}px`,
      )
      assert.ok(card.copyInside, `compact Appearance card "${card.firstWord}" clips its copy`)
    }
    assert.equal(compact.footerHeights.length, 3, 'expected three footer theme options')
    for (const height of compact.footerHeights) {
      assert.ok(height <= 28, `footer theme option is ${height}px (expected <= 28 in compact)`)
    }
    assert.ok(
      compact.footerHeights.every((height, index) => height < comfortableFooter[index]),
      `footer theme switch must shrink under compact density ` +
        `(${comfortableFooter.join('px,')}px -> ${compact.footerHeights.join('px,')}px)`,
    )

    // the preference survives a reload and the cards still render naturally
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    assert.equal(
      await page.evaluate(() => document.documentElement.getAttribute('data-density')),
      'compact',
      'compact density must survive a reload',
    )
    await openAppearanceSettings(page)
    const reloaded = await measureAppearanceDensity(page)
    assert.equal(reloaded.density, 'compact', 'reloaded document keeps compact density')
    for (const card of reloaded.cards) {
      assert.ok(
        card.height >= 48,
        `reloaded Appearance card "${card.firstWord}" is ${card.height}px (expected >= 48)`,
      )
      assert.ok(card.copyInside, `reloaded Appearance card "${card.firstWord}" clips its copy`)
    }
    assert.ok(
      reloaded.footerHeights.every((height) => height <= 28),
      `reloaded footer theme options must stay compact (${reloaded.footerHeights.join('px,')}px)`,
    )

    consoleGuard.assertClean()
    runner.pass('appearance-density')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- scenario: Settings -> Appearance accent theme -----------------------------------
// The accent chooser is a native radio group persisted in the uiPrefs blob and
// applied as `data-accent` on <html>; tokens.css owns the violet/teal/amber
// palettes (blue is the base :root palette). Verifies the default, a keyboard-
// chosen non-default accent (root attribute + computed accent token), reload
// persistence, and restoring the default — with the theme/density groups intact.
// Under the dark variant it also asserts the text-only `--accent-text` token is
// the lightened AA-compliant value (computed contrast vs the dark panel), and a
// native naive-ui primary control (the Settings Save button) follows the accent
// in light and dark and returns to the base primary after restoring Blue.

async function scenarioAppearanceAccent(runner) {
  const be = await startBackend({ kind: 'mock' })
  const { context, page, consoleGuard } = await newScenarioPage()
  const accentAttribute = () =>
    page.evaluate(() => document.documentElement.getAttribute('data-accent'))
  const accentToken = () =>
    page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    )
  /** The settings dialog's stable native naive-ui primary action. */
  const nativePrimary = (dialog) =>
    dialog.locator('.settings-footer-actions button.n-button--primary-type').first()
  /** Computed background colour of that native primary control. */
  const nativePrimaryBackground = async (dialog) => {
    const button = nativePrimary(dialog)
    await button.waitFor({ state: 'visible' })
    await waitFor(async () => !(await button.isDisabled()), {
      desc: 'the native settings primary button to be enabled',
    })
    return button.evaluate((el) => getComputedStyle(el).backgroundColor)
  }
  /** True when an rgb() string is within a small channel tolerance of `hex`. */
  const matchesHex = (actual, hex) => {
    const channels = (value) => (value.match(/\d+/g) ?? []).slice(0, 3).map(Number)
    const expected = (hex.replace('#', '').match(/../g) ?? []).map((pair) =>
      Number.parseInt(pair, 16),
    )
    const rgb = channels(actual)
    return (
      rgb.length === 3 && rgb.every((channel, index) => Math.abs(channel - expected[index]) <= 2)
    )
  }
  /**
   * Assert the native naive-ui primary control follows `hex` (polled: the
   * naive-ui CSS variables are applied on Vue's next render flush).
   */
  const assertNativePrimary = async (dialog, hex, label) => {
    await waitFor(async () => matchesHex(await nativePrimaryBackground(dialog), hex), {
      desc: `${label} (native naive-ui primary background ${hex})`,
    })
  }
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    // Default: the base palette, with the attribute written on mount.
    assert.equal(await accentAttribute(), 'blue', 'the default accent is blue')
    assert.equal(await accentToken(), '#3568d4', 'blue is the base accent token')

    const { dialog, pane } = await openAppearanceSettings(page)
    assert.equal(
      await pane.locator('.appearance-card').count(),
      5,
      'the theme + density card groups stay exactly 5 cards',
    )
    // Native naive-ui primary controls follow the same accent (blue at rest).
    await assertNativePrimary(dialog, '#3568d4', 'default blue native primary')
    const accentGroup = pane.getByRole('radiogroup', { name: 'Accent' })
    assert.equal(
      await accentGroup.locator('input[type="radio"]').count(),
      4,
      'four accent options are offered',
    )
    assert.equal(
      await accentGroup.locator('input[name="accent-theme"]:checked').inputValue(),
      'blue',
      'blue is selected initially',
    )

    // Keyboard-only change: focus the checked radio and use native radio-group
    // arrow navigation (no mouse), which checks the next option (Violet).
    await accentGroup.locator('input[name="accent-theme"][value="blue"]').focus()
    await page.keyboard.press('ArrowDown')
    await page.waitForFunction(
      () => document.documentElement.getAttribute('data-accent') === 'violet',
      null,
      { timeout: 5000 },
    )
    assert.equal(
      await accentGroup.locator('input[name="accent-theme"]:checked').inputValue(),
      'violet',
      'keyboard navigation selects the Violet accent',
    )
    assert.equal(await accentToken(), '#6d28d9', 'violet changes the effective accent token')
    await assertNativePrimary(dialog, '#6d28d9', 'light violet native primary')
    assert.equal(
      await pane.locator('.appearance-card').count(),
      5,
      'changing the accent leaves the theme/density cards untouched',
    )

    // The accent is independent of the light/dark control and follows the dark
    // variant block after switching the theme.
    const themeCard = (label) =>
      pane
        .locator('.appearance-card')
        .filter({ has: page.locator(`.appearance-name:text-is("${label}")`) })
    await themeCard('Dark').click()
    await page.waitForFunction(
      () => document.documentElement.getAttribute('data-theme') === 'dark',
      null,
      { timeout: 5000 },
    )
    assert.equal(await accentAttribute(), 'violet', 'the accent survives a theme change')
    assert.equal(await accentToken(), '#7c3aed', 'the dark violet accent block applies in dark')
    await assertNativePrimary(dialog, '#7c3aed', 'dark violet native primary')

    // The text-only accent token is lightened for AA contrast on dark surfaces.
    assert.equal(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--accent-text').trim(),
      ),
      '#a78bfa',
      'the dark violet accent text is the lightened AA value',
    )
    const darkTextContrast = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement)
      const channels = (hex) =>
        hex.trim().replace('#', '').match(/../g).map((pair) => Number.parseInt(pair, 16))
      const luminance = (hex) => {
        const [r, g, b] = channels(hex).map((channel) => {
          const c = channel / 255
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
        })
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }
      const text = luminance(style.getPropertyValue('--accent-text'))
      const panel = luminance(style.getPropertyValue('--surface-panel'))
      return (Math.max(text, panel) + 0.05) / (Math.min(text, panel) + 0.05)
    })
    assert.ok(
      darkTextContrast >= 4.5,
      `dark accent text contrast is ${darkTextContrast.toFixed(2)}:1 (WCAG AA needs 4.5:1)`,
    )

    // Reload: the uiPrefs blob and the theme both survive; the dark accent is
    // re-applied with the pinned dark palette.
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    assert.equal(await accentAttribute(), 'violet', 'the violet accent survives a reload')
    assert.equal(await accentToken(), '#7c3aed', 'the reloaded page keeps the dark violet palette')
    const { dialog: reloadedDialog } = await openAppearanceSettings(page)
    assert.equal(
      await page
        .getByRole('radiogroup', { name: 'Accent' })
        .locator('input[name="accent-theme"]:checked')
        .inputValue(),
      'violet',
      'the chooser restores the stored selection',
    )

    // Back to the light theme and the default accent: both variants go away.
    const reloadedPane = page.locator('[role="region"][aria-label="Appearance"]')
    await reloadedPane
      .locator('.appearance-card')
      .filter({ has: page.locator('.appearance-name:text-is("Light")') })
      .click()
    await page.waitForFunction(
      () => document.documentElement.getAttribute('data-theme') === 'light',
      null,
      { timeout: 5000 },
    )
    assert.equal(await accentToken(), '#6d28d9', 'light restores the light violet accent block')
    await page.locator('.accent-option', { hasText: 'Blue' }).click()
    await page.waitForFunction(
      () => document.documentElement.getAttribute('data-accent') === 'blue',
      null,
      { timeout: 5000 },
    )
    assert.equal(await accentToken(), '#3568d4', 'blue restores the default accent token')
    await assertNativePrimary(reloadedDialog, '#3568d4', 'restored blue native primary')
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    assert.equal(await accentAttribute(), 'blue', 'restoring the default survives a reload')
    assert.equal(await accentToken(), '#3568d4', 'the reloaded default palette is the base one')

    consoleGuard.assertClean()
    runner.pass('appearance-accent')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- scenario: Settings -> Appearance role-colour palette -------------------------------
// The role chooser is a native radio group persisted in the uiPrefs blob and
// applied as `data-roles` on <html>; tokens.css owns the contrast/neutral role
// palettes (default is the base :root role tokens). Verifies the default, a
// keyboard-chosen high-contrast palette in light and dark (root attribute +
// computed role identity and decorative fill tokens + the rendered role dots,
// which follow the fill tokens), reload persistence, the neutral muted palette,
// and restoring the default — with the theme/density `.appearance-card` group
// still at 5 cards.

async function scenarioAppearanceRoles(runner) {
  const be = await startBackend({ kind: 'mock' })
  const { context, page, consoleGuard } = await newScenarioPage()
  const roleAttribute = () =>
    page.evaluate(() => document.documentElement.getAttribute('data-roles'))
  const roleTokens = () =>
    page.evaluate(() => {
      const style = getComputedStyle(document.documentElement)
      return {
        senior: style.getPropertyValue('--senior').trim(),
        junior: style.getPropertyValue('--junior').trim(),
        operator: style.getPropertyValue('--operator').trim(),
      }
    })
  /** The decorative fill companions painted behind avatars and role dots. */
  const roleFillTokens = () =>
    page.evaluate(() => {
      const style = getComputedStyle(document.documentElement)
      return {
        senior: style.getPropertyValue('--senior-fill').trim(),
        junior: style.getPropertyValue('--junior-fill').trim(),
        operator: style.getPropertyValue('--operator-fill').trim(),
      }
    })
  /** The rendered role dots (Models & roles pane, mounted when Settings opens). */
  const roleDotBackgrounds = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.role-dot')].map(
        (dot) => getComputedStyle(dot).backgroundColor,
      ),
    )
  /** True when an rgb() string is within a small channel tolerance of `hex`. */
  const matchesHex = (actual, hex) => {
    const channels = (value) => (value.match(/\d+/g) ?? []).slice(0, 3).map(Number)
    const expected = (hex.replace('#', '').match(/../g) ?? []).map((pair) =>
      Number.parseInt(pair, 16),
    )
    const rgb = channels(actual)
    return (
      rgb.length === 3 && rgb.every((channel, index) => Math.abs(channel - expected[index]) <= 2)
    )
  }
  const themeCard = (pane, label) =>
    pane
      .locator('.appearance-card')
      .filter({ has: page.locator(`.appearance-name:text-is("${label}")`) })
  const waitForRoleTokens = async (expected, label) => {
    await waitFor(
      async () => {
        const tokens = await roleTokens()
        return Object.entries(expected).every(([name, value]) => tokens[name] === value)
      },
      { desc: label },
    )
  }
  const waitForRoleFills = async (expected, label) => {
    await waitFor(
      async () => {
        const tokens = await roleFillTokens()
        return Object.entries(expected).every(([name, value]) => tokens[name] === value)
      },
      { desc: label },
    )
  }
  const LIGHT_BASE = { senior: '#3568d4', junior: '#0d7f69', operator: '#6f7684' }
  const LIGHT_CONTRAST = { senior: '#2456d2', junior: '#0f6d5a', operator: '#545c6a' }
  const DARK_CONTRAST = { senior: '#7d9fdd', junior: '#46baa0', operator: '#a3abba' }
  // The dark high-contrast fills are darker than its lightened text tokens so
  // the white avatar/dot glyphs keep AA contrast; the light palettes reuse the
  // role values, which already clear that floor.
  const DARK_CONTRAST_FILL = { senior: '#3b64c9', junior: '#1a7a66', operator: '#666e7c' }
  const LIGHT_NEUTRAL = { senior: '#3f4653', junior: '#515866', operator: '#616876' }
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    // Default: the base role palette, with the attribute written on mount. The
    // fill companions equal the role tokens, so the default look is unchanged.
    assert.equal(await roleAttribute(), 'default', 'the default role palette is default')
    assert.deepEqual(await roleTokens(), LIGHT_BASE, 'default is the base :root role palette')
    assert.deepEqual(
      await roleFillTokens(),
      LIGHT_BASE,
      'the default fill tokens equal the role tokens (unchanged look)',
    )

    const first = await openAppearanceSettings(page)
    assert.equal(
      await first.pane.locator('.appearance-card').count(),
      5,
      'the theme + density card groups stay exactly 5 cards',
    )
    const roleGroup = first.pane.getByRole('radiogroup', { name: 'Role colours' })
    assert.equal(
      await roleGroup.locator('input[type="radio"]').count(),
      3,
      'three role-colour options are offered',
    )
    assert.equal(
      await roleGroup.locator('input[name="role-theme"]:checked').inputValue(),
      'default',
      'Default is selected initially',
    )
    const defaultDots = await roleDotBackgrounds()
    assert.ok(defaultDots.length >= 2, 'the role dots are rendered in the roles pane')
    assert.ok(
      matchesHex(defaultDots[0], LIGHT_BASE.senior),
      'the senior dot uses the default fill (equal to --senior)',
    )
    assert.ok(
      matchesHex(defaultDots[1], LIGHT_BASE.junior),
      'the junior dot uses the default fill (equal to --junior)',
    )

    // Keyboard-only change: focus the checked radio and use native radio-group
    // arrow navigation (no mouse), which checks the next option (High contrast).
    await roleGroup.locator('input[name="role-theme"][value="default"]').focus()
    await page.keyboard.press('ArrowDown')
    await page.waitForFunction(
      () => document.documentElement.getAttribute('data-roles') === 'contrast',
      null,
      { timeout: 5000 },
    )
    assert.equal(
      await roleGroup.locator('input[name="role-theme"]:checked').inputValue(),
      'contrast',
      'keyboard navigation selects the High contrast role palette',
    )
    await waitForRoleTokens(LIGHT_CONTRAST, 'the light high-contrast role tokens')
    await waitForRoleFills(LIGHT_CONTRAST, 'the light high-contrast role fill tokens')
    const contrastDots = await roleDotBackgrounds()
    assert.ok(
      matchesHex(contrastDots[0], LIGHT_CONTRAST.senior),
      'the senior dot follows the high-contrast fill',
    )
    assert.ok(
      matchesHex(contrastDots[1], LIGHT_CONTRAST.junior),
      'the junior dot follows the high-contrast fill',
    )

    // The palette is independent of the light/dark control and follows the dark
    // role blocks after switching the theme.
    await themeCard(first.pane, 'Dark').click()
    await page.waitForFunction(
      () => document.documentElement.getAttribute('data-theme') === 'dark',
      null,
      { timeout: 5000 },
    )
    assert.equal(await roleAttribute(), 'contrast', 'the role palette survives a theme change')
    await waitForRoleTokens(DARK_CONTRAST, 'the dark high-contrast role tokens')
    // The dark palette lightens the role text tokens for dark surfaces, so the
    // decorative dots must follow the dedicated (darker) fill tokens instead.
    await waitForRoleFills(DARK_CONTRAST_FILL, 'the dark high-contrast role fill tokens')
    const darkContrastDots = await roleDotBackgrounds()
    assert.ok(
      matchesHex(darkContrastDots[0], DARK_CONTRAST_FILL.senior),
      'the senior dot follows the dark high-contrast fill token',
    )
    assert.ok(
      matchesHex(darkContrastDots[1], DARK_CONTRAST_FILL.junior),
      'the junior dot follows the dark high-contrast fill token',
    )
    assert.ok(
      !matchesHex(darkContrastDots[0], DARK_CONTRAST.senior),
      'the dark fill and the lightened role text token stay distinct',
    )

    // Reload: both the uiPrefs blob and the theme survive; the dark role palette
    // is re-applied with the pinned dark tokens.
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    assert.equal(await roleAttribute(), 'contrast', 'the role palette survives a reload')
    await waitForRoleTokens(DARK_CONTRAST, 'the reloaded dark high-contrast role tokens')
    await waitForRoleFills(DARK_CONTRAST_FILL, 'the reloaded dark high-contrast role fill tokens')
    const reloaded = await openAppearanceSettings(page)
    assert.equal(
      await reloaded.pane
        .getByRole('radiogroup', { name: 'Role colours' })
        .locator('input[name="role-theme"]:checked')
        .inputValue(),
      'contrast',
      'the chooser restores the stored palette',
    )

    // Back to the light theme, then the muted neutral palette.
    await themeCard(reloaded.pane, 'Light').click()
    await page.waitForFunction(
      () => document.documentElement.getAttribute('data-theme') === 'light',
      null,
      { timeout: 5000 },
    )
    await reloaded.pane.locator('.role-theme-option', { hasText: 'Neutral' }).click()
    await page.waitForFunction(
      () => document.documentElement.getAttribute('data-roles') === 'neutral',
      null,
      { timeout: 5000 },
    )
    await waitForRoleTokens(LIGHT_NEUTRAL, 'the light neutral role tokens')
    await waitForRoleFills(LIGHT_NEUTRAL, 'the light neutral role fill tokens')
    assert.equal(
      await reloaded.pane
        .getByRole('radiogroup', { name: 'Role colours' })
        .locator('input[name="role-theme"]:checked')
        .inputValue(),
      'neutral',
      'the neutral option is selected',
    )

    // Restore the default palette.
    await reloaded.pane.locator('.role-theme-option', { hasText: 'Default' }).click()
    await page.waitForFunction(
      () => document.documentElement.getAttribute('data-roles') === 'default',
      null,
      { timeout: 5000 },
    )
    await waitForRoleTokens(LIGHT_BASE, 'the restored base role tokens')
    await waitForRoleFills(LIGHT_BASE, 'the restored default role fill tokens')
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    assert.equal(await roleAttribute(), 'default', 'restoring the default survives a reload')
    assert.deepEqual(await roleTokens(), LIGHT_BASE, 'the reloaded default role palette is the base one')
    assert.deepEqual(
      await roleFillTokens(),
      LIGHT_BASE,
      'the reloaded default fill tokens equal the role tokens',
    )

    consoleGuard.assertClean()
    runner.pass('appearance-roles')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- scenario: configurable global key bindings -----------------------------------------
//
// First slice of the configurable-key-bindings epic: the palette, find and
// shortcut-reference chords are rebindable in Settings → Keyboard via a real
// keyboard capture, validated with inline conflict messages, persisted per
// device in the versioned localStorage store, applied immediately (header label
// and matcher), reflected in the /help table, and restored by "Reset all to
// defaults". Every other shortcut stays fixed. Hermetic: mock backend, no model
// run is needed.

async function scenarioKeybindings(runner) {
  const STORAGE_KEY = 'two-brothers.keybindings.v1'
  const be = await startBackend({ kind: 'mock' })
  const { context, page, consoleGuard } = await newScenarioPage()
  const paletteShown = async () => {
    const target = page.locator('.command-palette')
    return (await target.count()) > 0 && (await target.first().isVisible())
  }
  const waitPalette = (shown, desc) =>
    waitFor(async () => (await paletteShown()) === shown, { desc, timeout: 8000 })
  /** Open Settings → Keyboard and return the dialog + its visible pane. */
  const openKeyboardSettings = async () => {
    await page.locator('button.footer-action[title="Settings"]').click()
    const dialog = page.locator('[role="dialog"][aria-labelledby="settings-dialog-title"]')
    await dialog.waitFor({ state: 'visible' })
    await dialog.getByRole('button', { name: 'Keyboard', exact: true }).click()
    const pane = dialog.locator('[role="region"][aria-label="Keyboard"]')
    await pane.waitFor({ state: 'visible' })
    return { dialog, pane }
  }
  const rowIn = (pane, action) => pane.locator(`.keyboard-row[data-action="${action}"]`)
  const keysIn = async (row) => row.locator('.keyboard-key').allInnerTexts()
  const storedBindings = async () => {
    const raw = await page.evaluate((key) => window.localStorage.getItem(key), STORAGE_KEY)
    return raw === null ? null : JSON.parse(raw)
  }
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    // -- baseline: the default chord opens the palette, the header says so
    assert.equal((await page.locator('.palette-chip-keys').innerText()).trim(), 'Ctrl+K')
    assert.equal(await paletteShown(), false)
    await page.keyboard.press('Control+K')
    await waitPalette(true, 'the default Ctrl+K to open the palette')
    await page.keyboard.press('Escape')
    await waitPalette(false, 'Escape to close the palette')

    // -- Settings → Keyboard lists the three rebindable chords
    const { dialog, pane } = await openKeyboardSettings()
    const paletteRow = rowIn(pane, 'palette')
    const findRow = rowIn(pane, 'find')
    assert.deepEqual(await keysIn(paletteRow), ['Ctrl', 'K'])
    assert.deepEqual(await keysIn(findRow), ['Ctrl', 'F'])
    assert.deepEqual(await keysIn(rowIn(pane, 'shortcut-help')), ['Ctrl', '/'])
    const status = pane.locator('.keyboard-status')
    assert.equal(await status.getAttribute('role'), 'status')
    assert.equal(await status.getAttribute('aria-live'), 'polite')

    // -- capture a new palette chord from a real keydown
    await paletteRow.locator('button.keyboard-change').click()
    await waitFor(
      async () =>
        (await paletteRow.locator('button.keyboard-change').innerText()).includes('Press keys'),
      { desc: 'the capture button to announce "Press keys…"' },
    )
    assert.match((await status.innerText()).trim(), /Press the new key combination/)
    await page.keyboard.press('Control+Shift+P')
    await waitFor(
      async () =>
        JSON.stringify(await keysIn(paletteRow)) === JSON.stringify(['Ctrl', 'Shift', 'P']),
      { desc: 'the captured Ctrl+Shift+P chord to render' },
    )
    assert.match((await status.innerText()).trim(), /Command palette is now Ctrl\+Shift\+P/)
    // persisted immediately in the versioned device store
    const saved = await storedBindings()
    assert.equal(saved.version, 1)
    assert.deepEqual(saved.bindings.palette, { key: 'p', mod: true, shift: true, alt: false })
    // the header label follows the binding without a reload
    assert.equal((await page.locator('.palette-chip-keys').innerText()).trim(), 'Ctrl+Shift+P')

    // -- a duplicate chord is rejected inline (not saved), and Escape cancels
    //    the capture WITHOUT closing the Settings dialog (capture precedence)
    await findRow.locator('button.keyboard-change').click()
    await page.keyboard.press('Control+Shift+P')
    const inlineError = pane.locator('.keyboard-error')
    await inlineError.waitFor({ state: 'visible' })
    assert.equal(await inlineError.getAttribute('role'), 'alert')
    assert.match((await inlineError.innerText()).trim(), /already used by Command palette/)
    assert.deepEqual(await keysIn(findRow), ['Ctrl', 'F'], 'the conflicting chord was not applied')
    assert.deepEqual((await storedBindings()).bindings.find, {
      key: 'f',
      mod: true,
      shift: false,
      alt: false,
    })
    await page.keyboard.press('Escape')
    await waitFor(async () => (await dialog.isVisible()) && (await inlineError.count()) === 0, {
      desc: 'Escape to cancel capture while the Settings dialog stays open',
    })
    assert.match((await status.innerText()).trim(), /cancelled/)
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })

    // -- the new chord works immediately; the old one no longer does
    await page.keyboard.press('Control+Shift+P')
    await waitPalette(true, 'the rebound Ctrl+Shift+P to open the palette')
    await page.keyboard.press('Escape')
    await waitPalette(false, 'Escape to close the palette')
    await page.keyboard.press('Control+K')
    await sleep(300)
    assert.equal(
      await paletteShown(),
      false,
      'the old Ctrl+K must not open the palette after rebinding',
    )

    // -- /help renders the current bindings; only the rebindable rows are marked
    //    (press the printable `?` directly: Playwright maps it to key '?', the
    //    same key a real keyboard reports for Shift+/)
    await page.keyboard.press('?')
    const helpDialog = page.locator('[role="dialog"]', { hasText: 'Keyboard shortcuts' }).first()
    await helpDialog.waitFor({ state: 'visible' })
    const helpPaletteRow = helpDialog.locator('.help-shortcut-row', {
      hasText: 'Open the command palette / search',
    })
    assert.deepEqual(await helpPaletteRow.locator('.help-key').allInnerTexts(), [
      'Ctrl',
      'Shift',
      'P',
    ])
    assert.equal(await helpPaletteRow.locator('.help-rebindable').count(), 1)
    assert.match(
      await helpDialog.locator('.help-hint').innerText(),
      /rebindable in Settings → Keyboard/,
    )
    const helpStopRow = helpDialog.locator('.help-shortcut-row', {
      hasText: 'Stop the running run',
    })
    assert.deepEqual(await helpStopRow.locator('.help-key').allInnerTexts(), ['Esc', 'Esc'])
    assert.equal(await helpStopRow.locator('.help-rebindable').count(), 0)
    await page.keyboard.press('Escape')
    await helpDialog.waitFor({ state: 'hidden' })

    // -- the custom chord survives a page reload and is still live
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    assert.equal((await page.locator('.palette-chip-keys').innerText()).trim(), 'Ctrl+Shift+P')
    await page.keyboard.press('Control+Shift+P')
    await waitPalette(true, 'the persisted Ctrl+Shift+P to open the palette after a reload')
    await page.keyboard.press('Escape')
    await waitPalette(false, 'Escape to close the palette')
    await page.keyboard.press('Control+K')
    await sleep(300)
    assert.equal(await paletteShown(), false, 'the old chord stays dead after a reload')

    // -- reset all restores the defaults immediately and persistently
    const reopened = await openKeyboardSettings()
    assert.deepEqual(await keysIn(rowIn(reopened.pane, 'palette')), ['Ctrl', 'Shift', 'P'])
    await reopened.pane.locator('button.keyboard-reset-all').click()
    await waitFor(
      async () =>
        JSON.stringify(await keysIn(rowIn(reopened.pane, 'palette'))) ===
        JSON.stringify(['Ctrl', 'K']),
      { desc: 'Reset all to restore the default Ctrl+K label' },
    )
    assert.deepEqual(await keysIn(rowIn(reopened.pane, 'find')), ['Ctrl', 'F'])
    assert.deepEqual(await keysIn(rowIn(reopened.pane, 'shortcut-help')), ['Ctrl', '/'])
    assert.deepEqual((await storedBindings()).bindings.palette, {
      key: 'k',
      mod: true,
      shift: false,
      alt: false,
    })
    await reopened.dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await reopened.dialog.waitFor({ state: 'hidden' })
    await page.keyboard.press('Control+K')
    await waitPalette(true, 'Ctrl+K to open the palette again after the reset')
    await page.keyboard.press('Escape')
    await waitPalette(false, 'Escape to close the palette')
    await page.keyboard.press('Control+Shift+P')
    await sleep(300)
    assert.equal(
      await paletteShown(),
      false,
      'the custom chord must not open the palette after the reset',
    )

    consoleGuard.assertClean()
    runner.pass('keybindings')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- scenario: Settings -> Providers -> Reset to default ----------------------------
// A seeded preset is customized through the public API (the UI edit form would be
// a second, heavier flow), then reset through the visible Settings -> Providers
// control and its confirmation dialog. Reset must discard only the stored
// override: both roles keep their provider_ref/model, an unrelated custom
// provider survives, and no key material reaches the DOM or an API response.
// The backend is the deterministic mock, so this scenario opens no model server
// and never makes a model call.

const RESET_SEED = 'lmstudio'
const RESET_OVERRIDE_BASE = 'https://e2e-provider-reset.invalid/v1'
const RESET_OVERRIDE_KIND = 'anthropic'
const RESET_OVERRIDE_MODEL = 'e2e-reset-override-model'
const RESET_OVERRIDE_SECRET = 'sk-e2e-reset-override-6b1f4c'
const RESET_UNRELATED_NAME = 'e2e-unrelated'
const RESET_UNRELATED_BASE = 'http://127.0.0.1:5999/v1'
const RESET_UNRELATED_SECRET = 'sk-e2e-reset-unrelated-9d2e7a'
const RESET_SENIOR_MODEL = 'e2e-senior-before-reset'
const RESET_JUNIOR_MODEL = 'e2e-junior-before-reset'
const RESET_PRISTINE = {
  name: RESET_SEED,
  base_url: 'http://localhost:1234/v1',
  api_key_set: false,
  kind: 'openai-compatible',
  models: ['spark-x2.6-4b@q4_k_m', 'lfm3-1.7b'],
  seed: true,
  customized: false,
}

/** Minimal JSON request helper for the API-backed setup/assertions. */
async function apiCall(base, method, pathname, body) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: res.status, text, json }
}

async function scenarioProviderReset(runner) {
  const be = await startBackend({ kind: 'mock' })
  const context = await browser.newContext()
  const page = await context.newPage()
  const consoleGuard = attachConsoleGuard(page)
  try {
    // -- setup through the API: customize the seed, keep both roles on it, add
    //    an unrelated provider that reset must not touch
    const customized = await apiCall(be.base, 'PUT', `/api/providers/${RESET_SEED}`, {
      base_url: RESET_OVERRIDE_BASE,
      api_key: RESET_OVERRIDE_SECRET,
      kind: RESET_OVERRIDE_KIND,
      models: [RESET_OVERRIDE_MODEL],
    })
    assert.equal(customized.status, 200, `PUT provider -> HTTP ${customized.status}: ${customized.text}`)
    assert.equal(customized.json.provider.base_url, RESET_OVERRIDE_BASE)
    assert.equal(customized.json.provider.api_key_set, true)
    assert.equal(customized.json.provider.kind, RESET_OVERRIDE_KIND)
    assert.deepEqual(customized.json.provider.models, [RESET_OVERRIDE_MODEL])
    assert.ok(
      !customized.text.includes(RESET_OVERRIDE_SECRET),
      'PUT /api/providers echoed the API key',
    )
    // The additive seed/customized flags live on GET, not on the PUT response.
    const customizedList = (await (await fetch(`${be.base}/api/providers`)).json()).providers
    assert.deepEqual(customizedList.find((provider) => provider.name === RESET_SEED), {
      name: RESET_SEED,
      base_url: RESET_OVERRIDE_BASE,
      api_key_set: true,
      kind: RESET_OVERRIDE_KIND,
      models: [RESET_OVERRIDE_MODEL],
      seed: true,
      customized: true,
    })

    const unrelated = await apiCall(be.base, 'POST', '/api/providers', {
      name: RESET_UNRELATED_NAME,
      base_url: RESET_UNRELATED_BASE,
      api_key: RESET_UNRELATED_SECRET,
      models: ['unrelated-model'],
    })
    assert.equal(
      unrelated.status,
      201,
      `POST unrelated provider -> HTTP ${unrelated.status}: ${unrelated.text}`,
    )

    const configured = await apiCall(be.base, 'PUT', '/api/settings', {
      senior: { provider_ref: RESET_SEED, model: RESET_SENIOR_MODEL },
      junior: { provider_ref: RESET_SEED, model: RESET_JUNIOR_MODEL },
    })
    assert.equal(configured.status, 200, `PUT settings -> HTTP ${configured.status}: ${configured.text}`)
    assert.equal(configured.json.senior.provider_ref, RESET_SEED)
    assert.equal(configured.json.junior.provider_ref, RESET_SEED)
    assert.equal(configured.json.senior.model, RESET_SENIOR_MODEL)
    assert.equal(configured.json.junior.model, RESET_JUNIOR_MODEL)

    // -- the visible flow
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    await page.locator('button.footer-action[title="Settings"]').click()
    const settings = page.locator('[role="dialog"][aria-labelledby="settings-dialog-title"]')
    await settings.waitFor({ state: 'visible' })
    await settings.getByRole('button', { name: 'Providers', exact: true }).click()
    const pane = settings.locator('[role="region"][aria-label="Providers"]')
    await pane.waitFor({ state: 'visible' })

    const row = pane.locator('.provider-row').filter({
      has: page.locator('.provider-row-name', { hasText: /^lmstudio$/ }),
    })
    await row.waitFor({ state: 'visible' })
    assert.equal(
      (await row.locator('.provider-row-tag').innerText()).trim(),
      'Customized',
      'customized seed must be tagged in the list',
    )
    assert.deepEqual(
      await row.locator('.provider-role').allInnerTexts(),
      ['Senior', 'Junior'],
      'both roles must be badged on the seed row before reset',
    )
    assert.equal(await row.locator('.provider-key-dot').getAttribute('aria-label'), 'API key set')

    await row.click()
    const detail = pane.locator('.provider-detail')
    await detail.waitFor({ state: 'visible' })
    assert.equal((await detail.locator('.provider-detail-title').innerText()).trim(), RESET_SEED)
    const badges = (await detail.locator('.provider-badge').allInnerTexts()).map((text) =>
      text.trim(),
    )
    assert.ok(badges.includes('Built-in'), `missing Built-in badge (got: ${badges.join(', ')})`)
    assert.ok(badges.includes('Customized'), `missing Customized badge (got: ${badges.join(', ')})`)
    assert.deepEqual(
      await detail.locator('.provider-badge.is-role').allInnerTexts(),
      ['Used by Senior', 'Used by Junior'],
      'both role assignments must show in the detail before reset',
    )
    assert.equal(
      (await detail.locator('.provider-kind-chip').innerText()).trim(),
      'Anthropic',
      'the override kind must render before reset',
    )

    const baseField = detail.locator('label.provider-field').filter({ hasText: 'Base URL' })
    const keyField = detail.locator('label.provider-field').filter({ hasText: 'API key' })
    assert.equal(await baseField.locator('input').inputValue(), RESET_OVERRIDE_BASE)
    assert.equal(await keyField.locator('input').inputValue(), '')
    assert.equal(
      await keyField.locator('input').getAttribute('placeholder'),
      'Set — type a new value to replace',
      'the override key must be shown as stored, never as a value',
    )
    assert.ok(
      (await detail.innerText()).includes(RESET_OVERRIDE_MODEL),
      'the override model must render before reset',
    )
    assert.ok(
      !(await page.content()).includes(RESET_OVERRIDE_SECRET),
      'the override API key leaked into the page',
    )

    const resetButton = detail.getByRole('button', { name: 'Reset to default', exact: true })
    await resetButton.waitFor({ state: 'visible' })
    const resetResponse = page.waitForResponse(
      (res) =>
        res.request().method() === 'POST' &&
        res.url() === `${be.base}/api/providers/${RESET_SEED}/reset`,
    )
    await resetButton.click()

    const resetDialog = page.locator('.app-dialog').filter({
      has: page.locator('.provider-reset-confirm'),
    })
    await resetDialog.waitFor({ state: 'visible' })
    assert.equal(
      (await resetDialog.locator('.app-dialog__title').innerText()).trim(),
      `Reset ${RESET_SEED} to default?`,
    )
    assert.ok(
      (await resetDialog.locator('.app-dialog__description').innerText()).includes(
        'role assignments remain unchanged',
      ),
      'the confirmation must state that role assignments survive',
    )
    await resetDialog
      .locator('.app-dialog__footer')
      .getByRole('button', { name: 'Reset to default', exact: true })
      .click()

    const response = await resetResponse
    const resetBody = await response.json()
    assert.equal(response.status(), 200, `POST reset -> HTTP ${response.status()}`)
    assert.deepEqual(resetBody, { provider: RESET_PRISTINE })
    assert.ok(
      !JSON.stringify(resetBody).includes(RESET_OVERRIDE_SECRET),
      'the reset response echoed the old API key',
    )
    await resetDialog.waitFor({ state: 'hidden' })

    // -- pristine values/flags render, and the role assignments survive
    await waitFor(
      async () => (await detail.locator('.provider-kind-chip').innerText()).trim() === 'OpenAI-compatible',
      { desc: 'detail to show the pristine provider kind' },
    )
    assert.equal(await baseField.locator('input').inputValue(), RESET_PRISTINE.base_url)
    assert.equal(await keyField.locator('input').inputValue(), '')
    assert.equal(
      await keyField.locator('input').getAttribute('placeholder'),
      'Not set — paste a key to store one',
      'the pristine key state must replace the stored override state',
    )
    assert.equal(await row.locator('.provider-key-dot').getAttribute('aria-label'), 'API key missing')
    const pristineText = await detail.innerText()
    for (const model of RESET_PRISTINE.models) {
      assert.ok(pristineText.includes(model), `pristine model "${model}" missing after reset`)
    }
    assert.ok(
      !pristineText.includes(RESET_OVERRIDE_MODEL),
      'the customized model is still rendered after reset',
    )
    assert.equal(await detail.locator('.provider-badge.is-muted').count(), 0)
    assert.ok(
      !(await detail.locator('.provider-badge').allInnerTexts()).map((text) => text.trim()).includes('Customized'),
      'Customized badge must disappear after reset',
    )
    assert.deepEqual(
      await detail.locator('.provider-badge.is-role').allInnerTexts(),
      ['Used by Senior', 'Used by Junior'],
      'role assignments must survive the reset',
    )
    assert.deepEqual(
      await row.locator('.provider-role').allInnerTexts(),
      ['Senior', 'Junior'],
      'role badges must survive on the list row',
    )
    assert.equal(
      await detail.getByRole('button', { name: 'Reset to default', exact: true }).count(),
      0,
      'a pristine seed must not offer Reset to default',
    )
    await waitFor(async () => (await row.locator('.provider-row-tag').count()) === 0, {
      desc: 'Customized row tag to disappear',
    })
    await waitFor(
      async () => {
        const live = pane.locator('p[role="status"]')
        return (
          (await live.count()) > 0 &&
          (await live.first().innerText()).includes(`Reset ${RESET_SEED} to default`)
        )
      },
      { desc: 'reset announcement' },
    )

    // -- role cards keep the preset + model that pointed at the reset seed
    await settings.getByRole('button', { name: 'Models & roles', exact: true }).click()
    const rolesPane = settings.locator('[role="region"][aria-label="Models & roles"]')
    await rolesPane.waitFor({ state: 'visible' })
    for (const [role, model] of [
      ['senior', RESET_SENIOR_MODEL],
      ['junior', RESET_JUNIOR_MODEL],
    ]) {
      const card = rolesPane.locator(`.role-card--${role}`)
      assert.equal((await card.locator('.role-chip').innerText()).trim(), 'preset')
      // The Model control is a searchable preset picker now: the saved model
      // is the select's value (kept as its own "(custom)" option when the
      // preset does not declare it). Pin the row by its exact label — a plain
      // hasText('Model') also matches the Effort item's feedback copy.
      const modelItem = card.locator('.n-form-item', {
        has: page.locator('.n-form-item-label', { hasText: /^Model$/ }),
      })
      const modelSelection = modelItem.locator('.n-base-selection')
      await modelSelection.waitFor({ state: 'visible' })
      const modelValue = (await modelSelection.innerText()).trim()
      assert.ok(
        modelValue.includes(model),
        `${role} model changed after reset (got: ${modelValue})`,
      )
      const connectionItem = card.locator('.n-form-item', {
        has: page.locator('.n-form-item-label', { hasText: /^Connection$/ }),
      })
      const connectionText = (await connectionItem.locator('.n-base-selection').innerText()).trim()
      assert.ok(
        connectionText.includes(RESET_SEED),
        `${role} role no longer selects ${RESET_SEED} (got: ${connectionText})`,
      )
      assert.ok(
        connectionText.includes(RESET_PRISTINE.base_url),
        `${role} role did not pick up the pristine base URL (got: ${connectionText})`,
      )
    }

    // -- backend state + no secret exposure anywhere
    const providersNow = (await (await fetch(`${be.base}/api/providers`)).json()).providers
    assert.deepEqual(
      providersNow.find((provider) => provider.name === RESET_SEED),
      RESET_PRISTINE,
    )
    assert.deepEqual(
      providersNow.find((provider) => provider.name === RESET_UNRELATED_NAME),
      {
        name: RESET_UNRELATED_NAME,
        base_url: RESET_UNRELATED_BASE,
        api_key_set: true,
        kind: 'openai-compatible',
        models: ['unrelated-model'],
        seed: false,
        customized: true,
      },
      'reset must leave an unrelated custom provider untouched',
    )
    const settingsNow = await (await fetch(`${be.base}/api/settings`)).json()
    assert.equal(settingsNow.senior.provider_ref, RESET_SEED)
    assert.equal(settingsNow.junior.provider_ref, RESET_SEED)
    assert.equal(settingsNow.senior.model, RESET_SENIOR_MODEL)
    assert.equal(settingsNow.junior.model, RESET_JUNIOR_MODEL)
    for (const payload of [providersNow, settingsNow]) {
      const serialized = JSON.stringify(payload)
      for (const secret of [RESET_OVERRIDE_SECRET, RESET_UNRELATED_SECRET]) {
        assert.ok(!serialized.includes(secret), 'an API response exposed key material')
      }
    }
    assert.ok(!(await page.content()).includes(RESET_OVERRIDE_SECRET))
    assert.ok(!(await page.content()).includes(RESET_UNRELATED_SECRET))

    const onDisk = fs.readFileSync(path.join(be.dir, 'settings.json'), 'utf-8')
    for (const secret of [RESET_OVERRIDE_SECRET, RESET_UNRELATED_SECRET]) {
      assert.ok(!onDisk.includes(secret), 'settings.json contains plaintext key material')
    }
    const rawSettings = JSON.parse(onDisk)
    assert.equal(rawSettings.senior.provider_ref, RESET_SEED)
    assert.equal(rawSettings.junior.provider_ref, RESET_SEED)
    assert.ok(
      !rawSettings.providers.some(
        (provider) => provider.name.toLowerCase() === RESET_SEED.toLowerCase(),
      ),
      'reset must not persist the canonical seed as a stored override',
    )

    // a second reset is a stable 409: the seed is pristine server-side too
    const secondReset = await apiCall(be.base, 'POST', `/api/providers/${RESET_SEED}/reset`)
    assert.equal(secondReset.status, 409, `second reset -> HTTP ${secondReset.status}`)
    assert.deepEqual(secondReset.json, {
      detail: `provider is not customized: ${RESET_SEED}`,
    })

    await settings.getByRole('button', { name: 'Close settings' }).click()
    await settings.waitFor({ state: 'hidden' })

    consoleGuard.assertClean()
    runner.pass('provider-reset')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- scenario: Settings + sidebar quality fixes --------------------------------
// Hermetic regression cover for six statically confirmed UI bugs:
//   1. ProvidersSection.confirmDelete: a successful DELETE followed by a failed
//      list refresh must still remove the row (optimistic filtered update).
//   2. Sidebar workspace-filter empty state: workspace-specific copy and a
//      working "Show all workspaces" action; search empty behavior unchanged.
//   3. providerUsageBadges/providerDeleteImpact must count the optional
//      subagent helper ref (badges + delete impact copy).
//   5. ProvidersSection.toggleRow: a blocked click (dirty-edit guard) must not
//      move the roving tabindex before the detail actually opens.
//   6. SettingsDialog post-load focus: a non-models initial section lands on
//      the active nav button, not a hidden .role-card input (models keeps its
//      first-field autofocus).
// The backend is the deterministic mock; the failing refresh is injected with
// a Playwright route abort, so nothing here touches a model endpoint.

async function scenarioSettingsQuality(runner) {
  const be = await startBackend({ kind: 'mock' })
  const wsDir = tmpDir('tb-e2e-quality-ws')
  const wsName = path.basename(wsDir)
  const ALPHA = 'quality-alpha'
  const BETA = 'quality-beta'
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    // -- API setup: two custom providers; only the subagent helper uses beta.
    for (const [name, model] of [
      [ALPHA, 'alpha-model'],
      [BETA, 'beta-model'],
    ]) {
      const created = await apiCall(be.base, 'POST', '/api/providers', {
        name,
        base_url: `https://${name}.example/v1`,
        kind: 'openai-compatible',
        models: [model],
      })
      assert.equal(created.status, 201, `POST provider ${name} -> HTTP ${created.status}: ${created.text}`)
    }
    const configured = await apiCall(be.base, 'PUT', '/api/settings', {
      subagent: { provider_ref: BETA, model: 'helper-e2e-model' },
    })
    assert.equal(configured.status, 200, `PUT settings -> HTTP ${configured.status}: ${configured.text}`)

    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await createSession(page, 'Quality probe session')

    // -- fix 2: workspace-filter empty state gets its own copy + a working
    //    "Show all workspaces"; the filter no-match state keeps "Clear filter".
    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    const sidebarEmpty = page.locator('.sidebar .empty-state')
    await waitFor(async () => (await sidebarEmpty.count()) === 1, {
      desc: 'the workspace-filter empty state',
    })
    assert.ok(
      (await sidebarEmpty.locator('.empty-state-title').innerText()).includes(`No sessions in ${wsName}`),
      'workspace-filter empty copy must name the workspace, not the search',
    )
    assert.equal(
      await sidebarEmpty.getByRole('button', { name: 'Clear filter' }).count(),
      0,
      'workspace-filter empty state must not offer a filter-clear action',
    )
    await sidebarEmpty.getByRole('button', { name: 'Show all workspaces' }).click()
    await waitFor(
      async () =>
        (await page.locator('select[title="Filter sessions by workspace"]').inputValue()) === 'all',
      { desc: 'the workspace filter back to all' },
    )

    // filter with no matches keeps the empty copy and a working Clear filter
    const filterInput = page.locator('input.session-filter-input')
    await filterInput.fill('zzz-no-such-session')
    await waitFor(
      async () =>
        (await sidebarEmpty.locator('.empty-state-title').innerText()).includes('No sessions match'),
      { desc: 'the filter empty copy' },
    )
    await sidebarEmpty.getByRole('button', { name: 'Clear filter' }).click()
    assert.equal(await filterInput.inputValue(), '', 'Clear filter must empty the query')

    // -- fix 6 (preserved): opening Settings on Models & roles focuses the
    //    first role-card field after the load.
    await page.locator('button.footer-action[title="Settings"]').click()
    const dialog = page.locator('[role="dialog"][aria-labelledby="settings-dialog-title"]')
    await dialog.waitFor({ state: 'visible' })
    await waitFor(
      async () => (await dialog.locator('.role-card--senior input:focus').count()) === 1,
      { desc: 'models autofocus to land in the Senior role card' },
    )

    // -- fix 3: the subagent-only provider gets a Subagent badge on its row.
    await dialog.getByRole('button', { name: 'Providers', exact: true }).click()
    const pane = dialog.locator('[role="region"][aria-label="Providers"]')
    await pane.waitFor({ state: 'visible' })
    const rowFor = (name) =>
      pane.locator('.provider-row').filter({
        has: page.locator('.provider-row-name', { hasText: new RegExp(`^${name}$`) }),
      })
    const alphaRow = rowFor(ALPHA)
    const betaRow = rowFor(BETA)
    await betaRow.waitFor()
    assert.deepEqual(
      (await betaRow.locator('.provider-role').allInnerTexts()).map((text) => text.trim()),
      ['Subagent'],
      'subagent-only usage must badge the row',
    )
    assert.equal(
      await alphaRow.locator('.provider-role').count(),
      0,
      'an unused provider must stay unbadged',
    )

    // -- fix 5: a blocked click on another row (dirty-edit guard) shows the
    //    discard prompt but must not move the roving tabindex.
    await alphaRow.click()
    const detail = pane.locator('.provider-detail')
    await detail.waitFor()
    const baseInput = detail.locator('label.provider-field', { hasText: 'Base URL' }).locator('input')
    await baseInput.fill('https://dirty-edit.invalid/v1')
    await betaRow.click()
    const discard = detail.locator('.provider-discard')
    await discard.waitFor()
    assert.equal(await alphaRow.getAttribute('tabindex'), '0', 'roving tabindex stays on the open row')
    assert.equal(await betaRow.getAttribute('tabindex'), '-1', 'blocked click must not take tabindex')
    await discard.getByRole('button', { name: 'Keep editing', exact: true }).click()
    await waitFor(async () => (await discard.count()) === 0, { desc: 'the discard prompt to close' })

    // -- fix 3 (detail + impact): discarding opens beta; the delete impact
    //    names the helper route.
    await betaRow.click()
    await discard.waitFor()
    await discard.getByRole('button', { name: 'Discard', exact: true }).click()
    await waitFor(
      async () =>
        (await detail.locator('.provider-detail-title').innerText()).trim() === BETA,
      { desc: 'the beta detail to open after discarding' },
    )
    assert.deepEqual(
      (await detail.locator('.provider-badge.is-role').allInnerTexts()).map((text) => text.trim()),
      ['Used by Subagent'],
    )
    await detail.getByRole('button', { name: 'Delete', exact: true }).click()
    const impact = detail.locator('.provider-delete-impact')
    await impact.waitFor()
    assert.match(
      (await impact.innerText()).trim(),
      /Subagent uses this provider\. It will switch to Manual\./,
      'the delete impact must name the subagent helper route',
    )

    // -- fix 1: confirm the delete with the list refresh failing afterwards;
    //    the row must still disappear (optimistic filtered update) and the
    //    failed refresh must still be reported.
    await page.route('**/api/providers', (route) => {
      if (route.request().method() === 'GET') void route.abort()
      else void route.continue()
    })
    await detail.getByRole('button', { name: 'Delete provider', exact: true }).click()
    await waitFor(async () => (await betaRow.count()) === 0, {
      desc: 'the deleted row to disappear despite the failed refresh',
    })
    const listError = pane.locator('.providers-error')
    await listError.waitFor()
    assert.ok(
      (await listError.innerText()).trim().length > 0,
      'the failed reconciling refresh must surface an error',
    )
    await waitFor(async () => (await alphaRow.count()) === 1, {
      desc: 'the untouched provider row to survive',
    })

    // -- fix 6 (deep link): opening Settings on a non-models section lands on
    //    the active nav button, not a hidden .role-card input.
    await dialog.getByRole('button', { name: 'Close settings' }).click()
    await dialog.waitFor({ state: 'hidden' })
    await page.locator('button.seat-button').first().click()
    const reopened = page.locator('[role="dialog"][aria-labelledby="settings-dialog-title"]')
    await reopened.waitFor({ state: 'visible' })
    await waitFor(
      async () => (await reopened.locator('.settings-nav-item:focus').count()) === 1,
      { desc: 'post-load focus to land on the active nav button' },
    )
    const focusedNav = reopened.locator('.settings-nav-item:focus')
    assert.equal((await focusedNav.innerText()).trim(), 'Permissions')
    assert.equal(await focusedNav.getAttribute('aria-current'), 'page')
    assert.equal(
      await reopened.locator('.role-card input:focus').count(),
      0,
      'a hidden models-pane input must not hold focus',
    )

    // -- fix 4 (C4): the deletion focus-fallback poll must never steal focus
    //    after the sidebar unmounted, nor when the operator moved focus while
    //    a poll was still pending. Playwright's frozen clock makes the poll
    //    deterministic: real Node-side waits still let the app's fetch-driven
    //    re-render land, while the fake timers only fire on runFor().
    await reopened.getByRole('button', { name: 'Close settings' }).click()
    await reopened.waitFor({ state: 'hidden' })
    // install() alone keeps following real time; pauseAt(current) freezes it,
    // so the pending poll below only fires when runFor() advances the clock.
    await page.clock.install()
    await page.clock.pauseAt(new Date())

    // DOM-level helpers: locator auto-wait polls via rAF, which the frozen
    // clock stops, so clicks/focus go through evaluate.
    const flushUi = () =>
      page.evaluate(
        () =>
          new Promise((resolve) => {
            // chained microtasks let Vue's scheduler flush its queued renders
            let chain = Promise.resolve()
            for (let i = 0; i < 10; i += 1) chain = chain.then(() => {})
            chain.then(resolve)
          }),
      )
    const domClick = (selector) =>
      page.evaluate((sel) => {
        const el = document.querySelector(sel)
        if (!el) return false
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        return true
      }, selector)
    const focusIsOnSelect = () =>
      page.evaluate(
        () =>
          document.activeElement instanceof HTMLSelectElement &&
          document.activeElement.classList.contains('workspace-select'),
      )
    /** Delete a session row through its two-step menu; returns false if a
     *  control was missing (the caller asserts). */
    const deleteSessionRow = async (title) => {
      const opened = await page.evaluate((t) => {
        const row = [...document.querySelectorAll('.session-row')].find((entry) =>
          entry.textContent.includes(t),
        )
        const trigger = row?.querySelector('.row-menu-trigger')
        if (!trigger) return false
        trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        return true
      }, title)
      assert.ok(opened, `row menu trigger for "${title}"`)
      await flushUi()
      assert.ok(
        await domClick('.row-menu-item[data-menu-action="delete"]:not(.is-confirm)'),
        'the Delete menu item',
      )
      await flushUi()
      assert.ok(
        await domClick('.row-menu-item.is-confirm[data-menu-action="delete"]'),
        'the Delete confirmation item',
      )
    }

    // -- C4 case 1 (unmount): delete the only session and let the deletion
    //    land (the emit schedules the fallback poll while the sidebar is still
    //    mounted), THEN collapse the sidebar while the poll is pending, and
    //    re-expand. The stale poll (unpatched: never cancelled on unmount)
    //    fires once the clock advances and steals focus into the search box;
    //    the fixed code cancelled it.
    await deleteSessionRow('Quality probe session')
    await waitFor(
      async () => page.evaluate(() => document.querySelectorAll('.session-item').length === 0),
      { desc: 'the deletion to land before collapsing (poll now pending)' },
    )
    assert.ok(await domClick('button[aria-label="Collapse sidebar"]'), 'the collapse button')
    await flushUi()
    assert.ok(await domClick('button.sidebar-expand'), 'the expand button')
    await flushUi()
    await waitFor(
      async () =>
        page.evaluate(
          () =>
            document.querySelectorAll('.session-item').length === 0 &&
            document.querySelector('.sidebar .empty-state') !== null,
        ),
      { desc: 'the emptied session list after re-expanding' },
    )
    await page.evaluate(() => {
      document.querySelector('select.workspace-select')?.focus()
    })
    assert.ok(await focusIsOnSelect(), 'the workspace filter select must hold focus')
    await page.clock.runFor(1000)
    assert.ok(
      await focusIsOnSelect(),
      'a fallback poll pending at unmount must not steal focus after re-expand',
    )

    // -- normal recovery still works: with rows on screen and untouched
    //    focus, the poll lands on the first session row.
    for (const title of ['Quality fallback one', 'Quality fallback two']) {
      const created = await apiCall(be.base, 'POST', '/api/sessions', { title })
      assert.equal(created.status, 201, `POST session ${title} -> HTTP ${created.status}`)
    }
    assert.ok(await domClick('button[aria-label="Refresh session list"]'), 'the refresh button')
    await waitFor(
      async () => page.evaluate(() => document.querySelectorAll('.session-item').length === 2),
      { desc: 'both fallback sessions in the list' },
    )
    await deleteSessionRow('Quality fallback one')
    await waitFor(
      async () => page.evaluate(() => document.querySelectorAll('.session-item').length === 1),
      { desc: 'one session left after the deletion' },
    )
    await page.clock.runFor(200)
    assert.ok(
      await page.evaluate(
        () =>
          document.activeElement instanceof HTMLElement &&
          document.activeElement.classList.contains('session-item'),
      ),
      'untouched focus must still recover to the first session row',
    )

    // -- C4 case 2 (no unmount): the operator moves focus while the poll is
    //    pending; a late poll must stand down instead of overriding.
    await deleteSessionRow('Quality fallback two')
    await waitFor(
      async () => page.evaluate(() => document.querySelectorAll('.session-item').length === 0),
      { desc: 'the list to empty after the second deletion' },
    )
    await page.evaluate(() => {
      document.querySelector('select.workspace-select')?.focus()
    })
    assert.ok(await focusIsOnSelect(), 'the select must hold focus before the clock advances')
    await page.clock.runFor(1000)
    assert.ok(
      await focusIsOnSelect(),
      'a pending poll must not override an operator focus change',
    )

    const malformedBody = '<html><body>PRIVATE_API_RESPONSE_MARKER</body></html>'
    let injectedMalformedResponse = false
    await page.route('**/api/sessions', async (route) => {
      if (injectedMalformedResponse || route.request().method() !== 'GET') {
        await route.continue()
        return
      }
      injectedMalformedResponse = true
      await route.fulfill({ status: 200, contentType: 'text/html', body: malformedBody })
    })
    assert.ok(await domClick('button[aria-label="Refresh session list"]'), 'the refresh button')
    const malformedMessage = 'API returned invalid JSON for /api/sessions (HTTP 200)'
    await waitFor(
      async () =>
        page.evaluate(
          (expected) =>
            [...document.querySelectorAll('.toast-text')].some(
              (element) => element.textContent?.trim() === expected,
            ),
          malformedMessage,
        ),
      { desc: 'the bounded malformed-response toast', timeout: 20000 },
    )
    const malformedToast = page.locator('.toast-text', { hasText: malformedMessage })
    assert.equal((await malformedToast.innerText()).trim(), malformedMessage)
    assert.ok(
      !(await page.locator('body').innerText()).includes('PRIVATE_API_RESPONSE_MARKER'),
      'the malformed response body must never reach the UI',
    )
    await page.unroute('**/api/sessions')

    consoleGuard.assertClean([/Failed to load resource/])
    runner.pass('settings-quality')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
    rmTree(wsDir)
  }
}

// -- scenario: step folding -----------------------------------------------------------
//
// Two work-mode runs whose junior writes two `todo_write` plans each: every run
// leaves two tool cards in the transcript. Once a run finishes it folds into one
// muted summary disclosure row; the run the page currently follows keeps its
// rows open (the fixture lingers before the second run's deliverable, so that
// window is deterministic). The summary is a real button with aria-expanded:
// expanding restores the rows in place, collapsing removes them from the DOM,
// and a session switch resets the expansion state.

async function scenarioFolding(runner) {
  const FIRST = 'E2E folding first task'
  const SECOND = 'E2E folding second task'
  const OTHER = 'E2E folding other session'
  const be = await startBackend({ kind: 'fixture', scenario: 'folding', lingerMs: 2500 })
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    // no workspace: the work-mode run only has the plan tool, so no approval
    // prompt interrupts the scripted run
    await createSession(page, 'E2E folding session')

    // -- run 1: two tool cards; once completed they collapse into one summary
    await sendTask(page, FIRST, { mode: 'work' })
    await waitForRunEnd(page)
    const folds = page.locator('.fold-toggle')
    await waitFor(async () => (await folds.count()) === 1, {
      desc: 'the first completed run to fold its tool rows',
    })
    const firstFold = folds.first()
    assert.equal(await firstFold.getAttribute('aria-expanded'), 'false')
    assert.equal(
      await page.locator('.tool-activity').count(),
      0,
      'a collapsed fold must remove its tool rows from the DOM',
    )
    const label = (await firstFold.locator('.fold-label').innerText()).trim()
    assert.equal(label, '2 tool calls', `fold summary label (got "${label}")`)
    assert.equal((await firstFold.locator('.fold-hint').innerText()).trim(), 'expand')
    assert.ok(
      (await page.locator('.chat-group.side-senior .bubble.bubble-highlight').count()) >= 1,
      'the decision bubble must stay visible next to a fold summary',
    )

    // -- run 2: the followed run's tool rows stay open while it works
    await sendTask(page, SECOND, { mode: 'work' })
    await waitFor(async () => (await page.locator('.tool-activity').count()) === 2, {
      desc: 'the followed run tool rows to stay open',
    })
    assert.equal(
      await folds.count(),
      1,
      'the earlier completed run must stay folded while the next run is followed',
    )
    const openTools = (await page.locator('.tool-activity .tool-name').allInnerTexts()).map((t) =>
      t.trim(),
    )
    assert.deepEqual(openTools, ['todo_write', 'todo_write'])
    const foldBox = await firstFold.boundingBox()
    const openBox = await page.locator('.tool-activity').first().boundingBox()
    assert.ok(
      foldBox && openBox && foldBox.y < openBox.y,
      'the fold summary must sit before the followed run rows',
    )
    await waitForRunEnd(page)
    // Every completed-run tool card must leave the DOM again. Depending on how
    // the runs' whole-second envelope timestamps line up this can form one fold
    // group per run (two rows) or one merged group (four tool calls), so account
    // for both shapes honestly instead of pinning a fragile count.
    await waitFor(async () => (await page.locator('.tool-activity').count()) === 0, {
      desc: 'all completed-run tool cards to fold',
    })
    const labels = (await folds.locator('.fold-label').allInnerTexts()).map((t) => t.trim())
    assert.ok(labels.length >= 1 && labels.length <= 2, `unexpected fold count: ${labels.join(' | ')}`)
    const foldCalls = labels.reduce((sum, label) => sum + (Number.parseInt(label, 10) || 0), 0)
    assert.equal(
      foldCalls,
      4,
      `the fold summaries must account for all four completed tool cards (${labels.join(' | ')})`,
    )

    // -- expanding restores the older rows in place; collapsing removes them
    const firstCount = Number.parseInt(labels[0], 10)
    await firstFold.click()
    assert.equal(await firstFold.getAttribute('aria-expanded'), 'true')
    assert.equal((await firstFold.locator('.fold-hint').innerText()).trim(), 'collapse')
    await waitFor(async () => (await page.locator('.tool-activity').count()) === firstCount, {
      desc: 'the expanded run rows to render',
    })
    const expandedTools = (await page.locator('.tool-activity .tool-name').allInnerTexts()).map((t) =>
      t.trim(),
    )
    assert.equal(expandedTools.length, firstCount)
    assert.ok(
      expandedTools.every((name) => name === 'todo_write'),
      `unexpected expanded tool names: ${expandedTools.join(', ')}`,
    )
    await firstFold.click()
    assert.equal(await firstFold.getAttribute('aria-expanded'), 'false')
    await waitFor(async () => (await page.locator('.tool-activity').count()) === 0, {
      desc: 'collapsing to remove the rows from the DOM again',
    })
    assert.equal(await folds.count(), labels.length)

    // -- fold state is per session: switching away and back starts collapsed
    await createSession(page, OTHER)
    // createSession now waits for the switch to render, but keep the fold
    // count as the explicit marker here: the previous session's rendered folds
    // must leave the DOM in the same flush that installs the new transcript.
    // This wait keeps the assertion deterministic against that render race
    // (the intermittent failure was a wrong count, never a product fold bug).
    await waitFor(async () => (await page.locator('.fold-toggle').count()) === 0, {
      desc: "the previous session's fold rows to leave the DOM after the switch",
    })
    assert.equal(await page.locator('.fold-toggle').count(), 0, 'another session has no folds')
    await page.locator('.session-item', { hasText: 'E2E folding session' }).first().click()
    await waitFor(async () => (await page.locator('.fold-toggle').count()) >= 1, {
      desc: 'the original session folds to come back',
    })
    await waitFor(async () => (await page.locator('.tool-activity').count()) === 0, {
      desc: 'the restored session rows to start collapsed',
    })
    const states = await page
      .locator('.fold-toggle')
      .evaluateAll((els) => els.map((el) => el.getAttribute('aria-expanded')))
    assert.ok(states.length >= 1)
    assert.ok(
      states.every((state) => state === 'false'),
      `a session switch must reset expansion state (got ${states.join(', ')})`,
    )

    consoleGuard.assertClean()
    runner.pass('folding')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- scenario: plan dock --------------------------------------------------------------
//
// Three work-mode runs (no workspace needed: the plan tool never needs one):
// run 1 writes a three-item plan (one ✓, one ▸, one ○), run 2 replaces it with a
// six-item plan that exceeds the bounded list (the "+N more" expand control
// reveals the rest), run 3 clears it. The dock's counts, markers, item texts and
// polite live-region announcements are asserted after each run.

const PLAN_TICK = '\u2713'
const PLAN_ACTIVE = '\u25b8'
const PLAN_PENDING = '\u25cb'
const MIDDLE_DOT = '\u00b7'

async function scenarioPlanDock(runner) {
  const be = await startBackend({ kind: 'fixture', scenario: 'plan' })
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await createSession(page, 'E2E plan session')
    const panel = page.locator('section.todo-panel')
    const counts = panel.locator('.todo-panel-counts')
    const rows = panel.locator('.todo-panel-row')
    const expand = panel.locator('.todo-panel-expand')

    // -- run 1: a three-item plan, shown whole (under the collapsed bound)
    await sendTask(page, 'E2E plan first task', { mode: 'work' })
    await waitForRunEnd(page)
    await panel.waitFor({ state: 'visible', timeout: 10000 })
    assert.equal(await panel.getAttribute('aria-label'), 'Plan')
    // textContent, not innerText: the title is CSS `text-transform: uppercase`,
    // and Chromium's innerText returns the transformed "PLAN".
    const planTitle = (
      await panel.locator('.todo-panel-title').evaluate((el) => el.textContent ?? '')
    ).trim()
    assert.equal(planTitle, 'Plan')
    assert.equal((await counts.innerText()).trim(), `1/3 done ${MIDDLE_DOT} 1 in progress`)
    assert.equal(await rows.count(), 3)
    assert.equal(await panel.locator('.todo-panel-row-completed').count(), 1)
    assert.equal(await panel.locator('.todo-panel-row-in_progress').count(), 1)
    assert.equal(await panel.locator('.todo-panel-row-pending').count(), 1)
    assert.deepEqual(
      (await panel.locator('.todo-panel-marker').allInnerTexts()).map((t) => t.trim()),
      [PLAN_TICK, PLAN_ACTIVE, PLAN_PENDING],
    )
    assert.deepEqual(
      (await panel.locator('.todo-panel-content').allInnerTexts()).map((t) => t.trim()),
      ['Inspect the workspace', 'Draft the migration plan', 'Verify the plan'],
    )
    assert.equal(await expand.count(), 0, 'a plan that fits needs no expand control')

    // -- run 2: a six-item plan -> bounded list + honest "+N more" expand
    await sendTask(page, 'E2E plan second task', { mode: 'work' })
    await waitForRunEnd(page)
    await waitFor(
      async () =>
        (await counts.innerText()).trim() === `2/6 done ${MIDDLE_DOT} 1 in progress`,
      { desc: 'the six-item plan snapshot header' },
    )
    assert.equal(await rows.count(), 4, 'the collapsed plan shows the bounded four rows')
    assert.equal(await expand.getAttribute('aria-expanded'), 'false')
    assert.match((await expand.innerText()).trim(), /^\+2 more/)
    await expand.click()
    assert.equal(await expand.getAttribute('aria-expanded'), 'true')
    await waitFor(async () => (await rows.count()) === 6, {
      desc: 'expanding to reveal the complete plan',
    })
    assert.equal(await panel.locator('.todo-panel-row-completed').count(), 2)
    assert.equal((await expand.innerText()).trim(), 'Show less')
    await expand.click()
    assert.equal(await expand.getAttribute('aria-expanded'), 'false')
    await waitFor(async () => (await rows.count()) === 4, {
      desc: 'collapsing back to the bounded plan rows',
    })
    // a plan change is announced politely (the dock's persistent live region)
    const updated = page.locator('p[role="status"]', { hasText: 'Plan updated: 2 of 6 done' })
    await updated.first().waitFor({ timeout: 10000 })

    // -- run 3: the model clears the plan -> dock gone + "Plan cleared."
    await sendTask(page, 'E2E plan third task', { mode: 'work' })
    await waitForRunEnd(page)
    await waitFor(async () => (await panel.count()) === 0, {
      desc: 'the plan dock to disappear when the model clears the plan',
    })
    const cleared = page.locator('p[role="status"]', { hasText: 'Plan cleared.' })
    await cleared.first().waitFor({ timeout: 10000 })

    consoleGuard.assertClean()
    runner.pass('plan-dock')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- scenario: helper subagents -------------------------------------------------------
//
// The model-facing tool and the child runner are covered by the package suite;
// this scenario owns the browser surface: the parent header chip, the live tree,
// and the isolated child drawer. The child log is seeded through the same
// on-disk store the backend serves, so the scenario stays hermetic and does not
// depend on a model choosing to delegate.

async function scenarioSubagents(runner) {
  const CHILD = 'sub-12345678'
  const LIVE_CHILD = 'sub-87654321'
  const be = await startBackend({ kind: 'mock' })
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    const created = await apiCall(be.base, 'POST', '/api/sessions', {
      title: 'E2E subagent session',
    })
    assert.ok(created.json?.name, `create session -> HTTP ${created.status}`)
    const session = created.json.name
    const now = Date.now()
    const rows = [
      {
        type: 'meta',
        id: CHILD,
        parent_session: session,
        label: 'Read auth',
        role: 'junior',
        model: 'e2e-junior',
        task: 'Inspect src/auth.ts and report the exported functions.',
        started_at: now - 5_000,
      },
      {
        type: 'message',
        role: 'user',
        text: 'Inspect src/auth.ts and report the exported functions.',
        at: now - 5_000,
      },
      {
        type: 'tool',
        tool: 'workspace_read_file',
        status: 'started',
        args: { path: 'src/auth.ts' },
        at: now - 4_500,
      },
      {
        type: 'tool',
        tool: 'workspace_read_file',
        status: 'completed',
        result: 'export function login() {}',
        at: now - 4_000,
      },
      {
        type: 'message',
        role: 'assistant',
        text: 'It exports login().',
        at: now - 3_500,
      },
      {
        type: 'end',
        status: 'completed',
        ended_at: now - 3_000,
        result: 'It exports login().',
        usage: {
          model_calls: 2,
          input_tokens: 1_200,
          output_tokens: 300,
          cached_tokens: 600,
          cache_write_tokens: 0,
        },
      },
    ]
    // A second helper still running (seeded after the backend started, so the
    // startup orphan sweep cannot settle it): it counts in the header but its
    // null usage must not change the settled token aggregate.
    const liveRows = [
      {
        type: 'meta',
        id: LIVE_CHILD,
        parent_session: session,
        label: 'Scan routes',
        role: 'junior',
        model: 'e2e-junior',
        task: 'List the exported routes.',
        started_at: now - 10_000,
      },
      {
        type: 'message',
        role: 'user',
        text: 'List the exported routes.',
        at: now - 10_000,
      },
    ]
    const storeDir = path.join(be.dir, 'subagents')
    fs.mkdirSync(storeDir, { recursive: true })
    fs.writeFileSync(
      path.join(storeDir, `${CHILD}.jsonl`),
      rows.map((row) => JSON.stringify(row)).join('\n') + '\n',
      'utf-8',
    )
    fs.writeFileSync(
      path.join(storeDir, `${LIVE_CHILD}.jsonl`),
      liveRows.map((row) => JSON.stringify(row)).join('\n') + '\n',
      'utf-8',
    )

    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await page
      .locator('nav[aria-label="Sessions"]')
      .getByText('E2E subagent session', { exact: true })
      .click()

    const chip = page.locator('.subagent-chip')
    await chip.waitFor({ state: 'visible', timeout: 10000 })
    assert.match((await chip.innerText()).replace(/\s+/g, ' '), /Subagents · 2/)
    await chip.click()
    const tree = page.locator('#subagent-tree')
    await tree.waitFor({ state: 'visible' })
    // Slice C: the header carries the settled token aggregate (tokens sum over
    // the completed helper only: 1 200 + 300 = 1.5k) and deliberately NO cost
    // — the web has no price table.
    const headText = ((await tree.locator('.subagent-tree-sub').innerText()) ?? '').replace(
      /\s+/g,
      ' ',
    )
    assert.equal(headText.trim(), '2 total · 1 running · 1.5k tok')
    assert.doesNotMatch(headText, /\$|cost/i, 'the helper header shows no cost (D13)')
    const treeRows = tree.locator('.subagent-tree-row')
    assert.equal(await treeRows.count(), 2)
    const rowText = (await treeRows.first().innerText()).replace(/\s+/g, ' ')
    assert.match(rowText, /Read auth/)
    assert.match(rowText, /completed/)
    assert.match(rowText, /1\.5k tok/)

    await treeRows.first().click()
    const drawer = page.locator('.subagent-view')
    await drawer.waitFor({ state: 'visible', timeout: 10000 })
    await drawer.locator('.subagent-report').waitFor({ state: 'visible', timeout: 10000 })
    const drawerText = (await drawer.innerText()).replace(/\s+/g, ' ')
    assert.match(drawerText, /Final report/)
    assert.match(drawerText, /It exports login\(\)/)
    assert.match(drawerText, /workspace_read_file/)
    assert.match(drawerText, /cache 50%/)
    assert.equal(
      await page.locator('#composer-input').evaluate((el) =>
        el.closest('.composer-inert')?.hasAttribute('inert') ?? false,
      ),
      true,
      'the parent composer is inert while a helper drawer is open',
    )

    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'hidden', timeout: 10000 })
    assert.equal(
      await page.locator('#composer-input').evaluate((el) =>
        el.closest('.composer-inert')?.hasAttribute('inert') ?? false,
      ),
      false,
      'closing the child restores the parent composer',
    )

    consoleGuard.assertClean()
    runner.pass('subagents')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- scenario: mutating helper subagents with child-tagged approvals -------------------
//
// The package suites own the tool/permission matrix; this scenario owns the
// browser surface end to end. The scripted fixture (`helper-write`) drives a
// real cooperation cycle: the Senior delegates to the `subagent` tool, the
// helper's `workspace_write_file` parks a child-tagged approval on the parent
// run, and the operator answers it in the docked card. Asserted here: the card
// identity, the tree's "waiting for approval" state, the drawer's approval +
// tool rows, the run-scoped undo preview, and the append-only store after a
// reload.

async function scenarioSubagentMutation(runner) {
  const HELPER_FILE = 'e2e-helper.txt'
  const HELPER_LABEL = 'Write helper file'
  // The delegation refines the route's model per call; the drawer must show
  // the model that actually ran, not the route default.
  const HELPER_MODEL_FAST = 'e2e-helper-fast'
  const SESSION_TITLE = 'E2E helper mutation'
  const wsDir = tmpDir('tb-e2e-ws-submut')
  const wsName = path.basename(wsDir)
  const be = await startBackend({
    kind: 'fixture',
    scenario: 'helper-write',
    helperModel: HELPER_MODEL_FAST,
  })
  const { context, page, consoleGuard } = await newScenarioPage()
  const helperPath = path.join(wsDir, HELPER_FILE)
  try {
    // The helper route is configured before the run, through the settings API
    // (the same manual fields Settings → Models & roles → Subagent writes).
    const put = await apiCall(be.base, 'PUT', '/api/settings', {
      subagent: {
        provider: 'openai',
        base_url: be.modelBase,
        api_key: 'e2e-helper-key',
        model: 'e2e-helper',
      },
    })
    assert.equal(put.status, 200, `PUT /api/settings -> HTTP ${put.status}`)

    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, SESSION_TITLE)
    await sendTask(page, 'Write the helper file in the workspace', { mode: 'work' })

    // -- 1. the run parks on a card that names the helper
    const card = page.locator('.approval-dock article.approval', { hasText: 'awaiting you' })
    await card.first().waitFor({ timeout: 60000 })
    const cardText = (await card.first().innerText()).replace(/\s+/g, ' ')
    assert.match(cardText, /helper/i)
    assert.ok(cardText.includes(HELPER_LABEL), `the card must name the helper (got "${cardText}")`)
    assert.match(cardText, /write/)
    assert.ok(cardText.includes(HELPER_FILE), `the card must name the target (got "${cardText}")`)
    assert.match(cardText, /Requested by an isolated helper on behalf of the Senior\./)
    assert.match(
      (await card.first().getAttribute('aria-label')) ?? '',
      new RegExp(`by helper ${HELPER_LABEL}`),
    )
    assert.equal(
      await card.first().locator('.approval-preview-toggle').count(),
      1,
      'the helper write keeps the standard diff preview',
    )

    // -- 2. the helper tree shows the child waiting for approval
    const chip = page.locator('.subagent-chip')
    await chip.waitFor({ state: 'visible', timeout: 20000 })
    assert.match((await chip.innerText()).replace(/\s+/g, ' '), /Subagents · 1/)
    await chip.click()
    const tree = page.locator('#subagent-tree')
    await tree.waitFor({ state: 'visible' })
    const rowText = (await tree.locator('.subagent-tree-row').first().innerText()).replace(/\s+/g, ' ')
    assert.match(rowText, /waiting for approval/)
    await chip.click()
    await tree.waitFor({ state: 'hidden' })

    // -- 3. allow once: the child write runs and the run completes
    await page
      .locator('.approval-dock')
      .locator('button.approval-btn', { hasText: 'Allow once' })
      .click()
    await waitForRunEnd(page)
    assert.ok(fs.existsSync(helperPath), `${helperPath} missing after the helper approval`)
    assert.equal(fs.readFileSync(helperPath, 'utf-8'), 'Hello from the isolated helper.\n')
    // The child never joins the brothers' transcript, so the chat's "Changed
    // files" review (parent tool_completed rows only) deliberately does not
    // list the child write; the file and the run-scoped undo preview below are
    // its evidence.

    // -- 4. the child drawer: an `allowed` approval row and the real tool row
    await chip.click()
    await tree.waitFor({ state: 'visible' })
    await tree.locator('.subagent-tree-row').first().click()
    const drawer = page.locator('.subagent-view')
    await drawer.waitFor({ state: 'visible', timeout: 15000 })
    // The drawer footer shows the model that actually ran (`role · model`):
    // the per-call override (e2e-helper-fast), not the route default.
    const modelLine = (
      await drawer.locator('.subagent-view-foot span').first().innerText()
    ).replace(/\s+/g, ' ')
    assert.ok(
      modelLine.includes(HELPER_MODEL_FAST),
      `the drawer must show the override model (got "${modelLine}")`,
    )
    assert.doesNotMatch(
      modelLine,
      /e2e-helper(?!-fast)/,
      `the drawer must not show the route default as the ran model (got "${modelLine}")`,
    )
    const approvalRow = drawer.locator('.subagent-approval.is-allowed')
    await approvalRow.first().waitFor({ timeout: 15000 })
    const approvalText = (await approvalRow.first().innerText()).replace(/\s+/g, ' ')
    assert.match(approvalText, /allowed/i)
    assert.match(approvalText, /write/i)
    assert.ok(approvalText.includes(HELPER_FILE), `the approval row must name the target (got "${approvalText}")`)
    // The log is append-only: the original pending row stays above the outcome.
    assert.equal(
      await drawer.locator('.subagent-approval.is-pending').count(),
      1,
      'the child log keeps its pending approval row',
    )
    await drawer
      .locator('.subagent-tool', { hasText: 'workspace_write_file' })
      .first()
      .waitFor({ timeout: 15000 })
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'hidden', timeout: 10000 })

    // -- 5. the run-scoped undo preview lists the child-created file
    const sessionName = await sessionNameByTitle(be.base, SESSION_TITLE)
    await waitFor(
      async () => {
        const runs = await (
          await fetch(`${be.base}/api/runs?session=${encodeURIComponent(sessionName)}`)
        ).json()
        const completed = runs.find((run) => run.status === 'completed')
        if (!completed) return false
        const res = await fetch(
          `${be.base}/api/sessions/${encodeURIComponent(sessionName)}/undo/${encodeURIComponent(completed.run_id)}`,
        )
        return res.ok
      },
      { desc: 'the completed helper run and its undo preview' },
    )
    const undoBar = page.locator('.run-undo-bar')
    await undoBar.waitFor({ state: 'visible', timeout: 15000 })
    await undoBar.locator('button.run-undo-open').click()
    const undoDialog = page.locator('.app-dialog')
    await undoDialog.waitFor({ state: 'visible', timeout: 10000 })
    assert.equal(
      (await undoDialog.locator('.app-dialog__title').innerText()).trim(),
      "Undo this run's file changes",
    )
    const undoRows = undoDialog.locator('.run-undo-row')
    assert.equal(await undoRows.count(), 1, 'the helper write is one undoable file')
    assert.equal((await undoRows.locator('.run-undo-path').innerText()).trim(), HELPER_FILE)
    assert.equal(
      (await undoRows.locator('.run-undo-what').innerText()).trim(),
      'Delete the file the run created',
    )
    await undoDialog.locator('button.undo-cancel').click()
    await undoDialog.waitFor({ state: 'hidden' })

    // -- 6. reload: the append-only child store still shows the approval rows
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await page.locator('.session-item', { hasText: SESSION_TITLE }).first().click()
    const chipAfter = page.locator('.subagent-chip')
    await chipAfter.waitFor({ state: 'visible', timeout: 20000 })
    await chipAfter.click()
    const treeAfter = page.locator('#subagent-tree')
    await treeAfter.waitFor({ state: 'visible' })
    await treeAfter.locator('.subagent-tree-row').first().click()
    const drawerAfter = page.locator('.subagent-view')
    await drawerAfter.waitFor({ state: 'visible', timeout: 15000 })
    const rowsAfter = drawerAfter.locator('.subagent-approval.is-allowed')
    await rowsAfter.first().waitFor({ timeout: 15000 })
    assert.match((await rowsAfter.first().innerText()).replace(/\s+/g, ' '), /allowed/)
    assert.equal(await page.locator('.approval-dock').count(), 0, 'the card stays resolved after reload')

    consoleGuard.assertClean()
    runner.pass('subagent-mutation')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: operator interrupt of a live helper -------------------------------------
//
// One concern: the drawer's Stop helper control end to end. The `helper-write`
// fixture parks the child's write on the parent run; instead of answering the
// card, the operator opens the helper drawer and clicks Stop. Asserted here:
// the child-scoped interrupt withdraws the parked approval as "interrupted"
// and creates no file, the drawer/header flip to cancelled with the honest
// cause, the tree row follows, the parent run still completes (R1), the
// durable child log ends with cancelled_by "operator", and the terminal state
// survives a reload.

async function scenarioSubagentControls(runner) {
  const HELPER_FILE = 'e2e-helper.txt'
  const HELPER_LABEL = 'Write helper file'
  const SESSION_TITLE = 'E2E helper interrupt'
  const wsDir = tmpDir('tb-e2e-ws-subctl')
  const wsName = path.basename(wsDir)
  const be = await startBackend({ kind: 'fixture', scenario: 'helper-write' })
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    const put = await apiCall(be.base, 'PUT', '/api/settings', {
      subagent: {
        provider: 'openai',
        base_url: be.modelBase,
        api_key: 'e2e-helper-key',
        model: 'e2e-helper',
      },
    })
    assert.equal(put.status, 200, `PUT /api/settings -> HTTP ${put.status}`)

    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, SESSION_TITLE)
    await sendTask(page, 'Write the helper file in the workspace', { mode: 'work' })

    // The helper parks on the parent run's approval card: genuinely live.
    const card = page.locator('.approval-dock article.approval', { hasText: 'awaiting you' })
    await card.first().waitFor({ timeout: 60000 })
    assert.ok(
      (await card.first().innerText()).includes(HELPER_LABEL),
      'the parked card names the helper',
    )

    // Open the drawer from the tree and use the drawer-only Stop control.
    const chip = page.locator('.subagent-chip')
    await chip.waitFor({ state: 'visible', timeout: 20000 })
    await chip.click()
    const tree = page.locator('#subagent-tree')
    await tree.waitFor({ state: 'visible' })
    await tree.locator('.subagent-tree-row').first().click()
    const drawer = page.locator('.subagent-view')
    await drawer.waitFor({ state: 'visible', timeout: 15000 })
    const stop = drawer.locator('button[aria-label="Stop this helper"]')
    await stop.waitFor({ state: 'visible', timeout: 15000 })
    await stop.click()

    // The terminal event is the truth: header/tree flip and the control goes.
    await drawer.locator('.subagent-status-badge.is-cancelled').waitFor({ timeout: 30000 })
    await drawer
      .locator('button[aria-label="Stop this helper"]')
      .waitFor({ state: 'hidden', timeout: 30000 })
    await drawer
      .locator('.subagent-approval.is-cancelled')
      .first()
      .waitFor({ timeout: 15000 })
    await drawer.locator('.subagent-view-error').waitFor({ timeout: 15000 })
    assert.match(
      (await drawer.locator('.subagent-view-error').innerText()).replace(/\s+/g, ' '),
      /interrupted by the operator/,
    )
    assert.equal(
      fs.existsSync(path.join(wsDir, HELPER_FILE)),
      false,
      'an interrupted helper never wrote its file',
    )

    // R1: the child interrupt never stops the parent run — it completes.
    await waitForRunEnd(page)
    const sessionName = await sessionNameByTitle(be.base, SESSION_TITLE)
    const completed = await waitFor(
      async () => {
        const list = await (
          await fetch(`${be.base}/api/runs?session=${encodeURIComponent(sessionName)}`)
        ).json()
        return list.find((run) => run.status === 'completed') ?? false
      },
      { desc: 'the parent run to complete after the child interrupt' },
    )
    assert.equal(completed.status, 'completed')
    assert.equal(
      await page.locator('.approval-dock article.approval').count(),
      0,
      'the withdrawn approval card leaves the dock',
    )

    // The durable child log ends once with the honest cause.
    const treeBody = await (
      await fetch(`${be.base}/api/sessions/${encodeURIComponent(sessionName)}/subagents`)
    ).json()
    assert.equal(treeBody.subagents.length, 1)
    const childId = treeBody.subagents[0].id
    assert.equal(treeBody.subagents[0].status, 'cancelled')
    const logFile = path.join(be.dir, 'subagents', `${childId}.jsonl`)
    const rows = fs
      .readFileSync(logFile, 'utf-8')
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line))
    const ends = rows.filter((row) => row.type === 'end')
    assert.equal(ends.length, 1, 'exactly one terminal row')
    assert.equal(ends[0].status, 'cancelled')
    assert.equal(ends[0].cancelled_by, 'operator')
    assert.equal(ends[0].error, 'interrupted by the operator')

    // Reload: the durable terminal row is the truth and the drawer is read-only.
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await page.locator('.session-item', { hasText: SESSION_TITLE }).first().click()
    const chipAfter = page.locator('.subagent-chip')
    await chipAfter.waitFor({ state: 'visible', timeout: 20000 })
    await chipAfter.click()
    const treeAfter = page.locator('#subagent-tree')
    await treeAfter.waitFor({ state: 'visible' })
    const rowAfter = (await treeAfter.locator('.subagent-tree-row').first().innerText()).replace(
      /\s+/g,
      ' ',
    )
    assert.match(rowAfter, /cancelled/i)
    await treeAfter.locator('.subagent-tree-row').first().click()
    const drawerAfter = page.locator('.subagent-view')
    await drawerAfter.waitFor({ state: 'visible', timeout: 15000 })
    await drawerAfter.locator('.subagent-status-badge.is-cancelled').waitFor({ timeout: 15000 })
    assert.equal(
      await drawerAfter.locator('button[aria-label="Stop this helper"]').count(),
      0,
      'a settled helper offers no Stop control',
    )

    consoleGuard.assertClean()
    runner.pass('subagent-controls')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: operator follow-up to a live helper (A2) --------------------------------
//
// One concern: the drawer follow-up field end to end. The `helper-write` fixture
// parks the child's write on the parent run, so the operator can type while the
// helper is genuinely parked. Asserted: Escape never discards a typed draft,
// Enter queues it with the honest copy ("queued — delivered at the helper's next
// step"), the parked card is untouched, Escape then closes on the now-empty
// field, Allow once lets the helper continue, the follow-up is delivered at its
// next step (durable origin row + `end.followups {delivered:1}`), the composer is
// gone once the helper settled, and the text never appears in the brothers'
// transcript.

async function scenarioSubagentFollowUps(runner) {
  const HELPER_FILE = 'e2e-helper.txt'
  const SESSION_TITLE = 'E2E helper follow-up'
  const FOLLOW_UP = 'Prefer e2e-helper.txt and write the greeting.'
  const wsDir = tmpDir('tb-e2e-ws-subfollow')
  const wsName = path.basename(wsDir)
  const be = await startBackend({ kind: 'fixture', scenario: 'helper-write' })
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    const put = await apiCall(be.base, 'PUT', '/api/settings', {
      subagent: {
        provider: 'openai',
        base_url: be.modelBase,
        api_key: 'e2e-helper-key',
        model: 'e2e-helper',
      },
    })
    assert.equal(put.status, 200, `PUT /api/settings -> HTTP ${put.status}`)

    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, SESSION_TITLE)
    await sendTask(page, 'Write the helper file in the workspace', { mode: 'work' })

    // The helper parks on the parent run's approval card and stays live.
    const card = page.locator('.approval-dock article.approval', { hasText: 'awaiting you' })
    await card.first().waitFor({ timeout: 60000 })
    assert.ok(
      (await card.first().innerText()).includes('Write helper file'),
      'the parked card names the helper',
    )

    // Open the child drawer: the follow-up field is available while parked.
    const chip = page.locator('.subagent-chip')
    await chip.waitFor({ state: 'visible', timeout: 20000 })
    await chip.click()
    const tree = page.locator('#subagent-tree')
    await tree.waitFor({ state: 'visible' })
    await tree.locator('.subagent-tree-row').first().click()
    const drawer = page.locator('.subagent-view')
    await drawer.waitFor({ state: 'visible', timeout: 15000 })
    const field = drawer.locator('textarea[aria-label="Follow-up message"]')
    await field.waitFor({ state: 'visible', timeout: 15000 })

    // Typed text is not discarded by Escape (design §7.1).
    await field.fill(FOLLOW_UP)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(150)
    assert.equal(await drawer.isVisible(), true, 'Escape keeps a typed follow-up draft open')

    // Enter queues it: honest "queued" copy with the pending count.
    await field.press('Enter')
    const notice = drawer.locator('.subagent-view-note.is-control', { hasText: 'queued' })
    await notice.waitFor({ timeout: 15000 })
    assert.match(
      (await notice.innerText()).replace(/\s+/g, ' '),
      /queued — delivered at the helper's next step \(1 pending\)/,
    )
    assert.equal(await field.inputValue(), '', 'an accepted follow-up clears the field')

    // A follow-up never answers, denies or withdraws the parked card.
    assert.equal(
      await page.locator('.approval-dock article.approval', { hasText: 'awaiting you' }).count(),
      1,
      'the parked approval is untouched by the follow-up',
    )

    // With the field empty, Escape closes the drawer and the parent is usable.
    await page.keyboard.press('Escape')
    await drawer.waitFor({ state: 'hidden', timeout: 10000 })
    await page.locator('.approval-dock button.approval-btn', { hasText: 'Allow once' }).click()
    await waitForRunEnd(page)
    assert.equal(
      fs.existsSync(path.join(wsDir, HELPER_FILE)),
      true,
      'the approved helper write ran after the follow-up was queued',
    )

    // The parent run completes (the follow-up is not an interruption).
    const sessionName = await sessionNameByTitle(be.base, SESSION_TITLE)
    const completed = await waitFor(
      async () => {
        const list = await (
          await fetch(`${be.base}/api/runs?session=${encodeURIComponent(sessionName)}`)
        ).json()
        return list.find((entry) => entry.status === 'completed') ?? false
      },
      { desc: 'the parent run to complete after the helper follow-up' },
    )
    assert.equal(completed.status, 'completed')

    // Reopen the drawer from the reloaded tree: the delivered row is labeled
    // with its sender and the composer is gone for a settled helper.
    await chip.waitFor({ state: 'visible', timeout: 20000 })
    await chip.click()
    const treeAfter = page.locator('#subagent-tree')
    await treeAfter.waitFor({ state: 'visible' })
    await treeAfter.locator('.subagent-tree-row').first().click()
    const drawerAfter = page.locator('.subagent-view')
    await drawerAfter.waitFor({ state: 'visible', timeout: 15000 })
    const row = drawerAfter.locator('.subagent-message', { hasText: FOLLOW_UP }).first()
    await row.waitFor({ timeout: 15000 })
    // textContent (not innerText): the shared label style uppercases visually.
    assert.equal(
      (await row.locator('.subagent-message-role').textContent())?.trim(),
      'Follow-up · operator',
    )
    assert.equal(
      await drawerAfter.locator('textarea[aria-label="Follow-up message"]').count(),
      0,
      'a settled helper offers no follow-up field',
    )

    // Durable child log: one origin row and an honest end row.
    const treeBody = await (
      await fetch(`${be.base}/api/sessions/${encodeURIComponent(sessionName)}/subagents`)
    ).json()
    assert.equal(treeBody.subagents.length, 1)
    const childId = treeBody.subagents[0].id
    const rows = fs
      .readFileSync(path.join(be.dir, 'subagents', `${childId}.jsonl`), 'utf-8')
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line))
    const originRows = rows.filter(
      (entry) => entry.type === 'message' && entry.origin === 'operator',
    )
    assert.equal(originRows.length, 1)
    assert.equal(originRows[0].text, FOLLOW_UP)
    const ends = rows.filter((entry) => entry.type === 'end')
    assert.equal(ends.length, 1)
    assert.deepEqual(ends[0].followups, { delivered: 1, dropped: 0 })

    // The follow-up is a fact of the child conversation only.
    const sessionDetail = await (
      await fetch(`${be.base}/api/sessions/${encodeURIComponent(sessionName)}`)
    ).json()
    assert.equal(
      JSON.stringify(sessionDetail).includes(FOLLOW_UP),
      false,
      'the follow-up never enters the brothers transcript',
    )

    consoleGuard.assertClean()
    runner.pass('subagent-followups')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: composer status seats ---------------------------------------------------
//
// Role models are written through the settings API before the page loads, so the
// composer seats can show real names; a mock-provider run then supplies the
// latest prompt audit the context seat reports (character counts and offered
// tools only — no tokenizer, no invented token counts).

async function scenarioComposerSeats(runner) {
  const SEAT_SENIOR = 'seat-senior-model'
  const SEAT_JUNIOR = 'seat-junior-model'
  const be = await startBackend({ kind: 'mock' })
  const wsDir = tmpDir('tb-e2e-ws-seats')
  const wsName = path.basename(wsDir)
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    const put = await apiCall(be.base, 'PUT', '/api/settings', {
      senior: { model: SEAT_SENIOR, base_url: 'http://127.0.0.1:9/v1' },
      junior: { model: SEAT_JUNIOR, base_url: 'http://127.0.0.1:9/v1' },
    })
    assert.equal(put.status, 200, `PUT /api/settings -> HTTP ${put.status}`)

    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, 'E2E seats session')

    const seats = page.locator('.composer-seats')
    await seats.waitFor({ state: 'visible', timeout: 10000 })
    assert.equal(await seats.getAttribute('aria-label'), 'Run status')
    const models = seats.locator('.composer-seat.is-models')
    const permission = seats.locator('.composer-seat.is-permissions')
    const contextSeat = seats.locator('.composer-seat.is-context')
    const modelsText = (await models.innerText()).replace(/\s+/g, ' ').trim()
    assert.ok(modelsText.includes(`S ${SEAT_SENIOR}`), `senior model missing from seats: ${modelsText}`)
    assert.ok(modelsText.includes(`J ${SEAT_JUNIOR}`), `junior model missing from seats: ${modelsText}`)
    // The permission seat is a clickable pill: the trailing › is the affordance
    // that it opens Settings → Permissions.
    assert.equal(
      (await permission.innerText()).replace(/\s+/g, ' ').trim(),
      'Permissions Always ask ›',
    )
    // no audited provider call yet: the context seat has no data and must hide
    assert.equal(await contextSeat.count(), 0, 'the context seat must hide without an audit')

    // -- one mock-provider run (every provider call is audited)
    await sendTask(page, 'Explain a reversible migration')
    await waitForRunEnd(page)
    await waitFor(async () => (await contextSeat.count()) === 1, {
      desc: 'the context seat after an audited run',
    })
    const seatText = (await contextSeat.innerText()).replace(/\s+/g, ' ').trim()
    assert.match(
      seatText,
      /^Context [\d.]+k? system [\u00b7] [\d.]+k? context [\u00b7] \d+ tools$/,
      `unexpected context seat text: ${seatText}`,
    )
    // truth: the seat's title must match the latest audit the backend recorded
    const sessionName = await sessionNameByTitle(be.base, 'E2E seats session')
    const runtime = await (await fetch(
      `${be.base}/api/sessions/${encodeURIComponent(sessionName)}/events`,
    )).json()
    const audits = (runtime.events ?? []).filter((event) => event.type === 'prompt_audit')
    assert.ok(audits.length > 0, 'the mock run emitted no prompt audit')
    const latest = audits[audits.length - 1]
    const title = await contextSeat.getAttribute('title')
    assert.ok(
      title.includes(`${latest.systemChars.toLocaleString('en-US')} system-prompt characters`),
      `context seat title does not carry the audit's system chars: ${title}`,
    )
    assert.ok(
      title.includes(`${latest.userChars.toLocaleString('en-US')} context characters`),
      `context seat title does not carry the audit's context chars: ${title}`,
    )
    assert.ok(
      title.includes(`${latest.tools.length} tools offered`),
      `context seat title does not carry the audit's tool count: ${title}`,
    )
    // no fabricated token accounting anywhere in the seats
    const seatTitles = (
      await seats
        .locator('.composer-seat')
        .evaluateAll((els) => els.map((el) => el.getAttribute('title') ?? ''))
    ).join(' ')
    assert.ok(
      !/\btokens?\b/i.test(`${await seats.innerText()} ${seatTitles}`),
      'the seats must not invent token counts',
    )

    // -- a fresh session without any audit: the data seat disappears again
    await createSession(page, 'E2E seats empty session')
    await waitFor(async () => (await contextSeat.count()) === 0, {
      desc: 'the context seat to hide again for a session without audit data',
    })
    await seats.waitFor({ state: 'visible' })

    consoleGuard.assertClean()
    runner.pass('composer-seats')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: composer model switch ------------------------------------------
//
// The Models chip lives in the message input. It opens a two-level switch:
// Senior/Junior root rows, then a searchable provider-grouped list. Selecting
// a preset model persists `provider_ref` + `model` through PUT /api/settings
// (labelled "Saved for new runs"), so the base URL and key follow the preset.

async function scenarioModelSwitch(runner) {
  const SENIOR_MODEL = 'e2e-switch-senior'
  const JUNIOR_MODEL = 'e2e-switch-junior'
  const be = await startBackend({ kind: 'mock' })
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    const put = await apiCall(be.base, 'PUT', '/api/settings', {
      senior: { model: SENIOR_MODEL, base_url: 'http://127.0.0.1:9/v1' },
      junior: { model: JUNIOR_MODEL, base_url: 'http://127.0.0.1:9/v1' },
    })
    assert.equal(put.status, 200, `PUT /api/settings -> HTTP ${put.status}`)

    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    const chip = page.locator('.route-chip')
    await chip.waitFor({ state: 'visible', timeout: 10000 })
    const chipText = (await chip.innerText()).replace(/\s+/g, ' ')
    assert.ok(chipText.includes(SENIOR_MODEL), `senior model missing from the chip: ${chipText}`)
    assert.ok(chipText.includes(JUNIOR_MODEL), `junior model missing from the chip: ${chipText}`)

    const menu = page.locator('#composer-model-route')
    await chip.click()
    await menu.waitFor({ state: 'visible' })
    assert.ok(
      (await menu.innerText()).includes('Saved for new runs'),
      'the switch must state that the choice is saved for new runs',
    )
    const seniorRow = menu.locator('.model-role-row').filter({ hasText: 'Senior' })
    const juniorRow = menu.locator('.model-role-row').filter({ hasText: 'Junior' })
    await seniorRow.waitFor({ state: 'visible' })
    assert.ok((await seniorRow.innerText()).includes(SENIOR_MODEL))
    assert.ok((await juniorRow.innerText()).includes(JUNIOR_MODEL))

    // drill into Senior: the current manual model is checked
    await seniorRow.click()
    const currentChoice = menu.locator('.model-choice.is-current')
    await currentChoice.waitFor({ state: 'visible' })
    assert.ok(
      (await currentChoice.innerText()).includes(SENIOR_MODEL),
      'the current model row must carry the check mark',
    )

    // pick a seeded subscription preset; the endpoint follows provider_ref.
    // Keyless providers are hidden by default, so the toggle reveals the seed
    // catalog first (the current route alone stays visible without it).
    const group = menu.locator('.model-group').filter({
      has: page.locator('.model-group-label', { hasText: /opencode-go/i }),
    })
    const keylessToggle = menu.locator('.model-keyless-toggle')
    await keylessToggle.waitFor({ state: 'visible' })
    assert.ok(
      (await keylessToggle.innerText()).includes('without keys'),
      'the keyless catalog toggle must say what it reveals',
    )
    assert.equal(
      await group.count(),
      0,
      'keyless providers must stay out of the default switch catalog',
    )
    await keylessToggle.click()
    await group.waitFor({ state: 'visible' })
    // the revealed catalog is large enough for search, like the vendor pickers
    await menu.locator('.model-search').waitFor({ state: 'visible' })
    await group.locator('.model-choice').filter({ hasText: 'glm-5.2' }).first().click()

    await waitFor(
      async () => {
        const res = await apiCall(be.base, 'GET', '/api/settings')
        return (
          res.status === 200 &&
          res.json?.senior?.model === 'glm-5.2' &&
          res.json?.senior?.provider_ref === 'opencode-go'
        )
      },
      { desc: 'the preset model to persist through PUT /api/settings' },
    )
    await waitFor(async () => !(await menu.isVisible()), {
      desc: 'the model switch to close after a selection',
    })
    const savedChip = (await chip.innerText()).replace(/\s+/g, ' ')
    assert.ok(savedChip.includes('glm-5.2'), `the chip did not refresh: ${savedChip}`)

    // reopening shows the new route checked; Escape backs out one level first
    await chip.click()
    await seniorRow.waitFor({ state: 'visible' })
    await seniorRow.click()
    await menu.locator('.model-choice.is-current').waitFor({ state: 'visible' })
    assert.ok(
      (await menu.locator('.model-choice.is-current').innerText()).includes('glm-5.2'),
      'the persisted preset model must be the checked row',
    )
    await page.keyboard.press('Escape')
    await seniorRow.waitFor({ state: 'visible' })
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })

    consoleGuard.assertClean()
    runner.pass('model-switch')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- scenario: welcome hero + starters -------------------------------------------------
//
// No session selected: the landing hero. An empty selected session: the
// empty-transcript hero (inside the transcript area, replacing the bare hint).
// Starters only *draft* text into the composer; an occupied composer keeps its
// draft and shows an honest notice instead.
//
// The "select a workspace to start" rule is exercised here too: the New
// session dialog cannot create without a real workspace, and an existing
// session with no link shows the in-place composer prompt (submit disabled)
// until a workspace is bound through PATCH /api/sessions/{name}.

async function scenarioHeroStarters(runner) {
  const be = await startBackend({ kind: 'mock' })
  const wsDir = tmpDir('tb-e2e-ws-hero')
  const wsName = path.basename(wsDir)
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    const hero = page.locator('.welcome-hero')
    const title = hero.locator('#welcome-hero-title')
    const chip = hero.locator('.welcome-hero-chip')
    const textarea = page.locator('textarea.composer-input')

    // -- landing state: the start hero replaces the old static card
    await hero.waitFor({ state: 'visible', timeout: 10000 })
    assert.equal((await title.innerText()).trim(), 'Two Brothers workspace')
    assert.equal(await hero.locator('.welcome-hero-starter').count(), 3)
    assert.match((await chip.innerText()).trim(), /No workspace linked yet/)
    assert.equal(
      await page.locator('.chat-scroll .empty-hint').count(),
      0,
      'the hero must replace the bare empty placeholder',
    )
    assert.equal(await hero.getByRole('button', { name: 'New session', exact: true }).count(), 1)
    assert.equal(await hero.getByRole('button', { name: 'Add a workspace', exact: true }).count(), 1)

    // -- workspace context: adding + filtering a workspace names it in the chip
    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await waitFor(async () => (await chip.innerText()).includes(wsName), {
      desc: 'the hero workspace chip to name the selected workspace',
    })

    // -- empty selected session: the empty-transcript hero variant
    await createSession(page, 'E2E hero session')
    await hero.waitFor({ state: 'visible' })
    assert.equal((await title.innerText()).trim(), 'This session is empty')
    assert.ok((await chip.innerText()).includes(wsName))
    assert.equal((await hero.locator('.welcome-hero-meta').innerText()).trim(), 'E2E hero session')
    assert.equal(await page.locator('.chat-scroll .empty-hint').count(), 0)
    assert.equal(await textarea.inputValue(), '')

    // -- a starter drafts into an EMPTY composer (editable, nothing sent)
    const starters = hero.locator('.welcome-hero-starter')
    assert.equal((await starters.first().locator('.starter-label').innerText()).trim(), 'Plan a change')
    await starters.first().click()
    await waitFor(async () => (await textarea.inputValue()) === '/plan ', {
      desc: 'the starter to prefill the composer',
    })
    await waitFor(async () => (await page.evaluate(() => document.activeElement?.id ?? '')) === 'composer-input', {
      desc: 'the starter to focus the task box so the draft is editable',
    })
    assert.equal(
      (await (await fetch(`${be.base}/api/runs`)).json()).length,
      0,
      'a starter must not start a run',
    )

    // -- an existing draft is never overwritten; the honest notice explains
    await textarea.fill('my own draft')
    await starters.nth(1).click()
    assert.equal(await textarea.inputValue(), 'my own draft')
    const notice = page.locator('.command-notice')
    await notice.waitFor({ state: 'visible', timeout: 10000 })
    assert.match(
      (await notice.locator('.command-notice-text').innerText()).trim(),
      /already has a draft/,
    )
    assert.equal(await notice.getAttribute('role'), 'status')
    assert.equal(await notice.getAttribute('aria-live'), 'polite')
    assert.equal(
      (await (await fetch(`${be.base}/api/runs`)).json()).length,
      0,
      'the blocked starter must not start a run',
    )

    // -- New session: no "No workspace" option; Create waits for a real pick ---
    // A fresh device state (no recents) plus "All workspaces" is the only way
    // the dialog has no preselected workspace: prove Create is disabled, the
    // picker lists every registered workspace, and the reason is inline.
    await page.evaluate(
      () => window.localStorage.removeItem('two-brothers.recentWorkspaces.v1'),
    )
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await page.click('button[aria-label="New session"]')
    const newDialog = page.locator('[role="dialog"][aria-label="New session"]')
    await newDialog.waitFor({ state: 'visible' })
    const createButton = newDialog.getByRole('button', { name: 'Create', exact: true })
    assert.equal(
      await createButton.isDisabled(),
      true,
      'Create must be disabled until a workspace is picked',
    )
    assert.equal(
      await newDialog.getByText('No workspace', { exact: true }).count(),
      0,
      'the dialog must not offer a "No workspace" option',
    )
    assert.equal(
      await newDialog.locator('.ns-workspaces input[type="radio"][value=""]').count(),
      0,
      'there must be no empty-value workspace radio',
    )
    const registered = await (await fetch(`${be.base}/api/workspaces`)).json()
    assert.equal(
      await newDialog.locator('.ns-workspaces .ns-ws').count(),
      registered.length,
      'the dialog lists exactly the registered workspaces',
    )
    const createReason = newDialog.locator('.ns-reason')
    await createReason.waitFor({ state: 'visible' })
    assert.match(
      (await createReason.innerText()).trim(),
      /^Select a workspace to start\.$/,
      'the disabled Create must carry a short inline reason',
    )
    assert.equal(
      await createButton.getAttribute('aria-describedby'),
      await createReason.getAttribute('id'),
      'the disabled Create must be described by its inline reason',
    )
    await newDialog.locator('.ns-workspaces .ns-ws').first().click()
    assert.equal(
      await createButton.isDisabled(),
      false,
      'picking a real workspace must enable Create',
    )
    await page.keyboard.press('Escape')
    await newDialog.waitFor({ state: 'hidden' })

    // -- existing unbound session: in-place "Select a workspace to start" ------
    const unbound = await apiCall(be.base, 'POST', '/api/sessions', {
      title: 'E2E unbound session',
    })
    assert.equal(unbound.status, 201, `create unbound session -> HTTP ${unbound.status}`)
    const unboundName = unbound.json.name
    const boundWorkspaceId = registered.find((workspace) => workspace.name === wsName)?.id
    assert.ok(boundWorkspaceId, `workspace "${wsName}" missing from the registry`)

    await page
      .locator('.session-row')
      .filter({ hasText: 'E2E unbound session' })
      .locator('.session-item')
      .click()
    await waitFor(
      async () => (await page.locator('.chat-title').innerText()).trim() === 'E2E unbound session',
      { desc: 'the unbound session to be selected' },
    )
    const startPrompt = page.locator('[data-workspace-start]')
    await startPrompt.waitFor({ state: 'visible', timeout: 10000 })
    assert.equal(
      (await startPrompt.locator('.workspace-start-title').innerText()).trim(),
      'Select a workspace to start',
    )
    assert.match(
      await startPrompt.innerText(),
      /select a workspace to start/,
      'the prompt must name the backend contract literal so both are the same rule',
    )
    const sendButton = page.locator('form[aria-label="New task"] button[type="submit"]')
    assert.equal(
      await sendButton.isDisabled(),
      true,
      'submit must be disabled until the workspace is bound',
    )
    assert.equal(await sendButton.getAttribute('aria-disabled'), 'true')
    const workspaceNote = page.locator('form[aria-label="New task"] .composer-hint.is-warn')
    assert.equal((await workspaceNote.innerText()).trim(), 'Select a workspace to start')
    assert.equal(
      await sendButton.getAttribute('aria-describedby'),
      await workspaceNote.getAttribute('id'),
      'the disabled submit must be described by the workspace note',
    )
    // A non-empty draft is not enough: the workspace is the missing prerequisite.
    const unboundTextarea = page.locator('textarea.composer-input')
    await unboundTextarea.fill('After binding a workspace')
    assert.equal(
      await sendButton.isDisabled(),
      true,
      'text alone must not start a run without a workspace',
    )

    // -- a failed bind stays in place: one bounded error, pick kept, still blocked
    let failNextBind = true
    let bindPatches = 0
    await page.route('**/api/sessions/*', async (route) => {
      if (route.request().method() !== 'PATCH') return route.continue()
      bindPatches += 1
      if (failNextBind) {
        failNextBind = false
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ detail: 'synthetic bind failure' }),
        })
      }
      return route.continue()
    })
    const firstPick = startPrompt.locator('.workspace-start-option').first()
    assert.ok(
      (await firstPick.innerText()).includes(wsName),
      'the prompt lists the registered workspace by name',
    )
    await firstPick.click()
    const bindError = startPrompt.locator('.workspace-start-error')
    await bindError.waitFor({ state: 'visible', timeout: 10000 })
    assert.match(
      (await bindError.innerText()).trim(),
      /synthetic bind failure/,
      'the failed bind reports one bounded inline error',
    )
    assert.equal(
      await startPrompt.locator('.workspace-start-option.is-selected').count(),
      1,
      'a failed bind must not clear the operator selection',
    )
    assert.equal(await startPrompt.isVisible(), true, 'the prompt stays in place after a failure')
    assert.equal(await sendButton.isDisabled(), true, 'the composer stays blocked after a failure')

    // -- retry binds through PATCH /api/sessions/{name} {workspace_id} ---------
    const patchRequest = page.waitForRequest(
      (request) => request.method() === 'PATCH' && request.url().includes('/api/sessions/'),
    )
    const patchResponse = page.waitForResponse(
      (response) =>
        response.request().method() === 'PATCH' && response.url().includes('/api/sessions/'),
    )
    await startPrompt.locator('[data-workspace-retry]').click()
    const patch = await patchRequest
    assert.equal(bindPatches, 2, 'the retry must issue the second bind request')
    assert.deepEqual(
      patch.postDataJSON(),
      { workspace_id: boundWorkspaceId },
      'the bind PATCH body is exactly { workspace_id }',
    )
    assert.equal((await patchResponse).status(), 200, 'the bind PATCH must succeed')
    await startPrompt.waitFor({ state: 'hidden', timeout: 10000 })
    await waitFor(async () => !(await sendButton.isDisabled()), {
      desc: 'the composer to unblock after the successful bind',
    })
    assert.equal(
      await sendButton.getAttribute('aria-disabled'),
      null,
      'the unblocked submit must drop its aria-disabled reason',
    )
    assert.equal(
      await sendButton.getAttribute('aria-describedby'),
      null,
      'the unblocked submit must drop the workspace note reference',
    )

    // the session list/meta now carries the link
    await waitFor(
      async () => {
        const rows = await (await fetch(`${be.base}/api/sessions`)).json()
        return rows.find((row) => row.name === unboundName && row.workspace_id === boundWorkspaceId)
      },
      { desc: 'the session list to report the bound workspace' },
    )
    const unboundDetail = await (
      await fetch(`${be.base}/api/sessions/${encodeURIComponent(unboundName)}`)
    ).json()
    assert.equal(unboundDetail.workspace_id, boundWorkspaceId)

    // the bound workspace stays visible on the composer status row
    const workspaceSeat = page.locator('.composer-seat.is-workspace')
    await workspaceSeat.waitFor({ state: 'visible', timeout: 10000 })
    assert.equal(
      (await workspaceSeat.innerText()).replace(/\s+/g, ' ').trim(),
      `Workspace ${wsName}`,
    )

    // -- only now can the run start, and it carries the bound workspace id ------
    const runRequest = page.waitForRequest(
      (request) => request.method() === 'POST' && request.url().endsWith('/api/runs'),
    )
    // the draft typed while the session was unbound is still there and submits now
    await unboundTextarea.press('Enter')
    const runBody = (await runRequest).postDataJSON()
    assert.equal(runBody.workspace_id, boundWorkspaceId, 'the run must carry the bound workspace id')
    await waitForRunEnd(page)
    await waitFor(
      async () => (await page.locator('.chat-group.side-operator').count()) >= 1,
      { desc: 'the bound-session run to render' },
    )
    assert.equal(await workspaceSeat.count(), 1, 'the workspace stays visible after the run')
    await page.unroute('**/api/sessions/*')

    // the injected 500 logs one expected resource error; nothing else is allowed
    consoleGuard.assertClean([/Failed to load resource: the server responded with a status of 500/])
    runner.pass('hero-starters')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: composer recall (Up/Down) ------------------------------------------------
//
// The composer's prompt recall (web/src/recall.ts + Composer.vue) has pure unit
// tests; this drives the real UI. Two accepted submissions become the history
// (newest first); ArrowUp recalls them while an unsent draft is stashed and
// restored byte-exactly, a multiline draft only leaves the composer at its
// absolute start (caret movement everywhere else), recall navigation never
// submits a run or opens the `/` picker, and the versioned localStorage history
// survives a page reload.

async function scenarioComposerRecall(runner) {
  const FIRST_TASK = 'e2e recall first task'
  const SECOND_TASK = 'e2e recall second task'
  const UNSENT_DRAFT = 'draft that must stay unsent'
  const MULTILINE_DRAFT = 'line one\nline two'
  const be = await startBackend({ kind: 'mock' })
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await createSession(page, 'E2E recall session')
    const textarea = page.locator('textarea.composer-input')
    // one `.bubble` per operator message (a speaker group may merge several)
    const operatorBubbles = page.locator('.chat-group.side-operator .bubble')

    /** Focus the composer with a collapsed caret at a number / 'start' / 'end'. */
    const caretTo = (at) =>
      textarea.evaluate((el, position) => {
        el.focus()
        const offset =
          position === 'start' ? 0 : position === 'end' ? el.value.length : position
        el.setSelectionRange(offset, offset)
      }, at)

    // -- two accepted submissions become the recall history (newest first)
    const terminalStatuses = new Set(['completed', 'failed', 'cancelled'])
    const waitRunsDone = async (count) => {
      await waitFor(
        async () => {
          const runs = await (await fetch(`${be.base}/api/runs`)).json()
          return runs.length === count && runs.every((run) => terminalStatuses.has(run.status))
        },
        { timeout: 90000, desc: `${count} accepted run(s) to reach a terminal state` },
      )
    }
    for (const [index, task] of [FIRST_TASK, SECOND_TASK].entries()) {
      await sendTask(page, task)
      // deterministic backend truth first: both runs really finished before the
      // next submission, so the recall history order can never depend on timing
      await waitRunsDone(index + 1)
      await waitForRunEnd(page)
      // the operator block renders from the persisted envelopes after run end
      await waitFor(async () => (await operatorBubbles.count()) === index + 1, {
        desc: `submitted task ${index + 1} to render`,
      })
    }
    const runsBefore = await (await fetch(`${be.base}/api/runs`)).json()
    assert.equal(runsBefore.length, 2, `expected two accepted runs, got ${runsBefore.length}`)

    // the persisted store itself: versioned key, versioned document, newest first
    const recallBlob = await page.evaluate(() =>
      window.localStorage.getItem('two-brothers.composerHistory.v1'),
    )
    assert.ok(recallBlob, 'accepted submissions were not persisted to the recall store')
    const recallDoc = JSON.parse(recallBlob)
    assert.equal(recallDoc.version, 1, 'the recall store must be versioned')
    assert.deepEqual(
      recallDoc.entries,
      [SECOND_TASK, FIRST_TASK],
      'the recall store must be newest-first and hold exactly the accepted tasks',
    )

    // -- single-line draft: Up recalls newest, Up again older; Down walks
    //    forward again and the final Down restores the draft byte-exactly
    await textarea.fill(UNSENT_DRAFT)
    await caretTo('end')
    await page.keyboard.press('ArrowUp')
    await waitFor(async () => (await textarea.inputValue()) === SECOND_TASK, {
      desc: 'ArrowUp to recall the newest accepted task',
    })
    await page.keyboard.press('ArrowUp')
    await waitFor(async () => (await textarea.inputValue()) === FIRST_TASK, {
      desc: 'ArrowUp to recall the older accepted task',
    })
    await page.keyboard.press('ArrowDown')
    await waitFor(async () => (await textarea.inputValue()) === SECOND_TASK, {
      desc: 'ArrowDown to walk forward to the newest task',
    })
    await page.keyboard.press('ArrowDown')
    await waitFor(async () => (await textarea.inputValue()) === UNSENT_DRAFT, {
      desc: 'ArrowDown past the newest entry to restore the unsent draft',
    })

    // -- fall-through fix: with a non-empty single-line draft and recall
    //    inactive, ArrowDown must not be consumed by the recall wiring; the
    //    textarea keeps its native caret movement and nothing is recalled
    await caretTo('start')
    await page.keyboard.press('ArrowDown')
    const afterInactiveDown = await textarea.evaluate((el) => ({
      start: el.selectionStart,
      end: el.selectionEnd,
      length: el.value.length,
    }))
    assert.equal(
      await textarea.inputValue(),
      UNSENT_DRAFT,
      'an inactive ArrowDown must not recall or rewrite the draft',
    )
    assert.deepEqual(
      [afterInactiveDown.start, afterInactiveDown.end],
      [afterInactiveDown.length, afterInactiveDown.length],
      'an inactive ArrowDown must fall through to the native caret-to-end movement',
    )

    // -- multiline drafts: Up is caret movement everywhere except the very start
    //    (real key path: Shift+Enter inserts the newline, not fill())
    await textarea.fill('')
    await textarea.focus()
    await page.keyboard.type('line one')
    await page.keyboard.press('Shift+Enter')
    await page.keyboard.type('line two')
    await waitFor(async () => (await textarea.inputValue()) === MULTILINE_DRAFT, {
      desc: 'Shift+Enter to build a two-line draft',
    })
    await caretTo('end')
    await page.keyboard.press('ArrowUp')
    await sleep(200)
    assert.equal(
      await textarea.inputValue(),
      MULTILINE_DRAFT,
      'ArrowUp at the end of a multiline draft must move the caret, not recall',
    )
    await caretTo(3) // inside the first line
    await page.keyboard.press('ArrowUp')
    await sleep(200)
    assert.equal(
      await textarea.inputValue(),
      MULTILINE_DRAFT,
      'ArrowUp inside a multiline draft must never recall',
    )
    await caretTo('start')
    await page.keyboard.press('ArrowUp')
    await waitFor(async () => (await textarea.inputValue()) === SECOND_TASK, {
      desc: 'ArrowUp at the absolute start of a multiline draft to recall',
    })
    await page.keyboard.press('ArrowDown')
    await waitFor(async () => (await textarea.inputValue()) === MULTILINE_DRAFT, {
      desc: 'ArrowDown to restore the multiline draft exactly',
    })

    // -- navigation is not a submission: no run, no operator block, no picker
    const runsAfter = await (await fetch(`${be.base}/api/runs`)).json()
    assert.equal(runsAfter.length, runsBefore.length, 'recall navigation must never submit a run')
    assert.equal(
      await operatorBubbles.count(),
      2,
      'recall navigation must not add or remove operator task messages',
    )
    assert.equal(
      await textarea.getAttribute('aria-expanded'),
      'false',
      'recall navigation must leave the mention picker collapsed',
    )
    assert.equal(await page.locator('.mention-picker').count(), 0, 'the mention picker stays closed')
    assert.equal(await textarea.isEnabled(), true, 'the composer must stay enabled during recall')
    // the drafts that were only ever recall stashes never reached the transcript
    const transcript = await page.locator('.chat-scroll').innerText()
    assert.ok(transcript.includes(FIRST_TASK), 'the first submitted task is in the transcript')
    assert.ok(transcript.includes(SECOND_TASK), 'the second submitted task is in the transcript')
    assert.ok(
      !transcript.includes(UNSENT_DRAFT) && !transcript.includes(MULTILINE_DRAFT),
      'a recalled or stashed draft must never become a submitted task',
    )

    // -- the history is persisted (versioned localStorage): a reload keeps the
    //    accepted tasks recallable
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    const sessionItem = page.locator('.session-item', { hasText: 'E2E recall session' }).first()
    await sessionItem.waitFor({ timeout: 10000 })
    await sessionItem.click()
    await waitFor(async () => (await operatorBubbles.count()) === 2, {
      desc: 'the recalled session transcript after a reload',
    })
    await textarea.fill('')
    await caretTo('end')
    await page.keyboard.press('ArrowUp')
    await waitFor(async () => (await textarea.inputValue()) === SECOND_TASK, {
      desc: 'the persisted recall history to survive a reload',
    })

    consoleGuard.assertClean()
    runner.pass('composer-recall')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- scenario: workspace tool-card preview --------------------------------------------
//
// A `workspace_list_dir` result is a JSON object the historical compact
// projection dropped entirely, so the web card showed only the tool name and
// status. The backend now emits an additive bounded `preview`; this scenario
// proves the card turns it into a keyboard-operable disclosure with plain-text
// rows (file/dir + name).

async function scenarioToolPreview(runner) {
  const FILE = 'e2e-preview-a.txt'
  const DIR = 'e2e-preview-dir'
  const wsDir = tmpDir('tb-e2e-ws-preview')
  const wsName = path.basename(wsDir)
  const be = await startBackend({ kind: 'fixture', scenario: 'list' })
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    fs.writeFileSync(path.join(wsDir, FILE), 'preview scenario file\n')
    fs.mkdirSync(path.join(wsDir, DIR))
    fs.writeFileSync(path.join(wsDir, DIR, 'nested.txt'), 'nested\n')

    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, 'E2E tool preview session')
    // Before any measured run there is no per-role split: the footer keeps the
    // merged-only shape (the additive rows are absent, never fabricated).
    assert.equal(
      await page.locator('.usage-roles').count(),
      0,
      'no Senior/Junior footer rows before a measured run',
    )
    await sendTask(page, 'List the workspace root', { mode: 'work' })
    await waitForRunEnd(page)

    // A completed run may fold its rows; expand the summary first when present.
    const fold = page.locator('.fold-toggle')
    if ((await fold.count()) > 0) await fold.first().click()

    const card = page.locator('.tool-activity', { hasText: 'workspace_list_dir' })
    await card.first().waitFor({ state: 'visible', timeout: 10000 })
    const target = card.first().locator('.tool-target')
    assert.equal((await target.innerText()).trim(), '.', 'the card still shows its target path')
    const toggle = card.first().locator('button.tool-toggle')
    await toggle.waitFor({ state: 'visible' })
    assert.equal(
      await toggle.getAttribute('aria-expanded'),
      'false',
      'the preview starts collapsed behind the details toggle',
    )
    const preview = card.first().locator('pre.tool-preview')
    await preview.waitFor({ state: 'attached' })
    assert.equal(await preview.isVisible(), false, 'a collapsed preview body is hidden')

    // A real button: click opens; Enter on the focused toggle reopens it.
    await toggle.click()
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
    await preview.waitFor({ state: 'visible' })
    const rows = await preview.innerText()
    assert.match(rows, new RegExp(`^file ${FILE}$`, 'm'), `missing file row: ${rows}`)
    assert.match(rows, new RegExp(`^dir ${DIR}$`, 'm'), `missing dir row: ${rows}`)
    await toggle.click()
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    await toggle.focus()
    await page.keyboard.press('Enter')
    assert.equal(
      await toggle.getAttribute('aria-expanded'),
      'true',
      'the toggle must be keyboard-operable',
    )
    await preview.waitFor({ state: 'visible' })

    // Vue interpolation only: the preview element has no child markup.
    assert.equal(await preview.locator('*').count(), 0, 'preview rows are plain text')

    // The preview never carries the whole listing beyond its backend cap and
    // the card summary counts its characters (non-zero size chip).
    assert.ok(rows.length <= 500, `preview must stay bounded (${rows.length} chars)`)
    const summary = card.first().locator('.tool-summary')
    assert.ok((await summary.count()) === 1, 'the preview size chip is present')

    // No raw protocol JSON leaks into the transcript.
    const transcript = await page.locator('.chat-scroll').innerText()
    assert.ok(!transcript.includes('{"v":1'), 'raw protocol JSON visible in chat')
    assert.ok(!transcript.includes('[[TASK]]'), 'raw [[TASK]] marker visible in chat')

    // -- additive Senior/Junior usage split (feat/usage-surfaces) -------------
    // The scripted provider reports role-distinct counters per call (Senior
    // 12/4 with a 6-token cache read, Junior 30/6 uncached), so the backend
    // attributes a real split. The footer must render exactly what the run
    // record carries — never the merged counters re-labelled per role.
    const sessionName = await sessionNameByTitle(be.base, 'E2E tool preview session')
    const runsBody = await (
      await fetch(`${be.base}/api/runs?session=${encodeURIComponent(sessionName)}`)
    ).json()
    const newest = [...runsBody].sort(
      (a, b) => (b.finished || b.created || 0) - (a.finished || a.created || 0),
    )[0]
    const split = newest?.usage_by_role
    assert.ok(split, 'the run record must carry the additive usage_by_role split')
    assert.ok(split.senior.model_calls > 0, 'the Senior made no attributed call')
    assert.ok(split.junior.model_calls > 0, 'the Junior made no attributed call')

    const fmt = (value) => Number(value).toLocaleString('en-US')
    const promptOf = (usage) => {
      const prompt = Number(usage.prompt_tokens)
      if (Number.isFinite(prompt) && prompt > 0) return Math.floor(prompt)
      return Math.floor(Number(usage.input_tokens) || 0)
    }
    const cacheOf = (usage) => {
      const prompt = promptOf(usage)
      const cached = Number(usage.cached_tokens) || 0
      if (prompt <= 0) return cached > 0 ? 100 : null
      return Math.min(100, Math.round((cached / prompt) * 100))
    }
    // Derived cache-miss display: prompt total minus cache reads (no wire field).
    const missOf = (usage) => Math.max(0, promptOf(usage) - (Number(usage.cached_tokens) || 0))
    const roleRows = page.locator('.usage-roles .usage-role')
    await waitFor(async () => (await roleRows.count()) === 2, {
      desc: 'the footer Senior/Junior usage rows',
    })
    assert.equal((await roleRows.nth(0).locator('.usage-role-name').innerText()).trim(), 'Senior')
    assert.equal((await roleRows.nth(1).locator('.usage-role-name').innerText()).trim(), 'Junior')
    const seniorText = (await roleRows.nth(0).innerText()).replace(/\s+/g, ' ').trim()
    const juniorText = (await roleRows.nth(1).innerText()).replace(/\s+/g, ' ').trim()
    const expectedSenior = `in ${fmt(promptOf(split.senior))} / out ${fmt(split.senior.output_tokens)} tok`
    const expectedJunior = `in ${fmt(promptOf(split.junior))} / out ${fmt(split.junior.output_tokens)} tok`
    assert.ok(
      seniorText.includes(expectedSenior),
      `Senior footer row does not match the record (${seniorText} vs ${expectedSenior})`,
    )
    assert.ok(
      juniorText.includes(expectedJunior),
      `Junior footer row does not match the record (${juniorText} vs ${expectedJunior})`,
    )
    // role-distinct fixture counters: the Senior reads its prompt cache, the
    // Junior does not — a merged percentage could not produce both values
    assert.equal(cacheOf(split.senior), 50, 'the scripted Senior cache read is 50%')
    assert.equal(cacheOf(split.junior), 0, 'the scripted Junior read no cache')
    assert.ok(seniorText.includes('cache 50%'), `Senior cache segment: ${seniorText}`)
    assert.ok(juniorText.includes('cache 0%'), `Junior cache segment: ${juniorText}`)
    // Derived cache-miss display: prompt minus cache reads, only for a role
    // that read the cache (Junior recorded none).
    assert.ok(
      seniorText.includes(`miss ${fmt(missOf(split.senior))} tok`),
      `Senior derived miss segment: ${seniorText}`,
    )
    assert.ok(!juniorText.includes('miss '), `Junior has no miss segment: ${juniorText}`)

    // -- additive per-role model identity (`feat/role-cost-surfaces`) --------
    // The scripted provider is a real OpenAI-compatible endpoint with the
    // fixture model ids, so the record carries each role's identity. Those
    // fixture models are deliberately unpriced, so the derived `cost_by_role`
    // must be absent and the rows must show no cost segment — the honest
    // absence path (priced display is unit-tested instead).
    assert.equal(split.senior.model, 'e2e-senior', 'the Senior identity is the fixture model')
    assert.equal(split.junior.model, 'e2e-junior', 'the Junior identity is the fixture model')
    assert.equal(split.senior.family, 'openai-compatible', 'the Senior wire family is carried')
    assert.equal(split.junior.family, 'openai-compatible', 'the Junior wire family is carried')
    assert.equal(
      'cost_by_role' in newest,
      false,
      'unpriced fixture models must not fabricate a per-role cost',
    )
    assert.ok(!seniorText.includes('cost '), `Senior row has no cost segment: ${seniorText}`)
    assert.ok(!juniorText.includes('cost '), `Junior row has no cost segment: ${juniorText}`)

    // The /status dialog shows the same split, one row per measured role.
    await page.locator('textarea.composer-input').fill('/')
    const statusOption = page.locator('.mention-option', { hasText: '/status' })
    await statusOption.waitFor({ state: 'visible' })
    await statusOption.click()
    const statusDialog = page.locator('.app-dialog', { hasText: 'Session status' })
    await statusDialog.waitFor({ state: 'visible' })
    for (const [role, usage] of [
      ['Senior', split.senior],
      ['Junior', split.junior],
    ]) {
      const row = statusDialog.locator('.status-row', { hasText: `${role} usage` })
      await row.waitFor({ state: 'visible' })
      const text = (await row.innerText()).replace(/\s+/g, ' ').trim()
      const expected = `in ${fmt(promptOf(usage))} / out ${fmt(usage.output_tokens)} tok`
      assert.ok(
        text.includes(expected),
        `${role} status row does not carry the split (${text} vs ${expected})`,
      )
      // Unpriced fixture models: no cost segment on the status row either.
      assert.ok(!text.includes('cost '), `${role} status row has no cost segment: ${text}`)
      if (role === 'Senior') {
        assert.ok(
          text.includes(`miss ${fmt(missOf(usage))} tok`),
          `Senior status row carries the derived miss count: ${text}`,
        )
      }
    }
    await page.keyboard.press('Escape')
    await statusDialog.waitFor({ state: 'hidden' })

    consoleGuard.assertClean()
    runner.pass('tool-preview')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: approval reason + preview ------------------------------------------------
//
// A delete approval carries the product's documented DELETE_APPROVAL_REASON:
// the pending card renders it verbatim (the backend emits the additive `reason`
// field on `approval_requested`), the resolved history card keeps the same text
// (the request reason survives Allow/Deny), the allow path removes the file, and
// no raw protocol marker leaks into the transcript.
//
// The same pending card carries the additive bounded preview (`detail`): its
// toggle is a real button (aria-expanded / aria-controls) that expands the
// unified diff as a plain-text <pre> and collapses it again. The deleted file's
// content contains literal HTML, which must survive as TEXT (no injection).

async function scenarioApprovalReason(runner) {
  const DELETE_FILE = 'e2e-approval-reason.txt'
  // Literal markup proves the preview is text-only: if it were parsed as HTML
  // an <img>/handler would appear in the DOM and the console guard would see it.
  const DELETE_CONTENT =
    'created by the E2E approval-reason scenario <img src=x onerror="window.__e2e_pwned=1">\n'
  const DELETE_REASON =
    'permanently removes the file from the workspace \u2014 deletion cannot be undone'
  const be = await startBackend({ kind: 'fixture', scenario: 'delete' })
  const wsDir = tmpDir('tb-e2e-ws-reason')
  const wsName = path.basename(wsDir)
  const deletePath = path.join(wsDir, DELETE_FILE)
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    // the target exists before the run, so the delete has something to remove
    fs.writeFileSync(deletePath, DELETE_CONTENT)
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, 'E2E approval reason session')

    await sendTask(page, `Delete ${DELETE_FILE} from the workspace`, { mode: 'work' })
    const dock = page.locator('.approval-dock')
    await dock.waitFor({ state: 'visible', timeout: 30000 })
    const card = dock.locator('article.approval')
    await card.waitFor({ state: 'visible' })
    // the documented reason text, rendered verbatim on the pending card
    const reason = card.locator('.approval-reason')
    await reason.waitFor({ state: 'visible' })
    assert.equal((await reason.innerText()).trim(), DELETE_REASON)
    // The card renders the normalized action label ("delete"), not the tool name,
    // plus the workspace-relative target.
    const bodyText = (await card.locator('.approval-body').innerText()).replace(/\s+/g, ' ').trim()
    assert.match(
      bodyText,
      /^action delete target e2e-approval-reason\.txt$/i,
      `unexpected approval card body: ${bodyText}`,
    )
    // the pending timeline duplicate stays suppressed in favour of the dock
    assert.equal(await page.locator('article.approval', { hasText: 'awaiting you' }).count(), 1)

    // -- additive approval preview: a real toggle + a plain-text <pre> ----------
    // Collapsed by default; the toggle owns aria-expanded and points at the
    // <pre> it controls; expanding shows the diff as text, collapsing hides it.
    const previewToggle = card.locator('button.approval-preview-toggle')
    await previewToggle.waitFor({ state: 'visible' })
    const previewLabel = previewToggle.locator('.approval-preview-label')
    assert.equal(
      await previewToggle.getAttribute('aria-expanded'),
      'false',
      'the preview starts collapsed',
    )
    assert.equal((await previewLabel.innerText()).trim(), 'Preview the change')
    assert.equal(
      (await previewToggle.locator('.approval-preview-counts').innerText()).trim(),
      '+0 -1',
      'a removed-only diff reports +0 -1',
    )
    const previewId = await previewToggle.getAttribute('aria-controls')
    assert.ok(
      previewId !== null && /^approval-preview-[A-Za-z0-9_-]+$/.test(previewId),
      `the toggle must control a stable preview id (got ${previewId})`,
    )
    const preview = card.locator(`#${previewId}`)
    assert.equal(await preview.count(), 1, 'the controlled preview body must exist')
    assert.equal(await preview.isVisible(), false, 'a collapsed preview body is hidden')
    assert.ok(
      ((await preview.textContent()) ?? '').includes(
        '-created by the E2E approval-reason scenario <img src=x',
      ),
      'the collapsed body already carries the diff text',
    )

    await previewToggle.click()
    assert.equal(await previewToggle.getAttribute('aria-expanded'), 'true')
    assert.equal((await previewLabel.innerText()).trim(), 'Hide preview')
    await preview.waitFor({ state: 'visible' })
    const previewText = await preview.innerText()
    assert.ok(previewText.includes('--- a/e2e-approval-reason.txt'), `missing diff header: ${previewText}`)
    assert.ok(previewText.includes('+++ b/e2e-approval-reason.txt'), 'missing diff header')
    assert.ok(
      previewText.includes(
        '-created by the E2E approval-reason scenario <img src=x onerror="window.__e2e_pwned=1">',
      ),
      'the removed line must render as text',
    )
    // The diff is interpolated into the <pre> as text (Vue escapes text nodes):
    // the markup stays literal, no node is created and no handler can run.
    const previewHtml = await preview.evaluate((el) => el.innerHTML)
    assert.ok(previewHtml.includes('&lt;img src=x'), 'the diff must be escaped text, not markup')
    assert.equal(await preview.locator('img').count(), 0, 'diff markup must never become a DOM node')
    assert.equal(
      await page.evaluate(() => window.__e2e_pwned ?? null),
      null,
      'no injected handler may run',
    )

    await previewToggle.click()
    assert.equal(await previewToggle.getAttribute('aria-expanded'), 'false')
    assert.equal((await previewLabel.innerText()).trim(), 'Preview the change')
    await preview.waitFor({ state: 'hidden' })

    await dock.locator('button.approval-btn', { hasText: 'Allow once' }).click()
    await waitForRunEnd(page)
    assert.equal(fs.existsSync(deletePath), false, 'the approved delete did not remove the file')
    // The resolved history card keeps the allowed state AND the same verbatim
    // reason text the operator approved (the request reason survives Allow/Deny;
    // a cancellation reason wins when one is present).
    await waitFor(
      async () =>
        (await page.locator('article.approval .approval-status.approval-allowed').count()) >= 1,
      { desc: 'the resolved (allowed) approval card in history' },
    )
    const note = page.locator('article.approval .approval-note')
    await note.first().waitFor({ state: 'visible', timeout: 10000 })
    assert.equal((await note.first().innerText()).trim(), DELETE_REASON)
    // A resolved card no longer needs the pending-only preview surface.
    assert.equal(
      await page.locator('article.approval .approval-preview').count(),
      0,
      'the resolved history card drops the pending-only preview',
    )

    // no raw protocol marker or JSON leaks into the visible transcript
    const transcript = await page.locator('.chat-scroll').innerText()
    assert.ok(!transcript.includes('{"v":1'), 'raw protocol JSON visible in chat')
    assert.ok(!transcript.includes('[[TASK]]'), 'raw [[TASK]] marker visible in chat')
    assert.ok(
      !transcript.includes('[[REPAIR_REQUEST]]'),
      'raw [[REPAIR_REQUEST]] marker visible in chat',
    )

    consoleGuard.assertClean()
    runner.pass('approval-reason')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: workspace drag-and-drop reorder ---------------------------------
//
// Three registered workspaces (created through the API) plus two sessions make
// the sidebar render workspace group headers. Dragging a group by its dedicated
// handle (native HTML5 drag events, dispatched deterministically here) reorders
// the sidebar optimistically and persists through PUT /api/workspaces/order;
// the drop must not select a session or change the workspace filter, a plain
// header click still collapses/expands the group, a plain row click still
// selects a session, and the actions-menu Move up/down fallback still works.

async function scenarioWorkspaceDrag(runner) {
  const be = await startBackend({ kind: 'mock' })
  const wsDirs = [
    tmpDir('tb-e2e-ws-drag-a'),
    tmpDir('tb-e2e-ws-drag-b'),
    tmpDir('tb-e2e-ws-drag-c'),
  ]
  const names = wsDirs.map((dir) => path.basename(dir))
  const FIRST = names[0]
  const SECOND = names[1]
  const THIRD = names[2]
  const SESSION_ONE = 'E2E workspace drag session'
  const SESSION_TWO = 'E2E workspace drag second'
  const { context, page, consoleGuard } = await newScenarioPage()
  const groupByLabel = (label) =>
    page.locator('.session-group').filter({ has: page.locator(`.group-label:text-is("${label}")`) })
  const sidebarOrder = async () =>
    (await page.locator('.session-group .group-label').allInnerTexts())
      .map((label) => label.trim())
      .filter((label) => names.includes(label))
  const workspaceOrder = async () => {
    const list = await apiCall(be.base, 'GET', '/api/workspaces')
    assert.equal(list.status, 200, `GET /api/workspaces -> HTTP ${list.status}`)
    return (list.json ?? []).map((workspace) => workspace.name).filter((name) => names.includes(name))
  }
  try {
    for (const [index, dir] of wsDirs.entries()) {
      const created = await apiCall(be.base, 'POST', '/api/workspaces', {
        path: dir,
        name: names[index],
      })
      assert.equal(created.status, 201, `POST /api/workspaces -> HTTP ${created.status}`)
    }

    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    // Sessions are what makes the sidebar render its groups (otherwise it shows
    // the empty state); both stay unassigned so every workspace group is empty.
    await createSession(page, SESSION_ONE)
    await createSession(page, SESSION_TWO)
    await waitFor(async () => (await sidebarOrder()).length === names.length, {
      desc: 'three workspace group headers in the sidebar',
    })
    assert.deepEqual(await sidebarOrder(), names, 'the initial sidebar order is the API order')
    const filter = page.locator('select[title="Filter sessions by workspace"]')
    assert.equal(await filter.inputValue(), 'all')
    await waitFor(
      async () => (await page.locator('.chat-title').innerText()).trim() === SESSION_TWO,
      { desc: 'the newest session selected after creation' },
    )
    const titleBefore = (await page.locator('.chat-title').innerText()).trim()

    // -- drag the first group before the third ------------------------------
    const source = groupByLabel(FIRST)
    const target = groupByLabel(THIRD)
    const handle = source.locator('.group-drag-handle')
    const targetHeading = target.locator('.group-heading')
    await handle.waitFor({ state: 'attached' })
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
    const targetBox = await targetHeading.boundingBox()
    assert.ok(targetBox, 'the third group header has a bounding box')

    await handle.dispatchEvent('dragstart', { dataTransfer })
    await waitFor(
      async () => ((await source.getAttribute('class')) ?? '').includes('is-dragging'),
      { desc: 'drag source marked while dragging' },
    )
    await targetHeading.dispatchEvent('dragover', {
      dataTransfer,
      clientX: targetBox.x + 8,
      clientY: targetBox.y + 2,
    })
    await waitFor(
      async () => ((await target.getAttribute('class')) ?? '').includes('is-drop-before'),
      { desc: 'honest drop indicator above the target group' },
    )
    await targetHeading.dispatchEvent('drop', {
      dataTransfer,
      clientX: targetBox.x + 8,
      clientY: targetBox.y + 2,
    })
    await handle.dispatchEvent('dragend', { dataTransfer })

    await waitFor(
      async () => JSON.stringify(await sidebarOrder()) === JSON.stringify([SECOND, FIRST, THIRD]),
      { desc: 'optimistic sidebar order after the drop' },
    )
    // The sidebar updates optimistically before the PUT resolves; poll the API
    // so a slow backend cannot race this assertion.
    await waitFor(
      async () => JSON.stringify(await workspaceOrder()) === JSON.stringify([SECOND, FIRST, THIRD]),
      { desc: 'the persisted API order after the drop' },
    )
    assert.deepEqual(await workspaceOrder(), [SECOND, FIRST, THIRD], 'the drop persisted via the API')
    assert.ok(
      !((await source.getAttribute('class')) ?? '').includes('is-dragging'),
      'the drag source state is cleared after the drop',
    )
    assert.ok(
      !((await target.getAttribute('class')) ?? '').includes('is-drop'),
      'the drop indicator is cleared after the drop',
    )

    // The drop is a reorder, never a navigation or a filter change.
    assert.equal(await filter.inputValue(), 'all', 'the drop must not change the workspace filter')
    assert.equal(
      (await page.locator('.chat-title').innerText()).trim(),
      titleBefore,
      'the drop must not select a different session',
    )

    // -- plain clicks keep working after a drag -----------------------------
    const firstToggle = groupByLabel(SECOND).locator('.group-toggle')
    await firstToggle.click()
    assert.equal(await firstToggle.getAttribute('aria-expanded'), 'false', 'header click collapses')
    await firstToggle.click()
    assert.equal(await firstToggle.getAttribute('aria-expanded'), 'true', 'header click expands')
    assert.deepEqual(
      await sidebarOrder(),
      [SECOND, FIRST, THIRD],
      'collapsing/expanding never reorders',
    )

    const firstSessionRow = page
      .locator('.session-row')
      .filter({ has: page.locator(`.session-title:text-is("${SESSION_ONE}")`) })
      .locator('.session-item')
    await firstSessionRow.click()
    await waitFor(
      async () => (await page.locator('.chat-title').innerText()).trim() === SESSION_ONE,
      { desc: 'a plain session-row click selects that session' },
    )

    // -- the workspace filter still works ----------------------------------
    await selectWorkspaceFilter(page, SECOND)
    await waitFor(async () => (await filter.inputValue()) !== 'all', {
      desc: 'the workspace filter selection',
    })
    // The filter narrows the sidebar to one workspace; drag handles belong to
    // the unfiltered multi-workspace list only, so none must remain.
    assert.equal(
      await page.locator('.group-drag-handle').count(),
      0,
      'dragging is disabled while filtering one workspace',
    )
    await filter.selectOption('all')
    await waitFor(async () => (await sidebarOrder()).length === names.length, {
      desc: 'the full workspace list after clearing the filter',
    })

    // -- the actions-menu fallback still reorders (keyboard path) ----------
    const firstGroup = groupByLabel(SECOND)
    await firstGroup.locator('.group-heading').hover()
    await firstGroup.locator('.group-menu-trigger').click()
    const menu = page.locator('.group-menu')
    await menu.waitFor({ state: 'visible' })
    assert.equal(
      await menu.locator('button[aria-label="Move workspace up"]').isDisabled(),
      true,
      'Move up is disabled for the first workspace',
    )
    assert.equal(
      await menu.locator('button[aria-label="Move workspace down"]').isDisabled(),
      false,
      'Move down is available for the first workspace',
    )
    await menu.locator('button[aria-label="Move workspace down"]').click()
    await waitFor(
      async () => JSON.stringify(await sidebarOrder()) === JSON.stringify(names),
      { desc: 'menu Move down restores the original order' },
    )
    assert.deepEqual(await workspaceOrder(), names, 'the menu fallback persisted via the API')

    consoleGuard.assertClean()
    runner.pass('workspace-drag')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    for (const dir of wsDirs) rmTree(dir)
    rmTree(be.dir)
  }
}

// -- scenario: workspace system folder picker ----------------------------------
//
// The OS folder dialog cannot be opened in CI, so the scenario intercepts
// POST /api/fs/pick-directory with Playwright route fulfillment and proves the
// WorkspaceFinder UI uses the endpoint, handles cancel, handles an unsupported
// platform, and selects/adds a workspace from the returned path.

async function scenarioWorkspaceSystemPicker(runner) {
  const be = await startBackend({ kind: 'mock' })
  const { context, page, consoleGuard } = await newScenarioPage()
  const pickedDir = tmpDir('tb-e2e-ws-system-picker')
  fs.mkdirSync(pickedDir, { recursive: true })
  const requests = []
  const plan = []
  const routePattern = '**/api/fs/pick-directory'
  const handler = async (route) => {
    const req = route.request()
    let body = null
    try {
      body = req.postDataJSON()
    } catch {
      body = req.postData()
    }
    requests.push({ method: req.method(), body })
    const next = plan.shift()
    if (!next) {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ detail: 'unexpected pick-directory request' }),
      })
      return
    }
    if (next.status && next.status !== 200) {
      await route.fulfill({
        status: next.status,
        contentType: 'application/json',
        body: JSON.stringify(next.body ?? {}),
      })
      return
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(next.body ?? {}),
    })
  }
  await page.route(routePattern, handler)

  const openAddWorkspaceDialog = async () => {
    await page.click('button[aria-label="Add workspace"]')
    const dialog = page.locator('[role="dialog"][aria-label="Add workspace"]')
    await dialog.waitFor({ state: 'visible' })
    return dialog
  }

  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    const dialog = await openAddWorkspaceDialog()

    // Phase 1 — cancel: no selection, path unchanged, confirm stays disabled.
    const pathBeforeCancel = (await dialog.locator('.wsf-current-path').innerText()).trim()
    assert.ok(pathBeforeCancel.length > 0, 'the finder must show a current path before picking')
    const expectedInitialBody =
      pathBeforeCancel && pathBeforeCancel !== 'Choose a drive' ? { initial_path: pathBeforeCancel } : {}
    plan.push({ body: { cancelled: true } })
    await dialog.locator('.wsf-system-pick').click()
    await waitFor(
      async () => (await dialog.locator('.wsf-system-notice').innerText()).trim() === 'No folder selected.',
      { desc: 'cancel notice after system picker cancel' },
    )
    assert.equal(requests.length, 1, 'cancel phase should issue one pick-directory request')
    assert.equal(requests[0].method, 'POST')
    assert.deepEqual(
      requests[0].body,
      expectedInitialBody,
      'cancel pick request should carry the current initial path',
    )
    const pathAfterCancel = (await dialog.locator('.wsf-current-path').innerText()).trim()
    assert.equal(pathAfterCancel, pathBeforeCancel, 'cancel must not change the current path')
    assert.equal(
      await dialog.getByRole('button', { name: 'Add workspace', exact: true }).isDisabled(),
      true,
      'Add workspace must remain disabled when no folder was selected',
    )

    // Phase 2 — success: selects returned path, enables confirm, adds workspace.
    plan.push({ body: { path: pickedDir } })
    await dialog.locator('.wsf-system-pick').click()
    await waitFor(
      async () => (await dialog.locator('.wsf-current-path').innerText()).trim() === pickedDir,
      { desc: 'picked path to become the current path' },
    )
    await waitFor(
      async () => (await dialog.locator('.wsf-system-notice').innerText()).includes('Selected with the system dialog'),
      { desc: 'success notice after system picker selection' },
    )
    assert.equal(requests.length, 2, 'success phase should issue a second pick-directory request')
    assert.equal(requests[1].method, 'POST')
    assert.deepEqual(
      requests[1].body,
      expectedInitialBody,
      'success pick request should carry the initial path current before the pick',
    )
    assert.equal(
      await dialog.getByRole('button', { name: 'Add workspace', exact: true }).isDisabled(),
      false,
      'Add workspace must be enabled after a successful system pick',
    )

    await dialog.getByRole('button', { name: 'Add workspace', exact: true }).click()
    await dialog.waitFor({ state: 'hidden', timeout: 10000 })
    const pickedName = path.basename(pickedDir)
    await waitFor(
      async () => (await workspaceOptions(page)).includes(pickedName),
      { desc: `workspace filter to include "${pickedName}"` },
    )
    const workspaces = await apiCall(be.base, 'GET', '/api/workspaces')
    assert.equal(workspaces.status, 200, `GET /api/workspaces -> HTTP ${workspaces.status}`)
    assert.ok(
      (workspaces.json ?? []).some((workspace) => workspace.path === pickedDir),
      'GET /api/workspaces must contain the picked path',
    )
    await page.unroute(routePattern, handler)

    // Phase 2b — cancel a pending system dialog: while the dialog is open the
    // finder offers a Cancel action that aborts it on the server instead of
    // waiting for the dialog to close (or the 4-minute timeout).
    const cancelRoutePattern = '**/api/fs/pick-directory/cancel'
    const cancelRequests = []
    let releasePick = null
    const pickRelease = new Promise((resolve) => {
      releasePick = resolve
    })
    let pickSettled = false
    await page.route(cancelRoutePattern, async (route) => {
      const req = route.request()
      cancelRequests.push({ method: req.method(), body: req.postData() })
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ cancelled: true }),
      })
    })
    await page.route(routePattern, async (route) => {
      requests.push({ method: route.request().method(), body: null })
      // Stay pending until the test releases it: the real backend would be
      // blocked on the OS dialog here.
      await pickRelease
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ cancelled: true }),
      })
      pickSettled = true
    })
    const workspacesBeforeCancel = await apiCall(be.base, 'GET', '/api/workspaces')
    const cancelDialog = await openAddWorkspaceDialog()
    const pathBeforeCancelPick = (
      await cancelDialog.locator('.wsf-current-path').innerText()
    ).trim()
    await cancelDialog.locator('.wsf-system-pick').click()
    await cancelDialog.locator('.wsf-system-cancel').waitFor({ state: 'visible' })
    assert.equal(
      (await cancelDialog.locator('.wsf-system-cancel').innerText()).trim(),
      'Cancel the system folder dialog',
      'the pending dialog must offer the cancel action',
    )
    await waitFor(
      async () =>
        await cancelDialog
          .locator('.wsf-system-cancel')
          .evaluate((el) => el === document.activeElement),
      { desc: 'Cancel action to receive focus while the system dialog is pending' },
    )
    await cancelDialog.locator('.wsf-system-cancel').click()
    await waitFor(
      async () =>
        (await cancelDialog.locator('.wsf-system-notice').innerText()).trim() ===
        'System folder dialog cancelled.',
      { desc: 'cancel notice after cancelling the system dialog' },
    )
    assert.equal(cancelRequests.length, 1, 'cancel must issue exactly one cancel request')
    assert.equal(cancelRequests[0].method, 'POST')
    // Release the pending pick: its late result must be ignored by the stale
    // pick token, not applied as a selection.
    releasePick()
    await waitFor(async () => pickSettled, { desc: 'pending pick response to settle' })
    await page.waitForTimeout(50)
    assert.equal(
      (await cancelDialog.locator('.wsf-system-notice').innerText()).trim(),
      'System folder dialog cancelled.',
      'a late pick result must not overwrite the cancel notice',
    )
    assert.equal(
      (await cancelDialog.locator('.wsf-current-path').innerText()).trim(),
      pathBeforeCancelPick,
      'cancelling must keep the current folder',
    )
    assert.equal(
      await cancelDialog.getByRole('button', { name: 'Add workspace', exact: true }).isDisabled(),
      true,
      'Add workspace must stay disabled after a cancelled system dialog',
    )
    const workspacesAfterCancel = await apiCall(be.base, 'GET', '/api/workspaces')
    assert.deepEqual(
      workspacesAfterCancel.json,
      workspacesBeforeCancel.json,
      'cancelling the system dialog must not change the workspace list',
    )
    await cancelDialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await cancelDialog.waitFor({ state: 'hidden', timeout: 10000 })
    await page.unroute(cancelRoutePattern)
    await page.unroute(routePattern)

    // Phase 3 — unsupported: 501 shows notice, in-app controls still work.
    await page.route(routePattern, async (route) => {
      const req = route.request()
      let body = null
      try {
        body = req.postDataJSON()
      } catch {
        body = req.postData()
      }
      requests.push({ method: req.method(), body })
      await route.fulfill({
        status: 501,
        contentType: 'application/json',
        body: JSON.stringify({ detail: 'the system folder dialog is not available on this platform' }),
      })
    })
    const dialog2 = await openAddWorkspaceDialog()
    await dialog2.locator('.wsf-system-pick').click()
    await waitFor(
      async () => (await dialog2.locator('.wsf-system-notice').innerText()).includes('not available here'),
      { desc: 'unsupported notice after 501 response' },
    )
    await dialog2.locator('button[aria-label="Edit path"]').waitFor({ state: 'visible' })
    assert.equal(
      await dialog2.locator('button[aria-label="Edit path"]').isVisible(),
      true,
      'in-app path controls must remain usable after a 501',
    )
    await dialog2.getByRole('button', { name: 'Cancel', exact: true }).click()
    await dialog2.waitFor({ state: 'hidden', timeout: 10000 })
    await page.unroute(routePattern)

    consoleGuard.assertClean([/Failed to load resource/])
    runner.pass('workspace-system-picker')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(pickedDir)
    rmTree(be.dir)
  }
}

// -- scenario: persisted reasoning replay ----------------------------------------------
//
// The backend persists the model's streamed thinking as ONE bounded `reasoning`
// runtime event per provider call (runtime sidecar); the web never maps a live
// reasoning event into the transcript, it replays those persisted records as
// collapsed "Thinking · replayed" disclosure rows on a session load.
//
// This scenario drives the real streaming path: the web always requests
// `stream_tokens: true`, so the backend's provider calls opt into streaming and
// the scripted fixture answers the marked task with genuine SSE
// `delta.reasoning_content` chunks before the reply content. It then verifies
// the sidecar records via the API, reloads the page and asserts the replay
// contract: rows collapsed by default, an expanded row is plain sanitized text
// (literal HTML-looking reasoning never becomes markup), the over-long record is
// clipped with the honest marker, and a plain (non-streaming) reply in the same
// fixture process produces no replay row at all.

async function scenarioReasoningReplay(runner) {
  // Keep the prose markers in sync with fixtures/scripted-server.mjs.
  const REASONING_SESSION = 'E2E reasoning replay session'
  const PLAIN_SESSION = 'E2E plain reply session'
  const REASONING_TASK = 'Reasoning replay: e2e-reasoning explain the decision'
  const PLAIN_TASK = 'Plain reply: no scripted thinking should exist here'
  const HTML_PROBE = 'window.__e2e_reasoning_pwned'
  const LONG_HEAD = 'LONG_REASONING_HEAD'
  const LONG_TAIL = 'LONG_REASONING_TAIL'
  const CLIPPED_COPY = 'This reasoning was clipped for length.'
  const be = await startBackend({ kind: 'fixture', scenario: 'reasoning' })
  const { context, page, consoleGuard } = await newScenarioPage()

  /** The persisted runtime sidecar events for one session title. */
  const runtimeEventsOf = async (title) => {
    const name = await sessionNameByTitle(be.base, title)
    const response = await apiCall(
      be.base,
      'GET',
      `/api/sessions/${encodeURIComponent(name)}/events`,
    )
    assert.equal(response.status, 200, `GET session runtime events -> HTTP ${response.status}`)
    return response.json?.events ?? []
  }

  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    // -- 1. the marked task runs against the real SSE streaming path ----------
    await createSession(page, REASONING_SESSION)
    await sendTask(page, REASONING_TASK)
    await waitForRunEnd(page)

    const reasoningEvents = await waitFor(
      async () => {
        const events = (await runtimeEventsOf(REASONING_SESSION)).filter(
          (event) => event.type === 'reasoning',
        )
        return events.length > 0 ? events : null
      },
      { desc: 'bounded reasoning runtime events in the session sidecar' },
    )
    // one record per provider call: consult, proposal, review, decision
    assert.ok(
      reasoningEvents.length >= 4,
      `expected one reasoning record per node call, got ${reasoningEvents.length}`,
    )
    for (const event of reasoningEvents) {
      assert.ok(
        event.role === 'senior' || event.role === 'junior',
        `reasoning record role: ${JSON.stringify(event.role)}`,
      )
      assert.equal(typeof event.kind, 'string', 'reasoning records must name the node kind')
      assert.equal(typeof event.text, 'string', 'reasoning records must carry text')
      assert.equal(
        typeof event.truncated,
        'boolean',
        'reasoning records must carry the truncation flag',
      )
      assert.equal(typeof event.run_id, 'string', 'reasoning records must carry their run id')
      assert.equal(typeof event.at, 'number', 'reasoning records must carry an epoch time')
    }
    // the streamed consult thinking was persisted and sanitized (ANSI + control
    // bytes stripped by the backend; the HTML-looking text survives as text)
    const consultReasoning = reasoningEvents.find((event) => event.kind === 'consult')
    assert.ok(consultReasoning, 'no reasoning record for the senior consult call')
    assert.equal(consultReasoning.role, 'senior')
    assert.equal(consultReasoning.truncated, false, 'the short consult reasoning is not clipped')
    assert.ok(
      consultReasoning.text.includes(HTML_PROBE),
      'the streamed reasoning text was not persisted',
    )
    assert.ok(!consultReasoning.text.includes('\u001b'), 'ANSI escapes must be stripped')
    assert.ok(
      !/[\u0000-\u0008\u000b-\u001f]/.test(consultReasoning.text),
      'control bytes must be stripped',
    )
    // the over-long proposal thinking was bounded head+tail and flagged
    const boundedReasoning = reasoningEvents.find((event) => event.kind === 'proposal')
    assert.ok(boundedReasoning, 'no reasoning record for the junior proposal call')
    assert.equal(boundedReasoning.role, 'junior')
    assert.equal(
      boundedReasoning.truncated,
      true,
      'the over-long reasoning must be flagged truncated',
    )
    assert.ok(
      boundedReasoning.text.includes(LONG_HEAD) && boundedReasoning.text.includes(LONG_TAIL),
      'the bounded record must keep its head and tail',
    )
    assert.match(
      boundedReasoning.text,
      /\[truncated \d+ chars\]/,
      'the bounded record must carry the documented truncation marker',
    )
    assert.ok(
      boundedReasoning.text.length <= 10_200,
      `the persisted reasoning must stay bounded (got ${boundedReasoning.text.length} chars)`,
    )

    // -- 2. a plain reply (JSON fixture path, no thinking deltas) persists none
    await createSession(page, PLAIN_SESSION)
    await sendTask(page, PLAIN_TASK)
    await waitForRunEnd(page)
    // Two phases, because the old single 15 s wait conflated two failures.
    // (a) The run must APPEAR in this session's sidecar. A run writes its
    // `run_status` event at submission, so an empty sidecar means the run was
    // not registered here at all — the session-switch race fixed in
    // createSession() used to send it to the previous session, and the wait
    // then timed out exactly like a slow run (the base c445eee signature).
    await waitFor(
      async () => (await runtimeEventsOf(PLAIN_SESSION)).length > 0,
      { desc: 'the plain session run to appear in its runtime sidecar' },
    )
    // (b) The terminal event must then land. This is still the real contract:
    // a failed/cancelled run also writes `run_end`; only a missing or never
    // terminal run fails. Kept at 15 s — the observed failure was a run in the
    // wrong session, never a run that needed more time.
    const plainEvents = await waitFor(
      async () => {
        const events = await runtimeEventsOf(PLAIN_SESSION)
        return events.some((event) => event.type === 'run_end') ? events : null
      },
      { desc: 'the plain session runtime sidecar to reach run_end' },
    )
    assert.equal(
      plainEvents.filter((event) => event.type === 'reasoning').length,
      0,
      'a non-streaming/plain reply must persist no reasoning record',
    )

    // -- 3. reload: persisted records replay as collapsed disclosure rows -----
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    const reasoningItem = page.locator('.session-item', { hasText: REASONING_SESSION }).first()
    await reasoningItem.waitFor({ timeout: 10000 })
    await reasoningItem.click()
    await page.locator('.chat-scroll').waitFor({ state: 'visible' })
    const rows = page.locator('.reasoning-row')
    await waitFor(async () => (await rows.count()) === reasoningEvents.length, {
      desc: `${reasoningEvents.length} replayed reasoning rows after the reload`,
    })
    for (let index = 0; index < reasoningEvents.length; index += 1) {
      const row = rows.nth(index)
      const head = row.locator('button.stream-thinking-head')
      const label = (await row.locator('.stream-thinking-label').innerText())
        .replace(/\s+/g, ' ')
        .trim()
      assert.ok(
        label.startsWith('Thinking · replayed'),
        `unexpected replayed-row label: ${label}`,
      )
      assert.match(label, /(Senior|Junior)$/, `the replayed row must name its role: ${label}`)
      assert.equal(
        await head.getAttribute('aria-expanded'),
        'false',
        'a replayed reasoning row starts collapsed',
      )
      const body = row.locator('.stream-thinking-body')
      assert.equal(await body.isVisible(), false, 'a collapsed reasoning body is hidden')
      assert.equal(
        await body.getAttribute('id'),
        await head.getAttribute('aria-controls'),
        'the disclosure aria-controls must point at its body',
      )
    }

    // locate the two scripted records by their distinctive text
    const bodyTexts = []
    for (let index = 0; index < reasoningEvents.length; index += 1) {
      bodyTexts.push((await rows.nth(index).locator('.stream-thinking-body').textContent()) ?? '')
    }
    const htmlRowIndex = bodyTexts.findIndex((text) => text.includes(HTML_PROBE))
    const clippedRowIndex = bodyTexts.findIndex((text) => text.includes(LONG_HEAD))
    assert.ok(htmlRowIndex >= 0, 'no replayed row carries the persisted consult reasoning')
    assert.ok(clippedRowIndex >= 0, 'no replayed row carries the bounded long reasoning')

    // expanding is plain text only: Vue escapes the literal markup, no node or
    // handler can be created by reasoning content
    const htmlRow = rows.nth(htmlRowIndex)
    assert.equal(
      await htmlRow.locator('.stream-clipped').count(),
      0,
      'short reasoning is not marked clipped',
    )
    const htmlHead = htmlRow.locator('button.stream-thinking-head')
    await htmlHead.click()
    assert.equal(await htmlHead.getAttribute('aria-expanded'), 'true', 'the row expands')
    const htmlBody = htmlRow.locator('.stream-thinking-body')
    await htmlBody.waitFor({ state: 'visible' })
    const htmlText = await htmlBody.innerText()
    assert.ok(
      htmlText.includes(HTML_PROBE),
      `the expanded row must show the persisted reasoning: ${htmlText}`,
    )
    assert.ok(
      htmlText.includes('<img src=x onerror='),
      'HTML-looking reasoning must stay literal text',
    )
    const htmlMarkup = await htmlBody.evaluate((el) => el.innerHTML)
    assert.ok(htmlMarkup.includes('&lt;img src=x'), 'the reasoning body must be escaped text')
    assert.equal(await htmlRow.locator('img').count(), 0, 'reasoning must never create a DOM node')
    assert.equal(
      await page.evaluate(() => window.__e2e_reasoning_pwned ?? null),
      null,
      'no injected handler may run',
    )

    // the over-long record is clipped with the documented honest marker
    const clippedRow = rows.nth(clippedRowIndex)
    const clippedNote = clippedRow.locator('.stream-clipped')
    await clippedNote.waitFor({ state: 'visible' })
    assert.equal((await clippedNote.innerText()).trim(), CLIPPED_COPY)
    const clippedHead = clippedRow.locator('button.stream-thinking-head')
    await clippedHead.click()
    assert.equal(await clippedHead.getAttribute('aria-expanded'), 'true')
    const clippedBody = clippedRow.locator('.stream-thinking-body')
    await clippedBody.waitFor({ state: 'visible' })
    const clippedText = await clippedBody.innerText()
    assert.ok(
      clippedText.includes(LONG_HEAD) && clippedText.includes(LONG_TAIL),
      'the replayed bounded text keeps its head and tail',
    )
    assert.match(
      clippedText,
      /\[truncated \d+ chars\]/,
      'the replayed text carries the truncation marker',
    )
    assert.ok(
      clippedText.length < 11_000,
      `the replayed reasoning must stay bounded (got ${clippedText.length} chars)`,
    )

    // -- 4. a session without reasoning events renders no replay row ----------
    const plainItem = page.locator('.session-item', { hasText: PLAIN_SESSION }).first()
    await plainItem.click()
    await waitFor(
      async () => (await page.locator('.chat-title').innerText()).trim() === PLAIN_SESSION,
      { desc: 'the plain session to load after the reload' },
    )
    await waitFor(async () => (await page.locator('.reasoning-row').count()) === 0, {
      desc: 'no replayed reasoning row for a session without reasoning events',
    })

    consoleGuard.assertClean()
    runner.pass('reasoning-replay')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- scenario: cooperation surfaces (fork / rewind / undo / steering) -----------------
//
// One scripted fixture process covers the wave-23 operator surfaces that have
// server and web-unit coverage but no browser scenario:
//
//   undo       run 1 writes `e2e-undo-marker.txt` through the real approval
//              broker; "Undo file changes…" previews it as a file the run
//              created and applying the preview deletes it;
//   fork       the session row's "Fork session…" copies the whole two-turn
//              conversation into a new row, opens it, and leaves the source
//              session file byte-identical;
//   rewind     the fork's second operator bubble opens the destructive
//              confirmation; applying it drops that turn (and everything
//              after it) from both the visible transcript and the session file;
//   steering   a slow, still-running work run exposes "Steer run"; a rejected
//              POST keeps the draft intact, an accepted Alt+Enter POST clears
//              it and reports the honest "queued for the next step" notice.
//
// Every applied surface is asserted through both the UI and the persisted API
// state, and the steer acceptance is the backend's real 200 (the one synthetic
// response is the deliberate 409 that proves a rejected draft is preserved).
// -- scenario: real auto mode + Senior solo decision ---------------------------
//
// The scripted `auto-solo` fixture answers the senior routing call with the
// solo route and the solo decision call with the decision payload; the junior
// is never called. The browser asserts the honest route activity, the
// highlighted decision, the absence of junior rows, the truthful composer Auto
// copy, and the additive record fields (mode stays the REQUESTED "auto").

async function scenarioAutoSolo(runner) {
  const SESSION = 'E2E auto solo'
  const TASK = 'Explain the trade-offs of a dual-write migration'
  const ROUTE_REASON = 'the scripted task is answerable from knowledge'
  const be = await startBackend({ kind: 'fixture', scenario: 'auto-solo' })
  const { context, page, consoleGuard } = await newScenarioPage()
  const getJson = async (pathname) => {
    const res = await fetch(`${be.base}${pathname}`)
    assert.equal(res.status, 200, `GET ${pathname} -> HTTP ${res.status}`)
    return res.json()
  }
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await createSession(page, SESSION)
    await waitFor(
      async () => (await page.locator('.chat-title').innerText()).trim() === SESSION,
      { desc: 'the auto-solo session to be selected' },
    )

    // The composer's Auto copy is truthful now (no "(currently consult)").
    await page.locator('button[data-testid="composer-mode"]').click()
    const menu = page.locator('#composer-mode-menu')
    await menu.waitFor({ state: 'visible' })
    const autoOption = menu.locator('.mode-option:has(.mode-title:text-is("Auto"))')
    const autoCopy = (await autoOption.innerText()).trim()
    assert.ok(
      autoCopy.includes('The Senior chooses solo, consult or work at run time.'),
      `the Auto option must describe real routing (got "${autoCopy}")`,
    )
    assert.ok(!autoCopy.includes('currently consult'), 'the stale auto copy must be gone')
    await autoOption.click()

    await page.locator('textarea.composer-input').fill(TASK)
    await page.locator('textarea.composer-input').press('Enter')
    await waitForRunEnd(page)

    // The route activity: honest "Senior chose solo" + the recorded reason.
    // The reason rides the quiet activity's collapsed <details> (the same
    // chrome as the compaction summary), so read textContent, not innerText.
    const activity = page.locator('.system-activity', { hasText: 'Auto · Senior chose solo' })
    await activity.waitFor({ state: 'visible', timeout: 15000 })
    assert.ok(
      (await activity.textContent()).includes(ROUTE_REASON),
      'the route activity must carry the senior’s reason',
    )
    // Exactly one route row: the runtime event is shadowed once the marker
    // envelope lands (the decision renders once, never twice).
    assert.equal(
      await page.locator('.system-activity:has-text("Auto ·")').count(),
      1,
      'the routing decision must render exactly once',
    )

    // The highlighted senior decision; no junior rows on a solo run.
    const decision = page.locator('.bubble-highlight')
    await decision.waitFor({ state: 'visible', timeout: 15000 })
    assert.ok(
      (await decision.innerText()).includes('Proceed with the scripted plan.'),
      'the solo decision renders through the existing decision row',
    )
    assert.equal(
      await page.locator('.chat-group.side-junior').count(),
      0,
      'a solo run never shows junior rows',
    )

    // The record keeps the REQUESTED mode and adds the effective route.
    const sourceName = await sessionNameByTitle(be.base, SESSION)
    const runs = await getJson(`/api/runs?session=${encodeURIComponent(sourceName)}`)
    const run = runs.find((entry) => entry.status === 'completed')
    assert.ok(run, 'the auto run completed')
    assert.equal(run.mode, 'auto', 'the record keeps the requested mode')
    assert.equal(run.route, 'solo')
    assert.equal(run.route_reason, ROUTE_REASON)

    // The session log: task, marker, decision — dense seq, no junior envelopes.
    const detail = await getJson(`/api/sessions/${encodeURIComponent(sourceName)}`)
    assert.deepEqual(
      detail.events.map((event) => event.kind),
      ['message', 'message', 'decision'],
    )
    assert.deepEqual(detail.events.map((event) => event.seq), [1, 2, 3])
    assert.ok(
      String(detail.events[1].payload.text).startsWith('[[AUTO ROUTE]] solo — '),
      'the marker envelope rides the session log',
    )
    assert.equal(detail.events[2].from, 'senior')
    assert.equal(detail.events[2].to, 'user')

    consoleGuard.assertClean()
    runner.pass('auto-solo')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

async function scenarioCooperationSurfaces(runner) {
  const SESSION = 'E2E cooperation surfaces'
  const FORK_TITLE = `${SESSION} (fork)`
  const FIRST_TASK = 'Write the cooperation undo marker'
  const SECOND_TASK = 'Second cooperation turn for the rewind'
  const STEER_SESSION = 'E2E cooperation steering'
  const STEER_TASK = 'Slow cooperation task e2e-steer'
  const QUEUED_HANDOFF_TASK = 'Slow cooperation handoff e2e-steer'
  const RACE_PREDECESSOR_TASK = 'Slow cooperation predecessor e2e-steer'
  const RACE_SUCCESSOR_TASK = 'Fast cooperation successor e2e-undo-race'
  const STEER_TEXT = 'Steer toward the safer migration path'
  const STEER_REJECT_DETAIL =
    "steering queue is full (8 pending); retry after the run's next step"
  const MARKER_FILE = 'e2e-undo-marker.txt'
  const be = await startBackend({ kind: 'fixture', scenario: 'cooperation', lingerMs: 30000 })
  const wsDir = tmpDir('tb-e2e-ws-coop')
  const wsName = path.basename(wsDir)
  const markerPath = path.join(wsDir, MARKER_FILE)
  const { context, page, consoleGuard } = await newScenarioPage()
  let releaseRunListBarrier = null
  let releaseDelayedRunListResponse = null
  let releaseDelayedTerminalResponse = null

  const getJson = async (pathname) => {
    const res = await fetch(`${be.base}${pathname}`)
    assert.equal(res.status, 200, `GET ${pathname} -> HTTP ${res.status}`)
    return res.json()
  }
  const sessionDetail = (name) => getJson(`/api/sessions/${encodeURIComponent(name)}`)
  /** The session's real operator tasks (the backend's rewind boundary rule). */
  const operatorTurns = (events) =>
    (Array.isArray(events) ? events : []).filter(
      (event) =>
        event?.from === 'user' &&
        event?.to === 'senior' &&
        event?.kind === 'message' &&
        typeof event.payload?.text === 'string' &&
        event.payload.text.trim() !== '',
    )
  const rowWithTitle = (title) =>
    page.locator('.session-row').filter({
      has: page.locator(`.session-title:text-is("${title}")`),
    })
  /** The one open AppDialog, asserted by its visible title. */
  const openDialog = async (title) => {
    const dialog = page.locator('.app-dialog')
    await dialog.waitFor({ state: 'visible', timeout: 10000 })
    assert.equal(
      (await dialog.locator('.app-dialog__title').innerText()).trim(),
      title,
      'unexpected dialog title',
    )
    return dialog
  }

  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, SESSION)
    await waitFor(
      async () => (await page.locator('.chat-title').innerText()).trim() === SESSION,
      { desc: 'the cooperation session to be selected' },
    )

    const sourceName = await sessionNameByTitle(be.base, SESSION)

    // -- run 1: a real approval, then the run-created file --------------------
    await sendTask(page, FIRST_TASK, { mode: 'work' })
    const approvalDock = page.locator('.approval-dock')
    await approvalDock.waitFor({ state: 'visible', timeout: 30000 })
    await approvalDock.locator('button.approval-btn', { hasText: 'Allow once' }).click()
    await waitForRunEnd(page)
    await waitFor(() => fs.existsSync(markerPath), {
      desc: 'the scripted run to write the marker file',
    })

    // -- run-scoped undo: preview the created file, apply, file is gone ------
    // Wait for the real preview route before clicking: the run's undo capture
    // closes in the run's finally, so the UI bar and the persisted record can
    // settle a moment apart. The UI must then show exactly that preview.
    const completedRunId = await waitFor(
      async () => {
        const runs = await getJson(`/api/runs?session=${encodeURIComponent(sourceName)}`)
        const completed = runs.find((run) => run.status === 'completed')
        if (!completed) return null
        const res = await fetch(
          `${be.base}/api/sessions/${encodeURIComponent(sourceName)}/undo/${encodeURIComponent(completed.run_id)}`,
        )
        return res.ok ? completed.run_id : null
      },
      { desc: 'the completed write run and its undo preview' },
    )

    const undoBar = page.locator('.run-undo-bar')
    await undoBar.waitFor({ state: 'visible', timeout: 15000 })
    assert.equal(await undoBar.getAttribute('aria-label'), "Undo this run's file changes")
    assert.equal(
      (await undoBar.locator('button.run-undo-open').innerText()).trim(),
      'Undo file changes…',
    )
    await undoBar.locator('button.run-undo-open').click()

    const undoDialog = await openDialog("Undo this run's file changes")
    const undoDescription = (await undoDialog.locator('.app-dialog__description').innerText()).trim()
    assert.ok(
      undoDescription.includes(`Run ${completedRunId}`) && undoDescription.includes(sourceName),
      `the undo dialog must name its run and session (got "${undoDescription}")`,
    )
    assert.equal(
      (await undoDialog.locator('.run-undo-head').innerText()).trim(),
      '1 of 1 recorded file can be undone now.',
    )
    const previewRows = undoDialog.locator('.run-undo-row')
    assert.equal(await previewRows.count(), 1, 'the preview must list only the run-created file')
    assert.equal(
      (await previewRows.locator('.run-undo-path').innerText()).trim(),
      MARKER_FILE,
    )
    assert.equal(
      (await previewRows.locator('.run-undo-what').innerText()).trim(),
      'Delete the file the run created',
    )

    const applyUndo = undoDialog.locator('button.undo-apply')
    assert.equal(await applyUndo.isDisabled(), false, 'the created file must be undoable')
    assert.equal((await applyUndo.innerText()).trim(), 'Undo 1 file')
    await applyUndo.click()
    await waitFor(() => !fs.existsSync(markerPath), {
      desc: 'applying the undo to delete the file the run created',
    })
    await waitFor(
      async () =>
        (await undoDialog.locator('.run-undo-head[role="status"]').innerText()).trim() ===
        'Undo applied: 1 file restored.',
      { desc: 'the honest undo apply summary' },
    )
    const appliedRows = undoDialog.locator(
      'section[aria-label="Restored or deleted"] .run-undo-row',
    )
    assert.equal(await appliedRows.count(), 1)
    assert.equal((await appliedRows.locator('.run-undo-what').innerText()).trim(), 'deleted')
    await page
      .locator('.command-notice', { hasText: 'Undo applied: 1 file restored.' })
      .waitFor({ timeout: 10000 })
    await undoDialog.locator('button.undo-cancel').click()
    await undoDialog.waitFor({ state: 'hidden' })

    // -- run 2: a second operator turn (no file mutation, no approval) --------
    await sendTask(page, SECOND_TASK, { mode: 'work' })
    await waitForRunEnd(page)
    await waitFor(
      async () => (await page.locator('.chat-group.side-operator').count()) === 2,
      { desc: 'the second operator turn in the transcript' },
    )
    const transcriptBeforeFork = await page.locator('.chat-scroll').innerText()
    assert.ok(transcriptBeforeFork.includes(FIRST_TASK))
    assert.ok(transcriptBeforeFork.includes(SECOND_TASK))
    const sourceDetail = await waitFor(
      async () => {
        const detail = await sessionDetail(sourceName)
        const decisions = detail.events.filter(
          (event) => event?.from === 'senior' && event.kind === 'decision',
        ).length
        // The UI can expose the second operator turn just before the terminal
        // decision is flushed; fork only a quiescent two-run transcript.
        return operatorTurns(detail.events).length === 2 && decisions === 2 ? detail : null
      },
      { desc: 'two persisted operator turns and decisions before forking' },
    )
    const sourceBytesBefore = fs.readFileSync(path.join(be.dir, sourceName), 'utf-8')

    // The fork has no workspace link (copied lineage only), so clear the
    // filter first or the refreshed sidebar would hide the new row. Select by
    // value: the option's visible label is "All workspaces".
    const workspaceFilter = page.locator('select[title="Filter sessions by workspace"]')
    await workspaceFilter.selectOption('all')
    await waitFor(async () => (await workspaceFilter.inputValue()) === 'all', {
      desc: 'the unfiltered session list',
    })
    await waitFor(
      async () => (await page.locator('.chat-title').innerText()).trim() === SESSION,
      { desc: 'the source session to stay selected while clearing the filter' },
    )

    // -- fork: a new row, opened, both turns copied, source byte-identical ----
    // Open through the keyboard path: the trigger is revealed on row hover and
    // the full-width select button wins the pointer hit-test in headless Edge,
    // so a pointer click is not a reliable way to reach it (the real keyboard
    // path is ArrowDown on the focused trigger).
    const sourceMenuTrigger = rowWithTitle(SESSION).locator('.row-menu-trigger')
    await sourceMenuTrigger.focus()
    await page.keyboard.press('ArrowDown')
    const rowMenu = page.locator('.row-menu')
    await rowMenu.waitFor({ state: 'visible' })
    const forkItem = rowMenu.locator('button[data-menu-action="fork"]')
    await waitFor(async () => !(await forkItem.isDisabled()), {
      desc: 'forking to be offered on the quiescent session row',
    })
    await forkItem.click()
    // The session row reports through the app's naive-ui message provider
    // (`.n-message`), unlike the shell's own `.command-notice` notices.
    const forkMessage = page.locator('.n-message', { hasText: 'Forked from' })
    await forkMessage.waitFor({ timeout: 10000 })
    const forkNotice = (await forkMessage.innerText()).trim()
    assert.ok(
      forkNotice.includes('the original session is untouched'),
      `the fork notice must state the source is untouched (got "${forkNotice}")`,
    )
    await waitFor(
      async () => (await page.locator('.chat-title').innerText()).trim() === FORK_TITLE,
      { desc: 'the fork to open in the conversation view' },
    )
    await waitFor(async () => (await rowWithTitle(FORK_TITLE).count()) === 1, {
      desc: 'the fork session row in the sidebar',
    })
    const forkName = await sessionNameByTitle(be.base, FORK_TITLE)
    const forkDetail = await sessionDetail(forkName)
    assert.equal(operatorTurns(forkDetail.events).length, 2, 'the fork must copy both turns')
    assert.equal(
      forkDetail.events.length,
      sourceDetail.events.length,
      'the whole-conversation fork must copy every envelope',
    )
    const forkTranscript = await page.locator('.chat-scroll').innerText()
    assert.ok(forkTranscript.includes(FIRST_TASK) && forkTranscript.includes(SECOND_TASK))

    const sourceBytesAfter = fs.readFileSync(path.join(be.dir, sourceName), 'utf-8')
    assert.equal(
      sourceBytesAfter,
      sourceBytesBefore,
      'forking must leave the source session file byte-identical',
    )
    assert.deepEqual(
      (await sessionDetail(sourceName)).events,
      sourceDetail.events,
      'forking must not change the source conversation API view',
    )

    // The source itself still renders both turns; the fork is independent.
    await rowWithTitle(SESSION).locator('.session-item').click()
    await waitFor(
      async () => (await page.locator('.chat-title').innerText()).trim() === SESSION,
      { desc: 'the source session to reopen' },
    )
    await waitFor(
      async () => (await page.locator('.chat-group.side-operator').count()) === 2,
      { desc: 'the source conversation to keep both turns' },
    )
    await rowWithTitle(FORK_TITLE).locator('.session-item').click()
    await waitFor(
      async () => (await page.locator('.chat-title').innerText()).trim() === FORK_TITLE,
      { desc: 'the fork to be selected again' },
    )
    await waitFor(
      async () => (await page.locator('.chat-group.side-operator').count()) === 2,
      { desc: 'the fork conversation to render both turns' },
    )

    // -- rewind: the second turn and everything after it disappear -----------
    const secondTurn = page
      .locator('.chat-group.side-operator')
      .filter({ hasText: SECOND_TASK })
    await secondTurn.waitFor({ state: 'visible' })
    await secondTurn.hover()
    const rewindButton = secondTurn.locator('button.bubble-rewind')
    await rewindButton.waitFor({ state: 'visible' })
    await waitFor(async () => !(await rewindButton.isDisabled()), {
      desc: 'the completed turn to become rewindable',
    })
    await rewindButton.click()
    const rewindDialog = await openDialog('Rewind conversation to here?')
    const rewindCopy = (await rewindDialog.locator('.rewind-copy').innerText()).trim()
    assert.match(rewindCopy, /Remove this task and everything after it:/)
    assert.match(rewindCopy, /1 operator task/)
    assert.ok(rewindCopy.includes('cannot be undone'))
    assert.ok(
      (await rewindDialog.locator('.rewind-selected').innerText()).includes(SECOND_TASK),
      'the confirmation must quote the selected task',
    )
    await rewindDialog.locator('button.rewind-confirm').click()
    const rewindNotice = page.locator('.command-notice', { hasText: 'Rewound:' })
    await rewindNotice.waitFor({ timeout: 10000 })
    assert.match(
      (await rewindNotice.innerText()).trim(),
      /Rewound: \d+ messages? removed \(1 task\), \d+ kept\./,
      'the rewind notice must report the applied cut honestly',
    )
    await waitFor(
      async () => {
        const text = await page.locator('.chat-scroll').innerText()
        return text.includes(FIRST_TASK) && !text.includes(SECOND_TASK)
      },
      { desc: 'the removed turn to disappear while the kept turn stays visible' },
    )
    await waitFor(
      async () => (await page.locator('.chat-group.side-operator').count()) === 1,
      { desc: 'one operator turn in the rewritten transcript' },
    )
    const forkAfterRewind = await waitFor(
      async () => {
        const detail = await sessionDetail(forkName)
        return operatorTurns(detail.events).length === 1 ? detail : null
      },
      { desc: 'one persisted operator turn after the rewind' },
    )
    assert.ok(
      forkAfterRewind.events.length < forkDetail.events.length,
      'rewind must shorten the persisted session',
    )

    // -- steering: rejection keeps the draft, acceptance clears it -----------
    await createSession(page, STEER_SESSION)
    await waitFor(
      async () => (await page.locator('.chat-title').innerText()).trim() === STEER_SESSION,
      { desc: 'the steering session to be selected' },
    )
    await sendTask(page, STEER_TASK, { mode: 'work' })
    const steerButton = page.locator('button.composer-steer')
    await steerButton.waitFor({ state: 'visible', timeout: 30000 })
    assert.match(
      (await steerButton.getAttribute('title')) ?? '',
      /next step/,
      'the steer control must say where the text lands',
    )
    const composerInput = page.locator('textarea.composer-input')
    await composerInput.fill(STEER_TEXT)
    await waitFor(async () => !(await steerButton.isDisabled()), {
      desc: 'the steer action to enable for a non-empty draft',
    })

    let steerPosts = 0
    let rejectNextSteer = true
    await page.route('**/api/runs/*/steer', async (route) => {
      steerPosts += 1
      if (rejectNextSteer) {
        rejectNextSteer = false
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ detail: STEER_REJECT_DETAIL }),
        })
        return
      }
      await route.continue()
    })

    // A rejected POST is a real request that the UI must not treat as accepted.
    await steerButton.click()
    await page
      .locator('.toast', { hasText: STEER_REJECT_DETAIL })
      .first()
      .waitFor({ timeout: 10000 })
    assert.equal(steerPosts, 1, 'the rejected steer must have been POSTed')
    assert.equal(
      await composerInput.inputValue(),
      STEER_TEXT,
      'a rejected steer must keep the operator draft exactly as typed',
    )
    await waitFor(async () => !(await steerButton.isDisabled()), {
      desc: 'the steer action to re-enable after a rejected request',
    })

    // Alt+Enter is the explicit steer gesture; this time the real backend
    // answers 200, so only now may the draft be consumed.
    await composerInput.focus()
    await composerInput.press('Alt+Enter')
    await page
      .locator('.command-notice', { hasText: 'Steer queued' })
      .waitFor({ timeout: 10000 })
    assert.equal(steerPosts, 2, 'the accepted steer must have been POSTed')
    await waitFor(async () => (await composerInput.inputValue()) === '', {
      desc: 'the accepted steer to clear the draft',
    })
    const steerNotice = (await page.locator('.command-notice').innerText()).trim()
    assert.ok(
      steerNotice.includes("applied at the run's next step"),
      `the steer notice must say it is queued, not delivered (got "${steerNotice}")`,
    )

    // Stop the still-lingering run so the process leaves no live work behind.
    await page.locator('form[aria-label="New task"] button:has-text("Stop")').click()
    await page.locator('.toast', { hasText: 'Run stopped' }).first().waitFor({ timeout: 20000 })
    await waitForRunEnd(page)
    const runs = await getJson('/api/runs')
    assert.ok(
      runs.every((run) => !['running', 'queued', 'waiting'].includes(run.status)),
      `backend still reports an active run: ${JSON.stringify(runs.map((run) => run.status))}`,
    )
    const steerName = await sessionNameByTitle(be.base, STEER_SESSION)
    const steerRun = runs.find((run) => run.session === steerName)
    assert.ok(steerRun, 'the steering run has a terminal record')
    assert.equal(
      steerRun.steering_dropped,
      1,
      'the accepted steer is accounted when the slow run is stopped before its next step',
    )
    const dropNotice = page.locator('.steering-drop-notice')
    await dropNotice.waitFor({ state: 'visible', timeout: 20000 })
    assert.equal(
      (await dropNotice.locator('.steering-drop-text').innerText()).trim(),
      '1 steering message was dropped and not applied to this run.',
    )

    // The backend steering suite proves real cap emission. The web notice is
    // derived from the terminal run-record aggregate, not from ingestion of
    // `steering_dropped` events, so inject only that aggregate and keep the
    // valuable one-card rendering assertion below.
    const runListRoute = /\/api\/runs(?:\?.*)?$/
    let injectEqualSecondNoDrop = false
    let runListRequestBarrier = null
    let activeRunListRequests = 0
    const runListIdleWaiters = new Set()
    let delayNextRunListResponse = false
    let onRunListResponseHeld = null
    let onRunListResponseFulfilled = null

    const waitForRunListIdle = () => {
      if (activeRunListRequests === 0) return Promise.resolve()
      return new Promise((resolve) => runListIdleWaiters.add(resolve))
    }
    const holdRunListRequests = () => {
      let release
      const barrier = new Promise((resolve) => {
        release = resolve
      })
      runListRequestBarrier = barrier
      releaseRunListBarrier = () => {
        if (runListRequestBarrier === barrier) runListRequestBarrier = null
        release()
      }
      return releaseRunListBarrier
    }
    const delayNextRunList = () => {
      let held
      let fulfilled
      const heldPromise = new Promise((resolve) => {
        held = resolve
      })
      const fulfilledPromise = new Promise((resolve) => {
        fulfilled = resolve
      })
      delayNextRunListResponse = true
      onRunListResponseHeld = held
      onRunListResponseFulfilled = fulfilled
      return { held: heldPromise, fulfilled: fulfilledPromise }
    }
    await page.route(runListRoute, async (route) => {
      if (route.request().method() !== 'GET') {
        await route.continue()
        return
      }
      const barrier = runListRequestBarrier
      if (barrier) await barrier
      activeRunListRequests += 1
      let delayed = false
      try {
        const url = new URL(route.request().url())
        // Fetch through Node rather than route.fetch(): a page reload may cancel
        // the intercepted request, but it must not dispose the fixture response.
        const body = await getJson(`${url.pathname}${url.search}`)
        if (Array.isArray(body)) {
          for (const run of body) {
            if (run.run_id === steerRun.run_id) run.steering_dropped = 2
          }
          if (injectEqualSecondNoDrop) {
            const newer = { ...steerRun, run_id: 'e2e-equal-second-newer', status: 'completed' }
            delete newer.steering_dropped
            body.unshift(newer)
          }
        }
        if (delayNextRunListResponse) {
          delayNextRunListResponse = false
          delayed = true
          const held = new Promise((resolve) => {
            releaseDelayedRunListResponse = resolve
          })
          onRunListResponseHeld?.()
          await held
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(body),
        })
        if (delayed) onRunListResponseFulfilled?.()
      } catch (e) {
        // A reload/unroute can close the target while this handler is settling.
        if (!/closed|disposed|aborted/i.test(String(e))) throw e
      } finally {
        activeRunListRequests -= 1
        if (activeRunListRequests === 0) {
          for (const resolve of runListIdleWaiters) resolve()
          runListIdleWaiters.clear()
        }
      }
    })
    const selectSession = async (title) => {
      await rowWithTitle(title).locator('.session-item').click()
      await waitFor(
        async () => (await page.locator('.chat-title').innerText()).trim() === title,
        { desc: `${title} to be selected` },
      )
    }
    const reloadWithRunList = async (title) => {
      const response = page.waitForResponse(
        (candidate) => new URL(candidate.url()).pathname === '/api/runs',
      )
      await page.reload()
      await response
      await selectSession(title)
    }
    await reloadWithRunList(STEER_SESSION)
    await dropNotice.waitFor({ state: 'visible', timeout: 20000 })
    assert.equal(await dropNotice.count(), 1, 'the aggregate renders exactly one notice')
    assert.equal(
      (await dropNotice.locator('.steering-drop-text').innerText()).trim(),
      '2 steering messages were dropped and not applied to this run.',
    )
    assert.doesNotMatch((await dropNotice.innerText()).toLowerCase(), /delivered|queued/)

    await reloadWithRunList(STEER_SESSION)
    await dropNotice.waitFor({ state: 'visible', timeout: 20000 })
    assert.equal(await dropNotice.count(), 1, 'reloading keeps one aggregate notice card')

    await selectSession(SESSION)
    await waitFor(async () => (await dropNotice.count()) === 0, {
      desc: 'a direct switch to the no-steer session to clear the notice',
    })
    await selectSession(STEER_SESSION)
    await dropNotice.waitFor({ state: 'visible', timeout: 20000 })
    assert.equal(await dropNotice.count(), 1, 'switching back restores only the aggregate notice')

    // Hold an older snapshot after it has been fetched, then let a newer
    // equal-second snapshot overtake it. This exercises the real response-order
    // guard instead of merely changing array order before one response.
    await waitForRunListIdle()
    const olderResponse = delayNextRunList()
    await olderResponse.held
    injectEqualSecondNoDrop = true
    const newerResponse = page.waitForResponse(
      (candidate) => new URL(candidate.url()).pathname === '/api/runs',
    )
    await newerResponse
    await waitFor(async () => (await dropNotice.count()) === 0, {
      desc: 'the newer equal-second no-drop snapshot to suppress the older drop',
    })
    releaseDelayedRunListResponse?.()
    await olderResponse.fulfilled
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    )
    assert.equal(
      await dropNotice.count(),
      0,
      'a delayed older /api/runs response must not restore the superseded drop notice',
    )
    injectEqualSecondNoDrop = false
    await reloadWithRunList(STEER_SESSION)
    await dropNotice.waitFor({ state: 'visible', timeout: 20000 })

    await sendTask(page, STEER_TASK, { mode: 'work' })
    await page.locator('form[aria-label="New task"] button:has-text("Stop")').waitFor({
      state: 'visible',
      timeout: 30000,
    })
    assert.equal(
      await dropNotice.count(),
      0,
      'a subsequent active run must immediately hide the previous terminal notice',
    )
    const activeSteerRuns = await getJson('/api/runs')
    const followUpRun = activeSteerRuns.find(
      (run) => run.session === steerName && ['queued', 'running', 'waiting'].includes(run.status),
    )
    assert.ok(followUpRun, 'the follow-up run is active before the queued handoff')

    // Give the follow-up a synthetic terminal drop only in its direct run-id
    // response. That makes the transient notice deterministic without claiming
    // the backend accepted steering on this run.
    const terminalRecordRoute = /\/api\/runs\/[^/]+$/
    let delayNextTerminalRecord = null
    let onTerminalRecordHeld = null
    let onTerminalRecordFulfilled = null
    const delayTerminalRecord = (runId, finished) => {
      let held
      let fulfilled
      const heldPromise = new Promise((resolve) => {
        held = resolve
      })
      const fulfilledPromise = new Promise((resolve) => {
        fulfilled = resolve
      })
      delayNextTerminalRecord = { runId, finished }
      onTerminalRecordHeld = held
      onTerminalRecordFulfilled = fulfilled
      return { held: heldPromise, fulfilled: fulfilledPromise }
    }
    await page.route(terminalRecordRoute, async (route) => {
      try {
        const pathname = new URL(route.request().url()).pathname
        const requestedRunId = decodeURIComponent(pathname.slice('/api/runs/'.length))
        const body = await getJson(pathname)
        let delayed = null
        if (requestedRunId === followUpRun.run_id) {
          if (['completed', 'failed', 'cancelled'].includes(body.status)) body.steering_dropped = 1
        } else if (
          delayNextTerminalRecord?.runId === requestedRunId &&
          ['completed', 'failed', 'cancelled'].includes(body.status)
        ) {
          delayed = delayNextTerminalRecord
          delayNextTerminalRecord = null
          // Model the review finding exactly: the stale predecessor looks terminal
          // with the same one-second finish stamp as the newer completed run.
          body.status = 'completed'
          body.finished = delayed.finished
          delete body.error
          delete body.steering_dropped
        }
        if (delayed) {
          const held = new Promise((resolve) => {
            releaseDelayedTerminalResponse = resolve
          })
          onTerminalRecordHeld?.()
          await held
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(body),
        })
        if (delayed) onTerminalRecordFulfilled?.()
      } catch (e) {
        if (!/closed|disposed|aborted/i.test(String(e))) throw e
      }
    })

    // Queue a real successor, then stop the current run while the pool poll is
    // held. finalizeRun clears liveRuns and promotes the optimistic queued row;
    // queueView.current is non-null before the delayed poll can adopt it.
    await sendTask(page, QUEUED_HANDOFF_TASK, { mode: 'work' })
    const queuedRow = page.locator('.queue-row').filter({ hasText: QUEUED_HANDOFF_TASK })
    await queuedRow.waitFor({ state: 'visible', timeout: 20000 })
    const queuedRunId = await queuedRow.locator('[data-queued-run]').getAttribute('data-queued-run')
    assert.ok(queuedRunId, 'the queued handoff has a stable run id')
    await waitForRunListIdle()
    const releaseQueuedHeadPoll = holdRunListRequests()
    const followUpTerminalResponse = page.waitForResponse(
      (candidate) => new URL(candidate.url()).pathname === `/api/runs/${followUpRun.run_id}`,
    )
    await page.locator('form[aria-label="New task"] button:has-text("Stop")').click()
    await page.locator('.toast', { hasText: 'Run stopped' }).first().waitFor({ timeout: 20000 })
    // The tracker now points at the QUEUED successor (its POST /api/runs was
    // the last submission), so wait for the stopped HEAD explicitly — the
    // successor is still queued behind the held pool poll and must stay
    // un-waited-for here.
    await waitForRunEnd(page, 90000, { origin: be.base, runId: followUpRun.run_id })
    await followUpTerminalResponse
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    )
    assert.equal(
      await dropNotice.count(),
      0,
      'a queued handoff must suppress the finished head notice before the held poll adopts it',
    )
    assert.equal(
      await page.locator('.queue-dock').count(),
      0,
      'the promoted queued head is no longer a waiting row',
    )

    releaseQueuedHeadPoll()
    await page.locator('form[aria-label="New task"] button:has-text("Stop")').waitFor({
      state: 'visible',
      timeout: 30000,
    })
    assert.equal(
      await dropNotice.count(),
      0,
      'adopting the queued head keeps the predecessor drop notice hidden',
    )
    await page.locator('form[aria-label="New task"] button:has-text("Stop")').click()
    await page.locator('.toast', { hasText: 'Run stopped' }).first().waitFor({ timeout: 20000 })
    await waitForRunEnd(page)
    const afterStop = await getJson('/api/runs')
    const followUpTerminal = afterStop.find((run) => run.run_id === followUpRun.run_id)
    assert.ok(followUpTerminal, 'the follow-up run has a terminal record')
    assert.equal(followUpTerminal.status, 'cancelled')
    assert.notEqual(followUpTerminal.run_id, steerRun.run_id, 'the follow-up is a distinct run')
    assert.equal(
      followUpTerminal.steering_dropped,
      undefined,
      'the real follow-up backend record accepted no steering',
    )
    const queuedTerminal = afterStop.find((run) => run.run_id === queuedRunId)
    assert.ok(queuedTerminal, 'the queued handoff has a terminal record')
    assert.equal(queuedTerminal.status, 'cancelled')
    assert.notEqual(queuedTerminal.run_id, followUpRun.run_id, 'the queued handoff is a distinct run')
    assert.equal(queuedTerminal.steering_dropped, undefined, 'the queued handoff accepted no steering')
    await waitFor(async () => (await dropNotice.count()) === 0, {
      desc: 'the newer no-drop terminal record to keep the old notice cleared',
    })

    // Equal-second Undo race: keep A in liveRuns, let queued B complete, then
    // release the authoritative pool snapshot (B first) while holding A's direct
    // terminal read. That delayed predecessor must not steal B's Undo target.
    await sendTask(page, RACE_PREDECESSOR_TASK, { mode: 'work' })
    await page.locator('form[aria-label="New task"] button:has-text("Stop")').waitFor({
      state: 'visible',
      timeout: 30000,
    })
    const raceActiveRuns = await getJson(`/api/runs?session=${encodeURIComponent(steerName)}`)
    const racePredecessor = raceActiveRuns.find(
      (run) => run.session === steerName && ['queued', 'running', 'waiting'].includes(run.status),
    )
    assert.ok(racePredecessor, 'the equal-second predecessor is active before its successor')
    await sendTask(page, RACE_SUCCESSOR_TASK, { mode: 'work' })
    const raceQueuedRow = page.locator('.queue-row').filter({ hasText: RACE_SUCCESSOR_TASK })
    await raceQueuedRow.waitFor({ state: 'visible', timeout: 20000 })
    const raceSuccessorId = await raceQueuedRow.locator('[data-queued-run]').getAttribute('data-queued-run')
    assert.ok(raceSuccessorId, 'the equal-second successor has a stable run id')

    // Unfollow A so its SSE terminal event cannot perform a legitimate local
    // finalize before the pool reconciliation path under test runs.
    await selectSession(SESSION)
    await waitForRunListIdle()
    const releaseRacePoll = holdRunListRequests()
    const stopRacePredecessor = await fetch(
      `${be.base}/api/runs/${encodeURIComponent(racePredecessor.run_id)}/stop`,
      { method: 'POST' },
    )
    assert.equal(stopRacePredecessor.status, 200, 'the unattended predecessor stop is accepted')
    const answeredRaceApprovals = new Set()
    const raceSuccessor = await waitFor(
      async () => {
        const current = await getJson(`/api/runs?session=${encodeURIComponent(steerName)}`)
        const run = current.find((candidate) => candidate.run_id === raceSuccessorId)
        if (run?.status === 'waiting') {
          const pendingRes = await fetch(
            `${be.base}/api/runs/${encodeURIComponent(raceSuccessorId)}/approvals`,
          )
          assert.equal(pendingRes.status, 200, `GET successor approvals -> HTTP ${pendingRes.status}`)
          const pending = (await pendingRes.json()).pending
          for (const approval of pending) {
            if (answeredRaceApprovals.has(approval.approval_id)) continue
            const answered = await fetch(
              `${be.base}/api/runs/${encodeURIComponent(raceSuccessorId)}/approvals/${encodeURIComponent(approval.approval_id)}`,
              {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ allow: true, scope: 'once' }),
              },
            )
            assert.equal(answered.status, 200, `POST successor approval -> HTTP ${answered.status}`)
            answeredRaceApprovals.add(approval.approval_id)
          }
        }
        return run?.status === 'completed' ? run : null
      },
      { timeout: 30000, desc: 'the queued successor to complete before the held pool poll' },
    ).catch(async (error) => {
      const current = await getJson(`/api/runs?session=${encodeURIComponent(steerName)}`)
      throw new Error(`${error.message}; session runs: ${JSON.stringify(current)}`)
    })
    assert.equal(raceSuccessor.run_id, raceSuccessorId)

    const delayedPredecessor = delayTerminalRecord(racePredecessor.run_id, raceSuccessor.finished)
    releaseRacePoll()
    await delayedPredecessor.held
    // Block the immediate refresh started by finalizeRun until the Undo target
    // has been observed, so a later authoritative poll cannot mask a bad target.
    const releasePostRacePolls = holdRunListRequests()
    releaseDelayedTerminalResponse?.()
    await delayedPredecessor.fulfilled
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    )

    await selectSession(STEER_SESSION)
    const raceUndoBar = page.locator('.run-undo-bar')
    await raceUndoBar.waitFor({ state: 'visible', timeout: 15000 })
    const undoPreviewRoute = /\/api\/sessions\/[^/]+\/undo\/[^/]+$/
    await page.route(undoPreviewRoute, async (route) => {
      const pathname = new URL(route.request().url()).pathname
      const runId = decodeURIComponent(pathname.slice(pathname.lastIndexOf('/') + 1))
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          session: steerName,
          run_id: runId,
          workspace_root: wsDir,
          statuses: [],
          counts: { total: 0 },
        }),
      })
    })
    const undoRequestPromise = page.waitForRequest((candidate) => undoPreviewRoute.test(candidate.url()))
    await raceUndoBar.locator('button.run-undo-open').click()
    const undoRequest = await undoRequestPromise
    assert.equal(
      new URL(undoRequest.url()).pathname,
      `/api/sessions/${encodeURIComponent(steerName)}/undo/${encodeURIComponent(raceSuccessorId)}`,
      'the actual Undo preview must name the newer equal-second completion, not stale A',
    )
    const raceUndoDialog = await openDialog("Undo this run's file changes")
    assert.ok(
      (await raceUndoDialog.locator('.app-dialog__description').innerText()).includes(raceSuccessorId),
      'the open Undo dialog must name the newer equal-second completion',
    )
    await raceUndoDialog.locator('.undo-cancel').click()
    await page.unroute(undoPreviewRoute)
    releasePostRacePolls()

    await page.unroute(terminalRecordRoute)
    await page.unroute(runListRoute)
    await reloadWithRunList(SESSION)
    await waitFor(async () => (await dropNotice.count()) === 0, {
      desc: 'a no-steer session to render no dropped-steering notice',
    })
    await page.unroute('**/api/runs/*/steer')

    // The one synthetic 409 above is deliberate; Chromium logs every rejected
    // fetch as a console error before the app handles it, so allow exactly that
    // resource error and keep every other console/page error fatal.
    consoleGuard.assertClean([/Failed to load resource: the server responded with a status of 409 \(Conflict\)/])
    runner.pass('cooperation-surfaces')
  } finally {
    releaseRunListBarrier?.()
    releaseDelayedRunListResponse?.()
    releaseDelayedTerminalResponse?.()
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: session delete/recreate (run-state isolation) ---------------------
//
// Deleting a session must retire its run-state projections (usage, error, unread,
// queue, undo target, live/terminal records). Creating a new session afterwards —
// even when the backend reuses a name, which the UI cannot force but the ledger
// must tolerate — must start clean: no imported run record, no stale footer,
// no error, no queue, no unread dot. The new session must still be runnable.

async function scenarioSessionDeleteRecreate(runner) {
  const SESSION_TITLE = 'E2E delete recreate'
  const be = await startBackend({ kind: 'mock' })
  const wsDir = tmpDir('tb-e2e-ws-del-recreate')
  const wsName = path.basename(wsDir)
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, SESSION_TITLE)

    // Complete a run so the session has terminal run state (decision, usage).
    await sendTask(page, TASK_TEXT)
    await waitForRunEnd(page)
    await page.locator('.chat-group.side-senior .bubble.bubble-highlight').waitFor({ timeout: 15000 })
    await waitFor(
      async () => (await page.locator('.usage-footer').count()) > 0,
      { timeout: 15000, desc: 'usage footer after the completed run' },
    )
    const groupsBeforeDelete = await page.locator('.chat-group').count()
    assert.ok(groupsBeforeDelete >= 3, `expected transcript groups before delete, got ${groupsBeforeDelete}`)

    // Delete the selected session through the row menu's two-step confirm.
    // Open the menu through the keyboard path: the trigger is revealed on row
    // hover and the full-width select button wins the pointer hit-test in
    // headless Edge, so a pointer click on the trigger is not reliable (the
    // other delete scenarios use the same ArrowDown-on-focused-trigger path).
    const row = page.locator('.session-row', { hasText: SESSION_TITLE }).first()
    const rowMenuTrigger = row.locator('.row-menu-trigger')
    await rowMenuTrigger.focus()
    await page.keyboard.press('ArrowDown')
    const rowMenu = page.locator('.row-menu')
    await rowMenu.waitFor({ state: 'visible' })
    await rowMenu.locator('button[data-menu-action="delete"]').click()
    await rowMenu.locator('button[aria-label="Confirm delete session"]').click()
    await waitFor(async () => (await page.locator('.session-row', { hasText: SESSION_TITLE }).count()) === 0, {
      timeout: 15000,
      desc: 'deleted session removed from sidebar',
    })

    // Deleting the open session clears selection: the shell falls back cleanly.
    await waitFor(
      async () => (await page.locator('.chat-title').innerText()).trim() === 'Two Brothers',
      { timeout: 15000, desc: 'shell header reset after deleting selected session' },
    )
    await page.locator('.welcome-hero, .hero, [data-testid="welcome-hero"]').first().waitFor({
      timeout: 15000,
    }).catch(() => {})
    assert.equal(await page.locator('.queue-dock').count(), 0, 'queue dock must be absent after delete')
    assert.equal(await page.locator('.usage-footer').count(), 0, 'usage footer must be absent after delete')

    // Create a fresh session. The UI cannot force the same backend name; the
    // ledger must still isolate any recreated name, so a clean new session is the
    // observable contract here.
    await createSession(page, 'E2E delete recreate fresh')
    await waitFor(
      async () =>
        (await page.locator('.chat-title').innerText()).trim() === 'E2E delete recreate fresh',
      { timeout: 15000, desc: 'fresh session selected' },
    )

    // The fresh session must not inherit the retired session's run state.
    assert.equal(await page.locator('.chat-group').count(), 0, 'fresh session transcript must be empty')
    assert.equal(await page.locator('.usage-footer').count(), 0, 'fresh session must not inherit usage')
    assert.equal(await page.locator('.queue-dock').count(), 0, 'fresh session must not inherit queue')
    assert.equal(
      await page.locator('.session-status[aria-label="Unread run result in this session"]').count(),
      0,
      'fresh session must not be unread',
    )
    assert.equal(
      await page.locator('.approval-dock article.approval').count(),
      0,
      'fresh session must not inherit approvals',
    )
    const composerValue = await page.locator('textarea.composer-input').inputValue()
    assert.equal(composerValue, '', 'fresh session composer must be empty')
    const transcriptText = await page.locator('.chat-scroll').innerText()
    assert.ok(
      !transcriptText.includes('Last run failed') && !transcriptText.includes('provider exploded'),
      'fresh session must not inherit an error state',
    )

    // The fresh session must still be able to run.
    await sendTask(page, 'A clean follow-up task after delete/recreate')
    await waitForRunEnd(page)
    await page
      .locator('.chat-group.side-senior .bubble.bubble-highlight')
      .first()
      .waitFor({ timeout: 15000 })
    assert.ok(
      (await page.locator('.chat-group').count()) >= 3,
      'fresh session should complete a full run after delete/recreate',
    )

    consoleGuard.assertClean()
    runner.pass('session-delete-recreate')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: pin a session from the row menu ---------------------------------
// Creates two sessions in the same workspace group, pins the first via the row
// ⋯ menu keyboard path, asserts pinned-first ordering, the always-visible pin
// indicator, and persistence across a page reload (server-persisted `pinned`),
// then unpins and asserts order/marker return.

async function scenarioSessionPin(runner) {
  const be = await startBackend({ kind: 'mock' })
  const wsDir = tmpDir('tb-e2e-ws-pin')
  const wsName = path.basename(wsDir)
  const SESSION_A = 'E2E pin A'
  const SESSION_B = 'E2E pin B'
  const { context, page, consoleGuard } = await newScenarioPage()
  const groupRows = () => page.locator('.session-row .session-title')
  const rowByTitle = (title) =>
    page.locator('.session-row', { has: page.locator(`.session-title:text-is("${title}")`) })
  const openRowMenu = async (title) => {
    const row = rowByTitle(title).first()
    await row.hover()
    const trigger = row.locator('.row-menu-trigger')
    await trigger.focus()
    await page.keyboard.press('ArrowDown')
    const menu = page.locator('.row-menu')
    await menu.waitFor({ state: 'visible' })
    return menu
  }
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, SESSION_A)
    await createSession(page, SESSION_B)

    await waitFor(async () => (await groupRows().count()) === 2, {
      desc: 'two sessions in the workspace group',
    })
    const initialOrder = (await groupRows().allTextContents()).slice(0, 2)
    assert.equal(initialOrder.includes(SESSION_A) && initialOrder.includes(SESSION_B), true,
      `both sessions visible before pinning, got ${JSON.stringify(initialOrder)}`)
    const other = initialOrder[0] === SESSION_A ? SESSION_B : SESSION_A

    // Pin the first-created session through the row ⋯ menu keyboard path.
    let menu = await openRowMenu(SESSION_A)
    await menu.locator('button[data-menu-action="pin"]').click()
    await menu.waitFor({ state: 'hidden' })

    const rowA = rowByTitle(SESSION_A).first()
    await waitFor(
      async () => (await rowA.locator('.pin-indicator').count()) > 0,
      { desc: 'pin indicator on the pinned session' },
    )
    await waitFor(
      async () => {
        const order = (await groupRows().allTextContents()).slice(0, 2)
        return order.length === 2 && order[0] === SESSION_A && order[1] === other
      },
      { desc: 'pinned session sorts first within its workspace group' },
    )
    assert.equal(
      await rowA.locator('.pin-indicator').isVisible(),
      true,
      'pin indicator is always visible',
    )
    assert.equal(
      await rowByTitle(SESSION_B).locator('.pin-indicator').count(),
      0,
      'unpinned session has no pin indicator',
    )

    // Reload: server-persisted `pinned` keeps ordering and indicator.
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await waitFor(async () => (await groupRows().count()) === 2, {
      desc: 'two sessions visible after reload',
    })
    const reloadedA = rowByTitle(SESSION_A).first()
    assert.equal(
      await reloadedA.locator('.pin-indicator').isVisible(),
      true,
      'pin indicator survives reload',
    )
    await waitFor(
      async () => {
        const order = (await groupRows().allTextContents()).slice(0, 2)
        return order.length === 2 && order[0] === SESSION_A && order[1] === SESSION_B
      },
      { desc: 'pinned-first ordering survives reload' },
    )
    const reloaded = await (await fetch(`${be.base}/api/sessions`)).json()
    const metaA = reloaded.find((s) => s.title === SESSION_A)
    assert.equal(metaA?.pinned, true, 'server persists pinned=true for the session')

    // Unpin and confirm order/marker return.
    menu = await openRowMenu(SESSION_A)
    await menu.locator('button[data-menu-action="pin"]').click()
    await menu.waitFor({ state: 'hidden' })
    await waitFor(
      async () => (await rowByTitle(SESSION_A).locator('.pin-indicator').count()) === 0,
      { desc: 'pin indicator removed after unpin' },
    )
    await waitFor(
      async () => {
        const order = (await groupRows().allTextContents()).slice(0, 2)
        return order.length === 2 && order[0] === initialOrder[0] && order[1] === initialOrder[1]
      },
      { desc: 'order returns after unpin' },
    )

    consoleGuard.assertClean()
    runner.pass('session-pin')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: session-aware tab title (wave 25) ----------------------------------
//
// `web/src/tabTitle.ts` formats `document.title` from the selected session's
// title and live run state; the shell writes it. The scripted `title` fixture
// holds its first senior opening for `--linger-ms`, so the running marker is
// observable deterministically (no sleep), then parks on the real approval
// broker for the waiting marker, and completes for the plain title. The second
// session is left parked on its approval while the operator switches to A, so
// it completes in the background and becomes unread; the selected session keeps
// the plain title, and deleting the open session leaves no selection, which is
// the only state that shows `(N) Two Brothers`.

async function scenarioTabTitle(runner) {
  const SESSION_A = 'E2E tab title'
  const SESSION_B = 'E2E tab unread'
  const be = await startBackend({ kind: 'fixture', scenario: 'title', lingerMs: 1500 })
  const wsDir = tmpDir('tb-e2e-ws-title')
  const wsName = path.basename(wsDir)
  const { context, page, consoleGuard } = await newScenarioPage()

  const documentTitle = async () => (await page.title()).trim()
  const plainTitle = (name) => `${name} — Two Brothers`
  const waitTitle = (expected, desc) =>
    waitFor(async () => (await documentTitle()) === expected, { timeout: 20000, desc })
  const waitTitlePrefix = (prefix, desc) =>
    waitFor(async () => (await documentTitle()).startsWith(prefix), { timeout: 20000, desc })
  const rowWithTitle = (name) =>
    page.locator('.session-row').filter({
      has: page.locator(`.session-title:text-is("${name}")`),
    })

  /** One scripted run: plain → ▶ running → ! waiting → plain after the decision. */
  const observeTitleCycle = async (name) => {
    await waitTitle(plainTitle(name), `the plain title of "${name}" before its run`)
    await sendTask(page, `${TASK_TEXT} e2e-title`, { mode: 'work' })
    await waitTitlePrefix(`▶ ${name} — Two Brothers`, `the running title of "${name}"`)
    const approvalDock = page.locator('.approval-dock')
    await approvalDock.waitFor({ state: 'visible', timeout: 30000 })
    await waitTitle(`! ${name} — Two Brothers`, `the waiting title of "${name}"`)
    await approvalDock.locator('button.approval-btn', { hasText: 'Allow once' }).click()
    await waitForRunEnd(page)
    await waitTitle(plainTitle(name), `the plain title after "${name}" completes`)
  }

  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)

    await createSession(page, SESSION_A)
    await observeTitleCycle(SESSION_A)

    // B runs while it is selected (so its own markers are observable), but the
    // operator leaves it parked on the approval and opens A. The run then
    // finishes in the background — the only way a completed run becomes unread.
    await createSession(page, SESSION_B)
    const nameB = await sessionNameByTitle(be.base, SESSION_B)
    await waitTitle(plainTitle(SESSION_B), 'the plain title of B before its run')
    await sendTask(page, `${TASK_TEXT} e2e-title`, { mode: 'work' })
    await waitTitlePrefix(`▶ ${SESSION_B} — Two Brothers`, 'the running title of B')
    const dockB = page.locator('.approval-dock')
    await dockB.waitFor({ state: 'visible', timeout: 30000 })
    await waitTitle(`! ${SESSION_B} — Two Brothers`, 'the waiting title of B')

    await rowWithTitle(SESSION_A).locator('.session-item').click()
    await waitTitle(plainTitle(SESSION_A), 'the plain title of the selected session A')

    // Answer B's parked approval through the backend API (the UI allow path is
    // exercised by A's cycle above) so B can complete while A is on screen.
    const waitingRun = (await (await fetch(`${be.base}/api/runs`)).json()).find(
      (run) => run.session === nameB && run.status === 'waiting',
    )
    assert.ok(waitingRun, `session B has no waiting run (got ${nameB})`)
    const pendingRes = await fetch(`${be.base}/api/runs/${waitingRun.run_id}/approvals`)
    assert.equal(pendingRes.status, 200, `GET approvals -> HTTP ${pendingRes.status}`)
    const pending = (await pendingRes.json()).pending
    assert.equal(pending.length, 1, 'B must have exactly one pending approval')
    const answered = await fetch(
      `${be.base}/api/runs/${waitingRun.run_id}/approvals/${pending[0].approval_id}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ allow: true, scope: 'once' }),
      },
    )
    assert.equal(answered.status, 200, `POST approval -> HTTP ${answered.status}`)
    await waitFor(
      async () =>
        (await (await fetch(`${be.base}/api/runs/${waitingRun.run_id}`)).json()).status ===
        'completed',
      { timeout: 30000, desc: 'the background B run to complete' },
    )

    // B is now unread, but the selected session's plain title wins over the count.
    await waitFor(
      async () =>
        (await rowWithTitle(SESSION_B)
          .locator('.session-status[aria-label="Unread run result in this session"]')
          .count()) === 1,
      { timeout: 20000, desc: 'session B to report its unread run' },
    )
    assert.equal(
      await documentTitle(),
      plainTitle(SESSION_A),
      'a selected session title must never carry the unread count',
    )

    // Deleting the open session leaves no selection: only then may the count
    // appear in the document title.
    const trigger = rowWithTitle(SESSION_A).locator('.row-menu-trigger')
    await trigger.focus()
    await page.keyboard.press('ArrowDown')
    const rowMenu = page.locator('.row-menu')
    await rowMenu.waitFor({ state: 'visible' })
    await rowMenu.locator('button[data-menu-action="delete"]').click()
    await rowMenu.locator('button[aria-label="Confirm delete session"]').click()
    await waitFor(async () => (await rowWithTitle(SESSION_A).count()) === 0, {
      desc: 'session A to be deleted',
    })
    await waitTitle('(1) Two Brothers', 'the unread count with no session selected')
    assert.equal(
      (await page.locator('.chat-title').innerText()).trim(),
      'Two Brothers',
      'the shell header falls back to the product name with no session selected',
    )

    // Opening the unread session consumes it and the plain session title returns.
    await rowWithTitle(SESSION_B).locator('.session-item').click()
    await waitTitle(plainTitle(SESSION_B), 'the plain title of the reopened session B')
    await waitFor(
      async () =>
        (await rowWithTitle(SESSION_B)
          .locator('.session-status[aria-label="Unread run result in this session"]')
          .count()) === 0,
      { desc: 'opening session B to consume its unread state' },
    )

    consoleGuard.assertClean()
    runner.pass('tab-title')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: session archive / unarchive (row menu, sidebar toggle) --------
// Creates two sessions in the same workspace group, archives one via the row ⋯
// menu keyboard path, asserts it disappears from the default list while the
// "Show archived (N)" toggle appears with the right count, revealing it shows
// a muted/marked row, a reload keeps it archived (server `archived: true`),
// then unarchives and asserts it returns and the toggle disappears at count 0.
// Also covers the all-archived empty-state affordance.

async function scenarioSessionArchive(runner) {
  const be = await startBackend({ kind: 'mock' })
  const wsDir = tmpDir('tb-e2e-ws-archive')
  const wsName = path.basename(wsDir)
  const SESSION_A = 'E2E archive A'
  const SESSION_B = 'E2E archive B'
  const { context, page, consoleGuard } = await newScenarioPage()

  const rowByTitle = (title) =>
    page.locator('.session-row', { has: page.locator(`.session-title:text-is("${title}")`) })
  const visibleRows = () => page.locator('.session-row')
  const openRowMenu = async (title) => {
    const row = rowByTitle(title).first()
    await row.hover()
    const trigger = row.locator('.row-menu-trigger')
    await trigger.focus()
    await page.keyboard.press('ArrowDown')
    const menu = page.locator('.row-menu')
    await menu.waitFor({ state: 'visible' })
    return menu
  }
  const archivedToggle = () => page.locator('button.archived-toggle')
  const readSessions = async () => {
    const res = await fetch(`${be.base}/api/sessions`)
    assert.equal(res.status, 200, `GET /api/sessions -> HTTP ${res.status}`)
    return res.json()
  }

  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, SESSION_A)
    await createSession(page, SESSION_B)

    await waitFor(async () => (await visibleRows().count()) === 2, {
      desc: 'two sessions visible before archiving',
    })

    // Archive session A via the row ⋯ menu keyboard path.
    let menu = await openRowMenu(SESSION_A)
    await menu.locator('button[data-menu-action="archive"]').click()
    await menu.waitFor({ state: 'hidden' })

    await waitFor(async () => (await rowByTitle(SESSION_A).count()) === 0, {
      desc: 'archived session disappears from the default list',
    })
    assert.equal(
      await rowByTitle(SESSION_B).count(),
      1,
      'the other session remains visible in the default list',
    )

    await waitFor(async () => (await archivedToggle().count()) > 0, {
      desc: 'Show archived toggle appears',
    })
    assert.match(
      await archivedToggle().innerText(),
      /Show archived \(1\)/,
      'toggle shows the archived count',
    )
    assert.equal(
      await archivedToggle().getAttribute('aria-pressed'),
      'false',
      'archived toggle starts hidden/revealed-off',
    )

    // Reveal archived: the row is muted/marked.
    await archivedToggle().click()
    await waitFor(async () => (await rowByTitle(SESSION_A).count()) === 1, {
      desc: 'archived session becomes visible when revealed',
    })
    const archivedRow = rowByTitle(SESSION_A).first()
    await waitFor(
      async () => (await archivedRow.getAttribute('class'))?.includes('is-archived') === true,
      { desc: 'revealed archived row is marked' },
    )
    await waitFor(
      async () => (await archivedRow.locator('.archive-indicator').count()) > 0,
      { desc: 'revealed archived row shows the archived marker' },
    )
    assert.match(
      await archivedToggle().innerText(),
      /Hide archived \(1\)/,
      'toggle reflects revealed state with count',
    )

    // Reload keeps it archived (server-persisted) and hidden by default.
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await waitFor(async () => (await archivedToggle().count()) > 0, {
      desc: 'archived toggle present after reload',
    })
    assert.equal(
      await rowByTitle(SESSION_A).count(),
      0,
      'archived session stays hidden by default after reload',
    )
    const sessionsAfterReload = await readSessions()
    const metaA = sessionsAfterReload.find((s) => s.title === SESSION_A)
    assert.equal(metaA?.archived, true, 'server persists archived=true after reload')

    await archivedToggle().click()
    await waitFor(async () => (await rowByTitle(SESSION_A).count()) === 1, {
      desc: 'archived session visible after revealing post-reload',
    })
    await waitFor(
      async () => (await rowByTitle(SESSION_A).first().locator('.archive-indicator').count()) > 0,
      { desc: 'archived badge survives reload when revealed' },
    )

    // Unarchive: row returns to default list and toggle disappears at count 0.
    menu = await openRowMenu(SESSION_A)
    await menu.locator('button[data-menu-action="archive"]').click()
    await menu.waitFor({ state: 'hidden' })

    await waitFor(async () => {
      const sessions = await readSessions()
      return sessions.find((s) => s.title === SESSION_A)?.archived === false
    }, { desc: 'server persists archived=false after unarchive' })
    await waitFor(async () => (await archivedToggle().count()) === 0, {
      desc: 'Show archived toggle disappears when count reaches 0',
    })
    assert.equal(await rowByTitle(SESSION_A).count(), 1, 'unarchived session is visible')
    assert.equal(await rowByTitle(SESSION_B).count(), 1, 'other session still visible')
    assert.equal(
      await rowByTitle(SESSION_A).locator('.archive-indicator').count(),
      0,
      'unarchived session has no archived badge',
    )

    // All-archived empty-state affordance (cheap): archive both, see the
    // empty-state "Show archived (N)" affordance, reveal, then unarchive one.
    for (const title of [SESSION_A, SESSION_B]) {
      const m = await openRowMenu(title)
      await m.locator('button[data-menu-action="archive"]').click()
      await m.waitFor({ state: 'hidden' })
      await waitFor(async () => {
        const sessions = await readSessions()
        return sessions.find((s) => s.title === title)?.archived === true
      }, { desc: `${title} archived for empty-state check` })
    }
    // showArchived may still be true from the earlier reveal; hide to reach the
    // default "all active sessions archived" empty state.
    await waitFor(async () => (await archivedToggle().count()) > 0, {
      desc: 'archived toggle visible when all sessions archived',
    })
    if (/Hide archived/.test(await archivedToggle().innerText())) {
      await archivedToggle().click()
    }
    await waitFor(
      async () => /Show archived \(2\)/.test(await archivedToggle().innerText()),
      { desc: 'all-archived toggle shows total count in hidden state' },
    )
    // The empty-state affordance includes a "Show archived (N)" button.
    const emptyAffordance = page.locator('.empty-state button', { hasText: 'Show archived' })
    if ((await emptyAffordance.count()) > 0) {
      await emptyAffordance.first().click()
      await waitFor(async () => (await visibleRows().count()) === 2, {
        desc: 'empty-state affordance reveals archived sessions',
      })
    } else {
      await archivedToggle().click()
      await waitFor(async () => (await visibleRows().count()) === 2, {
        desc: 'toggle reveals all archived sessions',
      })
    }

    consoleGuard.assertClean()
    runner.pass('session-archive')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: session trash (soft delete, undo, Recently deleted dialog) -----
// Creates a session, deletes it through the row ... menu confirm path, asserts
// the row disappears, the server session list no longer includes it, and the
// bounded "Deleted ..." notice with an Undo action appears. Undo restores it to
// the sidebar and the /api/sessions list and removes it from the trash list.
// Deleting again, opening the sidebar footer "Recently deleted..." dialog, and
// restoring from the dialog returns it. A final delete + explicit permanent
// delete in the dialog empties the trash entry.
async function scenarioSessionTrash(runner) {
  const SESSION_TITLE = 'E2E trash session'
  const be = await startBackend({ kind: 'mock' })
  const wsDir = tmpDir('tb-e2e-ws-trash')
  const wsName = path.basename(wsDir)
  const { context, page, consoleGuard } = await newScenarioPage()

  const rowByTitle = (title) =>
    page.locator('.session-row', { has: page.locator(`.session-title:text-is("${title}")`) })
  const openRowMenu = async (title) => {
    const row = rowByTitle(title).first()
    await row.hover()
    const trigger = row.locator('.row-menu-trigger')
    await trigger.focus()
    await page.keyboard.press('ArrowDown')
    const menu = page.locator('.row-menu')
    await menu.waitFor({ state: 'visible' })
    return menu
  }
  const deleteSessionViaMenu = async (title) => {
    const menu = await openRowMenu(title)
    await menu.locator('button[data-menu-action="delete"]').click()
    await menu.locator('button[aria-label="Confirm delete session"]').click()
    await waitFor(async () => (await rowByTitle(title).count()) === 0, {
      desc: `${title} removed from sidebar after delete`,
    })
  }
  const readSessions = async () => {
    const res = await fetch(`${be.base}/api/sessions`)
    assert.equal(res.status, 200, `GET /api/sessions -> HTTP ${res.status}`)
    return res.json()
  }
  const readTrash = async () => {
    const res = await fetch(`${be.base}/api/sessions/trash`)
    assert.equal(res.status, 200, `GET /api/sessions/trash -> HTTP ${res.status}`)
    const body = await res.json()
    return Array.isArray(body?.entries) ? body.entries : []
  }
  const openRecentlyDeleted = async () => {
    await page.locator('button.footer-action[title="Recently deleted sessions"]').click()
    const dialog = page.getByRole('dialog').filter({
      has: page.getByRole('heading', { name: 'Recently deleted' }),
    })
    await dialog.waitFor({ state: 'visible' })
    return dialog
  }

  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, SESSION_TITLE)
    await waitFor(async () => (await rowByTitle(SESSION_TITLE).count()) === 1, {
      desc: 'session created and visible in sidebar',
    })

    // 1) Delete through row ... menu confirm path; assert row gone, server list
    // no longer includes it, and bounded notice with Undo action appears.
    const sessionName = await sessionNameByTitle(be.base, SESSION_TITLE)
    await deleteSessionViaMenu(SESSION_TITLE)

    await waitFor(async () => {
      const sessions = await readSessions()
      return !sessions.some((s) => s?.title === SESSION_TITLE || s?.name === SESSION_TITLE)
    }, { desc: 'deleted session absent from /api/sessions' })

    const notice = page.locator('.command-notice')
    await waitFor(async () => (await notice.count()) > 0, {
      desc: 'bounded delete notice appears',
    })
    await waitFor(async () => {
      const text = await notice.locator('.command-notice-text').innerText().catch(() => '')
      return text.includes('Deleted')
    }, { desc: 'delete notice reports the deletion' })
    const undoAction = notice.locator('.command-notice-action', { hasText: 'Undo' })
    await waitFor(async () => (await undoAction.count()) > 0, {
      desc: 'delete notice offers an Undo action',
    })

    // 2) Click Undo; session returns to sidebar and /api/sessions; trash list
    // no longer contains that entry.
    await undoAction.first().click()
    await waitFor(async () => (await rowByTitle(SESSION_TITLE).count()) === 1, {
      desc: 'session restored to sidebar after Undo',
    })
    await waitFor(async () => {
      const sessions = await readSessions()
      return sessions.some((s) => s?.title === SESSION_TITLE)
    }, { desc: 'restored session present in /api/sessions' })
    await waitFor(async () => {
      const entries = await readTrash()
      return !entries.some((e) => e?.name === sessionName)
    }, { desc: 'restored session absent from trash list' })

    // 3) Delete again, open Recently deleted..., restore from dialog, assert return.
    const sessionNameBeforeDelete = await sessionNameByTitle(be.base, SESSION_TITLE)
    await deleteSessionViaMenu(SESSION_TITLE)
    await waitFor(async () => {
      const entries = await readTrash()
      return entries.some((e) => e?.name === sessionNameBeforeDelete)
    }, { desc: 'deleted session appears in trash list' })

    let dialog = await openRecentlyDeleted()
    const trashRow = dialog.locator('.trash-row', { hasText: sessionNameBeforeDelete }).first()
    await waitFor(async () => (await trashRow.count()) === 1, {
      desc: 'Recently deleted dialog lists the session by name',
    })
    await trashRow.locator('button', { hasText: 'Restore' }).first().click()
    await waitFor(async () => (await rowByTitle(SESSION_TITLE).count()) === 1, {
      desc: 'session restored from Recently deleted dialog',
    })
    await waitFor(async () => {
      const entries = await readTrash()
      return !entries.some((e) => e?.name === sessionNameBeforeDelete)
    }, { desc: 'restored session removed from trash list after dialog restore' })
    await page.keyboard.press('Escape')
    await waitFor(async () => (await dialog.isVisible().catch(() => false)) === false, {
      desc: 'Recently deleted dialog closed after restore',
    })

    // Delete once more, permanently delete from dialog, assert entry gone / empty.
    const sessionNameBeforePurge = await sessionNameByTitle(be.base, SESSION_TITLE)
    await deleteSessionViaMenu(SESSION_TITLE)
    await waitFor(async () => {
      const entries = await readTrash()
      return entries.some((e) => e?.name === sessionNameBeforePurge)
    }, { desc: 'session back in trash before permanent delete' })

    dialog = await openRecentlyDeleted()
    const purgeRow = dialog.locator('.trash-row', { hasText: sessionNameBeforePurge }).first()
    await waitFor(async () => (await purgeRow.count()) === 1, {
      desc: 'Recently deleted dialog lists the session before permanent delete',
    })
    await purgeRow.locator('button', { hasText: 'Delete permanently' }).first().click()
    const confirmPurge = purgeRow.locator('button', { hasText: 'Confirm delete permanently' }).first()
    await confirmPurge.waitFor({ state: 'visible' })
    await confirmPurge.click()
    await waitFor(async () => (await purgeRow.count()) === 0, {
      desc: 'permanently deleted session removed from trash dialog',
    })
    await waitFor(async () => {
      const entries = await readTrash()
      return !entries.some((e) => e?.name === sessionNameBeforePurge)
    }, { desc: 'permanently deleted session absent from trash list' })
    // The dialog shows an explicit empty state when no entries remain.
    await waitFor(
      async () =>
        (await dialog.getByText('No recently deleted sessions.').count()) > 0 ||
        (await dialog.locator('.trash-row').count()) === 0,
      { desc: 'trash dialog is empty after permanent delete' },
    )

    consoleGuard.assertClean()
    runner.pass('session-trash')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: persisted run history dialog -----------------------------------
// Creates a session with a completed mock run, opens "Run history…" from the row
// menu, asserts the dialog opens for that session, lists at least one persisted
// run, opens/auto-selects a timeline, the Refresh control refetches (request
// tracking), Escape/close returns focus, and the console guard stays clean.

async function scenarioRunHistory(runner) {
  const SESSION_TITLE = 'E2E run history'
  const be = await startBackend({ kind: 'mock' })
  const wsDir = tmpDir('tb-e2e-ws-run-history')
  const wsName = path.basename(wsDir)
  const { context, page, consoleGuard } = await newScenarioPage()

  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, SESSION_TITLE)

    await sendTask(page, TASK_TEXT)
    await waitForRunEnd(page)
    await page.locator('.chat-group.side-senior .bubble.bubble-highlight').waitFor({ timeout: 15000 })

    const sessionName = await sessionNameByTitle(be.base, SESSION_TITLE)

    // Open "Run history…" via the row menu keyboard path.
    const row = page.locator('.session-row', { hasText: SESSION_TITLE }).first()
    const trigger = row.locator('.row-menu-trigger')
    await trigger.focus()
    await page.keyboard.press('ArrowDown')
    const rowMenu = page.locator('.row-menu')
    await rowMenu.waitFor({ state: 'visible' })
    await rowMenu.locator('button[data-menu-action="run-history"]').click()
    await rowMenu.waitFor({ state: 'hidden' })

    const dialog = page.locator('[role="dialog"]').filter({
      has: page.getByRole('heading', { name: 'Run history' }),
    })
    await dialog.waitFor({ state: 'visible' })
    assert.match(
      await dialog.innerText(),
      new RegExp(SESSION_TITLE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      'run history dialog identifies the session',
    )

    // At least one persisted run is listed and auto-selected with a timeline.
    const runItems = dialog.locator('.rh-run-item')
    await waitFor(async () => (await runItems.count()) >= 1, {
      desc: 'run history lists at least one persisted run',
    })
    await waitFor(async () => (await dialog.locator('.rh-run-item.is-active').count()) === 1, {
      desc: 'run history auto-selects a run',
    })
    await waitFor(async () => (await dialog.locator('.rh-detail-title').count()) === 1, {
      desc: 'run history opens a timeline/detail for the selected run',
    })
    assert.ok(
      (await dialog.locator('.rh-summary dt').count()) >= 1,
      'run timeline shows summary rows',
    )

    // Refresh control refetches (request tracking).
    const runsPath = `/api/sessions/${encodeURIComponent(sessionName)}/runs`
    let refreshSeen = false
    const onRequest = (req) => {
      try {
        const url = new URL(req.url())
        if (req.method() === 'GET' && url.pathname === runsPath) refreshSeen = true
      } catch {}
    }
    page.on('request', onRequest)
    await dialog.getByRole('button', { name: 'Refresh' }).click()
    await waitFor(async () => refreshSeen === true, {
      desc: 'Refresh refetches the session runs list',
    })
    page.off('request', onRequest)
    await waitFor(async () => (await dialog.locator('.rh-run-item').count()) >= 1, {
      desc: 'run list still present after refresh',
    })

    // Escape closes the dialog and returns focus.
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await waitFor(
      async () =>
        page.evaluate(() => !document.activeElement?.closest('[role="dialog"]')),
      { desc: 'focus returns after Escape closes run history' },
    )

    // Re-open and close via the dialog close control, also returning focus.
    await trigger.focus()
    await page.keyboard.press('ArrowDown')
    await rowMenu.waitFor({ state: 'visible' })
    await rowMenu.locator('button[data-menu-action="run-history"]').click()
    await dialog.waitFor({ state: 'visible' })
    const closeBtn = dialog.getByRole('button', { name: 'Close dialog' })
    await closeBtn.click()
    await dialog.waitFor({ state: 'hidden' })
    await waitFor(
      async () =>
        page.evaluate(() => !document.activeElement?.closest('[role="dialog"]')),
      { desc: 'focus returns after close button closes run history' },
    )

    consoleGuard.assertClean()
    runner.pass('run-history')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: Settings -> Advanced auto-compaction (wave 25) ---------------------
//
// The card edits the server's persisted run-level context budgets (the
// `compaction` section of sessions/settings.json). The backend here is the real
// TypeScript server, so /api/settings persistence is real and offline: strict
// validation blocks a bad value before any PUT, a valid save persists the
// section, and the values plus their honest effective/source lines survive a
// page reload.

async function scenarioSettingsAdvanced(runner) {
  const be = await startBackend({ kind: 'mock' })
  const { context, page, consoleGuard } = await newScenarioPage()
  const COMPACTION_KEYS = [
    'threshold_chars',
    'threshold_tokens',
    'keep_recent_chars',
    'context_window',
  ]
  const puts = []
  page.on('request', (request) => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/settings') {
      puts.push(request.postData() ?? '')
    }
  })
  const getSettings = async () => {
    const res = await fetch(`${be.base}/api/settings`)
    assert.equal(res.status, 200, `GET /api/settings -> HTTP ${res.status}`)
    return res.json()
  }
  const openAdvanced = async () => {
    await page.locator('button.footer-action[title="Settings"]').click()
    const dialog = page.locator('[role="dialog"][aria-labelledby="settings-dialog-title"]')
    await dialog.waitFor({ state: 'visible' })
    await dialog.getByRole('button', { name: 'Advanced', exact: true }).click()
    const pane = dialog.locator('[role="region"][aria-label="Advanced"]')
    await pane.waitFor({ state: 'visible' })
    await pane.locator('#advanced-compaction-heading').waitFor({ state: 'visible' })
    return { dialog, pane }
  }
  const saveButton = (dialog) =>
    dialog.locator('.settings-footer-actions button.n-button--primary-type').first()

  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    const { dialog, pane } = await openAdvanced()
    assert.equal(
      (await pane.locator('#advanced-compaction-heading').innerText()).trim(),
      'Auto-compaction',
    )
    // The card renders its heading before GET /api/settings resolves; wait for
    // the first real input so allInnerTexts() cannot race the async load.
    await pane.locator('#compaction-threshold_chars').waitFor({ state: 'visible' })
    await pane.locator('#acceptance-command').waitFor({ state: 'visible' })
    const pinnedCommand = JSON.parse(await pane.locator('#acceptance-command').inputValue())
    assert.equal(pinnedCommand[0], process.execPath, 'the startup verifier executable is effective')
    assert.match(await pane.innerText(), /Pinned by this server process's startup options/)
    assert.equal(await pane.locator('#acceptance-timeout').inputValue(), '30000')
    assert.equal(await pane.locator('#acceptance-command').isDisabled(), true)
    assert.equal(await pane.locator('#acceptance-timeout').isDisabled(), true)
    assert.match(
      await pane.locator('#advanced-acceptance-heading').locator('..').locator('.n-checkbox').getAttribute('class'),
      /n-checkbox--disabled/,
    )
    assert.equal(
      await pane.getByRole('button', { name: 'Reset to displayed values' }).isDisabled(),
      true,
    )
    await pane.locator('#acceptance-timeout').evaluate((el) => {
      el.value = '45000'
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const labels = (await pane.locator('.compaction-field label').allInnerTexts()).map((text) =>
      text.trim(),
    )
    assert.deepEqual(labels, [
      'Threshold (chars)',
      'Threshold (tokens)',
      'Keep recent (chars)',
      'Context window (tokens)',
    ])
    for (const key of COMPACTION_KEYS) {
      const input = pane.locator(`#compaction-${key}`)
      assert.equal(await input.getAttribute('type'), 'number', `${key} is a number input`)
      assert.equal(await input.getAttribute('min'), '0', `${key} rejects negatives by its floor`)
      assert.equal(
        await input.getAttribute('aria-describedby'),
        `compaction-${key}-effective`,
        `${key} is described by its effective-value line`,
      )
      assert.match(
        await pane.locator(`#compaction-${key}-effective`).innerText(),
        /^Effective: /,
        `${key} shows its effective value and source`,
      )
    }
    assert.equal(
      (await pane.locator('#compaction-threshold_chars-effective').innerText()).trim(),
      'Effective: not configured',
      'nothing is persisted yet, so the first budget is honestly not configured',
    )

    // Native constraint validation already refuses a negative budget: the
    // number input's floor makes the form invalid, so the browser blocks the
    // submit before the app's own handler runs and nothing is PUT. The app's
    // strict parser must still catch values the browser accepts, so the next
    // step uses `1e3` (native-valid, not a plain whole number).
    const threshold = pane.locator('#compaction-threshold_chars')
    await threshold.fill('-5')
    assert.equal(
      await threshold.evaluate((el) => el.checkValidity()),
      false,
      'the number input natively rejects a negative budget',
    )
    await saveButton(dialog).click()
    assert.equal(puts.length, 0, 'the native negative rejection must not send a PUT')
    assert.equal(await dialog.isVisible(), true, 'the blocked save leaves Settings open')

    // Strict app validation: a native-valid but non-whole value is an inline
    // `role=alert` on the field plus the footer alert, and blocks the save
    // before any PUT reaches the backend.
    await threshold.fill('1e3')
    await saveButton(dialog).click()
    const fieldError = pane.locator('.compaction-error[role="alert"]')
    await fieldError.waitFor({ state: 'visible' })
    assert.equal(
      (await fieldError.innerText()).trim(),
      'Enter a whole number of 0 or more (0 = off/unknown).',
    )
    assert.equal(
      await pane.locator('#compaction-threshold_chars').getAttribute('aria-invalid'),
      'true',
      'the rejected input is marked invalid for assistive tech',
    )
    const footerError = dialog.locator('.settings-footer-error[role="alert"]')
    await footerError.waitFor({ state: 'visible' })
    assert.equal(
      (await footerError.innerText()).trim(),
      'Fix the highlighted auto-compaction values before saving.',
    )
    assert.equal(puts.length, 0, 'the invalid form must not send PUT /api/settings')

    // A corrected form saves through the dialog's single Save action.
    await pane.locator('#compaction-threshold_chars').fill('64000')
    await pane.locator('#compaction-keep_recent_chars').fill('8000')
    assert.equal(
      await pane.locator('.compaction-error').count(),
      0,
      'editing the field clears its inline error',
    )
    await saveButton(dialog).click()
    await dialog.waitFor({ state: 'hidden', timeout: 15000 })
    const saved = await getSettings()
    assert.equal(puts.length, 1, 'only the valid save may reach PUT /api/settings')
    assert.match(puts[0], /"compaction"/, 'the save carries the compaction section')
    assert.doesNotMatch(puts[0], /"acceptance"/, 'an untouched pinned overlay is never persisted')
    assert.equal(saved.compaction.threshold_chars.persisted, 64000)
    assert.equal(saved.compaction.threshold_chars.effective, 64000)
    assert.equal(saved.compaction.threshold_chars.source, 'persisted')
    assert.equal(saved.compaction.keep_recent_chars.persisted, 8000)
    assert.equal(saved.compaction.threshold_tokens.persisted, 0)
    assert.equal(saved.compaction.context_window.persisted, 0)
    const onDisk = JSON.parse(fs.readFileSync(path.join(be.dir, 'settings.json'), 'utf-8'))
    assert.deepEqual(
      onDisk.compaction,
      { threshold_chars: 64000, threshold_tokens: 0, keep_recent_chars: 8000, context_window: 0 },
      'sessions/settings.json persists the four budgets (zeros stay 0)',
    )

    // Reload: the persisted budgets seed the form and their effective lines.
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    const reopened = await openAdvanced()
    assert.equal(await reopened.pane.locator('#compaction-threshold_chars').inputValue(), '64000')
    assert.equal(await reopened.pane.locator('#compaction-keep_recent_chars').inputValue(), '8000')
    assert.equal(
      (await reopened.pane.locator('#compaction-threshold_chars-effective').innerText()).trim(),
      'Effective: 64000',
    )
    assert.equal(
      (await reopened.pane.locator('#compaction-keep_recent_chars-effective').innerText()).trim(),
      'Effective: 8000',
    )
    for (const key of ['threshold_tokens', 'context_window']) {
      assert.equal(
        (await reopened.pane.locator(`#compaction-${key}-effective`).innerText()).trim(),
        'Effective: not configured',
        `${key} keeps its honest not-configured line`,
      )
    }
    await reopened.dialog.getByRole('button', { name: 'Close settings' }).click()
    await reopened.dialog.waitFor({ state: 'hidden' })

    consoleGuard.assertClean()
    runner.pass('settings-advanced')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- scenario: Settings -> Advanced -> Telemetry (real backend) ----------------
// Opens the Telemetry card against the real backend, asserts it loads without
// polling (uptime/since and the fixed counter/gauge labels, all-zero valid),
// the Refresh button refetches, and there is no console error.

async function scenarioSettingsTelemetry(runner) {
  const be = await startBackend({ kind: 'mock' })
  const { context, page, consoleGuard } = await newScenarioPage()
  const metricsRequests = []
  page.on('request', (request) => {
    if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/metrics') {
      metricsRequests.push(request.url())
    }
  })
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    await page.locator('button.footer-action[title="Settings"]').click()
    const dialog = page.locator('[role="dialog"][aria-labelledby="settings-dialog-title"]')
    await dialog.waitFor({ state: 'visible' })
    await dialog.getByRole('button', { name: 'Advanced', exact: true }).click()
    const pane = dialog.locator('[role="region"][aria-label="Advanced"]')
    await pane.waitFor({ state: 'visible' })
    await pane.locator('#advanced-telemetry-heading').waitFor({ state: 'visible' })

    // The card loads on mount; wait for the rendered metrics (not the loading note).
    await waitFor(
      async () => (await pane.locator('.telemetry-meta').count()) > 0,
      { desc: 'telemetry metrics to load' },
    )
    assert.equal(
      (await pane.locator('#advanced-telemetry-heading').innerText()).trim(),
      'Telemetry',
    )

    const metaLabels = await pane.locator('.telemetry-meta-row dt').allTextContents()
    assert.deepEqual(metaLabels.map((t) => t.trim()), ['Uptime', 'Since'])

    const groupTitles = await pane.locator('.telemetry-group-title').allTextContents()
    assert.deepEqual(groupTitles.map((t) => t.trim()), ['Counters', 'Gauges'])

    const counterLabels = await pane
      .locator('.telemetry-group')
      .filter({ has: page.locator('.telemetry-group-title:text-is("Counters")') })
      .locator('.telemetry-row dt')
      .allTextContents()
    assert.deepEqual(counterLabels.map((t) => t.trim()), [
      'Runs submitted',
      'Runs completed',
      'Runs failed',
      'Runs cancelled',
      'Tool calls',
      'Tool errors',
      'Approvals requested',
      'Approvals allowed',
      'Approvals denied',
      'Input tokens',
      'Output tokens',
    ])

    const gaugeLabels = await pane
      .locator('.telemetry-group')
      .filter({ has: page.locator('.telemetry-group-title:text-is("Gauges")') })
      .locator('.telemetry-row dt')
      .allTextContents()
    assert.deepEqual(gaugeLabels.map((t) => t.trim()), [
      'Active runs',
      'Queued runs',
      'Runs awaiting approval',
      'SSE clients',
    ])

    // All-zero values are valid; just assert numeric cells rendered.
    const values = await pane.locator('.telemetry-row dd').allTextContents()
    assert.equal(values.length, 15, '15 metric values rendered')
    for (const value of values) {
      assert.match(value.trim(), /^\d+$/, `metric value is numeric: ${value}`)
    }

    const requestsBeforeRefresh = metricsRequests.length
    assert.ok(requestsBeforeRefresh >= 1, 'initial telemetry load fetched /api/metrics')

    await pane.getByRole('button', { name: 'Refresh' }).click()
    await waitFor(
      async () => metricsRequests.length > requestsBeforeRefresh,
      { desc: 'Refresh to refetch /api/metrics' },
    )
    await waitFor(
      async () => (await pane.locator('.telemetry-meta').count()) > 0,
      { desc: 'telemetry metrics still rendered after refresh' },
    )

    consoleGuard.assertClean()
    runner.pass('settings-telemetry')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- scenario: dedicated helper-subagent route in Settings ----------------------------

async function scenarioSettingsSubagent(runner) {
  const be = await startBackend({ kind: 'mock' })
  const { context, page, consoleGuard } = await newScenarioPage()
  const puts = []
  page.on('request', (request) => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/settings') {
      puts.push(request.postData() ?? '')
    }
  })
  const getSettings = async () => {
    const res = await fetch(`${be.base}/api/settings`)
    assert.equal(res.status, 200, `GET /api/settings -> HTTP ${res.status}`)
    return res.json()
  }
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await page.locator('button.footer-action[title="Settings"]').click()
    const dialog = page.locator('[role="dialog"][aria-labelledby="settings-dialog-title"]')
    await dialog.waitFor({ state: 'visible' })
    // Settings opens on Models & roles by default; the helper route is the
    // third card after Senior and Junior.
    const card = dialog.locator('.role-card--subagent')
    await card.waitFor({ state: 'visible' })
    assert.match(await card.innerText(), /Subagent/)
    assert.match(await card.innerText(), /Isolated helper spawned by the Senior/)
    assert.match(await card.innerText(), /approved workspace changes/)
    const model = card.locator('input[placeholder="e.g. spark-x2.6-4b@q4_k_m"]')
    const base = card.locator('input[placeholder="http://127.0.0.1:1234/v1"]')
    const key = card.locator('input[type="password"]')
    await model.fill('helper-e2e-model')
    await base.fill('http://127.0.0.1:9/v1')
    await key.fill('helper-e2e-key')
    await dialog
      .locator('.settings-footer-actions button.n-button--primary-type')
      .first()
      .click()
    await dialog.waitFor({ state: 'hidden', timeout: 15000 })

    const saved = await getSettings()
    assert.equal(saved.subagent.provider_ref, null)
    assert.equal(saved.subagent.model, 'helper-e2e-model')
    assert.equal(saved.subagent.base_url, 'http://127.0.0.1:9/v1')
    assert.equal(saved.subagent.api_key_set, true)
    assert.ok(puts.some((body) => body.includes('"subagent"')), 'the save carries the helper section')
    assert.ok(puts.some((body) => body.includes('helper-e2e-model')))
    const onDisk = JSON.parse(fs.readFileSync(path.join(be.dir, 'settings.json'), 'utf-8'))
    assert.equal(onDisk.subagent.model, 'helper-e2e-model')
    assert.ok(!onDisk.subagent.api_key.includes('helper-e2e-key'), 'the helper key is sealed')

    // Reload: the persisted route seeds the card, and the key stays masked.
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await page.locator('button.footer-action[title="Settings"]').click()
    await dialog.waitFor({ state: 'visible' })
    const reopened = dialog.locator('.role-card--subagent')
    await reopened.waitFor({ state: 'visible' })
    assert.equal(
      await reopened.locator('input[placeholder="e.g. spark-x2.6-4b@q4_k_m"]').inputValue(),
      'helper-e2e-model',
    )
    assert.equal(
      await reopened.locator('input[placeholder="http://127.0.0.1:1234/v1"]').inputValue(),
      'http://127.0.0.1:9/v1',
    )
    assert.match(
      await reopened.locator('input[type="password"]').getAttribute('placeholder'),
      /set — type a new value to replace/,
    )

    consoleGuard.assertClean()
    runner.pass('settings-subagent')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- scenario: selecting a provider preset syncs the role base URL ---------------------

async function scenarioSettingsPresetSync(runner) {
  const be = await startBackend({ kind: 'mock' })
  const { context, page, consoleGuard } = await newScenarioPage()
  const puts = []
  page.on('request', (request) => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/settings') {
      puts.push(request.postData() ?? '')
    }
  })
  const LMSTUDIO_URL = 'http://localhost:1234/v1'
  const STALE_URL = 'https://opencode.example/v1'
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await page.locator('button.footer-action[title="Settings"]').click()
    const dialog = page.locator('[role="dialog"][aria-labelledby="settings-dialog-title"]')
    await dialog.waitFor({ state: 'visible' })
    const card = dialog.locator('.role-card--senior')
    await card.waitFor({ state: 'visible' })

    // Stage the reported bug: a stale Manual base URL still in the field while
    // the Connection dropdown moves to the lmstudio preset. The fix must sync
    // the field to the preset URL; a save must persist that URL, not the stale
    // one (routing used the preset, but the stored fallback did not).
    const base = card.locator('input[placeholder="http://127.0.0.1:1234/v1"]')
    await base.fill(STALE_URL)
    await card.locator('.n-base-selection').click()
    await page.locator('.n-base-select-option', { hasText: 'lmstudio' }).first().click()
    await waitFor(async () => (await base.inputValue()) === LMSTUDIO_URL, {
      desc: 'Senior base URL to sync to the lmstudio preset URL',
    })
    assert.equal(await base.inputValue(), LMSTUDIO_URL)
    assert.ok(await base.isDisabled(), 'a preset-supplied base URL is not editable')

    await dialog
      .locator('.settings-footer-actions button.n-button--primary-type')
      .first()
      .click()
    await dialog.waitFor({ state: 'hidden', timeout: 15000 })

    const saved = await (await fetch(`${be.base}/api/settings`)).json()
    assert.equal(saved.senior.provider_ref, 'lmstudio')
    assert.equal(saved.senior.base_url, LMSTUDIO_URL)
    assert.ok(
      puts.some((body) => body.includes('"provider_ref":"lmstudio"')),
      'the save PUT carries the preset ref',
    )
    assert.ok(
      puts.some((body) => body.includes(LMSTUDIO_URL)),
      'the save PUT carries the synced preset base URL',
    )
    assert.ok(
      !puts.some((body) => body.includes(STALE_URL)),
      'the stale Manual base URL must not be persisted',
    )
    const onDisk = JSON.parse(fs.readFileSync(path.join(be.dir, 'settings.json'), 'utf-8'))
    assert.equal(onDisk.senior.base_url, LMSTUDIO_URL)

    // Reload: the persisted route seeds the card with the preset + its URL.
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await page.locator('button.footer-action[title="Settings"]').click()
    await dialog.waitFor({ state: 'visible' })
    const reopened = dialog.locator('.role-card--senior')
    await reopened.waitFor({ state: 'visible' })
    await waitFor(
      async () =>
        (await reopened.locator('input[placeholder="http://127.0.0.1:1234/v1"]').inputValue()) ===
        LMSTUDIO_URL,
      { desc: 'reopened Senior base URL to show the persisted preset URL' },
    )

    consoleGuard.assertClean()
    runner.pass('settings-preset-sync')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- scenario: Settings → MCP + the /status MCP block ---------------------------

async function scenarioSettingsMcp(runner) {
  // Phase 1 — no MCP config at all: the section renders the honest empty state
  // and the API reports nothing configured with no lastRun.
  const be = await startBackend({ kind: 'mock' })
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await page.locator('button.footer-action[title="Settings"]').click()
    const dialog = page.locator('[role="dialog"][aria-labelledby="settings-dialog-title"]')
    await dialog.waitFor({ state: 'visible' })
    await dialog.locator('.settings-nav-item', { hasText: 'MCP' }).click()
    const pane = dialog.locator('.settings-pane[aria-label="MCP"]')
    await pane.waitFor({ state: 'visible' })
    await waitFor(async () => (await pane.locator('.mcp-note').count()) === 1, {
      desc: 'the MCP empty-state note',
    })
    assert.match(await pane.locator('.mcp-note').innerText(), /No MCP servers configured/)

    const empty = await (await fetch(`${be.base}/api/mcp`)).json()
    assert.deepEqual(empty.configured, [])
    assert.equal(empty.lastRun, null)

    consoleGuard.assertClean()
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
  }

  // Phase 2 — a config naming a guaranteed-fail fast local stub server. The
  // configured row shows in Settings; a mock run records the failed load in
  // lastRun; the /status dialog's MCP block shows the ✗ row.
  const mcpDir = tmpDir('tb-e2e-mcp')
  const mcpConfigPath = path.join(mcpDir, 'mcp.json')
  fs.writeFileSync(
    mcpConfigPath,
    JSON.stringify({
      mcpServers: {
        'e2e-fail': { command: process.execPath, args: ['-e', 'process.exit(1)'], role: 'shared' },
      },
    }),
  )
  const be2 = await startBackend({ kind: 'mock', mcpConfig: mcpConfigPath })
  const wsDir = tmpDir('tb-e2e-ws-mcp')
  const wsName = path.basename(wsDir)
  const context2 = await browser.newContext()
  const page2 = await context2.newPage()
  const consoleGuard2 = attachConsoleGuard(page2)
  try {
    await page2.goto(be2.base)
    await page2.locator('nav[aria-label="Sessions"]').waitFor()
    await page2.locator('button.footer-action[title="Settings"]').click()
    const dialog = page2.locator('[role="dialog"][aria-labelledby="settings-dialog-title"]')
    await dialog.waitFor({ state: 'visible' })
    await dialog.locator('.settings-nav-item', { hasText: 'MCP' }).click()
    const pane = dialog.locator('.settings-pane[aria-label="MCP"]')
    await pane.waitFor({ state: 'visible' })
    const card = pane.locator('.mcp-card')
    await card.waitFor({ state: 'visible' })
    assert.equal((await card.locator('.mcp-card-title').allInnerTexts()).join(''), 'e2e-fail')
    assert.match(await card.innerText(), /config/)
    assert.match(await card.innerText(), /stdio/)
    assert.match(await card.innerText(), /role: shared/)
    assert.match(await card.innerText(), /process\.exit\(1\)/)

    // The documented contract, straight from the backend: the configured view
    // and (before any run) the absent lastRun.
    const before = await (await fetch(`${be2.base}/api/mcp`)).json()
    assert.equal(before.configured.length, 1)
    assert.deepEqual(
      {
        name: before.configured[0].name,
        source: before.configured[0].source,
        plugin: before.configured[0].plugin,
        role: before.configured[0].role,
        transport: before.configured[0].transport,
      },
      { name: 'e2e-fail', source: 'config', plugin: null, role: 'shared', transport: 'stdio' },
    )
    assert.match(before.configured[0].target, /process\.exit\(1\)/)
    assert.equal(before.lastRun, null)
    await dialog.locator('button[aria-label="Close settings"]').click()
    await dialog.waitFor({ state: 'hidden', timeout: 15000 })

    // One mock turn: the MCP load fails per-server (fail-soft) and records.
    // The run record (not the composer chrome) is the deterministic signal:
    // wait for a terminal status, then for the recorded MCP outcome.
    await ensureWorkspace(page2, wsDir, wsName)
    await selectWorkspaceFilter(page2, wsName)
    await createSession(page2, 'E2E MCP session')
    await sendTask(page2, TASK_TEXT)
    await waitFor(
      async () => {
        const runs = await (await fetch(`${be2.base}/api/runs`)).json()
        return (
          Array.isArray(runs) &&
          runs.some((run) => typeof run.status === 'string' && run.status !== 'running' &&
            run.status !== 'queued' && run.status !== 'waiting')
        )
      },
      { timeout: 90000, desc: 'the mock run to reach a terminal status' },
    )
    const after = await waitFor(
      async () => {
        const body = await (await fetch(`${be2.base}/api/mcp`)).json()
        return body?.lastRun ? body : null
      },
      { timeout: 15000, desc: 'GET /api/mcp to record the run MCP outcome' },
    )
    assert.match(after.lastRun.session, /\.jsonl$/)
    assert.equal(after.lastRun.servers.length, 1)
    assert.equal(after.lastRun.servers[0].name, 'e2e-fail')
    assert.equal(after.lastRun.servers[0].status, 'failed')
    assert.equal(after.lastRun.servers[0].toolCount, 0)
    assert.ok(
      after.lastRun.servers[0].error && after.lastRun.servers[0].error.length > 0,
      'the failed server carries a bounded error detail',
    )

    // The /status dialog: the MCP block shows the ✗ row and the failed count.
    await page2.locator('textarea.composer-input').fill('/')
    const statusOption = page2.locator('.mention-option', { hasText: '/status' })
    await statusOption.waitFor({ state: 'visible' })
    await statusOption.click()
    const mcpBlock = page2.locator('.status-mcp')
    await mcpBlock.waitFor({ state: 'visible' })
    assert.match(await mcpBlock.locator('.status-mcp-title').innerText(), /MCP — last run/i)
    assert.match(await mcpBlock.locator('.status-mcp-failed').innerText(), /1 failed/)
    const row = mcpBlock.locator('.status-mcp-row--failed')
    assert.equal((await row.locator('.status-mcp-mark').innerText()).trim(), '✗')
    assert.match(await row.locator('.status-mcp-name').innerText(), /e2e-fail/)
    assert.notEqual((await row.locator('.status-mcp-detail').innerText()).trim(), '')

    consoleGuard2.assertClean()
    runner.pass('settings-mcp')
  } finally {
    await context2.close().catch(() => {})
    await killBackend(be2)
    rmTree(mcpDir)
    rmTree(wsDir)
  }
}

// -- scenario: plugins (hermetic) -----------------------------------------------------
// Proves the plugin-management UX end to end: discovery cards, enable + save,
// per-plugin options, explicit reload, load errors, always-on bundle.

async function scenarioPlugins(runner) {
  const beRef = { current: null }
  const pluginsDir = tmpDir('tb-e2e-plugins')
  fs.mkdirSync(pluginsDir, { recursive: true })

  const demoPath = path.join(pluginsDir, 'demo.mts')
  const brokenPath = path.join(pluginsDir, 'broken.mts')
  const packDir = path.join(pluginsDir, 'pack')
  const packCommandsDir = path.join(packDir, 'commands')
  const packSkillDir = path.join(packDir, 'skills', 'demo')

  fs.writeFileSync(
    demoPath,
    [
      "export const description = 'E2E demo plugin v1';",
      "export const configSchema = { type: 'object', properties: { greeting: { type: 'string' } }, additionalProperties: false };",
      "export function register(ctx) { ctx.add_tool('e2e_demo', () => 'ok', { description: 'E2E demo tool', scope: 'shared' }); }",
      '',
    ].join('\n'),
    'utf-8',
  )
  fs.writeFileSync(brokenPath, "throw new Error('e2e plugin boom');\n", 'utf-8')

  fs.mkdirSync(packCommandsDir, { recursive: true })
  fs.mkdirSync(packSkillDir, { recursive: true })
  fs.writeFileSync(
    path.join(packDir, 'plugin.json'),
    JSON.stringify(
      {
        name: 'pack',
        version: '1.2.3',
        description: 'E2E bundle',
        commands: './commands',
        skills: './skills',
      },
      null,
      2,
    ) + '\n',
    'utf-8',
  )
  fs.writeFileSync(
    path.join(packCommandsDir, 'hello.md'),
    ['---', 'description: Say hello', '---', 'Hello from the pack bundle.', ''].join('\n'),
    'utf-8',
  )
  fs.writeFileSync(
    path.join(packSkillDir, 'SKILL.md'),
    ['---', 'name: demo', 'description: Demo bundle skill', '---', 'Demo skill body.', ''].join('\n'),
    'utf-8',
  )

  const be = await startBackend({ kind: 'mock', pluginsDir })
  beRef.current = be
  const { context, page, consoleGuard } = await newScenarioPage()

  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    await page.locator('button.footer-action[title="Settings"]').click()
    let dialog = page.getByRole('dialog').filter({
      has: page.getByRole('heading', { name: 'Settings' }),
    })
    await dialog.waitFor({ state: 'visible' })
    await dialog.locator('.settings-nav-item', { hasText: 'Plugins' }).click()
    let pane = dialog.locator('.settings-pane[aria-label="Plugins"]')
    await pane.waitFor({ state: 'visible' })

    // a. Directory path + demo card state.
    await waitFor(
      async () => {
        const text = await pane.locator('.plugin-directory-path').innerText().catch(() => '')
        return text.trim().length > 0
      },
      { desc: 'plugin directory path is rendered' },
    )
    const dirText = (await pane.locator('.plugin-directory-path').innerText()).trim()
    const norm = (s) => s.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '')
    assert.equal(norm(dirText), norm(pluginsDir), 'plugin directory path names the temp plugins dir')

    let demoCard = pane.locator('article.plugin-card[data-plugin="demo"]')
    await demoCard.waitFor({ state: 'visible' })
    assert.equal(await demoCard.getAttribute('data-enabled'), 'false', 'demo starts disabled')
    // Strict opt-in: unselected code is discovered from metadata only and is
    // never imported, so its exported description/tools are unknown here.
    assert.equal(
      await demoCard.locator('.plugin-card-desc').count(),
      0,
      'unselected demo has no imported description',
    )
    assert.equal(
      (await demoCard.locator('.plugin-kind').innerText()).trim().toLowerCase(),
      'code',
      'demo kind is code',
    )
    assert.doesNotMatch(await demoCard.innerText(), /e2e_demo/, 'unselected demo exposes no tool scope')
    const enableInput = demoCard.locator('.plugin-enable')
    assert.equal(await enableInput.isChecked(), false, 'demo enable checkbox starts unchecked')
    // Options belong to an enabled plugin: a disabled card must not offer an
    // Apply control (options save would otherwise opt the plugin in silently).
    assert.equal(
      await demoCard.locator('#plugin-opt-demo-greeting').count(),
      0,
      'disabled plugin hides its options editor',
    )
    assert.match(
      await demoCard.innerText(),
      /Enable and Save this plugin to load its details and options/,
      'unloaded plugin explains how to load its details',
    )

    // c. Broken plugin stays unimported while unselected (strict opt-in), so
    // its load error cannot surface until an operator enables it.
    const brokenError = pane.locator('.plugin-error', {
      has: page.locator('summary', { hasText: 'broken' }),
    })
    assert.equal(await brokenError.count(), 0, 'unselected broken plugin is never imported')

    // d. Always-on bundle.
    const packItem = pane.locator('.bundle-list-item', {
      has: page.locator('.bundle-list-name', { hasText: 'pack' }),
    })
    await packItem.waitFor({ state: 'visible' })
    assert.match(await packItem.innerText(), /1\.2\.3/, 'pack bundle shows version 1.2.3')
    assert.match(
      await packItem.innerText(),
      /provides commands and skills/,
      'pack bundle advertises commands and skills',
    )

    // e. Enable demo + Save.
    await enableInput.check()
    // A checked-but-unsaved enable is still not server-enabled: the editor
    // stays closed and the card asks for the Save that actually opts in.
    assert.equal(
      await demoCard.locator('#plugin-opt-demo-greeting').count(),
      0,
      'staged enable keeps the options editor closed until Save',
    )
    assert.match(
      await demoCard.innerText(),
      /Save your enable change to load this plugin/,
      'staged enable asks for Save before loading the plugin',
    )
    const saveButton = dialog.locator('.settings-footer-actions button[type="submit"]').first()
    await saveButton.click()
    await waitFor(
      async () => !(await dialog.isVisible().catch(() => false)),
      { desc: 'settings dialog closes after save', timeout: 15000 },
    )
    const settingsAfterEnable = await (await fetch(`${be.base}/api/settings`)).json()
    const enabledPlugins = Array.isArray(settingsAfterEnable?.plugins) ? settingsAfterEnable.plugins : []
    const demoEnabled = enabledPlugins.some((entry) =>
      entry === 'demo' || (entry && typeof entry === 'object' && entry.path === 'demo'),
    )
    assert.equal(demoEnabled, true, 'GET /api/settings includes demo in plugins')

    await page.locator('button.footer-action[title="Settings"]').click()
    dialog = page.getByRole('dialog').filter({
      has: page.getByRole('heading', { name: 'Settings' }),
    })
    await dialog.waitFor({ state: 'visible' })
    await dialog.locator('.settings-nav-item', { hasText: 'Plugins' }).click()
    pane = dialog.locator('.settings-pane[aria-label="Plugins"]')
    await pane.waitFor({ state: 'visible' })
    demoCard = pane.locator('article.plugin-card[data-plugin="demo"]')
    await demoCard.waitFor({ state: 'visible' })
    await waitFor(
      async () => (await demoCard.getAttribute('data-enabled')) === 'true',
      { desc: 'demo card is enabled after save', timeout: 15000 },
    )
    await waitFor(
      async () => (await demoCard.locator('.plugin-card-desc').innerText()).includes('E2E demo plugin v1'),
      { desc: 'enabled demo description v1 visible' },
    )
    await waitFor(
      async () =>
        (await demoCard.locator('.plugin-tool-scope[data-scope="shared"]').innerText()).includes(
          'e2e_demo',
        ),
      { desc: 'enabled demo shared scope lists e2e_demo' },
    )

    // f. Per-plugin options apply.
    const greetingInput = demoCard.locator('#plugin-opt-demo-greeting')
    await greetingInput.waitFor({ state: 'visible', timeout: 15000 })
    await greetingInput.fill('hello')
    const applyButton = demoCard.locator('.plugin-apply-button')
    await applyButton.click()
    await waitFor(
      async () => {
        const text = (await applyButton.innerText().catch(() => '')).trim()
        const errCount = await demoCard.locator('.plugin-apply-error').count().catch(() => 0)
        return text === 'Apply options' && errCount === 0
      },
      { desc: 'plugin options apply finishes cleanly', timeout: 15000 },
    )
    const pluginsAfterApply = await (await fetch(`${be.base}/api/plugins`)).json()
    const demoAfterApply = (pluginsAfterApply?.plugins ?? []).find((p) => p?.name === 'demo')
    assert.ok(demoAfterApply, 'GET /api/plugins includes demo')
    assert.equal(demoAfterApply?.options?.greeting, 'hello', 'demo options.greeting persisted via /api/plugins')
    const settingsAfterApply = await (await fetch(`${be.base}/api/settings`)).json()
    const demoSetting = (settingsAfterApply?.plugins ?? []).find(
      (entry) => entry && typeof entry === 'object' && entry.path === 'demo',
    )
    assert.deepEqual(
      demoSetting?.options,
      { greeting: 'hello' },
      'GET /api/settings carries demo options',
    )

    // g. Rewrite demo on disk, delete broken, reload.
    fs.writeFileSync(
      demoPath,
      [
        "export const description = 'E2E demo plugin v2';",
        "export const configSchema = { type: 'object', properties: { greeting: { type: 'string' } }, additionalProperties: false };",
        "export function register(ctx) { ctx.add_tool('e2e_demo', () => 'ok', { description: 'E2E demo tool', scope: 'shared' }); }",
        '',
      ].join('\n'),
      'utf-8',
    )
    fs.rmSync(brokenPath, { force: true })

    await pane.locator('.plugin-reload').click()
    await waitFor(
      async () => {
        const text = await pane.locator('.plugin-reload-status').innerText().catch(() => '')
        return /Reloaded: 1 code plugin, 1 bundle, 0 load errors/.test(text)
      },
      { desc: 'plugin reload reports 1 code plugin, 1 bundle, 0 load errors', timeout: 15000 },
    )
    await waitFor(
      async () => (await demoCard.locator('.plugin-card-desc').innerText()).includes('E2E demo plugin v2'),
      { desc: 'demo description v2 visible after reload' },
    )
    await waitFor(
      async () => (await pane.locator('.plugin-error', { has: page.locator('summary', { hasText: 'broken' }) }).count()) === 0,
      { desc: 'broken plugin error is gone after reload' },
    )

    // h. /api/plugins agrees.
    const pluginsAfterReload = await (await fetch(`${be.base}/api/plugins`)).json()
    const normDir = (s) => String(s ?? '').replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '')
    assert.equal(
      normDir(pluginsAfterReload?.directory),
      normDir(pluginsDir),
      '/api/plugins directory matches temp plugins dir',
    )
    const demoAfterReload = (pluginsAfterReload?.plugins ?? []).find((p) => p?.name === 'demo')
    assert.ok(demoAfterReload, 'demo present in /api/plugins after reload')
    assert.equal(demoAfterReload?.description, 'E2E demo plugin v2', 'demo description v2 in /api/plugins')
    const errorsAfterReload = Array.isArray(pluginsAfterReload?.errors) ? pluginsAfterReload.errors : []
    assert.equal(errorsAfterReload.length, 0, '/api/plugins reports no load errors after reload')
    const packAfterReload = (pluginsAfterReload?.plugins ?? []).find((p) => p?.name === 'pack')
    assert.ok(packAfterReload, 'pack bundle present in /api/plugins')
    assert.equal(packAfterReload?.kind, 'bundle', 'pack kind is bundle')
    const surfaces = packAfterReload?.surfaces ?? {}
    assert.equal(surfaces.commands === true, true, 'pack bundle exposes commands')
    assert.equal(surfaces.skills === true, true, 'pack bundle exposes skills')

    consoleGuard.assertClean()
    runner.pass('plugins')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(pluginsDir)
    rmTree(be.dir)
  }
}

// -- scenario: real models (opt-in) ---------------------------------------------------

async function scenarioReal(runner) {
  const models = await probeLmStudio()
  if (!models.has(SENIOR_MODEL) || !models.has(JUNIOR_MODEL)) {
    throw new SkipError(
      `LM Studio ${LMSTUDIO_BASE} does not list both models (${SENIOR_MODEL}, ${JUNIOR_MODEL})`,
    )
  }

  const be = await startPlainBackend()
  const wsDir = tmpDir('tb-e2e-ws-real')
  const wsName = path.basename(wsDir)
  const context = await browser.newContext()
  const page = await context.newPage()
  const consoleGuard = attachConsoleGuard(page)
  try {
    // per-role provider/model -> LM Studio (OpenAI-compatible, no api_key needed)
    const put = await fetch(`${be.base}/api/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        senior: { provider: 'openai', base_url: LMSTUDIO_BASE, model: SENIOR_MODEL },
        junior: { provider: 'openai', base_url: LMSTUDIO_BASE, model: JUNIOR_MODEL },
      }),
    })
    assert.ok(put.ok, `PUT /api/settings -> HTTP ${put.status}`)

    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()

    await ensureWorkspace(page, wsDir, wsName)
    await selectWorkspaceFilter(page, wsName)
    await createSession(page, 'E2E real session')

    // the run must take its models from the settings above (provider: null —
    // the composer no longer offers a provider override)
    const t0 = Date.now()
    await sendTask(page, REAL_TASK)

    // the UI POSTs the run; find its id, then follow the event stream ourselves
    const runId = await waitFor(
      async () => {
        const runs = await (await fetch(`${be.base}/api/runs`)).json()
        return runs.length ? runs[0].run_id : null
      },
      { timeout: 15000, desc: 'run record to appear' },
    )
    const events = await followRunEvents(be.base, runId, REAL_DEADLINE_MS)
    const elapsed = Date.now() - t0

    // (b) the stream must close with a completed run
    const end = events.find((e) => e.type === 'run_end')
    assert.ok(end, 'no run_end event on the SSE stream')
    assert.equal(end.status, 'completed', `run_end status: ${end.status}`)

    // (a) the consult cycle envelopes: operator task + senior consult +
    // junior proposal + senior review (+ revision rounds) + senior decision
    const envs = events.filter((e) => e.type === 'envelope').map((e) => e.envelope)
    const kinds = new Set(envs.map((e) => e.kind))
    for (const k of ['consult', 'proposal', 'review', 'decision']) {
      assert.ok(kinds.has(k), `envelope kind "${k}" missing (got: ${[...kinds].join(', ')})`)
    }
    assert.ok(envs.length >= 5, `expected at least 5 envelopes, got ${envs.length}`)

    // UI renders the same chat groups as the mock scenario
    await waitForRunEnd(page)
    const decision = page.locator('.chat-group.side-senior .bubble.bubble-highlight')
    await decision.waitFor({ timeout: 30000 })
    const speakers = new Set(await page.locator('.chat-group .speaker-name').allInnerTexts())
    for (const who of ['You', 'Senior', 'Junior']) {
      assert.ok(speakers.has(who), `speaker "${who}" missing (got: ${[...speakers].join(', ')})`)
    }
    assert.equal(await decision.count(), 1, 'expected exactly one highlighted senior decision')
    assert.equal(
      (
        await page
          .locator('.chat-group.side-senior:has(.bubble.bubble-highlight) .group-header .kind-chip')
          .innerText()
      )
        .trim()
        .toLowerCase(),
      'decision',
    )
    const transcript = await page.locator('.chat-scroll').innerText()
    assert.ok(!transcript.includes('{"v":1'), 'raw protocol JSON visible in chat')
    assert.ok(!transcript.includes('[[TASK]]'), 'raw [[TASK]] marker visible in chat')

    // (c) the run record carries a numeric usage object
    const run = await (await fetch(`${be.base}/api/runs/${runId}`)).json()
    assert.equal(run.status, 'completed', `run record status: ${run.status}`)
    assert.ok(
      run.usage && typeof run.usage === 'object',
      `run record has no usage object (expected keys: model_calls, input_tokens, ` +
        `output_tokens, cached_tokens) — got keys: ${JSON.stringify(Object.keys(run))}`,
    )
    for (const key of ['model_calls', 'input_tokens', 'output_tokens', 'cached_tokens']) {
      const v = run.usage[key]
      assert.ok(
        typeof v === 'number' && Number.isFinite(v),
        `usage.${key} is not numeric (got ${JSON.stringify(v)})`,
      )
    }

    // (d) wall time stayed under the deadline
    assert.ok(
      elapsed < REAL_DEADLINE_MS,
      `run took ${(elapsed / 1000).toFixed(1)}s, deadline is ${REAL_DEADLINE_MS / 60000} min`,
    )

    // (e) the app's browser console stayed clean for the whole run
    consoleGuard.assertClean()

    runner.pass('real')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(wsDir)
    rmTree(be.dir)
  }
}

// -- scenario: async lifecycle races (review defects) -------------------------------------
//
// Four focused regressions for confirmed App.vue async-lifecycle defects. Each
// uses Playwright route interception to make one response deterministic (a held
// session/subagent GET, an aborted run-event stream, a held stop POST) — no
// backend or fixture changes are needed.

/** Escape one literal for an interpolated RegExp source. */
function reEscape(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Rapid A->B session switch with A's detail response held: only the newest
 * load may commit events/selection. On the defect, A's late response
 * re-selected A and repainted its transcript over B.
 */
async function scenarioSessionSwitchRace(runner) {
  const be = await startBackend({ kind: 'mock' })
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await createSession(page, 'Race Alpha')
    await sendTask(page, 'e2e-race-alpha task')
    await waitForRunEnd(page)
    await createSession(page, 'Race Beta')
    await sendTask(page, 'e2e-race-beta task')
    await waitForRunEnd(page)

    const sessions = await (await fetch(`${be.base}/api/sessions`)).json()
    const nameOf = (title) => sessions.find((s) => s.title === title)?.name
    const alpha = nameOf('Race Alpha')
    const beta = nameOf('Race Beta')
    assert.ok(alpha && beta, `both race sessions exist (${JSON.stringify(sessions)})`)

    const row = (title) => page.locator('.session-row').filter({ hasText: title })
    const chatTitle = () => page.locator('.chat-title').innerText()

    // sanity: a normal click on Alpha loads its transcript
    await row('Race Alpha').click()
    await waitFor(async () => (await chatTitle()).trim() === 'Race Alpha', {
      desc: 'Alpha rendered on a normal switch',
    })

    // the race: Alpha's session GET is held; Alpha is clicked, then Beta
    await page.route(new RegExp(`/api/sessions/${reEscape(alpha)}$`), async (route) => {
      await sleep(2500)
      await route.continue()
    })
    await row('Race Alpha').click()
    await row('Race Beta').click()
    // Alpha's held response lands at ~2.5 s; a stale commit would flip the view
    await sleep(3500)
    assert.equal((await chatTitle()).trim(), 'Race Beta', 'stale Alpha load switched the session')
    const chatText = await page.locator('.chat-scroll').innerText()
    assert.match(chatText, /e2e-race-beta/)
    assert.ok(
      !chatText.includes('e2e-race-alpha'),
      'stale Alpha load overwrote Beta transcript',
    )
    consoleGuard.assertClean()
    runner.pass('session-switch-race')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

/**
 * Helper A->B switch with A's detail response held: only the newest open may
 * commit the drawer. On the defect, A's late detail replaced B's drawer
 * content (or A's late error painted over B).
 */
async function scenarioSubagentSwitchRace(runner) {
  const be = await startBackend({ kind: 'mock' })
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    const created = await apiCall(be.base, 'POST', '/api/sessions', {
      title: 'E2E helper race session',
    })
    assert.ok(created.json?.name, `create session -> HTTP ${created.status}`)
    const session = created.json.name
    const now = Date.now()
    const child = (id, label, marker, startedAgo) =>
      [
        { type: 'meta', id, parent_session: session, label, role: 'junior', model: 'e2e-junior', task: `${label} task`, started_at: now - startedAgo },
        { type: 'message', role: 'user', text: `${label} task`, at: now - startedAgo },
        { type: 'message', role: 'assistant', text: `${label} report ${marker}`, at: now - startedAgo + 1000 },
        { type: 'end', status: 'completed', ended_at: now - startedAgo + 2000, result: `${label} report ${marker}`, usage: { model_calls: 1, input_tokens: 10, output_tokens: 5, cached_tokens: 0, cache_write_tokens: 0 } },
      ]
    const storeDir = path.join(be.dir, 'subagents')
    fs.mkdirSync(storeDir, { recursive: true })
    for (const [id, label, marker, ago] of [
      // child ids must satisfy the backend's sub-[a-f0-9]{8,32} shape
      ['sub-aaaa1111', 'Alpha helper', 'ALPHA_RACE_MARKER', 5000],
      ['sub-bbbb2222', 'Beta helper', 'BETA_RACE_MARKER', 3000],
    ]) {
      fs.writeFileSync(
        path.join(storeDir, `${id}.jsonl`),
        child(id, label, marker, ago)
          .map((r) => JSON.stringify(r))
          .join('\n') + '\n',
        'utf-8',
      )
    }

    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await page
      .locator('nav[aria-label="Sessions"]')
      .getByText('E2E helper race session', { exact: true })
      .click()
    const chip = page.locator('.subagent-chip')
    await chip.waitFor({ state: 'visible', timeout: 10000 })
    await chip.click()
    const tree = page.locator('#subagent-tree')
    await tree.waitFor({ state: 'visible' })
    const rows = tree.locator('.subagent-tree-row')
    assert.equal(await rows.count(), 2)

    // hold Alpha's detail GET, then open Alpha followed immediately by Beta
    await page.route(new RegExp(`/api/subagents/sub-aaaa1111$`), async (route) => {
      await sleep(2500)
      await route.continue()
    })
    await rows.filter({ hasText: 'Alpha helper' }).click()
    await rows.filter({ hasText: 'Beta helper' }).click()
    // Alpha's held response lands at ~2.5 s; a stale commit would replace B
    await sleep(3500)
    const drawer = page.locator('.subagent-view')
    await drawer.waitFor({ state: 'visible', timeout: 10000 })
    const drawerText = (await drawer.innerText()).replace(/\s+/g, ' ')
    assert.match(drawerText, /BETA_RACE_MARKER/, 'Beta drawer is rendered')
    assert.ok(
      !drawerText.includes('ALPHA_RACE_MARKER'),
      'stale Alpha detail overwrote the Beta drawer',
    )
    assert.ok(!/not found/i.test(drawerText), 'stale Alpha error painted over the Beta drawer')
    consoleGuard.assertClean()
    runner.pass('subagent-switch-race')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

/**
 * Run-event stream reconnect exhaustion while the backend is still working:
 * every /events request is aborted, the app burns its fast retry budget and
 * must reconcile against the run record — the run stays live (never an
 * invented "completed") and remains stoppable, reconnects continue on a slow
 * record-reconciled cadence, and the UI settles on the real terminal status
 * (cancelled) — not a fabricated completion.
 */
async function scenarioReconnectExhaustion(runner) {
  const be = await startBackend({ kind: 'fixture', scenario: 'slow' })
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    // every run-event stream request fails: reconnects burn the fast budget
    let eventsRequests = 0
    await page.route('**/api/runs/*/events*', (route) => {
      eventsRequests += 1
      route.abort()
    })
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await createSession(page, 'E2E reconnect')
    await sendTask(page, 'e2e reconnect task')
    const stopBtn = page.locator('form[aria-label="New task"] button:has-text("Stop")')
    await stopBtn.waitFor({ timeout: 30000 })
    // 6 fast reconnects at ~1.2 s exhaust the budget ~8 s after the first
    // connect; base finalized the run as "completed" at that point (and, via
    // the instant pool re-adoption, restarted the fast cycle every ~8 s)
    await sleep(9000)
    // the Stop control must still be there, live and clickable — base had
    // already finalized the run as "completed" at this point
    const liveStop = page.locator('form[aria-label="New task"] button:has-text("Stop")')
    assert.equal(await liveStop.count(), 1, 'run must still be live after reconnect exhaustion (no invented completed)')
    assert.equal(
      (await liveStop.innerText()).trim(),
      'Stop',
      'the control must offer Stop, not a terminal label',
    )
    assert.match(
      await page.locator('.activity-line').innerText(),
      /queued|working/i,
      'the run is still presented as active',
    )
    // the sharpened discriminator: after the budget is gone the app must
    // reconnect on a SLOW record-reconciled cadence (~1 per 5 s), not restart
    // the ~1.2 s fast cycle (base: ~8 stream requests per 10 s window)
    const before = eventsRequests
    await sleep(10000)
    const slowCadence = eventsRequests - before
    assert.ok(
      slowCadence > 0 && slowCadence <= 4,
      `reconnects after exhaustion must use the slow cadence (got ${slowCadence} requests in 10 s)`,
    )
    await stopBtn.click()
    await page
      .locator('.toast', { hasText: 'Run stopped' })
      .first()
      .waitFor({ timeout: 20000 })
    const runs = await (await fetch(`${be.base}/api/runs`)).json()
    assert.ok(
      runs.length > 0 && runs.every((r) => r.status === 'cancelled'),
      `backend run records must report the real terminal status: ${JSON.stringify(runs.map((r) => r.status))}`,
    )
    // the scenario itself aborts every run-event stream: Chromium logs one
    // "Failed to load resource" console error per aborted fetch
    consoleGuard.assertClean([/Failed to load resource/])
    runner.pass('reconnect-exhaustion')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

/**
 * Stop A, switch to B while A's stop request is still in flight (held): the
 * stopping state belongs to A's run id and must not leak — B's Stop control
 * stays enabled with the working activity line, and A still finalizes as
 * cancelled in the background.
 */
async function scenarioStopSwitchLeak(runner) {
  const be = await startBackend({ kind: 'fixture', scenario: 'slow' })
  const { context, page, consoleGuard } = await newScenarioPage()
  try {
    // hold every stop response: the leak window is between clicking Stop and
    // the backend's answer, when a session switch lands
    await page.route('**/api/runs/*/stop', async (route) => {
      await sleep(2500)
      await route.continue()
    })
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    await createSession(page, 'Leak Alpha')
    await sendTask(page, 'e2e leak alpha task')
    const stopBtn = page.locator('form[aria-label="New task"] button:has-text("Stop")')
    await stopBtn.waitFor({ timeout: 30000 })
    await createSession(page, 'Leak Beta')
    await sendTask(page, 'e2e leak beta task')
    await stopBtn.waitFor({ timeout: 30000 })

    const row = (title) => page.locator('.session-row').filter({ hasText: title })
    const chatTitle = () => page.locator('.chat-title').innerText()
    await row('Leak Alpha').click()
    await waitFor(async () => (await chatTitle()).trim() === 'Leak Alpha', {
      desc: 'Alpha rendered',
    })
    await stopBtn.click()
    // while Alpha's stop is held, switch to Beta
    await row('Leak Beta').click()
    await waitFor(async () => (await chatTitle()).trim() === 'Leak Beta', {
      desc: 'Beta rendered',
    })
    const activity = (await page.locator('.activity-line').innerText()).replace(/\s+/g, ' ')
    assert.ok(!/stopping/i.test(activity), `Beta mislabeled by Alpha's stop: "${activity}"`)
    assert.match(activity, /queued|working/i, 'Beta still shows its own run state')
    const betaStop = page.locator('form[aria-label="New task"] button:has-text("Stop")')
    assert.equal(await betaStop.count(), 1, 'Beta Stop control is present')
    assert.equal((await betaStop.innerText()).trim(), 'Stop', "Alpha's stop must not flip Beta's control")
    assert.equal(await betaStop.isEnabled(), true, "Alpha's stop must not disable Beta's Stop")

    // let Alpha's held stop answer land: A finalizes as cancelled unattended
    await sleep(3500)
    const sessions = await (await fetch(`${be.base}/api/sessions`)).json()
    const nameOf = (title) => sessions.find((s) => s.title === title)?.name
    const runs = await (await fetch(`${be.base}/api/runs`)).json()
    const statusOf = (title) => runs.find((r) => r.session === nameOf(title))?.status
    assert.equal(statusOf('Leak Alpha'), 'cancelled', "Alpha's stop must land as cancelled")
    assert.equal(statusOf('Leak Beta'), 'running', "Alpha's stop must not touch Beta's run")

    await betaStop.click()
    await page
      .locator('.toast', { hasText: 'Run stopped' })
      .first()
      .waitFor({ timeout: 20000 })
    consoleGuard.assertClean()
    runner.pass('stop-switch-leak')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- scenarios: Settings -> provider add-card discovery + catalog import -------------

/** Open the Settings dialog (sidebar footer) and wait for it. */
async function openSettingsDialog(page) {
  await page.locator('button.footer-action[title="Settings"]').click()
  const dialog = page.locator('[role="dialog"][aria-labelledby="settings-dialog-title"]')
  await dialog.waitFor({ state: 'visible' })
  return dialog
}

/** Switch the Settings dialog to one of its left-nav panes. */
async function openSettingsPane(page, dialog, name) {
  await dialog.getByRole('button', { name, exact: true }).click()
  const pane = dialog.locator(`[role="region"][aria-label="${name}"]`)
  await pane.waitFor({ state: 'visible' })
  return pane
}

async function scenarioSettingsAcceptance(runner) {
  const be = await startPlainBackend()
  const { context, page, consoleGuard } = await newScenarioPage()
  const puts = []
  page.on('request', (request) => {
    if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/settings') {
      puts.push(request.postData() ?? '')
    }
  })
  const command = ['node', 'scripts/verify.mjs', '--strict']
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    let dialog = await openSettingsDialog(page)
    let pane = await openSettingsPane(page, dialog, 'Advanced')
    const card = pane.locator('section[aria-labelledby="advanced-acceptance-heading"]')
    const commandInput = card.locator('#acceptance-command')
    const timeoutInput = card.locator('#acceptance-timeout')
    const requiredInput = card.locator('.n-checkbox')
    await commandInput.waitFor({ state: 'visible' })
    assert.equal(await commandInput.inputValue(), '')
    assert.equal(await timeoutInput.inputValue(), '30000')
    assert.equal(await commandInput.isDisabled(), false)
    assert.equal(await timeoutInput.isDisabled(), false)
    assert.doesNotMatch(await requiredInput.getAttribute('class'), /n-checkbox--disabled/)
    assert.equal(await requiredInput.getAttribute('aria-checked'), 'false')
    assert.doesNotMatch(await card.innerText(), /Pinned by this server process/)

    await commandInput.fill('node scripts/verify.mjs')
    await timeoutInput.fill('1e3')
    await dialog.locator('.settings-footer-actions button.n-button--primary-type').click()
    await card.locator('.acceptance-error[role="alert"]').first().waitFor({ state: 'visible' })
    assert.equal(puts.length, 0, 'invalid argv and timeout must block PUT /api/settings')
    assert.equal(await commandInput.getAttribute('aria-invalid'), 'true')
    assert.equal(await timeoutInput.getAttribute('aria-invalid'), 'true')

    await commandInput.fill(JSON.stringify(command))
    await timeoutInput.fill('45000')
    await requiredInput.click()
    await dialog.locator('.settings-footer-actions button.n-button--primary-type').click()
    await dialog.waitFor({ state: 'hidden', timeout: 15000 })
    assert.equal(puts.length, 1)
    assert.deepEqual(JSON.parse(puts[0]).acceptance, {
      command,
      timeout_ms: 45000,
      required: true,
    })
    const saved = await (await fetch(`${be.base}/api/settings`)).json()
    assert.deepEqual(saved.acceptance, {
      command,
      timeout_ms: 45000,
      required: true,
      pinned: false,
    })
    const onDisk = JSON.parse(fs.readFileSync(path.join(be.dir, 'settings.json'), 'utf-8'))
    assert.deepEqual(onDisk.acceptance, {
      command,
      timeout_ms: 45000,
      required: true,
    })

    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    dialog = await openSettingsDialog(page)
    pane = await openSettingsPane(page, dialog, 'Advanced')
    const reopened = pane.locator('section[aria-labelledby="advanced-acceptance-heading"]')
    assert.equal(await reopened.locator('#acceptance-command').inputValue(), JSON.stringify(command))
    assert.equal(await reopened.locator('#acceptance-timeout').inputValue(), '45000')
    assert.equal(await reopened.locator('.n-checkbox').getAttribute('aria-checked'), 'true')
    await reopened.locator('#acceptance-command').fill('["node","different.mjs"]')
    await reopened.getByRole('button', { name: 'Reset to displayed values' }).click()
    assert.equal(
      await reopened.locator('#acceptance-command').inputValue(),
      JSON.stringify(command),
      'reset restores the displayed saved command',
    )

    await reopened.locator('#acceptance-command').fill('')
    await reopened.locator('#acceptance-timeout').fill('60000')
    await reopened.locator('.n-checkbox').click()
    await dialog.locator('.settings-footer-actions button.n-button--primary-type').click()
    await dialog.waitFor({ state: 'hidden', timeout: 15000 })
    assert.equal(puts.length, 2)
    assert.deepEqual(JSON.parse(puts[1]).acceptance, {
      command: null,
      timeout_ms: 60000,
      required: false,
    })
    const cleared = await (await fetch(`${be.base}/api/settings`)).json()
    assert.equal(cleared.acceptance.command, undefined)
    assert.equal(cleared.acceptance.timeout_ms, 60000)
    assert.equal(cleared.acceptance.required, false)

    consoleGuard.assertClean()
    runner.pass('settings-acceptance')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

async function scenarioSettingsKeyClear(runner) {
  const be = await startPlainBackend()
  const { context, page, consoleGuard } = await newScenarioPage()
  const roleKey = 'sk-e2e-role-clear-6f4b2a'
  const puts = []
  try {
    const seeded = await apiCall(be.base, 'PUT', '/api/settings', {
      senior: {
        model: 'e2e-model',
        base_url: 'http://127.0.0.1:9/v1',
        api_key: roleKey,
      },
    })
    assert.equal(seeded.status, 200, `seed role key -> HTTP ${seeded.status}: ${seeded.text}`)
    assert.equal(seeded.json.senior.api_key_set, true)
    page.on('request', (request) => {
      if (request.method() === 'PUT' && new URL(request.url()).pathname === '/api/settings') {
        puts.push(request.postData() ?? '')
      }
    })
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    let dialog = await openSettingsDialog(page)
    let seniorCard = dialog.locator('.role-card--senior')
    await seniorCard.locator('input[placeholder="e.g. spark-x2.6-4b@q4_k_m"]').fill('e2e-model-2')
    await dialog.locator('.settings-footer-actions button.n-button--primary-type').click()
    await dialog.waitFor({ state: 'hidden', timeout: 15000 })
    assert.equal(puts.length, 1)
    const blankPatch = JSON.parse(puts[0]).senior
    assert.equal(Object.hasOwn(blankPatch, 'api_key'), false, 'blank key input must not send api_key')
    assert.equal(
      Object.hasOwn(blankPatch, 'clear_api_key'),
      false,
      'blank key input must not clear the saved key',
    )
    let settings = await (await fetch(`${be.base}/api/settings`)).json()
    assert.equal(settings.senior.api_key_set, true, 'blank input leaves the key stored')

    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    dialog = await openSettingsDialog(page)
    seniorCard = dialog.locator('.role-card--senior')
    const clearButton = seniorCard.getByRole('button', { name: 'Clear saved Senior API key' })
    await clearButton.click()
    let confirmation = page.getByRole('dialog', { name: 'Clear Senior API key?' })
    await confirmation.waitFor({ state: 'visible' })
    assert.match(
      await confirmation.innerText(),
      /TWO_BROTHERS_BASE_URL\/TWO_BROTHERS_API_KEY/,
      'clearance copy names the shared environment pair',
    )
    await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click()
    await confirmation.waitFor({ state: 'hidden' })
    assert.equal(puts.length, 1, 'cancelling clearance must not send a settings patch')

    await clearButton.click()
    confirmation = page.getByRole('dialog', { name: 'Clear Senior API key?' })
    await confirmation.getByRole('button', { name: 'Clear saved key', exact: true }).click()
    await seniorCard.locator('.role-key-pending[role="status"]').waitFor({ state: 'visible' })
    assert.match(await seniorCard.locator('.role-key-pending').innerText(), /Clearance pending/)
    const clearRequest = page.waitForRequest(
      (request) => request.method() === 'PUT' && new URL(request.url()).pathname === '/api/settings',
    )
    await dialog.locator('.settings-footer-actions button.n-button--primary-type').click()
    const request = await clearRequest
    const clearPatch = JSON.parse(request.postData() ?? '').senior
    assert.equal(clearPatch.clear_api_key, true)
    assert.equal(Object.hasOwn(clearPatch, 'api_key'), false, 'clearance never sends key material')
    await dialog.waitFor({ state: 'hidden', timeout: 15000 })
    settings = await (await fetch(`${be.base}/api/settings`)).json()
    assert.equal(settings.senior.api_key_set, false, 'confirmed Save removes the stored role key')
    assert.equal(await page.content().then((html) => html.includes(roleKey)), false)

    consoleGuard.assertClean()
    runner.pass('settings-key-clear')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// The Add-provider card's pre-save discovery, for both wire families the
// harness can probe. The scripted fixture (fixtures/scripted-server.mjs,
// scenario `provider-discovery`) answers GET /v1/models with three
// OpenAI-style ids and GET /v1beta/models with a Gemini-style `models/`-prefixed
// payload, and records every request it receives. No model is ever run.
async function scenarioSettingsProviderSetup(runner) {
  const recordFile = path.join(tmpDir('tb-e2e-rec'), 'requests.jsonl')
  const be = await startBackend({ kind: 'fixture', scenario: 'provider-discovery', recordFile })
  const { context, page, consoleGuard } = await newScenarioPage()
  const OPENAI_KEY = 'sk-e2e-openai-key'
  const GOOGLE_KEY = 'sk-e2e-google-key'
  const modelOrigin = be.modelBase.replace(/\/v1$/, '')
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    const dialog = await openSettingsDialog(page)
    const pane = await openSettingsPane(page, dialog, 'Providers')
    const addCard = page.locator('.provider-add')

    // -- OpenAI-compatible draft: fetch, subset-select, one custom id, save
    await pane.locator('.provider-add-row button:has-text("Add provider")').click()
    await addCard.waitFor({ state: 'visible' })
    await addCard.locator('input[placeholder="e.g. lm-studio"]').fill('e2e-disc')
    await addCard.locator('input[placeholder="http://127.0.0.1:1234/v1"]').fill(be.modelBase)
    await addCard
      .locator('input[placeholder="stored encrypted, never shown again"]')
      .fill(OPENAI_KEY)
    await addCard.getByRole('button', { name: 'Fetch models', exact: true }).click()
    await addCard.locator('.provider-discovery-list').waitFor({ state: 'visible' })
    assert.equal(await addCard.locator('.provider-discovery-row').count(), 3)
    const countText = () => addCard.locator('.provider-discovery-count').innerText()
    // Nothing is preselected: a fetch only presents the ids.
    assert.match(await countText(), /0 of 3 selected/)
    assert.equal(
      await addCard.locator('.n-dynamic-tags .n-tag').count(),
      0,
      'a fetch must not put any model in the Add draft',
    )
    // Clear is disabled with nothing selected; Select all then Clear then
    // Select all again exercises both controls, then drop one model.
    assert.equal(
      await addCard.getByRole('button', { name: 'Clear', exact: true }).isDisabled(),
      true,
      'Clear is disabled at zero selection',
    )
    await addCard.getByRole('button', { name: 'Select all', exact: true }).click()
    assert.match(await countText(), /3 of 3 selected/)
    await addCard.getByRole('button', { name: 'Clear', exact: true }).click()
    assert.match(await countText(), /0 of 3 selected/)
    await addCard.getByRole('button', { name: 'Select all', exact: true }).click()
    assert.match(await countText(), /3 of 3 selected/)
    await addCard
      .locator('.provider-discovery-row', { hasText: 'e2e-disc-gamma' })
      .locator('input[type="checkbox"]')
      .uncheck()
    assert.match(await countText(), /2 of 3 selected/)
    // One custom typed id rides along with the two discovered ones.
    await addCard.getByRole('button', { name: '+ Add model', exact: true }).click()
    const tagInput = addCard.locator('.n-dynamic-tags input')
    await tagInput.fill('e2e-disc-custom')
    await tagInput.press('Enter')
    await waitFor(
      async () =>
        (await addCard.locator('.n-dynamic-tags .n-tag', { hasText: 'e2e-disc-custom' }).count()) ===
        1,
      { desc: 'the custom model tag to land in the Add draft' },
    )
    await addCard.locator('.provider-add-actions button.n-button--primary-type').click()
    await pane
      .locator('.provider-row', {
        has: page.locator('.provider-row-name', { hasText: /^e2e-disc$/ }),
      })
      .waitFor({ state: 'visible' })
    const providersAfterDisc = (await (await fetch(`${be.base}/api/providers`)).json()).providers
    const disc = providersAfterDisc.find((provider) => provider.name === 'e2e-disc')
    assert.ok(disc, 'e2e-disc missing from /api/providers after save')
    assert.equal(disc.base_url, be.modelBase)
    assert.equal(disc.kind, 'openai-compatible')
    assert.deepEqual(
      [...disc.models].sort(),
      ['e2e-disc-alpha', 'e2e-disc-beta', 'e2e-disc-custom'],
      'saved models = the checked discovered subset + the custom id',
    )

    // -- Google kind draft: Gemini listing, x-goog-api-key, models/ stripping
    await pane.locator('.provider-add-row button:has-text("Add provider")').click()
    await addCard.waitFor({ state: 'visible' })
    await addCard.locator('input[placeholder="e.g. lm-studio"]').fill('e2e-google')
    // A versionless origin: the Google adapter appends /v1beta itself.
    await addCard.locator('input[placeholder="http://127.0.0.1:1234/v1"]').fill(modelOrigin)
    await addCard
      .locator('input[placeholder="stored encrypted, never shown again"]')
      .fill(GOOGLE_KEY)
    await addCard.locator('details.provider-advanced summary.provider-advanced-summary').click()
    await addCard.locator('details.provider-advanced .n-select').first().click()
    await page.locator('.n-base-select-option', { hasText: 'Google Gemini' }).first().click()
    await addCard.getByRole('button', { name: 'Fetch models', exact: true }).click()
    await addCard.locator('.provider-discovery-list').waitFor({ state: 'visible' })
    assert.match(await countText(), /0 of 2 selected/)
    const googleDiscovery = await addCard.locator('.provider-discovery').innerText()
    assert.match(googleDiscovery, /gemini-e2e-flash/)
    assert.match(googleDiscovery, /gemini-e2e-pro/)
    assert.ok(
      !googleDiscovery.includes('models/'),
      'the Gemini models/ prefix must be stripped in the discovery list',
    )
    // The default is empty, so the Google models are explicitly selected.
    await addCard.getByRole('button', { name: 'Select all', exact: true }).click()
    assert.match(await countText(), /2 of 2 selected/)
    await addCard.locator('.provider-add-actions button.n-button--primary-type').click()
    await pane
      .locator('.provider-row', {
        has: page.locator('.provider-row-name', { hasText: /^e2e-google$/ }),
      })
      .waitFor({ state: 'visible' })
    const providersAfterGoogle = (await (await fetch(`${be.base}/api/providers`)).json()).providers
    const google = providersAfterGoogle.find((provider) => provider.name === 'e2e-google')
    assert.ok(google, 'e2e-google missing from /api/providers after save')
    assert.equal(google.kind, 'google')
    assert.deepEqual(google.models, ['gemini-e2e-flash', 'gemini-e2e-pro'])

    // -- detail "Refresh models": an explicit picker, never a bulk add ------
    // The saved e2e-disc provider already lists alpha and beta (not gamma), so
    // refreshing reports three ids: two rendered as disabled "in draft" rows
    // and one genuinely addable row. Nothing is preselected.
    const discRow = pane.locator('.provider-row', {
      has: page.locator('.provider-row-name', { hasText: /^e2e-disc$/ }),
    })
    const discDetail = pane.locator('.provider-detail')
    const discRowFor = (id) => discDetail.locator('.provider-discovery-row', { hasText: id })
    const discCheckboxFor = (id) => discRowFor(id).locator('input[type="checkbox"]')
    await discRow.click()
    await discDetail.waitFor({ state: 'visible' })
    await discDetail.getByRole('button', { name: 'Refresh models', exact: true }).click()
    await discDetail.locator('.provider-discovery-list').waitFor({ state: 'visible' })
    assert.equal(await discDetail.locator('.provider-discovery-row').count(), 3)
    assert.equal(await discDetail.locator('.provider-discovery-row.is-in-draft').count(), 2)
    for (const id of ['e2e-disc-alpha', 'e2e-disc-beta']) {
      assert.equal(await discCheckboxFor(id).isChecked(), true, `${id} must render checked as in draft`)
      assert.equal(await discCheckboxFor(id).isDisabled(), true, `${id} must be unselectable as in draft`)
    }
    assert.equal(await discCheckboxFor('e2e-disc-gamma').isChecked(), false, 'nothing is preselected')
    assert.equal(await discCheckboxFor('e2e-disc-gamma').isDisabled(), false)
    const discCount = () => discDetail.locator('.provider-discovery-count').innerText()
    assert.match(await discCount(), /0 of 3 selected/)
    const addSelected = discDetail.locator('.provider-discovery-add')
    assert.equal(await addSelected.isDisabled(), true, 'Add selected is disabled at zero')
    // Check only gamma: exactly one model may be appended to the draft.
    await discCheckboxFor('e2e-disc-gamma').check()
    assert.match(await discCount(), /1 of 3 selected/)
    assert.equal(await addSelected.isDisabled(), false)
    assert.match(await addSelected.innerText(), /Add selected \(1\)/)
    await addSelected.click()
    await waitFor(
      async () =>
        (await pane.locator('.visually-hidden[role="status"]').innerText()).includes(
          'Added 1 model to draft',
        ),
      { desc: 'the detail picker to announce the single-model add' },
    )
    assert.match(await discCount(), /0 of 3 selected/)
    assert.equal(await discDetail.locator('.provider-discovery-row.is-in-draft').count(), 3)
    assert.match(
      await discDetail.locator('.provider-discovery-note').innerText(),
      /All reported models are already in the draft/,
    )
    assert.equal(await addSelected.isDisabled(), true)
    await discDetail.getByRole('button', { name: 'Save changes', exact: true }).click()
    await discDetail.waitFor({ state: 'hidden' })
    const providersAfterDetail = (await (await fetch(`${be.base}/api/providers`)).json()).providers
    const discAfterDetail = providersAfterDetail.find((provider) => provider.name === 'e2e-disc')
    assert.ok(discAfterDetail, 'e2e-disc missing from /api/providers after the detail save')
    assert.deepEqual(
      [...discAfterDetail.models].sort(),
      ['e2e-disc-alpha', 'e2e-disc-beta', 'e2e-disc-custom', 'e2e-disc-gamma'],
      'only the checked new id is appended to the draft',
    )
    assert.equal(discAfterDetail.models.length, 4, 'no model id is duplicated')
    assert.equal(
      discAfterDetail.models[discAfterDetail.models.length - 1],
      'e2e-disc-gamma',
      'the newly checked id is appended after the existing draft order',
    )

    // -- explicit saved-key clearance: cancel, confirm, then Save changes ----
    await discRow.click()
    await discDetail.waitFor({ state: 'visible' })
    await discDetail.getByRole('button', { name: 'Clear saved key', exact: true }).click()
    const clearDialog = page.getByRole('dialog', { name: 'Clear e2e-disc API key?' })
    await clearDialog.waitFor({ state: 'visible' })
    assert.match(
      await clearDialog.innerText(),
      /Shared or role-specific environment pairs still take precedence/,
      'provider clearance copy preserves environment precedence',
    )
    await clearDialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await clearDialog.waitFor({ state: 'hidden' })
    assert.equal(
      (await (await fetch(`${be.base}/api/providers`)).json()).providers.find(
        (provider) => provider.name === 'e2e-disc',
      ).api_key_set,
      true,
      'cancelling clearance leaves the provider key stored',
    )
    await discDetail.getByRole('button', { name: 'Clear saved key', exact: true }).click()
    await clearDialog.getByRole('button', { name: 'Clear saved key', exact: true }).click()
    await discDetail.locator('.provider-key-pending[role="status"]').waitFor({ state: 'visible' })
    const providerClearRequest = page.waitForRequest(
      (request) =>
        request.method() === 'PUT' &&
        new URL(request.url()).pathname === '/api/providers/e2e-disc',
    )
    await discDetail.getByRole('button', { name: 'Save changes', exact: true }).click()
    const providerClearBody = JSON.parse((await providerClearRequest).postData() ?? '')
    assert.equal(providerClearBody.clear_api_key, true)
    assert.equal(
      Object.hasOwn(providerClearBody, 'api_key'),
      false,
      'provider clearance never sends key material',
    )
    await discDetail.waitFor({ state: 'hidden' })
    const discAfterClear = (await (await fetch(`${be.base}/api/providers`)).json()).providers.find(
      (provider) => provider.name === 'e2e-disc',
    )
    assert.equal(discAfterClear.api_key_set, false, 'confirmed Save removes the provider key')

    // -- long reported list: filter narrows rows and Select all -------------
    // Route-intercepted (hermetic) ten-id answer: four ids are already saved,
    // so in-draft rows stay marked and only the visible addable ones count.
    const FILTER_MODELS = [
      'e2e-disc-alpha',
      'e2e-disc-beta',
      'e2e-disc-custom',
      'e2e-disc-gamma',
      'e2e-filter-a1',
      'e2e-filter-a2',
      'e2e-filter-a3',
      'e2e-filter-b1',
      'e2e-filter-b2',
      'e2e-filter-b3',
    ]
    const discoverRoute = '**/api/providers/e2e-disc/discover'
    await page.route(discoverRoute, async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue()
        return
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          models: FILTER_MODELS.map((id) => ({ id })),
          base_url: be.modelBase,
          kind: 'openai-compatible',
        }),
      })
    })
    try {
      await discRow.click()
      await discDetail.waitFor({ state: 'visible' })
      await discDetail.getByRole('button', { name: 'Refresh models', exact: true }).click()
      await discDetail.locator('.provider-discovery-list').waitFor({ state: 'visible' })
      assert.equal(
        await discDetail.locator('.provider-discovery-row').count(),
        FILTER_MODELS.length,
      )
      assert.equal(await discDetail.locator('.provider-discovery-row.is-in-draft').count(), 4)
      const filterInput = discDetail.locator('.provider-discovery-filter-input')
      await filterInput.waitFor({ state: 'visible' })
      assert.equal(await filterInput.getAttribute('placeholder'), 'Filter models')
      await filterInput.fill('filter-a')
      assert.equal(
        await discDetail.locator('.provider-discovery-row').count(),
        3,
        'the filter hides every non-matching reported row',
      )
      await discDetail.getByRole('button', { name: 'Select all', exact: true }).click()
      assert.match(
        await discDetail.locator('.provider-discovery-count').innerText(),
        /3 of 10 selected/,
        'Select all applies to the visible rows while the count covers all reported rows',
      )
      await filterInput.fill('no-such-model')
      assert.equal(await discDetail.locator('.provider-discovery-row').count(), 0)
      assert.match(
        await discDetail.locator('.provider-discovery-empty').innerText(),
        /No reported models match/,
      )
      assert.equal(
        await discDetail.getByRole('button', { name: 'Select all', exact: true }).isDisabled(),
        true,
        'Select all is disabled when nothing visible is selectable',
      )
      await discDetail.getByRole('button', { name: 'Clear', exact: true }).click()
      await filterInput.fill('')
      assert.equal(await discDetail.locator('.provider-discovery-row').count(), FILTER_MODELS.length)
      assert.match(await discDetail.locator('.provider-discovery-count').innerText(), /0 of 10 selected/)
      assert.equal(await discDetail.locator('.provider-discovery-row.is-in-draft').count(), 4)
    } finally {
      await page.unroute(discoverRoute)
      // Nothing was added: close the detail without saving.
      await discRow.click()
      await discDetail.waitFor({ state: 'hidden' })
    }

    // -- the wire contract, from the fixture's own request log ---------------
    const requests = fs
      .readFileSync(recordFile, 'utf-8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    const openAiProbes = requests.filter((entry) => entry.path.startsWith('/v1/models'))
    assert.ok(openAiProbes.length > 0, 'no /v1/models probe reached the scripted endpoint')
    assert.ok(
      openAiProbes.some((entry) => entry.headers.authorization === `Bearer ${OPENAI_KEY}`),
      'the OpenAI-compatible probe must carry the typed key as a Bearer token',
    )
    const googleProbes = requests.filter((entry) => entry.path.startsWith('/v1beta/models'))
    assert.ok(
      googleProbes.length > 0,
      'no /v1beta/models probe reached the scripted endpoint',
    )
    assert.ok(
      googleProbes.some((entry) => entry.headers['x-goog-api-key'] === GOOGLE_KEY),
      'the Google probe must carry the typed key in the x-goog-api-key header',
    )
    assert.ok(
      googleProbes.every((entry) => !entry.headers.authorization),
      'the Google probe must never send an Authorization header',
    )

    // -- the discovered models reach the role editor's preset selector ------
    // ...and an explicitly configured model survives as its own (custom) option.
    // The PUT happens behind the app's back, so close + reload first: the
    // dialog seeds its role forms and provider list only when it opens.
    await dialog.getByRole('button', { name: 'Close settings' }).click()
    await dialog.waitFor({ state: 'hidden' })
    const configured = await apiCall(be.base, 'PUT', '/api/settings', {
      senior: { provider_ref: 'e2e-disc', model: 'e2e-explicit-model' },
    })
    assert.equal(configured.status, 200, `PUT settings -> HTTP ${configured.status}`)
    await page.reload()
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    const rolesDialog = await openSettingsDialog(page)
    await rolesDialog.getByRole('button', { name: 'Models & roles', exact: true }).click()
    const rolesPane = rolesDialog.locator('[role="region"][aria-label="Models & roles"]')
    await rolesPane.waitFor({ state: 'visible' })
    const seniorCard = rolesPane.locator('.role-card--senior')
    // Pin the Model row by its exact label: a plain hasText('Model') also
    // matches the Effort item's feedback ("…the selected model"), and before
    // the providers list lands the Model control is briefly a plain input.
    const modelItem = seniorCard.locator('.n-form-item', {
      has: page.locator('.n-form-item-label', { hasText: /^Model$/ }),
    })
    await modelItem.locator('.n-base-selection').waitFor({ state: 'visible' })
    await modelItem.locator('.n-base-selection').click()
    const optionTexts = await page.locator('.n-base-select-option').allInnerTexts()
    for (const expected of [
      'e2e-disc-alpha',
      'e2e-disc-beta',
      'e2e-disc-custom',
      'e2e-explicit-model (custom)',
    ]) {
      assert.ok(
        optionTexts.some((text) => text.includes(expected)),
        `Senior model selector missing "${expected}" (got: ${optionTexts.join(' | ')})`,
      )
    }
    const selectionText = (await modelItem.locator('.n-base-selection').innerText()).trim()
    assert.ok(
      selectionText.includes('e2e-explicit-model'),
      `the explicitly set Senior model must stay selected (got: ${selectionText})`,
    )
    // close the dropdown without touching the dialog
    await seniorCard.locator('.role-card-head').click()

    consoleGuard.assertClean()
    runner.pass('settings-provider-setup')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// The models.dev catalog browser import. The catalog responses are injected
// with Playwright route interception (the backend route is read-only and the
// suite stays offline); three synthetic entries cover the importable-with-URL
// case, the missing-URL case (import blocked until a valid http(s) URL is
// typed) and the model-level baseUrl fallback. Nothing is saved by the import
// itself — the Add card it prefills is saved explicitly.
async function scenarioSettingsProviderCatalog(runner) {
  const be = await startBackend({ kind: 'mock' })
  const { context, page, consoleGuard } = await newScenarioPage()
  const NOW = Date.now()
  const FAMILIES = { 'openai-compatible': 0, anthropic: 0, google: 0, unsupported: 0 }
  const catalogSummary = (id, name, api, modelCount) => ({
    id,
    name,
    api,
    env: [],
    kind: 'openai-compatible',
    kind_source: 'e2e-fixture',
    rejected: false,
    reject_reason: null,
    needs_base_url: api === null,
    model_count: modelCount,
    families: { ...FAMILIES, 'openai-compatible': modelCount },
  })
  const catalogModel = (id, baseUrl, contextWindow) => ({
    id,
    name: id,
    kind: 'openai-compatible',
    mixed_family: false,
    base_url: baseUrl,
    context_window: contextWindow,
    reasoning: false,
    efforts: [],
  })
  const DETAILS = {
    acme: {
      ...catalogSummary('acme', 'Acme', 'https://acme.example/v1', 2),
      truncated: false,
      models: [
        catalogModel('acme-alpha', null, 128_000),
        catalogModel('acme-beta', null, 64_000),
      ],
    },
    nourl: {
      ...catalogSummary('nourl', 'No URL Co', null, 1),
      truncated: false,
      models: [catalogModel('nourl-one', null, 32_000)],
    },
    fallback: {
      ...catalogSummary('fallback', 'Fallback AI', null, 1),
      truncated: false,
      models: [catalogModel('fallback-one', 'https://models.fallback.example/v1', 8_000)],
    },
  }
  await context.route(/\/api\/models-dev\/providers/, async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/models-dev/providers') {
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          source: 'network',
          fetched_at: NOW,
          truncated: false,
          providers: [DETAILS.acme, DETAILS.nourl, DETAILS.fallback].map((detail) => {
            const { truncated: _t, models: _m, ...summary } = detail
            return summary
          }),
        }),
      })
    }
    const detail = DETAILS[url.pathname.split('/').pop()]
    if (detail) {
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ source: 'network', fetched_at: NOW, provider: detail }),
      })
    }
    return route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ detail: 'not found' }),
    })
  })
  try {
    await page.goto(be.base)
    await page.locator('nav[aria-label="Sessions"]').waitFor()
    const dialog = await openSettingsDialog(page)
    const pane = await openSettingsPane(page, dialog, 'Providers')
    const browseButton = pane.locator('button.provider-browse-button')
    const addCard = page.locator('.provider-add')
    const providersOnBackend = async () =>
      (await (await fetch(`${be.base}/api/providers`)).json()).providers
    const importButton = (catalog) =>
      catalog.locator('.catalog-actions button.n-button--primary-type')

    // -- importable entry with a catalog URL --------------------------------
    await browseButton.click()
    const catalog = page.locator('.catalog')
    await catalog.waitFor({ state: 'visible' })
    await waitFor(
      async () => (await catalog.locator('.catalog-provider-row').count()) === 3,
      { desc: 'the intercepted catalog to list the three providers' },
    )
    await catalog.locator('.catalog-provider-row', { hasText: 'Acme' }).click()
    await waitFor(async () => (await catalog.locator('.catalog-model').count()) === 2, {
      desc: 'the Acme detail (models) to load',
    })
    assert.match(await catalog.locator('.catalog-detail-title').innerText(), /Acme/)
    // The catalog supplies the URL: no typing field, import unblocked.
    assert.equal(
      await catalog.locator('.catalog-field input').count(),
      0,
      'a catalog URL means no Base URL typing field',
    )
    assert.match(
      await catalog.locator('.catalog-base').innerText(),
      /https:\/\/acme\.example\/v1/,
    )
    await catalog.locator('.catalog-model', { hasText: 'acme-alpha' }).locator('.n-checkbox').click()
    assert.match(await catalog.locator('.catalog-count').innerText(), /1 selected/)
    await importButton(catalog).click()
    await catalog.waitFor({ state: 'hidden' })
    await addCard.waitFor({ state: 'visible' })
    assert.equal(await addCard.locator('input[placeholder="e.g. lm-studio"]').inputValue(), 'acme')
    assert.equal(
      await addCard.locator('input[placeholder="http://127.0.0.1:1234/v1"]').inputValue(),
      'https://acme.example/v1',
    )
    await addCard.locator('.provider-add-actions button.n-button--primary-type').click()
    await pane
      .locator('.provider-row', { has: page.locator('.provider-row-name', { hasText: /^acme$/ }) })
      .waitFor({ state: 'visible' })
    const acme = (await providersOnBackend()).find((provider) => provider.name === 'acme')
    assert.ok(acme, 'acme missing from /api/providers after save')
    assert.equal(acme.base_url, 'https://acme.example/v1')
    assert.equal(acme.kind, 'openai-compatible')
    assert.deepEqual(acme.models, ['acme-alpha'])
    assert.equal(acme.catalog_id, 'acme', 'the catalog id must be stored on the preset')

    // -- entry without any URL: blocked until a valid http(s) URL is typed ---
    await browseButton.click()
    await catalog.locator('.catalog-provider-row', { hasText: 'No URL Co' }).click()
    await waitFor(async () => (await catalog.locator('.catalog-field input').count()) === 1, {
      desc: 'the No URL Co detail (Base URL field) to load',
    })
    assert.match(
      await catalog.locator('.catalog-state.is-warning').innerText(),
      /No usable base URL/,
    )
    const baseInput = catalog.locator('.catalog-field input')
    assert.equal(await baseInput.count(), 1)
    assert.equal(await baseInput.inputValue(), '', 'the missing-URL case opens with an empty Base URL')
    assert.ok(
      await importButton(catalog).isDisabled(),
      'import must be blocked while the Base URL is empty',
    )
    await baseInput.fill('not-a-url')
    await waitFor(
      async () => (await catalog.locator('.catalog-error[role="alert"]').count()) > 0,
      { desc: 'the inline URL error' },
    )
    assert.ok(
      await importButton(catalog).isDisabled(),
      'import must stay blocked for a non-http(s) URL',
    )
    await baseInput.fill('https://nourl.example/v1')
    await waitFor(async () => !(await importButton(catalog).isDisabled()), {
      desc: 'import to unblock once a valid URL is typed',
    })
    await catalog
      .locator('.catalog-model', { hasText: 'nourl-one' })
      .locator('.n-checkbox')
      .click()
    await importButton(catalog).click()
    await catalog.waitFor({ state: 'hidden' })
    await addCard.waitFor({ state: 'visible' })
    assert.equal(await addCard.locator('input[placeholder="e.g. lm-studio"]').inputValue(), 'nourl')
    assert.equal(
      await addCard.locator('input[placeholder="http://127.0.0.1:1234/v1"]').inputValue(),
      'https://nourl.example/v1',
    )
    await addCard.locator('.provider-add-actions button.n-button--primary-type').click()
    await pane
      .locator('.provider-row', {
        has: page.locator('.provider-row-name', { hasText: /^nourl$/ }),
      })
      .waitFor({ state: 'visible' })
    const nourl = (await providersOnBackend()).find((provider) => provider.name === 'nourl')
    assert.ok(nourl, 'nourl missing from /api/providers after save')
    assert.equal(nourl.base_url, 'https://nourl.example/v1')

    // -- model-level baseUrl fallback: no provider URL, one model carries it --
    await browseButton.click()
    await catalog.locator('.catalog-provider-row', { hasText: 'Fallback AI' }).click()
    await waitFor(async () => (await catalog.locator('.catalog-model').count()) === 1, {
      desc: 'the Fallback AI detail (models) to load',
    })
    assert.equal(
      await catalog.locator('.catalog-field input').count(),
      0,
      'the model-level fallback means no Base URL typing field',
    )
    assert.match(
      await catalog.locator('.catalog-base').innerText(),
      /https:\/\/models\.fallback\.example\/v1/,
    )
    assert.ok(
      !(await importButton(catalog).isDisabled()),
      'the model-level URL must unblock import immediately',
    )
    await catalog
      .locator('.catalog-model', { hasText: 'fallback-one' })
      .locator('.n-checkbox')
      .click()
    await importButton(catalog).click()
    await catalog.waitFor({ state: 'hidden' })
    await addCard.waitFor({ state: 'visible' })
    assert.equal(
      await addCard.locator('input[placeholder="http://127.0.0.1:1234/v1"]').inputValue(),
      'https://models.fallback.example/v1',
    )
    await addCard.locator('.provider-add-actions button.n-button--primary-type').click()
    await pane
      .locator('.provider-row', {
        has: page.locator('.provider-row-name', { hasText: /^fallback$/ }),
      })
      .waitFor({ state: 'visible' })
    const fallback = (await providersOnBackend()).find((provider) => provider.name === 'fallback')
    assert.ok(fallback, 'fallback missing from /api/providers after save')
    assert.equal(
      fallback.base_url,
      'https://models.fallback.example/v1',
      'import must persist the model-level URL',
    )

    // -- use the imported provider for a role --------------------------------
    await dialog.getByRole('button', { name: 'Models & roles', exact: true }).click()
    const rolesPane = dialog.locator('[role="region"][aria-label="Models & roles"]')
    await rolesPane.waitFor({ state: 'visible' })
    const juniorCard = rolesPane.locator('.role-card--junior')
    const connectionItem = juniorCard.locator('.n-form-item', { hasText: 'Connection' })
    await connectionItem.locator('.n-base-selection').click()
    await page.locator('.n-base-select-option', { hasText: 'acme' }).first().click()
    const modelItem = juniorCard.locator('.n-form-item', {
      has: page.locator('.n-form-item-label', { hasText: /^Model$/ }),
    })
    await modelItem.locator('.n-base-selection').waitFor({ state: 'visible' })
    await modelItem.locator('.n-base-selection').click()
    await page.locator('.n-base-select-option', { hasText: 'acme-alpha' }).first().click()
    await dialog.locator('.settings-footer-actions button.n-button--primary-type').first().click()
    await dialog.waitFor({ state: 'hidden', timeout: 15000 })
    const saved = await (await fetch(`${be.base}/api/settings`)).json()
    assert.equal(saved.junior.provider_ref, 'acme')
    assert.equal(saved.junior.model, 'acme-alpha')

    consoleGuard.assertClean()
    runner.pass('settings-provider-catalog')
  } finally {
    await context.close().catch(() => {})
    await killBackend(be)
    rmTree(be.dir)
  }
}

// -- runner -----------------------------------------------------------------------------

function makeRunner(blockName) {
  return {
    current: blockName,
    pass(name) {
      this.current = name
      results.push({ name, status: 'PASS', secs: pendingSecs() })
    },
  }
}
let blockStart = Date.now()
let currentRunner = null
function pendingSecs() {
  return ((Date.now() - blockStart) / 1000).toFixed(1)
}

async function main() {
  const t0 = Date.now()
  await ensureWebBuild()
  await launchBrowser()
  log(`browser: ${browserLabel}`)
  log('backend: TypeScript server (packages/harness/dist/cli.js serve)')
  if (ONLY_SCENARIO) log(`scenario filter: ${ONLY_SCENARIO}`)

  const realEnabled = process.env.TWO_BROTHERS_REAL_E2E === '1'

  // Every scenario runs against the TypeScript backend. The fixture-driven
  // ones drive the built-in openai provider against the Node scripted model
  // server (fixtures/scripted-server.mjs, always present).
  const blocks = []
  if (tsAvailable) {
    // The executed block list and the missing-backend SKIP report are both
    // derived from HERMETIC_LABELS (scenario-registry.mjs); the deepEqual
    // below fails loudly when this table and the registry disagree, so a
    // scenario added to the table cannot be silently omitted from the skips.
    const hermetic = [
      {
        label: 'chat/resume',
        run: () => (
          (currentRunner = makeRunner('chat')),
          scenarioChat(currentRunner)
        ),
      },
      {
        label: 'approval-allow',
        run: () => (
          (currentRunner = makeRunner('approval-allow')),
          approvalFlow(currentRunner, 'allow')
        ),
      },
      {
        label: 'approval-deny',
        run: () => (
          (currentRunner = makeRunner('approval-deny')),
          approvalFlow(currentRunner, 'deny')
        ),
      },
      {
        label: 'approval-reduced-motion',
        run: () => (
          (currentRunner = makeRunner('approval-reduced-motion')),
          scenarioApprovalReducedMotion(currentRunner)
        ),
      },
      {
        label: 'stop',
        run: () => (
          (currentRunner = makeRunner('stop')),
          scenarioStop(currentRunner)
        ),
      },
      {
        label: 'queue-force',
        run: () => (
          (currentRunner = makeRunner('queue-force')),
          scenarioQueueForce(currentRunner)
        ),
      },
      {
        label: 'queue-run-next',
        run: () => (
          (currentRunner = makeRunner('queue-run-next')),
          scenarioQueueRunNext(currentRunner)
        ),
      },
      {
        label: 'mobile',
        run: () => (
          (currentRunner = makeRunner('mobile')),
          scenarioMobile(currentRunner)
        ),
      },
      {
        label: 'appearance-density',
        run: () => (
          (currentRunner = makeRunner('appearance-density')),
          scenarioAppearanceDensity(currentRunner)
        ),
      },
      {
        label: 'appearance-accent',
        run: () => (
          (currentRunner = makeRunner('appearance-accent')),
          scenarioAppearanceAccent(currentRunner)
        ),
      },
      {
        label: 'appearance-roles',
        run: () => (
          (currentRunner = makeRunner('appearance-roles')),
          scenarioAppearanceRoles(currentRunner)
        ),
      },
      {
        label: 'keybindings',
        run: () => (
          (currentRunner = makeRunner('keybindings')),
          scenarioKeybindings(currentRunner)
        ),
      },
      {
        label: 'provider-reset',
        run: () => (
          (currentRunner = makeRunner('provider-reset')),
          scenarioProviderReset(currentRunner)
        ),
      },
      {
        label: 'folding',
        run: () => (
          (currentRunner = makeRunner('folding')),
          scenarioFolding(currentRunner)
        ),
      },
      {
        label: 'plan-dock',
        run: () => (
          (currentRunner = makeRunner('plan-dock')),
          scenarioPlanDock(currentRunner)
        ),
      },
      {
        label: 'subagents',
        run: () => (
          (currentRunner = makeRunner('subagents')),
          scenarioSubagents(currentRunner)
        ),
      },
      {
        label: 'subagent-mutation',
        run: () => (
          (currentRunner = makeRunner('subagent-mutation')),
          scenarioSubagentMutation(currentRunner)
        ),
      },
      {
        label: 'subagent-controls',
        run: () => (
          (currentRunner = makeRunner('subagent-controls')),
          scenarioSubagentControls(currentRunner)
        ),
      },
      {
        label: 'subagent-followups',
        run: () => (
          (currentRunner = makeRunner('subagent-followups')),
          scenarioSubagentFollowUps(currentRunner)
        ),
      },
      {
        label: 'composer-seats',
        run: () => (
          (currentRunner = makeRunner('composer-seats')),
          scenarioComposerSeats(currentRunner)
        ),
      },
      {
        label: 'model-switch',
        run: () => (
          (currentRunner = makeRunner('model-switch')),
          scenarioModelSwitch(currentRunner)
        ),
      },
      {
        label: 'hero-starters',
        run: () => (
          (currentRunner = makeRunner('hero-starters')),
          scenarioHeroStarters(currentRunner)
        ),
      },
      {
        label: 'composer-recall',
        run: () => (
          (currentRunner = makeRunner('composer-recall')),
          scenarioComposerRecall(currentRunner)
        ),
      },
      {
        label: 'approval-reason',
        run: () => (
          (currentRunner = makeRunner('approval-reason')),
          scenarioApprovalReason(currentRunner)
        ),
      },
      {
        label: 'tool-preview',
        run: () => (
          (currentRunner = makeRunner('tool-preview')),
          scenarioToolPreview(currentRunner)
        ),
      },
      {
        label: 'workspace-drag',
        run: () => (
          (currentRunner = makeRunner('workspace-drag')),
          scenarioWorkspaceDrag(currentRunner)
        ),
      },
      {
        label: 'workspace-system-picker',
        run: () => (
          (currentRunner = makeRunner('workspace-system-picker')),
          scenarioWorkspaceSystemPicker(currentRunner)
        ),
      },
      {
        label: 'reasoning-replay',
        run: () => (
          (currentRunner = makeRunner('reasoning-replay')),
          scenarioReasoningReplay(currentRunner)
        ),
      },
      {
        label: 'cooperation-surfaces',
        run: () => (
          (currentRunner = makeRunner('cooperation-surfaces')),
          scenarioCooperationSurfaces(currentRunner)
        ),
      },
      {
        label: 'auto-solo',
        run: () => (
          (currentRunner = makeRunner('auto-solo')),
          scenarioAutoSolo(currentRunner)
        ),
      },
      {
        label: 'tab-title',
        run: () => (
          (currentRunner = makeRunner('tab-title')),
          scenarioTabTitle(currentRunner)
        ),
      },
      {
        label: 'session-delete-recreate',
        run: () => (
          (currentRunner = makeRunner('session-delete-recreate')),
          scenarioSessionDeleteRecreate(currentRunner)
        ),
      },
      {
        label: 'session-pin',
        run: () => (
          (currentRunner = makeRunner('session-pin')),
          scenarioSessionPin(currentRunner)
        ),
      },
      {
        label: 'session-archive',
        run: () => (
          (currentRunner = makeRunner('session-archive')),
          scenarioSessionArchive(currentRunner)
        ),
      },
      {
        label: 'session-trash',
        run: () => (
          (currentRunner = makeRunner('session-trash')),
          scenarioSessionTrash(currentRunner)
        ),
      },
      {
        label: 'run-history',
        run: () => (
          (currentRunner = makeRunner('run-history')),
          scenarioRunHistory(currentRunner)
        ),
      },
      {
        label: 'settings-advanced',
        run: () => (
          (currentRunner = makeRunner('settings-advanced')),
          scenarioSettingsAdvanced(currentRunner)
        ),
      },
      {
        label: 'settings-telemetry',
        run: () => (
          (currentRunner = makeRunner('settings-telemetry')),
          scenarioSettingsTelemetry(currentRunner)
        ),
      },
      {
        label: 'settings-acceptance',
        run: () => (
          (currentRunner = makeRunner('settings-acceptance')),
          scenarioSettingsAcceptance(currentRunner)
        ),
      },
      {
        label: 'settings-key-clear',
        run: () => (
          (currentRunner = makeRunner('settings-key-clear')),
          scenarioSettingsKeyClear(currentRunner)
        ),
      },
      {
        label: 'settings-subagent',
        run: () => (
          (currentRunner = makeRunner('settings-subagent')),
          scenarioSettingsSubagent(currentRunner)
        ),
      },
      {
        label: 'settings-preset-sync',
        run: () => (
          (currentRunner = makeRunner('settings-preset-sync')),
          scenarioSettingsPresetSync(currentRunner)
        ),
      },
      {
        label: 'settings-mcp',
        run: () => (
          (currentRunner = makeRunner('settings-mcp')),
          scenarioSettingsMcp(currentRunner)
        ),
      },
      {
        label: 'plugins',
        run: () => (
          (currentRunner = makeRunner('plugins')),
          scenarioPlugins(currentRunner)
        ),
      },
      {
        label: 'settings-quality',
        run: () => (
          (currentRunner = makeRunner('settings-quality')),
          scenarioSettingsQuality(currentRunner)
        ),
      },
      {
        label: 'session-switch-race',
        run: () => (
          (currentRunner = makeRunner('session-switch-race')),
          scenarioSessionSwitchRace(currentRunner)
        ),
      },
      {
        label: 'subagent-switch-race',
        run: () => (
          (currentRunner = makeRunner('subagent-switch-race')),
          scenarioSubagentSwitchRace(currentRunner)
        ),
      },
      {
        label: 'reconnect-exhaustion',
        run: () => (
          (currentRunner = makeRunner('reconnect-exhaustion')),
          scenarioReconnectExhaustion(currentRunner)
        ),
      },
      {
        label: 'stop-switch-leak',
        run: () => (
          (currentRunner = makeRunner('stop-switch-leak')),
          scenarioStopSwitchLeak(currentRunner)
        ),
      },
      {
        label: 'history-nav',
        run: () => (
          (currentRunner = makeRunner('history-nav')),
          scenarioHistoryNav(currentRunner)
        ),
      },
      {
        label: 'transcript-stability',
        run: () => (
          (currentRunner = makeRunner('transcript-stability')),
          scenarioTranscriptStability(currentRunner)
        ),
      },
      {
        label: 'stream-follow',
        run: () => (
          (currentRunner = makeRunner('stream-follow')),
          scenarioStreamFollow(currentRunner)
        ),
      },
      {
        label: 'stream-follow-touch',
        run: () => (
          (currentRunner = makeRunner('stream-follow-touch')),
          scenarioStreamFollowTouch(currentRunner)
        ),
      },
      {
        label: 'settings-provider-setup',
        run: () => (
          (currentRunner = makeRunner('settings-provider-setup')),
          scenarioSettingsProviderSetup(currentRunner)
        ),
      },
      {
        label: 'settings-provider-catalog',
        run: () => (
          (currentRunner = makeRunner('settings-provider-catalog')),
          scenarioSettingsProviderCatalog(currentRunner)
        ),
      },
    ]
    assert.deepEqual(
      hermetic.map((block) => block.label),
      [...HERMETIC_LABELS],
      'e2e/run.mjs hermetic table must match e2e/scenario-registry.mjs exactly (same order)',
    )
    blocks.push(...hermetic.filter((block) => scenarioSelected(block.label)))
    if (realEnabled && scenarioSelected('real')) {
      blocks.push({
        label: 'real',
        run: () => (
          (currentRunner = makeRunner('real')),
          scenarioReal(currentRunner)
        ),
      })
    }
  }

  if (!tsAvailable) {
    // No built backend: every hermetic scenario is reported as SKIP, derived
    // from the same registry the runner executes (each block contributes its
    // result name(s) — 'chat/resume' contributes two: chat and resume), plus
    // the opt-in 'real' scenario. Deriving instead of listing keeps the
    // report in sync when scenarios are added.
    for (const name of [...hermeticResultNames(), 'real'].filter(scenarioSelected)) {
      results.push({
        name,
        status: 'SKIP',
        secs: '0.0',
        note: 'packages/harness/dist/cli.js not built (cd packages/harness && npm run build)',
      })
    }
  }

  for (const b of blocks) {
    blockStart = Date.now()
    currentRunner = null
    // Re-verify the packaged web copy before every scenario, not just once at
    // startup: a concurrent rebuild of web/dist (e.g. a smoke gate running in
    // parallel) would otherwise leave the suite testing a mid-build snapshot
    // for its entire run. Fresh trees make this a cheap no-op comparison.
    ensureFreshPackagedWeb()
    try {
      await b.run()
    } catch (e) {
      const name = currentRunner?.current ?? b.label
      if (e instanceof SkipError) {
        results.push({ name, status: 'SKIP', secs: pendingSecs(), note: e.message })
        log(`SKIP [${name}]: ${e.message}`)
      } else {
        results.push({ name, status: 'FAIL', secs: pendingSecs(), note: e.message })
        log(`\nFAIL [${name}]: ${e.stack ?? e.message}\n`)
      }
    }
  }

  if (!realEnabled && tsAvailable && scenarioSelected('real')) {
    results.push({
      name: 'real',
      status: 'SKIP',
      secs: '0.0',
      note: 'set TWO_BROTHERS_REAL_E2E=1',
    })
  }

  // summary
  log('\n=== Two Brothers E2E summary ===')
  let failures = 0
  for (const r of results) {
    if (r.status === 'FAIL') failures++
    const note = r.note ? `  (${r.note})` : ''
    log(`${r.status.padEnd(4)}  ${r.name.padEnd(20)}  ${r.secs}s${note}`)
  }
  log(`total: ${((Date.now() - t0) / 1000).toFixed(1)}s, failures: ${failures}`)
  return failures
}

/**
 * Reap everything the runner still owns: the browser, every live server
 * handle, then any other spawned child (e.g. the web build). Idempotent, and
 * safe to call from the normal tail, the signal handlers and the fatal paths —
 * whichever runs first does the work, the rest are no-ops. This is what makes
 * backend cleanup deterministic: pass, FAIL, exception and interruption all
 * funnel through here, and each reap is awaited before the process exits.
 */
let sweeping = false
async function sweepOwnedProcesses() {
  if (sweeping) return
  sweeping = true
  if (browser) {
    await browser.close().catch(() => {})
    browser = null
  }
  for (const handle of [...servers]) await handle.kill().catch(() => {})
  await Promise.all([...children].map((p) => killPidTree(p.pid, p)))
  // give the exit events a moment to land so nothing is reaped twice
  for (let i = 0; i < 30 && children.size > 0; i++) await sleep(100)
  // helper-owned temp folders (e.g. a workspace added inside the New session dialog)
  for (const dir of scratchDirs) {
    try {
      rmTree(dir)
    } catch {
      // a stray temp dir must never turn a passing run into a failure
    }
  }
  scratchDirs.clear()
}

process.on('uncaughtException', (e) => {
  log(`uncaught: ${e.stack ?? e.message}`)
  sweepOwnedProcesses().finally(() => process.exit(1))
})

// An unhandled rejection would otherwise crash the runner without any
// cleanup (the tail below never runs) and orphan the live backend — route it
// through the same sweep as everything else.
process.on('unhandledRejection', (reason) => {
  log(`unhandled rejection: ${reason?.stack ?? String(reason)}`)
  sweepOwnedProcesses().finally(() => process.exit(1))
})

// Console interruption (Ctrl+C / Ctrl+Break / console close) and external
// termination requests: reap the scenario's backend before exiting so an
// interrupted run never leaves a `cli.js serve` behind. Windows maps Ctrl+C to
// SIGINT and Ctrl+Break to SIGBREAK; both exit 130 by convention.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  process.on(sig, () => {
    log(`received ${sig} — reaping backend processes ...`)
    sweepOwnedProcesses().finally(() => process.exit(sig === 'SIGINT' || sig === 'SIGBREAK' ? 130 : 1))
  })
}

let failures = 1
try {
  failures = await main()
} catch (e) {
  log(`runner crashed: ${e.stack ?? e.message}`)
} finally {
  await sweepOwnedProcesses()
}
process.exit(failures ? 1 : 0)
