// Shared helper for the tests that read a pane's box off the screen: its top and bottom borders,
// wherever the pane stands. The test files import this instead of copying it.

import { expect } from "bun:test";

/** The top and bottom borders of the box drawn `title` on, wherever it stands: the row its top-left
 * corner is on, and the row under it that closes the box on the same column, each cut to the box's
 * own cells so a pane drawn beside it says nothing for it. */
export const bordersOf = (lines: readonly string[], title: string): { top: string; bottom: string } => {
  const top = lines.findIndex((line) => line.includes(title) && /[┌┏]/u.test(line));
  expect(top, `a box titled ${title}`).toBeGreaterThan(-1);
  const line = lines[top]!;
  const named = line.indexOf(title);
  // The box the title is on: the corner it opens with, and the one that closes the same box, so a
  // pane drawn beside it says nothing for it.
  let left = named;
  while (left > 0 && line[left] !== "┌" && line[left] !== "┏") left -= 1;
  let right = named;
  while (right < line.length && line[right] !== "┐" && line[right] !== "┓") right += 1;
  const cut = (row: string): string => row.slice(left, right + 1);
  const bottom = lines.findIndex((row, y) => y > top && (row[left] === "└" || row[left] === "┗"));
  expect(bottom, `the foot of ${title}`).toBeGreaterThan(top);
  return { top: cut(line), bottom: cut(lines[bottom]!) };
};
