// The Item page: a sticky header with tabs, then Overview (graph slot, body) and
// History. Pure HTML from an `ItemDetail`; the server decides when to send it (see server.ts).

import type { CheckRun, Comment, Commit, Item, ItemDetail, MergeState, Review, ReviewDecision, ReviewThread } from "../github/index.ts";
import type { AgentPanelParts } from "./agent-panel.ts";
import { avatar } from "./avatar.ts";
import { itemBadge, itemIcon, itemStateClass } from "./badge.ts";
import { copilotSlot } from "./copilot.ts";
import { diffPane } from "./diff.ts";
import { GH_LINK_ATTRS } from "./gh-link.ts";
import { graphSlot, type GraphData } from "./graph.ts";
import { html, raw, type Child, type SafeHtml } from "./html.ts";
import { CONFLICT_ICON, SYNC_ICON } from "./icons.ts";
import { trackAction } from "./layout.ts";
import { localLinks } from "./markdown.ts";
import { flag, reviewFlag } from "./review.ts";

// GitHub sends UTC instants, and pinning the zone keeps a stamp from drifting with the reader's.
const dayFmt = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const stampFmt = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", hourCycle: "h23", timeZone: "UTC" });
/** A timestamp Intl cannot read leaves its slot empty rather than failing the whole page. */
const at = (fmt: Intl.DateTimeFormat, iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : fmt.format(date);
};
const when = (iso: string): string => at(stampFmt, iso);
const updatedOn = (iso: string): string => at(dayFmt, iso);

const userLink = (login: string | null): SafeHtml =>
  login
    ? html`<a class="user-ref" href="https://github.com/${login}" target="_blank" rel="noreferrer">${avatar(login)}</a>`
    : html`<span class="muted">ghost</span>`;

const ghLink = (url: string, label: Child = "↗"): SafeHtml =>
  html`<a class="gh" href="${url}" target="_blank" rel="noreferrer">${label}</a>`;

/**
 * The page's stand-in while the Item is fetched: its name and skeleton lines, plus the header
 * the store's summary already knows, so an Item never listed still shows what it is.
 */
export const itemSkeleton = (title: string, summary: Item | null = null): SafeHtml => {
  const head = html`<div class="item-head">${summary ? summaryHeader(summary) : html`<h1 id="item-title">${title}</h1>`}</div>`;
  const bar = summary && html`<div class="item-sticky item-bar">${compactBar(summary)}</div>`;
  return html`<div id="item-page">${head}${bar}<div class="skel"></div><div class="skel w60"></div><div class="skel"></div></div>`;
};

/** What a summary alone can say about an Item: its kind and state, its number, and its title. */
const summaryHeader = (item: Item): SafeHtml => html`<div class="row" id="item-meta">${itemBadge(item)}<a class="gh-ref" href="${item.url}" target="_blank" rel="noreferrer" ${GH_LINK_ATTRS}>${item.repo}#${item.number}</a></div><h1 id="item-title">${item.title}</h1>`;

/**
 * The line that stays pinned once the head above the tabs has scrolled away: the Item's state, its
 * number and its title in one ellipsised row, shaped like a Home PR row. Hidden until the client
 * sees the whole head leave the viewport, and hidden from screen readers always: it repeats the
 * title and the number the page already says.
 */
const compactBar = (item: Item): SafeHtml =>
  html`<div class="item-compact" aria-hidden="true"><span class="pr-icon ${itemStateClass(item)}">${itemIcon(item)}</span><span class="pr-num">#${item.number}</span><span class="pr-title">${item.title}</span></div>`;

/** A PR GitHub cannot merge: its words, and the page where a person resolves it. */
const conflictNote = (url: string): SafeHtml =>
  html`<a class="branch-conflict" href="${url}/conflicts" target="_blank" rel="noreferrer">${CONFLICT_ICON}Conflicts with base</a>`;

/** One click merges the base branch in, as GitHub's own "Update branch" does: no menu, no confirm. */
const updateButton = (repo: string, number: number): SafeHtml =>
  html`<button class="branch-update" type="button" data-update-branch="${`${repo}#${number}`}" title="Update branch" aria-label="Update branch">${SYNC_ICON}Update branch</button><span class="branch-error" role="status"></span>`;

/**
 * The merge state's slot: GitHub's page for a conflict a person resolves by hand, and the
 * one-click update for a branch behind its base. Only an open PR has a branch to bring up to
 * date, and a detail cached before the merge state was fetched has none at all.
 */
function mergeNote(detail: ItemDetail): SafeHtml | null {
  const { item, merge } = detail;
  const open = item.state === "OPEN";
  const conflict = open && merge?.mergeable === "CONFLICTING" ? conflictNote(item.url) : null;
  const update =
    open && merge != null && merge.mergeable !== "CONFLICTING" && merge.viewerCanUpdateBranch && merge.status === "BEHIND"
      ? updateButton(item.repo, item.number)
      : null;
  return conflict || update ? html`${conflict}${update}` : null;
}

/**
 * The reviewers whose latest verdict is the decision GitHub reports on this PR, first seen
 * first. The page already holds its reviews (History), so they cost nothing more.
 */
function reviewersOf(reviews: Review[], decision: ReviewDecision | null): string[] {
  const latest = new Map<string, { at: string; state: Review["state"] }>();
  for (const review of reviews) {
    if (review.author === null || (review.state !== "APPROVED" && review.state !== "CHANGES_REQUESTED")) continue;
    const seen = latest.get(review.author);
    if (!seen || review.submittedAt > seen.at) latest.set(review.author, { at: review.submittedAt, state: review.state });
  }
  return [...latest.entries()].filter(([, one]) => one.state === decision).map(([author]) => author);
}

/**
 * The PR's review decision, in the icon, tone and words Home's PR rows carry; its title also
 * names the reviewers whose verdict it reports.
 */
function reviewChip(detail: ItemDetail): SafeHtml | null {
  const marks = reviewFlag({ isDraft: detail.item.isDraft, reviewDecision: detail.reviewDecision });
  if (marks === null) return null;
  const named = reviewersOf(detail.reviews, detail.reviewDecision);
  return flag(marks.tone, named.length ? `${marks.label} — ${named.join(", ")}` : marks.label, marks.icon);
}

/** The Pin toggle: one click puts an open Issue on Home, or takes it off. Only an open Issue has one. */
const pinToggle = (item: Item, pinned: boolean): SafeHtml | null =>
  item.kind === "issue" && item.state === "OPEN"
    ? html`<button class="pin-toggle" type="button" data-pin="${`${item.repo}#${item.number}`}" aria-pressed="${pinned ? "true" : "false"}" title="${pinned ? "Unpin from home" : "Pin to home"}">${pinned ? "Pinned" : "Pin"}</button>`
    : null;

function header(detail: ItemDetail, login: string | null, agents: SafeHtml, pinned: boolean): SafeHtml {
  const { item } = detail;
  const tabs = [
    html`<a class="tab" data-tab="overview" href="#overview">Overview</a>`,
    html`<a class="tab" data-tab="history" href="#history">History</a>`,
    item.kind === "pr" && html`<a class="tab" data-tab="diff" href="#diff">Diff</a>`,
  ];
  // Copilot's icon sits with the PR's other health; an issue has no Copilot. The slot is
  // rendered for every PR: `copilotSlot` speaks for a null status as "nothing yet".
  const copilot = item.kind === "pr"
    ? copilotSlot({
        repo: item.repo,
        number: item.number,
        state: item.state,
        isDraft: item.isDraft,
        // GitHub logins are case-insensitive: `Owner` is the owner as surely as `owner` is.
        own: login !== null && item.author?.toLowerCase() === login.toLowerCase(),
        copilot: detail.copilot,
      })
    : null;
  // The third row is a PR's health: its review decision, its checks, Copilot's icon and the
  // merge note. An issue carries none of the four, so it has no row at all.
  const health = item.kind === "pr" ? [reviewChip(detail), checksSummary(detail.checks), copilot, mergeNote(detail)] : [];
  return html`<div class="item-head">
  <div class="row" id="item-meta">${itemBadge(item)}<a class="gh-ref" href="${item.url}" target="_blank" rel="noreferrer" ${GH_LINK_ATTRS}>${item.repo}#${item.number}</a><span class="meta-small meta-end">${userLink(item.author)} <span class="muted">updated <time datetime="${item.updatedAt}">${updatedOn(item.updatedAt)}</time></span></span>${pinToggle(item, pinned)}<span class="item-agents">${agents}</span></div>
  <h1 id="item-title">${item.title}</h1>
  ${health.some(Boolean) && html`<div class="row" id="item-health">${health}</div>`}
</div>
<div class="item-sticky item-bar">${compactBar(item)}<nav class="tabs" aria-label="Item views">${tabs}</nav></div>`;
}

/** One body, in the box every body shares. The box grows with its body: the page owns the
 * scroll, so no body gets a scrollbar of its own. */
const bodyBox = (content: Child): SafeHtml => html`<div class="md">${content}</div>`;

/**
 * A body as GitHub rendered it: sanitised, so it goes out as raw HTML, with its Item links
 * pointed at local pages. A long body renders whole.
 * When GitHub rendered nothing for a non-empty body, its escaped text stands in.
 */
const bodyHtml = (body: string, bodyHTML: string): SafeHtml => {
  if (body.trim() === "") return bodyBox(html`<p class="muted">empty</p>`);
  return bodyHTML.trim() === ""
    ? bodyBox(html`<pre class="body">${body}</pre>`)
    : bodyBox(raw(localLinks(bodyHTML)));
};


/* ---------- checks ---------- */

type CheckGroup = "failing" | "pending" | "success";
const GROUP_ORDER: CheckGroup[] = ["failing", "pending", "success"];

const stateOf = (check: CheckRun): string => (check.conclusion ?? check.status).toLowerCase();

function groupOf(check: CheckRun): CheckGroup {
  const state = stateOf(check);
  if (/fail|error|cancel|timed|action_required/.test(state)) return "failing";
  if (/success|passed|neutral|skipped/.test(state)) return "success";
  return "pending";
}

const rank = (check: CheckRun): number => GROUP_ORDER.indexOf(groupOf(check));

const checkRow = (check: CheckRun): SafeHtml =>
  html`<li><span class="state">${stateOf(check)}</span> ${check.name}${check.url && html` ${ghLink(check.url)}`}</li>`;

/** One job: the checks that share a name before ` (`, e.g. every `unit-tests (pkg)` matrix leg. */
interface Job {
  name: string;
  checks: CheckRun[];
  worst: CheckGroup;
}

function jobsOf(checks: CheckRun[]): Job[] {
  const byName = new Map<string, CheckRun[]>();
  for (const check of checks) {
    const name = check.name.split(" (")[0] ?? check.name;
    byName.set(name, [...(byName.get(name) ?? []), check]);
  }
  return [...byName.entries()]
    .map(([name, members]) => {
      const sorted = [...members].sort((a, b) => rank(a) - rank(b));
      return { name, checks: sorted, worst: groupOf(sorted[0] as CheckRun) };
    })
    .sort((a, b) => GROUP_ORDER.indexOf(a.worst) - GROUP_ORDER.indexOf(b.worst));
}

function jobHtml(job: Job): SafeHtml {
  if (job.checks.length === 1) {
    return html`<div class="check-row ${job.worst}"><span class="dot"></span><ul>${checkRow(job.checks[0] as CheckRun)}</ul></div>`;
  }
  const failing = job.checks.filter((check) => groupOf(check) === "failing").length;
  const summary =
    job.worst === "success"
      ? `${job.checks.length} checks · passing`
      : `${job.worst === "failing" ? `${failing} failing` : "pending"} of ${job.checks.length} checks`;
  return html`<details class="check-group ${job.worst}"${job.worst !== "success" && html` open`}><summary><span class="dot"></span>${job.name} <span class="muted">· ${summary}</span></summary><ul>${job.checks.map(checkRow)}</ul></details>`;
}

/** The header's checks summary ("2/3 checks failing") and a popover of jobs, failing first. */
function checksSummary(checks: CheckRun[]): SafeHtml {
  if (checks.length === 0) return html`<span class="muted">no checks</span>`;
  const counts = { failing: 0, pending: 0, success: 0 };
  for (const check of checks) counts[groupOf(check)]++;
  const overall: CheckGroup = counts.failing ? "failing" : counts.pending ? "pending" : "success";
  const label = overall === "success" ? "passing" : overall;
  const n = overall === "success" ? checks.length : counts[overall];
  return html`<details class="checks-pop ${overall}" id="checks-pop"><summary><span class="dot"></span>${n}/${checks.length} checks ${label}</summary><div class="checks">${jobsOf(checks).map(jobHtml)}</div></details>`;
}

/* ---------- history ---------- */

function commentBlock(comment: Comment): SafeHtml {
  const where = comment.path && html`<span>${comment.path}${comment.line ? `:${comment.line}` : null}</span>`;
  const who = html`<div class="who">${userLink(comment.author)} <time datetime="${comment.createdAt}">${when(comment.createdAt)}</time>${where} ${ghLink(comment.url)}</div>`;
  return html`<div class="comment">${who}${bodyHtml(comment.body, comment.bodyHTML)}</div>`;
}

/** A review thread is one summary line; resolved ones start collapsed, open ones start open. */
function threadBlock(thread: ReviewThread): SafeHtml {
  const first = thread.comments[0];
  const where = first?.path ? `${first.path}${first.line ? `:${first.line}` : ""}` : "review thread";
  const count = `${thread.comments.length} comment${thread.comments.length === 1 ? "" : "s"}`;
  const state = `${thread.resolved ? "resolved" : "open"}${thread.outdated ? " · outdated" : ""}`;
  const comments = thread.comments.map(commentBlock);
  return html`<details class="thread${thread.resolved && " resolved"}"${!thread.resolved && html` open`}><summary><span class="path">${where}</span> <span class="muted">${userLink(first?.author ?? null)} · ${count} · ${state}</span></summary>${comments}</details>`;
}

const COMMIT_ICON = html`<svg class="commit-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M0 8h5M11 8h5" stroke="currentColor" stroke-width="1.5" fill="none"/><circle cx="8" cy="8" r="3" stroke="currentColor" stroke-width="1.5" fill="none"/></svg>`;

/** One line: icon (date on hover), sha, headline (truncates), author. */
const commitBlock = (commit: Commit): SafeHtml => {
  const date = when(commit.committedDate);
  return html`<div class="commit"><span class="muted commit-mark" title="${date}" aria-label="${date}" role="img">${COMMIT_ICON}</span><a class="sha" href="${commit.url}" target="_blank" rel="noreferrer">${commit.abbreviatedOid}</a><span class="headline">${commit.headline}</span>${commit.author && html`<span class="muted author">${commit.author}</span>`}</div>`;
};

const REVIEW_STATE: Record<string, string> = {
  approved: "approved",
  changes_requested: "changes requested",
  commented: "commented",
  dismissed: "dismissed",
  pending: "pending",
};

/** A review's summary body as a comment card with its verdict. A state GitHub adds later
 * falls back to its own words, so an unknown value never prints `undefined`. */
function reviewBlock(review: Review): SafeHtml {
  const kind = String(review.state).toLowerCase();
  const label = REVIEW_STATE[kind] ?? kind.replaceAll("_", " ");
  const who = html`<div class="who">${userLink(review.author)} <span class="review-state ${kind}">${label}</span> <time datetime="${review.submittedAt}">${when(review.submittedAt)}</time> ${ghLink(review.url)}</div>`;
  return html`<div class="comment review">${who}${bodyHtml(review.body, review.bodyHTML)}</div>`;
}

/** Comments, reviews with a body, review threads (at their first comment) and commits, newest first. */
function historyHtml(detail: ItemDetail): SafeHtml {
  const entries = [
    ...detail.commits.map((commit) => ({ at: commit.committedDate, html: commitBlock(commit) })),
    ...detail.comments.map((comment) => ({ at: comment.createdAt, html: commentBlock(comment) })),
    ...detail.reviews
      .filter((review) => review.body.trim() !== "")
      .map((review) => ({ at: review.submittedAt, html: reviewBlock(review) })),
    ...detail.reviewThreads.map((thread) => ({ at: thread.comments[0]?.createdAt ?? "", html: threadBlock(thread) })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return entries.length ? html`${entries.map((entry) => html`<div class="event">${entry.html}</div>`)}` : html`<p class="muted">nothing yet</p>`;
}

const panel = (id: string, heading: string, body: Child): SafeHtml =>
  html`<section class="panel" id="panel-${id}"><h2>${heading}</h2>${body}</section>`;

/**
 * The whole page body for a fetched Item; `login` is the owner's, which marks their own PRs,
 * `agent` is the Agent button, the Agent Panel and the fold the page opens with, as the Agent
 * Panel module renders them for both a load and the panel's own swap, and `pinned` is whether the
 * owner has pinned this Issue onto Home.
 */
export function itemPage(detail: ItemDetail, graph: GraphData, login: string | null, agent: AgentPanelParts, pinned: boolean): SafeHtml {
  const { item } = detail;
  const body = bodyHtml(item.body, item.bodyHTML);
  const history = historyHtml(detail);
  const diff = item.kind === "pr" && html`<div class="tab-pane" data-pane="diff">${diffPane(detail.files)}</div>`;
  return html`<div id="item-page"${agent.folded && html` data-thread-folded`}>${header(detail, login, agent.button, pinned)}
  <div class="tab-pane" data-pane="overview"><div id="graph-slot">${graphSlot(graph)}</div>${body}</div>
  <div class="tab-pane" data-pane="history">${panel("history", "History", history)}</div>
  ${diff}
  ${agent.panel}
</div>`;
}

/** An Item of a repository outside the Allowlist: its name, the way to GitHub and the way to track it. */
export const untrackedItem = (repo: string, number: number, title: string): SafeHtml =>
  html`<h1>${title}</h1><p class="muted">Not a tracked repository</p><p>${trackAction(repo, number)}</p><p><a class="gh" href="https://github.com/${repo}/issues/${number}" target="_blank" rel="noreferrer" ${GH_LINK_ATTRS}>open on GitHub ↗</a></p>`;
