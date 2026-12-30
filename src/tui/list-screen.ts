// The skeleton every list screen is: the row the keys are on, the first line of the list on screen,
// the keys every list answers the same way, and the Preview that stands beside the list. Home and the
// Repository view keep what their rows are — sections one, tabs the other — and hand them here as a
// spec, so the bookkeeping and the keys are written once. How one Item row draws is item-list.ts's,
// how far a `d` goes is page.ts's, and what stands beside the list is the screen's.

import { type Frame, type Key, type Rect } from "tui";

import type { Store } from "../store/index.ts";
import { drawPane, splitPanes } from "./chrome.ts";
import { gChord } from "./chord.ts";
import type { PaneSink } from "./encode.ts";
import { WHEEL_ROWS } from "./follow.ts";
import { clampListTop, type ItemRow } from "./item-list.ts";
import { holds, keyOf, wheelTicks, type Mouse } from "./mouse.ts";
import { movedTo, pageOf } from "./page.ts";
import { PREVIEW_MIN_COLUMNS, keyPreview, type PreviewView } from "./preview.ts";
import type { HelpEntry, Intent, ItemOpener } from "./screen.ts";
import { keepWrap, wrapOf } from "./wrap.ts";

/** How many rows an Item takes in every list: its number and title, then its author and age. */
export const ITEM_ROWS = 2;

/**
 * What a screen tells the skeleton about its rows: everything the skeleton cannot know. What the rows
 * are, and how each one draws, is the screen's; where they sit, what the keys do to them and the
 * Preview beside them is the skeleton's.
 */
export interface ListSpec<T> {
  /** How many lines a row takes in a list `columns` wide: two for an Item, more when it wraps. */
  height(row: T, columns: number): number;
  /** Whether the keys stop on a row: one drawn and scrolled past, never focused. */
  stop(row: T): boolean;
  /** What a stop is, whatever place a refresh gives it: a click finds the stop it pointed at by
   * this, and a second click answers only while every stop is still where it was. */
  id(row: T): string;
  /** The stop the keys open on, and the one `gg` goes to, as an index into the stops. */
  start(stops: readonly T[]): number;
  /** The stop `G` goes to, as an index into the stops. */
  end(stops: readonly T[]): number;
  /** Draws one row at `y`, `focused` when the keys are on it, recording its lines to `log` when the
   * screen is writing a Debug comment. */
  draw(row: T, frame: Frame, box: Rect, y: number, focused: boolean, now: number, log?: PaneSink): void;
  /** Draws what stands beside the list in `box`: the Preview of the stop the keys are on, scrolled
   * where the skeleton's keys left it, its box heavy while the keys are in it. Says whether that
   * Preview takes the keys: an Item's does, even when its body fits; a repository's summary does not.
   * Records what it drew to `log` for a Debug comment. */
  beside(frame: Frame, box: Rect, stop: T | null, now: number, view: PreviewView, focused: boolean, log?: PaneSink): boolean;
  /** Whether `tab` moves the keys between the list and the Preview beside it. A screen whose `tab`
   * does something else leaves it out. A Preview that `beside` says takes no keys keeps `tab` in
   * the list while it is drawn. */
  tabFocus?: boolean;
  /** What a screen's own keys make of the key that follows a lone `g` — the Repository view's `gp`
   * and `gi` — asked before the list's own keys see it. `gg` is the skeleton's, and a screen
   * without chords of its own leaves this out. */
  second?(key: Key): Intent | true | false;
}

/** The body's two columns: the list, and the Preview beside it, or null when the body is too narrow
 * to hold one. */
export interface ListColumns {
  list: Rect;
  preview: Rect | null;
}

/** Whether a list `columns` wide has the room a Preview needs beside it: the same width the footer
 * offers the Preview's keys by. */
const drawsPreview = (columns: number): boolean => columns >= PREVIEW_MIN_COLUMNS;

/** Splits a screen's body into the list and the Preview beside it, one blank column apart, so the
 * list's rules end short of the Preview's box. */
export function listColumns(body: Rect): ListColumns {
  if (!drawsPreview(body.columns)) return { list: body, preview: null };
  const { first: list, second: preview } = splitPanes(body, [-55, -45]);
  return { list, preview };
}

/** What the list's own keys reach past it: the browser `o` opens, the Item page `enter` pushes, and
 * the store that keeps the Preview's wrap choice, which `w` writes for the Overview to read. */
export interface ListDeps {
  open: (url: string) => void;
  item: ItemOpener;
  store: Pick<Store, "setting" | "putSetting">;
}

/** Where the keys are: the stop they are on, and its place among the stops. */
export interface ListFocus<T> {
  /** The stop the keys are on, or null when the rows have none to stop on. */
  stop: T | null;
  /** Where that stop sits among the stops, zero when there are none. */
  at: number;
}

/** The pane a list screen's keys are in: the list's rows, or the Preview that stands beside them. */
export type PaneFocus = "list" | "preview";

/** What a list screen's footer says `tab` does, or null when it moves nothing: only a Preview drawn
 * beside the list that takes the keys offers it, and it names the pane the keys move to. */
export const tabHint = (takesKeys: boolean, focus: PaneFocus): string | null =>
  takesKeys ? (focus === "preview" ? "tab list" : "tab preview") : null;

/** A list screen: where its rows sit, what the keys do to them, and where the Preview beside them is
 * scrolled. The screen passes its rows in, because a keystroke acts on what the store holds now. */
export interface ListScreen<T> {
  /** Draws the rows, under `title` on the list's top border, and the Preview of the stop the keys
   * are on, inside the body's columns. What it drew is recorded to `log`, for a Debug comment: the
   * list's box and scroll here, its rows by the screen that draws them, and the Preview's part in
   * src/tui/preview.ts. */
  draw(frame: Frame, columns: ListColumns, rows: readonly T[], now: number, title: string, log?: PaneSink): void;
  /**
   * Applies the keys every list answers the same way: the arrows and `j`/`k` one stop, `d`/`u` and
   * their ctrl twins half a page, `gg`/`G` the ends, the Preview's own keys, `o` and `y` on the focused
   * Item, and `enter`/`l` opening its page. With the keys in the Preview, the list keys scroll its
   * body instead, a line where an Item was, and `tab` moves them between the two panes in a screen
   * that opts in — only into a Preview that takes the keys, and always back out. Says what it did, or false
   * when the key is not one of them, or no Item is focused to open.
   */
  key(input: Key, frame: Frame, rows: readonly T[], focused: ItemRow | null): Intent | true | false;
  /** Applies a mouse report to what the last draw put on screen, wherever the keys are: the wheel
   * over the list moves the cursor a stop, stopping at the ends, and over the Preview scrolls it;
   * a left click moves the keys to the pane under it, and the cursor to a stop it lands on. Says
   * whether it did anything, and on a second click on a stop the key the screen then answers. */
  mouse(input: Key, rows: readonly T[]): boolean | Key;
  /** Forgets the first click a second one would follow: on a key. */
  forgetMouse(): void;
  /** What the `?` says of the mouse. */
  mouseHelp(): readonly HelpEntry[];
  /** The stop the keys are on now, and where it sits among the rows' stops. */
  focusedStop(rows: readonly T[]): ListFocus<T>;
  /** The pane the keys are in: the list's rows, or the Preview beside them. */
  focus(): PaneFocus;
  /** Puts the keys on a stop, leaving the list where it is scrolled, and a Preview at its own top. */
  move(to: number): void;
  /** Puts the keys on the stop the list opens on, and the list back to its top: another list's rows
   * have another first Item. */
  reset(): void;
  /** Whether the last draw put a Preview beside the list: the footer says its keys only then. */
  previewDrawn(): boolean;
}

export function createListScreen<T>(spec: ListSpec<T>, deps: ListDeps): ListScreen<T> {
  /** Where the Preview is scrolled, and how far it can go; and whether its code wraps, as the store
   * the Overview shares the choice with last left it. */
  const view: PreviewView = { top: 0, max: 0, page: 5, wrap: wrapOf(deps.store), left: 0, leftmost: 0 };
  /** The stop the keys are on, as an index into the stops; null until a key moves them, so the screen
   * opens on the stop its spec names. */
  let focus: number | null = null;
  /** The first line of the list on screen, in lines from the top of the list. */
  let top = 0;
  /** How many stops `d`/`u` move through: half a page, as the last draw found it. */
  let page = 5;
  /** The last stop's index, as the rows on hand left it: what moving the keys clamps against. */
  let last = 0;
  /** A `g` that a second `g` makes `gg`. */
  const chord = gChord();
  /** Whether the last draw put a Preview beside the list. */
  let besideDrawn = false;
  /** Where the last draw put the list and the Preview, which are what the owner points at. */
  let drawnAt: ListColumns | null = null;
  /** The screen lines of the stops the last draw put in the list, by what each stop is. */
  let lines: { y: number; height: number; id: string }[] = [];
  /** The stop the previous click was on, among where every stop was, while nothing has come
   * between. */
  let pressed: string | null = null;
  /** Whether the Preview the last draw put beside the list takes the keys. */
  let besideTakesKeys = false;
  /** The pane the keys are in: the list's rows until a screen that opts in presses `tab`. */
  let where: PaneFocus = "list";

  /** The rows the keys stop on, top to bottom, in the order they are drawn. */
  const stopsOf = (rows: readonly T[]): T[] => rows.filter((row) => spec.stop(row));

  /** The stop the keys are on, kept inside the stops on hand: the one a key last moved them to, or
   * the one the screen opens on until then. */
  function indexOf(stops: readonly T[]): number {
    last = Math.max(0, stops.length - 1);
    if (focus === null) return Math.max(0, Math.min(last, spec.start(stops)));
    focus = Math.min(Math.max(0, focus), last);
    return focus;
  }

  /** Reads the wrap the store keeps, the choice's one owner: a `w` in a screen pushed over this one
   * reaches this Preview when the keys come back, and code stepped sideways goes back to its columns
   * when the choice turns. */
  function syncWrap(): void {
    const wrap = wrapOf(deps.store);
    if (wrap === view.wrap) return;
    view.wrap = wrap;
    view.left = 0;
  }

  function draw(frame: Frame, columns: ListColumns, rows: readonly T[], now: number, title: string, log?: PaneSink): void {
    syncWrap();
    // The list is a pane of its own, named for what its rows are, and heavy while they have the keys,
    // which every list screen gives them until one that opts in presses `tab`. The Preview beside it
    // draws its own box, titled, and heavy while the keys are in it.
    if (!columns.preview) where = "list";
    // Its content starts right under the border and two cells in, where an Item's rows put their
    // state icon (src/tui/item-list.ts).
    log?.open("list", columns.list, { bd: "s", in: [0, 0, 0, 2], t: title });
    const list = drawPane(frame, columns.list, { title, focused: where === "list" });
    const stops = stopsOf(rows);
    const focus = indexOf(stops);
    page = pageOf(list.rows, ITEM_ROWS);

    // Where the focused row sits in the list, in lines from its top, so the list can scroll to it,
    // and how many lines it takes, so it shows whole.
    const heights = rows.map((row) => spec.height(row, list.columns));
    let at = 0;
    let seen = -1;
    let focusedAt = 0;
    let focusHeight = 1;
    rows.forEach((row, index) => {
      if (spec.stop(row) && ++seen === focus) {
        focusedAt = at;
        focusHeight = heights[index]!;
      }
      at += heights[index]!;
    });
    top = clampListTop({ top, rows: list.rows, total: at }, focusedAt, focusHeight);
    // The keys' row, in rows from the list's first, and the first row on screen.
    log?.at({ cur: focusedAt, sc: top });

    at = 0;
    seen = -1;
    lines = [];
    rows.forEach((row, index) => {
      if (spec.stop(row)) lines.push({ y: list.y + at - top, height: heights[index]!, id: spec.id(row) });
      const focused = spec.stop(row) && ++seen === focus;
      spec.draw(row, frame, list, list.y + at - top, focused, now, log);
      at += heights[index]!;
    });

    drawnAt = columns;
    besideDrawn = columns.preview !== null;
    besideTakesKeys = columns.preview !== null && spec.beside(frame, columns.preview, stops[focus] ?? null, now, view, where === "preview", log);
  }

  function key(input: Key, frame: Frame, rows: readonly T[], focused: ItemRow | null): Intent | true | false {
    syncWrap();
    const stops = stopsOf(rows);
    const here = indexOf(stops);
    const plain = !input.ctrl && !input.alt;
    // A paste is text, not keys: the keys that reach past the screen need a keystroke of its own.
    const alone = input.alone;

    // `tab` moves the keys between the list and the Preview, in a screen that opts in. A draw that
    // puts no Preview beside the list is what keeps the keys here: the keys never sit in a pane the
    // terminal is too narrow to show. A Preview that takes no keys — a repository's summary —
    // keeps them here too, so `tab` into one leaves the keys in the list; out of one it still
    // brings them back, because that is the way out of a Preview a refresh emptied. An Item's
    // Preview takes them even when its body fits: the footer offers `tab` on every Item.
    if (spec.tabFocus && input.name === "tab") {
      if (where === "preview" || besideTakesKeys) where = where === "list" ? "preview" : "list";
      chord.forget();
      return true;
    }

    // The keys every list answers: one Item, half a page, and the ends.
    const moved = (to: number): true => {
      move(to);
      return true;
    };
    // With the keys in the Preview, those same keys scroll its body, a line where an Item was.
    const scroll = (to: number): true => {
      view.top = Math.max(0, Math.min(view.max, to));
      return true;
    };
    const preview = where === "preview";
    // A held `g` waits for its second, and anything else forgets it: the second is the list's start.
    const answer = chord.feed(input);
    if (answer === "held") return true;
    if (answer === "gg") return preview ? scroll(0) : moved(spec.start(stops));
    // The key that followed a lone `g` is the screen's own to answer where it has a chord — `gp` and
    // `gi` on the Repository view — before the list's keys see it, as the page's `go`/`gh`/`gd` are.
    if (answer === "second" && spec.second !== undefined) {
      const own = spec.second(input);
      if (own !== false) return own;
    }
    const to = movedTo(preview ? view.top : here, preview ? view.page : page, input, preview ? view.max : last);
    if (to === "last") return preview ? scroll(view.max) : moved(spec.end(stops));
    if (to !== null) return preview ? scroll(to) : moved(to);
    // The Preview answers its own keys only where it is drawn: a body too narrow to hold one offers
    // none of them, and `w` there would turn a choice nobody sees. A frame splits into its body row
    // by row, so the frame's width is the body's.
    if (drawsPreview(frame.rect.columns) && keyPreview(view, input, where === "preview", (wrap) => keepWrap(deps.store, wrap))) return true;
    // `o` opens the focused Item on GitHub and `y` copies its link: a keystroke of its own, on an Item.
    if (plain && alone && focused) {
      const url = focused.item.url;
      if (input.text === "o") {
        deps.open(url);
        return true;
      }
      if (input.text === "y") {
        // The app raises the popup and retires it on its redraw tick: the list keeps no state for it.
        frame.copy(url);
        return { kind: "copied", url };
      }
    }
    // `enter` and `l` open the focused Item's page: a screen with more to open checks that first.
    if (input.name === "enter" || (plain && input.text === "l" && alone)) {
      if (!focused) return false;
      return { kind: "push", screen: deps.item(focused.item.repo, focused.item.number) };
    }
    return false;
  }

  function wheel(report: Mouse, ticks: -1 | 1, rows: readonly T[]): boolean {
    if (drawnAt === null) return false;
    if (holds(drawnAt.list, report, 1)) {
      const here = indexOf(stopsOf(rows));
      const to = Math.max(0, Math.min(last, here + ticks));
      // At an end nothing moves, so the Preview stays scrolled where it is.
      if (to !== here) move(to);
      return true;
    }
    if (drawnAt.preview === null || !holds(drawnAt.preview, report, 1)) return false;
    view.top = Math.max(0, Math.min(view.max, view.top + ticks * WHEEL_ROWS));
    return true;
  }

  /** A left press: on the Preview that takes keys, they move there; in the list's box they move to
   * it, and the cursor to the stop on that line, if there is one. */
  function click(report: Mouse, rows: readonly T[], before: string | null): boolean | Key {
    if (drawnAt === null) return false;
    const onPreview = drawnAt.preview !== null && besideTakesKeys && holds(drawnAt.preview, report, 0);
    if (!onPreview && !holds(drawnAt.list, report, 0)) return false;
    chord.forget();
    if (onPreview) {
      if (spec.tabFocus) where = "preview";
      return true;
    }
    where = "list";
    const line = holds(drawnAt.list, report, 1) ? lines.find(({ y, height }) => report.y >= y && report.y < y + height) : undefined;
    const ids = stopsOf(rows).map((row) => spec.id(row));
    const index = line === undefined ? -1 : ids.indexOf(line.id);
    if (index === -1) return true;
    if (index !== indexOf(stopsOf(rows))) move(index);
    const clicked = JSON.stringify([index, ids]);
    if (clicked === before) return keyOf("enter");
    pressed = clicked;
    return true;
  }

  function mouse(input: Key, rows: readonly T[]): boolean | Key {
    const report = input.mouse;
    if (report === undefined) return false;
    const before = pressed;
    // A release, or a drag that wobbled, is part of the click before it.
    if (report.action !== "drag" && report.action !== "release") pressed = null;
    const ticks = wheelTicks(report);
    if (ticks !== 0) return wheel(report, ticks, rows);
    return report.action === "press" && report.button === "left" ? click(report, rows, before) : false;
  }

  function focusedStop(rows: readonly T[]): ListFocus<T> {
    const stops = stopsOf(rows);
    const at = indexOf(stops);
    return { stop: stops[at] ?? null, at };
  }

  function move(to: number): void {
    focus = Math.max(0, Math.min(last, to));
    chord.forget();
    // Another Item's Preview starts at its own top, and its code where it starts.
    view.top = 0;
    view.left = 0;
  }

  function reset(): void {
    focus = 0;
    top = 0;
    chord.forget();
    view.top = 0;
    view.left = 0;
    where = "list";
  }

  return {
    draw,
    key,
    mouse,
    forgetMouse: () => void (pressed = null),
    mouseHelp: () => [
      ["wheel", besideDrawn ? "move the cursor, scroll the Preview" : "move the cursor"],
      ["click", "pick a row; again: open it"],
    ],
    focusedStop,
    focus: () => where,
    move,
    reset,
    previewDrawn: () => besideDrawn,
  };
}
