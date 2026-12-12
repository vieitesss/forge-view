// The Agent Panel: an Item's one Thread, docked at the page's right edge and opened from the one
// control that is also its header — the ✦ Agent button. Pure HTML from a Thread record
// (agent/threads.ts) and the Item's Agent Sessions (agent/sessions.ts); the browser half in
// client/thread.ts folds it, sends, answers and follows a run. Nothing here starts a run: only the
// composer's POST does, from a slash command the panel carries as data.

import type {
  ActivityEdit,
  ActivityEntry,
  ActivityTool,
  AgentQuestion,
  AgentSession,
  AgentSessionKind,
  Thread,
  ThreadHandoff,
  ThreadMessage,
  ThreadState,
} from "../agent/index.ts";
import type { Row } from "../diff.ts";
import { stackedHtml } from "./diff.ts";
import { html, type SafeHtml } from "./html.ts";
import { AGENT_ICON } from "./icons.ts";
import { renderMarkdown } from "./markdown.ts";

/** The chord that folds the panel from anywhere, a text field included: ⌘⇧K, or Ctrl+Shift+K. */
const CHORD = "⌘⇧K";

/** An Item with nothing to read yet starts folded: there is nothing to open onto. */
export const threadStartsFolded = (thread: Thread, sessions: readonly AgentSession[] = []): boolean =>
  thread.messages.length === 0 && sessions.length === 0;

/** Where the Thread's routes live, as the panel's data attributes carry them. */
const threadPath = (repo: string, number: number): string => `/api/thread/${repo}/${number}`;

/** Where the panel and the Agent button are read again from: the page swaps these two only. */
export const agentPanelPath = (repo: string, number: number): string => `/api/agent-panel/${repo}/${number}`;

/** Where a Handoff turn starts: a route of its own, under the Thread it continues. */
export const handoffPath = (repo: string, number: number): string => `${threadPath(repo, number)}/handoff`;

/** The Thread's own verb: it hands the conversation over, and it is not one of the Item's runs. */
export const HANDOFF_COMMAND = "/handoff";

/** Where the Thread's record is dropped: an Item's Thread goes, and its next message starts empty. */
export const newPath = (repo: string, number: number): string => `${threadPath(repo, number)}/new`;

/** The Thread's other own verb: it drops the conversation, and Claude Code's own session stays. */
export const NEW_COMMAND = "/new";

/**
 * Whether this Thread offers `/new`: it has something to drop, and no turn is using it. The route
 * refuses those same cases with a 409, so a page rendered mid-turn is still honest.
 */
export const offersNew = (thread: Thread): boolean =>
  thread.messages.length > 0 && thread.state !== "running" && thread.state !== "waiting";

/**
 * Whether this Thread offers Handoff: it has a session to continue, and no turn is using it. The
 * route refuses those same cases with a 409, so a page rendered mid-turn is still honest.
 */
export const offersHandoff = (thread: Thread): boolean =>
  thread.sessionId !== null && thread.state !== "running" && thread.state !== "waiting";

/** Where an Item's run of one kind is started, followed and dismissed. */
export const agentPath = (repo: string, number: number, kind: AgentSessionKind): string =>
  `/api/agent/${kind}/${repo}/${number}`;

/**
 * The slash command each kind of Agent Session's run is: what the owner types into the composer,
 * and what the conversation says they sent.
 */
export const AGENT_COMMANDS: Record<AgentSessionKind, string> = {
  "pr-body": "/update-pr-body",
  "resolve-conflicts": "/resolve-conflicts",
};

/**
 * One slash command the composer carries: its name, the route sending it POSTs to, and where a
 * command that leaves the page opens.
 */
export interface ThreadCommand {
  /** The word the owner types, with its slash: the whole message, and nothing after it. */
  command: string;
  /** The route the composer POSTs to, which the panel carries as data and never builds. */
  path: string;
  /**
   * Where a command that opens a terminal opens. Its route answers the session's label and the
   * panel says both in place; a command without one runs here, and the page follows its turn.
   */
  opens?: string;
}

/** What the button's dot says while the Thread is not idle, and the tone it wears: idle has none. */
const DOT: Record<ThreadState, { tone: string; words: string } | null> = {
  idle: null,
  running: { tone: "running", words: "Thread running" },
  waiting: { tone: "waiting", words: "Thread waiting for you" },
  failed: { tone: "failed", words: "Thread failed" },
};

/**
 * The dot the Agent button wears: the Thread's own state, or else the News an Agent Session has
 * left. A run going is the live fact, so it is what the dot says while any is; a failed one outlives
 * its run until the owner dismisses it, so it is said only once nothing is going.
 */
function dotOf(thread: Thread, sessions: readonly AgentSession[]): { tone: string; words: string } | null {
  if (thread.state !== "idle") return DOT[thread.state];
  if (sessions.some((session) => session.state === "running")) return { tone: "running", words: "Agent Session running" };
  if (sessions.some((session) => session.state === "failed")) return { tone: "failed", words: "Agent Session failed" };
  return null;
}

/**
 * The Agent button: the panel's only control and the Thread's status. It is rendered in both
 * places it belongs — the title line while folded, the panel's header while open — so the fold
 * alone decides where it sits, and it never wears a box. Its tooltip names the chord.
 */
export const threadButton = (thread: Thread, sessions: readonly AgentSession[] = []): SafeHtml => {
  const folded = threadStartsFolded(thread, sessions);
  const dot = dotOf(thread, sessions);
  const words = folded ? "Open" : "Collapse";
  return html`<button type="button" class="thread-agent-button" data-thread-toggle aria-controls="agent-panel" aria-expanded="${folded ? "false" : "true"}" aria-label="${words} the Thread" aria-keyshortcuts="Meta+Shift+K Control+Shift+K" title="${words} the Thread (${CHORD})">${AGENT_ICON}Agent${dot && html`<span class="thread-dot ${dot.tone}" role="img" aria-label="${dot.words}" title="${dot.words}"></span>`}</button>`;
};

/**
 * The Thread's resume command, at the header's right end: the one place it shows, however many
 * turns, runs and Handoffs the conversation holds. A Thread with no session has none to resume.
 */
const sessionButton = (thread: Thread): SafeHtml | null => {
  if (thread.sessionId === null) return null;
  const command = `claude --resume ${thread.sessionId}`;
  return html`<button type="button" class="thread-copy" data-thread-copy="${command}" title="${command}">Copy session</button>`;
};

/** A message's time of day, as the server's own clock reads it: the local zone, 24-hour. */
const atFmt = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

const who = (label: string, at: number): SafeHtml =>
  html`<div class="thread-who">${label} <span class="muted"><time datetime="${new Date(at).toISOString()}">${atFmt.format(at)}</time></span></div>`;

/** One Activity entry as a list item: text as Markdown, a call with what it worked on and its own diff. */
function activityLine(entry: ActivityEntry, nested: Map<string, ActivityEntry[]>, key: string): SafeHtml {
  const children = entry.kind === "tool" ? nested.get(entry.id) : undefined;
  const list = children === undefined
    ? null
    : html`<ul class="thread-activity-list">${children.map((child) => activityLine(child, nested, key))}</ul>`;
  return html`<li class="thread-act${entry.kind === "tool" && entry.blocked !== null ? " blocked" : ""}">${entry.kind === "text"
    ? html`<div class="md muted">${renderMarkdown(entry.text)}</div>`
    : callLine(entry, key)}${list}</li>`;
}

/** The lines of one side of an edit: a side the file did not have holds no line, and CRLF splits too. */
const editLines = (text: string | null): string[] => (text === null || text === "" ? [] : text.split(/\r?\n/));

/** An edit's rows: each hunk's before lines as deletions, then its after lines as additions. */
function editRows(edit: ActivityEdit): Row[] {
  const rows: Row[] = [];
  let old = 1;
  let next = 1;
  for (const hunk of edit.hunks) {
    for (const line of editLines(hunk.before)) rows.push({ kind: "del", old: old++, new: null, text: line });
    for (const line of editLines(hunk.after)) rows.push({ kind: "add", old: null, new: next++, text: line });
  }
  return rows;
}

/** One call: the tool and what it worked on on one line, its refusal in place, and its diff folded. */
function callLine(call: ActivityTool, key: string): SafeHtml {
  const target = call.target === null
    ? null
    : html`<span class="thread-act-target" title="${call.target}">${call.target}</span>`;
  const blocked = call.blocked === null ? null : html`<span class="thread-act-blocked" title="${call.blocked}">${call.blocked}</span>`;
  const diff = call.edit === null
    ? null
    : html`<details class="thread-act-edit" data-activity-key="${`${key}:${call.id}`}"><summary>Diff</summary>${stackedHtml(editRows(call.edit))}</details>`;
  return html`<div class="thread-act-call"><code>${call.tool}</code>${target}${blocked}</div>${diff}`;
}

/**
 * Whether the chain of parents above one call reaches the top level. A chain that leads back into
 * itself never does: its call cannot be nested, so it stays on top and still renders. Every answer is
 * kept in `reached`, and the calls on the current walk are marked, so a deep chain is walked once.
 */
const leadsTop = (parent: string, parents: Map<string, string>, reached: Map<string, boolean>): boolean => {
  const walk: string[] = [];
  const walking = new Set<string>();
  let answer = true;
  let held: string | undefined = parent;
  while (held !== undefined) {
    const known = reached.get(held);
    if (known !== undefined) {
      answer = known;
      break;
    }
    if (walking.has(held)) {
      answer = false;
      break;
    }
    walking.add(held);
    walk.push(held);
    held = parents.get(held);
  }
  for (const id of walk) reached.set(id, answer);
  return answer;
};

/**
 * The turn's Activity: a subagent's work nests under the call that started it, an unknown parent
 * stays on top, and so does a chain that loops, so every entry renders exactly once. `reached` keeps
 * what the ancestor walk has already answered; handed in, it is how a test counts the walk's work.
 */
export function activityLines(
  entries: readonly ActivityEntry[],
  key: string,
  reached = new Map<string, boolean>(),
): SafeHtml {
  const calls = new Set(entries.flatMap((entry) => (entry.kind === "tool" ? [entry.id] : [])));
  /** The call each call nests under: a parent that is no call on this list is no parent at all. */
  const parents = new Map<string, string>();
  for (const entry of entries) {
    if (entry.kind === "tool" && entry.parent !== null && calls.has(entry.parent)) parents.set(entry.id, entry.parent);
  }
  const nested = new Map<string, ActivityEntry[]>();
  const top: ActivityEntry[] = [];
  for (const entry of entries) {
    const parent = entry.parent !== null && calls.has(entry.parent) ? entry.parent : null;
    if (parent === null || !leadsTop(parent, parents, reached)) {
      top.push(entry);
      continue;
    }
    const held = nested.get(parent);
    if (held === undefined) nested.set(parent, [entry]);
    else held.push(entry);
  }
  return html`${top.map((entry) => activityLine(entry, nested, key))}`;
}

/**
 * One turn's Activity, open and in order: the calls it made and what it said between them. The key —
 * the kind and the moment the turn started — keeps each diff's fold across the panel's swaps. A turn
 * with nothing in it renders nothing.
 */
function activityBlock(kind: AgentSessionKind | "thread", at: number, entries: readonly ActivityEntry[]): SafeHtml | null {
  if (entries.length === 0) return null;
  const key = `${kind}:${at}`;
  return html`<div class="thread-activity" data-activity-key="${key}"><ul class="thread-activity-list">${activityLines(entries, key)}</ul></div>`;
}

/**
 * The turn's Activity without the words its reply already says: the run's result repeats the last
 * top-level text block it wrote (src/agent/runner.ts), and rendered inline the reply would show twice.
 * A subagent's text is not the turn's reply, so it stays where it nests.
 */
const withoutReply = (entries: readonly ActivityEntry[], reply: string | null): readonly ActivityEntry[] => {
  const last = entries[entries.length - 1];
  if (reply === null || last === undefined || last.kind !== "text" || last.parent !== null || last.text !== reply) return entries;
  return entries.slice(0, -1);
};
/** One turn's Activity, and the moment the turn started: what sits under the turn's own message. */
export interface ActivityTurn {
  at: number;
  entries: ActivityEntry[];
}

/**
 * Each turn's entries: an entry belongs to the latest turn start at or before its own `at`, so a turn
 * holds what its run did from its start to the next one's. Starts and Activity both come in time
 * order, and an entry older than every start belongs to no turn.
 */
export function activityTurns(starts: readonly number[], activity: readonly ActivityEntry[]): ActivityTurn[] {
  const turns: ActivityTurn[] = starts.map((at) => ({ at, entries: [] }));
  let held = -1;
  for (const entry of activity) {
    while (held + 1 < turns.length && (turns[held + 1] as ActivityTurn).at <= entry.at) held++;
    if (held >= 0) (turns[held] as ActivityTurn).entries.push(entry);
  }
  return turns;
}

/** One thing said: the owner's own words tinted with the turn's Activity under them, or the agent's open Markdown reply. */
const turn = (message: ThreadMessage, activity: SafeHtml | null = null): SafeHtml =>
  message.from === "owner"
    ? html`<li class="thread-turn thread-owner">${who("You", message.at)}<div class="thread-bubble">${message.text}</div>${activity}</li>`
    : html`<li class="thread-turn thread-agent">${who("Agent", message.at)}<div class="thread-bubble md">${renderMarkdown(message.text)}</div></li>`;

/**
 * One Agent Session, as the conversation shows it: the owner's command as their own bubble, then
 * the run's one line — running, or what it did, or why it stopped — with the Activity it did it as,
 * and the command that resumes it. Only a finished run can be dismissed.
 */
function sessionTurn(session: AgentSession): SafeHtml {
  const said = session.state === "running" ? "running…" : session.state === "done" ? session.result : session.error;
  const resume = session.sessionId && `claude --resume ${session.sessionId}`;
  // A run still going can be stopped where a finished one is dismissed, and never asks first.
  const end = session.state === "running"
    ? html`<button type="button" class="thread-dismiss" data-agent-stop="${agentPath(session.repo, session.number, session.kind)}/stop" title="Stop this run">Stop</button>`
    : html`<button type="button" class="thread-dismiss" data-agent-dismiss title="Dismiss this run" aria-label="Dismiss this run">✕</button>`;
  return html`<li class="thread-turn thread-owner thread-run ${session.state}" data-agent-session="${agentPath(session.repo, session.number, session.kind)}">${who("You", session.startedAt)}<div class="thread-bubble">${AGENT_COMMANDS[session.kind]}</div>
  <div class="thread-run-line"><span class="thread-run-status ${session.state}" role="status">${said ?? ""}</span>${end}</div>
  ${activityBlock(session.kind, session.startedAt, withoutReply(session.activity, session.result))}
  ${resume && html`<div class="thread-command"><code>${resume}</code><button type="button" class="thread-copy" data-thread-copy="${resume}">Copy</button></div>`}
</li>`;
}

/**
 * A Handoff, as the conversation shows it: the owner's command in their bubble, then one status
 * line — running, or, once it is done or failed, the document it wrote, or why it wrote none — with
 * the Activity the run did it as. The document is copyable; the session that wrote it is resumed
 * from the header. It opens nothing.
 */
function handoffTurn(handoff: ThreadHandoff, activity: SafeHtml | null = null): SafeHtml {
  const said =
    handoff.state === "running" ? "running…" : handoff.state === "done" ? "Handoff written." : (handoff.error ?? "Handoff failed.");
  return html`<li class="thread-turn thread-owner thread-run ${handoff.state}" data-thread-handoff>${who("You", handoff.at)}<div class="thread-bubble">${HANDOFF_COMMAND}</div>
  <div class="thread-run-line"><span class="thread-run-status ${handoff.state}" role="status">${said}</span></div>
  ${activity}
  ${handoff.path && html`<div class="thread-command"><code>${handoff.path}</code><button type="button" class="thread-copy" data-thread-copy="${handoff.path}">Copy</button></div>`}
</li>`;
}

/**
 * The conversation in time order: the Thread's own messages, each Agent Session at the moment it
 * started, and the Thread's last Handoff, so a run reads in the place its command was sent. Each
 * turn's Activity sits open under the owner's message that opened it (docs/adr/0005).
 */
function conversation(thread: Thread, sessions: readonly AgentSession[]): SafeHtml {
  // A turn starts at an owner message or at the Handoff's line: its entries are what its run
  // recorded from that start to the next one's.
  const starts = [
    ...thread.messages.flatMap((message, index) => (message.from === "owner" ? [{ at: message.at, index }] : [])),
    ...(thread.handoff === null ? [] : [{ at: thread.handoff.at, index: null }]),
  ].sort((a, b) => a.at - b.at);
  const turns = activityTurns(starts.map((one) => one.at), thread.activity);

  // The reply a turn's Activity precedes: the agent's own message before the next owner message. A
  // Handoff opens no turn of its own, so it never ends the scan: the next owner message does.
  const replies = new Map(
    starts.flatMap((start, turn) => {
      if (start.index === null) return [];
      const next = starts.slice(turn + 1).find((one) => one.index !== null);
      const end = next?.index ?? thread.messages.length;
      const reply = thread.messages.slice(start.index + 1, end).find((message) => message.from === "agent");
      return reply === undefined ? [] : [[turn, reply.text] as const];
    }),
  );

  // An Activity block sits under the message that opened its turn; a Handoff's sits under its own line.
  const blocks = new Map<number, SafeHtml>();
  let handoffBlock: SafeHtml | null = null;
  for (const [which, start] of starts.entries()) {
    const entries = withoutReply((turns[which] as ActivityTurn).entries, replies.get(which) ?? null);
    const block = activityBlock("thread", start.at, entries);
    if (start.index === null) handoffBlock = block;
    else if (block !== null) blocks.set(start.index, block);
  }

  const items = [
    ...thread.messages.map((message, index) => ({ at: message.at, turn: turn(message, blocks.get(index) ?? null) })),
    ...sessions.map((session) => ({ at: session.startedAt, turn: sessionTurn(session) })),
    ...(thread.handoff === null ? [] : [{ at: thread.handoff.at, turn: handoffTurn(thread.handoff, handoffBlock) }]),
  ].sort((a, b) => a.at - b.at);
  return html`<ol class="thread-turns">${items.map((one) => one.turn)}</ol>`;
}

/**
 * The commands as data, hidden in the composer: each carries the word it answers to and the route
 * sending it POSTs to, so the browser reads them off the page and builds no path of its own.
 */
const commandData = (commands: readonly ThreadCommand[]): SafeHtml =>
  html`<div class="thread-commands" hidden>${commands.map(
    (one) =>
      html`<span data-thread-command="${one.command}" data-thread-post="${one.path}"${one.opens !== undefined && html` data-thread-opens="${one.opens}"`}></span>`,
  )}</div>`;

/** The question the run waits on: its options are answered here, and one click sends the answer. */
const questionBlock = (questions: AgentQuestion[]): SafeHtml =>
  html`${questions.map(
    (one) => html`<div class="thread-question">${one.header && html`<p class="thread-ask-header">${one.header}</p>`}<p>${one.question}</p><div class="thread-options">${one.options.map(
      (option) => html`<button type="button" class="thread-option" data-thread-answer="${one.question}" data-thread-label="${option.label}"><span>${option.label}</span>${option.description && html`<span class="thread-option-note">${option.description}</span>`}</button>`,
    )}</div></div>`,
  )}`;

/**
 * What a Thread leaves behind: the error of a run that stopped. A Thread that did not fail has
 * nothing to report; the session the owner resumes is the header's, not this line's.
 */
function report(thread: Thread): SafeHtml | null {
  if (thread.state !== "failed" || !thread.error) return null;
  return html`<div class="thread-report">
  <p class="thread-error">${thread.error}</p>
</div>`;
}
/**
 * The spinner at the conversation's foot: while the Thread's own turn is going — a Handoff included,
 * since its route runs one — or an Agent Session's is, and never while a question waits on the owner.
 */
function working(thread: Thread, sessions: readonly AgentSession[]): SafeHtml | null {
  const going = thread.state === "running" || sessions.some((session) => session.state === "running");
  if (!going) return null;
  return html`<div class="thread-working" role="status" aria-label="Agent working"><span class="thread-spinner" aria-hidden="true"></span></div>`;
}

/** The first question the panel asks: what it is about, and the commands the Item offers. */
const emptyThread = (repo: string, number: number, commands: readonly ThreadCommand[]): SafeHtml =>
  html`<div class="thread-empty empty-block">
  <p>Thread about ${repo}#${number}.</p>
  ${commands.length
    ? html`<p>Ask anything or use a command:</p><ul>${commands.map((one) => html`<li><code>${one.command}</code></li>`)}</ul>`
    : html`<p>Ask anything about this Item.</p>`}
</div>`;

/** The composer's one line: what the owner can do now, or why they cannot type. */
function composerNote(thread: Thread, commands: readonly ThreadCommand[]): string {
  switch (thread.state) {
    case "running":
      return "The agent is answering. Ask again when it is done.";
    case "waiting":
      return "Answer the question above.";
    case "failed":
      return "The run stopped. Ask again, or resume the Agent Session in the terminal.";
    default: {
      const words = commands.map((one) => one.command);
      return words.length ? `Ask anything, or type ${words.join(", ")}.` : "Ask anything about this Item.";
    }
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
 * what the Item offers, and — while the Thread runs or waits — the Stop that ends its turn. The box
 * is one line tall until the text makes it grow, and the button is off while there is nothing to
 * send. The box always takes text: while the run owns the turn, only the send waits for it to end.
 */
const composer = (repo: string, number: number, thread: Thread, commands: readonly ThreadCommand[]): SafeHtml => {
  const stop = thread.state === "running" || thread.state === "waiting"
    ? html`<button type="button" class="thread-copy" data-thread-stop="${threadPath(repo, number)}/stop" title="Stop this run">Stop</button>`
    : null;
  return html`<div class="thread-composer">
  <div class="thread-prompt"><textarea class="thread-input" data-thread-input rows="1" autocomplete="off" placeholder="${PLACEHOLDER[thread.state]}" aria-label="Ask the Thread about this Item"></textarea><button type="button" class="thread-send" data-thread-send aria-label="Ask (Enter)" title="Ask (Enter)" disabled><svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12.5 2.5v5a2 2 0 0 1-2 2H3.5M7 6.5 3.5 9.5l3.5 3"/></svg></button></div>
  <span class="thread-note" role="status">${composerNote(thread, commands)}</span>${stop}
  ${commandData(commands)}
</div>`;
};

export interface AgentPanelInput {
  repo: string;
  number: number;
  thread: Thread;
  /** The Item's Agent Sessions, one record per kind: their turns sit in the conversation by time. */
  sessions: readonly AgentSession[];
  /** Every slash command the Item offers now, in the order the panel lists them. */
  commands: readonly ThreadCommand[];
}

/**
 * The panel: the Agent button as its header, with the Thread's resume command at the row's other
 * end, the conversation — the one thing here that scrolls — with the owner's messages, the Item's
 * runs and the composer at its foot. The status words live on the button's dot, so the open panel
 * does not repeat them.
 */
export function agentPanel({ repo, number, thread, sessions, commands }: AgentPanelInput): SafeHtml {
  const empty = threadStartsFolded(thread, sessions);
  return html`<aside class="agent-panel" id="agent-panel" aria-label="Thread about ${repo}#${number}" data-thread="${`${repo}#${number}`}" data-thread-poll="${threadPath(repo, number)}" data-thread-swap="${agentPanelPath(repo, number)}" data-thread-state="${thread.state}" data-thread-start="${empty ? "folded" : "open"}">
  <div class="thread-head">${threadButton(thread, sessions)}${sessionButton(thread)}</div>
  <div class="thread-body">${empty ? emptyThread(repo, number, commands) : conversation(thread, sessions)}${thread.question && questionBlock(thread.question)}${report(thread)}${working(thread, sessions)}</div>
  ${composer(repo, number, thread, commands)}
</aside>`;
}
