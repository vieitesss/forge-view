import { wheelOffset } from "tui";

/** The rows one wheel report moves a view. */
export const WHEEL_ROWS = 3;

/** A view that follows its cursor unless the wheel moved it: `top` is the first line in view. */
export interface Followed {
  top: number;
  /** Rows the wheel asked for since the last draw. */
  wheel?: number;
  /** Set while the view stays where the wheel left it. */
  held?: boolean;
}

/** Notes `ticks` wheel reports on the view, which the next draw applies: a report never needs to
 * know how tall the pane is. */
export function wheelView(view: Followed, ticks: number): void {
  view.wheel = (view.wheel ?? 0) + ticks * WHEEL_ROWS;
  view.held = true;
}

/** A key moved this view's cursor or changed its rows: the next draw follows the cursor again. */
export function release(view: Followed): void {
  view.held = false;
  view.wheel = 0;
}

/**
 * Where this draw puts a view of `count` one-row lines in `height` rows: `follow()`, or, while the
 * wheel holds the view, where the wheel left it, kept inside the lines.
 */
export function followedTop(view: Followed, count: number, height: number, follow: () => number): number {
  if (!view.held) return follow();
  const rows = view.wheel ?? 0;
  view.wheel = 0;
  return wheelOffset(view.top, rows, height, count, 1);
}
