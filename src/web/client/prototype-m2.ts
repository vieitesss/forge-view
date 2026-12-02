// PROTOTYPE (M2 Thread + Handoff): the browser half of the fake Thread. It types out a streaming
// answer, folds the docked panel, opens the drawer, copies the resume command and walks the
// variants with ← and →. Nothing here fetches: no SDK call, no POST, nothing stored.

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

/** The pinned bar's own height, which the drawer and the switcher stand on in variant C. */
function syncBar(): void {
  const shell = page();
  const bar = shell?.querySelector<HTMLElement>(".proto-bar-composer") ?? null;
  if (!shell || !bar) return;
  shell.style.setProperty("--proto-bar-h", `${bar.offsetHeight}px`);
}

/** Starts every streamed answer on the page: at load, and again when a streamed Item replaces it. */
export function mountPrototype(): void {
  syncBar();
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

/** The docked panel folds to a rail and back: the Item never moves while it does. */
function fold(panel: HTMLElement, collapsed: boolean): void {
  panel.toggleAttribute("data-proto-collapsed", collapsed);
}

/** The drawer slides over the content, and takes the keyboard's focus with it. */
function drawer(open: boolean): void {
  const shell = page();
  if (shell === null) return;
  shell.toggleAttribute("data-proto-open", open);
  const toggle = shell.querySelector<HTMLElement>("[data-proto-drawer-toggle]");
  toggle?.setAttribute("aria-expanded", String(open));
  if (open) shell.querySelector<HTMLElement>("[data-proto-input]")?.focus();
}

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
  window.addEventListener("resize", syncBar);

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
    if (button.dataset["protoCollapse"] !== undefined) {
      const panel = button.closest<HTMLElement>("[data-proto-panel]");
      if (panel) fold(panel, true);
      return;
    }
    if (button.dataset["protoExpand"] !== undefined) {
      const panel = button.closest<HTMLElement>("[data-proto-panel]");
      if (panel) fold(panel, false);
      return;
    }
    if (button.dataset["protoDrawerToggle"] !== undefined) {
      drawer(!(page()?.hasAttribute("data-proto-open") ?? false));
      return;
    }
    if (button.dataset["protoDrawerClose"] !== undefined) {
      drawer(false);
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
    if (event.key === "Escape" && page()?.hasAttribute("data-proto-open")) {
      drawer(false);
      return;
    }
    if (inField(event.target)) return;
    if (event.key === "ArrowLeft") walk(-1);
    if (event.key === "ArrowRight") walk(1);
  });
}
