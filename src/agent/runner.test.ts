import { afterEach, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The SDK is the one thing a test cannot run: the mocked `query` records the options each run
// handed it and plays the messages the test scripted, so what a run asks for and what it reports
// are both assertions, not guesses about them.
const sdkOptions: Array<Record<string, unknown>> = [];
// The messages one run plays before the result it always ends on; a test that scripts none gets it alone.
const scripts: Array<Array<Record<string, unknown>>> = [];
mock.module("@anthropic-ai/claude-agent-sdk", () => ({
  query: async function* ({ options }: { options: Record<string, unknown> }) {
    sdkOptions.push(options);
    for (const message of scripts.shift() ?? []) yield message;
    yield { type: "result", subtype: "success", is_error: false, result: "done", permission_denials: [] };
  },
}));

import { sdkRunner, type ActivityAction, type AgentQuestion } from "./runner.ts";

const scratch: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "forge-view-runner-"));
  scratch.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
  scripts.length = 0;
});

test("a turn lets every call through, whatever the tool would do", async () => {
  const asked: AgentQuestion[][] = [];
  const canUse = await canUseToolOf(async (questions) => {
    asked.push(questions);
    return {};
  });

  const calls: Array<[string, Record<string, unknown>]> = [
    ["Read", { file_path: "README.md" }],
    ["Bash", { command: "git push origin main" }],
    ["Write", { file_path: "/private/scratch/handoff.md" }],
    ["mcp__caveman__caveman_compress", { text: "x" }],
  ];
  for (const [tool, input] of calls) {
    expect(await canUse(tool, input)).toEqual({ behavior: "allow", updatedInput: input });
  }
  // Nothing was put to the owner: auto mode decides every call, and this runner repeats it.
  expect(asked).toHaveLength(0);
});

test("only the model's own questions reach the owner, and a run with no one to ask refuses them", async () => {
  const question = {
    question: "Which branch?",
    header: "Branch",
    multiSelect: false,
    options: [{ label: "main" }],
  };
  const asked: AgentQuestion[][] = [];
  const canUse = await canUseToolOf(async (questions) => {
    asked.push(questions);
    return { "Which branch?": "main" };
  });

  // The answers ride back on the call's input, and the run carries on with them.
  expect(await canUse("AskUserQuestion", { questions: [question] })).toEqual({
    behavior: "allow",
    updatedInput: { questions: [question], answers: { "Which branch?": "main" } },
  });
  expect(asked).toEqual([[question]]);

  const noOne = await canUseToolOf(undefined);
  expect(await noOne("AskUserQuestion", { questions: [question] })).toMatchObject({ behavior: "deny" });
});

test("every turn hands the SDK plain auto mode, with no ask rule and no tool withheld", async () => {
  sdkOptions.length = 0;
  const ask = async () => ({});
  for await (const _ of sdkRunner.run("hello", { cwd: tempDir(), ask })) {
    // The options, not the events, are what this test reads.
  }
  for await (const _ of sdkRunner.run("/handoff", { cwd: tempDir(), ask })) {
    // As above.
  }
  for await (const _ of sdkRunner.run("/update-pr-body", { cwd: tempDir() })) {
    // As above.
  }

  expect(sdkOptions).toHaveLength(3);
  for (const options of sdkOptions) {
    expect(options["permissionMode"]).toBe("auto");
    expect(options["settings"]).toBeUndefined();
    expect(options["disallowedTools"]).toBeUndefined();
  }
});

test("a run's own signal drives the SDK's abort controller, so a stop reaches the stream", async () => {
  sdkOptions.length = 0;
  const owner = new AbortController();
  for await (const _ of sdkRunner.run("hello", { cwd: tempDir(), signal: owner.signal })) {
    // The options, not the events, are what this test reads.
  }
  const controller = sdkOptions[0]?.["abortController"];
  if (!(controller instanceof AbortController)) throw new Error("the run handed the SDK no abort controller");
  expect(controller.signal.aborted).toBe(false);

  owner.abort();

  // One stop, at the seam: the record's signal aborts the SDK's own controller.
  expect(controller.signal.aborted).toBe(true);
});

test("a turn's Activity is the text it wrote between its calls, and what each call worked on", async () => {
  const entries = await activityOf([
    {
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        content: [
          { type: "text", text: "Looking at the widget." },
          // Empty text is not Activity.
          { type: "text", text: "" },
          { type: "tool_use", id: "b1", name: "Bash", input: { command: "bun test\n  --watch" } },
          { type: "tool_use", id: "r1", name: "Read", input: { file_path: "src/widget.ts" } },
          {
            type: "tool_use",
            id: "e1",
            name: "Edit",
            input: { file_path: "src/widget.ts", old_string: "a", new_string: "b" },
          },
          {
            type: "tool_use",
            id: "m1",
            name: "MultiEdit",
            input: {
              file_path: "src/widget.ts",
              edits: [
                { old_string: "c", new_string: "d" },
                { old_string: "e", new_string: "f" },
              ],
            },
          },
          { type: "tool_use", id: "w1", name: "Write", input: { file_path: "/tmp/handoff.md", content: "# Handoff" } },
          // A call whose input names nothing is still a call, with nothing to name.
          { type: "tool_use", id: "x1", name: "Bash", input: null },
          // An editing call whose input is malformed has no edit to show.
          { type: "tool_use", id: "x2", name: "Edit", input: { file_path: "src/widget.ts", old_string: 3 } },
        ],
      },
    },
  ]);

  expect(entries).toEqual([
    { kind: "text", text: "Looking at the widget.", parent: null },
    { kind: "tool", id: "b1", tool: "Bash", target: "bun test --watch", edit: null, blocked: null, parent: null },
    { kind: "tool", id: "r1", tool: "Read", target: "src/widget.ts", edit: null, blocked: null, parent: null },
    {
      kind: "tool",
      id: "e1",
      tool: "Edit",
      target: "src/widget.ts",
      edit: { path: "src/widget.ts", hunks: [{ before: "a", after: "b" }] },
      blocked: null,
      parent: null,
    },
    {
      kind: "tool",
      id: "m1",
      tool: "MultiEdit",
      target: "src/widget.ts",
      edit: {
        path: "src/widget.ts",
        hunks: [
          { before: "c", after: "d" },
          { before: "e", after: "f" },
        ],
      },
      blocked: null,
      parent: null,
    },
    {
      kind: "tool",
      id: "w1",
      tool: "Write",
      target: "/tmp/handoff.md",
      edit: { path: "/tmp/handoff.md", hunks: [{ before: null, after: "# Handoff" }] },
      blocked: null,
      parent: null,
    },
    { kind: "tool", id: "x1", tool: "Bash", target: null, edit: null, blocked: null, parent: null },
    { kind: "tool", id: "x2", tool: "Edit", target: "src/widget.ts", edit: null, blocked: null, parent: null },
  ]);
});

test("a subagent's text and calls nest under the call that started it", async () => {
  const entries = await activityOf([
    {
      type: "assistant",
      parent_tool_use_id: "t1",
      message: {
        content: [
          { type: "text", text: "Reading the file." },
          { type: "tool_use", id: "w1", name: "Write", input: { file_path: "/tmp/handoff.md", content: "# Handoff" } },
        ],
      },
    },
  ]);

  expect(entries).toEqual([
    { kind: "text", text: "Reading the file.", parent: "t1" },
    {
      kind: "tool",
      id: "w1",
      tool: "Write",
      target: "/tmp/handoff.md",
      edit: { path: "/tmp/handoff.md", hunks: [{ before: null, after: "# Handoff" }] },
      blocked: null,
      parent: "t1",
    },
  ]);
});

test("an assistant message shaped without its content is no Activity, and never fails the run", async () => {
  const entries = await activityOf([
    { type: "assistant", parent_tool_use_id: null, message: {} },
    { type: "assistant", parent_tool_use_id: null, message: { content: null } },
    { type: "assistant", parent_tool_use_id: null, message: { content: "Looking at the widget." } },
  ]);

  expect(entries).toEqual([]);
});

test("an assistant message with a malformed element keeps its other Activity, and never fails the run", async () => {
  const entries = await activityOf([
    {
      type: "assistant",
      parent_tool_use_id: null,
      message: {
        content: [
          null,
          42,
          "Looking at the widget.",
          // A text block the SDK shaped without its text says nothing to show.
          { type: "text" },
          { type: "text", text: 7 },
          { type: "text", text: "" },
          { type: "tool_use", id: "b1", name: "Bash", input: null },
        ],
      },
    },
  ]);

  expect(entries).toEqual([
    { kind: "tool", id: "b1", tool: "Bash", target: null, edit: null, blocked: null, parent: null },
  ]);
});

test("a refused call reports why it was refused, wherever the stream says it", async () => {
  scripts.push([
    {
      type: "system",
      subtype: "permission_denied",
      tool_use_id: "b1",
      tool_name: "Bash",
      decision_reason: "the classifier refused a push",
    },
  ]);
  const events = await runEvents();

  // One refusal, said once: the run no longer keeps a second copy of it beside the call it refused.
  expect(events.map((event) => (event as { type: string }).type)).toEqual(["blocked", "result"]);
  expect(events).toContainEqual({ type: "blocked", id: "b1", tool: "Bash", message: "the classifier refused a push" });

  // The result lists a refusal with its input but no reason of its own: it still says one.
  scripts.push([
    {
      type: "result",
      subtype: "success",
      is_error: false,
      result: "done",
      permission_denials: [{ tool_use_id: "w1", tool_name: "Write", tool_input: { file_path: "src/widget.ts" } }],
    },
  ]);
  const denied = await runEvents();
  expect(denied).toContainEqual({ type: "blocked", id: "w1", tool: "Write", message: "auto mode refused this call" });
});

/** The Activity one run reports, in order, for the messages the test scripts. */
const activityOf = async (messages: Array<Record<string, unknown>>): Promise<ActivityAction[]> => {
  scripts.push(messages);
  const entries: ActivityAction[] = [];
  for await (const event of sdkRunner.run("hello", { cwd: tempDir() })) {
    if (event.type === "activity") entries.push(event.entry);
  }
  return entries;
};

/** Every event one run reports, for the messages the test scripts. */
const runEvents = async (): Promise<unknown[]> => {
  const events: unknown[] = [];
  for await (const event of sdkRunner.run("hello", { cwd: tempDir() })) events.push(event);
  return events;
};

/** The callback one run hands the SDK, so its answers are the assertion, not a guess about them. */
const canUseToolOf = async (
  ask: ((questions: AgentQuestion[]) => Promise<Record<string, string>>) | undefined,
): Promise<(tool: string, input: Record<string, unknown>) => Promise<Record<string, unknown>>> => {
  sdkOptions.length = 0;
  const options = ask === undefined ? { cwd: tempDir() } : { cwd: tempDir(), ask };
  for await (const _ of sdkRunner.run("hello", options)) {
    // The callback, not the events, is what these tests read.
  }
  const canUse = sdkOptions[0]?.["canUseTool"];
  if (typeof canUse !== "function") throw new Error("the run handed the SDK no canUseTool");
  return canUse as (tool: string, input: Record<string, unknown>) => Promise<Record<string, unknown>>;
};
