import { expect, test } from "bun:test";
import { stemPath } from "./geometry.ts";

test("a stem runs from one node's boundary to the other's, flaring into both and closing behind them", () => {
  // Two nodes of radius 10, 100 apart, a 3px stem: each end flares 0.43 * 10 wide where it meets
  // the boundary and 0.36 * 10 long, and the path closes inside both nodes.
  expect(stemPath({ x: 0, y: 0 }, { x: 100, y: 0 }, 10, 10, 1.5)).toBe(
    "M9 4.3 Q10.8 1.5 12.6 1.5 L87.4 1.5 Q89.2 1.5 91 4.3 L91 -4.3 Q89.2 -1.5 87.4 -1.5 L12.6 -1.5 Q10.8 -1.5 9 -4.3 Z",
  );
});

test("a stem follows the line between the nodes, not the axes", () => {
  // The same nodes turned a quarter turn: radius 6, so each corner sits 2.6 across and
  // sqrt(36 - 2.6^2) = 5.4 along the stem.
  expect(stemPath({ x: 0, y: 0 }, { x: 0, y: 40 }, 6, 6, 1)).toBe(
    "M-2.6 5.4 Q-1 6.5 -1 7.6 L-1 32.4 Q-1 33.5 -2.6 34.6 L2.6 34.6 Q1 33.5 1 32.4 L1 7.6 Q1 6.5 2.6 5.4 Z",
  );
});

test("coincident nodes have no stem", () => {
  expect(stemPath({ x: 5, y: 5 }, { x: 5, y: 5 }, 6, 6, 1.5)).toBe("");
});
