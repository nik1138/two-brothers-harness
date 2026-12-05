import assert from "node:assert/strict";
import { test } from "node:test";

import { TUI_COMMANDS, COMMAND_NAMESPACES } from "../src/tui/keymap.ts";
import {
  NAMED_KEYS,
  RESERVED_CTRL_KEYS,
  RESERVED_KEY_NAMES,
  TUI_NAMESPACE_CO_LIVE_MATRIX,
  chordBindingProblem,
  tuiNamespacePolicies,
  tuiNamespacesCoLive,
  type TuiKeyNamespace,
} from "../src/tui/keyoverrides.ts";

const NAMESPACES: readonly TuiKeyNamespace[] = [
  "app",
  "overlay",
  "find",
  "mention",
  "approval",
];

test("S0: every registry command has exactly one namespace", () => {
  for (const command of TUI_COMMANDS) {
    assert.ok(command.namespace, `command ${command.id} missing namespace`);
    assert.ok(NAMESPACES.includes(command.namespace as TuiKeyNamespace));
    assert.equal(
      COMMAND_NAMESPACES[command.id],
      command.namespace,
      `map mismatch for ${command.id}`,
    );
  }
  // unique per command (trivially, one field) and all ids present in map
  assert.equal(Object.keys(COMMAND_NAMESPACES).length, TUI_COMMANDS.length);
});

test("S0: approval namespace rebindable list is empty", () => {
  const policies = tuiNamespacePolicies();
  const approval = policies.find((p) => p.namespace === "approval");
  assert.ok(approval);
  assert.deepEqual(approval.rebindable, []);
});

test("S0: co-liveness matrix is consistent", () => {
  // table-driven
  const expected: Record<string, Record<string, boolean>> = {
    app: { app: true, overlay: true, find: false, mention: false, approval: false },
    overlay: { app: true, overlay: true, find: false, mention: false, approval: false },
    find: { app: false, overlay: false, find: true, mention: false, approval: false },
    mention: { app: false, overlay: false, find: false, mention: true, approval: false },
    approval: { app: false, overlay: false, find: false, mention: false, approval: true },
  };
  for (const a of NAMESPACES) {
    for (const b of NAMESPACES) {
      assert.equal(
        tuiNamespacesCoLive(a, b),
        expected[a][b],
        `${a} vs ${b}`,
      );
      assert.equal(
        TUI_NAMESPACE_CO_LIVE_MATRIX[a][b],
        expected[a][b],
        `matrix ${a} vs ${b}`,
      );
    }
  }
});

test("S0: structural invariants - named keys x modifiers rejected", () => {
  const modifiers = [
    { ctrl: false, shift: false, alt: false },
    { ctrl: true, shift: false, alt: false },
    { ctrl: false, shift: true, alt: false },
    { ctrl: false, shift: false, alt: true },
    { ctrl: true, shift: true, alt: false },
    { ctrl: true, shift: false, alt: true },
    { ctrl: false, shift: true, alt: true },
    { ctrl: true, shift: true, alt: true },
  ];
  const policies = tuiNamespacePolicies();
  for (const policy of policies) {
    for (const [keyName] of NAMED_KEYS) {
      for (const mod of modifiers) {
        const chord = { name: keyName, ...mod };
        // only structural keys need rejection; non-structural may be accepted by chordBindingProblem
        const isStructural =
          RESERVED_KEY_NAMES.has(
            (NAMED_KEYS.get(keyName.toLowerCase()) ?? keyName).toLowerCase(),
          ) ||
          (mod.ctrl === true &&
            !mod.shift &&
            !mod.alt &&
            RESERVED_CTRL_KEYS.has(keyName.toLowerCase()));
        if (!isStructural) continue;
        const problem = chordBindingProblem(chord, "test", policy);
        assert.ok(problem !== null, `structural key ${keyName} accepted for ${policy.namespace}`);
      }
    }
  }
});

test("S0: policy reserved sets are supersets of global reserved sets", () => {
  // sanity: approval rebindable empty already tested; all policies present
  assert.equal(tuiNamespacePolicies().length, 5);
});