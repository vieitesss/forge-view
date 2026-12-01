// The three prototype screens. Home is a shell the client fills repo by repo; Item and
// Repo pages are server-rendered.

import type { ItemDetail } from "./data.ts";
import { buildGraph, type GraphData, type ItemRef, type Link, type RepoSnapshot } from "./domain.ts";
import { esc, itemLink, page, repoHref, repoLink, repoShort, stateBadge, userLink } from "./html.ts";
import { RECENT_DAYS } from "./config.ts";

function linksList(links: Link[]): string {
  const ordered = [...links].sort((a, b) => Number(b.closing) - Number(a.closing));
  return `<ul class="links">${ordered.map((link) => `<li>${itemLink(link.target, { closing: link.closing, showRepo: true })}</li>`).join("")}</ul>`;
}

export function homePage(owner: string, bundles: Record<string, number>): string {
  return page({
    title: "In-flight PRs",
    owner,
    active: "home",
    data: { bundles },
    content: `<h1>In-flight PRs</h1>
<p class="muted">Open pull requests you authored in any Tracked Repository, with their Links. Each Tracked Repository is one GraphQL request, fired in parallel; this page fills in as they arrive.</p>
<p class="muted" id="stream-status">connecting…</p>
<div class="home-layout">
  <section id="inflight"><p class="muted">waiting for the first Tracked Repository…</p></section>
  <section class="graph-panel">
    <div class="graph-head">
      <h2>Relation Graph</h2>
      <div class="lib-switch" id="lib-switch">
        <button data-lib="cytoscape" class="active">Cytoscape.js</button>
        <button data-lib="d3">d3-force + SVG</button>
      </div>
    </div>
    <div id="graph"></div>
    <div class="graph-foot" id="graph-foot"><span class="legend">nodes: In-flight PRs and one hop of their Links</span></div>
  </section>
</div>`,
  });
}

function diffBlock(patch: string): string {
  const lines = patch.split("\n").map((line) => {
    const cls = line.startsWith("@@") ? "hunk" : line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "";
    return cls ? `<span class="${cls}">${esc(line)}</span>` : esc(line);
  });
  return `<div class="diff">${lines.join("\n")}</div>`;
}

function commentBlock(comment: ItemDetail["comments"][number]): string {
  return `<div class="comment"><div class="who">${userLink(comment.author, comment.authorUrl)} <span>${esc(comment.createdAt.slice(0, 16).replace("T", " "))}</span>${
    comment.path ? `<span>${esc(comment.path)}${comment.line ? `:${comment.line}` : ""}</span>` : ""
  } <a class="gh" href="${esc(comment.url)}" target="_blank" rel="noreferrer">↗</a></div><pre class="body">${esc(comment.body.slice(0, 4000))}</pre></div>`;
}

export function itemPage(owner: string, detail: ItemDetail): string {
  const { item } = detail;
  const graph: GraphData = buildGraph(
    [{ item, links: detail.links }],
    detail.incoming,
  );
  for (const incoming of detail.incoming) {
    const edge = { source: incoming.id, target: item.id, closing: detail.links.some((l) => l.target.id === incoming.id && l.closing) };
    if (!graph.edges.some((e) => e.source === edge.source && e.target === edge.target)) graph.edges.push(edge);
    if (!graph.nodes.some((n) => n.id === incoming.id)) graph.nodes.push({ id: incoming.id, label: `#${incoming.number}`, repo: incoming.repo, kind: incoming.kind, state: incoming.state, title: incoming.title, url: incoming.url });
  }

  const sections: string[] = [];

  sections.push(`<div class="panel"><h2>Links (${detail.links.length})</h2>${
    detail.links.length ? linksList(detail.links) : '<p class="muted">No Links in this body and no Closing Links recorded by GitHub.</p>'
  }</div>`);

  if (detail.incoming.length) {
    sections.push(`<div class="panel"><h2>Linked from (${detail.incoming.length})</h2><ul class="links">${detail.incoming
      .map((ref) => `<li>${itemLink(ref, { showRepo: true })}</li>`)
      .join("")}</ul></div>`);
  }

  sections.push(`<div class="panel"><h2>Body</h2><pre class="body">${esc(detail.body.slice(0, 20000)) || '<span class="muted">empty</span>'}</pre></div>`);

  sections.push(`<div class="panel"><h2>Relation Graph · one hop</h2><div class="graph-panel" style="position:static">
    <div class="graph-head"><div class="lib-switch" id="lib-switch">
      <button data-lib="cytoscape" class="active">Cytoscape.js</button>
      <button data-lib="d3">d3-force + SVG</button>
    </div><span class="muted" id="graph-foot"></span></div>
    <div id="graph" style="height:340px"></div></div></div>`);

  if (detail.checks) {
    sections.push(`<div class="panel"><h2>CI checks · ${esc(detail.checks.state.toLowerCase())}</h2><div class="checks">${
      detail.checks.contexts
        .map((check) => {
          const good = /success|passed|neutral|skipped/.test(check.state);
          const bad = /fail|error|cancel|timed|action_required/.test(check.state);
          return `<div class="${good ? "ok" : bad ? "bad" : ""}">${esc(check.state || "unknown")} · ${esc(check.name)}${
            check.url ? ` <a class="gh" href="${esc(check.url)}" target="_blank" rel="noreferrer">↗</a>` : ""
          }</div>`;
        })
        .join("") || '<span class="muted">no checks reported</span>'
    }</div></div>`);
  }

  if (detail.reviewThreads.length) {
    sections.push(`<div class="panel"><h2>Review threads (${detail.reviewThreads.length})</h2>${detail.reviewThreads
      .map(
        (thread) =>
          `<div class="thread${thread.resolved ? " resolved" : ""}"><div class="muted">${thread.resolved ? "resolved" : "open"}${thread.outdated ? " · outdated" : ""}</div>${thread.comments
            .map(commentBlock)
            .join("")}</div>`,
      )
      .join("")}</div>`);
  }

  sections.push(`<div class="panel"><h2>Comments (${detail.commentCount})</h2>${
    detail.comments.map(commentBlock).join("") || '<p class="muted">no comments</p>'
  }</div>`);

  if (detail.files) {
    sections.push(`<div class="panel"><h2>Changed files (${detail.diffStat?.changedFiles ?? detail.files.length}) · +${detail.diffStat?.additions ?? 0} −${
      detail.diffStat?.deletions ?? 0
    }</h2>${detail.files
      .map(
        (file) =>
          `<div class="file"><div class="name">${esc(file.filename)} <span class="muted">${esc(file.status)} +${file.additions} −${file.deletions}</span></div>${diffBlock(
            file.patch,
          )}</div>`,
      )
      .join("") || '<p class="muted">no changed files</p>'}</div>`);
  }

  const content = `<div class="item-head">
  <h1>${esc(item.title)}</h1>
  <div class="row">${stateBadge(item.state)}<span class="muted">${esc(item.repo)}#${item.number}</span>
    ${repoLink(item.repo)}${userLink(item.author, item.authorUrl)}
    <span class="muted">updated ${esc((item.updatedAt ?? "").slice(0, 10))}</span>
    <a class="gh" href="${esc(item.url)}" target="_blank" rel="noreferrer">open on GitHub ↗</a></div>
</div>
${sections.join("\n")}`;

  return page({ title: `${repoShort(item.repo)}#${item.number}`, owner, active: item.repo, content, data: { graph } });
}

function itemRows(refs: ItemRef[], dateField?: "updated"): string {
  if (!refs.length) return '<p class="muted">nothing here</p>';
  return `<table class="list">${refs
    .map(
      (ref) =>
        `<tr><td class="num">#${ref.number}</td><td>${itemLink(ref)}</td><td class="num muted">${esc(
          (dateField === "updated" ? ref.updatedAt ?? "" : ref.updatedAt ?? "").slice(0, 10),
        )}</td></tr>`,
    )
    .join("")}</table>`;
}

export function repoPage(owner: string, snapshot: RepoSnapshot): string {
  const head = `<h1>${esc(snapshot.repo)}</h1>
<div class="row muted">${repoLink(snapshot.repo)} · ${snapshot.ms} ms · fetched just now</div>`;
  const content = `${head}
${snapshot.error ? `<div class="panel"><h2>error</h2><pre class="body">${esc(snapshot.error)}</pre></div>` : ""}
<div class="columns">
  <div class="panel"><h2>Open PRs (${snapshot.openPRs.length})</h2>${itemRows(snapshot.openPRs, "updated")}</div>
  <div class="panel"><h2>Open issues (${snapshot.openIssues.length})</h2>${itemRows(snapshot.openIssues, "updated")}</div>
  <div class="panel"><h2>Merged in the last ${RECENT_DAYS} days (${snapshot.recentlyMerged.length})</h2>${itemRows(snapshot.recentlyMerged)}</div>
  <div class="panel"><h2>Closed in the last ${RECENT_DAYS} days (${snapshot.recentlyClosed.length})</h2>${itemRows(snapshot.recentlyClosed)}</div>
</div>`;
  return page({ title: repoShort(snapshot.repo), owner, active: snapshot.repo, content });
}
