import { expect, test } from "bun:test";
import { createTestApp, drawLines } from "tui";

import type { CheckRun, Item } from "../github/index.ts";
import { flagWords } from "./icons.ts";
import { LIGHT } from "./palette.ts";
import { drawPreview, markdownLines, type PreviewSubject } from "./preview.ts";

/** A body with a diff in it: a file's headers, a hunk's header, context, a removed and two added
 * lines, the second one past any narrow block. */
const DIFF = [
  "Before the change.",
  "",
  "```diff",
  "diff --git a/src/x.ts b/src/x.ts",
  "index 1a2b3c4..5d6e7f8 100644",
  "--- a/src/x.ts",
  "+++ b/src/x.ts",
  "@@ -1,4 +1,4 @@",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  "+const someVariableName = call(one, two, three);",
  "```",
  "",
  "After the change.",
].join("\n");

/** One body, laid out the way every screen with a body does and drawn onto a screen: its rows as
 * the owner sees them, and the cell each one has. */
function show(source: string, columns: number) {
  const lay = markdownLines();
  const app = createTestApp({
    columns,
    rows: 24,
    view: (frame) => drawLines(frame, frame.rect, lay(frame, source, columns).lines, 0),
  });
  const screen = app.screen();
  /** The row the text is on. */
  const rowOf = (text: string): number => {
    const y = screen.findIndex((line) => line.includes(text));
    expect(y, `${text} on screen`).toBeGreaterThanOrEqual(0);
    return y;
  };
  /** Every cell's background on a row, left to right: the band a whole-line background paints. */
  const band = (y: number): string[] => Array.from({ length: columns }, (_, x) => String(app.cell(x, y).bg));
  return { app, screen, rowOf, band };
}

test("a lay keeps the bodies it laid, and lays one again only for a width it has not seen", () => {
  const app = createTestApp({ columns: 80, rows: 4, view: () => {} });
  const lay = markdownLines();
  const first = lay(app.frame, "one", 40);
  const second = lay(app.frame, "two", 40);
  // A page lays many bodies in a frame: the ones it laid are what the next frame asks for again.
  expect(lay(app.frame, "one", 40)).toBe(first);
  expect(lay(app.frame, "two", 40)).toBe(second);
  // A width a body was not laid for is laid again, and each width the cache holds stays.
  const wide = lay(app.frame, "one", 60);
  expect(wide).not.toBe(first);
  expect(lay(app.frame, "one", 40)).toBe(first);
  expect(lay(app.frame, "one", 60)).toBe(wide);
  // The wrap is the layout's too: one body at one width has two of them, and each stays.
  const cut = lay(app.frame, "one", 40, false);
  expect(cut).not.toBe(first);
  expect(lay(app.frame, "one", 40, false)).toBe(cut);
  expect(lay(app.frame, "one", 40)).toBe(first);
});

test("a ```diff block draws each line the way the website and GitHub do", () => {
  for (const columns of [60, 30]) {
    const { app, screen, rowOf, band } = show(DIFF, columns);
    // Added and removed lines: the line's own colour across the whole width of the block.
    expect(screen[rowOf("+const b = 3;")], `added, ${columns} wide`).toBe("  +const b = 3;");
    expect(new Set(band(rowOf("+const b = 3;"))), `added, ${columns} wide`).toEqual(new Set([`${LIGHT.addBg}`]));
    expect(app.cell(3, rowOf("+const b = 3;")).fg).toBe(LIGHT.tone.ok);
    expect(screen[rowOf("-const b = 2;")], `removed, ${columns} wide`).toBe("  -const b = 2;");
    expect(new Set(band(rowOf("-const b = 2;"))), `removed, ${columns} wide`).toEqual(new Set([`${LIGHT.delBg}`]));
    expect(app.cell(3, rowOf("-const b = 2;")).fg).toBe(LIGHT.tone.bad);
    // A hunk's header is set apart: the hunk's background, in muted text.
    expect(new Set(band(rowOf("@@ -1,4 +1,4 @@"))), `hunk, ${columns} wide`).toEqual(new Set([`${LIGHT.hunkBg}`]));
    expect(app.cell(3, rowOf("@@ -1,4 +1,4 @@")).dim).toBe(true);
    // A file's headers are neither added nor removed: the block's own background, in bold.
    for (const header of ["--- a/src/x.ts", "+++ b/src/x.ts"]) {
      expect(new Set(band(rowOf(header))), `${header}, ${columns} wide`).toEqual(new Set(["default"]));
      expect(app.cell(3, rowOf(header)).bold).toBe(true);
    }
    // The rest of the block stays code text, as GitHub leaves it.
    for (const code of ["const a = 1;", "diff --git", "index 1a2b"]) {
      expect(new Set(band(rowOf(code))), `${code}, ${columns} wide`).toEqual(new Set(["default"]));
    }
    // The block stops at its own fences.
    for (const prose of ["Before the change.", "After the change."]) {
      expect(new Set(band(rowOf(prose))), `${prose}, ${columns} wide`).toEqual(new Set(["default"]));
    }
  }
});

test("a diff line too long for the block keeps its colour on the rows it wraps onto", () => {
  const { screen, rowOf, band } = show(DIFF, 30);
  const first = rowOf("+const someVariableName");
  // The block is 28 code columns wide plus its two-space indent, so the line takes two rows.
  expect(screen[first]).toBe("  +const someVariableName = ca");
  expect(screen[first + 1]).toBe("  ll(one, two, three);");
  for (const y of [first, first + 1]) expect(new Set(band(y)), `row ${y}`).toEqual(new Set([`${LIGHT.addBg}`]));
});

test("with wrapping off a diff block's line is one row, cut where the pane ends", () => {
  const app = createTestApp({ columns: 30, rows: 24, view: () => {} });
  const lay = markdownLines();
  const laid = lay(app.frame, DIFF, 30, false);
  const rows = laid.lines.map((line) => line.map((span) => span.text).join(""));
  const at = rows.indexOf("  +const someVariableName = call(one, two, three);");
  expect(at, "the added line on one row").toBeGreaterThanOrEqual(0);
  // The row under it is the one after the block: the line took one, however long it is.
  expect(rows[at + 1]).toBe("");
  // And the rows say how far the block's code runs, which is what `←`/`→` step through.
  expect(laid.wide).toBeGreaterThan(30);
});

test("a ```patch block draws as a diff, and a fence of any other language stays code", () => {
  const patch = show(
    ["```patch", "--- a/y.ts", "+++ b/y.ts", "@@ -1 +1 @@", "-a", "+b", "```"].join("\n"),
    40,
  );
  expect(new Set(patch.band(patch.rowOf("+b")))).toEqual(new Set([`${LIGHT.addBg}`]));
  const code = show(["```ts", "-const b = 2;", "+const b = 3;", "@@ not a hunk @@", "```"].join("\n"), 40);
  expect(code.screen[code.rowOf("+const b = 3;")]).toBe("  +const b = 3;");
  for (const written of ["-const b = 2;", "+const b = 3;", "@@ not a hunk @@"]) {
    expect(new Set(code.band(code.rowOf(written))), written).toEqual(new Set(["default"]));
  }
});

/** A PR with three flags — the review, its checks count, Copilot's Verdict — and one Link: the
 * longest flag tail a Preview draws, and the subject of the width-42 report. */
const THREE_FLAGS: PreviewSubject = {
  item: {
    repo: "acme/app",
    number: 1,
    kind: "pr",
    state: "OPEN",
    isDraft: false,
    mergedAt: null,
    closedAt: null,
    title: "A PR title",
    body: "body",
    author: "alice",
    updatedAt: "2026-12-10T10:00:00Z",
    url: "https://example.com/1",
    links: [],
  },
  flags: flagWords(
    { isDraft: false, reviewDecision: "REVIEW_REQUIRED", checks: "SUCCESS", copilot: { verdict: "blue", pending: false } },
    Array.from(
      { length: 24 },
      (_, index): CheckRun => ({ name: `check ${index}`, status: "COMPLETED", conclusion: "SUCCESS", url: null }),
    ),
  ),
  links: 1,
};

/** The Preview's flag line for `subject` at `columns`, and the columns inside its borders. */
function tailAt(subject: PreviewSubject, columns: number): string {
  const app = createTestApp({
    columns,
    rows: 12,
    view: (frame) =>
      drawPreview(
        frame,
        { x: 0, y: 0, columns, rows: 12 },
        subject,
        Date.parse("2026-12-10T12:00:00Z"),
        markdownLines(),
        { top: 0, max: 0, page: 5 },
      ),
  });
  const line = app.screen().find((row) => row.includes("review needed"));
  expect(line, `the flag line at ${columns} columns`).toBeDefined();
  return line!.slice(1, -1);
}

test("a flag tail too long for the Preview ends in `…` inside its borders, dropping no flag", () => {
  // The report's widths: the review and its checks count fill the box, and the Copilot Verdict and
  // the Link count after them do not fit at all, so the tail has to say it was cut.
  for (const columns of [42, 43, 44, 45]) {
    const inner = tailAt(THREE_FLAGS, columns);
    expect(inner, `the flag line at ${columns} columns: ${inner}`).toContain("…");
    expect(inner.trimEnd(), `the flag line at ${columns} columns: ${inner}`).toEndWith("…");
    expect(inner.length, `the flag line at ${columns} columns: ${inner}`).toBe(columns - 2);
  }
});

/** A line wider than the pane, so a wrapped layout gives it more than one row. */
const LONG = (char: string): string => char.repeat(120);

/** `source` laid out for `columns` as the Overview lays its body: its rows as text, and the layout
 * beside them, which is what `w` off hands the pane to cut and step. */
function laidOut(source: string, columns: number, wrap = false) {
  const app = createTestApp({ columns, rows: 40, view: () => {} });
  const laid = markdownLines()(app.frame, source, columns, wrap);
  return { laid, rows: laid.lines.map((line) => line.map((span) => span.text).join("")) };
}

/** The rows `line` took: one, where wrapping is off and the row it is on is the whole of it. */
const rowsOfLine = (rows: readonly string[], line: string): string[] => rows.filter((row) => row.trim() === line);

test("a ``` block inside a ```` fence is one row a line with wrapping off", () => {
  const { laid, rows } = laidOut(["````md", "```js", LONG("a"), "```", "````"].join("\n"), 80);
  expect(rowsOfLine(rows, LONG("a"))).toHaveLength(1);
  expect(laid.wide).toBeGreaterThanOrEqual(120);
  expect(laid.code.filter(Boolean).length).toBeGreaterThanOrEqual(1);
});

test("a fenced block nested in a list item is one row a line with wrapping off", () => {
  const { laid, rows } = laidOut(["- item:", "", "  ```js", `  ${LONG("c")}`, "  ```"].join("\n"), 80);
  expect(rowsOfLine(rows, LONG("c"))).toHaveLength(1);
  expect(laid.wide).toBeGreaterThanOrEqual(120);
  expect(laid.code.filter(Boolean).length).toBeGreaterThanOrEqual(1);
});

test("an indented code block is one row a line with wrapping off", () => {
  const { laid, rows } = laidOut(["Before the block.", "", `    ${LONG("x")}`].join("\n"), 80);
  expect(rowsOfLine(rows, LONG("x"))).toHaveLength(1);
  expect(laid.wide).toBeGreaterThanOrEqual(120);
  expect(laid.code.filter(Boolean).length).toBe(1);
});

test("an indented code block holding a fence is one row a line with wrapping off", () => {
  const { laid, rows } = laidOut(["Before the block.", "", "    ```", "    inner", "    ```"].join("\n"), 80);
  expect(rowsOfLine(rows, "```")).toHaveLength(2);
  expect(rowsOfLine(rows, "inner")).toHaveLength(1);
  expect(laid.code.filter(Boolean)).toHaveLength(3);
});

test("with wrapping on a ``` block inside a ```` fence still wraps, and nothing is stepped", () => {
  const { laid, rows } = laidOut(["````md", "```js", LONG("a"), "```", "````"].join("\n"), 80, true);
  expect(rowsOfLine(rows, LONG("a"))).toHaveLength(0);
  expect(laid.code.filter(Boolean)).toHaveLength(0);
  expect(laid.wide).toBe(0);
});

test("a body with Windows line endings draws its diff the same", () => {
  const { screen, rowOf, band } = show(DIFF.replace(/\n/g, "\r\n"), 60);
  expect(screen[rowOf("+const b = 3;")]).toBe("  +const b = 3;");
  expect(new Set(band(rowOf("+const b = 3;")))).toEqual(new Set([`${LIGHT.addBg}`]));
});
