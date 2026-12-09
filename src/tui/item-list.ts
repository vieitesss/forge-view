// A list of Items, two rows each: the state icon, the number and the title; then who opened it, how
// long ago, and a PR's review, checks and Copilot flags in their fixed slots. Every list screen
// draws Items this way, and the focused one sits on a band of its own, so it lives here.

import { text, truncate, widthOf, type Frame, type Rect, type StyleInput } from "tui";

import type { Item, ListedPR } from "../github/index.ts";
import { ago } from "../home.ts";
import { TONE, flagSlots, itemMark } from "./icons.ts";

/** The background across the focused Item's two rows: the website's light accent tint, beside
 * the website's colours the icons are drawn in. */
export const FOCUS_BG = "#ddf4ff";

/** The columns a PR's three flag slots take: a glyph and a space each. */
const FLAGS_COLUMNS = 6;

/** One Item in a list, and the PR it is when it is one: a Pinned Issue has no `pr`. */
export interface ItemRow {
  item: Item;
  pr: ListedPR | null;
}

/** Whether a line drawn for a list falls inside the list's box. */
export const inside = (rect: Rect, y: number): boolean => y >= rect.y && y < rect.y + rect.rows;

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

/** One Item's two rows, on `FOCUS_BG` when focused: its state icon, its number and title; then its author, its
 * age and, for a PR, its review, checks and Copilot flags in their fixed slots from `flagsX`. */
export function drawItem(frame: Frame, list: Rect, row: ItemRow, y: number, focused: boolean, now: number, flagsX: number): void {
  const { styles, theme } = frame;
  const { item, pr } = row;
  const mark = itemMark(item);
  // Every style takes the focus background, so the band runs unbroken under the text.
  const paint = (input: StyleInput): number => styles.style(focused ? { ...input, bg: FOCUS_BG } : input);
  const muted = paint(theme.muted);
  const ink = paint({ fg: TONE[mark.tone] });
  if (focused) {
    for (const band of [y, y + 1]) if (inside(list, band)) text(frame, list.x, band, " ".repeat(list.columns), paint({}), list);
  }
  if (inside(list, y)) {
    text(frame, list.x + 2, y, mark.glyph, ink, list);
    const number = `#${item.number}`;
    text(frame, list.x + 4, y, number, muted, list);
    const titleX = list.x + 4 + widthOf(number) + 1;
    text(frame, titleX, y, truncate(item.title, Math.max(0, list.x + list.columns - titleX)), paint({ bold: focused }), list);
  }
  if (!inside(list, y + 1)) return;
  const metaColumns = pr ? flagsX - 2 - (list.x + 4) : list.columns - 4;
  text(frame, list.x + 4, y + 1, truncate(metaOf(item, now), Math.max(0, metaColumns)), muted, list);
  if (!pr) return;
  // Three slots every time, so the flags line up from row to row.
  let slot = flagsX;
  for (const flag of flagSlots(pr)) {
    if (flag) text(frame, slot, y + 1, flag.glyph, paint({ fg: TONE[flag.tone] }), list);
    slot += 2;
  }
}
