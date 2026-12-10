// The website's reading of a patch's colours, one file at a time. `src/tui/diff-ink.ts` owns what a
// row of a patch is drawn with: a hunk read as one block per side, so a line that continues a comment
// or a string above it is coloured as the comment or string it is. A page draws its Diff a file a
// turn, so `inkDiffs` reads one chunk and paints one file a turn: a request behind it waits a turn,
// never the whole Diff.

import type { Row } from "../diff.ts";
import type { ChangedFile } from "../github/index.ts";
import { whenHighlighterReady, type Token } from "../highlight.ts";
import { PIECE, inkFor, type Ink } from "../tui/diff-ink.ts";
import { painted, type Painted } from "./code.ts";
import { rowsOf, startsOpen, turn } from "./diff.ts";

/**
 * What each row of one file's patch is drawn with, by the side of the patch it is on: a context row
 * is on both sides, a removal on the old one alone and an addition on the new one alone.
 */
export interface CodeInk {
  readonly old: ReadonlyMap<Row, readonly Painted[]>;
  readonly new: ReadonlyMap<Row, readonly Painted[]>;
}

/** Files whose ink has been painted, by the ink it was painted from: a page drawn again — the poll
 * of it, a reload — paints nothing twice. Only complete ink is kept: a file still being read is
 * painted again with the rows it has by then. */
const paintedInks = new WeakMap<Ink, CodeInk>();

/** One side's tokens, painted for the markup, one run per colour. */
function paintedRows(rows: ReadonlyMap<Row, readonly Token[]>): ReadonlyMap<Row, readonly Painted[]> {
  return new Map([...rows].map(([row, tokens]) => [row, painted(tokens)]));
}

/**
 * One file's ink, painted for the markup: null while a language is still loading — the page is
 * drawn again once it is there (`coloured` in src/highlight.ts) — and null for a path nothing
 * highlights. What it reads is kept by the rows it read, so a poll of the same page re-reads
 * nothing, and what it painted is kept by that reading, so a page drawn again paints nothing again.
 */
export function inkOf(path: string, rows: readonly Row[]): CodeInk | null {
  const ink = inkFor(path, rows);
  if (ink === null) return null;
  const known = paintedInks.get(ink);
  if (known !== undefined) return known;
  const code = { old: paintedRows(ink.old), new: paintedRows(ink.new) };
  if (!ink.pending) paintedInks.set(ink, code);
  return code;
}

/** How many lines of a file one turn reads: half a frame's chunk, because a turn here is another
 * request's chance at the loop, and a big Diff has two such requests behind it. */
const READ = PIECE / 2;

/**
 * Reads the colours of the files a page will draw, a chunk per turn, before the page is drawn: the
 * files that start folded are left alone, because nobody has opened their code. One turn reads one
 * chunk and paints one file, so a big Diff never holds the event loop for longer than a chunk and
 * the pages behind it are served in the meantime.
 *
 * A file whose language is still loading is waited for rather than skipped: the page is drawn once,
 * so a read that went on without it would leave a page whose first files are coloured and whose last
 * are not, and the same page drawn a moment later would differ from it.
 */
export async function inkDiffs(files: readonly ChangedFile[]): Promise<void> {
  for (const file of files) {
    if (!startsOpen(file) || !file.patch) continue;
    const rows = rowsOf(file.patch);
    let waited = false;
    for (;;) {
      const ink = inkFor(file.path, rows, rows, READ);
      if (ink === null) {
        // Nothing asked twice: a path nothing highlights, and a grammar that broke, stay plain.
        if (waited) break;
        waited = true;
        await whenHighlighterReady();
        continue;
      }
      if (!ink.pending) break;
      await turn();
    }
    // The paint is the page draw's own work too, so it happens here and not in the draw.
    inkOf(file.path, rows);
    await turn();
  }
}
