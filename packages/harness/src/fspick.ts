/**
 * Native OS folder picker for local workspace selection.
 *
 * The dialog runs on the server host. The route that exposes it must be
 * loopback-only and bounded; this module is pure command construction plus a
 * small spawned-process runner with injectable dependencies for tests.
 */

import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export type PickDirectoryOutcome = { path: string } | { cancelled: true };

export type PickDirectoryErrorCode = "unsupported" | "invalid_initial" | "timeout" | "failed";

export class PickDirectoryError extends Error {
  readonly code: PickDirectoryErrorCode;

  constructor(code: PickDirectoryErrorCode, message: string) {
    super(message);
    this.name = "PickDirectoryError";
    this.code = code;
  }
}

export interface PickCommand {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

const DEFAULT_TIMEOUT_MS = 300_000;
const OUTPUT_CAP_BYTES = 8 * 1024;
const MESSAGE_CAP = 512;

function boundedMessage(value: string): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length <= MESSAGE_CAP) return clean;
  return clean.slice(0, MESSAGE_CAP) + "...";
}

function validInitialPath(initialPath: string | undefined): string | undefined {
  if (typeof initialPath !== "string") return undefined;
  const trimmed = initialPath.trim();
  if (!trimmed) return undefined;
  try {
    if (fs.statSync(trimmed).isDirectory()) return trimmed;
  } catch {
    // Stale or unreadable browse path: omit it rather than failing the picker.
  }
  return undefined;
}

function escapeAppleScriptString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function win32Script(): string {
  // Read the initial path from env, never interpolate into the script.
  return [
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -AssemblyName System.Drawing",
    "$d = New-Object System.Windows.Forms.FolderBrowserDialog",
    "$d.ShowNewFolderButton = $true",
    "$d.Description = 'Select a workspace folder'",
    "$init = $env:TB_PICK_INITIAL",
    "if ($init -and (Test-Path -LiteralPath $init -PathType Container)) { $d.SelectedPath = $init }",
    "$f = New-Object System.Windows.Forms.Form",
    "$f.TopMost = $true",
    "$f.ShowInTaskbar = $false",
    "$f.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedToolWindow",
    "$f.Size = New-Object System.Drawing.Size(1,1)",
    "$f.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual",
    "$f.Location = New-Object System.Drawing.Point(-32000,-32000)",
    "$f.Add_Shown({ $f.Activate() })",
    "$f.Show()",
    "$r = $d.ShowDialog($f)",
    "$f.Close()",
    "$f.Dispose()",
    "if ($r -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath); exit 0 }",
    "exit 2",
  ].join("; ");
}

/**
 * Pure command construction for the native folder picker. The initial path is
 * passed through environment/argv, never interpolated into executable script
 * text on Windows.
 */
export function pickDirectoryCommands(
  platform: NodeJS.Platform,
  initialPath?: string,
): PickCommand[] {
  const initial = typeof initialPath === "string" && initialPath.trim() ? initialPath.trim() : undefined;

  if (platform === "win32") {
    const env: Record<string, string> = {};
    if (initial) env.TB_PICK_INITIAL = initial;
    return [
      {
        command: "powershell.exe",
        args: ["-NoProfile", "-STA", "-WindowStyle", "Hidden", "-Command", win32Script()],
        env,
      },
    ];
  }

  if (platform === "darwin") {
    const lines = ['set chosenFolder to choose folder with prompt "Select a workspace folder"'];
    if (initial) {
      lines[0] =
        'set chosenFolder to choose folder with prompt "Select a workspace folder" ' +
        `default location (POSIX file "${escapeAppleScriptString(initial)}")`;
    }
    lines.push("POSIX path of chosenFolder");
    const script = lines.join("\n");
    return [{ command: "osascript", args: ["-e", script] }];
  }

  if (platform === "linux") {
    const zenityArgs = ["--file-selection", "--directory", "--title=Select a workspace folder"];
    if (initial) zenityArgs.push(`--filename=${initial}${initial.endsWith("/") ? "" : "/"}`);
    const kdialogArgs = ["--getexistingdirectory", initial ?? process.cwd(), "--title", "Select a workspace folder"];
    return [
      { command: "zenity", args: zenityArgs },
      { command: "kdialog", args: kdialogArgs },
    ];
  }

  return [];
}

interface SpawnLike {
  (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ): ChildProcess;
}

interface RunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  error?: NodeJS.ErrnoException;
  timedOut: boolean;
}

function spawnCapture(
  spawnImpl: SpawnLike,
  command: PickCommand,
  timeoutMs: number,
): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let settled = false;

    const finish = (result: RunResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    let child: ChildProcess;
    try {
      child = spawnImpl(command.command, command.args, {
        windowsHide: true,
        env: { ...process.env, ...(command.env ?? {}) },
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      finish({ code: null, signal: null, stdout: "", stderr: "", error, timedOut: false });
      return;
    }

    child.stdout?.on("data", (chunk: Buffer | string) => {
      if (stdoutBytes >= OUTPUT_CAP_BYTES) return;
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      stdoutBytes += Buffer.byteLength(text, "utf8");
      stdout += text;
      if (stdoutBytes > OUTPUT_CAP_BYTES) {
        stdout = Buffer.from(stdout, "utf8").subarray(0, OUTPUT_CAP_BYTES).toString("utf8");
      }
    });
    child.stderr?.on("data", (chunk: Buffer | string) => {
      if (stderrBytes >= OUTPUT_CAP_BYTES) return;
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      stderrBytes += Buffer.byteLength(text, "utf8");
      stderr += text;
      if (stderrBytes > OUTPUT_CAP_BYTES) {
        stderr = Buffer.from(stderr, "utf8").subarray(0, OUTPUT_CAP_BYTES).toString("utf8");
      }
    });

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        // Best effort: never leave the child running on timeout.
      }
      // Escalate on stubborn processes.
      const killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 2_000);
      (killTimer as unknown as { unref?: () => void }).unref?.();
    }, timeoutMs);
    (timer as unknown as { unref?: () => void }).unref?.();

    child.once("error", (err) => {
      clearTimeout(timer);
      finish({
        code: null,
        signal: null,
        stdout,
        stderr,
        error: err as NodeJS.ErrnoException,
        timedOut,
      });
    });

    child.once("close", (code, signal) => {
      clearTimeout(timer);
      finish({ code, signal, stdout, stderr, timedOut });
    });
  });
}

function isEnoent(err: NodeJS.ErrnoException | undefined): boolean {
  return err?.code === "ENOENT";
}

export async function pickDirectory(options?: {
  initialPath?: string;
  timeoutMs?: number;
  deps?: {
    platform?: NodeJS.Platform;
    spawn?: typeof import("node:child_process").spawn;
  };
}): Promise<PickDirectoryOutcome> {
  const platform = options?.deps?.platform ?? process.platform;
  const spawnImpl = (options?.deps?.spawn ?? nodeSpawn) as unknown as SpawnLike;
  const timeoutMs =
    typeof options?.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : DEFAULT_TIMEOUT_MS;

  const initial = validInitialPath(options?.initialPath);
  const commands = pickDirectoryCommands(platform, initial);
  if (commands.length === 0) {
    throw new PickDirectoryError("unsupported", "the system folder dialog is not available on this platform");
  }

  let sawEnoent = false;
  let lastFailure = "";

  for (let i = 0; i < commands.length; i++) {
    const command = commands[i];
    const result = await spawnCapture(spawnImpl, command, timeoutMs);

    if (result.timedOut) {
      throw new PickDirectoryError("timeout", "the system folder dialog timed out");
    }

    if (result.error) {
      if (isEnoent(result.error)) {
        sawEnoent = true;
        lastFailure = result.error.message;
        continue;
      }
      throw new PickDirectoryError(
        "failed",
        boundedMessage(result.error.message || "the system folder dialog failed"),
      );
    }

    if (result.code !== 0) {
      // Dialog cancel/non-zero exit is an explicit cancellation.
      return { cancelled: true };
    }

    const selected = result.stdout.trim();
    if (!selected) {
      throw new PickDirectoryError("failed", "the system folder dialog returned no path");
    }

    const resolved = path.resolve(selected);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved);
    } catch {
      throw new PickDirectoryError("failed", "the selected path is not a directory");
    }
    if (!stat.isDirectory()) {
      throw new PickDirectoryError("failed", "the selected path is not a directory");
    }
    return { path: resolved };
  }

  if (sawEnoent) {
    throw new PickDirectoryError(
      "unsupported",
      "the system folder dialog is not available on this platform",
    );
  }

  throw new PickDirectoryError(
    "failed",
    boundedMessage(lastFailure || "the system folder dialog failed"),
  );
}
