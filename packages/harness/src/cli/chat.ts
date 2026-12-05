/**
 * `two-brothers chat` REPL command.
 *
 * Extracted as a BE-R5 slice.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";

import { acceptanceConfigForCli } from "./args.ts";
import type { AcceptanceConfig } from "../acceptance.ts";
import {
  BASE_COMMANDS,
  baseCommandUsage,
  expandBaseCommand,
  findBaseCommand,
  sortBaseCommands,
  type BaseCommand,
} from "../basecommands.ts";
import { discoverCommands, expandCommand, matchCommand } from "../commands.ts";
import { mergeBundleCommands } from "../pluginbundle.ts";
import { compactContext, estimateTokens, type CompactionSettings } from "../compaction.ts";
import { resolveConfig, validateRunConfig, maxTokensForRole, type Config } from "../config.ts";
import { SharedContext } from "../context.ts";
import { commandUsage, renderCommandHelp } from "../clihelp.ts";
import { plainCliStyle, type CliStyle } from "../clistyle.ts";
import { defaultSessionsDir } from "../datadir.ts";
import { buildProvider, DEFAULT_PROVIDER_KIND, resolveProviderKind } from "../provider.ts";
import type { Provider } from "../provider.ts";
import { resolveCredentialPair } from "../credential_origin.ts";
import { SessionError } from "../session.ts";
import { sessionToMarkdown, type SessionSearchDoc } from "../sessionsearch.ts";
import { deriveTitle } from "../metadata.ts";
import {
  APPROVAL_MODE_OPTIONS,
  BOOLEAN_CONFIG_FLAGS,
  DRY_RUN_OPTIONS,
  HELP_OPTIONS,
  LIVE_OPTIONS,
  OPTIONS,
  THINKING_BUDGET_OPTIONS,
  approvalModeProblem,
  argsToConfigArgs,
  isHelpRequested,
  liveFlag,
  mcpConfigFromValues,
  parseCommandArgs,
  reportAcceptanceConfigProblem,
  reportApprovalModeProblem,
  reportRunBudgetCliProblem,
  reportThinkingBudgetProblem,
  resolveOutputMode,
  runBudgetCliProblem,
  thinkingBudgetProblem,
  commandsRootsForCli,
  type CliIO,
} from "./args.ts";
import { printDryRun } from "./dry_run.ts";
import { cliEndpoints, loadRunResources, openSession } from "./run_common.ts";
import { runOnce, providerWarningSink } from "./run_once.ts";

/**
 * Map one cancelled REPL turn's exit code back to the REPL loop.
 *
 * A turn returns 128+signal only when a signal cancelled it. Interactive
 * Ctrl+C (`SIGINT`) is a *cancel* in a chat session — the turn stops and the
 * prompt comes back, matching the TUI's cancel precedence; a piped/non-TTY
 * REPL is automation, so SIGINT ends it. SIGTERM/SIGHUP are termination
 * requests and end the REPL after the turn unwinds. The ordinary error code 1
 * and success 0 keep the REPL running as before.
 */
function replTurnStop(code: number): number | null {
  if (code < 128) return null;
  if (code === 130 && process.stdin.isTTY === true) return null;
  return code;
}

/**
 * The built-in catalogue as REPL listing lines, grouped prompt then action in
 * `sortBaseCommands` order, using the same `name — description
 * (argument-hint)` shape as discovered templates; aliases are listed too so
 * the Chinese/English spellings are discoverable.
 */
function baseCommandListLines(style: CliStyle = plainCliStyle): string[] {
  const lines: string[] = [];
  const groups = [
    { kind: "prompt" as const, heading: "prompt commands (submit a task this turn):" },
    { kind: "action" as const, heading: "action commands (performed by the REPL):" },
  ];
  const ordered = sortBaseCommands(BASE_COMMANDS);
  for (const group of groups) {
    lines.push(style.paint("strong", group.heading));
    for (const command of ordered) {
      if (command.kind !== group.kind) continue;
      const hint = command.argumentHint === "" ? "" : ` (${command.argumentHint})`;
      const aliases =
        command.aliases.length === 0 ? "" : ` [aliases: ${command.aliases.join(", ")}]`;
      lines.push(
        `  ${style.paint("accent", `/${command.name}`)} — ${command.description}` +
          style.paint("dim", `${hint}${aliases}`),
      );
    }
  }
  return lines;
}

/**
 * Compaction settings for an explicit REPL `/compact`: the configured budgets
 * apply even when no auto trigger is set, because the operator asked for a
 * compaction by name. `compaction.ts` picks the unit (chars unless a token
 * threshold/window is configured) and derives the tail/summary budgets.
 */
function replCompactionSettings(cfg: Config): CompactionSettings {
  return {
    ...(cfg.compactKeepRecent > 0 ? { keepRecentChars: cfg.compactKeepRecent } : {}),
    ...(cfg.compactThreshold > 0 ? { thresholdChars: cfg.compactThreshold } : {}),
    ...(cfg.compactThresholdTokens > 0 ? { thresholdTokens: cfg.compactThresholdTokens } : {}),
    ...(cfg.contextWindow > 0 ? { contextWindow: cfg.contextWindow } : {}),
  };
}

/**
 * The summarizer provider for an explicit REPL `/compact` — built from the
 * same effective per-role endpoint/config the run path uses (the REPL has no
 * harness instance between turns, so the provider is built on demand).
 */
function replSummarizerProvider(
  cfg: Config,
  role: "senior" | "junior",
  io: CliIO,
  style: CliStyle = plainCliStyle,
): Provider {
  const endpoints = cliEndpoints(cfg);
  const endpoint = endpoints?.[role];
  const pair = resolveCredentialPair(endpoint, cfg, `${role} endpoint`, endpoint?.apiKeyCleared === true);
  return buildProvider(
    {
      provider: cfg.provider,
      kind: resolveProviderKind(cfg, role),
      baseUrl: pair.baseUrl,
      apiKey: pair.apiKey,
      seniorModel: cfg.seniorModel,
      juniorModel: cfg.juniorModel,
      model: endpoint?.model || (role === "senior" ? cfg.seniorModel : cfg.juniorModel),
      temperature: cfg.temperature,
      timeout: cfg.timeout,
      retries: cfg.retries,
      contextWindow: cfg.contextWindow,
      maxTokens: maxTokensForRole(cfg, role),
      sessionId: cfg.sessionId,
      sessionFile: cfg.sessionFile,
      onWarning: providerWarningSink(io, 3, style),
    },
    role,
  );
}

export async function doChat(
  argv: string[],
  io: CliIO,
  style: CliStyle = plainCliStyle,
): Promise<number> {
  const parsed = parseCommandArgs(
    argv,
    { ...OPTIONS, ...HELP_OPTIONS, ...DRY_RUN_OPTIONS, ...LIVE_OPTIONS, ...APPROVAL_MODE_OPTIONS, ...THINKING_BUDGET_OPTIONS },
    "chat",
    io,
  );
  if (parsed === null) return 2;
  const { values } = parsed;
  if (isHelpRequested(values)) {
    io.log(renderCommandHelp("chat", style));
    return 0;
  }
  const approvalProblem = approvalModeProblem(values);
  if (approvalProblem !== null) return reportApprovalModeProblem("chat", approvalProblem, io);
  const thinkingProblem = thinkingBudgetProblem(values);
  if (thinkingProblem !== null) return reportThinkingBudgetProblem("chat", thinkingProblem, io);
  const budgetProblem = runBudgetCliProblem(values);
  if (budgetProblem !== null) return reportRunBudgetCliProblem("chat", budgetProblem, io);
  let acceptance: AcceptanceConfig;
  try {
    acceptance = acceptanceConfigForCli(
      values,
      typeof values["sessions-dir"] === "string" && values["sessions-dir"].trim()
        ? values["sessions-dir"].trim()
        : defaultSessionsDir(process.cwd()),
    );
  } catch (exc) {
    return reportAcceptanceConfigProblem("chat", exc, io);
  }
  const cfg = resolveConfig(argsToConfigArgs(values, BOOLEAN_CONFIG_FLAGS));
  // `--stream-tokens` is a `run --stream` option; a REPL turn prints the
  // human transcript, so there is no stream sink to carry token records.
  // (The env default stays a run-mode default for the same reason.)
  if (values["stream-tokens"] === true) {
    io.error(
      "Error: --stream-tokens only applies to run --stream; the chat REPL has no stream output.",
    );
    return 2;
  }
  if (values["dry-run"] === true) return printDryRun("chat", cfg, values, io, undefined);
  // Automation output for every REPL turn: the same resolution `run` uses, so
  // `TWO_BROTHERS_JSON` and the bare `--json` flag select the machine-readable
  // object per turn (explicit --mode print|json / --json-events / --stream win).
  // The REPL banner, resolved-role rows and blank turn separators are stdout
  // decoration, so they are suppressed for machine modes to keep each turn's
  // payload parseable.
  const turnOutputMode = resolveOutputMode(values, cfg.jsonOut);
  const turnJsonDecision = values.json === true;
  const machineOutput = turnOutputMode !== "text";
  let context: SharedContext;
  try {
    context = openSession(cfg, io);
  } catch (exc) {
    if (exc instanceof SessionError) {
      io.error(`[error] ${exc.message}`);
      return 1;
    }
    throw exc;
  }
  // A resumed REPL's first turn continues a context that already carries the
  // session's task envelopes, so an identical task is not appended twice.
  // Every later REPL turn is a fresh submission: it appends (harness default),
  // so an operator repeating a prompt still gets a real new turn.
  let resumeDedupePending = cfg.resume === true && context.events.length > 0;
  // Plugins + skills load once per REPL process; every turn reuses them.
  const resources = await loadRunResources(cfg, values, io);
  // `--mcp-config` > `TWO_BROTHERS_MCP_CONFIG`, resolved once per REPL process
  // like the resources above; every turn forwards the same choice.
  const mcpConfig = mcpConfigFromValues(values);
  // Slash commands are discovered once per REPL session (a new `<name>.md`
  // needs a new session, unlike the per-turn plugin collection). Active
  // declarative plugin bundles contribute namespaced `<bundle>:<command>`
  // entries on top of the operator roots.
  const commandRoots = commandsRootsForCli(values);
  const operatorCommands = discoverCommands(commandRoots);
  const commands = mergeBundleCommands(
    operatorCommands,
    resources.plugins?.bundles.values() ?? [],
  );
  if (cfg.verbose) {
    for (const line of commands.diagnostics) io.error(`[commands] ${line}`);
    if (operatorCommands.commands.length > 0) {
      io.error(
        `[commands] ${operatorCommands.commands.length} discovered from ${commandRoots.join(", ")}`,
      );
    }
    const bundleCommandCount = commands.commands.length - operatorCommands.commands.length;
    if (bundleCommandCount > 0) {
      io.error(`[commands] ${bundleCommandCount} bundle command(s) active`);
    }
  }
  // One line per discovered command: `name — description (argument-hint)`.
  const discoveredCommandList = (): string =>
    commands.commands.length === 0
      ? "  (none discovered: add <name>.md to a commands directory)"
      : commands.commands
          .map(
            (found) =>
              `  ${style.paint("accent", found.name)} — ${found.description}` +
              style.paint("dim", found.argumentHint ? ` (${found.argumentHint})` : ""),
          )
          .join("\n");
  // The `/commands` listing: built-in groups (prompt, then action), then the
  // discovered templates in the long-standing format.
  const commandList = (): string =>
    [
      ...baseCommandListLines(style),
      "",
      style.paint("strong", "discovered commands:"),
      discoveredCommandList(),
    ].join("\n");

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  if (!machineOutput) {
    io.log(
      `${style.paint("strong", "Two Brothers REPL.")} Enter a task (empty line or exit to quit). ` +
        `Type ${style.paint("accent", "/help")} for commands.`,
    );
    printResolvedRoles(cfg, io);
  }
  // The REPL's default cooperation mode for following turns. A discovered
  // template's or a built-in prompt command's `mode` overrides it for one turn.
  let replMode: Config["mode"] = cfg.mode;
  // `chat` turns stream live on an interactive stdout exactly like `run`
  // turns; a piped stdin (or `--no-live`) keeps the per-turn finished render.
  const live = liveFlag(values);

  /** `/help`: the REPL commands, then the built-in catalogue, then discovered. */
  const printReplHelp = (): void => {
    io.log(
      `${style.paint("strong", "REPL commands:")}\n` +
        `  ${style.paint("accent", "/commands")}      list built-in and discovered slash commands\n` +
        `  ${style.paint("accent", "/config")}        resolved provider/model/base-url per role\n` +
        `  ${style.paint("accent", "/help")}, ${style.paint("accent", "/h")}      this list\n` +
        `  ${style.paint("accent", "/mode")} [consult|work|auto]  show or set the cooperation mode for following turns\n` +
        `  ${style.paint("accent", "/exit")}, ${style.paint("accent", "/quit")}   leave (empty line, exit, quit, q also work)\n` +
        `${style.paint("strong", "built-in commands:")}\n` +
        baseCommandListLines(style).join("\n") +
        `\n${style.paint("strong", "discovered commands:")}\n` +
        discoveredCommandList() +
        "\nanything else is sent to the brothers as a task",
    );
  };

  /** `/export [path]`: this REPL session as Markdown (`sessions export` renderer). */
  const exportReplSession = (rawArgs: string): void => {
    const requested = rawArgs.trim();
    const stem =
      cfg.sessionFile === "" ? "chat" : path.basename(cfg.sessionFile).replace(/\.jsonl$/, "");
    const target = requested === "" ? `${stem === "" ? "chat" : stem}.md` : requested;
    const doc: SessionSearchDoc = {
      name: cfg.sessionFile === "" ? "chat.jsonl" : path.basename(cfg.sessionFile),
      title: deriveTitle(context.events as unknown as Array<Record<string, any>>, stem),
      events: [...context.events],
      workspace_id: null,
      updated: Math.floor(Date.now() / 1000),
    };
    try {
      fs.writeFileSync(target, sessionToMarkdown(doc), "utf-8");
    } catch (exc) {
      io.error(`export failed: ${exc instanceof Error ? exc.message : String(exc)}`);
      return;
    }
    io.log(`exported: ${path.resolve(target)} (${doc.events.length} envelopes)`);
  };

  /** `/status`: session identity, cooperation mode, context size and roles. */
  const printReplStatus = (): void => {
    const events = context.events;
    const chars = events.reduce((sum, event) => sum + JSON.stringify(event).length, 0);
    const approxTokens = estimateTokens(events.map((event) => JSON.stringify(event)).join("\n"));
    io.log("status:");
    io.log(
      `  session: ${cfg.sessionFile === "" ? "(none; in-memory)" : path.resolve(cfg.sessionFile)}`,
    );
    io.log(`  mode: ${replMode}`);
    io.log(`  context: ${events.length} events, ${chars} chars (~${approxTokens} tokens)`);
    io.log("roles:");
    printResolvedRoles(cfg, io);
  };

  /** `/permission`: the fail-closed policy and what this process can scope. */
  const printReplPermission = (): void => {
    const mcpFile = mcpConfig ?? "";
    const pluginCount = resources.plugins?.plugins.size ?? 0;
    io.log("permission:");
    io.log(
      "  policy: fail-closed — read-only actions are auto-allowed; mutating actions ask the operator, " +
        "and with no approval broker an ask is denied",
    );
    io.log("  broker: none in the line REPL (there is no operator approval channel)");
    io.log(
      "  workspace: none — CLI runs are not workspace-bound, so workspace tools are unavailable",
    );
    io.log(
      `  tool scopes: MCP ${
        mcpFile === "" ? "not configured" : `from MCP config ${path.resolve(mcpFile)}`
      }; plugin tools need a workspace-bound run`,
    );
    io.log(
      `  plugins: ${pluginCount} selected (persisted selection; hooks apply; ` +
        "plugin tools are inactive here)",
    );
  };

  /**
   * `/compact`: summarize older context between turns; persists an open
   * `--session-file` through `compactContext`'s store rewrite. Only the line
   * loop calls this, and it awaits each turn, so a compaction can never run
   * mid-turn or mid-stream.
   */
  const compactReplContext = async (): Promise<void> => {
    const before = context.events.length;
    if (before === 0) {
      io.log("nothing to compact (empty context)");
      return;
    }
    try {
      validateRunConfig(cfg, cliEndpoints(cfg));
      const settings = replCompactionSettings(cfg);
      const provider = replSummarizerProvider(
        cfg,
        settings.summarizerRole ?? "senior",
        io,
        style,
      );
      // `compactContext` rewrites `context.store` (dense seq) when a
      // `--session-file` is open, so `--resume` keeps working — same as a run.
      const changed = await compactContext(
        context,
        provider,
        settings,
        undefined,
        settings.summarizerRole ?? "senior",
      );
      if (!changed) {
        io.log("nothing to compact");
        return;
      }
      const persisted =
        context.store === null || cfg.sessionFile === ""
          ? ""
          : `; rewrote ${path.resolve(cfg.sessionFile)}`;
      io.log(`compacted: ${before} → ${context.events.length} envelopes${persisted}`);
    } catch (exc) {
      io.error(`compact failed: ${exc instanceof Error ? exc.message : String(exc)}`);
    }
  };

  /** Perform one built-in action command locally (never submits a task). */
  const performBaseAction = async (command: BaseCommand, args: string): Promise<void> => {
    switch (command.action) {
      case "compact":
        await compactReplContext();
        return;
      case "export":
        exportReplSession(args);
        return;
      case "status":
        printReplStatus();
        return;
      case "permission":
        printReplPermission();
        return;
      case "mode": {
        const next = args.trim().toLowerCase();
        if (next === "") {
          io.log(`mode: ${replMode}`);
          return;
        }
        if (next !== "consult" && next !== "work" && next !== "auto") {
          io.error("usage: /mode [consult|work|auto]");
          return;
        }
        replMode = next;
        io.log(`mode: ${replMode}`);
        return;
      }
      case "help":
        printReplHelp();
        return;
      case "new":
        io.log(
          "new: the line REPL cannot start a fresh session in place; " +
            "exit (/exit or Ctrl+D) and start a new `two-brothers chat` " +
            "(serve/web can open new sessions).",
        );
        return;
      default:
        io.error(`base command /${command.name}: no REPL action configured`);
        return;
    }
  };

  // `for await` over the interface (not question-per-loop): lines that arrive
  // while a run is in progress stay buffered, so piped scripts can script the
  // REPL; question() would drop them. The prompt is only displayed on an
  // interactive terminal — echoed onto a piped transcript it would glue the
  // first output line onto the prompt line.
  // The prompt is only displayed on an interactive terminal and never in a
  // machine output mode: on a TTY, readline echoes the prompt on stdout, which
  // would interleave with the per-turn JSON/NDJSON payload.
  const showPrompt = process.stdin.isTTY === true && !machineOutput;
  rl.setPrompt("task> ");
  if (showPrompt) rl.prompt();
  // eslint-disable-next-line no-constant-condition
  for await (const line of rl) {
    const trimmed = line.trim();
    const command = trimmed.toLowerCase();
    if (!trimmed || ["exit", "quit", "q", "/exit", "/quit"].includes(command)) {
      rl.close();
      return 0;
    }
    if (command === "/help" || command === "/h") {
      printReplHelp();
      if (showPrompt) rl.prompt();
      continue;
    }
    if (command === "/commands") {
      io.log(`${style.paint("strong", "commands:")}\n${commandList()}`);
      if (showPrompt) rl.prompt();
      continue;
    }
    if (command === "/config") {
      printResolvedRoles(cfg, io);
      if (showPrompt) rl.prompt();
      continue;
    }
    // Slash commands expand to a task once, literally; an unknown name is a
    // REPL note, never a submitted task, and `null` means "not a command".
    // A discovered `<name>.md` keeps priority over a same-named base command;
    // base prompt commands expand and run, base action commands are performed
    // locally (they are never submitted as tasks).
    const matched = matchCommand(trimmed);
    if (matched !== null) {
      const discovered = commands.commands.find((cmd) => cmd.name === matched.name);
      if (discovered !== undefined) {
        const turnCode = await runOnce(cfg, expandCommand(discovered, matched.args), io, context, {
          ...(mcpConfig !== undefined ? { mcpConfig } : {}),
          outputMode: turnOutputMode,
          jsonDecision: turnJsonDecision,
          resources,
          acceptance,
          style,
          live,
          cancelEmitter: rl,
          ...(discovered.mode ? { mode: discovered.mode } : {}),
          ...(resumeDedupePending ? { dedupeInitialTask: true } : {}),
        });
        resumeDedupePending = false;
        const stop = replTurnStop(turnCode);
        if (stop !== null) return stop;
        if (!machineOutput) io.log("");
      } else {
        const base = findBaseCommand(matched.name);
        if (base === undefined) {
          io.error(
            `unknown command: ${matched.name} (type /commands to list available commands)`,
          );
        } else if (base.kind === "prompt") {
          let task: string | null = null;
          try {
            task = expandBaseCommand(base, matched.args);
          } catch (exc) {
            if (exc instanceof RangeError) {
              // Missing required arguments: print the usage line and submit
              // nothing (the REPL continues with the next line).
              io.error(`usage: ${baseCommandUsage(base)}`);
            } else {
              io.error(`[error] ${exc instanceof Error ? exc.message : String(exc)}`);
            }
          }
          if (task !== null) {
            const turnCode = await runOnce(cfg, task, io, context, {
              ...(mcpConfig !== undefined ? { mcpConfig } : {}),
              outputMode: turnOutputMode,
              jsonDecision: turnJsonDecision,
              resources,
              acceptance,
              style,
              live,
              cancelEmitter: rl,
              ...(base.mode ? { mode: base.mode } : {}),
              ...(resumeDedupePending ? { dedupeInitialTask: true } : {}),
            });
            resumeDedupePending = false;
            const stop = replTurnStop(turnCode);
            if (stop !== null) return stop;
            if (!machineOutput) io.log("");
          }
        } else {
          await performBaseAction(base, matched.args);
        }
      }
      if (showPrompt) rl.prompt();
      continue;
    }
    const turnCode = await runOnce(cfg, trimmed, io, context, {
      ...(mcpConfig !== undefined ? { mcpConfig } : {}),
      outputMode: turnOutputMode,
      jsonDecision: turnJsonDecision,
      resources,
      acceptance,
      style,
      live,
      cancelEmitter: rl,
      mode: replMode,
      ...(resumeDedupePending ? { dedupeInitialTask: true } : {}),
    });
    resumeDedupePending = false;
    const stop = replTurnStop(turnCode);
    if (stop !== null) return stop;
    if (!machineOutput) io.log("");
    if (showPrompt) rl.prompt();
  }
  // stdin closed (EOF) — e.g. a piped script that ended without an empty line
  return 0;
}

/** The resolved per-role provider line the REPL prints before the first
 * prompt (CLI-REFERENCE documents it); shared fields are shown per role with
 * the per-role overrides on top. A native family is named after `provider`
 * (`provider=openai kind=anthropic`); the default family stays byte-identical. */
function printResolvedRoles(cfg: Config, io: CliIO): void {
  const base = cfg.baseUrl || "(unset)";
  const kindFor = (role: "senior" | "junior"): string => {
    const kind = (role === "senior" ? cfg.seniorKind : cfg.juniorKind) || cfg.kind;
    return kind && kind !== DEFAULT_PROVIDER_KIND ? ` kind=${kind}` : "";
  };
  io.log(
    `senior: provider=${cfg.provider}${kindFor("senior")} model=${cfg.seniorModel || "(unset)"} ` +
      `base-url=${cfg.seniorBaseUrl || base} | junior: provider=${cfg.provider}` +
      `${kindFor("junior")} model=${cfg.juniorModel || "(unset)"} ` +
      `base-url=${cfg.juniorBaseUrl || base}`,
  );
}

/** Command help as printed by `<command> --help` / `help <command>`; the TUI
 * additionally prints the key guide generated from the same keymap registry
 * that powers the in-app Ctrl+P palette and `?` overlay (with any keys-file
 * overrides already resolved). */


/**
 * The shipped package version for `--version`. Read from `package.json` at
 * the package root (a repo checkout and the packed tarball both place it one
 * level up from `src/`/`dist/`) вЂ” plain `node:fs`, no import assertions.
 */
export function packageVersion(): string {
  const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json");
  const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as { version?: unknown };
  if (typeof parsed.version !== "string" || parsed.version.length === 0) {
    throw new Error(`package.json at ${pkgPath} carries no version`);
  }
  return parsed.version;
}
/** `two-brothers help [command]` / `two-brothers help --all`. */
/**
 * The CLI entry point. `io` is injectable so tests and embedders can drive it
 * in-process; `style` is injectable for the same reason. Without an explicit
 * style, the real process sink resolves the terminal style from stdout/env
 * while a custom sink stays plain (its bytes are not the operator's terminal).
 */
