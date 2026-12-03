# Two Brothers — handoff

Local working handoff, tracked as the checkpoint record (owner decision
2026-11-14). The frozen historical snapshot is `docs/history/handoff.md`; this
file is the current state for the next session. The previous refresh
(2026-12-02 evening, program 11) is superseded — its detail stays in git
history; release mechanics and evidence live in `docs/release.md`.

Last updated: **2026-12-03** (program 13, quality/polish wave). **Checkpoint:
the program-13 merge train on `main`** (queue **Run next**, native-dialog
cancel, plugin scaffold/install + TUI `/plugins`, workspace CLI + TUI
`/workspace` picker, TUI app-namespace keybindings, trash retention), with this
docs refresh on top; `main` is pushed. **No tag, publish or version bump.**

Evidence: `.tmp/package-full-final2.log` / `package-exit-check.log` (full
package suite and exact exit code), `.tmp/web-full-final.log` (web units),
`.tmp/browser-final.log` (full matrix), `.tmp/cli-e2e-final.log`,
`.tmp/cli-e2e-dist-final.log`, `.tmp/faults-final.log`, `.tmp/check-final.log`,
and the lane reports in git history. Machine: Windows, Node v24.13.0, system
Edge headless.

## Current state

| Item | Value |
|---|---|
| Branch / HEAD | `main` = `origin/main` at the program-13 checkpoint + the Windows picker fix + the `.two_brothers` data-dir merge; **424 commits since `v0.0.2`** |
| Published | **STILL 0.0.2 on `latest` and `next`**; tags only `v0.0.1` / `v0.0.2` (`v0.0.2` at `354df89`). **No tag, publish or version bump this session.** The GitHub Release *page* for `v0.0.2` remains the one owner-manual step (no `gh` CLI) |
| This session | **Program 13** (2026-12-03): queue **Run next** + additive `queue_position`; loopback native-dialog **Cancel** via `AbortSignal`; plugin `scaffold`/`install` + read-only TUI `/plugins`; `workspaces list\|add\|remove\|rename` + TUI `/workspace` picker; TUI app-namespace keybindings (`find`/`agents`/`steer`/`external-edit`, v2 `bindings`); 30-day trash retention default + list summary; rewind E2E shape/allowlist hardening. Then the **Windows folder-dialog visibility fix** (topmost promoter, corrected focus fallback) and the **project-local `.two_brothers` data directory** (default store `<cwd>/.two_brothers/sessions`, explicit override, live store migrated). Docs refreshed; no dependencies, packaging or version change. **Nothing removed; no branch deleted.** |
| CI | Results **not observed** (no `gh` CLI). Last observed green runs remain [45813789753](https://github.com/nik1138/two-brothers-harness/actions/runs/45813789753) at `6ba53ed` and [45821219237](https://github.com/nik1138/two-brothers-harness/actions/runs/45821219237) at `2347d7c` |
| Merged-tree package gate | Full package suite **PASS**: **3 464 tests / 3 450 pass / 0 fail / 14 skipped**, exact `node` exit **0**; typecheck/build PASS. Web suite **928/928**, `vue-tsc`/Vite build PASS. Browser matrix **56 PASS / 0 FAIL / 1 opt-in `real` SKIP** in **380.5 s** over **55 registry labels / 56 result names**. CLI E2E **20/20** on sources and `--dist`; faults **7/7**; root `npm run check` PASS (125 dist files). **Release rehearsal PASS 7/7 in 785.5 s** (clean tree → build/check → smoke → tarball 7/7 → pack:check → browser **379.3 s / 0 failures** → clean tree). Picker/data-dir follow-ups: targeted suites + full suite above; CLI E2E 20/20 after the data-dir merge |
| Linux / WSL | **PASS** on the merged tree (WSL Ubuntu-24.04, Node v24.16.0): full suite **3 449 / 3 445 pass / 0 fail / 4 Windows-only skips** in **327.8 s**, and `tsc --noEmit` PASS (`.tmp/wsl-final.log` / `/tmp/wsl-run2.log`) |
| Packaging | No dependency/version edit. 0.0.2 figures still stand: **428 files / 1.66 MB packed / 6.77 MB unpacked**; the full release rehearsal passed 7/7 (no publish/tag) |
| Live serve | **Running**: `127.0.0.1:8600`, pid **151372**, restarted 2026-12-03T11:03:30Z from the rebuilt dist with the `.two_brothers` default; holding a **live** writer lock at `packages/harness/.two_brothers/sessions/.writer.json`. The legacy store was moved there after a clean stop/unlock; do not `sessions unlock` while this server runs |
| Provider settings | Shape audit 2026-12-03: roles `lmstudio` + `http://localhost:1234/v1` + `lfm3-1.7b`; one encrypted `opencode-go` key and the `lmstudio` provider (including `spark-x2.6-4b@q4_k_m`, `lfm3-1.7b`, `ternary-bonsai-2.5-27b`) are stored. The owner should confirm these are the intended live-app settings |
| Worktrees | **170** registered (158 pre-existing + program-13/Windows/data-dir lanes); **nothing removed**. Read-only audit `.tmp/d1-inventory-2026-12-03.md` / `.tmp/d1-reaudit-2026-12-03.md` found 5 worktrees/branches with unmerged commits and the old `dev` branch (75), contradicting the 2026-12-02 "no unique work" claim — re-audit before D1 cleanup |

## Program 13 (2026-12-03, quality/polish wave)

| Feature | What landed | Tests |
|---|---|---|
| Queue **Run next** | `RunManager.promoteQueued`/`queuePosition`; `POST /api/runs/{run_id}/run-next`; additive `queue_position` on active records in `GET /api/runs[/{id}]`; web per-row **Run next** with authoritative refresh (no optimistic reorder); `e2e` `queue-run-next` (delayed acceptance fixture) | `steering` 34 + route/list cases; web `queueState` 24; browser scenario |
| Native-dialog **Cancel** | `pickDirectory({signal})` aborts/dismisses with a distinct `cancelled` result; `POST /api/fs/pick-directory/cancel` (loopback, 200/409, slot released at cancel); web **Cancel the system folder dialog** with stale-pick token; `workspace-system-picker` cancel phase | `fspick`/`fspickapi` 23; web `fsPickApi` 9; server 124 |
| Plugin scaffold/install | `pluginscaffold.ts` (`scaffoldPlugin`, `installPlugin`, typed errors); `plugins scaffold|install` CLI (+`--force`/`--dry-run`/`--name`); template loads through `PluginManager`; `clihelp` | `pluginscli` 16 |
| TUI `/plugins` | chordless read-only report: directory, selection, loaded code tools/hooks, bundles, bounded diagnostics | `tuiintegration` (3 cases) + TUI suites |
| Workspace CLI + TUI picker | `workspaces list|add|remove|rename` + `add --pick`; `clihelp`; TUI `/workspace` read-only when `--workspace` pinned, registry picker + unbind otherwise, idle-only, `@path` follows the new root | `cliergonomics` + `tuiintegration` (4 cases) |
| TUI app-namespace keybindings | v2 `bindings` adds `find`/`agents`/`steer`/`external-edit`; v1 stays globals-only; defaults die after rebind; modal scopes fixed; editor rows + `/keys show` | `tuikeys`/`tuikeyseditor`/`tuikeysv2`/`tuiintegration` |
| Trash retention | `SESSION_TRASH_RETENTION_DAYS = 30`, `summarizeTrash`, optional purge flag with `defaulted`, list summary; no automatic deletion | `sessionstrash` 65 (63 pass/2 pre-existing skips) |
| Rewind E2E | documented JSON shape, derived counts, 1/100 allowlist boundaries, invalid/non-integer/JSON-injection rejection | `e2e/cli.ts` 20/20 |

### Gates on the merged tree

- Package **3 449 tests / 3 435 pass / 0 fail / 14 skipped** (exact exit 0);
  typecheck/build and dist selftest PASS.
- Web **928/928**, `vue-tsc`/Vite build PASS.
- Browser **56 PASS / 0 FAIL / 1 expected opt-in SKIP (`real`)** in
  **380.5 s** over **55 registry labels / 56 result names** (the new
  `queue-run-next` is hermetic; `workspace-system-picker` gained the cancel
  phase).
- CLI E2E **20/20** on sources and `--dist`; faults **7/7**; root
  `npm run check` PASS (125 dist files).

### Review notes and limitations

- The merged TUI integration file combined three lanes' tests; one merged
  assertion needed a wait for the inline `/` picker and a wrap-tolerant regex
  (the notice wraps at 80 columns). The product behavior is unchanged.
- The `workspace-system-picker` browser phase still stubs the pick route (no
  OS dialog in automation); the real server abort is covered in-process by
  `fspickapi.test.ts`. The **real Windows dialog remains a manual check**.
- `queue-run-next` uses a delayed executable-acceptance fixture so the mock
  work run stays `running` while waiters queue; it asserts the promoted run
  starts next after the active stop.
- WSL/Linux re-ran on the merged tree: **3 449 / 3 445 pass / 0 fail / 4
  Windows-only skips** in 327.8 s plus typecheck PASS. The live serve
  prevented a real-store `sessions gc`/`sessions unlock` (a copy was used for
  the dry-run).

## Project-local `.two_brothers` data directory (2026-12-03)

- **Requirement:** all project runtime data for a workspace lives in a
  `.two_brothers` folder instead of `sessions/`.
- **Layout:** data root `<cwd>/.two_brothers`; sessions store
  `<cwd>/.two_brothers/sessions` (existing store layout unchanged: settings,
  workspaces registry, session JSONL, meta, trash, spill, undo, runtime,
  subagents, lock). Explicit `--sessions-dir` / `ServerOptions.sessionsDir` /
  TUI `sessionsDir` still win.
- **Code:** new `src/datadir.ts` (`DATA_DIR_NAME`, `dataDir`,
  `defaultSessionsDir`, optional `legacySessionsDirNotice` helper with no
  ambient wiring); server/CLI/TUI/configview/doctor/supportbundle defaults
  updated; `.gitignore` covers `/.two_brothers/` and
  `/packages/harness/.two_brothers/`.
- **Security:** `.two_brothers` is in `SENSITIVE_DIRS`; workspace read/list/
  search/index tools refuse or skip it (case-insensitive), so the model cannot
  read transcripts/settings through workspace tools. Explicit
  `--sessions-dir sessions` keeps the legacy store usable but that path is not
  covered by the `.two_brothers` boundary.
- **Reviews:** first review requested changes for an ambient legacy notice that
  polluted machine stderr (and a broken PowerShell `Move-Item` without the
  parent directory); follow-up removed the ambient notice, fixed the migration
  command and stale docs, added sensitive/notice tests; a final test was made
  cwd-independent.
- **Live migration:** stopped the old server (pid 199764), verified/unlocked
  its stale lock with `--sessions-dir sessions`, created
  `packages/harness/.two_brothers`, moved `sessions` to
  `.two_brothers/sessions`, restarted on the rebuilt dist (pid 151372).
  `/api/health` OK and `/api/sessions` returned all 5 sessions from the new
  path; the legacy `packages/harness/sessions` no longer exists.
- **Tests:** `datadir` suite registered; workspace sensitive-final and index
  exclusion pinned; full package suite **3 464 / 3 450 pass / 0 fail / 14
  skipped**; CLI E2E **20/20**; typecheck/build PASS.

## Windows folder-dialog fix (2026-12-03, after program 13)

- **Reported symptom:** Add workspace → **Choose folder…** stayed on “Waiting
  for the dialog…” and the native folder dialog was not visible. Independent
  verification with the corrected live pid found the dialog existed as a
  visible `#32770` (rect 930,429..1741,1268) but was **not topmost and not
  foreground**, behind the fullscreen DSH window. Root cause: `serve` spawns
  the picker as a background process; the offscreen owner form did not give
  the dialog foreground rights.
- **Fix (`88cc359` + `755ec39`, merged `b572eed`):** removed the offscreen
  owner form; plain `ShowDialog()`. A bounded (`100 × 120 ms`, stops after 4
  stable promotions) `Add-Type` C# `PickDialogWin` background promoter finds
  the real visible titled `#32770` of the picker process and calls
  `ShowWindow(SW_RESTORE)`, `SetWindowPos(HWND_TOPMOST)`,
  `BringWindowToTop`, with best-effort `SetForegroundWindow` + corrected
  `AttachThreadInput` (returned thread id, promoter thread, try/finally
  detach) and an Alt nudge. Non-expandable here-string; dead
  `System.Drawing` removed; compile-failure fallback keeps the dialog usable.
- **Independent review:** first round **CHANGES REQUESTED** on the P2
  `AttachThreadInput` PID/thread-id defect (and the latent `user32` vs
  `kernel32` export); follow-up **ACCEPT** with no P0/P1/P2.
- **Proof:** before-fix screenshot showed no dialog above the app; after-fix
  probe: `topmost=true (0x10109)`, `foreground=true`, dialog z=5 vs DSH z=13;
  Escape returned `{"cancelled":true}` (2 574 ms), Enter returned
  `{"path":"C:\\code"}` (2 600 ms). Independent browser passes 6/7 on the
  live server (pid 199764) reproduced the same topmost/foreground state and
  clean cancels twice.
- **Live restart:** stopped pid 217492 (old dist), verified its writer lock
  stale, ran `sessions unlock`, started pid 199764 from the rebuilt dist;
  `/api/health` OK. This is the one operational change to the live app.

## Program 12 (2026-12-02, native folder picker)

| Branch / tip | Merge | What landed |
|---|---|---|
| `feat-fspick` @ `fe767c8` | `8e0ef1d` + `0b8e906` | New `src/fspick.ts`: pure command construction and a bounded spawn runner for Windows (`powershell.exe -NoProfile -STA -WindowStyle Hidden` + `System.Windows.Forms.FolderBrowserDialog`, `ShowNewFolderButton`, path via `TB_PICK_INITIAL` env — no script interpolation), macOS (`osascript choose folder`, escaped default location, control-character paths dropped) and Linux (`zenity` then `kdialog`). Cancel vs failure is per-helper (Win32 exit 2; macOS stderr signature; clean stderr for GTK/KDE), ENOENT falls through to the next helper, output is capped at 8 KiB, the default wait is 4 minutes, and a wedged child settles after the kill escalation. `POST /api/fs/pick-directory` is loopback-only (403 otherwise), single-flight (409), maps 400/408/500/501 honestly and never writes settings; `ServerOptions.pickDirectory` is the test seam. Tests: command construction, cancel/failure/empty/non-directory, ENOENT fallback, timeout settlement, and HTTP 200/cancelled/409/408/500/501/400 |
| `feat-web-fspick` @ `f559094` | `f39b73b` + `1a52968` | `pickDirectory()` client; `WorkspaceFinder` gains a prominent **Choose folder…** `.wsf-system-pick` row with the hint that a new folder can be created there, waiting/selected/cancel notices, 501/409/408 copy, `load(next, selectPath)` so the picked folder is selected for immediate confirmation, and a monotonic pick token so a delayed native result cannot overwrite later in-app navigation. Add/New-session/FolderPicker inherit it. Tests: API client request/mapping/error propagation |
| `test-e2e-fspick` @ `42d77a2` | `ca0f9c0` | Hermetic `workspace-system-picker`: intercepts `POST /api/fs/pick-directory` (no OS dialog in CI), checks cancel keeps the path and disables Add, success selects the returned folder and adds the workspace, and 501 shows the fallback while the in-app controls stay usable |
| `docs-fspick` @ `4899c68` | `ad42bd2` | Quickstart workspace flow (system dialog, new folder, cancel/fallback, local-only/one-at-a-time), troubleshooting rows (501/409/408/missing folder), testing Program 12 evidence, CHANGELOG, backlog decision record. Timeout wording corrected to the shipped 4-minute bound |

### Reviews and fixes

- Independent review lane `review-fspick` (base `4acb867..ca0f9c0`):
  **CHANGES REQUESTED** — no P0/P1. P2s: non-zero exit masked real failures as
  cancel; the picker timeout sat at Node's default HTTP request timeout; a
  child that never closed could wedge the single-flight guard. P3s: macOS
  AppleScript escaping ignored control characters; a delayed pick result could
  overwrite later in-app navigation.
- Fixes in `fe767c8` (backend) and `f559094` (web): per-helper cancel
  contracts, failed exits raise bounded errors, 4-minute default, 3-second
  post-kill settle fallback, control-character initial paths omitted on
  macOS, and a monotonic pick token invalidated by navigation/retry. Tests
  added for cancel-vs-failure, empty stdout, non-directory output, ENOENT
  fallback and a never-closing child. Docs timeout wording corrected.
- Lead checks: the WinForms types/owner form construct under
  `powershell.exe -STA` (`OK newFolder=True size=1x1`); the real OS dialog was
  not opened by automation (would be intrusive), and the browser scenario
  stubs the route by design.
- Flake note: `session-pin` and `queue-force` determinism fixes from program 11
  remain green in this matrix.

### Gates on the merged tree

- Package **3 409 tests / 3 395 pass / 0 fail / 14 skipped**; typecheck,
  build and dist selftest PASS.
- Web **919/919**, `vue-tsc`/Vite build PASS.
- Browser **55 PASS / 0 FAIL / 1 expected opt-in SKIP (`real`)** in
  **380.0 s** over **54 registry labels / 55 hermetic result names**.
- WSL/Linux: full suite **3 409 / 3 405 pass / 0 fail / 4 Windows-only skips**
  and typecheck PASS; Windows CLI E2E **20/20** on sources and `--dist`,
  faults **7/7**, dist selftest PASS.
- Root `npm run check` **PASS** (123 dist files); offline smoke **PASS**. No
  release rehearsal (no packaging change).

## Decisions recorded 2026-12-02 (native folder picker)

- **The system dialog is the primary workspace chooser.** The web finder's
  **Choose folder…** opens the OS dialog on the local server host, which is
  what allows creating a new folder during selection. The in-app browser
  remains the fallback everywhere and is the only path on unsupported hosts.
- **Local-only, one at a time.** The endpoint is loopback-only, single-flight
  and bounded (4 minutes); 403/409/408/501 are honest. The dialog appears on
  the server's desktop, so headless/remote servers guide the operator to the
  in-app browser.
- **Platform helpers, honest fallback.** Windows uses
  `FolderBrowserDialog` with `ShowNewFolderButton`; macOS uses
  `osascript choose folder`; Linux tries `zenity` then `kdialog`. No helper =
  `501`, never a silent no-op.
- **A picked folder is selected for confirmation.** The finder loads the
  picked path and selects it, so **Add workspace** is one click away; cancel
  leaves the current folder and selection untouched.
- **No protocol or permission change.** No settings/state writes, no workspace
  registration from the picker, no new dependencies.
- **Browser coverage stubs the OS dialog.** CI cannot show a native dialog, so
  `workspace-system-picker` intercepts the route and proves cancel, pick/add
  and 501 UI behaviour; the real dialog remains a manual/operator check.

## Next steps (owner-gated unless noted)

- **Try the real dialog once on Windows** (`Add workspace` → **Choose
  folder…**): confirm it comes to the front, allows New Folder, returns the
  path, and that cancel is clean. This is the one path automation cannot cover.
- Release decisions A1–A2 (bump/notes/rehearsal → tag → publish → promote; the
  GitHub Release page for `v0.0.2` is still manual).
- D1: decide the unmerged/merged worktrees (enumerate reparse points first;
  never recursive-delete).
- Optional polish: a picker "Cancel" that terminates the server-side dialog,
  a TUI/CLI workspace picker, plugin scaffold/install, a "Run next" queue
  reorder action, A3b only if the CLI/TUI contract break is accepted,
  per-surface keybinding epic.
