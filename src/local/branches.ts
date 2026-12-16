// The policy behind a Local branch (GLOSSARY.md, ADR 0011): which worktrees of a Tracked Clone
// have work to review, the base and last pushed commit each compares against, and the In-flight
// PR it belongs to. It reads the clone through the read-only git module and takes the cached
// GitHub facts as input, so it needs neither timers nor a store.

import { existsSync } from "node:fs";
import { basename } from "node:path";

import { readStatus } from "./changes.ts";
import { gitText, type LocalResult } from "./git.ts";
import {
  commitCount,
  defaultBranch,
  mergeBase,
  refExists,
  upstream,
  worktrees,
  type Worktree,
} from "./repo.ts";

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

const branchOf = (worktree: Worktree): string => worktree.branch ?? worktree.detachedSha ?? worktree.head.slice(0, 7);

const matchingPr = (branch: string | null, pullRequests: readonly LocalPullRequest[]): LocalPullRequest | null =>
  branch === null ? null : (pullRequests.find((pr) => pr.headRefName === branch) ?? null);

interface LastPushed {
  lastPushed: string | null;
  fallback: boolean;
  prHeadMissing: boolean;
}

const lastPushedOf = async (
  path: string,
  worktree: Worktree,
  pr: LocalPullRequest | null,
): Promise<LocalResult<LastPushed>> => {
  if (pr === null) {
    const tracked = await upstream(path);
    if (!tracked.ok) return tracked;
    return { ok: true, value: { lastPushed: tracked.value, fallback: false, prHeadMissing: false } };
  }
  if (pr.headRefOid !== null) {
    const head = await refExists(path, pr.headRefOid);
    if (!head.ok) return head;
    if (head.value) {
      return { ok: true, value: { lastPushed: pr.headRefOid, fallback: false, prHeadMissing: false } };
    }
  }
  const originRef = worktree.branch === null ? null : `origin/${worktree.branch}`;
  if (originRef !== null) {
    const origin = await refExists(path, originRef);
    if (!origin.ok) return origin;
    if (origin.value) {
      return { ok: true, value: { lastPushed: originRef, fallback: true, prHeadMissing: false } };
    }
  }
  return { ok: true, value: { lastPushed: null, fallback: false, prHeadMissing: true } };
};

interface ReadBranch {
  branch: LocalBranch | null;
  status: string;
}

const readBranch = async (
  worktree: Worktree,
  defaultName: string | null,
  context: LocalBranchContext,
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
  const dirty = await readStatus(worktree.path);
  if (!dirty.ok) return dirty;

  const pr = matchingPr(worktree.branch, context.pullRequests);
  const baseBranch = pr?.baseRefName ?? defaultName;
  let baseSha: string | null = null;
  if (baseBranch !== null) {
    const baseRef = `origin/${baseBranch}`;
    const exists = await refExists(worktree.path, baseRef);
    if (!exists.ok) return exists;
    if (exists.value) {
      const base = await mergeBase(worktree.path, "HEAD", baseRef);
      if (!base.ok) return base;
      baseSha = base.value;
    }
  }

  let beyondBase = 0;
  if (baseSha !== null) {
    const count = await commitCount(worktree.path, baseSha, "HEAD");
    if (!count.ok) return count;
    beyondBase = count.value;
  }
  if (beyondBase === 0 && !dirty.value.state.dirty) return { ok: true, value: { branch: null, status: "" } };

  const pushed = await lastPushedOf(worktree.path, worktree, pr);
  if (!pushed.ok) return pushed;
  let unpushedCount = 0;
  if (pushed.value.lastPushed !== null) {
    const count = await commitCount(worktree.path, pushed.value.lastPushed, "HEAD");
    if (!count.ok) return count;
    unpushedCount = count.value;
  }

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
): Promise<LocalResult<LocalBranchSnapshot>> {
  const list = await worktrees(mainPath);
  if (!list.ok) return list;
  const originHead = await defaultBranch(mainPath);
  if (!originHead.ok) return originHead;
  const refs = await gitText(mainPath, ["rev-parse", "--all"]);
  if (!refs.ok) return refs;
  const refFingerprint = refs.value
    .split(/\r?\n/)
    .filter((line) => line !== "")
    .sort()
    .join("\n");
  const defaultName = originHead.value ?? context.cachedDefaultBranch;

  const branches: LocalBranch[] = [];
  const statuses: Array<[string, string]> = [];
  for (const worktree of list.value) {
    const read = await readBranch(worktree, defaultName, context);
    if (!read.ok) return read;
    if (read.value.branch !== null) {
      branches.push(read.value.branch);
      statuses.push([worktree.path, read.value.status]);
    }
  }
  return {
    ok: true,
    value: { branches, fingerprint: JSON.stringify({ branches, refs: refFingerprint, statuses }) },
  };
}
