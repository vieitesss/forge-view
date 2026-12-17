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
import { DIFF_TREE_SETTING, DIFF_TREE_WIDTH_SETTING, DIFF_VIEW_SETTING } from "./diff-view.ts";
import { LOCAL_HISTORY_SETTING, LOCAL_HISTORY_WIDTH_SETTING, openLocalBranch } from "./local-view.ts";
import { LIGHT, usePalette } from "./palette.ts";
import type { Screen } from "./screen.ts";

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

  const page = openLocalBranch(
    {
      store,
      poller: {
        status: () => ({ repos: [], backedOffUntil: null }),
        refreshRepo: async () => {},
        refreshLocal: () => {
          pending = refresh();
          return pending;
        },
        localStatus: (): LocalRepoStatus[] => [{ repo: repository, branches, lastError: null }],
        subscribeLocalChanges: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        setOpenLocalBranch: (next) => {
          open = next;
        },
      },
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
  const stack = screenStack(home, { quit: () => {}, clock, notices });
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
  const tui: LocalTui = {
    repo,
    store,
    app,
    text: async () => text(),
    waitFor,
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
     ─ 2 History · 5 ──────────────────────────────────────────────────────────────────────────────────────────────────────
     ┏ 4 Files ━━━━━━━━━━━━━━━━━━━━━━━━┓ ┌ 3 All changes ─────────────────────────────────────────────────────────────────┐
     ┃                            +6 −0┃ │▾ README.md                                                                +2 −0│
     ┃▾ assets/                        ┃ │@@ -1 +1,3 @@                                                                   │
     ┃    logo.bin                +0 −0┃ │   1    1  hello                                                                │
     ┃  README.md                 +2 −0┃ │        2 +two                                                                  │
     ┃  one.txt                   +1 −0┃ │        3 +unstaged                                                             │
     ┃  staged.txt                +1 −0┃ │▾ assets/logo.bin                                                          +0 −0│
     ┃  three.txt                 +1 −0┃ │No diff shown                                                                   │
     ┃  untracked.txt             +1 −0┃ │▾ one.txt                                                                  +1 −0│
     ┃                                 ┃ │@@ -0,0 +1 @@                                                                   │
     ┃                                 ┃ │        1 +one                                                                  │
     ┃                                 ┃ │▾ staged.txt                                                               +1 −0│
     ┃                                 ┃ │@@ -0,0 +1 @@                                                                   │
     ┃                                 ┃ │        1 +staged                                                               │
     ┃                                 ┃ │▾ three.txt                                                                +1 −0│
     ┃                                 ┃ │@@ -0,0 +1 @@                                                                   │
     ┃                                 ┃ │        1 +three                                                                │
     ┃                                 ┃ │▾ untracked.txt                                                            +1 −0│
     ┃                                 ┃ │@@ -0,0 +1,1 @@                                                                 │
     ┃                                 ┃ │        1 +untracked                                                            │
     ┃                                 ┃ │                                                                                │
     ┃                                 ┃ │                                                                                │
     ┃                                 ┃ │                                                                                │
     ┃                                 ┃ │                                                                                │
     ┃                                 ┃ │                                                                                │
     ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛ └────────────────────────────────────────────────────────────────────────────────┘
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j k scroll · space fold · n N box · ] [ file · } { hunk · s split · o y link · R reload · / search · ? help · q back"
  `);
});

/** Whether a pane titled `title` draws the heavy border that says it holds the keys. */
const holdsKeys = (shown: string, title: string): boolean => shown.split("\n").some((line) => line.includes(`┏ ${title}`));

test("the Files tree is pane 4, and 4 or gf focuses it, revealing a hidden tree", async () => {
  const tui = show();
  const shown = await tui.waitFor("4 Files");
  expect(shown).toContain("4 Files");

  tui.app.press("2");
  expect(holdsKeys(await tui.text(), "2 History")).toBe(true);
  tui.app.press("4");
  const files = await tui.text();
  expect(holdsKeys(files, "4 Files")).toBe(true);
  expect(holdsKeys(files, "3 All changes")).toBe(false);

  // `F` hides it; `4` shows it again, focused and remembered.
  tui.app.press("F");
  expect(await tui.text()).not.toContain("4 Files");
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

  // The Local page has no Overview: 1 and go leave the panes as they are.
  tui.app.press("1");
  expect(holdsKeys(await tui.text(), "4 Files")).toBe(true);
  tui.app.press("g");
  tui.app.press("o");
  expect(holdsKeys(await tui.text(), "4 Files")).toBe(true);
});

test("3 and gd focus the patch, and Tab and Shift+Tab cycle the Files, Diff and History", async () => {
  const tui = show();
  await tui.waitFor("4 Files");

  tui.app.press("3");
  expect(holdsKeys(await tui.text(), "3 All changes")).toBe(true);
  tui.app.press("g");
  tui.app.press("d");
  expect(holdsKeys(await tui.text(), "3 All changes")).toBe(true);
  tui.app.press("4");

  tui.app.press("tab");
  expect(holdsKeys(await tui.text(), "3 All changes")).toBe(true);
  tui.app.press("tab");
  expect(holdsKeys(await tui.text(), "2 History")).toBe(true);
  tui.app.press("tab");
  expect(holdsKeys(await tui.text(), "4 Files")).toBe(true);

  tui.app.press("shift+tab");
  expect(holdsKeys(await tui.text(), "2 History")).toBe(true);
  tui.app.press("shift+tab");
  expect(holdsKeys(await tui.text(), "3 All changes")).toBe(true);
  tui.app.press("shift+tab");
  expect(holdsKeys(await tui.text(), "4 Files")).toBe(true);

  // A hidden tree is skipped in both directions; with the History hidden too, Tab walks Files and Diff.
  tui.app.press("3");
  tui.app.press("F");
  tui.app.press("tab");
  expect(holdsKeys(await tui.text(), "2 History")).toBe(true);
  tui.app.press("shift+tab");
  expect(holdsKeys(await tui.text(), "3 All changes")).toBe(true);
  tui.app.press("H");
  expect(await tui.text()).not.toContain("2 History");
  tui.app.press("tab");
  expect(await tui.text()).not.toContain("2 History");
  tui.app.press("shift+tab");
  expect(await tui.text()).not.toContain("2 History");
});

test("below 150 columns Tab and Shift+Tab walk the Diff and its Files tree", async () => {
  const tui = show({ columns: 120, rows: 30 });
  await tui.waitFor("4 Files");

  tui.app.press("3");
  expect(holdsKeys(await tui.text(), "3 All changes")).toBe(true);
  tui.app.press("tab");
  expect(holdsKeys(await tui.text(), "4 Files")).toBe(true);
  tui.app.press("tab");
  expect(holdsKeys(await tui.text(), "3 All changes")).toBe(true);
  tui.app.press("shift+tab");
  expect(holdsKeys(await tui.text(), "4 Files")).toBe(true);
  tui.app.press("shift+tab");
  expect(holdsKeys(await tui.text(), "3 All changes")).toBe(true);
});

test("the Local branch page opens narrow with its breadcrumb, tabs and only one pane at a time", async () => {
  const tui = show({ columns: 120, rows: 30 });
  const shown = await tui.waitFor("README.md");

  expect(shown).toContain("Home › acme/widgets › feature");
  expect(shown).toContain("3 All changes");
  expect(shown).toContain("2 History · 5");
  expect(shown).not.toContain("Unpushed · 2 commits + uncommitted");
  expect(tui.top().helpTitle?.()).toBe("Keys on the Diff");

  const history = await tui.press("2", "Unpushed · 2 commits + uncommitted");
  expect(history).toContain("2 History · 5");
  expect(history).not.toContain("staged.txt");
  expect(tui.top().helpTitle?.()).toBe("Keys on the History");
  expect(tui.openBranch()).toEqual({ repo: "acme/widgets", branch: "feature" });

  const diff = await tui.press("3", "README.md");
  expect(diff).toContain("3 All changes");
  expect(diff).not.toContain("Unpushed · 2 commits + uncommitted");
  await tui.ready();
  tui.stop();
  expect(tui.openBranch()).toBeNull();
});

test("the side History pane hides and shows with H, and the store remembers it", async () => {
  const store = storeFor();
  const tui = show({ store });
  await tui.waitFor("README.md");
  const shown = await tui.waitFor("Unpushed · 2 commits + uncommitted");
  expect(shown).toContain("2 History · 5");

  tui.app.press("H");
  const hidden = await tui.text();
  expect(hidden).not.toContain("Unpushed");
  expect(hidden).not.toContain("2 History · 5");
  expect(hidden).toContain("3 All changes");
  expect(hidden).toContain("README.md");
  expect(store.setting(LOCAL_HISTORY_SETTING)).toBe("hidden");
  expect(tui.top().helpTitle?.()).toBe("Keys on the Diff");

  // `tab` moves the keys through the Diff's own panes while the History is hidden.
  tui.app.press("tab");
  expect(await tui.text()).not.toContain("Unpushed");

  // `2` shows the side pane again, focused.
  tui.app.press("2");
  const back = await tui.waitFor("Unpushed · 2 commits + uncommitted");
  expect(back).toContain("2 History · 5");
  expect(store.setting(LOCAL_HISTORY_SETTING)).toBe("shown");
  expect(tui.top().helpTitle?.()).toBe("Keys on the History");

  // H hides it while the History holds the keys, which move to the Diff.
  tui.app.press("H");
  expect(await tui.text()).not.toContain("Unpushed");
  expect(tui.top().helpTitle?.()).toBe("Keys on the Diff");
  tui.stop();

  // The store's hidden choice opens the next wide page after the same choice, and a narrow page
  // still keeps its History tab.
  const wide = show({ store });
  expect(await wide.waitFor("README.md")).not.toContain("Unpushed");
  wide.stop();
  const narrow = show({ store, columns: 120, rows: 30 });
  const narrowShown = await narrow.waitFor("README.md");
  expect(narrowShown).toContain("2 History · 5");
  const opened = await narrow.press("2", "Unpushed · 2 commits + uncommitted");
  expect(opened).toContain("2 History · 5");
  narrow.stop();
});

test("< and > resize the History beside the Diff, = restores its share, and the store keeps the width", async () => {
  const store = openStore(":memory:", fakeClock());
  const tui = show({ store });
  await tui.waitFor("README.md");
  const initial = historyBox(await tui.waitFor("Unpushed · 2 commits + uncommitted")).width;
  expect(initial).toBe(45);

  tui.app.press("2");
  tui.app.press(">");
  const narrower = await tui.text();
  expect(historyBox(narrower).width).toBe(initial - 4);
  expect(store.setting(LOCAL_HISTORY_WIDTH_SETTING)).toBe(String(initial - 4));

  tui.app.press("<");
  tui.app.press("<");
  const wider = await tui.text();
  expect(historyBox(wider).width).toBe(initial + 4);
  expect(store.setting(LOCAL_HISTORY_WIDTH_SETTING)).toBe(String(initial + 4));

  tui.app.press("=");
  const reset = await tui.text();
  expect(historyBox(reset).width).toBe(initial);
  expect(store.setting(LOCAL_HISTORY_WIDTH_SETTING)).toBe("");

  // On the Diff the same keys resize its tree, and leave the History's width alone.
  tui.app.press("3");
  tui.app.press(">");
  await tui.waitFor("README.md");
  expect(store.setting(LOCAL_HISTORY_WIDTH_SETTING)).toBe("");
  expect(store.setting(DIFF_TREE_WIDTH_SETTING)).not.toBeNull();
  tui.stop();

  // The remembered width opens the next page, and a value that is no number is the share.
  const kept = openStore(":memory:", fakeClock());
  kept.putSetting(LOCAL_HISTORY_WIDTH_SETTING, "30");
  const keptPage = show({ store: kept });
  expect(historyBox(await keptPage.waitFor("README.md")).width).toBe(30);
  keptPage.stop();

  const odd = openStore(":memory:", fakeClock());
  odd.putSetting(LOCAL_HISTORY_WIDTH_SETTING, "wide");
  const oddPage = show({ store: odd });
  expect(historyBox(await oddPage.waitFor("README.md")).width).toBe(initial);
  oddPage.stop();
});

test("the History keeps 20 columns and the Diff keeps its tree and 40-column patch, by the keys and a remembered width", async () => {
  const store = openStore(":memory:", fakeClock());
  const tui = show({ store });
  await tui.waitFor("README.md");
  tui.app.press("2");
  for (let step = 0; step < 20; step += 1) tui.app.press(">");
  const narrowest = await tui.text();
  expect(historyBox(narrowest).width).toBe(20);
  expect(store.setting(LOCAL_HISTORY_WIDTH_SETTING)).toBe("20");

  for (let step = 0; step < 40; step += 1) tui.app.press("<");
  const widest = await tui.text();
  // 200 columns less the frame's two margins, the one between the panes and the Diff's 61.
  expect(historyBox(widest).width).toBe(136);
  expect(store.setting(LOCAL_HISTORY_WIDTH_SETTING)).toBe("136");
  tui.stop();

  const smallStore = openStore(":memory:", fakeClock());
  smallStore.putSetting(LOCAL_HISTORY_WIDTH_SETTING, "5");
  const small = show({ store: smallStore });
  expect(historyBox(await small.waitFor("README.md")).width).toBe(20);
  small.stop();

  const largeStore = openStore(":memory:", fakeClock());
  largeStore.putSetting(LOCAL_HISTORY_WIDTH_SETTING, "200");
  const large = show({ store: largeStore });
  expect(historyBox(await large.waitFor("README.md")).width).toBe(136);
  large.stop();
});

test("a press on the Divider between the Diff and History takes the drag, moves the split, and lets go remembered", async () => {
  const store = openStore(":memory:", fakeClock());
  const tui = show({ store });
  await tui.waitFor("README.md");
  const before = historyBox(await tui.waitFor("Unpushed · 2 commits + uncommitted"));
  expect(before.width).toBe(45);

  // The left button goes down on the blank column between the panes: the History's left corner is
  // the mouse's 1-based column for the gap in front of it. A drag 12 columns right gives the Diff
  // 12 more, and letting go remembers the 33 the History keeps.
  tui.app.input(`\x1b[<0;${before.x};10M`);
  tui.app.input(`\x1b[<32;${before.x + 12};10M`);
  const moved = await tui.text();
  expect(historyBox(moved).width).toBe(33);
  expect(store.setting(LOCAL_HISTORY_WIDTH_SETTING)).toBeNull();
  tui.app.input(`\x1b[<0;${before.x + 12};10m`);
  expect(store.setting(LOCAL_HISTORY_WIDTH_SETTING)).toBe("33");

  // A press off the edge, and a drag no button holds, move nothing.
  tui.app.input("\x1b[<0;10;10M");
  tui.app.input("\x1b[<32;60;10M");
  tui.app.input("\x1b[<0;10;10m");
  expect(historyBox(await tui.text()).width).toBe(33);
  expect(store.setting(LOCAL_HISTORY_WIDTH_SETTING)).toBe("33");

  // Hiding the History takes the drag with it: showing it again leaves the width where it stood.
  const edge = historyBox(await tui.text()).x;
  tui.app.input(`\x1b[<0;${edge};10M`);
  tui.app.press("H");
  expect(await tui.text()).not.toContain("2 History");
  tui.app.press("H");
  const shown = await tui.waitFor("2 History");
  expect(historyBox(shown).width).toBe(33);
  tui.app.input(`\x1b[<32;${historyBox(shown).x + 20};10M`);
  expect(historyBox(await tui.text()).width).toBe(33);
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

test("the Diff shows All changes with untracked files, and History picks each scope's Diff and title", async () => {
  const tui = show();
  const shown = await tui.waitFor("README.md");

  expect(shown).toContain("3 All changes");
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
  const unpushedTitle = await tui.press("enter", "3 Unpushed");
  expect(unpushedTitle).toContain("3 Unpushed");
  let after = await tui.waitFor("staged.txt");
  expect(after).not.toContain("one.txt");
  for (const file of ["README.md", "assets/logo.bin", "three.txt", "staged.txt", "untracked.txt"]) {
    expect(after).toContain(file);
  }

  // Uncommitted: HEAD to the working tree, staged, unstaged and untracked together.
  await tui.press("j", "Uncommitted");
  const uncommittedTitle = await tui.press("enter", "3 Uncommitted");
  expect(uncommittedTitle).toContain("3 Uncommitted");
  after = await tui.waitFor("staged.txt");
  expect(after).not.toContain("one.txt");
  expect(after).not.toContain("three.txt");
  for (const file of ["staged.txt", "untracked.txt", "README.md"]) {
    expect(after).toContain(file);
  }

  // A local commit: its own diff against its parent, and its title in the Diff.
  const sha = tui.repo.headSha.slice(0, 7);
  await tui.press("j", sha);
  const committedTitle = await tui.press("enter", `3 commit ${sha} · three`);
  expect(committedTitle).toContain(`3 commit ${sha} · three`);
  after = await tui.waitFor("three.txt");
  expect(after).not.toContain("staged.txt");

  // `a` comes back to the whole branch.
  const allTitle = await tui.press("a", "3 All changes");
  expect(allTitle).toContain("3 All changes");
  after = await tui.waitFor("one.txt");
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
  const picked = await tui.press("enter", "vs origin/feature (PR head not fetched)");
  expect(picked).toContain("3 vs origin/feature (PR head not fetched)");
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
  expect(shown).toContain("3 All changes");
  await tui.press("2", "PR head not fetched — run git fetch");
  await tui.press("j", "PR head not fetched — run git fetch");
  const after = await tui.press("enter", "3 All changes");
  expect(after).toContain("3 All changes");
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

/** The History pane's box on screen: the screen column its left corner sits on (the mouse's
 * 1-based column on the Divider in front of it) and the columns its top border spans. */
const historyBox = (shown: string): { x: number; width: number } => {
  const line = shown.split("\n").find((row) => row.includes("2 History")) ?? "";
  const start = [...line.matchAll(/[┌┏]/g)].at(-1)?.index ?? 0;
  const end = [...line.matchAll(/[┐┓]/g)].at(-1)?.index ?? start;
  return { x: start, width: end - start + 1 };
};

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

test("a Note written on Uncommitted anchors to the working tree and shows on All changes and Unpushed", async () => {
  const store = storeFor();
  const tui = show({ store });
  await tui.waitFor("README.md");

  await tui.press("2", "Uncommitted");
  await tui.press("j", "Uncommitted");
  await tui.press("j", "Uncommitted");
  await tui.press("enter", "3 Uncommitted");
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

  const all = await tui.press("a", "Does this retry?");
  expect(all).toContain("3 All changes");
  expect(all).toContain("Does this retry?");
  expect(all).not.toContain("Outdated");

  await tui.press("2", "All changes");
  tui.app.press("g");
  tui.app.press("g");
  await tui.press("j", "Unpushed · 2 commits + uncommitted");
  await tui.press("enter", "3 Unpushed");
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
  await tui.press("enter", `3 commit ${short}`);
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
  await unpushed.press("enter", "3 Unpushed");
  await unpushed.press("3", "hello!");
  await writeAt(unpushed, 2, "Old side on unpushed.");
  expect(unpushed.store.notesOn(subject)[0]?.anchor).toBe(repo.pushedSha);
  unpushed.stop();

  const uncommitted = show({ repo, snapshot: snapshot(), store: storeFor() });
  await uncommitted.waitFor("README.md");
  await uncommitted.press("2", "Uncommitted");
  await uncommitted.press("j", "Uncommitted");
  await uncommitted.press("j", "Uncommitted");
  await uncommitted.press("enter", "3 Uncommitted");
  await uncommitted.press("3", "hello!");
  await writeAt(uncommitted, 2, "Old side on uncommitted.");
  expect(uncommitted.store.notesOn(subject)[0]?.anchor).toBe(repo.headSha);
  uncommitted.stop();
});
