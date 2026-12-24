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
