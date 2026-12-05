// The Agent Panel's server half on its own: the one pure rule that decides which turn an Activity
// entry belongs to. The rest of the panel is markup, and agent-panel.test.ts proves it through
// `parts`, the way the Item page reads it.

import { expect, test } from "bun:test";

import type { ActivityEntry } from "../agent/index.ts";
import { activityTurns } from "./thread.ts";

/** One tool call at a moment, which is all the grouping reads. */
const call = (id: string, at: number): ActivityEntry => ({
  kind: "tool",
  id,
  tool: "Read",
  target: null,
  edit: null,
  blocked: null,
  parent: null,
  at,
});

test("an entry belongs to the latest turn start at or before it", () => {
  const turns = activityTurns([100, 200], [call("a", 100), call("b", 150), call("c", 200), call("d", 250)]);

  expect(turns).toEqual([
    { at: 100, entries: [call("a", 100), call("b", 150)] },
    { at: 200, entries: [call("c", 200), call("d", 250)] },
  ]);
});

test("an entry older than every turn start belongs to no turn", () => {
  expect(activityTurns([100], [call("a", 99), call("b", 100)])).toEqual([{ at: 100, entries: [call("b", 100)] }]);
});

test("a turn with nothing in it holds no entry, and a Thread with no turn holds nothing", () => {
  expect(activityTurns([100, 200, 300], [call("a", 250)])).toEqual([
    { at: 100, entries: [] },
    { at: 200, entries: [call("a", 250)] },
    { at: 300, entries: [] },
  ]);
  expect(activityTurns([], [call("a", 1)])).toEqual([]);
});
