import { afterEach, expect, test } from "bun:test";

import { installHomeKey } from "./home-key.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  delete globals["document"];
  delete globals["window"];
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
