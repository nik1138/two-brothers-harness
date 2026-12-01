/**
 * Shared server-test fixture for the "a run needs a selected workspace" rule.
 *
 * Every hermetic server suite starts a server over a temp sessions directory
 * and posts runs over HTTP. Serve-run admission now refuses a run whose request
 * and session metadata name no workspace (`select a workspace to start`), so
 * these suites register one temp workspace in the server's own registry and the
 * shared `api` helper binds it to run submissions that omit a `workspace_id`.
 * A submission that carries the key (including an explicit `null` or an
 * intentionally unknown id) is never rewritten, so the refusal and
 * linked-session cases stay honest.
 *
 * The temp roots are removed once when the test process exits (the suites'
 * own sessions dirs are still cleaned by each fixture's `close`).
 *
 * Not a test file: the runner only discovers `*.test.ts`.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** base URL -> the workspace id registered for that server. */
const workspaceIds = new Map<string, string>();
const workspaceRoots: string[] = [];

process.once("exit", () => {
  for (const root of workspaceRoots.splice(0)) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // a locked temp root on Windows is harmless; the OS reclaims it
    }
  }
  workspaceIds.clear();
});

/**
 * Register a fresh workspace root through the server's public route (the
 * in-memory registry loads its file at construction, so a direct file write
 * after `createServer` would not be seen) and remember its id for
 * `withRunWorkspace`. Call after `listen()` (the base URL is the key).
 */
export async function attachTestWorkspace(base: string): Promise<string> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-run-workspace-"));
  workspaceRoots.push(root);
  const response = await fetch(`${base}/api/workspaces`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: root, name: "test-workspace" }),
  });
  if (response.status !== 201) {
    throw new Error(`test workspace registration failed: HTTP ${response.status}`);
  }
  const body = (await response.json()) as { id?: unknown };
  const id = String(body.id ?? "");
  if (id === "") throw new Error("test workspace registration returned no id");
  workspaceIds.set(base, id);
  return id;
}

/**
 * Bind the suite's registered workspace to a run submission that names none.
 * Non-run routes and bodies that already carry `workspace_id` are untouched.
 */
export function withRunWorkspace(
  base: string,
  method: string,
  route: string,
  body: unknown,
): unknown {
  if (method !== "POST" || (route !== "/api/runs" && route !== "/api/run")) return body;
  if (body === null || typeof body !== "object" || Array.isArray(body)) return body;
  const record = body as Record<string, unknown>;
  if ("workspace_id" in record) return body;
  const id = workspaceIds.get(base);
  return id === undefined ? body : { ...record, workspace_id: id };
}
