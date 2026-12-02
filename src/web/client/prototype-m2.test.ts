import { afterEach, expect, jest, test } from "bun:test";

import { installPrototype } from "./prototype-m2.ts";

const globals = globalThis as unknown as Record<string, unknown>;
afterEach(() => {
  jest.useRealTimers();
  for (const name of ["document", "localStorage", "matchMedia"]) delete globals[name];
});

/** The part of an element the prototype touches: its classes, its dataset, and what hangs off it. */
interface Fake {
  tag: string;
  className: string;
  textContent: string;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  children: Fake[];
  parent: Fake | null;
  scrollTop: number;
  scrollHeight: number;
  append: (...nodes: (Fake | string)[]) => void;
  remove: () => void;
  closest: (selector: string) => Fake | null;
  querySelector: (selector: string) => Fake | null;
  setAttribute: (name: string, value: string) => void;
}

/** The selectors the module asks for: an id, a class, a `data-` attribute, or a tag. */
const matches = (node: Fake, selector: string): boolean => {
  if (selector.startsWith("#")) return node.attrs["id"] === selector.slice(1);
  if (selector.startsWith(".")) return node.className.split(" ").includes(selector.slice(1));
  if (selector.startsWith("[")) {
    const name = selector.slice(1, -1);
    const camel = name.replace(/^data-/, "").replace(/-([a-z])/g, (_, one: string) => one.toUpperCase());
    return name in node.attrs || camel in node.dataset;
  }
  return node.tag === selector;
};

const element = (tag = "div", parts: Partial<Fake> = {}): Fake => {
  const node: Fake = {
    tag,
    className: "",
    textContent: "",
    dataset: {},
    attrs: {},
    children: [],
    parent: null,
    scrollTop: 0,
    scrollHeight: 0,
    append: (...nodes) => {
      for (const one of nodes) {
        if (typeof one === "string") continue;
        one.parent = node;
        node.children.push(one);
      }
    },
    remove: () => {
      if (node.parent) node.parent.children = node.parent.children.filter((one) => one !== node);
    },
    closest: (selector) => {
      for (let one: Fake | null = node; one !== null; one = one.parent) if (matches(one, selector)) return one;
      return null;
    },
    querySelector: (selector) => {
      for (const child of node.children) {
        if (matches(child, selector)) return child;
        const found = child.querySelector(selector);
        if (found) return found;
      }
      return null;
    },
    setAttribute: (name, value) => {
      node.attrs[name] = value;
    },
    ...parts,
  };
  return node;
};

/** The turns' list inside the scrolling body inside the page, with the Agent button beside it. */
const panel = () => {
  const shell = element("div", { attrs: { "data-proto": "agent" } });
  shell.attrs["id"] = "item-page";
  const toggle = element("button", { attrs: { "data-proto-toggle": "" } });
  const body = element("div", { className: "proto-body" });
  const list = element("ol", { attrs: { "data-proto-turns": "" } });
  const stack: Fake[] = [toggle, body];
  for (const child of stack) {
    child.parent = shell;
    shell.children.push(child);
  }
  list.parent = body;
  body.children.push(list);
  return { shell, toggle, body, list };
};

/** One click's target: the Run button inside a quick action's confirm step. */
const runButton = (dataset: Record<string, string>): Fake => element("button", { dataset });

/** A document that remembers its listeners and hands back the panel the module looks for. */
const fakePage = (shell: Fake) => {
  const listeners = new Map<string, (event: unknown) => void>();
  globals["document"] = {
    addEventListener: (type: string, handler: (event: unknown) => void) => listeners.set(type, handler),
    createElement: (tag: string) => element(tag),
    getElementById: (id: string) => (matches(shell, `#${id}`) ? shell : shell.querySelector(`#${id}`)),
  };
  return {
    /** One click on `target`, as the browser dispatches it. */
    click: (target: Fake) => listeners.get("click")?.({ target }),
  };
};

/** The dot the Agent button wears right now, or undefined when it wears none. */
const dotOf = (toggle: Fake): string | undefined => toggle.querySelector(".proto-dot")?.className.split(" ")[1];

test("a quick action's run wears the Thread dot while it runs, and a done run takes it away", () => {
  jest.useFakeTimers();
  const { shell, toggle, body, list } = panel();
  const page = fakePage(shell);
  installPrototype();

  page.click(
    runButton({
      protoRun: "pr-body",
      protoLabel: "Update PR body",
      protoOutcome: "done",
      protoSays: "Rewrote the PR body and published it to GitHub.",
    }),
  );

  // The run started, so the Thread is not idle: the dot says running, right after the word.
  expect(dotOf(toggle)).toBe("running");
  expect(list.children).toHaveLength(1);
  expect(body.scrollTop).toBe(body.scrollHeight);

  jest.advanceTimersByTime(2000);

  // It ended done: nothing is left to ask the owner for, so no dot and no room for one.
  expect(dotOf(toggle)).toBeUndefined();
  expect(toggle.children).toHaveLength(0);
});

test("a blocked run keeps the dot, so the Agent button says the Thread is stuck", () => {
  jest.useFakeTimers();
  const { shell, toggle } = panel();
  const page = fakePage(shell);
  installPrototype();

  page.click(
    runButton({
      protoRun: "resolve-conflicts",
      protoLabel: "Resolve conflicts",
      protoOutcome: "blocked",
      protoSays: "Auto mode refused the push.",
    }),
  );
  jest.advanceTimersByTime(2000);

  expect(dotOf(toggle)).toBe("blocked");
});
