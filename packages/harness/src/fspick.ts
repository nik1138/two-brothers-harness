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
  /** Exit code(s) that mean the user dismissed the dialog. */
  cancelExitCodes: number[];
  /** macOS reports a cancel on stderr; match it when present. */
  cancelStderr?: RegExp;
  /** zenity/kdialog cancel cleanly (no stderr); stderr means a real failure. */
  cancelWhenStderrEmpty?: boolean;
}

const DEFAULT_TIMEOUT_MS = 240_000;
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

/**
 * C# helper compiled at runtime with Add-Type. The folder dialog itself is a
 * `#32770` top-level window created by this PowerShell process; when the
 * process is spawned by the local server it is a background process with no
 * foreground rights, so the dialog can open behind a fullscreen/always-on-top
 * app and never become the foreground window (Windows refuses
 * SetForegroundWindow for a background process).
 *
 * A background thread therefore watches for the real, visible, titled `#32770`
 * of this process and re-asserts WS_EX_TOPMOST on it until the same handle has
 * been promoted several ticks: SetWindowPos(HWND_TOPMOST) puts it above every
 * normal window, BringWindowToTop raises it, and SetForegroundWindow (with an
 * Alt nudge + AttachThreadInput fallback) is best-effort keyboard focus. The
 * thread is bounded and never blocked on the modal dialog; the dialog remains
 * usable if the helper failed to compile (PowerShell keeps `$promote` false).
 */
const WIN32_PROMOTE_CS = `using System;
using System.Text;
using System.Threading;
using System.Runtime.InteropServices;
public static class PickDialogWin {
  private delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] private static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  private static volatile bool stopped;
  private static int nudges;
  private static IntPtr Find(uint pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      uint p;
      GetWindowThreadProcessId(h, out p);
      if (p != pid || !IsWindowVisible(h)) return true;
      var cls = new StringBuilder(64);
      GetClassName(h, cls, 64);
      if (cls.ToString() != "#32770") return true;
      var txt = new StringBuilder(256);
      GetWindowText(h, txt, 256);
      if (txt.Length == 0) return true;
      found = h;
      return false;
    }, IntPtr.Zero);
    return found;
  }
  private static bool Promote(IntPtr h) {
    ShowWindow(h, 9);
    bool topmost = SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
    BringWindowToTop(h);
    if (!SetForegroundWindow(h) && nudges < 2) {
      nudges++;
      keybd_event(0x12, 0, 0, UIntPtr.Zero);
      keybd_event(0x12, 0, 2, UIntPtr.Zero);
      SetForegroundWindow(h);
    }
    if (GetForegroundWindow() != h) {
      IntPtr current = GetForegroundWindow();
      uint foregroundPid = 0;
      // GetWindowThreadProcessId returns the thread id and writes the process
      // id through the out parameter: fetch the thread here, never the PID.
      uint foregroundThread = 0;
      if (current != IntPtr.Zero) foregroundThread = GetWindowThreadProcessId(current, out foregroundPid);
      uint me = GetCurrentThreadId();
      if (foregroundThread != 0 && foregroundThread != me) {
        // The window whose foreground rights we need is this promoter thread,
        // so attach *it* to the foreground thread (not the dialog thread):
        // AttachThreadInput only links the two queues it names.
        bool attached = AttachThreadInput(me, foregroundThread, true);
        try {
          BringWindowToTop(h);
          SetForegroundWindow(h);
        } finally {
          if (attached) AttachThreadInput(me, foregroundThread, false);
        }
      }
    }
    return topmost && IsWindowVisible(h) && IsWindow(h);
  }
  public static void Start(uint pid, int maxTicks) {
    stopped = false;
    nudges = 0;
    var t = new Thread(delegate() {
      IntPtr last = IntPtr.Zero;
      int stable = 0;
      for (int i = 0; i < maxTicks && !stopped; i++) {
        IntPtr h = Find(pid);
        if (h != IntPtr.Zero) {
          bool ok = Promote(h);
          if (h == last) stable++; else stable = 1;
          last = h;
          if (ok && stable >= 4) break;
        } else {
          last = IntPtr.Zero;
          stable = 0;
        }
        Thread.Sleep(120);
      }
    });
    t.IsBackground = true;
    t.Start();
  }
  public static void Stop() { stopped = true; }
}`;

function win32Script(): string {
  // Read the initial path from env, never interpolate into the script.
  // No owner form: the dialog is a normal top-level window; the runtime
  // promoter makes it topmost and tries to give it keyboard focus.
  const promoteAddType =
    "try { Add-Type -TypeDefinition @'\n" +
    WIN32_PROMOTE_CS +
    "\n'@ -ErrorAction Stop; $promote = $true } catch { }";
  return [
    "Add-Type -AssemblyName System.Windows.Forms",
    "$d = New-Object System.Windows.Forms.FolderBrowserDialog",
    "$d.ShowNewFolderButton = $true",
    "$d.Description = 'Select a workspace folder'",
    "$init = $env:TB_PICK_INITIAL",
    "if ($init -and (Test-Path -LiteralPath $init -PathType Container)) { $d.SelectedPath = $init }",
    "$promote = $false",
    promoteAddType,
    // Bounded: ~12 s of ticks, stopping after the same dialog handle has been
    // promoted four times. The WS_EX_TOPMOST flag persists after it stops.
    "if ($promote) { [PickDialogWin]::Start([uint32][System.Diagnostics.Process]::GetCurrentProcess().Id, 100) }",
    "$r = $d.ShowDialog()",
    "if ($promote) { [PickDialogWin]::Stop() }",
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
        cancelExitCodes: [2],
      },
    ];
  }

  if (platform === "darwin") {
    // A path with control characters cannot be embedded safely in the
    // AppleScript source; omit the (optional) default location instead.
    const safeInitial =
      initial && !/[\u0000-\u001f\u007f]/.test(initial) ? initial : undefined;
    const lines = ['set chosenFolder to choose folder with prompt "Select a workspace folder"'];
    if (safeInitial) {
      lines[0] =
        'set chosenFolder to choose folder with prompt "Select a workspace folder" ' +
        `default location (POSIX file "${escapeAppleScriptString(safeInitial)}")`;
    }
    lines.push("POSIX path of chosenFolder");
    const script = lines.join("\n");
    return [
      {
        command: "osascript",
        args: ["-e", script],
        cancelExitCodes: [1],
        cancelStderr: /user cancel|\(-128\)/i,
      },
    ];
  }

  if (platform === "linux") {
    const zenityArgs = ["--file-selection", "--directory", "--title=Select a workspace folder"];
    if (initial) zenityArgs.push(`--filename=${initial}${initial.endsWith("/") ? "" : "/"}`);
    const kdialogArgs = ["--getexistingdirectory", initial ?? process.cwd(), "--title", "Select a workspace folder"];
    return [
      { command: "zenity", args: zenityArgs, cancelExitCodes: [1], cancelWhenStderrEmpty: true },
      { command: "kdialog", args: kdialogArgs, cancelExitCodes: [1], cancelWhenStderrEmpty: true },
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
  /** The caller's AbortSignal fired: this is a cancellation, not a timeout. */
  cancelled: boolean;
}

function spawnCapture(
  spawnImpl: SpawnLike,
  command: PickCommand,
  timeoutMs: number,
  abortSignal?: AbortSignal,
): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let child: ChildProcess | null = null;
    let timer: NodeJS.Timeout | null = null;
    let killTimer: NodeJS.Timeout | null = null;
    let settleTimer: NodeJS.Timeout | null = null;
    let onAbort: (() => void) | null = null;

    const clearTimers = (): void => {
      if (timer !== null) clearTimeout(timer);
      if (killTimer !== null) clearTimeout(killTimer);
      if (settleTimer !== null) clearTimeout(settleTimer);
      timer = null;
      killTimer = null;
      settleTimer = null;
    };

    const detachAbort = (): void => {
      if (onAbort !== null && abortSignal !== undefined) {
        abortSignal.removeEventListener("abort", onAbort);
      }
      onAbort = null;
    };

    const finish = (result: RunResult): void => {
      if (settled) return;
      settled = true;
      clearTimers();
      detachAbort();
      resolve(result);
    };

    const result = (
      code: number | null,
      signal: NodeJS.Signals | null,
      error?: NodeJS.ErrnoException,
    ): RunResult => ({
      code,
      signal,
      stdout,
      stderr,
      ...(error === undefined ? {} : { error }),
      timedOut,
      cancelled,
    });

    // Keep these timers referenced until finish() clears them: on Node 22 an
    // unref'd fallback cannot keep the loop alive for children without real OS
    // handles, letting timeout/abort settlement be cancelled before it fires.
    /** SIGTERM now, SIGKILL when the child ignores it (~2 s), like the timeout path. */
    const killChild = (): void => {
      try {
        child?.kill();
      } catch {
        // Best effort: never leave the child running.
      }
      killTimer = setTimeout(() => {
        try {
          child?.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 2_000);
    };

    /**
     * A killed child can, in principle, never emit `close` (stuck stdio or a
     * hostile fake). Settle the promise anyway so the endpoint's single-flight
     * guard is released instead of wedging until restart.
     */
    const settleFallback = (): void => {
      settleTimer = setTimeout(() => {
        finish(result(null, null));
      }, 3_000);
    };

    /** Abort: mark the run cancelled, kill the dialog, settle bounded. */
    const beginCancel = (): void => {
      if (settled || timedOut || cancelled) return;
      cancelled = true;
      // The caller already gave up on this dialog; the 4-minute timeout is moot.
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      killChild();
      // A synchronous close (hostile fake) may already have settled us.
      if (settled) return;
      settleFallback();
    };

    try {
      child = spawnImpl(command.command, command.args, {
        windowsHide: true,
        env: { ...process.env, ...(command.env ?? {}) },
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      finish(result(null, null, err as NodeJS.ErrnoException));
      return;
    }
    const spawned = child;

    spawned.stdout?.on("data", (chunk: Buffer | string) => {
      if (stdoutBytes >= OUTPUT_CAP_BYTES) return;
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      stdoutBytes += Buffer.byteLength(text, "utf8");
      stdout += text;
      if (stdoutBytes > OUTPUT_CAP_BYTES) {
        stdout = Buffer.from(stdout, "utf8").subarray(0, OUTPUT_CAP_BYTES).toString("utf8");
      }
    });
    spawned.stderr?.on("data", (chunk: Buffer | string) => {
      if (stderrBytes >= OUTPUT_CAP_BYTES) return;
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      stderrBytes += Buffer.byteLength(text, "utf8");
      stderr += text;
      if (stderrBytes > OUTPUT_CAP_BYTES) {
        stderr = Buffer.from(stderr, "utf8").subarray(0, OUTPUT_CAP_BYTES).toString("utf8");
      }
    });

    timer = setTimeout(() => {
      if (settled || cancelled) return;
      timedOut = true;
      killChild();
      if (settled) return;
      settleFallback();
    }, timeoutMs);

    spawned.once("error", (err) => {
      finish(result(null, null, err as NodeJS.ErrnoException));
    });

    spawned.once("close", (code, signal) => {
      finish(result(code, signal));
    });

    if (abortSignal !== undefined) {
      if (abortSignal.aborted) {
        // The signal was already aborted between the entry check and here.
        beginCancel();
      } else {
        onAbort = beginCancel;
        abortSignal.addEventListener("abort", onAbort, { once: true });
      }
    }
  });
}

function isEnoent(err: NodeJS.ErrnoException | undefined): boolean {
  return err?.code === "ENOENT";
}

export async function pickDirectory(options?: {
  initialPath?: string;
  timeoutMs?: number;
  /** Cancels the OS dialog (the HTTP route aborts it for `.../cancel`). */
  signal?: AbortSignal;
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
  const signal = options?.signal;

  // An already-cancelled request never opens (or falls back to another) dialog.
  if (signal?.aborted) return { cancelled: true };

  const initial = validInitialPath(options?.initialPath);
  const commands = pickDirectoryCommands(platform, initial);
  if (commands.length === 0) {
    throw new PickDirectoryError("unsupported", "the system folder dialog is not available on this platform");
  }

  let sawEnoent = false;
  let lastFailure = "";

  for (let i = 0; i < commands.length; i++) {
    if (signal?.aborted) return { cancelled: true };
    const command = commands[i];
    const result = await spawnCapture(spawnImpl, command, timeoutMs, signal);

    // Cancellation is an operator action, never a timeout or a failure.
    if (result.cancelled) return { cancelled: true };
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
      const code = result.code ?? -1;
      if (command.cancelExitCodes.includes(code)) {
        if (command.cancelStderr !== undefined) {
          if (command.cancelStderr.test(result.stderr)) return { cancelled: true };
          throw new PickDirectoryError(
            "failed",
            boundedMessage(
              result.stderr.trim() ||
                `${command.command} exited ${code} without a cancellation signal`,
            ),
          );
        }
        if (command.cancelWhenStderrEmpty === true) {
          if (result.stderr.trim() === "") return { cancelled: true };
          throw new PickDirectoryError(
            "failed",
            boundedMessage(result.stderr.trim()),
          );
        }
        return { cancelled: true };
      }
      throw new PickDirectoryError(
        "failed",
        boundedMessage(
          result.stderr.trim() || `${command.command} exited ${code}`,
        ),
      );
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
