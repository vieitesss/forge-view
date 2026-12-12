// The one stylesheet: self-hosted fonts, a neutral palette that follows the system's light or
// dark preference, and the sidebar, Home and shared building blocks.

import { NARROW } from "./client/sidebar.ts";

/**
 * The `--bg` pair, one per colour scheme: the browser's own chrome (the tab strip on a phone) takes
 * its colour from a `<meta>`, which cannot read a custom property, so `layout.ts` names these too.
 * Interpolated below: one owner for the value.
 */
export const THEME_COLOR = { light: "#ffffff", dark: "#0e0e0f" } as const;

/**
 * The surfaces a highlighted token is painted on, one set per scheme: the page, the ground a code
 * block sits on, the tint a body's diff blob fills, the Diff's two changed bands, a hunk's line and
 * the gap between a split file's halves. They are interpolated into the stylesheet below, and
 * `web/code.ts` reads them to lift a token colour that would read under 4.5:1 on any of them.
 */
const SURFACE = {
  light: { page: THEME_COLOR.light, code: "#f7f7f8", blobAdd: "#dafbe1", blobDel: "#ffebe9", lineAdd: "#e6ffec", lineDel: "#ffebe9", hunk: "#ececee", gap: "#f1f1f3" },
  dark: { page: THEME_COLOR.dark, code: "#0a0a0b", blobAdd: "#12281b", blobDel: "#2b1614", lineAdd: "#12281b", lineDel: "#2b1614", hunk: "#121213", gap: "#080809" },
} as const;

/** The surfaces a token sits on in one scheme: what its colours are read against. */
export const tokenSurfaces = (scheme: keyof typeof SURFACE): readonly string[] => Object.values(SURFACE[scheme]);

export const STYLES = `
@font-face { font-family: "Geist"; src: url("/fonts/Geist-Regular.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "Geist"; src: url("/fonts/Geist-Medium.woff2") format("woff2"); font-weight: 500; font-display: swap; }
@font-face { font-family: "Geist"; src: url("/fonts/Geist-SemiBold.woff2") format("woff2"); font-weight: 600; font-display: swap; }
@font-face { font-family: "Geist"; src: url("/fonts/Geist-Bold.woff2") format("woff2"); font-weight: 700; font-display: swap; }
@font-face { font-family: "Helix Mono"; src: url("/fonts/HelixMono-Regular.woff2") format("woff2"); font-weight: 400; font-display: swap; }
@font-face { font-family: "Helix Mono"; src: url("/fonts/HelixMono-Medium.woff2") format("woff2"); font-weight: 500; font-display: swap; }
@font-face { font-family: "Helix Mono"; src: url("/fonts/HelixMono-SemiBold.woff2") format("woff2"); font-weight: 600; font-display: swap; }
@font-face { font-family: "Helix Mono"; src: url("/fonts/HelixMono-Bold.woff2") format("woff2"); font-weight: 700; font-display: swap; }
/* Light by default; the system's dark preference swaps the palette. No manual toggle. */
:root {
  --bg: ${THEME_COLOR.light}; --panel: #f7f7f8; --panel-2: #ececee; --line: #d4d4d8; --text: #1a1a1c;
  --muted: #5c5c63; --closing: #cf222e; --ok: #1a7f37; --warn: #9a6700; --merged: #8250df;
  --agent: #0b62c4;
  --code-bg: ${SURFACE.light.code}; --add-bg: ${SURFACE.light.blobAdd}; --del-bg: ${SURFACE.light.blobDel}; --hunk-bg: ${SURFACE.light.hunk}; --gap-bg: ${SURFACE.light.gap};
  /* GitHub's diff bands: a changed row's own tint, and the stronger one its line-number cells take.
     A token's colours sit on top of both, so the row is lighter than the --add-bg/--del-bg a blob
     in a body is, and the text keeps its contrast. */
  --add-line: ${SURFACE.light.lineAdd}; --add-num: #ccffd8; --del-line: ${SURFACE.light.lineDel}; --del-num: #ffd7d5;
  --num-ink: #5c5c63;
  --skel: #e6e6e9; --ink: #1b2a3d; --edge: #6b6b73; --focus: #1a1a1c; --shadow: #1a1a1c26; --hover: #ececee;
  --sans: "Geist", ui-sans-serif, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --mono: "Helix Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --shell: 810px;
  /* What a page takes instead when it has rows to show rather than prose: a list's titles, and a
     Diff's two halves. The prose tabs keep the reading column. */
  --shell-wide: 1100px;
  /* The sidebar's two widths: the rail itself, and what the Item's column is centred beside. */
  --sidebar-w: 232px;
  /* The Agent Panel's width: a page constant, not a rule that has to match the panel first. A
     fixed box whose width resolves to auto shrink-to-fits, so a reply's one long code line would
     size the panel to itself and push its left side off the window. */
  --agent-panel: 380px;
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: ${THEME_COLOR.dark}; --panel: #151516; --panel-2: #1d1d1f; --line: #2c2c2f; --text: #ececee;
    --muted: #9a9aa1; --closing: #e0705a; --ok: #5fbf86; --warn: #d9a750; --merged: #b18ae0;
    --agent: #7cb3f0;
    --code-bg: ${SURFACE.dark.code}; --add-bg: ${SURFACE.dark.blobAdd}; --del-bg: ${SURFACE.dark.blobDel}; --hunk-bg: ${SURFACE.dark.hunk}; --gap-bg: ${SURFACE.dark.gap};
    --add-line: ${SURFACE.dark.lineAdd}; --add-num: #1c3b27; --del-line: ${SURFACE.dark.lineDel}; --del-num: #44201c;
    /* A changed line's number sits on the band's strongest tint, where --muted reads 4.41:1 on the
       added one: a step lighter clears 4.5 on both, and on the bands either side of them. */
    --num-ink: #a6a6ad;
    --skel: #202022; --ink: #c9d4e3; --edge: #9a9aa1; --focus: #f5f5f7; --shadow: #0009; --hover: #1d1d1f;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.5 var(--sans); }
/* Links read as main text; hover underlines. The one accent is neutral: --focus (near-black / near-white). */
a { color: var(--text); text-decoration: none; }
a:hover { text-decoration: underline; }
a:focus-visible, button:focus-visible, summary:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; border-radius: 3px; }
/* The app's one pointer cue, on every target that is not a row of its own: the tint a PR row takes.
   These are muted or already coloured by state, so a colour change would read as state; the tint
   reads as the pointer. */
.seg button:hover, .file > summary:hover, .checks-pop > summary:hover, .checks-all > summary:hover,
.graph-legend summary:hover, .search-row:hover { background: var(--hover); }
/* Hidden from the window, not from a screen reader: for the text an accessible page needs and the
   design does not show. A hairline box, out of reach of the flow and of the pointer. */
.sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden;
  clip-path: inset(50%); white-space: nowrap; border: 0; }
/* The page's first tab stop: out of the window until it holds the focus, then over the rail's top
   corner, drawn as the app's small buttons are. */
.skip-link { position: fixed; top: var(--space-3); left: var(--space-3); z-index: 100; display: inline-block;
  padding: var(--space-2) var(--space-4); border: 1px solid var(--line); border-radius: 6px; background: var(--panel);
  color: var(--text); font-size: 13px; line-height: 1.4; transform: translateY(calc(-100% - var(--space-3))); }
.skip-link:focus-visible { transform: none; border-radius: 6px; }
/* The content column is where the skip link lands and where Escape from a folded Agent Panel gives
   the focus back: a scroll target, not a control. Its ring would circle the whole page. Everything a
   keyboard operates keeps its own. */
#main:focus { outline: none; }
.shell { width: 100%; max-width: var(--shell); margin: 0 auto; padding: 0 var(--space-6); }
main.shell { flex: 1 1 auto; min-width: 0; padding: var(--space-6) var(--space-6) 80px; }
/* The prose tabs keep the 810px column, which the owner reads in. Two screens have rows instead: a
   list cuts its titles, and a Split wraps its rows, while the window still has room beside the
   column. A list page names itself in the markup, and takes the fluid column; the Diff tab takes
   every pixel beside the rail and any open Agent Panel. */
main.shell[data-shell="wide"] { max-width: var(--shell-wide); }
html[data-tab="diff"] main.shell { max-width: none; }
.layout { display: flex; align-items: flex-start; }
.sidebar { position: sticky; top: 0; flex: 0 0 auto; display: flex; flex-direction: column; gap: var(--space-3);
  width: var(--sidebar-w); height: 100vh; overflow-y: auto; padding: var(--space-3) var(--space-4) var(--space-4);
  background: var(--panel); border-right: 1px solid var(--line); font-size: 14px; }
.sidebar-top { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-3); }
.brand { font-weight: 650; font-size: 17px; color: var(--text); display: flex; align-items: baseline; gap: var(--space-3); }
.brand .brand-icon { width: 20px; height: 20px; flex: none; align-self: center; color: var(--ink); }
#sidebar-toggle { display: inline-flex; align-items: center; background: none; color: var(--muted); border: 1px solid var(--line); border-radius: 5px;
  padding: var(--space-1) var(--space-2); font: inherit; line-height: 1.2; cursor: pointer; }
/* Both toggle octicons ship in the markup; html[data-sidebar] shows the one that matches the rail. */
#sidebar-toggle .icon { display: inline-flex; }
#sidebar-toggle .icon.expand, html[data-sidebar="collapsed"] #sidebar-toggle .icon.collapse { display: none; }
html[data-sidebar="collapsed"] #sidebar-toggle .icon.expand { display: inline-flex; }
#sidebar-toggle:hover { color: var(--text); border-color: var(--focus); }
.sidebar-nav { display: flex; flex-direction: column; gap: 0; }
.sidebar-nav .nav-label { margin: var(--space-3) 0 0; font-size: 11px; letter-spacing: .1em; text-transform: uppercase; color: var(--muted); }
.nav-owner h2 { margin: var(--space-3) 0 1px; font-size: 12px; font-weight: 600; }
.sidebar .repos { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0; }
.sidebar .repos a, .sidebar .home-link { display: flex; gap: var(--space-3); align-items: baseline;
  padding: 1px var(--space-3); line-height: 1.45; border-radius: 5px; color: var(--text); font-size: 13px; }
.sidebar .home-link .icon { display: none; }
.sidebar .repos a:hover, .sidebar .home-link:hover { background: var(--hover); text-decoration: none; }
.sidebar .repos a.active, .sidebar .home-link.active { background: var(--hover); font-weight: 600; text-decoration: none; }
.sidebar-foot { margin-top: auto; display: flex; flex-direction: column; gap: var(--space-3); }
.sidebar .who { font-size: 13px; }
/* The Search entry: a button, styled as Home is, with the ⌘K hint at its right. */
.sidebar .search-link { display: flex; gap: var(--space-3); align-items: baseline; width: 100%; padding: 1px var(--space-3);
  border: 0; border-radius: 5px; background: none; color: var(--text); font: 13px/1.45 var(--sans); text-align: left; cursor: pointer; }
.sidebar .search-link .icon { display: none; }
/* The rail draws the toggle, Search and Home at one size, so the three octicons read as one set. */
.sidebar .search-link .icon svg, .sidebar .home-link .icon svg, #sidebar-toggle .icon svg {
  display: block; width: 16px; height: 16px; fill: currentColor; }
.sidebar .search-link .hint, .sidebar .home-link .hint { margin-left: auto; color: var(--muted); font-size: 11px; letter-spacing: .04em; }
.sidebar .search-link:hover { background: var(--hover); }
html[data-sidebar="collapsed"] { --sidebar-w: 58px; }
html[data-sidebar="collapsed"] .sidebar { padding: var(--space-3) var(--space-2); }
html[data-sidebar="collapsed"] .sidebar .sidebar-top { flex-direction: column; align-items: center; }
html[data-sidebar="collapsed"] .sidebar .brand, html[data-sidebar="collapsed"] .sidebar .label,
html[data-sidebar="collapsed"] .sidebar .nav-label, html[data-sidebar="collapsed"] .sidebar .nav-owner,
html[data-sidebar="collapsed"] .sidebar .who { display: none; }
html[data-sidebar="collapsed"] .sidebar .home-link .icon { display: inline; }
html[data-sidebar="collapsed"] .sidebar .home-link { justify-content: center; gap: 0; padding: var(--space-1) 0; }
html[data-sidebar="collapsed"] .sidebar .search-link { justify-content: center; gap: 0; padding: var(--space-1) 0; }
html[data-sidebar="collapsed"] .sidebar .search-link .icon { display: inline; }
html[data-sidebar="collapsed"] .sidebar .search-link .hint,
html[data-sidebar="collapsed"] .sidebar .home-link .hint { display: none; }
/* The sidebar's right-click menu: one item at the pointer, dismissed by Escape, a click, a scroll
   or a blur. It is fixed, so a scroll of the rail takes it away rather than leaving it behind. */
.repo-menu { position: fixed; z-index: 50; min-width: 160px; padding: var(--space-2); border: 1px solid var(--line);
  border-radius: 8px; background: var(--panel); box-shadow: 0 10px 28px var(--shadow); }
.repo-menu button { display: block; width: 100%; padding: var(--space-1) var(--space-3); border: 0; border-radius: 5px;
  background: none; color: var(--text); font: 13px/1.45 var(--sans); text-align: left; cursor: pointer; }
.repo-menu button:hover { background: var(--hover); }
.repo-menu button[disabled] { color: var(--muted); cursor: default; }
.repo-menu-error { margin: var(--space-2) 0 0; padding: 0 var(--space-3); font-size: 12px; color: var(--closing); }
.repo-menu-error:empty { display: none; }
/* A long title breaks into lines of even length instead of leaving a widow on the last one. */
h1 { font-size: 22px; line-height: 1.3; margin: 0 0 var(--space-2); text-wrap: balance; }
h2 { font-size: 15px; text-wrap: balance; }
.muted { color: var(--muted); }
/* The Item's state as a pill: the state's colour is the surface and the page's own background the
   ink — white in the light theme, near-black in the dark one — so one colour carries the state in
   both. Lowercase, not capitalised: the fill has already named the state, and the word only has to
   say it. Each state names its colour once, so the fill and the word cannot disagree. */
.badge { display: inline-flex; align-items: center; gap: var(--space-1); font-size: 12px; text-transform: none; letter-spacing: .01em;
  padding: var(--space-1) var(--space-3); border-radius: 999px; background: var(--state, var(--muted)); color: var(--bg); }
/* Lowercase ink is not level, so the icon cannot simply sit on the pill's centre: "closed" has no
   descender and leaves a plainly centred 12px icon 0.25px below its ink's centre, while "open"'s p
   and "merged"'s g pull their ink down until the icon sits 1.63px and 0.63px above it. Seven tenths
   of a pixel down splits that 1.88px spread and is the only offset that leaves every measured word
   within a pixel — 0.94px on "closed", 0.94px on "open", 0.06px on "merged" — and "draft", with
   no descender either, keeps "closed"'s. A relative offset moves no row. */
.badge svg { width: 12px; height: 12px; fill: currentColor; position: relative; top: 0.7px; }
.badge.state-open { --state: var(--ok); }
.badge.state-merged { --state: var(--merged); }
.badge.state-closed { --state: var(--closing); }
.badge.state-draft { --state: var(--muted); }
.gh { font-size: 12px; color: var(--muted); }
/* A Tracked Repository on Home: a heading and its list, no box. */
.repo-group { margin-bottom: var(--space-6); }
.repo-group h2 { font-size: 22px; line-height: 1.3; margin: 0 0 var(--space-2); display: flex; gap: var(--space-3); align-items: baseline; }
.repo-group h2 .gh { font-size: 12px; font-weight: 400; }
/* A group's two lists are named above their rows at the app's label size, in muted ink: the
   glossary's names for In-flight PRs and Pinned Issues. */
.repo-group .group-label { margin: var(--space-3) 0 var(--space-1); font-size: 12px; font-weight: 400; text-transform: uppercase; letter-spacing: .07em; }
.repo-error { margin: var(--space-1) var(--space-2) 0; font-size: 12px; color: var(--muted); }
/* A page's empty state: a title, the sentence under it and the controls it offers, centred both
   ways and dimmed so it reads as an invitation rather than as content. Home draws it where its
   sections would be; the Agent Panel draws it in an Item's empty Thread (.thread-empty). */
.empty-block { display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: var(--space-3); text-align: center; color: var(--muted); }
/* Home's block is in the page from the start and hidden while a section or a skeleton is drawn, so
   a live update only takes the attribute off (client/pin.ts, client/sections.ts). */
#home-empty:not([hidden]) { min-height: 60vh; display: flex; align-items: center; justify-content: center; }
#home-empty .empty-block h2 { margin: 0; font-weight: 600; color: var(--text); }
#home-empty .empty-block p { margin: 0; max-width: 48ch; }
/* Dense GitHub-style rows: state icon, #n, title, status icons, updated time at the right. */
.pr-row { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-2); border-top: 1px solid var(--line); }
/* The row's fixed columns take what the title leaves: above the rail's breakpoint the title is the
   one thing that gives, cut by its ellipsis, and the row stays one line. Under it there is no width
   left to give, so the row breaks onto the next line. */
@media ${NARROW} { .pr-row { flex-wrap: wrap; } }
.pr-row:hover { background: var(--hover); }
.pr-title { flex: 1 1 auto; min-width: 0; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* The page's one copy of the shapes its rows draw: a use reference reaches into it, and it takes no space of its own. */
.sprite { position: absolute; width: 0; height: 0; overflow: hidden; }
.pr-icon, .pr-flag { display: inline-flex; flex: none; }
.pr-icon svg { width: 16px; height: 16px; fill: currentColor; }
/* Raised a hair onto the row's text ink: an icon centred on the flex line's box reads low against a
   word whose ink stops short of the box's descender room. The row's own sizes set its own value. */
.pr-icon { position: relative; top: -1px; }
.pr-icon.state-open { color: var(--ok); } .pr-icon.state-merged { color: var(--merged); } .pr-icon.state-closed { color: var(--closing); }
.pr-icon.state-draft { color: var(--muted); }
.pr-flags { display: inline-flex; gap: var(--space-2); flex: none; }
.pr-flag { width: 14px; height: 14px; }
.pr-flag svg { width: 14px; height: 14px; }
.pr-flag.ok { color: var(--ok); } .pr-flag.bad { color: var(--closing); } .pr-flag.wait { color: var(--warn); } .pr-flag.off { color: var(--muted); }
/* Copilot's icon: one fixed slot after the flags, whatever it has to say. */
.pr-copilot { display: inline-flex; flex: none; align-self: center; align-items: center; justify-content: center; width: 16px; height: 16px; }
.copilot { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; padding: 0;
  border: 0; border-radius: 4px; background: none; color: var(--muted); font: inherit; cursor: pointer; }
.copilot svg { width: 14px; height: 14px; fill: currentColor; }
.copilot:hover { color: var(--text); }
.copilot.green { color: var(--ok); } .copilot.blue { color: var(--merged); } .copilot.yellow { color: var(--warn); }
/* Pending is the one state that moves: a request is in flight, and the button waits for it. */
.copilot.pending { cursor: default; animation: copilot-pending 1.6s ease-in-out infinite; }
.copilot[disabled] { cursor: default; }
@keyframes copilot-pending { 0%, 100% { opacity: .45; } 50% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .copilot.pending { animation: none; } }
.pr-num, .pr-updated { color: var(--muted); font-size: 13px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.pr-author { flex: none; display: inline-flex; align-items: center; width: 96px; overflow: hidden; color: var(--muted); font-size: 13px; white-space: nowrap; }
/* One avatar per name, one 20px round slot, so authors line up down every column. */
.avatar { width: 20px; height: 20px; border-radius: 50%; flex: none; align-self: center; vertical-align: middle;
  object-fit: cover; background: var(--panel-2); color: var(--muted); font-size: 10px; }
/* A login GitHub has no picture for fills the same slot with its name, ellipsised when long. */
.avatar-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-size: 13px; }
.pr-num { min-width: 5ch; }
.pr-updated { min-width: 8ch; text-align: right; }
/* A Pinned Issue's Unpin control: it takes no column of its own, so every row keeps the columns the
   PRs above it set. It lies over the age, which makes way while the row is hovered or holds focus.
   Opacity keeps it in the Tab order; with no pointer of its own it takes no click until the row is
   hovered or it holds focus, so the age underneath is never a button. */
.pinned { position: relative; }
.pr-unpin { position: absolute; right: var(--space-2); top: 50%; transform: translateY(-50%);
  padding: 0 var(--space-2); border: 1px solid var(--line); border-radius: 6px; background: none;
  color: var(--text); font: inherit; font-size: 12px; cursor: pointer; opacity: 0; pointer-events: none; }
.pinned:hover .pr-unpin, .pinned:focus-within .pr-unpin { opacity: 1; pointer-events: auto; }
.pinned:hover .pr-updated, .pinned:focus-within .pr-updated { visibility: hidden; }
.hover-card { position: fixed; z-index: 50; max-width: 420px; background: var(--panel-2); border: 1px solid var(--line);
  border-radius: 8px; padding: var(--space-3); box-shadow: 0 10px 28px var(--shadow); pointer-events: none; display: none; font-size: 13px; }
.hover-card.on { display: block; }
.hover-card .head { display: flex; gap: var(--space-2); align-items: baseline; font-weight: 600; }
.hover-card .meta { color: var(--muted); font-size: 12px; margin: var(--space-1) 0 var(--space-2); }
.hover-card pre { margin: 0; font: 12px/1.45 var(--mono); color: var(--text); white-space: pre-wrap; max-height: 12em; overflow: hidden; }
.skel { border-radius: 4px; background: var(--skel); height: 12px; margin: var(--space-3) 0; animation: skel 1.1s ease-in-out infinite; }
.skel.head { height: 26px; width: 55%; margin-bottom: var(--space-4); }
.skel.w60 { width: 60%; }
@keyframes skel { 0%, 100% { opacity: .55; } 50% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .skel { animation: none; } }
code { font: .85em/1.5 var(--mono); background: var(--panel-2); border-radius: 4px; padding: 1px var(--space-2); }
/* Item page. Spacing tokens: m1-spacing-research.md (4px base). */
:root { --space-1: 2px; --space-2: 4px; --space-3: 8px; --space-4: 12px; --space-5: 16px; --space-6: 24px; --space-7: 32px; }
/* The header stays on top while the page scrolls: title, state, small metadata, tabs. */
.item-sticky { position: sticky; top: 0; z-index: 20; background: var(--bg);
  margin: calc(-1 * var(--space-6)) calc(-1 * var(--space-6)) var(--space-6);
  padding: var(--space-5) var(--space-6) 0; border-bottom: 1px solid var(--line); }
/* The Item page's head scrolls away with the page: the identity row, the title and the PR's
   health. Only the compact line and the tabs below it stay pinned. */
.item-head { margin: calc(-1 * var(--space-6)) calc(-1 * var(--space-6)) 0; padding: var(--space-5) var(--space-6) 0; }
.item-head .row { display: flex; gap: var(--space-3); align-items: baseline; flex-wrap: wrap; }
/* The identity row opens the head: state, identity, author and the Agent button on one line, which
   closes with that button. Its parts centre on each other because the button's box is the tallest. */
#item-meta { align-items: center; margin-bottom: var(--space-3); }
/* The Item title fills its first line, so it is not balanced; pretty only keeps a lone word off
   the last line. */
#item-title { text-wrap: pretty; }
.item-agents { flex: none; display: inline-flex; align-items: center; gap: var(--space-3); flex-wrap: wrap; }
#item-health { align-items: center; margin-top: var(--space-1); }
/* The compact line is a Home PR row: state icon, #number, and the title ellipsised to one line.
   The bar pins one line's height below the viewport top, so the line can arrive in space the tabs
   have already left: it never enters the flow, so showing it resizes nothing. */
.item-sticky.item-bar { --item-compact: calc(var(--space-4) + 32px); top: var(--item-compact);
  margin-top: 0; padding-top: var(--space-3); }
/* The gap above the tabs is the bar's own padding, so it is painted with the bar and the tabs'
   margin cannot collapse out through the bar's top edge. */
.item-sticky.item-bar .tabs { margin-top: 0; }
/* Drawn above the pinned tabs, in that free strip: the gap of one space, then the row. */
.item-compact { position: absolute; left: 0; right: 0; bottom: 100%; height: var(--item-compact);
  padding: var(--space-4) var(--space-6) 0; background: var(--bg); opacity: 0; visibility: hidden;
  display: flex; align-items: center; gap: var(--space-3);
  transition: opacity 120ms ease, visibility 0s 120ms; }
html[data-compact] .item-compact { opacity: 1; visibility: visible; transition: opacity 120ms ease; }
@media (prefers-reduced-motion: reduce) { .item-compact, html[data-compact] .item-compact { transition: none; } }
.meta-small { display: inline-flex; gap: var(--space-3); align-items: baseline; flex-wrap: wrap; font-size: 12px; }
.meta-end { margin-left: auto; }
.gh-ref { font-size: 12px; color: var(--muted); }
/* A page's one secondary button: GitHub's "Update branch", a repository's Track, and the empty
   Home's door to Search. */
.button { display: inline-flex; align-items: center; gap: var(--space-2); padding: var(--space-1) var(--space-3);
  border: 1px solid var(--line); border-radius: 6px; background: none; color: var(--text); font: inherit; font-size: 12px; cursor: pointer; }
.button svg { width: 12px; height: 12px; fill: currentColor; }
.button:hover { background: var(--hover); }
.button[disabled] { color: var(--muted); cursor: default; }
/* The Issue page's Pin toggle: one click puts the Issue on Home, or takes it off. The word says
   which, and aria-pressed says the same to a screen reader. */
.pin-toggle { padding: var(--space-1) var(--space-3); border: 1px solid var(--line); border-radius: 6px;
  background: none; color: var(--text); font: inherit; font-size: 12px; cursor: pointer; }
.pin-toggle:hover { background: var(--hover); }
.pin-toggle[disabled] { color: var(--muted); cursor: default; }
/* The Agent Panel: an Item's one Thread, docked at the page's right edge and opened from the one
   control that is also its header — the ✦ Agent button. Nothing in the conversation scrolls but
   the conversation; the head stays at the panel's top and the composer at its foot. */
/* The panel's width lives on the page, not on the panel: opening it takes that width from the
   Item's column, which sits outside the Item page's own element. Narrowing the column is what the
   panel costs the page, so it is charged only while the column keeps a readable width: the rail and
   the panel together take 612px, and below 1100px the column would fall under 488px. Narrower than
   that the page keeps its whole width and the panel lies over it. */
@media (min-width: 1100px) {
body:has(#item-page:not([data-thread-folded])) main.shell { margin-right: var(--agent-panel); }
}
/* The Agent button: the panel's toggle, and the same button at the right end of the head's identity
   row while it is shut. It never wears a box, and its weight and line are its own rather than the
   row's: both copies must look alike. */
.thread-agent-button { display: inline-flex; align-items: center; gap: var(--space-2); padding: var(--space-1) 0;
  border: 0; background: none; color: var(--agent); font: inherit; font-size: 12px; font-weight: 700;
  line-height: 1.3; cursor: pointer; }
.thread-agent-button svg { width: 16px; height: 16px; flex: none; fill: currentColor; }
.thread-agent-button:hover { text-decoration: underline; }
/* Open, the button is the panel's header, and the identity row's copy makes way for it. Folded, the
   panel is gone: the button on the identity row is the only trace of it. */
#item-page:not([data-thread-folded]) .item-agents, #item-page[data-thread-folded] #agent-panel { display: none; }
/* A column of its own at the page's right edge, exactly as tall as the viewport, so the composer
   and its button at its foot are always on screen. */
#agent-panel { position: fixed; top: 0; right: 0; z-index: 30; width: var(--agent-panel); height: 100dvh;
  display: flex; flex-direction: column; padding: var(--space-3) var(--space-4) var(--space-4);
  background: var(--panel); border-left: 1px solid var(--line); }
/* Open, the Agent button heads the panel at its left end, and the Thread's Copy session sits at
   the row's other end; folded, the identity row's copy keeps the right end of that row. Its weight
   and line are its own rather than the row's: both copies must look alike. The divider sits a space
   lower than the button needs, so the header reads as a band of its own. */
#agent-panel .thread-head { flex: none; display: flex; align-items: center; justify-content: flex-start;
  padding: var(--space-4) 0 calc(var(--space-1) + var(--space-4));
  border-bottom: 1px solid var(--line); }
#agent-panel .thread-head .thread-copy { margin-left: auto; }
#agent-panel .thread-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-wrap: anywhere; }
/* The turns: the owner's question in its own tinted block, the agent's answer as open prose — the
   bodies' own 16px line, and no scrollbar inside a message. */
#agent-panel .thread-turns { list-style: none; margin: 0; padding: var(--space-5) 0; display: flex; flex-direction: column; gap: var(--space-6); }
#agent-panel .thread-turn { margin: 0; }
#agent-panel .thread-who { display: flex; gap: var(--space-2); align-items: baseline; font-size: 12px; font-weight: 500; margin-bottom: var(--space-2); }
#agent-panel .thread-owner .thread-bubble { background: color-mix(in srgb, var(--agent) 12%, var(--bg));
  border: 1px solid color-mix(in srgb, var(--agent) 35%, var(--line)); border-radius: 10px; padding: var(--space-4); }
#agent-panel .thread-agent .thread-bubble { padding: 0; }
/* An Item with no message yet: what the Thread is about and what the Item offers, in the middle of
   the conversation area, dimmed so it reads as an invitation rather than as a message. The centring
   and the dimming are the shared empty block's (.empty-block); this only fills the area. */
#agent-panel .thread-empty { height: 100%; }
#agent-panel .thread-empty p { margin: 0; }
#agent-panel .thread-empty ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--space-2); }
/* An Agent Session's turn: the owner's command in their bubble, then the run's one line of news,
   what it was refused, how to resume it, and the ✕ that dismisses a finished one. */
#agent-panel .thread-run-line { display: flex; align-items: baseline; gap: var(--space-2); margin-top: var(--space-2); }
#agent-panel .thread-run-status { font-size: 12px; color: var(--muted); }
#agent-panel .thread-run-status.failed { color: var(--closing); }
#agent-panel .thread-run-status.running { animation: copilot-pending 1.6s ease-in-out infinite; }
@media (prefers-reduced-motion: reduce) { #agent-panel .thread-run-status.running { animation: none; } }
/* A turn's Activity: open, one line per call, with a subagent's work and an edit's diff inside it. */
#agent-panel .thread-activity { margin-top: var(--space-3); font-size: 12px; color: var(--muted); }
#agent-panel .thread-act-edit > summary { cursor: pointer; }
#agent-panel .thread-activity-list { list-style: none; margin: var(--space-2) 0 0; padding-left: var(--space-4);
  display: flex; flex-direction: column; gap: var(--space-2); }
#agent-panel .thread-act-call { display: flex; align-items: baseline; gap: var(--space-2); min-width: 0; }
#agent-panel .thread-act-call code { flex: none; }
#agent-panel .thread-act-target, #agent-panel .thread-act-blocked { min-width: 0; overflow: hidden;
  white-space: nowrap; text-overflow: ellipsis; }
#agent-panel .thread-act.blocked code, #agent-panel .thread-act-blocked { color: var(--closing); }
#agent-panel .thread-act-edit { margin-top: var(--space-2); }
#agent-panel .thread-dismiss { padding: 0 var(--space-2); border: 0; background: none; color: var(--muted);
  font: inherit; font-size: 12px; line-height: 1.4; cursor: pointer; }
#agent-panel .thread-dismiss:hover { color: var(--closing); }
/* The question the run waits on: one button per option, answered where it is shown. */
#agent-panel .thread-question { margin: 0 0 var(--space-6); }
/* A question can be a command the owner must allow, so its text keeps the lines and spaces it was
   sent with; the prose line itself is unchanged, and a long token wraps instead of overflowing. */
#agent-panel .thread-question p { margin: 0 0 var(--space-3); white-space: pre-wrap; overflow-wrap: anywhere; }
#agent-panel .thread-ask-header { font-size: 12px; font-weight: 700; }
#agent-panel .thread-options { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-2); }
/* The report a Thread that did not finish leaves: its error, what it was refused, how to resume. */
#agent-panel .thread-report { margin: 0 0 var(--space-6); }
#agent-panel .thread-report p { margin: 0 0 var(--space-3); }
#agent-panel .thread-error { color: var(--closing); }
/* The spinner at the conversation's foot: one ring while a run is going, and still under reduced motion. */
#agent-panel .thread-working { display: flex; align-items: center; margin: 0 0 var(--space-6); }
#agent-panel .thread-spinner { width: 12px; height: 12px; flex: none; border-radius: 50%;
  border: 2px solid color-mix(in srgb, var(--muted) 30%, transparent); border-top-color: var(--agent);
  animation: thread-spin .8s linear infinite; }
@keyframes thread-spin { to { transform: rotate(1turn); } }
@media (prefers-reduced-motion: reduce) { #agent-panel .thread-spinner { animation: none; } }
#agent-panel .thread-command { display: flex; align-items: center; gap: var(--space-3); flex-wrap: wrap; }
#agent-panel .thread-command code { user-select: all; }
.thread-copy, .thread-option { font: inherit; font-size: 12px; color: var(--text);
  background: none; border: 1px solid var(--line); border-radius: 6px; padding: var(--space-1) var(--space-3); cursor: pointer; }
/* An option is a sentence with the tool's own explanation under it, dimmed so the choice reads first. */
.thread-option { display: flex; flex-direction: column; gap: var(--space-1); text-align: left; font-size: 13px; }
.thread-option-note { color: var(--muted); font-size: 12px; }
.thread-copy:hover, .thread-option:hover { background: var(--hover); }
.thread-option[disabled] { color: var(--muted); cursor: default; }
/* The composer: one prompt box with the textarea and the send button inside it, the note under it. */
#agent-panel .thread-composer { flex: none; border-top: 1px solid var(--line); padding-top: var(--space-3); }
#agent-panel .thread-prompt { display: flex; align-items: flex-end; gap: var(--space-2);
  padding: var(--space-2) var(--space-2) var(--space-2) var(--space-3);
  border: 1px solid var(--line); border-radius: 6px; background: var(--panel); }
/* The textarea carries no frame of its own: the box is the frame. It starts one line tall, grows
   with its text, and stops at eight lines, where it scrolls inside instead of pushing the panel.
   A single line and the send button are both the box's height, so they share its middle; a taller
   box keeps both on its last line. The face leaves more room under a line than over its ink, so
   the padding is a pixel heavier above: a line of placeholder or text then sits on the middle. */
#agent-panel .thread-input { display: block; flex: 1 1 auto; min-width: 0; width: 100%; margin: 0; padding: 3.5px 0 1.5px;
  resize: none; border: 0; background: none; color: var(--text); font: 14px/1.5 var(--sans);
  min-height: 1.5em; max-height: 12em; overflow-y: auto; }
/* The box is the only frame, focus included: the ring is its own border; the line darkens without
   turning into the near-white --focus, which around a box this wide reads as a second frame. */
#agent-panel .thread-input:focus { outline: none; }
#agent-panel .thread-prompt:focus-within { border-color: var(--muted); }
#agent-panel .thread-send { flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 26px; height: 26px; padding: 0; border: 0; border-radius: 6px; cursor: pointer;
  background: color-mix(in srgb, var(--text) 10%, transparent); color: var(--text); }
#agent-panel .thread-send svg { width: 16px; height: 16px; }
#agent-panel .thread-send:hover { background: var(--hover); }
#agent-panel .thread-send[disabled] { color: var(--muted); background: none; cursor: default; }
#agent-panel .thread-note { display: block; margin-top: var(--space-2); font-size: 12px; color: var(--muted); }
/* The Stop under the note sits on a line of its own, clear of the words it follows. */
#agent-panel .thread-composer .thread-copy { margin-top: var(--space-2); }
/* The status dot: only a Thread that is not idle wears one — animated while it runs, the agent's
   accent when it waits on the owner, red when it failed. */
.thread-dot { width: 8px; height: 8px; flex: none; border-radius: 50%; }
.thread-dot.running { background: var(--warn); animation: copilot-pending 1.6s ease-in-out infinite; }
.thread-dot.waiting { background: var(--agent); }
.thread-dot.failed { background: var(--closing); }
@media (prefers-reduced-motion: reduce) { .thread-dot.running { animation: none; } }
.branch-conflict { display: inline-flex; align-items: center; gap: var(--space-2); font-size: 12px; color: var(--closing); }
.branch-conflict svg { width: 12px; height: 12px; fill: currentColor; }
.branch-error, .track-error { font-size: 12px; color: var(--closing); }
.branch-error.queued { color: var(--muted); }
/* Track's note follows its button in a line of its own words, so it carries its own gap. */
.track-error { margin-left: var(--space-3); }
.checks-pop { position: relative; font-size: 12px; }
.checks-pop > summary { cursor: pointer; list-style: none; display: inline-flex; gap: var(--space-2); align-items: center; }
.checks-pop > summary::-webkit-details-marker { display: none; }
.checks-pop.failing > summary { color: var(--closing); } .checks-pop.pending > summary { color: var(--warn); } .checks-pop.success > summary { color: var(--ok); }
.checks-pop > .checks { position: absolute; z-index: 30; top: calc(100% + var(--space-2)); left: 0; width: max-content; max-width: min(420px, 90vw);
  max-height: 60vh; overflow: auto; overscroll-behavior: contain; background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: var(--space-3); box-shadow: 0 10px 28px var(--shadow); }
.tabs { display: flex; gap: var(--space-6); margin-top: var(--space-3); }
.tab { padding: var(--space-3) 0; margin-bottom: -1px; font-size: 14px; color: var(--muted); text-decoration: none; border-bottom: 2px solid transparent; }
.tab:hover { color: var(--text); text-decoration: none; }
html[data-tab="overview"] .tab[data-tab="overview"], html[data-tab="history"] .tab[data-tab="history"], html[data-tab="diff"] .tab[data-tab="diff"],
html[data-tab="prs"] .tab[data-tab="prs"], html[data-tab="issues"] .tab[data-tab="issues"] {
  color: var(--text); border-bottom-color: var(--focus); }
.tab .count { color: var(--muted); font-variant-numeric: tabular-nums; }
/* The Repo page's Open / Closed switch: GitHub's two-option toggle above each list. */
.list-switch { display: flex; gap: var(--space-2); margin: var(--space-3) 0; }
.list-switch .switch { display: inline-flex; gap: var(--space-2); align-items: baseline; padding: var(--space-1) var(--space-3);
  border-radius: 6px; color: var(--muted); font-size: 14px; }
.list-switch .switch .count { color: var(--muted); font-variant-numeric: tabular-nums; }
.list-switch .switch:hover { color: var(--text); text-decoration: none; }
/* The chosen option is highlighted; CSS marks it so the markup stays two plain links. */
html:not([data-list]) .list-switch .switch[data-list="open"], html[data-list="open"] .list-switch .switch[data-list="open"],
html[data-list="closed"] .list-switch .switch[data-list="closed"] { background: var(--panel-2); color: var(--text); }
/* Only the chosen list is shown: Open until the hash asks for the -closed one. */
.repo-list[data-list="closed"] { display: none; }
html[data-list="closed"] .repo-list[data-list="open"] { display: none; }
html[data-list="closed"] .repo-list[data-list="closed"] { display: block; }
.panel-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-3); margin-bottom: var(--space-3); }
.panel .panel-head h2 { margin: 0; }
.seg { display: inline-flex; border: 1px solid var(--line); border-radius: 6px; overflow: hidden; }
.seg button { background: none; border: 0; color: var(--muted); cursor: pointer; font: inherit; font-size: 12px; padding: var(--space-1) var(--space-3); }
.seg button + button { border-left: 1px solid var(--line); }
html:not([data-diff-view]) .seg button[data-diff-view="stacked"], html[data-diff-view="split"] .seg button[data-diff-view="split"] { background: var(--panel-2); color: var(--text); }
.add-count { color: var(--ok); } .del-count { color: var(--closing); }
.file { border-top: 1px solid var(--line); padding: var(--space-2) 0; }
.file:first-of-type { border-top: 0; }
.file > summary { cursor: pointer; }
.file .name { font: 13px var(--mono); overflow-wrap: anywhere; }
/* A File row's counts sit next to its path, so they take the path's size and mono face and the digits line up. */
.file > summary .add-count, .file > summary .del-count { font: 13px var(--mono); }
.diff { font: 12px/1.5 var(--mono); background: var(--code-bg); border: 1px solid var(--line); border-radius: 6px; margin-top: var(--space-2); overflow: auto; max-height: 520px; }
.diff-stacked { padding: var(--space-2) 0; }
.diff-stacked .dl { display: flex; min-width: max-content; min-height: 1.5em; white-space: pre; }
.diff .ln { color: var(--muted); text-align: right; user-select: none; padding: 0 var(--space-2); min-width: 4ch; }
/* A Split row keeps its line on one row, as a Stacked one does: at half the width a wrapped line
   reads as two. A table ignores the overflow property, so the box that scrolls a Split sideways is
   the table laid out as a block: its rows still lay out as a table, and the long line scrolls inside
   the file box's own overflow, as the stacked rows above it do, instead of widening the page. */
.diff-split { display: none; width: 100%; border-collapse: collapse; }
.diff-split td.ln { width: 1%; vertical-align: top; }
.diff-split td.tx { width: 50%; padding: 0 var(--space-2); vertical-align: top; white-space: pre; }
.diff-split td.tx + td.ln { border-left: 1px solid var(--line); }
html[data-diff-view="split"] .diff-stacked { display: none; }
html[data-diff-view="split"] .diff-split { display: block; }
.diff .add { background: var(--add-line); } .diff .del { background: var(--del-line); }
/* A changed line's number cell takes the stronger tint, in both renderings: the stacked line's two
   cells by their row's class, the split cell by the kind its own class names. */
.diff .dl.add .ln { background: var(--add-num); } .diff .dl.del .ln { background: var(--del-num); }
.diff-split td.ln.add { background: var(--add-num); } .diff-split td.ln.del { background: var(--del-num); }
.diff .dl.add .ln, .diff .dl.del .ln, .diff-split td.ln.add, .diff-split td.ln.del { color: var(--num-ink); }
.diff .hunk { color: var(--muted); background: var(--hunk-bg); } .diff .note { color: var(--muted); }
.diff-split td.gap { background: var(--gap-bg); }
/* A token's span carries the class its colour pair was named with: the page's own token stylesheet
   (web/code.ts, emitted in the head) gives that class both schemes' colours, so the one page the
   server sends is coloured for the light scheme and the dark one, and no highlighter reaches the
   browser. The tk class marks a token span for the browser's split view; it paints nothing. */
.tab-pane { display: none; }
html[data-tab="overview"] .tab-pane[data-pane="overview"], html[data-tab="history"] .tab-pane[data-pane="history"], html[data-tab="diff"] .tab-pane[data-pane="diff"],
html[data-tab="prs"] .tab-pane[data-pane="prs"], html[data-tab="issues"] .tab-pane[data-pane="issues"],
html:not([data-tab]) .tab-pane[data-pane="overview"], html:not([data-tab]) .tab-pane[data-pane="prs"] { display: block; }
.panel { margin-bottom: var(--space-6); }
.panel h2 { margin: 0 0 var(--space-3); font-size: 12px; text-transform: uppercase; letter-spacing: .07em; color: var(--muted); }
/* GitHub-flavoured Markdown from the render API: headings carry hierarchy in size and weight, never colour. */
.md { font-size: 16px; line-height: 1.5; overflow-wrap: anywhere; }
.md > :first-child { margin-top: 0; }
.md > :last-child { margin-bottom: 0; }
.md a { text-decoration: underline; text-decoration-color: var(--muted); text-underline-offset: 2px; }
.md h1, .md h2, .md h3, .md h4 { margin: var(--space-6) 0 var(--space-3); line-height: 1.25; font-weight: 600; color: var(--text); border: 0; padding: 0; }
.md h1 { font-size: 24px; } .md h2 { font-size: 20px; } .md h3 { font-size: 18px; } .md h4 { font-size: 16px; }
.md p, .md ul, .md ol, .md blockquote, .md table { margin: 0 0 var(--space-5); }
.md ul, .md ol { padding-left: var(--space-6); }
.md li { margin: var(--space-1) 0; }
.md blockquote { border-left: 3px solid var(--line); margin-left: 0; padding-left: var(--space-4); color: var(--muted); }
.md code { font: 12px/1.33 var(--mono); }
.md pre { font: 12px/1.33 var(--mono); background: var(--code-bg); border: 1px solid var(--line); border-radius: 6px;
  padding: var(--space-3) var(--space-4); overflow: auto; margin: 0 0 var(--space-5); }
.md pre code { font: inherit; background: none; padding: 0; }
/* The Agent Panel is 380px wide: a fenced line there wraps rather than scrolling sideways inside
   the reply, so the conversation is the one thing in the panel that scrolls. The page's own
   blocks keep their lines, where there is room for them. */
#agent-panel .md pre { white-space: pre-wrap; overflow-wrap: anywhere; }
.md table { border-collapse: collapse; }
.md th, .md td { border: 1px solid var(--line); padding: var(--space-2) var(--space-3); }
/* Highlighted code from the render API (GitHub's pl-* classes), on the existing tokens. */
.md .pl-c, .md .pl-c span { color: var(--muted); font-style: italic; }
.md .pl-k, .md .pl-en, .md .pl-ent { color: var(--merged); }
.md .pl-s, .md .pl-pds, .md .pl-sr { color: var(--ok); }
.md .pl-c1, .md .pl-v, .md .pl-smi, .md .pl-e, .md .pl-sre { color: var(--warn); }
.md .highlight-source-diff pre > .pl-mi1 { background: var(--add-bg); }
.md .highlight-source-diff pre > .pl-md { background: var(--del-bg); }
.md .highlight-source-diff pre > .pl-mdr { background: var(--hunk-bg); color: var(--muted); }
.md .highlight-source-diff pre > span { display: inline-block; min-width: calc(100% + 24px); margin: 0 calc(-1 * var(--space-4)); padding: 0 var(--space-4); }
.md img { max-width: 100%; }
.md hr { border: 0; border-top: 1px solid var(--line); margin: var(--space-6) 0; }
pre.body { white-space: pre-wrap; font: 13px/1.5 var(--mono); margin: 0; }
/* History: events are separated by space; a thread is a quieter, tighter block,
   and consecutive commits sit tight because a run of commits reads as one list. */
.event { margin: 0 0 var(--space-5); }
.event:has(> .commit) + .event:has(> .commit) { margin-top: calc(var(--space-4) * -1); }
.comment { background: var(--panel); border: 1px solid var(--line); border-radius: 6px; padding: var(--space-4); }
.review-state { font-weight: 500; }
.review-state.approved { color: var(--ok); }
.comment .who { font-size: 12px; color: var(--muted); margin-bottom: var(--space-3); display: flex; gap: var(--space-3); align-items: center; flex-wrap: wrap; }
.thread { border-left: 2px solid var(--line); padding-left: var(--space-4); }
.thread.resolved { border-color: var(--ok); }
.thread > summary, .checks-all > summary { cursor: pointer; list-style: none; display: flex; gap: var(--space-3); align-items: baseline; flex-wrap: wrap; font-size: 14px; }
.thread > summary::-webkit-details-marker, .checks-all > summary::-webkit-details-marker { display: none; }
.thread > summary::before, .checks-all > summary::before { content: "▸"; color: var(--muted); }
.thread[open] > summary::before, .checks-all[open] > summary::before { content: "▾"; }
.thread .path { font: 13px var(--mono); }
.thread .comment { margin-top: var(--space-4); }
.thread .md { font-size: 14px; line-height: 1.4; }
.thread .md p { margin-bottom: var(--space-3); }
.thread .md pre, .thread .md code { font-size: 12px; }
/* A thread nested in a review's card starts below the review's body, and its comments read as rows
   of that card rather than as cards of their own. */
.review > .thread { margin-top: var(--space-5); }
.review > .thread .comment { background: none; border: 0; padding: 0; }
.commit { display: flex; gap: var(--space-3); align-items: center; flex-wrap: nowrap; font-size: 14px; min-width: 0; }
.commit .commit-mark { display: inline-flex; flex: none; cursor: default; }
.commit .headline { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.commit .author { flex: none; white-space: nowrap; }
.commit .sha { font: 13px var(--mono); }
.commit .headline { font-weight: 500; }
/* CI checks, grouped by job, failing first. */
.checks-all > summary { margin-bottom: var(--space-3); }
.dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; flex: none; }
.checks-all.failing > summary { color: var(--closing); } .checks-all.pending > summary { color: var(--warn); } .checks-all.success > summary { color: var(--ok); }
.checks { display: flex; flex-direction: column; gap: var(--space-2); font-size: 14px; }
.check-group, .check-row { border: 1px solid var(--line); border-radius: 6px; padding: var(--space-1) var(--space-3); }
.check-group summary { cursor: pointer; list-style: none; display: flex; gap: var(--space-3); align-items: baseline; padding: var(--space-1) 0; }
.check-group summary::-webkit-details-marker { display: none; }
.check-group summary::before { content: "▸"; color: var(--muted); }
.check-group[open] summary::before { content: "▾"; }
.check-row { display: flex; gap: var(--space-3); align-items: baseline; padding: var(--space-2) var(--space-3); }
.check-row ul { padding: 0; margin: 0; }
.check-group ul, .check-row ul { list-style: none; display: flex; flex-direction: column; gap: var(--space-1); font-size: 13px; }
.check-group ul { margin: var(--space-2) 0; padding: 0 0 0 var(--space-5); }
.check-group li, .check-row li { display: flex; gap: var(--space-3); align-items: baseline; }
.failing .dot { background: var(--closing); } .check-group.failing summary { color: var(--closing); }
.pending .dot { background: var(--warn); } .check-group.pending summary { color: var(--warn); }
.success .dot { background: var(--ok); } .check-group.success summary { color: var(--ok); }
.check-group .state, .check-row .state { color: var(--muted); font-size: 12px; }

/* The graph sits directly on the page: no box, just the canvas and a legend pill at its top-right. */
#graph { position: relative; height: min(60vh, var(--graph-h, 520px)); margin-bottom: var(--space-4); }
#graph svg.graph-canvas { width: 100%; height: 100%; display: block; }
.graph-legend { position: absolute; top: var(--space-2); right: var(--space-2); z-index: 1; font-size: 12px; color: var(--muted); text-align: right; }
.graph-legend summary { display: inline-block; cursor: pointer; padding: 1px var(--space-3); border: 1px solid var(--line); border-radius: 999px; background: var(--bg); list-style: none; }
.graph-legend summary::-webkit-details-marker { display: none; }
.graph-legend[open] > div { display: flex; flex-direction: column; gap: var(--space-1); align-items: flex-start; margin-top: var(--space-2); padding: var(--space-2) var(--space-3); border: 1px solid var(--line); border-radius: 8px; background: var(--panel); }
.graph-legend span { display: inline-flex; gap: var(--space-2); align-items: center; }
.graph-legend i { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
/* The edges wear a grey of their own at half strength, so the focus hub's ink is the darkest thing
   in the graph. A Link that closes is the app icon's thick flared stem; a mention is a thin dashed
   line from one node's boundary to the other's, flaring into neither. A sub-issue is a hollow
   tapered stem, wide at the parent and narrow at the sub-issue, so the way it points shows. */
.graph-canvas .edge.closing { fill: var(--edge); fill-opacity: .55; }
.graph-canvas .edge.mention, .graph-canvas .edge.sub-issue, .graph-legend .edge { stroke: var(--edge); stroke-opacity: .55; }
.graph-canvas .edge.mention, .graph-legend .edge.mention { stroke-width: 1.5; stroke-dasharray: 4 3; }
.graph-canvas .edge.sub-issue, .graph-legend .edge.sub-issue { fill: none; stroke-width: .9; }
.graph-legend .edge.closing { stroke-width: 5; }
/* A node is a shape, not a control, so the mark that says it holds the focus is drawn on the shape
   itself: a ring in the same --focus ink the links' outline uses. */
.graph-canvas [data-gh-item]:focus-visible { outline: none; stroke: var(--focus); stroke-width: 2px; }
/* The Search picker and the Untrack question: a centered modal over a dimmed backdrop. */
.search-modal, .confirm-modal { width: min(640px, calc(100vw - var(--space-7))); margin: auto; padding: 0; border: 1px solid var(--line);
  border-radius: 10px; background: var(--bg); color: var(--text); box-shadow: 0 18px 48px var(--shadow); }
.search-modal::backdrop, .confirm-modal::backdrop { background: color-mix(in srgb, #000 45%, transparent); }
.search-input { display: block; width: 100%; padding: var(--space-4) var(--space-5); border: 0; border-bottom: 1px solid var(--line);
  background: none; color: var(--text); font: 14px/1.5 var(--sans); outline: none; }
/* The field wears no ring of its own, so the modal's frame is the one focus it shows: the field is
   the only thing in the dialog, and the border darkens with it as the composer's box does. */
.search-modal:focus-within { border-color: var(--muted); }
.search-hint { margin: 0; padding: var(--space-4) var(--space-5); font-size: 12px; color: var(--muted); }
.search-results { max-height: 60vh; overflow-y: auto; overscroll-behavior: contain; padding: var(--space-2) 0 var(--space-3); }
.search-group { padding: var(--space-3) var(--space-5) var(--space-1); font-size: 12px; letter-spacing: .1em; text-transform: uppercase; color: var(--muted); }
.search-row { display: flex; gap: var(--space-3); align-items: baseline; padding: var(--space-2) var(--space-5); font-size: 14px; cursor: pointer; }
.search-row[aria-selected="true"] { background: var(--hover); }
.search-row .title { flex: 1 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.search-row .num, .search-row .repo { flex: none; color: var(--muted); font-size: 12px; white-space: nowrap; }
/* The question Untrack asks when the repository has Agent Sessions or Pinned Issues: the same frame
   as the picker in a box that fits one sentence, with the answer's two buttons under it. */
.confirm-modal { width: min(420px, calc(100vw - var(--space-7))); }
.confirm-title { margin: 0; padding: var(--space-4) var(--space-5) var(--space-2); font-size: 14px; font-weight: 600; }
.confirm-say { margin: 0; padding: 0 var(--space-5) var(--space-4); font-size: 13px; color: var(--muted); }
.confirm-say:empty { display: none; }
.confirm-error { margin: 0; padding: 0 var(--space-5) var(--space-4); font-size: 12px; color: var(--closing); }
.confirm-error:empty { display: none; }
.confirm-actions { display: flex; justify-content: flex-end; gap: var(--space-3); padding: var(--space-3) var(--space-5); border-top: 1px solid var(--line); }
/* The app's one toast: what a chord just did, in a pill at the window's foot, gone in two seconds. */
#toast { position: fixed; left: 50%; bottom: var(--space-6); transform: translateX(-50%); z-index: 60;
  display: flex; gap: var(--space-3); align-items: baseline; max-width: min(720px, calc(100vw - var(--space-7)));
  padding: var(--space-3) var(--space-5); border: 1px solid var(--line); border-radius: 999px;
  background: var(--panel-2); color: var(--text); font-size: 13px; box-shadow: 0 8px 24px var(--shadow); }
#toast code { font-family: var(--mono); color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`;
