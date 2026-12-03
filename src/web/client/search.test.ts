import { expect, test } from "bun:test";

import { isSearchKey } from "./search.ts";

/** One keydown with every modifier but the ones named at its quiet default. */
const press = (key: string, modifiers: Partial<Record<"metaKey" | "ctrlKey" | "shiftKey" | "altKey", boolean>> = {}) =>
  isSearchKey({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...modifiers });

test("⌘K and Ctrl+K open the picker, from anywhere", () => {
  expect(press("k", { metaKey: true })).toBe(true);
  expect(press("k", { ctrlKey: true })).toBe(true);
  expect(press("K", { metaKey: true })).toBe(true);
});

test("⌘⇧K belongs to the Thread panel, not the picker", () => {
  expect(press("k", { metaKey: true, shiftKey: true })).toBe(false);
  expect(press("K", { metaKey: true, shiftKey: true })).toBe(false);
  expect(press("k", { ctrlKey: true, shiftKey: true })).toBe(false);
});

test("Alt, a bare k and another key are nobody's shortcut", () => {
  expect(press("k")).toBe(false);
  expect(press("k", { metaKey: true, altKey: true })).toBe(false);
  expect(press("j", { metaKey: true })).toBe(false);
});
