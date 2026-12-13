import { expect, test } from "bun:test";
import { updatePullRequestBranch } from "./branch.ts";
import { RateLimited, type GhRequest, type GhResponse, type GhTransport } from "./gh.ts";

const answer = (payload: unknown): GhResponse => ({ status: 200, body: JSON.stringify(payload), stderr: "", headers: {} });
const idPage = (id: string | null): GhResponse =>
  answer({ data: { repository: { pullRequest: id === null ? null : { id } } } });

/** A transport that answers the id lookup, then whatever the mutation says. */
const recorder = (id: string | null, mutation: GhResponse): { transport: GhTransport; requests: GhRequest[] } => {
  const requests: GhRequest[] = [];
  const transport: GhTransport = async (request) => {
    requests.push(request);
    return (request.body ?? "").includes("updatePullRequestBranch") ? mutation : idPage(id);
  };
  return { transport, requests };
};

const updated = answer({ data: { updatePullRequestBranch: { pullRequest: { number: 7 } } } });

test("updating a branch reads the PR's node id, then merges its base branch into it", async () => {
  const { transport, requests } = recorder("PR_kwDOAbc", updated);

  expect(await updatePullRequestBranch(transport, "acme/widgets", 7)).toEqual({ status: "updated" });
  // Both go out as GraphQL: one POST of the query, one of the mutation.
  expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual(["POST graphql", "POST graphql"]);

  // The id belongs to the PR the click named.
  expect(JSON.parse(requests[0]?.body ?? "")).toMatchObject({ variables: { owner: "acme", name: "widgets", number: 7 } });

  // Merge is the only method offered, and the mutation names the id it was read.
  const mutation = JSON.parse(requests[1]?.body ?? "") as { query: string; variables: Record<string, unknown> };
  expect(mutation.variables).toEqual({ pullRequestId: "PR_kwDOAbc" });
  expect(mutation.query).toContain("updatePullRequestBranch(input: { pullRequestId: $pullRequestId, updateMethod: MERGE })");
});

test("a conflicting PR comes back as conflict, with GitHub's words for the owner to read", async () => {
  const { transport } = recorder("PR_kwDOAbc", answer({ errors: [{ type: "UNPROCESSABLE", message: "Pull request has merge conflicts" }] }));

  expect(await updatePullRequestBranch(transport, "acme/widgets", 7)).toEqual({
    status: "conflict",
    message: "Pull request has merge conflicts",
  });
});

test("a refused permission comes back as forbidden, and any other refusal as an error", async () => {
  const refused = recorder("PR_kwDOAbc", answer({ errors: [{ type: "FORBIDDEN", message: "Resource not accessible by personal access token" }] }));
  const other = recorder("PR_kwDOAbc", answer({ errors: [{ type: "NOT_FOUND", message: "Could not resolve to a node with that id" }] }));

  expect(await updatePullRequestBranch(refused.transport, "acme/widgets", 7)).toEqual({
    status: "forbidden",
    message: "Resource not accessible by personal access token",
  });
  expect(await updatePullRequestBranch(other.transport, "acme/widgets", 7)).toEqual({
    status: "error",
    message: "Could not resolve to a node with that id",
  });
});

test("a PR number GitHub does not have is an error, and nothing is asked to merge", async () => {
  const { transport, requests } = recorder(null, updated);

  expect(await updatePullRequestBranch(transport, "acme/widgets", 99)).toEqual({
    status: "error",
    message: "No pull request acme/widgets#99",
  });
  expect(requests.length).toBe(1);
});

test("a rate limit stays a RateLimited error, for the caller to back off from", async () => {
  const { transport } = recorder("PR_kwDOAbc", answer({ errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] }));

  expect(updatePullRequestBranch(transport, "acme/widgets", 7)).rejects.toBeInstanceOf(RateLimited);
});
