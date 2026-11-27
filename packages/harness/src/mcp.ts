/**
 * MCP tool loading with role-scoped server assignment — the original
 * prototype's MCP module analogue, built on `@earendil-works/pi-mcp` (the research verdict in
 * research/harnesses/pi-durable-mcp-chord.md: 3.3k LOC MIT client, stdio +
 * streamable-HTTP transports, in-memory transport pair for tests, correct
 * client lifetime).
 *
 * When `--mcp-config` points to a JSON file, the brothers get the tools of
 * those MCP servers while executing a `delegation` — delegation becomes
 * executable instead of purely textual. The config file format is the
 * Claude-Desktop style (`mcpServers` object):
 *
 *     {
 *       "mcpServers": {
 *         "filesystem": {
 *           "command": "npx",
 *           "args": ["-y", "@modelcontextprotocol/server-filesystem", "."],
 *           "timeoutMs": 60000
 *         },
 *         "remote": {
 *           "url": "https://example.com/mcp",
 *           "headers": {"Authorization": "Bearer ..."}
 *         }
 *       }
 *     }
 *
 * Python's `mcp.py` is junior-only (the junior gets every loaded tool). The
 * TS port generalizes per the BACKLOG "Role-scoped tool context"
 * requirement: each entry takes an optional `"role"` field —
 * `"shared" | "senior" | "junior"`, default `"junior"` so plain configs
 * behave exactly like Python's.
 *
 * Plugins can contribute servers of their own (`PluginContext.add_mcp_server`
 * or an exported `mcpServers` object, `src/plugins.ts`; research note R6 in
 * research/harnesses/plugins-pi.md). `mergeMcpConfig` folds those
 * declarations under the configured shape before loading — a configured entry
 * wins a name collision, then the first plugin to contribute the name, and
 * every rejection/collision is a diagnostic. The merge only assembles the
 * same `{mcpServers}` shape this module already accepts, so tool namespacing,
 * the result clip and role routing below are unaffected.
 *
 * Model-facing tool names are namespaced per pi's coding-agent convention
 * (`packages/coding-agent/src/extensions/mcp/tools.ts`):
 * `mcp__<server>__<tool>`, everything but `[A-Za-z0-9_]` replaced by `_`,
 * capped at 64 characters, and a stable `_<sha256 prefix>` suffix when the
 * sanitized name is too long or already taken (two tools sanitizing to the
 * same name). The raw server/tool pair stays available in
 * `McpToolSet.displayNames` (and on each `McpToolEntry`) so transcripts,
 * runtime events and artifacts can render `server/tool` instead of the
 * wire name. This is a deliberate TS-first divergence: Python's `mcp.py`
 * exposes raw MCP tool names and has no namespacing, result cap or per-call
 * timeout — MCP is a TS-port surface, so Python parity is not required.
 *
 * Model-facing text of one result is capped at 20 KiB (`MCP_OUTPUT_MAX_CHARS`,
 * pi's `MCP_OUTPUT_MAX_BYTES`): `output.ts` keeps the head and tail with the
 * shell runner's `...[truncated N chars]...` marker. A run with spill enabled
 * passes `deferOutputBounds: true` instead, so the full sanitized text reaches
 * the harness's spill layer (which saves it and applies its own bounded
 * preview); without spill the clip is unchanged. Each tool call gets a
 * per-call `timeoutMs` (default 60 s, overridable per server entry) so a
 * hung server cannot stall the run; a timeout comes back as an
 * `MCP tool error: timed out after …` tool result, never a crash. A caller
 * abort still rejects the call (the harness turns that into a tool error).
 *
 * Initialization and tool discovery are bounded per server: pi-mcp arms a
 * timeout on `initialize`/`tools/list` requests, but `client.connect` ends
 * with an awaited `notifications/initialized` notification whose
 * streamable-HTTP transport POST carries no request timeout — a server that
 * answers `initialize` then hangs that POST would stall `loadMcpTools`
 * forever. `connect` + `listTools` therefore run under one per-server
 * deadline (the entry's `timeoutMs`, default {@link MCP_DEFAULT_TIMEOUT_MS},
 * overridable through `McpLoadOptions.connectTimeoutMs`): on timeout the
 * server lands in `errors` like any other failure, its client is closed
 * through the same bounded discipline as {@link closeMcpClientBounded} (the
 * cleanup grace is the smaller of {@link MCP_CLOSE_TIMEOUT_MS} and the
 * deadline), and the remaining servers still load. The raced connect keeps
 * unwinding in-process when it settles late — it can neither reject
 * unhandled nor add the failed server's tools.
 *
 * `loadMcpTools` returns `(tools, client, errors)` as an object —
 * keep `client` referenced for as long as the tools may be used, because it
 * holds the open stdio/HTTP connections; `client.close()` is idempotent.
 * Callers releasing a finished run should close through
 * `closeMcpClientBounded` (default grace {@link MCP_CLOSE_TIMEOUT_MS}): a
 * wedged server transport must not pin the run's worker/session slot, and
 * the timeout diagnostic lands on the caller's warning channel.
 * A server that fails to start is recorded in `errors` and skipped; the
 * run continues with the remaining servers (fail-soft, as in Python).
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";

import {
  McpClient,
  McpTimeoutError,
  StdioTransport,
  StreamableHttpTransport,
  toLlmContent,
  type CallToolResult,
  type McpTransport,
  type Tool as McpTool,
} from "@earendil-works/pi-mcp";

import { boundOutput, sanitizeOutput } from "./output.ts";
import type { PluginMcpServer } from "./plugins.ts";
import type { Tool } from "./provider.ts";

/** Which brother belt an MCP server's tools join (default "junior"). */
export type McpServerRole = "shared" | "senior" | "junior";

export const MCP_SERVER_ROLES: readonly McpServerRole[] = ["shared", "senior", "junior"];

/** Cap for model-facing MCP tool names (the provider limit pi targets). */
export const MCP_TOOL_NAME_MAX_LENGTH = 64;

/** Maximum server-controlled description characters forwarded to a model. */
export const MCP_TOOL_DESCRIPTION_MAX_CHARS = 4 * 1024;

/** Maximum serialized input-schema characters forwarded to a model. */
export const MCP_TOOL_SCHEMA_MAX_CHARS = 64 * 1024;

/** Model-facing text of one MCP result beyond this is cut in the middle
 *  (20 KiB, pi's `MCP_OUTPUT_MAX_BYTES`). Measured in characters, matching
 *  `output.ts`'s bounded-window convention. */
export const MCP_OUTPUT_MAX_CHARS = 20 * 1024;

/** Per-tool-call timeout when a server entry does not set `timeoutMs`. */
export const MCP_DEFAULT_TIMEOUT_MS = 60_000;

/**
 * Bound for `client.close()` when a run releases its MCP connections (the
 * same 5 s grace `serve` shutdown uses for in-flight runs to unwind). A
 * close that cannot settle within the grace is treated as wedged: the caller
 * is released (one honest diagnostic) and the client unwinds in-process.
 */
export const MCP_CLOSE_TIMEOUT_MS = 5_000;

/** One `mcpServers` entry: a stdio command spec or a streamable-HTTP spec. */
export interface McpServerSpec {
  /** stdio transport: executable to spawn. */
  command?: string;
  args?: string[];
  cwd?: string;
  /** Environment for the spawned server; `${VAR}` references expand from
   *  `process.env` (the pi coding-agent config shape — python passes `env`
   *  verbatim, so this is a deliberate TS extension). */
  env?: Record<string, string>;
  /** streamable-HTTP transport: server endpoint. */
  url?: string;
  headers?: Record<string, string>;
  /** Role scope for the server's tools (default "junior", matching Python). */
  role?: McpServerRole;
  /** Per-tool-call timeout in milliseconds (default 60 s). Must be a
   *  positive finite number; an invalid value skips the server with an
   *  error entry, like an invalid role. */
  timeoutMs?: number;
}

/** The top-level shape of an `--mcp-config` JSON file. */
export interface McpServersConfig {
  mcpServers: Record<string, McpServerSpec>;
}

/** The `--mcp-config` file shape (an alias kept for the merge signature). */
export type McpConfigFileShape = McpServersConfig;

/** Characters allowed in an MCP server name (`mcpServers` key). */
const MCP_SERVER_NAME_RE = /^[a-z0-9_-]+$/;

/**
 * True for a usable `mcpServers` key / `PluginContext.add_mcp_server` name:
 * a non-empty `[a-z0-9_-]+` string (the same class plugin file names use).
 */
export function isValidMcpServerName(name: unknown): name is string {
  return typeof name === "string" && MCP_SERVER_NAME_RE.test(name);
}

/**
 * Minimal shape check for one `mcpServers` entry (or a plugin-contributed
 * declaration). Returns a diagnostic string, or `null` when the entry is
 * something `loadMcpTools` can attempt.
 *
 * Only the fields that decide whether a transport can even be built are
 * checked — a non-empty `command` (stdio) or `url` (streamable HTTP), the
 * optional `role`, and a positive `timeoutMs`. Other keys (including a
 * `transport`/`type` discriminator some configs carry) pass through
 * untouched; anything else is `loadMcpTools`' per-server fail-soft business.
 */
export function mcpServerSpecIssue(config: unknown): string | null {
  if (config === null || typeof config !== "object" || Array.isArray(config)) {
    return "entry must be an object";
  }
  const spec = config as Record<string, unknown>;
  const command = spec.command;
  const url = spec.url;
  if (command !== undefined && typeof command !== "string") {
    return "'command' must be a string";
  }
  if (url !== undefined && typeof url !== "string") {
    return "'url' must be a string";
  }
  const hasCommand = typeof command === "string" && command.trim() !== "";
  const hasUrl = typeof url === "string" && url.trim() !== "";
  if (!hasCommand && !hasUrl) {
    return "entry needs a non-empty 'command' (stdio) or 'url' (http)";
  }
  const role = spec.role;
  if (role !== undefined && !MCP_SERVER_ROLES.includes(role as McpServerRole)) {
    return `invalid role ${JSON.stringify(role)} (use shared|senior|junior)`;
  }
  const timeoutMs = spec.timeoutMs;
  if (
    timeoutMs !== undefined &&
    (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0)
  ) {
    return "invalid timeoutMs (must be a positive number of milliseconds)";
  }
  return null;
}

/** The merged config plus the notes generated while merging. */
export interface McpConfigMergeResult {
  /** `{mcpServers: {...}}` — ready for `loadMcpTools` (or a config file). */
  config: McpConfigFileShape;
  /** Collisions and rejected declarations, one line each; never thrown. */
  diagnostics: string[];
}

/**
 * Merge plugin-contributed server declarations under a base `--mcp-config`
 * shape (research/harnesses/plugins-pi.md R6: names registered by a plugin
 * lose to the configured entry).
 *
 * Precedence, first match wins, all recorded in `diagnostics`:
 * 1. a base `mcpServers` entry with the same name (config wins);
 * 2. the first plugin to contribute a name (`pluginServers` order — first
 *    wins);
 * 3. a declaration whose name/config `mcpServerSpecIssue` rejects.
 *
 * The base object is never mutated: the result owns a fresh `mcpServers`
 * map, and contributed specs are shallow-copied. `loadMcpTools` accepts the
 * result directly (`{mcpServers}`), so the merge changes nothing downstream
 * — namespacing (`mcp__<server>__<tool>`), the 20 KiB result clip and
 * per-server role routing are untouched.
 */
export function mergeMcpConfig(
  base: McpConfigFileShape | null,
  pluginServers: readonly PluginMcpServer[] = [],
): McpConfigMergeResult {
  const diagnostics: string[] = [];
  const merged: Record<string, McpServerSpec> = {};
  const baseServers = base === null || base === undefined ? undefined : base.mcpServers;
  if (baseServers !== undefined && baseServers !== null) {
    if (typeof baseServers !== "object" || Array.isArray(baseServers)) {
      diagnostics.push("MCP config: 'mcpServers' must be an object; using an empty base");
    } else {
      for (const [name, spec] of Object.entries(baseServers)) merged[name] = spec;
    }
  }
  const configured = new Set(Object.keys(merged));
  const contributor = new Map<string, string>();
  for (const entry of pluginServers) {
    const name: unknown = (entry as { name?: unknown } | null | undefined)?.name;
    const config: unknown = (entry as { config?: unknown } | null | undefined)?.config;
    const rawPlugin: unknown = (entry as { plugin?: unknown } | null | undefined)?.plugin;
    const plugin =
      typeof rawPlugin === "string" && rawPlugin !== "" ? rawPlugin : "(unknown plugin)";
    if (!isValidMcpServerName(name)) {
      diagnostics.push(
        `MCP server ${JSON.stringify(name)} from plugin ${JSON.stringify(plugin)} ignored: ` +
          `name must match ${MCP_SERVER_NAME_RE.source}`,
      );
      continue;
    }
    const issue = mcpServerSpecIssue(config);
    if (issue !== null) {
      diagnostics.push(
        `MCP server ${JSON.stringify(name)} from plugin ${JSON.stringify(plugin)} ignored: ${issue}`,
      );
      continue;
    }
    if (configured.has(name)) {
      diagnostics.push(
        `MCP server ${JSON.stringify(name)} from plugin ${JSON.stringify(plugin)} ignored: ` +
          "already configured (config wins)",
      );
      continue;
    }
    const first = contributor.get(name);
    if (first !== undefined) {
      diagnostics.push(
        `MCP server ${JSON.stringify(name)} from plugin ${JSON.stringify(plugin)} ignored: ` +
          `already contributed by plugin ${JSON.stringify(first)} (first wins)`,
      );
      continue;
    }
    contributor.set(name, plugin);
    merged[name] = { ...(config as Record<string, unknown>) } as McpServerSpec;
  }
  return { config: { mcpServers: merged }, diagnostics };
}

/**
 * Owns the connected MCP clients for one `loadMcpTools` call. The caller
 * keeps this alive for the whole run and closes it on return — the analogue
 * of holding the Python `MultiServerMCPClient` reference.
 */
export interface McpToolClient {
  /** Names of the servers that connected successfully. */
  readonly servers: string[];
  /** Idempotent: closes every owned client/transport; safe to call twice. */
  close(): Promise<void>;
}

/**
 * Close an MCP tool client with a bounded wait ({@link MCP_CLOSE_TIMEOUT_MS}
 * unless `timeoutMs` overrides it). The run is over at this point: a close
 * that cannot settle within the grace (a wedged server transport) must not
 * pin the caller's worker/session slot, so the wait resolves after the grace
 * and reports ONE diagnostic through `onTimeout` while the client keeps
 * unwinding in-process. A close that settles normally resolves immediately
 * with no diagnostic; a close that rejects before the grace propagates
 * (unchanged from an unbounded `close()`).
 *
 * Timer discipline (the Node 22 event-loop hazard): the race timer stays
 * REF'd and is cleared in `finally` as soon as the race settles, so neither
 * a wedged close nor a fast close leaves a timer on the loop.
 */
export async function closeMcpClientBounded(
  client: McpToolClient | null | undefined,
  options: {
    timeoutMs?: number;
    onTimeout?: (message: string) => void;
  } = {},
): Promise<void> {
  if (client == null) return;
  const timeoutMs = options.timeoutMs ?? MCP_CLOSE_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      client.close(),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          options.onTimeout?.(
            `MCP client close did not settle within ${timeoutMs} ms ` +
              `(servers: ${client.servers.join(", ") || "none"}); ` +
              "the run is released and the client unwinds in the background",
          );
          resolve();
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Run `client.connect(transport)` + `listTools()` under one deadline.
 * pi-mcp times out `initialize`/`tools/list` requests, but `connect` ends
 * with an awaited `notifications/initialized` notification whose transport
 * send has no timeout — a server that answers `initialize` then hangs that
 * send would otherwise stall `loadMcpTools` without bound. On expiry the
 * raced promise rejects with a timeout error; the connect keeps unwinding
 * in-process, and because `Promise.race` subscribed to it its late
 * settlement can neither reject unhandled nor touch the caller's state.
 *
 * Timer discipline matches {@link closeMcpClientBounded}: the race timer
 * stays REF'd and is cleared in `finally` as soon as the race settles.
 */
async function connectAndListToolsBounded(
  client: McpClient,
  transport: McpTransport,
  timeoutMs: number,
): Promise<McpTool[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        await client.connect(transport);
        return client.listTools();
      })(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error(
              `initialization timed out after ${timeoutMs} ms ` +
                "(connect + tools/list did not settle)",
            ),
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
export interface McpLoadOptions {
  /** Build the transport for a server (defaults to stdio / streamable-HTTP
   *  from the spec). Hermetic tests return pi-mcp's `InMemoryTransport`. */
  transportFor?(serverName: string, spec: McpServerSpec): McpTransport;
  /**
   * Override the per-server `connect` + `listTools` deadline for every
   * server (the per-entry `timeoutMs` wins when this is unset; tests set a
   * short value so the production default is never waited out). Invalid
   * values (non-positive / non-finite) are ignored.
   */
  connectTimeoutMs?: number;
  /**
   * Keep sanitized MCP text unbounded (no 20 KiB clip) so the calling
   * harness's spill layer can save the full output and show a bounded
   * preview. Enable only when the run also passes `HarnessOptions.spill`;
   * without spill the default 20 KiB clip and its truncation marker stay
   * exactly as before.
   */
  deferOutputBounds?: boolean;
}

/**
 * One loaded MCP tool: the harness `Tool` plus the raw server/tool pair and
 * a readable `server/tool` display name for transcripts and artifacts.
 */
export interface McpToolEntry extends Tool {
  /** `server/tool`, the human-facing name when the wire name is namespaced. */
  readonly displayName: string;
  readonly server: string;
  readonly tool: string;
}

/** The `(tools, client, errors)` triple, with the tools split per role scope. */
export interface McpToolSet {
  /** Every loaded tool, all servers. */
  tools: McpToolEntry[];
  sharedTools: McpToolEntry[];
  seniorTools: McpToolEntry[];
  juniorTools: McpToolEntry[];
  /** Namespaced tool name -> readable `server/tool` name. */
  displayNames: Record<string, string>;
  client: McpToolClient;
  /** Per-server failures (`MCP server 'x': ...`); the run continues without them. */
  errors: string[];
}

// informational only — the MCP server does not gate on it
const MCP_CLIENT_NAME = "two-brothers-harness";
const MCP_CLIENT_VERSION = "0.3.0";

/**
 * Namespaced model-facing name for one MCP tool: `mcp__<server>__<tool>`,
 * sanitized to `[A-Za-z0-9_]`, at most 64 characters. When sanitizing makes
 * the name too long or collides with a name `isTaken` reports (another tool
 * in the same listing), the name is truncated and given a stable
 * `_<8 hex>` sha256 suffix derived only from the raw server/tool pair — so
 * the same tool always gets the same name. Ported from pi's coding-agent
 * MCP adapter (`createMcpToolName`).
 */
export function createMcpToolName(
  server: string,
  tool: string,
  isTaken: (name: string) => boolean = () => false,
): string {
  const name = `mcp__${server}__${tool}`.replace(/[^A-Za-z0-9_]/g, "_");
  if (name.length <= MCP_TOOL_NAME_MAX_LENGTH && !isTaken(name)) return name;
  const hash = createHash("sha256").update(`${server}\0${tool}`).digest("hex").slice(0, 8);
  return `${name.slice(0, MCP_TOOL_NAME_MAX_LENGTH - hash.length - 1)}_${hash}`;
}

/** `server/tool` — the readable name kept alongside the namespaced one. */
export function mcpToolDisplayName(server: string, tool: string): string {
  return `${server}/${tool}`;
}

/**
 * Read the MCP config file and return the `mcpServers` mapping. Raises on a
 * missing file or non-object `mcpServers` (mirrors python's
 * `load_mcp_tool_specs`); the CLI turns that into a `[warn]` and continues.
 */
export function loadMcpToolSpecs(configPath: string): Record<string, McpServerSpec> {
  if (!fs.existsSync(configPath)) {
    throw new Error(`MCP config not found: ${configPath}`);
  }
  const data: unknown = JSON.parse(fs.readFileSync(configPath, "utf-8"));
  const servers =
    data && typeof data === "object"
      ? (data as Record<string, unknown>).mcpServers
      : undefined;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
    throw new Error(`MCP config ${configPath}: 'mcpServers' must be an object`);
  }
  return servers as Record<string, McpServerSpec>;
}

/** `${VAR}` expansion for env/header values (undefined vars expand to ""). */
function expandEnvVars(value: string): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) =>
    process.env[name] ?? "",
  );
}

function expandMapping(mapping: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!mapping) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(mapping)) out[key] = expandEnvVars(value);
  return out;
}

/** The default transport for a spec: stdio command or streamable-HTTP URL.
 *  Receives the spec after `${VAR}` expansion (see loadMcpTools). */
function defaultTransport(serverName: string, spec: McpServerSpec): McpTransport {
  if (spec.url) {
    return new StreamableHttpTransport({
      url: spec.url,
      headers: spec.headers,
    });
  }
  if (spec.command) {
    return new StdioTransport({
      command: spec.command,
      args: spec.args ?? [],
      cwd: spec.cwd,
      env: spec.env,
      inheritEnv: true,
      stderr: "pipe",
    });
  }
  throw new Error(`MCP server '${serverName}': entry needs 'command' or 'url'`);
}

/** True for pi-mcp's request timeout (name check covers a duplicated copy). */
function isTimeoutError(exc: unknown): boolean {
  return exc instanceof McpTimeoutError || (exc instanceof Error && exc.name === "McpTimeoutError");
}

/**
 * Render a CallToolResult as the tool-result string our Tool interface
 * returns. `maxChars` undefined keeps the sanitized full text for the harness
 * spill layer; otherwise the historical 20 KiB head+tail clip applies.
 */
function callToolResultToString(result: CallToolResult, maxChars?: number): string {
  const blocks = toLlmContent(result);
  const parts = blocks.map((block) =>
    "text" in block && typeof block.text === "string"
      ? block.text
      : `[${block.type} content]`,
  );
  const raw = sanitizeOutput(parts.join("\n").trim());
  const text = maxChars === undefined ? raw : boundOutput(raw, maxChars).text;
  if (result.isError) return `MCP tool error: ${text || "unknown error"}`;
  return text || "(empty result)";
}

function boundedMcpDescription(value: unknown): string {
  const text = sanitizeOutput(typeof value === "string" ? value : "");
  return text.length <= MCP_TOOL_DESCRIPTION_MAX_CHARS
    ? text
    : `${text.slice(0, MCP_TOOL_DESCRIPTION_MAX_CHARS - 1)}…`;
}

function boundedMcpSchema(value: unknown): Record<string, unknown> {
  const fallback: Record<string, unknown> = {
    type: "object",
    properties: {},
    additionalProperties: false,
    description: `MCP input schema omitted: exceeded ${MCP_TOOL_SCHEMA_MAX_CHARS} characters`,
  };
  if (value === null || typeof value !== "object" || Array.isArray(value)) return fallback;
  try {
    const serialized = JSON.stringify(value);
    if (serialized !== undefined && serialized.length <= MCP_TOOL_SCHEMA_MAX_CHARS) {
      return value as Record<string, unknown>;
    }
  } catch {
    return fallback;
  }
  return fallback;
}

/** Convert one MCP tool listing into our `Tool` (execution via `client.callTool`). */
function mcpToolToTool(
  serverName: string,
  tool: McpTool,
  client: McpClient,
  timeoutMs: number,
  isTaken: (name: string) => boolean,
  deferOutputBounds: boolean,
): McpToolEntry {
  const displayName = mcpToolDisplayName(serverName, tool.name);
  return {
    name: createMcpToolName(serverName, tool.name, isTaken),
    displayName,
    server: serverName,
    tool: tool.name,
    description: boundedMcpDescription(tool.description ?? `MCP tool '${tool.name}'`),
    parameters: boundedMcpSchema(tool.inputSchema ?? { type: "object", properties: {} }),
    // MCP annotations are advisory server claims. Only an explicit read-only
    // hint opts out; destructiveHint/idempotentHint/openWorldHint never imply
    // safety, and absent/malformed hints fail closed as external mutation.
    mutability: tool.annotations?.readOnlyHint === true ? "none" : "external",
    execute: async (args: Record<string, unknown>, signal?: AbortSignal): Promise<string> => {
      try {
        return callToolResultToString(
          await client.callTool(tool.name, args ?? {}, { signal, timeoutMs }),
          deferOutputBounds ? undefined : MCP_OUTPUT_MAX_CHARS,
        );
      } catch (exc) {
        // a hung tool call is a tool error for the model, not a crashed run;
        // caller aborts keep rejecting (the harness turns them into errors)
        if (isTimeoutError(exc)) {
          return `MCP tool error: timed out after ${timeoutMs} ms calling '${displayName}'`;
        }
        throw exc;
      }
    },
  };
}

class McpToolClientHandle implements McpToolClient {
  readonly servers: string[] = [];
  private readonly clients: McpClient[] = [];
  private closing: Promise<void> | null = null;

  add(serverName: string, client: McpClient): void {
    this.servers.push(serverName);
    this.clients.push(client);
  }

  close(): Promise<void> {
    // idempotent, like pi-mcp's own close: a second call is a no-op
    this.closing ??= (async () => {
      await Promise.all(
        this.clients.map((client) => client.close().catch(() => undefined)),
      );
    })();
    return this.closing;
  }
}

/**
 * Connect to the configured MCP servers and load all their tools, split by
 * role scope. Per-server failures are collected in `errors` and skipped —
 * a bad server must not kill the run (python: "the junior continues
 * text-only").
 */
export async function loadMcpTools(
  config: string | McpServersConfig,
  options: McpLoadOptions = {},
): Promise<McpToolSet> {
  const servers =
    typeof config === "string" ? loadMcpToolSpecs(config) : config.mcpServers;

  const tools: McpToolEntry[] = [];
  const byRole: Record<McpServerRole, McpToolEntry[]> = { shared: [], senior: [], junior: [] };
  const displayNames: Record<string, string> = {};
  const usedNames = new Set<string>();
  const errors: string[] = [];
  const handle = new McpToolClientHandle();

  for (const [name, spec] of Object.entries(servers)) {
    if (!spec || typeof spec !== "object") {
      errors.push(`MCP server '${name}': entry must be an object`);
      continue;
    }
    const role: McpServerRole = spec.role ?? "junior";
    if (!MCP_SERVER_ROLES.includes(role)) {
      errors.push(
        `MCP server '${name}': invalid role '${String(role)}' (use shared|senior|junior)`,
      );
      continue;
    }
    if (!spec.url && !spec.command) {
      errors.push(`MCP server '${name}': entry needs 'command' or 'url'`);
      continue;
    }
    const timeoutMs = spec.timeoutMs ?? MCP_DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      errors.push(
        `MCP server '${name}': invalid timeoutMs '${String(spec.timeoutMs)}' (must be a positive number)`,
      );
      continue;
    }
    const connectTimeoutMs =
      options.connectTimeoutMs !== undefined &&
      Number.isFinite(options.connectTimeoutMs) &&
      options.connectTimeoutMs > 0
        ? options.connectTimeoutMs
        : timeoutMs;
    const client = new McpClient({ name: MCP_CLIENT_NAME, version: MCP_CLIENT_VERSION });
    try {
      // effective spec: ${VAR} references in env/headers expand from
      // process.env before the transport sees them
      const effective: McpServerSpec = {
        ...spec,
        env: expandMapping(spec.env),
        headers: expandMapping(spec.headers),
      };
      const transport = options.transportFor
        ? options.transportFor(name, effective)
        : defaultTransport(name, effective);
      const listed = await connectAndListToolsBounded(client, transport, connectTimeoutMs);
      const converted = listed.map((tool) => {
        const entry = mcpToolToTool(
          name,
          tool,
          client,
          timeoutMs,
          (candidate) => usedNames.has(candidate),
          options.deferOutputBounds === true,
        );
        usedNames.add(entry.name);
        displayNames[entry.name] = entry.displayName;
        return entry;
      });
      handle.add(name, client);
      tools.push(...converted);
      byRole[role].push(...converted);
    } catch (exc) {
      // a bad server must not kill the run: record, close the partial
      // connection, and continue with the remaining servers. The cleanup
      // close is bounded (the smaller of the close grace and the server's
      // own deadline): a server that could not initialize in time must not
      // pin the load on its way out either. Close failures stay swallowed,
      // exactly like the historical unbounded close; the one `errors`
      // entry above is the single report.
      errors.push(`MCP server '${name}': ${exc instanceof Error ? exc.message : String(exc)}`);
      await closeMcpClientBounded(
        { servers: [name], close: () => client.close() },
        { timeoutMs: Math.min(MCP_CLOSE_TIMEOUT_MS, connectTimeoutMs) },
      ).catch(() => undefined);
    }
  }

  return {
    tools,
    sharedTools: byRole.shared,
    seniorTools: byRole.senior,
    juniorTools: byRole.junior,
    displayNames,
    client: handle,
    errors,
  };
}