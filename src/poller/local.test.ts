import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { fakeClock, type FakeClock } from "../fake-clock.ts";
import { fullPR, listing, pr } from "../fixtures.ts";
import type { ItemDetail } from "../github/index.ts";
import { copyThrowawayRepo, gitIn, throwawayRepo, type ThrowawayRepo } from "../local/throwaway.ts";
import { settle } from "../settle.ts";
import { openStore, type Store } from "../store/index.ts";
import {
  LOCAL_POLL_EVERY_MS,
  OPEN_LOCAL_REFRESH_EVERY_MS,
  createPoller,
  type Poller,
} from "./index.ts";

const base = throwawayRepo();
afterAll(() => base.cleanup());

let repo: ThrowawayRepo = base;
beforeEach(() => {
  repo = copyThrowawayRepo(base);
});

const stores: Store[] = [];
const pollers: Poller[] = [];
afterEach(async () => {
  for (const poller of pollers.splice(0)) await poller.stop();
  for (const store of stores.splice(0)) store.close();
  repo.cleanup();
});

const makePoller = (options: Parameters<typeof createPoller>[0]): Poller => {
  const poller = createPoller(options);
  pollers.push(poller);
  return poller;
};

const commitFile = (cwd: string, name: string, text: string): string => {
  writeFileSync(join(cwd, name), text);
  gitIn(cwd, ["add", name]);
  gitIn(cwd, ["commit", "-q", "-m", `add ${name}`, "--no-verify"]);
  return gitIn(cwd, ["rev-parse", "HEAD"]);
};

const fakeTimer = () => {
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
    everyMs: (): number[] => timers.map((timer) => timer.everyMs),
  };
};

const harness = (target: ThrowawayRepo = repo): { store: Store; poller: Poller; timer: ReturnType<typeof fakeTimer>; clock: FakeClock } => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  stores.push(store);
  store.track(target.remote);
  store.trackClone(target.remote, target.main);
  const timer = fakeTimer();
  const poller = makePoller({
    store,
    clock,
    fetchRepo: async (each) => listing(each),
    fetchProbe: async (_each, etag) => ({ changed: false, etag }),
    viewer: async () => "owner",
    setTimer: timer.setTimer,
  });
  return { store, poller, timer, clock };
};

const detail = (repo: string, number: number, headRefName: string, headRefOid: string): ItemDetail => ({
  item: fullPR(repo, number),
  headRefName,
  headRefOid,
  baseRefName: null,
  isCrossRepository: false,
  viewerDidAuthor: true,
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

test("the local loop polls every 10 seconds, stays silent with no change, and speaks when a commit lands", async () => {
  const { poller, timer } = harness();
  const seen: string[] = [];
  poller.subscribeLocalChanges((each) => seen.push(each));

  poller.start();
  await poller.refreshLocal();
  expect(timer.everyMs()).toContain(LOCAL_POLL_EVERY_MS);
  expect(timer.everyMs()).toContain(OPEN_LOCAL_REFRESH_EVERY_MS);
  expect(poller.localStatus()[0]?.branches.map((branch) => branch.branch)).toEqual(["feature"]);
  expect(seen).toEqual([repo.remote]);

  seen.length = 0;
  const next = commitFile(repo.worktree, "four.txt", "four\n");
  const changed = new Promise<string>((resolve) => poller.subscribeLocalChanges(resolve));
  timer.tickEvery(LOCAL_POLL_EVERY_MS);
  expect(await changed).toBe(repo.remote);
  expect(poller.localStatus()[0]?.branches[0]).toMatchObject({
    branch: "feature",
    head: next,
    unpushedCount: 3,
  });
  await poller.stop();
});

test("status output or a ref changing signals even when the branch fields stay the same", async () => {
  const { poller } = harness();
  await poller.refreshLocal();
  const seen: string[] = [];
  poller.subscribeLocalChanges((each) => seen.push(each));

  writeFileSync(join(repo.worktree, "README.md"), "hello\nunstaged\nedited\n");
  await poller.refreshLocal();
  expect(seen).toEqual([]);

  renameSync(join(repo.worktree, "untracked.txt"), join(repo.worktree, "renamed.txt"));
  await poller.refreshLocal();
  expect(seen).toEqual([repo.remote]);
  expect(poller.localStatus()[0]?.branches[0]).toMatchObject({ branch: "feature", dirty: true });

  seen.length = 0;
  const newMain = commitFile(repo.main, "main.txt", "main\n");
  gitIn(repo.main, ["update-ref", "refs/remotes/origin/main", newMain]);
  await poller.refreshLocal();
  expect(seen).toEqual([repo.remote]);
  expect(poller.localStatus()[0]?.branches.map((branch) => branch.branch)).toEqual(["feature"]);
});

test("a broken clone records an error for its repository while the other clone keeps polling", async () => {
  const brokenPath = join(repo.root, "missing-clone");
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  stores.push(store);
  store.track("acme/broken");
  store.trackClone("acme/broken", brokenPath);
  store.track("acme/good");
  store.trackClone("acme/good", repo.main);
  const poller = makePoller({
    store,
    clock,
    fetchRepo: async (each) => listing(each),
    fetchProbe: async (_each, etag) => ({ changed: false, etag }),
    viewer: async () => "owner",
  });

  await poller.refreshLocal();
  const status = poller.localStatus();
  const brokenStatus = status.find((each) => each.repo === "acme/broken");
  expect(brokenStatus?.lastError).toContain(brokenPath);
  expect(brokenStatus?.branches).toEqual([]);
  const goodStatus = status.find((each) => each.repo === "acme/good");
  expect(goodStatus?.lastError).toBeNull();
  expect(goodStatus?.branches.map((branch) => branch.branch)).toEqual(["feature"]);
  expect(goodStatus?.branches[0]?.repository).toBe("acme/good");
});

test("the open Local branch is refreshed every 2 seconds", async () => {
  const { poller, timer } = harness();
  poller.start();
  await poller.refreshLocal();
  poller.watchLocalBranch({ repo: repo.remote, branch: "feature" });

  const changed = new Promise<string>((resolve) => poller.subscribeLocalChanges(resolve));
  const next = commitFile(repo.worktree, "five.txt", "five\n");
  timer.tickEvery(OPEN_LOCAL_REFRESH_EVERY_MS);
  expect(await changed).toBe(repo.remote);
  expect(poller.localStatus()[0]?.branches[0]?.head).toBe(next);
  await poller.stop();
});

test("the 2s refresh follows the last open Local branch still open, whichever order they close in", async () => {
  const store = openStore(":memory:", fakeClock());
  stores.push(store);
  for (const each of ["acme/first", "acme/second", "acme/third"]) store.track(each);
  const timer = fakeTimer();
  let reads: string[] = [];
  const poller = makePoller({
    store,
    fetchRepo: async (each) => listing(each),
    fetchProbe: async (_each, etag) => ({ changed: false, etag }),
    viewer: async () => "owner",
    setTimer: timer.setTimer,
    localSnapshot: async (_store, each) => {
      reads.push(each);
      return { branches: [], lastError: null, fingerprint: "" };
    },
  });
  poller.start();
  /** Passes 2 seconds and answers which repositories the poller read in them. */
  const twoSeconds = async (): Promise<string[]> => {
    await settle();
    reads = [];
    timer.tickEvery(OPEN_LOCAL_REFRESH_EVERY_MS);
    await settle();
    return reads;
  };
  const open = (each: string): (() => void) => poller.watchLocalBranch({ repo: each, branch: "feature" });

  // Three deep, closed from the top.
  const closeFirst = open("acme/first");
  const closeSecond = open("acme/second");
  const closeThird = open("acme/third");
  expect(await twoSeconds()).toEqual(["acme/third"]);
  closeThird();
  expect(await twoSeconds()).toEqual(["acme/second"]);

  // The same branch opened twice: closing one leaves the other open, and closing it again does nothing.
  const closeAgain = open("acme/second");
  closeAgain();
  closeAgain();
  expect(await twoSeconds()).toEqual(["acme/second"]);

  // Closing one under the last leaves the last refreshed, and closing the last stops the loop.
  closeFirst();
  expect(await twoSeconds()).toEqual(["acme/second"]);
  closeSecond();
  expect(await twoSeconds()).toEqual([]);
});

test("the 2s open-branch refresh re-reads only the open worktree, not its siblings or other clones", async () => {
  const { store, poller, timer } = harness();
  const siblingClone = join(repo.root, "second");
  gitIn(repo.root, ["clone", "-q", repo.origin, siblingClone]);
  store.trackClone(repo.remote, siblingClone);
  writeFileSync(join(siblingClone, "notes.txt"), "notes\n");
  writeFileSync(join(repo.detached, "detached.txt"), "detached\n");

  poller.start();
  await poller.refreshLocal();
  const cached = poller.localStatus()[0]!;
  expect(cached.lastError).toBeNull();
  expect(cached.branches.find((each) => each.worktreePath === repo.worktree)?.head).toBe(repo.headSha);
  expect(cached.branches.find((each) => each.worktreePath === repo.detached)).toMatchObject({ prunable: false, dirty: true });
  expect(cached.branches.find((each) => each.worktreePath === siblingClone)).toMatchObject({ dirty: true });
  poller.watchLocalBranch({ repo: repo.remote, branch: repo.branch });

  rmSync(repo.detached, { recursive: true, force: true });
  rmSync(siblingClone, { recursive: true, force: true });
  const next = commitFile(repo.worktree, "four.txt", "four\n");
  const changed = new Promise<string>((resolve) => poller.subscribeLocalChanges(resolve));
  timer.tickEvery(OPEN_LOCAL_REFRESH_EVERY_MS);
  expect(await changed).toBe(repo.remote);

  const after = poller.localStatus()[0]!;
  expect(after.lastError).toBeNull();
  expect(after.branches.find((each) => each.worktreePath === repo.worktree)).toMatchObject({
    head: next,
    unpushedCount: 3,
  });
  // A full poll would turn the vanished sibling worktree prunable and the vanished clone an error.
  expect(after.branches.find((each) => each.worktreePath === repo.detached)).toMatchObject({ prunable: false, dirty: true });
  expect(after.branches.find((each) => each.worktreePath === siblingClone)).toMatchObject({ dirty: true });
  expect(after.branches).toHaveLength(3);
  await poller.stop();
});

test("a vanished open worktree falls back to a full poll: prunable while listed, then gone", async () => {
  const { poller, timer } = harness();
  poller.start();
  await poller.refreshLocal();
  poller.watchLocalBranch({ repo: repo.remote, branch: repo.branch });

  rmSync(repo.worktree, { recursive: true, force: true });
  const prunable = new Promise<string>((resolve) => poller.subscribeLocalChanges(resolve));
  timer.tickEvery(OPEN_LOCAL_REFRESH_EVERY_MS);
  expect(await prunable).toBe(repo.remote);
  expect(poller.localStatus()[0]?.branches.find((each) => each.branch === repo.branch)).toMatchObject({
    prunable: true,
    head: repo.headSha,
    dirty: false,
  });

  await poller.refreshLocal();
  gitIn(repo.main, ["worktree", "prune"]);
  const gone = new Promise<string>((resolve) => poller.subscribeLocalChanges(resolve));
  timer.tickEvery(OPEN_LOCAL_REFRESH_EVERY_MS);
  expect(await gone).toBe(repo.remote);
  expect(poller.localStatus()[0]?.branches).toEqual([]);
  await poller.stop();
});

test("a Local branch matches a cached In-flight PR through the poller", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  stores.push(store);
  store.track(repo.remote);
  store.trackClone(repo.remote, repo.main);
  await store.putRepo(repo.remote, listing(repo.remote, [pr(repo.remote, 42)]));
  store.putItem(repo.remote, 42, detail(repo.remote, 42, "feature", repo.pushedSha));
  const poller = makePoller({
    store,
    clock,
    fetchRepo: async (each) => listing(each),
    fetchProbe: async (_each, etag) => ({ changed: false, etag }),
    viewer: async () => "owner",
  });

  await poller.refreshLocal();
  expect(poller.localStatus()[0]?.branches[0]).toMatchObject({
    branch: "feature",
    prNumber: 42,
    lastPushed: repo.pushedSha,
  });
});

test("stop waits for a Local poll already out", async () => {
  const { poller } = harness();
  const poll = poller.refreshLocal();
  await poller.stop();
  expect(poller.localStatus()[0]?.branches.map((branch) => branch.branch)).toEqual(["feature"]);
  await poll;
});

test("repositories are stored as each one lands, not after all finish", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  stores.push(store);
  store.track("acme/one");
  store.track("acme/two");
  let releaseOne!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseOne = resolve;
  });
  const poller = makePoller({
    store,
    clock,
    fetchRepo: async (each) => listing(each),
    fetchProbe: async (_each, etag) => ({ changed: false, etag }),
    viewer: async () => "owner",
    localSnapshot: async (_store, repo) => {
      if (repo === "acme/one") await held;
      return { branches: [], lastError: `read ${repo}`, fingerprint: repo };
    },
  });
  const seen: string[] = [];
  const twoLanded = new Promise<void>((resolve) => {
    poller.subscribeLocalChanges((each) => {
      seen.push(each);
      if (each === "acme/two") resolve();
    });
  });

  const poll = poller.refreshLocal();
  await twoLanded;
  expect(seen).toEqual(["acme/two"]);
  expect(poller.localStatus().find((each) => each.repo === "acme/one")?.lastError).toBeNull();

  releaseOne();
  await poll;
  expect(seen).toEqual(["acme/two", "acme/one"]);
});

test("a removed worktree disappears on the next local poll", async () => {
  const { poller } = harness();
  await poller.refreshLocal();
  expect(poller.localStatus()[0]?.branches.map((branch) => branch.branch)).toEqual(["feature"]);

  const seen: string[] = [];
  poller.subscribeLocalChanges((each) => seen.push(each));
  gitIn(repo.main, ["worktree", "remove", "--force", repo.worktree]);
  await poller.refreshLocal();
  expect(poller.localStatus()[0]?.branches).toEqual([]);
  expect(seen).toEqual([repo.remote]);
});
