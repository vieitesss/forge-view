// The one stylesheet: self-hosted fonts, a neutral palette that follows the system's light or
// dark preference, and the sidebar, Home and shared building blocks.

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
  --bg: #ffffff; --panel: #f7f7f8; --panel-2: #ececee; --line: #d4d4d8; --text: #1a1a1c;
  --muted: #5c5c63; --closing: #cf222e; --ok: #1a7f37; --warn: #9a6700; --merged: #8250df;
  --code-bg: #f7f7f8; --add-bg: #dafbe1; --del-bg: #ffebe9; --hunk-bg: #ececee; --gap-bg: #f1f1f3;
  --skel: #e6e6e9; --edge: #77777e; --focus: #1a1a1c; --shadow: #1a1a1c26; --hover: #ececee;
  --sans: "Geist", ui-sans-serif, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --mono: "Helix Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --shell: 810px;
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0e0e0f; --panel: #151516; --panel-2: #1d1d1f; --line: #2c2c2f; --text: #ececee;
    --muted: #9a9aa1; --closing: #e0705a; --ok: #5fbf86; --warn: #d9a750; --merged: #b18ae0;
    --code-bg: #0a0a0b; --add-bg: #12281b; --del-bg: #2b1614; --hunk-bg: #121213; --gap-bg: #080809;
    --skel: #202022; --edge: #77777e; --focus: #f5f5f7; --shadow: #0009; --hover: #1d1d1f;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.6 var(--sans); }
/* Links read as main text; hover underlines. The one accent is neutral: --focus (near-black / near-white). */
a { color: var(--text); text-decoration: none; }
a:hover { text-decoration: underline; }
a:focus-visible, button:focus-visible, summary:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; border-radius: 3px; }
.shell { width: 100%; max-width: var(--shell); margin: 0 auto; padding: 0 20px; }
main.shell { flex: 1 1 auto; min-width: 0; padding: 20px 20px 80px; }
.layout { display: flex; align-items: flex-start; }
.sidebar { position: sticky; top: 0; flex: 0 0 auto; display: flex; flex-direction: column; gap: 8px;
  width: 232px; height: 100vh; overflow-y: auto; padding: 10px 12px 14px;
  background: var(--panel); border-right: 1px solid var(--line); font-size: 14px; }
.sidebar-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.brand { font-weight: 650; font-size: 17px; color: var(--text); display: flex; align-items: baseline; gap: 8px; }
.brand-mark { display: none; font: 600 15px/1 var(--mono); }
#sidebar-toggle { background: none; color: var(--muted); border: 1px solid var(--line); border-radius: 5px;
  padding: 2px 7px; font: inherit; line-height: 1.2; cursor: pointer; }
#sidebar-toggle::before { content: "«"; }
#sidebar-toggle:hover { color: var(--text); border-color: var(--focus); }
.sidebar-nav { display: flex; flex-direction: column; gap: 0; }
.sidebar-nav .nav-label { margin: 6px 0 0; font-size: 11px; letter-spacing: .1em; text-transform: uppercase; color: var(--muted); }
.nav-owner h2 { margin: 6px 0 1px; font-size: 12px; font-weight: 600; }
.sidebar .repos { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0; }
.sidebar .repos a, .sidebar .home-link { display: flex; gap: 8px; align-items: baseline;
  padding: 1px 8px; line-height: 1.45; border-radius: 5px; color: var(--text); font-size: 13px; }
.sidebar .repos a .initial { display: none; }
.sidebar .repos a:hover, .sidebar .home-link:hover { background: var(--hover); text-decoration: none; }
.sidebar .repos a.active, .sidebar .home-link.active { background: var(--hover); font-weight: 600; text-decoration: none; }
.sidebar-foot { margin-top: auto; display: flex; flex-direction: column; gap: 8px; }
.sidebar .who { font-size: 13px; }
html[data-sidebar="collapsed"] .sidebar { width: 58px; padding: 8px 6px; }
html[data-sidebar="collapsed"] #sidebar-toggle::before { content: "»"; }
html[data-sidebar="collapsed"] .sidebar .sidebar-top { flex-direction: column; align-items: center; }
html[data-sidebar="collapsed"] .sidebar .brand-name, html[data-sidebar="collapsed"] .sidebar .label,
html[data-sidebar="collapsed"] .sidebar .nav-label, html[data-sidebar="collapsed"] .sidebar .nav-owner h2,
html[data-sidebar="collapsed"] .sidebar .who { display: none; }
html[data-sidebar="collapsed"] .sidebar .brand-mark, html[data-sidebar="collapsed"] .sidebar .repos a .initial { display: inline; }
html[data-sidebar="collapsed"] .sidebar .home-link, html[data-sidebar="collapsed"] .sidebar .repos a {
  justify-content: center; gap: 0; padding: 3px 0; }
html[data-sidebar="collapsed"] .sidebar .nav-owner + .nav-owner { margin-top: 6px; }
h1 { font-size: 22px; line-height: 1.3; margin: 0 0 4px; }
h2 { font-size: 15px; }
.muted { color: var(--muted); }
.badge { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; padding: 1px 6px; border-radius: 4px;
  border: 1px solid color-mix(in srgb, currentColor 40%, transparent); color: var(--muted); }
.badge.state-open { color: var(--ok); }
.badge.state-merged { color: var(--merged); }
.badge.state-closed { color: var(--closing); }
.gh { font-size: 12px; color: var(--muted); }
/* A Tracked Repository on Home: a heading and its list, no box. */
.repo-group { margin-bottom: 28px; }
.repo-group h2 { font-size: 22px; line-height: 1.3; margin: 0 0 6px; display: flex; gap: 8px; align-items: baseline; }
.repo-group h2 .gh { font-size: 12px; font-weight: 400; }
.repo-error { margin: 2px 4px 0; font-size: 12px; color: var(--muted); }
/* Dense GitHub-style rows: state icon, #n, title, status icons, updated time at the right. */
.pr-row { display: flex; align-items: center; gap: 8px; padding: 5px 4px; border-top: 1px solid var(--line); }
.pr-row:hover { background: var(--hover); }
.pr-title { flex: 1 1 auto; min-width: 0; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pr-icon, .pr-flag { display: inline-flex; flex: none; }
.pr-icon svg { width: 16px; height: 16px; fill: currentColor; }
.pr-icon.state-open { color: var(--ok); } .pr-icon.state-merged { color: var(--merged); } .pr-icon.state-closed { color: var(--closing); }
.pr-icon.draft { color: var(--muted); }
.pr-flags { display: inline-flex; gap: 6px; flex: none; }
.pr-flag { width: 14px; height: 14px; }
.pr-flag svg { width: 14px; height: 14px; }
.pr-flag.ok { color: var(--ok); } .pr-flag.bad { color: var(--closing); } .pr-flag.wait { color: var(--warn); } .pr-flag.off { color: var(--muted); }
.pr-num, .pr-updated { color: var(--muted); font-size: 13px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.pr-num { min-width: 5ch; }
.pr-updated { min-width: 8ch; text-align: right; }
.hover-card { position: fixed; z-index: 50; max-width: 420px; background: var(--panel-2); border: 1px solid var(--line);
  border-radius: 8px; padding: 8px 10px; box-shadow: 0 10px 28px var(--shadow); pointer-events: none; display: none; font-size: 13px; }
.hover-card.on { display: block; }
.hover-card .head { display: flex; gap: 6px; align-items: baseline; font-weight: 600; }
.hover-card .meta { color: var(--muted); font-size: 12px; margin: 2px 0 4px; }
.hover-card pre { margin: 0; font: 12px/1.45 var(--mono); color: var(--text); white-space: pre-wrap; max-height: 12em; overflow: hidden; }
.skel { border-radius: 4px; background: var(--skel); height: 12px; margin: 8px 0; animation: skel 1.1s ease-in-out infinite; }
.skel.head { height: 26px; width: 55%; margin-bottom: 12px; }
.skel.w60 { width: 60%; }
@keyframes skel { 0%, 100% { opacity: .55; } 50% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .skel { animation: none; } }
code { font: .85em/1.5 var(--mono); background: var(--panel-2); border-radius: 4px; padding: 1px 4px; }
`;
