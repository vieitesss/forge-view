import { afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { githubRemote, mainCheckout } from "./index.ts";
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
