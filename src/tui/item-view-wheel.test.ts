import { expect, test } from "bun:test";

import { fullPR } from "../fixtures.ts";
import { commit, HEAD } from "./history-testing.ts";
import { palette } from "./palette.ts";
import { bandOf, changed, context, detail, FILES, holdsKeys, LONG, longBody, notes, scrollable, show, type Page, manyFiles } from "./item-view-testing.ts";

/** Where `words` first stands on the drawn frame. */
const spot = (page: Page, words: string): { x: number; y: number } => {
  const lines = page.screen();
  const y = lines.findIndex((line) => line.includes(words));
  if (y < 0) throw new Error(`not drawn: ${words}`);
  return { x: lines[y]!.indexOf(words), y };
};

/** `times` wheel reports over `words`, or over the cell `at`. */
const wheel = (page: Page, at: string | { x: number; y: number }, direction: "up" | "down", times = 1): void => {
  const { x, y } = typeof at === "string" ? spot(page, at) : at;
  for (let i = 0; i < times; i++) page.app.wheel(x, y, direction);
};

test("the wheel over the Overview scrolls it 3 rows a report, whichever pane has the keys", () => {
  const page = scrollable();
  page.app.press("2");
  expect(holdsKeys(page, "2 History")).toBe(true);

  wheel(page, "Line 3 of", "down");

  expect(page.text()).not.toContain("Line 1 of");
  expect(page.screen().some((line) => line.includes("Line 3 of"))).toBe(true);
  expect(holdsKeys(page, "2 History")).toBe(true);
});

/** A PR with a long body and more History than its pane can hold, drawn once. */
const busy = (): Page => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() }), { files: FILES, comments: notes(30) }));
  page.screen();
  return page;
};

/** A cell two rows under the title of a pane, inside its border. */
const inside = (page: Page, title: string): { x: number; y: number } => {
  const { x, y } = spot(page, title);
  return { x: x + 2, y: y + 2 };
};

test("the wheel over the History moves its view and leaves the cursor, until a key moves it", () => {
  const page = busy();
  page.app.press("2");
  const banded = bandOf(page);
  page.app.press("1");
  const before = page.text();

  wheel(page, inside(page, "2 History"), "down", 8);

  expect(page.text()).not.toBe(before);
  page.app.press("2");
  expect(bandOf(page)).toBe("");
  page.app.press("j");
  expect(bandOf(page)).not.toBe("");
  expect(bandOf(page)).not.toBe(banded);
});

test("a cursor already at the first History entry comes back on `k`", () => {
  const page = busy();
  page.app.press("2");
  const banded = bandOf(page);

  wheel(page, inside(page, "2 History"), "down", 8);
  expect(bandOf(page)).toBe("");
  page.app.press("k");

  expect(bandOf(page)).toBe(banded);
});

test("the wheel stops at the History's first line and last page", () => {
  const page = busy();
  const at = inside(page, "2 History");
  const top = page.text();

  wheel(page, at, "up", 5);
  expect(page.text()).toBe(top);

  wheel(page, at, "down", 100);
  const bottom = page.text();
  wheel(page, at, "down");
  expect(page.text()).toBe(bottom);
  // No rows were stored past the end: one report back moves the view at once.
  wheel(page, at, "up");
  expect(page.text()).not.toBe(bottom);

  wheel(page, at, "up", 100);
  expect(page.text()).toBe(top);
});

test("a History the wheel moved stays there over a key in another pane and a refresh", () => {
  const page = busy();
  wheel(page, inside(page, "2 History"), "down", 4);
  /** The History pane's own rows: its borders carry counts, which a refresh changes. */
  const history = (): string[] => page.screen().filter((line) => line.startsWith(" │")).map((line) => line.slice(0, 30));
  const moved = history();

  page.app.press("j");
  expect(history()).toEqual(moved);

  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() }), { files: FILES, comments: notes(31) }));
  expect(history()).toEqual(moved);
});

test("the wheel over a border, the footer or the page behind the help moves nothing", () => {
  const page = busy();
  const title = spot(page, "2 History");
  const before = page.text();

  wheel(page, title, "down");
  wheel(page, { x: title.x + 2, y: page.screen().length - 1 }, "down");
  expect(page.text()).toBe(before);

  page.app.press("?");
  wheel(page, { x: title.x + 2, y: title.y + 2 }, "down", 3);
  page.app.press("escape");
  expect(page.text()).toBe(before);
});

/** A PR with more files than the tree can hold, under one folder, drawn once. */
const forest = (): Page => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() }), { files: manyFiles(40), commits: [commit(HEAD)] }));
  page.screen();
  return page;
};

/** The Files pane's own rows, without the borders, which say who has the keys. */
const tree = (page: Page): string[] => page.screen().slice(spot(page, "4 Files").y + 1, -3).map((line) => line.slice(2, 35));

test("the wheel over the Files tree moves its view, and `j` brings it back to the cursor", () => {
  const page = forest();
  const before = tree(page);

  wheel(page, inside(page, "4 Files"), "down", 3);
  const moved = tree(page);
  expect(moved).not.toEqual(before);
  page.app.press("4");
  expect(tree(page)).toEqual(moved);

  page.app.press("j");
  // The cursor went from the first file to the second, which the view now leads with.
  expect(tree(page)[1]).toContain("file1.ts");
});

test("`k` on the tree's first row brings a moved view back", () => {
  const page = forest();
  page.app.press("4");
  const before = tree(page);

  wheel(page, inside(page, "4 Files"), "down", 3);
  expect(tree(page)).not.toEqual(before);
  page.app.press("k");

  expect(tree(page)).toEqual(before);
});

test("the wheel stops at the tree's first row and last page", () => {
  const page = forest();
  const at = inside(page, "4 Files");
  const top = tree(page);

  wheel(page, at, "down", 100);
  const bottom = tree(page);
  expect(bottom.join("\n")).toContain("file9.ts");
  wheel(page, at, "up", 100);
  expect(tree(page)).toEqual(top);
});

test("gg, `zz` and a fold place a moved tree", () => {
  const page = forest();
  page.app.press("4");
  for (let i = 0; i < 20; i++) page.app.press("j");
  const followed = tree(page);
  const at = inside(page, "4 Files");

  wheel(page, at, "up", 100);
  page.app.press("z");
  page.app.press("z");
  expect(tree(page)).not.toEqual(followed);
  expect(tree(page).join("\n")).toContain("file27.ts");

  wheel(page, at, "down", 100);
  page.app.press("g");
  page.app.press("g");
  const top = tree(page);
  expect(top.join("\n")).toContain("file0.ts");

  page.app.press("j");
  wheel(page, at, "down", 100);
  page.app.press("h");
  expect(tree(page).join("\n")).toContain("src/app/");
});

/** A PR whose one patch is longer than its pane, on the Diff tab with the keys in the History. */
const patched = (patch = context(80)): Page => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files: [changed("src/a.ts", patch)], commits: [commit(HEAD)] }));
  page.screen();
  page.app.press("3");
  page.app.press("2");
  return page;
};

/** The first cell of the right pane's box, whose title leads with the Overview's tab. */
const rightBox = (page: Page): { x: number; y: number } => {
  const { x, y } = spot(page, "1 Overview");
  return { x: x - 2, y };
};

/** The patch pane's own rows, without its borders. */
const patch = (page: Page): string[] => {
  const { x, y } = rightBox(page);
  return page.screen().slice(y + 1, -3).map((line) => line.slice(x).replace(/[│┃]/gu, "").trimEnd());
};

test("the wheel over the Diff scrolls its patch 3 rows a report and leaves the keys", () => {
  const page = patched();
  const before = patch(page);

  wheel(page, inside(page, "3 Diff"), "down");

  expect(patch(page).slice(0, -3)).toEqual(before.slice(3));
  expect(holdsKeys(page, "2 History")).toBe(true);
});

test("the patch's cursor stays off screen until a key moves it, even at its first line", () => {
  for (const key of ["j", "k"]) {
    const page = patched();
    page.app.press("3");
    const before = patch(page);

    wheel(page, inside(page, "3 Diff"), "down", 5);
    expect(bandOfPatch(page), key).toBe(-1);
    page.app.press(key);

    expect(bandOfPatch(page), key).not.toBe(-1);
    expect(patch(page)[0], key).toBe(before[key === "j" ? 1 : 0]!);
  }
});

/** The row of the patch pane the cursor bands, or -1 when it is out of view. */
const bandOfPatch = (page: Page): number => {
  const { x, y } = rightBox(page);
  const rows = patch(page).length;
  for (let row = 0; row < rows; row++) if (page.app.cell(x + 2, y + 1 + row).bg === palette().focusBg) return row;
  return -1;
};

test("the wheel stops at the patch's first row and last page", () => {
  const page = patched();
  const at = inside(page, "3 Diff");
  const top = patch(page);

  wheel(page, at, "up", 5);
  expect(patch(page)).toEqual(top);
  wheel(page, at, "down", 100);
  const bottom = patch(page);
  expect(bottom.join("\n")).toContain("line 80");
  expect(bottom.at(-1)).toContain("line 80");
  wheel(page, at, "up");
  expect(patch(page).slice(3)).toEqual(bottom.slice(0, -3));
  wheel(page, at, "up", 100);
  expect(patch(page)).toEqual(top);
});

test("over wrapped lines a report still moves 3 rows, not 3 lines", () => {
  const long = `@@ -1,30 +1,30 @@\n${Array.from({ length: 30 }, (_, i) => ` ${i} ${LONG} ${LONG}`).join("\n")}`;
  const page = patched(long);
  page.app.press("3");
  page.app.press("w");
  const at = inside(page, "3 Diff");
  let before = patch(page);

  for (let i = 0; i < 6; i++) {
    wheel(page, at, "down");
    expect(patch(page).slice(0, -3), `report ${i}`).toEqual(before.slice(3));
    before = patch(page);
  }
  for (let i = 0; i < 6; i++) {
    wheel(page, at, "up");
    expect(patch(page).slice(3), `report ${i}`).toEqual(before.slice(0, -3));
    before = patch(page);
  }
});

test("a Note's box scrolls a row at a time, and nothing moves the page under the composer", () => {
  const page = patched();
  page.app.press("3");
  page.app.press("j");
  page.app.press("j");
  const at = inside(page, "3 Diff");
  page.app.press("c");
  page.app.type("one");
  for (const word of ["two", "three", "four", "five"]) {
    page.app.press("enter");
    page.app.press("enter");
    page.app.type(word);
  }
  const composing = page.text();
  wheel(page, at, "down", 3);
  expect(page.text()).toBe(composing);
  page.app.press("ctrl+s");

  let before = patch(page);
  for (let i = 0; i < 6; i++) {
    wheel(page, at, "down");
    expect(patch(page).slice(0, -3), `report ${i}`).toEqual(before.slice(3));
    before = patch(page);
  }
});

test("a patch the wheel moved stays over a key in another pane and a refresh, until a jump places it", () => {
  const page = patched();
  wheel(page, inside(page, "3 Diff"), "down", 5);
  const moved = patch(page);

  page.app.press("j");
  expect(patch(page)).toEqual(moved);
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files: [changed("src/a.ts", context(80))], commits: [commit(HEAD)], comments: notes(3) }));
  expect(patch(page)).toEqual(moved);

  page.app.press("3");
  page.app.press("z");
  page.app.press("z");
  expect(patch(page)).not.toEqual(moved);
  wheel(page, inside(page, "3 Diff"), "down", 5);
  page.app.press("{");
  expect(patch(page).join("\n")).toContain("@@ -1,80");
});
