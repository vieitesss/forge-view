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

import { sdkRunner, writeDecision } from "./runner.ts";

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

test("a Handoff turn asks the SDK for its one write tool, and an ordinary turn asks for nothing", async () => {
  sdkOptions.length = 0;
  for await (const _ of sdkRunner.run("/handoff", { cwd: tempDir(), handoff: true })) {
    // The options, not the events, are what this test reads.
  }
  for await (const _ of sdkRunner.run("hello", { cwd: tempDir() })) {
    // As above.
  }

  const [handoff, ordinary] = sdkOptions;
  // Auto mode's classifier decides a Write, so an ask rule is the only thing that reaches the
  // guard; the other write tools are shut rather than left to that classifier.
  expect(handoff?.settings).toEqual({ permissions: { ask: ["Write"] } });
  expect(handoff?.disallowedTools).toEqual(["Edit", "MultiEdit", "NotebookEdit"]);
  expect(ordinary?.settings).toBeUndefined();
  expect(ordinary?.disallowedTools).toBeUndefined();
});
