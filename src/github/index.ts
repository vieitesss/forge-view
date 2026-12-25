// The GitHub layer: one Tracked Repository in one call, one Item on demand, and the writes the
// owner asks for — updating a PR's branch. No caching, no polling and no UI: those are later
// modules that call this one.

export {
  RateLimited,
  defaultTransport,
  prefetchGithubToken,
  unresolved,
  viewer,
  type GhRequest,
  type GhResponse,
  type GhTransport,
} from "./gh.ts";
export { fetchRepo, probeRepo, checkRepo, type RepoCheck, type RepoProbe } from "./repo.ts";
export { fetchItem } from "./item.ts";
export { fetchCommitFiles } from "./commit.ts";
export { fetchCommitTree } from "./tree.ts";
export { fetchBlob } from "./blob.ts";
export { fetchDefaultBranchHead, fetchReadme, probeDefaultBranchHead, type DefaultBranchProbe } from "./default-branch.ts";
export { fetchCommitHistory } from "./history.ts";
export { updatePullRequestBranch, type BranchUpdateResult } from "./branch.ts";
export { CACHE_SCHEMA_VERSION, GHOST_AUTHOR, isDraft, behindBase, groupOfCheck } from "./types.ts";
export { linkRows, type LinkRow } from "./links.ts";
export type {
  BlobContents,
  ChangedFile,
  CheckGroup,
  CommitFiles,
  CommitTree,
  CheckRun,
  ChecksState,
  Comment,
  Commit,
  CommitHistoryPage,
  CommitPullRequest,
  CopilotStatus,
  DefaultBranchHead,
  FileContents,
  CopilotVerdict,
  DiffSide,
  FullItem,
  HistoryCommit,
  Item,
  ItemDetail,
  ItemKind,
  ItemState,
  Label,
  Link,
  LinkKind,
  LinkTarget,
  ListedPR,
  Mergeable,
  MergeState,
  MergeStateStatus,
  PullRequest,
  Readme,
  RepoItems,
  ReviewDecision,
  Review,
  ReviewThread,
  TreeEntry,
  TreeEntryKind,
} from "./types.ts";
