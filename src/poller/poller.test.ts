import { afterEach, expect, test } from "bun:test";

import { fakeClock, type FakeClock } from "../fake-clock.ts";
import { RateLimited, type DefaultBranchProbe, type Item, type ItemDetail, type ItemKind, type ItemState, type ListedPR, type PullRequest, type RepoItems, type RepoProbe } from "../github/index.ts";
import { openStore, type Compress, type Store } from "../store/index.ts";
import {
  BACKOFF_WITHOUT_RESET_MS,
  ITEM_FRESH_MS,
  POLL_CONCURRENCY,
  POLL_EVERY_MS,
  PROBE_EVERY_MS,
  createPoller,
  type DefaultBranchCheck,
  type Poller,
} from "./poller.ts";

const OWNER = "vieitesss";

const item = (repo: string, kind: ItemKind, number: number, state: ItemState = "OPEN"): Item => ({
  repo,
  number,
  kind,
  title: `Item ${number}`,
  state,
  author: OWNER,
  url: `https://github.com/${repo}/${kind === "pr" ? "pull" : "issues"}/${number}`,
  updatedAt: "2026-05-01T09:00:00Z",
  body: "",
  isDraft: false,
  mergedAt: state === "MERGED" ? "2026-05-02T09:00:00Z" : null,
  closedAt: state === "CLOSED" ? "2026-05-02T09:00:00Z" : null,
  labels: [],
  links: [],
});

const listedPR = (repo: string, number: number, state: ItemState = "OPEN"): ListedPR => ({
  ...item(repo, "pr", number, state),
  inFlight: false,
  checks: null,
  reviewDecision: null,
  copilot: null,
});

const mergedPR = (repo: string, number: number): PullRequest => {
  const { inFlight: _inFlight, ...pr } = listedPR(repo, number, "MERGED");
  return pr;
};

const repoItems = (repo: string): RepoItems => ({
  repo,
  url: `https://github.com/${repo}`,
  openPRs: [],
  openIssues: [],
  closedPRsLast30Days: [],
  closedLast30Days: [],
});

const itemDetail = (repo: string, kind: ItemKind, number: number, state: ItemState = "OPEN"): ItemDetail => ({
  item: { ...item(repo, kind, number, state), bodyHTML: "" },
  headRefName: null,
  headRefOid: null,
  baseRefName: null,
  viewerDidAuthor: false,
  isCrossRepository: false,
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

/** The repeating timer, reduced to the tick the test fires by hand. */
const fakeTimer = (): {
  setTimer: (tick: () => void, everyMs: number) => () => void;
  tick: (everyMs?: number) => void;
  everyMs: () => number;
  cancelled: () => boolean;
} => {
  const timers: Array<{ tick: () => void; everyMs: number; cancelled: boolean }> = [];
  return {
    setTimer: (fn, everyMs) => {
      const timer = { tick: fn, everyMs, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    tick: (everyMs) => {
      for (const timer of timers) {
        if (!timer.cancelled && (everyMs === undefined || timer.everyMs === everyMs)) timer.tick();
      }
    },
    everyMs: () => timers[0]?.everyMs ?? 0,
    cancelled: () => timers.length > 0 && timers.every((timer) => timer.cancelled),
  };
};

/** Lets the async cycle that a tick started run to its end. */
const drain = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

interface Github {
  repoCalls: string[];
  itemCalls: string[];
  /** Every probe, with the ETag it carried. */
  probes: Array<{ repo: string; etag: string | null }>;
  /** What the fake probe answers, and which repositories it fails for. Mutated by a test. */
  probe: { changed: boolean; etag: string | null; failures: Record<string, Error> };
  /** The state a fetched Item comes back with, by `repo#number`. Defaults to OPEN. */
  states: Map<string, ItemState>;
  /** Every default branch head check, with the ETag it carried. */
  headProbes: Array<{ repo: string; etag: string | null }>;
  /** What the fake default branch probe answers. Mutated by a test. */
  headProbe: (repo: string, etag: string | null) => Promise<DefaultBranchProbe>;
  /** The most `fetchRepo` calls that were ever in flight at once. */
  peak: () => number;
  fetchRepo: (repo: string, owner: string | Promise<string>) => Promise<RepoItems>;
  fetchItem: (repo: string, kind: ItemKind, number: number) => Promise<ItemDetail>;
  fetchProbe: (repo: string, etag: string | null) => Promise<RepoProbe>;
  fetchDefaultBranchProbe: (repo: string, etag: string | null) => Promise<DefaultBranchProbe>;
  viewer: () => Promise<string>;
}

/** Stands in for `src/github`: no network, every call recorded. */
const fakeGithub = (failures: Record<string, Error> = {}): Github => {
  const repoCalls: string[] = [];
  const itemCalls: string[] = [];
  const probes: Array<{ repo: string; etag: string | null }> = [];
  const headProbes: Array<{ repo: string; etag: string | null }> = [];
  const probe = { changed: false, etag: 'W/"v1"' as string | null, failures: {} as Record<string, Error> };
  const states = new Map<string, ItemState>();
  let active = 0;
  let peak = 0;
  const github: Github = {
    repoCalls,
    itemCalls,
    probes,
    headProbes,
    headProbe: async (_repo, etag) => ({ status: "unchanged", etag }),
    probe,
    states,
    peak: () => peak,
    fetchRepo: async (repo) => {
      repoCalls.push(repo);
      active += 1;
      peak = Math.max(peak, active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const failure = failures[repo];
        if (failure !== undefined) throw failure;
        return repoItems(repo);
      } finally {
        active -= 1;
      }
    },
    fetchItem: async (repo, kind, number) => {
      itemCalls.push(`${repo}#${number}`);
      await new Promise((resolve) => setTimeout(resolve, 0));
      return itemDetail(repo, kind, number, states.get(`${repo}#${number}`) ?? "OPEN");
    },
    fetchProbe: async (repo, etag) => {
      probes.push({ repo, etag });
      const failure = probe.failures[repo];
      if (failure !== undefined) throw failure;
      return { changed: probe.changed, etag: probe.etag };
    },
    fetchDefaultBranchProbe: async (repo, etag) => {
      headProbes.push({ repo, etag });
      return github.headProbe(repo, etag);
    },
    viewer: async () => OWNER,
  };
  return github;
};

/** A probe that finds nothing new: enough for a test that is not about probing. */
const quietProbe = async (_repo: string, etag: string | null): Promise<RepoProbe> => ({ changed: false, etag });

interface Harness {
  store: Store;
  poller: Poller;
  github: Github;
  clock: FakeClock;
  timer: ReturnType<typeof fakeTimer>;
}

const stores: Store[] = [];
const pollers: Poller[] = [];

const makePoller = (options: Parameters<typeof createPoller>[0]): Poller => {
  const poller = createPoller(options);
  pollers.push(poller);
  return poller;
};

afterEach(async () => {
  for (const poller of pollers.splice(0)) await poller.stop();
  for (const store of stores.splice(0)) store.close();
});

const harness = (repos: string[], failures: Record<string, Error> = {}, compress?: Compress): Harness => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock, compress);
  stores.push(store);
  for (const repo of repos) store.track(repo);
  const github = fakeGithub(failures);
  const timer = fakeTimer();
  const poller = makePoller({
    store,
    fetchRepo: github.fetchRepo,
    fetchItem: github.fetchItem,
    fetchProbe: github.fetchProbe,
    fetchDefaultBranchProbe: github.fetchDefaultBranchProbe,
    viewer: github.viewer,
    clock,
    setTimer: timer.setTimer,
  });
  return { store, poller, github, clock, timer };
};

test("starting polls every Tracked Repository once, POLL_CONCURRENCY at a time", async () => {
  const repos = Array.from({ length: POLL_CONCURRENCY + 2 }, (_, index) => `prefapp/repo-${index}`);
  const { poller, github, timer, store } = harness(repos);

  poller.start();
  await drain();
  poller.stop();

  expect([...github.repoCalls].sort()).toEqual([...repos].sort());
  expect(github.peak()).toBe(POLL_CONCURRENCY);
  expect(store.getRepo(repos.at(-1) ?? "")?.value.repo).toBe(repos.at(-1));
  expect(timer.everyMs()).toBe(PROBE_EVERY_MS);
  expect(timer.cancelled()).toBe(true);
});

test("a cycle is not over until the store has written what it fetched", async () => {
  // A compression this test finishes by hand: the write is out for as long as the test says.
  const held: Array<() => void> = [];
  const compress = (value: unknown): Promise<Uint8Array> =>
    new Promise((resolve) => {
      held.push(() => resolve(Bun.zstdCompressSync(JSON.stringify(value))));
    });
  const { poller, github, store, timer } = harness(["prefapp/daggerverse"], {}, compress);

  poller.start();
  await drain();

  // The listing came back and is not written yet, so the cycle that fetched it is still running.
  expect(github.repoCalls).toEqual(["prefapp/daggerverse"]);
  expect(store.getRepo("prefapp/daggerverse")).toBeNull();
  expect(held).toHaveLength(1);

  // A tick while the write is out cannot start a cycle, and nothing is cached for it to find.
  timer.tick();
  await drain();
  expect(github.repoCalls).toEqual(["prefapp/daggerverse"]);

  // The write lands, and only then is the cycle over: the next tick finds the cached listing and
  // probes it instead of fetching it again.
  held[0]!();
  await drain();
  timer.tick();
  await drain();
  poller.stop();

  expect(store.getRepo("prefapp/daggerverse")?.value.repo).toBe("prefapp/daggerverse");
  expect(github.repoCalls).toEqual(["prefapp/daggerverse"]);
  expect(github.probes).toEqual([{ repo: "prefapp/daggerverse", etag: null }]);
});

test("a repository with no cached listing is fetched, not probed first", async () => {
  const { poller, github } = harness(["prefapp/daggerverse"]);

  poller.start();
  await drain();
  poller.stop();

  expect(github.repoCalls).toEqual(["prefapp/daggerverse"]);
  // A probe would only tell the poller to fetch what it is about to fetch anyway.
  expect(github.probes).toEqual([]);
});

test("every tick reads the Allowlist as it is now, so an untracked repository stops", async () => {
  const { poller, github, timer, store } = harness(["prefapp/daggerverse", "prefapp/claims"]);
  poller.start();
  await drain();

  store.untrack("prefapp/claims");
  github.probe.changed = true;
  timer.tick();
  await drain();
  poller.stop();

  expect(github.probes.map((probe) => probe.repo)).toEqual(["prefapp/daggerverse"]);
  expect(github.repoCalls).toEqual(["prefapp/daggerverse", "prefapp/claims", "prefapp/daggerverse"]);
});

test("a probe that finds no change refetches no listing", async () => {
  const { poller, github, store } = harness(["prefapp/daggerverse"]);
  await store.putRepo("prefapp/daggerverse", repoItems("prefapp/daggerverse"));

  poller.start();
  await drain();
  poller.stop();

  expect(github.repoCalls).toEqual([]);
  // Nothing is cached about the listing's ETag, so the first probe asks unconditionally.
  expect(github.probes).toEqual([{ repo: "prefapp/daggerverse", etag: null }]);
});

test("a probe that finds a change refetches the listing once, with the ETag it was answered", async () => {
  const { poller, github, store, clock, timer } = harness(["prefapp/daggerverse"]);
  await store.putRepo("prefapp/daggerverse", repoItems("prefapp/daggerverse"));
  github.probe.changed = true;
  github.probe.etag = 'W/"v1"';
  poller.start();
  await drain();

  github.probe.changed = false;
  github.probe.etag = 'W/"v2"';
  clock.advance(PROBE_EVERY_MS);
  timer.tick();
  await drain();
  poller.stop();

  expect(github.repoCalls).toEqual(["prefapp/daggerverse"]);
  expect(github.probes.map((probe) => probe.etag)).toEqual([null, 'W/"v1"']);
});

test("the full refresh runs after POLL_EVERY_MS even when no probe saw a change", async () => {
  const { poller, github, store, clock, timer } = harness(["prefapp/daggerverse"]);
  await store.putRepo("prefapp/daggerverse", repoItems("prefapp/daggerverse"));
  poller.start();
  await drain();

  clock.advance(POLL_EVERY_MS - PROBE_EVERY_MS);
  timer.tick();
  await drain();
  expect(github.repoCalls).toEqual([]);

  clock.advance(PROBE_EVERY_MS);
  timer.tick();
  await drain();
  poller.stop();

  expect(github.repoCalls).toEqual(["prefapp/daggerverse"]);
});

test("a rate limit on a probe silences every probe until it resets", async () => {
  const clock = fakeClock();
  const resetAt = new Date(clock() + 60_000);
  const store = openStore(":memory:", clock);
  stores.push(store);
  store.track("prefapp/daggerverse");
  // Cached and fresh, so the probe is the schedule's first call.
  await store.putRepo("prefapp/daggerverse", repoItems("prefapp/daggerverse"));
  const probes: Array<string | null> = [];
  const repoCalls: string[] = [];
  const timer = fakeTimer();
  let limited = true;
  const poller = makePoller({
    store,
    fetchRepo: async (repo) => {
      repoCalls.push(repo);
      return repoItems(repo);
    },
    fetchItem: async (repo, kind, number) => itemDetail(repo, kind, number),
    fetchProbe: async (_repo, etag) => {
      probes.push(etag);
      if (limited) throw new RateLimited(resetAt, "GitHub rate limit: slow down");
      return { changed: true, etag };
    },
    viewer: async () => OWNER,
    clock,
    setTimer: timer.setTimer,
  });

  poller.start();
  await drain();
  expect(poller.status().backedOffUntil).toEqual(resetAt);
  expect(repoCalls).toEqual([]);

  timer.tick();
  await drain();
  expect(probes).toHaveLength(1);

  limited = false;
  clock.advance(60_000);
  timer.tick();
  await drain();
  poller.stop();

  expect(probes).toHaveLength(2);
  expect(repoCalls).toEqual(["prefapp/daggerverse"]);
  expect(poller.status().backedOffUntil).toBeNull();
});

test("an untracked repository is never probed", async () => {
  const { poller, github, store, timer } = harness(["prefapp/daggerverse"]);
  // Cached and fresh, so the probe is the one read the schedule makes.
  await store.putRepo("prefapp/daggerverse", repoItems("prefapp/daggerverse"));
  poller.start();
  await drain();
  store.untrack("prefapp/daggerverse");

  timer.tick();
  await drain();
  poller.stop();

  expect(github.probes.map((probe) => probe.repo)).toEqual(["prefapp/daggerverse"]);
  // The probe found nothing new, so the untracked repository's listing is never fetched.
  expect(github.repoCalls).toEqual([]);
});

test("a rate limit stops every call until it resets, then polling resumes", async () => {
  const clock = fakeClock();
  const resetAt = new Date(clock() + 60_000);
  let limited = true;
  const repoCalls: string[] = [];
  const store = openStore(":memory:", clock);
  stores.push(store);
  store.track("prefapp/daggerverse");
  const timer = fakeTimer();
  const poller = makePoller({
    store,
    fetchRepo: async (repo) => {
      repoCalls.push(repo);
      if (limited) {
        limited = false;
        throw new RateLimited(resetAt, "GitHub rate limit: slow down");
      }
      return repoItems(repo);
    },
    fetchItem: async (repo, kind, number) => itemDetail(repo, kind, number),
    fetchProbe: quietProbe,
    viewer: async () => OWNER,
    clock,
    setTimer: timer.setTimer,
  });

  poller.start();
  await drain();
  expect(poller.status().backedOffUntil).toEqual(resetAt);
  expect(poller.status().repos[0]?.lastError).toContain("rate limit");

  // Backed off: neither the schedule nor a manual refresh reaches GitHub.
  timer.tick();
  await poller.refreshRepo("prefapp/daggerverse");
  await drain();
  expect(repoCalls).toHaveLength(1);

  // Past the reset: the next tick fetches again and the error is cleared.
  clock.advance(60_000);
  expect(poller.status().backedOffUntil).toBeNull();
  timer.tick();
  await drain();
  poller.stop();

  expect(repoCalls).toEqual(["prefapp/daggerverse", "prefapp/daggerverse"]);
  expect(poller.status().repos[0]?.lastError).toBeNull();
  expect(poller.status().repos[0]?.lastSuccessAt).toEqual(new Date(clock()));
});

test("one failing repository keeps its cached value and does not block the others", async () => {
  const { poller, github, store, timer } = harness(["prefapp/a", "prefapp/b", "prefapp/c"], {
    "prefapp/b": new Error("gh api graphql failed (502): bad gateway"),
  });
  await store.putRepo("prefapp/b", repoItems("prefapp/b"));
  github.probe.changed = true;

  poller.start();
  await drain();
  poller.stop();

  expect([...github.repoCalls].sort()).toEqual(["prefapp/a", "prefapp/b", "prefapp/c"]);
  const [a, b, c] = poller.status().repos;
  expect([a?.lastSuccessAt !== null, c?.lastSuccessAt !== null]).toEqual([true, true]);
  // Its probe answered, so that read succeeded; what failed is the listing fetch.
  expect(b?.lastSuccessAt).not.toBeNull();
  expect(b?.lastError).toContain("502");
  expect(store.getRepo("prefapp/b")?.value.repo).toBe("prefapp/b");
  expect(store.getRepo("prefapp/c")?.value.repo).toBe("prefapp/c");
  expect(timer.everyMs()).toBe(PROBE_EVERY_MS);
});

test("a refresh starts its fetch before the login resolves", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  stores.push(store);
  store.track("prefapp/daggerverse");
  const order: string[] = [];
  let release: (login: string) => void = () => {};
  const poller = makePoller({
    store,
    fetchRepo: async (repo, owner) => {
      order.push("fetch");
      await owner;
      order.push("login");
      return repoItems(repo);
    },
    fetchItem: async (repo, kind, number) => itemDetail(repo, kind, number),
    fetchProbe: quietProbe,
    viewer: () =>
      new Promise<string>((answer) => {
        release = answer;
      }),
    clock,
    setTimer: () => () => {},
  });

  const refreshing = poller.refreshRepo("prefapp/daggerverse");
  await drain();
  expect(order).toEqual(["fetch"]);

  release(OWNER);
  await refreshing;
  expect(order).toEqual(["fetch", "login"]);
  expect(store.getRepo("prefapp/daggerverse")?.value.repo).toBe("prefapp/daggerverse");
});

test("a login that fails while the fetch is out is a repository error, not a dead process", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  stores.push(store);
  store.track("prefapp/daggerverse");
  let logins = 0;
  const poller = makePoller({
    store,
    // Fails without ever reading the login, the way a listing GitHub refused does.
    fetchRepo: async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      throw new Error("gh: request failed");
    },
    fetchItem: async (repo, kind, number) => itemDetail(repo, kind, number),
    fetchProbe: quietProbe,
    viewer: async () => {
      logins += 1;
      throw new Error("gh: not logged in");
    },
    clock,
    setTimer: () => () => {},
  });

  // Left unhandled, the login's rejection would end the process: the fetch never reads it.
  await poller.refreshRepo("prefapp/daggerverse");
  expect(store.getRepo("prefapp/daggerverse")).toBeNull();
  expect(poller.status().repos[0]?.lastError).toBe("gh: not logged in");

  // A failed login is not cached as a failure: the next pass asks for it again.
  await poller.refreshRepo("prefapp/daggerverse");
  expect(logins).toBe(2);
});

test("concurrent manual refreshes of one repository share a single fetch", async () => {
  const { poller, github } = harness(["prefapp/daggerverse"]);

  await Promise.all([
    poller.refreshRepo("prefapp/daggerverse"),
    poller.refreshRepo("prefapp/daggerverse"),
    poller.refreshRepo("prefapp/daggerverse"),
  ]);

  expect(github.repoCalls).toEqual(["prefapp/daggerverse"]);
});

/** A poller whose listing fetches only finish when the test releases them, and counts what ran at once. */
const releasedFetches = (
  repos: string[],
): { poller: Poller; calls: string[]; probes: string[]; peak: () => number; release: () => void } => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  stores.push(store);
  for (const repo of repos) store.track(repo);
  const calls: string[] = [];
  const probes: string[] = [];
  const releases: Array<() => void> = [];
  let active = 0;
  let peak = 0;
  const poller = makePoller({
    store,
    fetchRepo: async (repo) => {
      calls.push(repo);
      active += 1;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => releases.push(resolve));
      active -= 1;
      return repoItems(repo);
    },
    fetchItem: async (repo, kind, number) => itemDetail(repo, kind, number),
    fetchProbe: async (repo, etag) => {
      probes.push(repo);
      return { changed: false, etag };
    },
    viewer: async () => OWNER,
    clock,
  });
  return {
    poller,
    calls,
    probes,
    peak: () => peak,
    release: () => releases.splice(0).forEach((resolve) => resolve()),
  };
};

test("repositories a screen asks for are fetched POLL_CONCURRENCY at a time, after the asking turn", async () => {
  const repos = Array.from({ length: 10 }, (_, index) => `a/${index}`);
  const { poller, calls, peak, release } = releasedFetches(repos);
  let landed = 0;

  poller.refreshMissing(repos, () => {
    landed += 1;
  });

  // The frame that asked is drawn first: nothing starts in the caller's turn.
  expect(calls).toEqual([]);

  await drain();
  expect(calls).toHaveLength(POLL_CONCURRENCY);

  // One round lands: the next POLL_CONCURRENCY start, and never more than that at once.
  release();
  await drain();
  expect(calls).toHaveLength(POLL_CONCURRENCY * 2);
  expect(landed).toBe(POLL_CONCURRENCY);

  release();
  await drain();
  release();
  await drain();

  expect([...calls].sort()).toEqual([...repos].sort());
  expect(peak()).toBe(POLL_CONCURRENCY);
  // Each repository that finished said so, so a screen redraws as its rows arrive.
  expect(landed).toBe(repos.length);
});

test("a repository already queued or in flight is asked for once", async () => {
  const repos = Array.from({ length: POLL_CONCURRENCY + 2 }, (_, index) => `a/${index}`);
  const { poller, calls, release } = releasedFetches(repos);

  // Asked twice in one turn: once.
  poller.refreshMissing(repos, () => {});
  poller.refreshMissing(repos, () => {});
  await drain();
  expect(calls).toHaveLength(POLL_CONCURRENCY);

  // Asked again while a round is out and the rest are queued: still once.
  poller.refreshMissing(repos, () => {});
  await drain();
  expect(calls).toHaveLength(POLL_CONCURRENCY);

  release();
  await drain();
  release();
  await drain();

  expect([...calls].sort()).toEqual([...repos].sort());
});

test("a repository the owner refreshed while it waited its turn is not fetched a second time", async () => {
  const repos = Array.from({ length: 10 }, (_, index) => `acme/r${index}`);
  const last = repos.at(-1) ?? "";
  const { poller, calls, release } = releasedFetches(repos);
  let landed = 0;

  poller.refreshMissing(repos, () => {
    landed += 1;
  });
  await drain();
  expect(calls).toHaveLength(POLL_CONCURRENCY);

  // `R` on the last one, still waiting its turn: it lands before the queue reaches it.
  const refreshed = poller.refreshRepo(last);
  release();
  await refreshed;

  for (let round = 0; round < 6; round += 1) {
    release();
    await drain();
  }

  // The queue found it cached and said so, instead of asking GitHub the same thing again.
  expect([...calls].sort()).toEqual([...repos].sort());
  expect(landed).toBe(repos.length);
});

test("stopping the poller starts no fetch that was still waiting its turn", async () => {
  const repos = Array.from({ length: 10 }, (_, index) => `a/${index}`);
  const { poller, calls, release } = releasedFetches(repos);

  poller.refreshMissing(repos, () => {});
  poller.start();
  await drain();
  const beforeStop = calls.length;
  expect(beforeStop).toBe(POLL_CONCURRENCY);

  poller.stop();
  for (let round = 0; round < 6; round += 1) {
    release();
    await drain();
  }

  expect(calls).toHaveLength(beforeStop);
});

test("a screen's asks and the schedule's cycle never add up to more than POLL_CONCURRENCY", async () => {
  const repos = Array.from({ length: 10 }, (_, index) => `a/${index}`);
  const { poller, calls, probes, peak, release } = releasedFetches(repos);

  // The frame asked for every one of them at a cold start, in the other order, while the
  // schedule's first cycle runs over the same cold store: two callers, one pool of workers.
  poller.refreshMissing([...repos].reverse(), () => {});
  poller.start();
  await drain();
  expect(calls).toHaveLength(POLL_CONCURRENCY);
  expect(peak()).toBe(POLL_CONCURRENCY);

  for (let round = 0; round < 6; round += 1) {
    release();
    await drain();
  }
  poller.stop();

  expect([...calls].sort()).toEqual([...repos].sort());
  expect(peak()).toBe(POLL_CONCURRENCY);
  // The cycle had nothing to add for what a screen already queued: no probe of a listing the
  // poller was about to fetch anyway.
  expect(probes).toEqual([]);
});

test("an Item fetched a moment ago is served from the cache, not refetched", async () => {
  const { poller, github, store, clock } = harness(["prefapp/daggerverse"]);
  store.putItem("prefapp/daggerverse", 465, itemDetail("prefapp/daggerverse", "pr", 465));

  await poller.refreshItem("prefapp/daggerverse", "pr", 465);
  expect(github.itemCalls).toEqual([]);

  clock.advance(ITEM_FRESH_MS);
  await poller.refreshItem("prefapp/daggerverse", "pr", 465);

  expect(github.itemCalls).toEqual(["prefapp/daggerverse#465"]);
  expect(store.getItem("prefapp/daggerverse", 465)?.value.item.number).toBe(465);
});

test("an Item refreshed as merged while the listing still has it open refetches the listing", async () => {
  const { poller, github, store } = harness(["prefapp/daggerverse"]);
  await store.putRepo("prefapp/daggerverse", {
    ...repoItems("prefapp/daggerverse"),
    openPRs: [listedPR("prefapp/daggerverse", 465)],
  });
  github.states.set("prefapp/daggerverse#465", "MERGED");

  await poller.refreshItem("prefapp/daggerverse", "pr", 465);

  expect(github.itemCalls).toEqual(["prefapp/daggerverse#465"]);
  expect(github.repoCalls).toEqual(["prefapp/daggerverse"]);
  // The listing the page reads no longer holds it open.
  expect(store.getRepo("prefapp/daggerverse")?.value.openPRs).toEqual([]);
});

test("an Item refreshed as closed while the listing still has it open refetches the listing", async () => {
  const { poller, github, store } = harness(["prefapp/daggerverse"]);
  await store.putRepo("prefapp/daggerverse", {
    ...repoItems("prefapp/daggerverse"),
    openIssues: [item("prefapp/daggerverse", "issue", 472)],
  });
  github.states.set("prefapp/daggerverse#472", "CLOSED");

  await poller.refreshItem("prefapp/daggerverse", "issue", 472);

  expect(github.repoCalls).toEqual(["prefapp/daggerverse"]);
  expect(store.getRepo("prefapp/daggerverse")?.value.openIssues).toEqual([]);
});

test("an Item refreshed as open while the listing has it merged refetches the listing", async () => {
  const { poller, github, store } = harness(["prefapp/daggerverse"]);
  await store.putRepo("prefapp/daggerverse", {
    ...repoItems("prefapp/daggerverse"),
    closedPRsLast30Days: [mergedPR("prefapp/daggerverse", 465)],
  });

  await poller.refreshItem("prefapp/daggerverse", "pr", 465);

  expect(github.repoCalls).toEqual(["prefapp/daggerverse"]);
});

test("an Item whose state matches the listing's list fetches no listing", async () => {
  const { poller, github, store } = harness(["prefapp/daggerverse"]);
  await store.putRepo("prefapp/daggerverse", {
    ...repoItems("prefapp/daggerverse"),
    openPRs: [listedPR("prefapp/daggerverse", 465)],
  });

  await poller.refreshItem("prefapp/daggerverse", "pr", 465);

  expect(github.itemCalls).toEqual(["prefapp/daggerverse#465"]);
  expect(github.repoCalls).toEqual([]);
});

test("an Item the listing holds nowhere contradicts nothing, so no listing is fetched", async () => {
  const { poller, github, store } = harness(["prefapp/daggerverse"]);
  await store.putRepo("prefapp/daggerverse", repoItems("prefapp/daggerverse"));

  await poller.refreshItem("prefapp/daggerverse", "pr", 465);

  expect(github.repoCalls).toEqual([]);
});

test("a forced refresh drops the freshness rule, so a write's new state can be read back", async () => {
  const { poller, github, store } = harness(["prefapp/daggerverse"]);
  store.putItem("prefapp/daggerverse", 465, itemDetail("prefapp/daggerverse", "pr", 465));

  await poller.refreshItem("prefapp/daggerverse", "pr", 465, { force: true });

  expect(github.itemCalls).toEqual(["prefapp/daggerverse#465"]);
});

test("an Item with nothing cached is fetched and stored", async () => {
  const { poller, github, store } = harness(["prefapp/daggerverse"]);

  await poller.refreshItem("prefapp/daggerverse", "issue", 472);

  expect(github.itemCalls).toEqual(["prefapp/daggerverse#472"]);
  expect(store.getItem("prefapp/daggerverse", 472)?.value.item.kind).toBe("issue");
});

test("untracked: no fetch, no row", async () => {
  const { poller, github, store } = harness([]);

  await poller.refreshRepo("prefapp/daggerverse");
  await poller.refreshItem("prefapp/daggerverse", "pr", 465);

  expect(github.repoCalls).toEqual([]);
  expect(github.itemCalls).toEqual([]);
  expect(store.getRepo("prefapp/daggerverse")).toBeNull();
  expect(store.getItem("prefapp/daggerverse", 465)).toBeNull();
  expect(poller.status().repos).toEqual([]);
});

test("a repository name in any case is one repository: one fetch, one status entry", async () => {
  const { poller, github, store, clock } = harness(["prefapp/claims"]);

  await Promise.all([poller.refreshRepo("prefapp/claims"), poller.refreshRepo("Prefapp/Claims")]);

  expect(github.repoCalls).toEqual(["prefapp/claims"]);
  expect(store.getRepo("prefapp/claims")?.value.repo).toBe("prefapp/claims");
  expect(poller.status().repos).toEqual([
    { repo: "prefapp/claims", lastSuccessAt: new Date(clock()), lastError: null },
  ]);

  await Promise.all([
    poller.refreshItem("prefapp/claims", "pr", 465),
    poller.refreshItem("Prefapp/Claims", "pr", 465),
  ]);

  expect(github.itemCalls).toEqual(["prefapp/claims#465"]);
  expect(store.getItem("prefapp/claims", 465)?.value.item.number).toBe(465);
});

test("a repository untracked mid-cycle is neither fetched nor written back to the cache", async () => {
  const store = openStore(":memory:");
  stores.push(store);
  // Enough in flight to take every worker, so "b/two" waits its turn.
  const inFlight = Array.from({ length: POLL_CONCURRENCY }, (_, index) => `a/${index}`);
  for (const repo of [...inFlight, "b/two"]) store.track(repo);
  const repoCalls: string[] = [];
  const releases: Array<() => void> = [];
  const timer = fakeTimer();
  const poller = makePoller({
    store,
    fetchRepo: async (repo) => {
      repoCalls.push(repo);
      await new Promise<void>((resolve) => releases.push(resolve));
      return repoItems(repo);
    },
    fetchItem: async (repo, kind, number) => itemDetail(repo, kind, number),
    fetchProbe: quietProbe,
    viewer: async () => OWNER,
    setTimer: timer.setTimer,
  });

  poller.start();
  await drain();
  expect(repoCalls).toEqual(inFlight);

  for (const repo of [...inFlight, "b/two"]) store.untrack(repo);
  for (const release of releases.splice(0)) release();
  await drain();
  poller.stop();

  expect(repoCalls).toEqual(inFlight);
  for (const repo of [...inFlight, "b/two"]) expect(store.getRepo(repo)).toBeNull();
  expect(poller.status().repos).toEqual([]);

  // Re-tracking starts clean: the untracked repository kept neither result nor error.
  store.track("a/0");
  expect(poller.status().repos).toEqual([{ repo: "a/0", lastSuccessAt: null, lastError: null }]);
});

test("a write the store refused is no success: untrack mid-fetch leaves no lastSuccessAt after re-track", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  stores.push(store);
  store.track("a/one");
  let release = (): void => {};
  const poller = makePoller({
    store,
    fetchRepo: async (repo) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return repoItems(repo);
    },
    fetchItem: async (repo, kind, number) => itemDetail(repo, kind, number),
    fetchProbe: quietProbe,
    viewer: async () => OWNER,
    clock,
  });

  const refreshing = poller.refreshRepo("a/one");
  await drain();
  store.untrack("a/one");
  release();
  await refreshing;
  store.track("a/one");

  expect(store.getRepo("a/one")).toBeNull();
  expect(poller.status().repos).toEqual([{ repo: "a/one", lastSuccessAt: null, lastError: null }]);
});

test("a probe answered after its repository was untracked records neither ETag nor success", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  stores.push(store);
  store.track("a/one");
  // Cached and fresh, so each cycle asks the probe first, as the schedule does.
  await store.putRepo("a/one", repoItems("a/one"));
  const probes: Array<{ etag: string | null; answer: (probe: RepoProbe) => void }> = [];
  const etags: Array<string | null> = [];
  const poller = makePoller({
    store,
    fetchRepo: async (repo) => repoItems(repo),
    fetchItem: async (repo, kind, number) => itemDetail(repo, kind, number),
    fetchProbe: (_repo, etag) =>
      new Promise<RepoProbe>((answer) => {
        etags.push(etag);
        probes.push({ etag, answer });
      }),
    viewer: async () => OWNER,
    clock,
    setTimer: () => () => {},
  });

  poller.start();
  await drain();
  store.untrack("a/one");
  probes.shift()?.answer({ changed: true, etag: '"stale"' });
  await drain();
  store.track("a/one");
  // Cached and fresh, so the re-tracked repository asks the probe again instead of a cold fetch.
  await store.putRepo("a/one", repoItems("a/one"));

  // The re-tracked repository starts fresh: no ETag, no success, from the untracked run.
  poller.stop();
  poller.start();
  await drain();
  expect(etags).toEqual([null, null]);
  expect(poller.status().repos).toEqual([{ repo: "a/one", lastSuccessAt: null, lastError: null }]);
  probes.shift()?.answer({ changed: false, etag: null });
  await drain();
  poller.stop();
});

test("a repository untracked before its re-track starts fresh", async () => {
  const { poller, store, clock, github } = harness(["a/one"]);
  await poller.refreshRepo("a/one");
  expect(poller.status().repos[0]?.lastSuccessAt).toEqual(new Date(clock()));

  store.untrack("a/one");
  // The poller reads the Allowlist and finds the repository gone: it forgets it.
  await poller.refreshRepo("a/one");
  expect(github.repoCalls).toEqual(["a/one"]);
  store.track("a/one");

  expect(poller.status().repos).toEqual([{ repo: "a/one", lastSuccessAt: null, lastError: null }]);
});

test("a name that is not a repository resolves quietly, for a repository and for an Item", async () => {
  const { poller, github } = harness([]);

  await poller.refreshRepo("not-a-repo");
  await poller.refreshItem("not-a-repo", "pr", 1);

  expect(github.repoCalls).toEqual([]);
  expect(github.itemCalls).toEqual([]);
});

test("a rate limit met by a write, outside a fetch, stops every call until it resets", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  stores.push(store);
  store.track("prefapp/daggerverse");
  const repoCalls: string[] = [];
  const poller = makePoller({
    store,
    fetchRepo: async (repo) => {
      repoCalls.push(repo);
      return repoItems(repo);
    },
    fetchItem: async (repo, kind, number) => itemDetail(repo, kind, number),
    viewer: async () => OWNER,
    clock,
  });

  poller.backOff(new RateLimited(new Date(clock() + 60_000), "GitHub rate limit: slow down"));
  expect(poller.status().backedOffUntil).toEqual(new Date(clock() + 60_000));

  await poller.refreshRepo("prefapp/daggerverse");
  expect(repoCalls).toEqual([]);

  // Past the reset the next refresh reaches GitHub again, as it does after a fetch met the limit.
  clock.advance(60_000);
  await poller.refreshRepo("prefapp/daggerverse");
  expect(repoCalls).toEqual(["prefapp/daggerverse"]);
});

test("a rate limit with an unusable reset still backs off for one interval", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  stores.push(store);
  store.track("prefapp/daggerverse");
  let calls = 0;
  const poller = makePoller({
    store,
    fetchRepo: async () => {
      calls += 1;
      throw new RateLimited(new Date(Number.NaN), "GitHub rate limit: slow down");
    },
    fetchProbe: quietProbe,
    fetchItem: async (repo, kind, number) => itemDetail(repo, kind, number),
    viewer: async () => OWNER,
    clock,
  });

  await poller.refreshRepo("prefapp/daggerverse");
  expect(poller.status().backedOffUntil).toEqual(new Date(clock() + BACKOFF_WITHOUT_RESET_MS));

  await poller.refreshRepo("prefapp/daggerverse");
  expect(calls).toBe(1);
});

test("status lists the Allowlist in order, with nothing known before the first poll", async () => {
  const { poller } = harness(["prefapp/daggerverse", "prefapp/claims"]);

  expect(poller.status()).toEqual({
    repos: [
      { repo: "prefapp/daggerverse", lastSuccessAt: null, lastError: null },
      { repo: "prefapp/claims", lastSuccessAt: null, lastError: null },
    ],
    backedOffUntil: null,
  });
});

test("two views of one repository share one default branch check, and a 304 restates the last head", async () => {
  const { poller, github, timer } = harness(["acme/busy"]);
  poller.start();
  let answers = 0;
  github.headProbe = async (_repo, etag) => {
    answers += 1;
    return answers === 1 ? { status: "head", sha: "a1", etag: 'W/"1"' } : { status: "unchanged", etag };
  };
  const first: DefaultBranchCheck[] = [];
  const second: DefaultBranchCheck[] = [];
  const releaseFirst = poller.watchDefaultBranch("acme/busy", (check) => first.push(check));
  const releaseSecond = poller.watchDefaultBranch("acme/busy", (check) => second.push(check));

  timer.tick(PROBE_EVERY_MS);
  await drain();
  expect(github.headProbes).toEqual([{ repo: "acme/busy", etag: null }]);
  expect(first).toEqual([{ status: "head", sha: "a1" }]);
  expect(second).toEqual([{ status: "head", sha: "a1" }]);

  releaseFirst();
  timer.tick(PROBE_EVERY_MS);
  await drain();
  expect(github.headProbes).toEqual([
    { repo: "acme/busy", etag: null },
    { repo: "acme/busy", etag: 'W/"1"' },
  ]);
  expect(first).toHaveLength(1);
  expect(second.at(-1)).toEqual({ status: "head", sha: "a1" });

  releaseSecond();
  timer.tick(PROBE_EVERY_MS);
  await drain();
  expect(github.headProbes).toHaveLength(2);
});

test("a default branch check still out is skipped, and the other watched repositories are checked on schedule", async () => {
  const { poller, github, timer } = harness(["acme/hang", "acme/good"]);
  poller.start();
  github.headProbe = async (repo) =>
    repo === "acme/hang"
      ? await new Promise<DefaultBranchProbe>(() => {})
      : { status: "head", sha: "good", etag: 'W/"good"' };
  const goodChecks: DefaultBranchCheck[] = [];
  poller.watchDefaultBranch("acme/hang", () => {});

  timer.tick(PROBE_EVERY_MS);
  await drain();
  expect(github.headProbes).toEqual([{ repo: "acme/hang", etag: null }]);

  poller.watchDefaultBranch("acme/good", (check) => goodChecks.push(check));
  timer.tick(PROBE_EVERY_MS);
  await drain();
  expect(github.headProbes).toEqual([
    { repo: "acme/hang", etag: null },
    { repo: "acme/good", etag: null },
  ]);
  expect(goodChecks).toEqual([{ status: "head", sha: "good" }]);

  timer.tick(PROBE_EVERY_MS);
  await drain();
  expect(github.headProbes.filter((probe) => probe.repo === "acme/hang")).toHaveLength(1);
  expect(github.headProbes.filter((probe) => probe.repo === "acme/good")).toHaveLength(2);
});

test("a default branch check that meets a rate limit starts the back-off and runs again once it clears", async () => {
  const { poller, github, timer, clock } = harness(["acme/busy"]);
  poller.start();
  let attempts = 0;
  github.headProbe = async () => {
    attempts += 1;
    if (attempts === 1) throw new RateLimited(new Date(clock() + 30_000), "GitHub rate limit: slow down");
    return { status: "head", sha: "a1", etag: 'W/"1"' };
  };
  const seen: DefaultBranchCheck[] = [];
  poller.watchDefaultBranch("acme/busy", (check) => seen.push(check));

  timer.tick(PROBE_EVERY_MS);
  await drain();
  expect(seen).toEqual([{ status: "failed", error: "GitHub rate limit: slow down" }]);
  expect(poller.status().backedOffUntil).toEqual(new Date(clock() + 30_000));

  timer.tick(PROBE_EVERY_MS);
  await drain();
  expect(attempts).toBe(1);
  clock.advance(30_000);
  timer.tick(PROBE_EVERY_MS);
  await drain();
  expect(attempts).toBe(2);
  expect(seen.at(-1)).toEqual({ status: "head", sha: "a1" });
});

