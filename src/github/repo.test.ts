import { expect, test } from "bun:test";
import fixture from "../../test/fixtures/repo.json" with { type: "json" };
import { fakeClock } from "../fake-clock.ts";
import { RateLimited, viewer, type GhRequest, type GhResponse, type GhTransport } from "./gh.ts";
import { copilotVerdict, mapRepo, toCommit, type RawItem, type RawLatestReview, type RawRepo } from "./map.ts";
import {
  CLOSED_ISSUES_PAGE,
  CLOSED_PRS_PAGE,
  COPILOT_QUERY,
  OPEN_ISSUES_PAGE,
  OPEN_PRS_PAGE,
  PR_QUERY,
  REPO_QUERY,
} from "./queries.ts";
import { checkRepo, fetchRepo, probeRepo } from "./repo.ts";

const repo = (fixture as unknown as { data: { repository: RawRepo } }).data.repository;
const NOW = Date.parse("2026-12-01T20:00:00Z");

test("a recorded repository response becomes the Item listing", () => {
  const items = mapRepo({ repository: repo }, "vieitesss", NOW);

  expect(items.repo).toBe("prefapp/daggerverse");
  expect(items.url).toBe("https://github.com/prefapp/daggerverse");
  expect(items.openPRs.map((pr) => pr.number)).toEqual([465, 48]);
  expect(items.openIssues.map((issue) => issue.number)).toEqual([472, 434]);
});

test("each Item carries its own fields, its Links and its In-flight mark", () => {
  const [inFlight, other] = mapRepo({ repository: repo }, "vieitesss", NOW).openPRs;

  expect(inFlight).toMatchObject({
    repo: "prefapp/daggerverse",
    number: 465,
    kind: "pr",
    state: "OPEN",
    author: "vieitesss",
    title: "fix: authenticate firestartr bootstrap dependencies",
    url: "https://github.com/prefapp/daggerverse/pull/465",
    updatedAt: "2026-04-29T12:03:47Z",
    isDraft: false,
    mergedAt: null,
    closedAt: null,
    inFlight: true,
  });
  // A body scan sees `#464`; GitHub also recorded it as a Closing Link. One Link, closing.
  expect(inFlight?.links).toEqual([{ repo: "prefapp/daggerverse", number: 464, kind: "closing" }]);

  expect(other?.inFlight).toBe(false);
  expect(other?.links).toEqual([{ repo: "prefapp/features", number: 138, kind: "mention" }]);
});

test("In-flight is the viewer's own login, whatever its case", () => {
  // GitHub logins fold case: `Vieitesss` is the same person as `vieitesss`.
  expect(mapRepo({ repository: repo }, "VIEITESSS", NOW).openPRs.map((pr) => pr.inFlight)).toEqual([true, false]);
});

test("an issue's Links are read from its body in every written form", () => {
  const issues = mapRepo({ repository: repo }, "vieitesss", NOW).openIssues;
  const links = issues.flatMap((issue) => issue.links);

  expect(links).toContainEqual({ repo: "prefapp/daggerverse", number: 326, kind: "mention" });
  expect(links).toContainEqual({ repo: "prefapp/gitops-k8s", number: 1901, kind: "mention" });
  expect(links).toContainEqual({ repo: "firestartr-pre/app-firestartr", number: 311, kind: "mention" });
});

test("an issue's sub-issues and parent become Links, each read from the Item that holds it", () => {
  const issue = (number: number, extra: Partial<RawItem>): RawItem => ({
    ...item(number, null),
    title: `Issue ${number}`,
    state: "OPEN",
    url: `https://github.com/acme/widgets/issues/${number}`,
    ...extra,
  });
  const pageInfo = { hasNextPage: false, endCursor: null };

  const items = mapRepo(
    {
      repository: {
        ...repo,
        openIssues: {
          pageInfo,
          nodes: [
            issue(1, { subIssues: { nodes: [{ number: 2, repository: { nameWithOwner: "acme/widgets" } }] } }),
            issue(2, { parent: { number: 1, repository: { nameWithOwner: "acme/widgets" } } }),
            issue(3, { parent: null, subIssues: { nodes: [] } }),
          ],
        },
        closedIssues: { pageInfo, nodes: [] },
      },
    },
    "vieitesss",
    NOW,
  );

  expect(items.openIssues.map((entry) => entry.links)).toEqual([
    [{ repo: "acme/widgets", number: 2, kind: "sub-issue" }],
    [{ repo: "acme/widgets", number: 1, kind: "parent" }],
    [],
  ]);
});

test("a recorded Link target the viewer cannot see is skipped, not a crash", () => {
  // GitHub answers a null node for an Item the viewer has no access to, in either connection.
  const pageInfo = { hasNextPage: false, endCursor: null };
  const parent = (number: number, extra: Partial<RawItem>): RawItem => ({ ...item(number, null), state: "OPEN", ...extra });
  const visible = { number: 2, repository: { nameWithOwner: "acme/widgets" } };

  const items = mapRepo(
    {
      repository: {
        ...repo,
        openIssues: { pageInfo, nodes: [parent(1, { subIssues: { nodes: [null, visible] } })] },
        openPRs: { pageInfo, nodes: [parent(3, { closingIssuesReferences: { nodes: [null] } })] },
        closedIssues: { pageInfo, nodes: [] },
      },
    },
    "vieitesss",
    NOW,
  );

  expect(items.openIssues.map((entry) => entry.links)).toEqual([[{ repo: "acme/widgets", number: 2, kind: "sub-issue" }]]);
  expect(items.openPRs[0]?.links).toEqual([]);
});

test("a listing skips a null label node the viewer cannot see, not a crash", () => {
  const pageInfo = { hasNextPage: false, endCursor: null };
  const raw = (number: number, extra: Partial<RawItem>): RawItem => ({
    ...item(number, null),
    state: "OPEN",
    url: `https://github.com/acme/widgets/issues/${number}`,
    ...extra,
  });

  const items = mapRepo(
    {
      repository: {
        ...repo,
        openIssues: {
          pageInfo,
          nodes: [raw(1, { labels: { nodes: [null, { name: "bug", color: "d73a4a" }] } })],
        },
        openPRs: { pageInfo, nodes: [] },
      },
    },
    "vieitesss",
    NOW,
  );

  expect(items.openIssues.map((entry) => entry.labels)).toEqual([[{ name: "bug", color: "d73a4a" }]]);
});

test("a listing carries each Item's labels in GitHub's order, and none when an Item has no labels", () => {
  const pageInfo = { hasNextPage: false, endCursor: null };
  const raw = (number: number, extra: Partial<RawItem>): RawItem => ({
    ...item(number, null),
    state: "OPEN",
    url: `https://github.com/acme/widgets/issues/${number}`,
    ...extra,
  });
  const labels = [
    { name: "bug", color: "d73a4a" },
    { name: "good first issue", color: "7057ff" },
    { name: "help wanted", color: "008672" },
  ];

  const items = mapRepo(
    {
      repository: {
        ...repo,
        openIssues: {
          pageInfo,
          nodes: [raw(1, { labels: { nodes: labels } }), raw(2, { labels: { nodes: [] } }), raw(3, {})],
        },
        openPRs: {
          pageInfo,
          nodes: [{ ...repo.openPRs.nodes[0]!, labels: { nodes: [{ name: "enhancement", color: "a2eeef" }] } }],
        },
      },
    },
    "vieitesss",
    NOW,
  );

  expect(items.openIssues.map((entry) => entry.labels)).toEqual([labels, [], []]);
  expect(items.openPRs[0]?.labels).toEqual([{ name: "enhancement", color: "a2eeef" }]);
});

test("the repository listing and its page queries all ask for each Item's labels up to GitHub's cap", () => {
  const field = "labels(first: 100) { nodes { name color } }";
  for (const query of [REPO_QUERY, OPEN_PRS_PAGE, OPEN_ISSUES_PAGE, CLOSED_PRS_PAGE, CLOSED_ISSUES_PAGE]) {
    expect(query).toContain(field);
  }
});

test("a listing keeps each Item's whole body, so a Preview can show all of it", () => {
  const [pr] = mapRepo({ repository: repo }, "vieitesss", NOW).openPRs;
  const raw = repo.openPRs.nodes.find((node) => node.number === pr?.number);

  expect(raw?.body.length).toBeGreaterThan(300);
  expect(pr?.body).toBe(raw?.body);
});

test("only PRs merged or closed and issues closed in the last 30 days are listed", () => {
  const items = mapRepo({ repository: repo }, "vieitesss", NOW);

  // #493 merged 2026-11-19 and #486 closed 2026-11-19 are inside; #495 and #504 are not.
  expect(items.closedPRsLast30Days.map((pr) => pr.number)).toEqual([493]);
  expect(items.closedLast30Days.map((issue) => issue.number)).toEqual([486]);
});

test("a merged PR keeps the Closing Link it recorded and when it merged", () => {
  const [merged] = mapRepo({ repository: repo }, "vieitesss", NOW).closedPRsLast30Days;

  expect(merged?.kind).toBe("pr");
  expect(merged?.mergedAt).toBe("2026-11-19T11:07:43Z");
  expect(merged?.closedAt).toBeNull();
  expect(merged?.links).toEqual([{ repo: "prefapp/daggerverse", number: 486, kind: "closing" }]);
});

test("a closed issue carries when it closed and is never a draft", () => {
  const [closed] = mapRepo({ repository: repo }, "vieitesss", NOW).closedLast30Days;

  expect(closed?.closedAt).toBe("2026-11-19T11:07:44Z");
  expect(closed?.mergedAt).toBeNull();
  expect(closed?.isDraft).toBe(false);
});

const json = (data: unknown): { status: number; body: string; stderr: string; headers: Record<string, string> } => ({
  status: 200,
  body: JSON.stringify(data),
  stderr: "",
  headers: {},
});

const item = (number: number, mergedAt: string | null, updatedAt?: string): RawItem => ({
  number,
  title: `PR ${number}`,
  state: "MERGED",
  url: `https://github.com/acme/widgets/pull/${number}`,
  updatedAt: updatedAt ?? mergedAt ?? "2026-01-01T00:00:00Z",
  body: "",
  author: { login: "someone" },
  isDraft: false,
  mergedAt,
});

/** A PR GitHub closed without merging it. */
const unmerged = (number: number, closedAt: string): RawItem => ({
  ...item(number, null, closedAt),
  state: "CLOSED",
  closedAt,
});

test("the repository listing asks for merged and closed-unmerged PRs in one connection", () => {
  expect(REPO_QUERY).toContain("closedPRs: pullRequests(states: [MERGED, CLOSED]");
  expect(CLOSED_PRS_PAGE).toContain("closedPRs: pullRequests(states: [MERGED, CLOSED]");
});

test("a PR closed without merging maps as a CLOSED PR with when it closed", () => {
  const closedAt = new Date(NOW - 24 * 60 * 60 * 1000).toISOString();
  const items = mapRepo(
    { repository: { ...repo, closedPRs: { ...repo.closedPRs, nodes: [unmerged(500, closedAt)] } } },
    "vieitesss",
    NOW,
  );

  expect(items.closedPRsLast30Days.map((pr) => [pr.number, pr.kind, pr.state, pr.mergedAt, pr.closedAt])).toEqual([
    [500, "pr", "CLOSED", null, closedAt],
  ]);
});

test("fetchRepo starts the listing before the login it maps with resolves", async () => {
  const asked: string[] = [];
  let release: (login: string) => void = () => {};
  const login = viewer(async (request) => {
    asked.push(`${request.method} ${request.path}`);
    return new Promise<GhResponse>((answer) => {
      release = (name) => answer(json({ login: name }));
    });
  });

  const queries: string[] = [];
  const page = (nodes: RawItem[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
  const transport: GhTransport = async (request) => {
    const { query } = JSON.parse(request.body ?? "{}") as { query: string };
    queries.push(query);
    if (query.includes("OpenPRsCopilot(")) return json({ data: { repository: { openPRs: page([]) } } });
    const repository = {
      ...repo,
      openPRs: page(repo.openPRs.nodes),
      openIssues: page(repo.openIssues.nodes),
      closedPRs: page(repo.closedPRs.nodes),
      closedIssues: page(repo.closedIssues.nodes),
    };
    return json({ data: { repository } });
  };

  const fetching = fetchRepo("acme/widgets", login, transport, fakeClock(NOW));

  // The login is still pending: it is awaited where the listing is mapped, not before it is read.
  expect(asked).toEqual(["GET user"]);
  expect(queries).toHaveLength(2);

  release("vieitesss");
  const items = await fetching;

  // The listing is mapped with the login, however late it lands.
  expect(items.openPRs.map((pr) => pr.inFlight)).toEqual([true, false]);
});

test("a second page of closed PRs follows the same both-states page query", async () => {
  const now = NOW;
  const ago = (days: number): string => new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
  const queries: string[] = [];
  const empty = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };

  const transport: GhTransport = async (request) => {
    const { query, variables } = JSON.parse(request.body ?? "{}") as { query: string; variables: { after?: string | null } };
    queries.push(query);
    if (query.includes("OpenPRsCopilot(")) return json({ data: { repository: { openPRs: empty } } });
    if (variables.after === undefined) {
      return json({
        data: {
          repository: {
            nameWithOwner: "acme/widgets",
            url: "https://github.com/acme/widgets",
            openPRs: empty,
            openIssues: empty,
            closedPRs: { pageInfo: { hasNextPage: true, endCursor: "closed-2" }, nodes: [item(1, ago(2))] },
            closedIssues: empty,
          },
        },
      });
    }
    return json({
      data: {
        repository: { closedPRs: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [unmerged(2, ago(3))] } },
      },
    });
  };

  const items = await fetchRepo("acme/widgets", "someone", transport, fakeClock(NOW));

  const closedPageQueries = queries.filter((query) => query.includes("closedPRsPage("));
  expect(closedPageQueries).toHaveLength(1);
  expect(closedPageQueries[0]).toContain("closedPRs: pullRequests(states: [MERGED, CLOSED]");
  expect(items.closedPRsLast30Days.map((pr) => [pr.number, pr.state])).toEqual([
    [1, "MERGED"],
    [2, "CLOSED"],
  ]);
});

test("fetchRepo asks for one page and pages further only when the list has more", async () => {
  const now = NOW;
  const inside = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  const outside = new Date(now - 60 * 24 * 60 * 60 * 1000).toISOString();
  const queries: string[] = [];

  const transport: GhTransport = async (request) => {
    const { query } = JSON.parse(request.body ?? "{}") as { query: string };
    queries.push(query);

    const empty = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
    if (query.includes("OpenPRsCopilot(")) {
      return json({ data: { repository: { openPRs: empty } } });
    }
    if (query.includes("query Repo(")) {
      return json({
        data: {
          repository: {
            nameWithOwner: "acme/widgets",
            url: "https://github.com/acme/widgets",
            openPRs: empty,
            openIssues: empty,
            closedPRs: { pageInfo: { hasNextPage: true, endCursor: "cursor-1" }, nodes: [item(1, inside)] },
            closedIssues: empty,
          },
        },
      });
    }
    return json({
      data: {
        repository: { closedPRs: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [item(2, outside)] } },
      },
    });
  };

  const items = await fetchRepo("acme/widgets", "someone", transport, fakeClock(NOW));

  expect(queries.length).toBe(3);
  expect(items.repo).toBe("acme/widgets");
  expect(items.openPRs).toEqual([]);
  expect(items.closedPRsLast30Days.map((pr) => pr.number)).toEqual([1]);
});

test("an old PR recently commented on does not end the paging of closed PRs", async () => {
  const now = NOW;
  const day = 24 * 60 * 60 * 1000;
  const ago = (days: number): string => new Date(now - days * day).toISOString();
  let calls = 0;

  const empty = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
  const transport: GhTransport = async (request) => {
    calls++;
    const { query, variables } = JSON.parse(request.body ?? "{}") as { query: string; variables: { after?: string | null } };
    if (query.includes("OpenPRsCopilot(")) return json({ data: { repository: { openPRs: empty } } });
    if (variables.after === undefined) {
      return json({
        data: {
          repository: {
            nameWithOwner: "acme/widgets",
            url: "https://github.com/acme/widgets",
            openPRs: empty,
            openIssues: empty,
            // Merged inside the window, but touched last: the page must not stop here.
            closedPRs: {
              pageInfo: { hasNextPage: true, endCursor: "page-2" },
              nodes: [item(2, ago(5), ago(5)), item(1, ago(60), ago(6))],
            },
            closedIssues: empty,
          },
        },
      });
    }
    return json({
      data: {
        repository: { closedPRs: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [item(3, ago(10), ago(10))] } },
      },
    });
  };

  const items = await fetchRepo("acme/widgets", "someone", transport, fakeClock(NOW));

  // The repository listing, Copilot's own small query, then the second page of closed PRs.
  expect(calls).toBe(3);
  expect(items.closedPRsLast30Days.map((pr) => pr.number)).toEqual([2, 3]);
});

test("paging stops once a page ends before the 30-day window", async () => {
  const now = NOW;
  const day = 24 * 60 * 60 * 1000;
  const ago = (days: number): string => new Date(now - days * day).toISOString();
  let calls = 0;

  const empty = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
  const transport: GhTransport = async () => {
    calls++;
    return json({
      data: {
        repository: {
          nameWithOwner: "acme/widgets",
          url: "https://github.com/acme/widgets",
          openPRs: empty,
          openIssues: empty,
          closedPRs: { pageInfo: { hasNextPage: true, endCursor: "page-2" }, nodes: [item(1, ago(90), ago(40))] },
          closedIssues: empty,
        },
      },
    });
  };

  const items = await fetchRepo("acme/widgets", "someone", transport, fakeClock(NOW));

  // The listing and Copilot's own query; no second page.
  expect(calls).toBe(2);
  expect(items.closedPRsLast30Days).toEqual([]);
});

/** One reviewer's latest review; `type` is GitHub's own name for a Bot. */
const review = (state: string, login: string | null, type: "User" | "Bot" = "User"): RawLatestReview => ({
  state,
  author: login === null ? null : { __typename: type, login },
});

const withReviews = (...reviews: RawLatestReview[]): Pick<RawItem, "latestReviews"> => ({
  latestReviews: { nodes: reviews },
});

const withRollup = (state: string | null): Pick<RawItem, "lastCommit"> => ({
  lastCommit: { nodes: [{ commit: { statusCheckRollup: state === null ? null : { state } } }] },
});

const listed = (extra: Partial<RawItem>) =>
  mapRepo(
    {
      repository: {
        ...repo,
        openPRs: { ...repo.openPRs, nodes: [{ ...repo.openPRs.nodes[0]!, ...extra }] },
      },
    },
    "vieitesss",
    NOW,
  ).openPRs[0]!;

test("a listed PR's checks are GitHub's overall rollup state in three words", () => {
  const states: Array<[string | null, "SUCCESS" | "FAILURE" | "PENDING" | null]> = [
    ["SUCCESS", "SUCCESS"],
    ["FAILURE", "FAILURE"],
    ["ERROR", "FAILURE"],
    ["PENDING", "PENDING"],
    ["EXPECTED", "PENDING"],
    [null, null],
  ];
  for (const [github, checks] of states) {
    expect(listed(withRollup(github)).checks).toBe(checks);
  }
});

test("a listed PR with no commit node has no checks", () => {
  expect(listed({ lastCommit: { nodes: [] } }).checks).toBeNull();
  expect(listed({ lastCommit: undefined }).checks).toBeNull();
});

test("a listed PR passes GitHub's review decision through", () => {
  for (const decision of ["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"] as const) {
    expect(listed({ reviewDecision: decision }).reviewDecision).toBe(decision);
  }
});

test("a PR GitHub decides nothing about needs a review, as an empty repository does", () => {
  expect(listed({ reviewDecision: null }).reviewDecision).toBe("REVIEW_REQUIRED");
  expect(listed({ reviewDecision: undefined }).reviewDecision).toBe("REVIEW_REQUIRED");
});

test("a listed PR with a review decision GitHub added later is only what its reviews say", () => {
  expect(listed({ reviewDecision: "UNKNOWN_DECISION" as RawItem["reviewDecision"] }).reviewDecision).toBe("REVIEW_REQUIRED");
});

test("no decision from GitHub: a human's latest approval approves the PR", () => {
  expect(listed({ reviewDecision: null, ...withReviews(review("APPROVED", "ana")) }).reviewDecision).toBe("APPROVED");
});

test("no decision from GitHub: a human's change request beats another human's approval", () => {
  const decisions = withReviews(review("APPROVED", "ana"), review("CHANGES_REQUESTED", "beto"));

  expect(listed({ reviewDecision: null, ...decisions }).reviewDecision).toBe("CHANGES_REQUESTED");
});

test("no decision from GitHub: bots are no reviewer, so their approval approves nothing", () => {
  const bots = withReviews(review("APPROVED", "copilot-pull-request-reviewer", "Bot"), review("APPROVED", "dependabot", "Bot"));

  expect(listed({ reviewDecision: null, ...bots }).reviewDecision).toBe("REVIEW_REQUIRED");
});

test("no decision from GitHub: a human's review outranks a bot's change request", () => {
  const reviews = withReviews(review("CHANGES_REQUESTED", "copilot-pull-request-reviewer", "Bot"), review("APPROVED", "ana"));

  expect(listed({ reviewDecision: null, ...reviews }).reviewDecision).toBe("APPROVED");
});

test("no decision from GitHub: a review nobody wrote counts for nothing", () => {
  expect(listed({ reviewDecision: null, ...withReviews(review("APPROVED", null)) }).reviewDecision).toBe("REVIEW_REQUIRED");
});

test("GitHub's own decision wins over any review", () => {
  const approved = withReviews(review("APPROVED", "ana"));

  expect(listed({ reviewDecision: "REVIEW_REQUIRED", ...approved }).reviewDecision).toBe("REVIEW_REQUIRED");
  expect(listed({ reviewDecision: "CHANGES_REQUESTED", ...approved }).reviewDecision).toBe("CHANGES_REQUESTED");
});

test("a rollup state named like an Object.prototype key is no checks state", () => {
  expect(listed(withRollup("toString")).checks).toBeNull();
});

test("a commit with an empty git author name has no author; a login still wins", () => {
  const raw = {
    oid: "a",
    abbreviatedOid: "a",
    message: "m",
    committedDate: "2026-01-01T00:00:00Z",
    url: "https://github.com/a/b/commit/a",
  };

  expect(toCommit({ ...raw, author: { name: "", user: null } }).author).toBeNull();
  expect(toCommit({ ...raw, author: { name: "Bob", user: null } }).author).toBe("Bob");
  expect(toCommit({ ...raw, author: { name: "", user: { login: "bob" } } }).author).toBe("bob");
});

test("a commit's headline is its message's first line, whole", () => {
  const raw = {
    oid: "a",
    abbreviatedOid: "a",
    committedDate: "2026-01-01T00:00:00Z",
    url: "https://github.com/a/b/commit/a",
    author: null,
  };
  const subject = "fix(fs-forge-cli): read multiple args greedily and trust an explicit --file";

  // `messageHeadline` is GitHub's own shortened line, cut at seventy columns: the message is not.
  expect(toCommit({ ...raw, message: `${subject}\n\nWhy the change:\nthe flags say so.` }).headline).toBe(subject);
  // A message written with Windows line endings has the same first line.
  expect(toCommit({ ...raw, message: `${subject}\r\n\r\nA body.` }).headline).toBe(subject);
});

test("a listed PR keeps its draft flag next to checks and review state", () => {
  const pr = listed({ isDraft: true, reviewDecision: "REVIEW_REQUIRED", ...withRollup("PENDING") });

  expect(pr).toMatchObject({ isDraft: true, reviewDecision: "REVIEW_REQUIRED", checks: "PENDING" });
});

test("a closed PR is an Item: no checks and no review decision, for the listing not to promise", () => {
  const merged = mapRepo(
    {
      repository: {
        ...repo,
        closedPRs: {
          ...repo.closedPRs,
          nodes: [{ ...repo.closedPRs.nodes[0]!, reviewDecision: "APPROVED", ...withRollup("SUCCESS") }],
        },
      },
    },
    "vieitesss",
    NOW,
  );

  expect(merged.closedPRsLast30Days[0]).not.toHaveProperty("checks");
  expect(merged.closedPRsLast30Days[0]).not.toHaveProperty("reviewDecision");
  expect(merged.openIssues[0]).not.toHaveProperty("checks");
  expect(merged.openIssues[0]).not.toHaveProperty("reviewDecision");
});

test("the closed-PR queries ask only for what a closed row shows, and a closed PR still maps from that", () => {
  /** A query's `closedPRs` connection: its alias up to the connection after it, or the query's end. */
  const closedFields = (query: string): string => {
    const start = query.indexOf("closedPRs:");
    expect(start).toBeGreaterThan(-1);
    const end = query.indexOf("closedIssues:", start);
    return query.slice(start, end === -1 ? undefined : end);
  };

  for (const query of [REPO_QUERY, CLOSED_PRS_PAGE]) {
    const fields = closedFields(query);
    expect(fields).toContain("closingIssuesReferences(first: 20)");
    expect(fields).toContain("mergedAt");
    expect(fields).toContain("isDraft");
    expect(fields).not.toContain("reviewDecision");
    expect(fields).not.toContain("latestReviews");
    expect(fields).not.toContain("statusCheckRollup");
  }

  // Exactly those fields are all mapRepo reads: the row keeps its Closing Link and its place in the
  // 30-day window, and it carries no checks or review decision for the type to promise.
  const pageInfo = { hasNextPage: false, endCursor: null };
  const merged: RawItem = {
    number: 500,
    title: "Merged",
    state: "MERGED",
    url: "https://github.com/acme/widgets/pull/500",
    updatedAt: "2026-11-30T20:00:00Z",
    body: "",
    closedAt: null,
    author: { login: "ana" },
    isDraft: false,
    mergedAt: "2026-11-30T20:00:00Z",
    closingIssuesReferences: { nodes: [{ number: 486, repository: { nameWithOwner: "acme/widgets" } }] },
  };

  const items = mapRepo({ repository: { ...repo, closedPRs: { pageInfo, nodes: [merged] } } }, "vieitesss", NOW);

  expect(items.closedPRsLast30Days).toHaveLength(1);
  expect(items.closedPRsLast30Days[0]).toMatchObject({
    number: 500,
    kind: "pr",
    mergedAt: "2026-11-30T20:00:00Z",
    links: [{ repo: "acme/widgets", number: 486, kind: "closing" }],
  });
  expect(items.closedPRsLast30Days[0]).not.toHaveProperty("checks");
  expect(items.closedPRsLast30Days[0]).not.toHaveProperty("reviewDecision");
});

test("the listing queries ask for checks, review decision and the reviewers' latest reviews in one query per repository", () => {
  expect(REPO_QUERY).toContain("reviewDecision");
  expect(REPO_QUERY).toContain("latestReviews(first: 20) { nodes { state author { __typename login } } }");
  expect(REPO_QUERY).toContain("statusCheckRollup { state }");
  expect(OPEN_PRS_PAGE).toContain("latestReviews");
  expect(OPEN_PRS_PAGE).toContain("statusCheckRollup { state }");
});

test("Copilot's verdict is the emoji its review body heads with, and nothing else", () => {
  expect(copilotVerdict("### \u{1F7E2} Approval recommended\n\nNo active review issues.")).toBe("green");
  expect(copilotVerdict("<!-- ccr-overview-v2 -->\n\n### \u{1F535} Needs a closer look\n\nHuman assessment.")).toBe("blue");
  expect(copilotVerdict("### \u{1F7E1} Changes recommended\n\nSee below.")).toBe("yellow");
  // A heading with another emoji, an ordinary review, and an empty body say nothing.
  expect(copilotVerdict("### \u{1F534} Blocked")).toBeNull();
  expect(copilotVerdict("## Pull request overview\n\nLooks fine to me.")).toBeNull();
  expect(copilotVerdict("")).toBeNull();
  // The first heading wins when a body carries two.
  expect(copilotVerdict("### \u{1F535} Needs a closer look\n\n### \u{1F7E2} Approval recommended")).toBe("blue");
});

const copilotReview = (body: string) => ({ body });
const asked = (login: string | null, typename = "Bot") => ({
  requestedReviewer: login === null ? { __typename: "Team", slug: "core" } : { __typename: typename, login },
});

/** Copilot's own reviews, as its own small query asks for them: the author filter is GitHub's job. */
const COPILOT_REVIEWS = 'copilotReviews: reviews(last: 3, author: "copilot-pull-request-reviewer[bot]")';

test("a PR the listing did not ask Copilot about carries no Copilot status at all", () => {
  expect(listed({ copilotReviews: undefined, reviewRequests: undefined }).copilot).toBeNull();
});

test("a PR Copilot never reviewed has no verdict, and is pending only when asked for", () => {
  expect(listed({ copilotReviews: { nodes: [] }, reviewRequests: { nodes: [] } }).copilot).toEqual({
    verdict: null,
    pending: false,
  });
  expect(
    listed({ copilotReviews: { nodes: [] }, reviewRequests: { nodes: [asked("rev", "User")] } }).copilot,
  ).toEqual({ verdict: null, pending: false });
});

test("Copilot's verdict is the heading its review body carries, one per emoji", () => {
  const verdicts: Array<[string, "green" | "blue" | "yellow"]> = [
    ["### \u{1F7E2} Approval recommended", "green"],
    ["### \u{1F535} Needs a closer look", "blue"],
    ["### \u{1F7E1} Changes recommended", "yellow"],
  ];

  for (const [body, verdict] of verdicts) {
    expect(listed({ copilotReviews: { nodes: [copilotReview(body)] } }).copilot).toEqual({ verdict, pending: false });
  }
});

test("the newest Copilot review with a heading wins, and no heading anywhere means no verdict", () => {
  const nodes = [
    copilotReview("### \u{1F7E2} Approval recommended"),
    copilotReview("### \u{1F7E1} Changes recommended"),
    // Copilot's newest review can say nothing, and then the one before it still counts.
    copilotReview("## Pull request overview\n\nNo heading here."),
  ];

  expect(listed({ copilotReviews: { nodes } }).copilot).toEqual({ verdict: "yellow", pending: false });
  expect(listed({ copilotReviews: { nodes: [copilotReview("## Pull request overview")] } }).copilot).toEqual({
    verdict: null,
    pending: false,
  });
});

test("a pending Copilot review is a request, and it does not hide a verdict already posted", () => {
  const pending = { nodes: [asked("copilot-pull-request-reviewer")] };
  const reviews = { nodes: [copilotReview("### \u{1F7E2} Approval recommended")] };

  expect(listed({ copilotReviews: reviews, reviewRequests: pending }).copilot).toEqual({ verdict: "green", pending: true });
  expect(listed({ copilotReviews: { nodes: [] }, reviewRequests: pending }).copilot).toEqual({
    verdict: null,
    pending: true,
  });
});

test("a login that only starts with copilot is a person, not a pending Copilot review", () => {
  expect(listed({ copilotReviews: { nodes: [] }, reviewRequests: { nodes: [asked("copilot-fan", "User")] } }).copilot).toEqual({
    verdict: null,
    pending: false,
  });
});

test("the repository listing carries no Copilot fields; its own small query does", () => {
  expect(REPO_QUERY).not.toContain("copilot");
  expect(REPO_QUERY).not.toContain("reviewRequests");

  expect(COPILOT_QUERY).toContain(COPILOT_REVIEWS);
  expect(COPILOT_QUERY).toContain("number");
  expect(COPILOT_QUERY).toContain("first: 100");

  // Paging open PRs asks for no Copilot field — `COPILOT_QUERY` covers all of them; merged
  // PRs never ask for it either; a PR page is one PR and asks there.
  expect(OPEN_PRS_PAGE).not.toContain("copilot");
  expect(CLOSED_PRS_PAGE).not.toContain("copilotReviews");
  expect(CLOSED_PRS_PAGE).not.toContain("reviewRequests");
  expect(PR_QUERY).toContain(COPILOT_REVIEWS);
});

test("Copilot's own query pages when the open PRs outgrow one page", async () => {
  const cursors: Array<string | null> = [];
  const empty = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };

  const transport: GhTransport = async (request) => {
    const { query, variables } = JSON.parse(request.body ?? "{}") as { query: string; variables: { after: string | null } };

    if (query.includes("OpenPRsCopilot(")) {
      cursors.push(variables.after);
      const second = variables.after === "copilot-2";
      return json({
        data: {
          repository: {
            openPRs: second
              ? {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [{ number: 8, copilotReviews: { nodes: [{ body: "### \u{1F535} Needs a closer look" }] }, reviewRequests: { nodes: [] } }],
                }
              : {
                  pageInfo: { hasNextPage: true, endCursor: "copilot-2" },
                  nodes: [{ number: 7, copilotReviews: { nodes: [{ body: "### \u{1F7E2} Approval recommended" }] }, reviewRequests: { nodes: [] } }],
                },
          },
        },
      });
    }
    return json({
      data: {
        repository: {
          nameWithOwner: "acme/widgets",
          url: "https://github.com/acme/widgets",
          openPRs: { ...empty, nodes: [{ ...item(7, null), state: "OPEN" }, { ...item(8, null), state: "OPEN" }] },
          openIssues: empty,
          closedPRs: empty,
          closedIssues: empty,
        },
      },
    });
  };

  const items = await fetchRepo("acme/widgets", "someone", transport, fakeClock(NOW));

  expect(cursors).toEqual([null, "copilot-2"]);
  expect(items.openPRs.map((pr) => [pr.number, pr.copilot])).toEqual([
    [7, { verdict: "green", pending: false }],
    [8, { verdict: "blue", pending: false }],
  ]);
});

test("fetchRepo reads Copilot's status in its own query and merges it into open PRs by number", async () => {
  const inside = new Date(NOW - 24 * 60 * 60 * 1000).toISOString();
  const queries: string[] = [];
  const empty = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };

  const transport: GhTransport = async (request) => {
    const { query } = JSON.parse(request.body ?? "{}") as { query: string };
    queries.push(query);

    if (query.includes("OpenPRsCopilot(")) {
      return json({
        data: {
          repository: {
            openPRs: {
              ...empty,
              nodes: [
                { number: 7, copilotReviews: { nodes: [{ body: "### \u{1F7E1} Changes recommended" }] }, reviewRequests: { nodes: [] } },
                { number: 8, copilotReviews: { nodes: [] }, reviewRequests: { nodes: [{ requestedReviewer: { __typename: "Bot", login: "copilot-pull-request-reviewer" } }] } },
              ],
            },
          },
        },
      });
    }
    return json({
      data: {
        repository: {
          nameWithOwner: "acme/widgets",
          url: "https://github.com/acme/widgets",
          openPRs: { ...empty, nodes: [{ ...item(7, null), state: "OPEN" }, { ...item(8, null), state: "OPEN" }] },
          openIssues: empty,
          closedPRs: { ...empty, nodes: [item(9, inside)] },
          closedIssues: empty,
        },
      },
    });
  };

  const items = await fetchRepo("acme/widgets", "someone", transport, fakeClock(NOW));

  expect(queries.filter((query) => query.includes("OpenPRsCopilot(")).length).toBe(1);
  expect(items.openPRs.map((pr) => [pr.number, pr.copilot])).toEqual([
    [7, { verdict: "yellow", pending: false }],
    [8, { verdict: null, pending: true }],
  ]);
  // Copilot is not asked about closed PRs, so a closed row carries no Copilot status at all.
  expect(items.closedPRsLast30Days.map((pr) => [pr.number, "copilot" in pr])).toEqual([[9, false]]);
});

/** A transport that answers the listing and fails `COPILOT_QUERY` the way `copilot` says. */
const failingCopilot = (copilot: () => GhResponse): GhTransport => async (request) => {
  const { query } = JSON.parse(request.body ?? "{}") as { query: string };
  const empty = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
  if (query.includes("OpenPRsCopilot(")) return copilot();
  return json({
    data: {
      repository: {
        nameWithOwner: "acme/widgets",
        url: "https://github.com/acme/widgets",
        openPRs: { ...empty, nodes: [{ ...item(7, null), state: "OPEN" }] },
        openIssues: empty,
        closedPRs: empty,
        closedIssues: empty,
      },
    },
  });
};

test("a Copilot query that fails leaves every open PR without a status and finishes the refresh", async () => {
  const transport = failingCopilot(() => json({ errors: [{ message: "Something went wrong" }] }));

  const items = await fetchRepo("acme/widgets", "someone", transport, fakeClock(NOW));

  expect(items.openPRs.map((pr) => [pr.number, pr.copilot])).toEqual([[7, null]]);
});

test("a rate-limited Copilot query still propagates, so the poller backs off", async () => {
  const transport = failingCopilot(() => json({ errors: [{ message: "API rate limit exceeded", type: "RATE_LIMITED" }] }));

  await expect(fetchRepo("acme/widgets", "someone", transport, fakeClock(NOW))).rejects.toBeInstanceOf(RateLimited);
});

const PROBE_PATH = "repos/acme/widgets/issues?state=all&sort=updated&direction=desc&per_page=1";

/** A transport that answers every probe with `response` and keeps the requests it was given. */
const probed = (response: Partial<GhResponse>): { transport: GhTransport; calls: GhRequest[] } => {
  const calls: GhRequest[] = [];
  return {
    calls,
    transport: async (request) => {
      calls.push(request);
      return { status: 200, body: "[]", stderr: "", headers: {}, ...response };
    },
  };
};

test("the first probe asks unconditionally and keeps the ETag GitHub answered with", async () => {
  const { transport, calls } = probed({ headers: { etag: 'W/"v1"' } });

  expect(await probeRepo("acme/widgets", null, transport)).toEqual({ changed: true, etag: 'W/"v1"' });
  expect(calls).toEqual([{ method: "GET", path: PROBE_PATH }]);
});

test("a probe sends the ETag it was given, and a 304 is unchanged rather than an error", async () => {
  const { transport, calls } = probed({ status: 304, body: "", stderr: "gh: HTTP 304", headers: { etag: '"v1"' } });

  expect(await probeRepo("acme/widgets", 'W/"v1"', transport)).toEqual({ changed: false, etag: '"v1"' });
  expect(calls).toEqual([{ method: "GET", path: PROBE_PATH, headers: { "If-None-Match": 'W/"v1"' } }]);
});

test("a 304 that repeats no ETag keeps the one it was sent", async () => {
  const { transport } = probed({ status: 304, body: "", stderr: "gh: HTTP 304" });

  expect(await probeRepo("acme/widgets", 'W/"v1"', transport)).toEqual({ changed: false, etag: 'W/"v1"' });
});

test("a 200 is a change, with the ETag to send next time", async () => {
  const { transport } = probed({ headers: { etag: 'W/"v2"' } });

  expect(await probeRepo("acme/widgets", 'W/"v1"', transport)).toEqual({ changed: true, etag: 'W/"v2"' });
});

test("a rate limit on the probe propagates, so the poller backs off", async () => {
  const { transport } = probed({ status: 403, body: JSON.stringify({ message: "API rate limit exceeded" }) });

  await expect(probeRepo("acme/widgets", null, transport)).rejects.toBeInstanceOf(RateLimited);
});

const CHECK_PATH = "repos/acme/widgets";

/** A transport that answers the Track check with `response` and keeps the requests it was given. */
const checked = (response: Partial<GhResponse>): { transport: GhTransport; calls: GhRequest[] } => {
  const calls: GhRequest[] = [];
  return {
    calls,
    transport: async (request) => {
      calls.push(request);
      return { status: 200, body: JSON.stringify({ full_name: "acme/widgets" }), stderr: "", headers: {}, ...response };
    },
  };
};

test("the Track check asks for one repository and answers with the name GitHub spells it", async () => {
  const { transport, calls } = checked({ body: JSON.stringify({ full_name: "Acme/Widgets" }) });

  expect(await checkRepo("acme/widgets", transport)).toEqual({ status: "found", repo: "Acme/Widgets" });
  expect(calls).toEqual([{ method: "GET", path: CHECK_PATH }]);
});

test("a 404 is not found: GitHub says it for a typo and for a repository the owner cannot read", async () => {
  const { transport } = checked({ status: 404, body: JSON.stringify({ message: "Not Found" }), stderr: "gh: Not Found (HTTP 404)" });

  expect(await checkRepo("acme/widgets", transport)).toEqual({ status: "not-found" });
});

test("every other failure is unreachable: a spent rate limit, a dead login, no network at all", async () => {
  const failures = [
    { status: 403, body: JSON.stringify({ message: "API rate limit exceeded" }) },
    { status: 401, body: JSON.stringify({ message: "Bad credentials" }), stderr: "gh: Bad credentials" },
    { status: 0, body: "", stderr: "gh: could not resolve host" },
  ];

  const answers = await Promise.all(failures.map(async (failure) => checkRepo("acme/widgets", checked(failure).transport)));

  expect(answers).toEqual([{ status: "unreachable" }, { status: "unreachable" }, { status: "unreachable" }]);
});
