import { expect, test } from "bun:test";
import { type GhTransport } from "./gh.ts";
import { fetchItem } from "./item.ts";
import { ISSUE_QUERY, OPEN_ISSUES_PAGE, OPEN_PRS_PAGE, PR_QUERY, PR_REVIEWS_PAGE, PR_THREADS_PAGE } from "./queries.ts";

const json = (data: unknown): { status: number; body: string; stderr: string; headers: Record<string, string> } => ({
  status: 200,
  body: JSON.stringify(data),
  stderr: "",
  headers: {},
});

const at = "2026-11-20T10:00:00Z";
const longBody = `Closes #3 and relates to other/tools#4.\n\n${"context ".repeat(60)}`;

test("a PR page carries the full body, comments, threads, checks, commits and file patches (author: login, else git name, else null)", async () => {
  const calls: string[] = [];

  const transport: GhTransport = async (request) => {
    const path = request.path;
    calls.push(path);

    if (request.path === "graphql") {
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
              bodyHTML: "<p>rendered gizmo</p>",
              author: { login: "vieitesss" },
              isDraft: true,
              headRefName: "feature/gizmo",
              baseRefName: "main",
              headRefOid: "b2c3d4e5f60718293a4b5c6d7e8f901234567890",
              isCrossRepository: true,
              viewerDidAuthor: true,
              closingIssuesReferences: { nodes: [{ number: 3, repository: { nameWithOwner: "acme/widgets" } }] },
              comments: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [{ author: { login: "rev" }, body: "nit", createdAt: at, url: "https://github.com/acme/widgets/pull/7#c1" }],
              },
              reviews: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
              reviewThreads: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    isResolved: true,
                    isOutdated: false,
                    path: "src/a.ts",
                    line: 12,
                    originalLine: 12,
                    startLine: null,
                    originalStartLine: null,
                    diffSide: "RIGHT",
                    comments: {
                      nodes: [
                        {
                          author: { login: "rev" },
                          body: "change this",
                          createdAt: at,
                          url: "https://github.com/acme/widgets/pull/7#rc1",
                          path: "src/a.ts",
                          line: 12,
                          pullRequestReview: { id: "PRR_kwDOA1" },
                          originalCommit: { oid: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678" },
                        },
                      ],
                    },
                  },
                  // On the file as it was before the change.
                  {
                    isResolved: false,
                    isOutdated: false,
                    path: "src/b.ts",
                    line: 4,
                    originalLine: 4,
                    startLine: null,
                    originalStartLine: null,
                    diffSide: "LEFT",
                    comments: {
                      nodes: [
                        {
                          author: { login: "rev" },
                          body: "gone",
                          createdAt: at,
                          url: "https://github.com/acme/widgets/pull/7#rc2",
                          path: "src/b.ts",
                          line: 4,
                          pullRequestReview: null,
                          originalCommit: { oid: "c3d4e5f60718293a4b5c6d7e8f90123456789012" },
                        },
                      ],
                    },
                  },
                  // Rows 18 to 20 of the new file.
                  {
                    isResolved: false,
                    isOutdated: false,
                    path: "src/c.ts",
                    line: 20,
                    originalLine: 20,
                    startLine: 18,
                    originalStartLine: 18,
                    diffSide: "RIGHT",
                    comments: {
                      nodes: [
                        {
                          author: { login: "rev" },
                          body: "all three",
                          createdAt: at,
                          url: "https://github.com/acme/widgets/pull/7#rc3",
                          path: "src/c.ts",
                          line: 20,
                          pullRequestReview: { id: "PRR_kwDOA1" },
                          originalCommit: { oid: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678" },
                        },
                      ],
                    },
                  },
                  // The code moved on, so GitHub places it nowhere now but keeps where it was.
                  {
                    isResolved: false,
                    isOutdated: true,
                    path: "src/d.ts",
                    line: null,
                    originalLine: 30,
                    startLine: null,
                    originalStartLine: null,
                    diffSide: "RIGHT",
                    comments: {
                      nodes: [
                        {
                          author: { login: "rev" },
                          body: "moved",
                          createdAt: at,
                          url: "https://github.com/acme/widgets/pull/7#rc4",
                          path: "src/d.ts",
                          line: null,
                          pullRequestReview: null,
                          originalCommit: { oid: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678" },
                        },
                      ],
                    },
                  },
                  // A side this app does not know: a Diff reads it on the new side.
                  {
                    isResolved: false,
                    isOutdated: false,
                    path: "src/e.ts",
                    line: 2,
                    originalLine: 2,
                    startLine: null,
                    originalStartLine: null,
                    diffSide: "SIDE_GITHUB_ADDS_LATER",
                    comments: { nodes: [] },
                  },
                ],
              },
              commits: {
                nodes: [
                  {
                    commit: {
                      oid: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
                      abbreviatedOid: "a1b2c3d",
                      message: "add gizmo",
                      committedDate: at,
                      url: "https://github.com/acme/widgets/commit/a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
                      author: { name: "Vieites", user: { login: "vieitesss" } },
                    },
                  },
                  {
                    commit: {
                      oid: "b2c3d4e5f60718293a4b5c6d7e8f901234567890",
                      abbreviatedOid: "b2c3d4e",
                      message: "wire gizmo",
                      committedDate: "2026-11-20T11:00:00Z",
                      url: "https://github.com/acme/widgets/commit/b2c3d4e5f60718293a4b5c6d7e8f901234567890",
                      author: { name: "Git Only", user: null },
                    },
                  },
                  {
                    commit: {
                      oid: "c3d4e5f60718293a4b5c6d7e8f90123456789012",
                      abbreviatedOid: "c3d4e5f",
                      message: "orphan",
                      committedDate: "2026-11-20T12:00:00Z",
                      url: "https://github.com/acme/widgets/commit/c3d4e5f60718293a4b5c6d7e8f90123456789012",
                      author: null,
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

  const detail = await fetchItem("acme/widgets", "pr", 7, transport);

  expect(detail.item.body).toBe(longBody);
  expect(detail.item.bodyHTML).toBe("<p>rendered gizmo</p>");
  expect(detail.item.isDraft).toBe(true);
  expect(detail.headRefName).toBe("feature/gizmo");
  expect(detail.baseRefName).toBe("main");
  expect(detail.isCrossRepository).toBe(true);
  expect(detail.viewerDidAuthor).toBe(true);
  expect(detail.item.links).toEqual([
    { repo: "acme/widgets", number: 3, kind: "closing" },
    { repo: "other/tools", number: 4, kind: "mention" },
  ]);
  expect(detail.comments).toEqual([
    { author: "rev", body: "nit", bodyHTML: "", createdAt: at, url: "https://github.com/acme/widgets/pull/7#c1", path: null, line: null, reviewId: null },
  ]);
  expect(detail.headRefOid).toBe("b2c3d4e5f60718293a4b5c6d7e8f901234567890");
  expect(detail.reviewThreads).toEqual([
    {
      resolved: true,
      outdated: false,
      path: "src/a.ts",
      line: 12,
      originalLine: 12,
      startLine: null,
      originalStartLine: null,
      diffSide: "RIGHT",
      originalCommit: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
      comments: [
        {
          author: "rev",
          body: "change this",
          bodyHTML: "",
          createdAt: at,
          url: "https://github.com/acme/widgets/pull/7#rc1",
          path: "src/a.ts",
          line: 12,
          reviewId: "PRR_kwDOA1",
        },
      ],
    },
    {
      resolved: false,
      outdated: false,
      path: "src/b.ts",
      line: 4,
      originalLine: 4,
      startLine: null,
      originalStartLine: null,
      diffSide: "LEFT",
      originalCommit: "c3d4e5f60718293a4b5c6d7e8f90123456789012",
      comments: [
        {
          author: "rev",
          body: "gone",
          bodyHTML: "",
          createdAt: at,
          url: "https://github.com/acme/widgets/pull/7#rc2",
          path: "src/b.ts",
          line: 4,
          reviewId: null,
        },
      ],
    },
    {
      resolved: false,
      outdated: false,
      path: "src/c.ts",
      line: 20,
      originalLine: 20,
      startLine: 18,
      originalStartLine: 18,
      diffSide: "RIGHT",
      originalCommit: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
      comments: [
        {
          author: "rev",
          body: "all three",
          bodyHTML: "",
          createdAt: at,
          url: "https://github.com/acme/widgets/pull/7#rc3",
          path: "src/c.ts",
          line: 20,
          reviewId: "PRR_kwDOA1",
        },
      ],
    },
    {
      resolved: false,
      outdated: true,
      path: "src/d.ts",
      line: null,
      originalLine: 30,
      startLine: null,
      originalStartLine: null,
      diffSide: "RIGHT",
      originalCommit: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
      comments: [
        {
          author: "rev",
          body: "moved",
          bodyHTML: "",
          createdAt: at,
          url: "https://github.com/acme/widgets/pull/7#rc4",
          path: "src/d.ts",
          line: null,
          reviewId: null,
        },
      ],
    },
    {
      resolved: false,
      outdated: false,
      path: "src/e.ts",
      line: 2,
      originalLine: 2,
      startLine: null,
      originalStartLine: null,
      diffSide: "RIGHT",
      originalCommit: null,
      comments: [],
    },
  ]);
  expect(detail.checks).toEqual([
    { name: "test", status: "COMPLETED", conclusion: "SUCCESS", url: "https://ci/1" },
    { name: "ci/legacy", status: "SUCCESS", conclusion: null, url: null },
  ]);
  expect(detail.files).toEqual([{ path: "src/a.ts", additions: 2, deletions: 1, patch: "@@ -1 +1 @@" }]);
  expect(detail.commits).toEqual([
    {
      oid: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
      abbreviatedOid: "a1b2c3d",
      headline: "add gizmo",
      author: "vieitesss",
      committedDate: at,
      url: "https://github.com/acme/widgets/commit/a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
    },
    {
      oid: "b2c3d4e5f60718293a4b5c6d7e8f901234567890",
      abbreviatedOid: "b2c3d4e",
      headline: "wire gizmo",
      author: "Git Only",
      committedDate: "2026-11-20T11:00:00Z",
      url: "https://github.com/acme/widgets/commit/b2c3d4e5f60718293a4b5c6d7e8f901234567890",
    },
    {
      oid: "c3d4e5f60718293a4b5c6d7e8f90123456789012",
      abbreviatedOid: "c3d4e5f",
      headline: "orphan",
      author: null,
      committedDate: "2026-11-20T12:00:00Z",
      url: "https://github.com/acme/widgets/commit/c3d4e5f60718293a4b5c6d7e8f90123456789012",
    },
  ]);
  expect(calls.at(-1)).toContain("repos/acme/widgets/pulls/7/files?per_page=100&page=1");
});

test("the PR query asks for the last 100 commits next to the one-commit checks rollup, under different aliases", () => {
  expect(PR_QUERY).toContain("commits(last: 100)");
  expect(PR_QUERY).toContain("lastCommit: commits(last: 1)");
});

test("both thread queries ask for where a thread sits in the Diff and the commit it was written on", () => {
  // One shared fragment: the first page and the `after:` page ask for the same fields, not a copy.
  for (const query of [PR_QUERY, PR_THREADS_PAGE]) {
    const lines = query.split("\n").map((line) => line.trim());
    for (const field of ["isResolved", "isOutdated", "path", "line", "originalLine", "startLine", "originalStartLine", "diffSide"]) {
      expect(lines).toContain(field);
    }
    expect(query).toContain("originalCommit { oid }");
  }
  expect(PR_QUERY).toContain("headRefOid");
});

test("the PR query asks each review for its id and each review comment for the review it belongs to", () => {
  // The History nests a thread under the review its first comment came from, so both ids come along.
  expect(PR_QUERY).toContain("reviewThreads(first: 100)");
  expect(PR_QUERY).toContain("pullRequestReview { id }");
  // A review's fields open with its id.
  expect(PR_QUERY).toContain("nodes { id author { login }");
});

test("an Item's page asks GitHub for each body's HTML, and a listing does not", () => {
  expect(PR_QUERY).toContain("bodyHTML");
  expect(ISSUE_QUERY).toContain("bodyHTML");
  // A listing carries the Markdown only: 400 bodies' markup would be most of its payload.
  expect(OPEN_PRS_PAGE).not.toContain("bodyHTML");
  expect(OPEN_ISSUES_PAGE).not.toContain("bodyHTML");
});

test("an issue page carries comments and nothing a PR alone has", async () => {
  const calls: string[] = [];

  const transport: GhTransport = async (request) => {
    calls.push(request.path);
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
              nodes: [{ author: { login: "vieitesss" }, body: "on it: #8, #7 and #3.", createdAt: at, url: "https://github.com/acme/widgets/issues/3#c1" }],
            },
          },
        },
      },
    });
  };

  const detail = await fetchItem("acme/widgets", "issue", 3, transport);

  expect(calls.length).toBe(1);
  expect(detail.item.kind).toBe("issue");
  expect(detail.item.links).toEqual([
    { repo: "acme/widgets", number: 7, kind: "mention" },
    { repo: "acme/widgets", number: 8, kind: "mention" },
  ]);
  expect(detail.comments.map((comment) => comment.body)).toEqual(["on it: #8, #7 and #3."]);
  expect(detail.reviewThreads).toEqual([]);
  expect(detail.reviews).toEqual([]);
  expect(detail.checks).toEqual([]);
  // No head commit: an issue has no branch, so a Note has nothing to anchor to.
  expect(detail.headRefOid).toBeNull();
  expect(detail.files).toEqual([]);
  expect(detail.commits).toEqual([]);
});

test("the body is the raw markdown, so a markdown link is a Link too", async () => {
  const markdown = "Fixes [the gizmo bug](https://github.com/other/tools/issues/12).";

  const transport: GhTransport = async (request) => {
    if (request.path === "graphql") {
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
              reviews: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
              statusCheckRollup: null,
              commits: { nodes: [] },
            },
          },
        },
      });
    }
    return json([]);
  };

  const detail = await fetchItem("acme/widgets", "pr", 7, transport);

  expect(detail.item.body).toBe(markdown);
  expect(detail.item.links).toEqual([{ repo: "other/tools", number: 12, kind: "mention" }]);
});

test("a PR's Links also come from its comments, reviews and review-thread comments: deduplicated, no self-reference, none from code", async () => {
  const comment = (body: string) => ({ author: { login: "rev" }, body, createdAt: at, url: "https://github.com/acme/widgets/pull/7#c" });

  const transport: GhTransport = async (request) => {
    if (request.path !== "graphql") return json([]);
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
            body: "Closes #3 and relates to #4.",
            author: { login: "vieitesss" },
            closingIssuesReferences: { nodes: [{ number: 3, repository: { nameWithOwner: "acme/widgets" } }] },
            comments: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [comment("Since #5 this works.\n```\ncloses #6\n```\nAlso #4, #7 and other/tools#8.")],
            },
            reviews: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ author: { login: "rev" }, body: "Follow up in #9.", state: "COMMENTED", submittedAt: at, url: "u" }],
            },
            reviewThreads: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ isResolved: false, isOutdated: false, comments: { nodes: [comment("see #10")] } }],
            },
            statusCheckRollup: null,
            commits: { nodes: [] },
          },
        },
      },
    });
  };

  const detail = await fetchItem("acme/widgets", "pr", 7, transport);

  expect(detail.item.links).toEqual([
    { repo: "acme/widgets", number: 3, kind: "closing" },
    { repo: "acme/widgets", number: 4, kind: "mention" },
    { repo: "acme/widgets", number: 5, kind: "mention" },
    { repo: "other/tools", number: 8, kind: "mention" },
    { repo: "acme/widgets", number: 9, kind: "mention" },
    { repo: "acme/widgets", number: 10, kind: "mention" },
  ]);
});

test("a comment's Link names the Item's own repository, whatever spelling the caller asked with", async () => {
  const transport: GhTransport = async (request) => {
    if (request.path !== "graphql") return json([]);
    return json({
      data: {
        repository: {
          nameWithOwner: "acme/widgets",
          issue: {
            number: 7,
            title: "Case",
            state: "OPEN",
            url: "https://github.com/acme/widgets/issues/7",
            updatedAt: at,
            body: "Body #1.",
            author: { login: "vieitesss" },
            comments: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ author: { login: "rev" }, body: "Since #2 this works.", createdAt: at, url: "u" }],
            },
          },
        },
      },
    });
  };

  const detail = await fetchItem("ACME/Widgets", "issue", 7, transport);

  expect(detail.item.links).toEqual([
    { repo: "acme/widgets", number: 1, kind: "mention" },
    { repo: "acme/widgets", number: 2, kind: "mention" },
  ]);
});

test("a PR's reviews are fetched with the PR, paginated, and mapped (author, body, state, submittedAt, url)", async () => {
  const review = (n: number, login: string | null, state: string, body: string) => ({
    id: `PRR_kwDOA${n}`,
    author: login === null ? null : { login },
    body,
    bodyHTML: body === "" ? "" : `<p>${body}</p>`,
    state,
    submittedAt: `2026-11-2${n}T10:00:00Z`,
    url: `https://github.com/acme/widgets/pull/7#pullrequestreview-${n}`,
  });
  const requested: Array<{ query: string; after?: string }> = [];

  const transport: GhTransport = async (request) => {
    if (request.path !== "graphql") return json([]);
    const { query, variables } = JSON.parse(request.body ?? "{}") as { query: string; variables: { after?: string } };
    requested.push({ query, after: variables.after });
    if (query === PR_REVIEWS_PAGE) {
      return json({
        data: {
          repository: {
            pullRequest: {
              reviews: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [review(2, null, "APPROVED", "")] },
            },
          },
        },
      });
    }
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
            body: "b",
            author: { login: "vieitesss" },
            comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            reviews: {
              pageInfo: { hasNextPage: true, endCursor: "r-1" },
              nodes: [review(1, "copilot-pull-request-reviewer", "COMMENTED", "## Pull request overview")],
            },
            statusCheckRollup: null,
            commits: { nodes: [] },
          },
        },
      },
    });
  };

  const detail = await fetchItem("acme/widgets", "pr", 7, transport);

  expect(requested.filter((call) => call.query === PR_REVIEWS_PAGE).map((call) => call.after)).toEqual(["r-1"]);
  expect(detail.reviews).toEqual([
    {
      id: "PRR_kwDOA1",
      author: "copilot-pull-request-reviewer",
      body: "## Pull request overview",
      bodyHTML: "<p>## Pull request overview</p>",
      state: "COMMENTED",
      submittedAt: "2026-11-21T10:00:00Z",
      url: "https://github.com/acme/widgets/pull/7#pullrequestreview-1",
    },
    {
      id: "PRR_kwDOA2",
      author: null,
      body: "",
      bodyHTML: "",
      state: "APPROVED",
      submittedAt: "2026-11-22T10:00:00Z",
      url: "https://github.com/acme/widgets/pull/7#pullrequestreview-2",
    },
  ]);
});

test("a PR page carries Copilot's status, and an issue page has none", async () => {
  const prTransport: GhTransport = async (request) => {
    if (request.path !== "graphql") return json([]);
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
            body: "b",
            author: { login: "vieitesss" },
            comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            reviews: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            copilotReviews: { nodes: [{ body: "### \u{1F7E2} Approval recommended" }] },
            reviewRequests: {
              nodes: [{ requestedReviewer: { __typename: "Bot", login: "copilot-pull-request-reviewer" } }],
            },
            statusCheckRollup: null,
            commits: { nodes: [] },
          },
        },
      },
    });
  };
  const issueTransport: GhTransport = async () =>
    json({
      data: {
        repository: {
          nameWithOwner: "acme/widgets",
          issue: {
            number: 3,
            title: "Gizmo is missing",
            state: "OPEN",
            url: "https://github.com/acme/widgets/issues/3",
            updatedAt: at,
            body: "b",
            author: { login: "reporter" },
            comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
          },
        },
      },
    });

  expect((await fetchItem("acme/widgets", "pr", 7, prTransport)).copilot).toEqual({ verdict: "green", pending: true });
  expect((await fetchItem("acme/widgets", "issue", 3, issueTransport)).copilot).toBeNull();
});

test("a PR page carries its merge state and whether the owner may update its branch; an issue page has none", async () => {
  const pageOf = (merge: Record<string, string | boolean>): GhTransport => async (request) => {
    if (request.path !== "graphql") return json([]);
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
            body: "b",
            author: { login: "vieitesss" },
            comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            reviews: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
            statusCheckRollup: null,
            commits: { nodes: [] },
            ...merge,
          },
        },
      },
    });
  };
  const issueTransport: GhTransport = async () =>
    json({
      data: {
        repository: {
          nameWithOwner: "acme/widgets",
          issue: {
            number: 3,
            title: "Gizmo is missing",
            state: "OPEN",
            url: "https://github.com/acme/widgets/issues/3",
            updatedAt: at,
            body: "b",
            author: { login: "reporter" },
            comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
          },
        },
      },
    });

  const behind = pageOf({ mergeable: "CONFLICTING", mergeStateStatus: "DIRTY", viewerCanUpdateBranch: false });
  expect((await fetchItem("acme/widgets", "pr", 7, behind)).merge).toEqual({
    mergeable: "CONFLICTING",
    status: "DIRTY",
    viewerCanUpdateBranch: false,
  });

  // A value GitHub adds later is unknown, not a name this app prints.
  const novel = pageOf({ mergeable: "MERGEABLE", mergeStateStatus: "SOMETHING_NEW", viewerCanUpdateBranch: true });
  expect((await fetchItem("acme/widgets", "pr", 7, novel)).merge).toEqual({
    mergeable: "MERGEABLE",
    status: null,
    viewerCanUpdateBranch: true,
  });

  expect((await fetchItem("acme/widgets", "issue", 3, issueTransport)).merge).toBeNull();
  // The listing's query stays as it is: its cost limit is tight on big repositories.
  expect(PR_QUERY).toContain("mergeable");
  expect(PR_QUERY).toContain("mergeStateStatus");
  expect(PR_QUERY).toContain("viewerCanUpdateBranch");
});
