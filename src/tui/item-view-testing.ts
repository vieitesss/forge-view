// Shared helpers for the Item page's test files: the page on a test app, the details it draws and what
// reads its screen. The test files import this instead of copying it.

import { createTestApp } from "tui";

import { fakeClock } from "../fake-clock.ts";
import type { FakeClock } from "../fake-clock.ts";
import { ago, fullPR, HOUR } from "../fixtures.ts";
import type { BranchUpdateResult, ChangedFile, Comment, FullItem, GhTransport, ItemDetail, Link } from "../github/index.ts";
import { openStore } from "../store/index.ts";
import type { Store } from "../store/index.ts";
import { createNoticeSlot, screenStack } from "./app.ts";
import { commit, HEAD, said, sketchHistory } from "./history-testing.ts";
import { itemScreen } from "./item-view.ts";
import { palette } from "./palette.ts";
import { searchScreen } from "./search-screen.ts";
import type { LocalBranchOpener, Screen } from "./screen.ts";

/** Lets the promises a write or a reload leaves behind run to their end. */
export const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

export const detail = (item: FullItem, extra: Partial<ItemDetail> = {}): ItemDetail => ({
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

export const link = (number: number, kind: Link["kind"]): Link => ({ repo: "acme/busy", number, kind });

export const changed = (path: string, patch: string | null): ChangedFile => ({ path, additions: 1, deletions: 1, patch });

/** A patch of `count` context lines: enough of them that the Diff has somewhere to scroll. */
export const context = (count: number): string =>
  `@@ -1,${count} +1,${count} @@\n${Array.from({ length: count }, (_, i) => ` line ${i + 1}`).join("\n")}`;

/** A code line long enough to go on past the Diff pane's edge, so `w` shows it wrapping. */
export const LONG = Array.from({ length: 20 }, (_, i) => `word${i}`).join(" ");

/** A PR with three files: a small patch, a long one, and one GitHub sent no patch for. */
export const FILES: ChangedFile[] = [
  changed("src/app auth.ts", `@@ -1,3 +1,4 @@\n same line\n-old line\n+new line\n+extra line\n+${LONG}`),
  changed("src/other.ts", context(30)),
  changed("pnpm-lock.yaml", null),
];

/** The detail of a PR with `FILES` at `HEAD`: what the Diff tab draws. */
export const withFiles = (extra: Partial<ItemDetail> = {}): ItemDetail =>
  detail(fullPR("acme/busy", 7), { files: FILES, commits: [commit(HEAD)], ...extra });

export interface Page {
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
  /** One entry for every time the app was asked to quit. */
  quits: true[];
  /** Stops the stack, as quitting does. */
  stop: () => void;
  screen: () => string[];
  text: () => string;
}

/**
 * The Item page on a test app, pushed over a stand-in for Home so the breadcrumb is the stack's:
 * an in-memory store on a fake clock, and a poller and a branch write that never reach GitHub.
 */
export const show = (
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
    /** Runs the app in Debug mode, where `ctrl-o` opens its pointer over the page. */
    debug?: boolean;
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
  const poller = {
    status: () => ({ repos: [], backedOffUntil: null }),
    refreshItem: async (at: string, kind: string, n: number): Promise<boolean> => {
      refreshed.push(`${at}#${n} (${kind})`);
      return false;
    },
    refreshRepo: async (at: string): Promise<void> => {
      refreshed.push(at);
    },
    refreshMissing: () => {},
    backOff: () => {},
    watchDefaultBranch: () => () => {},
  };
  const transport: GhTransport =
    options.githubTransport ??
    (async () => ({ status: 404, body: "", stderr: "no transport", headers: {} }));
  const page = itemScreen({
    store,
    poller,
    clock,
    open: (url) => opened.push(url),
    redraw: () => redraw(),
    emitNotice: notices.emit,
    githubTransport: transport,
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
  const localBranchStub: LocalBranchOpener = (repo, branch) => ({
    breadcrumb: () => [repo, branch],
    draw: () => null,
    key: () => false,
    hints: () => "",
    encode: () => ({ stack: { s: "local" }, panes: [] }),
    helpTitle: () => "",
    help: () => [],
  });
  const mouse: boolean[] = [];
  const quits: true[] = [];
  const stack = screenStack(home, {
    quit: () => quits.push(true),
    clock,
    mouse: (on) => mouse.push(on),
    notices,
    search: (under) =>
      searchScreen(
        {
          store,
          poller,
          clock,
          open: (url) => opened.push(url),
          redraw: () => redraw(),
          emitNotice: notices.emit,
          item: () => page,
          localBranch: localBranchStub,
          githubTransport: transport,
        },
        under,
      ),
    ...(options.debug === true
      ? { debug: { sink: (): void => {}, settings: () => ({}) } }
      : {}),
  });
  const app = createTestApp({ columns: options.columns ?? 120, rows: options.rows ?? 30, view: stack.view, keys: stack.key });
  redraw = () => app.frame.redraw();
  app.press("enter");
  const settle = (): string[] => {
    app.frame.redraw();
    app.settle();
    return app.screen();
  };
  return { app, store, clock, refreshed, opened, updates, mouse, quits, stop: () => stack.stop(), screen: () => settle(), text: () => settle().join("\n") };
};

/** Whether the pane titled `title` draws the heavy border that says it holds the keys. */
export const holdsKeys = (page: Page, title: string): boolean =>
  page.screen().some((line, y) => {
    const at = line.indexOf(title);
    if (at < 0) return false;
    if (line.slice(Math.max(0, at - 2), at).includes("┏")) return true;
    return line.includes("┏") && page.app.cell(at, y).bg === palette().focusBg;
  });

/** A body long enough to scroll: one paragraph per line at the test app's width. */
export const longBody = (): string => Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the body.`).join("\n\n");

/** A PR at `longBody`, with a Diff to visit: the page a tab switch is made from. */
export const scrollable = (): Page => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() }), { files: FILES, commits: [commit(HEAD)] }));
  page.text();
  return page;
};

export const withHistory = (extra: Partial<ItemDetail> = {}): ItemDetail => detail(fullPR("acme/busy", 7), { ...sketchHistory(), ...extra });

/** The History's newest entry's headline: the row its pane leads with, which only it draws. */
export const FIRST_ENTRY = "test(github): cover two installations";

/** The row the History tab bands: the cursor's entry header, found by the band's own colour, the pane's
 * border cell beside it aside. */
export const bandOf = (page: Page): string => {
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

/** `count` comments, newest first, each by its own author so a test can name the cursor's entry. */
export const notes = (count: number): Comment[] =>
  Array.from({ length: count }, (_, i) => {
    const n = String(i + 1).padStart(2, "0");
    return said(`issuecomment-${n}`, ago((i + 1) * HOUR), `Note ${n}`, { author: `user${n}` });
  });

/** The row of the tab strip and the column the divider maps to: the blank column between the two
 * titled boxes. Both are -1 when the page draws one pane. */
/** The page's two panes: the row their top border is on — the accordion puts the Overview's title
 * there — and the column the blank column between the boxes starts at. */
export const panesOf = (page: Page): { titles: number; divider: number } => {
  const lines = page.screen();
  const titles = lines.findIndex((line) => line.includes("1 Overview") && /[┌┏]/u.test(line));
  const top = lines[titles] ?? "";
  const right = top.search(/[┌┏](?= 1 Overview)/u);
  return { titles, divider: titles < 0 || right <= 1 ? -1 : right - 1 };
};

/** `count` changed files, each a couple of context lines: enough rows in the tree, and enough lines
 * in the code pane, that both have to scroll. */
export const manyFiles = (count: number): ChangedFile[] =>
  Array.from({ length: count }, (_, i) => changed(`src/app/file${i}.ts`, context(2)));
