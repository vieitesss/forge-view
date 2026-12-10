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

/** One node of a fake Repo page: only the dataset, its slot's content, and the query a section runs. */
interface FakeElement {
  dataset: Record<string, string>;
  innerHTML: string;
  querySelectorAll: (selector: string) => FakeElement[];
}

/** The smallest Repo page a streamed list reads: one pane, holding its open and closed list. */
const repoPage = () => {
  const node = (dataset: Record<string, string>, children: FakeElement[] = []): FakeElement => ({
    dataset,
    innerHTML: "",
    querySelectorAll: (selector) => {
      const key = /^\[data-(\w+)\]$/.exec(selector)?.[1] ?? "";
      return children.filter((child) => child.dataset[key] !== undefined);
    },
  });
  const closed = node({ list: "closed" });
  const issues = node({ pane: "issues" }, [node({ list: "open" }), closed]);
  globals["document"] = { querySelectorAll: () => [node({ repo: "acme/app" }, [node({ pane: "prs" }), issues])] };
  globals["window"] = { __pending: [] };
  return { closed };
};

test("a streamed list fills the page's own slot, and no other", () => {
  const { closed } = repoPage();
  (globals["window"] as { __pending: Array<[string, unknown]> }).__pending = [
    ["list", { repo: "acme/app", tab: "issues", list: "closed", html: "<p>rows</p>" }],
  ];

  installSections();

  expect(closed.innerHTML).toBe("<p>rows</p>");
});
