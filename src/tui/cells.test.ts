import { describe, expect, test } from "bun:test";
import type { Line } from "tui";

import { cutCells, cutLeft } from "./cells.ts";

describe("cutCells", () => {
  test("takes the cells it is asked for from where it is told, one cell a character", () => {
    expect(cutCells("abcdef", 2, 3)).toEqual({ text: "cde", from: 2, more: true });
    expect(cutCells("abcdef", 2, 4)).toEqual({ text: "cdef", from: 2, more: false });
    expect(cutCells("abcdef", 0, 6)).toEqual({ text: "abcdef", from: 0, more: false });
    expect(cutCells("abc", 0, 0)).toEqual({ text: "", from: 0, more: true });
  });

  test("drops whole a character the left edge falls inside, and starts after it", () => {
    // 日 takes two cells: an edge at its second cell leaves 本 where the text starts, one cell
    // further right than the column asked for.
    expect(cutCells("日本語", 1, 4)).toEqual({ text: "本語", from: 1, more: false });
    expect(cutCells("a日b", 2, 4)).toEqual({ text: "b", from: 2, more: false });
    // An edge exactly at a character's start keeps it.
    expect(cutCells("a日b", 1, 4)).toEqual({ text: "日b", from: 1, more: false });
  });

  test("stops before a character the right edge falls inside, and says it is left over", () => {
    // Three columns and 本 needs two: the line gives 日 alone and says the rest is left over.
    expect(cutCells("日本語", 0, 3)).toEqual({ text: "日", from: 0, more: true });
    expect(cutCells("a日b", 0, 2)).toEqual({ text: "a", from: 0, more: true });
  });

  test("cuts an emoji on its own edge, two code units at a time", () => {
    // 👍 is two cells in two code units: one column holds neither half of it.
    expect(cutCells("👍👍", 0, 2)).toEqual({ text: "👍", from: 0, more: true });
    expect(cutCells("👍👍", 0, 1)).toEqual({ text: "", from: 0, more: true });
    expect(cutCells("a👍b", 1, 2)).toEqual({ text: "👍", from: 1, more: true });
    expect(cutCells("a👍b", 2, 2)).toEqual({ text: "b", from: 3, more: false });
    // A family is one character of eight code units and two cells: it is dropped whole too.
    expect(cutCells("👨‍👩‍👧x", 1, 2)).toEqual({ text: "x", from: 8, more: false });
  });

  test("gives nothing, and claims nothing left over, when told to start past the end", () => {
    expect(cutCells("abc", 9, 4)).toEqual({ text: "", from: 0, more: false });
    expect(cutCells("", 0, 4)).toEqual({ text: "", from: 0, more: false });
  });

  test("gives nothing when there are no columns to fill", () => {
    expect(cutCells("abc", 0, 0)).toEqual({ text: "", from: 0, more: true });
    expect(cutCells("", 0, 0)).toEqual({ text: "", from: 0, more: false });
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
