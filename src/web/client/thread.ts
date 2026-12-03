// The Thread panel, from the page: the ✦ Agent button folds it wherever it sits, the composer
// posts a message and the run's answer arrives by reading the page again — the server renders
// every word of a Thread. A run that is going or waiting on a question is followed, so the page
// shows its end without a reload of the owner's own. The chord is a pure function of the key and
// its modifiers, so its edges (a text field, a repeat, a composition) are testable.

/** The panel's own key: ⌘⇧K — Ctrl+Shift+K off macOS, the way ⌘K answers Ctrl+K. */
const CHORD = "⌘⇧K";

/** Where the fold is remembered, one entry per Item. */
const KEY = "forge-thread";

/** A run takes minutes, so a modest poll is enough; the fold or a reload ends it either way. */
const EVERY_MS = 2000;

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

const pageOf = (): HTMLElement | null => document.getElementById("item-page");
const panelOf = (): HTMLElement | null => document.getElementById("thread-panel");

/** The panel's key on this page: the Item it is about, and where its routes are. */
function keyOf(panel: HTMLElement): string | null {
  const key = panel.dataset["thread"];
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

/** Folds or opens the panel. Opening puts the caret where the owner's next words go. */
function fold(panel: HTMLElement, folded: boolean): void {
  paint(panel, folded);
  if (!folded) panel.querySelector<HTMLTextAreaElement>("[data-thread-input]")?.focus();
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
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, cap(input))}px`;
}

/** The send button is off while there is nothing to send, or while the run owns the turn. */
function syncSend(input: HTMLTextAreaElement): void {
  const send = input.parentElement?.querySelector<HTMLButtonElement>("[data-thread-send]") ?? null;
  if (send) send.disabled = input.value.trim() === "" || input.disabled;
}

/** Puts what the server said in the composer's note, where the run's next words will replace it. */
function say(panel: HTMLElement, words: string): void {
  const note = panel.querySelector<HTMLElement>(".thread-note");
  if (note) note.textContent = words;
}

/** A POST the server refused or the browser could not send says the same thing: nothing ran. */
async function post(panel: HTMLElement, path: string, body: unknown): Promise<boolean> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (error) {
    say(panel, error instanceof Error ? error.message : String(error));
    return false;
  }
  if (!response.ok) {
    say(panel, (await response.text()) || "The message did not start a turn.");
    return false;
  }
  return true;
}

/** The composer's Enter: the message is sent, and the page reads back what the run does with it. */
async function send(input: HTMLTextAreaElement): Promise<void> {
  const panel = input.closest<HTMLElement>(".thread-panel");
  const path = panel?.dataset["threadPoll"];
  const text = input.value.trim();
  if (!panel || !path || text === "") return;
  input.disabled = true;
  syncSend(input);
  if (!(await post(panel, `${path}/messages`, { text }))) {
    input.disabled = false;
    syncSend(input);
    return;
  }
  location.reload();
}

/** One option of the open question: the answer is the option's label, and it is sent as it is. */
async function answer(option: HTMLButtonElement): Promise<void> {
  const panel = option.closest<HTMLElement>(".thread-panel");
  const path = panel?.dataset["threadPoll"];
  const question = option.dataset["threadAnswer"];
  const label = option.dataset["threadLabel"];
  if (!panel || !path || question === undefined || label === undefined) return;
  for (const one of panel.querySelectorAll<HTMLButtonElement>(".thread-option")) one.disabled = true;
  if (!(await post(panel, `${path}/answer`, { answers: { [question]: label } }))) {
    for (const one of panel.querySelectorAll<HTMLButtonElement>(".thread-option")) one.disabled = false;
    return;
  }
  location.reload();
}

/** Copy: the resume command, ready to paste in a terminal. */
async function copy(button: HTMLButtonElement): Promise<void> {
  const command = button.dataset["threadCopy"];
  if (!command) return;
  try {
    await navigator.clipboard.writeText(command);
    button.textContent = "Copied";
  } catch {
    // a page without the clipboard API leaves the command where the owner can select it
  }
}

/** Where the Thread stands, as the page last rendered it, or null when the server cannot say. */
async function stateOf(path: string): Promise<string | null> {
  const response = await fetch(path).catch(() => null);
  if (!response?.ok) return null;
  return ((await response.json()) as { state: string }).state;
}

/**
 * Follows a Thread that is running or waiting: the state it moves to is the page's news, so a page
 * read in the middle of a turn ends up showing the turn's end without the owner asking again.
 */
async function follow(panel: HTMLElement): Promise<void> {
  const path = panel.dataset["threadPoll"];
  const state = panel.dataset["threadState"];
  if (!path || (state !== "running" && state !== "waiting")) return;
  for (;;) {
    const next: string | null = await stateOf(path).catch(() => null);
    if (next !== state) {
      location.reload();
      return;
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
  void follow(panel);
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
    if (!input.disabled) void send(input);
  });

  // The script runs before the page body is parsed: the rendered Thread is read once it is.
  document.addEventListener("DOMContentLoaded", resumeThread);
}
