import { expect, test } from "bun:test";

import { html, raw, SafeHtml } from "./html.ts";

test("every interpolated value is escaped: & < > \" '", () => {
  expect(String(html`<p>${`a&b <c> "d" 'e'`}</p>`)).toBe("<p>a&amp;b &lt;c&gt; &quot;d&quot; &#39;e&#39;</p>");
});

test("the template's own literal parts are not escaped", () => {
  expect(String(html`<a href="/x?a=1&b=2">"hi"</a>`)).toBe(`<a href="/x?a=1&b=2">"hi"</a>`);
});

test("an attribute value cannot break out of its quotes", () => {
  expect(String(html`<a title="${`x" onmouseover="alert(1)`}">`)).toBe(`<a title="x&quot; onmouseover=&quot;alert(1)">`);
});

test("html returns SafeHtml, and nested html is not escaped twice", () => {
  const inner = html`<b>${"a<b"}</b>`;

  expect(inner).toBeInstanceOf(SafeHtml);
  expect(String(html`<p>${inner}</p>`)).toBe("<p><b>a&lt;b</b></p>");
});

test("numbers and bigints render as text", () => {
  expect(String(html`${0}|${42}|${10n}`)).toBe("0|42|10");
});

test("an array of SafeHtml joins with no separator and no escaping", () => {
  const items = ["a", "b<"].map((name) => html`<li>${name}</li>`);

  expect(String(html`<ul>${items}</ul>`)).toBe("<ul><li>a</li><li>b&lt;</li></ul>");
});

test("strings inside an array are escaped, and arrays nest", () => {
  expect(String(html`${["<", [html`<i>`, ">"]]}`)).toBe("&lt;<i>&gt;");
});

test("null, undefined and false render as nothing, never as text", () => {
  expect(String(html`[${null}][${undefined}][${false}]`)).toBe("[][][]");
  expect(String(html`${[null, undefined, false, "x"]}`)).toBe("x");
});

test("a conditional with && renders its markup or nothing", () => {
  const show = (flag: boolean) => String(html`<p${flag && html` hidden`}></p>`);

  expect(show(true)).toBe("<p hidden></p>");
  expect(show(false)).toBe("<p></p>");
});

test("an empty string renders as nothing", () => {
  expect(String(html`[${""}]`)).toBe("[]");
});

test("raw is the opt-out: vetted markup goes through as is", () => {
  expect(String(html`<div>${raw("<svg/>&amp;")}</div>`)).toBe("<div><svg/>&amp;</div>");
  expect(raw("<i>")).toBeInstanceOf(SafeHtml);
});

test("a plain string that looks like markup is escaped", () => {
  expect(String(html`${"<script>alert(1)</script>"}`)).toBe("&lt;script&gt;alert(1)&lt;/script&gt;");
});

test("SafeHtml serializes to its markup in JSON, so a streamed section carries it", () => {
  expect(JSON.stringify({ html: html`<p>${"&"}</p>` })).toBe(`{"html":"<p>&amp;</p>"}`);
});
