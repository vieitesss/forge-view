import { expect, test } from "bun:test";

import { fullPR } from "../fixtures.ts";
import { commit, HEAD } from "./history-testing.ts";
import { palette } from "./palette.ts";
import { bandOf, changed, context, detail, FILES, holdsKeys, LONG, longBody, manyFiles, notes, panesOf, show, type Page } from "./item-view-testing.ts";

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

/** The rows of the right pane the Diff's cursor bands, top to bottom. */
const patchCursor = (page: Page): string[] => {
  const lines = page.screen();
  const x = panesOf(page).divider + 4;
  return lines.filter((_, y) => page.app.cell(x, y).bg === palette().focusBg).map((line) => line.slice(x - 2));
};

/** A PR with `FILES`, on its Diff, with the keys on the History. */
const diffing = (): Page => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files: FILES, commits: [commit(HEAD)] }));
  page.screen();
  page.app.press("3");
  page.app.press("2");
  page.screen();
  return page;
};

test("a click in the Diff focuses it and puts the cursor on the line under the pointer", () => {
  const page = diffing();

  click(page, "extra line");

  expect(holdsKeys(page, "3 Diff")).toBe(true);
  expect(patchCursor(page)).toEqual([expect.stringContaining("extra line")]);
});

test("a click in a scrolled Diff picks the line drawn under the pointer", () => {
  const page = diffing();
  const at = spot(page, "extra line");
  for (let i = 0; i < 4; i++) page.app.wheel(at.x, at.y, "down");
  page.screen();
  const drawn = spot(page, "line 12");

  click(page, drawn);

  expect(patchCursor(page)).toEqual([expect.stringContaining("line 12")]);
  expect(spot(page, "line 12")).toEqual(drawn);
});

test("a click on the second row of a wrapped Diff line picks that line, and the view stays", () => {
  const page = diffing();
  page.app.press("3");
  page.app.press("w");
  page.app.press("2");
  const second = spot(page, "word19");
  const first = spot(page, "word0");
  expect(second.y).toBeGreaterThan(first.y);

  click(page, second);

  expect(patchCursor(page)).toContainEqual(expect.stringContaining("word0 "));
  expect(patchCursor(page)).toContainEqual(expect.stringContaining("word19"));
  expect(spot(page, "word19")).toEqual(second);
});

test("a click on a row the pane cuts moves the view just enough to show all of it", () => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  const files = [changed("a.ts", `@@ -1,30 +1,31 @@\n+${LONG}\n${context(30).split("\n").slice(1).join("\n")}`)];
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files, commits: [commit(HEAD)] }));
  page.screen();
  page.app.press("3");
  page.app.press("w");
  const at = spot(page, "line 5");
  // One report is 3 rows: the header, the hunk and the wrapped line's first row.
  page.app.wheel(at.x, at.y, "down");
  page.screen();
  expect(page.text()).not.toContain("word0 ");

  click(page, "word19");

  expect(page.text()).toContain("word0 ");
  expect(page.text()).not.toContain("▾ a.ts");
});

test("a click ends a Selection made with `V`", () => {
  const page = diffing();
  click(page, "extra line");
  page.app.press("V");
  page.app.press("k");

  click(page, "same line");
  page.app.press("j");

  expect(patchCursor(page)).toEqual([expect.stringContaining("old line")]);
});

test("a second click on a History commit does what `enter` does there", () => {
  const keyed = diffing();
  click(keyed, "Fix the thing");
  keyed.app.press("enter");
  const clicked = diffing();
  click(clicked, "Fix the thing");
  const once = clicked.text();

  click(clicked, "Fix the thing");

  expect(clicked.text()).not.toBe(once);
  expect(clicked.text()).toBe(keyed.text());
});

test("a second click on a file in Files opens it as `enter` does", () => {
  const keyed = diffing();
  click(keyed, "    other.ts");
  keyed.app.press("enter");
  const clicked = diffing();
  click(clicked, "    other.ts");

  click(clicked, "    other.ts");

  expect(holdsKeys(clicked, "3 Diff")).toBe(true);
  expect(clicked.text()).toBe(keyed.text());
});

test("a second click on a folder folds it, and the next pair unfolds it", () => {
  const page = diffing();
  const at = spot(page, "▾ src/ ");
  click(page, "▾ src/ ");
  expect(page.text()).toContain("app auth.ts             +1");

  click(page, "▾ src/ ");

  expect(page.text()).not.toContain("app auth.ts             +1");

  // The folded folder's row now draws the closed mark, where the open one stood.
  const folded = { x: at.x, y: spot(page, "src/ ").y };
  click(page, folded);
  click(page, folded);

  expect(page.text()).toContain("app auth.ts             +1");
});

test("a second click on a Diff line does nothing", () => {
  const page = diffing();
  click(page, "extra line");
  const once = page.text();

  click(page, "extra line");

  expect(page.text()).toBe(once);
});

/** What may come between two clicks on `other.ts`, each of which leaves the second a first click. */
const BETWEEN: Record<string, (page: Page) => void> = {
  "a key": (page) => page.app.press("x"),
  "a wheel": (page) => page.app.wheel(spot(page, "extra line").x, spot(page, "extra line").y, "down"),
  "a press elsewhere": (page) => click(page, { x: 2, y: 29 }),
  "a press of another button": (page) => page.app.input("\x1b[<2;1;1M\x1b[<2;1;1m"),
  "a press on the divider": (page) => click(page, { x: panesOf(page).divider, y: panesOf(page).titles + 2 }),
};

for (const [what, between] of Object.entries(BETWEEN)) {
  test(`${what} between two clicks on a row leaves the second a first click`, () => {
    const page = diffing();
    click(page, "    other.ts");
    between(page);
    page.screen();

    click(page, "    other.ts");

    expect(holdsKeys(page, "4 Files")).toBe(true);
  });
}

test("a click on a row only the keyboard had reached is a first click", () => {
  const page = diffing();
  page.app.press("4");
  page.app.press("j");
  page.screen();

  click(page, "app auth.ts             +1");

  expect(holdsKeys(page, "4 Files")).toBe(true);
});

test("rows that changed between two clicks leave the second a first click", () => {
  const page = diffing();
  click(page, "    other.ts");
  const files = [...FILES, changed("zz.ts", context(2))];
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files, commits: [commit(HEAD)] }));
  expect(page.text()).toContain("zz.ts");

  click(page, "    other.ts");

  expect(holdsKeys(page, "4 Files")).toBe(true);
});
