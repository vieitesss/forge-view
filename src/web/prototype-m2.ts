// PROTOTYPE (M2 Thread + Handoff): throwaway UI, on the branch `m2-prototype`, never merged.
// It exists to answer one question: what should a Thread look like on the Item page?
//
// Gated by `?variant=A|B|C` (see `prototypeView`); with no variant the Item page is today's page,
// byte for byte. Every Thread here is fake data in this file: nothing starts an Agent Session,
// nothing is posted, and nothing is stored. The browser half is `client/prototype-m2.ts`.

import type { Item } from "../github/index.ts";
import { html, raw, type Child, type SafeHtml } from "./html.ts";
import { AGENT_ICON } from "./icons.ts";

/** The three structurally different places a Thread can live on the Item page. */
export type PrototypeVariant = "A" | "B" | "C";
/** The fake Thread situations every variant must be judged in. */
export type ThreadState = "empty" | "streaming" | "answer" | "question" | "blocked" | "handoff" | "running";
/** What a prototype URL asks for: one variant, one fake state. */
export interface PrototypeView {
  variant: PrototypeVariant;
  state: ThreadState;
}

const VARIANTS: readonly PrototypeVariant[] = ["A", "B", "C"];
const STATES: readonly ThreadState[] = ["empty", "streaming", "answer", "question", "blocked", "handoff", "running"];

const VARIANT_NAMES: Record<PrototypeVariant, string> = {
  A: "fourth tab",
  B: "docked panel",
  C: "composer + drawer",
};

const STATE_NAMES: Record<ThreadState, string> = {
  empty: "empty — first question",
  streaming: "answer streaming",
  answer: "finished answer",
  question: "agent question",
  blocked: "blocked action",
  handoff: "Handoff done",
  running: "running while away",
};

/** The fake Agent Session everything below hangs off: its id is what a resume command carries. */
const SESSION_ID = "5c1f0a8e-3b0d-4c2f-9e6a-7d1b2f4a9c31";
const RESUME = `claude --resume ${SESSION_ID}`;
const HANDOFF_DOC = "docs/handoffs/m2-thread-handoff.md";

/** The fake chip's words per state: what the Agent menu's session chip would say. */
const CHIP: Record<ThreadState, string> = {
  empty: "not started",
  streaming: "answering…",
  answer: "done",
  question: "waiting for you",
  blocked: "stopped — blocked",
  handoff: "done · Handoff",
  running: "running…",
};

/** States whose composer is closed: something else owns the turn. */
const LOCKED: ReadonlySet<ThreadState> = new Set<ThreadState>(["streaming", "blocked", "running"]);

const COMPOSER_NOTE: Record<ThreadState, string> = {
  empty: "Ask about this Item. One Thread per Item: it comes back when you reopen the page.",
  streaming: "The agent is answering. Ask again when it is done.",
  answer: "Ask a follow-up: the Thread continues.",
  question: "Answer above, or ask your own question.",
  blocked: "Auto mode refused an action. Resume the Agent Session in the terminal to take over.",
  handoff: "The Handoff is written. Continue in the terminal from here.",
  running: "Still running: leave the page and come back, the Thread is still here.",
};

const PLACEHOLDER: Record<ThreadState, string> = {
  empty: "Ask what this Item leaves unclear…",
  streaming: "The agent is answering…",
  answer: "Ask a follow-up…",
  question: "Answer the agent's question…",
  blocked: "Nothing can be sent: resume in the terminal",
  handoff: "The Thread has left the site",
  running: "The agent is working…",
};

/** `?variant=` and `?state=`, or null when the URL asks for no prototype (today's page). */
export function prototypeView(params: URLSearchParams): PrototypeView | null {
  const variant = params.get("variant")?.toUpperCase() ?? null;
  const known = VARIANTS.find((one) => one === variant);
  if (!known) return null;
  const state = STATES.find((one) => one === params.get("state")) ?? "empty";
  return { variant: known, state };
}

const href = (variant: PrototypeVariant, state: ThreadState): string => `?variant=${variant}&state=${state}`;

/* ---------- the fake Thread ---------- */

const who = (label: Child, at: string, extra: Child = null): SafeHtml =>
  html`<div class="proto-who">${label} <span class="muted">${at}</span>${extra}</div>`;

const ownerTurn = (text: string): SafeHtml =>
  html`<li class="proto-turn proto-owner">${who("You", "10:02")}<div class="proto-bubble">${text}</div></li>`;

const agentTurn = (body: Child, extra: Child = null): SafeHtml =>
  html`<li class="proto-turn proto-agent">${who("Agent", "10:02", extra)}<div class="proto-bubble md">${body}</div></li>`;

const question = (item: Item): string =>
  `Does ${item.repo}#${item.number} still read every repository on every poll? I want to be sure we are not burning rate limit.`;

/** A finished answer: markdown, a list, and a code block — the shapes an answer actually takes. */
const ANSWER = html`<p>Mostly no, and the exception is deliberate. A repository read goes through two gates:</p>
<ul>
<li><code>ETag</code>: <code>src/poller/repo.ts</code> sends the cached one, and a <code>304</code> ends the read with the cached value.</li>
<li>The poll interval: Home's list asks again on its own schedule, so five Tracked Repositories cost five conditional requests a minute.</li>
</ul>
<p>The exception is a repository with an in-flight PR. Its PRs also ask for checks, and GitHub's checks endpoint has no <code>ETag</code>: that is the one unconditional read.</p>
<pre><code>const response = await gh([...]);
if (response.status === 304) return cached;
return parse(response.body);</code></pre>`;

/** What a streaming answer types out: the client reveals it word by word on a fake timer. */
const STREAM_TEXT =
  "Two gates, and the first one is the cheap one. The cached ETag goes out with the request, so GitHub answers 304 and nothing is parsed. The second gate is the poll interval: a repository is asked about on its own schedule, never per page load. The one unconditional read is a checks request, because GitHub's checks endpoint carries no ETag.";

const streamingTurn = (): SafeHtml =>
  html`<li class="proto-turn proto-agent">${who("Agent", "now", html`<span class="proto-live" data-proto-live>streaming…</span>`)}<div class="proto-bubble md"><p><span data-proto-stream>${STREAM_TEXT}</span><span class="proto-caret" data-proto-caret></span></p></div></li>`;

/** AskUserQuestion: the agent asks, the site shows the question, the owner answers on the site. */
const questionTurn = (): SafeHtml =>
  html`<li class="proto-turn proto-agent">${who("Agent", "10:03")}<div class="proto-bubble md">
  <p>Which branch should the Handoff describe?</p>
  <div class="proto-options" data-proto-options>
    <button type="button" class="proto-option" data-proto-option>This work's branch: <code>m2-prototype</code></button>
    <button type="button" class="proto-option" data-proto-option>The base branch: <code>main</code></button>
    <button type="button" class="proto-option" data-proto-option>The PR's head branch</button>
  </div>
  <p class="proto-note" data-proto-chosen></p>
</div></li>`;

const commandRow = (command: string, label: string): SafeHtml =>
  html`<div class="proto-command"><code>${command}</code><button type="button" class="proto-copy" data-proto-copy="${command}">${label}</button></div>`;

/** A blocked action, reported after the fact: what was refused, why, and how to take over. */
const blockedTurn = (): SafeHtml =>
  html`<li class="proto-turn proto-agent">${who("Agent", "10:05")}<div class="proto-bubble md">
  <p>The run stopped: auto mode refused an action, so it never reached the site.</p>
  <ul class="proto-denials">
    <li><code>Bash</code> <code>git push origin m2-prototype</code> — pushing is outside this session's allow-list</li>
    <li><code>mcp__linear__create_issue</code> — not an allowed tool</li>
  </ul>
  <p class="muted">A blocked action is reported here after the fact; the site cannot approve it. Take the Agent Session over in the terminal:</p>
  ${commandRow(RESUME, "Copy")}
</div></li>`;

/** Handoff: the agent wrote the document the website shows, and nothing more. */
const handoffTurn = (): SafeHtml =>
  html`<li class="proto-turn proto-agent">${who("Agent", "10:06")}<div class="proto-bubble md">
  <div class="proto-handoff">
    <p><b>Handoff written</b> with <code>/handoff</code>.</p>
    <p class="proto-path"><code>${HANDOFF_DOC}</code></p>
    <p class="muted">Continue it in a terminal session:</p>
    ${commandRow(RESUME, "Copy")}
    <p class="muted">The Handoff opens nothing: the document is the whole handover.</p>
  </div>
</div></li>`;

const runningTurn = (): SafeHtml =>
  html`<li class="proto-turn proto-agent">${who("Agent", "10:04", html`<span class="proto-live" data-proto-live>running…</span>`)}<div class="proto-bubble md">
  <p><span class="proto-pulse"></span>Reading <code>src/poller/repo.ts</code>, <code>src/poller/index.ts</code>…</p>
  <p class="muted">This Thread kept running while you were away: come back to the page and it is still here.</p>
</div></li>`;

/** The transcript for one fake state: the same turns in every variant, different chrome around it. */
function turnsFor(state: ThreadState, item: Item): SafeHtml[] {
  const asked = ownerTurn(question(item));
  switch (state) {
    case "empty":
      return [];
    case "streaming":
      return [asked, streamingTurn()];
    case "answer":
      return [asked, agentTurn(ANSWER)];
    case "question":
      return [asked, agentTurn(ANSWER), questionTurn()];
    case "blocked":
      return [asked, agentTurn(ANSWER), blockedTurn()];
    case "handoff":
      return [asked, agentTurn(ANSWER), handoffTurn()];
    case "running":
      return [asked, runningTurn()];
  }
}

const turnCount = (view: PrototypeView, item: Item): number => turnsFor(view.state, item).length;

/** The conversation itself: an empty state names the first question the Thread waits for. */
function transcript(view: PrototypeView, item: Item): SafeHtml {
  const turns = turnsFor(view.state, item);
  return turns.length
    ? html`<ol class="proto-turns" data-proto-turns>${turns}</ol>`
    : html`<div class="proto-empty">
  <p><b>No questions yet.</b> This Thread is about ${item.repo}#${item.number}: ask anything and it keeps the answer.</p>
  <ul class="muted">
    <li>“What does this change break?”</li>
    <li>“Which checks fail, and why?”</li>
    <li>“What would you do next?”</li>
  </ul>
</div>`;
}

/* ---------- pieces every variant places differently ---------- */

/** The Agent menu's session chip: one run, its state, and no second run beside it. */
const chip = (view: PrototypeView): SafeHtml =>
  html`<span class="proto-chip ${view.state === "running" || view.state === "streaming" ? "running" : ""}" title="Agent Session ${SESSION_ID}">${AGENT_ICON}Thread · ${CHIP[view.state]}</span>`;

/** The Handoff button: it writes a document, and it opens nothing. */
const handoffButton = (view: PrototypeView): SafeHtml =>
  html`<span class="proto-handoff-verb"><button type="button" class="proto-verb" data-proto-handoff${view.state === "handoff" && html` disabled`}>Handoff</button><span class="proto-note" data-proto-handoff-note></span></span>`;

const composer = (view: PrototypeView): SafeHtml => {
  const locked = LOCKED.has(view.state);
  return html`<div class="proto-composer" data-proto-compose>
  <textarea class="proto-input" data-proto-input rows="2"${locked && html` disabled`} placeholder="${PLACEHOLDER[view.state]}" aria-label="Ask the Thread about this Item"></textarea>
  <div class="proto-composer-row"><span class="proto-note">${COMPOSER_NOTE[view.state]}</span><span class="proto-spacer"></span><button type="button" class="proto-send" data-proto-send${locked && html` disabled`}>Ask</button></div>
</div>`;
};

const head = (view: PrototypeView, title: string, extra: Child = null): SafeHtml =>
  html`<div class="proto-head"><h2>${title}</h2>${chip(view)}<span class="proto-spacer"></span>${handoffButton(view)}${extra}</div>`;

/** One small square verb in a Thread's head: the pair that folds a docked panel, the one that shuts a drawer. */
const collapseButtons = html`<button type="button" class="proto-icon-button" data-proto-expand aria-label="Open the Thread" title="Open the Thread">‹</button><button type="button" class="proto-icon-button" data-proto-collapse aria-label="Collapse the Thread" title="Collapse the Thread">›</button>`;
const closeButton = html`<button type="button" class="proto-icon-button" data-proto-drawer-close aria-label="Close the Thread" title="Close the Thread">✕</button>`;

/* ---------- A: a fourth tab beside Overview / History / Diff ---------- */

/** A's tab, in the header's own tab strip. */
export const prototypeThreadTab = (): SafeHtml =>
  html`<a class="tab" data-tab="thread" href="#thread">Thread</a>`;

/** A: the whole width of the content column, the composer stuck to the bottom of the viewport. */
export const prototypeThreadPane = (view: PrototypeView, item: Item): SafeHtml =>
  html`<div class="tab-pane" data-pane="thread"><section class="proto-thread proto-a" data-proto-thread>
  ${head(view, "Thread")}
  ${transcript(view, item)}
  ${composer(view)}
</section></div>`;

/* ---------- B: a docked panel beside the Item ---------- */

const dock = (view: PrototypeView, item: Item): SafeHtml =>
  html`<aside class="proto-dock" data-proto-panel data-proto-thread>
  ${head(view, "Thread", collapseButtons)}
  <div class="proto-body">${transcript(view, item)}</div>
  ${composer(view)}
</aside>`;

/* ---------- C: a composer pinned at the bottom, the conversation behind a drawer ---------- */

const drawer = (view: PrototypeView, item: Item): SafeHtml =>
  html`<div class="proto-drawer" data-proto-drawer data-proto-thread>
  <div class="proto-inner">
    <div class="proto-head"><h2>Thread</h2><span class="proto-spacer"></span>${closeButton}</div>
    <div class="proto-body">${transcript(view, item)}</div>
  </div>
</div>`;

/** The pinned composer: the Thread's own toolbar lives here, not in the page header. */
const pinnedBar = (view: PrototypeView, item: Item): SafeHtml =>
  html`<div class="proto-bar-composer" data-proto-thread>
  <div class="proto-inner">
    <div class="proto-bar-row">
      <button type="button" class="proto-open" data-proto-drawer-toggle aria-expanded="false" aria-controls="proto-drawer">${AGENT_ICON}Thread<span class="muted">${turnCount(view, item) ? `${turnCount(view, item)} messages` : "ask the first question"}</span></button>
      ${chip(view)}
      <span class="proto-spacer"></span>
      ${handoffButton(view)}
    </div>
    ${composer(view)}
  </div>
</div>`;

/* ---------- the switcher: variants on the left, fake states on the right ---------- */

const switcher = (view: PrototypeView): SafeHtml => {
  const at = VARIANTS.indexOf(view.variant);
  const step = (offset: number): PrototypeVariant => VARIANTS[(at + offset + VARIANTS.length) % VARIANTS.length] as PrototypeVariant;
  return html`<div class="proto-switcher" data-proto-switcher role="group" aria-label="Thread prototype: variant and state">
  <a class="proto-step" data-proto-prev href="${href(step(-1), view.state)}" aria-label="Previous variant">‹</a>
  <span class="proto-label"><b>${view.variant}</b> ${VARIANT_NAMES[view.variant]}</span>
  <a class="proto-step" data-proto-next href="${href(step(1), view.state)}" aria-label="Next variant">›</a>
  <label class="proto-state">state
    <select data-proto-state>${STATES.map((state) => html`<option value="${href(view.variant, state)}"${state === view.state && html` selected`}>${STATE_NAMES[state]}</option>`)}</select>
  </label>
</div>`;
};

/* ---------- the page each variant wraps the Item in ---------- */

/**
 * The Item page with one prototype variant around it, or without any when the URL names none.
 * Everything a variant adds lives inside `#item-page`, because that is the element the streamed
 * Item replaces: chrome outside it would be orphaned by the second render.
 */
export function prototypeItemPage(view: PrototypeView, item: Item, content: SafeHtml): SafeHtml {
  return html`<div id="item-page" data-proto="${view.variant}">
<style>${raw(PROTOTYPE_STYLES)}</style>
${view.variant === "B"
  ? html`<div class="proto-main">${content}</div>${dock(view, item)}`
  : view.variant === "C"
    ? html`${content}${drawer(view, item)}${pinnedBar(view, item)}`
    : content}
${switcher(view)}
</div>`;
}

/* ---------- the stylesheet: tokens only, PROTOTYPE until the branch dies ---------- */

const PROTOTYPE_STYLES = `
/* PROTOTYPE (M2 Thread + Handoff). Scoped to a prototype page: no rule here applies without
   #item-page[data-proto]. Reuses the app's tokens; removed with the branch. */
#item-page[data-proto] { --proto-dock: 380px; padding-bottom: calc(var(--space-7) * 2); }
#item-page[data-proto] .proto-head { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-3) 0; border-bottom: 1px solid var(--line); }
#item-page[data-proto] .proto-head h2 { margin: 0; font-size: 12px; text-transform: uppercase; letter-spacing: .07em; color: var(--muted); }
.proto-spacer { flex: 1 1 auto; }
.proto-chip { display: inline-flex; align-items: center; gap: var(--space-2); padding: var(--space-1) var(--space-3);
  border: 1px solid var(--line); border-radius: 999px; font-size: 12px; color: var(--agent); }
.proto-chip svg { width: 14px; height: 14px; fill: currentColor; }
.proto-chip.running { animation: copilot-pending 1.6s ease-in-out infinite; }
@media (prefers-reduced-motion: reduce) { .proto-chip.running { animation: none; } }
.proto-verb, .proto-send, .proto-copy, .proto-open, .proto-icon-button, .proto-option { font: inherit; font-size: 12px; color: var(--text);
  background: none; border: 1px solid var(--line); border-radius: 6px; padding: var(--space-1) var(--space-3); cursor: pointer; }
.proto-verb:hover, .proto-send:hover, .proto-copy:hover, .proto-open:hover, .proto-option:hover, .proto-icon-button:hover { background: var(--hover); }
.proto-verb[disabled], .proto-send[disabled] { color: var(--muted); cursor: default; background: none; }
.proto-send { border-color: var(--focus); }
.proto-open { display: inline-flex; align-items: center; gap: var(--space-2); }
.proto-open svg { width: 14px; height: 14px; fill: currentColor; color: var(--agent); }
.proto-handoff-verb { display: inline-flex; align-items: center; gap: var(--space-2); }
.proto-icon-button { padding: 0 var(--space-2); line-height: 1.6; }
/* The turns: the owner's question in a quiet box, the agent's answer as open prose. */
.proto-turns { list-style: none; margin: 0; padding: var(--space-5) 0; display: flex; flex-direction: column; gap: var(--space-6); }
.proto-turn { margin: 0; }
.proto-who { display: flex; gap: var(--space-2); align-items: baseline; font-size: 12px; font-weight: 500; margin-bottom: var(--space-2); }
.proto-owner .proto-bubble { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: var(--space-4); }
.proto-agent .proto-bubble { padding: 0; }
.proto-live { font-size: 12px; color: var(--warn); font-weight: 400; }
.proto-caret { display: inline-block; width: 2px; height: 1em; margin-left: 1px; vertical-align: text-bottom; background: var(--text); animation: proto-caret 1s steps(1) infinite; }
@keyframes proto-caret { 50% { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .proto-caret { animation: none; } }
.proto-pulse { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--warn); margin-right: var(--space-2); animation: copilot-pending 1.6s ease-in-out infinite; }
.proto-empty { padding: var(--space-6) 0; }
.proto-empty p { margin: 0 0 var(--space-3); }
.proto-empty ul { margin: 0; padding-left: var(--space-6); }
.proto-options { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-2); }
.proto-option { text-align: left; font-size: 13px; }
.proto-option.chosen { border-color: var(--focus); background: var(--panel-2); }
.proto-note { font-size: 12px; color: var(--muted); margin: 0; }
.proto-denials { margin: 0 0 var(--space-5); padding-left: var(--space-6); }
.proto-denials code { color: var(--closing); }
.proto-command { display: flex; align-items: center; gap: var(--space-3); flex-wrap: wrap; margin: 0 0 var(--space-3); }
.proto-command code { user-select: all; }
.proto-handoff { border: 1px solid var(--ok); border-radius: 8px; padding: var(--space-4); }
.proto-handoff p { margin: 0 0 var(--space-3); }
.proto-path code { font-size: 13px; }
/* The composer: one box, the note under it, the verb at its right. */
.proto-composer { border-top: 1px solid var(--line); padding-top: var(--space-3); }
.proto-input { display: block; width: 100%; resize: vertical; padding: var(--space-3); border: 1px solid var(--line); border-radius: 8px;
  background: var(--bg); color: var(--text); font: 14px/1.5 var(--sans); }
.proto-input:disabled { color: var(--muted); background: var(--panel); }
.proto-composer-row { display: flex; align-items: center; gap: var(--space-3); margin-top: var(--space-2); }
/* A: the Thread tab, its own full-width column, the composer stuck to the viewport's bottom. */
#item-page[data-proto="A"] .proto-a { display: flex; flex-direction: column; min-height: calc(100vh - var(--space-7) * 4); }
#item-page[data-proto="A"] .proto-a .proto-turns { flex: 1 1 auto; }
#item-page[data-proto="A"] .proto-a .proto-composer { position: sticky; bottom: 0; background: var(--bg); padding-bottom: var(--space-4); }
html[data-tab="thread"] .tab[data-tab="thread"] { color: var(--text); border-bottom-color: var(--focus); }
html[data-tab="thread"] .tab-pane[data-pane="thread"] { display: block; }
/* B: the Item stays in its column, the Thread docks beside it. */
body:has(#item-page[data-proto="B"]) main.shell { max-width: 1180px; }
#item-page[data-proto="B"] { display: flex; align-items: flex-start; gap: var(--space-6); }
#item-page[data-proto="B"] > .proto-main { flex: 1 1 auto; min-width: 0; }
.proto-dock { flex: 0 0 var(--proto-dock); position: sticky; top: var(--space-5); max-height: calc(100vh - var(--space-7));
  display: flex; flex-direction: column; padding: var(--space-3) var(--space-4); background: var(--panel); border: 1px solid var(--line); border-radius: 10px; }
/* The conversation is the one thing that scrolls: the Item beside it never moves, and the
   composer stays put under it. */
.proto-dock .proto-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
.proto-dock [data-proto-expand] { display: none; }
#item-page[data-proto="B"] .proto-dock[data-proto-collapsed] { flex-basis: 48px; padding: var(--space-2); }
.proto-dock[data-proto-collapsed] .proto-body, .proto-dock[data-proto-collapsed] .proto-head > :not([data-proto-expand]) { display: none; }
.proto-dock[data-proto-collapsed] .proto-head { border: 0; justify-content: center; }
.proto-dock[data-proto-collapsed] [data-proto-expand] { display: inline-flex; }
/* C: the composer pinned to the bottom of the window, the conversation a drawer over the page. */
body:has(#item-page[data-proto="C"]) main.shell { padding-bottom: calc(var(--space-7) * 4); }
#item-page[data-proto="C"] .proto-bar-composer { position: fixed; z-index: 40; left: 232px; right: 0; bottom: 0;
  padding: var(--space-3) var(--space-6); background: var(--bg); border-top: 1px solid var(--line); }
html[data-sidebar="collapsed"] #item-page[data-proto="C"] .proto-bar-composer { left: 58px; }
.proto-bar-row { display: flex; align-items: center; gap: var(--space-3); margin-bottom: var(--space-2); }
#item-page[data-proto="C"] .proto-drawer { position: fixed; z-index: 39; left: 232px; right: 0; top: 0; bottom: var(--proto-bar-h, calc(var(--space-7) * 4));
  display: flex; flex-direction: column; background: var(--bg); border-bottom: 1px solid var(--line);
  box-shadow: 0 -18px 40px var(--shadow); transform: translateY(100%); visibility: hidden; transition: transform 160ms ease; }
html[data-sidebar="collapsed"] #item-page[data-proto="C"] .proto-drawer { left: 58px; }
#item-page[data-proto="C"][data-proto-open] .proto-drawer { transform: none; visibility: visible; }
@media (prefers-reduced-motion: reduce) { #item-page[data-proto="C"] .proto-drawer { transition: none; } }
.proto-drawer .proto-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
.proto-inner { width: 100%; max-width: var(--shell); margin: 0 auto; display: flex; flex-direction: column; min-height: 0; }
.proto-drawer .proto-inner { flex: 1 1 auto; }
/* The switcher: fixed, high-contrast, obviously not part of the design being judged. */
.proto-switcher { position: fixed; z-index: 60; left: 50%; bottom: var(--space-5); transform: translateX(-50%);
  display: flex; align-items: center; gap: var(--space-3); padding: var(--space-2) var(--space-3);
  background: var(--text); color: var(--bg); border-radius: 999px; box-shadow: 0 10px 28px var(--shadow); font-size: 12px; }
.proto-switcher a, .proto-switcher select, .proto-switcher .proto-label { color: inherit; }
.proto-switcher .proto-step { padding: 0 var(--space-2); font-size: 16px; line-height: 1; text-decoration: none; }
.proto-switcher .proto-step:hover { opacity: .7; text-decoration: none; }
.proto-switcher .proto-label { white-space: nowrap; }
.proto-switcher .proto-state { display: inline-flex; align-items: center; gap: var(--space-2); opacity: .85; }
.proto-switcher select { background: none; border: 1px solid currentColor; border-radius: 6px; font: inherit; padding: 0 var(--space-1); }
/* C's composer and the switcher both sit at the window's bottom: the bar's own height is what
   the drawer and the switcher stand on, measured by the client. */
#item-page[data-proto="C"] .proto-switcher { bottom: calc(var(--proto-bar-h, calc(var(--space-7) * 4)) + var(--space-4)); }
`;
