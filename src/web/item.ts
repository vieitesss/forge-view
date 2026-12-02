// The Item page: a sticky header with tabs, then Overview (graph slot, body) and
// History. Pure HTML from an `ItemDetail`; the server decides when to send it (see server.ts).

import type { CheckRun, Comment, Commit, ItemDetail, Review, ReviewThread } from "../github/index.ts";
import { avatar } from "./avatar.ts";
import { copilotSlot } from "./copilot.ts";
import { diffPane } from "./diff.ts";
import { graphSlot, type GraphData } from "./graph.ts";
import { esc } from "./layout.ts";

/** Markdown to HTML for one body in one repository (see markdown.ts). */
export type Markdown = (text: string, repo: string) => Promise<string>;

/** Caps keep one enormous body or comment from dominating the page. */
const BODY_CAP = 20_000;
const COMMENT_CAP = 4_000;

const when = (iso: string): string => iso.slice(0, 16).replace("T", " ");

const userLink = (login: string | null): string =>
  login
    ? `<a class="user-ref" href="https://github.com/${esc(login)}" target="_blank" rel="noreferrer">${avatar(login)}</a>`
    : `<span class="muted">ghost</span>`;

const ghLink = (url: string, label = "↗"): string =>
  `<a class="gh" href="${esc(url)}" target="_blank" rel="noreferrer">${label}</a>`;

/** The page's one-line stand-in while the Item is fetched: its name, skeleton lines, no tabs. */
export const itemSkeleton = (title: string): string =>
  `<div id="item-page"><div class="item-sticky"><h1 id="item-title">${esc(title)}</h1></div>` +
  `<div class="skel"></div><div class="skel w60"></div><div class="skel"></div></div>`;

function header(detail: ItemDetail, login: string | null): string {
  const { item } = detail;
  const state = item.state.toLowerCase();
  const tabs = [
    `<a class="tab" data-tab="overview" href="#overview">Overview</a>`,
    `<a class="tab" data-tab="history" href="#history">History</a>`,
    ...(item.kind === "pr" ? [`<a class="tab" data-tab="diff" href="#diff">Diff</a>`] : []),
  ];
  // Copilot's icon sits with the PR's other state; an issue has no Copilot. The slot is
  // rendered for every PR: `copilotSlot` speaks for a null status as "nothing yet".
  const copilot = item.kind === "pr"
    ? copilotSlot({
        repo: item.repo,
        number: item.number,
        isDraft: item.isDraft,
        // GitHub logins are case-insensitive: `Owner` is the owner as surely as `owner` is.
        own: login !== null && item.author?.toLowerCase() === login.toLowerCase(),
        copilot: detail.copilot,
      })
    : "";
  return `<div class="item-sticky">
  <h1 id="item-title">${esc(item.title)}</h1>
  <div class="row" id="item-meta"><span class="badge state-${esc(state)}">${esc(state)}</span>` +
    `${item.kind === "pr" ? checksSummary(detail.checks) : ""}` +
    `${copilot}` +
    `<a class="gh-ref" href="${esc(item.url)}" target="_blank" rel="noreferrer">${esc(item.repo)}#${item.number}</a>` +
    `<span class="meta-small meta-end">${userLink(item.author)} <span class="muted">updated ${esc(item.updatedAt.slice(0, 10))}</span></span></div>
  <nav class="tabs" aria-label="Item views">${tabs.join("")}</nav>
</div>`;
}

async function markdownBlock(markdown: Markdown, body: string, repo: string, cap: number): Promise<string> {
  const text = body.slice(0, cap);
  if (!text.trim()) return `<p class="muted">empty</p>`;
  return `<div class="md">${await markdown(text, repo)}</div>`;
}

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

const checkRow = (check: CheckRun): string =>
  `<li><span class="state">${esc(stateOf(check))}</span> ${esc(check.name)}${check.url ? ` ${ghLink(check.url)}` : ""}</li>`;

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

function jobHtml(job: Job): string {
  if (job.checks.length === 1) {
    return `<div class="check-row ${job.worst}"><span class="dot"></span><ul>${checkRow(job.checks[0] as CheckRun)}</ul></div>`;
  }
  const failing = job.checks.filter((check) => groupOf(check) === "failing").length;
  const summary =
    job.worst === "success"
      ? `${job.checks.length} checks · passing`
      : `${job.worst === "failing" ? `${failing} failing` : "pending"} of ${job.checks.length} checks`;
  return `<details class="check-group ${job.worst}"${job.worst === "success" ? "" : " open"}><summary><span class="dot"></span>${esc(job.name)} <span class="muted">· ${summary}</span></summary><ul>${job.checks.map(checkRow).join("")}</ul></details>`;
}

/** The header's checks summary ("2/3 checks failing") and a popover of jobs, failing first. */
function checksSummary(checks: CheckRun[]): string {
  if (checks.length === 0) return `<span class="muted">no checks</span>`;
  const counts = { failing: 0, pending: 0, success: 0 };
  for (const check of checks) counts[groupOf(check)]++;
  const overall: CheckGroup = counts.failing ? "failing" : counts.pending ? "pending" : "success";
  const label = overall === "success" ? "passing" : overall;
  const n = overall === "success" ? checks.length : counts[overall];
  return `<details class="checks-pop ${overall}" id="checks-pop"><summary><span class="dot"></span>${n}/${checks.length} checks ${label}</summary>` +
    `<div class="checks">${jobsOf(checks).map(jobHtml).join("")}</div></details>`;
}

/* ---------- history ---------- */

async function commentBlock(markdown: Markdown, comment: Comment, repo: string): Promise<string> {
  const where = comment.path ? `<span>${esc(comment.path)}${comment.line ? `:${comment.line}` : ""}</span>` : "";
  const who = `<div class="who">${userLink(comment.author)} <span>${esc(when(comment.createdAt))}</span>${where} ${ghLink(comment.url)}</div>`;
  return `<div class="comment">${who}${await markdownBlock(markdown, comment.body, repo, COMMENT_CAP)}</div>`;
}

/** A review thread is one summary line; resolved ones start collapsed, open ones start open. */
async function threadBlock(markdown: Markdown, thread: ReviewThread, repo: string): Promise<string> {
  const first = thread.comments[0];
  const where = first?.path ? `${first.path}${first.line ? `:${first.line}` : ""}` : "review thread";
  const count = `${thread.comments.length} comment${thread.comments.length === 1 ? "" : "s"}`;
  const state = `${thread.resolved ? "resolved" : "open"}${thread.outdated ? " · outdated" : ""}`;
  const comments = await Promise.all(thread.comments.map((comment) => commentBlock(markdown, comment, repo)));
  return `<details class="thread${thread.resolved ? " resolved" : ""}"${thread.resolved ? "" : " open"}><summary><span class="path">${esc(where)}</span> <span class="muted">${userLink(first?.author ?? null)} · ${count} · ${state}</span></summary>${comments.join("")}</details>`;
}

const COMMIT_ICON = `<svg class="commit-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M0 8h5M11 8h5" stroke="currentColor" stroke-width="1.5" fill="none"/><circle cx="8" cy="8" r="3" stroke="currentColor" stroke-width="1.5" fill="none"/></svg>`;

/** One line: icon (date on hover), sha, headline (truncates), author. */
const commitBlock = (commit: Commit): string => {
  const date = esc(when(commit.committedDate));
  return `<div class="commit"><span class="muted commit-mark" title="${date}" aria-label="${date}" role="img">${COMMIT_ICON}</span>` +
    `<a class="sha" href="${esc(commit.url)}" target="_blank" rel="noreferrer">${esc(commit.abbreviatedOid)}</a>` +
    `<span class="headline">${esc(commit.headline)}</span>` +
    (commit.author ? `<span class="muted author">${esc(commit.author)}</span>` : "") +
    `</div>`;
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
async function reviewBlock(markdown: Markdown, review: Review, repo: string): Promise<string> {
  const kind = String(review.state).toLowerCase();
  const label = REVIEW_STATE[kind] ?? kind.replaceAll("_", " ");
  const who = `<div class="who">${userLink(review.author)} <span class="review-state ${esc(kind)}">${esc(label)}</span> <span>${esc(when(review.submittedAt))}</span> ${ghLink(review.url)}</div>`;
  return `<div class="comment review">${who}${await markdownBlock(markdown, review.body, repo, COMMENT_CAP)}</div>`;
}

/** Comments, reviews with a body, review threads (at their first comment) and commits, newest first. */
async function historyHtml(markdown: Markdown, detail: ItemDetail): Promise<string> {
  const repo = detail.item.repo;
  const entries = [
    ...detail.commits.map((commit) => ({ at: commit.committedDate, html: Promise.resolve(commitBlock(commit)) })),
    ...detail.comments.map((comment) => ({ at: comment.createdAt, html: commentBlock(markdown, comment, repo) })),
    ...detail.reviews
      .filter((review) => review.body.trim() !== "")
      .map((review) => ({ at: review.submittedAt, html: reviewBlock(markdown, review, repo) })),
    ...detail.reviewThreads.map((thread) => ({ at: thread.comments[0]?.createdAt ?? "", html: threadBlock(markdown, thread, repo) })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const rendered = await Promise.all(entries.map((entry) => entry.html));
  return rendered.map((html) => `<div class="event">${html}</div>`).join("") || `<p class="muted">nothing yet</p>`;
}

const panel = (id: string, heading: string, body: string): string =>
  `<section class="panel" id="panel-${id}"><h2>${heading}</h2>${body}</section>`;

/** The whole page body for a fetched Item; `login` is the owner's, which marks their own PRs. */
export async function itemPage(detail: ItemDetail, markdown: Markdown, graph: GraphData, login: string | null): Promise<string> {
  const { item } = detail;
  const [body, history] = await Promise.all([markdownBlock(markdown, item.body, item.repo, BODY_CAP), historyHtml(markdown, detail)]);
  const diff = item.kind === "pr" ? `<div class="tab-pane" data-pane="diff">${diffPane(detail.files)}</div>` : "";
  return `<div id="item-page">${header(detail, login)}
  <div class="tab-pane" data-pane="overview"><div id="graph-slot">${graphSlot(graph)}</div>${body}</div>
  <div class="tab-pane" data-pane="history">${panel("history", "History", history)}</div>
  ${diff}
</div>`;
}

/** An Item of a repository outside the Allowlist: its name and the way to GitHub, nothing fetched. */
export const untrackedItem = (repo: string, number: number, title: string): string =>
  `<h1>${esc(title)}</h1><p class="muted">Not a tracked repository</p>` +
  `<p>${ghLink(`https://github.com/${repo}/issues/${number}`, "open on GitHub ↗")}</p>`;
