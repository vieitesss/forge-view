import { afterAll, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { localBranchSnapshot, type LocalBranch, type LocalPullRequest } from "./index.ts";
import { gitIn, throwawayRepo, type ThrowawayRepo } from "./throwaway.ts";

const repo = throwawayRepo();
afterAll(() => repo.cleanup());

const addWorktree = (target: ThrowawayRepo, branch: string, name: string): string => {
  const path = join(target.root, name);
  gitIn(target.main, ["worktree", "add", "-q", "-b", branch, path]);
  return path;
};

const removeWorktree = (target: ThrowawayRepo, path: string, branch: string): void => {
  gitIn(target.main, ["worktree", "remove", "--force", path]);
  gitIn(target.main, ["branch", "-D", branch]);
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
  const result = await localBranchSnapshot(repo.main, {
    repository: repo.remote,
    pullRequests,
    cachedDefaultBranch,
  });
  expect(result.ok).toBe(true);
  return result.ok ? result.value.branches : [];
};

const only = (branches: LocalBranch[], branch: string): LocalBranch => {
  const found = branches.find((each) => each.branch === branch);
  expect(found).toBeDefined();
  return found!;
};

test("the feature worktree is a Local branch on its upstream; clean main and detached checkouts are omitted", async () => {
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
    prunable: false,
  });
  expect(branches.some((branch) => branch.worktreePath === repo.main)).toBe(false);
  expect(branches.some((branch) => branch.worktreePath === repo.detached)).toBe(false);
});

test("the main checkout is a Local branch once it has uncommitted changes", async () => {
  const notes = join(repo.main, "notes.txt");
  writeFileSync(notes, "notes\n");
  try {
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
      prunable: false,
    });
  } finally {
    rmSync(notes, { force: true });
  }
});

test("a detached HEAD with work is listed under its short sha", async () => {
  const notes = join(repo.detached, "detached.txt");
  writeFileSync(notes, "detached\n");
  try {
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
      prunable: false,
    });
  } finally {
    rmSync(notes, { force: true });
  }
});

test("a clean worktree is listed only when it has commits beyond its base", async () => {
  const sameAsBase = addWorktree(repo, "at-base", "at-base");
  const cleanAtBase = join(repo.root, "clean-at-base");
  let cleanAdded = false;
  try {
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
      prunable: false,
    });
    addWorktree(repo, "clean-at-base", "clean-at-base");
    cleanAdded = true;
    expect((await read(repo)).some((branch) => branch.worktreePath === cleanAtBase)).toBe(false);
  } finally {
    if (cleanAdded) removeWorktree(repo, cleanAtBase, "clean-at-base");
    removeWorktree(repo, sameAsBase, "at-base");
  }
});

test("a PR matches by head branch, takes its base branch and its head oid as the last pushed commit", async () => {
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
    prunable: false,
  });
});

test("a PR whose head is the worktree HEAD has nothing unpushed", async () => {
  const branches = await read(repo, [
    { number: 43, headRefName: "feature", headRefOid: repo.headSha, baseRefName: null },
  ]);
  expect(only(branches, "feature")).toMatchObject({
    lastPushed: repo.headSha,
    lastPushedFallback: false,
    prHeadMissing: false,
    unpushedCount: 0,
    prNumber: 43,
  });
});

test("a PR head not fetched falls back to origin/<branch>, and is marked missing when that ref is absent too", async () => {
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
  try {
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
  } finally {
    removeWorktree(repo, localOnly, "local-only");
  }
});

test("with no PR, upstream is the last pushed commit and a branch with no upstream has none", async () => {
  const branches = await read(repo);
  expect(only(branches, "feature")).toMatchObject({
    lastPushed: "origin/feature",
    lastPushedFallback: false,
    unpushedCount: 2,
  });

  const bare = addWorktree(repo, "bare", "bare");
  try {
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
      prunable: false,
    });
  } finally {
    removeWorktree(repo, bare, "bare");
  }
});

test("a prunable worktree is shown marked prunable, and the clone still refreshes its other branches", async () => {
  const prunable = addWorktree(repo, "prunable", "prunable");
  rmSync(join(prunable, ".git"));
  try {
    const branches = await read(repo);
    expect(only(branches, "prunable")).toEqual({
      repository: repo.remote,
      branch: "prunable",
      worktreePath: prunable,
      worktreeFolder: "prunable",
      head: repo.baseSha,
      baseSha: null,
      lastPushed: null,
      lastPushedFallback: false,
      prHeadMissing: false,
      unpushedCount: 0,
      dirty: false,
      prNumber: null,
      prunable: true,
    });
    expect(only(branches, "feature").prunable).toBe(false);
  } finally {
    rmSync(prunable, { recursive: true, force: true });
    gitIn(repo.main, ["worktree", "prune"]);
    gitIn(repo.main, ["branch", "-D", "prunable"]);
  }
});

test("a deleted origin upstream ref leaves the branch with no last pushed commit", async () => {
  gitIn(repo.main, ["update-ref", "-d", "refs/remotes/origin/feature"]);
  try {
    expect(only(await read(repo), "feature")).toMatchObject({
      lastPushed: null,
      lastPushedFallback: false,
      prHeadMissing: false,
      unpushedCount: 0,
    });
  } finally {
    gitIn(repo.main, ["update-ref", "refs/remotes/origin/feature", repo.pushedSha]);
  }
});

test("branches keep the worktree list order when worktrees are read at once", async () => {
  const names = ["first", "second", "third"];
  const paths = names.map((name) => addWorktree(repo, name, name));
  try {
    for (const [index, path] of paths.entries()) commitFile(path, `${names[index]}.txt`, "work\n");
    const branches = await read(repo);
    expect(branches.map((branch) => branch.branch)).toEqual(["feature", ...names]);
  } finally {
    for (let index = names.length - 1; index >= 0; index--) {
      removeWorktree(repo, paths[index]!, names[index]!);
    }
  }
});

test("the cached default branch is the base when origin/HEAD is not set", async () => {
  gitIn(repo.main, ["symbolic-ref", "-d", "refs/remotes/origin/HEAD"]);
  try {
    const branches = await read(repo, [], repo.defaultBranch);
    expect(only(branches, "feature").baseSha).toBe(repo.baseSha);
  } finally {
    gitIn(repo.main, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
  }
});

test("a PR head pruned by git gc is reported missing instead of failing the snapshot", async () => {
  const branch = "gc-pruned";
  const worktree = addWorktree(repo, branch, branch);
  const context = {
    repository: repo.remote,
    pullRequests: [{ number: 9, headRefName: branch, headRefOid: "", baseRefName: null }],
    cachedDefaultBranch: null,
  };
  try {
    const prHead = commitFile(worktree, "pr-head.txt", "one\n");
    commitFile(worktree, "pr-second.txt", "two\n");
    context.pullRequests[0]!.headRefOid = prHead;
    const first = await localBranchSnapshot(repo.main, context);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(only(first.value.branches, branch)).toMatchObject({
      lastPushed: prHead,
      lastPushedFallback: false,
      prHeadMissing: false,
      unpushedCount: 1,
    });

    gitIn(worktree, ["reset", "--hard", repo.baseSha]);
    commitFile(worktree, "pr-third.txt", "three\n");
    gitIn(worktree, ["reflog", "expire", "--expire=now", "--all"]);
    gitIn(repo.main, ["reflog", "expire", "--expire=now", "--all"]);
    gitIn(repo.main, ["gc", "--prune=now", "-q"]);

    const second = await localBranchSnapshot(repo.main, context);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(only(second.value.branches, branch)).toMatchObject({
      lastPushed: null,
      lastPushedFallback: false,
      prHeadMissing: true,
      unpushedCount: 0,
    });
  } finally {
    removeWorktree(repo, worktree, branch);
  }
});
