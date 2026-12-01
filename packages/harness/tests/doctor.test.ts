/**
 * Doctor diagnostics tests: `src/doctor.ts`.
 *
 * Pure and hermetic — every test roots the options in a temp directory, the
 * transport is a fake `fetchImpl` (no endpoint is ever contacted) and the
 * clock is injected where latency is asserted. Run with:
 * node tests/run-all.ts  (or node --test tests/, or node tests/doctor.test.ts)
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { DEFAULTS, type Config } from "../src/config.ts";
import {
  DEFAULT_DOCTOR_TIMEOUT_MS,
  formatDoctorReport,
  MCP_CONFIG_DETAIL_MAX_CHARS,
  MCP_CONFIG_ENV,
  MCP_CONFIG_MAX_BYTES,
  MCP_CONFIG_SERVER_NAME_LIMIT,
  NODE_ENGINE_FLOOR,
  nodeEngineProblem,
  runDoctor,
  type DoctorCheck,
  type DoctorOptions,
  type DoctorReport,
} from "../src/doctor.ts";
import type { FetchLike } from "../src/provider.ts";
import {
  TUI_KEYS_DIAGNOSTIC_MAX_CHARS,
  TUI_KEYS_MAX_BYTES,
} from "../src/tui/keyoverrides.ts";

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/** A complete `Config` literal (never `resolveConfig`: env must not leak in). */
function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    ...DEFAULTS,
    seniorSystem: "senior prompt",
    juniorSystem: "junior prompt",
    ...overrides,
  };
}

async function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-doctor-"));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeFileAt(filePath: string, text: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text, "utf-8");
}

/**
 * Options rooted in `dir`. Defaults are the "empty environment" case: no
 * sessions dir, no settings file, no web build, no plugins — and the mock
 * provider, so no endpoint is contacted. The TUI keys default resolves under
 * the temp `home` and the history override points at a temp path, so the real
 * home directory is never read.
 */
function baseOptions(dir: string, overrides: Partial<DoctorOptions> = {}): DoctorOptions {
  return {
    config: makeConfig({ provider: "mock" }),
    cwd: dir,
    sessionsDir: path.join(dir, "sessions"),
    settingsPath: path.join(dir, "settings.json"),
    webRoots: [path.join(dir, "web")],
    home: path.join(dir, "home"),
    env: envFor(dir),
    ...overrides,
  };
}

/** Hermetic env for the TUI file checks: a temp history path, plus overrides. */
function envFor(dir: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    TWO_BROTHERS_TUI_HISTORY_FILE: path.join(dir, "tui-history.json"),
    ...extra,
  };
}

function requireCheck(report: DoctorReport, id: string): DoctorCheck {
  const found = report.checks.find((check) => check.id === id);
  if (!found) throw new Error(`missing "${id}" check: ${report.checks.map((c) => c.id).join(",")}`);
  return found;
}

interface FetchCall {
  url: string;
  init: RequestInit;
}

/** Records every call; the handler's return value (or throw) becomes the response. */
function fakeFetch(handler: (call: FetchCall) => Response | Promise<Response>): {
  fetchImpl: FetchLike;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  return {
    calls,
    fetchImpl: (url, init) => {
      const call = { url, init };
      calls.push(call);
      return Promise.resolve().then(() => handler(call));
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function modelsResponse(...ids: string[]): Response {
  return jsonResponse({ data: ids.map((id) => ({ id, owned_by: "test" })) });
}

/** A deterministic latency clock (epoch-ms reads in order). */
function fakeClock(...values: number[]): () => number {
  const queue = [...values];
  return () => (queue.length > 0 ? (queue.shift() as number) : Date.now());
}

/** A configured OpenAI-compatible config that the endpoint probe can reach. */
function openaiConfig(overrides: Partial<Config> = {}): Config {
  return makeConfig({
    provider: "openai",
    baseUrl: "http://127.0.0.1:9/v1",
    seniorModel: "senior-model",
    juniorModel: "junior-model",
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// engine
// ---------------------------------------------------------------------------

test("engine check passes on the running Node and renders the documented line", async () => {
  await withTempDir(async (dir) => {
    const report = await runDoctor(baseOptions(dir));
    const engine = requireCheck(report, "engine");
    assert.equal(engine.label, "Node engine");
    assert.equal(engine.status, "pass");
    assert.equal(engine.detail, `v${process.versions.node}`);
    const lines = formatDoctorReport(report);
    const index = report.checks.findIndex((check) => check.id === "engine");
    assert.equal(lines[index], `[pass] Node engine — v${process.versions.node}`);
    assert.equal(report.ok, true, "the empty mock environment has no fail check");
  });
});

test("nodeEngineProblem enforces the >= 22.19 engines floor", () => {
  assert.equal(NODE_ENGINE_FLOOR, "22.19");
  assert.equal(nodeEngineProblem("22.19.0"), null);
  assert.equal(nodeEngineProblem("v22.19.0"), null);
  assert.equal(nodeEngineProblem("23.0.0"), null);
  assert.equal(nodeEngineProblem("24.1.0"), null);
  assert.match(nodeEngineProblem("22.18.9") ?? "", /below the required >= 22\.19/);
  assert.match(nodeEngineProblem("20.11.0") ?? "", /below the required >= 22\.19/);
  assert.match(nodeEngineProblem("nonsense") ?? "", /cannot parse/);
  assert.equal(DEFAULT_DOCTOR_TIMEOUT_MS, 5000);
});

// ---------------------------------------------------------------------------
// report shape: deterministic order and ok semantics
// ---------------------------------------------------------------------------

test("report lists every check in deterministic order and is stable across runs", async () => {
  await withTempDir(async (dir) => {
    const options = baseOptions(dir);
    const first = await runDoctor(options);
    assert.deepEqual(
      first.checks.map((check) => check.id),
      [
        "engine",
        "settings",
        "sessions-dir",
        "sessions-integrity",
        "storage",
        "writer-lock",
        "roles",
        "endpoint",
        "web-assets",
        "plugins",
        "tui-keys",
        "tui-history",
        "mcp-config",
      ],
    );
    for (const check of first.checks) {
      assert.ok(
        ["pass", "warn", "fail", "skip"].includes(check.status),
        `unexpected status ${check.status}`,
      );
      assert.ok(check.label.length > 0, "every check has a label");
    }
    const second = await runDoctor(options);
    assert.deepEqual(second, first, "same inputs -> identical report");
    assert.equal(first.ok, !first.checks.some((check) => check.status === "fail"));
  });
});

test("ok is false exactly when a check fails", async () => {
  await withTempDir(async (dir) => {
    const missingModels = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig({ seniorModel: "", juniorModel: "" }),
        fetchImpl: fakeFetch(() => modelsResponse("other-model")).fetchImpl,
      }),
    );
    // Both role models missing -> roles warns (not fails), endpoint warns.
    assert.equal(missingModels.ok, true);

    const failed = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig({ seniorModel: "wanted", juniorModel: "wanted-2" }),
        fetchImpl: fakeFetch(() => modelsResponse("other-model")).fetchImpl,
      }),
    );
    assert.equal(requireCheck(failed, "endpoint").status, "fail");
    assert.equal(failed.ok, false);
  });
});

// ---------------------------------------------------------------------------
// mock provider
// ---------------------------------------------------------------------------

test("mock provider passes roles and skips the endpoint", async () => {
  await withTempDir(async (dir) => {
    const fetchImpl = fakeFetch(() => modelsResponse("never-called"));
    const report = await runDoctor(baseOptions(dir, { fetchImpl: fetchImpl.fetchImpl }));
    const roles = requireCheck(report, "roles");
    assert.equal(roles.status, "pass");
    assert.match(roles.detail ?? "", /provider mock/);
    const endpoint = requireCheck(report, "endpoint");
    assert.equal(endpoint.status, "skip");
    assert.match(endpoint.detail ?? "", /no endpoint is contacted/);
    assert.equal(fetchImpl.calls.length, 0, "mock must not touch the network");
    assert.equal(report.ok, true);
  });
});

// ---------------------------------------------------------------------------
// roles
// ---------------------------------------------------------------------------

test("roles check fails on a missing base URL and warns on a missing model", async () => {
  await withTempDir(async (dir) => {
    const noBase = await runDoctor(
      baseOptions(dir, {
        config: makeConfig({ provider: "openai", baseUrl: "", seniorModel: "a", juniorModel: "b" }),
      }),
    );
    const roles = requireCheck(noBase, "roles");
    assert.equal(roles.status, "fail");
    assert.match(roles.detail ?? "", /no senior base URL/);
    assert.match(roles.detail ?? "", /--base-url/);
    assert.equal(requireCheck(noBase, "endpoint").status, "skip");

    const noModels = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig({ seniorModel: "", juniorModel: "" }),
        fetchImpl: fakeFetch(() => modelsResponse("some-model")).fetchImpl,
      }),
    );
    const warnRoles = requireCheck(noModels, "roles");
    assert.equal(warnRoles.status, "warn");
    assert.match(warnRoles.detail ?? "", /no senior model/);
    assert.match(warnRoles.detail ?? "", /no junior model/);
    // The models are missing, so no model can be verified against the endpoint.
    assert.equal(requireCheck(noModels, "endpoint").status, "warn");
  });
});

test("roles check reports unknown provider kinds and providers", async () => {
  await withTempDir(async (dir) => {
    const badKind = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig({ seniorKind: "not-a-kind" }),
        fetchImpl: fakeFetch(() => modelsResponse("senior-model", "junior-model")).fetchImpl,
      }),
    );
    const kindCheck = requireCheck(badKind, "roles");
    assert.equal(kindCheck.status, "fail");
    assert.match(kindCheck.detail ?? "", /unknown senior provider kind/);

    const badProvider = await runDoctor(
      baseOptions(dir, { config: makeConfig({ provider: "bogus" }) }),
    );
    assert.match(requireCheck(badProvider, "roles").detail ?? "", /unknown provider "bogus"/);
    assert.equal(requireCheck(badProvider, "endpoint").status, "skip");
  });
});

// ---------------------------------------------------------------------------
// endpoint: success, auth, shapes
// ---------------------------------------------------------------------------

test("endpoint probes GET {baseUrl}/models and matches models case-insensitively", async () => {
  await withTempDir(async (dir) => {
    const stub = fakeFetch(() =>
      jsonResponse({ data: [{ id: "GPT-4O" }, { id: "gpt-4o-mini", owned_by: "test" }] }),
    );
    const report = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig({
          baseUrl: "http://127.0.0.1:9/v1/",
          seniorModel: "gpt-4o",
          juniorModel: "GPT-4O-MINI",
        }),
        fetchImpl: stub.fetchImpl,
        now: fakeClock(1000, 1042),
      }),
    );
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].url, "http://127.0.0.1:9/v1/models", "trailing slash trimmed");
    assert.equal(stub.calls[0].init.method, "GET");
    const headers = stub.calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Accept, "application/json");
    assert.equal(headers.Authorization, undefined, "no key -> no Authorization header");

    const endpoint = requireCheck(report, "endpoint");
    assert.equal(endpoint.status, "pass");
    assert.match(endpoint.detail ?? "", /2 models, 42 ms/);
    assert.match(endpoint.detail ?? "", /senior "gpt-4o"/);
    assert.match(endpoint.detail ?? "", /junior "GPT-4O-MINI"/);
    assert.equal(report.ok, true);
  });
});

test("tolerant payload shapes: bare array, {data} and {models}", async () => {
  await withTempDir(async (dir) => {
    const payloads: unknown[] = [
      [{ id: "m1" }, { id: "m2" }],
      { data: [{ id: "m1" }, { id: "m2" }] },
      { models: [{ id: "m1" }, { id: "m2" }] },
      { data: ["m1", "m2"] },
    ];
    for (const payload of payloads) {
      const report = await runDoctor(
        baseOptions(dir, {
          config: openaiConfig({ seniorModel: "m1", juniorModel: "m2" }),
          fetchImpl: fakeFetch(() => jsonResponse(payload)).fetchImpl,
        }),
      );
      assert.equal(
        requireCheck(report, "endpoint").status,
        "pass",
        `payload shape ${JSON.stringify(payload)}`,
      );
    }
  });
});

test("endpoint sends Bearer auth only when a key is set and never renders it", async () => {
  await withTempDir(async (dir) => {
    const secret = "sk-doctor-super-secret";
    const stub = fakeFetch(() => modelsResponse("senior-model", "junior-model"));
    const report = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig({ apiKey: secret }),
        fetchImpl: stub.fetchImpl,
      }),
    );
    const headers = stub.calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, `Bearer ${secret}`);

    const roles = requireCheck(report, "roles");
    assert.equal(roles.status, "pass");
    assert.match(roles.detail ?? "", /key set/);
    const rendered = JSON.stringify(report) + "\n" + formatDoctorReport(report).join("\n");
    assert.ok(!rendered.includes(secret), "the API key must never appear in the report");
  });
});

test("per-role keys report set/not-set state without printing them", async () => {
  await withTempDir(async (dir) => {
    const seniorKey = "sk-senior-only";
    const stub = fakeFetch(() => modelsResponse("senior-model", "junior-model"));
    const report = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig({
          baseUrl: "",
          seniorBaseUrl: "http://127.0.0.1:9/v1",
          seniorApiKey: seniorKey,
          juniorBaseUrl: "http://127.0.0.1:9/v1",
        }),
        fetchImpl: stub.fetchImpl,
      }),
    );
    const detail = requireCheck(report, "roles").detail ?? "";
    assert.match(detail, /senior: .*key set/);
    assert.match(detail, /junior: .*key not set/);
    assert.ok(!JSON.stringify(report).includes(seniorKey));
  });
});

test("endpoint falls back to a role base URL when the shared one is empty", async () => {
  await withTempDir(async (dir) => {
    const stub = fakeFetch(() => modelsResponse("senior-model", "junior-model"));
    const baseUrl = "http://127.0.0.1:9/v1";
    const report = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig({
          baseUrl: "",
          seniorBaseUrl: baseUrl,
          seniorApiKey: "sk-role-key",
          juniorBaseUrl: baseUrl,
        }),
        fetchImpl: stub.fetchImpl,
      }),
    );
    assert.equal(stub.calls[0].url, `${baseUrl}/models`);
    const headers = stub.calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer sk-role-key");
    assert.equal(requireCheck(report, "endpoint").status, "pass");
  });
});

test("doctor never attaches a shared key to a role URL when the shared URL is absent", async () => {
  await withTempDir(async (dir) => {
    const secret = "synthetic-doctor-shared-key";
    const stub = fakeFetch(() => modelsResponse("senior-model", "junior-model"));
    const report = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig({
          baseUrl: "",
          apiKey: secret,
          seniorBaseUrl: "http://127.0.0.1:8/v1",
          juniorBaseUrl: "http://127.0.0.1:9/v1",
        }),
        fetchImpl: stub.fetchImpl,
      }),
    );
    assert.equal(stub.calls.length, 0, "no endpoint is probed with an orphaned shared key");
    assert.equal(requireCheck(report, "roles").status, "fail");
    assert.equal(requireCheck(report, "endpoint").status, "fail");
    assert.match(requireCheck(report, "endpoint").detail ?? "", /shared API key has no base URL/);
    assert.ok(!JSON.stringify(report).includes(secret));
  });
});

test("doctor keeps a cross-origin role URL from borrowing the shared credential", async () => {
  await withTempDir(async (dir) => {
    const secret = "synthetic-doctor-shared-key";
    const stub = fakeFetch(() => modelsResponse("senior-model", "junior-model"));
    const report = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig({
          baseUrl: "http://127.0.0.1:8/v1",
          apiKey: secret,
          seniorBaseUrl: "http://127.0.0.1:9/v1",
          juniorBaseUrl: "http://127.0.0.1:9/v1",
        }),
        fetchImpl: stub.fetchImpl,
      }),
    );
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].url, "http://127.0.0.1:8/v1/models", "only the shared pair is probed");
    assert.equal((stub.calls[0].init.headers as Record<string, string>).Authorization, `Bearer ${secret}`);
    assert.equal(requireCheck(report, "roles").status, "fail");
    assert.match(requireCheck(report, "roles").detail ?? "", /different origin/);
    assert.ok(!JSON.stringify(report).includes(secret));
  });
});

test("doctor refuses malformed endpoint URLs before transport", async () => {
  await withTempDir(async (dir) => {
    const stub = fakeFetch(() => modelsResponse("senior-model", "junior-model"));
    const report = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig({ baseUrl: "http:///ambiguous/v1" }),
        fetchImpl: stub.fetchImpl,
      }),
    );
    assert.equal(stub.calls.length, 0);
    assert.equal(requireCheck(report, "roles").status, "fail");
    assert.equal(requireCheck(report, "endpoint").status, "fail");
    assert.match(requireCheck(report, "endpoint").detail ?? "", /unambiguous/);
  });
});

test("doctor disables redirects for authenticated probes but not keyless local probes", async () => {
  await withTempDir(async (dir) => {
    const authenticated = fakeFetch(() => modelsResponse("senior-model", "junior-model"));
    await runDoctor(baseOptions(dir, {
      config: openaiConfig({ apiKey: "synthetic-doctor-key" }),
      fetchImpl: authenticated.fetchImpl,
    }));
    assert.equal(authenticated.calls[0]?.init.redirect, "error");

    const keyless = fakeFetch(() => modelsResponse("senior-model", "junior-model"));
    await runDoctor(baseOptions(dir, {
      config: openaiConfig(),
      fetchImpl: keyless.fetchImpl,
    }));
    assert.equal(keyless.calls[0]?.init.redirect, undefined);
  });
});

test("doctor uses Gemini's versioned listing and x-goog-api-key, never Bearer", async () => {
  await withTempDir(async (dir) => {
    const secret = "synthetic-doctor-google-key";
    const stub = fakeFetch(() => jsonResponse({
      models: [{ name: "models/senior-model" }, { name: "models/junior-model" }],
    }));
    const report = await runDoctor(baseOptions(dir, {
      config: openaiConfig({ kind: "google", baseUrl: "http://127.0.0.1:9", apiKey: secret }),
      fetchImpl: stub.fetchImpl,
    }));
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].url, "http://127.0.0.1:9/v1beta/models?pageSize=1000");
    const headers = stub.calls[0].init.headers as Record<string, string>;
    assert.equal(headers["x-goog-api-key"], secret);
    assert.equal(headers.Authorization, undefined);
    assert.equal(stub.calls[0].init.redirect, "error");
    assert.equal(requireCheck(report, "endpoint").status, "pass");
    assert.ok(!JSON.stringify(report).includes(secret));
  });
});

test("doctor does not invent an Anthropic model-listing request", async () => {
  await withTempDir(async (dir) => {
    const stub = fakeFetch(() => modelsResponse("never-called"));
    const report = await runDoctor(baseOptions(dir, {
      config: openaiConfig({ kind: "anthropic", apiKey: "synthetic-doctor-anthropic-key" }),
      fetchImpl: stub.fetchImpl,
    }));
    assert.equal(stub.calls.length, 0);
    assert.equal(requireCheck(report, "roles").status, "pass");
    assert.equal(requireCheck(report, "endpoint").status, "skip");
    assert.match(requireCheck(report, "endpoint").detail ?? "", /not supported for the anthropic/);
  });
});

// ---------------------------------------------------------------------------
// endpoint: failures and degradations
// ---------------------------------------------------------------------------

test("unreachable endpoint fails with an actionable hint and no transport message", async () => {
  await withTempDir(async (dir) => {
    const secret = "sk-should-not-surface";
    const stub = fakeFetch(() => {
      throw new TypeError(`fetch failed with ${secret}`);
    });
    const report = await runDoctor(
      baseOptions(dir, { config: openaiConfig(), fetchImpl: stub.fetchImpl }),
    );
    const endpoint = requireCheck(report, "endpoint");
    assert.equal(endpoint.status, "fail");
    assert.match(endpoint.detail ?? "", /cannot reach .*\/models/);
    assert.match(endpoint.detail ?? "", /check the base URL/);
    assert.ok(!JSON.stringify(report).includes(secret), "transport text is not echoed");
    assert.equal(report.ok, false);
  });
});

test("hung endpoint is bounded by timeoutMs", async () => {
  await withTempDir(async (dir) => {
    const hanging: FetchLike = async (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init.signal;
        if (signal) {
          signal.addEventListener("abort", () =>
            reject(new DOMException("The operation was aborted", "AbortError")),
          );
        }
      });
    const started = Date.now();
    const report = await runDoctor(
      baseOptions(dir, { config: openaiConfig(), fetchImpl: hanging, timeoutMs: 20 }),
    );
    const elapsed = Date.now() - started;
    const endpoint = requireCheck(report, "endpoint");
    assert.equal(endpoint.status, "fail");
    assert.match(endpoint.detail ?? "", /timed out after 20 ms/);
    assert.ok(elapsed < 2000, `probe took ${elapsed} ms`);
    assert.equal(report.ok, false);
  });
});

test("a stalled response body is still bounded by timeoutMs", async () => {
  await withTempDir(async (dir) => {
    const stalled: FetchLike = async () =>
      new Response(new ReadableStream({ start: () => undefined }), { status: 200 });
    const report = await runDoctor(
      baseOptions(dir, { config: openaiConfig(), fetchImpl: stalled, timeoutMs: 20 }),
    );
    const endpoint = requireCheck(report, "endpoint");
    assert.equal(endpoint.status, "fail");
    assert.match(endpoint.detail ?? "", /timed out after 20 ms/);
    assert.equal(report.ok, false);
  });
});

test("HTTP errors fail with a status-specific hint", async () => {
  await withTempDir(async (dir) => {
    const cases: Array<[number, RegExp]> = [
      [401, /check the API key/],
      [403, /check the API key/],
      [404, /check the base URL path/],
      [429, /rate limited/],
      [503, /provider is unavailable/],
    ];
    for (const [status, hint] of cases) {
      const report = await runDoctor(
        baseOptions(dir, {
          config: openaiConfig(),
          fetchImpl: fakeFetch(() => new Response("nope", { status })).fetchImpl,
        }),
      );
      const endpoint = requireCheck(report, "endpoint");
      assert.equal(endpoint.status, "fail", `HTTP ${status}`);
      assert.match(endpoint.detail ?? "", new RegExp(`HTTP ${status}`));
      assert.match(endpoint.detail ?? "", hint);
    }
  });
});

test("non-JSON and unexpected payloads degrade to a warn (endpoint reachable)", async () => {
  await withTempDir(async (dir) => {
    const nonJson = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig(),
        fetchImpl: fakeFetch(() => new Response("not json", { status: 200 })).fetchImpl,
      }),
    );
    const nonJsonCheck = requireCheck(nonJson, "endpoint");
    assert.equal(nonJsonCheck.status, "warn");
    assert.match(nonJsonCheck.detail ?? "", /non-JSON/);
    assert.equal(nonJson.ok, true);

    const unexpected = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig(),
        fetchImpl: fakeFetch(() => jsonResponse({ foo: "bar" })).fetchImpl,
      }),
    );
    assert.match(requireCheck(unexpected, "endpoint").detail ?? "", /unexpected shape/);
  });
});

test("model presence: one missing warns, all missing fails, empty list warns", async () => {
  await withTempDir(async (dir) => {
    const oneMissing = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig({ seniorModel: "senior-model", juniorModel: "absent-model" }),
        fetchImpl: fakeFetch(() => modelsResponse("senior-model")).fetchImpl,
      }),
    );
    const warnEndpoint = requireCheck(oneMissing, "endpoint");
    assert.equal(warnEndpoint.status, "warn");
    assert.match(warnEndpoint.detail ?? "", /junior "absent-model" not reported/);
    assert.match(warnEndpoint.detail ?? "", /two-brothers models --base-url/);
    assert.equal(oneMissing.ok, true);

    const allMissing = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig({ seniorModel: "a", juniorModel: "b" }),
        fetchImpl: fakeFetch(() => modelsResponse("c")).fetchImpl,
      }),
    );
    const failEndpoint = requireCheck(allMissing, "endpoint");
    assert.equal(failEndpoint.status, "fail");
    assert.match(failEndpoint.detail ?? "", /none of the configured models reported/);
    assert.equal(allMissing.ok, false);

    const empty = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig(),
        fetchImpl: fakeFetch(() => modelsResponse()).fetchImpl,
      }),
    );
    assert.match(requireCheck(empty, "endpoint").detail ?? "", /reported no models/);
  });
});

// ---------------------------------------------------------------------------
// settings file
// ---------------------------------------------------------------------------

test("settings check: missing warns, valid JSON passes, unparseable fails", async () => {
  await withTempDir(async (dir) => {
    const missing = await runDoctor(baseOptions(dir));
    const missingCheck = requireCheck(missing, "settings");
    assert.equal(missingCheck.status, "warn");
    assert.match(missingCheck.detail ?? "", /not found/);
    assert.match(missingCheck.detail ?? "", /created/);

    const settingsPath = path.join(dir, "sessions", "settings.json");
    writeFileAt(settingsPath, JSON.stringify({ senior: { provider: "openai" }, plugins: [] }));
    const valid = await runDoctor(baseOptions(dir, { settingsPath }));
    const validCheck = requireCheck(valid, "settings");
    assert.equal(validCheck.status, "pass");
    assert.match(validCheck.detail ?? "", /valid JSON/);

    const secretFragment = '{"api_key": "sk-leaky-fragment';
    writeFileAt(settingsPath, secretFragment);
    const invalid = await runDoctor(baseOptions(dir, { settingsPath }));
    const invalidCheck = requireCheck(invalid, "settings");
    assert.equal(invalidCheck.status, "fail");
    assert.match(invalidCheck.detail ?? "", /not valid JSON/);
    assert.ok(
      !JSON.stringify(invalid).includes("sk-leaky-fragment"),
      "the parser message (which can quote file bytes) is never rendered",
    );
    assert.equal(invalid.ok, false);

    writeFileAt(settingsPath, "[1,2,3]");
    const nonObject = await runDoctor(baseOptions(dir, { settingsPath }));
    const nonObjectCheck = requireCheck(nonObject, "settings");
    assert.equal(nonObjectCheck.status, "warn");
    assert.match(nonObjectCheck.detail ?? "", /not a JSON object/);
  });
});

// ---------------------------------------------------------------------------
// sessions directory
// ---------------------------------------------------------------------------

test("sessions dir check: missing warns without creating it, existing dir passes cleanly", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    const missing = await runDoctor(baseOptions(dir, { sessionsDir }));
    const missingCheck = requireCheck(missing, "sessions-dir");
    assert.equal(missingCheck.status, "warn");
    assert.match(missingCheck.detail ?? "", /not found/);
    assert.match(missingCheck.detail ?? "", /will be created/);
    assert.equal(fs.existsSync(sessionsDir), false, "doctor must not create the sessions dir");

    fs.mkdirSync(sessionsDir, { recursive: true });
    const writable = await runDoctor(baseOptions(dir, { sessionsDir }));
    const writableCheck = requireCheck(writable, "sessions-dir");
    assert.equal(writableCheck.status, "pass");
    assert.match(writableCheck.detail ?? "", /writable/);
    assert.deepEqual(
      fs.readdirSync(sessionsDir).filter((name) => name.startsWith(".doctor-")),
      [],
      "the write probe is removed",
    );

    const notADir = path.join(dir, "sessions-file");
    writeFileAt(notADir, "not a directory");
    const failed = await runDoctor(baseOptions(dir, { sessionsDir: notADir }));
    const failedCheck = requireCheck(failed, "sessions-dir");
    assert.equal(failedCheck.status, "fail");
    assert.match(failedCheck.detail ?? "", /not a directory/);
    assert.equal(failed.ok, false);
  });
});

// ---------------------------------------------------------------------------
// web assets
// ---------------------------------------------------------------------------

test("web assets: any candidate index.html passes, none warns", async () => {
  await withTempDir(async (dir) => {
    const empty = await runDoctor(baseOptions(dir));
    const emptyCheck = requireCheck(empty, "web-assets");
    assert.equal(emptyCheck.status, "warn");
    assert.match(emptyCheck.detail ?? "", /no index.html/);
    assert.equal(empty.ok, true, "a missing optional web build does not fail the report");

    const webRoot = path.join(dir, "dist-web");
    writeFileAt(path.join(webRoot, "index.html"), "<!doctype html>");
    const found = await runDoctor(baseOptions(dir, { webRoots: [path.join(dir, "nope"), webRoot] }));
    const foundCheck = requireCheck(found, "web-assets");
    assert.equal(foundCheck.status, "pass");
    assert.match(foundCheck.detail ?? "", /found:/);
    assert.ok((foundCheck.detail ?? "").includes(webRoot), "the matching root is named");

    const noRoots = await runDoctor(baseOptions(dir, { webRoots: [] }));
    assert.match(requireCheck(noRoots, "web-assets").detail ?? "", /no web asset roots/);
  });
});

test("web assets default to the packaged/repo candidates without throwing", async () => {
  await withTempDir(async (dir) => {
    const report = await runDoctor({
      config: makeConfig({ provider: "mock" }),
      cwd: dir,
      sessionsDir: path.join(dir, "sessions"),
      settingsPath: path.join(dir, "settings.json"),
      // no webRoots: the default candidates are resolved from the module location
    });
    const web = requireCheck(report, "web-assets");
    assert.ok(["pass", "warn"].includes(web.status));
    assert.equal(report.checks.length, 13);
  });
});

// ---------------------------------------------------------------------------
// plugins
// ---------------------------------------------------------------------------

test("plugins dir: existing passes, missing warns (optional)", async () => {
  await withTempDir(async (dir) => {
    const missing = await runDoctor(baseOptions(dir));
    const missingCheck = requireCheck(missing, "plugins");
    assert.equal(missingCheck.status, "warn");
    assert.match(missingCheck.detail ?? "", /not found/);
    assert.match(missingCheck.detail ?? "", /optional/);

    const pluginsDir = path.join(dir, "plugins");
    fs.mkdirSync(pluginsDir, { recursive: true });
    const found = await runDoctor(baseOptions(dir));
    const foundCheck = requireCheck(found, "plugins");
    assert.equal(foundCheck.status, "pass");
    assert.match(foundCheck.detail ?? "", /found:/);
  });
});

// ---------------------------------------------------------------------------
// TUI keys file
// ---------------------------------------------------------------------------

test("tui-keys: a missing default file passes with 'defaults active' (no warn)", async () => {
  await withTempDir(async (dir) => {
    const report = await runDoctor(baseOptions(dir));
    const check = requireCheck(report, "tui-keys");
    assert.equal(check.label, "TUI keys file");
    assert.equal(check.status, "pass");
    assert.match(check.detail ?? "", /defaults active/);
    assert.ok(
      (check.detail ?? "").includes(path.join(dir, "home", ".two-brothers", "tui-keys.json")),
      "the default path is the TUI default under the injected home",
    );
    assert.equal(report.ok, true);
  });
});

test("tui-keys: an env-named missing file warns (a typo is not silent)", async () => {
  await withTempDir(async (dir) => {
    const keysPath = path.join(dir, "chosen-keys.json");
    const report = await runDoctor(
      baseOptions(dir, { env: envFor(dir, { TWO_BROTHERS_TUI_KEYS_FILE: keysPath }) }),
    );
    const check = requireCheck(report, "tui-keys");
    assert.equal(check.status, "warn");
    assert.match(check.detail ?? "", /file not found/);
    assert.ok((check.detail ?? "").includes(keysPath), "the explicitly named path is reported");
    assert.equal(report.ok, true, "a warn does not fail the report");
  });
});

test("tui-keys: a valid file passes with the effective chord summary", async () => {
  await withTempDir(async (dir) => {
    const keysPath = path.join(dir, "keys.json");
    writeFileAt(
      keysPath,
      JSON.stringify({
        version: 1,
        bindings: { palette: ["ctrl+l"], help: ["f2"], stash: ["ctrl+u"] },
      }),
    );
    const report = await runDoctor(
      baseOptions(dir, { env: envFor(dir, { TWO_BROTHERS_TUI_KEYS_FILE: keysPath }) }),
    );
    const check = requireCheck(report, "tui-keys");
    assert.equal(check.status, "pass");
    assert.ok((check.detail ?? "").includes(keysPath));
    assert.match(check.detail ?? "", /palette Ctrl\+L/);
    assert.match(check.detail ?? "", /help F2/);
    assert.match(check.detail ?? "", /stash Ctrl\+U/);
    const line = formatDoctorReport(report).find((text) => text.startsWith("[pass] TUI keys file"));
    assert.match(line ?? "", / — .*palette Ctrl\+L/);
  });
});

test("tui-keys: invalid JSON warns with only one bounded diagnostic and no file body", async () => {
  await withTempDir(async (dir) => {
    // A bare token is a syntax error V8's own message would quote back
    // (`Unexpected token … "MARKER-NOT-FOR-OUTPUT" is not valid JSON`).
    const keysPath = path.join(dir, "broken-keys.json");
    writeFileAt(keysPath, "MARKER-NOT-FOR-OUTPUT sk-never-render");
    const report = await runDoctor(
      baseOptions(dir, { env: envFor(dir, { TWO_BROTHERS_TUI_KEYS_FILE: keysPath }) }),
    );
    const check = requireCheck(report, "tui-keys");
    assert.equal(check.status, "warn");
    assert.match(check.detail ?? "", /invalid JSON/);
    assert.ok(
      (check.detail ?? "").length <= TUI_KEYS_DIAGNOSTIC_MAX_CHARS,
      `diagnostic is bounded (${(check.detail ?? "").length} chars)`,
    );
    assert.ok(!(check.detail ?? "").includes("MARKER-NOT-FOR-OUTPUT"), "file contents are not echoed");
    assert.ok(!(check.detail ?? "").includes("Unexpected token"), "the parser message is not echoed");
    assert.equal(report.ok, true);
  });
});

test("tui-keys: a wrong version and an oversized file warn", async () => {
  await withTempDir(async (dir) => {
    const keysPath = path.join(dir, "wrong-version.json");
    const secret = "sk-never-render-this-value";
    writeFileAt(keysPath, JSON.stringify({ version: 3, note: secret, bindings: {} }));
    const wrongVersion = await runDoctor(
      baseOptions(dir, { env: envFor(dir, { TWO_BROTHERS_TUI_KEYS_FILE: keysPath }) }),
    );
    const versionCheck = requireCheck(wrongVersion, "tui-keys");
    assert.equal(versionCheck.status, "warn");
    assert.match(versionCheck.detail ?? "", /unsupported version \(expected 1 or 2\)/);
    assert.ok(!(versionCheck.detail ?? "").includes("version 3"), "the file's version value is not echoed");
    assert.ok(!(versionCheck.detail ?? "").includes(secret), "unrelated file fields are not echoed");

    const oversizedPath = path.join(dir, "oversized-keys.json");
    writeFileAt(oversizedPath, "x".repeat(TUI_KEYS_MAX_BYTES + 1));
    const oversized = await runDoctor(
      baseOptions(dir, { env: envFor(dir, { TWO_BROTHERS_TUI_KEYS_FILE: oversizedPath }) }),
    );
    const sizeCheck = requireCheck(oversized, "tui-keys");
    assert.equal(sizeCheck.status, "warn");
    assert.match(sizeCheck.detail ?? "", /max 16384/);
    assert.ok(!(sizeCheck.detail ?? "").includes("xxxxxxxxxx"), "the body is never printed");
    assert.ok((sizeCheck.detail ?? "").length <= TUI_KEYS_DIAGNOSTIC_MAX_CHARS);
  });
});

// ---------------------------------------------------------------------------
// TUI history file
// ---------------------------------------------------------------------------

test("tui-history: a missing file passes informationally (history is optional)", async () => {
  await withTempDir(async (dir) => {
    const report = await runDoctor(baseOptions(dir));
    const check = requireCheck(report, "tui-history");
    assert.equal(check.label, "TUI history file");
    assert.equal(check.status, "pass");
    assert.match(check.detail ?? "", /not found/);
    assert.match(check.detail ?? "", /optional/);
    assert.ok((check.detail ?? "").includes(path.join(dir, "tui-history.json")));
    assert.equal(report.ok, true);
  });
});

test("tui-history: a readable file passes with its effective entry count", async () => {
  await withTempDir(async (dir) => {
    const historyPath = path.join(dir, "tui-history.json");
    writeFileAt(
      historyPath,
      JSON.stringify({ version: 1, entries: ["first task", "second task", "second task"] }),
    );
    const report = await runDoctor(baseOptions(dir));
    const check = requireCheck(report, "tui-history");
    assert.equal(check.status, "pass");
    assert.match(check.detail ?? "", /2 entries/, "consecutive duplicates collapse like the store");
    assert.ok((check.detail ?? "").includes(historyPath));

    writeFileAt(historyPath, JSON.stringify({ version: 1, entries: ["only task"] }));
    const single = requireCheck(await runDoctor(baseOptions(dir)), "tui-history");
    assert.match(single.detail ?? "", /1 entry\b/, "singular wording for one entry");
  });
});

test("tui-history: the injected home supplies the default path when no env override is set", async () => {
  await withTempDir(async (dir) => {
    const defaultPath = path.join(dir, "home", ".two-brothers", "tui-history.json");
    writeFileAt(defaultPath, JSON.stringify({ version: 1, entries: ["home task", "home task 2"] }));
    // No TWO_BROTHERS_TUI_HISTORY_FILE: the default must come from `home`,
    // never from the real user home.
    const report = await runDoctor(baseOptions(dir, { env: {} }));
    const check = requireCheck(report, "tui-history");
    assert.equal(check.status, "pass");
    assert.ok((check.detail ?? "").includes(defaultPath), check.detail ?? "");
    assert.match(check.detail ?? "", /2 entries/);
  });
});

test("tui-history: corrupt, wrong-version and unreadable files warn without contents", async () => {
  await withTempDir(async (dir) => {
    const historyPath = path.join(dir, "tui-history.json");
    const secret = "sk-history-never-render";

    writeFileAt(historyPath, '{"version":1,"entries":["MARKER-HISTORY-CONTENT');
    const corrupt = requireCheck(await runDoctor(baseOptions(dir)), "tui-history");
    assert.equal(corrupt.status, "warn");
    assert.match(corrupt.detail ?? "", /not valid JSON/);
    assert.ok(!(corrupt.detail ?? "").includes("MARKER-HISTORY-CONTENT"));

    writeFileAt(historyPath, JSON.stringify({ version: 9, note: secret, entries: [] }));
    const wrongVersion = requireCheck(await runDoctor(baseOptions(dir)), "tui-history");
    assert.equal(wrongVersion.status, "warn");
    assert.match(wrongVersion.detail ?? "", /unsupported version \(expected 1\)/);
    assert.ok(!(wrongVersion.detail ?? "").includes(secret));

    writeFileAt(historyPath, JSON.stringify({ version: 1, entries: "not-an-array" }));
    const malformed = requireCheck(await runDoctor(baseOptions(dir)), "tui-history");
    assert.equal(malformed.status, "warn");
    assert.match(malformed.detail ?? "", /"entries" must be an array/);

    const directoryPath = path.join(dir, "history-dir");
    fs.mkdirSync(directoryPath, { recursive: true });
    const notAFile = requireCheck(
      await runDoctor(
        baseOptions(dir, { env: envFor(dir, { TWO_BROTHERS_TUI_HISTORY_FILE: directoryPath }) }),
      ),
      "tui-history",
    );
    assert.equal(notAFile.status, "warn");
    assert.match(notAFile.detail ?? "", /is not a file/);

    const stillOk = await runDoctor(baseOptions(dir));
    assert.equal(stillOk.ok, true, "warn never fails the report");
  });
});

// ---------------------------------------------------------------------------
// MCP config file
// ---------------------------------------------------------------------------

/** Options whose MCP config env var points at `value` (relative to the temp cwd). */
function mcpOptions(
  dir: string,
  value: string | undefined,
  overrides: Partial<DoctorOptions> = {},
): DoctorOptions {
  const env = envFor(dir, value === undefined ? {} : { [MCP_CONFIG_ENV]: value });
  return baseOptions(dir, { env, ...overrides });
}

test("mcp-config: unset or blank passes informationally with 'not configured' wording", async () => {
  await withTempDir(async (dir) => {
    for (const value of [undefined, "", "   "]) {
      const report = await runDoctor(mcpOptions(dir, value));
      const check = requireCheck(report, "mcp-config");
      assert.equal(check.label, "MCP config");
      assert.equal(check.status, "skip", `env value ${JSON.stringify(value)}`);
      assert.match(check.detail ?? "", /not set/);
      assert.match(check.detail ?? "", /no MCP servers configured/);
      assert.equal(report.ok, true, "an unconfigured MCP setup is not a failure");
      const line = formatDoctorReport(report).find((text) => text.startsWith("[skip] MCP config"));
      assert.ok(line, "the human report keeps the one-line shape");
      assert.match(line ?? "", /— .*no MCP servers configured/);
    }
  });
});

test("mcp-config: a valid file with zero or two servers passes with a sorted summary", async () => {
  await withTempDir(async (dir) => {
    const emptyPath = path.join(dir, "empty.json");
    writeFileAt(emptyPath, JSON.stringify({ mcpServers: {} }));
    const empty = requireCheck(await runDoctor(mcpOptions(dir, emptyPath)), "mcp-config");
    assert.equal(empty.status, "pass");
    assert.ok((empty.detail ?? "").includes(emptyPath));
    assert.match(empty.detail ?? "", /no servers configured/);

    // A relative env value resolves against the injected cwd; names stay sorted.
    writeFileAt(
      path.join(dir, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          zeta: { url: "https://example.com/mcp" },
          alpha: { command: "npx", args: ["-y", "server"] },
        },
      }),
    );
    const report = await runDoctor(mcpOptions(dir, "mcp.json"));
    const check = requireCheck(report, "mcp-config");
    assert.equal(check.status, "pass");
    assert.ok((check.detail ?? "").includes(path.resolve(dir, "mcp.json")));
    assert.match(check.detail ?? "", /2 servers: alpha, zeta/);
    assert.ok((check.detail ?? "").length <= MCP_CONFIG_DETAIL_MAX_CHARS);
    const line = formatDoctorReport(report).find((text) => text.startsWith("[pass] MCP config"));
    assert.match(line ?? "", /— .*2 servers: alpha, zeta/);
    assert.equal(report.ok, true);
  });
});

test("mcp-config: a long server list is bounded with a +N more tail", async () => {
  await withTempDir(async (dir) => {
    const servers: Record<string, unknown> = {};
    for (let index = 0; index < 12; index += 1) {
      servers[`server${String(index).padStart(2, "0")}`] = { command: "run" };
    }
    writeFileAt(path.join(dir, "many.json"), JSON.stringify({ mcpServers: servers }));
    const check = requireCheck(await runDoctor(mcpOptions(dir, "many.json")), "mcp-config");
    assert.equal(check.status, "pass");
    assert.match(check.detail ?? "", /12 servers: /);
    assert.match(check.detail ?? "", new RegExp(`\\+${12 - MCP_CONFIG_SERVER_NAME_LIMIT} more`));
    assert.ok(
      (check.detail ?? "").length <= MCP_CONFIG_DETAIL_MAX_CHARS,
      `detail is bounded (${(check.detail ?? "").length} chars)`,
    );
  });
});

test("mcp-config: a missing explicitly named file warns, names the path and does not fail", async () => {
  await withTempDir(async (dir) => {
    const report = await runDoctor(mcpOptions(dir, "missing-mcp.json"));
    const check = requireCheck(report, "mcp-config");
    assert.equal(check.status, "warn");
    assert.ok((check.detail ?? "").includes(path.resolve(dir, "missing-mcp.json")));
    assert.match(check.detail ?? "", /not found/);
    assert.match(check.detail ?? "", new RegExp(MCP_CONFIG_ENV));
    assert.ok((check.detail ?? "").length <= MCP_CONFIG_DETAIL_MAX_CHARS);
    assert.equal(report.ok, true, "a warn never fails the report");
  });
});

test("mcp-config: an unreadable path (a directory) warns without failing", async () => {
  await withTempDir(async (dir) => {
    const dirPath = path.join(dir, "mcp-dir");
    fs.mkdirSync(dirPath, { recursive: true });
    const check = requireCheck(await runDoctor(mcpOptions(dir, dirPath)), "mcp-config");
    assert.equal(check.status, "warn");
    assert.match(check.detail ?? "", /is not a file/);
    assert.ok((check.detail ?? "").includes(dirPath));
    assert.equal((await runDoctor(mcpOptions(dir, dirPath))).ok, true);
  });
});

test("mcp-config: a file over the read cap warns without reading it", async () => {
  await withTempDir(async (dir) => {
    const configPath = path.join(dir, "huge.json");
    fs.writeFileSync(configPath, Buffer.alloc(MCP_CONFIG_MAX_BYTES + 1, 0x20));
    const check = requireCheck(await runDoctor(mcpOptions(dir, configPath)), "mcp-config");
    assert.equal(check.status, "warn");
    assert.match(check.detail ?? "", /is larger than \d+ bytes/);
    assert.equal((await runDoctor(mcpOptions(dir, configPath))).ok, true);
  });
});

test("mcp-config: invalid JSON warns without echoing the file or parser message", async () => {
  await withTempDir(async (dir) => {
    const configPath = path.join(dir, "broken.json");
    const secret = "sk-mcp-never-render";
    writeFileAt(
      configPath,
      `{"mcpServers":{"filesystem":{"command":"npx","headers":{"Authorization":"Bearer ${secret}"}}}`,
    );
    const report = await runDoctor(mcpOptions(dir, configPath));
    const check = requireCheck(report, "mcp-config");
    assert.equal(check.status, "warn");
    assert.match(check.detail ?? "", /not valid JSON/);
    assert.ok(!(check.detail ?? "").includes(secret), "file bytes are never echoed");
    assert.ok(!(check.detail ?? "").includes("Unexpected"), "the parser message is not echoed");
    assert.ok((check.detail ?? "").length <= MCP_CONFIG_DETAIL_MAX_CHARS);
    const rendered = JSON.stringify(report) + "\n" + formatDoctorReport(report).join("\n");
    assert.ok(!rendered.includes(secret));
    assert.equal(report.ok, true);
  });
});

test("mcp-config: a wrong top-level shape warns (array root, missing or non-object mcpServers)", async () => {
  await withTempDir(async (dir) => {
    const cases: Array<[string, string, RegExp]> = [
      ["array-root.json", "[1, 2, 3]", /must contain a JSON object/],
      ["string-root.json", '"nope"', /must contain a JSON object/],
      ["no-servers.json", '{"servers": {}}', /"mcpServers" must be an object/],
      ["array-servers.json", '{"mcpServers": []}', /"mcpServers" must be an object/],
      ["null-servers.json", '{"mcpServers": null}', /"mcpServers" must be an object/],
    ];
    for (const [name, body, expected] of cases) {
      writeFileAt(path.join(dir, name), body);
      const report = await runDoctor(mcpOptions(dir, name));
      const check = requireCheck(report, "mcp-config");
      assert.equal(check.status, "warn", name);
      assert.match(check.detail ?? "", expected, name);
      assert.equal(report.ok, true, `${name}: a warn never fails`);
    }
  });
});

test("mcp-config: secret-looking spec fields are never rendered", async () => {
  await withTempDir(async (dir) => {
    const secret = "sk-mcp-config-secret";
    const password = "hunter2-in-url";
    writeFileAt(
      path.join(dir, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          filesystem: {
            command: "npx",
            env: { OPENAI_API_KEY: secret },
            headers: { Authorization: `Bearer ${secret}` },
            url: `https://user:${password}@example.com/mcp`,
            timeoutMs: 1000,
          },
        },
      }),
    );
    const report = await runDoctor(mcpOptions(dir, "mcp.json"));
    const check = requireCheck(report, "mcp-config");
    assert.equal(check.status, "pass");
    assert.match(check.detail ?? "", /1 server: filesystem/);
    const rendered = JSON.stringify(report) + "\n" + formatDoctorReport(report).join("\n");
    assert.ok(!rendered.includes(secret), "keys/headers are never rendered");
    assert.ok(!rendered.includes(password), "URL credentials are never rendered");
    assert.ok(!rendered.includes("Bearer"), "header values are never rendered");
  });
});

test("mcp-config: --json carries the check additively and stays warn-tolerant", async () => {
  await withTempDir(async (dir) => {
    const valid = await runDoctor(mcpOptions(dir, undefined));
    const body = JSON.parse(JSON.stringify(valid)) as DoctorReport;
    assert.equal(typeof body.ok, "boolean");
    assert.ok(Array.isArray(body.checks));
    const mcp = body.checks.find((check) => check.id === "mcp-config");
    assert.ok(mcp, "the machine report gains the check without changing the shape");
    assert.deepEqual(Object.keys(mcp).sort(), ["detail", "id", "label", "status"]);
    assert.equal(mcp.label, "MCP config");
    // The check sits last, after every pre-existing check, deterministically.
    assert.deepEqual(
      body.checks.slice(-2).map((check) => check.id),
      ["tui-history", "mcp-config"],
    );
    assert.equal(body.checks.filter((check) => check.id === "mcp-config").length, 1);

    writeFileAt(path.join(dir, "broken.json"), "not json");
    const warned = await runDoctor(mcpOptions(dir, "broken.json"));
    assert.equal(requireCheck(warned, "mcp-config").status, "warn");
    assert.equal(warned.ok, true);
  });
});

// ---------------------------------------------------------------------------
// sessions-integrity
// ---------------------------------------------------------------------------

test("sessions-integrity: clean store (both layouts) passes", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    // flat layout
    writeFileAt(path.join(sessionsDir, "alpha.jsonl"), '{"type":"message"}\n{"type":"message"}\n');
    // directory layout
    writeFileAt(
      path.join(sessionsDir, "proj", "beta", "session.jsonl"),
      '{"type":"message"}\n',
    );
    const report = await runDoctor(baseOptions(dir));
    const check = requireCheck(report, "sessions-integrity");
    assert.equal(check.status, "pass");
    assert.match(check.detail ?? "", /scanned 2/);
    assert.match(check.detail ?? "", /ok 2/);
    assert.match(check.detail ?? "", /torn-trailing 0/);
    assert.match(check.detail ?? "", /interior-corrupt 0/);
    assert.match(check.detail ?? "", /unreadable 0/);
    assert.match(check.detail ?? "", /leftovers 0/);
  });
});

test("sessions-integrity: torn trailing line warns", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    writeFileAt(
      path.join(sessionsDir, "torn.jsonl"),
      '{"type":"message"}\n{"broken"\n',
    );
    const report = await runDoctor(baseOptions(dir));
    const check = requireCheck(report, "sessions-integrity");
    assert.equal(check.status, "warn");
    assert.match(check.detail ?? "", /torn-trailing 1/);
    assert.match(check.detail ?? "", /interior-corrupt 0/);
    assert.match(check.detail ?? "", /examples: torn\.jsonl/);
  });
});

test("sessions-integrity: interior corrupt line warns", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    writeFileAt(
      path.join(sessionsDir, "bad.jsonl"),
      '{"ok":1}\n{broken\n{"ok":2}\n',
    );
    const report = await runDoctor(baseOptions(dir));
    const check = requireCheck(report, "sessions-integrity");
    assert.equal(check.status, "warn");
    assert.match(check.detail ?? "", /interior-corrupt 1/);
    assert.match(check.detail ?? "", /torn-trailing 0/);
    assert.match(check.detail ?? "", /examples: bad\.jsonl/);
  });
});

test("sessions-integrity: leftover backup/restore staging entry warns", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.mkdirSync(path.join(sessionsDir, ".tmp-sessions-backup-1234-abcd"), { recursive: true });
    fs.mkdirSync(path.join(sessionsDir, ".tmp-sessions-restore-5678-ef01"), { recursive: true });
    fs.mkdirSync(path.join(sessionsDir, ".old-sessions-restore-9999-aa00"), { recursive: true });
    writeFileAt(path.join(sessionsDir, "ok.jsonl"), '{"type":"message"}\n');
    const report = await runDoctor(baseOptions(dir));
    const check = requireCheck(report, "sessions-integrity");
    assert.equal(check.status, "warn");
    assert.match(check.detail ?? "", /leftovers 3/);
    assert.match(check.detail ?? "", /torn-trailing 0/);
    assert.match(check.detail ?? "", /interior-corrupt 0/);
  });
});

test("sessions-integrity: size and limit skips are counted", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    // over per-file cap (4 MiB)
    fs.writeFileSync(path.join(sessionsDir, "big.jsonl"), Buffer.alloc(4 * 1024 * 1024 + 1, 0x20));
    // over file-count limit: create 501 small files (total 502 including big)
    for (let i = 0; i < 501; i += 1) {
      writeFileAt(path.join(sessionsDir, `s${String(i).padStart(3, "0")}.jsonl`), '{"ok":1}\n');
    }
    const report = await runDoctor(baseOptions(dir));
    const check = requireCheck(report, "sessions-integrity");
    assert.equal(check.status, "pass");
    assert.match(check.detail ?? "", /skipped \d+/);
    assert.match(check.detail ?? "", /over size, \d+ over limit/);
    // big file counted as size skip; 501+ files cause limit skips
    const detail = check.detail ?? "";
    const sizeMatch = /skipped \d+ \((\d+) over size, (\d+) over limit\)/.exec(detail);
    assert.ok(sizeMatch, detail);
    assert.ok(Number(sizeMatch[1]) >= 1, detail);
    assert.ok(Number(sizeMatch[2]) >= 1, detail);
  });
});

test("sessions-integrity: missing sessions dir skips", async () => {
  await withTempDir(async (dir) => {
    const report = await runDoctor(baseOptions(dir));
    const check = requireCheck(report, "sessions-integrity");
    assert.equal(check.status, "skip");
    assert.match(check.detail ?? "", /see Sessions directory check/);
  });
});

test("sessions-integrity: JSON report contains the check and order/count update", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const report = await runDoctor(baseOptions(dir));
    const body = JSON.parse(JSON.stringify(report)) as DoctorReport;
    const check = body.checks.find((entry) => entry.id === "sessions-integrity");
    assert.ok(check, "machine report contains sessions-integrity");
    assert.equal(check.label, "Session store integrity");
    assert.equal(check.status, "pass");
    assert.deepEqual(Object.keys(check).sort(), ["detail", "id", "label", "status"]);
    const ids = body.checks.map((entry) => entry.id);
    assert.equal(ids.indexOf("sessions-integrity"), ids.indexOf("sessions-dir") + 1);
    assert.equal(ids.indexOf("storage"), ids.indexOf("sessions-integrity") + 1);
    assert.equal(ids.indexOf("writer-lock"), ids.indexOf("storage") + 1);
    assert.equal(body.checks.length, 13);
  });
});

test("sessions-integrity: unreadable file warns via injectable read seam", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    const target = path.join(sessionsDir, "locked.jsonl");
    writeFileAt(target, '{"ok":1}\n');
    writeFileAt(path.join(sessionsDir, "fine.jsonl"), '{"ok":2}\n');
    const report = await runDoctor(
      baseOptions(dir, {
        readSessionFileForIntegrity: (filePath) => {
          if (path.resolve(filePath) === path.resolve(target)) {
            throw new Error("EACCES: permission denied");
          }
          return fs.readFileSync(filePath, "utf-8");
        },
      }),
    );
    const check = requireCheck(report, "sessions-integrity");
    assert.equal(check.status, "warn");
    assert.match(check.detail ?? "", /unreadable 1/);
    assert.match(check.detail ?? "", /examples: locked\.jsonl/);
  });
});

// ---------------------------------------------------------------------------
// storage
// ---------------------------------------------------------------------------

function writeBytes(filePath: string, bytes: number): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.alloc(bytes, 0x61));
}

test("storage: fixture store reports counts, layout split and subdir bytes", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    // Flat sessions (2 files, known sizes).
    writeBytes(path.join(sessionsDir, "alpha.jsonl"), 1024);
    writeBytes(path.join(sessionsDir, "beta.jsonl"), 2048);
    // Dir-layout session.
    writeBytes(path.join(sessionsDir, "proj", "gamma", "session.jsonl"), 4096);
    // Store subdirs with known sizes.
    writeBytes(path.join(sessionsDir, "spill", "a.txt"), 512);
    writeBytes(path.join(sessionsDir, "spill", "nested", "b.txt"), 512);
    writeBytes(path.join(sessionsDir, "undo", "u.bin"), 2560);
    writeBytes(path.join(sessionsDir, "subagents", "s.jsonl"), 1536);
    writeBytes(path.join(sessionsDir, "runtime", "r.log"), 3072);

    const report = await runDoctor(baseOptions(dir));
    const check = requireCheck(report, "storage");
    assert.equal(check.status, "pass");
    const detail = check.detail ?? "";
    assert.match(detail, /^3 sessions \(2 flat\/1 dirs\) /);
    assert.match(detail, /spill 1\.0 KiB/);
    assert.match(detail, /undo 2\.5 KiB/);
    assert.match(detail, /subagents 1\.5 KiB/);
    assert.match(detail, /runtime 3\.0 KiB/);
    assert.match(detail, /skipped 0 entries/);
  });
});

test("storage: missing subdirs count as 0", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    writeBytes(path.join(sessionsDir, "only.jsonl"), 100);
    const report = await runDoctor(baseOptions(dir));
    const check = requireCheck(report, "storage");
    assert.equal(check.status, "pass");
    const detail = check.detail ?? "";
    assert.match(detail, /1 sessions \(1 flat\/0 dirs\) /);
    assert.match(detail, /spill 0; undo 0; subagents 0; runtime 0; skipped 0 entries/);
  });
});

test("storage: missing sessions dir skips like other dir checks", async () => {
  await withTempDir(async (dir) => {
    const report = await runDoctor(baseOptions(dir));
    const check = requireCheck(report, "storage");
    assert.equal(check.status, "skip");
    assert.match(check.detail ?? "", /sessions directory not found/);
  });
});

test("storage: partial/unreadable scan warns and names skipped part", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    writeBytes(path.join(sessionsDir, "a.jsonl"), 128);
    fs.mkdirSync(path.join(sessionsDir, "spill"), { recursive: true });

    const report = await runDoctor(
      baseOptions(dir, {
        scanStorageSubdir: (dirPath) => {
          if (path.basename(dirPath) === "spill") {
            return { bytes: 0, entries: 1, skipped: 2, partial: true, note: "unreadable directory" };
          }
          return { bytes: 0, entries: 0, skipped: 0, partial: false };
        },
      }),
    );
    const check = requireCheck(report, "storage");
    assert.equal(check.status, "warn");
    const detail = check.detail ?? "";
    assert.match(detail, /spill 0/);
    assert.match(detail, /skipped [1-9]/);
    assert.match(detail, /partial: .*spill: unreadable directory/);
  });
});

test("storage: JSON report contains the check in order", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const report = await runDoctor(baseOptions(dir));
    const body = JSON.parse(JSON.stringify(report)) as DoctorReport;
    const check = body.checks.find((entry) => entry.id === "storage");
    assert.ok(check, "machine report contains storage");
    assert.equal(check.label, "Session storage");
    assert.deepEqual(Object.keys(check).sort(), ["detail", "id", "label", "status"]);
    const ids = body.checks.map((entry) => entry.id);
    assert.equal(ids.indexOf("storage"), ids.indexOf("sessions-integrity") + 1);
    assert.equal(ids.indexOf("writer-lock"), ids.indexOf("storage") + 1);
  });
});

test("storage: check writes nothing", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    writeBytes(path.join(sessionsDir, "a.jsonl"), 64);
    writeBytes(path.join(sessionsDir, "spill", "x.bin"), 32);

    const snapshot = (): string[] => {
      const out: string[] = [];
      const walk = (current: string): void => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
          const full = path.join(current, entry.name);
          const rel = path.relative(dir, full).split(path.sep).join("/");
          if (entry.isDirectory()) {
            out.push(`d:${rel}`);
            walk(full);
          } else if (entry.isFile()) {
            out.push(`f:${rel}:${fs.statSync(full).size}`);
          } else {
            out.push(`o:${rel}`);
          }
        }
      };
      walk(dir);
      out.sort();
      return out;
    };

    const before = snapshot();
    const report = await runDoctor(baseOptions(dir));
    const check = requireCheck(report, "storage");
    assert.equal(check.status, "pass");
    const after = snapshot();
    assert.deepEqual(after, before);
  });
});

// ---------------------------------------------------------------------------
// writer lock
// ---------------------------------------------------------------------------

test("writer-lock: absent lock passes", async () => {
  await withTempDir(async (dir) => {
    const report = await runDoctor(baseOptions(dir));
    const check = requireCheck(report, "writer-lock");
    assert.equal(check.status, "pass");
    assert.equal(check.detail, "no writer lock (the store is unlocked)");
  });
});

test("writer-lock: live lock warns with owner/pid/created and does not suggest deletion", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const lockPath = path.join(sessionsDir, ".writer.json");
    const lock = { owner: "serve", pid: 4242, created: "2026-01-01T00:00:00.000Z" };
    writeFileAt(lockPath, JSON.stringify(lock));
    const report = await runDoctor(
      baseOptions(dir, { isProcessAlive: () => true }),
    );
    const check = requireCheck(report, "writer-lock");
    assert.equal(check.status, "warn");
    assert.match(check.detail ?? "", /live serve writer holds the store/);
    assert.match(check.detail ?? "", /pid 4242/);
    assert.match(check.detail ?? "", /created 2026-01-01T00:00:00.000Z/);
    assert.match(check.detail ?? "", /writes may refuse/);
    assert.doesNotMatch(check.detail ?? "", /remove/i);
    assert.equal(fs.readFileSync(lockPath, "utf-8"), JSON.stringify(lock), "lock file is never written");
  });
});

test("writer-lock: stale lock warns with host-qualified safe removal action", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const lockPath = path.join(sessionsDir, ".writer.json");
    writeFileAt(
      lockPath,
      JSON.stringify({ owner: "tui", pid: 99999, created: "2026-02-03T04:05:06.000Z" }),
    );
    const report = await runDoctor(
      baseOptions(dir, { isProcessAlive: () => false }),
    );
    const check = requireCheck(report, "writer-lock");
    assert.equal(check.status, "warn");
    assert.match(
      check.detail ?? "",
      /stale writer lock on this host: tui pid 99999 from 2026-02-03T04:05:06\.000Z is not running here/,
    );
    assert.match(
      check.detail ?? "",
      /if the sessions directory is shared across machines, verify on the owning host before removing; otherwise remove .*\.writer\.json or let the next serve\/TUI replace it/,
    );
    assert.doesNotMatch(check.detail ?? "", /store is not locked/);
  });
});

test("writer-lock: unknown or throwing liveness warns with no removal advice", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const lockPath = path.join(sessionsDir, ".writer.json");
    writeFileAt(
      lockPath,
      JSON.stringify({ owner: "serve", pid: 4242, created: "2026-01-01T00:00:00.000Z" }),
    );

    const unknown = requireCheck(
      await runDoctor(baseOptions(dir, { isProcessAlive: () => "unknown" })),
      "writer-lock",
    );
    assert.equal(unknown.status, "warn");
    assert.match(unknown.detail ?? "", /process liveness unknown/);
    assert.doesNotMatch(unknown.detail ?? "", /remove/i);

    const throwing = requireCheck(
      await runDoctor(
        baseOptions(dir, {
          isProcessAlive: () => {
            throw new Error("boom");
          },
        }),
      ),
      "writer-lock",
    );
    assert.equal(throwing.status, "warn");
    assert.match(throwing.detail ?? "", /process liveness unknown/);
    assert.doesNotMatch(throwing.detail ?? "", /remove/i);
  });
});

test("writer-lock: malformed or unknown-shape lock warns and names the path", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const lockPath = path.join(sessionsDir, ".writer.json");

    writeFileAt(lockPath, "{not json");
    const malformed = requireCheck(await runDoctor(baseOptions(dir)), "writer-lock");
    assert.equal(malformed.status, "warn");
    assert.match(malformed.detail ?? "", /not valid JSON/);
    assert.ok((malformed.detail ?? "").includes(lockPath));

    writeFileAt(lockPath, JSON.stringify({ owner: "serve", pid: "nope", created: "2026-01-01T00:00:00.000Z" }));
    const badShape = requireCheck(await runDoctor(baseOptions(dir)), "writer-lock");
    assert.equal(badShape.status, "warn");
    assert.match(badShape.detail ?? "", /unknown shape/);
    assert.ok((badShape.detail ?? "").includes(lockPath));

    writeFileAt(lockPath, JSON.stringify([1, 2, 3]));
    const notObject = requireCheck(await runDoctor(baseOptions(dir)), "writer-lock");
    assert.equal(notObject.status, "warn");
    assert.match(notObject.detail ?? "", /unknown shape/);
  });
});

test("writer-lock: JSON report contains the check and leaks no secret beyond the lock path", async () => {
  await withTempDir(async (dir) => {
    const sessionsDir = path.join(dir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    const lockPath = path.join(sessionsDir, ".writer.json");
    const secret = "sk-writer-lock-secret";
    writeFileAt(
      lockPath,
      JSON.stringify({ owner: "serve", pid: 7, created: "2026-01-01T00:00:00.000Z" }),
    );
    const report = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig({ apiKey: secret }),
        fetchImpl: fakeFetch(() => modelsResponse("senior-model", "junior-model")).fetchImpl,
        isProcessAlive: () => false,
      }),
    );
    const check = requireCheck(report, "writer-lock");
    assert.equal(check.id, "writer-lock");
    assert.equal(check.status, "warn");

    const body = JSON.parse(JSON.stringify(report)) as DoctorReport;
    const jsonCheck = body.checks.find((entry) => entry.id === "writer-lock");
    assert.ok(jsonCheck, "machine report contains writer-lock");
    assert.equal(jsonCheck.status, "warn");

    const rendered = JSON.stringify(body) + "\n" + formatDoctorReport(report).join("\n");
    assert.ok(!rendered.includes(secret), "API key must not leak");
    // The lock path is the only path this check is expected to name; it is allowed.
    assert.ok((jsonCheck.detail ?? "").includes(lockPath));
  });
});

// ---------------------------------------------------------------------------
// formatting and never-throw guarantees
// ---------------------------------------------------------------------------

test("formatDoctorReport renders stable [status] Label — detail lines", () => {
  const report: DoctorReport = {
    ok: false,
    checks: [
      { id: "engine", label: "Node engine", status: "pass", detail: "v22.19.0" },
      { id: "settings", label: "Settings file", status: "warn" },
      { id: "endpoint", label: "Provider endpoint", status: "fail", detail: "HTTP 401" },
      { id: "web-assets", label: "Web assets", status: "skip", detail: "not configured" },
    ],
  };
  assert.deepEqual(formatDoctorReport(report), [
    "[pass] Node engine — v22.19.0",
    "[warn] Settings file",
    "[fail] Provider endpoint — HTTP 401",
    "[skip] Web assets — not configured",
  ]);
  assert.deepEqual(formatDoctorReport({ ok: true, checks: [] }), []);
  assert.equal(formatDoctorReport(report).length, report.checks.length);
});

test("runDoctor never throws on partial or hostile input and still reports every check", async () => {
  await withTempDir(async (dir) => {
    const partial = await runDoctor({
      config: {} as Config,
      cwd: dir,
      sessionsDir: path.join(dir, "sessions"),
      settingsPath: path.join(dir, "settings.json"),
      webRoots: [],
    } as DoctorOptions);
    assert.equal(partial.checks.length, 13);
    assert.equal(partial.ok, false, "openai roles without a base URL fail");
    assert.match(requireCheck(partial, "roles").detail ?? "", /no senior base URL/);

    const noOptions = await runDoctor({ cwd: dir } as unknown as DoctorOptions);
    assert.equal(typeof noOptions.ok, "boolean");
    assert.equal(noOptions.checks.length, 13);

    const hostile = await runDoctor({
      config: makeConfig({ provider: "mock" }),
      cwd: dir,
      sessionsDir: path.join(dir, "sessions"),
      settingsPath: path.join(dir, "settings.json"),
      webRoots: ["", 42 as unknown as string, path.join(dir, "web")],
      timeoutMs: Number.NaN,
    } as unknown as DoctorOptions);
    assert.equal(hostile.checks.length, 13);
    assert.ok(hostile.checks.every((check) => typeof check.label === "string"));
  });
});

test("a throwing clock is contained and the endpoint check still completes", async () => {
  await withTempDir(async (dir) => {
    const report = await runDoctor(
      baseOptions(dir, {
        config: openaiConfig(),
        fetchImpl: fakeFetch(() => modelsResponse("senior-model", "junior-model")).fetchImpl,
        now: () => {
          throw new Error("clock exploded");
        },
      }),
    );
    assert.equal(requireCheck(report, "endpoint").status, "pass");
    assert.equal(report.ok, true);
  });
});
