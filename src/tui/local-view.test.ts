import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { createTestApp } from "tui";

import { fakeClock } from "../fake-clock.ts";
import { localBranchSnapshot, type LocalBranch, type LocalPullRequest } from "../local/index.ts";
import { gitIn, throwawayRepo, type ThrowawayRepo } from "../local/throwaway.ts";
import { WORKING_TREE_ANCHOR } from "../notes.ts";
import type { OpenLocalBranch, LocalRepoStatus } from "../poller/poller.ts";
import { localBranchSubject } from "../repo-id.ts";
import { openStore, type Store } from "../store/index.ts";
import { screenStack } from "./app.ts";
import { DIFF_TREE_SETTING, DIFF_VIEW_SETTING } from "./diff-view.ts";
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
    store?: Store;
  } = {},
): LocalTui => {
  const repo = options.repo ?? fixture();
  const repository = repo.remote;
  const branchName = options.branch ?? repo.branch;
  const clock = fakeClock();
  const store = options.store ?? openStore(":memory:", clock);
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

test("the Diff shows All changes with untracked files, not ignored ones", async () => {
  const tui = show();
  const shown = await tui.waitFor("README.md");

  expect(shown).toContain("3 All changes");
  for (const file of ["README.md", "assets/logo.bin", "one.txt", "three.txt", "staged.txt", "untracked.txt"]) {
    expect(shown).toContain(file);
  }
  expect(shown).not.toContain("ignored.txt");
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
  const tui = show({ store: storeFor() });
  await tui.waitFor("README.md");
  await writeAt(tui, 4, "This line moves.");

  await Bun.write(`${tui.repo.worktree}/README.md`, "hello\ntwo\nunstaged changed\n");
  const shown = await tui.press("R", "Outdated");
  expect(shown).toContain("unstaged changed");
  expect(shown).toContain("This line moves.");
  expect(shown.indexOf("Outdated")).toBeLessThan(shown.indexOf("This line moves."));
  await tui.ready();
});

test("c writes Notes on a local commit's Diff, anchored to the commit and its parent", async () => {
  const repo = fixture();
  gitIn(repo.worktree, ["reset", "--hard", "HEAD"]);
  gitIn(repo.worktree, ["clean", "-fd"]);
  await Bun.write(`${repo.worktree}/one.txt`, "changed\n");
  gitIn(repo.worktree, ["add", "one.txt"]);
  gitIn(repo.worktree, ["commit", "-q", "-m", "edit one", "--no-verify"]);
  const edited = gitIn(repo.worktree, ["rev-parse", "HEAD"]);
  const store = storeFor();
  const tui = show({ repo, store });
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
  const repo = fixture();
  const store = storeFor();
  const first = show({ repo, store });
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

  const second = show({ repo, store });
  const shown = await second.waitFor("Written on the branch, 2 R.");
  expect(shown).not.toContain("Outdated");
  const notes = store.notesOn(localBranchSubject("acme/widgets", "feature"));
  expect(notes).toHaveLength(1);
  expect(notes[0]?.body).toBe("Written on the branch, 2 R.");
  second.stop();
});

test("a left-side Note anchors to the scope's old version: merge-base, last pushed sha and HEAD", async () => {
  const repo = fixture();
  await Bun.write(`${repo.worktree}/README.md`, "hello!\ntwo\nunstaged\n");
  const subject = localBranchSubject("acme/widgets", "feature");

  const all = show({ repo, store: storeFor() });
  await all.waitFor("README.md");
  await writeAt(all, 2, "Old side on all changes.");
  expect(all.store.notesOn(subject)[0]?.anchor).toBe(repo.baseSha);
  all.stop();

  const unpushed = show({ repo, store: storeFor() });
  await unpushed.waitFor("README.md");
  await unpushed.press("2", "Unpushed · 2 commits + uncommitted");
  await unpushed.press("j", "Unpushed · 2 commits + uncommitted");
  await unpushed.press("enter", "3 Unpushed");
  await unpushed.press("3", "hello!");
  await writeAt(unpushed, 2, "Old side on unpushed.");
  expect(unpushed.store.notesOn(subject)[0]?.anchor).toBe(repo.pushedSha);
  unpushed.stop();

  const uncommitted = show({ repo, store: storeFor() });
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
