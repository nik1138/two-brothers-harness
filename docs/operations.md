# Operations

Operator checks and recovery workflows for a running or stored Two Brothers installation. This page names the entry points; the linked pages carry the full command and storage details.

## Where to look first

- **Local diagnostics:** run `two-brothers doctor [--sessions-dir <dir>] [--json]`. It runs a fixed local pass, prints `[pass]`, `[warn]`, `[fail]` or `[skip]` per check, exits `0` when no check failed, `1` when a check failed, and `2` on a usage error. Start with the failing check id and the linked fix in [Troubleshooting](troubleshooting.md). See [`doctor`](cli-reference.md#doctor).
- **Serve liveness:** `GET /api/health` returns a JSON object with `ok`, `name`, `version`, `started_at`, `uptime_s`, `runs` (`active`, `queued`) and `writer_lock`. The endpoint stays serving; a degraded field is reported in a bounded `error` string. See [`serve`](cli-reference.md#serve).
- **Serve metrics:** `GET /api/metrics` returns a JSON snapshot of in-memory process metrics and refreshes `runs_active`, `runs_queued`, `runs_awaiting_approval` and `sse_clients` before responding. See [`serve`](cli-reference.md#serve).
- **Serve log:** `serve --log-file <path>` appends one bounded JSON object per line for operator diagnosis (`server_start`, `request`, `run`, `server_stop`, `log_error`). It is off by default and never records headers, credentials, task or prompt text, tool output, approval detail or session payloads. See [Serve structured log](troubleshooting.md#serve-structured-log---log-file) and [`serve`](cli-reference.md#serve).

## Inspect work after the fact

- **Run history:** `two-brothers runs list [--sessions-dir <dir>] [--session <name>] [--status <status>] [--limit <n>] [--json]` reads session runtime sidecars. `two-brothers runs show <run_id> [--sessions-dir <dir>] [--limit <n>] [--json]` prints one run's bounded event timeline. Scanning is bounded by per-file and total byte caps; skipped over-cap files are reported as `limited` with `skipped_files`. Neither subcommand takes the store writer lock. See [`runs`](cli-reference.md#runs).
- **Session contents:** `two-brothers sessions show <name> [--limit <n>] [--json]` prints one session summary and its envelopes. See [`sessions`](cli-reference.md#sessions).
- **Session export:** `two-brothers sessions export <name> [--format markdown|json|html] [--output <path>]` renders one session for reading or archival. See [`sessions export`](cli-reference.md#sessions-export-name---format-markdownjsonhtml---output-path).
- **Web run history:** a session row's `⋯` menu opens a read-only **Run history…** dialog listing the persisted runs of that session and one run's bounded timeline (the same sidecar projection as `runs`, with an honest limited note). It is unavailable on an older backend that lacks the run-history routes.
- **TUI run history:** in the terminal workspace, `/runs` opens the same read-only projection for the current session (arrow keys, Enter for the bounded timeline, `r` refresh, Esc closes); it reports an honest no-session/no-runs/missing-sidecar state and never takes the writer lock. See [Keyboard](keyboard.md).

## Collect a diagnostics bundle

`two-brothers support [--sessions-dir <dir>] [--out <path>] [--json] [--force]` writes a read-only local JSON diagnostics bundle. The bundle includes generated metadata, local doctor checks (no network or endpoint probe), session-storage counts and bytes, a curated settings summary, and `TWO_BROTHERS_*` environment variable names only. It never includes API keys, tokens, secrets, passwords, encrypted blobs, session payloads, task text, prompt text or tool output.

Review the bundle before sharing it. The command does not create the sessions directory, mutate settings or acquire the writer lock. See [`support`](cli-reference.md#support) and [Troubleshooting](troubleshooting.md).

## Session hygiene

- **Pin and filter:** `sessions pin <name>` and `sessions unpin <name>` set session metadata used by session lists. The web sidebar also exposes session pinning and filtering; use the CLI commands for scriptable or offline changes. See [`sessions pin` / `sessions unpin`](cli-reference.md#sessions-pin-name--sessions-unpin-name).
- **Archive:** `sessions archive <name>` and `sessions unarchive <name>` set a metadata flag that the web sidebar hides by default behind **Show archived (N)**; the server list keeps its mtime order and the CLI marks archived rows. Archiving never deletes a session. See [`sessions archive` / `sessions unarchive`](cli-reference.md#sessions-archive-name--sessions-unarchive-name).
- **Backups:** `two-brothers sessions backup --sessions-dir <dir> --out <dir> [--dry-run] [--json] [--force] [--compress]` takes a quiescent local snapshot. `--compress` writes a v2 manifest with gzipped stored files. See [`sessions backup`](cli-reference.md#sessions-backup---sessions-dir-dir---out-dir---dry-run---json---force---compress) and [Backup](session-storage.md#backup).
- **Restore:** `two-brothers sessions restore --from <backup-dir> --sessions-dir <target-dir> [--dry-run] [--json] [--force]` verifies the manifest before writing and restores atomically. A live target writer lock is refused; `--force` is only for a stale lock or a non-empty target. See [`sessions restore`](cli-reference.md#sessions-restore---from-backup-dir---sessions-dir-target-dir---dry-run---json---force) and [Restore](session-storage.md#restore).
- **Import:** `two-brothers sessions import <file> [--name <name>] [--sessions-dir <dir>] [--force] [--dry-run] [--json]` validates and writes one exported session into the store. See [`sessions import`](cli-reference.md#sessions-import-file---name-name---sessions-dir-dir---force---dry-run---json) and [Import](session-storage.md#import).
- **Repair:** `two-brothers sessions repair <name> [--sessions-dir <dir>] [--dry-run] [--json]` repairs one torn trailing JSONL record. It refuses interior corruption, ambiguity, concurrent-write identity changes and writer locks it cannot safely acquire. See [`sessions repair`](cli-reference.md#sessions-repair-name---sessions-dir-dir---dry-run---json) and [Session storage operational checks](session-storage.md#operational-checks).
- **Trash and restore:** deleting a session moves it to `<sessions-dir>/trash/` (server `DELETE` and the web row menu); `sessions trash list`, `sessions trash restore <id>`, and `sessions trash purge --older-than-days <n> [--dry-run]` inspect/restore/purge entries. The web offers an **Undo** notice and a **Recently deleted…** dialog. Restore never overwrites an existing session; mutating commands take the writer lock. See [`sessions trash`](cli-reference.md#sessions-trash-list---sessions-dir-dir---json) and [Session storage](session-storage.md#trash).
- **Retention (`sessions gc`):** `sessions gc --older-than-days <n> [--dry-run] [--json]` prunes only derived artifacts (`undo/`, `spill/`, `runtime/`, `subagents/`), never session files/metadata/settings/lock/trash, and holds the writer lock. See [`sessions gc`](cli-reference.md#sessions-gc---sessions-dir-dir---older-than-days-n---dry-run---json).
- **Writer lock and doctor:** `serve` and the TUI hold the store writer lock; migration, backup, restore, trash mutations and gc use it. `doctor` reports `writer-lock` and `sessions-dir`; do not remove a live lock. See [Session storage operational checks](session-storage.md#operational-checks) and [Troubleshooting](troubleshooting.md#sessions-directory-and-settings).

## Routine checks

Before a long run:

- `two-brothers doctor --sessions-dir <dir>`
- `two-brothers config --sessions-dir <dir>` (confirm resolved roles, roots and limits; API keys are reported only as set or not set)
- `two-brothers sessions backup --sessions-dir <dir> --out <backup-dir> --dry-run`

After an incident:

- `two-brothers doctor --sessions-dir <dir>`
- `two-brothers support --sessions-dir <dir> --out support.json`
- `two-brothers runs list --sessions-dir <dir> --limit 20`
- `two-brothers sessions show <name> --sessions-dir <dir> --limit 20`
- Inspect `GET /api/health` or `GET /api/metrics` if `serve` is running, and review the `--log-file` output when structured logging was enabled.
