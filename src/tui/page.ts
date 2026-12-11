// The list keys the terminal's lists share: how far `d` and `u` move, and where `j`/`k` take the
// cursor. How far is half of what the pane shows, and never nothing. A pane whose units take more
// than a row — an Item is two — says so, and still pages half of it. Home, the Preview and the Diff
// all page this way, and the four lists that answer these keys take their answer from here.

import type { Key } from "tui";

/** How many units one `d` or `u` moves through in a pane `rows` tall whose units take `rowsEach`. */
export const pageOf = (rows: number, rowsEach = 1): number => Math.max(1, Math.floor(rows / (2 * rowsEach)));

/**
 * Where one of the keymap's list keys asks a list's cursor to go: `j`/`k` and the arrows one stop,
 * `d`/`u` and their ctrl twins a page, both clamped inside the list whose last index is `last`.
 * `"last"` stands for `G`, whose place is the screen's to name — the last Item on Home, the last
 * line in a pane — and null when the key is not one of them, `gg` and `enter` included.
 */
export function movedTo(here: number, page: number, input: Key, last: number): number | "last" | null {
  const plain = !input.ctrl && !input.alt;
  const inside = (at: number): number => Math.max(0, Math.min(Math.max(0, last), at));

  if (input.name === "down" || (plain && input.text === "j")) return inside(here + 1);
  if (input.name === "up" || (plain && input.text === "k")) return inside(here - 1);
  if ((input.ctrl && input.text === "d") || (plain && input.text === "d")) return inside(here + page);
  if ((input.ctrl && input.text === "u") || (plain && input.text === "u")) return inside(here - page);
  if (plain && input.text === "G") return "last";
  return null;
}
