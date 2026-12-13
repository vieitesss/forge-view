// One Item: full body and Links always, comments always, and — for a PR — review threads,
// checks and changed files with their patches. Nothing here is fetched for a listing.

import { systemClock, type Clock } from "../clock.ts";
import { requireRepo } from "../repo-id.ts";
import { collect, defaultTransport, graphql, rest, type Connection, type GhTransport } from "./gh.ts";
import { withTextLinks } from "./links.ts";
import {
  copilotOf,
  reviewDecisionOf,
  toChecks,
  toCommit,
  toComment,
  toFiles,
  toFullItem,
  toMergeState,
  toReview,
  toThread,
  type RawComment,
  type RawFile,
  type RawIssue,
  type RawPullRequest,
  type RawReview,
  type RawThread,
} from "./map.ts";
import { ISSUE_COMMENTS_PAGE, ISSUE_QUERY, PR_COMMENTS_PAGE, PR_QUERY, PR_REVIEWS_PAGE, PR_THREADS_PAGE } from "./queries.ts";
import type { ChangedFile, ItemDetail, ItemKind } from "./types.ts";

export async function fetchItem(
  repo: string,
  kind: ItemKind,
  number: number,
  transport: GhTransport = defaultTransport,
  clock: Clock = systemClock,
): Promise<ItemDetail> {
  const { owner: nameOwner, name } = requireRepo(repo);
  const variables = { owner: nameOwner, name, number };

  if (kind === "issue") {
    const data = await graphql<{ repository: { nameWithOwner: string; issue: RawIssue | null } }>(
      transport,
      ISSUE_QUERY,
      variables,
      clock,
    );
    const issue = data.repository.issue;
    if (issue === null) throw new Error(`No issue ${repo}#${number}`);

    const comments = await collect(issue.comments, async (after) => {
      const next = await graphql<{ repository: { issue: { comments: Connection<RawComment> } } }>(
        transport,
        ISSUE_COMMENTS_PAGE,
        { ...variables, after },
        clock,
      );
      return next.repository.issue.comments;
    });

    return withCommentLinks(
      {
        item: toFullItem(issue, data.repository.nameWithOwner, "issue"),
        headRefName: null,
        headRefOid: null,
        baseRefName: null,
        viewerDidAuthor: false,
        isCrossRepository: false,
        copilot: null,
        reviewDecision: null,
        merge: null,
        comments: comments.map(toComment),
        reviewThreads: [],
        reviews: [],
        checks: [],
        files: [],
        commits: [],
      },
    );
  }

  // The changed files need nothing from the PR query, so both go out together.
  const [data, files] = await Promise.all([
    graphql<{ repository: { nameWithOwner: string; pullRequest: RawPullRequest | null } }>(transport, PR_QUERY, variables, clock),
    fetchFiles(transport, repo, number, clock),
  ]);
  const pullRequest = data.repository.pullRequest;
  if (pullRequest === null) throw new Error(`No pull request ${repo}#${number}`);

  const [comments, threads, reviews] = await Promise.all([
    collect(pullRequest.comments, async (after) => {
      const next = await graphql<{ repository: { pullRequest: { comments: Connection<RawComment> } } }>(
        transport,
        PR_COMMENTS_PAGE,
        { ...variables, after },
        clock,
      );
      return next.repository.pullRequest.comments;
    }),
    collect(pullRequest.reviewThreads, async (after) => {
      const next = await graphql<{ repository: { pullRequest: { reviewThreads: Connection<RawThread> } } }>(
        transport,
        PR_THREADS_PAGE,
        { ...variables, after },
        clock,
      );
      return next.repository.pullRequest.reviewThreads;
    }),
    collect(pullRequest.reviews, async (after) => {
      const next = await graphql<{ repository: { pullRequest: { reviews: Connection<RawReview> } } }>(
        transport,
        PR_REVIEWS_PAGE,
        { ...variables, after },
        clock,
      );
      return next.repository.pullRequest.reviews;
    }),
  ]);

  return withCommentLinks(
    {
      item: toFullItem(pullRequest, data.repository.nameWithOwner, "pr"),
      headRefName: pullRequest.headRefName,
      headRefOid: pullRequest.headRefOid ?? null,
      baseRefName: pullRequest.baseRefName ?? null,
      viewerDidAuthor: pullRequest.viewerDidAuthor === true,
      isCrossRepository: pullRequest.isCrossRepository === true,
      copilot: copilotOf(pullRequest),
      reviewDecision: reviewDecisionOf(pullRequest),
      merge: toMergeState(pullRequest),
      comments: comments.map(toComment),
      reviewThreads: threads.map(toThread),
      reviews: reviews.map(toReview),
      checks: toChecks(pullRequest.statusCheckRollup),
      files,
      commits: pullRequest.commits.nodes.map((node) => toCommit(node.commit)),
    },
  );
}

/**
 * The Item's Links also come from the text around it: its conversation comments, a review's
 * body and every review-thread comment. They are fetched with the Item either way, so no
 * Link needs a request of its own. A bare `#12` names the Item's own repository — the one
 * GitHub answered with, not the spelling the caller asked for.
 */
function withCommentLinks(detail: ItemDetail): ItemDetail {
  const { repo, number } = detail.item;
  const comments = [...detail.comments, ...detail.reviews, ...detail.reviewThreads.flatMap((thread) => thread.comments)];
  const links = withTextLinks(detail.item.links, comments.map((comment) => comment.body), repo, number);
  return { ...detail, item: { ...detail.item, links } };
}

/** Changed files, with their patches, 100 per REST page. */
async function fetchFiles(transport: GhTransport, repo: string, number: number, clock: Clock): Promise<ChangedFile[]> {
  const files: ChangedFile[] = [];
  for (let page = 1; ; page++) {
    const batch = await rest<RawFile[]>(transport, `repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`, clock);
    files.push(...toFiles(batch));
    if (batch.length < 100) return files;
  }
}
