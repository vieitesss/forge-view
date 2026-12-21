// The cuts on a cell edge both panes take: the Item page's code and the Diff's code lines scroll
// sideways, and a cell that lands inside a character — a CJK character takes two cells, an emoji two
// code units — is dropped whole rather than drawn as half of itself. Where a wrap broke a line is
// read here too, so the lines the Diff draws and the Note composer's body step through them alike.

import { clusterAt, clusterEnd, clusterWidth, type Line } from "tui";

/** How many cells a tab takes in the Diff's code: the mark and the three spaces after it. */
export const TAB_WIDTH = 4;

/** What a tab's first cell shows. */
export const TAB_MARK = "→";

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

interface Unit {
  at: number;
  end: number;
  width: number;
  space: boolean;
  tab: boolean;
}

const isTab = (text: string, at: number): boolean => text[at] === "\t";

function unitAt(text: string, at: number): Unit {
  if (isTab(text, at)) return { at, end: at + 1, width: TAB_WIDTH, space: false, tab: true };
  if (text[at] === " ") return { at, end: at + 1, width: 1, space: true, tab: false };
  const packed = clusterAt(text, at);
  return { at, end: clusterEnd(packed), width: clusterWidth(packed), space: false, tab: false };
}

/** The cells `text` takes in the Diff's code, a tab taking four. */
export function cellsWidth(text: string): number {
  let cells = 0;
  for (let at = 0; at < text.length; ) {
    const unit = unitAt(text, at);
    cells += unit.width;
    at = unit.end;
  }
  return cells;
}

/** A code line cut for the pane: the cells that fit, where they start in the line, and whether any
 * of it is left over. */
export interface Cut {
  /** The line's characters the cut holds, a tab the cut starts or ends inside kept whole here. */
  text: string;
  /** Where `text` starts in the line it was cut from, in characters: where its tokens start too. */
  from: number;
  /** Cells left out at the head of a tab the cut starts inside; otherwise 0. */
  skip: number;
  /** Cells the cut shows, at most the columns asked for. */
  width: number;
  more: boolean;
}

/**
 * `line` from the cell at column `from` on, kept to at most `columns` cells: cut on a character's
 * edge, never inside one, since a CJK character takes two cells and an emoji two code units. A tab
 * takes four cells and may be cut inside them: `skip` says the cells left out at its head and `width`
 * the cells the cut shows. `more` says a cell is left over, which the right mark then stands for.
 */
export function cutCells(line: string, from: number, columns: number): Cut {
  let start = -1;
  let end = 0;
  let skip = 0;
  let width = 0;
  let cell = 0;
  let at = 0;
  let more = false;
  while (at < line.length) {
    const unit = unitAt(line, at);
    const unitStart = cell;
    cell += unit.width;
    if (cell <= from) {
      at = unit.end;
      continue;
    }
    if (unitStart < from && !unit.tab) {
      at = unit.end;
      continue;
    }
    const unitSkip = unitStart < from ? from - unitStart : 0;
    if (start < 0) {
      start = at;
      end = at;
      skip = unitSkip;
    }
    const room = columns - width;
    if (room <= 0) {
      more = true;
      break;
    }
    const available = unit.width - (start === at ? unitSkip : 0);
    if (unit.tab) {
      const take = Math.min(available, room);
      width += take;
      end = unit.end;
      if (take < available) {
        more = true;
        break;
      }
      at = unit.end;
      continue;
    }
    if (available > room) {
      more = true;
      break;
    }
    width += available;
    end = unit.end;
    at = unit.end;
  }
  return { text: start < 0 ? "" : line.slice(start, end), from: Math.max(0, start), skip, width, more };
}

/** `row` without its first `columns` cells: what a preformatted row shows once `←`/`→` have stepped
 * the code under the pane. Each span is cut where the edge falls, and the ones wholly left of it
 * are dropped. */
export function cutLeft(row: Line, columns: number): Line {
  if (columns <= 0) return row;
  const out: Line = [];
  let skipped = 0;
  for (const span of row) {
    const width = cellsWidth(span.text);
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
