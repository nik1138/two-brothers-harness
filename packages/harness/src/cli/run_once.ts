/**
 * Run execution: live run, output, signals, MCP/plugin wiring.
 *
 * Extracted as a BE-R5 slice.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { acceptanceSummaryLine, harnessAcceptanceOptions, type AcceptanceConfig } from "../acceptance.ts";
import {
  compactionSettingsFromConfig,
  maxTokensForRole,
  runBudgetFromConfig,
  thinkingBudgetForRole,
  validateRunConfig,
  type Config,
} from "../config.ts";
import {
  estimateRoleCost,
  estimateRunCostFromUsage,
  type CostEstimate,
} from "../cost.ts";
import { SharedContext } from "../context.ts";
import {
  createLiveTranscript,
  humanFooter,
  paintRole,
  renderMessages,
  roleUsageLines,
  sanitizeOneLine,
} from "../clilayout.ts";
import { plainCliStyle, terminalWidth, type CliStyle } from "../clistyle.ts";
import {
  TwoBrothersHarness,
  WORK_MODE_NO_WORKSPACE_WARNING,
  type ToolScopes,
} from "../harness.ts";
import {
  closeMcpClientBounded,
  loadMcpToolSpecs,
  loadMcpTools,
  mergeMcpConfig,
  type McpConfigFileShape,
  type McpToolSet,
} from "../mcp.ts";
import {
  buildProvider,
  DEFAULT_PROVIDER_KIND,
  resolveProviderKind,
  roleProviderKind,
  type Provider,
} from "../provider.ts";
import type { PluginBindings, PluginDiagnosticEntry } from "../plugins.ts";
import type { RuntimeEvent } from "../runevents.ts";
import { toNdjsonLine, type StreamEvent } from "../runstream.ts";
import {
  installTurnSignalHandlers,
  TURN_CANCEL_BUDGET_MS,
  turnSignalExitCode,
  waitForTurnOutcome,
  type TurnSignalEmitter,
  type TurnSignalName,
} from "../turnsignal.ts";
import { resolveCredentialPair } from "../credential_origin.ts";
import { approvalModeWarning } from "../permissions.ts";
import { repeatToolGuardFromEnv } from "../repeatguard.ts";
import type { RoleEndpoint } from "../runtime.ts";
import type { PromptAuditEntry } from "../harness.ts";
import { paintWarningPrefix, type CliIO, type OutputMode } from "./args.ts";
import { cliEndpoints, mergePluginScopes, type CliRunResources } from "./run_common.ts";

export function workModeWithoutToolsWarning(
  mode: Config["mode"],
  workspaceBound = false,
): string | null {
  if (mode !== "work") return null;
  if (workspaceBound) return null;
  return WORK_MODE_NO_WORKSPACE_WARNING;
}

/** Loose view of a `UsageTotals` (or an empty object) for CLI rendering. */
interface UsageView {
  input_tokens?: unknown;
  output_tokens?: unknown;
  cached_tokens?: unknown;
  cache_write_tokens?: unknown;
  prompt_tokens?: unknown;
  model_calls?: unknown;
}

function usageInt(value: unknown): number {
  const num = Number(value ?? 0) || 0;
  return Number.isFinite(num) ? num : 0;
}

/** The token-usage footer: `tokens: in/out (cache N%, M model calls)`. */
export function usageLine(usage: UsageView, style: CliStyle = plainCliStyle): string {
  const inp = usageInt(usage.input_tokens);
  const prompt = usage.prompt_tokens === undefined ? inp : usageInt(usage.prompt_tokens);
  const out = usageInt(usage.output_tokens);
  const cached = usageInt(usage.cached_tokens);
  const written = usageInt(usage.cache_write_tokens);
  const calls = usageInt(usage.model_calls);
  const pct =
    prompt > 0 ? Math.min(100, Math.round((cached * 100) / prompt)) : cached > 0 ? 100 : 0;
  const write = written > 0 ? `, ${written} written` : "";
  return (
    `${style.paint("muted", "tokens:")} ` +
    `${prompt}/${out} (cache ${pct}%${write}, ${calls} model calls)`
  );
}

/**
 * The run's cost estimate, when the merged usage can be attributed to one
 * model and one prompt-cache family: the harness reports one merged counter
 * set, not per-role splits, so mixed models stay unknown, and cache tokens are
 * priced with the same family mapping the server and TUI use (a CLI run against
 * Anthropic must not price cache reads/writes at the full input rate). `null`
 * when unknown — the caller prints no line and JSON carries `null`.
 */
export function estimateRunCost(cfg: Config, usage: UsageView): CostEstimate | null {
  return estimateRunCostFromUsage({
    seniorModel: cfg.seniorModel,
    juniorModel: cfg.juniorModel,
    seniorFamily: roleProviderKind(cfg, undefined, "senior"),
    juniorFamily: roleProviderKind(cfg, undefined, "junior"),
    usage,
  });
}

/**
 * Per-role cost estimates, additive to the merged {@link estimateRunCost}:
 * each half is priced from that role's own model and its own split counters,
 * so a mixed-model or mixed-family run can report both halves while the merged
 * `cost` stays `null` (its single-model rule is unchanged). A role with no
 * measured call gets `null`; the whole value is `null` when no half can be
 * priced, so `--json` omits the key instead of carrying a pair of nulls.
 */
export interface RoleCostView {
  senior: CostEstimate | null;
  junior: CostEstimate | null;
}

/** The per-role cost view for a run's split, or null when nothing is priced. */
export function estimateRunCostByRole(
  cfg: Config,
  usageByRole:
    | { senior?: UsageView | null; junior?: UsageView | null }
    | null
    | undefined,
): RoleCostView | null {
  if (usageByRole === null || usageByRole === undefined) return null;
  const view: RoleCostView = { senior: null, junior: null };
  for (const role of ["senior", "junior"] as const) {
    const usage = usageByRole[role];
    if (usage === null || usage === undefined) continue;
    if (usageInt(usage.model_calls) <= 0) continue;
    view[role] = estimateRoleCost({
      model: role === "senior" ? cfg.seniorModel : cfg.juniorModel,
      family: roleProviderKind(cfg, undefined, role),
      usage,
    });
  }
  return view.senior === null && view.junior === null ? null : view;
}

/** The role totals the split lines append (`null` = unpriced, segment omitted). */
function roleCostTotals(view: RoleCostView | null): {
  senior: number | null;
  junior: number | null;
} | null {
  if (view === null) return null;
  return {
    senior: view.senior === null ? null : view.senior.totalCost,
    junior: view.junior === null ? null : view.junior.totalCost,
  };
}

/** `cost: $0.0300 (in 4000 / out 2000 tokens)`, or null when not estimable. */
export function costLine(
  cfg: Config,
  usage: UsageView,
  style: CliStyle = plainCliStyle,
): string | null {
  const cost = estimateRunCost(cfg, usage);
  if (cost === null) return null;
  return (
    `${style.paint("muted", "cost:")} ` +
    `${style.paint("strong", `$${cost.totalCost.toFixed(4)}`)} ` +
    style.paint(
      "muted",
      `(in ${usageInt(usage.input_tokens)} / out ${usageInt(usage.output_tokens)} tokens)`,
    )
  );
}

/**
 * A per-run provider diagnostic sink: `[warn]` lines reach stderr (never
 * stdout, so `--mode json` / `--json` / `--stream` stay parseable), at most
 * three per run. These are diagnostics, not `--verbose` output — a slow
 * endpoint should say something without the operator opting in. The optional
 * style paints only the leading `[warn]` marker.
 */
export function providerWarningSink(
  io: CliIO,
  limit = 3,
  style: CliStyle = plainCliStyle,
): (line: string) => void {
  let emitted = 0;
  return (line) => {
    if (emitted >= limit) return;
    emitted += 1;
    io.error(paintWarningPrefix(style, line));
  };
}

/**
 * Human verb for one provider-call node kind (`consult` → `consulting`), so
 * the live activity line reads `· senior consulting…` instead of repeating
 * the protocol kind. Unknown kinds fall back to the kind itself.
 */
const ACTIVITY_VERBS: Readonly<Record<string, string>> = {
  consult: "consulting",
  delegation: "delegating",
  proposal: "proposing",
  deliverable: "delivering",
  review: "reviewing",
  verify: "verifying",
  decision: "deciding",
  answer: "answering",
  message: "replying",
};

/**
 * The compact live activity row for one typed runtime event, or `null` when
 * the event has no operator-facing progress (run status, approvals, errors —
 * the transcript, footer and stderr already report those).
 *
 * `prompt_audit` fires immediately before each provider call, so the row is
 * visible while the model is working rather than only after the reply;
 * `tool_started` / a non-ok `tool_completed` mirror tool work. The rows are
 * deliberately plain text (no spinner frames): they stay honest on slow
 * provider waits, need no terminal cursor control, and are width/color-safe
 * through `clilayout.ts`.
 */
export function activityForEvent(event: RuntimeEvent): string | null {
  switch (event.type) {
    case "prompt_audit": {
      const role = sanitizeOneLine(event.role);
      const kind = sanitizeOneLine(event.kind);
      const verb = ACTIVITY_VERBS[kind] ?? (kind !== "" ? kind : "working");
      return `${role} ${verb}…`;
    }
    case "tool_started": {
      const actor = sanitizeOneLine(event.actor);
      const tool = sanitizeOneLine(event.tool);
      return actor !== "" ? `${actor} tool ${tool}…` : `tool ${tool}…`;
    }
    case "tool_completed": {
      // A successful call needs no completion row: its start row already said
      // the tool is running. Errors/denials/blocks are worth an explicit line.
      if (event.status === "ok") return null;
      return `tool ${sanitizeOneLine(event.tool)} ${sanitizeOneLine(event.status)}`;
    }
    default:
      return null;
  }
}

/** Options for one `runOnce` turn (`run`, and every chat REPL turn). */
export interface RunOnceOptions {
  /** `--mcp-config` file path. */
  mcpConfig?: string;
  outputMode?: OutputMode;
  resources?: CliRunResources;
  /** `--stream-tokens`: token deltas as `token` stream records (needs `--stream`). */
  streamTokens?: boolean;
  /** Per-turn cooperation mode; a command's frontmatter `mode` overrides it. */
  mode?: Config["mode"];
  /** Validated executable acceptance gate configuration for this turn. */
  acceptance?: AcceptanceConfig;
  /**
   * Bare `--json` in `--mode print`: print the decision object as JSON on the
   * last stdout line. This is keyed on the FLAG, not on `Config.jsonOut`:
   * `TWO_BROTHERS_JSON` is a whole output mode (the machine object), and an
   * explicit `--mode print` wins over it, so the env var never narrows a print
   * run to the decision object.
   */
  jsonDecision?: boolean;
  /** Terminal style for the human text mode (machine modes always stay plain). */
  style?: CliStyle;
  /**
   * Live-transcript override from `--live`/`--no-live`: `false` never
   * streams live, `true` may stream when stdout is a TTY, `undefined` keeps
   * the default (live on a TTY only). Live is always disabled for machine
   * output modes and for a non-TTY sink, so piped bytes never change.
   */
  live?: boolean;
  /**
   * An extra SIGINT-only cancellation source for this turn (the chat REPL
   * passes its readline interface: while a turn is active readline consumes a
   * terminal Ctrl+C itself, so the process signal would never fire). Removed
   * when the turn settles.
   */
  cancelEmitter?: TurnSignalEmitter;
  /**
   * `--resume` only: the context was loaded from the session file, so an
   * identical re-submitted task is not appended a second time. A fresh
   * `run`/chat turn leaves this unset and appends (a repeated prompt is a
   * real new turn).
   */
  dedupeInitialTask?: boolean;
}

/**
 * The per-call token segment appended to a verbose prompt-audit row: additive
 * and empty when the provider tracks no usage, e.g.
 * `; tokens 120 in / 30 out, cache 40%, write 10`. Counters are normalized the
 * same way as the footer (family `prompt_tokens` wins; `cache` is
 * `cached / prompt`), so a cache read or write is attributable to the node
 * kind and tool belt of the row it belongs to.
 */
function auditUsageSuffix(usage: PromptAuditEntry["usage"]): string {
  if (usage === undefined) return "";
  const input = usageInt(usage.input_tokens);
  const prompt = usage.prompt_tokens === undefined ? input : usageInt(usage.prompt_tokens);
  const output = usageInt(usage.output_tokens);
  const cached = usageInt(usage.cached_tokens);
  const written = usageInt(usage.cache_write_tokens);
  const percent =
    prompt > 0 ? Math.min(100, Math.round((cached * 100) / prompt)) : cached > 0 ? 100 : 0;
  const parts = [`tokens ${prompt} in / ${output} out`];
  if (cached > 0) parts.push(`cache ${percent}%`);
  if (written > 0) parts.push(`write ${written}`);
  return `; ${parts.join(", ")}`;
}

/**
 * One line per provider call: the assembled section names, the tool belt
 * offered, and both prompt lengths. Names and sizes only — never bodies.
 * The role is painted with its transcript token and the node kind is `dim`.
 */
function renderPromptAudits(
  audits: PromptAuditEntry[],
  style: CliStyle = plainCliStyle,
): string {
  if (audits.length === 0) return "";
  const lines = [style.paint("strong", "prompt audits:")];
  for (const audit of audits) {
    const tools = audit.tools.length > 0 ? audit.tools.join(", ") : "(none)";
    lines.push(
      `  ${paintRole(style, audit.role)} ${style.dim(audit.kind)}: ` +
        `${audit.sections.join(" > ")}; tools: ${tools}; ` +
        `system ${audit.systemChars} chars, user ${audit.userChars} chars` +
        auditUsageSuffix(audit.usage),
    );
  }
  return lines.join("\n");
}

/**
 * Per-role provider instances for the native families. The harness builds
 * OpenAI-compatible providers from `endpoints` itself (and dispatches the
 * shared config through `buildProvider`), but its endpoint path knows only
 * `openai`/`mock`; anthropic and google roles therefore travel through the
 * harness's per-role provider override seam (`options.senior`/`junior`).
 * Roles on the default family are left alone so the existing path is
 * byte-stable — unless a per-role output cap (`TWO_BROTHERS_SENIOR_MAX_TOKENS`
 * / `_JUNIOR_MAX_TOKENS`) applies: the harness's provider construction takes
 * only the run-level cap, so a capped role's provider is built here instead.
 */
function nativeProviders(
  cfg: Config,
  endpoints: { senior: RoleEndpoint; junior: RoleEndpoint } | undefined,
  onWarning?: (line: string) => void,
): { senior?: Provider; junior?: Provider } {
  if (cfg.provider !== "openai") return {}; // mock roles never reach the network
  const out: { senior?: Provider; junior?: Provider } = {};
  for (const role of ["senior", "junior"] as const) {
    const kind = resolveProviderKind(cfg, role);
    const maxTokens = maxTokensForRole(cfg, role);
    if (kind === DEFAULT_PROVIDER_KIND && maxTokens === undefined) continue;
    const endpoint = endpoints?.[role];
    const pair = resolveCredentialPair(endpoint, cfg, `${role} endpoint`, endpoint?.apiKeyCleared === true);
    out[role] = buildProvider(
      {
        provider: cfg.provider,
        kind,
        baseUrl: pair.baseUrl,
        apiKey: pair.apiKey,
        seniorModel: cfg.seniorModel,
        juniorModel: cfg.juniorModel,
        model: endpoint?.model || (role === "senior" ? cfg.seniorModel : cfg.juniorModel),
        temperature: cfg.temperature,
        timeout: cfg.timeout,
        retries: cfg.retries,
        contextWindow: cfg.contextWindow,
        maxTokens,
        // Extended thinking is Anthropic-only; buildProvider forwards the
        // field and every other adapter ignores it (request bytes unchanged).
        thinkingBudgetTokens: thinkingBudgetForRole(cfg, role),
        sessionId: cfg.sessionId,
        sessionFile: cfg.sessionFile,
        ...(onWarning ? { onWarning } : {}),
      },
      role,
    );
  }
  return out;
}


export async function runOnce(
  cfg: Config,
  task: string,
  io: CliIO,
  context?: SharedContext,
  options: RunOnceOptions = {},
): Promise<number> {
  const { mcpConfig, resources, streamTokens = false } = options;
  const outputMode = options.outputMode ?? "text";
  // Machine modes (json/stream/print) are byte-pure: even with FORCE_COLOR
  // the resolved terminal style is replaced by the identity style here.
  const textStyle = outputMode === "text" ? (options.style ?? plainCliStyle) : plainCliStyle;
  // A command's `mode` applies to this turn only — the shared config object
  // stays untouched for the next REPL turn.
  if (options.mode !== undefined) cfg = { ...cfg, mode: options.mode };
  // One visible stderr warning per run when the operator chose a mode that
  // widens what runs without asking. `ask`/`readonly`/`edits` keep the
  // operator in the loop (or close it) and print nothing.
  const approvalWarning = approvalModeWarning(cfg.approvalMode);
  if (approvalWarning !== null) {
    io.error(paintWarningPrefix(textStyle, `[warn] ${approvalWarning}`));
  }
  // validate before connecting to MCP servers so a misconfigured run fails
  // fast instead of opening stdio connections first
  const endpoints = cliEndpoints(cfg);
  validateRunConfig(cfg, endpoints);
  // Overflow spill is enabled only when a session file is in play: the files
  // live beside it and persist until the operator removes them. Without
  // `--session-file` the historical clipping stays byte-identical.
  const sessionFilePath = context?.store?.path ?? (cfg.sessionFile || "");
  const spillRoot = sessionFilePath
    ? path.join(path.dirname(path.resolve(sessionFilePath)), "spill")
    : undefined;
  // `run --stream`: one NDJSON line per run event, printed as it happens. The
  // human summary and cost line are suppressed below — the terminal `result`
  // event carries usage, and consumers compute cost via `estimateCost`.
  const onStreamEvent =
    outputMode === "stream"
      ? (event: StreamEvent): void => io.log(toNdjsonLine(event))
      : undefined;
  // Live transcript: human text mode on an interactive stdout writes every
  // envelope block and activity line as the harness produces it. A pipe, a
  // sink without a TTY signal, a machine output mode or `--no-live` keep the
  // single final render below, so those bytes are unchanged from the
  // pre-live CLI. `--live` cannot force a pipe to stream live.
  const live =
    outputMode === "text" && options.live !== false && io.isTTY === true
      ? createLiveTranscript(io, {
          style: textStyle,
          verbose: cfg.verbose,
          width: terminalWidth(),
        })
      : null;
  // Plugin contribution for this run: hooks and MCP server declarations for
  // every run, tools only when the run is workspace-bound (the CLI has no
  // workspace option, so a CLI run gets no plugin tools — a `serve` run over
  // a workspace does). Fail-soft.
  let bindings: PluginBindings | null = null;
  if (resources?.plugins !== null && resources?.plugins !== undefined) {
    try {
      bindings = await resources.plugins.bindingsFor(resources.pluginSelection, null);
      if (cfg.verbose) {
        for (const entry of bindings.diagnostics as PluginDiagnosticEntry[]) {
          io.error(`[plugin] ${entry.plugin}: ${entry.message}`);
        }
      }
    } catch (exc) {
      io.error(
        paintWarningPrefix(
          textStyle,
          `[warn] plugins: ${exc instanceof Error ? exc.message : String(exc)}`,
        ),
      );
    }
  }
  // MCP after the binding pass: the configured `--mcp-config` base first (a
  // missing/invalid file keeps the run going, and plugin-declared servers
  // still load), then the plugin-contributed declarations. A configured
  // server wins a name collision; merge notes go to stderr.
  let mcp: McpToolSet | null = null;
  let toolScopes: ToolScopes = {};
  const pluginServers = bindings?.mcpServers ?? [];
  if (mcpConfig || pluginServers.length > 0) {
    let base: McpConfigFileShape | null = null;
    if (mcpConfig) {
      try {
        base = { mcpServers: loadMcpToolSpecs(mcpConfig) };
      } catch (exc) {
        // a missing/invalid config file warns; the run continues text-only
        io.error(
          paintWarningPrefix(
            textStyle,
            `[warn] MCP: ${exc instanceof Error ? exc.message : String(exc)}`,
          ),
        );
      }
    }
    const merged = mergeMcpConfig(base, pluginServers);
    for (const line of merged.diagnostics) {
      io.error(paintWarningPrefix(textStyle, `[warn] ${line}`));
    }
    try {
      mcp = await loadMcpTools(merged.config, {
        deferOutputBounds: spillRoot !== undefined,
      });
      toolScopes.shared = mcp.sharedTools;
      toolScopes.senior = mcp.seniorTools;
      toolScopes.junior = mcp.juniorTools;
    } catch (exc) {
      io.error(
        paintWarningPrefix(
          textStyle,
          `[warn] MCP: ${exc instanceof Error ? exc.message : String(exc)}`,
        ),
      );
    }
  }
  // Plugin tools join after the MCP scopes (shared/senior/junior buckets).
  if (bindings !== null) toolScopes = mergePluginScopes(toolScopes, bindings);
  // One AbortController per turn. The signal handlers below exist only while
  // this turn is active, so an idle REPL keeps its prior Ctrl+C behavior.
  // The first SIGINT/SIGTERM (and SIGHUP on POSIX) aborts cooperatively — the
  // harness forwards the signal to provider calls and tools, and `run_shell`
  // kills+drains its child tree — then the turn is awaited with a budget
  // sized from SHELL_DRAIN_BUDGET_MS, so the process never exits mid-cleanup.
  const controller = new AbortController();
  let cancelTurn: (signal: TurnSignalName) => void = () => {};
  const cancellation = new Promise<TurnSignalName>((resolve) => {
    cancelTurn = resolve;
  });
  const turnSignals = installTurnSignalHandlers({
    ...(options.cancelEmitter ? { sigintEmitters: [options.cancelEmitter] } : {}),
    onCancel: (signal) => {
      controller.abort(signal);
      cancelTurn(signal);
    },
    onForceExit: (code, signal) => {
      io.error(`[two-brothers] ${signal} received again — exiting immediately`);
      process.exit(code);
    },
    onNotice: (line) => io.error(line),
  });
  try {
    const hasScopes = Object.values(toolScopes).some((list) => list !== undefined);
    const compaction = compactionSettingsFromConfig(cfg);
    const budget = runBudgetFromConfig(cfg);
    const providerWarnings = providerWarningSink(io, 3, textStyle);
    const native = nativeProviders(cfg, endpoints, providerWarnings);
    // Advisory repeat guard: default on; `TWO_BROTHERS_REPEAT_GUARD=off`
    // disables it for this invocation (run and every chat REPL turn).
    const repeatToolGuard = repeatToolGuardFromEnv();
    const harness = new TwoBrothersHarness(cfg, {
      signal: controller.signal,
      onProviderWarning: providerWarnings,
      ...(hasScopes ? { toolScopes } : {}),
      ...(endpoints ? { endpoints } : {}),
      ...native,
      ...(compaction ? { compaction } : {}),
      ...(budget ? { budget } : {}),
      ...harnessAcceptanceOptions(options.acceptance),
      ...(repeatToolGuard !== undefined ? { repeatToolGuard } : {}),
      ...(options.dedupeInitialTask === true ? { dedupeInitialTask: true } : {}),
      ...(spillRoot ? { spill: { root: spillRoot } } : {}),
      ...(bindings ? { hooks: bindings.hooks } : {}),
      ...(resources?.skills ? { skills: resources.skills } : {}),
      ...(onStreamEvent ? { onStreamEvent } : {}),
      ...(streamTokens ? { streamTokens: true } : {}),
      // Live TTY projection (null for pipes/machine modes: no hooks attached,
      // so those runs stay exactly as before).
      ...(live !== null
        ? {
            onEnvelope: (message: unknown): void =>
              live.envelope(message as Record<string, any>),
            onEvent: (event: RuntimeEvent): void => {
              const line = activityForEvent(event);
              if (line !== null) live.activity(line);
            },
          }
        : {}),
    });
    const outcome = await waitForTurnOutcome(
      harness.run(task, context),
      cancellation,
      TURN_CANCEL_BUDGET_MS,
    );
    if (turnSignals.cancelledBy !== null) {
      // The operator interrupted this turn. Never claim success and never
      // render the aborted result: machine stdout stays whatever complete
      // records it already has, and the notice (first signal) / this cleanup
      // line (only if teardown misbehaved) go to stderr.
      const signal = turnSignals.cancelledBy;
      if (outcome.status === "timeout") {
        io.error(
          `[two-brothers] ${signal} received — cleanup did not finish within ` +
            `${TURN_CANCEL_BUDGET_MS} ms; no longer waiting for the turn`,
        );
      } else if (outcome.status === "rejected") {
        io.error(
          `[two-brothers] ${signal} received — the turn ended with an error: ` +
            `${outcome.error instanceof Error ? outcome.error.message : String(outcome.error)}`,
        );
      }
      return turnSignalExitCode(signal);
    }
    if (outcome.status === "rejected") throw outcome.error;
    if (outcome.status === "timeout") {
      // Only reachable after a cancellation, handled above.
      throw new Error("turn wait timed out before the run settled");
    }
    const result = outcome.value;
    // connections stay open for the whole run; closed in the finally below
    for (const err of mcp?.errors ?? []) {
      io.error(paintWarningPrefix(textStyle, `[warn] ${err}`));
    }
    for (const warning of result.warnings) {
      io.error(paintWarningPrefix(textStyle, `[warn] ${warning}`));
    }
    const failed = result.errors.length > 0;
    // Additive per-role pricing of the same split, derived from each role's own
    // model and counters. The merged `cost` above keeps its exact rule/bytes.
    const costByRole = estimateRunCostByRole(cfg, result.usageByRole);
    if (outputMode === "stream") {
      // every event, the terminal `result` included, already went to stdout
      // as one NDJSON line; diagnostics stayed on stderr
      return failed ? 1 : 0;
    }
    if (outputMode === "json") {
      // one machine-readable object on stdout; diagnostics stay on stderr
      io.log(
        JSON.stringify({
          task: result.task,
          events: result.messages,
          decision: result.decision,
          usage: result.usage,
          // Additive per-role split of the same counters, present only when a
          // provider call was actually measured; zero-usage objects stay
          // byte-identical to the pre-split shape.
          ...(result.usageByRole !== undefined ? { usage_by_role: result.usageByRole } : {}),
          cost: estimateRunCost(cfg, result.usage ?? {}),
          // Additive per-role pricing, present only when at least one role's
          // own model resolves to a price (an unpriced/mock run keeps the
          // pre-feature key set byte-identical).
          ...(costByRole !== null ? { cost_by_role: costByRole } : {}),
          rounds: result.rounds,
          errors: result.errors,
          // Additive auto-mode routing key, present only when the run routed;
          // consult/work machine objects stay byte-identical.
          ...(result.autoRoute !== undefined ? { auto_route: result.autoRoute } : {}),
          // Additive degradation key, present only when the run's final review
          // fell back to sanitize + defaults instead of a usable verdict;
          // clean-run machine objects stay byte-identical.
          ...(result.reviewDegraded === true ? { review_degraded: true } : {}),
          ...(result.acceptance !== undefined ? { acceptance: result.acceptance } : {}),
        }),
      );
      return failed ? 1 : 0;
    }
    if (outputMode === "print") {
      if (result.acceptance !== undefined) {
        io.error(acceptanceSummaryLine(result.acceptance));
      }
      for (const err of result.errors) {
        io.error(paintWarningPrefix(textStyle, `[warn] ${err}`));
      }
      io.error(usageLine(result.usage ?? {}, textStyle)); // stdout carries decision only
      const cost = costLine(cfg, result.usage ?? {}, textStyle);
      if (cost) io.error(cost);
      // Additive per-role split on stderr, after the unchanged machine
      // `tokens:`/`cost:` diagnostics; stdout keeps the decision only.
      for (const line of roleUsageLines(
        result.usageByRole,
        textStyle,
        terminalWidth(),
        roleCostTotals(costByRole),
      )) {
        io.error(line);
      }
      if (options.jsonDecision === true) {
        io.log(JSON.stringify(result.decision));
      } else {
        const text =
          typeof result.decision?.decision === "string" ? result.decision.decision : "";
        io.log(text || JSON.stringify(result.decision));
      }
      return failed ? 1 : 0;
    }
    if (live === null) {
      // Piped/non-TTY output (or `--no-live`): the whole finished transcript,
      // exactly as before live output existed.
      io.log(
        renderMessages(
          result.messages as unknown as Array<Record<string, any>>,
          cfg.verbose,
          textStyle,
        ),
      );
    }
    // Live mode already printed every envelope block (and activity rows) as
    // the harness produced them; nothing is re-rendered here.
    if (result.acceptance !== undefined) {
      io.log(acceptanceSummaryLine(result.acceptance));
    }
    if (cfg.verbose) {
      const audits = renderPromptAudits(result.promptAudits, textStyle);
      if (audits) io.log(audits);
    }
    for (const err of result.errors) {
      io.error(paintWarningPrefix(textStyle, `[warn] ${err}`));
    }
    // The compact human footer replaces the print-mode `tokens:`/`cost:`
    // diagnostics lines here; machine modes keep those exact formats and never
    // reach this text-only path.
    const cost = estimateRunCost(cfg, result.usage ?? {});
    const footer = humanFooter(
      result.usage ?? {},
      cost === null ? null : cost.totalCost,
      textStyle,
      terminalWidth(),
    );
    // Additive per-turn Senior/Junior split + cache breakdown: one line per
    // role that made a model call, in its own blank-line-separated block before
    // the unchanged merged footer (so the footer stays the last, compact
    // summary line). Both the live and the piped path emit it the same way, so
    // `--live` on a pipe still changes no byte.
    const split = roleUsageLines(
      result.usageByRole,
      textStyle,
      terminalWidth(),
      roleCostTotals(costByRole),
    );
    if (split.length > 0) {
      io.log("");
      for (const line of split) io.log(line);
    }
    if (footer !== null) {
      // Live mode reserves the footer for the end (exactly once); the piped
      // path keeps its historical blank-line + footer layout.
      if (live !== null) live.foot(footer);
      else {
        io.log("");
        io.log(footer);
      }
    }
    return failed ? 1 : 0;
  } finally {
    // Handlers exist only while this turn is active: remove them before the
    // MCP teardown so a later command (or an embedder) never inherits them.
    // The close is bounded: a wedged server transport must not hang the
    // command past the grace (the client unwinds in-process; one warning).
    turnSignals.dispose();
    await closeMcpClientBounded(mcp?.client, {
      onTimeout: (line) => io.error(paintWarningPrefix(textStyle, `[warn] ${line}`)),
    });
  }
}

// --------------------------------------------------------------------------- //
// run task input: positional, `run -` (stdin) and --task-file
// --------------------------------------------------------------------------- //

/** Upper bound for a task piped on stdin (`run -`): 1 MiB of raw bytes. */
const STDIN_TASK_MAX_BYTES = 1024 * 1024;

/** A usage error while resolving the task (missing/blank/oversized input). */
class TaskInputError extends Error {}

interface ResolvedTask {
  task: string;
  source: "argument" | "stdin" | "file";
}

/** Read all of stdin, failing past `maxBytes` instead of buffering forever. */
async function readStdinTask(maxBytes = STDIN_TASK_MAX_BYTES): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    total += buffer.length;
    if (total > maxBytes) {
      throw new TaskInputError(
        `stdin task exceeds the ${STDIN_TASK_MAX_BYTES / (1024 * 1024)} MiB limit; ` +
          "pass a shorter task or use --task-file",
      );
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

/**
 * Resolve `run`'s task: the positional argument, `-` (stdin, bounded) or
 * `--task-file <path>`. A blank task is a usage error, exactly like a missing
 * positional; the caller prints the exit-2 diagnostic and usage line.
 */
async function resolveRunTask(
  positionals: string[],
  values: Record<string, any>,
): Promise<ResolvedTask> {
  const positional = positionals.join(" ").trim();
  const taskFile =
    typeof values["task-file"] === "string" ? values["task-file"].trim() : "";
  if (taskFile && positional) {
    throw new TaskInputError(
      "--task-file and a positional task are mutually exclusive; pass exactly one",
    );
  }
  if (taskFile) {
    let raw: string;
    try {
      raw = fs.readFileSync(taskFile, "utf-8");
    } catch (exc) {
      throw new TaskInputError(
        `cannot read --task-file ${taskFile}: ${exc instanceof Error ? exc.message : String(exc)}`,
      );
    }
    const task = raw.trim();
    if (!task) throw new TaskInputError(`--task-file ${taskFile} is empty`);
    return { task, source: "file" };
  }
  if (positional === "-") {
    const task = (await readStdinTask()).trim();
    if (!task) {
      throw new TaskInputError("no task given on stdin (run - expects the task on stdin)");
    }
    return { task, source: "stdin" };
  }
  if (!positional) throw new TaskInputError('no task given. Usage: run "<task>"');
  return { task: positional, source: "argument" };
}

// --------------------------------------------------------------------------- //
// --dry-run: the resolved plan, without provider calls or session writes
// --------------------------------------------------------------------------- //

