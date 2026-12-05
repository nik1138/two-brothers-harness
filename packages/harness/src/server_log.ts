import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Serve log writer (BE-R3 slice).
 * Extracted from server.ts without behavior change.
 */

const SERVE_LOG_LINE_LIMIT = 4096;
export const SERVE_LOG_ROTATE_BYTES = 10 * 1024 * 1024;

function clipServeLogString(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const suffix = `...[clipped ${value.length - maxChars} chars]`;
  if (maxChars <= 0) return suffix.slice(0, Math.max(0, SERVE_LOG_LINE_LIMIT));
  const keep = Math.max(0, maxChars - suffix.length);
  return value.slice(0, keep) + suffix;
}

function serializeServeLogLine(event: Record<string, unknown>): string {
  const serialize = (value: Record<string, unknown>): string => JSON.stringify(value);
  let line = serialize(event);
  if (line.length <= SERVE_LOG_LINE_LIMIT) return line;
  const limits = [512, 256, 128, 64, 32, 16, 8, 0];
  for (const limit of limits) {
    const clipped: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(event)) {
      clipped[key] = typeof value === "string" ? clipServeLogString(value, limit) : value;
    }
    line = serialize(clipped);
    if (line.length <= SERVE_LOG_LINE_LIMIT) return line;
  }
  const minimal = {
    ts: typeof event.ts === "string" ? event.ts : new Date().toISOString(),
    event: typeof event.event === "string" ? clipServeLogString(event.event, 64) : "log_error",
    message: "serve log line exceeded limit and was clipped",
  };
  line = serialize(minimal);
  return line.length <= SERVE_LOG_LINE_LIMIT ? line : line.slice(0, SERVE_LOG_LINE_LIMIT);
}

export interface ServeLogWriterOptions {
  rotateBytes?: number;
}

export class ServeLogWriter {
  private readonly filePath: string;
  private failed = false;

  constructor(filePath: string, options: ServeLogWriterOptions = {}) {
    const rotateBytes = options.rotateBytes ?? SERVE_LOG_ROTATE_BYTES;
    const resolved = path.resolve(filePath);
    const st = fs.statSync(resolved, { throwIfNoEntry: false });
    if (st?.isDirectory()) {
      throw new Error(`serve log path is a directory: ${filePath}`);
    }
    if (st?.isFile() && st.size >= rotateBytes) {
      this.rotate(resolved);
    }
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const fd = fs.openSync(resolved, "a");
    fs.closeSync(fd);
    this.filePath = resolved;
  }

  private rotate(resolved: string): void {
    const rotated = `${resolved}.1`;
    try {
      fs.rmSync(rotated, { force: true });
      fs.renameSync(resolved, rotated);
    } catch (exc) {
      const message = exc instanceof Error ? exc.message : String(exc);
      console.warn(
        `[two-brothers] serve log rotation failed, appending to original: ${message}`,
      );
    }
  }

  write(event: Record<string, unknown>): void {
    if (this.failed) return;
    const ts = new Date().toISOString();
    const { ts: _ignoredTs, ...rest } = event;
    const line = serializeServeLogLine({ ts, ...rest });
    try {
      fs.appendFileSync(this.filePath, line + "\n", "utf-8");
    } catch (exc) {
      this.failed = true;
      const message = exc instanceof Error ? exc.message : String(exc);
      console.warn(`[two-brothers] serve log write failed: ${message}`);
      try {
        const errLine = serializeServeLogLine({
          ts: new Date().toISOString(),
          event: "log_error",
          message,
        });
        fs.appendFileSync(this.filePath, errLine + "\n", "utf-8");
      } catch {
        // The log path is unusable; stderr warning above is the fail-soft signal.
      }
    }
  }
}
