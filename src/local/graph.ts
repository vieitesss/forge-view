// Memoized answers about a clone's immutable commit graph. A poll asks the same questions about the
// same commit SHAs until HEAD or a ref moves, so a repeat read skips the merge-base, rev-list and
// rev-parse spawns. Only full 40-char commit SHAs are cached: a ref name can move between polls.

import type { LocalResult } from "./git.ts";
import {
  commitCount as rawCommitCount,
  mergeBase as rawMergeBase,
  refExists as rawRefExists,
} from "./repo.ts";

/** How many answers one clone keeps; enough for several worktrees' branches before the oldest goes. */
const MAX_ENTRIES = 256;

/** How many clones keep a cache: a clone that left the Allowlist falls out as later polls arrive. */
const MAX_CLONES = 64;

export interface GraphLoader {
  mergeBase(path: string, a: string, b: string): Promise<LocalResult<string | null>>;
  commitCount(path: string, a: string, b: string): Promise<LocalResult<number>>;
  refExists(path: string, oid: string): Promise<LocalResult<boolean>>;
}

/** A clone's memoized commit-graph queries, keyed by the commit SHAs they ask about. */
export interface CommitGraph {
  mergeBase(path: string, a: string, b: string): Promise<LocalResult<string | null>>;
  commitCount(path: string, a: string, b: string): Promise<LocalResult<number>>;
  refExists(path: string, oid: string): Promise<LocalResult<boolean>>;
}

const gitLoader: GraphLoader = {
  mergeBase: rawMergeBase,
  commitCount: rawCommitCount,
  refExists: rawRefExists,
};

const FULL_SHA = /^[0-9a-f]{40}$/;

/** A graph that memoizes full-SHA answers in a bounded map; non-SHA questions pass through. */
export function createCommitGraph(load: GraphLoader = gitLoader, maxEntries: number = MAX_ENTRIES): CommitGraph {
  const cache = new Map<string, unknown>();
  const cached = async <T>(
    key: string,
    ask: () => Promise<LocalResult<T>>,
    cacheable: (value: T) => boolean = () => true,
  ): Promise<LocalResult<T>> => {
    if (cache.has(key)) return { ok: true, value: cache.get(key) as T };
    const result = await ask();
    if (!result.ok) return result;
    if (!cacheable(result.value)) return result;
    cache.set(key, result.value);
    if (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    return result;
  };
  const sha = (value: string): boolean => FULL_SHA.test(value);
  return {
    mergeBase: (path, a, b) =>
      sha(a) && sha(b) ? cached(`mb\0${a}\0${b}`, () => load.mergeBase(path, a, b)) : load.mergeBase(path, a, b),
    commitCount: (path, a, b) =>
      sha(a) && sha(b) ? cached(`cc\0${a}\0${b}`, () => load.commitCount(path, a, b)) : load.commitCount(path, a, b),
    refExists: (path, oid) =>
      sha(oid)
        ? cached(`re\0${oid}`, () => load.refExists(path, oid), (exists) => exists)
        : load.refExists(path, oid),
  };
}

const cloneGraphs = new Map<string, CommitGraph>();

/** The clone's cache, reused across polls; least recently used clones fall out past MAX_CLONES. */
export function commitGraphFor(mainPath: string): CommitGraph {
  const existing = cloneGraphs.get(mainPath);
  if (existing !== undefined) {
    cloneGraphs.delete(mainPath);
    cloneGraphs.set(mainPath, existing);
    return existing;
  }
  const graph = createCommitGraph();
  cloneGraphs.set(mainPath, graph);
  if (cloneGraphs.size > MAX_CLONES) {
    const oldest = cloneGraphs.keys().next().value;
    if (oldest !== undefined) cloneGraphs.delete(oldest);
  }
  return graph;
}
