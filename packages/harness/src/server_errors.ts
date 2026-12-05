import type { BaseCommand } from "./basecommands.ts";
import { errorDetail, HttpError } from "./server_parse.ts";
import type { SessionForkError } from "./sessionfork.ts";
import { WorkspaceUndoError } from "./workspacehistory.ts";

export function scrubHealthDiagnostic(text: string): string {
  return text
    .replace(/[A-Za-z]:[\\/][^\s"';,]*/g, "<path>")
    .replace(/\\\\[^\s"';,]+/g, "<path>")
    .slice(0, 200);
}

/** HTTP status for a typed fork failure (never a generic 500 for user input). */
export function forkErrorStatus(error: SessionForkError): number {
  switch (error.code) {
    case "source-missing":
      return 404;
    case "invalid-name":
    case "invalid-seq":
      return 400;
    case "name-taken":
      return 409;
    case "source-unreadable":
      return 422;
    default:
      // write-failed: the session directory is not writable, not a request
      // problem, and the fork rollback already removed any partial file.
      return 500;
  }
}

/**
 * Map a workspace-undo store failure onto the routes' honest contract:
 * unknown/invalid records are 404, unusable records (corrupt, oversized,
 * unsupported version, no longer registered workspace) 409, and unexpected
 * store IO 422. A non-store exception is a 422 with a generic detail — the
 * store is a local side artifact, never a request-shape problem.
 */
export function undoHttpError(exc: unknown): HttpError {
  if (exc instanceof HttpError) return exc;
  if (exc instanceof WorkspaceUndoError) {
    switch (exc.code) {
      case "invalid_run_id":
      case "unknown_record":
        return new HttpError(404, "not found");
      case "corrupt_record":
      case "unsupported_version":
      case "oversized_record":
      case "workspace_mismatch":
        return new HttpError(409, exc.message);
      default:
        return new HttpError(422, exc.message);
    }
  }
  return new HttpError(422, `undo store error: ${errorDetail(exc)}`);
}

/**
 * The 400 for submitting a built-in *action* command as a task. Actions are
 * performed by a surface (the web composer, the TUI, the CLI), never expanded
 * into a prompt: this route cannot do anything meaningful with one, so it
 * says what to do instead rather than submitting an empty turn.
 */
export function actionCommandError(command: BaseCommand): HttpError {
  if (command.action === "compact") {
    return new HttpError(
      400,
      "/compact is a built-in action, not a task: compact this session from the " +
        "composer/TUI (POST /api/sessions/{name}/compact) instead.",
    );
  }
  return new HttpError(
    400,
    `/${command.name} is a built-in action, not a task: perform it in the composer/TUI instead.`,
  );
}
