// The Item page's History: its cursor, folds and scroll, driven through the page.

import { afterEach, expect, test } from "bun:test";

import { ago, DAY, fullPR, HOUR, MINUTE } from "../fixtures.ts";
import { HEAD, said } from "./history-testing.ts";
import { NF } from "./icons.ts";
import { bandOf, changed, detail, holdsKeys, notes, panesOf, show, withHistory, type Page } from "./item-view-testing.ts";
import { LIGHT, palette, usePalette } from "./palette.ts";

/** Each test draws in the light scheme, whatever one it switched to. */
afterEach(() => usePalette(LIGHT));

test("the History tab's label counts the threads nested under their reviews", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  // The commit, the comment, the review, the thread it started, and the thread no review claims.
  expect(page.text()).toContain("2 History · 5");
});

/** The rows of the page that wear the focus band: the cursor's row in whichever pane has the keys. */
const bandedRows = (page: Page): number[] => {
  const lines = page.screen();
  const at: number[] = [];
  for (let y = 0; y < lines.length; y += 1) {
    if (!/^[│┃]/u.test(lines[y]!.trimStart())) continue;
    for (let x = 0; x < (lines[y]?.length ?? 0); x += 1) {
      if (page.app.cell(x, y).bg === palette().focusBg) {
        at.push(y);
        break;
      }
    }
  }
  return at;
};

test("j k, d u and gg G move the History cursor, and the cursor's entry stays on screen", () => {
  const page = show({ rows: 20 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { comments: notes(30) }));

  page.app.press("2");
  const band = (): string => bandOf(page);
  // The cursor is a band across the entry's header, as every TUI list draws it: no `>` marker.
  // It starts on All changes, above the newest entry.
  expect(band()).toContain("All changes");
  expect(page.text()).not.toContain(">");

  page.app.press("j");
  expect(band()).toContain("user01");
  page.app.press("j");
  expect(band()).toContain("user02");
  page.app.press("k");
  expect(band()).toContain("user01");
  page.app.press("d");
  expect(band()).not.toContain("user01");
  page.app.press("u");
  expect(band()).toContain("user01");

  // G puts the cursor on the last entry and scrolls it into sight; gg comes back to the first.
  page.app.press("G");
  expect(band()).toContain("user30");
  expect(page.screen().join("\n")).not.toContain("user01");

  page.app.press("g");
  page.app.press("g");
  expect(band()).toContain("All changes");
  page.app.press("j");
  expect(band()).toContain("user01");
  expect(page.screen().join("\n")).toContain("user01");
});

test("a partly scrolled entry draws only inside the History pane, never over the header or the tabs", () => {
  const page = show({ columns: 80, rows: 20 });
  page.store.track("acme/busy");
  const tall = Array.from({ length: 15 }, (_, i) => `TOP_LINE_${i + 1}`).join("\n\n");
  page.store.putItem(
    "acme/busy",
    7,
    detail(fullPR("acme/busy", 7), {
      comments: [said("issuecomment-tall", ago(HOUR), tall, { author: "alambike" }), said("issuecomment-bottom", ago(2 * HOUR), "BOTTOM_COMMENT", { author: "owner" })],
    }),
  );

  page.app.press("2");
  // What the page draws above the pane's own box: the header and the tabs it folded above it.
  const before = page.screen();
  const head = before.findIndex((line) => line.includes("2 History") && /[┏┌]/u.test(line));
  expect(head).toBeGreaterThan(0);
  const above = (): string[] => page.screen().slice(0, head);

  expect(above()).toEqual(before.slice(0, head));
  // The second comment's cursor scrolls the pane into the middle of the first, tall one, whose
  // lines above the pane must not be drawn at all.
  page.app.press("j");
  expect(above()).toEqual(before.slice(0, head));
  expect(above().join("\n")).not.toContain("TOP_LINE_");
  // Scrolling back up into the tall entry clips it at the pane's top edge the same way.
  page.app.press("k");
  expect(above()).toEqual(before.slice(0, head));
  expect(above().join("\n")).not.toContain("TOP_LINE_");
});

test("space toggles the entry's fold, h folds it and l unfolds it, and enter never folds", () => {
  const page = show({ columns: 200, rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  page.app.press("2");
  // All changes is one line and only picks the scope; the commit below it is one line too, so
  // there is nothing to fold on either.
  expect(bandOf(page)).toContain("All changes");
  page.app.press("j");
  expect(bandOf(page)).toContain(NF.commit);
  const before = page.screen();
  page.app.press("space");
  page.app.press("h");
  page.app.press("l");
  expect(page.screen()).toEqual(before);
  // `enter` never folds: it picks the commit's scope and opens the Diff, leaving the History as it was.
  page.app.press("enter");
  expect(page.text()).toContain("commit ");
  page.app.press("2");
  expect(page.text()).toContain("Home › acme/busy#7");

  // The review below the commit folds away and back, the cursor staying on its own entry.
  page.app.press("j");
  expect(bandOf(page)).toContain(NF.changes);
  expect(page.text()).toContain("A second 401 must not be swallowed.");
  page.app.press("space");
  expect(page.text()).not.toContain("A second 401 must not be swallowed.");
  expect(bandOf(page)).toContain(NF.changes);
  expect(bandOf(page).trimStart()).toStartWith("▸");
  page.app.press("l");
  expect(page.text()).toContain("A second 401 must not be swallowed.");
  expect(bandOf(page).trimStart()).toStartWith("▾");
  page.app.press("h");
  expect(page.text()).not.toContain("A second 401 must not be swallowed.");

  // A resolved thread starts folded; `space` opens it, `enter` leaves it as it is, `h` closes it.
  page.app.press("G");
  expect(bandOf(page)).toContain("resolved");
  expect(page.text()).not.toContain("Is this still needed?");
  page.app.press("enter");
  expect(page.text()).not.toContain("Is this still needed?");
  page.app.press("space");
  expect(page.text()).toContain("Is this still needed?");
  page.app.press("h");
  expect(page.text()).not.toContain("Is this still needed?");

  // `h` is the tab's, so the page is still on the stack; `esc` and `q` still go back.
  expect(page.text()).toContain("Home › acme/busy#7");
  page.app.press("escape");
  expect(page.text()).not.toContain("Home › acme/busy#7");
  page.app.press("x");
  expect(page.text()).toContain("Home › acme/busy#7");
  page.app.press("q");
  expect(page.text()).not.toContain("Home › acme/busy#7");
});

test("the History tab's o and y are the page's: it opens and copies what the entry points at", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  // The cursor starts on All changes, which has no URL; the commit below it does.
  page.app.press("2");
  page.app.press("j");
  page.app.press("o");
  page.app.press("y");

  const url = `https://github.com/acme/busy/commit/${HEAD}`;
  expect(page.opened).toEqual([url]);
  expect(page.app.copied()).toEqual([url]);
});

test("gd takes a thread to its line in the Diff, unfolded, and any other entry to the tab", () => {
  // New lines 40 to 43, so the thread's line 42 is the line the patch adds.
  const patch = "@@ -40,3 +40,4 @@\n ctx one\n ctx two\n+added line\n ctx three";
  const page = show({ columns: 200, rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: [changed("src/github/app/auth.ts", patch)] }));

  page.app.press("2");
  for (let i = 0; i < 3; i += 1) page.app.press("j");
  expect(bandOf(page)).toContain("src/github/app/auth.ts:42");

  page.app.press("g");
  page.app.press("d");
  // The Diff's tab, the file unfolded, the cursor on the thread's line.
  expect(page.text()).toContain("Files");
  expect(page.text()).toContain("+added line");
  expect(bandOf(page)).toContain("added line");

  // Back on the History the cursor is still on the thread; a commit's `gd` only takes the tab.
  page.app.press("2");
  expect(bandOf(page)).toContain("src/github/app/auth.ts:42");
  page.app.press("g");
  page.app.press("g");
  expect(bandOf(page)).toContain("All changes");
  page.app.press("j");
  expect(bandOf(page)).toContain(NF.commit);
  page.app.press("g");
  page.app.press("d");
  expect(page.text()).toContain("Files");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
  expect(page.text()).not.toContain("3 commit");
});

test("gd goes to the top of the Diff when the thread's file is not in it", () => {
  const page = show({ columns: 200, rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: [changed("src/other.ts", "@@ -1,1 +1,2 @@\n a\n+b")] }));

  page.app.press("2");
  for (let i = 0; i < 3; i += 1) page.app.press("j");
  expect(bandOf(page)).toContain("src/github/app/auth.ts:42");

  page.app.press("g");
  page.app.press("d");
  expect(page.text()).toContain("Files");
  // Nothing of the thread's file to show, so the cursor stays at the Diff's first line.
  expect(bandOf(page)).toContain("src/other.ts");
});

test("the History keeps its cursor, its folds and its scroll across tabs and refreshes", () => {
  const page = show({ columns: 200, rows: 24 });
  page.store.track("acme/busy");
  const before = withHistory({ commits: [], reviews: [], comments: notes(12) });
  page.store.putItem("acme/busy", 7, before);

  page.app.press("2");
  for (let i = 0; i < 4; i += 1) page.app.press("j");
  expect(bandOf(page)).toContain("user04");
  page.app.press("h");
  expect(page.text()).not.toContain("Note 04");

  // Down at the last entry, which the pane has to scroll to show.
  page.app.press("G");
  expect(bandOf(page)).toContain("resolved");
  const kept = page.screen();

  // Another tab and back: the same screen, entry for entry.
  page.app.press("1");
  expect(page.text()).not.toContain("Note 04");
  page.app.press("2");
  expect(page.screen()).toEqual(kept);

  // A refresh that says the same thing changes nothing.
  page.store.putItem("acme/busy", 7, before);
  expect(page.screen()).toEqual(kept);

  // A refresh with an entry above the cursor keeps the cursor on its own entry, and the fold.
  page.store.putItem("acme/busy", 7, withHistory({ commits: [], reviews: [], comments: [...notes(12), said("issuecomment-00", ago(30 * MINUTE), "Note 00", { author: "user00" })] }));
  expect(bandOf(page)).toContain("resolved");

  page.app.press("g");
  page.app.press("g");
  expect(bandOf(page)).toContain("All changes");
  page.app.press("j");
  expect(bandOf(page)).toContain("user00");
  for (let i = 0; i < 4; i += 1) page.app.press("j");
  expect(bandOf(page)).toContain("user04");
  expect(bandOf(page).trimStart()).toStartWith("▸");
});

test("the History tab says its own keys in the footer", () => {
  const page = show({ columns: 200, rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  page.app.press("2");
  const footer = page.screen().find((line) => line.includes("space fold"))!;
  expect(footer).toContain("j k move");
  expect(footer).toContain("o y link");
  expect(footer).toContain("gd thread in the Diff");
});

test("at 200 columns the History's ages reach the pane's edge while its prose keeps to its measure", () => {
  const page = show({ columns: 200, rows: 30 });
  page.store.track("acme/busy");
  const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { comments: [said("issuecomment-1", ago(2 * DAY), long, { author: "rgarcia-prefapp" })] }));
  page.app.press("2");

  const lines = page.screen();
  const { divider } = panesOf(page);
  const head = lines.findIndex((line) => line.includes("rgarcia-prefapp"));

  // The entry's age right-aligns to the History's last inner column, one column in from its box's
  // right border in the left column.
  expect(head).toBeGreaterThan(0);
  const left = lines[head]!.slice(0, divider).trimEnd();
  expect(left).toEndWith("2d ago┃");
  expect(left.length).toBe(divider);
  expect(left.length - 1).toBe(left.indexOf("2d ago") + "2d ago".length);

  // The prose wraps inside the left pane's measure, not spilling across the divider.
  const body = lines.filter((line) => line.slice(2, divider - 1).trimStart().startsWith("word"));
  expect(body.length).toBeGreaterThan(1);
  for (const line of body) expect(line[divider]).toBe(" ");

  // The panel under the body reaches the pane's edge all the same, as the cursor's band does.
  const bodyRow = lines.indexOf(body[0]!);
  expect(page.app.cell(divider - 2, bodyRow).bg).toBe(LIGHT.panelBg);
});

test("a refresh under the Overview leaves the History's cursor on its entry", () => {
  const page = show({ columns: 160, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { comments: notes(12) }));
  page.app.press("2");
  page.app.press("j");
  page.app.press("j");
  page.app.press("j");
  expect(bandOf(page)).toContain("user03");
  page.app.press("1");
  expect(bandedRows(page)).toEqual([]);

  // A poll lands with a newer entry above the cursor: the band stays off while the Overview has the
  // keys, and the cursor is on its own entry when the History gets them back.
  const refreshed = [...notes(12), said("issuecomment-00", ago(30 * MINUTE), "Note 00", { author: "user00" })];
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { comments: refreshed }));
  expect(bandedRows(page)).toEqual([]);
  page.app.press("2");
  expect(bandOf(page)).toContain("user03");
});
