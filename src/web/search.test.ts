import { expect, test } from "bun:test";

import { search, type SearchIndex, type SearchItem } from "./search.ts";

const pr = (repo: string, number: number, title: string, extra: Partial<SearchItem> = {}): SearchItem => ({
  repo,
  number,
  kind: "pr",
  title,
  state: "OPEN",
  updatedAt: "2026-05-01T09:00:00Z",
  ...extra,
});

const issue = (repo: string, number: number, title: string, extra: Partial<SearchItem> = {}): SearchItem => ({
  ...pr(repo, number, title, extra),
  kind: "issue",
});

const index = (repos: string[], items: SearchItem[]): SearchIndex => ({ repos, items });

/** The Item rows the picker would show, flattened in display order. */
const shown = (groups: ReturnType<typeof search>): string[] =>
  [...groups.pullRequests, ...groups.issues].map((hit) => `${hit.repo}#${hit.number}`);

/** The Repository rows the picker would show. */
const repos = (groups: ReturnType<typeof search>): string[] => groups.repositories.map((hit) => hit.repo);

test("a bare number matches that Item number in every repository, before titles that contain it", () => {
  const groups = search(
    index(
      ["acme/app", "acme/web"],
      [
        pr("acme/app", 7, "Rewrite #123 handling"),
        pr("acme/app", 123, "Fix the parser"),
        pr("acme/web", 123, "Bump to 1234"),
      ],
    ),
    "123",
  );

  expect(shown(groups)).toEqual(["acme/app#123", "acme/web#123", "acme/app#7"]);
});

test("a hash-prefixed number searches the number, not the hash", () => {
  const groups = search(index(["acme/app"], [pr("acme/app", 123, "Fix the parser")]), "#123");

  expect(shown(groups)).toEqual(["acme/app#123"]);
});

test("a repository qualifier narrows the number search to that repository", () => {
  const items = [pr("acme/app", 123, "Fix the parser"), pr("acme/web", 123, "Fix the parser")];

  expect(shown(search(index(["acme/app", "acme/web"], items), "app#123"))).toEqual(["acme/app#123"]);
  expect(shown(search(index(["acme/app", "acme/web"], items), "acme/web#123"))).toEqual(["acme/web#123"]);
  expect(repos(search(index(["acme/app", "acme/web"], items), "app#123"))).toEqual(["acme/app"]);
});

test("every typed word must appear in the title, in any order and whatever the case", () => {
  const items = [
    pr("acme/app", 1, "Parser drops the LAST token"),
    pr("acme/app", 2, "parser rewrite"),
    issue("acme/app", 3, "Cache of last parser results"),
  ];

  expect(shown(search(index(["acme/app"], items), "last PARSER"))).toEqual(["acme/app#1", "acme/app#3"]);
});

test("titles are the only text searched: a repository name alone matches no Item", () => {
  const groups = search(index(["acme/parser"], [pr("acme/parser", 1, "Unrelated work")]), "parser");

  expect(shown(groups)).toEqual([]);
  expect(repos(groups)).toEqual(["acme/parser"]);
});

test("groups come in the picker's order: pull requests, issues, then repositories", () => {
  const groups = search(
    index(
      ["acme/parser"],
      [issue("acme/parser", 2, "Parser cache"), pr("acme/parser", 1, "Parser rewrite")],
    ),
    "parser",
  );

  expect(groups.pullRequests.map((hit) => hit.number)).toEqual([1]);
  expect(groups.issues.map((hit) => hit.number)).toEqual([2]);
  expect(groups.repositories.map((hit) => hit.repo)).toEqual(["acme/parser"]);
});

test("open Items come before merged or closed ones, then the most recently updated", () => {
  const groups = search(
    index(
      ["acme/app"],
      [
        pr("acme/app", 1, "Parser", { state: "MERGED", updatedAt: "2026-05-09T09:00:00Z" }),
        pr("acme/app", 2, "Parser", { state: "OPEN", updatedAt: "2026-05-01T09:00:00Z" }),
        pr("acme/app", 3, "Parser", { state: "CLOSED", updatedAt: "2026-05-05T09:00:00Z" }),
        pr("acme/app", 4, "Parser", { state: "OPEN", updatedAt: "2026-05-08T09:00:00Z" }),
      ],
    ),
    "parser",
  );

  expect(shown(groups)).toEqual(["acme/app#4", "acme/app#2", "acme/app#1", "acme/app#3"]);
});

test("each group stops at ten rows", () => {
  const many = Array.from({ length: 12 }, (_, i) => pr("acme/app", i + 1, "Parser", { updatedAt: `2026-05-${String(i + 1).padStart(2, "0")}T09:00:00Z` }));
  const groups = search(index(["acme/app"], many), "parser");

  expect(groups.pullRequests.map((hit) => hit.number)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
});

test("an empty query shows nothing", () => {
  const groups = search(index(["acme/app"], [pr("acme/app", 1, "Parser")]), "   ");

  expect(groups).toEqual({ pullRequests: [], issues: [], repositories: [] });
});

test("a hit links to Forge View's own page, never to GitHub", () => {
  const groups = search(index(["acme/parser"], [pr("acme/parser", 7, "Parser")]), "parser");

  expect(groups.pullRequests[0]?.href).toBe("/item/acme/parser/7");
  expect(groups.repositories[0]?.href).toBe("/repo/acme/parser");
});
