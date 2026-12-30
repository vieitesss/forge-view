import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { createTestApp, widthOf } from "tui";

import { countingStore } from "../counting-store.ts";
import { EPOCH, fakeClock, type FakeClock } from "../fake-clock.ts";
import { issue, listing, MINUTE, pr } from "../fixtures.ts";
import type { GhTransport } from "../github/index.ts";
import type { LocalBranch } from "../local/index.ts";
import { throwawayRepo, type ThrowawayRepo } from "../local/throwaway.ts";
import type { LocalRepoStatus } from "../poller/poller.ts";
import { settle } from "../settle.ts";
import { openStore } from "../store/index.ts";
import type { Store } from "../store/index.ts";
import { tuiParts } from "./app.ts";
import { NOTICE_MS } from "./chrome.ts";
import { expectCommentFits, paneOf, panesOf, writeDebugComment as writeComment } from "./debug-testing.ts";
import { NF } from "./icons.ts";
import { banded, click, spot, wheel } from "./mouse-testing.ts";
import { PRINTABLE } from "./printable.ts";

/** The transport the Search screen's Track check runs through: it answers with the repository it was asked about. */
const checking = (): GhTransport => async (request) => {
  const repo = request.path.replace(/^repos\//, "");
  return { status: 200, body: JSON.stringify({ full_name: repo }), stderr: "", headers: {} };
};

/** The transport of a Track GitHub would not make: the repository is not there, as GitHub answers. */
const refusing = (): GhTransport => async () => ({
  status: 404,
  body: JSON.stringify({ message: "Not Found" }),
  stderr: "",
  headers: {},
});

/** One Debug comment as the sink took it: the file's name, and the JSON that went into it. */
interface Written {
  fileName: string;
  text: string;
}

interface Tui {
  app: ReturnType<typeof createTestApp>;
  store: Store;
  /** The clock the screen reads: a test moves it to watch a notice's time run out. */
  clock: FakeClock;
  /** Every repository `refreshRepo` was asked for, in order. */
  refreshed: string[];
  /** Every URL `o` opened, in order. */
  opened: string[];
  /** Every Debug comment saved, in order. */
  written: Written[];
  /** The screen now, once the work a key started has landed. */
  show: () => Promise<string[]>;
  text: () => Promise<string>;
  /** Presses one key and answers the screen after it. */
  press: (shortcut: string) => Promise<string>;
  /** Types into whatever has the keys, and answers the screen after it. */
  type: (words: string) => Promise<string>;
}

/** The whole app over an in-memory store, wide enough that the box leaves the screen behind it in
 * view: Search's box is at most 100 columns, so a wider terminal shows what it was opened on. */
const build = (
  options: {
    columns?: number;
    rows?: number;
    githubTransport?: GhTransport;
    debug?: boolean;
    local?: () => LocalRepoStatus[];
  } = {},
): Tui => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  const refreshed: string[] = [];
  const opened: string[] = [];
  const written: Written[] = [];
  const parts = tuiParts({
    store,
    poller: {
      status: () => ({
        repos: store.trackedRepositories().map((repo) => ({ repo, lastSuccessAt: null, lastError: null })),
        backedOffUntil: null,
      }),
      refreshRepo: async (repo: string): Promise<void> => {
        refreshed.push(repo);
      },
      refreshMissing: () => {},
      backOff: () => {},
      refreshItem: async () => false,
      start: () => {},
      refreshLocal: async () => {},
      watchLocalBranch: () => () => {},
      watchDefaultBranch: () => () => {},
      localStatus: () => options.local?.() ?? [],
      subscribeLocalChanges: () => () => {},
    },
    clock,
    open: (url) => opened.push(url),
    githubTransport: options.githubTransport ?? checking(),
    // The test drives the redraw: no repeating tick is started.
    setTimer: () => () => {},
    debug: options.debug ? (fileName, text) => written.push({ fileName, text }) : undefined,
  });
  const app = createTestApp({ columns: options.columns ?? 160, rows: options.rows ?? 30, view: parts.view, keys: parts.key });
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
    clock,
    refreshed,
    opened,
    written,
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

/** A TUI whose Allowlist holds `acme/busy`: one In-flight PR, and one open Issue. */
const busy = async (options: { githubTransport?: GhTransport; columns?: number; rows?: number; debug?: boolean } = {}): Promise<Tui> => {
  const tui = build(options);
  tui.store.track("acme/busy");
  await tui.store.putRepo(
    "acme/busy",
    listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing" })], {
      openIssues: [issue("acme/busy", 280, { title: "Epic: provisioner reliability" })],
    }),
  );
  return tui;
};

/** The Search footer, which only a screen Search is up over is without. */
const SEARCH_FOOTER = "Search: type to filter";

/** The throwaway clones the tests built, cleaned up after each one. */
const repos: ThrowawayRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
});

/** A real clone with a GitHub remote, cleaned up after the test. */
const tempRepo = (): ThrowawayRepo => {
  const repo = throwawayRepo();
  repos.push(repo);
  return repo;
};

/** Lets the app's promises land until `done` holds, as a key's git work does. */
const until = async (done: () => boolean): Promise<void> => {
  for (let step = 0; step < 200 && !done(); step++) await settle();
  expect(done()).toBe(true);
};

/** A TUI whose `release` query finds the fourteen rows the picker draws in two groups: the ten PRs
 * one group holds, and the four Issues under them (the oldest last, so the list has a known end). */
const releasing = async (options: { rows: number; columns?: number; debug?: boolean }): Promise<Tui> => {
  const tui = build(options);
  tui.store.track("acme/busy");
  const prs = Array.from({ length: 10 }, (_, at) => pr("acme/busy", 101 + at, { title: `release pr ${101 + at}` }));
  const issues = Array.from({ length: 4 }, (_, at) =>
    issue("acme/busy", 201 + at, {
      title: `release issue ${201 + at}`,
      updatedAt: new Date(EPOCH - (2 + at) * MINUTE).toISOString(),
    }),
  );
  await tui.store.putRepo("acme/busy", listing("acme/busy", prs, { openIssues: issues }));
  return tui;
};

/** The Search box's bottom border, and the border cells its scroll mark leaves either side of it:
 * the corners are left out, as the mark sits between them. */
const markOnBottom = (lines: string[]): { before: number; after: number; words: string } => {
  const row = lines.find((line) => line.includes("┗") && line.includes("┛")) ?? "";
  const inner = row.slice(row.indexOf("┗") + 1, row.lastIndexOf("┛"));
  const [, before = "", words = "", after = ""] = /^(━*)(.*?)(━*)$/.exec(inner) ?? [];
  return { before: widthOf(before), after: widthOf(after), words };
};

/** The Search box over the `release` rows, its results focused and scrolled to their end, and the
 * screen that shows. */
const released = async (): Promise<{ tui: Tui; end: string }> => {
  const tui = await releasing({ rows: 24 });
  await tui.text();
  await tui.press("/");
  await tui.type("release");
  await tui.press("tab");
  return { tui, end: await tui.press("G") };
};

test("a tall terminal grows the box until every row a query finds shows, and a short one counts those past it", async () => {
  const tall = await releasing({ rows: 60 });
  await tall.text();
  await tall.press("/");
  const all = await tall.type("release");

  // The box grows with the terminal: the last group and its last row are drawn, and nothing is cut.
  expect(all).toContain("Issues");
  expect(all).toContain("release issue 204");
  expect(all).not.toContain("more lines");

  const short = await releasing({ rows: 24 });
  await short.text();
  await short.press("/");
  const cut = await short.type("release");

  // The rows the box has no room for are counted in its bottom border, as the Preview counts its own.
  expect(cut).not.toContain("release issue 204");
  expect(cut).toMatch(/↓ \d+ more lines/);

  // A row the keys move to comes into view, whole: `G` reaches the last one the box marked.
  await short.press("tab");
  expect(await short.press("G")).toContain("release issue 204");
});

test("a box scrolled to its end puts its one scroll mark in the middle of the bottom border", async () => {
  const { end } = await released();
  const mark = markOnBottom(end.split("\n"));

  // What lies above the box is the only thing past it, so the mark says that alone — centred on the
  // whole border between the corners, not in the left half of it.
  expect(mark.words).toMatch(/^ ↑ \d+ more lines? $/);
  expect(Math.abs(mark.before - mark.after)).toBeLessThanOrEqual(1);
});

test("a box scrolled partway says both counts in one label in the middle of the bottom border", async () => {
  const { tui } = await released();
  // Back up a row at a time until the box has lines on both sides of what it shows: the first step
  // back from its end that leaves it in the middle of its scroll.
  let middle = "";
  for (let step = 0; step < 20; step++) {
    middle = await tui.press("k");
    if (middle.includes("↓")) break;
  }
  const mark = markOnBottom(middle.split("\n"));

  // One label, both counts, and it is the whole border it is centred on.
  expect(mark.words).toMatch(/^ ↑ \d+ more lines? · ↓ \d+ more lines? $/);
  expect(Math.abs(mark.before - mark.after)).toBeLessThanOrEqual(1);
});

test("`ctrl-t` and `ctrl-g` reach the first and last result while typing, and with the results focused", async () => {
  const tui = await releasing({ rows: 30 });
  await tui.text();
  await tui.press("/");

  const typed = await tui.type("release");
  // The footer names the keys, and the query keeps what was typed.
  expect(typed).toContain("ctrl-t/ctrl-g ends");

  const last = await tui.press("ctrl+g");
  expect(last).toContain("enter open busy#204");
  expect(last).toContain("/ release▉");

  const first = await tui.press("ctrl+t");
  expect(first).toContain("enter open busy#101");
  expect(first).toContain("/ release▉");

  // The results answer the same two keys, beside `gg` and `G`.
  await tui.press("tab");
  expect(await tui.press("ctrl+g")).toContain("enter open busy#204");
  expect(await tui.press("ctrl+t")).toContain("enter open busy#101");
});

test("`/` opens Search over Home, whose panes give the heavy border up to the box", async () => {
  const tui = await busy();
  await tui.text();

  const text = await tui.press("/");
  const lines = text.split("\n");

  expect(text).toContain(SEARCH_FOOTER);
  // The trail is still Home's.
  expect(lines[0]).toContain("Home");
  // The box is where the keys went: heavy and square.
  const top = lines.findIndex((line) => line.includes(" Search "));
  const row = lines[top]!;
  const left = row.indexOf("┏");
  expect(left).toBeGreaterThan(0);
  expect(row.slice(left, left + 10)).toBe("┏  Search ");
  const bottom = lines.findIndex((line, y) => y > top && line.includes("┗"));
  expect(lines[bottom]![left]).toBe("┗");
  // Home stays drawn above, below and beside it, as it is without the keys: the list and the
  // Preview keep their single corners and muted sides, and no pane border under the box is heavy.
  const right = row.lastIndexOf("┓");
  const stray = lines.flatMap((line, y) =>
    [...line].flatMap((cell, x) => ("━┃┏┓┗┛".includes(cell) && !(x >= left && x <= right && y >= top && y <= bottom) ? [`${x},${y}`] : [])),
  );
  expect(stray).toEqual([]);
  expect(lines[1]![0]).toBe("┌");
  expect(lines[1]!.endsWith("┐")).toBe(true);
  for (const y of [1, 20, 27]) {
    expect(lines[y]![0]).toBe(y === 1 ? "┌" : y === 27 ? "└" : "│");
    expect(lines[y]![159]).toBe(y === 1 ? "┐" : y === 27 ? "┘" : "│");
  }
});

test("`/` opens Search over the Repository view, and `esc` goes back to it", async () => {
  const tui = await busy();
  await tui.text();
  await tui.press("r");

  const text = await tui.press("/");

  expect(text).toContain(SEARCH_FOOTER);
  // The repository's own tabs are still drawn under the box's edge.
  expect(text).toContain("PRs");

  const back = await tui.press("escape");
  expect(back).not.toContain(SEARCH_FOOTER);
  expect(back.split("\n")[0]).toContain("Home › acme/busy");
});

test("every printable key goes to the query, not to the keys the app keeps", async () => {
  const tui = await busy();
  await tui.press("/");

  // `q`, `h`, `/` and `?` quit, go back, search and open the help everywhere else; in Search's query
  // every printable key is text. The row shows about 90 columns, so the keys go in three runs.
  for (const run of [PRINTABLE.slice(0, 32), PRINTABLE.slice(32, 64), PRINTABLE.slice(64)]) {
    await tui.press("ctrl+u");
    const text = await tui.type(run);

    expect(text).toContain(`/ ${run}`);
    expect(text).toContain(SEARCH_FOOTER);
    expect(text.split("\n")[0]).toContain("Home");
  }
});

test("`esc` closes Search and returns to the screen it was opened from", async () => {
  const tui = await busy();
  await tui.press("/");
  await tui.type("q");

  const text = await tui.press("escape");

  expect(text).not.toContain(SEARCH_FOOTER);
  // Home's own footer, and Home's trail.
  expect(text).toContain("j/k move");
  expect(text.split("\n")[0]).toContain("Home");
});

test("`enter` on a repository result takes Search's place, so `esc` there returns to the opener", async () => {
  const tui = await busy();
  await tui.press("/");
  await tui.type("acme/busy");

  const text = await tui.press("enter");

  expect(text).not.toContain(SEARCH_FOOTER);
  expect(text.split("\n")[0]).toContain("Home › acme/busy");

  const back = await tui.press("escape");
  expect(back.split("\n")[0]).toContain("Home");
  expect(back.split("\n")[0]).not.toContain("acme/busy");
});

test("`enter` on the offer to track tracks it, asks the poller and opens its Repository view", async () => {
  const tui = await busy();
  await tui.press("/");
  await tui.type("acme/new");

  const text = await tui.press("enter");

  expect(tui.store.trackedRepositories()).toContain("acme/new");
  expect(tui.refreshed).toContain("acme/new");
  // One enter tracks and opens the view, in Search's place: `esc` goes back to Search's own opener.
  expect(text).not.toContain(SEARCH_FOOTER);
  expect(text.split("\n")[0]).toContain("Home › acme/new");

  const back = await tui.press("escape");
  expect(back.split("\n")[0]).toContain("Home");
});

test("a Track GitHub would not make says why in an Error popup, until the next key", async () => {
  const tui = await busy({ githubTransport: refusing() });
  await tui.press("/");
  await tui.type("acme/nope");

  const refused = await tui.press("enter");

  expect(refused).toContain("╭  Error  ");
  expect(refused).toContain("acme/nope not found, or you have no access");
  expect(refused.split("\n").at(-1)).not.toContain("not found, or you have no access");
  expect(tui.store.trackedRepositories()).not.toContain("acme/nope");

  // The next key puts the words away and the sketch's footer is back.
  const next = await tui.press("tab");
  expect(next).not.toContain("not found, or you have no access");
  expect(next).toContain(SEARCH_FOOTER);
});

test("a Track GitHub would not make leaves the popup on its own once its time is up", async () => {
  const tui = await busy({ githubTransport: refusing() });
  await tui.press("/");
  await tui.type("acme/nope");

  const refused = await tui.press("enter");
  expect(refused).toContain("acme/nope not found, or you have no access");
  expect(refused.split("\n").at(-1)).toContain(SEARCH_FOOTER);

  // Where the deadline falls is chrome.ts's rule: here the sketch just reads it on a draw, and the
  // frame past it has its own footer back, with no key pressed.
  tui.clock.advance(NOTICE_MS * 2);
  const gone = await tui.text();
  expect(gone).not.toContain("not found, or you have no access");
  expect(gone).toContain(SEARCH_FOOTER);
});

test("a second `enter` while the offer's Track is in flight tracks it once", async () => {
  // The Track GitHub is checking, landed by the test once both keys have been pressed.
  const landing: Array<() => void> = [];
  const asked: string[] = [];
  const tui = await busy({
    githubTransport: async (request) => {
      const repo = request.path.replace(/^repos\//, "");
      asked.push(repo);
      await new Promise<void>((resolve) => landing.push(resolve));
      return { status: 200, body: JSON.stringify({ full_name: repo }), stderr: "", headers: {} };
    },
  });
  await tui.press("/");
  await tui.type("acme/new");

  // The offer is still the row under the cursor while the first Track is unanswered.
  tui.app.press("enter");
  tui.app.press("enter");
  for (const land of landing) land();
  const text = await tui.text();

  // One Track write per offer: one gh check, one poller refresh, one Repository view.
  expect(asked).toEqual(["acme/new"]);
  expect(tui.refreshed).toContain("acme/new");
  expect(tui.store.trackedRepositories()).toContain("acme/new");
  expect(text.split("\n")[0]).toContain("Home › acme/new");
});

test("a Track the transport threw out of says why in an Error popup, until the next key", async () => {
  const tui = await busy({
    githubTransport: async () => {
      throw new Error("gh threw");
    },
  });
  await tui.press("/");
  await tui.type("acme/new");

  const refused = await tui.press("enter");

  expect(refused).toContain("╭  Error  ");
  expect(refused).toContain("Couldn't reach GitHub, try again");
  expect(refused.split("\n").at(-1)).not.toContain("Couldn't reach GitHub");
  expect(tui.store.trackedRepositories()).not.toContain("acme/new");

  const next = await tui.press("tab");
  expect(next).not.toContain("Couldn't reach GitHub");
  expect(next).toContain(SEARCH_FOOTER);
});

test("Search draws an open PR's cached review, checks and Copilot flags", async () => {
  const tui = await busy();
  await tui.store.putRepo(
    "acme/busy",
    listing("acme/busy", [
      pr("acme/busy", 7, {
        title: "Fix the thing",
        reviewDecision: "APPROVED",
        checks: "FAILURE",
        copilot: { verdict: "yellow", pending: false },
      }),
    ]),
  );
  await tui.press("/");
  const text = await tui.type("Fix");

  const row = text.split("\n").find((line) => line.includes("busy#7")) ?? "";
  expect(row).toContain(NF.approved);
  expect(row).toContain(NF.dot);
  expect(row).toContain(NF.copilot);
});

test("`enter` on an Item result opens its page in Search's place", async () => {
  const tui = await busy();
  await tui.press("/");
  await tui.type("Fix");

  const text = await tui.press("enter");

  // The Item page took Search's place: Search's footer and box are gone, and the trail is Home's,
  // with the repository the Item is in joined to its number.
  expect(text).not.toContain(SEARCH_FOOTER);
  expect(text.split("\n")[0]).toContain("Home › acme/busy#7");
});

test("Search finds a Local branch by part of its name, and enter opens its page", async () => {
  const repo = tempRepo();
  const branch: LocalBranch = {
    repository: repo.remote,
    branch: repo.branch,
    worktreePath: repo.main,
    worktreeFolder: repo.branch,
    head: "HEAD",
    baseSha: null,
    lastPushed: null,
    lastPushedFallback: false,
    prHeadMissing: false,
    unpushedCount: 0,
    dirty: false,
    prNumber: null,
    prunable: false,
  };
  const tui = build({ local: () => [{ repo: repo.remote, branches: [branch], lastError: null }] });
  tui.store.track(repo.remote);
  await tui.show();
  await tui.press("/");
  const found = await tui.type("feat");

  expect(found).toContain("Local branches");
  expect(found).toContain(repo.branch);
  expect(found).toContain(repo.remote);

  const text = await tui.press("enter");

  expect(text).not.toContain(SEARCH_FOOTER);
  expect(text.split("\n")[0]).toContain(`Home › ${repo.remote} › ${repo.branch}`);
});

/** A TUI of `columns` with two Local branches, `first` and `second`, and `openBranch` to open one of
 * them through Search, over the page on screen. */
const twoBranches = (columns: number): { tui: Tui; openBranch: (name: string) => Promise<string> } => {
  // The worktree is not there: the page draws its panes without a git read to wait for.
  const branch: LocalBranch = {
    repository: "acme/busy",
    branch: "first",
    worktreePath: "/nowhere/first",
    worktreeFolder: "first",
    head: "a".repeat(40),
    baseSha: null,
    lastPushed: null,
    lastPushedFallback: false,
    prHeadMissing: false,
    unpushedCount: 0,
    dirty: false,
    prNumber: null,
    prunable: false,
  };
  const branches = [branch, { ...branch, branch: "second" }];
  const tui = build({ columns, local: () => [{ repo: "acme/busy", branches, lastError: null }] });
  tui.store.track("acme/busy");
  return {
    tui,
    openBranch: async (name) => {
      await tui.press("/");
      await tui.type(name);
      return tui.press("enter");
    },
  };
};

test("a Local branch page under another shows the History choice made on the one above it", async () => {
  const { tui, openBranch } = twoBranches(160);
  await openBranch("first");
  expect(await tui.press("2")).toContain("┏ 2 History");

  expect((await openBranch("second")).split("\n")[0]).toContain("› second");
  await tui.press("H");
  const back = await tui.press("q");

  expect(back.split("\n")[0]).toContain("Home › acme/busy › first");
  expect(back).toContain("─ 2 History");
  expect(back).not.toMatch(/[┌┏] 2 History/u);
  expect(back).toContain("┏ 3 Diff");
});

for (const columns of [160, 120]) {
  test(`at ${columns} columns a Local branch page under another shows the Files choice made on the one above it`, async () => {
    const { tui, openBranch } = twoBranches(columns);
    await openBranch("first");
    expect(await tui.press("4")).toContain("┏ 4 Files");

    expect((await openBranch("second")).split("\n")[0]).toContain("› second");
    await tui.press("F");
    const back = await tui.press("q");

    expect(back.split("\n")[0]).toContain("Home › acme/busy › first");
    expect(back).not.toMatch(/[┌┏] 4 Files/u);
    expect(back).toMatch(/┏ 3 /u);
  });
}

test("at 120 columns a Local branch page under another shows the tree's width chosen on the one above it", async () => {
  const { tui, openBranch } = twoBranches(120);
  const treeColumns = (screen: string): number => /[┌┏] 4 Files.*?[┐┓]/u.exec(screen)![0].length;
  const share = treeColumns(await openBranch("first"));
  await openBranch("second");
  await tui.press(">");
  expect(treeColumns(await tui.press("q"))).toBe(share + 4);

  await openBranch("second");
  await tui.press("=");
  expect(treeColumns(await tui.press("q"))).toBe(share);
});

test("`enter` on a prunable Local branch result opens nothing, so no git runs in it", async () => {
  const branch: LocalBranch = {
    repository: "acme/busy",
    branch: "9623535",
    worktreePath: "/private/tmp/fs-cli-330",
    worktreeFolder: "fs-cli-330",
    head: "a".repeat(40),
    baseSha: null,
    lastPushed: null,
    lastPushedFallback: false,
    prHeadMissing: false,
    unpushedCount: 0,
    dirty: false,
    prNumber: null,
    prunable: true,
  };
  const tui = build({ local: () => [{ repo: "acme/busy", branches: [branch], lastError: null }] });
  tui.store.track("acme/busy");
  await tui.show();
  await tui.press("/");
  const found = await tui.type("9623535");

  expect(found).toContain("Local branches");
  const text = await tui.press("enter");
  expect(text).toContain(SEARCH_FOOTER);
  expect(text.split("\n")[0]).not.toContain("Home › acme/busy › 9623535");
});

test("`p` pins the Issue under the cursor through the store", async () => {
  const tui = await busy();
  await tui.press("/");
  await tui.type("Epic");
  await tui.press("tab");

  await tui.press("p");

  expect(tui.store.pins()).toEqual([{ repo: "acme/busy", number: 280 }]);
});

test("`x` asks for `y`, and then untracks the repository through the store", async () => {
  const tui = await busy();
  await tui.press("/");
  await tui.type("acme/busy");
  await tui.press("tab");

  const asking = await tui.press("x");
  expect(asking).toContain("Untrack acme/busy? y/n");
  expect(tui.store.trackedRepositories()).toContain("acme/busy");

  const text = await tui.press("y");
  expect(tui.store.trackedRepositories()).not.toContain("acme/busy");
  expect(text).not.toContain("Untrack acme/busy?");
});

test("untracking a repository ends a `ctrl-r` walk, so its queries are not recalled from it", async () => {
  const tui = await busy();
  tui.store.track("acme/other");
  tui.store.rememberQuery("Epic", "acme/busy");
  tui.store.rememberQuery("acme", "acme/other");
  await tui.press("/");
  expect(queryRow(await tui.press("ctrl+r"))).toBe("acme▉");
  await tui.press("tab");
  expect(await tui.press("x")).toContain("Untrack acme/busy? y/n");
  await tui.press("y");

  expect(queryRow(await tui.press("ctrl+r"))).toBe("acme");
  expect(queryRow(await tui.press("ctrl+r"))).toBe("acme");
});

test("a path query offers to track its clone, and enter tracks its repository first and keeps Search open", async () => {
  const repo = tempRepo();
  let reached!: () => void;
  let land!: () => void;
  const atTransport = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const landed = new Promise<void>((resolve) => {
    land = resolve;
  });
  const asked: string[] = [];
  const tui = await busy({
    githubTransport: async (request) => {
      const remote = request.path.replace(/^repos\//, "");
      asked.push(remote);
      reached();
      await landed;
      return { status: 200, body: JSON.stringify({ full_name: remote }), stderr: "", headers: {} };
    },
  });
  await tui.press("/");
  const offered = await tui.type(repo.main);

  // The path is the only row, offered as a clone to track rather than as a repository.
  expect(offered).toContain("Track this clone");
  expect(offered).toContain("not tracked");

  // The Track check is unanswered: the footer says it is tracking and the store has neither yet.
  tui.app.press("enter");
  await atTransport;
  const running = await tui.text();
  expect(running).toContain(`Tracking clone ${repo.main}`);
  expect(running.split("\n").at(-1)).toContain(`Tracking clone ${repo.main}`);
  expect(tui.store.trackedRepositories()).not.toContain(repo.remote);
  expect(tui.store.clones(repo.remote)).toEqual([]);

  land();
  const tracked = await tui.text();
  expect(asked).toEqual([repo.remote]);
  expect(tui.store.trackedRepositories()).toContain(repo.remote);
  expect(tui.store.clones(repo.remote)).toEqual([repo.main]);
  expect(tui.refreshed).toContain(repo.remote);
  // The notice names the clone and its repository, and Search stays open with the clone now tracked.
  expect(tracked).toContain("╭  Notice  ");
  expect(tracked).toContain(`Tracked clone ${repo.main} in ${repo.remote}`);
  expect(tracked.split("\n").at(-1)).not.toContain(`Tracked clone ${repo.main} in ${repo.remote}`);
  expect(tracked).toContain(`/ ${repo.main}`);
});

test("a path that is not a clone says why in an Error popup, until its time is up", async () => {
  const tui = await busy();
  const missing = join("/", "forge-view-no-such-clone", String(process.pid));
  await tui.press("/");
  const offered = await tui.type(missing);
  expect(offered).toContain("Track this clone");

  const refused = await tui.press("enter");
  expect(refused).toContain("╭  Error  ");
  expect(refused).toContain(`no such path: ${missing}`);
  expect(refused.split("\n").at(-1)).not.toContain(`no such path: ${missing}`);
  expect(tui.store.trackedRepositories()).not.toContain("acme/widgets");
  expect(refused).toContain(`/ ${missing}`);

  // The notice leaves on its own once its time is up, as a refused Track does.
  tui.clock.advance(NOTICE_MS * 2);
  const gone = await tui.text();
  expect(gone).not.toContain(`no such path: ${missing}`);
  expect(gone).toContain(SEARCH_FOOTER);
});

test("a tracked clone row says it is tracked, and enter only says so again", async () => {
  const repo = tempRepo();
  const tui = await busy();
  tui.store.track(repo.remote);
  tui.store.trackClone(repo.remote, repo.main);
  await tui.press("/");
  const shown = await tui.type(repo.main);

  expect(shown).toContain("Tracked clone");
  expect(shown).toContain("tracked");

  const text = await tui.press("enter");
  expect(text).toContain("╭  Notice  ");
  expect(text).toContain(`Tracked clone ${repo.main}`);
  expect(text.split("\n").at(-1)).not.toContain(`Tracked clone ${repo.main}`);
  expect(text).toContain(`/ ${repo.main}`);
  expect(tui.store.clones(repo.remote)).toEqual([repo.main]);
});

test("`x` then `y` on a tracked clone untracks only that clone, and any other key cancels", async () => {
  const repo = tempRepo();
  const tui = await busy();
  tui.store.track(repo.remote);
  tui.store.trackClone(repo.remote, repo.main);
  await tui.press("/");
  await tui.type(repo.main);
  await tui.press("tab");

  const asking = await tui.press("x");
  expect(asking).toContain(`Untrack clone ${repo.main}? Notes and files stay.`);
  expect(tui.store.clones(repo.remote)).toEqual([repo.main]);

  // Any key but `y` cancels the question and leaves the clone tracked.
  const cancelled = await tui.press("n");
  expect(cancelled).not.toContain("Untrack clone");
  expect(tui.store.clones(repo.remote)).toEqual([repo.main]);

  await tui.press("x");
  await tui.press("y");
  await until(() => tui.store.clones(repo.remote).length === 0);
  const untracked = await tui.text();
  expect(tui.store.clones(repo.remote)).toEqual([]);
  expect(tui.store.trackedRepositories()).toContain(repo.remote);
  expect(untracked).toContain("Track this clone");
  expect(untracked).toContain(SEARCH_FOOTER);
});

test("a refused untrack of a clone says why as a notice and leaves it tracked", async () => {
  const tui = await busy();
  const missing = join("/", "forge-view-no-such-clone", String(process.pid));
  tui.store.track("acme/widgets");
  tui.store.trackClone("acme/widgets", missing);
  await tui.press("/");
  await tui.type(missing);
  await tui.press("tab");
  await tui.press("x");

  const refused = await tui.press("y");

  expect(refused).toContain("╭  Error  ");
  expect(refused).toContain(`no such path: ${missing}`);
  expect(refused.split("\n").at(-1)).not.toContain(`no such path: ${missing}`);
  expect(tui.store.clones("acme/widgets")).toEqual([missing]);
  expect(refused).toContain(`/ ${missing}`);

  tui.clock.advance(NOTICE_MS * 2);
  const gone = await tui.text();
  expect(gone).not.toContain("no such path:");
  expect(gone).toContain(SEARCH_FOOTER);
});

test("`y` copies the result's GitHub link and raises the popup", async () => {
  const tui = await busy();
  await tui.press("/");
  await tui.type("acme/busy");
  await tui.press("tab");

  const text = await tui.press("y");

  // The popup is the shared floating box: titled `Copied`, holding the link it copied.
  expect(text).toContain("Copied");
  expect(text).toContain("https://github.com/acme/busy");
  expect(text).not.toContain("Copied https://github.com/acme/busy");
});

test("`o` opens the result on GitHub", async () => {
  const tui = await busy();
  await tui.press("/");
  await tui.type("acme/busy");
  await tui.press("tab");

  await tui.press("o");

  expect(tui.opened).toEqual(["https://github.com/acme/busy"]);
});

test("`?` after a half `g` is still the app's, though the chord's `g` was put away", async () => {
  const tui = await busy();
  await tui.press("/");
  await tui.type("acme/busy");
  await tui.press("tab");

  // `g` waits for its second, so this `?` forgets the half chord: forgetting it is no frame Search
  // can draw, so the key is the app's, and the app opens the keys as it does on every screen.
  await tui.press("g");
  expect(await tui.press("?")).toContain("Keys on Search");
});

test("`?` with the results focused shows the keys Search answers", async () => {
  const tui = await busy();
  await tui.press("/");
  await tui.type("acme/busy");
  await tui.press("tab");

  const text = await tui.press("?");

  expect(text).toContain("Keys on Search");
  expect(text).toContain("type at the query's caret");
  // `x` untracks either a repository or one clone.
  expect(text).toContain("untrack the repository or the clone");
  // The query edits like a shell line, and the help says which keys do it.
  expect(text).toContain("← →, alt-← alt-→");
  expect(text).toContain("home end, ctrl-a ctrl-e");
  expect(text).toContain("gg / G, ctrl-t ctrl-g");
  // The keys that reach past Search, under the section every screen's help opens with.
  expect(text).toContain("Everywhere");
  expect(text).toMatch(/\/\s+back to the query/);
});

/** Search alone over an empty store, through the app's key path and drawn frame: the app is what
 * answers a key the screen leaves alone, so what the app says of a key is what happens to it. */
const onlySearch = (): {
  app: ReturnType<typeof createTestApp>;
  /** Whether the app took the last key pressed. */
  took: () => boolean;
  /** The screen as lines, once the frame the key asked for is drawn. */
  lines: () => string[];
} => {
  const clock = fakeClock();
  const parts = tuiParts({
    store: openStore(":memory:", clock),
    poller: {
      status: () => ({ repos: [], backedOffUntil: null }),
      refreshRepo: async () => {},
      refreshMissing: () => {},
      backOff: () => {},
      refreshItem: async () => false,
      start: () => {},
      refreshLocal: async () => {},
      watchLocalBranch: () => () => {},
      watchDefaultBranch: () => () => {},
      localStatus: () => [],
      subscribeLocalChanges: () => () => {},
    },
    clock,
    open: () => {},
    // The test drives the redraw: no repeating tick is started.
    setTimer: () => () => {},
  });
  let took = false;
  const app = createTestApp({
    columns: 120,
    rows: 30,
    view: parts.view,
    keys: (pressed, frame) => (took = parts.key(pressed, frame)),
  });
  app.press("/");
  return {
    app,
    took: () => took,
    lines: () => {
      app.settle();
      return app.screen();
    },
  };
};

test("a key that only moves the caret redraws it, and is the overlay's to answer", () => {
  const { app } = onlySearch();
  /** The query row. */
  const row = (): string => app.screen().find((line) => line.includes("/ ")) ?? "";
  /** What the caret drew in inverse video: the character it stands on, or nothing past the end. */
  const caret = (): string => {
    const y = app.screen().indexOf(row());
    const at = row().indexOf("/ abc") + 2;
    return Array.from({ length: 4 }, (_, step) => app.cell(at + step, y))
      .filter((cell) => cell.inverse)
      .map((cell) => cell.text)
      .join("");
  };

  app.type("abc");
  app.settle();
  expect(row()).toContain("/ abc▉");

  // Every key that only moves the caret draws it where it left it: the screen answers the key
  // itself, instead of leaving it to the app to answer and the frame where it was.
  app.press("left");
  app.settle();
  expect(caret()).toBe("c");

  app.press("right");
  app.settle();
  expect(caret()).toBe("");
  expect(row()).toContain("/ abc▉");

  app.press("home");
  app.settle();
  expect(caret()).toBe("a");

  app.press("end");
  app.settle();
  expect(caret()).toBe("");
  expect(row()).toContain("/ abc▉");

  app.press("alt+left");
  app.settle();
  expect(caret()).toBe("a");

  app.press("alt+right");
  app.settle();
  expect(caret()).toBe("");
  expect(row()).toContain("/ abc▉");
});

test("every key that edits the query is the overlay's own, and draws the frame again", () => {
  const { app, took, lines } = onlySearch();
  /** Presses one key, and answers what the app made of it: taken, and drawn again. */
  const edit = (shortcut: string): void => {
    const before = lines().join("\n");
    app.press(shortcut);
    expect(took(), `${shortcut} is the overlay's`).toBe(true);
    expect(lines().join("\n"), `${shortcut} draws the query again`).not.toBe(before);
  };

  app.type("abc");
  // The caret's keys, then the query's own: each one leaves the row drawn where it now stands.
  edit("left");
  edit("right");
  edit("alt+left");
  edit("alt+right");
  edit("home");
  edit("end");
  edit("backspace");
  edit("ctrl+w");
  // A typed character, which starts the results again.
  edit("x");
});

test("a key Search has nothing for is the app's to answer", () => {
  const { app, took } = onlySearch();
  app.type("x");
  app.press("backspace");
  expect(took(), "backspace empties the query").toBe(true);

  // Nothing to move through, so nothing moves: the overlay leaves these to the app, which does not
  // answer them either, rather than claiming a frame of its own for a state it did not change.
  for (const shortcut of ["down", "up", "ctrl+t", "ctrl+g"]) {
    app.press(shortcut);
    expect(took(), `${shortcut} is the app's`).toBe(false);
  }
});

test("Search builds its index once a pass, and a keystroke matches the query in the one it built", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  await store.putRepo(
    "acme/busy",
    listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing" })], { openIssues: [issue("acme/busy", 280)] }),
  );
  const counted = countingStore(store);
  const parts = tuiParts({
    store: counted.store,
    poller: {
      status: () => ({ repos: [], backedOffUntil: null }),
      refreshRepo: async () => {},
      refreshMissing: () => {},
      backOff: () => {},
      refreshItem: async () => false,
      start: () => {},
      refreshLocal: async () => {},
      watchLocalBranch: () => () => {},
      watchDefaultBranch: () => () => {},
      localStatus: () => [],
      subscribeLocalChanges: () => () => {},
    },
    clock,
    open: () => {},
    // The test drives the redraw: no repeating tick is started.
    setTimer: () => () => {},
  });
  const app = createTestApp({ columns: 120, rows: 30, view: parts.view, keys: parts.key });
  app.press("/");

  // One pass is the body, then the footer and the hints the app draws after it: one index for all
  // three, so Search reads the store once, beside Home under it.
  counted.reset();
  app.frame.redraw();
  app.settle();
  expect(counted.calls("trackedRepositories")).toBe(2);
  expect(counted.calls("getRepo")).toBe(2);

  // A keystroke changes only the query: it matches the pass's index, and the draw after it is one
  // fresh pass of Home and Search, never a second read for the key itself.
  counted.reset();
  app.press("f");
  expect(counted.calls("trackedRepositories")).toBe(2);
  expect(counted.calls("getRepo")).toBe(2);
  expect(app.screen().join("\n")).toContain("enter open busy#7");

  // The draw after a store change builds the index again, so the pass reads what it holds now.
  counted.reset();
  store.track("acme/new");
  app.frame.redraw();
  app.settle();
  expect(counted.calls("trackedRepositories")).toBe(2);
  expect(counted.calls("getRepo")).toBe(4);
});

// The whole screen, so a layout change shows in the diff as the screen it draws (as in home.test.ts).
test("Search draws the whole screen over Home", async () => {
  const tui = await busy();
  await tui.text();
  await tui.press("/");

  const text = await tui.type("fix");

  expect(text.split("\n").map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home                                                                                                                                            fetched just now
    ┌ Your PRs and Issues ───────                                                                                                      ────────────────────────────┐
    │acme/busy  ───────────────── ┏  Search  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ 1 results ┓                             │
    │   #7 Fix the thing         ┃  / fix▉                                                                                          ┃                             │
    │    owner · 6m ago           ┃──────────────────────────────────────────────────────────────────────────────────────────────────┃                             │
    │                             ┃  Pull requests                                                                                  1┃                             │
    │                             ┃   busy#7         Fix the thing                                                           6m ago┃                             │
    │                             ┃                                                                                                  ┃                             │
    │                             ┃                                                                                                  ┃                             │
    │                             ┃                                                                                                  ┃                             │
    │                             ┃                                                                                                  ┃                             │
    │                             ┃                                                                                                  ┃                             │
    │                             ┃                                                                                                  ┃                             │
    │                             ┃                                                                                                  ┃                             │
    │                             ┃                                                                                                  ┃                             │
    │                             ┃                                                                                                  ┃                             │
    │                             ┃                                                                                                  ┃                             │
    │                             ┃                                                                                                  ┃                             │
    │                             ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛                             │
    │                                                                                                                                                              │
    │                                                                                     │ │                                                                      │
    │                                                                                     │ │                                                                      │
    │                                                                                     │ │                                                                      │
    │                                                                                     │ │                                                                      │
    │                                                                                     │ │                                                                      │
    │                                                                                     │ │                                                                      │
    │                                                                                     │ │                                                                      │
    └─────────────────────────────────────────────────────────────────────────────────────┘ └──────────────────────────────────────────────────────────────────────┘
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    Search: type to filter · enter open busy#7 · tab focus results · esc close"
  `);
});

test("the box blanks a one-cell gap around itself, so Home stays drawn beside Search", async () => {
  const tui = await busy();
  await tui.text();
  await tui.press("/");

  const lines = (await tui.type("fix")).split("\n");
  const top = lines.findIndex((line) => line.includes("/ fix")) - 1;
  expect(top).toBeGreaterThan(0);
  const left = lines[top]!.indexOf("┏");
  const right = lines[top]!.lastIndexOf("┓");
  const bottom = lines.findIndex((line, y) => y > top && line.includes("┗"));
  expect(bottom - top).toBeGreaterThan(3);

  // The row beside the box keeps Home's list text past the gap: one blank column before the box,
  // one past it, and the Preview's frame still drawn to the right of that.
  const beside = lines[top + 1]!;
  expect(beside.slice(0, left - 1)).toContain("Fix the thing");
  expect(beside[left - 1]).toBe(" ");
  expect(beside[right + 1]).toBe(" ");
  expect(beside.endsWith("│")).toBe(true);

  // The rows directly above and below the box are blank across its width plus one column a side,
  // and the screen `/` was pressed on is still drawn past the gap.
  for (const y of [top - 1, bottom + 1]) {
    expect(lines[y]!.slice(left - 1, right + 2).trim()).toBe("");
  }
  expect(lines[0]).toContain("Home");
  expect(lines[top - 1]!.slice(0, left - 1)).toContain("─");
  expect(lines[top - 1]!.endsWith("┐")).toBe(true);
  expect(lines[bottom + 1]!.startsWith("│")).toBe(true);
  expect(lines[bottom + 1]!.endsWith("│")).toBe(true);
});

test("a double-width glyph at the gap's edge is blanked whole, so no half glyph is left", async () => {
  // A terminal set for CJK draws a Nerd Font icon two cells wide. At 110 columns Search's box
  // starts at 5, so the gap's outer edge is 4 and Home's first item row (row 3, under the box) has
  // its icon across both: blanking must take the icon's cell to the left of the gap too.
  const tui = await busy({ columns: 110 });
  tui.app.frame.cells.ambiguousWidth = 2;
  await tui.text();
  await tui.press("/");
  await tui.type("fix");

  expect(tui.app.cell(3, 3).text).toBe(" ");
  expect(tui.app.cell(4, 3).text).toBe(" ");
  expect(tui.app.cell(5, 3).text).toBe("┃");
});

test("`?` names the screen and groups its keys, and lists every key Search answers, at 80 and at 160 columns", async () => {
  for (const columns of [80, 160]) {
    const tui = await busy({ columns, rows: 40 });
    await tui.text();
    await tui.press("/");
    await tui.type("acme/busy");
    await tui.press("tab");

    const box = await tui.press("?");

    expect(box).toContain("Keys on Search");
    expect(box).toContain("? or esc close");
    expect(box).toContain("Help: ? or esc close");
    for (const name of ["Everywhere", "Search"]) expect(box).toContain(name);
    // Every key Search answers, once: the ones that reach past it, then its own.
    for (const key of [
      "/",
      "?",
      "q",
      "esc ctrl-c",
      "letters",
      "← →, alt-← alt-→",
      "home end, ctrl-a ctrl-e",
      "ctrl-← ctrl-→",
      "backspace delete",
      "ctrl-d alt-d, ctrl-k",
      "ctrl-u ctrl-w, alt-backspace",
      "tab",
      "ctrl-n ctrl-p, ↓ ↑",
      "j k",
      "d u, ctrl-d ctrl-u",
      "gg / G, ctrl-t ctrl-g",
      "enter l",
      "p",
      "x",
      "o",
      "y",
      "ctrl-u ctrl-w",
    ]) {
      expect(box).toContain(key);
    }
  }
});

test("`ctrl-o` while typing a query writes Search's query and field in the stack, and the panes it drew", async () => {
  const tui = await busy({ debug: true });
  await tui.text();
  await tui.press("/");
  await tui.type("fix");
  const was = await tui.text();

  const comment = await writeComment(tui, "the results row draws fine");
  const text = (tui.written.at(-1) as Written).text;

  expect(comment["term"]).toEqual([160, 30]);
  // The screen Search sits over keeps its entry, and Search says its query and the field it keeps.
  expect(comment["stack"]).toEqual([{ s: "home" }, { s: "search", q: "fix" }]);
  expect(panesOf(comment)).toEqual(["top", "query", "results", "remark", "foot"]);
  // The query field is the floating box: heavy square border, title, and the query as data.
  expect(paneOf(comment, "query")).toEqual({
    p: "query",
    b: [30, 2, 100, 17],
    bd: "s",
    in: [0, 0, 0, 2],
    t: "Search",
    rows: ["fix"],
  });
  // The results are the box inside it: where the cursor is, and the rows as data with Mark codes.
  const results = paneOf(comment, "results");
  expect(results).toMatchObject({
    p: "results",
    b: [31, 5, 98, 13],
    in: [0, 0, 0, 2],
    cur: 1,
    rows: [
      ["h", "Pull requests", 1],
      ["acme/busy#7", "o rv=rq", "Fix the thing", "6m ago"],
    ],
  });
  expect(results["sc"]).toBeUndefined();
  // The comment is shorter than the frame it describes and carries no drawn border.
  expect(text.length).toBeLessThan(was.length);
  expect(text).not.toContain("┃");
});

test("a Search result title the box cuts keeps its whole text in `cut`", async () => {
  const tui = build({ debug: true, columns: 80, rows: 24 });
  tui.store.track("acme/busy");
  const title = "A title long enough that the results box has to cut it at eighty columns";
  await tui.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title })], { openIssues: [issue("acme/busy", 280)] }));
  await tui.show();
  await tui.press("/");
  await tui.type("title");

  const comment = await writeComment(tui, "title cut");
  const results = paneOf(comment, "results");
  const rows = results["rows"] as (string | (string | number)[])[];

  expect(rows[0]).toEqual(["h", "Pull requests", 1]);
  const row = rows[1] as (string | number)[];
  expect(row[0]).toBe("acme/busy#7");
  expect(row[1]).toBe("o rv=rq");
  expect(row[2]).not.toBe(title);
  expect(row[2]).toMatch(/…$/);
  expect(results["cut"]).toEqual({ 1: title });
});

test("Search's results pane writes its cursor row and scroll, and only the rows on screen", async () => {
  const tui = await releasing({ rows: 24, columns: 80, debug: true });
  await tui.text();
  await tui.press("/");
  await tui.type("release");
  await tui.press("tab");
  await tui.press("G");

  const comment = await writeComment(tui, "scrolled");

  expect(comment["stack"]).toEqual([{ s: "home" }, { s: "search", q: "release", f: "results" }]);
  const queryPane = paneOf(comment, "query");
  expect(queryPane).toMatchObject({ p: "query", b: [2, 2, 76, 17], bd: "s", in: [0, 0, 0, 2], t: "Search", rows: ["release"] });
  const results = paneOf(comment, "results");
  expect(results).toMatchObject({ p: "results", b: [3, 5, 74, 13], in: [0, 0, 0, 2], cur: 16, sc: 4 });
  const rows = results["rows"] as (string | (string | number)[])[];
  expect(rows).toHaveLength(13);
  expect(rows[0]).toEqual(["acme/busy#104", "o rv=rq", "release pr 104", "6m ago"]);
  expect(rows[6]).toEqual(["acme/busy#110", "o rv=rq", "release pr 110", "6m ago"]);
  expect(rows[7]).toBe("");
  expect(rows[8]).toEqual(["h", "Issues", 4]);
  expect(rows[9]).toEqual(["acme/busy#201", "o", "release issue 201", "2m ago"]);
  expect(rows[12]).toEqual(["acme/busy#204", "o", "release issue 204", "5m ago"]);
});

test("Search at 80x24 and 200x50 writes panes inside the term and JSON shorter than the frame", async () => {
  for (const [columns, rows] of [[80, 24], [200, 50]] as const) {
    const tui = await releasing({ rows, columns, debug: true });
    await tui.text();
    await tui.press("/");
    await tui.type("release");
    await tui.press("tab");
    await tui.press("G");
    const was = await tui.text();

    const comment = await writeComment(tui, "size guard");
    const text = (tui.written.at(-1) as Written).text;

    expect(panesOf(comment)).toEqual(["top", "query", "results", "remark", "foot"]);
    expectCommentFits(comment, { columns, rows, frame: was, text, rowsIn: ["query", "results"] });
  }
});

/** What the query row holds; the caret's block is there only while the query has the keys. */
const queryRow = (screen: string): string => /┃\s+\/ (.*?)\s*┃/.exec(screen)?.[1] ?? "";

/** What a later Search on the same store recalls first, from the screen under it and back. */
const recalled = async (tui: Tui): Promise<string> => {
  await tui.press("/");
  const query = queryRow(await tui.press("ctrl+r"));
  await tui.press("escape");
  return query;
};

test("a query is remembered, without the spaces around it, when `enter` or `l` opens an Item or a repository", async () => {
  const tui = await busy();
  await tui.press("/");
  await tui.type("  Epic ");
  await tui.press("enter");
  await tui.press("escape");
  expect(await recalled(tui)).toBe("Epic▉");

  await tui.press("/");
  await tui.type("acme/busy");
  await tui.press("tab");
  await tui.press("l");
  await tui.press("escape");
  expect(await recalled(tui)).toBe("acme/busy▉");
});

/** The whole app with one Local branch, `9623535` of `acme/busy`, its worktree prunable or not. */
const oneBranch = (prunable: boolean): Tui => {
  const branch: LocalBranch = {
    repository: "acme/busy",
    branch: "9623535",
    worktreePath: join("/", "forge-view-no-such-worktree", String(process.pid)),
    worktreeFolder: "fs-cli-330",
    head: "a".repeat(40),
    baseSha: null,
    lastPushed: null,
    lastPushedFallback: false,
    prHeadMissing: false,
    unpushedCount: 0,
    dirty: false,
    prNumber: null,
    prunable,
  };
  const tui = build({ local: () => [{ repo: "acme/busy", branches: [branch], lastError: null }] });
  tui.store.track("acme/busy");
  return tui;
};

test("a query is remembered when it opens a Local branch page, and not when a prunable one does not open", async () => {
  const tui = oneBranch(false);
  await tui.press("/");
  await tui.type("96235");
  await tui.press("enter");
  await tui.press("escape");
  expect(await recalled(tui)).toBe("96235▉");

  const prunable = oneBranch(true);
  prunable.store.rememberQuery("older", "acme/busy");
  await prunable.press("/");
  await prunable.type("96235");
  await prunable.press("enter");
  await prunable.press("escape");
  expect(await recalled(prunable)).toBe("older▉");
});

test("a query is remembered when its offer to track lands and opens the view, not when GitHub refuses it", async () => {
  const tui = await busy();
  await tui.press("/");
  await tui.type("acme/new");
  await tui.press("enter");
  await tui.press("escape");
  expect(await recalled(tui)).toBe("acme/new▉");

  const refused = await busy({ githubTransport: refusing() });
  refused.store.rememberQuery("older", "acme/busy");
  await refused.press("/");
  await refused.type("acme/nope");
  await refused.press("enter");
  await refused.press("escape");
  expect(await recalled(refused)).toBe("older▉");
});

test("a Track that lands after Search closed opens nothing, so its query is not remembered", async () => {
  let land!: () => void;
  const landed = new Promise<void>((resolve) => {
    land = resolve;
  });
  const tui = await busy({
    githubTransport: async (request) => {
      await landed;
      return checking()(request);
    },
  });
  tui.store.rememberQuery("older", "acme/busy");
  await tui.press("/");
  await tui.type("acme/new");
  await tui.press("enter");
  await tui.press("escape");
  land();
  await until(() => tui.refreshed.includes("acme/new"));
  expect(await recalled(tui)).toBe("older▉");
});

test("`o`, `y`, `p`, `x` and a tracked clone open no page, so their query is not remembered", async () => {
  const repo = tempRepo();
  const tui = await busy();
  tui.store.track(repo.remote);
  tui.store.trackClone(repo.remote, repo.main);
  tui.store.rememberQuery("older", "acme/busy");
  await tui.press("/");
  await tui.type("Epic");
  await tui.press("tab");
  for (const key of ["o", "y", "p", "x", "n"]) await tui.press(key);
  await tui.press("escape");
  expect(await recalled(tui)).toBe("older▉");

  await tui.press("/");
  await tui.type(repo.main);
  await tui.press("enter");
  await tui.press("escape");
  expect(await recalled(tui)).toBe("older▉");
});

/** A busy TUI whose history is `one`, then `two`, the latest. */
const remembering = async (): Promise<Tui> => {
  const tui = await busy();
  tui.store.rememberQuery("one", "acme/busy");
  tui.store.rememberQuery("two", "acme/busy");
  return tui;
};

test("`ctrl-r` goes a query older each press, then back to what was typed with its caret, then round again", async () => {
  const tui = await remembering();
  await tui.press("/");
  await tui.type("zz");
  await tui.press("left");
  const press = async (): Promise<string> => queryRow(await tui.press("ctrl+r"));
  expect([await press(), await press(), await press()]).toEqual(["two▉", "one▉", "zz"]);
  expect([await press(), await press(), await press()]).toEqual(["two▉", "one▉", "zz"]);
  expect(queryRow(await tui.type("X"))).toBe("zXz");
});

test("`ctrl-r` skips a past query equal to what was typed", async () => {
  const tui = await remembering();
  await tui.press("/");
  await tui.type("two");
  const press = async (): Promise<string> => queryRow(await tui.press("ctrl+r"));
  expect([await press(), await press(), await press()]).toEqual(["one▉", "two▉", "one▉"]);
});

test("an edit of the query ends the recall: what stands there is what was typed", async () => {
  const tui = await remembering();
  await tui.press("/");
  await tui.press("ctrl+r");
  await tui.type("x");
  const press = async (): Promise<string> => queryRow(await tui.press("ctrl+r"));
  expect([await press(), await press(), await press()]).toEqual(["two▉", "one▉", "twox▉"]);
});

test("`ctrl-r` from the results takes the keys to the query and the results to their first row", async () => {
  const tui = await releasing({ rows: 30 });
  tui.store.rememberQuery("older", "acme/busy");
  tui.store.rememberQuery("rele", "acme/busy");
  await tui.press("/");
  await tui.type("release");
  await tui.press("tab");
  await tui.press("j");
  expect((await tui.press("j")).split("\n").at(-1)).toContain("enter open busy#103");

  const first = await tui.press("ctrl+r");
  expect(queryRow(first)).toBe("rele▉");
  expect(first.split("\n").at(-1)).toContain("enter open busy#101");

  // Moving in the results does not end the recall: the next press goes on to the older one.
  await tui.press("down");
  await tui.press("tab");
  expect(queryRow(await tui.press("ctrl+r"))).toBe("older▉");
});

test("`ctrl-r` with nothing to recall changes nothing", async () => {
  const tui = await busy();
  await tui.press("/");
  await tui.type("acme/busy");
  const before = await tui.press("tab");
  expect(await tui.press("ctrl+r")).toBe(before);

  const { app, took } = onlySearch();
  app.press("ctrl+r");
  expect(took(), "ctrl-r is Search's").toBe(true);
});

test("`ctrl-r` cancels the untrack question and recalls nothing", async () => {
  const tui = await remembering();
  await tui.press("/");
  await tui.type("acme/busy");
  await tui.press("tab");
  await tui.press("x");

  const text = await tui.press("ctrl+r");

  expect(text).not.toContain("Untrack acme/busy?");
  expect(queryRow(text)).toBe("acme/busy");
  expect(tui.store.trackedRepositories()).toEqual(["acme/busy"]);
});

test("a recall reads the store when it starts, so a query added after Search opened is there", async () => {
  const tui = await remembering();
  await tui.press("/");
  tui.store.rememberQuery("three", "acme/busy");
  expect(queryRow(await tui.press("ctrl+r"))).toBe("three▉");
});

/** The rows under the `Past queries` heading, down to the blank line or the border that ends them. */
const pastRows = (screen: string): string[] => {
  const lines = screen.split("\n").map((line) => /┃(.*)┃/.exec(line)?.[1]?.trim() ?? "");
  const head = lines.findIndex((line) => line.startsWith("Past queries"));
  if (head < 0) return [];
  const end = lines.indexOf("", head + 1);
  return lines.slice(head + 1, end < 0 ? lines.length : end).filter(Boolean);
};

const footerOf = (screen: string): string => screen.split("\n").at(-1) ?? "";

/** A busy TUI that remembers `queries`, the last of them the latest. */
const withPast = async (queries: readonly string[], size: { columns?: number; rows?: number } = {}): Promise<Tui> => {
  const tui = await busy(size);
  for (const query of queries) tui.store.rememberQuery(query, "acme/busy");
  return tui;
};

const SEVEN = ["one", "two", "three", "four", "five", "six", "seven"];

test("with nothing typed, or only spaces, Search shows the latest five past queries", async () => {
  const tui = await withPast(SEVEN);
  await tui.text();

  const opened = await tui.press("/");
  expect(pastRows(opened)).toEqual(["seven", "six", "five", "four", "three"]);
  expect(opened).not.toContain("type to search");
  expect(opened).not.toContain("results ┓");
  expect(footerOf(opened)).toContain("enter put it in the query");

  expect(pastRows(await tui.type("  "))).toEqual(["seven", "six", "five", "four", "three"]);
});

// The whole screen: the group above the results, and the box grown to hold both.
test("Search draws the past queries above the results", async () => {
  const tui = await withPast(["Fix the", "thing fix", "epic"]);
  await tui.text();
  await tui.press("/");

  const text = await tui.type("fix");

  expect(text.split("\n").slice(2, 11).map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "│acme/busy  ───────────────── ┏  Search  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ 1 results ┓                             │
    │   #7 Fix the thing         ┃  / fix▉                                                                                          ┃                             │
    │    owner · 6m ago           ┃──────────────────────────────────────────────────────────────────────────────────────────────────┃                             │
    │                             ┃  Past queries                                                                                   2┃                             │
    │                             ┃    thing fix                                                                                     ┃                             │
    │                             ┃    Fix the                                                                                       ┃                             │
    │                             ┃                                                                                                  ┃                             │
    │                             ┃  Pull requests                                                                                  1┃                             │
    │                             ┃   busy#7         Fix the thing                                                           6m ago┃                             │"
  `);
});

test("what is typed narrows the past queries to the latest five holding every word, but not itself", async () => {
  const tui = await withPast(["fix a thing", "Thing to FIX", "thing", "fix the thing", "Fix thing 1", "fix thing 2", "fix thing 3", "fix thing 4", "fix thing"]);
  await tui.press("/");

  const narrowed = await tui.type("fix thing");
  expect(pastRows(narrowed)).toEqual(["fix thing 4", "fix thing 3", "fix thing 2", "Fix thing 1", "fix the thing"]);

  const none = await tui.type(" zz");
  expect(none).not.toContain("Past queries");
  expect(none).toContain('nothing matches "fix thing zz"');
});

/** Two past queries, one holding the other, that both match "epi", the query `acme/busy#280` matches. */
const withEpics = (): Promise<Tui> => withPast(["epic reliability", "epic"]);

test("after an edit of the query the cursor starts on the first past query that matches, else on the first result", async () => {
  const tui = await withEpics();
  await tui.press("/");

  expect(footerOf(await tui.type("epi"))).toContain("enter put it in the query");
  await tui.press("ctrl+n");
  expect(footerOf(await tui.press("ctrl+n"))).toContain("enter open busy#280");
  // Moving the caret is no edit.
  expect(footerOf(await tui.press("left"))).toContain("enter open busy#280");

  // A letter, a paste, a delete and a clear each start it again.
  for (const edit of [() => tui.type("p"), () => tui.type("provi"), () => tui.press("backspace"), () => tui.press("ctrl+u")]) {
    await tui.press("ctrl+u");
    await tui.type("epi");
    await tui.press("ctrl+g");
    await edit();
    await tui.press("ctrl+u");
    await tui.type("epi");
    expect(footerOf(await tui.text())).toContain("enter put it in the query");
  }
  await tui.press("ctrl+g");
  expect(footerOf(await tui.press("backspace"))).toContain("enter put it in the query");
  // The first of them: the latest.
  expect(queryRow(await tui.press("enter"))).toBe("epic▉");

  await tui.press("ctrl+u");
  const unmatched = await tui.type("provisioner");
  expect(pastRows(unmatched)).toEqual([]);
  expect(footerOf(unmatched)).toContain("enter open busy#280");
});

test("`enter` on a past query leaves the cursor on the first result though another still matches, so `enter` again opens it", async () => {
  const tui = await withEpics();
  await tui.press("/");
  await tui.type("epi");

  const put = await tui.press("enter");
  expect(queryRow(put)).toBe("epic▉");
  expect(pastRows(put)).toEqual(["epic reliability"]);
  expect(footerOf(put)).toContain("enter open busy#280");
  expect(footerOf(await tui.press("left"))).toContain("enter open busy#280");

  expect((await tui.press("enter")).split("\n")[0]).toContain("acme/busy#280");
});

test("`l` or two clicks on a past query leave the cursor on the first result, until the next edit", async () => {
  const tui = await withEpics();
  await tui.press("/");
  await tui.type("epi");
  await tui.press("tab");
  expect(footerOf(await tui.press("l"))).toContain("enter open busy#280");
  expect(footerOf(await tui.press("backspace"))).toContain("enter put it in the query");

  const page = pointing(tui);
  click(page, "epic");
  click(page, "epic");
  const clicked = await tui.text();
  expect(queryRow(clicked)).toBe("epic▉");
  expect(pastRows(clicked)).toEqual(["epic reliability"]);
  expect(footerOf(clicked)).toContain("enter open busy#280");
});

test("`ctrl-r` leaves the cursor on the first result though past queries match, until the next edit", async () => {
  const tui = await withEpics();
  await tui.press("/");
  await tui.type("epi");

  for (const query of ["epic▉", "epic reliability▉", "epi▉"]) {
    const recalled = await tui.press("ctrl+r");
    expect(queryRow(recalled)).toBe(query);
    expect(footerOf(recalled), query).toContain("enter open busy#280");
  }
  expect(footerOf(await tui.type("c"))).toContain("enter put it in the query");
});

test("when the past queries change under a cursor nobody moved, it starts again by the same rule", async () => {
  const tui = await withEpics();
  await tui.press("/");
  await tui.type("provisioner");
  expect(footerOf(await tui.text())).toContain("enter open busy#280");

  // Remembered from elsewhere, so the group appears with no key pressed here.
  tui.store.rememberQuery("provisioner reliability", "acme/busy");
  expect(footerOf(await tui.text())).toContain("enter put it in the query");

  expect(footerOf(await tui.press("ctrl+r"))).toContain("enter open busy#280");
  tui.store.rememberQuery("provisioner reliability epic", "acme/busy");
  const changed = await tui.text();
  expect(pastRows(changed)).toEqual(["provisioner reliability epic"]);
  expect(footerOf(changed)).toContain("enter open busy#280");
});

test("`ctrl-p` and `gg` reach the past queries above the results", async () => {
  const tui = await withPast(["fix older", "fix newer"]);
  await tui.press("/");
  await tui.type("fix");
  await tui.press("ctrl+g");
  await tui.press("ctrl+p");
  expect(queryRow(await tui.press("enter"))).toBe("fix older▉");

  await tui.press("ctrl+u");
  await tui.type("fix");
  await tui.press("ctrl+g");
  await tui.press("tab");
  await tui.press("g");
  await tui.press("g");
  expect(queryRow(await tui.press("enter"))).toBe("fix newer▉");
});

test("`enter` or `l` on a past query puts it in the query row, opening and remembering nothing", async () => {
  const tui = await withPast(["Epic", "the thing"]);
  await tui.press("/");

  // Only past queries: the cursor is on the latest.
  const put = await tui.press("enter");
  expect(queryRow(put)).toBe("the thing▉");
  expect(footerOf(put)).toContain("enter open busy#7");
  expect(tui.store.queryHistory()).toEqual(["the thing", "Epic"]);

  await tui.press("ctrl+u");
  await tui.press("tab");
  await tui.press("j");
  const second = await tui.press("l");
  expect(queryRow(second)).toBe("Epic▉");
  expect(footerOf(second)).toContain("enter open busy#280");
  expect(second).toContain("tab focus results");
  // The caret is at the query's end, where the next letter lands.
  expect(queryRow(await tui.type("!"))).toBe("Epic!▉");
});

test("`o`, `y`, `p` and `x` do nothing on a past query", async () => {
  const tui = await withPast(["Epic"]);
  await tui.press("/");
  const before = await tui.press("tab");

  for (const key of ["o", "y", "p", "x"]) expect(await tui.press(key), key).toBe(before);
  expect(tui.opened).toEqual([]);
});

test("the offers to track a repository or a clone stand alone, with no past queries", async () => {
  const tui = await withPast(["acme/new thing", "/tmp/clone thing"]);
  await tui.press("/");

  expect(await tui.type("acme/new")).not.toContain("Past queries");
  await tui.press("ctrl+u");
  expect(await tui.type("/tmp/clone")).not.toContain("Past queries");
});

test("after an untrack from Search the queries it forgot are gone at once, and the cursor starts again", async () => {
  const tui = await withPast([]);
  tui.store.track("acme/other");
  tui.store.rememberQuery("busy kept", "acme/other");
  tui.store.rememberQuery("busy forgotten", "acme/busy");
  await tui.press("/");
  await tui.type("busy");
  await tui.press("tab");
  // Past the one past query that is left once `acme/busy` goes, and the one that goes with it.
  await tui.press("j");
  await tui.press("j");
  expect(footerOf(await tui.text())).toContain("enter open acme/busy");
  await tui.press("x");

  const after = await tui.press("y");

  expect(pastRows(after)).toEqual(["busy kept"]);
  expect(footerOf(after)).toContain("enter put it in the query");
});

test("a long past query is cut to the box", async () => {
  const long = `${"long ".repeat(30)}end`;
  const tui = await withPast([long], { columns: 60 });
  await tui.press("/");

  const [row] = pastRows(await tui.text());

  expect(row).toStartWith("long long");
  expect(row).toEndWith("…");
  expect(widthOf(row!)).toBeLessThanOrEqual(48);
});

test("the smallest box Search draws shows the row under the cursor, past query or result", async () => {
  const tui = await withPast(["fix older", "fix newer"], { columns: 18, rows: 10 });
  await tui.press("/");

  expect(await tui.type("fix")).toContain("fix n…");
  expect(await tui.press("ctrl+n")).toContain("fix o…");
  expect(await tui.press("ctrl+n")).toContain("6m ago");
});

test("an untrack that takes past queries from above the cursor starts it again on the first result", async () => {
  const tui = await withPast(["busy one", "busy two"]);
  for (const repo of ["acme/busy-b", "acme/busy-c"]) tui.store.track(repo);
  await tui.press("/");
  await tui.type("busy");
  await tui.press("tab");
  await tui.press("j");
  await tui.press("j");
  expect(footerOf(await tui.text())).toContain("enter open acme/busy ·");
  await tui.press("x");

  const after = await tui.press("y");

  expect(pastRows(after)).toEqual([]);
  expect(footerOf(after)).toContain("enter open acme/busy-b");
});

test("`?` on Search says what `enter` does on a past query", async () => {
  const tui = await busy();
  await tui.press("/");
  await tui.press("tab");

  expect(await tui.press("?")).toContain("open the result, or type the past query");
});

/** The app as the mouse helpers read it: drawn now, without waiting on anything a key started. */
const pointing = (tui: Tui) => ({
  app: tui.app,
  screen: (): string[] => {
    tui.app.frame.redraw();
    tui.app.settle();
    return tui.app.screen();
  },
});

/** Search over the `release` rows, the keys still in the query. */
const searching = async (): Promise<{ tui: Tui; page: ReturnType<typeof pointing> }> => {
  // Narrow enough that the box covers the list behind it, so words are found in the box.
  const tui = await releasing({ rows: 40, columns: 100 });
  await tui.text();
  await tui.press("/");
  await tui.type("release");
  return { tui, page: pointing(tui) };
};

test("the wheel over Search's results moves one result a report, stopping at the ends, and the keys stay", async () => {
  const { tui, page } = await searching();

  wheel(page, "release pr 101", "down", 2);
  expect(banded(page, "release pr 103")).toBe(true);
  wheel(page, "release pr 101", "up", 5);
  expect(banded(page, "release pr 101")).toBe(true);
  wheel(page, "release pr 101", "down", 40);
  expect(banded(page, "release issue 204")).toBe(true);

  // Over the query row or outside the box, nothing moves.
  wheel(page, "/ release", "up");
  wheel(page, { x: 1, y: 2 }, "up");
  expect(banded(page, "release issue 204")).toBe(true);
  expect(await tui.type("x")).toContain("/ releasex");
});

test("the wheel or a click on Search's box forgets a half `g`, also when nothing moves", async () => {
  const { tui, page } = await searching();
  const nothing: Array<() => void> = [
    () => wheel(page, "release issue 204", "down"),
    () => wheel(page, "/ release", "down"),
    () => click(page, "Issues"),
  ];

  for (const mouse of nothing) {
    // The first round takes the keys to the results, at their end.
    await tui.press("tab");
    wheel(page, "release pr 10", "down", 40);
    await tui.press("g");
    mouse();
    await tui.press("g");
    expect(banded(page, "release issue 204")).toBe(true);
    await tui.press("tab");
  }
});

test("a click puts the keys on a result and a second one opens it; a click on the query row takes them back", async () => {
  const { tui, page } = await searching();

  click(page, "release pr 103");
  expect(banded(page, "release pr 103")).toBe(true);
  // The results have the keys: `j` moves and types nothing.
  expect(await tui.press("j")).toContain("/ release ");
  expect(banded(page, "release pr 104")).toBe(true);

  click(page, "/ release");
  expect(await tui.type("x")).toContain("/ releasex");
  await tui.press("backspace");

  click(page, "release pr 103");
  click(page, "release pr 103");
  expect((await tui.show())[0]).toContain("acme/busy#103");
});

test("a click on a heading, a blank line or outside the box does nothing, and none may come between two clicks", async () => {
  const { tui, page } = await searching();
  const heading = spot(page, "Issues");
  const nothing: Array<() => void> = [
    () => click(page, "Pull requests"),
    () => click(page, { x: heading.x, y: heading.y - 1 }),
    () => click(page, { x: 1, y: 2 }),
    () => wheel(page, { x: 1, y: 2 }, "down"),
    () => {
      tui.app.press("?");
      tui.app.press("?");
    },
  ];

  for (const between of nothing) {
    click(page, "release pr 103");
    between();
    expect(banded(page, "release pr 103")).toBe(true);
    click(page, "release pr 103");
    expect((await tui.show())[0]).not.toContain("acme/busy#103");
    click(page, "release pr 101");
  }
});

test("a second click opens nothing once the results have changed under it", async () => {
  const { tui, page } = await searching();
  click(page, "release pr 103");
  expect(banded(page, "release pr 103")).toBe(true);

  await tui.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 103, { title: "release pr 103" })]));
  click(page, "release pr 103");

  expect((await tui.show())[0]).not.toContain("acme/busy#103");
});

test("two clicks on a past query put it in the query row", async () => {
  const tui = await busy();
  tui.store.rememberQuery("Epic", "acme/busy");
  await tui.text();
  await tui.press("/");
  const page = pointing(tui);

  click(page, "Epic");
  click(page, "Epic");

  expect(await tui.text()).toContain("/ Epic▉");
});

test("two clicks on the offer to track a repository track it", async () => {
  const tui = await busy();
  await tui.press("/");
  await tui.type("acme/other");
  const page = pointing(tui);

  click(page, "Track acme/other");
  click(page, "Track acme/other");
  await until(() => tui.store.trackedRepositories().includes("acme/other"));
});

test("no mouse report answers or cancels Search's untrack question", async () => {
  const tui = await busy();
  await tui.press("/");
  await tui.type("acme/busy");
  await tui.press("tab");
  await tui.press("x");
  const page = pointing(tui);

  wheel(page, "Untrack acme/busy?", "down");
  wheel(page, "open issue", "down");
  click(page, "open issue");
  click(page, "/ acme/busy");
  expect(await tui.text()).toContain("Untrack acme/busy? y/n");

  await tui.press("y");
  expect(tui.store.trackedRepositories()).not.toContain("acme/busy");
});
