// The Item page's Overview: the body's scroll and wrapping, driven through the page.

import { afterEach, expect, test } from "bun:test";

import { fakeClock } from "../fake-clock.ts";
import { fullPR } from "../fixtures.ts";
import { openStore } from "../store/index.ts";
import { commit, HEAD } from "./history-testing.ts";
import { detail, FILES, longBody, scrollable, show, type Page } from "./item-view-testing.ts";
import { LIGHT, usePalette } from "./palette.ts";

/** Each test draws in the light scheme, whatever one it switched to. */
afterEach(() => usePalette(LIGHT));

test("a page narrower than its panes draws no line wider than the terminal and never throws", () => {
  const body = ["Before the block.", "", "```ts", "const a = 1;", "```"].join("\n");
  const cases: [columns: number, rows: number][] = [
    [3, 12],
    [4, 12],
    [5, 12],
    [6, 12],
    [7, 12],
    [8, 12],
    [9, 12],
    [10, 12],
    [40, 12],
    [40, 4],
    [59, 8],
  ];
  for (const [columns, rows] of cases) {
    const page = show({ columns, rows });
    page.store.track("acme/busy");
    page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body })));
    const lines = page.screen();
    expect(lines, `${columns}x${rows}`).toHaveLength(rows);
    for (const line of lines) expect([...line].length, `${columns}x${rows}`).toBeLessThanOrEqual(columns);
  }
});

test("j and k scroll the Overview, d and u half a page, gg and G the ends", () => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  const body = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the body.`).join("\n\n");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body })));

  expect(page.text()).toContain("Line 1 of the body.");

  page.app.press("j");
  expect(page.text()).not.toContain("Line 1 of the body.");
  page.app.press("k");
  expect(page.text()).toContain("Line 1 of the body.");

  page.app.press("G");
  expect(page.text()).toContain("Line 60 of the body.");

  page.app.press("g");
  page.app.press("g");
  expect(page.text()).toContain("Line 1 of the body.");

  page.app.press("d");
  expect(page.text()).not.toContain("Line 1 of the body.");
  page.app.press("u");
  expect(page.text()).toContain("Line 1 of the body.");

  page.app.press("ctrl+d");
  expect(page.text()).not.toContain("Line 1 of the body.");
  page.app.press("ctrl+u");
  expect(page.text()).toContain("Line 1 of the body.");

  // Back at the top the rule under the tabs says nothing above, and the rest below still.
  expect(page.text()).not.toContain("↑");
  expect(page.text()).toMatch(/↓ \d+ more lines/);
});

/** Where the Overview says its body starts: `↑ 10 more lines`, or nothing there. */
const scrolledTo = (page: Page): string => page.text().match(/↑ \d+ more lines?/)?.at(0) ?? "";

/** Takes the Overview ten lines down: its box's top border says `↑ 10 more lines`. */
const scrollOverview = (page: Page): void => {
  for (let i = 0; i < 10; i += 1) {
    page.app.press("j");
    page.text();
  }
};

test("the Overview counts one line in the singular, and marks nothing below its end", () => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() })));

  page.text();
  page.app.press("j");
  expect(page.text()).toMatch(/↑ 1 more line(?!s)/);

  page.app.press("G");
  expect(page.text()).toContain("↑ 98 more lines");
  expect(page.text()).not.toContain("↓");
  // The body's end is the pane's last row: nothing lies below it, and no line hides under a marker.
  const body = page.screen().filter((line) => line.includes("Line 60 of the body."));
  expect(body).toHaveLength(1);
});

test("the Overview's own box carries its scroll words, and a row of its own hides no line", () => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() })));

  page.text();
  for (let i = 0; i < 10; i += 1) page.app.press("j");
  const screen = page.screen();
  const tabs = screen.findIndex((line) => line.includes("1 Overview") && /[┏┌]/u.test(line));
  expect(tabs).toBeGreaterThan(0);
  expect(page.text()).not.toMatch(/lines \d+–\d+ of \d+/);

  // The title opens the box's top border and the words past it carry the count: the number that opens
  // the tab, then how many of its lines stand above it.
  expect(screen[tabs]).toContain("1 Overview");
  expect(screen[tabs]).toContain("↑ 10 more lines");
  expect(screen[tabs + 1]).toContain("Line 6 of the body.");

  // The ones below are in the box's bottom border; the History and Files stand beside it.
  const bottom = screen.findIndex((line, y) => y > tabs && line.includes("┗"));
  expect(screen[bottom]).toContain("↓ 88 more lines");
  expect(screen[tabs]).toContain("2 History");
  expect(screen[bottom + 1]).toContain("─");
});

test("the Overview keeps its scroll across a visit to the Diff tab", () => {
  const page = scrollable();
  scrollOverview(page);
  expect(scrolledTo(page)).toBe("↑ 10 more lines");

  page.app.press("3");
  expect(page.text()).toContain("same line");
  page.app.press("1");

  expect(scrolledTo(page)).toBe("↑ 10 more lines");
  expect(page.text()).not.toContain("Line 1 of the body.");
});

test("a refresh that lands on the History tab leaves the Overview where it was", () => {
  const page = scrollable();
  scrollOverview(page);
  expect(scrolledTo(page)).toBe("↑ 10 more lines");

  page.app.press("2");
  // The Item's own read lands while its History tab is the one on screen.
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() }), { files: FILES, commits: [commit(HEAD)] }));
  page.text();
  page.app.press("1");

  expect(scrolledTo(page)).toBe("↑ 10 more lines");
  expect(page.text()).not.toContain("Line 1 of the body.");
});

/** A code line longer than any pane the page draws: one row with `w` off, several with it on. */
const OVERLONG = `first ${"y".repeat(200)} tailmark`;

/** The rows a wrapped code line broke over: the run of `y`s only the code body carries. */
const codeRows = (lines: readonly string[]): string[] => lines.filter((line) => /y{20}/.test(line));

test("the wrap is the store's: the next Item page opens with the code as the last one left it", () => {
  const store = openStore(":memory:", fakeClock());
  const first = show({ columns: 120, rows: 24, store });
  first.store.track("acme/busy");
  first.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: `\`\`\`\n${OVERLONG}\n\`\`\`` })));
  first.app.press("w");
  expect(first.store.setting("tui.overview.wrap")).toBe("off");

  // The next Item opens on the wrap the last one left behind: its code is cut, not wrapped.
  const next = show({ columns: 120, rows: 24, store, number: 8 });
  next.store.putItem("acme/busy", 8, detail(fullPR("acme/busy", 8, { body: `\`\`\`\n${OVERLONG}\n\`\`\`` })));
  expect(codeRows(next.screen())).toHaveLength(1);
  expect(next.text()).not.toContain("tailmark");

  // `w` again says on, and the code wraps as it did before.
  next.app.press("w");
  expect(next.store.setting("tui.overview.wrap")).toBe("on");
  expect(codeRows(next.screen()).length).toBeGreaterThan(1);
});

test("with wrapping off, → steps the code sideways and leaves the prose where it was", () => {
  const page = show({ columns: 120, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: `Prose stays here.\n\n\`\`\`\n${OVERLONG}\n\`\`\`` })));

  // Wrapped, there is nothing off to the side: the code is every column it has.
  const wrapped = page.screen();
  page.app.press("right");
  expect(codeRows(page.screen())[0]).toBe(codeRows(wrapped)[0]);

  page.app.press("w");
  const before = page.screen();
  const proseRow = before.find((line) => line.includes("Prose stays here."))!;
  expect(codeRows(before)[0]).toContain("first");

  // The line is more than a pane long: enough `→` take it as far as it goes.
  for (let i = 0; i < 40; i += 1) page.app.press("right");
  const after = page.screen();
  expect(codeRows(after)[0]).toContain("tailmark");
  expect(codeRows(after)[0]).not.toContain("first");
  // The prose is the pane's, wherever the code stands.
  expect(after.find((line) => line.includes("Prose stays here."))).toBe(proseRow);

  // `←` takes the code back, and the prose still has not moved.
  page.app.press("left");
  expect(codeRows(page.screen())[0]).not.toContain("tailmark");
});
