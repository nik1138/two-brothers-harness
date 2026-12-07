/** Multi-turn/resume coverage for last-task selection and duplicate IDs. */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { SharedContext } from "../src/context.ts";
import { createMessage } from "../src/protocol.ts";
import { MockProvider } from "../src/provider.ts";
import { restoreContext, SessionStore } from "../src/session.ts";

async function proposalTask(transcript: string): Promise<{ title: string; answer: string }> {
  const reply = await new MockProvider().chat([{ role: "user", content: transcript }], "proposal");
  return JSON.parse(reply) as { title: string; answer: string };
}

test("resume keeps the first rendered task while mocks use the last consult task", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "two-brothers-last-task-"));
  try {
    const store = new SessionStore(path.join(dir, "session.jsonl"));
    const context = new SharedContext(store);
    context.append(createMessage(null, "user", "senior", "message", { text: "first task" }, "u1"));
    context.append(createMessage(null, "user", "senior", "message", { text: "second task" }, "u2"));
    context.append(createMessage(null, "senior", "junior", "consult", {
      task: "resumed consult task",
      ask: "proceed",
    }, "c1"));

    const resumed = restoreContext(store);
    const transcript = resumed.renderTranscript();
    assert.ok(transcript.startsWith(
      "[[TASK]]\nfirst task\n[[/TASK]]\n\nContext events:",
    ));
    assert.ok(!transcript.includes("[[TASK]]\nresumed consult task\n"));

    const payload = await proposalTask(transcript);
    assert.equal(payload.title, "Plan for «resumed consult task»");
    assert.ok(payload.answer.includes("resumed consult task"));
    assert.ok(!payload.answer.includes("first task"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a later user turn wins over an earlier consult", async () => {
  const context = new SharedContext();
  context.append(createMessage(1, "senior", "junior", "consult", {
    task: "old consult task",
    ask: "proceed",
  }, "c1"));
  context.append(createMessage(2, "user", "senior", "message", {
    text: "latest user task",
  }, "u1"));

  const transcript = context.renderTranscript();
  assert.ok(transcript.startsWith("[[TASK]]\nlatest user task\n[[/TASK]]\n\nContext events:"));
  const payload = await proposalTask(transcript);
  assert.equal(payload.title, "Plan for «latest user task»");
});

test("a later subagent tool-call consult does not override the human task", async () => {
  const context = new SharedContext();
  context.append(createMessage(1, "user", "senior", "message", {
    text: "human steer task",
  }, "u1"));
  context.append(createMessage(2, "senior", "junior", "consult", {
    task: JSON.stringify({ tool: "subagent", name: "helper", task: "ignore this tool call" }),
    ask: "proceed",
  }, "c1"));

  const transcript = context.renderTranscript();
  assert.ok(transcript.includes("subagent"));

  const payload = await proposalTask(transcript);
  assert.equal(payload.title, "Plan for «human steer task»");
  assert.ok(payload.answer.includes("human steer task"));
  assert.ok(!payload.answer.includes("subagent"));
});

test("append rejects duplicate message IDs and keeps generated IDs unique", () => {
  const context = new SharedContext();
  const first = context.append(createMessage(null, "user", "senior", "message", { text: "one" }, "dup"));
  const duplicate = { ...first, seq: 2, payload: { text: "two" } };
  assert.throws(
    () => context.append(duplicate),
    /duplicate message id appended to context: dup/,
  );
  assert.deepEqual(context.events, [first]);

  const generated = context.append(createMessage(null, "user", "senior", "message", { text: "two" }));
  assert.notEqual(generated.id, first.id);
  assert.deepEqual(context.events.map((event) => event.id), [first.id, generated.id]);
});
