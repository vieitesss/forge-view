import { expect, test } from "bun:test";

import { isChord, type ChordContext } from "./chord.ts";

/** One keydown, with every key at its quiet default and the Search picker closed. */
const press = (key: string, overrides: Partial<ChordContext> = {}): ChordContext => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  searchOpen: false,
  composing: false,
  repeat: false,
  ...overrides,
});

test("each chord fires on its own letter, ⌘⇧H for Home and ⌘⇧Y for the GitHub link", () => {
  expect(isChord(press("h", { metaKey: true, shiftKey: true }), "h")).toBe(true);
  expect(isChord(press("y", { metaKey: true, shiftKey: true }), "y")).toBe(true);
});

test("Ctrl+Shift fires off macOS", () => {
  expect(isChord(press("h", { ctrlKey: true, shiftKey: true }), "h")).toBe(true);
  expect(isChord(press("y", { ctrlKey: true, shiftKey: true }), "y")).toBe(true);
});

test("uppercase, as Shift types it, fires on either modifier", () => {
  expect(isChord(press("H", { metaKey: true, shiftKey: true }), "h")).toBe(true);
  expect(isChord(press("Y", { ctrlKey: true, shiftKey: true }), "y")).toBe(true);
});

test("a chord needs a modifier, and Shift alone is not one", () => {
  expect(isChord(press("h"), "h")).toBe(false);
  expect(isChord(press("y"), "y")).toBe(false);
  expect(isChord(press("H", { shiftKey: true }), "h")).toBe(false);
  expect(isChord(press("Y", { shiftKey: true }), "y")).toBe(false);
});

test("the modifier without Shift does not fire", () => {
  expect(isChord(press("h", { metaKey: true }), "h")).toBe(false);
  expect(isChord(press("y", { ctrlKey: true }), "y")).toBe(false);
});

test("a chord holding Alt is another shortcut", () => {
  expect(isChord(press("h", { metaKey: true, shiftKey: true, altKey: true }), "h")).toBe(false);
  expect(isChord(press("y", { ctrlKey: true, shiftKey: true, altKey: true }), "y")).toBe(false);
});

test("the chord on another letter does nothing", () => {
  expect(isChord(press("y", { metaKey: true, shiftKey: true }), "h")).toBe(false);
  expect(isChord(press("h", { metaKey: true, shiftKey: true }), "y")).toBe(false);
  expect(isChord(press("k", { metaKey: true, shiftKey: true }), "h")).toBe(false);
});

test("an open Search picker keeps the chord", () => {
  expect(isChord(press("h", { metaKey: true, shiftKey: true, searchOpen: true }), "h")).toBe(false);
  expect(isChord(press("y", { ctrlKey: true, shiftKey: true, searchOpen: true }), "y")).toBe(false);
});

test("a key pressed mid-composition does not fire", () => {
  expect(isChord(press("h", { metaKey: true, shiftKey: true, composing: true }), "h")).toBe(false);
  expect(isChord(press("y", { ctrlKey: true, shiftKey: true, composing: true }), "y")).toBe(false);
});

test("a repeated keydown does not fire", () => {
  expect(isChord(press("h", { metaKey: true, shiftKey: true, repeat: true }), "h")).toBe(false);
  expect(isChord(press("y", { ctrlKey: true, shiftKey: true, repeat: true }), "y")).toBe(false);
});
