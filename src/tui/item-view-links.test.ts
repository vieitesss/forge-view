// The Item page's Links box: where it fits, what its keys do, and how it hands the keys back.

import { afterEach, expect, test } from "bun:test";
import { createTestApp } from "tui";

import { fakeClock } from "../fake-clock.ts";
import { fullIssue, fullPR } from "../fixtures.ts";
import type { Item, RepoItems } from "../github/index.ts";
import { openStore } from "../store/index.ts";
import type { Store } from "../store/index.ts";
import { screenStack } from "./app.ts";
import { commit, HEAD } from "./history-testing.ts";
import { homeScreen } from "./home.ts";
import { detail, FILES, link, panesOf, show } from "./item-view-testing.ts";
import { click, wheel } from "./mouse-testing.ts";
import { LIGHT, usePalette } from "./palette.ts";

/** Each test draws in the light scheme, whatever one it switched to. */
afterEach(() => usePalette(LIGHT));

/** A repository listing of Issues alone: what Home draws Pinned Issues from. */
const repoListing = (issues: Item[]): RepoItems => ({
  repo: "acme/busy",
  url: "https://github.com/acme/busy",
  openPRs: [],
  openIssues: issues,
  closedPRsLast30Days: [],
  closedLast30Days: [],
});

/** Home on an existing store, so a test can read its Preview beside what the Item page says. */
const homeOn = (store: Store): { press: (key: string) => void; screen: () => string[]; text: () => string } => {
  let redraw = (): void => {};
  const home = homeScreen({
    store,
    poller: {
      status: () => ({ repos: [], backedOffUntil: null }),
      refreshRepo: async (): Promise<void> => {},
      refreshMissing: () => {},
      backOff: () => {},
      watchDefaultBranch: () => () => {},
    },
    clock: fakeClock(),
    open: () => {},
    redraw: () => redraw(),
    // The Item page the app builds once, from what only it holds: Home just pushes it.
    item: () => ({ breadcrumb: () => [], draw: () => null, key: () => false, hints: () => "", encode: () => ({ stack: { s: "item" }, panes: [] }), helpTitle: () => "", help: () => [] }),
    localBranch: () => ({ breadcrumb: () => [], draw: () => null, key: () => false, hints: () => "", encode: () => ({ stack: { s: "local" }, panes: [] }), helpTitle: () => "", help: () => [] }),
  });
  const stack = screenStack(home, { quit: () => {}, clock: fakeClock() });
  const app = createTestApp({ columns: 140, rows: 24, view: stack.view, keys: stack.key });
  redraw = () => app.frame.redraw();
  const settle = (): string[] => {
    app.frame.redraw();
    app.settle();
    return app.screen();
  };
  return { press: (key) => app.press(key), screen: () => settle(), text: () => settle().join("\n") };
};

test("Home's Preview and the Item page count a Link recorded on both sides once", async () => {
  const store = openStore(":memory:", fakeClock());
  const page = show({ number: 12, store });
  store.track("acme/busy");
  // Issue #12 mentions PR #40, and PR #40 closes #12: one Link, recorded on both sides.
  const mentions = [link(40, "mention")];
  await store.putRepo("acme/busy", repoListing([fullIssue("acme/busy", 12, { title: "Pin me", links: mentions })]));
  store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { title: "Pin me", links: mentions })));
  store.putItem("acme/busy", 40, detail(fullPR("acme/busy", 40, { title: "Fixes it", links: [link(12, "closing")] })));
  store.pin("acme/busy", 12);

  // Home's Preview shows the Pinned Issue, and the Item page shows the same Item.
  const home = homeOn(store);
  expect(home.text()).toContain("acme/busy#12");
  expect(home.text()).toContain("1 Link");
  expect(home.text()).not.toContain("2 Links");

  expect(page.text()).toContain("acme/busy#12");
  expect(page.text()).toContain("1 Link");
  expect(page.text()).not.toContain("2 Links");
});

test("`?` over the Links list opens the help box, and the list is still there when it closes", () => {
  const page = show({ rows: 60 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { title: "Pin me" })));
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { links: [link(12, "closing")] })));

  page.app.press("L");
  expect(page.text()).toContain("Links of acme/busy#7");

  page.app.press("?");
  const box = page.text();
  expect(box).toContain("Keys on the Overview");
  expect(box).toContain("Help: ? or esc close");
  expect(box).toContain("Links list");
  expect(box).toContain("enter l");

  // The box closes on `?` as on every other screen, and the list it stood over was never closed.
  page.app.press("?");
  const back = page.text();
  expect(back).not.toContain("Keys on the Overview");
  expect(back).toContain("Links of acme/busy#7");
  expect(back).toContain("Links: j k move");
});

test("o and y on the Item page's Links list open and copy the Item a Link names", () => {
  const page = show({ rows: 40 });
  page.store.track("acme/busy");
  // The Item the Link names is in no page's cache: its URL comes from the ref alone.
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { links: [link(12, "mention")] })));

  page.app.press("L");
  page.app.press("o");
  expect(page.opened).toEqual(["https://github.com/acme/busy/issues/12"]);

  page.app.press("y");
  expect(page.text()).toContain("https://github.com/acme/busy/issues/12");
  // Neither key left the page: the list is still what the keys reach.
  expect(page.text()).toContain("Links of acme/busy#7");
});

test("a Links list at 120 columns keeps its rows and keys across a resize", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { links: [link(12, "mention"), link(20, "closing")] })));

  page.app.press("L");
  expect(page.text()).toContain("Links of acme/busy#7");
  expect(page.text()).toContain("acme/busy#12");
  expect(page.text()).toContain("acme/busy#20");

  page.app.press("j");
  page.app.resize(160, 30);
  expect(page.text()).toContain("acme/busy#20");
  page.app.resize(120, 30);
  expect(page.text()).toContain("acme/busy#12");
  page.app.press("y");
  expect(page.text()).toContain("https://github.com/acme/busy/issues/12");
  expect(page.text()).toContain("Links of acme/busy#7");
  page.app.press("escape");
  expect(page.text()).not.toContain("Links of acme/busy#7");
});

test("the Links box clears its rows across the page, so the Diff's tree box never splices with it", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { links: [link(12, "mention")] }), { files: FILES, commits: [commit(HEAD)] }));

  page.app.press("3");
  page.app.press("L");
  const lines = page.screen();
  const top = lines.findIndex((line) => line.includes("Links of acme/busy#7"));
  expect(top).toBeGreaterThan(0);
  const left = lines[top]!.indexOf("┏");
  const right = lines[top]!.lastIndexOf("┓");
  expect(left).toBeGreaterThan(0);

  // The row beside the box keeps the page's Diff past the gap: the tree's border on the left, and
  // the patch's own text past the one blank column on the right.
  const beside = lines[top + 1]!;
  expect(beside.slice(0, left - 1)).toContain("│");
  expect(beside[left - 1]).toBe(" ");
  expect(beside[right + 1]).toBe(" ");
  expect(beside.slice(right + 2)).toContain("@@");

  // The rows directly below the box are blank across its width plus one column a side. Above it
  // the box starts at the pane's own top, so the gap is clamped and the page's rule stays whole.
  const bottom = lines.findIndex((line, y) => y > top && line.includes("┗"));
  expect(lines[bottom + 1]!.slice(left - 1, right + 2).trim()).toBe("");

  // The page above the box stays drawn: its header, then the two panes' titles, the border row the
  // box's top border stands under.
  expect(lines[top - 3]).toContain("review needed");
  expect(lines[top - 2]?.trim()).toBe("");
  expect(lines[top - 1]).toContain("1 Overview · 3 Diff");
  expect(lines[top - 1]![1]).toBe("┌");
});

test("at 40x11 the Links box has no room for a whole Link, and at 40x12 it draws one", () => {
  const narrowed = (rows: number): string => {
    const page = show({ columns: 40, rows });
    page.store.track("acme/busy");
    page.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { title: "Pin me" })));
    page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { links: [link(12, "closing")] })));

    page.app.press("L");
    return page.text();
  };

  // Two inner rows hold one Link whole, and the box keeps a border row around them: under ten rows
  // the page leaves it no room, so it draws no list at all.
  const tight = narrowed(11);
  expect(tight).not.toContain("Links of acme/busy#7");
  expect(tight).not.toContain("acme/busy#12");

  const roomy = narrowed(12);
  expect(roomy).toContain("Links of acme/busy#7");
  expect(roomy).toContain("Pin me");
  expect(roomy).toContain("acme/busy#12");
});

test("at 12 rows the Links box never shows a Link's ref row without its title row", () => {
  const page = show({ columns: 80, rows: 12 });
  page.store.track("acme/busy");
  const links = [link(100, "closing"), link(101, "closing")];
  for (const at of links) page.store.putItem("acme/busy", at.number, detail(fullIssue("acme/busy", at.number, { title: `Title${at.number}` })));
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { links })));

  page.app.press("L");
  // Whatever the box does with so few rows, a Link drawn by half — its ref row, not its title row —
  // is a Link the reader cannot place.
  for (const key of ["", "j", "j", "k"]) {
    if (key) page.app.press(key);
    const text = page.text();
    for (const at of links) {
      if (!text.includes(`acme/busy#${at.number} ·`)) continue;
      expect(text).toContain(`Title${at.number}`);
    }
  }
});

test("at 160x11 the wide page has no room for the Links box, so `L` opens no list and `o` opens no Link", () => {
  const page = show({ columns: 160, rows: 11 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { links: [link(12, "closing")] })));

  // The split page's panes and the tabs folded under them leave the box no room for one whole Link.
  page.app.press("L");
  const lines = page.screen();
  expect(lines.join("\n")).not.toContain("Links of acme/busy#7");
  // No list holds the keys, and none says it does: the footer is the page's own.
  expect(lines.at(-1)).not.toContain("Links:");

  // `o` is the page's own key, not a list's over a Link no one can see.
  page.app.press("o");
  expect(page.opened).toEqual(["https://github.com/acme/busy/pull/7"]);
});

test("a Links list that loses its room to a resize hands the keys and the footer back to the page", () => {
  const page = show({ columns: 160, rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { links: [link(12, "closing")] })));

  page.app.press("L");
  expect(page.screen().join("\n")).toContain("Links of acme/busy#7");

  page.app.resize(160, 11);
  const lines = page.screen();
  expect(lines.join("\n")).not.toContain("Links of acme/busy#7");
  expect(lines.at(-1)).not.toContain("Links:");

  page.app.press("o");
  expect(page.opened).toEqual(["https://github.com/acme/busy/pull/7"]);
});

// The whole screen, so a layout change shows in the diff as the screen it draws (as in home.test.ts).
test("the Links box over the page draws the whole screen", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { title: "Fix the thing", links: [link(12, "closing"), link(20, "mention")] })));
  page.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { title: "Pin me" })));

  page.app.press("L");

  expect(page.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                            reloading…
      open  acme/busy#7                                                                             owner · updated 6m ago
     Fix the thing
      review needed · 2 Links

     ┌ 2 History ──────────────────────┐ ┌ 1 Overview · 3 Diff ───────────────────────────────────────────────────────────┐
     │ ┏  Links of acme/busy#7  ━━━━━━━━━━━ 2 Links ┓                                                                     │
     │ ┃Closing Links                               ┃                                                                     │
     │ ┃           Pin me                          ┃                                                                     │
     │ ┃            acme/busy#12 · closed by this PR┃                                                                     │
     │ ┃Relates to                                  ┃                                                                     │
     │ ┃  ·                                         ┃                                                                     │
     │ ┃            acme/busy#20 · mentions         ┃                                                                     │
     │ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛                                                                     │
     │                                                                                                                    │
     └─────────────────────────────────┘ │                                                                                │
     ┌ 4 Files ────────────────────────┐ │                                                                                │
     │                            +0 −0│ │                                                                                │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     └─────────────────────────────────┘ └────────────────────────────────────────────────────────────────────────────────┘
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    Links: j k move · enter l open · o y link · esc L close"
  `);
});

test("the Links list dims the panes only where its box has room: no room, no box, the keys stay marked", () => {
  // Eleven rows leave the split page one row under its panes' top border: no room for one whole Link.
  const page = show({ columns: 160, rows: 11 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { links: [link(12, "closing")] })));

  const { titles, divider } = panesOf(page);
  expect(page.screen()[titles]![divider + 1]).toBe("┏");

  page.app.press("L");

  const lines = page.screen();
  expect(lines.join("\n")).not.toContain("Links of");
  // Nothing is drawn, so nothing is called over: the Overview keeps the border that marks the keys.
  expect(lines[titles]![divider + 1]).toBe("┏");
  expect(page.app.cell(divider + 1, titles).dim).toBe(false);
});

test("the Links box over the split page stands inside the panes' border and takes the heavy border", () => {
  const page = show({ columns: 160 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { links: [link(12, "closing")] })));
  page.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { title: "Pin me" })));

  const { titles, divider } = panesOf(page);
  expect(divider).toBeGreaterThan(0);
  expect(page.screen()[titles]![divider + 1]).toBe("┏");

  page.app.press("L");

  const lines = page.screen();
  // The row the panes' top border is on stays whole: the Links box stands under it, and the panes
  // under it give up their heavy border to the box.
  const top = lines[titles]!;
  expect(top[1]).toBe("┌");
  expect(top[divider + 1]).toBe("┌");
  expect(top).toContain("Overview");
  expect(top).toContain("2 History");
  expect(top).not.toContain("┏");
  expect(page.app.cell(1, titles).dim).toBe(true);
  expect(page.app.cell(divider + 1, titles).dim).toBe(true);

  // The box is what the keys went to: heavy and square, on the first row the panes leave inside
  // their border, as the Overview's border was.
  const box = lines[titles + 1]!;
  const left = box.indexOf("┏");
  expect(left).toBeGreaterThan(0);
  expect(box).toContain("┏  Links of acme/busy#7");
  expect(box).toContain("1 Link ┓");
  const bottom = lines.findIndex((line, y) => y > titles + 1 && line.includes("┗"));
  expect(lines[bottom]![left]).toBe("┗");
  expect(lines[bottom + 1]![divider]).toBe(" ");
});

test("the Links box on the Item page takes the wheel and clicks", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { links: [link(12, "closing"), link(20, "mention")] })));
  page.app.press("L");
  page.screen();

  wheel(page, "acme/busy#12", "down");
  page.app.press("o");
  expect(page.opened).toEqual(["https://github.com/acme/busy/issues/20"]);
  click(page, "acme/busy#12");
  click(page, "acme/busy#12");

  expect(page.screen()[0]).toContain("#12");
});
