import { expect, test } from "bun:test";

import type { FullItem, ItemDetail, ListedPR } from "../github/index.ts";
import type { AgentPanelParts } from "./agent-panel.ts";
import type { GraphData } from "./graph.ts";
import { html } from "./html.ts";
import { ITEM_PARTS, itemPage, itemParts, itemStreamedParts, type ItemPart } from "./item.ts";

/** A PR as its own page describes it: a body (Overview), a comment (History) and a changed file (Diff). */
const pr = (extra: Partial<ListedPR> = {}): ListedPR => ({
  repo: "acme/app",
  number: 5,
  kind: "pr",
  title: "Add the widget",
  state: "OPEN",
  author: "alice",
  url: "https://github.com/acme/app/pull/5",
  updatedAt: "2026-05-01T09:00:00Z",
  body: "Widget body",
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  links: [],
  checks: null,
  reviewDecision: null,
  copilot: { verdict: null, pending: false },
  inFlight: true,
  ...extra,
});

/** An Item as the page's own detail carries it: GitHub's HTML for the body, and nothing listed.
 */
const fullItem = (extra: Partial<ListedPR> & { bodyHTML?: string } = {}): FullItem => {
  const item = pr(extra);
  return { ...item, bodyHTML: `<p>${item.body}</p>`, ...extra };
};

const detail = (extra: Partial<ItemDetail> = {}): ItemDetail => ({
  item: fullItem(),
  headRefName: "widget",
  baseRefName: "main",
  viewerDidAuthor: true,
  isCrossRepository: false,
  copilot: null,
  reviewDecision: null,
  merge: null,
  comments: [{ author: "bob", body: "a comment", bodyHTML: "<p>a comment</p>", createdAt: "2026-05-02T10:00:00Z", url: "https://x/c", path: null, line: null, reviewId: null }],
  reviewThreads: [],
  reviews: [],
  checks: [],
  files: [{ path: "src/a.ts", additions: 1, deletions: 0, patch: "@@ -1 +1,2 @@\n keep\n+added" }],
  commits: [],
  ...extra,
});

/** The Agent's two pieces, as the module renders them for a page the owner has not asked anything: folded. */
const AGENT: AgentPanelParts = {
  button: html`<button type="button" data-thread-toggle>Ask</button>`,
  panel: html`<aside class="agent-panel" id="agent-panel" data-thread="acme/app#5" data-thread-state="idle" data-thread-start="folded"></aside>`,
  folded: true,
};

const GRAPH: GraphData = { focus: "acme/app#5", nodes: [], edges: [] };

const partsOf = (one: ItemDetail = detail()): ItemPart[] => itemParts(one, GRAPH, "alice", AGENT, false);

test("the document carries one tab's content, and the stream carries the other two", () => {
  const parts = partsOf();

  const document = String(itemPage(parts, AGENT.folded));

  // The tab an Item lands on is in the document, whole: the graph's slot, the body, the tabs.
  expect(document).toContain(`<p>Widget body</p>`);
  expect(document).toContain(`<nav class="tabs" aria-label="Item views">`);
  // History and Diff are not: each is the greyed slot its own section lands in.
  expect(document).not.toContain("a comment");
  expect(document).not.toContain("src/a.ts");
  expect(document).toContain(`<div class="tab-pane" data-pane="history" data-part="history"><div class="skel"></div>`);
  expect(document).toContain(`<div class="tab-pane" data-pane="diff" data-part="diff"><div class="skel"></div>`);

  // The stream carries them, a section each, from the read the document already made.
  expect(itemStreamedParts(parts).map((part) => part.part)).toEqual(["history", "diff"]);
  expect(String(itemStreamedParts(parts)[0]?.html)).toContain("a comment");
  expect(String(itemStreamedParts(parts)[1]?.html)).toContain("src/a.ts");
});

test("an Issue draws no Diff part, and the page draws its parts in one order", () => {
  const issue = detail({ item: fullItem({ kind: "issue" }), files: [] });

  expect(partsOf().map((part) => part.part)).toEqual([...ITEM_PARTS]);
  expect(partsOf(issue).map((part) => part.part)).toEqual(ITEM_PARTS.filter((part) => part !== "diff"));
});

test("each part is the slot its name selects: the element a section of that part lands in", () => {
  for (const { part, html: markup } of partsOf()) expect(String(markup)).toContain(`data-part="${part}"`);
});
