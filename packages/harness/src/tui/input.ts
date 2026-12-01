/**
 * Pure input-event normalization for the TUI driver.
 *
 * `terminal.ts` feeds Node's readline `keypress` records in here. The parser
 * turns them into {@link InputEvent}s and, most importantly, folds a
 * bracketed paste into one `paste` event:
 *
 *   paste-start  h  e  l  l  o  \r  \n  w  o  r  l  d  paste-end
 *   ─► { type: "paste", text: "hello\nworld" }
 *
 * Without this, a multiline paste would arrive as individual `return` keys
 * and submit several tasks. Paste content may be split across any number of
 * chunks; the parser keeps its state between `feed` calls, so a marker or a
 * surrogate pair split over reads still becomes a single event.
 *
 * The parser is deliberately stream-agnostic (no Node types, no I/O) so the
 * paste rules are testable with plain records. Node's readline emits the
 * `paste-start` / `paste-end` key names for `ESC[200~` / `ESC[201~` even
 * when the terminal has not enabled bracketed paste; the driver enables it
 * on entry.
 */

/** One keypress, normalized from Node's readline `keypress` event. */
export interface Key {
  /** `readline` key name (`return`, `backspace`, `pageup`, `escape`, …). */
  name: string;
  ctrl: boolean;
  shift: boolean;
  /** Readline calls the Alt modifier `meta`; omitted when not pressed. */
  alt?: boolean;
  /** The raw escape sequence / character (`\r`, `q`, `\x1b[5~`, …). */
  raw: string;
  /**
   * Terminal-reported auto-repeat flag when the driver exposes one; omitted
   * otherwise (the app then debounces identical destructive key events).
   */
  repeat?: boolean;
}

/** One SGR mouse press/release event (`ESC[<b;x;yM/m`). */
export interface MouseEvent {
  /** SGR button code (64 = wheel up, 65 = wheel down, etc.). */
  button: number;
  /** 1-based column. */
  x: number;
  /** 1-based row. */
  y: number;
  /** `M` = press/wheel, `m` = release. */
  action: "press" | "release";
}

/** One normalized input event. */
export type InputEvent =
  | { type: "key"; key: Key }
  | { type: "paste"; text: string }
  | { type: "mouse"; mouse: MouseEvent };

/** The subset of readline's `keypress` arguments the parser needs. */
export interface KeypressInput {
  raw?: string;
  name?: string;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  meta?: boolean;
  sequence?: string;
  /** Auto-repeat flag some terminals/drivers report (not in Node's types). */
  repeat?: boolean;
}

/** `Key.name` used when the legacy {@link InputParser} key view sees a paste. */
export const PASTE_KEY_NAME = "paste";

export const PASTE_START_KEY = "paste-start";
export const PASTE_END_KEY = "paste-end";

/** SGR mouse reporting: `ESC[<button;x;yM` (press) / `m` (release). */
const SGR_MOUSE_RE = /^\u001b\[<(\d+);(\d+);(\d+)([Mm])$/;
/** Max chars buffered while an SGR mouse sequence may still be incomplete. */
const MAX_SGR_MOUSE_BUFFER = 64;

/**
 * Normalize pasted text: CRLF and lone CR become LF (so a paste is one
 * composer edit), NUL bytes are dropped, and any bracketed-paste markers
 * that survived as content are removed. ANSI is intentionally preserved —
 * width helpers sanitize it at layout time.
 */
export function normalizePastedText(text: string): string {
  return text
    .replace(/\u001b\[20[01]~/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\u0000/g, "");
}

/** Parse one complete SGR mouse sequence, or `null` if malformed. */
export function parseSgrMouse(raw: string): MouseEvent | null {
  const match = SGR_MOUSE_RE.exec(raw);
  if (match === null) return null;
  const button = Number.parseInt(match[1] ?? "", 10);
  const x = Number.parseInt(match[2] ?? "", 10);
  const y = Number.parseInt(match[3] ?? "", 10);
  const action = match[4] === "M" ? "press" : "release";
  if (
    !Number.isFinite(button) ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    button < 0 ||
    x < 0 ||
    y < 0
  ) {
    return null;
  }
  return { button, x, y, action };
}

/** True when `raw` can still become a valid SGR mouse sequence with more bytes. */
function isSgrMousePrefix(raw: string): boolean {
  if (raw.length === 0 || raw.length > MAX_SGR_MOUSE_BUFFER) return false;
  // A complete sequence is not a "prefix needing more".
  if (SGR_MOUSE_RE.test(raw)) return false;
  const full = "\u001b[<";
  // Only buffer once we have seen ESC[< (3 chars) - a lone ESC or ESC[ is
  // ambiguous with real Escape / CSI keys and must not be swallowed.
  if (raw.length < full.length) return false;
  if (!raw.startsWith(full)) return false;
  // After ESC[< allow only digits and semicolons until the final M/m arrives.
  return /^[\d;]*$/.test(raw.slice(full.length));
}

/** Normalize a raw readline key record into the public {@link Key} shape. */
export function normalizeKey(input: KeypressInput): Key {
  const raw =
    typeof input.raw === "string"
      ? input.raw
      : typeof input.sequence === "string"
        ? input.sequence
        : "";
  const name = typeof input.name === "string" ? input.name : raw;
  // Real Windows consoles deliver a lone ESC as `{ name: "escape", meta: true }`
  // (libuv/readline quirk); a bare Escape must stay bare or every Esc binding
  // (close overlay, cancel, quit confirm) silently stops matching on Windows.
  const alt = (input.alt === true || input.meta === true) && name !== "escape";
  return {
    name,
    ctrl: input.ctrl === true,
    shift: input.shift === true,
    ...(alt ? { alt: true } : {}),
    ...(input.repeat === true ? { repeat: true } : {}),
    raw,
  };
}

/**
 * Incremental keypress-to-event state machine. Call {@link feed} once per
 * readline keypress record and dispatch the returned events in order.
 *
 * SGR mouse sequences (`ESC[<b;x;yM/m`) are recognized as `mouse` events even
 * when split across keypress records. While a bracketed paste is open, mouse
 * bytes are dropped (they never reach the paste buffer or composer).
 */
export class InputParser {
  private inPaste = false;
  private chunks: string[] = [];
  private mouseBuffer = "";

  /** True while a bracketed paste has started but not ended. */
  get pasting(): boolean {
    return this.inPaste;
  }

  /** Consume one keypress record; returns zero or more normalized events. */
  feed(input: KeypressInput): InputEvent[] {
    const raw =
      typeof input.raw === "string"
        ? input.raw
        : typeof input.sequence === "string"
          ? input.sequence
          : "";

    if (input.name === PASTE_START_KEY) {
      this.mouseBuffer = "";
      const stale = this.finishPaste();
      this.inPaste = true;
      return stale === null || stale === "" ? [] : [{ type: "paste", text: stale }];
    }
    if (input.name === PASTE_END_KEY) {
      this.mouseBuffer = "";
      const text = this.finishPaste();
      return text === null || text === "" ? [] : [{ type: "paste", text }];
    }
    if (this.inPaste) {
      // Drop SGR mouse bytes that may arrive inside a paste; only paste text
      // is buffered. Stray mouse sequences are never inserted into the paste.
      const cleaned = this.stripMouseSequences(raw);
      if (cleaned !== "") this.chunks.push(cleaned);
      return [];
    }

    const mouse = this.extractMouseEvents(raw);
    if (mouse.events.length > 0) return mouse.events;
    if (mouse.pending) return [];

    return [{ type: "key", key: normalizeKey(input) }];
  }

  /**
   * Emit a pending paste when the input ends without a paste-end marker
   * (stream closed, teardown). Returns `[]` when no paste is open.
   */
  flush(): InputEvent[] {
    this.mouseBuffer = "";
    const text = this.finishPaste();
    return text === null || text === "" ? [] : [{ type: "paste", text }];
  }

  /**
   * Extract complete SGR mouse events from `raw`, buffering an incomplete
   * trailing `ESC[<...` prefix. Returns `pending: true` when more bytes are
   * needed to complete (or reject) a buffered mouse prefix.
   */
  private extractMouseEvents(raw: string): { events: InputEvent[]; pending: boolean } {
    const candidate = this.mouseBuffer + raw;
    if (candidate === "") return { events: [], pending: false };

    const events: InputEvent[] = [];
    let i = 0;
    let pending = false;
    while (i < candidate.length) {
      const esc = candidate.indexOf("\u001b[<", i);
      if (esc === -1) {
        // No mouse start; keep a short tail that could still become `ESC[<...`.
        const tail = this.trailingMousePrefix(candidate, i);
        if (tail.length > 0) {
          this.mouseBuffer = tail;
          pending = true;
        } else {
          this.mouseBuffer = "";
        }
        // No mouse events found in this chunk; let the caller treat it as a key.
        return events.length > 0 ? { events, pending: false } : { events: [], pending };
      }

      // Bytes before a mouse sequence in a fresh chunk: drop the prefix (it is
      // mixed with a mouse sequence in the same keypress - rare) and scan for
      // the mouse sequence so mouse bytes never reach the composer.
      if (esc > i && this.mouseBuffer === "" && events.length === 0) {
        i = esc;
        // fall through to parse the mouse sequence at i
      }

      const rest = candidate.slice(esc);
      const end = this.sgrMouseEnd(rest);
      if (end === -1) {
        // Incomplete or overlong/invalid prefix: buffer if it may complete.
        if (rest.length <= MAX_SGR_MOUSE_BUFFER && isSgrMousePrefix(rest)) {
          this.mouseBuffer = rest;
          return { events, pending: true };
        }
        // Invalid/oversized: drop the buffered mouse prefix and stop.
        this.mouseBuffer = "";
        return { events, pending: false };
      }

      const seq = rest.slice(0, end + 1);
      const parsed = parseSgrMouse(seq);
      this.mouseBuffer = "";
      if (parsed !== null) {
        events.push({ type: "mouse", mouse: parsed });
      }
      // Malformed complete sequence: drop it (never reaches composer).
      i = esc + end + 1;
      // Continue scanning for more mouse sequences in the same chunk.
      if (i < candidate.length) {
        const tail = candidate.slice(i);
        // If remaining is just more mouse or a prefix, keep looping/buffering.
        if (tail.startsWith("\u001b[<")) {
          // loop continues
        } else if (this.trailingMousePrefix(tail, 0).length > 0) {
          this.mouseBuffer = this.trailingMousePrefix(tail, 0);
          pending = true;
          break;
        } else {
          // Non-mouse trailing bytes after a mouse sequence: ignore them when
          // they were part of a mouse-only chunk; a mixed keypress was already
          // handled above.
          break;
        }
      }
    }
    if (!pending) this.mouseBuffer = "";
    return { events, pending };
  }

  /** Index of the final `M`/`m` in a candidate starting at `ESC[<`, or -1. */
  private sgrMouseEnd(candidate: string): number {
    // Scan until M/m or an invalid char or length cap.
    const bodyStart = 3; // ESC [ <
    for (let i = bodyStart; i < candidate.length && i < MAX_SGR_MOUSE_BUFFER; i++) {
      const ch = candidate[i] ?? "";
      if (ch === "M" || ch === "m") return i;
      if (!/[\d;]/.test(ch)) return -1;
    }
    return -1;
  }

  /** A trailing prefix of `text[from..]` that could still become `ESC[<...`. */
  private trailingMousePrefix(text: string, from: number): string {
    const tail = text.slice(from);
    // Only buffer ESC[< or longer; lone ESC / ESC[ are ambiguous with real keys.
    if (tail.endsWith("\u001b[<")) return "\u001b[<";
    return "";
  }

  /** Remove SGR mouse sequences from paste content. */
  private stripMouseSequences(raw: string): string {
    if (!raw.includes("\u001b[<")) return raw;
    // Drop complete SGR mouse sequences; keep everything else.
    return raw.replace(/\u001b\[<\d+;\d+;\d+[Mm]/g, "");
  }

  private finishPaste(): string | null {
    if (!this.inPaste) return null;
    const text = normalizePastedText(this.chunks.join(""));
    this.inPaste = false;
    this.chunks = [];
    return text;
  }
}

/** Create an {@link InputParser}. */
export function createInputParser(): InputParser {
  return new InputParser();
}