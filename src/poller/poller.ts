// Keeps the cache fresh from GitHub (ADR 0002): every Tracked Repository on a fixed
// interval, one Item when it is opened, and silence while GitHub's rate limit is spent.
// Nothing here talks to GitHub or to SQLite itself: `src/github` fetches, `src/store`
// stores, and both come in as functions so tests need neither the network nor a wait.

import {
  RateLimited,
  fetchItem as githubItem,
  fetchRepo as githubRepo,
  viewer as githubViewer,
  type ItemDetail,
  type ItemKind,
  type RepoItems,
} from "../github/index.ts";
import { repoId, type Store } from "../store/index.ts";

/** How often each Tracked Repository is polled. ADR 0002 fixes it at five minutes. */
export const POLL_EVERY_MS = 5 * 60 * 1000;

/**
 * An Item cached less than this ago is not refetched: the page serves it and the fetch
 * would only repeat what the schedule has already read a moment earlier.
 */
export const ITEM_FRESH_MS = 30 * 1000;

/** How long to stay quiet when GitHub refused without saying when it resets: one interval. */
export const BACKOFF_WITHOUT_RESET_MS = POLL_EVERY_MS;

/** The store's one form of a repository id, or null when the name is not `owner/name`. */
const normalizeRepo = (repo: string): string | null => {
  try {
    return repoId(repo);
  } catch {
    return null;
  }
};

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

export interface PollerDeps {
  store: Store;
  /** Defaults to the read-only GitHub layer; injected in tests. */
  fetchRepo?: (repo: string, owner: string) => Promise<RepoItems>;
  fetchItem?: (repo: string, kind: ItemKind, number: number) => Promise<ItemDetail>;
  /** The owner's login, asked for once. */
  viewer?: () => Promise<string>;
  /** The clock, in milliseconds. */
  now?: () => number;
  /** Starts a repeating tick and returns its cancel; injected so tests never wait. */
  setTimer?: (tick: () => void, everyMs: number) => () => void;
}

export interface Poller {
  /** Polls now, then every POLL_EVERY_MS. Starting a started poller does nothing. */
  start(): void;
  /** Cancels the schedule. A cycle already running stops before its next repository. */
  stop(): void;
  /** Refreshes one repository now, outside the schedule. Never rejects. */
  refreshRepo(repo: string): Promise<void>;
  /** Stores a fresh copy of one Item unless its cached copy is younger than ITEM_FRESH_MS. */
  refreshItem(repo: string, kind: ItemKind, number: number): Promise<void>;
  status(): PollerStatus;
}

const defaultTimer = (tick: () => void, everyMs: number): (() => void) => {
  const id = setInterval(tick, everyMs);
  return () => clearInterval(id);
};

export function createPoller(deps: PollerDeps): Poller {
  const {
    store,
    fetchRepo = githubRepo,
    fetchItem = githubItem,
    viewer = githubViewer,
    now = Date.now,
    setTimer = defaultTimer,
  } = deps;

  const lastSuccess = new Map<string, number>();
  const lastError = new Map<string, string>();
  /** The fetch already running for each key, so a second caller shares it. */
  const repoFetches = new Map<string, Promise<void>>();
  const itemFetches = new Map<string, Promise<void>>();

  let owner: Promise<string> | null = null;
  let cancel: (() => void) | null = null;
  let cycling = false;
  let backedOffUntil: number | null = null;

  // Reading the clock once per question keeps a caller's fake clock coherent.
  const backedOff = (): boolean => backedOffUntil !== null && now() < backedOffUntil;

  /** Whether a repository is in the Allowlist right now. */
  const isTracked = (repo: string): boolean => store.trackedRepositories().includes(repo);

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
   * caller sees a quiet no-op instead of an error. A failure is recorded for its repository
   * and keeps the cached value; only a rate limit is worth stopping everything for.
   */
  const attempt = async (repo: string, call: () => Promise<void>): Promise<void> => {
    if (backedOff()) return;
    try {
      await call();
      lastSuccess.set(repo, now());
      lastError.delete(repo);
    } catch (error: unknown) {
      lastError.set(repo, error instanceof Error ? error.message : String(error));
      if (error instanceof RateLimited) {
        const reset = error.resetAt?.getTime();
        // An unusable reset (missing or an Invalid Date) still earns one quiet interval.
        backedOffUntil = reset !== undefined && Number.isFinite(reset) ? reset : now() + BACKOFF_WITHOUT_RESET_MS;
      }
    }
  };

  const share = (
    fetches: Map<string, Promise<void>>,
    key: string,
    start: () => Promise<void>,
  ): Promise<void> => {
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
    const repo = normalizeRepo(rawRepo);
    if (repo === null) return Promise.resolve();
    // Untracking drops the cached row; a fetch that began before it must not restore it.
    const tracked = isTracked(repo);
    return share(repoFetches, repo, () =>
      attempt(repo, async () => {
        const owner = await login();
        const items = await fetchRepo(repo, owner);
        if (!tracked || isTracked(repo)) store.putRepo(repo, items);
      }),
    );
  };

  const refreshItem = (rawRepo: string, kind: ItemKind, number: number): Promise<void> => {
    const repo = normalizeRepo(rawRepo);
    if (repo === null) return Promise.resolve();
    const cached = store.getItem(repo, kind, number);
    if (cached !== null && now() - cached.fetchedAt.getTime() < ITEM_FRESH_MS) return Promise.resolve();
    const tracked = isTracked(repo);
    return share(itemFetches, `${repo}:${kind}:${number}`, () =>
      attempt(repo, async () => {
        const detail = await fetchItem(repo, kind, number);
        if (!tracked || isTracked(repo)) store.putItem(repo, kind, number, detail);
      }),
    );
  };

  /** One pass over the Allowlist, one repository at a time, stopping early if told to. */
  const cycle = async (): Promise<void> => {
    if (cycling) return;
    cycling = true;
    try {
      for (const repo of store.trackedRepositories()) {
        if (cancel === null) break;
        // Untracked while it waited its turn: nothing to fetch and nothing to write.
        if (!isTracked(repo)) continue;
        await refreshRepo(repo);
      }
    } finally {
      cycling = false;
    }
  };

  const start = (): void => {
    if (cancel !== null) return;
    cancel = setTimer(() => void cycle(), POLL_EVERY_MS);
    // The owner does not wait an interval for their first listing.
    void cycle();
  };

  const stop = (): void => {
    cancel?.();
    cancel = null;
  };

  const status = (): PollerStatus => {
    const tracked = store.trackedRepositories();
    // Status is the Allowlist's: a repository that left it keeps neither result nor error.
    const ids = new Set(tracked);
    for (const repo of [...lastSuccess.keys()]) if (!ids.has(repo)) lastSuccess.delete(repo);
    for (const repo of [...lastError.keys()]) if (!ids.has(repo)) lastError.delete(repo);
    return {
      repos: tracked.map((repo) => {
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

  return { start, stop, refreshRepo, refreshItem, status };
}
