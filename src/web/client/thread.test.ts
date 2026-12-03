import { expect, test } from "bun:test";

import { threadKey, type ThreadKeyContext } from "./thread.ts";

/** One keydown, with every key but the chord's and every page state at its quiet default. */
const press = (key: string, overrides: Partial<ThreadKeyContext> = {}) =>
  threadKey({
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    composing: false,
    repeat: false,
    typing: false,
    ...overrides,
  });

test("⌘⇧K folds the panel from anywhere, a text field included", () => {
  expect(press("k", { metaKey: true, shiftKey: true })).toBe(true);
  expect(press("k", { metaKey: true, shiftKey: true, typing: true })).toBe(true);
});

test("Ctrl+Shift+K folds it off macOS", () => {
  expect(press("k", { ctrlKey: true, shiftKey: true })).toBe(true);
});

test("uppercase K, as Shift types it, folds it on either modifier", () => {
  expect(press("K", { metaKey: true, shiftKey: true })).toBe(true);
  expect(press("K", { ctrlKey: true, shiftKey: true })).toBe(true);
});

test("a bare k types instead", () => {
  expect(press("k")).toBe(false);
  expect(press("k", { metaKey: true })).toBe(false);
});

test("\\ folds the panel outside a field and types inside one", () => {
  expect(press("\\")).toBe(true);
  expect(press("\\", { typing: true })).toBe(false);
});

test("Alt, a hold and a composition are not the panel's keys", () => {
  expect(press("k", { metaKey: true, shiftKey: true, altKey: true })).toBe(false);
  expect(press("k", { metaKey: true, shiftKey: true, repeat: true })).toBe(false);
  expect(press("k", { metaKey: true, shiftKey: true, composing: true })).toBe(false);
  expect(press("\\", { repeat: true })).toBe(false);
  expect(press("\\", { ctrlKey: true })).toBe(false);
  expect(press("\\", { altKey: true })).toBe(false);
});

test("another key does nothing", () => {
  expect(press("j", { metaKey: true, shiftKey: true })).toBe(false);
  expect(press("h", { metaKey: true, shiftKey: true })).toBe(false);
});
