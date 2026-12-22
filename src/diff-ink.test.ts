import { expect, test } from "bun:test";

import { parsePatch, type Row } from "./diff.ts";
import { whenHighlighted } from "./highlight.ts";
import { inkFor, tokenisedLines, type Ink } from "./diff-ink.ts";

/** Asks to be told when the highlighter next has something new: false when nothing is loading, so
 * nothing will land. */
const highlighted = (): Promise<boolean> =>
  new Promise((resolve) => {
    if (!whenHighlighted(() => resolve(true))) resolve(false);
  });

/**
 * A hunk of a doc comment: the two context lines open it, a line is removed from it and one is
 * added to it, and the comment closes before the code it documents. The added line is only a
 * comment to a tokeniser that read the block's lines above it.
 */
const PATCH = [
  "@@ -8,6 +8,7 @@",
  " /** the record's docs",
  "  * still the docs",
  "- * an old line of them",
  "+ * a new line of them",
  "+ * and one more",
  "  */",
  " const after = 2;",
].join("\n");

const PATH = "src/record.ts";
const ROWS: Row[] = parsePatch(PATCH);

/** The row whose text is `text`, which the patch read from the fixture. */
const rowOf = (text: string): Row => {
  const row = ROWS.find((each) => each.text === text);
  if (!row) throw new Error(`no row for ${text}`);
  return row;
};

/** The fixture's ink, read as the TUI reads it: a frame that ran out of time reads on in the next
 * one, so the whole hunk is there before a test reads it. */
const inkReady = async (): Promise<Ink> => {
  for (;;) {
    const ink = inkFor(PATH, ROWS);
    if (ink !== null && !ink.pending) return ink;
    // The language is still loading: the draw asks again once it lands. A path nothing highlights,
    // and a language that never loads, have no ink to wait for.
    if (ink === null && !(await highlighted())) throw new Error("no ink, and nothing is loading it");
  }
};

/** The colours a row's tokens took, in order. */
const coloursOf = (ink: Ink, row: Row, side: "old" | "new"): string[] =>
  [...(ink[side].get(row) ?? [])].map((token) => token.light);

test("a hunk is highlighted as a block, so an added line inside a comment is a comment", async () => {
  const ink = await inkReady();

  // Read as a block, the line added inside the comment takes the comment's colour, the one the
  // context lines above it took: a line of its own would have parsed as `*`, `/` and words.
  const comment = new Set(coloursOf(ink, rowOf(" * still the docs"), "new"));
  expect(new Set(coloursOf(ink, rowOf(" * a new line of them"), "new"))).toEqual(comment);
  expect(comment.size).toBe(1);
  // The comment closes `*/` inside the same hunk, so the line after it is code again: more than
  // one colour, none of them the comment's.
  const after = new Set(coloursOf(ink, rowOf("const after = 2;"), "new"));
  expect(after.size).toBeGreaterThan(1);
  expect(after.has([...comment][0]!)).toBe(false);
});

test("an added row is on the new side alone and a removed one on the old side alone", async () => {
  const ink = await inkReady();

  const added = rowOf(" * a new line of them");
  const removed = rowOf(" * an old line of them");
  const context = rowOf(" * still the docs");

  expect(ink.new.has(added)).toBe(true);
  expect(ink.old.has(added)).toBe(false);
  expect(ink.old.has(removed)).toBe(true);
  expect(ink.new.has(removed)).toBe(false);
  expect(ink.old.has(context)).toBe(true);
  expect(ink.new.has(context)).toBe(true);
});

test("every row's tokens put the row's own text back together", async () => {
  const ink = await inkReady();

  for (const side of ["old", "new"] as const) {
    for (const [row, tokens] of ink[side]) {
      expect(tokens.map((token) => token.text).join("")).toBe(row.text);
    }
  }
});

test("a hunk is tokenised once, however many frames ask for it", async () => {
  await inkReady();
  const before = tokenisedLines();
  await inkReady();
  expect(tokenisedLines()).toBe(before);
});

test("a file whose path nothing highlights has no ink", () => {
  expect(inkFor("src/data.unknownext", ROWS)).toBeNull();
});
