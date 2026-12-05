/**
 * Pure edit-plan helpers for `workspace.ts`.
 *
 * Extracted as a small, behavior-preserving slice (BE-R4). These helpers have
 * no dependency on the `Workspace` class or on `WorkspaceError`'s origin
 * module's mutation machinery; they operate on text only.
 */
export function splitBom(text: string): { bom: string; text: string } {
  return text.startsWith("\uFEFF") ? { bom: "\uFEFF", text: text.slice(1) } : { bom: "", text };
}

export const DIFF_CONTEXT_LINES = 3;

// ---------------------------------------------------------------------------
// unified diff — a faithful port of difflib (SequenceMatcher + unified_diff)
// so the output format is byte-compatible with Python's make_diff.
// ---------------------------------------------------------------------------

interface Match {
  ai: number;
  bj: number;
  size: number;
}

type Opcode = [tag: "replace" | "delete" | "insert" | "equal", i1: number, i2: number, j1: number, j2: number];

/**
 * difflib.SequenceMatcher (Ratcliff-Obershelp) without an isjunk predicate
 * and with Python's autojunk heuristic (popular b-elements purged when b has
 * 200+ items).
 */
class SequenceMatcher {
  private readonly a: string[];
  private readonly b: string[];
  private readonly b2j = new Map<string, number[]>();
  private readonly bjunk = new Set<string>();

  constructor(a: string[], b: string[], autojunk = true) {
    this.a = a;
    this.b = b;
    this.b.forEach((elt, i) => {
      const indices = this.b2j.get(elt);
      if (indices) indices.push(i);
      else this.b2j.set(elt, [i]);
    });
    const n = this.b.length;
    if (autojunk && n >= 200) {
      const nt = Math.floor(n / 100) + 1;
      for (const [elt, idxs] of [...this.b2j.entries()]) {
        if (idxs.length > nt) this.b2j.delete(elt);
      }
    }
  }

  findLongestMatch(alo: number, ahi: number, blo: number, bhi: number): Match {
    let besti = alo;
    let bestj = blo;
    let bestsize = 0;
    let j2len = new Map<number, number>();
    const nothing: number[] = [];
    for (let i = alo; i < ahi; i++) {
      const newj2len = new Map<number, number>();
      for (const j of this.b2j.get(this.a[i]) ?? nothing) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        newj2len.set(j, k);
        if (k > bestsize) {
          besti = i - k + 1;
          bestj = j - k + 1;
          bestsize = k;
        }
      }
      j2len = newj2len;
    }
    while (
      besti > alo &&
      bestj > blo &&
      !this.bjunk.has(this.b[bestj - 1]) &&
      this.a[besti - 1] === this.b[bestj - 1]
    ) {
      besti -= 1;
      bestj -= 1;
      bestsize += 1;
    }
    while (
      besti + bestsize < ahi &&
      bestj + bestsize < bhi &&
      !this.bjunk.has(this.b[bestj + bestsize]) &&
      this.a[besti + bestsize] === this.b[bestj + bestsize]
    ) {
      bestsize += 1;
    }
    return { ai: besti, bj: bestj, size: bestsize };
  }

  getMatchingBlocks(): Match[] {
    const queue: Array<[number, number, number, number]> = [[0, this.a.length, 0, this.b.length]];
    const matchingBlocks: Match[] = [];
    while (queue.length > 0) {
      const [alo, ahi, blo, bhi] = queue.pop() as [number, number, number, number];
      const m = this.findLongestMatch(alo, ahi, blo, bhi);
      if (m.size > 0) {
        matchingBlocks.push(m);
        if (alo < m.ai && blo < m.bj) queue.push([alo, m.ai, blo, m.bj]);
        if (m.ai + m.size < ahi && m.bj + m.size < bhi) {
          queue.push([m.ai + m.size, ahi, m.bj + m.size, bhi]);
        }
      }
    }
    matchingBlocks.sort((x, y) => x.ai - y.ai);
    // sentinel, then collapse adjacent blocks
    matchingBlocks.push({ ai: this.a.length, bj: this.b.length, size: 0 });
    const nonAdjacent: Match[] = [];
    let i = 0;
    let j = 0;
    let k = 0;
    for (const m of matchingBlocks) {
      if (k > 0 && m.ai === i + k && m.bj === j + k) {
        k += m.size;
        continue;
      }
      if (k > 0) nonAdjacent.push({ ai: i, bj: j, size: k });
      i = m.ai;
      j = m.bj;
      k = m.size;
    }
    if (k > 0) nonAdjacent.push({ ai: i, bj: j, size: k });
    return nonAdjacent;
  }

  getOpcodes(): Opcode[] {
    const opcodes: Opcode[] = [];
    let i = 0;
    let j = 0;
    for (const m of this.getMatchingBlocks()) {
      let tag: Opcode[0] | null = null;
      if (i < m.ai && j < m.bj) tag = "replace";
      else if (i < m.ai) tag = "delete";
      else if (j < m.bj) tag = "insert";
      if (tag !== null) opcodes.push([tag, i, m.ai, j, m.bj]);
      opcodes.push(["equal", m.ai, m.ai + m.size, m.bj, m.bj + m.size]);
      i = m.ai + m.size;
      j = m.bj + m.size;
    }
    const la = this.a.length;
    const lb = this.b.length;
    if (i < la || j < lb) {
      const tag: Opcode[0] =
        i < la && j < lb ? "replace" : i < la ? "delete" : "insert";
      opcodes.push([tag, i, la, j, lb]);
    }
    return opcodes;
  }

  getGroupedOpcodes(n: number): Opcode[][] {
    let codes = this.getOpcodes();
    if (codes.length === 0) codes = [["equal", 0, 1, 0, 1]];
    if (codes[0][0] === "equal") {
      const c = codes[0];
      codes[0] = ["equal", Math.max(c[1], c[2] - n), c[2], Math.max(c[3], c[4] - n), c[4]];
    }
    const last = codes[codes.length - 1];
    if (last[0] === "equal") {
      codes[codes.length - 1] = ["equal", last[1], Math.min(last[2], last[1] + n), last[3], Math.min(last[4], last[3] + n)];
    }
    const nn = n + n;
    const groups: Opcode[][] = [];
    let group: Opcode[] = [];
    for (let [tag, i1, i2, j1, j2] of codes) {
      // Finish the current group and start a new one whenever there is a
      // large range with no changes.
      if (tag === "equal" && i2 - i1 > nn) {
        group.push(["equal", i1, Math.min(i2, i1 + n), j1, Math.min(j2, j1 + n)]);
        groups.push(group);
        group = [];
        i1 = Math.max(i1, i2 - n);
        j1 = Math.max(j1, j2 - n);
      }
      group.push([tag, i1, i2, j1, j2]);
    }
    if (group.length > 0 && !(group.length === 1 && group[0][0] === "equal")) {
      groups.push(group);
    }
    return groups;
  }
}

/** difflib._format_range_unified. */
function formatRangeUnified(start: number, stop: number): string {
  let beginning = start + 1; // lines start numbering with one
  const length = stop - start;
  if (length === 1) return `${beginning}`;
  if (length === 0) beginning -= 1; // empty ranges begin just before
  return `${beginning},${length}`;
}

/** str.splitlines(keepends=True) for the line breaks files actually use. */
function splitLinesKeepEnds(text: string): string[] {
  if (text === "") return [];
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n") {
      lines.push(text.slice(start, i + 1));
      start = i + 1;
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") {
        lines.push(text.slice(start, i + 2));
        i += 1;
        start = i + 1;
      } else {
        lines.push(text.slice(start, i + 1));
        start = i + 1;
      }
    }
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

/** difflib.unified_diff as a joined string (headers only when hunks exist). */
function unifiedDiff(aLines: string[], bLines: string[], fromfile: string, tofile: string, n: number): string {
  const out: string[] = [];
  const matcher = new SequenceMatcher(aLines, bLines);
  let started = false;
  for (const group of matcher.getGroupedOpcodes(n)) {
    if (!started) {
      started = true;
      out.push(`--- ${fromfile}\n`, `+++ ${tofile}\n`);
    }
    const first = group[0];
    const last = group[group.length - 1];
    out.push(
      `@@ -${formatRangeUnified(first[1], last[2])} +${formatRangeUnified(first[3], last[4])} @@\n`,
    );
    for (const [tag, i1, i2, j1, j2] of group) {
      if (tag === "equal") {
        for (const line of aLines.slice(i1, i2)) out.push(` ${line}`);
      } else if (tag === "delete") {
        for (const line of aLines.slice(i1, i2)) out.push(`-${line}`);
      } else if (tag === "insert") {
        for (const line of bLines.slice(j1, j2)) out.push(`+${line}`);
      } else {
        for (const line of aLines.slice(i1, i2)) out.push(`-${line}`);
        for (const line of bLines.slice(j1, j2)) out.push(`+${line}`);
      }
    }
  }
  return out.join("");
}

/** A unified diff plus compact metadata, JSON-serializable. */
export interface DiffResult {
  unified: string;
  added_lines: number;
  removed_lines: number;
}

export type LineEnding = "\r\n" | "\n";

/** Line ending used by a file: CRLF when its first break is CRLF. */
export function detectLineEnding(text: string): LineEnding {
  const lf = text.indexOf("\n");
  if (lf === -1) return "\n";
  return lf > 0 && text[lf - 1] === "\r" ? "\r\n" : "\n";
}

/** Collapse CRLF/CR breaks to LF before matching (pi's `normalizeToLF`). */
export function normalizeToLF(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

/** Write an edit back in the file's own line ending style. */
export function restoreLineEndings(text: string, ending: LineEnding): string {
  return ending === "\r\n" ? text.replace(/\n/g, "\r\n") : text;
}

export function makeDiff(relPath: string, oldText: string, newText: string, context = DIFF_CONTEXT_LINES): DiffResult {
  const unified = unifiedDiff(
    splitLinesKeepEnds(oldText),
    splitLinesKeepEnds(newText),
    `a/${relPath}`,
    `b/${relPath}`,
    context,
  );
  let addedLines = 0;
  let removedLines = 0;
  for (const line of unified.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) addedLines += 1;
    if (line.startsWith("-") && !line.startsWith("---")) removedLines += 1;
  }
  return { unified, added_lines: addedLines, removed_lines: removedLines };
}

