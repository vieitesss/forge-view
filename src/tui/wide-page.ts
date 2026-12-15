// The geometry the Item page and the Local branch page share: when their two panes stand side by
// side, and how wide the History opens beside an open Diff.

import type { Frame, Rect } from "tui";

/** The terminal columns from which a page sets its panes side by side. */
export const WIDE_COLUMNS = 150;

/** Whether a page draws its panes side by side: at `WIDE_COLUMNS` or more. */
export const isWide = (columns: number): boolean => columns >= WIDE_COLUMNS;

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
