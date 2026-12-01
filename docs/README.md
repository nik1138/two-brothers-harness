# Documentation

One flat set of documents, grouped by what you are trying to do.

## Start here

- [Quickstart](quickstart.md) — install, first offline run, a real model, sessions, the web workspace.
- [CLI reference](cli-reference.md) — every command, flag, environment variable, and endpoint.
- [Operations](operations.md) — where to look first, run and session inspection, diagnostics bundles, and session hygiene.
- [Session storage](session-storage.md) — flat vs project/session directories, migration and compatibility.
- [Keyboard and shortcuts](keyboard.md) — CLI help paths, the web palette and composer keys, and the full TUI keymap.
- [Troubleshooting](troubleshooting.md) — symptom-first fixes keyed to the `doctor` checks and exit codes.

## Extend

- [Plugins](plugins.md) — ES-module plugins: tools, scopes, hooks, MCP servers, per-plugin options.
- [Tool-output spill](spill.md) — oversized tool results: bounded preview, `spill_read`, storage and retention.
- [Testing](testing.md) — the gates, suites, and end-to-end layers in each tree.

## Project

- [Distribution readiness](distribution-readiness.md) — the asymmetric-model thesis, proposed benchmark gate, current status, and priorities before wider distribution.
- [Backlog](backlog.md) — deferred work, shipped items, and design requirements.
- [Design review](design-review.md) — the v0.1 critique and what changed since.
- [Attribution](attribution.md) — the vendored MIT references and the code and ideas adopted from them.
- [Release runbook](release.md) — npm org setup, Trusted Publisher linkage, publishing, and promotion.

## History

Records kept for context; they describe past states, not current instructions.

- [TS rewrite plan](history/ts-rewrite-plan.md) — the Python → TypeScript port and its dependency ledger.
- [CLI audit](history/cli-audit.md) — the Python-era CLI audit (F1–F9) and the fixes it drove.
- [Web UI audit](history/web-ui-audit.md) — the web workspace audit and implementation plan.
- [Verification log](history/handoff.md) — historical gate results, evidence, and environment quirks.

## Contracts

- [Protocol](../PROTOCOL.md) — the message contract.
- [Design](../DESIGN.md) — why this is cooperation, not subagents.
- [JSON Schema](../shared/protocol.schema.json) — the machine-readable envelope schema.