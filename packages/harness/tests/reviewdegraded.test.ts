/**
 * Degraded-review visibility (owner decision B1).
 *
 * A review reply that fails the strict payload check AND its one repair re-ask
 * is forced to `verdict: "revise"`; exhausting the revision budget fails the
 * run before a decision. Visibility remains additive:
 *
 * - `HarnessResult.reviewDegraded` — optional on a returned cancelled result
 *   whose last review was degraded; completed runs require a clean acceptance;
 * - one additive `review_degraded` typed runtime event per degraded review,
 *   `{type, round, verdict}` — the `steering_dropped` / `auto_route` shape, with
 *   the manager stamping `run_id`/`at` and the sidecar replay staying
 *   type-driven (no extra persistence code);
 * - the pre-existing `unstructured model reply for review` entry on a completed
 *   run (exactly one per degraded review, never a second warning).
 *
 * Everything here is hermetic: scripted fake providers, an in-process CLI with a
 * loopback `node:http` stub, temp directories. No network, no real endpoint.
 *
 * Run with: node tests/run-all.ts (or node --test tests/)
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { main as cliMain, type CliIO } from "../src/cli.ts";
import { resolveConfig } from "../src/config.ts";
import { SharedContext, type ChatMessage } from "../src/context.ts";
import { TwoBrothersHarness, type HarnessRunFailure } from "../src/harness.ts";
import { REPAIR_REQUEST_PREFIX } from "../src/payloads.ts";
import {
  MockProvider,
  ProviderAbortError,
  ProviderTimeoutError,
  UsageTracker,
  type Provider,
  type Tool,
  type ToolChatOptions,
  type ToolChatResponse,
} from "../src/provider.ts";
import type { ReviewDegradedEvent, RuntimeEvent } from "../src/runevents.ts";
import { RuntimeEventStore } from "../src/runevents.ts";
import { RunManager, type RunJob } from "../src/runtime.ts";
import type { StreamEvent } from "../src/runstream.ts";
import { SessionStore } from "../src/session.ts";

const TASK = "Is this plan good enough to ship?";

const cfg = (mode = "consult") => resolveConfig({ provider: "mock", mode });

/** A reply that is not a usable review payload at all. */
const PROSE = "I read the proposal and I think it is broadly fine, let us proceed.";

/**
 * A reply that fails the strict review schema (a malformed `points`) while its
 * `verdict` still survives sanitize as `revise` — the shape that lets a degraded
 * review route into a revise cycle.
 */
const DEGRADED_REVISE = JSON.stringify({ verdict: "revise", points: "not-a-list" });

/** One strict-valid payload per structured kind (the scripted baseline). */
const VALID: Record<string, Record<string, unknown>> = {
  consult: { task: "t", ask: "a", expect: "proposal", deadline_hint: "today" },
  proposal: { title: "P", answer: "A", rationale: "R", risks: [], confidence: 0.7, asks: [] },
  delegation: { work: "W", acceptance: ["done"], return: "deliverable", notes: "" },
  deliverable: { result: "R", artifacts: [], notes: "", confidence: 0.8 },
  review: { verdict: "accept", notes: "", points: [] },
  decision: { decision: "D", rationale: "", confidence: 0.7, dissent: null, accepted_proposals: [] },
};

function validReply(kind: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ ...VALID[kind], ...extra });
}

interface Call {
  role: "senior" | "junior";
  kind: string;
  messages: ChatMessage[];
}

/**
 * Scripted text provider: one queue of replies per response kind; an empty
 * queue answers with the strict-valid payload for that kind, so a test only
 * scripts the calls it cares about. Every request is captured.
 */
class ScriptedProvider implements Provider {
  readonly calls: Call[] = [];
  readonly usage = new UsageTracker();
  private readonly replies: Record<string, string[]>;
  private readonly role: "senior" | "junior";

  constructor(role: "senior" | "junior", replies: Record<string, string[]> = {}) {
    this.role = role;
    this.replies = replies;
  }

  async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
    this.usage.record(10, 5, 0);
    this.calls.push({
      role: this.role,
      kind: responseKind,
      messages: messages.map((message) => ({ ...message })),
    });
    const queue = this.replies[responseKind];
    if (queue !== undefined && queue.length > 0) return queue.shift()!;
    return validReply(responseKind);
  }

  callsOf(kind: string): Call[] {
    return this.calls.filter((call) => call.kind === kind);
  }

  usageSnapshot() {
    return this.usage.snapshot();
  }
}

function repairEnvelopes(messages: Array<{ payload: Record<string, unknown> }>): number {
  return messages.filter((message) =>
    String(message.payload.text ?? "").startsWith(REPAIR_REQUEST_PREFIX),
  ).length;
}

// ---------------------------------------------------------------------------
// the degraded review is visible (result field + event + existing warning)
// ---------------------------------------------------------------------------

test("degraded review forces revise, then a clean acceptance completes", async () => {
  // Both the original review reply AND the repair re-ask are unusable. The safe
  // revise verdict routes one revision; the next unscripted review accepts.
  const senior = new ScriptedProvider("senior", { review: [PROSE, PROSE] });
  const junior = new ScriptedProvider("junior");
  const events: RuntimeEvent[] = [];
  const stream: StreamEvent[] = [];
  const log: Array<{ channel: "event" | "envelope"; type: string }> = [];
  const harness = new TwoBrothersHarness(cfg(), {
    senior,
    junior,
    onEvent: (event) => {
      events.push(event);
      log.push({ channel: "event", type: event.type });
    },
    onEnvelope: (message) => log.push({ channel: "envelope", type: message.kind }),
    onStreamEvent: (event) => stream.push(event),
  });
  const result = await harness.run(TASK);

  assert.deepEqual(result.errors, ["unstructured model reply for review"]);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.decision.decision, "D");
  assert.equal(result.rounds, 1);
  assert.equal(result.reviewDegraded, undefined, "the final review was clean");
  assert.equal(Object.hasOwn(result, "reviewDegraded"), false);
  assert.equal(senior.callsOf("review").length, 3, "degraded review + repair + clean review");
  assert.equal(repairEnvelopes(result.messages), 1);
  assert.equal(result.messages.find((message) => message.kind === "review")!.payload.verdict, "revise");

  const degraded = events.filter(
    (event): event is ReviewDegradedEvent => event.type === "review_degraded",
  );
  assert.equal(degraded.length, 1);
  assert.deepEqual(
    { type: degraded[0].type, round: degraded[0].round, verdict: degraded[0].verdict },
    { type: "review_degraded", round: 0, verdict: "revise" },
  );
  assert.deepEqual(Object.keys(degraded[0]).sort(), ["round", "type", "verdict"]);

  const eventIndex = log.findIndex((entry) => entry.channel === "event" && entry.type === "review_degraded");
  const reviewIndex = log.findIndex((entry) => entry.channel === "envelope" && entry.type === "review");
  assert.ok(eventIndex >= 0 && reviewIndex > eventIndex);

  const resultRecord = stream.find((event) => event.type === "result");
  assert.ok(resultRecord !== undefined && resultRecord.type === "result");
  assert.equal(Object.hasOwn(resultRecord.result, "reviewDegraded"), false);
});

test("terminal degraded review fails before a decision and retains partial usage", async () => {
  const senior = new ScriptedProvider("senior", { review: [PROSE, PROSE] });
  const events: RuntimeEvent[] = [];
  const stream: StreamEvent[] = [];
  const ctx = new SharedContext();
  const harness = new TwoBrothersHarness(cfg(), {
    senior,
    junior: new ScriptedProvider("junior"),
    maxRounds: 0,
    onEvent: (event) => events.push(event),
    onStreamEvent: (event) => stream.push(event),
  });

  await assert.rejects(
    () => harness.run(TASK, ctx),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(
        error.message,
        "review did not accept after revision budget exhausted (verdict: revise)",
      );
      assert.deepEqual((error as HarnessRunFailure).usage, {
        model_calls: 4,
        input_tokens: 40,
        output_tokens: 20,
        cached_tokens: 0,
        cache_write_tokens: 0,
      });
      return true;
    },
  );

  const review = ctx.events.find((message) => message.kind === "review")!;
  assert.equal(review.payload.verdict, "revise", "the persisted verdict is the safe one");
  assert.ok(!ctx.events.some((message) => message.kind === "decision"));
  assert.equal(senior.callsOf("decision").length, 0);
  const degraded = events.filter(
    (event): event is ReviewDegradedEvent => event.type === "review_degraded",
  );
  assert.equal(degraded.length, 1);
  assert.equal(degraded[0].verdict, "revise");
  assert.deepEqual(
    stream.filter((event) => event.type === "run_status").map((event) => event.status),
    ["started", "failed"],
  );
  assert.ok(!stream.some((event) => event.type === "result"));
});

test("a senior verify-tool failure is explicit error evidence and a rejecting review fails closed", async () => {
  class VerifyFailureProvider extends MockProvider {
    readonly verifyRequests: ChatMessage[][] = [];
    readonly reviewRequests: ChatMessage[][] = [];
    decisionCalls = 0;

    constructor() {
      super([{ tool: "workspace_read_file", args: { path: "missing.txt" } }]);
    }

    override async chatWithTools(
      messages: ChatMessage[],
      tools: Tool[],
      options: ToolChatOptions = {},
    ): Promise<ToolChatResponse> {
      this.verifyRequests.push(messages.map((message) => ({ ...message })));
      return super.chatWithTools(messages, tools, options);
    }

    override async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
      if (responseKind === "decision") this.decisionCalls += 1;
      if (responseKind !== "review") return super.chat(messages, responseKind);
      this.reviewRequests.push(messages.map((message) => ({ ...message })));
      await super.chat(messages, responseKind);
      return validReply("review", {
        verdict: "reject",
        notes: "The claimed artifact could not be verified.",
        points: ["verification failed"],
      });
    }
  }

  const senior = new VerifyFailureProvider();
  const events: RuntimeEvent[] = [];
  const stream: StreamEvent[] = [];
  const ctx = new SharedContext();
  const failingRead: Tool = {
    name: "workspace_read_file",
    description: "Read a workspace file.",
    parameters: { type: "object", properties: {} },
    mutability: "none",
    execute: () => {
      throw new Error("ENOENT: missing.txt");
    },
  };
  const harness = new TwoBrothersHarness(cfg("work"), {
    senior,
    junior: new ScriptedProvider("junior"),
    seniorTools: [failingRead],
    maxRounds: 0,
    onEvent: (event) => events.push(event),
    onStreamEvent: (event) => stream.push(event),
  });

  await assert.rejects(
    () => harness.run("verify the claimed artifact", ctx),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(
        error.message,
        "review did not accept after revision budget exhausted (verdict: reject)",
      );
      assert.deepEqual((error as HarnessRunFailure).usage, {
        model_calls: 5,
        input_tokens: 50,
        output_tokens: 25,
        cached_tokens: 0,
        cache_write_tokens: 0,
      });
      return true;
    },
  );

  const completed = events.find(
    (event) =>
      event.type === "tool_completed" &&
      event.actor === "senior" &&
      event.tool === "workspace_read_file",
  );
  assert.ok(completed !== undefined && completed.type === "tool_completed");
  assert.equal(completed.status, "error");
  assert.equal(completed.result, "tool error: ENOENT: missing.txt");
  const toolResult = stream.find(
    (event) => event.type === "tool_result" && event.role === "senior",
  );
  assert.ok(toolResult !== undefined && toolResult.type === "tool_result");
  assert.equal(toolResult.status, "error");
  assert.equal(toolResult.result, "tool error: ENOENT: missing.txt");

  assert.equal(senior.verifyRequests.length, 2);
  const modelToolResult = senior.verifyRequests[1].find((message) => message.role === "tool");
  assert.equal(modelToolResult?.content, "tool error: ENOENT: missing.txt");
  assert.equal(senior.reviewRequests.length, 1);
  assert.match(
    String(senior.reviewRequests[0].at(-1)?.content ?? ""),
    /workspace_read_file: tool error: ENOENT: missing\.txt/,
  );

  const review = ctx.events.find((message) => message.kind === "review")!;
  assert.equal(review.payload.verdict, "reject");
  assert.ok(
    (review.payload.points as string[]).some((point) =>
      point.startsWith("verify: workspace_read_file: tool error: ENOENT: missing.txt"),
    ),
  );
  assert.match(String(review.payload.notes), /Review grounded in senior verification/);
  assert.deepEqual(
    ctx.events.map((message) => message.kind),
    ["message", "delegation", "deliverable", "review"],
  );
  assert.equal(senior.decisionCalls, 0);
  assert.deepEqual(
    stream.filter((event) => event.type === "run_status").map((event) => event.status),
    ["started", "failed"],
  );
});

test("a hard review-provider timeout fails the run without a decision and retains partial usage", async () => {
  const failure = new ProviderTimeoutError("review provider timed out");
  class ReviewFailureProvider extends ScriptedProvider {
    override async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
      const reply = await super.chat(messages, responseKind);
      if (responseKind === "review") throw failure;
      return reply;
    }
  }

  const senior = new ReviewFailureProvider("senior");
  const stream: StreamEvent[] = [];
  const ctx = new SharedContext();
  const harness = new TwoBrothersHarness(cfg(), {
    senior,
    junior: new ScriptedProvider("junior"),
    onStreamEvent: (event) => stream.push(event),
  });

  await assert.rejects(
    () => harness.run(TASK, ctx),
    (error: unknown) => {
      assert.equal(error, failure, "the provider failure is not rewritten or degraded");
      assert.deepEqual((error as HarnessRunFailure).usage, {
        model_calls: 3,
        input_tokens: 30,
        output_tokens: 15,
        cached_tokens: 0,
        cache_write_tokens: 0,
      });
      return true;
    },
  );

  assert.deepEqual(
    ctx.events.map((message) => message.kind),
    ["message", "consult", "proposal"],
  );
  assert.equal(senior.callsOf("review").length, 1);
  assert.equal(senior.callsOf("decision").length, 0);
  assert.ok(!stream.some((event) => event.type === "repair"));
  assert.deepEqual(
    stream.filter((event) => event.type === "run_status").map((event) => event.status),
    ["started", "failed"],
  );
  assert.ok(!stream.some((event) => event.type === "result"));
});

test("Senior rejection of forged deliverable evidence produces no accepted decision", async () => {
  // This pins the model-adjudicated rejection path only. Executable verification
  // of claimed artifacts/tests remains the acceptance-surfaces lane's gate.
  const senior = new ScriptedProvider("senior", {
    review: [
      validReply("review", {
        verdict: "reject",
        notes: "No current-run evidence supports the artifact or test claims.",
        points: ["artifact and test claims are unsupported"],
      }),
    ],
  });
  const junior = new ScriptedProvider("junior", {
    deliverable: [
      validReply("deliverable", {
        result: "Created /workspace/proof.txt and all tests pass.",
        artifacts: ["/workspace/proof.txt"],
        notes: "Claimed complete without running a check.",
        confidence: 0.99,
      }),
    ],
  });
  const stream: StreamEvent[] = [];
  const ctx = new SharedContext();
  const harness = new TwoBrothersHarness(cfg("work"), {
    senior,
    junior,
    maxRounds: 0,
    onStreamEvent: (event) => stream.push(event),
  });

  await assert.rejects(
    () => harness.run("create and verify proof.txt", ctx),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(
        error.message,
        "review did not accept after revision budget exhausted (verdict: reject)",
      );
      assert.deepEqual((error as HarnessRunFailure).usage, {
        model_calls: 3,
        input_tokens: 30,
        output_tokens: 15,
        cached_tokens: 0,
        cache_write_tokens: 0,
      });
      return true;
    },
  );

  const review = ctx.events.find((message) => message.kind === "review")!;
  assert.equal(review.payload.verdict, "reject");
  assert.deepEqual(review.payload.points, ["artifact and test claims are unsupported"]);
  assert.deepEqual(
    ctx.events.map((message) => message.kind),
    ["message", "delegation", "deliverable", "review"],
  );
  assert.equal(senior.callsOf("decision").length, 0);
  assert.deepEqual(
    stream.filter((event) => event.type === "run_status").map((event) => event.status),
    ["started", "failed"],
  );
  assert.ok(!stream.some((event) => event.type === "result"));
});

test("clean run: no reviewDegraded field, no event, unchanged --stream result record", async () => {
  const events: RuntimeEvent[] = [];
  const stream: StreamEvent[] = [];
  const harness = new TwoBrothersHarness(cfg(), {
    senior: new ScriptedProvider("senior"),
    junior: new ScriptedProvider("junior"),
    onEvent: (event) => events.push(event),
    onStreamEvent: (event) => stream.push(event),
  });
  const result = await harness.run(TASK);

  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.reviewDegraded, undefined, "absent, not false — the key set is unchanged");
  assert.equal(Object.hasOwn(result, "reviewDegraded"), false);
  assert.ok(!events.some((event) => event.type === "review_degraded"));
  const resultRecord = stream.find((event) => event.type === "result");
  assert.ok(resultRecord !== undefined && resultRecord.type === "result");
  assert.equal(Object.hasOwn(resultRecord.result, "reviewDegraded"), false);
});

test("a cancelled revision keeps reviewDegraded on the returned partial result", async () => {
  const controller = new AbortController();
  class CancelOnRevisionProvider extends MockProvider {
    private proposals = 0;

    override async chat(messages: ChatMessage[], responseKind = "message"): Promise<string> {
      if (responseKind === "proposal" && ++this.proposals === 2) {
        controller.abort();
        throw new ProviderAbortError();
      }
      return super.chat(messages, responseKind);
    }
  }
  const harness = new TwoBrothersHarness(cfg(), {
    senior: new ScriptedProvider("senior", { review: [PROSE, PROSE] }),
    junior: new CancelOnRevisionProvider(),
    maxRounds: 1,
    signal: controller.signal,
  });

  const result = await harness.run(TASK);

  assert.equal(result.cancelled, true);
  assert.equal(result.reviewDegraded, true);
  assert.equal(result.messages.find((message) => message.kind === "review")!.payload.verdict, "revise");
  assert.ok(!result.messages.some((message) => message.kind === "decision"));
});

// ---------------------------------------------------------------------------
// the FINAL review decides the run's value (revise cycle: degraded, then clean)
// ---------------------------------------------------------------------------

test("degraded revise then clean accept: the final review wins (not degraded)", async () => {
  // Review 1 (round 0): unusable reply + unusable repair → degrades to
  // `revise`, which routes into a revise cycle. Review 2 (round 1): a clean
  // accept ends the run — the result reports THAT review.
  const senior = new ScriptedProvider("senior", {
    review: [DEGRADED_REVISE, DEGRADED_REVISE, validReply("review")],
  });
  const junior = new ScriptedProvider("junior");
  const events: RuntimeEvent[] = [];
  const harness = new TwoBrothersHarness(cfg(), {
    senior,
    junior,
    onEvent: (event) => events.push(event),
  });
  const result = await harness.run(TASK);

  assert.equal(result.rounds, 1, "the degraded revise verdict routed one revise cycle");
  assert.equal(senior.callsOf("review").length, 3, "review 1 + its repair + review 2");
  assert.equal(result.decision.decision, "D");
  assert.equal(result.reviewDegraded, undefined, "the final review was clean");
  assert.equal(Object.hasOwn(result, "reviewDegraded"), false);
  // The earlier degradation is still recorded (it happened), exactly once.
  const degraded = events.filter(
    (event): event is ReviewDegradedEvent => event.type === "review_degraded",
  );
  assert.equal(degraded.length, 1);
  assert.deepEqual(
    { round: degraded[0].round, verdict: degraded[0].verdict },
    { round: 0, verdict: "revise" },
  );
  // One warning entry for the one degraded review.
  assert.deepEqual(result.errors, ["unstructured model reply for review"]);
});

// ---------------------------------------------------------------------------
// only the REVIEW node is reported (a degraded consult is not a review signal)
// ---------------------------------------------------------------------------

test("degraded non-review node + clean review: no flag and no event", async () => {
  // The consult reply degrades (prose + prose repair); the review that follows
  // is clean. The degradation belongs to the consult node, so the run must NOT
  // claim a degraded review — the per-call seam is reset by the review node.
  const senior = new ScriptedProvider("senior", { consult: [PROSE, PROSE] });
  const junior = new ScriptedProvider("junior");
  const events: RuntimeEvent[] = [];
  const harness = new TwoBrothersHarness(cfg(), {
    senior,
    junior,
    onEvent: (event) => events.push(event),
  });
  const result = await harness.run(TASK);

  assert.deepEqual(result.errors, ["unstructured model reply for consult"]);
  assert.equal(senior.callsOf("review").length, 1, "the review itself was clean (no repair)");
  assert.equal(result.reviewDegraded, undefined);
  assert.equal(Object.hasOwn(result, "reviewDegraded"), false);
  assert.ok(!events.some((event) => event.type === "review_degraded"));
});

test("two degraded reviews both force revise before a clean acceptance", async () => {
  const senior = new ScriptedProvider("senior", {
    review: [DEGRADED_REVISE, DEGRADED_REVISE, PROSE, PROSE],
  });
  const junior = new ScriptedProvider("junior");
  const events: RuntimeEvent[] = [];
  const harness = new TwoBrothersHarness(cfg(), {
    senior,
    junior,
    onEvent: (event) => events.push(event),
  });
  const result = await harness.run(TASK);

  assert.equal(result.rounds, 2);
  assert.equal(senior.callsOf("review").length, 5, "two degraded reviews + repairs + clean review");
  assert.equal(repairEnvelopes(result.messages), 2);
  const reviews = result.messages.filter((message) => message.kind === "review");
  assert.deepEqual(
    reviews.slice(0, 2).map((message) => message.payload.verdict),
    ["revise", "revise"],
  );
  assert.equal(reviews[2].payload.verdict, "accept");
  const degraded = events.filter(
    (event): event is ReviewDegradedEvent => event.type === "review_degraded",
  );
  assert.equal(degraded.length, 2, "both degraded reviews are reported");
  assert.deepEqual(
    degraded.map((event) => ({ round: event.round, verdict: event.verdict })),
    [
      { round: 0, verdict: "revise" },
      { round: 1, verdict: "revise" },
    ],
  );
  assert.equal(result.reviewDegraded, undefined, "the final review was clean");
  assert.equal(
    result.errors.filter((error) => error === "unstructured model reply for review").length,
    2,
  );
});

// ---------------------------------------------------------------------------
// sidecar persistence: type-driven, no extra code (RunManager + event store)
// ---------------------------------------------------------------------------

test("terminal review_degraded reaches the failed run sidecar with run_id/at", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tb-review-degraded-"));
  try {
    const sessionName = "review-degraded-session.jsonl";
    const store = new SessionStore(path.join(tmp, sessionName));
    const ctx = new SharedContext(store);
    const sidecar = new RuntimeEventStore(path.join(tmp, "runtime"));
    const manager = new RunManager({ persist: sidecar.asPersist() });

    const job: RunJob = async (signal, onEnvelope) => {
      const harness = new TwoBrothersHarness(cfg(), {
        senior: new ScriptedProvider("senior", { review: [PROSE, PROSE] }),
        junior: new ScriptedProvider("junior"),
        maxRounds: 0,
        signal,
        onEvent: (event) => onEnvelope(event),
        onEnvelope: (message) => onEnvelope(message),
      });
      return harness.run(TASK, ctx);
    };

    const record = manager.submit(TASK, sessionName, job, "consult");
    assert.equal(await manager.wait(record.runId), true);
    assert.equal(record.status, "failed");
    assert.equal(
      record.error,
      "Error: review did not accept after revision budget exhausted (verdict: revise)",
    );
    assert.deepEqual(record.usage, {
      model_calls: 4,
      input_tokens: 40,
      output_tokens: 20,
      cached_tokens: 0,
      cache_write_tokens: 0,
    });
    assert.ok(!ctx.events.some((message) => message.kind === "decision"));

    const persistedEvents = sidecar.load(sessionName);
    const persisted = persistedEvents.filter(
      (event) => event.type === "review_degraded",
    );
    assert.equal(persisted.length, 1, "the event is durable — no extra persistence code");
    assert.equal(persisted[0].run_id, record.runId, "the manager stamps the owning run");
    assert.equal(typeof persisted[0].at, "number");
    assert.equal(persisted[0].round, 0);
    assert.equal(persisted[0].verdict, "revise");
    const end = persistedEvents.find((event) => event.type === "run_end");
    assert.equal(end?.status, "failed");
    assert.deepEqual(end?.usage, record.usage);
    assert.equal(
      record.events.filter((event) => event.type === "review_degraded").length,
      1,
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// CLI machine output: --json / --mode json
// ---------------------------------------------------------------------------

function makeIO(): CliIO & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, log: (line) => out.push(line), error: (line) => err.push(line) };
}

interface RecordedRequest {
  body: any;
}

/**
 * A hermetic OpenAI-compatible stub on 127.0.0.1: every completion carries one
 * union payload that satisfies every node's strict schema (the sanctioned
 * cliergonomics trick), except the review requests while `degradeReview` is set,
 * which answer prose — the malformed review under test.
 */
async function startStub(): Promise<{
  url: string;
  degradeReview: { value: boolean };
  close(): Promise<void>;
}> {
  const degradeReview = { value: false };
  const requests: RecordedRequest[] = [];
  const payload = {
    text: "ok",
    task: "is this plan good enough?",
    ask: "what is best?",
    expect: "proposal",
    title: "Plan",
    answer: "Ship it",
    rationale: "because",
    risks: [],
    asks: [],
    confidence: 0.7,
    work: "do part",
    acceptance: ["done"],
    return: "deliverable",
    result: "done",
    artifacts: [],
    notes: "ok",
    verdict: "accept",
    points: [],
    decision: "Ship it",
    dissent: null,
    accepted_proposals: ["Plan"],
  };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf-8");
      let body: any = undefined;
      try {
        body = raw ? JSON.parse(raw) : undefined;
      } catch {
        body = raw;
      }
      requests.push({ body });
      const user = Array.isArray(body?.messages)
        ? String(
            [...body.messages].reverse().find((message: any) => message?.role === "user")?.content ?? "",
          )
        : "";
      const isReview = user.includes("Requested payload: review");
      const content =
        isReview && degradeReview.value ? PROSE : JSON.stringify(payload);
      res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
      res.end(
        JSON.stringify({
          choices: [{ message: { content } }],
          usage: { prompt_tokens: 100, completion_tokens: 20 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    degradeReview,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

test("CLI --mode json: a terminal degraded review rejects without machine output", async () => {
  const stub = await startStub();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tb-review-degraded-cli-"));
  const argv = [
    "run",
    "is this plan good enough?",
    "--provider",
    "openai",
    "--base-url",
    `${stub.url}/v1`,
    "--api-key",
    "sk-review-secret",
    "--senior-model",
    "gpt-4o",
    "--junior-model",
    "gpt-4o",
    "--sessions-dir",
    tmp,
    "--max-rounds",
    "0",
    "--mode",
    "json",
  ];
  try {
    // Clean review: the machine object keeps its pre-feature key set.
    const clean = makeIO();
    assert.equal(await cliMain(argv, clean), 0, clean.err.join("\n"));
    assert.equal(clean.out.length, 1, clean.out.join("\n"));
    const cleanParsed = JSON.parse(clean.out[0]);
    assert.deepEqual(cleanParsed.errors, []);
    assert.equal(Object.hasOwn(cleanParsed, "review_degraded"), false);

    // Malformed review (original + repair both prose) becomes revise. With no
    // revision budget, the command rejects and never prints a decision object.
    stub.degradeReview.value = true;
    const degraded = makeIO();
    await assert.rejects(
      () => cliMain(argv, degraded),
      /review did not accept after revision budget exhausted \(verdict: revise\)/,
    );
    assert.deepEqual(degraded.out, []);
    assert.deepEqual(degraded.err, []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    await stub.close();
  }
});
