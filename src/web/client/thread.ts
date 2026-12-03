// The Agent Panel, from the page: the ✦ Agent button folds it wherever it sits, the composer
// posts a message and the run's answer arrives by reading the Agent Panel again — the server
// renders every word of a Thread. A message that is one of the Item's slash commands starts that
// command's run instead of asking the Thread anything. A run that is going or waiting on a
// question is followed, so the page shows its end without a reload of the owner's own. The chord
// is a pure function of the key and its modifiers, so its edges (a text field, a repeat, a
// composition) are testable, and reading a message is one too.

import type { ThreadCommand } from "../thread.ts";
import { resumeAgentSessions } from "./agent-session.ts";

/** The panel's own key: ⌘⇧K — Ctrl+Shift+K off macOS, the way ⌘K answers Ctrl+K. */
const CHORD = "⌘⇧K";

/** Where the fold is remembered, one entry per Item. */
const KEY = "forge-thread";

/** Where the conversation's scroll is remembered for this tab, one entry per Item. */
const SCROLL = "forge-thread-scroll";

/** A run takes minutes, so a modest poll is enough; the fold or a reload ends it either way. */
const EVERY_MS = 2000;

/** How long a copy button says what it did before it is a Copy button again, as the prototype had it. */
const COPIED_MS = 1400;

/** The composer's textarea stops growing here: past it, the text scrolls inside the box. */
const MAX_ROWS = 8;

export interface ThreadKeyContext {
  /** `event.key`. */
  key: string;
  /** `event.metaKey`: ⌘ is held. */
  metaKey: boolean;
  /** `event.ctrlKey`: the ⌘ stand-in off macOS, and the browser's own Ctrl chord. */
  ctrlKey: boolean;
  /** `event.altKey`: Alt is held, so this is another shortcut and not the panel's. */
  altKey: boolean;
  /** `event.shiftKey`. */
  shiftKey: boolean;
  /** The key belongs to an IME composition (`event.isComposing`, or `keyCode` 229). */
  composing: boolean;
  /** The key is a hold's auto-repeat, not a fresh press. */
  repeat: boolean;
  /** The focused element takes text: `\` types there, so only the chord folds the panel. */
  typing: boolean;
}

/** Whether this keydown folds the panel. The chord fires in a text field too: it types nothing. */
export function threadKey({ key, metaKey, ctrlKey, altKey, shiftKey, composing, repeat, typing }: ThreadKeyContext): boolean {
  if (composing || repeat) return false;
  if (!altKey && shiftKey && (metaKey || ctrlKey) && key.toLowerCase() === "k") return true;
  return !metaKey && !ctrlKey && !altKey && !typing && key === "\\";
}

/**
 * What one message from the composer is: words for the Thread, a command this Item carries, one it
 * carries with words after it — which it never takes, so the panel answers that here — or the word
 * of a command it does not carry at all. Neither of the last two reaches the Thread.
 */
export type Message =
  | { kind: "text" }
  | { kind: "command"; command: ThreadCommand }
  | { kind: "extra"; command: ThreadCommand }
  | { kind: "unknown"; name: string };

/**
 * Reads one message: a command is exactly one of the Item's own, in full — anything else starting
 * with `/` names a command the Item carries, with words it does not take, or one it does not carry.
 */
export function readMessage(text: string, commands: readonly ThreadCommand[]): Message {
  const said = text.trim();
  if (!said.startsWith("/")) return { kind: "text" };
  const command = commands.find((one) => one.command === said);
  if (command) return { kind: "command", command };
  const name = said.split(/\s+/)[0] ?? said;
  const named = commands.find((one) => one.command === name);
  return named ? { kind: "extra", command: named } : { kind: "unknown", name };
}

const pageOf = (): HTMLElement | null => document.getElementById("item-page");
const panelOf = (): HTMLElement | null => document.getElementById("agent-panel");

/** The Item the panel is about, as its data attributes name it, or null when they name none. */
const itemKey = (panel: HTMLElement): string | null => panel.dataset["thread"] ?? null;

/** The panel's key on this page: the Item it is about, and where its fold is remembered. */
function keyOf(panel: HTMLElement): string | null {
  const key = itemKey(panel);
  return key ? `${KEY}:${key}` : null;
}

/** The fold the owner chose for this Item last, or null when they never chose one. */
function remembered(key: string): boolean | null {
  try {
    const saved = localStorage.getItem(key);
    return saved === null ? null : saved === "folded";
  } catch {
    return null; // a page with storage closed keeps the server's fold
  }
}

/**
 * The fold: the title line's button while folded, the panel's header while open. Both copies read
 * this one attribute and never a box, so the button is the same control in the same place.
 */
function paint(panel: HTMLElement, folded: boolean): void {
  const host = pageOf();
  if (!host) return;
  host.toggleAttribute("data-thread-folded", folded);
  for (const button of host.querySelectorAll<HTMLButtonElement>("[data-thread-toggle]")) {
    const words = folded ? "Open" : "Collapse";
    button.setAttribute("aria-expanded", folded ? "false" : "true");
    button.setAttribute("aria-label", `${words} the Thread`);
    button.title = `${words} the Thread (${CHORD})`;
  }
  const key = keyOf(panel);
  if (!key) return;
  try {
    // An Item with no message yet always starts folded, so its first open is the server's.
    if (panel.dataset["threadStart"] === "open") localStorage.setItem(key, folded ? "folded" : "open");
  } catch {
    // storage closed: the fold lasts this page
  }
}

const isFolded = (): boolean => pageOf()?.hasAttribute("data-thread-folded") ?? false;

/** Folds or opens the panel. Opening grows the box to its text and puts the caret in it. */
function fold(panel: HTMLElement, folded: boolean): void {
  paint(panel, folded);
  if (folded) return;
  const input = panel.querySelector<HTMLTextAreaElement>("[data-thread-input]");
  if (input) grow(input);
  placeBody(panel);
  input?.focus();
}

/**
 * The conversation's scroll across a load: a poll reads the page again when the Thread moves, and a
 * freshly rendered `.thread-body` starts at its top. A chat shows its newest turn, so a load lands
 * at the end — unless the owner was up the history, whose place this tab keeps because reading is
 * what they were doing.
 */
function placeBody(panel: HTMLElement): void {
  const body = panel.querySelector<HTMLElement>(".thread-body");
  const key = itemKey(panel);
  if (!body) return;
  let saved: string | null = null;
  try {
    saved = key ? sessionStorage.getItem(`${SCROLL}:${key}`) : null;
  } catch {
    // storage closed: the newest turn is the convention anyway
  }
  body.scrollTop = saved === null ? body.scrollHeight : Number(saved);
}

/** Keeps the reader's place for the next load, and forgets it once they are back at the newest turn. */
function watchBody(panel: HTMLElement): void {
  const body = panel.querySelector<HTMLElement>(".thread-body");
  const key = itemKey(panel);
  if (!body || !key) return;
  const where = `${SCROLL}:${key}`;
  body.addEventListener(
    "scroll",
    () => {
      try {
        // At the end there is nothing to keep: the newest turn is where the next load lands anyway.
        if (body.scrollHeight - body.scrollTop - body.clientHeight > 1) sessionStorage.setItem(where, String(body.scrollTop));
        else sessionStorage.removeItem(where);
      } catch {
        // storage closed: a load lands at the newest turn
      }
    },
    { passive: true },
  );
}

/** The conversation's scroll from one page to the next: where it opens, and what it remembers. */
export function settleBody(panel: HTMLElement): void {
  placeBody(panel);
  watchBody(panel);
}

/** Where the textarea's own height stops and becomes its inner scroll. */
function cap(input: HTMLTextAreaElement): number {
  const style = getComputedStyle(input);
  const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5;
  const box = input.offsetHeight - input.clientHeight;
  return line * MAX_ROWS + box;
}

/** The prompt box grows with its text, one line at a time, up to its cap. */
function grow(input: HTMLTextAreaElement): void {
  // A box that measures nothing — the panel folded, so `display: none` — keeps its one-line CSS
  // height: it has no line to grow to until the panel opens and grows it again.
  if (input.scrollHeight === 0) return;
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, cap(input))}px`;
}

/**
 * Whether the run owns the turn, so a send waits for it to end: the panel says where the Thread is,
 * and the owner's typing is never what waits.
 */
function turnOwned(input: HTMLTextAreaElement): boolean {
  const state = input.closest<HTMLElement>(".agent-panel")?.dataset["threadState"];
  return state === "running" || state === "waiting";
}

/** The send button is off while there is nothing to send, a POST is out, or the run owns the turn. */
function syncSend(input: HTMLTextAreaElement): void {
  const send = input.parentElement?.querySelector<HTMLButtonElement>("[data-thread-send]") ?? null;
  if (send) send.disabled = input.value.trim() === "" || input.readOnly || turnOwned(input);
}

/** Puts what the server said in the composer's note, where the run's next words will replace it. */
function say(panel: HTMLElement, words: string): void {
  const note = panel.querySelector<HTMLElement>(".thread-note");
  if (note) note.textContent = words;
}

/** The commands the composer carries, as the server rendered them: their words and their routes. */
function commandsOf(panel: HTMLElement): ThreadCommand[] {
  return [...panel.querySelectorAll<HTMLElement>("[data-thread-command]")].flatMap((node) => {
    const command = node.dataset["threadCommand"];
    const path = node.dataset["threadPost"];
    if (!command || !path) return [];
    const opens = node.dataset["threadOpens"];
    return [{ command, path, ...(opens === undefined ? {} : { opens }) }];
  });
}

/**
 * What the panel says when the owner sends a word it does not carry: the commands that are here,
 * so the next thing they type is one of them. It is the panel's own line, never a turn.
 */
const notHere = (name: string, commands: readonly ThreadCommand[]): string =>
  commands.length
    ? `${name} is not available here. Try ${commands.map((one) => one.command).join(", ")}.`
    : `${name} is not available here, and this Item has no commands.`;

/** A POST the server refused or the browser could not send says the same thing: nothing ran. */
async function post(panel: HTMLElement, path: string, body?: unknown): Promise<Response | null> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
  } catch (error) {
    say(panel, error instanceof Error ? error.message : String(error));
    return null;
  }
  if (!response.ok) {
    say(panel, (await response.text()) || "The message did not start a turn.");
    return null;
  }
  return response;
}

/**
 * A sent command: its own route is POSTed to, and sending it is the confirmation. A run that stays
 * on the page is read back and followed there; one that opens a terminal answers where it opened,
 * which the panel says in place, because nothing is recorded for the page to read again.
 */
async function start(input: HTMLTextAreaElement, command: ThreadCommand): Promise<void> {
  const panel = input.closest<HTMLElement>(".agent-panel");
  if (!panel) return;
  // The box keeps the focus while the POST is out: it is read-only, never closed.
  input.readOnly = true;
  syncSend(input);
  const response = await post(panel, command.path);
  if (!response) {
    input.readOnly = false;
    syncSend(input);
    return;
  }
  if (command.opens === undefined) {
    // The command went: the box is empty before the swap, so its words are never put back.
    input.value = "";
    if (!(await refreshAgentPanel())) {
      input.readOnly = false;
      syncSend(input);
    }
    return;
  }
  const { label } = (await response.json()) as { label: string };
  say(panel, `Opened in Rex: ${label}, in ${command.opens}`);
  // The command went: the box is empty again, one line tall, and never a second POST from the same words.
  input.value = "";
  grow(input);
  input.readOnly = false;
  syncSend(input);
}

/** The composer's Enter: the message is sent, and the page reads back what the run does with it. */
export async function send(input: HTMLTextAreaElement): Promise<void> {
  const panel = input.closest<HTMLElement>(".agent-panel");
  const path = panel?.dataset["threadPoll"];
  const text = input.value.trim();
  if (!panel || !path || text === "") return;
  // The run owning the turn, or a POST already out, is what waits: the words stay in the box.
  if (input.readOnly || turnOwned(input)) return;
  const commands = commandsOf(panel);
  const message = readMessage(text, commands);
  if (message.kind === "extra") {
    // A command the Item carries is the whole message: the box keeps the words, the note says so.
    say(panel, `${message.command.command} takes no text after it.`);
    return;
  }
  if (message.kind === "unknown") {
    // Nothing leaves the page: the box keeps the owner's words to correct, and the note answers.
    say(panel, notHere(message.name, commands));
    return;
  }
  if (message.kind === "command") {
    await start(input, message.command);
    return;
  }
  input.readOnly = true;
  syncSend(input);
  if (!(await post(panel, `${path}/messages`, { text }))) {
    input.readOnly = false;
    syncSend(input);
    return;
  }
  // The message went: the box is empty before the swap, so its words are never put back.
  input.value = "";
  // A swap the server refused is not the end of the turn it started: its poll asks again, and the
  // box the turn runs past is the owner's to type in, with the turn still what a send waits for.
  if (!(await refreshAgentPanel())) {
    panel.dataset["threadState"] = "running";
    input.readOnly = false;
    syncSend(input);
    void follow(path, "running");
  }
}

/** One option of the open question: the answer is the option's label, and it is sent as it is. */
async function answer(option: HTMLButtonElement): Promise<void> {
  const panel = option.closest<HTMLElement>(".agent-panel");
  const path = panel?.dataset["threadPoll"];
  const question = option.dataset["threadAnswer"];
  const label = option.dataset["threadLabel"];
  if (!panel || !path || question === undefined || label === undefined) return;
  for (const one of panel.querySelectorAll<HTMLButtonElement>(".thread-option")) one.disabled = true;
  if (!(await post(panel, `${path}/answer`, { answers: { [question]: label } }))) {
    for (const one of panel.querySelectorAll<HTMLButtonElement>(".thread-option")) one.disabled = false;
    return;
  }
  // The turn goes on from the answer: a swap the server refused leaves its poll asking again.
  if (!(await refreshAgentPanel())) void follow(path, "running");
}

/** Copy: the resume command, ready to paste in a terminal, and the button a Copy button again. */
async function copy(button: HTMLButtonElement): Promise<void> {
  const command = button.dataset["threadCopy"];
  if (!command) return;
  const said = button.textContent;
  try {
    await navigator.clipboard.writeText(command);
    button.textContent = "Copied";
  } catch {
    // a page without the clipboard API leaves the command where the owner can select it
    button.textContent = "Select it";
  }
  setTimeout(() => {
    button.textContent = said;
  }, COPIED_MS);
}

/** Where the Thread stands, as the page last rendered it, or null when the server cannot say. */
async function stateOf(path: string): Promise<string | null> {
  const response = await fetch(path).catch(() => null);
  if (!response?.ok) return null;
  return ((await response.json()) as { state: string }).state;
}

/** The Agent Panel and the Agent button as the server renders them now, or null when it cannot say. */
async function partsOf(path: string): Promise<{ button: string; panel: string } | null> {
  const response = await fetch(path).catch(() => null);
  if (!response?.ok) return null;
  return (await response.json().catch(() => null)) as { button: string; panel: string } | null;
}

/** What the owner was doing in the composer, which the server's panel knows nothing about. */
interface Kept {
  text: string;
  start: number | null;
  end: number | null;
  focused: boolean;
}

/**
 * Reads the Agent Panel and the Agent button again and swaps them onto the page: the server stays
 * the only renderer of a Thread, and the rest of the Item page does not change. The composer's text,
 * its caret, its focus and the fold the page has are the owner's, so they survive the swap. A read
 * that failed changes nothing: the caller's next poll asks again.
 */
export async function refreshAgentPanel(): Promise<boolean> {
  const panel = panelOf();
  const path = panel?.dataset["threadSwap"];
  if (!panel || !path) return false;
  const answer = await partsOf(path);
  if (!answer) return false;
  const input = panel.querySelector<HTMLTextAreaElement>("[data-thread-input]");
  const kept: Kept | null = input
    ? {
        text: input.value,
        start: input.selectionStart,
        end: input.selectionEnd,
        focused: document.activeElement === input,
      }
    : null;
  const folded = isFolded();
  // The browser parses the server's markup: the panel is the element it renders.
  const box = document.createElement("div");
  box.innerHTML = answer.panel;
  const fresh = box.firstElementChild as HTMLElement | null;
  if (!fresh) return false;
  panel.replaceWith(fresh);
  const agents = document.querySelector<HTMLElement>(".item-agents");
  if (agents) agents.innerHTML = answer.button;
  paint(fresh, folded);
  const composer = fresh.querySelector<HTMLTextAreaElement>("[data-thread-input]");
  if (composer && kept) {
    composer.value = kept.text;
    grow(composer);
    syncSend(composer);
    if (kept.focused) {
      composer.focus();
      composer.setSelectionRange(kept.start, kept.end);
    }
  }
  settleBody(fresh); // the conversation scrolls as it does after a load
  const poll = fresh.dataset["threadPoll"];
  const state = fresh.dataset["threadState"];
  if (poll && state) void follow(poll, state);
  resumeAgentSessions(); // a run the panel arrived in the middle of
  return true;
}

/** The Thread paths this page follows already, so a swap or a second trigger does not poll them twice. */
const following = new Set<string>();

/**
 * Follows a Thread that is running or waiting: the state it moves to is the page's news, so a page
 * read in the middle of a turn ends up showing the turn's end without the owner asking again. A
 * poll the server could not answer says nothing about the Thread, so it is not news: the page
 * stays as it is and the next poll asks again at the same interval. A swap, a send and a resume
 * all ask for the Thread's poll, and one poll per Thread is enough: the path already followed is
 * not followed twice.
 */
export async function follow(path: string, state: string): Promise<void> {
  if (state !== "running" && state !== "waiting") return;
  if (following.has(path)) return;
  following.add(path);
  for (;;) {
    const next: string | null = await stateOf(path).catch(() => null);
    if (next !== null && next !== state) {
      // The swap starts the new state's own poll; one that failed is not the end of this one. The
      // path leaves the set first, so the swap's poll is a loop of its own.
      following.delete(path);
      if (await refreshAgentPanel()) return;
      following.add(path);
    }
    await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
  }
}

/** The fold the page opens with: the owner's, unless the Item has no message yet to open onto. */
export function resumeThread(): void {
  const panel = panelOf();
  if (!panel) return;
  const key = keyOf(panel);
  const mine = panel.dataset["threadStart"] === "open" && key ? remembered(key) : null;
  paint(panel, mine ?? isFolded());
  settleBody(panel);
  const path = panel.dataset["threadPoll"];
  const state = panel.dataset["threadState"];
  if (path && state) void follow(path, state);
  const input = panel.querySelector<HTMLTextAreaElement>("[data-thread-input]");
  if (input) {
    grow(input);
    syncSend(input);
  }
}

/** Whether the focused element takes text, where `\` is a character and not a shortcut. */
function typing(): boolean {
  const active = document.activeElement;
  return active instanceof HTMLElement && (active.isContentEditable || active.matches("input, textarea, select"));
}

export function installThread(): void {
  document.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const toggle = target?.closest<HTMLButtonElement>("[data-thread-toggle]");
    if (toggle) {
      const panel = panelOf();
      if (!panel) return;
      const folded = isFolded();
      fold(panel, !folded);
      return;
    }
    const button = target?.closest<HTMLButtonElement>("[data-thread-send]");
    if (button) {
      const input = button.closest(".thread-prompt")?.querySelector<HTMLTextAreaElement>("[data-thread-input]");
      if (input && !button.disabled) void send(input);
      return;
    }
    const option = target?.closest<HTMLButtonElement>(".thread-option");
    if (option && !option.disabled) {
      void answer(option);
      return;
    }
    const copyButton = target?.closest<HTMLButtonElement>("[data-thread-copy]");
    if (copyButton) void copy(copyButton);
  });

  document.addEventListener("input", (event) => {
    const input = event.target as HTMLTextAreaElement | null;
    if (!(input instanceof HTMLTextAreaElement) || !input.matches("[data-thread-input]")) return;
    grow(input);
    syncSend(input);
  });

  document.addEventListener("keydown", (event) => {
    if (
      threadKey({
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        composing: event.isComposing || event.keyCode === 229,
        repeat: event.repeat,
        typing: typing(),
      })
    ) {
      const panel = panelOf();
      if (!panel) return;
      event.preventDefault(); // the page claims the key before the browser or the field where it can
      fold(panel, !isFolded());
      return;
    }
    // Enter sends, Shift+Enter is a line of its own, and a composition's Enter belongs to the IME.
    const input = event.target as HTMLElement | null;
    if (!(input instanceof HTMLTextAreaElement) || !input.matches("[data-thread-input]")) return;
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    void send(input);
  });

  // The script runs before the page body is parsed: the rendered Thread is read once it is.
  document.addEventListener("DOMContentLoaded", resumeThread);
}
