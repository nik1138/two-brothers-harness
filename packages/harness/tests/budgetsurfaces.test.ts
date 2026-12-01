/**
 * Whole-run budget surfaces: config/env precedence, strict persistence, HTTP
 * validation/settings, and CLI/serve end-to-end cross-role enforcement.
 *
 * Hermetic and offline: temporary stores, loopback HTTP, deterministic mock
 * providers. Run with: node --test tests/budgetsurfaces.test.ts
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import {
  resolveConfig,
  runBudgetForServe,
  runBudgetSettingsView,
  type Config,
} from "../src/config.ts";
import { main } from "../src/cli.ts";
import { MockProvider } from "../src/provider.ts";
import {
  SettingsSchemaVersionError,
  SettingsStore,
  strictRunBudgetSettings,
} from "../src/settings_store.ts";
import { createServer, type ServerHandle, type ServerOptions } from "../src/server.ts";
import { attachTestWorkspace, withRunWorkspace } from "./serverworkspacehelper.ts";


const TOKEN_ENV = "TWO_BROTHERS_BUDGET_MAX_TOKENS";
const COST_ENV = "TWO_BROTHERS_BUDGET_MAX_COST_NANO_USD";
const OUTPUT_ENV = "TWO_BROTHERS_MAX_TOKENS";

/** Deterministic provider whose actual usage crosses a shared allowance. */
class HighUsageMock extends MockProvider {
  override usageSnapshot() {
    const snapshot = super.usageSnapshot();
    return {
      ...snapshot,
      input_tokens: snapshot.model_calls * 9_500,
      output_tokens: snapshot.model_calls * 5,
    };
  }
}

async function withEnv<T>(
  values: Record<string, string | undefined>,
  fn: () => T | Promise<T>,
): Promise<T> {
  const previous: Record<string, string | undefined> = {};
  for (const key of Object.keys(values)) previous[key] = process.env[key];
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function tmpdir(prefix = "tb-budget-surfaces-"): { root: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** A config factory isolated from any operator budget environment variables. */
function mockConfig(extra: Partial<Config> = {}): Config {
  return {
    ...resolveConfig({ provider: "mock", mode: "consult", maxTokens: 5 }),
    budgetMaxTokens: undefined,
    budgetMaxCostNanoUsd: undefined,
    budgetExplicit: { maxTokens: false, maxCostNanoUsd: false },
    ...extra,
  };
}

function makeIO(): { out: string[]; err: string[]; log(line: string): void; error(line: string): void } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, log: (line) => out.push(line), error: (line) => err.push(line) };
}

interface RunningServer {
  base: string;
  handle: ServerHandle;
  root: string;
  sessionsDir: string;
  store: SettingsStore;
  close(): Promise<void>;
}

async function startServer(
  options: ServerOptions = {},
  configure?: (store: SettingsStore) => void,
): Promise<RunningServer> {
  const temp = tmpdir("tb-budget-http-");
  const sessionsDir = path.join(temp.root, "sessions");
  const store = new SettingsStore(path.join(sessionsDir, "settings.json"));
  configure?.(store);
  const rest = { ...options };
  delete rest.sessionsDir;
  const handle = createServer({
    ...rest,
    configFactory: options.configFactory ?? (() => mockConfig()),
    sessionsDir,
    webDist: null,
    pluginsDir: path.join(temp.root, "missing-plugins"),
  });
  const server = await handle.listen("127.0.0.1", 0);
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  await attachTestWorkspace(base);
  return {
    base,
    handle,
    root: temp.root,
    sessionsDir,
    store,
    close: async () => {
      await handle.close();
      temp.cleanup();
    },
  };
}

async function api<T = unknown>(
  base: string,
  method: string,
  route: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  body = withRunWorkspace(base, method, route, body);
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const response = await fetch(base + route, init);
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: response.status, body: parsed as T };
}

async function waitTerminal(
  base: string,
  runId: string,
  timeoutMs = 15_000,
): Promise<Record<string, any>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { body } = await api<Record<string, any>>(base, "GET", `/api/runs/${runId}`);
    if (["completed", "failed", "cancelled"].includes(String(body.status))) return body;
    if (Date.now() >= deadline) throw new Error(`run ${runId} did not finish in time`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// ---------------------------------------------------------------------------
// config and precedence
// ---------------------------------------------------------------------------

test("budget config precedence is args > env > default and zero stays explicit", async () => {
  await withEnv(
    { [TOKEN_ENV]: undefined, [COST_ENV]: undefined, [OUTPUT_ENV]: undefined },
    () => {
      const defaults = resolveConfig();
      assert.equal(defaults.budgetMaxTokens, undefined);
      assert.equal(defaults.budgetMaxCostNanoUsd, undefined);
      assert.deepEqual(defaults.budgetExplicit, { maxTokens: false, maxCostNanoUsd: false });
    },
  );
  await withEnv({ [TOKEN_ENV]: "100", [COST_ENV]: "200" }, () => {
    const fromEnv = resolveConfig();
    assert.equal(fromEnv.budgetMaxTokens, 100);
    assert.equal(fromEnv.budgetMaxCostNanoUsd, 200);
    assert.deepEqual(fromEnv.budgetExplicit, { maxTokens: true, maxCostNanoUsd: true });

    const overridden = resolveConfig({ budgetMaxTokens: 0 });
    assert.equal(overridden.budgetMaxTokens, 0, "an explicit zero must shadow the env");
    assert.equal(overridden.budgetMaxCostNanoUsd, 200, "omitted fields still inherit");
    assert.deepEqual(overridden.budgetExplicit, { maxTokens: true, maxCostNanoUsd: true });
  });
});

test("budget config rejects negative fractional truncated non-finite and unsafe values", async () => {
  const badValues: unknown[] = [-1, "12abc", "2.5", "", "Infinity", Number.MAX_SAFE_INTEGER + 1];
  for (const field of ["budgetMaxTokens", "budgetMaxCostNanoUsd"] as const) {
    for (const value of badValues) {
      assert.throws(
        () => resolveConfig({ [field]: value } as never),
        /invalid whole-run .*non-negative safe integer/,
        `${field}=${JSON.stringify(value)} must be rejected`,
      );
    }
  }
  await withEnv({ [TOKEN_ENV]: "12abc" }, () => {
    assert.throws(() => resolveConfig(), /invalid whole-run token budget/);
  });
  await withEnv({ [COST_ENV]: String(Number.MAX_SAFE_INTEGER + 1) }, () => {
    assert.throws(() => resolveConfig(), /invalid whole-run nano-USD cost budget/);
  });
});

test("serve merge is per field: request > options > config > persisted > absent", () => {
  const persisted = { max_tokens: 1_000, max_cost_nano_usd: 2_000 };
  const cfg = mockConfig({
    budgetMaxTokens: 100,
    budgetMaxCostNanoUsd: 3_000,
    budgetExplicit: { maxTokens: true, maxCostNanoUsd: true },
  });
  const options = { maxTokens: 200, maxCostNanoUsd: 4_000 };
  const request = { maxTokens: 0 };
  assert.deepEqual(runBudgetForServe(cfg, persisted, options, request), {
    maxTokens: 0,
    maxCostNanoUsd: 4_000,
  });
  assert.deepEqual(runBudgetForServe(cfg, persisted, options), {
    maxTokens: 200,
    maxCostNanoUsd: 4_000,
  });
  assert.deepEqual(runBudgetForServe(cfg, persisted), {
    maxTokens: 100,
    maxCostNanoUsd: 3_000,
  });
  assert.deepEqual(runBudgetForServe(mockConfig(), persisted), {
    maxTokens: 1_000,
    maxCostNanoUsd: 2_000,
  });
  assert.equal(runBudgetForServe(mockConfig(), {}), undefined);

  const view = runBudgetSettingsView(cfg, persisted);
  assert.deepEqual(view.max_tokens, { persisted: 1_000, effective: 100, source: "config" });
  assert.deepEqual(view.max_cost_nano_usd, {
    persisted: 2_000,
    effective: 3_000,
    source: "config",
  });
  assert.equal(view.pinned, true);
});

// ---------------------------------------------------------------------------
// persisted settings
// ---------------------------------------------------------------------------

test("run_budget round-trips zero, survives unrelated saves, and clears with {}", () => {
  const temp = tmpdir();
  try {
    const file = path.join(temp.root, "settings.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        future_extension: { keep: true },
      }),
    );
    const store = new SettingsStore(file);
    store.write({ senior: { model: "senior", api_key: "secret-key" } });
    store.writeRunBudget({ max_tokens: 0, max_cost_nano_usd: 123 });
    assert.deepEqual(store.readRunBudget(), { max_tokens: 0, max_cost_nano_usd: 123 });
    assert.equal(store.read().senior?.api_key, "secret-key");
    assert.ok(!fs.readFileSync(file, "utf8").includes("secret-key"), "the key stays encrypted");

    store.write({ senior: { model: "changed", api_key: "secret-key" } });
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, any>;
    assert.deepEqual(raw.run_budget, { max_tokens: 0, max_cost_nano_usd: 123 });
    assert.deepEqual(raw.future_extension, { keep: true });
    assert.equal(raw.version, 1);

    store.writeRunBudget({});
    assert.deepEqual(store.readRunBudget(), {});
    assert.equal("run_budget" in (JSON.parse(fs.readFileSync(file, "utf8")) as object), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).future_extension, { keep: true });
  } finally {
    temp.cleanup();
  }
});

test("run_budget reads are tolerant while writes are strict and atomic", () => {
  const temp = tmpdir();
  try {
    const file = path.join(temp.root, "settings.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        run_budget: {
          max_tokens: 0,
          max_cost_nano_usd: 12,
          unknown: 99,
          bad: "drop",
        },
      }),
    );
    const store = new SettingsStore(file);
    assert.deepEqual(store.readRunBudget(), { max_tokens: 0, max_cost_nano_usd: 12 });

    for (const value of [
      null,
      [],
      1,
      { max_tokens: "12" },
      { max_tokens: true },
      { max_tokens: null },
      { max_tokens: -1 },
      { max_tokens: 1.5 },
      { max_tokens: Number.MAX_SAFE_INTEGER + 1 },
      { max_cost_nano_usd: "1" },
      { prices: {} },
      { unknown: 1 },
    ]) {
      assert.throws(() => strictRunBudgetSettings(value), TypeError);
      const before = fs.readFileSync(file, "utf8");
      assert.throws(() => store.writeRunBudget(value as never), TypeError);
      assert.equal(fs.readFileSync(file, "utf8"), before, "a rejected write leaves bytes intact");
    }
  } finally {
    temp.cleanup();
  }
});

test("future-version settings read run_budget but refuse every budget write", () => {
  const temp = tmpdir();
  try {
    const file = path.join(temp.root, "settings.json");
    fs.writeFileSync(
      file,
      JSON.stringify({ version: 2, run_budget: { max_tokens: 77 }, future: true }),
    );
    const store = new SettingsStore(file);
    assert.deepEqual(store.readRunBudget(), { max_tokens: 77 });
    const before = fs.readFileSync(file, "utf8");
    assert.throws(() => store.writeRunBudget({ max_tokens: 1 }), SettingsSchemaVersionError);
    assert.equal(fs.readFileSync(file, "utf8"), before);
  } finally {
    temp.cleanup();
  }
});

// ---------------------------------------------------------------------------
// CLI end to end and introspection
// ---------------------------------------------------------------------------

test("CLI run enforces one token allowance across senior and junior", async () => {
  await withEnv(
    { [TOKEN_ENV]: "800", [OUTPUT_ENV]: "5", TWO_BROTHERS_SENIOR_MAX_TOKENS: undefined, TWO_BROTHERS_JUNIOR_MAX_TOKENS: undefined },
    async () => {
      const io = makeIO();
      await assert.rejects(
        () => main(["run", "shared CLI budget", "--provider", "mock", "--mode", "json"], io),
        /whole-run token budget exceeded before junior\/proposal/,
      );
    },
  );
  await withEnv(
    { [TOKEN_ENV]: undefined, [OUTPUT_ENV]: "5", TWO_BROTHERS_SENIOR_MAX_TOKENS: undefined, TWO_BROTHERS_JUNIOR_MAX_TOKENS: undefined },
    async () => {
      const io = makeIO();
      const code = await main(["run", "unbudgeted control", "--provider", "mock", "--mode", "json"], io);
      assert.equal(code, 0, io.err.join("\n"));
      assert.equal(io.out.length, 1);
      assert.ok(JSON.parse(io.out[0]).decision.decision);
    },
  );
});

test("CLI budget flags override env and enforce the shared token allowance", async () => {
  await withEnv(
    {
      [TOKEN_ENV]: "40000",
      [COST_ENV]: undefined,
      [OUTPUT_ENV]: "5",
      TWO_BROTHERS_SENIOR_MAX_TOKENS: undefined,
      TWO_BROTHERS_JUNIOR_MAX_TOKENS: undefined,
    },
    async () => {
      const io = makeIO();
      await assert.rejects(
        () =>
          main(
            [
              "run",
              "flagged shared budget",
              "--provider",
              "mock",
              "--mode",
              "json",
              "--budget-max-tokens",
              "800",
            ],
            io,
          ),
        /whole-run token budget exceeded before junior\/proposal/,
      );
    },
  );
});

test("config and dry-run expose budget flags over env and persisted settings", async () => {
  const temp = tmpdir();
  const sessionFile = path.join(temp.root, "dry-run.jsonl");
  try {
    const store = new SettingsStore(path.join(temp.root, "settings.json"));
    store.writeRunBudget({ max_tokens: 1_000, max_cost_nano_usd: 2_000 });
    await withEnv({ [TOKEN_ENV]: "800", [COST_ENV]: "900" }, async () => {
      const jsonIO = makeIO();
      assert.equal(
        await main(
          [
            "config",
            "--sessions-dir",
            temp.root,
            "--json",
            "--budget-max-tokens",
            "0",
            "--budget-max-cost-nano-usd",
            "123",
          ],
          jsonIO,
        ),
        0,
        jsonIO.err.join("\n"),
      );
      const view = JSON.parse(jsonIO.out[0]);
      assert.deepEqual(view.runBudget.max_tokens, {
        persisted: 1_000,
        effective: 0,
        source: "config",
      });
      assert.deepEqual(view.runBudget.max_cost_nano_usd, {
        persisted: 2_000,
        effective: 123,
        source: "config",
      });

      const humanIO = makeIO();
      assert.equal(
        await main(
          ["config", "--sessions-dir", temp.root, "--budget-max-tokens", "0", "--budget-max-cost-nano-usd", "123"],
          humanIO,
        ),
        0,
        humanIO.err.join("\n"),
      );
      assert.match(humanIO.out.join("\n"), /whole-run budget:\n  max-tokens: 0 .*source config/);
      assert.match(humanIO.out.join("\n"), /max-cost-nano-usd: 123 .*source config/);

      const dryJSON = makeIO();
      assert.equal(
        await main(
          [
            "run",
            "budget dry run",
            "--provider",
            "mock",
            "--dry-run",
            "--json",
            "--session-file",
            sessionFile,
            "--budget-max-tokens",
            "0",
            "--budget-max-cost-nano-usd",
            "123",
          ],
          dryJSON,
        ),
        0,
        dryJSON.err.join("\n"),
      );
      const plan = JSON.parse(dryJSON.out[0]);
      assert.equal(plan.config.runBudget.max_tokens.effective, 0);
      assert.equal(plan.config.runBudget.max_cost_nano_usd.effective, 123);
      assert.equal(fs.existsSync(sessionFile), false);

      const dryHuman = makeIO();
      assert.equal(
        await main(
          [
            "run",
            "budget dry run",
            "--provider",
            "mock",
            "--dry-run",
            "--session-file",
            sessionFile,
            "--budget-max-tokens",
            "0",
            "--budget-max-cost-nano-usd",
            "123",
          ],
          dryHuman,
        ),
        0,
        dryHuman.err.join("\n"),
      );
      assert.match(
        dryHuman.out.join("\n"),
        /whole-run budget: max-tokens=0 \(source config\), max-cost-nano-usd=123 \(source config\)/,
      );
      assert.equal(fs.existsSync(sessionFile), false);
    });
  } finally {
    temp.cleanup();
  }
});

test("config --json reports stored/effective run budget without exposing keys", async () => {
  const temp = tmpdir();
  try {
    const store = new SettingsStore(path.join(temp.root, "settings.json"));
    store.write({ senior: { model: "gpt-4o-mini", api_key: "never-print-this-key" } });
    store.writeRunBudget({ max_tokens: 1_000, max_cost_nano_usd: 2_000 });
    await withEnv({ [TOKEN_ENV]: "800", [COST_ENV]: undefined }, async () => {
      const io = makeIO();
      const code = await main(["config", "--sessions-dir", temp.root, "--json"], io);
      assert.equal(code, 0, io.err.join("\n"));
      const view = JSON.parse(io.out[0]);
      assert.deepEqual(view.runBudget.max_tokens, {
        persisted: 1_000,
        effective: 800,
        source: "config",
      });
      assert.deepEqual(view.runBudget.max_cost_nano_usd, {
        persisted: 2_000,
        effective: 2_000,
        source: "persisted",
      });
      assert.ok(!io.out.join("\n").includes("never-print-this-key"));
    });
  } finally {
    temp.cleanup();
  }
});

// ---------------------------------------------------------------------------
// HTTP validation, settings, and enforcement
// ---------------------------------------------------------------------------

test("both run APIs reject malformed budgets before creating a session or run", async () => {
  const server = await startServer();
  try {
    const invalid: unknown[] = [
      null,
      [],
      1,
      "100",
      { max_tokens: "100" },
      { max_tokens: true },
      { max_tokens: null },
      { max_tokens: -1 },
      { max_tokens: 1.5 },
      { max_tokens: Number.MAX_SAFE_INTEGER + 1 },
      { max_cost_nano_usd: "1" },
      { prices: {} },
      { unknown: 1 },
    ];
    for (const route of ["/api/run", "/api/runs"]) {
      for (const budget of invalid) {
        const response = await api(server.base, "POST", route, { task: "invalid", budget });
        assert.equal(response.status, 400, `${route} ${JSON.stringify(budget)}: ${JSON.stringify(response.body)}`);
      }
    }
    assert.deepEqual((await api(server.base, "GET", "/api/sessions")).body, []);
    assert.deepEqual((await api(server.base, "GET", "/api/runs")).body, []);
  } finally {
    await server.close();
  }
});

test("settings run_budget is strict, replace-only, key-free, and clearable", async () => {
  const server = await startServer({}, (store) => {
    store.write({
      senior: {
        model: "gpt-4o-mini",
        base_url: "https://api.openai.com/v1",
        api_key: "http-secret-key",
      },
    });
  });
  try {
    const initial = await api<Record<string, any>>(server.base, "GET", "/api/settings");
    assert.equal(initial.status, 200);
    assert.ok(!JSON.stringify(initial.body).includes("http-secret-key"));
    assert.deepEqual(initial.body.run_budget.max_tokens, {
      persisted: null,
      effective: null,
      source: "absent",
    });

    const saved = await api<Record<string, any>>(server.base, "PUT", "/api/settings", {
      run_budget: { max_tokens: 0, max_cost_nano_usd: 123 },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.run_budget.max_tokens, {
      persisted: 0,
      effective: 0,
      source: "persisted",
    });
    assert.deepEqual(server.store.readRunBudget(), { max_tokens: 0, max_cost_nano_usd: 123 });

    const absent = await api(server.base, "PUT", "/api/settings", { senior: { model: "gpt-4o" } });
    assert.equal(absent.status, 200);
    assert.deepEqual(server.store.readRunBudget(), { max_tokens: 0, max_cost_nano_usd: 123 });

    const before = fs.readFileSync(path.join(server.sessionsDir, "settings.json"), "utf8");
    const invalid = await api(server.base, "PUT", "/api/settings", {
      senior: { model: "must-not-stick" },
      run_budget: { max_tokens: -1 },
    });
    assert.equal(invalid.status, 400);
    assert.equal(fs.readFileSync(path.join(server.sessionsDir, "settings.json"), "utf8"), before);
    assert.equal(server.store.read().senior?.model, "gpt-4o");

    const cleared = await api<Record<string, any>>(server.base, "PUT", "/api/settings", { run_budget: {} });
    assert.equal(cleared.status, 200);
    assert.deepEqual(server.store.readRunBudget(), {});
    assert.equal(cleared.body.run_budget.max_tokens.effective, null);
  } finally {
    await server.close();
  }
});

test("future-version settings refuse HTTP run_budget writes with 409", async () => {
  const server = await startServer({}, (store) => store.write({}));
  try {
    const file = path.join(server.sessionsDir, "settings.json");
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    raw.version = 2;
    raw.run_budget = { max_tokens: 50 };
    fs.writeFileSync(file, JSON.stringify(raw));
    const before = fs.readFileSync(file, "utf8");
    const response = await api(server.base, "PUT", "/api/settings", {
      run_budget: { max_tokens: 1 },
    });
    assert.equal(response.status, 409);
    assert.equal(fs.readFileSync(file, "utf8"), before);
    const view = await api<Record<string, any>>(server.base, "GET", "/api/settings");
    assert.equal(view.body.run_budget.max_tokens.persisted, 50);
  } finally {
    await server.close();
  }
});

test("serve reads persisted budget fresh and a request can raise it per field", async () => {
  const senior = new HighUsageMock();
  const junior = new MockProvider();
  const server = await startServer({ providerOverrides: { senior, junior } });
  try {
    const saved = await api(server.base, "PUT", "/api/settings", {
      run_budget: { max_tokens: 10_000 },
    });
    assert.equal(saved.status, 200);

    const refused = await api<Record<string, any>>(server.base, "POST", "/api/run", {
      task: "persisted budget",
    });
    assert.equal(refused.status, 422);
    assert.match(String(refused.body.detail), /before junior\/proposal/);
    assert.equal(senior.usageSnapshot().model_calls, 1);
    assert.equal(junior.usageSnapshot().model_calls, 0);

    const started = await api<Record<string, any>>(server.base, "POST", "/api/runs", {
      task: "request override",
      budget: { max_tokens: 40_000 },
    });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const terminal = await waitTerminal(server.base, started.body.run_id);
    assert.equal(terminal.status, "completed", JSON.stringify(terminal));
  } finally {
    await server.close();
  }
});

test("background serve run shares the token ledger and fails before junior dispatch", async () => {
  const senior = new HighUsageMock();
  const junior = new MockProvider();
  const server = await startServer({ providerOverrides: { senior, junior } });
  try {
    const started = await api<Record<string, any>>(server.base, "POST", "/api/runs", {
      task: "background shared budget",
      budget: { max_tokens: 10_000 },
    });
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const terminal = await waitTerminal(server.base, started.body.run_id);
    assert.equal(terminal.status, "failed");
    assert.match(String(terminal.error), /whole-run token budget exceeded before junior\/proposal/);
    assert.equal(senior.usageSnapshot().model_calls, 1);
    assert.equal(junior.usageSnapshot().model_calls, 0);
  } finally {
    await server.close();
  }
});

test("ServerOptions cost budget and explicit prices are shared across roles", async () => {
  const senior = new HighUsageMock();
  const junior = new MockProvider();
  const price = { model: "synthetic", inputPer1M: 1, outputPer1M: 1 };
  const server = await startServer({
    providerOverrides: { senior, junior },
    budget: { maxCostNanoUsd: 10_000_000, prices: { senior: price, junior: price } },
  });
  try {
    const response = await api<Record<string, any>>(server.base, "POST", "/api/run", {
      task: "shared cost budget",
    });
    assert.equal(response.status, 422, JSON.stringify(response.body));
    assert.match(String(response.body.detail), /whole-run nano-USD cost budget exceeded before junior\/proposal/);
    assert.equal(senior.usageSnapshot().model_calls, 1);
    assert.equal(junior.usageSnapshot().model_calls, 0);
    const settings = await api<Record<string, any>>(server.base, "GET", "/api/settings");
    assert.deepEqual(settings.body.run_budget.max_cost_nano_usd, {
      persisted: null,
      effective: 10_000_000,
      source: "options",
    });
  } finally {
    await server.close();
  }
});
