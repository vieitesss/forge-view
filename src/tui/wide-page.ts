// The geometry the Item page and the Local branch page share: when their two panes stand side by
// side, and how wide the History opens beside an open Diff.

import type { Frame, Rect } from "tui";

/** The terminal columns from which a page sets its panes side by side. */
export const WIDE_COLUMNS = 150;

/** Whether a page draws its panes side by side: at `WIDE_COLUMNS` or more. */
export const isWide = (columns: number): boolean => columns >= WIDE_COLUMNS;

/** The panes Tab walks, in the order it visits them forward. */
export type WidePane = "files" | "diff" | "history";

/** The pane Tab (or Shift+Tab, `backwards`) reaches from `from` among the `drawn` panes, wrapping at
 * the ends and skipping the panes not drawn. */
export const nextPane = (drawn: readonly WidePane[], from: WidePane, backwards: boolean): WidePane => {
  const step = backwards ? -1 : 1;
  const at = drawn.indexOf(from);
  if (at === -1) return (backwards ? drawn.at(-1) : drawn[0]) ?? from;
  for (let i = 1; i <= drawn.length; i += 1) {
    const index = (at + step * i + drawn.length) % drawn.length;
    if (index === at && drawn.length === 1) return from;
    const pane = drawn[index];
    if (pane !== undefined && pane !== from) return pane;
  }
  return from;
};

/** The page's own rect: the body's rows, one column of margin in from each side of the frame, or
 * the frame's own rows when no body is named. The draw takes its columns and where they start from
 * here, and the keys measure the split in this same rect, so the divider a press takes hold of is
 * the column the frame draws. */
export const pageRect = (frame: Frame, body: Rect = frame.rect): Rect => ({
  x: frame.rect.x + 1,
  y: body.y,
  columns: Math.max(0, frame.rect.columns - 2),
  rows: body.rows,
});

/** The columns the History opens beside the open Diff: about the columns the Diff's file tree takes,
 * found as the width where the tree's own rule gives the Diff left beside it the same width. */
export const historyBesideColumns = (columns: number, tree: (diffColumns: number) => number): number => {
  let best = 0;
  let closest = Infinity;
  for (let width = 0; width < columns; width += 1) {
    const gap = Math.abs(tree(columns - 1 - width) - width);
    if (gap >= closest) continue;
    closest = gap;
    best = width;
    if (gap === 0) break;
  }
  return best;
};

/** Where a left-column pane stands on the page: not offered by this kind of Item, folded to its
 * title line while hidden, or shown as its own pane. */
export type LeftPaneState = "absent" | "folded" | "shown";

/** What the page gives the left column: the width its panes take while it is not the rail,
 * whether History and Files exist and show, and the pane that has the keys. */
export interface LeftColumnSpec {
  width: number;
  history: LeftPaneState;
  files: LeftPaneState;
  /** The pane with the keys; on a page too short for both left panes to open, Files opens over
   * History only while it has the keys, and History opens when it or the right (`diff`) pane has
   * them. */
  focus: WidePane;
}

/** Where the left column puts its two panes, its rail, and the right pane beside them. */
export interface LeftColumn {
  /** History's slot: its pane when shown, or its one row when folded; null when absent or while the
   * column is the rail. */
  history: Rect | null;
  /** Files' slot likewise. */
  files: Rect | null;
  /** The one-column rail when every pane that exists is hidden: null while the column shows a pane
   * or a fold. */
  rail: Rect | null;
  /** The right pane past the left column's blank column. */
  right: Rect;
  /** The blank column between the column and the right pane, where the divider stands; null at the
   * rail and when there is no column. */
  edge: number | null;
}

/**
 * Lays out the left column's panes inside `area`: History on top and Files below, an even split of
 * the height when both show. A hidden pane folds to its one title row in its own place and the
 * other takes the rest; when every pane that exists is hidden the column becomes the one-cell rail
 * plus one blank column, with no edge to drag. On fewer than six rows both shown panes cannot each
 * hold a border, a line and a border, so only the one with the keys opens (History when the right
 * pane has them) and the other folds to its title row in its own place, with no rail unless the
 * owner hid both. The left width is kept inside `area` leaving the blank column beside it, and
 * every rect stays inside `area` even at narrow or short sizes.
 */
export const leftColumn = (area: Rect, spec: LeftColumnSpec): LeftColumn => {
  const columns = Math.max(0, area.columns);
  const rows = Math.max(0, area.rows);
  let { history, files } = spec;
  if (history === "shown" && files === "shown" && rows < 6) {
    if (spec.focus === "files") history = "folded";
    else files = "folded";
  }
  if (history === "absent" && files === "absent") {
    return { history: null, files: null, rail: null, right: { x: area.x, y: area.y, columns, rows }, edge: null };
  }
  const shown = history === "shown" || files === "shown";
  if (!shown) {
    const rail: Rect = { x: area.x, y: area.y, columns: Math.min(1, columns), rows };
    return {
      history: null,
      files: null,
      rail,
      right: { x: area.x + 2, y: area.y, columns: Math.max(0, columns - 2), rows },
      edge: null,
    };
  }
  const width = Math.max(0, Math.min(Math.floor(spec.width), Math.max(0, columns - 1)));
  const slot = (y: number, height: number): Rect => ({ x: area.x, y, columns: width, rows: height });
  const right: Rect = { x: area.x + width + 1, y: area.y, columns: Math.max(0, columns - width - 1), rows };
  let historyRect: Rect | null = null;
  let filesRect: Rect | null = null;
  if (history === "shown" && files === "shown") {
    const half = Math.floor(rows / 2);
    historyRect = slot(area.y, half);
    filesRect = slot(area.y + half, rows - half);
  } else if (history === "folded" && files === "shown") {
    const line = Math.min(1, rows);
    historyRect = slot(area.y, line);
    filesRect = slot(area.y + line, rows - line);
  } else if (history === "shown" && files === "folded") {
    const line = Math.min(1, rows);
    historyRect = slot(area.y, rows - line);
    filesRect = slot(area.y + rows - line, line);
  } else if (history === "shown") {
    historyRect = slot(area.y, rows);
  } else if (files === "shown") {
    filesRect = slot(area.y, rows);
  }
  return { history: historyRect, files: filesRect, rail: null, right, edge: area.x + width };
};
