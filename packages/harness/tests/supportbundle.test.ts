import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

import { buildSupportBundle, formatSupportBundleResult, writeSupportBundle } from "../src/supportbundle.ts";

const tempDirs: string[] = [];

after(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // best effort cleanup
    }
  }
});

function mkTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + "\n", "utf-8");
}

function writeText(filePath: string, value: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, value, "utf-8");
}

describe("support bundle", () => {
  it("builds a read-only local bundle without leaking secrets or session payloads", async () => {
    const root = mkTempDir("supportbundle-");
    const sessionsDir = path.join(root, "sessions");
    const apiKey = "sk-secret-APIKEY-12345";
    const token = "tok-secret-TOKEN-67890";
    const secret = "super-secret-SECRET-abcdef";
    const nestedSecret = "nested-secret-NESTED-99999";
    const password = "password-PASSWORD-qwerty";
    const encryptedBlob = "dpapi1:encrypted-BLOB-should-not-leak";
    const taskText = "DISTINCTIVE-TASK-TEXT-do-not-leak-into-bundle";
    const promptText = "DISTINCTIVE-PROMPT-TEXT-do-not-leak";
    const toolOutput = "DISTINCTIVE-TOOL-OUTPUT-do-not-leak";

    writeJson(path.join(sessionsDir, "settings.json"), {
      provider: "openai",
      base_url: "https://api.example.com/v1",
      api_key: apiKey,
      token,
      secret,
      password,
      nested: {
        secret: nestedSecret,
        token: "nested-token-ALSO-SECRET",
        api_key: "nested-api-key-ALSO-SECRET",
      },
      encrypted: encryptedBlob,
      roles: {
        senior: {
          provider: "openai",
          kind: "openai-compatible",
          model: "gpt-test-senior",
          base_url: "https://senior.example.com/v1",
          api_key: "sk-senior-SECRET-111",
          provider_ref: "openai",
        },
        junior: {
          provider: "openai",
          kind: "openai-compatible",
          model: "gpt-test-junior",
          base_url: "https://junior.example.com/v1",
          api_key_env: "OPENAI_API_KEY",
        },
      },
      compaction: { threshold_chars: 120000, keep_recent_chars: 20000 },
      approval_policy: "prompt",
    });

    writeText(
      path.join(sessionsDir, "sample.jsonl"),
      [
        JSON.stringify({ seq: 1, from: "user", to: "senior", kind: "task", payload: { text: taskText, prompt: promptText } }),
        JSON.stringify({ seq: 2, from: "senior", to: "junior", kind: "message", payload: { text: "delegation", tool_output: toolOutput } }),
      ].join("\n") + "\n",
    );

    const previousEnv = process.env.TWO_BROTHERS_TEST_SECRET;
    process.env.TWO_BROTHERS_TEST_SECRET = "ENV-VALUE-SHOULD-NOT-LEAK";
    try {
      const bundle = await buildSupportBundle({
        cwd: root,
        sessionsDir,
        env: process.env,
        home: root,
      });

      const bytes = JSON.stringify(bundle);
      for (const forbidden of [
        apiKey,
        token,
        secret,
        nestedSecret,
        password,
        encryptedBlob,
        taskText,
        promptText,
        toolOutput,
        "sk-senior-SECRET-111",
        "nested-token-ALSO-SECRET",
        "nested-api-key-ALSO-SECRET",
        "ENV-VALUE-SHOULD-NOT-LEAK",
        "https://api.example.com/v1",
        "https://senior.example.com/v1",
        "https://junior.example.com/v1",
      ]) {
        assert.equal(bytes.includes(forbidden), false, `bundle leaked ${forbidden}`);
      }

      assert.equal(bundle.sessions_dir, path.resolve(sessionsDir));
      assert.equal(bundle.layout.sessions_dir_exists, true);
      assert.equal(typeof bundle.generated_at, "string");
      assert.equal(bundle.package.name, "@two-brothers/harness");
      assert.equal(typeof bundle.package.version, "string");
      assert.equal(bundle.runtime.node, process.version);
      assert.equal(bundle.runtime.platform, process.platform);
      assert.equal(bundle.runtime.arch, process.arch);

      const checkIds = bundle.doctor_local.checks.map((check) => check.id);
      for (const id of ["sessions-integrity", "storage", "writer-lock", "roles", "web-assets", "plugins", "tui-keys"]) {
        assert.equal(checkIds.includes(id), true, `missing local check ${id}`);
      }
      assert.equal(checkIds.includes("endpoint"), false, "endpoint/network check must not run");

      assert.equal(bundle.settings.present, true);
      assert.equal(bundle.settings.provider, "openai");
      assert.equal(bundle.settings.base_url_configured, true);
      assert.equal(bundle.settings.api_key_configured, true);
      assert.equal(bundle.settings.approval_policy, "prompt");
      assert.equal(bundle.settings.roles?.senior?.model, "gpt-test-senior");
      assert.equal(bundle.settings.roles?.senior?.provider_ref, "openai");
      assert.equal(bundle.settings.roles?.junior?.model, "gpt-test-junior");
      assert.equal(bundle.settings.roles?.junior?.api_key_configured, false);

      assert.equal(bundle.env.two_brothers_names.includes("TWO_BROTHERS_TEST_SECRET"), true);
      assert.equal("missing" in bundle.storage, false);

      // Read-only: building the bundle must not create files inside sessionsDir beyond what the test created.
      const files = fs.readdirSync(sessionsDir).sort();
      assert.deepEqual(files, ["sample.jsonl", "settings.json"]);
    } finally {
      if (previousEnv === undefined) delete process.env.TWO_BROTHERS_TEST_SECRET;
      else process.env.TWO_BROTHERS_TEST_SECRET = previousEnv;
    }
  });

  it("works with a missing store and does not create the sessions dir", async () => {
    const root = mkTempDir("supportbundle-missing-");
    const sessionsDir = path.join(root, "missing-sessions");
    assert.equal(fs.existsSync(sessionsDir), false);

    const bundle = await buildSupportBundle({
      cwd: root,
      sessionsDir,
      env: {},
      home: root,
    });

    assert.equal(bundle.layout.sessions_dir_exists, false);
    assert.equal("missing" in bundle.storage && bundle.storage.missing === true, true);
    assert.equal(bundle.settings.present, false);
    assert.equal(fs.existsSync(sessionsDir), false, "support bundle must not create sessions dir");
  });

  it("does not overwrite a pre-existing same-second default name and produces distinct sequential files", async () => {
    const root = mkTempDir("supportbundle-race-");
    const sessionsDir = path.join(root, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const fixedNow = new Date("2026-06-01T12:34:56.000Z");
    const defaultPath = path.join(root, "two-brothers-support-20260601-123456.json");
    fs.writeFileSync(defaultPath, "PREEXISTING\n", "utf-8");

    const first = await writeSupportBundle({
      cwd: root,
      sessionsDir,
      env: {},
      home: root,
      now: () => fixedNow,
    });
    assert.equal(first.path, path.join(root, "two-brothers-support-20260601-123456-1.json"));
    assert.equal(fs.readFileSync(defaultPath, "utf-8"), "PREEXISTING\n");

    const second = await writeSupportBundle({
      cwd: root,
      sessionsDir,
      env: {},
      home: root,
      now: () => fixedNow,
    });
    assert.equal(second.path, path.join(root, "two-brothers-support-20260601-123456-2.json"));
    assert.notEqual(first.path, second.path);
    assert.equal(fs.existsSync(first.path), true);
    assert.equal(fs.existsSync(second.path), true);
  });

  it("writes bundles atomically, respects --out/--force, and defaults naming with -1 collisions", async () => {
    const root = mkTempDir("supportbundle-write-");
    const sessionsDir = path.join(root, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });

    const fixedNow = new Date("2026-06-01T12:34:56.000Z");
    const first = await writeSupportBundle({
      cwd: root,
      sessionsDir,
      env: {},
      home: root,
      now: () => fixedNow,
    });
    assert.equal(first.path, path.join(root, "two-brothers-support-20260601-123456.json"));
    assert.equal(fs.existsSync(first.path), true);
    assert.equal(first.bytes, fs.statSync(first.path).size);
    const human = formatSupportBundleResult(first).join("\n");
    assert.match(human, /wrote support bundle:/);
    assert.match(human, /review before sharing: the bundle contains local diagnostics and configuration metadata/);

    const second = await writeSupportBundle({
      cwd: root,
      sessionsDir,
      env: {},
      home: root,
      now: () => fixedNow,
    });
    assert.equal(second.path, path.join(root, "two-brothers-support-20260601-123456-1.json"));

    const out = path.join(root, "out", "bundle.json");
    const third = await writeSupportBundle({
      cwd: root,
      sessionsDir,
      env: {},
      home: root,
      now: () => fixedNow,
      out,
    });
    assert.equal(third.path, path.resolve(out));
    await assert.rejects(
      () => writeSupportBundle({ cwd: root, sessionsDir, env: {}, home: root, now: () => fixedNow, out }),
      /already exists/,
    );

    const forced = await writeSupportBundle({
      cwd: root,
      sessionsDir,
      env: {},
      home: root,
      now: () => fixedNow,
      out,
      force: true,
    });
    assert.equal(forced.path, path.resolve(out));

    const tmpFiles = fs.readdirSync(path.dirname(out)).filter((name) => name.includes(".tmp-"));
    assert.deepEqual(tmpFiles, [], "atomic write should not leave temp files behind");

    assert.deepEqual({ path: forced.path, bytes: forced.bytes }, { path: forced.path, bytes: forced.bytes });
    assert.equal(formatSupportBundleResult(forced).join("\n").includes(`(${forced.bytes} bytes)`), true);
  });

  it("reports absent writer lock as unlocked with state none", async () => {
    const root = mkTempDir("supportbundle-lock-none-");
    const sessionsDir = path.join(root, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });

    const bundle = await buildSupportBundle({
      cwd: root,
      sessionsDir,
      env: {},
      home: root,
      isProcessAlive: () => {
        throw new Error("isProcessAlive must not be called when no lock is present");
      },
    });

    assert.deepEqual(bundle.writer_lock, { locked: false, state: "none" });
  });

  it("reports live, stale, and unknown writer locks without acquiring or mutating the lock", async () => {
    const root = mkTempDir("supportbundle-lock-state-");
    const sessionsDir = path.join(root, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const lockPath = path.join(sessionsDir, ".writer.json");
    const lock = { owner: "serve", pid: 4242, created: "2026-01-01T00:00:00.000Z" };
    writeJson(lockPath, lock);
    const before = fs.readFileSync(lockPath, "utf-8");

    const live = await buildSupportBundle({
      cwd: root,
      sessionsDir,
      env: {},
      home: root,
      isProcessAlive: (pid) => {
        assert.equal(pid, 4242);
        return true;
      },
    });
    assert.deepEqual(live.writer_lock, {
      locked: true,
      state: "live",
      owner: "serve",
      pid: 4242,
      created: "2026-01-01T00:00:00.000Z",
    });

    const stale = await buildSupportBundle({
      cwd: root,
      sessionsDir,
      env: {},
      home: root,
      isProcessAlive: (pid) => {
        assert.equal(pid, 4242);
        return false;
      },
    });
    assert.deepEqual(stale.writer_lock, {
      locked: true,
      state: "stale",
      owner: "serve",
      pid: 4242,
      created: "2026-01-01T00:00:00.000Z",
    });

    const unknown = await buildSupportBundle({
      cwd: root,
      sessionsDir,
      env: {},
      home: root,
      isProcessAlive: (pid) => {
        assert.equal(pid, 4242);
        return "unknown";
      },
    });
    assert.deepEqual(unknown.writer_lock, {
      locked: true,
      state: "unknown",
      owner: "serve",
      pid: 4242,
      created: "2026-01-01T00:00:00.000Z",
    });

    const after = fs.readFileSync(lockPath, "utf-8");
    assert.equal(after, before, "support bundle must not mutate the writer lock");
    assert.deepEqual(fs.readdirSync(sessionsDir).sort(), [".writer.json"]);
  });
});
