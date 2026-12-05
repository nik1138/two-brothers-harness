/**
 * File-configured rebinding for the allowlisted global, app-namespace and
 * transcript TUI commands.
 *
 * The configuration surface is a plain, versioned JSON document written by the
 * operator or by the in-TUI editor (`/keys edit`, which captures a chord and
 * saves through {@link saveTuiKeysBindings} — the same schema, validation and
 * atomic writer the loader reads).
 *
 * `version: 1` keeps the original three-global shape (still accepted, and
 * written when only those three are overridden):
 *
 * ```json
 * { "version": 1, "bindings": { "palette": ["ctrl+g"], "help": ["f2"], "stash": ["ctrl+u"] } }
 * ```
 *
 * `version: 2` keeps the same shape and adds two extension points: the
 * `transcript` section for transcript read-side actions, and extra app-namespace
 * command ids in `bindings` (the app namespace covers `app`, `composer`,
 * `transcript` and `always` scopes — commands that stay dead inside modal
 * scopes). v1 documents may only name the three globals in `bindings`.
 *
 * ```json
 * {
 *   "version": 2,
 *   "bindings": { "palette": ["ctrl+g"], "find": ["ctrl+shift+f"] },
 *   "transcript": { "tool-expand": ["ctrl+y"], "copy": ["ctrl+k"], "panel": ["ctrl+b"] }
 * }
 * ```
 *
 * The file path comes from `tui --keys-file <path>`, the
 * `TWO_BROTHERS_TUI_KEYS_FILE` environment variable, or the default
 * `~/.two-brothers/tui-keys.json`. A missing file means the registry defaults;
 * any unreadable/invalid document is reported through `diagnostics[]` and the
 * defaults stay in force (fail-soft, never a crash, never a partial table that
 * could bind the same key twice).
 *
 * ## Live reload surfaces
 *
 * `/keys reload` re-reads the startup-captured path on demand; the opt-in
 * watcher (`tui --keys-watch` or `TWO_BROTHERS_TUI_KEYS_WATCH=1`, both
 * captured at startup) polls the same path with `node:fs.watchFile` and
 * applies a detected change through the same validated reload path, so both
 * surfaces share one last-good-table rule and one bounded notice. Watching is
 * off unless asked for: a session without the flag/env behaves exactly like
 * the on-demand-only one.
 *
 * `/keys edit` captures one chord per press and writes the whole validated set
 * back with {@link saveTuiKeysBindings}; the app then re-reads the file through
 * the loader, so the editor, `/keys reload` and the watcher all observe the same
 * bytes. A session with no captured source (an embedding injected the command
 * table) refuses the edit rather than writing a file nobody configured; an
 * invalid existing file is refused too, so the editor never overwrites content
 * it could not validate.
 *
 * ## Why an allowlist?
 *
 * Only commands that are global/app-scope, non-typing and outside the app's
 * modal layering may be rebound in this slice:
 *
 * - `palette` — the Ctrl+P command palette (always-scope; opens a modal list);
 * - `help` — the shortcut reference / help overlay (always-scope; the literal
 *   `?` keeps its "typing wins when the composer has text" rule, now derived
 *   from whichever chord the command carries);
 * - `stash` — stash/restore the composer draft (a one-slot, non-typing global
 *   action; no mutation of the workspace or the session);
 * - `find` — open transcript find (app scope; dead inside modal scopes);
 * - `agents` — open the helpers list (app scope; dead inside modal scopes);
 * - `steer` — steer the running turn (composer scope; dead inside modal scopes);
 * - `external-edit` — open the draft in $VISUAL/$EDITOR (composer scope,
 *   idle-only; dead inside modal scopes; its refusal rules stay unchanged);
 * - `tool-expand` — expand/collapse the newest tool result (app scope);
 * - `copy` — copy the newest committed reply (app scope);
 * - `panel` — show or hide the status panel (app scope).
 *
 * `bindings` is the app namespace (composer + transcript + always): v1 allows
 * only the three globals (`palette`, `help`, `stash`); v2 additionally allows
 * the app-namespace openers/actions above (`find`, `agents`, `steer`,
 * `external-edit`). Transcript read-side actions live in `transcript` (v2 only).
 * The conflict model stays global-app-safe: a rebound chord is rejected if it is
 * printable/typing, already bound to any fixed chord in the app-resolvable set,
 * duplicated across rebound commands, or held by another rebindable command
 * unless that command moves/resets. Modal surfaces (approval, find bar, mention
 * picker, overlays) stay fixed; co-live cross-namespace reuse (R6) is not
 * enabled.
 *
 * Everything else is intentionally fixed: typing/prompt-insertion keys and
 * newline/submit (`submit`, `newline`, `complete`), Escape/quit layering
 * (`cancel`, `exit`), prompt history/navigation in the composer, transcript
 * scrolling/find, overlay and picker navigation/acceptance, and approval-panel
 * decisions. Those keys either produce text, are the operator's way out of a
 * modal state, or belong to an exclusive keyboard scope whose chords must stay
 * stable for the app's precedence rules to stay comprehensible.
 *
 * ## Chord grammar
 *
 * `[ctrl+][shift+][alt+]key` in any modifier order, case-insensitive
 * (`ctrl+p`, `Ctrl+Shift+P`, `alt+f2`, `?`, `pageup` is rejected as structural,
 * see below). The final token is exactly one key:
 *
 * - a named key from the terminal's key vocabulary (`return`/`enter`,
 *   `escape`/`esc`, `tab`, `backspace`, `delete`/`del`, `insert`/`ins`,
 *   `home`, `end`, `pageup`/`pgup`, `pagedown`/`pgdn`, `up`, `down`, `left`,
 *   `right`, `space`, `f1`…`f12`), or
 * - one printable character (a letter, digit or symbol).
 *
 * Unmodified letters and digits are rejected (they belong to typing); a symbol
 * such as `?` may be unmodified because it is not a typing key when no text is
 * pending. Structural keys (`return`, `escape`, `tab`, the arrows/page keys,
 * navigation keys and `space`) are rejected in every modifier combination:
 * they are the app's modal layer, and rebinding them would make the Escape /
 * quit / picker precedence depend on a user file. `ctrl+c` (quit), `ctrl+z`
 * (terminal suspend) and `ctrl+q`/`ctrl+s` (terminal flow control) are reserved
 * for the same reason.
 *
 * A file may only use the allowlisted command ids; it cannot introduce a new
 * command. Chords may not repeat within one command or across the allowlisted
 * commands, and they may not collide with any *fixed* registry chord (e.g.
 * `ctrl+f` still belongs to find), so a rebinding can never shadow an action
 * the operator has no way to discover.
 */

import {
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  unwatchFile,
  watchFile,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import {
  formatChord,
  formatKeys,
  TUI_COMMANDS,
  type KeyChord,
  type KeyLike,
  type TuiCommand,
} from "./keymap.ts";

/** Co-live namespace for one TUI command (S0 model). */
export type TuiKeyNamespace = "app" | "overlay" | "find" | "mention" | "approval";

/** Reservation class of a namespace (S0 model). */
export type TuiKeyClass = "typing" | "query" | "decision";

/** Policy for one namespace (S0 model). */
export interface TuiNamespacePolicy {
  namespace: TuiKeyNamespace;
  className: TuiKeyClass;
  /** Command ids open to rebinding in this namespace. */
  rebindable: readonly string[];
  /** Namespaces co-live with this one (must not share chords). */
  coLive: readonly TuiKeyNamespace[];
}

/** Latest keys-document version this module writes. */
export const TUI_KEYS_VERSION = 2;

/** Supported keys-document versions. */
export const TUI_KEYS_SUPPORTED_VERSIONS = [1, 2] as const;

/** Upper bound on the configuration file (a hand-written file, not a database). */
export const TUI_KEYS_MAX_BYTES = 16 * 1024;

/** Upper bound on chords for one command (e.g. the help overlay has two). */
export const TUI_KEYS_MAX_CHORDS_PER_COMMAND = 4;

/**
 * Global chords rebindable in every keys-document version (top-level
 * `bindings`). These are the original v1 allowlist and must stay legal in v1.
 */
export const REBINDABLE_GLOBAL_COMMAND_IDS = ["palette", "help", "stash"] as const;

/**
 * App-namespace openers/actions rebindable in v2 `bindings` (S2/S3): they live
 * in the app scope (composer + transcript + always) and stay dead inside modal
 * scopes (find/mention/approval) exactly like their defaults. v1 documents may
 * not name them; v2 extends the `bindings` allowlist to include them.
 */
export const REBINDABLE_APP_COMMAND_IDS = ["find", "agents", "steer", "external-edit"] as const;

/** Transcript read-side actions rebindable in v2 (`transcript` section). */
export const REBINDABLE_TRANSCRIPT_COMMAND_IDS = ["tool-expand", "copy", "panel"] as const;

/** Every command id a keys file may rebind. */
export const REBINDABLE_TUI_COMMAND_IDS = [
  ...REBINDABLE_GLOBAL_COMMAND_IDS,
  ...REBINDABLE_APP_COMMAND_IDS,
  ...REBINDABLE_TRANSCRIPT_COMMAND_IDS,
] as const;

/** One rebindable global command id. */
export type RebindableGlobalCommandId = (typeof REBINDABLE_GLOBAL_COMMAND_IDS)[number];

/** One rebindable app-namespace command id (v2 `bindings`). */
export type RebindableAppCommandId = (typeof REBINDABLE_APP_COMMAND_IDS)[number];

/** One rebindable transcript command id. */
export type RebindableTranscriptCommandId =
  (typeof REBINDABLE_TRANSCRIPT_COMMAND_IDS)[number];

/** One rebindable command id. */
export type RebindableTuiCommandId = (typeof REBINDABLE_TUI_COMMAND_IDS)[number];

/** Raw (already parsed) bindings: command id -> replacement chord list. */
export type TuiKeysBindings = Readonly<Record<string, readonly KeyChord[]>>;

/** Result of parsing one document: bindings are only returned when valid. */
export interface TuiKeysParseResult {
  /** Parsed document version, or `null` when the document is invalid. */
  version: 1 | 2 | null;
  /** Global chords (`bindings` section, v1+v2). */
  bindings: TuiKeysBindings;
  /** Transcript read-side actions (`transcript` section, v2). */
  transcript: TuiKeysBindings;
  diagnostics: readonly string[];
}

/** Result of reading one file. `found` is false for an absent path. */
export interface TuiKeysFileResult {
  /** Parsed document version, or `null` when absent/invalid. */
  version: 1 | 2 | null;
  /** Global chords (`bindings` section, v1+v2). */
  bindings: TuiKeysBindings;
  /** Transcript read-side actions (`transcript` section, v2). */
  transcript: TuiKeysBindings;
  diagnostics: readonly string[];
  found: boolean;
}

/** Result of resolving the effective command table. */
export interface TuiCommandsResolution {
  /** `TUI_COMMANDS` unchanged, or a fresh table with the overridden keys. */
  commands: readonly TuiCommand[];
  /** Empty on success; one honest line per problem otherwise. */
  diagnostics: readonly string[];
}

/** One parsed chord, or a reason why the spec cannot be used. */
export type TuiChordParse = { ok: true; chord: KeyChord } | { ok: false; error: string };

const REBINDABLE_SET: ReadonlySet<string> = new Set(REBINDABLE_TUI_COMMAND_IDS);

/** Co-liveness: may two namespaces share a chord? (S0) */
export function tuiNamespacesCoLive(
  a: TuiKeyNamespace,
  b: TuiKeyNamespace,
): boolean {
  if (a === b) return true;
  if ((a === "app" && b === "overlay") || (a === "overlay" && b === "app")) {
    return true;
  }
  return false;
}

/** Alias for {@link tuiNamespacesCoLive}. */
export const namespacesCoLive = tuiNamespacesCoLive;
/** Alias for {@link tuiNamespacesCoLive}. */
export const areNamespacesCoLive = tuiNamespacesCoLive;
/** Alias for {@link tuiNamespacesCoLive}. */
export const coLiveNamespaces = tuiNamespacesCoLive;
/** Alias for {@link tuiNamespacesCoLive}. */
export const tuiNamespaceCoLive = tuiNamespacesCoLive;

/** The co-liveness matrix as a nested record (S0). */
export const TUI_NAMESPACE_CO_LIVE_MATRIX: Readonly<
  Record<TuiKeyNamespace, Readonly<Record<TuiKeyNamespace, boolean>>>
> = Object.freeze(
  (["app", "overlay", "find", "mention", "approval"] as TuiKeyNamespace[]).reduce(
    (acc, a) => {
      acc[a] = Object.freeze(
        (["app", "overlay", "find", "mention", "approval"] as TuiKeyNamespace[]).reduce(
          (inner, b) => {
            inner[b] = tuiNamespacesCoLive(a, b);
            return inner;
          },
          {} as Record<TuiKeyNamespace, boolean>,
        ),
      );
      return acc;
    },
    {} as Record<TuiKeyNamespace, Readonly<Record<TuiKeyNamespace, boolean>>>,
  ),
);

/** Alias for {@link TUI_NAMESPACE_CO_LIVE_MATRIX}. */
export const NAMESPACE_CO_LIVE_MATRIX = TUI_NAMESPACE_CO_LIVE_MATRIX;
/** Alias for {@link TUI_NAMESPACE_CO_LIVE_MATRIX}. */
export const CO_LIVE_TABLE = TUI_NAMESPACE_CO_LIVE_MATRIX;
/** Alias for {@link TUI_NAMESPACE_CO_LIVE_MATRIX}. */
export const TUI_CO_LIVE_TABLE = TUI_NAMESPACE_CO_LIVE_MATRIX;

/** Namespace policies (S0). */
export function tuiNamespacePolicies(): readonly TuiNamespacePolicy[] {
  return [
    {
      namespace: "app",
      className: "typing",
      rebindable: REBINDABLE_TUI_COMMAND_IDS,
      coLive: ["app", "overlay"],
    },
    {
      namespace: "overlay",
      className: "query",
      rebindable: [],
      coLive: ["overlay", "app"],
    },
    {
      namespace: "find",
      className: "query",
      rebindable: [],
      coLive: ["find"],
    },
    {
      namespace: "mention",
      className: "query",
      rebindable: [],
      coLive: ["mention"],
    },
    {
      namespace: "approval",
      className: "decision",
      rebindable: [],
      coLive: ["approval"],
    },
  ];
}

export const NAMED_KEYS: ReadonlyMap<string, string> = new Map<string, string>([
  ["return", "return"],
  ["enter", "return"],
  ["escape", "escape"],
  ["esc", "escape"],
  ["tab", "tab"],
  ["backspace", "backspace"],
  ["delete", "delete"],
  ["del", "delete"],
  ["insert", "insert"],
  ["ins", "insert"],
  ["home", "home"],
  ["end", "end"],
  ["pageup", "pageup"],
  ["pgup", "pageup"],
  ["pagedown", "pagedown"],
  ["pgdn", "pagedown"],
  ["up", "up"],
  ["down", "down"],
  ["left", "left"],
  ["right", "right"],
  ["space", "space"],
  ...Array.from({ length: 12 }, (_, index) => [`f${index + 1}`, `f${index + 1}`] as const),
]);

const MODIFIERS: ReadonlyMap<string, "ctrl" | "shift" | "alt"> = new Map([
  ["ctrl", "ctrl"],
  ["control", "ctrl"],
  ["shift", "shift"],
  ["alt", "alt"],
  ["meta", "alt"],
  ["opt", "alt"],
]);

/** Keys that belong to typing, modal layering or navigation; never rebindable. */
export const RESERVED_KEY_NAMES: ReadonlySet<string> = new Set([
  "return",
  "escape",
  "tab",
  "backspace",
  "delete",
  "insert",
  "home",
  "end",
  "pageup",
  "pagedown",
  "up",
  "down",
  "left",
  "right",
  "space",
]);

/** Terminal/quit control chords that must keep their meaning. */
export const RESERVED_CTRL_KEYS: ReadonlySet<string> = new Set(["c", "z", "q", "s"]);

const NAME_ALIASES: ReadonlyMap<string, string> = new Map([
  ["enter", "return"],
  ["esc", "escape"],
  ["del", "delete"],
  ["ins", "insert"],
  ["pgup", "pageup"],
  ["pgdn", "pagedown"],
]);

/** Default configuration path (`~/.two-brothers/tui-keys.json`). */
export function defaultTuiKeysPath(home: string = homedir()): string {
  return join(home, ".two-brothers", "tui-keys.json");
}

/** True for one printable, non-control character (a typing key candidate). */
function isSinglePrintableChar(value: string): boolean {
  const units = [...value];
  if (units.length !== 1) return false;
  const char = units[0] ?? "";
  return char !== "" && !/\s/u.test(char) && !/[\u0000-\u001f\u007f]/u.test(char);
}

/** True for a letter or digit in any script (a typing key without modifiers). */
function isTypingCharacter(value: string): boolean {
  return /[\p{L}\p{N}]/u.test(value);
}

function describeProblem(error: string): string {
  return `invalid chord ${error}`;
}

/**
 * Parse one chord spec (`ctrl+p`, `f1`, `?`, `pageup`, …) into a `KeyChord`.
 * This is the grammar only: reserved/typing safety rules are applied when a
 * chord is *bound* ({@link resolveTuiCommands}), so the parser can describe any
 * key the terminal vocabulary has.
 */
export function parseTuiChord(spec: unknown): TuiChordParse {
  if (typeof spec !== "string") {
    return { ok: false, error: describeProblem("— expected a string") };
  }
  const text = spec.trim();
  if (text === "") return { ok: false, error: "invalid chord — the string is empty" };
  if (text.length > 64) return { ok: false, error: `invalid chord — too long (${text.length} chars)` };

  const parts = text.split("+");
  if (parts.some((part) => part.trim() === "")) {
    return { ok: false, error: `invalid chord "${text}" — empty part (write e.g. ctrl+p)` };
  }
  const keyToken = (parts[parts.length - 1] ?? "").trim();
  const modifierTokens = parts.slice(0, -1).map((part) => part.trim().toLowerCase());
  const modifiers: { ctrl: boolean; shift: boolean; alt: boolean } = {
    ctrl: false,
    shift: false,
    alt: false,
  };
  for (const token of modifierTokens) {
    const modifier = MODIFIERS.get(token);
    if (modifier === undefined) {
      return {
        ok: false,
        error: `invalid chord "${text}" — unknown modifier "${token}" (use ctrl, shift or alt)`,
      };
    }
    if (modifiers[modifier]) {
      return { ok: false, error: `invalid chord "${text}" — duplicate modifier "${token}"` };
    }
    modifiers[modifier] = true;
  }

  const lower = keyToken.toLowerCase();
  const named = NAMED_KEYS.get(lower);
  let name: string;
  if (named !== undefined) {
    name = named;
  } else if (isSinglePrintableChar(keyToken)) {
    // Single letters are canonical lowercase (readline reports them that way);
    // symbols keep their exact character.
    name = /[A-Za-z]/u.test(keyToken) ? lower : keyToken;
  } else {
    return {
      ok: false,
      error: `invalid chord "${text}" — the key must be a named key or one printable character`,
    };
  }

  const chord: KeyChord = { name };
  if (modifiers.ctrl) chord.ctrl = true;
  if (modifiers.shift) chord.shift = true;
  if (modifiers.alt) chord.alt = true;
  return { ok: true, chord };
}

/** Canonical registry key name (aliases folded; literals kept as typed). */
function canonicalKeyName(name: string): string {
  const lower = name.toLowerCase();
  const canonical = NAME_ALIASES.get(lower) ?? lower;
  if (NAMED_KEYS.has(canonical)) return NAMED_KEYS.get(canonical) ?? canonical;
  return name.length === 1 ? name : lower;
}

/** Canonical identity of one chord for duplicate/conflict comparisons. */
function chordIdentity(chord: KeyChord): string {
  const flags = `${chord.ctrl === true ? "C" : ""}${chord.alt === true ? "A" : ""}${
    chord.shift === true ? "S" : ""
  }`;
  return `${flags}:${canonicalKeyName(chord.name)}`;
}

/** Validate an already-shaped chord for rebinding (shared by parser + resolver). */
export function chordBindingProblem(
  chord: unknown,
  where: string,
  policy?: TuiNamespacePolicy,
): string | null {
  void policy;
  if (chord === null || typeof chord !== "object" || Array.isArray(chord)) {
    return `${where}: chord must be an object`;
  }
  const candidate = chord as Partial<KeyChord> & { name?: unknown };
  if (typeof candidate.name !== "string" || candidate.name.trim() === "") {
    return `${where}: chord must have a non-empty name`;
  }
  const spec = formatChord(candidate as KeyChord);
  const named = NAMED_KEYS.get(candidate.name.toLowerCase());
  if (named !== undefined && RESERVED_KEY_NAMES.has(named)) {
    return `${where}: ${spec} is reserved for typing, navigation or the Escape/quit/picker layering`;
  }
  if (named === undefined && !isSinglePrintableChar(candidate.name)) {
    return `${where}: ${spec} is not a named key or a single printable character`;
  }
  const ctrl = candidate.ctrl === true;
  const shift = candidate.shift === true;
  const alt = candidate.alt === true;
  if (named === undefined && !ctrl && !shift && !alt && isTypingCharacter(candidate.name)) {
    return `${where}: ${spec} would swallow typing; add ctrl, shift or alt`;
  }
  if (ctrl && !shift && !alt && RESERVED_CTRL_KEYS.has(candidate.name.toLowerCase())) {
    return `${where}: ${spec} is reserved for quit/terminal control`;
  }
  return null;
}

function errorMessage(exc: unknown): string {
  return exc instanceof Error ? exc.message : String(exc);
}

function parseBindingsSection(
  raw: unknown,
  section: "bindings" | "transcript",
  source: string,
  version: 1 | 2,
): { bindings: Record<string, readonly KeyChord[]>; diagnostics: string[] } {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      bindings: {},
      diagnostics: [`${source}: "${section}" must be an object mapping command ids to chord arrays`],
    };
  }
  const allowed: readonly string[] =
    section === "bindings"
      ? version === 2
        ? [...REBINDABLE_GLOBAL_COMMAND_IDS, ...REBINDABLE_APP_COMMAND_IDS]
        : REBINDABLE_GLOBAL_COMMAND_IDS
      : REBINDABLE_TRANSCRIPT_COMMAND_IDS;
  // v1 has no transcript section, so non-global ids are simply unknown in v1.
  const other: readonly string[] =
    version === 1
      ? []
      : section === "bindings"
        ? REBINDABLE_TRANSCRIPT_COMMAND_IDS
        : [...REBINDABLE_GLOBAL_COMMAND_IDS, ...REBINDABLE_APP_COMMAND_IDS];
  const bindings: Record<string, readonly KeyChord[]> = {};
  const diagnostics: string[] = [];
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!allowed.includes(id)) {
      if (other.includes(id)) {
        diagnostics.push(`${source}: "${id}" does not belong in "${section}"`);
      } else {
        diagnostics.push(`${source}: unknown or non-rebindable command id "${id}"`);
      }
      continue;
    }
    if (!Array.isArray(value) || value.length === 0) {
      diagnostics.push(`${source}: "${id}" must be a non-empty array of chord strings`);
      continue;
    }
    if (value.length > TUI_KEYS_MAX_CHORDS_PER_COMMAND) {
      diagnostics.push(
        `${source}: "${id}" has ${value.length} chords (max ${TUI_KEYS_MAX_CHORDS_PER_COMMAND})`,
      );
      continue;
    }
    const chords: KeyChord[] = [];
    let entryOk = true;
    for (const rawChord of value) {
      const parsed = parseTuiChord(rawChord);
      if (!parsed.ok) {
        diagnostics.push(`${source}: "${id}": ${parsed.error}`);
        entryOk = false;
        break;
      }
      chords.push(parsed.chord);
    }
    if (entryOk) bindings[id] = chords;
  }
  return { bindings, diagnostics };
}

/**
 * Parse one versioned keys document. Structural problems (invalid JSON, wrong
 * version, unknown top-level keys in v2, a malformed section, an empty/oversized
 * chord list, an unparsable chord) reject the whole document: the caller keeps
 * the defaults. Command-id/allowlist/duplicate/conflict checks happen in
 * {@link resolveTuiCommands}, which owns the registry.
 */
export function parseTuiKeysDocument(text: string, source: string): TuiKeysParseResult {
  // Accept a UTF-8 BOM: Windows editors commonly prepend one to hand-written
  // JSON, and a BOM must not turn a valid file into a diagnostic.
  const cleanText = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const fail = (message: string): TuiKeysParseResult => ({
    version: null,
    bindings: {},
    transcript: {},
    diagnostics: [`${source}: ${message}`],
  });

  let document: unknown;
  try {
    document = JSON.parse(cleanText);
  } catch {
    // Never surface the parser message: V8 quotes a short input excerpt, and
    // this diagnostic reaches `doctor` (a content-blind check) and the TUI.
    return fail("invalid JSON");
  }
  if (document === null || typeof document !== "object" || Array.isArray(document)) {
    return fail('the document must be a JSON object like { "version": 2, "bindings": { … } }');
  }
  const record = document as Record<string, unknown>;
  const version = record.version;
  if (version !== 1 && version !== 2) {
    // The version value is file content too; report only what is expected.
    return fail("unsupported version (expected 1 or 2)");
  }

  if (version === 1) {
    // v1: only `version` and `bindings` are meaningful; preserve legacy
    // tolerance for unknown top-level keys so existing files keep loading.
    const rawBindings = record.bindings;
    if (rawBindings === undefined) {
      return { version: 1, bindings: {}, transcript: {}, diagnostics: [] };
    }
    const parsed = parseBindingsSection(rawBindings, "bindings", source, 1);
    if (parsed.diagnostics.length > 0) {
      return { version: null, bindings: {}, transcript: {}, diagnostics: parsed.diagnostics };
    }
    return { version: 1, bindings: parsed.bindings, transcript: {}, diagnostics: [] };
  }

  // v2: strict top-level shape.
  const allowedTopLevel = new Set(["version", "bindings", "transcript"]);
  for (const key of Object.keys(record)) {
    if (!allowedTopLevel.has(key)) {
      return fail(`unknown top-level key "${key}" (expected version, bindings, transcript)`);
    }
  }

  let bindings: Record<string, readonly KeyChord[]> = {};
  let transcript: Record<string, readonly KeyChord[]> = {};
  const diagnostics: string[] = [];
  if (record.bindings !== undefined) {
    const parsed = parseBindingsSection(record.bindings, "bindings", source, 2);
    diagnostics.push(...parsed.diagnostics);
    bindings = parsed.bindings;
  }
  if (record.transcript !== undefined) {
    const parsed = parseBindingsSection(record.transcript, "transcript", source, 2);
    diagnostics.push(...parsed.diagnostics);
    transcript = parsed.bindings;
  }
  if (diagnostics.length > 0) {
    // Fail soft and atomically: one bad entry never leaves a half-applied table.
    return { version: null, bindings: {}, transcript: {}, diagnostics };
  }
  return { version: 2, bindings, transcript, diagnostics: [] };
}

/** Options for {@link readTuiKeysFile}. */
export interface TuiKeysFileOptions {
  /** Report an absent file (the operator named it explicitly). */
  missingIsDiagnostic?: boolean;
  /**
   * What the diagnostics say happens on failure. The startup resolver keeps the
   * default chords; a live reload keeps the previous (last good) table, so the
   * reload path passes its own honest wording.
   */
  fallbackMessage?: string;
}

/**
 * Read and parse one keys file. A missing path is not an error by itself (the
 * default location is optional); pass `missingIsDiagnostic` when the operator
 * named the path explicitly, so a typo is reported instead of silently ignored.
 */
export function readTuiKeysFile(
  filePath: string,
  options: TuiKeysFileOptions = {},
): TuiKeysFileResult {
  const fallback = options.fallbackMessage ?? "using the default chords";
  let stats;
  try {
    stats = statSync(filePath);
  } catch (exc) {
    const code = (exc as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return {
        version: null,
        bindings: {},
        transcript: {},
        diagnostics:
          options.missingIsDiagnostic === true
            ? [`${filePath}: file not found; ${fallback}`]
            : [],
        found: false,
      };
    }
    return {
      version: null,
      bindings: {},
      transcript: {},
      diagnostics: [`${filePath}: cannot read (${errorMessage(exc)}); ${fallback}`],
      found: false,
    };
  }
  if (!stats.isFile()) {
    return {
      version: null,
      bindings: {},
      transcript: {},
      diagnostics: [`${filePath}: not a file; ${fallback}`],
      found: true,
    };
  }
  if (stats.size > TUI_KEYS_MAX_BYTES) {
    return {
      version: null,
      bindings: {},
      transcript: {},
      diagnostics: [
        `${filePath}: file is ${stats.size} bytes (max ${TUI_KEYS_MAX_BYTES}); ${fallback}`,
      ],
      found: true,
    };
  }
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (exc) {
    return {
      version: null,
      bindings: {},
      transcript: {},
      diagnostics: [`${filePath}: cannot read (${errorMessage(exc)}); ${fallback}`],
      found: true,
    };
  }
  if (Buffer.byteLength(text, "utf8") > TUI_KEYS_MAX_BYTES) {
    return {
      version: null,
      bindings: {},
      transcript: {},
      diagnostics: [`${filePath}: file exceeds ${TUI_KEYS_MAX_BYTES} bytes; ${fallback}`],
      found: true,
    };
  }
  const parsed = parseTuiKeysDocument(text, filePath);
  return {
    version: parsed.version,
    bindings: parsed.bindings,
    transcript: parsed.transcript,
    diagnostics: parsed.diagnostics,
    found: true,
  };
}

const GLOBAL_SET: ReadonlySet<string> = new Set(REBINDABLE_GLOBAL_COMMAND_IDS);
const APP_SET: ReadonlySet<string> = new Set(REBINDABLE_APP_COMMAND_IDS);
const BINDINGS_SET: ReadonlySet<string> = new Set([
  ...REBINDABLE_GLOBAL_COMMAND_IDS,
  ...REBINDABLE_APP_COMMAND_IDS,
]);
const TRANSCRIPT_SET: ReadonlySet<string> = new Set(REBINDABLE_TRANSCRIPT_COMMAND_IDS);

function validateBindingSection(
  sectionLabel: "bindings" | "transcript",
  allowed: ReadonlySet<string>,
  entries: readonly [string, readonly KeyChord[]][],
  knownIds: ReadonlySet<string>,
  seen: Map<string, { commandId: string; chord: KeyChord }>,
  overridden: Map<string, readonly KeyChord[]>,
  diagnostics: string[],
): void {
  for (const [commandId, chords] of entries) {
    if (!knownIds.has(commandId)) {
      diagnostics.push(`"${commandId}": unknown or non-rebindable command id "${commandId}"`);
      continue;
    }
    if (!REBINDABLE_SET.has(commandId)) {
      diagnostics.push(
        `"${commandId}": not a rebindable command (allowed: ${REBINDABLE_TUI_COMMAND_IDS.join(", ")})`,
      );
      continue;
    }
    if (!allowed.has(commandId)) {
      const other = sectionLabel === "bindings" ? "transcript" : "bindings";
      diagnostics.push(
        `"${commandId}": belongs in the "${other}" section (not "${sectionLabel}")`,
      );
      continue;
    }
    if (overridden.has(commandId)) {
      diagnostics.push(`"${commandId}": duplicate command entry`);
      continue;
    }
    if (!Array.isArray(chords) || chords.length === 0) {
      diagnostics.push(`"${commandId}": needs a non-empty array of chords`);
      continue;
    }
    if (chords.length > TUI_KEYS_MAX_CHORDS_PER_COMMAND) {
      diagnostics.push(
        `"${commandId}": ${chords.length} chords (max ${TUI_KEYS_MAX_CHORDS_PER_COMMAND})`,
      );
      continue;
    }
    const accepted: KeyChord[] = [];
    for (const chord of chords) {
      const problem = chordBindingProblem(chord, `"${commandId}"`);
      if (problem !== null) {
        diagnostics.push(problem);
        continue;
      }
      const identity = chordIdentity(chord);
      const previous = seen.get(identity);
      if (previous !== undefined) {
        diagnostics.push(
          previous.commandId === commandId
            ? `"${commandId}": duplicate chord ${formatChord(chord)}`
            : `"${commandId}": ${formatChord(chord)} is already used by "${previous.commandId}"`,
        );
        continue;
      }
      seen.set(identity, { commandId, chord });
      accepted.push(chord);
    }
    overridden.set(commandId, accepted);
  }
}

/**
 * Validate raw bindings against the registry and produce the effective command
 * table. On any diagnostic the defaults are returned (atomically), so a bad
 * file can never leave a partially rebindable keyboard.
 */
export function resolveTuiCommands(
  bindings: TuiKeysBindings = {},
  transcript: TuiKeysBindings = {},
): TuiCommandsResolution {
  const diagnostics: string[] = [];
  const knownIds = new Set(TUI_COMMANDS.map((command) => command.id));
  const bindingEntries = Object.entries(bindings);
  const transcriptEntries = Object.entries(transcript);
  if (bindingEntries.length === 0 && transcriptEntries.length === 0) {
    return { commands: TUI_COMMANDS, diagnostics: [] };
  }

  const seen = new Map<string, { commandId: string; chord: KeyChord }>();
  const overridden = new Map<string, readonly KeyChord[]>();
  validateBindingSection("bindings", BINDINGS_SET, bindingEntries, knownIds, seen, overridden, diagnostics);
  validateBindingSection("transcript", TRANSCRIPT_SET, transcriptEntries, knownIds, seen, overridden, diagnostics);

  // A rebinding must never shadow a fixed registry chord (the operator has no
  // way to discover that the fixed action lost its key), and it must not take a
  // chord another rebindable command still holds in this configuration (they
  // must move that chord first, or the two edits would contradict).
  if (diagnostics.length === 0) {
    for (const command of TUI_COMMANDS) {
      if (overridden.has(command.id)) continue;
      for (const chord of command.keys ?? []) {
        const identity = chordIdentity(chord);
        const requested = seen.get(identity);
        if (requested !== undefined) {
          const target = REBINDABLE_SET.has(command.id)
            ? `another rebindable chord ("${command.id}") — change or reset that one first`
            : `the fixed command "${command.id}"`;
          diagnostics.push(
            `"${requested.commandId}": ${formatChord(requested.chord)} is already bound to ${target}`,
          );
        }
      }
    }
  }

  if (diagnostics.length > 0) {
    return { commands: TUI_COMMANDS, diagnostics };
  }

  const commands: TuiCommand[] = TUI_COMMANDS.map((command) => {
    const replacement = overridden.get(command.id);
    return replacement === undefined ? command : { ...command, keys: replacement };
  });
  return { commands, diagnostics: [] };
}

/**
 * Resolve the effective commands from one configured path (or `null` for the
 * defaults). Read diagnostics and validation diagnostics are combined; the
 * caller prints them as one honest line and keeps using `commands`.
 */
export function resolveTuiCommandsFromFile(
  filePath: string | null,
  options: { explicit?: boolean } = {},
): TuiCommandsResolution {
  if (filePath === null) return { commands: TUI_COMMANDS, diagnostics: [] };
  const file = readTuiKeysFile(filePath, {
    missingIsDiagnostic: options.explicit === true,
  });
  if (file.diagnostics.length > 0) {
    return { commands: TUI_COMMANDS, diagnostics: file.diagnostics };
  }
  const resolved = resolveTuiCommands(file.bindings, file.transcript);
  if (resolved.diagnostics.length > 0) {
    // Prefix resolution diagnostics with the file they came from.
    return {
      commands: TUI_COMMANDS,
      diagnostics: resolved.diagnostics.map((line) => `${filePath}: ${line}`),
    };
  }
  return resolved;
}

// --------------------------------------------------------------------------- //
// in-TUI editor support: capture, validate-and-apply, atomic save
// --------------------------------------------------------------------------- //

/**
 * Why one keypress while the editor waits for a chord produced no candidate:
 * an auto-repeat, a bare modifier (the real key is still coming), a bracketed
 * paste, or a key the file grammar cannot represent. The first three keep the
 * capture waiting silently; `unrepresentable` carries the parser's honest
 * reason.
 */
export type TuiChordCaptureResult =
  | { ok: true; chord: KeyChord }
  | {
      ok: false;
      reason: "repeat" | "modifier-only" | "paste" | "unrepresentable";
      detail?: string;
    };

/** True when the terminal reports a plain modifier press (no real key yet). */
const MODIFIER_KEY_NAMES: ReadonlySet<string> = new Set([
  "shift",
  "ctrl",
  "control",
  "alt",
  "meta",
]);

/**
 * Turn one keypress into a storable chord for the editor.
 *
 * The candidate is built as a chord SPEC and parsed by {@link parseTuiChord}, so
 * whatever the editor accepts is exactly what the keys file can express — the
 * editor can never persist a binding the loader would reject. A literal symbol
 * drops the terminal's Shift flag: `keymap.matchChord` treats symbols as
 * shift-agnostic (pressing `?` arrives as Shift+/ on most layouts), so storing
 * Shift on one would only make the label claim a modifier the matcher ignores.
 */
export function captureTuiChord(key: KeyLike): TuiChordCaptureResult {
  if (key.repeat === true) return { ok: false, reason: "repeat" };
  const name = (key.name ?? "").trim();
  if (name === "") return { ok: false, reason: "modifier-only" };
  if (name === "paste" || name === "paste-start" || name === "paste-end") {
    return { ok: false, reason: "paste" };
  }
  if (MODIFIER_KEY_NAMES.has(name.toLowerCase())) return { ok: false, reason: "modifier-only" };
  const units = [...name];
  const literalSymbol = units.length === 1 && !/[A-Za-z0-9]/u.test(name);
  const shift = literalSymbol ? false : key.shift === true;
  const parts: string[] = [];
  if (key.ctrl === true) parts.push("ctrl");
  if (shift) parts.push("shift");
  if (key.alt === true) parts.push("alt");
  parts.push(name);
  const parsed = parseTuiChord(parts.join("+"));
  if (!parsed.ok) {
    return { ok: false, reason: "unrepresentable", detail: parsed.error };
  }
  return { ok: true, chord: parsed.chord };
}

/** The keys-file chord spec for one chord (`ctrl+shift+p`, `f1`, `?`). */
export function formatTuiChordSpec(chord: KeyChord): string {
  const parts: string[] = [];
  if (chord.ctrl === true) parts.push("ctrl");
  if (chord.shift === true) parts.push("shift");
  if (chord.alt === true) parts.push("alt");
  parts.push(chord.name);
  return parts.join("+");
}

function sameChordList(left: readonly KeyChord[], right: readonly KeyChord[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((chord, index) => {
    const other = right[index];
    return other !== undefined && chordIdentity(chord) === chordIdentity(other);
  });
}

/**
 * The explicit overrides the effective table currently carries: one entry per
 * rebindable command whose chords differ from the registry default. A command
 * still on its default is omitted, so a save never freezes a default into the
 * file, and a file that explicitly re-specifies a default reads as no override
 * (semantically identical).
 */
export interface TuiKeysBindingsDocument {
  bindings: TuiKeysBindings;
  transcript: TuiKeysBindings;
}

export function tuiKeyBindingsFromCommands(
  commands: readonly TuiCommand[],
): TuiKeysBindingsDocument {
  const bindings: Record<string, readonly KeyChord[]> = {};
  const transcript: Record<string, readonly KeyChord[]> = {};
  for (const id of [...REBINDABLE_GLOBAL_COMMAND_IDS, ...REBINDABLE_APP_COMMAND_IDS]) {
    const current = commands.find((command) => command.id === id);
    const fallback = TUI_COMMANDS.find((command) => command.id === id);
    const currentKeys = current?.keys ?? [];
    if (current === undefined || sameChordList(currentKeys, fallback?.keys ?? [])) continue;
    if (currentKeys.length === 0) continue;
    bindings[id] = currentKeys.map((chord) => ({ ...chord }));
  }
  for (const id of REBINDABLE_TRANSCRIPT_COMMAND_IDS) {
    const current = commands.find((command) => command.id === id);
    const fallback = TUI_COMMANDS.find((command) => command.id === id);
    const currentKeys = current?.keys ?? [];
    if (current === undefined || sameChordList(currentKeys, fallback?.keys ?? [])) continue;
    if (currentKeys.length === 0) continue;
    transcript[id] = currentKeys.map((chord) => ({ ...chord }));
  }
  return { bindings, transcript };
}

/** Result of one editor change: the validated set, or honest diagnostics. */
export type TuiKeysChangeResult =
  | {
      ok: true;
      bindings: TuiKeysBindings;
      transcript: TuiKeysBindings;
      commands: readonly TuiCommand[];
    }
  | { ok: false; diagnostics: readonly string[] };

function validateTuiKeysChange(
  nextBindings: TuiKeysBindings,
  nextTranscript: TuiKeysBindings,
): TuiKeysChangeResult {
  const resolved = resolveTuiCommands(nextBindings, nextTranscript);
  if (resolved.diagnostics.length > 0) {
    return { ok: false, diagnostics: resolved.diagnostics };
  }
  return {
    ok: true,
    bindings: nextBindings,
    transcript: nextTranscript,
    commands: resolved.commands,
  };
}

/**
 * Point one rebindable command at exactly one chord. The whole resulting set is
 * validated by {@link resolveTuiCommands} — the same duplicate, reserved and
 * fixed-chord rules the file loader applies — so the editor refuses a chord a
 * fixed key or another rebindable chord already owns instead of silently
 * shadowing it. A rejected change returns the diagnostics and leaves the
 * caller's bindings untouched.
 */
export function bindTuiCommandChord(
  bindings: TuiKeysBindings,
  transcript: TuiKeysBindings,
  commandId: RebindableTuiCommandId,
  chord: KeyChord,
): TuiKeysChangeResult {
  if (TRANSCRIPT_SET.has(commandId)) {
    return validateTuiKeysChange(bindings, { ...transcript, [commandId]: [{ ...chord }] });
  }
  return validateTuiKeysChange({ ...bindings, [commandId]: [{ ...chord }] }, transcript);
}

/** Drop every override (all rebindable commands back to their defaults); validated. */
export function resetAllTuiCommandChords(): TuiKeysChangeResult {
  return validateTuiKeysChange({}, {});
}

function nonEmptyBindings(
  ids: readonly string[],
  bindings: TuiKeysBindings,
): Record<string, string[]> {
  const written: Record<string, string[]> = {};
  for (const id of ids) {
    const chords = bindings[id];
    if (chords === undefined || chords.length === 0) continue;
    written[id] = chords.map(formatTuiChordSpec);
  }
  return written;
}

/**
 * The versioned document for a validated binding set. Chords are written in
 * the parser's canonical spec form (`[ctrl+][shift+][alt+]key`) and commands in
 * the allowlist's fixed order, so the same bindings always produce the same
 * bytes. Writes v1 when only the three global chords are overridden; writes v2
 * when any app-namespace binding or transcript override is present.
 */
export function serializeTuiKeysDocument(
  bindings: TuiKeysBindings,
  transcript: TuiKeysBindings = {},
): string {
  const writtenGlobals = nonEmptyBindings(REBINDABLE_GLOBAL_COMMAND_IDS, bindings);
  const writtenApp = nonEmptyBindings(REBINDABLE_APP_COMMAND_IDS, bindings);
  const writtenBindings = { ...writtenGlobals, ...writtenApp };
  const writtenTranscript = nonEmptyBindings(REBINDABLE_TRANSCRIPT_COMMAND_IDS, transcript);
  if (Object.keys(writtenApp).length > 0 || Object.keys(writtenTranscript).length > 0) {
    const doc: Record<string, unknown> = { version: 2, bindings: writtenBindings };
    if (Object.keys(writtenTranscript).length > 0) doc.transcript = writtenTranscript;
    return `${JSON.stringify(doc, null, 2)}\n`;
  }
  return `${JSON.stringify({ version: 1, bindings: writtenGlobals }, null, 2)}\n`;
}

/** Outcome of one keys-file write: `ok` or one honest, actionable error. */
export type TuiKeysSaveResult = { ok: true } | { ok: false; error: string };

/**
 * Write one validated binding set to the captured keys file, atomically.
 *
 * The caller's in-TUI edit goes through the same schema the loader reads: the
 * set is re-validated here (never write a document the next start would
 * reject), the size cap is enforced, and the target is replaced with a
 * same-directory temp file + rename, so a crash mid-write leaves the previous
 * file intact. Every failure is returned, never thrown: the editor keeps the
 * dialog open with the real message and nothing on disk changes.
 */
export function saveTuiKeysBindings(
  filePath: string,
  bindings: TuiKeysBindings,
  transcript: TuiKeysBindings = {},
): TuiKeysSaveResult {
  if (filePath.trim() === "") {
    return { ok: false, error: "no keys-file path is configured" };
  }
  const resolved = resolveTuiCommands(bindings, transcript);
  if (resolved.diagnostics.length > 0) {
    return {
      ok: false,
      error: `refusing to write an invalid keys file: ${resolved.diagnostics.join("; ")}`,
    };
  }
  const payload = serializeTuiKeysDocument(bindings, transcript);
  if (Buffer.byteLength(payload, "utf8") > TUI_KEYS_MAX_BYTES) {
    return { ok: false, error: `the keys document exceeds ${TUI_KEYS_MAX_BYTES} bytes` };
  }
  const directory = dirname(filePath);
  const tempPath = join(
    directory,
    `.${basename(filePath)}.${process.pid}.${Date.now().toString(36)}` +
      `.${Math.random().toString(36).slice(2, 8)}.tmp`,
  );
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(tempPath, payload, { encoding: "utf8", mode: 0o600 });
    renameSync(tempPath, filePath);
    return { ok: true };
  } catch (exc) {
    try {
      unlinkSync(tempPath);
    } catch {
      // the temp file may never have been created, or the rename consumed it
    }
    return { ok: false, error: `cannot write ${filePath} (${errorMessage(exc)})` };
  }
}

// --------------------------------------------------------------------------- //
// live status + reload for the in-TUI `/keys` command
// --------------------------------------------------------------------------- //

/** Where the configured keys-file path came from. */
export type TuiKeysOrigin = "flag" | "env" | "default";

/** One captured keys-file location: resolved path + where it came from. */
export interface TuiKeysSource {
  path: string;
  origin: TuiKeysOrigin;
}

/** What one load attempt found (`loaded` / absent / unreadable-or-invalid). */
export type TuiKeysLoadState = "loaded" | "missing" | "invalid";

/**
 * How a TUI session's keys file is kept up to date: `off` (on-demand reload
 * only), `on` (the watcher polls the captured path) or `unavailable` (there is
 * no captured source to watch — embedded callers that inject commands).
 */
export type TuiKeysWatchState = "off" | "on" | "unavailable";

/** Result of loading or reloading one keys file. */
export interface TuiKeysLoadResult {
  /** The new table on a successful load; the caller's previous table otherwise. */
  commands: readonly TuiCommand[];
  /** Empty on success; honest lines on failure. */
  diagnostics: readonly string[];
  state: TuiKeysLoadState;
  /** Parsed document version on a successful load, else `null`. */
  version: 1 | 2 | null;
}

/** Status reported by `/keys show`. */
export interface TuiKeysStatus {
  /** Captured at startup; `null` when an embedding injected commands directly. */
  source: TuiKeysSource | null;
  state: TuiKeysLoadState | "none";
  diagnostics: readonly string[];
  /** Parsed document version on a successful load, else `null`. */
  version?: 1 | 2 | null;
  /**
   * How the file is kept up to date. Omitted by older callers: a session with
   * a captured source then reports `off`, one without a source `unavailable`.
   */
  watch?: TuiKeysWatchState;
}

/** Bound for one displayed diagnostic line (the notice stays readable). */
export const TUI_KEYS_DIAGNOSTIC_MAX_CHARS = 240;

function sourceMissingIsDiagnostic(source: TuiKeysSource): boolean {
  return source.origin !== "default";
}

/**
 * Load the captured keys-file source once. Fail-soft like the startup resolver:
 * a missing default file is silent, an absent explicit path is diagnosed, and
 * an unreadable/invalid file reports diagnostics. `state` separates a real load
 * from absence/failure so `/keys` can report the truth.
 */
export function loadTuiKeyCommands(
  source: TuiKeysSource,
  options: { fallbackMessage?: string } = {},
): TuiKeysLoadResult {
  const file = readTuiKeysFile(source.path, {
    missingIsDiagnostic: sourceMissingIsDiagnostic(source),
    ...(options.fallbackMessage !== undefined ? { fallbackMessage: options.fallbackMessage } : {}),
  });
  if (file.diagnostics.length > 0) {
    return {
      commands: TUI_COMMANDS,
      diagnostics: file.diagnostics,
      state: file.found ? "invalid" : "missing",
      version: null,
    };
  }
  if (!file.found) {
    return { commands: TUI_COMMANDS, diagnostics: [], state: "missing", version: null };
  }
  const resolved = resolveTuiCommands(file.bindings, file.transcript);
  if (resolved.diagnostics.length > 0) {
    return {
      commands: TUI_COMMANDS,
      diagnostics: resolved.diagnostics.map((line) => `${source.path}: ${line}`),
      state: "invalid",
      version: null,
    };
  }
  return {
    commands: resolved.commands,
    diagnostics: [],
    state: "loaded",
    version: file.version,
  };
}

/**
 * Reload the captured source for `/keys reload`.
 *
 * Rule: **keep the last good command table on every non-loaded outcome.** A
 * broken, unreadable or absent file never silently replaces a previously
 * loaded valid table with the defaults; only a successful load swaps the table.
 * Absence keeps the previous chords and is reported without a diagnostic when
 * the source is the optional default path.
 */
export function reloadTuiCommands(
  source: TuiKeysSource,
  previous: readonly TuiCommand[],
  options: { fallbackMessage?: string } = {},
): TuiKeysLoadResult {
  const loaded = loadTuiKeyCommands(source, {
    fallbackMessage: options.fallbackMessage ?? "the previous chords were kept",
  });
  if (loaded.state === "loaded") return loaded;
  return {
    commands: previous,
    diagnostics: loaded.diagnostics,
    state: loaded.state,
    version: loaded.version,
  };
}

// --------------------------------------------------------------------------- //
// opt-in file watcher (`tui --keys-watch` / `TWO_BROTHERS_TUI_KEYS_WATCH`)
// --------------------------------------------------------------------------- //

/** Default polling interval of the opt-in keys-file watcher (milliseconds). */
export const TUI_KEYS_WATCH_INTERVAL_MS = 500;

/** Default debounce/coalescing window for one detected change (milliseconds). */
export const TUI_KEYS_WATCH_DEBOUNCE_MS = 200;

/** Options for {@link watchTuiKeysFile}. */
export interface TuiKeysWatchOptions {
  /**
   * Called once per coalesced detected change with the reload outcome. The
   * callback only reports: the watcher itself never renders or exits, and a
   * throwing consumer cannot break the poll loop.
   */
  onChange: (result: TuiKeysLoadResult) => void;
  /**
   * The table the caller currently uses. A failed reload keeps it (the same
   * last-good rule as `/keys reload`).
   */
  current: () => readonly TuiCommand[];
  /** Poll interval override in milliseconds (tests/embedding); default 500. */
  intervalMs?: number;
  /** Debounce window override in milliseconds (tests/embedding); default 200. */
  debounceMs?: number;
}

/** A running watcher: `active` stays honest until {@link TuiKeysWatchHandle.stop}. */
export interface TuiKeysWatchHandle {
  readonly active: boolean;
  stop(): void;
}

/** Stat identity compared between polls; an absent path is representable. */
interface TuiKeysFileSignature {
  exists: boolean;
  size: number;
  mtimeMs: number;
  ino: number;
}

function tuiKeysFileSignature(filePath: string): TuiKeysFileSignature {
  try {
    const stats = statSync(filePath);
    return { exists: true, size: stats.size, mtimeMs: stats.mtimeMs, ino: stats.ino };
  } catch {
    // Fail soft: an unreadable/absent path is just "not there" for watching.
    return { exists: false, size: 0, mtimeMs: 0, ino: 0 };
  }
}

function sameTuiKeysFileSignature(
  left: TuiKeysFileSignature,
  right: TuiKeysFileSignature,
): boolean {
  return (
    left.exists === right.exists &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ino === right.ino
  );
}

function watchDuration(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

/**
 * Start the opt-in keys-file watcher.
 *
 * `node:fs.watchFile` is a stat poll, which is portable on Windows and notices
 * both an editor's save-by-rename (a new file identity) and the creation of a
 * path that was absent. Each detected change is debounced/coalesced and then
 * reloaded through {@link reloadTuiCommands}, so a watcher-triggered reload and
 * `/keys reload` share one validated path and one last-good-table rule.
 *
 * Fail-soft: an unreadable path is watched like an absent one (absence is a
 * valid state the caller reports), and a file whose stat identity cannot change
 * (same size, same mtime, same file identity) is not observable. Returns `null`
 * when the poll cannot be installed at all instead of throwing.
 */
export function watchTuiKeysFile(
  source: TuiKeysSource,
  options: TuiKeysWatchOptions,
): TuiKeysWatchHandle | null {
  const intervalMs = watchDuration(options.intervalMs, TUI_KEYS_WATCH_INTERVAL_MS);
  const debounceMs = watchDuration(options.debounceMs, TUI_KEYS_WATCH_DEBOUNCE_MS);
  let signature = tuiKeysFileSignature(source.path);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let active = false;

  const listener = (): void => {
    const seen = tuiKeysFileSignature(source.path);
    if (sameTuiKeysFileSignature(seen, signature)) return;
    signature = seen;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!active) return;
      let result: TuiKeysLoadResult;
      try {
        result = reloadTuiCommands(source, options.current());
      } catch {
        // The reload path is fail-soft by contract; this only guards a broken
        // caller table, and still keeps it with one honest diagnostic.
        result = {
          commands: options.current(),
          diagnostics: [`${source.path}: reload failed (unexpected error)`],
          state: "invalid",
          version: null,
        };
      }
      try {
        options.onChange(result);
      } catch {
        // A consumer/render error must never break the poll loop.
      }
    }, debounceMs);
    timer.unref?.();
  };

  try {
    watchFile(source.path, { persistent: false, interval: intervalMs }, listener);
  } catch {
    return null;
  }
  active = true;
  return {
    get active(): boolean {
      return active;
    },
    stop(): void {
      if (!active) return;
      active = false;
      unwatchFile(source.path, listener);
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

/** The `/keys show` watch line: honest `on` / `off` / `unavailable`. */
export function describeTuiKeysWatch(watch: TuiKeysWatchState): string {
  if (watch === "on") {
    return "keys watch: on (valid file changes apply automatically)";
  }
  if (watch === "off") {
    return (
      "keys watch: off (enable with --keys-watch or TWO_BROTHERS_TUI_KEYS_WATCH=1; " +
      "captured at startup)"
    );
  }
  return "keys watch: unavailable (no keys-file source captured for this TUI session)";
}

/** The watcher state a session should report: no source can never be watched. */
export function resolvedTuiKeysWatchState(
  source: TuiKeysSource | null,
  watch: TuiKeysWatchState | undefined,
): TuiKeysWatchState {
  if (source === null) return "unavailable";
  return watch ?? "off";
}

/** The effective chords for one rebindable command group. */
function keySummary(
  ids: readonly RebindableTuiCommandId[],
  commands: readonly TuiCommand[],
): string {
  const parts: string[] = [];
  for (const id of ids) {
    const command = commands.find((candidate) => candidate.id === id);
    const keys = command === undefined ? "" : formatKeys(command);
    parts.push(`${id} ${keys === "" ? "(unbound)" : keys}`);
  }
  return parts.join(" · ");
}

/** The three effective global chords as `palette Ctrl+P · help ? / F1 · stash Ctrl+O`. */
export function globalKeySummary(commands: readonly TuiCommand[]): string {
  return keySummary(REBINDABLE_GLOBAL_COMMAND_IDS, commands);
}

/** The effective app-namespace opener/action chords (v2 `bindings`). */
export function appKeySummary(commands: readonly TuiCommand[]): string {
  return keySummary(REBINDABLE_APP_COMMAND_IDS, commands);
}

/** The effective transcript read-side chords. */
export function transcriptKeySummary(commands: readonly TuiCommand[]): string {
  return keySummary(REBINDABLE_TRANSCRIPT_COMMAND_IDS, commands);
}

function hasOverrides(ids: readonly RebindableTuiCommandId[], commands: readonly TuiCommand[]): boolean {
  return ids.some((id) => {
    const current = commands.find((candidate) => candidate.id === id);
    const fallback = TUI_COMMANDS.find((candidate) => candidate.id === id);
    return formatKeys({ keys: current?.keys }) !== formatKeys({ keys: fallback?.keys });
  });
}

function boundedDiagnostic(diagnostics: readonly string[]): string {
  const joined = diagnostics.join("; ");
  return joined.length > TUI_KEYS_DIAGNOSTIC_MAX_CHARS
    ? `${joined.slice(0, TUI_KEYS_DIAGNOSTIC_MAX_CHARS - 1)}…`
    : joined;
}

/** Bound a composed `/keys` notice line. */
export function boundTuiKeysNotice(text: string): string {
  const max = TUI_KEYS_DIAGNOSTIC_MAX_CHARS + 80;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * The `/keys show` lines: effective global, app-namespace and transcript
 * chords, the captured source (resolved path, origin, schema version, last load
 * state), the honest watch state and the last diagnostics. The source line never
 * claims overrides are active when the defaults are in force, and distinguishes
 * "loaded" from absence/failure.
 */
export function describeTuiKeys(
  commands: readonly TuiCommand[],
  status: TuiKeysStatus,
): string[] {
  const lines = [`keys: ${globalKeySummary(commands)}`];
  lines.push(`app keys: ${appKeySummary(commands)}`);
  lines.push(`transcript keys: ${transcriptKeySummary(commands)}`);
  const overrides = hasOverrides(REBINDABLE_TUI_COMMAND_IDS, commands);
  if (status.source === null) {
    lines.push("keys file: none (no keys-file source captured for this TUI session)");
  } else {
    const stateText =
      status.state === "loaded"
        ? overrides
          ? "loaded"
          : "loaded; defaults active (no overrides)"
        : status.state === "missing"
          ? overrides
            ? "absent; previous chords kept"
            : "absent; defaults active"
          : overrides
            ? "invalid; previous chords kept"
            : "invalid; defaults active";
    const versionText = status.version !== null && status.version !== undefined ? `, v${status.version}` : "";
    lines.push(
      boundTuiKeysNotice(
        `keys file: ${status.source.path} (${status.source.origin}${versionText}) — ${stateText}`,
      ),
    );
  }
  lines.push(describeTuiKeysWatch(resolvedTuiKeysWatchState(status.source, status.watch)));
  if (status.diagnostics.length > 0) {
    lines.push(`keys diagnostics: ${boundedDiagnostic(status.diagnostics)}`);
  }
  return lines;
}
