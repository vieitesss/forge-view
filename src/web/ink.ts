// The website's reading of a patch's colours, one file at a time. `src/tui/diff-ink.ts` owns what a
// row of a patch is drawn with: a hunk read as one block per side, so a line that continues a comment
// or a string above it is coloured as the comment or string it is. It reads a frame's worth at a time
// because the TUI cannot stall a frame; a page is drawn in one go, so this reads to the end.

import type { Row } from "../diff.ts";
import type { Token } from "../highlight.ts";
import { inkFor } from "../tui/diff-ink.ts";

/**
 * What each row of one file's patch is drawn with, by the side of the patch it is on: a context row
 * is on both sides, a removal on the old one alone and an addition on the new one alone.
 */
export interface CodeInk {
  readonly old: ReadonlyMap<Row, readonly Token[]>;
  readonly new: ReadonlyMap<Row, readonly Token[]>;
}

/**
 * One file's ink, read to the last row: null while a language is still loading — the page is drawn
 * again once it is there (`coloured` in src/highlight.ts) — and null for a path nothing highlights.
 */
export function inkOf(path: string, rows: readonly Row[]): CodeInk | null {
  let ink = inkFor(path, rows);
  while (ink !== null && ink.pending) ink = inkFor(path, rows);
  return ink;
}
