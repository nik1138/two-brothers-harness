/**
 * Credential/endpoint origin boundary regressions.
 *
 * Hermetic and offline: URL/pair cases are pure, preset writes use a synthetic
 * secret box under a temp directory, and redirect cases use two loopback HTTP
 * servers on distinct ephemeral ports. Every credential below is synthetic.
 *
 * Run with: node --test tests/credentialorigin.test.ts
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import {
  assertCompleteCredentialPair,
  CredentialOriginError,
  httpUrlOrigin,
  normalizeEndpointBaseUrl,
  resolveCredentialPair,
  sameHttpOrigin,
} from "../src/credential_origin.ts";
import { mergeSeedPresets, presetApiKey, presetById } from "../src/presets.ts";
import {
  AnthropicProvider,
  buildProvider,
  GoogleProvider,
  listModels,
  OpenAICompatibleProvider,
  type FetchLike,
  type ModelProviderConfig,
  type ProviderConfig,
  type ProviderKind,
} from "../src/provider.ts";
import { resolveRoleEndpoints } from "../src/runtime.ts";
import {
  SettingsStore,
  type ProviderPreset,
} from "../src/settings_store.ts";
import type { SecretBox } from "../src/secretbox.ts";
import { resolveTuiProviderState } from "../src/tui/providers.ts";
import { resolveConfig } from "../src/config.ts";

const SYNTHETIC_KEY = "synthetic-credential-origin-key";
const SYNTHETIC_REPLACEMENT = "synthetic-credential-origin-replacement";
const MESSAGES = [{ role: "user" as const, content: "origin check" }];
const FAMILIES: readonly ProviderKind[] = ["openai-compatible", "anthropic", "google"];

function providerConfig(
  baseUrl: string,
  apiKey: string,
  fetchImpl?: FetchLike,
): ModelProviderConfig {
  return {
    provider: "openai",
    baseUrl,
    apiKey,
    model: "test-model",
    seniorModel: "test-model",
    juniorModel: "test-model",
    temperature: 0,
    timeout: 2,
    retries: 0,
    ...(fetchImpl ? { fetchImpl } : {}),
  };
}

function httpProvider(
  family: ProviderKind,
  baseUrl: string,
  apiKey: string,
  fetchImpl?: FetchLike,
): OpenAICompatibleProvider | AnthropicProvider | GoogleProvider {
  const cfg = providerConfig(baseUrl, apiKey, fetchImpl);
  if (family === "anthropic") return new AnthropicProvider(cfg);
  if (family === "google") return new GoogleProvider(cfg);
  return new OpenAICompatibleProvider(cfg);
}

function credentialHeader(family: ProviderKind): string {
  if (family === "anthropic") return "x-api-key";
  if (family === "google") return "x-goog-api-key";
  return "authorization";
}

function expectedCredential(family: ProviderKind): string {
  return family === "openai-compatible" ? `Bearer ${SYNTHETIC_KEY}` : SYNTHETIC_KEY;
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json", Connection: "close" },
  });
}

function completionPayload(family: ProviderKind): unknown {
  if (family === "anthropic") {
    return { content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } };
  }
  if (family === "google") {
    return {
      candidates: [{ content: { parts: [{ text: "ok" }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
    };
  }
  return { choices: [{ message: { content: "ok" } }] };
}

interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

interface LoopbackEndpoint {
  baseUrl: string;
  requests: RecordedRequest[];
  close(): Promise<void>;
}

async function startLoopback(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void,
): Promise<LoopbackEndpoint> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf-8");
      requests.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body,
      });
      handler(req, res, body);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((exc) => (exc ? reject(exc) : resolve()));
      });
    },
  };
}

async function redirectPair(
  targetResponse: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ source: LoopbackEndpoint; target: LoopbackEndpoint }> {
  const target = await startLoopback(targetResponse);
  const source = await startLoopback((_req, res) => {
    res.writeHead(302, { Location: `${target.baseUrl}/redirected`, Connection: "close" });
    res.end();
  });
  return { source, target };
}

async function closePair(pair: { source: LoopbackEndpoint; target: LoopbackEndpoint }): Promise<void> {
  await pair.source.close();
  await pair.target.close();
}

function tmpdir(): { root: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tb-credential-origin-"));
  return { root, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

/** Reversible test-only box: synthetic values never reach a platform keystore. */
const syntheticBox: SecretBox = {
  seal(text: string): string {
    return `synthetic:${Buffer.from(text, "utf-8").toString("base64")}`;
  },
  unseal(stored: string): string {
    return stored.startsWith("synthetic:")
      ? Buffer.from(stored.slice("synthetic:".length), "base64").toString("utf-8")
      : "";
  },
  sealMany(texts: string[]): string[] {
    return texts.map((text) => syntheticBox.seal(text));
  },
  unsealMany(storeds: string[]): string[] {
    return storeds.map((stored) => syntheticBox.unseal(stored));
  },
};

function storedPreset(overrides: Partial<ProviderPreset> = {}): ProviderPreset {
  return {
    name: "acme",
    base_url: "https://endpoint-a.example/v1",
    api_key: SYNTHETIC_KEY,
    credential_origin: "https://endpoint-a.example",
    kind: "openai-compatible",
    models: ["test-model"],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// URL and origin validation
// ---------------------------------------------------------------------------

test("malformed endpoint origins are rejected before any provider can attach a key", () => {
  const malformed = [
    "",
    "   ",
    "/relative/path",
    "example.test/v1",
    "//example.test/v1",
    "ftp://example.test/v1",
    "file:///tmp/endpoint",
    "javascript:alert(1)",
    "http://",
    "https://",
    "http:///example.test/v1",
    "http:////example.test/v1",
    "https:///example.test/v1",
    "http://user@example.test/v1",
    "http://user:pass@example.test/v1",
    "http://example.test\\@other.test/v1",
    "http://exa mple.test/v1",
    "http://example.test/v1\n",
    "http://example.test/v1\u0000",
    "http://example.test?credential=query",
    "http://example.test/v1#fragment",
    "http://example.test:not-a-port/v1",
    "http://example.test:99999/v1",
    "http://[::1/v1",
  ];
  for (const value of malformed) {
    assert.throws(() => normalizeEndpointBaseUrl(value), CredentialOriginError, JSON.stringify(value));
    for (const family of FAMILIES) {
      assert.throws(
        () => httpProvider(family, value, SYNTHETIC_KEY),
        CredentialOriginError,
        `${family}: ${JSON.stringify(value)}`,
      );
    }
  }
});

test("origin equality canonicalizes default ports and ignores paths, not scheme/host/port", () => {
  assert.equal(httpUrlOrigin("HTTP://EXAMPLE.TEST:80/a"), "http://example.test");
  assert.equal(httpUrlOrigin("https://example.test:443/a"), "https://example.test");
  assert.equal(sameHttpOrigin("http://example.test/a", "http://EXAMPLE.TEST:80/b?q=1"), true);
  assert.equal(sameHttpOrigin("https://example.test/a", "https://example.test:443/b"), true);
  assert.equal(sameHttpOrigin("http://example.test/a", "https://example.test/a"), false);
  assert.equal(sameHttpOrigin("https://example.test/a", "https://other.test/a"), false);
  assert.equal(sameHttpOrigin("https://example.test/a", "https://example.test:444/a"), false);
  assert.equal(normalizeEndpointBaseUrl(" http://localhost:1234/v1/// "), "http://localhost:1234/v1");
});

// ---------------------------------------------------------------------------
// Atomic pair selection and explicit no-auth
// ---------------------------------------------------------------------------

test("credential pairs: complete endpoint wins; empty and same-origin URL-only inherit", () => {
  const shared = { baseUrl: "https://shared.example/v1", apiKey: SYNTHETIC_KEY };
  assert.deepEqual(
    resolveCredentialPair({ baseUrl: "https://endpoint.example/v2", apiKey: SYNTHETIC_REPLACEMENT }, shared),
    { baseUrl: "https://endpoint.example/v2", apiKey: SYNTHETIC_REPLACEMENT },
  );
  assert.deepEqual(resolveCredentialPair({}, shared), {
    baseUrl: "https://shared.example/v1",
    apiKey: SYNTHETIC_KEY,
  });
  assert.deepEqual(
    resolveCredentialPair({ baseUrl: "https://shared.example/proxy/v2" }, shared),
    { baseUrl: "https://shared.example/proxy/v2", apiKey: SYNTHETIC_KEY },
  );
  assert.deepEqual(resolveCredentialPair({ baseUrl: "http://localhost:1234/v1" }, {}), {
    baseUrl: "http://localhost:1234/v1",
    apiKey: "",
  });
});

test("credential pairs refuse cross-origin borrowing, key-only pairs and key-plus-clearance", () => {
  const shared = { baseUrl: "https://shared.example/v1", apiKey: SYNTHETIC_KEY };
  assert.throws(
    () => resolveCredentialPair({ baseUrl: "https://other.example/v1" }, shared),
    /different origin/,
  );
  assert.throws(
    () => resolveCredentialPair({ apiKey: SYNTHETIC_KEY }, shared),
    /API key has no base URL/,
  );
  assert.throws(
    () => resolveCredentialPair({}, { apiKey: SYNTHETIC_KEY }),
    /shared API key has no base URL/,
  );
  assert.throws(
    () => resolveCredentialPair({ apiKey: SYNTHETIC_KEY }, shared, "role", true),
    /mutually exclusive/,
  );
});

test("explicit clearance keeps a local endpoint no-auth and blocks shared-key fallback", () => {
  const pair = resolveCredentialPair(
    { baseUrl: "http://localhost:1234/v1" },
    { baseUrl: "http://localhost:1234/v1", apiKey: SYNTHETIC_KEY },
    "local endpoint",
    true,
  );
  assert.deepEqual(pair, { baseUrl: "http://localhost:1234/v1", apiKey: "" });
  assert.deepEqual(resolveCredentialPair({}, { baseUrl: "http://localhost:1234/v1", apiKey: SYNTHETIC_KEY }, "local", true), {
    baseUrl: "http://localhost:1234/v1",
    apiKey: "",
  });
});

test("environment/CLI pairs are all-or-nothing and strictly validated", () => {
  assert.doesNotThrow(() => assertCompleteCredentialPair("", "", "empty"));
  assert.doesNotThrow(() => assertCompleteCredentialPair("http://localhost:1234/v1", SYNTHETIC_KEY, "pair"));
  assert.throws(() => assertCompleteCredentialPair("http://localhost:1234/v1", "", "URL only"), /supplied together/);
  assert.throws(() => assertCompleteCredentialPair("", SYNTHETIC_KEY, "key only"), /supplied together/);
  assert.throws(() => assertCompleteCredentialPair("http:///ambiguous", SYNTHETIC_KEY, "bad URL"), /unambiguous/);
});

test("runtime rejects key-plus-clearance instead of silently re-enabling authentication", () => {
  assert.throws(
    () => resolveRoleEndpoints({
      senior: {
        provider: "openai",
        model: "test-model",
        provider_ref: "",
        base_url: "http://localhost:1234/v1",
        api_key: SYNTHETIC_KEY,
        api_key_cleared: true,
      },
      junior: { provider: "", model: "", base_url: "", api_key: "", provider_ref: "" },
    }, [], {}),
    /mutually exclusive/,
  );
});

// ---------------------------------------------------------------------------
// Final request guard and real cross-origin redirects
// ---------------------------------------------------------------------------

test("request origin is checked before header construction or transport", async () => {
  class CrossingProvider extends OpenAICompatibleProvider {
    headerCalls = 0;

    protected override requestUrl(): string {
      return "http://127.0.0.1:2/foreign/chat/completions";
    }

    protected override streamUrl(): string {
      return "http://127.0.0.1:2/foreign/chat/completions";
    }

    protected override requestHeaders(): Record<string, string> {
      this.headerCalls += 1;
      return super.requestHeaders();
    }
  }

  let transportCalls = 0;
  const fetchImpl: FetchLike = async () => {
    transportCalls += 1;
    throw new Error("transport must not be called");
  };
  const provider = new CrossingProvider({
    ...providerConfig("http://127.0.0.1:1/v1", SYNTHETIC_KEY, fetchImpl),
  });
  await assert.rejects(provider.chat(MESSAGES), CredentialOriginError);
  await assert.rejects(
    provider.chat(MESSAGES, "message", undefined, { onDelta: () => undefined }),
    CredentialOriginError,
  );
  assert.equal(provider.headerCalls, 0, "no credential header may be constructed");
  assert.equal(transportCalls, 0, "no request may reach a transport");
});

for (const family of FAMILIES) {
  for (const streaming of [false, true]) {
    test(`${family} ${streaming ? "streaming" : "completion"} refuses an authenticated cross-origin redirect`, async () => {
      const pair = await redirectPair((_req, res) => res.end(JSON.stringify(completionPayload(family))));
      try {
        const provider = httpProvider(family, pair.source.baseUrl, SYNTHETIC_KEY);
        await assert.rejects(
          provider.chat(
            MESSAGES,
            "message",
            undefined,
            streaming ? { onDelta: () => undefined } : undefined,
          ),
        );
        assert.equal(pair.source.requests.length, 1, "the configured origin receives the request");
        assert.equal(pair.source.requests[0]?.method, "POST");
        assert.equal(pair.source.requests[0]?.headers[credentialHeader(family)], expectedCredential(family));
        assert.equal(pair.target.requests.length, 0, "the redirect target receives no request or key");
      } finally {
        await closePair(pair);
      }
    });
  }
}

test("explicit local no-auth completion sends no credential header", async () => {
  const endpoint = await startLoopback((_req, res) => res.end(JSON.stringify(completionPayload("openai-compatible"))));
  try {
    const pair = resolveCredentialPair(
      { baseUrl: endpoint.baseUrl },
      { baseUrl: endpoint.baseUrl, apiKey: SYNTHETIC_KEY },
      "local endpoint",
      true,
    );
    const provider = httpProvider("openai-compatible", pair.baseUrl, pair.apiKey);
    assert.equal(await provider.chat(MESSAGES), "ok");
    assert.equal(endpoint.requests.length, 1);
    assert.equal(endpoint.requests[0]?.headers.authorization, undefined);
    assert.equal(endpoint.requests[0]?.headers["x-api-key"], undefined);
    assert.equal(endpoint.requests[0]?.headers["x-goog-api-key"], undefined);
  } finally {
    await endpoint.close();
  }
});

test("an unauthenticated explicit no-auth redirect may be followed without gaining a credential", async () => {
  const pair = await redirectPair((_req, res) => res.end(JSON.stringify(completionPayload("openai-compatible"))));
  try {
    const credential = resolveCredentialPair(
      { baseUrl: pair.source.baseUrl },
      { baseUrl: pair.source.baseUrl, apiKey: SYNTHETIC_KEY },
      "local endpoint",
      true,
    );
    const provider = httpProvider("openai-compatible", credential.baseUrl, credential.apiKey);
    assert.equal(await provider.chat(MESSAGES), "ok");
    assert.equal(pair.source.requests.length, 1);
    assert.equal(pair.target.requests.length, 1);
    for (const request of [...pair.source.requests, ...pair.target.requests]) {
      assert.equal(request.headers.authorization, undefined);
      assert.equal(request.headers["x-api-key"], undefined);
      assert.equal(request.headers["x-goog-api-key"], undefined);
    }
  } finally {
    await closePair(pair);
  }
});

for (const family of ["openai-compatible", "google"] as const) {
  test(`${family} authenticated model discovery refuses a cross-origin redirect`, async () => {
    const pair = await redirectPair((_req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(family === "google" ? { models: [] } : { data: [] }));
    });
    try {
      await assert.rejects(listModels(pair.source.baseUrl, {
        kind: family,
        apiKey: SYNTHETIC_KEY,
        timeoutSeconds: 2,
      }));
      assert.equal(pair.source.requests.length, 1);
      assert.equal(pair.source.requests[0]?.headers[credentialHeader(family)], expectedCredential(family));
      assert.equal(pair.target.requests.length, 0);
    } finally {
      await closePair(pair);
    }
  });

  test(`${family} keyless model discovery can redirect without attaching any credential`, async () => {
    const pair = await redirectPair((_req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(
        family === "google" ? { models: [{ name: "models/test-model" }] } : { data: [{ id: "test-model" }] },
      ));
    });
    try {
      const models = await listModels(pair.source.baseUrl, { kind: family, timeoutSeconds: 2 });
      assert.deepEqual(models, [{ id: "test-model" }]);
      assert.equal(pair.source.requests.length, 1);
      assert.equal(pair.target.requests.length, 1);
      for (const request of [...pair.source.requests, ...pair.target.requests]) {
        assert.equal(request.headers.authorization, undefined);
        assert.equal(request.headers["x-api-key"], undefined);
        assert.equal(request.headers["x-goog-api-key"], undefined);
      }
    } finally {
      await closePair(pair);
    }
  });
}

test("mock provider ignores irrelevant malformed HTTP endpoint fields and performs no network call", async () => {
  let calls = 0;
  const fetchImpl: FetchLike = async () => {
    calls += 1;
    throw new Error("mock must not fetch");
  };
  const cfg: ProviderConfig = {
    ...providerConfig("http:///ambiguous", SYNTHETIC_KEY, fetchImpl),
    provider: "mock",
  };
  const provider = buildProvider(cfg, "senior");
  const reply = await provider.chat(MESSAGES);
  assert.equal(typeof reply, "string");
  assert.equal(calls, 0);
});

// ---------------------------------------------------------------------------
// Preset provenance, seed inheritance and persistence
// ---------------------------------------------------------------------------

test("seed environment credentials survive same-origin edits but never cross origins or clearance", () => {
  const seed = presetById("openai")!;
  const env = { OPENAI_API_KEY: SYNTHETIC_KEY };
  const sameOrigin = mergeSeedPresets([storedPreset({
    name: "openai",
    base_url: "https://api.openai.com/proxy/v1",
    api_key: "",
    credential_origin: undefined,
  })])[0];
  assert.equal(presetApiKey(sameOrigin, env), SYNTHETIC_KEY);

  const moved = mergeSeedPresets([storedPreset({
    name: "openai",
    base_url: "https://other.example/v1",
    api_key: "",
    credential_origin: undefined,
  })])[0];
  assert.equal(moved.api_key_env, undefined);
  assert.equal(presetApiKey(moved, env), "");

  const cleared = mergeSeedPresets([storedPreset({
    name: "openai",
    base_url: seed.base_url,
    api_key: "",
    credential_origin: seed.credential_origin,
    api_key_cleared: true,
  })])[0];
  assert.equal(cleared.api_key_env, undefined);
  assert.equal(presetApiKey(cleared, env), "");
});

test("literal and environment-backed preset keys fail closed without matching provenance", () => {
  for (const preset of [
    storedPreset({ credential_origin: undefined }),
    storedPreset({ credential_origin: "" }),
    storedPreset({ credential_origin: "https://other.example" }),
    storedPreset({ api_key: "", api_key_env: "SYNTHETIC_KEY_ENV", credential_origin: undefined }),
    storedPreset({ api_key: "", api_key_env: "SYNTHETIC_KEY_ENV", credential_origin: "https://other.example" }),
  ]) {
    assert.throws(() => presetApiKey(preset, { SYNTHETIC_KEY_ENV: SYNTHETIC_KEY }), /verified endpoint origin/);
  }
  assert.throws(
    () => presetApiKey(storedPreset({ api_key: "", api_key_env: "not-valid!" }), {}),
    /invalid API-key environment reference/,
  );
});

test("settings writes cannot silently rebind a stored preset key to a new origin", () => {
  const tmp = tmpdir();
  try {
    const file = path.join(tmp.root, "settings.json");
    const store = new SettingsStore(file, syntheticBox);
    const initial = storedPreset();
    store.write({}, undefined, [initial]);
    const before = fs.readFileSync(file, "utf-8");

    assert.throws(
      () => store.write({}, undefined, [storedPreset({ base_url: "https://endpoint-b.example/v1", credential_origin: undefined })]),
      /different origin/,
    );
    assert.equal(fs.readFileSync(file, "utf-8"), before, "a refused move leaves the file unchanged");

    store.write({}, undefined, [storedPreset({
      base_url: "https://endpoint-a.example/proxy/v1",
      credential_origin: undefined,
    })]);
    assert.equal(store.readProviders()[0]?.credential_origin, "https://endpoint-a.example");

    store.write({}, undefined, [storedPreset({
      base_url: "https://endpoint-b.example/v1",
      api_key: SYNTHETIC_REPLACEMENT,
      credential_origin: "https://endpoint-b.example",
    })]);
    const moved = store.readProviders()[0];
    assert.equal(moved?.base_url, "https://endpoint-b.example/v1");
    assert.equal(moved?.api_key, SYNTHETIC_REPLACEMENT);
    assert.equal(moved?.credential_origin, "https://endpoint-b.example");
    assert.ok(!fs.readFileSync(file, "utf-8").includes(SYNTHETIC_REPLACEMENT));

    // A stored seed override can carry provenance before its environment
    // reference is inherited at read time. Writing that merged shape to a new
    // origin must not silently rebind the seed credential either.
    store.write({}, undefined, [storedPreset({
      name: "openai",
      base_url: "https://api.openai.com/v1",
      api_key: "",
      credential_origin: "https://api.openai.com",
    })]);
    assert.throws(
      () => store.write({}, undefined, [storedPreset({
        name: "openai",
        base_url: "https://other.example/v1",
        api_key: "",
        api_key_env: "OPENAI_API_KEY",
        credential_origin: undefined,
      })]),
      /different origin/,
    );
  } finally {
    tmp.cleanup();
  }
});

test("role and helper writes cannot silently move an existing key to another origin", () => {
  const tmp = tmpdir();
  try {
    const file = path.join(tmp.root, "settings.json");
    const store = new SettingsStore(file, syntheticBox);
    const role = (baseUrl: string, apiKey: string) => ({
      provider: "openai",
      model: "test-model",
      base_url: baseUrl,
      api_key: apiKey,
    });
    store.write({ senior: role("https://endpoint-a.example/v1", SYNTHETIC_KEY) });
    const before = fs.readFileSync(file, "utf-8");
    assert.throws(
      () => store.write({ senior: role("https://endpoint-b.example/v1", SYNTHETIC_KEY) }),
      /cannot reuse the previous API key/,
    );
    assert.equal(fs.readFileSync(file, "utf-8"), before);
    store.write({ senior: role("https://endpoint-b.example/v1", SYNTHETIC_REPLACEMENT) });
    assert.equal(store.read().senior?.api_key, SYNTHETIC_REPLACEMENT);
    assert.throws(
      () => store.write({ senior: { ...role("https://endpoint-b.example/v1", SYNTHETIC_REPLACEMENT), api_key_cleared: true } }),
      /mutually exclusive/,
    );

    store.write({}, undefined, undefined, role("https://endpoint-a.example/v1", SYNTHETIC_KEY));
    assert.throws(
      () => store.write({}, undefined, undefined, role("https://endpoint-b.example/v1", SYNTHETIC_KEY)),
      /cannot reuse the previous API key/,
    );
    assert.throws(
      () => store.write({ senior: role("http:///ambiguous", "") }),
      /unambiguous/,
    );
  } finally {
    tmp.cleanup();
  }
});

test("settings persist explicit no-auth and reject a preset carrying both key and clearance", () => {
  const tmp = tmpdir();
  try {
    const file = path.join(tmp.root, "settings.json");
    const store = new SettingsStore(file, syntheticBox);
    store.write({}, undefined, [storedPreset({
      api_key: "",
      credential_origin: undefined,
      api_key_cleared: true,
    })]);
    const saved = store.readProviders()[0];
    assert.equal(saved?.api_key, "");
    assert.equal(saved?.api_key_cleared, true);
    assert.equal(saved?.credential_origin, undefined);
    assert.throws(
      () => store.write({}, undefined, [storedPreset({ api_key_cleared: true })]),
      /cannot carry an API key and explicit key clearance/,
    );
  } finally {
    tmp.cleanup();
  }
});

test("TUI preset resolution preserves explicit no-auth against a same-origin sibling key", () => {
  const baseUrl = "http://localhost:1234/v1";
  const state = resolveTuiProviderState({
    snapshot: {
      senior: {
        provider: "openai",
        model: "local",
        provider_ref: "local-noauth",
        base_url: "",
        api_key: "",
      },
      junior: {
        provider: "openai",
        model: "paid",
        provider_ref: "",
        base_url: baseUrl,
        api_key: SYNTHETIC_KEY,
      },
    },
    storedPresets: [storedPreset({
      name: "local-noauth",
      base_url: baseUrl,
      api_key: "",
      credential_origin: undefined,
      api_key_cleared: true,
    })],
    cfg: resolveConfig({ provider: "openai" }),
    env: {},
  });
  assert.equal(state.endpoints.senior.baseUrl, baseUrl);
  assert.equal(state.endpoints.senior.apiKey, "");
  assert.equal(state.endpoints.senior.apiKeyCleared, true);
  assert.equal(state.endpoints.junior.apiKey, SYNTHETIC_KEY);
});
