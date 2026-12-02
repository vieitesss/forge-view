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
/** The chord that folds the panel from anywhere, a text field included: ⌘⇧K, or Ctrl+Shift+K. */
const CHORD = "⌘⇧K";

/** What the Agent button's dot says, and the tone it wears: only a Thread that is not idle has one. */
type ThreadTone = "running" | "waiting" | "blocked";
const DOT: Record<ThreadState, { tone: ThreadTone; words: string } | null> = {
  empty: null,
  streaming: { tone: "running", words: "running" },
  answer: null,
  question: { tone: "waiting", words: "waiting for you" },
  blocked: { tone: "blocked", words: "blocked" },
  handoff: null,
  running: { tone: "running", words: "running" },
};

/** States whose composer is closed: something else owns the turn. */
const LOCKED: ReadonlySet<ThreadState> = new Set<ThreadState>(["streaming", "blocked", "running"]);

/** The states where the composer is not the owner's to type in: something else owns the turn. */
type Owned = Exclude<ThreadState, "empty" | "answer">;

const OWNED_NOTE: Record<Owned, string> = {
  streaming: "The agent is answering. Ask again when it is done.",
  question: "Answer above, or ask your own question.",
  blocked: "Auto mode refused an action. Resume the Agent Session in the terminal to take over.",
  handoff: "The Handoff is written. Continue in the terminal from here.",
  running: "Still running: leave the page and come back, the Thread is still here.",
};

/** The composer's one line: where the owner types freely, it names the commands instead. */
const composerNote = (state: ThreadState, commands: readonly string[]): string =>
  state === "empty" || state === "answer"
    ? (commands.length ? `Ask anything, or type ${commands.join(", ")}.` : "Ask anything about this Item.")
    : OWNED_NOTE[state];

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
 * The conversation. The list is always there, empty or not, because a command and the composer
 * both land their next turn in it; the empty state above it goes when one does.
 */
function transcript(view: PrototypeView, item: Item, commands: readonly string[]): SafeHtml {
  const turns = turnsFor(view.state, item);
  const empty = turns.length
    ? null
    : html`<div class="proto-empty">
  <p><b>No questions yet.</b> This Thread is about ${item.repo}#${item.number}: ask anything and it keeps the answer${commands.length ? html`, or type ${commands.join(", ")} to make it act` : null}.</p>
  <ul class="muted">
    <li>“What does this change break?”</li>
    <li>“Which checks fail, and why?”</li>
    <li>“What would you do next?”</li>
  </ul>
</div>`;
  return html`${empty}<ol class="proto-turns" data-proto-turns>${turns}</ol>`;
}

/* ---------- the verbs: one slash command each, one fake run, no routes ---------- */

/** What one verb offers: the command that sends it, and how its fake run ends. */
interface PrototypeVerb {
  /** The slash command the owner types into the composer. */
  command: string;
  label: string;
  /** What the fake run says it did — a blocked one says why it stopped. */
  says: string;
  outcome: "done" | "blocked";
  /** A done Handoff shows the document it wrote; a blocked run shows the command that resumes it. */
  path?: string;
  resume?: string;
  /** A verb the Thread must have something to work on: it waits for a message. */
  needsMessage?: boolean;
}

const VERBS: Record<PrototypeAction, PrototypeVerb> = {
  "pr-body": {
    command: "update-pr-body",
    label: "Update PR body",
    says: "Rewrote the PR body and published it to GitHub.",
    outcome: "done",
  },
  "resolve-conflicts": {
    command: "resolve-conflicts",
    label: "Resolve conflicts",
    says: "The run stopped: auto mode refused git push, so nothing left this machine.",
    outcome: "blocked",
    resume: RESUME,
  },
  implement: {
    command: "implement",
    label: "Implement",
    says: "Opened the manager in its Rex session.",
    outcome: "done",
  },
  handoff: {
    command: "handoff",
    label: "Handoff",
    says: "Handoff written with /handoff; the document is the whole handover.",
    outcome: "done",
    path: HANDOFF_DOC,
    resume: RESUME,
    needsMessage: true,
  },
};

/**
 * The verbs as data, hidden in the composer: every command the owner may type carries its own fake
 * run, so sending one fetches nothing. The confirm step the pills used to open is gone — typing the
 * command is the confirmation.
 */
const verbRack = (offered: readonly PrototypeAction[]): SafeHtml =>
  html`<div class="proto-verbs" data-proto-verbs hidden>${offered.map((id) => {
    const verb = VERBS[id];
    return html`<span data-proto-verb="${id}" data-proto-command="/${verb.command}" data-proto-label="${verb.label}" data-proto-outcome="${verb.outcome}" data-proto-says="${verb.says}"${verb.path && html` data-proto-path="${verb.path}"`}${verb.resume && html` data-proto-resume="${verb.resume}"`}${verb.needsMessage && html` data-proto-needs="message"`}></span>`;
  })}</div>`;

/** Every verb the panel carries: the ones the Item allows, and Handoff, which is the Thread's own. */
const offeredVerbs = (actions: readonly PrototypeAction[]): PrototypeAction[] => [...actions, "handoff"];

/** The commands this Thread can run now: Handoff waits until there is a message to hand over. */
const readyCommands = (view: PrototypeView, actions: readonly PrototypeAction[]): string[] =>
  offeredVerbs(actions)
    .filter((id) => !VERBS[id].needsMessage || view.state !== "empty")
    .map((id) => `/${VERBS[id].command}`);

/* ---------- the panel and the one control that opens it ---------- */

/**
 * The composer: one prompt box holding the textarea and the send button, the commands the owner may
 * type named under it. The button is a glyph — the return arrow Enter types — off while the box is
 * empty, and the box is one line tall until the text makes it grow.
 */
const RETURN_ICON = raw(
  '<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12.5 2.5v5a2 2 0 0 1-2 2H3.5M7 6.5 3.5 9.5l3.5 3"/></svg>',
);

const composer = (view: PrototypeView, offered: readonly PrototypeAction[], commands: readonly string[]): SafeHtml => {
  const locked = LOCKED.has(view.state);
  return html`<div class="proto-composer" data-proto-compose>
  ${verbRack(offered)}
  <div class="proto-prompt"><textarea class="proto-input" data-proto-input rows="1"${locked && html` disabled`} placeholder="${PLACEHOLDER[view.state]}" aria-label="Ask the Thread about this Item, or type a command"></textarea><button type="button" class="proto-send" data-proto-send aria-label="Ask (Enter)" title="Ask (Enter)" disabled>${RETURN_ICON}</button></div>
  <span class="proto-note">${composerNote(view.state, commands)}</span>
</div>`;
};

/** An Item with no Thread yet starts folded: there is nothing to open onto. */
const startsFolded = (view: PrototypeView): boolean => view.state === "empty";

/** What pressing the button does now, for its label, tooltip and assistive tech. */
const pressWords = (folded: boolean): string => (folded ? "Open" : "Collapse");

/**
 * The Agent button the title line already had, now the panel's only control: the panel's fold, and
 * the Thread's status dot while the Thread is not idle. An idle Thread wears no dot and keeps no
 * room for one. It is rendered in both places it belongs — the title line while folded, the panel's
 * header while open — so the fold alone decides where it sits. The tooltip names the chord.
 */
export const prototypeAgentButton = (view: PrototypeView): SafeHtml => {
  const dot = DOT[view.state];
  const folded = startsFolded(view);
  const words = pressWords(folded);
  return html`<button type="button" class="proto-agent-button" data-proto-toggle aria-controls="proto-thread" aria-expanded="${folded ? "false" : "true"}" aria-label="${words} the Thread" aria-keyshortcuts="Meta+Shift+K Control+Shift+K" title="${words} the Thread (${CHORD})">${AGENT_ICON}Agent${dot && html`<span class="proto-dot ${dot.tone}" role="img" aria-label="Thread ${dot.words}" title="Thread ${dot.words}"></span>`}</button>`;
};

/** The panel itself: the Agent button as its header, the conversation, the composer at its foot. The
 * status words live on the button's dot, so the open panel does not repeat them. */
const dock = (view: PrototypeView, item: Item, offered: readonly PrototypeAction[], commands: readonly string[]): SafeHtml =>
  html`<aside class="proto-dock" id="proto-thread" data-proto-thread>
  <div class="proto-head">${prototypeAgentButton(view)}</div>
  <div class="proto-body">${transcript(view, item, commands)}</div>
  ${composer(view, offered, commands)}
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
 * Thread's state, which the client reads so an Item with no Thread yet starts folded. The head and
 * the panes are the Item's column; the panel is its own column, fixed at the viewport's edge.
 */
export function prototypeItemPage(
  view: PrototypeView,
  item: Item,
  head: SafeHtml,
  panes: SafeHtml,
  actions: readonly PrototypeAction[],
): SafeHtml {
  const folded = startsFolded(view);
  return html`<div id="item-page" data-proto="agent" data-proto-state="${view.state}"${folded && html` data-proto-collapsed`}>
<style>${raw(PROTOTYPE_STYLES)}</style>
${head}
${panes}
${dock(view, item, offeredVerbs(actions), readyCommands(view, actions))}
${switcher(view)}
</div>`;
}

/* ---------- the stylesheet: tokens only, PROTOTYPE until the branch dies ---------- */

const PROTOTYPE_STYLES = `
/* PROTOTYPE (M2 Thread + Handoff). Scoped to a prototype page: no rule here applies without
   #item-page[data-proto]. Reuses the app's tokens; removed with the branch. */
/* The panel's width lives on the page, not on the panel: opening it takes that width from the
   Item's column, which is outside the Item page's own element. The column's width and the sidebar
   it sits beside live here too: the panel's header needs both to put the Agent button where the
   title line's copy sits. */
body:has(#item-page[data-proto]) { --proto-dock: 380px; --proto-shell: 1180px; --proto-sidebar: 232px; }
html[data-sidebar="collapsed"] body:has(#item-page[data-proto]) { --proto-sidebar: 58px; }
#item-page[data-proto] { padding-bottom: calc(var(--space-7) * 2); }
#item-page[data-proto] .proto-head { display: flex; align-items: center; justify-content: flex-end; padding: var(--space-1) 0 var(--space-3); border-bottom: 1px solid var(--line); }
/* The Agent button: the menu's gold word, now the panel's toggle. It never wears a box — in the
   title line it closes the row, and while the panel is open it is the panel's own header. Its
   weight and line are its own, not the title's: both copies must look alike, so neither place may
   lend it its font. */
.proto-agent-button { display: inline-flex; align-items: center; gap: var(--space-2); padding: var(--space-1) 0; border: 0; background: none;
  color: var(--agent); font: inherit; font-size: 12px; font-weight: 700; line-height: 1.3; cursor: pointer; }
.proto-agent-button svg { width: 16px; height: 16px; flex: none; fill: currentColor; }
.proto-agent-button:hover { text-decoration: underline; }
/* Open, the button is the panel's header: the title line's copy makes way for it. */
#item-page[data-proto]:not([data-proto-collapsed]) .item-agents .proto-agent-button { display: none; }
/* The composer's buttons: Copy and one AskUserQuestion option; the send button is the box's own. */
.proto-copy, .proto-option { font: inherit; font-size: 12px; color: var(--text);
  background: none; border: 1px solid var(--line); border-radius: 6px; padding: var(--space-1) var(--space-3); cursor: pointer; }
.proto-copy:hover, .proto-option:hover { background: var(--hover); }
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
/* The composer: one prompt box with the textarea and the send button inside it, the note under it. */
.proto-composer { border-top: 1px solid var(--line); padding-top: var(--space-3); }
.proto-prompt { display: flex; align-items: flex-end; gap: var(--space-2);
  padding: var(--space-2) var(--space-2) var(--space-2) var(--space-3);
  border: 1px solid var(--line); border-radius: 6px; background: var(--panel); }
/* The textarea carries no frame of its own: the box is the frame. It starts at one line, grows with
   its text, and stops at eight lines, where it scrolls inside instead of pushing the panel. Half a
   line of padding above and below keeps a single line and the send button the same height, so both
   sit on the box's middle; a taller box keeps both on its last line. */
.proto-input { display: block; flex: 1 1 auto; min-width: 0; width: 100%; margin: 0; padding: 2.5px 0;
  resize: none; border: 0; background: none; color: var(--text); font: 14px/1.5 var(--sans);
  min-height: 1.5em; max-height: 12em; overflow-y: auto; }
.proto-input:disabled { color: var(--muted); }
/* The box is the only frame, focus included: the ring is its own border, never a second rectangle
   drawn inside it. The line darkens without turning into the near-white --focus, which around a
   box this wide reads as a second, heavier frame. */
.proto-input:focus { outline: none; }
.proto-prompt:focus-within { border-color: var(--muted); }
/* The send button: one glyph at the box's bottom-right, off while there is nothing to send. */
.proto-send { flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 26px; height: 26px; padding: 0; border: 0; border-radius: 6px; cursor: pointer;
  background: color-mix(in srgb, var(--text) 10%, transparent); color: var(--text); }
.proto-send svg { width: 16px; height: 16px; }
.proto-send:hover { background: var(--hover); }
.proto-send[disabled] { color: var(--muted); background: none; cursor: default; }
.proto-composer .proto-note { display: block; margin-top: var(--space-2); }
/* The Item keeps its column on the page; open, that column gives the panel the width it takes, and
   folded it has today's width back. */
body:has(#item-page[data-proto]) main.shell { max-width: var(--proto-shell); }
body:has(#item-page[data-proto]:not([data-proto-collapsed])) main.shell { margin-right: var(--proto-dock); }
/* The panel is a column of its own at the page's right edge: its top is the top of the viewport,
   beside the Item's header rather than below it, and it is exactly as tall as the viewport, so the
   composer and its button at its foot are always on screen. Nothing measured stands between the
   two: the header's height, pinned or not, never enters this height. */
.proto-dock { position: fixed; top: 0; right: 0; z-index: 30; width: var(--proto-dock);
  height: 100vh; height: 100dvh; display: flex; flex-direction: column;
  padding: var(--space-3) var(--space-4) var(--space-4);
  background: var(--panel); border-left: 1px solid var(--line); }
/* The conversation is the one thing that scrolls: the panel itself never moves and its head stays
   at its top, with the composer put at its foot. */
.proto-dock .proto-head { flex: none; }
/* Open, the Agent button holds the very place it had on the title line — same right edge, same top
   — so folding the panel around it never moves it. The panel is anchored to the viewport and the
   title row is not: the row sits the page's 12px gutter inside the column, and the column is
   centred once the screen is wider than the sidebar and the 1180px column together. */
#item-page[data-proto] .proto-dock .proto-head { padding: var(--space-4) calc(var(--space-4) + max(0px, (100vw - var(--proto-sidebar) - var(--proto-shell)) / 2)) var(--space-1) 0; }
.proto-dock .proto-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
.proto-dock .proto-composer { flex: none; }
/* Folded, the panel is gone: the Agent button is the only trace of it on the page. */
#item-page[data-proto-collapsed] .proto-dock { display: none; }
/* The status dot: only a Thread that is not idle wears one — animated while it runs, accent when
   it waits on the owner, red when blocked. */
.proto-dot { width: 8px; height: 8px; flex: none; border-radius: 50%; }
.proto-dot.running { background: var(--warn); animation: copilot-pending 1.6s ease-in-out infinite; }
.proto-dot.waiting { background: var(--agent); }
.proto-dot.blocked { background: var(--closing); }
@media (prefers-reduced-motion: reduce) { .proto-dot.running { animation: none; } }
/* The switcher: fixed, high-contrast, obviously not part of the design being judged. Open, it sits
   over the Item's column instead of the page's middle, so it never covers the composer. */
.proto-switcher { position: fixed; z-index: 60; left: 50%; bottom: var(--space-5); transform: translateX(-50%);
  display: flex; align-items: center; gap: var(--space-3); padding: var(--space-2) var(--space-3);
  background: var(--text); color: var(--bg); border-radius: 999px; box-shadow: 0 10px 28px var(--shadow); font-size: 12px; }
.proto-switcher select, .proto-switcher .proto-label { color: inherit; }
.proto-switcher .proto-label { white-space: nowrap; }
#item-page[data-proto]:not([data-proto-collapsed]) .proto-switcher { left: calc((100vw - var(--proto-dock)) / 2); }
.proto-switcher .proto-state { display: inline-flex; align-items: center; gap: var(--space-2); opacity: .85; }
.proto-switcher select { background: none; border: 1px solid currentColor; border-radius: 6px; font: inherit; padding: 0 var(--space-1); }
`;
