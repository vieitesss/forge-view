import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runGit } from "./git.ts";
import { gitIn, throwawayRepo } from "./throwaway.ts";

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

test("refuses write forms of remote, symbolic-ref and worktree without touching the repo", async () => {
  const configPath = join(repo.main, ".git/config");
  const headPath = join(repo.main, ".git/HEAD");
  const configBefore = readFileSync(configPath);
  const headBefore = readFileSync(headPath);
  const remotesBefore = gitIn(repo.main, ["remote", "-v"]);
  const worktreesBefore = gitIn(repo.main, ["worktree", "list", "--porcelain"]);
  const attempts = [
    ["remote", "add", "injected", "https://example.com/a/b.git"],
    ["remote", "set-url", "origin", "https://example.com/a/b.git"],
    ["remote", "remove", "origin"],
    ["symbolic-ref", "HEAD", "refs/heads/injected"],
    ["symbolic-ref", "HEAD"],
    ["worktree", "add", join(repo.root, "injected"), "main"],
    ["worktree", "remove", repo.worktree],
    ["worktree", "prune"],
  ];

  for (const argv of attempts) {
    const result = await runGit(repo.main, argv);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("refused");
  }

  expect(readFileSync(configPath)).toEqual(configBefore);
  expect(readFileSync(headPath)).toEqual(headBefore);
  expect(gitIn(repo.main, ["remote", "-v"])).toBe(remotesBefore);
  expect(gitIn(repo.main, ["worktree", "list", "--porcelain"])).toBe(worktreesBefore);
});

test("allows for-each-ref and the read forms of remote, symbolic-ref and worktree the module uses", async () => {
  for (const argv of [
    ["for-each-ref", "--format=%(refname)", "refs/heads"],
    ["remote", "-v"],
    ["remote", "get-url", "origin"],
    ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"],
    ["worktree", "list", "--porcelain"],
  ]) {
    const result = await runGit(repo.main, argv);
    expect(result.ok).toBe(true);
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
