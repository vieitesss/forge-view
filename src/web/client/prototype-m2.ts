// PROTOTYPE (M2 Thread + Handoff): the browser half of the fake Thread. It types out a streaming
// answer, folds and unfolds the docked panel (one click, or `\`), remembers that fold in this
// browser alone, copies the resume command and walks the variants with ← and →. Nothing here
// fetches: no SDK call, no POST, nothing sent anywhere.

/** A streamed answer types a word at a time, so the streaming state reads as streaming. */
const WORD_MS = 26;
/** What the streaming state says once the last word has landed. */
const STREAMED = "done";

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

/** The fold each variant was last left in, in this browser only: a prototype's own memory. */
const STORE = "proto-m2.collapsed";

/** Starts every streamed answer on the page, and the Thread's fold: at load, and again when a streamed Item replaces it. */
export function mountPrototype(): void {
  hydrate();
  for (const node of document.querySelectorAll<HTMLElement>("[data-proto-stream]")) typeOut(node);
}

/** The one Thread on the page, whatever chrome a variant wrapped it in. */
const page = (): HTMLElement | null => document.getElementById("item-page");

/** The transcript's list, where a locally sent question lands. */
const turns = (): HTMLElement | null => page()?.querySelector<HTMLElement>("[data-proto-turns]") ?? null;

/** The composer nearest a node: the box whose question it answers. */
const composerOf = (node: Element | null): HTMLElement | null => node?.closest<HTMLElement>("[data-proto-compose]") ?? null;

/**
 * Ask: the question is written into the transcript on this page only, and the box clears. The
 * prototype sends nothing, which is what the note above the verb says.
 */
function ask(button: HTMLButtonElement): void {
  const composer = composerOf(button);
  const input = composer?.querySelector<HTMLTextAreaElement>("[data-proto-input]") ?? null;
  const text = input?.value.trim() ?? "";
  if (text === "") return;
  const list = turns();
  const note = composer?.querySelector<HTMLElement>(".proto-note") ?? null;
  if (list === null) {
    if (note) note.textContent = "PROTOTYPE: nothing is sent.";
    return;
  }
  const turn = document.createElement("li");
  turn.className = "proto-turn proto-owner";
  const who = document.createElement("div");
  who.className = "proto-who";
  who.textContent = "You";
  const bubble = document.createElement("div");
  bubble.className = "proto-bubble";
  bubble.textContent = text;
  turn.append(who, bubble);
  list.append(turn);
  if (input) input.value = "";
  if (note) note.textContent = "PROTOTYPE: kept on this page only — nothing is sent.";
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
 * The collapsed control's one job: paint the fold the stylesheet reads, and tell every copy of
 * the button (B2 keeps one in the panel's head and one floating) what pressing it will do. The
 * tooltip names the keystroke that does the same thing.
 */
function paint(shell: HTMLElement, folded: boolean): void {
  shell.toggleAttribute("data-proto-collapsed", folded);
  const words = `${folded ? "Open" : "Collapse"} the Thread`;
  for (const button of shell.querySelectorAll<HTMLElement>("[data-proto-toggle]")) {
    button.setAttribute("aria-expanded", String(!folded));
    button.setAttribute("aria-label", words);
    button.setAttribute("title", `${words} (\\)`);
  }
}

/** The fold this browser last left this variant in, or null when it has never said. */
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

/** One click, or one keystroke: the panel folds or unfolds, and the Item takes the width it frees. */
function fold(folded: boolean): void {
  const shell = page();
  if (shell === null || shell.dataset["proto"] === undefined) return;
  paint(shell, folded);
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

/** ← and → walk the variants, unless the keystroke belongs to something the owner is typing in. */
function walk(step: -1 | 1): void {
  const link = page()?.querySelector<HTMLAnchorElement>(step === 1 ? "[data-proto-next]" : "[data-proto-prev]");
  if (link?.href) location.href = link.href;
}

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
    if (button.dataset["protoSend"] !== undefined) return ask(button);
    if (button.dataset["protoOption"] !== undefined) return choose(button);
    if (button.dataset["protoCopy"] !== undefined) {
      void copy(button);
      return;
    }
    if (button.dataset["protoToggle"] !== undefined) {
      fold(!isFolded());
      return;
    }
    if (button.dataset["protoHandoff"] !== undefined) {
      const note = button.closest(".proto-handoff-verb")?.querySelector<HTMLElement>("[data-proto-handoff-note]");
      if (note) note.textContent = "PROTOTYPE: writes nothing.";
    }
  });

  // The state picker is a list of URLs: choosing one is a plain navigation, so a shared link
  // carries both the variant and the fake state.
  document.addEventListener("change", (event) => {
    const select = (event.target as Element | null)?.closest<HTMLSelectElement>("[data-proto-state]");
    if (select?.value) location.href = select.value;
  });

  document.addEventListener("keydown", (event) => {
    if (inField(event.target)) return;
    // `\` folds the Thread from anywhere else on the page, and the toggle's tooltip says so.
    if (event.key === "\\") {
      fold(!isFolded());
      return;
    }
    if (event.key === "ArrowLeft") walk(-1);
    if (event.key === "ArrowRight") walk(1);
  });
}
