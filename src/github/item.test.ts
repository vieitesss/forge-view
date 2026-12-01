import { expect, test } from "bun:test";
import { type GhRunner } from "./gh.ts";
import { fetchItem } from "./item.ts";

const json = (data: unknown): { status: number; body: string; stderr: string; headers: Record<string, string> } => ({
  status: 200,
  body: JSON.stringify(data),
  stderr: "",
  headers: {},
});

const at = "2026-11-20T10:00:00Z";
const longBody = `Closes #3 and relates to other/tools#4.\n\n${"context ".repeat(60)}`;

test("a PR page carries the full body, comments, threads, checks and file patches", async () => {
  const calls: string[] = [];

  const runner: GhRunner = async (args) => {
    const path = args.at(-1) ?? "";
    calls.push(path);

    if (args.includes("graphql")) {
      return json({
        data: {
          repository: {
            nameWithOwner: "acme/widgets",
            pullRequest: {
              number: 7,
              title: "Add gizmo",
              state: "OPEN",
              url: "https://github.com/acme/widgets/pull/7",
              updatedAt: at,
              body: longBody,
              author: { login: "vieitesss" },
              isDraft: true,
              closingIssuesReferences: { nodes: [{ number: 3, repository: { nameWithOwner: "acme/widgets" } }] },
              comments: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [{ author: { login: "rev" }, body: "nit", createdAt: at, url: "https://github.com/acme/widgets/pull/7#c1" }],
              },
              reviewThreads: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    isResolved: true,
                    isOutdated: false,
                    comments: {
                      nodes: [
                        {
                          author: { login: "rev" },
                          body: "change this",
                          createdAt: at,
                          url: "https://github.com/acme/widgets/pull/7#rc1",
                          path: "src/a.ts",
                          line: 12,
                        },
                      ],
                    },
                  },
                ],
              },
              statusCheckRollup: {
                contexts: {
                  nodes: [
                    { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://ci/1" },
                    { __typename: "StatusContext", context: "ci/legacy", state: "SUCCESS", targetUrl: null },
                  ],
                },
              },
            },
          },
        },
      });
    }

    return json([{ filename: "src/a.ts", additions: 2, deletions: 1, patch: "@@ -1 +1 @@" }]);
  };

  const detail = await fetchItem("acme/widgets", "pr", 7, runner);

  expect(detail.item.body).toBe(longBody);
  expect(detail.item.isDraft).toBe(true);
  expect(detail.item.links).toEqual([
    { repo: "acme/widgets", number: 3, closing: true },
    { repo: "other/tools", number: 4, closing: false },
  ]);
  expect(detail.comments).toEqual([
    { author: "rev", body: "nit", createdAt: at, url: "https://github.com/acme/widgets/pull/7#c1", path: null, line: null },
  ]);
  expect(detail.reviewThreads).toEqual([
    {
      resolved: true,
      outdated: false,
      comments: [
        {
          author: "rev",
          body: "change this",
          createdAt: at,
          url: "https://github.com/acme/widgets/pull/7#rc1",
          path: "src/a.ts",
          line: 12,
        },
      ],
    },
  ]);
  expect(detail.checks).toEqual([
    { name: "test", status: "COMPLETED", conclusion: "SUCCESS", url: "https://ci/1" },
    { name: "ci/legacy", status: "SUCCESS", conclusion: null, url: null },
  ]);
  expect(detail.files).toEqual([{ path: "src/a.ts", additions: 2, deletions: 1, patch: "@@ -1 +1 @@" }]);
  expect(calls.at(-1)).toContain("repos/acme/widgets/pulls/7/files?per_page=100&page=1");
});

test("an issue page carries comments and nothing a PR alone has", async () => {
  const calls: string[] = [];

  const runner: GhRunner = async (args) => {
    calls.push(args.at(-1) ?? "");
    return json({
      data: {
        repository: {
          nameWithOwner: "acme/widgets",
          issue: {
            number: 3,
            title: "Gizmo is missing",
            state: "OPEN",
            url: "https://github.com/acme/widgets/issues/3",
            updatedAt: at,
            body: "See acme/widgets#7",
            author: { login: "reporter" },
            comments: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ author: { login: "vieitesss" }, body: "on it", createdAt: at, url: "https://github.com/acme/widgets/issues/3#c1" }],
            },
          },
        },
      },
    });
  };

  const detail = await fetchItem("acme/widgets", "issue", 3, runner);

  expect(calls.length).toBe(1);
  expect(detail.item.kind).toBe("issue");
  expect(detail.item.links).toEqual([{ repo: "acme/widgets", number: 7, closing: false }]);
  expect(detail.comments.map((comment) => comment.body)).toEqual(["on it"]);
  expect(detail.reviewThreads).toEqual([]);
  expect(detail.checks).toEqual([]);
  expect(detail.files).toEqual([]);
});

test("the body is the raw markdown, so a markdown link is a Link too", async () => {
  const markdown = "Fixes [the gizmo bug](https://github.com/other/tools/issues/12).";

  const runner: GhRunner = async (args) => {
    if (args.includes("graphql")) {
      return json({
        data: {
          repository: {
            nameWithOwner: "acme/widgets",
            pullRequest: {
              number: 7,
              title: "Add gizmo",
              state: "OPEN",
              url: "https://github.com/acme/widgets/pull/7",
              updatedAt: at,
              body: markdown,
              author: { login: "vieitesss" },
              comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
              reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
              statusCheckRollup: null,
            },
          },
        },
      });
    }
    return json([]);
  };

  const detail = await fetchItem("acme/widgets", "pr", 7, runner);

  expect(detail.item.body).toBe(markdown);
  expect(detail.item.links).toEqual([{ repo: "other/tools", number: 12, closing: false }]);
});
