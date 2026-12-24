// The label chips an Item's header shows: one row of GitHub's labels in its order, each name on the
// label's own colour with the ink that reads best on it, and a muted `+N` for the labels that did
// not fit. The Item page and the Preview draw through this one row.

import { text, truncate, widthOf, type Color, type Frame, type Rect } from "tui";

import { channelsOf, contrastOf } from "../colour.ts";
import type { Label } from "../github/index.ts";

/** The columns a chip spends on the padding around its name, one space each side. */
export const CHIP_PADDING = 2;

/** The blank column between one chip and the next, or before the `+N` after them. */
const GAP = 1;

/** Black or white ink on a filled chip, whichever reads better on its colour. */
const chipInk = (color: string): Color => {
  const fill = channelsOf(`#${color}`);
  const white = contrastOf([255, 255, 255], fill);
  const black = contrastOf([0, 0, 0], fill);
  return white >= black ? "#ffffff" : "#000000";
};

/** The style a filled chip draws its name with: the label's own colour behind the ink that reads
 * best on it. */
export const chipStyle = (frame: Frame, label: Label): number =>
  frame.styles.style({ fg: chipInk(label.color), bg: `#${label.color}` });

/** What labels fit in `maxWidth`: whole chips from the start, or a cut first chip, and `+N` for the
 * rest. */
interface Fitted {
  /** How many whole chips show from the start. */
  whole: number;
  /** Columns the cut first chip may take, 0 when the first label is not drawn at all. */
  cut: number;
  /** The `+N` for the labels not shown, null when every label fits whole. */
  suffix: string | null;
}

/** The most labels that fit in `maxWidth`, cutting the first only when no whole label fits beside
 * its `+N`, and falling back to `+N` alone when not even a cut chip fits. */
const fit = (labels: readonly Label[], maxWidth: number): Fitted => {
  const count = labels.length;
  const widths = labels.map((label) => widthOf(label.name) + CHIP_PADDING);
  const sum = (upTo: number): number => widths.slice(0, upTo).reduce((total, width) => total + width, 0);
  const full = sum(count) + GAP * Math.max(0, count - 1);
  if (full <= maxWidth) return { whole: count, cut: 0, suffix: null };
  for (let whole = count - 1; whole >= 1; whole -= 1) {
    const suffix = `+${count - whole}`;
    const width = sum(whole) + GAP * (whole - 1) + GAP + widthOf(suffix);
    if (width <= maxWidth) return { whole, cut: 0, suffix };
  }
  const suffix = count > 1 ? `+${count - 1}` : null;
  const room = maxWidth - (suffix === null ? 0 : widthOf(suffix) + GAP);
  if (room >= CHIP_PADDING + 1) return { whole: 0, cut: room, suffix };
  return { whole: 0, cut: 0, suffix: `+${count}` };
};

/**
 * Draws `labels` as one row of filled chips in GitHub's order, in `row`'s rectangle, and returns the
 * row as the Debug comment writes it: the label names joined as the other header rows join their
 * parts.
 */
export function drawLabelRow(frame: Frame, row: Rect, labels: readonly Label[]): string {
  const said = labels.map((label) => label.name).join(" · ");
  if (labels.length === 0 || row.columns <= 0) return said;
  const { styles, theme } = frame;
  const fitted = fit(labels, row.columns);
  let x = row.x;
  if (fitted.cut > 0) {
    const label = labels[0]!;
    const chip = ` ${truncate(label.name, fitted.cut - CHIP_PADDING)} `;
    text(frame, x, row.y, chip, chipStyle(frame, label), row);
    x += widthOf(chip);
    if (fitted.suffix !== null) x += GAP;
  } else {
    for (let i = 0; i < fitted.whole; i += 1) {
      const label = labels[i]!;
      const chip = ` ${label.name} `;
      text(frame, x, row.y, chip, chipStyle(frame, label), row);
      x += widthOf(chip);
      if (i < fitted.whole - 1 || fitted.suffix !== null) x += GAP;
    }
  }
  if (fitted.suffix !== null) {
    text(frame, x, row.y, truncate(fitted.suffix, row.columns), styles.style(theme.muted), row);
  }
  return said;
}
