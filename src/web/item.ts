// The Item page: a sticky header with tabs, then Overview (graph slot, body) and
// History. Pure HTML from an `ItemDetail`; the server decides when to send it (see server.ts).

import { isLegalBranchName, type AgentSession, type AgentSessionKind, type DeniedAction } from "../agent/index.ts";
import type { CheckRun, Comment, Commit, Item, ItemDetail, MergeState, Review, ReviewDecision, ReviewThread } from "../github/index.ts";
import type { Implementation } from "../implement/index.ts";
import { avatar } from "./avatar.ts";
import { copilotSlot } from "./copilot.ts";
import { diffPane } from "./diff.ts";
import { graphSlot, type GraphData } from "./graph.ts";
import { html, raw, type Child, type SafeHtml } from "./html.ts";
import { AGENT_ICON, CONFLICT_ICON, ISSUE_CLOSED_ICON, ISSUE_ICON, PR_DRAFT_ICON, PR_ICON, SYNC_ICON } from "./icons.ts";
import { localLinks } from "./markdown.ts";
import { prototypeAgentButton, prototypeItemPage, type PrototypeAction, type PrototypeView } from "./prototype-m2.ts";
import { flag, reviewFlag } from "./review.ts";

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
export const itemSkeleton = (title: string, summary: Item | null = null): SafeHtml => {
  const head = html`<div class="item-head">${summary ? summaryHeader(summary) : html`<h1 id="item-title">${title}</h1>`}</div>`;
  const bar = summary && html`<div class="item-sticky item-bar">${compactBar(summary)}</div>`;
  return html`<div id="item-page">${head}${bar}<div class="skel"></div><div class="skel w60"></div><div class="skel"></div></div>`;
};

/** What a summary alone can say about an Item: its title, its state and its number. */
const summaryHeader = (item: Item): SafeHtml => html`<h1 id="item-title">${item.title}</h1><div class="row" id="item-meta"><span class="badge state-${item.state.toLowerCase()}">${item.state.toLowerCase()}</span><a class="gh-ref" href="${item.url}" target="_blank" rel="noreferrer">${item.repo}#${item.number}</a></div>`;

/** The Item's own mark, in the classes Home's PR rows draw it: a draft, or the state it is in. */
const stateIcon = (item: Item): SafeHtml => {
  if (item.kind === "issue") return item.state === "OPEN" ? ISSUE_ICON : ISSUE_CLOSED_ICON;
  return item.isDraft ? PR_DRAFT_ICON : PR_ICON;
};

const stateClass = (item: Item): string => (item.isDraft ? "draft" : `state-${item.state.toLowerCase()}`);

/**
 * The line that stays pinned once the title has scrolled away: the Item's state, its number and
 * its title in one ellipsised row, shaped like a Home PR row. Hidden until the client sees the
 * title leave the viewport, and hidden from screen readers always: the title above says all of it.
 */
const compactBar = (item: Item): SafeHtml =>
  html`<div class="item-compact" aria-hidden="true"><span class="pr-icon ${stateClass(item)}">${stateIcon(item)}</span><span class="pr-num">#${item.number}</span><span class="pr-title">${item.title}</span></div>`;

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

/** What one kind of Agent Session offers on the page: its gate, its verb, and what its run does. */
interface AgentButton {
  eligible: (detail: ItemDetail) => boolean;
  /** The plain verb, on the menu entry and on the run's chip. */
  label: string;
  /** The confirm step's words: what the run will do, said before anything starts. */
  confirm: (detail: ItemDetail) => SafeHtml;
}

/** One entry per Agent Session kind an Item page may start, in the order the menu lists them. */
const AGENT_BUTTONS: Record<AgentSessionKind, AgentButton> = {
  "pr-body": {
    eligible: canUpdatePrBody,
    label: "Update PR body",
    confirm: () => html`Rewrites this PR's body with <code>/visual-pr</code> and publishes it to GitHub.`,
  },
  "resolve-conflicts": {
    eligible: canResolveConflicts,
    label: "Resolve conflicts",
    // The gate runs first, so an eligible PR carries both branches the words name.
    confirm: (detail) =>
      html`Merges <code>${detail.baseRefName}</code> into <code>${detail.headRefName}</code>, resolves the conflicts, runs the repo's checks and pushes <code>${detail.headRefName}</code>.`,
  },
};

const AGENT_KINDS: readonly AgentSessionKind[] = ["pr-body", "resolve-conflicts"];

/** Where an Item's run of one kind is started, followed and dismissed. */
const agentPath = (item: Item, kind: AgentSessionKind): string => `/api/agent/${kind}/${item.repo}/${item.number}`;

/** Where an Item's Implementation is opened: one POST, and the terminal takes it from there. */
const implementPath = (item: Item): string => `/api/implement/${item.repo}/${item.number}`;

/**
 * Whether this Item offers Implement: an open issue whose directory to open it in exists. Only an
 * issue is implemented — a pull request's work is already in flight.
 */
const canImplement = (detail: ItemDetail, implementation: Implementation | null): implementation is Implementation =>
  implementation !== null && detail.item.kind === "issue" && detail.item.state === "OPEN";

/**
 * PROTOTYPE (M2 Thread + Handoff): the quick actions the fake Thread panel offers, taken from the
 * same rules the real verbs use so the prototype shows the set the Item actually has. Handoff is
 * the panel's own (it needs a message to hand over), so it is not listed here.
 */
const prototypeActions = (detail: ItemDetail, implementation: Implementation | null): PrototypeAction[] => [
  ...AGENT_KINDS.filter((kind) => AGENT_BUTTONS[kind].eligible(detail)),
  ...(canImplement(detail, implementation) ? (["implement"] as const) : []),
];

/**
 * The Implement verb's confirm step: where the manager will open, said before it opens there. The
 * page keeps no chip for it — the terminal is the only place the work and its questions live.
 */
const implementVerb = (item: Item, implementation: Implementation): SafeHtml =>
  html`<details class="agent-verb"><summary>Implement</summary><div class="agent-confirm"><p>Opens <code>claude</code> as the manager in Rex session <code>${implementation.label}</code>, in <code>${implementation.directory}</code>, and leaves the work there.</p><button class="agent-start" type="button" data-implement="${implementPath(item)}">Run</button><button class="agent-cancel" type="button">Cancel</button><span class="agent-error" role="status"></span></div></details>`;

/**
 * The Agent menu: one entry per verb this Item offers, and one confirm step behind it, so the
 * owner reads what will happen before anything starts. A kind already running offers no second
 * run; another kind is free to run beside it. Implement comes first: it opens the manager, and
 * the terminal does the rest. No menu when no verb is offered.
 */
function agentMenu(detail: ItemDetail, sessions: AgentSession[], implementation: Implementation | null): SafeHtml | null {
  const { item } = detail;
  const running = new Set(sessions.filter((session) => session.state === "running").map((session) => session.kind));
  const implement = canImplement(detail, implementation) ? implementVerb(item, implementation) : null;
  const verbs = AGENT_KINDS.filter((kind) => AGENT_BUTTONS[kind].eligible(detail)).map((kind) => {
    const words = AGENT_BUTTONS[kind];
    return running.has(kind)
      ? html`<button class="agent-verb" type="button" disabled>${words.label}</button>`
      : html`<details class="agent-verb"><summary>${words.label}</summary><div class="agent-confirm"><p>${words.confirm(detail)}</p><button class="agent-start" type="button" data-agent-session="${agentPath(item, kind)}">Run</button><button class="agent-cancel" type="button">Cancel</button><span class="agent-error" role="status"></span></div></details>`;
  });
  return implement || verbs.length > 0
    ? html`<details class="agent-menu" id="agent-menu"><summary>${AGENT_ICON}Agent</summary><div class="agent-verbs">${implement}${verbs}</div></details>`
    : null;
}

/**
 * One kind's run, as a chip: what it says, what it was refused, how to resume it, and — once it
 * has finished — the ✕ that dismisses the record. A run can make its own PR stop qualifying (a
 * resolved conflict is no longer conflicting), so a chip outlives the menu entry that started it.
 */
function agentChip(detail: ItemDetail, session: AgentSession): SafeHtml {
  const { item } = detail;
  const running = session.state === "running";
  const note = running ? "running…" : session.state === "done" ? session.result : session.error;
  const refused =
    session.denials.length > 0 && html`<ul class="agent-session-denials">${session.denials.map(denialLine)}</ul>`;
  const resume = session.sessionId
    ? html`<code class="agent-session-resume" title="Copy to resume this Agent Session in the terminal">claude --resume ${session.sessionId}</code>`
    : null;
  const dismiss = running
    ? null
    : html`<button class="agent-dismiss" type="button" data-agent-dismiss title="Dismiss this run" aria-label="Dismiss this run">✕</button>`;
  return html`<details class="agent-chip ${session.state}" data-agent-session="${agentPath(item, session.kind)}"><summary>${AGENT_ICON}${AGENT_BUTTONS[session.kind].label}</summary><div class="agent-chip-body"><span class="agent-session-status${session.state === "failed" ? " failed" : ""}" role="status">${note ?? ""}</span>${refused}${resume}${dismiss}</div></details>`;
}

/** The menu and the chips beside it: what this Item may start, and what it has already run. */
function agentBlock(detail: ItemDetail, sessions: AgentSession[], implementation: Implementation | null): SafeHtml | null {
  const menu = agentMenu(detail, sessions, implementation);
  const chips = sessions.map((session) => agentChip(detail, session));
  return menu === null && chips.length === 0 ? null : html`${menu}${chips}`;
}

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

/** One refused action, after the fact: the tool, why it was refused, and never an approval. */
function denialLine(denial: DeniedAction): SafeHtml {
  // A denial the run only listed carries no message: the call it refused is then the line.
  const said = denial.message ?? Object.values(denial.input).find((value) => typeof value === "string");
  return html`<li><code>${denial.tool}</code>${said ? html` ${String(said).slice(0, 120)}` : null}</li>`;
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

function header(
  detail: ItemDetail,
  login: string | null,
  sessions: AgentSession[],
  implementation: Implementation | null,
  prototype: PrototypeView | null = null, // PROTOTYPE (M2): the Thread's fold lives on its own button
): SafeHtml {
  const { item } = detail;
  const state = item.state.toLowerCase();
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
  // PROTOTYPE (M2 Thread + Handoff): the Agent button the title line already had is the Thread
  // panel's only toggle, so the menu and its chips make way for it.
  const agents = prototype ? prototypeAgentButton(prototype) : agentBlock(detail, sessions, implementation);
  // The third row is a PR's health: its review decision, its checks, Copilot's icon and the
  // merge note. An issue carries none of the four, so it has no row at all.
  const health = item.kind === "pr" ? [reviewChip(detail), checksSummary(detail.checks), copilot, mergeNote(detail)] : [];
  return html`<div class="item-head">
  <h1 id="item-title"><span class="item-title-text">${item.title}</span>${agents && html`<span class="item-agents">${agents}</span>`}</h1>
  <div class="row" id="item-meta"><span class="badge state-${state}">${state}</span><a class="gh-ref" href="${item.url}" target="_blank" rel="noreferrer">${item.repo}#${item.number}</a><span class="meta-small meta-end">${userLink(item.author)} <span class="muted">updated ${item.updatedAt.slice(0, 10)}</span></span></div>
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
  const who = html`<div class="who">${userLink(comment.author)} <span>${when(comment.createdAt)}</span>${where} ${ghLink(comment.url)}</div>`;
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
  const who = html`<div class="who">${userLink(review.author)} <span class="review-state ${kind}">${label}</span> <span>${when(review.submittedAt)}</span> ${ghLink(review.url)}</div>`;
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
 * The whole page body for a fetched Item; `login` is the owner's, which marks their own PRs, and
 * `implementation` is where its Implement verb would open, or null when it offers none.
 *
 * PROTOTYPE (M2 Thread + Handoff): `prototype` names the throwaway docked Thread panel, and the
 * panel and its toggle come from `prototype-m2.ts`. Without it the page is exactly today's.
 */
export function itemPage(
  detail: ItemDetail,
  graph: GraphData,
  login: string | null,
  sessions: AgentSession[] = [],
  implementation: Implementation | null = null,
  prototype: PrototypeView | null = null,
): SafeHtml {
  const { item } = detail;
  const body = bodyHtml(item.body, item.bodyHTML);
  const history = historyHtml(detail);
  const diff = item.kind === "pr" && html`<div class="tab-pane" data-pane="diff">${diffPane(detail.files)}</div>`;
  const content = html`<div class="tab-pane" data-pane="overview"><div id="graph-slot">${graphSlot(graph)}</div>${body}</div>
  <div class="tab-pane" data-pane="history">${panel("history", "History", history)}</div>
  ${diff}`;
  const head = header(detail, login, sessions, implementation, prototype);
  // PROTOTYPE (M2): the head stands outside the thrownaway panel's two columns, so the panel can
  // hang from the header the page pins. Without a variant the page is exactly today's.
  return prototype
    ? prototypeItemPage(prototype, item, head, content, prototypeActions(detail, implementation))
    : html`<div id="item-page">${head}${content}</div>`;
}

/** An Item of a repository outside the Allowlist: its name and the way to GitHub, nothing fetched. */
export const untrackedItem = (repo: string, number: number, title: string): SafeHtml =>
  html`<h1>${title}</h1><p class="muted">Not a tracked repository</p><p>${ghLink(`https://github.com/${repo}/issues/${number}`, "open on GitHub ↗")}</p>`;
