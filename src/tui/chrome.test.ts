import { expect, test } from "bun:test";
import { widthOf } from "tui";

import { commonHints, footerHints } from "./chrome.ts";

/** Home's own keys, as src/tui/home.ts words them: the entries a footer gives way on first. */
const OWN = "j/k move · enter open · p unpin · r repository";

/** A footer's words: the screen's own entries, then the tail every screen carries. */
const footer = (columns: number, own = OWN): string => footerHints(own, commonHints("q quit"), columns);

test("the tail gives way at its front below 48 columns: ? help and the way out survive every width", () => {
  for (const columns of [30, 40, 47]) {
    const words = footer(columns);
    // The help and the way out are the last two words, however narrow the footer is.
    expect(words.endsWith("? help · q quit")).toBe(true);
    expect(widthOf(words)).toBeLessThanOrEqual(columns);
  }

  // At 40 columns the tail keeps `/ search` and `R reload` before them, and no own entry fits.
  expect(footer(40)).toBe("R reload · / search · ? help · q quit");
  // At 30 the tail's `/ search` still fits, and nothing of the screen's own does.
  expect(footer(30)).toBe("/ search · ? help · q quit");
});
