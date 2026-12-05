/**
 * Default discovery roots for the server's skill and slash-command catalogs.
 *
 * Stateless helpers extracted from `server.ts` so the server module keeps its
 * routing/runtime focus.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export function defaultSkillsRoots(sessionsDir: string): string[] {
  const roots: string[] = [];
  const raw = process.env.TWO_BROTHERS_SKILLS_DIR;
  if (raw) {
    for (const part of raw.split(path.delimiter)) {
      const dir = part.trim();
      if (dir) roots.push(dir);
    }
  }
  roots.push(
    path.join(process.cwd(), "skills"),
    path.join(sessionsDir, "skills"),
    path.join(os.homedir(), ".two-brothers", "skills"),
  );
  return roots;
}

/**
 * Default slash-command roots, shared by `GET /api/commands`:
 * `TWO_BROTHERS_COMMANDS_DIR` (OS path-list separated), then
 * `<cwd>/commands`, then `~/.two-brothers/commands` — the same convention as
 * the skill roots. A missing root is not an error.
 */
export function defaultCommandsRoots(): string[] {
  const roots: string[] = [];
  const raw = process.env.TWO_BROTHERS_COMMANDS_DIR;
  if (raw) {
    for (const part of raw.split(path.delimiter)) {
      const dir = part.trim();
      if (dir) roots.push(dir);
    }
  }
  roots.push(
    path.join(process.cwd(), "commands"),
    path.join(os.homedir(), ".two-brothers", "commands"),
  );
  return roots;
}

/**
 * Resolve the default built-web-app directory from this module's location
 * (never cwd). The packaged `<package>/web` copy wins — it is what
 * `scripts/sync-web.mjs` puts in the npm tarball — then the repo layout
 * `<repo>/web/dist` for dev checkouts. Returns `null` when neither has an
 * `index.html`.
 */
export function resolveDefaultWebDist(moduleUrl: string | URL = import.meta.url): string | null {
  const moduleDir = path.dirname(fileURLToPath(moduleUrl));
  const packageDir = path.resolve(moduleDir, "..");
  const candidates = [
    path.join(packageDir, "web"),
    path.resolve(packageDir, "..", "..", "web", "dist"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "index.html"))) return candidate;
  }
  return null;
}

export function readPackageVersion(moduleUrl: string | URL = import.meta.url): string {
  const pkgPath = path.join(path.dirname(fileURLToPath(moduleUrl)), "..", "package.json");
  const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as { version?: unknown };
  return typeof parsed.version === "string" && parsed.version.length > 0 ? parsed.version : "0.0.0";
}
