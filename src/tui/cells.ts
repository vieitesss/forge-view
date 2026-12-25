// The cuts on a cell edge the panes take: the Item page's code and the Diff's code lines scroll
// sideways, and a cell that lands inside a character — a CJK character takes two cells, an emoji two
// code units — is dropped whole rather than drawn as half of itself. The Diff reads a tab as four
// cells and breaks its rows around them; every other pane cuts and measures a tab as the one cell
// `widthOf` counts.

import { clusterAt, clusterEnd, clusterWidth, widthOf, type Line } from "tui";
import { NF } from "./icons.ts";

/** How many cells a tab takes in the Diff's code: the mark and the three spaces after it. */
export const TAB_WIDTH = 4;

/** What a tab's first cell shows. */
export const TAB_MARK = NF.tab;

/** The source characters of one wrapped row, and where they start in their line. */
export interface Stretch {
  text: string;
  /** Where `text` starts in the line it was taken from, in characters: where its tokens start too. */
  at: number;
}

/** One character or tab of a line as the cell rules read it: where it starts and ends, how many
 * cells it takes, and whether it is a space or the Diff's four-cell tab. */
export interface Unit {
  at: number;
  end: number;
  width: number;
  space: boolean;
  tab: boolean;
}

/** The unit at `at` in `text`, a tab taking four cells unless `tabs` is off, as non-Diff cuts read it. */
export function unitAt(text: string, at: number, tabs = true): Unit {
  const code = text.charCodeAt(at);
  if (tabs && code === 0x09) return { at, end: at + 1, width: TAB_WIDTH, space: false, tab: true };
  if (code === 0x20) return { at, end: at + 1, width: 1, space: true, tab: false };
  if (code > 0x20 && code < 0x7f) {
    const next = at + 1;
    // A joining mark or another non-ASCII character after it may make one cluster of both.
    if (next >= text.length || text.charCodeAt(next) < 0x80) return { at, end: at + 1, width: 1, space: false, tab: false };
  }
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

/** One wrapped row of a line, where it starts and where the next one starts: `done` says it is the
 * line's last row, which may be empty after a dropped space. */
export interface WrapStep {
  text: string;
  at: number;
  next: number;
  done: boolean;
}

/** The wrapped row of `line` starting at `from`, as `wrapCells` wraps it, without laying out the rest
 * of the line: enough for a pane to draw the rows it shows of a huge line. */
export function nextWrapRow(line: string, from: number, columns: number): WrapStep {
  const room = Math.max(1, columns);
  const lineStart = from;
  let at = from;
  let breakAt = -1;
  let used = 0;
  const row = (to: number, next: number, trim: boolean, done: boolean): WrapStep => {
    const text = line.slice(lineStart, to);
    return { text: trim ? text.replace(/ +$/u, "") : text, at: lineStart, next, done };
  };
  while (at < line.length) {
    const code = line.charCodeAt(at);
    // Printable ASCII is one cell, so the common line avoids a grapheme cluster per character.
    const space = code === 0x20;
    const tab = code === 0x09;
    let end = at + 1;
    let width = 1;
    const joining = at + 1 < line.length && line.charCodeAt(at + 1) >= 0x80;
    if (tab) width = TAB_WIDTH;
    else if (!space && (code <= 0x20 || code >= 0x7f || joining)) {
      const unit = unitAt(line, at);
      end = unit.end;
      width = unit.width;
    }
    if (space) {
      if (used + width > room) return row(at, at + 1, false, false);
      used += width;
      breakAt = at + 1;
      at = end;
      continue;
    }
    if (used + width > room && breakAt >= 0) return row(breakAt, breakAt, true, false);
    if (used + width > room && used > 0) return row(at, at, false, false);
    used += width;
    if (tab) breakAt = end;
    at = end;
  }
  return row(line.length, line.length, true, true);
}

/**
 * `text` as the rows it wraps into at `columns` cells, with a tab taking its four cells and a row
 * allowed to break after one. Each row keeps the line's own characters (tabs included) and the
 * character it starts at, so the Diff can draw its tokens in their own colours. A space the break
 * drops is left off both rows, and trailing spaces are trimmed, as `wrap` does.
 */
export function wrapCells(text: string, columns: number): Stretch[] {
  if (text === "") return [];
  const out: Stretch[] = [];
  let base = 0;
  for (const paragraph of text.split("\n")) {
    let from = 0;
    for (;;) {
      const step = nextWrapRow(paragraph, from, columns);
      out.push({ text: step.text, at: base + step.at });
      if (step.done) break;
      from = step.next;
    }
    base += paragraph.length + 1;
  }
  return out;
}

/** A code line cut for the pane: the cells that fit, where they start in the line, and whether any
 * of it is left over. */
export interface Cut {
  /** The line's characters the cut holds, a tab the cut starts or ends inside kept whole here. */
  text: string;
  /** Where `text` starts in the line it was cut from, in characters: where its tokens start too. */
  at: number;
  /** Cells left out at the head of a tab the cut starts inside; otherwise 0. */
  skip: number;
  /** Cells the cut shows, at most the columns asked for. */
  width: number;
  more: boolean;
}

function cut(line: string, from: number, columns: number, tabs: boolean): Cut {
  let start = -1;
  let end = 0;
  let skip = 0;
  let width = 0;
  let cell = 0;
  let at = 0;
  let more = false;
  while (at < line.length) {
    const unit = unitAt(line, at, tabs);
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
  return { text: start < 0 ? "" : line.slice(start, end), at: Math.max(0, start), skip, width, more };
}

/**
 * `line` from the cell at column `from` on, kept to at most `columns` cells: cut on a character's
 * edge, never inside one, since a CJK character takes two cells and an emoji two code units. A tab
 * takes four cells and may be cut inside them: `skip` says the cells left out at its head and `width`
 * the cells the cut shows. `more` says a cell is left over, which the right mark then stands for.
 */
export function cutCells(line: string, from: number, columns: number): Cut {
  return cut(line, from, columns, true);
}

/**
 * `line` cut as `cutCells` cuts it, a tab one cell as `widthOf` counts it: what a row outside the Diff —
 * markdown's, the Item page's, the tree's — is cut with.
 */
export function cutText(line: string, from: number, columns: number): Cut {
  return cut(line, from, columns, false);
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
    out.push({ text: cutText(span.text, columns - skipped, Number.POSITIVE_INFINITY).text, style: span.style });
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
