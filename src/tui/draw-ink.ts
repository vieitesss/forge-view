// One code line's characters drawn in the colours its tokens give them: the Diff and the Code tab's
// open file both draw their lines through here, plain when they have no tokens.

import { text, type Color, type Frame, type Rect, type StyleInput } from "tui";

import type { Token } from "../highlight.ts";
import { cellsWidth, TAB_MARK, TAB_WIDTH, unitAt, type Cut, type Stretch } from "./cells.ts";
import { palette } from "./palette.ts";

/** The colour a token is drawn in, in the scheme the terminal chose: the highlighter hands back one
 * colour per scheme, and the palette says which the page it draws on is. */
const tokenInk = (token: Token): Color => (palette().scheme === "dark" ? token.dark : token.light) as Color;

/**
 * `slice` of a code line drawn from `x` on, each tab as a dim `TAB_MARK` and three spaces, and each other
 * character with the colour `tokens` gives the characters it covers, over the `base` style the line
 * would be drawn with otherwise. A cut says how many cells its head skips and how many it shows; a
 * wrapped stretch shows all of its own. Tokens cover the text they were made from: anything
 * uncovered keeps the line's ink.
 */
export function drawInked(frame: Frame, x: number, y: number, slice: Cut | Stretch, tokens: readonly Token[] | null, tone: (input: StyleInput) => number, base: StyleInput, muted: StyleInput, clip: Rect): void {
  const { at, text: value } = slice;
  const skip = "skip" in slice ? slice.skip : 0;
  const width = "width" in slice ? slice.width : cellsWidth(value);
  if (value === "" || width <= 0) return;
  const arrow = tone({ ...base, ...muted, fg: muted.fg ?? "default" });
  let tokenAt = 0;
  let tokenStart = 0;
  let tokenEnd = tokens?.[0]?.text.length ?? 0;
  const tokenOf = (source: number): Token | null => {
    if (tokens === null || at < 0) return null;
    while (tokenAt < tokens.length && tokenEnd <= source) {
      tokenStart = tokenEnd;
      tokenAt++;
      tokenEnd = tokenStart + (tokens[tokenAt]?.text.length ?? 0);
    }
    const token = tokens[tokenAt];
    return token !== undefined && tokenStart <= source && source < tokenEnd ? token : null;
  };
  let offset = 0;
  let remaining = width;
  let first = true;
  while (offset < value.length && remaining > 0) {
    const unit = unitAt(value, offset);
    const token = tokenOf(at < 0 ? -1 : at + offset);
    const style = token === null ? tone(base) : tone({ ...base, fg: tokenInk(token) });
    if (unit.tab) {
      const head = first ? skip : 0;
      let show = Math.min(TAB_WIDTH - head, remaining);
      if (show <= 0) break;
      if (head === 0) {
        text(frame, x, y, TAB_MARK, arrow, clip);
        x++;
        show--;
        remaining--;
      }
      if (show > 0) {
        text(frame, x, y, " ".repeat(show), style, clip);
        x += show;
        remaining -= show;
      }
    } else {
      if (unit.width > remaining) break;
      text(frame, x, y, value.slice(offset, unit.end), style, clip);
      x += unit.width;
      remaining -= unit.width;
    }
    offset = unit.end;
    first = false;
  }
}
