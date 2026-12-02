# Two Brothers — handoff

Local working handoff, tracked as the checkpoint record (owner decision
2026-11-14). The frozen historical snapshot is `docs/history/handoff.md`; this
file is the current state for the next session. The previous refresh
(2026-12-02 evening, program 11) is superseded — its detail stays in git
history; release mechanics and evidence live in `docs/release.md`.

Last updated: **2026-12-02** (program 12, native folder picker). **Checkpoint:
`1a52968`** — program 12 is merged into `main` (native OS folder dialog for
workspace selection, web **Choose folder…** action, stale-pick guard, browser
scenario, docs); this docs refresh is the tracked commit on top and `main` is
pushed. **No tag, publish or version bump.**

Evidence: `.tmp/package-test-p12b.log` (full package suite),
`.tmp/browser-e2e-p12b.log` (final matrix),
`.tmp/smoke-p12.log` (offline smoke), `.tmp/wsl-p12b.log` (Linux/WSL), the lane
reports in git history, and the review lane report. Machine: Windows, Node
v24.13.0, system Edge headless; WSL Ubuntu-24.04 with Node v24.16.0.

## Current state

| Item | Value |
|---|---|
| Branch / HEAD | `main` = `origin/main` = **`1a52968`** + this docs refresh. Program 12 merged the native picker backend, web action, browser scenario, review fixes and docs; `main` is pushed. **391 commits since `v0.0.2`** |
| Published | **STILL 0.0.2 on `latest` and `next`**; tags only `v0.0.1` / `v0.0.2` (`v0.0.2` at `354df89`). **No tag, publish or version bump this session.** The GitHub Release *page* for `v0.0.2` remains the one owner-manual step (no `gh` CLI) |
| This session | Program 12 ("system folder select for workspaces"): `POST /api/fs/pick-directory` opens the OS native folder dialog on the local server host (Windows `FolderBrowserDialog` with **New Folder**, macOS `choose folder`, Linux `zenity`/`kdialog`), loopback-only, one dialog at a time, 4-minute bound, honest 501 when unavailable. The workspace finder (Add workspace, New session → Add folder, FolderPicker) now leads with **Choose folder…** and keeps the in-app browser as fallback; a picked folder is selected for immediate confirmation. Browser scenario `workspace-system-picker` covers cancel, pick/add and 501. Review hardening: non-zero exits now distinguish cancel from failure, a wedged child settles and releases the single-flight guard, AppleScript initial paths with control characters are dropped, stale pick results cannot clobber later in-app navigation. **Nothing removed, no branch deleted.** |
| CI | The push triggered the GitHub workflow for the new `main`; results were **not observed** in this session (no `gh` CLI). The last observed green runs remain [45813789753](https://github.com/nik1138/two-brothers-harness/actions/runs/45813789753) at `6ba53ed` and [45821219237](https://github.com/nik1138/two-brothers-harness/actions/runs/45821219237) at `2347d7c` |
| Merged-tree package gate | Full package suite **PASS**: **3 409 tests / 3 395 pass / 0 fail / 14 skipped**; typecheck/build PASS. Web suite **919/919**, `vue-tsc`/Vite build PASS. Browser matrix **55 PASS / 0 FAIL / 1 opt-in `real` SKIP** in **380.0 s** over **54 registry labels / 55 hermetic result names**. Root `npm run check` **PASS** (123 dist files). Offline smoke **PASS**. Release rehearsal was **not run** (no packaging/version change) |
| Linux / WSL | **PASS** on the merged tree: full suite **3 409 / 3 405 pass / 0 fail / 4 Windows-only skips** in 327.4 s and typecheck PASS. CLI E2E **20/20** on sources and `--dist`, faults **7/7**, dist selftest PASS on Windows against the same sources |
| Packaging | No dependency/version edit. 0.0.2 figures still stand: **428 files / 1.66 MB packed / 6.77 MB unpacked**; no publish rehearsal this program |
| Live serve | **Not running** — no listener on `:8600`. `packages/harness/sessions/.writer.json` is still a stale lock (`owner: serve`, `pid 85188`, dead); `doctor` reports `writer-lock: warn`, `support` reports `state: "stale"`, and `sessions lock` shows it explicitly. `sessions unlock` can remove it after the usual operator check |
| Provider settings | Unchanged since 2026-11-26: one encrypted provider key plus the local `lmstudio` provider and role settings in `packages/harness/sessions/settings.json`; the owner should still confirm the re-created key/roles are intended |
| Worktrees | **158** registered; **nothing removed** this session. The program-12 lane/review worktrees remain, as do all earlier program-3–11, improvement, audited and superseded worktrees (cleanup is D1) |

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
