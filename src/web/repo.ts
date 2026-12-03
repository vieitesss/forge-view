// The Repo page: one Tracked Repository's PRs and issues, one tab each, with an Open / Closed
// switch per tab. Pure HTML from a cached listing; the server decides when to send it (see
// server.ts).

import type { Item, ListedPR, PullRequest, RepoItems } from "../github/index.ts";
import type { Cached } from "../store/index.ts";
import { avatar } from "./avatar.ts";
import { ago, flags } from "./home.ts";
import { GH_LINK_ATTRS } from "./gh-link.ts";
import { html, type Child, type SafeHtml } from "./html.ts";
import { ISSUE_CLOSED_ICON, ISSUE_ICON, MERGED_ICON, PR_CLOSED_ICON, PR_DRAFT_ICON, PR_ICON } from "./icons.ts";
import { itemHref } from "./layout.ts";

/** One row: state icon, #n, title, author, updated. A PR row also carries Home's flags. */
function row(item: Item, now: number, flagSlots: Child, icon: SafeHtml): SafeHtml {
  // A draft PR can still be closed unmerged; GitHub then shows it as closed, not as a draft.
  const state = item.state === "OPEN" && item.isDraft ? "draft" : `state-${item.state.toLowerCase()}`;
  return html`<div class="pr-row">
    <span class="pr-icon ${state}">${icon}</span><a class="pr-num" href="${item.url}" target="_blank" rel="noreferrer">#${item.number}</a>
    <a class="pr-title item-ref" href="${itemHref(item.repo, item.number)}" data-gh-item="${`${item.repo}#${item.number}`}">${item.title}</a>
    ${flagSlots}<span class="pr-author">${item.author ? avatar(item.author) : "ghost"}</span>
    <time class="pr-updated" datetime="${item.updatedAt}" title="${item.updatedAt}">${ago(item.updatedAt, now)}</time></div>`;
}

const muted = (line: string): SafeHtml => html`<p class="muted">${line}</p>`;

/** What the closed lists hold, said once under each: the cache keeps no further back. */
const WINDOW_LINE = muted("Merged or closed in the last 30 days.");

const openPRs = (prs: ListedPR[], now: number): SafeHtml =>
  prs.length
    ? html`${prs.map((pr) => row(pr, now, flags(pr), pr.isDraft ? PR_DRAFT_ICON : PR_ICON))}`
    : muted("No open pull requests.");

const openIssues = (issues: Item[], now: number): SafeHtml =>
  issues.length ? html`${issues.map((issue) => row(issue, now, null, ISSUE_ICON))}` : muted("No open issues.");

const closedPRs = (prs: PullRequest[], now: number): SafeHtml =>
  prs.length
    ? html`${prs.map((pr) => row(pr, now, null, pr.state === "MERGED" ? MERGED_ICON : PR_CLOSED_ICON))}${WINDOW_LINE}`
    : html`${muted("No pull requests merged or closed in the last 30 days.")}${WINDOW_LINE}`;

const closedIssues = (issues: Item[], now: number): SafeHtml =>
  issues.length
    ? html`${issues.map((issue) => row(issue, now, null, ISSUE_CLOSED_ICON))}${WINDOW_LINE}`
    : html`${muted("No issues closed in the last 30 days.")}${WINDOW_LINE}`;

/** One option of a tab's switch: its own count, and the hash that selects it. */
const option = (tab: string, list: "open" | "closed", count: number): SafeHtml =>
  html`<a class="switch" data-list="${list}" href="#${tab}${list === "closed" ? "-closed" : ""}"><span class="count">${count}</span> ${list === "closed" ? "Closed" : "Open"}</a>`;

/** GitHub's two-option toggle above a list: the tab's Open count, then its Closed count. */
const listSwitch = (tab: string, open: number, closed: number, label: string): SafeHtml =>
  html`<div class="list-switch" role="group" aria-label="${label}">${option(tab, "open", open)}${option(tab, "closed", closed)}</div>`;

/** A tab; the count is absent while the repository has no cached listing to count. */
const tab = (name: string, label: string, count: number | null): SafeHtml =>
  html`<a class="tab" data-tab="${name}" href="#${name}">${label}${count !== null && html` <span class="count">(${count})</span>`}</a>`;

/** One tab pane: the switch, then the open list and the closed list, only one of them shown. */
const pane = (tab: string, label: string, open: Child, closed: Child, counts: [number, number] | null): SafeHtml =>
  html`<div class="tab-pane" data-pane="${tab}">${counts && html`${listSwitch(tab, counts[0], counts[1], label)}<div class="repo-list" data-list="open">${open}</div><div class="repo-list" data-list="closed">${closed}</div>`}</div>`;

/**
 * The page body for a repository: its name as the way to GitHub, the two tabs, the poller's
 * last error for it, and the lists. Without a cached listing the lists are empty: the poller
 * has not answered yet.
 */
export function repoPage(repo: string, cached: Cached<RepoItems> | null, error: string | null, now: number): SafeHtml {
  const name = cached?.value.repo ?? repo;
  const url = cached?.value.url ?? `https://github.com/${repo}`;
  const prs = cached ? cached.value.openPRs.length : null;
  const issues = cached ? cached.value.openIssues.length : null;
  return html`<div id="repo-page" data-repo="${repo}">
  <div class="item-sticky">
    <h1><a class="repo-name" href="${url}" target="_blank" rel="noreferrer" ${GH_LINK_ATTRS}>${name}</a></h1>
    <nav class="tabs" aria-label="Repository views">${tab("prs", "Pull requests", prs)}${tab("issues", "Issues", issues)}</nav>
  </div>
  ${error && html`<p class="repo-error">could not refresh: ${error}</p>`}
  ${pane(
    "prs",
    "Pull request state",
    cached && openPRs(cached.value.openPRs, now),
    cached && closedPRs(cached.value.closedPRsLast30Days, now),
    cached ? [cached.value.openPRs.length, cached.value.closedPRsLast30Days.length] : null,
  )}
  ${pane(
    "issues",
    "Issue state",
    cached && openIssues(cached.value.openIssues, now),
    cached && closedIssues(cached.value.closedLast30Days, now),
    cached ? [cached.value.openIssues.length, cached.value.closedLast30Days.length] : null,
  )}
</div>`;
}

/** What stands in for a repository with no cached listing: the poller's answer replaces it. */
export const repoSkeleton = (repo: string): SafeHtml =>
  html`<div id="repo-page" data-repo="${repo}"><div class="item-sticky"><div class="skel head"></div></div><div class="skel"></div><div class="skel w60"></div></div>`;

/** A repository outside the Allowlist: its name and the way to GitHub, nothing fetched. */
export const untrackedRepo = (repo: string): SafeHtml =>
  html`<h1>${repo}</h1><p class="muted">Not a tracked repository</p><p><a class="gh" href="https://github.com/${repo}" target="_blank" rel="noreferrer" ${GH_LINK_ATTRS}>open on GitHub ↗</a></p>`;
