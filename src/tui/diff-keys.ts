// The keys the Diff itself answers on its tab, shared by the pages that draw one. One that changes
// nothing there — `h` while wrapping, `tab` with the tree hidden — still stays out of the app's
// hands, so `h` never goes back and `tab` never cycles the page's tabs.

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
  "F",
  "s",
  "w",
  "<",
  ">",
  "=",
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
  if (key.name === "tab" || key.name === "enter" || key.name === "down" || key.name === "up") return true;
  if (key.alt) return false;
  if (key.ctrl) return key.text === "d" || key.text === "u";
  return DIFF_KEYS.has(key.text);
};
