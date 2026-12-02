import { expect, test } from "bun:test";
import { GRAPH_MAX_HEIGHT, graphSlot, type GraphData } from "./graph.ts";

const graphOf = (count: number): GraphData => {
  const nodes = Array.from({ length: count }, (_, index) => ({ id: `o/r#${index + 1}`, repo: "o/r", number: index + 1, kind: "PULL_REQUEST" as const, state: "OPEN" as const, title: "t" }));
  const edges = nodes.slice(1).map((node) => ({ source: nodes[0]!.id, target: node.id, closing: false }));
  return { focus: nodes[0]!.id, nodes, edges };
};

const heightOf = (count: number): number => Number(/--graph-h:(\d+)px/.exec(graphSlot(graphOf(count)))?.[1]);

test("graph height grows with node count and is capped", () => {
  expect(heightOf(2)).toBeGreaterThanOrEqual(160);
  expect(heightOf(2)).toBeLessThanOrEqual(200);
  expect(heightOf(2)).toBeLessThan(heightOf(20));
  expect(heightOf(3)).toBeLessThanOrEqual(200);
  expect(heightOf(20)).toBe(GRAPH_MAX_HEIGHT);
  expect(heightOf(200)).toBe(GRAPH_MAX_HEIGHT);
});
