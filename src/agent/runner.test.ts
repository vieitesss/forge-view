import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeDecision } from "./runner.ts";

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
