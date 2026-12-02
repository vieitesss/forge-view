import { afterEach, expect, test } from "bun:test";

import { homeKey, installHomeKey, type HomeKeyContext } from "./home-key.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  delete globals["document"];
  delete globals["window"];
});

/** One keydown, with every key but the chord's and every page state at its quiet default. */
const press = (key: string, overrides: Partial<HomeKeyContext> = {}) =>
  homeKey({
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

test("⌘⇧H goes Home", () => {
  expect(press("h", { metaKey: true, shiftKey: true })).toBe(true);
});

test("Ctrl+Shift+H goes Home off macOS", () => {
  expect(press("h", { ctrlKey: true, shiftKey: true })).toBe(true);
});

test("uppercase H, as Shift types it, goes Home on either modifier", () => {
  expect(press("H", { metaKey: true, shiftKey: true })).toBe(true);
  expect(press("H", { ctrlKey: true, shiftKey: true })).toBe(true);
});

test("a bare h does nothing", () => {
  expect(press("h")).toBe(false);
});

test("the modifier without Shift does not go Home", () => {
  expect(press("h", { metaKey: true })).toBe(false);
  expect(press("h", { ctrlKey: true })).toBe(false);
});

test("a chord holding Alt does not go Home", () => {
  expect(press("h", { metaKey: true, shiftKey: true, altKey: true })).toBe(false);
  expect(press("h", { ctrlKey: true, shiftKey: true, altKey: true })).toBe(false);
});

test("the chord on another key does nothing", () => {
  expect(press("g", { metaKey: true, shiftKey: true })).toBe(false);
  expect(press("k", { metaKey: true, shiftKey: true })).toBe(false);
});

test("the g h sequence that used to go Home no longer does", () => {
  expect(press("g")).toBe(false);
  expect(press("h")).toBe(false);
  expect(press("G", { shiftKey: true })).toBe(false);
  expect(press("H", { shiftKey: true })).toBe(false);
});

test("an open Search picker keeps the chord", () => {
  expect(press("h", { metaKey: true, shiftKey: true, searchOpen: true })).toBe(false);
  expect(press("h", { ctrlKey: true, shiftKey: true, searchOpen: true })).toBe(false);
});

test("a key pressed mid-composition does not go Home", () => {
  expect(press("h", { metaKey: true, shiftKey: true, composing: true })).toBe(false);
  expect(press("h", { ctrlKey: true, shiftKey: true, composing: true })).toBe(false);
});

test("a repeated keydown does not go Home", () => {
  expect(press("h", { metaKey: true, shiftKey: true, repeat: true })).toBe(false);
  expect(press("h", { ctrlKey: true, shiftKey: true, repeat: true })).toBe(false);
});

/** A document that only hands out its keydown listener, and a window whose location is watched. */
const listening = () => {
  let handler: ((event: unknown) => void) | null = null;
  globals["document"] = {
    getElementById: (id: string) => (id === "search-modal" ? { open: false } : null),
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      if (type === "keydown") handler = listener;
    },
  };
  const location = { href: "/acme/app/pull/7" };
  globals["window"] = { location };
  installHomeKey();
  expect(handler).not.toBeNull();
  return { handler: handler as unknown as (event: unknown) => void, location };
};

test("a matched chord claims the key before the browser and goes Home like the sidebar link", () => {
  const { handler, location } = listening();
  let prevented = 0;
  const chord = {
    key: "h",
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: true,
    isComposing: false,
    keyCode: 72,
    repeat: false,
    preventDefault: () => (prevented += 1),
  };

  handler(chord);

  expect(prevented).toBe(1);
  expect(location.href).toBe("/");
});

test("an unmatched key leaves the page where it is", () => {
  const { handler, location } = listening();
  let prevented = 0;
  const bare = {
    key: "h",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    keyCode: 72,
    repeat: false,
    preventDefault: () => (prevented += 1),
  };

  handler(bare);

  expect(prevented).toBe(0);
  expect(location.href).toBe("/acme/app/pull/7");
});
