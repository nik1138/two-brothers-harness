import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { getEventListeners } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { pickDirectory, PickDirectoryError, pickDirectoryCommands } from "../src/fspick.ts";

/** Minimal ChildProcess double: optional stdout/stderr, exit code, or ENOENT. */
function fakeChild(options: {
  stdout?: string;
  stderr?: string;
  code?: number;
  enoent?: boolean;
  neverClose?: boolean;
  /** Shared log of kill signals; a bare kill() records "SIGTERM". */
  killSignals?: string[];
  /** Close like a cooperative process when killed. */
  closesOnKill?: boolean;
} = {}) {
  type Handler = (...args: any[]) => void;
  const handlers: Record<string, Handler> = {};
  const child: any = {
    stdout: {
      on(event: string, cb: (chunk: Buffer) => void) {
        if (event === "data" && options.stdout) {
          queueMicrotask(() => cb(Buffer.from(options.stdout!, "utf8")));
        }
      },
    },
    stderr: {
      on(event: string, cb: (chunk: Buffer) => void) {
        if (event === "data" && options.stderr) {
          queueMicrotask(() => cb(Buffer.from(options.stderr!, "utf8")));
        }
      },
    },
    once(event: string, cb: Handler) {
      handlers[event] = cb;
      if (event === "error" && options.enoent) {
        queueMicrotask(() => cb(Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" })));
      }
      if (event === "close" && !options.enoent && !options.neverClose) {
        queueMicrotask(() => cb(options.code ?? 0, null));
      }
      return child;
    },
    kill(signal?: string) {
      options.killSignals?.push(signal ?? "SIGTERM");
      if (options.closesOnKill && handlers.close) {
        queueMicrotask(() => handlers.close!(null, signal ?? "SIGTERM"));
      }
      return true;
    },
  };
  return child;
}


test("pickDirectoryCommands: win32 promotes the real dialog instead of an offscreen owner", () => {
  const cmds = pickDirectoryCommands("win32", "C:\\Users\\alice\\workspace");
  assert.equal(cmds.length, 1);
  const cmd = cmds[0];
  assert.equal(cmd.args.length, 6, "the script must stay one -Command argument");
  const script = cmd.args[5] ?? "";
  // The dialog is still the real WinForms picker with New Folder support.
  assert.match(script, /FolderBrowserDialog/);
  assert.match(script, /ShowNewFolderButton\s*=\s*\$true/);
  // The regression: an offscreen/topmost owner form was not enough - the
  // dialog opened behind a fullscreen app with no foreground rights. The
  // picker now promotes the dialog window itself.
  assert.doesNotMatch(script, /New-Object System\.Windows\.Forms\.Form/);
  assert.match(script, /\$d\.ShowDialog\(\)/);
  assert.match(script, /EnumWindows/);
  assert.match(script, /#32770/);
  assert.match(script, /IsWindowVisible/);
  assert.match(script, /SetWindowPos\(h, new IntPtr\(-1\)/);
  assert.match(script, /BringWindowToTop/);
  assert.match(script, /SetForegroundWindow/);
  assert.match(script, /AttachThreadInput/);
  assert.match(script, /GetCurrentProcess\(\)\.Id/);
  // Compile + promotion contract (behavior, not a pinned call line).
  assert.match(script, /Add-Type -TypeDefinition @'/);
  assert.match(script, /\$promote = \$false/);
  assert.match(script, /\$promote = \$true/);
  assert.match(
    script,
    /::Start\(\[uint32\]\[System\.Diagnostics\.Process\]::GetCurrentProcess\(\)\.Id, 100\)/,
    "the promoter must be bounded by one fixed tick budget",
  );
  // GetWindowThreadProcessId returns the thread id and writes the PID through
  // the out parameter: the fallback must attach the promoter thread using the
  // returned id, not the PID and not the dialog thread.
  assert.match(script, /foregroundThread = GetWindowThreadProcessId\(current, out foregroundPid\)/);
  assert.match(script, /AttachThreadInput\(me, foregroundThread, true\)/);
  assert.doesNotMatch(script, /GetWindowThreadProcessId\(current, out foregroundThread\)/);
  assert.doesNotMatch(script, /SetFocus\(/);
});

test(
  "pickDirectoryCommands: win32 promoter compiles with Add-Type",
  { skip: process.platform !== "win32" ? "Windows-only PowerShell Add-Type probe" : false },
  () => {
    const script = pickDirectoryCommands("win32")[0]?.args[5] ?? "";
    const match = script.match(/Add-Type -TypeDefinition @'([\s\S]*?)'@ -ErrorAction Stop/);
    assert.ok(match, "the promoter must be embedded in a non-expandable here-string");
    const probe =
      "$promote = $false; try { Add-Type -TypeDefinition @'\n" +
      (match as RegExpMatchArray)[1] +
      "\n'@ -ErrorAction Stop; $promote = $true } catch { [Console]::Error.Write($_) }; [Console]::Out.Write('promote=' + $promote)";
    const result = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-STA", "-NonInteractive", "-Command", probe],
      { encoding: "utf8", timeout: 60_000, windowsHide: true },
    );
    assert.equal(result.status, 0, result.stderr || String(result.error));
    assert.match(result.stdout, /promote=True/);
  },
);

test("pickDirectoryCommands: win32 uses FolderBrowserDialog with env initial path", () => {
  const initial = "C:\\Users\\alice\\workspace";
  const cmds = pickDirectoryCommands("win32", initial);
  assert.equal(cmds.length, 1);
  const [cmd] = cmds;
  assert.equal(cmd.command, "powershell.exe");
  assert.deepEqual(cmd.args.slice(0, 4), ["-NoProfile", "-STA", "-WindowStyle", "Hidden"]);
  assert.equal(cmd.args[4], "-Command");
  const script = cmd.args[5] ?? "";
  assert.match(script, /FolderBrowserDialog/);
  assert.match(script, /ShowNewFolderButton\s*=\s*\$true/);
  assert.match(script, /TB_PICK_INITIAL/);
  assert.doesNotMatch(script, /alice/);
  assert.deepEqual(cmd.env, { TB_PICK_INITIAL: initial });
});

test("pickDirectoryCommands: win32 omits env when no initial path", () => {
  const cmds = pickDirectoryCommands("win32");
  assert.equal(cmds.length, 1);
  assert.deepEqual(cmds[0].env, {});
  assert.doesNotMatch(cmds[0].args[5] ?? "", /C:\\\\/);
});

test("pickDirectoryCommands: darwin uses osascript with escaped default location", () => {
  const initial = '/Users/alice/My "Folder"\\tmp';
  const cmds = pickDirectoryCommands("darwin", initial);
  assert.equal(cmds.length, 1);
  const [cmd] = cmds;
  assert.equal(cmd.command, "osascript");
  assert.equal(cmd.args[0], "-e");
  const script = cmd.args[1] ?? "";
  assert.match(script, /choose folder with prompt "Select a workspace folder"/);
  assert.match(script, /default location \(POSIX file "/);
  assert.match(script, /POSIX path of/);
  // Escaped for AppleScript string: backslash and quote.
  assert.match(script, /My \\"Folder\\"\\\\tmp/);
});

test("pickDirectoryCommands: darwin without initial path has no default location", () => {
  const cmds = pickDirectoryCommands("darwin");
  assert.equal(cmds.length, 1);
  const script = cmds[0].args[1] ?? "";
  assert.match(script, /choose folder/);
  assert.doesNotMatch(script, /default location/);
});

test("pickDirectoryCommands: linux returns zenity then kdialog", () => {
  const initial = "/home/alice/projects";
  const cmds = pickDirectoryCommands("linux", initial);
  assert.equal(cmds.length, 2);
  assert.equal(cmds[0].command, "zenity");
  assert.ok(cmds[0].args.includes("--file-selection"));
  assert.ok(cmds[0].args.includes("--directory"));
  assert.ok(cmds[0].args.some((a) => a.startsWith("--filename=") && a.includes(initial)));
  assert.equal(cmds[1].command, "kdialog");
  assert.deepEqual(cmds[1].args.slice(0, 2), ["--getexistingdirectory", initial]);
});

test("pickDirectoryCommands: unknown platform returns empty array", () => {
  assert.deepEqual(pickDirectoryCommands("freebsd" as NodeJS.Platform), []);
  assert.deepEqual(pickDirectoryCommands("aix" as NodeJS.Platform), []);
});

test("pickDirectory distinguishes cancel from a failed dialog", async () => {
  const existing = fs.mkdtempSync(path.join(os.tmpdir(), "tb-fspick-"));
  try {
    const winCancel = await pickDirectory({
      deps: {
        platform: "win32",
        spawn: (() => fakeChild({ code: 2 })) as any,
      },
    });
    assert.deepEqual(winCancel, { cancelled: true });

    await assert.rejects(
      pickDirectory({
        deps: {
          platform: "win32",
          spawn: (() => fakeChild({ code: 1, stderr: "dialog exploded" })) as any,
        },
      }),
      (err: unknown) =>
        err instanceof PickDirectoryError &&
        err.code === "failed" &&
        /dialog exploded/.test(err.message),
    );

    const macCancel = await pickDirectory({
      deps: {
        platform: "darwin",
        spawn: (() => fakeChild({ code: 1, stderr: "execution error: User canceled. (-128)" })) as any,
      },
    });
    assert.deepEqual(macCancel, { cancelled: true });

    await assert.rejects(
      pickDirectory({
        deps: {
          platform: "darwin",
          spawn: (() => fakeChild({ code: 1, stderr: "osascript failed" })) as any,
        },
      }),
      (err: unknown) => err instanceof PickDirectoryError && err.code === "failed",
    );

    await assert.rejects(
      pickDirectory({
        deps: { platform: "win32", spawn: (() => fakeChild({ code: 0 })) as any },
      }),
      (err: unknown) =>
        err instanceof PickDirectoryError &&
        err.code === "failed" &&
        /returned no path/.test(err.message),
    );

    const filePath = path.join(existing, "not-a-dir.txt");
    fs.writeFileSync(filePath, "x", "utf8");
    await assert.rejects(
      pickDirectory({
        deps: {
          platform: "win32",
          spawn: (() => fakeChild({ code: 0, stdout: filePath })) as any,
        },
      }),
      (err: unknown) =>
        err instanceof PickDirectoryError &&
        err.code === "failed" &&
        /not a directory/.test(err.message),
    );
  } finally {
    fs.rmSync(existing, { recursive: true, force: true });
  }
});

test("pickDirectory falls back to kdialog when zenity is missing", async () => {
  let call = 0;
  const existing = fs.mkdtempSync(path.join(os.tmpdir(), "tb-fspick-"));
  try {
    const result = await pickDirectory({
      deps: {
        platform: "linux",
        spawn: (() => {
          call += 1;
          return call === 1 ? fakeChild({ enoent: true }) : fakeChild({ code: 0, stdout: existing });
        }) as any,
      },
    });
    assert.deepEqual(result, { path: path.resolve(existing) });
    assert.equal(call, 2);
  } finally {
    fs.rmSync(existing, { recursive: true, force: true });
  }
});

test("pickDirectory settles with a timeout even when the child never closes", async () => {
  const started = Date.now();
  await assert.rejects(
    pickDirectory({
      timeoutMs: 20,
      deps: {
        platform: "win32",
        spawn: (() => fakeChild({ neverClose: true })) as any,
      },
    }),
    (err: unknown) => err instanceof PickDirectoryError && err.code === "timeout",
  );
  // The 3 s post-kill settle fallback bounds this; a wedged child must not
  // leave the endpoint's single-flight guard held forever.
  assert.ok(Date.now() - started < 8000, "timeout settlement is bounded");
});

test("pickDirectory: abort cancels an open dialog and kills the child", async () => {
  const controller = new AbortController();
  const killSignals: string[] = [];
  let spawned = 0;
  const pending = pickDirectory({
    // Far above the test's patience: only the abort may settle this.
    timeoutMs: 60_000,
    signal: controller.signal,
    deps: {
      platform: "win32",
      spawn: (() => {
        spawned += 1;
        return fakeChild({ neverClose: true, closesOnKill: true, killSignals });
      }) as any,
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(spawned, 1, "the dialog must have spawned before the abort");
  const started = Date.now();
  controller.abort();
  // A cancellation is a normal outcome, never a PickDirectoryError.
  const outcome = await pending;
  assert.deepEqual(outcome, { cancelled: true });
  assert.deepEqual(killSignals, ["SIGTERM"], "abort terminates the dialog process");
  assert.ok(Date.now() - started < 2_000, "abort settles promptly instead of waiting for the timeout");
});

test("pickDirectory: an already-aborted signal returns cancelled without spawning", async () => {
  const controller = new AbortController();
  controller.abort();
  let spawned = 0;
  const outcome = await pickDirectory({
    signal: controller.signal,
    deps: {
      platform: "win32",
      spawn: (() => {
        spawned += 1;
        return fakeChild({ code: 0 });
      }) as any,
    },
  });
  assert.deepEqual(outcome, { cancelled: true });
  assert.equal(spawned, 0, "an already-cancelled pick must not open a dialog");
});

test("pickDirectory: abort of a wedged child settles bounded and escalates to SIGKILL", async () => {
  const controller = new AbortController();
  const killSignals: string[] = [];
  const pending = pickDirectory({
    timeoutMs: 60_000,
    signal: controller.signal,
    deps: {
      platform: "win32",
      // Never closes by itself: only the settle fallback can release the guard.
      spawn: (() => fakeChild({ neverClose: true, killSignals })) as any,
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  const started = Date.now();
  controller.abort();
  const outcome = await pending;
  const elapsed = Date.now() - started;
  assert.deepEqual(outcome, { cancelled: true });
  assert.deepEqual(killSignals, ["SIGTERM", "SIGKILL"], "a stubborn dialog is escalated to SIGKILL");
  assert.ok(elapsed >= 2_000 && elapsed < 8_000, `abort settlement is bounded (${elapsed} ms)`);
});

test("pickDirectory: abort listeners are removed on every settlement path", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-fspick-"));
  try {
    const success = new AbortController();
    const picked = await pickDirectory({
      signal: success.signal,
      deps: {
        platform: "win32",
        spawn: (() => fakeChild({ code: 0, stdout: root })) as any,
      },
    });
    assert.deepEqual(picked, { path: path.resolve(root) });
    assert.equal(
      getEventListeners(success.signal, "abort").length,
      0,
      "the success path removes the abort listener",
    );

    const cancelled = new AbortController();
    const pending = pickDirectory({
      timeoutMs: 60_000,
      signal: cancelled.signal,
      deps: {
        platform: "win32",
        spawn: (() => fakeChild({ neverClose: true, closesOnKill: true })) as any,
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    cancelled.abort();
    assert.deepEqual(await pending, { cancelled: true });
    assert.equal(
      getEventListeners(cancelled.signal, "abort").length,
      0,
      "the abort path removes the abort listener",
    );

    const failed = new AbortController();
    await assert.rejects(
      pickDirectory({
        signal: failed.signal,
        deps: {
          platform: "win32",
          spawn: (() => fakeChild({ code: 1, stderr: "dialog exploded" })) as any,
        },
      }),
      (err: unknown) => err instanceof PickDirectoryError && err.code === "failed",
    );
    assert.equal(
      getEventListeners(failed.signal, "abort").length,
      0,
      "the failure path removes the abort listener",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("pickDirectory omits missing/invalid initial path and never fails", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-fspick-"));
  try {
    const existing = path.join(root, "exists");
    fs.mkdirSync(existing);
    const missing = path.join(root, "missing");
    const filePath = path.join(root, "file.txt");
    fs.writeFileSync(filePath, "x", "utf8");

    const calls: Array<{ command: string; args: string[]; env?: NodeJS.ProcessEnv }> = [];
    const fakeSpawn = ((command: string, args: readonly string[], options: any) => {
      calls.push({ command, args: [...args], env: options?.env });
      const stdout = {
        on(event: string, cb: (chunk: Buffer) => void) {
          if (event === "data") cb(Buffer.from(existing, "utf8"));
        },
      };
      const stderr = { on() {} };
      const child: any = {
        stdout,
        stderr,
        once(event: string, cb: (...args: any[]) => void) {
          if (event === "close") queueMicrotask(() => cb(0, null));
          return child;
        },
        kill() { return true; },
      };
      return child;
    }) as any;

    const resultMissing = await pickDirectory({
      initialPath: missing,
      deps: { platform: "win32", spawn: fakeSpawn },
    });
    assert.deepEqual(resultMissing, { path: path.resolve(existing) });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].env?.TB_PICK_INITIAL, undefined);

    calls.length = 0;
    const resultFile = await pickDirectory({
      initialPath: filePath,
      deps: { platform: "win32", spawn: fakeSpawn },
    });
    assert.deepEqual(resultFile, { path: path.resolve(existing) });
    assert.equal(calls[0].env?.TB_PICK_INITIAL, undefined);

    calls.length = 0;
    const resultReal = await pickDirectory({
      initialPath: existing,
      deps: { platform: "win32", spawn: fakeSpawn },
    });
    assert.deepEqual(resultReal, { path: path.resolve(existing) });
    assert.equal(calls[0].env?.TB_PICK_INITIAL, existing);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
