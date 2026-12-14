// A list of Items, two rows each: the state icon, the number and the title, with a PR's review, checks
// and Copilot flags closing its first row at the list's right edge; then who opened it and how long
// ago. Every list screen draws Items this way, and the focused one sits on a band of its own, so it
// lives here.

import { text, truncate, widthOf, type Frame, type Rect, type StyleInput } from "tui";

import { GHOST_AUTHOR, type Item, type ListedPR } from "../github/index.ts";
import { ago } from "../home.ts";
import { itemMark, PINNED_MARK } from "../marks.ts";
import { markCodes, type PaneSink } from "./encode.ts";
import { drawn, flagSlots } from "./icons.ts";
import { palette } from "./palette.ts";

/** The columns a PR's three flag slots take: a glyph and a space each. */
export const FLAGS_COLUMNS = 6;

/** One Item in a list, and the PR it is when it is one: a Pinned Issue has no `pr`. */
export interface ItemRow {
  item: Item;
  pr: ListedPR | null;
}

/** Whether a line drawn for a list falls inside the list's box. */
export const inside = (rect: Rect, y: number): boolean => y >= rect.y && y < rect.y + rect.rows;

/** What a list shows, and where it shows it from: the screen owns it, the keys and the draw move it. */
export interface ListViewport {
  /** The list's first line on screen, in lines from the top of the list. */
  top: number;
  /** How many rows the list has. */
  rows: number;
  /** How many lines the whole list takes. */
  total: number;
}

/**
 * Where a list's top goes so the focused row shows whole and the list stays inside its box: what a
 * list of rows does when the focus moves to a row of known height, the list shrinks, or the screen
 * resizes. An Item's two rows and a History entry's many both answer to it.
 */
export function clampListTop(view: ListViewport, focusAt: number, focusHeight: number): number {
  let top = view.top;
  if (focusAt < top) top = focusAt;
  if (focusAt + focusHeight > top + view.rows) top = focusAt + focusHeight - view.rows;
  return Math.max(0, Math.min(top, Math.max(0, view.total - view.rows)));
}

/** An Item's second row: who opened it and how long since it changed. */
export function metaOf(item: { author?: string | null; updatedAt: string }, now: number): string {
  return `${item.author ?? GHOST_AUTHOR} · ${ago(item.updatedAt, now)}`;
}

/** One Item's two rows, on the focus background when focused: its state icon, its number and its title
 * and, for a PR, its review, checks and Copilot flags closing the first row at the list's right
 * edge, or not drawn at all when the list is too narrow to hold them past the number; then its
 * author and its age, and, `pinned`, the pin a Pinned Issue earns closing the second row there. A
 * screen that says a Pinned Issue another way, as Home's `Pinned` label does, leaves it off. What the
 * two rows say, as data, is recorded to `log` when the screen is writing a Debug comment. */
export function drawItem(frame: Frame, list: Rect, row: ItemRow, y: number, focused: boolean, now: number, pinned = false, log?: PaneSink): void {
  const { styles, theme } = frame;
  const { tone, focusBg } = palette();
  const { item, pr } = row;
  const mark = drawn(itemMark(item));
  // Every style takes the focus background, so the band runs unbroken under the text.
  const paint = (input: StyleInput): number => styles.style(focused ? { ...input, bg: focusBg } : input);
  const muted = paint(theme.muted);
  const ink = paint({ fg: tone[mark.tone] });
  if (focused) {
    for (const band of [y, y + 1]) if (inside(list, band)) text(frame, list.x, band, " ".repeat(list.columns), paint({}), list);
  }
  if (inside(list, y)) {
    text(frame, list.x + 2, y, mark.glyph, ink, list);
    const number = `#${item.number}`;
    text(frame, list.x + 4, y, number, muted, list);
    const numberEnd = list.x + 4 + widthOf(number);
    const titleX = numberEnd + 1;
    // A PR's flags close the row at the list's right edge, so its title stops a blank column before
    // them; an Issue's runs on to that edge. A list too narrow to hold the flags past the number
    // draws none, so the number stays whole and the title takes the room they would have left.
    const slotsX = list.x + list.columns - FLAGS_COLUMNS;
    const flagsX = pr !== null && slotsX > numberEnd ? slotsX : null;
    const titleEnd = flagsX === null ? list.x + list.columns : flagsX - 1;
    const shown = truncate(item.title, Math.max(0, titleEnd - titleX));
    text(frame, titleX, y, shown, paint({ bold: focused }), list);
    log?.line([item.number, markCodes(row), shown], shown === item.title ? undefined : item.title);
    if (pr !== null && flagsX !== null) {
      // Three slots every time, so the flags line up from row to row.
      let slot = flagsX;
      for (const flag of flagSlots(pr)) {
        if (flag) text(frame, slot, y, flag.glyph, paint({ fg: tone[flag.tone] }), list);
        slot += 2;
      }
    }
  }
  if (!inside(list, y + 1)) return;
  // The pin takes the second row's last column and a blank one before it, so the author and age stop
  // there and are cut there: a narrow list keeps the pin and loses the words instead.
  const pin = pinned ? drawn(PINNED_MARK) : null;
  const meta = metaOf(item, now);
  const shownMeta = truncate(meta, Math.max(0, list.columns - (pin === null ? 4 : 6)));
  text(frame, list.x + 4, y + 1, shownMeta, muted, list);
  log?.line(shownMeta, shownMeta === meta ? undefined : meta);
  if (pin !== null) text(frame, list.x + list.columns - 1, y + 1, pin.glyph, paint({ fg: tone[pin.tone] }), list);
}
