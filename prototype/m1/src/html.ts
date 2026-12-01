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

function sidebar(owner: string, active: string): string {
  const repos = TRACKED_REPOS.map(
    (repo) => `<li><a href="${esc(repoHref(repo))}"${active === repo ? ' class="active"' : ""}>${esc(repoShort(repo))}<span class="owner">${esc(repo.split("/")[0] ?? "")}</span></a></li>`,
  ).join("");
  return `<aside class="sidebar">
  <a class="brand" href="/">Forge View<span class="proto">prototype</span></a>
  <nav>
    <a class="home-link${active === "home" ? " active" : ""}" href="/">Home · In-flight PRs</a>
    <h2>Tracked Repositories</h2>
    <ul class="repos">${repos}</ul>
  </nav>
  <footer>${userLink(owner, `https://github.com/${owner}`)}</footer>
</aside>`;
}

export interface PageOptions {
  title: string;
  owner: string;
  active: string;
  content: string;
  /** JSON embedded for the client, exposed as window.__FORGE__. */
  data?: unknown;
}

export function page({ title, owner, active, content, data }: PageOptions): string {
  const embedded = data === undefined ? "" : `<script type="application/json" id="forge-data">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Forge View prototype</title>
<style>${STYLES}</style>
</head>
<body>
${sidebar(owner, active)}
<main>${content}</main>
${embedded}
<script type="module" src="/assets/app.js"></script>
<script type="module" src="/assets/feedback.js"></script>
</body>
</html>`;
}

export const STYLES = `
:root {
  --bg: #0f1115; --panel: #161a21; --panel-2: #1c222b; --line: #2a3240; --text: #d9e0ea;
  --muted: #8b98a9; --accent: #5aa9e6; --closing: #e0705a; --ok: #5fbf86; --warn: #d9a750;
  color-scheme: dark;
}
* { box-sizing: border-box; }
body { margin: 0; display: flex; min-height: 100vh; background: var(--bg); color: var(--text);
  font: 13px/1.5 ui-sans-serif, -apple-system, "Segoe UI", Roboto, sans-serif; }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
.sidebar { width: 220px; flex: 0 0 220px; background: var(--panel); border-right: 1px solid var(--line);
  display: flex; flex-direction: column; padding: 14px 12px; gap: 14px; position: sticky; top: 0; height: 100vh; }
.brand { font-weight: 650; font-size: 14px; color: var(--text); display: flex; flex-direction: column; }
.brand .proto { font-size: 10px; letter-spacing: .12em; text-transform: uppercase; color: var(--warn); }
.sidebar nav { display: flex; flex-direction: column; gap: 6px; }
.sidebar h2 { font-size: 10px; letter-spacing: .1em; text-transform: uppercase; color: var(--muted); margin: 10px 0 0; }
.sidebar ul { list-style: none; margin: 0; padding: 0; }
.sidebar li a { display: flex; justify-content: space-between; padding: 4px 6px; border-radius: 5px; color: var(--text); }
.sidebar li a .owner { color: var(--muted); font-size: 10px; }
.sidebar a.active, .sidebar li a:hover { background: var(--panel-2); text-decoration: none; }
.sidebar footer { margin-top: auto; color: var(--muted); font-size: 11px; }
main { flex: 1; min-width: 0; padding: 18px 22px 60px; }
h1 { font-size: 18px; margin: 0 0 4px; }
h2 { font-size: 13px; }
.muted { color: var(--muted); }
.badge { font-size: 10px; text-transform: uppercase; letter-spacing: .06em; padding: 1px 5px; border-radius: 4px;
  border: 1px solid var(--line); color: var(--muted); }
.badge.state-open { color: var(--ok); border-color: #2e4d3c; }
.badge.state-merged { color: #b18ae0; border-color: #453560; }
.badge.state-closed { color: var(--closing); border-color: #5a3630; }
.badge.closing { color: var(--closing); border-color: #5a3630; text-transform: none; }
.gh { font-size: 11px; color: var(--muted); }
.home-layout { display: grid; grid-template-columns: minmax(320px, 1fr) minmax(420px, 1.1fr); gap: 18px; align-items: start; }
.repo-group { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; margin-bottom: 12px; }
.repo-group h3 { font-size: 12px; margin: 0 0 8px; display: flex; gap: 8px; align-items: baseline; }
.pr-card { border-top: 1px solid var(--line); padding: 8px 0; }
.pr-card:first-of-type { border-top: 0; }
.pr-title { display: flex; gap: 8px; align-items: baseline; font-weight: 550; }
.pr-body { color: var(--muted); font-size: 11px; margin: 4px 0 0; white-space: pre-wrap; max-height: 3.2em; overflow: hidden; }
.links { margin: 6px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
.links li::before { content: "→ "; color: var(--muted); }
.closing-link { color: var(--closing); }
.item-ref .closes { margin-left: 4px; }
.graph-panel { position: sticky; top: 18px; background: var(--panel); border: 1px solid var(--line); border-radius: 8px; }
.graph-head { display: flex; gap: 10px; align-items: center; justify-content: space-between; padding: 8px 10px; border-bottom: 1px solid var(--line); }
.graph-head h2 { margin: 0; }
.lib-switch { display: flex; gap: 4px; }
.lib-switch button { background: var(--panel-2); color: var(--muted); border: 1px solid var(--line); border-radius: 5px;
  padding: 3px 8px; font-size: 11px; cursor: pointer; }
.lib-switch button.active { color: var(--text); border-color: var(--accent); }
#graph { height: min(74vh, 720px); }
#graph svg { width: 100%; height: 100%; display: block; }
.graph-foot { padding: 6px 10px; border-top: 1px solid var(--line); font-size: 11px; color: var(--muted); }
.legend { display: flex; gap: 12px; flex-wrap: wrap; font-size: 11px; color: var(--muted); }
.legend i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; }
.hover-card { position: fixed; z-index: 50; max-width: 420px; background: var(--panel-2); border: 1px solid var(--line);
  border-radius: 8px; padding: 8px 10px; box-shadow: 0 10px 28px #0009; pointer-events: none; display: none; }
.hover-card.on { display: block; }
.hover-card .head { display: flex; gap: 6px; align-items: baseline; font-weight: 600; }
.hover-card .meta { color: var(--muted); font-size: 11px; margin: 2px 0 4px; }
.hover-card pre { margin: 0; font: 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--text);
  white-space: pre-wrap; max-height: 12em; overflow: hidden; }
.item-head { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; }
.item-head .row { display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
.panel { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; margin-bottom: 12px; }
.panel h2 { margin: 0 0 8px; font-size: 12px; text-transform: uppercase; letter-spacing: .07em; color: var(--muted); }
pre.body { white-space: pre-wrap; font: 12px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace; margin: 0; }
.comment { border-top: 1px solid var(--line); padding: 8px 0; }
.comment:first-of-type { border-top: 0; }
.comment .who { font-size: 11px; color: var(--muted); margin-bottom: 3px; display: flex; gap: 8px; }
.thread { border-left: 2px solid var(--line); padding-left: 10px; margin: 8px 0; }
.thread.resolved { border-color: var(--ok); }
.checks { display: flex; flex-direction: column; gap: 3px; font-size: 12px; }
.checks .ok { color: var(--ok); } .checks .bad { color: var(--closing); }
.file { border-top: 1px solid var(--line); padding: 6px 0; }
.file .name { font: 12px ui-monospace, Menlo, monospace; }
.diff { font: 11px/1.45 ui-monospace, Menlo, monospace; background: #0c0f13; border: 1px solid var(--line);
  border-radius: 6px; padding: 6px 8px; overflow: auto; max-height: 360px; white-space: pre; }
.diff .add { color: #7fdca0; } .diff .del { color: #f0887a; } .diff .hunk { color: var(--muted); }
.columns { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
table.list { width: 100%; border-collapse: collapse; font-size: 12px; }
table.list td { padding: 3px 6px; border-top: 1px solid var(--line); }
table.list td.num { color: var(--muted); width: 1%; white-space: nowrap; }
`;
