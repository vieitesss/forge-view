import { expect, test } from "bun:test";
import { fetchDefaultBranchHead } from "./default-branch.ts";
import { type GhRequest, type GhResponse, type GhTransport } from "./gh.ts";

const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

const answer = (body: unknown, status = 200): GhResponse => ({
  status,
  body: typeof body === "string" ? body : JSON.stringify(body),
  stderr: "",
  headers: {},
});

const graphqlAnswer = (defaultBranchRef: unknown): GhResponse =>
  answer({ data: { repository: { defaultBranchRef } } });

test("the default branch head is its name and its head commit's sha, from one GraphQL request", async () => {
  const requests: GhRequest[] = [];
  const transport: GhTransport = async (request) => {
    requests.push(request);
    return graphqlAnswer({ name: "trunk", target: { oid: SHA } });
  };

  expect(await fetchDefaultBranchHead("acme/widgets", transport)).toEqual({ name: "trunk", sha: SHA });
  expect(requests).toHaveLength(1);
  expect(requests[0]?.method).toBe("POST");
  expect(requests[0]?.path).toBe("graphql");
  const body = JSON.parse(requests[0]?.body ?? "") as { query: string; variables: Record<string, unknown> };
  expect(body.query).toContain("defaultBranchRef { name target { oid } }");
  expect(body.variables).toEqual({ owner: "acme", name: "widgets" });
});

test("a repository with no commits has no default branch head, and that is an answer", async () => {
  const transport: GhTransport = async () => graphqlAnswer(null);

  expect(await fetchDefaultBranchHead("acme/widgets", transport)).toBeNull();
});
