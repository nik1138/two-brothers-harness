/**
 * Default project-local data directory for Two Brothers.
 *
 * All runtime data for a workspace lives under `<cwd>/.two_brothers/` by
 * default so the store is scoped to the project and easy to gitignore. The
 * sessions store keeps its existing layout unchanged one level deeper at
 * `<cwd>/.two_brothers/sessions/`.
 *
 * `dataDir`/`defaultSessionsDir` are pure path helpers (no IO). 
 * `legacySessionsDirNotice` is a fail-soft, non-spammy IO helper for
 * default-resolution callers.
 */
import * as fs from "node:fs";
import * as path from "node:path";

/** Literal project data directory name (dot + underscore, lowercase). */
export const DATA_DIR_NAME = ".two_brothers";

/** Project data root: `<cwd>/.two_brothers`. */
export function dataDir(cwd: string): string {
  return path.join(cwd, DATA_DIR_NAME);
}

/**
 * Default sessions store root: `<cwd>/.two_brothers/sessions`.
 *
 * This is the default when neither `--sessions-dir` nor an explicit
 * `options.sessionsDir` is provided. Explicit values always win.
 */
export function defaultSessionsDir(cwd: string): string {
  return path.join(dataDir(cwd), "sessions");
}

const LEGACY_NOTICE_WARNED = new Set<string>();

/**
 * Return a one-line migration notice when a legacy `<cwd>/sessions` directory
 * exists but `<cwd>/.two_brothers/sessions` does not. Returns `null` when no
 * notice is appropriate. Fail-soft: filesystem errors are treated as no notice.
 * Non-spammy: the same resolved cwd is reported at most once per process.
 */
export function legacySessionsDirNotice(cwd: string): string | null {
  let resolvedCwd: string;
  try {
    resolvedCwd = path.resolve(cwd);
  } catch {
    return null;
  }
  if (LEGACY_NOTICE_WARNED.has(resolvedCwd)) return null;
  const legacy = path.join(resolvedCwd, "sessions");
  const next = defaultSessionsDir(resolvedCwd);
  try {
    if (!fs.existsSync(legacy) || fs.existsSync(next)) return null;
  } catch {
    return null;
  }
  LEGACY_NOTICE_WARNED.add(resolvedCwd);
  return (
    `Found legacy sessions directory at ${legacy}; Two Brothers now defaults to ${next}. ` +
    `Move it once with \`New-Item -ItemType Directory -Force .two_brothers; Move-Item sessions .two_brothers\\sessions\` (PowerShell) or ` +
    `\`mkdir -p .two_brothers && mv sessions .two_brothers/sessions\` (sh), ` +
    `or pass --sessions-dir sessions to keep the legacy location.`
  );
}
