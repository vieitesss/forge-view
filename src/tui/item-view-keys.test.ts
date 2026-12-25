// The Item page's two self-contained key blocks, driven on their own: the Overview's keys and the
// actions every tab answers. What decides which of them hears a key, and that the Diff falls
// through to the actions, is the page's own precedence: item-view.test.ts proves that through the
// page.

import { expect, test } from "bun:test";
import { createTestApp, text } from "tui";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import type { FullItem, ItemDetail, Link } from "../github/index.ts";
import { openStore } from "../store/index.ts";
import type { Notice } from "./chrome.ts";
import { keyOverview, type OverviewScroll } from "./scroll-body.ts";
import { keyPage, type PageActions } from "./item-view.ts";
import { createLabelsOverlay } from "./labels-list.ts";
import { createLinksOverlay } from "./links-tab.ts";
import type { Intent, Screen as TuiScreen } from "./screen.ts";

/** An Item at the fake clock's now, with the fields the page's actions read. */
const pr = (number: number, extra: Partial<FullItem> = {}): FullItem => ({
  repo: "acme/busy",
  number,
  kind: "pr",
  title: `PR ${number}`,
  state: "OPEN",
  author: "owner",
  url: `https://github.com/acme/busy/pull/${number}`,
  updatedAt: new Date(EPOCH).toISOString(),
  body: `Body of ${number}`,
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  labels: [],
  links: [],
  bodyHTML: "",
  ...extra,
});

const issue = (number: number): FullItem => ({
  ...pr(number),
  kind: "issue",
  url: `https://github.com/acme/busy/issues/${number}`,
});

/** A detail with every list empty: the page's actions read the Item and the merge state alone. */
const detail = (item: FullItem, merge: ItemDetail["merge"] = null): ItemDetail => ({
  item,
  headRefName: null,
  headRefOid: null,
  baseRefName: null,
  isCrossRepository: false,
  viewerDidAuthor: false,
  copilot: null,
  reviewDecision: null,
  merge,
  comments: [],
  reviewThreads: [],
  reviews: [],
  checks: [],
  files: [],
  commits: [],
});

/** A PR behind its base: the one `U` writes. */
const behind = (links: Link[] = []): ItemDetail =>
  detail(pr(7, { links }), { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: true });

/** The one Link `L` has to list for the box to open at all. */
const LINKS: Link[] = [{ repo: "acme/busy", number: 3, kind: "closing" }];

/**
 * The Overview's own keys on a test app: the scroll is the state they move, and the frame draws what
 * it holds, so a test reads a key's effect where the owner would.
 */
const overviewOn = (scroll: OverviewScroll) => {
  const remembered: boolean[] = [];
  const answers: boolean[] = [];
  const app = createTestApp({
    columns: 80,
    rows: 2,
    view: (frame) =>
      text(frame, 0, 0, `top ${scroll.top}/${scroll.max} page ${scroll.page} wrap ${scroll.wrap ? "on" : "off"} left ${scroll.left}/${scroll.leftmost}`),
    keys: (key) => {
      const answer = keyOverview(scroll, key, (wrap) => remembered.push(wrap));
      answers.push(answer);
      return answer;
    },
  });
  return {
    app,
    remembered,
    answers,
    /** The frame's one line: what the Overview holds after the keys. */
    line: (): string => {
      app.frame.redraw();
      app.settle();
      return app.screen().join("\n");
    },
  };
};

/**
 * The page's own actions on a test app: a real store for the pin, records of what `o`, `y` and `R`
 * told the app, and the frame's two lines: the footer's words `U` writes, and the two flags it reads
 * and sets, drawn where the owner draws them.
 */
const pageOn = (item: ItemDetail | null, options: { tracked?: boolean } = {}) => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  if (options.tracked !== false) store.track("acme/busy");
  if (item !== null) store.putItem("acme/busy", item.item.number, item);
  const opened: string[] = [];
  let refreshed = 0;
  const state = { notice: null as Notice | null, updating: false, confirming: false };
  let emitted: Notice | null = null;
  const links = createLinksOverlay({
    store,
    open: (url) => opened.push(url),
    item: () => ({}) as TuiScreen,
  });
  const page: PageActions = {
    detail: item,
    item: item?.item ?? null,
    state,
    links,
    labels: createLabelsOverlay(),
    pins: store,
    open: (url) => opened.push(url),
    redraw: () => {},
    clock,
    emitNotice: (notice) => {
      emitted = notice;
    },
    refresh: () => {
      refreshed += 1;
    },
  };
  const answers: Array<boolean | Intent> = [];
  const app = createTestApp({
    columns: 80,
    rows: 2,
    view: (frame) => {
      text(frame, 0, 0, `notice: ${(state.notice ?? emitted)?.words ?? "-"}`);
      text(frame, 0, 1, `confirming ${state.confirming ? "yes" : "no"} updating ${state.updating ? "yes" : "no"}`);
    },
    keys: (key, frame) => {
      const answer = keyPage(key, frame, page);
      answers.push(answer);
      return answer !== false;
    },
  });
  return {
    app,
    store,
    state,
    opened,
    answers,
    links,
    refreshed: () => refreshed,
    line: (): string => {
      app.frame.redraw();
      app.settle();
      return app.screen().join("\n");
    },
  };
};

test("the Overview's keys scroll it, and stop at its ends", () => {
  const page = overviewOn({ top: 2, max: 10, page: 4, wrap: true, left: 0, leftmost: 20 });

  page.app.press("j");
  expect(page.line()).toContain("top 3/10");
  page.app.press("down");
  expect(page.line()).toContain("top 4/10");
  page.app.press("k");
  expect(page.line()).toContain("top 3/10");
  page.app.press("up");
  expect(page.line()).toContain("top 2/10");

  page.app.press("d");
  expect(page.line()).toContain("top 6/10");
  page.app.press("u");
  expect(page.line()).toContain("top 2/10");
  page.app.press("ctrl+d");
  expect(page.line()).toContain("top 6/10");
  page.app.press("ctrl+u");
  expect(page.line()).toContain("top 2/10");

  // The body's first line and its last are both ends: neither key goes past them.
  page.app.press("k");
  page.app.press("k");
  page.app.press("k");
  expect(page.line()).toContain("top 0/10");
  page.app.press("up");
  expect(page.line()).toContain("top 0/10");
  page.app.press("G");
  expect(page.line()).toContain("top 10/10");
  page.app.press("j");
  expect(page.line()).toContain("top 10/10");
});

test("`w` turns the wrap, forgets the sideways step, and says so to the page", () => {
  const page = overviewOn({ top: 3, max: 10, page: 4, wrap: true, left: 8, leftmost: 20 });

  page.app.press("w");
  expect(page.remembered).toEqual([false]);
  expect(page.line()).toContain("wrap off left 0/20");

  page.app.press("w");
  expect(page.remembered).toEqual([false, true]);
  expect(page.line()).toContain("wrap on left 0/20");
});

test("`←` and `→` step the code by four columns, and stop where the body does", () => {
  const page = overviewOn({ top: 0, max: 10, page: 4, wrap: false, left: 0, leftmost: 6 });

  page.app.press("right");
  expect(page.line()).toContain("left 4/6");
  page.app.press("right");
  expect(page.line()).toContain("left 6/6");
  page.app.press("left");
  expect(page.line()).toContain("left 2/6");
  page.app.press("left");
  expect(page.line()).toContain("left 0/6");
});

test("a wrapped body has nothing off to the side, and every other key is the page's", () => {
  const page = overviewOn({ top: 0, max: 10, page: 4, wrap: true, left: 0, leftmost: 20 });

  // The step is answered, and moves nothing: a wrapped body is every column it has.
  page.app.press("right");
  page.app.press("left");
  expect(page.line()).toContain("left 0/20");
  expect(page.answers).toEqual([true, true]);

  // These are the page's: the Overview answers none of them, so they reach what comes after it.
  for (const key of ["L", "U", "o", "y", "p", "R", "space", "enter", "1", "2", "tab", "?"]) page.app.press(key);
  expect(page.answers.slice(2)).toEqual(Array(12).fill(false));
});

test("the page's actions list the Links, open and copy the Item, and reload it", () => {
  const page = pageOn(behind(LINKS));

  page.app.press("o");
  expect(page.opened).toEqual(["https://github.com/acme/busy/pull/7"]);
  page.app.press("y");
  expect(page.app.copied()).toEqual(["https://github.com/acme/busy/pull/7"]);
  page.app.press("R");
  expect(page.refreshed()).toBe(1);
  page.app.press("L");
  expect(page.links.isOpen()).toBe(true);
  // `y` answers with the popup the app raises; the rest say they answered.
  expect(page.answers).toEqual([true, { kind: "copied", url: "https://github.com/acme/busy/pull/7" }, true, true]);
});

test("`U` asks before it writes the branch behind the PR's base", () => {
  const page = pageOn(behind());

  page.app.press("U");
  expect(page.line()).toContain("confirming yes");
  // The question is up and nothing was written: the footer's line is not one of `U`'s notices.
  expect(page.line()).toContain("notice: -");
  expect(page.line()).toContain("updating no");
});

test("`U` says why it writes no branch, rather than that there is one to write", () => {
  // A detail cached before the merge state was fetched: nothing says where the branch stands.
  const unread = pageOn(detail(pr(7)));
  unread.app.press("U");
  expect(unread.line()).toContain("merge state not loaded yet");

  const issuePage = pageOn(detail(issue(7)));
  issuePage.app.press("U");
  expect(issuePage.line()).toContain("only a pull request has a branch");
});

test("a second U while the write runs is answered with the footer's line, and asks nothing", () => {
  const page = pageOn(behind());
  // No key on this page sets the flag: the write runs in the page's own async `update`, so the test
  // seeds it and reads the two lines the frame draws.
  page.state.updating = true;

  page.app.press("U");
  expect(page.line()).toContain("Update already running");
  // A notice, not a question: the next key does not write the branch.
  expect(page.line()).toContain("confirming no");
});

test("`p` pins the Issue, unpins it, and is no PR's key", () => {
  const page = pageOn(detail(issue(12)));

  page.app.press("p");
  expect(page.store.pins()).toEqual([{ repo: "acme/busy", number: 12 }]);
  page.app.press("p");
  expect(page.store.pins()).toEqual([]);

  const prPage = pageOn(detail(pr(7)));
  prPage.app.press("p");
  expect(prPage.answers).toEqual([false]);
  expect(prPage.store.pins()).toEqual([]);
});

test("a pin the store refuses is not the page action's answer", () => {
  // A repository outside the Allowlist: the store refuses the pin, so `p` did nothing.
  const page = pageOn(detail(issue(12)), { tracked: false });

  page.app.press("p");
  expect(page.answers).toEqual([false]);
  expect(page.store.pins()).toEqual([]);
});

test("the page's actions leave the Overview's keys, and the keys neither answers, to the page", () => {
  const page = pageOn(behind());

  for (const key of ["j", "k", "d", "u", "G", "w", "right", "left", "down", "up", "enter", "space", "1"]) page.app.press(key);
  expect(page.answers).toEqual(Array(13).fill(false));
  expect(page.opened).toEqual([]);
  expect(page.refreshed()).toBe(0);
});
