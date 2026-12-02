// The Item page: a sticky header with tabs, then Overview (graph slot, body) and
// History. Pure HTML from an `ItemDetail`; the server decides when to send it (see server.ts).

import { isLegalBranchName, type AgentSession, type AgentSessionKind, type DeniedAction } from "../agent/index.ts";
import type { CheckRun, Comment, Commit, Item, ItemDetail, MergeState, Review, ReviewThread } from "../github/index.ts";
import { avatar } from "./avatar.ts";
import { copilotSlot } from "./copilot.ts";
import { diffPane } from "./diff.ts";
import { graphSlot, type GraphData } from "./graph.ts";
import { html, type Child, type SafeHtml } from "./html.ts";
import { CONFLICT_ICON, SYNC_ICON } from "./icons.ts";
import type { Markdown } from "./markdown.ts";

/** Caps keep one enormous body or comment from dominating the page. */
const BODY_CAP = 20_000;
const COMMENT_CAP = 4_000;

const when = (iso: string): string => iso.slice(0, 16).replace("T", " ");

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
export const itemSkeleton = (title: string, summary: Item | null = null): SafeHtml =>
  html`<div id="item-page"><div class="item-sticky">${summary ? summaryHeader(summary) : html`<h1 id="item-title">${title}</h1>`}</div><div class="skel"></div><div class="skel w60"></div><div class="skel"></div></div>`;

/** What a summary alone can say about an Item: its title, its state and its number. */
const summaryHeader = (item: Item): SafeHtml => html`<h1 id="item-title">${item.title}</h1><div class="row" id="item-meta"><span class="badge state-${item.state.toLowerCase()}">${item.state.toLowerCase()}</span><a class="gh-ref" href="${item.url}" target="_blank" rel="noreferrer">${item.repo}#${item.number}</a></div>`;

/** A PR GitHub cannot merge: its words, and the page where a person resolves it. */
const conflictNote = (url: string): SafeHtml =>
  html`<a class="branch-conflict" href="${url}/conflicts" target="_blank" rel="noreferrer">${CONFLICT_ICON}Conflicts with base</a>`;

/** One click merges the base branch in, as GitHub's own "Update branch" does: no menu, no confirm. */
const updateButton = (repo: string, number: number): SafeHtml =>
  html`<button class="branch-update" type="button" data-update-branch="${`${repo}#${number}`}" title="Update branch" aria-label="Update branch">${SYNC_ICON}Update branch</button><span class="branch-error" role="status"></span>`;

/** The owner's own open PR: the gate every write to a PR shares. */
const isOwnOpenPr = (detail: ItemDetail): boolean =>
  detail.item.kind === "pr" && detail.item.state === "OPEN" && detail.viewerDidAuthor;

/** A branch name a command may carry; null is not one. */
const isCarriedRef = (ref: string | null): ref is string => ref !== null && isLegalBranchName(ref);

/**
 * Whether this PR gets the Update PR body button: one of the owner's own open PRs, whose head
 * branch a command may carry. The server asks the same question before it starts anything, so
 * a detail it accepts carries the branch the prompt needs.
 */
export const canUpdatePrBody = (detail: ItemDetail): detail is ItemDetail & { headRefName: string } =>
  isOwnOpenPr(detail) && isCarriedRef(detail.headRefName);

/**
 * Whether this PR gets the Resolve with agent button: one of the owner's own open PRs, whose
 * branch is the repository's own and is not also its base, and that conflicts with its base.
 * The run pushes `HEAD` to the head branch, so a fork's branch has no repository to land in,
 * and a head that is the base would push onto the base. The server asks the same question
 * before it starts anything, so a detail it accepts carries both branches the prompt needs.
 */
export const canResolveConflicts = (
  detail: ItemDetail,
): detail is ItemDetail & { headRefName: string; baseRefName: string } =>
  isOwnOpenPr(detail) &&
  !detail.isCrossRepository &&
  detail.merge?.mergeable === "CONFLICTING" &&
  isCarriedRef(detail.headRefName) &&
  isCarriedRef(detail.baseRefName) &&
  detail.headRefName !== detail.baseRefName;

/** What one kind of Agent Session looked like on the page: its gate and the words of its button. */
interface AgentButton {
  eligible: (detail: ItemDetail) => boolean;
  /** The button's own class, so the two runs read differently at a glance. */
  className: string;
  label: string;
  running: string;
}

/** One entry per Agent Session kind an Item page may start. */
const AGENT_BUTTONS: Record<AgentSessionKind, AgentButton> = {
  "pr-body": { eligible: canUpdatePrBody, className: "pr-body-update", label: "Update PR body", running: "Updating PR body…" },
  "resolve-conflicts": { eligible: canResolveConflicts, className: "resolve-conflicts", label: "Resolve with agent", running: "Resolving conflicts…" },
};

/**
 * One kind's button and its run: one click starts the Agent Session, the latest run of each kind
 * per Item (two kinds may run at once), and a finished run says what it did or why it stopped,
 * what it was refused, and how to resume it. The server refuses the rest before running anything.
 *
 * A run can make its own PR stop qualifying — a resolved conflict is no longer conflicting — so
 * a run this page already knows about keeps its lines even when its button is gone.
 */
function agentNote(detail: ItemDetail, kind: AgentSessionKind, sessions: AgentSession[]): SafeHtml | null {
  const { item } = detail;
  const words = AGENT_BUTTONS[kind];
  const own = sessions.find((session) => session.kind === kind) ?? null;
  const eligible = words.eligible(detail);
  if (!eligible && own === null) return null;
  const running = own?.state === "running";
  const note = own === null || running ? null : own.state === "done" ? own.result : own.error;
  const button = eligible
    ? html`<button class="${words.className}" type="button" data-agent-session="/api/agent/${kind}/${item.repo}/${item.number}" data-agent-running="${words.running}"${running && html` disabled`}>${running ? words.running : words.label}</button>`
    : null;
  const status = html`<span class="agent-session-status${own?.state === "failed" ? " failed" : ""}" role="status">${note ?? ""}</span>`;
  const denied = own?.denials ?? [];
  const refused = denied.length > 0 && html`<ul class="agent-session-denials">${denied.map(denialLine)}</ul>`;
  const resume = own?.sessionId
    ? html`<code class="agent-session-resume" title="Copy to resume this Agent Session in the terminal">claude --resume ${own.sessionId}</code>`
    : null;
  return html`<span class="agent-session">${button}${status}${refused}${resume}</span>`;
}

/**
 * The merge state's slot: GitHub's page for a conflict a person resolves by hand, the one-click
 * update for a branch behind its base, and the run that resolves a conflict itself. Only an
 * open PR has a branch to bring up to date, and a detail cached before the merge state was
 * fetched has none at all.
 */
function mergeNote(detail: ItemDetail, sessions: AgentSession[]): SafeHtml | null {
  const { item, merge } = detail;
  const open = item.state === "OPEN";
  const conflict = open && merge?.mergeable === "CONFLICTING" ? conflictNote(item.url) : null;
  const update =
    open && merge != null && merge.mergeable !== "CONFLICTING" && merge.viewerCanUpdateBranch && merge.status === "BEHIND"
      ? updateButton(item.repo, item.number)
      : null;
  const resolve = agentNote(detail, "resolve-conflicts", sessions);
  return conflict || update || resolve ? html`${conflict}${update}${resolve}` : null;
}

/** One refused action, after the fact: the tool, why it was refused, and never an approval. */
function denialLine(denial: DeniedAction): SafeHtml {
  // A denial the run only listed carries no message: the call it refused is then the line.
  const said = denial.message ?? Object.values(denial.input).find((value) => typeof value === "string");
  return html`<li><code>${denial.tool}</code>${said ? html` ${String(said).slice(0, 120)}` : null}</li>`;
}

function header(detail: ItemDetail, login: string | null, sessions: AgentSession[]): SafeHtml {
  const { item } = detail;
  const state = item.state.toLowerCase();
  const tabs = [
    html`<a class="tab" data-tab="overview" href="#overview">Overview</a>`,
    html`<a class="tab" data-tab="history" href="#history">History</a>`,
    item.kind === "pr" && html`<a class="tab" data-tab="diff" href="#diff">Diff</a>`,
  ];
  // Copilot's icon sits with the PR's other state; an issue has no Copilot. The slot is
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
  return html`<div class="item-sticky">
  <h1 id="item-title">${item.title}</h1>
  <div class="row" id="item-meta"><span class="badge state-${state}">${state}</span>${item.kind === "pr" && checksSummary(detail.checks)}${copilot}${item.kind === "pr" && mergeNote(detail, sessions)}${item.kind === "pr" && agentNote(detail, "pr-body", sessions)}<a class="gh-ref" href="${item.url}" target="_blank" rel="noreferrer">${item.repo}#${item.number}</a><span class="meta-small meta-end">${userLink(item.author)} <span class="muted">updated ${item.updatedAt.slice(0, 10)}</span></span></div>
  <nav class="tabs" aria-label="Item views">${tabs}</nav>
</div>`;
}

/** One Markdown body: the box is the same before and after, so the client swaps it in place. */
const markdownBox = (id: string, body: Child): SafeHtml => html`<div class="md" id="${id}">${body}</div>`;

/** A body GitHub has not answered yet: the page carries its text, under the id that replaces it. */
export interface MarkdownBlock {
  id: string;
  text: string;
  repo: string;
}

/** An Item's page: its structure, and the Markdown bodies it left for later. */
export interface ItemPage {
  html: SafeHtml;
  blocks: MarkdownBlock[];
}

/** One body's box, as the page's renderers ask for it. */
type MarkdownBody = (body: string, repo: string, cap: number) => SafeHtml;

/** Where a page's Markdown boxes come from: the ids, and the bodies the cache could not answer. */
interface MarkdownBoxes {
  blocks: MarkdownBlock[];
  body: MarkdownBody;
}

/**
 * Every page numbers its boxes from its own count, so a body that arrives after the page it
 * belonged to was replaced finds no box to fill, and never lands in the page that replaced it.
 */
let pages = 0;

const markdownBoxes = (markdown: Markdown): MarkdownBoxes => {
  const blocks: MarkdownBlock[] = [];
  const page = `md-${(pages += 1)}`;
  let boxes = 0;
  return {
    blocks,
    body(body, repo, cap) {
      const id = `${page}-${(boxes += 1)}`;
      const text = body.slice(0, cap);
      if (!text.trim()) return markdownBox(id, html`<p class="muted">empty</p>`);
      const known = markdown.rendered(text, repo);
      if (known) return markdownBox(id, known);
      blocks.push({ id, text, repo });
      return markdownBox(id, html`<pre class="body">${text}</pre>`);
    },
  };
};

/** The rendered block that replaces a placeholder: the same box, with GitHub's markup in it. */
export const markdownBlockHtml = (block: MarkdownBlock, body: SafeHtml): SafeHtml => markdownBox(block.id, body);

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

function commentBlock(body: MarkdownBody, comment: Comment, repo: string): SafeHtml {
  const where = comment.path && html`<span>${comment.path}${comment.line ? `:${comment.line}` : null}</span>`;
  const who = html`<div class="who">${userLink(comment.author)} <span>${when(comment.createdAt)}</span>${where} ${ghLink(comment.url)}</div>`;
  return html`<div class="comment">${who}${body(comment.body, repo, COMMENT_CAP)}</div>`;
}

/** A review thread is one summary line; resolved ones start collapsed, open ones start open. */
function threadBlock(body: MarkdownBody, thread: ReviewThread, repo: string): SafeHtml {
  const first = thread.comments[0];
  const where = first?.path ? `${first.path}${first.line ? `:${first.line}` : ""}` : "review thread";
  const count = `${thread.comments.length} comment${thread.comments.length === 1 ? "" : "s"}`;
  const state = `${thread.resolved ? "resolved" : "open"}${thread.outdated ? " · outdated" : ""}`;
  const comments = thread.comments.map((comment) => commentBlock(body, comment, repo));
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
function reviewBlock(body: MarkdownBody, review: Review, repo: string): SafeHtml {
  const kind = String(review.state).toLowerCase();
  const label = REVIEW_STATE[kind] ?? kind.replaceAll("_", " ");
  const who = html`<div class="who">${userLink(review.author)} <span class="review-state ${kind}">${label}</span> <span>${when(review.submittedAt)}</span> ${ghLink(review.url)}</div>`;
  return html`<div class="comment review">${who}${body(review.body, repo, COMMENT_CAP)}</div>`;
}

/** Comments, reviews with a body, review threads (at their first comment) and commits, newest first. */
function historyHtml(body: MarkdownBody, detail: ItemDetail): SafeHtml {
  const repo = detail.item.repo;
  const entries = [
    ...detail.commits.map((commit) => ({ at: commit.committedDate, html: commitBlock(commit) })),
    ...detail.comments.map((comment) => ({ at: comment.createdAt, html: commentBlock(body, comment, repo) })),
    ...detail.reviews
      .filter((review) => review.body.trim() !== "")
      .map((review) => ({ at: review.submittedAt, html: reviewBlock(body, review, repo) })),
    ...detail.reviewThreads.map((thread) => ({ at: thread.comments[0]?.createdAt ?? "", html: threadBlock(body, thread, repo) })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return entries.length ? html`${entries.map((entry) => html`<div class="event">${entry.html}</div>`)}` : html`<p class="muted">nothing yet</p>`;
}

const panel = (id: string, heading: string, body: Child): SafeHtml =>
  html`<section class="panel" id="panel-${id}"><h2>${heading}</h2>${body}</section>`;

/** The whole page body for a fetched Item; `login` is the owner's, which marks their own PRs. */
export function itemPage(
  detail: ItemDetail,
  markdown: Markdown,
  graph: GraphData,
  login: string | null,
  sessions: AgentSession[] = [],
): ItemPage {
  const { item } = detail;
  const boxes = markdownBoxes(markdown);
  const body = boxes.body(item.body, item.repo, BODY_CAP);
  const history = historyHtml(boxes.body, detail);
  const diff = item.kind === "pr" && html`<div class="tab-pane" data-pane="diff">${diffPane(detail.files)}</div>`;
  return {
    blocks: boxes.blocks,
    html: html`<div id="item-page">${header(detail, login, sessions)}
  <div class="tab-pane" data-pane="overview"><div id="graph-slot">${graphSlot(graph)}</div>${body}</div>
  <div class="tab-pane" data-pane="history">${panel("history", "History", history)}</div>
  ${diff}
</div>`,
  };
}

/** An Item of a repository outside the Allowlist: its name and the way to GitHub, nothing fetched. */
export const untrackedItem = (repo: string, number: number, title: string): SafeHtml =>
  html`<h1>${title}</h1><p class="muted">Not a tracked repository</p><p>${ghLink(`https://github.com/${repo}/issues/${number}`, "open on GitHub ↗")}</p>`;
