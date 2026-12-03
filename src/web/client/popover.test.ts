import { afterEach, expect, test } from "bun:test";

import { installPopovers } from "./popover.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  delete globals["document"];
  delete globals["Node"];
});

class FakeNode {}

/** One <details> as the client touches it: whether it is open, what it holds, and its summary. */
interface FakeDetails {
  kind: "checks-pop";
  open: boolean;
  /** The nodes a click inside would hit. */
  holds: unknown[];
  focused: boolean;
  contains: (target: unknown) => boolean;
  querySelector: (selector: string) => { focus: () => void } | null;
}

const details = (kind: FakeDetails["kind"], open = false): FakeDetails => ({
  kind,
  open,
  holds: [],
  focused: false,
  contains(target) {
    return this.holds.includes(target);
  },
  querySelector(selector) {
    return selector === "summary" ? { focus: () => { this.focused = true; } } : null;
  },
});

/** A document holding these popovers, and the two events the client listens for. */
const page = (pops: FakeDetails[]) => {
  const handlers = new Map<string, (event: { key?: string; target: unknown }) => void>();
  globals["Node"] = FakeNode;
  globals["document"] = {
    // What the real selector would select: the open popovers of the kinds it names.
    querySelectorAll: (selector: string) =>
      pops.filter((pop) => pop.open && selector.includes(`details.${pop.kind}[open]`)),
    addEventListener: (type: string, handler: (event: { key?: string; target: unknown }) => void) => {
      handlers.set(type, handler);
    },
  };
  installPopovers();
  return {
    click: (target: unknown) => handlers.get("click")?.({ target }),
    escape: (target: unknown = null) => handlers.get("keydown")?.({ key: "Escape", target }),
  };
};

test("a click outside the open checks popover closes it", () => {
  const checks = details("checks-pop", true);
  const { click } = page([checks]);

  click(new FakeNode());

  expect(checks.open).toBe(false);
});

test("a click inside the checks popover leaves it open", () => {
  const checks = details("checks-pop", true);
  const inside = new FakeNode();
  checks.holds.push(inside);
  const { click } = page([checks]);

  click(inside);

  expect(checks.open).toBe(true);
});

test("Escape closes the open checks popover and returns focus to its summary", () => {
  const checks = details("checks-pop", true);
  const { escape } = page([checks]);

  escape();

  expect(checks.open).toBe(false);
  expect(checks.focused).toBe(true);
});

test("Escape typed in a field outside the open popovers neither closes them nor moves focus", () => {
  const field = (extra: object) => Object.assign(new FakeNode(), extra);
  const fields = [
    field({ tagName: "INPUT" }),
    field({ tagName: "TEXTAREA" }),
    field({ tagName: "SELECT" }),
    field({ isContentEditable: true }),
  ];

  for (const focused of fields) {
    const checks = details("checks-pop", true);
    const { escape } = page([checks]);

    escape(focused);

    expect(checks.open).toBe(true);
    expect(checks.focused).toBe(false);
  }
});
