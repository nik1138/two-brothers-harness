# Release runbook — `@two-brothers/harness`

How the package ships to npm. **Status: as of 2026-12-07, 0.1.0 is the
current release: published by the `v0.1.0` tag workflow and promoted to
`latest` — both `latest` and `next` point at 0.1.0. The release-candidate
code is `3ce7c20` (release docs on top); the full Windows rehearsal, the
browser matrix and a WSL Linux pass are recorded as PASS below. 0.0.2 is
superseded (tag `v0.0.2` at `354df89`, published 2026-11-18).** The publish
workflow runs the full gate with trusted-publishing provenance before
`npm publish --tag next`; promotion followed after the soak check
(`two-brothers --version`).

Mechanics live in `.github/workflows/publish.yml` — read its header comment
first; it documents the same one-time setup inline. Pushing a `v*` tag (or
running the workflow by hand) executes the release gate — typecheck, build,
in-process + spawned tests, hermetic CLI E2E, real-socket fault injection, web
unit tests + build, selftest, `pack:check`, and a tag↔version check — and then
publishes with `npm publish --tag next`. Provenance is automatic under trusted
publishing when the GitHub repository is public; npm does not generate it for
private source repositories, so the workflow does not pass `--provenance`
explicitly. A `v*` tag whose version does not match
`packages/harness/package.json` fails before publishing. Releases land on the
**`next`** dist-tag, never `latest`, until explicitly promoted below.

## Pre-push release-candidate rehearsal

Run from a clean `main` on Windows; no `TEMP`/`TMP` setup is needed (the
smoke gate and the rehearsal scope the documented Windows Vite/esbuild
workaround to their web-build stages only).

1. `git status --short` is empty and `git log -1 --oneline` is the intended
   commit.
2. Run the one-command rehearsal from the repo root (Windows PowerShell 5.1;
   it prepends Git Bash to `PATH` itself):

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/release-rehearsal.ps1
   ```

   It runs the checklist below in order, prints a PASS/FAIL line with timings
   per step plus a summary table, and ends with
   `RELEASE REHEARSAL: PASS (7/7)`; any child non-zero exit stops it with the
   captured output tail and exit 1: clean tree → candidate build +
   `npm run check` → `scripts/smoke-test.ps1` (`SMOKE TEST: PASS`) →
   `node scripts/tarball-smoke.mjs` (`TARBALL SMOKE: PASS (7/7)`) and
   `npm run pack:check` → `scripts/e2e-test.ps1` (0 failures; the opt-in
   `real` scenario skips; needs system Edge, not run in CI) → final
   clean-tree check.

   Fast iterations: `-SkipBrowser` (skip the system-Edge pass) and
   `-SkipTarball` (skip tarball smoke + pack:check); a release candidate
   needs the full run. The manual steps below remain the fallback when one
   step must be run alone.

3. **Independent subagent E2E gate.** On the merged tree, spawn separate
   subagent lanes (not the feature author) for the browser matrix, the CLI E2E
   on sources and `dist`, the packed-tarball/clean-install flow, and a WSL
   Linux pass (typecheck + full package suite, so POSIX-only tests run). Each
   lane must report its command, count and PASS; one FAIL blocks publishing.
   The rehearsal above is the single-machine counterpart, not a replacement.

   Latest recorded gate evidence — **0.1.0 release prep, release-candidate
   code `3ce7c20` (docs commit on top changes no tested code), 2026-12-07** (Windows, gate PATH Node v24.13.0/npm 11.21.2;
   default PATH Node v22.23.4/npm 10.9.9). **Final verification on the
   committed tree:** `npm run typecheck` clean (exit 0); full package suite
   `npm test` **3 494 total / 3 480 pass / 0 fail / 0 cancelled / 14 skipped**
   (exit 0); reference `node tests/run-all.ts` **37 total / 37 pass / 0 fail /
   0 skipped**; web `npm test` **947/947** plus a successful `npm run build`;
   hermetic CLI E2E **20/20** on sources and **20/20** against `dist`;
   `node e2e/faults.ts` **7/7**; `node dist/selftest.js` PASS; tarball smoke
   **PASS 7/7**; `npm run pack:check` exit 0 (`publint` "All good!", `attw`
   ESM/bundler green). The MCP runtime dependency is
   `@earendil-works/pi-mcp@1.8.0` (cross-spawn 7.1.2; `npm audit --omit=dev`
   reports 0 vulnerabilities). The one-command rehearsal is **PASS (7/7)** in 680.7 s,
   including the browser matrix (**0 failures**; the opt-in `real` scenario
   skipped) and a final clean-tree check. A WSL Linux pass on Ubuntu-24.04
   (Node v24.16.0) ran typecheck clean and the full package suite:
   **3 494 total / 3 489 pass / 0 fail / 5 skipped** (Windows-only cases
   skip). That pass caught one Linux-only settings race (a preserve-write
   materialized the default acceptance timeout); it is fixed in `10a91d1`
   and the suite is green on both platforms. The independent subagent
   sign-off required by step 3 above has not been recorded separately: these
   runs were executed in one agent session. Metadata audit: package version
   0.1.0 consistent across lockfiles, `[0.1.0]` CHANGELOG present,
   README/quickstart/package README now say 0.1.0, tags are
   `v0.0.1`/`v0.0.2`/`v0.1.0`, and the npm registry's `latest` and `next`
   both point at 0.1.0. For a future release, verify
   `git rev-list --count origin/main..HEAD` and push all local commits before
   publishing.

   Deferred requirements (not release gates): multi-question clarification is
   `docs/design-review.md` limitation #4; unproven real-model cooperation value
   is `docs/distribution-readiness.md` "Still open". Both carry an explicit
   owner decision to defer until after 0.1.0.

4. Push and confirm CI green on the ubuntu Node 22/24 matrix and the
   `windows-latest` Node 24 leg.
5. Only then follow the publishing checklist below (tag + workflow).

## One-time external setup (owner, ~5 minutes remaining)

1. **npm org and package existence are done.** `@two-brothers` exists and
   `@two-brothers/harness@0.0.0` is a live placeholder, so the package settings
   and Trusted Publisher UI are available. `npm whoami` is `nik1138`; the gate
   PATH uses Node **v24.13.0** / npm **11.21.2** (supports `npm trust`), while
   the default PATH has Node **v22.23.4** / npm **10.9.9**. The publish
   workflow upgrades to npm 11 itself.
2. **Link the Trusted Publisher.** Open the package's
   **Settings → Trusted publishing** on npmjs.com (or
   <https://www.npmjs.com/package/@two-brothers/harness/access>) and add a
   GitHub Actions trusted publisher with:
   - Organization or user: `nik1138` (the GitHub owner, not the npm org)
   - Repository: `two-brothers-harness`
   - Workflow filename: `publish.yml` (filename only, case-sensitive)
   - Environment: *(leave blank — the workflow uses no GitHub environment;
     if you later add one to the workflow, enter its name in both places)*
   - Allowed actions: **npm publish** must be enabled. Configurations created
     after Sep 03 2026 default to stage-only (`npm stage publish`); this
     workflow runs direct `npm publish`, so stage-only is not enough.
     Optionally enable **npm dist-tag** if the workflow should promote tags.
     The package `repository.url` must match this GitHub repository exactly
     (it does).

   CLI equivalent (needs account-level 2FA; npm prompts for an OTP or opens a
   browser authentication URL):

   ```powershell
   npm trust github @two-brothers/harness --file publish.yml --repo nik1138/two-brothers-harness --allow-publish
   npm trust list @two-brothers/harness   # verify; also needs the OTP
   ```

   Omitting `--environment` leaves it blank. A new trusted-publisher
   configuration must complete a successful publish within **2 days**, or it
   expires; do this immediately before running the workflow.

   **Private repository caveat:** npm does not generate provenance for
   packages built from private source repositories, even with trusted
   publishing. The workflow therefore does not pass `--provenance`; the
   package publishes without an attestation while the repo stays private.
   Make the repository public if you want the provenance badge.

## Publishing 0.1.0 (current release)

**Done on 2026-12-07:** the `v0.1.0` tag was pushed (publish workflow) and the
package was promoted to `latest`; both `latest` and `next` point at 0.1.0.
The version, CHANGELOG and lockfiles were cut at release-candidate code
`3ce7c20` (docs commit on top). The checklist below is the record of that
release and the template for the next one; the GitHub Release page (step 6)
is still owner-manual.

1. Confirm `packages/harness/package.json` is `0.1.0`, the tree is clean
   (`git status --short` empty; `.workbuddy/` is locally excluded, not
   tracked) and `git log -1 --oneline` is the final release-candidate commit
   (`3ce7c20` at the time of writing); `main` was pushed and `v0.1.0` tagged
   on 2026-12-07.
2. The full rehearsal, browser matrix and WSL pass are recorded as PASS on
   `3ce7c20` (see the gate evidence in step 3 above). Step 3's independent
   subagent sign-off is still an owner step. Re-run the rehearsal after any
   further commit:
   `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/release-rehearsal.ps1`
   (or its steps individually: `scripts/smoke-test.ps1`,
   `node scripts/tarball-smoke.mjs`, `npm run pack:check`,
   `scripts/e2e-test.ps1`), plus the WSL Linux pass.
3. Publish: after the push to `main` in step 1, either
   `git tag v0.1.0 && git push origin v0.1.0` or Actions → publish → Run
   workflow. Both triggers run the same gate and publish to the `next`
   dist-tag.
4. Verify: `npm view @two-brothers/harness version` and `dist-tags`, then
   `npm install -g @two-brothers/harness@next` and
   `two-brothers --version` → `0.1.0`.
5. Promote and refresh the release docs (done 2026-12-07). Keep the rule of
   making these edits only **after** publishing, so the docs never claim
   availability early:
   - `npm dist-tag add @two-brothers/harness@0.1.0 latest`
   - `README.md`: "The current release is **0.1.0**"
   - `docs/quickstart.md`: "v0.1.0 is the latest release"
   - `packages/harness/README.md`: "v0.1.0 is the latest published release"
   - this file's **Status** line
6. Create the GitHub Release page for `v0.1.0` (owner-manual — there is no
   `gh` CLI in the current setup).

## Publishing 0.0.1 (first release)

**Use Actions → publish → Run workflow on final `main`** — the `workflow_dispatch`
path runs the identical gate + publish without any tag involvement.

The old local `v0.0.1` tag pointed at `157c952` (pre-redesign), so it was not
reused. The published `v0.0.1` tag was created with the GitHub release and
points at `b871b5a`, the commit the publish workflow built and attested.

For releases after 0.0.1 the generic flow is: bump `version` in
`packages/harness/package.json`, merge to `main`, then
`git tag vX.Y.Z && git push origin vX.Y.Z` — the tag push triggers this same
workflow.

Whatever the trigger:
1. The workflow upgrades to npm ≥ 11.5.1 itself (Trusted Publisher OIDC
   requires it; Node 22 still ships npm 10) — no local toolchain changes.
2. Confirm success: the run ends with the package on the `next` tag.

## Verify the published package (any machine, Node ≥ 22.19)

```bash
npm install -g @two-brothers/harness
two-brothers --version
two-brothers run "Plan a migration from Redis to Valkey" --provider mock
two-brothers serve --port 8600   # http://127.0.0.1:8600 serves the packaged web UI
```

Expected: `--version` prints `0.1.0`;
the mock run prints a decision with the
compact `tokens … in / … out` usage footer and exits 0; `serve` serves the
built Vue workspace from the tarball (no separate frontend build).

### Source maps ship in the tarball

The package keeps its tsc source maps (`dist/*.js.map` and the declaration
maps): `sourceMap`/`declarationMap` are on in
`packages/harness/tsconfig.build.json`, and every `dist/*.js` already carries a
`sourceMappingURL`, so dropping the maps would leave dead links and a stack
trace that points into nowhere. Measured on the 0.1.0 package: **693 files,
1.96 MB packed / 8.16 MB unpacked**, of which **342 `.map` files are 2.70 MiB
— 33.1% of the unpacked size** — a small packed cost because maps compress
well. That is the deliberate trade: an npm-installed user, or a crash report
from their machine, gets a stack trace that resolves back to the TypeScript
sources.

## After publishing 0.0.1 (docs, immediately)

**Done on 2026-11-09:** the workflow published to `next`, `0.0.1` was
promoted to `latest`, the README/quickstart install commands are untagged,
and the `v0.0.1` GitHub release is live. The steps below are the checklist
the next release repeats.

1. Verify the registry:
   ```bash
   npm view @two-brothers/harness version
   npm view @two-brothers/harness dist-tags
   ```
2. Update the release notes in the same docs commit: replace the
   pre-release wording in the root `README.md`,
   `packages/harness/README.md` and `docs/quickstart.md` with the real
   install command, and keep this file's **Status** line in sync.
3. Open the npm package page and confirm the README/license/repository and
   the dist-tags.

## Promote to `latest` and drop the `@next` suffix

**Done on 2026-12-07:** 0.1.0 was promoted the same way — `latest` and
`next` both point at `0.1.0` (0.0.2 was promoted on 2026-11-18). The steps
remain for future pre-releases.

When `@next` has soaked and you are ready to make it the default install:

```bash
npm dist-tag add @two-brothers/harness@0.1.0 latest
npm install -g @two-brothers/harness   # no tag = latest
```

Then switch the README/quickstart install commands from
`@two-brothers/harness@next` to the untagged package, and keep
`docs/release.md`'s **Status** line in sync. Do the README edits **after** the
tag is actually `latest`, so the docs never claim availability early.
