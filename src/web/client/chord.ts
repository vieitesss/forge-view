// The app's ⌘⇧ chords: ⌘⇧H goes Home (home-key.ts), ⌘⇧Y copies the page's GitHub link
// (copy-link.ts) — Ctrl+Shift off macOS, the way ⌘K answers Ctrl+K. The rules are one predicate;
// each chord only names its own letter. A pure function of the key and its modifiers, so the edges
// (a text field, a repeat, a composition, the open Search picker) are testable.

export interface ChordContext {
  /** `event.key`. */
  key: string;
  /** `event.metaKey`: ⌘ is held. */
  metaKey: boolean;
  /** `event.ctrlKey`: the ⌘ stand-in off macOS, and the browser's own Ctrl chord. */
  ctrlKey: boolean;
  /** `event.altKey`: Alt is held, so this is another shortcut and not a chord. */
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

/** Whether this keydown is the ⌘⇧ chord on `letter`. It fires in a text field too: a chord types nothing. */
export function isChord({ key, metaKey, ctrlKey, altKey, shiftKey, searchOpen, composing, repeat }: ChordContext, letter: string): boolean {
  if (searchOpen || composing || repeat) return false;
  return !altKey && shiftKey && (metaKey || ctrlKey) && key.toLowerCase() === letter;
}

/** The chord's view of one keydown: the key with its modifiers, and whether the Search picker is open. */
export const chordContext = (event: KeyboardEvent, searchOpen: boolean): ChordContext => ({
  key: event.key,
  metaKey: event.metaKey,
  ctrlKey: event.ctrlKey,
  altKey: event.altKey,
  shiftKey: event.shiftKey,
  searchOpen,
  composing: event.isComposing || event.keyCode === 229,
  repeat: event.repeat,
});
