// PROTOTYPE (M2 Thread + Handoff): throwaway UI, on the branch `m2-prototype`, never merged.
// It exists to answer one question: what should a Thread look like on the Item page?
//
// B won: the Thread is a panel docked beside the Item, and it folds away. The expanded panel is one
// panel, so the three variants are three ways of folding it: gated by `?variant=B1|B2|B3` (see
// `prototypeView`). With no variant the Item page is today's page, byte for byte.
// Every Thread here is fake data in this file: nothing starts an Agent Session, nothing is posted,
// and nothing is stored. The browser half is `client/prototype-m2.ts`.

import type { Item } from "../github/index.ts";
import { html, raw, type Child, type SafeHtml } from "./html.ts";
import { AGENT_ICON } from "./icons.ts";

/** The three structurally different ways the docked panel can fold away. */
export type PrototypeVariant = "B1" | "B2" | "B3";
/** The fake Thread situations every variant must be judged in. */
export type ThreadState = "empty" | "streaming" | "answer" | "question" | "blocked" | "handoff" | "running";
/** What a prototype URL asks for: one variant, one fake state. */
export interface PrototypeView {
  variant: PrototypeVariant;
  state: ThreadState;
}

const VARIANTS: readonly PrototypeVariant[] = ["B1", "B2", "B3"];
const STATES: readonly ThreadState[] = ["empty", "streaming", "answer", "question", "blocked", "handoff", "running"];

const VARIANT_NAMES: Record<PrototypeVariant, string> = {
  B1: "hairline rail",
  B2: "floating button",
  B3: "bar toggle",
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

/** What the collapsed control says about the Thread without opening it: one tone, one dot. */
type ThreadTone = "none" | "running" | "waiting" | "blocked" | "done";
const STATUS: Record<ThreadState, { tone: ThreadTone; words: string }> = {
  empty: { tone: "none", words: "not started" },
  streaming: { tone: "running", words: "running" },
  answer: { tone: "done", words: "done" },
  question: { tone: "waiting", words: "waiting for you" },
  blocked: { tone: "blocked", words: "blocked" },
  handoff: { tone: "done", words: "done · Handoff" },
  running: { tone: "running", words: "running" },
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

/* ---------- the Thread's one collapsed control, wherever a variant places it ---------- */

/**
 * The collapsed control every variant places somewhere different: the Thread icon, the dot that
 * says what the Thread is doing, and the chevron that says which way the panel will move. One
 * button both ways, and one keystroke (`\`) with it, which its tooltip names.
 */
const threadToggle = (view: PrototypeView, folded: boolean): SafeHtml => {
  const status = STATUS[view.state];
  const action = folded ? "Open" : "Collapse";
  return html`<button type="button" class="proto-thread-toggle" data-proto-toggle aria-controls="proto-thread" aria-expanded="${folded ? "false" : "true"}" aria-label="${action} the Thread" title="${action} the Thread (\\)">${AGENT_ICON}<span class="proto-dot ${status.tone}" role="img" aria-label="Thread ${status.words}" title="Thread ${status.words}"></span><span class="proto-chevron" aria-hidden="true">›</span></button>`;
};

/** An Item with no Thread yet starts folded: there is nothing to open onto. */
const startsFolded = (view: PrototypeView): boolean => view.state === "empty";

/** B3's toggle, in the Item's pinned bar beside the tabs; null where a variant puts it elsewhere. */
export const prototypeBarToggle = (view: PrototypeView): SafeHtml | null =>
  view.variant === "B3" ? threadToggle(view, startsFolded(view)) : null;

/* ---------- B: the docked panel, and the three ways it folds ---------- */

/** The expanded panel, one panel in all three variants: B1 and B2 collapse it from its own head. */
const dock = (view: PrototypeView, item: Item): SafeHtml =>
  html`<aside class="proto-dock" id="proto-thread" data-proto-thread>
  <div class="proto-head"><h2>Thread</h2>${chip(view)}<span class="proto-spacer"></span>${handoffButton(view)}${view.variant === "B3" ? null : threadToggle(view, startsFolded(view))}</div>
  <div class="proto-body">${transcript(view, item)}</div>
  ${composer(view)}
</aside>`;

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
 * Item replaces: chrome outside it would be orphaned by the second render. `data-proto-state` is
 * the fake Thread's state, which the client reads so an Item with no Thread yet starts folded.
 */
export function prototypeItemPage(view: PrototypeView, item: Item, content: SafeHtml): SafeHtml {
  const folded = startsFolded(view);
  return html`<div id="item-page" data-proto="${view.variant}" data-proto-state="${view.state}"${folded && html` data-proto-collapsed`}>
<style>${raw(PROTOTYPE_STYLES)}</style>
<div class="proto-main">${content}</div>
${dock(view, item)}
${view.variant === "B2" ? html`<div class="proto-float">${threadToggle(view, folded)}</div>` : null}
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
.proto-verb, .proto-send, .proto-copy, .proto-option { font: inherit; font-size: 12px; color: var(--text);
  background: none; border: 1px solid var(--line); border-radius: 6px; padding: var(--space-1) var(--space-3); cursor: pointer; }
.proto-verb:hover, .proto-send:hover, .proto-copy:hover, .proto-option:hover { background: var(--hover); }
.proto-verb[disabled], .proto-send[disabled] { color: var(--muted); cursor: default; background: none; }
.proto-send { border-color: var(--focus); }
.proto-handoff-verb { display: inline-flex; align-items: center; gap: var(--space-2); }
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
/* B: the Item stays in its column, the Thread docks beside it, and folding it away gives the
   Item the width it frees. */
body:has(#item-page[data-proto]) main.shell { max-width: 1180px; }
#item-page[data-proto] { display: flex; align-items: flex-start; gap: var(--space-6); }
#item-page[data-proto] > .proto-main { flex: 1 1 auto; min-width: 0; }
.proto-dock { flex: 0 0 var(--proto-dock); position: sticky; top: var(--space-5); max-height: calc(100vh - var(--space-7));
  display: flex; flex-direction: column; padding: var(--space-3) var(--space-4); background: var(--panel); border: 1px solid var(--line); border-radius: 10px; }
/* The conversation is the one thing that scrolls: the Item beside it never moves, and the
   composer stays put under it. */
.proto-dock .proto-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
/* The one collapsed control: the Thread icon, the dot that says what it is doing, the chevron
   that says which way it moves. Placed in the panel's head, floating, or in the pinned bar. */
.proto-thread-toggle { display: inline-flex; align-items: center; gap: var(--space-2); padding: var(--space-1) var(--space-2);
  background: none; border: 1px solid transparent; border-radius: 6px; color: var(--muted); font: inherit; cursor: pointer; }
.proto-thread-toggle:hover { background: var(--hover); color: var(--text); }
.proto-thread-toggle svg { width: 16px; height: 16px; flex: none; fill: currentColor; color: var(--agent); }
.proto-chevron { display: inline-block; font-size: 12px; line-height: 1; }
#item-page[data-proto-collapsed] .proto-chevron { transform: rotate(180deg); }
/* The status dot: hollow before there is a Thread, animated while one runs, accent when it waits
   on the owner, red when blocked, green when done. */
.proto-dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--line); }
.proto-dot.none { background: transparent; border: 1px solid var(--line); }
.proto-dot.running { background: var(--warn); animation: copilot-pending 1.6s ease-in-out infinite; }
.proto-dot.waiting { background: var(--agent); }
.proto-dot.blocked { background: var(--closing); }
.proto-dot.done { background: var(--ok); }
@media (prefers-reduced-motion: reduce) { .proto-dot.running { animation: none; } }
/* Folded, the transcript and the composer are gone in every variant. */
#item-page[data-proto-collapsed] .proto-dock .proto-body, #item-page[data-proto-collapsed] .proto-dock .proto-composer { display: none; }
/* B1 — the hairline rail: the panel is a 28px strip on the edge with the icon and the dot only. */
#item-page[data-proto="B1"][data-proto-collapsed] .proto-dock { flex-basis: 28px; min-height: calc(100vh - var(--space-7));
  padding: var(--space-4) 0; align-items: center; background: none; border: 0; border-left: 1px solid var(--line); border-radius: 0; }
#item-page[data-proto="B1"][data-proto-collapsed] .proto-head { padding: 0; border: 0; justify-content: center; }
#item-page[data-proto="B1"][data-proto-collapsed] .proto-head > :not(.proto-thread-toggle) { display: none; }
#item-page[data-proto="B1"][data-proto-collapsed] .proto-thread-toggle { flex-direction: column; gap: var(--space-2); padding: var(--space-1); border: 0; }
#item-page[data-proto="B1"][data-proto-collapsed] .proto-thread-toggle .proto-chevron { display: none; }
/* B2 — no rail at all: the panel is gone and a round button floats above the switcher bar. */
#item-page[data-proto="B2"][data-proto-collapsed] .proto-dock { display: none; }
#item-page[data-proto="B2"] .proto-float { display: none; }
#item-page[data-proto="B2"][data-proto-collapsed] .proto-float { display: block; position: fixed; z-index: 45; right: var(--space-6); bottom: calc(var(--space-7) * 2); }
#item-page[data-proto="B2"] .proto-float .proto-thread-toggle { width: 44px; height: 44px; justify-content: center; padding: 0;
  border: 1px solid var(--line); border-radius: 999px; background: var(--panel); box-shadow: 0 6px 18px var(--shadow); }
#item-page[data-proto="B2"] .proto-float .proto-chevron { display: none; }
/* B3 — no rail and no floating button: the toggle sits in the pinned item bar, beside the tabs. */
#item-page[data-proto="B3"][data-proto-collapsed] .proto-dock { display: none; }
#item-page[data-proto="B3"] .item-bar .proto-thread-toggle { position: absolute; right: var(--space-6); bottom: var(--space-4); }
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
`;
