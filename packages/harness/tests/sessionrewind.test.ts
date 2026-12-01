/**
 * Session rewind tests (`src/sessionrewind.ts`): the operator-turn boundary
 * rule, the backwards cut with the compaction floor, clamping/validation and
 * the real-store round trip through `SessionStore.rewrite()`.
 *
 * Hermetic: temp dirs only, no network, no harness provider calls except the
 * offline mock provider for the round-trip fixtures.
 * Run with: node --test tests/sessionrewind.test.ts (or node tests/run-all.ts)
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { resolveConfig } from "../src/config.ts";
import {
  COMPACTION_SUMMARY_PREFIX,
  COMPACTION_SUMMARY_SUFFIX,
  isCompactionSummary,
} from "../src/compaction.ts";
import { SharedContext } from "../src/context.ts";
import { TwoBrothersHarness, AUTO_ROUTE_PREFIX, STEERING_PREFIX } from "../src/harness.ts";
import { renderFileBlock, renderSkillLoadedBlock } from "../src/mentions.ts";
import { SessionMetadataStore } from "../src/metadata.ts";
import {
  REPAIR_REQUEST_PREFIX,
  REPAIR_REQUEST_SUFFIX,
} from "../src/payloads.ts";
import { createMessage, type Message } from "../src/protocol.ts";
import { restoreContext, SessionError, SessionStore } from "../src/session.ts";
import {
  computeRewindCut,
  findOperatorTurns,
  MAX_REWIND_TURNS,
  MIN_REWIND_TURNS,
  readSessionRevisionSnapshot,
  rewindSession,
  rewindSessionFromVerifiedBytes,
  SESSION_REWIND_STALE_DETAIL,
  SESSION_REWIND_UNREADABLE_DETAIL,
  sessionFileSignature,
  sessionRevisionForBytes,
  validateRewindTurns,
  verifiedRewindRefusal,
} from "../src/sessionrewind.ts";

function tmpdir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "two-brothers-rewind-"));
}

/** Renumber one fixture so every envelope has its dense in-array seq. */
function seqd(events: Message[]): Message[] {
  return events.map((event, index) => ({ ...event, seq: index + 1 }));
}

/** One complete cooperation turn: task + consult + proposal + review + decision. */
function turn(startSeq: number, task: string): Message[] {
  return [
    createMessage(startSeq, "user", "senior", "message", { text: task }),
    createMessage(startSeq + 1, "senior", "junior", "consult", {
      task,
      ask: "Where do we start?",
    }),
    createMessage(startSeq + 2, "junior", "senior", "proposal", {
      title: task,
      answer: "Do the work.",
    }),
    createMessage(startSeq + 3, "senior", "junior", "review", { verdict: "accept" }),
    createMessage(startSeq + 4, "senior", "user", "decision", { decision: "final" }),
  ];
}

/** A session of `tasks` complete turns, dense seq 1..N. */
function sessionOf(tasks: readonly string[]): Message[] {
  return seqd(tasks.flatMap((task, index) => turn(index * 5 + 1, task)));
}

function summaryEvent(seq: number, body = "## Goal\nrewind the last task"): Message {
  return createMessage(seq, "user", "senior", "message", {
    text: `${COMPACTION_SUMMARY_PREFIX}${body}${COMPACTION_SUMMARY_SUFFIX}`,
  });
}

function repairEvent(seq: number, to: "senior" | "junior" = "senior"): Message {
  return createMessage(seq, "user", to, "message", {
    text: `${REPAIR_REQUEST_PREFIX}\nfix the payload\n${REPAIR_REQUEST_SUFFIX}`,
  });
}

function steeringEvent(seq: number): Message {
  return createMessage(seq, "user", "senior", "message", {
    text: `${STEERING_PREFIX}also mention the tests`,
  });
}

function skillEvent(seq: number, to: "senior" | "junior" = "senior"): Message {
  return createMessage(seq, "user", to, "message", {
    text: renderSkillLoadedBlock("checklist", "1. run the tests"),
  });
}

function fileEvent(seq: number): Message {
  return createMessage(seq, "user", "senior", "message", {
    text: renderFileBlock("notes/a.txt", "hello"),
  });
}

function mockHarness(): TwoBrothersHarness {
  return new TwoBrothersHarness(resolveConfig({ provider: "mock", mode: "consult" }));
}

// --------------------------------------------------------------------------- //
// operator-turn boundary rule
// --------------------------------------------------------------------------- //

test("findOperatorTurns: returns every real operator task in file order", () => {
  const events = sessionOf(["first task", "second task", "third task"]);
  const turns = findOperatorTurns(events);
  assert.deepEqual(
    turns.map((turn) => turn.index),
    [0, 5, 10],
    "a turn starts at its task envelope",
  );
  assert.deepEqual(
    turns.map((turn) => turn.text),
    ["first task", "second task", "third task"],
  );
  assert.equal(findOperatorTurns([]).length, 0);
});

test("findOperatorTurns: harness/app-generated user envelopes are not task boundaries", () => {
  const events = seqd([
    createMessage(1, "user", "senior", "message", { text: "one" }),
    summaryEvent(2),
    repairEvent(3, "senior"),
    repairEvent(4, "junior"),
    steeringEvent(5),
    skillEvent(6, "senior"),
    skillEvent(7, "junior"),
    fileEvent(8),
    createMessage(9, "user", "junior", "message", { text: "not a task" }),
    createMessage(10, "user", "senior", "message", { text: "two" }),
  ]);
  assert.deepEqual(
    findOperatorTurns(events).map((turn) => turn.index),
    [0, 9],
    "only the two real tasks are boundaries",
  );
});

test("findOperatorTurns: blank and malformed records are tolerated, never thrown on", () => {
  const blank = seqd([createMessage(1, "user", "senior", "message", { text: "   " })]);
  assert.deepEqual(findOperatorTurns(blank), []);

  const junk = [
    null,
    undefined,
    [],
    {},
    { from: "user" },
    { from: "user", kind: "message", payload: null },
    { from: "user", to: "senior", kind: "message", payload: { text: 42 } },
    { from: "user", to: "senior", kind: "message" },
    { from: "user", to: "senior", kind: "consult", payload: { text: "x" } },
  ] as unknown as Message[];
  assert.deepEqual(findOperatorTurns(junk), []);
  const cut = computeRewindCut(junk, 1);
  assert.equal(cut.removedCount, 0);
  assert.match(cut.reason, /no operator turns/);
});

// --------------------------------------------------------------------------- //
// cut semantics
// --------------------------------------------------------------------------- //

test("computeRewindCut: rewind 1 cuts exactly the last turn and preserves the kept prefix", () => {
  const events = sessionOf(["one", "two", "three"]);
  const cut = computeRewindCut(events, 1);
  assert.equal(cut.cutIndex, 10);
  assert.equal(cut.keptCount, 10);
  assert.equal(cut.removedCount, 5);
  assert.equal(cut.turns, 1);
  assert.equal(cut.requestedTurns, 1);
  assert.equal(cut.stoppedAtCompaction, false);
  assert.equal(cut.stopsBefore, "operator-turn");
  assert.deepEqual(
    events.slice(0, cut.cutIndex).map((event) => event.seq),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    "the kept prefix is byte-identical and stays dense",
  );
  assert.equal(events[cut.cutIndex]?.payload.text, "three", "the cut starts at the task");
  assert.deepEqual(cut, computeRewindCut(events, 1), "deterministic");
});

test("computeRewindCut: rewind 2 cuts the last two turns; requested == available is not a clamp", () => {
  const events = sessionOf(["one", "two", "three"]);
  const cut = computeRewindCut(events, 2);
  assert.equal(cut.cutIndex, 5);
  assert.equal(cut.turns, 2);
  assert.equal(cut.stopsBefore, "operator-turn");
  assert.equal(cut.stoppedAtCompaction, false);
  assert.equal(events[cut.cutIndex]?.payload.text, "two");

  const all = computeRewindCut(events, 3);
  assert.equal(all.cutIndex, 0);
  assert.equal(all.removedCount, 15);
  assert.equal(all.turns, 3);
  assert.equal(all.stopsBefore, "operator-turn");
});

test("computeRewindCut: a request deeper than the session clamps at session start honestly", () => {
  const events = sessionOf(["one", "two", "three"]);
  const cut = computeRewindCut(events, 99);
  assert.equal(cut.cutIndex, 0);
  assert.equal(cut.removedCount, 15);
  assert.equal(cut.turns, 3);
  assert.equal(cut.requestedTurns, 99);
  assert.equal(cut.stopsBefore, "session-start");
  assert.equal(cut.stoppedAtCompaction, false);
  assert.match(cut.reason, /session start is the boundary/);
});

test("computeRewindCut: a single-turn session can be rewound to an empty session", () => {
  const events = sessionOf(["only task"]);
  const cut = computeRewindCut(events, 1);
  assert.equal(cut.cutIndex, 0);
  assert.equal(cut.removedCount, 5);
  assert.equal(cut.turns, 1);
  assert.equal(cut.stoppedAtCompaction, false);
  assert.equal(cut.stopsBefore, "operator-turn");
});

test("computeRewindCut: invalid depths and empty/no-turn sessions are honest no-ops", () => {
  const events = sessionOf(["one"]);
  for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const cut = computeRewindCut(events, bad);
    assert.equal(cut.removedCount, 0, String(bad));
    assert.equal(cut.cutIndex, events.length, String(bad));
    assert.match(cut.reason, /positive whole number/, String(bad));
  }
  const empty = computeRewindCut([], 1);
  assert.equal(empty.removedCount, 0);
  assert.equal(empty.keptCount, 0);
  assert.equal(empty.turns, 0);
  assert.match(empty.reason, /no operator turns/);

  const brotherOnly = seqd([
    createMessage(1, "senior", "junior", "consult", { task: "t", ask: "a" }),
    createMessage(2, "junior", "senior", "proposal", { title: "t", answer: "a" }),
  ]);
  const noTasks = computeRewindCut(brotherOnly, 1);
  assert.equal(noTasks.removedCount, 0);
  assert.match(noTasks.reason, /no operator turns/);
});

test("computeRewindCut: never mutates the events array or its envelopes", () => {
  const events = sessionOf(["one", "two"]);
  const before = JSON.stringify(events);
  computeRewindCut(events, 2);
  assert.equal(JSON.stringify(events), before);
});

// --------------------------------------------------------------------------- //
// compaction floor
// --------------------------------------------------------------------------- //

test("computeRewindCut: a compaction summary is never removed, and the clamp is reported", () => {
  // [turn one][summary][turn two][turn three] — the summary must stay kept.
  const events = seqd([
    ...turn(1, "one"),
    summaryEvent(6),
    ...turn(7, "two"),
    ...turn(12, "three"),
  ]);
  const summaryIndex = 5;

  const one = computeRewindCut(events, 1);
  assert.equal(one.cutIndex, 11);
  assert.equal(one.stoppedAtCompaction, false);

  const two = computeRewindCut(events, 2);
  assert.equal(two.cutIndex, 6, "turn two's task starts right after the summary");
  assert.equal(two.turns, 2);
  assert.equal(two.stoppedAtCompaction, false, "depth 2 exactly matches the rewindable turns");

  const tooDeep = computeRewindCut(events, 3);
  assert.equal(tooDeep.cutIndex, 6);
  assert.equal(tooDeep.turns, 2, "clamped to the turns after the summary");
  assert.equal(tooDeep.removedCount, events.length - 6);
  assert.equal(tooDeep.stoppedAtCompaction, true);
  assert.equal(tooDeep.stopsBefore, "compaction-summary");
  assert.match(tooDeep.reason, /compaction summary/);
  const kept = events.slice(0, tooDeep.cutIndex);
  assert.equal(kept[summaryIndex] !== undefined && isCompactionSummary(kept[summaryIndex]!), true);
  assert.equal(isCompactionSummary(kept[kept.length - 1]!), true, "the summary is the last kept row");
});

test("computeRewindCut: turns covered by the summary are not rewindable at all", () => {
  const events = seqd([...turn(1, "one"), summaryEvent(6)]);
  const cut = computeRewindCut(events, 1);
  assert.equal(cut.removedCount, 0);
  assert.equal(cut.keptCount, events.length);
  assert.equal(cut.stoppedAtCompaction, true);
  assert.equal(cut.stopsBefore, "compaction-summary");
  assert.match(cut.reason, /covered by a compaction summary/);
});

test("computeRewindCut: the last of several summaries is the floor", () => {
  const events = seqd([
    ...turn(1, "one"),
    summaryEvent(6),
    ...turn(7, "two"),
    summaryEvent(12),
    ...turn(13, "three"),
  ]);
  const cut = computeRewindCut(events, 1);
  assert.equal(cut.cutIndex, 12);
  assert.equal(cut.stoppedAtCompaction, false);
  const deeper = computeRewindCut(events, 2);
  assert.equal(deeper.cutIndex, 12, "only turn three lives after the last summary");
  assert.equal(deeper.turns, 1);
  assert.equal(deeper.stoppedAtCompaction, true);
  assert.equal(isCompactionSummary(events[deeper.cutIndex - 1]!), true);
});

// --------------------------------------------------------------------------- //
// attached-context absorption
// --------------------------------------------------------------------------- //

test("computeRewindCut: attachment blocks immediately before the removed task go with it", () => {
  const events = seqd([
    ...turn(1, "one"),
    fileEvent(6),
    skillEvent(7),
    ...turn(8, "two"),
  ]);
  const cut = computeRewindCut(events, 1);
  assert.equal(cut.cutIndex, 5, "the cut starts before both attachments");
  assert.equal(cut.removedCount, events.length - 5);
  assert.deepEqual(
    events.slice(cut.cutIndex).map((event) => event.kind),
    ["message", "message", "message", "consult", "proposal", "review", "decision"],
    "both attachments and the whole turn are removed",
  );
  assert.match(String(events[5]?.payload.text), /^<file /);
  assert.match(String(events[6]?.payload.text), /^<skill-loaded /);

  // Attachments that are not immediately before the task stay kept: no
  // backwards absorption across an unrelated envelope.
  const spaced = seqd([
    ...turn(1, "one"),
    fileEvent(6),
    createMessage(7, "senior", "user", "decision", { decision: "final" }),
    ...turn(8, "two"),
  ]);
  const spacedCut = computeRewindCut(spaced, 1);
  assert.equal(spacedCut.cutIndex, 7, "the intervening envelope stops the absorption");
});

// --------------------------------------------------------------------------- //
// depth validation
// --------------------------------------------------------------------------- //

test("validateRewindTurns: strict bounded integers only", () => {
  for (const value of [MIN_REWIND_TURNS, 2, MAX_REWIND_TURNS]) {
    assert.deepEqual(validateRewindTurns(value), { ok: true, turns: value });
  }
  for (const value of [
    0,
    -1,
    MAX_REWIND_TURNS + 1,
    1.5,
    "2",
    "",
    null,
    undefined,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    {},
    [],
  ]) {
    const parsed = validateRewindTurns(value);
    assert.equal(parsed.ok, false, JSON.stringify(value));
    if (!parsed.ok) assert.match(parsed.error, /rewind turns must be/);
  }
});

// --------------------------------------------------------------------------- //
// real-store round trip
// --------------------------------------------------------------------------- //

test("rewindSession: 3-turn session, rewind 1 then 2, dense seq and resume keep working", async () => {
  const dir = tmpdir();
  try {
    const store = new SessionStore(path.join(dir, "s.jsonl"));
    const harness = mockHarness();
    // One context per session (the CLI keeps one context and appends turns to
    // it), so `seq` stays dense across the three turns like a real session.
    const ctx = new SharedContext(store);
    for (const task of ["task one", "task two", "task three"]) {
      await harness.run(task, ctx);
    }
    const original = store.load();
    assert.equal(original.length, 15);
    assert.deepEqual(original.map((event) => event.seq), Array.from({ length: 15 }, (_, i) => i + 1));
    const meta = new SessionMetadataStore(dir);
    meta.save("s.jsonl", { title: "Rewind fixture" });
    const metaPath = path.join(dir, "s.meta.json");
    const metaBefore = fs.readFileSync(metaPath, "utf-8");

    const pure = computeRewindCut(original, 1);
    const first = rewindSession(store, 1);
    assert.equal(first.rewritten, true);
    assert.deepEqual(first.cut, pure, "the store path uses the pure helper");
    assert.equal(first.path, store.path);
    const kept = store.load();
    assert.equal(kept.length, 10);
    assert.deepEqual(kept, original.slice(0, pure.cutIndex), "kept envelopes are byte-identical");
    assert.deepEqual(kept.map((event) => event.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.equal(kept[9]?.kind, "decision");

    // Resume after a rewind: the next append continues the dense sequence.
    const restored = restoreContext(store);
    assert.equal(restored.events.length, 10);
    restored.makeAndAppend("user", "senior", "message", { text: "retyped task" });
    assert.equal(store.load().length, 11);
    assert.equal(store.load()[10]?.seq, 11);

    // Rewind 2 now removes the two older turns ("retyped task" is a third).
    const second = rewindSession(store, 2);
    assert.equal(second.rewritten, true);
    assert.equal(second.cut.turns, 2);
    assert.equal(second.cut.cutIndex, 5);
    assert.equal(store.load().length, 5);
    assert.equal(store.load().every((event) => event.seq >= 1), true);

    // Everything left is removable; a further rewind is a clean no-op.
    const third = rewindSession(store, MAX_REWIND_TURNS);
    assert.equal(third.rewritten, true);
    assert.equal(store.load().length, 0);
    const fourth = rewindSession(store, 1);
    assert.equal(fourth.rewritten, false);
    assert.equal(fourth.cut.removedCount, 0);
    assert.match(fourth.cut.reason, /no operator turns/);

    assert.equal(fs.readFileSync(metaPath, "utf-8"), metaBefore, "metadata sidecar untouched");
    assert.deepEqual(meta.get("s.jsonl"), { title: "Rewind fixture", created: JSON.parse(metaBefore).created, updated: JSON.parse(metaBefore).updated });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rewindSession: a missing session is a no-op and stays absent", () => {
  const dir = tmpdir();
  try {
    const store = new SessionStore(path.join(dir, "missing.jsonl"));
    const result = rewindSession(store, 1);
    assert.equal(result.rewritten, false);
    assert.equal(result.cut.removedCount, 0);
    assert.equal(store.exists(), false, "rewind never creates a session file");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rewindSession: invalid depth throws SessionError and leaves the file untouched", () => {
  const dir = tmpdir();
  try {
    const file = path.join(dir, "s.jsonl");
    const store = new SessionStore(file);
    new SharedContext(store).makeAndAppend("user", "senior", "message", { text: "task" });
    const before = fs.readFileSync(file, "utf-8");
    for (const bad of [0, 1.5, "2", MAX_REWIND_TURNS + 1]) {
      assert.throws(() => rewindSession(store, bad), SessionError);
      assert.equal(fs.readFileSync(file, "utf-8"), before, String(bad));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rewindSession: a torn/corrupt session errors honestly before any rewrite", () => {
  const dir = tmpdir();
  try {
    const torn = path.join(dir, "torn.jsonl");
    const good = createMessage(1, "user", "senior", "message", { text: "task" });
    fs.writeFileSync(torn, JSON.stringify(good) + "\n" + '{"v":1,"id":"msg-torn","seq":2,"ts":"2026-', "utf-8");
    const before = fs.readFileSync(torn, "utf-8");
    assert.throws(() => rewindSession(new SessionStore(torn), 1), SessionError);
    assert.equal(fs.readFileSync(torn, "utf-8"), before, "the torn file is not rewritten");

    const corrupt = path.join(dir, "corrupt.jsonl");
    fs.writeFileSync(corrupt, "not json\n", "utf-8");
    assert.throws(() => rewindSession(new SessionStore(corrupt), 1), SessionError);
    assert.equal(fs.readFileSync(corrupt, "utf-8"), "not json\n");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rewindSession: parseable non-turn records are tolerated and preserved in kept", () => {
  const dir = tmpdir();
  try {
    const file = path.join(dir, "s.jsonl");
    const events = seqd([
      createMessage(1, "user", "senior", "message", { text: "one" }),
      { ...createMessage(2, "senior", "junior", "consult", { task: "one", ask: "a" }), extra: "kept" } as Message,
      createMessage(3, "user", "senior", "message", { text: "two" }),
    ]);
    fs.writeFileSync(file, events.map((event) => JSON.stringify(event)).join("\n") + "\n", "utf-8");
    const result = rewindSession(new SessionStore(file), 1);
    assert.equal(result.cut.cutIndex, 2);
    const kept = new SessionStore(file).load();
    assert.deepEqual(kept, events.slice(0, 2));
    assert.equal((kept[1] as unknown as Record<string, unknown>).extra, "kept");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --------------------------------------------------------------------------- //
// the auto-mode routing marker is generated context, never an operator turn
// ---------------------------------------------------------------------------

function autoRouteEvent(seq: number, route = "solo", reason = "knowledge is enough"): Message {
  return createMessage(seq, "user", "senior", "message", {
    text: `${AUTO_ROUTE_PREFIX}${route} — ${reason}`,
  });
}

/** One solo turn: task + route marker + decision (dense within the turn). */
function soloTurn(startSeq: number, task: string): Message[] {
  return [
    createMessage(startSeq, "user", "senior", "message", { text: task }),
    autoRouteEvent(startSeq + 1),
    createMessage(startSeq + 2, "senior", "user", "decision", { decision: "solo final" }),
  ];
}

test("findOperatorTurns: the [[AUTO ROUTE]] marker is not an operator turn", () => {
  const events = seqd([
    ...soloTurn(1, "first solo task"),
    ...turn(4, "second consult task"),
  ]);
  const turns = findOperatorTurns(events);
  assert.deepEqual(turns.map((turn) => turn.text), ["first solo task", "second consult task"]);
  assert.deepEqual(turns.map((turn) => turn.index), [0, 3]);
});

test("computeRewindCut: rewinding a solo task removes task+marker+decision together", () => {
  const events = seqd([...soloTurn(1, "first solo task"), ...soloTurn(4, "second solo task")]);
  const cut = computeRewindCut(events, 1);
  assert.equal(cut.turns, 1);
  assert.equal(cut.cutIndex, 3, "the cut lands on the second task, not on its marker");
  assert.equal(cut.removedCount, 3);
  assert.deepEqual(events.slice(0, cut.cutIndex).map((event) => event.kind), [
    "message", "message", "decision",
  ]);
});

test("computeRewindCut: a marker between turns never inflates the turn count", () => {
  const events = seqd([
    ...turn(1, "consult task"),
    ...soloTurn(6, "solo task"),
  ]);
  assert.equal(findOperatorTurns(events).length, 2);
  const cut = computeRewindCut(events, 2);
  assert.equal(cut.cutIndex, 0);
  assert.equal(cut.removedCount, events.length);
});

test("rewindSession: a persisted solo session rewinds without a dangling marker", () => {
  const dir = tmpdir();
  try {
    const file = path.join(dir, "solo.jsonl");
    const events = seqd([...soloTurn(1, "first solo task"), ...soloTurn(4, "second solo task")]);
    fs.writeFileSync(file, events.map((event) => JSON.stringify(event)).join("\n") + "\n", "utf-8");
    const result = rewindSession(new SessionStore(file), 1);
    assert.equal(result.rewritten, true);
    const kept = new SessionStore(file).loadStrict();
    assert.equal(kept.length, 3);
    assert.equal(kept[0]!.payload.text, "first solo task");
    assert.ok(String(kept[1]!.payload.text).startsWith(AUTO_ROUTE_PREFIX));
    assert.equal(kept[2]!.kind, "decision");
    // Resume over the kept prefix stays dense and valid.
    const restored = restoreContext(new SessionStore(file));
    assert.deepEqual(restored.events.map((event) => event.seq), [1, 2, 3]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sessionFileSignature: any stat failure is null, not only a missing path", () => {
  const dir = tmpdir();
  try {
    const asFile = path.join(dir, "not-a-directory");
    fs.writeFileSync(asFile, "x", "utf-8");
    assert.equal(
      sessionFileSignature(path.join(asFile, "nested.jsonl")),
      null,
      "a path that cannot be stat'ed for any reason is null, so the CAS refuses",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sessionFileSignature: size:mtimeMs:ino identity, null for a missing file", () => {
  const dir = tmpdir();
  try {
    const file = path.join(dir, "sig.jsonl");
    fs.writeFileSync(file, "abc", "utf-8");
    const first = sessionFileSignature(file);
    assert.ok(first !== null);
    const [size, mtime, ino, ...rest] = first.split(":");
    assert.equal(size, "3", "the size component counts bytes");
    assert.ok(Number(mtime) > 0, "the mtime component is a real timestamp");
    assert.match(ino ?? "", /^\d+$/, "an unavailable inode is written as 0, never omitted");
    assert.equal(rest.length, 0, "exactly three colon-separated components");
    assert.equal(
      sessionFileSignature(path.join(dir, "missing.jsonl")),
      null,
      "an unstat-able file is null, which the rewind CAS treats as changed",
    );
    // Any append changes at least the size component, so the CAS sees drift.
    fs.appendFileSync(file, "d", "utf-8");
    assert.notEqual(sessionFileSignature(file), first);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sessionRevisionForBytes: opaque SHA-256 binds both name and exact bytes", () => {
  const bytes = Buffer.from("abc", "utf-8");
  const hash = createHash("sha256");
  hash.update("two-brothers-session-revision-v1\0", "utf-8");
  hash.update("a.jsonl", "utf-8");
  hash.update("\0", "utf-8");
  hash.update(bytes);
  const revision = sessionRevisionForBytes("a.jsonl", bytes);
  assert.equal(revision, `rev1:${hash.digest("hex")}`);
  assert.notEqual(revision, sessionRevisionForBytes("b.jsonl", bytes));
  assert.notEqual(revision, sessionRevisionForBytes("a.jsonl", Buffer.from("abd")));
});

test("readSessionRevisionSnapshot: events and revision share one exact tolerant-read buffer", () => {
  const dir = tmpdir();
  try {
    const file = path.join(dir, "snapshot.jsonl");
    const store = new SessionStore(file);
    const task = createMessage(1, "user", "senior", "message", { text: "task" });
    const bytes = Buffer.from(`${JSON.stringify(task)}\n\n{"v":1,"id":"torn"`, "utf-8");
    fs.writeFileSync(file, bytes);
    const snapshot = readSessionRevisionSnapshot("snapshot.jsonl", store);
    assert.ok(snapshot !== null);
    assert.deepEqual(snapshot.events, [task], "the torn final fragment is dropped only in memory");
    const hash = createHash("sha256");
    hash.update("two-brothers-session-revision-v1\0", "utf-8");
    hash.update("snapshot.jsonl", "utf-8");
    hash.update("\0", "utf-8");
    hash.update(bytes);
    assert.equal(snapshot.revision, `rev1:${hash.digest("hex")}`);
    assert.deepEqual(fs.readFileSync(file), bytes, "the snapshot read never repairs or rewrites");

    const missing = new SessionStore(path.join(dir, "missing.jsonl"));
    assert.equal(readSessionRevisionSnapshot("missing.jsonl", missing), null);
    assert.equal(missing.exists(), false, "an unknown session is never materialized");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --------------------------------------------------------------------------- //
// rewindSessionFromVerifiedBytes — one verified snapshot feeds the rewrite
// --------------------------------------------------------------------------- //

/** JSONL bytes for one event list, exactly as `rewrite()` would persist them. */
function jsonlBytes(events: Message[]): Buffer {
  return Buffer.from(events.map((event) => JSON.stringify(event)).join("\n") + "\n", "utf-8");
}

/** Names of leftover temp files a refused rewrite must never leave behind. */
function tempLeftovers(dir: string): string[] {
  return fs.readdirSync(dir).filter((entry) => entry.includes(".tmp-"));
}

test("rewindSessionFromVerifiedBytes: a matching revision rewrites the kept prefix of the same snapshot", () => {
  const dir = tmpdir();
  try {
    const file = path.join(dir, "verified.jsonl");
    const name = "verified.jsonl";
    const events = seqd([...turn(1, "task one"), ...turn(6, "task two")]);
    const bytes = jsonlBytes(events);
    fs.writeFileSync(file, bytes);
    const outcome = rewindSessionFromVerifiedBytes(
      new SessionStore(file),
      name,
      sessionRevisionForBytes(name, bytes),
      1,
    );
    assert.ok(outcome.status === "ok", `expected ok, got ${outcome.status}`);
    assert.equal(outcome.result.rewritten, true);
    assert.equal(outcome.result.cut.removedCount, 5);
    assert.equal(outcome.result.path, file);
    // The written bytes are the kept prefix of the verified snapshot itself.
    assert.deepEqual(fs.readFileSync(file), jsonlBytes(events.slice(0, 5)));
    const kept = new SessionStore(file).loadStrict();
    assert.deepEqual(kept.map((event) => event.seq), [1, 2, 3, 4, 5]);
    assert.deepEqual(tempLeftovers(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rewindSessionFromVerifiedBytes: a mismatching or absent snapshot is a no-write refusal", () => {
  const dir = tmpdir();
  try {
    const file = path.join(dir, "stale.jsonl");
    const name = "stale.jsonl";
    const events = seqd([...turn(1, "task one"), ...turn(6, "task two")]);
    const bytes = jsonlBytes(events);
    fs.writeFileSync(file, bytes);
    // A well-formed token for other bytes (e.g. an append after preview).
    const other = sessionRevisionForBytes(
      name,
      Buffer.concat([bytes, Buffer.from('{"v":1,"id":"late"}\n', "utf-8")]),
    );
    const mismatched = rewindSessionFromVerifiedBytes(new SessionStore(file), name, other, 1);
    assert.equal(mismatched.status, "stale");
    assert.deepEqual(fs.readFileSync(file), bytes, "a stale token never writes");
    // A token for the same bytes under another name is refused too.
    const wrongName = rewindSessionFromVerifiedBytes(
      new SessionStore(file),
      "other.jsonl",
      sessionRevisionForBytes(name, bytes),
      1,
    );
    assert.equal(wrongName.status, "stale");
    assert.deepEqual(fs.readFileSync(file), bytes);
    // A file gone by snapshot time is `missing`, and nothing is materialized.
    fs.rmSync(file);
    const gone = rewindSessionFromVerifiedBytes(
      new SessionStore(file),
      name,
      sessionRevisionForBytes(name, bytes),
      1,
    );
    assert.equal(gone.status, "missing");
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual(tempLeftovers(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rewindSessionFromVerifiedBytes: a torn tail with a matching revision is corrupt, not rewritten", () => {
  const dir = tmpdir();
  try {
    const file = path.join(dir, "torn.jsonl");
    const name = "torn.jsonl";
    const good = createMessage(1, "user", "senior", "message", { text: "task" });
    const bytes = Buffer.from(`${JSON.stringify(good)}\n{"v":1,"id":"torn","seq":2,"ts":"2026-`, "utf-8");
    fs.writeFileSync(file, bytes);
    // The revision the detail route handed out hashes the exact torn buffer.
    const outcome = rewindSessionFromVerifiedBytes(
      new SessionStore(file),
      name,
      sessionRevisionForBytes(name, bytes),
      1,
    );
    assert.equal(outcome.status, "corrupt", "the strict parse of the verified snapshot refuses");
    assert.deepEqual(fs.readFileSync(file), bytes);
    assert.deepEqual(tempLeftovers(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rewindSessionFromVerifiedBytes: a no-op cut keeps the file byte-identical", () => {
  const dir = tmpdir();
  try {
    const file = path.join(dir, "noop.jsonl");
    const name = "noop.jsonl";
    // Only generated context: no operator turn exists to rewind.
    const events = seqd([
      createMessage(1, "user", "senior", "message", { text: `${AUTO_ROUTE_PREFIX}solo — ok` }),
      createMessage(2, "senior", "user", "decision", { decision: "done" }),
    ]);
    const bytes = jsonlBytes(events);
    fs.writeFileSync(file, bytes);
    let seamCalls = 0;
    const outcome = rewindSessionFromVerifiedBytes(
      new SessionStore(file),
      name,
      sessionRevisionForBytes(name, bytes),
      1,
      { beforeRewrite: () => { seamCalls += 1; } },
    );
    assert.ok(outcome.status === "ok", `expected ok, got ${outcome.status}`);
    assert.equal(outcome.result.rewritten, false);
    assert.equal(outcome.result.cut.removedCount, 0);
    assert.equal(seamCalls, 0, "nothing is staged when the cut removes nothing");
    assert.deepEqual(fs.readFileSync(file), bytes);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rewindSessionFromVerifiedBytes: the rewrite-path CAS catches a mutation after the verified snapshot", () => {
  const dir = tmpdir();
  try {
    const events = seqd([...turn(1, "task one"), ...turn(6, "task two")]);
    const bytes = jsonlBytes(events);
    const late = Buffer.from(
      JSON.stringify(createMessage(11, "user", "senior", "message", { text: "late" })) + "\n",
      "utf-8",
    );

    // (a) An append lands after the snapshot verification and cut.
    const appendFile = path.join(dir, "race-append.jsonl");
    fs.writeFileSync(appendFile, bytes);
    const appended = rewindSessionFromVerifiedBytes(
      new SessionStore(appendFile),
      "race-append.jsonl",
      sessionRevisionForBytes("race-append.jsonl", bytes),
      1,
      { beforeRewrite: () => fs.appendFileSync(appendFile, late) },
    );
    assert.equal(appended.status, "stale");
    assert.deepEqual(
      fs.readFileSync(appendFile),
      Buffer.concat([bytes, late]),
      "the external append survives; the kept prefix was never renamed over it",
    );

    // (b) A same-size in-place rewrite with restored timestamps — the exact
    // hazard that evades a size+mtime+inode signature CAS.
    const rewriteFile = path.join(dir, "race-rewrite.jsonl");
    fs.writeFileSync(rewriteFile, bytes);
    const rewrittenBytes = Buffer.from(
      bytes.toString("utf-8").replace("task two", "task TWO"),
      "utf-8",
    );
    assert.equal(rewrittenBytes.length, bytes.length);
    const stat = fs.statSync(rewriteFile);
    const rewritten = rewindSessionFromVerifiedBytes(
      new SessionStore(rewriteFile),
      "race-rewrite.jsonl",
      sessionRevisionForBytes("race-rewrite.jsonl", bytes),
      1,
      {
        beforeRewrite: () => {
          fs.writeFileSync(rewriteFile, rewrittenBytes);
          fs.utimesSync(rewriteFile, stat.atime, stat.mtime);
        },
      },
    );
    assert.equal(rewritten.status, "stale");
    assert.deepEqual(fs.readFileSync(rewriteFile), rewrittenBytes);

    // (c) A deletion between the snapshot and the rewrite.
    const deleteFile = path.join(dir, "race-delete.jsonl");
    fs.writeFileSync(deleteFile, bytes);
    const deleted = rewindSessionFromVerifiedBytes(
      new SessionStore(deleteFile),
      "race-delete.jsonl",
      sessionRevisionForBytes("race-delete.jsonl", bytes),
      1,
      { beforeRewrite: () => fs.rmSync(deleteFile) },
    );
    assert.equal(deleted.status, "stale");
    assert.equal(fs.existsSync(deleteFile), false, "a refused rewind never recreates the file");

    assert.deepEqual(tempLeftovers(dir), [], "every refusal removes its staged temp file");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rewindSessionFromVerifiedBytes: an invalid depth throws like rewindSession", () => {
  const dir = tmpdir();
  try {
    const file = path.join(dir, "bad-turns.jsonl");
    const name = "bad-turns.jsonl";
    const events = seqd(turn(1, "task one"));
    const bytes = jsonlBytes(events);
    fs.writeFileSync(file, bytes);
    const revision = sessionRevisionForBytes(name, bytes);
    for (const bad of [0, -1, 1.5, MAX_REWIND_TURNS + 1, "1", null, undefined]) {
      assert.throws(
        () => rewindSessionFromVerifiedBytes(new SessionStore(file), name, revision, bad),
        SessionError,
      );
    }
    assert.deepEqual(fs.readFileSync(file), bytes);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("verifiedRewindRefusal: maps token-bound outcomes to honest HTTP refusals", () => {
  // stale and a deleted-after-preview missing are refreshable conflicts: the
  // client must preview again, and nothing was rewritten.
  assert.deepEqual(verifiedRewindRefusal({ status: "stale" }), {
    status: 409,
    detail: SESSION_REWIND_STALE_DETAIL,
  });
  assert.deepEqual(verifiedRewindRefusal({ status: "missing" }), {
    status: 409,
    detail: SESSION_REWIND_STALE_DETAIL,
  });
  // unreadable is a permission/IO failure, not a stale preview; it must be a
  // distinct 422 with honest copy and no refresh-stale wording.
  assert.deepEqual(verifiedRewindRefusal({ status: "unreadable" }), {
    status: 422,
    detail: SESSION_REWIND_UNREADABLE_DETAIL,
  });
  assert.equal(verifiedRewindRefusal({ status: "unreadable" }).status, 422);
  assert.match(SESSION_REWIND_UNREADABLE_DETAIL, /unreadable/);
  assert.match(SESSION_REWIND_UNREADABLE_DETAIL, /nothing was deleted/);
  assert.doesNotMatch(SESSION_REWIND_UNREADABLE_DETAIL, /preview again/i);
  // corrupt stays 422 before any rewrite.
  assert.deepEqual(verifiedRewindRefusal({ status: "corrupt" }), {
    status: 422,
    detail: "session file cannot be read; it may be corrupt",
  });
});
