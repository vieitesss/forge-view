// The Preview beside a list: the focused Item's state, its ref, its title, who opened it and when,
// its flags in words, its Link count, and its body from wherever the owner has scrolled it, with
// the scroll markers that say how much is above and below. Every list screen shows one.

import { createMarkdown, drawBox, drawLines, text, truncate, widthOf, wrap, type Frame, type Key, type Rect } from "tui";

import type { Item, ListedPR } from "../github/index.ts";
import { linkRows } from "../github/links.ts";
import { ago } from "../home.ts";
import type { Store } from "../store/index.ts";
import { htmlToMarkdown } from "./body.ts";
import { TONE, flagSlots, itemMark, type Mark } from "./icons.ts";
import type { ItemRow } from "./item-list.ts";
import { pageOf } from "./page.ts";

/** Under this many columns the Preview hides and the list takes the screen (ADR 0006). */
export const PREVIEW_MIN_COLUMNS = 100;

/** An Item's Markdown, laid out for a width: what the Preview draws its body from. */
export type Lay = (frame: Frame, source: string, columns: number) => ReturnType<ReturnType<typeof createMarkdown>["lines"]>;

/** The Item the Preview shows, and how many Links it has: its own and the ones pointing at it. */
export interface PreviewSubject {
  item: Item;
  pr: ListedPR | null;
  links: number;
}

/** Where the Preview is scrolled, and how far it can go: the screen owns it, the Preview moves it. */
export interface PreviewView {
  /** The body's first line on screen. */
  top: number;
  /** How far the body can scroll, as the last draw found it. */
  max: number;
  /** How many rows of the body `D` or `U` move through: half of what shows, at least one. */
  page: number;
}

/** An Item's Markdown, laid out for a width and cached once per frame's styles: every screen with
 * a Preview lays out from one of these. Its raw HTML turns into Markdown first, once per body. */
export function markdownLines(): Lay {
  let markdown: ReturnType<typeof createMarkdown> | null = null;
  let body: { source: string; markdown: string } | null = null;
  return (frame, source, columns) => {
    markdown ??= createMarkdown(frame.styles, frame.theme);
    if (body?.source !== source) body = { source, markdown: htmlToMarkdown(source) };
    return markdown.lines(body.markdown, columns);
  };
}

/** What the Preview shows for the Item a list has focused, or null when the list has none. */
export function previewSubject(store: Pick<Store, "incomingLinks">, row: ItemRow | null | undefined): PreviewSubject | null {
  if (!row) return null;
  // An Item's Links are its own and the ones pointing at it, as its page counts them: one per Item.
  return { item: row.item, pr: row.pr, links: linkRows(row.item, store.incomingLinks(row.item.repo, row.item.number)).length };
}

/**
 * Applies the keys the Preview answers wherever it is drawn — `J`/`K` one line, `D`/`U` half a
 * page — and says whether the key was one of them.
 */
export function keyPreview(view: PreviewView, input: Key): boolean {
  if (input.ctrl || input.alt) return false;
  if (input.text === "J") view.top = Math.min(view.max, view.top + 1);
  else if (input.text === "K") view.top = Math.max(0, view.top - 1);
  else if (input.text === "D") view.top = Math.min(view.max, view.top + view.page);
  else if (input.text === "U") view.top = Math.max(0, view.top - view.page);
  else return false;
  return true;
}

/**
 * Draws the focused Item's Preview into `rect` from `view`'s scroll, and moves `view` to fit: the
 * clamped top, and the page and the maximum the body turned out to have.
 */
export function drawPreview(frame: Frame, rect: Rect, subject: PreviewSubject | null, now: number, lay: Lay, view: PreviewView): void {
  const { styles, theme } = frame;
  const muted = styles.style(theme.muted);
  const inner = drawBox(frame.cells, rect, {
    style: styles.style(theme.border),
    title: " Preview ",
    titleStyle: styles.style(theme.muted),
  });
  if (inner.columns < 4 || inner.rows < 1 || !subject) {
    view.max = 0;
    return;
  }
  const { item, pr } = subject;
  const mark = itemMark(item);
  const ink = styles.style({ fg: TONE[mark.tone] });

  let y = inner.y;
  text(frame, inner.x, y, mark.glyph, ink, inner);
  text(frame, inner.x + 2, y, mark.word, styles.style({ fg: TONE[mark.tone], bold: true }), inner);
  if (inner.columns > 12) text(frame, inner.x + 10, y, `${item.repo}#${item.number}`, muted, inner);

  // The title, then who opened it and when: one line after another, no gaps.
  y += 1;
  for (const line of wrap(item.title, inner.columns)) {
    if (y >= inner.y + inner.rows) {
      view.max = 0;
      return;
    }
    text(frame, inner.x, y, line, styles.style({ bold: true }), inner);
    y += 1;
  }
  if (y < inner.y + inner.rows) {
    text(frame, inner.x, y, truncate(`${item.author ?? "ghost"} · updated ${ago(item.updatedAt, now)}`, inner.columns), muted, inner);
    y += 1;
  }

  // The flags, in words: the same three the row draws as glyphs, and the same order. The Link
  // count follows them, as the glossary says a Preview carries it.
  const flags = pr ? flagSlots(pr).filter((flag): flag is Mark => flag !== null) : [];
  // An Item's Links are its own and the ones pointing at it: a Pinned Issue a PR closes has a
  // Link count and nothing else on this row.
  const links = subject.links;
  if ((flags.length || links) && y < inner.y + inner.rows) {
    let x = inner.x;
    for (const flag of flags) {
      const flagWidth = 2 + widthOf(flag.word);
      if (x + flagWidth > inner.x + inner.columns) break;
      text(frame, x, y, flag.glyph, styles.style({ fg: TONE[flag.tone] }), inner);
      text(frame, x + 2, y, flag.word, styles.style({ fg: TONE[flag.tone] }), inner);
      x += flagWidth + 3;
    }
    if (links) {
      const label = `${links} ${links === 1 ? "Link" : "Links"}`;
      if (x + widthOf(label) <= inner.x + inner.columns) text(frame, x, y, label, muted, inner);
    }
    y += 1;
  }
  // One blank line between the header and the body.
  y += 1;

  const body: Rect = { x: inner.x, y, columns: inner.columns, rows: Math.max(0, inner.y + inner.rows - y) };
  view.page = pageOf(body.rows);
  const source = item.body.trim();
  const rows = source ? lay(frame, source, inner.columns) : [];
  const max = Math.max(0, rows.length - body.rows);
  if (view.top > max) view.top = max;
  view.max = max;
  drawLines(frame, body, rows, view.top);

  // Where the scroll stands, centred: the body's lines above it on the blank row over the body,
  // between dashed rules so it reads apart from the header and the body; the ones below it in
  // the box's bottom border.
  const count = (n: number): string => `${n} more ${n === 1 ? "line" : "lines"}`;
  const centre = (x: number, columns: number, words: string): number => x + Math.max(0, Math.floor((columns - widthOf(words)) / 2));
  const above = view.top;
  const below = Math.max(0, rows.length - view.top - body.rows);
  if (above && y - 1 > inner.y) {
    const words = ` ↑ ${count(above)} `;
    text(frame, inner.x, y - 1, "╌".repeat(inner.columns), muted, inner);
    text(frame, centre(inner.x, inner.columns, words), y - 1, truncate(words, inner.columns), muted, inner);
  }
  if (below && body.rows) {
    const words = ` ↓ ${count(below)} `;
    text(frame, centre(rect.x + 1, rect.columns - 2, words), rect.y + rect.rows - 1, truncate(words, rect.columns - 2), muted, rect);
  }
}
