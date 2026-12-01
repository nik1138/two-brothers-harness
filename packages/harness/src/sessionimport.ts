/**
 * Import one exported session into a sessions store.
 *
 * Accepts either the JSON export object produced by `sessionToJsonString`
 * (`{name,title,workspace_id,updated,exported_at,envelopes}`) or raw JSONL
 * (one envelope per line, blank lines skipped). Every envelope is strictly
 * validated; the whole import is rejected (nothing written) on the first
 * validation pass if any envelope is invalid. Accepted envelopes are renumbered
 * densely `1..N` in input order; every other field/value is preserved
 * verbatim and serialized as one JSON object per line with `\n`.
 *
 * The target name follows the server's flattened session-name rules. An
 * existing target is refused unless `--force`, in which case it is replaced
 * atomically (temp + rename; the previous file is preserved on failure).
 * Writer-lock semantics mirror other store writers: a live `.writer.json` is
 * refused. Writes follow the store layout (`.layout.json` selects dirs; absent
 * marker means flat). No metadata/title sidecars are created - the title
 * derives from the first operator message on read.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { randomBytes } from "node:crypto";

import { KINDS, ROLES } from "./protocol.ts";
import type { Message } from "./protocol.ts";
import { SessionStore } from "./session.ts";
import {
  canonicalSessionName,
  SessionLayout,
  SessionLayoutLockedError,
  type SessionLayoutMode,
} from "./sessionlayout.ts";

export const MAX_IMPORT_ISSUES = 5;
/** Max length for any string field in an imported envelope. */
export const MAX_IMPORT_STRING_CHARS = 1_048_576;
/** Max input file size accepted for import (64 MiB). */
export const MAX_IMPORT_FILE_BYTES = 64 * 1024 * 1024;

export interface SessionImportOptions {
  sessionsDir: string;
  file: string;
  name?: string;
  force?: boolean;
  dryRun?: boolean;
}

export interface SessionImportResult {
  ok: true;
  name: string;
  path: string;
  layout: SessionLayoutMode;
  envelopes: number;
  renumbered: boolean;
  dry_run: boolean;
  replaced: boolean;
}

export interface SessionImportError {
  ok: false;
  error: string;
  kind: "usage" | "refusal";
  issues?: string[];
}

export type SessionImportOutcome = SessionImportResult | SessionImportError;

const ROLE_SET = new Set<string>(ROLES as readonly string[]);
const KIND_SET = new Set<string>(KINDS as readonly string[]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function issue(issues: string[], message: string): void {
  if (issues.length < MAX_IMPORT_ISSUES) issues.push(message);
}

function pushIssue(issues: string[], message: string): boolean {
  issue(issues, message);
  return issues.length >= MAX_IMPORT_ISSUES;
}

/** Validate string fields recursively; reports paths, never values. */
function validateBoundedStrings(
  value: unknown,
  at: string,
  issues: string[],
): void {
  if (issues.length >= MAX_IMPORT_ISSUES) return;
  if (typeof value === "string") {
    if (value.length > MAX_IMPORT_STRING_CHARS) {
      issue(issues, `${at}: string field exceeds ${MAX_IMPORT_STRING_CHARS} characters`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length && issues.length < MAX_IMPORT_ISSUES; i += 1) {
      validateBoundedStrings(value[i], `${at}[${i}]`, issues);
    }
    return;
  }
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (issues.length >= MAX_IMPORT_ISSUES) return;
      if (typeof key === "string" && key.length > MAX_IMPORT_STRING_CHARS) {
        issue(issues, `${at}: object key exceeds ${MAX_IMPORT_STRING_CHARS} characters`);
        return;
      }
      const childAt = at === "" ? key : `${at}.${key}`;
      validateBoundedStrings(child, childAt, issues);
    }
  }
}

function validateEnvelope(value: unknown, index: number, issues: string[]): Message | null {
  const at = `envelope ${index + 1}`;
  if (!isRecord(value)) {
    issue(issues, `${at}: must be a JSON object`);
    return null;
  }

  const seq = value.seq;
  if (!Number.isInteger(seq)) {
    issue(issues, `${at}: seq must be an integer`);
  }

  const from = value.from;
  if (typeof from !== "string" || !ROLE_SET.has(from)) {
    issue(issues, `${at}: from must be one of ${ROLES.join(", ")}`);
  }

  const to = value.to;
  if (typeof to !== "string" || !ROLE_SET.has(to)) {
    issue(issues, `${at}: to must be one of ${ROLES.join(", ")}`);
  }

  const kind = value.kind;
  if (typeof kind !== "string" || !KIND_SET.has(kind)) {
    issue(issues, `${at}: kind must be one of ${KINDS.join(", ")}`);
  }

  const payload = value.payload;
  if (!isRecord(payload)) {
    issue(issues, `${at}: payload must be an object`);
  }

  validateBoundedStrings(value, at, issues);

  if (issues.length >= MAX_IMPORT_ISSUES) return null;
  // Return the original object so fields/values are preserved verbatim.
  return value as unknown as Message;
}

export interface ParsedImportInput {
  envelopes: unknown[];
  exportName: string | null;
}

/**
 * Parse the import file content. Export format is detected by a parsed
 * top-level object carrying an `envelopes` array. Otherwise the content is
 * parsed as raw JSONL (one envelope per line, blank lines skipped).
 */
export function parseImportInput(text: string, fileName: string): ParsedImportInput | SessionImportError {
  const trimmed = text.trim();
  if (trimmed === "") {
    return { ok: false, kind: "refusal", error: `import file is empty: ${fileName}` };
  }

  let parsed: unknown;
  let parsedOk = true;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    parsedOk = false;
    parsed = undefined;
  }

  if (parsedOk) {
    if (isRecord(parsed) && Array.isArray(parsed.envelopes)) {
      const exportName = typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : null;
      return { envelopes: parsed.envelopes as unknown[], exportName };
    }
    if (isRecord(parsed)) {
      // A top-level object that is not an export: treat as a single JSONL envelope
      // only when it looks like an envelope; otherwise it's an invalid export shape.
      const looksLikeEnvelope =
        "seq" in parsed || "kind" in parsed || "from" in parsed || "to" in parsed || "payload" in parsed || "v" in parsed;
      if (looksLikeEnvelope) {
        return { envelopes: [parsed], exportName: null };
      }
      return {
        ok: false,
        kind: "refusal",
        error: `top-level JSON object is not a session export (missing envelopes array): ${fileName}`,
      };
    }
    return {
      ok: false,
      kind: "refusal",
      error: `unsupported import format (expected export object or JSONL): ${fileName}`,
    };
  }

  // Raw JSONL fallback.
  const envelopes: unknown[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (exc) {
      return {
        ok: false,
        kind: "refusal",
        error: `malformed JSONL at line ${i + 1} in ${fileName}: ${exc instanceof Error ? exc.message : String(exc)}`,
      };
    }
    envelopes.push(value);
  }
  if (envelopes.length === 0) {
    return { ok: false, kind: "refusal", error: `import file contains no envelopes: ${fileName}` };
  }
  return { envelopes, exportName: null };
}

function resolveTargetName(
  explicitName: string | undefined,
  exportName: string | null,
  filePath: string,
): string | SessionImportError {
  const raw =
    typeof explicitName === "string" && explicitName.trim()
      ? explicitName.trim()
      : exportName
        ? exportName.trim().replace(/\.jsonl$/i, "")
        : path.basename(filePath).replace(/\.jsonl$/i, "");
  const canonical = canonicalSessionName(raw);
  if (canonical === null) {
    return {
      ok: false,
      kind: "usage",
      error: `invalid session name: ${raw || "(empty)"}`,
    };
  }
  return canonical;
}

function atomicWriteFile(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.tmp-import-${process.pid}-${randomBytes(6).toString("hex")}`);
  try {
    fs.writeFileSync(tmp, content, "utf-8");
    fs.renameSync(tmp, targetPath);
  } catch (exc) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // best effort cleanup
    }
    throw exc;
  }
}

export async function importSession(options: SessionImportOptions): Promise<SessionImportOutcome> {
  const sessionsDir = typeof options.sessionsDir === "string" ? options.sessionsDir : "";
  const file = typeof options.file === "string" ? options.file : "";
  if (!sessionsDir.trim()) return { ok: false, kind: "usage", error: "missing --sessions-dir" };
  if (!file.trim()) return { ok: false, kind: "usage", error: "missing import file" };
  const dryRun = options.dryRun === true;
  const force = options.force === true;

  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch (exc) {
    return {
      ok: false,
      kind: "usage",
      error: `cannot read import file: ${file} (${exc instanceof Error ? exc.message : String(exc)})`,
    };
  }
  if (!stat.isFile()) {
    return { ok: false, kind: "usage", error: `import file is not a regular file: ${file}` };
  }
  if (stat.size > MAX_IMPORT_FILE_BYTES) {
    return {
      ok: false,
      kind: "refusal",
      error: `import file too large (${stat.size} bytes; max ${MAX_IMPORT_FILE_BYTES})`,
    };
  }

  let text: string;
  try {
    text = fs.readFileSync(file, "utf-8");
  } catch (exc) {
    return {
      ok: false,
      kind: "refusal",
      error: `cannot read import file: ${file} (${exc instanceof Error ? exc.message : String(exc)})`,
    };
  }

  const parsed = parseImportInput(text, file);
  if ("ok" in parsed) return parsed;

  const issues: string[] = [];
  const validated: Message[] = [];
  for (let i = 0; i < parsed.envelopes.length; i += 1) {
    const msg = validateEnvelope(parsed.envelopes[i], i, issues);
    if (msg !== null && issues.length === 0) {
      // keep placeholder; we'll only use if no issues after full pass
    }
    if (msg !== null) validated.push(msg);
    if (issues.length >= MAX_IMPORT_ISSUES) break;
  }

  if (issues.length > 0) {
    return {
      ok: false,
      kind: "refusal",
      error: `import validation failed (${issues.length} issue${issues.length === 1 ? "" : "s"})`,
      issues: issues.slice(0, MAX_IMPORT_ISSUES),
    };
  }

  // Renumber densely 1..N in input order, preserving every other field/value.
  let renumbered = false;
  const renumberedMessages: Message[] = validated.map((msg, i) => {
    const seq = i + 1;
    if (msg.seq !== seq) renumbered = true;
    if (msg.seq === seq) return msg;
    return { ...msg, seq };
  });

  const targetName = resolveTargetName(options.name, parsed.exportName, file);
  if (typeof targetName !== "string") return targetName;

  const resolvedSessionsDir = path.resolve(sessionsDir);
  fs.mkdirSync(resolvedSessionsDir, { recursive: true });
  const layout = new SessionLayout(resolvedSessionsDir);

  // Acquire writer lock unless dry-run? dry-run should not write, but it should
  // still be safe; taking the lock is cheap and mirrors other commands. However
  // dry-run reports without writing - we should not take a mutating lock? Better
  // to not take lock on dry-run, but we must still refuse live lock? The spec says
  // "Refuse a LIVE store writer lock..." - so check/refuse. We can check by trying
  // to acquire and releasing immediately, or by inspecting. Acquiring for dry-run
  // would be odd. Instead, check the lock: if live, refuse.
  if (dryRun) {
    const holder = layout.writerLock();
    if (holder !== null) {
      // Check if live
      let alive = false;
      try { process.kill(holder.pid, 0); alive = true; } catch (e) { alive = (e as NodeJS.ErrnoException).code === "EPERM"; }
      if (alive) {
        return {
          ok: false,
          kind: "refusal",
          error: new SessionLayoutLockedError(holder).message,
        };
      }
    }
  }

  const existing = layout.resolve(targetName);
  if (existing !== null && !force) {
    return {
      ok: false,
      kind: "refusal",
      error: `session already exists: ${targetName} (use --force to replace)`,
    };
  }

  const targetLocation = existing ?? layout.materialize(targetName);
  const targetPath = targetLocation.sessionPath;

  if (dryRun) {
    return {
      ok: true,
      name: targetName,
      path: targetPath,
      layout: layout.mode(),
      envelopes: renumberedMessages.length,
      renumbered,
      dry_run: true,
      replaced: existing !== null,
    };
  }

  let release: (() => void) | null = null;
  try {
    release = layout.acquireWriterLock("sessions import");
  } catch (exc) {
    if (exc instanceof SessionLayoutLockedError) {
      return { ok: false, kind: "refusal", error: exc.message };
    }
    return { ok: false, kind: "refusal", error: exc instanceof Error ? exc.message : String(exc) };
  }

  try {
    // Re-check existence under lock (another writer could have changed things).
    const existingNow = layout.resolve(targetName);
    if (existingNow !== null && !force) {
      return {
        ok: false,
        kind: "refusal",
        error: `session already exists: ${targetName} (use --force to replace)`,
      };
    }
    const loc = existingNow ?? layout.materialize(targetName);
    // Ensure dir exists for dirs layout
    fs.mkdirSync(path.dirname(loc.sessionPath), { recursive: true });
    // Atomic write: temp + rename. Previous file preserved on failure because
    // we write to temp then rename over target; rename is atomic on same fs.
    const content = renumberedMessages.map((m) => JSON.stringify(m)).join("\n") + "\n";
    atomicWriteFile(loc.sessionPath, content);

    // If replacing in dirs layout, keep meta/events as-is? The spec says
    // "replace atomically..." for the session file. It also says "Do not create
    // meta/title sidecars". Replacing should not create sidecars; leaving stale
    // sidecars may be odd, but safer than deleting. I'll leave them alone.

    return {
      ok: true,
      name: targetName,
      path: loc.sessionPath,
      layout: layout.mode(),
      envelopes: renumberedMessages.length,
      renumbered,
      dry_run: false,
      replaced: existingNow !== null,
    };
  } catch (exc) {
    return {
      ok: false,
      kind: "refusal",
      error: `cannot write session: ${exc instanceof Error ? exc.message : String(exc)}`,
    };
  } finally {
    try { release?.(); } catch { /* best effort */ }
  }
}
