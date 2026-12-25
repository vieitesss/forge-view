// The Item page at 150 columns or wider: its panes, their focus, the column's width and the mouse.

import { afterEach, expect, test } from "bun:test";
import { defaultTheme } from "tui";

import { fakeClock } from "../fake-clock.ts";
import { fullIssue, fullPR } from "../fixtures.ts";
import { openStore } from "../store/index.ts";
import { bordersOf } from "./borders-testing.ts";
import { commit, HEAD, proseWork } from "./history-testing.ts";
import { bandOf, changed, context, detail, FILES, holdsKeys, link, longBody, manyFiles, notes, panesOf, show, withFiles, withHistory, type Page } from "./item-view-testing.ts";
import { ITEM_HISTORY_SETTING } from "./item-view.ts";
import { LIGHT, usePalette } from "./palette.ts";

/** Each test draws in the light scheme, whatever one it switched to. */
afterEach(() => usePalette(LIGHT));

test("the column width keys are in the footer when it has room, only while the column shows", () => {
  for (const columns of [150, 200]) {
    const page = show({ columns, rows: 30 });
    page.store.track("acme/busy");
    page.store.putItem("acme/busy", 7, withHistory({ files: FILES }));
    const footer = page.screen().at(-1) ?? "";
    expect(footer, `${columns}`).toContain("1/2/3/4 panes");
    expect(footer, `${columns}`).toContain("tab focus");
    expect(footer, `${columns}`).toContain("H history");
    expect(footer, `${columns}`).toContain("F files");
    expect(footer, `${columns}`).toContain("< > = width");

    // Both left panes hidden is the rail: there is no divider to size.
    page.app.press("H");
    page.app.press("F");
    expect(page.screen().at(-1), `${columns}`).not.toContain("< > = width");
  }
});

test("the Item page draws its two columns at 80, 120, 149 and 150 columns, for a PR and an Issue", () => {
  for (const columns of [80, 120, 149, 150]) {
    const pr = show({ columns, rows: 24 });
    pr.store.track("acme/busy");
    pr.store.putItem("acme/busy", 7, withHistory({ files: FILES, commits: [commit(HEAD)] }));
    const prText = pr.text();
    expect(prText, `${columns} PR`).toContain("2 History");
    expect(prText, `${columns} PR`).toContain("4 Files");
    expect(prText, `${columns} PR`).toContain("1 Overview");
    expect(panesOf(pr).divider, `${columns} PR`).toBeGreaterThan(0);

    const issue = show({ columns, rows: 24, number: 12 });
    issue.store.track("acme/busy");
    issue.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { body: "Body of 12" }), { comments: notes(3) }));
    const issueText = issue.text();
    expect(issueText, `${columns} Issue`).toContain("2 History");
    expect(issueText, `${columns} Issue`).toContain("1 Overview");
    expect(issueText, `${columns} Issue`).not.toContain("3 Diff");
    expect(panesOf(issue).divider, `${columns} Issue`).toBeGreaterThan(0);
  }
});

test("at 120 columns the Item page answers tab, 1-4, H, F, < > = and a divider drag", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: FILES, commits: [commit(HEAD)] }));

  // Tab walks History, Files and the Diff, and Shift+Tab walks back.
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  page.app.press("3");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
  page.app.press("tab");
  expect(holdsKeys(page, "2 History")).toBe(true);
  page.app.press("tab");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  page.app.press("tab");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
  page.app.press("shift+tab");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  page.app.press("shift+tab");
  expect(holdsKeys(page, "2 History")).toBe(true);

  // 1 to 4 focus Overview, History, Diff and Files.
  for (const [key, holds] of [
    ["1", "1 Overview"],
    ["2", "2 History"],
    ["3", "3 Diff"],
    ["4", "4 Files"],
  ] as const) {
    page.app.press(key);
    expect(holdsKeys(page, holds), key).toBe(true);
  }

  // H hides History, then shows it again.
  page.app.press("H");
  expect(page.store.setting(ITEM_HISTORY_SETTING)).toBe("hidden");
  expect(page.text()).not.toContain("All changes");
  page.app.press("H");
  expect(page.store.setting(ITEM_HISTORY_SETTING)).toBe("shown");
  expect(page.text()).toContain("All changes");

  // F hides Files, moving the keys to the right pane, then shows it again.
  page.app.press("F");
  expect(page.store.setting("tui.diff.tree")).toBe("hidden");
  expect(page.text()).not.toContain("┌ 4 Files");
  page.app.press("F");
  expect(page.store.setting("tui.diff.tree")).toBe("shown");
  expect(page.text()).toContain("┌ 4 Files");

  // < and > resize the left column, and = restores its share.
  page.app.press("1");
  const initial = panesOf(page).divider;
  page.app.press(">");
  expect(panesOf(page).divider).toBe(initial + 4);
  expect(page.store.setting("tui.diff.treeWidth")).toBe(String(panesOf(page).divider - 1));
  page.app.press("<");
  page.app.press("<");
  expect(panesOf(page).divider).toBe(initial - 4);
  page.app.press("=");
  expect(panesOf(page).divider).toBe(initial);
  expect(page.store.setting("tui.diff.treeWidth")).toBe("");

  // A divider drag moves the split and lets go remembered.
  const before = panesOf(page).divider;
  page.app.input(`\x1b[<0;${before + 1};10M`);
  page.app.input(`\x1b[<32;${before + 13};10M`);
  expect(panesOf(page).divider).toBe(before + 12);
  page.app.input(`\x1b[<0;${before + 13};10m`);
  expect(page.store.setting("tui.diff.treeWidth")).toBe(String(before + 11));
});

test("on the wide page the Overview body is laid out once across frames", () => {
  const work = proseWork();
  try {
    const page = show({ columns: 160, rows: 44 });
    page.store.track("acme/busy");
    page.store.putItem("acme/busy", 7, withHistory());
    page.text();
    page.text();
    // The Overview draws its body beside the History's, and the two caches do not take each other's.
    expect(work.laid("Body of 7")).toBe(1);
  } finally {
    work.restore();
  }
});

/** The whole screen of a wide PR with History, Files and the Diff's files in force. */
const widePR = (columns: number): Page => {
  const page = show({ columns, rows: 16 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: FILES, commits: [commit(HEAD)] }));
  return page;
};

/** The whole screen of a wide Issue with its History. */
const wideIssue = (columns: number): Page => {
  const page = show({ columns, rows: 16, number: 12 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { body: "Body of 12" }), { comments: notes(3) }));
  return page;
};

const whole = (page: Page): string => page.screen().map((line) => line.trimEnd()).join("\n");

test("at 150 columns the PR page draws the whole screen with both panes, each hidden and both hidden", () => {
  const page = widePR(150);
  expect(whole(page)).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                                                          reloading…
      open  acme/busy#7                                                                                                           owner · updated 6m ago
     PR 7
      review needed

     ┌ 2 History · 5 ───────────────────────────┐ ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │   All changes                           │ ┃Body of 7                                                                                            ┃
     │  │                                       │ ┃                                                                                                     ┃
     └──────────── ↓ 18 more lines ─────────────┘ ┃                                                                                                     ┃
     ┌ 4 Files ─────────────────────────────────┐ ┃                                                                                                     ┃
     │                                     +3 −3│ ┃                                                                                                     ┃
     │▾ src/                                    │ ┃                                                                                                     ┃
     │    app auth.ts                      +1 −1│ ┃                                                                                                     ┃
     └───────────── ↓ 2 more lines ─────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    1/2/3/4 panes · tab focus · H history · F files · j k scroll · < > = width · w wrap · L Links (0) · o y link · R reload · / search · ? help · q back"
  `);
  page.app.press("3");
  expect(whole(page)).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                                                          reloading…
      open  acme/busy#7                                                                                                           owner · updated 6m ago
     PR 7
      review needed

     ┌ 2 History · 5 ───────────────────────────┐ ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │   All changes                           │ ┃▾ src/app auth.ts                                                                               +1 −1┃
     │  │                                       │ ┃@@ -1,3 +1,4 @@                                                                                      ┃
     └──────────── ↓ 18 more lines ─────────────┘ ┃   1    1  same line                                                                                 ┃
     ┌ 4 Files ─────────────────────────────────┐ ┃   2      -old line                                                                                  ┃
     │                                     +3 −3│ ┃        2 +new line                                                                                  ┃
     │▾ src/                                    │ ┃        3 +extra line                                                                                ┃
     │    app auth.ts                      +1 −1│ ┃        4 +word0 word1 word2 word3 word4 word5 word6 word7 word8 word9 word10 word11 word12 word13 w»┃
     └───────────── ↓ 2 more lines ─────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 37 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · o y link · R reload · / search · ? help · q back"
  `);

  page.app.press("1");
  page.app.press("H");
  expect(whole(page)).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                                                          reloading…
      open  acme/busy#7                                                                                                           owner · updated 6m ago
     PR 7
      review needed

     ─ 2 History · 5 ──────────────────────────── ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     ┌ 4 Files ─────────────────────────────────┐ ┃Body of 7                                                                                            ┃
     │                                     +3 −3│ ┃                                                                                                     ┃
     │▾ src/                                    │ ┃                                                                                                     ┃
     │    app auth.ts                      +1 −1│ ┃                                                                                                     ┃
     │    other.ts                         +1 −1│ ┃                                                                                                     ┃
     │  pnpm-lock.yaml                     +1 −1│ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     └──────────────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    1/2/3/4 panes · tab focus · H history · F files · j k scroll · < > = width · w wrap · L Links (0) · o y link · R reload · / search · ? help · q back"
  `);
  page.app.press("3");
  expect(whole(page)).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                                                          reloading…
      open  acme/busy#7                                                                                                           owner · updated 6m ago
     PR 7
      review needed

     ─ 2 History · 5 ──────────────────────────── ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     ┌ 4 Files ─────────────────────────────────┐ ┃▾ src/app auth.ts                                                                               +1 −1┃
     │                                     +3 −3│ ┃@@ -1,3 +1,4 @@                                                                                      ┃
     │▾ src/                                    │ ┃   1    1  same line                                                                                 ┃
     │    app auth.ts                      +1 −1│ ┃   2      -old line                                                                                  ┃
     │    other.ts                         +1 −1│ ┃        2 +new line                                                                                  ┃
     │  pnpm-lock.yaml                     +1 −1│ ┃        3 +extra line                                                                                ┃
     │                                          │ ┃        4 +word0 word1 word2 word3 word4 word5 word6 word7 word8 word9 word10 word11 word12 word13 w»┃
     └──────────────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 37 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · o y link · R reload · / search · ? help · q back"
  `);

  page.app.press("1");
  page.app.press("H");
  page.app.press("F");
  expect(whole(page)).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                                                          reloading…
      open  acme/busy#7                                                                                                           owner · updated 6m ago
     PR 7
      review needed

     ┌ 2 History · 5 ───────────────────────────┐ ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │   All changes                           │ ┃Body of 7                                                                                            ┃
     │  │                                       │ ┃                                                                                                     ┃
     │   Fix the thing                         │ ┃                                                                                                     ┃
     │  │ a1b2c3d  owner · 6m ago               │ ┃                                                                                                     ┃
     │  │                                       │ ┃                                                                                                     ┃
     │▾  alambike · changes requested    5h ago│ ┃                                                                                                     ┃
     └──────────── ↓ 14 more lines ─────────────┘ ┃                                                                                                     ┃
     ─ 4 Files ────────────────────────────────── ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    1/2/3/4 panes · tab focus · H history · F files · j k scroll · < > = width · w wrap · L Links (0) · o y link · R reload · / search · ? help · q back"
  `);
  page.app.press("3");
  expect(whole(page)).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                                                          reloading…
      open  acme/busy#7                                                                                                           owner · updated 6m ago
     PR 7
      review needed

     ┌ 2 History · 5 ───────────────────────────┐ ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │   All changes                           │ ┃▾ src/app auth.ts                                                                               +1 −1┃
     │  │                                       │ ┃@@ -1,3 +1,4 @@                                                                                      ┃
     │   Fix the thing                         │ ┃   1    1  same line                                                                                 ┃
     │  │ a1b2c3d  owner · 6m ago               │ ┃   2      -old line                                                                                  ┃
     │  │                                       │ ┃        2 +new line                                                                                  ┃
     │▾  alambike · changes requested    5h ago│ ┃        3 +extra line                                                                                ┃
     └──────────── ↓ 14 more lines ─────────────┘ ┃        4 +word0 word1 word2 word3 word4 word5 word6 word7 word8 word9 word10 word11 word12 word13 w»┃
     ─ 4 Files ────────────────────────────────── ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 37 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · o y link · R reload · / search · ? help · q back"
  `);

  page.app.press("1");
  page.app.press("H");
  expect(whole(page)).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                                                          reloading…
      open  acme/busy#7                                                                                                           owner · updated 6m ago
     PR 7
      review needed

     H ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │ ┃Body of 7                                                                                                                                       ┃
     │ ┃                                                                                                                                                ┃
     │ ┃                                                                                                                                                ┃
     F ┃                                                                                                                                                ┃
     │ ┃                                                                                                                                                ┃
     │ ┃                                                                                                                                                ┃
     │ ┃                                                                                                                                                ┃
     │ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    1/2/3/4 panes · tab focus · H history · F files · j k scroll · w wrap · L Links (0) · o y link · R reload · / search · ? help · q back"
  `);
  page.app.press("3");
  expect(whole(page)).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                                                          reloading…
      open  acme/busy#7                                                                                                           owner · updated 6m ago
     PR 7
      review needed

     H ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │ ┃▾ src/app auth.ts                                                                                                                          +1 −1┃
     │ ┃@@ -1,3 +1,4 @@                                                                                                                                 ┃
     │ ┃   1  same line                                                        │   1  same line                                                         ┃
     F ┃   2 -old line                                                         │   2 +new line                                                          ┃
     │ ┃                                                                       │   3 +extra line                                                        ┃
     │ ┃                                                                       │   4 +word0 word1 word2 word3 word4 word5 word6 word7 word8 word9 word1»┃
     │ ┃▾ src/other.ts                                                                                                                             +1 −1┃
     │ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 36 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · o y link · R reload · / search · ? help · q back"
  `);
});

test("at 200 columns the PR page draws the whole screen with both panes, each hidden and both hidden", () => {
  const page = widePR(200);
  expect(whole(page)).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                                                                                                            reloading…
      open  acme/busy#7                                                                                                                                                             owner · updated 6m ago
     PR 7
      review needed

     ┌ 2 History · 5 ──────────────────────────────────────────┐ ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │   All changes                                          │ ┃Body of 7                                                                                                                               ┃
     │  │                                                      │ ┃                                                                                                                                        ┃
     └──────────────────── ↓ 17 more lines ────────────────────┘ ┃                                                                                                                                        ┃
     ┌ 4 Files ────────────────────────────────────────────────┐ ┃                                                                                                                                        ┃
     │                                                    +3 −3│ ┃                                                                                                                                        ┃
     │▾ src/                                                   │ ┃                                                                                                                                        ┃
     │    app auth.ts                                     +1 −1│ ┃                                                                                                                                        ┃
     └──────────────────── ↓ 2 more lines ─────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    1/2/3/4 panes · tab focus · H history · F files · j k scroll · < > = width · w wrap · L Links (0) · o y link · R reload · / search · ? help · q back"
  `);
  page.app.press("3");
  expect(whole(page)).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                                                                                                            reloading…
      open  acme/busy#7                                                                                                                                                             owner · updated 6m ago
     PR 7
      review needed

     ┌ 2 History · 5 ──────────────────────────────────────────┐ ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │   All changes                                          │ ┃▾ src/app auth.ts                                                                                                                  +1 −1┃
     │  │                                                      │ ┃@@ -1,3 +1,4 @@                                                                                                                         ┃
     └──────────────────── ↓ 17 more lines ────────────────────┘ ┃   1  same line                                                    │   1  same line                                                     ┃
     ┌ 4 Files ────────────────────────────────────────────────┐ ┃   2 -old line                                                     │   2 +new line                                                      ┃
     │                                                    +3 −3│ ┃                                                                   │   3 +extra line                                                    ┃
     │▾ src/                                                   │ ┃                                                                   │   4 +word0 word1 word2 word3 word4 word5 word6 word7 word8 word9 w»┃
     │    app auth.ts                                     +1 −1│ ┃▾ src/other.ts                                                                                                                     +1 −1┃
     └──────────────────── ↓ 2 more lines ─────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 36 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · h l scroll · F files · r e d x box · a all changes · o y link · R reload · / search · ? help · q back"
  `);

  page.app.press("1");
  page.app.press("H");
  expect(whole(page)).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                                                                                                            reloading…
      open  acme/busy#7                                                                                                                                                             owner · updated 6m ago
     PR 7
      review needed

     ─ 2 History · 5 ─────────────────────────────────────────── ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     ┌ 4 Files ────────────────────────────────────────────────┐ ┃Body of 7                                                                                                                               ┃
     │                                                    +3 −3│ ┃                                                                                                                                        ┃
     │▾ src/                                                   │ ┃                                                                                                                                        ┃
     │    app auth.ts                                     +1 −1│ ┃                                                                                                                                        ┃
     │    other.ts                                        +1 −1│ ┃                                                                                                                                        ┃
     │  pnpm-lock.yaml                                    +1 −1│ ┃                                                                                                                                        ┃
     │                                                         │ ┃                                                                                                                                        ┃
     └─────────────────────────────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    1/2/3/4 panes · tab focus · H history · F files · j k scroll · < > = width · w wrap · L Links (0) · o y link · R reload · / search · ? help · q back"
  `);
  page.app.press("3");
  expect(whole(page)).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                                                                                                            reloading…
      open  acme/busy#7                                                                                                                                                             owner · updated 6m ago
     PR 7
      review needed

     ─ 2 History · 5 ─────────────────────────────────────────── ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     ┌ 4 Files ────────────────────────────────────────────────┐ ┃▾ src/app auth.ts                                                                                                                  +1 −1┃
     │                                                    +3 −3│ ┃@@ -1,3 +1,4 @@                                                                                                                         ┃
     │▾ src/                                                   │ ┃   1  same line                                                    │   1  same line                                                     ┃
     │    app auth.ts                                     +1 −1│ ┃   2 -old line                                                     │   2 +new line                                                      ┃
     │    other.ts                                        +1 −1│ ┃                                                                   │   3 +extra line                                                    ┃
     │  pnpm-lock.yaml                                    +1 −1│ ┃                                                                   │   4 +word0 word1 word2 word3 word4 word5 word6 word7 word8 word9 w»┃
     │                                                         │ ┃▾ src/other.ts                                                                                                                     +1 −1┃
     └─────────────────────────────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 36 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · h l scroll · F files · r e d x box · a all changes · o y link · R reload · / search · ? help · q back"
  `);

  page.app.press("1");
  page.app.press("H");
  page.app.press("F");
  expect(whole(page)).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                                                                                                            reloading…
      open  acme/busy#7                                                                                                                                                             owner · updated 6m ago
     PR 7
      review needed

     ┌ 2 History · 5 ──────────────────────────────────────────┐ ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │   All changes                                          │ ┃Body of 7                                                                                                                               ┃
     │  │                                                      │ ┃                                                                                                                                        ┃
     │   Fix the thing                                        │ ┃                                                                                                                                        ┃
     │  │ a1b2c3d  owner · 6m ago                              │ ┃                                                                                                                                        ┃
     │  │                                                      │ ┃                                                                                                                                        ┃
     │▾  alambike · changes requested                   5h ago│ ┃                                                                                                                                        ┃
     └──────────────────── ↓ 13 more lines ────────────────────┘ ┃                                                                                                                                        ┃
     ─ 4 Files ───────────────────────────────────────────────── ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    1/2/3/4 panes · tab focus · H history · F files · j k scroll · < > = width · w wrap · L Links (0) · o y link · R reload · / search · ? help · q back"
  `);
  page.app.press("3");
  expect(whole(page)).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                                                                                                            reloading…
      open  acme/busy#7                                                                                                                                                             owner · updated 6m ago
     PR 7
      review needed

     ┌ 2 History · 5 ──────────────────────────────────────────┐ ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │   All changes                                          │ ┃▾ src/app auth.ts                                                                                                                  +1 −1┃
     │  │                                                      │ ┃@@ -1,3 +1,4 @@                                                                                                                         ┃
     │   Fix the thing                                        │ ┃   1  same line                                                    │   1  same line                                                     ┃
     │  │ a1b2c3d  owner · 6m ago                              │ ┃   2 -old line                                                     │   2 +new line                                                      ┃
     │  │                                                      │ ┃                                                                   │   3 +extra line                                                    ┃
     │▾  alambike · changes requested                   5h ago│ ┃                                                                   │   4 +word0 word1 word2 word3 word4 word5 word6 word7 word8 word9 w»┃
     └──────────────────── ↓ 13 more lines ────────────────────┘ ┃▾ src/other.ts                                                                                                                     +1 −1┃
     ─ 4 Files ───────────────────────────────────────────────── ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 36 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · h l scroll · F files · r e d x box · a all changes · o y link · R reload · / search · ? help · q back"
  `);

  page.app.press("1");
  page.app.press("H");
  expect(whole(page)).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                                                                                                            reloading…
      open  acme/busy#7                                                                                                                                                             owner · updated 6m ago
     PR 7
      review needed

     H ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │ ┃Body of 7                                                                                                                                                                                         ┃
     │ ┃                                                                                                                                                                                                  ┃
     │ ┃                                                                                                                                                                                                  ┃
     F ┃                                                                                                                                                                                                  ┃
     │ ┃                                                                                                                                                                                                  ┃
     │ ┃                                                                                                                                                                                                  ┃
     │ ┃                                                                                                                                                                                                  ┃
     │ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    1/2/3/4 panes · tab focus · H history · F files · j k scroll · w wrap · L Links (0) · o y link · R reload · / search · ? help · q back"
  `);
  page.app.press("3");
  expect(whole(page)).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                                                                                                            reloading…
      open  acme/busy#7                                                                                                                                                             owner · updated 6m ago
     PR 7
      review needed

     H ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │ ┃▾ src/app auth.ts                                                                                                                                                                            +1 −1┃
     │ ┃@@ -1,3 +1,4 @@                                                                                                                                                                                   ┃
     │ ┃   1  same line                                                                                 │   1  same line                                                                                  ┃
     F ┃   2 -old line                                                                                  │   2 +new line                                                                                   ┃
     │ ┃                                                                                                │   3 +extra line                                                                                 ┃
     │ ┃                                                                                                │   4 +word0 word1 word2 word3 word4 word5 word6 word7 word8 word9 word10 word11 word12 word13 wo»┃
     │ ┃▾ src/other.ts                                                                                                                                                                               +1 −1┃
     │ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 36 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · h l scroll · F files · r e d x box · a all changes · o y link · R reload · / search · ? help · q back"
  `);
});

test("at 150 and 200 columns the Issue page draws the whole screen with and without its History", () => {
  const at150 = wideIssue(150);
  expect(whole(at150)).toMatchInlineSnapshot(`
    "Home › acme/busy#12                                                                                                                         reloading…
      open  acme/busy#12                                                                                                          owner · updated 6m ago
     PR 12

     ┌ 2 History · 3 ───────────────────────────┐ ┏ 1 Overview ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │▾  user01                          1h ago│ ┃Body of 12                                                                                           ┃
     │  │ Note 01                               │ ┃                                                                                                     ┃
     │  │                                       │ ┃                                                                                                     ┃
     │▾  user02                          2h ago│ ┃                                                                                                     ┃
     │  │ Note 02                               │ ┃                                                                                                     ┃
     │  │                                       │ ┃                                                                                                     ┃
     │▾  user03                          3h ago│ ┃                                                                                                     ┃
     │    Note 03                               │ ┃                                                                                                     ┃
     └───────────── ↓ 1 more line ──────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    1/2 panes · tab focus · H history · j k scroll · < > = width · w wrap · L Links (0) · o y link · R reload · / search · ? help · q back"
  `);
  at150.app.press("H");
  expect(whole(at150)).toMatchInlineSnapshot(`
    "Home › acme/busy#12                                                                                                                         reloading…
      open  acme/busy#12                                                                                                          owner · updated 6m ago
     PR 12

     H ┏ 1 Overview ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │ ┃Body of 12                                                                                                                                      ┃
     │ ┃                                                                                                                                                ┃
     │ ┃                                                                                                                                                ┃
     │ ┃                                                                                                                                                ┃
     │ ┃                                                                                                                                                ┃
     │ ┃                                                                                                                                                ┃
     │ ┃                                                                                                                                                ┃
     │ ┃                                                                                                                                                ┃
     │ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    1/2 panes · tab focus · H history · j k scroll · w wrap · L Links (0) · o y link · R reload · / search · ? help · q back"
  `);

  const at200 = wideIssue(200);
  expect(whole(at200)).toMatchInlineSnapshot(`
    "Home › acme/busy#12                                                                                                                                                                           reloading…
      open  acme/busy#12                                                                                                                                                            owner · updated 6m ago
     PR 12

     ┌ 2 History · 3 ──────────────────────────────────────────┐ ┏ 1 Overview ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │▾  user01                                         1h ago│ ┃Body of 12                                                                                                                              ┃
     │  │ Note 01                                              │ ┃                                                                                                                                        ┃
     │  │                                                      │ ┃                                                                                                                                        ┃
     │▾  user02                                         2h ago│ ┃                                                                                                                                        ┃
     │  │ Note 02                                              │ ┃                                                                                                                                        ┃
     │  │                                                      │ ┃                                                                                                                                        ┃
     │▾  user03                                         3h ago│ ┃                                                                                                                                        ┃
     │    Note 03                                              │ ┃                                                                                                                                        ┃
     └───────────────────── ↓ 1 more line ─────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    1/2 panes · tab focus · H history · j k scroll · < > = width · w wrap · L Links (0) · o y link · R reload · / search · ? help · q back"
  `);
  at200.app.press("H");
  expect(whole(at200)).toMatchInlineSnapshot(`
    "Home › acme/busy#12                                                                                                                                                                           reloading…
      open  acme/busy#12                                                                                                                                                            owner · updated 6m ago
     PR 12

     H ┏ 1 Overview ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │ ┃Body of 12                                                                                                                                                                                        ┃
     │ ┃                                                                                                                                                                                                  ┃
     │ ┃                                                                                                                                                                                                  ┃
     │ ┃                                                                                                                                                                                                  ┃
     │ ┃                                                                                                                                                                                                  ┃
     │ ┃                                                                                                                                                                                                  ┃
     │ ┃                                                                                                                                                                                                  ┃
     │ ┃                                                                                                                                                                                                  ┃
     │ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    1/2 panes · tab focus · H history · j k scroll · w wrap · L Links (0) · o y link · R reload · / search · ? help · q back"
  `);
});

test("the hidden History is remembered across pages, and 2 shows it again focused", () => {
  const store = openStore(":memory:", fakeClock());
  const first = show({ columns: 160, rows: 30, store });
  first.store.track("acme/busy");
  first.store.putItem("acme/busy", 7, withHistory({ files: FILES }));
  first.text();
  first.app.press("H");
  expect(first.store.setting(ITEM_HISTORY_SETTING)).toBe("hidden");

  const next = show({ columns: 160, rows: 30, store });
  const openedHidden = next.text();
  expect(openedHidden).not.toContain("All changes");
  expect(openedHidden).toContain("─ 2 History");
  expect(openedHidden).toContain("Body of 7");

  next.app.press("2");
  const shown = next.text();
  expect(shown).toContain("All changes");
  expect(shown).toContain("┏ 2 History");
  expect(next.store.setting(ITEM_HISTORY_SETTING)).toBe("shown");
  next.app.press("?");
  expect(next.text()).toContain("Keys on the History");
});

/** A wide PR whose Links open Issue #12 over it, with the keys on `pane` and #12 open on top. */
const underAnotherItem = (pane: "2" | "1"): Page => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  const under = withHistory({ files: FILES });
  page.store.putItem("acme/busy", 7, { ...under, item: fullPR("acme/busy", 7, { links: [link(12, "closing")] }) });
  page.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12)));
  page.text();
  page.app.press(pane);
  page.app.press("L");
  page.app.press("enter");
  expect(page.screen()[0]).toContain("#12");
  return page;
};

test("the Item under another shows the History choice made on the one above it when it comes back", () => {
  const page = underAnotherItem("1");
  page.app.press("H");
  page.app.press("q");
  const hidden = page.text();
  expect(hidden).not.toContain("#12");
  expect(hidden).toContain("─ 2 History");
  expect(hidden).not.toContain("┌ 2 History");
  expect(hidden).not.toContain("All changes");
  expect(holdsKeys(page, "1 Overview")).toBe(true);

  // The first `H` shows the pane the page above hid.
  page.app.press("H");
  expect(page.text()).toContain("┌ 2 History");
  expect(page.store.setting(ITEM_HISTORY_SETTING)).toBe("shown");
});

test("coming back to a History the page above hid leaves the keys on the right pane", () => {
  const page = underAnotherItem("2");
  page.app.press("H");
  page.app.press("q");
  expect(page.text()).not.toContain("┏ 2 History");
  expect(holdsKeys(page, "1 Overview")).toBe(true);

  // The first key back leaves from the right pane, not from the hidden one.
  page.app.press("shift+tab");
  expect(holdsKeys(page, "4 Files")).toBe(true);
});

test("H hides and shows the History pane at 120 columns, and the store remembers it", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());
  const before = page.text();
  expect(before).toContain("All changes");
  page.app.press("H");
  expect(page.text()).not.toContain("All changes");
  expect(page.store.setting(ITEM_HISTORY_SETTING)).toBe("hidden");
  expect(page.text()).toContain("1 Overview");
  page.app.press("H");
  expect(page.text()).toContain("All changes");
  expect(page.store.setting(ITEM_HISTORY_SETTING)).toBe("shown");

  // The store's hidden choice hides History at 120 columns too, and `2` shows it, focused.
  const store = openStore(":memory:", fakeClock());
  store.putSetting(ITEM_HISTORY_SETTING, "hidden");
  const narrow = show({ columns: 120, rows: 30, store });
  narrow.store.track("acme/busy");
  narrow.store.putItem("acme/busy", 7, withHistory());
  expect(narrow.text()).not.toContain("All changes");
  narrow.app.press("2");
  expect(narrow.text()).toContain("All changes");
  expect(holdsKeys(narrow, "2 History")).toBe(true);
  expect(store.setting(ITEM_HISTORY_SETTING)).toBe("shown");
});

test("at 149 columns the page draws both columns", () => {
  const page = show({ columns: 149 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  expect(panesOf(page).divider).toBeGreaterThan(0);
  expect(page.text()).toContain("2 History");
  expect(page.text()).toContain("Body of 7");
  expect(page.text()).toContain("All changes");

  page.app.press("2");
  expect(holdsKeys(page, "2 History")).toBe(true);
});

test("every pane on the page says in its own borders what its scroll leaves out", () => {
  // The panes the page draws itself, at both widths it draws them at: the Overview and the History
  // side by side or one at a time. A pane marks a side only once it has scrolled that way, and the
  // marks are on its own box, beside the title it carries.
  for (const columns of [120, 200]) {
    const where = `${columns} columns`;
    const page = show({ columns, rows: 24 });
    page.store.track("acme/busy");
    page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() }), { files: manyFiles(40), commits: [commit(HEAD)], comments: notes(30) }));

    // The Overview, at the top of a body longer than its pane.
    const overview = bordersOf(page.screen(), "1 Overview");
    expect(overview.top, where).not.toContain("↑");
    expect(overview.bottom, where).toMatch(/↓ \d+ more lines/);

    // Ten lines down: the top border counts what it left above, and the rest still lies below.
    for (let i = 0; i < 10; i += 1) page.app.press("j");
    const down = bordersOf(page.screen(), "1 Overview");
    expect(down.top, where).toContain("↑ 10 more lines");
    expect(down.bottom, where).toMatch(/↓ \d+ more lines/);

    // The History, over more entries than its pane holds, and then at its last one.
    page.app.press("2");
    const history = bordersOf(page.screen(), "2 History");
    expect(history.top, where).not.toContain("↑");
    expect(history.bottom, where).toMatch(/↓ \d+ more lines/);
    page.app.press("G");
    const ended = bordersOf(page.screen(), "2 History");
    expect(ended.top, where).toMatch(/↑ \d+ more lines/);
    expect(ended.bottom, where).not.toContain("↓");

  }
});

test("a page whose panes hold everything says no mark on any border", () => {
  // The page's own panes fit their content at both widths: no mark, on either, at either side.
  for (const columns of [120, 200]) {
    const where = `${columns} columns`;
    const page = show({ columns, rows: 24 });
    page.store.track("acme/busy");
    page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files: [changed("src/tiny.ts", context(2))], commits: [commit(HEAD)] }));

    expect(page.text(), where).not.toContain("more lines");
    page.app.press("2");
    expect(page.text(), `${where}, tab 2`).not.toContain("more lines");
  }
});

test("< and > start from the width the page draws, so the first key moves the divider", () => {
  // A width larger than the page can hold is drawn clamped: `<` must narrow what shows, not the
  // unclamped number the store remembers.
  const roomy = openStore(":memory:", fakeClock());
  roomy.putSetting("tui.diff.treeWidth", "500");
  const wide = show({ columns: 160, rows: 24, store: roomy });
  wide.store.track("acme/busy");
  wide.store.putItem("acme/busy", 7, withHistory());
  expect(panesOf(wide).divider).toBe(118);
  wide.app.press("<");
  expect(panesOf(wide).divider).toBe(114);
  expect(wide.store.setting("tui.diff.treeWidth")).toBe("113");

  // And one below the floor is drawn at the floor: `>` must widen from there.
  const tight = openStore(":memory:", fakeClock());
  tight.putSetting("tui.diff.treeWidth", "10");
  const narrow = show({ columns: 160, rows: 24, store: tight });
  narrow.store.track("acme/busy");
  narrow.store.putItem("acme/busy", 7, withHistory());
  expect(panesOf(narrow).divider).toBe(21);
  narrow.app.press(">");
  expect(panesOf(narrow).divider).toBe(25);
  expect(narrow.store.setting("tui.diff.treeWidth")).toBe("24");
});

test("narrowing the left column widens the right pane's text with it", () => {
  const store = openStore(":memory:", fakeClock());
  store.putSetting("tui.diff.treeWidth", "120");
  const page = show({ columns: 200, rows: 24, store });
  page.store.track("acme/busy");
  const body = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
  // A code line longer than the right pane at this left width, and shorter than the pane it gets.
  const code = Array.from({ length: 15 }, (_, i) => `cell${i}`).join(" ");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: `${body}\n\n\`\`\`\n${code}\n\`\`\`` }), { comments: notes(3) }));

  expect(panesOf(page).divider).toBe(121);
  const cellRows = (): string[] => page.screen().filter((line) => line.includes("cell"));
  expect(cellRows().length).toBeGreaterThan(1);

  // Eight `<` take the left column from 120 columns to 88: the divider moves on, and the code line
  // is one row across the wider right pane.
  for (let i = 0; i < 8; i += 1) page.app.press("<");
  const { titles, divider } = panesOf(page);
  expect(divider).toBe(89);
  const lines = page.screen().slice(titles + 1, titles + 11);
  const codeRow = lines.find((line) => line.includes("cell0"));
  expect(codeRow).toContain("cell14");
  // The prose runs on to the right pane's edge all the same.
  expect(lines.some((line) => line.slice(divider + 1).includes("word"))).toBe(true);
});

test("the column width is the store's: the next Item draws it, and a value that is no number is the share", () => {
  const store = openStore(":memory:", fakeClock());
  const first = show({ columns: 200, rows: 24, store });
  first.store.track("acme/busy");
  first.store.putItem("acme/busy", 7, withHistory());
  first.app.press(">");
  first.app.press(">");
  expect(panesOf(first).divider).toBe(68);

  // The next Item opens on the width the last one left behind.
  const next = show({ columns: 200, rows: 24, store, number: 8 });
  next.store.putItem("acme/busy", 8, detail(fullPR("acme/busy", 8), { comments: notes(3) }));
  expect(panesOf(next).divider).toBe(68);

  // A value the page cannot read is the tree's share again.
  store.putSetting("tui.diff.treeWidth", "wide");
  const other = show({ columns: 200, rows: 24, store, number: 9 });
  other.store.putItem("acme/busy", 9, detail(fullPR("acme/busy", 9), { comments: notes(3) }));
  expect(panesOf(other).divider).toBe(60);
});

test("hiding the column ends a drag, so no release is missed", () => {
  // Switching the right pane still lets a drag on the left column's edge move the split.
  const page = show({ columns: 160, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());
  expect(panesOf(page).divider).toBe(48);
  page.app.press("3");
  page.text();
  page.app.input("\x1b[<0;49;10M");
  page.app.input("\x1b[<32;69;10M");
  expect(panesOf(page).divider).toBe(68);

  // Hiding both left panes leaves the rail: the drag ends with the column, so the next bare drag
  // moves nothing and stores no width.
  page.app.press("H");
  page.app.press("F");
  page.text();
  page.app.press("H");
  page.text();
  expect(panesOf(page).divider).toBe(48);
  page.app.input("\x1b[<32;90;10M");
  expect(panesOf(page).divider).toBe(48);
  expect(page.store.setting("tui.diff.treeWidth")).toBeNull();

  // Narrowing to 120 columns still draws the column, so the drag stays the mouse's there too.
  page.app.input("\x1b[<0;49;10M");
  page.app.resize(120, 24);
  page.text();
  page.app.input("\x1b[<32;70;10M");
  expect(panesOf(page).divider).toBeGreaterThan(0);
  page.app.input(`\x1b[<0;${panesOf(page).divider + 1};10m`);
});

test("the mouse is the terminal's while the column shows at every width", () => {
  const page = show({ columns: 160 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());
  page.text();
  expect(page.mouse).toEqual([true]);

  // Resizing to 120 columns still shows the panes and the edge to drag, and quitting gives the
  // mouse back once.
  page.app.resize(120, 30);
  page.text();
  expect(page.mouse).toEqual([true]);
  page.stop();
  expect(page.mouse).toEqual([true, false]);
});

test("a page whose left column is the rail never asks for the mouse", () => {
  const page = show({ columns: 120 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());
  page.text();
  expect(page.mouse).toEqual([true]);

  // Hiding both left panes leaves the rail: there is no divider, and the mouse stays the
  // terminal's own.
  page.app.press("H");
  page.app.press("F");
  page.text();
  expect(page.mouse).toEqual([true, false]);
  page.app.press(">");
  expect(page.store.setting("tui.diff.treeWidth")).toBeNull();
  page.stop();
  expect(page.mouse).toEqual([true, false]);
});

/** The Diff's tree box on the border row titled `Files`: where it starts, and its right edge. */
const treeBox = (page: Page): { left: number; edge: number } => {
  const row = page.screen().find((line) => line.includes("Files")) ?? "";
  const corners = [...row].flatMap((cell, at) => (cell === "┏" || cell === "┌" || cell === "┓" || cell === "┐" ? [at] : []));
  return { left: corners[0] ?? 0, edge: corners[1] ?? 0 };
};

test("the mouse is the terminal's while the left column shows, and no longer", () => {
  const page = show({ columns: 160 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());
  page.text();
  // The column takes it first.
  expect(page.mouse).toEqual([true]);

  // Beside the open Diff the column still has the edge to drag, so the mouse stays.
  page.app.press("3");
  page.text();
  expect(page.mouse).toEqual([true]);
  page.app.press("F");
  page.text();
  expect(page.mouse).toEqual([true]);
  page.app.press("H");
  page.text();
  expect(page.mouse).toEqual([true, false]);
  page.app.press("H");
  page.text();
  expect(page.mouse).toEqual([true, false, true]);

  // The Overview's panes take it again, and quitting gives it back once.
  page.app.press("1");
  page.text();
  expect(page.mouse).toEqual([true, false, true]);
  page.stop();
  expect(page.mouse).toEqual([true, false, true, false]);
});

test("a drag on the column's edge moves the Files tree, and the store keeps the width", () => {
  const page = show({ columns: 160 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());
  page.text();
  page.app.press("3");
  page.text();

  const start = panesOf(page).divider;
  // The left button goes down on the blank column the divider stands in: the edge is the mouse's
  // until it lets go.
  page.app.input(`\x1b[<0;${start + 1};10M`);
  page.app.input(`\x1b[<32;${start + 5};10M`);
  expect(panesOf(page).divider).toBe(start + 4);
  expect(treeBox(page).edge).toBe(start + 4 - 1);

  // Letting go ends the drag, and the store keeps the columns the column came to.
  page.app.input(`\x1b[<0;${start + 5};10m`);
  expect(page.store.setting("tui.diff.treeWidth")).toBe("51");

  // A click off the divider and a drag with no fresh press on the edge move nothing.
  page.app.input(`\x1b[<0;40;10M`);
  page.app.input(`\x1b[<0;40;10m`);
  expect(panesOf(page).divider).toBe(start + 4);
  page.app.input(`\x1b[<32;${start + 15};10M`);
  expect(panesOf(page).divider).toBe(start + 4);

  // A key that switches panes ends the drag, and a new press on the edge drags again.
  page.app.input(`\x1b[<0;${start + 5};10M`);
  page.app.press("1");
  page.text();
  page.app.input(`\x1b[<32;${start + 9};10M`);
  expect(panesOf(page).divider).toBe(start + 4);
  page.app.input(`\x1b[<0;${start + 9};10m`);
  expect(page.store.setting("tui.diff.treeWidth")).toBe("51");
  page.app.input(`\x1b[<0;${start + 5};10M`);
  page.app.input(`\x1b[<32;${start + 9};10M`);
  expect(panesOf(page).divider).toBe(start + 8);
  page.app.input(`\x1b[<0;${start + 9};10m`);
  expect(page.store.setting("tui.diff.treeWidth")).toBe("55");
});

test("Debug's ctrl-o ends a drag on the Item page's divider", () => {
  const page = show({ columns: 160, debug: true });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());
  page.text();
  page.app.press("3");
  page.text();
  const start = panesOf(page).divider;

  // A press holds the divider; Debug answers ctrl-o ahead of the page, and escape leaves its pointer.
  page.app.input(`\x1b[<0;${start + 1};10M`);
  page.app.press("ctrl+o");
  page.app.press("escape");
  page.screen();
  // ctrl-o ended the drag: a later drag moves nothing and a release stores no width.
  page.app.input(`\x1b[<32;${start + 5};10M`);
  page.screen();
  expect(panesOf(page).divider).toBe(start);
  page.app.input(`\x1b[<0;${start + 5};10m`);
  expect(page.store.setting("tui.diff.treeWidth")).toBeNull();
});

test("a key that opens Help or Search ends a drag on the Item page's divider", () => {
  const page = show({ columns: 160 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());
  page.text();
  page.app.press("3");
  page.text();
  const start = panesOf(page).divider;

  for (const key of ["?", "/"]) {
    // A press holds the divider, then a key opens Help or Search over the page and closes it again.
    page.app.input(`\x1b[<0;${start + 1};10M`);
    page.app.press(key);
    page.app.press("escape");
    page.screen();
    // The drag ended with that key: a later drag moves nothing and a release stores no width.
    page.app.input(`\x1b[<32;${start + 5};10M`);
    page.screen();
    expect(panesOf(page).divider).toBe(start);
    page.app.input(`\x1b[<0;${start + 5};10m`);
    expect(page.store.setting("tui.diff.treeWidth")).toBeNull();
  }

  // A new press after a key drags again and stores the width.
  page.app.input(`\x1b[<0;${start + 1};10M`);
  page.app.input(`\x1b[<32;${start + 5};10M`);
  expect(panesOf(page).divider).toBe(start + 4);
  page.app.input(`\x1b[<0;${start + 5};10m`);
  expect(page.store.setting("tui.diff.treeWidth")).toBe("51");
});

test("H and F fold and show their panes from any focus, and hiding the focused pane hands the keys to the right", () => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: FILES, commits: [commit(HEAD)] }));

  // From the right pane, H folds History in place to its title line without moving the keys, and H
  // shows it again.
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  page.app.press("H");
  expect(page.text()).toContain("─ 2 History");
  expect(page.text()).not.toContain("All changes");
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  expect(page.store.setting("tui.item.history")).toBe("hidden");
  page.app.press("H");
  expect(page.text()).toContain("All changes");
  expect(page.store.setting("tui.item.history")).toBe("shown");
  page.app.press("H");

  // F folded from the right pane hides Files too, and both hidden leaves the rail with H and F.
  page.app.press("F");
  expect(page.text()).not.toContain("4 Files");
  expect(page.screen().some((line) => /^\s*H\s/u.test(line))).toBe(true);
  expect(page.screen().some((line) => /^\s*F\s/u.test(line))).toBe(true);
  expect(page.store.setting("tui.diff.tree")).toBe("hidden");
  expect(holdsKeys(page, "1 Overview")).toBe(true);

  // From the Files pane, hiding it gives the keys to the right pane; showing it again leaves them there.
  page.app.press("F");
  page.app.press("4");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  page.app.press("F");
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  page.app.press("F");
  expect(page.text()).toContain("4 Files");
  expect(holdsKeys(page, "1 Overview")).toBe(true);

  // From History, hiding it while it has the keys gives them to the right pane; 2 shows it focused.
  page.app.press("2");
  expect(holdsKeys(page, "2 History")).toBe(true);
  page.app.press("H");
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  page.app.press("2");
  expect(holdsKeys(page, "2 History")).toBe(true);
  expect(page.store.setting("tui.item.history")).toBe("shown");

  // Beside the open Diff, H folds History and hands it the keys, and 2 shows History focused again.
  page.app.press("3");
  page.app.press("2");
  expect(holdsKeys(page, "2 History")).toBe(true);
  page.app.press("H");
  expect(page.text()).toContain("─ 2 History");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
  page.app.press("2");
  expect(holdsKeys(page, "2 History")).toBe(true);
  expect(page.store.setting("tui.item.history")).toBe("shown");
});

test("1 and 3 switch the right pane and put the keys there, leaving the left column where it was", () => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: FILES, commits: [commit(HEAD)] }));
  const before = panesOf(page).divider;
  /** Which of the right pane's two tab names wears the tint that says it is the one shown. */
  const tinted = (): string[] => {
    const lines = page.screen();
    const y = lines.findIndex((line) => line.includes("1 Overview · 3 Diff"));
    return ["1 Overview", "3 Diff"].filter((name) => page.app.cell(lines[y]!.indexOf(name), y).bg === LIGHT.focusBg);
  };
  expect(tinted()).toEqual(["1 Overview"]);
  const lines = page.screen();
  const historyLine = lines.find((line) => line.includes("2 History") && /[┌┏]/u.test(line));
  const filesLine = lines.find((line) => line.includes("4 Files") && /[┌┏]/u.test(line));
  expect(historyLine).toBeDefined();
  expect(filesLine).toBeDefined();

  // From the Files pane, 3 puts the Diff in the right pane and the keys on it, and the left column's
  // boxes stay on their lines.
  page.app.press("4");
  page.app.press("3");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
  expect(tinted()).toEqual(["3 Diff"]);
  expect(page.text()).toContain("same line");
  expect(panesOf(page).divider).toBe(before);
  const after = page.screen();
  expect(after.find((line) => line.includes("2 History") && /[┌┏]/u.test(line))).toBeDefined();
  expect(after.find((line) => line.includes("4 Files") && /[┌┏]/u.test(line))).toBeDefined();

  // From the History pane, 1 puts the Overview back with the keys, and the left column is still there.
  page.app.press("2");
  page.app.press("1");
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  expect(tinted()).toEqual(["1 Overview"]);
  expect(page.text()).toContain("Body of 7");
  expect(panesOf(page).divider).toBe(before);
  expect(page.screen().find((line) => line.includes("2 History") && /[┌┏]/u.test(line))).toBeDefined();
});

test("2 and 4 show and focus the left panes without changing the right pane, and go gh gd gf match 1 3 2 4", () => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: FILES, commits: [commit(HEAD)] }));

  // Hide both left panes to the rail: 2 shows History and focuses it, while the right pane stays Overview.
  page.app.press("H");
  page.app.press("F");
  page.app.press("2");
  expect(holdsKeys(page, "2 History")).toBe(true);
  expect(page.text()).toContain("Body of 7");
  expect(page.text()).not.toContain("same line");

  // 3 switches the right pane to the Diff; 2 and 4 move only the left focus and leave the Diff there.
  page.app.press("3");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
  page.app.press("2");
  expect(holdsKeys(page, "2 History")).toBe(true);
  expect(page.text()).toContain("same line");
  page.app.press("4");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  expect(page.text()).toContain("same line");

  // The chords follow 1 3 2 4: go, gd, gh, gf.
  page.app.press("g");
  page.app.press("o");
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  expect(page.text()).toContain("Body of 7");
  page.app.press("g");
  page.app.press("h");
  expect(holdsKeys(page, "2 History")).toBe(true);
  page.app.press("g");
  page.app.press("d");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
  page.app.press("g");
  page.app.press("f");
  expect(holdsKeys(page, "4 Files")).toBe(true);

  // Hiding History again and asking for it with 4's sibling: 4 shows Files while right stays Overview.
  page.app.press("1");
  page.app.press("F");
  expect(page.text()).not.toContain("src/app auth.ts");
  page.app.press("4");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  expect(page.text()).toContain("Body of 7");
});

test("tab walks History, Files and the right pane, skipping hidden panes, and Shift+Tab reverses", () => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: FILES, commits: [commit(HEAD)] }));
  expect(holdsKeys(page, "1 Overview")).toBe(true);

  page.app.press("tab");
  expect(holdsKeys(page, "2 History")).toBe(true);
  expect(page.text()).toContain("Body of 7");
  page.app.press("tab");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  page.app.press("tab");
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  page.app.press("shift+tab");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  page.app.press("shift+tab");
  expect(holdsKeys(page, "2 History")).toBe(true);
  page.app.press("shift+tab");
  expect(holdsKeys(page, "1 Overview")).toBe(true);

  // Hidden panes are skipped in both directions.
  page.app.press("H");
  page.app.press("tab");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  page.app.press("tab");
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  page.app.press("shift+tab");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  page.app.press("F");
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  page.app.press("tab");
  expect(holdsKeys(page, "1 Overview")).toBe(true);

  // With Files hidden and History shown, tab skips Files both ways.
  page.app.press("2");
  expect(holdsKeys(page, "2 History")).toBe(true);
  page.app.press("tab");
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  page.app.press("shift+tab");
  expect(holdsKeys(page, "2 History")).toBe(true);
});

test("Files enter opens the Diff at the file, also over the Overview, and moving in Files leaves the Overview", () => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: FILES, commits: [commit(HEAD)] }));

  page.app.press("4");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  page.app.press("j");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  expect(page.text()).toContain("Body of 7");
  expect(page.text()).not.toContain("same line");
  page.app.press("enter");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
  expect(page.text()).toContain("same line");
  expect(page.text()).not.toContain("Body of 7");

  // History enters the Diff from the Overview too, and gd takes a thread to its file.
  page.app.press("1");
  page.app.press("2");
  expect(holdsKeys(page, "2 History")).toBe(true);
  page.app.press("enter");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
  expect(page.text()).toContain("same line");
});

test("one left column width moves with < > = whatever shows on either side, and the rail has none", () => {
  const page = show({ columns: 200, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: FILES, commits: [commit(HEAD)] }));

  // With the Overview on the right and both left panes shown, < and > move the single width, and =
  // puts it back to its share.
  expect(panesOf(page).divider).toBe(60);
  page.app.press("<");
  expect(panesOf(page).divider).toBe(56);
  expect(page.store.setting("tui.diff.treeWidth")).toBe("55");
  page.app.press("=");
  expect(panesOf(page).divider).toBe(60);
  expect(page.store.setting("tui.diff.treeWidth")).toBe("");
  page.app.press(">");
  expect(panesOf(page).divider).toBe(64);
  expect(page.store.setting("tui.diff.treeWidth")).toBe("63");
  page.app.press(">");
  expect(panesOf(page).divider).toBe(68);
  page.app.press("=");
  expect(panesOf(page).divider).toBe(60);
  page.app.press(">");
  page.app.press(">");
  expect(panesOf(page).divider).toBe(68);

  // The Diff on the right reads the same width, and moving it there does not change it.
  page.app.press("3");
  expect(panesOf(page).divider).toBe(68);
  page.app.press("<");
  expect(panesOf(page).divider).toBe(64);
  expect(page.store.setting("tui.diff.treeWidth")).toBe("63");

  // Only Files showing, History hidden: the width is still the column's, moved by the keys.
  page.app.press("H");
  page.app.press(">");
  expect(panesOf(page).divider).toBe(68);
  expect(page.store.setting("tui.diff.treeWidth")).toBe("67");
  page.app.press("H");
  expect(panesOf(page).divider).toBe(68);

  // Both hidden: the rail has no divider, and no width key writes a setting.
  page.app.press("H");
  page.app.press("F");
  const before = page.store.setting("tui.diff.treeWidth");
  page.app.press(">");
  page.app.press("<");
  page.app.press("=");
  expect(page.store.setting("tui.diff.treeWidth")).toBe(before);

  // The rail is one cell wide with H and F, plus one blank column beside it.
  const railRow = page.screen().find((line) => /^\s*H\s/u.test(line)) ?? "";
  expect(railRow.slice(0, 3)).toBe(" H ");
  expect(page.screen().some((line) => /^\s*F\s/u.test(line))).toBe(true);
});

test("2 and tab move the focus between the panes, and j scrolls only the focused one", () => {
  const page = show({ columns: 160, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() }), { comments: notes(30) }));
  page.text();

  page.app.press("2");
  // The History's box takes the keys: its title is in the accent tone and its border heavy, while
  // the right pane's Overview goes single and dimmed.
  const { divider } = panesOf(page);
  const lines = page.screen();
  const boxes = lines.findIndex((line) => line.includes("Overview") && /[┌┏]/.test(line));
  const top = lines[boxes]!;
  expect(holdsKeys(page, "2 History")).toBe(true);
  expect(page.app.cell(top.indexOf("History"), boxes).fg).toBe(defaultTheme.primary.fg ?? "default");
  expect(page.app.cell(top.indexOf("Overview"), boxes).dim).toBe(true);
  expect(page.app.cell(divider + 1, boxes).dim).toBe(true);
  expect(page.app.cell(1, boxes).dim).toBe(false);

  // `j` takes the History's cursor down, and leaves the Overview where it stood.
  expect(bandOf(page)).toContain("All changes");
  page.app.press("j");
  expect(bandOf(page)).toContain("user01");
  page.app.press("j");
  expect(bandOf(page)).toContain("user02");
  expect(bordersOf(page.screen(), "1 Overview").top).not.toContain("↑");

  // `tab` walks to Files and then to the right pane: `j` scrolls the Overview, and the History's
  // cursor stays on its entry, which no longer wears the band — only the pane with the keys shows a
  // selection.
  page.app.press("tab");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  page.app.press("tab");
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  page.app.press("j");
  expect(bordersOf(page.screen(), "1 Overview").top).toContain("↑ 1 more line");
  expect(bandOf(page)).toBe("");
  expect(page.text()).toContain("user02");
  // Back to the History: the band is on the entry the cursor held, not on the one the keys passed.
  page.app.press("2");
  expect(bandOf(page)).toContain("user02");
});

test("a resize below 150 columns with the History focused keeps the History's keys and the right pane", () => {
  const page = show({ columns: 160 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: "Body of 7" }), { comments: notes(3) }));

  page.app.press("2");
  expect(page.text()).toContain("Body of 7");
  expect(page.text()).toContain("user01");

  page.app.resize(120, 30);
  const lines = page.screen();
  expect(lines.join("\n")).toContain("1 Overview · 3 Diff");
  const open = lines.findIndex((line) => line.includes("2 History") && /[┏┌]/u.test(line));
  expect(open).toBeGreaterThan(0);
  expect(lines[open]![1]).toBe("┏");
  expect(holdsKeys(page, "2 History")).toBe(true);
  expect(page.text()).toContain("user01");
  expect(page.text()).toContain("Body of 7");
});
