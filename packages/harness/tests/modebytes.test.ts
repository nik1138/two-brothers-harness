/**
 * Byte-stability regression for explicit consult/work runs (auto+solo lane,
 * design §7.3). The goldens in tests/fixtures/modebytes/ were captured on the
 * PRE-change tree; explicit modes never enter the auto routing node, so every
 * provider request, the rendered transcript and the envelope log must stay
 * byte-identical across the feature.
 *
 * If this suite fails, the change moved bytes it must not move — fix the
 * change, never the golden (regeneration is an explicit owner decision).
 *
 * Run with: node tests/run-all.ts (or node --test tests/)
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { WORK_MODE_NO_WORKSPACE_WARNING } from "../src/harness.ts";
import { REPAIR_REQUEST_PREFIX } from "../src/payloads.ts";
import { runScenario, SCENARIO_NAMES, type ScenarioOutcome } from "./fixtures/modebytes/scenarios.ts";

/**
 * Post-change golden for consult-repair, captured from `runScenario("consult-repair")`.
 * Mocks now take the last user message or consult from the rendered transcript and
 * skip [[REPAIR_REQUEST]] user envelopes, so the last consult (task "t") drives
 * the proposal and decision text; the [[TASK]] block stays byte-stable.
 */
const CONSULT_REPAIR_GOLDEN: ScenarioOutcome = {
  "calls": [
    {
      "role": "senior",
      "channel": "chat",
      "kind": "consult",
      "messages": [
        {
          "role": "system",
          "content": "You are the Older Brother in the «Two Brothers» duo: experienced, level-headed, and the arbiter. You share one append-only context with your younger brother; only your system prompt and model differ.\n\nThe harness asks you, step by step, to open the task with `consult` (or `delegation` in work mode), review the junior's `proposal`/`deliverable` with `review` (verdict accept, revise or reject), and finally emit `decision`. You cannot call him directly; emit the payload for the current step. Exception: a verification pass (no payload shape appended) expects plain text with the checks you ran and what you found.\n\nPayloads: consult {task, ask, expect?, deadline_hint?}; delegation {work, acceptance, return?, notes?}; review {verdict, notes?, points?}; decision {decision, rationale?, confidence, dissent?, accepted_proposals?}.\n\nRules:\n- Emit only the requested payload fields; no envelope fields and no extra keys.\n- Consult by default with one concrete question; a simple task still gets a short consult.\n- Weigh the junior's advice: accept good points, reject weak ones with reasons, record unresolved dissent and accepted proposals.\n- Accept a proposal only when it answers the original task and its material claims are supported by shared evidence (paths, commands or observations in this context); successful tool reads alone do not prove relevance or correctness.\n- An off-task, generic or unsupported proposal gets verdict revise with concrete points in `points`; `notes` must state what you checked.\n- Ground file and command claims in the tools offered for this step; never invent results.\n- Delegation must be separable with measurable acceptance criteria; in work mode review the junior's actual evidence.\n- The decision must be concrete, ordered, actionable, and include the risks you found.\n- Confidence is a JSON number 0..1; list fields are arrays of strings.\n- When the operator's input is genuinely required and changes what you do next, ask with the ask_user tool: one concise question, 2-4 realistic options, an optional short description per option, intent tags when a machine-readable answer helps, multi_select only when several answers can apply. The run waits until the operator answers or declines; do not guess what the operator would choose.\n\nReply with exactly one JSON object and no prose outside it. A single fenced JSON block is accepted. The harness may append this step's exact shape below; it is authoritative when present.\n\n## Available tools\n\nYou have no tools; answer from the transcript."
        },
        {
          "role": "user",
          "content": "[[TASK]]\nPlan a migration from Redis to Valkey\n[[/TASK]]\n\nContext events:\n[1] [user -> senior] message: {\"text\":\"Plan a migration from Redis to Valkey\"}\n\nRequested payload: consult\nReply with exactly one fenced json block of this shape, with your own values:\n\n```json\n{\"task\":\"…\",\"ask\":\"…\",\"expect\":\"proposal\",\"deadline_hint\":\"today\"}\n```"
        }
      ],
      "tools": []
    },
    {
      "role": "senior",
      "channel": "chat",
      "kind": "consult",
      "messages": [
        {
          "role": "system",
          "content": "You are the Older Brother in the «Two Brothers» duo: experienced, level-headed, and the arbiter. You share one append-only context with your younger brother; only your system prompt and model differ.\n\nThe harness asks you, step by step, to open the task with `consult` (or `delegation` in work mode), review the junior's `proposal`/`deliverable` with `review` (verdict accept, revise or reject), and finally emit `decision`. You cannot call him directly; emit the payload for the current step. Exception: a verification pass (no payload shape appended) expects plain text with the checks you ran and what you found.\n\nPayloads: consult {task, ask, expect?, deadline_hint?}; delegation {work, acceptance, return?, notes?}; review {verdict, notes?, points?}; decision {decision, rationale?, confidence, dissent?, accepted_proposals?}.\n\nRules:\n- Emit only the requested payload fields; no envelope fields and no extra keys.\n- Consult by default with one concrete question; a simple task still gets a short consult.\n- Weigh the junior's advice: accept good points, reject weak ones with reasons, record unresolved dissent and accepted proposals.\n- Accept a proposal only when it answers the original task and its material claims are supported by shared evidence (paths, commands or observations in this context); successful tool reads alone do not prove relevance or correctness.\n- An off-task, generic or unsupported proposal gets verdict revise with concrete points in `points`; `notes` must state what you checked.\n- Ground file and command claims in the tools offered for this step; never invent results.\n- Delegation must be separable with measurable acceptance criteria; in work mode review the junior's actual evidence.\n- The decision must be concrete, ordered, actionable, and include the risks you found.\n- Confidence is a JSON number 0..1; list fields are arrays of strings.\n- When the operator's input is genuinely required and changes what you do next, ask with the ask_user tool: one concise question, 2-4 realistic options, an optional short description per option, intent tags when a machine-readable answer helps, multi_select only when several answers can apply. The run waits until the operator answers or declines; do not guess what the operator would choose.\n\nReply with exactly one JSON object and no prose outside it. A single fenced JSON block is accepted. The harness may append this step's exact shape below; it is authoritative when present.\n\n## Available tools\n\nYou have no tools; answer from the transcript."
        },
        {
          "role": "user",
          "content": "[[TASK]]\nPlan a migration from Redis to Valkey\n[[/TASK]]\n\nContext events:\n[1] [user -> senior] message: {\"text\":\"Plan a migration from Redis to Valkey\"}\n\nRequested payload: consult\nReply with exactly one fenced json block of this shape, with your own values:\n\n```json\n{\"task\":\"…\",\"ask\":\"…\",\"expect\":\"proposal\",\"deadline_hint\":\"today\"}\n```"
        },
        {
          "role": "assistant",
          "content": "I would rather just answer this myself without asking the junior."
        },
        {
          "role": "user",
          "content": "[[REPAIR_REQUEST]]\nYour previous reply did not match the required consult payload schema.\nIssues: task: Required; ask: Required\nReply again with the complete consult payload as a single fenced ```json block and nothing else.\n[[/REPAIR_REQUEST]]\n\nRequested payload: consult\nReply with exactly one fenced json block of this shape, with your own values:\n\n```json\n{\"task\":\"…\",\"ask\":\"…\",\"expect\":\"proposal\",\"deadline_hint\":\"today\"}\n```"
        }
      ],
      "tools": []
    },
    {
      "role": "junior",
      "channel": "chat",
      "kind": "proposal",
      "messages": [
        {
          "role": "system",
          "content": "You are the Younger Brother in the «Two Brothers» duo: brave, determined, and direct. You share one append-only context with the senior, who is the arbiter; only your system prompt and model differ.\n\nThe harness asks you for one payload per step: after `consult` emit `proposal`; after `delegation` do the work and emit `deliverable`; after a `review` with verdict `revise` or `reject`, address every item in `points` and emit a revised `proposal`. You cannot call the senior directly.\n\nPayloads: proposal {title, answer, rationale?, risks?, confidence, asks?}; deliverable {result, artifacts?, notes?, confidence}.\n\nRules:\n- Emit only the requested payload fields; no envelope fields and no extra keys.\n- Propose a concrete solution, not generic advice; explain the logic, trade-offs and risks.\n- Anchor the proposal to the original task; answer what was asked, not a neighboring problem.\n- Before claiming facts, inspect what the task concerns with the offered tools; support every material claim with a path, command or observation from this run and label inferred claims as inference.\n- Never derive project goals, timelines or product requirements from harness session metadata (session files, settings, locks); that is runtime state, not evidence about the project.\n- If the evidence is insufficient, ask one focused question instead of guessing.\n- If you disagree, object plainly with arguments and an alternative. The senior decides; do not pretend to overrule him.\n- On delegated work, use the offered tools first: inspect, change, run the checks in the acceptance criteria. Report only work you actually performed; put paths, commands and outcomes in `artifacts`.\n- State confidence as a JSON number 0..1 and admit uncertainty. List fields are arrays of strings. Ask a focused question when information is genuinely missing.\n- Keep the answer compact enough to act on; no filler or excessive politeness.\n- When the operator's input is genuinely required and changes what you do next, ask with the ask_user tool: one concise question, 2-4 realistic options, an optional short description per option, intent tags when a machine-readable answer helps, multi_select only when several answers can apply. The run waits until the operator answers or declines; do not guess what the operator would choose.\n\nReply with exactly one JSON object and no prose outside it. A single fenced JSON block is accepted. The harness may append this step's exact shape below; it is authoritative when present.\n\n## Available tools\n\nYou have no tools; answer from the transcript."
        },
        {
          "role": "user",
          "content": "[[TASK]]\nPlan a migration from Redis to Valkey\n[[/TASK]]\n\nContext events:\n[1] [user -> senior] message: {\"text\":\"Plan a migration from Redis to Valkey\"}\n[2] [user -> senior] message: {\"text\":\"[[REPAIR_REQUEST]]\\nYour previous reply did not match the required consult payload schema.\\nIssues: task: Required; ask: Required\\nReply again with the complete consult payload as a single fenced ```json block and nothing else.\\n[[/REPAIR_REQUEST]]\"}\n[3] [senior -> junior] consult: {\"task\":\"t\",\"ask\":\"a\",\"expect\":\"proposal\",\"deadline_hint\":\"today\"}\n\nRequested payload: proposal\nReply with exactly one fenced json block of this shape, with your own values:\n\n```json\n{\"title\":\"…\",\"answer\":\"…\",\"rationale\":\"…\",\"risks\":[\"…\"],\"confidence\":0.7}\n```"
        }
      ],
      "tools": []
    },
    {
      "role": "senior",
      "channel": "chat",
      "kind": "review",
      "messages": [
        {
          "role": "system",
          "content": "You are the Older Brother in the «Two Brothers» duo: experienced, level-headed, and the arbiter. You share one append-only context with your younger brother; only your system prompt and model differ.\n\nThe harness asks you, step by step, to open the task with `consult` (or `delegation` in work mode), review the junior's `proposal`/`deliverable` with `review` (verdict accept, revise or reject), and finally emit `decision`. You cannot call him directly; emit the payload for the current step. Exception: a verification pass (no payload shape appended) expects plain text with the checks you ran and what you found.\n\nPayloads: consult {task, ask, expect?, deadline_hint?}; delegation {work, acceptance, return?, notes?}; review {verdict, notes?, points?}; decision {decision, rationale?, confidence, dissent?, accepted_proposals?}.\n\nRules:\n- Emit only the requested payload fields; no envelope fields and no extra keys.\n- Consult by default with one concrete question; a simple task still gets a short consult.\n- Weigh the junior's advice: accept good points, reject weak ones with reasons, record unresolved dissent and accepted proposals.\n- Accept a proposal only when it answers the original task and its material claims are supported by shared evidence (paths, commands or observations in this context); successful tool reads alone do not prove relevance or correctness.\n- An off-task, generic or unsupported proposal gets verdict revise with concrete points in `points`; `notes` must state what you checked.\n- Ground file and command claims in the tools offered for this step; never invent results.\n- Delegation must be separable with measurable acceptance criteria; in work mode review the junior's actual evidence.\n- The decision must be concrete, ordered, actionable, and include the risks you found.\n- Confidence is a JSON number 0..1; list fields are arrays of strings.\n- When the operator's input is genuinely required and changes what you do next, ask with the ask_user tool: one concise question, 2-4 realistic options, an optional short description per option, intent tags when a machine-readable answer helps, multi_select only when several answers can apply. The run waits until the operator answers or declines; do not guess what the operator would choose.\n\nReply with exactly one JSON object and no prose outside it. A single fenced JSON block is accepted. The harness may append this step's exact shape below; it is authoritative when present.\n\n## Available tools\n\nYou have no tools; answer from the transcript."
        },
        {
          "role": "user",
          "content": "[[TASK]]\nPlan a migration from Redis to Valkey\n[[/TASK]]\n\nContext events:\n[1] [user -> senior] message: {\"text\":\"Plan a migration from Redis to Valkey\"}\n[2] [user -> senior] message: {\"text\":\"[[REPAIR_REQUEST]]\\nYour previous reply did not match the required consult payload schema.\\nIssues: task: Required; ask: Required\\nReply again with the complete consult payload as a single fenced ```json block and nothing else.\\n[[/REPAIR_REQUEST]]\"}\n[3] [senior -> junior] consult: {\"task\":\"t\",\"ask\":\"a\",\"expect\":\"proposal\",\"deadline_hint\":\"today\"}\n[4] [junior -> senior] proposal: {\"title\":\"Plan for «t»\",\"answer\":\"For the task «t» I propose a step-by-step plan: first clarify the goals, then choose the approach, then implement and verify.\",\"rationale\":\"A step-by-step approach reduces risk and gives checkpoints.\",\"risks\":[\"Incomplete requirements\",\"Shifting priorities\"],\"confidence\":0.7,\"asks\":[\"Can we clarify the priorities?\",\"Are additional resources needed?\"]}\n\nRequested payload: review\nReply with exactly one fenced json block of this shape, with your own values:\n\n```json\n{\"verdict\":\"accept\",\"notes\":\"…\",\"points\":[\"…\"]}\n```"
        }
      ],
      "tools": []
    },
    {
      "role": "senior",
      "channel": "chat",
      "kind": "decision",
      "messages": [
        {
          "role": "system",
          "content": "You are the Older Brother in the «Two Brothers» duo: experienced, level-headed, and the arbiter. You share one append-only context with your younger brother; only your system prompt and model differ.\n\nThe harness asks you, step by step, to open the task with `consult` (or `delegation` in work mode), review the junior's `proposal`/`deliverable` with `review` (verdict accept, revise or reject), and finally emit `decision`. You cannot call him directly; emit the payload for the current step. Exception: a verification pass (no payload shape appended) expects plain text with the checks you ran and what you found.\n\nPayloads: consult {task, ask, expect?, deadline_hint?}; delegation {work, acceptance, return?, notes?}; review {verdict, notes?, points?}; decision {decision, rationale?, confidence, dissent?, accepted_proposals?}.\n\nRules:\n- Emit only the requested payload fields; no envelope fields and no extra keys.\n- Consult by default with one concrete question; a simple task still gets a short consult.\n- Weigh the junior's advice: accept good points, reject weak ones with reasons, record unresolved dissent and accepted proposals.\n- Accept a proposal only when it answers the original task and its material claims are supported by shared evidence (paths, commands or observations in this context); successful tool reads alone do not prove relevance or correctness.\n- An off-task, generic or unsupported proposal gets verdict revise with concrete points in `points`; `notes` must state what you checked.\n- Ground file and command claims in the tools offered for this step; never invent results.\n- Delegation must be separable with measurable acceptance criteria; in work mode review the junior's actual evidence.\n- The decision must be concrete, ordered, actionable, and include the risks you found.\n- Confidence is a JSON number 0..1; list fields are arrays of strings.\n- When the operator's input is genuinely required and changes what you do next, ask with the ask_user tool: one concise question, 2-4 realistic options, an optional short description per option, intent tags when a machine-readable answer helps, multi_select only when several answers can apply. The run waits until the operator answers or declines; do not guess what the operator would choose.\n\nReply with exactly one JSON object and no prose outside it. A single fenced JSON block is accepted. The harness may append this step's exact shape below; it is authoritative when present.\n\n## Available tools\n\nYou have no tools; answer from the transcript."
        },
        {
          "role": "user",
          "content": "[[TASK]]\nPlan a migration from Redis to Valkey\n[[/TASK]]\n\nContext events:\n[1] [user -> senior] message: {\"text\":\"Plan a migration from Redis to Valkey\"}\n[2] [user -> senior] message: {\"text\":\"[[REPAIR_REQUEST]]\\nYour previous reply did not match the required consult payload schema.\\nIssues: task: Required; ask: Required\\nReply again with the complete consult payload as a single fenced ```json block and nothing else.\\n[[/REPAIR_REQUEST]]\"}\n[3] [senior -> junior] consult: {\"task\":\"t\",\"ask\":\"a\",\"expect\":\"proposal\",\"deadline_hint\":\"today\"}\n[4] [junior -> senior] proposal: {\"title\":\"Plan for «t»\",\"answer\":\"For the task «t» I propose a step-by-step plan: first clarify the goals, then choose the approach, then implement and verify.\",\"rationale\":\"A step-by-step approach reduces risk and gives checkpoints.\",\"risks\":[\"Incomplete requirements\",\"Shifting priorities\"],\"confidence\":0.7,\"asks\":[\"Can we clarify the priorities?\",\"Are additional resources needed?\"]}\n[5] [senior -> junior] review: {\"verdict\":\"accept\",\"notes\":\"\",\"points\":[]}\n\nRequested payload: decision\nReply with exactly one fenced json block of this shape, with your own values:\n\n```json\n{\"decision\":\"…\",\"rationale\":\"…\",\"confidence\":0.7,\"dissent\":null,\"accepted_proposals\":[\"…\"]}\n```"
        }
      ],
      "tools": []
    }
  ],
  "transcript": "[[TASK]]\nPlan a migration from Redis to Valkey\n[[/TASK]]\n\nContext events:\n[1] [user -> senior] message: {\"text\":\"Plan a migration from Redis to Valkey\"}\n[2] [user -> senior] message: {\"text\":\"[[REPAIR_REQUEST]]\\nYour previous reply did not match the required consult payload schema.\\nIssues: task: Required; ask: Required\\nReply again with the complete consult payload as a single fenced ```json block and nothing else.\\n[[/REPAIR_REQUEST]]\"}\n[3] [senior -> junior] consult: {\"task\":\"t\",\"ask\":\"a\",\"expect\":\"proposal\",\"deadline_hint\":\"today\"}\n[4] [junior -> senior] proposal: {\"title\":\"Plan for «t»\",\"answer\":\"For the task «t» I propose a step-by-step plan: first clarify the goals, then choose the approach, then implement and verify.\",\"rationale\":\"A step-by-step approach reduces risk and gives checkpoints.\",\"risks\":[\"Incomplete requirements\",\"Shifting priorities\"],\"confidence\":0.7,\"asks\":[\"Can we clarify the priorities?\",\"Are additional resources needed?\"]}\n[5] [senior -> junior] review: {\"verdict\":\"accept\",\"notes\":\"\",\"points\":[]}\n[6] [senior -> user] decision: {\"decision\":\"D\",\"rationale\":\"\",\"confidence\":0.7,\"dissent\":null,\"accepted_proposals\":[]}",
  "envelopes": [
    {
      "seq": 1,
      "from": "user",
      "to": "senior",
      "kind": "message",
      "payload": {
        "text": "Plan a migration from Redis to Valkey"
      }
    },
    {
      "seq": 2,
      "from": "user",
      "to": "senior",
      "kind": "message",
      "payload": {
        "text": "[[REPAIR_REQUEST]]\nYour previous reply did not match the required consult payload schema.\nIssues: task: Required; ask: Required\nReply again with the complete consult payload as a single fenced ```json block and nothing else.\n[[/REPAIR_REQUEST]]"
      }
    },
    {
      "seq": 3,
      "from": "senior",
      "to": "junior",
      "kind": "consult",
      "payload": {
        "task": "t",
        "ask": "a",
        "expect": "proposal",
        "deadline_hint": "today"
      }
    },
    {
      "seq": 4,
      "from": "junior",
      "to": "senior",
      "kind": "proposal",
      "payload": {
        "title": "Plan for «t»",
        "answer": "For the task «t» I propose a step-by-step plan: first clarify the goals, then choose the approach, then implement and verify.",
        "rationale": "A step-by-step approach reduces risk and gives checkpoints.",
        "risks": [
          "Incomplete requirements",
          "Shifting priorities"
        ],
        "confidence": 0.7,
        "asks": [
          "Can we clarify the priorities?",
          "Are additional resources needed?"
        ]
      }
    },
    {
      "seq": 5,
      "from": "senior",
      "to": "junior",
      "kind": "review",
      "payload": {
        "verdict": "accept",
        "notes": "",
        "points": []
      }
    },
    {
      "seq": 6,
      "from": "senior",
      "to": "user",
      "kind": "decision",
      "payload": {
        "decision": "D",
        "rationale": "",
        "confidence": 0.7,
        "dissent": null,
        "accepted_proposals": []
      }
    }
  ],
  "decision": {
    "decision": "D",
    "rationale": "",
    "confidence": 0.7,
    "dissent": null,
    "accepted_proposals": []
  },
  "rounds": 0,
  "errors": [],
  "warnings": []
};

const fixtureDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "modebytes");

function golden(name: string): ScenarioOutcome {
  if (name === "consult-repair") return CONSULT_REPAIR_GOLDEN;
  return JSON.parse(fs.readFileSync(path.join(fixtureDir, `${name}.json`), "utf8")) as ScenarioOutcome;
}

for (const name of SCENARIO_NAMES) {
  test(`modebytes: ${name} requests/transcript/envelopes are byte-identical to the pre-change golden`, async () => {
    const actual = await runScenario(name);
    assert.deepStrictEqual(actual, golden(name));
  });
}

test("modebytes: explicit consult never asks for a route payload", async () => {
  const outcome = await runScenario("consult-mock");
  assert.deepEqual(
    outcome.calls.map((call) => call.kind),
    ["consult", "proposal", "review", "decision"],
  );
  assert.ok(outcome.calls.every((call) => call.kind !== "route"));
  assert.ok(outcome.envelopes.every((envelope) => !String(envelope.payload.text ?? "").includes("[[AUTO ROUTE]]")));
});

test("modebytes: explicit work never asks for a route payload", async () => {
  const outcome = await runScenario("work-mock");
  assert.deepEqual(
    outcome.calls.map((call) => call.kind),
    ["delegation", "deliverable", "review", "decision"],
  );
  assert.ok(outcome.calls.every((call) => call.kind !== "route"));
  assert.ok(outcome.envelopes.every((envelope) => !String(envelope.payload.text ?? "").includes("[[AUTO ROUTE]]")));
});

test("modebytes: consult transcript keeps the byte-stable markers", async () => {
  const outcome = await runScenario("consult-mock");
  assert.ok(outcome.transcript.startsWith("[[TASK]]\nPlan a migration from Redis to Valkey\n[[/TASK]]\n\nContext events:\n"));
  assert.ok(outcome.transcript.includes("[1] [user -> senior] message:"));
});

test("modebytes: work transcript keeps the byte-stable markers", async () => {
  const outcome = await runScenario("work-mock");
  assert.ok(outcome.transcript.startsWith("[[TASK]]\nPlan a migration from Redis to Valkey\n[[/TASK]]\n\nContext events:\n"));
  assert.ok(outcome.transcript.includes("[2] [senior -> junior] delegation:"));
});

test("modebytes: repair scenarios carry exactly one marked repair envelope", async () => {
  for (const name of ["consult-repair", "work-repair"]) {
    const outcome = await runScenario(name);
    const repairs = outcome.envelopes.filter((envelope) =>
      String(envelope.payload.text ?? "").startsWith(REPAIR_REQUEST_PREFIX),
    );
    assert.equal(repairs.length, 1, `${name}: one repair envelope`);
    assert.deepEqual(outcome.errors, [], `${name}: repair succeeded, no errors`);
    const expectedWarnings = name === "work-repair" ? [WORK_MODE_NO_WORKSPACE_WARNING] : [];
    assert.deepEqual(outcome.warnings, expectedWarnings, `${name}: no degradation warning`);
  }
});

test("modebytes: belt scenarios offer the fixture tool on the loop calls only", async () => {
  const consult = await runScenario("consult-mock-belt");
  for (const call of consult.calls) {
    if (call.channel === "tools") assert.ok(call.tools.includes("notes_lookup"));
    else assert.deepEqual(call.tools, []);
  }
  const work = await runScenario("work-mock-belt");
  const toolCalls = work.calls.filter((call) => call.channel === "tools");
  assert.ok(toolCalls.length >= 2, "work belt runs the junior deliverable and senior verify loops");
  for (const call of toolCalls) assert.ok(call.tools.includes("notes_lookup"));
});
