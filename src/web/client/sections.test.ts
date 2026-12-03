import { afterEach, expect, test } from "bun:test";

import { installSections } from "./sections.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  delete globals["document"];
  delete globals["window"];
});

/** One DOM node, as much of it as a streamed section's failure line touches. */
interface FakeNode {
  className: string;
  textContent: string;
  role: string;
  children: FakeNode[];
  setAttribute: (name: string, value: string) => void;
  append: (child: FakeNode) => void;
}

/** A page whose `<main>` is where a section's failure goes, and an empty `window` to take over. */
const page = () => {
  const made: FakeNode[] = [];
  const node = (): FakeNode => {
    const it: FakeNode = {
      className: "",
      textContent: "",
      role: "",
      children: [],
      setAttribute: (name, value) => {
        if (name === "role") it.role = value;
      },
      append: (child) => it.children.push(child),
    };
    made.push(it);
    return it;
  };
  const main = node();
  globals["document"] = {
    createElement: () => node(),
    querySelector: (selector: string) => (selector === "main" ? main : null),
  };
  globals["window"] = { __pending: [] };
  return { main };
};

test("a section that failed says so in a line the page announces", () => {
  const { main } = page();
  (globals["window"] as { __pending: Array<[string, unknown]> }).__pending = [["error", { message: "boom" }]];

  installSections();

  const [line] = main.children;
  expect(line?.role).toBe("status");
  expect(line?.textContent).toBe("could not load: boom");
});
