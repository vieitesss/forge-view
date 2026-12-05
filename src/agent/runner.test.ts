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

import { sdkRunner, type AgentQuestion } from "./runner.ts";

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
  for await (const _ of sdkRunner.run("/handoff", { cwd: tempDir(), ask, handoff: true })) {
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

test("a Handoff turn's Write names the document its line shows, and another turn's does not", async () => {
  const document = join(tmpdir(), "handoff-forge-view.md");
  // Auto mode no longer routes a `Write` to this runner, so the path comes from the stream instead.
  const write = {
    type: "assistant",
    message: { content: [{ type: "tool_use", name: "Write", input: { file_path: document } }] },
  };

  scripts.push([write]);
  const handoffPaths: string[] = [];
  for await (const event of sdkRunner.run("/handoff", { cwd: tempDir(), handoff: true })) {
    if (event.type === "wrote") handoffPaths.push(event.path);
  }
  expect(handoffPaths).toEqual([document]);

  scripts.push([write]);
  const threadPaths: string[] = [];
  for await (const event of sdkRunner.run("hello", { cwd: tempDir() })) {
    if (event.type === "wrote") threadPaths.push(event.path);
  }
  expect(threadPaths).toEqual([]);
});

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
