import { afterEach, expect, test } from "bun:test";

import { installSidebar } from "./sidebar.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  delete globals["document"];
  delete globals["localStorage"];
  delete globals["matchMedia"];
});

type Rail = {
  /** `<html data-sidebar>`: the attribute every collapsed rule in styles.ts keys on. */
  dataset: Record<string, string>;
  /** The toggle's own attributes, so the button says what its next click does. */
  attributes: Record<string, string>;
  /** One entry per listener the toggle took: the owner's clicks. */
  clicks: Array<() => void>;
  /** Moves the window across the breakpoint, as the browser tells the page it did. */
  resize: (narrow: boolean) => void;
};

/** The page `installSidebar` reads: a `<html>`, a toggle, the stored choice, and a resizable window. */
const rail = ({ narrow, stored }: { narrow: boolean; stored: string | null }): Rail => {
  const dataset: Record<string, string> = {};
  const attributes: Record<string, string> = {};
  const clicks: Array<() => void> = [];
  const storage = stored === null ? {} : { "forge-sidebar": stored };
  const listeners: Array<() => void> = [];
  const window = { matches: narrow };
  globals["document"] = {
    documentElement: { dataset },
    getElementById: () => ({
      setAttribute: (name: string, value: string) => {
        attributes[name] = value;
      },
      addEventListener: (_event: string, run: () => void) => clicks.push(run),
    }),
  };
  globals["localStorage"] = {
    getItem: (key: string) => (storage as Record<string, string>)[key] ?? null,
    setItem: (key: string, value: string) => {
      (storage as Record<string, string>)[key] = value;
    },
  };
  globals["matchMedia"] = () => ({
    get matches() {
      return window.matches;
    },
    addEventListener: (_event: string, run: () => void) => listeners.push(run),
  });
  installSidebar();
  return {
    dataset,
    attributes,
    clicks,
    resize: (matches) => {
      window.matches = matches;
      for (const run of listeners) run();
    },
  };
};

test("a wide window keeps the stored choice, and a narrow one collapses the rail", () => {
  const { dataset, resize } = rail({ narrow: false, stored: "open" });
  // Widened from a phone, the owner's stored choice is the one the rail takes back.
  expect(dataset["sidebar"]).toBeUndefined();

  resize(true);

  expect(dataset["sidebar"]).toBe("collapsed");

  resize(false);

  expect(dataset["sidebar"]).toBeUndefined();
});

test("the rail the owner opens in a narrow view stays open there, and its toggle says so", () => {
  const { dataset, attributes, clicks, resize } = rail({ narrow: true, stored: null });
  expect(dataset["sidebar"]).toBe("collapsed");
  expect(attributes["aria-label"]).toBe("Expand sidebar");
  expect(attributes["aria-expanded"]).toBe("false");

  clicks[0]?.();

  expect(dataset["sidebar"]).toBeUndefined();
  expect(attributes["aria-label"]).toBe("Collapse sidebar");
  expect(attributes["aria-expanded"]).toBe("true");

  // The width is no longer the reason to close it: this view opened the rail on purpose.
  resize(true);

  expect(dataset["sidebar"]).toBeUndefined();

  // Collapsed here, it stays collapsed here, and it is the stored choice a wide window finds.
  clicks[0]?.();
  resize(true);
  resize(false);

  expect(dataset["sidebar"]).toBe("collapsed");
});
