import { expect, test } from "bun:test";

import { tokenisedLines } from "../diff-ink.ts";
import { coloured, warmHighlighter, whenHighlighted } from "../highlight.ts";
import { tokenStyles } from "./code.ts";
import { diffPane, turn } from "./diff.ts";
import { inkOf, inkDiffs } from "./ink.ts";

test("the Diff pane sends one rendering per file, and the stacked line carries what split needs", async () => {
  const patch = ["@@ -1,3 +1,3 @@ fn a", " keep", "-old", "+new", "\\ No newline at end of file"].join("\n");
  const html = String(await diffPane([{ path: "a.ts", additions: 1, deletions: 1, patch }]));
  expect(html.match(/diff-stacked/g)).toHaveLength(1);
  expect(html).not.toContain("diff-split");
  // The kind is the line's class; the two `.ln` cells are the old and new number; the `.tx` cell
  // holds the marker that the split cells drop, then the text.
  expect(html).toContain(`<div class="dl ctx"><span class="ln">1</span><span class="ln">1</span><span class="tx"> keep</span></div>`);
  expect(html).toContain(`<div class="dl del"><span class="ln">2</span><span class="ln"></span><span class="tx">-old</span></div>`);
  expect(html).toContain(`<div class="dl add"><span class="ln"></span><span class="ln">2</span><span class="tx">+new</span></div>`);
  expect(html).toContain(`<div class="dl note"><span class="ln"></span><span class="ln"></span><span class="tx">\\ No newline at end of file</span></div>`);
});

test("the Diff pane draws its files a turn at a time, so a page behind it is not held", async () => {
  // Twenty files that all start open: every one of them is drawn on the page.
  const files = Array.from({ length: 20 }, (_, file) => ({
    path: `src/f${file}.ts`,
    additions: 40,
    deletions: 0,
    patch: ["@@ -0,0 +1,40 @@", ...Array.from({ length: 40 }, (_, i) => `+const a${i} = ${i};`)].join("\n"),
  }));

  let drawn = false;
  const pane = diffPane(files).then((markup) => {
    drawn = true;
    return markup;
  });

  // A turn of the loop later the pane is still drawing: it hands the loop back between files, so a
  // page that arrives behind it is answered before its last file has been drawn.
  await turn();
  expect(drawn).toBe(false);
  expect(String(await pane)).toContain(`<span class="name">src/f19.ts`);
});

test("a file with more than 400 changed lines starts collapsed, a smaller one open", async () => {
  const html = String(await diffPane([
    { path: "big.ts", additions: 401, deletions: 0, patch: "@@ -0,0 +1 @@\n+x" },
    { path: "small.ts", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+x" },
  ]));
  expect(html).toContain(`<details class="file"><summary><span class="name">big.ts`);
  expect(html).toContain(`<details class="file" open><summary><span class="name">small.ts`);
});

/** The colour github-light-default and github-dark-default give `const`: a keyword, a worked example
 * off the themes. */
const KEYWORD = { light: "#CF222E", dark: "#FF7B72" };

/**
 * Settles once the highlighter is built: a page waits for a language, never for the build, so a test
 * that wants colours says when the build is done before it draws.
 */
const warmed = async (): Promise<void> => {
  warmHighlighter();
  await new Promise<void>((resolve) => {
    if (!whenHighlighted(resolve)) resolve();
  });
};

/** A one-file pane drawn with every colour the highlighter can give it, the way the server draws a
 * page: its ink is read to the end first — a chunk a turn (`inkDiffs`) — and the page is then drawn
 * once, whole. A page is never served plain for the browser to colour, so a test that draws one
 * reads its colours the same way, or it reads a frame of them and calls the rest missing. */
const drawn = async (path: string, patch: string): Promise<string> => {
  await warmed();
  const files = [{ path, additions: 1, deletions: 1, patch }];
  return coloured(async () => {
    await inkDiffs(files);
    return String(await diffPane(files, inkOf));
  });
};

/** The palette's class for a colour pair, read off the page's token stylesheet. */
const classOf = (light: string, dark: string): string => {
  const css = tokenStyles();
  const [lightRules = "", darkRules = ""] = css.split("@media (prefers-color-scheme: dark)");
  const classes = [...lightRules.matchAll(/\.(t\d+)\{color:(#[0-9a-f]{6})\}/gi)].map((match) => [match[1]!, match[2]!] as const);
  const darkOf = new Map([...darkRules.matchAll(/\.(t\d+)\{color:(#[0-9a-f]{6})\}/gi)].map((match) => [match[1]!, match[2]!]));
  return classes.find(([cls, colour]) => colour === light && darkOf.get(cls) === dark)?.[0] ?? "";
};

test("a path whose extension names an Object.prototype key is unknown, and the file after it is still coloured", async () => {
  const one = "@@ -1,1 +1,1 @@\n-const a = 1;\n+const a = 2;";
  for (const path of ["src/x.constructor", "src/x.__proto__", "src/x.toString"]) {
    // A key of Object.prototype is not an extension this module knows: its file is drawn plain.
    expect(await drawn(path, one)).not.toContain('class="tk');
    // And it does not turn the highlighter off for the rest of the run.
    expect(await drawn(`src/a${path.length}.ts`, one)).toContain('class="tk');
  }
});

test("a file that starts folded is drawn plain: nobody has opened its code", async () => {
  const patch = ["@@ -0,0 +1,401 @@", ...Array.from({ length: 401 }, (_, i) => `+const a${i} = ${i};`)].join("\n");
  await warmed();
  const before = tokenisedLines();
  const html = String(await coloured(() => diffPane([{ path: "src/folded.ts", additions: 401, deletions: 0, patch }], inkOf)));

  expect(html).toContain(`<details class="file"><summary><span class="name">src/folded.ts`);
  expect(html).not.toContain('class="tk');
  expect(tokenisedLines()).toBe(before);
});

test("a hunk's added line is drawn in the file's language's colours, both schemes on one span", async () => {
  const html = await drawn("a.ts", ["@@ -1,1 +1,2 @@", " const a = 1;", "+const b = a < 2 && a;"].join("\n"));
  const keyword = classOf(KEYWORD.light, KEYWORD.dark);

  // The keyword's run carries the class the palette named its pair, and the page's stylesheet has
  // both schemes' colours for that class: the scheme is the reader's, not the server's.
  expect(keyword).not.toBe("");
  expect(html).toContain(`<span class="tk ${keyword}">const</span>`);
  expect(tokenStyles()).toContain(`.${keyword}{color:${KEYWORD.light}}`);
  const dark = tokenStyles().slice(tokenStyles().indexOf("@media (prefers-color-scheme: dark)"));
  expect(dark).toContain(`.${keyword}{color:${KEYWORD.dark}}`);
  // A colour sits in a class, never in an inline style the browser would read per span.
  expect(html).not.toContain("style=");
  // The added line keeps its marker and its own text, escaped, with the spans on top of them.
  expect(html).toContain(`<div class="dl add"><span class="ln"></span><span class="ln">2</span><span class="tx">+<span class="tk `);
  expect(html).toContain("&lt;");
  expect(html).toContain("&amp;&amp;");
});

test("a patch longer than one frame's ink is drawn whole, not one frame's worth", async () => {
  // A page is drawn once, and the colours it is drawn with are read before it, a chunk a turn
  // (`inkDiffs`), because there is no script in the browser to colour it afterwards. A patch larger
  // than one frame's budget would otherwise come back with its last lines plain, and the poll that
  // draws it again would read the rest.
  const lines = 200;
  const patch = [`@@ -0,0 +1,${lines} @@`, ...Array.from({ length: lines }, (_, i) => `+const a${i} = ${i};`)].join("\n");
  const html = await drawn("src/long.ts", patch);

  expect(html.match(/class="dl add"/g)).toHaveLength(lines);
  // Every added line carries its tokens: not one of them is left drawn plain.
  expect(html).not.toContain('<span class="tx">+const');
});

test("a file whose extension nothing highlights keeps the stacked lines it had", async () => {
  const html = await drawn("src/data.unknownext", "@@ -1 +1 @@\n-old\n+new");

  expect(html).not.toContain('class="tk"');
  expect(html).toContain(`<div class="dl add"><span class="ln"></span><span class="ln">1</span><span class="tx">+new</span></div>`);
});

test("a page drawn again, as its poll draws it, reads its Diff through the highlighter once", async () => {
  const patch = "@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;\n export {};";
  await drawn("src/polled.ts", patch);

  const before = tokenisedLines();
  const again = await drawn("src/polled.ts", patch);

  // The same patch is the same rows, so the colours it was drawn with are already there.
  expect(tokenisedLines()).toBe(before);
  expect(again).toContain('class="tk ');
});
