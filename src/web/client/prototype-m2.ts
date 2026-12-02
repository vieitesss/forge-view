// PROTOTYPE (M2 Thread + Handoff): the browser half of the fake Thread. It types out a streaming
// answer, opens and closes the docked panel from the Agent button (one click, ⌘⇧K, or `\`),
// remembers that fold in this browser alone, runs a sent slash command's fake run into the
// conversation, copies the resume command. Nothing here fetches: no SDK call, no POST, nothing
// sent anywhere.

/** A streamed answer types a word at a time, so the streaming state reads as streaming. */
const WORD_MS = 26;
/** What the streaming state says once the last word has landed. */
const STREAMED = "done";
/** How long a verb's fake run says it is running before it says how it ended. */
const RUN_MS = 1200;
/** What the composer says once a message has landed: this page keeps it and nothing leaves. */
const SENT = "PROTOTYPE: kept on this page only — nothing is sent.";

/** A keydown as the Thread chord reads it: the browser's own fields, and nothing else. */
export interface AgentKeyContext {
  /** `event.key`. */
  key: string;
  /** `event.metaKey`. */
  metaKey: boolean;
  /** `event.ctrlKey`: the ⌘ stand-in off macOS. */
  ctrlKey: boolean;
  /** `event.altKey`: Alt is held, so this is another shortcut. */
  altKey: boolean;
  /** `event.shiftKey`. */
  shiftKey: boolean;
  /** The key belongs to an IME composition (`event.isComposing`, or `keyCode` 229). */
  composing: boolean;
  /** The key is a hold's auto-repeat, not a fresh press. */
  repeat: boolean;
}

/**
 * Whether this keydown is the Thread chord: ⌘⇧K, or Ctrl+Shift+K off macOS. It fires in a text
 * field too, because a chord types nothing — `\` is the keystroke that waits for a field to end.
 */
export function agentKey({ key, metaKey, ctrlKey, altKey, shiftKey, composing, repeat }: AgentKeyContext): boolean {
  if (composing || repeat) return false;
  return !altKey && shiftKey && (metaKey || ctrlKey) && key.toLowerCase() === "k";
}

/** The elements already typing, so a section that arrives twice does not restart one. */
const typing = new WeakSet<HTMLElement>();

const calm = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Types one streamed answer out. The server sends the whole text, so a page whose script never
 * runs still reads; this only takes it away again to give it back a word at a time.
 */
function typeOut(node: HTMLElement): void {
  if (typing.has(node) || calm()) return;
  typing.add(node);
  const full = node.textContent ?? "";
  const words = full.split(" ");
  const live = node.closest(".proto-turn")?.querySelector<HTMLElement>("[data-proto-live]") ?? null;
  const caret = node.parentElement?.querySelector<HTMLElement>("[data-proto-caret]") ?? null;
  node.textContent = "";
  let at = 0;
  const timer = setInterval(() => {
    node.textContent = words.slice(0, ++at).join(" ");
    if (at < words.length) return;
    clearInterval(timer);
    caret?.remove();
    if (live) {
      live.textContent = STREAMED;
      live.classList.remove("proto-live");
    }
  }, WORD_MS);
}

/** The fold the browser was last left in, in this browser only: a prototype's own memory. */
const STORE = "proto-m2.collapsed";

/** Starts every streamed answer on the page, and the Thread's fold: at load, and again when a streamed Item replaces it. */
export function mountPrototype(): void {
  hydrate();
  for (const node of document.querySelectorAll<HTMLElement>("[data-proto-stream]")) typeOut(node);
}

/** The one Thread on the page. */
const page = (): HTMLElement | null => document.getElementById("item-page");

/** The transcript's list, where a sent question or a run's status lands. */
const turns = (): HTMLElement | null => page()?.querySelector<HTMLElement>("[data-proto-turns]") ?? null;

/** The conversation is the one scrolling region: a new turn should be the one on screen. */
function toBottom(): void {
  const body = page()?.querySelector<HTMLElement>(".proto-body");
  if (body) body.scrollTop = body.scrollHeight;
}

/**
 * Puts a turn at the end of the conversation, and takes the "no questions yet" stand-in away with
 * it. False when there is no conversation to land in, which is the caller's cue to say so.
 */
function appendTurn(turn: HTMLElement): boolean {
  const list = turns();
  if (list === null) return false;
  page()?.querySelector(".proto-empty")?.remove();
  list.append(turn);
  toBottom();
  return true;
}

/** The composer nearest a node: the box whose question it answers. */
const composerOf = (node: Element | null): HTMLElement | null => node?.closest<HTMLElement>("[data-proto-compose]") ?? null;

/** The send button of the box this textarea sits in. */
const sendOf = (input: HTMLTextAreaElement): HTMLButtonElement | null =>
  composerOf(input)?.querySelector<HTMLButtonElement>("[data-proto-send]") ?? null;

/**
 * The prompt box follows what it holds: one line at rest, taller as the text grows, and no taller
 * than the stylesheet allows (`max-height: 12em`, eight lines) where the textarea scrolls instead.
 * The send button is off while there is nothing to send.
 */
function measure(input: HTMLTextAreaElement): void {
  const send = sendOf(input);
  if (send !== null) send.disabled = input.value.trim() === "";
  input.style.height = "auto";
  input.style.height = `${input.scrollHeight}px`;
}

/** One turn's name line: who said it, and when. */
function whoLine(label: string, at = "now"): HTMLElement {
  const who = document.createElement("div");
  who.className = "proto-who";
  who.textContent = label;
  const time = document.createElement("span");
  time.className = "muted";
  time.textContent = at;
  who.append(" ", time);
  return who;
}

/** The verbs the composer carries, in the order the Item offers them. */
const verbsOf = (composer: HTMLElement | null): HTMLElement[] => [...(composer?.querySelectorAll<HTMLElement>("[data-proto-verb]") ?? [])];

/** A verb can run once what it waits for exists: Handoff needs a message to hand over. */
const ready = (verb: HTMLElement): boolean => verb.dataset["protoNeeds"] !== "message" || (turns()?.children.length ?? 0) > 0;

/** A line the Thread answers with, with no run behind it. */
function saysLine(text: string): HTMLElement {
  const turn = document.createElement("li");
  turn.className = "proto-turn proto-agent";
  const line = document.createElement("p");
  line.className = "proto-run-line";
  line.textContent = text;
  turn.append(whoLine("Agent"), line);
  return turn;
}

/**
 * A sent slash command: its fake run lands in the conversation, the way the old pills' runs did. A
 * name this Item does not offer — or one with nothing to work on yet — answers with the ones there.
 */
function command(composer: HTMLElement | null, text: string): void {
  const name = text.split(/\s+/)[0] ?? "";
  const verbs = verbsOf(composer);
  const chosen = verbs.find((verb) => verb.dataset["protoCommand"] === name);
  if (chosen !== undefined && ready(chosen)) return run(chosen);
  const offers = verbs.filter(ready).map((verb) => verb.dataset["protoCommand"] ?? "");
  appendTurn(saysLine(offers.length ? `${name} is not available here. Try ${offers.join(", ")}.` : `${name} is not available here, and this Item has no commands.`));
}

/**
 * Send: what the owner typed is written into the transcript on this page only, and the box clears.
 * A slash command is the Thread's verb, so its fake run follows the message in.
 */
function ask(button: HTMLButtonElement): void {
  const composer = composerOf(button);
  const input = composer?.querySelector<HTMLTextAreaElement>("[data-proto-input]") ?? null;
  const text = input?.value.trim() ?? "";
  if (text === "") return;
  const note = composer?.querySelector<HTMLElement>(".proto-note") ?? null;
  const turn = document.createElement("li");
  turn.className = "proto-turn proto-owner";
  const bubble = document.createElement("div");
  bubble.className = "proto-bubble";
  bubble.textContent = text;
  turn.append(whoLine("You"), bubble);
  if (!appendTurn(turn)) {
    if (note) note.textContent = "PROTOTYPE: nothing is sent.";
    return;
  }
  if (input) {
    input.value = "";
    measure(input);
  }
  if (note) note.textContent = SENT;
  if (text.startsWith("/")) command(composer, text);
}

/** The document a done Handoff wrote, shown as the path it would be opened from. */
function pathLine(path: string): HTMLElement {
  const line = document.createElement("p");
  line.className = "proto-path";
  const code = document.createElement("code");
  code.textContent = path;
  line.append(code);
  return line;
}

/** The command that resumes the Agent Session in a terminal, and the button that copies it. */
function commandRow(resume: string): HTMLElement {
  const row = document.createElement("div");
  row.className = "proto-command";
  const code = document.createElement("code");
  code.textContent = resume;
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "proto-copy";
  copy.dataset["protoCopy"] = resume;
  copy.textContent = "Copy";
  row.append(code, copy);
  return row;
}

/**
 * The dot the Agent button wears while the Thread is not idle, and what it says there. An idle
 * Thread wears none: no dot, and no room kept for one.
 */
const DOT_WORDS = { running: "running", blocked: "blocked" } as const;

/** Puts the Thread's dot on every Agent button, or takes it away so the button reads plain again. */
function wear(tone: keyof typeof DOT_WORDS | null): void {
  for (const button of page()?.querySelectorAll<HTMLElement>("[data-proto-toggle]") ?? []) {
    button.querySelector(".proto-dot")?.remove();
    if (tone === null) continue;
    const dot = document.createElement("span");
    dot.className = `proto-dot ${tone}`;
    dot.setAttribute("role", "img");
    dot.setAttribute("aria-label", `Thread ${DOT_WORDS[tone]}`);
    dot.setAttribute("title", `Thread ${DOT_WORDS[tone]}`);
    button.append(dot);
  }
}

/**
 * A verb's run. The verb carries the whole fake: what it will say it did, and whether it ended done
 * or blocked. It lands in the conversation as one status line that starts running and then says how
 * it ended, so the panel shows the run the way a real Thread would — and the Agent button wears the
 * same status while the run is under way.
 */
function run(verb: HTMLElement): void {
  const data = verb.dataset;
  const label = data["protoLabel"] ?? "Run";
  const says = data["protoSays"] ?? "";
  const blocked = data["protoOutcome"] === "blocked";
  const path = data["protoPath"] ?? null;
  const resume = data["protoResume"] ?? null;
  const turn = document.createElement("li");
  turn.className = "proto-turn proto-agent";
  const line = document.createElement("p");
  line.className = "proto-run-line running";
  line.textContent = `${label}: running…`;
  turn.append(whoLine("Agent"), line);
  if (!appendTurn(turn)) return;
  wear("running");
  setTimeout(() => {
    line.className = `proto-run-line ${blocked ? "blocked" : "done"}`;
    line.textContent = `${label}: ${blocked ? "blocked" : "done"}`;
    const said = document.createElement("p");
    said.className = "proto-note";
    said.textContent = says;
    turn.append(said);
    if (path) turn.append(pathLine(path));
    if (resume) turn.append(commandRow(resume));
    wear(blocked ? "blocked" : null);
    toBottom();
  }, RUN_MS);
}

/** One AskUserQuestion option: the answer is chosen on the site, and only one can be. */
function choose(button: HTMLButtonElement): void {
  const group = button.closest("[data-proto-options]");
  const chosen = button.closest(".proto-turn")?.querySelector<HTMLElement>("[data-proto-chosen]") ?? null;
  for (const other of group?.querySelectorAll(".proto-option") ?? []) other.classList.remove("chosen");
  button.classList.add("chosen");
  if (chosen) chosen.textContent = `Answered on the site: ${button.textContent?.trim() ?? ""}`;
}

/** Copy: the resume command, so the owner can take the Agent Session over in a terminal. */
async function copy(button: HTMLButtonElement): Promise<void> {
  const value = button.dataset["protoCopy"] ?? "";
  const said = button.textContent;
  try {
    await navigator.clipboard.writeText(value);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Select it";
  }
  setTimeout(() => {
    button.textContent = said;
  }, 1400);
}

/**
 * The Agent button's one job: paint the fold the stylesheet reads, and say what pressing it will
 * do next. The tooltip names the chord that does the same thing.
 */
function paint(shell: HTMLElement, folded: boolean): void {
  shell.toggleAttribute("data-proto-collapsed", folded);
  const words = `${folded ? "Open" : "Collapse"} the Thread`;
  for (const button of shell.querySelectorAll<HTMLElement>("[data-proto-toggle]")) {
    button.setAttribute("aria-expanded", String(!folded));
    button.setAttribute("aria-label", words);
    button.setAttribute("title", `${words} (⌘⇧K)`);
  }
}

/** Opening the panel puts the caret where the owner types: the composer's box. */
function focusComposer(): void {
  page()?.querySelector<HTMLTextAreaElement>("[data-proto-input]")?.focus();
}

/** The fold this browser last left the panel in, or null when it has never said. */
function saved(shell: HTMLElement): boolean | null {
  try {
    const one = localStorage.getItem(`${STORE}.${shell.dataset["proto"] ?? ""}`);
    return one === null ? null : one === "1";
  } catch {
    return null;
  }
}

/** Keeps the fold across reloads; a browser that refuses storage still folds, it just forgets. */
function remember(shell: HTMLElement, folded: boolean): void {
  try {
    localStorage.setItem(`${STORE}.${shell.dataset["proto"] ?? ""}`, folded ? "1" : "0");
  } catch {
    // nothing to remember it with.
  }
}

/** One click, one keystroke: the panel folds or unfolds, and the Item takes the width it frees. */
function fold(folded: boolean): void {
  const shell = page();
  if (shell === null || shell.dataset["proto"] === undefined) return;
  paint(shell, folded);
  if (!folded) focusComposer();
  // An Item with no Thread yet always starts folded, so it has no fold of its own to keep.
  if (shell.dataset["protoState"] !== "empty") remember(shell, folded);
}

/** On load: the stored fold, except that an Item with no Thread yet starts folded regardless. */
function hydrate(): void {
  const shell = page();
  if (shell === null || shell.dataset["proto"] === undefined) return;
  const mine = shell.dataset["protoState"] === "empty" ? null : saved(shell);
  paint(shell, mine ?? shell.hasAttribute("data-proto-collapsed"));
}

/** Whether the panel is folded right now. */
const isFolded = (): boolean => page()?.hasAttribute("data-proto-collapsed") ?? false;

const inField = (target: EventTarget | null): boolean => {
  const node = target as Element | null;
  if (node === null) return false;
  if (node.closest("input, textarea, select, [contenteditable]")) return true;
  const active = document.activeElement;
  return active !== null && active !== document.body && active.closest("input, textarea, select, [contenteditable]") !== null;
};

/** The handlers, delegated once: a Thread that streams in later is covered by the same ones. */
export function installPrototype(): void {
  document.addEventListener("DOMContentLoaded", mountPrototype);

  document.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const button = target?.closest<HTMLButtonElement>("button");
    if (!button || button.disabled) return;
    if (button.dataset["protoToggle"] !== undefined) return fold(!isFolded());
    if (button.dataset["protoSend"] !== undefined) return ask(button);
    if (button.dataset["protoOption"] !== undefined) return choose(button);
    if (button.dataset["protoCopy"] !== undefined) void copy(button);
  });

  // The state picker is a list of URLs: choosing one is a plain navigation, so a shared link
  // carries the fake state.
  document.addEventListener("change", (event) => {
    const select = (event.target as Element | null)?.closest<HTMLSelectElement>("[data-proto-state]");
    if (select?.value) location.href = select.value;
  });

  document.addEventListener("input", (event) => {
    const input = event.target as HTMLTextAreaElement | null;
    if (input?.dataset["protoInput"] !== undefined) measure(input);
  });

  document.addEventListener("keydown", (event) => {
    // The chord is the panel's own, and it fires in a text field too: a chord types nothing.
    if (agentKey({
      key: event.key,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      composing: event.isComposing || event.keyCode === 229,
      repeat: event.repeat,
    })) {
      event.preventDefault(); // the page claims the chord before the browser where it allows it
      fold(!isFolded());
      return;
    }
    // Enter sends from the prompt box, Shift+Enter breaks the line: the box behaves like a chat's.
    const field = event.target as HTMLTextAreaElement | null;
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && field !== null && field.dataset["protoInput"] !== undefined) {
      event.preventDefault();
      const send = sendOf(field);
      if (send !== null && !send.disabled) ask(send);
      return;
    }
    // `\` folds the Thread from anywhere else on the page, and the button's tooltip says so.
    if (event.key === "\\" && !inField(event.target)) fold(!isFolded());
  });
}
