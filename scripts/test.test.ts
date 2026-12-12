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
