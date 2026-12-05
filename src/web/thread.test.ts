// The Agent Panel's server half on its own: the pure rules that decide which turn an Activity entry
// belongs to and how each entry renders. The rest of the panel is markup, and agent-panel.test.ts
// proves it through `parts`, the way the Item page reads it.

import { expect, test } from "bun:test";

import type { ActivityEntry, ActivityTool, Thread } from "../agent/index.ts";
import { activityTurns, agentPanel } from "./thread.ts";

/** One tool call as a record keeps it: the call the stream reported, and the moment it happened. */
type ToolEntry = ActivityTool & { at: number };

/** One tool call at a moment, which is all the grouping reads. */
const call = (id: string, at: number): ToolEntry => ({
  kind: "tool",
  id,
  tool: "Read",
  target: null,
  edit: null,
  blocked: null,
  parent: null,
  at,
});

/** One tool call under a parent, and what it worked on: all the cycle rule reads. */
const callUnder = (id: string, at: number, target: string, parent: string): ToolEntry => ({
  ...call(id, at),
  target,
  parent,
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

/** A Thread holding one turn: the owner asked at 1000, and the Activity is what its run did. */
const threadHolding = (activity: ActivityEntry[]): Thread => ({
  repo: "acme/widgets",
  number: 7,
  state: "idle",
  sessionId: "s1",
  messages: [{ from: "owner", text: "hi", at: 1000 }],
  activity,
  handoff: null,
  question: null,
  error: null,
});

/** One Activity entry rendered in the panel: what the turn's fold would read. */
const rendered = (activity: ActivityEntry[]): string =>
  String(agentPanel({ repo: "acme/widgets", number: 7, sessions: [], commands: [], thread: threadHolding(activity) }));

/** How many times the panel shows one call, counted by the tooltip its target carries. */
const timesShown = (page: string, target: string): number => page.split(`title="${target}"`).length - 1;

test("calls whose parents form a cycle render once each, on top, instead of vanishing", () => {
  const page = rendered([
    callUnder("a", 1001, "cmd-a", "b"),
    callUnder("b", 1002, "file-b", "a"),
    callUnder("s", 1003, "file-self", "s"),
  ]);

  // The summary counts three calls, so all three must be on the page, each exactly once.
  expect(page).toContain("3 tool calls");
  expect(timesShown(page, "cmd-a")).toBe(1);
  expect(timesShown(page, "file-b")).toBe(1);
  expect(timesShown(page, "file-self")).toBe(1);
});

test("a CRLF file's diff rows carry no trailing carriage return", () => {
  const page = rendered([
    {
      kind: "tool",
      id: "w",
      tool: "Write",
      target: "src/a.ts",
      edit: { path: "src/a.ts", hunks: [{ before: "one\r\ntwo", after: "one\r\nthree" }] },
      blocked: null,
      parent: null,
      at: 1001,
    },
  ]);

  expect(page).toContain("Diff");
  expect(page).not.toContain("\r");
});
