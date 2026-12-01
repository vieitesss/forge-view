// The three prototype screens. Home is a shell the client fills repo by repo; Item and
// Repo pages return their shell at once and stream one section at a time.

import type { Check, Comment, ItemCore } from "./data.ts";
import { buildGraph, type ChangedFile, type GraphData, type ItemRef, type Link, type RepoSnapshot } from "./domain.ts";
import { esc, itemLink, repoLink, stateBadge, userLink } from "./html.ts";
import { RECENT_DAYS } from "./config.ts";
import { markdownHtml } from "./markdown.ts";

const skeleton = (rows: number, tall = false): string =>
  `<div class="skel head"></div>${Array.from({ length: rows }, (_, index) => `<div class="skel${index % 3 === 2 ? " w60" : ""}${tall ? " tall" : ""}"></div>`).join("")}`;

/** A panel whose `#s-<section>` the stream fills. `head` is extra chrome in the heading row. */
function panel(section: string, heading: string, body: string, options: { hidden?: boolean; prOnly?: boolean; head?: string } = {}): string {
  return `<div class="panel" data-section="${section}"${options.prOnly ? " data-pr-only" : ""}${options.hidden ? " hidden" : ""}>
  <div class="panel-head"><h2 id="h-${section}">${esc(heading)}</h2>${options.head ?? ""}</div>
  <div id="s-${section}">${body}</div></div>`;
}

function graphPanel(title: string, height: number): string {
  return `<div class="panel" data-section="graph"><div class="panel-head"><h2>${esc(title)}</h2></div>
  <div class="graph-panel"><div class="graph-head"><span class="legend" id="graph-foot">d3-force + SVG · waiting for data</span></div>
  <div id="graph" style="height:${height}px"><div class="skel tall"></div></div></div></div>`;
}

export function homeContent(): string {
  return `<h1>In-flight PRs</h1>
<p class="muted">Open pull requests you authored in any Tracked Repository, with their Links. Each Tracked Repository is one GraphQL request, fired in parallel; this page fills in as they arrive.</p>
<section id="inflight"><p class="muted" id="home-empty">waiting for the first Tracked Repository…</p></section>
<div id="home-errors"></div>`;
}

/* ---------- Item page ---------- */

export function itemContent(repo: string, number: number, known: ItemRef | null): string {
  return `<div id="item-page">
  <div class="item-head">
    <h1 id="item-title">${esc(known?.title ?? `${repo}#${number}`)}</h1>
    <div class="row" id="item-meta">${skeleton(1)}</div>
  </div>
  <div id="page-errors"></div>
  ${panel("links", "Links", skeleton(2))}
  ${panel("incoming", "Linked from", "", { hidden: true })}
  ${panel("body", "Body", skeleton(4, true))}
  ${graphPanel("Relation Graph · one hop", 340)}
  ${panel("checks", "CI checks", skeleton(3), { prOnly: true })}
  ${panel("threads", "Review threads", "", { hidden: true, prOnly: true })}
  ${panel("comments", "Comments", skeleton(3))}
  ${panel("diff", "Changed files", skeleton(4, true), {
    prOnly: true,
    head: `<div class="seg" id="diff-view-switch"><button data-view="stacked">Stacked</button><button data-view="split">Split</button></div>`,
  })}
</div>`;
}

/** The title row, once the Item itself is known. */
export function itemHead(item: ItemRef): { html: string } {
  return {
    html: `${stateBadge(item.state)}<span class="muted">${esc(item.repo)}#${item.number}</span>
      ${repoLink(item.repo)}${userLink(item.author, item.authorUrl)}
      <span class="muted">updated ${esc((item.updatedAt ?? "").slice(0, 10))}</span>
      <a class="gh" href="${esc(item.url)}" target="_blank" rel="noreferrer">open on GitHub ↗</a>`,
  };
}

/** GitHub-flavoured Markdown, capped so one huge body cannot dominate the page. */
async function markdownBlock(body: string, repo: string, cap: number): Promise<string> {
  const text = body.slice(0, cap);
  if (!text.trim()) return '<p class="muted">empty</p>';
  return `<div class="md">${await markdownHtml(text, repo)}</div>`;
}

function linksList(links: Link[]): string {
  const ordered = [...links].sort((a, b) => Number(b.closing) - Number(a.closing));
  return `<ul class="links">${ordered.map((link) => `<li>${itemLink(link.target, { closing: link.closing, showRepo: true })}</li>`).join("")}</ul>`;
}

export function linksSection(links: Link[]): { heading: string; html: string } {
  return {
    heading: `Links (${links.length})`,
    html: links.length ? linksList(links) : '<p class="muted">No Links in this body and no Closing Links recorded by GitHub.</p>',
  };
}

export function incomingSection(incoming: ItemRef[]): { heading: string; html: string } {
  return {
    heading: `Linked from (${incoming.length})`,
    html: `<ul class="links">${incoming.map((ref) => `<li>${itemLink(ref, { showRepo: true })}</li>`).join("")}</ul>`,
  };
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

export async function commentsSection(core: ItemCore): Promise<{ heading: string; html: string }> {
  const rendered = await Promise.all(core.comments.map((comment) => commentBlock(comment, core.item.repo)));
  return { heading: `Comments (${core.commentCount})`, html: rendered.join("") || '<p class="muted">no comments</p>' };
}

export async function threadsSection(core: ItemCore): Promise<{ heading: string; html: string }> {
  const rendered = await Promise.all(
    core.reviewThreads.map(async (thread) => {
      const comments = await Promise.all(thread.comments.map((comment) => commentBlock(comment, core.item.repo)));
      return `<div class="thread${thread.resolved ? " resolved" : ""}"><div class="muted">${thread.resolved ? "resolved" : "open"}${
        thread.outdated ? " · outdated" : ""
      }</div>${comments.join("")}</div>`;
    }),
  );
  return { heading: `Review threads (${core.reviewThreads.length})`, html: rendered.join("") };
}

type CheckGroup = "failing" | "pending" | "success";

function checkGroup(state: string): CheckGroup {
  if (/fail|error|cancel|timed|action_required/.test(state)) return "failing";
  if (/success|passed|neutral|skipped/.test(state)) return "success";
  return "pending";
}

const GROUP_LABEL: Record<CheckGroup, string> = { failing: "failing", pending: "pending", success: "passing" };

/** Checks as three collapsible groups — failing first, then pending, then passing. */
export function checksSection(checks: { state: string; contexts: Check[] }): { heading: string; html: string } {
  const groups: Record<CheckGroup, Check[]> = { failing: [], pending: [], success: [] };
  for (const check of checks.contexts) groups[checkGroup(check.state)].push(check);
  const html = (["failing", "pending", "success"] as const)
    .filter((key) => groups[key].length)
    .map(
      (key) => `<details class="check-group ${key}"><summary><span class="dot"></span>${GROUP_LABEL[key]} · ${groups[key].length} check${
        groups[key].length === 1 ? "" : "s"
      }</summary><ul>${groups[key]
        .map(
          (check) =>
            `<li><span class="state">${esc(check.state)}</span> ${esc(check.name)}${
              check.url ? ` <a class="gh" href="${esc(check.url)}" target="_blank" rel="noreferrer">↗</a>` : ""
            }</li>`,
        )
        .join("")}</ul></details>`,
    )
    .join("");
  return {
    heading: `CI checks · ${checks.state.toLowerCase()}`,
    html: `<div class="checks">${html || '<span class="muted">no checks reported</span>'}</div>`,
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
  return graph;
}

/* ---------- Repo page ---------- */

export function repoContent(repo: string): string {
  return `<div id="repo-page">
  <h1>${esc(repo)}</h1>
  <div class="row muted" id="s-meta">${skeleton(1)}</div>
  <div id="page-errors"></div>
  <div class="columns">
    ${panel("open-prs", "Open PRs", skeleton(5))}
    ${panel("open-issues", "Open issues", skeleton(5))}
    ${panel("merged", `Merged in the last ${RECENT_DAYS} days`, skeleton(4))}
    ${panel("closed", `Closed in the last ${RECENT_DAYS} days`, skeleton(4))}
  </div>
</div>`;
}

function itemRows(refs: ItemRef[]): string {
  if (!refs.length) return '<p class="muted">nothing here</p>';
  return `<table class="list">${refs
    .map(
      (ref) =>
        `<tr><td class="num">#${ref.number}</td><td>${itemLink(ref)}</td><td class="num muted">${esc((ref.updatedAt ?? "").slice(0, 10))}</td></tr>`,
    )
    .join("")}</table>`;
}

export function repoMeta(snapshot: RepoSnapshot): { html: string } {
  return { html: `${repoLink(snapshot.repo)} · ${snapshot.ms} ms · fetched just now` };
}

export function repoLists(snapshot: RepoSnapshot): Record<string, { heading: string; html: string }> {
  return {
    "open-prs": { heading: `Open PRs (${snapshot.openPRs.length})`, html: itemRows(snapshot.openPRs) },
    "open-issues": { heading: `Open issues (${snapshot.openIssues.length})`, html: itemRows(snapshot.openIssues) },
    merged: { heading: `Merged in the last ${RECENT_DAYS} days (${snapshot.recentlyMerged.length})`, html: itemRows(snapshot.recentlyMerged) },
    closed: { heading: `Closed in the last ${RECENT_DAYS} days (${snapshot.recentlyClosed.length})`, html: itemRows(snapshot.recentlyClosed) },
  };
}
