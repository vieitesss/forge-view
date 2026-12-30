// The chrome every screen draws in: the top bar with its breadcrumb and the corner's age, the rule
// under the body, the footer, the box `y` raises, and the help box `?` opens. Every screen shares
// these, so they live here rather than in each one.

import { drawBox, paint, split, text, truncate, widthOf, wrap, type Frame, type Key, type Rect, type StyleInput } from "tui";

import type { Clock } from "../clock.ts";
import { ago } from "../home.ts";
import type { Tone } from "../marks.ts";
import type { PollerStatus } from "../poller/index.ts";
import type { PaneSink } from "./encode.ts";
import { palette } from "./palette.ts";
import type { HelpSection } from "./screen.ts";

/** How long the popup that `y` raises stays on screen. */
export const COPIED_MS = 2000;

/** How long a one-off sentence a key earned stays in the popup: it leaves on its own, on the draw
 * tick the app already runs, as `y`'s popup does. */
export const NOTICE_MS = 4000;

/** How a notice reads in the popup: what a key's answer said, or a failure or refusal. */
export type NoticeKind = "info" | "error";

/** A notice: what a key's answer said, when it leaves by itself, how it reads and when it was
 * stamped. A line that reports work still in flight has no deadline: it stays in the footer until
 * that work answers. */
export interface Notice {
  readonly words: string;
  readonly until: number | null;
  readonly kind: NoticeKind;
  readonly at: number;
}

/** Stamps the sentence a key just earned: the popup says it for `NOTICE_MS` of the clock. */
export function noticeOf(clock: Clock, words: string, kind: NoticeKind = "info"): Notice {
  const at = clock();
  return { words, until: at + NOTICE_MS, kind, at };
}

/** Stamps a notice that reports a failure or refusal, which the popup titles `Error` and tones bad. */
export function errorNotice(clock: Clock, words: string): Notice {
  return noticeOf(clock, words, "error");
}

/** A line that reports work still in flight, such as `U`'s update: no deadline, so no draw takes it. */
export function heldNotice(words: string): Notice {
  return { words, until: null, kind: "info", at: 0 };
}

/** The notice's words while it carries no deadline: work in flight stays in the footer, and a timed
 * notice is the popup's. */
export function heldNoticeWords(notice: Notice | null): string | null {
  return notice !== null && notice.until === null ? notice.words : null;
}

/** The warning's suffix: the sentence is the footer for one key press, and this says so. */
const WARNING_DISMISSES = " · any key dismisses";

/** What the footer puts between its keys. Every screen joins its own entries with it too. */
export const SEPARATOR = " · ";

/** The top bar: where the owner is, as `Home › owner/name › #314`, and how old the data is. A `mark`
 * the app keeps at the right of both — `debug` while Debug mode is on — stands before the corner, so
 * the bar says the mode without ever covering what the data's age says. */
export function drawTopBar(frame: Frame, bar: Rect, trail: readonly string[], corner: string | null, mark: string | null = null): void {
  const { styles, theme } = frame;
  text(frame, bar.x, bar.y, trail.join(" › "), styles.style({ bold: true }), bar);
  const right = [mark, corner].filter((each) => each !== null && each !== "").join(" · ");
  if (right === "") return;
  text(frame, Math.max(bar.x, bar.x + bar.columns - widthOf(right)), bar.y, right, styles.style(theme.muted), bar);
}

/** The rule between the body and the footer, edge to edge. */
export function drawRule(frame: Frame, rule: Rect): void {
  text(frame, rule.x, rule.y, "─".repeat(Math.max(0, rule.columns)), frame.styles.style(frame.theme.muted), rule);
}

/**
 * A row of tabs: each label with the number that opens it, the active one inverse and the others
 * muted, two blank columns apart, cut to the row's width. The number is a key hint, bold as the `?`
 * box draws its shortcuts, so it never reads as the count the label carries beside it. Every screen
 * with tabs draws through this, so the Item page's tabs and the Repository view's cannot say the
 * same thing differently.
 */
export function drawTabRow(frame: Frame, row: Rect, labels: readonly string[], active: number): void {
  const { styles, theme } = frame;
  let x = row.x;
  labels.forEach((label, index) => {
    const room = row.x + row.columns - x;
    if (room <= 0) return;
    const on = index === active;
    const wide = truncate(` ${index + 1} ${label} `, room);
    const number = ` ${index + 1} `;
    const base = on ? styles.style({ inverse: true }) : styles.style(theme.muted);
    // A tab too narrow for its number draws what fits as one, number and all.
    if (widthOf(number) > room) {
      x = text(frame, x, row.y, wide, base, row) + 2;
      return;
    }
    const hint = on ? styles.style({ inverse: true, bold: true }) : styles.style({ bold: true });
    text(frame, x, row.y, number, hint, row);
    text(frame, x + widthOf(number), row.y, wide.slice(number.length), base, row);
    x += widthOf(wide) + 2;
  });
}

/** The footer: the warning a second front end earned until a key takes it away, and the keys after. */
export function drawFooter(frame: Frame, foot: Rect, hints: string, warning: string | null): void {
  const { styles, theme } = frame;
  const words = warning ? `${warning}${WARNING_DISMISSES}` : hints;
  const tone = warning ? styles.style({ fg: palette().tone.wait }) : styles.style(theme.muted);
  text(frame, foot.x, foot.y, truncate(words, foot.columns), tone, foot);
}

/** The key Debug mode answers, as the footer and `?` write it: `ctrl-o`, which the owner's keyboard
 * layout types without AltGr. */
export const DEBUG_KEY = "ctrl-o";

/** The keys every footer carries, in the keymap's words: the *Everywhere* keys whose meaning is the
 * same on every screen. A screen's own keys come before them, and `exit` is the way out — `q quit`
 * on Home, `q back` everywhere else. Debug mode adds its own key beside the help, so a normal run
 * never offers a key it does not answer. */
export function commonHints(exit: "q back" | "q quit", debug = false): string {
  return `o y link · R reload · / search · ? help${debug ? ` · ${DEBUG_KEY} debug comment` : ""} · ${exit}`;
}

/** The footer's words: the screen's own keys while they fit, then the keys the app keeps on every
 * screen. A screen's entry gives way whole, first to last, and the tail gives way from its front,
 * so nothing is ever cut mid-word: the help and the way out of the screen survive every width. An
 * entry the screen pins stays whole with those two before the rest of the tail gives way. */
export function footerHints(own: string, tail: string, columns: number, pinned: readonly string[] = []): string {
  const ownParts = own === "" ? [] : own.split(SEPARATOR);
  const tailParts = tail.split(SEPARATOR);
  const pinnedParts = ownParts.filter((part) => pinned.includes(part));
  const widthOfParts = (parts: readonly string[]): number =>
    parts.reduce((sum, part) => sum + widthOf(part), 0) + Math.max(0, parts.length - 1) * widthOf(SEPARATOR);
  const essential = tailParts.slice(-2);
  const keepPinned = pinnedParts.length > 0 && widthOfParts([...pinnedParts, ...essential]) <= columns;
  const keptTail: string[] = [];
  for (let i = tailParts.length - 1; i >= 0; i--) {
    const part = tailParts[i]!;
    if (widthOfParts([...(keepPinned ? pinnedParts : []), part, ...keptTail]) > columns) break;
    keptTail.unshift(part);
  }
  const kept: string[] = [];
  const pinnedSet = new Set(keepPinned ? pinnedParts : []);
  for (const part of ownParts) {
    if (pinnedSet.has(part)) {
      kept.push(part);
      continue;
    }
    if (widthOfParts([...kept, part, ...keptTail]) > columns) break;
    kept.push(part);
  }
  return [...kept, ...keptTail].join(SEPARATOR);
}

/** What a pane says around its border: its title on the top border (or none), the key hint a plain
 * title opens with, and whether the keys are in it. */
export interface Pane {
  title?: PaneTitle;
  /** The number a plain tab title starts with, which is the key that opens it: drawn bold, as the tab
   * row drew it, so it never reads as part of the count beside it. */
  hint?: string;
  focused: boolean;
}

/** The frames a box that takes the keys is drawn over, in the pass being drawn. */
const covered = new WeakSet<Frame>();

/**
 * Says this pass draws no box that takes the keys over the frame's panes yet. The app says so once,
 * at the top of every pass, so a frame drawn again — or a frame object a test reuses — cannot keep
 * the pass before's answer.
 */
export function resetPanes(frame: Frame): void {
  covered.delete(frame);
}

/**
 * Says this pass draws a box that takes the keys over the frame's panes. The app says so for the `?`
 * box it draws itself, before the screen behind it draws, and each screen for its own, before its
 * panes do — and only where the one function that lays the box out says it has room: a box no room
 * lets draw is never declared, so the panes behind it keep the border that marks the keys. `drawPane`
 * reads it, so no pane under such a box keeps that border, and `drawFloatingBox` refuses a box that
 * takes them on a frame nothing said had lost them.
 */
export function coverPanes(frame: Frame): void {
  covered.add(frame);
}

/**
 * A pane in a split: square corners, its title on the top border, and the keys' pane told apart
 * from the other. The focused pane's border is heavy and in the accent tone; the other's is single
 * and muted. No pane has the keys while a box that takes them is open over it, so each one draws as
 * the unfocused pane does and the box is what the heavy border marks. Every screen that splits its
 * body draws each half through this, so a split reads the same everywhere.
 */
export function drawPane(frame: Frame, rect: Rect, pane: Pane): Rect {
  const { styles, theme } = frame;
  // The box over the panes is where the keys went: no pane draws as though it had them.
  const focused = pane.focused && !covered.has(frame);
  const ink = focused ? theme.primary : theme.muted;
  const title = pane.title ?? "";
  const words = paneTitleWords(title);
  const inner = drawBox(frame.cells, rect, {
    border: focused ? "heavy" : "single",
    style: styles.style(focused ? theme.border : theme.muted),
    title: words,
    titleStyle: styles.style(ink),
  });
  if (typeof title === "object") {
    if (rect.columns > 4) drawTabTitle(frame, rect, title, ink);
  } else {
    // The title's hint is a key, as a list's shortcut is: written over the title's first columns in
    // the same ink, bold. `drawBox` cuts the title to the border it writes on, so the hint is cut
    // with it.
    const hint = pane.hint ?? "";
    if (hint !== "" && title.startsWith(hint) && rect.columns > 4) {
      text(frame, rect.x + 2, rect.y, truncate(title, rect.columns - 4).slice(0, hint.length), styles.style({ ...ink, bold: true }), rect);
    }
  }
  return inner;
}

/** One wrapped message in a pane's body, in `tone`'s ink when given and muted otherwise, recorded as
 * it is drawn. */
export function drawWord(frame: Frame, rect: Rect, words: string, log: PaneSink, tone: "muted" | "bad" | "wait" = "muted"): void {
  if (rect.rows <= 0 || rect.columns <= 0) return;
  const style = tone === "muted" ? frame.theme.muted : { fg: palette().tone[tone] };
  const ink = frame.styles.style(style);
  for (const [offset, line] of wrap(words, rect.columns).slice(0, rect.rows).entries()) {
    text(frame, rect.x, rect.y + offset, line, ink, rect);
    log.line(line);
  }
}

/** A tab's title, as its open pane and the closed line in its place both draw it: the number that
 * opens the tab, and the words beside it — its label and the count it carries. */
export interface TabTitle {
  /** The key that opens the tab, drawn bold as the tab row drew it. */
  number: string;
  /** Its label and what waits in it, as `History · 27`. */
  words: string;
}

/** One tab in a pane's title that names several. */
export interface PaneTab {
  title: TabTitle;
  /** Whether the pane shows this tab: its number and words take a background from the palette. */
  shown: boolean;
}

/** A pane title that names several tabs, as `1 Overview · 3 Diff`; the shown tab's own title carries
 * the palette's focus background whichever pane has the keys. */
export interface TabbedTitle {
  tabs: readonly PaneTab[];
}

/** What a pane's top border says: plain words, one tab's title, or several tabs. */
export type PaneTitle = string | TabTitle | TabbedTitle;

/** The words a pane title draws: plain text as it stands, `1 Overview`, or `1 Overview · 3 Diff`. */
export function paneTitleWords(title: PaneTitle): string {
  if (typeof title === "string") return title;
  if (!("tabs" in title)) return `${title.number} ${title.words}`;
  return title.tabs.map((tab) => paneTitleWords(tab.title)).join(" · ");
}

/** Repaints a tabbed title over the plain words `drawBox` wrote, keeping each number bold and the
 * shown tab's segment on the palette's focus background where the border's room still holds it. */
function drawTabTitle(frame: Frame, rect: Rect, title: TabTitle | TabbedTitle, ink: StyleInput): void {
  const { styles } = frame;
  const room = rect.columns - 4;
  const parts: readonly { words: string; style: StyleInput }[] =
    "tabs" in title
      ? title.tabs.flatMap((tab, index) => {
          const band = tab.shown ? { ...ink, bg: palette().focusBg } : ink;
          const parts: { words: string; style: StyleInput }[] = [];
          if (index > 0) parts.push({ words: " · ", style: ink });
          parts.push({ words: tab.title.number, style: { ...band, bold: true } });
          parts.push({ words: ` ${tab.title.words}`, style: band });
          return parts;
        })
      : [
          { words: title.number, style: { ...ink, bold: true } },
          { words: ` ${title.words}`, style: ink },
        ];
  const cut = parts.reduce((sum, part) => sum + widthOf(part.words), 0) > room;
  let left = cut ? room - 1 : room;
  let x = rect.x + 2;
  for (const part of parts) {
    if (left <= 0) break;
    const visible = widthOf(part.words) <= left ? part.words : truncate(part.words, left, "");
    if (visible === "") break;
    const cells = widthOf(visible);
    text(frame, x, rect.y, visible, styles.style(part.style), rect);
    x += cells;
    left -= cells;
  }
  if (cut) text(frame, x, rect.y, "…", styles.style(ink), rect);
}

/**
 * A closed tab: the top edge of the single border across one row, with the tab's title in it where a
 * pane's border would carry it, muted — a folded tab draws as the unfocused pane it would be. The
 * number is bold, as it is on an open pane's border, so it still reads as the key that opens the tab,
 * and a title too long for the line is cut rather than wrapped.
 */
export function drawClosedTab(frame: Frame, rect: Rect, title: TabTitle): void {
  const { styles, theme } = frame;
  const across = Math.max(0, rect.columns);
  if (across <= 0 || rect.rows <= 0) return;
  const muted = styles.style(theme.muted);
  text(frame, rect.x, rect.y, "─".repeat(across), muted, rect);
  if (across <= 4) return;
  const words = truncate(paneTitleWords(title), across - 4);
  text(frame, rect.x + 1, rect.y, ` ${words} `, muted, rect);
  text(frame, rect.x + 2, rect.y, words.slice(0, title.number.length), styles.style({ ...theme.muted, bold: true }), rect);
}

/**
 * The rail a left column becomes when every pane it holds hides: one cell wide, its keys down its
 * first column — the first at the top, the second at the middle — each with a muted line under it
 * down to the next. A rail too short for a middle row keeps the top key alone, with its line under
 * it to the foot.
 */
export function drawRail(frame: Frame, rect: Rect, keys: readonly string[]): void {
  if (rect.columns <= 0 || rect.rows <= 0 || keys.length === 0) return;
  const { styles, theme } = frame;
  const cell: Rect = { x: rect.x, y: rect.y, columns: 1, rows: rect.rows };
  const line = styles.style(theme.muted);
  const key = styles.style({ ...theme.muted, bold: true });
  const draw = (at: number, words: string, style: number): void => {
    text(frame, rect.x, rect.y + at, words, style, cell);
  };
  const down = (from: number, to: number): void => {
    for (let at = from; at < to; at += 1) draw(at, "│", line);
  };
  const top = keys[0]!;
  const middle = keys[1];
  draw(0, top, key);
  if (middle === undefined || rect.rows < 2) {
    down(1, rect.rows);
    return;
  }
  const at = Math.floor(rect.rows / 2);
  down(1, at);
  draw(at, middle, key);
  down(at + 1, rect.rows);
}

/** How far a boxed pane is scrolled, and the title already on its top border: the lines it leaves out
 * above and below, and the cells its name took, so its borders can say them without cutting it. */
export interface PaneMarks {
  title?: string;
  above?: number;
  below?: number;
}

/**
 * Says in a pane's own borders how many lines its scroll leaves past it on each side: the ones above
 * it centred in the top border, past the title `drawPane` put on the left of it, and the ones below
 * it centred in the bottom border. Both are inset by the corners, and a side with nothing past it
 * says nothing. A pane is marked once its body has drawn, since that is what fixes how far it is
 * scrolled — so this is a second pass over a box `drawPane` already drew.
 */
export function drawPaneMarks(frame: Frame, box: Rect, marks: PaneMarks): void {
  const across = Math.max(0, box.columns - 2);
  if (across <= 0) return;
  const row = (y: number): Rect => ({ x: box.x + 1, y, columns: across, rows: 1 });
  // `drawBox` writes ` title ` from the border's first cell, so its last cell is a blank a mark may
  // take: the words carry a space of their own, and the title keeps one before them.
  const kept = marks.title && box.columns > 4 ? widthOf(` ${truncate(marks.title, box.columns - 4)} `) : 0;
  if (marks.above) drawMarkWords(frame, row(box.y), scrollMarkWords([{ arrow: "↑", count: marks.above }], across), box.x + Math.max(1, kept));
  if (marks.below) drawMarkWords(frame, row(box.y + box.rows - 1), scrollMarkWords([{ arrow: "↓", count: marks.below }], across), box.x + 1);
}

/** The two panes a body splits into, the one blank column between them, and that column's number:
 * the edge a press takes hold of, the same for every split. */
export interface Panes {
  first: Rect;
  second: Rect;
  edge: number;
}

/**
 * Splits a rect into two panes side by side, one blank column apart, and says which column that blank
 * one is: the edge between them that the divider's press, drag and drag's release take hold of. The
 * blank column is left undrawn, so one pane's square corner never touches the other's, and it is the
 * same column the divider stands in on every screen that splits its body.
 */
export function splitPanes(rect: Rect, sizes: readonly [number, number]): Panes {
  const [first, second] = split(rect, "columns", sizes, 1) as [Rect, Rect];
  return { first, second, edge: first.x + first.columns };
}

/** What a floating box says around its border: its title on the left of the top border, its note on
 * the right, how many of its lines lie past it on each side, and whether it takes the keys. */
export interface FloatingBox {
  title?: string;
  note?: string;
  above?: number;
  below?: number;
  /** Whether the box takes the keys, as Search, the Links list and the `?` box do: its border is heavy
   * and square, and the panes under it give theirs up. Whoever draws such a box says so with
   * `coverPanes`, before the panes under it draw, or drawing this box is an error. `y`'s popup does
   * not, and keeps the rounded corners that say it does not. Defaults to true, so a new box takes the
   * keys unless it says so. */
  keys?: boolean;
}

/**
 * What a floating box's top border carries: the note at its right end, spaced as the border draws it,
 * and the columns its title has left once the box's two borders, the title's own space either side and
 * the note are paid for. A title that says something width-dependent asks for this before it is cut.
 */
export function borderRoom(box: Rect, note: string | undefined): { note: string; title: number } {
  const said = note ? ` ${truncate(note, Math.max(0, box.columns - 6))} ` : "";
  return { note: said, title: Math.max(0, box.columns - widthOf(said) - 6) };
}

/**
 * A floating box over what is already drawn: heavy square corners for the box the keys are in, its
 * title on the left of the top border in the accent tone, its note on the right of it in the muted
 * one, and one scroll mark in the middle of the bottom border saying how many lines lie past the box
 * on each side that has them — both counts in one label, as `scrollMarkWords` words it. A one-cell
 * gap around the box is cleared first — one row above and below it, one column left and right, kept
 * inside `over` — so a frame the page drew under the box never splices with the box's own, and the
 * page past the gap stays drawn. A double-width glyph straddling the gap's outer edge goes too, whole,
 * so no half glyph is left. A box too narrow for both keeps the note whole and cuts the title: the way
 * out and the count never disappear. A box that takes the keys draws heavy, and the panes under it
 * were told so before they drew, with `coverPanes`: drawing one on a frame nothing told is an error,
 * so no box can be added that leaves a pane heavy beneath it.
 */
export function drawFloatingBox(frame: Frame, box: Rect, options: FloatingBox = {}, over: Rect = box): Rect {
  if (options.keys !== false && !covered.has(frame)) {
    throw new Error("this box takes the keys, and the panes under it were never told so: say it with `coverPanes` before they draw");
  }
  const gapLeft = Math.max(over.x, box.x - 1);
  const gapRight = Math.min(over.x + over.columns, box.x + box.columns + 1);
  const gapTop = Math.max(over.y, box.y - 1);
  const gapBottom = Math.min(over.y + over.rows, box.y + box.rows + 1);
  if (gapRight > gapLeft && gapBottom > gapTop) {
    paint(frame, { x: gapLeft, y: gapTop, columns: gapRight - gapLeft, rows: gapBottom - gapTop }, 0);
  }
  const { styles, theme } = frame;
  const room = borderRoom(box, options.note);
  const note = room.note;
  const title = options.title ? truncate(options.title, room.title) : "";
  const inner = drawBox(frame.cells, box, {
    border: options.keys === false ? "rounded" : "heavy",
    style: styles.style(theme.border),
    title: title ? ` ${title} ` : "",
    titleStyle: styles.style(theme.primary),
  });
  // The note sits at the border's right end with a space either side of it, and one cell left for
  // the corner, as the title has on the left.
  if (note && box.columns >= 2) {
    text(frame, box.x + Math.max(1, box.columns - 1 - widthOf(note)), box.y, note, styles.style(theme.muted), box);
  }
  if (inner.columns <= 0 || inner.rows <= 0) return inner;
  // One mark for the box, in the middle of the whole bottom border, carrying both counts when both
  // sides have lines past it: the box says how far its scroll stands in one label, not one mark in
  // each half of its border.
  const sides: ScrollSide[] = [];
  if (options.above) sides.push({ arrow: "↑", count: options.above });
  if (options.below) sides.push({ arrow: "↓", count: options.below });
  const border: Rect = { x: box.x + 1, y: box.y + box.rows - 1, columns: Math.max(0, box.columns - 2), rows: 1 };
  if (sides.length > 0) drawMarkWords(frame, border, scrollMarkWords(sides, border.columns));
  return inner;
}

/** The popup a key's answer raises: a small floating box at the bottom right of the screen's body,
 * titled with what happened and holding the words it has for the owner in `tone`. Words wider than
 * the box wrap onto more inside lines, up to the body's height. It does not take the keys, so its
 * corners stay rounded and the panes keep their focus look while it shows. */
export function drawPopup(frame: Frame, body: Rect, title: string, words: string, tone: Tone = "ok"): void {
  const { styles } = frame;
  const columns = Math.min(Math.max(widthOf(words) + 4, widthOf(title) + 8), body.columns);
  if (columns < 8 || body.rows < 3) return;
  const lines = wrap(words, columns - 4);
  const rows = Math.min(Math.max(lines.length, 1) + 2, body.rows);
  const box: Rect = { x: body.x + body.columns - columns, y: body.y + body.rows - rows, columns, rows };
  const inner = drawFloatingBox(frame, box, { title, keys: false }, body);
  const style = styles.style({ fg: palette().tone[tone] });
  lines.slice(0, rows - 2).forEach((line, at) => {
    text(frame, inner.x + 1, inner.y + at, truncate(line, inner.columns - 2), style, inner);
  });
}

/** A timed notice's popup: `Error` and the failure tone for a failure or refusal, `Notice` and the ok
 * tone otherwise. */
export function drawNotice(frame: Frame, body: Rect, notice: Notice): void {
  const error = notice.kind === "error";
  drawPopup(frame, body, error ? "Error" : "Notice", notice.words, error ? "bad" : "ok");
}

/** The popup `y` raises: the link it copied, in the box every answer raises. */
export function drawCopied(frame: Frame, body: Rect, url: string): void {
  drawPopup(frame, body, "Copied", url);
}

/** A scroll marker's words: how many of the body's lines lie past the row it sits on. */
export function moreLines(count: number): string {
  return `${count} more ${count === 1 ? "line" : "lines"}`;
}

/** One side of a scroll mark: which way the lines it counts lie, and how many of them there are. */
interface ScrollSide {
  arrow: "↑" | "↓";
  count: number;
}

/** A scroll mark's words: ` ↑ 3 more lines ` for a side on its own, and both sides of a box in one
 * label, ` ↑ 3 more lines · ↓ 4 more lines `. A box too narrow for that label says its counts bare —
 * ` ↑ 3 · ↓ 4 ` — so both survive, and is cut only past that; a lone count always survives the cut,
 * since it is the words after it that go. One helper, so no two marks can say the same differently. */
function scrollMarkWords(sides: readonly ScrollSide[], columns: number): string {
  const long = sides.map(({ arrow, count }) => `${arrow} ${moreLines(count)}`).join(" · ");
  const short = sides.map(({ arrow, count }) => `${arrow} ${count}`).join(" · ");
  return ` ${sides.length > 1 && widthOf(long) + 2 > columns ? short : long} `;
}

/** `words` on `row`, centred on it and muted, never starting before `clear`, and cut to the cells
 * left between `clear` and the row's end. */
function drawMarkWords(frame: Frame, row: Rect, words: string, clear: number = row.x): void {
  if (row.columns <= 0) return;
  const x = Math.max(clear, row.x + Math.max(0, Math.floor((row.columns - widthOf(words)) / 2)));
  text(frame, x, row.y, truncate(words, row.x + row.columns - x), frame.styles.style(frame.theme.muted), row);
}

/** A scroll marker, centred over `row` and muted: `↑ 3 more lines`. The Preview puts the lines
 * above its body on the row over it, and the ones below it in the box's bottom border; the Overview
 * puts them on the rules over and under its pane. A box `drawFloatingBox` draws says both of its
 * counts in one label, centred on its whole bottom border, when it has lines past it either way. */
export function drawScrollMark(frame: Frame, row: Rect, arrow: "↑" | "↓", count: number): void {
  drawMarkWords(frame, row, scrollMarkWords([{ arrow, count }], row.columns));
}

/** How the `?` box is scrolled: its top line, the most it has to scroll, and how many lines a key
 * moves. The box sets the last two as it draws, so the keys that follow act on what is on screen. */
export interface HelpView {
  top: number;
  max: number;
  page: number;
}

/** The footer while the `?` box is open: the box's own keys, and nothing of the screen's. */
export const HELP_FOOTER = "Help: ? or esc close";

/** The keys that footer offers, as a Debug comment's footer pane writes them: the words it draws
 * say it in prose, so the set is spelled out here beside them rather than read off them. */
export const HELP_KEYS = "? esc";

/** The box's words at its top right: how it closes. */
const HELP_CLOSE = "? or esc close";

/** The gap between a shortcut and its meaning inside a column, and between the two columns. */
const HELP_GAP = 2;
const HELP_GUTTER = 3;

/** The narrowest meaning the box draws beside a shortcut. Below it a second column would say less
 * than the same width in one column, so the sections stack instead. */
const HELP_MEANING_MIN = 24;

/** One line of the box: a section's heading, one of its keys, or the blank line that sets a group
 * apart from the one before it. */
type HelpLine = { kind: "heading"; name: string } | { kind: "entry"; shortcut: string; meaning: string } | { kind: "blank" };

/** Each section as the lines it draws: the blank line that sets it apart, its heading, its keys. */
function helpBlocks(sections: readonly HelpSection[]): HelpLine[][] {
  return sections.map((section, index) => [
    ...(index === 0 ? [] : [{ kind: "blank" } as const]),
    { kind: "heading", name: section.name } as const,
    ...section.entries.map(([shortcut, meaning]) => ({ kind: "entry", shortcut, meaning }) as const),
  ]);
}

/** The sections in one column, or in two filled top to bottom: a section stays whole in a column,
 * and the split falls where it leaves the two columns closest to the same height. One section is
 * one column: a second would hold nothing. */
function helpColumns(blocks: readonly HelpLine[][], two: boolean): HelpLine[][] {
  if (!two || blocks.length < 2) return [blocks.flat()];
  const half = Math.ceil(blocks.reduce((sum, block) => sum + block.length, 0) / 2);
  const first: HelpLine[] = [];
  let next = 0;
  for (; next < blocks.length; next++) {
    const block = blocks[next]!;
    if (first.length > 0 && first.length + block.length > half) break;
    first.push(...block);
  }
  // The first column starts at the first section, which no blank sets apart; the second starts at a
  // section whose blank would drop its heading a row below the first column's, so it goes.
  const second = blocks.slice(next).flat();
  return [first, second[0]?.kind === "blank" ? second.slice(1) : second];
}

/**
 * The `?` box as it stands over the body: its rect, the key groups as it lays them out — in two
 * columns when it has room for a meaning beside each shortcut in both, one when it has not — and how
 * many lines they are. Null when the body leaves no room for the box at all: under three rows, or
 * under eight columns for its border, its way out and one key. The one answer both the draw and the
 * app's `coverPanes` for it read, so a box too small to draw never dims the panes behind it.
 */
export function helpBox(
  body: Rect,
  title: string,
  sections: readonly HelpSection[],
): { box: Rect; laid: HelpLine[][]; content: number; shortcuts: number } | null {
  const entries = sections.flatMap((section) => section.entries);
  const shortcuts = Math.max(1, ...entries.map(([shortcut]) => widthOf(shortcut)));
  const meanings = Math.max(0, ...entries.map(([, meaning]) => widthOf(meaning)));
  const column = shortcuts + HELP_GAP + meanings;
  // Two columns only when each can keep a meaning of its own, and only when there are two sections
  // to put in them.
  const laid = helpColumns(
    helpBlocks(sections),
    body.columns >= 2 * (shortcuts + HELP_GAP + HELP_MEANING_MIN) + HELP_GUTTER + 2,
  );
  const split = laid.length === 2;
  // The box is as wide as its columns, and never narrower than the title and the way out it carries
  // on its top border; a screen narrower than that cuts the title, not the way out.
  const wanted = Math.max(
    split ? 2 * column + HELP_GUTTER + 2 : column + 2,
    widthOf(title) + widthOf(HELP_CLOSE) + 8,
  );
  const columns = Math.min(wanted, body.columns);
  if (body.rows < 3 || columns < 8) return null;
  const content = Math.max(...laid.map((each) => each.length), 0);
  const rows = Math.min(content + 2, body.rows);
  const box: Rect = {
    x: body.x + Math.max(0, Math.floor((body.columns - columns) / 2)),
    y: body.y + Math.max(0, Math.floor((body.rows - rows) / 2)),
    columns,
    rows,
  };
  return { box, laid, content, shortcuts };
}

/**
 * The keys as a box over the screen's body: `?` opens it, `?` or `escape` closes it. The box says
 * whose keys it holds (`Keys on the Diff`), groups them under the keymap's headings, and flows the
 * groups into two columns when the screen has room for a meaning beside each shortcut in both, one
 * when it does not. A box taller than the body scrolls — `view` says where it stands — so the
 * narrowest terminal still reaches every key.
 */
export function drawHelp(frame: Frame, body: Rect, title: string, sections: readonly HelpSection[], view: HelpView): void {
  const boxed = helpBox(body, title, sections);
  if (boxed === null) return;
  const { box, laid, content, shortcuts } = boxed;
  const { styles, theme } = frame;
  const rows = box.rows;
  const split = laid.length === 2;
  view.page = Math.max(1, rows - 2);
  view.max = Math.max(0, content - (rows - 2));
  if (view.top > view.max) view.top = view.max;
  const inner = drawFloatingBox(frame, box, {
    title,
    note: HELP_CLOSE,
    above: view.top,
    below: Math.max(0, content - view.top - (rows - 2)),
  }, body);
  if (inner.columns < 4 || inner.rows < 1) return;

  const columnWidth = split ? Math.max(0, Math.floor((inner.columns - HELP_GUTTER) / 2)) : inner.columns;
  laid.forEach((lines, index) => {
    const x = inner.x + index * (columnWidth + HELP_GUTTER);
    for (let row = 0; row < inner.rows; row++) {
      const line = lines[view.top + row];
      if (!line) break;
      const at: Rect = { x, y: inner.y + row, columns: columnWidth, rows: 1 };
      if (line.kind === "heading") text(frame, x, at.y, truncate(line.name, columnWidth), styles.style(theme.primary), at);
      else if (line.kind === "entry") {
        text(frame, x, at.y, truncate(line.shortcut, shortcuts), styles.style({ bold: true }), at);
        text(frame, x + shortcuts + HELP_GAP, at.y, truncate(line.meaning, Math.max(0, columnWidth - shortcuts - HELP_GAP)), styles.style(theme.muted), at);
      }
    }
  });
}

/** Applies the keys the `?` box answers when it is taller than the body: `j`/`k` a line, `d`/`u`
 * half a page, `G` the last line. True when it scrolled, false for a key that is not one. */
export function keyHelp(view: HelpView, input: Key): boolean {
  const plain = !input.ctrl && !input.alt;
  if (input.ctrl && input.text === "d") view.top = Math.min(view.max, view.top + view.page);
  else if (input.ctrl && input.text === "u") view.top = Math.max(0, view.top - view.page);
  else if (input.name === "down" || (plain && input.text === "j")) view.top = Math.min(view.max, view.top + 1);
  else if (input.name === "up" || (plain && input.text === "k")) view.top = Math.max(0, view.top - 1);
  else if (plain && input.text === "d") view.top = Math.min(view.max, view.top + view.page);
  else if (plain && input.text === "u") view.top = Math.max(0, view.top - view.page);
  else if (plain && input.text === "G") view.top = view.max;
  else return false;
  return true;
}

/**
 * The corner's words about the data on screen: why it is being fetched, or how old it is. The rate
 * limit comes first because it is the reason nothing newer will arrive for a while.
 */
export function cornerText(status: PollerStatus, oldest: Date | null, reloading: boolean, now: number): string {
  if (status.backedOffUntil) {
    const at = status.backedOffUntil;
    return `GitHub rate limit: resumes ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  }
  if (reloading) return "reloading…";
  if (oldest === null) return "loading…";
  return `fetched ${ago(oldest, now, { seconds: true })}`;
}
