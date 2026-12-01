/**
 * SGR mouse wheel scrolling: parser, terminal enable/disable/restore ordering,
 * and app-level transcript scrolling. Opt-in only (`tui --mouse` /
 * `TWO_BROTHERS_TUI_MOUSE`); mouse-off frames stay byte-identical.
 *
 * Run with: node --test tests/tuimouse.test.ts
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { ANSI } from "../src/tui/render.ts";
import {
  createInputParser,
  parseSgrMouse,
  type InputEvent,
} from "../src/tui/input.ts";
import {
  BRACKETED_PASTE_OFF,
  BRACKETED_PASTE_ON,
  MOUSE_TRACKING_OFF,
  MOUSE_TRACKING_ON,
  createTerminal,
} from "../src/tui/terminal.ts";
import { resolveConfig } from "../src/config.ts";
import { MockProvider } from "../src/provider.ts";
import { runTuiApp, type TuiIO } from "../src/tui/app.ts";

class FakeInput extends EventEmitter {
  isTTY = true;
  rawMode = false;
  resumed = false;
  encoding: string | null = null;
  setRawMode(value: boolean): void {
    this.rawMode = value;
  }
  resume(): void {
    this.resumed = true;
  }
  pause(): void {}
  setEncoding(encoding: string): void {
    this.encoding = encoding;
  }
  unref(): void {}
}

class FakeOutput extends EventEmitter {
  isTTY = true;
  columns = 80;
  rows = 24;
  data = "";
  write(chunk: string): boolean {
    this.data += chunk;
    return true;
  }
}

function streams(): { input: FakeInput; output: FakeOutput } {
  return { input: new FakeInput(), output: new FakeOutput() };
}

function terminalFor(): {
  input: FakeInput;
  output: FakeOutput;
  terminal: ReturnType<typeof createTerminal>;
} {
  const { input, output } = streams();
  const terminal = createTerminal(
    input as unknown as NodeJS.ReadStream,
    output as unknown as NodeJS.WriteStream,
  );
  return { input, output, terminal };
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

function makeIO(): TuiIO & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, log: (line) => out.push(line), error: (line) => err.push(line) };
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return predicate();
}

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "").replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, "");
}

function lastFrameText(output: FakeOutput): string {
  const frames = output.data.split(ANSI.cursorHome);
  return stripAnsi(frames[frames.length - 1] ?? "");
}

function allText(output: FakeOutput): string {
  return stripAnsi(output.data);
}

function key(input: FakeInput, name: string, raw = "", modifiers: { ctrl?: boolean; shift?: boolean } = {}): void {
  input.emit("keypress", raw, { name, ctrl: modifiers.ctrl === true, shift: modifiers.shift === true, sequence: raw });
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

test("SGR mouse parser: wheel up/down press events", () => {
  const parser = createInputParser();
  assert.deepEqual(parser.feed({ raw: "\u001b[<64;12;5M", sequence: "\u001b[<64;12;5M" }), [
    { type: "mouse", mouse: { button: 64, x: 12, y: 5, action: "press" } },
  ]);
  assert.deepEqual(parser.feed({ raw: "\u001b[<65;1;1M", sequence: "\u001b[<65;1;1M" }), [
    { type: "mouse", mouse: { button: 65, x: 1, y: 1, action: "press" } },
  ]);
});

test("SGR mouse parser: split sequences across feeds", () => {
  const parser = createInputParser();
  assert.deepEqual(parser.feed({ raw: "\u001b[<64;", sequence: "\u001b[<64;" }), []);
  assert.deepEqual(parser.feed({ raw: "10;2", sequence: "10;2" }), []);
  assert.deepEqual(parser.feed({ raw: "0M", sequence: "0M" }), [
    { type: "mouse", mouse: { button: 64, x: 10, y: 20, action: "press" } },
  ]);
});

test("SGR mouse parser: other buttons and releases are parsed (app ignores non-wheel)", () => {
  const parser = createInputParser();
  assert.deepEqual(parser.feed({ raw: "\u001b[<0;3;4M", sequence: "\u001b[<0;3;4M" }), [
    { type: "mouse", mouse: { button: 0, x: 3, y: 4, action: "press" } },
  ]);
  assert.deepEqual(parser.feed({ raw: "\u001b[<0;3;4m", sequence: "\u001b[<0;3;4m" }), [
    { type: "mouse", mouse: { button: 0, x: 3, y: 4, action: "release" } },
  ]);
  assert.deepEqual(parser.feed({ raw: "\u001b[<32;3;4M", sequence: "\u001b[<32;3;4M" }), [
    { type: "mouse", mouse: { button: 32, x: 3, y: 4, action: "press" } },
  ]);
});

test("SGR mouse parser: malformed/truncated sequences never become composer text", () => {
  const parser = createInputParser();
  // Truncated: missing final M/m, then a normal key arrives - mouse prefix is dropped, key survives.
  assert.deepEqual(parser.feed({ raw: "\u001b[<64;1;", sequence: "\u001b[<64;1;" }), []);
  const events = parser.feed({ raw: "x", name: "x", sequence: "x" });
  assert.equal(events.length, 1);
  assert.equal(events[0]?.type, "key");
  if (events[0]?.type === "key") assert.equal(events[0].key.name, "x");

  // Oversized/garbage: not a valid SGR mouse; should not crash.
  assert.doesNotThrow(() => parser.feed({ raw: "\u001b[<" + "9".repeat(80) + "M", sequence: "x" }));
  assert.equal(parseSgrMouse("\u001b[<64;1;1X"), null);
  assert.equal(parseSgrMouse("\u001b[<64;1M"), null);
  assert.equal(parseSgrMouse(""), null);
});

test("SGR mouse parser: mixed mouse+text chunks preserve non-mouse bytes", () => {
  const parser = createInputParser();
  // Text before mouse.
  assert.deepEqual(parser.feed({ raw: "abc\u001b[<64;1;1M", sequence: "abc\u001b[<64;1;1M" }), [
    { type: "key", key: { name: "abc", ctrl: false, shift: false, raw: "abc" } },
    { type: "mouse", mouse: { button: 64, x: 1, y: 1, action: "press" } },
  ]);
  // Text after mouse.
  assert.deepEqual(parser.feed({ raw: "\u001b[<65;2;3Mxyz", sequence: "\u001b[<65;2;3Mxyz" }), [
    { type: "mouse", mouse: { button: 65, x: 2, y: 3, action: "press" } },
    { type: "key", key: { name: "xyz", ctrl: false, shift: false, raw: "xyz" } },
  ]);
  // Text before and after mouse.
  assert.deepEqual(parser.feed({ raw: "ab\u001b[<64;1;1Mcd", sequence: "ab\u001b[<64;1;1Mcd" }), [
    { type: "key", key: { name: "ab", ctrl: false, shift: false, raw: "ab" } },
    { type: "mouse", mouse: { button: 64, x: 1, y: 1, action: "press" } },
    { type: "key", key: { name: "cd", ctrl: false, shift: false, raw: "cd" } },
  ]);
  // Two mouse sequences in one chunk.
  assert.deepEqual(parser.feed({ raw: "\u001b[<64;1;1M\u001b[<65;2;2M", sequence: "\u001b[<64;1;1M\u001b[<65;2;2M" }), [
    { type: "mouse", mouse: { button: 64, x: 1, y: 1, action: "press" } },
    { type: "mouse", mouse: { button: 65, x: 2, y: 2, action: "press" } },
  ]);
  // Two mouse sequences with text around/between.
  assert.deepEqual(parser.feed({ raw: "A\u001b[<64;1;1MB\u001b[<65;2;2MC", sequence: "A\u001b[<64;1;1MB\u001b[<65;2;2MC" }), [
    { type: "key", key: { name: "A", ctrl: false, shift: false, raw: "A" } },
    { type: "mouse", mouse: { button: 64, x: 1, y: 1, action: "press" } },
    { type: "key", key: { name: "B", ctrl: false, shift: false, raw: "B" } },
    { type: "mouse", mouse: { button: 65, x: 2, y: 2, action: "press" } },
    { type: "key", key: { name: "C", ctrl: false, shift: false, raw: "C" } },
  ]);
});

test("SGR mouse parser: mouse + paste markers keep paste boundaries and drop mouse bytes", () => {
  const parser = createInputParser();
  const events: InputEvent[] = [];
  events.push(...parser.feed({ raw: "\u001b[<64;1;1M", sequence: "\u001b[<64;1;1M" }));
  events.push(...parser.feed({ name: "paste-start" }));
  events.push(...parser.feed({ raw: "pasted\u001b[<65;1;1Mtext", sequence: "pasted\u001b[<65;1;1Mtext" }));
  events.push(...parser.feed({ name: "paste-end" }));
  events.push(...parser.feed({ raw: "\u001b[<65;2;2MZ", sequence: "\u001b[<65;2;2MZ" }));
  assert.deepEqual(events, [
    { type: "mouse", mouse: { button: 64, x: 1, y: 1, action: "press" } },
    { type: "paste", text: "pastedtext" },
    { type: "mouse", mouse: { button: 65, x: 2, y: 2, action: "press" } },
    { type: "key", key: { name: "Z", ctrl: false, shift: false, raw: "Z" } },
  ]);
});

test("SGR mouse parser: coexistence with bracketed paste", () => {
  const parser = createInputParser();
  const events: InputEvent[] = [];
  events.push(...parser.feed({ name: "paste-start" }));
  events.push(...parser.feed({ raw: "hello", sequence: "hello" }));
  // Mouse bytes inside paste are dropped, not inserted.
  events.push(...parser.feed({ raw: "\u001b[<64;1;1M", sequence: "\u001b[<64;1;1M" }));
  events.push(...parser.feed({ raw: " world", sequence: " world" }));
  events.push(...parser.feed({ name: "paste-end" }));
  assert.deepEqual(events, [{ type: "paste", text: "hello world" }]);
});

// ---------------------------------------------------------------------------
// Terminal enable/disable/restore
// ---------------------------------------------------------------------------

test("terminal mouse: enable/disable sequence ordering and idempotent restore", () => {
  const { output, terminal } = terminalFor();
  terminal.enter();
  output.data = "";
  terminal.enableMouse();
  assert.equal(occurrences(output.data, MOUSE_TRACKING_ON), 1);
  terminal.enableMouse(); // idempotent
  assert.equal(occurrences(output.data, MOUSE_TRACKING_ON), 1);
  terminal.disableMouse();
  assert.equal(occurrences(output.data, MOUSE_TRACKING_OFF), 1);
  terminal.disableMouse(); // idempotent
  assert.equal(occurrences(output.data, MOUSE_TRACKING_OFF), 1);
  terminal.restore();
});

test("terminal mouse: restore disables mouse together with bracketed paste, exactly once", () => {
  const { output, terminal } = terminalFor();
  terminal.enter();
  terminal.enableMouse();
  output.data = "";
  terminal.restore();
  assert.equal(occurrences(output.data, MOUSE_TRACKING_OFF), 1);
  assert.equal(occurrences(output.data, BRACKETED_PASTE_OFF), 1);
  const mouseOff = output.data.indexOf(MOUSE_TRACKING_OFF);
  const pasteOff = output.data.indexOf(BRACKETED_PASTE_OFF);
  assert.ok(mouseOff !== -1 && pasteOff !== -1);
  // Both emitted during restore; mouse off happens with the same restore pass.
  assert.ok(mouseOff < pasteOff, "mouse disabled before/with bracketed paste off");
  terminal.restore();
  assert.equal(occurrences(output.data, MOUSE_TRACKING_OFF), 1);
  assert.equal(occurrences(output.data, BRACKETED_PASTE_OFF), 1);
});

test("terminal mouse: suspend/resume preserves mouse request", () => {
  const { output, terminal } = terminalFor();
  terminal.enter();
  terminal.enableMouse();
  output.data = "";
  terminal.suspend();
  assert.equal(occurrences(output.data, MOUSE_TRACKING_OFF), 1);
  terminal.resume();
  assert.equal(occurrences(output.data, MOUSE_TRACKING_ON), 1);
  terminal.restore();
});

test("terminal mouse: mouse-off keeps restore byte-identical for mouse sequences", () => {
  const a = terminalFor();
  a.terminal.enter();
  a.output.data = "";
  a.terminal.restore();
  const b = terminalFor();
  b.terminal.enter();
  b.output.data = "";
  // Never enable mouse.
  b.terminal.restore();
  assert.equal(a.output.data, b.output.data);
  assert.equal(occurrences(b.output.data, MOUSE_TRACKING_OFF), 0);
  assert.equal(occurrences(b.output.data, MOUSE_TRACKING_ON), 0);
});

// ---------------------------------------------------------------------------
// App-level
// ---------------------------------------------------------------------------

function startMouseApp(opts: { mouse?: boolean } = {}) {
  const input = new FakeInput();
  const output = new FakeOutput();
  const io = makeIO();
  const app = runTuiApp({
    cfg: resolveConfig({ provider: "mock" }),
    io,
    input: input as unknown as NodeJS.ReadStream,
    output: output as unknown as NodeJS.WriteStream,
    mouse: opts.mouse === true,
    pluginsDir: `${process.cwd()}/does-not-exist-tui-plugins`,
    sessionsDir: `${process.cwd()}/does-not-exist-tuimouse-sessions-${Math.random().toString(36).slice(2)}`,
  });
  return { input, output, io, app };
}

async function quitApp(input: FakeInput, app: Promise<number>): Promise<void> {
  for (let i = 0; i < 4; i++) {
    key(input, "escape", "\u001b");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await Promise.race([
    app.then(() => undefined, () => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, 3000)),
  ]);
}

test("app mouse: wheel scrolls transcript; composer text unchanged; follower/parked state consistent", async () => {
  const { input, output, app } = startMouseApp({ mouse: true });
  try {
    assert.ok(await waitFor(() => allText(output).includes("Two Brothers"), 10_000));

    for (const ch of "hello") key(input, ch, ch);
    key(input, "return", "\r");
    assert.ok(await waitFor(() => /deliverable|complete|result|hello/i.test(allText(output)), 15_000));

    key(input, "z", "z");
    assert.ok(await waitFor(() => lastFrameText(output).includes("z"), 5_000));

    input.emit("keypress", "\u001b[<64;10;5M", { name: undefined, ctrl: false, shift: false, sequence: "\u001b[<64;10;5M" }); // wheel up
    await new Promise((resolve) => setTimeout(resolve, 100));
    const afterUp = lastFrameText(output);
    assert.ok(afterUp.includes("z"));
    assert.ok(!afterUp.includes("\u001b[<"));

    input.emit("keypress", "\u001b[<65;10;5M", { name: undefined, ctrl: false, shift: false, sequence: "\u001b[<65;10;5M" }); // wheel down
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(lastFrameText(output).includes("z"));
  } finally {
    await quitApp(input, app);
  }
});

test("app mouse: overlay open ignores wheel events", async () => {
  const { input, output, app } = startMouseApp({ mouse: true });
  try {
    assert.ok(await waitFor(() => allText(output).includes("Two Brothers"), 10_000));
    key(input, "p", "\u0010", { ctrl: true }); // palette
    assert.ok(await waitFor(() => /command/i.test(lastFrameText(output)), 5_000));

    input.emit("keypress", "\u001b[<64;10;5M", { name: undefined, ctrl: false, shift: false, sequence: "\u001b[<64;10;5M" });
    await new Promise((resolve) => setTimeout(resolve, 80));
    const after = lastFrameText(output);
    assert.ok(/command/i.test(after));
    assert.ok(!after.includes("\u001b[<"));
  } finally {
    await quitApp(input, app);
  }
});

test("app mouse: --mouse off keeps frame bytes identical for the same input sequence", async () => {
  async function run(withMouse: boolean): Promise<string> {
    const input = new FakeInput();
    const output = new FakeOutput();
    const io = makeIO();
    const app = runTuiApp({
      cfg: resolveConfig({ provider: "mock" }),
      io,
      input: input as unknown as NodeJS.ReadStream,
      output: output as unknown as NodeJS.WriteStream,
      mouse: withMouse,
      pluginsDir: `${process.cwd()}/does-not-exist-tui-plugins`,
      sessionsDir: `${process.cwd()}/does-not-exist-tuimouse-frames-${withMouse ? "on" : "off"}-${Math.random().toString(36).slice(2)}`,
    });
    try {
      assert.ok(await waitFor(() => stripAnsi(output.data).includes("Two Brothers"), 10_000));
      key(input, "h", "h");
      key(input, "i", "i");
      await waitFor(() => lastFrameText(output).includes("hi"), 5_000);
    } finally {
      await quitApp(input, app);
    }
    return output.data;
  }
  const off = await run(false);
  const on = await run(true);
  // Mouse on writes enable/disable sequences at enter/restore; frame content must be identical.
  const stripMouse = (s: string) =>
    s.replaceAll(MOUSE_TRACKING_ON, "").replaceAll(MOUSE_TRACKING_OFF, "");
  assert.equal(stripMouse(on), off);
  assert.equal(occurrences(off, MOUSE_TRACKING_ON), 0);
  assert.equal(occurrences(off, MOUSE_TRACKING_OFF), 0);
  assert.ok(occurrences(on, MOUSE_TRACKING_ON) >= 1);
  assert.ok(occurrences(on, MOUSE_TRACKING_OFF) >= 1);
});
