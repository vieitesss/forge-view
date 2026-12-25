// Keeps the cache fresh from GitHub (ADR 0002): a change probe on every Tracked Repository each
// minute and a full listing refresh only when one says so (or after five anyway), one Item when
// it is opened, and silence while GitHub's rate limit is spent. Nothing here talks to GitHub or
// to SQLite itself: `src/github` fetches, `src/store` stores, and both come in as functions so
// tests need neither the network nor a wait.

import {
  RateLimited,
  fetchItem as githubItem,
  fetchRepo as githubRepo,
  probeDefaultBranchHead,
  probeRepo as githubProbe,
  viewer as githubViewer,
  type DefaultBranchProbe,
  type Item,
  type ItemDetail,
  type ItemKind,
  type RepoItems,
  type RepoProbe,
} from "../github/index.ts";
import { systemClock, type Clock } from "../clock.ts";
import {
  localBranchSnapshot,
  localCloneFingerprint,
  localWorktreeSnapshot,
  mapPool,
  type ContentsStamp,
  type LocalBranch,
  type LocalCloneSnapshot,
  type LocalPullRequest,
} from "../local/index.ts";
import { parseRepo } from "../repo-id.ts";
import type { Store } from "../store/index.ts";

/** How often each Tracked Repository's listing is probed for a change. ADR 0002 fixes it at a minute. */
export const PROBE_EVERY_MS = 60 * 1000;

/**
 * How often each Tracked Repository is fully refetched at the latest. A probe cannot see a
 * check or Copilot Verdict move, because neither bumps the Item's `updatedAt`.
 */
export const POLL_EVERY_MS = 5 * 60 * 1000;

/**
 * An Item cached less than this ago is not refetched: the page serves it and the fetch
 * would only repeat what the schedule has already read a moment earlier.
 */
export const ITEM_FRESH_MS = 30 * 1000;

/** How long to stay quiet when GitHub refused without saying when it resets: one interval. */
export const BACKOFF_WITHOUT_RESET_MS = POLL_EVERY_MS;

/** How often every Tracked Clone's worktrees are read for Local branches. ADR 0011 fixes it at 10s. */
export const LOCAL_POLL_EVERY_MS = 10 * 1000;

/** How often the one open Local branch is refreshed. ADR 0011 fixes it at 2s. */
export const OPEN_LOCAL_REFRESH_EVERY_MS = 2 * 1000;

/**
 * How many Tracked Repositories one pass probes (and refreshes) at once: enough that a long
 * Allowlist does not wait out one round trip per repository, few enough to stay a gentle client.
 */
export const POLL_CONCURRENCY = 4;

export interface RepoStatus {
  repo: string;
  /** When a GitHub read for this repository last succeeded; null until one does. */
  lastSuccessAt: Date | null;
  /** The last failure, cleared by the next success. */
  lastError: string | null;
}

/** What the UI reads: it never triggers a fetch and never waits for one. */
export interface PollerStatus {
  /** Every Tracked Repository, in Allowlist order. */
  repos: RepoStatus[];
  /** No GitHub call is made before this; null when not backed off. */
  backedOffUntil: Date | null;
}

/** One Tracked Repository's Local branches and clone error, held in memory only. */
export interface LocalRepoStatus {
  repo: string;
  branches: LocalBranch[];
  lastError: string | null;
}

/** A Local branch a screen has open, which the faster loop can follow. */
export interface OpenLocalBranch {
  repo: string;
  branch: string;
}

/** An open Local branch and what its files looked like when the faster loop last read them. */
interface WatchedLocalBranch extends OpenLocalBranch {
  openedAt: number;
  /** The last ContentsStamp's text; null until the first read. */
  contents: string | null;
}

/** What a scheduled check of an open default branch head learned. */
export type DefaultBranchCheck =
  | { status: "head"; sha: string }
  | { status: "empty" }
  | { status: "unchanged" }
  | { status: "failed"; error: string };

/** A Repository view watching its repository's default branch head. */
interface WatchedDefaultBranch {
  repo: string;
  listener: (check: DefaultBranchCheck) => void;
}

/** One Tracked Clone's read inside a repository snapshot: its snapshot, or the error that failed it. */
export type LocalCloneRead =
  | { path: string; error: null; snapshot: LocalCloneSnapshot }
  | { path: string; error: string; snapshot: null };

/** One repository's Local branches and clone error, read once without touching the poller. */
export interface LocalRepoSnapshot {
  branches: LocalBranch[];
  lastError: string | null;
  fingerprint: string;
  /** Per-clone reads behind `branches`; absent when a caller injected a hand-made snapshot. */
  clones?: LocalCloneRead[];
}

export interface PollerDeps {
  store: Store;
  /** Defaults to the read-only GitHub layer; injected in tests. */
  fetchRepo?: (repo: string, owner: string | Promise<string>) => Promise<RepoItems>;
  /** Reads one repository's Local branches; injected in tests. */
  localSnapshot?: (store: Store, repo: string) => Promise<LocalRepoSnapshot>;
  fetchProbe?: (repo: string, etag: string | null) => Promise<RepoProbe>;
  /** Checks one repository's default branch head with its last ETag; injected in tests. */
  fetchDefaultBranchProbe?: (repo: string, etag: string | null) => Promise<DefaultBranchProbe>;
  fetchItem?: (repo: string, kind: ItemKind, number: number) => Promise<ItemDetail>;
  /** The owner's login, asked for once. */
  viewer?: () => Promise<string>;
  clock?: Clock;
  /** Starts a repeating tick and returns its cancel; injected so tests never wait. */
  setTimer?: (tick: () => void, everyMs: number) => () => void;
}

export interface Poller {
  /** Probes now, then every PROBE_EVERY_MS. Starting a started poller does nothing. */
  start(): void;
  /**
   * Cancels the schedule. What waited its turn is dropped, a fetch already out finishes, and no
   * fetch starts after. Resolves when an in-flight Local branch poll has finished.
   */
  stop(): Promise<void>;
  /** Refreshes one repository now, outside the schedule. Never rejects. */
  refreshRepo(repo: string): Promise<void>;
  /**
   * Asks for repositories a screen found nothing cached for. Returns at once and starts nothing
   * in the caller's turn — the frame that asked is drawn first — then fetches them in the schedule's
   * own pool, at most POLL_CONCURRENCY GitHub reads at once, each once whether it was already
   * queued, cached or in flight. `landed` runs as each one finishes, so a screen draws its rows as
   * they arrive.
   */
  refreshMissing(repos: readonly string[], landed: () => void): void;
  /**
   * Stores a fresh copy of one Item unless its cached copy is younger than ITEM_FRESH_MS;
   * `force` skips that rule for a caller whose own write just made the cached copy stale.
   * Answers whether GitHub was read and its answer stored, so a caller that forced the read
   * can refuse instead of acting on the cached copy.
   */
  refreshItem(repo: string, kind: ItemKind, number: number, options?: { force?: boolean }): Promise<boolean>;
  /** Stops every GitHub call until the limit resets, for a write that met it outside a fetch. */
  backOff(error: RateLimited): void;
  status(): PollerStatus;
  /**
   * Refreshes an open Local branch every OPEN_LOCAL_REFRESH_EVERY_MS until the returned release is
   * called. Of several open at once only the last one opened is refreshed; releasing it goes back to
   * the one opened before it.
   */
  watchLocalBranch(branch: OpenLocalBranch): () => void;
  /**
   * Checks this repository's default branch head every PROBE_EVERY_MS until the returned release is
   * called. Two views of one repository share one check; a check is skipped while backed off or
   * untracked.
   */
  watchDefaultBranch(repo: string, listener: (check: DefaultBranchCheck) => void): () => void;
  /** The in-memory Local branches and clone errors, in Allowlist order. Never in SQLite. */
  localStatus(): LocalRepoStatus[];
  /** Polls every Tracked Clone's Local branches now, outside the schedule. Never rejects. */
  refreshLocal(): Promise<void>;
  /** Calls `listener` with a repository when its Local branches or clone error changed. */
  subscribeLocalChanges(listener: (repo: string) => void): () => void;
}

const defaultTimer = (tick: () => void, everyMs: number): (() => void) => {
  const id = setInterval(tick, everyMs);
  return () => clearInterval(id);
};

/** The cached facts of each In-flight PR, read from its cached Item detail. */
function cachedPullRequests(store: Store, repo: string): LocalPullRequest[] {
  const listing = store.getRepo(repo)?.value;
  if (listing === undefined) return [];
  const prs: LocalPullRequest[] = [];
  for (const pr of listing.openPRs) {
    if (!pr.inFlight) continue;
    const detail = store.getItem(repo, pr.number)?.value;
    if (detail === undefined) continue;
    prs.push({
      number: pr.number,
      headRefName: detail.headRefName,
      headRefOid: detail.headRefOid,
      baseRefName: detail.baseRefName,
    });
  }
  return prs;
}

/** Composes per-clone reads into one repository snapshot, in clone order. */
function composeLocalSnapshot(clones: LocalCloneRead[]): LocalRepoSnapshot {
  const branches = clones.flatMap((clone) => clone.snapshot?.branches ?? []);
  const lastError = clones.find((clone) => clone.error !== null)?.error ?? null;
  const fingerprint = clones
    .map((clone) =>
      clone.snapshot === null ? `${clone.path}\0error:${clone.error}` : `${clone.path}\0${clone.snapshot.fingerprint}`,
    )
    .join("\n");
  return { branches, lastError, fingerprint, clones };
}

/** Reads every Tracked Clone of one repository into its Local branch snapshot: the same read the
 * poller runs on its schedule, without keeping state or scheduling anything. */
export async function localRepoSnapshot(store: Store, repo: string): Promise<LocalRepoSnapshot> {
  const pullRequests = cachedPullRequests(store, repo);
  const clones = await mapPool(store.clones(repo), async (path): Promise<LocalCloneRead> => {
    try {
      const result = await localBranchSnapshot(path, { repository: repo, pullRequests, cachedDefaultBranch: null });
      return result.ok ? { path, error: null, snapshot: result.value } : { path, error: result.error.message, snapshot: null };
    } catch (error: unknown) {
      return { path, error: error instanceof Error ? error.message : String(error), snapshot: null };
    }
  });
  return composeLocalSnapshot(clones);
}

export function createPoller(deps: PollerDeps): Poller {
  const {
    store,
    fetchRepo = (repo, owner) => githubRepo(repo, owner, undefined, clock),
    localSnapshot = localRepoSnapshot,
    fetchItem = (repo, kind, number) => githubItem(repo, kind, number, undefined, clock),
    fetchProbe = (repo, etag) => githubProbe(repo, etag, undefined, clock),
    fetchDefaultBranchProbe = (repo, etag) => probeDefaultBranchHead(repo, etag, undefined, clock),
    viewer = () => githubViewer(undefined, clock),
    clock = systemClock,
    setTimer = defaultTimer,
  } = deps;

  const lastSuccess = new Map<string, number>();
  const lastError = new Map<string, string>();
  /** The ETag each repository's last probe was answered with; memory only, so a restart misses once. */
  const etags = new Map<string, string>();
  /** Each repository's Local branches, change fingerprint and clone error, memory only: never SQLite. */
  const localStates = new Map<string, LocalRepoSnapshot>();
  /** Each repository's last default branch check: its ETag and head sha, in memory only. */
  const branchProbes = new Map<string, { etag: string | null; sha: string | null }>();
  /** The Repository views watching a default branch head, one entry per view. */
  const branchWatches: WatchedDefaultBranch[] = [];
  const localListeners = new Set<(repo: string) => void>();
  /** The fetch already running for each key, so a second caller shares it. */
  const repoFetches = new Map<string, Promise<void>>();
  const itemFetches = new Map<string, Promise<boolean>>();
  /**
   * What the schedule and the screens owe in repository work, and one queue for both: a pool of
   * workers takes from it, so the two together never run more of it at once.
   */
  const queue: Array<() => Promise<void>> = [];
  /** Repositories a screen already queued, so a second ask for one adds no job. */
  const queuedByScreen = new Set<string>();
  /** The drain taking from `queue`, while one is. */
  let draining: Promise<void> | null = null;

  let owner: Promise<string> | null = null;
  let cancels: Array<() => void> = [];
  let cycling = false;
  let localRun: Promise<void> | null = null;
  /** The Local branches screens have open, in the order they opened: the faster loop follows the last. */
  const openLocals: WatchedLocalBranch[] = [];
  let backedOffUntil: number | null = null;

  // Reading the clock once per question keeps a caller's fake clock coherent.
  const backedOff = (): boolean => backedOffUntil !== null && clock() < backedOffUntil;

  /**
   * Stops every call until the limit resets. The one place a rate limit becomes a deadline, so a
   * fetch that met it and a write that met it wait exactly the same time.
   */
  const backOff = (error: RateLimited): void => {
    const reset = error.resetAt?.getTime();
    // An unusable reset (missing or an Invalid Date) still earns one quiet interval.
    backedOffUntil = reset !== undefined && Number.isFinite(reset) ? reset : clock() + BACKOFF_WITHOUT_RESET_MS;
  };

  /**
   * The Allowlist as it is now. Reading it is also when the poller learns that a repository
   * left: everything it remembered about one is dropped, so a re-tracked repository starts
   * fresh instead of showing a result from before it left.
   */
  const tracked = (): string[] => {
    const repos = store.trackedRepositories();
    const ids = new Set(repos);
    for (const repo of [...lastSuccess.keys()]) if (!ids.has(repo)) lastSuccess.delete(repo);
    for (const repo of [...lastError.keys()]) if (!ids.has(repo)) lastError.delete(repo);
    for (const repo of [...etags.keys()]) if (!ids.has(repo)) etags.delete(repo);
    for (const repo of [...branchProbes.keys()]) if (!ids.has(repo)) branchProbes.delete(repo);
    for (const repo of [...localStates.keys()]) if (!ids.has(repo)) localStates.delete(repo);
    return repos;
  };

  /** Whether a repository is in the Allowlist right now. */
  const isTracked = (repo: string): boolean => tracked().includes(repo);

  const login = (): Promise<string> => {
    owner ??= viewer().catch((error: unknown) => {
      // A login that failed is asked for again, rather than cached as a failure.
      owner = null;
      throw error;
    });
    return owner;
  };

  /**
   * Every GitHub call goes through here. While backed off it returns without calling, so a
   * caller sees a quiet no-op instead of an error. It answers whether the read succeeded, so a
   * caller whose own write needs the fresh data can refuse. A failure is recorded for its
   * repository and keeps the cached value; only a rate limit is worth stopping everything for.
   */
  const attempt = async (repo: string, call: () => Promise<boolean>): Promise<boolean> => {
    if (backedOff()) return false;
    try {
      // A write the store refused (untracked mid-flight) is not a success.
      if (!(await call())) return false;
      lastSuccess.set(repo, clock());
      lastError.delete(repo);
      return true;
    } catch (error: unknown) {
      lastError.set(repo, error instanceof Error ? error.message : String(error));
      if (error instanceof RateLimited) backOff(error);
      return false;
    }
  };

  const share = <T>(fetches: Map<string, Promise<T>>, key: string, start: () => Promise<T>): Promise<T> => {
    const existing = fetches.get(key);
    if (existing !== undefined) return existing;
    const run = start().finally(() => {
      fetches.delete(key);
    });
    fetches.set(key, run);
    return run;
  };

  const refreshRepo = (rawRepo: string): Promise<void> => {
    // One key per repository: `Prefapp/Claims` and `prefapp/claims` are fetched once. A name
    // that is not a repository is not an error here, it is nothing to refresh.
    const repo = parseRepo(rawRepo)?.id;
    if (repo === undefined) return Promise.resolve();
    // Forge View never fetches a repository outside the Allowlist; the store also refuses
    // the write, so an untrack during the fetch leaves no row.
    if (!isTracked(repo)) return Promise.resolve();
    return share(repoFetches, repo, async () => {
      await attempt(repo, async () => {
        // The login is handed over as it stands: a cold fetch does not wait for it. Settling the
        // two together keeps a login that fails before the fetch reads it this repository's
        // error, rather than an unhandled rejection that ends the process.
        const owner = login();
        const [items] = await Promise.all([fetchRepo(repo, owner), owner]);
        return store.putRepo(repo, items);
      });
    });
  };

  /**
   * Takes the queue, POLL_CONCURRENCY jobs at a time, until it is empty: the schedule's own
   * pacing, so a cold start's burst lands over a smooth second instead of a block of spawns
   * inside one frame. A caller that finds a drain running joins it, which is what keeps what a
   * screen asked for and what the schedule owes from adding their workers up.
   */
  const drain = (): Promise<void> => {
    if (draining !== null) return draining;
    const worker = async (): Promise<void> => {
      // A job may queue another, a screen asking while the schedule runs: the loop takes it too.
      for (let job = queue.shift(); job !== undefined; job = queue.shift()) await job();
    };
    const run = (async () => {
      while (queue.length > 0) await Promise.all(Array.from({ length: POLL_CONCURRENCY }, worker));
    })();
    draining = run.finally(() => {
      draining = null;
    });
    return draining;
  };

  /**
   * One repository a screen found nothing cached for: nothing to do when the schedule or `R`
   * fetched it while it waited, because a fetch here would only repeat that read.
   */
  const fetchMissing = async (repo: string): Promise<void> => {
    // On its way: wait for the answer out rather than asking GitHub the same thing twice.
    const running = repoFetches.get(repo);
    if (running !== undefined) return running;
    if (store.getRepo(repo) !== null) return;
    await refreshRepo(repo);
  };

  const refreshMissing = (rawRepos: readonly string[], landed: () => void): void => {
    for (const rawRepo of rawRepos) {
      const repo = parseRepo(rawRepo)?.id;
      if (repo === undefined) continue;
      // Cached since the frame asked, from the schedule or another screen: it is here now, so say so.
      if (store.getRepo(repo) !== null) {
        landed();
        continue;
      }
      // Already on its way, from the schedule or another screen: nothing to start, and the answer
      // says when it lands.
      const running = repoFetches.get(repo);
      if (running !== undefined) {
        void running.then(landed);
        continue;
      }
      // Asking again for one already waiting its turn changes nothing: it is fetched once, and the
      // ask that queued it hears it land. A screen's redraw is the app's own frame either way.
      if (queuedByScreen.has(repo)) continue;
      queuedByScreen.add(repo);
      queue.push(async () => {
        queuedByScreen.delete(repo);
        await fetchMissing(repo);
        landed();
      });
    }
    // Off this turn: whatever frame asked is drawn, and its paint written, before a fetch starts.
    if (queue.length) setImmediate(() => void drain());
  };

  /**
   * Whether the cached listing contradicts a fresh Item: a list of open ones holds an Item that
   * is not open, or a list of merged or closed ones holds an Item that is. Belonging to no list
   * contradicts nothing — an Item older than the 30-day window is in none of them.
   */
  const contradictsListing = (repo: string, fresh: Item): boolean => {
    const listing = store.getRepo(repo)?.value;
    if (listing === undefined) return false;
    const holds = (items: Item[]): boolean => items.some((listed) => listed.number === fresh.number);
    const open = holds(listing.openPRs) || holds(listing.openIssues);
    const closed = holds(listing.closedPRsLast30Days) || holds(listing.closedLast30Days);
    return fresh.state === "OPEN" ? !open && closed : open;
  };

  const refreshItem = (rawRepo: string, kind: ItemKind, number: number, options?: { force?: boolean }): Promise<boolean> => {
    const repo = parseRepo(rawRepo)?.id;
    if (repo === undefined) return Promise.resolve(false);
    const cached = store.getItem(repo, number);
    if (options?.force !== true && cached !== null && clock() - cached.fetchedAt.getTime() < ITEM_FRESH_MS) return Promise.resolve(false);
    if (!isTracked(repo)) return Promise.resolve(false);
    return share(itemFetches, `${repo}:${number}`, async () => {
      // A fresh Item whose open/closed state moved means the listing it was read from is stale.
      let reconcile = false;
      const read = await attempt(repo, async () => {
        const detail = await fetchItem(repo, kind, number);
        const stored = store.putItem(repo, number, detail);
        reconcile = stored && contradictsListing(repo, detail.item);
        return stored;
      });
      // One listing fetch fixes every list at once, which beats patching the cached copy by hand.
      if (reconcile) await refreshRepo(repo);
      return read;
    });
  };

  /**
   * Whether one repository's listing moved. Probes go through `attempt` like every other call,
   * so a rate limit silences them too; a failed probe is a quiet `false`, and the full-refresh
   * safety net still gets its turn.
   */
  const probeChanged = async (repo: string): Promise<boolean> => {
    let changed = false;
    await attempt(repo, async () => {
      const probe = await fetchProbe(repo, etags.get(repo) ?? null);
      // Untracked while the probe was out: its answer belongs to no repository, so neither its
      // ETag nor its success is recorded, and a re-tracked repository asks unconditionally.
      if (!isTracked(repo)) return false;
      if (probe.etag === null) etags.delete(repo);
      else etags.set(repo, probe.etag);
      changed = probe.changed;
      return true;
    });
    return changed;
  };

  /** Whether a repository's cached listing is old enough — or missing — to fetch whole again. */
  const dueForRefresh = (repo: string): boolean => {
    const listing = store.getRepo(repo);
    return listing === null || clock() - listing.fetchedAt.getTime() >= POLL_EVERY_MS;
  };

  const sameLocalState = (a: LocalRepoSnapshot, b: LocalRepoSnapshot): boolean =>
    a.lastError === b.lastError &&
    a.fingerprint === b.fingerprint &&
    JSON.stringify(a.branches) === JSON.stringify(b.branches);

  const signalLocal = (repo: string): void => {
    for (const listener of localListeners) listener(repo);
  };

  /** Keeps the latest snapshot and speaks only when it moved, or when `contentsMoved` says the open
   * branch's files did. */
  const storeLocal = (repo: string, next: LocalRepoSnapshot, contentsMoved = false): void => {
    const previous = localStates.get(repo);
    const empty = next.branches.length === 0 && next.lastError === null;
    const same = previous === undefined ? empty : sameLocalState(previous, next);
    if (!same) {
      if (empty) localStates.delete(repo);
      else localStates.set(repo, next);
    }
    if (!same || contentsMoved) signalLocal(repo);
  };

  /**
   * Keeps the open branch's latest stamp and answers whether its files changed since the last one, or
   * since its page opened when there is none. The stamp stays out of the snapshot's fingerprint, which
   * both loops compare: only this loop reads it, so each would find the other's fingerprint changed.
   */
  const takeContents = (open: WatchedLocalBranch, next: ContentsStamp): boolean => {
    const moved = open.contents === null ? next.changedAt >= open.openedAt : next.text !== open.contents;
    open.contents = next.text;
    return moved;
  };

  const pollLocalRepo = async (repo: string): Promise<void> => {
    if (!isTracked(repo)) return;
    const snapshot = await localSnapshot(store, repo);
    if (!isTracked(repo)) return;
    storeLocal(repo, snapshot);
  };

  const pollLocalAll = async (): Promise<void> => {
    await mapPool(tracked(), (repo) => pollLocalRepo(repo));
  };

  /** One local pass at a time, in order; a caller joins the queue and never sees a rejection. */
  const runLocal = (work: () => Promise<void>): Promise<void> => {
    const previous = localRun ?? Promise.resolve();
    const next = previous.then(work, work).catch(() => undefined);
    localRun = next;
    void next.finally(() => {
      if (localRun === next) localRun = null;
    });
    return next;
  };

  const refreshLocal = (): Promise<void> => runLocal(pollLocalAll);

  const watchLocalBranch = (branch: OpenLocalBranch): (() => void) => {
    // An entry of its own per call, so the same branch opened twice is released once per screen.
    const open = { repo: parseRepo(branch.repo)?.id ?? branch.repo, branch: branch.branch, openedAt: clock(), contents: null };
    openLocals.push(open);
    return () => {
      const at = openLocals.indexOf(open);
      if (at !== -1) openLocals.splice(at, 1);
    };
  };

  const watchDefaultBranch = (repo: string, listener: (check: DefaultBranchCheck) => void): (() => void) => {
    const watch: WatchedDefaultBranch = { repo, listener };
    branchWatches.push(watch);
    return () => {
      const at = branchWatches.indexOf(watch);
      if (at !== -1) branchWatches.splice(at, 1);
    };
  };

  const reportBranch = (watch: WatchedDefaultBranch, check: DefaultBranchCheck): void => {
    if (branchWatches.includes(watch)) watch.listener(check);
  };

  const checkOneDefaultBranch = async (repo: string, watches: readonly WatchedDefaultBranch[]): Promise<void> => {
    const previous = branchProbes.get(repo);
    try {
      const probe = await fetchDefaultBranchProbe(repo, previous?.etag ?? null);
      // Untracked while out: its answer belongs to no repository.
      if (!isTracked(repo)) return;
      let check: DefaultBranchCheck;
      if (probe.status === "unchanged") {
        if (previous === undefined) check = { status: "unchanged" };
        else if (previous.sha === null) check = { status: "empty" };
        else check = { status: "head", sha: previous.sha };
        if (previous !== undefined && probe.etag !== previous.etag) {
          branchProbes.set(repo, { etag: probe.etag, sha: previous.sha });
        }
      } else if (probe.status === "head") {
        check = { status: "head", sha: probe.sha };
        branchProbes.set(repo, { etag: probe.etag, sha: probe.sha });
      } else {
        check = { status: "empty" };
        branchProbes.set(repo, { etag: probe.etag, sha: null });
      }
      for (const watch of watches) reportBranch(watch, check);
    } catch (error) {
      if (error instanceof RateLimited) backOff(error);
      if (!isTracked(repo)) return;
      const check: DefaultBranchCheck = {
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      };
      for (const watch of watches) reportBranch(watch, check);
    }
  };

  /** The repositories whose default branch check is still out, so the next round skips them. */
  const checkingBranches = new Set<string>();
  const checkDefaultBranches = async (): Promise<void> => {
    if (backedOff()) return;
    const byRepo = new Map<string, WatchedDefaultBranch[]>();
    const trackedRepos = new Set(tracked());
    for (const watch of branchWatches) {
      if (!trackedRepos.has(watch.repo) || checkingBranches.has(watch.repo)) continue;
      const watches = byRepo.get(watch.repo) ?? [];
      watches.push(watch);
      byRepo.set(watch.repo, watches);
    }
    if (byRepo.size === 0) return;
    await mapPool(
      [...byRepo],
      async ([repo, watches]) => {
        if (checkingBranches.has(repo)) return;
        checkingBranches.add(repo);
        try {
          await checkOneDefaultBranch(repo, watches);
        } finally {
          checkingBranches.delete(repo);
        }
      },
      POLL_CONCURRENCY,
    );
  };

  /**
   * Refreshes the open branch from its own worktree alone, merging that read back into the cached
   * repository snapshot. Answers null when the cached snapshot cannot be scoped to that worktree, so
   * the caller falls back to a full poll of the repository.
   */
  const scopedLocalSnapshot = async (
    open: OpenLocalBranch,
  ): Promise<{ snapshot: LocalRepoSnapshot; contents: ContentsStamp } | null> => {
    const cached = localStates.get(open.repo);
    if (cached?.clones === undefined) return null;
    if (JSON.stringify(store.clones(open.repo)) !== JSON.stringify(cached.clones.map((each) => each.path))) return null;
    const branch = cached.branches.find((each) => each.branch === open.branch);
    if (branch === undefined || branch.prunable) return null;
    const cloneIndex = cached.clones.findIndex(
      (clone) => clone.snapshot?.branches.some((each) => each.worktreePath === branch.worktreePath) === true,
    );
    const clone = cached.clones[cloneIndex];
    if (clone === undefined || clone.snapshot === null) return null;
    const read = await localWorktreeSnapshot(branch.worktreePath, {
      repository: open.repo,
      pullRequests: cachedPullRequests(store, open.repo),
      cachedDefaultBranch: null,
    });
    if (!read.ok) return null;
    const { clonePath, worktreePaths, branch: fresh, status, contents, refsFingerprint } = read.value;
    if (clonePath !== clone.path || !worktreePaths.includes(branch.worktreePath)) return null;

    // Keep sibling worktrees' cached entries in worktree order, dropping any the clone no longer lists.
    const byPath = new Map(clone.snapshot.branches.map((each) => [each.worktreePath, each]));
    if (fresh === null) byPath.delete(branch.worktreePath);
    else byPath.set(branch.worktreePath, fresh);
    const branches: LocalBranch[] = [];
    const statuses: Record<string, string> = {};
    for (const path of worktreePaths) {
      const each = byPath.get(path);
      if (each !== undefined) branches.push(each);
      const text = path === branch.worktreePath ? (fresh === null ? undefined : status) : clone.snapshot.statuses[path];
      if (text !== undefined) statuses[path] = text;
    }
    const snapshot: LocalCloneSnapshot = {
      branches,
      fingerprint: localCloneFingerprint(branches, refsFingerprint, statuses),
      refsFingerprint,
      statuses,
    };
    const updated: LocalCloneRead = { path: clone.path, error: null, snapshot };
    const clones = cached.clones.map((each, index) => (index === cloneIndex ? updated : each));
    return { snapshot: composeLocalSnapshot(clones), contents };
  };

  const refreshOpenLocal = (): void => {
    const open = openLocals.at(-1);
    if (open === undefined || localRun !== null) return;
    void runLocal(async () => {
      if (!isTracked(open.repo)) return;
      const scoped = await scopedLocalSnapshot(open);
      if (!isTracked(open.repo)) return;
      if (scoped === null) await pollLocalRepo(open.repo);
      else storeLocal(open.repo, scoped.snapshot, takeContents(open, scoped.contents));
    });
  };

  const localStatus = (): LocalRepoStatus[] => {
    const repos = tracked();
    return repos.map((repo) => {
      const state = localStates.get(repo);
      return {
        repo,
        branches: state === undefined ? [] : [...state.branches],
        lastError: state?.lastError ?? null,
      };
    });
  };

  const subscribeLocalChanges = (listener: (repo: string) => void): (() => void) => {
    localListeners.add(listener);
    return () => {
      localListeners.delete(listener);
    };
  };

  /** One pass over the Allowlist, POLL_CONCURRENCY repositories at a time on the shared queue. */
  const cycle = async (): Promise<void> => {
    if (cycling) return;
    cycling = true;
    try {
      for (const repo of tracked()) {
        // A screen already asked for it and its fetch brings the whole listing: a pass over it now
        // would only probe what this poller has just read.
        if (queuedByScreen.has(repo) || repoFetches.has(repo)) continue;
        queue.push(async () => {
          // Untracked while it waited its turn: nothing to probe and nothing to fetch.
          if (!isTracked(repo)) return;
          // A listing already due is fetched without asking first: a probe could only say yes.
          if (dueForRefresh(repo) || (await probeChanged(repo))) await refreshRepo(repo);
        });
      }
      await drain();
    } finally {
      cycling = false;
    }
  };

  const start = (): void => {
    if (cancels.length > 0) return;
    cancels = [
      setTimer(() => void cycle(), PROBE_EVERY_MS),
      setTimer(() => void checkDefaultBranches(), PROBE_EVERY_MS),
      setTimer(() => {
        if (localRun === null) void runLocal(pollLocalAll);
      }, LOCAL_POLL_EVERY_MS),
      setTimer(refreshOpenLocal, OPEN_LOCAL_REFRESH_EVERY_MS),
    ];
    // The owner does not wait an interval for their first listing or Local branches.
    void cycle();
    void runLocal(pollLocalAll);
  };

  const stop = (): Promise<void> => {
    for (const cancel of cancels.splice(0)) cancel();
    // Nothing new starts, whoever queued it: a fetch already out finishes, and what waited its turn
    // is dropped rather than run for a poller that has stopped.
    queue.length = 0;
    queuedByScreen.clear();
    return localRun ?? Promise.resolve();
  };

  const status = (): PollerStatus => {
    // Status is the Allowlist's: a repository that left it keeps neither result nor error.
    const trackedRepos = tracked();
    return {
      repos: trackedRepos.map((repo) => {
        const success = lastSuccess.get(repo);
        return {
          repo,
          lastSuccessAt: success === undefined ? null : new Date(success),
          lastError: lastError.get(repo) ?? null,
        };
      }),
      backedOffUntil: backedOff() ? new Date(backedOffUntil ?? 0) : null,
    };
  };

  return {
    start,
    stop,
    refreshRepo,
    refreshMissing,
    refreshItem,
    backOff,
    status,
    watchLocalBranch,
    watchDefaultBranch,
    localStatus,
    refreshLocal,
    subscribeLocalChanges,
  };
}
