// The cuts on a cell edge both panes take: the Item page's code and the Diff's code lines scroll
// sideways, and a cell that lands inside a character — a CJK character takes two cells, an emoji two
// code units — is dropped whole rather than drawn as half of itself. Where a wrap broke a line is
// read here too, so the lines the Diff draws and the Note composer's body step through them alike.

import { clusterAt, clusterEnd, clusterWidth, widthOf, type Line } from "tui";

/**
 * `text` with each tab a space, as `wrap` reads it: a wrapped row is measured and drawn with spaces,
 * so a token's tab is looked for and drawn as the space it became. A tab is one character and one
 * cell either way, so an index into the expanded text is an index into the line's own characters.
 */
export const spacesForTabs = (text: string): string => (text.includes("\t") ? text.replaceAll("\t", " ") : text);

/**
 * Where each of `stretches` — a wrapped row's rows, in order — starts in `text`, in characters. The
 * wrap drops the space it breaks at and any spaces it ends a row with, and turns a tab into a space,
 * so each row is found from where the one before it ended; a row the text does not hold (−1) has no
 * place in it, and the caller draws it as it is.
 */
export function stretchStarts(text: string, stretches: readonly string[]): number[] {
  const source = spacesForTabs(text);
  const starts: number[] = [];
  let from = 0;
  for (const stretch of stretches) {
    const at = source.indexOf(stretch, from);
    starts.push(at);
    if (at >= 0) from = at + stretch.length;
  }
  return starts;
}

/** A code line cut for the pane: the cells that fit, where they start in the line, and whether any
 * of it is left over. */
export interface Cut {
  text: string;
  /** Where `text` starts in the line it was cut from, in characters: where its tokens start too. */
  from: number;
  more: boolean;
}

/**
 * `line` from the cell at column `from` on, kept to at most `columns` cells: cut on a character's
 * edge, never inside one, since a CJK character takes two cells and an emoji two code units.
 * `more` says a cell is left over, which the right mark then stands for.
 */
export function cutCells(line: string, from: number, columns: number): Cut {
  let start = -1;
  let skipped = 0;
  let taken = 0;
  let at = 0;
  while (at < line.length) {
    const packed = clusterAt(line, at);
    const width = clusterWidth(packed);
    if (skipped < from) {
      skipped += width;
      at = clusterEnd(packed);
      continue;
    }
    if (start < 0) start = at;
    if (taken + width > columns) break;
    taken += width;
    at = clusterEnd(packed);
  }
  return { text: start < 0 ? "" : line.slice(start, at), from: Math.max(0, start), more: at < line.length };
}

/** `row` without its first `columns` cells: what a preformatted row shows once `←`/`→` have stepped
 * the code under the pane. Each span is cut where the edge falls, and the ones wholly left of it
 * are dropped. */
export function cutLeft(row: Line, columns: number): Line {
  if (columns <= 0) return row;
  const out: Line = [];
  let skipped = 0;
  for (const span of row) {
    const width = widthOf(span.text);
    if (skipped + width <= columns) {
      skipped += width;
      continue;
    }
    out.push({ text: cutCells(span.text, columns - skipped, Number.POSITIVE_INFINITY).text, style: span.style });
    skipped = columns;
  }
  return out;
}

/** The last `columns` cells of `text`, cut on a character's edge, so a wide character is never cut in
 * half and a tail never starts inside one. */
export function tailOf(text: string, columns: number): string {
  const starts: number[] = [];
  const widths: number[] = [];
  for (let at = 0; at < text.length; ) {
    const packed = clusterAt(text, at);
    starts.push(at);
    widths.push(clusterWidth(packed));
    at = clusterEnd(packed);
  }
  let taken = 0;
  let kept = starts.length;
  while (kept > 0 && taken + widths[kept - 1]! <= columns) taken += widths[--kept]!;
  return text.slice(starts[kept] ?? text.length);
}
