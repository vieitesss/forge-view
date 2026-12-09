// A list of Items, two rows each: the state icon, the number, the title and, for a PR, its review,
// checks and Copilot flags in their fixed column; then who opened it and how long ago. Every list
// screen draws Items this way, and the focused one sits on a band of its own, so it lives here.

import { text, truncate, widthOf, type Frame, type Key, type Rect, type StyleInput } from "tui";

import type { Item, ListedPR } from "../github/index.ts";
import { ago } from "../home.ts";
import { flagSlots, itemMark } from "./icons.ts";
import { palette } from "./palette.ts";
import type { Intent } from "./screen.ts";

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
 * Where a list's top goes so the focused row shows whole and the list stays inside its box: what
 * every two-row Item list does when the focus moves, the list shrinks, or the screen resizes.
 */
export function clampListTop(view: ListViewport, focusAt: number, focusHeight: number): number {
  let top = view.top;
  if (focusAt < top) top = focusAt;
  if (focusAt + focusHeight > top + view.rows) top = focusAt + focusHeight - view.rows;
  return Math.max(0, Math.min(top, Math.max(0, view.total - view.rows)));
}

/** What the keys every list answers did: the Item the focus moves to, or what the app should do. */
export type ListKey = number | Intent | true;

/** What a list's common keys need to know to answer. */
export interface ListKeys {
  /** The Item the keys are on. */
  focus: number;
  /** How many Items `d`/`u` move through: half a page, as the last draw found it. */
  page: number;
  /** The Item the focus is on now, or null when the list has none. */
  focused: ItemRow | null;
  /** Opens a link on GitHub: `o`'s way out, injected so a test never opens a browser. */
  open: (url: string) => void;
}

/**
 * Applies the keys every two-row Item list answers the same way: the arrows and `j`/`k` move one
 * Item, `d`/`u` and their ctrl twins half a page, `o` opens the focused Item on GitHub and `y`
 * copies its link. Says what it did, or null when the key is not one of them or no Item is focused
 * to open or copy.
 */
export function keyItemList(input: Key, frame: Frame, list: ListKeys): ListKey | null {
  const plain = !input.ctrl && !input.alt;
  if (input.name === "down" || (plain && input.text === "j")) return list.focus + 1;
  if (input.name === "up" || (plain && input.text === "k")) return list.focus - 1;
  if ((input.ctrl && input.text === "d") || (plain && input.text === "d")) return list.focus + list.page;
  if ((input.ctrl && input.text === "u") || (plain && input.text === "u")) return list.focus - list.page;
  // A paste is text, not keys: the keys that reach past the screen need a keystroke of its own.
  if (!plain || !input.alone || !list.focused) return null;
  const url = list.focused.item.url;
  if (input.text === "o") {
    list.open(url);
    return true;
  }
  if (input.text === "y") {
    // The app raises the popup and retires it on its redraw tick: the list keeps no state for it.
    frame.copy(url);
    return { kind: "copied", url };
  }
  return null;
}

/** An Item's second row before its flags: who opened it and how long since it changed. */
export function metaOf(item: { author?: string | null; updatedAt: string }, now: number): string {
  return `${item.author ?? "ghost"} · ${ago(item.updatedAt, now)}`;
}

/**
 * The column every PR's flags start in: past the widest author and age of the `rows` drawn, yet
 * inside the list. One column for every row, so the flags line up from row to row.
 */
export function flagsColumn(list: Rect, rows: readonly ItemRow[], now: number): number {
  const widest = Math.max(0, ...rows.map((row) => (row.pr ? widthOf(metaOf(row.item, now)) : 0)));
  return Math.min(list.x + 4 + widest + 2, list.x + list.columns - FLAGS_COLUMNS);
}

/** One Item's two rows, on the focus background when focused: its state icon, its number and its title
 * and, for a PR, its review, checks and Copilot flags in their fixed slots from `flagsX`; then its
 * author and its age. */
export function drawItem(frame: Frame, list: Rect, row: ItemRow, y: number, focused: boolean, now: number, flagsX: number): void {
  const { styles, theme } = frame;
  const { tone, focusBg } = palette();
  const { item, pr } = row;
  const mark = itemMark(item);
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
    const titleX = list.x + 4 + widthOf(number) + 1;
    // A PR's flags close the row, so its title stops a blank column before them; an Issue's runs on
    // to the list's edge.
    const titleColumns = (pr ? flagsX - 1 : list.x + list.columns) - titleX;
    text(frame, titleX, y, truncate(item.title, Math.max(0, titleColumns)), paint({ bold: focused }), list);
    if (pr) {
      // Three slots every time, so the flags line up from row to row.
      let slot = flagsX;
      for (const flag of flagSlots(pr)) {
        if (flag) text(frame, slot, y, flag.glyph, paint({ fg: tone[flag.tone] }), list);
        slot += 2;
      }
    }
  }
  if (!inside(list, y + 1)) return;
  text(frame, list.x + 4, y + 1, truncate(metaOf(item, now), Math.max(0, list.columns - 4)), muted, list);
}
