import { expect, test } from "bun:test";
import { createTestApp } from "tui";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import type { Item, ListedPR, RepoItems } from "../github/index.ts";
import { openStore } from "../store/index.ts";
import type { Store } from "../store/index.ts";
import { homeScreen, PREVIEW_MIN_COLUMNS } from "./home.ts";
import { NF, TONE } from "./icons.ts";

/** Six minutes before the fake clock's now, so rows and the Preview say how old an Item is. */
const ago = (ms: number): string => new Date(EPOCH - ms).toISOString();
const MINUTE = 60_000;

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

interface Screen {
  app: ReturnType<typeof createTestApp>;
  store: Store;
  clock: ReturnType<typeof fakeClock>;
  /** Every repository `refreshRepo` was asked for, in order. */
  refreshed: string[];
  /** Every URL `o` opened, in order. */
  opened: string[];
  /** How many times Home asked to end the app. */
  quits: () => number;
  /** Holds `refreshRepo` open: `release` lets the reload land. */
  release: () => void;
  screen: () => string[];
  text: () => string;
}

/**
 * Home on a test app: an in-memory store on a fake clock, a poller that never reaches GitHub, and
 * a redraw that the test drives. `errors` is what the poller's `status()` reports per repository.
 */
const show = (options: { columns?: number; rows?: number; warning?: string | null; errors?: Record<string, string>; reloadHangs?: boolean } = {}): Screen => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  const refreshed: string[] = [];
  const opened: string[] = [];
  let quits = 0;
  let release = (): void => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const poller = {
    status: () => ({
      repos: store.trackedRepositories().map((repo) => ({ repo, lastSuccessAt: null, lastError: options.errors?.[repo] ?? null })),
      backedOffUntil: null,
    }),
    refreshRepo: async (repo: string): Promise<void> => {
      refreshed.push(repo);
      if (options.reloadHangs) await held;
    },
  };
  let redraw = (): void => {};
  const home = homeScreen({
    store,
    poller,
    clock,
    open: (url) => opened.push(url),
    quit: () => {
      quits += 1;
    },
    redraw: () => redraw(),
    warning: options.warning ?? null,
  });
  const app = createTestApp({
    columns: options.columns ?? 140,
    rows: options.rows ?? 24,
    view: (frame) => home.draw(frame),
    keys: (key, frame) => home.key(key, frame),
  });
  redraw = () => app.frame.redraw();
  // A repository nothing has fetched is asked for as it is drawn; let those promises settle.
  const settle = (): string[] => {
    app.frame.redraw();
    app.settle();
    return app.screen();
  };
  return {
    app,
    store,
    clock,
    refreshed,
    opened,
    quits: () => quits,
    release,
    screen: () => settle(),
    text: () => settle().join("\n"),
  };
};

/** A store with two repositories: one busy, one quiet, in Allowlist order. */
const busy = (screen: Screen): Screen => {
  screen.store.track("acme/busy");
  screen.store.track("acme/quiet");
  screen.store.putRepo(
    "acme/busy",
    listing(
      "acme/busy",
      [
        pr("acme/busy", 7, { title: "Fix the thing", checks: "FAILURE", reviewDecision: "CHANGES_REQUESTED", body: "# Why\n\nBecause it is broken." }),
        pr("acme/busy", 8, { title: "Someone else's", inFlight: false }),
      ],
      { openIssues: [issue("acme/busy", 12, { title: "Pin me" })] },
    ),
  );
  screen.store.putRepo("acme/quiet", listing("acme/quiet", [pr("acme/quiet", 1, { inFlight: false })]));
  screen.store.pin("acme/busy", 12);
  return screen;
};

test("Home groups In-flight PRs and then Pinned Issues under each repository, in Allowlist order", () => {
  const screen = busy(show());

  const lines = screen.screen();
  const text = screen.text();

  expect(lines.find((line) => line.includes("acme/busy"))).toContain("acme/busy");
  expect(text).not.toContain("acme/quiet");
  expect(text).not.toContain("Someone else's");
  // The repository's name, then its In-flight PR, then its Pinned Issue.
  const names = lines.map((line) => [line.includes("acme/busy"), line.includes("#7"), line.includes("#12")]);
  expect(names.findIndex(([header]) => header)).toBeLessThan(names.findIndex(([, seven]) => seven));
  expect(names.findIndex(([, seven]) => seven)).toBeLessThan(names.findIndex(([, , twelve]) => twelve));
});

test("an Item is two rows: the number and title, then the author, the age and the PR's flags", () => {
  // No Preview: it would sit beside the list and share the rows' lines.
  const screen = show({ columns: PREVIEW_MIN_COLUMNS - 1 });
  screen.store.track("acme/busy");
  screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing", checks: "FAILURE", reviewDecision: "CHANGES_REQUESTED" })]));

  const lines = screen.screen();
  const first = lines.findIndex((line) => line.includes("#7"));

  // The cursor is on the only Item, and its state icon sits beside the number.
  expect(lines[first]).toBe(`> ${NF.pullRequest} #7 Fix the thing`);
  // Four spaces under the number, then who opened it and when, then the flags' three slots.
  expect(lines[first + 1]?.trimStart()).toBe(`owner · 6m ago  ${NF.changes} ${NF.dot}`);
  expect(lines[first + 1]?.startsWith("    owner")).toBe(true);
});

test("a title that does not fit is cut with an ellipsis, and nothing runs past the screen", () => {
  const screen = show({ columns: 80 });
  screen.store.track("acme/busy");
  screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 314, { title: "feat(home): a title long enough that eighty columns cannot hold all of it" })]));

  const lines = screen.screen();
  const row = lines.find((line) => line.includes("#314"));

  expect(row).toContain("…");
  expect(row).not.toContain("all of it");
  for (const line of lines) expect([...line].length).toBeLessThanOrEqual(80);
});

test("the Preview hides under 100 columns and takes the right side at 100 and up", () => {
  const narrow = busy(show({ columns: PREVIEW_MIN_COLUMNS - 1 }));
  const wide = busy(show({ columns: PREVIEW_MIN_COLUMNS }));

  expect(narrow.text()).not.toContain("Preview");
  expect(wide.text()).toContain("Preview");
});

test("the Preview says the focused Item's state, ref, title, age, flags in words, Links and body", () => {
  const screen = show({ columns: 120 });
  screen.store.track("acme/busy");
  screen.store.putRepo(
    "acme/busy",
    listing("acme/busy", [
      pr("acme/busy", 7, {
        title: "Fix the thing",
        checks: "FAILURE",
        reviewDecision: "CHANGES_REQUESTED",
        body: "# Why\n\nBecause it is broken.",
        links: [
          { repo: "acme/busy", number: 12, kind: "mention" },
          { repo: "acme/quiet", number: 3, kind: "mention" },
        ],
      }),
    ]),
  );

  const text = screen.text();

  expect(text).toContain("acme/busy#7");
  expect(text).toContain("Fix the thing");
  expect(text).toContain("updated 6m ago");
  expect(text).toContain("changes requested");
  expect(text).toContain("checks failing");
  expect(text).toContain("2 Links");
  expect(text).toContain("Because it is broken.");
});

test("the Preview counts one Link as one Link", () => {
  const screen = show({ columns: 120 });
  screen.store.track("acme/busy");
  screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { links: [{ repo: "acme/busy", number: 12, kind: "mention" }] })]));

  expect(screen.text()).toContain("1 Link");
});

test("j and k move between Items, and the Preview follows", () => {
  const screen = busy(show({ columns: 120 }));

  screen.app.press("j");
  expect(screen.text()).toContain("Pin me");

  screen.app.press("k");
  expect(screen.text()).toContain("acme/busy#7");
});

/** The list's cursor is on `#number`: the row that starts with it. */
const focused = (screen: Screen, number: number): boolean => screen.text().includes(`> ${NF.pullRequest} #${number} `);

test("d and u move half a page, gg and G go to the ends, and the arrows move one", () => {
  const screen = show({ columns: PREVIEW_MIN_COLUMNS - 1, rows: 24 });
  screen.store.track("acme/busy");
  screen.store.putRepo("acme/busy", listing("acme/busy", Array.from({ length: 12 }, (_, i) => pr("acme/busy", i + 1, { title: `Item ${i + 1}` }))));

  screen.app.press("G");
  expect(focused(screen, 12)).toBe(true);

  // Half of the list's 21 rows is ten Items.
  screen.app.press("ctrl+u");
  expect(focused(screen, 2)).toBe(true);

  screen.app.press("g");
  screen.app.press("g");
  expect(focused(screen, 1)).toBe(true);

  screen.app.press("down");
  expect(focused(screen, 2)).toBe(true);

  screen.app.press("up");
  screen.app.press("d");
  expect(focused(screen, 11)).toBe(true);

  screen.app.press("u");
  expect(focused(screen, 1)).toBe(true);
});

test("J and K scroll the Preview's body, and D and U by half a page", () => {
  const screen = show({ columns: 120 });
  screen.store.track("acme/busy");
  const body = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the body.`).join("\n");
  screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { body })]));

  expect(screen.text()).toContain("Line 1 of the body.");

  screen.app.press("J");
  expect(screen.text()).not.toContain("Line 1 of the body.");

  screen.app.press("K");
  expect(screen.text()).toContain("Line 1 of the body.");

  screen.app.press("D");
  screen.app.press("U");
  expect(screen.text()).toContain("Line 1 of the body.");
});

test("p unpins the focused Pinned Issue, and a PR has nothing to unpin", () => {
  const screen = busy(show());
  screen.store.track("acme/quiet");
  screen.store.putRepo("acme/quiet", listing("acme/quiet", []));

  // The Pinned Issue is the second Item; the PR above it has nothing to unpin.
  screen.app.press("p");
  expect(screen.store.pins()).toEqual([{ repo: "acme/busy", number: 12 }]);

  screen.app.press("j");
  screen.app.press("p");

  expect(screen.store.pins()).toEqual([]);
  expect(screen.text()).not.toContain("#12");
});

test("o opens the focused Item on GitHub and y copies its link", () => {
  const screen = busy(show());

  screen.app.press("o");
  screen.app.press("y");

  expect(screen.opened).toEqual(["https://github.com/acme/busy/pull/7"]);
  expect(screen.app.copied()).toEqual(["https://github.com/acme/busy/pull/7"]);
});

test("R reloads every repository on screen, and the corner says reloading until they land", async () => {
  const screen = busy(show({ reloadHangs: true }));

  screen.app.press("R");

  expect(screen.refreshed).toEqual(["acme/busy"]);
  expect(screen.text()).toContain("reloading…");

  screen.release();
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(screen.text()).toContain("updated just now");
});

test("the corner says how old the oldest listing on screen is, reloading, or a rate limit", () => {
  const screen = show();
  screen.store.track("acme/busy");
  screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7)]));

  expect(screen.text()).toContain("updated just now");

  screen.clock.advance(40_000);
  expect(screen.text()).toContain("updated 40s ago");

  screen.clock.advance(59_000);
  expect(screen.text()).toContain("updated 1m ago");
});

test("a second front end's warning takes the footer until the first key, which does nothing else", () => {
  const screen = busy(show({ warning: "The website (pid 4821) also uses this store: both poll GitHub" }));

  expect(screen.text()).toContain("The website (pid 4821) also uses this store: both poll GitHub");

  screen.app.press("j");

  expect(screen.text()).not.toContain("also uses this store");
  // `j` only dismissed the warning: the Preview still shows the first Item.
  expect(screen.text()).toContain("acme/busy#7");
});

test("Home says which empty it is: no repositories, or none with anything to show", () => {
  const none = show();
  expect(none.text()).toContain("No Tracked Repositories yet.");
  expect(none.text()).toContain("bun src/main.ts track owner/name");

  const quiet = show();
  quiet.store.track("acme/quiet");
  quiet.store.putRepo("acme/quiet", listing("acme/quiet", []));
  expect(quiet.text()).toContain("No In-flight PRs or Pinned Issues in any Tracked Repository.");
});

test("a repository nothing has fetched says loading, and the poller is asked for it once", () => {
  const screen = show();
  screen.store.track("acme/new");

  expect(screen.text()).toContain("loading…");
  expect(screen.refreshed).toEqual(["acme/new"]);

  screen.screen();
  expect(screen.refreshed).toEqual(["acme/new"]);
});

test("a repository the poller failed says so under its rows", () => {
  const screen = busy(show({ errors: { "acme/busy": "HTTP 502" } }));

  expect(screen.text()).toContain("could not refresh: HTTP 502");
});

test("each state and flag is the website's octicon in the website's colour", () => {
  const screen = show();
  screen.store.track("acme/busy");
  screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { checks: "FAILURE", reviewDecision: "APPROVED" })]));

  const lines = screen.screen();
  const y = lines.findIndex((line) => line.includes("#7"));
  const x = lines[y]!.indexOf(NF.pullRequest);

  expect(screen.app.cell(x, y).text).toBe(NF.pullRequest);
  expect(screen.app.cell(x, y).fg).toBe(TONE.ok);
});

test("? opens the keys, and ? or escape closes them", () => {
  const screen = busy(show());

  screen.app.press("?");
  expect(screen.text()).toContain("move between Items");
  expect(screen.text()).toContain("reload every repository");

  screen.app.press("escape");
  expect(screen.text()).not.toContain("move between Items");

  screen.app.press("?");
  screen.app.press("?");
  expect(screen.text()).not.toContain("move between Items");
});

test("q and ctrl-c ask to end the app", () => {
  const screen = busy(show());

  screen.app.press("q");
  screen.app.press("ctrl+c");

  expect(screen.quits()).toBe(2);
});

test("a pasted q only dismisses the warning it finds: a paste is text, not keys", () => {
  const screen = busy(show({ warning: "The website (pid 4821) also uses this store: both poll GitHub" }));

  // Both characters arrive in one read, so neither is a keystroke of its own.
  screen.app.input("qq");

  expect(screen.quits()).toBe(0);
  expect(screen.text()).not.toContain("also uses this store");
});
