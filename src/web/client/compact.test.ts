import { afterEach, expect, test } from "bun:test";

import { syncCompactBar } from "./compact.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  delete globals["document"];
  delete globals["IntersectionObserver"];
});

/** A document whose Item page has (or lacks) the full title, and the observer it installs. */
const page = (title: object | null) => {
  const dataset: Record<string, string> = {};
  const observed: object[] = [];
  let seen: ((entries: { isIntersecting: boolean }[]) => void) | null = null;
  globals["document"] = {
    documentElement: { dataset },
    getElementById: (id: string) => (id === "item-title" ? title : null),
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

test("the compact line shows once the title leaves the viewport, and hides again when it returns", () => {
  const title = {};
  const { dataset, observed, scrolled } = page(title);

  syncCompactBar();

  expect(observed).toEqual([title]);
  expect(dataset["compact"]).toBeUndefined();
  scrolled(false);
  expect(dataset["compact"]).toBe("1");
  scrolled(true);
  expect(dataset["compact"]).toBeUndefined();
});

test("a page with no Item title marks nothing, so Home and a Repo page keep their header", () => {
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
