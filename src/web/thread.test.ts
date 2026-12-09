// The Agent Panel's server half on its own: the pure rules that decide which turn an Activity entry
// belongs to and how each entry renders. The rest of the panel is markup, and agent-panel.test.ts
// proves it through `parts`, the way the Item page reads it.

import { expect, test } from "bun:test";

import type { ActivityEntry, ActivityTool, Thread } from "../agent/index.ts";
import { activityLines, activityTurns, agentPanel } from "./thread.ts";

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

/** A Thread the test writes out in full: the turns, whatever ran between them, and the Activity. */
const threadOf = (thread: Pick<Thread, "messages" | "activity"> & Partial<Thread>): Thread => ({
  repo: "acme/widgets",
  number: 7,
  state: "idle",
  sessionId: "s1",
  handoff: null,
  question: null,
  error: null,
  ...thread,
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

  // The Activity is open, so all three must be on the page, each exactly once.
  expect(page).toContain('<div class="thread-activity" data-activity-key="thread:1000">');
  expect(timesShown(page, "cmd-a")).toBe(1);
  expect(timesShown(page, "file-b")).toBe(1);
  expect(timesShown(page, "file-self")).toBe(1);
});

/** A valid parent chain: each call nests under the one before it, and the first sits on top. */
const chain = (depth: number): ToolEntry[] =>
  Array.from({ length: depth }, (_, i) => ({
    ...call(`t${i}`, 1001 + i),
    target: `t${i}`,
    parent: i === 0 ? null : `t${i - 1}`,
  }));

/** How many calls the page shows, counted the way each call's markup begins. */
const callsOn = (page: string): number => page.split('class="thread-act-call"').length - 1;

/** A memo that counts the probes the ancestor walk makes: it asks once per ancestor step, so the count is the work. */
class CountedReached extends Map<string, boolean> {
  probes = 0;
  override get(key: string): boolean | undefined {
    this.probes += 1;
    return super.get(key);
  }
}

/** The ancestor walk's work on one chain, counted rather than timed: the panel's own walk, its memo handed in. */
const walkWork = (depth: number): number => {
  const reached = new CountedReached();
  activityLines(chain(depth), "thread:1000", reached);
  return reached.probes;
};

test("a deep parent chain renders every call, and its ancestor walk grows with the chain, not its square", () => {
  const page = rendered(chain(4000));

  expect(callsOn(page)).toBe(4000);
  expect(timesShown(page, "t3999")).toBe(1);

  // Walking each call's whole ancestor chain again makes four times the depth cost sixteen times the
  // work; a walk that keeps the answers it already found costs about four times. The bar sits between.
  const shallow = walkWork(1000);
  const deep = walkWork(4000);
  // Every call but the first asks the memo at least once, so a walk that stopped asking, or that asked
  // inside a fresh memo each time, is not read as cheap.
  expect(shallow).toBeGreaterThanOrEqual(999);
  expect(deep).toBeLessThan(6 * shallow);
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

test("a turn's reply scan stops at the next owner message, not past a Handoff after it", () => {
  // The first turn's run failed, so it has no reply of its own; a Handoff then opens no turn, and
  // the second turn's reply repeats only the second turn's text.
  const page = String(
    agentPanel({
      repo: "acme/widgets",
      number: 7,
      sessions: [],
      commands: [],
      thread: threadOf({
        messages: [
          { from: "owner", text: "First", at: 3000 },
          { from: "owner", text: "Second", at: 4000 },
          { from: "agent", text: "Shared text", at: 4500 },
        ],
        handoff: { state: "done", at: 3500, path: "handoff.md", error: null },
        activity: [
          { kind: "text", text: "Shared text", parent: null, at: 3100 },
          { kind: "text", text: "Shared text", parent: null, at: 4100 },
        ],
      }),
    }),
  );

  // The first turn has no reply, so its Activity keeps what it said.
  expect(page).toContain('data-activity-key="thread:3000"');
  // Only the second turn's text repeats its reply: the page says it twice, not once and not three times.
  expect(page.split("Shared text").length - 1).toBe(2);
});

test("a subagent's text entry stays nested when it repeats the reply", () => {
  const page = String(
    agentPanel({
      repo: "acme/widgets",
      number: 7,
      sessions: [],
      commands: [],
      thread: threadOf({
        messages: [
          { from: "owner", text: "Check", at: 2000 },
          { from: "agent", text: "All good.", at: 2100 },
        ],
        activity: [
          { kind: "tool", id: "sub-1", tool: "Task", target: "explore", edit: null, blocked: null, parent: null, at: 2050 },
          { kind: "text", text: "All good.", parent: "sub-1", at: 2075 },
        ],
      }),
    }),
  );

  // The nested text is what the subagent said, not the top-level reply, so it stays under its Task call.
  expect(page).toContain(
    '<li class="thread-act"><div class="thread-act-call"><code>Task</code><span class="thread-act-target" title="explore">explore</span></div><ul class="thread-activity-list"><li class="thread-act"><div class="md muted"><p>All good.</p></div></li></ul></li>',
  );
  expect(page.split("All good.").length - 1).toBe(2);
});
