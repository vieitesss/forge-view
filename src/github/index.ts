// The GitHub layer: one Tracked Repository in one call, one Item on demand, and the one
// write there is — asking Copilot for a review. No caching, no polling and no UI: those
// are later modules that call this one.

export { RateLimited, spawnRunner, unresolved, viewer, type GhResponse, type GhRunner } from "./gh.ts";
export { fetchRepo, probeRepo, checkRepo, type RepoCheck, type RepoProbe } from "./repo.ts";
export { fetchItem } from "./item.ts";
export { requestCopilotReview, type CopilotRequestResult } from "./copilot.ts";
export { updatePullRequestBranch, type BranchUpdateResult } from "./branch.ts";
export { isDraft, behindBase, groupOfCheck } from "./types.ts";
export type {
  ChangedFile,
  CheckGroup,
  CheckRun,
  ChecksState,
  Comment,
  Commit,
  CopilotStatus,
  CopilotVerdict,
  FullItem,
  Item,
  ItemDetail,
  ItemKind,
  ItemState,
  Link,
  LinkKind,
  LinkTarget,
  ListedPR,
  Mergeable,
  MergeState,
  MergeStateStatus,
  PullRequest,
  RepoItems,
  ReviewDecision,
  Review,
  ReviewThread,
} from "./types.ts";
