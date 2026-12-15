import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  commitCount,
  defaultBranch,
  githubRemote,
  mainCheckout,
  mergeBase,
  refExists,
  upstream,
  worktrees,
} from "./index.ts";
import { throwawayRepo, type ThrowawayRepo } from "./throwaway.ts";

const repos: ThrowawayRepo[] = [];
afterEach(() => {
  for (const repo of repos.splice(0)) repo.cleanup();
});

const tempRepo = (): ThrowawayRepo => {
  const repo = throwawayRepo();
  repos.push(repo);
  return repo;
};

const gitIn = (cwd: string, argv: string[]): void => {
  const child = Bun.spawnSync(["git", "-C", cwd, ...argv], { stdout: "pipe", stderr: "pipe" });
  if (child.exitCode !== 0) throw new Error(`git ${argv.join(" ")}: ${child.stderr.toString()}`);
};

test("the main checkout of the main clone, a subfolder and a worktree is the main clone", async () => {
  const repo = tempRepo();
  const fromMain = await mainCheckout(repo.main);
  expect(fromMain).toEqual({ ok: true, value: repo.main });
  const fromSubfolder = await mainCheckout(join(repo.main, "assets"));
  expect(fromSubfolder).toEqual({ ok: true, value: repo.main });
  const fromWorktree = await mainCheckout(repo.worktree);
  expect(fromWorktree).toEqual({ ok: true, value: repo.main });
  const fromDetached = await mainCheckout(repo.detached);
  expect(fromDetached).toEqual({ ok: true, value: repo.main });
});

test("a missing path and a folder that is not a repository are typed failures", async () => {
  const repo = tempRepo();
  const missing = await mainCheckout(join(repo.root, "gone"));
  expect(missing.ok).toBe(false);
  if (!missing.ok) expect(missing.error.kind).toBe("missing-path");
  const plain = join(repo.root, "no-repo");
  mkdirSync(plain);
  const notRepo = await mainCheckout(plain);
  expect(notRepo.ok).toBe(false);
  if (!notRepo.ok) expect(notRepo.error.kind).toBe("not-a-repo");
});

test("origin's GitHub URL gives owner/name, and a non-GitHub origin falls back to the only GitHub remote", async () => {
  const repo = tempRepo();
  expect(await githubRemote(repo.main)).toEqual({ ok: true, value: "acme/widgets" });

  gitIn(repo.main, ["remote", "set-url", "origin", "https://gitlab.com/acme/widgets.git"]);
  expect(await githubRemote(repo.main)).toEqual({ ok: true, value: null });

  gitIn(repo.main, ["remote", "add", "upstream", "git@github.com:other/project.git"]);
  expect(await githubRemote(repo.main)).toEqual({ ok: true, value: "other/project" });

  gitIn(repo.main, ["remote", "add", "second", "ssh://git@github.com/acme/second.git"]);
  expect(await githubRemote(repo.main)).toEqual({ ok: true, value: null });
});

test("origin wins over other GitHub remotes, and scp-style URLs map to owner/name", async () => {
  const repo = tempRepo();
  gitIn(repo.main, ["remote", "set-url", "origin", "git@github.com:acme/widgets.git"]);
  gitIn(repo.main, ["remote", "add", "upstream", "https://github.com/other/project"]);
  expect(await githubRemote(repo.worktree)).toEqual({ ok: true, value: "acme/widgets" });
});

test("worktrees name each path, branch and HEAD, and a detached HEAD's short sha", async () => {
  const repo = tempRepo();
  const result = await worktrees(repo.main);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const byPath = new Map(result.value.map((worktree) => [worktree.path, worktree]));
  expect(byPath.get(repo.main)).toEqual({ path: repo.main, head: repo.baseSha, branch: "main", detachedSha: null });
  expect(byPath.get(repo.worktree)).toEqual({
    path: repo.worktree,
    head: repo.headSha,
    branch: "feature",
    detachedSha: null,
  });
  expect(byPath.get(repo.detached)).toEqual({
    path: repo.detached,
    head: repo.detachedSha,
    branch: null,
    detachedSha: repo.detachedSha.slice(0, 7),
  });
  expect(result.value).toHaveLength(3);
});

test("upstream names the tracked ref, and is null when there is none", async () => {
  const repo = tempRepo();
  expect(await upstream(repo.main)).toEqual({ ok: true, value: "origin/main" });
  expect(await upstream(repo.worktree)).toEqual({ ok: true, value: "origin/feature" });
  expect(await upstream(repo.detached)).toEqual({ ok: true, value: null });
});

test("defaultBranch reads origin/HEAD and is null when it is not set", async () => {
  const repo = tempRepo();
  expect(await defaultBranch(repo.main)).toEqual({ ok: true, value: repo.defaultBranch });
  gitIn(repo.main, ["symbolic-ref", "-d", "refs/remotes/origin/HEAD"]);
  expect(await defaultBranch(repo.worktree)).toEqual({ ok: true, value: null });
});

test("refExists answers for remote refs, local commits and missing names", async () => {
  const repo = tempRepo();
  expect(await refExists(repo.main, "origin/main")).toEqual({ ok: true, value: true });
  expect(await refExists(repo.worktree, repo.headSha)).toEqual({ ok: true, value: true });
  expect(await refExists(repo.worktree, "origin/feature")).toEqual({ ok: true, value: true });
  expect(await refExists(repo.worktree, "origin/missing")).toEqual({ ok: true, value: false });
  expect(await refExists(repo.worktree, "deadbeefdeadbeef")).toEqual({ ok: true, value: false });
});

test("mergeBase finds the shared commit, and null when two refs share no history", async () => {
  const repo = tempRepo();
  expect(await mergeBase(repo.worktree, "origin/main", "HEAD")).toEqual({ ok: true, value: repo.baseSha });
  expect(await mergeBase(repo.worktree, "origin/feature", "HEAD")).toEqual({ ok: true, value: repo.pushedSha });

  gitIn(repo.main, ["checkout", "-q", "--orphan", "orphan"]);
  writeFileSync(join(repo.main, "orphan.txt"), "orphan\n");
  gitIn(repo.main, ["add", "orphan.txt"]);
  gitIn(repo.main, ["commit", "-qm", "orphan", "--no-verify"]);
  expect(await mergeBase(repo.main, "main", "orphan")).toEqual({ ok: true, value: null });
});

test("commitCount counts commits in a..b", async () => {
  const repo = tempRepo();
  expect(await commitCount(repo.worktree, repo.baseSha, "HEAD")).toEqual({ ok: true, value: 3 });
  expect(await commitCount(repo.worktree, repo.pushedSha, "HEAD")).toEqual({ ok: true, value: 2 });
  expect(await commitCount(repo.worktree, "HEAD", "HEAD")).toEqual({ ok: true, value: 0 });
  const bad = await commitCount(repo.worktree, "no-such-ref", "HEAD");
  expect(bad.ok).toBe(false);
  if (!bad.ok) expect(bad.error.kind).toBe("git-failed");
});
