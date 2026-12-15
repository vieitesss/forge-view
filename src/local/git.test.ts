import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runGit } from "./git.ts";
import { throwawayRepo } from "./throwaway.ts";

const repo = throwawayRepo();
afterAll(() => repo.cleanup());

test("refuses a subcommand outside the read-only allowlist without running it", async () => {
  for (const subcommand of ["fetch", "commit", "checkout", "stash", "update-index", "gc", "push", "add", "reset"]) {
    const result = await runGit(repo.main, [subcommand]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("refused");
  }
});

test("reads status through the allowlisted runner", async () => {
  const result = await runGit(repo.worktree, ["status", "--porcelain"]);
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("staged.txt");
  }
});

test("returns typed failures for a missing path and a folder that is not a repository", async () => {
  const missing = await runGit(join(repo.root, "no-such-folder"), ["rev-parse", "--git-dir"]);
  expect(missing.ok).toBe(false);
  if (!missing.ok) expect(missing.error.kind).toBe("missing-path");

  const plain = mkdtempSync(join(tmpdir(), "forge-view-local-plain-"));
  try {
    const notRepo = await runGit(plain, ["rev-parse", "--git-dir"]);
    expect(notRepo.ok).toBe(false);
    if (!notRepo.ok) expect(notRepo.error.kind).toBe("not-a-repo");
  } finally {
    rmSync(plain, { recursive: true, force: true });
  }
});
