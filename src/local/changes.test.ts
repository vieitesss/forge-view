import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { commitsSince, dirtyState } from "./index.ts";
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

test("dirtyState separates staged, unstaged and untracked, and ignores what .gitignore excludes", async () => {
  const repo = tempRepo();
  expect(await dirtyState(repo.worktree)).toEqual({
    ok: true,
    value: { staged: true, unstaged: true, untracked: true, dirty: true },
  });
  expect(await dirtyState(repo.main)).toEqual({
    ok: true,
    value: { staged: false, unstaged: false, untracked: false, dirty: false },
  });
  writeFileSync(join(repo.main, "ignored.txt"), "ignored\n");
  expect(await dirtyState(repo.main)).toEqual({
    ok: true,
    value: { staged: false, unstaged: false, untracked: false, dirty: false },
  });
});

test("commitsSince lists local commits newest first in the GitHub commit shape", async () => {
  const repo = tempRepo();
  const result = await commitsSince(repo.worktree, repo.pushedSha);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.map((commit) => commit.oid)).toEqual(repo.localShas);
  expect(result.value.map((commit) => commit.headline)).toEqual(["three", "two"]);
  const newest = result.value[0]!;
  expect(newest.abbreviatedOid).toBe(newest.oid.slice(0, 7));
  expect(newest.author).toBe("Owner");
  expect(newest.committedDate).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  expect(newest.url).toBe(`https://github.com/${repo.remote}/commit/${newest.oid}`);

  const all = await commitsSince(repo.worktree, repo.baseSha);
  expect(all.ok).toBe(true);
  if (all.ok) expect(all.value.map((commit) => commit.headline)).toEqual(["three", "two", "one"]);
  expect(await commitsSince(repo.worktree, repo.headSha)).toEqual({ ok: true, value: [] });

  const bad = await commitsSince(repo.worktree, "no-such-ref");
  expect(bad.ok).toBe(false);
  if (!bad.ok) expect(bad.error.kind).toBe("git-failed");
});
