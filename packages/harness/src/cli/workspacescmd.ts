/**
 * `two-brothers workspaces` command.
 *
 * Extracted as a BE-R5 slice.
 */
import * as path from "node:path";
import type { ParseArgsOptionsConfig } from "node:util";

import { commandUsage, renderCommandHelp } from "../clihelp.ts";
import { plainCliStyle, type CliStyle } from "../clistyle.ts";
import { defaultSessionsDir } from "../datadir.ts";
import { pickDirectory, type PickDirectoryOutcome } from "../fspick.ts";
import { WorkspaceRegistry, type RegisteredWorkspace } from "../workspace.ts";
import {
  HELP_OPTIONS,
  isHelpRequested,
  parseCommandArgs,
  type CliIO,
} from "./args.ts";

const WORKSPACES_OPTIONS = {
  "sessions-dir": { type: "string" as const },
  json: { type: "boolean" as const, default: false },
  name: { type: "string" as const },
  pick: { type: "boolean" as const, default: false },
  "dry-run": { type: "boolean" as const, default: false },
  ...HELP_OPTIONS,
} satisfies ParseArgsOptionsConfig;

function workspacesUsageError(message: string, io: CliIO): number {
  io.error(`[error] ${message}`);
  io.error(`Usage: ${commandUsage("workspaces")}`);
  io.error("Run 'two-brothers workspaces --help'.");
  return 2;
}

/** The registry file the server, TUI and this command share. */
function workspaceRegistry(sessionsDir: string): WorkspaceRegistry {
  return new WorkspaceRegistry(path.join(sessionsDir, "workspaces.json"));
}

/** One registry entry as the machine-readable commands print it. */
function workspaceJsonEntry(ws: RegisteredWorkspace): Record<string, string> {
  return { id: ws.id, name: ws.name, path: ws.path };
}

/** Human `workspaces list` rows: aligned id/name columns, then the path. */
function renderWorkspaceList(workspaces: readonly RegisteredWorkspace[]): string[] {
  if (workspaces.length === 0) {
    return ["no registered workspaces (add one with `two-brothers workspaces add <dir>`)"];
  }
  const idWidth = Math.max(2, ...workspaces.map((ws) => ws.id.length));
  const nameWidth = Math.max(4, ...workspaces.map((ws) => ws.name.length));
  const lines = [`${"id".padEnd(idWidth)}  ${"name".padEnd(nameWidth)}  path`];
  for (const ws of workspaces) {
    lines.push(`${ws.id.padEnd(idWidth)}  ${ws.name.padEnd(nameWidth)}  ${ws.path}`);
  }
  return lines;
}

/** `workspaces list`: registration order, read-only, exit 0. */
function listWorkspacesCommand(sessionsDir: string, jsonMode: boolean, io: CliIO): number {
  const workspaces = workspaceRegistry(sessionsDir).list();
  if (jsonMode) {
    io.log(JSON.stringify({ workspaces: workspaces.map(workspaceJsonEntry) }));
    return 0;
  }
  for (const line of renderWorkspaceList(workspaces)) io.log(line);
  return 0;
}

/**
 * Register one existing directory. A blank `--name` is a real error (the
 * registry would otherwise silently fall back to the directory basename):
 * exit 1 with `[error]`, like a missing directory or a duplicate path.
 */
function registerWorkspaceCommand(
  sessionsDir: string,
  pathname: string,
  name: string | undefined,
  io: CliIO,
  jsonMode: boolean,
): number {
  if (name !== undefined && name.trim() === "") {
    io.error("[error] name must not be empty");
    return 1;
  }
  try {
    const created = workspaceRegistry(sessionsDir).add(pathname, name);
    if (jsonMode) {
      io.log(JSON.stringify(workspaceJsonEntry(created)));
    } else {
      io.log(`registered workspace ${created.name} (${created.id}): ${created.path}`);
    }
    return 0;
  } catch (exc) {
    io.error(`[error] ${exc instanceof Error ? exc.message : String(exc)}`);
    return 1;
  }
}

/**
 * `workspaces add --pick`: run the native OS folder dialog and register the
 * chosen directory. The dialog runner is injectable (the same `deps` seam
 * `fspick.ts` exposes), so a cancelled or failed dialog is testable without a
 * real GUI. A cancelled dialog is a clean no-op (exit 0, `cancelled` line); a
 * failed/unsupported dialog prints its real message and exits 1.
 */
export async function addPickedWorkspace(
  sessionsDir: string,
  name: string | undefined,
  io: CliIO,
  jsonMode: boolean,
  pick: () => Promise<PickDirectoryOutcome> = () => pickDirectory({ initialPath: process.cwd() }),
): Promise<number> {
  if (name !== undefined && name.trim() === "") {
    io.error("[error] name must not be empty");
    return 1;
  }
  let outcome: PickDirectoryOutcome;
  try {
    outcome = await pick();
  } catch (exc) {
    io.error(`[error] ${exc instanceof Error ? exc.message : String(exc)}`);
    return 1;
  }
  if ("cancelled" in outcome) {
    if (jsonMode) io.log(JSON.stringify({ cancelled: true }));
    else io.log("cancelled");
    return 0;
  }
  return registerWorkspaceCommand(sessionsDir, outcome.path, name, io, jsonMode);
}

/** `workspaces remove <id> [--dry-run]`: registry entry only, never files. */
function removeWorkspaceCommand(
  sessionsDir: string,
  args: string[],
  dryRun: boolean,
  jsonMode: boolean,
  io: CliIO,
): number {
  if (args.length === 0) {
    return workspacesUsageError(
      "no workspace id: workspaces remove <id> [--sessions-dir <dir>] [--dry-run] [--json]",
      io,
    );
  }
  if (args.length > 1) {
    return workspacesUsageError(`unexpected argument: ${args.slice(1).join(" ")}`, io);
  }
  const id = args[0].trim();
  const registry = workspaceRegistry(sessionsDir);
  const existing = registry.get(id);
  if (existing === null) {
    io.error(`[error] unknown workspace: ${id}`);
    return 1;
  }
  if (dryRun) {
    if (jsonMode) {
      io.log(JSON.stringify({ dry_run: true, remove: workspaceJsonEntry(existing) }));
    } else {
      io.log(
        `dry run — would remove workspace ${existing.name} (${existing.id}): ${existing.path} ` +
          "(registry entry only; no files are touched)",
      );
    }
    return 0;
  }
  if (!registry.remove(id)) {
    io.error(`[error] unknown workspace: ${id}`);
    return 1;
  }
  if (jsonMode) {
    io.log(JSON.stringify(workspaceJsonEntry(existing)));
  } else {
    io.log(
      `removed workspace ${existing.name} (${existing.id}) — registry entry only; no files were touched`,
    );
  }
  return 0;
}

/** `workspaces rename <id> <name>`: trim/cap through the registry. */
function renameWorkspaceCommand(
  sessionsDir: string,
  args: string[],
  jsonMode: boolean,
  io: CliIO,
): number {
  if (args.length === 0) {
    return workspacesUsageError(
      "no workspace id: workspaces rename <id> <name> [--sessions-dir <dir>] [--json]",
      io,
    );
  }
  if (args.length === 1) {
    return workspacesUsageError(
      "no new name: workspaces rename <id> <name> [--sessions-dir <dir>] [--json]",
      io,
    );
  }
  if (args.length > 2) {
    return workspacesUsageError(`unexpected argument: ${args.slice(2).join(" ")}`, io);
  }
  try {
    const renamed = workspaceRegistry(sessionsDir).rename(args[0], args[1]);
    if (jsonMode) {
      io.log(JSON.stringify(workspaceJsonEntry(renamed)));
    } else {
      io.log(`renamed workspace ${renamed.id} to ${renamed.name}: ${renamed.path}`);
    }
    return 0;
  } catch (exc) {
    io.error(`[error] ${exc instanceof Error ? exc.message : String(exc)}`);
    return 1;
  }
}

/**
 * `two-brothers workspaces <list|add|remove|rename> [flags]`: manage the
 * registry at `<sessions-dir>/workspaces.json` (the same file the server and
 * the TUI read). `remove` only deletes the registry entry — every file in the
 * directory is untouched. A bare `workspaces` behaves as `workspaces list`.
 */
export async function doWorkspaces(
  argv: string[],
  io: CliIO,
  style: CliStyle = plainCliStyle,
): Promise<number> {
  const parsed = parseCommandArgs(argv, WORKSPACES_OPTIONS, "workspaces", io, true);
  if (parsed === null) return 2;
  const { values, positionals } = parsed;
  if (isHelpRequested(values)) {
    io.log(renderCommandHelp("workspaces", style));
    return 0;
  }
  const sessionsDir =
    typeof values["sessions-dir"] === "string" && values["sessions-dir"].trim()
      ? values["sessions-dir"]
      : defaultSessionsDir(process.cwd());
  const jsonMode = values.json === true;
  const pick = values.pick === true;
  const dryRun = values["dry-run"] === true;
  const name = typeof values.name === "string" ? values.name : undefined;
  const subcommand = positionals[0] ?? "list";
  const rest = positionals.slice(1);

  if (subcommand === "list") {
    if (rest.length > 0) return workspacesUsageError(`unexpected argument: ${rest.join(" ")}`, io);
    if (pick) return workspacesUsageError("--pick is only valid with workspaces add", io);
    if (dryRun) return workspacesUsageError("--dry-run is only valid with workspaces remove", io);
    if (name !== undefined) {
      return workspacesUsageError("--name is only valid with workspaces add", io);
    }
    return listWorkspacesCommand(sessionsDir, jsonMode, io);
  }
  if (subcommand === "add") {
    if (dryRun) return workspacesUsageError("--dry-run is only valid with workspaces remove", io);
    if (pick) {
      if (rest.length > 0) {
        return workspacesUsageError(
          "--pick chooses the directory itself; do not also pass a path",
          io,
        );
      }
      return addPickedWorkspace(sessionsDir, name, io, jsonMode);
    }
    if (rest.length === 0) {
      return workspacesUsageError(
        "no path: workspaces add <path> [--name <name>] [--json], or workspaces add --pick",
        io,
      );
    }
    if (rest.length > 1) {
      return workspacesUsageError(`unexpected argument: ${rest.slice(1).join(" ")}`, io);
    }
    return registerWorkspaceCommand(sessionsDir, rest[0], name, io, jsonMode);
  }
  if (subcommand === "remove") {
    if (pick) return workspacesUsageError("--pick is only valid with workspaces add", io);
    if (name !== undefined) {
      return workspacesUsageError(
        "--name is only valid with workspaces add (use workspaces rename)",
        io,
      );
    }
    return removeWorkspaceCommand(sessionsDir, rest, dryRun, jsonMode, io);
  }
  if (subcommand === "rename") {
    if (pick) return workspacesUsageError("--pick is only valid with workspaces add", io);
    if (dryRun) return workspacesUsageError("--dry-run is only valid with workspaces remove", io);
    if (name !== undefined) {
      return workspacesUsageError("--name is only valid with workspaces add", io);
    }
    return renameWorkspaceCommand(sessionsDir, rest, jsonMode, io);
  }
  return workspacesUsageError(
    `unknown subcommand: ${subcommand} (workspaces takes list, add, remove or rename)`,
    io,
  );
}

