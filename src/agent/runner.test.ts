import { afterEach, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The SDK is the one thing a test cannot run: the mocked `query` records the options each run
// handed it, so what a Handoff turn asks the SDK for is the assertion, not a guess about it.
const sdkOptions: Array<Record<string, unknown>> = [];
mock.module("@anthropic-ai/claude-agent-sdk", () => ({
  query: async function* ({ options }: { options: Record<string, unknown> }) {
    sdkOptions.push(options);
    yield { type: "result", subtype: "success", is_error: false, result: "done", permission_denials: [] };
  },
}));

import { isReadCommand, sdkRunner, writeDecision, type AgentQuestion } from "./runner.ts";

// The guard reads the real filesystem: a link out of the temp directory is only refused if the
// check follows it, so each test below makes the directory it names.
const scratch: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "forge-view-runner-"));
  scratch.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("a Handoff turn approves the document its skill writes in the temp directory", () => {
  const document = join(tmpdir(), "handoff-forge-view.md");
  const nested = join(tempDir(), "handoff.md");

  expect(writeDecision(true, { file_path: document })).toEqual({ behavior: "allow", path: document });
  expect(writeDecision(true, { file_path: nested })).toEqual({ behavior: "allow", path: nested });
});

test("a Handoff turn refuses every write that would land outside the temp directory", () => {
  // A plain path elsewhere, a `..` out of the temp directory, and a link inside it that leads out.
  const link = join(tempDir(), "out");
  symlinkSync(process.cwd(), link);

  expect(writeDecision(true, { file_path: join(process.cwd(), "handoff.md") })).toMatchObject({ behavior: "deny" });
  expect(writeDecision(true, { file_path: join(tmpdir(), "..", "handoff-escape.md") })).toMatchObject({ behavior: "deny" });
  expect(writeDecision(true, { file_path: join(link, "handoff.md") })).toMatchObject({ behavior: "deny" });
  // The temp directory itself is not a document, and a path with no file to name is nothing.
  expect(writeDecision(true, { file_path: tmpdir() })).toMatchObject({ behavior: "deny" });
  expect(writeDecision(true, {})).toMatchObject({ behavior: "deny" });
});

test("every other turn writes nothing, whatever path it names", () => {
  expect(writeDecision(false, { file_path: join(tmpdir(), "handoff.md") })).toMatchObject({ behavior: "deny" });
});

test("a Handoff turn refuses a link that leads to a file that is not there", () => {
  // The link is inside the temp directory, so its own path says nothing about where a write lands:
  // the file it names does not exist, and its target is outside the temp directory.
  const link = join(tempDir(), "dangling.md");
  symlinkSync(join(process.cwd(), "handoff-not-there.md"), link);

  expect(writeDecision(true, { file_path: link })).toMatchObject({ behavior: "deny" });
});

test("a read command runs freely, and anything that could change something does not", () => {
  for (const command of [
    "git status --porcelain",
    "git log --oneline -5",
    "git diff HEAD -- src",
    "git show HEAD:README.md",
    "git rev-parse --abbrev-ref HEAD",
    "git ls-files",
    "git blame src/agent/runner.ts",
    "gh pr view 12",
    "gh pr list",
    "gh pr diff 12",
    "gh pr checks 12",
    "gh issue view 3",
    "gh issue list",
    "gh repo view",
    "gh run view 9",
    "gh run list",
    "ls -la",
    "cat package.json",
    "head -20 README.md",
    "tail -5 .sandbox/server.log",
    "wc -l src/agent/runner.ts",
    "grep -n ask src/agent/runner.ts",
    "rg canUseTool src",
    "pwd",
    // `echo` prints its arguments and writes nothing, so a label it prints is a read too.
    "echo ---",
    "cat a; echo ---; cat b",
  ]) {
    expect(isReadCommand(command)).toBe(true);
  }
  // The owner's PreToolUse hook rewrites the command before the callback sees it, so one wrapper is
  // stripped: what is left is the read the model asked for.
  expect(isReadCommand("'/Users/owner/bin/caveman' shrink -- git status --porcelain")).toBe(true);
  expect(isReadCommand("'/Users/x/.claude/caveman' shrink -- git status --porcelain")).toBe(true);

  for (const command of [
    "git commit -m x",
    "git branch feature",
    "git status; rm -rf x",
    "cat a > b",
    "git diff --output=x",
    "rg --pre sh x",
    "echo $(whoami)",
    // What `echo` prints is still a substitution when the shell expands it, and a redirect writes.
    'echo "$HOME"',
    "echo x > f",
    "git status\nrm -rf x",
    "find . -delete",
    "gh pr merge 12",
    "",
    // The wrapper is stripped only in its two literal forms, so metacharacters that brace it are
    // seen by the shell-syntax check instead of being hidden with it.
    "echo;touch;/caveman shrink -- git status",
    "$(touch${IFS}/tmp/pwn)/caveman shrink -- git status",
    '"$(touch /tmp/pwn)/caveman" shrink -- git status',
    '"`touch /tmp/pwn`/caveman" shrink -- git status',
    // The shell strips quotes, so a quoted flag reaches the program as a real one.
    "git diff '--output=/tmp/pwn'",
    'git diff "--output=/tmp/pwn"',
    "rg '--pre=sh' foo",
    'rg "--pre" sh foo',
    // A glob can expand to a file named like a flag.
    "git diff *",
    "cat {a,b}",
    // `git grep -O` opens matched files in a program it runs.
    "git grep -O sh foo",
    "git grep --open-files-in-pager=sh foo",
    // A flag that blocks forever, opens a browser, or runs a program is not a read.
    "tail -f /tmp/log",
    "tail -F /tmp/log",
    "tail --follow /tmp/log",
    "gh pr view 12 --web",
    "gh pr view 12 -w",
    "gh repo view --web",
    "gh pr checks 12 --watch",
    "git diff --ext-diff",
    "git show --textconv HEAD",
  ]) {
    expect(isReadCommand(command)).toBe(false);
  }
});

test("a chain of reads runs freely, and a chain with any other command does not", () => {
  // The command the owner was asked about: a `cd`, a `git fetch` and three reads, chained and piped.
  expect(
    isReadCommand(
      "cd ~/work/firestartr-pro/firestartr && git fetch -q origin main 2>&1 | tail -1; git log --oneline -3; " +
        "git diff --stat origin/main...HEAD -- packages/fs-forge-cli/src ':!*/commands/create/*' | tail -20; " +
        "ls packages/fs-forge-cli/src packages/fs-forge-cli/src/commands/create | head -40",
    ),
  ).toBe(true);
  for (const command of [
    "git status && git log -1",
    "git log | head -5",
    "ls a; ls b",
    "cd src && ls",
    "git fetch -q origin main 2>&1 | tail -1",
    // `fetch` also writes tags, which still leaves every local branch where it was.
    "git fetch --tags origin",
  ]) {
    expect(isReadCommand(command)).toBe(true);
  }
  for (const command of [
    // One segment that changes something makes the whole chain a change.
    "ls && rm x",
    "git log | sh",
    "cat a | tee b",
    // A redirect other than the three that write nothing, and a substitution inside a chain.
    "ls > out",
    // A redirect is a whole token: text glued to it makes a file name, so it is no redirect.
    "ls >/dev/null.txt",
    "ls 2>/dev/nullfoo",
    "ls 2>&1x",
    "ls >/dev/null/x",
    "cd $(pwd)",
    "ls *",
    // `fetch` runs a program or reads a config when it is told to. git accepts an abbreviated long
    // option, so only the flags `fetch` may carry are allowed and every other flag is refused.
    "git fetch --upload-pack=x origin",
    "git fetch --upload-pa=x origin",
    "git fetch --ex=x origin",
    // A refspec with a `:` writes a local ref, which a `fetch` that only reads must not do.
    "git fetch origin main:refs/heads/x",
    "git fetch origin +a:b",
    // A short `gh` cluster carries `--web` just as the long flag does.
    "gh pr view -cw 3",
    // A quoted `$` is still a substitution; only a single quote makes text literal.
    'ls \'a\' "$HOME"',
  ]) {
    expect(isReadCommand(command)).toBe(false);
  }
});

test("a Thread turn lets a read tool through and confirms everything else", async () => {
  const asked: AgentQuestion[][] = [];
  const askedOnce = async (questions: AgentQuestion[]) => {
    asked.push(questions);
    const question = questions[0]?.question ?? "";
    return { [question]: "Allow" };
  };
  const canUse = await canUseToolOf(askedOnce);

  expect(await canUse("Read", { file_path: "README.md" })).toEqual({
    behavior: "allow",
    updatedInput: { file_path: "README.md" },
  });
  expect(asked).toHaveLength(0);

  expect(await canUse("Bash", { command: "git push origin main" })).toEqual({
    behavior: "allow",
    updatedInput: { command: "git push origin main" },
  });
  // The confirmation the owner sees is the command itself, with two ways to answer it.
  expect(asked[0]).toEqual([
    {
      header: "Allow?",
      question: "git push origin main",
      multiSelect: false,
      options: [{ label: "Allow" }, { label: "Deny" }],
    },
  ]);

  // A tool the read list does not name is confirmed by name and input, an MCP tool included.
  expect(await canUse("mcp__caveman__caveman_compress", { text: "x" })).toMatchObject({ behavior: "allow" });
  expect(asked[1]?.[0]?.question).toBe('mcp__caveman__caveman_compress {"text":"x"}');
});

test("the owner's deny stops the command, and a second confirmation is not left waiting", async () => {
  const canUse = await canUseToolOf(async (questions) => ({
    [questions[0]?.question ?? ""]: "Deny",
  }));
  const denied = await canUse("Bash", { command: "git push origin main" });
  expect(denied).toMatchObject({ behavior: "deny" });
  expect(denied).toHaveProperty("message", expect.stringContaining("owner denied"));

  // threads.ts answers a question a parallel tool asked while one is open with no answer at all.
  const busy = await canUseToolOf(async () => ({}));
  const unanswered = await busy("Bash", { command: "git push origin main" });
  expect(unanswered).toMatchObject({ behavior: "deny" });
  expect(unanswered).toHaveProperty("message", expect.stringContaining("Another confirmation is open"));
});

test("a run with no one to ask keeps auto mode's decision", async () => {
  const canUse = await canUseToolOf(undefined);
  expect(await canUse("Bash", { command: "git push origin main" })).toMatchObject({ behavior: "allow" });
});

test("a Thread turn puts every tool to the owner and offers no edit, and an Agent Session's run asks nothing", async () => {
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

  const [thread, handoff, session] = sdkOptions;
  // A Thread turn may read freely and change nothing without the owner: the ask rule puts every
  // tool call to `canUseTool`, and the edits are shut so the model is never offered one.
  expect(thread?.settings).toEqual({ permissions: { ask: ["*"] } });
  expect(thread?.disallowedTools).toEqual(["Edit", "MultiEdit", "NotebookEdit", "Write"]);
  // A Handoff turn writes its one document, so `Write` stays on offer for its guard to decide.
  expect(handoff?.settings).toEqual({ permissions: { ask: ["*"] } });
  expect(handoff?.disallowedTools).toEqual(["Edit", "MultiEdit", "NotebookEdit"]);
  // The Agent Session's own runs keep today's options: auto mode decides them, nothing is asked.
  expect(session?.settings).toBeUndefined();
  expect(session?.disallowedTools).toBeUndefined();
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
