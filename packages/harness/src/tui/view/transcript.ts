import { isStreamingBlock, type TuiModel } from "../model.ts";
import { clipStyled, fitStyled, styledWidth } from "../screen.ts";
import {
  TOP_SLICE_MARKER,
  TRANSCRIPT_LABEL_WIDTH,
  markTopSliceRow,
  renderBlock,
  renderThinkingBlock,
  type TranscriptOptions,
} from "../transcript.ts";
import { plainTheme, type Theme } from "../theme.ts";
import {
  REPLAYED_REASONING_BLOCK_ID,
  renderReplayedReasoning,
  type ReplayedReasoningBlock,
} from "./reasoning.ts";

/** Stable pseudo block id of the live reasoning rows (never a document block). */
export const LIVE_THINKING_BLOCK_ID = "live-thinking";

/** A stable viewport position. `followLatest` pins the view to the newest row. */
export interface TranscriptScroll {
  followLatest: boolean;
  anchorId?: string;
  /** Wrapped row offset within the anchor block. */
  offset?: number;
}

export interface TranscriptViewOptions extends TranscriptOptions {
  height: number;
  scroll?: TranscriptScroll;
  /**
   * Read-only replayed reasoning records (session runtime sidecar), rendered as
   * a dim `THINKING (replayed)` section above the transcript blocks in sidecar
   * order. Omitted or empty renders the exact pre-replay frame.
   */
  replayedReasoning?: readonly ReplayedReasoningBlock[];
  /** Records the bounded loader left out (one honest leading marker row). */
  hiddenReplayedReasoning?: number;
}

export interface TranscriptView {
  lines: string[];
  scroll: TranscriptScroll;
  startRow: number;
  totalRows: number;
  atLatest: boolean;
  visibleBlockIds: string[];
}

interface PositionedRow {
  blockId: string;
  text: string;
  /** True for the blank row that separates a block from the one above it. */
  separator?: boolean;
}

/**
 * Position block rows in document order, splicing the live reasoning rows in
 * just above the active streaming response block (or at the very end when the
 * response has not started yet). Thinking is live-only, so it never changes
 * the block document: it is an extra row group anchored by
 * {@link LIVE_THINKING_BLOCK_ID}, separated by the usual blank row.
 *
 * Replayed reasoning (the session sidecar's persisted records) is a read-only
 * prefix section anchored by {@link REPLAYED_REASONING_BLOCK_ID}: those rows
 * come from the view option, never from the model, so an omitted/empty option
 * produces the exact pre-replay rows.
 */
function computePositionedRows(
  blocks: TuiModel["blocks"],
  thinking: TuiModel["liveThinking"],
  options: TranscriptViewOptions,
): PositionedRow[] {
  const rows: PositionedRow[] = [];
  const replayed = options.replayedReasoning ?? [];
  if (replayed.length > 0) {
    const rendered = renderReplayedReasoning(replayed, {
      width: options.width,
      ...(options.theme !== undefined ? { theme: options.theme } : {}),
      ...(options.hiddenReplayedReasoning !== undefined
        ? { hiddenRecords: options.hiddenReplayedReasoning }
        : {}),
    });
    for (const text of rendered) {
      // Blank rows between replayed records are separators, not content: the
      // top-slice marker must never treat one as a hidden continuation row.
      rows.push({
        blockId: REPLAYED_REASONING_BLOCK_ID,
        text,
        ...(text === "" ? { separator: true } : {}),
      });
    }
  }
  const last = blocks[blocks.length - 1];
  const streamingLastIndex =
    last !== undefined && thinking !== undefined && isStreamingBlock(last) ? blocks.length - 1 : -1;
  let thinkingInserted = false;
  const insertThinking = (): void => {
    thinkingInserted = true;
    if (thinking === undefined) return;
    const rendered = renderThinkingBlock(thinking, {
      width: options.width,
      ...(options.theme !== undefined ? { theme: options.theme } : {}),
    });
    if (rendered.length === 0) return;
    if (rows.length > 0) rows.push({ blockId: LIVE_THINKING_BLOCK_ID, text: "", separator: true });
    for (const text of rendered) rows.push({ blockId: LIVE_THINKING_BLOCK_ID, text });
  };
  blocks.forEach((block, index) => {
    if (index === streamingLastIndex) insertThinking();
    const rendered = renderBlock(block, options);
    if (rendered.length === 0) return;
    if (rows.length > 0) rows.push({ blockId: block.id, text: "", separator: true });
    for (const text of rendered) rows.push({ blockId: block.id, text });
  });
  if (!thinkingInserted) insertThinking();
  return rows;
}

/**
 * One memoized render of the positioned rows. `width` is the floored display
 * width (every row renderer floors `options.width` themselves, so halves of a
 * cell cannot change the rows), and every other field is an input the rows
 * actually read.
 */
interface PositionedRowsCacheEntry {
  width: number;
  theme: Theme | undefined;
  expandedTools: boolean;
  maxToolRows: number | undefined;
  maxSummaryRows: number | undefined;
  activeBlockId: string | undefined;
  replayedReasoning: readonly ReplayedReasoningBlock[] | undefined;
  hiddenReplayedReasoning: number | undefined;
  liveThinking: TuiModel["liveThinking"];
  rows: readonly PositionedRow[];
}

/** Per-`blocks` entry budget: a resize or a theme flip adds at most one. */
const POSITIONED_ROWS_CACHE_ENTRIES = 8;

/**
 * Positioned-rows memo, keyed by the model's `blocks` array.
 *
 * The model is immutable-by-replacement (`appendBlock`,
 * `appendEnvelopeDelta` and `commitEnvelope` return a model with a new `blocks`
 * array), so the array reference is a sound identity for its content. Every
 * other input the rows read is compared explicitly in
 * {@link positionedRowsMatches}: the live reasoning buffer (same `blocks`, a new
 * `liveThinking` on each reasoning delta), the per-row tool-expansion clones
 * (`withToolExpansion` derives a new `blocks` array), and the view options that
 * change row text or count — width, theme, `expandedTools`, the two row bounds,
 * the active find block, the replayed-reasoning section and its hidden bound.
 * Height and scroll are deliberately absent: they only window the rows.
 *
 * Rows are read-only after creation (the view slices, maps and searches them),
 * and the map is weak, so a replaced document is collected with its entries.
 * Replay-record arrays are expected to be replaced, not mutated in place, which
 * is how the session loader hands them over.
 */
const positionedRowsCache = new WeakMap<
  TuiModel["blocks"],
  PositionedRowsCacheEntry[]
>();

function positionedRowsMatches(
  entry: PositionedRowsCacheEntry,
  thinking: TuiModel["liveThinking"],
  options: TranscriptViewOptions,
  width: number,
): boolean {
  return (
    entry.width === width &&
    entry.theme === options.theme &&
    entry.expandedTools === (options.expandedTools === true) &&
    entry.maxToolRows === options.maxToolRows &&
    entry.maxSummaryRows === options.maxSummaryRows &&
    entry.activeBlockId === options.activeBlockId &&
    entry.replayedReasoning === options.replayedReasoning &&
    entry.hiddenReplayedReasoning === options.hiddenReplayedReasoning &&
    entry.liveThinking === thinking
  );
}

/** Positioned rows for this model/options, reusing the last matching render. */
function positionedRows(
  model: TuiModel,
  options: TranscriptViewOptions,
): readonly PositionedRow[] {
  // Read the model's two row inputs once per pass: the blocks array is also the
  // cache key, and the live-reasoning identity is part of the key.
  const blocks = model.blocks;
  const thinking = model.liveThinking;
  const width = Math.max(0, Math.floor(options.width));
  const entries = positionedRowsCache.get(blocks);
  if (entries !== undefined) {
    for (const entry of entries) {
      if (positionedRowsMatches(entry, thinking, options, width)) return entry.rows;
    }
  }
  const rows = computePositionedRows(blocks, thinking, options);
  const entry: PositionedRowsCacheEntry = {
    width,
    theme: options.theme,
    expandedTools: options.expandedTools === true,
    maxToolRows: options.maxToolRows,
    maxSummaryRows: options.maxSummaryRows,
    activeBlockId: options.activeBlockId,
    replayedReasoning: options.replayedReasoning,
    hiddenReplayedReasoning: options.hiddenReplayedReasoning,
    liveThinking: thinking,
    rows,
  };
  if (entries === undefined) {
    positionedRowsCache.set(blocks, [entry]);
  } else {
    entries.push(entry);
    if (entries.length > POSITIONED_ROWS_CACHE_ENTRIES) entries.shift();
  }
  return rows;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(Math.floor(value), min), max);
}

function startFor(rows: readonly PositionedRow[], height: number, scroll: TranscriptScroll): number {
  const latest = Math.max(0, rows.length - height);
  if (scroll.followLatest || scroll.anchorId === undefined) return latest;
  const anchor = rows.findIndex((row) => row.blockId === scroll.anchorId);
  if (anchor === -1) return latest;
  return clamp(anchor + (scroll.offset ?? 0), 0, latest);
}

function scrollFor(rows: readonly PositionedRow[], start: number, height: number): TranscriptScroll {
  if (rows.length === 0 || start >= Math.max(0, rows.length - height)) return { followLatest: true };
  const row = rows[start];
  if (row === undefined) return { followLatest: true };
  const anchor = rows.findIndex((candidate) => candidate.blockId === row.blockId);
  return { followLatest: false, anchorId: row.blockId, offset: Math.max(0, start - anchor) };
}

export function latestTranscriptScroll(): TranscriptScroll {
  return { followLatest: true };
}

/**
 * Anchor the viewport on one block: its first rendered row becomes the top row
 * when there is content after it, and the model clamps to the newest rows when
 * the block is near the end. Used by find navigation to bring the active
 * match's block on screen without leaving the block-anchored scroll model.
 */
export function scrollToBlock(blockId: string): TranscriptScroll {
  return { followLatest: false, anchorId: blockId, offset: 0 };
}

export function homeTranscriptScroll(
  model: TuiModel,
  replayedReasoning?: readonly ReplayedReasoningBlock[],
): TranscriptScroll {
  // A replayed-reasoning section is the document's first content when present.
  if (replayedReasoning !== undefined && replayedReasoning.length > 0) {
    return { followLatest: false, anchorId: REPLAYED_REASONING_BLOCK_ID, offset: 0 };
  }
  const first = model.blocks[0];
  return first === undefined
    ? { followLatest: true }
    : { followLatest: false, anchorId: first.id, offset: 0 };
}

/**
 * True when the viewport's top row continues a block whose label row is above
 * the window: the row shares its block with the row before it and neither is
 * the blank separator. A window that starts on a separator still shows the next
 * block's label row, so it does not count as a cut.
 */
function startsMidBlock(rows: readonly PositionedRow[], start: number): boolean {
  if (start <= 0 || start >= rows.length) return false;
  const row = rows[start];
  const previous = rows[start - 1];
  if (row === undefined || previous === undefined) return false;
  if (row.separator === true || previous.separator === true) return false;
  return row.blockId === previous.blockId;
}

/** The plain 8-cell gutter every inline continuation row opens with. */
const CONTINUATION_GUTTER = " ".repeat(TRANSCRIPT_LABEL_WIDTH);

/**
 * Cells the parked indicator may use: the gutter minus the one separator cell
 * that keeps the marker from running into the row body (`⋯5 more` + space).
 */
const MORE_BELOW_LABEL_CELLS = TRANSCRIPT_LABEL_WIDTH - 1;

/**
 * Gutter text of the parked indicator: `⋯ n more`, where `n` counts the visual
 * rows below the marked row. The label is only seven cells wide, so the wording
 * tightens when the count needs the room: three digits keep the exact count
 * without the word, and five-digit counts still fit. Every variant stays inside
 * that budget, so the marker always swaps the same gutter cells and the one
 * separator cell after it keeps the row body readable.
 */
function moreBelowText(more: number): string {
  const variants = [
    `${TOP_SLICE_MARKER} ${more} more`,
    `${TOP_SLICE_MARKER}${more} more`,
    `${TOP_SLICE_MARKER}${more}more`,
    `${TOP_SLICE_MARKER} ${more}`,
  ];
  for (const variant of variants) {
    if (styledWidth(variant) <= MORE_BELOW_LABEL_CELLS) return variant;
  }
  return clipStyled(variants[variants.length - 1] ?? "", MORE_BELOW_LABEL_CELLS);
}

/**
 * Replace the label gutter of an already-rendered row with the dim parked
 * indicator. Like {@link markTopSliceRow} it is a cell-for-cell gutter swap: the
 * label is padded to the eight gutter cells (its last cell stays blank) and the
 * row body is kept, so a row never grows, shrinks or absorbs content. Under
 * `plainTheme`/`NO_COLOR` the only visible bytes are the marker characters.
 */
function markMoreBelowRow(row: string, width: number, more: number, theme: Theme): string {
  const columns = Math.max(0, Math.floor(width));
  const marker = theme.paint(
    "dim",
    moreBelowText(more).padEnd(TRANSCRIPT_LABEL_WIDTH, " "),
  );
  const body = row.startsWith(CONTINUATION_GUTTER)
    ? row.slice(CONTINUATION_GUTTER.length)
    : row;
  return marker + clipStyled(body, columns - TRANSCRIPT_LABEL_WIDTH);
}

/** One rendered frame plus the positioned rows it was windowed from. */
interface RenderedTranscript {
  view: TranscriptView;
  rows: readonly PositionedRow[];
}

/**
 * Render a fixed-height window anchored by block identity across resize, and
 * hand back the rows so scroll math reuses them instead of re-rendering.
 */
function renderTranscript(
  model: TuiModel,
  options: TranscriptViewOptions,
): RenderedTranscript {
  const width = Math.max(0, Math.floor(options.width));
  const height = Math.max(0, Math.floor(options.height));
  const rows = width === 0 ? [] : positionedRows(model, options);
  const requested = options.scroll ?? latestTranscriptScroll();
  const start = height === 0 ? 0 : startFor(rows, height, requested);
  const visible = rows.slice(start, start + height);
  const lines = visible.map((row) => fitStyled(row.text, width));
  // A window that starts inside a block marks the hidden label row in the
  // gutter, so the top row is not mistaken for the start of the block. Compact
  // rows have no gutter, so the marker only exists in the inline layout.
  // Replayed reasoning rows do not use the transcript gutter (their header is
  // a full-width dim row), so a window starting inside that section is left
  // alone instead of replacing its content prefix.
  const topRow = rows[start];
  if (
    lines.length > 0 &&
    width > TRANSCRIPT_LABEL_WIDTH + 8 &&
    topRow !== undefined &&
    topRow.blockId !== REPLAYED_REASONING_BLOCK_ID &&
    startsMidBlock(rows, start)
  ) {
    lines[0] = markTopSliceRow(lines[0] ?? "", width, options.theme ?? plainTheme);
  }
  // Parked indicator: when content continues below the window, the bottom-most
  // gutter row says how many rows are hidden (`⋯ n more`). The window is
  // followed (`scroll.followLatest`) exactly when nothing is below it, so a
  // followed frame is byte-identical to the pre-indicator output. A bottom row
  // that is a block label row is left alone — swapping its label away would
  // erase the role identity the transcript exists to carry — and the indicator
  // moves up to the nearest continuation/blank gutter row instead. Replayed
  // reasoning rows do not use the transcript gutter, so they are skipped just
  // like the top-slice marker skips them.
  const hiddenBelow = rows.length - (start + visible.length);
  if (lines.length > 0 && width > TRANSCRIPT_LABEL_WIDTH + 8 && hiddenBelow > 0) {
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const row = visible[index];
      const line = lines[index];
      if (row === undefined || line === undefined) continue;
      if (row.blockId === REPLAYED_REASONING_BLOCK_ID) continue;
      if (!line.startsWith(CONTINUATION_GUTTER)) continue;
      lines[index] = markMoreBelowRow(
        line,
        width,
        rows.length - (start + index + 1),
        options.theme ?? plainTheme,
      );
      break;
    }
  }
  while (lines.length < height) lines.push(" ".repeat(width));
  const scroll = scrollFor(rows, start, height);
  return {
    view: {
      lines,
      scroll,
      startRow: start,
      totalRows: rows.length,
      atLatest: scroll.followLatest,
      visibleBlockIds: [...new Set(visible.map((row) => row.blockId))],
    },
    rows,
  };
}

/** Render a fixed-height window anchored by block identity across resize. */
export function transcriptView(model: TuiModel, options: TranscriptViewOptions): TranscriptView {
  return renderTranscript(model, options).view;
}

/**
 * Move by visual rows and return a stable anchor for the next render. One
 * render pass: the positioned rows are taken from the same frame that produced
 * `startRow`/`totalRows` (and are memoized for the next frame too).
 */
export function scrollTranscript(
  model: TuiModel,
  scroll: TranscriptScroll,
  delta: number,
  options: TranscriptViewOptions,
): TranscriptScroll {
  const height = Math.max(0, Math.floor(options.height));
  const { view, rows } = renderTranscript(model, { ...options, scroll });
  const target = clamp(
    view.startRow + (Number.isFinite(delta) ? delta : 0),
    0,
    Math.max(0, view.totalRows - height),
  );
  return scrollFor(rows, target, height);
}

export function scrollByPages(
  model: TuiModel,
  scroll: TranscriptScroll,
  pages: number,
  options: TranscriptViewOptions,
  pageSize?: number,
): TranscriptScroll {
  const size =
    typeof pageSize === "number" && Number.isFinite(pageSize) && pageSize > 0
      ? Math.floor(pageSize)
      : Math.max(1, Math.floor(options.height));
  const delta = (Number.isFinite(pages) ? pages : 0) * size;
  return scrollTranscript(model, scroll, delta, options);
}

export function renderTranscriptWindow(model: TuiModel, options: TranscriptViewOptions): string[] {
  return transcriptView(model, options).lines;
}
