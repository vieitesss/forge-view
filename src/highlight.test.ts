import { expect, test } from "bun:test";

import { fenceLanguage, highlightChunk, highlightFence, highlighterBuilds, languageOf, whenHighlighted, type Highlighted } from "./highlight.ts";

/** A promise that settles once the highlighter has landed, whether it already had or not: the draw
 * cannot wait for it, so a test waits instead. */
const highlighted = (): Promise<void> =>
  new Promise((resolve) => {
    if (!whenHighlighted(resolve)) resolve();
  });

/** What `read` answers once the language it asks for has landed. */
const ready = async <T>(read: () => T | null): Promise<T> => {
  const now = read();
  if (now !== null) return now;
  await highlighted();
  return read()!;
};

/** `text` as the Diff reads a piece of `path` from the grammar's start. */
const chunkOf = async (path: string, text: string): Promise<Highlighted> => (await ready(() => highlightChunk(path, text, null))).tokens;

/** The colours `#rrggbb` a scheme gave a block, in order. */
const colours = (block: Highlighted, scheme: "light" | "dark"): string[] => block.flatMap((line) => line.map((token) => token[scheme]));

/** A snippet with a comment, a string, a keyword and a number: four things a theme colours apart. */
const SNIPPET = ['// the token colours', 'export const greeting = "hello";', "", "const count = 41 + 1;"];

test("a path's language is its extension's, and nothing else", () => {
  expect(languageOf("src/tui/diff-view.ts")).toBe("typescript");
  expect(languageOf("src/styles.CSS")).toBe("css");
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
    `const { highlightChunk, highlightFence } = await import(${JSON.stringify(highlight)});`,
    'if (highlightChunk("src/greeting.ts", "const count = 1;", null) !== null) process.exit(1);',
    'if (highlightFence("ts", "const count = 1;") !== null) process.exit(2);',
  ].join("\n");
  const child = Bun.spawnSync([process.execPath, "-e", probe], { cwd: import.meta.dir, stderr: "pipe" });
  expect(child.exitCode, child.stderr.toString()).toBe(0);
});

test("a TypeScript block comes back as the same text, one colour per scheme", async () => {
  const block = await chunkOf("src/greeting.ts", SNIPPET.join("\n"));

  // Every line's tokens put the line back together, so the draw can place them by their text.
  expect(block.map((line) => line.map((token) => token.text).join(""))).toEqual(SNIPPET);
  // The two schemes disagree about the keyword, a colour each from the themes Shiki was given.
  for (const scheme of ["light", "dark"] as const) {
    for (const colour of colours(block, scheme)) expect(colour).toMatch(/^#[0-9a-f]{6}$/i);
  }
  expect(colours(block, "light")).not.toEqual(colours(block, "dark"));
});

test("Blood, whose grammar is this repository's own copy, is coloured in a file and in a fence", async () => {
  const text = ['/// Greets.', 'pub fn greet(name: str) -> str {', '  "hello ${name}"', "}"].join("\n");
  const block = await chunkOf("src/greet.blood", text);

  expect(block.map((line) => line.map((token) => token.text).join("")).join("\n")).toBe(text);
  // The comment, the keyword, the function's name and the string each have a colour of their own.
  const colourOf = (word: string): string => block.flat().find((token) => token.text.includes(word))!.light;
  expect(new Set(["Greets", "fn", "greet", "hello"].map(colourOf)).size).toBe(4);
  expect(await ready(() => highlightFence("blood", text))).toEqual(block);
});

test("a fenced block is tokenised once, however many frames ask for it", async () => {
  const text = SNIPPET.join("\n");
  const first = await ready(() => highlightFence("ts", text));

  // The same block is the same tokens, not a second tokenisation of the same text.
  expect(highlightFence("ts", text)).toBe(first);
  // The same text under another fence is its own block: the key says which language it is read in.
  const python = await ready(() => highlightFence("python", text));
  expect(colours(python, "light")).not.toEqual(colours(first, "light"));
});

test("a path nothing highlights has no tokens, and asks Shiki for nothing", () => {
  const before = highlighterBuilds();
  expect(highlightChunk("src/data.unknownext", SNIPPET.join("\n"), null)).toBeNull();
  expect(highlightChunk("Makefile", "all:\n\ttrue\n", null)).toBeNull();
  expect(highlightFence("console", "$ true")).toBeNull();
  // The path is answered before anything is built: a plain file costs a run nothing at all.
  expect(highlighterBuilds()).toBe(before);
});

test("a block is coloured with the themes GitHub draws today, not the legacy pair", async () => {
  const block = await chunkOf("src/scheme.ts", SNIPPET.join("\n"));
  /** The colour one scheme gives the token holding `word`. */
  const colourOf = (word: string, scheme: "light" | "dark"): string =>
    block.flatMap((line) => line).find((token) => token.text.includes(word))![scheme];

  // github-dark-default's comment grey, where the legacy theme's #6a737d reads 3.24:1 on the added
  // band; github-light-default's keyword, where the legacy #d73a49 read 4.33:1.
  expect(colourOf("//", "dark")).toBe("#8B949E");
  expect(colourOf("export", "light")).toBe("#CF222E");
});

test("a line too long to read comes back plain, and the lines around it keep their colours", async () => {
  // A minified bundle on one line, the shape a build puts in a Diff: 200 kB, and past the length a
  // line is read for colours at all. Read, it holds the only thread there is for tens of seconds —
  // every frame and every request behind it waits that long — so it is not read: its line has no
  // tokens, and the draw keeps it in the code's own colour.
  const minified = "var a=1,b=function(c){return c+1};".repeat(6_000);
  const lines = ["export const first = 1; // note", minified, "export const last = 2; // note"];
  const block = await chunkOf("src/bundle.js", lines.join("\n"));

  // One line of tokens per line of the text: the short lines put their own text back together, so the
  // draw places what it reads the way it always does, and the long line holds no tokens at all.
  expect(block).toHaveLength(3);
  for (const at of [0, 2]) expect(block[at]!.map((token) => token.text).join("")).toBe(lines[at]!);
  expect(block[1]).toEqual([]);
  // The lines on either side of it are read as any block's are: the line before it asks Shiki first,
  // the line after it picks up the grammar state the line before it left.
  for (const line of [block[0]!, block[2]!]) expect(line.find((token) => token.text.includes("export"))!.light).toBe("#CF222E");
});

/** A generics chain written the way a Diff's lines are: `depth` lines that open a level, a line that
 * closes them all, and nothing else on any line — every line short, so no length limit covers it. */
const nested = (depth: number): string[] => [
  "type Deep =",
  ...Array.from({ length: depth }, () => "Array<"),
  "string",
  ...Array.from({ length: depth }, () => ">"),
  ";",
];

test("a block that nests generics across thousands of lines is read no further, however long it is", async () => {
  // What a line costs is not only its own length: it is also the depth of the grammar the block sits in
  // when the line is read, and a generics chain opens a level with every line. Read whole, a block of
  // this shape costs the square of its size — thousands of short lines held the only thread there is
  // for minutes. How many lines were read is what says so, counted rather than timed: a clock would
  // only say how fast the machine is.
  const read = async (depth: number): Promise<number> => {
    const rows = nested(depth);
    const block = await chunkOf("src/deep.ts", rows.join("\n"));

    // Every line is still one array of tokens, and the lines it read put their own text back together.
    expect(block).toHaveLength(rows.length);
    block.forEach((line, index) => {
      if (line.length > 0) expect(line.map((token) => token.text).join("")).toBe(rows[index]!);
    });
    // Nested deeper than a line is read at, the block is not read for colours — and no line below the
    // one it stops at is read either: the rest of it is drawn plainly, as a line past its length is.
    const stops = block.findIndex((line) => line.length === 0);
    expect(stops).toBeGreaterThan(100);
    for (const line of block.slice(stops)) expect(line).toEqual([]);
    return stops;
  };

  const short = await read(1_000);
  const long = await read(8_000);

  // Eight times the lines is not eight times the reading, and not sixty-four: the reading stops where
  // the grammar sits too deep for a line to cost a line, whatever the block's length.
  expect(long).toBe(short);
  expect(long).toBeLessThan(1_000);
});

test("a block nested no deeper than a line is read at comes back coloured whole", async () => {
  // Nesting is what a hunk of real code does: a chain this deep is read for every line it has.
  const lines = nested(40);
  const block = await chunkOf("src/shallow.ts", lines.join("\n"));

  expect(block).toHaveLength(lines.length);
  for (const line of block) expect(line.length).toBeGreaterThan(0);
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
