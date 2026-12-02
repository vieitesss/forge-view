// The Repo page: one Tracked Repository's open PRs and open issues, one tab each. Pure HTML
// from a cached listing; the server decides when to send it (see server.ts).

import type { Item, ItemKind, ListedPR, RepoItems } from "../github/index.ts";
import type { Cached } from "../store/index.ts";
import { avatar } from "./avatar.ts";
import { ago, flags } from "./home.ts";
import { ISSUE_ICON, PR_DRAFT_ICON, PR_ICON } from "./icons.ts";
import { esc, itemHref } from "./layout.ts";

const ICON: Record<ItemKind, string> = { pr: PR_ICON, issue: ISSUE_ICON };

/** One row: state icon, #n, title, author, updated. A PR row also carries Home's flags. */
function row(item: Item, now: number, flagSlots: string): string {
  const state = item.isDraft ? "draft" : `state-${item.state.toLowerCase()}`;
  const icon = item.isDraft ? PR_DRAFT_ICON : ICON[item.kind];
  return `<div class="pr-row">
    <span class="pr-icon ${state}">${icon}</span><span class="pr-num">#${item.number}</span>
    <a class="pr-title item-ref" href="${esc(itemHref(item.repo, item.number))}" data-gh-item="${esc(`${item.repo}#${item.number}`)}">${esc(item.title)}</a>
    ${flagSlots}<span class="pr-author">${item.author ? avatar(item.author) : "ghost"}</span>
    <time class="pr-updated" datetime="${esc(item.updatedAt)}" title="${esc(item.updatedAt)}">${esc(ago(item.updatedAt, now))}</time></div>`;
}

const muted = (line: string): string => `<p class="muted">${line}</p>`;

const prList = (prs: ListedPR[], now: number): string =>
  prs.length ? prs.map((pr) => row(pr, now, flags(pr))).join("") : muted("No open pull requests.");

const issueList = (issues: Item[], now: number): string =>
  issues.length ? issues.map((issue) => row(issue, now, "")).join("") : muted("No open issues.");

/** A tab; the count is absent while the repository has no cached listing to count. */
const tab = (name: string, label: string, count: number | null): string =>
  `<a class="tab" data-tab="${name}" href="#${name}">${label}${count === null ? "" : ` <span class="count">(${count})</span>`}</a>`;

/**
 * The page body for a repository: its name as the way to GitHub, the two tabs, the poller's
 * last error for it, and the lists. Without a cached listing the lists are empty: the poller
 * has not answered yet.
 */
export function repoPage(repo: string, cached: Cached<RepoItems> | null, error: string | null, now: number): string {
  const name = cached?.value.repo ?? repo;
  const url = cached?.value.url ?? `https://github.com/${repo}`;
  const prs = cached ? cached.value.openPRs.length : null;
  const issues = cached ? cached.value.openIssues.length : null;
  return `<div id="repo-page" data-repo="${esc(repo)}">
  <div class="item-sticky">
    <h1><a class="repo-name" href="${esc(url)}" target="_blank" rel="noreferrer">${esc(name)}</a></h1>
    <nav class="tabs" aria-label="Repository views">${tab("prs", "Pull requests", prs)}${tab("issues", "Issues", issues)}</nav>
  </div>
  ${error ? `<p class="repo-error">could not refresh: ${esc(error)}</p>` : ""}
  <div class="tab-pane" data-pane="prs">${cached ? prList(cached.value.openPRs, now) : ""}</div>
  <div class="tab-pane" data-pane="issues">${cached ? issueList(cached.value.openIssues, now) : ""}</div>
</div>`;
}

/** What stands in for a repository with no cached listing: the poller's answer replaces it. */
export const repoSkeleton = (repo: string): string =>
  `<div id="repo-page" data-repo="${esc(repo)}"><div class="item-sticky"><div class="skel head"></div></div>` +
  `<div class="skel"></div><div class="skel w60"></div></div>`;

/** A repository outside the Allowlist: its name and the way to GitHub, nothing fetched. */
export const untrackedRepo = (repo: string): string =>
  `<h1>${esc(repo)}</h1><p class="muted">Not a tracked repository</p>` +
  `<p><a class="gh" href="https://github.com/${esc(repo)}" target="_blank" rel="noreferrer">open on GitHub ↗</a></p>`;
