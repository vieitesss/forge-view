import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { commitsToCheck } from "./check-commits.ts";

// Range selection drives real git in a scratch repository: `--no-merges` and `--reverse` are the rule
// itself, and a fake of them would only assert the fake's answer.

/** The repositories the tests built; each one is removed after its test. */
const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** The git a fixture or a test runs in `cwd`, returning its trimmed stdout. */
const run = (cwd: string, argv: string[], env: Record<string, string> = {}): string => {
  const child = Bun.spawnSync(["git", "-C", cwd, ...argv], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (child.exitCode !== 0) throw new Error(`git ${argv.join(" ")}: ${child.stderr.toString()}`);
  return child.stdout.toString().trim();
};

/**
 * A scratch repository, its commits a second apart so `--reverse` has one order to give rather than
 * whichever of two commits in the same second git walked first. `commit` writes a file named after
 * its message and returns the sha git gave it.
 */
const repository = (): {
  dir: string;
  commit: (message: string) => string;
  merge: (branch: string, message: string) => string;
} => {
  const dir = mkdtempSync(join(tmpdir(), "forge-view-commits-"));
  scratch.push(dir);
  run(dir, ["init", "-q", "-b", "main"]);
  run(dir, ["config", "user.email", "commits@forge-view.test"]);
  run(dir, ["config", "user.name", "commits"]);
  let seconds = 1_700_000_000;
  /** The clock the next commit is stamped with, and one second later for the commit after it. */
  const stamped = (): Record<string, string> => {
    const date = `${seconds++} +0000`;
    return { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  };
  const commit = (message: string): string => {
    writeFileSync(join(dir, `${message}.txt`), message);
    run(dir, ["add", "."]);
    run(dir, ["commit", "-qm", message, "--no-verify"], stamped());
    return run(dir, ["rev-parse", "HEAD"]);
  };
  const merge = (branch: string, message: string): string => {
    run(dir, ["merge", "-q", "--no-ff", "-m", message, branch], stamped());
    return run(dir, ["rev-parse", "HEAD"]);
  };
  return { dir, commit, merge };
};

/** A repository whose main holds a merge, ready for a range that has something of each kind in it. */
const merged = (): { dir: string; base: string; inside: string[]; head: string } => {
  const repo = repository();
  const base = repo.commit("one");
  const two = repo.commit("two");
  const three = repo.commit("three");
  run(repo.dir, ["checkout", "-q", "-b", "side"]);
  const four = repo.commit("four");
  run(repo.dir, ["checkout", "-q", "main"]);
  const five = repo.commit("five");
  return { dir: repo.dir, base, inside: [two, three, four, five], head: repo.merge("side", "merge side") };
};

test("commitsToCheck skips the merge commits and the tip, oldest first", () => {
  const { dir, base, inside, head } = merged();

  expect(commitsToCheck(dir, base, head)).toEqual(inside);
});

test("commitsToCheck skips the tip when it is not a merge: the check job gates it already", () => {
  const repo = repository();
  const base = repo.commit("one");
  const two = repo.commit("two");
  const head = repo.commit("three");

  expect(commitsToCheck(repo.dir, base, head)).toEqual([two]);
});

test("a before of all zeros checks no commit: a new branch's push introduces only the tip", () => {
  const { dir, head } = merged();

  expect(commitsToCheck(dir, "0".repeat(40), head)).toEqual([]);
});

test("a before this checkout does not hold checks no commit: a force push's commits are gone", () => {
  const { dir, head } = merged();

  expect(commitsToCheck(dir, "a".repeat(40), head)).toEqual([]);
});
