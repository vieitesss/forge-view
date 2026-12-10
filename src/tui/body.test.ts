import { expect, test } from "bun:test";
import { createTestApp } from "tui";

import { htmlToMarkdown, tagScanReads } from "./body.ts";
import { markdownLines } from "./markdown.ts";

/** The layout every screen with an Item body draws through, on a test app: these read the text the
 * owner would see. Wide on purpose, so a sentence doesn't wrap mid-assertion. */
const app = createTestApp({ columns: 80, rows: 4, view: () => {} });
const lay = markdownLines();
const rows = (source: string, columns = 200): string[] =>
  lay(app.frame, source, columns).lines.map((line) => line.map((span) => span.text).join(""));
const laid = (source: string, columns = 200): string => rows(source, columns).join("\n");
const styleOf = (source: string, found: string): number | undefined =>
  lay(app.frame, source, 200)
    .lines.flat()
    .find((span) => span.text === found)?.style;

/** A tag that reached the screen as its own text, which no body may: `<details>`, `<br />`. */
const TAG = /<\/?[a-z][a-z0-9-]*(\s[^<>]*)?>/i;

/** A dependabot PR body, as GitHub sends it: Markdown, then the HTML of its collapsed commit list. */
const DEPENDABOT = [
  "Bumps [tar](https://github.com/isaacs/node-tar) from 7.5.23 to 7.5.24.",
  "<details>",
  "<summary>Commits</summary>",
  "<ul>",
  '<li><a href="https://github.com/isaacs/node-tar/commit/ab9186a5c845a5ba0d1a04a9f7c3c0b6f2ba7f59"><code>ab9186a</code></a> 7.5.24</li>',
  '<li><a href="https://github.com/isaacs/node-tar/commit/0f5a1d0e0c5b2a35d0dd3ea31b0dd4f0f9e1a0fa"><code>0f5a1d0</code></a> v7.5.24</li>',
  '<li>See full diff in <a href="https://github.com/isaacs/node-tar/compare/7.5.23...7.5.24">compare view</a></li>',
  "</ul>",
  "</details>",
  "<br />",
  "",
  "",
  "[![Dependabot compatibility score](https://dependabot-badges.githubapp.com/badges/compatibility_score?dependency-name=tar&package-manager=npm_and_yarn&previous-version=7.5.23&new-version=7.5.24)](https://docs.github.com/en/github/managing-security-vulnerabilities/about-dependabot-security-updates#about-compatibility-scores)",
  "",
  "Dependabot will resolve any conflicts with this PR as long as you don't alter it yourself. You can also trigger a rebase manually by commenting `@dependabot rebase`.",
  "",
  "<details>",
  "<summary>Dependabot commands and options</summary>",
  "<br />",
  "",
  "You can trigger Dependabot actions by commenting on this PR:",
  "- `@dependabot rebase` will rebase this PR",
  "- `@dependabot recreate` will recreate this PR, overwriting any edits that have been made to it",
  "",
  "</details>",
].join("\n");

test("a dependabot body lays out as text, its details closed to the summary line", () => {
  const lines = rows(DEPENDABOT);
  expect(lines.join("\n")).not.toMatch(TAG);
  expect(lines.some((line) => line.startsWith("▸ Commits"))).toBe(true);
  expect(lines.some((line) => line.startsWith("▸ Dependabot commands and options"))).toBe(true);
  // The body around the details is still there, so the hidden block ends where the tag does.
  expect(laid(DEPENDABOT)).toContain("from 7.5.23 to 7.5.24.");
  expect(laid(DEPENDABOT)).toContain("Dependabot will resolve any conflicts");
  // A closed <details> shows its summary and nothing else: `o` opens the Item for the rest.
  expect(laid(DEPENDABOT)).not.toContain("compare view");
  expect(laid(DEPENDABOT)).not.toContain("will recreate this PR");
});

test("a PR template's comments show nothing, and its entities decode", () => {
  const body = [
    "<!--",
    "Please keep this template, it is how the repository is reviewed.",
    "-->",
    "## What",
    "",
    "<!-- Describe the change, e.g. Fixes the login redirect. -->",
    "Fixes &amp; closes #12, and 3 &lt; 4 &amp; 5 &gt; 2 stays true.",
    "",
    "<!-- <details><summary>Hidden</summary>never shows</details> -->",
    "",
    "- [ ] I read the &quot;guide&quot; and the &#39;notes&#39;.",
  ].join("\n");
  const text = laid(body);
  expect(text).not.toMatch(TAG);
  expect(text).not.toContain("Please keep this template");
  expect(text).not.toContain("Describe the change");
  expect(text).not.toContain("never shows");
  expect(text).toContain("Fixes & closes #12, and 3 < 4 & 5 > 2 stays true.");
  expect(text).toContain("I read the \"guide\" and the 'notes'.");
});

test("HTML inside a fenced block or a code span stays as it was written", () => {
  const body = [
    "Render this:",
    "",
    "```html",
    "<details><summary>Commits</summary></details>",
    "```",
    "",
    "and `<b>not bold</b>` stays as it is.",
  ].join("\n");
  const text = laid(body);
  expect(text).toContain("<details><summary>Commits</summary></details>");
  expect(text).toContain("<b>not bold</b>");
  expect(text).toContain("stays as it is.");
});

test("the HTML a reader needs becomes the Markdown the renderer styles", () => {
  expect(htmlToMarkdown('<a href="https://example.com/x">text</a>')).toBe("[text](https://example.com/x)");
  // A link with no text of its own draws its address, so the address is not lost with it.
  expect(htmlToMarkdown('<a href="https://example.com/x"></a>')).toBe("[https://example.com/x](https://example.com/x)");
  expect(htmlToMarkdown('<a href="https://example.com/x"><img src="https://example.com/i.png"></a>')).toBe("[https://example.com/x](https://example.com/x)");
  // Text that says nothing is no text: a space, or the `&nbsp;` GitHub writes, draws the address too.
  expect(htmlToMarkdown('<a href="https://example.com/x"> </a>')).toBe("[https://example.com/x](https://example.com/x)");
  expect(htmlToMarkdown('<a href="https://example.com/x">&nbsp;</a>')).toBe("[https://example.com/x](https://example.com/x)");
  // A body carries links written as Markdown as well, and one whose text is only whitespace is a
  // link the renderer draws as nothing at all.
  expect(htmlToMarkdown("[ ](https://example.com/x)")).toBe("[https://example.com/x](https://example.com/x)");
  expect(htmlToMarkdown("<code>x</code> <b>y</b> <strong>z</strong> <i>u</i> <em>v</em>")).toBe("`x` **y** **z** _u_ _v_");
  // The styles the renderer gives those markers, so a body keeps the emphasis it had on the site.
  expect(styleOf("<code>x</code>", "x")).not.toBe(styleOf("plain", "plain"));
  expect(styleOf("<b>y</b>", "y")).not.toBe(styleOf("plain", "plain"));
  expect(styleOf("<i>v</i>", "v")).not.toBe(styleOf("plain", "plain"));
});

test("a body's escaped bracket is text, so its blank link is left as it was written", () => {
  // The backslash makes the bracket plain text: there is no link to draw an address for.
  expect(laid("A \\[ ](https://x.test/esc) B")).toBe("A [ ](https://x.test/esc) B");
});

test("a blank link with a title draws its address too", () => {
  // A title says nothing about the text, so the link is as silent as `[ ](url)`, and its address shows.
  expect(laid('T [ ](https://x.test/t "title") U')).toBe("T https://x.test/t U");
});

test("an image with no alt shows nothing, as an <img> with none does", () => {
  // The renderer leaves a lone `!` where the image's alt would have gone: an image that says nothing
  // says nothing, and the HTML path already drops an <img> without an alt.
  expect(htmlToMarkdown("I ![](https://x.test/img.png) J")).toBe("I  J");
  expect(laid("I ![](https://x.test/img.png) J")).toBe("I J");
  // An image with an alt is text the body wrote: the rule leaves it as it is.
  expect(htmlToMarkdown("I ![a diagram](https://x.test/img.png) J")).toBe("I ![a diagram](https://x.test/img.png) J");
});

test("a badge whose label is an image with no alt draws the link it points at", () => {
  // The label says nothing on the pane, so it is the silent link `[ ](url)` is: the address shows.
  expect(laid("B [![](https://x.test/i.png)](https://x.test/d) C")).toBe("B https://x.test/d C");
});

test("<p>, <br> and <br /> break lines; <ul> and <ol> become lists; <h1>-<h6> become headings", () => {
  expect(rows("<p>one</p><p>two<br>three<br />four</p>")).toEqual(["one", "", "two", "three", "four"]);
  expect(rows("<ul><li>one</li><li>two</li></ul>")).toEqual(["• one", "• two"]);
  expect(rows("<ol><li>one</li><li>two</li></ol>")).toEqual(["1. one", "2. two"]);
  expect(rows("<h2>Why</h2><p>Because.</p>")).toEqual(["Why", "", "Because."]);
});

test("an <img> shows its alt text, or nothing without one, and any other tag is dropped", () => {
  expect(htmlToMarkdown('<img src="https://example.com/a.png" alt="a diagram">')).toBe("a diagram");
  expect(htmlToMarkdown('<img src="https://example.com/a.png">')).toBe("");
  expect(htmlToMarkdown("<div><span>kept</span></div>")).toBe("kept");
  expect(htmlToMarkdown("<!-- gone -->kept")).toBe("kept");
  // A Markdown autolink is the body's own text, not a tag to drop: its address stays.
  expect(htmlToMarkdown("see <https://example.com/x> and <owner@example.com>")).toBe("see <https://example.com/x> and <owner@example.com>");
});

test("an unclosed tag costs one pass, not one per tag", () => {
  // The claim is that eighty thousand unclosed tags cost about what twenty thousand do: the scan
  // is linear, so four times the tags reads about four times as many characters, where a pass per
  // tag reads sixteen. The characters the tag scan read is what says so: a clock would only say
  // how fast this machine is.
  const reads = (tags: number): number => {
    const source = "<a ".repeat(tags);
    const before = tagScanReads();
    expect(htmlToMarkdown(source)).toBe(source);
    return tagScanReads() - before;
  };
  const few = reads(20_000);
  const many = reads(80_000);
  // Every `<` costs at least its own read, so a scan that stopped reading is not counted as cheap.
  expect(few).toBeGreaterThanOrEqual(20_000);
  expect(many).toBeLessThan(8 * few);
});

test("prose with < and > stays as it was written", () => {
  expect(htmlToMarkdown("if (a<b && c>d)")).toBe("if (a<b && c>d)");
  expect(htmlToMarkdown("x<y and z>w")).toBe("x<y and z>w");
  expect(htmlToMarkdown("a < b and I <3 bun")).toBe("a < b and I <3 bun");
});

test("HTML in a four-space indented code block stays as it was written", () => {
  const body = 'Intro:\n\n    <div class="x">keep me</div>\n';
  expect(htmlToMarkdown(body)).toBe(body);
  expect(htmlToMarkdown("\t<b>tabbed</b>")).toBe("\t<b>tabbed</b>");
});

test("a code span runs to the next run of its own length, across a line", () => {
  expect(htmlToMarkdown("Use `` `<div>` `` in HTML")).toBe("Use `` `<div>` `` in HTML");
  expect(htmlToMarkdown("Use `foo\n<div>bar</div>` here")).toBe("Use `foo\n<div>bar</div>` here");
});

test("<code> fences its backticks, so it still renders", () => {
  expect(htmlToMarkdown("<code>a ` b</code>")).toBe("``a ` b``");
  expect(htmlToMarkdown("<code>`a</code>")).toBe("`` `a ``");
  expect(laid("<code>a ` b</code>")).toContain("a ` b");
});

test("an <a> whose text has brackets draws as any other link draws", () => {
  // A link's text cannot carry a bracket: the renderer ends the label at the first `]`, so the
  // brackets are dropped and the words draw as the link any other anchor becomes.
  const link = laid('<a href="https://x.test">x</a>');
  expect(link).toBe("x");
  expect(laid('<a href="https://x.test">[x]</a>')).toBe(link);
  expect(htmlToMarkdown('<a href="https://x.test">[x]</a>')).toBe("[x](https://x.test)");
  // Both are the link, not the plain text the dropped brackets could leave behind.
  expect(styleOf('<a href="https://x.test">[x]</a>', "x")).toBe(styleOf('<a href="https://x.test">x</a>', "x"));
});

test("a <details> inside a <details> shows the outer summary alone", () => {
  expect(htmlToMarkdown("<details><summary>Outer</summary><details><summary>Inner</summary>hidden</details></details>")).toBe(
    "\n\n▸ Outer\n\n",
  );
});
