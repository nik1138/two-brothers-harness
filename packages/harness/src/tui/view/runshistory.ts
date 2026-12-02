/**
 * Pure render for the TUI run-history overlay (`/runs`).
 */
import {
  formatRunHistoryScanNote,
  projectRunHistoryRows,
  projectRunHistoryDetail,
  runHistoryDetailHeader,
  runHistoryEmptyCopy,
  type RunHistoryState,
} from "../runshistory.ts";
import { viewPad, viewTruncate, windowStart } from "./palette.ts";
import { renderBox, boxContentWidth } from "../screen.ts";
import { plainTheme, type Theme } from "../theme.ts";

export interface RunHistoryViewOptions {
  width: number;
  height: number;
  theme?: Theme;
  nowSec?: number;
}

const LIST_HEADER = "Session runs (newest first)";
const FOOTER_LIST = "Enter open · r refresh · Esc close";
const FOOTER_DETAIL = "Esc back · r refresh";

function pickNowSec(nowSec: number | undefined): number {
  if (typeof nowSec === "number" && Number.isFinite(nowSec)) return Math.floor(nowSec);
  return Math.floor(Date.now() / 1000);
}

export function renderRunsList(state: RunHistoryState, options: RunHistoryViewOptions): string[] {
  const width = Math.max(10, Math.floor(options.width));
  const height = Math.max(3, Math.floor(options.height));
  const theme = options.theme ?? plainTheme;
  const nowSec = pickNowSec(options.nowSec);
  const rows = projectRunHistoryRows(state.runs, nowSec);

  const lines: string[] = [];
  lines.push(viewTruncate(LIST_HEADER, width));
  const scanNote = formatRunHistoryScanNote(state.scan);
  if (scanNote) lines.push(viewTruncate(scanNote, width));
  if (state.emptyKind) {
    const copy = runHistoryEmptyCopy(state.emptyKind, state.emptyDetail);
    lines.push("");
    lines.push(viewTruncate(copy.title, width));
    for (const part of copy.body.split("\n")) lines.push(viewTruncate(part, width));
    while (lines.length < height - 1) lines.push(viewPad("", width));
    lines.push(viewTruncate(FOOTER_LIST, width));
    return lines.slice(0, height);
  }
  if (rows.length === 0) {
    const copy = runHistoryEmptyCopy("no-runs");
    lines.push("");
    lines.push(viewTruncate(copy.title, width));
    lines.push(viewTruncate(copy.body, width));
    while (lines.length < height - 1) lines.push(viewPad("", width));
    lines.push(viewTruncate(FOOTER_LIST, width));
    return lines.slice(0, height);
  }

  lines.push(viewTruncate("run id        status     age    dur     tools/appr tokens", width));
  const listRows = Math.max(1, height - lines.length - 1);
  const start = windowStart(rows.length, state.selected, listRows);
  for (let i = 0; i < listRows; i += 1) {
    const idx = start + i;
    const row = rows[idx];
    if (!row) {
      lines.push(viewPad("", width));
      continue;
    }
    const mark = idx === state.selected ? "›" : " ";
    const tokens = row.tokens ? ` ${row.tokens}` : "";
    const text = `${mark} ${row.shortId.padEnd(12)} ${row.status.padEnd(9)} ${row.age.padEnd(6)} ${row.duration.padEnd(7)} ${row.toolsApprovals.padEnd(10)}${tokens}`;
    lines.push(viewTruncate(text, width));
  }
  lines.push(viewTruncate(FOOTER_LIST, width));
  return lines.slice(0, height);
}

export function renderRunsDetail(state: RunHistoryState, options: RunHistoryViewOptions): string[] {
  const width = Math.max(10, Math.floor(options.width));
  const height = Math.max(3, Math.floor(options.height));
  const detail = state.detail;
  if (!detail) {
    return renderRunsList(state, options);
  }
  const proj = projectRunHistoryDetail(detail);
  const lines: string[] = [];
  for (const h of runHistoryDetailHeader(detail)) lines.push(viewTruncate(h, width));
  const scanNote = formatRunHistoryScanNote({ limited: state.scan.limited || proj.limited, skipped_files: state.scan.skipped_files + proj.skippedFiles });
  if (scanNote) lines.push(viewTruncate(scanNote, width));
  if (proj.truncated || detail.truncated) lines.push(viewTruncate("Timeline truncated (showing bounded events).", width));
  lines.push(viewTruncate("time     type            evidence", width));
  const headerLines = lines.length;
  const listRows = Math.max(1, height - headerLines - 1);
  if (proj.events.length === 0) {
    lines.push(viewTruncate("(no events)", width));
    while (lines.length < headerLines + listRows) lines.push(viewPad("", width));
  } else {
    for (let i = 0; i < listRows; i += 1) {
      const ev = proj.events[i];
      if (!ev) {
        lines.push(viewPad("", width));
        continue;
      }
      const text = `${ev.time} ${ev.type.padEnd(15)} ${ev.evidence}`;
      lines.push(viewTruncate(text, width));
    }
  }
  lines.push(viewTruncate(FOOTER_DETAIL, width));
  return lines.slice(0, height);
}

export function renderRunsOverlay(state: RunHistoryState, options: RunHistoryViewOptions): string[] {
  const width = Math.max(4, Math.floor(options.width));
  const height = Math.max(4, Math.floor(options.height));
  const theme = options.theme ?? plainTheme;
  const innerW = Math.max(10, width - 4);
  const innerH = Math.max(3, height - 2);
  const content = state.view === "detail"
    ? renderRunsDetail(state, { ...options, width: innerW, height: innerH, theme })
    : renderRunsList(state, { ...options, width: innerW, height: innerH, theme });
  while (content.length < innerH) content.push("");
  const title = state.view === "detail" ? "RUN DETAIL" : "RUNS";
  return renderBox(content.slice(0, innerH), { width, title, theme });
}
