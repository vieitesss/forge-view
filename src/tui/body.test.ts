import { expect, test } from "bun:test";
import { createTestApp } from "tui";

import { htmlToMarkdown } from "./body.ts";
import { markdownLines } from "./preview.ts";

/** The layout every screen with an Item body draws through, on a test app: these read the text the
 * owner would see. Wide on purpose, so a sentence doesn't wrap mid-assertion. */
const app = createTestApp({ columns: 80, rows: 4, view: () => {} });
const lay = markdownLines();
const rows = (source: string, columns = 200): string[] =>
  lay(app.frame, source, columns).map((line) => line.map((span) => span.text).join(""));
const laid = (source: string, columns = 200): string => rows(source, columns).join("\n");
const styleOf = (source: string, found: string): number | undefined =>
  lay(app.frame, source, 200)
    .flat()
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
  expect(htmlToMarkdown("<code>x</code> <b>y</b> <strong>z</strong> <i>u</i> <em>v</em>")).toBe("`x` **y** **z** _u_ _v_");
  // The styles the renderer gives those markers, so a body keeps the emphasis it had on the site.
  expect(styleOf("<code>x</code>", "x")).not.toBe(styleOf("plain", "plain"));
  expect(styleOf("<b>y</b>", "y")).not.toBe(styleOf("plain", "plain"));
  expect(styleOf("<i>v</i>", "v")).not.toBe(styleOf("plain", "plain"));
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
  // is linear, so four times the tags is about four times the work, where a pass per tag is
  // sixteen. Both sizes are measured in the same rounds so a slow moment lands on both, and each
  // is the fastest of its runs, so neither is a machine's worst frame.
  let few = Infinity;
  let many = Infinity;
  for (let run = 0; run < 5; run++) {
    for (const tags of [20_000, 80_000]) {
      const source = "<a ".repeat(tags);
      const start = performance.now();
      htmlToMarkdown(source);
      const took = performance.now() - start;
      if (tags === 20_000) few = Math.min(few, took);
      else many = Math.min(many, took);
    }
  }
  const source = "<a ".repeat(20_000);
  expect(htmlToMarkdown(source)).toBe(source);
  expect(many / few).toBeLessThan(8);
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
  expect(link).toBe("x (https://x.test)");
  expect(laid('<a href="https://x.test">[x]</a>')).toBe(link);
  expect(htmlToMarkdown('<a href="https://x.test">[x]</a>')).toBe("[x](https://x.test)");
});

test("a <details> inside a <details> shows the outer summary alone", () => {
  expect(htmlToMarkdown("<details><summary>Outer</summary><details><summary>Inner</summary>hidden</details></details>")).toBe(
    "\n\n▸ Outer\n\n",
  );
});
