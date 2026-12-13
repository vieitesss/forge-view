// Every place the keymap opens an Item: Home, the Repository view and Search. Each test drives the
// whole app with keys and reads the trail, so the page it lands on is the app's own wiring — one
// Item screen built once, pushed by every list.

import { expect, test } from "bun:test";
import { createTestApp } from "tui";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import type { FullItem, Item, ItemDetail, ListedPR, RepoItems } from "../github/index.ts";
import { settle } from "../settle.ts";
import { openStore } from "../store/index.ts";
import type { Store } from "../store/index.ts";
import { tuiParts } from "./app.ts";

const MINUTE = 60_000;

/** Six minutes before the fake clock's now, so rows and the header say how old an Item is. */
const ago = (ms: number): string => new Date(EPOCH - ms).toISOString();

const pr = (repo: string, number: number, extra: Partial<ListedPR> = {}): ListedPR => ({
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
  checks: null,
  reviewDecision: null,
  copilot: { verdict: null, pending: false },
  inFlight: true,
  ...extra,
});

const issue = (repo: string, number: number, extra: Partial<Item> = {}): Item => ({
  repo,
  number,
  kind: "issue",
  title: `Issue ${number}`,
  state: "OPEN",
  author: "owner",
  url: `https://github.com/${repo}/issues/${number}`,
  updatedAt: ago(2 * MINUTE),
  body: `Body of ${number}`,
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  links: [],
  ...extra,
});

const listing = (repo: string, openPRs: ListedPR[], extra: Partial<RepoItems> = {}): RepoItems => ({
  repo,
  url: `https://github.com/${repo}`,
  openPRs,
  openIssues: [],
  closedPRsLast30Days: [],
  closedLast30Days: [],
  ...extra,
});

/** A cached Item the page draws at once: its header is what says the page, not a loading line. */
const detail = (item: FullItem): ItemDetail => ({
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
});

const full = (item: ListedPR | Item): FullItem => ({ ...item, bodyHTML: "" });

interface Tui {
  app: ReturnType<typeof createTestApp>;
  store: Store;
  /** The top bar's line: the trail from Home to the screen on top, then the corner. */
  trail: () => string;
  /** The screen now, once the work a key started has landed. */
  show: () => Promise<string[]>;
  text: () => Promise<string>;
  /** Presses one key and answers the screen after it. */
  press: (shortcut: string) => Promise<string>;
  /** Types into whatever has the keys, and answers the screen after it. */
  type: (words: string) => Promise<string>;
}

/** The whole app over an in-memory store: the poller never reaches GitHub, and the test drives the
 * redraw, so no repeating tick is started. */
const build = (): Tui => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  const parts = tuiParts({
    store,
    poller: {
      status: () => ({
        repos: store.trackedRepositories().map((repo) => ({ repo, lastSuccessAt: null, lastError: null })),
        backedOffUntil: null,
      }),
      refreshRepo: async () => {},
      refreshMissing: () => {},
      refreshItem: async () => false,
      start: () => {},
    },
    clock,
    open: () => {},
    setTimer: () => () => {},
  });
  const app = createTestApp({ columns: 140, rows: 30, view: parts.view, keys: parts.key });
  const show = async (): Promise<string[]> => {
    // What a key wrote through the store or asked GitHub for lands after the key: let it, then draw.
    await settle();
    app.frame.redraw();
    app.settle();
    return app.screen();
  };
  return {
    app,
    store,
    trail: () => app.screen()[0] ?? "",
    show,
    text: async () => (await show()).join("\n"),
    press: async (shortcut) => {
      app.press(shortcut);
      return (await show()).join("\n");
    },
    type: async (words) => {
      app.type(words);
      return (await show()).join("\n");
    },
  };
};

/**
 * A TUI whose Allowlist holds `acme/busy`: one In-flight PR and one open Issue, each closed twin,
 * and every one of them cached as a full Item.
 */
const busy = async (): Promise<Tui> => {
  const tui = build();
  tui.store.track("acme/busy");
  await tui.store.putRepo(
    "acme/busy",
    listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing" })], {
      openIssues: [issue("acme/busy", 280, { title: "Epic: provisioner reliability" })],
      closedPRsLast30Days: [pr("acme/busy", 9, { title: "Dropped the thing", state: "CLOSED", inFlight: false })],
      closedLast30Days: [issue("acme/busy", 12, { title: "An old issue", state: "CLOSED" })],
    }),
  );
  tui.store.putItem("acme/busy", 7, detail(full(pr("acme/busy", 7, { title: "Fix the thing" }))));
  tui.store.putItem("acme/busy", 280, detail(full(issue("acme/busy", 280, { title: "Epic: provisioner reliability" }))));
  tui.store.putItem("acme/busy", 9, detail(full(pr("acme/busy", 9, { title: "Dropped the thing", state: "CLOSED" }))));
  tui.store.putItem("acme/busy", 12, detail(full(issue("acme/busy", 12, { title: "An old issue", state: "CLOSED" }))));
  // A Pinned Issue is Home's second row: the second Item its keys stop on.
  tui.store.pin("acme/busy", 280);
  return tui;
};

test("enter on an Item in Home opens its page: the trail names Home and the Item's repository", async () => {
  const tui = await busy();
  await tui.text();

  const text = await tui.press("enter");

  expect(tui.trail()).toContain("Home › acme/busy › #7");
  // The Item page's own header, and its own footer, over Home's.
  expect(text).toContain("acme/busy#7");
  expect(text).toContain("Fix the thing");
  expect(text).toContain("1/2/3 tabs");
});

test("a lone `l` on an Item in Home opens the same page", async () => {
  const tui = await busy();
  await tui.text();

  await tui.press("j");
  const text = await tui.press("l");

  // The second Item Home holds: the Pinned Issue, which the repository's open list carries too.
  expect(tui.trail()).toContain("Home › acme/busy › #280");
  expect(text).toContain("acme/busy#280");
  expect(text).toContain("Epic: provisioner reliability");
});

test("enter on an Item in the Repository view opens its page, in both tabs and both lists", async () => {
  const tui = await busy();
  await tui.text();
  await tui.press("r");

  const openPR = await tui.press("enter");
  expect(tui.trail()).toContain("Home › acme/busy › #7");
  expect(openPR).toContain("Fix the thing");

  await tui.press("escape");
  await tui.press("2");
  const openIssue = await tui.press("enter");
  expect(tui.trail()).toContain("Home › acme/busy › #280");
  expect(openIssue).toContain("Epic: provisioner reliability");

  await tui.press("escape");
  await tui.press("c");
  const closedIssue = await tui.press("enter");
  expect(tui.trail()).toContain("Home › acme/busy › #12");
  expect(closedIssue).toContain("An old issue");

  await tui.press("escape");
  await tui.press("1");
  await tui.press("c");
  const closedPR = await tui.press("enter");
  expect(tui.trail()).toContain("Home › acme/busy › #9");
  expect(closedPR).toContain("Dropped the thing");
});

test("enter on an Item result opens its page in Search's place, and esc lands on Search's opener", async () => {
  const tui = await busy();
  await tui.text();
  await tui.press("/");
  await tui.type("Fix the thing");

  const text = await tui.press("enter");

  // Search's box is gone: the Item page took its place, with the trail Search kept for its opener.
  expect(text).not.toContain("Search:");
  expect(tui.trail()).toContain("Home › acme/busy › #7");
  expect(text).toContain("acme/busy#7");
  expect(text).toContain("Fix the thing");

  const back = await tui.press("escape");

  // One `esc` from the Item page is Home: Search is not between them.
  expect(back).not.toContain("Search:");
  expect(tui.trail()).not.toContain("acme/busy");
});
