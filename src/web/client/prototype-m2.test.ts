import { afterEach, expect, jest, test } from "bun:test";

import { agentKey, installPrototype, type AgentKeyContext } from "./prototype-m2.ts";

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
  value: string;
  disabled: boolean;
  style: Record<string, string>;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  children: Fake[];
  parent: Fake | null;
  scrollTop: number;
  scrollHeight: number;
  focused: boolean;
  append: (...nodes: (Fake | string)[]) => void;
  remove: () => void;
  closest: (selector: string) => Fake | null;
  querySelector: (selector: string) => Fake | null;
  querySelectorAll: (selector: string) => Fake[];
  setAttribute: (name: string, value: string) => void;
  hasAttribute: (name: string) => boolean;
  toggleAttribute: (name: string, force?: boolean) => void;
  removeAttribute: (name: string) => void;
  focus: () => void;
}

/** The selectors the module asks for: an id, a class, a `data-` attribute, a tag — or several. */
const matches = (node: Fake, selector: string): boolean => {
  if (selector.includes(",")) return selector.split(",").some((one) => matches(node, one.trim()));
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
    value: "",
    disabled: false,
    style: {},
    dataset: {},
    attrs: {},
    children: [],
    parent: null,
    scrollTop: 0,
    scrollHeight: 0,
    focused: false,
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
    querySelectorAll: (selector) => {
      const found: Fake[] = [];
      for (const child of node.children) {
        if (matches(child, selector)) found.push(child);
        found.push(...child.querySelectorAll(selector));
      }
      return found;
    },
    setAttribute: (name, value) => {
      node.attrs[name] = value;
    },
    hasAttribute: (name) => name in node.attrs,
    toggleAttribute: (name, force) => {
      const on = force ?? !(name in node.attrs);
      if (on) node.attrs[name] = "";
      else delete node.attrs[name];
    },
    removeAttribute: (name) => {
      delete node.attrs[name];
    },
    focus: () => {
      node.focused = true;
    },
    ...parts,
  };
  return node;
};

/** One verb as the server writes it into the composer's hidden rack. */
const verb = (dataset: Record<string, string>): Fake => element("span", { dataset });

const PR_BODY = {
  protoVerb: "pr-body",
  protoCommand: "/update-pr-body",
  protoLabel: "Update PR body",
  protoOutcome: "done",
  protoSays: "Rewrote the PR body and published it to GitHub.",
};
const HANDOFF = {
  protoVerb: "handoff",
  protoCommand: "/handoff",
  protoLabel: "Handoff",
  protoOutcome: "done",
  protoSays: "Handoff written with /handoff.",
  protoPath: "docs/handoffs/m2-thread-handoff.md",
  protoResume: "claude --resume 5c1f",
  protoNeeds: "message",
};
const RESOLVE = {
  protoVerb: "resolve-conflicts",
  protoCommand: "/resolve-conflicts",
  protoLabel: "Resolve conflicts",
  protoOutcome: "blocked",
  protoSays: "Auto mode refused the push.",
};

/** The page's panel: the button in both its places, the conversation, and the composer below it. */
const panel = (verbs: Record<string, string>[] = []) => {
  const shell = element("div", { dataset: { proto: "agent" }, attrs: { id: "item-page", "data-proto-collapsed": "" } });
  const dock = element("aside", { className: "proto-dock" });
  const titleToggle = element("button", { dataset: { protoToggle: "" } });
  const headToggle = element("button", { dataset: { protoToggle: "" } });
  const body = element("div", { className: "proto-body" });
  const list = element("ol", { dataset: { protoTurns: "" } });
  const composer = element("div", { dataset: { protoCompose: "" } });
  const rack = element("div", { dataset: { protoVerbs: "" } });
  const input = element("textarea", { dataset: { protoInput: "" } });
  const note = element("span", { className: "proto-note" });
  const send = element("button", { dataset: { protoSend: "" } });

  const join = (parent: Fake, ...kids: Fake[]): void => {
    for (const kid of kids) {
      kid.parent = parent;
      parent.children.push(kid);
    }
  };
  join(shell, titleToggle, dock);
  join(dock, headToggle, body, composer);
  join(body, list);
  join(composer, rack, input, note, send);
  for (const data of verbs) join(rack, verb(data));
  return { shell, titleToggle, headToggle, body, list, composer, input, send };
};

/** A document that remembers its listeners and hands back the panel the module looks for. */
const fakePage = (shell: Fake) => {
  const listeners = new Map<string, (event: unknown) => void>();
  globals["document"] = {
    addEventListener: (type: string, handler: (event: unknown) => void) => listeners.set(type, handler),
    createElement: (tag: string) => element(tag),
    getElementById: (id: string) => (matches(shell, `#${id}`) ? shell : shell.querySelector(`#${id}`)),
    activeElement: null,
  };
  return {
    /** One click on `target`, as the browser dispatches it. */
    click: (target: Fake) => listeners.get("click")?.({ target }),
    /** One keystroke in `target`; returns whether the page claimed it. */
    key: (event: Record<string, unknown>) => {
      let claimed = false;
      listeners.get("keydown")?.({ ...event, preventDefault: () => { claimed = true; } });
      return claimed;
    },
    /** What the browser fires while the owner types in `target`. */
    typed: (target: Fake) => listeners.get("input")?.({ target }),
  };
};

/** The dot the Agent button wears right now, or undefined when it wears none. */
const dotOf = (toggle: Fake): string | undefined => toggle.querySelector(".proto-dot")?.className.split(" ")[1];

/** The Thread chord as the page reads it, with every modifier off unless the test turns one on. */
const chord = (parts: Partial<AgentKeyContext>): boolean =>
  agentKey({ key: "k", metaKey: false, ctrlKey: false, altKey: false, shiftKey: true, composing: false, repeat: false, ...parts });

test("the Thread chord is ⌘⇧K or Ctrl+Shift+K, and nothing else", () => {
  expect(chord({ metaKey: true })).toBe(true);
  expect(chord({ ctrlKey: true })).toBe(true);
  expect(chord({ ctrlKey: true, key: "K" })).toBe(true);
  // Not the plain key, not Shift alone, and not a third modifier.
  expect(chord({})).toBe(false);
  expect(chord({ metaKey: true, shiftKey: false })).toBe(false);
  expect(chord({ ctrlKey: true, altKey: true })).toBe(false);
  // Not ⌘⇧A: Chrome's tab search. Not mid-composition, and not a repeated hold.
  expect(chord({ metaKey: true, key: "a" })).toBe(false);
  expect(chord({ metaKey: true, composing: true })).toBe(false);
  expect(chord({ ctrlKey: true, repeat: true })).toBe(false);
});

test("the chord folds the panel from inside a text field, and opening puts the caret in the composer", () => {
  const { shell, input } = panel();
  const page = fakePage(shell);
  installPrototype();

  // `\` stays outside text fields: it types a character there.
  page.key({ key: "\\", target: input });
  expect(shell.hasAttribute("data-proto-collapsed")).toBe(true);

  page.key({ key: "k", ctrlKey: true, shiftKey: true, target: input });
  expect(shell.hasAttribute("data-proto-collapsed")).toBe(false);
  expect(input.focused).toBe(true);

  page.key({ key: "k", metaKey: true, shiftKey: true, target: input });
  expect(shell.hasAttribute("data-proto-collapsed")).toBe(true);
});

test("the prompt box grows with the text, Enter sends, and the send button is off while it is empty", () => {
  const { shell, list, input, send } = panel([PR_BODY]);
  const page = fakePage(shell);
  installPrototype();

  // An empty box has nothing to send: the server renders the button off, and sending puts it
  // back off once the box is empty again (the last assertion).

  // Typing turns it on and sizes the box to the text it holds.
  input.value = "What does this change break?";
  input.scrollHeight = 84;
  page.typed(input);
  expect(send.disabled).toBe(false);
  expect(input.style["height"]).toBe("84px");

  // Shift+Enter breaks the line: the page leaves the keystroke to the textarea.
  expect(page.key({ key: "Enter", shiftKey: true, target: input })).toBe(false);
  expect(list.children).toHaveLength(0);

  // Enter sends it instead: the question lands in the conversation and the box clears.
  expect(page.key({ key: "Enter", target: input })).toBe(true);
  expect(list.children).toHaveLength(1);
  expect(list.children[0]?.children[1]?.textContent).toBe("What does this change break?");
  expect(input.value).toBe("");
  expect(send.disabled).toBe(true);
});

test("a verb typed at the composer runs the same fake run, and the button wears the dot while it runs", () => {
  jest.useFakeTimers();
  const { shell, titleToggle, headToggle, list, input, send } = panel([PR_BODY, HANDOFF]);
  const page = fakePage(shell);
  installPrototype();

  input.value = "/update-pr-body";
  page.click(send);

  // The owner's message lands first, then the run's status line starts running.
  expect(list.children).toHaveLength(2);
  expect(list.children[0]?.className).toContain("proto-owner");
  expect(list.children[0]?.children[1]?.textContent).toBe("/update-pr-body");
  expect(dotOf(titleToggle)).toBe("running");
  expect(dotOf(headToggle)).toBe("running");
  expect(input.value).toBe("");

  jest.advanceTimersByTime(2000);

  // It ended done: the line says so and the dot goes, because nothing is left to ask for.
  expect(list.children[1]?.children[1]?.textContent).toBe("Update PR body: done");
  expect(dotOf(titleToggle)).toBeUndefined();
});

test("a done Handoff lands the document's path and the command that resumes the session", () => {
  jest.useFakeTimers();
  const { shell, list, input, send } = panel([PR_BODY, HANDOFF]);
  const page = fakePage(shell);
  installPrototype();

  input.value = "/handoff";
  page.click(send);
  jest.advanceTimersByTime(2000);

  const run = list.children[1];
  expect(run?.children[1]?.textContent).toBe("Handoff: done");
  expect(run?.children[3]?.className).toBe("proto-path");
  expect(run?.children[3]?.children[0]?.textContent).toBe("docs/handoffs/m2-thread-handoff.md");
  expect(run?.children[4]?.className).toBe("proto-command");
  expect(run?.children[4]?.children[0]?.textContent).toBe("claude --resume 5c1f");
});

test("a command this Item does not offer says so and names the ones it does", () => {
  const { shell, list, input, send } = panel([PR_BODY, HANDOFF]);
  const page = fakePage(shell);
  installPrototype();

  input.value = "/resolve-conflicts";
  page.click(send);

  // The message lands, then one status line answers it: this PR does not conflict, so there is
  // nothing to resolve, and Handoff is free because the Thread now has a message.
  expect(list.children).toHaveLength(2);
  expect(list.children[1]?.children[1]?.textContent).toBe("/resolve-conflicts is not available here. Try /update-pr-body, /handoff.");
});

test("a blocked run keeps the dot, so the Agent button says the Thread is stuck", () => {
  jest.useFakeTimers();
  const { shell, titleToggle, input, send } = panel([RESOLVE]);
  const page = fakePage(shell);
  installPrototype();

  input.value = "/resolve-conflicts";
  page.click(send);
  jest.advanceTimersByTime(2000);

  expect(dotOf(titleToggle)).toBe("blocked");
});
