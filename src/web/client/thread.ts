// The Agent Panel's composer, from the page: the ✦ Agent button folds the panel wherever it sits,
// a message the owner sends is POSTed and the run's answer arrives as a swap — the server renders
// every word of a Thread, and client/agent-panel.ts owns the fold, the swap and the follow. A
// message that is one of the Item's slash commands starts that command's run instead of asking the
// Thread anything. The chord is a pure function of the key and its modifiers, so its edges (a text
// field, a repeat, a composition) are testable, and reading a message is one too.

import type { ThreadCommand } from "../thread.ts";
import { follow, grow, isFolded, paint, panelOf, placeBody, refreshAgentPanel, syncSend, turnOwned } from "./agent-panel.ts";

/** How long a copy button says what it did before it is a Copy button again, as the prototype had it. */
const COPIED_MS = 1400;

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

/** Folds or opens the panel. Opening grows the box to its text and puts the caret in it. */
function fold(panel: HTMLElement, folded: boolean): void {
  paint(panel, folded);
  if (folded) return;
  const input = panel.querySelector<HTMLTextAreaElement>("[data-thread-input]");
  if (input) grow(input);
  placeBody(panel);
  input?.focus();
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
    void follow();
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
  if (!(await refreshAgentPanel())) void follow();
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
}
