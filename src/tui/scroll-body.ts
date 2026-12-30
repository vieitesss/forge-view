// A scrolling Markdown body, as the Item page's Overview and the Repository view's Code pane draw
// it: the body laid out for the pane's width, its scroll clamped and its preformatted lines stepped
// sideways while wrapping is off. The wrap choice is the store's, shared with the Preview.

import { text, truncate, type Frame, type Key, type Rect } from "tui";

import { cutLeft } from "./cells.ts";
import type { PaneSink } from "./encode.ts";
import { WHEEL_ROWS } from "./follow.ts";
import { rowText, type Lay } from "./markdown.ts";
import { pageOf } from "./page.ts";
import { keyWrap } from "./wrap.ts";

/** What a scrolling body's keys move: the body's first line on screen and how far it can go, how
 * many rows a half page is, whether preformatted lines wrap, and how far the code is stepped
 * sideways while they do not. */
export interface ScrollBody {
  top: number;
  max: number;
  page: number;
  wrap: boolean;
  left: number;
  leftmost: number;
}

/**
 * Draws a scrolling Markdown body into `pane`: the body from `scroll.top`, clamped to the lines it
 * has, and the pane's own empty state when the body is blank. The pane is a box, so its own borders
 * say what lies past it — the caller draws them with `drawPaneMarks`. It owns the scroll — the
 * clamp, the page and the maximum — so every page with a body keeps it one way. A body laid with
 * wrapping off cuts each preformatted row at the pane's edge and steps it `scroll.left` columns to
 * the left: the prose around it always wraps, and never moves.
 */
export function drawMarkdownBody(
  scroll: ScrollBody,
  frame: Frame,
  pane: Rect,
  source: string,
  lay: Lay,
  log: PaneSink,
): void {
  const muted = frame.styles.style(frame.theme.muted);
  const body = source.trim();
  const laid = lay(frame, body, pane.columns, scroll.wrap);
  const rows = laid.lines;
  scroll.leftmost = Math.max(0, laid.wide - pane.columns);
  if (scroll.left > scroll.leftmost) scroll.left = scroll.leftmost;
  scroll.page = pageOf(pane.rows);
  scroll.max = Math.max(0, rows.length - pane.rows);
  if (scroll.top > scroll.max) scroll.top = scroll.max;
  const shown = rows.slice(scroll.top, scroll.top + pane.rows);
  for (const [offset, row] of shown.entries()) {
    const line = laid.code[scroll.top + offset] ? cutLeft(row, scroll.left) : row;
    let x = pane.x;
    for (const span of line) x = text(frame, x, pane.y + offset, span.text, span.style, pane);
    // The row as data, and the whole line it was cut from when the pane's edge, or the columns a
    // body stepped sideways, left some of it off screen.
    const words = rowText(row);
    const shownWords = truncate(rowText(line), pane.columns);
    log.line(shownWords, shownWords === words ? undefined : words);
  }
  if (!body && pane.rows > 0) {
    text(frame, pane.x, pane.y, "empty", muted, pane);
    log.line("empty");
  }
  log.at({ sc: scroll.top, wrap: scroll.wrap });
}

/** The wheel over a body, which has no cursor to follow: it only moves. */
export function wheelScrollBody(body: ScrollBody, ticks: number): void {
  body.top = Math.max(0, Math.min(body.max, body.top + ticks * WHEEL_ROWS));
}

/**
 * The keys a scrolling body answers: `j`/`k`, `d`/`u` and `G` scroll it, `w` turns its wrapping,
 * and `←`/`→` step its code sideways while it does not wrap. False when the key is none of them, so
 * the caller goes on to its own actions.
 */
export function keyScrollBody(body: ScrollBody, input: Key, rememberWrap: (wrap: boolean) => void): boolean {
  const plain = !input.ctrl && !input.alt;
  const scroll = (to: number): true => {
    body.top = Math.max(0, Math.min(body.max, to));
    return true;
  };
  if (input.name === "down" || (plain && input.text === "j")) return scroll(body.top + 1);
  if (input.name === "up" || (plain && input.text === "k")) return scroll(body.top - 1);
  if ((input.ctrl && input.text === "d") || (plain && input.text === "d")) return scroll(body.top + body.page);
  if ((input.ctrl && input.text === "u") || (plain && input.text === "u")) return scroll(body.top - body.page);
  if (plain && input.text === "G") return scroll(body.max);
  // `w` is the body's own choice, as the Diff's is, and the Preview shares the one setting: code
  // lines wrap, or are one row each cut at the pane's edge, from then on, and `←`/`→` step them
  // sideways while they do not.
  return keyWrap(body, input, rememberWrap);
}
