import { afterEach, expect, spyOn, test } from "bun:test";
import * as tui from "tui";
import { createTestApp, defaultTheme } from "tui";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import type { BranchUpdateResult, ChangedFile, CheckRun, Comment, Commit, FullItem, Item, ItemDetail, Link, ListedPR, RepoItems, Review } from "../github/index.ts";
import { openStore } from "../store/index.ts";
import type { Store } from "../store/index.ts";
import { screenStack } from "./app.ts";
import * as proseBody from "./body.ts";
import { homeScreen } from "./home.ts";
import { NF } from "./icons.ts";
import { DARK, LIGHT, usePalette, type Palette } from "./palette.ts";
import { itemScreen } from "./item-view.ts";
import type { Screen } from "./screen.ts";

/** Each test draws in the light scheme, whatever one it switched to. */
afterEach(() => usePalette(LIGHT));

/** Six minutes before the fake clock's now, so the header says how old the Item is. */
const ago = (ms: number): string => new Date(EPOCH - ms).toISOString();
const MINUTE = 60_000;

/** Lets the promises a write or a reload leaves behind run to their end. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

const pr = (repo: string, number: number, extra: Partial<FullItem> = {}): FullItem => ({
  repo,
  number,
  kind: "pr",
  title: `PR ${number}`,
  state: "OPEN",
  author: "owner",
  url: `https://github.com/${repo}/pull/${number}`,
  updatedAt: ago(6 * MINUTE),
  body: `Body of ${number}`,
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  links: [],
  bodyHTML: "",
  ...extra,
});

const issue = (repo: string, number: number, extra: Partial<FullItem> = {}): FullItem => ({
  ...pr(repo, number),
  ...extra,
  repo,
  number,
  kind: "issue",
  url: `https://github.com/${repo}/issues/${number}`,
});

const detail = (item: FullItem, extra: Partial<ItemDetail> = {}): ItemDetail => ({
  item,
  headRefName: null,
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

const check = (name: string, conclusion: string | null): CheckRun => ({
  name,
  status: conclusion === null ? "IN_PROGRESS" : "COMPLETED",
  conclusion,
  url: null,
});

const link = (number: number, kind: Link["kind"]): Link => ({ repo: "acme/busy", number, kind });

/** The PR's head commit: the last one the detail carries, as GitHub lists them oldest first. */
const HEAD = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

const commit = (oid: string): Commit => ({
  oid,
  abbreviatedOid: oid.slice(0, 7),
  headline: "Fix the thing",
  author: "owner",
  committedDate: ago(6 * MINUTE),
  url: `https://github.com/acme/busy/commit/${oid}`,
});

const changed = (path: string, patch: string | null): ChangedFile => ({ path, additions: 1, deletions: 1, patch });

/** A patch of `count` context lines: enough of them that the Diff has somewhere to scroll. */
const context = (count: number): string =>
  `@@ -1,${count} +1,${count} @@\n${Array.from({ length: count }, (_, i) => ` line ${i + 1}`).join("\n")}`;

/** A code line long enough to go on past the Diff pane's edge, so `w` shows it wrapping. */
const LONG = Array.from({ length: 20 }, (_, i) => `word${i}`).join(" ");

/** A PR with three files: a small patch, a long one, and one GitHub sent no patch for. */
const FILES: ChangedFile[] = [
  changed("src/app auth.ts", `@@ -1,3 +1,4 @@\n same line\n-old line\n+new line\n+extra line\n+${LONG}`),
  changed("src/other.ts", context(30)),
  changed("pnpm-lock.yaml", null),
];

/** The detail of a PR with `FILES` at `HEAD`: what the Diff tab draws. */
const withFiles = (extra: Partial<ItemDetail> = {}): ItemDetail =>
  detail(pr("acme/busy", 7), { files: FILES, commits: [commit(HEAD)], ...extra });

/** A PR behind its base: the one state `U` writes from. */
const behind = (repo: string, number: number): ItemDetail =>
  detail(pr(repo, number), { merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: true } });

/** An open PR as its repository's listing carries it: the fields a row's flag slots read. */
const listed = (repo: string, number: number, extra: Partial<ListedPR> = {}): ListedPR => ({
  ...pr(repo, number),
  checks: null,
  reviewDecision: null,
  copilot: null,
  inFlight: false,
  ...extra,
});

interface Page {
  app: ReturnType<typeof createTestApp>;
  store: Store;
  /** Every Item and repository the poller was asked for, in order. */
  refreshed: string[];
  /** Every URL `o` opened, in order. */
  opened: string[];
  /** Every Item `U` wrote, in order. */
  updates: string[];
  /** Every time the app asked the terminal for the mouse, or gave it back: only on a change. */
  mouse: boolean[];
  /** Stops the stack, as quitting does. */
  stop: () => void;
  screen: () => string[];
  text: () => string;
}

/**
 * The Item page on a test app, pushed over a stand-in for Home so the breadcrumb is the stack's:
 * an in-memory store on a fake clock, and a poller and a branch write that never reach GitHub.
 */
const show = (
  options: {
    columns?: number;
    rows?: number;
    repo?: string;
    number?: number;
    /** The store to page through: a test that reads two screens of the same cache passes one in. */
    store?: Store;
    /** A branch write the test holds open, to see what a second `U` does while it runs. */
    updateBranch?: (repo: string, number: number) => Promise<BranchUpdateResult>;
  } = {},
): Page => {
  const repo = options.repo ?? "acme/busy";
  const number = options.number ?? 7;
  const clock = fakeClock();
  const store = options.store ?? openStore(":memory:", clock);
  const refreshed: string[] = [];
  const opened: string[] = [];
  const updates: string[] = [];
  let redraw = (): void => {};
  const page = itemScreen({
    store,
    poller: {
      status: () => ({ repos: [], backedOffUntil: null }),
      refreshItem: async (at: string, kind: string, n: number): Promise<boolean> => {
        refreshed.push(`${at}#${n} (${kind})`);
        return false;
      },
      refreshRepo: async (at: string): Promise<void> => {
        refreshed.push(at);
      },
    },
    clock,
    open: (url) => opened.push(url),
    redraw: () => redraw(),
    updateBranch:
      options.updateBranch ??
      (async (at, n) => {
        updates.push(`${at}#${n}`);
        return { status: "updated" };
      }),
  }, repo, number);
  // Home under the page: `enter` puts the Item on the stack, and the breadcrumb shows both.
  const home: Screen = {
    breadcrumb: () => ["Home", repo],
    draw: () => null,
    key: () => ({ kind: "push", screen: page }),
    hints: () => "",
    helpTitle: () => "",
    help: () => [],
  };
  const mouse: boolean[] = [];
  const stack = screenStack(home, { quit: () => {}, clock, mouse: (on) => mouse.push(on) });
  const app = createTestApp({ columns: options.columns ?? 120, rows: options.rows ?? 30, view: stack.view, keys: stack.key });
  redraw = () => app.frame.redraw();
  app.press("enter");
  const settle = (): string[] => {
    app.frame.redraw();
    app.settle();
    return app.screen();
  };
  return { app, store, refreshed, opened, updates, mouse, stop: () => stack.stop(), screen: () => settle(), text: () => settle().join("\n") };
};

test("a PR's page draws the header, its tabs and its body", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    7,
    detail(pr("acme/busy", 7, { title: "Fix the thing", body: "# Why\n\nBecause it is broken.", links: [link(12, "closing"), link(20, "mention")] }), {
      reviewDecision: "CHANGES_REQUESTED",
      copilot: { verdict: "blue", pending: false },
      checks: [check("unit", "FAILURE"), check("lint", "SUCCESS"), check("e2e", "SUCCESS"), check("docs", "SUCCESS")],
      merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: true },
    }),
  );

  const text = page.text();

  expect(text).toContain("Home › acme/busy › #7");
  expect(text).toContain(`${NF.pullRequest} open`);
  expect(text).toContain("acme/busy#7");
  expect(text).toContain("owner · updated 6m ago");
  expect(text).toContain("Fix the thing");
  expect(text).toContain("changes requested");
  expect(text).toContain("1/4 checks failing");
  expect(text).toContain("Needs a closer look");
  // A space sits between each flag's glyph and its word, as the Preview draws them.
  expect(text).toContain(`${NF.changes} changes requested`);
  expect(text).toContain(`${NF.dot} 1/4 checks failing`);
  expect(text).toContain(`${NF.copilot} Needs a closer look`);
  expect(text).toContain("behind base");
  expect(text).toContain("2 Links");
  expect(text).toContain("1 Overview");
  expect(text).toContain("2 History");
  expect(text).toContain("3 Diff");
  expect(text).toContain("Because it is broken.");
});

test("at 200 columns the same page draws inside the frame", () => {
  const page = show({ columns: 200, rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { body: "# Why\n\nBecause it is broken." })));

  const lines = page.screen();

  for (const line of lines) expect([...line].length).toBeLessThanOrEqual(200);
  expect(lines[0]).toContain("Home › acme/busy › #7");
  expect(page.text()).toContain("Because it is broken.");
});

test("an Issue's page carries no PR health and no Diff tab", () => {
  const page = show({ number: 12 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 12, detail(issue("acme/busy", 12, { title: "Pin me" })));

  const text = page.text();

  expect(text).toContain("Home › acme/busy › #12");
  expect(text).toContain(`${NF.issueOpened} open`);
  expect(text).toContain("Pin me");
  expect(text).not.toContain("3 Diff");
  expect(text).not.toContain("checks failing");

  page.app.press("3");
  expect(page.text()).not.toContain("tab focus");
});

test("1, 2 and 3 switch tabs, and so do go, gh and gd", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  expect(page.text()).toContain("Body of 7");

  page.app.press("2");
  expect(page.text()).toContain("enter fold");
  page.app.press("1");
  expect(page.text()).toContain("Body of 7");
  page.app.press("3");
  expect(page.text()).toContain("same line");
  page.app.press("1");

  page.app.press("g");
  page.app.press("h");
  expect(page.text()).toContain("enter fold");
  page.app.press("g");
  page.app.press("d");
  expect(page.text()).toContain("same line");
  page.app.press("g");
  page.app.press("o");
  expect(page.text()).toContain("Body of 7");
});

test("tab cycles the tabs, and hands the keys to the Diff on its own tab", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("tab");
  expect(page.text()).toContain("enter fold");
  page.app.press("tab");
  expect(page.text()).toContain("same line");
  // The Diff answers `tab` itself: the Item's cycle stops there, and comes back on its number.
  page.app.press("tab");
  expect(page.text()).toContain("same line");
  page.app.press("1");
  expect(page.text()).toContain("Body of 7");

  const issuePage = show({ number: 12 });
  issuePage.store.track("acme/busy");
  issuePage.store.putItem("acme/busy", 12, detail(issue("acme/busy", 12)));
  issuePage.app.press("tab");
  expect(issuePage.text()).toContain("enter fold");
  issuePage.app.press("tab");
  expect(issuePage.text()).toContain("Body of 12");
});

test("j and k scroll the Overview, d and u half a page, gg and G the ends", () => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  const body = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the body.`).join("\n\n");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { body })));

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

/** A body long enough to scroll: one paragraph per line at the test app's width. */
const longBody = (): string => Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the body.`).join("\n\n");

/** Where the Overview says its body starts: `↑ 10 more lines`, or nothing there. */
const scrolledTo = (page: Page): string => page.text().match(/↑ \d+ more lines?/)?.at(0) ?? "";

/** A PR at `longBody`, with a Diff to visit: the page a tab switch is made from. */
const scrollable = (): Page => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { body: longBody() }), { files: FILES, commits: [commit(HEAD)] }));
  page.text();
  return page;
};

/** Takes the Overview ten lines down: the rule under its tabs says `↑ 10 more lines`. */
const scrollOverview = (page: Page): void => {
  for (let i = 0; i < 10; i += 1) {
    page.app.press("j");
    page.text();
  }
};

test("the Overview marks how far it has scrolled the way the Preview does", () => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { body: longBody() })));

  // At the top nothing is above, and the rest of the body lies below what the pane shows.
  expect(page.text()).not.toContain("↑");
  expect(page.text()).toMatch(/↓ \d+ more lines/);

  // Ten of the body's 119 rows scrolled off the top.
  for (let i = 0; i < 10; i += 1) page.app.press("j");
  expect(page.text()).toContain("↑ 10 more lines");
  expect(page.text()).toContain("↓ 89 more lines");
  // The pane's twenty rows carry the body's sixth to fifteenth lines, and the marker's own row
  // under them hides no line of the body.
  expect(page.text()).toContain("Line 6 of the body.");
  expect(page.text()).toContain("Line 15 of the body.");
  expect(page.text()).not.toContain("Line 5 of the body.");
  expect(page.text()).not.toContain("Line 16 of the body.");
});

test("the Overview counts one line in the singular, and marks nothing below its end", () => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { body: longBody() })));

  page.text();
  page.app.press("j");
  expect(page.text()).toMatch(/↑ 1 more line(?!s)/);

  page.app.press("G");
  expect(page.text()).toContain("↑ 99 more lines");
  expect(page.text()).not.toContain("↓");
  // The body's end is the pane's last row: nothing lies below it, and no line hides under a marker.
  const body = page.screen().filter((line) => line.includes("Line 60 of the body."));
  expect(body).toHaveLength(1);
});

test("the Overview's tabs carry no scroll words: the marker sits on the rule under them", () => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { body: longBody() })));

  page.text();
  for (let i = 0; i < 10; i += 1) page.app.press("j");
  const screen = page.screen();
  const tabs = screen.findIndex((line) => line.includes("1 Overview"));
  expect(screen[tabs]).not.toMatch(/lines \d+–\d+ of \d+/);
  expect(page.text()).not.toMatch(/lines \d+–\d+ of \d+/);

  // The rule the tabs put under them keeps its ends and carries the words, centred.
  const rule = screen[tabs + 1] ?? "";
  const [left = "", right = ""] = rule.split("↑ 10 more lines");
  expect(left).toContain("─");
  expect(right).toContain("─");
  expect(Math.abs(left.length - right.length)).toBeLessThanOrEqual(1);
});

test("the Overview keeps its scroll across a visit to the History tab", () => {
  const page = scrollable();
  scrollOverview(page);
  expect(scrolledTo(page)).toBe("↑ 10 more lines");

  page.app.press("2");
  expect(page.text()).toContain("enter fold");
  page.app.press("1");

  expect(scrolledTo(page)).toBe("↑ 10 more lines");
  expect(page.text()).not.toContain("Line 1 of the body.");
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

test("the Diff keeps its scroll across a visit to the Overview", () => {
  const page = scrollable();
  page.app.press("3");
  page.app.press("tab");
  page.app.press("G");
  const before = page.text();
  expect(before).toContain("line 30");
  expect(before).not.toContain("same line");

  page.app.press("1");
  expect(page.text()).toContain("Line 1 of the body.");
  page.app.press("3");

  expect(page.text()).toEqual(before);
});

test("a refresh that lands on the History tab leaves the Overview where it was", () => {
  const page = scrollable();
  scrollOverview(page);
  expect(scrolledTo(page)).toBe("↑ 10 more lines");

  page.app.press("2");
  // The Item's own read lands while its History tab is the one on screen.
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { body: longBody() }), { files: FILES, commits: [commit(HEAD)] }));
  page.text();
  page.app.press("1");

  expect(scrolledTo(page)).toBe("↑ 10 more lines");
  expect(page.text()).not.toContain("Line 1 of the body.");
});

/** A PR with two Links of its own and one pointing at it: three Links in two groups. */
const linked = (): Page => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 12, detail(issue("acme/busy", 12, { title: "Pin me" })));
  page.store.putItem("acme/busy", 20, detail(pr("acme/busy", 20, { title: "Other work" })));
  page.store.putItem("acme/busy", 30, detail(issue("acme/busy", 30, { title: "Mentions it", links: [link(7, "mention")] })));
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { title: "Fix the thing", links: [link(12, "closing"), link(20, "mention")] })));
  return page;
};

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
    },
    clock: fakeClock(),
    open: () => {},
    redraw: () => redraw(),
    // The Item page the app builds once, from what only it holds: Home just pushes it.
    item: () => ({ breadcrumb: () => [], draw: () => null, key: () => false, hints: () => "", helpTitle: () => "", help: () => [] }),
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

/** Whether the row holding `ref` sits on the Links list's focus band. */
const focused = (page: Page, ref: string): boolean => {
  const lines = page.screen();
  const y = lines.findIndex((line) => line.includes(ref));
  if (y < 0) return false;
  return page.app.cell(lines[y]!.indexOf(ref), y).bg === LIGHT.focusBg;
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
  expect(text).toContain("Links: j k move");
});

test("a Closing Link reads from the viewed Item's side", () => {
  // The PR's own Closing Link points at the Issue it closes.
  const onPR = linked();
  onPR.app.press("L");
  expect(onPR.text()).toContain("closed by this PR");

  // The Issue sees the same Link from the other side: the PR closes it.
  const onIssue = show({ number: 12 });
  onIssue.store.track("acme/busy");
  onIssue.store.putItem("acme/busy", 12, detail(issue("acme/busy", 12, { title: "Pin me" })));
  onIssue.store.putItem("acme/busy", 40, detail(pr("acme/busy", 40, { title: "Fixes it", links: [link(12, "closing")] })));

  onIssue.app.press("L");
  expect(onIssue.text()).toContain("closes this issue");
  expect(onIssue.text()).not.toContain("closed by this PR");
});

test("an incoming parent Link reads as the sub-issue it is from this Item's side", () => {
  const page = show({ number: 12 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 12, detail(issue("acme/busy", 12, { title: "The parent" })));
  // #50 names #12 as its parent: from #12's side, #50 is one of its sub-issues.
  page.store.putItem("acme/busy", 50, detail(issue("acme/busy", 50, { title: "A child", links: [link(12, "parent")] })));

  page.app.press("L");
  const row = page.screen().find((line) => line.includes("acme/busy#50"));

  expect(row).toBeDefined();
  expect(row).toContain("sub-issue");
  expect(row).not.toContain("parent");
});

test("Home's Preview and the Item page count a Link recorded on both sides once", async () => {
  const store = openStore(":memory:", fakeClock());
  const page = show({ number: 12, store });
  store.track("acme/busy");
  // Issue #12 mentions PR #40, and PR #40 closes #12: one Link, recorded on both sides.
  const mentions = [link(40, "mention")];
  await store.putRepo("acme/busy", repoListing([issue("acme/busy", 12, { title: "Pin me", links: mentions })]));
  store.putItem("acme/busy", 12, detail(issue("acme/busy", 12, { title: "Pin me", links: mentions })));
  store.putItem("acme/busy", 40, detail(pr("acme/busy", 40, { title: "Fixes it", links: [link(12, "closing")] })));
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

test("j and k move in the Links list, and enter pushes the Link's Item onto the stack", () => {
  const page = linked();
  page.app.press("L");

  expect(focused(page, "acme/busy#12")).toBe(true);
  page.app.press("j");
  expect(focused(page, "acme/busy#20")).toBe(true);
  expect(focused(page, "acme/busy#12")).toBe(false);
  page.app.press("k");
  expect(focused(page, "acme/busy#12")).toBe(true);

  page.app.press("enter");
  const text = page.text();

  expect(text).toContain("Home › acme/busy › #7 › #12");
  expect(text).toContain("Pin me");
  expect(text).not.toContain("Links of acme/busy#7");
});

test("h, escape, L, q and ? close the Links list without leaving the page", () => {
  for (const key of ["h", "escape", "L", "q", "?"]) {
    const page = linked();
    page.app.press("L");
    expect(page.text()).toContain("Links of acme/busy#7");

    page.app.press(key);
    const text = page.text();

    expect(text).not.toContain("Links of acme/busy#7");
    expect(text).toContain("Home › acme/busy › #7");
  }
});

test("the Links list sits over the body pane, below the header and the tabs", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    7,
    detail(pr("acme/busy", 7, { links: [link(12, "mention")] }), { checks: [check("unit", "FAILURE")] }),
  );

  page.app.press("L");
  const lines = page.screen();
  const tabsY = lines.findIndex((line) => line.includes("1 Overview"));
  const boxY = lines.findIndex((line) => line.includes("Links of acme/busy#7"));

  expect(tabsY).toBeGreaterThanOrEqual(0);
  expect(boxY).toBeGreaterThan(tabsY);
  // The header's flags and the whole tab strip stay readable under the box.
  const text = lines.join("\n");
  expect(text).toContain("1/1 checks failing");
  expect(text).toContain("2 History");
  expect(text).toContain("3 Diff");
});

test("the Links box clears its rows across the page, so the Diff's tree box never splices with it", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { links: [link(12, "mention")] }), { files: FILES, commits: [commit(HEAD)] }));

  page.app.press("3");
  page.app.press("L");
  const lines = page.screen();
  const top = lines.findIndex((line) => line.includes("Links of acme/busy#7"));
  expect(top).toBeGreaterThan(0);
  const left = lines[top]!.indexOf("╭");
  const right = lines[top]!.lastIndexOf("╮");
  expect(left).toBeGreaterThan(0);

  // Nothing of the page shows on the box's own rows, on either side of it: the tree's `┏━` top
  // border and its `┃` side would splice with the Links box's border.
  let rows = 0;
  for (let y = top; y < lines.length && "╭│╰".includes(lines[y]![left] ?? ""); y += 1) {
    expect(lines[y]!.slice(0, left).trim()).toBe("");
    expect(lines[y]!.slice(right + 1).trim()).toBe("");
    rows += 1;
  }
  expect(rows).toBeGreaterThan(3);

  // The page above the box stays drawn: the Diff's tab row and its rule.
  expect(lines[top - 2]).toContain("3 Diff");
  expect(lines[top - 1]).toContain("───");
});

test("the Links list scrolls to keep the focused Link in view", () => {
  const page = show({ rows: 14 });
  page.store.track("acme/busy");
  const links = Array.from({ length: 12 }, (_, i) => link(100 + i, "mention"));
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { links })));

  page.app.press("L");
  for (let i = 0; i < 10; i += 1) page.app.press("j");

  expect(focused(page, "acme/busy#110")).toBe(true);
  expect(page.text()).toContain("acme/busy#110");
});

test("at 40x12 the Links box has no room for a whole Link, and at 40x13 it draws one", () => {
  const narrowed = (rows: number): string => {
    const page = show({ columns: 40, rows });
    page.store.track("acme/busy");
    page.store.putItem("acme/busy", 12, detail(issue("acme/busy", 12, { title: "Pin me" })));
    page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { links: [link(12, "closing")] })));

    page.app.press("L");
    return page.text();
  };

  // Two inner rows hold one Link whole; one row would draw half of it, so the box draws neither.
  const tight = narrowed(12);
  expect(tight).not.toContain("Links of acme/busy#7");
  expect(tight).not.toContain("acme/busy#12");

  const roomy = narrowed(13);
  expect(roomy).toContain("Links of acme/busy#7");
  expect(roomy).toContain("Pin me");
  expect(roomy).toContain("acme/busy#12");
});

test("at 12 rows the Links box never shows a Link's ref row without its title row", () => {
  const page = show({ columns: 80, rows: 12 });
  page.store.track("acme/busy");
  const links = [link(100, "closing"), link(101, "closing")];
  for (const at of links) page.store.putItem("acme/busy", at.number, detail(issue("acme/busy", at.number, { title: `Title${at.number}` })));
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { links })));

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

test("at 40 columns the tab strip keeps its labels", () => {
  const page = show({ columns: 40, rows: 12 });
  page.store.track("acme/busy");
  const body = Array.from({ length: 20 }, (_, i) => `Line ${i + 1} of the body.`).join("\n\n");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { body })));

  const tabs = page.screen().find((line) => line.includes("1 Overview"));

  // The tabs carry their labels alone: how far the body has scrolled is on the rule under them.
  expect(tabs).toBeDefined();
  expect(tabs).toContain("2 History");
  expect(tabs).toContain("3 Diff");
  expect(tabs).not.toContain("more line");
  expect(page.text()).not.toMatch(/lines \d+–\d+ of \d+/);
});

test("the Links focus clamps when the cached Links shrink under an open list", () => {
  const page = show();
  page.store.track("acme/busy");
  const own = (...numbers: number[]): ItemDetail => detail(pr("acme/busy", 7, { links: numbers.map((number) => link(number, "mention")) }));
  page.store.putItem("acme/busy", 7, own(10, 11, 12));

  page.app.press("L");
  page.app.press("j");
  page.app.press("j");
  expect(focused(page, "acme/busy#12")).toBe(true);

  // The cache now holds only the first of the three Links, under the open list.
  page.store.putItem("acme/busy", 7, own(10));
  expect(focused(page, "acme/busy#10")).toBe(true);

  page.app.press("enter");
  expect(page.text()).toContain("Home › acme/busy › #7 › #10");
});

test("a Link to the Item itself is left out of the list and the count", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { links: [link(7, "mention"), link(10, "closing")] })));

  page.app.press("L");
  const text = page.text();

  expect(text).toContain("Links of acme/busy#7");
  expect(text).toContain("1 Link");
  expect(text).not.toContain("2 Links");

  page.app.press("enter");
  expect(page.text()).toContain("Home › acme/busy › #7 › #10");
});

test("U asks in the footer, and y updates the branch", async () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, behind("acme/busy", 7));

  expect(page.text()).not.toContain("Update branch?");

  page.app.press("U");
  expect(page.screen().at(-1)).toContain("Update branch? y/n");

  page.app.press("y");
  await flush();

  expect(page.updates).toEqual(["acme/busy#7"]);
  expect(page.screen().at(-1)).toContain("Branch updated");
});

test("any other key cancels U's question", async () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, behind("acme/busy", 7));

  page.app.press("U");
  page.app.press("n");
  await flush();

  expect(page.updates).toEqual([]);
  expect(page.screen().at(-1)).toContain("1/2/3 tabs");
});

test("a second U while the update runs is ignored, and the footer says so", async () => {
  let calls = 0;
  const page = show({
    updateBranch: () => {
      calls += 1;
      return new Promise(() => {});
    },
  });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, behind("acme/busy", 7));

  page.app.press("U");
  page.app.press("y");
  await flush();
  expect(calls).toBe(1);

  page.app.press("U");
  await flush();

  expect(calls).toBe(1);
  expect(page.screen().at(-1)).toContain("Update already running");
});

test("U on a PR that is not behind its base says why it wrote nothing", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7), { merge: { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: true } }));

  page.app.press("U");

  // No question, because there is nothing to write, and no silence either: the footer says it.
  expect(page.screen().at(-1)).not.toContain("Update branch?");
  expect(page.screen().at(-1)).toContain("branch is up to date with its base");
  expect(page.updates).toEqual([]);
});

test("U says a merged PR is merged, rather than that its branch is up to date", () => {
  const page = show();
  page.store.track("acme/busy");
  // A merged PR is behind its base by definition: there is no open branch left to write.
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { state: "MERGED" }), { merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: true } }));

  page.app.press("U");

  const footer = page.screen().at(-1) ?? "";
  expect(footer).toContain("pull request is merged");
  expect(footer).not.toContain("up to date");
  expect(page.updates).toEqual([]);
});

test("U says a closed PR is closed, rather than that its branch is up to date", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { state: "CLOSED" }), { merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: true } }));

  page.app.press("U");

  const footer = page.screen().at(-1) ?? "";
  expect(footer).toContain("pull request is closed");
  expect(footer).not.toContain("up to date");
  expect(page.updates).toEqual([]);
});

test("U says the viewer cannot update a branch GitHub gives it no right to write", () => {
  const page = show();
  page.store.track("acme/busy");
  // Behind its base, so the branch does need catching up: the reason it is not written is who asks.
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7), { merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: false } }));

  page.app.press("U");

  const footer = page.screen().at(-1) ?? "";
  expect(footer).toContain("you cannot update this branch");
  expect(footer).not.toContain("up to date");
  expect(page.updates).toEqual([]);
});

test("U before the merge state has loaded says so, rather than that the branch is up to date", () => {
  const page = show();
  page.store.track("acme/busy");
  // A detail cached before the merge state was fetched has none: nothing says where the branch is.
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7)));

  page.app.press("U");

  const footer = page.screen().at(-1) ?? "";
  expect(footer).toContain("merge state not loaded yet");
  expect(footer).not.toContain("up to date");
  expect(page.updates).toEqual([]);
});

test("U says a conflicting branch conflicts, and an Issue has no branch at all", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7), { merge: { mergeable: "CONFLICTING", status: "DIRTY", viewerCanUpdateBranch: true } }));

  page.app.press("U");

  expect(page.screen().at(-1)).toContain("the branch conflicts with its base");

  // An Issue has no head branch, so `U` has nothing to name: the footer says what it would need.
  const issuePage = show({ number: 9 });
  issuePage.store.track("acme/busy");
  issuePage.store.putItem("acme/busy", 9, detail(issue("acme/busy", 9)));

  issuePage.app.press("U");

  expect(issuePage.screen().at(-1)).toContain("only a pull request has a branch");
});

test("an Item that will not arrive says so instead of loading forever", async () => {
  // A repository outside the Allowlist is never fetched: the page knows no Item can arrive.
  const untracked = show({ repo: "other/untracked", number: 99 });
  expect(untracked.screen()[1]).toContain("not tracked");
  expect(untracked.refreshed).toEqual([]);

  // A number no PR and no Issue answers to: the page knows once its fetch has come back empty.
  const missing = show({ repo: "acme/busy", number: 999 });
  missing.store.track("acme/busy");
  missing.screen();
  await flush();

  expect(missing.refreshed).toEqual(["acme/busy#999 (pr)", "acme/busy#999 (issue)"]);
  expect(missing.screen()[1]).toContain("not found");
});

test("an Item that is not there draws no age and offers only the keys that work", async () => {
  const missing = show({ repo: "acme/busy", number: 999 });
  missing.store.track("acme/busy");
  missing.screen();
  await flush();

  const lines = missing.screen();

  // The body says what is not there; the corner has no age to report, so it says nothing at all.
  expect(lines[1]).toContain("not found");
  expect(lines[0]).not.toContain("loading…");
  expect(lines[0]).not.toContain("updated");
  // The footer offers the keys this screen still answers, and no other: the tabs, the split and
  // the Links list have nothing to act on.
  expect(lines.at(-1)).toBe("R reload · ? help · q back");
  expect(lines.at(-1)).not.toContain("1/2 tabs");
  expect(lines.at(-1)).not.toContain("L Links");

  // `R` still asks GitHub again, and is the one key it offers beyond the help and the way out.
  missing.app.press("R");
  await flush();
  expect(missing.refreshed).toEqual([
    "acme/busy#999 (pr)",
    "acme/busy#999 (issue)",
    "acme/busy#999 (pr)",
    "acme/busy#999 (issue)",
    "acme/busy",
  ]);
});

/** A repository listing of one open PR: the row an Item page opens from before its detail lands. */
const listedPage = (body: string): RepoItems => ({
  repo: "acme/busy",
  url: "https://github.com/acme/busy",
  openPRs: [
    listed("acme/busy", 7, {
      title: "Fix the thing",
      body,
      links: [link(12, "closing")],
      checks: "FAILURE",
      reviewDecision: "CHANGES_REQUESTED",
    }),
  ],
  openIssues: [],
  closedPRsLast30Days: [],
  closedLast30Days: [],
});

/** The rows below the top bar that say they are loading: the corner's own `reloading…` is not one. */
const waiting = (text: string): string[] => text.split("\n").slice(1).filter((line) => line.includes("loading…"));

test("an Item the listing carries draws at once, and only the detail's regions load", async () => {
  const page = show();
  page.store.track("acme/busy");
  await page.store.putRepo("acme/busy", listedPage("# Why\n\nBecause it is broken."));

  // The listing Item carries the header and the Overview's body: the first frame draws both.
  const overview = page.text();
  expect(overview).toContain("Home › acme/busy › #7");
  expect(overview).toContain(`${NF.pullRequest} open`);
  expect(overview).toContain("acme/busy#7");
  expect(overview).toContain("Fix the thing");
  expect(overview).toContain(`${NF.changes} changes requested`);
  expect(overview).toContain(`${NF.dot} checks failing`);
  expect(overview).toContain("1 Link");
  expect(overview).toContain("Because it is broken.");
  expect(waiting(overview)).toEqual([]);

  // Only the tabs the detail fills say they are loading, and each says it alone.
  page.app.press("2");
  const history = page.text();
  expect(history).toContain("Fix the thing");
  expect(waiting(history)).toHaveLength(1);

  page.app.press("3");
  const diff = page.text();
  expect(diff).toContain("Fix the thing");
  expect(waiting(diff)).toHaveLength(1);

  page.app.press("1");
  expect(page.text()).toContain("Because it is broken.");
});

/** The rule under the Overview's tabs: how far it has scrolled, or nothing there. */
const tabsLine = (text: string): string => text.match(/↑ \d+ more lines?/)![0]!;

test("the detail lands under the page without moving the body", async () => {
  const page = show({ rows: 20 });
  page.store.track("acme/busy");
  const body = Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of the body.`).join("\n\n");
  await page.store.putRepo("acme/busy", listedPage(body));

  page.app.press("j");
  page.app.press("j");
  const scrolled = tabsLine(page.text());
  // The first line has scrolled off the top: the frame below is what the detail must not move.
  expect(page.text()).not.toContain("Line 1 of the body.");

  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { title: "Fix the thing", body })));

  expect(tabsLine(page.text())).toBe(scrolled);
  expect(page.text()).not.toContain("Line 1 of the body.");
});

test("a tab the owner picked before the detail lands stays the tab on screen", async () => {
  const page = show();
  page.store.track("acme/busy");
  await page.store.putRepo("acme/busy", listedPage("# Why\n\nBecause it is broken."));

  page.app.press("2");
  expect(waiting(page.text())).toHaveLength(1);

  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { title: "Fix the thing", body: "# Why\n\nBecause it is broken." }), { commits: [commit(HEAD)] }));

  const history = page.text();
  expect(waiting(history)).toEqual([]);
  expect(history).toContain("2 History · 1");
  expect(history).not.toContain("Because it is broken.");
});

test("o opens the Item on GitHub and y copies its link", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7)));

  page.app.press("o");
  page.app.press("y");

  expect(page.opened).toEqual(["https://github.com/acme/busy/pull/7"]);
  expect(page.app.copied()).toEqual(["https://github.com/acme/busy/pull/7"]);
});

test("p pins the Issue and unpins it again", () => {
  const page = show({ number: 12 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 12, detail(issue("acme/busy", 12)));

  page.app.press("p");
  expect(page.store.pins()).toEqual([{ repo: "acme/busy", number: 12 }]);

  page.app.press("p");
  expect(page.store.pins()).toEqual([]);
});

test("R reloads this Item, forced, and its repository listing", async () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7)));
  page.screen();

  expect(page.refreshed).toEqual(["acme/busy#7 (pr)"]);

  page.app.press("R");
  await flush();

  expect(page.refreshed).toEqual(["acme/busy#7 (pr)", "acme/busy#7 (pr)", "acme/busy"]);
});

test("the base-branch note draws the sync octicon in the text colour and the alert in red", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, behind("acme/busy", 7));

  const lines = page.screen();
  const y = lines.findIndex((line) => line.includes("behind base"));
  const line = lines[y]!;

  expect(line).toContain(`${NF.sync} behind base`);
  // The sync octicon is the terminal's text colour; the words it sits beside are the muted ones.
  expect(page.app.cell(line.indexOf(NF.sync), y).fg).not.toBe(LIGHT.tone.muted);

  const clashing = show();
  clashing.store.track("acme/busy");
  clashing.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7), { merge: { mergeable: "CONFLICTING", status: "DIRTY", viewerCanUpdateBranch: false } }));

  const clash = clashing.screen();
  const at = clash.findIndex((row) => row.includes("conflicts with base"));

  expect(clash[at]).toContain(`${NF.alert} conflicts with base`);
  expect(clashing.app.cell(clash[at]!.indexOf(NF.alert), at).fg).toBe(LIGHT.tone.bad);
});

test("an Issue's header says the Issue it hangs under, whether it is pinned, then its Links", () => {
  const page = show({ number: 12 });
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    12,
    detail(issue("acme/busy", 12, { title: "Pin me", links: [{ repo: "acme/busy", number: 280, kind: "parent" }, link(30, "mention")] })),
  );
  page.store.pin("acme/busy", 12);

  expect(page.text()).toContain("sub-issue of #280 · pinned on Home · 2 Links");

  // An Issue under nothing and pinned nowhere says so by leaving both parts out.
  const plain = show({ number: 12 });
  plain.store.track("acme/busy");
  plain.store.putItem("acme/busy", 12, detail(issue("acme/busy", 12)));

  expect(plain.text()).not.toContain("sub-issue of");
  expect(plain.text()).not.toContain("pinned on Home");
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

test("a short Links list draws a box only as wide as its content", () => {
  const page = linked();
  page.app.press("L");
  const lines = page.screen();
  const top = lines.findIndex((line) => line.includes("Links of acme/busy#7"));
  const left = lines[top]!.indexOf("╭");
  const right = lines[top]!.lastIndexOf("╮");

  // The widest row is `acme/busy#12 · closed by this PR` under the title's column: 12 + 12 + 3 + 17,
  // plus the box's own borders. The pane leaves 116, so the box stops well short of it.
  expect(right - left + 1).toBe(12 + 12 + 3 + 17 + 2);
  expect(lines.find((line) => line.includes("acme/busy#12"))).toContain("acme/busy#12 · closed by this PR");
});

test("a long Link title truncates with … inside the page's edge", () => {
  const page = show({ columns: 60 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 12, detail(issue("acme/busy", 12, { title: "A title far too long to fit in the box the page leaves" })));
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { links: [link(12, "closing")] })));
  page.app.press("L");

  const lines = page.screen();
  const row = lines.find((line) => line.includes("A title far too"))!;
  const top = lines.findIndex((line) => line.includes("Links of acme/busy#7"));
  const left = lines[top]!.indexOf("╭");
  const right = lines[top]!.lastIndexOf("╮");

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
  for (const at of links) page.store.putItem("acme/busy", at.number, detail(issue("acme/busy", at.number, { title: `Needs a look ${at.number}` })));
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { links })));

  page.app.press("L");
  for (let i = 0; i < 10; i += 1) page.app.press("j");

  // One press, one Link: the ref row and the title row above it both carry the focus band, and the
  // box's border sits under them, so the whole focused Link is inside it.
  expect(focused(page, "acme/busy#110")).toBe(true);
  expect(focused(page, "Needs a look 110")).toBe(true);
  const lines = page.screen();
  const refY = lines.findIndex((line) => line.includes("acme/busy#110"));
  expect(lines[refY - 1]).toContain("Needs a look 110");
  expect(lines[refY + 1]!.trim().startsWith("╰")).toBe(true);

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
    openIssues: [issue("acme/busy", 31, { title: "An issue it mentions" })],
    closedPRsLast30Days: [],
    closedLast30Days: [],
  });
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { title: "Fix it", links: [link(30, "mention"), link(31, "mention")] })));
  page.app.press("L");

  const lines = page.screen();
  const prRow = lines.find((line) => line.includes("PR 30"))!;
  const issueRow = lines.find((line) => line.includes("An issue it mentions"))!;

  expect(prRow).toContain(`${NF.changes} ${NF.dot} ${NF.copilot}`);
  // The slots sit in one column, so both titles start in the same one — and the refs under them too.
  expect(prRow.indexOf("PR 30")).toBe(issueRow.indexOf("An issue it mentions"));
  expect(lines.findIndex((line) => line.includes("acme/busy#31"))).toBe(lines.indexOf(issueRow) + 1);
});

test("the footer lists the tabs the Item has, its Links count, and U only where it writes", () => {
  const issuePage = show({ number: 12 });
  issuePage.store.track("acme/busy");
  issuePage.store.putItem("acme/busy", 12, detail(issue("acme/busy", 12, { links: [link(30, "mention")] })));

  const issueFooter = issuePage.screen().find((line) => line.includes(" tabs ·"))!;

  expect(issueFooter).toContain("1/2 tabs · j k scroll · w wrap · L Links (1)");
  expect(issueFooter).not.toContain("U update branch");

  const behindPage = show();
  behindPage.store.track("acme/busy");
  behindPage.store.putItem("acme/busy", 7, behind("acme/busy", 7));
  expect(behindPage.screen().find((line) => line.includes(" tabs ·"))).toContain("1/2/3 tabs · j k scroll · w wrap · L Links (0) · U update branch");

  const upToDate = show();
  upToDate.store.track("acme/busy");
  upToDate.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7), { merge: { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: true } }));
  expect(upToDate.screen().find((line) => line.includes(" tabs ·"))).not.toContain("U update branch");
});

test("the default footer is the page's keys and the ones every screen answers", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7)));

  expect(page.screen().at(-1)?.trimEnd()).toBe(
    "1/2/3 tabs · j k scroll · w wrap · L Links (0) · o y link · R reload · / search · ? help · q back",
  );
});

test("the Overview's footer keeps its first keys, the help and the way out at 80 columns", () => {
  const page = show({ columns: 80, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7)));

  const footer = page.screen().at(-1)?.trimEnd() ?? "";
  expect(footer).toBe("1/2/3 tabs · j k scroll · o y link · R reload · / search · ? help · q back");
  expect([...footer].length).toBeLessThanOrEqual(80);
});

test("the split keys are in the footer only while the two panes show", () => {
  const narrow = show({ columns: 120, rows: 30 });
  narrow.store.track("acme/busy");
  narrow.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7)));
  expect(narrow.screen().at(-1)).not.toContain("< > = split");

  const wide = show({ columns: 150, rows: 30 });
  wide.store.track("acme/busy");
  wide.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7)));
  expect(wide.screen().at(-1)).toContain("< > = split");
});

test("a Closing Link another PR records reads from this PR's side, naming it", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { title: "Fix it" })));
  // #40 records the Closing Link that points at this PR.
  page.store.putItem("acme/busy", 40, detail(pr("acme/busy", 40, { title: "Fixes it", links: [link(7, "closing")] })));
  page.app.press("L");

  const text = page.text();

  expect(text).toContain("closes #7");
  expect(text).not.toContain("closes this issue");
});

test("the Diff tab draws the PR's changed files", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  const overview = page.text();
  expect(overview).not.toContain("Files");
  expect(overview).toContain("Body of 7");

  page.app.press("3");
  const text = page.text();

  // The tree, the file the cursor is on and its patch.
  expect(text).toContain("Files");
  expect(text).toContain("app auth.ts");
  expect(text).toContain("same line");
  expect(text).toContain("new line");
  expect(text).toContain("3 files");
  expect(text).toContain("pnpm-lock.yaml");
});

test("tab hands the keys from the tree to the diff, and switches no tab", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  // The tree has the keys: `j` to the first file, then `h` folds that file's patch where it stands.
  page.app.press("j");
  page.app.press("h");
  expect(page.text()).not.toContain("same line");
  expect(page.text()).toContain("3 Diff");

  page.app.press("tab");
  // And the diff has them now: `space` unfolds the file the diff's cursor is on, which the tree
  // answers with nothing at all.
  page.app.press("space");
  expect(page.text()).toContain("same line");
  expect(page.text()).toContain("3 Diff");
});

test("z 1 3 space folds the file: a key the page answers spends the Diff's held z", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  // The Diff's keys, with its cursor on the first file's header, which `space` folds.
  page.app.press("3");
  page.app.press("tab");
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

test("z g space folds the file too: a g the page holds spends the Diff's z", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  page.app.press("tab");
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
  page.app.press("tab");
  page.app.press("h");
  expect(page.screen()[0]).toContain("Home › acme/busy › #7");

  // Wrapping leaves `h` nothing to scroll, and it still does not go back.
  page.app.press("w");
  page.app.press("h");
  expect(page.screen()[0]).toContain("Home › acme/busy › #7");

  page.app.press("escape");
  expect(page.screen()[0]).toContain("Home › acme/busy");
  expect(page.screen()[0]).not.toContain("#7");
});

test("gg takes the Diff back to its top", () => {
  const page = show({ rows: 18 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  page.app.press("tab");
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
  page.app.press("tab");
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

test("the Diff keeps its scroll when the owner switches tabs and comes back", () => {
  const page = show({ rows: 18 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  page.app.press("tab");
  page.app.press("G");
  expect(page.text()).toContain("No diff shown");

  page.app.press("1");
  expect(page.text()).toContain("Body of 7");
  page.app.press("3");

  expect(page.text()).toContain("No diff shown");
  expect(page.text()).not.toContain("same line");
});

test("a refresh with other files or another head builds the Diff again, keeping the choices", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  page.app.press("w");
  expect(page.text()).toContain("↳");

  const files = [changed("src/new file.ts", `@@ -1,1 +1,1 @@\n+${LONG}`)];
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7), { files, commits: [commit(HEAD)] }));

  const text = page.text();
  expect(text).toContain("new file.ts");
  expect(text).not.toContain("same line");
  // The wrap the owner chose is still on, so the rebuilt view opens wrapped.
  expect(text).toContain("↳");

  // A new head commit is a rebuild too: the links name the commit the PR is at now.
  const next = "b2c3d4e5f60718293a4b5c6d7e8f901234567890";
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7), { files, commits: [commit(HEAD), commit(next)] }));
  page.app.press("y");

  expect(page.app.copied()).toEqual([`https://github.com/acme/busy/blob/${next}/src/new%20file.ts`]);
});

test("a PR with no files draws the Diff's own panes and no other empty state", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7)));

  page.app.press("3");
  const text = page.text();

  expect(text).toContain("3 Diff");
  expect(text).toContain("Files");
  expect(text).not.toContain("enter fold");
});

test("the Diff's footer fits 120 columns with its keys and the way out whole", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  const footer = page.screen().at(-1)?.trimEnd() ?? "";

  expect([...footer].length).toBeLessThanOrEqual(120);
  expect(footer).toContain("j k scroll");
  expect(footer).toContain("space fold");
  expect(footer).toContain("] [ file");
  expect(footer).toContain("} { hunk");
  expect(footer).toContain("s split");
  expect(footer).toContain("w wrap");
  expect(footer).toContain("? help");
  expect(footer).toEndWith("q back");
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

test("the Diff tab says the Diff's keys in the footer and in ?", () => {
  const page = show({ columns: 200, rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  const footer = page.screen().at(-1) ?? "";
  expect(footer).toContain("j k scroll");
  expect(footer).toContain("space fold");
  expect(footer).toContain("w wrap");
  expect(footer).not.toContain("1/2/3 tabs");

  page.app.press("?");
  const help = page.text();
  expect(help).toContain("focus tree / diff");
  expect(help).toContain("Split / Stacked (remembered)");
  // The footer keeps the words short; `?` is where a setting says it is remembered.
  expect(footer).not.toContain("remembered");
  // A chord reads the way it is typed: `go`, `gh` and `gd`, not the letters apart.
  expect(help).toContain("go gh gd");
  expect(help).not.toContain("g o g h g d");
  // The keys the page keeps on every tab are listed under the Diff's own.
  expect(help).toContain("the Links list");

  page.app.press("?");
  page.app.press("1");
  page.app.press("?");
  expect(page.text()).not.toContain("focus tree / diff");
  expect(page.text()).toContain("scroll the body");
});

const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** One comment, on the Item or in a thread: the website's History lists both the same way. */
const said = (url: string, at: string, body: string, extra: Partial<Comment> = {}): Comment => ({
  author: "alambike",
  body,
  bodyHTML: "",
  createdAt: at,
  url: `https://github.com/acme/busy/pull/7#${url}`,
  path: null,
  line: null,
  reviewId: null,
  ...extra,
});

/** One review with a body, and the state GitHub reports for it. */
const reviewed = (id: string, at: string, state: Review["state"], body: string, author = "alambike"): Review => ({
  id,
  author,
  body,
  bodyHTML: "",
  state,
  submittedAt: at,
  url: `https://github.com/acme/busy/pull/7#${id}`,
});

/** One review thread, as GitHub hands it over: its comments oldest first. */
const comments = (at: string, body: string, path: string | null, line: number | null, extra: Partial<Comment> = {}): Comment =>
  said(`thread-${path}-${line}-${at}`, at, body, { path, line, ...extra });

/**
 * The History the sketch draws: a commit, a comment, a review with a body and a thread it started, and
 * a second, resolved thread that no review in the list claims.
 */
const withHistory = (extra: Partial<ItemDetail> = {}): ItemDetail =>
  detail(pr("acme/busy", 7), {
    commits: [{ ...commit(HEAD), headline: "test(github): cover two installations refreshing at once", committedDate: ago(2 * HOUR) }],
    comments: [said("issuecomment-1", ago(2 * DAY), "Hit this twice in prod this week.", { author: "rgarcia-prefapp" })],
    reviews: [reviewed("pullrequestreview-1", ago(5 * HOUR), "CHANGES_REQUESTED", "A second 401 must not be swallowed.")],
    reviewThreads: [
      {
        resolved: false,
        outdated: false,
        comments: [
          comments(ago(6 * HOUR), "Should this lock be per installation?", "src/github/app/auth.ts", 42, { reviewId: "pullrequestreview-1" }),
          comments(ago(6 * HOUR - MINUTE), "Yes, keyed by installation id now.", "src/github/app/auth.ts", 42, { author: "owner", reviewId: "pullrequestreview-1" }),
        ],
      },
      {
        resolved: true,
        outdated: true,
        comments: [comments(ago(3 * DAY), "Is this still needed?", "src/provisioner/client.ts", 88)],
      },
    ],
    ...extra,
  });

test("the History tab draws its entries newest first, each with its kind and its age", () => {
  const page = show({ rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  page.app.press("2");
  const lines = page.screen();

  expect(lines.find((line) => line.includes("2 History · 5"))).toBeDefined();
  const at = (text: string): number => lines.findIndex((line) => line.includes(text));
  // The `newest first` line stands over the entries, which follow it.
  expect(lines[at("newest first")]).toContain("newest first");

  // Newest first: the commit at 2h, the review at 5h, the thread under that review at its first
  // comment's 6h, the comment at 2d, and the resolved thread at 3d.
  const commit = at("test(github): cover two installations refreshing at once");
  const review = at("alambike · changes requested");
  const thread = at("src/github/app/auth.ts:42");
  const comment = at("rgarcia-prefapp");
  const resolved = at("src/provisioner/client.ts:88");
  expect(commit).toBeGreaterThan(at("newest first"));
  expect(commit).toBeLessThan(review);
  expect(review).toBeLessThan(thread);
  expect(thread).toBeLessThan(comment);
  expect(comment).toBeLessThan(resolved);

  // The kind's icon sits in a left column, the same one on every entry, two columns before the title
  // — save a thread, which sits two columns in under the review that started it.
  const titleColumn = lines[commit]!.indexOf(NF.commit) + 2;
  expect(lines[review]!.indexOf(NF.changes)).toBe(titleColumn - 2);
  expect(lines[comment]!.indexOf(NF.comment)).toBe(titleColumn - 2);
  expect(lines[resolved]!.indexOf(NF.thread)).toBe(titleColumn - 2);
  const nestedTitle = lines[thread]!.indexOf("src/github/app/auth.ts:42");
  expect(nestedTitle).toBe(titleColumn + 2);
  expect(lines[thread]!.indexOf(NF.thread)).toBe(nestedTitle - 2);

  // The thread's header says where it hangs, then its state, and the age at the right edge.
  expect(lines[thread]).toContain("src/github/app/auth.ts:42   open");
  expect(lines[thread]!.trimEnd()).toEndWith("6h ago");
  expect(lines[resolved]).toContain("src/provisioner/client.ts:88   resolved · outdated");
  expect(lines[resolved]!.trimEnd()).toEndWith("3d ago");
  // A commit says who made it beside its age.
  expect(lines[commit]!.trimEnd()).toEndWith("owner · 2h ago");
  expect(lines[review]!.trimEnd()).toEndWith("5h ago");
  expect(lines[comment]!.trimEnd()).toEndWith("2d ago");

  // A resolved thread starts folded; an open one starts unfolded.
  expect(page.text()).toContain("Should this lock be per installation?");
  expect(page.text()).not.toContain("Is this still needed?");
});

test("each History kind leads with its icon and no kind word", () => {
  const page = show({ rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  page.app.press("2");
  const lines = page.screen();
  const row = (text: string): number => lines.findIndex((line) => line.includes(text));
  // A thread nested under its review carries its icon two columns past the left column's.
  const kindColumn = lines[row("test(github): cover two installations refreshing at once")]!.indexOf(NF.commit);
  // Each kind's own icon stands in the one kind column: the commit's, the comment's, the thread's,
  // and the review's state's.
  const heads: Array<readonly [number, string, number]> = [
    [row("test(github): cover two installations refreshing at once"), NF.commit, kindColumn],
    [row("alambike · changes requested"), NF.changes, kindColumn],
    [row("src/github/app/auth.ts:42"), NF.thread, kindColumn + 2],
    [row("rgarcia-prefapp"), NF.comment, kindColumn],
    [row("src/provisioner/client.ts:88"), NF.thread, kindColumn],
  ];
  for (const [at, glyph, column] of heads) expect(lines[at]![column]).toBe(glyph);

  // The kind word is gone: left of the headline's own column sit the fold marker and the icon.
  for (const [at] of heads) expect(lines[at]!.slice(0, kindColumn + 2)).not.toMatch(/\b(commit|comment|review|thread)/);

  // A review wears its state's own tone; the kinds with no state of their own are drawn muted.
  expect(page.app.cell(kindColumn, heads[1]![0]).fg).toBe(LIGHT.tone.bad);
  expect(page.app.cell(kindColumn, heads[3]![0]).dim).toBe(true);
});

test("the timeline runs down the icons' column, from the first entry to the last", () => {
  const page = show({ rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  page.app.press("2");
  const lines = page.screen();
  const row = (text: string): number => lines.findIndex((line) => line.includes(text));
  const iconColumn = lines[row("test(github): cover two installations refreshing at once")]!.indexOf(NF.commit);
  const glyph = (at: number): string => lines[at]![iconColumn] ?? " ";

  // The line runs through a body and through the blank row after an entry, so the icons sit on it.
  expect(glyph(row("A second 401 must not be swallowed."))).toBe("│");
  expect(glyph(row("test(github): cover two installations refreshing at once") + 1)).toBe("│");
  // The cursor's band runs unbroken across its head row, the icon's column included.
  expect(page.app.cell(iconColumn, row("test(github): cover two installations refreshing at once")).bg).toBe(LIGHT.focusBg);
  // A thread nested under its review is off the line: the header, its comments and the blank row
  // after them carry none of it.
  const nested = row("src/github/app/auth.ts:42");
  const afterNest = row("rgarcia-prefapp");
  for (let at = nested; at < afterNest; at += 1) expect(glyph(at)).not.toBe("│");
  // It stops at the last entry: nothing below the last icon carries it.
  const last = row("src/provisioner/client.ts:88");
  expect(glyph(last)).toBe(NF.thread);
  for (let at = last + 1; at < lines.length; at += 1) expect(glyph(at)).not.toBe("│");
});

test("a comment's body sits on the panel, in either palette", () => {
  const page = show({ rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    7,
    detail(pr("acme/busy", 7), {
      comments: [said("issuecomment-1", ago(2 * DAY), "Hit this twice in prod.\n\nA second 401 must not be swallowed.", { author: "rgarcia-prefapp" })],
    }),
  );

  page.app.press("2");
  const onPanel = (scheme: Palette): void => {
    const lines = page.screen();
    const first = lines.findIndex((line) => line.includes("Hit this twice in prod."));
    const second = lines.findIndex((line) => line.includes("A second 401 must not be swallowed."));
    // The two paragraphs are one block, so the blank row between them is the body's own.
    expect(second).toBe(first + 2);
    const x = lines[first]!.indexOf("Hit this twice");
    // The card runs from the body's text column on past the text: under the text, under the blank
    // row between the paragraphs, and under the second paragraph.
    for (const at of [first, first + 1, second]) expect(page.app.cell(x + 40, at).bg).toBe(scheme.panelBg);
    // The text keeps its own ink on the card, rather than being painted over.
    expect(page.app.cell(x, first).text).toBe("H");
    expect(page.app.cell(x, first).bg).toBe(scheme.panelBg);
  };

  onPanel(LIGHT);
  usePalette(DARK);
  onPanel(DARK);
});

test("a review with no body draws no body row, its first thread follows its header", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    7,
    // A review GitHub lists for the inline threads it started, its body left blank.
    detail(pr("acme/busy", 7), {
      reviews: [reviewed("pullrequestreview-2", ago(2 * MINUTE), "COMMENTED", "")],
      reviewThreads: [
        {
          resolved: false,
          outdated: false,
          comments: [comments(ago(2 * MINUTE), "Should this lock be per installation?", "src/a.ts", 10, { reviewId: "pullrequestreview-2" })],
        },
      ],
    }),
  );

  page.app.press("2");
  const lines = page.screen();
  const row = (text: string): number => lines.findIndex((line) => line.includes(text));
  const header = row("alambike · commented");
  const thread = row("src/a.ts:10");
  expect(header).toBeGreaterThan(-1);
  // The thread's header is the row after the review's, past the one blank row every entry leaves
  // behind it: a review with nothing to say has no body row between the two.
  expect(thread).toBe(header + 2);
  // Nothing in that gap is filled with the panel: an entry with no body draws no card row.
  for (let at = header + 1; at < thread; at += 1) {
    for (let x = 0; x < 120; x += 1) expect(page.app.cell(x, at).bg).not.toBe(LIGHT.panelBg);
  }
});

test("an Item with no History says nothing yet", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7)));

  page.app.press("2");
  expect(page.text()).toContain("nothing yet");
  expect(page.text()).not.toContain("newest first");
});

test("a body is laid out through the Overview's Markdown, indented under its header", () => {
  const page = show({ rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    7,
    detail(pr("acme/busy", 7), {
      comments: [said("issuecomment-1", ago(2 * DAY), "Hit this **twice** in prod.\n\n- one\n- two", { author: "rgarcia-prefapp" })],
      reviewThreads: [
        {
          resolved: false,
          outdated: false,
          comments: [
            said("thread-1", ago(6 * HOUR), "Should this lock be per installation?", { path: "src/a.ts", line: 42 }),
            said("thread-2", ago(6 * HOUR - MINUTE), "Yes, keyed by installation id now.", { author: "owner", path: "src/a.ts", line: 42 }),
          ],
        },
      ],
    }),
  );

  page.app.press("2");
  const lines = page.screen();
  const row = (text: string): number => lines.findIndex((line) => line.includes(text));

  // The Overview's Markdown: the strong markers are gone and the list keeps a bullet a line.
  expect(page.text()).toContain("Hit this twice in prod.");
  expect(page.text()).not.toContain("**");
  // The renderer draws a list with its own bullet, one a line.
  expect(row("• two")).toBe(row("• one") + 1);

  // A thread's comment leads with its author and age on a line of its own, its body under it at the
  // entry's own column: the author no longer pushes the text to the right.
  const titleColumn = lines[row("src/a.ts:42")]!.indexOf("src/a.ts:42");
  const first = row("Should this lock be per installation?");
  expect(lines[first - 1]).toContain("alambike ·");
  expect(lines[first - 1]!.indexOf("alambike ·")).toBe(titleColumn);
  expect(lines[first]!.indexOf("Should this lock be per installation?")).toBe(titleColumn);
  const second = row("Yes, keyed by installation id now.");
  expect(lines[second - 1]).toContain("owner ·");
  expect(lines[second]!.indexOf("Yes, keyed by installation id now.")).toBe(titleColumn);

  // Bodies sit in the entry's own column, under its title, not under the kind label.
  expect(lines[row("• one")]!.indexOf("• one")).toBe(titleColumn);
});

test("a thread nests under the review that started it, indented, and is a stop of its own", () => {
  const page = show({ columns: 120, rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  page.app.press("2");
  const lines = page.screen();
  const row = (text: string): number => lines.findIndex((line) => line.includes(text));

  // GitHub's card: the review, its body, the thread it started, and the comments inside the thread,
  // all before the entry that follows.
  const review = row("alambike · changes requested");
  const body = row("A second 401 must not be swallowed.");
  const thread = row("src/github/app/auth.ts:42");
  const first = row("Should this lock be per installation?");
  expect(review).toBeLessThan(body);
  expect(body).toBeLessThan(thread);
  expect(thread).toBeLessThan(first);
  expect(first).toBeLessThan(row("rgarcia-prefapp"));

  // Two columns in from the entries that stand on their own: the review's body column plus the nest.
  const reviewBody = lines[body]!.indexOf("A second 401");
  expect(lines[thread]!.indexOf("src/github/app/auth.ts:42")).toBe(reviewBody + 2);
  expect(lines[first]!.indexOf("Should this lock")).toBe(reviewBody + 2);

  // The cursor stops on the review, then on its thread, then on the next entry: the thread is one
  // stop of its own, not part of the review's body.
  expect(bandOf(page)).toContain(NF.commit);
  page.app.press("j");
  expect(bandOf(page)).toContain(NF.changes);
  page.app.press("j");
  expect(bandOf(page)).toContain("src/github/app/auth.ts:42");
  expect(bandOf(page).trimStart()).toStartWith("▾");
  page.app.press("j");
  expect(bandOf(page)).toContain("rgarcia-prefapp");
});

test("a thread nests by its first comment's review, whatever review the replies name", () => {
  const page = show({ columns: 120, rows: 40 });
  page.store.track("acme/busy");
  // A reply lands in a review of its own, usually an empty one: the thread stays where it started.
  page.store.putItem(
    "acme/busy",
    7,
    detail(pr("acme/busy", 7), {
      reviews: [
        reviewed("pullrequestreview-1", ago(5 * HOUR), "COMMENTED", "", "copilot-pull-request-reviewer"),
        reviewed("pullrequestreview-2", ago(4 * HOUR), "COMMENTED", ""),
      ],
      reviewThreads: [
        {
          resolved: false,
          outdated: false,
          comments: [
            comments(ago(6 * HOUR), "Thread first", "src/a.ts", 4, { reviewId: "pullrequestreview-1" }),
            comments(ago(5 * HOUR), "Thread reply", "src/a.ts", 4, { reviewId: "pullrequestreview-2", author: "owner" }),
          ],
        },
      ],
    }),
  );

  page.app.press("2");
  const lines = page.screen();
  const row = (text: string): number => lines.findIndex((line) => line.includes(text));
  // The review that started the thread, then the thread; the reply's empty review says nothing.
  expect(row("copilot-pull-request-reviewer · commented")).toBeLessThan(row("src/a.ts:4"));
  expect(row("src/a.ts:4")).toBeLessThan(row("Thread first"));
  expect(row("Thread first")).toBeLessThan(row("Thread reply"));
  expect(lines.some((line) => /ghost · commented/.test(line))).toBe(false);
});

test("a thread whose review is not in the list stays an entry of its own", () => {
  const page = show({ columns: 120, rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    7,
    detail(pr("acme/busy", 7), {
      reviews: [reviewed("pullrequestreview-1", ago(5 * HOUR), "COMMENTED", "A review with no threads.")],
      reviewThreads: [
        { resolved: false, outdated: false, comments: [comments(ago(6 * HOUR), "Loose thread", "src/a.ts", 4, { reviewId: "pullrequestreview-9" })] },
        { resolved: false, outdated: false, comments: [comments(ago(7 * HOUR), "Older loose thread", "src/b.ts", 9)] },
      ],
    }),
  );

  page.app.press("2");
  const lines = page.screen();
  const row = (text: string): number => lines.findIndex((line) => line.includes(text));
  const review = row("alambike · commented");
  // Both threads stand on their own, in the left column and newest first, under the review at 5h.
  const column = lines[row("src/a.ts:4")]!.indexOf(NF.thread);
  expect(lines[row("src/b.ts:9")]!.indexOf(NF.thread)).toBe(column);
  expect(review).toBeLessThan(row("src/a.ts:4"));
  expect(row("src/a.ts:4")).toBeLessThan(row("src/b.ts:9"));
  expect(lines[row("Loose thread")]!.indexOf("Loose thread")).toBe(column + 2);
});

test("a review that only left threads shows, and its resolved thread starts folded", () => {
  const page = show({ columns: 120, rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    7,
    detail(pr("acme/busy", 7), {
      reviews: [reviewed("pullrequestreview-1", ago(5 * HOUR), "COMMENTED", "", "copilot-pull-request-reviewer")],
      reviewThreads: [
        { resolved: true, outdated: true, comments: [comments(ago(6 * HOUR), "Settled question", "src/a.ts", 4, { reviewId: "pullrequestreview-1" })] },
        { resolved: false, outdated: false, comments: [comments(ago(5 * HOUR), "Still open", "src/b.ts", 9, { reviewId: "pullrequestreview-1" })] },
      ],
    }),
  );

  page.app.press("2");
  const lines = page.screen();
  const row = (text: string): number => lines.findIndex((line) => line.includes(text));
  // An empty body is no reason to drop the review: the threads are what it said.
  expect(row("copilot-pull-request-reviewer · commented")).toBeGreaterThan(-1);
  // GitHub heads a thread with its place and its state, both muted after the place.
  const header = row("src/a.ts:4");
  expect(lines[header]).toContain("src/a.ts:4   resolved · outdated");
  const at = lines[header]!.indexOf("resolved");
  expect(page.app.cell(at, header).dim).toBe(true);

  // The resolved one starts folded to its header line; the open one starts unfolded.
  expect(page.text()).not.toContain("Settled question");
  expect(page.text()).toContain("Still open");
  // Its own fold still opens it.
  page.app.press("j");
  expect(bandOf(page)).toContain("src/a.ts:4");
  page.app.press("enter");
  expect(page.text()).toContain("Settled question");
});

test("folding a review folds its threads away, and the cursor leaves them", () => {
  const page = show({ rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  page.app.press("2");
  page.app.press("j");
  expect(bandOf(page)).toContain(NF.changes);
  page.app.press("h");
  expect(page.text()).not.toContain("src/github/app/auth.ts:42");
  expect(page.text()).not.toContain("Should this lock be per installation?");
  expect(bandOf(page)).toContain(NF.changes);

  // The folded review's threads are off the screen, so the cursor's next stop is the entry under it.
  page.app.press("j");
  expect(bandOf(page)).toContain("rgarcia-prefapp");
  // Unfolding the review brings the thread back, and the keys reach it again.
  page.app.press("k");
  page.app.press("l");
  page.app.press("j");
  expect(bandOf(page)).toContain("src/github/app/auth.ts:42");
});

/** The work a frame asks for on prose: how many bodies it turned from HTML into Markdown, and how
 * many it laid out. Every Markdown cache in the page draws through `tui`'s `createMarkdown`, so
 * counting its `lines` counts what each cache lays out, with no seam inside the page. */
function proseWork() {
  const conversions = spyOn(proseBody, "htmlToMarkdown");
  const render = tui.createMarkdown;
  const sources: string[] = [];
  const layouts = spyOn(tui, "createMarkdown").mockImplementation((styles, theme) => {
    const markdown = render(styles, theme);
    return {
      ...markdown,
      lines: (source: string, columns: number) => {
        sources.push(source);
        return markdown.lines(source, columns);
      },
    };
  });
  return {
    conversions: () => conversions.mock.calls.length,
    layouts: () => sources.length,
    laid: (source: string) => sources.filter((laid) => laid === source).length,
    restore: () => {
      conversions.mockRestore();
      layouts.mockRestore();
    },
  };
}

test("a History frame drawn again converts and lays out nothing new", () => {
  const work = proseWork();
  try {
    const page = show();
    page.store.track("acme/busy");
    page.store.putItem("acme/busy", 7, withHistory());
    page.app.press("2");
    page.text();
    // The tab measures every entry before it draws the visible few, so this frame lays bodies out.
    expect(work.layouts()).toBeGreaterThan(1);
    const first = { conversions: work.conversions(), layouts: work.layouts() };
    page.text();
    expect({ conversions: work.conversions(), layouts: work.layouts() }).toEqual(first);
  } finally {
    work.restore();
  }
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

test("a width change lays the History's bodies out again", () => {
  const work = proseWork();
  try {
    const page = show();
    page.store.track("acme/busy");
    page.store.putItem("acme/busy", 7, withHistory());
    page.app.press("2");
    page.text();
    const before = work.layouts();
    // A width the prose's 80-column measure holds lays nothing again; one that narrows the measure does.
    page.app.resize(100, 30);
    page.text();
    expect(work.layouts()).toBe(before);
    page.app.resize(70, 30);
    page.text();
    expect(work.layouts()).toBeGreaterThan(before);
  } finally {
    work.restore();
  }
});

/** The row the History tab bands: the cursor's entry header, found by the band's own colour. */
const bandOf = (page: Page): string => {
  const lines = page.screen();
  for (let y = 0; y < lines.length; y += 1) {
    for (let x = 0; x < (lines[y]?.length ?? 0); x += 1) {
      if (page.app.cell(x, y).bg === LIGHT.focusBg) return lines[y]!.trimStart();
    }
  }
  return "";
};

/** `count` comments, newest first, each by its own author so a test can name the cursor's entry. */
const notes = (count: number): Comment[] =>
  Array.from({ length: count }, (_, i) => {
    const n = String(i + 1).padStart(2, "0");
    return said(`issuecomment-${n}`, ago((i + 1) * HOUR), `Note ${n}`, { author: `user${n}` });
  });

test("j k, d u and gg G move the History cursor, and the cursor's entry stays on screen", () => {
  const page = show({ rows: 20 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7), { comments: notes(30) }));

  page.app.press("2");
  const band = (): string => bandOf(page);
  // The cursor is a band across the entry's header, as every TUI list draws it: no `>` marker.
  expect(band()).toContain("user01");
  expect(page.text()).not.toContain(">");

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
    detail(pr("acme/busy", 7), {
      comments: [said("issuecomment-tall", ago(HOUR), tall, { author: "alambike" }), said("issuecomment-bottom", ago(2 * HOUR), "BOTTOM_COMMENT", { author: "owner" })],
    }),
  );

  page.app.press("2");
  // What the page draws above the pane's first row: the header, the tabs and `newest first`.
  const before = page.screen();
  const pane = before.findIndex((line) => line.includes("newest first")) + 1;
  const above = (): string[] => page.screen().slice(0, pane);

  expect(above()).toEqual(before.slice(0, pane));
  // The second comment's cursor scrolls the pane into the middle of the first, tall one, whose
  // lines above the pane must not be drawn at all.
  page.app.press("j");
  expect(above()).toEqual(before.slice(0, pane));
  expect(above().join("\n")).not.toContain("TOP_LINE_");
  // Scrolling back up into the tall entry clips it at the pane's top edge the same way.
  page.app.press("k");
  expect(above()).toEqual(before.slice(0, pane));
  expect(above().join("\n")).not.toContain("TOP_LINE_");
});

test("enter, h and l fold the entry under the cursor, and h never goes back", () => {
  const page = show({ rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  page.app.press("2");
  // The cursor starts on the newest entry, the commit: one line, so there is nothing to fold.
  expect(bandOf(page)).toContain(NF.commit);
  const before = page.screen();
  page.app.press("enter");
  expect(page.screen()).toEqual(before);
  expect(page.text()).toContain("Home › acme/busy › #7");

  // The review below it folds away and back, the cursor staying on its own entry.
  page.app.press("j");
  expect(bandOf(page)).toContain(NF.changes);
  expect(page.text()).toContain("A second 401 must not be swallowed.");
  page.app.press("h");
  expect(page.text()).not.toContain("A second 401 must not be swallowed.");
  expect(bandOf(page)).toContain(NF.changes);
  expect(bandOf(page).trimStart()).toStartWith("▸");
  page.app.press("l");
  expect(page.text()).toContain("A second 401 must not be swallowed.");
  expect(bandOf(page).trimStart()).toStartWith("▾");

  // A resolved thread starts folded; `enter` opens it, and `h` closes it again.
  page.app.press("G");
  expect(bandOf(page)).toContain("resolved");
  expect(page.text()).not.toContain("Is this still needed?");
  page.app.press("enter");
  expect(page.text()).toContain("Is this still needed?");
  page.app.press("h");
  expect(page.text()).not.toContain("Is this still needed?");

  // `h` is the tab's, so the page is still on the stack; `esc` and `q` still go back.
  expect(page.text()).toContain("Home › acme/busy › #7");
  page.app.press("escape");
  expect(page.text()).not.toContain("Home › acme/busy › #7");
  page.app.press("x");
  expect(page.text()).toContain("Home › acme/busy › #7");
  page.app.press("q");
  expect(page.text()).not.toContain("Home › acme/busy › #7");
});

test("o opens and y copies the cursor's entry on GitHub", () => {
  const page = show({ rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  page.app.press("2");

  // The commit, the review, the open thread (its first comment's URL), the comment, the resolved thread.
  const urls = [
    `https://github.com/acme/busy/commit/${HEAD}`,
    "https://github.com/acme/busy/pull/7#pullrequestreview-1",
    `https://github.com/acme/busy/pull/7#thread-src/github/app/auth.ts-42-${ago(6 * HOUR)}`,
    "https://github.com/acme/busy/pull/7#issuecomment-1",
    `https://github.com/acme/busy/pull/7#thread-src/provisioner/client.ts-88-${ago(3 * DAY)}`,
  ];
  for (const [i, url] of urls.entries()) {
    expect(bandOf(page)).toBeTruthy();
    page.app.press("o");
    page.app.press("y");
    expect(page.opened.at(-1)).toBe(url);
    expect(page.app.copied().at(-1)).toBe(url);
    if (i < urls.length - 1) page.app.press("j");
  }
});

test("gd takes a thread to its line in the Diff, unfolded, and any other entry to the tab", () => {
  // New lines 40 to 43, so the thread's line 42 is the line the patch adds.
  const patch = "@@ -40,3 +40,4 @@\n ctx one\n ctx two\n+added line\n ctx three";
  const page = show({ rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: [changed("src/github/app/auth.ts", patch)] }));

  page.app.press("2");
  for (let i = 0; i < 2; i += 1) page.app.press("j");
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
  expect(bandOf(page)).toContain(NF.commit);
  page.app.press("g");
  page.app.press("d");
  expect(page.text()).toContain("Files");
  expect(page.text()).not.toContain("newest first");
});

test("gd goes to the top of the Diff when the thread's file is not in it", () => {
  const page = show({ rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: [changed("src/other.ts", "@@ -1,1 +1,2 @@\n a\n+b")] }));

  page.app.press("2");
  for (let i = 0; i < 2; i += 1) page.app.press("j");
  expect(bandOf(page)).toContain("src/github/app/auth.ts:42");

  page.app.press("g");
  page.app.press("d");
  expect(page.text()).toContain("Files");
  // Nothing of the thread's file to show, so the cursor stays at the Diff's first line.
  expect(bandOf(page)).toContain("src/other.ts");
});

test("the History keeps its cursor, its folds and its scroll across tabs and refreshes", () => {
  const page = show({ rows: 24 });
  page.store.track("acme/busy");
  const before = withHistory({ commits: [], reviews: [], comments: notes(12) });
  page.store.putItem("acme/busy", 7, before);

  page.app.press("2");
  for (let i = 0; i < 3; i += 1) page.app.press("j");
  expect(bandOf(page)).toContain("user04");
  page.app.press("h");
  expect(page.text()).not.toContain("Note 04");

  // Down at the last entry, which the pane has to scroll to show.
  page.app.press("G");
  expect(bandOf(page)).toContain("resolved");
  const kept = page.screen();

  // Another tab and back: the same screen, entry for entry.
  page.app.press("1");
  expect(page.text()).not.toContain("newest first");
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
  expect(bandOf(page)).toContain("user00");
  for (let i = 0; i < 4; i += 1) page.app.press("j");
  expect(bandOf(page)).toContain("user04");
  expect(bandOf(page).trimStart()).toStartWith("▸");
});

test("the History tab says its own keys in the footer and in ?", () => {
  const page = show({ columns: 200, rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  page.app.press("2");
  const footer = page.screen().find((line) => line.includes("enter fold"))!;
  expect(footer).toContain("j k move");
  expect(footer).toContain("o y link");
  expect(footer).toContain("gd thread in the Diff");
  expect(footer).not.toContain("1/2/3 tabs");

  page.app.press("?");
  const help = page.text();
  expect(help).toContain("fold or unfold the entry");
  expect(help).toContain("a thread: its line in the Diff");
  // The keys the page keeps on every tab are listed under the History's own.
  expect(help).toContain("the Links list");
  // `h` acts inside the History's pane, as the list's own entry says, so the way back is `q esc`.
  expect(help).toContain("q esc");
  expect(help).not.toContain("q h esc");

  page.app.press("?");
  page.app.press("1");
  page.app.press("?");
  expect(page.text()).not.toContain("fold or unfold the entry");
  expect(page.text()).toContain("scroll the body");
});

// The whole screen, so a layout change shows in the diff as the screen it draws (as in home.test.ts).
test("the Links box over the page draws the whole screen", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { title: "Fix the thing", links: [link(12, "closing"), link(20, "mention")] })));
  page.store.putItem("acme/busy", 12, detail(issue("acme/busy", 12, { title: "Pin me" })));

  page.app.press("L");

  expect(page.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home › acme/busy › #7                                                                                         reloading…
      open  acme/busy#7                                                                             owner · updated 6m ago
     Fix the thing
      review needed · 2 Links

      1 Overview    2 History    3 Diff
     ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
       ╭─ Links of acme/busy#7 ─────────────2 Links─╮
       │Closing Links                               │
       │           Pin me                          │
       │            acme/busy#12 · closed by this PR│
       │Relates to                                  │
       │  ·                                         │
       │            acme/busy#20 · mentions         │
       ╰────────────────────────────────────────────╯













    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    Links: j k move · enter open · esc L close"
  `);
});

test("a PR's page draws the whole screen", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    7,
    detail(pr("acme/busy", 7, { title: "Fix the thing", body: "# Why\n\nBecause it is broken.", links: [link(12, "closing")] }), {
      reviewDecision: "CHANGES_REQUESTED",
      checks: [check("unit", "FAILURE"), check("lint", "SUCCESS")],
      merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: true },
    }),
  );

  expect(page.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home › acme/busy › #7                                                                                         reloading…
      open  acme/busy#7                                                                             owner · updated 6m ago
     Fix the thing
      changes requested ·  1/2 checks failing ·  behind base · 1 Link

      1 Overview    2 History    3 Diff
     ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
     Why

     Because it is broken.


















    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    1/2/3 tabs · j k scroll · w wrap · L Links (1) · U update branch · o y link · R reload · / search · ? help · q back"
  `);
});

test("the help names Search on every tab, which every tab answers", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  for (const tab of ["1", "2", "3"]) {
    page.app.press(tab);
    page.app.press("?");
    expect(page.text()).toMatch(/\/\s+open Search/);
    page.app.press("?");
  }
});

test("a PR's Diff tab draws the whole screen", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");

  expect(page.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home › acme/busy › #7                                                                                         reloading…
      open  acme/busy#7                                                                             owner · updated 6m ago
     PR 7
      review needed

      1 Overview    2 History · 1    3 Diff · 3 files
     ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
     ┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓ ┌────────────────────────────────────────────────────────────────────────────────┐
     ┃Files                       +3 −3┃ │▾ src/app auth.ts                                                          +1 −1│
     ┃▾ src/                           ┃ │@@ -1,3 +1,4 @@                                                                 │
     ┃    app auth.ts             +1 −1┃ │   1   1  same line                                                             │
     ┃    other.ts                +1 −1┃ │   2     -old line                                                              │
     ┃  pnpm-lock.yaml            +1 −1┃ │       2 +new line                                                              │
     ┃                                 ┃ │       3 +extra line                                                            │
     ┃                                 ┃ │       4 +word0 word1 word2 word3 word4 word5 word6 word7 word8 word9 word10 wo»│
     ┃                                 ┃ │▾ src/other.ts                                                             +1 −1│
     ┃                                 ┃ │@@ -1,30 +1,30 @@                                                               │
     ┃                                 ┃ │   1   1  line 1                                                                │
     ┃                                 ┃ │   2   2  line 2                                                                │
     ┃                                 ┃ │   3   3  line 3                                                                │
     ┃                                 ┃ │   4   4  line 4                                                                │
     ┃                                 ┃ │   5   5  line 5                                                                │
     ┃                                 ┃ │   6   6  line 6                                                                │
     ┃                                 ┃ │   7   7  line 7                                                                │
     ┃                                 ┃ │   8   8  line 8                                                                │
     ┃                                 ┃ │   9   9  line 9                                                                │
     ┃                                 ┃ │  10  10  line 10                                                               │
     ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛ └────────────────────────────────────────────────────────────────────────────────┘
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · ] [ file · } { hunk · s split · w wrap · o y link · R reload · / search · ? help · q back"
  `);
});

/** A code line longer than any pane the page draws: one row with `w` off, several with it on. */
const OVERLONG = `first ${"y".repeat(200)} tailmark`;

/** The rows a wrapped code line broke over: the run of `y`s only the code body carries. */
const codeRows = (lines: readonly string[]): string[] => lines.filter((line) => /y{20}/.test(line));

/** The row of the two panes' titles, and the column the `│` divider stands in on it. */
const panesOf = (page: Page): { titles: number; divider: number } => {
  const lines = page.screen();
  const titles = lines.findIndex((line) => line.includes("1 Overview"));
  return { titles, divider: (lines[titles + 1] ?? "").indexOf("│") };
};

test("at 160 columns the Overview and the History stand side by side, under a muted │", () => {
  const page = show({ columns: 160 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  const { titles, divider } = panesOf(page);
  expect(titles).toBeGreaterThan(-1);
  expect(divider).toBeGreaterThan(0);
  const lines = page.screen();
  // The rule under the titles runs on both sides of the divider, which breaks it.
  const rule = lines[titles + 1]!;
  expect(rule.slice(0, divider)).toMatch(/^ ─+$/);
  expect(rule.slice(divider + 1)).toMatch(/^─+$/);
  // The divider is one column down every row of the two panes' bodies.
  for (const line of lines.slice(titles, titles + 6)) expect(line[divider]).toBe("│");

  // Both panes show on the same row: the Overview's body on the left, the History's on the right.
  const shared = lines.findIndex((line) => line.includes("Body of 7"));
  expect(shared).toBeGreaterThan(titles);
  expect(lines[shared]!.indexOf("Body of 7")).toBeLessThan(divider);
  expect(lines[shared]!.indexOf("newest first")).toBeGreaterThan(divider);
  expect(page.app.cell(divider, shared).dim).toBe(true);

  // Each pane carries its own title, the focused one in the accent tone and the other dimmed.
  const overviewX = lines[titles]!.indexOf("1 Overview");
  const historyX = lines[titles]!.indexOf("2 History");
  expect(overviewX).toBeLessThan(divider);
  expect(historyX).toBeGreaterThan(divider);
  expect(page.app.cell(overviewX, titles).fg).toBe(defaultTheme.primary.fg ?? "default");
  expect(page.app.cell(overviewX, titles).dim).toBe(false);
  expect(page.app.cell(historyX, titles).dim).toBe(true);
  expect(lines[titles]).toContain("3 Diff");

  // `3` opens the Diff on the whole page again, the two panes and their divider gone.
  page.app.press("3");
  expect(page.text()).not.toContain("newest first");
  expect(panesOf(page).divider).toBe(-1);
});

test("at 200 columns the History's ages reach the pane's edge while its prose keeps to its measure", () => {
  const page = show({ columns: 200, rows: 30 });
  page.store.track("acme/busy");
  const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7), { comments: [said("issuecomment-1", ago(2 * DAY), long, { author: "rgarcia-prefapp" })] }));
  page.app.press("2");

  const lines = page.screen();
  const { titles, divider } = panesOf(page);
  const head = lines.findIndex((line) => line.includes("rgarcia-prefapp"));

  // The entry's age right-aligns to the pane's last column, where the History's own rule ends:
  // the page's right margin, one column in from 200.
  expect(head).toBeGreaterThan(0);
  const ruleEnd = lines[titles + 1]!.trimEnd().length;
  expect(ruleEnd).toBe(199);
  expect(lines[head]!.trimEnd().length).toBe(ruleEnd);
  expect(lines[head]!.trimEnd()).toEndWith("2d ago");

  // The prose wraps at the 80-column measure the page keeps for it, not in the pane's 118: its
  // rows break over several lines and none of them runs past the measure.
  const body = lines.filter((line) => line.slice(divider + 1).startsWith("    word"));
  expect(body.length).toBeGreaterThan(1);
  for (const line of body) expect(line.trimEnd().length).toBeLessThanOrEqual(divider + 1 + 80);

  // The panel under the body reaches the pane's edge all the same, as the cursor's band does.
  const bodyRow = lines.indexOf(body[0]!);
  expect(page.app.cell(ruleEnd - 1, bodyRow).bg).toBe(LIGHT.panelBg);
});

test("at 149 columns the page draws one pane, as it always has", () => {
  const page = show({ columns: 149 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  const lines = page.screen();
  const tabs = lines.findIndex((line) => line.includes("1 Overview"));
  // The tabs stand over one body, and the History waits for its own tab.
  expect(lines[tabs]).toContain("2 History");
  expect(lines[tabs]).toContain("3 Diff");
  expect(lines[tabs]).not.toContain("│");
  expect(lines[tabs + 1]?.trim()).toMatch(/^─+$/);
  expect(page.text()).toContain("Body of 7");
  expect(page.text()).not.toContain("newest first");

  page.app.press("2");
  expect(page.text()).toContain("newest first");
  expect(page.text()).not.toContain("Body of 7");
});

test("< and > move the split 4 columns, and = puts it back to 80", () => {
  const page = show({ columns: 200, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  // The split stands at its default 80 columns, one column in from the page's own edge.
  expect(panesOf(page).divider).toBe(81);

  page.app.press(">");
  expect(panesOf(page).divider).toBe(85);
  page.app.press("<");
  expect(panesOf(page).divider).toBe(81);
  page.app.press("<");
  expect(panesOf(page).divider).toBe(77);

  page.app.press(">");
  page.app.press(">");
  page.app.press(">");
  page.app.press("=");
  expect(panesOf(page).divider).toBe(81);
  expect(page.store.setting("tui.item.split")).toBe("80");

  // On the Diff the page has one pane, and the panes' keys are not there to press.
  page.app.press("3");
  page.app.press(">");
  expect(panesOf(page).divider).toBe(-1);
  expect(page.store.setting("tui.item.split")).toBe("80");
});

test("the split stops at 60 columns, and where the History still has 39", () => {
  // A remembered split of 10 is drawn at 60: the Overview never takes less than that.
  const tight = openStore(":memory:", fakeClock());
  tight.putSetting("tui.item.split", "10");
  const page = show({ columns: 200, rows: 24, store: tight });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());
  expect(panesOf(page).divider).toBe(61);
  page.app.press("<");
  expect(panesOf(page).divider).toBe(61);
  expect(page.text()).toContain("newest first");

  // A remembered 500 leaves the History 39 of the page's 198 columns, and the divider its one.
  const roomy = openStore(":memory:", fakeClock());
  roomy.putSetting("tui.item.split", "500");
  const wide = show({ columns: 200, rows: 24, store: roomy });
  wide.store.track("acme/busy");
  wide.store.putItem("acme/busy", 7, withHistory());
  expect(panesOf(wide).divider).toBe(159);
  wide.app.press(">");
  expect(panesOf(wide).divider).toBe(159);
  expect(wide.text()).toContain("newest first");
});

test("< and > start from the split the page draws, so the first key moves the divider", () => {
  // A split larger than the page can hold is drawn clamped: `<` must narrow what shows, not the
  // unclamped number the store remembers.
  const roomy = openStore(":memory:", fakeClock());
  roomy.putSetting("tui.item.split", "500");
  const wide = show({ columns: 160, rows: 24, store: roomy });
  wide.store.track("acme/busy");
  wide.store.putItem("acme/busy", 7, withHistory());
  expect(panesOf(wide).divider).toBe(119);
  wide.app.press("<");
  expect(panesOf(wide).divider).toBe(115);
  expect(wide.store.setting("tui.item.split")).toBe("114");

  // And one below the Overview's floor is drawn at the floor: `>` must widen from there.
  const tight = openStore(":memory:", fakeClock());
  tight.putSetting("tui.item.split", "10");
  const narrow = show({ columns: 160, rows: 24, store: tight });
  narrow.store.track("acme/busy");
  narrow.store.putItem("acme/busy", 7, withHistory());
  expect(panesOf(narrow).divider).toBe(61);
  narrow.app.press(">");
  expect(panesOf(narrow).divider).toBe(65);
  expect(narrow.store.setting("tui.item.split")).toBe("64");
});

test("widening the split past 80 columns widens the Overview's text with it", () => {
  const page = show({ columns: 200, rows: 24 });
  page.store.track("acme/busy");
  const body = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
  // A code line longer than the 80 columns the split opens at, and shorter than the pane it gets.
  const code = Array.from({ length: 15 }, (_, i) => `cell${i}`).join(" ");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { body: `${body}\n\n\`\`\`\n${code}\n\`\`\`` }), { comments: notes(3) }));

  // Four `>` take the split from 80 columns to 96: the divider moves on, and both the paragraph
  // and the code line take the columns the pane now has.
  for (let i = 0; i < 4; i += 1) page.app.press(">");
  const { titles, divider } = panesOf(page);
  expect(divider).toBe(97);
  const lines = page.screen().slice(titles + 2, titles + 12);
  // The prose runs on to the pane's edge, where the cap at 80 columns used to stop it.
  expect(lines.some((line) => line.slice(divider - 16, divider).trim() !== "")).toBe(true);
  // And the code line is one row across the wider pane, not two broken at 80.
  const codeRow = lines.find((line) => line.includes("cell0"));
  expect(codeRow).toContain("cell14");
});

test("`w` turns code wrapping off: each code line is one row, cut at the pane's edge", () => {
  const page = show({ columns: 120, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { body: `\`\`\`\n${OVERLONG}\n\`\`\`` })));

  // Wrapping on: the line runs over the rows under it, so all of it is on screen.
  expect(codeRows(page.screen()).length).toBeGreaterThan(1);
  expect(page.text()).toContain("tailmark");

  page.app.press("w");
  const lines = page.screen();
  // One row a line, cut where the pane ends: the tail is off to the right, for `→` to bring in.
  expect(codeRows(lines)).toHaveLength(1);
  expect(lines.join("\n")).not.toContain("tailmark");
  expect(page.store.setting("tui.overview.wrap")).toBe("off");
});

test("in the split, w cuts the Overview's code in the pane it has", () => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { body: `\`\`\`\n${OVERLONG}\n\`\`\`` })));

  expect(panesOf(page).divider).toBe(81);
  expect(codeRows(page.screen()).length).toBeGreaterThan(1);
  page.app.press("w");
  // One row in the 80 columns the split gives it, the rest of the line off to its right.
  expect(codeRows(page.screen())).toHaveLength(1);
  expect(panesOf(page).divider).toBe(81);
});

test("the wrap is the store's: the next Item page opens with the code as the last one left it", () => {
  const store = openStore(":memory:", fakeClock());
  const first = show({ columns: 120, rows: 24, store });
  first.store.track("acme/busy");
  first.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { body: `\`\`\`\n${OVERLONG}\n\`\`\`` })));
  first.app.press("w");
  expect(first.store.setting("tui.overview.wrap")).toBe("off");

  // The next Item opens on the wrap the last one left behind: its code is cut, not wrapped.
  const next = show({ columns: 120, rows: 24, store, number: 8 });
  next.store.putItem("acme/busy", 8, detail(pr("acme/busy", 8, { body: `\`\`\`\n${OVERLONG}\n\`\`\`` })));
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
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { body: `Prose stays here.\n\n\`\`\`\n${OVERLONG}\n\`\`\`` })));

  // Wrapped, there is nothing off to the side: the code is every column it has.
  const wrapped = page.screen();
  page.app.press("right");
  expect(codeRows(page.screen())[0]).toBe(codeRows(wrapped)[0]);

  page.app.press("w");
  const before = page.screen();
  const proseRow = before.find((line) => line.includes("Prose stays here."))!;
  expect(codeRows(before)[0]).toContain("first");

  // The line is a pane and a bit long: a handful of `→` take it as far as it goes.
  for (let i = 0; i < 30; i += 1) page.app.press("right");
  const after = page.screen();
  expect(codeRows(after)[0]).toContain("tailmark");
  expect(codeRows(after)[0]).not.toContain("first");
  // The prose is the pane's, wherever the code stands.
  expect(after.find((line) => line.includes("Prose stays here."))).toBe(proseRow);

  // `←` takes the code back, and the prose still has not moved.
  page.app.press("left");
  expect(codeRows(page.screen())[0]).not.toContain("tailmark");
});

test("the split is the store's: the next Item draws it, and a value that is no number is 80", () => {
  const store = openStore(":memory:", fakeClock());
  const first = show({ columns: 200, rows: 24, store });
  first.store.track("acme/busy");
  first.store.putItem("acme/busy", 7, withHistory());
  first.app.press(">");
  first.app.press(">");
  expect(panesOf(first).divider).toBe(89);

  // The next Item opens on the split the last one left behind.
  const next = show({ columns: 200, rows: 24, store, number: 8 });
  next.store.putItem("acme/busy", 8, detail(pr("acme/busy", 8), { comments: notes(3) }));
  expect(panesOf(next).divider).toBe(89);

  // A value the page cannot read is its default 80 columns.
  store.putSetting("tui.item.split", "wide");
  const other = show({ columns: 200, rows: 24, store, number: 9 });
  other.store.putItem("acme/busy", 9, detail(pr("acme/busy", 9), { comments: notes(3) }));
  expect(panesOf(other).divider).toBe(81);
});

test("a press on the divider takes the split, a drag moves it, and letting go ends it", () => {
  const page = show({ columns: 200, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());
  expect(panesOf(page).divider).toBe(81);

  // The left button goes down on the divider's own column: the split is the mouse's until it lets go.
  page.app.input("\x1b[<0;82;10M");
  page.app.input("\x1b[<64;120;10M");
  expect(panesOf(page).divider).toBe(81);
  page.app.input("\x1b[<32;102;10M");
  expect(panesOf(page).divider).toBe(101);

  // Letting go ends the drag, and remembers where the split went.
  page.app.input("\x1b[<0;102;10m");
  expect(page.store.setting("tui.item.split")).toBe("100");

  // A click off the divider, and a drag no button holds, move nothing.
  page.app.input("\x1b[<0;40;10M");
  page.app.input("\x1b[<32;60;10M");
  page.app.input("\x1b[<0;40;10m");
  expect(panesOf(page).divider).toBe(101);
  page.app.input("\x1b[<32;140;10M");
  expect(panesOf(page).divider).toBe(101);
  expect(page.store.setting("tui.item.split")).toBe("100");
});

test("leaving the two panes mid-drag ends the drag, so no release is missed", () => {
  // `3` takes the panes away with the button still down, and the terminal stops reporting the
  // mouse: the drag has to end with them, or the next bare drag moves the divider.
  const page = show({ columns: 160, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());
  expect(panesOf(page).divider).toBe(81);
  page.app.input("\x1b[<0;82;10M");
  page.app.press("3");
  page.text();
  page.app.press("1");
  page.text();
  page.app.input("\x1b[<32;70;10M");
  expect(panesOf(page).divider).toBe(81);
  expect(page.store.setting("tui.item.split")).toBeNull();

  // Narrowing below 150 columns with the button down does the same, and widening back does not
  // hand the drag the mouse never ended back to the divider.
  page.app.input("\x1b[<0;82;10M");
  page.app.resize(140, 24);
  page.text();
  page.app.resize(160, 24);
  page.text();
  page.app.input("\x1b[<32;68;10M");
  expect(panesOf(page).divider).toBe(81);
  expect(page.store.setting("tui.item.split")).toBeNull();
});

test("the mouse is the terminal's only while the two panes show", () => {
  const page = show({ columns: 160 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());
  page.text();
  expect(page.mouse).toEqual([true]);

  // Below 150 columns there is no split to drag, and quitting gives the mouse back once.
  page.app.resize(120, 30);
  page.text();
  expect(page.mouse).toEqual([true, false]);
  page.stop();
  expect(page.mouse).toEqual([true, false]);
});

test("a page that never had the panes never asks for the mouse", () => {
  const page = show({ columns: 120 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());
  page.text();

  // The panes' keys do nothing on one pane, and the mouse stays the terminal's own.
  page.app.press(">");
  expect(page.store.setting("tui.item.split")).toBeNull();
  page.stop();
  expect(page.mouse).toEqual([]);
});

/** The Diff's two boxes on the `Files` row: where the tree starts, and the column its edge is in. */
const treeBox = (page: Page): { left: number; edge: number } => {
  const row = page.screen().find((line) => line.includes("Files")) ?? "";
  const borders = [...row].flatMap((cell, at) => (cell === "┃" || cell === "│" ? [at] : []));
  return { left: borders[0] ?? 0, edge: borders[1] ?? 0 };
};

test("the mouse is the terminal's while the Diff draws its tree, and no longer", () => {
  const page = show({ columns: 160 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());
  page.text();
  // The two panes take it first.
  expect(page.mouse).toEqual([true]);

  // The Diff's tree has an edge to drag, so the mouse stays while it shows.
  page.app.press("3");
  page.text();
  expect(page.mouse).toEqual([true]);
  page.app.press("t");
  page.text();
  expect(page.mouse).toEqual([true, false]);
  page.app.press("t");
  page.text();
  expect(page.mouse).toEqual([true, false, true]);

  // The Overview's panes take it again, and quitting gives it back once.
  page.app.press("1");
  page.text();
  expect(page.mouse).toEqual([true, false, true]);
  page.stop();
  expect(page.mouse).toEqual([true, false, true, false]);
});

test("a drag on the Diff's edge moves its tree, and the store keeps the width", () => {
  const page = show({ columns: 160 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());
  page.text();
  page.app.press("3");
  page.text();

  const start = treeBox(page);
  // The left button goes down on the tree's own last column: the edge is the mouse's until it lets go.
  page.app.input(`\x1b[<0;${start.edge + 1};10M`);
  page.app.input(`\x1b[<32;${start.edge + 5};10M`);
  expect(treeBox(page).edge).toBe(start.edge + 4);

  // Letting go ends the drag, and the store keeps the columns the tree came to.
  page.app.input(`\x1b[<0;${start.edge + 5};10m`);
  const width = start.edge + 4 - start.left + 1;
  expect(page.store.setting("tui.diff.treeWidth")).toBe(String(width));

  // Leaving the tab ends the drag: a drag with no fresh press on the edge moves nothing.
  page.app.input(`\x1b[<0;${start.edge + 5};10M`);
  page.app.press("1");
  page.text();
  page.app.press("3");
  page.text();
  page.app.input(`\x1b[<32;${start.edge + 15};10M`);
  expect(treeBox(page).edge).toBe(start.edge + 4);
  page.app.input(`\x1b[<0;${start.edge + 15};10m`);
  expect(page.store.setting("tui.diff.treeWidth")).toBe(String(width));
});

test("2 and tab move the focus between the panes, and j scrolls only the focused one", () => {
  const page = show({ columns: 160, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { body: longBody() }), { comments: notes(30) }));
  page.text();

  page.app.press("2");
  // The History title takes the accent tone and the Overview's is dimmed.
  const { titles, divider } = panesOf(page);
  const line = page.screen()[titles]!;
  expect(page.app.cell(line.indexOf("2 History"), titles).fg).toBe(defaultTheme.primary.fg ?? "default");
  expect(page.app.cell(line.indexOf("1 Overview"), titles).dim).toBe(true);
  expect(divider).toBeGreaterThan(0);

  // `j` takes the History's cursor down, and leaves the Overview where it stood.
  expect(bandOf(page)).toContain("user01");
  page.app.press("j");
  expect(bandOf(page)).toContain("user02");
  expect(scrolledTo(page)).toBe("");

  // `tab` hands the keys back to the Overview: `j` scrolls it, and the History's cursor stays.
  page.app.press("tab");
  page.app.press("j");
  expect(scrolledTo(page)).toBe("↑ 1 more line");
  expect(bandOf(page)).toContain("user02");
});

test("an Issue at 160 columns gets the two panes and no Diff tab", () => {
  const page = show({ columns: 160, number: 12 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 12, detail(issue("acme/busy", 12, { body: "Body of 12" }), { comments: notes(3) }));

  const lines = page.screen();
  const { titles, divider } = panesOf(page);
  expect(lines[titles]).toContain("2 History");
  expect(lines[titles]).not.toContain("Diff");
  expect(divider).toBeGreaterThan(0);
  expect(page.text()).toContain("Body of 12");
  expect(page.text()).toContain("newest first");
  expect(page.text()).toContain("user01");
});

test("a resize below 150 columns with the History focused shows the History tab", () => {
  const page = show({ columns: 160 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { body: "Body of 7" }), { comments: notes(3) }));

  page.app.press("2");
  expect(page.text()).toContain("Body of 7");
  expect(page.text()).toContain("newest first");

  page.app.resize(120, 30);
  const lines = page.screen();
  const tabs = lines.findIndex((line) => line.includes("1 Overview"));
  expect(lines[tabs]).toContain("3 Diff");
  expect(page.text()).toContain("newest first");
  expect(page.text()).not.toContain("Body of 7");
  expect(page.text()).toContain("enter fold");
});

test("`?` names the tab and groups the page's keys, and lists every key the page answers, at 80 and at 160 columns", () => {
  for (const columns of [80, 160]) {
    const page = show({ columns, rows: 60 });
    page.store.track("acme/busy");
    page.store.putItem("acme/busy", 7, withFiles());
    page.text();

    // The Overview: the tabs and the split, then the keys the body and its links answer.
    page.app.press("?");
    const overview = page.text();
    expect(overview).toContain("Keys on the Overview");
    expect(overview).toContain("? or esc close");
    expect(overview).toContain("Help: ? or esc close");
    for (const name of ["Everywhere", "Item page"]) expect(overview).toContain(name);
    for (const key of ["j k, ↑ ↓", "d u, ctrl-d ctrl-u", "gg / G", "/", "R", "?", "q h esc", "ctrl-c", "1 2 3", "go gh gd", "L", "U", "a", "tab", "< > =", "p", "o", "y"]) {
      expect(overview).toContain(key);
    }
    // `tab` cycles the tabs and, with the two panes drawn, goes between them: the keymap's one
    // meaning, told once.
    expect(overview).toContain("cycle tabs; at 150 columns or wider, switch panes");
    expect(overview.match(/cycle tabs/g)).toHaveLength(1);
    page.app.press("?");

    // The History: its own entry list words the movement, and owns the keys the entries answer.
    page.app.press("2");
    page.app.press("?");
    const history = page.text();
    expect(history).toContain("Keys on the History");
    for (const name of ["Everywhere", "Item page", "History"]) expect(history).toContain(name);
    for (const key of ["j k, ↑ ↓", "d u, ctrl-d ctrl-u", "gg / G", "/", "R", "?", "q esc", "ctrl-c", "1 2 3", "go gh gd", "L", "U", "a", "tab", "< > =", "p", "enter, h l", "gd", "o / y"]) {
      expect(history).toContain(key);
    }
    expect(history).toContain("cycle tabs; at 150 columns or wider, switch panes");
    expect(history.match(/cycle tabs/g)).toHaveLength(1);
    page.app.press("?");

    // The Diff: every key the Diff answers, under the sections the keymap gives them.
    page.app.press("3");
    page.app.press("?");
    const diff = page.text();
    expect(diff).toContain("Keys on the Diff");
    for (const name of ["Everywhere", "Item page", "Diff", "Diff, tree focused", "Diff, diff focused"]) {
      expect(diff).toContain(name);
    }
    for (const key of ["j k, ↑ ↓", "d u, ctrl-d ctrl-u", "gg / G", "/", "R", "?", "q esc", "ctrl-c", "1 2 3", "go gh gd", "L", "U", "a", "tab", "] / [", "} / {", "space", "t", "< > =", "s", "w", "o / y", "enter, l", "h", "h l", "0"]) {
      expect(diff).toContain(key);
    }
  }
});

test("on an Item GitHub says is not there, ? shows only the keys that work, as its footer does", async () => {
  const missing = show({ repo: "acme/busy", number: 999, columns: 140, rows: 30 });
  missing.store.track("acme/busy");
  missing.screen();
  await flush();

  missing.app.press("?");

  const box = missing.text();
  expect(box).toContain("R");
  expect(box).toContain("reload this Item from GitHub");
  expect(box).toContain("q h esc");
  // Nothing the page needs a body or a tab strip for: no tabs, no split, no Links list.
  expect(box).not.toContain("1 2 3");
  expect(box).not.toContain("narrow, widen or reset the split");
  expect(box).not.toContain("the Links list");
  expect(box).not.toContain("scroll the body");
});

test("at 120 columns a commit's subject draws up to its author's column, whole", () => {
  const page = show({ columns: 120, rows: 40 });
  page.store.track("acme/busy");
  // A subject longer than the prose measure: a commit row is one line, not a comment body.
  const subject = "fix(fs-forge-cli): read multiple args greedily and trust an explicit --file";
  page.store.putItem("acme/busy", 7, withHistory({ commits: [{ ...commit(HEAD), headline: subject, committedDate: ago(2 * HOUR) }] }));

  page.app.press("2");
  const lines = page.screen();
  const row = lines.findIndex((line) => line.includes("fix(fs-forge-cli)"));

  // 85 columns of sha and subject: past the 80 the prose caps at, short of the author's column.
  expect(lines[row]).toContain(subject);
  expect(lines[row]!.trimEnd()).toEndWith("owner · 2h ago");
});
