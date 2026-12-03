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

import { DATA_DIR_NAME, dataDir, defaultSessionsDir, legacySessionsDirNotice } from "../src/datadir.ts";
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

test("datadir: legacySessionsDirNotice fires when legacy exists and default is absent", () => {
  const dir = tmpdir();
  try {
    fs.mkdirSync(path.join(dir, "sessions"), { recursive: true });
    const notice = legacySessionsDirNotice(dir);
    assert.equal(typeof notice, "string");
    assert.match(String(notice), /legacy sessions directory/i);
    assert.match(String(notice), /New-Item -ItemType Directory -Force \.two_brothers; Move-Item sessions \.two_brothers\\sessions/);
    assert.match(String(notice), /mkdir -p \.two_brothers && mv sessions \.two_brothers\/sessions/);
    // No move/copy happened.
    assert.equal(fs.existsSync(path.join(dir, "sessions")), true);
    assert.equal(fs.existsSync(path.join(dir, ".two_brothers", "sessions")), false);
  } finally {
    cleanup(dir);
  }
});

test("datadir: legacySessionsDirNotice is once-per-process for the same cwd", () => {
  const dir = tmpdir();
  try {
    fs.mkdirSync(path.join(dir, "sessions"), { recursive: true });
    const first = legacySessionsDirNotice(dir);
    const second = legacySessionsDirNotice(dir);
    assert.equal(typeof first, "string");
    assert.equal(second, null);
  } finally {
    cleanup(dir);
  }
});

test("datadir: legacySessionsDirNotice returns null when default exists or legacy is absent", () => {
  const withDefault = tmpdir();
  const withoutLegacy = tmpdir();
  try {
    fs.mkdirSync(path.join(withDefault, "sessions"), { recursive: true });
    fs.mkdirSync(path.join(withDefault, ".two_brothers", "sessions"), { recursive: true });
    assert.equal(legacySessionsDirNotice(withDefault), null);

    fs.mkdirSync(path.join(withoutLegacy, ".two_brothers"), { recursive: true });
    assert.equal(legacySessionsDirNotice(withoutLegacy), null);
  } finally {
    cleanup(withDefault);
    cleanup(withoutLegacy);
  }
});

test("datadir: legacySessionsDirNotice is fail-soft", () => {
  const clean = tmpdir();
  try {
    // Empty/odd inputs must not throw; a clean cwd with no legacy sessions returns null.
    assert.equal(legacySessionsDirNotice(clean), null);
    assert.doesNotThrow(() => legacySessionsDirNotice("\0bad"));
  } finally {
    cleanup(clean);
  }
});
