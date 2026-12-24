import { expect, test } from "bun:test";
import { widthOf } from "tui";
import { createTestApp } from "tui";

import type { Label } from "../github/index.ts";
import { drawLabelRow } from "./label-row.ts";

/** The label row drawn into `columns` cells, and the app that drew it. */
const drawnAt = (labels: readonly Label[], columns: number): ReturnType<typeof createTestApp> => {
  const app = createTestApp({
    columns,
    rows: 1,
    view: (frame) => {
      drawLabelRow(frame, { x: 0, y: 0, columns, rows: 1 }, labels);
    },
  });
  app.settle();
  return app;
};

const BUG: Label = { name: "bug", color: "d73a4a" };
const DOCS: Label = { name: "documentation", color: "0075ca" };

test("several labels draw as chips in GitHub's order, each on its own colour", () => {
  const app = drawnAt([BUG, DOCS], 40);
  const row = app.screen()[0] ?? "";

  expect(row).toBe(" bug   documentation");
  // The first chip's cells carry its fill and the ink that reads best on it.
  expect(app.cell(0, 0).bg).toBe("#d73a4a");
  expect(app.cell(1, 0).text).toBe("b");
  expect(app.cell(1, 0).bg).toBe("#d73a4a");
  expect(app.cell(1, 0).fg).toBe("#000000");
  expect(app.cell(5, 0).text).toBe(" ");

  const second = row.indexOf("documentation");
  expect(app.cell(second, 0).bg).toBe("#0075ca");
  expect(app.cell(second, 0).fg).toBe("#ffffff");
});

test("chip ink is black or white, whichever reads better on the label colour", () => {
  const app = drawnAt(
    [
      { name: "white", color: "ffffff" },
      { name: "black", color: "000000" },
      { name: "mid", color: "777777" },
    ],
    60,
  );
  const row = app.screen()[0] ?? "";

  for (const [name, ink] of [
    ["white", "#000000"],
    ["black", "#ffffff"],
    ["mid", "#000000"],
  ] as const) {
    const x = row.indexOf(name);
    expect(app.cell(x, 0).bg, name).toBe(`#${name === "white" ? "ffffff" : name === "black" ? "000000" : "777777"}`);
    expect(app.cell(x, 0).fg, name).toBe(ink);
  }
});

test("labels that do not fit end in a muted +N for the count not shown", () => {
  // Three 4-wide chips and two gaps take 15 columns; at 11 only the first and `+2` fit.
  const labels: Label[] = [
    { name: "bug", color: "d73a4a" },
    { name: "docs", color: "0075ca" },
    { name: "help", color: "008672" },
  ];
  const app = drawnAt(labels, 11);
  const row = app.screen()[0] ?? "";

  expect(row).toBe(" bug  +2");
  // The muted suffix carries no fill, and is dim as the Preview's muted words are.
  expect(app.cell(6, 0).text).toBe("+");
  expect(app.cell(6, 0).bg).toBe("default");
  expect(app.cell(6, 0).dim).toBe(true);
});

test("a long first label that does not fit is cut with `…` so one chip shows", () => {
  const app = drawnAt([{ name: "very-long-label", color: "d73a4a" }], 8);
  const row = app.screen()[0] ?? "";

  expect(row).toBe(" very-…");
});

test("a label after the first is never cut; it goes into +N", () => {
  const app = drawnAt([BUG, { name: "very-long-label", color: "0075ca" }], 14);
  const row = app.screen()[0] ?? "";

  // The first chip fits whole, and the second label is only counted.
  expect(row).toBe(" bug  +1");
  expect(row).not.toContain("…");
});

test("a cut first chip still leaves room for +N when there are labels after it", () => {
  const app = drawnAt([{ name: "very-long-label", color: "d73a4a" }, BUG], 10);
  const row = app.screen()[0] ?? "";

  expect(row).toBe(" very…  +1");
});

test("when not even a cut chip fits, the row shows +N alone", () => {
  const app = drawnAt([{ name: "very-long-label", color: "d73a4a" }], 2);
  const row = app.screen()[0] ?? "";

  expect(row).toBe("+1");
  const both = drawnAt([{ name: "very-long-label", color: "d73a4a" }, BUG], 4);
  expect(both.screen()[0] ?? "").toBe("+2");
});

test("an emoji or CJK label fits the row at every width from 1 to 8", () => {
  for (const name of ["😀😀😀", "漢字漢字"]) {
    for (let columns = 1; columns <= 8; columns += 1) {
      const app = drawnAt([{ name, color: "d73a4a" }], columns);
      const row = app.screen()[0] ?? "";
      expect(widthOf(row), `${name} at ${columns} columns: ${row}`).toBeLessThanOrEqual(columns);
      expect(row.trim(), `${name} at ${columns} columns`).not.toBe("");
    }
  }
});

test("no labels draws nothing", () => {
  const app = drawnAt([], 10);
  expect(app.screen()[0] ?? "").toBe("");
});
