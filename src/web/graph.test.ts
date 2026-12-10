import { expect, test } from "bun:test";
import { fakeClock } from "../fake-clock.ts";
import type { Link, ListedPR, RepoItems } from "../github/index.ts";
import { openStore } from "../store/index.ts";
import { fittedHeight, GRAPH_MAX_HEIGHT, graphData, graphSlot, type GraphData } from "./graph.ts";
import { STYLES } from "./styles.ts";

const graphOf = (count: number): GraphData => {
  const nodes = Array.from({ length: count }, (_, index) => ({ id: `o/r#${index + 1}`, repo: "o/r", number: index + 1, kind: "pr" as const, state: "OPEN" as const, title: "t" }));
  const edges = nodes.slice(1).map((node) => ({ source: nodes[0]!.id, target: node.id, kind: "mention" as const }));
  return { focus: nodes[0]!.id, nodes, edges };
};

/** A cached PR: the listing row the store reads back, with the Links its body has. */
const linkedPr = (repo: string, number: number, links: Link[] = []): ListedPR => ({
  repo,
  number,
  kind: "pr",
  title: `PR ${number}`,
  state: "OPEN",
  author: "owner",
  url: `https://github.com/${repo}/pull/${number}`,
  updatedAt: "2026-05-01T09:00:00Z",
  body: "",
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  links,
  checks: null,
  reviewDecision: null,
  copilot: { verdict: null, pending: false },
  inFlight: false,
});

const repoListing = (repo: string, openPRs: ListedPR[]): RepoItems => ({
  repo,
  url: `https://github.com/${repo}`,
  openPRs,
  openIssues: [],
  closedPRsLast30Days: [],
  closedLast30Days: [],
});

/** The graph of `focus` with every Item cached, so nothing is fetched from GitHub. */
const relationGraph = async (focus: ListedPR, others: ListedPR[] = []): Promise<GraphData> => {
  const store = openStore(":memory:", fakeClock());
  try {
    const byRepo = new Map<string, ListedPR[]>();
    for (const item of [focus, ...others]) byRepo.set(item.repo, [...(byRepo.get(item.repo) ?? []), item]);
    for (const [repo, items] of byRepo) {
      store.track(repo);
      await store.putRepo(repo, repoListing(repo, items));
    }
    return graphData(store, focus);
  } finally {
    store.close();
  }
};

const heightOf = (count: number): number => Number(/--graph-h:(\d+)px/.exec(String(graphSlot(graphOf(count))))?.[1]);

test("the graph height estimates the settled layout and is capped", () => {
  // Measured from the simulation's settled spreads: 2 nodes fill ~70px of canvas, 20 ~215, 60 ~305.
  expect(heightOf(2)).toBeGreaterThanOrEqual(60);
  expect(heightOf(2)).toBeLessThanOrEqual(90);
  expect(heightOf(20)).toBeGreaterThanOrEqual(180);
  expect(heightOf(20)).toBeLessThanOrEqual(240);
  expect(heightOf(2)).toBeLessThan(heightOf(20));
  expect(heightOf(20)).toBeLessThan(heightOf(60));
  expect(heightOf(400)).toBe(GRAPH_MAX_HEIGHT);
});

test("the fitted height spans the topmost fill to the lowest label, plus a margin", () => {
  // Two nodes 50px apart, the lower one the hub; a label hangs 16px under its node's fill.
  const laid = [{ y: 100, radius: 6 }, { y: 150, radius: 9 }];
  expect(fittedHeight(laid, { top: 30, bottom: 8 })).toBe(119);
  expect(fittedHeight([...laid].reverse(), { top: 30, bottom: 8 })).toBe(119);
});

test("each theme gives the edges its own grey, lighter than the hub's ink, so the hub stands out", () => {
  // The focus Item is the darkest thing in the graph: no edge may borrow its ink.
  const [light = "", dark = ""] = STYLES.split("@media (prefers-color-scheme: dark)");
  const tokensIn = (theme: string): Map<string, string> =>
    new Map([...theme.matchAll(/--([\w-]+): (#[0-9a-f]{6})/g)].map((match) => [match[1]!, match[2]!]));
  for (const theme of [light, dark]) {
    const tokens = tokensIn(theme);
    expect(tokens.get("edge")).toBeDefined();
    expect(tokens.get("edge")).not.toBe(tokens.get("ink"));
    expect(tokens.get("edge")).not.toBe(tokens.get("bg"));
  }
  expect(tokensIn(light).get("edge")).not.toBe(tokensIn(dark).get("edge")); // one per theme: it must read on both backgrounds
});

const FOCUS = "acme/app#1";
const OTHER = "acme/app#2";

// The Relation Graph draws one edge per pair of Items: a close is the same relation whichever
// Item's body states it, so it must never appear next to a mention of the same Item.

for (const [name, focusLinks, otherLinks, edge] of [
  [
    "the focus mentions an Item that closes it: one closing edge, pointing at the focus",
    [{ repo: "acme/app", number: 2, kind: "mention" }],
    [{ repo: "acme/app", number: 1, kind: "closing" }],
    { source: OTHER, target: FOCUS, kind: "closing" },
  ],
  [
    "the focus closes an Item that mentions it: one closing edge, leaving the focus",
    [{ repo: "acme/app", number: 2, kind: "closing" }],
    [{ repo: "acme/app", number: 1, kind: "mention" }],
    { source: FOCUS, target: OTHER, kind: "closing" },
  ],
  [
    "two Items mention each other: one mention edge",
    [{ repo: "acme/app", number: 2, kind: "mention" }],
    [{ repo: "acme/app", number: 1, kind: "mention" }],
    { source: FOCUS, target: OTHER, kind: "mention" },
  ],
  [
    "two Items close each other: one closing edge, the focus's own Link",
    [{ repo: "acme/app", number: 2, kind: "closing" }],
    [{ repo: "acme/app", number: 1, kind: "closing" }],
    { source: FOCUS, target: OTHER, kind: "closing" },
  ],
  [
    "the focus is the parent and records its sub-issue: one sub-issue edge, parent first",
    [{ repo: "acme/app", number: 2, kind: "sub-issue" }],
    [],
    { source: FOCUS, target: OTHER, kind: "sub-issue" },
  ],
  [
    "the focus is the sub-issue and records its parent: the same edge, the other way round",
    [{ repo: "acme/app", number: 2, kind: "parent" }],
    [],
    { source: OTHER, target: FOCUS, kind: "sub-issue" },
  ],
  [
    "both sides record the sub-issue relation: still one edge, parent first",
    [{ repo: "acme/app", number: 2, kind: "sub-issue" }],
    [{ repo: "acme/app", number: 1, kind: "parent" }],
    { source: FOCUS, target: OTHER, kind: "sub-issue" },
  ],
  [
    "the sub-issue records the relation and its parent does not: one edge pointing at the sub-issue",
    [{ repo: "acme/app", number: 2, kind: "parent" }],
    [{ repo: "acme/app", number: 1, kind: "mention" }],
    { source: OTHER, target: FOCUS, kind: "sub-issue" },
  ],
  [
    "a Closing Link beats the sub-issue relation the other side records",
    [{ repo: "acme/app", number: 2, kind: "closing" }],
    [{ repo: "acme/app", number: 1, kind: "parent" }],
    { source: FOCUS, target: OTHER, kind: "closing" },
  ],
] as const) {
  test(name, async () => {
    const graph = await relationGraph(linkedPr("acme/app", 1, [...focusLinks]), [linkedPr("acme/app", 2, [...otherLinks])]);
    expect(graph.edges).toEqual([edge]);
  });
}

// The pair rule holds across repositories too: the node id folds the repository name, so the same
// number in another repository is another Item, never a second node for this one.

test("a pair in two repositories: one node per Item and one closing edge between them", async () => {
  const graph = await relationGraph(linkedPr("acme/app", 1, [{ repo: "acme/lib", number: 1, kind: "mention" }]), [
    linkedPr("acme/lib", 1, [{ repo: "acme/app", number: 1, kind: "closing" }]),
  ]);
  expect(graph.nodes.map((node) => node.id)).toEqual([FOCUS, "acme/lib#1"]);
  expect(graph.edges).toEqual([{ source: "acme/lib#1", target: FOCUS, kind: "closing" }]);
});

test("the same cross-repository pair written in mixed case: still one node per Item and one edge", async () => {
  const graph = await relationGraph(linkedPr("acme/app", 1, [{ repo: "Acme/Lib", number: 1, kind: "mention" }]), [
    linkedPr("acme/lib", 1, [{ repo: "ACME/App", number: 1, kind: "closing" }]),
  ]);
  expect(graph.nodes.map((node) => node.id)).toEqual([FOCUS, "acme/lib#1"]);
  expect(graph.edges).toEqual([{ source: "acme/lib#1", target: FOCUS, kind: "closing" }]);
});

test("the legend's swatches and the canvas share their classes, so one stylesheet rule draws both", () => {
  for (const kind of ["closing", "sub-issue", "mention"]) {
    expect(STYLES).toContain(`.graph-canvas .edge.${kind}`);
    expect(STYLES).toContain(`.graph-legend .edge.${kind}`);
  }
});

test("the legend's sub-issue swatch is the hollow taper the canvas draws", () => {
  // Half 1.8 wide at the parent's end and 0.45 at the sub-issue's, the same geometry as the edge.
  expect(String(graphSlot(graphOf(2)))).toContain('<path class="edge sub-issue" d="M1 9.8 L33 8.5 L33 7.6 L1 6.2 Z"/>');
  // Hollow: the stylesheet strokes the outline and fills nothing, on either theme's --edge.
  expect(STYLES).toContain(".graph-canvas .edge.sub-issue, .graph-legend .edge.sub-issue { fill: none; stroke-width: .9; }");
});
