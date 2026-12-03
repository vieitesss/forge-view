// The page's GitHub link, copied: ⌘⇧Y — Ctrl+Shift+Y off macOS, the way ⌘⇧H goes Home. The URL is
// the one the page already renders, marked `data-gh-link` server-side, so a pull request's
// /pull/N stays its own link and the page's location hash never enters it.

export interface CopyLinkKeyContext {
  /** `event.key`. */
  key: string;
  /** `event.metaKey`: ⌘ is held. */
  metaKey: boolean;
  /** `event.ctrlKey`: the ⌘ stand-in off macOS, and the browser's own Ctrl chord. */
  ctrlKey: boolean;
  /** `event.altKey`: Alt is held, so this is another shortcut and not this chord. */
  altKey: boolean;
  /** `event.shiftKey`. */
  shiftKey: boolean;
  /** The Search picker is open. */
  searchOpen: boolean;
  /** The key belongs to an IME composition (`event.isComposing`, or `keyCode` 229). */
  composing: boolean;
  /** The key is a hold's auto-repeat, not a fresh press. */
  repeat: boolean;
}

/** Whether this keydown is the copy chord. It fires in a text field too: a chord types nothing. */
export function copyLinkKey({ key, metaKey, ctrlKey, altKey, shiftKey, searchOpen, composing, repeat }: CopyLinkKeyContext): boolean {
  if (searchOpen || composing || repeat) return false;
  return !altKey && shiftKey && (metaKey || ctrlKey) && key.toLowerCase() === "y";
}

/** How long the toast stays: long enough to read a URL, short enough to be out of the way. */
const TOAST_MS = 2000;

let toastTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * The app's one toast: `role="status"` so it is announced without taking focus, replaced by the
 * next press, and gone after a couple of seconds.
 */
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

export function installCopyLink(): void {
  const modal = document.getElementById("search-modal") as HTMLDialogElement | null;
  document.addEventListener("keydown", (event) => {
    const fires = copyLinkKey({
      key: event.key,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      searchOpen: modal?.open === true,
      composing: event.isComposing || event.keyCode === 229,
      repeat: event.repeat,
    });
    // A page with no GitHub link (Home) keeps the key: the chord does nothing there.
    const url = fires ? document.querySelector("[data-gh-link]")?.getAttribute("href") : null;
    if (!url) return;
    event.preventDefault(); // the page claims the chord before the browser where it allows it
    void copy(url);
  });
}
