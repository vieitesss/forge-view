import { afterEach, expect, test } from "bun:test";

import { installCopilot } from "./copilot.ts";

const globals = globalThis as unknown as Record<string, unknown>;
const savedFetch = globalThis.fetch;

afterEach(() => {
  delete globals["document"];
  globalThis.fetch = savedFetch;
});

/** The request is fire-and-forget: a few microtasks let it reach the toast before the assertions. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

interface FakeNode {
  id: string;
  role: string;
  text: string;
  children: FakeNode[];
  textContent: string;
  setAttribute: (name: string, value: string) => void;
  append: (child: FakeNode) => void;
  remove: () => void;
}

/** One Copilot button, as much of it as the handler touches. */
const button = () => {
  const it = {
    dataset: { copilot: "acme/app#5" } as Record<string, string>,
    className: "copilot",
    disabled: false,
    title: "",
    label: "",
    setAttribute: (name: string, value: string) => {
      if (name === "aria-label") it.label = value;
    },
  };
  return it;
};

/** A page with one Copilot button, and a route answering `answer`. */
const page = (answer: unknown) => {
  let handler: ((event: unknown) => void) | null = null;
  const made: FakeNode[] = [];
  const node = (): FakeNode => {
    const it: FakeNode = {
      id: "",
      role: "",
      text: "",
      children: [],
      get textContent() {
        return it.text;
      },
      set textContent(value: string) {
        it.text = value;
        it.children = []; // what the DOM does: new text is the node's whole content
      },
      setAttribute: (name, value) => {
        if (name === "id") it.id = value;
        if (name === "role") it.role = value;
      },
      append: (child) => it.children.push(child),
      remove: () => {
        // the toast hides itself on a timer; the fake has nothing to take out of the page
      },
    };
    made.push(it);
    return it;
  };
  globals["document"] = {
    getElementById: (id: string) => made.find((it) => it.id === id) ?? null,
    createElement: () => node(),
    body: node(),
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      if (type === "click") handler = listener;
    },
  };
  globalThis.fetch = (async () => ({ json: async () => answer })) as unknown as typeof fetch;
  installCopilot();
  expect(handler).not.toBeNull();
  const pressed = button();
  return { made, pressed, click: () => (handler as unknown as (event: unknown) => void)({ target: { closest: () => pressed } }) };
};

const toasts = (made: FakeNode[]) => made.filter((it) => it.id === "toast");

test("a failed review request says why, in the page's toast", async () => {
  const { made, pressed, click } = page({ status: "error", message: "Copilot is not enabled for acme/app" });

  click();
  await settle();

  const [toast] = toasts(made);
  expect(toast?.role).toBe("status");
  expect(toast?.textContent).toBe("Copilot is not enabled for acme/app");
  // The button is put back, and still names the failure on its own.
  expect(pressed.disabled).toBe(false);
  expect(pressed.title).toBe("Copilot is not enabled for acme/app");
  expect(pressed.label).toBe("Copilot is not enabled for acme/app");
});

test("a request that went through says nothing in the toast", async () => {
  const { made, pressed, click } = page({ status: "already-pending" });

  click();
  await settle();

  expect(toasts(made)).toEqual([]);
  expect(pressed.title).toBe("Copilot: review pending");
});
