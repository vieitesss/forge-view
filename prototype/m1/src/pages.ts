// The three prototype screens. Home is a shell the client fills repo by repo; Item and
// Repo pages return their shell at once and stream one section at a time.

import type { Check, Comment, Commit, ItemCore } from "./data.ts";
import { buildGraph, FOCUS_COLOR, STATE_COLOR, type ChangedFile, type GraphData, type ItemRef, type RepoSnapshot } from "./domain.ts";
import { esc, itemHref, repoLink, stateBadge, userLink } from "./html.ts";
import { ISSUE_ICON, PR_ICON } from "./icons.ts";
import { markdownHtml } from "./markdown.ts";

const skeleton = (rows: number, tall = false): string =>
  `<div class="skel head"></div>${Array.from({ length: rows }, (_, index) => `<div class="skel${index % 3 === 2 ? " w60" : ""}${tall ? " tall" : ""}"></div>`).join("")}`;

/** A panel whose `#s-<section>` the stream fills. `head` is extra chrome in the heading row. */
function panel(section: string, heading: string, body: string, options: { hidden?: boolean; prOnly?: boolean; head?: string } = {}): string {
  return `<div class="panel" data-section="${section}"${options.prOnly ? " data-pr-only" : ""}${options.hidden ? " hidden" : ""}>
  <div class="panel-head"><h2 id="h-${section}">${esc(heading)}</h2>${options.head ?? ""}</div>
  <div id="s-${section}">${body}</div></div>`;
}

/** Legend swatches use the same shapes and colours the graph draws. */
function graphLegend(): string {
  const swatch = (shape: string): string => `<svg width="16" height="16" viewBox="-8 -8 16 16" aria-hidden="true">${shape}</svg>`;
  const dot = (color: string): string => `<i style="background:${color}"></i>`;
  const edge = (cls: string): string =>
    `<svg width="34" height="16" viewBox="0 0 34 16" aria-hidden="true"><line x1="1" y1="8" x2="26" y2="8" class="edge ${cls}"/><path d="M33 8 L25 4 L25 12 Z" class="arrow ${cls}"/></svg>`;
  return `<div class="graph-legend">
    <span>${swatch('<circle r="6" fill="#8b949e"/>')} pull request</span>
    <span>${swatch('<rect x="-6" y="-6" width="12" height="12" rx="2" fill="#8b949e"/>')} issue</span>
    <span>${dot(STATE_COLOR.OPEN)} open</span><span>${dot(STATE_COLOR.MERGED)} merged</span><span>${dot(STATE_COLOR.CLOSED)} closed</span>
    <span>${swatch(`<circle r="6" fill="#8b949e" style="stroke:${FOCUS_COLOR}" stroke-width="2.5"/>`)} this Item</span>
    <span>${edge("closing")} closes</span><span>${edge("plain")} mentions</span>
  </div>`;
}

/** The graph sits directly on the page: a heading, the canvas, and one muted legend row. */
function graphPanel(title: string, height: number): string {
  return `<div class="panel" data-section="graph"><div class="panel-head"><h2>${esc(title)}</h2></div>
  <div id="graph" style="height:${height}px"><div class="skel tall"></div></div>${graphLegend()}</div>`;
}

export function homeContent(): string {
  return `<div class="home-tools"><span>List style</span>
  <div class="seg" id="home-variant" role="group" aria-label="Home list variant">
    <button data-variant="a">Variant A</button><button data-variant="b">Variant B</button><button data-variant="c">Variant C</button>
  </div></div>
<section id="inflight"><p class="muted" id="home-empty">waiting for the first Tracked Repository…</p></section>
<div id="home-errors"></div>`;
}

/* ---------- Item page ---------- */

export function itemContent(repo: string, number: number, known: ItemRef | null): string {
  return `<div id="item-page">
  <div class="item-sticky">
    <h1 id="item-title">${esc(known?.title ?? `${repo}#${number}`)}</h1>
    <div class="row" id="item-meta">${skeleton(1)}</div>
    <nav class="tabs" aria-label="Item views">
      <a class="tab" data-tab="overview" href="#overview">Overview</a>
      <a class="tab" data-tab="history" href="#history">History</a>
      <a class="tab" data-tab="diff" data-pr-only href="#diff">Diff</a>
    </nav>
  </div>
  <div id="page-errors"></div>
  <div class="tab-pane" data-pane="overview">
    ${graphPanel("Relation Graph · one hop", 340)}
    ${panel("body", "Body", skeleton(4, true))}
    ${panel("checks", "CI checks", skeleton(3), { prOnly: true })}
  </div>
  <div class="tab-pane" data-pane="history">
    ${panel("history", "History", skeleton(4))}
  </div>
  <div class="tab-pane" data-pane="diff" data-pr-only>
    ${panel("diff", "Changed files", skeleton(4, true), {
      head: `<div class="seg" id="diff-view-switch"><button data-view="stacked">Stacked</button><button data-view="split">Split</button></div>`,
    })}
  </div>
</div>`;
}

/** The metadata line of the sticky header, once the Item itself is known: badge at full size, the rest small. */
export function itemHead(item: ItemRef): { html: string } {
  return {
    html: `${stateBadge(item.state)}<span class="meta-small"><span class="muted">${esc(item.repo)}#${item.number}</span>
      ${repoLink(item.repo)}${userLink(item.author, item.authorUrl)}
      <span class="muted">updated ${esc((item.updatedAt ?? "").slice(0, 10))}</span>
      <a class="gh" href="${esc(item.url)}" target="_blank" rel="noreferrer">open on GitHub ↗</a></span>`,
  };
}

/** GitHub-flavoured Markdown, capped so one huge body cannot dominate the page. */
async function markdownBlock(body: string, repo: string, cap: number): Promise<string> {
  const text = body.slice(0, cap);
  if (!text.trim()) return '<p class="muted">empty</p>';
  return `<div class="md">${await markdownHtml(text, repo)}</div>`;
}

export function bodySection(core: ItemCore): Promise<string> {
  return markdownBlock(core.body, core.item.repo, 20_000);
}

function commentBlock(comment: Comment, repo: string): Promise<string> {
  const who = `<div class="who">${userLink(comment.author, comment.authorUrl)} <span>${esc(comment.createdAt.slice(0, 16).replace("T", " "))}</span>${
    comment.path ? `<span>${esc(comment.path)}${comment.line ? `:${comment.line}` : ""}</span>` : ""
  } <a class="gh" href="${esc(comment.url)}" target="_blank" rel="noreferrer">↗</a></div>`;
  return markdownBlock(comment.body, repo, 4000).then((body) => `<div class="comment">${who}${body}</div>`);
}

/** A review thread is one summary line; resolved ones start collapsed, open ones start open. */
async function threadBlock(thread: ItemCore["reviewThreads"][number], repo: string): Promise<string> {
  const first = thread.comments[0];
  const where = first?.path ? `${first.path}${first.line ? `:${first.line}` : ""}` : "review thread";
  const count = `${thread.comments.length} comment${thread.comments.length === 1 ? "" : "s"}`;
  const state = `${thread.resolved ? "resolved" : "open"}${thread.outdated ? " · outdated" : ""}`;
  const comments = await Promise.all(thread.comments.map((comment) => commentBlock(comment, repo)));
  return `<details class="thread${thread.resolved ? " resolved" : ""}"${thread.resolved ? "" : " open"}><summary><span class="path">${esc(where)}</span>
    <span class="muted">${esc(first?.author ?? "ghost")} · ${count} · ${state}</span></summary>${comments.join("")}</details>`;
}

function commitBlock(commit: Commit): string {
  return `<div class="commit"><span class="muted">commit</span> <a class="sha" href="${esc(commit.url)}" target="_blank" rel="noreferrer">${esc(commit.oid.slice(0, 7))}</a>
    <span class="headline">${esc(commit.headline)}</span>
    <span class="muted">${commit.author ? `${esc(commit.author)} · ` : ""}${esc(commit.committedAt.slice(0, 16).replace("T", " "))}</span></div>`;
}

/**
 * The Item's history, oldest first: commits, conversation comments and review threads
 * (a thread sits at its first comment).
 */
export async function historySection(core: ItemCore): Promise<{ heading: string; html: string }> {
  const repo = core.item.repo;
  const entries = [
    ...core.commits.map((commit) => ({ at: commit.committedAt, html: Promise.resolve(commitBlock(commit)) })),
    ...core.comments.map((comment) => ({ at: comment.createdAt, html: commentBlock(comment, repo) })),
    ...core.reviewThreads.map((thread) => ({ at: thread.comments[0]?.createdAt ?? "", html: threadBlock(thread, repo) })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const rendered = await Promise.all(entries.map((entry) => entry.html));
  return {
    heading: `History (${entries.length})`,
    html: rendered.map((html) => `<div class="event">${html}</div>`).join("") || '<p class="muted">nothing yet</p>',
  };
}

type CheckGroup = "failing" | "pending" | "success";

const GROUP_ORDER: CheckGroup[] = ["failing", "pending", "success"];

function checkGroup(state: string): CheckGroup {
  if (/fail|error|cancel|timed|action_required/.test(state)) return "failing";
  if (/success|passed|neutral|skipped/.test(state)) return "success";
  return "pending";
}

const checkRow = (check: Check): string =>
  `<li><span class="state">${esc(check.state)}</span> ${esc(check.name)}${
    check.url ? ` <a class="gh" href="${esc(check.url)}" target="_blank" rel="noreferrer">↗</a>` : ""
  }</li>`;

/** One job: the checks that share a name before ` (`, e.g. every `unit-tests (pkg)` matrix leg. */
interface Job {
  name: string;
  checks: Check[];
  worst: CheckGroup;
}

function jobsOf(checks: Check[]): Job[] {
  const byName = new Map<string, Check[]>();
  for (const check of checks) {
    const name = check.name.split(" (")[0] ?? check.name;
    byName.set(name, [...(byName.get(name) ?? []), check]);
  }
  return [...byName.entries()]
    .map(([name, members]) => {
      const sorted = [...members].sort((a, b) => GROUP_ORDER.indexOf(checkGroup(a.state)) - GROUP_ORDER.indexOf(checkGroup(b.state)));
      return { name, checks: sorted, worst: checkGroup(sorted[0]?.state ?? "") };
    })
    .sort((a, b) => GROUP_ORDER.indexOf(a.worst) - GROUP_ORDER.indexOf(b.worst));
}

function jobHtml(job: Job): string {
  if (job.checks.length === 1) {
    const [check] = job.checks as [Check];
    return `<div class="check-row ${job.worst}"><span class="dot"></span><ul>${checkRow(check)}</ul></div>`;
  }
  const failing = job.checks.filter((check) => checkGroup(check.state) === "failing").length;
  const summary =
    job.worst === "success"
      ? `${job.checks.length} checks · passing`
      : `${job.worst === "failing" ? `${failing} failing` : "pending"} of ${job.checks.length} checks`;
  return `<details class="check-group ${job.worst}"${job.worst === "success" ? "" : " open"}><summary><span class="dot"></span>${esc(job.name)} <span class="muted">· ${summary}</span></summary><ul>${job.checks
    .map(checkRow)
    .join("")}</ul></details>`;
}

/**
 * The whole checks section collapses behind one summary line (overall state and counts).
 * It starts collapsed when everything passes, open when any check fails or is pending.
 */
export function checksSection(checks: { state: string; contexts: Check[] }): { heading: string; html: string } {
  const counts = { failing: 0, pending: 0, success: 0 };
  for (const check of checks.contexts) counts[checkGroup(check.state)]++;
  const overall = checkGroup(checks.state.toLowerCase());
  const parts = [
    checks.state.toLowerCase(),
    `${checks.contexts.length} check${checks.contexts.length === 1 ? "" : "s"}`,
    ...(counts.failing ? [`${counts.failing} failing`] : []),
    ...(counts.pending ? [`${counts.pending} pending`] : []),
    ...(counts.success ? [`${counts.success} passing`] : []),
  ];
  const open = overall !== "success" || counts.failing + counts.pending > 0;
  const html = jobsOf(checks.contexts).map(jobHtml).join("");
  return {
    heading: "CI checks",
    html: `<details class="checks-all ${overall}"${open ? " open" : ""}><summary><span class="dot"></span>${esc(parts.join(" · "))}</summary>
      <div class="checks">${html || '<span class="muted">no checks reported</span>'}</div></details>`,
  };
}

export function diffHeading(files: ChangedFile[]): string {
  const additions = files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0);
  return `Changed files (${files.length}) · +${additions} −${deletions}`;
}

export function itemGraph(core: ItemCore): GraphData {
  const graph = buildGraph([{ item: core.item, links: core.links }], core.incoming);
  for (const ref of core.incoming) {
    if (graph.edges.some((edge) => edge.source === ref.id && edge.target === core.item.id)) continue;
    graph.edges.push({ source: ref.id, target: core.item.id, closing: core.links.some((link) => link.target.id === ref.id && link.closing) });
  }
  // Cross-repo nodes say where they live; the focused Item's own repository stays implicit.
  for (const node of graph.nodes) {
    if (node.repo.toLowerCase() !== core.item.repo.toLowerCase()) node.label = `${node.repo}${node.label}`;
  }
  return { ...graph, focus: core.item.id };
}

/* ---------- Repo page ---------- */

/** The repo name is the page title; the tabs are the two lists, their counts filled in as the snapshot arrives. */
export function repoContent(repo: string): string {
  return `<div id="repo-page">
  <div class="item-sticky">
    <h1>${esc(repo)}</h1>
    <nav class="tabs" aria-label="Repository views">
      <a class="tab" data-tab="prs" href="#prs">Pull requests <span id="s-count-prs"></span></a>
      <a class="tab" data-tab="issues" href="#issues">Issues <span id="s-count-issues"></span></a>
    </nav>
  </div>
  <div id="page-errors"></div>
  <div class="tab-pane" data-pane="prs"><div id="s-open-prs">${skeleton(5)}</div></div>
  <div class="tab-pane" data-pane="issues"><div id="s-open-issues">${skeleton(5)}</div></div>
</div>`;
}

/**
 * One row per Item: state icon, #n (once), title, author, updated date. Issue rows also carry
 * a Score cell: the worth-implementing score comes from Triage (M4), so it is a placeholder.
 */
function itemRows(refs: ItemRef[], kind: ItemRef["kind"]): string {
  if (!refs.length) return '<p class="muted">nothing here</p>';
  const score = kind === "issue";
  const rows = refs
    .map(
      (ref) =>
        `<tr><td class="icon"><span class="pr-icon state-${esc(ref.state.toLowerCase())}">${kind === "issue" ? ISSUE_ICON : PR_ICON}</span></td>` +
        `<td class="num">#${ref.number}</td>` +
        `<td><a class="item-ref" href="${esc(itemHref(ref.repo, ref.number))}" data-gh-item="${esc(ref.id)}">${esc(ref.title)}</a>` +
        ` <a class="gh" href="${esc(ref.url)}" target="_blank" rel="noreferrer" title="Open on GitHub">↗</a></td>` +
        `<td class="muted">${userLink(ref.author, ref.authorUrl)}</td>` +
        (score ? '<td class="num" title="Worth-implementing score: comes from Triage (M4)">—</td>' : "") +
        `<td class="num">${esc((ref.updatedAt ?? "").slice(0, 10))}</td></tr>`,
    )
    .join("");
  return `<table class="list"><thead><tr><th></th><th>#</th><th>Title</th><th>Author</th>${score ? "<th>Score</th>" : ""}<th>Updated</th></tr></thead><tbody>${rows}</tbody></table>`;
}

export function repoLists(snapshot: RepoSnapshot): Record<string, { html: string }> {
  return {
    "count-prs": { html: `(${snapshot.openPRs.length})` },
    "count-issues": { html: `(${snapshot.openIssues.length})` },
    "open-prs": { html: itemRows(snapshot.openPRs, "pr") },
    "open-issues": { html: itemRows(snapshot.openIssues, "issue") },
  };
}
