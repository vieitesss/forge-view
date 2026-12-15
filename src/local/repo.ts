// Read-only questions about a clone's checkout, remotes and worktrees.

import { basename, dirname } from "node:path";

import { gitText, type LocalResult } from "./git.ts";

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
