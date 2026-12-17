import { expect, test } from "bun:test";

import { leftColumn } from "./wide-page.ts";

test("the left column splits its height evenly between History and Files, the right pane beside it", () => {
  const left = leftColumn(
    { x: 1, y: 2, columns: 150, rows: 8 },
    { width: 45, history: "shown", files: "shown", focus: "history" },
  );
  expect(left.history).toEqual({ x: 1, y: 2, columns: 45, rows: 4 });
  expect(left.files).toEqual({ x: 1, y: 6, columns: 45, rows: 4 });
  expect(left.rail).toBeNull();
  expect(left.edge).toBe(46);
  expect(left.historyFolded).toBe(false);
  expect(left.filesFolded).toBe(false);
  expect(left.right).toEqual({ x: 47, y: 2, columns: 104, rows: 8 });
});

test("a hidden left pane folds to its title row in its own place and the other takes the rest", () => {
  const filesFolded = leftColumn(
    { x: 0, y: 0, columns: 100, rows: 5 },
    { width: 30, history: "shown", files: "folded", focus: "history" },
  );
  expect(filesFolded.history).toEqual({ x: 0, y: 0, columns: 30, rows: 4 });
  expect(filesFolded.files).toEqual({ x: 0, y: 4, columns: 30, rows: 1 });
  expect(filesFolded.historyFolded).toBe(false);
  expect(filesFolded.filesFolded).toBe(true);

  const historyFolded = leftColumn(
    { x: 0, y: 0, columns: 100, rows: 5 },
    { width: 30, history: "folded", files: "shown", focus: "files" },
  );
  expect(historyFolded.history).toEqual({ x: 0, y: 0, columns: 30, rows: 1 });
  expect(historyFolded.files).toEqual({ x: 0, y: 1, columns: 30, rows: 4 });
  expect(historyFolded.historyFolded).toBe(true);
  expect(historyFolded.filesFolded).toBe(false);
});

test("both hidden panes become a one-cell rail and a blank column, with no divider", () => {
  const rail = leftColumn(
    { x: 1, y: 2, columns: 150, rows: 8 },
    { width: 45, history: "folded", files: "folded", focus: "history" },
  );
  expect(rail.history).toBeNull();
  expect(rail.files).toBeNull();
  expect(rail.rail).toEqual({ x: 1, y: 2, columns: 1, rows: 8 });
  expect(rail.edge).toBeNull();
  expect(rail.right).toEqual({ x: 3, y: 2, columns: 148, rows: 8 });
});

test("History alone takes the column, and a page with no Files still rails History when hidden", () => {
  const shown = leftColumn(
    { x: 0, y: 0, columns: 80, rows: 6 },
    { width: 25, history: "shown", files: "absent", focus: "history" },
  );
  expect(shown.history).toEqual({ x: 0, y: 0, columns: 25, rows: 6 });
  expect(shown.files).toBeNull();
  expect(shown.rail).toBeNull();
  expect(shown.right).toEqual({ x: 26, y: 0, columns: 54, rows: 6 });

  const folded = leftColumn(
    { x: 0, y: 0, columns: 80, rows: 6 },
    { width: 25, history: "folded", files: "absent", focus: "history" },
  );
  expect(folded.history).toBeNull();
  expect(folded.files).toBeNull();
  expect(folded.rail).toEqual({ x: 0, y: 0, columns: 1, rows: 6 });
  expect(folded.edge).toBeNull();
  expect(folded.right).toEqual({ x: 2, y: 0, columns: 78, rows: 6 });
});

test("the left column stays inside a narrow area and a short height without losing the blank column", () => {
  const narrow = leftColumn(
    { x: 3, y: 4, columns: 10, rows: 3 },
    { width: 20, history: "shown", files: "shown", focus: "history" },
  );
  expect(narrow.history).toEqual({ x: 3, y: 4, columns: 9, rows: 2 });
  expect(narrow.files).toEqual({ x: 3, y: 6, columns: 9, rows: 1 });
  expect(narrow.edge).toBe(12);
  expect(narrow.right).toEqual({ x: 13, y: 4, columns: 0, rows: 3 });

  const shortFolded = leftColumn(
    { x: 0, y: 0, columns: 10, rows: 2 },
    { width: 4, history: "folded", files: "shown", focus: "files" },
  );
  expect(shortFolded.history).toEqual({ x: 0, y: 0, columns: 4, rows: 1 });
  expect(shortFolded.files).toEqual({ x: 0, y: 1, columns: 4, rows: 1 });
  expect(shortFolded.right).toEqual({ x: 5, y: 0, columns: 5, rows: 2 });
});

test("on fewer than six rows one shown left pane opens and the other folds, keeping the keys' pane open unless the right pane has them", () => {
  for (const focus of ["history", "files", "diff"] as const) {
    for (let rows = 1; rows <= 6; rows += 1) {
      const left = leftColumn(
        { x: 0, y: 0, columns: 20, rows },
        { width: 6, history: "shown", files: "shown", focus },
      );
      expect(left.rail).toBeNull();
      if (rows === 6) {
        expect(left.history).toEqual({ x: 0, y: 0, columns: 6, rows: 3 });
        expect(left.files).toEqual({ x: 0, y: 3, columns: 6, rows: 3 });
        expect(left.historyFolded).toBe(false);
        expect(left.filesFolded).toBe(false);
      } else if (focus === "files") {
        expect(left.history).toEqual({ x: 0, y: 0, columns: 6, rows: 1 });
        expect(left.files).toEqual({ x: 0, y: 1, columns: 6, rows: rows - 1 });
        expect(left.historyFolded).toBe(true);
        expect(left.filesFolded).toBe(false);
      } else {
        expect(left.history).toEqual({ x: 0, y: 0, columns: 6, rows: rows - 1 });
        expect(left.files).toEqual({ x: 0, y: rows - 1, columns: 6, rows: 1 });
        expect(left.historyFolded).toBe(false);
        expect(left.filesFolded).toBe(true);
      }
      expect(left.edge).toBe(6);
      expect(left.right).toEqual({ x: 7, y: 0, columns: 13, rows });
    }
  }
});

test("the left column leaves the area whole when the page has neither pane", () => {
  const none = leftColumn(
    { x: 2, y: 1, columns: 40, rows: 5 },
    { width: 20, history: "absent", files: "absent", focus: "history" },
  );
  expect(none.history).toBeNull();
  expect(none.files).toBeNull();
  expect(none.rail).toBeNull();
  expect(none.edge).toBeNull();
  expect(none.right).toEqual({ x: 2, y: 1, columns: 40, rows: 5 });
});
