import { expect, test } from "bun:test";

import { fullPR } from "../fixtures.ts";
import { commit, HEAD } from "./history-testing.ts";
import { drag, selected } from "./mouse-testing.ts";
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

/** The frame the keys leave: `focus` takes them to a list, `keys` move its cursor, `back` leaves it,
 * drawing after each. */
const keyed = (make: () => Page, focus: string, keys: string[], back = "1"): string => {
  const page = make();
  for (const key of [focus, ...keys, back]) {
    page.app.press(key);
    page.screen();
  }
  return page.text();
};

test("a wheel report over the History moves its cursor one entry, as `j` and `k` do, and leaves the keys", () => {
  const page = busy();
  const at = inside(page, "2 History");

  wheel(page, at, "down", 12);
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  expect(page.text()).toBe(keyed(busy, "2", Array(12).fill("j")));

  wheel(page, at, "up", 5);
  expect(page.text()).toBe(keyed(busy, "2", [...Array(12).fill("j"), ...Array(5).fill("k")]));
});

test("the wheel over a pane forgets a half `g`, also at its list's end", () => {
  const page = busy();
  page.app.press("2");
  page.app.press("G");
  const atEnd = page.text();

  page.app.press("g");
  wheel(page, inside(page, "2 History"), "down");
  page.app.press("g");

  expect(page.text()).toBe(atEnd);
});

test("the wheel stops at the History's first and last entry", () => {
  const page = busy();
  const at = inside(page, "2 History");
  const top = page.text();

  wheel(page, at, "up", 5);
  expect(page.text()).toBe(top);

  wheel(page, at, "down", 100);
  expect(page.text()).toBe(keyed(busy, "2", ["G"]));
  wheel(page, at, "up");
  expect(page.text()).toBe(keyed(busy, "2", ["G", "k"]));
});

test("over a History shorter than its pane the wheel moves the cursor and no line", () => {
  const short = (): Page => {
    const page = show({ rows: 30 });
    page.store.track("acme/busy");
    page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files: FILES, comments: notes(2) }));
    page.screen();
    return page;
  };
  const page = short();

  wheel(page, inside(page, "2 History"), "down");
  page.app.press("2");
  const moved = bandOf(page);
  const fresh = short();
  fresh.app.press("2");
  expect(moved).not.toBe(bandOf(fresh));
  fresh.app.press("j");
  expect(page.text()).toBe(fresh.text());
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

/** The frame with the keys put on the tree, after `keys`. */
const onTree = (page: Page, ...keys: string[]): string => {
  for (const key of ["4", ...keys]) {
    page.app.press(key);
    page.screen();
  }
  return page.text();
};

/** The `forest` on its Diff, the keys on the patch. */
const read = (): Page => {
  const page = forest();
  page.app.press("3");
  page.screen();
  return page;
};

test("a wheel report over the Files tree moves its cursor one row, as `j` and `k` do, whichever pane has the keys", () => {
  for (const focus of ["2", "3"]) {
    const page = read();
    page.app.press(focus);
    page.screen();
    const at = inside(page, "4 Files");

    wheel(page, at, "down", 30);
    expect(holdsKeys(page, focus === "2" ? "2 History" : "3 Diff")).toBe(true);
    expect(onTree(page), focus).toBe(onTree(read(), ...Array<string>(30).fill("j")));
  }
});

test("the wheel stops at the tree's first and last row, and `j` goes on from where it left the cursor", () => {
  const page = read();
  const at = inside(page, "4 Files");
  const top = tree(page);

  wheel(page, at, "up", 5);
  expect(tree(page)).toEqual(top);
  wheel(page, at, "down", 100);
  expect(onTree(page)).toBe(onTree(read(), "G"));
  page.app.press("3");
  page.screen();
  wheel(page, at, "down", 3);
  wheel(page, at, "up", 100);
  wheel(page, at, "down", 2);
  expect(onTree(page, "j")).toBe(onTree(read(), "g", "g", "j", "j", "j"));
});

/** The tree's row the cursor marks while the keys are elsewhere. */
const marked = (page: Page): string | undefined => {
  const { y } = spot(page, "4 Files");
  return tree(page).find((_, row) => page.app.cell(4, y + 1 + row).bg === palette().markBg);
};

test("the tree's wheeled cursor stays over a key and a refresh, until the patch's cursor or the keys move", () => {
  const page = read();
  const first = marked(page);
  wheel(page, inside(page, "4 Files"), "down", 3);
  const moved = marked(page);
  expect(moved).not.toBe(first);

  page.app.press("w");
  expect(marked(page)).toBe(moved);
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() }), { files: manyFiles(40), commits: [commit(HEAD)], comments: notes(3) }));
  expect(marked(page)).toBe(moved);

  page.app.press("j");
  expect(marked(page)).toBe(first);
});

test("over a tree shorter than its pane, beside the Overview, the wheel moves the cursor alone", () => {
  const page = busy();
  const first = marked(page);
  const rows = tree(page).map((row) => row.trim());

  wheel(page, inside(page, "4 Files"), "down");

  expect(marked(page)).not.toBe(first);
  expect(tree(page).map((row) => row.trim())).toEqual(rows);
  expect(holdsKeys(page, "1 Overview")).toBe(true);
});

test("a Selection made with `V` stays while the wheel moves the tree's cursor", () => {
  const page = patched();
  page.app.press("3");
  for (const key of ["j", "j", "V", "j"]) page.app.press(key);
  const lines = selected(page);
  expect(lines).not.toEqual([]);

  const first = marked(page);
  wheel(page, inside(page, "4 Files"), "up");
  wheel(page, inside(page, "2 History"), "down", 3);

  expect(marked(page)).not.toBe(first);
  expect(selected(page)).toEqual(lines);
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

test("with both left panes hidden the wheel still scrolls the Diff, and a drag selects its lines", () => {
  const page = patched();
  page.app.press("H");
  page.app.press("F");
  page.screen();

  const before = patch(page);
  wheel(page, "line 10", "down");
  expect(patch(page).slice(0, -3)).toEqual(before.slice(3));
  drag(page, "line 10", "line 12");

  expect(selected(page)).toEqual(["line 10", "line 11", "line 12"]);
});
