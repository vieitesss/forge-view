// The Home shortcut: ⌘⇧H — Ctrl+Shift+H off macOS, the way ⌘K answers Ctrl+K — goes Home, the
// way the sidebar link does. The chord rules live in chord.ts.

import { chordContext, isChord } from "./chord.ts";

export function installHomeKey(): void {
  const modal = document.getElementById("search-modal") as HTMLDialogElement | null;
  if (!modal) return;
  document.addEventListener("keydown", (event) => {
    if (!isChord(chordContext(event, modal.open), "h")) return;
    event.preventDefault(); // the page claims the chord before the browser where it allows it
    window.location.href = "/"; // on Home this is just a reload
  });
}
