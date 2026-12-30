import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestApp } from "tui";

import { fakeClock } from "../fake-clock.ts";
import { issue, listing, pr } from "../fixtures.ts";
import {
  RateLimited,
  probeDefaultBranchHead,
  type CommitTree,
  type DefaultBranchHead,
  type GhRequest,
  type GhResponse,
  type GhTransport,
  type Readme,
  type RepoItems,
  type TreeEntry,
} from "../github/index.ts";
import { highlightChunk, whenHighlighted } from "../highlight.ts";
import { PROBE_EVERY_MS, createPoller, type Poller } from "../poller/index.ts";
import { CLOSED_WINDOW, NO_CLOSED_ISSUES, NO_CLOSED_PRS, NO_OPEN_ISSUES, NO_OPEN_PRS } from "../repo.ts";
import { openStore } from "../store/index.ts";
import type { Store } from "../store/index.ts";
import { screenStack } from "./app.ts";
import { codeLinesRead } from "./code-file.ts";
import { tuiSettings } from "./debug.ts";
import { expectCommentFits, paneOf, panesOf, writeDebugComment as debugComment } from "./debug-testing.ts";
import { DIFF_TREE_SETTING, DIFF_TREE_WIDTH_SETTING } from "./diff-view.ts";
import { NO_COMMITS } from "./github-testing.ts";
import { homeScreen } from "./home.ts";
import { NF } from "./icons.ts";
import { ITEM_HISTORY_SETTING } from "./item-view.ts";
import { banded, click, drag, selected, spot, wheel } from "./mouse-testing.ts";
import { LIGHT, palette } from "./palette.ts";
import { PREVIEW_MIN_COLUMNS } from "./preview.ts";
import { repoScreen } from "./repo-view.ts";
import { searchScreen } from "./search-screen.ts";
import type { ItemOpener, LocalBranchOpener } from "./screen.ts";

interface Screen {
  app: ReturnType<typeof createTestApp>;
  store: Store;
  clock: ReturnType<typeof fakeClock>;
  /** Every repository `refreshRepo` was asked for, in order. */
  refreshed: string[];
  /** Each ask for the repositories nothing has fetched yet, in order: the poller starts those. */
  missing: string[][];
  /** Every URL `o` opened, in order. */
  opened: string[];
  /** Every time the app asked the terminal for the mouse, or gave it back: only on a change. */
  mouse: boolean[];
  /** Stops the stack, as quitting does. */
  stop: () => void;
  /** Every Debug comment the sink took, in order: the file's name and the JSON that went into it. */
  written: { fileName: string; text: string }[];
  press: (shortcut: string) => string;
  type: (words: string) => string;
  screen: () => string[];
  text: () => string;
  /** Lets the background reads a frame started run, then draws what they landed. */
  tick: () => Promise<string[]>;
}

/** Home on a test app, as src/tui/home.test.ts builds it, for a Repository view pushed over it. One
 * in Debug mode when `debug` is set, so `ctrl-o` writes a Debug comment into `written`. */
const show = (
  options: {
    columns?: number;
    rows?: number;
    errors?: Record<string, string>;
    debug?: boolean;
    githubTransport?: GhTransport;
    backedOffUntil?: number;
    onBackOff?: (error: RateLimited) => void;
    store?: Store;
    clock?: ReturnType<typeof fakeClock>;
    poller?: Poller;
    itemAsRepo?: boolean;
  } = {},
): Screen => {
  const clock = options.clock ?? fakeClock();
  const store = options.store ?? openStore(":memory:", clock);
  const refreshed: string[] = [];
  const missing: string[][] = [];
  const opened: string[] = [];
  const mouse: boolean[] = [];
  const written: { fileName: string; text: string }[] = [];
  let backedOffUntil: number | null = options.backedOffUntil ?? null;
  const poller = options.poller ?? {
    status: () => ({
      repos: store.trackedRepositories().map((repo) => ({ repo, lastSuccessAt: null, lastError: options.errors?.[repo] ?? null })),
      backedOffUntil: backedOffUntil !== null && clock() < backedOffUntil ? new Date(backedOffUntil) : null,
    }),
    refreshRepo: async (repo: string): Promise<void> => {
      refreshed.push(repo);
    },
    // The poller, not the frame, starts what a draw found uncached: this fake only records the ask.
    refreshMissing: (repos: readonly string[]): void => {
      missing.push([...repos]);
    },
    backOff: (error: RateLimited): void => {
      const reset = error.resetAt?.getTime();
      backedOffUntil = reset !== undefined && Number.isFinite(reset) ? reset : clock() + 60_000;
      options.onBackOff?.(error);
    },
    watchDefaultBranch: () => () => {},
  };
  let redraw = (): void => {};
  const open = (url: string): void => {
    opened.push(url);
  };
  // The Item page the app builds once, from what only it holds: Home just pushes it, and the
  // trail is the stub's own ref. It names itself as the real page does, `owner/name#314`.
  const itemStub: ItemOpener = (repo, number) => ({ breadcrumb: () => [`${repo}#${number}`], draw: () => null, key: () => false, hints: () => "", encode: () => ({ stack: { s: "item" }, panes: [] }), helpTitle: () => "", help: () => [] });
  const localBranchStub: LocalBranchOpener = (repo, branch) => ({ breadcrumb: () => [repo, branch], draw: () => null, key: () => false, hints: () => "", encode: () => ({ stack: { s: "local" }, panes: [] }), helpTitle: () => "", help: () => [] });
  let openItem: ItemOpener = itemStub;
  if (options.itemAsRepo === true) {
    openItem = (repo) => repoScreen({
      store,
      poller,
      clock,
      open,
      redraw: () => redraw(),
      item: openItem,
      repo,
      githubTransport: options.githubTransport ?? NO_COMMITS,
    });
  }
  const home = homeScreen({
    store,
    poller,
    clock,
    open,
    redraw: () => redraw(),
    item: openItem,
    localBranch: localBranchStub,
    githubTransport: options.githubTransport ?? NO_COMMITS,
  });
  const stack = screenStack(home, {
    quit: () => {},
    clock,
    mouse: (on) => mouse.push(on),
    search: (under) =>
      searchScreen(
        {
          store,
          poller,
          clock,
          open,
          redraw: () => redraw(),
          item: openItem,
          localBranch: localBranchStub,
          githubTransport: options.githubTransport ?? NO_COMMITS,
        },
        under,
      ),
    ...(options.debug === true
      ? { debug: { sink: (fileName: string, text: string) => written.push({ fileName, text }), settings: () => tuiSettings(store) } }
      : {}),
  });
  const app = createTestApp({
    columns: options.columns ?? 140,
    rows: options.rows ?? 24,
    view: stack.view,
    keys: stack.key,
  });
  redraw = () => app.frame.redraw();
  const settle = (): string[] => {
    app.frame.redraw();
    app.settle();
    return app.screen();
  };
  const press = (shortcut: string): string => {
    app.press(shortcut);
    return settle().join("\n");
  };
  const type = (words: string): string => {
    app.type(words);
    return settle().join("\n");
  };
  const tick = async (): Promise<string[]> => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    app.frame.redraw();
    app.settle();
    return app.screen();
  };
  return { app, store, clock, refreshed, missing, opened, mouse, stop: () => stack.stop(), written, press, type, screen: () => settle(), text: () => settle().join("\n"), tick };
};

/**
 * A Repository view on the test app: `acme/busy` holds one In-flight PR, so `r` on it pushes the
 * repository — the way the owner opens one.
 */
const repoView = async (
  options: { columns?: number; rows?: number; debug?: boolean } = {},
  extra: Partial<RepoItems> = {},
  tab: "code" | "prs" | "issues" = "prs",
): Promise<Screen> => {
  const screen = show(options);
  screen.store.track("acme/busy");
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing" })], extra));
  screen.text();
  screen.app.press("r");
  screen.text();
  if (tab === "prs") screen.app.press("2");
  if (tab === "issues") screen.app.press("3");
  screen.text();
  return screen;
};


const CODE_SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const NEXT_SHA = "b2c3d4e5f60718293a4b5c6d7e8f90123456789a";
const BRANCH_HEAD: DefaultBranchHead = { name: "main", sha: CODE_SHA };
const COMMITS_PATH = "repos/acme/busy/commits?per_page=1";

/** The README GitHub answers for a commit, with a link its repo and path build. */
const readmeOf = (text: string | null, path = "README.md", sha = CODE_SHA): Readme => ({
  path,
  text,
  htmlUrl: `https://github.com/acme/busy/blob/${sha}/${path}`,
});

const jsonAnswer = (body: unknown, status = 200, headers: Record<string, string> = {}): GhResponse => ({
  status,
  body: typeof body === "string" ? body : JSON.stringify(body),
  stderr: "",
  headers,
});

const headAnswer = (head: DefaultBranchHead | null): GhResponse =>
  jsonAnswer({ data: { repository: { defaultBranchRef: head === null ? null : { name: head.name, target: { oid: head.sha } } } } });

const historyPage = (
  commits: readonly { oid: string; headline: string }[],
  endCursor: string | null = null,
): GhResponse =>
  jsonAnswer({
    data: {
      repository: {
        nameWithOwner: "acme/busy",
        object: {
          history: {
            pageInfo: { hasNextPage: endCursor !== null, endCursor },
            nodes: commits.map(({ oid, headline }) => ({
              oid,
              abbreviatedOid: oid.slice(0, 7),
              message: headline,
              committedDate: "2026-11-30T23:00:00.000Z",
              url: `https://github.com/acme/busy/commit/${oid}`,
              author: { name: "owner", user: { login: "owner" } },
              associatedPullRequests: { nodes: [] },
            })),
          },
        },
      },
    },
  });

const historyAnswer = (sha: string): GhResponse => historyPage([{ oid: sha, headline: "A commit" }]);

const readmeAnswer = (readme: Readme | null): GhResponse =>
  readme === null
    ? jsonAnswer("not found", 404)
    : jsonAnswer({ path: readme.path, content: readme.text === null ? null : Buffer.from(readme.text).toString("base64"), html_url: readme.htmlUrl });

/** A GitHub tree answer for paths: paths ending in `/` are folders, the rest files. */
const rawTree = (paths: readonly string[], truncated = false) => ({
  tree: paths.map((path) =>
    path.endsWith("/")
      ? { path: path.slice(0, -1), mode: "040000", sha: "dir-sha" }
      : { path, mode: "100644", sha: `${path}-sha`, size: 1 },
  ),
  truncated,
});

/** A cached commit tree for paths: paths ending in `/` are folders, the rest files. */
const treeOf = (paths: readonly string[], truncated = false): CommitTree => ({
  entries: paths.map((path): TreeEntry =>
    path.endsWith("/")
      ? { path: path.slice(0, -1), kind: "folder", sha: null, size: null }
      : { path, kind: "file", sha: `${path}-sha`, size: 1 },
  ),
  truncated,
});

/** A fake GitHub that answers the default branch head, its READMEs and commits, recording every
 * request. `onRequest` may answer one itself, as a failure or a gate the test opens later. */
const branchTransport = (options: {
  requests: GhRequest[];
  head?: DefaultBranchHead | null;
  readmes?: Record<string, Readme | null>;
  trees?: Record<string, ReturnType<typeof rawTree> | null>;
  onRequest?: (request: GhRequest) => GhResponse | Promise<GhResponse> | undefined;
}): GhTransport =>
  async (request) => {
    options.requests.push(request);
    const override = await options.onRequest?.(request);
    if (override !== undefined) return override;
    if (request.path === "graphql") {
      const body = request.body ?? "";
      if (body.includes("query CommitHistory")) {
        return historyAnswer((JSON.parse(body) as { variables: { sha: string } }).variables.sha);
      }
      return headAnswer(options.head === undefined ? BRANCH_HEAD : options.head);
    }
    const ref = /^repos\/acme\/busy\/readme\?ref=(.+)$/.exec(request.path)?.[1];
    if (ref !== undefined) return readmeAnswer(options.readmes?.[ref] ?? null);
    const treeRef = /^repos\/acme\/busy\/git\/trees\/([^?]+)\?recursive=1$/.exec(request.path)?.[1];
    if (treeRef !== undefined) {
      const tree = options.trees?.[treeRef];
      return tree === undefined || tree === null ? jsonAnswer("not found", 404) : jsonAnswer(tree);
    }
    if (request.path.startsWith("repos/acme/busy/commits/")) return jsonAnswer({ sha: CODE_SHA });
    return jsonAnswer("not found", 404);
  };

const deferred = <T,>(): { promise: Promise<T>; resolve: (value: T) => void } => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

/** A Repository view on Code, over a cache the test fills before the view opens. */
const openCode = async (
  transport: GhTransport,
  setup: {
    columns?: number;
    rows?: number;
    debug?: boolean;
    cached?: { head: DefaultBranchHead | null; readme?: Readme | null; trees?: Record<string, CommitTree> };
    onBackOff?: (error: RateLimited) => void;
    store?: Store;
    clock?: ReturnType<typeof fakeClock>;
  } = {},
): Promise<Screen> => {
  const screen = show({
    columns: setup.columns,
    rows: setup.rows,
    debug: setup.debug,
    githubTransport: transport,
    onBackOff: setup.onBackOff,
    store: setup.store,
    clock: setup.clock,
  });
  screen.store.track("acme/busy");
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing" })]));
  if (setup.cached) {
    screen.store.putDefaultBranchHead("acme/busy", setup.cached.head);
    if ("readme" in setup.cached && setup.cached.head !== null) {
      screen.store.putReadme("acme/busy", setup.cached.head.sha, setup.cached.readme ?? null);
    }
    for (const [sha, tree] of Object.entries(setup.cached.trees ?? {})) screen.store.putCommitTree("acme/busy", sha, tree);
  }
  screen.text();
  screen.app.press("r");
  screen.text();
  return screen;
};

const trail = (screen: Screen): string => screen.screen()[0] ?? "";

const livePollers: Poller[] = [];

afterEach(async () => {
  for (const poller of livePollers.splice(0)) await poller.stop();
});

const liveTimer = () => {
  const timers: Array<{ tick: () => void; everyMs: number; cancelled: boolean }> = [];
  return {
    setTimer: (tick: () => void, everyMs: number): (() => void) => {
      const timer = { tick, everyMs, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    tickEvery: (everyMs: number): void => {
      for (const timer of timers) if (!timer.cancelled && timer.everyMs === everyMs) timer.tick();
    },
  };
};

/** A Repository view on Code with a real poller and a hand-ticked Clock. */
const liveCode = async (
  transport: GhTransport,
  options: {
    cached?: { head: DefaultBranchHead | null; readme?: Readme | null; trees?: Record<string, CommitTree> };
    history?: Parameters<Store["putCommitHistory"]>[1];
    itemAsRepo?: boolean;
    backedOffFor?: number;
    debug?: boolean;
    columns?: number;
    rows?: number;
  } = {},
) => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  await store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing" })]));
  if (options.cached) {
    store.putDefaultBranchHead("acme/busy", options.cached.head);
    if ("readme" in options.cached && options.cached.head !== null) {
      store.putReadme("acme/busy", options.cached.head.sha, options.cached.readme ?? null);
    }
    for (const [sha, tree] of Object.entries(options.cached.trees ?? {})) store.putCommitTree("acme/busy", sha, tree);
  }
  if (options.history !== undefined) store.putCommitHistory("acme/busy", options.history);
  const timer = liveTimer();
  const poller = createPoller({
    store,
    clock,
    setTimer: timer.setTimer,
    fetchRepo: async (repo) => listing(repo),
    fetchProbe: async (_repo, etag) => ({ changed: false, etag }),
    fetchItem: async () => {
      throw new Error("unexpected Item read");
    },
    viewer: async () => "owner",
    fetchDefaultBranchProbe: (repo, etag) => probeDefaultBranchHead(repo, etag, transport, clock),
  });
  livePollers.push(poller);
  const screen = show({ columns: options.columns, rows: options.rows, debug: options.debug, githubTransport: transport, store, clock, poller, itemAsRepo: options.itemAsRepo });
  poller.start();
  if (options.backedOffFor !== undefined) {
    poller.backOff(new RateLimited(new Date(clock() + options.backedOffFor), "GitHub rate limit: wait"));
  }
  screen.text();
  screen.app.press("r");
  const flush = async (): Promise<string[]> => {
    for (let i = 0; i < 4; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
    screen.app.frame.redraw();
    screen.app.settle();
    return screen.screen();
  };
  await flush();
  const poll = async (): Promise<string[]> => {
    clock.advance(PROBE_EVERY_MS);
    timer.tickEvery(PROBE_EVERY_MS);
    return flush();
  };
  const pollText = async (): Promise<string> => (await poll()).join("\n");
  return { ...screen, poller, timer, flush, poll, pollText };
};

/** A GitHub whose default branch commits sha is `current.sha`, for advancing a live Code screen. */
const headServer = (current: { sha: string }) => ({
  requests: [] as GhRequest[],
  head: BRANCH_HEAD as DefaultBranchHead | null,
  onRequest: (request: GhRequest): GhResponse | undefined =>
    request.path === COMMITS_PATH ? jsonAnswer([{ sha: current.sha }], 200, { etag: 'W/"head"' }) : undefined,
});

/** Moves a live Code screen to NEXT_SHA with its tree served from the cache, and polls it in. */
const advanceHead = async (
  screen: Awaited<ReturnType<typeof liveCode>>,
  server: { head?: DefaultBranchHead | null },
  current: { sha: string },
  paths: readonly string[],
): Promise<string> => {
  screen.store.putReadme("acme/busy", NEXT_SHA, readmeOf("# Next\n\nNew body.", "README.md", NEXT_SHA));
  screen.store.putCommitTree("acme/busy", NEXT_SHA, treeOf(paths));
  server.head = { name: "main", sha: NEXT_SHA };
  current.sha = NEXT_SHA;
  await screen.pollText();
  await screen.flush();
  return screen.text();
};

test("a repository view draws its breadcrumb, its two tabs with their counts, and the open list's Items", async () => {
  const screen = await repoView({ columns: 120, rows: 30 }, { openIssues: [issue("acme/busy", 12)], closedLast30Days: [issue("acme/busy", 9, { state: "CLOSED" })] });

  const text = screen.text();

  expect(trail(screen)).toContain("Home › acme/busy");
  // Each tab shows its number, its own list and that list's count: PRs open, Issues open.
  expect(text).toContain(" 2 PRs · open · 1");
  expect(text).toContain(" 3 Issues · open · 1");
  // The title, whole, and its flags at the list's right edge.
  expect(text).toContain("#7 Fix the thing");
  // The Preview beside the list is the focused Item's.
  expect(text).toContain("acme/busy#7");
});

test("the tab row draws each tab's number, the active one inverse, and the list a box under it", async () => {
  const screen = await repoView({ columns: 120, rows: 30 });

  /** Where the label starts: its row, and the column it begins at. */
  const at = (label: string): { x: number; y: number } => {
    const lines = screen.screen();
    const y = lines.findIndex((line) => line.includes(label));
    return { x: (lines[y] ?? "").indexOf(label), y };
  };
  // The tabs as the Item page draws them: each with the number that opens it, two blank columns
  // apart, the row starting at the list's left edge rather than the Items' glyph column.
  expect(screen.screen()[at("PRs · open").y]?.trimEnd()).toBe(
    " 1 Code    2 PRs · open · 1    3 Issues · open · 0",
  );
  expect(at("1 Code").x).toBe(1);
  // The strip stands over the list's box, not inside it: the box's top border is the row below.
  expect(screen.app.cell(0, at("PRs · open").y + 1).text).toBe("┏");
  // The active tab is drawn inverse, the others muted.
  expect(screen.app.cell(at("Code").x, at("Code").y).dim).toBe(true);
  expect(screen.app.cell(at("PRs · open").x, at("PRs · open").y).inverse).toBe(true);
  expect(screen.app.cell(at("Issues · open").x, at("Issues · open").y).dim).toBe(true);
  // The list's first Item sits under the box's border, two columns in.
  expect(screen.screen()[at("PRs · open").y + 2]).toContain("#7 Fix the thing");

  screen.app.press("3");

  expect(at("Issues · open").x).toBeGreaterThan(at("PRs · open").x);
  expect(screen.app.cell(at("PRs · open").x, at("PRs · open").y).dim).toBe(true);
  expect(screen.app.cell(at("Issues · open").x, at("Issues · open").y).inverse).toBe(true);
});

test("a tab whose list is not cached says its name and list, with no count to be wrong", async () => {
  const screen = await repoView({ columns: 120, rows: 30 });
  // Untracking forgets the listing, so there is nothing left to count.
  screen.store.untrack("acme/busy");

  const row = screen.screen().find((line) => line.includes("PRs · open")) ?? "";

  expect(row.trimEnd()).toBe([" 1 Code ", " 2 PRs · open ", " 3 Issues · open "].join("  ").trimEnd());
});

test("1, 2 and 3 switch tabs, and c toggles only the tab on screen", async () => {
  const screen = await repoView(
    { columns: 120, rows: 30 },
    { openIssues: [issue("acme/busy", 12)], closedPRsLast30Days: [pr("acme/busy", 5, { state: "MERGED" }), pr("acme/busy", 6, { state: "CLOSED" })] },
  );

  screen.app.press("3");
  expect(screen.text()).toContain(" 3 Issues · open · 1");

  screen.app.press("c");
  expect(screen.text()).toContain(" 3 Issues · closed · 0");

  // The PRs tab kept its own list: `c` changed only the tab that was on screen.
  screen.app.press("2");
  expect(screen.text()).toContain(" 2 PRs · open · 1");

  screen.app.press("c");
  expect(screen.text()).toContain(" 2 PRs · closed · 2");
  expect(screen.text()).toContain("#5 PR 5");

  // `1` is Code, with its own pane, and the closed PRs are still there when `2` comes back.
  screen.app.press("1");
  expect(screen.text()).toContain("┏ Code");
  expect(screen.text()).not.toContain("#5 PR 5");
  screen.app.press("2");
  expect(screen.text()).toContain("#5 PR 5");
});

test("an empty list says src/repo.ts's words, and the closed ones say how far back they go", async () => {
  const screen = await repoView({ columns: 120, rows: 30 });
  // The poller lands nothing: every list is empty now.
  await screen.store.putRepo("acme/busy", listing("acme/busy", []));

  expect(screen.text()).toContain(NO_OPEN_PRS);
  expect(screen.text()).not.toContain(CLOSED_WINDOW);

  screen.app.press("c");
  expect(screen.text()).toContain(NO_CLOSED_PRS);
  expect(screen.text()).toContain(CLOSED_WINDOW);

  screen.app.press("3");
  expect(screen.text()).toContain(NO_OPEN_ISSUES);

  screen.app.press("c");
  expect(screen.text()).toContain(NO_CLOSED_ISSUES);
  expect(screen.text()).toContain(CLOSED_WINDOW);
});

test("the Preview shows a dependabot body's Markdown, its closed details, and no HTML tag", async () => {
  const screen = show({ columns: 120, rows: 30 });
  screen.store.track("acme/busy");
  const body = [
    "Bumps [tar](https://github.com/isaacs/node-tar) from 7.5.23 to 7.5.24.",
    "<details>",
    "<summary>Commits</summary>",
    "<ul>",
    '<li><a href="https://github.com/isaacs/node-tar/commit/ab9186a"><code>ab9186a</code></a> 7.5.24</li>',
    "</ul>",
    "</details>",
    "<br />",
    "",
    "Dependabot will resolve any conflicts with this PR as long as you don't alter it yourself.",
  ].join("\n");
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Bump tar from 7.5.23 to 7.5.24", body })]));
  screen.text();
  screen.app.press("r");
  screen.app.press("2");

  const text = screen.text();
  expect(text).not.toMatch(/<\/?[a-z][a-z0-9-]*(\s[^<>]*)?>/i);
  expect(text).toContain("▸ Commits");
  expect(text).not.toContain("ab9186a");
  expect(text).toContain("Dependabot will resolve any conflicts");
});

test("the focused Item sits on the focus band, and the corner ages this repository's listing", async () => {
  const screen = await repoView({ columns: 120, rows: 30 });
  const y = screen.screen().findIndex((line) => line.includes(`${NF.pullRequest} #7`));

  expect(screen.app.cell(1, y).bg).toBe(LIGHT.focusBg);
  expect(screen.text()).toContain("fetched just now");

  screen.clock.advance(40_000);
  expect(screen.text()).toContain("fetched 40s ago");
});

test("R reloads this repository, and the corner says so until it lands", async () => {
  const screen = await repoView({ columns: 120, rows: 30 });

  screen.app.press("R");
  expect(screen.refreshed).toEqual(["acme/busy"]);

  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  expect(screen.text()).toContain("fetched just now");
});

test("p pins the focused open Issue and unpins it again", async () => {
  const screen = await repoView({ columns: 120, rows: 30 }, { openIssues: [issue("acme/busy", 12)] });
  screen.app.press("3");

  screen.app.press("p");
  expect(screen.store.pins()).toEqual([{ repo: "acme/busy", number: 12 }]);

  screen.app.press("p");
  expect(screen.store.pins()).toEqual([]);
});

test("a Pinned Issue's second row ends with a pin at the list's right edge, and `p` adds and removes it", async () => {
  const screen = await repoView({ columns: 120, rows: 30 }, { openIssues: [issue("acme/busy", 12)] });
  screen.app.press("3");

  // The list's last inner column is two before the blank column off the Preview's box.
  const lines = screen.screen();
  const box = (lines.find((line) => line.includes("┌ Preview ─")) ?? "").indexOf("┌");
  const y = lines.findIndex((line) => line.includes("#12 Issue 12"));
  expect(screen.app.cell(box - 3, y + 1).text).not.toBe(NF.pin);

  screen.app.press("p");

  expect(screen.app.cell(box - 3, y + 1).text).toBe(NF.pin);
  // The pin sits on the row the keys are on, so the band runs under it too.
  expect(screen.app.cell(box - 3, y + 1).bg).toBe(LIGHT.focusBg);

  screen.app.press("p");

  expect(screen.app.cell(box - 3, y + 1).text).toBe(" ");
});

test("a PR never carries the pin, though an Issue in its repository is pinned", async () => {
  const screen = await repoView({ columns: 120, rows: 30 }, { openIssues: [issue("acme/busy", 12)] });
  screen.app.press("3");
  screen.app.press("p");
  screen.app.press("2");

  const lines = screen.screen();
  const box = (lines.find((line) => line.includes("┌ Preview ─")) ?? "").indexOf("┌");
  const y = lines.findIndex((line) => line.includes("#7 Fix the thing"));

  // The Issue #12 is pinned; the PR on screen carries no pin of its own.
  expect(screen.store.pins()).toEqual([{ repo: "acme/busy", number: 12 }]);
  expect(screen.app.cell(box - 3, y + 1).text).not.toBe(NF.pin);
  expect(lines[y + 1]?.slice(1, box - 2).trim()).toBe("owner · 6m ago");
});

test("a narrow list keeps the pin and cuts the author and age before it", async () => {
  const author = "an-author-whose-name-runs-on-well-past-the-column-the-pin-takes-and-then-keeps-going-past-the-lists-edge";
  const screen = await repoView({ columns: PREVIEW_MIN_COLUMNS - 1, rows: 30 }, { openIssues: [issue("acme/busy", 12, { author })] });
  screen.app.press("3");
  screen.app.press("p");

  const lines = screen.screen();
  const y = lines.findIndex((line) => line.includes("#12"));
  const row = lines[y + 1] ?? "";

  // The list's whole width, its last column the pin, one blank column before it and the words cut.
  expect(row).toHaveLength(PREVIEW_MIN_COLUMNS - 1);
  expect(row.endsWith(`${NF.pin}┃`)).toBe(true);
  expect(row.trimEnd()).toContain("…");
  expect(row).not.toContain(author);
});

test("enter on an Item opens its page: the trail says which Item, and `esc` is the Repository view again", async () => {
  const screen = await repoView({ columns: 120, rows: 30 });

  screen.app.press("enter");

  // The page the app builds from the focused row's ref: the stub's trail is that ref.
  expect(trail(screen)).toContain("Home › acme/busy › #7");

  screen.app.press("escape");

  expect(trail(screen)).toContain("Home › acme/busy");
  expect(trail(screen)).not.toContain("#7");
  expect(screen.text()).toContain(" 2 PRs · open · 1");
});

test("x asks before untracking, and y untracks the repository and goes back to Home", async () => {
  const screen = await repoView({ columns: 120, rows: 30 });

  screen.app.press("x");
  expect(screen.screen().at(-1)).toContain("Untrack acme/busy? y/n");

  screen.app.press("y");

  expect(screen.store.trackedRepositories()).toEqual([]);
  expect(trail(screen)).not.toContain("acme/busy");
  expect(screen.text()).toContain("No Tracked Repositories yet");
});

test("a repository untracked underneath the view says not tracked, not loading forever", async () => {
  const screen = await repoView({ columns: 120, rows: 30 });
  // Untracking from Search forgets everything held for it: the listing under this view is gone,
  // and nothing will fetch it again because it is outside the Allowlist.
  screen.store.untrack("acme/busy");

  const text = screen.text();

  // The Item page's word for an Item of an untracked repository, where the loading was.
  expect(text).toContain("not tracked");
  expect(text).not.toContain("loading…");
});

test("a repository nothing has fetched is asked for outside the frame's turn, once", () => {
  const screen = show({ columns: 120, rows: 30 });
  screen.store.track("acme/busy");

  // Home draws first and asks for the repository it cannot fill; `r` opens the view over the same
  // nothing, and it asks too. Neither frame starts a fetch in its own turn.
  screen.text();
  screen.app.press("r");
  expect(screen.missing).toEqual([["acme/busy"], ["acme/busy"]]);
  expect(screen.refreshed).toEqual([]);

  // The view asks nothing again.
  screen.text();
  screen.text();
  expect(screen.missing).toEqual([["acme/busy"], ["acme/busy"]]);
});

test("a repository nothing has cached says why its fetch failed, before the first listing lands", () => {
  const screen = show({ columns: 120, rows: 30, errors: { "acme/busy": "HTTP 502" } });
  screen.store.track("acme/busy");

  // Home draws the repository it cannot fill; `r` opens the view over the same nothing.
  screen.text();
  screen.app.press("r");
  screen.app.press("2");

  expect(screen.text()).toContain("could not refresh: HTTP 502");
});

test("x and any other key cancels: nothing is untracked and the footer goes back to the keys", async () => {
  const screen = await repoView({ columns: 120, rows: 30 });

  screen.app.press("x");
  screen.app.press("n");

  expect(screen.store.trackedRepositories()).toEqual(["acme/busy"]);
  expect(trail(screen)).toContain("Home › acme/busy");
  expect(screen.text()).not.toContain("Untrack acme/busy?");
  expect(screen.screen().at(-1)).toContain("L Links");
});

test("the untrack prompt says what the repository would lose, in src/track.ts's words", async () => {
  const screen = await repoView({ columns: 120, rows: 30 }, { openIssues: [issue("acme/busy", 12)] });
  screen.store.pin("acme/busy", 12);

  screen.app.press("x");

  expect(screen.screen().at(-1)).toContain("Untrack acme/busy? Its 1 Pinned Issue will be deleted. y/n");
});

test("the untrack prompt counts its Pinned Issues in the plural, and only this repository's", async () => {
  const screen = await repoView(
    { columns: 120, rows: 30 },
    { openIssues: [issue("acme/busy", 12), issue("acme/busy", 13), issue("acme/idle", 7)] },
  );
  screen.store.track("acme/idle");
  for (const [repo, number] of [
    ["acme/busy", 12],
    ["acme/busy", 13],
    ["acme/idle", 7],
  ] as const) {
    screen.store.pin(repo, number);
  }

  screen.app.press("x");

  expect(screen.screen().at(-1)).toContain("Untrack acme/busy? Its 2 Pinned Issues will be deleted. y/n");
});

test("the repository view fits 200x40", async () => {
  const wide = await repoView({ columns: 200, rows: 40 }, { openIssues: [issue("acme/busy", 12)] });

  for (const line of wide.screen()) expect([...line].length).toBeLessThanOrEqual(200);
  expect(wide.text()).toContain(" 2 PRs · open · 1");
});

test("a narrow terminal cuts the tab row cleanly, as the Item page's tabs are", async () => {
  const screen = await repoView({ columns: 25, rows: 30 });
  /** The row the two tabs are on. */
  const strip = (): string => screen.screen().find((line) => line.includes("PRs · open")) ?? "";

  // Code fits whole; the tabs after it are cut at the row's edge with an ellipsis, never past it.
  expect(strip()).toStartWith(" 1 Code");
  expect(strip()).toContain(" 2 PRs ·");
  expect(strip()).toEndWith("…");
  expect([...strip()].length).toBeLessThanOrEqual(25);
  for (const line of screen.screen()) expect([...line].length).toBeLessThanOrEqual(25);
});

test("tab and shift+tab switch the keys between the list and the Preview, and switch no tab", async () => {
  const screen = await repoView({ columns: 120, rows: 30 }, { openIssues: [issue("acme/busy", 12)] });
  /** The corner each box opens with: the list's, then the Preview's, heavy while the keys are in it. */
  const corners = (): { list: string; preview: string } => {
    const lines = screen.screen();
    const preview = lines.find((line) => line.includes(" Preview ")) ?? "";
    return {
      list: (lines.find((line) => /^[┏┌]/.test(line)) ?? "")[0] ?? "",
      preview: preview[preview.indexOf(" Preview ") - 1] ?? "",
    };
  };
  /** Whether the tab's label is drawn inverse, as the active tab is. */
  const active = (label: string): boolean => {
    const lines = screen.screen();
    const y = lines.findIndex((line) => line.includes(label));
    return screen.app.cell((lines[y] ?? "").indexOf(label), y).inverse;
  };

  expect(corners()).toEqual({ list: "┏", preview: "┌" });

  screen.app.press("tab");
  expect(corners()).toEqual({ list: "┌", preview: "┏" });

  screen.app.press("shift+tab");
  expect(corners()).toEqual({ list: "┏", preview: "┌" });

  // `tab` switches no tab: the tab on screen is the one the numbers and `gp`/`gi` show.
  expect(active("PRs · open · 1")).toBe(true);
  expect(active("Issues · open · 0")).toBe(false);
});

test("gp shows the PRs tab and gi the Issues tab, and `gg` still goes to the first Item", async () => {
  const screen = await repoView(
    { columns: 120, rows: 30 },
    { openIssues: [issue("acme/busy", 12), issue("acme/busy", 13)] },
  );
  /** The tab the strip draws inverse: the one on screen. */
  const active = (): string => {
    const lines = screen.screen();
    const y = lines.findIndex((line) => line.includes("PRs · open"));
    const row = lines[y] ?? "";
    for (const label of ["PRs · open", "Issues · open"]) {
      const at = row.indexOf(label);
      if (at >= 0 && screen.app.cell(at, y).inverse) return label;
    }
    return "";
  };
  /** The list's top border names the list the tab on screen shows. */
  const title = (): string => {
    const row = screen.screen().find((line) => line.startsWith("┏")) ?? "";
    return row.slice(1, row.indexOf("━")).trim();
  };
  /** Whether the focus band is on the list's row for `#number`, as opposed to the Preview's ref. */
  const focused = (number: number): boolean => {
    const lines = screen.screen();
    const box = (lines.find((line) => line.includes("┌ Preview ─")) ?? "").indexOf("┌");
    const y = lines.findIndex((line) => line.slice(0, box).includes(`#${number} `));
    return screen.app.cell(1, y).bg === LIGHT.focusBg;
  };

  expect(active()).toBe("PRs · open");

  screen.app.press("g");
  screen.app.press("i");
  expect(active()).toBe("Issues · open");
  expect(title()).toBe("Open Issues");

  screen.app.press("g");
  screen.app.press("p");
  expect(active()).toBe("PRs · open");
  expect(title()).toBe("Open PRs");

  // `gg` is still the list's start, past the tab chord the one `g` could have begun.
  screen.app.press("3");
  screen.app.press("G");
  expect(focused(13)).toBe(true);
  screen.app.press("g");
  screen.app.press("g");
  expect(focused(12)).toBe(true);
});

test("the footer is the screen's own keys, then the ones every screen answers", async () => {
  const screen = await repoView({ columns: 160, rows: 30 });

  expect(screen.screen().at(-1)).toBe(
    "j/k move · enter open · L Links · t Labels · 1/2/3 gp/gi · c open/closed · x untrack · tab preview · o y link · R reload · / search · ? help · q back",
  );
});

test("the footer keeps its first keys, the help and the way out at 80 columns", async () => {
  const footer = (await repoView({ columns: 80, rows: 30 })).screen().at(-1)?.trimEnd() ?? "";

  expect(footer).toBe("j/k move · enter open · o y link · R reload · / search · ? help · q back");
  expect([...footer].length).toBeLessThanOrEqual(80);
});

test("the Preview's keys are in the footer only while a Preview is drawn, and `tab` names the pane it moves to", async () => {
  const narrow = await repoView({ columns: 95, rows: 30 });
  expect(narrow.screen().at(-1)).not.toContain("J/K scroll preview");
  expect(narrow.screen().at(-1)).not.toContain("tab");

  const wide = await repoView({ columns: 200, rows: 30 });
  expect(wide.screen().at(-1)).toContain("J/K scroll preview");
  expect(wide.screen().at(-1)).toContain("tab preview");

  wide.app.press("tab");
  expect(wide.screen().at(-1)).toContain("tab list");
  expect(wide.screen().at(-1)).not.toContain("tab preview");
});

test("`?` shows the keys the repository answers, its chord written as it is typed", async () => {
  const screen = await repoView();

  screen.app.press("?");
  const text = screen.text();

  expect(text).toContain("gg / G");
  expect(text).not.toContain("g g");
});

/** A Repository view whose first PR carries two Links, the ones its own body records: a Closing Link
 * and a mention, both to Issues the same listing holds, so the box knows their titles. */
const linked = async (columns = 140, rows = 24): Promise<Screen> => {
  const screen = show({ columns, rows });
  screen.store.track("acme/busy");
  await screen.store.putRepo(
    "acme/busy",
    listing(
      "acme/busy",
      [
        pr("acme/busy", 7, {
          title: "Fix the thing",
          links: [
            { repo: "acme/busy", number: 12, kind: "closing" },
            { repo: "acme/busy", number: 30, kind: "mention" },
          ],
        }),
      ],
      { openIssues: [issue("acme/busy", 12, { title: "The thing it closes" }), issue("acme/busy", 30, { title: "An issue it mentions" })] },
    ),
  );
  screen.text();
  screen.app.press("r");
  screen.app.press("2");
  screen.text();
  return screen;
};

test("`L` draws the focused Item's Links list over the Preview, and esc closes it", async () => {
  const screen = await linked();
  expect(screen.text()).not.toContain("Links of acme/busy#7");

  screen.app.press("L");
  const lines = screen.screen();
  const text = lines.join("\n");

  expect(text).toContain("Links of acme/busy#7");
  expect(text).toContain("2 Links");
  expect(text).toContain("Closing Links");
  expect(text).toContain("The thing it closes");
  expect(text).toContain("acme/busy#30");
  // It holds the Repository view's keys, so the footer is the list's own line.
  expect(lines.at(-1)).toContain("Links: j k move · enter l open · o y link · esc L close");

  screen.app.press("escape");
  expect(screen.text()).not.toContain("Links of acme/busy#7");
  // Closing it leaves the Repository view where it was, its Preview beside the list.
  expect(screen.text()).toContain("acme/busy#7");
  expect(screen.screen().at(-1)).toContain("x untrack");
});

test("enter on a Link pushes that Item's page over the Repository view", async () => {
  const screen = await linked();

  screen.app.press("L");
  // The list's keys start on the first Link, the Closing one.
  screen.app.press("enter");

  expect(trail(screen)).toContain("Home › acme/busy › #12");
});

test("the Links list closes when a refresh moves the focus off the Item it was opened on", async () => {
  const screen = await linked();
  screen.app.press("L");
  expect(screen.text()).toContain("Links of acme/busy#7");

  // The refresh drops #7: the keys stay on the first row, which is another Item now, and the list it
  // holds is not that Item's.
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 8, { title: "Another thing" })]));
  const lines = screen.screen();

  expect(lines.join("\n")).not.toContain("Links of");
  expect(lines.at(-1)).not.toContain("Links:");
  expect(lines.at(-1)).toContain("x untrack");
  // The screen's own keys are back: `enter` opens the Item on the row, not the Link the list was on.
  screen.app.press("enter");
  expect(trail(screen)).toBe("Home › acme/busy › #8");
});

test("while x waits for its answer the footer is only the question", async () => {
  const screen = await repoView({ columns: 130, rows: 30 });

  screen.app.press("x");

  expect(screen.screen().at(-1)?.trimEnd()).toBe("Untrack acme/busy? y/n");
});

test("an Item's number and state icon sit where Home puts them, and a closed PR carries no flags", async () => {
  const screen = await repoView({ columns: PREVIEW_MIN_COLUMNS - 1, rows: 30 }, { closedPRsLast30Days: [pr("acme/busy", 5, { state: "MERGED" })] });
  screen.app.press("c");

  const lines = screen.screen();
  const y = lines.findIndex((line) => line.includes("#5"));

  expect(lines[y]?.slice(1, -1).trimEnd()).toBe(`  ${NF.merged} #5 PR 5`);
  expect(lines[y + 1]?.slice(1, -1).trim()).toBe("owner · 6m ago");
});

// The whole screen, so a layout change shows in the diff as the screen it draws (as in home.test.ts).
test("the Preview's box stands a blank column off the list, as Home's does", async () => {
  // An Issue row carries no flags, so its title runs on to the list's last column.
  const screen = await repoView(
    { columns: 120, rows: 24 },
    { openIssues: [issue("acme/busy", 12, { title: "Provisioner fails with 401 after the GitHub App token expires" })] },
  );
  screen.app.press("3");

  const lines = screen.screen();
  const box = (lines.find((line) => line.includes("┌ Preview ─")) ?? "").indexOf("┌");
  const row = lines.findIndex((line) => line.includes("#12"));

  // The title fills the list's own columns, and the column before the Preview's border stays blank.
  expect(screen.app.cell(box, row).text).toBe("│");
  expect(screen.app.cell(box - 2, row).text).not.toBe(" ");
  expect(screen.app.cell(box - 1, row).text).toBe(" ");
});

test("the Preview's box starts on the list's top border row, so the tab row stands over the list alone", async () => {
  const screen = await repoView({ columns: 120, rows: 30 });
  const lines = screen.screen();

  const tabs = lines.findIndex((line) => line.includes("PRs · open"));
  const list = lines.findIndex((line) => line.startsWith("┏"));
  const preview = lines.findIndex((line) => line.includes("┌ Preview ─"));

  // The two boxes line up as they do on Home: the tabs sit over the list, not over the Preview.
  expect(preview).toBe(list);
  expect(list).toBe(tabs + 1);
  expect(lines[tabs]).not.toContain("┌");
  expect(lines[tabs]).not.toContain("Preview");
});

test("the Preview's last body line is reachable with D and J in its shorter box", async () => {
  const body = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the body.`).join("\n\n");
  const screen = await repoView({ columns: 120, rows: 24 }, { openIssues: [issue("acme/busy", 12, { body })] });
  screen.app.press("3");

  // Its last line starts past the box's foot, and the box says how many lines are below it.
  expect(screen.text()).not.toContain("Line 60 of the body.");
  expect(screen.text()).toContain("↓");

  // Half a page at a time down to the end: the last line comes into view and nothing is below it.
  for (let i = 0; i < 40 && screen.text().includes("↓"); i += 1) screen.app.press("D");
  expect(screen.text()).not.toContain("↓");
  expect(screen.text()).toContain("Line 60 of the body.");

  // `J` walks it back after `K` pushed it out, so both keys reach the end of the shorter box.
  screen.app.press("K");
  screen.app.press("J");
  expect(screen.text()).toContain("Line 60 of the body.");
});

test("a repository view draws the whole screen", async () => {
  const screen = await repoView(
    { columns: 120, rows: 24 },
    { openIssues: [issue("acme/busy", 12, { title: "Pin me" })], closedLast30Days: [issue("acme/busy", 9, { state: "CLOSED" })] },
  );

  expect(screen.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home › acme/busy                                                                                        fetched just now
     1 Code    2 PRs · open · 1    3 Issues · open · 1
    ┏ Open PRs ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓ ┌ Preview ───────────────────────────────────────────┐
    ┃   #7 Fix the thing                                          ┃ │ open    acme/busy#7                               │
    ┃    owner · 6m ago                                             ┃ │Fix the thing                                       │
    ┃                                                               ┃ │owner · updated 6m ago                              │
    ┃                                                               ┃ │ review needed                                     │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │Body of 7                                           │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛ └────────────────────────────────────────────────────┘
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j/k move · enter open · L Links · t Labels · 1/2/3 gp/gi · o y link · R reload · / search · ? help · q back"
  `);
});

test("the list's border names the list the tab shows, and the Preview beside it is titled, single and muted", async () => {
  const screen = await repoView(
    { columns: 120, rows: 24 },
    { openIssues: [issue("acme/busy", 12)], closedPRsLast30Days: [pr("acme/busy", 5, { state: "MERGED" })], closedLast30Days: [issue("acme/busy", 9, { state: "CLOSED" })] },
  );

  /** The name on the list's top border: the words between its heavy left corner and its rule. */
  const title = (): string => {
    const row = screen.screen().find((line) => line.startsWith("┏")) ?? "";
    return row.slice(1, row.indexOf("━")).trim();
  };

  // The list takes the keys: heavy square corners, undimmed, its name on the top border build from
  // the tab and the list it shows.
  const top = screen.screen().findIndex((line) => line.startsWith("┏"));
  expect(screen.app.cell(0, top).dim).toBe(false);
  expect(title()).toBe("Open PRs");

  // Another tab, and the other list of the tab on screen, each rename the pane.
  screen.app.press("3");
  expect(title()).toBe("Open Issues");
  screen.app.press("c");
  expect(title()).toBe("Closed Issues");
  screen.app.press("2");
  expect(title()).toBe("Open PRs");
  screen.app.press("c");
  expect(title()).toBe("Closed PRs");

  // The Preview is single and muted, its own name on the border.
  const previewY = screen.screen().findIndex((line) => line.includes("┌ Preview ─"));
  const preview = screen.screen()[previewY]!;
  expect(screen.app.cell(preview.indexOf("┌"), previewY).dim).toBe(true);
  expect(screen.app.cell(preview.indexOf("Preview"), previewY).dim).toBe(true);
  // No rounded corner in the split: every box on it is square.
  expect(screen.text()).not.toContain("╭");
});

test("`?` names the screen and groups its keys, and lists every key the repository answers, at 80 and at 160 columns", async () => {
  for (const columns of [80, 160]) {
    const screen = await repoView({ columns, rows: 40 });
    screen.app.press("?");
    const box = screen.text();

    expect(box).toContain("Keys on the Repository view");
    expect(box).toContain("? or esc close");
    expect(box).toContain("Help: ? or esc close");
    for (const name of ["Everywhere", "Repository view"]) expect(box).toContain(name);
    // Every key this screen answers, once: the ones the app keeps on every screen, then its own.
    for (const key of ["j k, ↑ ↓", "d u, ctrl-d ctrl-u", "gg / G", "/", "R", "?", "q h esc", "ctrl-c", "enter l", "1 2 3, gp gi", "c", "p", "x", "o", "y"]) {
      expect(box).toContain(key);
    }
    // The Preview's keys only while a Preview is beside the list: 80 columns leaves it out, and
    // `tab` with it, since there is no second pane to move the keys into.
    expect(box.includes("J K, D U")).toBe(columns >= PREVIEW_MIN_COLUMNS);
    expect(box.includes("switch to the Preview and back")).toBe(columns >= PREVIEW_MIN_COLUMNS);
  }
});

test("a Repository view encodes the panes it draws, shorter than the frame they describe, at 80 and at 200 columns", async () => {
  const shapes = [
    [80, 24, ["list"]],
    [200, 50, ["list", "pre"]],
  ] as const;
  for (const [columns, rows, drawn] of shapes) {
    const screen = await repoView({ columns, rows, debug: true });
    // The frame the comment describes, before the composer floats over it.
    const was = screen.text();
    const comment = await debugComment(screen, "the Preview's body starts one row too low");
    const text = screen.written.at(-1)!.text;

    // The screen's own panes as it drew them, between the chrome the app writes around it. A narrow
    // Repository view has no Preview beside the list to write.
    expect(panesOf(comment)).toEqual(["top", ...drawn, "remark", "foot"]);
    // Every pane the screen drew carries the rows that were in it, never an empty list or Preview.
    expectCommentFits(comment, { columns, rows, frame: was, text, rowsIn: drawn });
  }
});

test("a Repository view writes its stack and its panes as a Debug comment", async () => {
  const screen = await repoView(
    { columns: 120, rows: 24, debug: true },
    { openIssues: [issue("acme/busy", 12)], closedLast30Days: [issue("acme/busy", 9, { state: "CLOSED", title: "Old news" })] },
  );
  // Another tab, the other list of it, and the keys moved into the Preview: the three fields that
  // differ from their defaults, under the repository the screen is.
  screen.app.press("3");
  screen.app.press("c");
  screen.app.press("tab");
  screen.text();
  const comment = await debugComment(screen, "the closed list's window line sits one row too low");

  expect(comment["stack"]).toEqual([{ s: "home" }, { s: "repo", r: "acme/busy", tab: "issues", list: "closed", f: "preview" }]);
  expect(panesOf(comment)).toEqual(["top", "list", "pre", "remark", "foot"]);

  // The list: the pane the tab names, its border and its content two cells in, the keys on its first
  // Item, and the rows it drew — the Item as its number, Mark codes and title, then its own line,
  // then the blank row and the words of the closed window under it.
  const list = paneOf(comment, "list");
  expect(list).toMatchObject({ p: "list", bd: "s", in: [0, 0, 0, 2], t: "Closed Issues", cur: 0 });
  expect(list["rows"]).toEqual([[9, "c", "Old news"], "owner · 2m ago", "", CLOSED_WINDOW]);

  // The Preview: square and titled, wrapping its code, on the Item the tab shows.
  const pre = paneOf(comment, "pre");
  expect(pre).toMatchObject({ p: "pre", bd: "s", t: "Preview", wrap: 1 });
  expect(pre["rows"]).toEqual([["#9", "closed"], "Old news", "owner · updated 2m ago", "", "Body of 9"]);

  // Each box is the one the frame draws it in, borders included. The keys are in the Preview, so its
  // border is the heavy one and the list beside it, single, opens at the frame's left edge: both
  // boxes start on the row of the list's `┌`, and each ends where its own corners do.
  const lines = screen.screen();
  const top = lines.findIndex((line) => line.includes("┌"));
  const border = lines[top]!;
  /** The last row that carries `mark`. */
  const lastRow = (mark: string): number => lines.reduce((found, line, i) => (line.includes(mark) ? i : found), -1);
  const listBox = list["b"] as [number, number, number, number];
  const preBox = pre["b"] as [number, number, number, number];
  expect(listBox[0]).toBe(0);
  expect(listBox[1]).toBe(top);
  expect(listBox[2]).toBe(border.indexOf("┐") + 1);
  expect(listBox[1] + listBox[3] - 1).toBe(lastRow("└"));
  expect([preBox[0], preBox[1]]).toEqual([border.indexOf("┏"), top]);
  expect(preBox[0] + preBox[2] - 1).toBe(border.indexOf("┓"));
  expect(preBox[1] + preBox[3] - 1).toBe(lastRow("┗"));
});

test("Code opens on the cached README at once, then reads the head once after the first frame", async () => {
  const requests: GhRequest[] = [];
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "docs/README.md");
  const screen = await openCode(
    branchTransport({
      requests,
      head: BRANCH_HEAD,
      readmes: { [CODE_SHA]: cachedReadme },
      trees: { [CODE_SHA]: rawTree(["docs/README.md"]) },
    }),
    { columns: 140, rows: 30, cached: { head: BRANCH_HEAD, readme: cachedReadme } },
  );

  // The first frame draws what the cache holds, and leaves the read for a later turn.
  const first = screen.text();
  expect(requests).toEqual([]);
  expect(first).toContain("docs/README.md");
  expect(first).toContain("Cached README");
  expect(first).toContain("Cached body.");
  expect(first).toContain("main @ a1b2c3d · fetched just now");
  const tabRow = screen.screen()[1] ?? "";
  expect(screen.app.cell(tabRow.indexOf("Code"), 1).inverse).toBe(true);

  const after = (await screen.tick()).join("\n");
  expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
    "POST graphql",
    `GET repos/acme/busy/git/trees/${CODE_SHA}?recursive=1`,
    "POST graphql",
  ]);
  expect(after).toContain("Cached body.");
  expect(after).toContain("main @ a1b2c3d · fetched just now");

  // Once per entry: no redraw or tab trip asks GitHub again.
  await screen.tick();
  screen.app.press("2");
  screen.app.press("1");
  await screen.tick();
  expect(requests).toHaveLength(3);
});

test("R twice while a Code read is in flight makes one head request", async () => {
  const requests: GhRequest[] = [];
  const gate = deferred<GhResponse>();
  const cachedReadme = readmeOf("# Cached README\n\nCached body.");
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    onRequest: (request) =>
      request.path === "graphql" && !(request.body ?? "").includes("query CommitHistory") ? gate.promise : undefined,
  });
  const screen = await openCode(transport, { columns: 120, rows: 30, cached: { head: BRANCH_HEAD, readme: cachedReadme } });

  // The first frame's read reaches the head request and waits there.
  await screen.tick();
  const headRequests = (): number =>
    requests.filter((request) => request.path === "graphql" && !(request.body ?? "").includes("query CommitHistory")).length;
  expect(headRequests()).toBe(1);

  // Each R asks to reload while that read is in flight; both must wait for it, not start another.
  screen.app.press("R");
  screen.app.press("R");
  expect(headRequests()).toBe(1);

  gate.resolve(headAnswer(BRANCH_HEAD));
  const after = (await screen.tick()).join("\n");
  expect(headRequests()).toBe(1);
  expect(after).toContain("Cached body.");
  expect(after).not.toContain("could not refresh");
});

test("Code says loading until its head and README arrive, and says a commit has no README", async () => {
  const requests: GhRequest[] = [];
  const screen = await openCode(
    branchTransport({ requests, head: BRANCH_HEAD, trees: { [CODE_SHA]: rawTree(["README.md"]) } }),
    { columns: 120, rows: 30 },
  );

  const first = screen.text();
  expect(first).toContain("┏ Code");
  expect(first).toContain("loading…");
  expect(trail(screen)).not.toContain("main @");
  expect(requests).toEqual([]);

  const after = (await screen.tick()).join("\n");
  expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
    "POST graphql",
    `GET repos/acme/busy/readme?ref=${CODE_SHA}`,
    `GET repos/acme/busy/commits/${CODE_SHA}`,
    `GET repos/acme/busy/git/trees/${CODE_SHA}?recursive=1`,
    "POST graphql",
  ]);
  expect(after).toContain("This commit has no README.");
  expect(after).not.toContain("loading…");
  expect(trail(screen)).toContain("main @ a1b2c3d");
});

test("Code says a repository has no commits, and makes no README request", async () => {
  const requests: GhRequest[] = [];
  const screen = await openCode(branchTransport({ requests, head: null }), { columns: 120, rows: 30 });

  expect(screen.text()).toContain("loading…");
  expect(screen.text()).not.toContain("This repository has no commits.");

  const after = (await screen.tick()).join("\n");
  expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual(["POST graphql"]);
  expect(after).toContain("This repository has no commits.");
  expect(trail(screen)).not.toContain("main @");
});

test("Code says a cached commit has no README at once and only checks its head", async () => {
  const requests: GhRequest[] = [];
  const screen = await openCode(
    branchTransport({ requests, head: BRANCH_HEAD, trees: { [CODE_SHA]: rawTree(["README.md"]) } }),
    {
      columns: 120,
      rows: 30,
      cached: { head: BRANCH_HEAD, readme: null },
    },
  );

  expect(screen.text()).toContain("This commit has no README.");
  expect(trail(screen)).toContain("main @ a1b2c3d");
  expect(requests).toEqual([]);

  const after = (await screen.tick()).join("\n");
  expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
    "POST graphql",
    `GET repos/acme/busy/git/trees/${CODE_SHA}?recursive=1`,
    "POST graphql",
  ]);
  expect(after).toContain("This commit has no README.");
  expect(trail(screen)).toContain("main @ a1b2c3d");
});

test("Code says a cached commit has no commits", async () => {
  const requests: GhRequest[] = [];
  const screen = await openCode(branchTransport({ requests, head: null }), {
    columns: 120,
    rows: 30,
    cached: { head: null },
  });

  expect(screen.text()).toContain("This repository has no commits.");
  await screen.tick();
  expect(screen.text()).toContain("This repository has no commits.");
});

test("Code says README is too large, titles it with its path, and still opens and copies it", async () => {
  const requests: GhRequest[] = [];
  const cachedReadme = readmeOf(null, "README.md");
  const screen = await openCode(
    branchTransport({ requests, head: BRANCH_HEAD, readmes: { [CODE_SHA]: cachedReadme } }),
    { columns: 120, rows: 30, cached: { head: BRANCH_HEAD, readme: cachedReadme } },
  );
  await screen.tick();

  const text = screen.text();
  expect(text).toContain("┏ README.md");
  expect(text).toContain("README is too large to show — press o to open it on GitHub.");
  expect(text).toContain("main @ a1b2c3d · fetched just now");

  screen.app.press("o");
  expect(screen.opened).toEqual([cachedReadme.htmlUrl]);
  screen.app.press("y");
  expect(screen.app.copied()).toEqual([cachedReadme.htmlUrl]);
});

test("Code says not tracked and makes no request once the repository leaves the Allowlist", async () => {
  const requests: GhRequest[] = [];
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const screen = await openCode(
    branchTransport({ requests, head: BRANCH_HEAD, readmes: { [CODE_SHA]: cachedReadme } }),
    { columns: 120, rows: 30, cached: { head: BRANCH_HEAD, readme: cachedReadme } },
  );
  expect(screen.text()).toContain("Cached body.");

  screen.store.untrack("acme/busy");
  const after = screen.text();
  expect(after).toContain("not tracked");
  expect(after).not.toContain("Cached body.");
  expect(trail(screen)).not.toContain("main @");
  await screen.tick();
  expect(requests).toEqual([]);
});

test("a moved head keeps the old README until the new head's README lands", async () => {
  const requests: GhRequest[] = [];
  const gate = deferred<GhResponse>();
  const oldReadme = readmeOf("# Old README\n\nOld body.", "README.md", CODE_SHA);
  const newReadme = readmeOf("# New README\n\nNew body.", "docs/README.md", NEXT_SHA);
  const transport = branchTransport({
    requests,
    head: { name: "main", sha: NEXT_SHA },
    readmes: { [CODE_SHA]: oldReadme, [NEXT_SHA]: newReadme },
    onRequest: (request) => (request.path.endsWith(`/readme?ref=${NEXT_SHA}`) ? gate.promise : undefined),
  });
  const screen = await openCode(transport, { columns: 120, rows: 30, cached: { head: BRANCH_HEAD, readme: oldReadme } });

  expect(screen.text()).toContain("Old body.");
  expect(screen.text()).toContain("main @ a1b2c3d");
  expect(screen.store.getDefaultBranchHead("acme/busy")?.value).toEqual(BRANCH_HEAD);

  const pending = (await screen.tick()).join("\n");
  expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
    "POST graphql",
    `GET repos/acme/busy/readme?ref=${NEXT_SHA}`,
  ]);
  expect(pending).toContain("Old body.");
  expect(pending).not.toContain("New body.");
  expect(pending).not.toContain("docs/README.md");
  expect(pending).toContain("main @ a1b2c3d · fetched just now");
  expect(pending).not.toContain("b2c3d4e");
  expect(screen.store.getDefaultBranchHead("acme/busy")?.value).toEqual(BRANCH_HEAD);

  gate.resolve(readmeAnswer(newReadme));
  const landed = (await screen.tick()).join("\n");
  expect(landed).toContain("New body.");
  expect(landed).not.toContain("Old body.");
  expect(landed).toContain("docs/README.md");
  expect(landed).toContain("main @ b2c3d4e · fetched just now");
  expect(landed).not.toContain("a1b2c3d");
  expect(screen.store.getDefaultBranchHead("acme/busy")?.value).toEqual({ name: "main", sha: NEXT_SHA });
});

test("a failed head read keeps the drawn README and names the reason", async () => {
  const requests: GhRequest[] = [];
  const oldReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const transport = branchTransport({
    requests,
    onRequest: (request) => (request.path === "graphql" ? jsonAnswer("graphql boom", 500) : undefined),
  });
  const screen = await openCode(transport, { columns: 120, rows: 30, cached: { head: BRANCH_HEAD, readme: oldReadme } });

  const after = (await screen.tick()).join("\n");
  expect(after).toContain("Cached body.");
  expect(after).toContain("could not refresh the default branch: POST graphql failed (500): graphql boom");
  expect(after).toContain("main @ a1b2c3d · fetched just now");
});

test("when a moved head's README fails, the old README and its commit stay on screen", async () => {
  const requests: GhRequest[] = [];
  const oldReadme = readmeOf("# Old README\n\nOld body.", "README.md", CODE_SHA);
  const transport = branchTransport({
    requests,
    head: { name: "main", sha: NEXT_SHA },
    onRequest: (request) =>
      request.path.includes(`/readme?ref=${NEXT_SHA}`) ? jsonAnswer("readme boom", 500) : undefined,
  });
  const screen = await openCode(transport, { columns: 120, rows: 30, cached: { head: BRANCH_HEAD, readme: oldReadme } });

  const after = (await screen.tick()).join("\n");
  expect(after).toContain("Old body.");
  expect(after).toContain("could not refresh the default branch: GET");
  expect(after).toContain(`repos/acme/busy/readme?ref=${NEXT_SHA} failed`);
  expect(after).toContain("(500): readme boom");
  expect(trail(screen)).toContain("main @ a1b2c3d · fetched just now");
  expect(trail(screen)).not.toContain("b2c3d4e");
  // A failed README read leaves the old README's commit in the cache for the next entry.
  expect(screen.store.getDefaultBranchHead("acme/busy")?.value?.sha).toBe(CODE_SHA);

  const second = await openCode(transport, { columns: 120, rows: 30, store: screen.store, clock: screen.clock });
  expect(second.text()).toContain("Old body.");
  expect(second.text()).not.toContain("New body.");
  expect(trail(second)).toContain("main @ a1b2c3d");
  expect(trail(second)).not.toContain("b2c3d4e");
  const revisited = (await second.tick()).join("\n");
  expect(revisited).toContain("Old body.");
  expect(revisited).toContain("(500): readme boom");
  expect(trail(second)).toContain("main @ a1b2c3d");
});

test("o opens the README, y copies its link, and x asks before untracking from Code", async () => {
  const cachedReadme = readmeOf("# Read me\n\nBody.", "docs/README.md");
  const screen = await openCode(NO_COMMITS, {
    columns: 120,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: cachedReadme },
  });

  screen.app.press("o");
  expect(screen.opened).toEqual([cachedReadme.htmlUrl]);

  screen.app.press("y");
  expect(screen.app.copied()).toEqual([cachedReadme.htmlUrl]);
  expect(screen.text()).toContain("Copied");

  screen.app.press("x");
  expect(screen.screen().at(-1)).toContain("Untrack acme/busy? y/n");
  screen.app.press("n");
  expect(screen.store.trackedRepositories()).toEqual(["acme/busy"]);

  screen.app.press("x");
  screen.app.press("y");
  expect(screen.store.trackedRepositories()).toEqual([]);
  expect(screen.text()).toContain("No Tracked Repositories yet");
});

test("a rate-limited read backs off, keeps the README, and starts no read until the limit clears", async () => {
  const requests: GhRequest[] = [];
  const errors: RateLimited[] = [];
  let limited = true;
  const oldReadme = readmeOf("# Old README\n\nOld body.", "README.md", CODE_SHA);
  const newReadme = readmeOf("# New README\n\nNew body.", "README.md", NEXT_SHA);
  const transport = branchTransport({
    requests,
    head: { name: "main", sha: NEXT_SHA },
    readmes: { [NEXT_SHA]: newReadme },
    trees: { [NEXT_SHA]: rawTree(["README.md"]) },
    onRequest: (request) =>
      limited && request.path === "graphql"
        ? jsonAnswer({ message: "API rate limit exceeded" }, 429, { "retry-after": "60" })
        : undefined,
  });
  const screen = await openCode(transport, {
    columns: 120,
    rows: 30,
    cached: { head: BRANCH_HEAD, readme: oldReadme },
    onBackOff: (error) => errors.push(error),
  });

  const rateText = (await screen.tick()).join("\n");
  expect(errors).toHaveLength(1);
  expect(errors[0]).toBeInstanceOf(RateLimited);
  expect(errors[0]?.resetAt?.getTime()).toBe(screen.clock() + 60_000);
  expect(rateText).toContain("Old body.");
  expect(rateText).toContain("could not refresh the default branch: GitHub rate limit:");
  expect(rateText).toContain("main @ a1b2c3d · GitHub rate limit: resumes");
  expect(requests).toHaveLength(1);

  // `R` reloads the repository but starts no Code read while backed off.
  screen.app.press("R");
  await screen.tick();
  expect(requests).toHaveLength(1);
  expect(screen.refreshed).toEqual(["acme/busy"]);

  limited = false;
  screen.clock.advance(60_000);
  screen.app.press("R");
  const after = (await screen.tick()).join("\n");
  expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
    "POST graphql",
    "POST graphql",
    `GET repos/acme/busy/readme?ref=${NEXT_SHA}`,
    `GET repos/acme/busy/git/trees/${NEXT_SHA}?recursive=1`,
    "POST graphql",
  ]);
  expect(after).toContain("New body.");
  expect(after).not.toContain("Old body.");
  expect(after).not.toContain("could not refresh");
});

test("Code scrolls the README with j/k, d/u, gg/G, marks the border, and keeps its scroll across tabs", async () => {
  const paragraphs = Array.from({ length: 80 }, (_, index) => `Paragraph ${index + 1}.`).join("\n\n");
  const cachedReadme = readmeOf(paragraphs, "README.md");
  const screen = await openCode(NO_COMMITS, {
    columns: 100,
    rows: 18,
    cached: { head: BRANCH_HEAD, readme: cachedReadme },
  });

  const topBorder = (): string => screen.screen().find((line) => line.includes("README.md") && line.includes("┏")) ?? "";
  const bottomBorder = (): string => screen.screen().find((line) => line.includes("└") && line.includes("┗")) ?? "";
  const linesAbove = (): number => Number(/↑ (\d+)/.exec(topBorder())?.[1] ?? 0);

  expect(screen.text()).toContain("Paragraph 1.");
  expect(screen.text()).not.toContain("Paragraph 80.");
  expect(topBorder()).not.toContain("↑");
  expect(bottomBorder()).toMatch(/↓ \d+ more lines?/);

  screen.app.press("j");
  expect(topBorder()).toMatch(/↑ 1 more line/);
  expect(screen.text()).toContain("Paragraph 2.");

  screen.app.press("d");
  expect(linesAbove()).toBeGreaterThan(1);

  screen.app.press("G");
  expect(topBorder()).toContain("↑");
  expect(bottomBorder()).not.toContain("↓");
  expect(screen.text()).toContain("Paragraph 80.");

  screen.app.press("g");
  screen.app.press("g");
  expect(topBorder()).not.toContain("↑");
  expect(screen.text()).toContain("Paragraph 1.");
  expect(screen.text()).not.toContain("Paragraph 80.");

  // The bottom is kept when the keys visit another tab and come back.
  screen.app.press("G");
  const bottom = screen.text();
  screen.app.press("2");
  expect(screen.text()).toContain("Open PRs");
  screen.app.press("1");
  expect(screen.text()).toBe(bottom);
});

test("a half-typed g does not survive a tab switch or a key the screen answers", async () => {
  const paragraphs = Array.from({ length: 80 }, (_, index) => `Paragraph ${index + 1}.`).join("\n\n");
  const cachedReadme = readmeOf(paragraphs, "README.md");
  const transport = branchTransport({ requests: [], head: BRANCH_HEAD, readmes: { [CODE_SHA]: cachedReadme } });
  const setup = async (): Promise<{ screen: Screen; before: string }> => {
    const screen = await openCode(transport, { columns: 120, rows: 18, cached: { head: BRANCH_HEAD, readme: cachedReadme } });
    screen.app.press("j");
    screen.app.press("j");
    return { screen, before: screen.text() };
  };

  // Every key after the tab switch starts from a fresh screen, so a failure names the key: `p` and
  // `i` must not reach PRs or Issues, and the lone `g` must not scroll the README back to its top.
  for (const middle of [[], ["x", "n"]] as const) {
    for (const key of ["p", "i", "g"]) {
      const { screen, before } = await setup();
      for (const pressed of ["g", "2", "1", ...middle, key]) screen.app.press(pressed);
      expect(screen.text()).toBe(before);
    }
  }
});

test("w toggles the shared wrap setting, and arrows step long code lines only while wrap is off", async () => {
  const longCode = `${"x".repeat(100)}TAILMARK`;
  const cachedReadme = readmeOf(`# Wide\n\n\`\`\`ts\nconst line = "${longCode}";\n\`\`\`\n`, "README.md");
  const screen = await openCode(NO_COMMITS, {
    columns: 80,
    rows: 20,
    cached: { head: BRANCH_HEAD, readme: cachedReadme },
  });

  expect(screen.text()).toContain("TAILMARK");

  screen.app.press("w");
  expect(screen.store.setting("tui.overview.wrap")).toBe("off");
  expect(screen.text()).not.toContain("TAILMARK");
  expect(screen.text()).toContain("const line =");
  // Wrapping off, the code is one row cut at the pane edge; `→` steps it sideways.
  for (let index = 0; index < 30; index += 1) screen.app.press("right");
  expect(screen.text()).toContain("TAILMARK");
  for (let index = 0; index < 30; index += 1) screen.app.press("left");
  expect(screen.text()).not.toContain("TAILMARK");

  screen.app.press("w");
  expect(screen.store.setting("tui.overview.wrap")).toBe("on");
  expect(screen.text()).toContain("TAILMARK");
});

test("Item keys do nothing on Code and its footer and help do not offer them", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const screen = await openCode(NO_COMMITS, { columns: 160, rows: 30, cached: { head: BRANCH_HEAD, readme: cachedReadme } });

  expect(screen.screen().at(-1)).toBe(
    "j/k scroll · d/u page · gg/G ends · w wrap · tab · H history · F files · gf files · go/gd · < > = · o y link · R reload · / search · ? help · q back",
  );
  const before = screen.text();
  for (const key of ["c", "L", "t", "p", "enter"]) {
    screen.app.press(key);
    expect(screen.text()).toBe(before);
  }
  expect(trail(screen)).toContain("Home › acme/busy");

  screen.app.press("?");
  const help = screen.text();
  expect(help).toContain("Keys on the Repository view");
  expect(help).toContain("scroll the README");
  for (const item of [
    "open the Item",
    "open or closed, this tab only",
    "open Links or Labels list",
    "pin or unpin the Issue",
    "switch to the Preview and back",
  ]) {
    expect(help).not.toContain(item);
  }
});

test("a moved default branch head is drawn after a minute, keeping the old README and its scroll", async () => {
  const oldReadme = readmeOf(Array.from({ length: 40 }, (_, i) => `Old line ${i + 1}.`).join("\n\n"), "README.md", CODE_SHA);
  const newReadme = readmeOf(Array.from({ length: 40 }, (_, i) => `New line ${i + 1}.`).join("\n\n"), "README.md", NEXT_SHA);
  let currentSha = CODE_SHA;
  let etag: string | null = 'W/"1"';
  let held: ReturnType<typeof deferred<GhResponse>> | null = null;
  const server = {
    requests: [] as GhRequest[],
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: oldReadme } as Record<string, Readme | null>,
    onRequest: (request: GhRequest): GhResponse | Promise<GhResponse> | undefined => {
      if (request.path === COMMITS_PATH) {
        const sent = request.headers?.["If-None-Match"];
        if (sent !== undefined && sent === etag) return jsonAnswer("", 304, etag === null ? {} : { etag });
        return jsonAnswer([{ sha: currentSha }], 200, etag === null ? {} : { etag });
      }
      if (held !== null && request.path === `repos/acme/busy/readme?ref=${NEXT_SHA}`) return held.promise;
      return undefined;
    },
  };
  const screen = await liveCode(branchTransport(server), { cached: { head: BRANCH_HEAD, readme: oldReadme } });
  screen.app.press("G");
  expect(screen.text()).toContain("Old line 40.");
  server.requests.length = 0;
  server.head = { name: "main", sha: NEXT_SHA };
  server.readmes[NEXT_SHA] = newReadme;
  currentSha = NEXT_SHA;
  etag = 'W/"2"';
  held = deferred<GhResponse>();

  const pending = await screen.pollText();
  expect(server.requests[0]).toEqual({ method: "GET", path: COMMITS_PATH, headers: undefined });
  expect(pending).toContain("Old line 40.");
  expect(pending).not.toContain("New line 1.");

  held.resolve(readmeAnswer(newReadme));
  held = null;
  const after = (await screen.flush()).join("\n");
  expect(after).toContain("New line 40.");
  expect(after).not.toContain("Old line 40.");
});

test("a 304 from the commits probe makes no other request", async () => {
  const oldReadme = readmeOf("# Old README\n\nOld body.", "README.md", CODE_SHA);
  const etag = 'W/"head-1"';
  const server = {
    requests: [] as GhRequest[],
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: oldReadme } as Record<string, Readme | null>,
    onRequest: (request: GhRequest): GhResponse | undefined => {
      if (request.path !== COMMITS_PATH) return undefined;
      return request.headers?.["If-None-Match"] === etag
        ? jsonAnswer("", 304, { etag })
        : jsonAnswer([{ sha: CODE_SHA }], 200, { etag });
    },
  };
  const screen = await liveCode(branchTransport({ ...server, trees: { [CODE_SHA]: rawTree(["README.md"]) } }), { cached: { head: BRANCH_HEAD, readme: oldReadme } });
  server.requests.length = 0;

  const first = await screen.pollText();
  expect(first).toContain("Old body.");
  expect(server.requests.map((request) => request.path)).toEqual([COMMITS_PATH]);

  server.requests.length = 0;
  const second = await screen.pollText();
  expect(second).toContain("Old body.");
  expect(server.requests).toEqual([{ method: "GET", path: COMMITS_PATH, headers: { "If-None-Match": etag } }]);
});

test("leaving the Repository view stops its default branch head check", async () => {
  const oldReadme = readmeOf("# Old README\n\nOld body.");
  const server = { requests: [] as GhRequest[], head: BRANCH_HEAD, readmes: { [CODE_SHA]: oldReadme } as Record<string, Readme | null> };
  const screen = await liveCode(branchTransport(server), { cached: { head: BRANCH_HEAD, readme: oldReadme } });
  screen.app.press("escape");
  server.requests.length = 0;

  await screen.pollText();
  expect(server.requests).toEqual([]);
});

test("a Repository view under an Item page still has its default branch head checked", async () => {
  const oldReadme = readmeOf("# Old README\n\nOld body.", "README.md", CODE_SHA);
  const newReadme = readmeOf("# New README\n\nNew body.", "README.md", NEXT_SHA);
  let currentSha = CODE_SHA;
  const server = {
    requests: [] as GhRequest[],
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: oldReadme } as Record<string, Readme | null>,
    onRequest: (request: GhRequest): GhResponse | undefined =>
      request.path === COMMITS_PATH ? jsonAnswer([{ sha: currentSha }], 200, { etag: 'W/"head"' }) : undefined,
  };
  const screen = await liveCode(branchTransport(server), { cached: { head: BRANCH_HEAD, readme: oldReadme } });
  screen.app.press("2");
  screen.app.press("enter");
  await screen.flush();
  expect(trail(screen)).toContain("Home › acme/busy › #7");

  server.head = { name: "main", sha: NEXT_SHA };
  server.readmes[NEXT_SHA] = newReadme;
  currentSha = NEXT_SHA;
  await screen.pollText();
  expect(screen.store.getDefaultBranchHead("acme/busy")?.value?.sha).toBe(NEXT_SHA);
  expect(screen.store.getReadme("acme/busy", NEXT_SHA)?.value?.text).toContain("New body.");

  screen.app.press("escape");
  screen.app.press("1");
  expect(screen.text()).toContain("New body.");
});

test("two Repository views of one repository share a single default branch head check", async () => {
  const oldReadme = readmeOf("# Old README\n\nOld body.");
  const etag = 'W/"head"';
  const server = {
    requests: [] as GhRequest[],
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: oldReadme } as Record<string, Readme | null>,
    onRequest: (request: GhRequest): GhResponse | undefined => {
      if (request.path !== COMMITS_PATH) return undefined;
      return request.headers?.["If-None-Match"] === etag
        ? jsonAnswer("", 304, { etag })
        : jsonAnswer([{ sha: CODE_SHA }], 200, { etag });
    },
  };
  const screen = await liveCode(branchTransport({ ...server, trees: { [CODE_SHA]: rawTree(["README.md"]) } }), {
    cached: { head: BRANCH_HEAD, readme: oldReadme },
    itemAsRepo: true,
  });
  screen.app.press("2");
  screen.app.press("enter");
  await screen.flush();
  server.requests.length = 0;

  await screen.pollText();
  expect(server.requests.map((request) => request.path)).toEqual([COMMITS_PATH]);

  screen.app.press("escape");
  server.requests.length = 0;
  await screen.pollText();
  expect(server.requests).toEqual([{ method: "GET", path: COMMITS_PATH, headers: { "If-None-Match": etag } }]);

  screen.app.press("escape");
  server.requests.length = 0;
  await screen.pollText();
  expect(server.requests).toEqual([]);
});

test("a default branch check that meets a rate limit backs off, then recovers once it clears", async () => {
  const oldReadme = readmeOf("# Old README\n\nOld body.", "README.md", CODE_SHA);
  const newReadme = readmeOf("# New README\n\nNew body.", "README.md", NEXT_SHA);
  let limited = true;
  let currentSha = CODE_SHA;
  const server = {
    requests: [] as GhRequest[],
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: oldReadme } as Record<string, Readme | null>,
    onRequest: (request: GhRequest): GhResponse | undefined => {
      if (request.path !== COMMITS_PATH) return undefined;
      if (limited) return jsonAnswer({ message: "API rate limit exceeded" }, 429, { "retry-after": "120" });
      return jsonAnswer([{ sha: currentSha }], 200, { etag: 'W/"2"' });
    },
  };
  const screen = await liveCode(branchTransport(server), { cached: { head: BRANCH_HEAD, readme: oldReadme } });
  server.requests.length = 0;
  const failed = await screen.pollText();
  expect(failed).toContain("Old body.");
  expect(failed).toContain("could not refresh the default branch: GitHub rate limit:");
  expect(screen.poller.status().backedOffUntil).toEqual(new Date(screen.clock() + 120_000));
  expect(server.requests.map((request) => request.path)).toEqual([COMMITS_PATH]);

  limited = false;
  server.head = { name: "main", sha: NEXT_SHA };
  server.readmes[NEXT_SHA] = newReadme;
  currentSha = NEXT_SHA;
  const quiet = await screen.pollText();
  expect(quiet).toContain("Old body.");
  expect(quiet).toContain("could not refresh the default branch");
  expect(server.requests.map((request) => request.path)).toEqual([COMMITS_PATH]);

  const recovered = await screen.pollText();
  expect(recovered).toContain("New body.");
  expect(recovered).not.toContain("could not refresh");
  expect(screen.poller.status().backedOffUntil).toBeNull();
});

test("a Repository view entered during back-off draws loading, then reads its default branch when it clears", async () => {
  const loadedReadme = readmeOf("# Loaded README\n\nLoaded body.", "README.md", CODE_SHA);
  const server = {
    requests: [] as GhRequest[],
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: loadedReadme } as Record<string, Readme | null>,
    onRequest: (request: GhRequest): GhResponse | undefined =>
      request.path === COMMITS_PATH ? jsonAnswer([{ sha: CODE_SHA }], 200, { etag: 'W/"head"' }) : undefined,
  };
  const screen = await liveCode(branchTransport(server), { backedOffFor: 60_000 });
  expect(screen.text()).toContain("loading…");
  expect(server.requests).toEqual([]);

  const loaded = await screen.pollText();
  expect(loaded).toContain("Loaded body.");
  expect(loaded).not.toContain("loading…");
});

test("untracking stops the default branch head check at once and makes no request", async () => {
  const oldReadme = readmeOf("# Old README\n\nOld body.");
  const server = { requests: [] as GhRequest[], head: BRANCH_HEAD, readmes: { [CODE_SHA]: oldReadme } as Record<string, Readme | null> };
  const screen = await liveCode(branchTransport(server), { cached: { head: BRANCH_HEAD, readme: oldReadme } });
  screen.store.untrack("acme/busy");
  server.requests.length = 0;

  const text = await screen.pollText();
  expect(server.requests).toEqual([]);
  expect(text).toContain("not tracked");
});

test("an empty repository's 409 commits probe is no commits, not a failure, and is checked each minute", async () => {
  const newReadme = readmeOf("# Appeared README\n\nAppeared body.", "README.md", NEXT_SHA);
  let currentSha: string | null = null;
  const server: { requests: GhRequest[]; head: DefaultBranchHead | null; readmes: Record<string, Readme | null>; onRequest: (request: GhRequest) => GhResponse | undefined } = {
    requests: [],
    head: null,
    readmes: { [NEXT_SHA]: newReadme },
    onRequest: (request) => {
      if (request.path !== COMMITS_PATH) return undefined;
      return currentSha === null
        ? jsonAnswer({ message: "Git Repository is empty." }, 409)
        : jsonAnswer([{ sha: currentSha }], 200, { etag: 'W/"2"' });
    },
  };
  const screen = await liveCode(branchTransport(server), { cached: { head: null } });
  server.requests.length = 0;
  const empty = await screen.pollText();
  expect(empty).toContain("This repository has no commits.");
  expect(empty).not.toContain("could not refresh");
  expect(server.requests.map((request) => request.path)).toEqual([COMMITS_PATH]);

  server.head = { name: "main", sha: NEXT_SHA };
  currentSha = NEXT_SHA;
  server.requests.length = 0;
  const appeared = await screen.pollText();
  expect(server.requests.map((request) => request.path)).toContain(COMMITS_PATH);
  expect(appeared).toContain("Appeared body.");
});

test("a failed README read retries on the next check and clears its failure line when it lands", async () => {
  const oldReadme = readmeOf("# Old README\n\nOld body.", "README.md", CODE_SHA);
  const newReadme = readmeOf("# New README\n\nNew body.", "README.md", NEXT_SHA);
  let currentSha = CODE_SHA;
  let readmeFails = true;
  const server = {
    requests: [] as GhRequest[],
    head: BRANCH_HEAD as DefaultBranchHead,
    readmes: { [CODE_SHA]: oldReadme } as Record<string, Readme | null>,
    onRequest: (request: GhRequest): GhResponse | undefined => {
      if (request.path === COMMITS_PATH) return jsonAnswer([{ sha: currentSha }], 200, { etag: 'W/"head"' });
      if (readmeFails && request.path === `repos/acme/busy/readme?ref=${NEXT_SHA}`) {
        return jsonAnswer({ message: "readme boom" }, 500);
      }
      return undefined;
    },
  };
  const screen = await liveCode(branchTransport(server), { cached: { head: BRANCH_HEAD, readme: oldReadme } });
  server.head = { name: "main", sha: NEXT_SHA };
  server.readmes[NEXT_SHA] = newReadme;
  currentSha = NEXT_SHA;
  server.requests.length = 0;

  const failed = await screen.pollText();
  expect(failed).toContain("Old body.");
  expect(failed).not.toContain("New body.");
  expect(failed).toContain("could not refresh the default branch");
  expect(failed).toContain("readme boom");
  expect(screen.store.getDefaultBranchHead("acme/busy")?.value?.sha).toBe(CODE_SHA);

  readmeFails = false;
  const retried = await screen.pollText();
  expect(retried).toContain("New body.");
  expect(retried).not.toContain("Old body.");
  expect(retried).not.toContain("could not refresh");
  expect(screen.store.getDefaultBranchHead("acme/busy")?.value?.sha).toBe(NEXT_SHA);
});

test("a failed scheduled check over the drawn README says the same line, and the next check clears it", async () => {
  const oldReadme = readmeOf("# Old README\n\nOld body.", "README.md", CODE_SHA);
  let checkFails = true;
  const server = {
    requests: [] as GhRequest[],
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: oldReadme } as Record<string, Readme | null>,
    onRequest: (request: GhRequest): GhResponse | undefined => {
      if (request.path !== COMMITS_PATH) return undefined;
      return checkFails
        ? jsonAnswer({ message: "check boom" }, 500)
        : jsonAnswer([{ sha: CODE_SHA }], 200, { etag: 'W/"head"' });
    },
  };
  const screen = await liveCode(branchTransport({ ...server, trees: { [CODE_SHA]: rawTree(["README.md"]) } }), { cached: { head: BRANCH_HEAD, readme: oldReadme } });
  server.requests.length = 0;

  const failed = await screen.pollText();
  expect(failed).toContain("Old body.");
  expect(failed).toContain("could not refresh the default branch");
  expect(failed).toContain("check boom");
  expect(server.requests.map((request) => request.path)).toEqual([COMMITS_PATH]);

  checkFails = false;
  server.requests.length = 0;
  const cleared = await screen.pollText();
  expect(cleared).toContain("Old body.");
  expect(cleared).not.toContain("could not refresh");
  expect(server.requests.map((request) => request.path)).toEqual([COMMITS_PATH]);
});

test("a failed head read retries on the next check even when the head has not moved", async () => {
  const oldReadme = readmeOf("# Old README\n\nOld body.", "README.md", CODE_SHA);
  let headFails = true;
  const server = {
    requests: [] as GhRequest[],
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: oldReadme } as Record<string, Readme | null>,
    onRequest: (request: GhRequest): GhResponse | undefined => {
      if (request.path === "graphql" && headFails) return jsonAnswer({ message: "head boom" }, 500);
      if (request.path === COMMITS_PATH) return jsonAnswer([{ sha: CODE_SHA }], 200, { etag: 'W/"head"' });
      return undefined;
    },
  };
  const screen = await liveCode(branchTransport({ ...server, trees: { [CODE_SHA]: rawTree(["README.md"]) } }), { cached: { head: BRANCH_HEAD, readme: oldReadme } });
  expect(screen.text()).toContain("could not refresh the default branch");
  headFails = false;
  server.requests.length = 0;

  const retried = await screen.pollText();
  expect(server.requests.map((request) => request.path)).toEqual([COMMITS_PATH, "graphql", "graphql"]);
  expect(retried).toContain("Old body.");
  expect(retried).not.toContain("could not refresh");
});

test("Code reads the commit's tree after its README at 40 columns, then from the cache", async () => {
  const requests: GhRequest[] = [];
  const cachedReadme = readmeOf("# README\n\nBody.");
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    trees: { [CODE_SHA]: rawTree(["README.md", "src/", "src/app.ts"]) },
  });
  const screen = await openCode(transport, { columns: 40, rows: 24 });
  await screen.tick();

  const treePaths = (): string[] => requests.filter((request) => request.path.includes("/git/trees/")).map((request) => request.path);
  expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
    "POST graphql",
    `GET repos/acme/busy/readme?ref=${CODE_SHA}`,
    `GET repos/acme/busy/git/trees/${CODE_SHA}?recursive=1`,
    "POST graphql",
  ]);
  expect(screen.store.getCommitTree("acme/busy", CODE_SHA)?.value.entries.map((entry) => entry.path)).toEqual(["README.md", "src", "src/app.ts"]);

  const second = await openCode(transport, { columns: 150, rows: 24, store: screen.store, clock: screen.clock });
  await second.tick();
  expect(treePaths()).toHaveLength(1);
});

test("Code reads the History pane after its tree, says a failure, and retries on R", async () => {
  const requests: GhRequest[] = [];
  let historyFails = true;
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: readmeOf("# README\n\nBody.") },
    trees: { [CODE_SHA]: rawTree(["README.md"]) },
    onRequest: (request) =>
      historyFails && request.path === "graphql" && (request.body ?? "").includes("query CommitHistory")
        ? jsonAnswer({ message: "history boom" }, 500)
        : undefined,
  });
  const screen = await openCode(transport, { columns: 150, rows: 30 });
  await screen.tick();
  expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
    "POST graphql",
    `GET repos/acme/busy/readme?ref=${CODE_SHA}`,
    `GET repos/acme/busy/git/trees/${CODE_SHA}?recursive=1`,
    "POST graphql",
  ]);
  expect(screen.text()).toContain("could not load the history:");
  expect(screen.text()).toContain("history boom");
  expect(screen.text()).toContain("Body.");

  historyFails = false;
  screen.app.press("R");
  await screen.tick();
  expect(screen.text()).toContain("A commit");
  expect(screen.text()).not.toContain("could not load the history:");
});

test("Code pages History on demand and retries a failed next page on R", async () => {
  const requests: GhRequest[] = [];
  let fail = true;
  const commits = Array.from({ length: 12 }, (_, i) => ({ oid: (i + 1).toString(16).padStart(40, "a"), headline: `Commit ${i + 1}` }));
  const base = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: readmeOf("# Cached README\n\nCached body.") },
    trees: { [CODE_SHA]: rawTree(["README.md"]) },
  });
  const transport: GhTransport = async (request) => {
    if (request.path === "graphql" && (request.body ?? "").includes("query CommitHistory")) {
      const vars = (JSON.parse(request.body ?? "{}") as { variables: { after: string | null } }).variables;
      if (vars.after === null) {
        requests.push(request);
        return historyPage(commits, "page-2");
      }
      if (fail) {
        requests.push(request);
        return jsonAnswer({ message: "page boom" }, 500);
      }
      requests.push(request);
      return historyPage([{ oid: "f".repeat(40), headline: "Commit 13" }]);
    }
    return base(request);
  };
  const screen = await openCode(transport, { columns: 120, rows: 24, cached: { head: BRANCH_HEAD } });
  await screen.tick();
  const historyRequests = (): number =>
    requests.filter((request) => request.path === "graphql" && (request.body ?? "").includes("query CommitHistory")).length;
  expect(historyRequests()).toBe(1);
  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("j");
  // A wheel report over the commits moves as the second `j` would, so it reads ahead as that does.
  wheelDown(screen, "Commit 2");
  await screen.tick();
  expect(historyRequests()).toBe(2);
  expect(screen.text()).toContain("could not load the history:");
  fail = false;
  screen.app.press("R");
  await screen.tick();
  expect(historyRequests()).toBe(3);
  screen.app.press("G");
  expect(screen.text()).toContain("Commit 13");
  expect(screen.text()).not.toContain("could not load the history:");
  expect(historyRequests()).toBe(3);
});

const historyRequestsOf = (requests: readonly GhRequest[]): number =>
  requests.filter((request) => request.path === "graphql" && (request.body ?? "").includes("query CommitHistory")).length;

test("Code reads History once a cached README and tree settle with the head unchanged, and not again on the next entry", async () => {
  const requests: GhRequest[] = [];
  const cachedReadme = readmeOf("# Cached README\n\nCached body.");
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    onRequest: (request) =>
      request.path === COMMITS_PATH ? jsonAnswer([{ sha: CODE_SHA }], 200, { etag: 'W/"head"' }) : undefined,
  });
  const screen = await liveCode(transport, {
    columns: 150,
    rows: 24,
    backedOffFor: 60_000,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: treeOf(["README.md"]) } },
  });
  expect(historyRequestsOf(requests)).toBe(0);

  const loaded = await screen.pollText();
  expect(historyRequestsOf(requests)).toBe(1);
  expect(loaded).toContain("A commit");

  screen.app.press("2");
  screen.app.press("1");
  await screen.tick();
  expect(historyRequestsOf(requests)).toBe(1);
  expect(screen.text()).toContain("A commit");
});

test("Code replaces an older head's cached History page with the current head's once", async () => {
  const requests: GhRequest[] = [];
  const cachedReadme = readmeOf("# Cached README\n\nCached body.");
  const oldSha = "9".repeat(40);
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    onRequest: (request) =>
      request.path === COMMITS_PATH ? jsonAnswer([{ sha: CODE_SHA }], 200, { etag: 'W/"head"' }) : undefined,
  });
  const screen = await liveCode(transport, {
    columns: 150,
    rows: 24,
    backedOffFor: 60_000,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: treeOf(["README.md"]) } },
    history: {
      sha: oldSha,
      nextCursor: null,
      commits: [
        {
          oid: oldSha,
          abbreviatedOid: oldSha.slice(0, 7),
          message: "Old head commit",
          headline: "Old head commit",
          author: "ada",
          committedDate: "2026-11-30T22:00:00.000Z",
          url: `https://github.com/acme/busy/commit/${oldSha}`,
          pullRequest: null,
        },
      ],
    },
  });
  expect(screen.text()).toContain("Old head commit");
  expect(historyRequestsOf(requests)).toBe(0);

  const loaded = await screen.pollText();
  expect(historyRequestsOf(requests)).toBe(1);
  expect(loaded).toContain("A commit");
  expect(loaded).not.toContain("Old head commit");
  expect(screen.store.getCommitHistory("acme/busy")?.value.sha).toBe(CODE_SHA);

  await screen.tick();
  expect(historyRequestsOf(requests)).toBe(1);
});

test("Code reads History once after a failed tree on a fresh store", async () => {
  const requests: GhRequest[] = [];
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: readmeOf("# README\n\nBody.") },
    onRequest: (request) => (request.path.includes("/git/trees/") ? jsonAnswer("tree boom", 500) : undefined),
  });
  const screen = await openCode(transport, { columns: 150, rows: 24 });
  await screen.tick();
  expect(historyRequestsOf(requests)).toBe(1);
  expect(screen.text()).toContain("A commit");
  expect(screen.text()).toContain("could not load the files:");
  const treeAt = requests.findIndex((request) => request.path.includes("/git/trees/"));
  const historyAt = requests.findIndex((request) => request.path === "graphql" && (request.body ?? "").includes("query CommitHistory"));
  expect(treeAt).toBeGreaterThanOrEqual(0);
  expect(historyAt).toBeGreaterThan(treeAt);

  await screen.tick();
  expect(historyRequestsOf(requests)).toBe(1);
});

test("Code reads History once after a failed tree on a warm store", async () => {
  const requests: GhRequest[] = [];
  const cachedReadme = readmeOf("# Cached README\n\nCached body.");
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    onRequest: (request) => (request.path.includes("/git/trees/") ? jsonAnswer("tree boom", 500) : undefined),
  });
  const screen = await openCode(transport, { columns: 150, rows: 24, cached: { head: BRANCH_HEAD, readme: cachedReadme } });
  await screen.tick();
  expect(historyRequestsOf(requests)).toBe(1);
  expect(screen.text()).toContain("A commit");
  expect(screen.text()).toContain("could not load the files:");
  const treeAt = requests.findIndex((request) => request.path.includes("/git/trees/"));
  const historyAt = requests.findIndex((request) => request.path === "graphql" && (request.body ?? "").includes("query CommitHistory"));
  expect(historyAt).toBeGreaterThan(treeAt);
});

test("Code waits out a tree rate limit before reading History once on a fresh store", async () => {
  const requests: GhRequest[] = [];
  let trees = 0;
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: readmeOf("# README\n\nBody.") },
    trees: { [CODE_SHA]: rawTree(["README.md"]) },
    onRequest: (request) => {
      if (request.path === COMMITS_PATH) return jsonAnswer([{ sha: CODE_SHA }], 200, { etag: 'W/"head"' });
      if (!request.path.includes("/git/trees/")) return undefined;
      trees += 1;
      return trees === 1 ? jsonAnswer({ message: "API rate limit exceeded" }, 429, { "retry-after": "60" }) : undefined;
    },
  });
  const screen = await liveCode(transport, { columns: 150, rows: 24 });
  expect(historyRequestsOf(requests)).toBe(0);

  const loaded = await screen.pollText();
  expect(historyRequestsOf(requests)).toBe(1);
  expect(loaded).toContain("A commit");
  expect(requests.filter((request) => request.path.includes("/git/trees/"))).toHaveLength(2);
  const treeAt = requests.map((request) => request.path.includes("/git/trees/")).lastIndexOf(true);
  const historyAt = requests.findIndex((request) => request.path === "graphql" && (request.body ?? "").includes("query CommitHistory"));
  expect(historyAt).toBeGreaterThan(treeAt);
  expect(screen.store.getCommitHistory("acme/busy")?.value.sha).toBe(CODE_SHA);
});

test("Code waits out a tree rate limit before reading History once on a warm store", async () => {
  const requests: GhRequest[] = [];
  let trees = 0;
  const cachedReadme = readmeOf("# Cached README\n\nCached body.");
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    trees: { [CODE_SHA]: rawTree(["README.md"]) },
    onRequest: (request) => {
      if (request.path === COMMITS_PATH) return jsonAnswer([{ sha: CODE_SHA }], 200, { etag: 'W/"head"' });
      if (!request.path.includes("/git/trees/")) return undefined;
      trees += 1;
      return trees === 1 ? jsonAnswer({ message: "API rate limit exceeded" }, 429, { "retry-after": "60" }) : undefined;
    },
  });
  const screen = await liveCode(transport, {
    columns: 150,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: cachedReadme },
  });
  expect(historyRequestsOf(requests)).toBe(0);

  const loaded = await screen.pollText();
  expect(historyRequestsOf(requests)).toBe(1);
  expect(loaded).toContain("A commit");
  expect(requests.filter((request) => request.path.includes("/git/trees/"))).toHaveLength(2);
  const treeAt = requests.map((request) => request.path.includes("/git/trees/")).lastIndexOf(true);
  const historyAt = requests.findIndex((request) => request.path === "graphql" && (request.body ?? "").includes("query CommitHistory"));
  expect(historyAt).toBeGreaterThan(treeAt);
});

test("R retries a failed first History page on a warm store", async () => {
  const requests: GhRequest[] = [];
  const cachedReadme = readmeOf("# Cached README\n\nCached body.");
  let fail = true;
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    trees: { [CODE_SHA]: rawTree(["README.md"]) },
    onRequest: (request) =>
      fail && request.path === "graphql" && (request.body ?? "").includes("query CommitHistory")
        ? jsonAnswer({ message: "history boom" }, 500)
        : undefined,
  });
  const screen = await openCode(transport, {
    columns: 150,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: treeOf(["README.md"]) } },
  });
  await screen.tick();
  expect(historyRequestsOf(requests)).toBe(1);
  expect(screen.text()).toContain("could not load the history:");
  expect(screen.text()).toContain("history boom");

  fail = false;
  screen.app.press("R");
  await screen.tick();
  expect(historyRequestsOf(requests)).toBe(2);
  expect(screen.text()).toContain("A commit");
  expect(screen.text()).not.toContain("could not load the history:");
});

test("leaving Code for PRs before History lands keeps its page when Code returns", async () => {
  const requests: GhRequest[] = [];
  const gate = deferred<GhResponse>();
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: readmeOf("# README\n\nBody.") },
    trees: { [CODE_SHA]: rawTree(["README.md"]) },
    onRequest: (request) =>
      request.path === "graphql" && (request.body ?? "").includes("query CommitHistory") ? gate.promise : undefined,
  });
  const screen = await openCode(transport, { columns: 150, rows: 24 });
  await screen.tick();
  expect(historyRequestsOf(requests)).toBe(1);

  screen.app.press("2");
  gate.resolve(historyAnswer(CODE_SHA));
  await screen.tick();
  screen.app.press("1");
  await screen.tick();
  expect(historyRequestsOf(requests)).toBe(1);
  expect(screen.text()).toContain("A commit");
});

test("Code requests its tree at 40 columns and reads it once from the cache", async () => {
  const requests: GhRequest[] = [];
  const cachedReadme = readmeOf("# README\n\nBody.");
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    trees: { [CODE_SHA]: rawTree(["README.md", "src/", "src/app.ts"]) },
  });
  const screen = await openCode(transport, { columns: 40, rows: 24, cached: { head: BRANCH_HEAD, readme: cachedReadme } });
  await screen.tick();
  const treePaths = (): string[] => requests.filter((request) => request.path.includes("/git/trees/")).map((request) => request.path);
  expect(treePaths()).toEqual([`repos/acme/busy/git/trees/${CODE_SHA}?recursive=1`]);
  expect(screen.store.getCommitTree("acme/busy", CODE_SHA)).not.toBeNull();
  expect(screen.text()).toContain("F Files");

  const second = await openCode(transport, { columns: 40, rows: 24, store: screen.store, clock: screen.clock });
  await second.tick();
  expect(treePaths()).toHaveLength(1);
});

test("the Files tree read waits for the README read to settle", async () => {
  const requests: GhRequest[] = [];
  const gate = deferred<GhResponse>();
  const cachedReadme = readmeOf("# README\n\nBody.");
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    trees: { [CODE_SHA]: rawTree(["README.md", "src/", "src/app.ts"]) },
    onRequest: (request) => (request.path.includes(`/readme?ref=${CODE_SHA}`) ? gate.promise : undefined),
  });
  const screen = await openCode(transport, { columns: 40, rows: 24 });
  const pending = (await screen.tick()).join("\n");
  const treePaths = (): string[] => requests.filter((request) => request.path.includes("/git/trees/")).map((request) => request.path);
  expect(pending).not.toContain("Body.");
  expect(treePaths()).toEqual([]);

  gate.resolve(readmeAnswer(cachedReadme));
  const landed = (await screen.tick()).join("\n");
  expect(landed).toContain("Body.");
  expect(treePaths()).toEqual([`repos/acme/busy/git/trees/${CODE_SHA}?recursive=1`]);
});

test("a failed tree read is tried again on the next head check and kept in the cache", async () => {
  const requests: GhRequest[] = [];
  let attempts = 0;
  const cachedReadme = readmeOf("# README\n\nBody.");
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    trees: { [CODE_SHA]: rawTree(["README.md", "src/", "src/app.ts"]) },
    onRequest: (request) => {
      if (request.path === COMMITS_PATH) return jsonAnswer([{ sha: CODE_SHA }], 200, { etag: 'W/"head"' });
      if (request.path.includes("/git/trees/")) {
        attempts += 1;
        if (attempts === 1) return jsonAnswer("tree boom", 500);
      }
      return undefined;
    },
  });
  const screen = await liveCode(transport, { columns: 150, rows: 24, cached: { head: BRANCH_HEAD, readme: cachedReadme } });
  const treePaths = (): string[] => requests.filter((request) => request.path.includes("/git/trees/")).map((request) => request.path);
  expect(treePaths()).toEqual([`repos/acme/busy/git/trees/${CODE_SHA}?recursive=1`]);
  expect(screen.store.getCommitTree("acme/busy", CODE_SHA)).toBeNull();
  expect(screen.text()).toContain("could not load the files:");
  expect(screen.text()).toContain("failed (500): tree boom");

  // No redraw asks again: only the next head check retries the failed tree.
  await screen.flush();
  expect(treePaths()).toHaveLength(1);
  await screen.poll();
  expect(treePaths()).toHaveLength(2);
  expect(screen.store.getCommitTree("acme/busy", CODE_SHA)).not.toBeNull();

  await screen.poll();
  expect(treePaths()).toHaveLength(2);
});

test("a rate-limited tree read backs off the poller and caches nothing", async () => {
  const requests: GhRequest[] = [];
  const cachedReadme = readmeOf("# README\n\nBody.");
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    trees: { [CODE_SHA]: rawTree(["README.md", "src/", "src/app.ts"]) },
    onRequest: (request) =>
      request.path.includes("/git/trees/")
        ? jsonAnswer({ message: "API rate limit exceeded" }, 429, { "retry-after": "60" })
        : undefined,
  });
  const screen = await liveCode(transport, { columns: 150, rows: 24, cached: { head: BRANCH_HEAD, readme: cachedReadme } });

  expect(requests.filter((request) => request.path.includes("/git/trees/"))).toHaveLength(1);
  expect(screen.poller.status().backedOffUntil).toEqual(new Date(screen.clock() + 60_000));
  expect(screen.store.getCommitTree("acme/busy", CODE_SHA)).toBeNull();
});

test("Code's Files tree sends no read during a back-off and reads on the first check after it clears", async () => {
  const requests: GhRequest[] = [];
  const cachedReadme = readmeOf("# README\n\nBody.");
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    trees: { [CODE_SHA]: rawTree(["README.md", "app.ts"]) },
    onRequest: (request) =>
      request.path === COMMITS_PATH ? jsonAnswer([{ sha: CODE_SHA }], 200, { etag: 'W/"head"' }) : undefined,
  });
  const screen = await liveCode(transport, {
    columns: 150,
    rows: 24,
    backedOffFor: 60_000,
    cached: { head: BRANCH_HEAD, readme: cachedReadme },
  });
  const treePaths = (): string[] => requests.filter((request) => request.path.includes("/git/trees/")).map((request) => request.path);
  expect(treePaths()).toEqual([]);
  expect(screen.text()).toContain("loading…");
  screen.text();
  expect(treePaths()).toEqual([]);

  await screen.pollText();
  expect(treePaths()).toEqual([`repos/acme/busy/git/trees/${CODE_SHA}?recursive=1`]);
  expect(screen.store.getCommitTree("acme/busy", CODE_SHA)).not.toBeNull();
  expect(screen.text()).toContain("app.ts");
});

test("Code's Files tree sends no read during a back-off at 40 columns and reads once cleared", async () => {
  const requests: GhRequest[] = [];
  const cachedReadme = readmeOf("# README\n\nBody.");
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    trees: { [CODE_SHA]: rawTree(["README.md", "app.ts"]) },
    onRequest: (request) =>
      request.path === COMMITS_PATH ? jsonAnswer([{ sha: CODE_SHA }], 200, { etag: 'W/"head"' }) : undefined,
  });
  const screen = await liveCode(transport, {
    columns: 40,
    rows: 24,
    backedOffFor: 60_000,
    cached: { head: BRANCH_HEAD, readme: cachedReadme },
  });
  const treePaths = (): string[] => requests.filter((request) => request.path.includes("/git/trees/")).map((request) => request.path);
  expect(treePaths()).toEqual([]);

  await screen.pollText();
  expect(treePaths()).toEqual([`repos/acme/busy/git/trees/${CODE_SHA}?recursive=1`]);
  expect(screen.text()).toContain("app.ts");
});

test("a failed tree keeps its failure and sends no read on a head check during a back-off", async () => {
  const requests: GhRequest[] = [];
  let attempts = 0;
  let gate: ReturnType<typeof deferred<GhResponse>> | null = null;
  const cachedReadme = readmeOf("# README\n\nBody.");
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    trees: { [CODE_SHA]: rawTree(["README.md", "app.ts"]) },
    onRequest: (request) => {
      if (request.path === COMMITS_PATH) {
        return gate === null ? jsonAnswer([{ sha: CODE_SHA }], 200, { etag: 'W/"head"' }) : gate.promise;
      }
      if (request.path.includes("/git/trees/")) {
        attempts += 1;
        if (attempts === 1) return jsonAnswer("tree boom", 500);
      }
      return undefined;
    },
  });
  const screen = await liveCode(transport, { columns: 150, rows: 24, cached: { head: BRANCH_HEAD, readme: cachedReadme } });
  const treePaths = (): string[] => requests.filter((request) => request.path.includes("/git/trees/")).map((request) => request.path);
  expect(treePaths()).toHaveLength(1);
  expect(screen.text()).toContain("could not load the files:");
  expect(screen.text()).toContain("tree boom");

  gate = deferred<GhResponse>();
  await screen.poll();
  screen.poller.backOff(new RateLimited(new Date(screen.clock() + 60_000), "GitHub rate limit: wait"));
  gate.resolve(jsonAnswer([{ sha: CODE_SHA }], 200, { etag: 'W/"head"' }));
  gate = null;
  await screen.flush();
  expect(screen.poller.status().backedOffUntil).toEqual(new Date(screen.clock() + 60_000));
  expect(treePaths()).toHaveLength(1);
  const kept = screen.text();
  expect(kept).toContain("could not load the files:");
  expect(kept).toContain("tree boom");
  expect(kept).not.toContain("loading…");

  const after = await screen.pollText();
  expect(treePaths()).toHaveLength(2);
  expect(screen.store.getCommitTree("acme/busy", CODE_SHA)).not.toBeNull();
  expect(after).toContain("app.ts");
  expect(after).not.toContain("could not load the files:");
});

test("a tree read that lands after untracking draws nothing and caches nothing", async () => {
  const requests: GhRequest[] = [];
  const held = deferred<GhResponse>();
  const cachedReadme = readmeOf("# README\n\nBody.");
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    trees: { [CODE_SHA]: rawTree(["README.md", "app.ts"]) },
    onRequest: (request) => {
      if (request.path === COMMITS_PATH) return jsonAnswer([{ sha: CODE_SHA }], 200, { etag: 'W/"head"' });
      return request.path.includes("/git/trees/") ? held.promise : undefined;
    },
  });
  const screen = await liveCode(transport, { columns: 150, rows: 24, cached: { head: BRANCH_HEAD, readme: cachedReadme } });
  expect(requests.filter((request) => request.path.includes("/git/trees/"))).toHaveLength(1);
  expect(screen.text()).toContain("loading…");

  screen.store.untrack("acme/busy");
  held.resolve(jsonAnswer(rawTree(["README.md", "app.ts"])));
  const after = (await screen.flush()).join("\n");
  expect(after).not.toContain("app.ts");
  expect(after).toContain("not tracked");
  expect(screen.store.getCommitTree("acme/busy", CODE_SHA)).toBeNull();
});

test("Code's Files pane shows the tree failure at 40 columns", async () => {
  const requests: GhRequest[] = [];
  const cachedReadme = readmeOf("# README\n\nBody.");
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    onRequest: (request) => (request.path.includes("/git/trees/") ? jsonAnswer("tree boom", 500) : undefined),
  });
  const screen = await openCode(transport, { columns: 40, rows: 24, cached: { head: BRANCH_HEAD, readme: cachedReadme } });
  await screen.tick();
  expect(requests.filter((request) => request.path.includes("/git/trees/"))).toHaveLength(1);
  const text = screen.text();
  expect(text).toContain("could not load");
  expect(text).toContain("files:");
  expect(text).toContain("tree boom");
});

test("a moved head keeps the old tree until the new head's tree lands", async () => {
  const oldReadme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
  const newReadme = readmeOf("# New\n\nNew body.", "README.md", NEXT_SHA);
  let currentSha = CODE_SHA;
  let held: ReturnType<typeof deferred<GhResponse>> | null = null;
  const server = {
    requests: [] as GhRequest[],
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: oldReadme } as Record<string, Readme | null>,
    onRequest: (request: GhRequest): GhResponse | Promise<GhResponse> | undefined => {
      if (request.path === COMMITS_PATH) return jsonAnswer([{ sha: currentSha }], 200, { etag: 'W/"head"' });
      if (held !== null && request.path.includes(`/git/trees/${NEXT_SHA}`)) return held.promise;
      return undefined;
    },
  };
  const screen = await liveCode(branchTransport(server), {
    columns: 150,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: oldReadme, trees: { [CODE_SHA]: treeOf(["old.ts"]) } },
  });
  expect(screen.text()).toContain("old.ts");

  server.head = { name: "main", sha: NEXT_SHA };
  server.readmes[NEXT_SHA] = newReadme;
  currentSha = NEXT_SHA;
  held = deferred<GhResponse>();
  const pending = await screen.pollText();
  expect(server.requests.some((request) => request.path.includes(`/git/trees/${NEXT_SHA}`))).toBe(true);
  expect(pending).toContain("New body.");
  expect(pending).toContain("old.ts");
  expect(pending).not.toContain("new.ts");
  expect(pending).not.toContain("could not load the files:");

  held.resolve(jsonAnswer(rawTree(["new.ts"])));
  held = null;
  const after = (await screen.flush()).join("\n");
  expect(after).toContain("new.ts");
  expect(after).not.toContain("old.ts");
  expect(screen.store.getCommitTree("acme/busy", NEXT_SHA)).not.toBeNull();
});

test("a new Code tree keeps opened folders open and its cursor on its path at the same height", async () => {
  const current = { sha: CODE_SHA };
  const server = headServer(current);
  const aFiles = Array.from({ length: 20 }, (_, i) => `a/${String(i + 1).padStart(2, "0")}.ts`);
  const old = ["a/", ...aFiles, "b/", "b/one.ts", "z.ts"];
  const readme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
  const screen = await liveCode(branchTransport(server), {
    columns: 150,
    rows: 12,
    cached: { head: BRANCH_HEAD, readme, trees: { [CODE_SHA]: treeOf(old) } },
  });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("space");
  for (let i = 0; i < 15; i += 1) screen.app.press("j");
  const cursorY = (): number => screen.screen().findIndex((_, y) => screen.app.cell(2, y).bg === LIGHT.focusBg);
  const beforeY = cursorY();
  expect(screen.text()).toContain("15.ts");
  expect(screen.text()).toContain("14 more lines");
  expect(screen.text()).not.toContain("one.ts");

  // Narrowing to 100 columns keeps the tree drawn; the new tree lands with the old state kept.
  screen.app.resize(100, 12);
  expect(screen.text()).toContain("F Files");
  const next = ["a/", "a/00.ts", ...aFiles, "b/", "b/one.ts", "c/", "c/new.ts", "z.ts"];
  const narrowed = await advanceHead(screen, server, current, next);
  expect(narrowed).toContain("F Files");
  screen.app.resize(150, 12);
  screen.app.press("g");
  screen.app.press("f");
  const after = screen.text();
  expect(after).toContain("15.ts");
  expect(after).toContain("15 more lines");
  expect(screen.screen()[cursorY()]).toContain("15.ts");
  expect(cursorY()).toBe(beforeY);
  screen.app.press("G");
  const bottom = screen.text();
  expect(bottom).toContain("z.ts");
  expect(bottom).not.toContain("one.ts");
  expect(bottom).toContain("c/");
  expect(bottom).not.toContain("new.ts");
});

test("a new Code tree whose opened merged row splits keeps what was open under it visible", async () => {
  const current = { sha: CODE_SHA };
  const server = headServer(current);
  const readme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
  const screen = await liveCode(branchTransport(server), {
    columns: 150,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme, trees: { [CODE_SHA]: treeOf(["a/b/", "a/b/x.ts", "a/b/y.ts", "z.ts"]) } },
  });
  screen.app.press("g");
  screen.app.press("f");
  expect(screen.text()).toContain("a/b/");
  expect(screen.text()).not.toContain("x.ts");
  screen.app.press("space");
  expect(screen.text()).toContain("x.ts");

  const after = await advanceHead(screen, server, current, ["a/", "a/b/", "a/b/x.ts", "a/b/y.ts", "a/c/", "a/c/new.ts", "z.ts"]);
  expect(after).toContain("a/");
  expect(after).toContain("b/");
  expect(after).toContain("x.ts");
  expect(after).toContain("y.ts");
  expect(after).toContain("c/");
  expect(after).not.toContain("new.ts");
  const y = screen.screen().findIndex((_, index) => screen.app.cell(2, index).bg === LIGHT.focusBg);
  expect(screen.screen()[y]).toContain("b/");
});

test("a new Code tree keeps a folder the owner closed closed, with an open folder inside it kept open", async () => {
  const current = { sha: CODE_SHA };
  const server = headServer(current);
  const readme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
  const screen = await liveCode(branchTransport(server), {
    columns: 150,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme, trees: { [CODE_SHA]: treeOf(["a/b/c.txt", "a/x.txt"]) } },
  });
  screen.app.press("g");
  screen.app.press("f");
  for (const key of ["l", "j", "l", "k", "h"]) screen.app.press(key);
  const before = screen.text();
  expect(before).toContain("a/");
  expect(before).not.toContain("b/");
  expect(before).not.toContain("c.txt");
  expect(before).not.toContain("x.txt");

  const after = await advanceHead(screen, server, current, ["a/b/c.txt", "a/b/d.txt", "a/x.txt"]);
  expect(after).toContain("a/");
  expect(after).not.toContain("b/");
  expect(after).not.toContain("c.txt");
  expect(after).not.toContain("d.txt");
  expect(after).not.toContain("x.txt");

  // Opening the outer folder shows its inner folder still open, with the new tree's files under it.
  screen.app.press("space");
  const opened = screen.text();
  expect(opened).toContain("b/");
  expect(opened).toContain("c.txt");
  expect(opened).toContain("d.txt");
  expect(opened).toContain("x.txt");
});

test("a new Code tree keeps split and merged rows' folds, and starts new folders folded", async () => {
  const openTree = async (paths: readonly string[]) => {
    const current = { sha: CODE_SHA };
    const server = headServer(current);
    const readme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
    const screen = await liveCode(branchTransport(server), {
      columns: 150,
      rows: 24,
      cached: { head: BRANCH_HEAD, readme, trees: { [CODE_SHA]: treeOf(paths) } },
    });
    screen.app.press("g");
    screen.app.press("f");
    return { screen, server, current };
  };
  const merged = ["a/b/x.ts", "a/b/y.ts"] as const;
  const split = ["a/b/x.ts", "a/b/y.ts", "a/sibling.ts"] as const;

  // An open merged row splits in two open rows.
  {
    const { screen, server, current } = await openTree(merged);
    screen.app.press("space");
    expect(screen.text()).toContain("x.ts");
    const after = await advanceHead(screen, server, current, split);
    expect(after).toContain("a/");
    expect(after).toContain("b/");
    expect(after).toContain("x.ts");
    expect(after).toContain("y.ts");
    expect(after).toContain("sibling.ts");
  }

  // A closed merged row splits in two closed rows: opening the outer one leaves the inner folded.
  {
    const { screen, server, current } = await openTree(merged);
    expect(screen.text()).not.toContain("x.ts");
    const after = await advanceHead(screen, server, current, split);
    expect(after).toContain("a/");
    expect(after).not.toContain("b/");
    expect(after).not.toContain("x.ts");
    expect(after).not.toContain("sibling.ts");
    screen.app.press("space");
    const opened = screen.text();
    expect(opened).toContain("b/");
    expect(opened).toContain("sibling.ts");
    expect(opened).not.toContain("x.ts");
    expect(opened).not.toContain("y.ts");
  }

  const twoRows = ["a/x.ts", "a/b/y.ts"] as const;
  const oneRow = ["a/b/y.ts", "a/b/z.ts"] as const;

  // Two open rows merge into one open row.
  {
    const { screen, server, current } = await openTree(twoRows);
    screen.app.press("space");
    screen.app.press("j");
    screen.app.press("space");
    expect(screen.text()).toContain("y.ts");
    const after = await advanceHead(screen, server, current, oneRow);
    expect(after).toContain("a/b/");
    expect(after).toContain("y.ts");
    expect(after).toContain("z.ts");
  }

  // Two closed rows merge into one closed row.
  {
    const { screen, server, current } = await openTree(twoRows);
    const after = await advanceHead(screen, server, current, oneRow);
    expect(after).toContain("a/b/");
    expect(after).not.toContain("y.ts");
    expect(after).not.toContain("z.ts");
    screen.app.press("space");
    expect(screen.text()).toContain("y.ts");
    expect(screen.text()).toContain("z.ts");
  }

  // An open outer folder and a closed inner one merge into one folded row.
  {
    const { screen, server, current } = await openTree(twoRows);
    screen.app.press("space");
    screen.app.press("j");
    expect(screen.text()).toContain("b/");
    expect(screen.text()).not.toContain("y.ts");
    const after = await advanceHead(screen, server, current, oneRow);
    expect(after).toContain("a/b/");
    expect(after).not.toContain("y.ts");
    expect(after).not.toContain("z.ts");
  }

  // A closed outer folder with an open inner one merge into one folded row too.
  {
    const { screen, server, current } = await openTree(twoRows);
    screen.app.press("space");
    screen.app.press("j");
    screen.app.press("space");
    expect(screen.text()).toContain("y.ts");
    screen.app.press("k");
    screen.app.press("space");
    expect(screen.text()).not.toContain("y.ts");
    const after = await advanceHead(screen, server, current, oneRow);
    expect(after).toContain("a/b/");
    expect(after).not.toContain("y.ts");
    expect(after).not.toContain("z.ts");
  }

  // A new top-level folder and one under an open folder both start folded.
  {
    const { screen, server, current } = await openTree(["a/x.ts"]);
    screen.app.press("space");
    expect(screen.text()).toContain("x.ts");
    const after = await advanceHead(screen, server, current, ["a/x.ts", "a/b/y.ts", "n/f.ts"]);
    expect(after).toContain("a/");
    expect(after).toContain("x.ts");
    expect(after).toContain("b/");
    expect(after).toContain("n/");
    expect(after).not.toContain("y.ts");
    expect(after).not.toContain("f.ts");
  }
});

test("a new Code tree moves the cursor to the nearest folder that still holds a gone file", async () => {
  const current = { sha: CODE_SHA };
  const server = headServer(current);
  const readme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
  const screen = await liveCode(branchTransport(server), {
    columns: 150,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme, trees: { [CODE_SHA]: treeOf(["a/", "a/gone.ts", "a/stays.ts"]) } },
  });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("space");
  screen.app.press("j");
  expect(screen.screen().find((line) => line.includes("gone.ts"))).toBeDefined();

  const after = await advanceHead(screen, server, current, ["a/", "a/stays.ts"]);
  expect(after).not.toContain("gone.ts");
  const y = screen.screen().findIndex((_, index) => screen.app.cell(2, index).bg === LIGHT.focusBg);
  expect(screen.screen()[y]).toContain("a/");
});

test("a tree of 50,000 entries is built once and a redraw builds no new tree", async () => {
  const clock = fakeClock();
  const real = openStore(":memory:", clock);
  let reads = 0;
  const entries: TreeEntry[] = Array.from({ length: 50_000 }, (_, i) => {
    const path = `f${String(i).padStart(5, "0")}.ts`;
    return {
      get path() {
        reads += 1;
        return path;
      },
      kind: "file",
      sha: null,
      size: null,
    };
  });
  const tree: CommitTree = { entries, truncated: false };
  const store: Store = {
    ...real,
    getCommitTree: (repo, sha) =>
      repo === "acme/busy" && sha === CODE_SHA ? { value: tree, fetchedAt: new Date(clock()) } : real.getCommitTree(repo, sha),
  };
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const screen = await openCode(NO_COMMITS, {
    columns: 150,
    rows: 24,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme },
  });
  expect(screen.text()).toContain("f00000.ts");
  expect(reads).toBe(50_000);

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.text();
  expect(reads).toBe(50_000);
  expect(screen.text()).toContain("f00000.ts");

  screen.app.press("space");
  screen.app.press("enter");
  screen.text();
  expect(reads).toBe(50_000);
});

const fileTree = (files: readonly TreeEntry[]): CommitTree => ({
  entries: [...files],
  truncated: false,
});

const blobRequests = (requests: readonly GhRequest[]): string[] =>
  requests.map((request) => request.path).filter((path) => path.includes("/git/blobs/"));

test("enter and l on a file open it from the cache in the right pane, with line numbers", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  store.putBlobContents("acme/busy", "app-sha", {
    kind: "text",
    text: "first line\n\ttab 漢字 \u0001end\n",
  });
  store.putBlobContents("acme/busy", "readme-sha", { kind: "text", text: "# Cached README\n\nCached body.\n" });
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree = fileTree([
    { path: "app.ts", kind: "file", sha: "app-sha", size: 24 },
    { path: "README.md", kind: "file", sha: "readme-sha", size: 30 },
  ]);
  const requests: GhRequest[] = [];
  const transport = branchTransport({ requests, readmes: { [CODE_SHA]: cachedReadme } });
  const screen = await openCode(transport, {
    columns: 120,
    rows: 24,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  expect(screen.text()).toContain("app.ts");
  screen.app.press("enter");
  const opened = screen.text();
  expect(opened).toContain("┏ app.ts ━");
  expect(opened).toMatch(/1\s+first line/);
  expect(opened).toContain(`${NF.tab}   tab 漢字 ␁end`);
  expect(blobRequests(requests)).toEqual([]);

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("k");
  screen.app.press("l");
  expect(screen.text()).toContain("┏ README.md ━");
  expect(screen.text()).toContain("Cached body.");
});

test("an open Markdown file renders as the README does, with no line numbers", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const markdown = "# Guide\n\nSome **bold** and a [link](https://example.com/x).\n\n![Alt](https://example.com/i.png)\n";
  store.putBlobContents("acme/busy", "guide-sha", { kind: "text", text: markdown });
  const cachedReadme = readmeOf("# Cached README", "README.md");
  const tree = fileTree([
    { path: "guide.md", kind: "file", sha: "guide-sha", size: markdown.length },
    { path: "README.md", kind: "file", sha: "readme-sha", size: 16 },
  ]);
  const screen = await openCode(branchTransport({ requests: [], readmes: { [CODE_SHA]: cachedReadme } }), {
    columns: 100,
    rows: 24,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");

  const text = screen.text();
  expect(text).toContain("┏ guide.md ━");
  expect(text).toContain("Guide");
  expect(text).toContain("Some bold and a link.");
  expect(text).toContain("Alt");
  expect(text).not.toContain("# Guide");
  expect(text).not.toContain("**bold**");
  expect(text).not.toContain("](https");

  const rows = screen.screen();
  const top = rows.findIndex((line) => line.includes("┏ guide.md"));
  expect(rows[top + 1]).toContain("Guide");
  expect(rows[top + 1]).not.toMatch(/┃\s+1\s+Guide/);
  const y = rows.findIndex((line) => line.includes("bold"));
  expect(screen.app.cell(rows[y]!.indexOf("link"), y).link).toBe("https://example.com/x");

  screen.app.press("o");
  expect(screen.opened).toEqual(["https://github.com/acme/busy/blob/" + CODE_SHA + "/guide.md"]);
  expect(screen.text()).toContain("Some bold and a link.");
});

test("a Markdown file ends in .md or .markdown in any case, and other files stay plain text", async () => {
  const open = async (path: string, body: string): Promise<Screen> => {
    const clock = fakeClock();
    const store = openStore(":memory:", clock);
    store.track("acme/busy");
    store.putBlobContents("acme/busy", "file-sha", { kind: "text", text: body });
    const cachedReadme = readmeOf("# Cached README", "README.md");
    const tree = fileTree([{ path, kind: "file", sha: "file-sha", size: body.length }]);
    const screen = await openCode(branchTransport({ requests: [], readmes: { [CODE_SHA]: cachedReadme } }), {
      columns: 100,
      rows: 20,
      store,
      clock,
      cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
    });
    screen.app.press("g");
    screen.app.press("f");
    screen.app.press("enter");
    return screen;
  };

  for (const path of ["UPPER.MD", "Notes.MarkDown"]) {
    const screen = await open(path, "# Rendered heading\n\nRendered body.\n");
    expect(screen.text()).toContain(`┏ ${path} ━`);
    expect(screen.text()).toContain("Rendered heading");
    expect(screen.text()).toContain("Rendered body.");
    expect(screen.text()).not.toContain("# Rendered heading");
  }

  const plain = await open("notes.mdx", "# Source heading\n\nSource body.\n");
  expect(plain.text()).toContain("┏ notes.mdx ━");
  expect(plain.text()).toContain("# Source heading");
  expect(plain.screen().join("\n")).toMatch(/1\s+# Source heading/);
});

test("an open Markdown file scrolls with the README's keys, marks its border, and wraps and steps its code", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const longCode = "x".repeat(100) + "TAILMARK";
  const paragraphs = Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n");
  const markdown = `# Title\n\n\`\`\`ts\nconst line = "${longCode}";\n\`\`\`\n\n${paragraphs}\n`;
  store.putBlobContents("acme/busy", "guide-sha", { kind: "text", text: markdown });
  const cachedReadme = readmeOf("# Cached README", "README.md");
  const tree = fileTree([
    { path: "README.md", kind: "file", sha: "readme-sha", size: 16 },
    { path: "guide.md", kind: "file", sha: "guide-sha", size: markdown.length },
  ]);
  const screen = await openCode(branchTransport({ requests: [], readmes: { [CODE_SHA]: cachedReadme } }), {
    columns: 100,
    rows: 18,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  const topBorder = () => screen.screen().find((line) => line.includes("┏ guide.md")) ?? "";
  const bottomBorder = () => screen.screen().find((line) => line.includes("┗")) ?? "";
  expect(screen.text()).toContain("const line =");
  expect(topBorder()).not.toContain("↑");
  expect(bottomBorder()).toMatch(/↓ \d+ more lines?/);

  screen.app.press("j");
  expect(topBorder()).toMatch(/↑ 1 more line/);
  screen.app.press("d");
  expect(Number(/↑ (\d+)/.exec(topBorder())?.[1] ?? 0)).toBeGreaterThan(1);
  screen.app.press("G");
  expect(bottomBorder()).not.toContain("↓");
  expect(screen.text()).toContain("Paragraph 80.");
  screen.app.press("g");
  screen.app.press("g");
  expect(topBorder()).not.toContain("↑");
  expect(screen.text()).toContain("const line =");

  screen.app.press("w");
  expect(screen.store.setting("tui.overview.wrap")).toBe("off");
  expect(screen.text()).not.toContain("TAILMARK");
  for (let i = 0; i < 30; i += 1) screen.app.press("right");
  expect(screen.text()).toContain("TAILMARK");
  for (let i = 0; i < 30; i += 1) screen.app.press("left");
  expect(screen.text()).not.toContain("TAILMARK");
  screen.app.press("w");
  expect(screen.store.setting("tui.overview.wrap")).toBe("on");
  expect(screen.text()).toContain("TAILMARK");
});

test("a Markdown symlink, binary, too-large or failed file keeps its one line, and an empty one says empty file", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  store.putBlobContents("acme/busy", "empty-sha", { kind: "text", text: "" });
  store.putBlobContents("acme/busy", "link-sha", { kind: "text", text: "real.md" });
  const cachedReadme = readmeOf("# Cached README", "README.md");
  const tree = fileTree([
    { path: "README.md", kind: "file", sha: "readme-sha", size: 16 },
    { path: "a-empty.md", kind: "file", sha: "empty-sha", size: 0 },
    { path: "b-link.md", kind: "symlink", sha: "link-sha", size: 7 },
    { path: "c-bin.md", kind: "file", sha: "bin-sha", size: null },
    { path: "d-big.md", kind: "file", sha: "big-sha", size: 1_500_000 },
    { path: "e-fail.md", kind: "file", sha: "fail-sha", size: 10 },
  ]);
  const bytes = Buffer.alloc(64, 65);
  bytes[0] = 0;
  const requests: GhRequest[] = [];
  const transport = branchTransport({
    requests,
    readmes: { [CODE_SHA]: cachedReadme },
    onRequest: (request) => {
      if (request.path === "repos/acme/busy/git/blobs/bin-sha") {
        return jsonAnswer({ size: bytes.length, content: bytes.toString("base64"), encoding: "base64" });
      }
      if (request.path === "repos/acme/busy/git/blobs/fail-sha") return jsonAnswer("blob boom", 500);
      return undefined;
    },
  });
  const screen = await openCode(transport, {
    columns: 160,
    rows: 24,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  const openRow = (index: number): void => {
    screen.app.press("g");
    screen.app.press("f");
    screen.app.press("g");
    screen.app.press("g");
    for (let i = 0; i < index; i += 1) screen.app.press("j");
    screen.app.press("enter");
  };
  const onlyLine = (title: string): string[] => {
    const lines = screen.screen();
    const top = lines.findIndex((line) => line.includes(`┏ ${title}`));
    const x = lines[top]!.indexOf("┏");
    const rows: string[] = [];
    for (let y = top + 1; y < lines.length; y += 1) {
      const row = lines[y]!;
      if (row[x] === "┗") break;
      rows.push(row.slice(x + 1, -1).trim());
    }
    return rows.filter((text) => text !== "");
  };
  openRow(1);
  expect(onlyLine("a-empty.md")).toEqual(["empty file"]);
  openRow(2);
  expect(onlyLine("b-link.md")).toEqual(["symlink to real.md"]);
  openRow(3);
  await screen.tick();
  expect(onlyLine("c-bin.md")).toEqual(["binary file · 64 B"]);
  openRow(4);
  expect(onlyLine("d-big.md")).toEqual(["file too large to show · 1.5 MB · o opens it on GitHub"]);
  openRow(5);
  await screen.tick();
  expect(onlyLine("e-fail.md")).toEqual(["could not load the file: GET repos/acme/busy/git/blobs/fail-sha failed (500): blob boom"]);
  expect(blobRequests(requests)).toEqual([
    "repos/acme/busy/git/blobs/bin-sha",
    "repos/acme/busy/git/blobs/fail-sha",
  ]);
});

test("a Markdown file's links and images render as the README's, its layout is its own, and gr returns to the README", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const head = "# Shared title\n\nSome **bold** and a [link](https://example.com/x).\n\n![Alt text](https://example.com/image.png)\n\n";
  const readmeText = head + Array.from({ length: 60 }, (_, i) => `README paragraph ${i + 1}.`).join("\n\n") + "\n";
  const guideText = head + Array.from({ length: 60 }, (_, i) => `Guide paragraph ${i + 1}.`).join("\n\n") + "\n";
  store.putBlobContents("acme/busy", "guide-sha", { kind: "text", text: guideText });
  store.putBlobContents("acme/busy", "readme-sha", { kind: "text", text: readmeText });
  const cachedReadme = readmeOf(readmeText, "README.md");
  const tree = fileTree([
    { path: "README.md", kind: "file", sha: "readme-sha", size: readmeText.length },
    { path: "guide.md", kind: "file", sha: "guide-sha", size: guideText.length },
  ]);
  const screen = await openCode(branchTransport({ requests: [], readmes: { [CODE_SHA]: cachedReadme } }), {
    columns: 120,
    rows: 20,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  const pane = (title: string): { x: number; top: number; rows: string[] } => {
    const lines = screen.screen();
    const top = lines.findIndex((line) => line.includes(`┏ ${title}`));
    const x = lines[top]!.indexOf("┏");
    const rows: string[] = [];
    for (let y = top + 1; y < lines.length && lines[y]![x] !== "┗"; y += 1) rows.push(lines[y]!.slice(x + 1, -1));
    return { x, top, rows };
  };
  const linkOf = (title: string): string | null => {
    const lines = screen.screen();
    const { x, top } = pane(title);
    for (let y = top + 1; y < lines.length && lines[y]![x] !== "┗"; y += 1) {
      const column = lines[y]!.indexOf("link");
      if (column >= 0) return screen.app.cell(column, y).link ?? null;
    }
    return null;
  };
  const readmeTop = pane("README.md");
  expect(readmeTop.rows.join("\n")).toContain("Shared title");
  expect(readmeTop.rows.join("\n")).toContain("Alt text");
  expect(linkOf("README.md")).toBe("https://example.com/x");

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  expect(pane("README.md").rows).toEqual(readmeTop.rows);
  expect(linkOf("README.md")).toBe("https://example.com/x");

  screen.app.press("g");
  screen.app.press("r");
  for (let i = 0; i < 3; i += 1) screen.app.press("j");
  const readmeScrolled = pane("README.md").rows;
  expect(screen.screen().find((line) => line.includes("┏ README.md"))).toMatch(/↑ 3 more lines/);
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  const guide = pane("guide.md");
  expect(guide.rows.join("\n")).toContain("Shared title");
  expect(guide.rows.join("\n")).toContain("Some bold and a link.");
  expect(guide.rows.join("\n")).toContain("Alt text");
  expect(guide.rows.join("\n")).not.toContain("**bold**");
  expect(linkOf("guide.md")).toBe("https://example.com/x");
  screen.app.press("G");
  screen.app.press("g");
  screen.app.press("r");
  expect(pane("README.md").rows).toEqual(readmeScrolled);
  expect(screen.screen().find((line) => line.includes("┏ README.md"))).toMatch(/↑ 3 more lines/);
});

test("a new head keeps an open Markdown file's scroll, clamped to the new content", async () => {
  const current = { sha: CODE_SHA };
  const oldReadme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
  const bodyOf = (name: string, count: number): string =>
    Array.from({ length: count }, (_, i) => `## ${name} ${String(i + 1).padStart(3, "0")}`).join("\n") + "\n";
  const oldBody = bodyOf("old", 60);
  const newBody = bodyOf("new", 60);
  const shortBody = bodyOf("short", 1);
  const entry = (sha: string, body: string) =>
    fileTree([{ path: "guide.md", kind: "file" as const, sha, size: body.length }]);
  const server = headServer(current);
  const screen = await liveCode(branchTransport(server), {
    columns: 120,
    rows: 20,
    cached: { head: BRANCH_HEAD, readme: oldReadme, trees: { [CODE_SHA]: entry("old-sha", oldBody) } },
  });
  screen.store.putBlobContents("acme/busy", "old-sha", { kind: "text", text: oldBody });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  for (let i = 0; i < 4; i += 1) screen.app.press("j");
  const topBorder = (): string => screen.screen().find((line) => line.includes("guide.md") && line.includes("┏")) ?? "";
  expect(topBorder()).toMatch(/↑ 4 more lines/);
  expect(screen.text()).toContain("old 0");
  const advance = async (sha: string, blobSha: string, body: string, readme: Readme): Promise<void> => {
    screen.store.putBlobContents("acme/busy", blobSha, { kind: "text", text: body });
    screen.store.putReadme("acme/busy", sha, readme);
    screen.store.putCommitTree("acme/busy", sha, entry(blobSha, body));
    server.head = { name: "main", sha };
    current.sha = sha;
    await screen.pollText();
    await screen.flush();
  };
  await advance(NEXT_SHA, "new-sha", newBody, readmeOf("# New\n\nNew body.", "README.md", NEXT_SHA));
  expect(topBorder()).toMatch(/↑ 4 more lines/);
  expect(screen.text()).toContain("new 0");
  expect(screen.text()).not.toContain("old 0");
  const THIRD_SHA = "c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3";
  await advance(THIRD_SHA, "short-sha", shortBody, readmeOf("# Third\n\nThird body.", "README.md", THIRD_SHA));
  expect(topBorder()).not.toContain("↑");
  expect(screen.text()).toContain("short 001");
  expect(screen.text()).not.toContain("new 0");
  expect(blobRequests(server.requests)).toEqual([]);
});

test("resizing an open Markdown file behaves as the README does", async () => {
  const body = Array.from({ length: 50 }, (_, i) => `Paragraph ${i + 1} ${"word ".repeat(30)}`).join("\n\n") + "\n";
  const build = async (openGuide: boolean) => {
    const clock = fakeClock();
    const store = openStore(":memory:", clock);
    store.track("acme/busy");
    store.putBlobContents("acme/busy", "guide-sha", { kind: "text", text: body });
    const cachedReadme = readmeOf(body, "README.md");
    const tree = fileTree([
      { path: "README.md", kind: "file", sha: "readme-sha", size: body.length },
      { path: "guide.md", kind: "file", sha: "guide-sha", size: body.length },
    ]);
    const screen = await openCode(branchTransport({ requests: [], readmes: { [CODE_SHA]: cachedReadme } }), {
      columns: 100,
      rows: 18,
      store,
      clock,
      cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
    });
    if (openGuide) {
      screen.app.press("g");
      screen.app.press("f");
      screen.app.press("j");
      screen.app.press("enter");
    }
    for (let i = 0; i < 5; i += 1) screen.app.press("j");
    return screen;
  };
  const viewOf = (screen: Awaited<ReturnType<typeof build>>, title: string): { rows: string[]; marks: string[] } => {
    const lines = screen.screen();
    const top = lines.findIndex((line) => line.includes(`┏ ${title}`));
    const x = lines[top]!.indexOf("┏");
    const rows: string[] = [];
    for (let y = top + 1; y < lines.length && lines[y]![x] !== "┗"; y += 1) rows.push(lines[y]!.slice(x + 1, -1));
    const marks = lines
      .filter((line) => line.includes("┏") || line.includes("┗"))
      .map((line) => /[↑↓][^↑↓]*$/.exec(line)?.[0] ?? "");
    return { rows, marks };
  };
  const readme = await build(false);
  const guide = await build(true);
  for (const [columns, rows] of [[160, 18], [80, 24], [100, 18]] as const) {
    readme.app.resize(columns, rows);
    guide.app.resize(columns, rows);
    expect(viewOf(guide, "guide.md")).toEqual(viewOf(readme, "README.md"));
  }
});

test("a 1 MB Markdown file opens and scrolls", async () => {
  const head = "# Big Markdown\n\n";
  const block = "## Section\n\nSome **bold** text and a [link](https://example.com/x).\n\n";
  let body = head + block.repeat(Math.floor((1_000_000 - head.length) / block.length));
  body += "\n".repeat(1_000_000 - body.length);
  expect(body.length).toBe(1_000_000);

  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  store.putBlobContents("acme/busy", "big-sha", { kind: "text", text: body });
  const cachedReadme = readmeOf("# Cached README\n", "README.md");
  const tree = fileTree([{ path: "big.md", kind: "file", sha: "big-sha", size: body.length }]);
  const screen = await openCode(branchTransport({ requests: [], readmes: { [CODE_SHA]: cachedReadme } }), {
    columns: 120,
    rows: 24,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  const topBorder = (): string => screen.screen().find((line) => line.includes("┏ big.md")) ?? "";
  const bottomBorder = (): string => screen.screen().find((line) => line.includes("┗")) ?? "";
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  expect(screen.text()).toContain("Big Markdown");
  expect(screen.text()).toContain("Section");
  expect(screen.text()).not.toContain("## Section");
  expect(topBorder()).not.toContain("↑");
  screen.app.press("d");
  expect(topBorder()).toMatch(/↑ \d+ more lines/);
  screen.app.press("G");
  expect(bottomBorder()).not.toContain("↓");
  screen.app.press("g");
  screen.app.press("g");
  expect(topBorder()).not.toContain("↑");
  expect(screen.text()).toContain("Big Markdown");
});

test("an open file logs the text it shows, with the cut line capped", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  store.putSetting("tui.overview.wrap", "off");
  const long = "a".repeat(5000) + "TAIL";
  store.putBlobContents("acme/busy", "app-sha", { kind: "text", text: `short line\n${long}\n` });
  store.putBlobContents("acme/busy", "readme-sha", { kind: "text", text: "# Cached README\n" });
  const cachedReadme = readmeOf("# Cached README", "README.md");
  const tree = fileTree([
    { path: "app.ts", kind: "file", sha: "app-sha", size: long.length },
    { path: "README.md", kind: "file", sha: "readme-sha", size: 16 },
  ]);
  const requests: GhRequest[] = [];
  const transport = branchTransport({ requests, readmes: { [CODE_SHA]: cachedReadme } });
  const screen = await openCode(transport, {
    columns: 80,
    rows: 24,
    debug: true,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");

  const pane = paneOf(await debugComment(screen, "check the file's logged rows"), "code");
  const rows = pane["rows"] as string[];
  expect(rows[0]).toBe("short line");
  expect(rows[1]).toMatch(/^a+$/);
  expect(rows[1]!.length).toBeLessThan(long.length);
  expect(rows.join("\n")).not.toContain("TAIL");
  const cut = pane["cut"] as Record<string, string>;
  expect(cut["1"]).toStartWith("a".repeat(10));
  expect(cut["1"]!.length).toBeLessThanOrEqual(1000);
  expect(cut["1"]).not.toContain("TAIL");
});

test("an open file records its path and commit in the Debug stack, and no text below the rows on screen", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const body = `${Array.from({ length: 60 }, (_, i) => `row ${String(i + 1).padStart(3, "0")}`).join("\n")}\n`;
  store.putBlobContents("acme/busy", "app-sha", { kind: "text", text: body });
  const cachedReadme = readmeOf("# Cached README", "README.md");
  const tree = fileTree([
    { path: "app.ts", kind: "file", sha: "app-sha", size: body.length },
    { path: "README.md", kind: "file", sha: "readme-sha", size: 16 },
  ]);
  const screen = await openCode(branchTransport({ requests: [], readmes: { [CODE_SHA]: cachedReadme } }), {
    columns: 80,
    rows: 24,
    debug: true,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");

  const comment = await debugComment(screen, "the open file's rows are logged");
  expect(comment["stack"]).toEqual([{ s: "home" }, { s: "repo", r: "acme/busy", path: "app.ts", commit: CODE_SHA }]);
  expect(screen.written.at(-1)!.text).not.toContain("row 060");
});

test("an open file scrolls with the README's keys, clamped at both ends, and marks its border", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const body = `${Array.from({ length: 60 }, (_, i) => `row ${String(i + 1).padStart(3, "0")}`).join("\n")}\n`;
  store.putBlobContents("acme/busy", "app-sha", { kind: "text", text: body });
  const cachedReadme = readmeOf("# Cached README", "README.md");
  const tree = fileTree([
    { path: "app.ts", kind: "file", sha: "app-sha", size: body.length },
    { path: "README.md", kind: "file", sha: "readme-sha", size: 16 },
  ]);
  const requests: GhRequest[] = [];
  const transport = branchTransport({ requests, readmes: { [CODE_SHA]: cachedReadme } });
  const screen = await openCode(transport, {
    columns: 100,
    rows: 18,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");

  const topBorder = (): string => screen.screen().find((line) => line.includes("app.ts") && line.includes("┏")) ?? "";
  const bottomBorder = (): string => screen.screen().find((line) => line.includes("┗")) ?? "";
  const above = (): number => Number(/↑ (\d+)/.exec(topBorder())?.[1] ?? 0);
  const below = (): number => Number(/↓ (\d+)/.exec(bottomBorder())?.[1] ?? 0);

  expect(screen.text()).toContain("row 001");
  expect(screen.text()).not.toContain("row 060");
  expect(topBorder()).not.toContain("↑");
  const bottom = below();
  expect(bottom).toBeGreaterThan(0);

  screen.app.press("j");
  expect(above()).toBe(1);
  expect(below()).toBe(bottom - 1);
  expect(screen.text()).toContain("row 002");
  expect(screen.text()).not.toContain("row 001");

  screen.app.press("k");
  expect(above()).toBe(0);
  screen.app.press("k");
  expect(above()).toBe(0);
  expect(screen.text()).toContain("row 001");

  screen.app.press("d");
  expect(above()).toBeGreaterThan(1);
  screen.app.press("u");
  expect(above()).toBe(0);
  screen.app.press("down");
  expect(above()).toBe(1);
  screen.app.press("up");
  expect(above()).toBe(0);

  screen.app.press("G");
  expect(topBorder()).toContain("↑");
  expect(bottomBorder()).not.toContain("↓");
  expect(screen.text()).toContain("row 060");
  const atBottom = screen.text();
  screen.app.press("j");
  expect(screen.text()).toBe(atBottom);
  screen.app.press("k");
  expect(above()).toBe(bottom - 1);

  screen.app.press("g");
  screen.app.press("g");
  expect(above()).toBe(0);
  expect(screen.text()).toContain("row 001");
  screen.app.press("up");
  expect(above()).toBe(0);
});

test("opening another file starts at its top after the README has scrolled", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const bodyOf = (name: string): string => `${Array.from({ length: 40 }, (_, i) => `${name} ${String(i + 1).padStart(3, "0")}`).join("\n")}\n`;
  const appBody = bodyOf("app");
  const otherBody = bodyOf("other");
  store.putBlobContents("acme/busy", "app-sha", { kind: "text", text: appBody });
  store.putBlobContents("acme/busy", "other-sha", { kind: "text", text: otherBody });
  const paragraphs = Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n");
  const cachedReadme = readmeOf(paragraphs, "README.md");
  const tree = fileTree([
    { path: "app.ts", kind: "file", sha: "app-sha", size: appBody.length },
    { path: "other.ts", kind: "file", sha: "other-sha", size: otherBody.length },
    { path: "README.md", kind: "file", sha: "readme-sha", size: paragraphs.length },
  ]);
  const requests: GhRequest[] = [];
  const transport = branchTransport({ requests, readmes: { [CODE_SHA]: cachedReadme } });
  const screen = await openCode(transport, {
    columns: 100,
    rows: 18,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  const readmeBorder = (): string => screen.screen().find((line) => line.includes("README.md") && line.includes("┏")) ?? "";

  for (let i = 0; i < 3; i += 1) screen.app.press("j");
  expect(readmeBorder()).toMatch(/↑ 3 more lines/);

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  const appTop = (): string => screen.screen().find((line) => line.includes("app.ts") && line.includes("┏")) ?? "";
  expect(screen.text()).toContain("app 001");
  expect(appTop()).not.toContain("↑");
  screen.app.press("G");
  expect(screen.text()).toContain("app 040");

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  const otherTop = (): string => screen.screen().find((line) => line.includes("other.ts") && line.includes("┏")) ?? "";
  expect(screen.text()).toContain("other 001");
  expect(screen.text()).not.toContain("app 040");
  expect(otherTop()).not.toContain("↑");
});

test("gr and esc close an open file and show the README with its scroll kept", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const appBody = `${Array.from({ length: 40 }, (_, i) => `app ${String(i + 1).padStart(3, "0")}`).join("\n")}\n`;
  store.putBlobContents("acme/busy", "app-sha", { kind: "text", text: appBody });
  const paragraphs = Array.from({ length: 80 }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n");
  const cachedReadme = readmeOf(paragraphs, "README.md");
  const tree = fileTree([
    { path: "app.ts", kind: "file", sha: "app-sha", size: appBody.length },
    { path: "README.md", kind: "file", sha: "readme-sha", size: paragraphs.length },
  ]);
  const requests: GhRequest[] = [];
  const transport = branchTransport({ requests, readmes: { [CODE_SHA]: cachedReadme } });
  const screen = await openCode(transport, {
    columns: 100,
    rows: 18,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  const readmeBorder = (): string => screen.screen().find((line) => line.includes("README.md") && line.includes("┏")) ?? "";
  const focusFiles = (): void => {
    screen.app.press("g");
    screen.app.press("f");
  };
  const openApp = (): void => {
    focusFiles();
    screen.app.press("j");
    screen.app.press("enter");
  };
  const closeWith = (shortcut: readonly string[]): void => {
    for (const key of shortcut) screen.app.press(key);
    expect(screen.text()).toMatch(/┏ README\.md ━/);
    expect(readmeBorder()).toMatch(/↑ 3 more lines/);
  };

  for (let i = 0; i < 3; i += 1) screen.app.press("j");
  expect(readmeBorder()).toMatch(/↑ 3 more lines/);

  openApp();
  expect(screen.text()).toContain("app 001");
  screen.app.press("G");
  closeWith(["escape"]);

  openApp();
  closeWith(["g", "r"]);

  openApp();
  focusFiles();
  closeWith(["escape"]);

  openApp();
  focusFiles();
  closeWith(["g", "r"]);
});

test("go, gd and 1 focus the README without closing the file, and enter or l on it in Files focuses it", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  store.putBlobContents("acme/busy", "app-sha", { kind: "text", text: "app line\n" });
  const cachedReadme = readmeOf("# Cached README\n\nBody.", "README.md");
  const tree = fileTree([
    { path: "app.ts", kind: "file", sha: "app-sha", size: 9 },
    { path: "README.md", kind: "file", sha: "readme-sha", size: 20 },
  ]);
  const requests: GhRequest[] = [];
  const transport = branchTransport({ requests, readmes: { [CODE_SHA]: cachedReadme } });
  const screen = await openCode(transport, {
    columns: 120,
    rows: 24,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  const focusFiles = (): void => {
    screen.app.press("g");
    screen.app.press("f");
  };
  const focusFile = (): void => {
    for (const key of ["g", "o"]) screen.app.press(key);
    expect(screen.text()).toMatch(/┏ app\.ts/);
  };

  focusFiles();
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).toMatch(/┏ app\.ts ━/);
  expect(screen.text()).toContain("app line");

  focusFiles();
  expect(screen.text()).toMatch(/┌ app\.ts ─/);
  focusFile();
  focusFiles();
  for (const key of ["g", "d"]) screen.app.press(key);
  expect(screen.text()).toMatch(/┏ app\.ts ━/);

  focusFiles();
  screen.app.press("1");
  expect(screen.text()).toMatch(/┏ app\.ts ━/);
  expect(screen.text()).toContain("app line");

  focusFiles();
  screen.app.press("enter");
  expect(screen.text()).toMatch(/┏ app\.ts ━/);
  focusFiles();
  expect(screen.text()).toMatch(/┌ app\.ts ─/);
  screen.app.press("l");
  expect(screen.text()).toMatch(/┏ app\.ts ━/);
});

test("esc with no file open leaves Code, and q and h still leave it with a file open", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  store.putBlobContents("acme/busy", "app-sha", { kind: "text", text: "app line\n" });
  const cachedReadme = readmeOf("# Cached README\n\nBody.", "README.md");
  const tree = fileTree([
    { path: "app.ts", kind: "file", sha: "app-sha", size: 9 },
    { path: "README.md", kind: "file", sha: "readme-sha", size: 20 },
  ]);
  const transport = branchTransport({ requests: [], readmes: { [CODE_SHA]: cachedReadme } });
  const open = async (): Promise<Screen> =>
    openCode(transport, {
      columns: 120,
      rows: 24,
      store,
      clock,
      cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
    });

  const readme = await open();
  readme.app.press("escape");
  expect(trail(readme)).not.toContain("acme/busy");

  for (const key of ["q", "h"] as const) {
    const screen = await open();
    screen.app.press("g");
    screen.app.press("f");
    screen.app.press("j");
    screen.app.press("enter");
    expect(screen.text()).toContain("app line");
    screen.app.press(key);
    expect(trail(screen)).not.toContain("acme/busy");
  }
});

test("o and y on an open file use its GitHub page at the shown commit from either pane", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const path = "src/my file#1?.ts";
  store.putBlobContents("acme/busy", "weird-sha", { kind: "text", text: "weird line\n" });
  const cachedReadme = readmeOf("# Cached README", "README.md");
  const tree = fileTree([{ path, kind: "file", sha: "weird-sha", size: 11 }]);
  const requests: GhRequest[] = [];
  const transport = branchTransport({ requests, readmes: { [CODE_SHA]: cachedReadme } });
  const screen = await openCode(transport, {
    columns: 120,
    rows: 24,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  const expected = `https://github.com/acme/busy/blob/${CODE_SHA}/src/my%20file%231%3F.ts`;

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("l");
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).toContain("weird line");
  expect(screen.text()).toMatch(/┏ src\/my file#1\?\.ts ━/);

  screen.app.press("o");
  expect(screen.opened).toEqual([expected]);

  screen.app.press("g");
  screen.app.press("f");
  expect(screen.text()).toMatch(/┌ src\/my file#1\?\.ts ─/);
  screen.app.press("y");
  expect(screen.app.copied()).toEqual([expected]);
});

test("o and y on an open submodule use its tree page, and a too-large file still opens", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const cachedReadme = readmeOf("# Cached README", "README.md");
  const tree = fileTree([
    { path: "big.bin", kind: "file", sha: "big-sha", size: 2_500_000 },
    { path: "sub", kind: "submodule", sha: "sub-sha", size: null },
  ]);
  const requests: GhRequest[] = [];
  const transport = branchTransport({ requests, readmes: { [CODE_SHA]: cachedReadme } });
  const screen = await openCode(transport, {
    columns: 120,
    rows: 24,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  expect(screen.text()).toContain("file too large to show · 2.5 MB");
  screen.app.press("o");
  expect(screen.opened).toEqual([`https://github.com/acme/busy/blob/${CODE_SHA}/big.bin`]);

  screen.app.press("escape");
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).toContain("submodule · no contents here");
  const treeUrl = `https://github.com/acme/busy/tree/${CODE_SHA}`;
  screen.app.press("o");
  expect(screen.opened).toEqual([`https://github.com/acme/busy/blob/${CODE_SHA}/big.bin`, treeUrl]);
  screen.app.press("y");
  expect(screen.app.copied()).toEqual([treeUrl]);
});

test("a moved head keeps an open file on the same blob with no read and no movement", async () => {
  const current = { sha: CODE_SHA };
  const oldReadme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
  const newReadme = readmeOf("# New\n\nNew body.", "README.md", NEXT_SHA);
  const body = `${Array.from({ length: 80 }, (_, i) => `row ${String(i + 1).padStart(3, "0")}`).join("\n")}\n`;
  const entry = { path: "app.ts", kind: "file" as const, sha: "app-sha", size: body.length };
  const server = headServer(current);
  const screen = await liveCode(branchTransport(server), {
    columns: 120,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: oldReadme, trees: { [CODE_SHA]: fileTree([entry]) } },
  });
  screen.store.putBlobContents("acme/busy", "app-sha", { kind: "text", text: body });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  screen.app.press("j");
  screen.app.press("j");
  const before = screen.text();
  expect(before).toContain("row 003");

  screen.store.putReadme("acme/busy", NEXT_SHA, newReadme);
  screen.store.putCommitTree("acme/busy", NEXT_SHA, fileTree([entry]));
  server.head = { name: "main", sha: NEXT_SHA };
  current.sha = NEXT_SHA;
  const after = await screen.pollText();
  await screen.flush();
  expect(after).toContain("main @ b2c3d4e");
  const steady = (lines: string[]): string[] => lines.map((line) => line.replace(/[ab]1b2c3d|[ab]2c3d4e/g, "head"));
  expect(steady(after.split("\n").slice(1))).toEqual(steady(before.split("\n").slice(1)));
  expect(blobRequests(server.requests)).toEqual([]);
});

test("a moved head replaces a changed blob in the open file, keeping its scroll", async () => {
  const current = { sha: CODE_SHA };
  const oldReadme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
  const newReadme = readmeOf("# New\n\nNew body.", "README.md", NEXT_SHA);
  const bodyOf = (name: string): string => `${Array.from({ length: 80 }, (_, i) => `${name} ${String(i + 1).padStart(3, "0")}`).join("\n")}\n`;
  const oldBody = bodyOf("old");
  const newBody = bodyOf("new");
  const oldEntry = { path: "app.ts", kind: "file" as const, sha: "old-sha", size: oldBody.length };
  const newEntry = { path: "app.ts", kind: "file" as const, sha: "new-sha", size: newBody.length };
  const server = headServer(current);
  const screen = await liveCode(branchTransport(server), {
    columns: 120,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: oldReadme, trees: { [CODE_SHA]: fileTree([oldEntry]) } },
  });
  screen.store.putBlobContents("acme/busy", "old-sha", { kind: "text", text: oldBody });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  for (let i = 0; i < 4; i += 1) screen.app.press("j");
  const topBorder = (): string => screen.screen().find((line) => line.includes("app.ts") && line.includes("┏")) ?? "";
  expect(topBorder()).toMatch(/↑ 4 more lines/);
  expect(screen.text()).toContain("old 005");

  screen.store.putBlobContents("acme/busy", "new-sha", { kind: "text", text: newBody });
  screen.store.putReadme("acme/busy", NEXT_SHA, newReadme);
  screen.store.putCommitTree("acme/busy", NEXT_SHA, fileTree([newEntry]));
  server.head = { name: "main", sha: NEXT_SHA };
  current.sha = NEXT_SHA;
  const after = await screen.pollText();
  await screen.flush();
  expect(after).toContain("new 005");
  expect(after).not.toContain("old 005");
  expect(topBorder()).toMatch(/↑ 4 more lines/);
  expect(blobRequests(server.requests)).toEqual([]);
});

test("a moved head keeps an open file's old text until the changed blob arrives, then keeps its scroll", async () => {
  const current = { sha: CODE_SHA };
  const oldReadme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
  const newReadme = readmeOf("# New\n\nNew body.", "README.md", NEXT_SHA);
  const bodyOf = (name: string): string => `${Array.from({ length: 80 }, (_, i) => `${name} ${String(i + 1).padStart(3, "0")}`).join("\n")}\n`;
  const oldBody = bodyOf("old");
  const newBody = bodyOf("new");
  const oldEntry = { path: "app.ts", kind: "file" as const, sha: "old-sha", size: oldBody.length };
  const newEntry = { path: "app.ts", kind: "file" as const, sha: "new-sha", size: newBody.length };
  const gate = deferred<GhResponse>();
  const server = {
    requests: [] as GhRequest[],
    head: BRANCH_HEAD as DefaultBranchHead | null,
    onRequest: (request: GhRequest): GhResponse | Promise<GhResponse> | undefined => {
      if (request.path === COMMITS_PATH) return jsonAnswer([{ sha: current.sha }], 200, { etag: 'W/"head"' });
      if (request.path === "repos/acme/busy/git/blobs/new-sha") return gate.promise;
      return undefined;
    },
  };
  const screen = await liveCode(branchTransport(server), {
    columns: 120,
    rows: 24,
    debug: true,
    cached: { head: BRANCH_HEAD, readme: oldReadme, trees: { [CODE_SHA]: fileTree([oldEntry]) } },
  });
  screen.store.putBlobContents("acme/busy", "old-sha", { kind: "text", text: oldBody });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  for (let i = 0; i < 4; i += 1) screen.app.press("j");
  const topBorder = (): string => screen.screen().find((line) => line.includes("app.ts") && line.includes("┏")) ?? "";
  expect(screen.text()).toContain("old 005");
  expect(topBorder()).toMatch(/↑ 4 more lines/);

  screen.store.putReadme("acme/busy", NEXT_SHA, newReadme);
  screen.store.putCommitTree("acme/busy", NEXT_SHA, fileTree([newEntry]));
  server.head = { name: "main", sha: NEXT_SHA };
  current.sha = NEXT_SHA;
  const pending = await screen.pollText();
  await screen.flush();
  const oldUrl = `https://github.com/acme/busy/blob/${CODE_SHA}/app.ts`;
  const newUrl = `https://github.com/acme/busy/blob/${NEXT_SHA}/app.ts`;
  expect(blobRequests(server.requests)).toHaveLength(1);
  expect(pending).toContain("old 005");
  expect(pending).not.toContain("new 005");
  expect(pending).not.toContain("loading…");
  // The corner, links and Debug metadata still name the commit the drawn text came from.
  expect(pending).toContain("main @ a1b2c3d");
  expect(pending).not.toContain("main @ b2c3d4e");
  expect(topBorder()).toMatch(/↑ 4 more lines/);
  screen.app.press("o");
  screen.app.press("y");
  expect(screen.opened).toEqual([oldUrl]);
  expect(screen.app.copied()).toEqual([oldUrl]);
  const comment = await debugComment(screen, "old file text is still drawn");
  expect(comment["stack"]).toEqual([{ s: "home" }, { s: "repo", r: "acme/busy", path: "app.ts", commit: CODE_SHA }]);

  gate.resolve(blobAnswer(newBody));
  const after = (await screen.flush()).join("\n");
  expect(after).toContain("new 005");
  expect(after).not.toContain("old 005");
  expect(after).toContain("main @ b2c3d4e");
  expect(after).not.toContain("main @ a1b2c3d");
  expect(topBorder()).toMatch(/↑ 4 more lines/);
  screen.app.press("o");
  screen.app.press("y");
  expect(screen.opened).toEqual([oldUrl, newUrl]);
  expect(screen.app.copied()).toEqual([oldUrl, newUrl]);
  expect(blobRequests(server.requests)).toHaveLength(1);
});

test("a moved head's failed or rate-limited changed blob says so as an open file's read does", async () => {
  const run = async (answer: () => GhResponse) => {
    const current = { sha: CODE_SHA };
    const oldReadme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
    const newReadme = readmeOf("# New\n\nNew body.", "README.md", NEXT_SHA);
    const oldEntry = { path: "app.ts", kind: "file" as const, sha: "old-sha", size: 15 };
    const newEntry = { path: "app.ts", kind: "file" as const, sha: "new-sha", size: 15 };
    const server = {
      requests: [] as GhRequest[],
      head: BRANCH_HEAD as DefaultBranchHead | null,
      onRequest: (request: GhRequest): GhResponse | undefined => {
        if (request.path === COMMITS_PATH) return jsonAnswer([{ sha: current.sha }], 200, { etag: 'W/"head"' });
        if (request.path === "repos/acme/busy/git/blobs/new-sha") return answer();
        return undefined;
      },
    };
    const screen = await liveCode(branchTransport(server), {
      columns: 120,
      rows: 24,
      cached: { head: BRANCH_HEAD, readme: oldReadme, trees: { [CODE_SHA]: fileTree([oldEntry]) } },
    });
    screen.store.putBlobContents("acme/busy", "old-sha", { kind: "text", text: "old text line\n" });
    screen.app.press("g");
    screen.app.press("f");
    screen.app.press("enter");
    expect(screen.text()).toContain("old text line");

    screen.store.putReadme("acme/busy", NEXT_SHA, newReadme);
    screen.store.putCommitTree("acme/busy", NEXT_SHA, fileTree([newEntry]));
    server.head = { name: "main", sha: NEXT_SHA };
    current.sha = NEXT_SHA;
    await screen.pollText();
    const pending = (await screen.flush()).join("\n");
    return { screen, pending };
  };

  const failed = await run(() => jsonAnswer("blob boom", 500));
  expect(failed.pending).toContain("could not load the file:");
  expect(failed.pending).toContain("blob boom");
  expect(failed.pending).not.toContain("old text line");
  expect(failed.pending).toContain("main @ b2c3d4e");

  const limited = await run(() => jsonAnswer({ message: "API rate limit exceeded" }, 429, { "retry-after": "60" }));
  expect(limited.screen.poller.status().backedOffUntil).toEqual(new Date(limited.screen.clock() + 60_000));
  expect(limited.pending).toContain("loading…");
  expect(limited.pending).not.toContain("old text line");
  expect(limited.pending).toContain("main @ b2c3d4e");
});

test("a third head landing while a changed blob loads wins over the second", async () => {
  const THIRD_SHA = "c3d4e5f60718293a4b5c6d7e8f90123456789ab0";
  const current = { sha: CODE_SHA };
  const oldReadme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
  const oldEntry = { path: "app.ts", kind: "file" as const, sha: "old-sha", size: 15 };
  const secondEntry = { path: "app.ts", kind: "file" as const, sha: "second-sha", size: 18 };
  const thirdEntry = { path: "app.ts", kind: "file" as const, sha: "third-sha", size: 17 };
  const gateSecond = deferred<GhResponse>();
  const gateThird = deferred<GhResponse>();
  const server = {
    requests: [] as GhRequest[],
    head: BRANCH_HEAD as DefaultBranchHead | null,
    onRequest: (request: GhRequest): GhResponse | Promise<GhResponse> | undefined => {
      if (request.path === COMMITS_PATH) return jsonAnswer([{ sha: current.sha }], 200, { etag: 'W/"head"' });
      if (request.path === "repos/acme/busy/git/blobs/second-sha") return gateSecond.promise;
      if (request.path === "repos/acme/busy/git/blobs/third-sha") return gateThird.promise;
      return undefined;
    },
  };
  const screen = await liveCode(branchTransport(server), {
    columns: 120,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: oldReadme, trees: { [CODE_SHA]: fileTree([oldEntry]) } },
  });
  screen.store.putBlobContents("acme/busy", "old-sha", { kind: "text", text: "old text\n" });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  expect(screen.text()).toContain("old text");

  screen.store.putReadme("acme/busy", NEXT_SHA, readmeOf("# Next\n\nNew body.", "README.md", NEXT_SHA));
  screen.store.putCommitTree("acme/busy", NEXT_SHA, fileTree([secondEntry]));
  server.head = { name: "main", sha: NEXT_SHA };
  current.sha = NEXT_SHA;
  await screen.pollText();
  let shown = (await screen.flush()).join("\n");
  expect(shown).toContain("old text");
  expect(shown).toContain("main @ a1b2c3d");

  screen.store.putReadme("acme/busy", THIRD_SHA, readmeOf("# Third\n\nThird body.", "README.md", THIRD_SHA));
  screen.store.putCommitTree("acme/busy", THIRD_SHA, fileTree([thirdEntry]));
  server.head = { name: "main", sha: THIRD_SHA };
  current.sha = THIRD_SHA;
  await screen.pollText();
  shown = (await screen.flush()).join("\n");
  expect(shown).toContain("old text");
  expect(shown).toContain("main @ a1b2c3d");
  expect(blobRequests(server.requests)).toEqual([
    "repos/acme/busy/git/blobs/second-sha",
    "repos/acme/busy/git/blobs/third-sha",
  ]);

  gateSecond.resolve(blobAnswer("second text\n"));
  shown = (await screen.flush()).join("\n");
  expect(shown).toContain("old text");
  expect(shown).not.toContain("second text");
  expect(shown).toContain("main @ a1b2c3d");

  gateThird.resolve(blobAnswer("third text\n"));
  shown = (await screen.flush()).join("\n");
  expect(shown).toContain("third text");
  expect(shown).not.toContain("old text");
  expect(shown).not.toContain("second text");
  expect(shown).toContain("main @ c3d4e5f");
});

test("a moved head says an open file is not in this commit when its path is gone", async () => {
  const current = { sha: CODE_SHA };
  const oldReadme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
  const newReadme = readmeOf("# New\n\nNew body.", "README.md", NEXT_SHA);
  const oldEntry = { path: "app.ts", kind: "file" as const, sha: "app-sha", size: 10 };
  const newEntry = { path: "other.ts", kind: "file" as const, sha: "other-sha", size: 10 };
  const server = headServer(current);
  const screen = await liveCode(branchTransport(server), {
    columns: 120,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: oldReadme, trees: { [CODE_SHA]: fileTree([oldEntry]) } },
  });
  screen.store.putBlobContents("acme/busy", "app-sha", { kind: "text", text: "old text\n" });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  expect(screen.text()).toContain("old text");

  screen.store.putReadme("acme/busy", NEXT_SHA, newReadme);
  screen.store.putCommitTree("acme/busy", NEXT_SHA, fileTree([newEntry]));
  server.head = { name: "main", sha: NEXT_SHA };
  current.sha = NEXT_SHA;
  const after = await screen.pollText();
  await screen.flush();
  expect(after).toContain("not in this commit");
  expect(after).toContain("┏ app.ts");
  expect(after).toContain("main @ b2c3d4e");
  expect(after).not.toContain("old text");
  expect(blobRequests(server.requests)).toEqual([]);
});

test("a moved head's truncated tree says the open file is not in the part GitHub sent", async () => {
  const current = { sha: CODE_SHA };
  const oldReadme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
  const newReadme = readmeOf("# New\n\nNew body.", "README.md", NEXT_SHA);
  const oldEntry = { path: "app.ts", kind: "file" as const, sha: "app-sha", size: 10 };
  const server = headServer(current);
  const screen = await liveCode(branchTransport(server), {
    columns: 120,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: oldReadme, trees: { [CODE_SHA]: fileTree([oldEntry]) } },
  });
  screen.store.putBlobContents("acme/busy", "app-sha", { kind: "text", text: "old text\n" });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  expect(screen.text()).toContain("old text");

  screen.store.putReadme("acme/busy", NEXT_SHA, newReadme);
  screen.store.putCommitTree("acme/busy", NEXT_SHA, treeOf(["other.ts"], true));
  server.head = { name: "main", sha: NEXT_SHA };
  current.sha = NEXT_SHA;
  const after = await screen.pollText();
  await screen.flush();
  expect(after).toContain("not in the part of the tree GitHub sent");
  expect(after).not.toContain("not in this commit");
  expect(after).toContain("┏ app.ts");
  expect(after).toContain("main @ b2c3d4e");
  expect(after).not.toContain("old text");
  expect(blobRequests(server.requests)).toEqual([]);
});

test("untracking closes an open file and a late read draws nothing", async () => {
  const current = { sha: CODE_SHA };
  const cachedReadme = readmeOf("# Cached README", "README.md");
  const entry = { path: "app.ts", kind: "file" as const, sha: "slow-sha", size: 10 };
  const gate = deferred<GhResponse>();
  const requests: GhRequest[] = [];
  const server = {
    requests,
    head: BRANCH_HEAD as DefaultBranchHead | null,
    onRequest: (request: GhRequest): GhResponse | Promise<GhResponse> | undefined => {
      if (request.path === COMMITS_PATH) return jsonAnswer([{ sha: current.sha }], 200, { etag: 'W/"head"' });
      if (request.path === "repos/acme/busy/git/blobs/slow-sha") return gate.promise;
      return undefined;
    },
  };
  const screen = await liveCode(branchTransport(server), {
    columns: 120,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: fileTree([entry]) } },
  });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  await screen.flush();
  expect(blobRequests(requests)).toHaveLength(1);
  expect(screen.text()).toContain("loading…");

  expect(screen.store.untrack("acme/busy")).toBe(true);
  const after = screen.text();
  expect(after).toContain("not tracked");
  expect(after).not.toContain("loading…");

  gate.resolve(blobAnswer("late text"));
  const settled = (await screen.flush()).join("\n");
  expect(settled).toContain("not tracked");
  expect(settled).not.toContain("late text");
});

test("a repository with no commits closes an open file", async () => {
  const current: { sha: string | null } = { sha: CODE_SHA };
  const oldReadme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
  const entry = { path: "app.ts", kind: "file" as const, sha: "app-sha", size: 10 };
  const requests: GhRequest[] = [];
  const server = {
    requests,
    head: BRANCH_HEAD as DefaultBranchHead | null,
    onRequest: (request: GhRequest): GhResponse | undefined => {
      if (request.path === COMMITS_PATH) {
        return jsonAnswer(current.sha === null ? [] : [{ sha: current.sha }], 200, { etag: 'W/"head"' });
      }
      return undefined;
    },
  };
  const screen = await liveCode(branchTransport(server), {
    columns: 120,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: oldReadme, trees: { [CODE_SHA]: fileTree([entry]) } },
  });
  screen.store.putBlobContents("acme/busy", "app-sha", { kind: "text", text: "old text\n" });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  expect(screen.text()).toContain("old text");

  server.head = null;
  current.sha = null;
  const after = await screen.pollText();
  await screen.flush();
  expect(after).toContain("This repository has no commits.");
  expect(after).not.toContain("old text");
  expect(after).not.toContain("main @");
  expect(blobRequests(requests)).toEqual([]);
});

test("an open file wraps with blank gutters, shares the README's wrap setting, and steps sideways unwrapped", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const long = `${"A".repeat(120)}TAILMARK`;
  const body = `${long}\nSECOND\n`;
  store.putBlobContents("acme/busy", "app-sha", { kind: "text", text: body });
  const cachedReadme = readmeOf("# Cached README", "README.md");
  const tree = fileTree([
    { path: "app.ts", kind: "file", sha: "app-sha", size: body.length },
    { path: "README.md", kind: "file", sha: "readme-sha", size: 16 },
  ]);
  const requests: GhRequest[] = [];
  const transport = branchTransport({ requests, readmes: { [CODE_SHA]: cachedReadme } });
  const screen = await openCode(transport, {
    columns: 100,
    rows: 24,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  const paneRows = (): string[] => {
    const lines = screen.screen();
    const top = lines.findIndex((line) => line.includes("┏ app.ts"));
    const x = lines[top]!.indexOf("┏");
    const rows: string[] = [];
    for (let i = top + 1; i < lines.length; i++) {
      const row = lines[i]!;
      const edge = row[x];
      if (edge !== "┃" && edge !== "│") break;
      rows.push(row.slice(x));
    }
    return rows;
  };

  screen.app.press("w");
  expect(screen.store.setting("tui.overview.wrap")).toBe("off");
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).not.toContain("TAILMARK");
  const unwrapped = paneRows();
  expect(unwrapped[0]).toMatch(/^┃\s+1 A{5}/);
  expect(unwrapped[1]).toMatch(/^┃\s+2 SECOND/);

  screen.app.press("w");
  expect(screen.store.setting("tui.overview.wrap")).toBe("on");
  expect(paneRows().join("").replace(/[┃│\s]/g, "")).toContain("TAILMARK");
  const wrapped = paneRows();
  expect(wrapped[0]).toMatch(/^┃\s+1 A{5}/);
  expect(wrapped[1]).toContain("A");
  expect(wrapped[1]).not.toMatch(/\d/);
  expect(wrapped.find((row) => row.includes("SECOND"))).toMatch(/^┃\s+2 SECOND/);

  screen.app.press("w");
  expect(screen.store.setting("tui.overview.wrap")).toBe("off");
  for (let i = 0; i < 40; i += 1) screen.app.press("right");
  expect(screen.text()).toContain("TAILMARK");
  const scrolled = paneRows();
  expect(scrolled[0]).toMatch(/^┃\s+1\s/);
  expect(scrolled[1]).toMatch(/^┃\s+2\s/);
  expect(scrolled[0]!.indexOf("1")).toBe(unwrapped[0]!.indexOf("1"));
  expect(scrolled[1]!.indexOf("2")).toBe(unwrapped[1]!.indexOf("2"));

  for (let i = 0; i < 40; i += 1) screen.app.press("left");
  expect(screen.text()).not.toContain("TAILMARK");
  const back = paneRows();
  expect(back[0]).toMatch(/^┃\s+1 A{5}/);
  expect(back[1]).toMatch(/^┃\s+2 SECOND/);
});

/** Asks for a TypeScript block and settles once the highlighter and its grammar have landed. */
const highlighted = async (): Promise<void> => {
  if (highlightChunk("app.ts", "", null) !== null) return;
  await new Promise<void>((resolve) => {
    if (!whenHighlighted(resolve)) resolve();
  });
};

const KEYWORD = "#cf222e";
const STRING = "#0a3069";
const COMMENT = "#6e7781";
const PLAIN = "default";

/** A Repository view with a cached `app.ts` holding `text`, opened in the Code tab. */
const openApp = async (
  text: string,
  options: { name?: string; rows?: number; columns?: number; wrap?: boolean } = {},
): Promise<Screen> => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  store.putSetting("tui.overview.wrap", options.wrap === false ? "off" : "on");
  store.putBlobContents("acme/busy", "app-sha", { kind: "text", text });
  const name = options.name ?? "app.ts";
  const cachedReadme = readmeOf("# Cached README", "README.md");
  const tree = fileTree([
    { path: name, kind: "file", sha: "app-sha", size: text.length },
    { path: "README.md", kind: "file", sha: "readme-sha", size: 16 },
  ]);
  const screen = await openCode(branchTransport({ requests: [], readmes: { [CODE_SHA]: cachedReadme } }), {
    columns: options.columns ?? 120,
    rows: options.rows ?? 24,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  screen.text();
  return screen;
};

const fgOf = (screen: Screen, text: string): string | number | undefined => {
  const lines = screen.app.screen();
  for (let y = 0; y < lines.length; y += 1) {
    const x = lines[y]!.indexOf(text);
    if (x >= 0) return screen.app.cell(x, y).fg;
  }
  return undefined;
};

test("an open file draws a keyword in the Diff's colour", async () => {
  await highlighted();
  const screen = await openApp("const count = 1;\n", { wrap: false });
  expect(fgOf(screen, "const count")).toBe(KEYWORD);
});

test("an open file wraps a long line with its tokens on the row each character is on", async () => {
  await highlighted();
  const line = `const label = "${"word ".repeat(30).trim()}";`;
  const screen = await openApp(`${line}\n`, { columns: 100 });
  const lines = screen.app.screen();
  const y = lines.findIndex((row) => row.includes("const label"));
  expect(y).toBeGreaterThan(0);
  expect(screen.app.cell(lines[y]!.indexOf("const label"), y).fg).toBe(KEYWORD);
  const x = lines[y + 1]!.indexOf("word");
  expect(x).toBeGreaterThan(0);
  expect(screen.app.cell(x, y + 1).fg).toBe(STRING);
});

test("an open file of an unknown language stays plain", async () => {
  await highlighted();
  const screen = await openApp("const count = 1;\n", { name: "app.zzz", wrap: false });
  expect(fgOf(screen, "const count")).toBe(PLAIN);
});

/** A script in a process of its own, as `mock.module` leaves an entry in the registry for the whole
 * process: it asks a language that will not load how the open file draws and how often it asks. */
const UNLOADABLE_LANGUAGE = `
import { mock } from "bun:test";
const highlight = await import("./src/highlight.ts");
let asked = 0;
mock.module("./src/highlight.ts", () => ({
  ...highlight,
  highlightChunk: () => null,
  whenHighlighted: () => { asked += 1; return false; },
}));
const { createTestApp } = await import("tui");
const { openStore } = await import("./src/store/index.ts");
const { fakeClock } = await import("./src/fake-clock.ts");
const { createCodeFile } = await import("./src/tui/code-file.ts");
const clock = fakeClock();
const store = openStore(":memory:", clock);
store.track("o/r");
const body = "const count = 1;\\n";
store.putBlobContents("o/r", "app-sha", { kind: "text", text: body }, clock());
const sink = { line() {}, row() {}, title() {}, kind() {} };
let file;
let redraw = null;
const app = createTestApp({
  columns: 80,
  rows: 20,
  view(frame) {
    redraw = () => frame.redraw();
    file?.draw(frame, { x: 0, y: 0, columns: 80, rows: 20 }, sink);
  },
});
file = createCodeFile({
  store,
  repo: "o/r",
  clock,
  redraw: () => redraw?.(),
  poller: { status: () => ({ backedOffUntil: null, lastError: null, polling: false }), backOff() {}, wake() {} },
  githubTransport: async () => ({ exitCode: 0, stdout: "{}", stderr: "" }),
});
file.open({ path: "a.ts", kind: "file", sha: "app-sha", size: body.length }, "a.ts", "c1");
redraw();
await app.settle();
const rows = app.screen();
const y = rows.findIndex((row) => row.includes("const count"));
const fg = y < 0 ? null : app.cell(rows[y].indexOf("const count"), y).fg;
const askedAtFirstDraw = asked;
for (let i = 0; i < 3; i += 1) {
  redraw();
  await app.settle();
}
console.log(JSON.stringify({ fg, askedAtFirstDraw, asked }));
store.close();
`;

test("an open file whose language will not load stays plain and asks for no more frames", () => {
  const run = Bun.spawnSync({
    cmd: [process.execPath, "-e", UNLOADABLE_LANGUAGE],
    cwd: `${import.meta.dir}/../..`,
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(run.stderr.toString()).toBe("");
  expect(JSON.parse(run.stdout.toString())).toEqual({ fg: PLAIN, askedAtFirstDraw: 1, asked: 1 });
});

test("an open file carries a block comment's grammar state from above the screen", async () => {
  await highlighted();
  const body = ["const start = 1;", "/*", ...Array.from({ length: 30 }, (_, i) => `comment ${i + 1}`), "*/", ""].join("\n");
  const screen = await openApp(body, { rows: 16, wrap: false });
  screen.app.press("G");
  screen.text();
  expect(fgOf(screen, "comment 30")).toBe(COMMENT);
});

test("an open file cut sideways keeps a keyword's colour on the row it is on", async () => {
  await highlighted();
  const line = `const alpha = 1; ${"x".repeat(80)} const beta = 2;`;
  const screen = await openApp(`${line}\n`, { columns: 80, wrap: false });
  for (let i = 0; i < 24; i += 1) screen.app.press("right");
  screen.text();
  expect(fgOf(screen, "const beta")).toBe(KEYWORD);
});

test("a long open file shows its end plain, colours it as reading arrives, keeps keys, and stops asking when done", async () => {
  await highlighted();
  const body = `${Array.from({ length: 3000 }, (_, i) => `const line${i} = "${"word ".repeat(20).trim()}";`).join("\n")}\n`;
  const before = codeLinesRead();
  const screen = await openApp(body, { columns: 100 });
  expect(codeLinesRead() - before).toBeLessThan(3000);
  const topBorder = (): string => screen.app.screen().find((line) => line.includes("app.ts") && line.includes("┏")) ?? "";
  screen.app.press("j");
  screen.text();
  expect(topBorder()).toMatch(/↑ 1 more line/);
  screen.app.press("G");
  screen.text();
  expect(fgOf(screen, "const line2999")).toBe(PLAIN);
  const plainRows = screen.app.screen();
  expect(plainRows.join("\n")).toContain("const line2999");
  for (let i = 0; i < 30 && fgOf(screen, "const line2999") !== KEYWORD; i += 1) screen.text();
  expect(fgOf(screen, "const line2999")).toBe(KEYWORD);
  expect(screen.app.screen()).toEqual(plainRows);
  const generation = screen.app.frame.generation;
  screen.app.settle();
  expect(screen.app.frame.generation).toBe(generation);
});

test("closing an open file while its tokens are still being read stops and drops them", async () => {
  await highlighted();
  const body = `${Array.from({ length: 500 }, (_, i) => `const line${i} = ${i};`).join("\n")}\n`;
  const before = codeLinesRead();
  const screen = await openApp(body, { wrap: false });
  const opened = codeLinesRead() - before;
  expect(opened).toBeGreaterThan(0);
  expect(opened).toBeLessThan(500);
  screen.app.press("escape");
  const closed = codeLinesRead();
  for (let i = 0; i < 4; i += 1) screen.text();
  expect(codeLinesRead()).toBe(closed);
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  screen.app.press("G");
  for (let i = 0; i < 12 && fgOf(screen, "const line499") !== KEYWORD; i += 1) screen.text();
  expect(fgOf(screen, "const line499")).toBe(KEYWORD);
  expect(codeLinesRead() - closed).toBe(500);
});

test("a new head keeps an open file's tokens for the same blob and reads a new blob again", async () => {
  await highlighted();
  const current = { sha: CODE_SHA };
  const oldReadme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
  const newReadme = readmeOf("# New\n\nNew body.", "README.md", NEXT_SHA);
  const thirdSha = "c".repeat(40);
  const thirdReadme = readmeOf("# Third\n\nThird body.", "README.md", thirdSha);
  const bodyOf = (name: string): string => `${Array.from({ length: 1200 }, (_, i) => `const ${name}${i} = ${i};`).join("\n")}\n`;
  const oldBody = bodyOf("old");
  const newBody = bodyOf("new");
  const oldEntry = { path: "app.ts", kind: "file" as const, sha: "old-sha", size: oldBody.length };
  const newEntry = { path: "app.ts", kind: "file" as const, sha: "new-sha", size: newBody.length };
  const server = headServer(current);
  const screen = await liveCode(branchTransport(server), {
    columns: 120,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: oldReadme, trees: { [CODE_SHA]: fileTree([oldEntry]) } },
  });
  screen.store.putBlobContents("acme/busy", "old-sha", { kind: "text", text: oldBody });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  screen.app.press("G");
  for (let i = 0; i < 20 && fgOf(screen, "const old1199") !== KEYWORD; i += 1) screen.text();
  expect(fgOf(screen, "const old1199")).toBe(KEYWORD);

  screen.store.putReadme("acme/busy", NEXT_SHA, newReadme);
  screen.store.putCommitTree("acme/busy", NEXT_SHA, fileTree([oldEntry]));
  server.head = { name: "main", sha: NEXT_SHA };
  current.sha = NEXT_SHA;
  const same = await screen.pollText();
  expect(same).toContain("main @ b2c3d4e");
  expect(fgOf(screen, "const old1199")).toBe(KEYWORD);

  screen.store.putBlobContents("acme/busy", "new-sha", { kind: "text", text: newBody });
  screen.store.putReadme("acme/busy", thirdSha, thirdReadme);
  screen.store.putCommitTree("acme/busy", thirdSha, fileTree([newEntry]));
  server.head = { name: "main", sha: thirdSha };
  current.sha = thirdSha;
  await screen.pollText();
  expect(fgOf(screen, "const new1199")).toBe(PLAIN);
  for (let i = 0; i < 20 && fgOf(screen, "const new1199") !== KEYWORD; i += 1) screen.text();
  expect(screen.app.screen().join("\n")).toContain("const new1199");
  expect(fgOf(screen, "const new1199")).toBe(KEYWORD);
});

test("a new head keeps an open file's colours on screen while its changed blob is still loading", async () => {
  await highlighted();
  const current = { sha: CODE_SHA };
  const oldReadme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
  const newReadme = readmeOf("# New\n\nNew body.", "README.md", NEXT_SHA);
  const oldBody = `${Array.from({ length: 300 }, (_, i) => `const old${i} = ${i};`).join("\n")}\n`;
  const oldEntry = { path: "app.ts", kind: "file" as const, sha: "old-sha", size: oldBody.length };
  const newEntry = { path: "app.ts", kind: "file" as const, sha: "new-sha", size: 28 };
  const gate = deferred<GhResponse>();
  const server = {
    requests: [] as GhRequest[],
    head: BRANCH_HEAD as DefaultBranchHead | null,
    onRequest: (request: GhRequest): GhResponse | Promise<GhResponse> | undefined => {
      if (request.path === COMMITS_PATH) return jsonAnswer([{ sha: current.sha }], 200, { etag: 'W/"head"' });
      if (request.path === "repos/acme/busy/git/blobs/new-sha") return gate.promise;
      return undefined;
    },
  };
  const screen = await liveCode(branchTransport(server), {
    columns: 120,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: oldReadme, trees: { [CODE_SHA]: fileTree([oldEntry]) } },
  });
  screen.store.putBlobContents("acme/busy", "old-sha", { kind: "text", text: oldBody });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  screen.app.press("G");
  for (let i = 0; i < 20 && fgOf(screen, "const old299") !== KEYWORD; i += 1) screen.text();
  expect(fgOf(screen, "const old299")).toBe(KEYWORD);

  const read = codeLinesRead();
  screen.store.putReadme("acme/busy", NEXT_SHA, newReadme);
  screen.store.putCommitTree("acme/busy", NEXT_SHA, fileTree([newEntry]));
  server.head = { name: "main", sha: NEXT_SHA };
  current.sha = NEXT_SHA;
  const pending = await screen.pollText();
  await screen.flush();
  expect(blobRequests(server.requests)).toHaveLength(1);
  expect(pending).toContain("const old299");
  expect(fgOf(screen, "const old299")).toBe(KEYWORD);
  expect(codeLinesRead()).toBe(read);

  gate.resolve(blobAnswer("export const updated = true;\n"));
  const after = (await screen.flush()).join("\n");
  expect(after).toContain("export const updated");
  expect(after).not.toContain("const old299");
});

test("resizing an open file keeps the first line on screen", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const body = `${Array.from({ length: 40 }, (_, i) => `row ${String(i + 1).padStart(3, "0")} ${"A".repeat(140)}`).join("\n")}\n`;
  store.putBlobContents("acme/busy", "app-sha", { kind: "text", text: body });
  const cachedReadme = readmeOf("# Cached README", "README.md");
  const tree = fileTree([
    { path: "app.ts", kind: "file", sha: "app-sha", size: body.length },
    { path: "README.md", kind: "file", sha: "readme-sha", size: 16 },
  ]);
  const requests: GhRequest[] = [];
  const transport = branchTransport({ requests, readmes: { [CODE_SHA]: cachedReadme } });
  const screen = await openCode(transport, {
    columns: 120,
    rows: 24,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  const topBorder = (): string => screen.screen().find((line) => line.includes("┏ app.ts")) ?? "";

  screen.app.press("j");
  expect(topBorder()).toMatch(/↑ 1 more line/);
  expect(screen.text()).not.toContain("row 001");

  screen.app.resize(300, 24);
  expect(topBorder()).not.toContain("↑");
  expect(screen.text()).toContain("row 001");
  const lines = screen.screen();
  const top = lines.findIndex((line) => line.includes("┏ app.ts"));
  const x = lines[top]!.indexOf("┏");
  expect(lines[top + 1]!.slice(x)).toContain("row 001");
});

const blobAnswer = (text: string | null, size?: number): GhResponse => {
  if (text === null) return jsonAnswer("not found", 404);
  const bytes = Buffer.from(text, "utf8");
  return jsonAnswer({ size: size ?? bytes.length, content: bytes.toString("base64"), encoding: "base64" });
};

test("an open file says when it is empty, binary, too large, a symlink or a submodule", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  store.putBlobContents("acme/busy", "app-sha", { kind: "text", text: "" });
  store.putBlobContents("acme/busy", "link-sha", { kind: "text", text: "src/real.ts" });
  const cachedReadme = readmeOf("# Cached README", "README.md");
  const tree = fileTree([
    { path: "app.ts", kind: "file", sha: "app-sha", size: 0 },
    { path: "big.ts", kind: "file", sha: "big-sha", size: 1_500_000 },
    { path: "bin.ts", kind: "file", sha: "bin-sha", size: null },
    { path: "link", kind: "symlink", sha: "link-sha", size: 11 },
    { path: "sub", kind: "submodule", sha: null, size: null },
    { path: "README.md", kind: "file", sha: "readme-sha", size: 16 },
  ]);
  const bytes = Buffer.alloc(1536, 65);
  bytes[0] = 0;
  const requests: GhRequest[] = [];
  const transport = branchTransport({
    requests,
    readmes: { [CODE_SHA]: cachedReadme },
    onRequest: (request) =>
      request.path === "repos/acme/busy/git/blobs/bin-sha"
        ? jsonAnswer({ size: 1536, content: bytes.toString("base64"), encoding: "base64" })
        : undefined,
  });
  const screen = await openCode(transport, {
    columns: 160,
    rows: 24,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  const dimAt = (words: string): boolean => {
    const lines = screen.screen();
    const y = lines.findIndex((line) => line.includes(words));
    const x = lines[y]!.indexOf(words);
    return screen.app.cell(x, y).dim;
  };

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).toContain("empty file");
  expect(dimAt("empty file")).toBe(true);
  expect(blobRequests(requests)).toEqual([]);

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  const beforeBig = requests.length;
  expect(screen.text()).toContain("file too large to show · 1.5 MB · o opens it on GitHub");
  expect(dimAt("file too large to show")).toBe(true);
  expect(requests.length).toBe(beforeBig);

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).toContain("loading…");
  await screen.tick();
  expect(screen.text()).toContain("binary file · 1.5 kB");
  expect(dimAt("binary file · 1.5 kB")).toBe(true);
  expect(blobRequests(requests)).toEqual(["repos/acme/busy/git/blobs/bin-sha"]);

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).toContain("symlink to src/real.ts");
  expect(dimAt("symlink to src/real.ts")).toBe(true);

  const beforeSub = requests.length;
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).toContain("submodule · no contents here");
  expect(dimAt("submodule · no contents here")).toBe(true);
  expect(requests.length).toBe(beforeSub);
  expect(blobRequests(requests)).toHaveLength(1);
});

test("a failed file read says why and rereads on enter in Files or R", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const cachedReadme = readmeOf("Cached README", "README.md");
  const tree = fileTree([
    { path: "README.md", kind: "file", sha: "readme-sha", size: 14 },
    { path: "app.ts", kind: "file", sha: "app-sha", size: 10 },
    { path: "other.ts", kind: "file", sha: "other-sha", size: 12 },
  ]);
  let appReads = 0;
  let otherReads = 0;
  const requests: GhRequest[] = [];
  const transport = branchTransport({
    requests,
    readmes: { [CODE_SHA]: cachedReadme },
    onRequest: (request) => {
      if (request.path === "repos/acme/busy/git/blobs/app-sha") {
        appReads += 1;
        return appReads === 1 ? jsonAnswer({ message: "blob boom" }, 500) : blobAnswer("app file");
      }
      if (request.path === "repos/acme/busy/git/blobs/other-sha") {
        otherReads += 1;
        return otherReads === 1 ? jsonAnswer({ message: "other boom" }, 500) : blobAnswer("other file");
      }
      return undefined;
    },
  });
  const screen = await openCode(transport, {
    columns: 160,
    rows: 24,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).toContain("loading…");
  await screen.tick();
  expect(screen.text()).toContain("could not load the file:");
  expect(screen.text()).toContain("blob boom");
  expect(blobRequests(requests)).toEqual(["repos/acme/busy/git/blobs/app-sha"]);
  expect(store.getBlobContents("acme/busy", "app-sha")).toBeNull();

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  expect(screen.text()).toContain("loading…");
  await screen.tick();
  expect(screen.text()).toMatch(/1\s+app file/);
  expect(blobRequests(requests)).toEqual(["repos/acme/busy/git/blobs/app-sha", "repos/acme/busy/git/blobs/app-sha"]);
  expect(store.getBlobContents("acme/busy", "app-sha")?.value).toEqual({ kind: "text", text: "app file" });

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  await screen.tick();
  expect(screen.text()).toContain("could not load the file:");
  expect(screen.text()).toContain("other boom");
  expect(blobRequests(requests)).toHaveLength(3);

  screen.app.press("R");
  expect(screen.text()).toContain("loading…");
  await screen.tick();
  expect(screen.text()).toMatch(/1\s+other file/);
  expect(blobRequests(requests)).toHaveLength(4);
});

test("a file miss reads GitHub once, caches the answer, and opening another replaces it", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  store.putBlobContents("acme/busy", "other-sha", { kind: "text", text: "other file" });
  const cachedReadme = readmeOf("Cached README", "README.md");
  const tree = fileTree([
    { path: "app.ts", kind: "file", sha: "app-sha", size: 10 },
    { path: "other.ts", kind: "file", sha: "other-sha", size: 10 },
    { path: "README.md", kind: "file", sha: "readme-sha", size: 14 },
  ]);
  const requests: GhRequest[] = [];
  const transport = branchTransport({
    requests,
    readmes: { [CODE_SHA]: cachedReadme },
    onRequest: (request) =>
      request.path === "repos/acme/busy/git/blobs/app-sha" ? blobAnswer("app file") : undefined,
  });
  const screen = await openCode(transport, {
    columns: 120,
    rows: 24,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).toContain("loading…");
  await screen.tick();
  expect(screen.text()).toMatch(/1\s+app file/);
  expect(blobRequests(requests)).toHaveLength(1);
  expect(store.getBlobContents("acme/busy", "app-sha")?.value).toEqual({ kind: "text", text: "app file" });

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).toContain("other file");
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("k");
  screen.app.press("enter");
  expect(screen.text()).toMatch(/1\s+app file/);
  expect(blobRequests(requests)).toHaveLength(1);
});

test("a second enter while a file loads asks once, and a late answer for a closed file only caches", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  store.putBlobContents("acme/busy", "other-sha", { kind: "text", text: "other file" });
  const cachedReadme = readmeOf("Cached README", "README.md");
  const tree = fileTree([
    { path: "app.ts", kind: "file", sha: "app-sha", size: 10 },
    { path: "other.ts", kind: "file", sha: "other-sha", size: 10 },
    { path: "README.md", kind: "file", sha: "readme-sha", size: 14 },
  ]);
  const gate = deferred<GhResponse>();
  const requests: GhRequest[] = [];
  const transport = branchTransport({
    requests,
    readmes: { [CODE_SHA]: cachedReadme },
    onRequest: (request) =>
      request.path === "repos/acme/busy/git/blobs/app-sha" ? gate.promise : undefined,
  });
  const screen = await openCode(transport, {
    columns: 120,
    rows: 24,
    store,
    clock,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).toContain("loading…");
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).toContain("other file");
  expect(blobRequests(requests)).toHaveLength(1);

  gate.resolve(blobAnswer("late app file"));
  await screen.tick();
  expect(screen.text()).toContain("other file");
  expect(screen.text()).not.toContain("late app file");
  expect(store.getBlobContents("acme/busy", "app-sha")?.value).toEqual({ kind: "text", text: "late app file" });
});

test("a file read starts no request during a back-off, then reads once it clears", async () => {
  const requests: GhRequest[] = [];
  const cachedReadme = readmeOf("Cached README", "README.md");
  const tree = fileTree([
    { path: "app.ts", kind: "file", sha: "app-sha", size: 10 },
    { path: "README.md", kind: "file", sha: "readme-sha", size: 14 },
  ]);
  const transport = branchTransport({
    requests,
    readmes: { [CODE_SHA]: cachedReadme },
    onRequest: (request) => {
      if (request.path === COMMITS_PATH) return jsonAnswer([{ sha: CODE_SHA }], 200, { etag: 'W/"head"' });
      if (request.path === "repos/acme/busy/git/blobs/app-sha") return blobAnswer("app file");
      return undefined;
    },
  });
  const screen = await liveCode(transport, {
    columns: 150,
    rows: 24,
    backedOffFor: 60_000,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  const blobs = (): string[] => blobRequests(requests);
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).toContain("loading…");
  screen.text();
  expect(blobs()).toEqual([]);

  await screen.pollText();
  expect(blobs()).toHaveLength(1);
  expect(screen.text()).toMatch(/1\s+app file/);
});

test("a rate-limited file read backs off the poller and reads again once it clears", async () => {
  let attempts = 0;
  const requests: GhRequest[] = [];
  const cachedReadme = readmeOf("Cached README", "README.md");
  const tree = fileTree([
    { path: "app.ts", kind: "file", sha: "app-sha", size: 10 },
    { path: "README.md", kind: "file", sha: "readme-sha", size: 14 },
  ]);
  const transport = branchTransport({
    requests,
    readmes: { [CODE_SHA]: cachedReadme },
    onRequest: (request) => {
      if (request.path === COMMITS_PATH) return jsonAnswer([{ sha: CODE_SHA }], 200, { etag: 'W/"head"' });
      if (request.path === "repos/acme/busy/git/blobs/app-sha") {
        attempts += 1;
        return attempts === 1
          ? jsonAnswer({ message: "API rate limit exceeded" }, 429, { "retry-after": "60" })
          : blobAnswer("app file");
      }
      return undefined;
    },
  });
  const screen = await liveCode(transport, {
    columns: 150,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("j");
  screen.app.press("enter");
  await screen.flush();
  expect(screen.poller.status().backedOffUntil).toEqual(new Date(screen.clock() + 60_000));
  expect(screen.store.getBlobContents("acme/busy", "app-sha")).toBeNull();
  expect(screen.text()).toContain("loading…");

  await screen.pollText();
  expect(blobRequests(requests)).toHaveLength(2);
  expect(screen.store.getBlobContents("acme/busy", "app-sha")?.value).toEqual({ kind: "text", text: "app file" });
  expect(screen.text()).toMatch(/1\s+app file/);
});

test("Code's pane fills the body under the tabs at every width", async () => {
  for (const [columns, rows] of [
    [40, 16],
    [60, 16],
    [100, 20],
    [140, 24],
  ] as const) {
    const cachedReadme = readmeOf("# Filled\n\nBody line.", "README.md");
    const screen = await openCode(NO_COMMITS, { columns, rows, cached: { head: BRANCH_HEAD, readme: cachedReadme } });

    const lines = screen.screen();
    const top = lines[2] ?? "";
    const bottom = lines[rows - 3] ?? "";
    expect(top).toContain("H History");
    expect(top).toContain("README.md");
    expect(top.indexOf("H History")).toBeLessThan(top.indexOf("README.md"));
    expect(lines.some((line) => line.includes("F Files"))).toBe(true);
    expect(bottom).toContain("┗");
    expect(screen.app.cell(0, 2).text).toBe(" ");
    expect(screen.app.cell(columns - 1, 2).text).toBe(" ");
    expect(screen.app.cell(1, 2).text).toBe("┌");
    expect(screen.app.cell(columns - 2, 2).text).toBe("┓");
    expect(screen.app.cell(1, rows - 3).text).toBe("└");
    expect(screen.app.cell(columns - 2, rows - 3).text).toBe("┛");
    expect(screen.text()).toContain("Body line.");
  }
});

test("a Repository view on Code records its Files pane in the Debug comment", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree = treeOf(["docs/", "docs/guide.md", "src/", "src/app.ts", "README.md"]);
  const screen = await openCode(NO_COMMITS, {
    columns: 120,
    rows: 24,
    debug: true,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });

  const comment = await debugComment(screen, "the Files pane is missing");
  expect(panesOf(comment)).toEqual(["top", "hist", "tree", "code", "remark", "foot"]);
  expect(paneOf(comment, "hist")).toMatchObject({ bd: "s", t: "H History" });
  const pane = paneOf(comment, "tree");
  expect(pane).toMatchObject({ bd: "s", t: "F Files", cur: 0 });
  expect(pane["rows"]).toEqual([["docs/", "folded"], ["src/", "folded"], "README.md"]);
});

test("Code draws the Files pane beside the README at 40 columns and every width", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree = treeOf(["docs/", "docs/guide.md", "src/", "src/app.ts", "README.md"]);
  const cached = { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } };

  for (const columns of [40, 62, 63, 80, 126, 149, 150]) {
    const screen = await openCode(NO_COMMITS, { columns, rows: 24, cached });
    const top = screen.screen()[2] ?? "";
    expect(top).toContain("H History");
    expect(top).toContain("README.md");
    expect(top.indexOf("H History")).toBeLessThan(top.indexOf("README.md"));
    expect(screen.text()).toContain("F Files");
    expect(screen.app.cell(0, 2).text).toBe(" ");
    expect(screen.app.cell(columns - 1, 2).text).toBe(" ");
    expect(screen.app.cell(1, 2).text).toBe("┌");
    expect(screen.app.cell(columns - 2, 2).text).toBe("┓");
    expect(screen.text()).toContain("▸ docs/");
    expect(screen.text()).toContain("▸ src/");
    expect(screen.text()).toContain("README.md");
    expect(screen.text()).not.toContain("guide.md");
    expect(screen.text()).toContain("Cached body.");
  }
});

test("Code requests its Files tree on entry at 40, 62, 63, 80, 126, 149 and 150 columns", async () => {
  const requests: GhRequest[] = [];
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    trees: { [CODE_SHA]: rawTree(["src/", "src/app.ts", "README.md"]) },
  });
  const widths = [40, 62, 63, 80, 126, 149, 150];
  for (const [index, columns] of widths.entries()) {
    const screen = await openCode(transport, { columns, rows: 24, cached: { head: BRANCH_HEAD, readme: cachedReadme } });
    await screen.tick();
    const treeReads = requests.filter((request) => request.path.includes("/git/trees/"));
    expect(treeReads).toHaveLength(index + 1);
    expect(treeReads.at(-1)?.path).toBe(`repos/acme/busy/git/trees/${CODE_SHA}?recursive=1`);
  }
});

test("Code takes the README's and Files' keys and keeps whole-word footer hints at every width", async () => {
  const body = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}.`).join("\n\n");
  const cachedReadme = readmeOf(`# Cached\n\n${body}`, "README.md");
  const tree = treeOf(["src/", "src/app.ts", "README.md"]);
  for (const columns of [40, 62, 63, 80, 126, 149, 150]) {
    const store = openStore(":memory:", fakeClock());
    const screen = await openCode(NO_COMMITS, {
      columns,
      rows: 24,
      store,
      cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
    });
    expect(screen.text()).toContain("F Files");
    const footer = screen.screen().at(-1) ?? "";
    expect(footer).toContain("? help");
    expect(footer).toContain("q back");

    screen.app.press("G");
    expect(screen.text()).toContain("Line 40.");
    screen.app.press("g");
    screen.app.press("g");
    expect(screen.text()).toContain("Line 1.");
    screen.app.press("g");
    screen.app.press("f");
    screen.app.press("space");
    expect(screen.text()).toContain("app.ts");
    screen.app.press("h");
    screen.app.press("tab");
    screen.app.press("G");
    expect(screen.text()).toContain("Line 40.");
    screen.app.press("F");
    expect(screen.text()).toContain("─ F Files");
    expect(store.setting(DIFF_TREE_SETTING)).toBe("hidden");
    screen.app.press("F");
    expect(screen.text()).toContain("┌ F Files");
  }
});

test("resizing Code across 63 columns both ways keeps Files drawn and its keys", async () => {
  const body = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}.`).join("\n\n");
  const cachedReadme = readmeOf(`# Cached\n\n${body}`, "README.md");
  const tree = treeOf(["src/", "src/app.ts", "README.md"]);
  const screen = await openCode(NO_COMMITS, {
    columns: 63,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  for (const columns of [62, 63, 62, 63, 80, 63]) {
    screen.app.resize(columns, 24);
    expect(screen.text()).toContain("F Files");
    expect(screen.text()).toContain("Cached");
    screen.app.press("G");
    expect(screen.text()).toContain("Line 40.");
    screen.app.press("g");
    screen.app.press("g");
  }
});

test("a drag resizes Code's divider at every width and clamps it below room", async () => {
  const readme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree = treeOf(["src/", "src/app.ts", "README.md"]);
  for (const columns of [40, 62, 63, 80, 126, 149, 150]) {
    const store = openStore(":memory:", fakeClock());
    const screen = await openCode(NO_COMMITS, {
      columns,
      rows: 24,
      store,
      cached: { head: BRANCH_HEAD, readme, trees: { [CODE_SHA]: tree } },
    });
    const edge = codeDivider(screen);
    expect(edge).toBeGreaterThan(0);
    const width = edge - 2;
    screen.app.input(`\x1b[<0;${edge};10M`);
    screen.app.input(`\x1b[<32;${edge + 4};10M`);
    screen.screen();
    screen.app.input(`\x1b[<0;${edge + 4};10m`);
    if (columns < 80) {
      expect(codeDivider(screen)).toBe(edge);
      expect(width).toBe(20);
      expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("20");
    } else {
      expect(codeDivider(screen)).toBe(edge + 4);
      expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe(String(width + 4));
      const widened = codeDivider(screen);
      screen.app.input(`\x1b[<0;${widened};10M`);
      screen.app.input(`\x1b[<32;${widened - 4};10M`);
      screen.screen();
      screen.app.input(`\x1b[<0;${widened - 4};10m`);
      expect(codeDivider(screen)).toBe(edge);
      expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe(String(width));
    }
  }
});

test("Code's Files pane says loading until the tree arrives at 40 columns and 150", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const cached = { head: BRANCH_HEAD, readme: cachedReadme };
  for (const columns of [40, 150]) {
    const screen = await openCode(NO_COMMITS, { columns, rows: 24, cached });
    expect(screen.text()).toContain("loading…");
  }
});

test("Code remembers the Files width and shows the rail when both left panes are hidden at every width", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree = treeOf(["src/", "src/app.ts", "README.md"]);
  const store = openStore(":memory:", fakeClock());
  store.putSetting(DIFF_TREE_WIDTH_SETTING, "30");
  store.putSetting(DIFF_TREE_SETTING, "hidden");
  store.putSetting(ITEM_HISTORY_SETTING, "hidden");
  const screen = await openCode(NO_COMMITS, {
    columns: 120,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });

  expect(screen.app.cell(1, 2).text).toBe("H");
  expect(screen.app.cell(3, 2).text).toBe("┏");
  store.putSetting(DIFF_TREE_SETTING, "shown");
  screen.text();
  expect(screen.app.cell(1, 2).text).toBe("─");
  store.putSetting(ITEM_HISTORY_SETTING, "shown");
  screen.text();
  expect(screen.app.cell(1, 2).text).toBe("┌");
  expect(screen.app.cell(32, 2).text).toBe("┏");
});

test("F hides Files, H hides History, and gh and tab move the keys between them", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree = treeOf(["docs/", "docs/guide.md", "src/", "src/app.ts", "README.md"]);
  const store = openStore(":memory:", fakeClock());
  store.putSetting(DIFF_TREE_WIDTH_SETTING, "30");
  const screen = await openCode(NO_COMMITS, {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  const leftOf = (title: string): string => {
    const index = screen.screen().findIndex((line) => line.includes(title));
    return index < 0 ? "" : screen.app.cell(1, index).text;
  };
  const right = (): string => {
    screen.screen();
    return screen.app.cell(32, 2).text;
  };

  expect(`${leftOf("H History")}${leftOf("F Files")}${right()}`).toBe("┌┌┏");
  screen.app.press("F");
  expect(screen.text()).toContain("─ F Files");
  expect(store.setting(DIFF_TREE_SETTING)).toBe("hidden");
  screen.app.press("F");
  expect(leftOf("F Files")).toBe("┌");

  screen.app.press("g");
  screen.app.press("f");
  expect(leftOf("F Files")).toBe("┏");
  screen.app.press("F");
  expect(right()).toBe("┏");
  screen.app.press("F");

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("space");
  expect(screen.text()).toContain("guide.md");
  screen.app.press("g");
  screen.app.press("h");
  expect(leftOf("H History")).toBe("┏");
  screen.app.press("H");
  expect(screen.text()).toContain("─ H History");
  expect(right()).toBe("┏");
  expect(store.setting(ITEM_HISTORY_SETTING)).toBe("hidden");

  screen.app.press("g");
  screen.app.press("h");
  expect(store.setting(ITEM_HISTORY_SETTING)).toBe("shown");
  expect(leftOf("H History")).toBe("┏");
  screen.app.press("tab");
  expect(leftOf("F Files")).toBe("┏");
  screen.app.press("tab");
  expect(right()).toBe("┏");
  screen.app.press("tab");
  expect(leftOf("H History")).toBe("┏");

  // At 149 columns Files stays drawn, and F hides and shows it as it does at 150.
  screen.app.resize(149, 24);
  screen.app.press("g");
  screen.app.press("h");
  expect(screen.text()).toContain("┌ F Files");
  screen.app.press("F");
  expect(screen.text()).toContain("─ F Files");
  expect(store.setting(DIFF_TREE_SETTING)).toBe("hidden");
});

test("Code's width keys move the column from either pane at every width", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree = treeOf(["src/", "src/app.ts", "README.md"]);
  const store = openStore(":memory:", fakeClock());
  store.putSetting(DIFF_TREE_WIDTH_SETTING, "30");
  const screen = await openCode(NO_COMMITS, {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  const edge = (): number => {
    screen.screen();
    const row = screen.screen()[2] ?? "";
    for (let at = 2; at < row.length; at += 1) if (row[at] === "┐" || row[at] === "┓") return at;
    return -1;
  };

  // From the README, `>` widens, `<` narrows and `=` resets to the share, each remembered.
  expect(edge()).toBe(30);
  screen.app.press(">");
  expect(edge()).toBe(34);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("34");
  screen.app.press("<");
  expect(edge()).toBe(30);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("30");
  screen.app.press("=");
  expect(edge()).toBe(44);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("");

  // From the Files pane the same keys move the same edge.
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press(">");
  expect(edge()).toBe(48);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("48");
  screen.app.press("<");
  expect(edge()).toBe(44);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("44");

  // At 149 columns the divider still sizes the column and remembers what it is set to.
  screen.app.resize(149, 24);
  screen.text();
  expect(edge()).toBe(44);
  screen.app.press(">");
  expect(edge()).toBe(48);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("48");
  screen.app.press("<");
  expect(edge()).toBe(44);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("44");
  screen.app.press("=");
  expect(edge()).toBe(43);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("");
});

/** The SGR column of the blank divider column on Code's top border row. */
const codeDivider = (screen: Screen): number => {
  const row = screen.screen()[2] ?? "";
  for (let at = 2; at < row.length; at += 1) if (row[at] === "┐" || row[at] === "┓") return at + 2;
  return -1;
};

test("a drag on Code's divider sets the width, and ends when the divider goes away", async () => {
  const readme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree = treeOf(["src/", "src/app.ts", "README.md"]);
  const store = openStore(":memory:", fakeClock());
  const screen = await openCode(NO_COMMITS, {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme, trees: { [CODE_SHA]: tree } },
  });
  const start = codeDivider(screen);
  expect(start).toBe(46);

  // Press on the blank divider column, drag four columns right, and let go: the pane widens live
  // and the release remembers 48.
  screen.app.input(`\x1b[<0;${start};10M`);
  screen.app.input(`\x1b[<32;${start + 4};10M`);
  screen.screen();
  expect(screen.app.cell(48, 2).text).toBe("┐");
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBeNull();
  screen.app.input(`\x1b[<0;${start + 4};10m`);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("48");

  // Hiding Files while a drag is held ends the drag with the divider; showing it back keeps 48 and
  // the lost press starts no drag.
  const edge = codeDivider(screen);
  expect(edge).toBe(50);
  screen.app.input(`\x1b[<0;${edge};10M`);
  screen.app.press("F");
  screen.screen();
  expect(store.setting(DIFF_TREE_SETTING)).toBe("hidden");
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("48");
  screen.app.press("F");
  screen.screen();
  screen.app.input(`\x1b[<32;${edge + 10};10M`);
  screen.screen();
  expect(codeDivider(screen)).toBe(edge);
  screen.app.input(`\x1b[<0;${edge + 10};10m`);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("48");

  // Switching to a list tab and back ends a held drag too.
  screen.app.input(`\x1b[<0;${edge};10M`);
  screen.app.press("2");
  screen.app.press("1");
  screen.screen();
  screen.app.input(`\x1b[<32;${edge + 10};10M`);
  screen.screen();
  expect(codeDivider(screen)).toBe(edge);
  screen.app.input(`\x1b[<0;${edge + 10};10m`);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("48");

  // Resizing while the divider stays drawn keeps the held drag alive.
  screen.app.input(`\x1b[<0;${edge};10M`);
  screen.app.resize(149, 24);
  screen.screen();
  screen.app.resize(150, 24);
  screen.screen();
  screen.app.input(`\x1b[<32;${edge + 10};10M`);
  screen.screen();
  expect(codeDivider(screen)).toBe(edge + 10);
  screen.app.input(`\x1b[<0;${edge + 10};10m`);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("58");
});

test("Debug's ctrl-o ends a drag on Code's divider", async () => {
  const readme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree = treeOf(["src/", "src/app.ts", "README.md"]);
  const store = openStore(":memory:", fakeClock());
  const screen = await openCode(NO_COMMITS, {
    columns: 150,
    rows: 24,
    debug: true,
    store,
    cached: { head: BRANCH_HEAD, readme, trees: { [CODE_SHA]: tree } },
  });
  const start = codeDivider(screen);
  expect(start).toBe(46);

  // A press holds the divider; Debug answers ctrl-o ahead of Code, and escape leaves its pointer.
  screen.app.input(`\x1b[<0;${start};10M`);
  screen.app.press("ctrl+o");
  screen.app.press("escape");
  screen.screen();
  // ctrl-o ended the drag: a later drag moves nothing and a release stores no width.
  screen.app.input(`\x1b[<32;${start + 4};10M`);
  screen.screen();
  expect(codeDivider(screen)).toBe(start);
  screen.app.input(`\x1b[<0;${start + 4};10m`);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBeNull();
});

test("a key that opens Help or Search ends a drag on Code's divider", async () => {
  const readme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree = treeOf(["src/", "src/app.ts", "README.md"]);
  const store = openStore(":memory:", fakeClock());
  const screen = await openCode(NO_COMMITS, {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme, trees: { [CODE_SHA]: tree } },
  });
  const start = codeDivider(screen);
  expect(start).toBe(46);

  for (const key of ["?", "/"]) {
    // A press holds the divider, then a key opens Help or Search over Code and closes it again.
    screen.app.input(`\x1b[<0;${start};10M`);
    screen.app.press(key);
    screen.app.press("escape");
    screen.screen();
    // The drag ended with that key: a later drag moves nothing and a release stores no width.
    screen.app.input(`\x1b[<32;${start + 4};10M`);
    screen.screen();
    expect(codeDivider(screen)).toBe(start);
    screen.app.input(`\x1b[<0;${start + 4};10m`);
    expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBeNull();
  }
});

test("Code keeps the mouse with its left panes hidden, at every width", async () => {
  const readme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree = treeOf(["src/", "src/app.ts", "README.md"]);
  const store = openStore(":memory:", fakeClock());
  const screen = await openCode(NO_COMMITS, {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme, trees: { [CODE_SHA]: tree } },
  });
  expect(screen.mouse).toEqual([true]);

  // PRs and Issues draw a list, which takes the mouse too.
  for (const tab of ["2", "3", "1"]) {
    screen.app.press(tab);
    screen.text();
    expect(screen.mouse).toEqual([true]);
  }

  // Hiding both left panes leaves the rail, and the README keeps the mouse.
  screen.app.press("F");
  screen.app.press("H");
  screen.text();
  screen.app.resize(40, 24);
  screen.text();
  expect(screen.mouse).toEqual([true]);

  // Quitting gives the mouse back once.
  screen.stop();
  expect(screen.mouse).toEqual([true, false]);
});

test("Code at 40 columns takes the mouse and clamps its divider", async () => {
  const readme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree = treeOf(["src/", "src/app.ts", "README.md"]);
  const store = openStore(":memory:", fakeClock());
  const screen = await openCode(NO_COMMITS, {
    columns: 40,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme, trees: { [CODE_SHA]: tree } },
  });
  expect(screen.mouse).toEqual([true]);
  expect(screen.text()).toContain("F Files");
  const start = screen.screen()[2]?.indexOf("┐") ?? -1;
  expect(start).toBe(20);
  const sgr = start + 2;
  screen.app.input(`\x1b[<0;${sgr};10M`);
  screen.app.input(`\x1b[<32;${sgr + 4};10M`);
  screen.screen();
  screen.app.input(`\x1b[<0;${sgr + 4};10m`);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("20");
  expect(screen.text()).toContain("F Files");
});

test("Code opens a History commit's Diff beside its files, and enter again reads no more", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const first = "a".repeat(40);
  const second = "b".repeat(40);
  const commits = [
    { oid: first, abbreviatedOid: "aaaaaaa", headline: "First subject", author: "ada", committedDate: "2026-11-30T22:00:00.000Z", url: `https://github.com/acme/busy/commit/${first}`, message: "First subject", pullRequest: null },
    { oid: second, abbreviatedOid: "bbbbbbb", headline: "Second subject", author: "grace", committedDate: "2026-11-30T23:00:00.000Z", url: `https://github.com/acme/busy/commit/${second}`, message: "Second subject", pullRequest: null },
  ];
  store.putCommitHistory("acme/busy", { sha: CODE_SHA, commits, nextCursor: null });
  const tree = treeOf(["src/", "src/commit-only.ts", "README.md"]);
  const requests: GhRequest[] = [];
  let commitCalls = 0;
  const filesOf: Record<string, readonly { filename: string; additions: number; deletions: number; patch: string }[]> = {
    [first]: [{ filename: "src/first-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in first" }],
    [second]: [{ filename: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in second" }],
  };
  const transport = branchTransport({
    requests,
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    trees: { [CODE_SHA]: rawTree(["README.md"]) },
    onRequest: (request) => {
      const sha = /^repos\/acme\/busy\/commits\/([^?]+)/.exec(request.path)?.[1];
      if (sha === undefined) return undefined;
      commitCalls += 1;
      return jsonAnswer({ sha, files: filesOf[sha] ?? [], parents: sha === second ? [{ sha: first }] : [] });
    },
  });
  const screen = await openCode(transport, {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });

  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).toContain("Second subject");
  expect(screen.text()).toContain("grace · ");
  expect(screen.text()).toContain("loading…");
  expect(screen.text()).not.toContain("1 file");
  const landed = (await screen.tick()).join("\n");
  expect(landed).toContain("commit bbbbbbb");
  expect(landed).toContain(`main @ ${CODE_SHA.slice(0, 7)}`);
  expect(landed).not.toContain("main @ bbbbbbb");
  expect(landed).toContain("src/commit-only.ts");
  expect(landed).toContain("only in second");
  expect(landed).not.toContain("Cached body.");
  expect(commitCalls).toBe(1);
  const diffLines = screen.screen();
  const historyRow = diffLines.findIndex((line) => line.includes("H History"));
  expect(historyRow).toBeGreaterThanOrEqual(0);
  expect(diffLines.findIndex((line) => line.includes("commit bbbbbbb"))).toBe(historyRow);

  // A second enter on the same commit reads the cache, not GitHub.
  screen.app.press("enter");
  await screen.tick();
  expect(commitCalls).toBe(1);

  // Another commit replaces the Diff and fetches its own files.
  screen.app.press("k");
  screen.app.press("enter");
  const firstLanded = (await screen.tick()).join("\n");
  expect(firstLanded).toContain("commit aaaaaaa");
  expect(firstLanded).toContain("src/first-only.ts");
  expect(firstLanded).toContain("only in first");
  expect(firstLanded).not.toContain("only in second");
  expect(commitCalls).toBe(2);
});

test("Code draws an open commit's message, author, age, pull request and totals above its Diff", async () => {
  const cache = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const sha = "b".repeat(40);
  const commits = [
    {
      oid: sha,
      abbreviatedOid: "bbbbbbb",
      headline: "Second subject",
      author: "grace",
      committedDate: "2026-11-30T23:58:00.000Z",
      url: `https://github.com/acme/busy/commit/${sha}`,
      message: "Second subject\n\n漢字 😀 body",
      pullRequest: { number: 7, title: "Fix the thing" },
    },
  ];
  store.putCommitHistory("acme/busy", { sha: CODE_SHA, commits, nextCursor: null });
  store.putCommitFiles("acme/busy", sha, {
    files: [
      { path: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" },
      { path: "src/other.ts", additions: 2, deletions: 1, patch: "@@ -1,1 +1,1 @@\n+other" },
    ],
    parent: null,
  });
  const screen = await openCode(branchTransport({ requests: [], head: BRANCH_HEAD, readmes: { [CODE_SHA]: cache }, trees: { [CODE_SHA]: rawTree(["README.md"]) } }), {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cache, trees: { [CODE_SHA]: treeOf(["README.md"]) } },
  });
  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("enter");
  const lines = screen.screen();
  const text = lines.join("\n");
  expect(text).toContain("Second subject");
  expect(text).toContain("漢字 😀 body");
  expect(text).toContain("grace · 2m ago · #7 Fix the thing");
  expect(text).toContain("2 files · +3 −1");
  const messageRow = lines.findIndex((line) => line.includes("Second subject"));
  const metaRow = lines.findIndex((line) => line.includes("grace · 2m ago · #7 Fix the thing"));
  const totalsRow = lines.findIndex((line) => line.includes("2 files · +3 −1"));
  const fileRow = lines.findIndex((line) => line.includes("src/commit-only.ts"));
  expect(messageRow).toBeLessThan(metaRow);
  expect(metaRow).toBeLessThan(totalsRow);
  expect(totalsRow).toBeLessThan(fileRow);
  expect(lines.at(-1)).toContain("L #7");
  expect(lines.at(-1)).not.toMatch(/m (all|cut)/);
  screen.app.press("?");
  expect(screen.text()).toContain("open pull request #7");
  expect(screen.text()).not.toContain("show the whole commit message");
  expect(screen.text()).not.toContain("cut the commit message");
  screen.app.press("escape");
  const before = screen.text();
  screen.app.press("m");
  expect(screen.text()).toBe(before);
});

test("Code cuts a long commit message to a third, `m` shows all of it from any pane, and a resize recuts it", async () => {
  const cache = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const sha = "b".repeat(40);
  const message = Array.from({ length: 50 }, (_, at) => `message line ${at + 1}`).join("\n");
  const commits = [
    {
      oid: sha,
      abbreviatedOid: "bbbbbbb",
      headline: "Second subject",
      author: "grace",
      committedDate: "2026-11-30T23:58:00.000Z",
      url: `https://github.com/acme/busy/commit/${sha}`,
      message,
      pullRequest: null,
    },
  ];
  store.putCommitHistory("acme/busy", { sha: CODE_SHA, commits, nextCursor: null });
  store.putCommitFiles("acme/busy", sha, {
    files: [{ path: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" }],
    parent: null,
  });
  const screen = await openCode(branchTransport({ requests: [], head: BRANCH_HEAD, readmes: { [CODE_SHA]: cache }, trees: { [CODE_SHA]: rawTree(["README.md"]) } }), {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cache, trees: { [CODE_SHA]: treeOf(["README.md"]) } },
  });
  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("enter");
  expect(screen.text()).toMatch(/… \d+ more lines · m/);
  expect(screen.text()).not.toContain("message line 50");
  expect(screen.screen().at(-1)).toContain("m all");
  expect(screen.screen().at(-1)).not.toMatch(/L #/);
  screen.app.press("?");
  expect(screen.text()).toContain("show the whole commit message");
  expect(screen.text()).not.toContain("open pull request");
  screen.app.press("escape");

  screen.app.press("m");
  expect(screen.text()).not.toContain("more lines · m");
  expect(screen.screen().at(-1)).toContain("m cut");
  screen.app.press("?");
  expect(screen.text()).toContain("cut the commit message to a third of the pane");
  screen.app.press("escape");
  screen.app.press("g");
  screen.app.press("f");
  expect(screen.text()).not.toContain("more lines · m");
  screen.app.press("m");
  expect(screen.text()).toMatch(/… \d+ more lines · m/);
  screen.app.press("g");
  screen.app.press("d");
  screen.app.press("m");
  expect(screen.text()).not.toContain("more lines · m");
  for (let at = 0; at < 49; at++) screen.app.press("j");
  expect(screen.text()).toContain("message line 50");
  expect(screen.text()).not.toContain("message line 1");

  screen.app.press("m");
  screen.app.press("g");
  screen.app.press("g");
  const before = Number(/… (\d+) more lines · m/.exec(screen.text())?.[1]);
  expect(before).toBeGreaterThan(0);
  expect(screen.text()).toContain("message line 1");
  screen.app.resize(150, 40);
  const after = Number(/… (\d+) more lines · m/.exec(screen.text())?.[1]);
  expect(after).toBeGreaterThan(0);
  expect(after).not.toBe(before);
});

test("m keeps the cursor on its row through the commit section and the Diff, both ways", async () => {
  const cache = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const sha = "b".repeat(40);
  const message = Array.from({ length: 40 }, (_, at) => `message line ${at + 1}`).join("\n");
  store.putCommitHistory("acme/busy", {
    sha: CODE_SHA,
    commits: [
      {
        oid: sha,
        abbreviatedOid: "bbbbbbb",
        headline: "Second subject",
        author: "grace",
        committedDate: "2026-11-30T23:58:00.000Z",
        url: `https://github.com/acme/busy/commit/${sha}`,
        message,
        pullRequest: { number: 7, title: "Fix the thing" },
      },
    ],
    nextCursor: null,
  });
  store.putCommitFiles("acme/busy", sha, {
    files: [{ path: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" }],
    parent: null,
  });
  const screen = await openCode(branchTransport({ requests: [], head: BRANCH_HEAD, readmes: { [CODE_SHA]: cache }, trees: { [CODE_SHA]: rawTree(["README.md"]) } }), {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cache, trees: { [CODE_SHA]: treeOf(["README.md"]) } },
  });
  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("enter");
  screen.app.press("g");
  screen.app.press("d");

  const cursorAt = (): string => {
    const lines = screen.screen();
    for (let y = 0; y < lines.length; y += 1) {
      for (let x = 0; x < 150; x += 1) {
        if (screen.app.cell(x, y).bg === LIGHT.focusBg) return (lines[y] ?? "").slice(x);
      }
    }
    throw new Error("the frame has no cursor row");
  };
  const expectRow = (name: string, found: (row: string) => boolean): void => {
    expect(screen.text()).toContain("commit bbbbbbb");
    const row = cursorAt();
    if (!found(row)) throw new Error(`expected the cursor on ${name}, got ${JSON.stringify(row)}`);
  };
  const onText = (text: string) => (row: string): boolean => row.includes(text);
  const onMore = (row: string): boolean => /… \d+ more lines · m/.test(row);
  const onBlank = (row: string): boolean => row.replace(/[│┃\s]/gu, "") === "";
  const walkTo = (found: (row: string) => boolean): void => {
    screen.app.press("g");
    screen.app.press("g");
    for (let step = 0; step < 120; step += 1) {
      if (found(cursorAt())) return;
      screen.app.press("j");
    }
    throw new Error(`no row matched; ended at ${JSON.stringify(cursorAt())}`);
  };

  expect(screen.text()).toMatch(/… \d+ more lines · m/);
  // A message row the cut still shows keeps its line.
  walkTo(onText("message line 2"));
  screen.app.press("m");
  expect(screen.text()).not.toContain("more lines · m");
  expectRow("message line 2 after m shows all", onText("message line 2"));
  screen.app.press("m");
  expect(screen.text()).toMatch(/… \d+ more lines · m/);
  expectRow("message line 2 after m cuts", onText("message line 2"));

  // A message row the cut hides goes to the `… more` row, and back to the first line it hid.
  screen.app.press("m");
  walkTo(onText("message line 40"));
  screen.app.press("m");
  expectRow("more row after cutting a hidden message line", onMore);
  const hidden = Number(/… (\d+) more lines · m/.exec(cursorAt())?.[1]);
  expect(hidden).toBeGreaterThan(0);
  screen.app.press("m");
  expectRow(`first hidden message line ${41 - hidden}`, onText(`message line ${41 - hidden}`));

  // The author, totals and blank rows stay on themselves through both toggles and a resize.
  walkTo(onText("grace · "));
  screen.app.press("m");
  expectRow("meta after m cuts", onText("grace · 2m ago · #7 Fix the thing"));
  screen.app.press("m");
  expectRow("meta after m shows all", onText("grace · 2m ago · #7 Fix the thing"));
  screen.app.resize(150, 40);
  expectRow("meta after a resize", onText("grace · 2m ago · #7 Fix the thing"));
  screen.app.resize(150, 24);
  expectRow("meta after resizing back", onText("grace · 2m ago · #7 Fix the thing"));

  walkTo(onText("1 file · +1 −0"));
  screen.app.press("m");
  expectRow("totals after m cuts", onText("1 file · +1 −0"));
  screen.app.press("m");
  expectRow("totals after m shows all", onText("1 file · +1 −0"));

  walkTo(onText("1 file · +1 −0"));
  screen.app.press("j");
  expectRow("blank row", onBlank);
  screen.app.press("m");
  expectRow("blank after m cuts", onBlank);
  screen.app.press("m");
  expectRow("blank after m shows all", onBlank);

  // A Diff line stays on itself across both toggles.
  walkTo(onText("only in commit"));
  screen.app.press("m");
  expectRow("Diff line after m cuts", onText("only in commit"));
  screen.app.press("m");
  expectRow("Diff line after m shows all", onText("only in commit"));
});

test("m keeps loading… and a commit read's failure reason on the pane when the message fills it", async () => {
  const cache = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const sha = "b".repeat(40);
  const message = Array.from({ length: 40 }, (_, at) => `message line ${at + 1}`).join("\n");
  store.putCommitHistory("acme/busy", {
    sha: CODE_SHA,
    commits: [
      {
        oid: sha,
        abbreviatedOid: "bbbbbbb",
        headline: "Second subject",
        author: "grace",
        committedDate: "2026-11-30T23:58:00.000Z",
        url: `https://github.com/acme/busy/commit/${sha}`,
        message,
        pullRequest: null,
      },
    ],
    nextCursor: null,
  });
  const gate = deferred<GhResponse>();
  const screen = await openCode(
    branchTransport({
      requests: [],
      head: BRANCH_HEAD,
      readmes: { [CODE_SHA]: cache },
      trees: { [CODE_SHA]: rawTree(["README.md"]) },
      onRequest: (request) => (request.path.startsWith(`repos/acme/busy/commits/${sha}`) ? gate.promise : undefined),
    }),
    {
      columns: 240,
      rows: 12,
      store,
      cached: { head: BRANCH_HEAD, readme: cache, trees: { [CODE_SHA]: treeOf(["README.md"]) } },
    },
  );
  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("enter");
  const rightPaneLines = (): string[] => {
    const lines = screen.screen();
    const top = lines.find((line) => line.includes("commit bbbbbbb"));
    const x = top?.indexOf("┌") ?? 0;
    return lines.slice(3, -3).map((line) => line.slice(x));
  };
  const rightPaneLastRow = (): string => rightPaneLines().at(-1) ?? "";
  expect(screen.text()).toContain("commit bbbbbbb");
  screen.app.press("m");
  expect(screen.text()).toContain("commit bbbbbbb");
  expect(screen.screen().at(-1)).toContain("m cut");
  expect(screen.text()).not.toContain("more lines · m");
  expect(rightPaneLastRow()).toContain("loading…");

  gate.resolve(jsonAnswer({ message: "commit boom" }, 500));
  const failed = (await screen.tick()).join("\n");
  expect(failed).toContain("commit bbbbbbb");
  expect(rightPaneLastRow()).toContain("could not load commit:");
  expect(rightPaneLastRow()).toContain("commit boom");
  expect(screen.screen().at(-1)).toContain("m cut");
  screen.app.press("m");
  expect(rightPaneLines().join("\n")).toContain("commit boom");
  screen.app.press("m");
  expect(rightPaneLastRow()).toContain("could not load commit:");
  expect(rightPaneLastRow()).toContain("commit boom");
});

test("an open commit's section as tall as the pane keeps loading… on its last row", async () => {
  const cache = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const sha = "b".repeat(40);
  const message = Array.from({ length: 5 }, (_, at) => `message line ${at + 1}`).join("\n");
  store.putCommitHistory("acme/busy", {
    sha: CODE_SHA,
    commits: [
      {
        oid: sha,
        abbreviatedOid: "bbbbbbb",
        headline: "Second subject",
        author: "grace",
        committedDate: "2026-11-30T23:58:00.000Z",
        url: `https://github.com/acme/busy/commit/${sha}`,
        message,
        pullRequest: null,
      },
    ],
    nextCursor: null,
  });
  const gate = deferred<GhResponse>();
  const screen = await openCode(
    branchTransport({
      requests: [],
      head: BRANCH_HEAD,
      readmes: { [CODE_SHA]: cache },
      trees: { [CODE_SHA]: rawTree(["README.md"]) },
      onRequest: (request) => (request.path.startsWith(`repos/acme/busy/commits/${sha}`) ? gate.promise : undefined),
    }),
    {
      columns: 240,
      rows: 12,
      store,
      cached: { head: BRANCH_HEAD, readme: cache, trees: { [CODE_SHA]: treeOf(["README.md"]) } },
    },
  );
  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("enter");
  screen.app.press("m");
  const lines = screen.screen();
  const top = lines.find((line) => line.includes("commit bbbbbbb"));
  const x = top?.indexOf("┌") ?? 0;
  const rightPaneLastRow = lines.slice(3, -3).map((line) => line.slice(x)).at(-1) ?? "";
  expect(lines.join("\n")).toContain("message line 5");
  expect(rightPaneLastRow).toContain("loading…");
  gate.resolve(jsonAnswer({ message: "commit boom" }, 500));
  await screen.tick();
});

test("L opens the open commit's pull request from any pane and keeps the commit as it was", async () => {
  const cache = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const withPR = "b".repeat(40);
  const plain = "a".repeat(40);
  const message = Array.from({ length: 30 }, (_, at) => `message line ${at + 1}`).join("\n");
  const base = { abbreviatedOid: "bbbbbbb", author: "grace", committedDate: "2026-11-30T23:58:00.000Z" };
  store.putCommitHistory("acme/busy", {
    sha: CODE_SHA,
    commits: [
      { ...base, oid: withPR, headline: "Second subject", url: `https://github.com/acme/busy/commit/${withPR}`, message, pullRequest: { number: 7, title: "Fix the thing" } },
      { ...base, oid: plain, abbreviatedOid: "aaaaaaa", headline: "Plain subject", url: `https://github.com/acme/busy/commit/${plain}`, message: "Plain subject", pullRequest: null },
    ],
    nextCursor: null,
  });
  for (const sha of [withPR, plain]) {
    store.putCommitFiles("acme/busy", sha, {
      files: [{ path: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" }],
      parent: null,
    });
  }
  const screen = await openCode(branchTransport({ requests: [], head: BRANCH_HEAD, readmes: { [CODE_SHA]: cache }, trees: { [CODE_SHA]: rawTree(["README.md"]) } }), {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cache, trees: { [CODE_SHA]: treeOf(["README.md"]) } },
  });
  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("enter");
  expect(screen.text()).toContain("commit bbbbbbb");
  expect(screen.screen().at(-1)).toContain("m all");
  expect(screen.screen().at(-1)).toContain("L #7");
  screen.app.press("m");
  expect(screen.text()).not.toContain("more lines · m");
  expect(screen.screen().at(-1)).toContain("m cut");

  for (const focus of [[], ["g", "d"], ["g", "f"]]) {
    for (const key of focus) screen.app.press(key);
    screen.text();
    expect(screen.screen().at(-1)).toContain("L #7");
    expect(screen.screen().at(-1)).toContain("m cut");
    screen.app.press("L");
    expect(trail(screen)).toContain("acme/busy › #7");
    screen.app.press("escape");
    expect(trail(screen)).not.toContain("acme/busy › #7");
    expect(screen.text()).toContain("commit bbbbbbb");
    expect(screen.text()).not.toContain("more lines · m");
  }

  screen.app.press("escape");
  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).toContain("commit aaaaaaa");
  expect(screen.screen().at(-1)).not.toContain("L #");
  expect(screen.screen().at(-1)).not.toMatch(/m (all|cut)/);
  const before = screen.text();
  screen.app.press("L");
  expect(screen.text()).toBe(before);
});

test("a commit's section shows one-line, empty and 500-line messages, with no author", async () => {
  const cache = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree = treeOf(["README.md"]);
  const openSection = async (message: string, author: string | null, pullRequest: { number: number; title: string } | null) => {
    const store = openStore(":memory:", fakeClock());
    store.track("acme/busy");
    const sha = "b".repeat(40);
    store.putCommitHistory("acme/busy", {
      sha: CODE_SHA,
      commits: [{ oid: sha, abbreviatedOid: "bbbbbbb", headline: "Second subject", author, committedDate: "2026-11-30T23:58:00.000Z", url: `https://github.com/acme/busy/commit/${sha}`, message, pullRequest }],
      nextCursor: null,
    });
    store.putCommitFiles("acme/busy", sha, {
      files: [{ path: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" }],
      parent: null,
    });
    const screen = await openCode(branchTransport({ requests: [], head: BRANCH_HEAD, readmes: { [CODE_SHA]: cache }, trees: { [CODE_SHA]: rawTree(["README.md"]) } }), {
      columns: 80,
      rows: 24,
      store,
      cached: { head: BRANCH_HEAD, readme: cache, trees: { [CODE_SHA]: tree } },
    });
    screen.app.press("g");
    screen.app.press("h");
    screen.app.press("enter");
    return screen;
  };

  const oneLine = await openSection("Ship it 🚀 漢字", null, { number: 7, title: "Fix the thing" });
  const oneText = oneLine.text();
  expect(oneText).toContain("Ship it 🚀 漢字");
  expect(oneText).toContain("2m ago · #7 Fix the thing");
  expect(oneText).toContain("1 file · +1 −0");
  expect(oneText).not.toMatch(/more lines · m/);
  expect(oneLine.screen().at(-1)).toContain("L #7");
  expect(oneLine.screen().at(-1)).not.toMatch(/m (all|cut)/);
  const oneBefore = oneLine.text();
  oneLine.app.press("m");
  expect(oneLine.text()).toBe(oneBefore);

  const empty = await openSection("", "grace", null);
  const emptyText = empty.text();
  expect(emptyText).toContain("grace · 2m ago");
  expect(emptyText).toContain("1 file · +1 −0");
  expect(emptyText).not.toContain("undefined");
  expect(emptyText).not.toContain("null");
  expect(emptyText).not.toMatch(/more lines · m/);
  expect(empty.screen().at(-1)).not.toMatch(/L #|m (all|cut)/);

  const lines = Array.from({ length: 500 }, (_, at) => (at === 0 ? "漢字 😀 first" : `line ${at + 1}`)).join("\n");
  const long = await openSection(lines, null, { number: 7, title: "Fix the thing" });
  expect(long.text()).toMatch(/… \d+ more lines · m/);
  expect(long.text()).toContain("2m ago · #7 Fix the thing");
  expect(long.text()).not.toContain("line 500");
  long.app.press("m");
  expect(long.text()).toContain("漢字 😀 first");
  long.app.press("g");
  long.app.press("d");
  long.app.press("G");
  expect(long.text()).toContain("line 500");
  long.app.press("g");
  long.app.press("g");
  expect(long.text()).toContain("漢字 😀 first");
});

test("a commit's section draws from 20 to 170 columns and 3 to 42 rows", async () => {
  const cache = readmeOf("# Cached README\n\nCached body.", "README.md");
  const message = `first line\n\n漢字 😀 wrapped words ${Array.from({ length: 40 }, () => "word").join(" ")}`;
  for (const columns of [20, 40, 80, 170]) {
    for (const rows of [3, 8, 24, 42]) {
      const store = openStore(":memory:", fakeClock());
      store.track("acme/busy");
      const sha = "b".repeat(40);
      store.putCommitHistory("acme/busy", {
        sha: CODE_SHA,
        commits: [{ oid: sha, abbreviatedOid: "bbbbbbb", headline: "Second subject", author: "grace", committedDate: "2026-11-30T23:58:00.000Z", url: `https://github.com/acme/busy/commit/${sha}`, message, pullRequest: null }],
        nextCursor: null,
      });
      store.putCommitFiles("acme/busy", sha, {
        files: [{ path: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" }],
        parent: null,
      });
      const screen = await openCode(branchTransport({ requests: [], head: BRANCH_HEAD, readmes: { [CODE_SHA]: cache }, trees: { [CODE_SHA]: rawTree(["README.md"]) } }), {
        columns,
        rows,
        store,
        cached: { head: BRANCH_HEAD, readme: cache, trees: { [CODE_SHA]: treeOf(["README.md"]) } },
      });
      screen.app.press("g");
      screen.app.press("h");
      screen.app.press("enter");
      // At 20 columns the left column has always taken the width: hide it to give the commit's
      // section the narrow pane.
      if (columns === 20) {
        screen.app.press("F");
        screen.app.press("H");
      }
      const drawn = screen.screen();
      expect(drawn.length).toBe(rows);
      const text = drawn.join("\n");
      expect(text).not.toContain("undefined");
      expect(text).not.toContain("null");
      if (rows >= 24) {
        expect(text).toContain("first line");
        expect(text).toContain("漢字 😀");
        expect(text).toContain("grace · 2m ago");
        expect(text).toContain("1 file · +1 −0");
      }
      const before = screen.text();
      screen.app.press("m");
      screen.app.press("m");
      expect(screen.text()).toBe(before);
    }
  }
});

test("a commit's section draws control characters as text and links the commit, never a file", async () => {
  const cache = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const sha = "b".repeat(40);
  const patch = "@@ -1,30 +1,30 @@\n" + Array.from({ length: 30 }, (_, at) => `+line ${at + 1}`).join("\n");
  const commits = [
    {
      oid: sha,
      abbreviatedOid: "bbbbbbb",
      headline: "Subject",
      author: "grace",
      committedDate: "2026-11-30T23:58:00.000Z",
      url: `https://github.com/acme/busy/commit/${sha}`,
      message: "red \u001b[31malert\u0007\n\nsecond line",
      pullRequest: { number: 7, title: "Fix the thing" },
    },
  ];
  store.putCommitHistory("acme/busy", { sha: CODE_SHA, commits, nextCursor: null });
  store.putCommitFiles("acme/busy", sha, {
    files: [{ path: "changed.ts", additions: 30, deletions: 0, patch }],
    parent: null,
  });
  const screen = await openCode(branchTransport({ requests: [], head: BRANCH_HEAD, readmes: { [CODE_SHA]: cache }, trees: { [CODE_SHA]: rawTree(["README.md"]) } }), {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cache, trees: { [CODE_SHA]: treeOf(["README.md"]) } },
  });
  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("enter");
  const shown = screen.text();
  expect(shown).not.toContain("\u001b");
  expect(shown).not.toContain("\u0007");
  expect(shown).toContain("red ␛[31malert␇");

  // gg returns to the section's top after the patch's last row; space folds nothing there, and o/y
  // name the commit's page, not a file.
  screen.app.press("g");
  screen.app.press("d");
  screen.app.press("G");
  screen.app.press("g");
  screen.app.press("g");
  expect(screen.text()).toContain("red ␛[31malert␇");
  const top = screen.text();
  screen.app.press("space");
  expect(screen.text()).toBe(top);
  const commitUrl = `https://github.com/acme/busy/commit/${sha}`;
  const blobUrl = `https://github.com/acme/busy/blob/${sha}/changed.ts`;
  screen.app.press("o");
  screen.app.press("y");
  expect(screen.opened).toEqual([commitUrl]);
  expect(screen.app.copied()).toEqual([commitUrl]);

  // `]` and `}` jump from the section to the first file and its hunk; in Files they move the patch
  // too, and enter opens the file at its header in the patch.
  screen.app.press("]");
  screen.app.press("o");
  expect(screen.opened).toEqual([commitUrl, blobUrl]);
  screen.app.press("g");
  screen.app.press("g");
  screen.app.press("}");
  screen.app.press("j");
  screen.app.press("o");
  expect(screen.opened).toEqual([commitUrl, blobUrl, `${blobUrl}#L1`]);
  screen.app.press("g");
  screen.app.press("d");
  screen.app.press("g");
  screen.app.press("g");
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("]");
  screen.app.press("o");
  expect(screen.opened).toEqual([commitUrl, blobUrl, `${blobUrl}#L1`, blobUrl]);
  screen.app.press("enter");
  screen.app.press("j");
  screen.app.press("j");
  screen.app.press("o");
  expect(screen.opened).toEqual([commitUrl, blobUrl, `${blobUrl}#L1`, blobUrl, `${blobUrl}#L1`]);
  screen.app.press("g");
  screen.app.press("d");
  screen.app.press("g");
  screen.app.press("g");
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("}");
  screen.app.press("g");
  screen.app.press("d");
  screen.app.press("j");
  screen.app.press("o");
  expect(screen.opened).toEqual([commitUrl, blobUrl, `${blobUrl}#L1`, blobUrl, `${blobUrl}#L1`, `${blobUrl}#L1`]);
});

test("Debug records a commit's section rows and its m and L footer keys", async () => {
  const cache = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const sha = "b".repeat(40);
  const message = Array.from({ length: 30 }, (_, at) => `message line ${at + 1}`).join("\n");
  store.putCommitHistory("acme/busy", {
    sha: CODE_SHA,
    commits: [{ oid: sha, abbreviatedOid: "bbbbbbb", headline: "Second subject", author: "grace", committedDate: "2026-11-30T23:58:00.000Z", url: `https://github.com/acme/busy/commit/${sha}`, message, pullRequest: { number: 7, title: "Fix the thing" } }],
    nextCursor: null,
  });
  store.putCommitFiles("acme/busy", sha, {
    files: [{ path: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" }],
    parent: null,
  });
  const screen = await openCode(branchTransport({ requests: [], head: BRANCH_HEAD, readmes: { [CODE_SHA]: cache }, trees: { [CODE_SHA]: rawTree(["README.md"]) } }), {
    columns: 120,
    rows: 24,
    debug: true,
    store,
    cached: { head: BRANCH_HEAD, readme: cache, trees: { [CODE_SHA]: treeOf(["README.md"]) } },
  });
  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("enter");
  const comment = await debugComment(screen, "the commit's section rows are missing from the patch");
  const rows = JSON.stringify(paneOf(comment, "patch")["rows"]);
  expect(rows).toContain("message line 1");
  expect(rows).toContain("grace · 2m ago · #7 Fix the thing");
  expect(rows).toContain("1 file · +1 −0");
  expect(String(paneOf(comment, "foot")["keys"]).split(" ")).toEqual(expect.arrayContaining(["m", "L"]));
});

test("Code says a commit read failed, retries it on R, and backs off on a rate limit", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const second = "b".repeat(40);
  const first = "c".repeat(40);
  const commits = [
    { oid: second, abbreviatedOid: "bbbbbbb", headline: "Second subject", author: "grace", committedDate: "2026-11-30T23:00:00.000Z", url: `https://github.com/acme/busy/commit/${second}`, message: "Second subject", pullRequest: null },
    { oid: first, abbreviatedOid: "ccccccc", headline: "First subject", author: "ada", committedDate: "2026-11-30T22:00:00.000Z", url: `https://github.com/acme/busy/commit/${first}`, message: "First subject", pullRequest: null },
  ];
  store.putCommitHistory("acme/busy", { sha: CODE_SHA, commits, nextCursor: null });
  let mode: "fail" | "limit" | "ok" = "fail";
  let commitCalls = 0;
  const errors: RateLimited[] = [];
  const transport = branchTransport({
    requests: [],
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    trees: { [CODE_SHA]: rawTree(["README.md"]) },
    onRequest: (request) => {
      const sha = /^repos\/acme\/busy\/commits\/([^?]+)/.exec(request.path)?.[1];
      if (sha !== second && sha !== first) return undefined;
      commitCalls += 1;
      if (mode === "fail") return jsonAnswer({ message: "commit boom" }, 500);
      if (mode === "limit") return jsonAnswer({ message: "API rate limit exceeded" }, 429, { "retry-after": "60" });
      return jsonAnswer({
        sha,
        files: [{ filename: sha === second ? "src/commit-only.ts" : "src/first-only.ts", additions: 1, deletions: 0, patch: `@@ -1,1 +1,1 @@\n+only in ${sha === second ? "second" : "first"}` }],
        parents: [],
      });
    },
  });
  const screen = await openCode(transport, {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: treeOf(["README.md"]) } },
    onBackOff: (error) => errors.push(error),
  });

  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("enter");
  expect(screen.text()).toContain("loading…");
  const failed = (await screen.tick()).join("\n");
  expect(failed).toContain("Second subject");
  expect(failed).toContain("grace · ");
  expect(failed).toContain("could not load commit:");
  expect(failed).not.toContain("1 file");
  expect(failed).toContain("commit boom");
  expect(commitCalls).toBe(1);
  expect(screen.store.getCommitFiles("acme/busy", second)).toBeNull();

  mode = "ok";
  screen.app.press("R");
  const retried = (await screen.tick()).join("\n");
  expect(retried).toContain("commit bbbbbbb");
  expect(retried).toContain("only in second");
  expect(retried).not.toContain("could not load commit:");
  expect(commitCalls).toBe(2);

  // Another commit meets a rate limit: the poller backs off, and R starts no read until it clears.
  mode = "limit";
  screen.app.press("j");
  screen.app.press("enter");
  const limited = (await screen.tick()).join("\n");
  expect(limited).toContain("could not load commit:");
  expect(commitCalls).toBe(3);
  expect(errors).toHaveLength(1);
  expect(errors[0]).toBeInstanceOf(RateLimited);
  screen.app.press("R");
  await screen.tick();
  expect(commitCalls).toBe(3);
  mode = "ok";
  screen.clock.advance(60_000);
  screen.app.press("R");
  const afterLimit = (await screen.tick()).join("\n");
  expect(commitCalls).toBe(4);
  expect(afterLimit).toContain("only in first");
  expect(afterLimit).not.toContain("could not load commit:");
});

test("with a commit open, o and y use the Diff line, or the commit when the Diff has none", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const first = "a".repeat(40);
  const second = "b".repeat(40);
  const commits = [
    { oid: first, abbreviatedOid: "aaaaaaa", headline: "First subject", author: "ada", committedDate: "2026-11-30T22:00:00.000Z", url: `https://github.com/acme/busy/commit/${first}`, message: "First subject", pullRequest: null },
    { oid: second, abbreviatedOid: "bbbbbbb", headline: "Second subject", author: "grace", committedDate: "2026-11-30T23:00:00.000Z", url: `https://github.com/acme/busy/commit/${second}`, message: "Second subject", pullRequest: null },
  ];
  store.putCommitHistory("acme/busy", { sha: CODE_SHA, commits, nextCursor: null });
  store.putCommitFiles("acme/busy", second, {
    parent: null,
    files: [{ path: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,2 +1,3 @@\n context\n+line" }],
  });
  const screen = await openCode(NO_COMMITS, {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: treeOf(["README.md"]) } },
  });

  // From History the row's commit is used, even while it is the open one.
  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).toContain("commit bbbbbbb");
  screen.app.press("k");
  screen.app.press("o");
  screen.app.press("y");
  expect(screen.opened).toEqual([`https://github.com/acme/busy/commit/${first}`]);
  expect(screen.app.copied()).toEqual([`https://github.com/acme/busy/commit/${first}`]);

  // On the section's rows they name the open commit's page, not a file.
  const commitUrl = `https://github.com/acme/busy/commit/${second}`;
  screen.app.press("g");
  screen.app.press("d");
  screen.app.press("o");
  screen.app.press("y");
  expect(screen.opened).toEqual([`https://github.com/acme/busy/commit/${first}`, commitUrl]);
  expect(screen.app.copied()).toEqual([`https://github.com/acme/busy/commit/${first}`, commitUrl]);

  // On a line of the Diff they name the file at that line.
  screen.app.press("]");
  screen.app.press("o");
  screen.app.press("y");
  const fileUrl = `https://github.com/acme/busy/blob/${second}/src/commit-only.ts`;
  expect(screen.opened).toEqual([`https://github.com/acme/busy/commit/${first}`, commitUrl, fileUrl]);
  expect(screen.app.copied()).toEqual([`https://github.com/acme/busy/commit/${first}`, commitUrl, fileUrl]);

  // From the commit's Files pane too, o and y name the Diff's line.
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("o");
  screen.app.press("y");
  expect(screen.opened).toEqual([`https://github.com/acme/busy/commit/${first}`, commitUrl, fileUrl, fileUrl]);
  expect(screen.app.copied()).toEqual([`https://github.com/acme/busy/commit/${first}`, commitUrl, fileUrl, fileUrl]);
  expect(screen.opened).not.toContain(cachedReadme.htmlUrl);
  expect(screen.app.copied()).not.toContain(cachedReadme.htmlUrl);

  // Help names both: the Diff's file, and the commit when there is none.
  screen.app.resize(240, 60);
  screen.app.press("?");
  const help = screen.text();
  expect(help).toContain("open the Diff's file, or the commit when there is none, on GitHub");
  expect(help).toContain("copy the link to the Diff's file, or the commit when there is none");
  expect(help).toContain("open / copy the Diff's file, or the commit when there is none, on GitHub");
});

test("with a commit open, o and y use the commit while it loads, fails, or is empty", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const sha = "b".repeat(40);
  const commitUrl = `https://github.com/acme/busy/commit/${sha}`;
  store.putCommitHistory("acme/busy", {
    sha: CODE_SHA,
    nextCursor: null,
    commits: [{ oid: sha, abbreviatedOid: "bbbbbbb", headline: "Second subject", author: "grace", committedDate: "2026-11-30T23:00:00.000Z", url: commitUrl, message: "Second subject", pullRequest: null }],
  });
  let mode: "fail" | "ok" = "fail";
  const transport = branchTransport({
    requests: [],
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: cachedReadme },
    trees: { [CODE_SHA]: rawTree(["README.md"]) },
    onRequest: (request) => {
      if (!request.path.startsWith(`repos/acme/busy/commits/${sha}`)) return undefined;
      if (mode === "fail") return jsonAnswer({ message: "commit boom" }, 500);
      return jsonAnswer({ sha, files: [], parents: [] });
    },
  });
  const screen = await openCode(transport, {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: treeOf(["README.md"]) } },
  });

  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("enter");
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("o");
  screen.app.press("y");
  expect(screen.opened).toEqual([commitUrl]);
  expect(screen.app.copied()).toEqual([commitUrl]);
  screen.app.press("g");
  screen.app.press("d");
  expect(screen.text()).toContain("loading…");
  screen.app.press("o");
  screen.app.press("y");
  expect(screen.opened).toEqual([commitUrl, commitUrl]);
  expect(screen.app.copied()).toEqual([commitUrl, commitUrl]);

  const failed = (await screen.tick()).join("\n");
  expect(failed).toContain("could not load commit:");
  screen.app.press("o");
  screen.app.press("y");
  expect(screen.opened).toEqual([commitUrl, commitUrl, commitUrl]);
  expect(screen.app.copied()).toEqual([commitUrl, commitUrl, commitUrl]);

  mode = "ok";
  screen.app.press("R");
  const landed = (await screen.tick()).join("\n");
  expect(landed).toContain("commit bbbbbbb");
  expect(landed).not.toContain("could not load commit:");
  screen.app.press("o");
  screen.app.press("y");
  expect(screen.opened).toEqual([commitUrl, commitUrl, commitUrl, commitUrl]);
  expect(screen.app.copied()).toEqual([commitUrl, commitUrl, commitUrl, commitUrl]);
  expect(screen.opened).not.toContain(cachedReadme.htmlUrl);
  expect(screen.app.copied()).not.toContain(cachedReadme.htmlUrl);
});

test("a commit's Files title keeps its F key hint bold", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const sha = "b".repeat(40);
  store.putCommitHistory("acme/busy", {
    sha: CODE_SHA,
    nextCursor: null,
    commits: [{ oid: sha, abbreviatedOid: "bbbbbbb", headline: "Second subject", author: "grace", committedDate: "2026-11-30T23:00:00.000Z", url: `https://github.com/acme/busy/commit/${sha}`, message: "Second subject", pullRequest: null }],
  });
  store.putCommitFiles("acme/busy", sha, {
    parent: null,
    files: [{ path: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,2 @@\n+line" }],
  });
  const screen = await openCode(NO_COMMITS, {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: treeOf(["README.md"]) } },
  });

  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("enter");
  const row = screen.screen().findIndex((line) => line.includes("F Files"));
  const column = (screen.screen()[row] ?? "").indexOf("F");
  expect(screen.app.cell(column, row).bold).toBe(true);
  expect(screen.app.cell(column + 2, row).bold).toBe(false);
});

test("a commit's ? help is the Diff's without the keys Code does not answer", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const sha = "b".repeat(40);
  store.putCommitHistory("acme/busy", {
    sha: CODE_SHA,
    nextCursor: null,
    commits: [{ oid: sha, abbreviatedOid: "bbbbbbb", headline: "Second subject", author: "grace", committedDate: "2026-11-30T23:00:00.000Z", url: `https://github.com/acme/busy/commit/${sha}`, message: "Second subject", pullRequest: null }],
  });
  store.putCommitFiles("acme/busy", sha, {
    parent: null,
    files: [{ path: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,2 @@\n+line" }],
  });
  const screen = await openCode(NO_COMMITS, {
    columns: 240,
    rows: 60,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: treeOf(["README.md"]) } },
  });

  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("enter");
  screen.app.press("g");
  screen.app.press("d");
  screen.app.press("?");
  const help = screen.text();
  for (const words of [
    "next / previous file",
    "next / previous hunk",
    "scroll so the cursor's row is centred, at the bottom, or at the top of the pane",
    "fold/unfold a folder or a file in the tree, or the file under the patch's cursor",
    "Split / Stacked (remembered)",
    "wrap on/off (remembered)",
    "open / copy the Diff's file, or the commit when there is none, on GitHub",
    "folder: unfold it; file: jump to its patch, focus the diff",
    "file: jump to its patch",
    "open folder: close it; a closed one or a file: go to the folder that holds it",
    "scroll sideways (nothing to scroll when wrapping)",
    "back to the first column",
  ]) expect(help).toContain(words);
  for (const words of [
    "show all of the pull request's changes",
    "next / previous Note or GitHub Comment",
    "select the cursor's line, to write a Note",
    "write a Note on the selection",
    "Note's box",
    "reply to the Note",
    "edit the Note",
    "delete the Note",
    "resolve the Note",
  ]) expect(help).not.toContain(words);
});

test("Code closes a commit on esc, gr and a tab switch, and keeps its History row banded", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const sha = "b".repeat(40);
  const commits = [
    { oid: sha, abbreviatedOid: "bbbbbbb", headline: "Second subject", author: "grace", committedDate: "2026-11-30T23:00:00.000Z", url: `https://github.com/acme/busy/commit/${sha}`, message: "Second subject", pullRequest: null },
  ];
  store.putCommitHistory("acme/busy", { sha: CODE_SHA, commits, nextCursor: null });
  store.putCommitFiles("acme/busy", sha, {
    files: [{ path: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" }],
    parent: null,
  });
  store.putBlobContents("acme/busy", "app-sha", { kind: "text", text: "app file\n" });
  const tree = fileTree([{ path: "app.ts", kind: "file", sha: "app-sha", size: 9 }]);
  const screen = await openCode(branchTransport({ requests: [], head: BRANCH_HEAD, readmes: { [CODE_SHA]: cachedReadme }, trees: { [CODE_SHA]: rawTree(["README.md"]) } }), {
    columns: 150,
    rows: 24,
    debug: true,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });

  // An open file closes when a commit opens.
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  expect(screen.text()).toContain("app file");
  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("enter");
  expect(screen.text()).toContain("only in commit");
  expect(screen.text()).not.toContain("app file");

  // While History has the keys the row sits on the focus band; in the Diff it keeps a mark band.
  const lines = screen.screen();
  const row = lines.findIndex((line) => line.includes("bbbbbbb  Second subject"));
  expect(screen.app.cell(2, row).bg).toBe(LIGHT.focusBg);
  screen.app.press("g");
  screen.app.press("d");
  const banded = screen.screen();
  const markedRow = banded.findIndex((line) => line.includes("bbbbbbb  Second subject"));
  expect(screen.app.cell(2, markedRow).bg).toBe(LIGHT.markBg);
  expect(banded.join("\n")).toContain("only in commit");

  // `a` does nothing on a commit Diff and is listed nowhere.
  screen.app.press("a");
  expect(screen.text()).toContain("only in commit");
  screen.app.press("?");
  const commitHelp = screen.text();
  expect((commitHelp.match(/close the commit and show the README/g) ?? []).length).toBe(1);
  screen.app.press("escape");
  expect(screen.screen().at(-1) ?? "").not.toContain("all changes");

  screen.app.press("escape");
  expect(screen.text()).toContain("Cached body.");
  expect(screen.text()).not.toContain("only in commit");
  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("enter");
  expect(screen.text()).toContain("only in commit");
  screen.app.press("g");
  screen.app.press("r");
  expect(screen.text()).toContain("Cached body.");

  // Going to PRs or Issues and back keeps the open commit and its place in History.
  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("enter");
  expect(screen.text()).toContain("only in commit");
  screen.app.press("2");
  screen.app.press("1");
  expect(screen.text()).toContain("only in commit");
  expect(screen.text()).not.toContain("Cached body.");
  const keptLines = screen.screen();
  const keptRow = keptLines.findIndex((line) => line.includes("bbbbbbb  Second subject"));
  expect(screen.app.cell(2, keptRow).bg).toBe(LIGHT.focusBg);
});

test("a commit's footer keeps gr readme first and enter diff in History at 126 columns", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const sha = "b".repeat(40);
  const commits = [
    { oid: sha, abbreviatedOid: "bbbbbbb", headline: "Second subject", author: "grace", committedDate: "2026-11-30T23:00:00.000Z", url: `https://github.com/acme/busy/commit/${sha}`, message: "Second subject", pullRequest: null },
  ];
  store.putCommitHistory("acme/busy", { sha: CODE_SHA, commits, nextCursor: null });
  store.putCommitFiles("acme/busy", sha, {
    files: [{ path: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+only in commit" }],
    parent: null,
  });
  const tree = fileTree([{ path: "app.ts", kind: "file", sha: "app-sha", size: 9 }]);
  const screen = await openCode(branchTransport({ requests: [], head: BRANCH_HEAD, readmes: { [CODE_SHA]: cachedReadme }, trees: { [CODE_SHA]: rawTree(["README.md"]) } }), {
    columns: 126,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });

  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("enter");
  expect(screen.text()).toContain("only in commit");
  const historyParts = (screen.screen().at(-1) ?? "").split(" · ");
  expect(historyParts[0]).toBe("gr readme");
  expect(historyParts[1]).toBe("enter diff");
  expect(historyParts).not.toContain("a all changes");
  expect(screen.screen().at(-1)).not.toMatch(/L #|m (all|cut)/);

  // In Files and in the Diff, gr readme stays first.
  screen.app.press("g");
  screen.app.press("f");
  const filesParts = (screen.screen().at(-1) ?? "").split(" · ");
  expect(filesParts[0]).toBe("gr readme");
  expect(filesParts).not.toContain("a all changes");
  screen.app.press("g");
  screen.app.press("d");
  const diffParts = (screen.screen().at(-1) ?? "").split(" · ");
  expect(diffParts[0]).toBe("gr readme");
  expect(diffParts).not.toContain("a all changes");
});

test("History takes the keys on gh, uses its commit's links, and closes a file from there", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const first = "a".repeat(40);
  const second = "b".repeat(40);
  const commits = [
    { oid: first, abbreviatedOid: "aaaaaaa", headline: "First subject", author: "ada", committedDate: "2026-11-30T22:00:00.000Z", url: `https://github.com/acme/busy/commit/${first}`, message: "First subject", pullRequest: null },
    { oid: second, abbreviatedOid: "bbbbbbb", headline: "Second subject", author: "grace", committedDate: "2026-11-30T23:00:00.000Z", url: `https://github.com/acme/busy/commit/${second}`, message: "Second subject", pullRequest: null },
  ];
  store.putCommitHistory("acme/busy", { sha: CODE_SHA, commits, nextCursor: null });
  store.putBlobContents("acme/busy", "app-sha", { kind: "text", text: "app file\n" });
  const tree = fileTree([{ path: "app.ts", kind: "file", sha: "app-sha", size: 9 }]);
  const screen = await openCode(NO_COMMITS, {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });

  screen.app.press("g");
  screen.app.press("h");
  expect(screen.screen().at(-1) ?? "").toContain("j/k move · d/u page · gg/G ends · tab · H history · gh history");
  screen.app.press("j");
  screen.app.press("o");
  expect(screen.opened).toEqual([`https://github.com/acme/busy/commit/${second}`]);
  screen.app.press("y");
  expect(screen.app.copied()).toEqual([`https://github.com/acme/busy/commit/${second}`]);
  screen.app.press("?");
  expect(screen.text()).toContain("move in the History list");
  expect(screen.text()).toContain("Code, History focused");
  screen.app.press("escape");

  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  expect(screen.text()).toContain("app file");
  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("?");
  const historyFileHelp = screen.text();
  expect(historyFileHelp).toContain("move in the History list");
  expect(historyFileHelp).toContain("switch between History, Files and the file");
  expect(historyFileHelp).toContain("open the selected commit on GitHub");
  expect(historyFileHelp).toContain("close the open file, from either pane");
  screen.app.press("escape");
  screen.app.press("o");
  expect(screen.opened).toEqual([
    `https://github.com/acme/busy/commit/${second}`,
    `https://github.com/acme/busy/commit/${second}`,
  ]);
  screen.app.press("escape");
  expect(screen.text()).toContain("Cached body.");
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("enter");
  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("g");
  screen.app.press("r");
  expect(screen.text()).toContain("Cached body.");
});

test("Code's footer and help name the Files keys only where they work, at every width", async () => {
  const cachedReadme = readmeOf(`# Cached README\n\n\`\`\`\n${"x".repeat(200)}\n\`\`\`\n`, "README.md");
  const tree = treeOf(["docs/", "docs/guide.md", "src/", "src/app.ts", "README.md"]);
  const store = openStore(":memory:", fakeClock());
  const screen = await openCode(NO_COMMITS, {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  const footer = (): string => screen.screen().at(-1) ?? "";
  const help = (): string => {
    screen.app.press("?");
    const words = screen.text();
    screen.app.press("escape");
    return words;
  };

  // On the README the footer and `?` offer the wide column keys, not the Files tree's own keys.
  expect(footer()).toContain("tab · H history · F files · gf files · go/gd · < > =");
  for (const words of ["space fold", "l unfold", "h climb"]) expect(footer()).not.toContain(words);
  const readmeHelp = help();
  expect(readmeHelp).toContain("Keys on the Repository view");
  for (const words of [
    "show or hide the History pane",
    "focus the History list",
    "show or hide the Files pane",
    "focus the Files tree",
    "focus the README",
    "switch between History, Files and the README",
    "narrow, widen or reset the left column",
    "in Files, open a file, or focus the open one",
  ]) {
    expect(readmeHelp).toContain(words);
  }
  for (const words of ["fold or unfold the folder", "unfold the folder", "close an open folder"]) {
    expect(readmeHelp).not.toContain(words);
  }

  // With the keys in the Files tree the footer and `?` switch to its keys and drop the README's wrap.
  screen.app.press("g");
  screen.app.press("f");
  expect(footer()).toContain("j/k move · space fold · l unfold · h climb · tab · H history · F files · gf files · go/gd · < > =");
  expect(footer()).not.toContain("w wrap");
  const filesHelp = help();
  for (const words of ["move in the tree", "fold or unfold the folder", "unfold the folder", "close an open folder"]) {
    expect(filesHelp).toContain(words);
  }

  // Hidden to the rail: F, gf and go/gd still work; tab, the width and the tree's keys do not.
  screen.app.press("F");
  expect(footer()).toContain("tab · H history · F files · gf files · go/gd");
  screen.app.press("H");
  expect(footer()).toContain("H history · F files · gf files · go/gd");
  for (const words of ["tab", "< > =", "space fold", "j/k move"]) expect(footer()).not.toContain(words);
  const railHelp = help();
  expect(railHelp).toContain("show or hide the Files pane");
  expect(railHelp).not.toContain("switch between History, Files and the README");
  expect(railHelp).not.toContain("fold or unfold the folder");

  // Resizing to 149 columns leaves the rail, its footer and its help as they are.
  screen.app.resize(149, 24);
  expect(footer()).toContain("H history · F files · gf files · go/gd");
  for (const words of [" tab", "< > =", "space fold", "j/k move"]) expect(footer()).not.toContain(words);
  const narrowHelp = help();
  expect(narrowHelp).toContain("show or hide the Files pane");
  expect(narrowHelp).not.toContain("switch between History, Files and the README");
  expect(narrowHelp).not.toContain("fold or unfold the folder");
});

test("an open file's footer keeps gr readme and ? help whole at every width, and ? lists the file keys", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  for (const columns of [30, 40, 62, 80, 126, 149, 150]) {
    const store = openStore(":memory:", fakeClock());
    store.track("acme/busy");
    store.putBlobContents("acme/busy", "app-sha", { kind: "text", text: "app file\n" });
    const tree = fileTree([{ path: "app.ts", kind: "file", sha: "app-sha", size: 9 }]);
    const screen = await openCode(NO_COMMITS, {
      columns,
      rows: 24,
      store,
      cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
    });
    screen.app.press("g");
    screen.app.press("f");
    screen.app.press("enter");
    for (const focusFiles of [false, true]) {
      if (focusFiles) {
        screen.app.press("g");
        screen.app.press("f");
      }
      const footer = screen.screen().at(-1) ?? "";
      const parts = footer.split(" · ");
      expect(parts).toContain("gr readme");
      expect(parts).toContain("? help");
      expect(parts).toContain("q back");
      if (columns === 126) expect(parts).toContain("H history");
    }
    if (columns === 150) {
      expect(screen.text()).toContain("app file");
      screen.app.press("g");
      screen.app.press("o");
      screen.app.press("?");
      const help = screen.text();
      for (const words of [
        "close the file and show the README",
        "close the open file, from either pane",
        "in Files, open a file, or focus the open one",
        "reload the branch and repository, retry the file",
        "scroll the file",
        "wrap the file's code, or cut it",
        "step the file's code sideways",
        "open the file on GitHub",
        "copy the file's link",
        "focus the file",
        "switch between History, Files and the file",
      ]) {
        expect(help).toContain(words);
      }
      for (const words of [
        "scroll the README",
        "wrap the README's code",
        "step the README's code",
        "open the README on GitHub",
        "copy the README's link",
        "focus the README",
        "switch between History, Files and the README",
      ]) {
        expect(help).not.toContain(words);
      }
      for (const key of ["gr", "esc", "enter l", "R"]) expect(help).toContain(key);
      screen.app.press("escape");
    }
  }
});

test("Code remembers hidden Files and the column width in a reopened store", async () => {
  const dir = mkdtempSync(join(tmpdir(), "forge-view-code-pane-"));
  const path = join(dir, "forge-view.db");
  const readme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree = treeOf(["src/", "src/app.ts", "README.md"]);
  const cached = { head: BRANCH_HEAD, readme, trees: { [CODE_SHA]: tree } };
  try {
    const firstStore = openStore(path, fakeClock());
    const first = await openCode(NO_COMMITS, { columns: 150, rows: 24, store: firstStore, cached });
    first.app.press(">");
    first.app.press("g");
    first.app.press("f");
    first.app.press("F");
    expect(first.store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("48");
    expect(first.store.setting(DIFF_TREE_SETTING)).toBe("hidden");
    await new Promise<void>((resolve) => setImmediate(resolve));
    first.store.close();

    const secondStore = openStore(path, fakeClock());
    const second = await openCode(NO_COMMITS, { columns: 150, rows: 24, store: secondStore, cached });
    expect(second.text()).toContain("─ F Files");
    expect(second.text()).not.toContain("┌ F Files");
    expect(second.app.cell(1, 2).text).toBe("┌");
    expect(second.app.cell(48, 2).text).toBe("┐");
    expect(second.app.cell(50, 2).text).toBe("┏");

    second.app.press("F");
    expect(second.text()).toContain("┌ F Files");
    expect(second.app.cell(48, 2).text).toBe("┐");
    expect(second.app.cell(50, 2).text).toBe("┏");
    await new Promise<void>((resolve) => setImmediate(resolve));
    second.store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the README keeps its keys on Code beside Files at every width", async () => {
  const body = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}.`).join("\n\n");
  const cachedReadme = readmeOf(`# Cached\n\n${body}`, "README.md");
  const tree = treeOf(["src/", "src/app.ts"]);
  const screen = await openCode(NO_COMMITS, {
    columns: 150,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });

  expect(screen.text()).toContain("Line 1.");
  screen.app.press("G");
  expect(screen.text()).toContain("Line 40.");
  screen.app.press("g");
  screen.app.press("g");
  expect(screen.text()).toContain("Line 1.");
  screen.app.press("o");
  expect(screen.opened).toEqual([`https://github.com/acme/busy/blob/${CODE_SHA}/README.md`]);
});

test("Code moves the keys and the heavy border between History, Files and the README", async () => {
  const body = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}.`).join("\n\n");
  const cachedReadme = readmeOf(`# Cached\n\n${body}`, "README.md");
  const store = openStore(":memory:", fakeClock());
  store.putSetting(DIFF_TREE_WIDTH_SETTING, "30");
  const screen = await openCode(NO_COMMITS, {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: treeOf(["src/", "src/app.ts", "README.md"]) } },
  });
  const borderOf = (title: string): string => {
    const index = screen.screen().findIndex((line) => line.includes(title));
    return index < 0 ? "" : screen.app.cell(1, index).text;
  };
  const corners = (): string => {
    screen.screen();
    return `${borderOf("H History")}${borderOf("F Files")}${screen.app.cell(32, 2).text}`;
  };

  expect(corners()).toBe("┌┌┏");
  screen.app.press("g");
  screen.app.press("h");
  expect(corners()).toBe("┏┌┌");
  screen.app.press("g");
  screen.app.press("d");
  expect(corners()).toBe("┌┌┏");
  screen.app.press("g");
  screen.app.press("f");
  expect(corners()).toBe("┌┏┌");
  screen.app.press("tab");
  expect(corners()).toBe("┌┌┏");
  screen.app.press("shift+tab");
  expect(corners()).toBe("┌┏┌");
  screen.app.press("g");
  screen.app.press("d");
  expect(corners()).toBe("┌┌┏");
  screen.app.press("g");
  screen.app.press("f");
  screen.app.press("g");
  screen.app.press("o");
  expect(corners()).toBe("┌┌┏");

  // Narrowing to 149 columns keeps History and Files beside the README, and tab still moves the keys.
  screen.app.resize(149, 24);
  screen.screen();
  expect(screen.text()).toContain("H History");
  expect(screen.text()).toContain("F Files");
  expect(corners()).toBe("┌┌┏");
  screen.app.press("g");
  screen.app.press("f");
  expect(corners()).toBe("┌┏┌");
  screen.app.press("tab");
  expect(corners()).toBe("┌┌┏");
  screen.app.press("G");
  expect(screen.text()).toContain("Line 40.");

  // Widening back to 150 columns keeps both left panes beside the README.
  screen.app.resize(150, 24);
  expect(corners()).toBe("┌┌┏");

  // Hiding the Files pane by its setting moves the keys off the pane that is not drawn.
  screen.app.press("g");
  screen.app.press("f");
  expect(corners()).toBe("┌┏┌");
  store.putSetting(DIFF_TREE_SETTING, "hidden");
  screen.screen();
  expect(screen.text()).toContain("─ F Files");
  expect(screen.app.cell(1, 2).text).toBe("┌");
  expect(screen.app.cell(32, 2).text).toBe("┏");
  screen.app.press("G");
  expect(screen.text()).toContain("Line 40.");
});

test("a half-typed g does not outlive a move between panes or tabs on Code", async () => {
  const body = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}.`).join("\n\n");
  const cachedReadme = readmeOf(`# Cached\n\n${body}`, "README.md");
  const setup = async (): Promise<Screen> => {
    const store = openStore(":memory:", fakeClock());
    store.putSetting(DIFF_TREE_WIDTH_SETTING, "30");
    const screen = await openCode(NO_COMMITS, {
      columns: 150,
      rows: 24,
      store,
      cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: treeOf(["src/", "src/app.ts", "README.md"]) } },
    });
    screen.app.press("G");
    expect(screen.text()).toContain("Line 40.");
    return screen;
  };

  for (const move of [
    (screen: Screen): void => {
      screen.app.press("g");
      screen.app.press("tab");
      screen.app.press("g");
      screen.app.press("d");
    },
    (screen: Screen): void => {
      screen.app.press("g");
      screen.app.press("f");
      screen.app.press("g");
      screen.app.press("o");
    },
    (screen: Screen): void => {
      screen.app.press("g");
      screen.app.press("2");
      screen.app.press("1");
    },
  ]) {
    const screen = await setup();
    move(screen);
    screen.app.press("g");
    expect(screen.text()).toContain("Line 40.");
  }
});

test("1 2 3 gp gi R x and esc work on Code from both Files and the README", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree = treeOf(["src/", "src/app.ts", "README.md"]);
  for (const pane of ["files", "readme"] as const) {
    const store = openStore(":memory:", fakeClock());
    store.putSetting(DIFF_TREE_WIDTH_SETTING, "30");
    const screen = await openCode(NO_COMMITS, {
      columns: 150,
      rows: 24,
      store,
      cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
    });
    const active = (label: string): boolean => {
      const lines = screen.screen();
      const y = lines.findIndex((line) => line.includes("PRs · open"));
      return screen.app.cell((lines[y] ?? "").indexOf(label), y).inverse;
    };
    const focusFiles = (): void => {
      screen.app.press("g");
      screen.app.press("f");
    };

    if (pane === "files") focusFiles();
    screen.app.press("2");
    expect(active("PRs · open")).toBe(true);
    screen.app.press("3");
    expect(active("Issues · open")).toBe(true);
    screen.app.press("1");
    expect(active("Code")).toBe(true);
    if (pane === "files") focusFiles();
    screen.app.press("g");
    screen.app.press("p");
    expect(active("PRs · open")).toBe(true);
    screen.app.press("g");
    screen.app.press("i");
    expect(active("Issues · open")).toBe(true);
    screen.app.press("1");
    expect(active("Code")).toBe(true);

    if (pane === "files") focusFiles();
    const reloads = screen.refreshed.length;
    screen.app.press("R");
    expect(screen.refreshed.length).toBe(reloads + 1);

    if (pane === "files") focusFiles();
    screen.app.press("x");
    expect(screen.screen().at(-1)).toContain("Untrack acme/busy? y/n");
    screen.app.press("escape");
    expect(screen.store.trackedRepositories()).toEqual(["acme/busy"]);
    expect(screen.text()).not.toContain("Untrack acme/busy?");

    if (pane === "files") focusFiles();
    screen.app.press("escape");
    expect(trail(screen)).not.toContain("acme/busy");
  }
});

test("Code's Files tree takes treeKey and gg, keeps its cursor in sight, and marks its border", async () => {
  const body = Array.from({ length: 40 }, (_, i) => `README line ${i + 1}.`).join("\n\n");
  const cachedReadme = readmeOf(body, "README.md");
  const files = Array.from({ length: 30 }, (_, i) => `file${String(i).padStart(2, "0")}.ts`);
  const tree = treeOf(["docs/", "docs/guide.md", "src/", "src/app.ts", ...files, "README.md"]);
  const store = openStore(":memory:", fakeClock());
  store.putSetting(DIFF_TREE_WIDTH_SETTING, "30");
  const screen = await openCode(NO_COMMITS, {
    columns: 150,
    rows: 24,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  screen.app.press("g");
  screen.app.press("f");
  const topBorder = (): string => (screen.screen().find((line) => line.includes(" F Files ")) ?? "").slice(0, 31);
  const bottomBorder = (): string => {
    const lines = screen.screen();
    const top = lines.findIndex((row) => row.includes(" F Files "));
    const line = lines.slice(top + 1).find((row) => /[└┗]/.test(row.slice(0, 31))) ?? "";
    return line.slice(0, 31);
  };
  const cursorRow = (): string => {
    const lines = screen.screen();
    const y = lines.findIndex((_, index) => index > 2 && index < 21 && screen.app.cell(2, index).bg === LIGHT.focusBg);
    return lines[y] ?? "";
  };

  expect(screen.text()).toContain("docs/");
  expect(screen.text()).not.toContain("guide.md");
  expect(cursorRow()).toContain("docs/");
  expect(topBorder()).not.toContain("↑");
  expect(bottomBorder()).toContain("↓");

  screen.app.press("space");
  expect(screen.text()).toContain("guide.md");
  screen.app.press("space");
  expect(screen.text()).not.toContain("guide.md");
  screen.app.press("l");
  expect(screen.text()).toContain("guide.md");
  screen.app.press("h");
  expect(screen.text()).not.toContain("guide.md");

  screen.app.press("j");
  expect(cursorRow()).toContain("src/");
  screen.app.press("k");
  expect(cursorRow()).toContain("docs/");
  screen.app.press("j");
  screen.app.press("j");
  expect(cursorRow()).toContain("README.md");
  screen.app.press("l");
  expect(screen.text()).toContain("┏ README.md ━");
  screen.app.press("g");
  screen.app.press("f");

  screen.app.press("d");
  expect(cursorRow()).not.toContain("README.md");
  screen.app.press("u");
  expect(cursorRow()).toContain("README.md");
  screen.app.press("G");
  expect(cursorRow()).toContain("file29.ts");
  expect(topBorder()).toContain("↑");
  expect(bottomBorder()).not.toContain("↓");
  expect(screen.text()).toContain("file29.ts");
  screen.app.press("g");
  screen.app.press("g");
  expect(cursorRow()).toContain("docs/");
  expect(topBorder()).not.toContain("↑");
  expect(bottomBorder()).toContain("↓");

  // At 149 columns the tree still draws and keeps its keys.
  screen.app.resize(149, 24);
  expect(screen.text()).toContain("F Files");
  expect(cursorRow()).toContain("docs/");
  screen.app.press("space");
  expect(screen.text()).toContain("guide.md");
  screen.app.press("space");
  expect(screen.text()).not.toContain("guide.md");
  screen.app.press("j");
  expect(cursorRow()).toContain("src/");
});

test("the Code tab draws the whole screen with Files beside the README at 150 columns", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree = treeOf(["docs/", "docs/guide.md", "src/", "src/app.ts", "README.md"]);
  const screen = await openCode(NO_COMMITS, {
    columns: 150,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });

  expect(screen.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home › acme/busy                                                                                                     main @ a1b2c3d · fetched just now
     1 Code    2 PRs · open · 1    3 Issues · open · 0
     ┌ H History ───────────────────────────────┐ ┏ README.md ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │loading…                                  │ ┃Cached README                                                                                        ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃Cached body.                                                                                         ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     └──────────────────────────────────────────┘ ┃                                                                                                     ┃
     ┌ F Files ─────────────────────────────────┐ ┃                                                                                                     ┃
     │▸ docs/                                   │ ┃                                                                                                     ┃
     │▸ src/                                    │ ┃                                                                                                     ┃
     │  README.md                               │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     └──────────────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j/k scroll · d/u page · gg/G ends · w wrap · tab · H history · F files · gf files · go/gd · < > = · o y link · R reload · / search · ? help · q back"
  `);
});

test("the Code tab draws the whole screen with a commit open at 126 columns", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const first = "a".repeat(40);
  const second = "b".repeat(40);
  const commits = [
    { oid: first, abbreviatedOid: "aaaaaaa", headline: "First subject", author: "ada", committedDate: "2026-11-30T22:00:00.000Z", url: `https://github.com/acme/busy/commit/${first}`, message: "First subject", pullRequest: null },
    { oid: second, abbreviatedOid: "bbbbbbb", headline: "Second subject", author: "grace", committedDate: "2026-11-30T23:00:00.000Z", url: `https://github.com/acme/busy/commit/${second}`, message: "Second subject", pullRequest: null },
  ];
  store.putCommitHistory("acme/busy", { sha: CODE_SHA, commits, nextCursor: null });
  store.putCommitFiles("acme/busy", second, {
    parent: null,
    files: [{ path: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,2 +1,3 @@\n context\n+line" }],
  });
  const tree = treeOf(["src/", "src/app.ts", "README.md"]);
  const screen = await openCode(NO_COMMITS, {
    columns: 126,
    rows: 42,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });

  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("j");
  screen.app.press("enter");
  expect(screen.text()).toContain("commit bbbbbbb");
  expect(screen.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home › acme/busy                                                                             main @ a1b2c3d · fetched just now
     1 Code    2 PRs · open · 1    3 Issues · open · 0
     ┏ H History ━━━━━━━━━━━━━━━━━━━━━━━┓ ┌ commit bbbbbbb ─────────────────────────────────────────────────────────────────────┐
     ┃aaaaaaa  First subject      2h ago┃ │Second subject                                                                       │
     ┃bbbbbbb  Second subject     1h ago┃ │grace · 1h ago                                                                       │
     ┃                                  ┃ │1 file · +1 −0                                                                       │
     ┃                                  ┃ │                                                                                     │
     ┃                                  ┃ │▾ src/commit-only.ts                                                            +1 −0│
     ┃                                  ┃ │@@ -1,2 +1,3 @@                                                                      │
     ┃                                  ┃ │   1    1  context                                                                   │
     ┃                                  ┃ │        2 +line                                                                      │
     ┃                                  ┃ │                                                                                     │
     ┃                                  ┃ │                                                                                     │
     ┃                                  ┃ │                                                                                     │
     ┃                                  ┃ │                                                                                     │
     ┃                                  ┃ │                                                                                     │
     ┃                                  ┃ │                                                                                     │
     ┃                                  ┃ │                                                                                     │
     ┃                                  ┃ │                                                                                     │
     ┃                                  ┃ │                                                                                     │
     ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛ │                                                                                     │
     ┌ F Files ─────────────────────────┐ │                                                                                     │
     │                             +1 −0│ │                                                                                     │
     │▾ src/                            │ │                                                                                     │
     │    commit-only.ts           +1 −0│ │                                                                                     │
     │                                  │ │                                                                                     │
     │                                  │ │                                                                                     │
     │                                  │ │                                                                                     │
     │                                  │ │                                                                                     │
     │                                  │ │                                                                                     │
     │                                  │ │                                                                                     │
     │                                  │ │                                                                                     │
     │                                  │ │                                                                                     │
     │                                  │ │                                                                                     │
     │                                  │ │                                                                                     │
     │                                  │ │                                                                                     │
     │                                  │ │                                                                                     │
     │                                  │ │                                                                                     │
     │                                  │ │                                                                                     │
     └──────────────────────────────────┘ └─────────────────────────────────────────────────────────────────────────────────────┘
    ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    gr readme · enter diff · j/k move · d/u page · gg/G ends · tab · H history · o y link · R reload · / search · ? help · q back"
  `);
});

test("Code says the files failed over the old tree when a moved head's tree fails", async () => {
  const oldReadme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
  const newReadme = readmeOf("# New\n\nNew body.", "README.md", NEXT_SHA);
  let currentSha = CODE_SHA;
  const server = {
    requests: [] as GhRequest[],
    head: BRANCH_HEAD,
    readmes: { [CODE_SHA]: oldReadme } as Record<string, Readme | null>,
    onRequest: (request: GhRequest): GhResponse | undefined => {
      if (request.path === COMMITS_PATH) return jsonAnswer([{ sha: currentSha }], 200, { etag: 'W/"head"' });
      if (request.path.includes(`/git/trees/${NEXT_SHA}`)) return jsonAnswer("new tree boom", 500);
      return undefined;
    },
  };
  const screen = await liveCode(branchTransport(server), {
    columns: 150,
    rows: 24,
    cached: { head: BRANCH_HEAD, readme: oldReadme, trees: { [CODE_SHA]: treeOf(["old.ts"]) } },
  });
  expect(screen.text()).toContain("old.ts");

  server.head = { name: "main", sha: NEXT_SHA };
  server.readmes[NEXT_SHA] = newReadme;
  currentSha = NEXT_SHA;
  await screen.poll();
  const after = screen.text();
  expect(after).toContain("New body.");
  expect(after).toContain("old.ts");
  expect(after).toContain("could not load the files:");
  expect(after).toContain("new tree boom");
});

test("Code's Files pane warns when GitHub shortened the listing at every width", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const cached = { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: treeOf(["a.ts"], true) } };
  for (const columns of [40, 150]) {
    const screen = await openCode(NO_COMMITS, { columns, rows: 24, cached });
    const rows = screen.screen();
    expect(rows.some((line) => line.includes("GitHub shortened"))).toBe(true);
    expect(rows.some((line) => line.includes("missing."))).toBe(true);
    expect(screen.text()).toContain("Cached body.");
  }
});

test("Code's History, Files and README say no commits and not tracked alike, at every width", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree = treeOf(["src/", "src/app.ts", "README.md"]);
  const cached = { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } };
  for (const columns of [40, 150]) {
    const noCommits = await openCode(NO_COMMITS, { columns, rows: 24, cached: { head: null } });
    expect(noCommits.text().split("This repository").length - 1).toBe(3);

    const screen = await openCode(NO_COMMITS, { columns, rows: 24, cached });
    screen.store.untrack("acme/busy");
    const untracked = screen.text();
    expect(untracked.split("not tracked").length - 1).toBe(3);
    expect(untracked).not.toContain("app.ts");
  }
});

test("Code's Files pane draws a symlink and a submodule as plain rows", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const tree: CommitTree = {
    entries: [
      { path: "link", kind: "symlink", sha: "link-sha", size: 6 },
      { path: "vendor", kind: "submodule", sha: null, size: null },
      { path: "README.md", kind: "file", sha: "readme-sha", size: 10 },
    ],
    truncated: false,
  };
  const screen = await openCode(NO_COMMITS, {
    columns: 150,
    rows: 24,
    debug: true,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });
  expect(screen.text()).toContain("link");
  expect(screen.text()).toContain("vendor");
  expect(screen.text()).not.toContain("vendor/");
  const comment = await debugComment(screen, "symlinks are missing");
  expect(paneOf(comment, "tree")["rows"]).toEqual(["README.md", "link", "vendor"]);
});

test("a Repository view on Code writes its Debug comment without tab or list and records its Files and README panes", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const screen = await openCode(NO_COMMITS, { columns: 120, rows: 24, debug: true, cached: { head: BRANCH_HEAD, readme: cachedReadme } });

  const comment = await debugComment(screen, "the README body starts one row too low");
  expect(comment["stack"]).toEqual([{ s: "home" }, { s: "repo", r: "acme/busy" }]);
  expect(panesOf(comment)).toEqual(["top", "hist", "tree", "code", "remark", "foot"]);
  expect(paneOf(comment, "hist")).toMatchObject({ bd: "s", t: "H History" });
  expect(paneOf(comment, "tree")).toMatchObject({ bd: "s", t: "F Files" });
  expect(paneOf(comment, "code")).toMatchObject({ p: "code", bd: "s", t: "README.md" });
  expect(paneOf(comment, "code")["rows"]).toContain("Cached body.");
});

test("a commit open on Code records the commit in the Debug comment with no path", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const first = "a".repeat(40);
  const second = "b".repeat(40);
  const commits = [
    { oid: first, abbreviatedOid: "aaaaaaa", headline: "First subject", author: "ada", committedDate: "2026-11-30T22:00:00.000Z", url: `https://github.com/acme/busy/commit/${first}`, message: "First subject", pullRequest: null },
    { oid: second, abbreviatedOid: "bbbbbbb", headline: "Second subject", author: "grace", committedDate: "2026-11-30T23:00:00.000Z", url: `https://github.com/acme/busy/commit/${second}`, message: "Second subject", pullRequest: null },
  ];
  store.putCommitHistory("acme/busy", { sha: CODE_SHA, commits, nextCursor: null });
  store.putCommitFiles("acme/busy", second, {
    parent: null,
    files: [{ path: "src/commit-only.ts", additions: 1, deletions: 0, patch: "@@ -1,2 +1,3 @@\n context\n+line" }],
  });
  const tree = treeOf(["src/", "src/app.ts", "README.md"]);
  const screen = await openCode(NO_COMMITS, {
    columns: 126,
    rows: 24,
    debug: true,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme, trees: { [CODE_SHA]: tree } },
  });

  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("j");
  screen.app.press("enter");

  const comment = await debugComment(screen, "the commit's Diff starts one row too low");
  expect(comment["stack"]).toEqual([{ s: "home" }, { s: "repo", r: "acme/busy", commit: second }]);
});

test("the History pane records its cursor, scroll and drawn rows in the Debug comment", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const commits = Array.from({ length: 20 }, (_, i) => {
    const oid = (i + 1).toString(16).padStart(40, "a");
    return {
      oid,
      abbreviatedOid: oid.slice(0, 7),
      headline: `Commit ${i + 1}`,
      author: "ada",
      committedDate: "2026-11-30T23:00:00.000Z",
      url: `https://github.com/acme/busy/commit/${oid}`,
      message: `Commit ${i + 1}`,
      pullRequest: null,
    };
  });
  store.putCommitHistory("acme/busy", { sha: CODE_SHA, commits, nextCursor: null });
  const screen = await openCode(NO_COMMITS, {
    columns: 120,
    rows: 24,
    debug: true,
    store,
    cached: { head: BRANCH_HEAD, readme: cachedReadme },
  });
  screen.app.press("g");
  screen.app.press("h");
  screen.app.press("G");

  const comment = await debugComment(screen, "the History cursor scrolled out of sight");
  const hist = paneOf(comment, "hist");
  expect(hist).toMatchObject({ bd: "s", t: "H History", cur: 19 });
  expect(hist["sc"]).toBeGreaterThan(0);
  expect(JSON.stringify(hist["rows"])).toContain("Commit 20");
});

test("the Code tab draws the whole screen", async () => {
  const cachedReadme = readmeOf("# Cached README\n\nCached body.", "README.md");
  const screen = await openCode(NO_COMMITS, { columns: 120, rows: 24, cached: { head: BRANCH_HEAD, readme: cachedReadme } });

  expect(screen.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home › acme/busy                                                                       main @ a1b2c3d · fetched just now
     1 Code    2 PRs · open · 1    3 Issues · open · 0
     ┌ H History ──────────────────────┐ ┏ README.md ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │loading…                         │ ┃Cached README                                                                   ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃Cached body.                                                                    ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     └─────────────────────────────────┘ ┃                                                                                ┃
     ┌ F Files ────────────────────────┐ ┃                                                                                ┃
     │loading…                         │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     └─────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j/k scroll · d/u page · gg/G ends · w wrap · tab · H history · o y link · R reload · / search · ? help · q back"
  `);
});


const numbered = (count: number, word: (at: string) => string): string[] =>
  Array.from({ length: count }, (_, at) => word(String(at + 1).padStart(2, "0")));
const BUSY_PATHS = numbered(40, (at) => `f${at}.ts`);
const BUSY_README = readmeOf(numbered(60, (at) => `- readme ${at}`).join("\n"), "README.md");
const BUSY_COMMIT = "b".repeat(40);

/** A Code tab whose every pane has more rows than it can draw: history, tree, README, one file and
 * one commit, all cached. */
const busyCode = async (paths: readonly string[] = BUSY_PATHS): Promise<Screen> => {
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  const oids = numbered(40, (at) => (at === "01" ? BUSY_COMMIT : at.padStart(40, "c")));
  const commits = oids.map((oid, at) => ({
    oid,
    abbreviatedOid: oid.slice(0, 7),
    headline: `subject ${String(at + 1).padStart(2, "0")}`,
    author: "grace",
    committedDate: "2026-11-30T23:58:00.000Z",
    url: `https://github.com/acme/busy/commit/${oid}`,
    message: `subject ${String(at + 1).padStart(2, "0")}`,
    pullRequest: null,
  }));
  store.putCommitHistory("acme/busy", { sha: CODE_SHA, commits, nextCursor: null });
  const patch = `@@ -0,0 +1,60 @@\n${numbered(60, (at) => `+patch ${at}`).join("\n")}`;
  const changed = numbered(40, (at) => `c${at}.ts`).map((path) => ({ path, additions: 60, deletions: 0, patch }));
  store.putCommitFiles("acme/busy", BUSY_COMMIT, { files: changed, parent: null });
  store.putBlobContents("acme/busy", "f01.ts-sha", { kind: "text", text: numbered(60, (at) => `line ${at}`).join("\n") });
  return openCode(branchTransport({ requests: [], head: BRANCH_HEAD, readmes: { [CODE_SHA]: BUSY_README }, trees: { [CODE_SHA]: rawTree(paths) } }), {
    columns: 150,
    rows: 30,
    store,
    cached: { head: BRANCH_HEAD, readme: BUSY_README, trees: { [CODE_SHA]: treeOf(paths) } },
  });
};

const press = (screen: Screen, ...keys: string[]): void => {
  for (const key of keys) screen.app.press(key);
};

/** Where `words` are first drawn. */
const spotOf = (screen: Screen, words: string): { x: number; y: number } => {
  const lines = screen.screen();
  const y = lines.findIndex((line) => line.includes(words));
  expect(y).toBeGreaterThanOrEqual(0);
  return { x: lines[y]!.indexOf(words), y };
};
const wheelDown = (screen: Screen, over: string): void => {
  const { x, y } = spotOf(screen, over);
  screen.app.wheel(x, y, "down");
};

test("Code's wheel scrolls the README and an open file under the pointer", async () => {
  const screen = await busyCode();
  wheelDown(screen, "readme 02");
  expect(screen.text()).not.toContain("readme 03");
  expect(screen.text()).toContain("readme 04");

  press(screen, "?");
  expect(screen.text()).toContain("move a list's cursor, or scroll the text");
  expect(screen.text()).toContain("focus the pane and pick the row");
  press(screen, "escape");

  press(screen, "g", "f", "enter");
  wheelDown(screen, "line 02");
  expect(screen.text()).not.toContain("line 03");
  expect(screen.text()).toContain("line 04");

  // With both left panes hidden the open file still takes the wheel, and the `?` still says so.
  press(screen, "H", "F");
  wheelDown(screen, "line 05");
  expect(screen.text()).not.toContain("line 06");
  press(screen, "?");
  expect(screen.text()).toContain("move a list's cursor, or scroll the text");
});

/** Holds a wheel over `words` to `keys` on a second Code tab: `focus` takes the keys to the list and
 * `go` brings them back to the README, where they start. */
const wheeledAsKeys = async (words: string, focus: string): Promise<void> => {
  const screen = await busyCode();
  const keyed = await busyCode();
  const { x, y } = spotOf(screen, words);
  const wheel = (direction: "up" | "down", times: number): void => {
    for (let i = 0; i < times; i++) screen.app.wheel(x, y, direction);
  };
  const same = (...keys: string[]): void => {
    for (const key of ["g", focus, ...keys, "g", "o"]) {
      press(keyed, key);
      keyed.screen();
    }
    expect(screen.screen(), keys.join("")).toEqual(keyed.screen());
  };
  wheel("up", 3);
  same();
  wheel("down", 30);
  same(...Array<string>(30).fill("j"));
  wheel("up", 5);
  same(...Array<string>(5).fill("k"));
  wheel("down", 100);
  same("G");
  wheel("up", 100);
  same("g", "g");
};

test("Code's wheel moves the commit cursor one commit a report, as `j` and `k` do", async () => {
  await wheeledAsKeys("subject 02", "h");
});

test("Code's wheel moves the Files cursor one row a report, as `j` and `k` do", async () => {
  await wheeledAsKeys("f02.ts", "f");
});

test("Code's wheel moves an open commit's tree cursor and scrolls its patch", async () => {
  const screen = await busyCode();
  const keyed = await busyCode();
  press(screen, "g", "h", "enter");
  press(keyed, "g", "h", "enter", "g", "f");
  const { x, y } = spotOf(screen, "c02.ts");
  for (let i = 0; i < 30; i++) screen.app.wheel(x, y, "down");
  screen.screen();
  press(screen, "g", "f");
  for (let i = 0; i < 30; i++) {
    keyed.app.press("j");
    keyed.screen();
  }
  expect(screen.screen()).toEqual(keyed.screen());
  press(screen, "g", "d");
  const before = spotOf(screen, "patch 05").y;
  wheelDown(screen, "patch 05");
  expect(spotOf(screen, "patch 05").y).toBe(before - 3);
});

test("a drag on an open commit's patch, which takes no Notes, selects nothing", async () => {
  const screen = await busyCode();
  press(screen, "g", "h", "enter");

  drag(screen, "patch 02", "patch 04");

  expect(selected(screen)).toEqual([]);
});

const clickOn = (screen: Screen, words: string): void => {
  const { x, y } = spotOf(screen, words);
  screen.app.click(x, y);
};

test("a click on Code's History moves its cursor there, and a second one opens the commit", async () => {
  const screen = await busyCode();
  clickOn(screen, "subject 02");
  expect(banded(screen, "subject 02")).toBe(true);
  clickOn(screen, "subject 01");
  expect(screen.text()).toContain("readme 01");
  clickOn(screen, "subject 01");
  expect(screen.text()).toContain("c01.ts");

  // The open commit takes a click in its tree and in its patch.
  clickOn(screen, "c02.ts");
  expect(banded(screen, "c02.ts")).toBe(true);
  clickOn(screen, "patch 03");
  expect(banded(screen, "patch 03")).toBe(true);
});

test("a second click in Code's Files opens a file, and folds or unfolds a folder", async () => {
  const screen = await busyCode(["dir/", "dir/in.ts", "f01.ts"]);
  clickOn(screen, "dir/");
  expect(screen.text()).not.toContain("in.ts");
  clickOn(screen, "dir/");
  expect(screen.text()).toContain("in.ts");
  clickOn(screen, "dir/");
  clickOn(screen, "dir/");
  expect(screen.text()).not.toContain("in.ts");

  clickOn(screen, "f01.ts");
  expect(banded(screen, "f01.ts")).toBe(true);
  expect(screen.text()).not.toContain("line 01");
  // A key between two clicks starts again.
  press(screen, "w");
  clickOn(screen, "f01.ts");
  expect(screen.text()).not.toContain("line 01");
  clickOn(screen, "f01.ts");
  expect(screen.text()).toContain("line 01");

  // The open file has no cursor: a click only takes the keys to it.
  press(screen, "g", "f");
  clickOn(screen, "line 05");
  clickOn(screen, "line 05");
  press(screen, "j");
  expect(screen.text()).not.toContain("line 01");
});

const JUMP_PATHS = ["docs/guide.md", "src/app/alpha.ts", "src/app/beta.ts", "src/lib/alto.ts", "README.md"];
const JUMP_SHA = "c".repeat(40);

/** The Code tab over a cached tree, whose folders start closed, and one commit with its files. */
const jumpCode = async (body = "Cached body."): Promise<Screen> => {
  const readme = readmeOf(`# Cached README\n\n${body}`, "README.md");
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  store.putCommitHistory("acme/busy", {
    sha: CODE_SHA,
    nextCursor: null,
    commits: [
      {
        oid: JUMP_SHA,
        abbreviatedOid: "ccccccc",
        headline: "Only subject",
        author: "grace",
        committedDate: "2026-11-30T23:58:00.000Z",
        url: `https://github.com/acme/busy/commit/${JUMP_SHA}`,
        message: "Only subject",
        pullRequest: null,
      },
    ],
  });
  store.putCommitFiles("acme/busy", JUMP_SHA, {
    files: ["lib/first.ts", "lib/second.ts"].map((path) => ({ path, additions: 1, deletions: 0, patch: `@@ -1,1 +1,1 @@\n+in ${path}` })),
    parent: null,
  });
  store.putBlobContents("acme/busy", "src/app/beta.ts-sha", { kind: "text", text: "beta body\n" });
  return openCode(branchTransport({ requests: [], head: BRANCH_HEAD }), {
    columns: 120,
    rows: 30,
    store,
    cached: { head: BRANCH_HEAD, readme, trees: { [CODE_SHA]: treeOf(JUMP_PATHS) } },
  });
};

/** The Code tab Files pane's rows as drawn, `>` before the one the cursor bands. */
const jumpRows = (screen: Screen): string[] => {
  const lines = screen.screen();
  const top = lines.findIndex((line) => line.includes("F Files"));
  const left = lines[top]!.search(/[┌┏]/u);
  const width = lines[top]!.slice(left + 1).search(/[┐┓]/u);
  const rows: string[] = [];
  for (let y = top + 1; y < lines.length && !/[└┗]/u.test(lines[y]![left] ?? ""); y += 1) {
    const words = lines[y]!.slice(left + 1, left + 1 + width).replace(/\s*\+\d.*$/u, "").trimEnd();
    if (words !== "") rows.push(`${screen.app.cell(left + 1, y).bg === palette().focusBg ? ">" : " "}${words}`);
  }
  return rows;
};

const jumpCursor = (screen: Screen): string => jumpRows(screen).find((row) => row.startsWith(">"))?.slice(1).trim() ?? "";

const jumpFooter = (screen: Screen): string => screen.screen().at(-1)!.trim();

/** Whether the Files row of `name` marks its first two characters as the current match, and no more. */
const jumpMarked = (screen: Screen, name: string): boolean => {
  const lines = screen.screen();
  const y = lines.findIndex((line) => new RegExp(`[│┃]\\s+${name}`, "u").test(line));
  const x = lines[y]!.indexOf(name);
  return [0, 1, 2].map((at) => screen.app.cell(x + at, y).bg === palette().selectCursorBg).join() === "true,true,false";
};

test("; on Code opens the closed folders that hold the match, and enter opens the file", async () => {
  const screen = await jumpCode();
  screen.press(";");
  screen.type("be");

  expect(jumpFooter(screen)).toStartWith("Jump: be · 1 of 1");
  expect(jumpCursor(screen)).toBe("beta.ts");
  expect(jumpRows(screen).join("\n")).toContain("▸ lib/");
  expect(jumpMarked(screen, "beta.ts")).toBe(true);
  expect(screen.mouse.at(-1)).toBe(false);

  expect(screen.press("enter")).toContain("beta body");
  expect(jumpFooter(screen)).not.toContain("Jump:");

  // From the History over an open file, as `gf` would.
  screen.press("g");
  screen.press("h");
  screen.press(";");
  screen.type("al");
  expect(jumpCursor(screen)).toBe("alpha.ts");
});

test("the Code tab's jump ignores a click, the wheel and a press on the divider", async () => {
  const screen = await jumpCode(Array.from({ length: 60 }, (_, at) => `para ${at}`).join("\n\n"));
  screen.press(";");
  const before = screen.text();

  clickOn(screen, "H History");
  expect(screen.text()).toBe(before);
  wheelDown(screen, "para 3");
  expect(screen.text()).toBe(before);
  const edge = codeDivider(screen);
  screen.app.input(`\x1b[<0;${edge};10M`);
  screen.app.input(`\x1b[<32;${edge + 4};10M`);
  expect(screen.text()).toBe(before);
});

test("esc on Code puts the folders back and hides Files again when ; showed it", async () => {
  const screen = await jumpCode();
  screen.press("F");
  const before = screen.text();
  screen.press(";");
  screen.type("be");
  expect(jumpCursor(screen)).toBe("beta.ts");

  screen.press("escape");

  expect(screen.text()).toBe(before);
  expect(screen.press("F")).toContain("▸ src/");
});

test("; over an open commit moves in that commit's tree", async () => {
  const screen = await jumpCode();
  for (const key of ["g", "h", "enter", ";"]) screen.press(key);
  screen.type("se");

  expect(jumpCursor(screen)).toBe("second.ts");
  expect(jumpMarked(screen, "second.ts")).toBe(true);
  screen.press("enter");
  expect(jumpFooter(screen)).not.toContain("Jump:");
  expect(screen.text()).toMatch(/┏[^\n]*commit ccccccc/u);
});

test("the Code tab's jump ends when the repository's Files go, and the PRs tab takes no ;", async () => {
  const screen = await jumpCode();
  expect(screen.press(";")).toContain("Jump:");
  screen.store.untrack("acme/busy");
  expect(screen.text()).toContain("not tracked");
  expect(jumpFooter(screen)).not.toContain("Jump:");

  const tabs = await jumpCode();
  const before = tabs.press("2");
  expect(tabs.press(";")).toBe(before);
});

test("a new head in the middle of the Code tab's jump folds its new folders, and esc keeps the old folds", async () => {
  const current = { sha: CODE_SHA };
  const server = headServer(current);
  const readme = readmeOf("# Old\n\nOld body.", "README.md", CODE_SHA);
  const screen = await liveCode(branchTransport(server), {
    columns: 120,
    rows: 30,
    cached: { head: BRANCH_HEAD, readme, trees: { [CODE_SHA]: treeOf(JUMP_PATHS) } },
  });
  // `docs/` open and the cursor on its file, the other folders closed.
  for (const key of ["g", "f", "l", "j"]) screen.press(key);
  screen.press(";");
  screen.type("alt");
  expect(jumpCursor(screen)).toBe("alto.ts");

  await advanceHead(screen, server, current, ["aaa/new.ts", "src/app/albatross.ts", ...JUMP_PATHS]);

  expect(jumpCursor(screen)).toBe("alto.ts");
  expect(jumpFooter(screen)).toStartWith("Jump: alt · 1 of 1");
  expect(jumpRows(screen).join("\n")).toContain("▸ aaa/");
  screen.press("escape");
  expect(jumpCursor(screen)).toBe("guide.md");
  expect(jumpRows(screen).join("\n")).toMatch(/▸ aaa\/[^]*▾ docs\/[^]*▸ src\//u);
});

/** The PRs tab over two PRs, the first with a body longer than the Preview. */
const twoPRs = async (): Promise<Screen> => {
  const body = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of the body`).join("\n\n");
  return repoView({}, { openPRs: [pr("acme/busy", 7, { title: "Fix the thing", body }), pr("acme/busy", 8, { title: "Second thing" })] });
};

test("the wheel moves a list tab's cursor over the list, and scrolls over the Preview", async () => {
  const screen = await twoPRs();

  wheel(screen, "Fix the thing", "down", 4);
  expect(banded(screen, "Second thing")).toBe(true);
  wheel(screen, "#8 Second", "up");
  expect(banded(screen, "Fix the thing")).toBe(true);

  const { x, y } = spot(screen, "Line 1 of the body");
  wheel(screen, { x, y }, "down");
  expect(screen.text()).not.toContain("Line 1 of the body");
  expect(banded(screen, "Fix the thing")).toBe(true);
});

test("a list tab asks the terminal for the mouse, and keeps it under Search", async () => {
  const screen = await twoPRs();
  screen.app.press("3");
  screen.text();
  expect(screen.mouse).toEqual([true]);

  screen.app.press("/");
  screen.text();

  expect(screen.mouse).toEqual([true]);
});

test("a wheel report neither answers nor cancels the untrack question, and the help holds the list still", async () => {
  const screen = await twoPRs();
  const at = spot(screen, "Fix the thing");
  screen.press("x");

  wheel(screen, at, "down");
  expect(screen.text()).toContain("Untrack acme/busy?");
  expect(banded(screen, "Fix the thing")).toBe(true);
  screen.press("n");

  screen.press("?");
  wheel(screen, { x: 2, y: at.y }, "down");
  screen.press("escape");
  expect(banded(screen, "Fix the thing")).toBe(true);
});

test("a click picks a list tab's Item, a second opens it, and the untrack question ignores both", async () => {
  const screen = await twoPRs();
  clickOn(screen, "#8 Second");
  expect(banded(screen, "#8 Second")).toBe(true);

  screen.press("x");
  clickOn(screen, "#7 Fix");
  clickOn(screen, "#7 Fix");
  expect(screen.text()).toContain("Untrack acme/busy?");
  expect(banded(screen, "#8 Second")).toBe(true);

  screen.press("n");
  clickOn(screen, "#8 Second");
  clickOn(screen, "#8 Second");
  expect(screen.text()).toContain("Home › acme/busy › #8");
  expect(screen.text()).not.toContain("Open PRs");
});

test("the Links box on the Repository view takes the wheel and clicks", async () => {
  const screen = await linked();
  screen.app.press("L");
  screen.text();

  wheel(screen, "The thing it closes", "down");
  expect(banded(screen, "An issue it mentions")).toBe(true);
  click(screen, "The thing it closes");
  click(screen, "The thing it closes");

  expect(trail(screen)).toContain("Home › acme/busy › #12");
});

test("; on Code finds a file by the middle of its name", async () => {
  const screen = await openCode(branchTransport({ requests: [] }), {
    columns: 120,
    rows: 30,
    cached: { head: BRANCH_HEAD, readme: null, trees: { [CODE_SHA]: treeOf(["src/", "src/alpha.ts", "src/beta.ts"]) } },
  });
  screen.app.press(";");
  screen.app.type("eta");
  expect(screen.screen().at(-1)).toContain("Jump: eta · 1 of 1");
  expect(banded(screen, "beta.ts")).toBe(true);
});
