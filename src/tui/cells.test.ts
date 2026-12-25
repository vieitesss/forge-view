import { describe, expect, test } from "bun:test";
import type { Line } from "tui";

import { cellsWidth, cutCells, cutLeft, cutText, nextWrapRow, tailOf, unitAt, wrapCells } from "./cells.ts";

describe("unitAt", () => {
  test("keeps a joining mark or keycap with the ASCII character before it", () => {
    expect(unitAt("e\u0301x", 0)).toEqual({ at: 0, end: 2, width: 1, space: false, tab: false });
    expect(unitAt("1\uFE0F\u20E3x", 0)).toEqual({ at: 0, end: 3, width: 2, space: false, tab: false });
    // A lone ASCII character still takes its short cut, and so does one before another ASCII char.
    expect(unitAt("e", 0)).toEqual({ at: 0, end: 1, width: 1, space: false, tab: false });
    expect(unitAt("ex", 0)).toEqual({ at: 0, end: 1, width: 1, space: false, tab: false });
  });

  test("keeps a joining mark in its cut and its wrapped row", () => {
    expect(cutCells("abcde\u0301f", 0, 5)).toEqual({ text: "abcde\u0301", at: 0, skip: 0, width: 5, more: true });
    expect(cellsWidth("1\uFE0F\u20E3")).toBe(2);
    expect(nextWrapRow("e\u0301x", 0, 1)).toEqual({ text: "e\u0301", at: 0, next: 2, done: false });
    expect(wrapCells("e\u0301x", 1)).toEqual([
      { text: "e\u0301", at: 0 },
      { text: "x", at: 2 },
    ]);
  });
});

describe("cutCells", () => {
  test("takes the cells it is asked for from where it is told, one cell a character", () => {
    expect(cutCells("abcdef", 2, 3)).toEqual({ text: "cde", at: 2, skip: 0, width: 3, more: true });
    expect(cutCells("abcdef", 2, 4)).toEqual({ text: "cdef", at: 2, skip: 0, width: 4, more: false });
    expect(cutCells("abcdef", 0, 6)).toEqual({ text: "abcdef", at: 0, skip: 0, width: 6, more: false });
    expect(cutCells("abc", 0, 0)).toEqual({ text: "", at: 0, skip: 0, width: 0, more: true });
  });

  test("drops whole a character the left edge falls inside, and starts after it", () => {
    // 日 takes two cells: an edge at its second cell leaves 本 where the text starts, one cell
    // further right than the column asked for.
    expect(cutCells("日本語", 1, 4)).toEqual({ text: "本語", at: 1, skip: 0, width: 4, more: false });
    expect(cutCells("a日b", 2, 4)).toEqual({ text: "b", at: 2, skip: 0, width: 1, more: false });
    // An edge exactly at a character's start keeps it.
    expect(cutCells("a日b", 1, 4)).toEqual({ text: "日b", at: 1, skip: 0, width: 3, more: false });
  });

  test("stops before a character the right edge falls inside, and says it is left over", () => {
    // Three columns and 本 needs two: the line gives 日 alone and says the rest is left over.
    expect(cutCells("日本語", 0, 3)).toEqual({ text: "日", at: 0, skip: 0, width: 2, more: true });
    expect(cutCells("a日b", 0, 2)).toEqual({ text: "a", at: 0, skip: 0, width: 1, more: true });
  });

  test("cuts an emoji on its own edge, two code units at a time", () => {
    // 👍 is two cells in two code units: one column holds neither half of it.
    expect(cutCells("👍👍", 0, 2)).toEqual({ text: "👍", at: 0, skip: 0, width: 2, more: true });
    expect(cutCells("👍👍", 0, 1)).toEqual({ text: "", at: 0, skip: 0, width: 0, more: true });
    expect(cutCells("a👍b", 1, 2)).toEqual({ text: "👍", at: 1, skip: 0, width: 2, more: true });
    expect(cutCells("a👍b", 2, 2)).toEqual({ text: "b", at: 3, skip: 0, width: 1, more: false });
    // A family is one character of eight code units and two cells: it is dropped whole too.
    expect(cutCells("👨‍👩‍👧x", 1, 2)).toEqual({ text: "x", at: 8, skip: 0, width: 1, more: false });
  });

  test("gives nothing, and claims nothing left over, when told to start past the end", () => {
    expect(cutCells("abc", 9, 4)).toEqual({ text: "", at: 0, skip: 0, width: 0, more: false });
    expect(cutCells("", 0, 4)).toEqual({ text: "", at: 0, skip: 0, width: 0, more: false });
  });

  test("gives nothing when there are no columns to fill", () => {
    expect(cutCells("abc", 0, 0)).toEqual({ text: "", at: 0, skip: 0, width: 0, more: true });
    expect(cutCells("", 0, 0)).toEqual({ text: "", at: 0, skip: 0, width: 0, more: false });
  });

  test("takes a tab as four cells and cuts inside it", () => {
    expect(cellsWidth("\tabc")).toBe(7);
    // A cut ending inside the tab keeps the tab's characters and says how many cells it shows.
    expect(cutCells("\tabc", 0, 2)).toEqual({ text: "\t", at: 0, skip: 0, width: 2, more: true });
    expect(cutCells("\tabc", 0, 6)).toEqual({ text: "\tab", at: 0, skip: 0, width: 6, more: true });
    // A cut starting inside the tab skips its leading cells and shows the rest of it.
    expect(cutCells("\tabc", 2, 5)).toEqual({ text: "\tabc", at: 0, skip: 2, width: 5, more: false });
    expect(cutCells("\tabc", 4, 8)).toEqual({ text: "abc", at: 1, skip: 0, width: 3, more: false });
  });

  test("cuts a tab beside a wide character on either edge", () => {
    // The wide character does not fit in the cell the tab leaves at the pane's edge.
    expect(cutCells("\t日", 0, 5)).toEqual({ text: "\t", at: 0, skip: 0, width: 4, more: true });
    expect(cutCells("\t日", 0, 6)).toEqual({ text: "\t日", at: 0, skip: 0, width: 6, more: false });
    // The edge falls inside the tab, and the tab's remaining cells leave room for the wide one or not.
    expect(cutCells("\t日", 2, 4)).toEqual({ text: "\t日", at: 0, skip: 2, width: 4, more: false });
    expect(cutCells("日\ta", 4, 3)).toEqual({ text: "\ta", at: 1, skip: 2, width: 3, more: false });
    expect(cutCells("a\t日b", 2, 3)).toEqual({ text: "\t", at: 1, skip: 1, width: 3, more: true });
  });
});

describe("wrapCells", () => {
  test("wraps at spaces, dropping the break's space and trimming a row's end", () => {
    expect(wrapCells("one two", 5)).toEqual([
      { text: "one", at: 0 },
      { text: "two", at: 4 },
    ]);
    expect(wrapCells("ab  cd", 5)).toEqual([
      { text: "ab", at: 0 },
      { text: "cd", at: 4 },
    ]);
    // A word longer than the row breaks between its characters, and a row keeps the space a break
    // did not drop.
    expect(wrapCells("abcdef", 3)).toEqual([
      { text: "abc", at: 0 },
      { text: "def", at: 3 },
    ]);
    expect(wrapCells("a  b", 2)).toEqual([
      { text: "a ", at: 0 },
      { text: "b", at: 3 },
    ]);
  });

  test("keeps each line of the body and where its rows start in it", () => {
    expect(wrapCells("ab\ncd", 5)).toEqual([
      { text: "ab", at: 0 },
      { text: "cd", at: 3 },
    ]);
    expect(wrapCells("a\n\nb", 5)).toEqual([
      { text: "a", at: 0 },
      { text: "", at: 2 },
      { text: "b", at: 3 },
    ]);
    expect(wrapCells("", 5)).toEqual([]);
  });

  test("takes a tab as four cells, keeps it in its row, and may break after it", () => {
    expect(wrapCells("\tab", 4)).toEqual([
      { text: "\t", at: 0 },
      { text: "ab", at: 1 },
    ]);
    expect(wrapCells("a\tb", 4)).toEqual([
      { text: "a", at: 0 },
      { text: "\t", at: 1 },
      { text: "b", at: 2 },
    ]);
  });

  test("gives the same rows one at a time as laying out the whole line", () => {
    const lines = ["", "one two", "ab  cd", "abcdef", "a  b", "\tab", "a\tb", "a\t日b", "日本語 test"];
    for (const line of lines) {
      for (let columns = 1; columns <= 8; columns++) {
        const whole = wrapCells(line, columns);
        const steps = [];
        let from = 0;
        for (;;) {
          const step = nextWrapRow(line, from, columns);
          steps.push({ text: step.text, at: step.at });
          if (step.done) break;
          from = step.next;
        }
        expect(steps, `${JSON.stringify(line)} at ${columns}`).toEqual(
          line === "" ? [{ text: "", at: 0 }] : whole,
        );
      }
    }
  });

  test("wraps and cuts a tab beside a wide character at every width from 1 to 8", () => {
    const wrapped = [
      [["a", 0], ["\t", 1], ["日", 2], ["b", 3]],
      [["a", 0], ["\t", 1], ["日", 2], ["b", 3]],
      [["a", 0], ["\t", 1], ["日b", 2]],
      [["a", 0], ["\t", 1], ["日b", 2]],
      [["a\t", 0], ["日b", 2]],
      [["a\t", 0], ["日b", 2]],
      [["a\t", 0], ["日b", 2]],
      [["a\t日b", 0]],
    ];
    const cut = [
      { text: "a", at: 0, skip: 0, width: 1, more: true },
      { text: "a\t", at: 0, skip: 0, width: 2, more: true },
      { text: "a\t", at: 0, skip: 0, width: 3, more: true },
      { text: "a\t", at: 0, skip: 0, width: 4, more: true },
      { text: "a\t", at: 0, skip: 0, width: 5, more: true },
      { text: "a\t", at: 0, skip: 0, width: 5, more: true },
      { text: "a\t日", at: 0, skip: 0, width: 7, more: true },
      { text: "a\t日b", at: 0, skip: 0, width: 8, more: false },
    ];
    for (let columns = 1; columns <= 8; columns++) {
      expect(wrapCells("a\t日b", columns).map((row) => [row.text, row.at]), `${columns} columns`).toEqual(wrapped[columns - 1]!);
      expect(cutCells("a\t日b", 0, columns), `${columns} columns`).toEqual(cut[columns - 1]!);
    }
  });
});

describe("cutText", () => {
  test("cuts a tab as the one cell widthOf counts, as a row outside the Diff is cut", () => {
    expect(cutText("a\tbc", 0, 3)).toEqual({ text: "a\tb", at: 0, skip: 0, width: 3, more: true });
    expect(cutText("a\t日b", 0, 4)).toEqual({ text: "a\t日", at: 0, skip: 0, width: 4, more: true });
    expect(cutText("日\ta", 2, 2)).toEqual({ text: "\ta", at: 1, skip: 0, width: 2, more: false });
  });
});

describe("tailOf", () => {
  test("keeps the last cells of a text, one cell a character", () => {
    expect(tailOf("abcdef", 3)).toBe("def");
    expect(tailOf("abcdef", 6)).toBe("abcdef");
    // Nothing fits in no columns, and a text narrower than the ask is kept whole.
    expect(tailOf("abcdef", 0)).toBe("");
    expect(tailOf("abc", 8)).toBe("abc");
    expect(tailOf("", 3)).toBe("");
  });

  test("stops before a wide character the left edge falls inside", () => {
    // 本 would start a cell before the edge: the tail gives 語 alone rather than half of 本.
    expect(tailOf("日本語", 3)).toBe("語");
    expect(tailOf("日本語", 4)).toBe("本語");
    expect(tailOf("a日b", 2)).toBe("b");
  });

  test("cuts an emoji on its own edge, two code units at a time", () => {
    expect(tailOf("👍👍", 3)).toBe("👍");
    expect(tailOf("a👍b", 2)).toBe("b");
    // A family is one character of eight code units and two cells: it is kept or dropped whole.
    expect(tailOf("👨‍👩‍👧x", 2)).toBe("x");
  });
});

describe("cutLeft", () => {
  test("drops the spans wholly left of the cut and keeps the styles of the rest", () => {
    const row: Line = [
      { text: "abc", style: 1 },
      { text: "def", style: 2 },
    ];
    expect(cutLeft(row, 1)).toEqual([
      { text: "bc", style: 1 },
      { text: "def", style: 2 },
    ]);
    expect(cutLeft(row, 3)).toEqual([{ text: "def", style: 2 }]);
    expect(cutLeft(row, 6)).toEqual([]);
    expect(cutLeft(row, 0)).toBe(row);
  });

  test("drops a character the edge falls inside whole, in the span that holds it", () => {
    expect(cutLeft([{ text: "a日本語", style: 1 }], 2)).toEqual([{ text: "本語", style: 1 }]);
  });
});
