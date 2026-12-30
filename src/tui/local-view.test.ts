import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { basename, join } from "node:path";
import { createTestApp } from "tui";

import { fakeClock } from "../fake-clock.ts";
import { localBranchSnapshot, type LocalBranch, type LocalBranchSnapshot } from "../local/index.ts";
import { copyThrowawayRepo, gitIn, throwawayRepo, type ThrowawayRepo } from "../local/throwaway.ts";
import { WORKING_TREE_ANCHOR } from "../notes.ts";
import type { OpenLocalBranch, LocalRepoStatus } from "../poller/poller.ts";
import { localBranchSubject } from "../repo-id.ts";
import { openStore, type Store } from "../store/index.ts";
import { createNoticeSlot, screenStack } from "./app.ts";
import { COMPOSER_LINE } from "./composer.ts";
import { DIFF_TREE_SETTING, DIFF_TREE_WIDTH_SETTING, DIFF_VIEW_SETTING } from "./diff-view.ts";
import { LOCAL_HISTORY_SETTING, openLocalBranch } from "./local-view.ts";
import { click, drag, selected, wheel } from "./mouse-testing.ts";
import { LIGHT, palette, usePalette } from "./palette.ts";
import { searchScreen } from "./search-screen.ts";
import type { ItemOpener, Screen } from "./screen.ts";

const repos: ThrowawayRepo[] = [];
const pages: LocalTui[] = [];
let base: ThrowawayRepo;
let baseSnapshot: LocalBranchSnapshot;

/** One real throwaway clone for the whole file, plus the snapshot its clean branch starts with. */
beforeAll(async () => {
  base = throwawayRepo();
  const snapshot = await localBranchSnapshot(base.main, {
    repository: base.remote,
    pullRequests: [],
    cachedDefaultBranch: base.defaultBranch,
  });
  if (!snapshot.ok) throw new Error(snapshot.error.message);
  baseSnapshot = snapshot.value;
});

/** Each test stops its pages, waits for their polls to settle, cleans its copies, and draws light. */
afterEach(async () => {
  usePalette(LIGHT);
  for (const tui of pages.splice(0)) {
    await tui.ready();
    tui.stop();
  }
  for (const repo of repos.splice(0)) repo.cleanup();
});

afterAll(() => base.cleanup());

/** Copies the base clone to a new root and cleans it up after the test. */
const copyRepo = (): ThrowawayRepo => {
  const repo = copyThrowawayRepo(base);
  repos.push(repo);
  return repo;
};

/** The base snapshot with its feature worktree path moved to `worktree`, and optional branch changes. */
const branchSnapshot = (
  worktree: string = base.worktree,
  change: Partial<LocalBranch> = {},
): LocalBranchSnapshot => ({
  branches: baseSnapshot.branches.map((branch) => {
    if (branch.worktreePath !== base.worktree) return branch;
    return { ...branch, worktreePath: worktree, worktreeFolder: basename(worktree), ...change };
  }),
  fingerprint: baseSnapshot.fingerprint,
});

interface LocalTui {
  repo: ThrowawayRepo;
  /** The store the page reads and writes. */
  store: Store;
  /** The app the page draws in, for keys that type a Note's body. */
  app: ReturnType<typeof createTestApp>;
  /** Draws again and waits until the screen text contains `wanted`. */
  waitFor: (wanted: string) => Promise<string>;
  /** Draws again and waits until the screen text no longer contains `unwanted`. */
  waitGone: (unwanted: string) => Promise<string>;
  /** Draws again and returns the whole screen. */
  text: () => Promise<string>;
  /** Presses a key and waits until the screen text contains `wanted`. */
  press: (shortcut: string, wanted: string) => Promise<string>;
  /** Re-runs the fake poller's Local pass, as its loop does. */
  refresh: () => Promise<void>;
  /** The branch the page gave the poller, or null after it closed. */
  openBranch: () => { repo: string; branch: string } | null;
  /** Waits for the page's last Local refresh to settle. */
  ready: () => Promise<void>;
  /** The screen on top of the stack now. */
  top: () => Screen;
  /** Calls the page's stop, as leaving the screen does. */
  stop: () => void;
}

/**
 * The Local branch page over the shared real throwaway clone: the Store is in memory on a fake
 * clock, and the poller holds the branch snapshot the test gives it, notifying on each refresh.
 */
const show = (
  options: {
    repo?: ThrowawayRepo;
    columns?: number;
    rows?: number;
    branch?: string;
    store?: Store;
    snapshot?: LocalBranchSnapshot;
    /** Runs the app in Debug mode, where `ctrl-o` opens its pointer over the page. */
    debug?: boolean;
  } = {},
): LocalTui => {
  const repo = options.repo ?? base;
  const supplied = options.snapshot ?? branchSnapshot();
  const repository = repo.remote;
  const branchName = options.branch ?? repo.branch;
  const clock = fakeClock();
  const store = options.store ?? openStore(":memory:", clock);
  store.track(repository);
  let branches: LocalBranch[] = [];
  let pending: Promise<void> = Promise.resolve();
  let open: OpenLocalBranch | null = null;
  const listeners = new Set<(repo: string) => void>();
  let redraw = (): void => {};
  const wakeWaiters: Array<() => void> = [];
  const notices = createNoticeSlot();

  const refresh = async (): Promise<void> => {
    branches = supplied.branches;
    for (const listener of listeners) listener(repository);
  };

  const poller = {
    status: () => ({ repos: [], backedOffUntil: null }),
    refreshRepo: async () => {},
    refreshMissing: () => {},
    backOff: () => {},
    watchDefaultBranch: () => () => {},
    refreshLocal: () => {
      pending = refresh();
      return pending;
    },
    localStatus: (): LocalRepoStatus[] => [{ repo: repository, branches, lastError: null }],
    subscribeLocalChanges: (listener: (repo: string) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watchLocalBranch: (next: OpenLocalBranch) => {
      open = next;
      return () => {
        open = null;
      };
    },
  };

  const page = openLocalBranch(
    {
      store,
      poller,
      clock,
      open: () => {},
      redraw: () => redraw(),
      emitNotice: notices.emit,
    },
    repository,
    branchName,
  );

  const home: Screen = {
    breadcrumb: () => ["Home"],
    draw: () => null,
    key: () => ({ kind: "push", screen: page }),
    hints: () => "",
    encode: () => ({ stack: { s: "home" }, panes: [] }),
    helpTitle: () => "",
    help: () => [],
  };
  const itemStub: ItemOpener = (itemRepo, number) => ({
    breadcrumb: () => [itemRepo, String(number)],
    draw: () => null,
    key: () => false,
    hints: () => "",
    encode: () => ({ stack: { s: "item" }, panes: [] }),
    helpTitle: () => "",
    help: () => [],
  });
  const stack = screenStack(home, {
    quit: () => {},
    clock,
    notices,
    search: (under) =>
      searchScreen(
        {
          store,
          poller,
          clock,
          open: () => {},
          redraw: () => redraw(),
          emitNotice: notices.emit,
          item: itemStub,
          localBranch: () => page,
        },
        under,
      ),
    ...(options.debug === true
      ? { debug: { sink: (): void => {}, settings: () => ({}) } }
      : {}),
  });
  const app = createTestApp({ columns: options.columns ?? 200, rows: options.rows ?? 40, view: stack.view, keys: stack.key });
  redraw = () => {
    app.frame.redraw();
    for (const wake of wakeWaiters.splice(0)) wake();
  };
  app.press("enter");

  const text = (): string => {
    app.frame.redraw();
    app.settle();
    return app.screen().join("\n");
  };
  const waitFor = async (wanted: string): Promise<string> => {
    let shown = text();
    while (!shown.includes(wanted)) {
      // The page asks for a redraw when its poller snapshot or its async git reads land.
      await new Promise<void>((resolve) => wakeWaiters.push(resolve));
      shown = text();
    }
    return shown;
  };
  const waitGone = async (unwanted: string): Promise<string> => {
    let shown = text();
    while (shown.includes(unwanted)) {
      await new Promise<void>((resolve) => wakeWaiters.push(resolve));
      shown = text();
    }
    return shown;
  };
  const tui: LocalTui = {
    repo,
    store,
    app,
    text: async () => text(),
    waitFor,
    waitGone,
    press: async (shortcut, wanted) => {
      app.press(shortcut);
      return waitFor(wanted);
    },
    refresh,
    openBranch: () => open,
    ready: () => pending,
    top: () => stack.screens().at(-1)!,
    stop: () => stack.stop(),
  };
  pages.push(tui);
  return tui;
};

// The whole screen, so a layout change shows in the diff as the screen it draws (as in home.test.ts).
test("the Local branch page draws the whole screen", async () => {
  const tui = show({ columns: 120, rows: 30 });
  const shown = await tui.waitFor("README.md");

  expect(shown.split("\n").map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home › acme/widgets › feature
     ┌ 2 History · 5 ──────────────────┐ ┏ 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │   All changes                  │ ┃▾ README.md                                                                +2 −0┃
     │  │                              │ ┃@@ -1 +1,3 @@                                                                   ┃
     │   Unpushed · 2 commits + unco… │ ┃   1    1  hello                                                                ┃
     │  │                              │ ┃        2 +two                                                                  ┃
     │   Uncommitted                  │ ┃        3 +unstaged                                                             ┃
     │  │                              │ ┃▾ assets/logo.bin                                                          +0 −0┃
     │   three                        │ ┃No diff shown                                                                   ┃
     │  │ f4bdb46  local · Owner · 37m…│ ┃▾ one.txt                                                                  +1 −0┃
     │  │                              │ ┃@@ -0,0 +1 @@                                                                   ┃
     │   two                          │ ┃        1 +one                                                                  ┃
     │  │ e77930b  local · Owner · 37m…│ ┃▾ staged.txt                                                               +1 −0┃
     └──────── ↓ 4 more lines ─────────┘ ┃@@ -0,0 +1 @@                                                                   ┃
     ┌ 4 Files ────────────────────────┐ ┃        1 +staged                                                               ┃
     │                            +6 −0│ ┃▾ three.txt                                                                +1 −0┃
     │▾ assets/                        │ ┃@@ -0,0 +1 @@                                                                   ┃
     │    logo.bin                +0 −0│ ┃        1 +three                                                                ┃
     │  README.md                 +2 −0│ ┃▾ untracked.txt                                                            +1 −0┃
     │  one.txt                   +1 −0│ ┃@@ -0,0 +1,1 @@                                                                 ┃
     │  staged.txt                +1 −0│ ┃        1 +untracked                                                            ┃
     │  three.txt                 +1 −0│ ┃                                                                                ┃
     │  untracked.txt             +1 −0│ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     └─────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · o y link · R reload · / search · ? help · q back"
  `);
});

/** The drawn screen with trailing spaces dropped, as the whole-screen snapshots keep it. */
const trimmed = (shown: string): string => shown.split("\n").map((line) => line.trimEnd()).join("\n");

/** Waits for every pane on screen to have its data rather than its loading word. */
const loaded = async (tui: LocalTui): Promise<string> => tui.waitGone("loading…");

test("the wide Local branch page draws both panes, each one hidden and both hidden at 150 columns", async () => {
  const tui = show({ columns: 150, rows: 30 });
  await tui.waitFor("README.md");
  expect(trimmed(await tui.text())).toMatchInlineSnapshot(`
    "Home › acme/widgets › feature
     ┌ 2 History · 5 ───────────────────────────┐ ┏ 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │   All changes                           │ ┃▾ README.md                                                                                     +2 −0┃
     │  │                                       │ ┃@@ -1 +1,3 @@                                                                                        ┃
     │   Unpushed · 2 commits + uncommitted    │ ┃   1    1  hello                                                                                     ┃
     │  │                                       │ ┃        2 +two                                                                                       ┃
     │   Uncommitted                           │ ┃        3 +unstaged                                                                                  ┃
     │  │                                       │ ┃▾ assets/logo.bin                                                                               +0 −0┃
     │   three                                 │ ┃No diff shown                                                                                        ┃
     │  │ f4bdb46  local · Owner · 37mo ago     │ ┃▾ one.txt                                                                                       +1 −0┃
     │  │                                       │ ┃@@ -0,0 +1 @@                                                                                        ┃
     │   two                                   │ ┃        1 +one                                                                                       ┃
     │  │ e77930b  local · Owner · 37mo ago     │ ┃▾ staged.txt                                                                                    +1 −0┃
     └───────────── ↓ 4 more lines ─────────────┘ ┃@@ -0,0 +1 @@                                                                                        ┃
     ┌ 4 Files ─────────────────────────────────┐ ┃        1 +staged                                                                                    ┃
     │                                     +6 −0│ ┃▾ three.txt                                                                                     +1 −0┃
     │▾ assets/                                 │ ┃@@ -0,0 +1 @@                                                                                        ┃
     │    logo.bin                         +0 −0│ ┃        1 +three                                                                                     ┃
     │  README.md                          +2 −0│ ┃▾ untracked.txt                                                                                 +1 −0┃
     │  one.txt                            +1 −0│ ┃@@ -0,0 +1,1 @@                                                                                      ┃
     │  staged.txt                         +1 −0│ ┃        1 +untracked                                                                                 ┃
     │  three.txt                          +1 −0│ ┃                                                                                                     ┃
     │  untracked.txt                      +1 −0│ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     └──────────────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · o y link · R reload · / search · ? help · q back"
  `);
  tui.app.press("H");
  expect(trimmed(await tui.text())).toMatchInlineSnapshot(`
    "Home › acme/widgets › feature
     ─ 2 History · 5 ──────────────────────────── ┏ 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     ┌ 4 Files ─────────────────────────────────┐ ┃▾ README.md                                                                                     +2 −0┃
     │                                     +6 −0│ ┃@@ -1 +1,3 @@                                                                                        ┃
     │▾ assets/                                 │ ┃   1    1  hello                                                                                     ┃
     │    logo.bin                         +0 −0│ ┃        2 +two                                                                                       ┃
     │  README.md                          +2 −0│ ┃        3 +unstaged                                                                                  ┃
     │  one.txt                            +1 −0│ ┃▾ assets/logo.bin                                                                               +0 −0┃
     │  staged.txt                         +1 −0│ ┃No diff shown                                                                                        ┃
     │  three.txt                          +1 −0│ ┃▾ one.txt                                                                                       +1 −0┃
     │  untracked.txt                      +1 −0│ ┃@@ -0,0 +1 @@                                                                                        ┃
     │                                          │ ┃        1 +one                                                                                       ┃
     │                                          │ ┃▾ staged.txt                                                                                    +1 −0┃
     │                                          │ ┃@@ -0,0 +1 @@                                                                                        ┃
     │                                          │ ┃        1 +staged                                                                                    ┃
     │                                          │ ┃▾ three.txt                                                                                     +1 −0┃
     │                                          │ ┃@@ -0,0 +1 @@                                                                                        ┃
     │                                          │ ┃        1 +three                                                                                     ┃
     │                                          │ ┃▾ untracked.txt                                                                                 +1 −0┃
     │                                          │ ┃@@ -0,0 +1,1 @@                                                                                      ┃
     │                                          │ ┃        1 +untracked                                                                                 ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     └──────────────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · o y link · R reload · / search · ? help · q back"
  `);
  tui.app.press("H");
  tui.app.press("F");
  expect(trimmed(await tui.text())).toMatchInlineSnapshot(`
    "Home › acme/widgets › feature
     ┌ 2 History · 5 ───────────────────────────┐ ┏ 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │   All changes                           │ ┃▾ README.md                                                                                     +2 −0┃
     │  │                                       │ ┃@@ -1 +1,3 @@                                                                                        ┃
     │   Unpushed · 2 commits + uncommitted    │ ┃   1    1  hello                                                                                     ┃
     │  │                                       │ ┃        2 +two                                                                                       ┃
     │   Uncommitted                           │ ┃        3 +unstaged                                                                                  ┃
     │  │                                       │ ┃▾ assets/logo.bin                                                                               +0 −0┃
     │   three                                 │ ┃No diff shown                                                                                        ┃
     │  │ f4bdb46  local · Owner · 37mo ago     │ ┃▾ one.txt                                                                                       +1 −0┃
     │  │                                       │ ┃@@ -0,0 +1 @@                                                                                        ┃
     │   two                                   │ ┃        1 +one                                                                                       ┃
     │  │ e77930b  local · Owner · 37mo ago     │ ┃▾ staged.txt                                                                                    +1 −0┃
     │  │                                       │ ┃@@ -0,0 +1 @@                                                                                        ┃
     │   one                                   │ ┃        1 +staged                                                                                    ┃
     │    77b9a1c  Owner · 37mo ago             │ ┃▾ three.txt                                                                                     +1 −0┃
     │                                          │ ┃@@ -0,0 +1 @@                                                                                        ┃
     │                                          │ ┃        1 +three                                                                                     ┃
     │                                          │ ┃▾ untracked.txt                                                                                 +1 −0┃
     │                                          │ ┃@@ -0,0 +1,1 @@                                                                                      ┃
     │                                          │ ┃        1 +untracked                                                                                 ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     │                                          │ ┃                                                                                                     ┃
     └──────────────────────────────────────────┘ ┃                                                                                                     ┃
     ─ 4 Files ────────────────────────────────── ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · o y link · R reload · / search · ? help · q back"
  `);
  tui.app.press("F");
  tui.app.press("H");
  tui.app.press("F");
  expect(trimmed(await tui.text())).toMatchInlineSnapshot(`
    "Home › acme/widgets › feature
     H ┏ 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │ ┃▾ README.md                                                                                                                                +2 −0┃
     │ ┃@@ -1 +1,3 @@                                                                                                                                   ┃
     │ ┃   1  hello                                                            │   1  hello                                                             ┃
     │ ┃                                                                       │   2 +two                                                               ┃
     │ ┃                                                                       │   3 +unstaged                                                          ┃
     │ ┃▾ assets/logo.bin                                                                                                                          +0 −0┃
     │ ┃No diff shown                                                                                                                                   ┃
     │ ┃▾ one.txt                                                                                                                                  +1 −0┃
     │ ┃@@ -0,0 +1 @@                                                                                                                                   ┃
     │ ┃                                                                       │   1 +one                                                               ┃
     │ ┃▾ staged.txt                                                                                                                               +1 −0┃
     │ ┃@@ -0,0 +1 @@                                                                                                                                   ┃
     F ┃                                                                       │   1 +staged                                                            ┃
     │ ┃▾ three.txt                                                                                                                                +1 −0┃
     │ ┃@@ -0,0 +1 @@                                                                                                                                   ┃
     │ ┃                                                                       │   1 +three                                                             ┃
     │ ┃▾ untracked.txt                                                                                                                            +1 −0┃
     │ ┃@@ -0,0 +1,1 @@                                                                                                                                 ┃
     │ ┃                                                                       │   1 +untracked                                                         ┃
     │ ┃                                                                                                                                                ┃
     │ ┃                                                                                                                                                ┃
     │ ┃                                                                                                                                                ┃
     │ ┃                                                                                                                                                ┃
     │ ┃                                                                                                                                                ┃
     │ ┃                                                                                                                                                ┃
     │ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · o y link · R reload · / search · ? help · q back"
  `);
});

test("the wide Local branch page draws both panes, each one hidden and both hidden at 200 columns", async () => {
  const tui = show({ columns: 200, rows: 30 });
  await tui.waitFor("README.md");
  expect(trimmed(await tui.text())).toMatchInlineSnapshot(`
    "Home › acme/widgets › feature
     ┌ 2 History · 5 ──────────────────────────────────────────┐ ┏ 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │   All changes                                          │ ┃▾ README.md                                                                                                                        +2 −0┃
     │  │                                                      │ ┃@@ -1 +1,3 @@                                                                                                                           ┃
     │   Unpushed · 2 commits + uncommitted                   │ ┃   1  hello                                                        │   1  hello                                                         ┃
     │  │                                                      │ ┃                                                                   │   2 +two                                                           ┃
     │   Uncommitted                                          │ ┃                                                                   │   3 +unstaged                                                      ┃
     │  │                                                      │ ┃▾ assets/logo.bin                                                                                                                  +0 −0┃
     │   three                                                │ ┃No diff shown                                                                                                                           ┃
     │  │ f4bdb46  local · Owner · 37mo ago                    │ ┃▾ one.txt                                                                                                                          +1 −0┃
     │  │                                                      │ ┃@@ -0,0 +1 @@                                                                                                                           ┃
     │   two                                                  │ ┃                                                                   │   1 +one                                                           ┃
     │  │ e77930b  local · Owner · 37mo ago                    │ ┃▾ staged.txt                                                                                                                       +1 −0┃
     └──────────────────── ↓ 4 more lines ─────────────────────┘ ┃@@ -0,0 +1 @@                                                                                                                           ┃
     ┌ 4 Files ────────────────────────────────────────────────┐ ┃                                                                   │   1 +staged                                                        ┃
     │                                                    +6 −0│ ┃▾ three.txt                                                                                                                        +1 −0┃
     │▾ assets/                                                │ ┃@@ -0,0 +1 @@                                                                                                                           ┃
     │    logo.bin                                        +0 −0│ ┃                                                                   │   1 +three                                                         ┃
     │  README.md                                         +2 −0│ ┃▾ untracked.txt                                                                                                                    +1 −0┃
     │  one.txt                                           +1 −0│ ┃@@ -0,0 +1,1 @@                                                                                                                         ┃
     │  staged.txt                                        +1 −0│ ┃                                                                   │   1 +untracked                                                     ┃
     │  three.txt                                         +1 −0│ ┃                                                                                                                                        ┃
     │  untracked.txt                                     +1 −0│ ┃                                                                                                                                        ┃
     │                                                         │ ┃                                                                                                                                        ┃
     │                                                         │ ┃                                                                                                                                        ┃
     │                                                         │ ┃                                                                                                                                        ┃
     │                                                         │ ┃                                                                                                                                        ┃
     └─────────────────────────────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · h l scroll · F files · r e d x box · a all changes · o y link · R reload · / search · ? help · q back"
  `);
  tui.app.press("H");
  expect(trimmed(await tui.text())).toMatchInlineSnapshot(`
    "Home › acme/widgets › feature
     ─ 2 History · 5 ─────────────────────────────────────────── ┏ 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     ┌ 4 Files ────────────────────────────────────────────────┐ ┃▾ README.md                                                                                                                        +2 −0┃
     │                                                    +6 −0│ ┃@@ -1 +1,3 @@                                                                                                                           ┃
     │▾ assets/                                                │ ┃   1  hello                                                        │   1  hello                                                         ┃
     │    logo.bin                                        +0 −0│ ┃                                                                   │   2 +two                                                           ┃
     │  README.md                                         +2 −0│ ┃                                                                   │   3 +unstaged                                                      ┃
     │  one.txt                                           +1 −0│ ┃▾ assets/logo.bin                                                                                                                  +0 −0┃
     │  staged.txt                                        +1 −0│ ┃No diff shown                                                                                                                           ┃
     │  three.txt                                         +1 −0│ ┃▾ one.txt                                                                                                                          +1 −0┃
     │  untracked.txt                                     +1 −0│ ┃@@ -0,0 +1 @@                                                                                                                           ┃
     │                                                         │ ┃                                                                   │   1 +one                                                           ┃
     │                                                         │ ┃▾ staged.txt                                                                                                                       +1 −0┃
     │                                                         │ ┃@@ -0,0 +1 @@                                                                                                                           ┃
     │                                                         │ ┃                                                                   │   1 +staged                                                        ┃
     │                                                         │ ┃▾ three.txt                                                                                                                        +1 −0┃
     │                                                         │ ┃@@ -0,0 +1 @@                                                                                                                           ┃
     │                                                         │ ┃                                                                   │   1 +three                                                         ┃
     │                                                         │ ┃▾ untracked.txt                                                                                                                    +1 −0┃
     │                                                         │ ┃@@ -0,0 +1,1 @@                                                                                                                         ┃
     │                                                         │ ┃                                                                   │   1 +untracked                                                     ┃
     │                                                         │ ┃                                                                                                                                        ┃
     │                                                         │ ┃                                                                                                                                        ┃
     │                                                         │ ┃                                                                                                                                        ┃
     │                                                         │ ┃                                                                                                                                        ┃
     │                                                         │ ┃                                                                                                                                        ┃
     │                                                         │ ┃                                                                                                                                        ┃
     └─────────────────────────────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · h l scroll · F files · r e d x box · a all changes · o y link · R reload · / search · ? help · q back"
  `);
  tui.app.press("H");
  tui.app.press("F");
  expect(trimmed(await tui.text())).toMatchInlineSnapshot(`
    "Home › acme/widgets › feature
     ┌ 2 History · 5 ──────────────────────────────────────────┐ ┏ 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │   All changes                                          │ ┃▾ README.md                                                                                                                        +2 −0┃
     │  │                                                      │ ┃@@ -1 +1,3 @@                                                                                                                           ┃
     │   Unpushed · 2 commits + uncommitted                   │ ┃   1  hello                                                        │   1  hello                                                         ┃
     │  │                                                      │ ┃                                                                   │   2 +two                                                           ┃
     │   Uncommitted                                          │ ┃                                                                   │   3 +unstaged                                                      ┃
     │  │                                                      │ ┃▾ assets/logo.bin                                                                                                                  +0 −0┃
     │   three                                                │ ┃No diff shown                                                                                                                           ┃
     │  │ f4bdb46  local · Owner · 37mo ago                    │ ┃▾ one.txt                                                                                                                          +1 −0┃
     │  │                                                      │ ┃@@ -0,0 +1 @@                                                                                                                           ┃
     │   two                                                  │ ┃                                                                   │   1 +one                                                           ┃
     │  │ e77930b  local · Owner · 37mo ago                    │ ┃▾ staged.txt                                                                                                                       +1 −0┃
     │  │                                                      │ ┃@@ -0,0 +1 @@                                                                                                                           ┃
     │   one                                                  │ ┃                                                                   │   1 +staged                                                        ┃
     │    77b9a1c  Owner · 37mo ago                            │ ┃▾ three.txt                                                                                                                        +1 −0┃
     │                                                         │ ┃@@ -0,0 +1 @@                                                                                                                           ┃
     │                                                         │ ┃                                                                   │   1 +three                                                         ┃
     │                                                         │ ┃▾ untracked.txt                                                                                                                    +1 −0┃
     │                                                         │ ┃@@ -0,0 +1,1 @@                                                                                                                         ┃
     │                                                         │ ┃                                                                   │   1 +untracked                                                     ┃
     │                                                         │ ┃                                                                                                                                        ┃
     │                                                         │ ┃                                                                                                                                        ┃
     │                                                         │ ┃                                                                                                                                        ┃
     │                                                         │ ┃                                                                                                                                        ┃
     │                                                         │ ┃                                                                                                                                        ┃
     └─────────────────────────────────────────────────────────┘ ┃                                                                                                                                        ┃
     ─ 4 Files ───────────────────────────────────────────────── ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · h l scroll · F files · r e d x box · a all changes · o y link · R reload · / search · ? help · q back"
  `);
  tui.app.press("F");
  tui.app.press("H");
  tui.app.press("F");
  expect(trimmed(await tui.text())).toMatchInlineSnapshot(`
    "Home › acme/widgets › feature
     H ┏ 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │ ┃▾ README.md                                                                                                                                                                                  +2 −0┃
     │ ┃@@ -1 +1,3 @@                                                                                                                                                                                     ┃
     │ ┃   1  hello                                                                                     │   1  hello                                                                                      ┃
     │ ┃                                                                                                │   2 +two                                                                                        ┃
     │ ┃                                                                                                │   3 +unstaged                                                                                   ┃
     │ ┃▾ assets/logo.bin                                                                                                                                                                            +0 −0┃
     │ ┃No diff shown                                                                                                                                                                                     ┃
     │ ┃▾ one.txt                                                                                                                                                                                    +1 −0┃
     │ ┃@@ -0,0 +1 @@                                                                                                                                                                                     ┃
     │ ┃                                                                                                │   1 +one                                                                                        ┃
     │ ┃▾ staged.txt                                                                                                                                                                                 +1 −0┃
     │ ┃@@ -0,0 +1 @@                                                                                                                                                                                     ┃
     F ┃                                                                                                │   1 +staged                                                                                     ┃
     │ ┃▾ three.txt                                                                                                                                                                                  +1 −0┃
     │ ┃@@ -0,0 +1 @@                                                                                                                                                                                     ┃
     │ ┃                                                                                                │   1 +three                                                                                      ┃
     │ ┃▾ untracked.txt                                                                                                                                                                              +1 −0┃
     │ ┃@@ -0,0 +1,1 @@                                                                                                                                                                                   ┃
     │ ┃                                                                                                │   1 +untracked                                                                                  ┃
     │ ┃                                                                                                                                                                                                  ┃
     │ ┃                                                                                                                                                                                                  ┃
     │ ┃                                                                                                                                                                                                  ┃
     │ ┃                                                                                                                                                                                                  ┃
     │ ┃                                                                                                                                                                                                  ┃
     │ ┃                                                                                                                                                                                                  ┃
     │ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · V select · c note · w wrap · h l scroll · F files · r e d x box · a all changes · o y link · R reload · / search · ? help · q back"
  `);
});

/** Whether a pane titled `title` draws the heavy border that says it holds the keys. */
const holdsKeys = (shown: string, title: string): boolean => shown.split("\n").some((line) => line.includes(`┏ ${title}`));

/** Whether a pane titled `title` shows as a box of its own, heavy or rounded. */
const showsPane = (shown: string, title: string): boolean =>
  shown.split("\n").some((line) => line.includes(`┏ ${title}`) || line.includes(`┌ ${title}`));

test("the Files tree is pane 4, and 4 or gf focuses it, revealing a hidden tree", async () => {
  const tui = show();
  const shown = await tui.waitFor("4 Files");
  expect(showsPane(shown, "4 Files")).toBe(true);

  tui.app.press("2");
  expect(holdsKeys(await tui.text(), "2 History")).toBe(true);
  tui.app.press("4");
  const files = await tui.text();
  expect(holdsKeys(files, "4 Files")).toBe(true);
  expect(holdsKeys(files, "3 Diff")).toBe(false);

  // `F` hides it to its folded title line, and the keys move to the Diff; `4` shows it again, focused and remembered.
  tui.app.press("F");
  const hidden = await tui.text();
  expect(showsPane(hidden, "4 Files")).toBe(false);
  expect(hidden).toContain("4 Files");
  expect(holdsKeys(hidden, "3 Diff")).toBe(true);
  expect(tui.store.setting(DIFF_TREE_SETTING)).toBe("hidden");
  tui.app.press("4");
  expect(holdsKeys(await tui.text(), "4 Files")).toBe(true);
  expect(tui.store.setting(DIFF_TREE_SETTING)).toBe("shown");

  // `gf` does the same from the History.
  tui.app.press("F");
  expect(tui.store.setting(DIFF_TREE_SETTING)).toBe("hidden");
  tui.app.press("2");
  tui.app.press("g");
  tui.app.press("f");
  expect(holdsKeys(await tui.text(), "4 Files")).toBe(true);
  expect(tui.store.setting(DIFF_TREE_SETTING)).toBe("shown");

  // `1` and `go` focus the right Diff without changing the left column.
  tui.app.press("1");
  expect(holdsKeys(await tui.text(), "3 Diff")).toBe(true);
  expect(holdsKeys(await tui.text(), "4 Files")).toBe(false);
  tui.app.press("4");
  tui.app.press("g");
  tui.app.press("o");
  expect(holdsKeys(await tui.text(), "3 Diff")).toBe(true);
  expect(showsPane(await tui.text(), "2 History")).toBe(true);
  expect(showsPane(await tui.text(), "4 Files")).toBe(true);
});

test("3 and gd focus the patch, and Tab and Shift+Tab cycle the Files, Diff and History", async () => {
  const tui = show();
  await tui.waitFor("4 Files");

  tui.app.press("3");
  expect(holdsKeys(await tui.text(), "3 Diff")).toBe(true);
  tui.app.press("g");
  tui.app.press("d");
  expect(holdsKeys(await tui.text(), "3 Diff")).toBe(true);
  tui.app.press("4");

  tui.app.press("tab");
  expect(holdsKeys(await tui.text(), "3 Diff")).toBe(true);
  tui.app.press("tab");
  expect(holdsKeys(await tui.text(), "2 History")).toBe(true);
  tui.app.press("tab");
  expect(holdsKeys(await tui.text(), "4 Files")).toBe(true);

  tui.app.press("shift+tab");
  expect(holdsKeys(await tui.text(), "2 History")).toBe(true);
  tui.app.press("shift+tab");
  expect(holdsKeys(await tui.text(), "3 Diff")).toBe(true);
  tui.app.press("shift+tab");
  expect(holdsKeys(await tui.text(), "4 Files")).toBe(true);

  // A hidden pane is skipped in both directions; with both hidden Tab keeps the right pane.
  tui.app.press("3");
  tui.app.press("F");
  tui.app.press("tab");
  expect(holdsKeys(await tui.text(), "2 History")).toBe(true);
  tui.app.press("shift+tab");
  expect(holdsKeys(await tui.text(), "3 Diff")).toBe(true);
  tui.app.press("H");
  const rail = await tui.text();
  expect(rail).not.toContain("2 History");
  expect(rail).not.toContain("4 Files");
  expect(rail).toContain("H ┏ 3 Diff");
  expect(rail).toContain("F ┃");
  tui.app.press("tab");
  expect(await tui.text()).not.toContain("2 History");
  tui.app.press("shift+tab");
  expect(await tui.text()).not.toContain("2 History");
});

test("Files enter opens the Diff at that file with the keys, and moving in Files leaves them there", async () => {
  const tui = show({ columns: 160, rows: 30 });
  await tui.waitFor("README.md");

  tui.app.press("4");
  expect(holdsKeys(await tui.text(), "4 Files")).toBe(true);
  expect(holdsKeys(await tui.text(), "3 Diff")).toBe(false);
  // Moving in the tree does not leave the Files pane, and the Diff stays on All changes.
  tui.app.press("j");
  const moved = await tui.text();
  expect(holdsKeys(moved, "4 Files")).toBe(true);
  expect(holdsKeys(moved, "3 Diff")).toBe(false);
  expect(moved).toContain("README.md");

  // `enter` on one.txt puts the keys in the Diff at that file, at its header.
  tui.app.press("enter");
  const opened = await tui.text();
  expect(holdsKeys(opened, "3 Diff")).toBe(true);
  expect(holdsKeys(opened, "4 Files")).toBe(false);
  expect(opened).toContain("┃▾ one.txt");
  const openedLines = opened.split("\n");
  const banded = (y: number): boolean => {
    for (let x = 0; x < 160; x += 1) if (tui.app.cell(x, y).bg === LIGHT.focusBg) return true;
    return false;
  };
  const oneY = openedLines.findIndex((line) => line.includes("┃▾ one.txt"));
  expect(oneY).toBeGreaterThan(-1);
  expect(banded(oneY)).toBe(true);
  const readmeY = openedLines.findIndex((line) => line.includes("┃▾ README.md"));
  expect(readmeY).toBeGreaterThan(-1);
  expect(banded(readmeY)).toBe(false);
});

test("H, F, 2, 4 and the chords move the keys and show panes without changing the Diff's scope", async () => {
  const store = openStore(":memory:", fakeClock());
  const tui = show({ store, columns: 160, rows: 30 });
  await tui.waitFor("README.md");

  // Pick Unpushed in the History, so the Diff stops showing one.txt; the keys stay in the History.
  tui.app.press("2");
  await tui.waitFor("Unpushed · 2 commits + uncommitted");
  tui.app.press("j");
  tui.app.press("enter");
  await loaded(tui);
  expect((await tui.text())).not.toContain("one.txt");
  expect(holdsKeys(await tui.text(), "2 History")).toBe(true);

  // `1` and `3` put the keys on the right pane without changing its scope or the left column.
  tui.app.press("1");
  expect(holdsKeys(await tui.text(), "3 Unpushed")).toBe(true);
  expect(showsPane(await tui.text(), "2 History")).toBe(true);
  expect(showsPane(await tui.text(), "4 Files")).toBe(true);
  expect(await tui.text()).not.toContain("one.txt");
  tui.app.press("2");
  tui.app.press("3");
  expect(holdsKeys(await tui.text(), "3 Unpushed")).toBe(true);
  expect(await tui.text()).not.toContain("one.txt");

  // `F` hides Files from the Diff, leaving the keys on the right; `4` shows Files and focuses it.
  tui.app.press("F");
  const filesHidden = await tui.text();
  expect(showsPane(filesHidden, "4 Files")).toBe(false);
  expect(filesHidden).toContain("4 Files");
  expect(holdsKeys(filesHidden, "3 Unpushed")).toBe(true);
  expect(store.setting(DIFF_TREE_SETTING)).toBe("hidden");
  tui.app.press("4");
  expect(holdsKeys(await tui.text(), "4 Files")).toBe(true);
  expect(store.setting(DIFF_TREE_SETTING)).toBe("shown");
  expect(await tui.text()).not.toContain("one.txt");

  // `H` hides History from Files without moving the keys; `2` shows it and focuses it.
  tui.app.press("H");
  const historyHidden = await tui.text();
  expect(showsPane(historyHidden, "2 History")).toBe(false);
  expect(holdsKeys(historyHidden, "4 Files")).toBe(true);
  expect(store.setting(LOCAL_HISTORY_SETTING)).toBe("hidden");
  expect(historyHidden).not.toContain("Unpushed · 2 commits");
  tui.app.press("2");
  expect(holdsKeys(await tui.text(), "2 History")).toBe(true);
  expect(store.setting(LOCAL_HISTORY_SETTING)).toBe("shown");
  expect(await tui.text()).not.toContain("one.txt");

  // `H` hides History from History, and the keys move to the right pane.
  tui.app.press("H");
  expect(holdsKeys(await tui.text(), "3 Unpushed")).toBe(true);
  expect(store.setting(LOCAL_HISTORY_SETTING)).toBe("hidden");

  // `gh`, `gf`, `go` and `gd` match 2, 4, 1 and 3 from the right pane, showing hidden panes.
  tui.app.press("g");
  tui.app.press("h");
  expect(holdsKeys(await tui.text(), "2 History")).toBe(true);
  expect(store.setting(LOCAL_HISTORY_SETTING)).toBe("shown");
  tui.app.press("g");
  tui.app.press("f");
  expect(holdsKeys(await tui.text(), "4 Files")).toBe(true);
  tui.app.press("g");
  tui.app.press("o");
  expect(holdsKeys(await tui.text(), "3 Unpushed")).toBe(true);
  tui.app.press("g");
  tui.app.press("d");
  expect(holdsKeys(await tui.text(), "3 Unpushed")).toBe(true);
  expect(await tui.text()).not.toContain("one.txt");
});

test("the wide page's Diff title names the scope it shows, with History hidden too", async () => {
  const tui = show({ columns: 160, rows: 40 });
  await tui.waitFor("README.md");
  expect(holdsKeys(await loaded(tui), "3 Diff ━")).toBe(true);

  // Each History entry under All changes, and the title its Diff takes.
  const picks = [
    "3 Unpushed ━",
    "3 Uncommitted ━",
    `3 commit ${tui.repo.localShas[0]!.slice(0, 7)} · three ━`,
    `3 commit ${tui.repo.localShas[1]!.slice(0, 7)} · two ━`,
  ];
  for (const title of picks) {
    tui.app.press("2");
    tui.app.press("j");
    tui.app.press("enter");
    tui.app.press("H");
    const shown = await loaded(tui);
    expect(shown).not.toContain("┌ 2 History");
    expect(holdsKeys(shown, title)).toBe(true);
  }

  tui.app.press("a");
  expect(holdsKeys(await loaded(tui), "3 Diff ━")).toBe(true);
});

test("a commit subject wider than the Diff pane is cut inside the pane's border", async () => {
  const repo = copyRepo();
  gitIn(repo.worktree, ["commit", "-q", "--no-verify", "-m", `Start ${"long ".repeat(40)}end`]);
  const head = gitIn(repo.worktree, ["rev-parse", "HEAD"]);
  const tui = show({ repo, columns: 150, rows: 30, snapshot: branchSnapshot(repo.worktree, { head }) });
  await tui.waitFor("README.md");
  await tui.press("2", head.slice(0, 7));
  for (let entry = 0; entry < 3; entry += 1) tui.app.press("j");
  tui.app.press("enter");
  const shown = await loaded(tui);
  const title = shown.split("\n").find((line) => line.includes("3 commit"));
  expect(title).toContain(`┌ 3 commit ${head.slice(0, 7)} · Start long long`);
  expect(title).toMatch(/… ┐$/);
});

test("the rail has no divider: width keys and a drag there move nothing", async () => {
  const store = openStore(":memory:", fakeClock());
  const tui = show({ store, columns: 200, rows: 30 });
  await tui.waitFor("README.md");
  tui.app.press("2");
  tui.app.press(">");
  const kept = store.setting(DIFF_TREE_WIDTH_SETTING);
  expect(kept).not.toBeNull();

  tui.app.press("H");
  tui.app.press("F");
  const rail = await tui.text();
  expect(showsPane(rail, "2 History")).toBe(false);
  expect(showsPane(rail, "4 Files")).toBe(false);
  expect(rail).toContain("H ┏ 3 Diff");

  // The width keys write nothing, and a press and drag where the divider stood move nothing.
  tui.app.press(">");
  tui.app.press("<");
  tui.app.press("=");
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe(kept);
  tui.app.input("\x1b[<0;60;10M");
  tui.app.input("\x1b[<32;70;10M");
  tui.app.input("\x1b[<0;60;10m");
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe(kept);
  expect(await tui.text()).toContain("H ┏ 3 Diff");
  // The right pane keeps the mouse.
  expect(tui.top().wantsMouse?.()).toBe(true);
});

test("in fewer than six rows one left pane opens, nothing is written, and both open once there is room", async () => {
  const store = openStore(":memory:", fakeClock());
  const tui = show({ store, columns: 160, rows: 8 });
  await tui.waitFor("README.md");
  const short = await tui.text();
  expect(showsPane(short, "2 History")).toBe(true);
  expect(showsPane(short, "4 Files")).toBe(false);
  expect(short).toContain("4 Files");
  expect(holdsKeys(short, "3 Diff")).toBe(true);
  expect(store.setting(DIFF_TREE_SETTING)).toBeNull();
  expect(store.setting(LOCAL_HISTORY_SETTING)).toBeNull();

  // With the keys on Files, Files opens and History folds to its title line.
  tui.app.press("4");
  const filesShort = await tui.text();
  expect(showsPane(filesShort, "4 Files")).toBe(true);
  expect(holdsKeys(filesShort, "4 Files")).toBe(true);
  expect(showsPane(filesShort, "2 History")).toBe(false);
  expect(filesShort).toContain("2 History · 5");
  expect(store.setting(DIFF_TREE_SETTING)).toBeNull();
  expect(store.setting(LOCAL_HISTORY_SETTING)).toBeNull();

  // Back on the right pane, History opens again and Files folds; nothing was written either way.
  tui.app.press("3");
  const rightShort = await tui.text();
  expect(showsPane(rightShort, "2 History")).toBe(true);
  expect(showsPane(rightShort, "4 Files")).toBe(false);

  // With room again both panes open.
  tui.app.resize(160, 30);
  const tall = await tui.text();
  expect(showsPane(tall, "2 History")).toBe(true);
  expect(showsPane(tall, "4 Files")).toBe(true);
  expect(store.setting(DIFF_TREE_SETTING)).toBeNull();
  expect(store.setting(LOCAL_HISTORY_SETTING)).toBeNull();
});

test("the Local branch page draws History over Files beside the Diff at every width", async () => {
  for (const columns of [80, 120, 149, 150]) {
    const tui = show({ columns, rows: 30 });
    const shown = await tui.waitFor("README.md");
    const lines = shown.split("\n");
    const historyLine = lines.findIndex((line) => /[┌┏] 2 History/.test(line));
    const filesLine = lines.findIndex((line) => /[┌┏] 4 Files/.test(line));
    const history = historyBox(shown);
    const files = boxOf(shown, "4 Files");
    const diff = boxOf(shown, "3 Diff");

    expect(shown).toContain("Home › acme/widgets › feature");
    expect(shown).toContain("2 History · 5");
    expect(shown).not.toContain("3 All changes");
    expect(historyLine).toBeGreaterThan(0);
    expect(filesLine).toBeGreaterThan(historyLine);
    expect(history.x).toBe(files.x);
    expect(history.x + history.width).toBeLessThan(diff.x);
    expect(files.x + files.width).toBeLessThan(diff.x);
    expect(holdsKeys(shown, "3 Diff")).toBe(true);
    expect(tui.top().wantsMouse?.()).toBe(true);
    tui.stop();
  }
});

test("at 120 columns the Local branch page answers tab, 1-4, H, F, < > = and a divider drag", async () => {
  const store = openStore(":memory:", fakeClock());
  const tui = show({ store, columns: 120, rows: 30 });
  await tui.waitFor("README.md");
  expect(tui.openBranch()).toEqual({ repo: "acme/widgets", branch: "feature" });
  expect(tui.top().wantsMouse?.()).toBe(true);

  // Tab walks History, Files and the Diff, and Shift+Tab walks back.
  tui.app.press("tab");
  expect(holdsKeys(await tui.text(), "2 History")).toBe(true);
  tui.app.press("tab");
  expect(holdsKeys(await tui.text(), "4 Files")).toBe(true);
  tui.app.press("tab");
  expect(holdsKeys(await tui.text(), "3 Diff")).toBe(true);
  tui.app.press("shift+tab");
  expect(holdsKeys(await tui.text(), "4 Files")).toBe(true);
  tui.app.press("shift+tab");
  expect(holdsKeys(await tui.text(), "2 History")).toBe(true);

  // 1 to 4 focus the Diff, History, Diff and Files.
  for (const [key, holds] of [
    ["1", "3 Diff"],
    ["2", "2 History"],
    ["3", "3 Diff"],
    ["4", "4 Files"],
  ] as const) {
    tui.app.press(key);
    expect(holdsKeys(await tui.text(), holds)).toBe(true);
  }

  // H hides History while Files keeps the keys, then shows it again.
  tui.app.press("H");
  const noHistory = await tui.text();
  expect(showsPane(noHistory, "2 History")).toBe(false);
  expect(store.setting(LOCAL_HISTORY_SETTING)).toBe("hidden");
  expect(holdsKeys(noHistory, "4 Files")).toBe(true);
  tui.app.press("H");
  expect(showsPane(await tui.text(), "2 History")).toBe(true);

  // F hides Files, moving the keys to the Diff, then shows it again.
  tui.app.press("F");
  const noFiles = await tui.text();
  expect(showsPane(noFiles, "4 Files")).toBe(false);
  expect(store.setting(DIFF_TREE_SETTING)).toBe("hidden");
  expect(holdsKeys(noFiles, "3 Diff")).toBe(true);
  tui.app.press("F");
  expect(showsPane(await tui.text(), "4 Files")).toBe(true);

  // < and > resize the left column, and = restores its share.
  const initial = historyBox(await tui.text()).width;
  tui.app.press(">");
  expect(historyBox(await tui.text()).width).toBe(initial + 4);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe(String(initial + 4));
  tui.app.press("<");
  tui.app.press("<");
  expect(historyBox(await tui.text()).width).toBe(initial - 4);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe(String(initial - 4));
  tui.app.press("=");
  expect(historyBox(await tui.text()).width).toBe(initial);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("");

  // A divider drag at 120 columns moves the split and lets go remembered.
  const before = historyBox(await tui.text());
  const edge = before.x + before.width + 1;
  tui.app.input(`\x1b[<0;${edge};10M`);
  tui.app.input(`\x1b[<32;${edge + 12};10M`);
  expect(historyBox(await tui.text()).width).toBe(before.width + 12);
  tui.app.input(`\x1b[<0;${edge + 12};10m`);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe(String(before.width + 12));

  // Picking a scope in History leaves the keys in History at 120 columns.
  tui.app.press("2");
  tui.app.press("j");
  tui.app.press("enter");
  await loaded(tui);
  const chosen = await tui.text();
  expect(chosen).toContain("3 Unpushed");
  expect(holdsKeys(chosen, "2 History")).toBe(true);
  expect(tui.openBranch()).toEqual({ repo: "acme/widgets", branch: "feature" });
  tui.stop();
  expect(tui.openBranch()).toBeNull();
});

test("every direct key the Local branch page answers spends the Diff's held z", async () => {
  const cases: ReadonlyArray<readonly [string, readonly string[]]> = [
    ["1", ["1"]],
    ["2 and 3", ["2", "3"]],
    ["3", ["3"]],
    ["4 and 3", ["4", "3"]],
    ["tab", ["tab", "tab", "tab"]],
    ["H", ["H"]],
    ["F", ["F"]],
    ["<", ["<"]],
    [">", [">"]],
    ["=", ["="]],
  ];
  for (const [name, keys] of cases) {
    const tui = show({ columns: 120, rows: 30 });
    expect(await tui.waitFor("README.md")).toContain("▾ README.md");
    tui.app.press("z");
    for (const key of keys) tui.app.press(key);
    tui.app.press("space");
    const folded = await tui.text();
    expect({ name, folded: folded.includes("▸ README.md"), body: folded.includes("+unstaged") }).toEqual({
      name,
      folded: true,
      body: false,
    });
  }
});

test("the 120-column Local branch page's help names the panes and chords it answers", async () => {
  const tui = show({ columns: 120, rows: 30 });
  await tui.waitFor("README.md");
  const shortcuts = tui.top().help().flatMap((section) => section.entries.flatMap(([shortcut]) => shortcut.split(/\s+/)));
  expect(shortcuts).toEqual(expect.arrayContaining(["1", "2", "3", "4", "go", "gh", "gd", "gf", "tab", "H", "F", "<", ">", "="]));
  expect(tui.top().helpTitle?.()).toBe("Keys on the Diff");
  tui.stop();
});

test("the Local branch page draws inside a terminal under 60 columns", async () => {
  const tui = show({ columns: 40, rows: 20 });
  const shown = await tui.waitFor("3 Diff");
  await tui.ready();
  const lines = (await tui.text()).split("\n");
  expect(lines.every((line) => line.length <= 40)).toBe(true);
  for (const title of ["2 History", "4 Files", "3 Diff"]) {
    const box = boxOf(shown, title);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(40);
  }
  tui.app.resize(40, 8);
  const short = (await tui.text()).split("\n");
  expect(short.length).toBeLessThanOrEqual(8);
  expect(short.every((line) => line.length <= 40)).toBe(true);
});

test("the history pane hides and shows with H, and the store remembers it", async () => {
  const store = openStore(":memory:", fakeClock());
  const tui = show({ store });
  await tui.waitFor("README.md");
  const shown = await tui.waitFor("Unpushed · 2 commits + uncommitted");
  expect(shown).toContain("2 History · 5");

  tui.app.press("H");
  const hidden = await tui.text();
  expect(hidden).not.toContain("Unpushed");
  expect(showsPane(hidden, "2 History")).toBe(false);
  expect(hidden).toContain("2 History · 5");
  expect(hidden).toContain("3 Diff");
  expect(hidden).toContain("README.md");
  expect(store.setting(LOCAL_HISTORY_SETTING)).toBe("hidden");
  expect(tui.top().helpTitle?.()).toBe("Keys on the Diff");

  // `tab` skips the hidden History and moves the keys to Files; the History stays folded.
  tui.app.press("tab");
  expect(holdsKeys(await tui.text(), "4 Files")).toBe(true);
  expect(await tui.text()).not.toContain("Unpushed");

  // `2` shows the History pane again, focused.
  tui.app.press("2");
  const back = await tui.waitFor("Unpushed · 2 commits + uncommitted");
  expect(showsPane(back, "2 History")).toBe(true);
  expect(store.setting(LOCAL_HISTORY_SETTING)).toBe("shown");
  expect(tui.top().helpTitle?.()).toBe("Keys on the History");

  // H hides it while the History holds the keys, which move to the Diff.
  tui.app.press("H");
  expect(await tui.text()).not.toContain("Unpushed");
  expect(tui.top().helpTitle?.()).toBe("Keys on the Diff");
  tui.stop();

  // The store's hidden choice opens the next page after the same choice at any width: the
  // 120-column page folds History too, and `2` shows it again, focused.
  const wide = show({ store });
  expect(await wide.waitFor("README.md")).not.toContain("Unpushed");
  wide.stop();
  const narrow = show({ store, columns: 120, rows: 30 });
  const narrowShown = await narrow.waitFor("README.md");
  expect(narrowShown).toContain("2 History · 5");
  expect(showsPane(narrowShown, "2 History")).toBe(false);
  const opened = await narrow.press("2", "Unpushed · 2 commits");
  expect(opened).toContain("2 History · 5");
  expect(showsPane(opened, "2 History")).toBe(true);
  narrow.stop();
});

test("< and > resize the left column, = restores its share, and the store keeps the width", async () => {
  const store = openStore(":memory:", fakeClock());
  const tui = show({ store });
  await tui.waitFor("README.md");
  const initial = historyBox(await tui.waitFor("Unpushed · 2 commits + uncommitted")).width;
  expect(initial).toBe(59);

  tui.app.press("2");
  tui.app.press(">");
  const wider = await tui.text();
  expect(historyBox(wider).width).toBe(initial + 4);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe(String(initial + 4));

  tui.app.press("<");
  tui.app.press("<");
  const narrower = await tui.text();
  expect(historyBox(narrower).width).toBe(initial - 4);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe(String(initial - 4));

  tui.app.press("=");
  const reset = await tui.text();
  expect(historyBox(reset).width).toBe(initial);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("");

  // On the Diff the same keys resize the left column, the one width for both left panes.
  tui.app.press("3");
  tui.app.press(">");
  await tui.waitFor("README.md");
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe(String(initial + 4));
  expect(historyBox(await tui.text()).width).toBe(initial + 4);
  tui.stop();

  // The remembered width opens the next page, and a value that is no number is the share.
  const kept = openStore(":memory:", fakeClock());
  kept.putSetting(DIFF_TREE_WIDTH_SETTING, "30");
  const keptPage = show({ store: kept });
  expect(historyBox(await keptPage.waitFor("README.md")).width).toBe(30);
  keptPage.stop();

  const odd = openStore(":memory:", fakeClock());
  odd.putSetting(DIFF_TREE_WIDTH_SETTING, "wide");
  const oddPage = show({ store: odd });
  expect(historyBox(await oddPage.waitFor("README.md")).width).toBe(initial);
  oddPage.stop();
});

test("the left column keeps 20 columns and the Diff keeps 40, by the keys and a remembered width", async () => {
  const store = openStore(":memory:", fakeClock());
  const tui = show({ store });
  await tui.waitFor("README.md");
  tui.app.press("2");
  for (let step = 0; step < 20; step += 1) tui.app.press("<");
  const narrowest = await tui.text();
  expect(historyBox(narrowest).width).toBe(20);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("20");

  for (let step = 0; step < 40; step += 1) tui.app.press(">");
  const widest = await tui.text();
  // 200 columns less the frame's two margins, the one between the panes and the Diff's 40.
  expect(historyBox(widest).width).toBe(157);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe("157");
  tui.stop();

  const smallStore = openStore(":memory:", fakeClock());
  smallStore.putSetting(DIFF_TREE_WIDTH_SETTING, "5");
  const small = show({ store: smallStore });
  expect(historyBox(await small.waitFor("README.md")).width).toBe(20);
  small.stop();

  const largeStore = openStore(":memory:", fakeClock());
  largeStore.putSetting(DIFF_TREE_WIDTH_SETTING, "200");
  const large = show({ store: largeStore });
  expect(historyBox(await large.waitFor("README.md")).width).toBe(157);
  large.stop();
});

test("a press on the left column's divider takes the drag, moves the split, and lets go remembered", async () => {
  const store = openStore(":memory:", fakeClock());
  const tui = show({ store });
  await tui.waitFor("README.md");
  const before = historyBox(await tui.waitFor("Unpushed · 2 commits + uncommitted"));
  expect(before.width).toBe(59);

  // The left button goes down on the blank column between the column and the Diff: the mouse's
  // column is the edge's own plus one. A drag 12 columns right gives the left column 12 more, and
  // letting go remembers the 71 it keeps.
  const edge = before.x + before.width + 1;
  tui.app.input(`\x1b[<0;${edge};10M`);
  tui.app.input(`\x1b[<32;${edge + 12};10M`);
  const moved = await tui.text();
  expect(historyBox(moved).width).toBe(before.width + 12);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBeNull();
  tui.app.input(`\x1b[<0;${edge + 12};10m`);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe(String(before.width + 12));

  // A press off the edge, and a drag no button holds, move nothing.
  tui.app.input("\x1b[<0;10;10M");
  tui.app.input("\x1b[<32;60;10M");
  tui.app.input("\x1b[<0;10;10m");
  expect(historyBox(await tui.text()).width).toBe(before.width + 12);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe(String(before.width + 12));

  // Hiding the History keeps the same divider between the Files pane and the Diff, and the width
  // the column came to; showing it again leaves that width where it stood.
  tui.app.press("H");
  const hidden = await tui.text();
  expect(showsPane(hidden, "2 History")).toBe(false);
  const files = boxOf(hidden, "4 Files");
  expect(files.width).toBe(before.width + 12);
  tui.app.press("H");
  const shown = await tui.waitFor("2 History");
  expect(historyBox(shown).width).toBe(before.width + 12);
  tui.app.input(`\x1b[<32;${files.x + files.width + 16};10M`);
  expect(historyBox(await tui.text()).width).toBe(before.width + 12);
});

test("Debug's ctrl-o ends a drag on the Local branch page's divider", async () => {
  const store = openStore(":memory:", fakeClock());
  const tui = show({ store, debug: true });
  await tui.waitFor("README.md");
  const before = historyBox(await tui.waitFor("Unpushed · 2 commits + uncommitted"));
  const edge = before.x + before.width + 1;

  // A press holds the divider; Debug answers ctrl-o ahead of the page, and escape leaves its pointer.
  tui.app.input(`\x1b[<0;${edge};10M`);
  tui.app.press("ctrl+o");
  tui.app.press("escape");
  await tui.text();
  // ctrl-o ended the drag: a later drag moves nothing and a release stores no width.
  tui.app.input(`\x1b[<32;${edge + 12};10M`);
  expect(historyBox(await tui.text()).width).toBe(before.width);
  tui.app.input(`\x1b[<0;${edge + 12};10m`);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBeNull();
});

test("a key that opens Help or Search ends a drag on the Local branch page's divider", async () => {
  const store = openStore(":memory:", fakeClock());
  const tui = show({ store });
  await tui.waitFor("README.md");
  const before = historyBox(await tui.waitFor("Unpushed · 2 commits + uncommitted"));
  const edge = before.x + before.width + 1;

  for (const key of ["?", "/"]) {
    // A press holds the divider, then a key opens Help or Search over the page and closes it again.
    tui.app.input(`\x1b[<0;${edge};10M`);
    tui.app.press(key);
    tui.app.press("escape");
    await tui.text();
    // The drag ended with that key: a later drag moves nothing and a release stores no width.
    tui.app.input(`\x1b[<32;${edge + 12};10M`);
    expect(historyBox(await tui.text()).width).toBe(before.width);
    tui.app.input(`\x1b[<0;${edge + 12};10m`);
    expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBeNull();
  }

  // A new press after a key drags again and stores the width.
  tui.app.input(`\x1b[<0;${edge};10M`);
  tui.app.input(`\x1b[<32;${edge + 12};10M`);
  expect(historyBox(await tui.text()).width).toBe(before.width + 12);
  tui.app.input(`\x1b[<0;${edge + 12};10m`);
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).toBe(String(before.width + 12));
});

test("a Note the Local page cannot write is an Error notice", async () => {
  const store = storeFor();
  const tui = show({ store });
  await tui.waitFor("README.md");

  tui.app.press("g");
  tui.app.press("g");
  for (let row = 0; row < 4; row += 1) tui.app.press("j");
  tui.app.press("c");
  tui.app.type("never saved");
  store.untrack("acme/widgets");
  tui.app.press("ctrl+s");

  const refused = await tui.waitFor("not tracked");
  expect(refused).toContain("╭  Error  ");
  expect(refused).toContain("Note not saved: acme/widgets is not tracked");
  expect(refused.split("\n").at(-1)).not.toContain("not tracked");
});

test("the Diff shows All changes with untracked files, and History picks each scope's Diff", async () => {
  const tui = show();
  const shown = await tui.waitFor("README.md");

  expect(shown).toContain("3 Diff");
  expect(shown).toContain("2 History · 5");
  for (const file of ["README.md", "assets/logo.bin", "one.txt", "three.txt", "staged.txt", "untracked.txt"]) {
    expect(shown).toContain(file);
  }
  expect(shown).not.toContain("ignored.txt");
  // The History beside the Diff lists what it can pick, then the local commits newest first.
  expect(shown).toContain("Unpushed · 2 commits + uncommitted");
  expect(shown).toContain("Uncommitted");
  const newest = shown.indexOf(tui.repo.localShas[0]!.slice(0, 7));
  const older = shown.indexOf(tui.repo.localShas[1]!.slice(0, 7));
  const pushed = shown.indexOf(tui.repo.pushedSha.slice(0, 7));
  expect(newest).toBeGreaterThan(0);
  expect(older).toBeGreaterThan(newest);
  expect(pushed).toBeGreaterThan(older);

  await tui.press("2", "Unpushed · 2 commits + uncommitted");

  // Unpushed: the two local commits and the working tree, against origin/feature.
  await tui.press("j", "Unpushed · 2 commits + uncommitted");
  tui.app.press("enter");
  let after = await loaded(tui);
  expect(after).not.toContain("one.txt");
  expect(after).toContain("3 Unpushed");
  for (const file of ["README.md", "assets/logo.bin", "three.txt", "staged.txt", "untracked.txt"]) {
    expect(after).toContain(file);
  }

  // Uncommitted: HEAD to the working tree, staged, unstaged and untracked together.
  await tui.press("j", "Uncommitted");
  tui.app.press("enter");
  after = await loaded(tui);
  expect(after).not.toContain("one.txt");
  expect(after).not.toContain("three.txt");
  for (const file of ["staged.txt", "untracked.txt", "README.md"]) {
    expect(after).toContain(file);
  }

  // A local commit: its own diff against its parent.
  const sha = tui.repo.headSha.slice(0, 7);
  await tui.press("j", sha);
  tui.app.press("enter");
  after = await loaded(tui);
  expect(after).not.toContain("staged.txt");
  expect(after).toContain("three.txt");

  // `a` comes back to the whole branch.
  tui.app.press("a");
  after = await loaded(tui);
  expect(after).toContain("one.txt");
  expect(after).toContain("3 Diff");
  expect(after).toContain("README.md");
});

test("Unpushed hides when there is no last pushed commit, and when it equals the base", async () => {
  const first = show({ snapshot: branchSnapshot(base.worktree, { lastPushed: null, unpushedCount: 0 }) });
  await first.waitFor("README.md");
  const firstText = await first.press("2", "All changes");
  expect(firstText).not.toContain("Unpushed");

  const second = show({ snapshot: branchSnapshot(base.worktree, { lastPushed: "origin/main", unpushedCount: 0 }) });
  await second.waitFor("README.md");
  const secondText = await second.press("2", "All changes");
  expect(secondText).not.toContain("Unpushed");
});

test("Uncommitted hides when the worktree is clean", async () => {
  const repo = copyRepo();
  gitIn(repo.worktree, ["reset", "--hard", "HEAD"]);
  gitIn(repo.worktree, ["clean", "-fd"]);
  const tui = show({ repo, snapshot: branchSnapshot(repo.worktree, { dirty: false }) });
  await tui.waitFor("README.md");
  const shown = await tui.press("2", "All changes");
  expect(shown).not.toContain("Uncommitted");
  expect(shown).toContain("Unpushed · 2 commits");
});

test("a fallback Unpushed says which origin ref it compares against", async () => {
  const tui = show({ snapshot: branchSnapshot(base.worktree, { lastPushedFallback: true }) });
  const shown = await tui.waitFor("Unpushed · 2 commits + uncommitted");
  expect(shown).toContain("vs origin/feature (PR head not fetched)");
  await tui.press("2", "Unpushed · 2 commits + uncommitted");
  await tui.press("j", "Unpushed · 2 commits + uncommitted");
  tui.app.press("enter");
  const picked = await loaded(tui);
  expect(picked).not.toContain("one.txt");
  expect(picked).toContain("3 vs origin/feature (PR head not fetched)");
  expect(picked).toContain("staged.txt");
});

test("a missing PR head and origin ref leaves Unpushed with nothing to pick", async () => {
  const tui = show({
    snapshot: branchSnapshot(base.worktree, {
      lastPushed: null,
      lastPushedFallback: false,
      prHeadMissing: true,
      unpushedCount: 0,
    }),
  });
  const shown = await tui.waitFor("PR head not fetched — run git fetch");
  expect(shown).toContain("3 Diff");
  await tui.press("2", "PR head not fetched — run git fetch");
  await tui.press("j", "PR head not fetched — run git fetch");
  tui.app.press("enter");
  const after = await loaded(tui);
  expect(after).toContain("README.md");
  expect(after).not.toContain("3 PR head not fetched");
});

test("a change on disk redraws the open page, and R reloads its clone and current scope", async () => {
  const repo = copyRepo();
  const tui = show({ repo, snapshot: branchSnapshot(repo.worktree) });
  await tui.waitFor("README.md");

  await Bun.write(`${repo.worktree}/four.txt`, "four\n");
  await tui.refresh();
  const shown = await tui.waitFor("four.txt");
  expect(shown).toContain("four.txt");

  await Bun.write(`${repo.worktree}/five.txt`, "five\n");
  const reloaded = await tui.press("R", "five.txt");
  expect(reloaded).toContain("five.txt");
  await tui.ready();
});

/** Thirty numbered lines, with some of them replaced. */
const numbered = (changed: Record<number, string> = {}): string =>
  Array.from({ length: 30 }, (_, at) => `${changed[at + 1] ?? `line ${at + 1}`}\n`).join("");

test("an edit on disk keeps the Diff's rows on screen, its scroll and its folds", async () => {
  const repo = copyRepo();
  await Bun.write(`${repo.worktree}/untracked.txt`, numbered());
  const tui = show({ repo, snapshot: branchSnapshot(repo.worktree), store: storeFor(), rows: 20 });
  await tui.waitFor("README.md");
  tui.app.press("space");
  expect(await tui.text()).not.toContain("+unstaged");
  tui.app.type("G");
  expect(await tui.text()).toContain("+line 30");

  // Two lines more above the cursor, and one changed.
  await Bun.write(`${repo.worktree}/untracked.txt`, `new a\nnew b\n${numbered({ 28: "edited" })}`);
  await tui.refresh();
  const during = await tui.text();
  expect(during).not.toContain("loading…");
  expect(during).toContain("+line 30");
  const after = await tui.waitFor("+edited");
  expect(after).toContain("+line 30");

  tui.app.press("g");
  tui.app.press("g");
  const folded = await tui.text();
  expect(folded).toContain("▸ README.md");
  expect(folded).not.toContain("+unstaged");
  await tui.ready();
});

test("an edit on disk keeps the Note being written, on the lines it was opened on", async () => {
  const repo = copyRepo();
  const store = openStore(":memory:", fakeClock());
  store.putSetting(DIFF_VIEW_SETTING, "stacked");
  const tui = show({ repo, snapshot: branchSnapshot(repo.worktree), store });
  await tui.waitFor("README.md");
  tui.app.press("3");
  for (let row = 0; row < 4; row += 1) tui.app.press("j");
  tui.app.press("c");
  tui.app.type("half a tho");

  await Bun.write(`${repo.worktree}/README.md`, "hello\ntwo\nunstaged\nmore\n");
  await tui.refresh();
  tui.app.type("ug");
  // The composer covers the Diff, so the Files pane says when the new read landed.
  await tui.waitFor("+3 −0");
  tui.app.type("ht");
  expect(await tui.text()).toContain("half a thought");
  tui.app.press("ctrl+s");
  await tui.waitFor("half a thought");
  expect(store.notesOn(localBranchSubject("acme/widgets", "feature"))).toMatchObject([
    { body: "half a thought", location: { path: "README.md", firstLine: 3, lastLine: 3 } },
  ]);
  await tui.ready();
});

/** The box on screen whose top border names `title`: where its left corner sits and how many
 * columns it spans. */
const boxOf = (shown: string, title: string): { x: number; width: number } => {
  for (const line of shown.split("\n")) {
    for (const match of line.matchAll(/[┌┏][^┐┓]*[┐┓]/g)) {
      if (match[0].includes(title)) return { x: match.index ?? 0, width: match[0].length };
    }
  }
  return { x: -1, width: -1 };
};

/** The History pane's box on screen. */
const historyBox = (shown: string): { x: number; width: number } => boxOf(shown, "2 History");

/** A Store whose Diffs draw stacked rows with the file tree hidden, so a row's number is its line. */
const storeFor = (): Store => {
  const store = openStore(":memory:", fakeClock());
  store.putSetting(DIFF_TREE_SETTING, "hidden");
  store.putSetting(DIFF_VIEW_SETTING, "stacked");
  return store;
};

/** Presses the keys that write a Note `rows` rows down the Diff, and waits for its body on screen. */
const writeAt = async (tui: LocalTui, rows: number, body: string): Promise<string> => {
  tui.app.press("g");
  tui.app.press("g");
  for (let row = 0; row < rows; row += 1) tui.app.press("j");
  tui.app.press("c");
  tui.app.type(body);
  tui.app.press("ctrl+s");
  return tui.waitFor(body);
};

test("a Local Note composer keeps its text and the keys as the page resizes across 150 columns both ways", async () => {
  const store = storeFor();
  const tui = show({ store, columns: 160, rows: 30 });
  await tui.waitFor("README.md");

  tui.app.press("g");
  tui.app.press("g");
  for (let row = 0; row < 4; row += 1) tui.app.press("j");
  tui.app.press("c");
  tui.app.type("Local line");
  expect(await tui.text()).toContain("Note on README.md line 3");
  expect(await tui.text()).toContain("Local line");

  // Narrowing below 150 keeps the composer over the Diff and the keys in it: `2` is typed into the
  // body instead of switching the page to its History tab.
  tui.app.resize(120, 30);
  expect(await tui.text()).toContain("Note on README.md line 3");
  expect(await tui.text()).toContain("Local line");
  tui.app.press("2");
  expect(await tui.text()).toContain("Local line2");
  expect(await tui.text()).toContain("Note on README.md line 3");

  // Widening back to 150 columns or more keeps the box and what was typed in it: `1` is typed into
  // the body instead of focusing the right pane's Diff.
  tui.app.resize(160, 30);
  expect(await tui.text()).toContain("Local line2");
  expect(await tui.text()).toContain("Note on README.md line 3");
  tui.app.press("1");
  expect(await tui.text()).toContain("Local line21");
  expect(await tui.text()).toContain("Note on README.md line 3");
  await tui.ready();
});

test("a Local Note composer with no room closes and takes no keys at every height", async () => {
  for (const columns of [80, 160]) {
    for (let rows = 1; rows <= 6; rows += 1) {
      const at = `${columns}x${rows}`;
      const store = storeFor();
      const tui = show({ store, columns: 160, rows: 30 });
      await tui.waitFor("README.md");
      tui.app.press("g");
      tui.app.press("g");
      for (let row = 0; row < 4; row += 1) tui.app.press("j");
      tui.app.press("c");
      tui.app.type("draft");
      expect(await tui.text(), at).toContain("Note on README.md line 3");

      tui.app.resize(columns, rows);
      const resized = await tui.text();
      expect(resized, at).not.toContain("Note on README.md line 3");
      expect(resized.includes(COMPOSER_LINE), `${at} footer`).toBe(false);

      tui.app.type("x");
      expect(await tui.text(), `${at} hidden`).not.toContain("draftx");
      tui.app.press("ctrl+s");
      expect(store.notesOn(localBranchSubject("acme/widgets", "feature")), `${at} unsaved`).toHaveLength(0);
      await tui.ready();
    }
  }
});

test("a Note written on Uncommitted anchors to the working tree and shows on All changes and Unpushed", async () => {
  const store = storeFor();
  const tui = show({ store });
  await tui.waitFor("README.md");

  await tui.press("2", "Uncommitted");
  await tui.press("j", "Uncommitted");
  await tui.press("j", "Uncommitted");
  tui.app.press("enter");
  await loaded(tui);
  await tui.press("3", "README.md");
  const written = await writeAt(tui, 4, "Does this retry?");
  expect(written).toContain("Does this retry?");
  expect(written).not.toContain("Outdated");

  const subject = localBranchSubject("acme/widgets", "feature");
  const notes = store.notesOn(subject);
  expect(notes).toHaveLength(1);
  expect(notes[0]).toMatchObject({
    subject,
    anchor: WORKING_TREE_ANCHOR,
    location: { path: "README.md", side: "new", firstLine: 3, lastLine: 3, lines: ["unstaged"] },
    body: "Does this retry?",
  });

  await tui.press("a", "one.txt");
  await loaded(tui);
  const allText = await tui.text();
  expect(allText).toContain("3 Diff");
  expect(allText).toContain("Does this retry?");
  expect(allText).not.toContain("Outdated");

  await tui.press("2", "All changes");
  tui.app.press("g");
  tui.app.press("g");
  await tui.press("j", "Unpushed · 2 commits + uncommitted");
  tui.app.press("enter");
  await loaded(tui);
  const unpushed = await tui.press("3", "Does this retry?");
  expect(unpushed).toContain("3 Unpushed");
  expect(unpushed).toContain("Does this retry?");
  expect(unpushed).not.toContain("Outdated");
});

test("a working-tree Note goes Outdated once its lines change in the working tree", async () => {
  const repo = copyRepo();
  const tui = show({ repo, snapshot: branchSnapshot(repo.worktree), store: storeFor() });
  await tui.waitFor("README.md");
  await writeAt(tui, 4, "This line moves.");

  await Bun.write(`${repo.worktree}/README.md`, "hello\ntwo\nunstaged changed\n");
  const shown = await tui.press("R", "Outdated");
  expect(shown).toContain("unstaged changed");
  expect(shown).toContain("This line moves.");
  expect(shown.indexOf("Outdated")).toBeLessThan(shown.indexOf("This line moves."));
  await tui.ready();
});

test("c writes Notes on a local commit's Diff, anchored to the commit and its parent", async () => {
  const repo = copyRepo();
  gitIn(repo.worktree, ["reset", "--hard", "HEAD"]);
  gitIn(repo.worktree, ["clean", "-fd"]);
  await Bun.write(`${repo.worktree}/one.txt`, "changed\n");
  gitIn(repo.worktree, ["add", "one.txt"]);
  gitIn(repo.worktree, ["commit", "-q", "-m", "edit one", "--no-verify"]);
  const edited = gitIn(repo.worktree, ["rev-parse", "HEAD"]);
  const store = storeFor();
  const tui = show({
    repo,
    snapshot: branchSnapshot(repo.worktree, { head: edited, unpushedCount: 3, dirty: false }),
    store,
  });
  await tui.waitFor("README.md");

  const short = edited.slice(0, 7);
  await tui.press("2", short);
  await tui.press("j", short);
  await tui.press("j", short);
  tui.app.press("enter");
  await loaded(tui);
  await tui.press("3", "changed");
  await writeAt(tui, 3, "Right on the commit");
  await writeAt(tui, 2, "Left on the commit");

  const subject = localBranchSubject("acme/widgets", "feature");
  const notes = store.notesOn(subject);
  expect(notes).toHaveLength(2);
  expect(notes[0]).toMatchObject({
    subject,
    anchor: edited,
    location: { path: "one.txt", side: "new", firstLine: 1, lastLine: 1, lines: ["changed"] },
    body: "Right on the commit",
  });
  expect(notes[1]).toMatchObject({
    subject,
    anchor: repo.headSha,
    location: { path: "one.txt", side: "old", firstLine: 1, lastLine: 1, lines: ["one"] },
    body: "Left on the commit",
  });
  const shown = await tui.waitFor("Left on the commit");
  expect(shown).toContain("Right on the commit");
});

test("a Local branch's Notes survive a recreated worktree of the same branch", async () => {
  const repo = copyRepo();
  const store = storeFor();
  const first = show({ repo, snapshot: branchSnapshot(repo.worktree), store });
  await first.waitFor("README.md");
  await writeAt(first, 4, "Written on the branch, 2 R.");
  first.stop();

  gitIn(repo.main, ["worktree", "remove", "--force", repo.worktree]);
  const moved = join(repo.root, "feature-recreated");
  gitIn(repo.main, ["worktree", "add", "-q", moved, "feature"]);
  await Bun.write(`${moved}/README.md`, "hello\ntwo\nunstaged\n");
  await Bun.write(`${moved}/staged.txt`, "staged\n");
  gitIn(moved, ["add", "staged.txt"]);
  await Bun.write(`${moved}/untracked.txt`, "untracked\n");

  const second = show({ repo, snapshot: branchSnapshot(moved), store });
  const shown = await second.waitFor("Written on the branch, 2 R.");
  expect(shown).not.toContain("Outdated");
  const notes = store.notesOn(localBranchSubject("acme/widgets", "feature"));
  expect(notes).toHaveLength(1);
  expect(notes[0]?.body).toBe("Written on the branch, 2 R.");
  second.stop();
});

test("a left-side Note anchors to the scope's old version: merge-base, last pushed sha and HEAD", async () => {
  const repo = copyRepo();
  await Bun.write(`${repo.worktree}/README.md`, "hello!\ntwo\nunstaged\n");
  const subject = localBranchSubject("acme/widgets", "feature");
  const snapshot = (): LocalBranchSnapshot => branchSnapshot(repo.worktree);

  const all = show({ repo, snapshot: snapshot(), store: storeFor() });
  await all.waitFor("README.md");
  await writeAt(all, 2, "Old side on all changes.");
  expect(all.store.notesOn(subject)[0]?.anchor).toBe(repo.baseSha);
  all.stop();

  const unpushed = show({ repo, snapshot: snapshot(), store: storeFor() });
  await unpushed.waitFor("README.md");
  await unpushed.press("2", "Unpushed · 2 commits + uncommitted");
  await unpushed.press("j", "Unpushed · 2 commits + uncommitted");
  unpushed.app.press("enter");
  await loaded(unpushed);
  await unpushed.press("3", "hello!");
  await writeAt(unpushed, 2, "Old side on unpushed.");
  expect(unpushed.store.notesOn(subject)[0]?.anchor).toBe(repo.pushedSha);
  unpushed.stop();

  const uncommitted = show({ repo, snapshot: snapshot(), store: storeFor() });
  await uncommitted.waitFor("README.md");
  await uncommitted.press("2", "Uncommitted");
  await uncommitted.press("j", "Uncommitted");
  await uncommitted.press("j", "Uncommitted");
  uncommitted.app.press("enter");
  await loaded(uncommitted);
  await uncommitted.press("3", "hello!");
  await writeAt(uncommitted, 2, "Old side on uncommitted.");
  expect(uncommitted.store.notesOn(subject)[0]?.anchor).toBe(repo.headSha);
  uncommitted.stop();
});

test("the wheel moves a list's cursor and scrolls the Diff, each under the pointer", async () => {
  const repo = copyRepo();
  for (let i = 0; i < 12; i++) gitIn(repo.worktree, ["commit", "-q", "--no-verify", "--allow-empty", "-m", `Step ${i}`]);
  for (let i = 10; i < 50; i++) await Bun.write(`${repo.worktree}/file${i}.txt`, "one\n");
  const tui = show({ repo, snapshot: branchSnapshot(repo.worktree), store: storeFor() });
  await tui.waitFor("file10.txt");
  await tui.waitFor("Step 11");

  // Each pane is named by a row near its top: the History's and the patch's by their words, the tree's
  // by its place under the title and the totals. The keys are with the Diff throughout.
  const wheels = async (drawn: string, below: number) => {
    const before = (await tui.text()).split("\n");
    const y = before.findIndex((line) => line.includes(drawn)) + below;
    const x = before[y - below]!.indexOf(drawn);
    tui.app.wheel(x, y, "down");
    const after = (await tui.text()).split("\n");
    expect(after[y]!.slice(x, x + 30), drawn).toBe(before[y + 3]!.slice(x, x + 30));
  };
  await wheels("hello", 0);
  // Over a list a report is one `j`, and the keys stay with the Diff. Enough reports to scroll it.
  const over = async (list: string, words: string, below: number) => {
    const frame = async (...keys: string[]) => {
      for (const key of keys) {
        tui.app.press(key);
        await tui.text();
      }
      return tui.text();
    };
    const before = await frame();
    const down = await frame(list, ...Array<string>(12).fill("j"), "3");
    expect(down, words).not.toBe(before);
    expect(await frame(list, ...Array<string>(12).fill("k"), "3"), words).toBe(before);
    const lines = before.split("\n");
    const y = lines.findIndex((line) => line.includes(words));
    for (let i = 0; i < 12; i++) tui.app.wheel(lines[y]!.indexOf(words), y + below, "down");
    expect(await tui.text(), words).toBe(down);
  };
  await over("2", "All changes", 0);
  // The Files tree is folded until it has had the keys, and takes the patch's file as they leave.
  tui.app.press("4");
  tui.app.press("3");
  await tui.text();
  const at = (await tui.text()).split("\n").findIndex((line) => line.includes("4 Files"));
  for (let i = 0; i < 100; i++) tui.app.wheel(5, at + 2, "down");
  const wheeled = await tui.text();
  expect(wheeled).toContain("↑");
  tui.app.press("4");
  const cursor = await tui.text();
  tui.app.press("g");
  tui.app.press("g");
  await tui.text();
  tui.app.press("G");
  expect(await tui.text()).toBe(cursor);
});

test("a drag over the Local Diff's lines selects them", async () => {
  const repo = copyRepo();
  const tui = show({ repo, snapshot: branchSnapshot(repo.worktree), store: storeFor() });
  await tui.waitFor("unstaged");
  const page = { app: tui.app, screen: () => (tui.app.frame.redraw(), tui.app.settle(), tui.app.screen()) };

  drag(page, "hello", "unstaged");

  expect(selected(page)).toEqual(["hello", "two", "unstaged"]);

  // The same with both left panes hidden.
  for (const key of ["escape", "H", "F"]) tui.app.press(key);
  page.screen();
  drag(page, "hello", "two");
  expect(selected(page)).toEqual(["hello", "two"]);

  // The composer gives the mouse back while it is open.
  tui.app.press("c");
  page.screen();
  expect(tui.top().wantsMouse?.()).toBe(false);
});

test("a click moves the keys and the cursor on each pane, and a second click opens a commit", async () => {
  const repo = copyRepo();
  gitIn(repo.worktree, ["commit", "-q", "--no-verify", "--allow-empty", "-m", "Step one"]);
  const tui = show({ repo, snapshot: branchSnapshot(repo.worktree), store: storeFor() });
  await tui.waitFor("Step one");

  const click = async (words: string): Promise<string> => {
    const lines = (await tui.text()).split("\n");
    const y = lines.findIndex((line) => line.includes(words));
    tui.app.click(lines[y]!.indexOf(words), y);
    return tui.text();
  };
  // The History's footer offers `enter`, and the Diff's does not.
  await click("Step one");
  expect(tui.app.screen().at(-1)).toContain("enter");
  await click("hello");
  expect(tui.app.screen().at(-1)).not.toContain("enter");
  tui.app.press("4");
  tui.app.press("3");
  await click("4 Files");
  const once = await click("Step one");
  const twice = await click("Step one");
  tui.app.press("enter");
  expect(twice).not.toBe(once);
  expect(await tui.text()).toBe(twice);
});

test("; jumps to a file by name on the Local branch page, esc puts the page back and enter opens it", async () => {
  const tui = show({ columns: 120, rows: 30 });
  await tui.waitFor("README.md");
  await loaded(tui);
  const before = await tui.text();
  tui.app.press(";");
  tui.app.type("thr");
  expect((await tui.text()).split("\n").at(-1)).toContain("Jump: thr · 1 of 1");
  // Files marks what was typed, on the cursor's own band for the current match.
  const rows = (await tui.text()).split("\n");
  const at = rows.findIndex((line) => /┃\s+three\.txt/u.test(line));
  const column = rows[at]!.indexOf("three.txt");
  expect([0, 2, 3].map((x) => tui.app.cell(column + x, at).bg)).toEqual([palette().selectCursorBg, palette().selectCursorBg, palette().focusBg]);
  // The terminal has the mouse back while the jump is open.
  expect(tui.top().wantsMouse?.()).toBe(false);
  tui.app.press("escape");
  expect(await tui.text()).toBe(before);
  expect(tui.top().wantsMouse?.()).toBe(true);
  tui.app.press(";");
  tui.app.type("thr");
  tui.app.press("enter");
  const opened = await tui.text();
  expect(opened).not.toContain("Jump:");
  expect(holdsKeys(opened, "3 Diff")).toBe(true);
  // The patch's cursor is on that file's header.
  const lines = opened.split("\n");
  const y = lines.findIndex((line) => line.includes("▾ three.txt"));
  expect(tui.app.cell(lines[y]!.indexOf("▾ three.txt"), y).bg).toBe(palette().focusBg);
});

test("no mouse report answers or cancels the delete question on the Local branch page", async () => {
  const store = storeFor();
  const tui = show({ store });
  await tui.waitFor("README.md");
  tui.app.press("3");
  await writeAt(tui, 3, "goes away");
  tui.app.press("n");
  tui.app.press("d");
  await tui.waitFor("Delete the Note? y/n");

  const page = { app: tui.app, screen: () => tui.app.screen() };
  wheel(page, "README.md", "down");
  click(page, "README.md");
  expect(await tui.text()).toContain("Delete the Note? y/n");

  tui.app.press("y");
  await tui.waitGone("goes away");
  expect(store.notesOn(localBranchSubject("acme/widgets", "feature"))).toEqual([]);
});
