# Session storage

How `@two-brothers/harness` keeps durable sessions. The public session name
(`<name>.jsonl`) and the envelope bytes inside are unchanged by the layout;
only the paths around them differ.

## Default location

By default, all Two Brothers runtime data for a workspace lives under the
project-local data directory `<workspace-cwd>/.two_brothers/`. The sessions
store root is:

```text
<workspace-cwd>/.two_brothers/sessions/
```

This default applies when neither `--sessions-dir` nor an explicit
`options.sessionsDir` / TUI `sessionsDir` is given. An explicit
`--sessions-dir`, `ServerOptions.sessionsDir`, or TUI `sessionsDir` continues
to win byte-for-byte.

## Legacy `sessions/` migration

Earlier releases used `<workspace-cwd>/sessions/` as the default store. Two
Brothers does **not** auto-move or auto-copy an existing `sessions/` store.
Existing data is left untouched. To migrate once, stop any running `serve`/TUI
writer, then move the directory:

```powershell
New-Item -ItemType Directory -Force .two_brothers
Move-Item sessions .two_brothers\sessions
```

Or, on shells without `Move-Item`:

```sh
mkdir -p .two_brothers && mv sessions .two_brothers/sessions
```

If you want to keep using the legacy location, pass `--sessions-dir sessions`
(or the equivalent explicit `sessionsDir` option) — explicit paths still
override the default.

## Security boundary

Because `.two_brothers/` lives inside the model workspace, workspace tools
treat it as sensitive. `workspace_read_file`, workspace listing/search, and the
file index refuse or skip `.two_brothers/` paths (case-insensitive, like other
sensitive directory names). This prevents model tools from reading session
transcripts, settings, or keys through workspace file tools.

## Layouts

### Flat (legacy default)

Until a store is migrated, sessions keep the original layout:

```text
<sessions-dir>/
  <name>.jsonl
  <stem>.meta.json
  runtime/<name>.events.jsonl
  settings.json
  workspaces.json
  undo/
```

### Directories (migrated)

`sessions migrate` writes `<sessions-dir>/.layout.json`
(`{"version":1,"layout":"dirs"}`) and moves every session into a
project/session directory:

```text
<sessions-dir>/
  .layout.json
  <project>/<stem>/
    session.jsonl
    meta.json          # title, workspace_id, pinned, archived, parent, timestamps
    events.jsonl       # runtime/tool/approval events
  settings.json
  workspaces.json
  undo/
```

`<project>` is a readable slug plus eight hex characters of the normalized
workspace path, e.g. `two-brothers-harness-1a2b3c4d`. Sessions with no known
workspace use the reserved `_global` project. The hash keeps two same-named
folders distinct; the slug keeps the directory navigable.

Settings, the workspace registry and the run-scoped undo store intentionally
stay at the sessions root in both layouts.

## Compatibility

- Readers always accept both layouts: `two-brothers sessions` (list/show/
  search/export/fork/rewind/undo), the web API (`/api/sessions`, search,
  export, fork, rewind, undo), the TUI session picker and `loadSessionDocs`.
- A directory session wins over a leftover flat file with the same name.
- A **read** never materializes a session directory: an unknown name is a 404
  and leaves the store untouched. Only run/session creation and migration write
  directories.
- Directory sessions keep their public name in the TUI plan/reasoning sidecars
  and in exports; the on-disk file is `session.jsonl`, but the UI never
  surfaces that literal name.
- New sessions follow `.layout.json`. A store with no marker keeps writing the
  flat layout, so an upgrade alone never rewrites existing paths.
- API payloads and run records still expose the same `<name>.jsonl` name; the
  web client needs no change.

## Settings file schema

`sessions/settings.json` is versioned independently of the session layout:
every write carries top-level `"version": 1`. A legacy file without a version
(or with a non-integer/negative one) reads exactly as before and normalizes on
its next save; unknown top-level sections survive a v0/v1 write. A document
written by a newer release (an integer version above the supported `1`) still
reads its known sections — `GET /api/settings` reports
`schema: {version, supported: 1, writable: false}` — but every settings write
is refused (`SettingsSchemaVersionError`, HTTP 409) rather than downgrading the
document. Upgrade back to that release or restore a backup before downgrading.

If the file **exists but cannot be read** (permission, sharing violation,
antivirus lock, I/O error), reads stay fail-soft and return their empty/default
values, but `GET /api/settings` reports
`schema: {version: null, supported: 1, writable: false, readable: false,
reason}`. Every write is refused with `SettingsReadOnlyError` (HTTP 409) and
the bytes are left untouched: a temporarily unreadable document is never
replaced by a partial/default one. A missing file and a syntactically corrupt
JSON document keep their ordinary fail-soft behavior (missing is writable;
corrupt recovers on the next save).

## Migration

```powershell
two-brothers sessions migrate [--sessions-dir <dir>] [--dry-run] [--force] [--json]
```

- **Quiescent.** Migration takes the store's single-writer lock. Stop `serve`
  and the TUI first; while either holds the lock the command refuses. `--force`
  is the documented unsafe override for a known-stale store.
- **Copy first.** Every session is written to a temporary directory under the
  target project, then published with a rename; the flat `.jsonl`, metadata
  sidecar and `runtime/*.events.jsonl` are removed only after the target is in
  place.
- **Workspace grouping.** A metadata `workspace_id` is resolved through
  `workspaces.json`; unlinked sessions go to `_global`.
- **Idempotent.** A target with identical session bytes, metadata and runtime
  events is adopted (missing sidecars are filled in) and the flat source is
  removed. Divergent session bytes or sidecars are a conflict: the source is
  kept and the command exits 1.
- **Marker last.** `.layout.json` is written only when the pass has no
  conflicts or errors, so a failed migration leaves the store in flat mode.
- `--dry-run` prints the same plan without writing anything.
- A missing `--sessions-dir` is an error; the command never invents a store.

Back up the sessions directory before the first real migration; the command
deletes the flat copies after a successful move. There is no automatic
compression or versioned-format migration yet — a session's `session.jsonl`
is the same newline-delimited envelope log a flat `<name>.jsonl` contained.
An **older release cannot read a migrated store** (it only knows flat files);
keep the backup or move the sessions back before downgrading.

## Backup

`sessions backup` takes a quiescent local snapshot of a sessions store. Plain
backups are byte-faithful copies (v1 manifest); `--compress` gzips each stored
file (v2 manifest). There is no remote upload. Pair it with `sessions restore`
for a local round-trip.

```powershell
two-brothers sessions backup --sessions-dir <dir> --out <dir> [--dry-run] [--json] [--force] [--compress]
```

- **Quiescent:** the command takes the store's single-writer lock through the
  existing `SessionLayout` API, the same lock `sessions migrate` and `spill gc`
  use. It refuses with a clear error when a live writer holds the lock.
  `--force` bypasses the lock; this is unsafe while `serve` or the TUI is
  writing.
- **Included:** layout-aware session data for both layouts — flat
  (`<name>.jsonl`, `<stem>.meta.json`, `runtime/<name>.events.jsonl`) and dir
  (`<project>/<stem>/{session.jsonl,meta.json,events.jsonl}` plus
  `.layout.json`) — plus `.layout.json`, `settings.json`, `workspaces.json`, and
  the reserved `undo/`, `spill/`, and `subagents/` areas when present. The
  manifest records what was included and excluded.
- **Excluded / refused:** `.writer.json` is never copied as a live lock. The
  output directory must not be inside the source; that case is refused. Windows
  junctions/symlinks that escape the sessions root are not followed; they are
  skipped and reported in the manifest/diagnostics.
- **Safety:** the source is read-only. Files are copied into a staging
  directory on the same parent as `--out`, fsynced, `backup-manifest.json` is
  written last, and the staging directory is atomically renamed into place. On
  any failure the staging/incomplete output is removed and the source is left
  untouched. A non-empty existing `--out` is refused unless `--force`, and
  `--force` never leaves a partial final tree.
- **Manifest / compression:** plain backups write `format_version: 1` with the
  v1 per-file shape `{path, bytes, sha256}` and copy files byte-for-byte.
  `--compress` writes `format_version: 2`: each stored file is gzipped on disk
  as `<path>.gz` while the manifest `path` keeps the logical uncompressed
  relative path. A v2 entry records `encoding: "gzip"`, `bytes`/`sha256` for the
  uncompressed content, and `stored_bytes`/`stored_sha256` for the compressed
  file on disk. The manifest also includes `created_at`, `source` (absolute
  sessions dir), `layout` (`flat`/`dirs`/unknown), `package_version`,
  `included_roots`, `excluded`, and `totals` (`files`, `bytes`, and
  `stored_bytes` for compressed backups). It is machine-readable by
  `sessions restore`.

`--dry-run` reports what would be copied and a best-effort lock status without
writing. The dry-run lock check uses pid liveness; a real backup applies
`SessionLayout` acquire/reclaim semantics, including malformed-lock grace.
`--json` emits one machine-readable summary object on success (including
`compressed: true` for `--compress` backups, omitted for plain v1 backups, and
the manifest, whose per-file entries include `encoding` for compressed backups)
and a clear error object on refusal. Usage
errors (missing dirs, unknown flags) exit 2 with a one-line message.

Post-copy source identity/containment checks reduce TOCTOU risk, but concurrent
source mutation during a backup is not fully atomic on all platforms. A
detected source change, escape, or symlink/reparse replacement fails the backup
and removes staging/incomplete output.

## Restore

`sessions restore` verifies a backup snapshot and restores it atomically into a
target sessions directory. It accepts v1 plain backups and v2 compressed backups.

```powershell
two-brothers sessions restore --from <backup-dir> --sessions-dir <target-dir> [--dry-run] [--json] [--force]
```

- **Pre-restore diagnostic:** run `two-brothers doctor --sessions-dir <dir>` and check `sessions-integrity` (read-only, warn-only) for torn/corrupt/unreadable session JSONL or interrupted backup/restore staging leftovers before restoring.
- **Verify first:** restore validates `backup-manifest.json` (`format_version`
  `1` or `2`, safe relative file paths with no absolute/`..`/drive/empty
  components, hex sha256, integer bytes). v1 entries have no `encoding`; v2
  entries require `encoding: "gzip"` and `stored_bytes`/`stored_sha256` (unknown
  encodings are refused). Restore verifies every manifest entry's stored file
  exists as a regular file with matching stored size and sha256 before writing
  anything. Any mismatch, missing file, symlink/reparse point, or invalid
  manifest is a bounded refusal that writes nothing.
- **Decompression safety:** for `encoding: "gzip"` entries, restore decompresses
  only after stored verification passes. It refuses if the decompressed bytes
  exceed the manifest `bytes` or the 512 MiB per-file restore cap, or if the
  uncompressed sha256 mismatches. Verified uncompressed bytes are written to
  staging.
- **Manifest safety:** a manifest naming `.writer.json` is refused. Extra files
  in the backup not named in the manifest are ignored and counted; they are not
  restored.
- **Target lock safety:** if the target has existing entries, restore refuses
  unless `--force`. If the target contains `.writer.json`, a live owner is
  refused unconditionally even with `--force`; a stale or malformed lock is
  refused unless `--force`. A live lock is never deleted.
- **Atomic swap with rollback:** verified files are staged in a same-volume
  sibling staging directory. For `--force` over an existing target, the old
  target is moved aside, the staged restore is swapped in, and the old target is
  restored if anything fails. Restore never leaves a partial final tree, and a
  failed forced restore preserves the previous target.
- **Layout round-trip:** restore writes every manifest file as its uncompressed
  logical path, including `.layout.json`, `settings.json`, `workspaces.json`,
  `undo/`, `spill/`, `subagents/`, and unknown top-level entries included by
  backup. Both flat and directory layouts round-trip, including compressed v2
  backups.
- **Output and exit codes:** `--dry-run` verifies and reports the plan without
  writing. `--json` emits one object with at least `{ok, from, to, files, bytes,
  ignored, layout, dry_run, replaced}`. Exit codes: `0` success, `1` refusal/IO,
  `2` usage.


## Trash

Deleting a session through the web API or a future trash-aware caller moves it
into a restorable trash entry instead of unlinking it immediately. The trash
root is `<sessions-dir>/trash/`.

```text
<sessions-dir>/trash/
  <yyyyMMddTHHmmssSSSZ>-<8 lowercase alnum>/
    manifest.json
    <name>.jsonl                         # flat layout
    <stem>.meta.json                     # flat layout, when present
    runtime/<name>.events.jsonl          # flat layout, when present
    session.jsonl                        # directory layout
    meta.json                            # directory layout, when present
    events.jsonl                         # directory layout, when present
```

Each entry directory name is sortable by deletion time and includes a random
8-character lowercase alphanumeric suffix for uniqueness. `manifest.json` records
`{version:1, name, deleted_at, layout:"flat"|"dirs", project?, stem?, files:[...]}`.
`files` lists the moved session files as paths relative to the entry directory.

Moves stay on the same volume and use renames. On a partial failure, already
moved files are rolled back and the live session is left intact. Trash code
refuses symlinks/reparse points and unexpected entry shapes.

Retention is operator-controlled: `sessions trash purge` removes entries older
than the **30-day default retention window**; `--older-than-days <n>` overrides
it (`n` is a positive integer), and the output reports which threshold was
applied. Nothing is deleted automatically — purge is always an explicit
command. `--dry-run` reports what would be removed without deleting. `sessions
trash list` reports the entry count, the retention window and the oldest entry's
age. Restore
(`sessions trash restore <id>` or `POST /api/sessions/trash/{id}/restore`)
moves the files back to their original layout and name; it refuses to overwrite
an existing session. For directory-layout entries, restore requires the manifest
`project` to be `_global` or an existing non-symlink directory directly under
the sessions root. A missing or unknown project directory is refused with a
typed error explaining that the original project directory no longer exists;
recreate the project/workspace and retry restore (the trash entry stays intact).
This prevents tampered manifests from creating arbitrary top-level project
paths.

## Import

`sessions import <file>` validates one exported session (JSON export object with
an `envelopes` array, or raw JSONL) and writes it into the store with dense
`seq` renumbering. The target name follows the server's flattened session-name
rules; an existing target is refused unless `--force`, and `--force` replaces it
atomically (temp + rename). A live writer lock is refused. Writes follow the
store layout (`.layout.json` selects dirs; absent marker means flat). No
metadata/title sidecars are created. See
[`docs/cli-reference.md`](cli-reference.md#sessions-import-file---name-name---sessions-dir-dir---force---dry-run---json).

## Retention

Derived session-store artifacts can grow over time. `sessions gc` prunes only
derived subtrees under the sessions directory:

- `undo/` - workspace undo images
- `spill/` - tool-result spill files
- `runtime/` - runtime-event sidecars (`*.events.jsonl`)
- `subagents/` - helper logs

It never touches session JSONL, `meta.json`, `settings.json`,
`workspaces.json`, `.layout.json`, `.writer.json`, or `trash/`.

```powershell
two-brothers sessions gc --sessions-dir sessions --older-than-days 30
two-brothers sessions gc --sessions-dir sessions --older-than-days 7 --dry-run --json
```

`--older-than-days` is a required positive integer. GC acquires the store writer
lock around scan+delete, refuses a live writer, reports per-category counts and
bytes, and notes partial/unreadable scans honestly. Deletions are fail-soft per
file but counted; the command exits `1` if any deletion failed. `--dry-run`
reports without deleting. Empty directories may be removed only when empty.

## Operational checks

- `two-brothers doctor --sessions-dir <dir>` checks writability, session-store integrity (`sessions-integrity`, a warn-only pre-restore diagnostic), and session-store footprint (`storage`: read-only session count/bytes split by layout and bounded `spill`/`undo`/`subagents`/`runtime` bytes; useful for disk-usage inspection). Use `sessions gc` to prune old derived `undo`/`spill`/`runtime`/`subagents` artifacts.
- `two-brothers sessions repair <name> [--sessions-dir <dir>] [--dry-run] [--json]` repairs exactly one torn trailing JSONL record (the last non-empty line fails to parse and every earlier line parses). It acquires the store writer lock around the read-classify-write window, refuses no good prefix to keep (`no-good-lines`), interior corruption, multiple bad lines, ambiguity, read errors, unknown names, concurrent writes detected by identity recheck (size/mtime/dev/ino), and writer locks it cannot acquire (live holders; stale locks are reclaimed; recent malformed locks may refuse). The repair truncates to the last complete good line, keeps one trailing newline, rewrites atomically in the same directory, and never touches sidecars, metadata, the layout marker, or other sessions. CLI `run`/`chat` bypass the advisory store lock, so exclusion is with lock-honoring writers plus a best-effort identity recheck, not an OS-level CAS.
- `two-brothers sessions --sessions-dir <dir>` lists both layouts.
- `serve`/TUI hold `<sessions-dir>/.writer.json` while running; migration,
  `spill gc`, and `sessions gc` briefly take the same lock and refuse while it
  names a live pid. `run` and `chat` do not take the store lock, so stop them
  before migrating or pruning. A crash leaves a stale lock that the next writer
  reclaims automatically. Operators can inspect the lock with
  `two-brothers sessions lock --sessions-dir <dir>` and remove a provably
  stale lock with `two-brothers sessions unlock --sessions-dir <dir>`
  (identity-checked; live locks are refused; malformed/unknown-shape or
  unknown-liveness locks require `--force`). If a lock-write/fsync failure leaves an empty or partial
  `.writer.json` (for example a full disk), the failed acquisition removes only
  the exact file it created. Reclaim and release compare the inspected file's
  identity (and the per-acquisition `nonce`), so a concurrent writer's fresh
  lock is never removed by mistake; a crash between create and write leaves a
  malformed lock that is reclaimed only after a 5-second grace (a fresh
  malformed lock still refuses, because a concurrent writer may be mid-write).
  `--force` is the explicit unsafe override for migration.
- After migration, `<project>/<stem>/session.jsonl` is the durable transcript;
  `meta.json` carries the title/workspace link and `events.jsonl` the runtime
  evidence (tool calls, approvals, reasoning, plan snapshots).

See also: [`docs/cli-reference.md`](cli-reference.md#sessions) and the
`sessionlayout` module (`packages/harness/src/sessionlayout.ts`). Hermetic
coverage: `tests/sessionlayout.test.ts` (layout, migration, sidecars, fork),
`tests/serverlayout.test.ts` (server create/run/list/fork/delete/restart),
`tests/sessionsmigrate.test.ts` (CLI migrate), and
`tests/sessionbackup.test.ts` (CLI backup snapshot).
