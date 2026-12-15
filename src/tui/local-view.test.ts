import { afterEach, expect, test } from "bun:test";
import { createTestApp } from "tui";

import { fakeClock } from "../fake-clock.ts";
import { localBranchSnapshot, type LocalBranch, type LocalPullRequest } from "../local/index.ts";
import { gitIn, throwawayRepo, type ThrowawayRepo } from "../local/throwaway.ts";
import type { OpenLocalBranch, LocalRepoStatus } from "../poller/poller.ts";
import { openStore } from "../store/index.ts";
import { screenStack } from "./app.ts";
import { openLocalBranch } from "./local-view.ts";
import { LIGHT, usePalette } from "./palette.ts";
import type { Screen } from "./screen.ts";

const repos: ThrowawayRepo[] = [];

/** Each test cleans up the temporary clone it built, and draws in the light scheme. */
afterEach(() => {
  usePalette(LIGHT);
  for (const repo of repos.splice(0)) repo.cleanup();
});

const fixture = (): ThrowawayRepo => {
  const repo = throwawayRepo();
  repos.push(repo);
  return repo;
};

/** A PR context whose head is absent from the clone: the last pushed commit is the origin branch. */
const UNFETCHED_HEAD: LocalPullRequest[] = [
  { number: 7, headRefName: "feature", headRefOid: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef", baseRefName: "main" },
];

interface LocalTui {
  repo: ThrowawayRepo;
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
 * The Local branch page over a real throwaway clone: the Store is in memory on a fake clock, and the
 * poller is a fake that runs the real Local snapshot policy on demand for the open repository.
 */
const show = (
  options: {
    repo?: ThrowawayRepo;
    columns?: number;
    rows?: number;
    pullRequests?: readonly LocalPullRequest[];
    branch?: string;
  } = {},
): LocalTui => {
  const repo = options.repo ?? fixture();
  const repository = repo.remote;
  const branchName = options.branch ?? repo.branch;
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track(repository);
  let branches: LocalBranch[] = [];
  let fingerprint = "";
  let pending: Promise<void> = Promise.resolve();
  let open: OpenLocalBranch | null = null;
  const listeners = new Set<(repo: string) => void>();
  let redraw = (): void => {};
  const wakeWaiters: Array<() => void> = [];

  const refresh = async (): Promise<void> => {
    const snapshot = await localBranchSnapshot(repo.main, {
      repository,
      pullRequests: options.pullRequests ?? [],
      cachedDefaultBranch: repo.defaultBranch,
    });
    if (!snapshot.ok) throw new Error(snapshot.error.message);
    if (snapshot.value.fingerprint === fingerprint) return;
    fingerprint = snapshot.value.fingerprint;
    branches = snapshot.value.branches;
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
  const stack = screenStack(home, { quit: () => {}, clock });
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
  return {
    repo,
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
};

test("the Local branch page opens with its breadcrumb, tabs and the branch it names to the poller", async () => {
  const tui = show({ columns: 120, rows: 30 });
  const shown = await tui.waitFor("2 History");

  expect(shown).toContain("Home › acme/widgets › feature");
  expect(shown).toContain("3 All changes");
  expect(shown).toContain("2 History");
  expect(tui.top().helpTitle?.()).toBe("Keys on the Diff");

  await tui.press("2", "2 History");
  expect(tui.top().helpTitle?.()).toBe("Keys on the History");
  expect(tui.openBranch()).toEqual({ repo: "acme/widgets", branch: "feature" });
  await tui.ready();
  tui.stop();
  expect(tui.openBranch()).toBeNull();
});

test("the Diff shows All changes with untracked files, not ignored ones, and refuses a Note", async () => {
  const tui = show();
  const shown = await tui.waitFor("README.md");

  expect(shown).toContain("3 All changes");
  for (const file of ["README.md", "assets/logo.bin", "one.txt", "three.txt", "staged.txt", "untracked.txt"]) {
    expect(shown).toContain(file);
  }
  expect(shown).not.toContain("ignored.txt");

  const refused = await tui.press("c", "Notes on a Local branch are not written yet");
  expect(refused).toContain("╭  Error  ");
  expect(refused).toContain("Notes on a Local branch are not written yet");
  expect(refused.split("\n").at(-1)).not.toContain("Notes on a Local branch are not written yet");
});

test("History lists the scopes and local commits, and each entry picks its Diff and title", async () => {
  const tui = show();
  const shown = await tui.waitFor("README.md");

  expect(shown).toContain("3 All changes");
  expect(shown).toContain("2 History · 5");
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
  const noUpstream = fixture();
  gitIn(noUpstream.worktree, ["branch", "--unset-upstream"]);
  const first = show({ repo: noUpstream });
  await first.waitFor("README.md");
  const firstText = await first.press("2", "All changes");
  expect(firstText).not.toContain("Unpushed");

  const atBase = fixture();
  gitIn(atBase.worktree, ["branch", "--set-upstream-to=origin/main"]);
  const second = show({ repo: atBase });
  await second.waitFor("README.md");
  const secondText = await second.press("2", "All changes");
  expect(secondText).not.toContain("Unpushed");
});

test("Uncommitted hides when the worktree is clean", async () => {
  const repo = fixture();
  gitIn(repo.worktree, ["reset", "--hard", "HEAD"]);
  gitIn(repo.worktree, ["clean", "-fd"]);
  const tui = show({ repo });
  await tui.waitFor("README.md");
  const shown = await tui.press("2", "All changes");
  expect(shown).not.toContain("Uncommitted");
  expect(shown).toContain("Unpushed · 2 commits");
});

test("a fallback Unpushed says which origin ref it compares against", async () => {
  const tui = show({ pullRequests: UNFETCHED_HEAD });
  const shown = await tui.waitFor("Unpushed · 2 commits + uncommitted");
  expect(shown).toContain("vs origin/feature (PR head not fetched)");
  await tui.press("2", "Unpushed · 2 commits + uncommitted");
  await tui.press("j", "Unpushed · 2 commits + uncommitted");
  const picked = await tui.press("enter", "vs origin/feature (PR head not fetched)");
  expect(picked).toContain("3 vs origin/feature (PR head not fetched)");
});

test("a missing PR head and origin ref leaves Unpushed with nothing to pick", async () => {
  const repo = fixture();
  gitIn(repo.main, ["update-ref", "-d", "refs/remotes/origin/feature"]);
  const tui = show({ repo, pullRequests: UNFETCHED_HEAD });
  const shown = await tui.waitFor("PR head not fetched — run git fetch");
  expect(shown).toContain("3 All changes");
  await tui.press("2", "PR head not fetched — run git fetch");
  await tui.press("j", "PR head not fetched — run git fetch");
  const after = await tui.press("enter", "3 All changes");
  expect(after).toContain("3 All changes");
  expect(after).not.toContain("3 PR head not fetched");
});

test("below 150 columns the page shows one tab at a time and the numbers move between them", async () => {
  const tui = show({ columns: 120, rows: 30 });
  const initial = await tui.waitFor("README.md");

  expect(initial).toContain("3 All changes");
  expect(initial).toContain("2 History · 5");
  expect(initial).not.toContain("Unpushed · 2 commits + uncommitted");

  const history = await tui.press("2", "Unpushed · 2 commits + uncommitted");
  expect(history).toContain("2 History · 5");
  expect(history).not.toContain("staged.txt");

  const diff = await tui.press("3", "README.md");
  expect(diff).toContain("3 All changes");
  expect(diff).not.toContain("Unpushed · 2 commits + uncommitted");
});

test("a change on disk redraws the open page and re-reads the current scope", async () => {
  const tui = show();
  await tui.waitFor("README.md");

  await Bun.write(`${tui.repo.worktree}/four.txt`, "four\n");
  await tui.refresh();
  const shown = await tui.waitFor("four.txt");
  expect(shown).toContain("four.txt");
});

test("R reloads the branch's clone and re-reads the current scope", async () => {
  const tui = show();
  await tui.waitFor("README.md");

  await Bun.write(`${tui.repo.worktree}/five.txt`, "five\n");
  const shown = await tui.press("R", "five.txt");
  expect(shown).toContain("five.txt");
  await tui.ready();
});
