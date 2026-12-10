import { expect, test } from "bun:test";

import { coloured, warmHighlighter, whenHighlighted } from "../highlight.ts";
import { tokenStyles } from "./code.ts";
import { renderMarkdown } from "./markdown.ts";

/** The colour github-light-default and github-dark-default give `const` and `=`: a keyword, in the
 * light scheme and the dark one. A worked example off the themes, not a second reading of the
 * highlighter. */
const KEYWORD = { light: "#CF222E", dark: "#FF7B72" };

/** A reply drawn with every colour the highlighter can give it, once the build is done: a page
 * waits for a language, never for the build. */
const drawn = async (text: string): Promise<string> => {
  warmHighlighter();
  await new Promise<void>((resolve) => {
    if (!whenHighlighted(resolve)) resolve();
  });
  return coloured(() => String(renderMarkdown(text)));
};

/** The palette's class for a colour pair, read off the page's token stylesheet. */
const classOf = (light: string, dark: string): string => {
  const css = tokenStyles();
  const [lightRules = "", darkRules = ""] = css.split("@media (prefers-color-scheme: dark)");
  const classes = [...lightRules.matchAll(/\.(t\d+)\{color:(#[0-9a-f]{6})\}/gi)].map((match) => [match[1]!, match[2]!] as const);
  const darkOf = new Map([...darkRules.matchAll(/\.(t\d+)\{color:(#[0-9a-f]{6})\}/gi)].map((match) => [match[1]!, match[2]!]));
  return classes.find(([cls, colour]) => colour === light && darkOf.get(cls) === dark)?.[0] ?? "";
};

test("a fence word that names an Object.prototype key is an unknown language, and the reply after it is still coloured", async () => {
  for (const info of ["constructor", "__proto__", "__defineGetter__"]) {
    expect(await drawn(["```" + info, "x < y", "```"].join("\n"))).toBe("<pre><code>x &lt; y</code></pre>");
    // The unknown fence word colours its own block plain, and nothing else in the run.
    expect(await drawn(["```ts", "const a = 1;", "```"].join("\n"))).toContain('class="tk');
  }
});

test("a fenced block in a language Forge View knows comes back as a span per run, in the class its colour pair was named", async () => {
  const html = await drawn(["```ts", "const a = 1;", "```"].join("\n"));
  const keyword = classOf(KEYWORD.light, KEYWORD.dark);

  expect(keyword).not.toBe("");
  expect(html).toContain(`<span class="tk ${keyword}">const</span>`);
  // The line's text is still the line's text, between and around the spans.
  expect(html).toContain(">a<");
  expect(html).toContain(">1<");
});

test("a fenced block's text stays escaped with its tokens on: a `<` and an `&` are never markup", async () => {
  const html = await drawn(["```ts", `const s = a < b && c > d;`, "```"].join("\n"));

  for (const escaped of ["&lt;", "&amp;&amp;", "&gt;"]) expect(html).toContain(escaped);
  // Nothing of the code arrived as markup: no tag but the spans and the block's own two.
  expect(html.match(/<(?!\/?span|\/?code|\/?pre)/g)).toBeNull();
});

test("a fence Forge View has no language for keeps the plain block it was", async () => {
  for (const info of ["unknown", ""]) {
    const html = await drawn([`\`\`\`${info}`, "a < b", "```"].join("\n"));
    expect(html).toBe("<pre><code>a &lt; b</code></pre>");
  }
});

test("a fence's language is spelled the way a reply spells it", async () => {
  const keyword = classOf(KEYWORD.light, KEYWORD.dark);
  for (const info of ["ts", "typescript", "TypeScript"]) {
    const html = await drawn([`\`\`\`${info}`, "const a = 1;", "```"].join("\n"));
    expect(html).toContain(`<span class="tk ${keyword}">const</span>`);
  }
});
