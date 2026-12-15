import { afterEach, expect, test } from "bun:test";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { fakeClock, type FakeClock } from "../fake-clock.ts";
import { fullPR, listing, pr } from "../fixtures.ts";
import type { ItemDetail } from "../github/index.ts";
import { gitIn, throwawayRepo, type ThrowawayRepo } from "../local/throwaway.ts";
import { openStore, type Store } from "../store/index.ts";
import {
  LOCAL_POLL_EVERY_MS,
  OPEN_LOCAL_REFRESH_EVERY_MS,
  createPoller,
  type Poller,
} from "./index.ts";

const stores: Store[] = [];
const repos: ThrowawayRepo[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const repo of repos.splice(0)) repo.cleanup();
});

const tempRepo = (): ThrowawayRepo => {
  const repo = throwawayRepo();
  repos.push(repo);
  return repo;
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

const harness = (repo: ThrowawayRepo): { store: Store; poller: Poller; timer: ReturnType<typeof fakeTimer>; clock: FakeClock } => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  stores.push(store);
  store.track(repo.remote);
  store.trackClone(repo.remote, repo.main);
  const timer = fakeTimer();
  const poller = createPoller({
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
  const repo = tempRepo();
  const { poller, timer } = harness(repo);
  const seen: string[] = [];
  poller.subscribeLocalChanges((each) => seen.push(each));

  poller.start();
  await poller.refreshLocal();
  expect(timer.everyMs()).toContain(LOCAL_POLL_EVERY_MS);
  expect(timer.everyMs()).toContain(OPEN_LOCAL_REFRESH_EVERY_MS);
  expect(poller.localStatus()[0]?.branches.map((branch) => branch.branch)).toEqual(["feature"]);
  expect(seen).toEqual([repo.remote]);

  seen.length = 0;
  await poller.refreshLocal();
  expect(seen).toEqual([]);
  timer.tickEvery(LOCAL_POLL_EVERY_MS);
  await poller.refreshLocal();
  expect(seen).toEqual([]);

  const next = commitFile(repo.worktree, "four.txt", "four\n");
  const changed = new Promise<string>((resolve) => poller.subscribeLocalChanges(resolve));
  timer.tickEvery(LOCAL_POLL_EVERY_MS);
  expect(await changed).toBe(repo.remote);
  expect(poller.localStatus()[0]?.branches[0]).toMatchObject({
    branch: "feature",
    head: next,
    unpushedCount: 3,
  });
  poller.stop();
});

test("status output or a ref changing signals even when the branch fields stay the same", async () => {
  const repo = tempRepo();
  const { poller } = harness(repo);
  poller.start();
  await poller.refreshLocal();
  poller.stop();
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
  const broken = tempRepo();
  const good = tempRepo();
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  stores.push(store);
  store.track("acme/broken");
  store.trackClone("acme/broken", broken.main);
  store.track("acme/good");
  store.trackClone("acme/good", good.main);
  rmSync(broken.main, { recursive: true, force: true });
  const poller = createPoller({
    store,
    clock,
    fetchRepo: async (each) => listing(each),
    fetchProbe: async (_each, etag) => ({ changed: false, etag }),
    viewer: async () => "owner",
  });

  await poller.refreshLocal();
  const status = poller.localStatus();
  const brokenStatus = status.find((each) => each.repo === "acme/broken");
  expect(brokenStatus?.lastError).toContain(broken.main);
  expect(brokenStatus?.branches).toEqual([]);
  const goodStatus = status.find((each) => each.repo === "acme/good");
  expect(goodStatus?.lastError).toBeNull();
  expect(goodStatus?.branches.map((branch) => branch.branch)).toEqual(["feature"]);
  expect(goodStatus?.branches[0]?.repository).toBe("acme/good");
});

test("a removed worktree disappears on the next local poll", async () => {
  const repo = tempRepo();
  const { poller } = harness(repo);
  poller.start();
  await poller.refreshLocal();
  expect(poller.localStatus()[0]?.branches.map((branch) => branch.branch)).toEqual(["feature"]);

  const seen: string[] = [];
  poller.subscribeLocalChanges((each) => seen.push(each));
  gitIn(repo.main, ["worktree", "remove", "--force", repo.worktree]);
  await poller.refreshLocal();
  expect(poller.localStatus()[0]?.branches).toEqual([]);
  expect(seen).toEqual([repo.remote]);
  poller.stop();
});

test("the open Local branch is refreshed every 2 seconds", async () => {
  const repo = tempRepo();
  const { poller, timer } = harness(repo);
  poller.start();
  await poller.refreshLocal();
  poller.setOpenLocalBranch({ repo: repo.remote, branch: "feature" });

  const changed = new Promise<string>((resolve) => poller.subscribeLocalChanges(resolve));
  const next = commitFile(repo.worktree, "five.txt", "five\n");
  timer.tickEvery(OPEN_LOCAL_REFRESH_EVERY_MS);
  expect(await changed).toBe(repo.remote);
  expect(poller.localStatus()[0]?.branches[0]?.head).toBe(next);
  poller.stop();
});

test("a Local branch matches a cached In-flight PR through the poller", async () => {
  const repo = tempRepo();
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  stores.push(store);
  store.track(repo.remote);
  store.trackClone(repo.remote, repo.main);
  await store.putRepo(repo.remote, listing(repo.remote, [pr(repo.remote, 42)]));
  store.putItem(repo.remote, 42, detail(repo.remote, 42, "feature", repo.pushedSha));
  const poller = createPoller({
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
