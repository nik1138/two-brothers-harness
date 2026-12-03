/**
 * Default data-directory path helpers.
 *
 * Pure path behavior, no IO. Run with: node --test tests/datadir.test.ts
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { DATA_DIR_NAME, dataDir, defaultSessionsDir } from "../src/datadir.ts";
import { sessionsDirForCli } from "../src/cli.ts";
import { createServer } from "../src/server.ts";

function tmpdir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "two-brothers-datadir-"));
}

function cleanup(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

test("datadir: DATA_DIR_NAME is literal .two_brothers", () => {
  assert.equal(DATA_DIR_NAME, ".two_brothers");
});

test("datadir: dataDir joins cwd and .two_brothers", () => {
  assert.equal(dataDir("/repo/project"), path.join("/repo/project", ".two_brothers"));
  assert.equal(
    dataDir(path.join("relative", "project")),
    path.join("relative", "project", ".two_brothers"),
  );
});

test("datadir: defaultSessionsDir nests sessions under .two_brothers", () => {
  assert.equal(
    defaultSessionsDir("/repo/project"),
    path.join("/repo/project", ".two_brothers", "sessions"),
  );
  const rel = path.join("relative", "project");
  assert.equal(
    defaultSessionsDir(rel),
    path.join(rel, ".two_brothers", "sessions"),
  );
});

test("datadir: helpers are pure path operations (absolute and relative cwd)", () => {
  const abs = path.resolve("some", "abs-root");
  assert.equal(path.isAbsolute(dataDir(abs)), true);
  assert.equal(path.isAbsolute(defaultSessionsDir(abs)), true);
  assert.equal(dataDir("rel-root"), path.join("rel-root", ".two_brothers"));
  assert.equal(
    defaultSessionsDir("rel-root"),
    path.join("rel-root", ".two_brothers", "sessions"),
  );
});

test("datadir: CLI sessions-dir default resolves to <cwd>/.two_brothers/sessions", () => {
  const prev = process.cwd();
  const dir = tmpdir();
  try {
    process.chdir(dir);
    assert.equal(
      sessionsDirForCli({}),
      path.resolve(defaultSessionsDir(process.cwd())),
    );
    const explicit = path.join(dir, "custom-sessions");
    assert.equal(
      sessionsDirForCli({ "sessions-dir": explicit }),
      path.resolve(explicit),
    );
  } finally {
    process.chdir(prev);
    cleanup(dir);
  }
});

test("datadir: createServer() default uses <cwd>/.two_brothers/sessions", async () => {
  const prev = process.cwd();
  const dir = tmpdir();
  try {
    process.chdir(dir);
    const handle = createServer();
    const expected = defaultSessionsDir(dir);
    assert.equal(fs.existsSync(expected), true);
    // The legacy flat sessions/ dir must not be created by default.
    assert.equal(fs.existsSync(path.join(dir, "sessions")), false);
    await handle.close();
  } finally {
    process.chdir(prev);
    cleanup(dir);
  }
});
