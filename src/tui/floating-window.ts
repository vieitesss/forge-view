// The life a floating window over a Screen shares when it lists what one Item has: it opens only
// for an Item with something to list, stays on the Item it was opened on, closes when the keys
// leave that Item or its box has no room, blanks the panes the box covers, and says the footer and
// `?` section it owns while it holds the keys. The Links list and the Labels list answer their own
// keys and draw their own boxes through this one.

import { inset, widthOf, type Frame, type Key, type Rect } from "tui";

import type { Item } from "../github/index.ts";
import { coverPanes } from "./chrome.ts";
import type { PaneSink } from "./encode.ts";
import type { HelpSection, Intent } from "./screen.ts";

/** What a floating window over a Screen takes from the list that owns it. */
export interface FloatingWindowSpec<Boxed> {
  /** Puts the list's own state at its start for `item`: false, opening nothing, when it has
   * nothing to list. */
  begin(item: Item): boolean;
  /** Lays the box out inside the pane's border: null where there is no room for it. */
  layout(inside: Rect, item: Item): Boxed | null;
  /** Draws a box `layout` made, recording its rows when a log is given. */
  draw(frame: Frame, boxed: Boxed, log?: PaneSink): void;
  /** One key while the window holds the keys: `close` closes it for a key that does. */
  key(input: Key, frame: Frame, item: Item, close: () => void): boolean | Intent;
  /** What the footer says while the window holds the keys. */
  footer: string;
  /** The `?` section the window adds while it holds the keys. */
  help: readonly HelpSection[];
}

/** One floating window over a Screen that lists what one Item has. */
export interface FloatingWindow<Boxed> {
  /** Whether the window holds the keys now. */
  isOpen(): boolean;
  /** Opens the window on `item`: false, opening nothing, when the list has nothing for it. */
  open(item: Item): boolean;
  /** Closes a window the keys have left, before they reach it: a screen asks this as it reads a
   * key, and the box asks it again as it draws. */
  sync(stop: Item | null): void;
  /** The box the window draws over `pane`, closed and null where that leaves no room for one. It
   * says the panes under the box are covered, so it is asked before they draw. */
  box(frame: Frame, pane: Rect, stop: Item | null): Boxed | null;
  /** Draws the box, after the panes it stands over have drawn. */
  draw(frame: Frame, boxed: Boxed | null, log?: PaneSink): void;
  /** One key while the window holds the keys. */
  key(input: Key, frame: Frame, item: Item): boolean | Intent;
  /** What the footer says while the window holds the keys, and nothing while it does not. */
  footer(): string | null;
  /** The `?` section the window adds while it holds the keys, and nothing while it does not. */
  help(): readonly HelpSection[];
}

/** The narrowest a floating box draws: under this the page leaves no room for what it lists, so
 * it draws none. */
const LEAST_COLUMNS = 24;

/**
 * The width a floating box takes inside `inside`, the pane's border: wide enough for `label` with
 * `count` on its border and a space around each, and for each of `lines` inside its borders, at
 * least `LEAST_COLUMNS` and never wider than `inside` leaves a margin of two each side. Null where
 * `inside` leaves no room for `LEAST_COLUMNS`.
 */
export function boxColumns(inside: Rect, label: string, count: string, lines: readonly number[]): number | null {
  const content = Math.max(widthOf(` ${label} `) + widthOf(count) + 4, ...lines);
  const columns = Math.min(Math.max(content + 2, LEAST_COLUMNS), Math.max(0, inside.columns - 4));
  return columns < LEAST_COLUMNS ? null : columns;
}

export function createFloatingWindow<Boxed>(spec: FloatingWindowSpec<Boxed>): FloatingWindow<Boxed> {
  let open = false;
  /** The Item the window was opened on: a refresh can move the keys to another row, or take this
   * one off the screen, and the window it holds belongs to that Item and no other. */
  let openedOn: Item | null = null;
  const standsOn = (stop: Item | null): boolean =>
    open && openedOn !== null && stop !== null && stop.repo === openedOn.repo && stop.number === openedOn.number;
  const close = (): void => {
    open = false;
    openedOn = null;
  };
  return {
    isOpen: () => open,
    open(item) {
      if (!spec.begin(item)) return false;
      open = true;
      openedOn = item;
      return true;
    },
    sync(stop) {
      if (open && !standsOn(stop)) close();
    },
    box(frame, pane, stop) {
      if (open && !standsOn(stop)) close();
      const item = standsOn(stop) ? stop : null;
      if (item === null) return null;
      // The box stands inside the pane's border, and no taller than the pane's foot.
      const inside = inset(pane, 1);
      const boxed = spec.layout(inside, item);
      if (boxed === null) {
        close();
        return null;
      }
      coverPanes(frame);
      return boxed;
    },
    draw(frame, boxed, log) {
      if (boxed) spec.draw(frame, boxed, log);
    },
    key(input, frame, item) {
      return spec.key(input, frame, item, close);
    },
    footer: () => (open ? spec.footer : null),
    help: () => (open ? spec.help : []),
  };
}
