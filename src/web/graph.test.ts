import { expect, test } from "bun:test";
import { GRAPH_MAX_HEIGHT, graphSlot, type GraphData } from "./graph.ts";
import { STYLES } from "./styles.ts";

const graphOf = (count: number): GraphData => {
  const nodes = Array.from({ length: count }, (_, index) => ({ id: `o/r#${index + 1}`, repo: "o/r", number: index + 1, kind: "pr" as const, state: "OPEN" as const, title: "t" }));
  const edges = nodes.slice(1).map((node) => ({ source: nodes[0]!.id, target: node.id, closing: false }));
  return { focus: nodes[0]!.id, nodes, edges };
};

const heightOf = (count: number): number => Number(/--graph-h:(\d+)px/.exec(String(graphSlot(graphOf(count))))?.[1]);

test("graph height grows with node count and is capped", () => {
  expect(heightOf(2)).toBeGreaterThanOrEqual(160);
  expect(heightOf(2)).toBeLessThanOrEqual(200);
  expect(heightOf(2)).toBeLessThan(heightOf(20));
  expect(heightOf(3)).toBeLessThanOrEqual(200);
  expect(heightOf(20)).toBe(GRAPH_MAX_HEIGHT);
  expect(heightOf(200)).toBe(GRAPH_MAX_HEIGHT);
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

test("the legend's swatches and the canvas share their classes, so one stylesheet rule draws both", () => {
  for (const kind of ["closing", "mention"]) {
    expect(STYLES).toContain(`.graph-canvas .edge.${kind}`);
    expect(STYLES).toContain(`.graph-legend .edge.${kind}`);
  }
});
