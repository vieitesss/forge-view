import { expect, test } from "bun:test";
import { createTestApp } from "tui";

import type { CheckRun } from "../github/index.ts";
import { whenHighlighted } from "../highlight.ts";
import { NF, flagWords } from "./icons.ts";
import { markdownLines } from "./markdown.ts";
import { drawPreview, type PreviewSubject } from "./preview.ts";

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
    labels: [],
    title: "A PR title",
    body: "body",
    author: "alice",
    updatedAt: "2026-12-10T10:00:00Z",
    url: "https://example.com/1",
    links: [],
  },
  mark: { glyph: NF.pullRequest, tone: "ok", word: "open" },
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
        { top: 0, max: 0, page: 5, wrap: true, left: 0, leftmost: 0 },
        false,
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

/** A body with a ```ts block whose first line is a keyword: the theme colours `const` apart from the
 * rest of the line, so a cell says which of the two the block drew. */
const TS = ["Before the block.", "", "```ts", "const count = 1;", "```", "", "After the block."].join("\n");

/** github-light-default's and github-dark-default's colour for a keyword, which `const` is and the
 * rest of a line is not (github-dark-default's number, for the block whose tab is widened under its
 * tokens). */
const KEYWORD = { light: "#cf222e", dark: "#ff7b72" } as const;

/** A promise that settles once the highlighter has landed, whether it already had or not. */
const highlighted = (): Promise<void> =>
  new Promise((resolve) => {
    if (!whenHighlighted(resolve)) resolve();
  });

test("the Preview draws labels under the flags, in their place without flags, and no row without them", () => {
  const labels = [
    { name: "bug", color: "d73a4a" },
    { name: "documentation", color: "0075ca" },
  ];
  const drawn = (subject: PreviewSubject, rows = 20) => {
    const app = createTestApp({
      columns: 100,
      rows,
      view: (frame) =>
        drawPreview(
          frame,
          { x: 0, y: 0, columns: 100, rows },
          subject,
          Date.parse("2026-12-10T12:00:00Z"),
          markdownLines(),
          { top: 0, max: 0, page: 5, wrap: true, left: 0, leftmost: 0 },
          false,
        ),
    });
    return { app, rows: app.screen() };
  };

  const flagged = drawn({ ...THREE_FLAGS, item: { ...THREE_FLAGS.item, labels } });
  const flagsY = flagged.rows.findIndex((row) => row.includes("review needed"));
  const labelsY = flagged.rows.findIndex((row) => row.includes("bug") && row.includes("documentation"));
  expect(labelsY).toBe(flagsY + 1);
  const labelRow = flagged.rows[labelsY]!;
  expect(labelRow.indexOf("bug")).toBeLessThan(labelRow.indexOf("documentation"));
  expect(flagged.app.cell(labelRow.indexOf("bug"), labelsY).bg).toBe("#d73a4a");
  const bodyY = flagged.rows.findIndex((row) => row.includes("body"));
  expect(bodyY - labelsY).toBe(2);
  expect(flagged.rows[labelsY + 1]!.slice(1, -1).trim()).toBe("");

  const unflagged = drawn({ ...THREE_FLAGS, item: { ...THREE_FLAGS.item, labels }, flags: [], links: 0 });
  const authorY = unflagged.rows.findIndex((row) => row.includes("alice · updated"));
  const aloneY = unflagged.rows.findIndex((row) => row.includes("bug") && row.includes("documentation"));
  expect(aloneY).toBe(authorY + 1);
  const unflaggedBodyY = unflagged.rows.findIndex((row) => row.includes("body"));
  expect(unflaggedBodyY - aloneY).toBe(2);

  const plain = drawn({ ...THREE_FLAGS, item: { ...THREE_FLAGS.item, labels: [] }, flags: [], links: 0 });
  const plainAuthorY = plain.rows.findIndex((row) => row.includes("alice · updated"));
  const plainBodyY = plain.rows.findIndex((row) => row.includes("body"));
  expect(plainBodyY - plainAuthorY).toBe(2);
  expect(plain.rows.join("\n")).not.toContain("bug");
});

test("the Preview keeps the blank row and its scroll mark between labels and the body", () => {
  const body = Array.from({ length: 200 }, () => "alpha").join(" ");
  const subject: PreviewSubject = {
    ...THREE_FLAGS,
    item: {
      ...THREE_FLAGS.item,
      labels: [{ name: "bug", color: "d73a4a" }],
      body,
    },
    flags: [],
    links: 0,
  };
  const app = createTestApp({
    columns: 100,
    rows: 14,
    view: (frame) =>
      drawPreview(
        frame,
        { x: 0, y: 0, columns: 100, rows: 14 },
        subject,
        Date.parse("2026-12-10T12:00:00Z"),
        markdownLines(),
        { top: 1, max: 0, page: 5, wrap: true, left: 0, leftmost: 0 },
        false,
      ),
  });
  const rows = app.screen();
  const labelsY = rows.findIndex((row) => row.includes("bug"));
  const markY = rows.findIndex((row) => row.includes("↑"));
  const firstBodyY = rows.findIndex((row) => row.includes("alpha"));
  expect(labelsY).toBeGreaterThan(0);
  expect(markY).toBe(labelsY + 1);
  expect(rows[markY]).toContain("╌");
  expect(firstBodyY).toBe(markY + 1);
});

test("the Preview draws a body's ```ts block in its language's colours", async () => {
  const subject: PreviewSubject = { ...THREE_FLAGS, item: { ...THREE_FLAGS.item, body: TS } };
  const app = createTestApp({
    columns: 100,
    rows: 30,
    view: (frame) =>
      drawPreview(
        frame,
        { x: 0, y: 0, columns: 100, rows: 30 },
        subject,
        Date.parse("2026-12-10T12:00:00Z"),
        markdownLines(),
        { top: 0, max: 0, page: 5, wrap: true, left: 0, leftmost: 0 },
        false,
      ),
  });
  const rows = app.screen();
  const y = rows.findIndex((row) => row.includes("const count = 1;"));
  expect(y, "the block on screen").toBeGreaterThanOrEqual(0);
  const x = (rows[y] ?? "").indexOf("const");
  await highlighted();
  app.settle();
  expect(app.cell(x, y).fg).toBe(KEYWORD.light);
});
