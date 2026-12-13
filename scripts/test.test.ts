import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runTests } from "./test.ts";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** A test file outside the repository, so the suite itself never discovers it. */
const testFile = (body: string): string => {
  const dir = mkdtempSync(join(tmpdir(), "fv-test-limit-"));
  scratch.push(dir);
  const file = join(dir, "x.test.ts");
  writeFileSync(file, `import { test } from "bun:test";\n${body}\n`);
  return file;
};

test("a run that loops forever is killed at the limit and exits 124", async () => {
  const started = Date.now();
  const code = await runTests(
    [testFile('test("spins", () => { for (;;) {} });')],
    2,
    "ignore",
  );
  expect(code).toBe(124);
  expect(Date.now() - started).toBeLessThan(10_000);
}, 15_000);

test("the run inherits no GIT_* variable from the caller", async () => {
  // The pre-commit hook hands its child the repository it is committing: GIT_DIR (a linked
  // worktree's gitdir), an absolute GIT_INDEX_FILE, GIT_AUTHOR_*. A fixture's `git` then acts on
  // the real checkout; this run must not carry them.
  const probes = ["GIT_DIR", "GIT_INDEX_FILE", "GIT_CONFIG_PARAMETERS", "GIT_AUTHOR_NAME", "GIT_PREFIX"];
  const saved = probes.map((key) => [key, process.env[key]] as const);
  for (const key of probes) process.env[key] = "/scratch";
  try {
    const file = testFile(`test("clean env", () => {
      const leaked = Object.keys(process.env).filter((key) => key.startsWith("GIT_"));
      if (leaked.length > 0) throw new Error(\`inherited \${leaked.join(", ")}\`);
    });`);
    expect(await runTests([file], 30, "ignore")).toBe(0);
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}, 15_000);

test("a run that finishes keeps bun test's own exit code", async () => {
  expect(
    await runTests([testFile('test("passes", () => {});')], 30, "ignore"),
  ).toBe(0);
  expect(
    await runTests(
      [testFile('test("fails", () => { throw new Error("no"); });')],
      30,
      "ignore",
    ),
  ).toBe(1);
}, 15_000);
