// One page of a repository's commit history from a named commit, 50 per GraphQL request. The
// caller caches the first page; this layer only reads GitHub and knows no Allowlist policy.

import { systemClock, type Clock } from "../clock.ts";
import { foldRepo, requireRepo } from "../repo-id.ts";
import { defaultTransport, graphql, type GhTransport } from "./gh.ts";
import { toCommit, type RawCommit } from "./map.ts";
import { COMMIT_HISTORY_QUERY } from "./queries.ts";
import type { CommitHistoryPage, CommitPullRequest, HistoryCommit } from "./types.ts";

interface RawHistoryPullRequest {
  number: number;
  title: string;
  merged: boolean;
  repository: { nameWithOwner: string };
}

interface RawHistoryCommit extends RawCommit {
  associatedPullRequests: { nodes: Array<RawHistoryPullRequest | null> };
}

interface RawHistory {
  repository: {
    nameWithOwner: string;
    object: {
      history?: {
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: Array<RawHistoryCommit | null>;
      } | null;
    } | null;
  } | null;
}

/** The merged pull request of this repository a commit came from — including one opened from a
 * fork; null for another repository's pull request or none. */
const pullRequestOf = (raw: RawHistoryCommit, repo: string): CommitPullRequest | null => {
  for (const node of raw.associatedPullRequests.nodes) {
    if (node === null || !node.merged) continue;
    if (foldRepo(node.repository.nameWithOwner) !== repo) continue;
    return { number: node.number, title: node.title };
  }
  return null;
};

/** One page of 50 commits from `sha`, newest first, and the cursor of the next page or null at the end. */
export async function fetchCommitHistory(
  repo: string,
  sha: string,
  after: string | null = null,
  transport: GhTransport = defaultTransport,
  clock: Clock = systemClock,
): Promise<CommitHistoryPage> {
  const { owner, name } = requireRepo(repo);
  const data = await graphql<RawHistory>(
    transport,
    COMMIT_HISTORY_QUERY,
    { owner, name, sha, after },
    clock,
  );
  const repository = data.repository;
  const history = repository?.object?.history;
  if (repository === undefined || repository === null || history === undefined || history === null) {
    throw new Error(`No commit ${sha} in ${repo}`);
  }
  const canonicalRepo = foldRepo(repository.nameWithOwner);
  const commits = history.nodes.flatMap((raw): HistoryCommit[] =>
    raw === null ? [] : [{ ...toCommit(raw), message: raw.message, pullRequest: pullRequestOf(raw, canonicalRepo) }],
  );
  const nextCursor = history.pageInfo.hasNextPage ? history.pageInfo.endCursor : null;
  return { commits, nextCursor, sha };
}
