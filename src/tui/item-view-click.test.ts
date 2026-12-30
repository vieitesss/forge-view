import { expect, test } from "bun:test";

import { fullPR } from "../fixtures.ts";
import { commit, HEAD } from "./history-testing.ts";
import { palette } from "./palette.ts";
import { bandOf, detail, FILES, holdsKeys, longBody, manyFiles, notes, panesOf, show, type Page } from "./item-view-testing.ts";

/** Where `words` first stands on the drawn frame. */
const spot = (page: Page, words: string): { x: number; y: number } => {
  const lines = page.screen();
  const y = lines.findIndex((line) => line.includes(words));
  if (y < 0) throw new Error(`not drawn: ${words}`);
  return { x: lines[y]!.indexOf(words), y };
};

/** A left click on `words`, or on the cell `at`, drawn before and after. */
const click = (page: Page, at: string | { x: number; y: number }): void => {
  const { x, y } = typeof at === "string" ? spot(page, at) : at;
  page.app.click(x, y);
  page.screen();
};

/** The words of the Files tree's row the keys are on: the banded cells left of the divider. */
const treeCursor = (page: Page): string => {
  const lines = page.screen();
  const top = lines.findIndex((line) => line.includes("4 Files"));
  const width = panesOf(page).divider;
  for (let y = top + 1; y < lines.length; y += 1) {
    if (page.app.cell(2, y).bg === palette().focusBg) return lines[y]!.slice(0, width);
  }
  return "";
};

/** A PR with a long body and more History than its pane can hold, drawn once. */
const busy = (): Page => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() }), { files: FILES, comments: notes(30) }));
  page.screen();
  return page;
};

test("a click in the History focuses it and puts the cursor on the entry under the pointer", () => {
  const page = busy();
  expect(holdsKeys(page, "1 Overview")).toBe(true);

  click(page, "user02");

  expect(holdsKeys(page, "2 History")).toBe(true);
  expect(bandOf(page)).toContain("user02");
});

test("a click on a body row of a History entry picks that entry", () => {
  const page = busy();

  click(page, "Note 02");

  expect(bandOf(page)).toContain("user02");
});

test("a click in a scrolled History picks the entry drawn under the pointer", () => {
  const page = busy();
  page.app.press("2");
  page.app.press("G");
  page.app.press("1");

  click(page, "user29");

  expect(bandOf(page)).toContain("user29");
});

test("a click on the Overview's text or a pane's border focuses the pane and moves no cursor", () => {
  const page = busy();
  click(page, "user02");

  click(page, "Line 3 of");

  expect(holdsKeys(page, "1 Overview")).toBe(true);
  page.app.press("2");
  expect(bandOf(page)).toContain("user02");
  page.app.press("1");

  const title = spot(page, "2 History");
  click(page, { x: title.x - 2, y: title.y + 2 });

  expect(holdsKeys(page, "2 History")).toBe(true);
  expect(bandOf(page)).toContain("user02");
});

test("a click on a folded pane's title or the footer does nothing", () => {
  const page = busy();
  page.app.press("H");
  const before = page.text();

  click(page, "History");
  click(page, { x: 2, y: 29 });

  expect(page.text()).toBe(before);
});

test("a click behind the `?` help does nothing", () => {
  const page = busy();
  const at = spot(page, "user02");
  page.app.press("?");
  const before = page.text();

  click(page, at);

  expect(page.text()).toBe(before);
  page.app.press("escape");
  expect(holdsKeys(page, "1 Overview")).toBe(true);
});

test("a press on the divider is no click", () => {
  const page = busy();
  page.app.press("2");
  const banded = bandOf(page);
  const { titles, divider } = panesOf(page);

  click(page, { x: divider, y: titles + 4 });

  expect(holdsKeys(page, "2 History")).toBe(true);
  expect(bandOf(page)).toBe(banded);
});

test("the middle and right buttons do nothing", () => {
  const page = busy();
  const { x, y } = spot(page, "user02");
  const before = page.text();

  for (const button of [1, 2]) page.app.input(`\x1b[<${button};${x + 1};${y + 1}M\x1b[<${button};${x + 1};${y + 1}m`);

  expect(page.text()).toBe(before);
});

/** A PR with more files than the Files pane can hold, drawn once. */
const many = (): Page => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files: manyFiles(40), comments: notes(30), commits: [commit(HEAD)] }));
  page.screen();
  return page;
};

test("a click in Files focuses it and puts the cursor on the row under the pointer", () => {
  const page = many();
  page.app.press("2");

  click(page, "file12.ts");

  expect(holdsKeys(page, "4 Files")).toBe(true);
  expect(treeCursor(page)).toContain("file12.ts");
});

test("a click in a scrolled Files tree picks the row drawn under the pointer", () => {
  const page = many();
  const at = spot(page, "file10.ts");
  page.app.wheel(at.x, at.y, "down");
  page.app.wheel(at.x, at.y, "down");
  page.screen();

  click(page, "file17.ts");

  expect(holdsKeys(page, "4 Files")).toBe(true);
  expect(treeCursor(page)).toContain("file17.ts");
});
