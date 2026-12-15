// The geometry the Item page and the Local branch page share: when their two panes stand side by
// side, and how wide the History opens beside an open Diff.

/** The terminal columns from which a page sets its panes side by side. */
export const WIDE_COLUMNS = 150;

/** Whether a page draws its panes side by side: at `WIDE_COLUMNS` or more. */
export const isWide = (columns: number): boolean => columns >= WIDE_COLUMNS;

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
