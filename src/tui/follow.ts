/** The rows one wheel report moves a view. */
export const WHEEL_ROWS = 3;

/** A view that follows its cursor unless the wheel moved it: `top` is the first line in view. */
export interface Followed {
  top: number;
  /** Rows of the `top` line above the pane, which only the wheel leaves: a line can take several. */
  skip?: number;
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
 * Where this draw puts a view of `count` lines in `height` rows, each as tall as `rowsOf` says:
 * `follow()`, or, while the wheel holds the view, where the wheel left it, kept from the first row to
 * the last page. Answers the first line in view, and leaves in `skip` the rows of it above the pane.
 */
export function followedTop(view: Followed, count: number, height: number, follow: () => number, rowsOf: (index: number) => number = () => 1): number {
  if (!view.held) {
    view.skip = 0;
    return follow();
  }
  let top = Math.max(0, Math.min(view.top, count - 1));
  let skip = count === 0 ? 0 : Math.min(view.skip ?? 0, rowsOf(top) - 1) + (view.wheel ?? 0);
  view.wheel = 0;
  const back = (): void => {
    while (skip < 0 && top > 0) skip += rowsOf(--top);
    skip = Math.max(0, skip);
  };
  back();
  while (top < count - 1 && skip >= rowsOf(top)) skip -= rowsOf(top++);
  // Only a pane of lines is added up, to see whether they reach its last row.
  let rows = 0;
  for (let i = top; i < count && rows < skip + height; i++) rows += rowsOf(i);
  skip -= Math.max(0, skip + height - rows);
  back();
  view.skip = skip;
  return top;
}
