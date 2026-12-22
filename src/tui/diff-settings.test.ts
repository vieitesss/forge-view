// The Diff's remembered choices on a page under another: `F`, `s` and `w` pressed on the page above
// show on the one below when it comes back, as if they had been pressed on it.

import { expect, test } from "bun:test";

import { fullPR } from "../fixtures.ts";
import { commit, HEAD } from "./history-testing.ts";
import { changed, context, detail, link, LONG, show, type Page } from "./item-view-testing.ts";

/** A first file longer than the pane whose lines pair up in Split and wrap when asked, so both
 * choices move every row under them. */
const FILES = [
  changed("src/claims.ts", ["@@ -1,60 +1,60 @@", ...Array.from({ length: 30 }, (_, i) => ` same ${i}\n-old ${i}\n+new ${i} ${LONG}`)].join("\n")),
  changed("src/other.ts", context(30)),
];

/** The first PR's page after `keys`: #7, whose Links open #8 over it. */
const under = (columns: number, keys: string[]): Page => {
  const page = show({ columns, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { links: [link(8, "closing")] }), { files: FILES, commits: [commit(HEAD)] }));
  page.store.putItem("acme/busy", 8, detail(fullPR("acme/busy", 8), { files: FILES, commits: [commit(HEAD)] }));
  page.text();
  for (const key of keys) page.app.press(key);
  page.text();
  return page;
};

/** Presses `key` on the Diff of #8, opened over `page`, and leaves #8 on top. */
const pressAbove = (page: Page, key: string): void => {
  for (const each of ["L", "enter", "3", key]) page.app.press(each);
  expect(page.screen()[0]).toContain("#8");
};

/** Leaves the page above with esc and types `keys`, all in one read of the terminal: the first of them
 * reaches the page under it before that page has drawn. */
const backTyping = (page: Page, keys: string): void => page.app.input(`\x1b[27u${keys}`);

/** The screen of #7 once `key` was pressed on #8 above it, and the one it draws when `key` is pressed
 * on it directly: the first must be the second. */
const bothWays = (columns: number, keys: string[], key: string): { before: string; back: string; direct: string } => {
  const page = under(columns, keys);
  const before = page.text();
  pressAbove(page, key);
  page.app.press("q");
  const back = page.text();
  const other = under(columns, keys);
  other.app.press(key);
  return { before, back, direct: other.text() };
};

/** Keys that leave the patch's cursor well past the first pane of rows. */
const DEEP = ["3", ...Array<string>(6).fill("d")];

for (const columns of [160, 120]) {
  test(`at ${columns} columns the page under another comes back with the Files choice made above it`, () => {
    const { before, back, direct } = bothWays(columns, ["4"], "F");
    expect(before).toContain("┏ 4 Files");
    expect(back).not.toMatch(/[┌┏] 4 Files/u);
    expect(back).toMatch(/┏ .*3 Diff/u);
    expect(back).toBe(direct);
  });

  test(`at ${columns} columns the page under another comes back in the Split chosen above it, at its place`, () => {
    const { before, back, direct } = bothWays(columns, DEEP, "s");
    expect(before).not.toMatch(/old \d+ +│/u);
    expect(back).toMatch(/old \d+ +│/u);
    expect(back).toBe(direct);
  });

  test(`at ${columns} columns the page under another comes back with the wrap chosen above it, at its place`, () => {
    // Stepped sideways first: a wrapped line shows every column, so the step goes with the cut.
    const { before, back, direct } = bothWays(columns, [...DEEP, "l"], "w");
    expect(before).not.toContain("↳");
    expect(back).toContain("↳");
    expect(back).toBe(direct);
  });

  test(`at ${columns} columns the first key back acts on the patch when the page above hid Files`, () => {
    const page = under(columns, ["3", "4"]);
    pressAbove(page, "F");
    backTyping(page, "j");
    const direct = under(columns, ["3", "4", "F", "j"]);
    expect(page.text()).toMatch(/┏ .*3 Diff/u);
    expect(page.text()).toBe(direct.text());
  });

  test(`at ${columns} columns the first gg back goes to the patch's top when the page above hid Files`, () => {
    const page = under(columns, [...DEEP, "4"]);
    pressAbove(page, "F");
    backTyping(page, "gg");
    const direct = under(columns, [...DEEP, "4", "F", "g", "g"]);
    expect(page.text()).toBe(direct.text());
  });

  for (const [key, setting, value] of [["s", "tui.diff.view", "stacked"], ["w", "tui.diff.wrap", "off"]] as const) {
    test(`at ${columns} columns the first ${key} back turns off what the page above turned on`, () => {
      const page = under(columns, ["3"]);
      const before = page.text();
      pressAbove(page, key);
      backTyping(page, key);
      expect(page.store.setting(setting)).toBe(value);
      expect(page.text()).toBe(before);
    });
  }

  test(`at ${columns} columns the first F back shows the Files the page above hid`, () => {
    const page = under(columns, ["3"]);
    const before = page.text();
    pressAbove(page, "F");
    page.app.press("q");
    page.app.press("F");
    expect(page.store.setting("tui.diff.tree")).toBe("shown");
    expect(page.text()).toBe(before);
  });
}

/** The columns the Files tree's box takes of the screen. */
const treeColumns = (page: Page): number => /[┌┏] 4 Files.*?[┐┓]/u.exec(page.text())![0].length;

test("at 120 columns the page under another comes back with the tree's width chosen above it", () => {
  const page = under(120, ["3"]);
  const share = treeColumns(page);
  pressAbove(page, ">");
  page.app.press("q");
  expect(treeColumns(page)).toBe(share + 4);

  // `=` above puts the share back, and the first `>` back steps from it.
  pressAbove(page, "=");
  backTyping(page, "z");
  expect(treeColumns(page)).toBe(share);
  page.app.press(">");
  expect(treeColumns(page)).toBe(share + 4);
});

test("at 120 columns a drag on the page above is the width the page under it comes back with", () => {
  const page = under(120, ["3"]);
  const share = treeColumns(page);
  pressAbove(page, "0");
  // The edge is the blank column past the page's margin and the tree; the mouse counts from 1.
  page.app.input(`\x1b[<0;${share + 2};12M`);
  page.app.input(`\x1b[<32;${share + 8};12M`);
  // Until the button lets go the width is the drag's own, and the store has none.
  expect(treeColumns(page)).toBe(share + 6);
  expect(page.store.setting("tui.diff.treeWidth")).toBeNull();
  page.app.input(`\x1b[<0;${share + 8};12m`);
  expect(page.store.setting("tui.diff.treeWidth")).toBe(String(share + 6));
  page.app.press("q");
  expect(treeColumns(page)).toBe(share + 6);
});

test("a drag the narrow page's tree loses leaves the stored width", () => {
  const page = under(120, ["3"]);
  const share = treeColumns(page);
  page.app.input(`\x1b[<0;${share + 2};12M`);
  page.app.input(`\x1b[<32;${share + 8};12M`);
  expect(treeColumns(page)).toBe(share + 6);
  page.app.press("1");
  page.app.press("3");
  expect(treeColumns(page)).toBe(share);
  expect(page.store.setting("tui.diff.treeWidth")).toBeNull();
});

test("a page narrowed below 150 columns draws the tree at the width chosen on the wide one", () => {
  const page = under(160, ["3", ">"]);
  const wide = treeColumns(page);
  page.app.resize(120, 30);
  expect(treeColumns(page)).toBe(wide);
});

for (const key of ["s", "w"]) {
  test(`${key} on the page above ends the selection of the page under it, whose rows it moved`, () => {
    const page = under(160, ["3", "j", "j", "V", "j", "j"]);
    pressAbove(page, key);
    backTyping(page, "c");
    expect(page.text()).toMatch(/Note on src\/claims\.ts line \d/u);
  });
}

test("one draw reads the settings as often for a long patch as for a short one", () => {
  // Reading a setting is a query: the draw takes each choice once and hands it to its rows.
  const reads = (lines: number): number => {
    const page = show({ columns: 160, rows: 30 });
    page.store.track("acme/busy");
    page.store.putSetting("tui.diff.wrap", "on");
    page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files: [changed("src/long.unknownext", context(lines))], commits: [commit(HEAD)] }));
    page.app.press("3");
    page.text();
    const { setting } = page.store;
    let count = 0;
    page.store.setting = (key) => {
      count += 1;
      return setting(key);
    };
    page.text();
    return count;
  };
  const short = reads(2);
  expect(short).toBeGreaterThan(0);
  expect(reads(2000)).toBe(short);
});

test("Files hidden above widens the patch into Split, which ends the selection of the page under it", () => {
  // No view was ever chosen: the patch follows its width, 110 columns beside Files and 156 without.
  const page = under(160, ["3", "j", "j", "V", "j", "j"]);
  for (const each of ["L", "enter", "H", "F", "q"]) page.app.press(each);
  expect(page.text()).toMatch(/same \d+ .*│/u);
  expect(page.store.setting("tui.diff.view")).toBeNull();
  page.app.press("c");
  expect(page.text()).toMatch(/Note on src\/claims\.ts line \d/u);
});

test("a page whose files changed while it was under another is built again with the choice made above it", () => {
  const page = under(160, ["3"]);
  pressAbove(page, "w");
  const files = [changed("src/new.ts", `@@ -1,1 +1,1 @@\n+${LONG} ${LONG}`)];
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files, commits: [commit(HEAD)] }));
  page.app.press("q");
  expect(page.text()).toContain("new.ts");
  expect(page.text()).toContain("↳");
});
