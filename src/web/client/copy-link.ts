// The page's GitHub link, copied: ⌘⇧Y — Ctrl+Shift+Y off macOS, the way ⌘⇧H goes Home. The URL is
// the one the page already renders, marked `data-gh-link` server-side, so a pull request's
// /pull/N stays its own link and the page's location hash never enters it.

import { chordContext, isChord } from "./chord.ts";

/** How long the toast stays: long enough to read a URL, short enough to be out of the way. */
const TOAST_MS = 2000;

export function installCopyLink(): void {
  const modal = document.getElementById("search-modal") as HTMLDialogElement | null;

  /**
   * The app's one toast: `role="status"` so it is announced without taking focus, replaced by the
   * next press, and gone after a couple of seconds. The timer hiding it is this install's own.
   */
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  const toast = (message: string, url: string | null): void => {
    const existing = document.getElementById("toast");
    const shown = existing ?? document.createElement("div");
    shown.textContent = message;
    if (url) {
      const code = document.createElement("code");
      code.textContent = url;
      shown.append(code);
    }
    if (!existing) {
      shown.setAttribute("id", "toast");
      shown.setAttribute("role", "status");
      document.body.append(shown);
    }
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => shown.remove(), TOAST_MS);
  };

  /** Copy the page's link, then say how it went: the write is the browser's, its refusal the one failure. */
  const copy = async (url: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(url);
      toast("Copied GitHub link", url);
    } catch {
      toast("Couldn't copy the GitHub link", null);
    }
  };

  document.addEventListener("keydown", (event) => {
    // A page with no GitHub link (Home) keeps the key: the chord does nothing there.
    const marked = isChord(chordContext(event, modal?.open === true), "y");
    const url = marked ? document.querySelector("[data-gh-link]")?.getAttribute("href") : null;
    if (!url) return;
    event.preventDefault(); // the page claims the chord before the browser where it allows it
    void copy(url);
  });
}
