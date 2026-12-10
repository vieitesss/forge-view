// The Repo page: one Tracked Repository's PRs and issues, one tab each, with an Open / Closed
// switch per tab. Pure HTML from a cached listing; the server decides when to send it (see
// server.ts): the document carries the list the owner lands on, and the other three follow as
// sections, so a page paints one list instead of four.

import type { Item, ListedPR, RepoItems } from "../github/index.ts";
import type { Cached } from "../store/index.ts";
import { ago } from "../home.ts";
import { CLOSED_WINDOW, NO_CLOSED_ISSUES, NO_CLOSED_PRS, NO_OPEN_ISSUES, NO_OPEN_PRS } from "../repo.ts";
import { avatar } from "./avatar.ts";
import { itemIcon, itemStateClass } from "./badge.ts";
import { flags, titleAnchor } from "./home.ts";
import { GH_LINK_ATTRS } from "./gh-link.ts";
import { html, type Child, type SafeHtml } from "./html.ts";
import { trackAction } from "./layout.ts";

/** One row: state icon, #n, title, author, updated. A PR row also carries Home's flags. */
function row(item: Item, now: number, flagSlots: Child): SafeHtml {
  return html`<div class="pr-row">
    <span class="pr-icon ${itemStateClass(item)}">${itemIcon(item)}</span><a class="pr-num" href="${item.url}" target="_blank" rel="noreferrer">#${item.number}</a>
    ${titleAnchor(item)}
    ${flagSlots}<span class="pr-author">${item.author ? avatar(item.author) : "ghost"}</span>
    <time class="pr-updated" datetime="${item.updatedAt}" title="${item.updatedAt}">${ago(item.updatedAt, now)}</time></div>`;
}

const muted = (line: string): SafeHtml => html`<p class="muted">${line}</p>`;

/** What the closed lists hold, said once under each: the cache keeps no further back. */
const WINDOW_LINE = muted(CLOSED_WINDOW);

const openPRs = (prs: ListedPR[], now: number): SafeHtml =>
  prs.length ? html`${prs.map((pr) => row(pr, now, flags(pr)))}` : muted(NO_OPEN_PRS);

const openIssues = (issues: Item[], now: number): SafeHtml =>
  issues.length ? html`${issues.map((issue) => row(issue, now, null))}` : muted(NO_OPEN_ISSUES);

const closedPRs = (prs: Item[], now: number): SafeHtml =>
  prs.length
    ? html`${prs.map((pr) => row(pr, now, null))}${WINDOW_LINE}`
    : html`${muted(NO_CLOSED_PRS)}${WINDOW_LINE}`;

const closedIssues = (issues: Item[], now: number): SafeHtml =>
  issues.length
    ? html`${issues.map((issue) => row(issue, now, null))}${WINDOW_LINE}`
    : html`${muted(NO_CLOSED_ISSUES)}${WINDOW_LINE}`;

/** One option of a tab's switch: its own count, and the hash that selects it. */
const option = (tab: string, list: Side, count: number): SafeHtml =>
  html`<a class="switch" data-list="${list}" href="#${tab}${list === "closed" ? "-closed" : ""}"><span class="count">${count}</span> ${list === "closed" ? "Closed" : "Open"}</a>`;

/** GitHub's two-option toggle above a list: the tab's Open count, then its Closed count. */
const listSwitch = (tab: string, open: number, closed: number, label: string): SafeHtml =>
  html`<div class="list-switch" role="group" aria-label="${label}">${option(tab, "open", open)}${option(tab, "closed", closed)}</div>`;

/** A tab; the count is absent while the repository has no cached listing to count. */
const tab = (name: string, label: string, count: number | null): SafeHtml =>
  html`<a class="tab" data-tab="${name}" href="#${name}">${label}${count !== null && html` <span class="count">(${count})</span>`}</a>`;

/** The two tabs, and each tab's two sides. */
type Tab = "prs" | "issues";
type Side = "open" | "closed";

/** The list the document carries: the one the page lands on, and what an empty hash selects. */
const FIRST: { tab: Tab; list: Side } = { tab: "prs", list: "open" };

/** One list's rows, from the listing the server already read: the page's own, or one the stream carries. */
const rowsOf = (listing: RepoItems, tab: Tab, side: Side, now: number): SafeHtml => {
  if (tab === "prs") return side === "open" ? openPRs(listing.openPRs, now) : closedPRs(listing.closedPRsLast30Days, now);
  return side === "open" ? openIssues(listing.openIssues, now) : closedIssues(listing.closedLast30Days, now);
};

/** What stands in a list the document left out until its own section lands: the rows' shape, greyed. */
const LIST_SKELETON = html`<div class="skel"></div><div class="skel"></div><div class="skel w60"></div>`;

/** Whether the document carries this list's rows itself, or draws a skeleton for the section that has them. */
const carried = (tab: Tab, side: Side): boolean => tab === FIRST.tab && side === FIRST.list;

/** One list's slot: the rows the document carries, or the skeleton its section replaces in place. */
const listSlot = (tab: Tab, side: Side, cached: Cached<RepoItems> | null, now: number): SafeHtml =>
  html`<div class="repo-list" data-list="${side}"${!carried(tab, side) && html` data-waiting`}>${listOf(tab, side, cached, now)}</div>`;

/** One list of a pane, or the skeleton its section will replace. */
const listOf = (tab: Tab, side: Side, cached: Cached<RepoItems> | null, now: number): Child => {
  if (!cached) return null;
  return carried(tab, side) ? rowsOf(cached.value, tab, side, now) : LIST_SKELETON;
};

/** One tab pane: the switch, then the open list and the closed list, only one of them shown. */
const pane = (tab: Tab, label: string, cached: Cached<RepoItems> | null, counts: [number, number] | null, now: number): SafeHtml =>
  html`<div class="tab-pane" data-pane="${tab}">${counts && html`${listSwitch(tab, counts[0], counts[1], label)}${listSlot(tab, "open", cached, now)}${listSlot(tab, "closed", cached, now)}`}</div>`;

/** One list the document left out: the pane it belongs to, the side, and the rows that fill it. */
export interface RepoList {
  tab: Tab;
  list: Side;
  html: SafeHtml;
}

/**
 * The lists the document does not carry, in the order the page draws them. The server streams
 * one section each, from the listing it already holds: filling them in costs no second read.
 */
export function repoStreamedLists(cached: Cached<RepoItems> | null, now: number): RepoList[] {
  if (!cached) return [];
  const waiting: Array<{ tab: Tab; list: Side }> = [
    { tab: "prs", list: "closed" },
    { tab: "issues", list: "open" },
    { tab: "issues", list: "closed" },
  ];
  return waiting.map(({ tab, list }) => ({ tab, list, html: rowsOf(cached.value, tab, list, now) }));
}

/**
 * The page body for a repository: its name as the way to GitHub, the two tabs, the poller's
 * last error for it, and the list the page lands on; the other three wait as skeletons for
 * `repoStreamedLists`. Without a cached listing the lists are empty: the poller has not
 * answered yet.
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
  ${pane("prs", "Pull request state", cached, cached ? [cached.value.openPRs.length, cached.value.closedPRsLast30Days.length] : null, now)}
  ${pane("issues", "Issue state", cached, cached ? [cached.value.openIssues.length, cached.value.closedLast30Days.length] : null, now)}
</div>`;
}

/** What stands in for a repository with no cached listing: the poller's answer replaces it. */
export const repoSkeleton = (repo: string): SafeHtml =>
  html`<div id="repo-page" data-repo="${repo}" data-waiting><div class="item-sticky"><div class="skel head"></div></div><div class="skel"></div><div class="skel w60"></div></div>`;

/** A repository outside the Allowlist: its name, the way to GitHub and the way to track it. */
export const untrackedRepo = (repo: string): SafeHtml =>
  html`<h1>${repo}</h1><p class="muted">Not a tracked repository</p><p>${trackAction(repo, null)}</p><p><a class="gh" href="https://github.com/${repo}" target="_blank" rel="noreferrer" ${GH_LINK_ATTRS}>open on GitHub ↗</a></p>`;
