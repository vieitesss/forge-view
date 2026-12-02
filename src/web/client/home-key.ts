// The Home shortcut: a bare `g` then `h` within a second goes Home, the way the sidebar link
// does. The sequence is a pure function of the key, the clock and the pending `g`, so the
// edges (a field, a modifier, the open Search picker, a gap that grew too long) are testable.

/** How long a `g` waits for its `h`. */
export const HOME_KEY_GAP_MS = 1_000;

export interface HomeKeyContext {
  /** `event.key`. */
  key: string;
  /** `event.timeStamp`: the same clock for every key of one page. */
  time: number;
  /** When the previous bare `g` landed, if it is still waiting for its `h`. */
  pendingAt: number | null;
  /** Focus is in an input, a textarea, a select or a contenteditable. */
  field: boolean;
  /** Meta, Ctrl, Alt or Shift is held. */
  modified: boolean;
  /** The Search picker is open. */
  searchOpen: boolean;
  /** The key belongs to an IME composition (`event.isComposing`, or `keyCode` 229). */
  composing: boolean;
  /** The key is a hold's auto-repeat, not a fresh press. */
  repeat: boolean;
}

export interface HomeKeyResult {
  /** The `g` to carry to the next key, when this one armed the sequence. */
  pendingAt: number | null;
  /** This key completed the sequence, so the caller should go Home. */
  navigate: boolean;
}

export function homeKey({ key, time, pendingAt, field, modified, searchOpen, composing, repeat }: HomeKeyContext): HomeKeyResult {
  if (field || modified || searchOpen || composing || repeat) return { pendingAt: null, navigate: false };
  if (key === "g") return { pendingAt: time, navigate: false };
  if (key === "h" && pendingAt !== null && time - pendingAt <= HOME_KEY_GAP_MS) return { pendingAt: null, navigate: true };
  return { pendingAt: null, navigate: false };
}

/** Text fields and contenteditable regions keep their own keys. */
const isField = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select") !== null);

export function installHomeKey(): void {
  const modal = document.getElementById("search-modal") as HTMLDialogElement | null;
  if (!modal) return;
  let pendingAt: number | null = null;
  document.addEventListener("keydown", (event) => {
    const result = homeKey({
      key: event.key,
      time: event.timeStamp,
      pendingAt,
      field: isField(event.target),
      modified: event.metaKey || event.ctrlKey || event.altKey || event.shiftKey,
      searchOpen: modal.open,
      composing: event.isComposing || event.keyCode === 229,
      repeat: event.repeat,
    });
    pendingAt = result.pendingAt;
    if (result.navigate) window.location.href = "/"; // on Home this is just a reload
  });
}
