/**
 * The cooperation state machine. Ports the original prototype's graph
 * (removed 2026-11-04; see git history) and PROTOCOL.md §5:
 *
 *     user task
 *        │
 *        ▼
 *     senior_open ── consult / delegation (read-only belt in consult mode)
 *        │
 *        ▼
 *     junior_answer ── proposal (read-only belt in consult mode) /
 *                      deliverable (mutating tool loop in work mode)
 *        │
 *        ▼
 *     senior_verify ── read-only tool slice (work mode + tools, bounded)
 *        │
 *        ▼
 *     senior_review ── accept | revise | reject (read-only belt in consult mode)
 *        │  revise ──► junior_revise ──► senior_review   (bounded by max_rounds)
 *        ▼
 *     senior_decide ── decision (plain call, no belt)
 *        │
 *        ▼
 *       END
 *
 * Every exchange is appended to the shared context as a protocol envelope, so
 * the event log stays byte-compatible with PROTOCOL.md. Tool evidence rides
 * inside payload fields (`verify: …` in review points, `tool: …` in
 * deliverable artifacts) — never as extra envelopes.
 *
 * Differences from the original prototype's graph, chosen as the simplest
 * faithful fetch-based equivalent (documented):
 * - The graph checkpointer/thread are replaced by a plain async node
 *   loop; `AbortSignal` replaces `threading.Event` cancellation and
 *   `ProviderAbortError` replaces `RunCancelled`.
 * - `respond_structured`'s `with_structured_output` path has no fetch-based
 *   equivalent here: every structured answer goes through the tolerant
 *   text pipeline (parse → sanitize), which is the Python fallback and the
 *   Stage 2 contract invariant.
 * - MCP/plugin tools do not enter through fixed parameters: the role-scoped
 *   `toolScopes` registry (shared / senior / junior) places them on the
 *   right belt; the legacy `tools`/`seniorTools` options still work and map
 *   to the junior / senior scopes respectively. MCP servers load via
 *   `mcp.ts` (`loadMcpTools`) and their `client` must stay alive for the run.
 * - A confined `Workspace` is wired via `HarnessOptions.workspace`: its tools
 *   carry explicit mutability metadata, the senior's verify slice keeps the
 *   read-only entries plus `workspace_run_shell`, and approvals ride on the
 *   workspace's PermissionManager broker without a second harness prompt.
 * - Context compaction (`compaction.ts`, pi's algorithm ported per the
 *   design notes) runs between nodes when the rendered context passes
 *   `thresholdChars - reserveChars` (char mode), or
 *   `contextWindow - reserveTokens` estimated tokens when a context window is
 *   known (token mode), or once under `--compact`; the summary is produced by
 *   the senior's provider. A provider context overflow triggers one
 *   compact-and-retry of the same node (pi's recovery path); a second overflow
 *   surfaces. Python has no compaction — a documented TS-first feature
 *   (BACKLOG "Context compaction"); fail-soft by contract.
 * - Prompt sections are assembled here, not in `shared/prompts.json` (which
 *   stays byte-identical): the role's base text plus `## Available tools`
 *   (the belt the call actually offers, MCP namespacing already applied) and
 *   `## Using tools`. Every provider call appends a names-and-lengths
 *   `PromptAuditEntry` to `result.promptAudits` and emits the same entry as
 *   a `prompt_audit` runtime event.
 * - A workspace-bound harness (`options.workspace`) appends a bounded
 *   `## Workspace instructions` block LAST, built once in the constructor
 *   from root-level `AGENTS.md` / `CLAUDE.md` (`instructions.ts`). This is
 *   UNTRUSTED project guidance: it never overrides system/operator
 *   instructions, cannot grant permissions, never reads outside the root, is
 *   capped per file and in total, and is quote-neutralized so it cannot forge
 *   prompt section headings. No files means no block and byte-identical
 *   prompts; `projectInstructions: false` (or
 *   `TWO_BROTHERS_PROJECT_INSTRUCTIONS=off`) disables it.
 * - Both brothers may use READ-ONLY tools in consult-mode nodes ("senior and
 *   junior must use tools"): `senior_open` (consult), the junior proposal
 *   (`junior_answer` / `junior_revise`) and `senior_review` each run the
 *   shared bounded tool loop over the role's read-only belt before emitting
 *   the structured reply — only when the belt is non-empty AND that role's
 *   provider implements `chatWithTools`. The read-only belt is the role's
 *   normal belt minus the workspace mutations
 *   (`workspace_write_file` / `workspace_edit_file` /
 *   `workspace_delete_file` / `workspace_run_shell`) and minus the
 *   display-only plan tool, so a senior consult call can never mutate and a
 *   tool-less configuration keeps the exact pre-tools request path (`ask`:
 *   no tools on the wire, no extra provider calls, the same prompt
 *   sections). `senior_decide` deliberately stays a plain call: the review
 *   immediately before it already ran the read-only checks, and the final
 *   arbiter statement should read the transcript rather than re-run it.
 *   Work mode is unchanged: the delegation, the junior's mutating
 *   deliverable loop, the senior's approval-brokered verify slice
 *   (including its documented `workspace_run_shell` carve-out) and the
 *   review/decision calls keep their exact behavior.
 * - Reasoning (thinking) persistence is STREAMING-ONLY: when token streaming
 *   is active (`streamTokens` + a stream consumer) the harness wraps its
 *   per-call `onThinkingDelta` sink, buffers the deltas, and after the call
 *   emits ONE bounded, sanitized, ANSI-stripped `reasoning` runtime event
 *   (`{role, kind, text, truncated}`, capped at `REASONING_EVENT_MAX_CHARS` =
 *   10k with the shared head+tail truncation marker) through `emitRuntime`.
 *   `RunManager`'s sidecar persister then writes it to
 *   `sessions/runtime/*.events.jsonl` automatically, so the web app can
 *   replay it as a collapsed "Thinking · replayed" row on reload. No protocol
 *   envelope or session-JSONL change: the event is purely additive and
 *   consumers that do not know it ignore it. Without streaming the provider
 *   contract returns no reasoning text at all, so non-streaming runs emit
 *   nothing — the TUI keeps its live-only thinking (no replay).
 * - Anthropic extended thinking (`--thinking-budget`) is a provider-layer
 *   option: the Messages adapter adds `thinking: {type:"enabled",
 *   budget_tokens:N}` when configured and captures the signed thinking blocks
 *   from the response. The tool loop carries those blocks on the assistant
 *   `ChatMessage` it appends, and the same adapter echoes them verbatim on the
 *   next tool-loop request (the API rejects a loop whose signatures were
 *   dropped). Unset keeps the Anthropic request byte-identical, other adapters
 *   ignore the field, and the blocks never enter a protocol envelope.
 * - Structured-payload discipline (BACKLOG, fixes 1 + 2 + 3): every structured
 *   node reply is checked against the strict zod schema and gets exactly ONE
 *   repair re-ask when it fails. Before the repair runs, the relaxed strict
 *   parse accepts any JSON object in the raw reply (bare, fenced, surrounded
 *   by prose — no byte-stable reply markers required) that passes the same
 *   strict check, so a valid payload never takes a needless repair. The
 *   repair turn is appended to the shared context as a marked `message`
 *   envelope from "user"
 *   (`[[REPAIR_REQUEST]]` … `[[/REPAIR_REQUEST]]`, the compaction-summary
 *   convention) and the request resends the conversation OpenAI-style: the
 *   bad reply as an assistant turn, the repair instruction as a user turn.
 *   A still-bad reply falls back to the tolerant pipeline (sanitize +
 *   defaults + one warning); a degraded review is forced to `revise`, and
 *   terminal non-acceptance fails before a decision. Each
 *   role's kind-specific reply formatting also places one tiny fenced,
 *   strict-valid payload example per structured kind on the request's
 *   transcript user turn (never into `shared/prompts.json` and never into the
 *   system prompt).
 * - Plugin lifecycle hooks (`plugins.ts` `dispatchHook`) bracket the run —
 *   `session_start` with the session id and workspace, `session_end` with
 *   `completed` / `cancelled` / `failed` — and every tool execution:
 *   `before_tool_call` may rewrite `args` in place or deny (a deny emits a
 *   `blocked` completion and returns the denial text as the tool result),
 *   `after_tool_call` may rewrite `result` before it is compacted and
 *   reported. Dispatch is fail-soft; a broken hook never breaks a run.
 *   Discovered skills (`options.skills`) append a pi-style
 *   `## Available skills` section (shared + the role's own scope) plus one
 *   invocation line; a role with no skills keeps the pre-skills prompt bytes.
 *   A structured reply that answers with `<skill name="…">` gets the body
 *   delivered as a `<skill-loaded>` user `message` envelope (kimi-code's
 *   convention, `deliverSkillRequest`) — at most three per run, each name at
 *   most once, role-scoped, and never a throw.
 * - Mid-run operator steering (wave 23, pi's `steer` idea reimplemented): the
 *   optional `options.steering` drain callback is read at every state-machine
 *   node boundary (after `maybeCompact`, so the text is not folded into a
 *   summary produced by the same boundary) and at every tool-loop iteration.
 *   Each drained text is appended as an ORDINARY `message` envelope from
 *   "user" to "senior" — payload `{text}`, dense `seq`, session JSONL
 *   included — with {@link STEERING_PREFIX} in the payload text so the model
 *   can tell it from the task. In a tool loop the opening system+user pair is
 *   re-rendered from the shared context so the next request of the in-flight
 *   conversation carries the steer inside the canonical transcript; it is
 *   never a second consecutive user turn (Anthropic and Google reject
 *   non-alternating turns, and the tool conversation's own replacement must
 *   not lose its tool/assistant pairing). No protocol kind, field or
 *   session-format change; nothing is appended after cancellation and a broken
 *   callback is fail-soft (one warning in `result.warnings`).
 */
import {
  assertValidUsage,
  RunBudgetExceededError,
  RunBudgetLedger,
  RunBudgetUsageError,
  type BudgetCallConfig,
  type BudgetReservation,
  type RunBudget,
} from "./budget.ts";
import { maxTokensForRole, thinkingBudgetForRole, type Config } from "./config.ts";
import { priceForModel, type ModelPrice } from "./cost.ts";
import { resolveCredentialPair } from "./credential_origin.ts";
import {
  acceptanceEvidenceLines,
  acceptanceEventProjection,
  acceptanceFailureError,
  cloneAcceptanceReport,
  executeAcceptanceVerifier,
  normalizeAcceptanceReport,
  resolveAcceptanceTimeoutMs,
  type AcceptanceReport,
  type AcceptanceVerifier,
  type AcceptanceVerifierInput,
} from "./acceptance.ts";
import { SharedContext, type ChatMessage } from "./context.ts";
import {
  compactContext,
  compactionTriggerChars,
  compactionTriggerTokens,
  compactionUnit,
  estimateTokens,
  isCompactionSummary,
  type CompactionSettings,
  type CompactionUnit,
} from "./compaction.ts";
import {
  buildRepairRequest,
  parsePayload,
  relaxedStrictPayload,
  strictPayloadIssues,
  STRUCTURED_PAYLOAD_KINDS,
  type PayloadIssueLike,
} from "./payloads.ts";
import { boundOutput, sanitizeOutput } from "./output.ts";
import { loadPrompts } from "./prompts.ts";
import { RepeatToolGuard, type RepeatToolGuardOptions } from "./repeatguard.ts";
import {
  dispatchHook,
  type HookRegistry,
  type HookRole,
} from "./plugins.ts";
import {
  Action,
  Decision,
  normalizeDecision,
  questionIssues,
  sanitizeQuestion,
  type ApprovalBroker,
  type ApprovalRequest,
  type OperatorQuestion,
  type QuestionOutcome,
} from "./permissions.ts";
import { validateArgs, type JsonSchemaSubset } from "./toolschema.ts";
import { nowIso, parseModelOutput, type Message } from "./protocol.ts";
import type { RoleEndpoint } from "./runtime.ts";
import type { HarnessResultSummary, StreamEvent, StreamToolStatus } from "./runstream.ts";
import { renderSkillsSection, type SkillCatalog, type SkillRole } from "./skills.ts";
import {
  WORKSPACE_INSTRUCTIONS_HEADING,
  loadWorkspaceInstructions,
  renderWorkspaceInstructions,
  type WorkspaceInstructionFile,
} from "./instructions.ts";
import { isEffortValue, normalizeEffortValue } from "./effort.ts";
import type { Workspace } from "./workspace.ts";
import {
  AnthropicProvider,
  buildProvider,
  type ChatOptions,
  emptyUsage,
  effectiveToolMutability,
  GoogleProvider,
  mergeUsage,
  MockProvider,
  OpenAICompatibleProvider,
  ProviderAbortError,
  ProviderContextOverflowError,
  type Provider,
  type ProviderAttemptAccounting,
  type ToolChatOptions,
  type ProviderKind,
  resolveProviderKind,
  roleProviderKind,
  type Tool,
  type ToolChatResponse,
  USAGE_KEYS,
  type UsageTotals,
} from "./provider.ts";
import {
  APPROVAL_DENY_LIMIT,
  clipArgs,
  clipBlock,
  clipText,
  compactToolResult,
  normalizeApprovalTarget,
  toolEvidenceLine,
  MAX_EVIDENCE_ENTRIES,
  CLIP_EVIDENCE_CHARS,
  REASONING_EVENT_MAX_CHARS,
  type RoleUsage,
  type RunApprovalBroker,
  type RuntimeEvent,
  type SubagentCompletedEvent,
} from "./runevents.ts";
import {
  formatSpillRead,
  SPILL_READ_TOOL_DESCRIPTION,
  SPILL_READ_TOOL_NAME,
  SPILL_READ_TOOL_PARAMETERS,
  SpillStore,
  spillInlineBudget,
  spillPreview,
  spillReadBudget,
  type SpillOptions,
} from "./spill.ts";
import {
  sanitizeTodos,
  summarizeTodos,
  todoResultText,
  TODO_TOOL_DESCRIPTION,
  TODO_TOOL_NAME,
  TODO_TOOL_PARAMETERS,
  type TodoItem,
} from "./todos.ts";
import {
  deriveSubagentLabel,
  newSubagentId,
  normalizeSubagentPreflight,
  resolveSubagentContextWindow,
  runSubagent,
  INTERRUPT_AGENT_TOOL_DESCRIPTION,
  INTERRUPT_AGENT_TOOL_NAME,
  INTERRUPT_AGENT_TOOL_PARAMETERS,
  LIST_AGENTS_TOOL_DESCRIPTION,
  LIST_AGENTS_TOOL_NAME,
  LIST_AGENTS_TOOL_PARAMETERS,
  SEND_MESSAGE_TOOL_DESCRIPTION,
  SEND_MESSAGE_TOOL_NAME,
  SEND_MESSAGE_TOOL_PARAMETERS,
  SUBAGENT_BACKGROUND_NOTE,
  SUBAGENT_CHILD_TOOL_NAMES,
  SUBAGENT_CONTROL_CALL_MAX_PER_RUN,
  SUBAGENT_DEFAULT_MAX_ACTIVE,
  SUBAGENT_DEFAULT_MAX_PER_RUN,
  SUBAGENT_APPROVAL_ACTION_MAX_CHARS,
  SUBAGENT_APPROVAL_COMMAND_MAX_CHARS,
  SUBAGENT_APPROVAL_REASON_MAX_CHARS,
  SUBAGENT_APPROVAL_TARGET_MAX_CHARS,
  SUBAGENT_CONTEXT_MAX_CHARS,
  SUBAGENT_EFFORT_MAX_CHARS,
  SUBAGENT_FOLLOWUP_QUEUE_MAX,
  SUBAGENT_FOLLOWUP_TEXT_MAX_CHARS,
  SUBAGENT_MAX_LABEL_CHARS,
  SUBAGENT_MAX_TASK_CHARS,
  SUBAGENT_MODEL_MAX_CHARS,
  SUBAGENT_MODEL_PATTERN,
  SUBAGENT_READ_TOOL_NAMES,
  SUBAGENT_REPORT_TOOL_DESCRIPTION,
  SUBAGENT_REPORT_TOOL_NAME,
  SUBAGENT_REPORT_TOOL_PARAMETERS,
  SUBAGENT_RESULT_MAX_CHARS,
  SUBAGENT_SHUTDOWN_GRACE_MS,
  SUBAGENT_SYSTEM_PROMPT,
  SUBAGENT_TOOL_DESCRIPTION,
  SUBAGENT_TOOL_NAME,
  SUBAGENT_TOOL_PARAMETERS,
  subagentFollowUpMessage,
  type SubagentApprovalStatus,
  type SubagentCancelledBy,
  type SubagentControlHandle,
  type SubagentEndpoint,
  type SubagentFollowUp,
  type SubagentFollowUpFrom,
  type SubagentFollowUpSendResult,
  type SubagentPreflightMetadata,
  type SubagentRole,
  type SubagentSettings,
  type SubagentStatus,
  type SubagentTranscriptEntry,
} from "./subagent.ts";

export type {
  AcceptanceCheck,
  AcceptanceReport,
  AcceptanceStatus,
  AcceptanceVerifier,
  AcceptanceVerifierInput,
} from "./acceptance.ts";

const FALLBACK_TEXT = "The model did not return a structured reply; using the text as is.";

const ALLOWED_KEYS: Record<string, string[]> = {
  consult: ["task", "ask", "expect", "deadline_hint"],
  proposal: ["title", "answer", "rationale", "risks", "confidence", "asks"],
  delegation: ["work", "acceptance", "return", "notes"],
  deliverable: ["result", "artifacts", "notes", "confidence"],
  review: ["verdict", "notes", "points"],
  decision: ["decision", "rationale", "confidence", "dissent", "accepted_proposals"],
  message: ["text"],
};

function asList(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value.map((v) => String(v));
  if (typeof value === "string" && value.trim()) return [value.trim()];
  return [];
}

function asConfidence(value: unknown): number {
  const num = Number(value);
  if (Number.isNaN(num)) return 0.5;
  return Math.max(0, Math.min(1, num));
}

function taskOf(ctx: SharedContext): string {
  for (const event of ctx.events) {
    if (event.from === "user" && event.kind === "message") {
      return String(event.payload.text ?? "");
    }
  }
  return "";
}

export function sanitizePayload(
  kind: string,
  payload: Record<string, unknown> | null | undefined,
  text: string,
  task = "",
): Record<string, unknown> {
  const data: Record<string, unknown> =
    payload && typeof payload === "object" ? { ...payload } : {};
  const allowed = ALLOWED_KEYS[kind];
  if (allowed) {
    for (const key of Object.keys(data)) {
      if (!allowed.includes(key)) delete data[key];
    }
  }

  if (kind === "consult") {
    if (data.task === undefined) data.task = task;
    if (data.ask === undefined) data.ask = text.trim() || "Please give a proposal.";
    if (data.expect === undefined) data.expect = "proposal";
  } else if (kind === "proposal") {
    if (data.title === undefined) data.title = "Proposal";
    if (data.answer === undefined) data.answer = text.trim() || FALLBACK_TEXT;
    data.risks = asList(data.risks);
    data.asks = asList(data.asks);
    data.confidence = asConfidence(data.confidence);
  } else if (kind === "delegation") {
    if (data.work === undefined) data.work = task || text.trim();
    const acceptance = asList(data.acceptance);
    data.acceptance = acceptance.length === 0 ? ["done"] : acceptance;
    if (data.return === undefined) data.return = "deliverable";
  } else if (kind === "deliverable") {
    if (data.result === undefined) data.result = text.trim() || FALLBACK_TEXT;
    data.artifacts = asList(data.artifacts);
    data.confidence = asConfidence(data.confidence);
  } else if (kind === "review") {
    if (
      data.verdict !== "accept" &&
      data.verdict !== "revise" &&
      data.verdict !== "reject"
    ) {
      data.verdict = "revise";
    }
    if (data.notes === undefined) data.notes = "";
    data.points = asList(data.points);
  } else if (kind === "decision") {
    if (data.decision === undefined) data.decision = text.trim() || FALLBACK_TEXT;
    if (data.rationale === undefined) data.rationale = "";
    data.confidence = asConfidence(data.confidence);
    if (data.dissent === undefined) data.dissent = null;
    data.accepted_proposals = asList(data.accepted_proposals);
  } else if (kind === "message") {
    if (data.text === undefined) data.text = text.trim();
  }
  return data;
}

/**
 * The strict payload check for one raw node reply, with the relaxed-parse
 * fallback (BACKLOG fix 2). Runs the tolerant parse and the strict zod check
 * first; only when issues remain does it scan the raw reply for a JSON object
 * candidate (every fenced block and every brace-delimited span, byte-stable
 * markers or not) that fully passes the SAME strict check — zod schema plus
 * protocol-required fields — and accepts the first such candidate. Returns
 * the payload to keep (the accepted candidate, else the tolerant parse's) and
 * the issues to feed back (null when the reply is acceptable).
 */
function strictReplyCheck(
  kind: string,
  reply: string,
): { payload: Record<string, unknown>; issues: PayloadIssueLike[] | null } {
  const parsed = parseModelOutput(reply, kind);
  const issues = strictPayloadIssues(kind, parsed.payload, parsed.parseFailed);
  if (issues === null) return { payload: parsed.payload, issues: null };
  const relaxed = relaxedStrictPayload(kind, reply);
  return relaxed !== null
    ? { payload: relaxed, issues: null }
    : { payload: parsed.payload, issues };
}

// ---------------------------------------------------------------------------
// state-machine constants (ported from graph.py — keep in sync)
// ---------------------------------------------------------------------------

/**
 * Compatibility catalog of the senior's historical workspace verify names.
 * Authorization and belt filtering now use `Tool.mutability`, not this set:
 * work verification keeps `none` tools plus `workspace_run_shell`, while
 * consult nodes offer only `none` tools.
 */
export const SENIOR_VERIFY_TOOL_NAMES: ReadonlySet<string> = new Set([
  "workspace_read_file",
  "workspace_list_dir",
  "workspace_search_text",
  "workspace_run_shell",
]);

/**
 * Compatibility catalog of workspace mutation names. Belt policy uses tool
 * mutability metadata; these names alone never authorize or deny execution.
 */
export const WORKSPACE_MUTATION_TOOL_NAMES: ReadonlySet<string> = new Set([
  "workspace_write_file",
  "workspace_edit_file",
  "workspace_delete_file",
  "workspace_run_shell",
]);

/**
 * The built-in `ask_user` tool: a structured, mid-run question for the
 * operator, parked on the run's approval broker (a `RunApprovalBroker`) as an
 * `ApprovalRequest` with `kind: "question"` — the same park machinery as a
 * workspace mutation, deliberately not a new protocol envelope. Offered on
 * both belts in every mode whenever `HarnessOptions.approvals` is wired
 * (`serve`/TUI); without a broker the tool is not advertised. Like
 * `spill_read`, it never opens a tool loop by itself: it rides every loop a
 * real tool opens (and the junior deliverable loop, opened by any non-empty
 * belt), so belt-less consult runs keep their exact plain request path.
 */
export const ASK_USER_TOOL_NAME = "ask_user";

export const ASK_USER_TOOL_DESCRIPTION =
  "Ask the operator a structured question and wait for their answer. Use only when operator input is genuinely required and changes what you do next. Keep the question concise; give 2-4 realistic options (2..6), each with an optional short description; add an intent tag per option when a machine-readable answer helps; set multi_select only when several options can apply at once. The run waits until the operator answers or declines.";

/** Wire schema for the tool call args (validated at dispatch like plugin tools). */
export const ASK_USER_TOOL_PARAMETERS: JsonSchemaSubset = {
  type: "object",
  properties: {
    question: {
      type: "string",
      description: "the question for the operator (required, at most 1000 chars)",
    },
    header: {
      type: "string",
      description: "optional short heading (at most 120 chars)",
    },
    options: {
      type: "array",
      description: "2..6 answerable options",
      items: {
        type: "object",
        properties: {
          label: { type: "string", description: "the answer value (1..80 chars, unique)" },
          description: { type: "string", description: "optional help text (at most 200 chars)" },
          intent: {
            type: "string",
            description: "optional machine-readable tag (at most 40 chars, [a-z0-9_-])",
          },
        },
        required: ["label"],
      },
    },
    multi_select: {
      type: "boolean",
      description: "true when several options may be selected (default false)",
    },
  },
  required: ["question", "options"],
};

/** Model-facing result strings for one settled question (the contract). */
export function formatAskUserResult(
  outcome: QuestionOutcome,
  question: OperatorQuestion,
): string {
  if (outcome.status === "cancelled") return "question cancelled by operator stop";
  if (outcome.status === "declined") return "operator declined to answer";
  const byLabel = new Map(question.options.map((option) => [option.label, option]));
  const parts = outcome.labels.map((label) => {
    const intent = byLabel.get(label)?.intent;
    return intent !== undefined && intent !== "" ? `${label} (${intent})` : label;
  });
  return `operator answer: ${parts.join(", ")}`;
}

/**
 * Prefix carried by an operator steering envelope's payload text (wave 23,
 * mid-run steering). A steer rides as an ORDINARY protocol `message` envelope
 * from `"user"` to `"senior"` — the initial-task shape — so protocol kinds,
 * payload fields and the session JSONL format are untouched. The prefix is
 * plain payload text, deliberately bounded (a short byte-stable marker) and
 * documented here so the model can tell an operator steer from the original
 * task: the task is rendered inside `[[TASK]]`, a steer appears in
 * "Context events:" as `[[OPERATOR STEER]] …`. Consumers that only read the
 * payload text see the marker verbatim; nothing parses it.
 */
export const STEERING_PREFIX = "[[OPERATOR STEER]] ";

/**
 * Prefix carried by the auto-mode routing marker envelope's payload text
 * (real `auto` + Senior solo decision). The route WHY rides as an ORDINARY
 * protocol `message` envelope from `"user"` to `"senior"` — the
 * compaction-summary/steer convention — appended after the task envelope and
 * before the first cycle node: `[[AUTO ROUTE]] <route> — <reason>`. Both
 * brothers see it in "Context events:" on every later call, so the Junior
 * knows why it was (or was not) consulted. The prefix is plain payload text,
 * byte-stable once shipped; nothing in the renderer parses it. Rewind and the
 * web projection exclude it exactly like the other marked internal envelopes
 * (`sessionrewind.ts::isRealOperatorTask`, `web/src/chat.ts`).
 */
export const AUTO_ROUTE_PREFIX = "[[AUTO ROUTE]] ";

/**
 * Character budget for the routing reason inside the marker/event/result
 * (mirrors `REPAIR_ISSUE_CHARS`). The reason is flattened to one line and
 * clipped with the shared `clipText` ellipsis convention.
 */
export const ROUTE_REASON_CHARS = 500;

/**
 * Hard bound on steer envelopes appended to one run's shared context. The
 * runtime queue is already capped (`STEER_QUEUE_MAX` pending); this second,
 * run-lifetime cap keeps a callback that keeps producing text from growing the
 * context without bound. Beyond it a drained text is dropped with one warning.
 */
export const MAX_STEERING_ENVELOPES_PER_RUN = 16;

/** Hard bound on the junior's tool-calling loop iterations. */
export const MAX_JUNIOR_TOOL_ITERATIONS = 8;
/** Hard bound on the senior's verification loop iterations. */
export const MAX_SENIOR_VERIFY_ITERATIONS = 6;
/**
 * Hard bound on a consult-mode node's read-only tool-calling loop (consult,
 * proposal and review grounding). Four rounds are enough for a
 * read-inspect-then-answer pass; an exhausted loop still goes through the
 * ordinary one-shot structured-payload repair, exactly like the work loops.
 */
export const MAX_CONSULT_TOOL_ITERATIONS = 4;

const VERIFY_INSTRUCTION =
  "\n\nBefore reviewing, verify the junior's deliverable yourself. Use the " +
  "read-only workspace tools to inspect the actual results and run_shell to " +
  "run the relevant checks, then state what you found.";

// ---------------------------------------------------------------------------
// assembled system-prompt sections (appended after the shared base prompt)
// ---------------------------------------------------------------------------

/**
 * Section names of the assembled system prompt, in append order. The base
 * section is the shared prompts.json text (kept byte-identical); the other
 * sections are assembled from the role's actual tool belt by
 * `assembleSystemPrompt` — never written into prompts.json.
 */
export const PROMPT_SECTION_BASE = "base";
export const PROMPT_SECTION_TOOLS = "Available tools";
export const PROMPT_SECTION_USING_TOOLS = "Using tools";
export const PROMPT_SECTION_SKILLS = "Available skills";
/**
 * Audit identifier for the workspace-instructions block. The prompt heading is
 * `## Workspace instructions`; the audit vocabulary uses the short stable
 * section name `instructions`.
 */
export const PROMPT_SECTION_INSTRUCTIONS = "instructions";

/** One-line tool description cap inside the `## Available tools` section. */
const PROMPT_TOOL_DESCRIPTION_CHARS = 160;

const USING_TOOLS_BODY = [
  "- Results must come from tool calls, not from memory or invention. When the work depends on files, directories, commands or other workspace state, call a tool and use what it returns.",
  "- On delegated work, do the work with your tools first and report afterwards. Never describe work you did not perform.",
  "- Report tool-grounded evidence in the deliverable — paths, commands and outcomes — so the senior can verify it.",
  "- Focus on files and commands relevant to the task. Harness session storage (session files, settings, writer locks) is internal runtime state, not evidence about project goals or product requirements, unless the task explicitly concerns session storage.",
].join("\n");

/**
 * Appended to the junior's rendered transcript on the deliverable turn (work
 * mode). The transcript — including the `[[TASK]]` markers — stays
 * byte-stable; this rides after it, exactly like VERIFY_INSTRUCTION does for
 * the senior.
 */
export const DELEGATION_DIRECTIVE =
  "\n\nThe senior delegated this work to you. Perform it now with your tools: " +
  "inspect what you need, make the required changes, and run the checks the " +
  "acceptance criteria call for. Then reply with the deliverable JSON object " +
  "(result, artifacts, notes, confidence), with the tool evidence (paths, " +
  "commands, outcomes) in `artifacts`. Do not describe work you did not perform.";

/**
 * The auto-mode routing instruction (code-only; `shared/prompts.json` stays
 * byte-identical). It rides the routing call's transcript user turn BEFORE
 * the reply-format block — unlike DELEGATION_DIRECTIVE, which trails it — so
 * `trailingReplyFormat`'s existing suffix handling stays sufficient: an
 * overflow rebuild re-applying `withReplyFormat` sees a clean trailing block.
 * The work-availability sentence is computed from the SAME predicate as
 * guardrail G1 (`options.workspace !== undefined`), so the router is never
 * told work is possible when it is not.
 */
export const ROUTING_DIRECTIVE =
  "\n\nAuto mode: choose how this run proceeds on the CURRENT task; do not " +
  "perform the task now. Reply with the route payload. `solo`: you can fully " +
  "answer the task yourself from knowledge, the transcript and read-only " +
  "inspection — no workspace changes are needed and the junior's contribution " +
  "would not materially improve the answer. `consult`: the junior's advice or " +
  "proposal would improve the answer (the default when in doubt). `work`: the " +
  "task requires actually performing workspace changes. ";

/** G1 honesty: the routing directive's work-availability sentence. */
export const ROUTING_WORK_AVAILABLE =
  "Work mode is available in this run (a workspace with write tools is bound).";
export const ROUTING_WORK_UNAVAILABLE =
  "Work mode is NOT available in this run (no workspace is bound); choosing work falls back to consult.";

/**
 * Emitted once per run when explicit `work` mode is requested but no workspace
 * is bound: the junior has no workspace tools, so file changes and commands are
 * unavailable. Auto mode has its own downgrade warning; consult never needs it.
 */
export const WORK_MODE_NO_WORKSPACE_WARNING =
  "work mode requested without a workspace: the junior has no workspace tools, so file changes and commands are unavailable; bind --workspace or use consult";

/** The routing directive's closing instruction (after the availability line). */
const ROUTING_REASON_INSTRUCTION = " Give a one-sentence reason.";

/**
 * The solo decision instruction (code-only; `shared/prompts.json` stays
 * byte-identical). It rides the solo decision call's transcript user turn
 * BEFORE the reply-format block, exactly like the routing directive. The
 * honesty guard is contractual: a solo decision is advice, never execution —
 * the solo belt is structurally read-only, and the directive forbids claiming
 * unperformed work. No confidence cap is imposed: calibration is the model's
 * declared judgment, recorded as-is (sanitize fallback 0.5).
 */
export const SOLO_DECISION_DIRECTIVE =
  "\n\nYou chose to answer this task solo, without the junior. Ground every " +
  "file or command claim in the read-only tools offered for this call; never " +
  "invent results. You have made NO workspace changes: if the task actually " +
  "requires changes, give the concrete plan and state that execution needs " +
  "work mode — do not claim performed work. State confidence honestly; no " +
  "junior was consulted, so dissent is null and accepted_proposals is empty " +
  "unless the transcript already contains proposals you accept.";

/** One prompt line for a tool: `- name — one-line description`. */
function toolLine(tool: Tool): string {
  const description = clipText(tool.description ?? "", PROMPT_TOOL_DESCRIPTION_CHARS);
  return description ? `- ${tool.name} — ${description}` : `- ${tool.name}`;
}

/** De-duplicated belt (the tool loop's map keeps one definition per name). */
function uniqueBelt(tools: Tool[]): Tool[] {
  const seen = new Set<string>();
  const belt: Tool[] = [];
  for (const tool of tools) {
    if (seen.has(tool.name)) continue;
    seen.add(tool.name);
    belt.push(tool);
  }
  return belt;
}

/** Section names present in an assembled system prompt, in order. */
function sectionNames(system: string): string[] {
  const names = [PROMPT_SECTION_BASE];
  // Anchor each heading to a whole line. An instruction file's source text is
  // quote-prefixed, but this also keeps any inline mention (from a base prompt
  // or a future section) from forging an audit entry.
  const has = (name: string): boolean =>
    new RegExp(`^## ${name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}$`, "m").test(system);
  if (has(PROMPT_SECTION_TOOLS)) names.push(PROMPT_SECTION_TOOLS);
  if (has(PROMPT_SECTION_USING_TOOLS)) names.push(PROMPT_SECTION_USING_TOOLS);
  if (has(PROMPT_SECTION_SKILLS)) names.push(PROMPT_SECTION_SKILLS);
  if (has(WORKSPACE_INSTRUCTIONS_HEADING)) names.push(PROMPT_SECTION_INSTRUCTIONS);
  return names;
}

/**
 * One tiny, strict-valid example payload per structured node kind (BACKLOG
 * "Structured-payload discipline", fix 3). Each entry is a real payload the
 * zod schema accepts — the tests validate every one — and stays at four or
 * five fields so it costs a few dozen tokens. The examples live in code only:
 * `shared/prompts.json` (both copies) stays byte-identical.
 */
export const PAYLOAD_EXAMPLES: Record<string, Record<string, unknown>> = {
  consult: { task: "…", ask: "…", expect: "proposal", deadline_hint: "today" },
  proposal: { title: "…", answer: "…", rationale: "…", risks: ["…"], confidence: 0.7 },
  delegation: { work: "…", acceptance: ["…"], return: "deliverable", notes: "" },
  deliverable: { result: "…", artifacts: ["path/to/artifact"], notes: "…", confidence: 0.8 },
  review: { verdict: "accept", notes: "…", points: ["…"] },
  decision: { decision: "…", rationale: "…", confidence: 0.7, dissent: null, accepted_proposals: ["…"] },
  route: { route: "consult", reason: "…" },
};

/**
 * Stable marker the few-shot block carries in the request tail. The offline
 * fault suite uses it to identify the requested node without reading the system
 * prompt (which is now kind-stable for cache reuse).
 */
export const REPLY_FORMAT_MARKER = "Requested payload:";

/**
 * The few-shot block for one structured node kind, or "" for a kind without an
 * example (`message`, `verify`). It rides on the request's transcript user
 * turn (the last user message for plain calls, the opening user turn for tool
 * loops), not in the system prompt: the system prefix must stay stable for
 * implicit (OpenAI/DeepSeek) and explicit (Anthropic) prompt caching. The
 * marker is intentionally plain text so the fault suite can parse the kind
 * without relying on the fence.
 */
export function replyFormatBlock(kind: string): string {
  const example = PAYLOAD_EXAMPLES[kind];
  if (example === undefined) return "";
  return [
    `${REPLY_FORMAT_MARKER} ${kind}`,
    "Reply with exactly one fenced json block of this shape, with your own values:",
    "",
    "```json",
    JSON.stringify(example),
    "```",
  ].join("\n");
}

const REPLY_FORMAT_KINDS = Object.keys(PAYLOAD_EXAMPLES);

/**
 * Find a reply-format block only when it is genuinely trailing (optionally
 * followed by the delegation directive). This deliberately does NOT search for
 * the marker anywhere in the text: a user task, pasted log, model field or
 * steering note can contain `Requested payload:` and must never be truncated.
 */
function trailingReplyFormat(
  content: string,
): { base: string; block: string; suffix: string } | null {
  for (const kind of REPLY_FORMAT_KINDS) {
    const block = replyFormatBlock(kind);
    if (block === "") continue;
    if (content.endsWith(block)) {
      return { base: content.slice(0, -block.length).replace(/\s+$/u, ""), block, suffix: "" };
    }
    const withDirective = block + DELEGATION_DIRECTIVE;
    if (content.endsWith(withDirective)) {
      return {
        base: content.slice(0, -withDirective.length).replace(/\s+$/u, ""),
        block,
        suffix: DELEGATION_DIRECTIVE,
      };
    }
  }
  return null;
}

/**
 * Append (or replace) the current kind's reply-format block on the last user
 * message. The input is never mutated: the returned array is a copy when a
 * change is needed. An existing trailing block for the same kind is a no-op.
 * A different *trailing* block is replaced (preserving a trailing
 * `DELEGATION_DIRECTIVE`); a marker-like occurrence in ordinary text is left
 * untouched, and the correct block is appended after it.
 */
export function withReplyFormat(messages: ChatMessage[], kind: string): ChatMessage[] {
  const block = replyFormatBlock(kind);
  if (block === "") return messages;
  let index = -1;
  for (let cursor = messages.length - 1; cursor >= 0; cursor -= 1) {
    if (messages[cursor]!.role === "user") {
      index = cursor;
      break;
    }
  }
  if (index < 0) return messages;
  const content = messages[index]!.content;
  const trailing = trailingReplyFormat(content);
  if (trailing?.block === block) return messages;
  const base = trailing?.base ?? content;
  const suffix = trailing?.suffix ?? "";
  const next = messages.slice();
  next[index] = { ...messages[index]!, content: `${base}\n\n${block}${suffix}` };
  return next;
}

export interface AssembledPrompt {
  text: string;
  /** Section names in append order (the base section first). */
  sections: string[];
}

/**
 * Optional extras for {@link assembleSystemPrompt}: the discovered skills, the
 * role the prompt is assembled for, and the already-rendered workspace
 * instructions block. The skills section is appended only when the role
 * actually has skills (`renderSkillsSection` returns null otherwise), and the
 * instructions block only when it is non-empty, so a harness with neither
 * produces exactly the pre-skills/pre-instructions prompt bytes.
 */
export interface PromptAssemblyOptions {
  skills?: SkillCatalog;
  role?: SkillRole;
  /** Rendered `## Workspace instructions` block; appended LAST. */
  instructions?: string;
}

/**
 * The one-line pointer that follows the `## Available skills` list. The body
 * stays out of the prompt (it is injected on demand via `renderSkillBody`);
 * this tells the model the invocation grammar.
 */
export const SKILLS_GUIDANCE =
  'To use a skill, reply with <skill name="skill-name"> and the skill\'s body will be provided.';

/**
 * The invocation grammar the guidance advertises: `<skill name="…">`, with an
 * optional closing slash and optional quotes. Case-insensitive, matching the
 * case-insensitive name lookup below. `g` so a reply may mention several
 * skills; `matchAll` clones the pattern and does not mutate `lastIndex`.
 */
const SKILL_REQUEST_RE = /<skill\s+name\s*=\s*["']?([a-z0-9_-]+)["']?\s*\/?\s*>/gi;

/**
 * Per-run cap on delivered skill bodies. Three is enough for a cooperation
 * cycle to pick up the common failure/coding/checklist skills; beyond that the
 * context cost outweighs the value, and a model looping on `<skill>` must not
 * be able to grow the transcript without bound.
 */
const MAX_SKILL_INJECTIONS = 3;

/**
 * The delivery block appended when the model asks for a skill: kimi-code's
 * `<skill-loaded name="…">body</skill-loaded>` convention. The body is the
 * skill's markdown alone — `skills.ts::renderSkillBody` wraps the SAME body in
 * `<skill name="…">`, so reusing it here would nest two wrappers; the
 * `skill-loaded` element is the one marker consumers and models see.
 */
function renderSkillLoaded(name: string, body: string): string {
  return `<skill-loaded name="${name}">\n${body}\n</skill-loaded>`;
}

/**
 * Append pi-style tool sections to a role's base system prompt. With an empty
 * belt the model is told so explicitly instead of being left to guess; with a
 * belt it gets the exact model-facing names (MCP namespacing already applied
 * by `mcp.ts`) plus the use-these-tools directive.
 *
 * The `kind` argument is kept for API compatibility but no longer changes the
 * system prompt: the kind-specific few-shot block rides on the request's
 * transcript user turn (`withReplyFormat`). For one role with the same tool
 * belt, skills and workspace instructions, the system prefix is therefore
 * byte-identical across nodes — what provider prompt caching can actually
 * reuse. A different belt (e.g. the senior's verify slice vs. its empty
 * decision call) still starts a different prefix.
 *
 * `options.skills` + `options.role` append the pi-style `## Available skills`
 * section (shared scope plus the role's own) and the invocation guidance line;
 * a role without skills gets neither the section nor the sections-list entry,
 * keeping the prompt byte-identical to the pre-skills assembly.
 *
 * `options.instructions` appends the rendered workspace-instructions block
 * after every other section, so a workspace with no instruction files leaves
 * the prompt bytes unchanged.
 */
export function assembleSystemPrompt(
  base: string,
  tools: Tool[],
  _kind?: string,
  options: PromptAssemblyOptions = {},
): AssembledPrompt {
  const belt = uniqueBelt(tools);
  const parts = [base];
  const sections = [PROMPT_SECTION_BASE];
  if (belt.length === 0) {
    parts.push(`## ${PROMPT_SECTION_TOOLS}\n\nYou have no tools; answer from the transcript.`);
    sections.push(PROMPT_SECTION_TOOLS);
  } else {
    parts.push(`## ${PROMPT_SECTION_TOOLS}\n\n${belt.map(toolLine).join("\n")}`);
    parts.push(`## ${PROMPT_SECTION_USING_TOOLS}\n\n${USING_TOOLS_BODY}`);
    sections.push(PROMPT_SECTION_TOOLS, PROMPT_SECTION_USING_TOOLS);
  }
  const skills = options.skills;
  const role = options.role;
  if (skills !== undefined && role !== undefined) {
    const skillsSection = renderSkillsSection(skills, role);
    if (skillsSection !== null) {
      parts.push(skillsSection);
      parts.push(SKILLS_GUIDANCE);
      sections.push(PROMPT_SECTION_SKILLS);
    }
  }
  if (options.instructions !== undefined && options.instructions !== "") {
    parts.push(options.instructions);
    sections.push(PROMPT_SECTION_INSTRUCTIONS);
  }
  return { text: parts.join("\n\n"), sections };
}

// ---------------------------------------------------------------------------
// same-session serialization (RunManager scheduling rule in runtime.py:
// same-session runs stay strictly serialized so envelope seq never corrupts)
// ---------------------------------------------------------------------------

const fileSessionTails = new Map<string, Promise<void>>();
const contextSessionTails = new WeakMap<SharedContext, Promise<void>>();

/**
 * Number of settled per-session tail promises the file-keyed mutex map still
 * holds. Internal test seam for the leak regression — deliberately NOT
 * re-exported from `index.ts` (not public API).
 */
export function fileSessionTailsSize(): number {
  return fileSessionTails.size;
}

/**
 * Acquire the in-process mutex for `ctx`'s session: keyed by the session
 * file path when the context persists to one, otherwise by context identity.
 * Concurrent `run()` calls on the same session queue up (never interleave);
 * resolves to a function that releases the mutex.
 */
function acquireSession(ctx: SharedContext): Promise<() => void> {
  let get: () => Promise<void> | undefined;
  let set: (tail: Promise<void>) => void;
  let clear: (tail: Promise<void>) => void;
  if (ctx.store !== null) {
    const key = `file:${ctx.store.path}`;
    get = () => fileSessionTails.get(key);
    set = (tail) => {
      fileSessionTails.set(key, tail);
    };
    clear = (tail) => {
      // Delete only while the key still maps to THIS tail: a later run may
      // already have queued its own tail for the same session file.
      if (fileSessionTails.get(key) === tail) fileSessionTails.delete(key);
    };
  } else {
    get = () => contextSessionTails.get(ctx);
    set = (tail) => {
      contextSessionTails.set(ctx, tail);
    };
    clear = (tail) => {
      if (contextSessionTails.get(ctx) === tail) contextSessionTails.delete(ctx);
    };
  }
  const prev = get() ?? Promise.resolve();
  let releaseFn!: () => void;
  const current = new Promise<void>((resolve) => {
    releaseFn = resolve;
  });
  const tail = prev.then(() => current);
  set(tail);
  // A settled run must not leave its promise in the module-level map forever:
  // drop the key once this tail settles (fulfilled or rejected). The
  // identity check inside `clear` keeps the delete safe against a newer tail.
  const settled = (): void => {
    clear(tail);
  };
  tail.then(settled, settled);
  return prev.then(() => releaseFn);
}

// ---------------------------------------------------------------------------
// harness options / result
// ---------------------------------------------------------------------------

/**
 * The three role scopes a tool can be assigned to (BACKLOG "Role-scoped
 * tool context"). `shared` tools are callable by both brothers; `senior` /
 * `junior` tools stay on that role's belt only.
 */
export type ToolRoleScope = "shared" | "senior" | "junior";

/**
 * Role-scoped tool registry. Belt composition (workspace built-ins aside):
 * the junior belt is `shared + junior`, while the senior's verify slice keeps
 * only non-mutating entries from those scopes plus `workspace_run_shell`.
 */
export interface ToolScopes {
  /** Callable by both brothers when their node's mutability policy permits. */
  shared?: Tool[];
  /** Senior-only: joins the verify slice only when non-mutating. */
  senior?: Tool[];
  /** Junior-only: joins the junior's delegation belt. */
  junior?: Tool[];
}

export interface HarnessOptions {
  /** Senior provider override (tests/custom wiring). */
  senior?: Provider;
  /** Junior provider override (tests/custom wiring). */
  junior?: Provider;
  /**
   * Per-role resolved endpoints (Stage 18): when a role's endpoint is given,
   * that role's provider is built from its own baseUrl/apiKey/model
   * (`providerFromEndpoint`). Empty endpoint fields inherit the shared
   * credential pair atomically; a URL-only override may inherit a shared key
   * only on the same origin. Roles without an endpoint keep the shared-config
   * provider construction.
   */
  endpoints?: { senior?: RoleEndpoint; junior?: RoleEndpoint };
  /**
   * Role-scoped tool registry (BACKLOG "Role-scoped tool context"): `shared`
   * tools join both brothers' belts, `senior` tools join only the senior's
   * verify slice, `junior` tools join only the junior's delegation belt.
   * MCP servers load through `mcp.ts` and hand their per-role tool lists in
   * here (keeping the MCP client alive for the run is the caller's job).
   */
  toolScopes?: ToolScopes;
  /**
   * Back-compat shorthand for `toolScopes.junior`: the junior's full tool
   * set (workspace + plugins + MCP in Python). New code should prefer
   * `toolScopes`.
   */
  tools?: Tool[];
  /**
   * A confined workspace: its tools (`workspace_*`) become the junior's tool
   * set (prepended to the junior belt), with mutations gated by the
   * workspace's PermissionManager/approval broker. The senior automatically
   * gets non-mutating workspace tools plus `workspace_run_shell`. Work mode
   * always requires executable acceptance; without a verifier it fails closed.
   */
  workspace?: Workspace;
  /**
   * Executable work-acceptance gate. When supplied, every actual work
   * deliverable revision is verified exactly once before senior verification
   * and review. Criteria are passed as opaque strings; the harness never
   * interprets or executes them. A failed/unverified report forces `revise` and
   * blocks the final decision. Workspace-bound work requires this gate even
   * when the option is omitted; non-workspace work keeps legacy behavior unless
   * `requireAcceptanceVerification` is set.
   */
  acceptanceVerifier?: AcceptanceVerifier;
  /**
   * Fail closed when no `acceptanceVerifier` is configured. This is automatic
   * for workspace-bound work; setting it extends the same guarantee to
   * non-workspace work runs, which produce an `unverified` acceptance report
   * instead of silently accepting work.
   */
  requireAcceptanceVerification?: boolean;
  /**
   * Bound one acceptance-verifier invocation (default 30 s, hard max 5 min).
   * The verifier receives a signal aborted by this timeout or the run's stop.
   */
  acceptanceTimeoutMs?: number;
  /**
   * Additive: the run's approval broker (a `RunApprovalBroker` on `serve`/TUI).
   * External tool mutations require an explicit allow from this broker; absent
   * a broker they are denied without execution. When set, the built-in
   * `ask_user` tool also joins both roles' belts and parks structured operator
   * questions here — no workspace is required.
   */
  approvals?: ApprovalBroker;
  /**
   * Root-level workspace instructions (`AGENTS.md`, then `CLAUDE.md`) appended
   * last to both roles' system prompts. Enabled by default for a
   * workspace-bound harness (`workspace` set); `false` disables it. An options
   * object overrides the candidate names and the per-file / aggregate
   * character caps. The files are read once in the constructor, only as
   * regular files directly under `workspace.root` (never symlinks or nested
   * paths); text is capped, de-duplicated and rendered as UNTRUSTED project
   * guidance — it never overrides the system/operator instructions or grants
   * permissions. No files means no prompt section and byte-identical prompts.
   */
  projectInstructions?: false | {
    /** Root-level file names in load order (default `AGENTS.md`, `CLAUDE.md`). */
    files?: readonly string[];
    /** Per-file character cap (default 16 Ki). */
    maxChars?: number;
    /** Aggregate character cap (default 32 Ki). */
    maxTotalChars?: number;
  };
  /**
   * Back-compat shorthand for `toolScopes.senior`: extra senior tools
   * joining the verify slice unfiltered — the analogue of Python's
   * `plugin_tools["senior"]` (operator-installed extensions).
   */
  seniorTools?: Tool[];
  /**
   * Context compaction (pi's algorithm ported in `compaction.ts`): when the
   * rendered context passes `thresholdChars - reserveChars` (char mode) or
   * `contextWindow - reserveTokens` estimated tokens (token mode, active when
   * `contextWindow` or `thresholdTokens` is set), an old prefix is summarized
   * by the configured provider (the senior's by default — the existing
   * `Provider` abstraction, never a second HTTP client) and replaced by a
   * marked summary event; `force` compacts once at the start (`--compact`).
   * A `ProviderContextOverflowError` from any provider call compacts once and
   * retries that call (overflow recovery works even without a threshold; a
   * known window sizes the recovery budgets in tokens). Fail-soft by contract:
   * a summarization failure logs a warning (`result.warnings`) and the run
   * continues with the full context.
   */
  compaction?: CompactionSettings;
  /**
   * Bounded tool-output spill: when set, a plain-text tool result longer than
   * `maxInlineChars` (default 20,000) is saved in full under `root` and the
   * model receives a bounded head/tail preview plus a
   * `[[SPILL id=… chars=…]]` marker and one `spill_read` instruction line.
   * `spill_read` joins both role belts and reads only validated spill ids,
   * never a path. A storage failure is
   * fail-soft: the result falls back to the existing clipping marker and the
   * run records one warning. Files persist until the operator removes `root`;
   * the harness does not delete them.
   */
  spill?: SpillOptions;
  /**
   * Helper subagents (`src/subagent.ts`): when configured, the Senior gains the
   * model-facing `subagent` tool. A child is a single-role worker with isolated
   * context, its own fresh provider instance, a bounded task/report and a
   * durable child transcript under `settings.store.directory`. A
   * workspace-bound child gets the seven workspace built-ins (the three reads
   * plus write/edit/delete/shell); every child mutation is an ordinary
   * approval on the parent run's broker, tagged with the child's identity, so
   * the run's permission mode decides what a helper may do. The parent's
   * runtime stream carries `subagent_started` / `subagent_activity` /
   * `subagent_completed` events for the live tree. The child cannot spawn
   * another child. `serve`/web enables it; other surfaces opt in.
   */
  subagents?: SubagentSettings;
  /**
   * Advisory repeat-tool-call guard (`repeatguard.ts`): one instance per
   * tool-loop invocation counts consecutive calls with the same tool name and
   * canonically identical arguments, and appends a gentle reminder to the
   * MODEL-FACING tool result at the first threshold (default 3) and a detailed
   * one at later thresholds (5, 8). It never blocks a call; a new user message
   * (or the next node's loop) resets the chain. Enabled by default with the
   * defaults; `false` disables it. Runtime `tool_completed`/stream
   * `tool_result` records and protocol envelopes are unchanged.
   */
  repeatToolGuard?: RepeatToolGuardOptions | false;
  /** Overrides `cfg.maxRounds` for this harness instance. */
  maxRounds?: number;
  /** Whole-run cross-role token/nano-USD admission budget (requires per-role maxTokens). */
  budget?: RunBudget;
  /**
   * Resume-only task-envelope dedupe (default `false`). When `false`, `run`
   * always appends the submitted task as the opening `user`/`message`
   * envelope, so a repeated prompt is a real new turn even when an identical
   * user message already exists anywhere in the context. `true` restores the
   * historical check (skip the append when an identical `user`/`message`
   * envelope already exists) and belongs only to callers whose context already
   * legitimately carries the task: `run`/`chat` on `--resume` (the session
   * file was loaded) and the TUI's attachment pre-append path (it appends the
   * task itself). Never wire it on `serve`: the server deliberately does not
   * pre-append the task, so a repeated prompt must create a new envelope.
   */
  dedupeInitialTask?: boolean;
  /**
   * Plugin lifecycle hooks (`plugins.ts`): `session_start` / `session_end`
   * around the run and `before_tool_call` / `after_tool_call` around every
   * tool execution. Dispatch is fail-soft (a throwing handler is recorded on
   * its plugin's diagnostics and never breaks the run); a `before_tool_call`
   * deny is monotonic and turns the call into a `blocked` tool result.
   */
  hooks?: HookRegistry;
  /**
   * Discovered skills (`skills.ts`). Each role's system prompt advertises the
   * `shared` skills plus its own scope; a role with no skills gets no section,
   * so the prompt bytes are unchanged when nothing is configured.
   */
  skills?: SkillCatalog;
  /** Cooperative cancellation: checked between model calls. */
  signal?: AbortSignal;
  /** Typed runtime-event hook (tool_started / tool_completed / prompt_audit). */
  onEvent?: (event: RuntimeEvent) => void;
  /**
   * Per-envelope hook (the Python graph's `on_event=`): called with every
   * protocol envelope appended during the run, including the initial user
   * message — the server's SSE bridge turns these into `envelope` events.
   */
  onEnvelope?: (message: Message) => void;
  /**
   * In-process run stream (`runstream.ts`, the `run --stream` NDJSON
   * channel): `run_status` started/terminal, one `envelope` per appended
   * envelope, `repair` per repair pass, `tool_call`/`tool_result` around
   * every tool execution, and a terminal `result` summary on completion.
   * Fail-soft: a throwing sink never breaks the run. This is additional to
   * (never a replacement for) `onEvent` / `onEnvelope` and the server's
   * `RuntimeEventStore` SSE path.
   */
  onStreamEvent?: (event: StreamEvent) => void;
  /**
   * Ask providers to stream their replies and emit one `token` stream event
   * per delta (`{type: "token", role, kind: "text" | "thinking", delta, at}`),
   * in arrival order: `kind: "text"` for visible reply text and
   * `kind: "thinking"` for the model's reasoning deltas. Thinking deltas are
   * observational — they never enter the reply, the protocol envelopes or the
   * usage counters. Only active together with `onStreamEvent` — with no
   * consumer the call is exactly the non-streaming request, so unset/default
   * behavior (and the bytes on the wire) stay byte-identical. Token events are
   * additive to the envelope records; the reply value, usage accounting,
   * repair pass and tool loop are unchanged, and a mid-stream failure follows
   * the normal retry rules (deltas already delivered stay delivered).
   */
  streamTokens?: boolean;
  /**
   * Mid-run operator steering (wave 23): a drain callback read at every
   * state-machine node boundary and at every tool-loop iteration. Each
   * returned text is appended to the shared context as an ordinary protocol
   * `message` envelope from "user" to "senior" — payload `{text}`, dense
   * `seq`, session JSONL included — prefixed with {@link STEERING_PREFIX}, so
   * the NEXT provider call sees it. The callback is expected to
   * return-and-clear (a drained queue); it is called at most once per
   * boundary, in order, and never after the run is cancelled/terminal. Fail
   * soft by contract: a throwing callback (or a malformed return) records one
   * warning and never breaks the run. No new protocol kind/field and no
   * session-format change; an SSE consumer sees the envelope only when the
   * harness actually appends it.
   */
  steering?: () => string[];
  /**
   * Called after a drained steering text is actually appended to the run
   * context. Receives the raw trimmed text (no {@link STEERING_PREFIX}).
   * Fail-soft: a throwing hook must never break the run. Not called for texts
   * dropped by the per-run steering cap.
   */
  onSteerApplied?: (text: string) => void;
  /**
   * Per-attempt-timeout diagnostics (`provider.ts`): called at most once per
   * timed-out attempt that will be retried, never when the run is quiet.
   * Defaults to the provider's own sink (`console.error`), so warnings are
   * stderr-only and stdout stays pure in every output mode. The CLI passes
   * its `CliIO.error` through a three-per-run cap.
   */
  onProviderWarning?: (line: string) => void;
}

/**
 * One provider call's prompt/tool-belt audit record. Deliberately carries
 * names and lengths only — never prompt bodies, which may contain secrets.
 */
export interface PromptAuditEntry {
  role: "senior" | "junior";
  /**
   * The node kind the call answers: consult / delegation / proposal /
   * deliverable / verify / review / decision, plus the code-only auto-mode
   * routing pre-decision `route` (never a protocol envelope kind).
   */
  kind: string;
  /** Assembled system-prompt section names, in order. */
  sections: string[];
  /** Model-facing tool names offered on this call (MCP namespacing applied). */
  tools: string[];
  /**
   * Workspace instruction sources represented in this call's system prompt:
   * labels and included character counts only (never content). Absent when
   * the prompt carries no workspace-instructions section.
   */
  instructions?: Array<{ label: string; chars: number }>;
  /** Characters in the assembled system prompt. */
  systemChars: number;
  /** Characters in the rendered user message (the shared context). */
  userChars: number;
  /**
   * The tokens THIS request consumed, recorded after the reply settled
   * (additive; present only when the provider tracks usage). A role provider's
   * counters are cumulative, so the harness snapshots them before and after
   * each call and stores the difference; the family mapping is the provider's
   * own (`cached_tokens` for Anthropic cache reads, `cache_write_tokens` for
   * cache writes, `prompt_tokens` when reported). An overflow retry is a
   * separate provider request and therefore gets its own audit entry and its
   * own delta. Compaction summarizer calls are not role prompt calls, so they
   * stay out of this trail (they appear as a `call_usage` event with kind
   * `compaction`).
   */
  usage?: UsageTotals;
}

/**
 * The effective auto-mode routing decision (additive; present only on auto
 * runs). `route` is the route the run actually took after the harness
 * guardrails, `reason` the senior's justification (flattened, clipped to
 * {@link ROUTE_REASON_CHARS}); `downgradedFrom` is set only when guardrail G1
 * downgraded work→consult because no workspace is bound.
 */
export interface AutoRouteInfo {
  route: "solo" | "consult" | "work";
  reason: string;
  downgradedFrom?: "work";
}

export interface HarnessResult {
  task: string;
  messages: Message[];
  decision: Record<string, unknown>;
  rounds: number;
  context: SharedContext;
  errors: string[];
  /**
   * Fail-soft warnings (never run errors; a run with warnings still exits 0):
   * compaction failures ("context compaction failed: …; continuing with the
   * full context") and a broken/malformed operator-steering callback
   * ("operator steering failed: …; continuing without it"). Dropped steer
   * envelopes at {@link MAX_STEERING_ENVELOPES_PER_RUN} warn the same way.
   */
  warnings: string[];
  /** True when the run was stopped by the operator mid-cycle. */
  cancelled: boolean;
  /** Merged token usage of both roles' providers (zeros when untracked). */
  usage: UsageTotals;
  /**
   * The same run's usage split by acting role (additive; present only when at
   * least one provider call was measured). Each half is the sum of that role's
   * provider-call deltas, so its cache counters keep the provider family's own
   * mapping and a mixed-family run stays honest per role. Compaction
   * summarizer calls are attributed to the role whose provider ran them, so the
   * two halves sum to {@link usage} for tracked providers (a provider without
   * usage tracking contributes nothing to either half). Each measured half also
   * carries the additive model identity it was measured against (`model`,
   * `family`) when it is known — a mock/untracked provider or a blank model
   * omits it rather than guessing, so a surface can price the half honestly.
   */
  usageByRole?: { senior: RoleUsage; junior: RoleUsage };
  /**
   * Per-provider-call prompt/tool-belt audit trail, in call order: assembled
   * section names, the belt offered, and both prompt lengths. Summarizer
   * (compaction) calls are not role prompt calls and stay out of the trail.
   */
  promptAudits: PromptAuditEntry[];
  /**
   * The run's latest plan/todo snapshot, when the model wrote one through the
   * built-in `todo_write` tool (whole-list replacement, last write wins).
   * Display state only: it never touches the workspace, the context or the
   * session JSONL; consumers that do not render a plan can ignore it.
   */
  todos?: TodoItem[];
  /**
   * The auto-mode routing decision, present only when the run was submitted
   * with `mode: "auto"` and the routing node decided (a run cancelled before
   * routing carries none). Explicit consult/work runs never route.
   */
  autoRoute?: AutoRouteInfo;
  /**
   * Additive: present only when the run's LAST review was degraded and the run
   * returned without a clean acceptance (for example, an operator cancelled
   * the revision cycle). A degraded review is forced to `revise`; exhaustion of
   * the revision budget fails the run before a decision. The existing
   * `unstructured model reply for review` warning still records the degradation.
   */
  reviewDegraded?: boolean;
  /**
   * Latest executable work-acceptance report. Present when the gate is active
   * on a work run, including cancelled runs; absent on legacy runs.
   */
  acceptance?: AcceptanceReport;
}

interface ProviderCallTarget {
  provider: Provider;
  overrides?: BudgetCallConfig;
  helper?: boolean;
}

interface CooperationState {
  task: string;
  mode: string;
  maxRounds: number;
  ctx: SharedContext;
  runEvents: Message[];
  rounds: number;
  lastVerdict: string;
  decision: Record<string, unknown>;
  errors: string[];
  verifyEvidence: string[];
  verifySummary: string;
  /** Tool evidence recorded by the harness, never copied from model artifacts. */
  juniorEvidence: string[];
  /** The `--compact` one-shot, consumed by the next maybeCompact. */
  compactNow: boolean;
  /** Per-provider-call prompt/tool-belt audit trail, in call order. */
  promptAudits: PromptAuditEntry[];
  /**
   * Tokens consumed this run, split by acting role and accumulated from the
   * per-call provider deltas (see {@link PromptAuditEntry.usage}).
   */
  usageByRole: { senior: RoleUsage; junior: RoleUsage };
  /** Helper-provider deltas, folded into whole-run usage exactly once. */
  helperUsage: UsageTotals;
  /** A background helper's fail-closed budget error, surfaced at a run boundary. */
  backgroundFailure?: unknown;
  /** Shared pre-dispatch admission ledger for this run, or null when unbounded. */
  budget: RunBudgetLedger | null;
  /**
   * Denied `(action, target)` approval pairs and their denial counts. When a
   * pair reaches `APPROVAL_DENY_LIMIT` operator denials, further identical
   * requests are auto-denied without waking the broker (a stubborn model
   * cannot park the run in `waiting` forever).
   */
  approvalDenials: Map<string, number>;
  /**
   * Skill names whose bodies were delivered this run. Doubles as the
   * injection counter (`MAX_SKILL_INJECTIONS` cap) and the no-repeat guard —
   * a skill is delivered at most once per run.
   */
  injectedSkills: Set<string>;
  /**
   * The latest plan/todo snapshot written through the built-in `todo_write`
   * tool (whole-list replacement, last write wins). UI state only: never read
   * by the cooperation flow, never persisted in protocol envelopes.
   */
  todos: TodoItem[];
  /** The auto-mode routing decision once `senior_route` has decided. */
  autoRoute?: AutoRouteInfo;
  /**
   * The run's LAST review fell back to sanitize + defaults instead of a usable
   * verdict. Reset at the start of every review call, so a later clean review
   * (a revise cycle that then accepts) clears it — the result reports the
   * final review, not any earlier degradation.
   */
  reviewDegraded: boolean;
  /** Acceptance criteria/delegation captured before the first work deliverable. */
  acceptanceCriteria: string[];
  acceptanceDelegation: Record<string, unknown>;
  /** Actual work deliverable revisions produced in this run. */
  deliverableRevision: number;
  /** Revisions already sent to the acceptance gate (exactly-once guard). */
  acceptanceVerifiedRevisions: Set<number>;
  /** Latest normalized report and the deliverable revision it describes. */
  acceptanceReport?: AcceptanceReport;
  acceptanceRevision?: number;
}

type NodeName =
  | "senior_route"
  | "senior_open"
  | "junior_answer"
  | "acceptance_verify"
  | "senior_verify"
  | "senior_review"
  | "junior_revise"
  | "senior_decide"
  | "senior_solo";

type NodeResult = NodeName | "END";

function mergeChatOptions(
  base: ToolChatOptions | undefined,
  extra: ChatOptions | undefined,
): ToolChatOptions | undefined;
function mergeChatOptions(
  base: ChatOptions | undefined,
  extra: ChatOptions | undefined,
): ChatOptions | undefined;
function mergeChatOptions(
  base: ChatOptions | undefined,
  extra: ChatOptions | undefined,
): ChatOptions | undefined {
  if (base === undefined && extra === undefined) return undefined;
  const merged = { ...base, ...extra };
  return Object.keys(merged).length === 0 ? undefined : merged;
}

function usageOf(provider: Provider, strict = false): UsageTotals {
  const tracked = provider as Provider & {
    usageSnapshot?: () => UsageTotals;
    usageSnapshotStrict?: () => UsageTotals;
  };
  if (typeof tracked.usageSnapshot !== "function") {
    if (strict) throw new RunBudgetUsageError("run budget requires a readable usage snapshot");
    return emptyUsage();
  }
  let snapshot: UsageTotals;
  try {
    snapshot =
      strict && typeof tracked.usageSnapshotStrict === "function"
        ? tracked.usageSnapshotStrict()
        : tracked.usageSnapshot();
  } catch (error) {
    if (!strict) throw error;
    if (error instanceof RunBudgetUsageError) throw error;
    throw new RunBudgetUsageError(
      `run budget usage snapshot unavailable: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (strict) assertValidUsage(snapshot, "provider usage snapshot");
  return snapshot;
}

/** A provider's usage snapshot, fail-soft: a throwing tracker reads as zeros. */
function safeUsageOf(provider: Provider): UsageTotals {
  try {
    return usageOf(provider);
  } catch {
    return emptyUsage();
  }
}

function usageInt(value: unknown): number {
  const num = Number(value ?? 0) || 0;
  return Number.isFinite(num) ? Math.trunc(num) : 0;
}

function usageDifference(before: number, after: number, key: string, strict: boolean): number {
  const difference = after - before;
  if (strict && difference < 0) {
    throw new RunBudgetUsageError(`invalid run budget usage delta: ${key} decreased`);
  }
  return Math.max(0, difference);
}

/**
 * Per-counter difference `after - before`, clamped at zero. The role
 * providers report CUMULATIVE counters, so one request's own tokens are the
 * delta across the call. `prompt_tokens` is copied only when either side has
 * it, keeping the OpenAI-compatible omission intact. A budgeted run validates
 * both snapshots and rejects a decreasing counter instead of hiding it as a
 * zero delta.
 */
function usageDelta(before: UsageTotals, after: UsageTotals, strict = false): UsageTotals {
  if (strict) {
    assertValidUsage(before, "usage snapshot before call");
    assertValidUsage(after, "usage snapshot after call");
  }
  const delta = emptyUsage();
  for (const key of USAGE_KEYS) {
    const beforeValue = strict ? before[key]! : usageInt(before[key]);
    const afterValue = strict ? after[key]! : usageInt(after[key]);
    delta[key] = usageDifference(beforeValue, afterValue, key, strict);
  }
  if (after.prompt_tokens !== undefined || before.prompt_tokens !== undefined) {
    delta.prompt_tokens = usageDifference(
      strict ? (before.prompt_tokens ?? 0) : usageInt(before.prompt_tokens),
      strict ? (after.prompt_tokens ?? 0) : usageInt(after.prompt_tokens),
      "prompt_tokens",
      strict,
    );
  }
  return delta;
}

/** Accumulate one call's delta into a role aggregate (in place). */
function addUsage(target: UsageTotals, delta: UsageTotals): void {
  for (const key of USAGE_KEYS) {
    target[key] = usageInt(target[key]) + usageInt(delta[key]);
  }
  if (delta.prompt_tokens !== undefined) {
    target.prompt_tokens = usageInt(target.prompt_tokens) + usageInt(delta.prompt_tokens);
  }
}

/** True when an aggregate recorded at least one provider call. */
function hasCalls(usage: UsageTotals): boolean {
  return usageInt(usage.model_calls) > 0;
}

/**
 * Additive metadata on the error thrown by {@link TwoBrothersHarness.run} when
 * a non-abort failure ends the run after some provider calls already
 * succeeded. The properties carry the merged usage snapshot and fail-soft
 * warnings taken at the failure boundary, so a `RunManager`/CLI can keep the
 * real spend/cache evidence and operator warnings on a failed run.
 *
 * They are attached as NON-ENUMERABLE own properties: the error's identity,
 * `message`, `String(error)` and JSON serialization stay unchanged, and
 * consumers that do not know the fields ignore them. The abort/cancel path
 * still returns a `HarnessResult` with usage and never becomes a thrown error.
 */
export interface HarnessRunFailure extends Error {
  /** Merged provider usage recorded before the run failed. */
  readonly usage: UsageTotals;
  /** Fail-soft warnings recorded before the run failed. */
  readonly warnings?: string[];
}

/**
 * Attach the run's merged usage to a non-abort failure, fail-soft. Errors are
 * normally mutable objects; a frozen/non-extensible one keeps its identity and
 * message (the attachment is additive and never replaces the real failure).
 */
export function attachRunFailureUsage(error: unknown, usage: UsageTotals): void {
  if (error === null || typeof error !== "object") return;
  try {
    Object.defineProperty(error, "usage", {
      value: { ...usage },
      configurable: true,
      enumerable: false,
      writable: true,
    });
  } catch {
    // preserving the original error beats duplicating it for metadata
  }
}

/**
 * Read the usage attached by {@link attachRunFailureUsage}, if present and
 * shaped like usage. Returns a normalized copy (every counter present, missing
 * ones zero) or undefined when the error carries no usable usage — a plain
 * failure before any provider call is never turned into invented numbers.
 */
export function runFailureUsage(error: unknown): UsageTotals | undefined {
  if (error === null || typeof error !== "object") return undefined;
  try {
    const usage = (error as { usage?: unknown }).usage;
    if (usage === null || typeof usage !== "object" || Array.isArray(usage)) return undefined;
    return mergeUsage(usage as Partial<UsageTotals>);
  } catch {
    // a hostile/throwing getter must never replace the real failure
    return undefined;
  }
}

/** Attach fail-soft warnings to a non-abort failure, fail-soft. */
export function attachRunFailureWarnings(error: unknown, warnings: string[]): void {
  if (error === null || typeof error !== "object") return;
  try {
    Object.defineProperty(error, "warnings", {
      value: warnings.filter((warning): warning is string => typeof warning === "string"),
      configurable: true,
      enumerable: false,
      writable: true,
    });
  } catch {
    // preserving the original error beats duplicating it for metadata
  }
}

/**
 * Read the warnings attached by {@link attachRunFailureWarnings}, if present.
 * Returns a string array or undefined when the error carries no usable warnings.
 */
export function runFailureWarnings(error: unknown): string[] | undefined {
  if (error === null || typeof error !== "object") return undefined;
  try {
    const warnings = (error as { warnings?: unknown }).warnings;
    if (!Array.isArray(warnings)) return undefined;
    return warnings.filter((warning): warning is string => typeof warning === "string");
  } catch {
    // a hostile/throwing getter must never replace the real failure
    return undefined;
  }
}

/**
 * Map a runtime `tool_completed` status onto the stream's three-way status.
 * Tools may report arbitrary strings through `compactToolResult`; only the
 * `blocked` (plugin deny) and `ok` cases are carried verbatim, everything
 * else is an error for a stream consumer.
 */
function streamToolStatus(status: string): StreamToolStatus {
  if (status === "ok") return "ok";
  if (status === "blocked") return "blocked";
  return "error";
}

/**
 * How many operator denials of one `(action, target)` pair are allowed before
 * identical repeat requests are auto-denied. Two denials means the third
 * identical request never wakes the broker (the operator already said no
 * twice; a model that keeps asking must not park the run in `waiting`).
 *
 * The canonical value lives in `src/runevents.ts` (the broker enforces it for
 * every approval path); re-exported here as the harness API. Two layers share
 * it and never double-count one request:
 * - `invokeTool` below caps the built-in workspace tools *before* the
 *   workspace `PermissionManager` reaches its broker, keeping the model-facing
 *   `status: "denied"` / `auto_denied: true` result shape;
 * - `RunApprovalBroker` caps every other consumer of the same broker
 *   (plugin/MCP-contributed approval paths and custom `PermissionManager`s)
 *   and emits the additive `approval_auto_denied` runtime event.
 * A workspace tool that trips the harness cap is auto-denied before the
 * broker sees the request, so the broker counter only ever records real
 * operator answers.
 */
export { APPROVAL_DENY_LIMIT };

/**
 * Workspace mutation tools that park on an operator approval, mapped to the
 * permission action `Workspace.authorize` requests and the short tool name
 * its result record carries. Only these are cap-tracked: the workspace is the
 * one path with a PermissionManager broker.
 */
const APPROVAL_TOOL_SPECS: Record<string, { action: string; record: string }> = {
  workspace_write_file: { action: "write", record: "write_file" },
  workspace_edit_file: { action: "edit", record: "edit_file" },
  workspace_delete_file: { action: "delete", record: "delete_file" },
  workspace_run_shell: { action: "shell", record: "run_shell" },
};

const EXTERNAL_APPROVAL_ARG_KEYS = 16;
const EXTERNAL_APPROVAL_ARG_KEY_CHARS = 64;
const EXTERNAL_APPROVAL_ARG_VALUE_CHARS = 200;
const EXTERNAL_APPROVAL_ARGS_MAX_CHARS = 2048;
const EXTERNAL_APPROVAL_ARGS_RESERVE_CHARS = 128;
const EXTERNAL_APPROVAL_TOOL_CHARS = 128;

/** A bounded, operator-readable view of post-hook arguments for an approval. */
function boundedExternalApprovalArgs(args: Record<string, unknown>): Record<string, string> {
  const entries = Object.entries(args);
  const out: Record<string, string> = {};
  let shown = 0;
  for (const [rawKey, rawValue] of entries) {
    if (shown >= EXTERNAL_APPROVAL_ARG_KEYS) break;
    const key = clipText(rawKey, EXTERNAL_APPROVAL_ARG_KEY_CHARS) || "(empty)";
    let value: string;
    try {
      value = clipText(rawValue, EXTERNAL_APPROVAL_ARG_VALUE_CHARS);
    } catch {
      value = "[unprintable]";
    }
    const candidate = { ...out, [key]: value };
    if (
      JSON.stringify(candidate).length >
      EXTERNAL_APPROVAL_ARGS_MAX_CHARS - EXTERNAL_APPROVAL_ARGS_RESERVE_CHARS
    ) {
      break;
    }
    Object.assign(out, candidate);
    shown += 1;
  }
  const omitted = entries.length - shown;
  if (omitted > 0) out._truncated = `${omitted} more argument(s) omitted`;
  return out;
}

export interface ApprovalPair {
  /** Comparison key: `action\0normalized-target` (case-folded on Windows). */
  key: string;
  action: string;
  /** Short tool name the workspace result record uses (`write_file`, …). */
  record: string;
  /** Model-facing target (workspace-relative path, or "" for shell). */
  target: string;
  /** The shell command for `shell`, else "". */
  command: string;
}

/**
 * The cap-tracked pair for one tool call, or null for tools without approvals.
 * Mirrors `approvalPairKey`/`approvalMatchTarget` in `runevents.ts` (the
 * broker-level cap) so the same request shape is counted consistently: the
 * comparison target is normalized the same way (a shell request compares its
 * command) and the key is case-folded on Windows.
 */
export function approvalPair(
  toolName: string,
  args: Record<string, unknown>,
): ApprovalPair | null {
  const spec = APPROVAL_TOOL_SPECS[toolName];
  if (spec === undefined) return null;
  const command = spec.action === "shell" ? String(args.command ?? "").trim() : "";
  const target = spec.action === "shell" ? "" : normalizeApprovalTarget(String(args.path ?? ""));
  const keyTarget = spec.action === "shell" ? command : target;
  const key = `${spec.action}\u0000${process.platform === "win32" ? keyTarget.toLowerCase() : keyTarget}`;
  return { key, action: spec.action, record: spec.record, target, command };
}

/**
 * The wire family one endpoint build uses: a preset-carried `kind` is
 * intrinsic to the preset's URL (it wins), otherwise the role/run-level
 * chain applies. `resolveProviderKind` validates and throws a clear error on
 * unknown kinds before any endpoint is contacted — shared by
 * `providerFromEndpoint` and the per-call override synthesis so the family is
 * computed in exactly one place.
 */
function resolveEndpointKind(
  cfg: Config,
  role: "senior" | "junior",
  endpoint: RoleEndpoint | undefined,
): ProviderKind {
  return endpoint?.kind
    ? resolveProviderKind({ kind: endpoint.kind, seniorKind: "", juniorKind: "" }, role)
    : resolveProviderKind(cfg, role);
}

/**
 * Build one role's provider from its resolved endpoint (Stage 18 per-role
 * endpoints): `mock` endpoints get a MockProvider, `openai` endpoints an
 * HTTP provider over the endpoint's own baseUrl/apiKey/model — the adapter
 * (openai-compatible/anthropic/google) comes from the endpoint's preset
 * `kind` when the connection resolved through a named preset, else from the
 * run-level config kinds (CLI/env). Empty endpoint fields inherit the shared
 * credential pair atomically; a URL-only endpoint may inherit its key only on
 * the same origin. Returns null when no endpoint is given (the caller then
 * uses the shared-config path).
 */
function providerFromEndpoint(
  cfg: Config,
  role: "senior" | "junior",
  endpoint: RoleEndpoint | undefined,
  onWarning?: (line: string) => void,
): Provider | null {
  if (endpoint === undefined) return null;
  const provider = endpoint.provider || cfg.provider;
  if (provider === "mock") return new MockProvider();
  if (provider === "openai") {
    const kind = resolveEndpointKind(cfg, role, endpoint);
    const pair = resolveCredentialPair(endpoint, cfg, `${role} endpoint`, endpoint.apiKeyCleared === true);
    const config = {
      provider,
      baseUrl: pair.baseUrl,
      apiKey: pair.apiKey,
      seniorModel: cfg.seniorModel,
      juniorModel: cfg.juniorModel,
      temperature: cfg.temperature,
      timeout: cfg.timeout,
      retries: cfg.retries,
      contextWindow: cfg.contextWindow,
      maxTokens: maxTokensForRole(cfg, role),
      thinkingBudgetTokens: thinkingBudgetForRole(cfg, role),
      model: endpoint.model || (role === "senior" ? cfg.seniorModel : cfg.juniorModel),
      sessionId: cfg.sessionId,
      sessionFile: cfg.sessionFile,
      effort: endpoint.effort,
      ...(onWarning ? { onWarning } : {}),
    };
    if (kind === "anthropic") return new AnthropicProvider(config);
    if (kind === "google") return new GoogleProvider(config);
    return new OpenAICompatibleProvider(config);
  }
  throw new Error(`unknown provider: ${provider}`);
}

/**
 * Per-provider-call reasoning capture (streaming-only). `options` is exactly
 * the pre-capture `ChatOptions` when token streaming is off (undefined), so the
 * wire call is byte-identical; `finish()` then never emits. With streaming on,
 * `options` wraps the live thinking sink with a buffer and `finish()` emits the
 * call's ONE bounded, sanitized `reasoning` runtime event when any thinking
 * text arrived. `finish()` is called in the call site's `finally`, so a failed
 * or cancelled call still records the partial reasoning it streamed.
 */
interface ReasoningCapture {
  options: ChatOptions | undefined;
  finish(): void;
}

/**
 * One live child's control state (the mutable half; `SubagentControlHandle` is
 * the read-only view the server registers). The child's own controller is
 * composed with the parent run signal: an interrupt aborts this child only,
 * while a parent stop still unwinds every child. `parentSignal` alone decides
 * whether the parent run unwinds.
 */
interface ChildControl {
  id: string;
  runId: string | null;
  label: string;
  background: boolean;
  startedAt: number;
  /** The child's role/model, kept for `list_agents`/`subagent_report` rows. */
  role: SubagentRole;
  model: string;
  controller: AbortController;
  /** Who ended this child early; null until an interrupt/run-end reap arrives. */
  cancelledBy: "operator" | "senior" | "parent_run" | null;
  /** Live status for the handle; set to its terminal value before release. */
  status: SubagentStatus;
  /** Follow-ups accepted but not yet delivered (bounded, drained between steps). */
  followups: SubagentFollowUp[];
  /** Delivered / dropped follow-up counts for the durable `end` row. */
  delivered: number;
  dropped: number;
  /** Latest child-conversation size estimate (chars) for the send-time guard. */
  contextChars: number;
  /** Terminal outcome, kept for the rest of the run (`subagent_report`). */
  outcome: SubagentOutcome | null;
  /** True once `subagent_report` returned this child's terminal payload. */
  reported: boolean;
  /** True once this child's single `subagent_completed` event was emitted. */
  terminalEmitted: boolean;
  /** Latest bounded activity line for `list_agents` (never the task text). */
  lastActivity: string | null;
  /** The background settle promise; null for a synchronous child. */
  settled: Promise<void> | null;
}

/** What one settled child leaves behind for the rest of the run. */
interface SubagentOutcome {
  status: Exclude<SubagentStatus, "running">;
  report: string;
  error?: string;
  usage: UsageTotals;
  durationMs: number;
  toolCalls: number;
  followups?: { delivered: number; dropped: number };
  preflight?: SubagentPreflightMetadata;
}

export class TwoBrothersHarness {
  readonly cfg: Config;
  readonly providers: Record<"senior" | "junior", Provider>;
  readonly options: HarnessOptions;
  private readonly prompts = loadPrompts();
  lastErrors: string[] = [];
  /** Set once a compaction attempt failed this run: never hammer a failing summarizer. */
  private compactionFailed = false;
  private compactionWarnings: string[] = [];
  /** Fail-soft tool-output spill warnings (folded into `result.warnings`). */
  private spillWarnings: string[] = [];
  /** Fail-soft subagent store/runtime warnings (folded into `result.warnings`). */
  private subagentWarnings: string[] = [];
  /** Children started this run (the per-run delegation budget). */
  private subagentRuns = 0;
  /** Children currently executing (a guard for a future parallel path). */
  private subagentActive = 0;
  /**
   * Every child this run spawned, keyed by id, kept for the rest of the run so
   * the model-facing `list_agents`/`subagent_report` tools can still reach a
   * settled child (a report is final, not unlisted). Cleared at run start.
   */
  private childRecords = new Map<string, ChildControl>();
  /** Helper-control calls served this run (`SUBAGENT_CONTROL_CALL_MAX_PER_RUN`). */
  private controlCalls = 0;
  /** Spill storage, or null when `options.spill` is unset (current clipping). */
  private readonly spillStore: SpillStore | null;
  /** Fail-soft operator-steering warnings (folded into `result.warnings`). */
  private steeringWarnings: string[] = [];
  /** Fail-soft auto-routing degradation/downgrade warnings (folded into `result.warnings`). */
  private routeWarnings: string[] = [];
  /** Fail-soft run-configuration warnings (folded into `result.warnings`). */
  private configWarnings: string[] = [];
  /**
   * Per-call seam for the review node: true when the MOST RECENT
   * {@link structuredReply} fell back to the tolerant pipeline (strict parse and
   * the one repair re-ask both failed) instead of producing a usable payload.
   * `seniorReview` resets it before its own call and reads it right after, so a
   * degraded review is detected without widening every caller's signature.
   */
  private lastReplyDegraded = false;
  /** Set once a steering callback failed this run: never call it again. */
  private steeringFailed = false;
  /** Steer envelopes appended this run (capped by MAX_STEERING_ENVELOPES_PER_RUN). */
  private steeringCount = 0;
  /** Rendered root-level workspace instructions ("" when none or disabled). */
  private readonly instructionBlock: string;
  /** Labels/included lengths for the prompt audit (never instruction bodies). */
  private readonly instructionAudit: Array<{ label: string; chars: number }>;
  /** Fail-soft workspace-instruction warnings (folded into `result.warnings`). */
  private readonly instructionWarnings: string[] = [];

  constructor(cfg: Config, options: HarnessOptions = {}) {
    this.cfg = cfg;
    this.options = options;
    this.spillStore = options.spill === undefined ? null : new SpillStore(options.spill.root);
    let instructionBlock = "";
    let instructionAudit: Array<{ label: string; chars: number }> = [];
    try {
      const loaded = this.readWorkspaceInstructions();
      instructionBlock = loaded.text;
      instructionAudit = loaded.summary;
    } catch (error) {
      this.instructionWarnings.push(
        `workspace instructions failed: ${error instanceof Error ? error.message : String(error)}; continuing without them`,
      );
    }
    this.instructionBlock = instructionBlock;
    this.instructionAudit = instructionAudit;
    const warn = options.onProviderWarning;
    this.providers = {
      senior:
        options.senior ??
        providerFromEndpoint(cfg, "senior", options.endpoints?.senior, warn) ??
        buildProvider(warn ? { ...cfg, onWarning: warn } : cfg, "senior"),
      junior:
        options.junior ??
        providerFromEndpoint(cfg, "junior", options.endpoints?.junior, warn) ??
        buildProvider(warn ? { ...cfg, onWarning: warn } : cfg, "junior"),
    };
  }

  /**
   * Load the root-level workspace instructions once (constructor time).
   * Default-off when there is no workspace or `projectInstructions: false`;
   * every failure is fail-soft and only adds a warning. Returns the rendered
   * block plus the names-and-lengths audit projection.
   */
  private readWorkspaceInstructions(): {
    text: string;
    summary: Array<{ label: string; chars: number }>;
  } {
    const root = this.options.workspace?.root;
    if (root === undefined || this.options.projectInstructions === false) {
      return { text: "", summary: [] };
    }
    const setting = this.options.projectInstructions ?? {};
    const files: WorkspaceInstructionFile[] = loadWorkspaceInstructions(root, {
      ...(setting.files !== undefined ? { files: setting.files } : {}),
      ...(setting.maxChars !== undefined ? { maxChars: setting.maxChars } : {}),
      ...(setting.maxTotalChars !== undefined ? { maxTotalChars: setting.maxTotalChars } : {}),
      onWarning: (message) => {
        this.instructionWarnings.push(message);
      },
    });
    return {
      text: renderWorkspaceInstructions(files),
      summary: files.map((file) => ({ label: file.label, chars: file.chars })),
    };
  }

  /**
   * The assembled system prompt for one role: the base prompt text plus the
   * role's tool sections. `tools` is the belt the call actually offers (empty
   * for a plain text-only call), so the `## Available tools` section always
   * matches what the request carries. `kind` is accepted for compatibility but
   * deliberately does NOT change this text; the kind's few-shot block rides on
   * the transcript user turn so the cached system prefix stays stable.
   */
  systemPrompt(role: string, tools: Tool[] = [], kind?: string): string {
    return this.assemblePrompt(role, tools, kind).text;
  }

  private assemblePrompt(role: string, tools: Tool[], kind?: string): AssembledPrompt {
    const base =
      role === "senior"
        ? this.cfg.seniorSystem || this.prompts.senior
        : this.cfg.juniorSystem || this.prompts.junior;
    return assembleSystemPrompt(base, tools, kind, {
      ...(this.options.skills !== undefined ? { skills: this.options.skills } : {}),
      role: role === "senior" ? "senior" : "junior",
      ...(this.instructionBlock !== "" ? { instructions: this.instructionBlock } : {}),
    });
  }

  // -- cancellation / events -------------------------------------------------

  private checkCancel(): void {
    if (this.options.signal?.aborted) {
      throw new ProviderAbortError();
    }
  }

  /**
   * Publish one typed runtime event to the embedder's `onEvent` hook. Fail-soft
   * like {@link emitStream}: a throwing consumer is swallowed, so an
   * observability seam (a broken pipe, an SSE writer, a serialization error)
   * never changes the run's outcome. Call order and the event payload are
   * unchanged.
   */
  private emitRuntime(event: RuntimeEvent): void {
    const sink = this.options.onEvent;
    if (sink === undefined) return;
    try {
      sink(event);
    } catch {
      // a broken runtime-event consumer never breaks a run
    }
  }

  /**
   * Publish one event on the in-process run stream (`run --stream`). Fail-soft
   * by contract: a throwing sink is swallowed, so a broken consumer never
   * changes the run's outcome. Independent of `emitRuntime`/`onEnvelope` and
   * of the server's SSE store.
   */
  private emitStream(event: StreamEvent): void {
    const sink = this.options.onStreamEvent;
    if (sink === undefined) return;
    try {
      sink(event);
    } catch {
      // a broken stream consumer never breaks a run
    }
  }

  /**
   * The per-call streaming options, defined only when token streaming is
   * requested AND a stream consumer exists. This is the single provider-call
   * seam: every plain (`chat`) and tool-loop (`chatWithTools`) role call —
   * including overflow retries and the repair re-ask — asks this for its
   * `ChatOptions`, so text AND thinking token events are uniformly additive
   * and a run without `streamTokens` passes `undefined` (the pre-streaming
   * call, unchanged). Both sinks are always provided together; which deltas
   * actually arrive is the provider/wire's business.
   */
  private streamOptions(role: "senior" | "junior"): ChatOptions | undefined {
    if (this.options.streamTokens !== true || this.options.onStreamEvent === undefined) {
      return undefined;
    }
    const token = (kind: "text" | "thinking", delta: string): void =>
      this.emitStream({ type: "token", role, kind, delta, at: nowIso() });
    return {
      onDelta: (delta: string) => token("text", delta),
      onThinkingDelta: (delta: string) => token("thinking", delta),
    };
  }

  /**
   * Wrap one provider call's thinking sink with a bounded capture (see
   * {@link ReasoningCapture}). The capture is active only on the same
   * streaming path as `streamOptions()`: a run without token streaming gets
   * `options: undefined`, so the call is byte-identical and no reasoning is
   * requested (the provider contract returns none there). `finish()` emits at
   * most ONE additive `reasoning` runtime event per call — sanitized with the
   * shared output sanitizer, bounded head+tail at
   * `REASONING_EVENT_MAX_CHARS`, and never a throw (persistence is not allowed
   * to break a run).
   */
  private reasoningCapture(role: "senior" | "junior", kind: string): ReasoningCapture {
    const options = this.streamOptions(role);
    if (options === undefined) return { options: undefined, finish: () => undefined };
    const chunks: string[] = [];
    const liveThinking = options.onThinkingDelta;
    return {
      options: {
        ...options,
        onThinkingDelta: (delta: string) => {
          chunks.push(delta);
          liveThinking?.(delta);
        },
      },
      finish: () => {
        try {
          if (chunks.length === 0) return;
          const text = sanitizeOutput(chunks.join(""));
          if (text.trim() === "") return;
          const bounded = boundOutput(text, REASONING_EVENT_MAX_CHARS);
          this.emitRuntime({
            type: "reasoning",
            role,
            kind,
            text: bounded.text,
            truncated: bounded.truncated,
          });
        } catch {
          // reasoning persistence is additive: a broken consumer never breaks a run
        }
      },
    };
  }

  /** The terminal `result` record's payload: a JSON-safe HarnessResult projection. */
  private streamSummary(result: HarnessResult, ctx: SharedContext): HarnessResultSummary {
    return {
      decision: result.decision,
      usage: result.usage,
      warnings: result.warnings.length,
      sessionFile: ctx.store !== null ? ctx.store.path : null,
      ...(result.autoRoute !== undefined ? { autoRoute: { ...result.autoRoute } } : {}),
      // Additive: present only when the run's final review was degraded, so a
      // clean run's `result` record keeps its pre-feature key set.
      ...(result.reviewDegraded === true ? { reviewDegraded: true } : {}),
      ...(result.acceptance !== undefined
        ? { acceptance: cloneAcceptanceReport(result.acceptance) }
        : {}),
    };
  }

  // -- usage -----------------------------------------------------------------

  private createRunBudget(): RunBudgetLedger | null {
    const budget = this.options.budget;
    if (budget === undefined) return null;
    if (budget.maxTokens === undefined && budget.maxCostNanoUsd === undefined) return null;
    for (const [name, value] of [
      ["maxTokens", budget.maxTokens],
      ["maxCostNanoUsd", budget.maxCostNanoUsd],
    ] as const) {
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
        throw new Error(`run budget ${name} must be a non-negative safe integer`);
      }
    }
    const roles = {} as Record<"senior" | "junior", {
      family: "openai-compatible" | "anthropic" | "google";
      maxOutputTokens: number;
      price?: ModelPrice;
    }>;
    for (const role of ["senior", "junior"] as const) {
      const provider = this.providers[role] as Provider & {
        usageSnapshot?: () => UsageTotals;
        maxTokens?: number;
        maxOutputTokens?: number;
      };
      if (typeof provider.usageSnapshot !== "function") {
        throw new Error(`run budget requires usage tracking for the ${role} provider`);
      }
      const maxOutputTokens =
        provider.maxOutputTokens ?? provider.maxTokens ?? maxTokensForRole(this.cfg, role);
      if (maxOutputTokens === undefined || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0) {
        throw new Error(`run budget requires a positive maxTokens cap for the ${role} role`);
      }
      const model = (
        this.options.endpoints?.[role]?.model ||
        (role === "senior" ? this.cfg.seniorModel : this.cfg.juniorModel) ||
        ""
      ).trim();
      const explicitPrice = budget.prices?.[role];
      const price = explicitPrice ?? priceForModel(model);
      if (budget.maxCostNanoUsd !== undefined && price === undefined) {
        throw new Error(`run cost budget requires a price for the ${role} model${model === "" ? "" : ` "${model}"`}`);
      }
      if (explicitPrice !== undefined) {
        if (explicitPrice === null || typeof explicitPrice !== "object" || Array.isArray(explicitPrice)) {
          throw new Error(`run budget price for ${role} must be an object`);
        }
        for (const key of ["inputPer1M", "outputPer1M"] as const) {
          const value = explicitPrice[key];
          if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
            throw new Error(`run budget price ${key} for ${role} must be finite and non-negative`);
          }
        }
      }
      if (price !== undefined) {
        for (const key of ["inputPer1M", "outputPer1M", "cachedInputPer1M", "cacheWritePer1M"] as const) {
          const value = price[key];
          if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
            throw new Error(`run budget price ${key} for ${role} must be finite and non-negative`);
          }
        }
      }
      roles[role] = {
        family: roleProviderKind(this.cfg, this.options.endpoints?.[role], role) ?? "openai-compatible",
        maxOutputTokens,
        ...(price !== undefined ? { price } : {}),
      };
    }
    return new RunBudgetLedger(budget, roles);
  }

  /** Merged token usage of both roles' providers (zeros when untracked). */
  usageSnapshot(): UsageTotals {
    return mergeUsage(usageOf(this.providers.senior), usageOf(this.providers.junior));
  }

  /** Run-boundary usage, including helper-provider calls not owned by either role. */
  private runUsageSnapshot(
    budget: RunBudgetLedger | null,
    helperUsage: UsageTotals = emptyUsage(),
  ): UsageTotals {
    if (budget !== null) assertValidUsage(helperUsage, "helper run usage");
    const senior = budget === null ? safeUsageOf(this.providers.senior) : usageOf(this.providers.senior, true);
    const junior = budget === null ? safeUsageOf(this.providers.junior) : usageOf(this.providers.junior, true);
    const merged = mergeUsage(mergeUsage(senior, junior), helperUsage);
    if (budget !== null) assertValidUsage(merged, "merged run usage");
    return merged;
  }

  /**
   * The additive `usageByRole` result field. Omitted entirely when no provider
   * call was measured (a custom provider without usage tracking), so a
   * zero-usage run's result shape stays byte-identical to before the field
   * existed. Each MEASURED half also carries the model identity it was
   * measured against (see {@link roleIdentity}); a mock/untracked provider or
   * a blank model identity is omitted rather than guessed.
   */
  private usageByRoleField(state: CooperationState): {
    usageByRole?: { senior: RoleUsage; junior: RoleUsage };
  } {
    const { senior, junior } = state.usageByRole;
    if (!hasCalls(senior) && !hasCalls(junior)) return {};
    const identity = {
      senior: hasCalls(senior) ? this.roleIdentity("senior") : {},
      junior: hasCalls(junior) ? this.roleIdentity("junior") : {},
    };
    return {
      usageByRole: {
        senior: { ...senior, ...identity.senior },
        junior: { ...junior, ...identity.junior },
      },
    };
  }

  /**
   * The model identity one role's split counters were measured against
   * (additive wire identity, `feat/role-cost-surfaces`): the role's effective
   * model id (per-role endpoint first, then the run config) plus the wire
   * family `roleProviderKind` resolves.
   *
   * Deliberately absent rather than guessed: a `mock` provider — configured
   * as `mock` or supplied as a `MockProvider` instance — has no purchasable
   * model, and a blank endpoint/config model is unknown. An embedder-supplied
   * provider override otherwise keeps the config/endpoint model (the override
   * picks the transport, not the identity); the family comes from
   * `roleProviderKind` and is omitted when it resolves `null`. The caller
   * attaches this only to a half that actually measured a call.
   */
  private roleIdentity(role: "senior" | "junior"): Pick<RoleUsage, "model" | "family"> {
    const endpoint = this.options.endpoints?.[role];
    const provider = endpoint?.provider || this.cfg.provider;
    if (provider === "mock" || this.providers[role] instanceof MockProvider) return {};
    const model = (
      endpoint?.model ||
      (role === "senior" ? this.cfg.seniorModel : this.cfg.juniorModel) ||
      ""
    ).trim();
    if (model === "") return {};
    const family = roleProviderKind(this.cfg, endpoint, role);
    return family === null ? { model } : { model, family };
  }

  // -- context helpers ---------------------------------------------------------

  private append(
    state: CooperationState,
    from: string,
    to: string,
    kind: string,
    payload: Record<string, unknown>,
  ): Message {
    const msg = state.ctx.makeAndAppend(from, to, kind, payload);
    this.publishEnvelope(state, msg);
    return msg;
  }

  /**
   * The single envelope publication path: record the envelope in the run's
   * event list, hand it to the Python-parity `onEnvelope` hook and emit it on
   * the in-process run stream. Used by every append site — node replies,
   * repair turns, the initial user task and the compaction summary — so a
   * stream consumer sees exactly the envelopes the result carries.
   */
  private publishEnvelope(state: CooperationState, message: Message): void {
    state.runEvents.push(message);
    this.options.onEnvelope?.(message);
    this.emitStream({ type: "envelope", envelope: message, at: nowIso() });
  }

  /**
   * Drain the operator-steering callback once and append one ordinary
   * `message` envelope per drained text (user → senior, payload `{text}` with
   * {@link STEERING_PREFIX} in front), so the next provider call sees it.
   *
   * Contract: at most one callback invocation per boundary (the callback is a
   * return-and-clear drain, preserving submission order); nothing is appended
   * after the run is cancelled (`signal` aborted); empty/non-string entries are
   * ignored; a throwing callback or a non-array return is fail-soft (one
   * warning, never a run failure) and disables further drains for the run — a
   * permanently broken callback is not hammered at every boundary. Once the
   * run-lifetime cap is reached the callback is STILL invoked at every
   * boundary: the drain is return-and-clear, so skipping reads would strand
   * HTTP-accepted texts in the queue where they would vanish at run end;
   * drained texts past the cap are accounted by the same `steering_dropped`
   * event + warning as a mid-drain cap hit, and nothing is appended. The
   * appended texts are returned so a tool loop can re-render its opening
   * transcript; the shared context alone does not reach the next request of
   * an already-built tool conversation.
   */
  private drainSteering(state: CooperationState): string[] {
    const steering = this.options.steering;
    if (steering === undefined || this.steeringFailed) return [];
    if (this.options.signal?.aborted) return []; // a stopped run appends nothing
    let drained: unknown;
    try {
      drained = steering();
    } catch (err) {
      this.steeringFailed = true;
      this.steeringWarnings.push(
        `operator steering failed (${err instanceof Error ? err.message : String(err)}); continuing without it`,
      );
      return [];
    }
    if (!Array.isArray(drained)) {
      this.steeringFailed = true;
      this.steeringWarnings.push("operator steering failed (the callback did not return a list); continuing without it");
      return [];
    }
    const appended: string[] = [];
    // Normalize first so a drop count is exact: non-strings and blank texts
    // were never candidates and must not inflate the reported drop count.
    const texts: string[] = [];
    for (const raw of drained) {
      if (typeof raw !== "string") continue;
      const text = raw.trim();
      if (text !== "") texts.push(text);
    }
    for (const text of texts) {
      if (this.steeringCount >= MAX_STEERING_ENVELOPES_PER_RUN) {
        const dropped = texts.length - appended.length;
        this.steeringWarnings.push(
          `operator steering dropped: at most ${MAX_STEERING_ENVELOPES_PER_RUN} steer messages are applied per run`,
        );
        // Additive runtime event: the run's `public()` view aggregates it as
        // `steering_dropped`, so an HTTP client (and the SSE/sidecar consumer)
        // sees the leftover texts were discarded by the cap instead of only a
        // 200 acceptance. A drop is never silent.
        this.emitRuntime({
          type: "steering_dropped",
          dropped,
          applied: this.steeringCount,
          limit: MAX_STEERING_ENVELOPES_PER_RUN,
        });
        break;
      }
      const payload = STEERING_PREFIX + text;
      this.append(state, "user", "senior", "message", { text: payload });
      appended.push(payload);
      this.steeringCount += 1;
      const onSteerApplied = this.options.onSteerApplied;
      if (onSteerApplied) {
        try {
          onSteerApplied(text);
        } catch {
          // An applied hook must never break the run.
        }
      }
    }
    return appended;
  }

  /**
   * Record one provider call in the run's audit trail: section names, the
   * belt offered, and both prompt lengths. Called immediately before every
   * `chat`/`chatWithTools` call (overflow retries included), so the trail has
   * exactly one entry per provider request. Never records prompt bodies.
   * The same entry is emitted as a `prompt_audit` runtime event, so a live
   * consumer sees it before the call's tool/envelope events.
   *
   * Returns the entry so {@link measureCall} can complete it with the tokens
   * the call actually consumed (the counters only exist after the reply).
   */
  private auditPrompt(
    state: CooperationState,
    role: "senior" | "junior",
    kind: string,
    messages: ChatMessage[],
    tools: Tool[],
  ): PromptAuditEntry {
    const system = messages.find((message) => message.role === "system")?.content ?? "";
    const user = messages.find((message) => message.role === "user")?.content ?? "";
    const sections = sectionNames(system);
    const entry: PromptAuditEntry = {
      role,
      kind,
      sections,
      tools: uniqueBelt(tools).map((tool) => tool.name),
      ...(sections.includes(PROMPT_SECTION_INSTRUCTIONS) && this.instructionAudit.length > 0
        ? { instructions: this.instructionAudit.map((item) => ({ ...item })) }
        : {}),
      systemChars: system.length,
      userChars: user.length,
    };
    state.promptAudits.push(entry);
    this.emitRuntime({ type: "prompt_audit", ...entry });
    return entry;
  }

  /**
   * Admit and run ONE logical provider request, then attribute its actual token
   * delta. Used for unbudgeted calls and custom providers without a retry-aware
   * accounting seam. Attribution stays fail-soft; budget settlement does not.
   */
  private async measureCall<T>(
    state: CooperationState,
    role: "senior" | "junior",
    kind: string,
    entry: PromptAuditEntry | undefined,
    call: () => Promise<T>,
    messages?: ChatMessage[],
    tools: Tool[] = [],
    reservations: BudgetReservation[] = [],
    target: ProviderCallTarget = { provider: this.providers[role] },
  ): Promise<T> {
    const before =
      state.budget === null ? safeUsageOf(target.provider) : usageOf(target.provider, true);
    try {
      if (state.budget !== null && messages !== undefined) {
        state.budget.reserve(role, kind, messages, tools, reservations, target.overrides);
      }
      return await call();
    } finally {
      let delta = emptyUsage();
      try {
        const after =
          state.budget === null ? safeUsageOf(target.provider) : usageOf(target.provider, true);
        delta = usageDelta(before, after, state.budget !== null);
      } catch (error) {
        if (state.budget !== null) {
          state.budget.release(reservations);
          throw error;
        }
      }
      this.attributeMeasuredUsage(state, role, kind, entry, delta, target);
      if (state.budget !== null) {
        state.budget.settle(reservations, delta, role, kind, target.overrides);
      }
    }
  }

  /** Fold one measured logical call or retry-attempt sum into run telemetry. */
  private attributeMeasuredUsage(
    state: CooperationState,
    role: "senior" | "junior",
    kind: string,
    entry: PromptAuditEntry | undefined,
    delta: UsageTotals,
    target: ProviderCallTarget,
  ): void {
    try {
      if (!hasCalls(delta)) return;
      if (target.helper === true) {
        // An injected factory may return a role's own provider. Its tracker is
        // already merged by runUsageSnapshot; charging helperUsage too would
        // count the same request twice.
        if (target.provider !== this.providers.senior && target.provider !== this.providers.junior) {
          addUsage(state.helperUsage, delta);
        }
        return;
      }
      addUsage(state.usageByRole[role], delta);
      if (entry !== undefined) entry.usage = delta;
      this.emitRuntime({ type: "call_usage", role, kind, usage: { ...delta } });
    } catch {
      // usage attribution never changes a run's outcome
    }
  }

  /** Build the lifecycle used by providers that admit each HTTP retry separately. */
  private providerAttemptAccounting(
    state: CooperationState,
    role: "senior" | "junior",
    kind: string,
    target: ProviderCallTarget,
    onAttempt: (usage: UsageTotals) => void,
  ): ProviderAttemptAccounting | undefined {
    const budget = state.budget;
    if (budget === null || target.provider.supportsAttemptAccounting !== true) return undefined;
    return {
      reserve: (messages, tools) =>
        budget.reserve(role, kind, messages, tools, undefined, target.overrides),
      settle: (reservation, usage, _error) => {
        try {
          budget.settle(
            [reservation as BudgetReservation],
            usage ?? emptyUsage(),
            role,
            kind,
            target.overrides,
          );
        } finally {
          // Keep actual spend visible even when settlement fails closed after
          // an over-limit response or on malformed strict counters.
          if (usage !== undefined) onAttempt(usage);
        }
      },
    };
  }

  /**
   * Run a provider call with per-attempt accounting when it owns HTTP retries;
   * otherwise retain the logical-call fallback. The attempt sum completes the
   * prompt audit only after every retry has settled.
   */
  private async measureProviderCall<T>(
    state: CooperationState,
    role: "senior" | "junior",
    kind: string,
    entry: PromptAuditEntry | undefined,
    target: ProviderCallTarget,
    call: (options: ChatOptions) => Promise<T>,
    messages: ChatMessage[],
    tools: Tool[] = [],
  ): Promise<T> {
    let attempted = emptyUsage();
    const accounting = this.providerAttemptAccounting(
      state,
      role,
      kind,
      target,
      (usage) => addUsage(attempted, usage),
    );
    if (accounting === undefined) {
      return this.measureCall(
        state,
        role,
        kind,
        entry,
        () => call({}),
        messages,
        tools,
        [],
        target,
      );
    }
    try {
      return await call({ attemptAccounting: accounting, strictUsage: true });
    } finally {
      this.attributeMeasuredUsage(state, role, kind, entry, attempted, target);
    }
  }

  /** Structured ask: tolerant parse → sanitize (the Python text fallback path). */
  private async ask(
    state: CooperationState,
    role: "senior" | "junior",
    responseKind: string,
    directive = "",
  ): Promise<Record<string, unknown>> {
    const build = (): ChatMessage[] => {
      const messages = state.ctx.renderForRole(role, this.systemPrompt(role, [], responseKind));
      if (directive !== "") {
        // A code-only directive rides the transcript user turn BEFORE the
        // reply-format block (the solo decision path); an empty directive
        // keeps the exact pre-directive request bytes.
        const last = messages[messages.length - 1]!;
        messages[messages.length - 1] = { ...last, content: last.content + directive };
      }
      return withReplyFormat(messages, responseKind);
    };
    return this.askWithMessages(state, role, responseKind, build(), build);
  }

  private async askWithMessages(
    state: CooperationState,
    role: "senior" | "junior",
    responseKind: string,
    messages: ChatMessage[],
    rebuild?: () => ChatMessage[],
    warn?: string[],
  ): Promise<Record<string, unknown>> {
    this.checkCancel();
    messages = withReplyFormat(messages, responseKind);
    let text: string;
    // One reasoning record for this node call (streaming-only; a no-op when
    // token streaming is off or the call produced no thinking deltas).
    const capture = this.reasoningCapture(role, responseKind);
    try {
      const audit = this.auditPrompt(state, role, responseKind, messages, []);
      try {
        text = await this.measureProviderCall(
          state,
          role,
          responseKind,
          audit,
          { provider: this.providers[role] },
          (options) =>
            this.providers[role].chat(
              messages,
              responseKind,
              this.options.signal,
              mergeChatOptions(capture.options, options),
            ),
          messages,
        );
      } catch (err) {
        if (!(err instanceof ProviderContextOverflowError)) throw err;
        // pi's overflow recovery: compact once and retry the same node against
        // the compacted context. A second overflow surfaces to the caller.
        if (!(await this.compactAfterOverflow(state))) throw err;
        const retry = withReplyFormat(rebuild === undefined ? messages : rebuild(), responseKind);
        const retryAudit = this.auditPrompt(state, role, responseKind, retry, []);
        text = await this.measureProviderCall(
          state,
          role,
          responseKind,
          retryAudit,
          { provider: this.providers[role] },
          (options) =>
            this.providers[role].chat(
              retry,
              responseKind,
              this.options.signal,
              mergeChatOptions(capture.options, options),
            ),
          retry,
        );
      }
    } finally {
      capture.finish();
    }
    const reply = await this.structuredReply(
      state,
      role,
      responseKind,
      messages,
      text,
      // The routing pre-decision degrades fail-soft (a WARNING sink); every
      // other plain node keeps the run-error sink, unchanged.
      warn ?? this.lastErrors,
      rebuild,
    );
    const payload = sanitizePayload(responseKind, reply.payload, reply.text, taskOf(state.ctx));
    if (
      responseKind === "delegation" &&
      this.acceptanceGateConfigured() &&
      asList(reply.payload.acceptance).length === 0
    ) {
      // Legacy sanitize supplies ["done"] for an empty list. The active gate
      // must instead see the real empty criteria and fail closed.
      payload.acceptance = [];
    }
    return payload;
  }

  /**
   * Enforce the strict payload contract on one node reply, with at most ONE
   * repair re-ask. The tolerant parse runs first (it never throws); a reply
   * that fails the strict check — no JSON payload, a required field missing,
   * or a schema violation such as an out-of-enum verdict — gets one relaxed
   * strict-parse chance (BACKLOG fix 2): any JSON object deeper in the reply
   * (a later fenced block after a thinking block, a bare object surrounded by
   * prose with stray braces) that fully passes the same strict check is the
   * payload, so a valid bare/fenced JSON reply never takes a needless repair.
   * Only when no candidate passes does the repair turn get appended to the
   * shared context and re-sent OpenAI-style. If the repair cannot be attempted
   * (context overflow with nothing to compact) or its reply is still not
   * strict, the LAST reply goes to the caller and the tolerant pipeline
   * (sanitize + defaults) plus one warning records the degradation — exactly
   * the pre-repair behavior, never an exception.
   *
   * `warn` receives the run-scoped warning target (`lastErrors` for the plain
   * path, `state.errors` for the tool-loop deliverable — unchanged).
   */
  private async structuredReply(
    state: CooperationState,
    role: "senior" | "junior",
    kind: string,
    messages: ChatMessage[],
    text: string,
    warn: string[],
    rebuild?: () => ChatMessage[],
  ): Promise<{ text: string; payload: Record<string, unknown> }> {
    let reply = text;
    let parsed: Record<string, unknown>;
    let failed: boolean;
    if (STRUCTURED_PAYLOAD_KINDS.has(kind)) {
      let check = strictReplyCheck(kind, reply);
      let issues = check.issues;
      parsed = check.payload;
      if (issues !== null) {
        const request = buildRepairRequest(kind, issues);
        const repaired = await this.repairReply(state, role, kind, messages, reply, request, rebuild);
        if (repaired !== null) {
          reply = repaired;
          check = strictReplyCheck(kind, reply);
          parsed = check.payload;
          issues = check.issues;
        }
      }
      failed = issues !== null;
    } else {
      const initial = parseModelOutput(reply, kind);
      parsed = initial.payload;
      failed = initial.parseFailed;
    }
    if (failed) warn.push(`unstructured model reply for ${kind}`);
    // The review node reads this immediately after its own call (see
    // {@link lastReplyDegraded}): a failed strict parse plus a failed repair
    // re-ask means the node fell back to sanitize + defaults.
    this.lastReplyDegraded = failed;
    // The payload is already parsed; delivery only enriches the shared context
    // for the turns that follow (the node's own append happens next).
    this.deliverSkillRequest(state, role, reply);
    return { text: reply, payload: parsed };
  }

  /**
   * Detect a `<skill name="…">` request in a node's raw reply and deliver ONE
   * skill body as a `message` envelope from "user" (kimi-code's convention:
   * the harness detects the request, the body arrives as a context event).
   *
   * Guards, all fail-soft — detection NEVER changes a node's outcome:
   * - at most `MAX_SKILL_INJECTIONS` bodies per run (`state.injectedSkills`);
   * - a name is delivered at most once per run (a repeat is skipped, and the
   *   scan continues so a later new name in the same reply still lands);
   * - only catalog skills visible to the acting role (`shared` or the role's
   *   own scope — the `renderSkillsSection` rule) are delivered; an unknown or
   *   out-of-scope name is silently ignored (no warning: a hallucinated or
   *   probing request is ordinary model noise, not a run degradation);
   * - never throws: the whole pass is wrapped, so a broken catalog entry or a
   *   throwing envelope consumer can not break the node.
   *
   * The envelope rides the normal append path (`this.append`), so it gets a
   * dense `seq`, persists to the session JSONL, fires `onEnvelope`, emits the
   * ordinary `envelope` stream event and renders inside "Context events:" —
   * no new stream or runtime event types.
   */
  private deliverSkillRequest(
    state: CooperationState,
    role: "senior" | "junior",
    reply: string,
  ): void {
    try {
      const catalog = this.options.skills;
      if (catalog === undefined || reply === "") return;
      if (state.injectedSkills.size >= MAX_SKILL_INJECTIONS) return;
      for (const match of reply.matchAll(SKILL_REQUEST_RE)) {
        const name = (match[1] ?? "").toLowerCase();
        if (name === "" || state.injectedSkills.has(name)) continue;
        const skill = catalog.skills.find((candidate) => candidate.name === name);
        if (skill === undefined) continue;
        if (skill.scope !== "shared" && skill.scope !== role) continue;
        // Shared bodies target the user context; scoped bodies target only the acting role.
        this.append(state, "user", skill.scope === "shared" ? "user" : role, "message", {
          text: renderSkillLoaded(skill.name, skill.body),
        });
        state.injectedSkills.add(skill.name);
        return;
      }
    } catch {
      // skill delivery is advisory: a failure here never breaks a run
    }
  }

  /**
   * ONE repair attempt for a node: append the marked repair turn to the shared
   * context (a `message` envelope from "user", so every later render carries
   * it), then resend the conversation with the bad reply as an assistant turn
   * and the repair instruction as a user turn. The correction is a text
   * completion (`chat`) even for the tool-loop deliverable: the model is
   * reformatting a reply it already produced, so re-offering the belt would
   * only reopen the loop. Returns null when the repair call hit a context
   * overflow and no compaction could make room (tolerant fallback follows).
   */
  private async repairReply(
    state: CooperationState,
    role: "senior" | "junior",
    kind: string,
    messages: ChatMessage[],
    badReply: string,
    request: string,
    rebuild?: () => ChatMessage[],
  ): Promise<string | null> {
    this.emitStream({ type: "repair", role, kind, at: nowIso() });
    this.append(state, "user", role, "message", { text: request });
    // The repair instruction is the last user turn of this request, so the
    // kind's reply-format block rides there too: format compliance just failed,
    // and the exemplar must sit closest to the reply being requested. The
    // shared-context copy above stays block-free (every later render rebuilds
    // its own tail).
    const repaired = withReplyFormat(
      [
        ...messages,
        { role: "assistant", content: badReply },
        { role: "user", content: request },
      ],
      kind,
    );
    // The repair re-ask streams too: token events are additive to `repair`
    // and to the repair envelope, and its thinking gets its own reasoning record.
    const capture = this.reasoningCapture(role, kind);
    try {
      const audit = this.auditPrompt(state, role, kind, repaired, []);
      try {
        return await this.measureProviderCall(
          state,
          role,
          kind,
          audit,
          { provider: this.providers[role] },
          (options) =>
            this.providers[role].chat(
              repaired,
              kind,
              this.options.signal,
              mergeChatOptions(capture.options, options),
            ),
          repaired,
        );
      } catch (err) {
        if (!(err instanceof ProviderContextOverflowError)) throw err;
        if (!(await this.compactAfterOverflow(state))) return null;
        // the repair turn already rides in the shared context; rebuild from it
        const retry = withReplyFormat(rebuild === undefined ? repaired : rebuild(), kind);
        const retryAudit = this.auditPrompt(state, role, kind, retry, []);
        return await this.measureProviderCall(
          state,
          role,
          kind,
          retryAudit,
          { provider: this.providers[role] },
          (options) =>
            this.providers[role].chat(
              retry,
              kind,
              this.options.signal,
              mergeChatOptions(capture.options, options),
            ),
          retry,
        );
      }
    } finally {
      capture.finish();
    }
  }

  // -- context compaction ------------------------------------------------------

  /**
   * One compaction pass through the configured summarizer provider. Returns
   * whether the context changed and publishes the new summary envelope to the
   * run's event stream. Fail-soft by contract: a summarization failure records
   * a warning, disables further attempts this run, and leaves the context
   * un-compacted; only an operator stop (`ProviderAbortError`) propagates.
   */
  private async runCompaction(
    state: CooperationState,
    settings: CompactionSettings,
    trigger: "threshold" | "overflow" = "threshold",
    notice?: { unit: CompactionUnit; measured?: number; limit?: number },
  ): Promise<boolean> {
    const role = settings.summarizerRole ?? "senior";
    try {
      // The summarizer is a real provider call on the role's provider, so its
      // tokens are attributed to that role (kind `compaction`) even though it
      // has no prompt-audit row.
      const source = this.providers[role];
      // Each summarizer attempt gets its own admission and settlement. Retry
      // attempts therefore never stack reservations, while HTTP providers still
      // account each transport attempt through measureProviderCall.
      const changed = await compactContext(
        state.ctx,
        source,
        settings,
        this.options.signal,
        role,
        undefined,
        (messages) =>
          this.measureProviderCall(
            state,
            role,
            "compaction",
            undefined,
            { provider: source },
            (options) =>
              source.chat(messages, "compaction", this.options.signal, mergeChatOptions(undefined, options)),
            messages,
          ),
      );
      if (changed) {
        const summary = state.ctx.events.find(isCompactionSummary);
        if (summary !== undefined) {
          this.publishEnvelope(state, summary);
        }
      }
      return changed;
    } catch (err) {
      if (
        err instanceof ProviderAbortError ||
        err instanceof RunBudgetExceededError ||
        err instanceof RunBudgetUsageError
      ) {
        throw err;
      }
      this.compactionFailed = true;
      const outcome =
        trigger === "overflow"
          ? "surfacing the provider's context-overflow error"
          : "continuing with the full context";
      // Name the unit the trigger measured in, so a --verbose transcript says
      // whether the budget was chars or estimated tokens.
      const detail =
        notice === undefined
          ? ""
          : notice.measured !== undefined && notice.limit !== undefined
            ? ` (${notice.unit}: measured ${notice.measured} ${notice.unit}, trigger ${notice.limit} ${notice.unit})`
            : ` (${notice.unit})`;
      const message =
        `context compaction failed (${err instanceof Error ? err.message : String(err)}); ${outcome}${detail}`;
      this.compactionWarnings.push(message);
      settings.onWarning?.(message);
      return false;
    }
  }

  /**
   * The compaction settings in force: the caller's options plus the run-level
   * context window (`--context-window` / `TWO_BROTHERS_CONTEXT_WINDOW`) when
   * the options do not set one. A run-level window alone is enough to enable
   * token-mode accounting — the token auto trigger and token-sized overflow
   * recovery.
   */
  private compactionSettings(): CompactionSettings | undefined {
    const configured = this.options.compaction;
    const configuredWindow = configured?.contextWindow ?? 0;
    const window = configuredWindow > 0 ? configuredWindow : (this.cfg.contextWindow ?? 0);
    if (configured === undefined) return window > 0 ? { contextWindow: window } : undefined;
    if (configuredWindow > 0 || window <= 0) return configured;
    return { ...configured, contextWindow: window };
  }

  /**
   * Estimated tokens of the static prompt prefix the wire request carries
   * beside the transcript: the assembled system prompt plus the JSON tool
   * schemas, measured for the larger of the two roles' full belts. Token-mode
   * compaction adds this to the transcript measurement so the trigger sees
   * what the provider actually receives — system prompt, tool sections,
   * skills, workspace instructions and the tool schema payload were all
   * unmeasured before, so proactive compaction fired late and runs fell into
   * overflow recovery. The assembly goes through the same
   * `assemblePrompt` + belt seam the role calls use (never a copy), and the
   * belt schemas are the `{name, description, parameters}` fields every
   * adapter sends. Char mode deliberately stays transcript-only (documented
   * back-compatible unit).
   */
  private staticPrefixTokens(state: CooperationState): number {
    const rolePrefix = (role: "senior" | "junior", belt: Tool[]): number => {
      const prompt = this.assemblePrompt(role, belt).text;
      const schemas = belt.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      }));
      return estimateTokens(prompt) + estimateTokens(JSON.stringify(schemas));
    };
    return Math.max(
      rolePrefix("senior", this.verificationToolSet(state)),
      rolePrefix("junior", this.toolSet(state)),
    );
  }

  /**
   * Auto-compact when the rendered context reaches the active trigger —
   * `thresholdChars - reserveChars` chars in char mode,
   * `contextWindow - reserveTokens` (or `thresholdTokens - reserveTokens`)
   * estimated tokens in token mode — or once when `--compact` asked for it.
   * Runs between state-machine nodes, so the context the next model call sees
   * is already compacted. Token mode measures the transcript PLUS the static
   * prompt prefix (see {@link staticPrefixTokens}); char mode measures the
   * rendered transcript only, unchanged. Fail-soft: a summarization failure
   * records a warning, disables further attempts this run, and leaves the
   * context un-compacted; only an operator stop (`ProviderAbortError`)
   * propagates.
   */
  private async maybeCompact(state: CooperationState): Promise<void> {
    const settings = this.compactionSettings();
    if (settings === undefined || this.compactionFailed) return;
    const tokenTrigger = compactionTriggerTokens(settings);
    const charTrigger = compactionTriggerChars(settings);
    let notice: { unit: CompactionUnit; measured?: number; limit?: number } | undefined;
    if (tokenTrigger > 0) {
      const measured =
        estimateTokens(state.ctx.renderTranscript()) + this.staticPrefixTokens(state);
      notice = { unit: "tokens", measured, limit: tokenTrigger };
      if (!state.compactNow && measured < tokenTrigger) return;
    } else if (charTrigger > 0) {
      const measured = state.ctx.renderTranscript().length;
      notice = { unit: "chars", measured, limit: charTrigger };
      if (!state.compactNow && measured < charTrigger) return;
    } else {
      notice = { unit: compactionUnit(settings) };
      if (!state.compactNow) return;
    }
    state.compactNow = false;
    await this.runCompaction(state, settings, "threshold", notice);
  }

  /**
   * Recovery after a provider context overflow: compact with the configured
   * settings (default settings when auto compaction was not configured, so
   * overflow recovery still works), once per call site. A known context
   * window sizes the recovery budgets in tokens (`window - reserveTokens`);
   * without one the char defaults apply unchanged. Returns false when nothing
   * could be compacted, in which case the caller re-raises the provider's
   * overflow. A failed summarizer is fail-soft here too.
   */
  private async compactAfterOverflow(state: CooperationState): Promise<boolean> {
    if (this.compactionFailed) return false;
    const settings = this.compactionSettings() ?? {};
    return this.runCompaction(state, settings, "overflow", { unit: compactionUnit(settings) });
  }

  // -- tool helpers ------------------------------------------------------------

  /** True when this harness is configured with spill storage. */
  private spillReadOffered(): boolean {
    return this.spillStore !== null;
  }

  /**
   * Whether a belt carries a tool that can do real work (not the display-only
   * plan tool, the output-retrieval helper or the operator-question tool).
   * Consult nodes use this to keep their exact pre-tools request path when
   * spill_read/todo_write/ask_user are the only entries; a real tool still
   * opens the bounded loop. `ask_user` deliberately does not open a loop on
   * its own — it rides every loop a real tool opens (and the junior
   * deliverable loop, which any non-empty belt opens), so existing run shapes
   * keep their exact request path while both belts still carry the tool.
   */
  private hasTaskTools(tools: readonly Tool[]): boolean {
    return tools.some(
      (tool) =>
        tool.name !== TODO_TOOL_NAME &&
        tool.name !== SPILL_READ_TOOL_NAME &&
        tool.name !== ASK_USER_TOOL_NAME,
    );
  }

  /**
   * The built-in retrieval tool. It reads only the configured spill store:
   * the model supplies an id (validated against random hex by `SpillStore`),
   * never a path. Invalid/missing ids come back as a normal tool-error string,
   * never an exception into the loop.
   */
  private spillReadTool(): Tool {
    return {
      name: SPILL_READ_TOOL_NAME,
      mutability: "none",
      description: SPILL_READ_TOOL_DESCRIPTION,
      parameters: SPILL_READ_TOOL_PARAMETERS,
      execute: async (args) => {
        const store = this.spillStore;
        if (store === null) return "spill_read error: spill storage is not configured";
        const id = typeof args.id === "string" ? args.id : String(args.id ?? "");
        const offset = Number(args.offset ?? 0);
        const rawMax = args.max_chars ?? args.maxChars;
        const maxChars = rawMax === undefined ? undefined : Number(rawMax);
        try {
          const chunk = await store.read(id, {
            offset: Number.isFinite(offset) ? offset : 0,
            ...(maxChars !== undefined && Number.isFinite(maxChars) ? { maxChars } : {}),
          });
          return formatSpillRead(
            chunk,
            spillReadBudget({ maxReadChars: this.options.spill?.maxReadChars }),
          );
        } catch (exc) {
          return `spill_read error: ${exc instanceof Error ? exc.message : String(exc)}`;
        }
      },
    };
  }

  /**
   * The built-in structured-question tool. The run must have an approval
   * broker wired (`HarnessOptions.approvals`, a `RunApprovalBroker`); args are
   * validated at dispatch, the question is sanitized + strictly checked, and
   * the wait parks on the broker — an operator answer, decline, or a run stop
   * all settle it into the contract's result string. Fail-soft: every bad
   * input and a missing broker come back as a normal tool-error string.
   */
  private askUserTool(): Tool {
    return {
      name: ASK_USER_TOOL_NAME,
      mutability: "none",
      description: ASK_USER_TOOL_DESCRIPTION,
      parameters: ASK_USER_TOOL_PARAMETERS,
      execute: async (args) => {
        const broker = this.options.approvals;
        if (broker === undefined || typeof (broker as RunApprovalBroker).ask !== "function") {
          return "ask_user error: operator questions are not available in this run";
        }
        const check = validateArgs(ASK_USER_TOOL_PARAMETERS, args);
        if (!check.ok) {
          return `ask_user error: invalid arguments: ${check.errors.join("; ")}`;
        }
        const value = check.value as Record<string, unknown>;
        const sanitized = sanitizeQuestion({
          text: value.question,
          header: value.header,
          options: value.options,
          multi_select: value.multi_select,
        });
        if (sanitized.question === undefined) {
          return `ask_user error: ${sanitized.error ?? "invalid question"}`;
        }
        const issue = questionIssues(sanitized.question);
        if (issue !== null) return `ask_user error: ${issue}`;
        const question = sanitized.question;
        const outcome = await (broker as RunApprovalBroker).ask({
          kind: "question",
          question,
          // A question is not a workspace action; READ marks the request
          // non-mutating (the pair key is never consulted for questions).
          action: Action.READ,
        });
        return formatAskUserResult(outcome, question);
      },
    };
  }

  /**
   * The junior's belt: the workspace's tool belt (when configured), plus the
   * `shared` and `junior` scopes of the role-scoped registry. The legacy
   * `options.tools` maps into the junior scope, so existing callers keep
   * their behavior (Python: the junior's `mcp_tools` + workspace tools). The
   * built-in plan tool joins last so existing tool order stays stable.
   */
  private toolSet(state: CooperationState): Tool[] {
    const scopes = this.options.toolScopes;
    return [
      ...(this.options.workspace?.asTools() ?? []),
      ...(scopes?.shared ?? []),
      ...(scopes?.junior ?? []),
      ...(this.options.tools ?? []),
      ...(this.spillReadOffered() ? [this.spillReadTool()] : []),
      ...(this.options.approvals !== undefined ? [this.askUserTool()] : []),
      this.todoWriteTool(state),
    ];
  }

  /**
   * The senior's belt (the read-only verify slice): non-mutating tools plus
   * the documented `workspace_run_shell` carve-out. Classification, not a
   * tool's origin or name, decides whether an extension may be offered here;
   * undeclared legacy tools therefore fail closed out of this belt.
   */
  private verificationToolSet(state: CooperationState): Tool[] {
    const scopes = this.options.toolScopes;
    const verifyTool = (tool: Tool): boolean => {
      const mutability = effectiveToolMutability(tool);
      return mutability === "none" ||
        (mutability === "workspace" && tool.name === "workspace_run_shell");
    };
    return [
      ...(this.options.workspace?.asTools() ?? []).filter(verifyTool),
      ...(scopes?.shared ?? []).filter(verifyTool),
      ...(scopes?.senior ?? []).filter(verifyTool),
      ...(this.options.tools ?? []).filter(verifyTool),
      ...(this.options.seniorTools ?? []).filter(verifyTool),
      ...(this.spillReadOffered() ? [this.spillReadTool()] : []),
      ...(this.options.approvals !== undefined ? [this.askUserTool()] : []),
      // Helper surface, gated exactly like the `subagent` tool itself: a
      // surface without `HarnessOptions.subagents` (`run`/`chat`) keeps a
      // byte-identical Senior prompt, and a child's filtered belt never carries
      // any of these names. The TUI enables the gate for its own turns, so its
      // Senior prompt gains the helper tool line (a documented, intentional
      // difference from `run`/`chat`).
      ...(this.options.subagents !== undefined
        ? [
            this.subagentTool(state),
            this.listAgentsTool(),
            this.sendMessageTool(),
            this.interruptAgentTool(),
            this.subagentReportTool(),
          ]
        : []),
      this.todoWriteTool(state),
    ];
  }

  /**
   * Whether a belt contains tools that justify running the senior verification
   * pass. The built-in plan tool is display state, not work to verify, so it
   * alone never enables the pass (tool-less work runs keep their old behavior)
   * while still joining the belt whenever the pass runs for real tools.
   */
  private hasVerifyTools(tools: readonly Tool[]): boolean {
    return this.hasTaskTools(tools);
  }

  /**
   * Whether a node may run a tool loop at all: a non-empty belt AND a provider
   * that implements `chatWithTools`. This is the single gate that keeps
   * tool-less configurations on the exact pre-tools request path.
   */
  private offersTools(role: "senior" | "junior", tools: readonly Tool[]): boolean {
    return tools.length > 0 && this.providers[role].chatWithTools !== undefined;
  }

  /**
   * The read-only belt a consult-mode node offers its role: only tools
   * explicitly classified non-mutating, minus the display-only plan tool.
   * Workspace mutations and external mutators are never offered on this belt.
   */
  private consultToolSet(state: CooperationState, role: "senior" | "junior"): Tool[] {
    const belt = role === "senior" ? this.verificationToolSet(state) : this.toolSet(state);
    return belt.filter(
      (tool) => tool.name !== TODO_TOOL_NAME && effectiveToolMutability(tool) === "none",
    );
  }

  /**
   * The built-in plan tool (`todo_write`) both brothers receive: a whole-list
   * snapshot with no approval and no workspace access. Invalid arguments are
   * reported as a JSON error result (the tool never throws); a valid call
   * replaces the run's plan, emits exactly one additive `todo_updated` runtime
   * event for the UIs, and returns a compact text result.
   */
  private todoWriteTool(state: CooperationState): Tool {
    return {
      name: TODO_TOOL_NAME,
      mutability: "none",
      description: TODO_TOOL_DESCRIPTION,
      parameters: TODO_TOOL_PARAMETERS,
      execute: (args) => {
        const raw = args.todos;
        if (!Array.isArray(raw)) {
          return JSON.stringify({
            tool: TODO_TOOL_NAME,
            status: "error",
            error: "todo_write: `todos` must be an array of {content, status} objects",
          });
        }
        const todos = sanitizeTodos(raw);
        if (raw.length > 0 && todos.length === 0) {
          return JSON.stringify({
            tool: TODO_TOOL_NAME,
            status: "error",
            error: "todo_write: no valid todo entries (each needs a non-empty content string)",
          });
        }
        state.todos = todos;
        this.emitRuntime({ type: "todo_updated", todos: todos.map((todo) => ({ ...todo })) });
        return todoResultText(todos);
      },
    };
  }

  /**
   * The model-facing `subagent` tool: spawn one isolated helper, wait for its
   * bounded report, and return it as this tool's result. The child gets a fresh
   * provider instance (so its usage is not folded into the parent's footer), a
   * workspace view whose mutations are child-tagged operator approvals on the
   * parent run, and its own transcript store. Live progress is emitted as
   * `subagent_*` runtime events; the parent context/protocol envelopes are
   * untouched.
   */
  private subagentTool(state: CooperationState): Tool {
    return {
      name: SUBAGENT_TOOL_NAME,
      mutability: "none",
      description: SUBAGENT_TOOL_DESCRIPTION,
      parameters: SUBAGENT_TOOL_PARAMETERS,
      execute: async (args, signal) => this.runSubagentTool(state, args, signal),
    };
  }

  /**
   * The child's tool belt. A workspace-bound child gets the seven workspace
   * built-ins from its own child view (so every mutation carries the
   * child-tagged permission manager), plus `spill_read` when the parent offers
   * it. Without a workspace, the phase-1 read-only injection fallback keeps
   * working: the role belt is filtered to the three reads plus `spill_read`.
   */
  private subagentToolSet(
    state: CooperationState,
    role: "senior" | "junior",
    child: Workspace | null,
  ): Tool[] {
    if (child !== null) {
      return child
        .asTools()
        .filter((tool) => SUBAGENT_CHILD_TOOL_NAMES.has(tool.name))
        .concat(this.spillReadOffered() ? [this.spillReadTool()] : []);
    }
    // No workspace: keep phase-1 injection behavior for tests/integrations that
    // pass fake workspace_* tools through a tool scope.
    const belt = role === "senior" ? this.verificationToolSet(state) : this.toolSet(state);
    return belt
      .filter(
        (tool) =>
          SUBAGENT_READ_TOOL_NAMES.has(tool.name) && effectiveToolMutability(tool) === "none",
      )
      .concat(this.spillReadOffered() ? [this.spillReadTool()] : []);
  }

  /**
   * A fresh provider for one child; keeps child usage out of the parent total.
   * Per-call overrides (`model`/`effort`, already validated) refine a COPY of
   * the resolved base endpoint (the dedicated helper route, else the role
   * endpoint): the copy changes only `model`/`effort` — provider, baseUrl,
   * apiKey, kind and contextWindow always come from the base, never from a
   * tool argument. The copy's model is whatever `subagentModel` resolved
   * (per-call override > explicit route model > the Junior role's current
   * model), so the `role` argument moves the connection but never the model.
   * With no base at all, the historical `buildProvider` connection path
   * applies, with the resolved model forced on so the wire and the reported
   * row can never diverge; with an override and no base the connection is
   * synthesized from the run's own `cfg` (same fields, `resolveProviderKind`
   * family), so an argument can never move the credential or the data
   * destination.
   */
  private buildSubagentProvider(
    role: "senior" | "junior",
    configured?: SubagentEndpoint,
    model?: string,
    effort?: string,
  ): Provider {
    const warn = this.options.onProviderWarning;
    const base: RoleEndpoint | undefined = configured ?? this.options.endpoints?.[role];
    if (base !== undefined) {
      const built = providerFromEndpoint(
        this.cfg,
        role,
        {
          ...base,
          model: this.subagentModel(role, configured, model),
          ...(effort !== undefined ? { effort } : {}),
        },
        warn,
      );
      if (built !== null) return built;
    }
    if (model === undefined && effort === undefined) {
      const resolvedModel = this.subagentModel(role, configured, model);
      const baseCfg = warn ? { ...this.cfg, onWarning: warn } : this.cfg;
      return buildProvider({ ...baseCfg, model: resolvedModel }, role);
    }
    const endpoint: RoleEndpoint = {
      provider: this.cfg.provider,
      baseUrl: this.cfg.baseUrl,
      apiKey: this.cfg.apiKey,
      kind: resolveEndpointKind(this.cfg, role, undefined),
      model: this.subagentModel(role, configured, model),
      ...(effort !== undefined ? { effort } : {}),
    };
    const built = providerFromEndpoint(this.cfg, role, endpoint, warn);
    if (built !== null) return built;
    return buildProvider(warn ? { ...this.cfg, onWarning: warn } : this.cfg, role);
  }

  /**
   * The wire family the child's provider actually talks (slice C), resolved
   * the same way `buildSubagentProvider` resolves it: the dedicated helper
   * route's kind wins, else the role endpoint's, else the role/run chain.
   * Returned only when it differs from the role's own resolved kind — the
   * reader's fallback after a restart or a settings change — and never for a
   * `providerFactory` injection (the injected provider owns its family, so
   * nothing is claimed and the log reads as the role's kind).
   */
  private subagentProviderKind(
    settings: SubagentSettings,
    role: "senior" | "junior",
  ): ProviderKind | null {
    if (settings.providerFactory !== undefined) return null;
    const roleEndpoint = this.options.endpoints?.[role];
    const child = roleProviderKind(this.cfg, settings.endpoint ?? roleEndpoint, role);
    const roleKind = roleProviderKind(this.cfg, roleEndpoint, role);
    return child !== null && child !== roleKind ? child : null;
  }

  /**
   * The model id the child actually runs, for the tree row, `list_agents` and
   * `subagent_report` (display only) and the provider build. Precedence: the
   * validated per-call override, then an explicit model on the configured
   * helper route (empty counts as unset), then the Junior role's current
   * model — unconditionally. The `role` argument selects the child's
   * connection endpoint (and, without a workspace, its read belt), never its
   * model: `role: "senior"` with no explicit model still runs the Junior
   * model. Last resort is the run config's junior model, then the literal
   * "junior".
   */
  private subagentModel(
    role: "senior" | "junior",
    configured?: SubagentEndpoint,
    model?: string,
  ): string {
    if (model) return model;
    if (configured?.model) return configured.model;
    const junior = this.options.endpoints?.junior;
    return junior?.model || this.cfg.juniorModel || "junior";
  }

  /** Resolve the helper's own family, output cap and price for ledger settlement. */
  private helperBudgetConfig(
    state: CooperationState,
    role: "senior" | "junior",
    model: string,
    provider: Provider,
  ): BudgetCallConfig | undefined {
    if (state.budget === null) return undefined;
    const tracked = provider as Provider & {
      model?: string;
      maxTokens?: number;
      maxOutputTokens?: number;
    };
    const family =
      provider instanceof AnthropicProvider
        ? "anthropic"
        : provider instanceof GoogleProvider
          ? "google"
          : provider instanceof OpenAICompatibleProvider
            ? "openai-compatible"
            : roleProviderKind(
                this.cfg,
                this.options.endpoints?.[role],
                role,
              ) ?? "openai-compatible";
    const roleProvider = this.providers[role] as Provider & {
      maxTokens?: number;
      maxOutputTokens?: number;
    };
    const maxOutputTokens =
      tracked.maxOutputTokens ??
      tracked.maxTokens ??
      roleProvider.maxOutputTokens ??
      roleProvider.maxTokens ??
      maxTokensForRole(this.cfg, role);
    if (
      maxOutputTokens === undefined ||
      !Number.isSafeInteger(maxOutputTokens) ||
      maxOutputTokens <= 0
    ) {
      throw new RunBudgetUsageError(
        `run budget requires a positive maxTokens cap for subagent model "${model}"`,
      );
    }
    const actualModel =
      typeof tracked.model === "string" && tracked.model.trim() !== ""
        ? tracked.model.trim()
        : model;
    const roleModel = (
      this.options.endpoints?.[role]?.model ||
      (role === "senior" ? this.cfg.seniorModel : this.cfg.juniorModel) ||
      ""
    ).trim();
    const explicitPrice = actualModel === roleModel ? this.options.budget?.prices?.[role] : undefined;
    const price = explicitPrice ?? priceForModel(actualModel);
    if (this.options.budget?.maxCostNanoUsd !== undefined && price === undefined) {
      throw new RunBudgetUsageError(
        `run cost budget requires a price for subagent model "${actualModel}"`,
      );
    }
    if (explicitPrice !== undefined) {
      if (explicitPrice === null || typeof explicitPrice !== "object" || Array.isArray(explicitPrice)) {
        throw new RunBudgetUsageError(`run budget price for subagent model "${actualModel}" must be an object`);
      }
      for (const key of ["inputPer1M", "outputPer1M"] as const) {
        const value = explicitPrice[key];
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
          throw new RunBudgetUsageError(
            `run budget price ${key} for subagent model "${actualModel}" must be finite and non-negative`,
          );
        }
      }
    }
    if (price !== undefined) {
      for (const key of ["inputPer1M", "outputPer1M", "cachedInputPer1M", "cacheWritePer1M"] as const) {
        const value = price[key];
        if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
          throw new RunBudgetUsageError(
            `run budget price ${key} for subagent model "${actualModel}" must be finite and non-negative`,
          );
        }
      }
    }
    return {
      family,
      maxOutputTokens,
      ...(price !== undefined ? { price } : {}),
    };
  }

  /**
   * The read-only handle the server registers for one live child. `interrupt`
   * aborts the child's own controller only (never the parent run); it is
   * idempotent and reports false once the child settled or was already
   * interrupted. `send` queues one bounded follow-up for the child's next step.
   */
  private childControlHandle(control: ChildControl): SubagentControlHandle {
    return {
      id: control.id,
      runId: control.runId,
      label: control.label,
      background: control.background,
      startedAt: control.startedAt,
      interrupt: (by) => this.interruptChild(control, by),
      send: (text, from) => this.queueFollowUp(control, text, from),
      pendingFollowUps: () => control.followups.length,
      status: () => control.status,
    };
  }

  /**
   * Abort one child only — never its parent run. Idempotent: false when the
   * child already settled or was already interrupted.
   */
  private interruptChild(
    control: ChildControl,
    by: "operator" | "senior" | "parent_run",
  ): boolean {
    if (control.status !== "running" || control.controller.signal.aborted) {
      return false;
    }
    control.cancelledBy = by;
    control.controller.abort();
    return true;
  }

  /**
   * Queue one follow-up on a live child. Bounds mirror operator steering:
   * trimmed non-empty strings of at most {@link SUBAGENT_FOLLOWUP_TEXT_MAX_CHARS},
   * at most {@link SUBAGENT_FOLLOWUP_QUEUE_MAX} pending. An accepted text is
   * only QUEUED — the child reads it at its next provider step (step >= 1, never
   * inside a parked approval wait). A text that would push the child past
   * {@link SUBAGENT_CONTEXT_MAX_CHARS} is refused honestly with the estimate,
   * because a child has no compaction. Never reports `delivered`.
   */
  private queueFollowUp(
    control: ChildControl,
    text: unknown,
    from: SubagentFollowUpFrom,
  ): SubagentFollowUpSendResult {
    if (control.status !== "running" || control.controller.signal.aborted) {
      return { ok: false, reason: "not_running" };
    }
    if (from !== "operator" && from !== "senior") {
      return { ok: false, reason: "invalid_text" };
    }
    if (typeof text !== "string") return { ok: false, reason: "invalid_text" };
    const trimmed = text.trim();
    if (trimmed === "" || trimmed.length > SUBAGENT_FOLLOWUP_TEXT_MAX_CHARS) {
      return { ok: false, reason: "invalid_text" };
    }
    if (control.followups.length >= SUBAGENT_FOLLOWUP_QUEUE_MAX) {
      return { ok: false, reason: "queue_full" };
    }
    const cost = subagentFollowUpMessage({ text: trimmed, from }).length;
    if (control.contextChars + cost > SUBAGENT_CONTEXT_MAX_CHARS) {
      return { ok: false, reason: "context_full", chars: control.contextChars };
    }
    control.followups.push({ text: trimmed, from, at: Date.now() });
    return { ok: true, pending: control.followups.length };
  }

  /**
   * The model-facing helper-control tools (slice B). They exist ONLY on the
   * Senior's belt when `HarnessOptions.subagents` is set — the same gate as the
   * `subagent` tool — so `run`/`chat`/`tui` keep a byte-identical Senior prompt,
   * and a child's filtered belt never carries any of these names. Every result
   * is an ordinary bounded tool result (never a new event type), so the repeat
   * guard still sees a tight polling loop.
   */
  private listAgentsTool(): Tool {
    return {
      name: LIST_AGENTS_TOOL_NAME,
      mutability: "none",
      description: LIST_AGENTS_TOOL_DESCRIPTION,
      parameters: LIST_AGENTS_TOOL_PARAMETERS,
      execute: () => {
        const refused = this.consumeControlCall(LIST_AGENTS_TOOL_NAME);
        if (refused !== null) return refused;
        const settings = this.options.subagents;
        const maxPerRun = settings?.maxPerRun ?? SUBAGENT_DEFAULT_MAX_PER_RUN;
        const maxActive = settings?.maxActive ?? SUBAGENT_DEFAULT_MAX_ACTIVE;
        // Bounded by the per-run child cap; the task text is deliberately never
        // included (the brief is already in the child log and the tree).
        const controls = [...this.childRecords.values()].slice(0, Math.max(1, maxPerRun));
        const agents = controls.map((control) => ({
          id: control.id,
          label: control.label,
          status: control.status,
          background: control.background,
          role: control.role,
          model: control.model,
          elapsed_ms: Math.max(0, Date.now() - control.startedAt),
          last_activity: control.lastActivity ?? null,
          pending_followups: control.followups.length,
          reported: control.reported,
        }));
        return JSON.stringify({
          tool: LIST_AGENTS_TOOL_NAME,
          scope: "helpers",
          agents,
          total: agents.length,
          running: agents.filter((agent) => agent.status === "running").length,
          limits: { max_per_run: maxPerRun, max_active: maxActive },
          note: "A helper's report is only available through subagent_report.",
        });
      },
    };
  }

  /**
   * Queue one Senior follow-up on a live helper. Acceptance is always `queued`
   * (never "delivered") and every refusal names the helper and the next step —
   * the model is never told a text was read when it was not.
   */
  private sendMessageTool(): Tool {
    return {
      name: SEND_MESSAGE_TOOL_NAME,
      mutability: "none",
      description: SEND_MESSAGE_TOOL_DESCRIPTION,
      parameters: SEND_MESSAGE_TOOL_PARAMETERS,
      execute: (args) => {
        const refused = this.consumeControlCall(SEND_MESSAGE_TOOL_NAME);
        if (refused !== null) return refused;
        const agentId = typeof args.agent_id === "string" ? args.agent_id.trim() : "";
        const control = this.childRecords.get(agentId);
        if (control === undefined) {
          const count = this.childRecords.size;
          return this.controlError(
            SEND_MESSAGE_TOOL_NAME,
            `send_message: unknown helper ${agentId === "" ? "(none)" : agentId}; this run has ${count} helper${count === 1 ? "" : "s"} — call list_agents`,
          );
        }
        const text = typeof args.text === "string" ? args.text.trim() : "";
        if (text === "") {
          return this.controlError(
            SEND_MESSAGE_TOOL_NAME,
            "send_message: text must be a non-empty string",
          );
        }
        if (text.length > SUBAGENT_FOLLOWUP_TEXT_MAX_CHARS) {
          return this.controlError(
            SEND_MESSAGE_TOOL_NAME,
            `send_message: text is too long (${text.length} > ${SUBAGENT_FOLLOWUP_TEXT_MAX_CHARS} chars)`,
          );
        }
        if (control.status !== "running") {
          return this.controlError(
            SEND_MESSAGE_TOOL_NAME,
            `send_message: helper ${agentId} already ${control.status}; its report is final — call subagent_report`,
          );
        }
        const queued = this.queueFollowUp(control, text, "senior");
        if (queued.ok) {
          return JSON.stringify({
            tool: SEND_MESSAGE_TOOL_NAME,
            agent_id: agentId,
            status: "queued",
            pending: queued.pending,
            delivered_at: "the helper's next step",
          });
        }
        switch (queued.reason) {
          case "queue_full":
            return this.controlError(
              SEND_MESSAGE_TOOL_NAME,
              `send_message: helper ${agentId} has ${SUBAGENT_FOLLOWUP_QUEUE_MAX} follow-ups queued; wait for a step or interrupt it`,
            );
          case "context_full":
            return this.controlError(
              SEND_MESSAGE_TOOL_NAME,
              `send_message: helper ${agentId} context is full (${queued.chars ?? 0} chars); its report is due`,
            );
          case "not_running":
            return this.controlError(
              SEND_MESSAGE_TOOL_NAME,
              `send_message: helper ${agentId} already finished; its report is final — call subagent_report`,
            );
          default:
            return this.controlError(
              SEND_MESSAGE_TOOL_NAME,
              "send_message: text must be a non-empty string",
            );
        }
      },
    };
  }

  /**
   * Stop one live helper. Returns immediately — the child's own
   * `subagent_completed` and `end` row are the truth, read with
   * `subagent_report`. Never touches the parent run (R1).
   */
  private interruptAgentTool(): Tool {
    return {
      name: INTERRUPT_AGENT_TOOL_NAME,
      mutability: "none",
      description: INTERRUPT_AGENT_TOOL_DESCRIPTION,
      parameters: INTERRUPT_AGENT_TOOL_PARAMETERS,
      execute: (args) => {
        const refused = this.consumeControlCall(INTERRUPT_AGENT_TOOL_NAME);
        if (refused !== null) return refused;
        const agentId = typeof args.agent_id === "string" ? args.agent_id.trim() : "";
        const control = this.childRecords.get(agentId);
        if (control === undefined) {
          return this.controlError(
            INTERRUPT_AGENT_TOOL_NAME,
            `interrupt_agent: unknown helper ${agentId === "" ? "(none)" : agentId}; call list_agents`,
          );
        }
        const reason =
          typeof args.reason === "string" ? clipText(sanitizeOutput(args.reason), 200) : "";
        const interrupted = this.interruptChild(control, "senior");
        return JSON.stringify({
          tool: INTERRUPT_AGENT_TOOL_NAME,
          agent_id: agentId,
          from: "senior",
          status: interrupted ? "interrupted" : "already_finished",
          ...(reason !== "" ? { reason } : {}),
        });
      },
    };
  }

  /**
   * Read one helper's report. On a running helper this is an honest status, not
   * an error; on a settled helper it is the full bounded report and asking
   * twice returns the same text. This call is the ONLY way a helper's report
   * enters the parent's context (no wake, no envelope).
   */
  private subagentReportTool(): Tool {
    return {
      name: SUBAGENT_REPORT_TOOL_NAME,
      mutability: "none",
      description: SUBAGENT_REPORT_TOOL_DESCRIPTION,
      parameters: SUBAGENT_REPORT_TOOL_PARAMETERS,
      execute: (args) => {
        const refused = this.consumeControlCall(SUBAGENT_REPORT_TOOL_NAME);
        if (refused !== null) return refused;
        const agentId = typeof args.agent_id === "string" ? args.agent_id.trim() : "";
        const control = this.childRecords.get(agentId);
        if (control === undefined) {
          return this.controlError(
            SUBAGENT_REPORT_TOOL_NAME,
            `subagent_report: unknown helper ${agentId === "" ? "(none)" : agentId}; call list_agents`,
          );
        }
        if (control.status === "running") {
          return JSON.stringify({
            tool: SUBAGENT_REPORT_TOOL_NAME,
            agent_id: agentId,
            status: "running",
            elapsed_ms: Math.max(0, Date.now() - control.startedAt),
            last_activity: control.lastActivity ?? null,
            pending_followups: control.followups.length,
            note: "Not ready. Do not poll in a loop; do other work and ask again.",
          });
        }
        control.reported = true;
        const outcome = control.outcome;
        if (outcome === null) {
          return JSON.stringify({
            tool: SUBAGENT_REPORT_TOOL_NAME,
            agent_id: agentId,
            status: control.status,
            note: "The helper just settled; ask again for its report.",
          });
        }
        return JSON.stringify({
          tool: SUBAGENT_REPORT_TOOL_NAME,
          subagent_id: control.id,
          label: control.label,
          role: control.role,
          model: control.model,
          status: outcome.status,
          ...(outcome.status === "completed"
            ? { report: outcome.report.slice(0, SUBAGENT_RESULT_MAX_CHARS) }
            : {}),
          ...(outcome.error !== undefined ? { error: outcome.error } : {}),
          usage: outcome.usage,
          duration_ms: outcome.durationMs,
          tool_calls: outcome.toolCalls,
          ...(outcome.followups !== undefined && outcome.followups.dropped > 0
            ? { followups_dropped: outcome.followups.dropped }
            : {}),
          ...(outcome.preflight !== undefined ? { preflight: outcome.preflight } : {}),
          ...(control.background ? { background: true } : {}),
        });
      },
    };
  }

  /**
   * Charge one helper-control call to the per-run budget. Returns the honest
   * refusal JSON once the budget is spent (and for every later call), or null
   * when the call may be served.
   */
  private consumeControlCall(tool: string): string | null {
    this.controlCalls += 1;
    if (this.controlCalls <= SUBAGENT_CONTROL_CALL_MAX_PER_RUN) return null;
    return this.controlError(
      tool,
      `helper control budget reached (${SUBAGENT_CONTROL_CALL_MAX_PER_RUN} calls this run)`,
    );
  }

  /** One bounded model-facing control error (never a thrown tool failure). */
  private controlError(tool: string, error: string): string {
    return JSON.stringify({ tool, status: "error", error });
  }

  /**
   * The model-facing `subagent` tool: spawn one isolated helper. Synchronous by
   * default — the call waits for the bounded report and returns it. With
   * `background:true` it returns `{status:"started"}` immediately and the report
   * is only readable through `subagent_report`; the helper is cancelled when
   * this run ends.
   */
  private async runSubagentTool(
    state: CooperationState,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<string> {
    const settings = this.options.subagents;
    if (settings === undefined) {
      return JSON.stringify({
        tool: SUBAGENT_TOOL_NAME,
        status: "error",
        error: "subagent delegation is not enabled on this surface",
      });
    }
    const task = typeof args.task === "string" ? args.task.trim() : "";
    if (task === "") {
      return JSON.stringify({
        tool: SUBAGENT_TOOL_NAME,
        status: "error",
        error: "subagent: `task` must be a non-empty string",
      });
    }
    if (task.length > SUBAGENT_MAX_TASK_CHARS) {
      return JSON.stringify({
        tool: SUBAGENT_TOOL_NAME,
        status: "error",
        error: `subagent: task is too long (${task.length} > ${SUBAGENT_MAX_TASK_CHARS} chars); send a tighter brief`,
      });
    }
    const rawLabel = typeof args.label === "string" ? args.label.trim() : "";
    // An explicit label is normalized to one line like a derived one: the
    // label rides single-row UI frames (list rows, panels), so a model-supplied
    // line break can never multiply a rendered row.
    const explicitLabel = rawLabel.replace(/\s+/g, " ");
    const label = (explicitLabel || deriveSubagentLabel(task)).slice(0, SUBAGENT_MAX_LABEL_CHARS);
    const role: "senior" | "junior" = args.role === "senior" ? "senior" : "junior";
    // Opt-in per call and default false: `background` absent/false keeps the
    // exact synchronous contract (the parent waits for the report).
    const background = args.background === true;
    // Per-call overrides are validated BEFORE any spawn or budget counter,
    // like the task validation above: a bad value is an honest tool error and
    // changes no counter. Only the model/effort may move — the connection is
    // pinned in `buildSubagentProvider` (route/role endpoint, else the run's
    // own config), so an argument can never choose a provider, base URL,
    // API key, wire family or context window.
    let modelOverride: string | undefined;
    if (args.model !== undefined) {
      if (
        typeof args.model !== "string" ||
        args.model.length === 0 ||
        args.model.length > SUBAGENT_MODEL_MAX_CHARS ||
        !SUBAGENT_MODEL_PATTERN.test(args.model)
      ) {
        return JSON.stringify({
          tool: SUBAGENT_TOOL_NAME,
          status: "error",
          error: `subagent: \`model\` must be a non-empty model id of at most ${SUBAGENT_MODEL_MAX_CHARS} chars matching ${SUBAGENT_MODEL_PATTERN.source}`,
        });
      }
      modelOverride = args.model;
    }
    let effortOverride: string | undefined;
    if (args.effort !== undefined) {
      if (
        typeof args.effort !== "string" ||
        args.effort.length > SUBAGENT_EFFORT_MAX_CHARS ||
        !isEffortValue(args.effort)
      ) {
        return JSON.stringify({
          tool: SUBAGENT_TOOL_NAME,
          status: "error",
          error: `subagent: \`effort\` must be a reasoning-effort token of at most ${SUBAGENT_EFFORT_MAX_CHARS} chars (lowercase letters, digits, "_" or "-", e.g. "low", "high")`,
        });
      }
      // Store the normalized token (e.g. "HIGH" -> "high"), like settings do.
      effortOverride = normalizeEffortValue(args.effort) ?? undefined;
    }
    const maxPerRun = settings.maxPerRun ?? SUBAGENT_DEFAULT_MAX_PER_RUN;
    const maxActive = settings.maxActive ?? SUBAGENT_DEFAULT_MAX_ACTIVE;
    if (this.subagentRuns >= maxPerRun) {
      return JSON.stringify({
        tool: SUBAGENT_TOOL_NAME,
        status: "error",
        error: `subagent: per-run limit reached (${maxPerRun}); finish the existing reports instead`,
      });
    }
    if (this.subagentActive >= maxActive) {
      return JSON.stringify({
        tool: SUBAGENT_TOOL_NAME,
        status: "error",
        error: `subagent: too many active helpers (${maxActive}); call list_agents to see what is running (or wait for one to finish), then subagent_report or interrupt_agent`,
      });
    }

    const id = newSubagentId();
    const configured = settings.endpoint;
    const model = this.subagentModel(role, configured, modelOverride);
    const provider =
      settings.providerFactory?.(role) ??
      this.buildSubagentProvider(role, configured, modelOverride, effortOverride);
    const startedAt = Date.now();
    // One control per child. The parent run signal decides whether the parent
    // unwinds; the child's own controller exists so the operator and the Senior
    // can stop this helper without touching the run.
    const control: ChildControl = {
      id,
      runId: settings.runId ?? null,
      label,
      background,
      startedAt,
      role,
      model,
      controller: new AbortController(),
      cancelledBy: null,
      status: "running",
      followups: [],
      delivered: 0,
      dropped: 0,
      contextChars: 0,
      outcome: null,
      reported: false,
      terminalEmitted: false,
      lastActivity: null,
      settled: null,
    };
    const parentSignal = signal;
    settings.controls?.register(this.childControlHandle(control));
    this.subagentRuns += 1;
    this.subagentActive += 1;
    this.childRecords.set(id, control);
    const run = this.runChild(state, { settings, control, task, provider, parentSignal });
    if (!background) {
      // The parent waits for the bounded report, byte-identically to before.
      return run;
    }
    // The parent continues now. The settle promise is kept for the run-end
    // reap (and for the bounded settle grace); a settle failure cannot be
    // returned to a tool call that already answered, so it goes to the
    // provider-warning channel instead of being swallowed.
    control.settled = run.then(
      () => undefined,
      (exc) => {
        if (
          exc instanceof ProviderAbortError ||
          exc instanceof RunBudgetExceededError ||
          exc instanceof RunBudgetUsageError
        ) {
          return; // parent unwind or the fail-closed error recorded by runChild
        }
        const message = exc instanceof Error ? exc.message : String(exc);
        this.options.onProviderWarning?.(`subagent ${id} failed to settle: ${message}`);
      },
    );
    return JSON.stringify({
      tool: SUBAGENT_TOOL_NAME,
      subagent_id: id,
      label,
      role,
      model,
      status: "started",
      background: true,
      note: SUBAGENT_BACKGROUND_NOTE,
    });
  }

  /**
   * Start, await, persist and report one child. Validation errors and child
   * failures are returned as a JSON tool result (the parent model can react);
   * an aborted parent signal is re-thrown after the child settles so the parent
   * unwinds through the shared cancellation path. A child-scoped interrupt
   * cancels only this child: the parent tool result is an honest `cancelled`
   * payload and the parent run keeps going.
   *
   * Shared by the synchronous path (which awaits it) and the opt-in background
   * path (which keeps the promise on the control and returns `started`), so
   * both produce the same events, child-log rows and payload bytes.
   */
  private async runChild(
    state: CooperationState,
    params: {
      settings: SubagentSettings;
      control: ChildControl;
      task: string;
      provider: Provider;
      parentSignal: AbortSignal | undefined;
    },
  ): Promise<string> {
    const { settings, control, task, provider, parentSignal } = params;
    const { id, label, background, startedAt, role, model } = control;
    const childSignal =
      parentSignal === undefined
        ? control.controller.signal
        : AbortSignal.any([parentSignal, control.controller.signal]);
    let storeFailed = false;
    try {
      const providerKind = this.subagentProviderKind(settings, role);
      settings.store.begin({
        id,
        parent_session: settings.parentSession,
        label,
        role,
        model,
        task,
        started_at: startedAt,
        ...(background ? { background: true } : {}),
        ...(providerKind !== null ? { provider_kind: providerKind } : {}),
      });
    } catch (exc) {
      storeFailed = true;
      this.subagentWarnings.push(
        `subagent transcript store failed for ${id}: ${exc instanceof Error ? exc.message : String(exc)}; continuing without persistence`,
      );
    }
    // Approval rows ride the same child log. One failed append disables them
    // for this child and records one warning: a broken child store never
    // fails the child.
    let approvalRows = !storeFailed;
    const bounded = (value: string | undefined, limit: number): string | undefined =>
      value !== undefined && value !== "" ? value.slice(0, limit) : undefined;
    const appendApproval = (
      status: SubagentApprovalStatus,
      request: ApprovalRequest,
    ): void => {
      if (!approvalRows) return;
      const target = bounded(request.target, SUBAGENT_APPROVAL_TARGET_MAX_CHARS);
      const command = bounded(request.command, SUBAGENT_APPROVAL_COMMAND_MAX_CHARS);
      const reason = bounded(request.reason, SUBAGENT_APPROVAL_REASON_MAX_CHARS);
      try {
        settings.store.append(id, {
          type: "approval",
          status,
          action: bounded(request.action, SUBAGENT_APPROVAL_ACTION_MAX_CHARS) ?? "",
          ...(target !== undefined ? { target } : {}),
          ...(command !== undefined ? { command } : {}),
          ...(reason !== undefined ? { reason } : {}),
          at: Date.now(),
        });
      } catch (exc) {
        approvalRows = false;
        this.subagentWarnings.push(
          `subagent approval store failed for ${id}: ${exc instanceof Error ? exc.message : String(exc)}; continuing without approval persistence`,
        );
      }
    };
    // The child view snapshots the run's permission policy and routes every
    // parked mutation to the parent run's broker, tagged with this child. The
    // child signal lets an operator interrupt withdraw a parked wait; the
    // parent run signal keeps its own (denyAll) path.
    const childWorkspace: Workspace | null = this.options.workspace
      ? this.options.workspace.childView(
          { id, label, signal: childSignal },
          {
            onRequest: (request) => appendApproval("pending", request),
            onResolved: (request, decision) =>
              appendApproval(
                childSignal.aborted
                  ? "cancelled"
                  : decision === Decision.ALLOW
                    ? "allowed"
                    : "denied",
                request,
              ),
          },
        )
      : null;
    const tools = this.subagentToolSet(state, role, childWorkspace);
    const childTools = provider.chatWithTools === undefined ? [] : tools;
    const systemPrompt = assembleSystemPrompt(SUBAGENT_SYSTEM_PROMPT, childTools, "subagent", {
      role,
      ...(this.instructionBlock !== "" ? { instructions: this.instructionBlock } : {}),
    }).text;
    this.emitRuntime({
      type: "subagent_started",
      subagent_id: id,
      label,
      role,
      model,
      task: clipText(sanitizeOutput(task), 500),
      started_at: startedAt,
      ...(background ? { background: true } : {}),
    });

    // Follow-ups are drained by the runner at its between-step seam (step >= 1
    // only); the queue stays on this control and a broken drain disables
    // further drains with one warning, never a child failure.
    let followUpsFailed = false;
    const takeFollowUps = (): SubagentFollowUp[] => {
      if (followUpsFailed) return [];
      try {
        return control.followups.splice(0);
      } catch (exc) {
        followUpsFailed = true;
        this.subagentWarnings.push(
          `subagent follow-up drain failed for ${id}: ${exc instanceof Error ? exc.message : String(exc)}; continuing without follow-ups`,
        );
        return [];
      }
    };
    // Any follow-up still queued when the child settles was never delivered;
    // it is counted as dropped so no acceptance stays silently unaccounted.
    const settleFollowUps = (): { delivered: number; dropped: number } | undefined => {
      control.dropped += control.followups.length;
      control.followups.length = 0;
      return control.delivered + control.dropped > 0
        ? { delivered: control.delivered, dropped: control.dropped }
        : undefined;
    };

    const contextWindow = resolveSubagentContextWindow(
      settings.endpoint?.contextWindow,
      this.options.endpoints?.[role]?.contextWindow,
      this.cfg.contextWindow,
    );
    try {
      const target: ProviderCallTarget = {
        provider,
        overrides: this.helperBudgetConfig(state, role, model, provider),
        helper: true,
      };
      const result = await runSubagent({
        id,
        task,
        role,
        provider,
        measureCall: (messages, tools, call) =>
          this.measureProviderCall(
            state,
            role,
            "subagent",
            undefined,
            target,
            (options) => call({ chat: options, toolChat: { ...options } }),
            messages,
            tools,
          ),
        tools: childTools,
        systemPrompt,
        signal: childSignal,
        contextWindow,
        maxTokens: maxTokensForRole(this.cfg, role),
        thinkingBudgetTokens: thinkingBudgetForRole(this.cfg, role),
        takeFollowUps,
        onContextChars: (chars) => {
          control.contextChars = chars;
        },
        ...(storeFailed
          ? {}
          : {
              onTranscript: (entry: SubagentTranscriptEntry) => settings.store.append(id, entry),
            }),
        onEvent: (event) => {
          if (event.kind === "message") {
            control.lastActivity = "message";
            this.emitRuntime({
              type: "subagent_activity",
              subagent_id: id,
              label,
              activity: "message",
              text: clipBlock(sanitizeOutput(event.text), 1_000),
            });
          } else if (event.kind === "tool") {
            control.lastActivity = clipText(`${event.tool} ${event.status}`, 120);
            this.emitRuntime({
              type: "subagent_activity",
              subagent_id: id,
              label,
              activity: "tool",
              tool: event.tool,
              status: event.status,
              ...(event.args !== undefined ? { args: clipArgs(event.args) } : {}),
              ...(event.result !== undefined
                ? { result: clipBlock(sanitizeOutput(event.result), 500) }
                : {}),
            });
          } else {
            control.lastActivity = clipText(event.status, 120);
            this.emitRuntime({
              type: "subagent_activity",
              subagent_id: id,
              label,
              activity: "status",
              status: event.status,
            });
          }
        },
      });
      const endedAt = Date.now();
      const preflight = normalizeSubagentPreflight(result.preflight);
      control.delivered += result.followups?.delivered ?? 0;
      control.dropped += result.followups?.dropped ?? 0;
      const followups = settleFollowUps();
      const report = result.text.slice(0, SUBAGENT_RESULT_MAX_CHARS);
      // A child interrupt always settles `cancelled` with the honest cause,
      // even when the abort landed between the last provider step and the loop
      // exit (there the runner still reports a step-budget failure). A child
      // that really produced its report keeps `completed` — an interrupt that
      // lost the race is not retroactively applied.
      const outcomeStatus: Exclude<SubagentStatus, "running"> =
        result.status !== "completed" && control.cancelledBy !== null
          ? "cancelled"
          : result.status;
      const cancelledBy: SubagentCancelledBy | undefined =
        outcomeStatus === "cancelled"
          ? (control.cancelledBy ??
            (parentSignal?.aborted === true ? "parent_run" : undefined))
          : undefined;
      const outcomeError =
        cancelledBy === "operator"
          ? "interrupted by the operator"
          : cancelledBy === "senior"
            ? "interrupted by the Senior"
            : cancelledBy === "parent_run" && parentSignal?.aborted !== true
              ? "cancelled when the parent run ended"
              : result.error;
      control.status = outcomeStatus;
      // Kept for the rest of the run: `subagent_report` reads it after settle.
      const outcome: SubagentOutcome = {
        status: outcomeStatus,
        report,
        ...(outcomeError !== undefined ? { error: sanitizeOutput(outcomeError) } : {}),
        usage: result.usage,
        durationMs: result.durationMs,
        toolCalls: result.toolCalls,
        ...(followups !== undefined ? { followups } : {}),
        ...(preflight !== null ? { preflight } : {}),
      };
      control.outcome = outcome;
      if (!storeFailed) {
        try {
          settings.store.finish(id, {
            status: outcomeStatus,
            ended_at: endedAt,
            ...(outcomeStatus === "completed" ? { result: report } : {}),
            ...(outcomeError !== undefined ? { error: sanitizeOutput(outcomeError) } : {}),
            ...(cancelledBy !== undefined ? { cancelled_by: cancelledBy } : {}),
            ...(followups !== undefined ? { followups } : {}),
            ...(preflight !== null ? { preflight } : {}),
            usage: result.usage,
          });
        } catch (exc) {
          this.subagentWarnings.push(
            `subagent transcript store finish failed for ${id}: ${exc instanceof Error ? exc.message : String(exc)}`,
          );
        }
      }
      this.emitChildCompleted(control, {
        type: "subagent_completed",
        subagent_id: id,
        label,
        status: outcomeStatus,
        ...(outcomeStatus === "completed" ? { result: clipBlock(report, 2_000) } : {}),
        ...(outcomeError !== undefined ? { error: sanitizeOutput(outcomeError) } : {}),
        ...(cancelledBy !== undefined ? { cancelled_by: cancelledBy } : {}),
        usage: { ...result.usage },
        duration_ms: result.durationMs,
        ended_at: endedAt,
        ...(preflight !== null ? { preflight } : {}),
      });
      const payload = {
        tool: SUBAGENT_TOOL_NAME,
        subagent_id: id,
        label,
        role,
        model,
        status: outcomeStatus,
        ...(outcomeStatus === "completed"
          ? { report: report.slice(0, SUBAGENT_RESULT_MAX_CHARS) }
          : {}),
        ...(outcomeError !== undefined ? { error: sanitizeOutput(outcomeError) } : {}),
        usage: result.usage,
        duration_ms: result.durationMs,
        tool_calls: result.toolCalls,
        ...(followups !== undefined ? { followups } : {}),
        ...(preflight !== null ? { preflight } : {}),
      };
      // Only the PARENT signal unwinds the parent run; a child interrupt must
      // leave the parent's next step running (R1).
      if (parentSignal?.aborted) throw new ProviderAbortError();
      return JSON.stringify(payload);
    } catch (exc) {
      if (
        exc instanceof RunBudgetExceededError ||
        exc instanceof RunBudgetUsageError
      ) {
        state.backgroundFailure ??= exc;
        throw exc;
      }
      if (exc instanceof ProviderAbortError) throw exc;
      const message = exc instanceof Error ? exc.message : String(exc);
      const endedAt = Date.now();
      control.status = "failed";
      // Unexpected unwind: queued follow-ups are undelivered and counted.
      const followups = settleFollowUps();
      control.outcome = {
        status: "failed",
        report: "",
        error: message,
        usage: emptyUsage(),
        durationMs: Math.max(0, endedAt - startedAt),
        toolCalls: 0,
        ...(followups !== undefined ? { followups } : {}),
      };
      if (!storeFailed) {
        try {
          settings.store.finish(id, {
            status: "failed",
            ended_at: endedAt,
            error: message,
            ...(followups !== undefined ? { followups } : {}),
          });
        } catch {
          // the warning was already recorded on begin failure; never mask the child error
        }
      }
      this.emitChildCompleted(control, {
        type: "subagent_completed",
        subagent_id: id,
        label,
        status: "failed",
        error: clipBlock(message, 2_000),
        duration_ms: Math.max(0, endedAt - startedAt),
        ended_at: endedAt,
      });
      return JSON.stringify({
        tool: SUBAGENT_TOOL_NAME,
        subagent_id: id,
        label,
        role,
        model,
        status: "failed",
        error: message,
        ...(followups !== undefined ? { followups } : {}),
      });
    } finally {
      // Release the control on every settle path (including a parent unwind):
      // a route can never poke a dead child, and the server registry is balanced.
      if (control.status === "running") control.status = "cancelled";
      // The active budget is decremented first, and the embedder-supplied sink
      // is fail-soft: a throwing `release` must never mask the child's real
      // outcome (or leave `subagentActive` leaked for the rest of the run).
      this.subagentActive -= 1;
      try {
        settings.controls?.release(id);
      } catch {
        // a broken control sink never masks the child's result/error
      }
    }
  }

  /**
   * Emit the ONE terminal `subagent_completed` event for a child. Guarded by
   * `control.terminalEmitted`, so the run-end reap cannot double-emit when the
   * child settles inside the shutdown grace: one resolution per child.
   */
  private emitChildCompleted(control: ChildControl, event: SubagentCompletedEvent): void {
    if (control.terminalEmitted) return;
    control.terminalEmitted = true;
    this.emitRuntime(event);
  }

  /**
   * Run-end cancellation (slice B): abort every still-running background child,
   * wait at most {@link SUBAGENT_SHUTDOWN_GRACE_MS} for the children to settle
   * (their own terminal event then lands before the caller's `run_end`), and
   * emit one honest cancelled/`parent_run` event for a child still unwinding
   * past the grace — the event must precede `run_end` even then, and the child
   * keeps settling in-process (its `end` row is still written). A synchronous
   * child is inside its tool call and is already settled here.
   *
   * Called from `run()`'s terminal `finally`, so every terminal path (completed,
   * cancelled, thrown) reaps. Fail-soft: a reap never blocks the session
   * release.
   */
  private throwBackgroundFailure(state: CooperationState): void {
    if (state.backgroundFailure !== undefined) throw state.backgroundFailure;
  }

  /** A budgeted result must include every helper attempt admitted before run end. */
  private async reapBudgetedChildren(state: CooperationState): Promise<void> {
    if (state.budget === null) return;
    try {
      await this.reapBackgroundChildren();
    } catch {
      // Matches the terminal reap: accounting never blocks session release.
    }
  }

  private async reapBackgroundChildren(): Promise<void> {
    const pending: ChildControl[] = [];
    for (const control of this.childRecords.values()) {
      if (!control.background || control.status !== "running") continue;
      this.interruptChild(control, "parent_run");
      pending.push(control);
    }
    if (pending.length === 0) return;
    // The grace timer stays referenced: an unref'd timer lets an otherwise idle
    // event loop (a test runner, a CLI exiting) resolve the pending race as
    // "still pending" instead of enforcing the grace, so the bounded wait would
    // never land on Node 22. It is cleared as soon as the race settles, so a
    // settled reap never keeps the process alive past the intended grace.
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled(pending.map((control) => control.settled ?? Promise.resolve())),
        new Promise<void>((resolve) => {
          graceTimer = setTimeout(resolve, SUBAGENT_SHUTDOWN_GRACE_MS);
        }),
      ]);
    } finally {
      if (graceTimer !== undefined) clearTimeout(graceTimer);
    }
    const endedAt = Date.now();
    for (const control of pending) {
      if (control.status !== "running") continue;
      control.status = "cancelled";
      control.cancelledBy = "parent_run";
      control.outcome ??= {
        status: "cancelled",
        report: "",
        error: "cancelled when the parent run ended",
        usage: emptyUsage(),
        durationMs: Math.max(0, endedAt - control.startedAt),
        toolCalls: 0,
      };
      this.emitChildCompleted(control, {
        type: "subagent_completed",
        subagent_id: control.id,
        label: control.label,
        status: "cancelled",
        error: "cancelled when the parent run ended",
        cancelled_by: "parent_run",
        duration_ms: Math.max(0, endedAt - control.startedAt),
        ended_at: endedAt,
      });
    }
  }

  /**
   * Bound one model-facing tool result through the optional spill store.
   * Small results pass through untouched. Over-budget plain text is saved in
   * full and replaced by a bounded preview + marker. Storage failure is
   * fail-soft: the existing clipping marker is used instead, and one warning
   * is recorded for `result.warnings`. `spill_read` output is never re-spilled
   * (it is already bounded); model-controlled marker text never bypasses bounds.
   */
  private async spillToolResult(
    state: CooperationState,
    toolName: string,
    callId: string | undefined,
    result: string,
  ): Promise<string> {
    const store = this.spillStore;
    const settings = this.options.spill;
    if (store === null || settings === undefined) return result;
    if (toolName === SPILL_READ_TOOL_NAME) return result;
    if (result.length <= spillInlineBudget(settings)) return result;
    try {
      const preview = await spillPreview(
        result,
        store,
        {
          session: this.sessionId(state.ctx),
          tool: toolName,
          ...(callId !== undefined ? { callId } : {}),
          label: "result",
        },
        {
          ...(settings.maxInlineChars !== undefined
            ? { maxInlineChars: settings.maxInlineChars }
            : {}),
          ...(settings.maxReadChars !== undefined ? { maxReadChars: settings.maxReadChars } : {}),
        },
      );
      return preview.text;
    } catch (exc) {
      const detail = exc instanceof Error ? exc.message : String(exc);
      this.spillWarnings.push(
        `tool output spill failed for ${toolName}: ${detail}; using the clipped output`,
      );
      return boundOutput(result, spillInlineBudget(settings)).text;
    }
  }

  /**
   * Authorize one external mutation after hook argument rewriting. Workspace
   * tools never enter this seam: `Workspace`/`PermissionManager` remains their
   * single approval owner. Only an explicit normalized allow authorizes the
   * call; an absent broker, cancellation, any other answer, or a broker error
   * denies without execution.
   */
  private async externalToolDenial(
    tool: Tool,
    args: Record<string, unknown>,
    actor: string,
  ): Promise<string | undefined> {
    const name = clipText(tool.name, EXTERNAL_APPROVAL_TOOL_CHARS) || "(unnamed tool)";
    const broker = this.options.approvals;
    if (broker === undefined) {
      return `external tool ${name} denied: no operator approval broker is configured`;
    }
    const signal = this.options.signal;
    if (signal?.aborted) {
      return `external tool ${name} denied: the run was cancelled before approval`;
    }

    const boundedArgs = boundedExternalApprovalArgs(args);
    const request: ApprovalRequest = {
      kind: "approval",
      action: Action.WRITE,
      target: name,
      boundary: "external",
      // `reason` is the operator-visible field in the existing approval UI;
      // context is retained for brokers that inspect the structured request.
      reason: `${actor} requests external mutation with tool ${name}; post-hook arguments: ${JSON.stringify(boundedArgs)}`,
      context: { tool: name, actor, args: boundedArgs },
    };
    let answer: Decision | string;
    let onAbort: (() => void) | undefined;
    const cancelled = signal === undefined
      ? null
      : new Promise<Decision>((resolve) => {
          onAbort = () => resolve(Decision.DENY);
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) onAbort();
        });
    try {
      const approval = Promise.resolve().then(() => broker.approve(request));
      answer = await (cancelled === null ? approval : Promise.race([approval, cancelled]));
    } catch {
      return `external tool ${name} denied: operator approval failed`;
    } finally {
      if (signal !== undefined && onAbort !== undefined) {
        signal.removeEventListener("abort", onAbort);
      }
    }
    if (signal?.aborted) {
      return `external tool ${name} denied: the run was cancelled before approval completed`;
    }
    if (normalizeDecision(answer) !== Decision.ALLOW) {
      return `external tool ${name} denied: the operator did not allow this mutation`;
    }
    return undefined;
  }

  /**
   * Run one tool call, emitting compact started/completed runtime events.
   *
   * Plugin hooks bracket the execution: `before_tool_call` runs first (it may
   * rewrite `args` in place — the rewritten arguments are what the tool and
   * the `tool_started` event carry — or deny the call, which emits a
   * `blocked` completion and returns the denial text as the tool result).
   * External mutations then require an explicit operator allow on the rewritten
   * arguments; a denial emits the normal `denied` completion and never reaches
   * `execute`. `after_tool_call` runs after an authorized tool returned and may
   * rewrite `result` before it is compacted and reported. Both hook dispatches
   * are fail-soft.
   *
   * Workspace mutations also carry the approval-deny repeat cap: once the
   * operator has denied the same `(action, target)` pair `APPROVAL_DENY_LIMIT`
   * times, the next identical call is auto-denied here, before the workspace
   * reaches its PermissionManager broker. The result reuses the workspace's
   * `status: "denied"` representation (plus `auto_denied: true` and an
   * explanatory error), so consumers need no new status.
   */
  private async invokeTool(
    state: CooperationState,
    tool: Tool,
    call: { id?: string; name: string; args: Record<string, unknown> },
    actor: string,
  ): Promise<string> {
    const role: HookRole = actor === "senior" ? "senior" : "junior";
    const args = { ...call.args };
    const callId = call.id;
    const argsText = JSON.stringify(clipArgs(args));
    // stream ordering: the attempt is reported before the hook can veto it,
    // mirroring `tool_started` on the runtime channel
    this.emitStream({
      type: "tool_call",
      role,
      tool: call.name,
      at: nowIso(),
      ...(callId !== undefined ? { callId } : {}),
      args: argsText,
    });
    const denial =
      this.options.hooks === undefined
        ? undefined
        : await this.beforeToolDenial(this.options.hooks, role, call.name, args);
    this.emitRuntime({ type: "tool_started", tool: call.name, args: clipArgs(args), actor });
    if (denial !== undefined) {
      this.emitRuntime({ type: "tool_completed", tool: call.name, status: "blocked", result: denial, actor });
      this.emitStream({ type: "tool_result", role, tool: call.name, status: "blocked", at: nowIso(), callId });
      return denial;
    }
    if (effectiveToolMutability(tool) === "external") {
      const externalDenial = await this.externalToolDenial(tool, args, actor);
      if (externalDenial !== undefined) {
        const result = JSON.stringify({
          tool: clipText(call.name, EXTERNAL_APPROVAL_TOOL_CHARS),
          status: "denied",
          error: externalDenial,
        });
        this.emitRuntime({
          type: "tool_completed",
          tool: call.name,
          status: "denied",
          result: compactToolResult(result),
          actor,
        });
        this.emitStream({
          type: "tool_result",
          role,
          tool: call.name,
          status: streamToolStatus("denied"),
          at: nowIso(),
          callId,
          result,
        });
        return result;
      }
    }
    const pair =
      this.options.workspace !== undefined && effectiveToolMutability(tool) === "workspace"
        ? approvalPair(call.name, args)
        : null;
    if (pair !== null && (state.approvalDenials.get(pair.key) ?? 0) >= APPROVAL_DENY_LIMIT) {
      const denied: Record<string, unknown> = {
        tool: pair.record,
        status: "denied",
        auto_denied: true,
        error:
          `permission auto-denied: the operator already denied this ${pair.action} ` +
          `${APPROVAL_DENY_LIMIT} times; identical requests are no longer sent for approval`,
      };
      if (pair.action === "shell") denied.command = pair.command;
      else denied.path = pair.target;
      const text = JSON.stringify(denied);
      this.emitRuntime({
        type: "tool_completed",
        tool: call.name,
        status: "denied",
        result: compactToolResult(text),
        actor,
      });
      this.emitStream({
        type: "tool_result",
        role,
        tool: call.name,
        status: streamToolStatus("denied"),
        at: nowIso(),
        callId,
      });
      return text;
    }
    let result: string;
    let status = "ok";
    try {
      result = String(await tool.execute(args, this.options.signal));
    } catch (exc) {
      if (
        exc instanceof RunBudgetExceededError ||
        exc instanceof RunBudgetUsageError
      ) {
        throw exc;
      }
      result = `tool error: ${exc instanceof Error ? exc.message : String(exc)}`;
      status = "error";
    }
    if (this.options.hooks !== undefined) {
      const event = { role, tool: call.name, args, result };
      await dispatchHook(this.options.hooks, "after_tool_call", event);
      result = event.result === undefined ? "" : String(event.result);
    }
    const compact = compactToolResult(result);
    if (compact !== null && typeof compact === "object" && !Array.isArray(compact)) {
      const record = compact as Record<string, unknown>;
      if (record.status) status = String(record.status);
    }
    if (pair !== null && status === "denied") {
      state.approvalDenials.set(pair.key, (state.approvalDenials.get(pair.key) ?? 0) + 1);
    }
    // The model-facing result is the bounded spill preview (or the original
    // text when small / spill disabled). The compact event copy stays small.
    const modelResult = await this.spillToolResult(state, call.name, callId, result);
    const compactModel = compactToolResult(modelResult);
    this.emitRuntime({
      type: "tool_completed",
      tool: call.name,
      status,
      result: compactModel,
      actor,
    });
    this.emitStream({
      type: "tool_result",
      role,
      tool: call.name,
      status: streamToolStatus(status),
      at: nowIso(),
      callId,
      result:
        typeof compactModel === "string" ? compactModel : JSON.stringify(compactModel),
    });
    return modelResult;
  }

  /**
   * The deny reason from a `before_tool_call` dispatch, if any. The event's
   * deny is already monotonic inside `dispatchHook`; this just reads it back.
   */
  private async beforeToolDenial(
    registry: HookRegistry,
    role: HookRole,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<string | undefined> {
    const event = { role, tool: toolName, args };
    const outcome = await dispatchHook(registry, "before_tool_call", event);
    return outcome.deny;
  }

  /**
   * Bounded tool loop shared by the junior's deliverable, the senior's
   * verification and the consult-mode read-only nodes: model → tool calls →
   * tool results, at most `maxIterations` rounds. Evidence lines (clipped,
   * deduped) are collected for the payload. `rebuild` rebuilds the opening
   * system+transcript messages after an overflow compaction, so the retry does
   * not resend the oversized request. `auditKind` names the node in the prompt
   * audit trail; `wireKind` is the `responseKind` handed to the provider (the
   * work loops pass `"deliverable"`; the consult loops pass their own node
   * kind so mock/scripted providers can vary the reply shape). `formatKind`
   * names the reply-format block appended to the request tail and defaults to
   * `wireKind`; the senior verify loop keeps `"deliverable"` on the wire (its
   * historical response kind) while passing `"verify"` here, so a rebuild adds
   * no payload example.
   *
   * Returns the model's FINAL reply text (the response without tool calls),
   * the tool conversation built so far (the repair pass needs it), and the
   * evidence lines. Note the final reply used to be read off the last
   * conversation message — the last tool result, or the prompt itself — which
   * discarded the model's structured answer whenever a tool ran.
   */
  private async toolLoop(
    state: CooperationState,
    role: "senior" | "junior",
    auditKind: string,
    tools: Tool[],
    messages: ChatMessage[],
    maxIterations: number,
    rebuild: () => ChatMessage[],
    wireKind = "deliverable",
    formatKind = wireKind,
  ): Promise<{ evidence: string[]; text: string; messages: ChatMessage[] }> {
    const provider = this.providers[role];
    const chatWithTools = provider.chatWithTools?.bind(provider);
    if (!chatWithTools) {
      throw new Error(`provider for ${role} does not support tools`);
    }
    const toolMap = new Map(tools.map((tool) => [tool.name, tool]));
    const evidence: string[] = [];
    // One advisory chain per tool loop: the next node (or a new user message
    // drained below) starts fresh, so repetition across nodes is never a loop.
    const repeatGuard =
      this.options.repeatToolGuard === false
        ? null
        : new RepeatToolGuard(this.options.repeatToolGuard ?? {});
    // The streaming seam as the plain path: each loop round is one provider
    // call, so it gets its own token sinks AND its own reasoning capture.
    const baseOptions = { responseKind: wireKind, signal: this.options.signal };
    let text = "";
    for (let i = 0; i < maxIterations; i++) {
      this.checkCancel();
      // Mid-run steering is also drained at every tool-loop iteration: a text
      // that arrived while this node works must reach the NEXT request of the
      // in-flight conversation. The opening system+user pair is RE-RENDERED
      // from the shared context (the drained steer now rides the transcript)
      // while the tool turns are preserved. Deliberately not a second user
      // turn: consecutive user roles are legal on the OpenAI wire but would be
      // a malformed request for Anthropic (alternating turns) and Google
      // (alternating contents), and the model reads the canonical rendered
      // transcript anyway — the same text every later node call sees.
      const steered = this.drainSteering(state);
      if (steered.length > 0) {
        repeatGuard?.reset();
        messages = withReplyFormat([...rebuild(), ...messages.slice(2)], formatKind);
      }
      let response: ToolChatResponse;
      const capture = this.reasoningCapture(role, auditKind);
      const callOptions =
        capture.options === undefined ? baseOptions : { ...baseOptions, ...capture.options };
      try {
        const audit = this.auditPrompt(state, role, auditKind, messages, tools);
        try {
          response = await this.measureProviderCall(
            state,
            role,
            auditKind,
            audit,
            { provider },
            (options) => chatWithTools(messages, tools, mergeChatOptions(callOptions, options)),
            messages,
            tools,
          );
        } catch (err) {
          if (!(err instanceof ProviderContextOverflowError)) throw err;
          if (!(await this.compactAfterOverflow(state))) throw err;
          messages = withReplyFormat(rebuild(), formatKind);
          const retryAudit = this.auditPrompt(state, role, auditKind, messages, tools);
          response = await this.measureProviderCall(
            state,
            role,
            auditKind,
            retryAudit,
            { provider },
            (options) => chatWithTools(messages, tools, mergeChatOptions(callOptions, options)),
            messages,
            tools,
          );
        }
      } finally {
        capture.finish();
      }
      if (response.toolCalls.length === 0) {
        text = response.content;
        break;
      }
      // Carry the adapter's signed extended-thinking blocks onto the assistant
      // turn so the NEXT tool-loop request can echo them verbatim (Anthropic
      // rejects a tool loop whose signed thinking was dropped). Only the
      // Anthropic adapter populates the field; every other adapter leaves it
      // undefined and its request bytes are unchanged. Internal only — never
      // rendered or persisted in the shared context/protocol.
      messages.push({
        role: "assistant",
        content: response.content,
        toolCalls: response.toolCalls,
        ...(response.thinkingBlocks !== undefined && response.thinkingBlocks.length > 0
          ? { thinkingBlocks: response.thinkingBlocks }
          : {}),
      });
      for (const call of response.toolCalls) {
        // Advisory guard: every ATTEMPT advances the chain, including an
        // unknown tool or a call the hook/approval path denies. The reminder
        // rides only the model-facing result below; runtime/stream records and
        // protocol envelopes keep the tool's own compact result.
        const observation = repeatGuard?.observe(call.name, call.args);
        const tool =
          toolMap.get(call.name) ??
          (call.name === SPILL_READ_TOOL_NAME && this.spillStore !== null
            ? this.spillReadTool()
            : undefined);
        let result: string;
        if (!tool) {
          result = `unknown tool: ${call.name}`;
          // a call the model invented is still an attempt: pair it on the stream
          this.emitStream({ type: "tool_call", role, tool: call.name, at: nowIso(), callId: call.id, args: JSON.stringify(clipArgs(call.args)) });
          this.emitRuntime({ type: "tool_completed", tool: call.name, status: "error", result, actor: role });
          this.emitStream({ type: "tool_result", role, tool: call.name, status: "error", at: nowIso(), callId: call.id, result });
        } else {
          result = await this.invokeTool(state, tool, call, role);
          const line = toolEvidenceLine(compactToolResult(result), call.name);
          if (!evidence.includes(line)) evidence.push(line);
        }
        const modelResult =
          observation?.reminder === undefined
            ? result
            : result === ""
              ? observation.reminder
              : `${result}\n\n${observation.reminder}`;
        messages.push({ role: "tool", content: modelResult, toolCallId: call.id });
      }
    }
    return { evidence, text, messages };
  }

  // -- consult-mode read-only tool nodes --------------------------------------

  /**
   * Answer one structured consult-mode node. With a non-empty read-only belt
   * and a tool-capable provider the model may call tools before emitting the
   * structured reply; otherwise this is exactly the pre-tools plain `ask`
   * path — no belt on the wire, no extra provider calls and the same
   * `## Available tools` ("You have no tools…") prompt section, so a
   * tool-less configuration sends byte-identical requests.
   */
  private async consultNode(
    state: CooperationState,
    role: "senior" | "junior",
    kind: string,
    directive = "",
  ): Promise<Record<string, unknown>> {
    const tools = this.consultToolSet(state, role);
    // spill_read (and the display-only plan tool) alone do not justify a tool
    // loop: a tool-less consult run keeps its exact plain request path.
    if (!this.hasTaskTools(tools) || !this.offersTools(role, tools)) {
      return this.ask(state, role, kind, directive);
    }
    return (await this.consultWithTools(state, role, kind, tools, directive)).payload;
  }

  /**
   * The consult-mode tool loop: the shared bounded `toolLoop` over the role's
   * read-only belt, then that node's structured reply. The structured reply
   * keeps the ordinary ONE repair re-ask — the repair request resends the tool
   * conversation with the bad reply as an assistant turn, so a prose answer
   * after a tool round repairs exactly like the work-mode deliverable does.
   * Tool activity rides the existing runtime/stream events; no protocol
   * envelope, event type or prompt-file byte changes.
   */
  private async consultWithTools(
    state: CooperationState,
    role: "senior" | "junior",
    kind: string,
    tools: Tool[],
    directive = "",
  ): Promise<{ payload: Record<string, unknown>; evidence: string[] }> {
    const build = (): ChatMessage[] => {
      const messages = state.ctx.renderForRole(role, this.systemPrompt(role, tools, kind));
      if (directive !== "") {
        // The directive rides BEFORE the reply-format block so an overflow
        // rebuild re-applying withReplyFormat sees a clean trailing block.
        const last = messages[messages.length - 1]!;
        messages[messages.length - 1] = { ...last, content: last.content + directive };
      }
      return withReplyFormat(messages, kind);
    };
    const { evidence, text, messages } = await this.toolLoop(
      state,
      role,
      kind,
      tools,
      build(),
      MAX_CONSULT_TOOL_ITERATIONS,
      build,
      kind,
    );
    const reply = await this.structuredReply(
      state,
      role,
      kind,
      messages,
      String(text),
      this.lastErrors,
      // A repair overflow retry must re-render the compacted shared context,
      // not resend this stale oversized tool conversation.
      build,
    );
    return {
      payload: sanitizePayload(kind, reply.payload, reply.text, taskOf(state.ctx)),
      evidence,
    };
  }

  // -- executable acceptance gate --------------------------------------------

  private acceptanceGateConfigured(): boolean {
    return (
      this.options.workspace !== undefined ||
      this.options.acceptanceVerifier !== undefined ||
      this.options.requireAcceptanceVerification === true
    );
  }

  private acceptanceGateActive(state: CooperationState): boolean {
    return state.mode === "work" && this.acceptanceGateConfigured();
  }

  private acceptancePassed(state: CooperationState): boolean {
    return (
      this.acceptanceGateActive(state) &&
      state.acceptanceReport?.status === "passed" &&
      state.acceptanceRevision === state.deliverableRevision
    );
  }

  /** Optional result field; omitted entirely on legacy/no-work runs. */
  private acceptanceResultField(state: CooperationState): { acceptance?: AcceptanceReport } {
    if (!this.acceptanceGateActive(state)) return {};
    if (state.acceptanceReport !== undefined) {
      return { acceptance: cloneAcceptanceReport(state.acceptanceReport) };
    }
    const reason = "acceptance verification did not complete";
    return {
      acceptance: {
        status: "unverified",
        checks: state.acceptanceCriteria.map((_, criterionIndex) => ({
          criterionIndex,
          status: "unverified",
          evidence: reason,
        })),
        cause: "incomplete",
        reason,
      },
    };
  }

  private latestDeliverable(state: CooperationState): Record<string, unknown> | undefined {
    for (let i = state.ctx.events.length - 1; i >= 0; i -= 1) {
      const event = state.ctx.events[i]!;
      if (event.kind === "deliverable") return event.payload;
    }
    return undefined;
  }

  /** Protocol payloads are JSON-safe; copy before crossing the callback boundary. */
  private acceptancePayloadCopy(payload: Record<string, unknown>): Record<string, unknown> {
    return JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
  }

  /**
   * Verify the current work deliverable exactly once. The revision guard is
   * defense in depth for the graph; review/decision never invoke the verifier.
   */
  private async acceptanceVerify(state: CooperationState): Promise<NodeResult> {
    const revision = state.deliverableRevision;
    if (state.acceptanceVerifiedRevisions.has(revision)) {
      return this.routeAfterAcceptance(state);
    }
    state.acceptanceVerifiedRevisions.add(revision);

    const deliverable = this.latestDeliverable(state);
    let execution: Awaited<ReturnType<typeof executeAcceptanceVerifier>>;
    if (deliverable === undefined) {
      execution = {
        report: normalizeAcceptanceReport(
          { status: "failed", checks: [], reason: "work deliverable is missing" },
          state.acceptanceCriteria,
        ),
        cancelled: false,
      };
    } else {
      const input: Omit<AcceptanceVerifierInput, "signal"> = {
        task: state.task,
        criteria: [...state.acceptanceCriteria],
        delegation: this.acceptancePayloadCopy(state.acceptanceDelegation),
        deliverable: this.acceptancePayloadCopy(deliverable),
        workspace: this.options.workspace,
      };
      execution = await executeAcceptanceVerifier(
        this.options.acceptanceVerifier,
        input,
        resolveAcceptanceTimeoutMs(this.options.acceptanceTimeoutMs),
        this.options.signal,
      );
    }

    state.acceptanceReport = execution.report;
    state.acceptanceRevision = revision;
    this.emitRuntime({
      type: "acceptance_completed",
      deliverable_revision: revision,
      round: state.rounds,
      ...acceptanceEventProjection(execution.report),
    });
    if (execution.cancelled) throw new ProviderAbortError();
    return this.routeAfterAcceptance(state);
  }

  // -- nodes -----------------------------------------------------------------

  /**
   * The auto-mode routing pre-decision (entry node ONLY when
   * `cfg.mode === "auto"`; explicit consult/work runs never enter it, so their
   * request bytes stay identical). ONE plain senior call — no tool belt on the
   * wire, no tool loop: routing is a judgment about the task, grounding tools
   * belong to the execution nodes. The strict discipline is the existing
   * machinery (strict check → relaxed strict parse → exactly ONE repair
   * re-ask); a still-invalid reply degrades fail-closed to `consult` with ONE
   * warning (the route is an internal pre-decision, not a protocol node
   * payload — its degradation is fail-soft like compaction/steering, exit 0).
   * A provider FAILURE on the call fails the run normally (thrown error,
   * usage attached). Guardrail G1 downgrades work→consult when no workspace is
   * bound; G2 always honors solo (the solo branch is structurally read-only);
   * G3 routes once per run and consumes no rounds.
   */
  private async seniorRoute(state: CooperationState): Promise<NodeResult> {
    const workAvailable = this.options.workspace !== undefined;
    const directive =
      ROUTING_DIRECTIVE +
      (workAvailable ? ROUTING_WORK_AVAILABLE : ROUTING_WORK_UNAVAILABLE) +
      ROUTING_REASON_INSTRUCTION;
    const build = (): ChatMessage[] => {
      const messages = state.ctx.renderForRole("senior", this.systemPrompt("senior", [], "route"));
      const last = messages[messages.length - 1]!;
      // Directive BEFORE the reply-format block: a rebuild/overflow retry
      // re-applying withReplyFormat sees a clean trailing block (no-op).
      messages[messages.length - 1] = { ...last, content: last.content + directive };
      return withReplyFormat(messages, "route");
    };
    const routeWarnings: string[] = [];
    const payload = await this.askWithMessages(state, "senior", "route", build(), build, routeWarnings);

    let route: AutoRouteInfo["route"];
    let reason: string;
    let downgradedFrom: "work" | undefined;
    const parsed = parsePayload("route", payload);
    if (parsed.ok) {
      route = (parsed.data as { route: AutoRouteInfo["route"] }).route;
      reason = clipText(String((parsed.data as { reason?: unknown }).reason ?? ""), ROUTE_REASON_CHARS);
    } else {
      // Fail-closed: the model did not produce a valid route even after the
      // one repair re-ask. Cooperation stays visible; the degradation is
      // recorded as ONE warning, never silent (exit 0).
      route = "consult";
      reason = "unstructured model reply for route";
      this.routeWarnings.push(`auto routing degraded to consult: ${reason}`);
    }
    // G1 — work requires a bound workspace (the junior mutating belt exists).
    // Explicit --mode work keeps its current delegate+warning behavior; the
    // downgrade is an auto-only routing decision.
    if (route === "work" && !workAvailable) {
      downgradedFrom = "work";
      reason = clipText(`downgraded from work (no workspace bound): ${reason}`, ROUTE_REASON_CHARS);
      route = "consult";
      this.routeWarnings.push("auto routing downgraded work to consult: no workspace is bound");
    }

    const info: AutoRouteInfo = {
      route,
      reason,
      ...(downgradedFrom !== undefined ? { downgradedFrom } : {}),
    };
    state.autoRoute = info;
    // The runtime event precedes the marker envelope (the todo_updated /
    // steering_dropped pattern): SSE live + sidecar replay after reload.
    this.emitRuntime({
      type: "auto_route",
      route,
      reason,
      requested: "auto",
      ...(downgradedFrom !== undefined ? { downgraded_from: downgradedFrom } : {}),
    });
    // The authoritative transcript record: an ordinary marked message
    // envelope (user → senior), dense seq, session JSONL, onEnvelope, stream.
    this.append(state, "user", "senior", "message", {
      text: `${AUTO_ROUTE_PREFIX}${route} — ${reason}`,
    });
    // The effective route drives the existing nodes unchanged: consult/work
    // branch on state.mode exactly as an explicit run does.
    state.mode = route;
    return route === "solo" ? "senior_solo" : "senior_open";
  }

  /**
   * The solo decision (PROTOCOL.md §5 "decide on its own"): the Senior answers
   * the task without the Junior, grounded in its read-only CONSULT belt
   * (`consultNode` — mutations filtered, helpers kept, bounded tool loop; a
   * tool-less configuration keeps the exact plain ask path). The decision
   * envelope is senior → user and ends the cycle; no proposal/review precedes
   * it, which the protocol already allows. Tool activity rides runtime/stream
   * events only — the decision payload is exactly what the model emitted,
   * sanitized (the seniorOpen evidence rule).
   */
  private async seniorSolo(state: CooperationState): Promise<NodeResult> {
    const payload = await this.consultNode(state, "senior", "decision", SOLO_DECISION_DIRECTIVE);
    this.append(state, "senior", "user", "decision", payload);
    state.decision = payload;
    return "END";
  }

  private async seniorOpen(state: CooperationState): Promise<NodeResult> {
    const kind = state.mode === "work" ? "delegation" : "consult";
    // Consult mode grounds the opening question with the senior's read-only
    // belt; the work-mode delegation stays a plain call (the junior's tool
    // loop does the work there, and mutating work-mode behavior is unchanged).
    const payload =
      kind === "delegation"
        ? await this.ask(state, "senior", kind)
        : await this.consultNode(state, "senior", kind);
    this.append(state, "senior", "junior", kind, payload);
    if (kind === "delegation" && this.acceptanceGateActive(state)) {
      state.acceptanceCriteria = asList(payload.acceptance);
      state.acceptanceDelegation = this.acceptancePayloadCopy(payload);
    }
    return "junior_answer";
  }

  private async juniorAnswer(state: CooperationState): Promise<NodeResult> {
    // The reply kind follows the run mode, mirroring seniorOpen — never the
    // last context event: a steering envelope or the compaction summary may
    // ride between the delegation and this node, and in work mode the answer
    // must still be the deliverable (the reference implementation decides
    // from the senior's node kind, i.e. the mode).
    const kind = state.mode === "work" ? "deliverable" : "proposal";
    let payload: Record<string, unknown>;
    if (kind === "deliverable") {
      state.juniorEvidence = [];
      const tools = this.toolSet(state);
      if (tools.length > 0 && this.providers.junior.chatWithTools) {
        payload = await this.juniorWithTools(state, tools);
      } else {
        payload = await this.ask(state, "junior", kind);
      }
    } else {
      // consult-mode proposal: the junior's read-only belt grounds it
      payload = await this.consultNode(state, "junior", kind);
    }
    this.append(state, "junior", "senior", kind, payload);
    if (kind === "deliverable") state.deliverableRevision += 1;
    return this.routeAfterJunior(state);
  }

  /** Delegation executed with tools: a bounded tool-calling loop. */
  private async juniorWithTools(
    state: CooperationState,
    tools: Tool[],
  ): Promise<Record<string, unknown>> {
    const build = (): ChatMessage[] => {
      const messages = withReplyFormat(
        [
          { role: "system", content: this.systemPrompt("junior", tools, "deliverable") },
          { role: "user", content: state.ctx.renderTranscript("junior") },
        ],
        "deliverable",
      );
      // The transcript render stays byte-stable; the format block sits before
      // the delegation directive so the request still ends with the directive
      // (the VERIFY_INSTRUCTION pattern).
      const last = messages[messages.length - 1]!;
      messages[messages.length - 1] = { ...last, content: last.content + DELEGATION_DIRECTIVE };
      return messages;
    };
    const { evidence, text, messages } = await this.toolLoop(
      state,
      "junior",
      "deliverable",
      tools,
      build(),
      MAX_JUNIOR_TOOL_ITERATIONS,
      build,
    );
    const reply = await this.structuredReply(
      state,
      "junior",
      "deliverable",
      messages,
      String(text),
      state.errors,
      // A repair overflow retry must re-render the compacted shared context,
      // not resend this stale oversized tool conversation.
      build,
    );
    const payload = sanitizePayload("deliverable", reply.payload, reply.text, taskOf(state.ctx));
    // Keep authenticated dispatch evidence outside the model-authored payload.
    // Otherwise a junior can forge a `tool:` artifact without making the call.
    state.juniorEvidence = evidence.slice(0, MAX_EVIDENCE_ENTRIES);
    return payload;
  }

  private routeAfterJunior(state: CooperationState): NodeResult {
    const last = state.ctx.events[state.ctx.events.length - 1];
    if (
      this.acceptanceGateActive(state) &&
      last.kind === "deliverable"
    ) {
      return "acceptance_verify";
    }
    return this.routeAfterAcceptance(state);
  }

  private routeAfterAcceptance(state: CooperationState): NodeResult {
    const last = state.ctx.events[state.ctx.events.length - 1];
    if (
      state.mode === "work" &&
      last.kind === "deliverable" &&
      this.hasVerifyTools(this.verificationToolSet(state)) &&
      this.providers.senior.chatWithTools !== undefined
    ) {
      return "senior_verify";
    }
    return "senior_review";
  }

  private async seniorVerify(state: CooperationState): Promise<NodeResult> {
    const tools = this.verificationToolSet(state);
    const build = (): ChatMessage[] => [
      { role: "system", content: this.systemPrompt("senior", tools) },
      { role: "user", content: state.ctx.renderTranscript("senior") + VERIFY_INSTRUCTION },
    ];
    const { evidence, text } = await this.toolLoop(
      state,
      "senior",
      "verify",
      tools,
      build(),
      MAX_SENIOR_VERIFY_ITERATIONS,
      build,
      // Keep the historical provider response kind ("deliverable") while the
      // reply-format tail stays empty for verify.
      "deliverable",
      "verify",
    );
    state.verifyEvidence = evidence;
    state.verifySummary = text ? clipText(text, CLIP_EVIDENCE_CHARS) : "";
    return "senior_review";
  }

  private async seniorReview(state: CooperationState): Promise<NodeResult> {
    // Reset the degradation seam: this node is its only reader, so the flag
    // always describes THIS review's reply (never an earlier node's).
    this.lastReplyDegraded = false;
    const evidence = state.verifyEvidence;
    const juniorEvidence = state.juniorEvidence;
    const summary = state.verifySummary;
    let payload: Record<string, unknown>;
    // Consult-mode review grounds itself with the senior's read-only belt;
    // work mode can review harness-recorded junior and senior tool evidence.
    let consultedEvidence: string[] = [];
    if (evidence.length > 0 || juniorEvidence.length > 0) {
      const block: string[] = [""];
      if (juniorEvidence.length > 0) {
        block.push("Junior tool evidence (recorded by the harness, not model artifacts):");
        block.push(...juniorEvidence.slice(0, MAX_EVIDENCE_ENTRIES).map((line) => `- ${line}`));
      }
      if (evidence.length > 0) {
        block.push("Senior verification evidence (own workspace checks):");
        block.push(...evidence.slice(0, MAX_EVIDENCE_ENTRIES).map((line) => `- ${line}`));
      }
      if (summary) block.push(`Summary: ${summary}`);
      const build = (): ChatMessage[] => {
        const messages = state.ctx.renderForRole("senior", this.systemPrompt("senior", [], "review"));
        messages[messages.length - 1]!.content += block.join("\n");
        return withReplyFormat(messages, "review");
      };
      payload = await this.askWithMessages(state, "senior", "review", build(), build);
    } else if (state.mode !== "work") {
      const tools = this.consultToolSet(state, "senior");
      if (this.hasTaskTools(tools) && this.offersTools("senior", tools)) {
        const grounded = await this.consultWithTools(state, "senior", "review", tools);
        payload = grounded.payload;
        consultedEvidence = grounded.evidence;
      } else {
        payload = await this.ask(state, "senior", "review");
      }
    } else {
      payload = await this.ask(state, "senior", "review");
    }
    const reviewEvidence = [
      ...juniorEvidence.slice(0, MAX_EVIDENCE_ENTRIES).map((line) => `junior-tool: ${line}`),
      ...(evidence.length > 0 ? evidence : consultedEvidence)
        .slice(0, MAX_EVIDENCE_ENTRIES)
        .map((line) => `verify: ${line}`),
    ];
    if (reviewEvidence.length > 0) {
      payload.points = [...asList(payload.points), ...reviewEvidence];
      const grounding =
        evidence.length > 0
          ? "Review grounded in senior verification of the workspace."
          : juniorEvidence.length > 0
            ? "Review grounded in harness-recorded junior tool evidence."
            : "Review grounded in the senior's own workspace checks.";
      payload.notes = `${String(payload.notes ?? "")} ${grounding}`.trim();
    }
    if (this.acceptanceGateActive(state)) {
      const report: AcceptanceReport = state.acceptanceReport ?? {
        status: "unverified",
        checks: [],
        cause: "incomplete",
        reason: "acceptance verification did not complete",
      };
      payload.points = [
        ...asList(payload.points),
        ...acceptanceEvidenceLines(report),
      ];
    }
    if (this.acceptanceGateActive(state) && !this.acceptancePassed(state)) {
      // Model review cannot overrule executable acceptance. A fresh work
      // deliverable must be produced and verified before an accept can survive.
      payload.verdict = "revise";
    }
    // The degradation the reviewer's reply fell into: strict parse plus the one
    // repair re-ask both failed, so sanitize + defaults produced this verdict —
    // `accept` only when nothing usable survived (a `verdict` the reply did emit
    // can survive sanitize, e.g. `revise`).
    // Recorded on the run state (the LAST review wins — a later clean review
    // clears it) and surfaced as one additive live event, emitted before this
    // review's envelope (the `auto_route` ordering). The existing
    // "unstructured model reply for review" warning still fires once; this
    // signal is what machine consumers can see without reading warnings.
    state.reviewDegraded = this.lastReplyDegraded;
    if (state.reviewDegraded) payload.verdict = "revise";
    const verdict = String(payload.verdict ?? "revise");
    // Recorded on the run state (the LAST review wins — a later clean review
    // clears it) and surfaced before this review's envelope.
    if (state.reviewDegraded) {
      this.emitRuntime({ type: "review_degraded", round: state.rounds, verdict: "revise" });
    }
    this.append(state, "senior", "junior", "review", payload);
    state.lastVerdict = verdict;
    state.verifyEvidence = [];
    state.verifySummary = "";
    state.juniorEvidence = [];
    return this.routeReview(state);
  }

  private async juniorRevise(state: CooperationState): Promise<NodeResult> {
    if (state.mode === "work" && this.acceptanceGateActive(state)) {
      // An acceptance revise is a request for another ACTUAL deliverable, not
      // merely another plan. Reuse the mutating tool loop whenever available.
      const tools = this.toolSet(state);
      const payload =
        tools.length > 0 && this.providers.junior.chatWithTools !== undefined
          ? await this.juniorWithTools(state, tools)
          : await this.ask(state, "junior", "deliverable");
      this.append(state, "junior", "senior", "deliverable", payload);
      state.deliverableRevision += 1;
      state.rounds += 1;
      return "acceptance_verify";
    }
    // Legacy/inactive gate: a revision is the junior's proposal node. Consult
    // mode grounds it with the read-only belt; work mode keeps the plain call.
    const payload =
      state.mode === "work"
        ? await this.ask(state, "junior", "proposal")
        : await this.consultNode(state, "junior", "proposal");
    this.append(state, "junior", "senior", "proposal", payload);
    state.rounds += 1;
    return "senior_review";
  }

  private async seniorDecide(state: CooperationState): Promise<NodeResult> {
    if (this.acceptanceGateActive(state) && !this.acceptancePassed(state)) {
      // Defense in depth: even a malformed/stale report or an unexpected graph
      // route can never turn unaccepted work into a final decision.
      state.errors.push(
        acceptanceFailureError(
          state.acceptanceReport ?? {
            status: "unverified",
            checks: [],
            cause: "incomplete",
            reason: "acceptance verification did not complete",
          },
        ),
      );
      return "END";
    }
    // Deliberately lean: the review immediately before this node already ran
    // the read-only checks, and the arbiter's final statement reads the
    // transcript instead of re-running tools.
    const payload = await this.ask(state, "senior", "decision");
    this.append(state, "senior", "user", "decision", payload);
    state.decision = payload;
    return "END";
  }

  /** Only an accepted review may proceed to the final decision. */
  private routeReview(state: CooperationState): NodeResult {
    if (state.lastVerdict === "accept") return "senior_decide";
    if (state.rounds < state.maxRounds) return "junior_revise";
    if (this.acceptanceGateActive(state) && !this.acceptancePassed(state)) return "senior_decide";
    throw new Error(
      `review did not accept after revision budget exhausted (verdict: ${state.lastVerdict})`,
    );
  }

  private readonly nodes: Record<NodeName, (state: CooperationState) => Promise<NodeResult>> = {
    senior_route: (state) => this.seniorRoute(state),
    senior_open: (state) => this.seniorOpen(state),
    junior_answer: (state) => this.juniorAnswer(state),
    acceptance_verify: (state) => this.acceptanceVerify(state),
    senior_verify: (state) => this.seniorVerify(state),
    senior_review: (state) => this.seniorReview(state),
    junior_revise: (state) => this.juniorRevise(state),
    senior_decide: (state) => this.seniorDecide(state),
    senior_solo: (state) => this.seniorSolo(state),
  };

  // -- public API --------------------------------------------------------------

  /** Opaque session identity for the lifecycle hooks (never a secret). */
  private sessionId(ctx: SharedContext): string {
    return ctx.store !== null ? ctx.store.path : "in-memory";
  }

  /**
   * Fire one session lifecycle hook, fail-soft. A throwing/rejecting handler
   * is recorded on its plugin's diagnostics inside `dispatchHook`; the run is
   * never affected.
   */
  private async sessionHook(
    name: "session_start" | "session_end",
    event: { session_id: string; workspace: string | null } | { session_id: string; status: string },
  ): Promise<void> {
    if (this.options.hooks === undefined) return;
    await dispatchHook(this.options.hooks, name, event as never);
  }

  /**
   * Run one cooperation cycle. `context` carries a resumed context; two
   * concurrent runs on the same session are serialized so envelope `seq`
   * stays dense (mirrors the RunManager's same-session rule in runtime.py).
   *
   * Plugin `session_start` / `session_end` hooks bracket the run;
   * `session_end` carries `completed`, `cancelled` (operator stop) or
   * `failed` (any other thrown error). The in-process stream
   * (`options.onStreamEvent`) mirrors the same lifecycle with `run_status`
   * and, on completion, one terminal `result` record.
   *
   * A non-abort failure is rethrown unchanged (same identity and message) with
   * the run's merged usage attached as a non-enumerable `usage` property
   * ({@link HarnessRunFailure}), so a caller that records failed runs does not
   * lose the spend of the provider calls that already succeeded. The abort
   * path stays a returned `cancelled` result and never throws.
   */
  async run(task: string, context?: SharedContext): Promise<HarnessResult> {
    this.checkCancel(); // stopped before the start: raise, write nothing
    const budget = this.createRunBudget();
    this.compactionFailed = false;
    this.compactionWarnings = [];
    this.lastErrors = [];
    this.spillWarnings = [];
    this.subagentWarnings = [];
    this.subagentRuns = 0;
    this.subagentActive = 0;
    // Per-run helper registry and control budget: a new run can never reach the
    // previous run's children (none can outlive it anyway).
    this.childRecords = new Map<string, ChildControl>();
    this.controlCalls = 0;
    this.steeringWarnings = [];
    this.steeringFailed = false;
    this.steeringCount = 0;
    this.routeWarnings = [];
    this.configWarnings = [];
    if (this.cfg.mode === "work" && this.options.workspace === undefined) {
      this.configWarnings.push(WORK_MODE_NO_WORKSPACE_WARNING);
    }
    const ctx = context ?? new SharedContext();
    const release = await acquireSession(ctx);
    const sessionId = this.sessionId(ctx);
    let status = "completed";
    const state: CooperationState = {
      task,
      mode: this.cfg.mode,
      maxRounds: this.options.maxRounds ?? this.cfg.maxRounds,
      ctx,
      runEvents: [],
      rounds: 0,
      lastVerdict: "accept",
      decision: {},
      errors: [],
      verifyEvidence: [],
      verifySummary: "",
      juniorEvidence: [],
      compactNow: this.options.compaction?.force === true,
      promptAudits: [],
      usageByRole: { senior: emptyUsage(), junior: emptyUsage() },
      helperUsage: emptyUsage(),
      budget,
      approvalDenials: new Map(),
      injectedSkills: new Set(),
      todos: [],
      reviewDegraded: false,
      acceptanceCriteria: [],
      acceptanceDelegation: {},
      deliverableRevision: 0,
      acceptanceVerifiedRevisions: new Set(),
    };
    this.emitStream({ type: "run_status", status: "started", at: nowIso() });
    try {
      await this.sessionHook("session_start", {
        session_id: sessionId,
        workspace: this.options.workspace?.root ?? null,
      });
      // A submitted task is a fresh turn by default: append it even when an
      // identical user message already exists (the operator may repeat a
      // prompt). Only the resume/pre-appended paths opt into the historical
      // same-task check (`dedupeInitialTask`) so they never append twice.
      if (
        this.options.dedupeInitialTask !== true ||
        !ctx.events.some(
          (e) =>
            e.from === "user" && e.kind === "message" && String(e.payload.text ?? "") === task,
        )
      ) {
        const msg = ctx.makeAndAppend("user", "senior", "message", { text: task });
        this.publishEnvelope(state, msg);
      }

      // Auto mode routes first (one bounded senior pre-decision); explicit
      // consult/work runs enter the cycle directly, byte-identical.
      let node: NodeResult = this.cfg.mode === "auto" ? "senior_route" : "senior_open";
      // Live usage: one additive snapshot after each node's provider calls.
      // The cache percentage is only knowable from the provider's reported
      // counters, and emitting at node boundaries keeps the stream honest
      // without pretending a partial in-flight call already has usage.
      let lastUsage = emptyUsage();
      const emitUsageIfChanged = (): void => {
        const current = this.runUsageSnapshot(budget, state.helperUsage);
        if (
          current.model_calls === lastUsage.model_calls &&
          current.input_tokens === lastUsage.input_tokens &&
          current.output_tokens === lastUsage.output_tokens &&
          current.cached_tokens === lastUsage.cached_tokens &&
          current.cache_write_tokens === lastUsage.cache_write_tokens
        ) {
          return;
        }
        lastUsage = current;
        const usage = { ...current };
        this.emitRuntime({ type: "usage", usage });
        this.emitStream({ type: "usage", usage, at: nowIso() });
      };
      while (node !== "END") {
        this.throwBackgroundFailure(state);
        await this.maybeCompact(state);
        // Operator steering lands at the state-machine node boundary. Draining
        // AFTER maybeCompact keeps the just-drained text out of a summary this
        // boundary produces, so the next model call sees it verbatim; it is a
        // normal context envelope from here on. A stopped run drains nothing.
        this.drainSteering(state);
        node = await this.nodes[node](state);
        this.throwBackgroundFailure(state);
        emitUsageIfChanged();
      }

      await this.reapBudgetedChildren(state);
      this.throwBackgroundFailure(state);
      const result: HarnessResult = {
        task,
        messages: state.runEvents,
        decision: state.decision,
        rounds: state.rounds,
        context: ctx,
        errors: [...state.errors, ...this.lastErrors],
        warnings: [
          ...this.compactionWarnings,
          ...this.steeringWarnings,
          ...this.routeWarnings,
          ...this.configWarnings,
          ...this.spillWarnings,
          ...this.subagentWarnings,
          ...this.instructionWarnings,
        ],
        cancelled: false,
        usage: this.runUsageSnapshot(budget, state.helperUsage),
        promptAudits: state.promptAudits,
        ...this.usageByRoleField(state),
        ...(state.todos.length > 0
          ? { todos: state.todos.map((todo) => ({ ...todo })) }
          : {}),
        ...(state.autoRoute !== undefined ? { autoRoute: { ...state.autoRoute } } : {}),
        ...(state.reviewDegraded ? { reviewDegraded: true } : {}),
        ...this.acceptanceResultField(state),
      };
      const acceptanceFailed =
        result.acceptance !== undefined && result.acceptance.status !== "passed";
      if (acceptanceFailed) status = "failed";
      this.emitStream({
        type: "run_status",
        status: acceptanceFailed ? "failed" : "completed",
        at: nowIso(),
      });
      this.emitStream({ type: "result", result: this.streamSummary(result, ctx), at: nowIso() });
      return result;
    } catch (err) {
      await this.reapBudgetedChildren(state);
      if (err instanceof ProviderAbortError) {
        status = "cancelled";
        this.emitStream({ type: "run_status", status: "cancelled", at: nowIso() });
        // the store is the authoritative log; envelopes already appended
        // stay appended, and no further envelopes are produced
        return {
          task,
          messages: state.runEvents,
          decision: {},
          // the rounds completed before the stop, like every other field here
          rounds: state.rounds,
          context: ctx,
          errors: [...state.errors, "stopped by operator"],
          warnings: [
            ...this.compactionWarnings,
            ...this.steeringWarnings,
            ...this.routeWarnings,
            ...this.configWarnings,
            ...this.spillWarnings,
            ...this.subagentWarnings,
            ...this.instructionWarnings,
          ],
          cancelled: true,
          usage: this.runUsageSnapshot(budget, state.helperUsage),
          promptAudits: state.promptAudits,
          ...this.usageByRoleField(state),
          ...(state.todos.length > 0
            ? { todos: state.todos.map((todo) => ({ ...todo })) }
            : {}),
          ...(state.autoRoute !== undefined ? { autoRoute: { ...state.autoRoute } } : {}),
          ...(state.reviewDegraded ? { reviewDegraded: true } : {}),
          ...this.acceptanceResultField(state),
        };
      }
      status = "failed";
      // Keep the real spend/cache evidence of the provider calls that already
      // succeeded: the runtime reads this off the error before it writes
      // `run_error`/`run_end` and the failed run record. Purely additive; the
      // error's identity and message are unchanged.
      try {
        attachRunFailureUsage(err, this.runUsageSnapshot(budget, state.helperUsage));
        attachRunFailureWarnings(err, [
          ...this.compactionWarnings,
          ...this.steeringWarnings,
          ...this.routeWarnings,
          ...this.configWarnings,
          ...this.spillWarnings,
          ...this.subagentWarnings,
          ...this.instructionWarnings,
        ]);
      } catch {
        // a broken usage/warning tracker never replaces the real run failure
      }
      this.emitStream({ type: "run_status", status: "failed", at: nowIso() });
      throw err;
    } finally {
      // Run-end cancellation (slice B): every still-running background child is
      // aborted here and settles (or gets one honest terminal event) BEFORE the
      // caller emits `run_end`. Fail-soft: a reap never blocks the release.
      try {
        await this.reapBackgroundChildren();
      } catch {
        // the run outcome and the session release are never blocked by a reap
      }
      await this.sessionHook("session_end", { session_id: sessionId, status });
      release();
    }
  }
}
