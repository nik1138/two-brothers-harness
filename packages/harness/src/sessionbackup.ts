/**
 * Quiescent local snapshot of a sessions store.
 *
 * The backup is a byte-faithful copy of the session store's durable files into
 * a staging directory on the same parent as `--out`, with `backup-manifest.json`
 * written last, then atomically renamed into place. The source is never
 * modified. The store's single-writer lock is held for the duration (unless
 * `--force` bypasses it, which is unsafe while a writer is active).
 *
 * Plain backups (default) write manifest `format_version: 1` with the v1 entry
 * shape `{path, bytes, sha256}` and copy files byte-for-byte. Compressed backups
 * (`--compress`) write `format_version: 2`: each stored file is gzipped on disk
 * as `<path>.gz` (the manifest `path` keeps the logical uncompressed relative
 * path) and the manifest records `encoding: "gzip"`, `bytes`/`sha256` for the
 * uncompressed content, plus `stored_bytes`/`stored_sha256` for the compressed
 * file on disk. Restore verifies stored hashes first, then decompresses with a
 * bounded output and verifies the uncompressed hash.
 */
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import * as fs from "node:fs";
import * as path from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createGzip } from "node:zlib";

import {
  SESSION_LAYOUT_FILE,
  SESSION_LOCK_FILE,
  SessionLayout,
  SessionLayoutLockedError,
  type SessionLayoutMode,
} from "./sessionlayout.ts";

/** Manifest schema version for plain (uncompressed) backups. */
export const BACKUP_MANIFEST_VERSION = 1;
/** Manifest schema version for compressed backups (`--compress`). */
export const BACKUP_MANIFEST_VERSION_COMPRESSED = 2;
/** Manifest file name, written last inside the staging directory. */
export const BACKUP_MANIFEST_FILE = "backup-manifest.json";

/** Reserved sessions-root areas included when present (besides sessions/layout files). */
export const BACKUP_RESERVED_ROOT_DIRS = ["undo", "spill", "subagents"] as const;
/** Root files included when present. */
export const BACKUP_RESERVED_ROOT_FILES = ["settings.json", "workspaces.json", SESSION_LAYOUT_FILE] as const;

/** Encoding recorded in a v2 compressed-backup manifest entry. */
export const BACKUP_ENCODING_GZIP = "gzip" as const;
export type BackupEncoding = typeof BACKUP_ENCODING_GZIP;

export interface BackupFileEntry {
  /** Logical posix-style path relative to the backup root (uncompressed). */
  path: string;
  /** Uncompressed file size in bytes. */
  bytes: number;
  /** Lowercase hex sha256 of the uncompressed file bytes. */
  sha256: string;
  /**
   * Present for v2 compressed backups. The stored file on disk is
   * `<path>.gz`; `bytes`/`sha256` describe the uncompressed content.
   */
  encoding?: BackupEncoding;
  /** Compressed/stored file size in bytes (v2 compressed entries only). */
  stored_bytes?: number;
  /** Lowercase hex sha256 of the compressed/stored file bytes (v2 only). */
  stored_sha256?: string;
}

export interface BackupExcludedEntry {
  /** Posix-style path relative to the sessions source root. */
  path: string;
  /** Why the entry was excluded. */
  reason: string;
}

export interface BackupIncludedRoot {
  /** Posix-style path relative to the sessions source root (or "." for root files). */
  path: string;
  /** What kind of store entry this is. */
  kind: "layout" | "settings" | "workspaces" | "reserved" | "session" | "runtime" | "meta" | "other" | "unknown-included";
}

export interface BackupManifest {
  format_version: number;
  /** Present and true only for v2 compressed backups. Omitted from v1 manifests. */
  compressed?: boolean;
  created_at: string;
  source: string;
  layout: SessionLayoutMode | "unknown";
  package_version: string;
  included_roots: BackupIncludedRoot[];
  excluded: BackupExcludedEntry[];
  files: BackupFileEntry[];
  totals: {
    files: number;
    /** Total uncompressed bytes of manifest entries. */
    bytes: number;
    /** Total compressed/stored bytes of manifest entries (v2 only). */
    stored_bytes?: number;
  };
}

export interface BackupResult {
  ok: true;
  dryRun: boolean;
  outDir: string;
  compressed: boolean;
  manifest: BackupManifest;
  /** Human-readable notes (lock bypass, etc.). */
  notes: string[];
}

export interface BackupError {
  ok: false;
  error: string;
  /** "usage" => exit 2, "refusal" => exit 1. */
  kind: "usage" | "refusal";
  /** Populated for lock refusals so the CLI can report the holder. */
  lock?: { owner: string; pid: number } | null;
}

export type BackupOutcome = BackupResult | BackupError;

export interface BackupOptions {
  sessionsDir: string;
  outDir: string;
  dryRun?: boolean;
  force?: boolean;
  /** Gzip each stored file and write a v2 manifest. Default: false (v1 plain). */
  compress?: boolean;
  /** Injectable clock for tests; defaults to Date.now(). */
  now?: () => Date;
  /** Injectable package version for tests. */
  packageVersion?: string;
  /** Test seam: called before atomic rename into place. */
  beforeRenameForTest?: (stagingDir: string, outDir: string) => void;
}

function posixRel(...parts: string[]): string {
  return parts.filter((p) => p.length > 0).join("/").replace(/\\/g, "/");
}

function isPathInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function pathsSame(a: string, b: string): boolean {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

function readPackageVersion(): string {
  try {
    const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json");
    const raw = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as { version?: unknown };
    if (typeof raw.version === "string" && raw.version.length > 0) return raw.version;
  } catch {
    // fall through
  }
  return "unknown";
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  const stream = createReadStream(filePath);
  return await new Promise<string>((resolve, reject) => {
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

interface GzipFileResult {
  bytes: number;
  sha256: string;
  storedBytes: number;
  storedSha256: string;
}

/**
 * Gzip-copy `src` to `dest`, computing uncompressed and compressed hashes/sizes
 * in a single streaming pass. The destination is fsynced before returning.
 */
async function gzipFileToStaging(src: string, dest: string): Promise<GzipFileResult> {
  ensureDir(path.dirname(dest));
  const srcHash = createHash("sha256");
  const storedHash = createHash("sha256");
  let bytes = 0;
  let storedBytes = 0;
  const input = createReadStream(src);
  const gzip = createGzip();
  const output = createWriteStream(dest);

  input.on("data", (chunk: Buffer | string) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buf.length;
    srcHash.update(buf);
  });
  gzip.on("data", (chunk: Buffer | string) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    storedBytes += buf.length;
    storedHash.update(buf);
  });

  await pipeline(input, gzip, output);
  syncFile(dest);
  syncDir(path.dirname(dest));
  return {
    bytes,
    sha256: srcHash.digest("hex"),
    storedBytes,
    storedSha256: storedHash.digest("hex"),
  };
}

/** Gzip `src` to a discard sink, computing uncompressed/compressed hashes/sizes. */
async function gzipFileToDiscard(src: string): Promise<GzipFileResult> {
  const srcHash = createHash("sha256");
  const storedHash = createHash("sha256");
  let bytes = 0;
  let storedBytes = 0;
  const input = createReadStream(src);
  const gzip = createGzip();
  const sink = new Writable({
    write(chunk, _enc, cb) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      storedBytes += buf.length;
      storedHash.update(buf);
      cb();
    },
  });

  input.on("data", (chunk: Buffer | string) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buf.length;
    srcHash.update(buf);
  });

  await pipeline(input, gzip, sink);
  return {
    bytes,
    sha256: srcHash.digest("hex"),
    storedBytes,
    storedSha256: storedHash.digest("hex"),
  };
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function syncFile(filePath: string): void {
  try {
    const fd = fs.openSync(filePath, "r");
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // Best effort: some platforms/filesystems reject fsync on read fds.
  }
}

function syncDir(dirPath: string): void {
  try {
    const fd = fs.openSync(dirPath, "r");
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // Best effort on platforms/filesystems that do not support directory fsync.
  }
}

function copyFileSyncCommitted(src: string, dest: string): void {
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
  syncFile(dest);
  syncDir(path.dirname(dest));
}

function sameIdentity(a: fs.Stats, b: fs.Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

function verifySourceAfterCopy(sourcePath: string, expected: fs.Stats, sourceRoot: string): void {
  const st = lstatSafe(sourcePath);
  if (st === null) {
    throw new Error(`source changed during backup (missing): ${sourcePath}`);
  }
  if (st.isSymbolicLink()) {
    throw new Error(`source changed during backup (symlink/reparse point): ${sourcePath}`);
  }
  if (!st.isFile()) {
    throw new Error(`source changed during backup (not a regular file): ${sourcePath}`);
  }
  if (entryEscapesRoot(sourceRoot, sourcePath, st)) {
    throw new Error(`source escapes sessions root during backup: ${sourcePath}`);
  }
  if (!sameIdentity(expected, st)) {
    throw new Error(`source changed during backup: ${sourcePath}`);
  }
}

function isSymlinkOrJunction(fullPath: string): boolean {
  try {
    const st = fs.lstatSync(fullPath);
    return st.isSymbolicLink();
  } catch {
    return false;
  }
}

function lstatSafe(fullPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(fullPath);
  } catch {
    return null;
  }
}

/**
 * Resolve a path's real location; returns null if it cannot be resolved.
 * For symlinks we resolve the link target to detect escapes.
 */
function realpathSafe(fullPath: string): string | null {
  try {
    return fs.realpathSync(fullPath);
  } catch {
    return null;
  }
}

function entryEscapesRoot(root: string, fullPath: string, st: fs.Stats): boolean {
  // A symlink/junction is unsafe if its resolved target is outside the root.
  if (st.isSymbolicLink()) {
    const target = realpathSafe(fullPath);
    if (target === null) return true;
    return !isPathInside(root, target);
  }
  // For regular files/dirs, also guard against paths that resolve outside root
  // (e.g. through a symlinked ancestor — callers should not descend into those).
  const target = realpathSafe(fullPath);
  if (target === null) return true;
  return !isPathInside(root, target);
}

type WalkEntry = {
  sourcePath: string;
  rel: string;
  st: fs.Stats;
};

function walkFiles(root: string, baseRel: string, out: WalkEntry[], excluded: BackupExcludedEntry[], sourceRoot: string): void {
  const full = path.join(root, baseRel);
  const st = lstatSafe(full);
  if (st === null) return;
  if (st.isSymbolicLink()) {
    const escapes = entryEscapesRoot(sourceRoot, full, st);
    excluded.push({
      path: posixRel(baseRel),
      reason: escapes
        ? "symlink/junction escapes sessions root"
        : "symlink/junction skipped",
    });
    return;
  }
  if (st.isDirectory()) {
    let children: fs.Dirent[];
    try {
      children = fs.readdirSync(full, { withFileTypes: true });
    } catch (exc) {
      excluded.push({
        path: posixRel(baseRel),
        reason: `unreadable directory: ${exc instanceof Error ? exc.message : String(exc)}`,
      });
      return;
    }
    for (const child of children) {
      walkFiles(root, path.join(baseRel, child.name), out, excluded, sourceRoot);
    }
    return;
  }
  if (st.isFile()) {
    // Guard regular files too: a file reached through a weird path that resolves outside.
    if (entryEscapesRoot(sourceRoot, full, st)) {
      excluded.push({ path: posixRel(baseRel), reason: "path escapes sessions root" });
      return;
    }
    out.push({ sourcePath: full, rel: posixRel(baseRel), st });
    return;
  }
  excluded.push({ path: posixRel(baseRel), reason: `unsupported entry type` });
}

function classifyRootEntry(name: string, st: fs.Stats): BackupIncludedRoot["kind"] | "skip-lock" | "unknown" {
  if (name === SESSION_LOCK_FILE) return "skip-lock";
  if (name === SESSION_LAYOUT_FILE) return "layout";
  if (name === "settings.json") return "settings";
  if (name === "workspaces.json") return "workspaces";
  if ((BACKUP_RESERVED_ROOT_DIRS as readonly string[]).includes(name)) return "reserved";
  if (st.isDirectory()) {
    // dir layout project dirs, or other dirs
    return "session";
  }
  if (st.isFile()) {
    if (name.endsWith(".jsonl")) return "session";
    if (name.endsWith(".meta.json")) return "meta";
    return "unknown";
  }
  return "unknown";
}

function collectEntries(sessionsDir: string, outDir: string): {
  files: WalkEntry[];
  excluded: BackupExcludedEntry[];
  includedRoots: BackupIncludedRoot[];
  layout: SessionLayoutMode | "unknown";
} {
  const excluded: BackupExcludedEntry[] = [];
  const files: WalkEntry[] = [];
  const includedRoots: BackupIncludedRoot[] = [];
  const layout = detectLayout(sessionsDir);

  let rootEntries: fs.Dirent[];
  try {
    rootEntries = fs.readdirSync(sessionsDir, { withFileTypes: true });
  } catch (exc) {
    throw Object.assign(
      new Error(`cannot read sessions directory: ${exc instanceof Error ? exc.message : String(exc)}`),
      { backupKind: "refusal" as const },
    );
  }

  const resolvedOut = path.resolve(outDir);
  const resolvedRoot = path.resolve(sessionsDir);

  for (const dirent of rootEntries) {
    const name = dirent.name;
    const full = path.join(sessionsDir, name);
    const rel = name;
    const st = lstatSafe(full);
    if (st === null) {
      excluded.push({ path: posixRel(rel), reason: "unreadable entry" });
      continue;
    }

    // Exclude the output directory if it lives inside the source (refuse case handled earlier,
    // but also guard here if somehow reached). The spec says refuse that case.
    if (pathsSame(full, resolvedOut) || isPathInside(resolvedOut, full) || isPathInside(full, resolvedOut)) {
      // If out is inside source, caller should have refused. If a source entry is inside out,
      // skip it; but out-inside-source is refused upfront.
    }

    if (st.isSymbolicLink()) {
      const escapes = entryEscapesRoot(resolvedRoot, full, st);
      excluded.push({
        path: posixRel(rel),
        reason: escapes ? "symlink/junction escapes sessions root" : "symlink/junction skipped",
      });
      continue;
    }

    const kind = classifyRootEntry(name, st);
    if (kind === "skip-lock") {
      excluded.push({ path: posixRel(rel), reason: "writer lock excluded" });
      continue;
    }

    if (kind === "unknown") {
      // Conservatively include unknown top-level entries so backups do not silently omit store data.
      if (st.isFile()) {
        if (entryEscapesRoot(resolvedRoot, full, st)) {
          excluded.push({ path: posixRel(rel), reason: "path escapes sessions root" });
          continue;
        }
        includedRoots.push({ path: posixRel(rel), kind: "unknown-included" });
        files.push({ sourcePath: full, rel: posixRel(rel), st });
        continue;
      }
      if (st.isDirectory()) {
        includedRoots.push({ path: posixRel(rel), kind: "unknown-included" });
        walkFiles(sessionsDir, rel, files, excluded, resolvedRoot);
        continue;
      }
      excluded.push({ path: posixRel(rel), reason: "unsupported entry type excluded" });
      continue;
    }

    if (st.isFile()) {
      if (entryEscapesRoot(resolvedRoot, full, st)) {
        excluded.push({ path: posixRel(rel), reason: "path escapes sessions root" });
        continue;
      }
      includedRoots.push({ path: posixRel(rel), kind });
      files.push({ sourcePath: full, rel: posixRel(rel), st });
      continue;
    }

    if (st.isDirectory()) {
      // Reserved dirs, runtime, or project dirs (dirs layout) or other session dirs.
      // For layout-aware session handling: in flat layout, runtime/ contains *.events.jsonl;
      // in dirs layout, project dirs contain <stem>/{session.jsonl,meta.json,events.jsonl}.
      // We include the whole dir recursively (skipping symlink escapes) because these are
      // store-owned areas. This is safe and preserves layout.
      includedRoots.push({ path: posixRel(rel), kind });
      walkFiles(sessionsDir, rel, files, excluded, resolvedRoot);
      continue;
    }

    excluded.push({ path: posixRel(rel), reason: "unsupported entry type excluded" });
  }

  // Deduplicate included roots (shouldn't happen) and sort for stable manifest.
  includedRoots.sort((a, b) => a.path.localeCompare(b.path));
  excluded.sort((a, b) => a.path.localeCompare(b.path) || a.reason.localeCompare(b.reason));
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return { files, excluded, includedRoots, layout };
}

function detectLayout(sessionsDir: string): SessionLayoutMode | "unknown" {
  try {
    const layout = new SessionLayout(sessionsDir);
    const mode = layout.mode();
    if (mode === "flat" || mode === "dirs") return mode;
  } catch {
    // fall through
  }
  return "unknown";
}

function removePathSafe(target: string): void {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {
    // best effort cleanup
  }
}

function isDirEmpty(dir: string): boolean {
  try {
    const entries = fs.readdirSync(dir);
    return entries.length === 0;
  } catch {
    return false;
  }
}

function ensureSameParentForStaging(outDir: string): string {
  const parent = path.dirname(path.resolve(outDir));
  fs.mkdirSync(parent, { recursive: true });
  return parent;
}

function makeStagingDir(outDir: string): string {
  const parent = ensureSameParentForStaging(outDir);
  const base = path.basename(path.resolve(outDir));
  const nonce = randomBytes(6).toString("hex");
  return path.join(parent, `.tmp-${base}-backup-${process.pid}-${nonce}`);
}

function moveAside(target: string): string {
  const parent = path.dirname(path.resolve(target));
  const base = path.basename(path.resolve(target));
  const nonce = randomBytes(6).toString("hex");
  const aside = path.join(parent, `.old-${base}-${process.pid}-${nonce}`);
  fs.renameSync(target, aside);
  return aside;
}

function collectManifestFiles(stagingDir: string, files: WalkEntry[]): Promise<BackupFileEntry[]> {
  return Promise.all(
    files.map(async (entry) => {
      const stagedPath = path.join(stagingDir, ...entry.rel.split("/"));
      const st = fs.statSync(stagedPath);
      const sha256 = await sha256File(stagedPath);
      return { path: entry.rel, bytes: st.size, sha256 } satisfies BackupFileEntry;
    }),
  );
}

export async function backupSessionsStore(options: BackupOptions): Promise<BackupOutcome> {
  const sessionsDir = typeof options.sessionsDir === "string" ? options.sessionsDir : "";
  const outDir = typeof options.outDir === "string" ? options.outDir : "";
  const dryRun = options.dryRun === true;
  const force = options.force === true;
  const compress = options.compress === true;
  const now = options.now ?? (() => new Date());
  const pkgVersion = options.packageVersion ?? readPackageVersion();
  const beforeRenameForTest = options.beforeRenameForTest;

  if (!sessionsDir.trim()) {
    return { ok: false, kind: "usage", error: "missing --sessions-dir" };
  }
  if (!outDir.trim()) {
    return { ok: false, kind: "usage", error: "missing --out" };
  }

  const resolvedSource = path.resolve(sessionsDir);
  const resolvedOut = path.resolve(outDir);

  if (!fs.existsSync(resolvedSource)) {
    return { ok: false, kind: "usage", error: `sessions directory not found: ${resolvedSource}` };
  }
  let sourceStat: fs.Stats;
  try {
    sourceStat = fs.lstatSync(resolvedSource);
  } catch (exc) {
    return { ok: false, kind: "usage", error: `cannot stat sessions directory: ${exc instanceof Error ? exc.message : String(exc)}` };
  }
  if (sourceStat.isSymbolicLink()) {
    return { ok: false, kind: "refusal", error: `sessions directory must not be a symlink/junction: ${resolvedSource}` };
  }
  if (!sourceStat.isDirectory()) {
    return { ok: false, kind: "usage", error: `sessions directory is not a directory: ${resolvedSource}` };
  }

  // Refuse output inside source (or same path).
  if (pathsSame(resolvedSource, resolvedOut) || isPathInside(resolvedSource, resolvedOut)) {
    return { ok: false, kind: "refusal", error: `--out must not be inside --sessions-dir: ${resolvedOut}` };
  }
  // Also refuse if source is inside out (would copy output into itself if it existed).
  if (isPathInside(resolvedOut, resolvedSource)) {
    return { ok: false, kind: "refusal", error: `--sessions-dir must not be inside --out: ${resolvedSource}` };
  }

  // Check existing out
  if (fs.existsSync(resolvedOut)) {
    const outSt = fs.lstatSync(resolvedOut);
    if (outSt.isSymbolicLink()) {
      return { ok: false, kind: "refusal", error: `--out must not be a symlink/junction: ${resolvedOut}` };
    }
    if (!outSt.isDirectory()) {
      return { ok: false, kind: "refusal", error: `--out exists and is not a directory: ${resolvedOut}` };
    }
    if (!isDirEmpty(resolvedOut) && !force) {
      return { ok: false, kind: "refusal", error: `--out already exists and is not empty (use --force to replace): ${resolvedOut}` };
    }
  }

  // Acquire lock unless dry-run? Spec says "dry-run reports what would be copied and the lock status without writing".
  // It also says "quiescent snapshot: take the store's single-writer lock..." for the snapshot. For dry-run, we should report lock status - try to observe it.
  // "take the store's single-writer lock through the existing SessionLayout API..." - for real backup yes. For dry-run, "reports ... lock status without writing" - so don't hold it as a write lock? Or check. Better check status without acquiring a persistent lock, or acquire and release quickly? But acquiring is the real check. I'll acquire it if not dry-run; for dry-run, attempt a non-persisting check by trying to acquire and releasing immediately? No, that would be a momentary lock. Easier: for dry-run, just check whether a lock is held (read lock file). But the spec says "lock status without writing" - so don't write.
  // I'll check lock status by trying to detect active writer without creating a lock. SessionLayout has no public "check" method. I'll read the lock file and see if pid is alive. That's a read-only check. For real run, I acquire the lock.

  const layout = new SessionLayout(resolvedSource);
  const notes: string[] = [];

  let release: (() => void) | null = null;
  if (!dryRun) {
    if (!force) {
      try {
        release = layout.acquireWriterLock("sessions backup");
      } catch (exc) {
        if (exc instanceof SessionLayoutLockedError) {
          return {
            ok: false,
            kind: "refusal",
            error: exc.message,
            lock: exc.holder ? { owner: exc.holder.owner, pid: exc.holder.pid } : null,
          };
        }
        return { ok: false, kind: "refusal", error: exc instanceof Error ? exc.message : String(exc) };
      }
    } else {
      notes.push("lock bypassed with --force (unsafe while a writer is active)");
    }
  } else {
    // Dry-run: report lock status without writing.
    const lockPath = path.join(resolvedSource, SESSION_LOCK_FILE);
    if (fs.existsSync(lockPath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(lockPath, "utf-8")) as { owner?: unknown; pid?: unknown };
        const pid = typeof raw.pid === "number" ? raw.pid : NaN;
        const owner = typeof raw.owner === "string" ? raw.owner : "unknown";
        let alive = false;
        if (Number.isInteger(pid) && pid > 0) {
          try { process.kill(pid, 0); alive = true; } catch (e) { alive = (e as NodeJS.ErrnoException).code === "EPERM"; }
        }
        if (alive) {
          notes.push(`lock held by ${owner} (pid ${pid}) - backup would refuse without --force`);
        } else {
          notes.push("stale lock file present (would be reclaimed on a real backup)");
        }
      } catch {
        notes.push("unreadable lock file present");
      }
    } else {
      notes.push("no writer lock detected");
    }
    if (force) notes.push("--force set (would bypass lock and replace non-empty --out)");
  }

  let stagingDir: string | null = null;
  let movedAside: string | null = null;
  try {
    const collected = collectEntries(resolvedSource, resolvedOut);
    const manifestFiles: BackupFileEntry[] = [];
    let totalBytes = 0;
    let totalStoredBytes = 0;

    if (!dryRun) {
      stagingDir = makeStagingDir(resolvedOut);
      fs.mkdirSync(stagingDir, { recursive: true });

      for (const entry of collected.files) {
        if (compress) {
          // Store compressed bytes as `<path>.gz`; the manifest keeps the logical
          // uncompressed path. Streamed so large files do not buffer in memory.
          const dest = path.join(stagingDir, ...entry.rel.split("/")) + ".gz";
          const gz = await gzipFileToStaging(entry.sourcePath, dest);
          verifySourceAfterCopy(entry.sourcePath, entry.st, resolvedSource);
          manifestFiles.push({
            path: entry.rel,
            bytes: gz.bytes,
            sha256: gz.sha256,
            encoding: BACKUP_ENCODING_GZIP,
            stored_bytes: gz.storedBytes,
            stored_sha256: gz.storedSha256,
          });
          totalBytes += gz.bytes;
          totalStoredBytes += gz.storedBytes;
        } else {
          const dest = path.join(stagingDir, ...entry.rel.split("/"));
          copyFileSyncCommitted(entry.sourcePath, dest);
          verifySourceAfterCopy(entry.sourcePath, entry.st, resolvedSource);
        }
      }

      if (!compress) {
        // Compute hashes from staged files (source is read-only; hashing staged is fine).
        const hashed = await collectManifestFiles(stagingDir, collected.files);
        for (const f of hashed) {
          manifestFiles.push(f);
          totalBytes += f.bytes;
        }
      }
    } else {
      // Dry-run: report what would be copied. No files are written.
      for (const entry of collected.files) {
        if (compress) {
          const gz = await gzipFileToDiscard(entry.sourcePath);
          manifestFiles.push({
            path: entry.rel,
            bytes: gz.bytes,
            sha256: gz.sha256,
            encoding: BACKUP_ENCODING_GZIP,
            stored_bytes: gz.storedBytes,
            stored_sha256: gz.storedSha256,
          });
          totalBytes += gz.bytes;
          totalStoredBytes += gz.storedBytes;
        } else {
          const sha256 = await sha256File(entry.sourcePath);
          manifestFiles.push({ path: entry.rel, bytes: entry.st.size, sha256 });
          totalBytes += entry.st.size;
        }
      }
    }

    manifestFiles.sort((a, b) => a.path.localeCompare(b.path));
    const manifest: BackupManifest = compress
      ? {
          format_version: BACKUP_MANIFEST_VERSION_COMPRESSED,
          compressed: true,
          created_at: now().toISOString(),
          source: resolvedSource,
          layout: collected.layout,
          package_version: pkgVersion,
          included_roots: collected.includedRoots,
          excluded: collected.excluded,
          files: manifestFiles,
          totals: { files: manifestFiles.length, bytes: totalBytes, stored_bytes: totalStoredBytes },
        }
      : {
          format_version: BACKUP_MANIFEST_VERSION,
          created_at: now().toISOString(),
          source: resolvedSource,
          layout: collected.layout,
          package_version: pkgVersion,
          included_roots: collected.includedRoots,
          excluded: collected.excluded,
          files: manifestFiles,
          totals: { files: manifestFiles.length, bytes: totalBytes },
        };

    if (!dryRun && stagingDir !== null) {
      // Write manifest last.
      const manifestPath = path.join(stagingDir, BACKUP_MANIFEST_FILE);
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf-8");
      syncFile(manifestPath);
      syncDir(stagingDir);

      // Atomic rename into place. Handle existing out with --force.
      if (fs.existsSync(resolvedOut)) {
        // We already validated it's a dir and (empty or force). Move aside for safety.
        movedAside = moveAside(resolvedOut);
      }
      if (beforeRenameForTest) beforeRenameForTest(stagingDir, resolvedOut);
      try {
        fs.renameSync(stagingDir, resolvedOut);
      } catch (exc) {
        // Try to restore aside
        if (movedAside !== null) {
          if (fs.existsSync(resolvedOut)) {
            // Cannot restore without overwriting the blocking path; preserve the aside.
          } else {
            try {
              fs.renameSync(movedAside, resolvedOut);
              movedAside = null;
            } catch {
              // restore failed, preserve movedAside
            }
          }
        }
        if (movedAside !== null) {
          const msg =
            `backup failed after moving aside previous output; previous backup preserved at: ${movedAside}` +
            (exc instanceof Error ? ` (rename error: ${exc.message})` : "");
          throw new Error(msg);
        }
        throw exc;
      }
      stagingDir = null; // renamed successfully
      if (movedAside !== null) {
        removePathSafe(movedAside);
        movedAside = null;
      }
      syncDir(path.dirname(resolvedOut));
    }

    return { ok: true, dryRun, outDir: resolvedOut, compressed: compress, manifest, notes };
  } catch (exc) {
    if (stagingDir !== null) removePathSafe(stagingDir);
    if (movedAside !== null) {
      if (!fs.existsSync(resolvedOut)) {
        try {
          fs.renameSync(movedAside, resolvedOut);
          movedAside = null;
        } catch {
          // preserve movedAside
        }
      }
      if (movedAside !== null) {
        const msg =
          `backup failed; previous backup preserved at: ${movedAside}` +
          (exc instanceof Error ? ` (${exc.message})` : "");
        return { ok: false, kind: "refusal", error: msg };
      }
    }
    const msg = exc instanceof Error ? exc.message : String(exc);
    const kind = (exc as { backupKind?: string }).backupKind === "usage" ? "usage" : "refusal";
    return { ok: false, kind, error: msg };
  } finally {
    if (release !== null) {
      try { release(); } catch { /* best effort */ }
    }
  }
}
