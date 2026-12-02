// PROTOTYPE (M2 Thread + Handoff): throwaway UI, on the branch `m2-prototype`, never merged.
// It exists to answer one question: what should a Thread look like on the Item page?
//
// B won: the Thread is a panel docked beside the Item. This round reuses the "✦ Agent" button the
// title line already has as the panel's only toggle, gated by `?variant=agent` (see
// `prototypeView`). With no variant the Item page is today's page, byte for byte.
// Every Thread here is fake data in this file: nothing starts an Agent Session, nothing is posted,
// and nothing is stored. The browser half is `client/prototype-m2.ts`.

import type { Item } from "../github/index.ts";
import { html, raw, type Child, type SafeHtml } from "./html.ts";
import { AGENT_ICON } from "./icons.ts";

/** The fake Thread situations the panel must be judged in. */
export type ThreadState = "empty" | "streaming" | "answer" | "question" | "blocked" | "handoff" | "running";
/** What a prototype URL asks for: the one variant, one fake state. */
export interface PrototypeView {
  state: ThreadState;
}
/** One verb the panel offers, in the order it is listed. */
export type PrototypeAction = "pr-body" | "resolve-conflicts" | "implement" | "handoff";

const STATES: readonly ThreadState[] = ["empty", "streaming", "answer", "question", "blocked", "handoff", "running"];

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

/** What the panel's own status line says, and what the Agent button's dot says while it is closed. */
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

/** `?variant=agent` and `?state=`, or null when the URL asks for no prototype (today's page). */
export function prototypeView(params: URLSearchParams): PrototypeView | null {
  if (params.get("variant") !== "agent") return null;
  const state = STATES.find((one) => one === params.get("state")) ?? "empty";
  return { state };
}

/* ---------- the fake Thread ---------- */

const who = (label: Child, at: string, extra: Child = null): SafeHtml =>
  html`<div class="proto-who">${label} <span class="muted">${at}</span>${extra}</div>`;

/** The owner's question: its own tinted block, so it never reads as the agent's prose. */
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

/** The transcript for one fake state: the same turns whatever chrome is around it. */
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

/**
 * The conversation. The list is always there, empty or not, because a quick action and the
 * composer both land their next turn in it; the empty state above it goes when one does.
 */
function transcript(view: PrototypeView, item: Item): SafeHtml {
  const turns = turnsFor(view.state, item);
  const empty = turns.length
    ? null
    : html`<div class="proto-empty">
  <p><b>No questions yet.</b> This Thread is about ${item.repo}#${item.number}: ask anything and it keeps the answer.</p>
  <ul class="muted">
    <li>“What does this change break?”</li>
    <li>“Which checks fail, and why?”</li>
    <li>“What would you do next?”</li>
  </ul>
</div>`;
  return html`${empty}<ol class="proto-turns" data-proto-turns>${turns}</ol>`;
}

/* ---------- the quick actions: one fake run each, no routes ---------- */

/** What one verb offers: its words, what its confirm step promises, and how its fake run ends. */
interface PrototypeVerb {
  label: string;
  /** What the run will do, said before anything starts. */
  confirm: SafeHtml;
  /** What the fake run says it did — a blocked one says why it stopped. */
  says: string;
  outcome: "done" | "blocked";
  /** A done Handoff shows the document it wrote; a blocked run shows the command that resumes it. */
  path?: string;
  resume?: string;
}

const VERBS: Record<PrototypeAction, PrototypeVerb> = {
  "pr-body": {
    label: "Update PR body",
    confirm: html`Rewrites this PR's body with <code>/visual-pr</code> and publishes it to GitHub.`,
    says: "Rewrote the PR body and published it to GitHub.",
    outcome: "done",
  },
  "resolve-conflicts": {
    label: "Resolve conflicts",
    confirm: html`Merges the base branch into the head, resolves the conflicts, runs the repo's checks and pushes the head.`,
    says: "The run stopped: auto mode refused git push, so nothing left this machine.",
    outcome: "blocked",
    resume: RESUME,
  },
  implement: {
    label: "Implement",
    confirm: html`Opens <code>claude</code> as the manager in a Rex session and leaves the work there.`,
    says: "Opened the manager in its Rex session.",
    outcome: "done",
  },
  handoff: {
    label: "Handoff",
    confirm: html`Writes a <code>/handoff</code> document for this Thread and shows its path. It opens nothing.`,
    says: "Handoff written with /handoff; the document is the whole handover.",
    outcome: "done",
    path: HANDOFF_DOC,
    resume: RESUME,
  },
};

/**
 * One action as a confirm step: the words first, then the verb that runs it. The fake run
 * carries its own ending in its dataset, so the browser never fetches anything to show it.
 */
const actionStep = (id: PrototypeAction): SafeHtml => {
  const verb = VERBS[id];
  return html`<details class="proto-act" data-proto-act="${id}"><summary>${verb.label}</summary><div class="proto-confirm">
  <p>${verb.confirm}</p>
  <button class="proto-run" type="button" data-proto-run="${id}" data-proto-label="${verb.label}" data-proto-outcome="${verb.outcome}" data-proto-says="${verb.says}"${verb.path && html` data-proto-path="${verb.path}"`}${verb.resume && html` data-proto-resume="${verb.resume}"`}>Run</button>
  <button class="proto-cancel" type="button" data-proto-cancel>Cancel</button><span class="proto-note" role="status"></span>
</div></details>`;
};

/**
 * The strip under the panel's header. Handoff is always offered once the Thread has something to
 * hand over; the rest are the ones the Item's own rules allowed (`prototypeActions` in item.ts).
 */
const actionStrip = (view: PrototypeView, actions: readonly PrototypeAction[]): SafeHtml | null => {
  const offered: PrototypeAction[] = view.state === "empty" ? [...actions] : [...actions, "handoff"];
  return offered.length ? html`<div class="proto-actions" data-proto-actions>${offered.map(actionStep)}</div>` : null;
};

/* ---------- the panel and the one control that opens it ---------- */

const composer = (view: PrototypeView): SafeHtml => {
  const locked = LOCKED.has(view.state);
  return html`<div class="proto-composer" data-proto-compose>
  <textarea class="proto-input" data-proto-input rows="2"${locked && html` disabled`} placeholder="${PLACEHOLDER[view.state]}" aria-label="Ask the Thread about this Item"></textarea>
  <div class="proto-composer-row"><span class="proto-note">${COMPOSER_NOTE[view.state]}</span><span class="proto-spacer"></span><button type="button" class="proto-send" data-proto-send${locked && html` disabled`}>Ask</button></div>
</div>`;
};

/** An Item with no Thread yet starts folded: there is nothing to open onto. */
const startsFolded = (view: PrototypeView): boolean => view.state === "empty";

/** What pressing the button does now, for its label, tooltip and assistive tech. */
const pressWords = (folded: boolean): string => (folded ? "Open" : "Collapse");

/**
 * The Agent button the title line already had, now the panel's only toggle: the panel's fold and
 * the Thread's status dot, pressed while the panel is open. The tooltip names the keystroke.
 */
export const prototypeAgentButton = (view: PrototypeView): SafeHtml => {
  const status = STATUS[view.state];
  const folded = startsFolded(view);
  const words = pressWords(folded);
  return html`<button type="button" class="proto-agent-button" data-proto-toggle aria-controls="proto-thread" aria-expanded="${folded ? "false" : "true"}" aria-label="${words} the Thread" title="${words} the Thread (\\)">${AGENT_ICON}Agent<span class="proto-dot ${status.tone}" role="img" aria-label="Thread ${status.words}" title="Thread ${status.words}"></span></button>`;
};

/** The panel itself: its title, the quick actions, the conversation, the composer. The status
 * words live on the Agent button's dot, so the open panel does not repeat them. */
const dock = (view: PrototypeView, item: Item, actions: readonly PrototypeAction[]): SafeHtml =>
  html`<aside class="proto-dock" id="proto-thread" data-proto-thread>
  <div class="proto-head"><h2>Thread</h2></div>
  ${actionStrip(view, actions)}
  <div class="proto-body">${transcript(view, item)}</div>
  ${composer(view)}
</aside>`;

/* ---------- the switcher: the fake state, and nothing else ---------- */

const switcher = (view: PrototypeView): SafeHtml =>
  html`<div class="proto-switcher" data-proto-switcher role="group" aria-label="Thread prototype: fake state">
  <span class="proto-label"><b>agent</b> the Agent button opens the panel</span>
  <label class="proto-state">state
    <select data-proto-state>${STATES.map((state) => html`<option value="?variant=agent&state=${state}"${state === view.state && html` selected`}>${STATE_NAMES[state]}</option>`)}</select>
  </label>
</div>`;

/* ---------- the page the variant wraps the Item in ---------- */

/**
 * The Item page with the prototype around it, or without any when the URL names none. Everything
 * it adds lives inside `#item-page`, because that is the element the streamed Item replaces:
 * chrome outside it would be orphaned by the second render. `data-proto-state` is the fake
 * Thread's state, which the client reads so an Item with no Thread yet starts folded.
 */
export function prototypeItemPage(
  view: PrototypeView,
  item: Item,
  content: SafeHtml,
  actions: readonly PrototypeAction[],
): SafeHtml {
  const folded = startsFolded(view);
  return html`<div id="item-page" data-proto="agent" data-proto-state="${view.state}"${folded && html` data-proto-collapsed`}>
<style>${raw(PROTOTYPE_STYLES)}</style>
<div class="proto-main">${content}</div>
${dock(view, item, actions)}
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
/* The Agent button: the menu's gold word, now a toggle. Pressed while the panel is open. */
.proto-agent-button { display: inline-flex; align-items: center; gap: var(--space-2); padding: var(--space-1) var(--space-3);
  border: 1px solid transparent; border-radius: 6px; background: none; color: var(--agent); font: inherit; font-size: 12px; cursor: pointer; }
.proto-agent-button svg { width: 16px; height: 16px; flex: none; fill: currentColor; }
.proto-agent-button:hover { background: var(--hover); }
.proto-agent-button[aria-expanded="true"] { background: var(--panel); border-color: var(--line); }
/* The quick actions: pills that open their confirm step under the strip, never a popover that
   leaves the panel. */
.proto-actions { display: flex; flex-wrap: wrap; align-items: flex-start; gap: var(--space-2); padding: var(--space-3) 0; border-bottom: 1px solid var(--line); }
.proto-act > summary { padding: var(--space-1) var(--space-3); border: 1px solid var(--line); border-radius: 999px;
  font-size: 12px; cursor: pointer; list-style: none; }
.proto-act > summary::-webkit-details-marker { display: none; }
.proto-act > summary:hover { background: var(--hover); }
.proto-act[open] { flex: 1 0 100%; }
.proto-act[open] > summary { background: var(--hover); }
.proto-confirm { margin-top: var(--space-2); padding: var(--space-3); border: 1px solid var(--line); border-radius: 8px; background: var(--bg); }
.proto-confirm p { margin: 0 0 var(--space-3); font-size: 12px; }
.proto-run, .proto-cancel, .proto-send, .proto-copy, .proto-option { font: inherit; font-size: 12px; color: var(--text);
  background: none; border: 1px solid var(--line); border-radius: 6px; padding: var(--space-1) var(--space-3); cursor: pointer; }
.proto-run:hover, .proto-cancel:hover, .proto-send:hover, .proto-copy:hover, .proto-option:hover { background: var(--hover); }
.proto-send[disabled] { color: var(--muted); cursor: default; background: none; }
.proto-send { border-color: var(--focus); }
/* The turns: the owner's question in its own tinted block, the agent's answer as open prose. */
.proto-turns { list-style: none; margin: 0; padding: var(--space-5) 0; display: flex; flex-direction: column; gap: var(--space-6); }
.proto-turn { margin: 0; }
.proto-who { display: flex; gap: var(--space-2); align-items: baseline; font-size: 12px; font-weight: 500; margin-bottom: var(--space-2); }
.proto-owner .proto-bubble { background: var(--bg); background: color-mix(in srgb, var(--agent) 12%, var(--bg));
  border: 1px solid color-mix(in srgb, var(--agent) 35%, var(--line)); border-radius: 10px; padding: var(--space-4); }
.proto-agent .proto-bubble { padding: 0; font-size: 16px; line-height: 1.5; }
.proto-live { font-size: 12px; color: var(--warn); font-weight: 400; }
.proto-caret { display: inline-block; width: 2px; height: 1em; margin-left: 1px; vertical-align: text-bottom; background: var(--text); animation: proto-caret 1s steps(1) infinite; }
@keyframes proto-caret { 50% { opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .proto-caret { animation: none; } }
.proto-pulse { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--warn); margin-right: var(--space-2); animation: copilot-pending 1.6s ease-in-out infinite; }
/* A quick action's fake run: one line in the conversation that starts running and ends. */
.proto-run-line { margin: 0; font-size: 14px; }
.proto-run-line.running { color: var(--warn); }
.proto-run-line.blocked { color: var(--closing); }
.proto-run-line.done { color: var(--ok); }
.proto-empty { padding: var(--space-6) 0 0; }
.proto-empty p { margin: 0 0 var(--space-3); }
.proto-empty ul { margin: 0; padding-left: var(--space-6); }
.proto-options { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-2); }
.proto-option { text-align: left; font-size: 13px; }
.proto-option.chosen { border-color: var(--focus); background: var(--panel-2); }
.proto-note { font-size: 12px; color: var(--muted); margin: 0; }
.proto-denials { margin: 0 0 var(--space-5); padding-left: var(--space-6); }
.proto-denials code { color: var(--closing); }
.proto-command { display: flex; align-items: center; gap: var(--space-3); flex-wrap: wrap; margin: var(--space-2) 0 var(--space-3); }
.proto-command code { user-select: all; }
.proto-handoff { border: 1px solid var(--ok); border-radius: 8px; padding: var(--space-4); }
.proto-handoff p { margin: 0 0 var(--space-3); }
.proto-path { margin: 0 0 var(--space-2); }
.proto-path code { font-size: 13px; }
/* The composer: one box, the note under it, the verb at its right. */
.proto-composer { border-top: 1px solid var(--line); padding-top: var(--space-3); }
.proto-input { display: block; width: 100%; resize: vertical; padding: var(--space-3); border: 1px solid var(--line); border-radius: 8px;
  background: var(--bg); color: var(--text); font: 14px/1.5 var(--sans); }
.proto-input:disabled { color: var(--muted); background: var(--panel); }
.proto-composer-row { display: flex; align-items: center; gap: var(--space-3); margin-top: var(--space-2); }
/* The Item stays in its column, the Thread docks beside it, and folding it away gives the Item
   the width it frees. */
body:has(#item-page[data-proto]) main.shell { max-width: 1180px; }
#item-page[data-proto] { display: flex; align-items: flex-start; gap: var(--space-6); }
#item-page[data-proto] > .proto-main { flex: 1 1 auto; min-width: 0; }
.proto-dock { flex: 0 0 var(--proto-dock); position: sticky; top: var(--space-5); max-height: calc(100vh - var(--space-7));
  display: flex; flex-direction: column; padding: var(--space-3) var(--space-4); background: var(--panel); border: 1px solid var(--line); border-radius: 10px; }
/* The conversation is the one thing that scrolls: the Item beside it never moves, and the
   composer stays put under it. */
.proto-dock .proto-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
/* Folded, the panel is gone: the Agent button is the only trace of it on the page. */
#item-page[data-proto-collapsed] .proto-dock { display: none; }
/* The status dot: hollow before there is a Thread, animated while one runs, accent when it waits
   on the owner, red when blocked, green when done. */
.proto-dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--line); }
.proto-dot.none { background: transparent; border: 1px solid var(--line); }
.proto-dot.running { background: var(--warn); animation: copilot-pending 1.6s ease-in-out infinite; }
.proto-dot.waiting { background: var(--agent); }
.proto-dot.blocked { background: var(--closing); }
.proto-dot.done { background: var(--ok); }
@media (prefers-reduced-motion: reduce) { .proto-dot.running { animation: none; } }
/* The switcher: fixed, high-contrast, obviously not part of the design being judged. */
.proto-switcher { position: fixed; z-index: 60; left: 50%; bottom: var(--space-5); transform: translateX(-50%);
  display: flex; align-items: center; gap: var(--space-3); padding: var(--space-2) var(--space-3);
  background: var(--text); color: var(--bg); border-radius: 999px; box-shadow: 0 10px 28px var(--shadow); font-size: 12px; }
.proto-switcher select, .proto-switcher .proto-label { color: inherit; }
.proto-switcher .proto-label { white-space: nowrap; }
.proto-switcher .proto-state { display: inline-flex; align-items: center; gap: var(--space-2); opacity: .85; }
.proto-switcher select { background: none; border: 1px solid currentColor; border-radius: 6px; font: inherit; padding: 0 var(--space-1); }
`;
