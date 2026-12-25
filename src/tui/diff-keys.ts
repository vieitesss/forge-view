// The keys the Diff itself answers on its tab, shared by the pages that draw one. One that changes
// nothing there — `h` while wrapping — still stays out of the app's hands, so `h` never goes back.

import type { Key } from "tui";

const DIFF_KEYS: ReadonlySet<string> = new Set([
  "j",
  "k",
  "d",
  "u",
  "G",
  "g",
  "h",
  "l",
  "0",
  " ",
  "]",
  "[",
  "}",
  "{",
  "n",
  "N",
  "s",
  "w",
  "o",
  "y",
  "V",
  "c",
  "r",
  "e",
  "x",
  "a",
]);

/** Whether the Diff owns this key, so the page never hands it to the app's own keys. */
export const diffOwns = (key: Key): boolean => {
  if (key.name === "enter" || key.name === "down" || key.name === "up") return true;
  if (key.alt) return false;
  if (key.ctrl) return key.text === "d" || key.text === "u";
  return DIFF_KEYS.has(key.text);
};
