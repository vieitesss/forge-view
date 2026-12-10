// The Diff's code colours: one file's patch highlighted a hunk at a time. `src/highlight.ts` owns
// the highlighter and the tokens; what a row of a patch is drawn with — and which side of the patch
// it is on — is the Diff's own reading of them.

import type { Row } from "../diff.ts";
import { highlight, type Token } from "../highlight.ts";

/** What each row of one file's patch is drawn with, by the side of the patch it is on: a context
 * row faces itself on both, a removal is on the old side alone, an addition on the new one. */
export interface Ink {
  readonly old: ReadonlyMap<Row, readonly Token[]>;
  readonly new: ReadonlyMap<Row, readonly Token[]>;
}

/** The ink built so far, by the rows it was built from and the path they belong to: a view's rows
 * never change, and the entry goes when the view's own array does. */
const built = new WeakMap<readonly Row[], Map<string, Ink>>();

/**
 * `rows` — one file's patch — as the tokens each of its rows is drawn with, or null while the
 * highlighter is still loading, and null for a path nothing highlights.
 *
 * A hunk is highlighted as two blocks of continuous text: the old file's context and removed lines,
 * and the new file's context and added lines. Tokenised line by line, a line that continues a
 * comment or a string the lines above it opened would come out as operators and identifiers; read as
 * a block, it is the comment or the string it is part of, as far as the hunk shows them.
 */
export function inkFor(path: string, rows: readonly Row[]): Ink | null {
  let known = built.get(rows);
  if (known === undefined) {
    known = new Map();
    built.set(rows, known);
  }
  const made = known.get(path);
  if (made !== undefined) return made;
  const ink = build(path, rows);
  if (ink !== null) known.set(path, ink);
  return ink;
}

/** One line of each block into its side's map, in the order the patch holds them. */
function put(rows: readonly Row[], lines: readonly (readonly Token[])[], into: Map<Row, readonly Token[]>): void {
  rows.forEach((row, at) => into.set(row, lines[at] ?? []));
}

/** `rows` highlighted, or null while the highlighter is loading: a hunk's old block and its new one
 * are each asked for as one text. */
function build(path: string, rows: readonly Row[]): Ink | null {
  const old = new Map<Row, readonly Token[]>();
  const fresh = new Map<Row, readonly Token[]>();
  // The rows of each hunk, whose header and "\ No newline" notes carry no code to colour.
  const hunks: Row[][] = [];
  for (const row of rows) {
    if (row.kind === "hunk") hunks.push([]);
    else if (row.kind !== "note") hunks.at(-1)?.push(row);
  }
  for (const hunk of hunks) {
    const olds = hunk.filter((row) => row.kind !== "add");
    const news = hunk.filter((row) => row.kind !== "del");
    const oldLines = olds.length ? highlight(path, "old", olds.map((row) => row.text).join("\n")) : [];
    const newLines = news.length ? highlight(path, "new", news.map((row) => row.text).join("\n")) : [];
    if (oldLines === null || newLines === null) return null;
    put(olds, oldLines, old);
    put(news, newLines, fresh);
  }
  return { old, new: fresh };
}
