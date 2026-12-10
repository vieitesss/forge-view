import { expect, test } from "bun:test";

import { highlight, highlighterBuilds, languageOf, whenHighlighted, type Highlighted } from "./highlight.ts";

/** A promise that settles once the highlighter has landed, whether it already had or not: the draw
 * cannot wait for it, so a test waits instead. */
const highlighted = (): Promise<void> =>
  new Promise((resolve) => {
    if (!whenHighlighted(resolve)) resolve();
  });

/** The colours `#rrggbb` a scheme gave a block, in order. */
const colours = (block: Highlighted, scheme: "light" | "dark"): string[] => block.flatMap((line) => line.map((token) => token[scheme]));

/** A snippet with a comment, a string, a keyword and a number: four things a theme colours apart. */
const SNIPPET = ['// the token colours', 'export const greeting = "hello";', "", "const count = 41 + 1;"];

test("a path's language is its extension's, and nothing else", () => {
  expect(languageOf("src/tui/diff-view.ts")).toBe("typescript");
  expect(languageOf("src/web/styles.CSS")).toBe("css");
  expect(languageOf(".github/workflows/check.yml")).toBe("yaml");
  // A path nothing here knows, a name with no extension, and a dotfile have no language.
  expect(languageOf("src/data.unknownext")).toBeNull();
  expect(languageOf("Makefile")).toBeNull();
  expect(languageOf("src/.gitignore")).toBeNull();
});

test("a TypeScript block comes back as the same text, one colour per scheme", async () => {
  const first = highlight("src/greeting.ts", "new", SNIPPET.join("\n"));
  // Nothing is highlighted before the highlighter is built: the caller draws what it drew before.
  expect(first).toBeNull();

  await highlighted();
  const block = highlight("src/greeting.ts", "new", SNIPPET.join("\n"));

  // Every line's tokens put the line back together, so the draw can place them by their text.
  expect(block?.map((line) => line.map((token) => token.text).join(""))).toEqual(SNIPPET);
  // The two schemes disagree about the keyword, a colour each from the themes Shiki was given.
  for (const scheme of ["light", "dark"] as const) {
    for (const colour of colours(block!, scheme)) expect(colour).toMatch(/^#[0-9a-f]{6}$/i);
  }
  expect(colours(block!, "light")).not.toEqual(colours(block!, "dark"));
});

test("a block is tokenised once, however many frames ask for it", async () => {
  await highlighted();
  const first = highlight("src/repeat.ts", "old", SNIPPET.join("\n"));
  const again = highlight("src/repeat.ts", "old", SNIPPET.join("\n"));

  // The same block is the same tokens, not a second tokenisation of the same text.
  expect(first).toBe(again);
  // The other side is its own block: the key says which file's side the text is.
  expect(highlight("src/repeat.ts", "new", SNIPPET.join("\n"))).not.toBe(first);
});

test("a path nothing highlights has no tokens, and asks Shiki for nothing", () => {
  const before = highlighterBuilds();
  expect(highlight("src/data.unknownext", "new", SNIPPET.join("\n"))).toBeNull();
  expect(highlight("Makefile", "new", "all:\n\ttrue\n")).toBeNull();
  // The path is answered before anything is built: a plain file costs a run nothing at all.
  expect(highlighterBuilds()).toBe(before);
});

test("importing the TUI asks Shiki for nothing", async () => {
  // What a run pays before its first frame: the TUI's modules, imported as `bun src/main.ts` does.
  // (`src/main.ts` itself reads the command line and opens the store as it loads, so a test stops at
  // the front end it starts.)
  const before = highlighterBuilds();
  await import("./tui/app.ts");

  expect(highlighterBuilds()).toBe(before);
});
