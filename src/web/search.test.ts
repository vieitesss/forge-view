import { expect, test } from "bun:test";

import { itemIcon, itemStateClass } from "./badge.ts";
import { MERGED_ICON, PR_CLOSED_ICON, PR_DRAFT_ICON } from "./icons.ts";
import { search, type SearchHit } from "./search.ts";
import type { SearchIndex, SearchItem } from "../search.ts";

const pr = (repo: string, number: number, title: string, extra: Partial<SearchItem> = {}): SearchItem => ({
  repo,
  number,
  kind: "pr",
  title,
  state: "OPEN",
  isDraft: false,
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

test("a pasted GitHub Item link is read exactly like owner/name#number", () => {
  const held = index(["acme/app"], [pr("acme/app", 7, "Fix the parser")]);

  for (const link of [
    "https://github.com/Acme/App/pull/7",
    "  http://github.com/acme/app/issues/7  ",
    "https://github.com/acme/app/pull/7/files?diff=split#issuecomment-9",
    "https://github.com/acme/app/issues/7#issuecomment-9",
  ]) {
    expect(shown(search(held, link))).toEqual(shown(search(held, "acme/app#7")));
  }
  expect(shown(search(held, "acme/app#7"))).toEqual(["acme/app#7"]);
  expect(repos(search(held, "acme/app#7"))).toEqual(["acme/app"]);
});

test("a reference to an Item Forge View does not hold offers to open it", () => {
  const held = index(["acme/app"], [pr("acme/app", 7, "Fix the parser")]);

  expect(search(held, "acme/app#9").open).toEqual({
    kind: "open",
    repo: "acme/app",
    number: 9,
    title: "Open acme/app#9",
    state: null,
    isDraft: false,
    href: "/item/acme/app/9",
  });
  expect(search(held, "app#9").open?.title).toBe("Open acme/app#9");
  expect(search(held, "https://github.com/acme/app/pull/9/files").open?.href).toBe("/item/acme/app/9");
  // The canonical id the index holds, whatever case the reference was typed in.
  expect(search(held, "ACME/App#9").open?.repo).toBe("acme/app");
  // An extra row: today's results stay as they are.
  expect(repos(search(held, "acme/app#9"))).toEqual(["acme/app"]);
});

test("a held Item is opened from its hit, so it gets no open row", () => {
  const held = index(["acme/app"], [pr("acme/app", 7, "Fix the parser")]);

  expect(search(held, "acme/app#7").open).toBeNull();
  expect(search(held, "https://github.com/acme/app/issues/7").open).toBeNull();
});

test("an open row needs a positive safe number", () => {
  const held = index(["acme/app"], []);

  expect(search(held, "acme/app#0").open).toBeNull();
  expect(search(held, "acme/app#9007199254740993").open).toBeNull();
});

test("a full name that is not a Tracked Repository says so, and shows nothing", () => {
  const held = index(["acme/app"], [pr("acme/app", 9, "Fix the parser")]);

  const groups = search(held, "other/tool#9");
  expect(shown(groups)).toEqual([]);
  expect(repos(groups)).toEqual([]);
  expect(groups.open).toBeNull();
  // The number the reference named rides along, so the button can open that Item once tracked.
  expect(groups.untracked).toEqual({ repo: "other/tool", number: 9 });

  expect(search(held, "https://github.com/other/tool/pull/9").untracked).toEqual({ repo: "other/tool", number: 9 });
  // The name is reported the way the index holds it: GitHub names are case-insensitive.
  expect(search(held, "Other/Tool#9").untracked).toEqual({ repo: "other/tool", number: 9 });
  // Even a name that another repository merely contains shows nothing.
  expect(repos(search(index(["acme/app-extra"], []), "acme/app#9"))).toEqual([]);
});

test("a full name on its own offers the repository, with no Item to open", () => {
  const held = index(["acme/app"], [pr("acme/app", 9, "Fix the parser")]);

  expect(search(held, "other/tool").untracked).toEqual({ repo: "other/tool", number: null });
  expect(search(held, "  Other/Tool  ").untracked).toEqual({ repo: "other/tool", number: null });
  // A name the index holds is a Repository row, never an offer to track it.
  expect(search(held, "acme/app").untracked).toBeNull();
});

test("a number no Item page can be asked for is not carried", () => {
  const held = index(["acme/app"], []);

  expect(search(held, "other/tool#0").untracked).toEqual({ repo: "other/tool", number: null });
});

test("a name with no owner, or one that is no full name, never offers to track", () => {
  const held = index(["acme/app"], []);

  for (const query of ["tool", "tool#9", "two words", "other/tool/extra", "#9", "9"]) {
    expect(search(held, query).untracked).toBeNull();
  }
});

test("a short name that is no Tracked Repository keeps today's empty result", () => {
  const groups = search(index(["acme/app"], [pr("acme/app", 7, "Fix the parser")]), "tool#9");

  expect(shown(groups)).toEqual([]);
  expect(repos(groups)).toEqual([]);
  expect(groups.open).toBeNull();
  expect(groups.untracked).toBeNull();
});

test("a short name shared by two Tracked Repositories gets no open row", () => {
  const groups = search(index(["acme/app", "other/app"], []), "app#9");

  expect(groups.open).toBeNull();
  expect(repos(groups)).toEqual(["acme/app", "other/app"]);
});

test("bare numbers and titles get neither an open row nor an untracked name", () => {
  const held = index(["acme/app"], [pr("acme/app", 7, "Fix the parser")]);

  for (const query of ["#9", "9", "parser", "acme/app"]) {
    expect(search(held, query).open).toBeNull();
    expect(search(held, query).untracked).toBeNull();
  }
  // A name on its own is a repository search, not a reference: today's repository row stands.
  expect(repos(search(held, "acme/app"))).toEqual(["acme/app"]);
});

test("an empty query shows nothing", () => {
  const groups = search(index(["acme/app"], [pr("acme/app", 1, "Parser")]), "   ");

  expect(groups).toEqual({ open: null, untracked: null, pullRequests: [], issues: [], repositories: [] });
});

/** The part of an Item hit its row's mark reads: exactly what the picker hands the badge. */
const marked = (hit: SearchHit) => {
  if (hit.kind === "repo" || hit.kind === "open") throw new Error(`not an Item hit: ${hit.kind}`);
  if (hit.state === null) throw new Error(`an Item hit without a state: ${hit.repo}#${hit.number}`);
  return { kind: hit.kind, state: hit.state, isDraft: hit.isDraft };
};

/** Each PR hit's state class and glyph, by number. */
const marks = (groups: ReturnType<typeof search>): Map<number | null, [string, string]> =>
  new Map(groups.pullRequests.map((hit) => [hit.number, [itemStateClass(marked(hit)), String(itemIcon(marked(hit)))]]));

test("a hit's mark is its own state: merged, closed and draft PRs each show their glyph", () => {
  const groups = search(
    index(
      ["acme/app"],
      [
        pr("acme/app", 1, "Parser merge", { state: "MERGED" }),
        pr("acme/app", 2, "Parser abandon", { state: "CLOSED" }),
        pr("acme/app", 3, "Parser draft", { isDraft: true }),
        // A draft closed without merging is a closed PR to GitHub: it stays closed here too.
        pr("acme/app", 4, "Parser closed draft", { state: "CLOSED", isDraft: true }),
      ],
    ),
    "parser",
  );
  const mark = marks(groups);

  expect(mark.get(1)).toEqual(["state-merged", String(MERGED_ICON)]);
  expect(mark.get(2)).toEqual(["state-closed", String(PR_CLOSED_ICON)]);
  expect(mark.get(3)).toEqual(["state-draft", String(PR_DRAFT_ICON)]);
  expect(mark.get(4)).toEqual(["state-closed", String(PR_CLOSED_ICON)]);
});

test("a hit links to Forge View's own page, never to GitHub", () => {
  const groups = search(index(["acme/parser"], [pr("acme/parser", 7, "Parser")]), "parser");

  expect(groups.pullRequests[0]?.href).toBe("/item/acme/parser/7");
  expect(groups.repositories[0]?.href).toBe("/repo/acme/parser");
});
