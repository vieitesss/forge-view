// Server-side HTML shared by every page. `html` templates (html.ts), no framework.

import { repoShort } from "../repo-id.ts";
import { NARROW } from "./client/sidebar.ts";
import { tokenStyles } from "./code.ts";
import { repoHref } from "./hrefs.ts";
import { html, raw, type Child, type SafeHtml } from "./html.ts";
import { BRAND_ICON, HOME_ICON, SEARCH_ICON, SIDEBAR_COLLAPSE_ICON, SIDEBAR_EXPAND_ICON, SPRITE } from "./icons.ts";
import { STYLES, THEME_COLOR } from "./styles.ts";

/**
 * The Track button and the note beside it that says why GitHub would not: what both untracked
 * stubs carry, and what its client module (src/web/client/track.ts) answers through.
 */
export const trackAction = (repo: string, number: number | null): SafeHtml =>
  html`<button class="branch-update" type="button" data-track="${repo}"${number !== null && html` data-track-number="${number}"`}>Track</button><span class="track-error" role="status" data-track-error></span>`;

/** Tracked Repositories in the order the sidebar shows them: grouped by owner, first added first. */
function byOwner(repos: string[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const repo of repos) {
    const owner = repo.split("/")[0] ?? repo;
    groups.set(owner, [...(groups.get(owner) ?? []), repo]);
  }
  return groups;
}

/**
 * The left navigation every screen shares: Home, then the Tracked Repositories under their
 * owner. The collapse button leaves a narrow rail; the state lives in `localStorage` and is
 * applied by the inline script in <head>, so a collapsed page never flashes open.
 *
 * With no Tracked Repository the nav has no heading at all, in the expanded rail and the collapsed
 * one: Home's empty state is where the owner learns to track the first one.
 */
function sidebar(repos: string[], login: string | null, active: string): SafeHtml {
  const groups = [...byOwner(repos)].map(
    ([org, group]) => html`<div class="nav-owner"><h2>${org}</h2><ul class="repos">${group.map(
      (repo) =>
        html`<li><a href="${repoHref(repo)}" data-sidebar-repo="${repo}"${active === repo && html` class="active"`} title="${repo}"><span class="label">${repoShort(repo)}</span></a></li>`,
    )}</ul></div>`,
  );
  const label = repos.length ? html`<p class="nav-label">Tracked Repositories</p>` : null;
  const who = login && html`<span class="who"><a href="https://github.com/${login}" target="_blank" rel="noreferrer">${login}</a></span>`;
  return html`<aside class="sidebar" id="sidebar">
  <div class="sidebar-top">
    <a class="brand" href="/" title="Forge View">
      ${BRAND_ICON}<span class="brand-name">Forge View</span>
    </a>
    <button id="sidebar-toggle" type="button" aria-controls="sidebar-nav" aria-label="Collapse sidebar"><span class="icon collapse">${SIDEBAR_COLLAPSE_ICON}</span><span class="icon expand">${SIDEBAR_EXPAND_ICON}</span></button>
  </div>
  <nav class="sidebar-nav" id="sidebar-nav">
    <button class="search-link" id="search-open" type="button" title="Search (⌘K)">
      <span class="icon">${SEARCH_ICON}</span><span class="label">Search</span><span class="hint">⌘K</span>
    </button>
    <a class="home-link${active === "home" && " active"}" href="/" title="Home (⌘⇧H)" aria-keyshortcuts="Meta+Shift+H Control+Shift+H">
      <span class="icon">${HOME_ICON}</span><span class="label">Home</span><span class="hint">⌘⇧H</span>
    </a>
    ${label}
    ${groups}
  </nav>
  <div class="sidebar-foot">${who}</div>
</aside>`;
}

export interface PageOptions {
  title: string;
  /** The Tracked Repositories in Allowlist order, for the sidebar. */
  repos: string[];
  /** The owner's GitHub login, shown at the foot of the sidebar when known. */
  login: string | null;
  /** `"home"` or the repository the page is about; highlights its sidebar entry. */
  active: string;
  /** A page of rows rather than prose: its column takes the width beside the rail (styles.ts). */
  wide?: boolean;
  content: Child;
}

/**
 * What a query finds, and what typing a name does while the Allowlist is empty: tracking is then
 * the one thing Search is for, and Home's empty state sends the owner here to do it.
 */
const SEARCH_PLACEHOLDER = "Search Items and Tracked Repositories";
const TRACK_PLACEHOLDER = "owner/name to track";

/**
 * The Search picker's shell. Every page carries it, so ⌘K opens it from anywhere; the client
 * fills the listbox from `/api/search`, and a closed dialog is display: none.
 */
const searchDialog = (empty: boolean): SafeHtml => html`<dialog class="search-modal" id="search-modal" role="dialog" aria-modal="true" aria-label="Search">
<input class="search-input" id="search-input" name="q" type="text" role="combobox" aria-label="Search" placeholder="${empty ? TRACK_PLACEHOLDER : SEARCH_PLACEHOLDER}"
  autocomplete="off" spellcheck="false" aria-autocomplete="list" aria-expanded="false" aria-controls="search-results" aria-describedby="search-hint">
<p class="search-hint" id="search-hint">Type a number like <code>#123</code>, a title, <code>repo#123</code>, or paste a GitHub link. ⌘Enter opens a new tab.</p>
<div class="search-results" id="search-results" role="listbox" aria-label="Search results"></div>
</dialog>`;

/**
 * The page shell: document head, sidebar, and the content column. A streamed page appends
 * its sections after this and closes with `pageEnd`; a one-shot page concatenates both.
 */
/**
 * The faces the first screen draws its text in: body, row titles and headings. The inline
 * styles only ask for a face once layout needs it, so without these the text first paints in
 * the fallback font and shifts when Geist arrives. Mono and Bold wait for their first use.
 */
const PRELOADED_FONTS = ["Geist-Regular.woff2", "Geist-Medium.woff2", "Geist-SemiBold.woff2"];

/**
 * The `<head>` script: what the first paint cannot wait for. The rail's stored choice, and the
 * narrow window that draws it collapsed whatever the choice (installSidebar, client/sidebar.ts),
 * are on `<html>` before the stylesheet is read; so is a stored Split view. Nothing here waits on
 * the document, so a streamed page never flashes a wide rail or a stacked Diff.
 */
const BOOT = raw(`<script>try{var s=localStorage.getItem("forge-sidebar");if(s==="collapsed"||matchMedia("${NARROW}").matches)document.documentElement.dataset.sidebar="collapsed";if(localStorage.getItem("forge-diff-view")==="split")document.documentElement.dataset.diffView="split"}catch(e){}
window.__pending=[];window.__section=function(n,p){window.__pending.push([n,p])};</script>`);

/**
 * The stylesheet's content hash: `page` puts it in the stylesheet's URL, and server.ts serves that
 * URL as immutable, because the bytes cannot change without the URL changing with them.
 */
export const STYLES_VERSION = Bun.hash(STYLES).toString(36);

export function page({ title, repos, login, active, wide, content }: PageOptions): SafeHtml {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="${THEME_COLOR.light}" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="${THEME_COLOR.dark}" media="(prefers-color-scheme: dark)">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
${PRELOADED_FONTS.map((font) => html`<link rel="preload" href="/fonts/${font}" as="font" type="font/woff2" crossorigin>
`)}<title>${title} · Forge View</title>
${BOOT}
<link rel="stylesheet" href="/assets/styles.css?v=${STYLES_VERSION}">
<style id="token-styles">${raw(tokenStyles())}</style>
</head>
<body>
<a class="skip-link" href="#main">Skip to content</a>
${SPRITE}
${searchDialog(repos.length === 0)}
<div class="layout">
${sidebar(repos, login, active)}
<script src="/assets/app.js"></script>
<main class="shell" id="main"${wide && html` data-shell="wide"`} tabindex="-1">${content}`;
}

/** The end of every page. Review mode adds the feedback overlay; without it no overlay script ships. */
export const pageEnd = (review: boolean): SafeHtml => html`</main>
</div>
${review && html`<script type="module" src="/assets/feedback.js"></script>\n`}</body>
</html>`;

/** One section, sent while the page streams: the client puts it on screen as it arrives. */
export function sectionChunk(section: string, payload: unknown): SafeHtml {
  // `<\/` cannot close the script element, and inside a JSON string it still means `/`.
  const json = JSON.stringify(payload).replace(/<\//g, "<\\/");
  return raw(`<script>__section(${JSON.stringify(section)},${json})</script>`);
}
