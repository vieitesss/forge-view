import { expect, test } from "bun:test";
import type { Key, MouseAction, MouseButton } from "tui";

import { dividerKey, dividerMouse } from "./divider.ts";

/** The mouse, as the terminal sends one: a button's press, its drag, or its let-go at a column. */
const mouse = (action: MouseAction, x: number, button: MouseButton = "left"): Key => ({
  name: "mouse",
  text: "",
  base: "",
  event: "press",
  ctrl: false,
  alt: false,
  shift: false,
  alone: true,
  mouse: { action, button, x, y: 1 },
});

/** One frame's side of the divider: it draws the edge at column 40, 30 columns wide, in a page that
 * gives the pane from 10 to 60. */
const AT = { edge: 40, drawn: 30, clamp: (width: number) => Math.max(10, Math.min(60, width)) };

/** A store's side of the divider: every width it was asked to keep, in the order it was asked. */
const keeping = (): { kept: Array<number | null>; remember: (width: number | null) => void } => {
  const kept: Array<number | null> = [];
  return { kept, remember: (width) => void kept.push(width) };
};

test("a press on the edge takes the drag, a drag moves the width, and letting go remembers it", () => {
  const { kept, remember } = keeping();
  const pressed = dividerMouse({ width: 30, dragging: false }, mouse("press", 40), AT, remember);
  expect(pressed).toEqual({ state: { width: 30, dragging: true }, answered: true });

  // A drag three columns right of the edge widens the pane by three.
  const dragged = dividerMouse(pressed!.state, mouse("drag", 43), AT, remember);
  expect(dragged).toEqual({ state: { width: 33, dragging: true }, answered: true });

  // Letting go ends the drag, and remembers the width it came to, and only then.
  expect(dividerMouse(dragged!.state, mouse("release", 43), AT, remember)).toEqual({
    state: { width: 33, dragging: false },
    answered: true,
  });
  expect(kept).toEqual([33]);
});

test("a drag moves from what the frame draws, within the room it has", () => {
  const { remember } = keeping();
  // The width held is 90, which this page has no room for: the drag goes by the 30 the frame draws.
  expect(dividerMouse({ width: 90, dragging: true }, mouse("drag", 45), AT, remember)?.state.width).toBe(35);

  // A drag past the room's edge stops at the widest the frame may draw.
  expect(dividerMouse({ width: 90, dragging: true }, mouse("drag", 90), AT, remember)?.state.width).toBe(60);
});

test("a press off the edge takes nothing, and a drag no press started moves nothing", () => {
  const { kept, remember } = keeping();
  // A press two columns off the edge takes no drag, and ends the one the mouse had.
  expect(dividerMouse({ width: 30, dragging: true }, mouse("press", 38), AT, remember)).toEqual({
    state: { width: 30, dragging: false },
    answered: false,
  });
  // A drag no button holds, a release no drag ends, the wheel and a button that is not the left one
  // are not the divider's: nothing moves and nothing is kept.
  expect(dividerMouse({ width: 30, dragging: false }, mouse("drag", 50), AT, remember)).toBeNull();
  expect(dividerMouse({ width: 30, dragging: false }, mouse("release", 50), AT, remember)).toBeNull();
  expect(dividerMouse({ width: 30, dragging: true }, mouse("scroll-down", 50, "none"), AT, remember)).toBeNull();
  expect(dividerMouse({ width: 30, dragging: true }, mouse("drag", 50, "right"), AT, remember)).toBeNull();
  expect(kept).toEqual([]);
});

test("`<` and `>` step four columns from what the frame draws, and `=` goes back to the share", () => {
  const { kept, remember } = keeping();
  const room = { drawn: 30, clamp: (width: number) => Math.max(10, Math.min(60, width)) };
  // `>` widens by four and `<` narrows by four, from the width the last frame drew.
  expect(dividerKey({ width: 30, dragging: false }, ">", room, null, remember)?.state.width).toBe(34);
  expect(dividerKey({ width: 30, dragging: false }, "<", room, null, remember)?.state.width).toBe(26);

  // The step goes from what the frame draws, not the width held: a width the page clamped still
  // moves the whole four columns, and the step stops at the room's own edges.
  expect(dividerKey({ width: 90, dragging: false }, ">", room, null, remember)?.state.width).toBe(34);
  expect(dividerKey({ width: 90, dragging: false }, ">", { ...room, drawn: 58 }, null, remember)?.state.width).toBe(60);
  expect(dividerKey({ width: 90, dragging: false }, "<", { ...room, drawn: 12 }, null, remember)?.state.width).toBe(10);

  // `=` puts back the share, and a pane with no share of its own gets its default, clamped as a
  // step is. The drag it had is not the key's to end.
  expect(dividerKey({ width: 44, dragging: false }, "=", room, null, remember)?.state).toEqual({ width: null, dragging: false });
  expect(dividerKey({ width: 44, dragging: false }, "=", room, 80, remember)?.state.width).toBe(60);

  // Each of the three is the divider's to answer, and each remembers what it came to.
  expect(kept).toEqual([34, 26, 34, 60, 10, null, 60]);

  // Any other key is not the divider's, and keeps nothing.
  expect(dividerKey({ width: 30, dragging: false }, "x", room, null, remember)).toBeNull();
  expect(kept.length).toBe(7);
});
