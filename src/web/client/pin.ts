// The owner's pins: the Issue page's Pin toggle, its `p` key, and Home's Unpin button. Handlers
// are delegated on document, so a row or a header that streams in later is live the moment it lands.

import { showToast } from "./toast.ts";

/** What a refused pin says in the toast: the route answers with the store's own words. */
const REFUSED: Record<string, string> = {
  untracked: "This is not a Tracked Repository",
  missing: "This Issue is not known yet",
  "not-an-issue": "Only an Issue can be pinned",
  closed: "A closed Issue cannot be pinned",
};

const PIN_FAILED = "Could not pin the Issue";
const UNPIN_FAILED = "Could not unpin the Issue";

/** What Home says once its last section is gone. */
const NOTHING = "No In-flight PRs or Pinned Issues in any Tracked Repository.";

/** The elements that take a key as text: there, `p` is a letter and not the shortcut. */
const TEXT_ENTRY = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";

/** The button's state, on the page: the pressed attribute is the one source both reads share. */
const setPinned = (button: HTMLButtonElement, pinned: boolean): void => {
  button.setAttribute("aria-pressed", pinned ? "true" : "false");
  button.textContent = pinned ? "Pinned" : "Pin";
};

/**
 * One request to the pin route. Answers the refusal's words, or null when it went through; the
 * route says nothing on success, so an empty body is only ever a failure's.
 */
async function write(path: string, method: "POST" | "DELETE", failed: string): Promise<string | null> {
  try {
    const response = await fetch(path, { method });
    if (response.ok) return null;
    return REFUSED[(await response.text()).trim()] ?? failed;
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
 * each is asked for before it is touched.
 */
function dropRow(row: HTMLElement): void {
  const section = row.closest<HTMLElement>("[data-repo]");
  row.remove();
  if (section && !section.querySelector(".pr-row") && !section.querySelector(".repo-error")) section.remove();
  if (document.querySelector("[data-repo]")) return;
  const empty = document.getElementById("home-empty");
  if (empty) empty.textContent = NOTHING;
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
    if (event.key.toLowerCase() !== "p" || event.metaKey || event.ctrlKey || event.altKey) return;
    if ((event.target as Element | null)?.closest(TEXT_ENTRY)) return;
    const search = document.getElementById("search-modal") as HTMLDialogElement | null;
    if (search?.open) return;
    const button = document.querySelector<HTMLButtonElement>("button[data-pin]");
    if (!button || button.disabled) return;
    void toggle(button);
  });
}
