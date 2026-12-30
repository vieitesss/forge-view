// What every screen that takes the mouse reads of a report: where it landed, which way the wheel
// turned, and the key a second click stands for. What a click or a wheel then does is the screen's.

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
