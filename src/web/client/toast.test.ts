import { afterEach, expect, test } from "bun:test";

import { showToast } from "./toast.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  delete globals["document"];
});

/** One DOM node, modelling the one thing the toast relies on: text replaces what was there. */
interface FakeNode {
  id: string;
  role: string;
  text: string;
  children: FakeNode[];
  gone: boolean;
  textContent: string;
  setAttribute: (name: string, value: string) => void;
  append: (child: FakeNode) => void;
  remove: () => void;
}

/** A page with an empty body, keeping every node the toast made. */
const page = () => {
  const made: FakeNode[] = [];
  const node = (): FakeNode => {
    const it: FakeNode = {
      id: "",
      role: "",
      text: "",
      children: [],
      gone: false,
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
      remove: () => (it.gone = true),
    };
    made.push(it);
    return it;
  };
  const body = node();
  globals["document"] = {
    getElementById: (id: string) => made.find((it) => it.id === id && !it.gone) ?? null,
    createElement: () => node(),
    body,
  };
  return { made, body };
};

const toasts = (made: FakeNode[]) => made.filter((it) => it.id === "toast" && !it.gone);

test("a toast is announced, carries its link, and the next one replaces it", () => {
  const { made, body } = page();

  showToast("Copied GitHub link", "https://github.com/acme/app/pull/5");
  const [first] = toasts(made);
  expect(first?.role).toBe("status");
  expect(first?.textContent).toBe("Copied GitHub link");
  expect(first?.children.map((it) => it.textContent)).toEqual(["https://github.com/acme/app/pull/5"]);
  expect(body.children).toEqual([first as FakeNode]);

  showToast("Couldn't copy the GitHub link");
  expect(toasts(made)).toHaveLength(1);
  expect(first?.textContent).toBe("Couldn't copy the GitHub link");
  expect(first?.children).toEqual([]);
});
