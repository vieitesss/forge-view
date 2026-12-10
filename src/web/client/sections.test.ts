import { afterEach, expect, test } from "bun:test";

import type { RepoItems } from "../../github/index.ts";
import type { Cached } from "../../store/index.ts";
import { repoPage } from "../repo.ts";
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

/** One element of a rendered page: its tag, its class and data attributes, and what it holds. */
interface FakeElement {
  tag: string;
  classNames: string[];
  dataset: Record<string, string>;
  /** What a streamed section wrote into this element, when it landed here. */
  innerHTML: string;
  children: Array<FakeElement | string>;
  querySelectorAll: (selector: string) => FakeElement[];
}

/** Tags markup leaves open: nothing nests inside them. */
const VOID_TAGS = new Set(["br", "hr", "img", "input", "link", "meta", "use", "path"]);

/** The attributes of one tag: `class` and every `data-*` among them. */
const attributesOf = (raw: string): Record<string, string> =>
  Object.fromEntries([...raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, name, value]) => [name ?? "", value ?? ""]));

/** Every element under `from`, in document order. */
const descendants = (from: FakeElement): FakeElement[] =>
  from.children.flatMap((child) => (typeof child === "string" ? [] : [child, ...descendants(child)]));

/** Whether an element matches one of the plain selectors a section asks for: a tag, `.class`, `[data-x]`. */
const matches = (node: FakeElement, selector: string): boolean => {
  const [tag] = selector.split(/[.[]/);
  const classes = [...selector.matchAll(/\.([\w-]+)/g)].map(([, name]) => name ?? "");
  const keys = [...selector.matchAll(/\[data-([\w-]+)\]/g)].map(([, name]) => name ?? "");
  return (
    (!tag || tag === node.tag) &&
    classes.every((name) => node.classNames.includes(name)) &&
    keys.every((key) => node.dataset[key] !== undefined)
  );
};

/** One element of the fake page, with the query a streamed section runs on it. */
const elementOf = (tag: string, raw: string): FakeElement => {
  const attributes = attributesOf(raw);
  const node: FakeElement = {
    tag,
    classNames: (attributes["class"] ?? "").split(/\s+/).filter(Boolean),
    dataset: Object.fromEntries(
      Object.entries(attributes)
        .filter(([name]) => name.startsWith("data-"))
        .map(([name, value]) => [name.slice("data-".length), value]),
    ),
    innerHTML: "",
    children: [],
    querySelectorAll: (selector) => descendants(node).filter((child) => matches(child, selector)),
  };
  return node;
};

/** The text under an element, its children's included. */
const textOf = (node: FakeElement): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");

/** The elements markup holds, in document order and nested as the markup nests them. */
const treeOf = (markup: string): FakeElement => {
  const root = elementOf("html", "");
  const open = [root];
  const tags = /<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^'">])*?)(\/?)>/g;
  let end = 0;
  for (const match of markup.matchAll(tags)) {
    const at = match.index;
    const [, closing, tag = "", raw = "", selfClosing = ""] = match;
    const top = open[open.length - 1] ?? root;
    if (at > end) top.children.push(markup.slice(end, at));
    end = at + match[0].length;
    if (closing) {
      if (open.length > 1) open.pop();
    } else {
      const child = elementOf(tag.toLowerCase(), raw);
      top.children.push(child);
      if (!selfClosing && !VOID_TAGS.has(child.tag)) open.push(child);
    }
  }
  return root;
};

/** A Repository page as the document really draws it: `repoPage`'s own markup, and an empty `window`. */
const repoPageNodes = () => {
  const cached: Cached<RepoItems> = {
    value: {
      repo: "acme/app",
      url: "https://github.com/acme/app",
      openPRs: [],
      openIssues: [],
      closedPRsLast30Days: [],
      closedLast30Days: [],
    },
    fetchedAt: new Date(0),
  };
  const root = treeOf(repoPage("acme/app", cached, null, 0).toString());
  globals["document"] = { querySelectorAll: (selector: string) => root.querySelectorAll(selector) };
  globals["window"] = { __pending: [] };
  /** One pane of the page, by the tab it shows. */
  const paneOf = (tab: string): FakeElement | undefined =>
    root.querySelectorAll(".tab-pane").find((node) => node.dataset["pane"] === tab);
  return { root, paneOf };
};

/** The one element of a class a pane drew for a `data-list` side: its rows container, or its switch. */
const sideOf = (pane: FakeElement, className: string, list: string): FakeElement | undefined =>
  pane.querySelectorAll(`.${className}`).find((node) => node.dataset["list"] === list);

test("a streamed list lands in the pane's own rows container, and the switch above it keeps its count and label", () => {
  const { root, paneOf } = repoPageNodes();
  (globals["window"] as { __pending: Array<[string, unknown]> }).__pending = [
    ["list", { repo: "acme/app", tab: "issues", list: "closed", html: "<p>rows</p>" }],
  ];

  installSections();

  const issues = paneOf("issues") as FakeElement;
  const rows = sideOf(issues, "repo-list", "closed");
  const toggle = sideOf(issues, "switch", "closed");
  expect(rows?.innerHTML).toBe("<p>rows</p>");
  expect(toggle?.innerHTML).toBe("");
  expect(textOf(toggle as FakeElement)).toBe("0 Closed");
  // The other pane's lists, and every switch, keep what the document drew.
  const others = root.querySelectorAll("[data-list]").filter((node) => node !== rows && node !== toggle);
  expect(others.filter((node) => node.innerHTML !== "")).toEqual([]);
});
