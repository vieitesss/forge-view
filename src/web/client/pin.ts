// The owner's pins: the Issue page's Pin toggle, its `p` key, and Home's Unpin button. Handlers
// are delegated on document, so a row or a header that streams in later is live the moment it lands.

import { isComposing, isFreshPress, type ChordContext } from "./chord.ts";
import { showToast } from "./toast.ts";

const PIN_FAILED = "Could not pin the Issue";
const UNPIN_FAILED = "Could not unpin the Issue";

/** The elements that take a key as text: there, `p` is a letter and not the shortcut. */
const TEXT_ENTRY = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";

/** One keydown as the `p` shortcut reads it: the letter with its modifiers, and the shared guards. */
export interface PinKeyContext extends Omit<ChordContext, "shiftKey"> {
  /** The keydown landed in something that takes the key as text. */
  textEntry: boolean;
}

/** Whether this keydown toggles the page's Pin toggle: a bare `p`, with nothing typing and nothing open. */
export function isPinKey({ key, metaKey, ctrlKey, altKey, textEntry, ...guards }: PinKeyContext): boolean {
  if (!isFreshPress(guards)) return false;
  return !metaKey && !ctrlKey && !altKey && !textEntry && key.toLowerCase() === "p";
}

/** Whether `target` takes the key as text. */
const takesText = (target: EventTarget | null): boolean => ((target as Element | null)?.closest?.(TEXT_ENTRY) ?? null) !== null;

/** The shortcut's view of one keydown, with the Search picker's state the page knows. */
const pinKeyContext = (event: KeyboardEvent, searchOpen: boolean): PinKeyContext => ({
  key: event.key,
  metaKey: event.metaKey,
  ctrlKey: event.ctrlKey,
  altKey: event.altKey,
  textEntry: takesText(event.target),
  searchOpen,
  composing: isComposing(event),
  repeat: event.repeat,
});

/** The toggle's state, on the page: the pressed attribute is the one source both reads share. */
const setPinned = (button: HTMLButtonElement, pinned: boolean): void => {
  button.setAttribute("aria-pressed", pinned ? "true" : "false");
  button.title = pinned ? "Unpin from home" : "Pin to home";
  button.textContent = pinned ? "Pinned" : "Pin";
};

/**
 * One request to the pin route. Answers the sentence to show, or null when it went through: the
 * route says nothing on success, and answers a refusal with the owner's own words.
 */
async function write(path: string, method: "POST" | "DELETE", failed: string): Promise<string | null> {
  try {
    const response = await fetch(path, { method });
    if (response.ok) return null;
    // A refusal — a 404 or a 409 — carries its sentence; a 403 or a fault says nothing to the owner.
    return response.status === 404 || response.status === 409 ? (await response.text()).trim() || failed : failed;
  } catch {
    return failed;
  }
}

/** The Pin toggle: a POST to pin, a DELETE to unpin, and the button flips where it stands. */
async function toggle(button: HTMLButtonElement): Promise<void> {
  const [repo, number] = (button.dataset["pin"] ?? "").split("#");
  if (!repo || !number) return;
  const pinned = button.getAttribute("aria-pressed") === "true";
  button.disabled = true;
  const refusal = await write(`/api/pin/${repo}/${number}`, pinned ? "DELETE" : "POST", pinned ? UNPIN_FAILED : PIN_FAILED);
  button.disabled = false;
  if (refusal !== null) {
    showToast(refusal);
    return;
  }
  setPinned(button, !pinned);
}

/**
 * After an unpin: the row goes, then a section left with no rows and no error, then Home's empty
 * line when no section is left at all. Neither the empty line nor the sections are Home's alone, so
 * each is asked for before it is touched; the sentence is the server's, read off the page.
 */
function dropRow(row: HTMLElement): void {
  const section = row.closest<HTMLElement>("[data-repo]");
  row.remove();
  if (section && !section.querySelector(".pr-row") && !section.querySelector(".repo-error")) section.remove();
  if (document.querySelector("[data-repo]")) return;
  const empty = document.getElementById("home-empty");
  const said = empty?.dataset["empty"];
  if (empty && said) empty.textContent = said;
}

/** Home's Unpin button: one DELETE, no confirmation, and the row leaves with it. */
async function unpin(button: HTMLButtonElement): Promise<void> {
  const [repo, number] = (button.dataset["unpin"] ?? "").split("#");
  if (!repo || !number) return;
  button.disabled = true;
  const refusal = await write(`/api/pin/${repo}/${number}`, "DELETE", UNPIN_FAILED);
  button.disabled = false;
  if (refusal !== null) {
    showToast(refusal);
    return;
  }
  const row = button.closest<HTMLElement>(".pr-row");
  if (row) dropRow(row);
}

export function installPin(): void {
  document.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const pinned = target?.closest<HTMLButtonElement>("button[data-pin]");
    if (pinned) {
      if (!pinned.disabled) void toggle(pinned);
      return;
    }
    const unpinned = target?.closest<HTMLButtonElement>("button[data-unpin]");
    if (unpinned && !unpinned.disabled) void unpin(unpinned);
  });

  document.addEventListener("keydown", (event) => {
    const search = document.getElementById("search-modal") as HTMLDialogElement | null;
    if (!isPinKey(pinKeyContext(event, search?.open === true))) return;
    const button = document.querySelector<HTMLButtonElement>("button[data-pin]");
    if (!button || button.disabled) return;
    void toggle(button);
  });
}
