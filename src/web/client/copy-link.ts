// The page's GitHub link, copied: ⌘⇧Y — Ctrl+Shift+Y off macOS, the way ⌘⇧H goes Home. The URL is
// the one the page already renders, marked `data-gh-link` server-side, so a pull request's
// /pull/N stays its own link and the page's location hash never enters it.

import { chordContext, isChord } from "./chord.ts";
import { showToast } from "./toast.ts";

export function installCopyLink(): void {
  const modal = document.getElementById("search-modal") as HTMLDialogElement | null;

  /** Copy the page's link, then say how it went: the write is the browser's, its refusal the one failure. */
  const copy = async (url: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(url);
      showToast("Copied GitHub link", url);
    } catch {
      showToast("Couldn't copy the GitHub link");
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
