// The Home shortcut: ⌘⇧H — Ctrl+Shift+H off macOS, the way ⌘K answers Ctrl+K — goes Home, the
// way the sidebar link does. The chord is a pure function of the key and its modifiers, so the
// edges (a text field, a repeat, a composition, the open Search picker) are testable.

export interface HomeKeyContext {
  /** `event.key`. */
  key: string;
  /** `event.metaKey`: ⌘ is held. */
  metaKey: boolean;
  /** `event.ctrlKey`: the ⌘ stand-in off macOS, and the browser's own Ctrl chord. */
  ctrlKey: boolean;
  /** `event.altKey`: Alt is held, so this is another shortcut and not the Home chord. */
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

/** Whether this keydown is the Home chord. It fires in a text field too: a chord types nothing. */
export function homeKey({ key, metaKey, ctrlKey, altKey, shiftKey, searchOpen, composing, repeat }: HomeKeyContext): boolean {
  if (searchOpen || composing || repeat) return false;
  return !altKey && shiftKey && (metaKey || ctrlKey) && key.toLowerCase() === "h";
}

export function installHomeKey(): void {
  const modal = document.getElementById("search-modal") as HTMLDialogElement | null;
  if (!modal) return;
  document.addEventListener("keydown", (event) => {
    const fires = homeKey({
      key: event.key,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      searchOpen: modal.open,
      composing: event.isComposing || event.keyCode === 229,
      repeat: event.repeat,
    });
    if (!fires) return;
    event.preventDefault(); // the page claims the chord before the browser where it allows it
    window.location.href = "/"; // on Home this is just a reload
  });
}
