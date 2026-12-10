import { expect, test } from "bun:test";

import type { FullItem, ItemDetail, ListedPR, Review, ReviewThread } from "../github/index.ts";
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

const partsOf = async (one: ItemDetail = detail()): Promise<ItemPart[]> => itemParts(one, GRAPH, "alice", AGENT, false);

test("the document carries one tab's content, and the stream carries the other two", async () => {
  const parts = await partsOf();

  const document = String(itemPage(parts, AGENT.folded));

  // The tab an Item lands on is in the document, whole: the graph's slot, the body, the tabs.
  expect(document).toContain(`<p>Widget body</p>`);
  expect(document).toContain(`<nav class="tabs" aria-label="Item views">`);
  // History and Diff are not: each is the greyed slot its own section lands in.
  expect(document).not.toContain("a comment");
  expect(document).not.toContain("src/a.ts");
  expect(document).toContain(`<div class="tab-pane" data-pane="history" data-part="history" data-waiting><div class="skel"></div>`);
  expect(document).toContain(`<div class="tab-pane" data-pane="diff" data-part="diff" data-waiting><div class="skel"></div>`);

  // The stream carries them, a section each, from the read the document already made.
  expect(itemStreamedParts(parts).map((part) => part.part)).toEqual(["history", "diff"]);
  expect(String(itemStreamedParts(parts)[0]?.html)).toContain("a comment");
  expect(String(itemStreamedParts(parts)[1]?.html)).toContain("src/a.ts");
});

test("an Issue draws no Diff part, and the page draws its parts in one order", async () => {
  const issue = detail({ item: fullItem({ kind: "issue" }), files: [] });

  expect((await partsOf()).map((part) => part.part)).toEqual([...ITEM_PARTS]);
  expect((await partsOf(issue)).map((part) => part.part)).toEqual(ITEM_PARTS.filter((part) => part !== "diff"));
});

test("each part is the slot its name selects: the element a section of that part lands in", async () => {
  for (const { part, html: markup } of await partsOf()) expect(String(markup)).toContain(`data-part="${part}"`);
});

/* ---------- History: a review nests the threads it started ---------- */

const historyOf = async (one: ItemDetail): Promise<string> =>
  String(itemStreamedParts(await partsOf(one)).find((part) => part.part === "history")?.html ?? "");

/** History's entries as the page draws them: one `.event` div each, in the order they read. A thread
 * nested in a review's card rides the review's event; one of its own stands in an event of its own. */
const events = (history: string): string[] => history.split(`<div class="event">`).slice(1);

const review = (extra: Partial<Review> = {}): Review => ({ id: "PRR_1", author: "carol", body: "a review", bodyHTML: "<p>a review</p>", state: "COMMENTED", submittedAt: "2026-05-03T10:00:00Z", url: "https://x/r", ...extra });

const thread = (reviewId: string | null, extra: Partial<ReviewThread> = {}): ReviewThread => ({
  resolved: false,
  outdated: false,
  comments: [{ author: "dave", body: "a thread comment", bodyHTML: "<p>a thread comment</p>", createdAt: "2026-05-04T10:00:00Z", url: "https://x/t", path: "src/a.ts", line: 4, reviewId }],
  ...extra,
});

test("History nests a review's thread in its card, after the review's body", async () => {
  const history = await historyOf(detail({ reviews: [review()], reviewThreads: [thread("PRR_1")] }));

  const entries = events(history);
  // The review and the older comment: the thread is no event of its own.
  expect(entries).toHaveLength(2);
  const card = entries[0] ?? "";
  expect(card).toContain("a review");
  expect(card).toContain("src/a.ts:4");
  expect(card).toContain("a thread comment");
  expect(card.indexOf("a review")).toBeLessThan(card.indexOf("src/a.ts:4"));
  expect(card).toContain(`<details class="thread" open>`);
});

test("a thread whose review is not listed stays an entry of its own", async () => {
  const older = thread(null, { comments: [{ author: "dave", body: "a loose comment", bodyHTML: "<p>a loose comment</p>", createdAt: "2026-05-01T10:00:00Z", url: "https://x/u", path: "src/b.ts", line: 9, reviewId: null }] });
  const history = await historyOf(detail({ comments: [], reviews: [review()], reviewThreads: [thread("PRR_missing"), older] }));

  const entries = events(history);
  expect(entries).toHaveLength(3);
  expect(entries[0]).toContain("src/a.ts:4");
  expect(entries[0]).not.toContain("a review");
  expect(entries[1]).toContain("a review");
  expect(entries[2]).toContain("src/b.ts:9");
});

test("a review that only left threads renders, with no body of its own", async () => {
  const history = await historyOf(detail({ comments: [], reviews: [review({ body: "", bodyHTML: "" })], reviewThreads: [thread("PRR_1")] }));

  const entries = events(history);
  expect(entries).toHaveLength(1);
  const card = entries[0] ?? "";
  expect(card).toContain("carol");
  expect(card).toContain("src/a.ts:4");
  expect(card).not.toContain("empty");
});
