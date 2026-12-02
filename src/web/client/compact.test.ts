import { afterEach, expect, test } from "bun:test";

import { syncCompactBar } from "./compact.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  delete globals["document"];
  delete globals["IntersectionObserver"];
});

/** A document whose Item page has (or lacks) the head above the tabs, and the observer it installs. */
const page = (head: object | null) => {
  const dataset: Record<string, string> = {};
  const observed: object[] = [];
  let seen: ((entries: { isIntersecting: boolean }[]) => void) | null = null;
  globals["document"] = {
    documentElement: { dataset },
    querySelector: (selector: string) => (selector === ".item-head" ? head : null),
  };
  globals["IntersectionObserver"] = class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      seen = callback;
    }
    observe(element: object) {
      observed.push(element);
    }
    disconnect() {
      observed.length = 0;
    }
  };
  return {
    dataset,
    observed,
    scrolled: (isIntersecting: boolean) => seen?.([{ isIntersecting }]),
  };
};

// The title leaves the viewport well before the head above the tabs is gone: watching the title
// made the line arrive while the tabs were still in flow, which pushed the page down.
test("the compact line shows once the whole head is gone, and hides again when it returns", () => {
  const head = {};
  const { dataset, observed, scrolled } = page(head);

  syncCompactBar();

  expect(observed).toEqual([head]);
  expect(dataset["compact"]).toBeUndefined();
  scrolled(false);
  expect(dataset["compact"]).toBe("1");
  scrolled(true);
  expect(dataset["compact"]).toBeUndefined();
});

test("a page with no Item head marks nothing, so Home and a Repo page keep their header", () => {
  const { dataset, observed } = page(null);

  syncCompactBar();

  expect(observed).toEqual([]);
  expect(dataset["compact"]).toBeUndefined();
});

test("a runtime without IntersectionObserver leaves the full header and does not throw", () => {
  const title = {};
  const { dataset } = page(title);
  delete globals["IntersectionObserver"];

  expect(() => syncCompactBar()).not.toThrow();
  expect(dataset["compact"]).toBeUndefined();
});
