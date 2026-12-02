import { expect, test } from "bun:test";

import { arrowTip } from "./geometry.ts";

test("the arrow tip sits on the target's edge, on the line from the source", () => {
  expect(arrowTip({ x: 0, y: 0 }, { x: 10, y: 0 }, 4)).toEqual({ x: 6, y: 0 });
  const tip = arrowTip({ x: 0, y: 0 }, { x: 3, y: 4 }, 2.5);
  expect(tip.x).toBeCloseTo(1.5);
  expect(tip.y).toBeCloseTo(2);
});

test("coincident nodes do not produce NaN", () => {
  expect(arrowTip({ x: 5, y: 5 }, { x: 5, y: 5 }, 8)).toEqual({ x: 5, y: 5 });
});
