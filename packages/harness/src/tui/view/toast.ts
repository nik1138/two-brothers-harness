import { boxContentWidth, renderBox, wrapDisplay } from "../screen.ts";
import { plainTheme, type Theme, type ThemeToken } from "../theme.ts";

export type ToastLevel = "info" | "warn" | "error" | "success";

export interface Toast {
  id: string;
  level: ToastLevel;
  text: string;
  details?: string;
}

export interface ToastOptions {
  width: number;
  theme?: Theme;
}

function toastTone(level: ToastLevel): ThemeToken {
  switch (level) {
    case "error": return "error";
    case "warn": return "warning";
    case "success": return "success";
    default: return "notice";
  }
}

function toastLabel(level: ToastLevel): string {
  return level === "warn" ? "WARN" : level === "error" ? "ERROR" : level.toUpperCase();
}

/** Render one self-contained toast; all text is wrapped, never truncated. */
export function renderToast(toast: Toast, options: ToastOptions): string[] {
  const width = Math.max(0, Math.floor(options.width));
  if (width === 0) return [];
  const theme = options.theme ?? plainTheme;
  const tone = toastTone(toast.level);
  const contentWidth = Math.max(1, boxContentWidth(width));
  const rows: string[] = [];
  for (const row of wrapDisplay(`${toastLabel(toast.level)}  ${toast.text}`, contentWidth)) {
    rows.push(theme.paint(tone, row));
  }
  if (toast.details !== undefined && toast.details !== "") {
    for (const row of wrapDisplay(toast.details, contentWidth)) rows.push(theme.paint("dim", row));
  }
  return renderBox(rows, { width, theme, tone });
}

/** Render toasts in caller order with no blank rows between boxes. */
export function renderToasts(toasts: readonly Toast[], options: ToastOptions): string[] {
  return toasts.flatMap((toast) => renderToast(toast, options));
}

/**
 * Select the newest whole toast blocks that fit within `availableRows`.
 *
 * Blocks are in caller (chronological) order, one rendered block per toast.
 * Oldest blocks are dropped first; the returned blocks keep their original
 * order and are never partially cropped. When even the newest block does not
 * fit, it is returned clipped to `availableRows` as a last resort so the
 * operator still sees the most recent notice.
 */
export function fitToastBlocks(
  blocks: readonly (readonly string[])[],
  availableRows: number,
): string[][] {
  const limit = Math.max(0, Math.floor(availableRows));
  if (limit === 0 || blocks.length === 0) return [];
  let start = 0;
  let total = 0;
  for (const block of blocks) total += block.length;
  while (total > limit && start < blocks.length - 1) {
    total -= blocks[start]!.length;
    start += 1;
  }
  const selected = blocks.slice(start).map((block) => [...block]);
  if (selected.length === 1 && selected[0]!.length > limit) {
    return [selected[0]!.slice(0, limit)];
  }
  return selected;
}

/** Render toasts, dropping whole oldest boxes until they fit `availableRows`. */
export function renderToastsFitted(
  toasts: readonly Toast[],
  options: ToastOptions,
  availableRows: number,
): string[] {
  const blocks = toasts.map((toast) => renderToast(toast, options));
  return fitToastBlocks(blocks, availableRows).flat();
}
