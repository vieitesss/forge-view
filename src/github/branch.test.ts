import { expect, test } from "bun:test";
import { updatePullRequestBranch } from "./branch.ts";
import { RateLimited, type GhResponse, type GhRunner } from "./gh.ts";

const answer = (payload: unknown): GhResponse => ({ status: 200, body: JSON.stringify(payload), stderr: "", headers: {} });
const idPage = (id: string | null): GhResponse =>
  answer({ data: { repository: { pullRequest: id === null ? null : { id } } } });

/** A runner that answers the id lookup, then whatever the mutation says. */
const recorder = (
  id: string | null,
  mutation: GhResponse,
): { runner: GhRunner; calls: Array<{ args: string[]; input?: string }> } => {
  const calls: Array<{ args: string[]; input?: string }> = [];
  const runner: GhRunner = async (args, input) => {
    calls.push({ args, input });
    return (input ?? "").includes("updatePullRequestBranch") ? mutation : idPage(id);
  };
  return { runner, calls };
};

const updated = answer({ data: { updatePullRequestBranch: { pullRequest: { number: 7 } } } });

test("updating a branch reads the PR's node id, then merges its base branch into it", async () => {
  const { runner, calls } = recorder("PR_kwDOAbc", updated);

  expect(await updatePullRequestBranch(runner, "acme/widgets", 7)).toEqual({ status: "updated" });
  expect(calls.map((call) => call.args)).toEqual([
    ["api", "--include", "graphql", "--input", "-"],
    ["api", "--include", "graphql", "--input", "-"],
  ]);

  // The id belongs to the PR the click named.
  expect(JSON.parse(calls[0]?.input ?? "")).toMatchObject({ variables: { owner: "acme", name: "widgets", number: 7 } });

  // Merge is the only method offered, and the mutation names the id it was read.
  const mutation = JSON.parse(calls[1]?.input ?? "") as { query: string; variables: Record<string, unknown> };
  expect(mutation.variables).toEqual({ pullRequestId: "PR_kwDOAbc" });
  expect(mutation.query).toContain("updatePullRequestBranch(input: { pullRequestId: $pullRequestId, updateMethod: MERGE })");
});

test("a conflicting PR comes back as conflict, with GitHub's words for the owner to read", async () => {
  const { runner } = recorder("PR_kwDOAbc", answer({ errors: [{ type: "UNPROCESSABLE", message: "Pull request has merge conflicts" }] }));

  expect(await updatePullRequestBranch(runner, "acme/widgets", 7)).toEqual({
    status: "conflict",
    message: "Pull request has merge conflicts",
  });
});

test("a refused permission comes back as forbidden, and any other refusal as an error", async () => {
  const refused = recorder("PR_kwDOAbc", answer({ errors: [{ type: "FORBIDDEN", message: "Resource not accessible by personal access token" }] }));
  const other = recorder("PR_kwDOAbc", answer({ errors: [{ type: "NOT_FOUND", message: "Could not resolve to a node with that id" }] }));

  expect(await updatePullRequestBranch(refused.runner, "acme/widgets", 7)).toEqual({
    status: "forbidden",
    message: "Resource not accessible by personal access token",
  });
  expect(await updatePullRequestBranch(other.runner, "acme/widgets", 7)).toEqual({
    status: "error",
    message: "Could not resolve to a node with that id",
  });
});

test("a PR number GitHub does not have is an error, and nothing is asked to merge", async () => {
  const { runner, calls } = recorder(null, updated);

  expect(await updatePullRequestBranch(runner, "acme/widgets", 99)).toEqual({
    status: "error",
    message: "No pull request acme/widgets#99",
  });
  expect(calls.length).toBe(1);
});

test("a rate limit stays a RateLimited error, for the caller to back off from", async () => {
  const { runner } = recorder("PR_kwDOAbc", answer({ errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] }));

  expect(updatePullRequestBranch(runner, "acme/widgets", 7)).rejects.toBeInstanceOf(RateLimited);
});
