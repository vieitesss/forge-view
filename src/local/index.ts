// The local git module: read-only answers about the owner's clones. Nothing outside this folder runs
// git (ADR 0011).

export {
  localBranchSnapshot,
  localBranches,
  localCloneFingerprint,
  localWorktreeSnapshot,
  type LocalBranch,
  type LocalBranchContext,
  type LocalBranchSnapshot,
  type LocalCloneSnapshot,
  type LocalPullRequest,
  type LocalWorktreeSnapshot,
} from "./branches.ts";
export {
  EMPTY_TREE,
  branchChanges,
  changedFiles,
  commitChanges,
  commitsSince,
  dirtyState,
  type DirtyState,
} from "./changes.ts";
export { type LocalError, type LocalErrorKind, type LocalResult } from "./git.ts";
export { LOCAL_CONCURRENCY, mapPool } from "./pool.ts";
export {
  commitCount,
  defaultBranch,
  githubRemote,
  mainCheckout,
  mergeBase,
  refExists,
  resolveCommit,
  upstream,
  worktrees,
  type Worktree,
} from "./repo.ts";
