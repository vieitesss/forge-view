import { afterEach, expect, test } from "bun:test";

import { syncTab } from "./tabs.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  delete globals["document"];
  delete globals["location"];
});

/** The smallest document `syncTab` reads: `.tab` elements and `<html>`'s dataset. */
const page = (hash: string, tabs: string[], current?: string) => {
  const dataset: Record<string, string> = current ? { tab: current } : {};
  globals["document"] = {
    documentElement: { dataset },
    querySelectorAll: (selector: string) => (selector === ".tab" ? tabs.map((tab) => ({ dataset: { tab } })) : []),
  };
  globals["location"] = { hash };
  return dataset;
};

test("a hash holding a quote falls back to the first tab instead of throwing", () => {
  const dataset = page(`#x"]`, ["overview", "files"]);

  expect(() => syncTab()).not.toThrow();
  expect(dataset["tab"]).toBe("overview");
});

test("a known hash selects its tab", () => {
  const dataset = page("#files", ["overview", "files"], "overview");

  syncTab();

  expect(dataset["tab"]).toBe("files");
});
