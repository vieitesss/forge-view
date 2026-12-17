import { afterAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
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
import { cloneRefs, parseRefs, parseWorktrees } from "./repo.ts";
import { gitIn, throwawayRepo } from "./throwaway.ts";

const repo = throwawayRepo();
afterAll(() => repo.cleanup());

test("the main checkout of the main clone, a subfolder and a worktree is the main clone", async () => {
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
  expect(await githubRemote(repo.main)).toEqual({ ok: true, value: "acme/widgets" });
  try {
    gitIn(repo.main, ["remote", "set-url", "origin", "https://gitlab.com/acme/widgets.git"]);
    expect(await githubRemote(repo.main)).toEqual({ ok: true, value: null });
    gitIn(repo.main, ["remote", "add", "upstream", "git@github.com:other/project.git"]);
    expect(await githubRemote(repo.main)).toEqual({ ok: true, value: "other/project" });
    gitIn(repo.main, ["remote", "add", "second", "ssh://git@github.com/acme/second.git"]);
    expect(await githubRemote(repo.main)).toEqual({ ok: true, value: null });
  } finally {
    gitIn(repo.main, ["remote", "set-url", "origin", "https://github.com/acme/widgets.git"]);
    gitIn(repo.main, ["remote", "remove", "upstream"]);
    gitIn(repo.main, ["remote", "remove", "second"]);
  }
});

test("origin wins over other GitHub remotes, and scp-style URLs map to owner/name", async () => {
  gitIn(repo.main, ["remote", "set-url", "origin", "git@github.com:acme/widgets.git"]);
  gitIn(repo.main, ["remote", "add", "upstream", "https://github.com/other/project"]);
  try {
    expect(await githubRemote(repo.worktree)).toEqual({ ok: true, value: "acme/widgets" });
  } finally {
    gitIn(repo.main, ["remote", "set-url", "origin", "https://github.com/acme/widgets.git"]);
    gitIn(repo.main, ["remote", "remove", "upstream"]);
  }
});

test("worktrees name each path, branch and HEAD, and a detached HEAD's short sha", async () => {
  const result = await worktrees(repo.main);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const byPath = new Map(result.value.map((worktree) => [worktree.path, worktree]));
  expect(byPath.get(repo.main)).toEqual({
    path: repo.main,
    head: repo.baseSha,
    branch: "main",
    detachedSha: null,
    prunable: false,
  });
  expect(byPath.get(repo.worktree)).toEqual({
    path: repo.worktree,
    head: repo.headSha,
    branch: "feature",
    detachedSha: null,
    prunable: false,
  });
  expect(byPath.get(repo.detached)).toEqual({
    path: repo.detached,
    head: repo.detachedSha,
    branch: null,
    detachedSha: repo.detachedSha.slice(0, 7),
    prunable: false,
  });
  expect(result.value).toHaveLength(3);
});

test("a prunable worktree stays listed and marked, and the other worktrees stay listed too", async () => {
  const prunable = join(repo.root, "prunable");
  gitIn(repo.main, ["worktree", "add", "-q", "-b", "prunable", prunable]);
  rmSync(join(prunable, ".git"));
  try {
    expect(gitIn(repo.main, ["worktree", "list", "--porcelain"])).toContain("prunable ");
    const result = await worktrees(repo.main);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const byPath = new Map(result.value.map((worktree) => [worktree.path, worktree]));
    expect(byPath.get(prunable)).toEqual({
      path: prunable,
      head: repo.baseSha,
      branch: "prunable",
      detachedSha: null,
      prunable: true,
    });
    expect(result.value.map((worktree) => worktree.path)).toEqual([repo.main, repo.detached, repo.worktree, prunable]);
  } finally {
    rmSync(prunable, { recursive: true, force: true });
    gitIn(repo.main, ["worktree", "prune"]);
    gitIn(repo.main, ["branch", "-D", "prunable"]);
  }
});

test("a bare prunable porcelain line, with no reason, still marks the worktree prunable", () => {
  const parsed = parseWorktrees(
    [
      "worktree /repo",
      `HEAD ${repo.baseSha}`,
      "branch refs/heads/main",
      "",
      "worktree /repo/gone",
      `HEAD ${repo.baseSha}`,
      "branch refs/heads/feature",
      "prunable",
      "",
    ].join("\n"),
  );
  expect(parsed).toEqual([
    { path: "/repo", head: repo.baseSha, branch: "main", detachedSha: null, prunable: false },
    { path: "/repo/gone", head: repo.baseSha, branch: "feature", detachedSha: null, prunable: true },
  ]);
});

test("upstream names the tracked ref, and is null when there is none", async () => {
  expect(await upstream(repo.main)).toEqual({ ok: true, value: "origin/main" });
  expect(await upstream(repo.worktree)).toEqual({ ok: true, value: "origin/feature" });
  expect(await upstream(repo.detached)).toEqual({ ok: true, value: null });
});

test("cloneRefs reads local heads, origin refs, origin/HEAD and upstreams in one for-each-ref call", async () => {
  const result = await cloneRefs(repo.main);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.defaultBranch).toBe(repo.defaultBranch);
  expect(result.value.shas.get("main")).toBe(repo.baseSha);
  expect(result.value.shas.get(repo.branch)).toBe(repo.headSha);
  expect(result.value.shas.get("origin/main")).toBe(repo.baseSha);
  expect(result.value.shas.get(`origin/${repo.branch}`)).toBe(repo.pushedSha);
  expect(result.value.upstreams.get(repo.branch)).toBe(`origin/${repo.branch}`);
  expect(result.value.upstreams.get("main")).toBe("origin/main");
  expect(result.value.fingerprint).toContain(`refs/remotes/origin/${repo.branch}`);
});

test("parseRefs strips ref prefixes and reads origin/HEAD's symref target", () => {
  const refs = parseRefs(
    [
      "refs/heads/main\0aaa\0\0origin/main",
      "refs/heads/topic\0bbb\0\0",
      "refs/remotes/origin/HEAD\0aaa\0refs/remotes/origin/main\0",
      "refs/remotes/origin/main\0aaa\0\0",
      "",
    ].join("\n"),
  );
  expect(refs.defaultBranch).toBe("main");
  expect([...refs.shas]).toEqual([
    ["main", "aaa"],
    ["topic", "bbb"],
    ["origin/HEAD", "aaa"],
    ["origin/main", "aaa"],
  ]);
  expect([...refs.upstreams]).toEqual([["main", "origin/main"]]);
  expect(parseRefs("refs/heads/main\0aaa\0\0").defaultBranch).toBeNull();
});

test("defaultBranch reads origin/HEAD and is null when it is not set", async () => {
  expect(await defaultBranch(repo.main)).toEqual({ ok: true, value: repo.defaultBranch });
  gitIn(repo.main, ["symbolic-ref", "-d", "refs/remotes/origin/HEAD"]);
  try {
    expect(await defaultBranch(repo.worktree)).toEqual({ ok: true, value: null });
  } finally {
    gitIn(repo.main, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
  }
});

test("refExists answers for remote refs, local commits and missing names", async () => {
  expect(await refExists(repo.main, "origin/main")).toEqual({ ok: true, value: true });
  expect(await refExists(repo.worktree, repo.headSha)).toEqual({ ok: true, value: true });
  expect(await refExists(repo.worktree, "origin/feature")).toEqual({ ok: true, value: true });
  expect(await refExists(repo.worktree, "origin/missing")).toEqual({ ok: true, value: false });
  expect(await refExists(repo.worktree, "deadbeefdeadbeef")).toEqual({ ok: true, value: false });
});

test("mergeBase finds the shared commit, and null when two refs share no history", async () => {
  expect(await mergeBase(repo.worktree, "origin/main", "HEAD")).toEqual({ ok: true, value: repo.baseSha });
  expect(await mergeBase(repo.worktree, "origin/feature", "HEAD")).toEqual({ ok: true, value: repo.pushedSha });
  try {
    gitIn(repo.main, ["checkout", "-q", "--orphan", "orphan"]);
    writeFileSync(join(repo.main, "orphan.txt"), "orphan\n");
    gitIn(repo.main, ["add", "orphan.txt"]);
    gitIn(repo.main, ["commit", "-qm", "orphan", "--no-verify"]);
    expect(await mergeBase(repo.main, "main", "orphan")).toEqual({ ok: true, value: null });
  } finally {
    gitIn(repo.main, ["checkout", "-q", "main"]);
    gitIn(repo.main, ["branch", "-D", "orphan"]);
  }
});

test("commitCount counts commits in a..b", async () => {
  expect(await commitCount(repo.worktree, repo.baseSha, "HEAD")).toEqual({ ok: true, value: 3 });
  expect(await commitCount(repo.worktree, repo.pushedSha, "HEAD")).toEqual({ ok: true, value: 2 });
  expect(await commitCount(repo.worktree, "HEAD", "HEAD")).toEqual({ ok: true, value: 0 });
  const bad = await commitCount(repo.worktree, "no-such-ref", "HEAD");
  expect(bad.ok).toBe(false);
  if (!bad.ok) expect(bad.error.kind).toBe("git-failed");
});
