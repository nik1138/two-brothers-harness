/**
 * Sensitive-path detection for the confined workspace.
 *
 * Extracted as a small, behavior-preserving slice (BE-R4). Pure path logic
 * with no dependency on the `Workspace` class or its mutation machinery.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";

// Refused everywhere, reads included. Patterns are matched against each path
// component (case-insensitively on case-insensitive filesystems).
export const SENSITIVE_COMPONENTS = new Set([
  ".env",
  ".npmrc",
  ".pypirc",
  ".netrc",
  ".aws",
  ".ssh",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "credentials",
]);
export const SENSITIVE_SUFFIXES = [".pem", ".key", ".p12", ".pfx", ".kdbx"];
export const VCS_DIRS = new Set([".git", ".svn", ".hg"]);
export const SENSITIVE_DIRS = new Set([".git", ".svn", ".hg", "__pycache__", ".two_brothers"]);

/** Split a workspace-relative path into components (POSIX or Windows sep). */
export function pathParts(rel: string): string[] {
  return rel.split(/[\\/]+/).filter((part) => part.length > 0);
}

/**
 * Return the matched sensitive pattern for `rel`, or null if clean. Ports
 * python's is_sensitive_path; VCS internals match only when they are not the
 * final component (a bare `.git` as the whole target is resolvable, like
 * Python).
 */
export function isSensitivePath(rel: string): string | null {
  const parts = pathParts(rel);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const low = part.toLowerCase();
    if (SENSITIVE_COMPONENTS.has(low)) return part;
    if (SENSITIVE_SUFFIXES.some((suffix) => low.endsWith(suffix))) return part;
    if (low.startsWith(".env.")) return part;
    if (SENSITIVE_DIRS.has(low)) {
      // VCS internals (.git/.svn/.hg) allow a bare final component (like Python);
      // other sensitive dirs such as .two_brothers and __pycache__ are refused
      // even as the directory target itself.
      if (VCS_DIRS.has(low) && i === parts.length - 1) {
        continue;
      }
      return part;
    }
  }
  return null;
}

/** Expand a leading `~` the way pathlib's expanduser does. */
export function expandUser(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith(`~${path.sep}`) || p.startsWith("~/")) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

/**
 * Resolve symlinks on the existing prefix of `target` and keep the remaining
 * (possibly not-yet-existing) suffix verbatim — pathlib's resolve(strict=False).
 */
export function realpathNonStrict(target: string): string {
  let anchor = target;
  const rest: string[] = [];
  for (;;) {
    try {
      const resolved = fs.realpathSync(anchor);
      return path.resolve(resolved, ...rest.reverse());
    } catch {
      const parent = path.dirname(anchor);
      if (parent === anchor) return target;
      rest.push(path.basename(anchor));
      anchor = parent;
    }
  }
}

/** `re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")` or "workspace". */
export function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "workspace";
}

export function registryId(name: string): string {
  const hex =
    typeof randomUUID === "function"
      ? randomUUID().replace(/-/g, "").slice(0, 8)
      : Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, "0");
  return `${slugify(name)}-${hex}`;
}

