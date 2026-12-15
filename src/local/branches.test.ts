import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { localBranches, type LocalBranch, type LocalPullRequest } from "./index.ts";
import { gitIn, throwawayRepo, type ThrowawayRepo } from "./throwaway.ts";

const repos: ThrowawayRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
});

const tempRepo = (): ThrowawayRepo => {
  const repo = throwawayRepo();
  repos.push(repo);
  return repo;
};

const addWorktree = (repo: ThrowawayRepo, branch: string, name: string): string => {
  const path = join(repo.root, name);
  gitIn(repo.main, ["worktree", "add", "-q", "-b", branch, path]);
  return path;
};

const commitFile = (cwd: string, name: string, text: string): string => {
  writeFileSync(join(cwd, name), text);
  gitIn(cwd, ["add", name]);
  gitIn(cwd, ["commit", "-q", "-m", `add ${name}`, "--no-verify"]);
  return gitIn(cwd, ["rev-parse", "HEAD"]);
};

const read = async (
  repo: ThrowawayRepo,
  pullRequests: LocalPullRequest[] = [],
  cachedDefaultBranch: string | null = null,
): Promise<LocalBranch[]> => {
  const result = await localBranches(repo.main, {
    repository: repo.remote,
    pullRequests,
    cachedDefaultBranch,
  });
  expect(result.ok).toBe(true);
  return result.ok ? result.value : [];
};

const only = (branches: LocalBranch[], branch: string): LocalBranch => {
  const found = branches.find((each) => each.branch === branch);
  expect(found).toBeDefined();
  return found!;
};

test("the feature worktree is a Local branch on its upstream; clean main and detached checkouts are omitted", async () => {
  const repo = tempRepo();
  const branches = await read(repo);

  expect(branches).toHaveLength(1);
  expect(branches[0]).toEqual({
    repository: repo.remote,
    branch: "feature",
    worktreePath: repo.worktree,
    worktreeFolder: "feature",
    head: repo.headSha,
    baseSha: repo.baseSha,
    lastPushed: "origin/feature",
    lastPushedFallback: false,
    prHeadMissing: false,
    unpushedCount: 2,
    dirty: true,
    prNumber: null,
  });
  expect(branches.some((branch) => branch.worktreePath === repo.main)).toBe(false);
  expect(branches.some((branch) => branch.worktreePath === repo.detached)).toBe(false);
});

test("the main checkout is a Local branch once it has uncommitted changes", async () => {
  const repo = tempRepo();
  writeFileSync(join(repo.main, "notes.txt"), "notes\n");
  const branches = await read(repo);

  expect(only(branches, "main")).toEqual({
    repository: repo.remote,
    branch: "main",
    worktreePath: repo.main,
    worktreeFolder: "main",
    head: repo.baseSha,
    baseSha: repo.baseSha,
    lastPushed: "origin/main",
    lastPushedFallback: false,
    prHeadMissing: false,
    unpushedCount: 0,
    dirty: true,
    prNumber: null,
  });
});

test("a detached HEAD with work is listed under its short sha", async () => {
  const repo = tempRepo();
  writeFileSync(join(repo.detached, "detached.txt"), "detached\n");
  const branches = await read(repo);

  expect(only(branches, repo.detachedSha.slice(0, 7))).toEqual({
    repository: repo.remote,
    branch: repo.detachedSha.slice(0, 7),
    worktreePath: repo.detached,
    worktreeFolder: "detached",
    head: repo.detachedSha,
    baseSha: repo.baseSha,
    lastPushed: null,
    lastPushedFallback: false,
    prHeadMissing: false,
    unpushedCount: 0,
    dirty: true,
    prNumber: null,
  });
});

test("a clean worktree is listed only when it has commits beyond its base", async () => {
  const repo = tempRepo();
  const sameAsBase = addWorktree(repo, "at-base", "at-base");
  const head = commitFile(sameAsBase, "work.txt", "work\n");
  const branches = await read(repo);

  expect(only(branches, "at-base")).toEqual({
    repository: repo.remote,
    branch: "at-base",
    worktreePath: sameAsBase,
    worktreeFolder: "at-base",
    head,
    baseSha: repo.baseSha,
    lastPushed: null,
    lastPushedFallback: false,
    prHeadMissing: false,
    unpushedCount: 0,
    dirty: false,
    prNumber: null,
  });
  const cleanAtBase = addWorktree(repo, "clean-at-base", "clean-at-base");
  expect((await read(repo)).some((branch) => branch.worktreePath === cleanAtBase)).toBe(false);
});

test("a PR matches by head branch, takes its base branch and its head oid as the last pushed commit", async () => {
  const repo = tempRepo();
  gitIn(repo.main, ["update-ref", "refs/remotes/origin/develop", repo.pushedSha]);
  const branches = await read(repo, [
    { number: 42, headRefName: "feature", headRefOid: repo.pushedSha, baseRefName: "develop" },
  ]);

  expect(only(branches, "feature")).toEqual({
    repository: repo.remote,
    branch: "feature",
    worktreePath: repo.worktree,
    worktreeFolder: "feature",
    head: repo.headSha,
    baseSha: repo.pushedSha,
    lastPushed: repo.pushedSha,
    lastPushedFallback: false,
    prHeadMissing: false,
    unpushedCount: 2,
    dirty: true,
    prNumber: 42,
  });
});

test("a PR head not fetched falls back to origin/<branch>, and is marked missing when that ref is absent too", async () => {
  const repo = tempRepo();
  const fallback = await read(repo, [
    { number: 7, headRefName: "feature", headRefOid: "f".repeat(40), baseRefName: null },
  ]);
  expect(only(fallback, "feature")).toMatchObject({
    lastPushed: "origin/feature",
    lastPushedFallback: true,
    prHeadMissing: false,
    unpushedCount: 2,
    prNumber: 7,
  });

  const localOnly = addWorktree(repo, "local-only", "local-only");
  commitFile(localOnly, "local.txt", "local\n");
  const missing = await read(repo, [
    { number: 8, headRefName: "local-only", headRefOid: "e".repeat(40), baseRefName: null },
  ]);
  expect(only(missing, "local-only")).toMatchObject({
    lastPushed: null,
    lastPushedFallback: false,
    prHeadMissing: true,
    unpushedCount: 0,
    dirty: false,
    baseSha: repo.baseSha,
    prNumber: 8,
  });
});

test("with no PR, upstream is the last pushed commit and a branch with no upstream has none", async () => {
  const repo = tempRepo();
  const branches = await read(repo);
  expect(only(branches, "feature")).toMatchObject({
    lastPushed: "origin/feature",
    lastPushedFallback: false,
    unpushedCount: 2,
  });

  const bare = addWorktree(repo, "bare", "bare");
  const head = commitFile(bare, "bare.txt", "bare\n");
  expect(only(await read(repo), "bare")).toEqual({
    repository: repo.remote,
    branch: "bare",
    worktreePath: bare,
    worktreeFolder: "bare",
    head,
    baseSha: repo.baseSha,
    lastPushed: null,
    lastPushedFallback: false,
    prHeadMissing: false,
    unpushedCount: 0,
    dirty: false,
    prNumber: null,
  });
});

test("the cached default branch is the base when origin/HEAD is not set", async () => {
  const repo = tempRepo();
  gitIn(repo.main, ["symbolic-ref", "-d", "refs/remotes/origin/HEAD"]);
  const branches = await read(repo, [], repo.defaultBranch);
  expect(only(branches, "feature").baseSha).toBe(repo.baseSha);
});
