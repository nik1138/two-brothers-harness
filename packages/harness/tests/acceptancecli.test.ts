/**
 * Executable-acceptance CLI surfaces. Hermetic: the source CLI, mock provider,
 * temporary sessions store and the checked-in Node-only verifier fixture.
 *
 * Run with: node --test tests/acceptancecli.test.ts
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { main, type CliIO } from "../src/cli.ts";

const FIXTURE = fileURLToPath(new URL("./fixtures/acceptance-verifier.mjs", import.meta.url));
const CLI_ENV_KEYS = [
  "TWO_BROTHERS_ACCEPT_COMMAND",
  "TWO_BROTHERS_ACCEPT_TIMEOUT_MS",
  "TWO_BROTHERS_ACCEPT_REQUIRED",
  "TWO_BROTHERS_PROVIDER",
  "TWO_BROTHERS_MODE",
  "TWO_BROTHERS_JSON",
  "TWO_BROTHERS_SESSION_FILE",
  "TWO_BROTHERS_RESUME",
  "TWO_BROTHERS_STREAM_TOKENS",
  "TWO_BROTHERS_PLUGINS_DIR",
  "TWO_BROTHERS_SKILLS_DIR",
  "TWO_BROTHERS_COMMANDS_DIR",
  "TWO_BROTHERS_MCP_CONFIG",
] as const;

function command(mode: "pass" | "fail"): string {
  return JSON.stringify([process.execPath, FIXTURE, mode]);
}

function makeIO(): CliIO & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    log: (line) => out.push(line),
    error: (line) => err.push(line),
  };
}

async function withCliEnv(
  values: Partial<Record<(typeof CLI_ENV_KEYS)[number], string>>,
  fn: () => Promise<void>,
): Promise<void> {
  const saved = new Map<string, string | undefined>();
  for (const key of CLI_ENV_KEYS) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  Object.assign(process.env, values);
  try {
    await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function tmpdir(): { root: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-acceptance-cli-"));
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

async function runCli(
  root: string,
  flags: string[],
  env: Partial<Record<(typeof CLI_ENV_KEYS)[number], string>> = {},
): Promise<{ code: number; io: ReturnType<typeof makeIO> }> {
  const io = makeIO();
  let code = 0;
  await withCliEnv(env, async () => {
    code = await main(
      [
        "run",
        "Verify the acceptance surface",
        "--provider",
        "mock",
        "--mode",
        "work",
        "--max-rounds",
        "0",
        "--sessions-dir",
        root,
        ...flags,
      ],
      io,
    );
  });
  return { code, io };
}

function readEnvelopes(file: string): Array<Record<string, any>> {
  return fs
    .readFileSync(file, "utf-8")
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Record<string, any>);
}

test("CLI valid --accept-command parses, flag beats env, and a passing verifier exits 0", async () => {
  const dir = tmpdir();
  const settingsFile = path.join(dir.root, "settings.json");
  const before = JSON.stringify({
    version: 1,
    acceptance: { command: [process.execPath, FIXTURE, "fail"], timeout_ms: 30_000, required: true },
    unrelated: { keep: true },
  });
  fs.writeFileSync(settingsFile, before, "utf-8");
  try {
    const result = await runCli(
      dir.root,
      ["--accept-command", command("pass"), "--accept-timeout-ms", "10000", "--accept-required", "--json"],
      {
        TWO_BROTHERS_ACCEPT_COMMAND: command("fail"),
        TWO_BROTHERS_ACCEPT_TIMEOUT_MS: "1",
      },
    );
    assert.equal(result.code, 0, result.io.err.join("\n"));
    const output = JSON.parse(result.io.out.join("\n")) as Record<string, any>;
    assert.equal(output.acceptance.status, "passed");
    assert.deepEqual(
      output.acceptance.checks.map((check: { criterionIndex: number }) => check.criterionIndex),
      [0, 1],
    );
    assert.ok(output.decision.decision);
    assert.equal(fs.readFileSync(settingsFile, "utf-8"), before, "flag/env overlays must not persist");
  } finally {
    dir.cleanup();
  }
});

test("CLI acceptance env vars configure a passing run without being persisted", async () => {
  const dir = tmpdir();
  const settingsFile = path.join(dir.root, "settings.json");
  const before = JSON.stringify({ version: 1, unrelated: { keep: true } });
  fs.writeFileSync(settingsFile, before, "utf-8");
  try {
    const result = await runCli(dir.root, ["--json"], {
      TWO_BROTHERS_ACCEPT_COMMAND: command("pass"),
      TWO_BROTHERS_ACCEPT_TIMEOUT_MS: "10000",
      TWO_BROTHERS_ACCEPT_REQUIRED: "1",
    });
    assert.equal(result.code, 0, result.io.err.join("\n"));
    const output = JSON.parse(result.io.out.join("\n")) as Record<string, any>;
    assert.equal(output.acceptance.status, "passed");
    assert.equal(fs.readFileSync(settingsFile, "utf-8"), before, "env overlays must not persist");
  } finally {
    dir.cleanup();
  }
});

test("CLI invalid acceptance command, timeout and required values are usage errors", async () => {
  const cases: Array<{
    flags: string[];
    env?: Partial<Record<(typeof CLI_ENV_KEYS)[number], string>>;
    message: RegExp;
  }> = [
    { flags: ["--accept-command", "not-json"], message: /JSON argv array/ },
    { flags: ["--accept-command", "null"], message: /non-empty argv array/ },
    { flags: ["--accept-command", JSON.stringify("node")], message: /non-empty argv array/ },
    { flags: ["--accept-command", "[]"], message: /non-empty argv array/ },
    { flags: ["--accept-command", JSON.stringify(["node", 3])], message: /argument 1/ },
    { flags: ["--accept-command", JSON.stringify(["node", ""])], message: /argument 1/ },
    { flags: ["--accept-command", ""], message: /non-empty JSON argv array/ },
    { flags: ["--accept-timeout-ms", "0"], message: /positive integer/ },
    { flags: ["--accept-timeout-ms", "1.5"], message: /positive integer/ },
    { flags: ["--accept-timeout-ms", ""], message: /positive integer/ },
    { flags: [], env: { TWO_BROTHERS_ACCEPT_COMMAND: "" }, message: /non-empty JSON argv array/ },
    { flags: [], env: { TWO_BROTHERS_ACCEPT_TIMEOUT_MS: "" }, message: /positive integer/ },
    { flags: [], env: { TWO_BROTHERS_ACCEPT_REQUIRED: "" }, message: /must be a boolean/ },
    { flags: [], env: { TWO_BROTHERS_ACCEPT_REQUIRED: "maybe" }, message: /must be a boolean/ },
  ];
  const dir = tmpdir();
  try {
    for (const entry of cases) {
      const result = await runCli(dir.root, entry.flags, entry.env);
      assert.equal(
        result.code,
        2,
        `${JSON.stringify(entry.flags)} ${JSON.stringify(entry.env)}: ${result.io.err.join("\n")}`,
      );
      assert.match(result.io.err.join("\n"), /invalid acceptance configuration/);
      assert.match(result.io.err.join("\n"), entry.message);
      assert.deepEqual(result.io.out, [], "invalid configuration must not start a run");
    }
  } finally {
    dir.cleanup();
  }
});

test("CLI valid acceptance flags ignore invalid losing env values", async () => {
  const dir = tmpdir();
  try {
    const result = await runCli(
      dir.root,
      ["--accept-command", command("pass"), "--accept-timeout-ms", "10000", "--accept-required", "--json"],
      {
        TWO_BROTHERS_ACCEPT_COMMAND: "not-json",
        TWO_BROTHERS_ACCEPT_TIMEOUT_MS: "",
        TWO_BROTHERS_ACCEPT_REQUIRED: "maybe",
      },
    );
    assert.equal(result.code, 0, result.io.err.join("\n"));
    const output = JSON.parse(result.io.out.join("\n")) as Record<string, any>;
    assert.equal(output.acceptance.status, "passed");
    assert.ok(output.decision.decision);
  } finally {
    dir.cleanup();
  }
});

test("CLI failing verifier exits 1, reports acceptance, and persists review evidence", async () => {
  const dir = tmpdir();
  const sessionFile = path.join(dir.root, "acceptance.jsonl");
  try {
    const result = await runCli(dir.root, [
      "--accept-command",
      command("fail"),
      "--accept-required",
      "--session-file",
      sessionFile,
    ]);
    assert.equal(result.code, 1, result.io.err.join("\n"));
    assert.match(result.io.out.join("\n"), /acceptance: failed \(0\/2 checks passed\)/);
    assert.match(
      result.io.err.join("\n"),
      /work acceptance not passed \(failed\); decision withheld: missing artifact/,
    );
    const reviews = readEnvelopes(sessionFile).filter((event) => event.kind === "review");
    assert.equal(reviews.length, 1);
    assert.equal(reviews[0].payload.verdict, "revise");
    const points = reviews[0].payload.points as string[];
    assert.equal(points[0], "acceptance: failed (0/2 checks passed); missing artifact");
    assert.equal(points[1], "acceptance[0]: failed — missing artifact for criterion 0");
    assert.equal(points[2], "acceptance[1]: failed — missing artifact for criterion 1");
  } finally {
    dir.cleanup();
  }
});

test("CLI JSON output exposes the failed acceptance report and withheld decision", async () => {
  const dir = tmpdir();
  try {
    const result = await runCli(dir.root, [
      "--accept-command",
      command("fail"),
      "--accept-required",
      "--json",
    ]);
    assert.equal(result.code, 1, result.io.err.join("\n"));
    const output = JSON.parse(result.io.out.join("\n")) as Record<string, any>;
    assert.equal(output.acceptance.status, "failed");
    assert.equal(output.acceptance.reason, "missing artifact");
    assert.equal(output.acceptance.checks.length, 2);
    assert.deepEqual(output.decision, {});
    assert.ok(
      output.errors.includes(
        "work acceptance not passed (failed); decision withheld: missing artifact",
      ),
    );
  } finally {
    dir.cleanup();
  }
});
