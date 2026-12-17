import { afterEach, expect, test } from "bun:test";
import { createTestApp, defaultTheme } from "tui";

import { fakeClock, type FakeClock } from "../fake-clock.ts";
import { ago, DAY, fullIssue, fullPR, HOUR, MINUTE } from "../fixtures.ts";
import type { BranchUpdateResult, ChangedFile, CheckRun, Comment, FullItem, GhTransport, Item, ItemDetail, Link, ListedPR, RepoItems, ReviewThread } from "../github/index.ts";
import { createNote, reply, resolveNote, type NewNote, type Note } from "../notes.ts";
import { pullRequestSubject } from "../repo-id.ts";
import { openStore } from "../store/index.ts";
import type { Store } from "../store/index.ts";
import { createNoticeSlot, screenStack } from "./app.ts";
import { bordersOf } from "./borders-testing.ts";
import { NOTICE_MS } from "./chrome.ts";
import { commit, HEAD, proseWork, said, sketchHistory } from "./history-testing.ts";
import { homeScreen } from "./home.ts";
import { NF } from "./icons.ts";
import { LIGHT, palette, usePalette } from "./palette.ts";
import { ITEM_HISTORY_SETTING, itemScreen } from "./item-view.ts";
import type { Screen } from "./screen.ts";

/** Each test draws in the light scheme, whatever one it switched to. */
afterEach(() => usePalette(LIGHT));

/** Lets the promises a write or a reload leaves behind run to their end. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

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

const check = (name: string, conclusion: string | null): CheckRun => ({
  name,
  status: conclusion === null ? "IN_PROGRESS" : "COMPLETED",
  conclusion,
  url: null,
});

const link = (number: number, kind: Link["kind"]): Link => ({ repo: "acme/busy", number, kind });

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
  detail(fullPR("acme/busy", 7), { files: FILES, commits: [commit(HEAD)], ...extra });

/** A PR behind its base: the one state `U` writes from. */
const behind = (repo: string, number: number): ItemDetail =>
  detail(fullPR(repo, number), { merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: true } });

/** An open PR as its repository's listing carries it: the fields a row's flag slots read. */
const listed = (repo: string, number: number, extra: Partial<ListedPR> = {}): ListedPR => ({
  ...fullPR(repo, number),
  checks: null,
  reviewDecision: null,
  copilot: null,
  inFlight: false,
  ...extra,
});

interface Page {
  app: ReturnType<typeof createTestApp>;
  store: Store;
  /** The page's clock, for a test that reads what a notice's time is up. */
  clock: FakeClock;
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
    /** GitHub's transport for a commit's changed files: the page hands it to `commitFiles`. */
    githubTransport?: GhTransport;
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
  const notices = createNoticeSlot();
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
    emitNotice: notices.emit,
    githubTransport:
      options.githubTransport ??
      (async () => ({ status: 404, body: "", stderr: "no transport", headers: {} })),
    updateBranch:
      options.updateBranch ??
      (async (at, n) => {
        updates.push(`${at}#${n}`);
        return { status: "updated" };
      }),
  }, repo, number);
  // Home under the page, as the real Home names itself: `enter` puts the Item on the stack, and the
  // breadcrumb shows both.
  const home: Screen = {
    breadcrumb: () => ["Home"],
    draw: () => null,
    key: () => ({ kind: "push", screen: page }),
    hints: () => "",
    encode: () => ({ stack: { s: "home" }, panes: [] }),
    helpTitle: () => "",
    help: () => [],
  };
  const mouse: boolean[] = [];
  const stack = screenStack(home, { quit: () => {}, clock, mouse: (on) => mouse.push(on), notices });
  const app = createTestApp({ columns: options.columns ?? 120, rows: options.rows ?? 30, view: stack.view, keys: stack.key });
  redraw = () => app.frame.redraw();
  app.press("enter");
  const settle = (): string[] => {
    app.frame.redraw();
    app.settle();
    return app.screen();
  };
  return { app, store, clock, refreshed, opened, updates, mouse, stop: () => stack.stop(), screen: () => settle(), text: () => settle().join("\n") };
};

/** Whether the pane titled `title` draws the heavy border that says it holds the keys. */
const holdsKeys = (page: Page, title: string): boolean =>
  page.screen().some((line, y) => {
    const at = line.indexOf(title);
    if (at < 0) return false;
    if (line.slice(Math.max(0, at - 2), at).includes("┏")) return true;
    return line.includes("┏") && page.app.cell(at, y).bg === palette().focusBg;
  });

test("a PR's page draws the header, its tabs and its body", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    7,
    detail(fullPR("acme/busy", 7, { title: "Fix the thing", body: "# Why\n\nBecause it is broken.", links: [link(12, "closing"), link(20, "mention")] }), {
      reviewDecision: "CHANGES_REQUESTED",
      copilot: { verdict: "blue", pending: false },
      checks: [check("unit", "FAILURE"), check("lint", "SUCCESS"), check("e2e", "SUCCESS"), check("docs", "SUCCESS")],
      merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: true },
    }),
  );

  const text = page.text();

  expect(text).toContain("Home › acme/busy#7");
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

test("a body drawn in a pane narrower than the renderer's floor keeps every character", () => {
  // tui's Markdown lays no line narrower than four columns: asked for a three-column pane it still gave
  // four, and the Overview's edge ate the last character of each row — the code block's first row read
  // `  co` in a three-column pane, and the `n` it lost was gone from the page.
  const body = ["Before the block.", "", "```ts", "const a = 1;", "```"].join("\n");
  for (let columns = 3; columns <= 10; columns += 1) {
    const page = show({ columns, rows: 200 });
    page.store.track("acme/busy");
    page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body })));
    // The page's own columns, its box's border cells aside: a row of the pane the body draws in is the
    // one between them, and at the widths no box holds a cell the page draws the body as it stands.
    const shown = page
      .screen()
      .join("")
      .replace(/[\s↳│┃┌┐└┘┏┓┗┛─━]+/gu, "");
    expect(shown, `${columns} columns`).toContain("Beforetheblock.");
    expect(shown, `${columns} columns`).toContain("consta=1;");
  }
});

test("the bar names the repository the Item is in, as the bar's own example does", () => {
  const page = show({ number: 34 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 34, detail(fullIssue("acme/busy", 34, { title: "Pin me" })));

  // Home names no repository, so the page names its own in the same crumb: `Home › #34` would not
  // say where it is.
  expect(page.screen()[0]).toContain("Home › acme/busy#34");
});

test("the corner says when the page was fetched, and the Item's own line when it changed on GitHub", async () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7)));

  // The page's own reload lands, so the corner ages the listing instead of saying it is reloading.
  page.screen();
  await flush();
  const lines = page.screen();

  expect(lines[0]).toContain("fetched just now");
  expect(lines[0]).not.toContain("updated");
  expect(lines.join("\n")).toContain("owner · updated 6m ago");
});

test("at 200 columns the same page draws inside the frame", () => {
  const page = show({ columns: 200, rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: "# Why\n\nBecause it is broken." })));

  const lines = page.screen();

  for (const line of lines) expect([...line].length).toBeLessThanOrEqual(200);
  expect(lines[0]).toContain("Home › acme/busy#7");
  expect(page.text()).toContain("Because it is broken.");
});

test("an Issue's page carries no PR health and no Diff tab", () => {
  const page = show({ number: 12 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { title: "Pin me" })));

  const text = page.text();

  expect(text).toContain("Home › acme/busy#12");
  expect(text).toContain(`${NF.issueOpened} open`);
  expect(text).toContain("Pin me");
  expect(text).not.toContain("3 Diff");
  expect(text).not.toContain("checks failing");

  page.app.press("3");
  page.app.press("4");
  page.app.press("g");
  page.app.press("f");
  expect(page.text()).not.toContain("tab focus");
  expect(page.text()).not.toContain("4 Files");
});

test("the page has no tab row: one blank row under the header, then the tabs in their own order", () => {
  const paged = (columns: number): Page => {
    const page = show({ columns, rows: 30 });
    page.store.track("acme/busy");
    page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files: FILES, commits: [commit(HEAD)] }));
    return page;
  };

  /** The tab titles the page draws under the header, in the order it draws them. */
  const tabsOf = (page: Page): string[] => {
    const lines = page.screen();
    const flags = lines.findIndex((line) => line.includes("review needed"));
    expect(flags).toBeGreaterThan(0);
    // Exactly one blank row under the header, and the row under it is a border of some kind: an open
    // pane's top edge, or the line a closed tab folds to.
    expect(lines[flags + 1]!.trim()).toBe("");
    expect(lines[flags + 2]!).toMatch(/^[ \u2500\u250f\u250c]/u);
    const found: string[] = [];
    for (const line of lines.slice(flags + 2, -1)) {
      for (const name of ["1 Overview", "2 History", "3 Diff"]) if (line.includes(name)) found.push(name);
    }
    return found;
  };

  // Below 150 columns each tab is titled exactly once, as folded lines around the open one.
  for (const columns of [120]) {
    const page = paged(columns);
    expect(tabsOf(page), `${columns} columns`).toEqual(["1 Overview", "2 History", "3 Diff"]);
    page.app.press("2");
    expect(tabsOf(page), `${columns} columns, the History open`).toEqual(["1 Overview", "2 History", "3 Diff"]);
    page.app.press("3");
    expect(tabsOf(page), `${columns} columns, the Diff open`).toEqual(["1 Overview", "2 History", "3 Diff"]);
  }

  // The number is the key that opens the tab, drawn bold on a folded line as on a pane's border, and
  // the words around it are not: a folded line is muted, and so is a pane that does not hold the keys.
  const narrow = paged(120);
  narrow.app.press("2");
  const lines = narrow.screen();
  const folded = lines.findIndex((line) => line.includes("1 Overview"));
  expect(narrow.app.cell(lines[folded]!.indexOf("1 Overview"), folded).bold).toBe(true);
  expect(narrow.app.cell(lines[folded]!.indexOf("Overview"), folded).bold).toBe(false);
  expect(narrow.app.cell(lines[folded]!.indexOf("Overview"), folded).dim).toBe(true);

  // At 150 columns or wider the title names the two right tabs on one line and the two left panes
  // on their own boxes: History on top, Files below.
  const wide = paged(200);
  const beside = wide.screen();
  const historyLine = beside.findIndex((line) => line.includes("2 History") && /[┌┏]/u.test(line));
  const filesLine = beside.findIndex((line, y) => y > historyLine && line.includes("4 Files") && /[┌┏]/u.test(line));
  expect(historyLine).toBeGreaterThan(0);
  expect(filesLine).toBeGreaterThan(historyLine);
  expect(beside[historyLine]).toContain("1 Overview · 3 Diff");
  expect(wide.app.cell(beside[historyLine]!.indexOf("History"), historyLine).bold).toBe(false);
  expect(wide.app.cell(beside[historyLine]!.indexOf("History"), historyLine).dim).toBe(true);
  expect(wide.app.cell(beside[historyLine]!.indexOf("Overview"), historyLine).bg).toBe(LIGHT.focusBg);
  expect(wide.app.cell(beside[historyLine]!.indexOf("3 Diff"), historyLine).bg).not.toBe(LIGHT.focusBg);
});

test("1, 2 and 3 switch tabs, and so do go, gh and gd", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  expect(page.text()).toContain("Body of 7");

  page.app.press("2");
  expect(page.text()).toContain("space fold");
  page.app.press("1");
  expect(page.text()).toContain("Body of 7");
  page.app.press("3");
  expect(page.text()).toContain("same line");
  page.app.press("1");

  page.app.press("g");
  page.app.press("h");
  expect(page.text()).toContain("space fold");
  page.app.press("g");
  page.app.press("d");
  expect(page.text()).toContain("same line");
  page.app.press("g");
  page.app.press("o");
  expect(page.text()).toContain("Body of 7");
});

test("the Files tree is numbered 4, and 4 or gf opens the Diff on it and reveals a hidden tree", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  expect(page.text()).not.toContain("4 Files");
  page.app.press("4");
  expect(page.text()).toContain("┏ 4 Files");
  expect(page.text()).toContain("3 Diff");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  expect(holdsKeys(page, "3 Diff")).toBe(false);

  // `F` hides the tree, remembering it; `4` or `gf` shows it again, focused and remembered.
  page.app.press("F");
  expect(page.text()).not.toContain("4 Files");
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

test("Tab walks History, Files and the right pane, and Shift+Tab walks them back", () => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: FILES, commits: [commit(HEAD)] }));
  page.text();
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

  // A hidden tree is skipped in both directions.
  page.app.press("F");
  page.app.press("tab");
  expect(holdsKeys(page, "2 History")).toBe(true);
  page.app.press("tab");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
  page.app.press("shift+tab");
  expect(holdsKeys(page, "2 History")).toBe(true);
  page.app.press("shift+tab");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
});

test("below 150 columns Tab and Shift+Tab walk the Diff and its Files tree", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
  page.app.press("tab");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  page.app.press("tab");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
  page.app.press("shift+tab");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  page.app.press("shift+tab");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
});

test("below 150 columns Tab outside the Diff does nothing: 1 to 4 and go/gh/gd/gf are the tab keys", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  // One pane is the page: `tab` on the Overview has no second pane to move the keys to, so it leaves
  // the Overview where it is.
  page.app.press("tab");
  expect(page.text()).toContain("Body of 7");
  page.app.press("tab");
  expect(page.text()).toContain("Body of 7");
  expect(page.text()).not.toContain("same line");

  // The numbers and the chords are the tabs' own keys.
  page.app.press("2");
  expect(page.text()).toContain("space fold");
  page.app.press("tab");
  expect(page.text()).toContain("space fold");
  page.app.press("g");
  page.app.press("o");
  expect(page.text()).toContain("Body of 7");
  page.app.press("g");
  page.app.press("h");
  expect(page.text()).toContain("space fold");
  page.app.press("3");
  expect(page.text()).toContain("same line");
  page.app.press("4");
  expect(page.text()).toContain("┏ 4 Files");
  page.app.press("1");
  page.app.press("g");
  page.app.press("f");
  expect(page.text()).toContain("┏ 4 Files");
});

test("at 150 columns or wider tab cycles the panes without switching the right pane", () => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { comments: notes(12) }));

  // The right pane holds the Overview and the keys from the start.
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  expect(page.text()).toContain("Body of 7");
  page.app.press("tab");
  expect(holdsKeys(page, "2 History")).toBe(true);
  expect(page.text()).toContain("Body of 7");
  page.app.press("tab");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  expect(page.text()).toContain("Body of 7");
  page.app.press("tab");
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  expect(page.text()).toContain("Body of 7");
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

/** A body long enough to scroll: one paragraph per line at the test app's width. */
const longBody = (): string => Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the body.`).join("\n\n");

/** Where the Overview says its body starts: `↑ 10 more lines`, or nothing there. */
const scrolledTo = (page: Page): string => page.text().match(/↑ \d+ more lines?/)?.at(0) ?? "";

/** A PR at `longBody`, with a Diff to visit: the page a tab switch is made from. */
const scrollable = (): Page => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() }), { files: FILES, commits: [commit(HEAD)] }));
  page.text();
  return page;
};

/** Takes the Overview ten lines down: its box's top border says `↑ 10 more lines`. */
const scrollOverview = (page: Page): void => {
  for (let i = 0; i < 10; i += 1) {
    page.app.press("j");
    page.text();
  }
};

test("the Overview marks how far it has scrolled the way the Preview does", () => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() })));

  // At the top nothing is above, and the rest of the body lies below what the pane shows.
  expect(page.text()).not.toContain("↑");
  expect(page.text()).toMatch(/↓ \d+ more lines/);

  // Ten of the body's 119 rows scrolled off the top.
  for (let i = 0; i < 10; i += 1) page.app.press("j");
  expect(page.text()).toContain("↑ 10 more lines");
  expect(page.text()).toContain("↓ 90 more lines");
  // The pane's nineteen rows carry the body's sixth to fifteenth lines, and the borders that carry the
  // words hide no line of the body.
  expect(page.text()).toContain("Line 6 of the body.");
  expect(page.text()).toContain("Line 15 of the body.");
  expect(page.text()).not.toContain("Line 5 of the body.");
  expect(page.text()).not.toContain("Line 16 of the body.");
});

test("the Overview counts one line in the singular, and marks nothing below its end", () => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() })));

  page.text();
  page.app.press("j");
  expect(page.text()).toMatch(/↑ 1 more line(?!s)/);

  page.app.press("G");
  expect(page.text()).toContain("↑ 100 more lines");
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

  // The ones below are in the box's bottom border, and the folded tabs stand under it.
  const bottom = screen.findIndex((line, y) => y > tabs && line.includes("┗"));
  expect(screen[bottom]).toContain("↓ 90 more lines");
  expect(screen[bottom + 1]).toContain("2 History");
});

test("the Overview keeps its scroll across a visit to the History tab", () => {
  const page = scrollable();
  scrollOverview(page);
  expect(scrolledTo(page)).toBe("↑ 10 more lines");

  page.app.press("2");
  expect(page.text()).toContain("space fold");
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
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() }), { files: FILES, commits: [commit(HEAD)] }));
  page.text();
  page.app.press("1");

  expect(scrolledTo(page)).toBe("↑ 10 more lines");
  expect(page.text()).not.toContain("Line 1 of the body.");
});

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

test("the Links list sits over the body pane, below the header and the tabs", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    7,
    detail(fullPR("acme/busy", 7, { links: [link(12, "mention")] }), { checks: [check("unit", "FAILURE")] }),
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

  // The page above the box stays drawn: the tabs folded to their lines, then the Diff's own box, the
  // border row the box's top border stands under.
  expect(lines[top - 3]).toContain("1 Overview");
  expect(lines[top - 2]).toContain("2 History");
  expect(lines[top - 1]).toContain("3 Diff");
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

test("at 40 columns the folded tabs keep their labels", () => {
  const page = show({ columns: 40, rows: 12 });
  page.store.track("acme/busy");
  const body = Array.from({ length: 20 }, (_, i) => `Line ${i + 1} of the body.`).join("\n\n");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body })));

  const lines = page.screen();
  const open = lines.findIndex((line) => line.includes("1 Overview"));

  // The open tab takes the rows, and the ones folded around it keep their labels whole: how far the
  // body has scrolled rides in the open box's own borders, never on a tab's line.
  expect(open).toBeGreaterThan(0);
  expect(lines.join("\n")).toContain("2 History");
  expect(lines.join("\n")).toContain("3 Diff");
  expect(lines[open]).not.toContain("more line");
  expect(page.text()).not.toMatch(/lines \d+–\d+ of \d+/);
});

test("U asks in the footer, and y updates the branch in a popup", async () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, behind("acme/busy", 7));

  expect(page.text()).not.toContain("Update branch?");

  page.app.press("U");
  expect(page.screen().at(-1)).toContain("Update branch? y/n");

  page.app.press("y");
  await flush();

  expect(page.updates).toEqual(["acme/busy#7"]);
  const lines = page.screen();
  expect(lines.at(-1)).not.toContain("Branch updated");
  expect(lines.at(-1)).toContain("1/2/3/4 tabs");
  const top = lines.findIndex((line) => line.includes("Notice"));
  expect(lines[top]).toContain("╭  Notice  ");
  expect(lines[top + 1]).toContain("Branch updated");
});

test("one popup shows at a time: a newer notice replaces y's Copied popup", async () => {
  let land: (result: BranchUpdateResult) => void = () => {};
  const page = show({
    updateBranch: () =>
      new Promise((resolve) => {
        land = resolve;
      }),
  });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, behind("acme/busy", 7));
  page.app.press("U");
  page.app.press("y");
  page.app.press("y");
  expect(page.text()).toContain("Copied");

  page.clock.advance(500);
  land({ status: "updated" });
  await flush();

  const text = page.text();
  expect(text).toContain("╭  Notice  ");
  expect(text).toContain("Branch updated");
  expect(text).not.toContain("Copied");
});

test("a notice leaves the popup on its own once its time is up, with no key pressed", async () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, behind("acme/busy", 7));

  page.app.press("U");
  page.app.press("y");
  await flush();
  expect(page.text()).toContain("Branch updated");
  expect(page.screen().at(-1)).not.toContain("Branch updated");

  // Where the deadline falls is chrome.ts's rule: here the screen just reads it on a draw, and the
  // frame past it drops the sentence and has the page's keys back, with no key pressed.
  page.clock.advance(NOTICE_MS * 2);
  expect(page.text()).not.toContain("Branch updated");
  expect(page.screen().at(-1)).toContain("1/2/3/4 tabs");
});

test("any other key cancels U's question", async () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, behind("acme/busy", 7));

  page.app.press("U");
  page.app.press("n");
  await flush();

  expect(page.updates).toEqual([]);
  expect(page.screen().at(-1)).toContain("1/2/3/4 tabs");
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
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { merge: { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: true } }));

  page.app.press("U");

  // No question, because there is nothing to write, and no silence either: the popup says it.
  expect(page.screen().at(-1)).not.toContain("Update branch?");
  expect(page.screen().at(-1)).not.toContain("branch is up to date with its base");
  expect(page.text()).toContain("╭  Error  ");
  expect(page.text()).toContain("branch is up to date with its base");
  expect(page.updates).toEqual([]);
});

test("U says a merged PR is merged, rather than that its branch is up to date", () => {
  const page = show();
  page.store.track("acme/busy");
  // A merged PR is behind its base by definition: there is no open branch left to write.
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { state: "MERGED" }), { merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: true } }));

  page.app.press("U");

  const text = page.text();
  expect(text).toContain("Error");
  expect(text).toContain("pull request is merged");
  expect(text).not.toContain("up to date");
  expect(page.screen().at(-1)).not.toContain("pull request is merged");
  expect(page.updates).toEqual([]);
});

test("U says a closed PR is closed, rather than that its branch is up to date", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { state: "CLOSED" }), { merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: true } }));

  page.app.press("U");

  const text = page.text();
  expect(text).toContain("Error");
  expect(text).toContain("pull request is closed");
  expect(text).not.toContain("up to date");
  expect(page.screen().at(-1)).not.toContain("pull request is closed");
  expect(page.updates).toEqual([]);
});

test("U says the viewer cannot update a branch GitHub gives it no right to write", () => {
  const page = show();
  page.store.track("acme/busy");
  // Behind its base, so the branch does need catching up: the reason it is not written is who asks.
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: false } }));

  page.app.press("U");

  const text = page.text();
  expect(text).toContain("Error");
  expect(text).toContain("you cannot update this branch");
  expect(text).not.toContain("up to date");
  expect(page.screen().at(-1)).not.toContain("you cannot update this branch");
  expect(page.updates).toEqual([]);
});

test("U before the merge state has loaded says so, rather than that the branch is up to date", () => {
  const page = show();
  page.store.track("acme/busy");
  // A detail cached before the merge state was fetched has none: nothing says where the branch is.
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7)));

  page.app.press("U");

  const text = page.text();
  expect(text).toContain("Error");
  expect(text).toContain("merge state not loaded yet");
  expect(text).not.toContain("up to date");
  expect(page.screen().at(-1)).not.toContain("merge state not loaded yet");
  expect(page.updates).toEqual([]);
});

test("U says a conflicting branch conflicts, and an Issue has no branch at all", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { merge: { mergeable: "CONFLICTING", status: "DIRTY", viewerCanUpdateBranch: true } }));

  page.app.press("U");

  expect(page.text()).toContain("the branch conflicts with its base");
  expect(page.screen().at(-1)).not.toContain("the branch conflicts with its base");

  // An Issue has no head branch, so `U` has nothing to name: the popup says what it would need.
  const issuePage = show({ number: 9 });
  issuePage.store.track("acme/busy");
  issuePage.store.putItem("acme/busy", 9, detail(fullIssue("acme/busy", 9)));

  issuePage.app.press("U");

  expect(issuePage.text()).toContain("only a pull request has a branch");
  expect(issuePage.screen().at(-1)).not.toContain("only a pull request has a branch");
});

test("an error notice from the page wraps at a narrow width", () => {
  const page = show({ columns: 32, rows: 18 });
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    7,
    detail(fullPR("acme/busy", 7), { merge: { mergeable: "CONFLICTING", status: "DIRTY", viewerCanUpdateBranch: true } }),
  );

  page.app.press("U");

  const lines = page.screen();
  const top = lines.findIndex((line) => line.includes("╭  Error  "));
  const bottom = lines.findIndex((line, y) => y > top && line.includes("╰"));
  const inside = lines.slice(top + 1, bottom).join("\n");
  expect(top).toBeGreaterThan(-1);
  expect(bottom - top).toBeGreaterThan(2);
  expect(inside).toContain("the branch conflicts");
  expect(inside).toContain("its base");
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
  expect(lines[0]).not.toContain("fetched");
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
  expect(overview).toContain("Home › acme/busy#7");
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

  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { title: "Fix the thing", body })));

  expect(tabsLine(page.text())).toBe(scrolled);
  expect(page.text()).not.toContain("Line 1 of the body.");
});

test("a tab the owner picked before the detail lands stays the tab on screen", async () => {
  const page = show();
  page.store.track("acme/busy");
  await page.store.putRepo("acme/busy", listedPage("# Why\n\nBecause it is broken."));

  page.app.press("2");
  expect(waiting(page.text())).toHaveLength(1);

  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { title: "Fix the thing", body: "# Why\n\nBecause it is broken." }), { commits: [commit(HEAD)] }));

  const history = page.text();
  expect(waiting(history)).toEqual([]);
  expect(history).toContain("2 History · 1");
  expect(history).not.toContain("Because it is broken.");
});

test("the History tab's label counts the threads nested under their reviews", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  // The commit, the comment, the review, the thread it started, and the thread no review claims.
  expect(page.text()).toContain("2 History · 5");
});

test("o opens the Item on GitHub and y copies its link", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7)));

  page.app.press("o");
  page.app.press("y");

  expect(page.opened).toEqual(["https://github.com/acme/busy/pull/7"]);
  expect(page.app.copied()).toEqual(["https://github.com/acme/busy/pull/7"]);
});

test("p pins the Issue and unpins it again", () => {
  const page = show({ number: 12 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12)));

  page.app.press("p");
  expect(page.store.pins()).toEqual([{ repo: "acme/busy", number: 12 }]);

  page.app.press("p");
  expect(page.store.pins()).toEqual([]);
});

test("R reloads this Item, forced, and its repository listing", async () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7)));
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
  clashing.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { merge: { mergeable: "CONFLICTING", status: "DIRTY", viewerCanUpdateBranch: false } }));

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
    detail(fullIssue("acme/busy", 12, { title: "Pin me", links: [{ repo: "acme/busy", number: 280, kind: "parent" }, link(30, "mention")] })),
  );
  page.store.pin("acme/busy", 12);

  expect(page.text()).toContain("sub-issue of #280 · pinned on Home · 2 Links");

  // An Issue under nothing and pinned nowhere says so by leaving both parts out.
  const plain = show({ number: 12 });
  plain.store.track("acme/busy");
  plain.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12)));

  expect(plain.text()).not.toContain("sub-issue of");
  expect(plain.text()).not.toContain("pinned on Home");
});

test("the footer lists the tabs the Item has, its Links count, and U only where it writes", () => {
  const issuePage = show({ number: 12 });
  issuePage.store.track("acme/busy");
  issuePage.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { links: [link(30, "mention")] })));

  const issueFooter = issuePage.screen().find((line) => line.includes(" tabs ·"))!;

  expect(issueFooter).toContain("1/2 tabs · j k scroll · w wrap · L Links (1)");
  expect(issueFooter).not.toContain("U update branch");

  const behindPage = show();
  behindPage.store.track("acme/busy");
  behindPage.store.putItem("acme/busy", 7, behind("acme/busy", 7));
  expect(behindPage.screen().find((line) => line.includes(" tabs ·"))).toContain("1/2/3/4 tabs · j k scroll · w wrap · L Links (0) · U update branch");

  const upToDate = show();
  upToDate.store.track("acme/busy");
  upToDate.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { merge: { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: true } }));
  expect(upToDate.screen().find((line) => line.includes(" tabs ·"))).not.toContain("U update branch");
});

test("the default footer is the page's keys and the ones every screen answers", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7)));

  expect(page.screen().at(-1)?.trimEnd()).toBe(
    "1/2/3/4 tabs · j k scroll · w wrap · L Links (0) · o y link · R reload · / search · ? help · q back",
  );
});

test("the Overview's footer keeps its first keys, the help and the way out at 80 columns", () => {
  const page = show({ columns: 80, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7)));

  const footer = page.screen().at(-1)?.trimEnd() ?? "";
  expect(footer).toBe("1/2/3/4 tabs · j k scroll · o y link · R reload · / search · ? help · q back");
  expect([...footer].length).toBeLessThanOrEqual(80);
});

test("the column width keys are in the footer only while the column shows", () => {
  const narrow = show({ columns: 120, rows: 30 });
  narrow.store.track("acme/busy");
  narrow.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7)));
  expect(narrow.screen().at(-1)).not.toContain("< > = width");

  const wide = show({ columns: 150, rows: 30 });
  wide.store.track("acme/busy");
  wide.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7)));
  const footer = wide.screen().at(-1) ?? "";
  expect(footer).toContain("1/2/3/4 panes");
  expect(footer).toContain("tab focus");
  expect(footer).toContain("H history");
  expect(footer).toContain("F files");
  expect(footer).toContain("< > = width");

  // Both left panes hidden is the rail: there is no divider to size.
  wide.app.press("H");
  wide.app.press("F");
  expect(wide.screen().at(-1)).not.toContain("< > = width");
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
  expect(text).toContain("3 Diff");
  expect(text).toContain("pnpm-lock.yaml");
});

test("tab hands the keys from the tree to the diff, and switches no tab", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  // The tree has the keys: `j` to the first file, then `space` folds that file's patch where it
  // stands, and the keys stay in the tree.
  page.app.press("j");
  page.app.press("space");
  expect(page.text()).not.toContain("same line");
  expect(page.text()).toContain("3 Diff");

  page.app.press("tab");
  // And the diff has them now: `space` unfolds the file the diff's cursor is on, which the tree's
  // own `space` folded without ever leaving the tree.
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

test("the Diff keeps its scroll when the owner switches tabs and comes back", () => {
  const page = show({ rows: 18 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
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

test("a PR with no files draws the Diff's own panes and no other empty state", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7)));

  page.app.press("3");
  const text = page.text();

  expect(text).toContain("3 Diff");
  expect(text).toContain("Files");
  expect(text).not.toContain("gg G ends");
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
  expect(footer).toContain("n N box");
  expect(footer).toContain("] [ file");
  expect(footer).toContain("} { hunk");
  expect(footer).toContain("s split");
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

const withHistory = (extra: Partial<ItemDetail> = {}): ItemDetail => detail(fullPR("acme/busy", 7), { ...sketchHistory(), ...extra });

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

/** The History's newest entry's headline: the row its pane leads with, which only it draws. */
const FIRST_ENTRY = "test(github): cover two installations";

/** The row the History tab bands: the cursor's entry header, found by the band's own colour, the pane's
 * border cell beside it aside. */
const bandOf = (page: Page): string => {
  const lines = page.screen();
  for (let y = 0; y < lines.length; y += 1) {
    // The right pane's shown tab carries the same background on its border line; the cursor's band is
    // a row inside a box, between its borders.
    if (!/^[│┃]/u.test(lines[y]!.trimStart())) continue;
    for (let x = 0; x < (lines[y]?.length ?? 0); x += 1) {
      if (page.app.cell(x, y).bg === palette().focusBg) return lines[y]!.trimStart().replace(/^[┃│]/u, "");
    }
  }
  return "";
};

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

/** `count` comments, newest first, each by its own author so a test can name the cursor's entry. */
const notes = (count: number): Comment[] =>
  Array.from({ length: count }, (_, i) => {
    const n = String(i + 1).padStart(2, "0");
    return said(`issuecomment-${n}`, ago((i + 1) * HOUR), `Note ${n}`, { author: `user${n}` });
  });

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
  const page = show({ rows: 40 });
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
  const page = show({ rows: 40 });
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
  expect(page.text()).not.toContain(FIRST_ENTRY);
});

test("gd goes to the top of the Diff when the thread's file is not in it", () => {
  const page = show({ rows: 40 });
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
  const page = show({ rows: 24 });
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

test("the History tab says its own keys in the footer and in ?", () => {
  const page = show({ columns: 200, rows: 40 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  page.app.press("2");
  const footer = page.screen().find((line) => line.includes("space fold"))!;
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
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { title: "Fix the thing", links: [link(12, "closing"), link(20, "mention")] })));
  page.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { title: "Pin me" })));

  page.app.press("L");

  expect(page.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                            reloading…
      open  acme/busy#7                                                                             owner · updated 6m ago
     Fix the thing
      review needed · 2 Links

     ┌ 1 Overview ────────────────────────────────────────────────────────────────────────────────────────────────────────┐
     │ ┏  Links of acme/busy#7  ━━━━━━━━━━━ 2 Links ┓                                                                     │
     │ ┃Closing Links                               ┃                                                                     │
     │ ┃           Pin me                          ┃                                                                     │
     │ ┃            acme/busy#12 · closed by this PR┃                                                                     │
     │ ┃Relates to                                  ┃                                                                     │
     │ ┃  ·                                         ┃                                                                     │
     │ ┃            acme/busy#20 · mentions         ┃                                                                     │
     │ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛                                                                     │
     │                                                                                                                    │
     │                                                                                                                    │
     │                                                                                                                    │
     │                                                                                                                    │
     │                                                                                                                    │
     │                                                                                                                    │
     │                                                                                                                    │
     │                                                                                                                    │
     │                                                                                                                    │
     │                                                                                                                    │
     │                                                                                                                    │
     └────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
     ─ 2 History ──────────────────────────────────────────────────────────────────────────────────────────────────────────
     ─ 3 Diff ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    Links: j k move · enter l open · o y link · esc L close"
  `);
});

test("a PR's page draws the whole screen", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    7,
    detail(fullPR("acme/busy", 7, { title: "Fix the thing", body: "# Why\n\nBecause it is broken.", links: [link(12, "closing")] }), {
      reviewDecision: "CHANGES_REQUESTED",
      checks: [check("unit", "FAILURE"), check("lint", "SUCCESS")],
      merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: true },
    }),
  );

  expect(page.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                            reloading…
      open  acme/busy#7                                                                             owner · updated 6m ago
     Fix the thing
      changes requested ·  1/2 checks failing ·  behind base · 1 Link

     ┏ 1 Overview ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     ┃Why                                                                                                                 ┃
     ┃                                                                                                                    ┃
     ┃Because it is broken.                                                                                               ┃
     ┃                                                                                                                    ┃
     ┃                                                                                                                    ┃
     ┃                                                                                                                    ┃
     ┃                                                                                                                    ┃
     ┃                                                                                                                    ┃
     ┃                                                                                                                    ┃
     ┃                                                                                                                    ┃
     ┃                                                                                                                    ┃
     ┃                                                                                                                    ┃
     ┃                                                                                                                    ┃
     ┃                                                                                                                    ┃
     ┃                                                                                                                    ┃
     ┃                                                                                                                    ┃
     ┃                                                                                                                    ┃
     ┃                                                                                                                    ┃
     ┃                                                                                                                    ┃
     ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
     ─ 2 History ──────────────────────────────────────────────────────────────────────────────────────────────────────────
     ─ 3 Diff ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    1/2/3/4 tabs · j k scroll · w wrap · L Links (1) · U update branch · o y link · R reload · / search · ? help · q back"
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
    "Home › acme/busy#7                                                                                            reloading…
      open  acme/busy#7                                                                             owner · updated 6m ago
     PR 7
      review needed

     ─ 1 Overview ─────────────────────────────────────────────────────────────────────────────────────────────────────────
     ─ 2 History · 1 ──────────────────────────────────────────────────────────────────────────────────────────────────────
     ┌ 4 Files ────────────────────────┐ ┏ 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │                            +3 −3│ ┃▾ src/app auth.ts                                                          +1 −1┃
     │▾ src/                           │ ┃@@ -1,3 +1,4 @@                                                                 ┃
     │    app auth.ts             +1 −1│ ┃   1    1  same line                                                            ┃
     │    other.ts                +1 −1│ ┃   2      -old line                                                             ┃
     │  pnpm-lock.yaml            +1 −1│ ┃        2 +new line                                                             ┃
     │                                 │ ┃        3 +extra line                                                           ┃
     │                                 │ ┃        4 +word0 word1 word2 word3 word4 word5 word6 word7 word8 word9 word10 w»┃
     │                                 │ ┃▾ src/other.ts                                                             +1 −1┃
     │                                 │ ┃@@ -1,30 +1,30 @@                                                               ┃
     │                                 │ ┃   1    1  line 1                                                               ┃
     │                                 │ ┃   2    2  line 2                                                               ┃
     │                                 │ ┃   3    3  line 3                                                               ┃
     │                                 │ ┃   4    4  line 4                                                               ┃
     │                                 │ ┃   5    5  line 5                                                               ┃
     │                                 │ ┃   6    6  line 6                                                               ┃
     │                                 │ ┃   7    7  line 7                                                               ┃
     │                                 │ ┃   8    8  line 8                                                               ┃
     │                                 │ ┃   9    9  line 9                                                               ┃
     │                                 │ ┃  10   10  line 10                                                              ┃
     └─────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ↓ 22 more lines ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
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

     ─ 1 Overview ─────────────────────────────────────────────────────────────────────────────────────────────────────────
     ─ 2 History · 2 ──────────────────────────────────────────────────────────────────────────────────────────────────────
     ┌ 4 Files ────────────────────────┐ ┏ 3 Diff · 2 ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │                            +1 −1│ ┃▾ src/claims.ts                                                            +1 −1┃
     │▾ src/                           │ ┃@@ -1,3 +1,5 @@                                                                 ┃
     │    claims.ts · 2           +1 −1│ ┃   1    1  same one                                                             ┃
     │                                 │ ┃   2      -old line                                                             ┃
     │                                 │ ┃        2 +new line                                                             ┃
     │                                 │ ┃│ ▸ you · just now · resolved · Naming is hard.                                │┃
     │                                 │ ┃        3▐+extra line                                                           ┃
     │                                 │ ┃╭──────────────────────────────────────────────────────────────────────────────╮┃
     │                                 │ ┃│ you · just now                                                               │┃
     │                                 │ ┃│ Does this retry twice?                                                       │┃
     │                                 │ ┃│ agent · just now                                                             │┃
     │                                 │ ┃│ Twice, when the first is slow.                                               │┃
     │                                 │ ┃╰──────────────────────────────────────────────────────────────────────────────╯┃
     │                                 │ ┃        4▐+more line                                                            ┃
     │                                 │ ┃╭──────────────────────────────────────────────────────────────────────────────╮┃
     │                                 │ ┃│ rev · 2m ago · GitHub                                                        │┃
     │                                 │ ┃│ This drops the retry.                                                        │┃
     │                                 │ ┃│ you · 1m ago                                                                 │┃
     │                                 │ ┃│ It does, on purpose.                                                         │┃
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

// The whole screen with the composer open over the Diff, which is where the owner writes a Note.
test("the Note composer over the Diff draws the whole screen", () => {
  const page = show({ columns: 120, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  page.app.press("3");
  // The frame the Diff's keys act on, drawn once so its pane is there for `c` to stand in, and the
  // patch given the keys it takes to write a Note.
  page.screen();
  page.app.press("tab");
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

     ─ 1 Overview ─────────────────────────────────────────────────────────────────────────────────────────────────────────
     ─ 2 History · 1 ──────────────────────────────────────────────────────────────────────────────────────────────────────
     ┌ 4 Files ────────────────────────┐ ┏ 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │                            +3 −3│ ┃▾ src/app auth.ts                                                          +1 −1┃
     │▾ src/                           │ ┃@@ -1,3 +1,4 @@                                                                 ┃
     │    app auth.ts             +1 −1│ ┃   1    1  same line                                                            ┃
     │    other.ts                +1 −1│ ┃   2      -old line                                                             ┃
     │  pnpm-lock.yaml            +1 −1│ ┃        2 +new line                                                             ┃
     │                                 │ ┃        3 +extra line                                                           ┃
     │                                 │ ┃        4 +word0 word1 word2 word3 word4 word5 word6 word7 word8 word9 word10 w»┃
     │                                 │ ┃▾ src/other.ts                                                             +1 −1┃
     │                                 │ ┃@@ -1,30 +1,30 @@                                                               ┃
     │                                 │ ┃   1    1  line 1                                                               ┃
     │
     │                           ╭  Copied  ───────────────────────────────────────────────────────────────────────────────╮
     │                           │ https://github.com/acme/busy/blob/a1b2c3d4e5f60718293a4b5c6d7e8f9012345678/src/other.ts │
     └────────────────────────── ╰─────────────────────────────────────────────────────────────────────────────────────────╯
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · o y link · R reload · / search · ? help · q back"
  `);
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

/** A code line longer than any pane the page draws: one row with `w` off, several with it on. */
const OVERLONG = `first ${"y".repeat(200)} tailmark`;

/** The rows a wrapped code line broke over: the run of `y`s only the code body carries. */
const codeRows = (lines: readonly string[]): string[] => lines.filter((line) => /y{20}/.test(line));

/** The row of the tab strip and the column the divider maps to: the blank column between the two
 * titled boxes. Both are -1 when the page draws one pane. */
/** The page's two panes: the row their top border is on — the accordion puts the Overview's title
 * there — and the column the blank column between the boxes starts at. */
const panesOf = (page: Page): { titles: number; divider: number } => {
  const lines = page.screen();
  const titles = lines.findIndex((line) => line.includes("1 Overview") && /[┌┏]/u.test(line));
  const top = lines[titles] ?? "";
  const right = top.search(/[┌┏](?= 1 Overview)/u);
  return { titles, divider: titles < 0 || right <= 1 ? -1 : right - 1 };
};

test("at 160 columns the left column holds History over Files and the right pane holds Overview or Diff", () => {
  const page = show({ columns: 160 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: FILES, commits: [commit(HEAD)] }));

  const lines = page.screen();
  const historyLine = lines.findIndex((line) => line.includes("2 History") && /[┌┏]/u.test(line));
  const filesLine = lines.findIndex((line, y) => y > historyLine && line.includes("4 Files") && /[┌┏]/u.test(line));
  const rightLine = lines.findIndex((line) => line.includes("1 Overview · 3 Diff"));
  expect(historyLine).toBeGreaterThan(0);
  expect(filesLine).toBeGreaterThan(historyLine);
  expect(rightLine).toBe(historyLine);
  expect(historyLine - 1 > 0 && lines[historyLine - 1]!.trim()).toBe("");

  // The right pane names both its tabs, names only Overview as shown, and holds the keys.
  const rightX = lines[rightLine]!.indexOf("┏ 1 Overview");
  expect(rightX).toBeGreaterThan(0);
  expect(lines[rightLine]!.slice(rightX)).not.toContain("2 History");
  expect(page.app.cell(lines[rightLine]!.indexOf("Overview"), rightLine).bg).toBe(LIGHT.focusBg);
  expect(page.app.cell(lines[rightLine]!.indexOf("3 Diff"), rightLine).bg).not.toBe(LIGHT.focusBg);
  expect(lines[rightLine]![rightX]).toBe("┏");
  expect(lines[historyLine]![1]).toBe("┌");

  // History is above Files in the left column, both on the right pane's top row.
  expect(lines[historyLine]!.indexOf("2 History")).toBeLessThan(rightX);
  expect(lines[filesLine]!.indexOf("4 Files")).toBeLessThan(rightX);
  expect(page.text()).toContain("All changes");
  expect(page.text()).toContain("src/github/app/auth.ts");
  expect(page.text()).toContain("Body of 7");

  // `3` switches the right pane to the Diff and puts the keys there; the left column does not move.
  page.app.press("3");
  const after = page.screen();
  const afterHistory = after.findIndex((line) => line.includes("2 History") && /[┌┏]/u.test(line));
  const afterFiles = after.findIndex((line, y) => y > afterHistory && line.includes("4 Files") && /[┌┏]/u.test(line));
  expect(afterHistory).toBe(historyLine);
  expect(afterFiles).toBe(filesLine);
  const afterRight = after.findIndex((line) => line.includes("1 Overview · 3 Diff"));
  expect(after[afterRight]).toContain("┏ 1 Overview · 3 Diff");
  expect(after[afterRight]!.indexOf("Overview", afterRight)).toBeGreaterThan(-1);
  const top = after[afterRight]!;
  expect(page.app.cell(top.indexOf("Overview"), afterRight).bg).not.toBe(LIGHT.focusBg);
  expect(page.app.cell(top.indexOf("3 Diff"), afterRight).bg).toBe(LIGHT.focusBg);
  expect(page.text()).toContain("same line");
  expect(page.text()).not.toContain("Body of 7");
});

test("H hides and shows History, folding it to its title line in place", () => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: FILES }));
  page.text();
  expect(page.text()).toContain("All changes");
  expect(page.text()).toContain("2 History");

  page.app.press("H");
  const hidden = page.text();
  expect(hidden).not.toContain("All changes");
  // A hidden pane folds to its title line in its own place, above Files.
  expect(hidden).toContain("─ 2 History");
  expect(hidden).toContain("4 Files");
  expect(hidden).toContain("Body of 7");
  expect(page.store.setting(ITEM_HISTORY_SETTING)).toBe("hidden");

  page.app.press("H");
  const shown = page.text();
  expect(shown).toContain("All changes");
  expect(shown).toContain("2 History");
  expect(page.store.setting(ITEM_HISTORY_SETTING)).toBe("shown");

  // Beside the open Diff, H folds the History the same way and leaves the left column in place.
  page.app.press("3");
  page.text();
  page.app.press("H");
  const diff = page.text();
  expect(diff).not.toContain("All changes");
  expect(diff).toContain("─ 2 History");
  expect(diff).toContain("src/app auth.ts");
});

test("with History hidden, Tab on the wide Diff cycles Files and the right pane", () => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: FILES, commits: [commit(HEAD)] }));
  page.text();
  page.app.press("3");
  page.text();
  page.app.press("H");
  expect(page.text()).not.toContain("All changes");
  expect(page.text()).toContain("─ 2 History");

  // Files then the right pane, skipping the folded History in both directions.
  expect(holdsKeys(page, "3 Diff")).toBe(true);
  page.app.press("tab");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  page.app.press("tab");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
  page.app.press("shift+tab");
  expect(holdsKeys(page, "4 Files")).toBe(true);
  expect(page.store.setting(ITEM_HISTORY_SETTING)).toBe("hidden");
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

test("H does nothing below 150 columns, where the History is a tab", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: FILES }));
  const before = page.text();
  page.app.press("H");
  expect(page.text()).toBe(before);
  expect(page.store.setting(ITEM_HISTORY_SETTING)).toBeNull();
  expect(page.text()).toContain("2 History");

  // A hidden choice from the wide page leaves the narrow History tab to open as it always has.
  const store = openStore(":memory:", fakeClock());
  store.putSetting(ITEM_HISTORY_SETTING, "hidden");
  const narrow = show({ columns: 120, rows: 30, store });
  narrow.store.track("acme/busy");
  narrow.store.putItem("acme/busy", 7, withHistory());
  narrow.text();
  narrow.app.press("2");
  expect(narrow.text()).toContain("All changes");
  expect(store.setting(ITEM_HISTORY_SETTING)).toBe("hidden");
});

test("hiding the History moves the keys to the Overview or the Diff beside it", () => {
  const page = show({ columns: 160, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() }), { ...sketchHistory(), files: FILES, commits: [commit(HEAD)] }));
  page.text();
  page.app.press("2");
  page.text();
  page.app.press("H");
  expect(page.text()).not.toContain("All changes");
  page.app.press("j");
  expect(scrolledTo(page)).toBe("↑ 1 more line");

  // With the Diff on the right and the keys in History, H folds History and moves the keys right.
  page.app.press("H");
  page.app.press("3");
  page.text();
  page.app.press("tab");
  expect(bandOf(page)).toContain("All changes");
  page.app.press("H");
  expect(page.text()).not.toContain("All changes");
  expect(page.text()).toContain("─ 2 History");
  expect(page.text()).toContain("4 Files");
  expect(holdsKeys(page, "3 Diff")).toBe(true);
  page.app.press("F");
  expect(page.text()).not.toContain("4 Files");
  // Both left panes hidden leaves the rail with H and F.
  const trimmed = page.screen().map((line) => line.trimStart());
  expect(trimmed.some((line) => line.startsWith("H"))).toBe(true);
  expect(trimmed.some((line) => line.startsWith("F"))).toBe(true);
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

test("at 149 columns the page draws one pane, as it always has", () => {
  const page = show({ columns: 149 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  const lines = page.screen();
  const tabs = lines.findIndex((line) => line.includes("1 Overview"));
  // One tab is open in its own box and the others wait folded to their lines under it, in the page's
  // own columns: no split, and no second pane beside it.
  expect(tabs).toBeGreaterThan(0);
  expect(lines[tabs]![1]).toBe("┏");
  expect(panesOf(page).divider).toBe(-1);
  expect(lines.join("\n")).toContain("2 History");
  expect(lines.join("\n")).toContain("3 Diff");
  expect(page.text()).toContain("Body of 7");
  expect(page.text()).not.toContain(FIRST_ENTRY);

  page.app.press("2");
  expect(page.text()).toContain(FIRST_ENTRY);
  expect(page.text()).not.toContain("Body of 7");
});

test("on the wide page the Overview's counts sit in its own box's borders", () => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() })));
  page.text();

  // Ten of the body's 119 rows scrolled off the top.
  for (let i = 0; i < 10; i += 1) page.app.press("j");

  const lines = page.screen();
  const { titles, divider } = panesOf(page);
  const boxes = titles;
  const bottom = lines.findIndex((line, y) => y > boxes && line.slice(divider + 1).startsWith("┗"));
  expect(bottom).toBeGreaterThan(boxes);
  // The lines above the scroll are in the right pane's top border, its title still on the left of it.
  const right = (line: string): string => line.slice(divider + 1);
  expect(right(lines[boxes]!)).toContain("↑ 10 more lines");
  expect(right(lines[boxes]!)).toContain("Overview");
  // The ones below are in its bottom border.
  expect(right(lines[bottom]!)).toContain("↓ 88 more lines");
  // The box keeps no row of its own for the count: nothing dashed stands inside it.
  expect(page.text()).not.toContain("╌");
  // The twenty-one rows between its borders carry the body's sixth to sixteenth lines, and the
  // count below says so: no body line hides under a mark.
  expect(page.text()).toContain("Line 6 of the body.");
  expect(page.text()).toContain("Line 16 of the body.");
  expect(page.text()).not.toContain("Line 17 of the body.");
});

test("on the wide page the History's counts sit in its own box's borders", () => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { comments: notes(30) }));

  // The History's borders are the left column's own top and bottom.
  const borders = (): { top: string; bottom: string } => {
    const lines = page.screen();
    const { titles, divider } = panesOf(page);
    const boxes = titles;
    const bottom = lines.findIndex((line, y) => y > boxes && line[divider - 1] === "┘");
    return { top: lines[boxes]!.slice(0, divider), bottom: lines[bottom]!.slice(0, divider) };
  };

  // More entries than the pane holds: the ones below it are in its bottom border, and nothing is
  // above it yet.
  expect(borders().bottom).toMatch(/↓ \d+ more lines/);
  expect(borders().top).not.toContain("↑");
  expect(page.text()).not.toContain("╌");

  // `2` gives the History the keys, and `G` takes its cursor to the end: the counts swap sides.
  page.app.press("2");
  page.app.press("G");
  expect(borders().top).toMatch(/↑ \d+ more lines/);
  expect(borders().bottom).not.toContain("↓");
});

/** `count` changed files, each a couple of context lines: enough rows in the tree, and enough lines
 * in the code pane, that both have to scroll. */
const manyFiles = (count: number): ChangedFile[] =>
  Array.from({ length: count }, (_, i) => changed(`src/app/file${i}.ts`, context(2)));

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

test("< and > move the left column 4 columns, and = puts it back to its share", () => {
  const page = show({ columns: 200, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());

  // The column opens at the tree's 30% share: 59 of the 198 page columns, plus the blank column.
  expect(panesOf(page).divider).toBe(60);

  page.app.press(">");
  expect(panesOf(page).divider).toBe(64);
  page.app.press("<");
  expect(panesOf(page).divider).toBe(60);
  page.app.press("<");
  expect(panesOf(page).divider).toBe(56);

  page.app.press(">");
  page.app.press(">");
  page.app.press(">");
  page.app.press("=");
  expect(panesOf(page).divider).toBe(60);
  expect(page.store.setting("tui.diff.treeWidth")).toBe("");

  // The column stays beside the Diff on the right, and its width keys still act on it.
  page.app.press("3");
  page.app.press(">");
  expect(panesOf(page).divider).toBe(64);
  expect(page.store.setting("tui.diff.treeWidth")).toBe("63");
  page.app.press("=");
  expect(panesOf(page).divider).toBe(60);
  expect(page.store.setting("tui.diff.treeWidth")).toBe("");
});

test("the column stops at its 20-column floor, and keeps 40 columns for the right pane", () => {
  // A remembered width of 10 is drawn at 20: the left pane never takes less than that.
  const tight = openStore(":memory:", fakeClock());
  tight.putSetting("tui.diff.treeWidth", "10");
  const page = show({ columns: 200, rows: 24, store: tight });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());
  expect(panesOf(page).divider).toBe(21);
  page.app.press("<");
  expect(panesOf(page).divider).toBe(21);
  expect(page.text()).toContain("All changes");
  expect(page.text()).toContain("Body of 7");

  // A remembered 500 leaves the right pane its 40 columns, and the divider its one.
  const roomy = openStore(":memory:", fakeClock());
  roomy.putSetting("tui.diff.treeWidth", "500");
  const wide = show({ columns: 200, rows: 24, store: roomy });
  wide.store.track("acme/busy");
  wide.store.putItem("acme/busy", 7, withHistory());
  expect(panesOf(wide).divider).toBe(158);
  wide.app.press(">");
  expect(panesOf(wide).divider).toBe(158);
  expect(wide.text()).toContain("a1b2c3d");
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

test("`w` turns code wrapping off: each code line is one row, cut at the pane's edge", () => {
  const page = show({ columns: 120, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: `\`\`\`\n${OVERLONG}\n\`\`\`` })));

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

test("in the two-column page, w cuts the Overview's code in the right pane it has", () => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: `\`\`\`\n${OVERLONG}\n\`\`\`` })));

  expect(panesOf(page).divider).toBe(48);
  expect(codeRows(page.screen()).length).toBeGreaterThan(1);
  page.app.press("w");
  // One row in the columns the right pane gives it, the rest of the line off to its right.
  expect(codeRows(page.screen())).toHaveLength(1);
  expect(panesOf(page).divider).toBe(48);
});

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

test("a press on the divider takes the width, a drag moves it, and letting go ends it", () => {
  const page = show({ columns: 200, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());
  expect(panesOf(page).divider).toBe(60);

  // The left button goes down on the divider's own column: the width is the mouse's until it lets go.
  page.app.input("\x1b[<0;61;10M");
  page.app.input("\x1b[<64;120;10M");
  expect(panesOf(page).divider).toBe(60);
  page.app.input("\x1b[<32;81;10M");
  expect(panesOf(page).divider).toBe(80);

  // Letting go ends the drag, and remembers the width the column came to.
  page.app.input("\x1b[<0;81;10m");
  expect(page.store.setting("tui.diff.treeWidth")).toBe("79");

  // A click off the divider, and a drag no button holds, move nothing.
  page.app.input("\x1b[<0;40;10M");
  page.app.input("\x1b[<0;40;10m");
  expect(panesOf(page).divider).toBe(80);
  page.app.input("\x1b[<32;140;10M");
  expect(panesOf(page).divider).toBe(80);
  expect(page.store.setting("tui.diff.treeWidth")).toBe("79");
});

test("hiding the column or narrowing below 150 ends a drag, so no release is missed", () => {
  // Switching the right pane leaves the left column in place, so the drag stays the mouse's there.
  const page = show({ columns: 160, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory());
  expect(panesOf(page).divider).toBe(48);
  page.app.input("\x1b[<0;49;10M");
  page.app.press("3");
  page.text();
  page.app.input("\x1b[<32;69;10M");
  expect(panesOf(page).divider).toBe(68);

  // Hiding both left panes leaves the rail: the drag has to end with the edge, or the next bare drag
  // moves the column.
  page.app.press("H");
  page.app.press("F");
  page.text();
  page.app.press("H");
  page.text();
  expect(panesOf(page).divider).toBe(48);
  page.app.input("\x1b[<32;90;10M");
  expect(panesOf(page).divider).toBe(48);
  expect(page.store.setting("tui.diff.treeWidth")).toBeNull();

  // Narrowing below 150 columns with the button down does the same, and widening back does not
  // hand the drag the mouse never ended back to the divider.
  page.app.input("\x1b[<0;49;10M");
  page.app.resize(140, 24);
  page.text();
  page.app.resize(160, 24);
  page.text();
  page.app.input("\x1b[<32;70;10M");
  expect(panesOf(page).divider).toBe(48);
  expect(page.store.setting("tui.diff.treeWidth")).toBeNull();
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
  expect(page.store.setting("tui.diff.treeWidth")).toBeNull();
  page.stop();
  expect(page.mouse).toEqual([]);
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

  // A drag with no fresh press on the edge moves nothing, and switching panes does not end a drag
  // the column still shows.
  page.app.input(`\x1b[<32;${start + 15};10M`);
  expect(panesOf(page).divider).toBe(start + 4);
  page.app.input(`\x1b[<0;${start + 5};10M`);
  page.app.press("1");
  page.text();
  page.app.input(`\x1b[<32;${start + 9};10M`);
  expect(panesOf(page).divider).toBe(start + 8);
  page.app.input(`\x1b[<0;${start + 9};10m`);
  expect(page.store.setting("tui.diff.treeWidth")).toBe("55");
});

test("H and F fold and show their panes from any focus, and hiding the focused pane hands the keys to the right", () => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: FILES, commits: [commit(HEAD)] }));

  // From the right pane, H folds History in place without moving the keys.
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  page.app.press("H");
  expect(page.text()).toContain("2 History");
  expect(page.text()).not.toContain("All changes");
  expect(holdsKeys(page, "1 Overview")).toBe(true);
  expect(page.store.setting("tui.item.history")).toBe("hidden");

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
});

test("1 and 3 switch the right pane and put the keys there, leaving the left column where it was", () => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: FILES, commits: [commit(HEAD)] }));
  const before = panesOf(page).divider;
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
  expect(page.text()).toContain("same line");
  expect(panesOf(page).divider).toBe(before);
  const after = page.screen();
  expect(after.find((line) => line.includes("2 History") && /[┌┏]/u.test(line))).toBeDefined();
  expect(after.find((line) => line.includes("4 Files") && /[┌┏]/u.test(line))).toBeDefined();

  // From the History pane, 1 puts the Overview back with the keys, and the left column is still there.
  page.app.press("2");
  page.app.press("1");
  expect(holdsKeys(page, "1 Overview")).toBe(true);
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

test("one left column width moves with < > = and drag whatever shows on either side, and the rail has none", () => {
  const page = show({ columns: 200, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withHistory({ files: FILES, commits: [commit(HEAD)] }));

  // With the Overview on the right and both left panes shown, > moves the single width.
  expect(panesOf(page).divider).toBe(60);
  page.app.press(">");
  expect(panesOf(page).divider).toBe(64);
  expect(page.store.setting("tui.diff.treeWidth")).toBe("63");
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

test("the wide page bands the History's cursor only while the History has the keys", () => {
  const page = show({ columns: 160, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { comments: notes(12) }));

  // The Overview has the keys when the page opens: the History's cursor is drawn as no selection, so
  // only the pane the keys go to shows one.
  expect(page.text()).toContain("Body of 7");
  expect(page.text()).toContain("user01");
  expect(bandedRows(page)).toEqual([]);

  // `tab` to the History: the cursor stands where it did, on All changes, and there it bands.
  page.app.press("tab");
  expect(bandOf(page)).toContain("All changes");
  expect(bandedRows(page)).toHaveLength(1);
  page.app.press("j");
  page.app.press("j");
  expect(bandOf(page)).toContain("user02");

  // The Overview again: the band is gone, and the cursor stays on its entry for the next `tab`.
  page.app.press("1");
  expect(bandedRows(page)).toEqual([]);
  page.app.press("tab");
  expect(bandOf(page)).toContain("user02");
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

test("the narrow page's History tab keeps the cursor's band", () => {
  const page = show({ columns: 120, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { comments: notes(3) }));

  // Below the two panes the History draws only on its own tab, so its cursor always has the band.
  expect(page.text()).not.toContain("user01");
  page.app.press("2");
  expect(bandOf(page)).toContain("All changes");
  expect(bandedRows(page)).toHaveLength(1);
});

test("an Issue at 160 columns gets the two panes and no Diff tab", () => {
  const page = show({ columns: 160, number: 12 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { body: "Body of 12" }), { comments: notes(3) }));

  const lines = page.screen();
  const { titles, divider } = panesOf(page);
  expect(lines[titles]).toContain("2 History");
  expect(lines[titles]).not.toContain("Diff");
  expect(divider).toBeGreaterThan(0);
  expect(page.text()).toContain("Body of 12");
  // The History leads with its first entry in the left column.
  expect(lines[titles + 1]!.slice(0, divider)).toContain("user01");
});

test("a resize below 150 columns with the History focused shows the History tab", () => {
  const page = show({ columns: 160 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: "Body of 7" }), { comments: notes(3) }));

  page.app.press("2");
  expect(page.text()).toContain("Body of 7");
  expect(page.text()).toContain("user01");

  page.app.resize(120, 30);
  const lines = page.screen();
  // The page draws one tab at a time again: the History open where its tab was, the others folded
  // around it, the Diff among them on its own line.
  expect(lines.join("\n")).toContain("3 Diff");
  const open = lines.findIndex((line) => line.includes("2 History") && /[┏┌]/u.test(line));
  expect(open).toBeGreaterThan(0);
  expect(lines[open]![1]).toBe("┏");
  expect(page.text()).toContain("user01");
  expect(page.text()).not.toContain("Body of 7");
  expect(page.text()).toContain("space fold");
});

test("`?` names the tab and groups the page's keys, and lists every key the page answers, at 80 and at 160 columns", () => {
  for (const columns of [80, 160]) {
    const page = show({ columns, rows: 60 });
    page.store.track("acme/busy");
    page.store.putItem("acme/busy", 7, withFiles());
    page.text();

    // The Overview: the tabs and the panes, then the keys the body and its links answer.
    page.app.press("?");
    const overview = page.text();
    expect(overview).toContain("Keys on the Overview");
    expect(overview).toContain("? or esc close");
    expect(overview).toContain("Help: ? or esc close");
    for (const name of ["Everywhere", "Item page"]) expect(overview).toContain(name);
    for (const key of ["j k, ↑ ↓", "d u, ctrl-d ctrl-u", "gg / G", "/", "R", "?", "q h esc", "ctrl-c", "1 2 3 4", "go gh gd gf", "L", "U", "p", "o", "y"]) {
      expect(overview).toContain(key);
    }
    // `tab`, H, F and the column's width keys are offered only where the wide page draws them.
    expect(overview.includes("switch between History, Files and the right pane")).toBe(columns >= 150);
    expect(overview.includes("show or hide the History pane (remembered)")).toBe(columns >= 150);
    expect(overview.includes("show or hide the Files pane (remembered)")).toBe(columns >= 150);
    expect(overview.includes("narrow, widen or reset the left column")).toBe(columns >= 150);
    expect(overview.includes("< > =")).toBe(columns >= 150);
    expect(overview).not.toContain("cycle tabs");
    page.app.press("?");

    // The History: its own entry list words the movement, and owns the keys the entries answer.
    page.app.press("2");
    page.app.press("?");
    const history = page.text();
    expect(history).toContain("Keys on the History");
    for (const name of ["Everywhere", "Item page", "History"]) expect(history).toContain(name);
    for (const key of ["j k, ↑ ↓", "d u, ctrl-d ctrl-u", "gg / G", "/", "R", "?", "q esc", "ctrl-c", "1 2 3 4", "go gh gd gf", "L", "U", "p", "space", "h l", "gd", "o / y"]) {
      expect(history).toContain(key);
    }
    expect(history.includes("switch between History, Files and the right pane")).toBe(columns >= 150);
    expect(history.includes("show or hide the History pane (remembered)")).toBe(columns >= 150);
    expect(history.includes("show or hide the Files pane (remembered)")).toBe(columns >= 150);
    expect(history.includes("narrow, widen or reset the left column")).toBe(columns >= 150);
    expect(history).not.toContain("cycle tabs");
    page.app.press("?");

    // The Diff: every key the Diff answers, under the sections the keymap gives them.
    page.app.press("3");
    page.app.press("?");
    const diff = page.text();
    expect(diff).toContain("Keys on the Diff");
    for (const name of ["Everywhere", "Item page", "Diff", "Diff, tree focused", "Diff, diff focused"]) {
      expect(diff).toContain(name);
    }
    for (const key of ["j k, ↑ ↓", "d u, ctrl-d ctrl-u", "gg / G", "/", "R", "?", "q esc", "ctrl-c", "1 2 3 4", "go gh gd gf", "L", "U", "tab", "] / [", "} / {", "space", "F", "< > =", "s", "w", "o / y", "l", "enter", "h", "h l", "0"]) {
      expect(diff).toContain(key);
    }
    expect(diff.includes("show or hide the History pane (remembered)")).toBe(columns >= 150);
    expect(diff.includes("narrow, widen or reset the left column")).toBe(columns >= 150);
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

/** The titled boxes on a frame row: where each begins, and how many columns its border spans. */
const boxesOn = (line: string): { left: number; width: number; text: string }[] => {
  const boxes: { left: number; width: number; text: string }[] = [];
  let left = -1;
  for (let x = 0; x < line.length; x += 1) {
    const cell = line[x];
    if (left < 0 && (cell === "┌" || cell === "┏")) left = x;
    else if (left >= 0 && (cell === "┐" || cell === "┓")) {
      boxes.push({ left, width: x - left + 1, text: line.slice(left, x + 1) });
      left = -1;
    }
  }
  return boxes;
};

test("at 160 columns the left column holds History above Files beside the open Diff", () => {
  const page = show({ columns: 160, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withSecondCommit());
  page.text();
  page.app.press("3");

  const lines = page.screen();
  const historyTop = lines.findIndex((line) => line.includes("2 History") && /[┌┏]/u.test(line));
  const filesTop = lines.findIndex((line, y) => y > historyTop && line.includes("4 Files") && /[┌┏]/u.test(line));
  const rightTop = lines.findIndex((line) => line.includes("1 Overview · 3 Diff") && /[┌┏]/u.test(line));
  expect(historyTop).toBeGreaterThan(0);
  expect(filesTop).toBeGreaterThan(historyTop);
  expect(rightTop).toBe(historyTop);
  const historyBoxes = boxesOn(lines[historyTop]!);
  const filesBoxes = boxesOn(lines[filesTop]!);
  const history = historyBoxes.find((box) => box.text.includes("2 History"));
  const diff = historyBoxes.find((box) => box.text.includes("3 Diff"));
  const files = filesBoxes.find((box) => box.text.includes("4 Files"));
  expect(history).toBeDefined();
  expect(diff).toBeDefined();
  expect(files).toBeDefined();
  // The History and Files share the left column's width, and the Diff stands one blank column to
  // their right.
  expect(history!.width).toBe(files!.width);
  expect(diff!.left).toBe(history!.left + history!.width + 1);
  // Both sides draw their bodies beside each other: the whole pull request on the right, the
  // History and Files tree on the left.
  expect(page.text()).toContain("same line");
  expect(page.text()).toContain("All changes");
  expect(page.text()).toContain("bbbbbbb");
});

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

test("below 150 columns the Diff opens alone and the History folds to its line", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withSecondCommit());
  page.text();
  page.app.press("3");
  const openDiff = page.text();
  expect(openDiff).toContain("same line");
  expect(openDiff).not.toContain("All changes");
  expect(openDiff).toContain("1 Overview");
  expect(openDiff).toContain("2 History");

  // `2` folds the Diff and opens the History in its place, as the page's tabs always do.
  page.app.press("2");
  const openHistory = page.text();
  expect(openHistory).toContain("All changes");
  expect(openHistory).not.toContain("same line");
  expect(openHistory).toContain("3 Diff");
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
  const page = show({ columns: 120, rows: 30, githubTransport: transport });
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
  const second = lines.findIndex((line) => line.includes("Second commit"));
  expect(page.app.cell(2, all).bg).toBe(palette().focusBg);
  expect(page.app.cell(2, second).bg).toBe(palette().markBg);

  // Back in the Diff, `a` returns to all changes; History marks All changes, not the commit.
  page.app.press("j");
  page.app.press("3");
  page.app.press("a");
  page.app.press("2");
  lines = page.screen();
  const allAfter = lines.findIndex((line) => line.includes("All changes"));
  const secondAfter = lines.findIndex((line) => line.includes("Second commit"));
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

test("a commit's files that fail to load say so, and enter asks again", async () => {
  let fail = true;
  let calls = 0;
  const transport: GhTransport = async (request) => {
    calls += 1;
    if (fail) return { status: 500, body: "boom", stderr: "boom", headers: {} };
    const sha = /\/commits\/([^?]+)/.exec(request.path)?.[1] ?? "";
    return {
      status: 200,
      body: JSON.stringify({ sha, files: [{ filename: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" }] }),
      stderr: "",
      headers: {},
    };
  };
  const page = show({ columns: 220, rows: 30, githubTransport: transport });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withSecondCommit());

  page.app.press("2");
  page.app.press("j");
  page.app.press("enter");
  await flush();
  expect(page.text()).toContain("╭  Error  ");
  expect(page.text()).toContain("could not load commit");
  expect(page.text()).toContain("500");
  expect(page.screen().at(-1)).not.toContain("could not load commit");

  // A failure wrote nothing to the cache, so the next `enter` on that commit asks again.
  fail = false;
  page.app.press("2");
  page.app.press("enter");
  await flush();
  expect(calls).toBe(2);
  expect(page.text()).toContain("only in commit");
});
