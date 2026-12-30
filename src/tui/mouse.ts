// What every screen that takes the mouse reads of a report: where it landed, which way the wheel
// turned, whether a press is a second click, and the key that one stands for. What a click or a
// wheel then does is the screen's.

import type { Key, Rect } from "tui";

/** A mouse report, as a key carries it. */
export type Mouse = NonNullable<Key["mouse"]>;

/** Whether `rect` holds the report's cell, `border` cells in from each of its sides. */
export const holds = (rect: Rect, { x, y }: Mouse, border: 0 | 1): boolean =>
  x >= rect.x + border && x < rect.x + rect.columns - border && y >= rect.y + border && y < rect.y + rect.rows - border;

/** Which way one report turns the wheel: -1 up, 1 down, 0 for anything else, a horizontal one
 * included. */
export const wheelTicks = ({ action }: Mouse): -1 | 0 | 1 => (action === "scroll-up" ? -1 : action === "scroll-down" ? 1 : 0);

/** The key `name`, pressed on its own. */
export const keyOf = (name: "enter" | "space"): Key => {
  const typed = name === "space" ? ({ name: "char", text: " " } as const) : ({ name: "enter", text: "" } as const);
  return { ...typed, base: name, event: "press", ctrl: false, alt: false, shift: false, alone: true };
};

/** The second-click rule: a press is a second click on a row when the press before it was on that
 * row and nothing has come between. A row is named by whatever still holds only while it is the
 * same row. */
export interface Clicks {
  /** Takes one report, before anything answers it. A release, or a drag that wobbled, is part of
   * the click before it; anything else ends it. */
  report(report: Mouse): void;
  /** A left press on `row`, after `report`: true for the second click on it, which the press after
   * does not follow; otherwise the press is kept as a first click. */
  press(row: string): boolean;
  /** What the next press follows: a press on `row`, or, at null, nothing. */
  hold(row: string | null): void;
}

export const secondClicks = (): Clicks => {
  let pressed: string | null = null;
  /** What was pressed when the last report landed. */
  let before: string | null = null;
  return {
    report: ({ action }) => {
      before = pressed;
      if (action !== "drag" && action !== "release") pressed = null;
    },
    press: (row) => {
      if (row === before) return true;
      pressed = row;
      return false;
    },
    hold: (row) => {
      pressed = row;
    },
  };
};
