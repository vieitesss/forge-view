import { expect, test } from "bun:test";
import { type GhRequest, type GhResponse, type GhTransport, RateLimited } from "./gh.ts";
import { fetchCommitHistory } from "./history.ts";

const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

const answer = (body: unknown, status = 200): GhResponse => ({
  status,
  body: JSON.stringify(body),
  stderr: "",
  headers: {},
});

const pageAnswer = (
  nodes: unknown[],
  pageInfo: { hasNextPage: boolean; endCursor: string | null },
  nameWithOwner = "acme/widgets",
): GhResponse =>
  answer({ data: { repository: { nameWithOwner, object: { history: { nodes, pageInfo } } } } });

const rawCommit = (oid: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  oid,
  abbreviatedOid: oid.slice(0, 7),
  message: `Commit ${oid}`,
  committedDate: "2026-01-02T03:04:05Z",
  url: `https://github.com/acme/widgets/commit/${oid}`,
  author: { name: "Git Name", user: { login: "octo" } },
  associatedPullRequests: { nodes: [] },
  ...extra,
});

const rawPullRequest = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  number: 7,
  title: "Merge it",
  merged: true,
  repository: { nameWithOwner: "acme/widgets" },
  ...extra,
});

test("one GraphQL request reads 50 commits from the sha, with their PRs, messages and authors", async () => {
  const requests: GhRequest[] = [];
  const transport: GhTransport = async (request) => {
    requests.push(request);
    return pageAnswer(
      [
        rawCommit("aaaaaaaaaaaa", {
          message: "Subject line\n\nBody line\nMore body",
          author: { name: "Git Name", user: { login: "octo" } },
          associatedPullRequests: { nodes: [rawPullRequest({ number: 7, title: "Merge it" })] },
        }),
        rawCommit("bbbbbbbbbbbb", {
          author: { name: "Only Git", user: null },
          associatedPullRequests: {
            nodes: [
              rawPullRequest({ number: 12, title: "From a fork" }),
              rawPullRequest({ repository: { nameWithOwner: "other/repo" } }),
            ],
          },
        }),
        rawCommit("cccccccccccc", {
          author: null,
          associatedPullRequests: {
            nodes: [
              rawPullRequest({ merged: false }),
              rawPullRequest({ repository: { nameWithOwner: "other/repo" }, number: 8 }),
            ],
          },
        }),
        rawCommit("dddddddddddd", {
          associatedPullRequests: {
            nodes: [
              rawPullRequest({ repository: { nameWithOwner: "other/repo" }, number: 8 }),
              rawPullRequest({ number: 9, title: "Second" }),
            ],
          },
        }),
      ],
      { hasNextPage: true, endCursor: "cursor-2" },
    );
  };

  const page = await fetchCommitHistory("acme/widgets", SHA, null, transport);

  expect(page.sha).toBe(SHA);
  expect(page.nextCursor).toBe("cursor-2");
  expect(page.commits).toHaveLength(4);
  expect(page.commits[0]).toEqual({
    oid: "aaaaaaaaaaaa",
    abbreviatedOid: "aaaaaaa",
    headline: "Subject line",
    message: "Subject line\n\nBody line\nMore body",
    author: "octo",
    committedDate: "2026-01-02T03:04:05Z",
    url: "https://github.com/acme/widgets/commit/aaaaaaaaaaaa",
    pullRequest: { number: 7, title: "Merge it" },
  });
  expect(page.commits[1]?.pullRequest).toEqual({ number: 12, title: "From a fork" });
  expect(page.commits[1]?.author).toBe("Only Git");
  expect(page.commits[2]?.pullRequest).toBeNull();
  expect(page.commits[2]?.author).toBeNull();
  expect(page.commits[3]?.pullRequest).toEqual({ number: 9, title: "Second" });
  expect(requests).toHaveLength(1);
  expect(requests[0]?.method).toBe("POST");
  expect(requests[0]?.path).toBe("graphql");
  const body = JSON.parse(requests[0]?.body ?? "") as { query: string; variables: Record<string, unknown> };
  expect(body.query).toContain("object(oid: $sha)");
  expect(body.query).toContain("... on Commit");
  expect(body.query).toContain("history(first: 50, after: $after)");
  expect(body.query).toContain("associatedPullRequests");
  expect(body.query).toContain("nameWithOwner");
  expect(body.query).not.toContain("isCrossRepository");
  expect(body.variables).toEqual({ owner: "acme", name: "widgets", sha: SHA, after: null });
});

test("a renamed repository keeps its own pull requests and still ignores another's", async () => {
  const transport: GhTransport = async () =>
    pageAnswer(
      [
        rawCommit("aaaaaaaaaaaa", {
          associatedPullRequests: {
            nodes: [
              rawPullRequest({ repository: { nameWithOwner: "vercel/next.js" } }),
              rawPullRequest({ number: 8, repository: { nameWithOwner: "third/repo" } }),
            ],
          },
        }),
        rawCommit("bbbbbbbbbbbb", {
          associatedPullRequests: { nodes: [rawPullRequest({ repository: { nameWithOwner: "third/repo" } })] },
        }),
      ],
      { hasNextPage: false, endCursor: null },
      "vercel/next.js",
    );

  const page = await fetchCommitHistory("zeit/next.js", SHA, null, transport);
  expect(page.commits[0]?.pullRequest).toEqual({ number: 7, title: "Merge it" });
  expect(page.commits[1]?.pullRequest).toBeNull();
});

test("the next page sends its cursor, and the last page has no next cursor", async () => {
  const requests: GhRequest[] = [];
  const transport: GhTransport = async (request) => {
    requests.push(request);
    return pageAnswer(
      [rawCommit("aaaaaaaaaaaa")],
      request.body?.includes('"after":"cursor-2"') === true
        ? { hasNextPage: false, endCursor: "cursor-3" }
        : { hasNextPage: true, endCursor: "cursor-2" },
    );
  };

  const second = await fetchCommitHistory("acme/widgets", SHA, "cursor-2", transport);
  expect(second.nextCursor).toBeNull();
  expect(second.sha).toBe(SHA);
  expect(JSON.parse(requests[0]?.body ?? "").variables.after).toBe("cursor-2");
});

test("a sha GitHub does not know is an error that says so, not an empty page", async () => {
  const transport: GhTransport = async () => answer({ data: { repository: { object: null } } });

  await expect(fetchCommitHistory("acme/widgets", SHA, null, transport)).rejects.toThrow(`No commit ${SHA} in acme/widgets`);
});

test("a failed read throws, and a rate limit reaches the caller unchanged", async () => {
  const failed: GhTransport = async () => answer({ message: "Server Error" }, 500);
  await expect(fetchCommitHistory("acme/widgets", SHA, null, failed)).rejects.toThrow("graphql");

  const limited: GhTransport = async () =>
    answer({ message: "API rate limit exceeded", type: "RATE_LIMITED" }, 403);
  await expect(fetchCommitHistory("acme/widgets", SHA, null, limited)).rejects.toBeInstanceOf(RateLimited);
});
