// The policy behind a Local branch (GLOSSARY.md, ADR 0011): which worktrees of a Tracked Clone
// have work to review, the base and last pushed commit each compares against, and the In-flight
// PR it belongs to. It reads the clone through the read-only git module and takes the cached
// GitHub facts as input, so it needs neither timers nor a store.

import { existsSync } from "node:fs";
import { basename } from "node:path";

import { readStatus } from "./changes.ts";
import type { LocalResult } from "./git.ts";
import { commitGraphFor, type CommitGraph } from "./graph.ts";
import {
  cloneRefs,
  mainCheckout,
  worktrees,
  type CloneRefs,
  type Worktree,
} from "./repo.ts";
import { mapPool } from "./pool.ts";

/** The cached facts of one In-flight PR that a Local branch can match. */
export interface LocalPullRequest {
  number: number;
  headRefName: string | null;
  headRefOid: string | null;
  baseRefName: string | null;
}

/** One worktree of a Tracked Clone with work to review, and what its page compares against. */
export interface LocalBranch {
  /** `owner/name`, folded as the Allowlist spells it. */
  repository: string;
  /** The branch name, or the short sha when HEAD is detached. */
  branch: string;
  worktreePath: string;
  worktreeFolder: string;
  /** Full HEAD commit sha. */
  head: string;
  /** Merge-base of HEAD with the base ref, or null when they share no history or the ref is missing. */
  baseSha: string | null;
  /** The commit or ref Unpushed compares against; null when the branch has none. */
  lastPushed: string | null;
  /** Whether `lastPushed` is `origin/<branch>` because the PR head is not in the clone. */
  lastPushedFallback: boolean;
  /** Whether the branch has a PR whose head is neither in the clone nor at `origin/<branch>`. */
  prHeadMissing: boolean;
  /** Commits in lastPushed..HEAD; 0 when there is no last pushed commit. */
  unpushedCount: number;
  /** Staged, unstaged or untracked changes, never ignored files. */
  dirty: boolean;
  /** The matching In-flight PR's number, if any. */
  prNumber: number | null;
  /** Whether git marks the worktree prunable: read from `worktree list` alone, with no git run in it. */
  prunable: boolean;
}

/** The cached repository facts the policy reads beside the clone. */
export interface LocalBranchContext {
  repository: string;
  pullRequests: readonly LocalPullRequest[];
  /** The repository's default branch from the cache, used when `origin/HEAD` is not set. */
  cachedDefaultBranch: string | null;
}

/** The Local branches plus a fingerprint of HEAD, refs and git status output that a poller compares. */
export interface LocalBranchSnapshot {
  branches: LocalBranch[];
  fingerprint: string;
}

/** A full clone snapshot, with the refs and status output a scoped single-worktree refresh recomposes. */
export interface LocalCloneSnapshot extends LocalBranchSnapshot {
  refsFingerprint: string;
  statuses: Record<string, string>;
}

/** The fingerprint of one clone's snapshot: its branches, refs and status output by worktree path. */
export function localCloneFingerprint(
  branches: readonly LocalBranch[],
  refsFingerprint: string,
  statuses: Readonly<Record<string, string>>,
): string {
  const ordered = Object.keys(statuses).sort().map((path) => [path, statuses[path]!]);
  return JSON.stringify({ branches, refs: refsFingerprint, statuses: ordered });
}

/** One worktree's read plus its clone's refs and worktree order, for the faster open-branch loop. */
export interface LocalWorktreeSnapshot {
  clonePath: string;
  worktreePaths: string[];
  branch: LocalBranch | null;
  status: string;
  refsFingerprint: string;
}

const branchOf = (worktree: Worktree): string => worktree.branch ?? worktree.detachedSha ?? worktree.head.slice(0, 7);

const matchingPr = (branch: string | null, pullRequests: readonly LocalPullRequest[]): LocalPullRequest | null =>
  branch === null ? null : (pullRequests.find((pr) => pr.headRefName === branch) ?? null);

interface LastPushed {
  lastPushed: string | null;
  /** The commit `lastPushed` resolves to, when the ref map already knows it. */
  lastPushedSha: string | null;
  fallback: boolean;
  prHeadMissing: boolean;
}

/** Whether any ref read from the clone points at `sha`, so its commit is known to exist. */
const knownSha = (refs: CloneRefs, sha: string): boolean => [...refs.shas.values()].includes(sha);

/** The upstream ref a branch tracks, or null when it has none or the ref is gone. */
const trackedOf = async (
  path: string,
  branch: string | null,
  refs: CloneRefs,
  graph: CommitGraph,
): Promise<LocalResult<string | null>> => {
  const tracked = branch === null ? undefined : refs.upstreams.get(branch);
  if (tracked === undefined) return { ok: true, value: null };
  if (refs.shas.has(tracked)) return { ok: true, value: tracked };
  // The for-each-ref read covered every `origin` ref, so a missing one is gone; any other ref needs git.
  if (tracked.startsWith("origin/")) return { ok: true, value: null };
  const exists = await graph.refExists(path, tracked);
  if (!exists.ok) return exists;
  return { ok: true, value: exists.value ? tracked : null };
};

const lastPushedOf = async (
  path: string,
  worktree: Worktree,
  pr: LocalPullRequest | null,
  refs: CloneRefs,
  graph: CommitGraph,
): Promise<LocalResult<LastPushed>> => {
  if (pr === null) {
    const tracked = await trackedOf(path, worktree.branch, refs, graph);
    if (!tracked.ok) return tracked;
    return {
      ok: true,
      value: {
        lastPushed: tracked.value,
        lastPushedSha: tracked.value === null ? null : (refs.shas.get(tracked.value) ?? null),
        fallback: false,
        prHeadMissing: false,
      },
    };
  }
  if (pr.headRefOid !== null) {
    const known = pr.headRefOid === worktree.head || knownSha(refs, pr.headRefOid);
    const exists: LocalResult<boolean> = known ? { ok: true, value: true } : await graph.refExists(path, pr.headRefOid);
    if (!exists.ok) return exists;
    if (exists.value) {
      return {
        ok: true,
        value: { lastPushed: pr.headRefOid, lastPushedSha: pr.headRefOid, fallback: false, prHeadMissing: false },
      };
    }
  }
  const originRef = worktree.branch === null ? null : `origin/${worktree.branch}`;
  const originSha = originRef === null ? undefined : refs.shas.get(originRef);
  if (originRef !== null && originSha !== undefined) {
    return { ok: true, value: { lastPushed: originRef, lastPushedSha: originSha, fallback: true, prHeadMissing: false } };
  }
  return { ok: true, value: { lastPushed: null, lastPushedSha: null, fallback: false, prHeadMissing: true } };
};

interface ReadBranch {
  branch: LocalBranch | null;
  status: string;
}

const readBranch = async (
  worktree: Worktree,
  defaultName: string | null,
  context: LocalBranchContext,
  refs: CloneRefs,
  graph: CommitGraph,
): Promise<LocalResult<ReadBranch>> => {
  // A prunable worktree has no readable gitdir: show it from the worktree list alone so the owner
  // can remove it, and never run git in it.
  if (worktree.prunable) {
    return {
      ok: true,
      value: {
        branch: {
          repository: context.repository,
          branch: branchOf(worktree),
          worktreePath: worktree.path,
          worktreeFolder: basename(worktree.path),
          head: worktree.head,
          baseSha: null,
          lastPushed: null,
          lastPushedFallback: false,
          prHeadMissing: false,
          unpushedCount: 0,
          dirty: false,
          prNumber: matchingPr(worktree.branch, context.pullRequests)?.number ?? null,
          prunable: true,
        },
        status: "",
      },
    };
  }
  // A worktree whose folder is gone is dropped, even before `git worktree prune` forgets it.
  if (!existsSync(worktree.path)) return { ok: true, value: { branch: null, status: "" } };

  const pr = matchingPr(worktree.branch, context.pullRequests);
  const baseBranch = pr?.baseRefName ?? defaultName;
  const baseRef = baseBranch === null ? null : `origin/${baseBranch}`;
  const baseTarget = baseRef === null ? undefined : refs.shas.get(baseRef);
  // Status, last pushed commit and the distance beyond base are independent: read them at once.
  const statusPromise = readStatus(worktree.path);
  const pushedPromise = lastPushedOf(worktree.path, worktree, pr, refs, graph);
  const baseCountPromise =
    baseRef !== null && baseTarget !== undefined && worktree.head !== baseTarget
      ? graph.commitCount(worktree.path, baseTarget, worktree.head)
      : Promise.resolve(null);
  const [dirty, pushed, baseCount] = await Promise.all([statusPromise, pushedPromise, baseCountPromise]);
  if (!dirty.ok) return dirty;
  if (baseCount !== null && !baseCount.ok) return baseCount;
  if (!pushed.ok) return pushed;

  let baseSha: string | null = null;
  let beyondBase = 0;
  let needsMergeBase = false;
  if (baseRef !== null && baseTarget !== undefined) {
    if (worktree.head === baseTarget) {
      baseSha = worktree.head;
    } else {
      beyondBase = baseCount?.value ?? 0;
      needsMergeBase = beyondBase > 0 || dirty.value.state.dirty;
    }
  }
  if (!needsMergeBase && beyondBase === 0 && !dirty.value.state.dirty) {
    return { ok: true, value: { branch: null, status: "" } };
  }

  const basePromise =
    needsMergeBase && baseTarget !== undefined
      ? graph.mergeBase(worktree.path, worktree.head, baseTarget)
      : Promise.resolve(null);
  const lastPushed = pushed.value.lastPushed;
  const lastPushedSha = pushed.value.lastPushedSha;
  const unpushedPromise =
    lastPushed !== null && lastPushedSha !== worktree.head
      ? graph.commitCount(worktree.path, lastPushedSha ?? lastPushed, lastPushedSha === null ? "HEAD" : worktree.head)
      : Promise.resolve(null);
  const [base, unpushed] = await Promise.all([basePromise, unpushedPromise]);
  if (base !== null && !base.ok) return base;
  if (unpushed !== null && !unpushed.ok) return unpushed;
  if (base !== null) {
    baseSha = base.value;
    if (baseSha === null) beyondBase = 0;
  }
  if (beyondBase === 0 && !dirty.value.state.dirty) return { ok: true, value: { branch: null, status: "" } };
  const unpushedCount = unpushed?.value ?? 0;

  return {
    ok: true,
    value: {
      branch: {
        repository: context.repository,
        branch: branchOf(worktree),
        worktreePath: worktree.path,
        worktreeFolder: basename(worktree.path),
        head: worktree.head,
        baseSha,
        lastPushed: pushed.value.lastPushed,
        lastPushedFallback: pushed.value.fallback,
        prHeadMissing: pushed.value.prHeadMissing,
        unpushedCount,
        dirty: dirty.value.state.dirty,
        prNumber: pr?.number ?? null,
        prunable: false,
      },
      status: dirty.value.output,
    },
  };
};

/** Every worktree of the clone with commits beyond its base or uncommitted changes, in worktree order. */
export async function localBranches(mainPath: string, context: LocalBranchContext): Promise<LocalResult<LocalBranch[]>> {
  const snapshot = await localBranchSnapshot(mainPath, context);
  if (!snapshot.ok) return snapshot;
  return { ok: true, value: snapshot.value.branches };
}

/** Local branches and a fingerprint that changes with HEAD, refs or git status output. */
export async function localBranchSnapshot(
  mainPath: string,
  context: LocalBranchContext,
): Promise<LocalResult<LocalCloneSnapshot>> {
  const [list, refs] = await Promise.all([worktrees(mainPath), cloneRefs(mainPath)]);
  if (!list.ok) return list;
  if (!refs.ok) return refs;
  const defaultName = refs.value.defaultBranch ?? context.cachedDefaultBranch;

  const graph = commitGraphFor(mainPath);
  const branches: LocalBranch[] = [];
  const statuses: Record<string, string> = {};
  const reads = await mapPool(list.value, (worktree) => readBranch(worktree, defaultName, context, refs.value, graph));
  for (const [index, read] of reads.entries()) {
    if (!read.ok) return read;
    if (read.value.branch !== null) {
      branches.push(read.value.branch);
      statuses[list.value[index]!.path] = read.value.status;
    }
  }
  return {
    ok: true,
    value: {
      branches,
      fingerprint: localCloneFingerprint(branches, refs.value.fingerprint, statuses),
      refsFingerprint: refs.value.fingerprint,
      statuses,
    },
  };
}

/** Reads just one worktree of its clone with the same policy as `localBranchSnapshot`. */
export async function localWorktreeSnapshot(
  worktreePath: string,
  context: LocalBranchContext,
): Promise<LocalResult<LocalWorktreeSnapshot>> {
  const main = await mainCheckout(worktreePath);
  if (!main.ok) return main;
  const clonePath = main.value;
  const [list, refs] = await Promise.all([worktrees(clonePath), cloneRefs(clonePath)]);
  if (!list.ok) return list;
  if (!refs.ok) return refs;
  const worktree = list.value.find((each) => each.path === worktreePath);
  const base = { clonePath, worktreePaths: list.value.map((each) => each.path), refsFingerprint: refs.value.fingerprint };
  if (worktree === undefined) return { ok: true, value: { ...base, branch: null, status: "" } };
  const defaultName = refs.value.defaultBranch ?? context.cachedDefaultBranch;
  const read = await readBranch(worktree, defaultName, context, refs.value, commitGraphFor(clonePath));
  if (!read.ok) return read;
  return { ok: true, value: { ...base, branch: read.value.branch, status: read.value.status } };
}
