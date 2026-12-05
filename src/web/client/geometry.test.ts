import { expect, test } from "bun:test";
import { stemPath, type StemEnd } from "./geometry.ts";

/** A node of `radius`, with a stem `half` wide where it meets the boundary: flared, or square. */
const end = (radius: number, half: number, flared = true): StemEnd => ({ radius, half, flared });

test("a stem runs from one node's boundary to the other's, flaring into both and closing behind them", () => {
  // Two nodes of radius 10, 100 apart, a 3px stem: each end flares 0.43 * 10 wide where it meets
  // the boundary and 0.36 * 10 long, and the path closes inside both nodes.
  expect(stemPath({ x: 0, y: 0 }, { x: 100, y: 0 }, end(10, 1.5), end(10, 1.5))).toBe(
    "M9 4.3 Q10.8 1.5 12.6 1.5 L87.4 1.5 Q89.2 1.5 91 4.3 L91 -4.3 Q89.2 -1.5 87.4 -1.5 L12.6 -1.5 Q10.8 -1.5 9 -4.3 Z",
  );
});

test("a stem follows the line between the nodes, not the axes", () => {
  // The same nodes turned a quarter turn: radius 6, so each corner sits 2.6 across and
  // sqrt(36 - 2.6^2) = 5.4 along the stem.
  expect(stemPath({ x: 0, y: 0 }, { x: 0, y: 40 }, end(6, 1), end(6, 1))).toBe(
    "M-2.6 5.4 Q-1 6.5 -1 7.6 L-1 32.4 Q-1 33.5 -2.6 34.6 L2.6 34.6 Q1 33.5 1 32.4 L1 7.6 Q1 6.5 2.6 5.4 Z",
  );
});

test("the two ends can be different widths, so the stem tapers toward one of them", () => {
  // A stem 1.8 half wide at the parent and 0.5 at the sub-issue, both ends square: the corners sit
  // 9.8 and 90 along the line, at the stem's own width, not out on a flare.
  expect(stemPath({ x: 0, y: 0 }, { x: 100, y: 0 }, end(10, 1.8, false), end(10, 0.5, false))).toBe(
    "M9.8 1.8 L90 0.5 L90 -0.5 L9.8 -1.8 Z",
  );
});

test("a square end whose width is the node's radius has no flare to draw", () => {
  // The legend's swatch: its line runs from one end to the other, so the corners sit on the ends.
  expect(stemPath({ x: 1, y: 8 }, { x: 33, y: 8 }, end(1.8, 1.8, false), end(0.45, 0.45, false))).toBe(
    "M1 9.8 L33 8.5 L33 7.6 L1 6.2 Z",
  );
});

test("coincident nodes have no stem", () => {
  expect(stemPath({ x: 5, y: 5 }, { x: 5, y: 5 }, end(6, 1.5), end(6, 1.5))).toBe("");
});
