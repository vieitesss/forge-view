import { afterEach, expect, test } from "bun:test";
import { createTestApp } from "tui";

import { fakeClock } from "../fake-clock.ts";
import { fullIssue, fullPR } from "../fixtures.ts";
import type { FullItem, Item, ItemDetail, Link, ListedPR } from "../github/index.ts";
import { openStore } from "../store/index.ts";
import type { Store } from "../store/index.ts";
import { NF } from "./icons.ts";
import { createLinksOverlay, type LinksOverlay } from "./links-tab.ts";
import type { Screen as TuiScreen } from "./screen.ts";
import { click, wheel } from "./mouse-testing.ts";
import { LIGHT, DARK, palette, usePalette } from "./palette.ts";

/** Each test draws in the light scheme, whatever one it switched to. */
afterEach(() => usePalette(LIGHT));

const detail = (item: FullItem, extra: Partial<ItemDetail> = {}): ItemDetail => ({
  item,
  headRefName: null,
  headRefOid: null,
  baseRefName: null,
  isCrossRepository: false,
  viewerDidAuthor: false,
  copilot: null,
  reviewDecision: null,
  merge: null,
  comments: [],
  reviewThreads: [],
  reviews: [],
  checks: [],
  files: [],
  commits: [],
  ...extra,
});

const link = (number: number, kind: Link["kind"]): Link => ({ repo: "acme/busy", number, kind });

/** An open PR as its repository's listing carries it: the fields a row's flag slots read. */
const listed = (repo: string, number: number, extra: Partial<ListedPR> = {}): ListedPR => ({
  ...fullPR(repo, number),
  checks: null,
  reviewDecision: null,
  copilot: null,
  inFlight: false,
  ...extra,
});

/** A PR with two Links of its own and one pointing at it: three Links in two groups. */
const linked = (): Screen => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { title: "Pin me" })));
  page.store.putItem("acme/busy", 20, detail(fullPR("acme/busy", 20, { title: "Other work" })));
  page.store.putItem("acme/busy", 30, detail(fullIssue("acme/busy", 30, { title: "Mentions it", links: [link(7, "mention")] })));
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { title: "Fix the thing", links: [link(12, "closing"), link(20, "mention")] })));
  return page;
};

/** Whether the row holding `ref` sits on the Links list's focus band. */
const focused = (page: Screen, ref: string): boolean => {
  const lines = page.screen();
  const y = lines.findIndex((line) => line.includes(ref));
  if (y < 0) return false;
  return page.app.cell(lines[y]!.indexOf(ref), y).bg === palette().focusBg;
};

interface Screen {
  app: ReturnType<typeof createTestApp>;
  overlay: LinksOverlay;
  /** The cache the box reads its titles, its marks and its flag slots from. */
  store: Store;
  /** Every Item the list named for the page to open over this one, in order. */
  pushed: Array<{ repo: string; number: number }>;
  /** Draws the list again, as a redraw does, and says what the screen shows. */
  screen: () => string[];
  text: () => string;
}

/**
 * The Links list on a test app, drawn where the page draws it: over the body pane, one column in
 * from the page's edge on each side, as tall as the pane the harness gives it. Its rows are the ones
 * the store hands the page, so a fixture fills the cache as the page's own does, and `L` opens it as
 * the page's key does.
 */
const show = (options: { columns?: number; rows?: number; repo?: string; number?: number } = {}): Screen => {
  const repo = options.repo ?? "acme/busy";
  const number = options.number ?? 7;
  const store = openStore(":memory:", fakeClock());
  const pushed: Array<{ repo: string; number: number }> = [];
  const item = (): Item | null => store.getItem(repo, number)?.value.item ?? null;
  const overlay = createLinksOverlay({
    store,
    open: () => {},
    item: (at, n) => {
      pushed.push({ repo: at, number: n });
      return {} as TuiScreen;
    },
  });
  const app = createTestApp({
    columns: options.columns ?? 120,
    rows: options.rows ?? 30,
    view: (frame) => {
      const self = item();
      if (self === null) return;
      // The overlay places the box one cell inside the pane it is given; the harness's box stands
      // inside the page's edge on both sides and fills its rows, so hand it that pane around it.
      const inside = { ...frame.rect, x: frame.rect.x + 1, columns: Math.max(0, frame.rect.columns - 2) };
      const pane = { x: inside.x - 1, y: inside.y - 1, columns: inside.columns + 2, rows: inside.rows + 2 };
      const boxed = overlay.box(frame, pane, self);
      if (boxed) overlay.draw(frame, boxed);
    },
    keys: (key, frame) => {
      const self = item();
      if (self === null) return false;
      // `L` opens the list, as the page's own key does; once it is over the page it answers every key.
      if (!overlay.isOpen()) return !key.ctrl && !key.alt && key.alone && key.text === "L" ? overlay.open(self) : false;
      return overlay.key(key, frame, self) !== false;
    },
  });
  const settle = (): string[] => {
    app.frame.redraw();
    app.settle();
    return app.screen();
  };
  return {
    app,
    overlay,
    store,
    pushed,
    screen: settle,
    text: () => settle().join("\n"),
  };
};

test("L opens the Links list, grouped by Link type, with the empty groups hidden", () => {
  const page = linked();
  expect(page.text()).not.toContain("Links of acme/busy#7");

  page.app.press("L");
  const text = page.text();

  expect(text).toContain("Links of acme/busy#7");
  expect(text).toContain("3 Links");
  expect(text).toContain("Closing Links");
  expect(text).toContain("Relates to");
  expect(text).not.toContain("Parent and sub-issues");
  expect(text).toContain("acme/busy#12");
  expect(text).toContain("acme/busy#30");
  expect(text).toContain("closed by this PR");
  expect(text).not.toContain("closes this issue");
});

test("a Closing Link reads from the viewed Item's side", () => {
  // The PR's own Closing Link points at the Issue it closes.
  const onPR = linked();
  onPR.app.press("L");
  expect(onPR.text()).toContain("closed by this PR");

  // The Issue sees the same Link from the other side: the PR closes it.
  const onIssue = show({ number: 12 });
  onIssue.store.track("acme/busy");
  onIssue.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { title: "Pin me" })));
  onIssue.store.putItem("acme/busy", 40, detail(fullPR("acme/busy", 40, { title: "Fixes it", links: [link(12, "closing")] })));

  onIssue.app.press("L");
  expect(onIssue.text()).toContain("closes this issue");
  expect(onIssue.text()).not.toContain("closed by this PR");
});

test("an incoming parent Link reads as the sub-issue it is from this Item's side", () => {
  const page = show({ number: 12 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { title: "The parent" })));
  // #50 names #12 as its parent: from #12's side, #50 is one of its sub-issues.
  page.store.putItem("acme/busy", 50, detail(fullIssue("acme/busy", 50, { title: "A child", links: [link(12, "parent")] })));

  page.app.press("L");
  const row = page.screen().find((line) => line.includes("acme/busy#50"));

  expect(row).toBeDefined();
  expect(row).toContain("sub-issue");
  expect(row).not.toContain("parent");
});

test("j and k move in the Links list, and enter names the Link's Item for the page", () => {
  const page = linked();
  page.app.press("L");

  expect(focused(page, "acme/busy#12")).toBe(true);
  page.app.press("j");
  expect(focused(page, "acme/busy#20")).toBe(true);
  expect(focused(page, "acme/busy#12")).toBe(false);
  page.app.press("k");
  expect(focused(page, "acme/busy#12")).toBe(true);

  page.app.press("enter");

  expect(page.pushed).toEqual([{ repo: "acme/busy", number: 12 }]);
  expect(page.text()).not.toContain("Links of acme/busy#7");
});

test("h, escape, L and q close the Links list and send the page nowhere", () => {
  for (const key of ["h", "escape", "L", "q"]) {
    const page = linked();
    page.app.press("L");
    expect(page.text()).toContain("Links of acme/busy#7");

    page.app.press(key);
    const text = page.text();

    expect(text).not.toContain("Links of acme/busy#7");
    expect(page.pushed).toEqual([]);
  }
});

// `?` is the app's key on every screen and over every box: the list leaves it alone, so the help the
// app draws over the page is what it reaches (item-view-links.test.ts and home.test.ts prove the frame).
test("`?` is not the list's key: it closes nothing", () => {
  const page = linked();
  page.app.press("L");

  page.app.press("?");

  expect(page.text()).toContain("Links of acme/busy#7");
});

test("the Links list scrolls to keep the focused Link in view", () => {
  const page = show({ rows: 14 });
  page.store.track("acme/busy");
  const links = Array.from({ length: 12 }, (_, i) => link(100 + i, "mention"));
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { links })));

  page.app.press("L");
  for (let i = 0; i < 10; i += 1) page.app.press("j");

  expect(focused(page, "acme/busy#110")).toBe(true);
  expect(page.text()).toContain("acme/busy#110");
});

test("the Links focus clamps when the cached Links shrink under an open list", () => {
  const page = show();
  page.store.track("acme/busy");
  const own = (...numbers: number[]): ItemDetail => detail(fullPR("acme/busy", 7, { links: numbers.map((number) => link(number, "mention")) }));
  page.store.putItem("acme/busy", 7, own(10, 11, 12));

  page.app.press("L");
  page.app.press("j");
  page.app.press("j");
  expect(focused(page, "acme/busy#12")).toBe(true);

  // The cache now holds only the first of the three Links, under the open list.
  page.store.putItem("acme/busy", 7, own(10));
  expect(focused(page, "acme/busy#10")).toBe(true);

  page.app.press("enter");
  expect(page.pushed).toEqual([{ repo: "acme/busy", number: 10 }]);
});

test("a Link to the Item itself is left out of the list and the count", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { links: [link(7, "mention"), link(10, "closing")] })));

  page.app.press("L");
  const text = page.text();

  expect(text).toContain("Links of acme/busy#7");
  expect(text).toContain("1 Link");
  expect(text).not.toContain("2 Links");

  page.app.press("enter");
  expect(page.pushed).toEqual([{ repo: "acme/busy", number: 10 }]);
});

test("each Link takes two rows: its title, then the ref and how it reads from here", () => {
  const page = linked();
  page.app.press("L");
  const lines = page.screen();
  const top = lines.findIndex((line) => line.includes("Links of acme/busy#7"));
  const titleRow = lines.findIndex((line, at) => at > top && line.includes("Pin me"));

  expect(titleRow).toBeGreaterThan(top);
  // The icon opens the title's row, and only that one: the ref and the relation sit under the title,
  // in the title's own column.
  expect(lines[titleRow]).toContain(NF.issueOpened);
  expect(lines[titleRow]).not.toContain("acme/busy#12");
  expect(lines[titleRow + 1]).toContain("acme/busy#12 · closed by this PR");
  expect(lines[titleRow + 1]).not.toContain(NF.issueOpened);
  expect(lines[titleRow]!.indexOf("Pin me")).toBe(lines[titleRow + 1]!.indexOf("acme/busy#12"));
  // A Link in the same group follows the row under the one before it: no blank row between them.
  const second = lines.findIndex((line, at) => at > titleRow && line.includes("Other work"));
  expect(second).toBe(titleRow + 3);
  expect(lines[second + 1]).toContain("acme/busy#20 · mentions");
  expect(lines[second + 2]).toContain("Mentions it");
});

test("a Links box is a floating box: an accent title on the left of the top border, a muted count on the right", () => {
  const page = linked();
  page.app.press("L");
  const lines = page.screen();
  const top = lines.findIndex((line) => line.includes("Links of acme/busy#7"));
  const row = lines[top] ?? "";
  const left = row.indexOf("┏");
  const right = row.lastIndexOf("┓");

  // Heavy corners and sides, as the box that holds the keys draws, never another border; the title
  // opens the border in the accent tone, and the count closes it in the muted one, as Search's and
  // the `?` box's do.
  expect(left).toBeGreaterThanOrEqual(0);
  expect(row).toContain("┏  Links of acme/busy#7 ");
  expect(row.slice(row.indexOf("3 Links") + "3 Links".length)).toBe(" ┓");
  expect(page.app.cell(row.indexOf("Links of"), top).fg).toBe(6);
  expect(page.app.cell(row.indexOf("Links of"), top).bold).toBe(true);
  expect(page.app.cell(row.indexOf("3 Links"), top).dim).toBe(true);
  const bottom = lines.find((line, y) => y > top && line.includes("┗")) ?? "";
  expect(bottom[left]).toBe("┗");
  expect(bottom[right]).toBe("┛");
});

test("a box too narrow for its title and its count keeps the count whole and cuts the title", () => {
  const page = linked();
  page.app.press("L");
  page.app.resize(30, 30);
  const lines = page.screen();
  const row = lines.find((line) => line.includes("3 Links")) ?? "";

  expect(row).toContain("Links of…");
  expect(row).not.toContain("acme/busy#7");
  expect(row.slice(row.indexOf("3 Links") + "3 Links".length)).toBe(" ┓");
});

test("a Links box draws the same in the light and the dark palette", () => {
  const shot = (): string[] => {
    const page = linked();
    page.app.press("L");
    return page.screen();
  };

  const light = shot();
  usePalette(DARK);
  const dark = shot();

  expect(dark).toEqual(light);
});

test("a short Links list draws a box only as wide as its content", () => {
  const page = linked();
  page.app.press("L");
  const lines = page.screen();
  const top = lines.findIndex((line) => line.includes("Links of acme/busy#7"));
  const left = lines[top]!.indexOf("┏");
  const right = lines[top]!.lastIndexOf("┓");

  // The widest row is `acme/busy#12 · closed by this PR` under the title's column: 12 + 12 + 3 + 17,
  // plus the box's own borders. The pane leaves 116, so the box stops well short of it.
  expect(right - left + 1).toBe(12 + 12 + 3 + 17 + 2);
  expect(lines.find((line) => line.includes("acme/busy#12"))).toContain("acme/busy#12 · closed by this PR");
});

test("a long Link title truncates with … inside the page's edge", () => {
  const page = show({ columns: 60 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { title: "A title far too long to fit in the box the page leaves" })));
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { links: [link(12, "closing")] })));
  page.app.press("L");

  const lines = page.screen();
  const row = lines.find((line) => line.includes("A title far too"))!;
  const top = lines.findIndex((line) => line.includes("Links of acme/busy#7"));
  const left = lines[top]!.indexOf("┏");
  const right = lines[top]!.lastIndexOf("┓");

  expect(row).toContain("…");
  expect(row).not.toContain("the page leaves");
  // The box fills what the pane leaves, and no more: it stops two columns inside the page.
  expect(right - left + 1).toBe(60 - 4 - 2);
  expect(right).toBeLessThan(row.length);
});

test("j and k move by Link, and the focused Link keeps both its rows in the box", () => {
  const page = show({ rows: 14 });
  page.store.track("acme/busy");
  const links = Array.from({ length: 12 }, (_, i) => link(100 + i, "mention"));
  for (const at of links) page.store.putItem("acme/busy", at.number, detail(fullIssue("acme/busy", at.number, { title: `Needs a look ${at.number}` })));
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { links })));

  page.app.press("L");
  for (let i = 0; i < 10; i += 1) page.app.press("j");

  // One press, one Link: the ref row and the title row above it both carry the focus band, and the
  // box's border sits under them, so the whole focused Link is inside it.
  expect(focused(page, "acme/busy#110")).toBe(true);
  expect(focused(page, "Needs a look 110")).toBe(true);
  const lines = page.screen();
  const refY = lines.findIndex((line) => line.includes("acme/busy#110"));
  expect(lines[refY - 1]).toContain("Needs a look 110");
  expect(lines[refY + 1]!.trim().startsWith("┗")).toBe(true);

  page.app.press("k");
  expect(focused(page, "acme/busy#109")).toBe(true);
  expect(focused(page, "Needs a look 109")).toBe(true);
});

test("a PR Link's title row carries the three flag slots, and an empty slot keeps its width", async () => {
  const page = show();
  page.store.track("acme/busy");
  await page.store.putRepo("acme/busy", {
    repo: "acme/busy",
    url: "https://github.com/acme/busy",
    openPRs: [listed("acme/busy", 30, { checks: "FAILURE", reviewDecision: "CHANGES_REQUESTED", copilot: { verdict: "blue", pending: false } })],
    openIssues: [fullIssue("acme/busy", 31, { title: "An issue it mentions" })],
    closedPRsLast30Days: [],
    closedLast30Days: [],
  });
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { title: "Fix it", links: [link(30, "mention"), link(31, "mention")] })));
  page.app.press("L");

  const lines = page.screen();
  const prRow = lines.find((line) => line.includes("PR 30"))!;
  const issueRow = lines.find((line) => line.includes("An issue it mentions"))!;

  expect(prRow).toContain(`${NF.changes} ${NF.dot} ${NF.copilot}`);
  // The slots sit in one column, so both titles start in the same one — and the refs under them too.
  expect(prRow.indexOf("PR 30")).toBe(issueRow.indexOf("An issue it mentions"));
  expect(lines.findIndex((line) => line.includes("acme/busy#31"))).toBe(lines.indexOf(issueRow) + 1);
});

test("a Closing Link another PR records reads from this PR's side, naming it", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { title: "Fix it" })));
  // #40 records the Closing Link that points at this PR.
  page.store.putItem("acme/busy", 40, detail(fullPR("acme/busy", 40, { title: "Fixes it", links: [link(7, "closing")] })));
  page.app.press("L");

  const text = page.text();

  expect(text).toContain("closes #7");
  expect(text).not.toContain("closes this issue");
});

test("the list's footer line says its keys while it holds the page, and nothing once it does not", () => {
  const page = linked();

  expect(page.overlay.footer()).toBeNull();

  page.app.press("L");
  expect(page.overlay.footer()).toBe("Links: j k move · enter l open · o y link · esc L close");

  page.app.press("escape");
  expect(page.overlay.footer()).toBeNull();
});

test("the wheel over the Links box moves one Link a report, stopping at the ends, and only there", () => {
  const page = linked();
  page.app.press("L");
  page.screen();

  wheel(page, "Pin me", "down");
  expect(focused(page, "acme/busy#20")).toBe(true);
  wheel(page, "Pin me", "down", 5);
  expect(focused(page, "acme/busy#30")).toBe(true);
  wheel(page, "Pin me", "up", 5);
  expect(focused(page, "acme/busy#12")).toBe(true);

  // Outside the box, nothing moves.
  wheel(page, { x: 110, y: 2 }, "down");
  expect(focused(page, "acme/busy#12")).toBe(true);
});

test("a click picks a Link by either of its rows, and a second one opens it", () => {
  const page = linked();
  page.app.press("L");
  page.screen();

  click(page, "Mentions it");
  expect(focused(page, "acme/busy#30")).toBe(true);
  click(page, "acme/busy#20");
  expect(focused(page, "acme/busy#20")).toBe(true);
  expect(page.pushed).toEqual([]);

  click(page, "Other work");
  expect(page.pushed).toEqual([{ repo: "acme/busy", number: 20 }]);
  expect(page.text()).not.toContain("Links of acme/busy#7");
});

test("a click on a heading or outside the box does nothing, and a second click needs nothing in between", () => {
  const page = linked();
  page.app.press("L");
  page.screen();
  const nothing: Array<() => void> = [
    () => click(page, "Relates to"),
    () => click(page, { x: 110, y: 2 }),
    () => wheel(page, { x: 110, y: 2 }, "down"),
    () => page.app.press("x"),
  ];

  for (const between of nothing) {
    click(page, "Other work");
    between();
    expect(focused(page, "acme/busy#20")).toBe(true);
    click(page, "Other work");
    expect(page.pushed).toEqual([]);
    // Another row in between, so the next round starts on a first click.
    click(page, "Pin me");
  }
});

test("a second click opens nothing once the Links have changed under it", () => {
  const page = linked();
  page.app.press("L");
  page.screen();
  click(page, "Pin me");

  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { title: "Fix the thing", links: [link(12, "closing")] })));
  page.screen();
  click(page, "Pin me");

  expect(page.pushed).toEqual([]);
});
