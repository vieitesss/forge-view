import { expect, test } from "bun:test";
import { createTestApp } from "tui";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import type { BranchUpdateResult, ChangedFile, CheckRun, Commit, FullItem, Item, ItemDetail, Link, ListedPR, RepoItems } from "../github/index.ts";
import { openStore } from "../store/index.ts";
import type { Store } from "../store/index.ts";
import { screenStack } from "./app.ts";
import { homeScreen } from "./home.ts";
import { NF, TONE } from "./icons.ts";
import { FOCUS_BG } from "./item-list.ts";
import { itemScreen } from "./item-view.ts";
import type { Screen } from "./screen.ts";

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
    help: () => [],
  };
  const stack = screenStack(home, { quit: () => {}, clock });
  const app = createTestApp({ columns: options.columns ?? 120, rows: options.rows ?? 30, view: stack.view, keys: stack.key });
  redraw = () => app.frame.redraw();
  app.press("enter");
  const settle = (): string[] => {
    app.frame.redraw();
    app.settle();
    return app.screen();
  };
  return { app, store, refreshed, opened, updates, screen: () => settle(), text: () => settle().join("\n") };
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
  expect(page.text()).toContain("tui-history draws this tab");
  page.app.press("1");
  expect(page.text()).toContain("Body of 7");
  page.app.press("3");
  expect(page.text()).toContain("same line");
  page.app.press("1");

  page.app.press("g");
  page.app.press("h");
  expect(page.text()).toContain("tui-history draws this tab");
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
  expect(page.text()).toContain("tui-history draws this tab");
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
  expect(issuePage.text()).toContain("tui-history draws this tab");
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

  // The tabs row says how far the body has scrolled.
  expect(page.text()).toMatch(/lines 1–\d+ of \d+/);
});

/** A PR with two Links of its own and one pointing at it: three rows in two groups. */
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
    },
    clock: fakeClock(),
    open: () => {},
    redraw: () => redraw(),
    // The Item page the app builds once, from what only it holds: Home just pushes it.
    item: () => ({ breadcrumb: () => [], draw: () => null, key: () => false, hints: () => "", help: () => [] }),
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
  return page.app.cell(lines[y]!.indexOf(ref), y).bg === FOCUS_BG;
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

test("Home's Preview and the Item page count a Link recorded on both sides once", () => {
  const store = openStore(":memory:", fakeClock());
  const page = show({ number: 12, store });
  store.track("acme/busy");
  // Issue #12 mentions PR #40, and PR #40 closes #12: one Link, recorded on both sides.
  const mentions = [link(40, "mention")];
  store.putRepo("acme/busy", repoListing([issue("acme/busy", 12, { title: "Pin me", links: mentions })]));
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

test("at 40x10 the Links list still shows the focused Link", () => {
  const page = show({ columns: 40, rows: 10 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { links: [link(12, "closing")] })));

  page.app.press("L");

  expect(page.text()).toContain("acme/busy#12");
});

test("at 40 columns the tab strip keeps its labels", () => {
  const page = show({ columns: 40, rows: 12 });
  page.store.track("acme/busy");
  const body = Array.from({ length: 20 }, (_, i) => `Line ${i + 1} of the body.`).join("\n\n");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { body })));

  const tabs = page.screen().find((line) => line.includes("1 Overview"));

  // `lines A–B of N` has no room after the last tab, so it is not drawn over them.
  expect(tabs).toBeDefined();
  expect(tabs).toContain("2 History");
  expect(tabs).toContain("3 Diff");
  expect(page.text()).not.toContain("lines 1–");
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

test("U does nothing when the PR is not behind its base", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7), { merge: { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: true } }));

  page.app.press("U");

  expect(page.screen().at(-1)).not.toContain("Update branch?");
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
  expect(page.app.cell(line.indexOf(NF.sync), y).fg).not.toBe(TONE.muted);

  const clashing = show();
  clashing.store.track("acme/busy");
  clashing.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7), { merge: { mergeable: "CONFLICTING", status: "DIRTY", viewerCanUpdateBranch: false } }));

  const clash = clashing.screen();
  const at = clash.findIndex((row) => row.includes("conflicts with base"));

  expect(clash[at]).toContain(`${NF.alert} conflicts with base`);
  expect(clashing.app.cell(clash[at]!.indexOf(NF.alert), at).fg).toBe(TONE.bad);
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

test("a PR Link's row carries the three flag slots, and an empty slot keeps its width", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putRepo("acme/busy", {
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
  const prRow = lines.find((line) => line.includes("acme/busy#30"))!;
  const issueRow = lines.find((line) => line.includes("acme/busy#31"))!;

  expect(prRow).toContain(`${NF.changes} ${NF.dot} ${NF.copilot}`);
  // The slots sit in one column, so both titles start in the same one.
  expect(prRow.indexOf("PR 30")).toBe(issueRow.indexOf("An issue it mentions"));
});

test("the footer lists the tabs the Item has, its Links count, and U only where it writes", () => {
  const issuePage = show({ number: 12 });
  issuePage.store.track("acme/busy");
  issuePage.store.putItem("acme/busy", 12, detail(issue("acme/busy", 12, { links: [link(30, "mention")] })));

  const issueFooter = issuePage.screen().find((line) => line.includes(" tabs ·"))!;

  expect(issueFooter).toContain("1/2 tabs · j k scroll · L Links (1)");
  expect(issueFooter).not.toContain("U update branch");

  const behindPage = show();
  behindPage.store.track("acme/busy");
  behindPage.store.putItem("acme/busy", 7, behind("acme/busy", 7));
  expect(behindPage.screen().find((line) => line.includes(" tabs ·"))).toContain("1/2/3 tabs · j k scroll · L Links (0) · U update branch");

  const upToDate = show();
  upToDate.store.track("acme/busy");
  upToDate.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7), { merge: { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: true } }));
  expect(upToDate.screen().find((line) => line.includes(" tabs ·"))).not.toContain("U update branch");
});

test("the default footer ends with the keys every screen answers, after the page's own", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7)));

  expect(page.screen().at(-1)?.trimEnd()).toBe("1/2/3 tabs · j k scroll · L Links (0) · o open · y copy · R reload · ? help · q back");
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
  expect(text).not.toContain("draws this tab");
});

test("the Diff tab says the Diff's keys in the footer and in ?", () => {
  const page = show({ columns: 200, rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  const footer = page.screen().find((line) => line.includes("tab focus"))!;
  expect(footer).toContain("j k move");
  expect(footer).toContain("space fold");
  expect(footer).toContain("w wrap");
  expect(footer).not.toContain("1/2/3 tabs");

  page.app.press("?");
  const help = page.text();
  expect(help).toContain("focus tree / diff");
  expect(help).toContain("Split / Stacked (remembered)");
  // The keys the page keeps on every tab are listed under the Diff's own.
  expect(help).toContain("the Links list");

  page.app.press("?");
  page.app.press("1");
  page.app.press("?");
  expect(page.text()).not.toContain("focus tree / diff");
  expect(page.text()).toContain("scroll the body");
});

// The whole screen, so a layout change shows in the diff as the screen it draws (as in home.test.ts).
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
      1 Overview    2 History    3 Diff                                                                      lines 1–3 of 3
     Why

     Because it is broken.




















    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    1/2/3 tabs · j k scroll · L Links (1) · U update branch · o open · y copy · R reload · ? help · q back"
  `);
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
     ┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓ ┌────────────────────────────────────────────────────────────────────────────────┐
     ┃Files                       +3 −3┃ │▽ src/app auth.ts                                                          +1 −1│
     ┃▽ src/                           ┃ │@@ -1,3 +1,4 @@                                                                 │
     ┃    app auth.ts             +1 −1┃ │   1   1  same line                                                             │
     ┃    other.ts                +1 −1┃ │   2     -old line                                                              │
     ┃  pnpm-lock.yaml            +1 −1┃ │       2 +new line                                                              │
     ┃                                 ┃ │       3 +extra line                                                            │
     ┃                                 ┃ │       4 +word0 word1 word2 word3 word4 word5 word6 word7 word8 word9 word10 wo»│
     ┃                                 ┃ │▽ src/other.ts                                                             +1 −1│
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
     ┃                                 ┃ │  11  11  line 11                                                               │
     ┃                                 ┃ │  12  12  line 12                                                               │
     ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛ └────────────────────────────────────────────────────────────────────────────────┘
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k move · d u page · g g G ends · tab focus · h l scroll · 0 first col · space fold · ] [ file · } { hunk · t tree · s…"
  `);
});
