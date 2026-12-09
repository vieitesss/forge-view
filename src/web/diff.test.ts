import { expect, test } from "bun:test";

import { pairRows, parsePatch } from "../diff.ts";
import { diffPane } from "./diff.ts";

const patch = [
  "@@ -1,3 +1,3 @@ fn a",
  " keep",
  "-old",
  "+new",
  " tail",
  "@@ -10,2 +10,3 @@",
  " ctx",
  "+added",
  " end",
  "\\ No newline at end of file",
].join("\n");

test("hunk headers restart the old and new line numbers", () => {
  const rows = parsePatch(patch).map((r) => [r.kind, r.old, r.new, r.text]);
  expect(rows).toEqual([
    ["hunk", null, null, "@@ -1,3 +1,3 @@ fn a"],
    ["ctx", 1, 1, "keep"],
    ["del", 2, null, "old"],
    ["add", null, 2, "new"],
    ["ctx", 3, 3, "tail"],
    ["hunk", null, null, "@@ -10,2 +10,3 @@"],
    ["ctx", 10, 10, "ctx"],
    ["add", null, 11, "added"],
    ["ctx", 11, 12, "end"],
    ["note", null, null, "\\ No newline at end of file"],
  ]);
});

test("a hunk header with a single-line range and a trailing newline still parse", () => {
  const rows = parsePatch("@@ -0,0 +1 @@\n+only\n");
  expect(rows.map((r) => [r.kind, r.new])).toEqual([["hunk", null], ["add", 1]]);
});

test("CRLF patches parse without a trailing carriage return", () => {
  const rows = parsePatch("@@ -1,2 +1,2 @@\r\n-old\r\n+new\r\n");
  expect(rows.map((r) => [r.kind, r.old, r.new, r.text])).toEqual([
    ["hunk", null, null, "@@ -1,2 +1,2 @@"],
    ["del", 1, null, "old"],
    ["add", null, 1, "new"],
  ]);
});

test("split pairing lines a removal run up with the additions after it", () => {
  const rows = pairRows(parsePatch("@@ -1,3 +1,2 @@\n a\n-b\n-c\n+B\n d"));
  const cells = rows.map((r) => ("full" in r ? r.full.kind : [r.left?.text ?? null, r.right?.text ?? null]));
  expect(cells).toEqual(["hunk", ["a", "a"], ["b", "B"], ["c", null], ["d", "d"]]);
});

test("split pairing leaves the left empty for a pure addition", () => {
  const rows = pairRows(parsePatch("@@ -1 +1,2 @@\n a\n+b"));
  const last = rows[2];
  expect(last && "left" in last ? [last.left, last.right?.text] : null).toEqual([null, "b"]);
});

test("the Diff pane sends one rendering per file, and the stacked line carries what split needs", () => {
  const html = String(diffPane([{ path: "a.ts", additions: 1, deletions: 1, patch }]));
  expect(html.match(/diff-stacked/g)).toHaveLength(1);
  expect(html).not.toContain("diff-split");
  // The kind is the line's class; the two `.ln` cells are the old and new number; the `.tx` cell
  // holds the marker that the split cells drop, then the text.
  expect(html).toContain(`<div class="dl ctx"><span class="ln">1</span><span class="ln">1</span><span class="tx"> keep</span></div>`);
  expect(html).toContain(`<div class="dl del"><span class="ln">2</span><span class="ln"></span><span class="tx">-old</span></div>`);
  expect(html).toContain(`<div class="dl add"><span class="ln"></span><span class="ln">2</span><span class="tx">+new</span></div>`);
  expect(html).toContain(`<div class="dl note"><span class="ln"></span><span class="ln"></span><span class="tx">\\ No newline at end of file</span></div>`);
});

test("a file with more than 400 changed lines starts collapsed, a smaller one open", () => {
  const html = String(diffPane([
    { path: "big.ts", additions: 401, deletions: 0, patch: "@@ -0,0 +1 @@\n+x" },
    { path: "small.ts", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+x" },
  ]));
  expect(html).toContain(`<details class="file"><summary><span class="name">big.ts`);
  expect(html).toContain(`<details class="file" open><summary><span class="name">small.ts`);
});
