import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import { parsePatch } from "../diff.ts";
import {
  branchChanges,
  changedFiles,
  commitChanges,
  commitCount,
  commitsSince,
  defaultBranch,
  dirtyState,
  githubRemote,
  mainCheckout,
  mergeBase,
  refExists,
  resolveCommit,
  upstream,
  worktrees,
} from "./index.ts";
import { cloneRefs } from "./repo.ts";
import { throwawayRepo } from "./throwaway.ts";

const repo = throwawayRepo();
afterAll(() => repo.cleanup());

test("dirtyState separates staged, unstaged and untracked, and ignores what .gitignore excludes", async () => {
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

  const worst = await commitsSince(repo.worktree, null);
  expect(worst.ok).toBe(true);
  if (worst.ok) expect(worst.value.map((commit) => commit.headline)).toEqual(["three", "two", "one", "initial"]);

  const bad = await commitsSince(repo.worktree, "no-such-ref");
  expect(bad.ok).toBe(false);
  if (!bad.ok) expect(bad.error.kind).toBe("git-failed");
});

test("commitChanges reads one commit against its parent, or the empty tree for a root commit", async () => {
  const root = await commitChanges(repo.worktree, repo.baseSha);
  expect(root.ok).toBe(true);
  if (root.ok) expect(root.value.map((file) => file.path).sort()).toEqual([".gitignore", "README.md", "assets/logo.bin"]);

  const pushed = await commitChanges(repo.worktree, repo.pushedSha);
  expect(pushed.ok).toBe(true);
  if (pushed.ok) {
    expect(pushed.value.map((file) => file.path)).toEqual(["one.txt"]);
    expect(pushed.value[0]?.patch).toContain("+one");
  }
});

test("branchChanges diffs from the base to the working tree, and all of HEAD without a base", async () => {
  const whole = await branchChanges(repo.worktree, repo.baseSha);
  expect(whole.ok).toBe(true);
  if (whole.ok) {
    const paths = whole.value.map((file) => file.path);
    expect(paths).toContain("three.txt");
    expect(paths).toContain("untracked.txt");
  }
  const noBase = await branchChanges(repo.worktree, null);
  expect(noBase.ok).toBe(true);
  if (noBase.ok) expect(noBase.value.map((file) => file.path)).toContain("three.txt");
});

test("changedFiles between two refs gives GitHub-shaped patches and null for binary files", async () => {
  const result = await changedFiles(repo.worktree, repo.baseSha, "HEAD");
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const byPath = new Map(result.value.map((file) => [file.path, file]));
  expect([...byPath.keys()].sort()).toEqual(["README.md", "assets/logo.bin", "one.txt", "three.txt"]);
  expect(result.value).toHaveLength(4);

  for (const file of result.value) {
    if (file.patch === null) continue;
    expect(file.patch.startsWith("@@ ")).toBe(true);
    expect(file.patch).not.toContain("diff --git");
    expect(parsePatch(file.patch).some((row) => row.kind === "hunk")).toBe(true);
  }

  const readme = byPath.get("README.md")!;
  expect([readme.additions, readme.deletions]).toEqual([1, 0]);
  expect(parsePatch(readme.patch!).some((row) => row.kind === "add" && row.text === "two")).toBe(true);
  expect(byPath.get("assets/logo.bin")).toEqual({ path: "assets/logo.bin", additions: 0, deletions: 0, patch: null });
  expect(byPath.get("one.txt")?.additions).toBe(1);
  expect(byPath.get("three.txt")?.additions).toBe(1);
});

test("changedFiles against the working tree adds staged, unstaged and untracked files, not ignored ones", async () => {
  writeFileSync(join(repo.worktree, "image.bin"), Buffer.from([0, 1, 0]));
  const result = await changedFiles(repo.worktree, "HEAD", null);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const byPath = new Map(result.value.map((file) => [file.path, file]));
  expect([...byPath.keys()].sort()).toEqual(["README.md", "image.bin", "staged.txt", "untracked.txt"]);
  expect(byPath.has("ignored.txt")).toBe(false);
  expect(byPath.get("image.bin")).toEqual({ path: "image.bin", additions: 0, deletions: 0, patch: null });
  expect(parsePatch(byPath.get("README.md")!.patch!).some((row) => row.kind === "add" && row.text === "unstaged")).toBe(true);
  expect(parsePatch(byPath.get("staged.txt")!.patch!).filter((row) => row.kind === "add")).toEqual([
    { kind: "add", old: null, new: 1, text: "staged" },
  ]);
  expect(parsePatch(byPath.get("untracked.txt")!.patch!).filter((row) => row.kind === "add")).toEqual([
    { kind: "add", old: null, new: 1, text: "untracked" },
  ]);

  writeFileSync(join(repo.main, "fresh.txt"), "fresh\n");
  const untrackedOnly = await changedFiles(repo.main, "HEAD", null);
  expect(untrackedOnly.ok).toBe(true);
  if (untrackedOnly.ok) {
    expect(untrackedOnly.value.map((file) => file.path)).toEqual(["fresh.txt"]);
    expect(parsePatch(untrackedOnly.value[0]!.patch!)[1]).toEqual({ kind: "add", old: null, new: 1, text: "fresh" });
  }
});

test("changedFiles reads untracked symlinks as links to their target, never through them", async () => {
  symlinkSync("three.txt", join(repo.worktree, "link-to-file"));
  symlinkSync("../main/assets", join(repo.worktree, "link-to-dir"));
  const result = await changedFiles(repo.worktree, "HEAD", null);
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const byPath = new Map(result.value.map((file) => [file.path, file]));
  expect(byPath.get("link-to-file")).toEqual({
    path: "link-to-file",
    additions: 1,
    deletions: 0,
    patch: "@@ -0,0 +1,1 @@\n+three.txt\n\\ No newline at end of file",
  });
  expect(byPath.get("link-to-dir")).toEqual({
    path: "link-to-dir",
    additions: 1,
    deletions: 0,
    patch: "@@ -0,0 +1,1 @@\n+../main/assets\n\\ No newline at end of file",
  });
});

const snapshot = (root: string): Record<string, string> => {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        out[relative(root, full)] = createHash("sha256").update(readFileSync(full)).digest("hex");
      }
    }
  };
  walk(root);
  return out;
};

test("every read leaves refs, index and working trees byte-for-byte unchanged", async () => {
  const before = snapshot(repo.root);
  const results = [
    await mainCheckout(repo.worktree),
    await githubRemote(repo.main),
    await worktrees(repo.main),
    await cloneRefs(repo.main),
    await upstream(repo.worktree),
    await refExists(repo.worktree, repo.headSha),
    await resolveCommit(repo.worktree, repo.headSha),
    await defaultBranch(repo.main),
    await mergeBase(repo.worktree, "origin/main", "HEAD"),
    await commitCount(repo.worktree, repo.pushedSha, "HEAD"),
    await dirtyState(repo.worktree),
    await commitsSince(repo.worktree, repo.pushedSha),
    await changedFiles(repo.worktree, repo.baseSha, "HEAD"),
    await changedFiles(repo.worktree, "HEAD", null),
    await commitChanges(repo.worktree, repo.pushedSha),
    await commitChanges(repo.worktree, repo.baseSha),
    await branchChanges(repo.worktree, repo.baseSha),
    await branchChanges(repo.worktree, null),
  ];
  expect(results.every((result) => result.ok)).toBe(true);
  expect(snapshot(repo.root)).toEqual(before);
});
