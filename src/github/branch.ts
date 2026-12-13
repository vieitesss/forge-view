// Updating a PR's branch from its base branch: the app's one write to GitHub. A conflict or a
// refusal is an answer, not a crash, so the result says which one happened.

import { systemClock, type Clock } from "../clock.ts";
import { requireRepo } from "../repo-id.ts";
import { GraphQLRefused, graphql, type GhTransport } from "./gh.ts";

/** What the write reported. A failure carries GitHub's words for the owner to read. */
export type BranchUpdateResult =
  | { status: "updated" }
  | { status: "conflict"; message: string }
  | { status: "forbidden"; message: string }
  | { status: "error"; message: string };

/** The mutation takes a node id; the caller holds an Item, so the id is read first. */
const PR_ID_QUERY = `
query PullRequestId($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { id }
  }
}`;

/** Merge is the one method offered: no rebase, no menu. */
export const UPDATE_BRANCH_MUTATION = `
mutation UpdateBranch($pullRequestId: ID!) {
  updatePullRequestBranch(input: { pullRequestId: $pullRequestId, updateMethod: MERGE }) {
    pullRequest { number }
  }
}`;

/** GitHub's words for a branch it will not update because base and head disagree. */
const CONFLICT_TEXT = /conflict|not mergeable|behind/i;
const FORBIDDEN_TYPES = new Set(["FORBIDDEN", "INSUFFICIENT_SCOPES"]);

/**
 * Merges the base branch into a pull request's branch, as GitHub's "Update branch" button does.
 *
 * The caller checks the repository is in the Allowlist and the PR is open: this layer knows no
 * policy of its own. A rate limit stays a `RateLimited` error, as everywhere else in the layer.
 */
export async function updatePullRequestBranch(
  transport: GhTransport,
  repo: string,
  number: number,
  clock: Clock = systemClock,
): Promise<BranchUpdateResult> {
  const { owner, name } = requireRepo(repo);
  const page = await graphql<{ repository: { pullRequest: { id: string } | null } }>(
    transport,
    PR_ID_QUERY,
    { owner, name, number },
    clock,
  );
  const id = page.repository.pullRequest?.id;
  if (id === undefined) return { status: "error", message: `No pull request ${repo}#${number}` };

  try {
    await graphql(transport, UPDATE_BRANCH_MUTATION, { pullRequestId: id }, clock);
    return { status: "updated" };
  } catch (error) {
    // Anything else — a rate limit, a request that never reached GitHub — is the caller's to answer.
    if (!(error instanceof GraphQLRefused)) throw error;
    if (CONFLICT_TEXT.test(error.details)) return { status: "conflict", message: error.details };
    if (error.type !== null && FORBIDDEN_TYPES.has(error.type)) return { status: "forbidden", message: error.details };
    return { status: "error", message: error.details };
  }
}
