import { expect, test } from "bun:test";
import type { Key, KeyName } from "tui";

import { movedTo } from "./page.ts";

/** A key as the terminal sends one: the key it is, and the modifiers the list keys read. */
const key = (text: string, held: { ctrl?: boolean; alt?: boolean } = {}, name: KeyName = "char"): Key => ({
  name,
  text,
  base: text,
  event: "press",
  ctrl: held.ctrl ?? false,
  alt: held.alt ?? false,
  shift: false,
  alone: true,
});

test("j, k and the arrows move one stop, and both ends hold", () => {
  expect(movedTo(2, 5, key("j"), 9)).toBe(3);
  expect(movedTo(2, 5, key("down", {}, "down"), 9)).toBe(3);
  expect(movedTo(2, 5, key("k"), 9)).toBe(1);
  expect(movedTo(2, 5, key("up", {}, "up"), 9)).toBe(1);
  expect(movedTo(9, 5, key("j"), 9)).toBe(9);
  expect(movedTo(0, 5, key("k"), 9)).toBe(0);
});

test("d and u move half a page, their ctrl twins too, and both ends hold", () => {
  expect(movedTo(3, 5, key("d"), 9)).toBe(8);
  expect(movedTo(3, 5, key("d", { ctrl: true }), 9)).toBe(8);
  expect(movedTo(3, 5, key("u"), 9)).toBe(0);
  expect(movedTo(3, 5, key("u", { ctrl: true }), 9)).toBe(0);
  expect(movedTo(8, 5, key("d"), 9)).toBe(9);
  // A held alt is another key, and moves nothing.
  expect(movedTo(3, 5, key("d", { alt: true }), 9)).toBeNull();
});

test("G is the screen's to place, and every other key is none of the list keys", () => {
  expect(movedTo(3, 5, key("G"), 9)).toBe("last");
  expect(movedTo(3, 5, key("G", { ctrl: true }), 9)).toBeNull();
  expect(movedTo(3, 5, key("g"), 9)).toBeNull();
  expect(movedTo(3, 5, key("", {}, "enter"), 9)).toBeNull();
});
