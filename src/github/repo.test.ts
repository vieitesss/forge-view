import { expect, test } from "bun:test";
import fixture from "../../test/fixtures/repo.json" with { type: "json" };
import { type GhRunner } from "./gh.ts";
import { mapRepo, type RawItem, type RawRepo } from "./map.ts";
import { fetchRepo } from "./repo.ts";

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
    inFlight: true,
  });
  // A body scan sees `#464`; GitHub also recorded it as a Closing Link. One Link, closing.
  expect(inFlight?.links).toEqual([{ repo: "prefapp/daggerverse", number: 464, closing: true }]);

  expect(other?.inFlight).toBe(false);
  expect(other?.links).toEqual([{ repo: "prefapp/features", number: 138, closing: false }]);
});

test("an issue's Links are read from its body in every written form", () => {
  const issues = mapRepo({ repository: repo }, "vieitesss", NOW).openIssues;
  const links = issues.flatMap((issue) => issue.links);

  expect(links).toContainEqual({ repo: "prefapp/daggerverse", number: 326, closing: false });
  expect(links).toContainEqual({ repo: "prefapp/gitops-k8s", number: 1901, closing: false });
  expect(links).toContainEqual({ repo: "firestartr-pre/app-firestartr", number: 311, closing: false });
});

test("a listing shows a body excerpt, not the whole body", () => {
  const [pr] = mapRepo({ repository: repo }, "vieitesss", NOW).openPRs;

  expect(pr?.body.length).toBe(300);
});

test("only PRs merged and issues closed in the last 30 days are listed", () => {
  const items = mapRepo({ repository: repo }, "vieitesss", NOW);

  // #493 merged 2026-11-19 and #486 closed 2026-11-19 are inside; #495 and #504 are not.
  expect(items.mergedLast30Days.map((pr) => pr.number)).toEqual([493]);
  expect(items.closedLast30Days.map((issue) => issue.number)).toEqual([486]);
});

test("a merged PR keeps the Closing Link it recorded", () => {
  const [merged] = mapRepo({ repository: repo }, "vieitesss", NOW).mergedLast30Days;

  expect(merged?.kind).toBe("pr");
  expect(merged?.links).toEqual([{ repo: "prefapp/daggerverse", number: 486, closing: true }]);
});

const json = (data: unknown): { status: number; body: string; stderr: string; headers: Record<string, string> } => ({
  status: 200,
  body: JSON.stringify(data),
  stderr: "",
  headers: {},
});

const item = (number: number, mergedAt: string | null): RawItem => ({
  number,
  title: `PR ${number}`,
  state: "MERGED",
  url: `https://github.com/acme/widgets/pull/${number}`,
  updatedAt: mergedAt ?? "2026-01-01T00:00:00Z",
  bodyText: "",
  author: { login: "someone" },
  mergedAt,
});

test("fetchRepo asks for one page and pages further only when the list has more", async () => {
  const now = Date.now();
  const inside = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  const outside = new Date(now - 60 * 24 * 60 * 60 * 1000).toISOString();
  const queries: string[] = [];

  const runner: GhRunner = async (_args, input) => {
    const { query } = JSON.parse(input ?? "{}") as { query: string };
    queries.push(query);

    const empty = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
    if (query.includes("query Repo(")) {
      return json({
        data: {
          repository: {
            nameWithOwner: "acme/widgets",
            url: "https://github.com/acme/widgets",
            openPRs: empty,
            openIssues: empty,
            mergedPRs: { pageInfo: { hasNextPage: true, endCursor: "cursor-1" }, nodes: [item(1, inside)] },
            closedIssues: empty,
          },
        },
      });
    }
    return json({
      data: {
        repository: { mergedPRs: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [item(2, outside)] } },
      },
    });
  };

  const items = await fetchRepo("acme/widgets", "someone", runner);

  expect(queries.length).toBe(2);
  expect(items.repo).toBe("acme/widgets");
  expect(items.openPRs).toEqual([]);
  expect(items.mergedLast30Days.map((pr) => pr.number)).toEqual([1]);
});
