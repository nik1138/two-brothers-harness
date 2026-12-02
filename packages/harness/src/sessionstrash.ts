/**
 * Session trash: restorable soft-delete for session files.
 *
 * Trash lives at `<sessionsDir>/trash/`. Each deletion creates one entry
 * directory named `<yyyyMMddTHHmmssSSSZ>-<8 lowercase alnum>` containing
 * `manifest.json` and the moved session files preserving their relative layout
 * beneath the entry dir. Moves use same-volume rename; partial failures roll
 * back everything already moved and leave the session intact. Symlinks/reparse
 * points and unexpected entry shapes are refused.
 */
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import {
  canonicalSessionName,
  SessionLayout,
  SessionLayoutLockedError,
  type SessionLocation,
} from "./sessionlayout.ts";

export const SESSION_TRASH_DIR = "trash";
export const SESSION_TRASH_MANIFEST = "manifest.json";
export const SESSION_TRASH_VERSION = 1;
export const SESSION_TRASH_LIST_LIMIT = 200;

/**
 * Default retention window for session trash, in whole days. Purge is always
 * explicit — this is only the threshold used when `--older-than-days` is
 * omitted, plus the window advertised by `sessions trash list`.
 */
export const SESSION_TRASH_RETENTION_DAYS = 30;

/** One day in milliseconds (fixed-length UTC days; no DST). */
const TRASH_DAY_MS = 24 * 60 * 60 * 1000;

/** Trash entry id: sortable UTC timestamp + 8 lowercase alnum. */
export const SESSION_TRASH_ID_RE = /^(\d{8}T\d{9}Z)-([a-z0-9]{8})$/;

export interface SessionTrashManifest {
  version: 1;
  name: string;
  deleted_at: string;
  layout: "flat" | "dirs";
  project?: string;
  stem?: string;
  files: string[];
}

export interface SessionTrashEntry {
  id: string;
  name: string;
  deleted_at: string;
  bytes: number;
}

export interface SessionTrashListResult {
  entries: SessionTrashEntry[];
  limited: boolean;
}

/** Read-only summary derived from the entries a trash listing returned. */
export interface SessionTrashSummary {
  entries: number;
  /** Oldest whole-day age, or null when there are no parseable timestamps. */
  oldest_days: number | null;
}

export interface SessionTrashMoveResult {
  id: string;
  deleted_at: string;
}

export interface SessionTrashRestoreResult {
  name: string;
  restored: true;
}

export interface SessionTrashPurgeResult {
  purged: number;
  bytes: number;
}

export class SessionTrashError extends Error {
  readonly code: "invalid-id" | "not-found" | "conflict" | "unsafe" | "io" | "locked";

  constructor(code: SessionTrashError["code"], message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SessionTrashError";
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isErrno(exc: unknown, code: string): boolean {
  return isRecord(exc) && exc.code === code;
}

export function trashRoot(sessionsDir: string): string {
  return path.join(path.resolve(sessionsDir), SESSION_TRASH_DIR);
}

export function validateTrashId(id: string): string {
  const value = typeof id === "string" ? id.trim() : "";
  if (!SESSION_TRASH_ID_RE.test(value)) {
    throw new SessionTrashError("invalid-id", `invalid trash entry id: ${id}`);
  }
  return value;
}

export function trashEntryDir(sessionsDir: string, id: string): string {
  const safe = validateTrashId(id);
  const root = trashRoot(sessionsDir);
  const dir = path.resolve(root, safe);
  const rel = path.relative(root, dir);
  if (rel !== safe || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new SessionTrashError("invalid-id", `invalid trash entry id: ${id}`);
  }
  return dir;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}
function pad3(n: number): string {
  return String(n).padStart(3, "0");
}

export function formatTrashTimestamp(date: Date): string {
  return (
    `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}` +
    `T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}${pad3(date.getUTCMilliseconds())}Z`
  );
}

function randomIdSuffix(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = randomBytes(8);
  let out = "";
  for (let i = 0; i < 8; i++) out += chars[bytes[i] % chars.length];
  return out;
}

export function createTrashId(now: Date = new Date()): string {
  return `${formatTrashTimestamp(now)}-${randomIdSuffix()}`;
}

function lstatSafe(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch (exc) {
    if (isErrno(exc, "ENOENT")) return null;
    throw exc;
  }
}

function assertNoReparse(target: string, label: string): fs.Stats {
  const st = lstatSafe(target);
  if (st === null) {
    throw new SessionTrashError("not-found", `${label} not found: ${target}`);
  }
  if (st.isSymbolicLink()) {
    throw new SessionTrashError("unsafe", `refusing symlink/reparse point: ${label}`);
  }
  if (!st.isFile() && !st.isDirectory()) {
    throw new SessionTrashError("unsafe", `refusing unexpected entry shape: ${label}`);
  }
  return st;
}

function assertSafeRegularFile(target: string, label: string): fs.Stats {
  const st = assertNoReparse(target, label);
  if (!st.isFile()) {
    throw new SessionTrashError("unsafe", `expected regular file: ${label}`);
  }
  return st;
}

function assertSafeDirectory(target: string, label: string): fs.Stats {
  const st = assertNoReparse(target, label);
  if (!st.isDirectory()) {
    throw new SessionTrashError("unsafe", `expected directory: ${label}`);
  }
  return st;
}

function ensureSafeDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  const st = lstatSafe(dir);
  if (st === null || st.isSymbolicLink() || !st.isDirectory()) {
    throw new SessionTrashError("unsafe", `unsafe directory: ${dir}`);
  }
}

interface PlannedMove {
  source: string;
  dest: string;
  relative: string;
}

function normalizeRelative(raw: string, id: string): string {
  if (typeof raw !== "string" || !raw || raw.includes("\0")) {
    throw new SessionTrashError("unsafe", `invalid trash manifest file entry: ${id}`);
  }
  const normalized = raw.replace(/\\/g, "/");
  if (
    normalized.startsWith("/") ||
    normalized.startsWith("../") ||
    normalized.includes("/../") ||
    normalized === ".."
  ) {
    throw new SessionTrashError("unsafe", `invalid trash manifest file path: ${id}`);
  }
  const parts = normalized.split("/").filter((p) => p.length > 0);
  if (parts.length === 0 || parts.some((p) => p === "." || p === "..")) {
    throw new SessionTrashError("unsafe", `invalid trash manifest file path: ${id}`);
  }
  return parts.join("/");
}

function resolveInside(base: string, relative: string, id: string): string {
  const parts = normalizeRelative(relative, id).split("/");
  const dest = path.resolve(base, ...parts);
  const rel = path.relative(base, dest);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new SessionTrashError("unsafe", `invalid trash manifest file path: ${id}`);
  }
  return dest;
}

function planFlatMoves(location: SessionLocation): PlannedMove[] {
  const moves: PlannedMove[] = [];
  const name = location.name;
  const stem = name.endsWith(".jsonl") ? name.slice(0, -".jsonl".length) : name;
  const candidates: Array<{ source: string; relative: string }> = [
    { source: location.sessionPath, relative: name },
    { source: location.metaPath, relative: `${stem}.meta.json` },
    { source: location.eventsPath, relative: path.posix.join("runtime", `${name}.events.jsonl`) },
  ];
  for (const c of candidates) {
    const st = lstatSafe(c.source);
    if (st === null) continue;
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new SessionTrashError("unsafe", `refusing unexpected entry shape: ${c.relative}`);
    }
    moves.push({ source: c.source, dest: "", relative: c.relative });
  }
  if (!moves.some((m) => m.relative === name)) {
    throw new SessionTrashError("not-found", `session file not found: ${name}`);
  }
  return moves;
}

function planDirMoves(location: SessionLocation): PlannedMove[] {
  const dir = location.dir;
  if (!dir) throw new SessionTrashError("unsafe", "directory-layout session missing dir");
  assertSafeDirectory(dir, "session directory");
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const allowed = canonicalDirFiles();
  const moves: PlannedMove[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      throw new SessionTrashError("unsafe", `refusing symlink/reparse point: ${entry.name}`);
    }
    if (entry.isDirectory()) {
      throw new SessionTrashError("unsafe", `refusing unexpected directory in session dir: ${entry.name}`);
    }
    if (!entry.isFile()) {
      throw new SessionTrashError("unsafe", `refusing unexpected entry shape: ${entry.name}`);
    }
    if (!allowed.has(entry.name)) {
      throw new SessionTrashError("unsafe", `unexpected session file: ${entry.name}`);
    }
    const st = lstatSafe(full);
    if (st === null || st.isSymbolicLink() || !st.isFile()) {
      throw new SessionTrashError("unsafe", `refusing unexpected entry shape: ${entry.name}`);
    }
    moves.push({ source: full, dest: "", relative: entry.name });
  }
  if (!moves.some((m) => m.relative === "session.jsonl")) {
    throw new SessionTrashError("not-found", `session.jsonl not found in ${dir}`);
  }
  return moves;
}

function renameFile(src: string, dest: string): void {
  ensureSafeDir(path.dirname(dest));
  fs.renameSync(src, dest);
}

function rollbackMoves(moved: PlannedMove[]): void {
  for (let i = moved.length - 1; i >= 0; i--) {
    const m = moved[i];
    try {
      const destExists = lstatSafe(m.dest);
      const srcExists = lstatSafe(m.source);
      if (destExists && destExists.isFile() && !srcExists) {
        ensureSafeDir(path.dirname(m.source));
        fs.renameSync(m.dest, m.source);
      }
    } catch {
      // best effort rollback
    }
  }
}

function cleanupEmptyDirs(root: string, moved: PlannedMove[]): void {
  const dirs = new Set<string>();
  for (const m of moved) {
    let d = path.dirname(m.dest);
    while (d.startsWith(root) && d !== root) {
      dirs.add(d);
      d = path.dirname(d);
    }
  }
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) {
    try { fs.rmdirSync(d); } catch { /* ignore */ }
  }
  try { fs.rmdirSync(root); } catch { /* ignore */ }
}

function writeManifestAtomic(dir: string, manifest: SessionTrashManifest): void {
  const target = path.join(dir, SESSION_TRASH_MANIFEST);
  const tmp = path.join(
    dir,
    `${SESSION_TRASH_MANIFEST}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`,
  );
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2) + "\n", "utf-8");
  fs.renameSync(tmp, target);
}

function expectedStem(name: string): string {
  return name.endsWith(".jsonl") ? name.slice(0, -".jsonl".length) : name;
}

function canonicalFlatFiles(name: string, stem: string): Set<string> {
  return new Set<string>([name, `${stem}.meta.json`, path.posix.join("runtime", `${name}.events.jsonl`)]);
}

function canonicalDirFiles(): Set<string> {
  return new Set<string>(["session.jsonl", "meta.json", "events.jsonl"]);
}

function validateManifestOwnership(manifest: SessionTrashManifest, id: string): SessionTrashManifest {
  const name = canonicalSessionName(manifest.name);
  if (name === null) throw new SessionTrashError("unsafe", `invalid trash manifest name: ${id}`);
  const stem = expectedStem(name);
  if (manifest.stem !== undefined && manifest.stem !== stem) {
    throw new SessionTrashError("unsafe", `trash manifest stem mismatch: ${id}`);
  }

  const files: string[] = [];
  const seen = new Set<string>();
  for (const f of manifest.files) {
    const rel = normalizeRelative(f, id);
    if (seen.has(rel)) throw new SessionTrashError("unsafe", `duplicate trash manifest file: ${id}`);
    seen.add(rel);
    files.push(rel);
  }
  if (files.length === 0) {
    throw new SessionTrashError("unsafe", `trash manifest has no files: ${id}`);
  }

  if (manifest.layout === "flat") {
    const allowed = canonicalFlatFiles(name, stem);
    for (const rel of files) {
      if (!allowed.has(rel)) {
        throw new SessionTrashError("unsafe", `unexpected trash manifest file: ${id}`);
      }
    }
    if (!files.includes(name)) {
      throw new SessionTrashError("unsafe", `trash manifest missing session file: ${id}`);
    }
    return { ...manifest, name, stem, files };
  }

  if (!manifest.project || typeof manifest.project !== "string") {
    throw new SessionTrashError("unsafe", `dirs trash manifest missing project/stem: ${id}`);
  }
  if (!manifest.stem || typeof manifest.stem !== "string") {
    throw new SessionTrashError("unsafe", `dirs trash manifest missing project/stem: ${id}`);
  }
  if (manifest.stem !== stem) {
    throw new SessionTrashError("unsafe", `trash manifest stem mismatch: ${id}`);
  }
  // project key must be a safe single path segment
  if (
    manifest.project.includes("/") ||
    manifest.project.includes("\\") ||
    manifest.project.includes("..") ||
    manifest.project === "." ||
    manifest.project === "" ||
    path.isAbsolute(manifest.project)
  ) {
    throw new SessionTrashError("unsafe", `invalid trash manifest project: ${id}`);
  }
  const allowed = canonicalDirFiles();
  for (const rel of files) {
    if (!allowed.has(rel)) {
      throw new SessionTrashError("unsafe", `unexpected trash manifest file: ${id}`);
    }
  }
  if (!files.includes("session.jsonl")) {
    throw new SessionTrashError("unsafe", `trash manifest missing session file: ${id}`);
  }
  return { ...manifest, name, stem, files };
}

function readManifest(dir: string, id: string): SessionTrashManifest {
  const file = path.join(dir, SESSION_TRASH_MANIFEST);
  const st = assertSafeRegularFile(file, `trash manifest ${id}`);
  if (st.size > 1024 * 1024) {
    throw new SessionTrashError("unsafe", `trash manifest too large: ${id}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch (exc) {
    throw new SessionTrashError("unsafe", `invalid trash manifest: ${id}`, { cause: exc });
  }
  if (!isRecord(raw)) throw new SessionTrashError("unsafe", `invalid trash manifest: ${id}`);
  if (raw.version !== SESSION_TRASH_VERSION) {
    throw new SessionTrashError("unsafe", `unsupported trash manifest version: ${id}`);
  }
  const name = canonicalSessionName(raw.name);
  if (name === null) throw new SessionTrashError("unsafe", `invalid trash manifest name: ${id}`);
  const deleted_at = typeof raw.deleted_at === "string" ? raw.deleted_at : "";
  if (!deleted_at) throw new SessionTrashError("unsafe", `invalid trash manifest deleted_at: ${id}`);
  const layout = raw.layout === "flat" || raw.layout === "dirs" ? raw.layout : null;
  if (layout === null) throw new SessionTrashError("unsafe", `invalid trash manifest layout: ${id}`);
  if (!Array.isArray(raw.files)) {
    throw new SessionTrashError("unsafe", `invalid trash manifest files: ${id}`);
  }
  const files: string[] = [];
  for (const f of raw.files) {
    if (typeof f !== "string") throw new SessionTrashError("unsafe", `invalid trash manifest files: ${id}`);
    files.push(f);
  }
  const manifest: SessionTrashManifest = { version: 1, name, deleted_at, layout, files };
  if (typeof raw.project === "string" && raw.project) manifest.project = raw.project;
  if (typeof raw.stem === "string" && raw.stem) manifest.stem = raw.stem;
  if (layout === "dirs" && (!manifest.project || !manifest.stem)) {
    throw new SessionTrashError("unsafe", `dirs trash manifest missing project/stem: ${id}`);
  }
  return validateManifestOwnership(manifest, id);
}

function readManifestIfValid(dir: string, id: string): SessionTrashManifest | null {
  try {
    return readManifest(dir, id);
  } catch {
    return null;
  }
}

export function computeTrashEntryBytes(dir: string, manifest: SessionTrashManifest, id: string): number {
  let total = 0;
  const manifestPath = path.join(dir, SESSION_TRASH_MANIFEST);
  const mst = lstatSafe(manifestPath);
  if (mst && mst.isFile()) total += mst.size;
  for (const rel of manifest.files) {
    try {
      const full = resolveInside(dir, rel, id);
      const st = lstatSafe(full);
      if (st && st.isFile()) total += st.size;
    } catch {
      // ignore invalid file in size calc
    }
  }
  return total;
}

export function moveSessionToTrash(
  sessionsDir: string,
  rawName: unknown,
  options: { now?: Date; idFactory?: () => string; renameForTest?: (src: string, dest: string) => void } = {},
): SessionTrashMoveResult {
  const layout = new SessionLayout(sessionsDir);
  const name = canonicalSessionName(rawName);
  if (name === null) throw new SessionTrashError("not-found", `invalid session name: ${String(rawName)}`);
  const location = layout.resolve(name);
  if (location === null) {
    throw new SessionTrashError("not-found", `session not found: ${name}`);
  }
  assertSafeRegularFile(location.sessionPath, "session.jsonl");
  if (location.dir !== null) assertSafeDirectory(location.dir, "session directory");

  const isFlat = location.legacy;
  const planned = isFlat ? planFlatMoves(location) : planDirMoves(location);

  const root = trashRoot(sessionsDir);
  ensureSafeDir(root);

  const now = options.now ?? new Date();
  let id = options.idFactory ? options.idFactory() : createTrashId(now);
  let entry = trashEntryDir(sessionsDir, id);
  for (let attempt = 0; attempt < 5 && fs.existsSync(entry); attempt++) {
    id = options.idFactory ? options.idFactory() : createTrashId(now);
    entry = trashEntryDir(sessionsDir, id);
  }
  if (fs.existsSync(entry)) {
    throw new SessionTrashError("io", `trash entry already exists: ${id}`);
  }
  ensureSafeDir(entry);

  const moved: PlannedMove[] = [];
  const doRename = options.renameForTest ?? renameFile;
  try {
    for (const p of planned) {
      const dest = resolveInside(entry, p.relative, id);
      assertSafeRegularFile(p.source, p.relative);
      p.dest = dest;
      doRename(p.source, dest);
      moved.push(p);
    }
    // Remove now-empty dirs (session dir, runtime dir, project dir) - best effort, only if empty.
    if (!isFlat && location.dir) {
      try { fs.rmdirSync(location.dir); } catch { /* ignore */ }
      try { fs.rmdirSync(path.dirname(location.dir)); } catch { /* ignore */ }
    } else {
      const runtimeDir = path.join(path.resolve(sessionsDir), "runtime");
      try { fs.rmdirSync(runtimeDir); } catch { /* ignore */ }
    }

    const stem = name.endsWith(".jsonl") ? name.slice(0, -".jsonl".length) : name;
    const manifest: SessionTrashManifest = {
      version: 1,
      name,
      deleted_at: now.toISOString(),
      layout: isFlat ? "flat" : "dirs",
      stem,
      files: moved.map((m) => m.relative),
    };
    if (!isFlat) {
      if (location.projectKey) manifest.project = location.projectKey;
    }
    writeManifestAtomic(entry, manifest);
    return { id, deleted_at: manifest.deleted_at };
  } catch (exc) {
    rollbackMoves(moved);
    cleanupEmptyDirs(entry, moved);
    if (exc instanceof SessionTrashError) throw exc;
    const detail = exc instanceof Error ? exc.message : String(exc);
    throw new SessionTrashError("io", `failed to move session to trash: ${name}: ${detail}`, { cause: exc });
  }
}

export function listTrash(
  sessionsDir: string,
  options: { limit?: number } = {},
): SessionTrashListResult {
  const root = trashRoot(sessionsDir);
  const limit = Math.max(1, Math.min(options.limit ?? SESSION_TRASH_LIST_LIMIT, SESSION_TRASH_LIST_LIMIT));
  let dirents: fs.Dirent[] = [];
  try {
    dirents = fs.readdirSync(root, { withFileTypes: true });
  } catch (exc) {
    if (isErrno(exc, "ENOENT")) return { entries: [], limited: false };
    throw new SessionTrashError("io", `cannot read trash: ${root}`, { cause: exc });
  }
  const ids = dirents
    .filter((d) => d.isDirectory() && SESSION_TRASH_ID_RE.test(d.name))
    .map((d) => d.name)
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));

  const limited = ids.length > limit;
  const selected = limited ? ids.slice(0, limit) : ids;
  const entries: SessionTrashEntry[] = [];
  for (const id of selected) {
    const dir = path.join(root, id);
    const st = lstatSafe(dir);
    if (st === null || st.isSymbolicLink() || !st.isDirectory()) continue;
    const manifest = readManifestIfValid(dir, id);
    if (manifest === null) continue;
    entries.push({
      id,
      name: manifest.name,
      deleted_at: manifest.deleted_at,
      bytes: computeTrashEntryBytes(dir, manifest, id),
    });
  }
  return { entries, limited };
}

/** Whole-day age of one deletion timestamp, or null when unparseable. Future timestamps clamp to 0. */
function trashEntryAgeDays(deletedAt: string, now: Date): number | null {
  const deleted = Date.parse(deletedAt);
  if (!Number.isFinite(deleted)) return null;
  return Math.max(0, Math.floor((now.getTime() - deleted) / TRASH_DAY_MS));
}

/**
 * Bounded, read-only summary of a trash listing: entry count plus the age of
 * the oldest entry in whole days. No filesystem access, no deletion — callers
 * feed it the very entries they are about to display.
 */
export function summarizeTrash(
  entries: readonly Pick<SessionTrashEntry, "deleted_at">[],
  now: Date = new Date(),
): SessionTrashSummary {
  let oldest: number | null = null;
  for (const entry of entries) {
    const age = trashEntryAgeDays(entry.deleted_at, now);
    if (age !== null && (oldest === null || age > oldest)) oldest = age;
  }
  return { entries: entries.length, oldest_days: oldest };
}

function ensureTrashEntrySafe(dir: string, id: string): SessionTrashManifest {
  validateTrashId(id);
  assertSafeDirectory(dir, `trash entry ${id}`);
  const manifest = readManifest(dir, id);
  const seen = new Set<string>();
  for (const rel of manifest.files) {
    if (seen.has(rel)) throw new SessionTrashError("unsafe", `duplicate trash manifest file: ${id}`);
    seen.add(rel);
    const full = resolveInside(dir, rel, id);
    assertSafeRegularFile(full, `trash file ${id}:${rel}`);
  }
  if (manifest.files.length === 0) {
    throw new SessionTrashError("unsafe", `trash manifest has no files: ${id}`);
  }
  return manifest;
}

function targetForManifest(
  sessionsDir: string,
  manifest: SessionTrashManifest,
): { location: SessionLocation; targets: Array<{ rel: string; dest: string }> } {
  const layout = new SessionLayout(sessionsDir);
  const name = canonicalSessionName(manifest.name);
  if (name === null) throw new SessionTrashError("unsafe", "invalid manifest name");

  const existing = layout.resolve(name);
  if (existing !== null) {
    throw new SessionTrashError("conflict", `session already exists: ${name}`);
  }

  let location: SessionLocation;
  if (manifest.layout === "dirs") {
    const project = manifest.project ?? "";
    const stem = manifest.stem ?? (name.endsWith(".jsonl") ? name.slice(0, -".jsonl".length) : name);
    if (!project) throw new SessionTrashError("unsafe", "dirs manifest missing project");
    if (project !== "_global") {
      const projectDir = path.resolve(path.resolve(sessionsDir), project);
      const projectRel = path.relative(path.resolve(sessionsDir), projectDir);
      if (
        projectRel !== project ||
        projectRel.startsWith("..") ||
        path.isAbsolute(projectRel)
      ) {
        throw new SessionTrashError("unsafe", `invalid trash manifest project: ${project}`);
      }
      const pst = lstatSafe(projectDir);
      if (pst === null || !pst.isDirectory() || pst.isSymbolicLink()) {
        if (pst === null) {
          throw new SessionTrashError(
            "unsafe",
            `trash restore project directory does not exist: ${project}; recreate the original project/workspace and retry (trash entry kept)`,
          );
        }
        throw new SessionTrashError("unsafe", `unsafe trash restore project: ${project}`);
      }
    }
    const dir = path.join(path.resolve(sessionsDir), project, stem);
    const rootRel = path.relative(path.resolve(sessionsDir), dir);
    if (rootRel.startsWith("..") || path.isAbsolute(rootRel)) {
      throw new SessionTrashError("unsafe", "unsafe restore target");
    }
    location = {
      name,
      sessionPath: path.join(dir, "session.jsonl"),
      metaPath: path.join(dir, "meta.json"),
      eventsPath: path.join(dir, "events.jsonl"),
      dir,
      projectKey: project,
      legacy: false,
    };
  } else {
    const stem = manifest.stem ?? (name.endsWith(".jsonl") ? name.slice(0, -".jsonl".length) : name);
    location = {
      name,
      sessionPath: path.join(path.resolve(sessionsDir), name),
      metaPath: path.join(path.resolve(sessionsDir), `${stem}.meta.json`),
      eventsPath: path.join(path.resolve(sessionsDir), "runtime", `${name}.events.jsonl`),
      dir: null,
      projectKey: null,
      legacy: true,
    };
  }

  const targets = manifest.files.map((rel) => {
    const dest =
      manifest.layout === "dirs"
        ? resolveInside(location.dir as string, rel, manifest.name)
        : resolveInside(path.resolve(sessionsDir), rel, manifest.name);
    if (lstatSafe(dest) !== null) {
      throw new SessionTrashError("conflict", `restore target already exists: ${manifest.name}`);
    }
    return { rel, dest };
  });
  if (manifest.layout === "dirs" && location.dir && lstatSafe(location.dir) !== null) {
    throw new SessionTrashError("conflict", `session already exists: ${manifest.name}`);
  }
  return { location, targets };
}

export function restoreTrashEntry(
  sessionsDir: string,
  rawId: unknown,
): SessionTrashRestoreResult {
  const id = validateTrashId(String(rawId ?? ""));
  const dir = trashEntryDir(sessionsDir, id);
  const st = lstatSafe(dir);
  if (st === null) throw new SessionTrashError("not-found", `trash entry not found: ${id}`);
  const manifest = ensureTrashEntrySafe(dir, id);
  const { location, targets } = targetForManifest(sessionsDir, manifest);

  // Prepare target dirs
  if (manifest.layout === "dirs" && location.dir) {
    ensureSafeDir(path.dirname(location.dir)); // project dir
  }

  const moved: PlannedMove[] = [];
  try {
    for (const t of targets) {
      const source = resolveInside(dir, t.rel, id);
      assertSafeRegularFile(source, `trash file ${id}:${t.rel}`);
      if (lstatSafe(t.dest) !== null) {
        throw new SessionTrashError("conflict", `restore target already exists: ${manifest.name}`);
      }
      renameFile(source, t.dest);
      moved.push({ source, dest: t.dest, relative: t.rel });
    }
    // cleanup trash entry
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    // clean empty project dir? no, not needed
    return { name: manifest.name, restored: true };
  } catch (exc) {
    // rollback restored files back to trash entry
    for (let i = moved.length - 1; i >= 0; i--) {
      const m = moved[i];
      try {
        const destExists = lstatSafe(m.dest);
        const srcExists = lstatSafe(m.source);
        if (destExists && destExists.isFile() && !srcExists) {
          ensureSafeDir(path.dirname(m.source));
          fs.renameSync(m.dest, m.source);
        }
      } catch {
        // best effort
      }
    }
    // clean empty restored dirs
    if (manifest.layout === "dirs" && location.dir) {
      try { fs.rmdirSync(location.dir); } catch { /* ignore */ }
    } else {
      try { fs.rmdirSync(path.join(path.resolve(sessionsDir), "runtime")); } catch { /* ignore */ }
    }
    if (exc instanceof SessionTrashError) throw exc;
    throw new SessionTrashError("io", `failed to restore trash entry: ${id}`, { cause: exc });
  }
}

export function purgeTrashEntry(sessionsDir: string, rawId: unknown): { id: string; purged: true } {
  const id = validateTrashId(String(rawId ?? ""));
  const dir = trashEntryDir(sessionsDir, id);
  const st = lstatSafe(dir);
  if (st === null) throw new SessionTrashError("not-found", `trash entry not found: ${id}`);
  // validate it's a safe directory; read manifest to ensure it's a trash entry, but be tolerant? spec says "purge one; 404 unknown" - unknown if not found. If invalid shape, refuse as unsafe.
  assertSafeDirectory(dir, `trash entry ${id}`);
  // Ensure manifest exists and is a regular file to avoid deleting random dirs that happen to match pattern? The id pattern is strict. Better verify manifest is readable/valid.
  ensureTrashEntrySafe(dir, id);
  fs.rmSync(dir, { recursive: true, force: false });
  return { id, purged: true };
}

export function purgeTrash(
  sessionsDir: string,
  olderThanDays: number,
  options: { now?: Date; dryRun?: boolean } = {},
): SessionTrashPurgeResult {
  if (!Number.isInteger(olderThanDays) || olderThanDays <= 0) {
    throw new SessionTrashError("invalid-id", "older_than_days must be a positive integer");
  }
  const now = options.now ?? new Date();
  const cutoff = now.getTime() - olderThanDays * 24 * 60 * 60 * 1000;
  const root = trashRoot(sessionsDir);
  let dirents: fs.Dirent[] = [];
  try {
    dirents = fs.readdirSync(root, { withFileTypes: true });
  } catch (exc) {
    if (isErrno(exc, "ENOENT")) return { purged: 0, bytes: 0 };
    throw new SessionTrashError("io", `cannot read trash: ${root}`, { cause: exc });
  }
  let purged = 0;
  let bytes = 0;
  for (const d of dirents) {
    if (!d.isDirectory() || !SESSION_TRASH_ID_RE.test(d.name)) continue;
    const id = d.name;
    const dir = path.join(root, id);
    const st = lstatSafe(dir);
    if (st === null || st.isSymbolicLink() || !st.isDirectory()) continue;
    const manifest = readManifestIfValid(dir, id);
    if (manifest === null) continue;
    const deletedAt = Date.parse(manifest.deleted_at);
    if (!Number.isFinite(deletedAt)) continue;
    if (deletedAt >= cutoff) continue;
    const entryBytes = computeTrashEntryBytes(dir, manifest, id);
    if (!options.dryRun) {
      // purge safely
      ensureTrashEntrySafe(dir, id);
      fs.rmSync(dir, { recursive: true, force: false });
    }
    purged += 1;
    bytes += entryBytes;
  }
  return { purged, bytes };
}

export function withTrashLock<T>(sessionsDir: string, fn: () => T): T {
  const layout = new SessionLayout(sessionsDir);
  let release: (() => void) | undefined;
  try {
    release = layout.acquireWriterLock("sessions trash");
  } catch (exc) {
    if (exc instanceof SessionLayoutLockedError) {
      throw new SessionTrashError("locked", exc.message, { cause: exc });
    }
    throw exc;
  }
  try {
    return fn();
  } finally {
    release();
  }
}
