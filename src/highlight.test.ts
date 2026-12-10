import { expect, test } from "bun:test";

import { highlight, highlighterBuilds, fenceLanguage, languageOf, whenHighlighted, type Highlighted } from "./highlight.ts";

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

test("a caller that asks before the highlighter is built is given nothing, not a wait", () => {
  // The first ask of a process, where the draw keeps drawing what it drew before instead of holding
  // the frame. A fresh process, because this one has built the highlighter for the tests above:
  // which file reaches the highlighter first is not this file's to say.
  const highlight = new URL("./highlight.ts", import.meta.url).href;
  const probe = [
    `const { highlight } = await import(${JSON.stringify(highlight)});`,
    'if (highlight("src/greeting.ts", "new", "const count = 1;") !== null) process.exit(1);',
  ].join("\n");
  const child = Bun.spawnSync([process.execPath, "-e", probe], { cwd: import.meta.dir, stderr: "pipe" });
  expect(child.exitCode, child.stderr.toString()).toBe(0);
});

test("a TypeScript block comes back as the same text, one colour per scheme", async () => {
  highlight("src/greeting.ts", "new", SNIPPET.join("\n")); // asks for the language this path is written in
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

test("a block is coloured with the themes GitHub draws today, not the legacy pair", async () => {
  const text = SNIPPET.join("\n");
  highlight("src/scheme.ts", "new", text); // asks for the language this path is written in
  await highlighted();
  const block = highlight("src/scheme.ts", "new", text)!;
  /** The colour one scheme gives the token holding `word`. */
  const colourOf = (word: string, scheme: "light" | "dark"): string =>
    block.flatMap((line) => line).find((token) => token.text.includes(word))![scheme];

  // github-dark-default's comment grey, where the legacy theme's #6a737d reads 3.24:1 on the added
  // band; github-light-default's keyword, where the legacy #d73a49 read 4.33:1.
  expect(colourOf("//", "dark")).toBe("#8B949E");
  expect(colourOf("export", "light")).toBe("#CF222E");
});

test("a fence's word names the language a body's block is written in", () => {
  // A fence writes an extension (`ts`, `yml`) or the language's name in full (`typescript`, `go`).
  expect(fenceLanguage("ts")).toBe("typescript");
  expect(fenceLanguage("typescript")).toBe("typescript");
  expect(fenceLanguage("go")).toBe("go");
  expect(fenceLanguage("yml")).toBe("yaml");
  // A fence's info string says more than its language, and the language is its first word.
  expect(fenceLanguage("ts title=\"src/count.ts\"")).toBe("typescript");
  // A fence that names no language, and one nothing here highlights, have none.
  expect(fenceLanguage("")).toBeNull();
  expect(fenceLanguage("text")).toBeNull();
  expect(fenceLanguage("console")).toBeNull();
});

test("importing the TUI loads no module under shiki", () => {
  // What a run pays before its first frame: the TUI's modules, imported as `bun src/main.ts` does.
  // (`src/main.ts` itself reads the command line and opens the store as it loads, so a test stops at
  // the front end it starts.) A fresh process, because this one has built the highlighter for the
  // tests above: what says the TUI reaches no Shiki is what its loader loaded, not what it built.
  const app = new URL("./tui/app.ts", import.meta.url).href;
  const probe = [
    `await import(${JSON.stringify(app)});`,
    'const loaded = Object.keys(require.cache).filter((path) => path.includes("/shiki@") || path.includes("/@shikijs/"));',
    'if (loaded.length) { console.error(loaded.join("\\n")); process.exit(1); }',
  ].join("\n");
  const child = Bun.spawnSync([process.execPath, "-e", probe], { cwd: import.meta.dir, stderr: "pipe" });
  expect(child.exitCode, child.stderr.toString()).toBe(0);
});
