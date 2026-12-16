// Read-only questions about a clone's checkout, remotes and worktrees.

import { basename, dirname } from "node:path";

import { failed, gitText, runGit, type LocalResult } from "./git.ts";

/** The main checkout of a clone, whether `path` is that checkout, a subfolder or a linked worktree. */
export async function mainCheckout(path: string): Promise<LocalResult<string>> {
  const common = await gitText(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!common.ok) return common;
  const dir = common.value.trim();
  return { ok: true, value: basename(dir) === ".git" ? dirname(dir) : dir };
}

const GITHUB_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** The `owner/name` a GitHub remote URL names, or null for any other URL. */
const githubRepoFromUrl = (url: string): string | null => {
  const trimmed = url.trim();
  const scp = /^(?:[^@/]+@)?github\.com:(.+)$/i.exec(trimmed);
  let path: string | null = null;
  if (scp) {
    path = scp[1] ?? null;
  } else {
    try {
      const parsed = new URL(trimmed);
      if (parsed.hostname === "github.com" || parsed.hostname === "www.github.com") path = parsed.pathname;
    } catch {
      // Not a URL: no GitHub remote.
    }
  }
  if (path === null) return null;
  const repo = path.replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/, "");
  return GITHUB_REPO.test(repo) ? repo : null;
};

/**
 * The clone's GitHub remote: `origin` when it is on GitHub, else the only other GitHub remote, else
 * null.
 */
export async function githubRemote(path: string): Promise<LocalResult<string | null>> {
  const remotes = await gitText(path, ["remote", "-v"]);
  if (!remotes.ok) return remotes;
  const fetchUrls = new Map<string, string>();
  for (const line of remotes.value.split(/\r?\n/)) {
    const match = /^(\S+)\t(.+?) \((fetch|push)\)$/.exec(line);
    if (match === null || match[3] !== "fetch") continue;
    const name = match[1] ?? "";
    if (!fetchUrls.has(name)) fetchUrls.set(name, match[2] ?? "");
  }
  const originUrl = fetchUrls.get("origin");
  const originRepo = originUrl === undefined ? null : githubRepoFromUrl(originUrl);
  if (originRepo !== null) return { ok: true, value: originRepo };

  const repos = new Set<string>();
  for (const [name, url] of fetchUrls) {
    if (name === "origin") continue;
    const repo = githubRepoFromUrl(url);
    if (repo !== null) repos.add(repo);
  }
  return { ok: true, value: repos.size === 1 ? [...repos][0]! : null };
}

/** One worktree of a clone, as `worktree list --porcelain` names it. */
export interface Worktree {
  path: string;
  /** Full HEAD commit sha. */
  head: string;
  /** Checked-out branch name, or null when HEAD is detached. */
  branch: string | null;
  /** Short sha to show for a detached HEAD, or null when on a branch. */
  detachedSha: string | null;
  /** Whether git marks the worktree prunable: its gitdir is gone, so no git command can run in it. */
  prunable: boolean;
}

/** Parses `git worktree list --porcelain` output into its worktrees, the main checkout first. */
export function parseWorktrees(output: string): Worktree[] {
  const list: Worktree[] = [];
  let current: { path?: string; head?: string; branch?: string; detached?: boolean; prunable?: boolean } = {};
  const flush = (): void => {
    if (current.path !== undefined && current.head !== undefined) {
      list.push({
        path: current.path,
        head: current.head,
        branch: current.branch ?? null,
        detachedSha: current.detached === true ? current.head.slice(0, 7) : null,
        prunable: current.prunable === true,
      });
    }
    current = {};
  };
  for (const line of output.split(/\r?\n/)) {
    if (line === "") {
      flush();
    } else if (line.startsWith("worktree ")) {
      current.path = line.slice("worktree ".length);
    } else if (line.startsWith("HEAD ")) {
      current.head = line.slice("HEAD ".length);
    } else if (line.startsWith("branch ")) {
      current.branch = line.slice("branch ".length).replace(/^refs\/heads\//, "");
    } else if (line === "detached") {
      current.detached = true;
    } else if (line === "prunable" || line.startsWith("prunable ")) {
      current.prunable = true;
    }
  }
  flush();
  return list;
}

/** Every worktree of the clone `path` belongs to, the main checkout first. */
export async function worktrees(path: string): Promise<LocalResult<Worktree[]>> {
  const out = await gitText(path, ["worktree", "list", "--porcelain"]);
  if (!out.ok) return out;
  return { ok: true, value: parseWorktrees(out.value) };
}

/** The worktree's upstream ref, such as `origin/main`, or null when it has none. */
export async function upstream(path: string): Promise<LocalResult<string | null>> {
  const run = await runGit(path, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
  if (!run.ok) return run;
  if (run.exitCode !== 0) return { ok: true, value: null };
  const value = run.stdout.trim();
  return { ok: true, value: value === "" ? null : value };
}

/** The branch `origin/HEAD` points at, such as `main`, or null when it is not set. */
export async function defaultBranch(path: string): Promise<LocalResult<string | null>> {
  const run = await runGit(path, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (!run.ok) return run;
  if (run.exitCode !== 0) return { ok: true, value: null };
  const ref = run.stdout.trim();
  const prefix = "refs/remotes/origin/";
  return { ok: true, value: ref.startsWith(prefix) ? ref.slice(prefix.length) : ref };
}

/** The commit `ref` resolves to in the clone's object store, or null when it does not name one. */
export async function resolveCommit(path: string, ref: string): Promise<LocalResult<string | null>> {
  const run = await runGit(path, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  if (!run.ok) return run;
  return { ok: true, value: run.exitCode === 0 ? run.stdout.trim() : null };
}

/** Whether `ref` resolves to a commit in the clone's object store. */
export async function refExists(path: string, ref: string): Promise<LocalResult<boolean>> {
  const resolved = await resolveCommit(path, ref);
  return resolved.ok ? { ok: true, value: resolved.value !== null } : resolved;
}

/** The merge-base of two refs, or null when they share no history. */
export async function mergeBase(path: string, a: string, b: string): Promise<LocalResult<string | null>> {
  const run = await runGit(path, ["merge-base", a, b]);
  if (!run.ok) return run;
  if (run.exitCode === 1) return { ok: true, value: null };
  if (run.exitCode !== 0) {
    return failed("git-failed", run.stderr.trim() || `git merge-base exited ${run.exitCode}`);
  }
  return { ok: true, value: run.stdout.trim() };
}

/** How many commits are in `a..b`: reachable from `b` and not from `a`. */
export async function commitCount(path: string, a: string, b: string): Promise<LocalResult<number>> {
  const out = await gitText(path, ["rev-list", "--count", `${a}..${b}`]);
  if (!out.ok) return out;
  const count = Number(out.value.trim());
  if (!Number.isInteger(count)) return failed("git-failed", `unexpected rev-list count: ${out.value.trim()}`);
  return { ok: true, value: count };
}
