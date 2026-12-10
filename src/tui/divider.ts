// The edge between the two panes a view splits, and what the mouse and three keys do to it: the
// Item page's Overview and History, and the Diff's tree and patch. Every view maps the edge to its
// own columns — where it draws it, how many columns it may take — and keeps its own setting; the
// press, the drag, the letting go, the four columns the keys step and the share `=` goes back to
// are the same for both, and live here.

import type { Key } from "tui";

/** The width the owner set for the edge, and whether the mouse holds it: from the press on the edge
 * to the letting go. A width of null is the pane's own share, for the one that has a share to go
 * back to. */
export interface Divider {
  width: number | null;
  dragging: boolean;
}

/** What one frame gives the divider: how wide it draws it, and how wide it may draw. */
export interface DividerRoom {
  /** The width the frame draws, already within what the frame has room for. */
  drawn: number;
  /** `width` within what the frame has room for. */
  clamp: (width: number) => number;
}

/** The room, and the frame's column the edge is drawn in: what a press takes hold of. */
export interface DividerEdge extends DividerRoom {
  edge: number;
}

/** Where the divider stands after a key, and whether the key was its to answer: a press off its
 * edge takes nothing, though it ends a drag the mouse had. */
export interface DividerAnswer {
  state: Divider;
  answered: boolean;
}

/** How far `<` and `>` step the divider: four columns, each way. */
export const DIVIDER_STEP = 4;

/**
 * The mouse on the divider's edge: the left button on the edge's own column takes the drag, a drag
 * moves the width with the pointer — from where this frame draws it, so a width the frame had to
 * clamp still moves the whole distance — and letting go ends the drag and remembers where the edge
 * went. Anything else — another button, a drag no press started, a wheel — is not the divider's.
 */
export function dividerMouse(
  held: Divider,
  key: Key,
  at: DividerEdge,
  remember: (width: number | null) => void,
): DividerAnswer | null {
  const mouse = key.mouse;
  if (mouse === undefined || mouse.button !== "left") return null;
  if (mouse.action === "press") {
    const dragging = mouse.x === at.edge;
    return { state: { ...held, dragging }, answered: dragging };
  }
  if (!held.dragging) return null;
  if (mouse.action === "drag") return { state: { ...held, width: at.clamp(at.drawn + mouse.x - at.edge) }, answered: true };
  if (mouse.action === "release") {
    remember(held.width);
    return { state: { ...held, dragging: false }, answered: true };
  }
  return null;
}

/**
 * `<`, `>` and `=` on the divider: four columns either way from what the frame draws, and `=` back
 * to the width the pane calls its default. A default of null is a share the frame works out again
 * at whatever width it draws, so it is kept as null and not as the columns it comes to here. Any
 * other key is not the divider's.
 */
export function dividerKey(
  held: Divider,
  text: string,
  at: DividerRoom,
  fallback: number | null,
  remember: (width: number | null) => void,
): DividerAnswer | null {
  if (text !== "<" && text !== ">" && text !== "=") return null;
  const width =
    text === "="
      ? fallback === null
        ? null
        : at.clamp(fallback)
      : at.clamp(at.drawn + (text === ">" ? DIVIDER_STEP : -DIVIDER_STEP));
  remember(width);
  return { state: { ...held, width }, answered: true };
}
