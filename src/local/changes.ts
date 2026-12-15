// Read-only dirty state and local commit history for a worktree.

import type { Commit } from "../github/index.ts";
import { gitText, type LocalResult } from "./git.ts";
import { githubRemote } from "./repo.ts";

/** Whether a worktree has staged changes, unstaged changes or untracked files. */
export interface DirtyState {
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  dirty: boolean;
}

/** The worktree's dirty state; `.gitignore` decides what counts as untracked. */
export async function dirtyState(path: string): Promise<LocalResult<DirtyState>> {
  const out = await gitText(path, ["status", "--porcelain", "--untracked-files=normal"]);
  if (!out.ok) return out;
  let staged = false;
  let unstaged = false;
  let untracked = false;
  for (const line of out.value.split(/\r?\n/)) {
    if (line.length < 2) continue;
    const index = line[0];
    const worktree = line[1];
    if (index === "?" && worktree === "?") {
      untracked = true;
      continue;
    }
    if (index !== " ") staged = true;
    if (worktree !== " ") unstaged = true;
  }
  return { ok: true, value: { staged, unstaged, untracked, dirty: staged || unstaged || untracked } };
}

const COMMIT_FORMAT = "%H%x00%an%x00%cI%x00%s";

/** Commits reachable from HEAD and not from `from`, newest first, in the GitHub commit shape. */
export async function commitsSince(path: string, from: string): Promise<LocalResult<Commit[]>> {
  const out = await gitText(path, ["log", `--format=${COMMIT_FORMAT}`, `${from}..HEAD`]);
  if (!out.ok) return out;
  const remote = await githubRemote(path);
  if (!remote.ok) return remote;
  const commits: Commit[] = [];
  for (const line of out.value.split("\n")) {
    if (line === "") continue;
    const [oid = "", author = "", committedDate = "", headline = ""] = line.split("\0");
    if (oid === "") continue;
    commits.push({
      oid,
      abbreviatedOid: oid.slice(0, 7),
      headline,
      author: author === "" ? null : author,
      committedDate,
      url: remote.value === null ? "" : `https://github.com/${remote.value}/commit/${oid}`,
    });
  }
  return { ok: true, value: commits };
}
