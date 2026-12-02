import { afterEach, expect, test } from "bun:test";

import { installPopovers } from "./popover.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  delete globals["document"];
  delete globals["Node"];
});

class FakeNode {}

/** One <details> as the client touches it: whether it is open, what it holds, its open steps. */
interface FakeDetails {
  kind: "checks-pop" | "agent-menu";
  open: boolean;
  /** The nodes a click inside would hit. */
  holds: unknown[];
  inner: FakeDetails[];
  focused: boolean;
  contains: (target: unknown) => boolean;
  querySelectorAll: (selector: string) => FakeDetails[];
  querySelector: (selector: string) => { focus: () => void } | null;
}

const details = (kind: FakeDetails["kind"], open = false): FakeDetails => ({
  kind,
  open,
  holds: [],
  inner: [],
  focused: false,
  contains(target) {
    return this.holds.includes(target);
  },
  querySelectorAll(selector) {
    return selector === "details[open]" ? this.inner.filter((one) => one.open) : [];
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

test("a click outside the open Agent menu closes it and the confirm step open inside it", () => {
  const menu = details("agent-menu", true);
  const step = details("agent-menu", true);
  menu.inner.push(step);
  const { click } = page([menu]);

  click(new FakeNode());

  expect(menu.open).toBe(false);
  expect(step.open).toBe(false);
});

test("a click inside the Agent menu leaves it open", () => {
  const menu = details("agent-menu", true);
  const inside = new FakeNode();
  menu.holds.push(inside);
  const { click } = page([menu]);

  click(inside);

  expect(menu.open).toBe(true);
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
    const menu = details("agent-menu", true);
    const { escape } = page([menu]);

    escape(focused);

    expect(menu.open).toBe(true);
    expect(menu.focused).toBe(false);
  }
});
