import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { pickDirectory, pickDirectoryCommands } from "../src/fspick.ts";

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
