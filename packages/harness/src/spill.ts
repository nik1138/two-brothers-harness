/**
 * Bounded tool-output spill storage.
 *
 * Inspired by DeepSeek Harness's MIT `spill` package (see
 * `research/vendor/deepseek-harness/packages/spill` in a local checkout), but
 * implemented locally without its plugin/service architecture: one private
 * directory of one file per spill, an opaque random id, and a chunked reader.
 *
 * The contract is deliberately small:
 * - `save` persists the FULL text verbatim under `<root>/<id>.txt` (temp file
 *   then rename, best-effort fsync) and returns the id and character count.
 * - `read` validates the id against `[a-f0-9]{16,64}`, resolves it under the
 *   root, and returns at most `SPILL_READ_MAX_CHARS` (16 KiB) per call. A
 *   caller can never turn an id into an arbitrary path.
 * - The model-facing preview is a bounded head+tail window plus one
 *   `[[SPILL id=… chars=…]]` marker and one `spill_read` instruction line.
 *
 * Spill files are local trusted data (they are tool output, not secrets), but
 * the marker never carries a filesystem path. Retention is opt-in and
 * age-based: `stats()` inspects the store, `prune()` deletes old regular
 * `<id>.txt` files, and the server can enable a startup prune. The root itself
 * must be a missing path (created lazily) or a real directory: a symlink or
 * junction root is refused at every entry point, before a scan or write. (A
 * same-user swap of the root during an in-flight pass is outside that check.)
 * Artifact scans use `lstat`, so a planted symlink below a safe root is never
 * followed either.
 *
 * Everything here is dependency-free (Node built-ins only) and fail-soft at
 * the call site: `save` rejects on a real storage failure and the harness falls
 * back to its existing clipped result. Inspection is fail-soft for a missing
 * root (an empty store) and every read path refuses an unsafe root; pruning
 * counts one failed unlink instead of aborting the pass.
 */
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

/** Default inline budget for a plain-text tool result (characters). */
export const SPILL_DEFAULT_MAX_INLINE_CHARS = 20_000;

/** Hard cap on one `read` chunk (16 KiB), matching the MCP output budget. */
export const SPILL_READ_MAX_CHARS = 16 * 1024;

/**
 * Hard cap on the artifact size a read will inspect. Tool output can be large,
 * but a planted or corrupted artifact must not make `spill_read` allocate or
 * scan an unbounded file. Saves are not capped; an artifact above this bound is
 * simply unreadable through `spill_read` and fails closed.
 */
export const SPILL_READ_MAX_ARTIFACT_BYTES = 64 * 1024 * 1024;

/** A spill id is random lowercase hex; anything else is rejected before use. */
export const SPILL_ID_PATTERN = /^[a-f0-9]{16,64}$/;

/**
 * One valid on-disk artifact name: a validated id plus `.txt`. Retention
 * scans use this exact shape; temp files, malformed ids and directories are
 * never candidates.
 */
export const SPILL_FILE_PATTERN = /^[a-f0-9]{16,64}\.txt$/;

/**
 * One in-progress save's temp file name (`.tmp-<id>`); `prune` may remove a
 * stale one after the cutoff, but it is never counted as a valid artifact.
 */
export const SPILL_TEMP_PATTERN = /^\.tmp-[a-f0-9]{16,64}$/;

/**
 * Raised when the configured spill root is not a missing path or a real
 * directory: a symlink/junction root could redirect scans outside the store,
 * so save/read reject and stats/prune throw instead of following it.
 */
export class SpillRootUnsafeError extends Error {
  readonly root: string;

  constructor(root: string, detail: string) {
    super(`spill root is not a safe directory: ${root} (${detail})`);
    this.name = "SpillRootUnsafeError";
    this.root = root;
  }
}

/** Marker that replaces an oversized result's body in the model context. */
export const SPILL_MARKER_PREFIX = "[[SPILL id=";

/** The built-in retrieval tool's model-facing name. */
export const SPILL_READ_TOOL_NAME = "spill_read";

/**
 * One sentence for the tool catalogue. Deliberately one line so the
 * `## Available tools` prompt section stays compact.
 */
export const SPILL_READ_TOOL_DESCRIPTION =
  "Read a chunk of a spilled tool result by id (offset and max_chars are characters; chunks are capped at 16 KiB).";

/**
 * Model-facing JSON Schema for `spill_read`. The id is the only required
 * field; offset defaults to 0 and max_chars to the configured read budget.
 */
export const SPILL_READ_TOOL_PARAMETERS: Record<string, unknown> = {
  type: "object",
  properties: {
    id: {
      type: "string",
      description: "Spill id from a [[SPILL id=... chars=...]] marker.",
    },
    offset: {
      type: "integer",
      minimum: 0,
      default: 0,
      description: "Character offset to start reading from.",
    },
    max_chars: {
      type: "integer",
      minimum: 1,
      maximum: SPILL_READ_MAX_CHARS,
      default: SPILL_READ_MAX_CHARS,
      description: "Maximum characters to return (hard-capped at 16 KiB).",
    },
  },
  required: ["id"],
  additionalProperties: false,
};

/**
 * Descriptive save context. It is not part of the file name or access model
 * (the random id is the only handle); it exists so callers can describe a
 * spill for diagnostics and future retention policies without changing the
 * storage contract.
 */
export interface SpillContext {
  /** Session that produced the result. */
  session?: string;
  /** Tool whose result was spilled. */
  tool?: string;
  /** Model-issued tool call id, when known. */
  callId?: string;
  /** Short label such as `result`. */
  label?: string;
}

/** The harness-facing spill configuration. */
export interface SpillOptions {
  /** Private spill directory, created lazily on the first save. */
  root: string;
  /** Inline budget; results at or under it are returned unchanged. Default 20,000. */
  maxInlineChars?: number;
  /** Requested read chunk size; capped by {@link SPILL_READ_MAX_CHARS}. Default 16 KiB. */
  maxReadChars?: number;
}

/** One saved spill artifact. */
export interface SavedSpill {
  /** Opaque random id (`[a-f0-9]{16,64}`). */
  id: string;
  /** Absolute path of the saved text file (never exposed in a model marker). */
  path: string;
  /** Length of the saved text in UTF-16 code units (the same unit `read` slices). */
  chars: number;
}

/** Options for one `SpillStore.read` call. */
export interface SpillReadOptions {
  /** Character offset; negative/non-finite values clamp to 0. */
  offset?: number;
  /** Requested chunk size; clamped to 1..{@link SPILL_READ_MAX_CHARS}. */
  maxChars?: number;
}

/** One bounded read chunk plus enough metadata to continue. */
export interface SpillChunk {
  id: string;
  /** The requested slice (at most {@link SPILL_READ_MAX_CHARS} characters). */
  text: string;
  /** Effective character offset of `text` in the full artifact. */
  offset: number;
  /** Offset to pass to the next `read` call; equals `offset + text.length`. */
  nextOffset: number;
  /** Total characters in the full artifact. */
  totalChars: number;
  /** True when `nextOffset >= totalChars`. */
  eof: boolean;
}

/** Aggregate size of the store's valid artifacts. */
export interface SpillStats {
  /** Regular files whose names match {@link SPILL_FILE_PATTERN}. */
  files: number;
  /** Sum of those files' sizes in bytes. */
  bytes: number;
}

/** Options for {@link SpillStore.prune}. */
export interface SpillPruneOptions {
  /**
   * Age threshold in milliseconds. Must be a positive finite number; a
   * non-positive/non-finite value is rejected instead of deleting everything.
   */
  olderThanMs: number;
  /** Clock override for tests (epoch milliseconds). Defaults to `Date.now()`. */
  now?: number;
  /** Report the same counts without deleting anything. */
  dryRun?: boolean;
}

/** Result of one {@link SpillStore.prune} pass. */
export interface SpillPruneResult {
  /** Valid artifact files removed (or, on a dry run, that would be removed). */
  removed: number;
  /** Valid artifacts kept (mtime >= the cutoff, unlink failures, dry-run survivors). */
  kept: number;
  /** Bytes removed (or, on a dry run, that would be removed). */
  bytes: number;
  /** Files whose unlink failed for a reason other than ENOENT (artifacts or temp files). */
  failed: number;
  /** Valid artifacts present before the pass. */
  filesBefore: number;
  /** Valid artifacts expected after the pass (`filesBefore - removed`). */
  filesAfter: number;
  /** Stale `.tmp-*` files removed (or, on a dry run, that would be removed). */
  tempsRemoved: number;
  /** Bytes of stale `.tmp-*` files removed (or, on a dry run, that would be). */
  tempBytes: number;
  /** True for a dry run (nothing was unlinked). */
  dryRun: boolean;
  /** One line per failed unlink (already counted in `failed`). */
  errors: string[];
}

/** Result of {@link spillPreview}. */
export interface SpillPreview {
  /** The bounded model-facing text (the original text when nothing spilled). */
  text: string;
  /** True when a spill file was written and the marker appended. */
  spilled: boolean;
  /** The saved artifact, or null when the text stayed inline. */
  saved: SavedSpill | null;
}

/** Options for {@link spillPreview}; `root` belongs to the store, not here. */
export interface SpillPreviewOptions {
  maxInlineChars?: number;
  maxReadChars?: number;
}

/** Clamp a positive integer setting to its default when absent/invalid. */
function positiveInt(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number.NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

/** Effective inline budget. */
export function spillInlineBudget(options: SpillPreviewOptions = {}): number {
  return positiveInt(options.maxInlineChars, SPILL_DEFAULT_MAX_INLINE_CHARS);
}

/** Effective read chunk size, hard-capped at {@link SPILL_READ_MAX_CHARS}. */
export function spillReadBudget(options: SpillPreviewOptions = {}): number {
  return Math.min(positiveInt(options.maxReadChars, SPILL_READ_MAX_CHARS), SPILL_READ_MAX_CHARS);
}

/** Validate an id and return it; throws on anything that is not random hex. */
export function assertSpillId(id: unknown): string {
  if (typeof id !== "string" || !SPILL_ID_PATTERN.test(id)) {
    throw new Error("invalid spill id (expected 16-64 lowercase hex characters)");
  }
  return id;
}

const SPILL_MARKER_PATTERN = /\[\[SPILL id=[a-f0-9]{16,64} chars=\d+\]\]/;

/**
 * True when a string carries a syntactically complete spill marker. This is a
 * shape check only: model-controlled text can forge the shape, so callers must
 * never treat it as proof that an artifact exists or use it to bypass bounds.
 */
export function isSpilledText(text: string): boolean {
  return SPILL_MARKER_PATTERN.test(text);
}

/** The model-facing marker for one saved artifact. Carries no path. */
export function spillMarker(id: string, chars: number): string {
  return `[[SPILL id=${id} chars=${chars}]]`;
}

/** The single instruction line that follows a spill preview. */
export function spillInstruction(id: string, maxReadChars: number): string {
  return `Full output saved; read it in chunks with spill_read {"id":"${id}","offset":0,"max_chars":${maxReadChars}}.`;
}

/**
 * Save an oversized text and return a bounded preview plus the marker and one
 * instruction line. Text at or under the budget is returned untouched (no
 * file, no marker), so small results stay byte-identical. Storage failures
 * reject; the caller decides how to fall back.
 */
export async function spillPreview(
  text: string,
  store: SpillStore,
  context: SpillContext = {},
  options: SpillPreviewOptions = {},
): Promise<SpillPreview> {
  const maxInline = spillInlineBudget(options);
  if (text.length <= maxInline) return { text, spilled: false, saved: null };
  const saved = await store.save(text, context);
  const marker = spillMarker(saved.id, saved.chars);
  const instruction = spillInstruction(saved.id, spillReadBudget(options));
  // Reserve room for the marker + instruction so the model-facing result stays
  // near the configured budget instead of budget + metadata.
  const overhead = marker.length + instruction.length + 5; // joins + gap newline
  const previewBudget = Math.max(1, maxInline - overhead);
  const headLen = Math.ceil(previewBudget / 2);
  const tailLen = Math.floor(previewBudget / 2);
  // Head then tail; the marker below is the explicit sign that the middle was
  // omitted and the full text is on disk.
  const preview = text.slice(0, headLen) + "\n" + text.slice(text.length - tailLen);
  return {
    text: `${preview}\n\n${marker}\n${instruction}`,
    spilled: true,
    saved,
  };
}

/**
 * Render one `spill_read` chunk. A full (non-truncated) read is returned as
 * the artifact text alone so callers can inspect it byte-for-byte; a partial
 * read gets a header and, when more remains, one continuation line.
 */
export function formatSpillRead(chunk: SpillChunk, maxReadChars: number = SPILL_READ_MAX_CHARS): string {
  if (chunk.totalChars === 0) return "(empty spill)";
  if (chunk.offset === 0 && chunk.eof) return chunk.text;
  const header =
    `[[SPILL_READ id=${chunk.id} offset=${chunk.offset} ` +
    `next=${chunk.nextOffset} total=${chunk.totalChars}]]`;
  if (chunk.eof) return `${header}\n${chunk.text}`;
  return (
    `${header}\n${chunk.text}\n\n` +
    `Continue with spill_read {"id":"${chunk.id}","offset":${chunk.nextOffset},"max_chars":${maxReadChars}}.`
  );
}

/**
 * One private directory of spill files. The store is intentionally stateless:
 * every read validates the id and resolves it under the configured root, so a
 * model can never supply a path. The root must be a missing path (created
 * lazily) or a real directory; a symlink/junction root is refused before any
 * scan or write. `stats`/`prune` scan only validated `<id>.txt` names with
 * `lstat`, so a symlink below the root is never counted, followed or deleted.
 */
export class SpillStore {
  /** Absolute private root. Files are created lazily on the first save. */
  readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  /**
   * The root is safe only when it does not exist yet (a future save creates
   * it) or is an existing real directory. `lstat` rejects a symlink/junction
   * root (Windows junctions report as symbolic links), and a plain file,
   * device or socket root is refused too.
   */
  private assertSafeRoot(): void {
    let entry: fs.Stats;
    try {
      entry = fs.lstatSync(this.root);
    } catch (exc) {
      const code = (exc as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return;
      throw new SpillRootUnsafeError(
        this.root,
        `cannot inspect it: ${exc instanceof Error ? exc.message : String(exc)}`,
      );
    }
    if (entry.isSymbolicLink()) {
      throw new SpillRootUnsafeError(this.root, "it is a symbolic link or junction");
    }
    if (!entry.isDirectory()) {
      throw new SpillRootUnsafeError(this.root, "it is not a directory");
    }
  }

  /** Resolve a validated id to its file path, refusing anything outside the root. */
  private filePath(id: string): string {
    const valid = assertSpillId(id);
    const file = path.resolve(this.root, `${valid}.txt`);
    const prefix = this.root.endsWith(path.sep) ? this.root : `${this.root}${path.sep}`;
    if (!file.startsWith(prefix)) {
      throw new Error("invalid spill path");
    }
    return file;
  }

  /**
   * Persist `text` verbatim under a fresh random id. Rejects when the root is
   * unsafe (a symlink/junction, file or uninspectable path). Writes a temp file
   * with owner-only permissions, best-effort fsyncs it, then renames it into
   * place. Rejects on a real storage failure (the harness then clips as before).
   */
  async save(text: string, context: SpillContext = {}): Promise<SavedSpill> {
    void context; // descriptive only; the random id is the storage handle
    const content = String(text);
    this.assertSafeRoot();
    await fs.promises.mkdir(this.root, { recursive: true, mode: 0o700 });
    // Re-check after creation: mkdir can succeed through a link planted in a
    // race, and every write must land in a real directory.
    this.assertSafeRoot();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const id = randomBytes(16).toString("hex");
      const target = this.filePath(id);
      const temp = path.join(this.root, `.tmp-${id}`);
      try {
        if (fs.existsSync(target)) continue;
        const handle = await fs.promises.open(temp, "wx", 0o600);
        try {
          await handle.writeFile(content, "utf8");
          // The rename below is the durability point for the file's name; the
          // fsync is best-effort because some filesystems reject it.
          await handle.sync().catch(() => undefined);
        } finally {
          await handle.close();
        }
        await fs.promises.rename(temp, target);
        return { id, path: target, chars: content.length };
      } catch (exc) {
        await fs.promises.rm(temp, { force: true }).catch(() => undefined);
        if ((exc as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw exc;
      }
    }
    throw new Error("could not allocate a unique spill id");
  }

  /**
   * Read one bounded chunk from a saved artifact. Validates the id, clamps the
   * offset and chunk size, and returns the total/next offsets for continuation.
   */
  async read(id: string, options: SpillReadOptions = {}): Promise<SpillChunk> {
    const valid = assertSpillId(id);
    this.assertSafeRoot();
    const file = this.filePath(valid);
    const entry = fs.lstatSync(file);
    if (entry.isSymbolicLink()) throw new Error("spill artifact must not be a symbolic link");
    if (!entry.isFile()) throw new Error("spill artifact is not a regular file");
    if (entry.size > SPILL_READ_MAX_ARTIFACT_BYTES) {
      throw new Error("spill artifact exceeds the maximum readable size");
    }
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
    const handle = await fs.promises.open(file, flags);
    try {
      const opened = await handle.stat();
      if (!opened.isFile()) throw new Error("spill artifact is not a regular file");
      if (opened.size > SPILL_READ_MAX_ARTIFACT_BYTES) {
        throw new Error("spill artifact exceeds the maximum readable size");
      }
      const buffer = Buffer.alloc(opened.size);
      let bytesRead = 0;
      while (bytesRead < buffer.length) {
        const chunk = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
        if (chunk.bytesRead === 0) break;
        bytesRead += chunk.bytesRead;
      }
      const full = buffer.subarray(0, bytesRead).toString("utf8");
      const totalChars = full.length;
      const rawOffset = Number(options.offset ?? 0);
      const requestedOffset = Math.min(
        totalChars,
        Number.isFinite(rawOffset) ? Math.max(0, Math.trunc(rawOffset)) : 0,
      );
      const requested = options.maxChars === undefined ? SPILL_READ_MAX_CHARS : options.maxChars;
      const maxChars = Math.min(
        SPILL_READ_MAX_CHARS,
        Math.max(1, Number.isFinite(Number(requested)) ? Math.trunc(Number(requested)) : SPILL_READ_MAX_CHARS),
      );
      const requestedEnd = Math.min(totalChars, requestedOffset + maxChars);
      const offset =
        requestedOffset > 0 &&
        requestedOffset < totalChars &&
        /[\uDC00-\uDFFF]/.test(full[requestedOffset]!) &&
        /[\uD800-\uDBFF]/.test(full[requestedOffset - 1]!)
          ? requestedOffset - 1
          : requestedOffset;
      const end =
        requestedEnd > offset &&
        requestedEnd < totalChars &&
        /[\uD800-\uDBFF]/.test(full[requestedEnd - 1]!) &&
        /[\uDC00-\uDFFF]/.test(full[requestedEnd]!)
          ? requestedEnd - 1
          : requestedEnd;
      return {
        id: valid,
        text: full.slice(offset, end),
        offset,
        nextOffset: end,
        totalChars,
        eof: end >= totalChars,
      };
    } finally {
      await handle.close();
    }
  }

  /**
   * Count the store's valid artifacts and their total size. Only regular files
   * named `<valid-id>.txt` count: symlinks are never followed, temp files and
   * malformed names are ignored, and a missing root is an empty store (zeros,
   * never an error). An existing root that is a symlink/junction or not a real
   * directory throws `SpillRootUnsafeError`.
   */
  stats(): SpillStats {
    this.assertSafeRoot();
    let names: string[];
    try {
      names = fs.readdirSync(this.root);
    } catch {
      return { files: 0, bytes: 0 };
    }
    let files = 0;
    let bytes = 0;
    for (const name of names) {
      if (!SPILL_FILE_PATTERN.test(name)) continue;
      const file = path.join(this.root, name);
      let entry: fs.Stats;
      try {
        // lstat, not stat: a planted symlink must not be followed or counted.
        entry = fs.lstatSync(file);
      } catch {
        continue;
      }
      if (!entry.isFile()) continue;
      files += 1;
      bytes += entry.size;
    }
    return { files, bytes };
  }

  /**
   * Delete valid artifacts whose mtime is strictly older than
   * `now - olderThanMs`, plus stale `.tmp-*` save files of the same age. Only
   * regular `<valid-id>.txt` files count as artifacts and only regular
   * `.tmp-<id>` names are temp candidates: symlinks, directories and malformed
   * names are skipped, and every path is rebuilt from a validated id inside the
   * root. A dry run reports the same counts without deleting. A failed unlink
   * is counted in `failed`/`errors`; it never aborts the pass. A missing root
   * is an empty store; an existing root that is a symlink/junction or not a
   * real directory throws `SpillRootUnsafeError` (destructive paths fail
   * closed).
   */
  prune(options: SpillPruneOptions): SpillPruneResult {
    if (
      typeof options.olderThanMs !== "number" ||
      !Number.isFinite(options.olderThanMs) ||
      options.olderThanMs <= 0
    ) {
      throw new Error("olderThanMs must be a positive finite number");
    }
    this.assertSafeRoot();
    const now =
      typeof options.now === "number" && Number.isFinite(options.now)
        ? options.now
        : Date.now();
    const cutoff = now - options.olderThanMs;
    const dryRun = options.dryRun === true;
    const result: SpillPruneResult = {
      removed: 0,
      kept: 0,
      bytes: 0,
      failed: 0,
      filesBefore: 0,
      filesAfter: 0,
      tempsRemoved: 0,
      tempBytes: 0,
      dryRun,
      errors: [],
    };
    let names: string[];
    try {
      names = fs.readdirSync(this.root);
    } catch {
      return result;
    }
    for (const name of names) {
      if (SPILL_TEMP_PATTERN.test(name)) {
        // A crashed save can leave `.tmp-<id>` behind. It is not an artifact
        // (never counted in filesBefore/filesAfter), but once it is older than
        // the cutoff it is safe to remove with the same age rule.
        const temp = path.join(this.root, name);
        let entry: fs.Stats;
        try {
          entry = fs.lstatSync(temp);
        } catch {
          continue;
        }
        if (!entry.isFile() || entry.mtimeMs >= cutoff) continue;
        if (dryRun) {
          result.tempsRemoved += 1;
          result.tempBytes += entry.size;
          continue;
        }
        try {
          fs.unlinkSync(temp);
        } catch (exc) {
          if ((exc as NodeJS.ErrnoException).code === "ENOENT") {
            result.tempsRemoved += 1;
            result.tempBytes += entry.size;
            continue;
          }
          result.failed += 1;
          result.errors.push(
            `could not delete ${temp}: ${exc instanceof Error ? exc.message : String(exc)}`,
          );
          continue;
        }
        result.tempsRemoved += 1;
        result.tempBytes += entry.size;
        continue;
      }
      if (!SPILL_FILE_PATTERN.test(name)) continue;
      const id = name.slice(0, -".txt".length);
      let file: string;
      try {
        file = this.filePath(id);
      } catch {
        continue;
      }
      let entry: fs.Stats;
      try {
        entry = fs.lstatSync(file);
      } catch {
        continue;
      }
      // Directories, symlinks (lstat never follows them), sockets and every
      // other non-regular entry are not artifacts and are never touched.
      if (!entry.isFile()) continue;
      result.filesBefore += 1;
      if (entry.mtimeMs >= cutoff) {
        result.kept += 1;
        continue;
      }
      if (dryRun) {
        result.removed += 1;
        result.bytes += entry.size;
        continue;
      }
      try {
        fs.unlinkSync(file);
      } catch (exc) {
        // A concurrent pass may have removed it already: the goal holds.
        if ((exc as NodeJS.ErrnoException).code === "ENOENT") {
          result.removed += 1;
          result.bytes += entry.size;
          continue;
        }
        result.failed += 1;
        result.kept += 1;
        result.errors.push(
          `could not delete ${file}: ${exc instanceof Error ? exc.message : String(exc)}`,
        );
        continue;
      }
      result.removed += 1;
      result.bytes += entry.size;
    }
    result.filesAfter = result.filesBefore - result.removed;
    return result;
  }
}
