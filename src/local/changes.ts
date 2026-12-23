// Read-only dirty state and local commit history for a worktree.

import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";

import type { ChangedFile, Commit } from "../github/index.ts";
import { failed, gitText, type LocalResult } from "./git.ts";
import { mapPool } from "./pool.ts";
import { githubRemote, resolveCommit } from "./repo.ts";

/** Whether a worktree has staged changes, unstaged changes or untracked files. */
interface DirtyState {
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  dirty: boolean;
}

/** The worktree's dirty state and the raw `git status` output it was read from. */
export interface WorktreeStatus {
  state: DirtyState;
  output: string;
}

const parseZList = (raw: string): string[] => raw.split("\0").filter((entry) => entry !== "");

/** Reads `git status --porcelain -z` once and separates staged, unstaged and untracked;
 * `.gitignore` decides what counts as untracked. */
export async function readStatus(path: string): Promise<LocalResult<WorktreeStatus>> {
  const out = await gitText(path, ["status", "--porcelain", "-z", "--untracked-files=normal", "--no-renames"]);
  if (!out.ok) return out;
  let staged = false;
  let unstaged = false;
  let untracked = false;
  for (const line of parseZList(out.value)) {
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
  return {
    ok: true,
    value: {
      state: { staged, unstaged, untracked, dirty: staged || unstaged || untracked },
      output: out.value,
    },
  };
}

/** What the files of a dirty worktree looked like on disk at one read, without their contents. */
export interface ContentsStamp {
  /** Moves whenever a file git lists as changed is written, replaced or deleted. */
  text: string;
  /** When the last of those files changed, in milliseconds; 0 when there is none. */
  changedAt: number;
}

/** Whether a `git status -z` record names a file that is gone from disk. Its path is not read: a
 * folder above it may have become a symlink that leads out of the worktree. */
const isDeleted = (record: string): boolean => {
  const code = record.slice(0, 2);
  // A conflict (`U`) can leave the file in place though one side deleted it.
  return code.includes("D") && !code.includes("U");
};

/**
 * Stamps the files `status` (the output of `readStatus`) lists as changed, reading their size and
 * times but never their contents and never through a symlink.
 */
export async function contentsStamp(path: string, status: string): Promise<LocalResult<ContentsStamp>> {
  const records = parseZList(status).filter((record) => !isDeleted(record));
  let paths = records.map((record) => record.slice(3));
  // Status names an untracked folder alone; the page shows the files in it.
  if (paths.some((each) => each.endsWith("/"))) {
    const untracked = await gitText(path, ["ls-files", "--others", "--exclude-standard", "-z"]);
    if (!untracked.ok) return untracked;
    paths = [...paths, ...parseZList(untracked.value)].filter((each) => !each.endsWith("/"));
  }
  let changedAt = 0;
  // Awaited rather than `lstatSync`, so thousands of files do not hold up a key press.
  const lines = await mapPool(paths, async (each) => {
    try {
      const entry = await lstat(join(path, each), { bigint: true });
      changedAt = Math.max(changedAt, Number(entry.ctimeNs / 1_000_000n));
      return `${each}\0${entry.ino} ${entry.size} ${entry.mtimeNs} ${entry.ctimeNs}`;
    } catch {
      return `${each}\0gone`;
    }
  });
  return { ok: true, value: { text: lines.join("\0"), changedAt } };
}

const COMMIT_FORMAT = "%H%x00%an%x00%cI%x00%s";

/** The empty tree's sha: what a root commit's changes are diffed against. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** Commits reachable from HEAD and not from `from`, newest first, in the GitHub commit shape. With no
 * `from`, every commit reachable from HEAD is listed. */
export async function commitsSince(path: string, from: string | null): Promise<LocalResult<Commit[]>> {
  const range = from === null ? "HEAD" : `${from}..HEAD`;
  const out = await gitText(path, ["log", `--format=${COMMIT_FORMAT}`, range]);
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

const DIFF_FLAGS = ["--no-color", "--no-ext-diff", "--no-textconv", "--unified=3", "--find-renames"];

/** The changed file paths from `git diff --name-status -z`, renaming entries to their new path. */
const parseNameStatus = (raw: string): string[] => {
  const tokens = raw.split("\0");
  if (tokens[tokens.length - 1] === "") tokens.pop();
  const paths: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    const status = tokens[i++] ?? "";
    if (status.startsWith("R") || status.startsWith("C")) {
      const newPath = tokens[i + 1];
      i += 2;
      if (newPath !== undefined) paths.push(newPath);
    } else {
      const path = tokens[i++];
      if (path !== undefined) paths.push(path);
    }
  }
  return paths;
};

/** Splits one unified diff into per-file sections, each without its `diff --git` header line. */
const diffSections = (diff: string): string[][] => {
  const lines = diff.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  const sections: string[][] = [];
  let current: string[] | null = null;
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      current = [];
      sections.push(current);
    } else if (current !== null) {
      current.push(line);
    }
  }
  return sections;
};

const isBinarySection = (section: string[]): boolean =>
  section.some((line) => line.startsWith("Binary files ") || line.startsWith("GIT binary patch"));

/** One changed file mapped from its diff section, keeping only the hunk text GitHub patches hold. */
const fromSection = (path: string, section: string[] | undefined): ChangedFile => {
  if (section === undefined || isBinarySection(section)) return { path, additions: 0, deletions: 0, patch: null };
  const hunkAt = section.findIndex((line) => line.startsWith("@@ "));
  if (hunkAt === -1) return { path, additions: 0, deletions: 0, patch: null };
  const hunkLines = section.slice(hunkAt);
  while (hunkLines[hunkLines.length - 1] === "") hunkLines.pop();
  let additions = 0;
  let deletions = 0;
  for (const line of hunkLines) {
    if (line.startsWith("+")) additions++;
    else if (line.startsWith("-")) deletions++;
  }
  return { path, additions, deletions, patch: hunkLines.join("\n") };
};

/** One commit's changed files against its parent, or against the empty tree for a root commit. */
export async function commitChanges(path: string, sha: string): Promise<LocalResult<ChangedFile[]>> {
  const parent = await resolveCommit(path, `${sha}^`);
  if (!parent.ok) return parent;
  return changedFiles(path, parent.value ?? EMPTY_TREE, sha);
}

/** Text as GitHub would show it: one hunk of additions, null when empty. */
const addedText = (path: string, text: string): ChangedFile => {
  if (text === "") return { path, additions: 0, deletions: 0, patch: null };
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  const body = lines.map((line) => `+${line}`);
  if (!text.endsWith("\n")) body.push("\\ No newline at end of file");
  return {
    path,
    additions: lines.length,
    deletions: 0,
    patch: [`@@ -0,0 +1,${lines.length} @@`, ...body].join("\n"),
  };
};

/** An untracked entry as GitHub would show it: a symlink's target as one added line, a regular
 * file's text, and no patch for binary, empty, non-regular or unreadable entries. */
const untrackedFile = (root: string, path: string): ChangedFile => {
  const noPatch = { path, additions: 0, deletions: 0, patch: null };
  const full = join(root, path);
  try {
    const entry = lstatSync(full);
    if (entry.isSymbolicLink()) return addedText(path, readlinkSync(full));
    if (!entry.isFile()) return noPatch;
    const bytes = readFileSync(full);
    if (bytes.includes(0)) return noPatch;
    return addedText(path, bytes.toString("utf8").replace(/\r\n/g, "\n"));
  } catch {
    return noPatch;
  }
};

/**
 * Changed files with GitHub-shaped patches. `to` names the second ref, or null for the working tree;
 * a working-tree diff also adds untracked files as new files.
 */
export async function changedFiles(path: string, from: string, to: string | null): Promise<LocalResult<ChangedFile[]>> {
  const range = to === null ? [from] : [from, to];
  const list = await gitText(path, ["diff", ...DIFF_FLAGS, "--name-status", "-z", ...range]);
  if (!list.ok) return list;
  const diff = await gitText(path, ["diff", ...DIFF_FLAGS, ...range]);
  if (!diff.ok) return diff;
  const paths = parseNameStatus(list.value);
  const sections = diffSections(diff.value);
  if (paths.length !== sections.length) {
    return failed("git-failed", `git diff listed ${paths.length} files but drew ${sections.length}`);
  }
  const files = paths.map((file, index) => fromSection(file, sections[index]));
  if (to !== null) return { ok: true, value: files };

  const untracked = await gitText(path, ["ls-files", "--others", "--exclude-standard", "--full-name", "-z"]);
  if (!untracked.ok) return untracked;
  const root = await gitText(path, ["rev-parse", "--show-toplevel"]);
  if (!root.ok) return root;
  for (const file of parseZList(untracked.value)) files.push(untrackedFile(root.value.trim(), file));
  return { ok: true, value: files };
}

/** The branch's whole change: from its base to the working tree, or all of HEAD when it has no base. */
export async function branchChanges(path: string, base: string | null): Promise<LocalResult<ChangedFile[]>> {
  return changedFiles(path, base ?? EMPTY_TREE, null);
}
