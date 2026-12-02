import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  describeTuiKeys,
  loadTuiKeyCommands,
  parseTuiKeysDocument,
  reloadTuiCommands,
  resolveTuiCommands,
  saveTuiKeysBindings,
  serializeTuiKeysDocument,
  tuiKeyBindingsFromCommands,
  transcriptKeySummary,
  type TuiKeysSource,
} from "../src/tui/keyoverrides.ts";
import { TUI_COMMANDS, formatKeys, type KeyChord, type TuiCommand } from "../src/tui/keymap.ts";

function chord(name: string, extras: Partial<KeyChord> = {}): KeyChord {
  return { name, ...extras };
}
function cmdKeys(commands: readonly TuiCommand[], id: string): string {
  const cmd = commands.find((c) => c.id === id);
  return formatKeys(cmd ? { keys: cmd.keys } : { keys: [] });
}

function withTmp<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tb-keys-v2-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("v1 document remains valid and keeps legacy top-level tolerance", () => {
  const parsed = parseTuiKeysDocument(
    JSON.stringify({
      version: 1,
      bindings: { palette: ["ctrl+l"] },
      unknownTop: { ignored: true },
    }),
    "legacy.json",
  );
  assert.equal(parsed.version, 1);
  assert.deepEqual(parsed.diagnostics, []);
  assert.deepEqual(parsed.bindings.palette, [chord("l", { ctrl: true })]);
  assert.deepEqual(parsed.transcript, {});
});

test("v2 valid transcript override parses and resolves", () => {
  const parsed = parseTuiKeysDocument(
    JSON.stringify({
      version: 2,
      bindings: { palette: ["ctrl+l"] },
      transcript: { "tool-expand": ["f6"], copy: ["ctrl+k"], panel: ["ctrl+b"] },
    }),
    "keys.json",
  );
  assert.equal(parsed.version, 2);
  assert.deepEqual(parsed.diagnostics, []);
  const resolved = resolveTuiCommands(parsed.bindings, parsed.transcript);
  assert.deepEqual(resolved.diagnostics, []);
  assert.equal(cmdKeys(resolved.commands, "palette"), "Ctrl+L");
  assert.equal(cmdKeys(resolved.commands, "tool-expand"), "F6");
  assert.equal(cmdKeys(resolved.commands, "copy"), "Ctrl+K");
  assert.equal(cmdKeys(resolved.commands, "panel"), "Ctrl+B");
});

test("v2 rejects unknown top-level keys", () => {
  const parsed = parseTuiKeysDocument(
    JSON.stringify({ version: 2, bindings: {}, transcript: {}, extra: true }),
    "keys.json",
  );
  assert.equal(parsed.version, null);
  assert.deepEqual(parsed.bindings, {});
  assert.deepEqual(parsed.transcript, {});
  assert.match(parsed.diagnostics[0] ?? "", /unknown top-level key "extra"/);
});

test("v2 rejects unknown id, wrong section, and non-rebindable command", () => {
  const unknown = parseTuiKeysDocument(
    JSON.stringify({ version: 2, transcript: { "nope": ["f6"] } }),
    "keys.json",
  );
  assert.match(unknown.diagnostics[0] ?? "", /unknown or non-rebindable command id "nope"/);

  const wrongSection = parseTuiKeysDocument(
    JSON.stringify({ version: 2, bindings: { "tool-expand": ["f6"] } }),
    "keys.json",
  );
  assert.match(wrongSection.diagnostics[0] ?? "", /does not belong in "bindings"/);

  const nonRebindable = resolveTuiCommands({}, { "quit": [chord("q", { ctrl: true })] } as never);
  assert.match(nonRebindable.diagnostics[0] ?? "", /unknown or non-rebindable command id "quit"/);
});

test("v2 rejects duplicates across sections, fixed collision, and typing key", () => {
  const dup = resolveTuiCommands(
    { palette: [chord("f6")] },
    { "tool-expand": [chord("f6")] },
  );
  assert.match(dup.diagnostics[0] ?? "", /already used by/);
  assert.equal(cmdKeys(dup.commands, "palette"), "Ctrl+P");

  const fixed = resolveTuiCommands({}, { copy: [chord("c", { ctrl: true })] });
  assert.match(fixed.diagnostics[0] ?? "", /reserved for quit\/terminal control|conflicts with the fixed command/);

  const typing = resolveTuiCommands({}, { panel: [chord("x")] });
  assert.match(typing.diagnostics[0] ?? "", /typing key|reserved for typing|swallow typing/);
});

test("serialize/save write v1 for globals-only and v2 for transcript overrides", () => {
  withTmp((dir) => {
    const file = path.join(dir, "keys.json");
    const globalsOnly = saveTuiKeysBindings(file, { palette: [chord("l", { ctrl: true })] }, {});
    assert.deepEqual(globalsOnly, { ok: true });
    const v1 = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    assert.equal(v1.version, 1);
    assert.deepEqual(v1.bindings, { palette: ["ctrl+l"] });
    assert.equal("transcript" in v1, false);

    const withTranscript = saveTuiKeysBindings(
      file,
      { palette: [chord("l", { ctrl: true })] },
      { "tool-expand": [chord("f6")] },
    );
    assert.deepEqual(withTranscript, { ok: true });
    const v2 = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    assert.equal(v2.version, 2);
    assert.deepEqual(v2.transcript, { "tool-expand": ["f6"] });
  });
});

test("reload applies transcript overrides and keeps last good table on invalid v2", () => {
  withTmp((dir) => {
    const file = path.join(dir, "keys.json");
    const source: TuiKeysSource = { path: file, origin: "flag" };
    writeFileSync(
      file,
      JSON.stringify({ version: 2, transcript: { copy: ["ctrl+k"] } }, null, 2),
      "utf8",
    );
    const loaded = loadTuiKeyCommands(source);
    assert.equal(loaded.state, "loaded");
    assert.equal(loaded.version, 2);
    const copy = loaded.commands.find((c) => c.id === "copy"); assert.equal(copy?.keys?.[0]?.name, "k"); assert.equal(copy?.keys?.[0]?.ctrl, true);

    writeFileSync(
      file,
      JSON.stringify({ version: 2, transcript: { copy: ["ctrl+c"] } }, null, 2),
      "utf8",
    );
    const reloaded = reloadTuiCommands(source, loaded.commands);
    assert.equal(reloaded.state, "invalid");
    const copy2 = reloaded.commands.find((c) => c.id === "copy"); assert.equal(copy2?.keys?.[0]?.name, "k"); assert.equal(copy2?.keys?.[0]?.ctrl, true);
    assert.match(reloaded.diagnostics[0] ?? "", /reserved for quit\/terminal control|conflicts with the fixed command/);
  });
});

test("/keys show reports transcript chords and schema version", () => {
  const overridden = resolveTuiCommands({}, { copy: [chord("k", { ctrl: true })] }).commands;
  const lines = describeTuiKeys(overridden, {
    source: { path: "/tmp/keys.json", origin: "flag" },
    state: "loaded",
    diagnostics: [],
    version: 2,
    watch: "off",
  });
  assert.match(lines[0] ?? "", /keys: palette Ctrl\+P/);
  assert.match(lines[1] ?? "", /app keys: .*find Ctrl\+F/);
  assert.match(lines[2] ?? "", /transcript keys: .*copy Ctrl\+K/);
  assert.match(lines[3] ?? "", /\(flag, v2\) — loaded$/);
  assert.equal(transcriptKeySummary(overridden), "tool-expand Ctrl+T · copy Ctrl+K · panel Ctrl+B");
  assert.deepEqual(tuiKeyBindingsFromCommands(overridden).transcript.copy, [
    chord("k", { ctrl: true }),
  ]);
});
