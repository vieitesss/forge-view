// Every GraphQL query this layer sends, and the page query for each connection that can
// outgrow one page of 100. Query text is fixed here so `repo.ts` / `item.ts` only choose
// a query and map its answer.

const PAGE_INFO = `pageInfo { hasNextPage endCursor }`;
const NEWEST_FIRST = `orderBy: { field: UPDATED_AT, direction: DESC }`;

/** Fields every Item carries, whichever list it came from. */
const ITEM_FIELDS = `
  number
  title
  state
  url
  updatedAt
  body
  closedAt
  author { login }
  labels(first: 100) { nodes { name color } }
`;

/**
 * A PR also records its Closing Links, which a body scan can never see, and what an open PR row
 * shows: review decision and the rollup state of its latest commit's checks. The commit is
 * aliased so the PR page can also ask for its whole commit list. `latestReviews` is one node per
 * reviewer, and only matters when GitHub gives no decision: with 100 open PRs per connection it
 * costs more than anything else the listing asks for. A closed row shows neither, so
 * `CLOSED_PR_FIELDS` is what `closedPRs` asks for.
 * Copilot's status is not in here: the listing stays close to GitHub's resource limit, so
 * `COPILOT_QUERY` reads it for open PRs and a single PR page reads it for itself.
 */
const PR_FIELDS = `${ITEM_FIELDS}
  isDraft
  isCrossRepository
  mergedAt
  reviewDecision
  latestReviews(first: 20) { nodes { state author { __typename login } } }
  lastCommit: commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  closingIssuesReferences(first: 20) { nodes { number repository { nameWithOwner } } }
`;

/**
 * A closed PR's row: an Item, its draft flag, when it merged and its Closing Links. None of the
 * review or check fields `PR_FIELDS` carries: the listing reads a month of closed PRs beside the
 * open ones, they are most of what it fetches, and no closed row shows either of them.
 */
const CLOSED_PR_FIELDS = `${ITEM_FIELDS}
  isDraft
  mergedAt
  closingIssuesReferences(first: 20) { nodes { number repository { nameWithOwner } } }
`;

/**
 * An issue's own record: the sub-issues GitHub tracks under it and, when it is one, its parent.
 * 100 is GitHub's cap of sub-issues per parent, so the list is never cut. Sub-issues cost a node
 * each: with 100 issues per connection, a listing asks for 10,000 more, well inside the 500,000
 * a query may ask for.
 */
const ISSUE_FIELDS = `${ITEM_FIELDS}
  subIssues(first: 100) { nodes { number repository { nameWithOwner } } }
  parent { number repository { nameWithOwner } }
`;

/**
 * Copilot's status on a PR. `copilotReviews` is filtered to Copilot by author, so it costs
 * three bodies rather than one per reviewer; `reviewRequests` says whether one is pending.
 */
const COPILOT_FIELDS = `
  copilotReviews: reviews(last: 3, author: "copilot-pull-request-reviewer[bot]") { nodes { body } }
  reviewRequests(first: 10) { nodes { requestedReviewer { __typename ... on Bot { login } ... on User { login } } } }
`;

/**
 * What GitHub says about merging a PR against its base branch. Only the PR page asks: the
 * listing already sits at GitHub's resource limit, and a row shows none of it.
 */
const MERGE_FIELDS = `
  mergeable
  mergeStateStatus
  viewerCanUpdateBranch
`;
/** One repository's Items: open PRs and issues, plus the last 30 days of closed ones. */
export const REPO_QUERY = `
query Repo($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    url
    openPRs: pullRequests(states: OPEN, first: 100, ${NEWEST_FIRST}) {
      ${PAGE_INFO}
      nodes { ${PR_FIELDS} }
    }
    openIssues: issues(states: OPEN, first: 100, ${NEWEST_FIRST}) {
      ${PAGE_INFO}
      nodes { ${ISSUE_FIELDS} }
    }
    closedPRs: pullRequests(states: [MERGED, CLOSED], first: 100, ${NEWEST_FIRST}) {
      ${PAGE_INFO}
      nodes { ${CLOSED_PR_FIELDS} }
    }
    closedIssues: issues(states: CLOSED, first: 100, ${NEWEST_FIRST}) {
      ${PAGE_INFO}
      nodes { ${ISSUE_FIELDS} }
    }
  }
}`;

const repoPage = (
  alias: string,
  field: "pullRequests" | "issues",
  states: string,
  fields: string,
): string => `
query ${alias}Page($owner: String!, $name: String!, $after: String!) {
  repository(owner: $owner, name: $name) {
    ${alias}: ${field}(states: ${states}, first: 100, after: $after, ${NEWEST_FIRST}) {
      ${PAGE_INFO}
      nodes { ${fields} }
    }
  }
}`;

export const OPEN_PRS_PAGE = repoPage("openPRs", "pullRequests", "OPEN", PR_FIELDS);
export const OPEN_ISSUES_PAGE = repoPage("openIssues", "issues", "OPEN", ISSUE_FIELDS);
// Closed PRs — merged, or closed without merging — are a month of history, not what the owner
// works on: no Copilot status, review decision or check rollup there.
export const CLOSED_PRS_PAGE = repoPage("closedPRs", "pullRequests", "[MERGED, CLOSED]", CLOSED_PR_FIELDS);
export const CLOSED_ISSUES_PAGE = repoPage("closedIssues", "issues", "CLOSED", ISSUE_FIELDS);

/** Copilot's status on every open PR, with nothing else, so it fits a query of its own. */
export const COPILOT_QUERY = `
query OpenPRsCopilot($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    openPRs: pullRequests(states: OPEN, first: 100, after: $after, ${NEWEST_FIRST}) {
      ${PAGE_INFO}
      nodes { number ${COPILOT_FIELDS} }
    }
  }
}`;

const ISSUE_COMMENT_FIELDS = `author { login } body bodyHTML createdAt url`;
/** A review comment hangs on a file and a line, and came from the review the History nests its thread under. */
const REVIEW_COMMENT_FIELDS = `${ISSUE_COMMENT_FIELDS} path line pullRequestReview { id } originalCommit { oid }`;

/**
 * One review thread: where it sits in the Diff — the file, the line range and the side — and its
 * comments. The Diff places a GitHub Comment by these, and a Note records the commit the first
 * comment carries as the one it was written on. The first page and the `after:` page ask for the
 * same fields, so both take them from here.
 */
const THREAD_FIELDS = `
  isResolved
  isOutdated
  path
  line
  originalLine
  startLine
  originalStartLine
  diffSide
  comments(first: 100) { nodes { ${REVIEW_COMMENT_FIELDS} } }
`;

const ROLLUP_FIELDS = `statusCheckRollup {
  contexts(first: 100) {
    nodes {
      __typename
      ... on CheckRun { name status conclusion detailsUrl }
      ... on StatusContext { context state targetUrl }
    }
  }
}`;

/** A review's body is where Copilot's overview lives; its inline comments come as threads. Its `id`
 * is what a thread's first comment names when it belongs to this review. */
const REVIEW_FIELDS = `id author { login } body bodyHTML state submittedAt url`;

/** The last 100 commits, oldest first; a longer PR loses its earliest. The message comes whole, not
 * as `messageHeadline`, which GitHub cuts at 70 columns: a commit row shows its subject in full. */
const COMMIT_FIELDS = `commits(last: 100) {
  nodes { commit { oid abbreviatedOid message committedDate url author { name user { login } } } }
}`;

/**
 * The body as GitHub renders it, sanitised, so the page carries it in its first HTML instead of
 * rendering each one a call at a time. Only an Item's own page asks: a listing carries the Markdown
 * only, and its 400 Items' markup would make most of the payload.
 */
const BODY_HTML_FIELDS = `
  bodyHTML`;

/**
 * One PR: full body, comments, review threads, checks, commits; changed files come from REST.
 * The head branch, its commit and the base branch, and `viewerDidAuthor`, ride along here rather
 * than in `PR_FIELDS`: only the PR page's writes and Notes need them, and the listing is already at
 * GitHub's resource limit.
 */
export const PR_QUERY = `
query PullRequest($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    pullRequest(number: $number) {
      headRefName
      headRefOid
      baseRefName
      viewerDidAuthor
      ${PR_FIELDS}${BODY_HTML_FIELDS}${COPILOT_FIELDS}${MERGE_FIELDS}
      comments(first: 100) {
        ${PAGE_INFO}
        nodes { ${ISSUE_COMMENT_FIELDS} }
      }
      reviewThreads(first: 100) {
        ${PAGE_INFO}
        nodes {
          ${THREAD_FIELDS}
        }
      }
      reviews(first: 100) {
        ${PAGE_INFO}
        nodes { ${REVIEW_FIELDS} }
      }
      ${ROLLUP_FIELDS}
      ${COMMIT_FIELDS}
    }
  }
}`;

export const ISSUE_QUERY = `
query Issue($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    issue(number: $number) {
      ${ISSUE_FIELDS}${BODY_HTML_FIELDS}
      comments(first: 100) {
        ${PAGE_INFO}
        nodes { ${ISSUE_COMMENT_FIELDS} }
      }
    }
  }
}`;

const commentsPage = (field: "pullRequest" | "issue", alias: string): string => `
query ${alias}CommentsPage($owner: String!, $name: String!, $number: Int!, $after: String!) {
  repository(owner: $owner, name: $name) {
    ${field}(number: $number) {
      comments(first: 100, after: $after) {
        ${PAGE_INFO}
        nodes { ${ISSUE_COMMENT_FIELDS} }
      }
    }
  }
}`;

export const PR_COMMENTS_PAGE = commentsPage("pullRequest", "PullRequest");
export const ISSUE_COMMENTS_PAGE = commentsPage("issue", "Issue");

export const PR_THREADS_PAGE = `
query PullRequestThreadsPage($owner: String!, $name: String!, $number: Int!, $after: String!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        ${PAGE_INFO}
        nodes {
          ${THREAD_FIELDS}
        }
      }
    }
  }
}`;

export const PR_REVIEWS_PAGE = `
query PullRequestReviewsPage($owner: String!, $name: String!, $number: Int!, $after: String!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviews(first: 100, after: $after) {
        ${PAGE_INFO}
        nodes { ${REVIEW_FIELDS} }
      }
    }
  }
}`;

/** A repository's default branch: its name and its head commit, null when it has no commits. */
export const DEFAULT_BRANCH_QUERY = `
query DefaultBranch($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name target { oid } }
  }
}`;

/** A page of 50 commits from one commit, newest first; each carries the pull requests it is in. */
export const COMMIT_HISTORY_QUERY = `
query CommitHistory($owner: String!, $name: String!, $sha: GitObjectID!, $after: String) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    object(oid: $sha) {
      ... on Commit {
        history(first: 50, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes {
            oid
            abbreviatedOid
            message
            committedDate
            url
            author { name user { login } }
            associatedPullRequests(first: 10) {
              nodes { number title merged repository { nameWithOwner } }
            }
          }
        }
      }
    }
  }
}`;
