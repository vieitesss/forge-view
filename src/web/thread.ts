// The Thread panel: an Item's one Thread, docked at the page's right edge and opened from the one
// control that is also its header — the ✦ Agent button. Pure HTML from a Thread record
// (agent/threads.ts); the browser half in client/thread.ts folds it, sends, answers and follows a
// run. Nothing here starts an Agent Session: only the composer's POST does.

import type { AgentQuestion, DeniedAction, Thread, ThreadMessage, ThreadState } from "../agent/index.ts";
import { html, type SafeHtml } from "./html.ts";
import { AGENT_ICON } from "./icons.ts";
import { renderMarkdown } from "./markdown.ts";

/** The chord that folds the panel from anywhere, a text field included: ⌘⇧K, or Ctrl+Shift+K. */
const CHORD = "⌘⇧K";

/** An Item with no message yet starts folded: there is nothing to open onto. */
export const threadStartsFolded = (thread: Thread): boolean => thread.messages.length === 0;

/** Where the Thread's routes live, as the panel's data attributes carry them. */
const threadPath = (repo: string, number: number): string => `/api/thread/${repo}/${number}`;

/** What the button's dot says while the Thread is not idle, and the tone it wears: idle has none. */
const DOT: Record<ThreadState, { tone: string; words: string } | null> = {
  idle: null,
  running: { tone: "running", words: "running" },
  waiting: { tone: "waiting", words: "waiting for you" },
  failed: { tone: "failed", words: "failed" },
};

/**
 * The Agent button: the panel's only control and the Thread's status. It is rendered in both
 * places it belongs — the title line while folded, the panel's header while open — so the fold
 * alone decides where it sits, and it never wears a box. Its tooltip names the chord.
 */
export const threadButton = (thread: Thread): SafeHtml => {
  const folded = threadStartsFolded(thread);
  const dot = DOT[thread.state];
  const words = folded ? "Open" : "Collapse";
  return html`<button type="button" class="thread-agent-button" data-thread-toggle aria-controls="thread-panel" aria-expanded="${folded ? "false" : "true"}" aria-label="${words} the Thread" aria-keyshortcuts="Meta+Shift+K Control+Shift+K" title="${words} the Thread (${CHORD})">${AGENT_ICON}Agent${dot && html`<span class="thread-dot ${dot.tone}" role="img" aria-label="Thread ${dot.words}" title="Thread ${dot.words}"></span>`}</button>`;
};

/** A message's time of day, as the server's clock wrote it. */
const atOf = (at: number): string => new Date(at).toTimeString().slice(0, 5);

const who = (label: string, at: string): SafeHtml =>
  html`<div class="thread-who">${label} <span class="muted">${at}</span></div>`;

/** One thing said: the owner's own words tinted, the agent's an open Markdown reply. */
const turn = (message: ThreadMessage): SafeHtml =>
  message.from === "owner"
    ? html`<li class="thread-turn thread-owner">${who("You", atOf(message.at))}<div class="thread-bubble">${message.text}</div></li>`
    : html`<li class="thread-turn thread-agent">${who("Agent", atOf(message.at))}<div class="thread-bubble md">${renderMarkdown(message.text)}</div></li>`;

/** One refused action, after the fact: the tool, why it was refused, and never an approval. */
export function denialLine(denial: DeniedAction): SafeHtml {
  // A denial the run only listed carries no message: the call it refused is then the line.
  const said = denial.message ?? Object.values(denial.input).find((value) => typeof value === "string");
  return html`<li><code>${denial.tool}</code>${said ? html` ${String(said).slice(0, 120)}` : null}</li>`;
}

/** The question the run waits on: its options are answered here, and one click sends the answer. */
const questionBlock = (questions: AgentQuestion[]): SafeHtml =>
  html`${questions.map(
    (one) => html`<div class="thread-question">${one.header && html`<p class="thread-ask-header">${one.header}</p>`}<p>${one.question}</p><div class="thread-options">${one.options.map(
      (option) => html`<button type="button" class="thread-option" data-thread-answer="${one.question}" data-thread-label="${option.label}"><span>${option.label}</span>${option.description && html`<span class="thread-option-note">${option.description}</span>`}</button>`,
    )}</div></div>`,
  )}`;

/**
 * What a Thread leaves behind: the error of a run that stopped, the actions it was refused — reported
 * here after the fact, because the site cannot approve one — and the command that takes the Agent
 * Session over in the terminal, shown whenever there is a session to resume.
 */
function report(thread: Thread): SafeHtml | null {
  const failed = thread.state === "failed";
  const resume = thread.sessionId && `claude --resume ${thread.sessionId}`;
  if (!failed && thread.denials.length === 0 && !resume) return null;
  return html`<div class="thread-report">
  ${failed && thread.error && html`<p class="thread-error">${thread.error}</p>`}
  ${thread.denials.length > 0 && html`<p class="muted">Blocked, reported after the fact: the site cannot approve an action. Resume the Agent Session in the terminal to take over.</p>
  <ul class="thread-denials">${thread.denials.map(denialLine)}</ul>`}
  ${resume && html`<div class="thread-command"><code>${resume}</code><button type="button" class="thread-copy" data-thread-copy="${resume}">Copy</button></div>`}
</div>`;
}

/** The first question the panel asks: what it is about, and the commands the Item offers. */
const emptyThread = (repo: string, number: number, commands: readonly string[]): SafeHtml =>
  html`<div class="thread-empty">
  <p>Thread about ${repo}#${number}.</p>
  ${commands.length
    ? html`<p>Ask anything or use a command:</p><ul>${commands.map((command) => html`<li><code>${command}</code></li>`)}</ul>`
    : html`<p>Ask anything about this Item.</p>`}
</div>`;

/** The composer's one line: what the owner can do now, or why they cannot type. */
function composerNote(thread: Thread, commands: readonly string[]): string {
  switch (thread.state) {
    case "running":
      return "The agent is answering. Ask again when it is done.";
    case "waiting":
      return "Answer the question above.";
    case "failed":
      return "The run stopped. Ask again, or resume the Agent Session in the terminal.";
    default:
      return commands.length ? `Ask anything, or type ${commands.join(", ")}.` : "Ask anything about this Item.";
  }
}

const PLACEHOLDER: Record<ThreadState, string> = {
  idle: "Ask what this Item leaves unclear…",
  running: "The agent is answering…",
  waiting: "Answer the agent's question…",
  failed: "Ask again, or resume in the terminal",
};

/**
 * The composer: one prompt box holding the textarea and the send button, the note under it naming
 * what the Item offers. The box is one line tall until the text makes it grow, and the button is
 * off while there is nothing to send. While the run owns the turn, the box is closed.
 */
const composer = (thread: Thread, commands: readonly string[]): SafeHtml => {
  const locked = thread.state === "running" || thread.state === "waiting";
  return html`<div class="thread-composer">
  <div class="thread-prompt"><textarea class="thread-input" data-thread-input rows="1"${locked && " disabled"} placeholder="${PLACEHOLDER[thread.state]}" aria-label="Ask the Thread about this Item"></textarea><button type="button" class="thread-send" data-thread-send aria-label="Ask (Enter)" title="Ask (Enter)" disabled><svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12.5 2.5v5a2 2 0 0 1-2 2H3.5M7 6.5 3.5 9.5l3.5 3"/></svg></button></div>
  <span class="thread-note" role="status">${composerNote(thread, commands)}</span>
</div>`;
};

export interface ThreadPanelInput {
  repo: string;
  number: number;
  thread: Thread;
  /** The Agent menu and its chips: the Agent Sessions this Item may start, above the conversation. */
  actions: SafeHtml | null;
  /** Every slash command the Item offers now, in the order the panel lists them. */
  commands: readonly string[];
}

/**
 * The panel: the Agent button as its header, the Agent menu and its chips, the conversation — the
 * one thing here that scrolls — and the composer at its foot. The status words live on the
 * button's dot, so the open panel does not repeat them.
 */
export function threadPanel({ repo, number, thread, actions, commands }: ThreadPanelInput): SafeHtml {
  const empty = thread.messages.length === 0;
  return html`<aside class="thread-panel" id="thread-panel" aria-label="Thread about ${repo}#${number}" data-thread="${`${repo}#${number}`}" data-thread-poll="${threadPath(repo, number)}" data-thread-state="${thread.state}" data-thread-start="${threadStartsFolded(thread) ? "folded" : "open"}">
  <div class="thread-head">${threadButton(thread)}</div>
  ${actions && html`<div class="thread-actions">${actions}</div>`}
  <div class="thread-body">${empty ? emptyThread(repo, number, commands) : html`<ol class="thread-turns">${thread.messages.map(turn)}</ol>`}${thread.question && questionBlock(thread.question)}${report(thread)}</div>
  ${composer(thread, commands)}
</aside>`;
}
