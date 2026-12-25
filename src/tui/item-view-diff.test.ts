// The Item page's Diff tab: its keys through the page, a commit's scope, and the Notes written on it.

import { afterEach, expect, test } from "bun:test";

import { fakeClock } from "../fake-clock.ts";
import { ago, fullPR, MINUTE } from "../fixtures.ts";
import type { Comment, GhResponse, GhTransport, ItemDetail, ReviewThread } from "../github/index.ts";
import { createNote, reply, resolveNote } from "../notes.ts";
import type { NewNote, Note } from "../notes.ts";
import { pullRequestSubject } from "../repo-id.ts";
import { openStore } from "../store/index.ts";
import { bordersOf } from "./borders-testing.ts";
import { createCommitDiffs } from "./commit-diff.ts";
import { COMPOSER_LINE } from "./composer.ts";
import { commit, HEAD, said } from "./history-testing.ts";
import { bandOf, changed, detail, flush, holdsKeys, LONG, manyFiles, scrollable, show, withFiles, type Page } from "./item-view-testing.ts";
import { LIGHT, palette, usePalette } from "./palette.ts";

/** Each test draws in the light scheme, whatever one it switched to. */
afterEach(() => usePalette(LIGHT));

test("the Files tree is numbered 4, and 4 or gf opens the Diff on it and reveals a hidden tree", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  // The two columns draw from the start: History beside the right pane, with Files beneath History.
  expect(page.text()).toContain("4 Files");
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  page.app.press("4");
  expect(page.text()).toContain("┏ 4 Files");
  expect(page.text()).toContain("3 Diff");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  expect(holdsKeys(page, "3 Diff")).toBe(false);

  // `F` hides the tree, remembering it; `4` or `gf` shows it again, focused and remembered.
  page.app.press("F");
  expect(page.text()).not.toContain("┌ 4 Files");
  expect(page.store.setting("tui.diff.tree")).toBe("hidden");
  page.app.press("4");
  expect(page.text()).toContain("┏ 4 Files");
  expect(page.store.setting("tui.diff.tree")).toBe("shown");

  page.app.press("1");
  page.app.press("3");
  page.app.press("F");
  expect(page.store.setting("tui.diff.tree")).toBe("hidden");
  page.app.press("1");
  page.app.press("g");
  page.app.press("f");
  expect(page.text()).toContain("┏ 4 Files");
  expect(page.store.setting("tui.diff.tree")).toBe("shown");
  page.app.press("1");

  // The chord works from the History too, opening the Diff beside it on a wide page.
  page.app.press("2");
  page.app.press("g");
  page.app.press("f");
  expect(page.text()).toContain("┏ 4 Files");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  expect(holdsKeys(page, "3 Diff")).toBe(false);
});

test("3 and gd focus the patch, never the Files tree", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  expect(holdsKeys(page, "4 Files")).toBe(false);
  expect(holdsKeys(page, "3 Diff")).toBe(true);

  page.app.press("4");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  expect(holdsKeys(page, "3 Diff")).toBe(false);

  page.app.press("1");
  page.app.press("g");
  page.app.press("d");
  expect(holdsKeys(page, "4 Files")).toBe(false);
  expect(holdsKeys(page, "3 Diff")).toBe(true);
});

test("at 120 columns Tab and Shift+Tab walk the drawn panes", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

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
  page.app.press("shift+tab");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
});

test("the Diff keeps its scroll across a visit to the Overview", () => {
  const page = scrollable();
  page.app.press("3");
  page.app.press("G");
  const before = page.text();
  expect(before).toContain("line 30");
  expect(before).not.toContain("same line");

  page.app.press("1");
  expect(page.text()).toContain("Line 1 of the body.");
  page.app.press("3");

  expect(page.text()).toEqual(before);
});

test("z 1 3 space folds the file: a key the page answers spends the Diff's held z", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  // The Diff's keys, with its cursor on the first file's header, which `space` folds.
  page.app.press("3");
  expect(page.text()).toContain("same line");

  // `1` and `3` are the page's own: they never reach the Diff, so they spend a held `z` as `j`
  // does, and `space` folds the file instead of finishing a `z space` that would only scroll.
  page.app.press("z");
  page.app.press("1");
  page.app.press("3");
  page.app.press("space");

  expect(page.text()).not.toContain("same line");
  expect(page.text()).toContain("3 Diff");
});

test("every direct key the Item page answers spends the Diff's held z", () => {
  const cases: ReadonlyArray<readonly [string, readonly string[]]> = [
    ["1 and 3", ["1", "3"]],
    ["2 and 3", ["2", "3"]],
    ["3", ["3"]],
    ["4 and 3", ["4", "3"]],
    ["tab", ["tab", "tab", "tab"]],
    ["H", ["H"]],
    ["F", ["F"]],
    ["<", ["<"]],
    [">", [">"]],
    ["=", ["="]],
  ];
  for (const [name, keys] of cases) {
    const page = show();
    page.store.track("acme/busy");
    page.store.putItem("acme/busy", 7, withFiles());

    page.app.press("3");
    expect(page.text()).toContain("same line");
    page.app.press("z");
    for (const key of keys) page.app.press(key);
    page.app.press("space");
    const text = page.text();
    expect({ name, folded: !text.includes("same line"), onDiff: text.includes("3 Diff") }).toEqual({
      name,
      folded: true,
      onDiff: true,
    });
  }
});

test("z g space folds the file too: a g the page holds spends the Diff's z", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  expect(page.text()).toContain("same line");

  // The first `g` is the page's, so the `z` it interrupts is spent: `space` folds, it does not
  // complete a `z space`.
  page.app.press("z");
  page.app.press("g");
  page.app.press("space");

  expect(page.text()).not.toContain("same line");
});

test("h on the Diff tab never goes back, and esc does", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  page.app.press("h");
  expect(page.screen()[0]).toContain("Home › acme/busy#7");

  // Wrapping leaves `h` nothing to scroll, and it still does not go back.
  page.app.press("w");
  page.app.press("h");
  expect(page.screen()[0]).toContain("Home › acme/busy#7");

  page.app.press("escape");
  expect(page.screen()[0]).toContain("Home");
  expect(page.screen()[0]).not.toContain("acme/busy");
  expect(page.screen()[0]).not.toContain("#7");
});

test("gg takes the Diff back to its top", () => {
  const page = show({ rows: 18 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  expect(page.text()).toContain("same line");

  page.app.press("G");
  expect(page.text()).not.toContain("same line");
  expect(page.text()).toContain("No diff shown");

  // The page's `g` and the Diff's `gg` are one state: the second press reaches the Diff.
  page.app.press("g");
  page.app.press("g");
  expect(page.text()).toContain("same line");
  expect(page.text()).not.toContain("No diff shown");
});

test("o opens and y copies the cursor's line on GitHub, at the PR's head commit", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  // The file's header, its hunk, the context line and the removal, then the line added as new 2.
  for (let i = 0; i < 4; i += 1) page.app.press("j");
  page.app.press("o");
  page.app.press("y");

  const url = `https://github.com/acme/busy/blob/${HEAD}/src/app%20auth.ts#L2`;
  expect(page.opened).toEqual([url]);
  expect(page.app.copied()).toEqual([url]);
});

test("w is remembered, and a new Item page opens with the lines wrapped", () => {
  const store = openStore(":memory:", fakeClock());
  const page = show({ store });
  store.track("acme/busy");
  store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  // Cut at the pane's edge, a long line shows no row of its own.
  expect(page.text()).not.toContain("↳");

  page.app.press("w");
  expect(store.setting("tui.diff.wrap")).toBe("on");
  expect(page.text()).toContain("↳");

  const again = show({ store });
  again.app.press("3");
  expect(again.text()).toContain("↳");
});

test("a refresh with other files or another head builds the Diff again, keeping the choices", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  page.app.press("w");
  expect(page.text()).toContain("↳");

  const files = [changed("src/new file.ts", `@@ -1,1 +1,1 @@\n+${LONG}`)];
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files, commits: [commit(HEAD)] }));

  const text = page.text();
  expect(text).toContain("new file.ts");
  expect(text).not.toContain("same line");
  // The wrap the owner chose is still on, so the rebuilt view opens wrapped.
  expect(text).toContain("↳");

  // A new head commit is a rebuild too: the links name the commit the PR is at now.
  const next = "b2c3d4e5f60718293a4b5c6d7e8f901234567890";
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files, commits: [commit(HEAD), commit(next)] }));
  page.app.press("y");

  expect(page.app.copied()).toEqual([`https://github.com/acme/busy/blob/${next}/src/new%20file.ts`]);
});

test("a PR with no files draws the Diff's own empty panes", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7)));

  page.app.press("3");

  expect(page.text()).toContain("4 Files");
  expect(page.text()).toContain("+0 −0");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
});

test("the Diff's footer keeps `? help` and the way out at 80 columns", () => {
  const page = show({ columns: 80, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  const footer = page.screen().at(-1)?.trimEnd() ?? "";

  expect([...footer].length).toBeLessThanOrEqual(80);
  expect(footer).toContain("? help");
  expect(footer).toEndWith("q back");
});

test("a PR's Diff tab draws the whole screen", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");

  expect(page.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                            reloading…
      open  acme/busy#7                                                                             owner · updated 6m ago
     PR 7
      review needed

     ┌ 2 History · 1 ──────────────────┐ ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │   All changes                  │ ┃▾ src/app auth.ts                                                          +1 −1┃
     │  │                              │ ┃@@ -1,3 +1,4 @@                                                                 ┃
     │   Fix the thing                │ ┃   1    1  same line                                                            ┃
     │    a1b2c3d  owner · 6m ago      │ ┃   2      -old line                                                             ┃
     │                                 │ ┃        2 +new line                                                             ┃
     │                                 │ ┃        3 +extra line                                                           ┃
     │                                 │ ┃        4 +word0 word1 word2 word3 word4 word5 word6 word7 word8 word9 word10 w»┃
     │                                 │ ┃▾ src/other.ts                                                             +1 −1┃
     │                                 │ ┃@@ -1,30 +1,30 @@                                                               ┃
     └─────────────────────────────────┘ ┃   1    1  line 1                                                               ┃
     ┌ 4 Files ────────────────────────┐ ┃   2    2  line 2                                                               ┃
     │                            +3 −3│ ┃   3    3  line 3                                                               ┃
     │▾ src/                           │ ┃   4    4  line 4                                                               ┃
     │    app auth.ts             +1 −1│ ┃   5    5  line 5                                                               ┃
     │    other.ts                +1 −1│ ┃   6    6  line 6                                                               ┃
     │  pnpm-lock.yaml            +1 −1│ ┃   7    7  line 7                                                               ┃
     │                                 │ ┃   8    8  line 8                                                               ┃
     │                                 │ ┃   9    9  line 9                                                               ┃
     │                                 │ ┃  10   10  line 10                                                              ┃
     │                                 │ ┃  11   11  line 11                                                              ┃
     │                                 │ ┃  12   12  line 12                                                              ┃
     └─────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 20 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · o y link · R reload · / search · ? help · q back"
  `);
});

/** The patch the box frames hang under: two context rows with three added between them, so an inline
 * Note, a folded resolved Note and a GitHub Comment each end on a row of their own. */
const BOXED = ["@@ -1,3 +1,5 @@", " same one", "-old line", "+new line", "+extra line", "+more line", " same two"].join("\n");

/** A Note on `path`'s line `line`, whose stored text is `text`: the store's rows as the composer's
 * `ctrl+s` writes them, which is what the page reads back as a box. */
const noteOn = (page: Page, line: number, text: string, extra: Partial<NewNote> = {}): Note => {
  const written = createNote(page.store, {
    subject: pullRequestSubject("acme/busy", 7),
    anchor: HEAD,
    location: { path: "src/claims.ts", side: "new", firstLine: line, lastLine: line, lines: [text] },
    author: "owner",
    body: "Does this retry twice?",
    ...extra,
  });
  if (written.outcome !== "written") throw new Error(`the Note was ${written.outcome}`);
  return written.note;
};

/** A GitHub Comment on the patch's `+more line`, with the reply under it: GitHub's own block, which
 * Forge View only reads. */
const thread = (): ReviewThread => {
  const comment = (id: string, author: string, body: string, at: string): Comment => said(id, at, body, { author, path: "src/claims.ts", line: 4, reviewId: "R1" });
  return {
    resolved: false,
    outdated: false,
    path: "src/claims.ts",
    line: 4,
    originalLine: 4,
    startLine: null,
    originalStartLine: null,
    diffSide: "RIGHT",
    originalCommit: HEAD,
    comments: [comment("discussion_r1", "rev", "This drops the retry.", ago(2 * MINUTE)), comment("discussion_r2", "owner", "It does, on purpose.", ago(MINUTE))],
  };
};

// The whole screen with every kind of box in it, so the layout change shows in the diff as the screen
// it draws: the inline open Note and its reply, the folded resolved Note, the GitHub Comment and the
// Outdated section under them.
test("the Diff's boxes draw the whole screen", () => {
  const page = show({ columns: 120, rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files: [changed("src/claims.ts", BOXED)], commits: [commit(HEAD)], reviewThreads: [thread()] }));
  const answered = noteOn(page, 3, "extra line");
  reply(page.store, answered.id, "Twice, when the first is slow.", "agent");
  resolveNote(page.store, noteOn(page, 2, "new line", { body: "Naming is hard." }).id);
  // A Note the patch no longer shows: the later push rewrote its line, so its box stands in the
  // file's Outdated section.
  noteOn(page, 3, "rewritten line", { body: "This moved away." });

  page.app.press("3");

  expect(page.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                            reloading…
      open  acme/busy#7                                                                             owner · updated 6m ago
     PR 7
      review needed

     ┌ 2 History · 2 ──────────────────┐ ┏ 1 Overview · 3 Diff · 2 ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │   All changes                  │ ┃▾ src/claims.ts                                                            +1 −1┃
     │  │                              │ ┃@@ -1,3 +1,5 @@                                                                 ┃
     │▾  src/claims.ts:4   open 2m ago│ ┃   1    1  same one                                                             ┃
     │  │ rev · 2m ago                 │ ┃   2      -old line                                                             ┃
     │  │ This drops the retry.        │ ┃        2 +new line                                                             ┃
     │  │ owner · 1m ago               │ ┃│ ▸ you · just now · resolved · Naming is hard.                                │┃
     │  │ It does, on purpose.         │ ┃        3▐+extra line                                                           ┃
     │  │                              │ ┃╭──────────────────────────────────────────────────────────────────────────────╮┃
     │   Fix the thing                │ ┃│ you · just now                                                               │┃
     │    a1b2c3d  owner · 6m ago      │ ┃│ Does this retry twice?                                                       │┃
     │                                 │ ┃│ agent · just now                                                             │┃
     │                                 │ ┃│ Twice, when the first is slow.                                               │┃
     │                                 │ ┃╰──────────────────────────────────────────────────────────────────────────────╯┃
     │                                 │ ┃        4▐+more line                                                            ┃
     └─────────────────────────────────┘ ┃╭──────────────────────────────────────────────────────────────────────────────╮┃
     ┌ 4 Files ────────────────────────┐ ┃│ rev · 2m ago · GitHub                                                        │┃
     │                            +1 −1│ ┃│ This drops the retry.                                                        │┃
     │▾ src/                           │ ┃│ you · 1m ago                                                                 │┃
     │    claims.ts · 2           +1 −1│ ┃│ It does, on purpose.                                                         │┃
     │                                 │ ┃╰──────────────────────────────────────────────────────────────────────────────╯┃
     │                                 │ ┃   3    5  same two                                                             ┃
     │                                 │ ┃Outdated                                                                        ┃
     │                                 │ ┃line 3 · a1b2c3d                                                                ┃
     │                                 │ ┃        3  rewritten line                                                       ┃
     │                                 │ ┃╭──────────────────────────────────────────────────────────────────────────────╮┃
     │                                 │ ┃│ you · just now                                                               │┃
     │                                 │ ┃│ This moved away.                                                             │┃
     │                                 │ ┃╰──────────────────────────────────────────────────────────────────────────────╯┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     └─────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · o y link · R reload · / search · ? help · q back"
  `);
});

test("a Note composer keeps its text and the keys as the page resizes across 150 columns both ways", () => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  page.text();
  page.app.press("j");
  page.app.press("j");
  page.app.press("c");
  page.app.type("First line");
  expect(page.text()).toContain("Note on src/app auth.ts line 1");
  expect(page.text()).toContain("First line");

  // Narrowing below 150 keeps the composer over the Diff and the keys in it: `2` is typed into the
  // body instead of switching the page to its History tab.
  page.app.resize(120, 30);
  expect(page.text()).toContain("Note on src/app auth.ts line 1");
  expect(page.text()).toContain("First line");
  page.app.press("2");
  expect(page.text()).toContain("First line2");
  expect(page.text()).toContain("Note on src/app auth.ts line 1");

  // Widening back to 150 columns or more keeps the box and what was typed in it: `1` is typed into
  // the body instead of switching the right pane to its Overview.
  page.app.resize(160, 30);
  expect(page.text()).toContain("First line2");
  expect(page.text()).toContain("Note on src/app auth.ts line 1");
  page.app.press("1");
  expect(page.text()).toContain("First line21");
  expect(page.text()).toContain("Note on src/app auth.ts line 1");
});

test("a Note composer with no room closes and takes no keys at every height on the Item page", () => {
  for (const columns of [80, 160]) {
    for (let rows = 1; rows <= 12; rows += 1) {
      const at = `${columns}x${rows}`;
      const page = show({ columns: 160, rows: 30 });
      page.store.track("acme/busy");
      page.store.putItem("acme/busy", 7, withFiles());
      page.app.press("3");
      page.text();
      page.app.press("j");
      page.app.press("j");
      page.app.press("c");
      page.app.type("draft");
      expect(page.text(), at).toContain("Note on src/app auth.ts line 1");

      page.app.resize(columns, rows);
      const resized = page.text();
      const box = resized.includes("Note on src/app auth.ts line 1");
      expect(resized.includes(COMPOSER_LINE), `${at} footer`).toBe(box);

      page.app.type("x");
      const typed = page.text();
      if (box) expect(typed, `${at} typed`).toContain("draftx");
      else expect(typed, `${at} hidden`).not.toContain("draftx");
      page.app.press("ctrl+s");
      const notes = page.store.notesOn(pullRequestSubject("acme/busy", 7));
      if (box) {
        expect(notes, `${at} saved`).toHaveLength(1);
        expect(notes[0]!.body, `${at} body`).toBe("draftx");
      } else {
        expect(notes, `${at} unsaved`).toHaveLength(0);
      }
      page.stop();
    }
  }
});

// The whole screen with the composer open over the Diff, which is where the owner writes a Note.
test("the Note composer over the Diff draws the whole screen", () => {
  const page = show({ columns: 120, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  // The frame the Diff's keys act on, drawn once so its pane is there for `c` to stand in, and the
  // patch given the keys it takes to write a Note.
  page.screen();
  // Down to the patch's first code row, which is the line `c` writes a Note on.
  page.app.press("j");
  page.app.press("j");
  page.app.press("c");
  page.app.type("Retries twice, and only on a 5xx.");
  page.app.press("enter");
  page.app.type("Ask what the retry costs.");

  expect(page.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                            reloading…
      open  acme/busy#7                                                                             owner · updated 6m ago
     PR 7
      review needed

     ┌ 2 History · 1 ──────────────────┐ ┏  Note on src/app auth.ts line 1  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │   All changes                  │ ┃Retries twice, and only on a 5xx.                                               ┃
     │  │                              │ ┃Ask what the retry costs.▉                                                      ┃
     │   Fix the thing                │ ┃                                                                                ┃
     │    a1b2c3d  owner · 6m ago      │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     └─────────────────────────────────┘ ┃                                                                                ┃
     ┌ 4 Files ────────────────────────┐ ┃                                                                                ┃
     │                            +3 −3│ ┃                                                                                ┃
     │▾ src/                           │ ┃                                                                                ┃
     │    app auth.ts             +1 −1│ ┃                                                                                ┃
     │    other.ts                +1 −1│ ┃                                                                                ┃
     │  pnpm-lock.yaml            +1 −1│ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     └─────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    enter new line · ctrl+s save · esc discard"
  `);
});

test("the page's Diff tab draws the marks its panes carry", () => {
  // What the marks say is the Diff's rule, proved in diff-view.test.ts; the page only shows that its
  // Diff tab hands them to the Diff's panes.
  const page = show({ columns: 120, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files: manyFiles(40), commits: [commit(HEAD)] }));

  page.app.press("3");
  expect(bordersOf(page.screen(), "Files").bottom).toMatch(/↓ \d+ more lines/);
  page.app.press("tab");
  expect(bordersOf(page.screen(), "3 Diff").bottom).toMatch(/↓ \d+ more lines/);
});

/** GitHub's answer to a commit read: the files each sha carries, its parent when one is given, and
 * every request it got. */
const commitTransport = (
  bySha: Record<string, readonly { filename: string; additions: number; deletions: number; patch?: string }[]>,
  parentOf: Record<string, string> = {},
): { transport: GhTransport; calls: string[] } => {
  const calls: string[] = [];
  const transport: GhTransport = async (request) => {
    calls.push(request.path);
    const sha = /\/commits\/([^?]+)/.exec(request.path)?.[1] ?? "";
    const parent = parentOf[sha];
    const body = { sha, files: bySha[sha] ?? [], ...(parent === undefined ? {} : { parents: [{ sha: parent }] }) };
    return { status: 200, body: JSON.stringify(body), stderr: "", headers: {} };
  };
  return { transport, calls };
};

/** GitHub's answer to a commit read that the test lands: each request waits until the test
 * releases that sha, with its files or a failure, and every requested sha is kept in order. */
const heldCommitTransport = (
  bySha: Record<string, readonly { filename: string; additions: number; deletions: number; patch?: string }[]>,
): { transport: GhTransport; calls: string[]; release: (sha: string, status?: number) => void } => {
  const calls: string[] = [];
  const waiting: Array<{ sha: string; answer: (status: number) => void }> = [];
  const transport: GhTransport = (request) => {
    const sha = /\/commits\/([^?]+)/.exec(request.path)?.[1] ?? "";
    calls.push(sha);
    return new Promise<GhResponse>((resolve) => {
      waiting.push({
        sha,
        answer: (status) =>
          resolve(
            status === 200
              ? { status: 200, body: JSON.stringify({ sha, files: bySha[sha] ?? [] }), stderr: "", headers: {} }
              : { status, body: "boom", stderr: "boom", headers: {} },
          ),
      });
    });
  };
  const release = (sha: string, status = 200): void => {
    for (let at = waiting.length - 1; at >= 0; at -= 1) {
      if (waiting[at]!.sha !== sha) continue;
      const [entry] = waiting.splice(at, 1);
      entry!.answer(status);
    }
  };
  return { transport, calls, release };
};

/** Opens the second commit's Diff with the tree hidden and the rows stacked, where the commit-notes
 * tests move its cursor from the file header. */
const openSecondCommit = async (page: Page): Promise<void> => {
  page.store.putSetting("tui.diff.tree", "hidden");
  page.store.putSetting("tui.diff.view", "stacked");
  page.app.press("2");
  page.app.press("j");
  page.app.press("enter");
  await flush();
};

/** Goes to the top of the commit's Diff, moves `rows` code rows down, and writes `body` as a Note. */
const writeAtRow = (page: Page, rows: number, body: string): void => {
  page.app.press("g");
  page.app.press("g");
  for (let i = 0; i < rows; i += 1) page.app.press("j");
  page.app.press("c");
  page.app.type(body);
  page.app.press("ctrl+s");
};

/** Where the first row holding `text` is, or -1 when nothing holds it. */
const atRow = (lines: string[], text: string): number => lines.findIndex((line) => line.includes(text));

const SECOND = "bbbbbbb1234567890abcdef1234567890abcdef0";

const withSecondCommit = (extra: Partial<ItemDetail> = {}): ItemDetail =>
  withFiles({
    commits: [commit(HEAD), { ...commit(SECOND), headline: "Second commit\nwith a body", committedDate: ago(MINUTE) }],
    ...extra,
  });

/** The Item page for a PR with two commits, read through `transport`, with the second commit opened
 * from the History and its read still waiting for the test. */
const heldCommitPage = (transport: GhTransport): Page => {
  const page = show({ columns: 120, rows: 30, githubTransport: transport });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withSecondCommit());
  page.app.press("2");
  page.app.press("j");
  page.app.press("enter");
  return page;
};

/** Moves the History's cursor from the second commit to the head commit and opens it. */
const openHeadCommit = (page: Page): void => {
  page.app.press("2");
  page.app.press("j");
  page.app.press("enter");
};

test("beside the Diff, enter on a commit updates the Diff while the History keeps the keys", async () => {
  const { transport, calls } = commitTransport({
    [SECOND]: [{ filename: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" }],
  });
  const page = show({ columns: 160, rows: 40, githubTransport: transport });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withSecondCommit());
  page.text();
  page.app.press("3");
  page.text();

  // `tab` cycles the panes on screen: the file tree, the Diff, then the History beside them.
  // `tab` from the patch goes to the History beside it.
  page.app.press("tab");
  expect(bandOf(page)).toContain("All changes");
  expect(page.text()).toContain("same line");
  page.app.press("j");
  expect(bandOf(page)).toContain("Secon");

  page.app.press("enter");
  expect(page.text()).toContain("loading…");
  await flush();
  expect(calls).toHaveLength(1);
  const chosen = page.text();
  expect(chosen).toContain("only in commit");
  expect(chosen).not.toContain("same line");
  expect(chosen).toContain("All changes");
  // The History still has the keys: its band stays on the commit, and `k` moves it back to All changes
  // while the Diff keeps showing the commit the History picked.
  expect(bandOf(page)).toContain("Secon");
  page.app.press("k");
  expect(bandOf(page)).toContain("All changes");
  expect(page.text()).toContain("only in commit");
  // `tab` moves back to the Diff, and once around the cycle returns to the History.
  page.app.press("tab");
  expect(bandOf(page)).not.toContain("All changes");
  page.app.press("tab");
  page.app.press("tab");
  expect(bandOf(page)).toContain("All changes");
});

test("History opens with All changes, and enter on a commit shows only its files and its title", async () => {
  const { transport, calls } = commitTransport({
    [SECOND]: [{ filename: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" }],
  });
  const page = show({ columns: 160, rows: 40, githubTransport: transport });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withSecondCommit());

  page.app.press("2");
  const history = page.screen();
  const all = history.findIndex((line) => line.includes("All changes"));
  const second = history.findIndex((line) => line.includes("Second commit"));
  expect(all).toBeGreaterThan(-1);
  expect(all).toBeLessThan(second);
  // Moving the cursor asks GitHub for nothing: only `enter` picks a scope.
  page.app.press("j");
  page.app.press("k");
  await flush();
  expect(calls).toEqual([]);

  page.app.press("j");
  page.app.press("enter");
  // While the commit's files are read the Diff says it is loading, under the commit's title.
  expect(page.text()).toContain("loading…");
  expect(page.text()).toContain("commit bbbbbbb · Second commit");
  await flush();

  expect(calls).toHaveLength(1);
  const diff = page.text();
  expect(diff).toContain("commit bbbbbbb · Second commit");
  expect(diff).toContain("src/commit-only.ts");
  expect(diff).toContain("only in commit");
  expect(diff).not.toContain("src/other.ts");
  expect(diff).not.toContain("same line");

  // A second `enter` on the same commit reads the cache: no second request, same files.
  page.app.press("2");
  page.app.press("enter");
  await flush();
  expect(calls).toHaveLength(1);
  expect(page.text()).toContain("commit bbbbbbb · Second commit");
  expect(page.text()).toContain("only in commit");
});

test("a second enter while a commit read is in flight asks GitHub once", async () => {
  const { transport, calls, release } = heldCommitTransport({
    [SECOND]: [{ filename: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" }],
  });
  const page = heldCommitPage(transport);
  // The first read has not landed yet: another `enter` on the same commit waits for it.
  page.app.press("2");
  page.app.press("enter");
  expect(calls).toEqual([SECOND]);

  release(SECOND);
  await flush();
  expect(calls).toEqual([SECOND]);
  expect(page.text()).toContain("only in commit");
});

test("a commit read that lands after another commit is opened does not redraw", async () => {
  const { transport, calls, release } = heldCommitTransport({
    [SECOND]: [{ filename: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" }],
    [HEAD]: [{ filename: "src/head-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+head only" }],
  });
  const page = heldCommitPage(transport);
  openHeadCommit(page);
  expect(calls).toEqual([SECOND, HEAD]);

  release(HEAD);
  await flush();
  expect(page.text()).toContain("head only");

  // Count the page's own redraws from here: the second commit's read lands after another commit
  // is shown, so it leaves the page alone and draws nothing.
  const redraw = page.app.frame.redraw;
  let redraws = 0;
  page.app.frame.redraw = () => {
    redraws += 1;
    redraw();
  };
  release(SECOND);
  await flush();
  expect(redraws).toBe(0);
  expect(page.text()).toContain("head only");
  expect(page.text()).not.toContain("only in commit");
  expect(page.text()).not.toContain("could not load commit");
});

test("a commit read that fails after another commit is opened leaves no notice or error", async () => {
  const { transport, calls, release } = heldCommitTransport({
    [SECOND]: [{ filename: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" }],
    [HEAD]: [{ filename: "src/head-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+head only" }],
  });
  const page = heldCommitPage(transport);
  openHeadCommit(page);
  release(HEAD);
  await flush();
  expect(page.text()).toContain("head only");

  // The first commit's read fails while the head commit is shown: no popup, and the pane keeps
  // drawing the head commit's files with no error on the commit now shown.
  release(SECOND, 500);
  await flush();
  const shown = page.text();
  expect(calls).toEqual([SECOND, HEAD]);
  expect(shown).toContain("head only");
  expect(shown).not.toContain("╭  Error  ");
  expect(shown).not.toContain("could not load commit");
});

test("enter on All changes brings back the whole pull request, and so does a in the Diff", async () => {
  const { transport, calls } = commitTransport({
    [SECOND]: [{ filename: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" }],
  });
  const page = show({ columns: 120, rows: 30, githubTransport: transport });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withSecondCommit());

  page.app.press("2");
  page.app.press("j");
  page.app.press("enter");
  await flush();
  expect(page.text()).toContain("only in commit");

  // `a` in the Diff returns to all changes, with today's title and every file.
  page.app.press("a");
  expect(page.text()).toContain("same line");
  expect(page.text()).not.toContain("only in commit");
  expect(page.text()).not.toContain("commit bbbbbbb");

  // Enter on the All changes entry at the top of the History does the same.
  page.app.press("2");
  page.app.press("g");
  page.app.press("g");
  page.app.press("enter");
  expect(page.text()).toContain("same line");
  expect(page.text()).not.toContain("only in commit");
  expect(calls).toHaveLength(1);
});

test("the History marks the entry whose scope the Diff shows, and the mark follows scope changes", async () => {
  const { transport } = commitTransport({
    [SECOND]: [{ filename: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" }],
  });
  const page = show({ columns: 200, rows: 30, githubTransport: transport });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withSecondCommit());

  page.app.press("2");
  // With the cursor on All changes, its focused band is the cursor's; moving off leaves it marked
  // as the entry whose scope the Diff shows.
  let lines = page.screen();
  let row = lines.findIndex((line) => line.includes("All changes"));
  expect(page.app.cell(2, row).bg).toBe(palette().focusBg);
  page.app.press("j");
  lines = page.screen();
  row = lines.findIndex((line) => line.includes("All changes"));
  expect(page.app.cell(2, row).bg).toBe(palette().markBg);

  // Pick the commit, come back to History, and moving off it leaves its mark behind.
  page.app.press("enter");
  await flush();
  page.app.press("2");
  page.app.press("k");
  lines = page.screen();
  const all = lines.findIndex((line) => line.includes("All changes"));
  const second = lines.findIndex((line) => line.includes("Second commit") && /^\s*[┃│]/u.test(line));
  expect(page.app.cell(2, all).bg).toBe(palette().focusBg);
  expect(page.app.cell(2, second).bg).toBe(palette().markBg);

  // Back in the Diff, `a` returns to all changes; History marks All changes, not the commit.
  page.app.press("j");
  page.app.press("3");
  page.app.press("a");
  page.app.press("2");
  lines = page.screen();
  const allAfter = lines.findIndex((line) => line.includes("All changes"));
  const secondAfter = lines.findIndex((line) => line.includes("Second commit") && /^\s*[┃│]/u.test(line));
  expect(page.app.cell(2, allAfter).bg).toBe(palette().markBg);
  expect(page.app.cell(2, secondAfter).bg).toBe(palette().focusBg);
});

const COMMIT_FILES = [
  { filename: "src/app auth.ts", additions: 1, deletions: 1, patch: "@@ -1,3 +1,4 @@\n same line\n-old line\n+new line" },
];

/** The PR's files at head, with the commit Diff's lines written there too. */
const withCommitFiles = (extra: Partial<ItemDetail> = {}): ItemDetail =>
  withSecondCommit({
    files: [changed("src/app auth.ts", `@@ -1,3 +1,4 @@\n same line\n-old line\n+new line\n+extra line\n+${LONG}`)],
    ...extra,
  });

test("c writes a Note on each side of a commit's Diff, anchored to the commit and its parent", async () => {
  const { transport } = commitTransport({ [SECOND]: COMMIT_FILES }, { [SECOND]: HEAD });
  const page = show({ columns: 120, rows: 30, githubTransport: transport });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withCommitFiles());
  const subject = pullRequestSubject("acme/busy", 7);

  await openSecondCommit(page);
  // The file header, the hunk header, the context row, the removed row and then the added row.
  writeAtRow(page, 4, "Right on the commit");
  expect(page.text()).toContain("Right on the commit");
  writeAtRow(page, 3, "Left on the commit");
  expect(page.text()).toContain("Left on the commit");

  const notes = page.store.notesOn(subject);
  expect(notes).toHaveLength(2);
  expect(notes[0]).toMatchObject({
    subject,
    anchor: SECOND,
    location: { path: "src/app auth.ts", side: "new", firstLine: 2, lastLine: 2, lines: ["new line"] },
    body: "Right on the commit",
  });
  expect(notes[1]).toMatchObject({
    subject,
    anchor: HEAD,
    location: { path: "src/app auth.ts", side: "old", firstLine: 2, lastLine: 2, lines: ["old line"] },
    body: "Left on the commit",
  });
});

test("a right-side Note written on a commit shows on All changes, then goes Outdated labelled with its short sha", async () => {
  const { transport } = commitTransport({ [SECOND]: COMMIT_FILES }, { [SECOND]: HEAD });
  const page = show({ columns: 120, rows: 30, githubTransport: transport });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withCommitFiles());

  await openSecondCommit(page);
  writeAtRow(page, 4, "Right on the commit");

  // All changes shows it inline while head still has the same line standing.
  page.app.press("a");
  let lines = page.screen();
  expect(atRow(lines, "Right on the commit")).toBeGreaterThan(atRow(lines, "new line"));
  expect(atRow(lines, "Outdated")).toBe(-1);

  // A later push rewrites the line it was written on: the Note moves to Outdated under its Anchor's
  // short sha, still naming where it came from.
  page.store.putItem(
    "acme/busy",
    7,
    withCommitFiles({ files: [changed("src/app auth.ts", "@@ -1,3 +1,4 @@\n same line\n-old line\n+new line changed")] }),
  );
  lines = page.screen();
  const outdated = atRow(lines, "Outdated");
  expect(outdated).toBeGreaterThan(atRow(lines, "new line changed"));
  expect(atRow(lines, "Right on the commit")).toBeGreaterThan(outdated);
  expect(lines[outdated + 1]).toContain("bbbbbbb");
});

test("a left-side Note written on a commit shows inline only on its commit", async () => {
  const { transport } = commitTransport({ [SECOND]: COMMIT_FILES }, { [SECOND]: HEAD });
  const page = show({ columns: 120, rows: 30, githubTransport: transport });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withCommitFiles());

  await openSecondCommit(page);
  writeAtRow(page, 3, "Left on the commit");
  let lines = page.screen();
  expect(atRow(lines, "Left on the commit")).toBeGreaterThan(atRow(lines, "old line"));
  expect(atRow(lines, "Outdated")).toBe(-1);

  // All changes has the PR's base on its old side, not this commit's parent: it is never inline there.
  page.app.press("a");
  lines = page.screen();
  const outdated = atRow(lines, "Outdated");
  expect(outdated).toBeGreaterThan(atRow(lines, "old line"));
  expect(atRow(lines, "Left on the commit")).toBeGreaterThan(outdated);
  expect(lines[outdated + 1]).toContain("a1b2c3d");
});

test("a commit's files that fail to load say so, and enter asks again after clearing the error", async () => {
  const { transport, calls, release } = heldCommitTransport({
    [SECOND]: [{ filename: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" }],
  });
  const page = heldCommitPage(transport);
  release(SECOND, 500);
  await flush();
  expect(page.text()).toContain("╭  Error  ");
  expect(page.text()).toContain("could not load commit");
  expect(page.text()).toContain("500");
  expect(page.screen().at(-1)).not.toContain("could not load commit");

  // The Diff pane itself says the error, not only the notice over it: changing tabs clears the
  // notice, and the pane still names the failure.
  page.app.press("2");
  page.app.press("3");
  expect(page.text()).toContain("could not load commit");
  expect(page.text()).not.toContain("╭  Error  ");

  // A failure wrote nothing to the cache, so the next `enter` on that commit asks again, clearing
  // the error while the retry is in flight and drawing the Diff when it lands.
  page.app.press("2");
  page.app.press("enter");
  expect(page.text()).toContain("loading…");
  expect(page.text()).not.toContain("could not load commit");
  expect(calls).toHaveLength(2);
  release(SECOND);
  await flush();
  expect(calls).toHaveLength(2);
  expect(page.text()).toContain("only in commit");
  expect(page.text()).not.toContain("could not load commit");
});

test("a not-tracked read that arrives after another commit is shown leaves the page alone", async () => {
  // No screen can make the not-tracked answer arrive late: commitFiles returns null before it
  // awaits anything, so the module is driven directly to open another commit before its microtask.
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  const notices: string[] = [];
  let redraws = 0;
  const diffs = createCommitDiffs({
    store,
    repo: "acme/busy",
    clock,
    redraw: () => {
      redraws += 1;
    },
    emitNotice: (notice) => notices.push(notice.words),
  });
  const first = commit(SECOND);
  const second = commit(HEAD);
  diffs.show(first);
  diffs.ask(first);
  diffs.show(second);
  await flush();
  expect(notices).toEqual([]);
  expect(diffs.errorOf(first)).toBeNull();
  expect(diffs.errorOf(second)).toBeNull();
  expect(redraws).toBe(0);
});
