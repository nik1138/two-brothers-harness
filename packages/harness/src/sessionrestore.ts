/**
 * Restore a `sessions backup` snapshot into a target sessions directory.
 *
 * The restore is verification-first: the manifest is validated, every named
 * entry is verified to exist in the backup as a regular file with matching size
 * and sha256, and no bytes are written to the target until verification passes.
 * Restore is atomic: verified files are staged in a same-volume sibling
 * directory, then swapped into place; a forced replace moves the existing target
 * aside and restores it if the swap or finalize fails.
 */
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import * as fs from "node:fs";
import * as path from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";

import {
  BACKUP_ENCODING_GZIP,
  BACKUP_MANIFEST_FILE,
  BACKUP_MANIFEST_VERSION,
  BACKUP_MANIFEST_VERSION_COMPRESSED,
  type BackupFileEntry,
  type BackupManifest,
} from "./sessionbackup.ts";
import {
  SESSION_LOCK_FILE,
  SessionLayoutLockedError,
  type SessionLayoutMode,
} from "./sessionlayout.ts";

export interface RestoreResult {
  ok: true;
  dryRun: boolean;
  from: string;
  to: string;
  files: number;
  bytes: number;
  ignored: number;
  layout: SessionLayoutMode | "unknown";
  replaced: boolean;
  /** Human-readable notes. */
  notes: string[];
  /** Bounded verification/plan issues reported as non-fatal notes in the result. */
  warnings: string[];
}

export interface RestoreError {
  ok: false;
  error: string;
  /** "usage" => exit 2, "refusal" => exit 1. */
  kind: "usage" | "refusal";
  /** Bounded details for verification failures. */
  issues?: string[];
  lock?: { owner: string; pid: number } | null;
}

export type RestoreOutcome = RestoreResult | RestoreError;

export interface RestoreOptions {
  fromDir: string;
  sessionsDir: string;
  dryRun?: boolean;
  force?: boolean;
  /**
   * Injectable liveness check for a writer lock holder. Defaults to
   * `process.kill(pid, 0)` semantics where EPERM counts as alive.
   */
  isPidAlive?: (pid: number) => boolean;
  /** Test seam: called before swapping staged restore into place. */
  beforeSwapForTest?: (stagingDir: string, targetDir: string) => void;
}

const MAX_ISSUES = 20;
/**
 * Hard per-file decompression cap. Restore refuses if the uncompressed output
 * would exceed the manifest's declared `bytes` or this cap, whichever is
 * smaller in effect for oversized declarations. The cap protects against a
 * tampered manifest declaring a huge uncompressed size.
 */
export const MAX_RESTORE_DECOMPRESSED_BYTES = 512 * 1024 * 1024;

/** On-disk relative path for a manifest entry's stored bytes. */
function storedRelPath(file: BackupFileEntry): string {
  return file.encoding === BACKUP_ENCODING_GZIP ? `${file.path}.gz` : file.path;
}

function posixRel(value: string): string {
  return value.replace(/\\/g, "/");
}

function isPathInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function pathsSame(a: string, b: string): boolean {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === "win32"
    ? ra.toLowerCase() === rb.toLowerCase()
    : ra === rb;
}

function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (exc) {
    return (exc as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isHexSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
}

function isSafeManifestRelPath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > 512) return false;
  if (value.includes("\0")) return false;
  if (value.startsWith("/") || value.startsWith("\\")) return false;
  // Windows drive/UNC forms are absolute in effect.
  if (/^[A-Za-z]:/.test(value)) return false;
  if (value.startsWith("//") || value.startsWith("\\\\")) return false;
  const normalized = posixRel(value);
  if (normalized.length === 0) return false;
  if (normalized.startsWith("/")) return false;
  const parts = normalized.split("/");
  if (parts.some((p) => p.length === 0 || p === "." || p === "..")) return false;
  // Disallow colon anywhere to avoid drive-ish/alternate data stream surprises.
  if (parts.some((p) => p.includes(":"))) return false;
  // Disallow backslashes in normalized form (already replaced) - defensive.
  if (value.includes("\\")) return false;
  return true;
}

function lstatSafe(fullPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(fullPath);
  } catch {
    return null;
  }
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  const stream = fs.createReadStream(filePath);
  return await new Promise<string>((resolve, reject) => {
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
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
    // Best effort.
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
    // Best effort.
  }
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function copyFileSyncCommitted(src: string, dest: string): void {
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
  syncFile(dest);
  syncDir(path.dirname(dest));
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
    return fs.readdirSync(dir).length === 0;
  } catch {
    return false;
  }
}

function makeStagingDir(targetDir: string): string {
  const parent = path.dirname(path.resolve(targetDir));
  fs.mkdirSync(parent, { recursive: true });
  const base = path.basename(path.resolve(targetDir));
  const nonce = randomBytes(6).toString("hex");
  return path.join(parent, `.tmp-${base}-restore-${process.pid}-${nonce}`);
}

function makeAsideDir(targetDir: string): string {
  const parent = path.dirname(path.resolve(targetDir));
  const base = path.basename(path.resolve(targetDir));
  const nonce = randomBytes(6).toString("hex");
  return path.join(parent, `.old-${base}-restore-${process.pid}-${nonce}`);
}

function pushIssue(issues: string[], message: string): void {
  if (issues.length < MAX_ISSUES) issues.push(message);
  else if (issues.length === MAX_ISSUES) issues.push("... additional issues omitted");
}

type LockState =
  | { state: "none" }
  | { state: "stale"; owner: string; pid: number; reason: string }
  | { state: "live"; owner: string; pid: number }
  | { state: "malformed"; reason: string };

function readTargetLockState(
  targetDir: string,
  isPidAlive: (pid: number) => boolean,
): LockState {
  const lockPath = path.join(targetDir, SESSION_LOCK_FILE);
  const st = lstatSafe(lockPath);
  if (st === null) return { state: "none" };
  if (st.isSymbolicLink()) {
    return { state: "malformed", reason: "lock file is a symlink/reparse point" };
  }
  if (!st.isFile()) {
    return { state: "malformed", reason: "lock file is not a regular file" };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(lockPath, "utf-8"));
  } catch (exc) {
    return {
      state: "malformed",
      reason: `unreadable/invalid lock file: ${exc instanceof Error ? exc.message : String(exc)}`,
    };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { state: "malformed", reason: "lock file has invalid shape" };
  }
  const rec = raw as Record<string, unknown>;
  const owner = typeof rec.owner === "string" && rec.owner.trim() ? rec.owner.trim() : "unknown";
  const pid = typeof rec.pid === "number" ? rec.pid : NaN;
  if (!Number.isInteger(pid) || pid <= 0) {
    return { state: "malformed", reason: "lock file has invalid pid" };
  }
  const createdOk = typeof rec.created === "string" && rec.created.length > 0;
  if (!createdOk) {
    return { state: "malformed", reason: "lock file missing created timestamp" };
  }
  if (isPidAlive(pid)) return { state: "live", owner, pid };
  return { state: "stale", owner, pid, reason: "lock owner pid is not alive" };
}

function validateManifest(raw: unknown): { manifest: BackupManifest } | { error: string; issues: string[] } {
  const issues: string[] = [];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "backup manifest is not an object", issues };
  }
  const rec = raw as Record<string, unknown>;
  const formatVersion = rec.format_version;
  if (formatVersion !== BACKUP_MANIFEST_VERSION && formatVersion !== BACKUP_MANIFEST_VERSION_COMPRESSED) {
    pushIssue(
      issues,
      `format_version must be ${BACKUP_MANIFEST_VERSION} or ${BACKUP_MANIFEST_VERSION_COMPRESSED}`,
    );
  }
  const layoutRaw = rec.layout;
  const layoutOk =
    layoutRaw === "flat" || layoutRaw === "dirs" || layoutRaw === "unknown";
  if (!layoutOk) pushIssue(issues, "layout must be flat, dirs, or unknown");

  const filesRaw = rec.files;
  if (!Array.isArray(filesRaw)) {
    pushIssue(issues, "files must be an array");
  }

  if (issues.length > 0) return { error: "invalid backup manifest", issues };

  const compressed = formatVersion === BACKUP_MANIFEST_VERSION_COMPRESSED;
  const files = filesRaw as unknown[];
  const seen = new Set<string>();
  const normalizedFiles: BackupManifest["files"] = [];
  for (let i = 0; i < files.length; i++) {
    const entry = files[i];
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      pushIssue(issues, `files[${i}] is not an object`);
      continue;
    }
    const er = entry as Record<string, unknown>;
    const rel = er.path;
    if (!isSafeManifestRelPath(rel)) {
      pushIssue(issues, `files[${i}].path is invalid`);
      continue;
    }
    const relPosix = posixRel(rel);
    if (seen.has(relPosix.toLowerCase())) {
      pushIssue(issues, `duplicate manifest path: ${relPosix}`);
      continue;
    }
    seen.add(relPosix.toLowerCase());
    if (relPosix.toLowerCase() === SESSION_LOCK_FILE.toLowerCase()) {
      pushIssue(issues, `manifest must not include ${SESSION_LOCK_FILE}`);
      continue;
    }
    const bytes = er.bytes;
    if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes < 0) {
      pushIssue(issues, `files[${i}].bytes must be a non-negative integer`);
      continue;
    }
    const sha256 = er.sha256;
    if (!isHexSha256(sha256)) {
      pushIssue(issues, `files[${i}].sha256 must be lowercase/hex sha256`);
      continue;
    }

    const encoding = er.encoding;
    const storedBytes = er.stored_bytes;
    const storedSha256 = er.stored_sha256;
    if (compressed) {
      if (encoding !== BACKUP_ENCODING_GZIP) {
        pushIssue(issues, `files[${i}].encoding must be "${BACKUP_ENCODING_GZIP}" for v${BACKUP_MANIFEST_VERSION_COMPRESSED}`);
        continue;
      }
      if (typeof storedBytes !== "number" || !Number.isInteger(storedBytes) || storedBytes < 0) {
        pushIssue(issues, `files[${i}].stored_bytes must be a non-negative integer`);
        continue;
      }
      if (!isHexSha256(storedSha256)) {
        pushIssue(issues, `files[${i}].stored_sha256 must be lowercase/hex sha256`);
        continue;
      }
      normalizedFiles.push({
        path: relPosix,
        bytes,
        sha256: sha256.toLowerCase(),
        encoding: BACKUP_ENCODING_GZIP,
        stored_bytes: storedBytes,
        stored_sha256: storedSha256.toLowerCase(),
      });
    } else {
      if (encoding !== undefined) {
        pushIssue(issues, `files[${i}].encoding is not allowed in v${BACKUP_MANIFEST_VERSION} manifests`);
        continue;
      }
      normalizedFiles.push({ path: relPosix, bytes, sha256: sha256.toLowerCase() });
    }
  }

  if (issues.length > 0) return { error: "invalid backup manifest", issues };

  normalizedFiles.sort((a, b) => a.path.localeCompare(b.path));
  const totalBytes = normalizedFiles.reduce((n, f) => n + f.bytes, 0);
  const manifest: BackupManifest = {
    format_version: compressed ? BACKUP_MANIFEST_VERSION_COMPRESSED : BACKUP_MANIFEST_VERSION,
    ...(compressed ? { compressed: true as const } : {}),
    created_at: typeof rec.created_at === "string" ? rec.created_at : "",
    source: typeof rec.source === "string" ? rec.source : "",
    layout: layoutRaw as SessionLayoutMode | "unknown",
    package_version: typeof rec.package_version === "string" ? rec.package_version : "unknown",
    included_roots: Array.isArray(rec.included_roots) ? (rec.included_roots as BackupManifest["included_roots"]) : [],
    excluded: Array.isArray(rec.excluded) ? (rec.excluded as BackupManifest["excluded"]) : [],
    files: normalizedFiles,
    totals: compressed
      ? {
          files: normalizedFiles.length,
          bytes: totalBytes,
          stored_bytes: normalizedFiles.reduce((n, f) => n + (f.stored_bytes ?? 0), 0),
        }
      : { files: normalizedFiles.length, bytes: totalBytes },
  };
  return { manifest };
}

function collectBackupDiskFiles(fromDir: string): string[] {
  const out: string[] = [];
  const stack: string[] = [fromDir];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      const rel = posixRel(path.relative(fromDir, full));
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        out.push(rel);
      } else {
        out.push(rel);
      }
    }
  }
  out.sort();
  return out;
}

type VerifiedBackupFile =
  | { ok: true; realPath: string }
  | { ok: false; issue: string };

function resolveVerifiedBackupFile(fromDir: string, fromReal: string, relPosix: string): VerifiedBackupFile {
  const parts = relPosix.split("/");
  let current = path.resolve(fromDir);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    current = path.join(current, part);
    const st = lstatSafe(current);
    if (st === null) {
      return { ok: false, issue: `missing file: ${relPosix}` };
    }
    if (st.isSymbolicLink()) {
      return { ok: false, issue: `refusing symlink/reparse point: ${relPosix}` };
    }
    const last = i === parts.length - 1;
    if (last) {
      if (!st.isFile()) {
        return { ok: false, issue: `not a regular file: ${relPosix}` };
      }
    } else if (!st.isDirectory()) {
      return { ok: false, issue: `not a directory in path: ${relPosix}` };
    }
  }

  let realPath: string;
  try {
    realPath = fs.realpathSync(current);
  } catch (exc) {
    return {
      ok: false,
      issue: `cannot resolve real path for ${relPosix}: ${exc instanceof Error ? exc.message : String(exc)}`,
    };
  }
  if (!isPathInside(fromReal, realPath)) {
    return { ok: false, issue: `manifest path escapes backup root via real path: ${relPosix}` };
  }
  return { ok: true, realPath };
}

async function verifyManifestFiles(
  fromDir: string,
  manifest: BackupManifest,
): Promise<{ ok: true; ignored: number; warnings: string[] } | { ok: false; issues: string[] }> {
  const issues: string[] = [];
  const warnings: string[] = [];
  const fromResolved = path.resolve(fromDir);
  let fromReal: string;
  try {
    fromReal = fs.realpathSync(fromResolved);
  } catch (exc) {
    return {
      ok: false,
      issues: [
        `cannot resolve backup root real path: ${exc instanceof Error ? exc.message : String(exc)}`,
      ],
    };
  }

  for (const file of manifest.files) {
    if (issues.length > MAX_ISSUES) break;
    if (file.encoding === BACKUP_ENCODING_GZIP && file.bytes > MAX_RESTORE_DECOMPRESSED_BYTES) {
      pushIssue(
        issues,
        `declared uncompressed size exceeds restore cap: ${file.path} (${file.bytes} > ${MAX_RESTORE_DECOMPRESSED_BYTES})`,
      );
      continue;
    }

    const storedRel = storedRelPath(file);
    const full = path.resolve(fromDir, ...storedRel.split("/"));
    if (!isPathInside(fromResolved, full)) {
      pushIssue(issues, `manifest path escapes backup root: ${storedRel}`);
      continue;
    }

    const verified = resolveVerifiedBackupFile(fromResolved, fromReal, storedRel);
    if (!verified.ok) {
      pushIssue(issues, verified.issue);
      continue;
    }

    const st = lstatSafe(verified.realPath);
    if (st === null) {
      pushIssue(issues, `missing file: ${storedRel}`);
      continue;
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      pushIssue(issues, `not a regular file: ${storedRel}`);
      continue;
    }

    const expectedBytes = file.encoding === BACKUP_ENCODING_GZIP ? (file.stored_bytes ?? -1) : file.bytes;
    const expectedSha = file.encoding === BACKUP_ENCODING_GZIP ? (file.stored_sha256 ?? "") : file.sha256;
    if (st.size !== expectedBytes) {
      pushIssue(
        issues,
        `size mismatch: ${storedRel} (manifest ${expectedBytes}, actual ${st.size})`,
      );
      continue;
    }
    let hash: string;
    try {
      hash = await sha256File(verified.realPath);
    } catch (exc) {
      pushIssue(issues, `cannot hash ${storedRel}: ${exc instanceof Error ? exc.message : String(exc)}`);
      continue;
    }
    if (hash.toLowerCase() !== expectedSha.toLowerCase()) {
      pushIssue(issues, `sha256 mismatch: ${storedRel}`);
    }
  }

  if (issues.length > 0) return { ok: false, issues };

  const manifestSet = new Set<string>();
  for (const f of manifest.files) manifestSet.add(storedRelPath(f).toLowerCase());
  manifestSet.add(BACKUP_MANIFEST_FILE.toLowerCase());
  const diskFiles = collectBackupDiskFiles(fromResolved);
  let ignored = 0;
  for (const rel of diskFiles) {
    const lower = rel.toLowerCase();
    if (manifestSet.has(lower)) continue;
    ignored += 1;
  }
  return { ok: true, ignored, warnings };
}

function targetHasEntries(targetDir: string): boolean {
  const st = lstatSafe(targetDir);
  if (st === null) return false;
  if (!st.isDirectory()) return true;
  try {
    return fs.readdirSync(targetDir).length > 0;
  } catch {
    return true;
  }
}

async function decompressGzipToStaging(
  storedRealPath: string,
  destPath: string,
  expectedBytes: number,
  expectedSha256: string,
): Promise<void> {
  ensureDir(path.dirname(destPath));
  const outHash = createHash("sha256");
  let outBytes = 0;
  let boundError: Error | null = null;
  const gunzip = createGunzip();
  const input = createReadStream(storedRealPath);
  const output = createWriteStream(destPath);

  gunzip.on("data", (chunk: Buffer | string) => {
    if (boundError) return;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    outBytes += buf.length;
    if (outBytes > expectedBytes || outBytes > MAX_RESTORE_DECOMPRESSED_BYTES) {
      boundError =
        outBytes > expectedBytes
          ? new Error(`decompressed size exceeds manifest bytes (expected ${expectedBytes})`)
          : new Error(
              `decompressed size exceeds restore cap (${MAX_RESTORE_DECOMPRESSED_BYTES} bytes)`,
            );
      // Abort the pipeline; pipeline() will reject.
      gunzip.destroy(boundError);
      input.destroy(boundError);
      return;
    }
    outHash.update(buf);
  });

  try {
    await pipeline(input, gunzip, output);
  } catch (exc) {
    try {
      fs.rmSync(destPath, { force: true });
    } catch {
      // ignore
    }
    throw boundError ?? exc;
  } finally {
    try {
      output.destroy();
    } catch {
      // ignore
    }
  }

  syncFile(destPath);
  syncDir(path.dirname(destPath));

  if (outBytes !== expectedBytes) {
    try {
      fs.rmSync(destPath, { force: true });
    } catch {
      // ignore
    }
    throw new Error(`decompressed size mismatch (expected ${expectedBytes}, got ${outBytes})`);
  }
  const gotHash = outHash.digest("hex");
  if (gotHash.toLowerCase() !== expectedSha256.toLowerCase()) {
    try {
      fs.rmSync(destPath, { force: true });
    } catch {
      // ignore
    }
    throw new Error("decompressed sha256 mismatch");
  }
}

async function copyVerifiedToStaging(fromDir: string, stagingDir: string, manifest: BackupManifest): Promise<void> {
  const fromResolved = path.resolve(fromDir);
  const fromReal = fs.realpathSync(fromResolved);
  for (const file of manifest.files) {
    const storedRel = storedRelPath(file);
    const verified = resolveVerifiedBackupFile(fromResolved, fromReal, storedRel);
    if (!verified.ok) {
      throw new Error(`restore verification failed during copy: ${verified.issue}`);
    }
    const dest = path.join(stagingDir, ...file.path.split("/"));
    if (file.encoding === BACKUP_ENCODING_GZIP) {
      await decompressGzipToStaging(verified.realPath, dest, file.bytes, file.sha256);
    } else {
      copyFileSyncCommitted(verified.realPath, dest);
    }
  }
}

export async function restoreSessionsStore(options: RestoreOptions): Promise<RestoreOutcome> {
  const fromDir = typeof options.fromDir === "string" ? options.fromDir : "";
  const sessionsDir = typeof options.sessionsDir === "string" ? options.sessionsDir : "";
  const dryRun = options.dryRun === true;
  const force = options.force === true;
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
  const beforeSwapForTest = options.beforeSwapForTest;

  if (!fromDir.trim()) return { ok: false, kind: "usage", error: "missing --from" };
  if (!sessionsDir.trim()) return { ok: false, kind: "usage", error: "missing --sessions-dir" };

  const resolvedFrom = path.resolve(fromDir);
  const resolvedTo = path.resolve(sessionsDir);

  const fromStat = lstatSafe(resolvedFrom);
  if (fromStat === null) {
    return { ok: false, kind: "usage", error: `backup directory not found: ${resolvedFrom}` };
  }
  if (fromStat.isSymbolicLink()) {
    return { ok: false, kind: "refusal", error: `backup directory must not be a symlink/junction: ${resolvedFrom}` };
  }
  if (!fromStat.isDirectory()) {
    return { ok: false, kind: "usage", error: `backup path is not a directory: ${resolvedFrom}` };
  }

  if (pathsSame(resolvedFrom, resolvedTo) || isPathInside(resolvedFrom, resolvedTo) || isPathInside(resolvedTo, resolvedFrom)) {
    return { ok: false, kind: "refusal", error: "backup directory and target sessions directory must not overlap" };
  }

  const manifestPath = path.join(resolvedFrom, BACKUP_MANIFEST_FILE);
  const manifestStat = lstatSafe(manifestPath);
  if (manifestStat === null) {
    return { ok: false, kind: "refusal", error: `missing ${BACKUP_MANIFEST_FILE} in backup: ${manifestPath}` };
  }
  if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
    return { ok: false, kind: "refusal", error: `${BACKUP_MANIFEST_FILE} must be a regular file: ${manifestPath}` };
  }

  let manifestRaw: unknown;
  try {
    manifestRaw = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
  } catch (exc) {
    return {
      ok: false,
      kind: "refusal",
      error: `invalid ${BACKUP_MANIFEST_FILE}: ${exc instanceof Error ? exc.message : String(exc)}`,
    };
  }

  const validated = validateManifest(manifestRaw);
  if ("error" in validated) {
    return { ok: false, kind: "refusal", error: validated.error, issues: validated.issues };
  }
  const manifest = validated.manifest;

  const verification = await verifyManifestFiles(resolvedFrom, manifest);
  if (!verification.ok) {
    return {
      ok: false,
      kind: "refusal",
      error: "backup verification failed; nothing written",
      issues: verification.issues,
    };
  }

  // Target checks
  const toStat = lstatSafe(resolvedTo);
  let replaced = false;
  if (toStat !== null) {
    if (toStat.isSymbolicLink()) {
      return { ok: false, kind: "refusal", error: `target sessions directory must not be a symlink/junction: ${resolvedTo}` };
    }
    if (!toStat.isDirectory()) {
      return { ok: false, kind: "refusal", error: `target exists and is not a directory: ${resolvedTo}` };
    }
    if (targetHasEntries(resolvedTo)) {
      if (!force) {
        return { ok: false, kind: "refusal", error: `target sessions directory is not empty (use --force to replace): ${resolvedTo}` };
      }
      replaced = true;
    }

    const lockState = readTargetLockState(resolvedTo, isPidAlive);
    if (lockState.state === "live") {
      return {
        ok: false,
        kind: "refusal",
        error: `target sessions directory is in use by ${lockState.owner} (pid ${lockState.pid}); refusing restore`,
        lock: { owner: lockState.owner, pid: lockState.pid },
      };
    }
    if (lockState.state === "stale" || lockState.state === "malformed") {
      if (!force) {
        const reason =
          lockState.state === "stale"
            ? `stale writer lock present (${lockState.owner} pid ${lockState.pid})`
            : `stale/malformed writer lock present (${lockState.reason})`;
        return {
          ok: false,
          kind: "refusal",
          error: `${reason}; refusing restore without --force: ${resolvedTo}`,
          ...(lockState.state === "stale" ? { lock: { owner: lockState.owner, pid: lockState.pid } } : {}),
        };
      }
      // force + stale/malformed: allowed, but never delete a live lock (we already checked live).
    }
  } else {
    // target does not exist: ok (will be created by rename of staging dir parent? We rename staging dir to target)
    const parent = path.dirname(resolvedTo);
    const parentStat = lstatSafe(parent);
    if (parentStat === null) {
      return { ok: false, kind: "usage", error: `target parent directory not found: ${parent}` };
    }
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
      return { ok: false, kind: "refusal", error: `target parent is not a directory: ${parent}` };
    }
  }

  const notes: string[] = [];
  const warnings = verification.warnings;
  const filesCount = manifest.files.length;
  const bytesCount = manifest.files.reduce((n, f) => n + f.bytes, 0);

  if (dryRun) {
    if (replaced) notes.push("would replace existing target (--force)");
    notes.push("dry run: verification passed, no files written");
    return {
      ok: true,
      dryRun: true,
      from: resolvedFrom,
      to: resolvedTo,
      files: filesCount,
      bytes: bytesCount,
      ignored: verification.ignored,
      layout: manifest.layout,
      replaced,
      notes,
      warnings,
    };
  }

  let stagingDir: string | null = null;
  let asideDir: string | null = null;
  try {
    stagingDir = makeStagingDir(resolvedTo);
    fs.mkdirSync(stagingDir, { recursive: true });
    await copyVerifiedToStaging(resolvedFrom, stagingDir, manifest);

    if (beforeSwapForTest) beforeSwapForTest(stagingDir, resolvedTo);

    const targetExistsNow = fs.existsSync(resolvedTo);
    if (targetExistsNow) {
      // We already validated target is dir and (empty or force). If empty, we can move it aside or remove it.
      // For --force replacing non-empty, move aside. For empty existing dir, move aside too to be atomic.
      const hasEntries = targetHasEntries(resolvedTo);
      if (hasEntries && !force) {
        throw Object.assign(new Error(`target sessions directory is not empty: ${resolvedTo}`), { restoreKind: "refusal" as const });
      }
      if (hasEntries) replaced = true;
      asideDir = makeAsideDir(resolvedTo);
      fs.renameSync(resolvedTo, asideDir);
    }

    try {
      fs.renameSync(stagingDir, resolvedTo);
      stagingDir = null;
    } catch (exc) {
      // Restore aside if we moved it.
      if (asideDir !== null && !fs.existsSync(resolvedTo)) {
        try {
          fs.renameSync(asideDir, resolvedTo);
          asideDir = null;
        } catch {
          // keep asideDir for cleanup/report
        }
      }
      if (asideDir !== null) {
        throw new Error(
          `restore failed after moving aside previous target; previous target preserved at: ${asideDir}` +
            (exc instanceof Error ? ` (${exc.message})` : ""),
        );
      }
      throw exc;
    }

    if (asideDir !== null) {
      removePathSafe(asideDir);
      asideDir = null;
    }
    syncDir(path.dirname(resolvedTo));

    return {
      ok: true,
      dryRun: false,
      from: resolvedFrom,
      to: resolvedTo,
      files: filesCount,
      bytes: bytesCount,
      ignored: verification.ignored,
      layout: manifest.layout,
      replaced,
      notes,
      warnings,
    };
  } catch (exc) {
    if (stagingDir !== null) removePathSafe(stagingDir);
    if (asideDir !== null) {
      if (!fs.existsSync(resolvedTo)) {
        try {
          fs.renameSync(asideDir, resolvedTo);
          asideDir = null;
        } catch {
          // preserve
        }
      }
      if (asideDir !== null) {
        const msg =
          `restore failed; previous target preserved at: ${asideDir}` +
          (exc instanceof Error ? ` (${exc.message})` : "");
        return { ok: false, kind: "refusal", error: msg };
      }
    }
    const msg = exc instanceof Error ? exc.message : String(exc);
    const kind = (exc as { restoreKind?: string }).restoreKind === "usage" ? "usage" : "refusal";
    return { ok: false, kind, error: msg };
  }
}

export function restoreSessionsCommandResult(result: RestoreOutcome): {
  exitCode: number;
  json: Record<string, unknown>;
  lines: string[];
} {
  if (!result.ok) {
    return {
      exitCode: result.kind === "usage" ? 2 : 1,
      json: {
        ok: false,
        error: result.error,
        kind: result.kind,
        ...(result.issues ? { issues: result.issues } : {}),
        ...(result.lock ? { lock: result.lock } : {}),
      },
      lines: [`[error] ${result.error}`, ...(result.issues ?? []).map((i) => `  - ${i}`)],
    };
  }
  const json = {
    ok: true,
    from: result.from,
    to: result.to,
    files: result.files,
    bytes: result.bytes,
    ignored: result.ignored,
    layout: result.layout,
    dry_run: result.dryRun,
    replaced: result.replaced,
    ...(result.notes.length > 0 ? { notes: result.notes } : {}),
    ...(result.warnings.length > 0 ? { warnings: result.warnings } : {}),
  };
  const lines: string[] = [];
  for (const note of result.notes) lines.push(`[warn] ${note}`);
  for (const w of result.warnings) lines.push(`[warn] ${w}`);
  if (result.dryRun) {
    lines.push(`dry run — would restore ${result.files} file(s), ${result.bytes} bytes from ${result.from} to ${result.to}`);
  } else {
    lines.push(`restored ${result.files} file(s), ${result.bytes} bytes to ${result.to}`);
    lines.push("restore complete");
  }
  lines.push(`ignored ${result.ignored} extra backup file(s) not in manifest`);
  return { exitCode: 0, json, lines };
}
