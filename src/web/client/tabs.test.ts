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

test("a -closed hash selects the tab and its closed list", () => {
  const dataset = page("#prs-closed", ["prs", "issues"]);

  syncTab();

  expect(dataset).toEqual({ tab: "prs", list: "closed" });
});

test("a bare tab hash selects its tab and the open list", () => {
  const dataset = page("#issues", ["prs", "issues"], "prs");

  syncTab();

  expect(dataset).toEqual({ tab: "issues", list: "open" });
});

test("an unknown hash keeps the tab and the list it found", () => {
  const dataset = page("#issue-12", ["prs", "issues"], "issues");
  dataset["list"] = "closed";

  syncTab();

  expect(dataset).toEqual({ tab: "issues", list: "closed" });
});

test("an empty hash goes back to the default tab and the open list", () => {
  const dataset = page("", ["prs", "issues"], "prs");
  dataset["list"] = "closed";

  syncTab();

  expect(dataset).toEqual({ tab: "prs", list: "open" });
});
