// Server-side HTML for the prototype. Plain template strings, no framework.

import { TRACKED_REPOS } from "./config.ts";
import type { ItemRef } from "./domain.ts";

export function esc(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] as string);
}

export const itemHref = (repo: string, number: number): string => `/item/${repo}/${number}`;
export const repoHref = (repo: string): string => `/repo/${repo}`;
export const repoShort = (repo: string): string => repo.split("/")[1] ?? repo;

export function stateBadge(state: string): string {
  return `<span class="badge state-${esc(state.toLowerCase())}">${esc(state.toLowerCase())}</span>`;
}

/** An Item reference: navigates to the Item page and shows the hover card. */
export function itemLink(ref: ItemRef, options: { closing?: boolean; showRepo?: boolean } = {}): string {
  const label = `${options.showRepo ? `${repoShort(ref.repo)}#` : "#"}${ref.number}`;
  return (
    `<a class="item-ref${options.closing ? " closing-link" : ""}" href="${esc(itemHref(ref.repo, ref.number))}" data-gh-item="${esc(ref.id)}">` +
    `${esc(label)} ${esc(ref.title)}${options.closing ? ' <span class="badge closing">closes</span>' : ""}</a>` +
    ` <a class="gh" href="${esc(ref.url)}" target="_blank" rel="noreferrer" title="Open on GitHub">↗</a>`
  );
}

export function repoLink(repo: string): string {
  return (
    `<a class="repo-ref" href="${esc(repoHref(repo))}">${esc(repo)}</a>` +
    ` <a class="gh" href="https://github.com/${esc(repo)}" target="_blank" rel="noreferrer" title="Open on GitHub">↗</a>`
  );
}

export function userLink(login: string | null, url: string | null): string {
  if (!login) return `<span class="muted">ghost</span>`;
  return `<a class="user-ref" href="${esc(url ?? `https://github.com/${login}`)}" target="_blank" rel="noreferrer">${esc(login)}</a>`;
}

/** Tracked Repositories in the order the sidebar shows them: grouped by owner, first seen first. */
function byOwner(): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const repo of TRACKED_REPOS) {
    const owner = repo.split("/")[0] ?? repo;
    groups.set(owner, [...(groups.get(owner) ?? []), repo]);
  }
  return groups;
}

/**
 * The left navigation every screen shares: Home, then the Tracked Repositories under their
 * owner. The collapse button leaves a narrow rail; the state lives in `localStorage` and is
 * applied by the inline script in <head>, so a collapsed page never flashes open.
 */
function sidebar(owner: string, active: string): string {
  const groups = [...byOwner()]
    .map(
      ([org, repos]) => `<div class="nav-owner"><h2>${esc(org)}</h2><ul class="repos">${repos
        .map(
          (repo) =>
            `<li><a href="${esc(repoHref(repo))}"${active === repo ? ' class="active"' : ""} title="${esc(repo)}">` +
            `<span class="initial">${esc(repoShort(repo).slice(0, 1).toUpperCase())}</span>` +
            `<span class="label">${esc(repoShort(repo))}</span></a></li>`,
        )
        .join("")}</ul></div>`,
    )
    .join("");
  return `<aside class="sidebar" id="sidebar">
  <div class="sidebar-top">
    <a class="brand" href="/" title="Forge View">
      <span class="brand-mark">FV</span>
      <span class="brand-name">Forge View<span class="proto">prototype</span></span>
    </a>
    <button id="sidebar-toggle" type="button" aria-controls="sidebar-nav" aria-label="Collapse sidebar"></button>
  </div>
  <nav class="sidebar-nav" id="sidebar-nav">
    <a class="home-link${active === "home" ? " active" : ""}" href="/" title="Home">
      <span class="initial">⌂</span><span class="label">Home</span>
    </a>
    <p class="nav-label">Tracked Repositories</p>
    ${groups}
  </nav>
  <div class="sidebar-foot">
    <span class="who">${userLink(owner, `https://github.com/${owner}`)}</span>
    <div class="font-switch" id="font-switch" role="group" aria-label="Font">
      <button data-font-choice="geist">Geist + Helix</button>
      <button data-font-choice="system">System</button>
      <button data-font-choice="inter">Inter</button>
      <button data-font-choice="plex">IBM Plex</button>
    </div>
  </div>
</aside>`;
}

export interface PageOptions {
  title: string;
  owner: string;
  active: string;
  content: string;
}

/**
 * The page shell: document head, top bar, and the content column. A streamed page appends
 * its sections after this and closes with `PAGE_END`; a one-shot page concatenates both.
 */
export function page({ title, owner, active, content }: PageOptions): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Forge View prototype</title>
<script>try{var f=localStorage.getItem("forge-font");if(f)document.documentElement.dataset.font=f;
var s=localStorage.getItem("forge-sidebar");if(s==="collapsed")document.documentElement.dataset.sidebar=s}catch(e){}
window.__pending=[];window.__section=function(n,p){window.__pending.push([n,p])};</script>
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<!-- Only the Inter and IBM Plex pairs need it, so it must not block the first paint. -->
<link rel="stylesheet" media="print" onload="this.media='all'" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600&family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap">
<style>${STYLES}</style>
</head>
<body>
<div class="layout">
${sidebar(owner, active)}
<script src="/assets/app.js"></script>
<main class="shell">${content}`;
}

/** The end of every page: closes the document and starts the feedback overlay. */
export const PAGE_END = `</main>
</div>
<script type="module" src="/assets/feedback.js"></script>
</body>
</html>`;

/** One section, sent while the page streams: replaces its skeleton, in document order-free. */
export function sectionChunk(section: string, payload: unknown): string {
  // `<\/` cannot close the script element, and inside a JSON string it still means `/`.
  const json = JSON.stringify(payload).replace(/<\//g, "<\\/");
  return `<script>__section(${JSON.stringify(section)},${json})</script>`;
}

export const STYLES = `
@font-face { font-family: "Geist"; src: url("/fonts/Geist-Regular.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "Geist"; src: url("/fonts/Geist-Medium.woff2") format("woff2"); font-weight: 500; font-display: swap; }
@font-face { font-family: "Geist"; src: url("/fonts/Geist-SemiBold.woff2") format("woff2"); font-weight: 600; font-display: swap; }
@font-face { font-family: "Geist"; src: url("/fonts/Geist-Bold.woff2") format("woff2"); font-weight: 700; font-display: swap; }
@font-face { font-family: "Helix Mono"; src: url("/fonts/HelixMono-Regular.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "Helix Mono"; src: url("/fonts/HelixMono-Medium.woff2") format("woff2"); font-weight: 500; font-display: swap; }
@font-face { font-family: "Helix Mono"; src: url("/fonts/HelixMono-SemiBold.woff2") format("woff2"); font-weight: 600; font-display: swap; }
@font-face { font-family: "Helix Mono"; src: url("/fonts/HelixMono-Bold.woff2") format("woff2"); font-weight: 700; font-display: swap; }
:root {
  --bg: #0f1115; --panel: #161a21; --panel-2: #1c222b; --line: #2a3240; --text: #d9e0ea;
  --muted: #8b98a9; --accent: #5aa9e6; --closing: #e0705a; --ok: #5fbf86; --warn: #d9a750;
  --sans: "Geist", ui-sans-serif, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --mono: "Helix Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --shell: 810px;
  color-scheme: dark;
}
html[data-font="system"] {
  --sans: ui-sans-serif, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
html[data-font="inter"] {
  --sans: "Inter", ui-sans-serif, -apple-system, "Segoe UI", Roboto, sans-serif;
  --mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
}
html[data-font="plex"] {
  --sans: "IBM Plex Sans", ui-sans-serif, -apple-system, "Segoe UI", Roboto, sans-serif;
  --mono: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.6 var(--sans); }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
.shell { width: 100%; max-width: var(--shell); margin: 0 auto; padding: 0 20px; }
main.shell { flex: 1 1 auto; min-width: 0; padding: 20px 20px 80px; }
.layout { display: flex; align-items: flex-start; }
.sidebar { position: sticky; top: 0; flex: 0 0 auto; display: flex; flex-direction: column; gap: 12px;
  width: 232px; height: 100vh; overflow-y: auto; padding: 10px 12px 14px;
  background: var(--panel); border-right: 1px solid var(--line); font-size: 14px; }
.sidebar-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.brand { font-weight: 650; font-size: 17px; color: var(--text); display: flex; align-items: baseline; gap: 8px; }
.brand .proto { font-size: 11px; letter-spacing: .12em; text-transform: uppercase; color: var(--warn); }
.brand-mark { display: none; font: 600 15px/1 var(--mono); }
#sidebar-toggle { background: var(--panel-2); color: var(--muted); border: 1px solid var(--line); border-radius: 5px;
  padding: 2px 7px; font: inherit; line-height: 1.2; cursor: pointer; }
#sidebar-toggle::before { content: "«"; }
#sidebar-toggle:hover { color: var(--text); border-color: var(--accent); }
.sidebar-nav { display: flex; flex-direction: column; gap: 2px; }
.sidebar-nav .nav-label { margin: 8px 0 0; font-size: 11px; letter-spacing: .1em; text-transform: uppercase; color: var(--muted); }
.nav-owner h2 { margin: 10px 0 2px; font-size: 12px; font-weight: 600; }
.sidebar .repos { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.sidebar .repos a, .sidebar .home-link { display: flex; gap: 8px; align-items: baseline;
  padding: 3px 8px; border-radius: 6px; border: 1px solid transparent; color: var(--text); font-size: 13px; }
.sidebar .repos a .initial { display: none; }
.sidebar .repos a:hover, .sidebar .home-link:hover, .sidebar .repos a.active, .sidebar .home-link.active {
  border-color: var(--accent); text-decoration: none; }
.sidebar-foot { margin-top: auto; display: flex; flex-direction: column; gap: 8px; }
.sidebar .who { font-size: 13px; }
.font-switch, .seg { display: flex; gap: 4px; }
.sidebar .font-switch { flex-wrap: wrap; }
.font-switch button, .seg button { background: var(--panel-2); color: var(--muted); border: 1px solid var(--line); border-radius: 5px;
  padding: 3px 8px; font-size: 12px; font-family: inherit; cursor: pointer; }
.font-switch button.active, .seg button.active { color: var(--text); border-color: var(--accent); }
html[data-sidebar="collapsed"] .sidebar { width: 58px; padding: 8px 6px; }
html[data-sidebar="collapsed"] #sidebar-toggle::before { content: "»"; }
html[data-sidebar="collapsed"] .sidebar .sidebar-top { flex-direction: column; align-items: center; }
html[data-sidebar="collapsed"] .sidebar .brand-name, html[data-sidebar="collapsed"] .sidebar .label,
html[data-sidebar="collapsed"] .sidebar .nav-label, html[data-sidebar="collapsed"] .sidebar .nav-owner h2,
html[data-sidebar="collapsed"] .sidebar .font-switch, html[data-sidebar="collapsed"] .sidebar .who { display: none; }
html[data-sidebar="collapsed"] .sidebar .brand-mark, html[data-sidebar="collapsed"] .sidebar .repos a .initial { display: inline; }
html[data-sidebar="collapsed"] .sidebar .home-link, html[data-sidebar="collapsed"] .sidebar .repos a {
  justify-content: center; gap: 0; padding: 3px 0; }
html[data-sidebar="collapsed"] .sidebar .nav-owner + .nav-owner { margin-top: 6px; }
h1 { font-size: 22px; line-height: 1.3; margin: 0 0 4px; }
h2 { font-size: 15px; }
.muted { color: var(--muted); }
.badge { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; padding: 1px 6px; border-radius: 4px;
  border: 1px solid var(--line); color: var(--muted); }
.badge.state-open { color: var(--ok); border-color: #2e4d3c; }
.badge.state-merged { color: #b18ae0; border-color: #453560; }
.badge.state-closed { color: var(--closing); border-color: #5a3630; }
.badge.closing { color: var(--closing); border-color: #5a3630; text-transform: none; }
.gh { font-size: 12px; color: var(--muted); }
.repo-group { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 10px 14px; margin-bottom: 14px; }
.repo-group h2 { font-size: 22px; line-height: 1.3; margin: 0 0 8px; display: flex; gap: 8px; align-items: baseline; }
.repo-group h2 .gh { font-size: 12px; font-weight: 400; }
.pr-card { border-top: 1px solid var(--line); padding: 8px 0; }
.pr-card:first-of-type { border-top: 0; }
.pr-title { font-weight: 550; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.closing-link { color: var(--closing); }
.item-ref .closes { margin-left: 4px; }
.graph-panel { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; }
.graph-head { display: flex; gap: 10px; align-items: center; justify-content: space-between; padding: 6px 10px; border-bottom: 1px solid var(--line);
  font-size: 12px; color: var(--muted); }
#graph { height: min(74vh, 720px); }
#graph svg { width: 100%; height: 100%; display: block; }
.legend { display: flex; gap: 12px; flex-wrap: wrap; font-size: 12px; color: var(--muted); }
.legend i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; }
.graph-legend { display: flex; flex-wrap: wrap; gap: 6px 16px; align-items: center; padding: 6px 10px; border-top: 1px solid var(--line);
  font-size: 12px; color: var(--muted); }
.graph-legend span { display: inline-flex; gap: 5px; align-items: center; }
.graph-legend i { width: 10px; height: 10px; border-radius: 50%; display: inline-block; }
.graph-legend .edge { stroke-width: 2; } .graph-legend .edge.closing { stroke: #e0705a; } .graph-legend .edge.plain { stroke: #6b7a8c; stroke-dasharray: 4 3; }
.graph-legend .arrow.closing { fill: #e0705a; } .graph-legend .arrow.plain { fill: #6b7a8c; }
.hover-card { position: fixed; z-index: 50; max-width: 420px; background: var(--panel-2); border: 1px solid var(--line);
  border-radius: 8px; padding: 8px 10px; box-shadow: 0 10px 28px #0009; pointer-events: none; display: none; font-size: 13px; }
.hover-card.on { display: block; }
.hover-card .head { display: flex; gap: 6px; align-items: baseline; font-weight: 600; }
.hover-card .meta { color: var(--muted); font-size: 12px; margin: 2px 0 4px; }
.hover-card pre { margin: 0; font: 12px/1.45 var(--mono); color: var(--text); white-space: pre-wrap; max-height: 12em; overflow: hidden; }
.item-head { display: flex; flex-direction: column; gap: 6px; margin-bottom: 16px; }
.item-head .row { display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
.panel { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; margin-bottom: 14px; }
.panel-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: 8px; }
.panel h2 { margin: 0 0 8px; font-size: 12px; text-transform: uppercase; letter-spacing: .07em; color: var(--muted); }
.panel-head h2 { margin: 0; }
/* Rendered Markdown, GitHub-flavoured. */
.md { font-size: 16px; line-height: 1.6; overflow-wrap: anywhere; }
.md > :first-child { margin-top: 0; }
.md > :last-child { margin-bottom: 0; }
.md h1, .md h2, .md h3, .md h4 { margin: 18px 0 8px; line-height: 1.3; }
.md h1 { font-size: 22px; } .md h2 { font-size: 19px; } .md h3 { font-size: 17px; } .md h4 { font-size: 16px; }
.md p, .md ul, .md ol, .md blockquote, .md table { margin: 0 0 12px; }
.md ul, .md ol { padding-left: 22px; }
.md li { margin: 3px 0; }
.md blockquote { border-left: 3px solid var(--line); margin-left: 0; padding-left: 12px; color: var(--muted); }
.md code { font: 13.5px/1.5 var(--mono); background: var(--panel-2); border-radius: 4px; padding: 1px 4px; }
.md pre { background: #0c0f13; border: 1px solid var(--line); border-radius: 6px; padding: 10px 12px; overflow: auto; margin: 0 0 12px; }
.md pre code { background: none; padding: 0; font-size: 13.5px; }
.md table { border-collapse: collapse; }
.md th, .md td { border: 1px solid var(--line); padding: 4px 8px; }
.md img { max-width: 100%; }
.md hr { border: 0; border-top: 1px solid var(--line); margin: 16px 0; }
pre.body { white-space: pre-wrap; font: 13.5px/1.6 var(--mono); margin: 0; }
.comment { border-top: 1px solid var(--line); padding: 10px 0; }
.comment:first-of-type { border-top: 0; }
.comment .who { font-size: 12px; color: var(--muted); margin-bottom: 6px; display: flex; gap: 8px; flex-wrap: wrap; }
.thread { border-left: 2px solid var(--line); padding-left: 10px; margin: 8px 0; }
.thread.resolved { border-color: var(--ok); }
.checks { display: flex; flex-direction: column; gap: 4px; font-size: 14px; }
.check-group, .check-row { border: 1px solid var(--line); border-radius: 6px; padding: 2px 8px; }
.check-group summary { cursor: pointer; list-style: none; display: flex; gap: 8px; align-items: baseline; padding: 2px 0; }
.check-group summary::-webkit-details-marker { display: none; }
.check-group summary::before { content: "▸"; color: var(--muted); }
.check-group[open] summary::before { content: "▾"; }
.check-row { display: flex; gap: 8px; align-items: baseline; padding: 4px 8px; }
.check-row ul { padding: 0; margin: 0; }
.check-group .dot, .check-row .dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; flex: none; }
.check-group ul, .check-row ul { list-style: none; display: flex; flex-direction: column; gap: 2px; font-size: 13px; }
.check-group ul { margin: 4px 0 6px; padding: 0 0 0 18px; }
.check-group li, .check-row li { display: flex; gap: 8px; align-items: baseline; }
.failing .dot { background: var(--closing); } .check-group.failing summary { color: var(--closing); }
.pending .dot { background: var(--warn); } .check-group.pending summary { color: var(--warn); }
.success .dot { background: var(--ok); } .check-group.success summary { color: var(--ok); }
.check-group .state, .check-row .state { color: var(--muted); font-size: 12px; }
.file { border-top: 1px solid var(--line); padding: 6px 0; }
.file:first-of-type { border-top: 0; }
.file-head { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
.file-head .name { font: 14px var(--mono); }
.file-toggle { background: none; border: 0; color: var(--muted); cursor: pointer; font: inherit; padding: 0 2px; }
.diff { font: 12.5px/1.5 var(--mono); background: #0c0f13; border: 1px solid var(--line);
  border-radius: 6px; padding: 4px 0; overflow: auto; max-height: 420px; white-space: pre; margin-top: 6px; }
.diff .dl { padding: 0 8px; min-width: max-content; min-height: 1.5em; }
.diff-split { width: 100%; border-collapse: collapse; font: 12.5px/1.5 var(--mono); background: #0c0f13; margin-top: 6px;
  border: 1px solid var(--line); border-radius: 6px; }
.diff-split td { padding: 0 6px; vertical-align: top; white-space: pre-wrap; overflow-wrap: anywhere; width: 50%; }
.diff-split td.left { border-right: 1px solid var(--line); }
/* Added and removed lines are told apart by background alone, as on GitHub. */
.diff .add, .diff-split td.add, .md .highlight-source-diff pre > .pl-mi1 { background: #12281b; }
.diff .del, .diff-split td.del, .md .highlight-source-diff pre > .pl-md { background: #2b1614; }
.diff .hunk, .diff-split tr.hunk td, .md .highlight-source-diff pre > .pl-mdr { color: var(--muted); background: #10141a; }
.diff-split td.gap { background: #0a0d10; }
/* Fenced diff blocks: each coloured line spans the whole block width. */
.md .highlight-source-diff pre > span { display: inline-block; min-width: calc(100% + 24px); margin: 0 -12px; padding: 0 12px; }
.columns { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
table.list { width: 100%; border-collapse: collapse; font-size: 14px; }
table.list td { padding: 3px 6px; border-top: 1px solid var(--line); }
table.list td.num { color: var(--muted); width: 1%; white-space: nowrap; }
.skel { border-radius: 4px; background: #1e2530; height: 12px; margin: 8px 0; animation: skel 1.1s ease-in-out infinite; }
.skel.tall { height: 74px; }
.skel.head { height: 26px; width: 55%; margin-bottom: 12px; }
.skel.w80 { width: 80%; } .skel.w60 { width: 60%; } .skel.w40 { width: 40%; }
@keyframes skel { 0%, 100% { opacity: .55; } 50% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .skel { animation: none; } }
`;
