import { expect, test } from "bun:test";

import { HOME_KEY_GAP_MS, homeKey, type HomeKeyContext } from "./home-key.ts";

/** One keydown, with everything but the key and the clock at its quiet default. */
const press = (key: string, time: number, pendingAt: number | null = null, overrides: Partial<HomeKeyContext> = {}) =>
  homeKey({
    key,
    time,
    pendingAt,
    field: false,
    modified: false,
    searchOpen: false,
    composing: false,
    repeat: false,
    ...overrides,
  });

test("g then h goes Home", () => {
  const g = press("g", 1_000);
  expect(g.navigate).toBe(false);
  expect(g.pendingAt).toBe(1_000);

  const h = press("h", 1_500, g.pendingAt);
  expect(h.navigate).toBe(true);
  expect(h.pendingAt).toBeNull();
});

test("h alone does nothing", () => {
  expect(press("h", 1_500).navigate).toBe(false);
});

test("a g that finishes with h too late does not go Home", () => {
  const g = press("g", 1_000);
  const h = press("h", 1_000 + HOME_KEY_GAP_MS + 1, g.pendingAt);

  expect(h.navigate).toBe(false);
  expect(h.pendingAt).toBeNull();
});

test("typing g then h in a field neither arms nor navigates", () => {
  const g = press("g", 1_000, null, { field: true });
  expect(g.pendingAt).toBeNull();

  expect(press("h", 1_500, 1_000, { field: true }).navigate).toBe(false);
});

test("a held modifier stops the sequence", () => {
  expect(press("g", 1_000, null, { modified: true }).pendingAt).toBeNull();
  expect(press("h", 1_500, 1_000, { modified: true }).navigate).toBe(false);
});

test("an open Search picker stops the sequence", () => {
  expect(press("g", 1_000, null, { searchOpen: true }).pendingAt).toBeNull();
  expect(press("h", 1_500, 1_000, { searchOpen: true }).navigate).toBe(false);
});

test("an unrelated key drops the pending g", () => {
  expect(press("x", 1_100, 1_000).pendingAt).toBeNull();
  expect(press("h", 1_200, press("x", 1_100, 1_000).pendingAt).navigate).toBe(false);
});

test("a key pressed mid-composition neither arms nor navigates, and drops the pending g", () => {
  expect(press("g", 1_000, null, { composing: true }).pendingAt).toBeNull();
  expect(press("h", 1_500, 1_000, { composing: true }).navigate).toBe(false);
  expect(press("x", 1_100, press("g", 1_000).pendingAt, { composing: true }).pendingAt).toBeNull();
});

test("uppercase G then H, as Caps Lock types them, does not go Home", () => {
  const g = press("G", 1_000);
  expect(g.pendingAt).toBeNull();
  expect(press("H", 1_500, g.pendingAt).navigate).toBe(false);
});

test("a repeated keydown neither arms nor completes the sequence", () => {
  const g = press("g", 1_000);
  const held = press("g", 1_700, g.pendingAt, { repeat: true });

  // Holding g past the gap does not keep the sequence alive for a later h.
  expect(press("h", 2_300, held.pendingAt).navigate).toBe(false);
  expect(press("h", 1_500, g.pendingAt, { repeat: true }).navigate).toBe(false);
});
