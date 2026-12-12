import { afterEach, expect, test } from "bun:test";

import type { Thread } from "../../agent/index.ts";
import type { FullItem, ItemDetail, RepoItems } from "../../github/index.ts";
import type { Cached } from "../../store/index.ts";
import type { HomeSection } from "../../home.ts";
import { NOTHING_TITLE } from "../../home.ts";
import { emptyHome, homeContent, repoSection, skeletonSection } from "../home.ts";
import { html, type SafeHtml } from "../html.ts";
import { itemPage, itemParts, itemSkeleton } from "../item.ts";
import { repoPage } from "../repo.ts";
import { agentPanel } from "../thread.ts";
import { fillAbandonedSections, installSections } from "./sections.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  delete globals["document"];
  delete globals["window"];
});

/** One element of a rendered page: its tag, its class and data attributes, and what it holds. */
interface FakeElement {
  tag: string;
  classNames: string[];
  dataset: Record<string, string>;
  id: string;
  /** The tree this element sits in, so a section can take it away or put markup in its place. */
  parent: FakeElement | undefined;
  /** What a streamed section wrote into this element, when it landed here. */
  innerHTML: string;
  /** The markup that took this element's place, when a section put one there. */
  outerHTML: string;
  children: Array<FakeElement | string>;
  /** The element this one sits in, as the composer's own queries walk up to the panel. */
  readonly parentElement: FakeElement | undefined;
  /** Every attribute name the element carries, for the fold's boolean attribute. */
  attributes: Set<string>;
  /** The textarea's text, which the composer's sync reads. */
  value: string;
  /** The box's height: nothing here measures a composer, so it stays one line. */
  scrollHeight: number;
  querySelector: (selector: string) => FakeElement | undefined;
  querySelectorAll: (selector: string) => FakeElement[];
  setAttribute: (name: string, value: string) => void;
  closest: (selector: string) => FakeElement | undefined;
  hasAttribute: (name: string) => boolean;
  toggleAttribute: (name: string, force?: boolean) => void;
  addEventListener: () => void;
  removeAttribute: (name: string) => void;
  remove: () => void;
  /** Markup appended after this element's contents, as a section's failure line lands in `<main>`. */
  insertAdjacentHTML: (where: string, markup: string) => void;
}

/** Tags markup leaves open: nothing nests inside them. */
const VOID_TAGS = new Set(["br", "hr", "img", "input", "link", "meta", "use", "path"]);

/** The attributes of one tag: `class` and every `data-*` among them. */
const attributesOf = (raw: string): Record<string, string> =>
  Object.fromEntries([...raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, name, value]) => [name ?? "", value ?? ""]));

/** Every element under `from`, in document order. */
const descendants = (from: FakeElement): FakeElement[] =>
  from.children.flatMap((child) => (typeof child === "string" ? [] : [child, ...descendants(child)]));

/** A `data-*` attribute's name as the browser's `dataset` spells it: `data-thread-start` → `threadStart`. */
const dataKey = (name: string): string => name.replace(/-([a-z])/g, (_all, letter: string) => letter.toUpperCase());

/** Whether an element matches one of the plain selectors a section asks for: a tag, `.class`, `[data-x]`. */
const matches = (node: FakeElement, selector: string): boolean => {
  const [tag] = selector.split(/[.[]/);
  const classes = [...selector.matchAll(/\.([\w-]+)/g)].map(([, name]) => name ?? "");
  const keys = [...selector.matchAll(/\[data-([\w-]+)\]/g)].map(([, name]) => name ?? "");
  return (
    (!tag || tag === node.tag) &&
    classes.every((name) => node.classNames.includes(name)) &&
    keys.every((key) => node.dataset[dataKey(key)] !== undefined)
  );
};

/** Takes an element out of its tree: what `remove()` and a replaced `outerHTML` both do. */
const unlink = (node: FakeElement): number => {
  const siblings = node.parent?.children;
  const at = siblings?.indexOf(node) ?? -1;
  if (!siblings || at < 0) return -1;
  siblings.splice(at, 1);
  return at;
};

/** One element of the fake page, with the query a streamed section runs on it. */
const elementOf = (tag: string, raw: string): FakeElement => {
  const attributes = attributesOf(raw);
  /** What a section wrote into this element, which the fake reads back verbatim. */
  let inside = "";
  const node: FakeElement = {
    tag,
    classNames: (attributes["class"] ?? "").split(/\s+/).filter(Boolean),
    dataset: Object.fromEntries(
      Object.entries(attributes)
        .filter(([name]) => name.startsWith("data-"))
        .map(([name, value]) => [dataKey(name.slice("data-".length)), value]),
    ),
    id: attributes["id"] ?? "",
    parent: undefined,
    get parentElement() {
      return node.parent;
    },
    attributes: new Set(Object.keys(attributes)),
    value: "",
    scrollHeight: 0,
    outerHTML: "",
    // A section writes an element's contents by markup: the fake parses it into the element's
    // children, as the browser does, and reads back the string it was given.
    get innerHTML() {
      return inside;
    },
    set innerHTML(markup: string) {
      inside = markup;
      const held = treeOf(markup).children;
      for (const child of held) if (typeof child !== "string") child.parent = node;
      node.children = held;
    },
    children: [],
    querySelector: (selector) => node.querySelectorAll(selector)[0],
    querySelectorAll: (selector) => descendants(node).filter((child) => matches(child, selector)),
    setAttribute: (name, value) => {
      node.attributes.add(name);
      if (name.startsWith("data-")) node.dataset[dataKey(name.slice("data-".length))] = value;
    },
    closest: (selector) => {
      for (let up = node.parent; up; up = up.parent) if (matches(up, selector)) return up;
      return undefined;
    },
    hasAttribute: (name) => node.attributes.has(name),
    toggleAttribute: (name, force = !node.attributes.has(name)) => {
      if (force) node.attributes.add(name);
      else node.attributes.delete(name);
    },
    addEventListener: () => undefined,
    removeAttribute: (name) => {
      node.attributes.delete(name);
      if (name.startsWith("data-")) delete node.dataset[dataKey(name.slice("data-".length))];
    },
    remove: () => void unlink(node),
    insertAdjacentHTML: (_where, markup) => {
      for (const child of treeOf(markup).children) {
        if (typeof child !== "string") child.parent = node;
        node.children.push(child);
      }
    },
  };
  // A section replaces an element by its markup, not by what it reads back: the fake parses the
  // markup and splices the elements in where the old one was, as the browser does.
  Object.defineProperty(node, "outerHTML", {
    get: () => "",
    set: (markup: string) => {
      const at = unlink(node);
      const siblings = node.parent?.children;
      if (!siblings || at < 0) return;
      const placed = treeOf(markup).children.filter((child): child is FakeElement => typeof child !== "string");
      for (const child of placed) child.parent = node.parent;
      siblings.splice(at, 0, ...placed);
    },
  });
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
      child.parent = top;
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

/** The PR the Item page fixtures are about: one comment, one changed file. */
const item = (): ItemDetail => {
  const one: FullItem = {
    repo: "acme/app",
    number: 5,
    kind: "pr",
    title: "Add the widget",
    state: "OPEN",
    author: "alice",
    url: "https://github.com/acme/app/pull/5",
    updatedAt: "2026-05-01T09:00:00Z",
    body: "Widget body",
    bodyHTML: "<p>Widget body</p>",
    isDraft: false,
    mergedAt: null,
    closedAt: null,
    links: [],
  };
  return {
    item: one,
    headRefName: "widget",
    baseRefName: "main",
    viewerDidAuthor: true,
    isCrossRepository: false,
    copilot: null,
    reviewDecision: null,
    merge: null,
    comments: [{ author: "bob", body: "the comment", bodyHTML: "<p>the comment</p>", createdAt: "2026-05-02T10:00:00Z", url: "https://x/c", path: null, line: null, reviewId: null }],
    reviewThreads: [],
    reviews: [],
    checks: [],
    files: [{ path: "src/a.ts", additions: 1, deletions: 0, patch: "@@ -1 +1,2 @@\n keep\n+more" }],
    commits: [],
  };
};

/** What an Item page's sections land on: the real page, and the queries the browser would answer. */
const itemPageNodes = (content: string) => {
  const root = treeOf(content);
  globals["document"] = {
    documentElement: { dataset: {} as Record<string, string> },
    getElementById: (id: string) => root.querySelectorAll("[id]").find((node) => node.id === id) ?? null,
    querySelectorAll: () => [], // the mounts a part runs find their own elements; none are here
  };
  globals["window"] = { __pending: [] };
  /** One part of the page, by the name its slot carries. */
  const partOf = (part: string): FakeElement | undefined =>
    root.querySelectorAll("[data-part]").find((node) => node.dataset["part"] === part);
  /** The page itself, where the Agent Panel's fold is painted. */
  const pageOf = (): FakeElement | undefined => root.querySelectorAll("[id]").find((node) => node.id === "item-page");
  return { root, pageOf, partOf };
};

/** The page a fetched PR is drawn as: the document's own parts, the tabs it streams sketched. */
const prPageNodes = async (): Promise<ReturnType<typeof itemPageNodes>> => {
  const agent = { button: html``, panel: html`<aside id="agent-panel"></aside>`, folded: false };
  const parts = await itemParts(item(), { focus: "acme/app#5", nodes: [], edges: [] }, null, agent, false);
  return itemPageNodes(String(itemPage(parts, false)));
};

/** The page a first sight of an Item is drawn as: every part a skeleton, the kind still unknown. */
const itemSkeletonNodes = (): ReturnType<typeof itemPageNodes> => itemPageNodes(String(itemSkeleton("acme/app#5")));

/** A Thread with nothing said in it yet: the one the server renders as a folded panel. */
const emptyThread: Thread = {
  repo: "acme/app",
  number: 5,
  state: "idle",
  sessionId: null,
  messages: [],
  activity: [],
  handoff: null,
  question: null,
  error: null,
};

/** The Agent Panel's part as the server composes it for that empty Thread: the panel says it starts folded. */
const foldedPanelPart = async (): Promise<SafeHtml> => {
  const agent = { button: html``, panel: agentPanel({ repo: "acme/app", number: 5, thread: emptyThread, sessions: [], commands: [] }), folded: true };
  const parts = await itemParts(item(), { focus: "acme/app#5", nodes: [], edges: [] }, null, agent, false);
  return parts.find((one) => one.part === "panel")?.html ?? html``;
};

test("a streamed part lands in the slot that names it, and the parts already drawn keep the nodes they had", async () => {
  const { root, partOf } = await prPageNodes();
  const history = partOf("history") as FakeElement;
  const overview = partOf("overview") as FakeElement;
  // The document never carried the tab's content: its slot is a skeleton until the section lands.
  expect(textOf(history)).toBe("");
  expect(textOf(overview)).toContain("Widget body");

  (globals["window"] as { __pending: Array<[string, unknown]> }).__pending = [
    ["item", { part: "history", html: `<div class="tab-pane" data-pane="history" data-part="history"><p>the comment</p></div>` }],
  ];

  installSections();

  expect(textOf(partOf("history") as FakeElement)).toBe("the comment");
  // The tab the document drew is the same element: its graph, its scroll and its selection stay.
  expect(partOf("overview")).toBe(overview);
  expect(root.querySelectorAll("[data-part]").map((node) => node.dataset["part"])).toEqual(["head", "bar", "overview", "history", "diff", "panel"]);
});

test("a part an Item turns out to have none of takes its slot out of the page", () => {
  const { root, partOf } = itemSkeletonNodes();
  // The skeleton could only guess, so it drew every pane; an Issue has no Diff.
  expect(partOf("diff")).toBeDefined();

  (globals["window"] as { __pending: Array<[string, unknown]> }).__pending = [["item", { part: "diff", html: "" }]];

  installSections();

  expect(partOf("diff")).toBeUndefined();
  // The slot goes, and no other does.
  expect(root.querySelectorAll("[data-part]").map((node) => node.dataset["part"])).toEqual(["head", "bar", "overview", "history", "panel"]);
});

test("the not-found section takes the skeleton's place when gh does not have the Item", () => {
  const { root, pageOf } = itemSkeletonNodes();
  expect(pageOf()).toBeDefined();

  (globals["window"] as { __pending: Array<[string, unknown]> }).__pending = [
    ["notfound", { html: `<h1>Not found</h1><p>No Issue or PR #5 in acme/app</p><p><a href="/">back home</a></p>` }],
  ];

  installSections();

  // The whole skeleton goes, not one slot of it: the page says what it looked for and how to get home.
  expect(pageOf()).toBeUndefined();
  expect(textOf(root)).toContain("No Issue or PR #5 in acme/app");
  expect(textOf(root)).toContain("back home");
});

test("a cold Item's Agent Panel starts folded, because the panel's own thread-start says it does", async () => {
  const { pageOf } = itemSkeletonNodes();
  // A skeleton knows nothing about the Thread, so it cannot say how the panel opens: the panel does.
  expect(pageOf()?.hasAttribute("data-thread-folded")).toBe(false);

  (globals["window"] as { __pending: Array<[string, unknown]> }).__pending = [
    ["item", { part: "panel", html: String(await foldedPanelPart()) }],
  ];

  installSections();

  expect(pageOf()?.hasAttribute("data-thread-folded")).toBe(true);
});

test("a part that names a colour pair the page was not drawn with brings its palette with it", () => {
  // A token's colour lives in the page's own token stylesheet (`web/code.ts`), which the head
  // carries: a part drawn after the page can name a pair it has never heard of.
  const style = { id: "token-styles", textContent: ".t0{color:#111111}" };
  globals["document"] = {
    getElementById: (id: string) => (id === "token-styles" ? style : null),
    querySelectorAll: () => [],
  };
  const palette = `.t0{color:#111111}.t1{color:#222222}@media (prefers-color-scheme: dark){.t0{color:#333333}.t1{color:#444444}}`;
  globals["window"] = {
    __pending: [["item", { part: "diff", html: `<div class="tab-pane" data-pane="diff" data-part="diff"><span class="tk t1">x</span></div>`, tokens: palette }]],
  };

  installSections();

  expect(style.textContent).toBe(palette);
});

/**
 * A Home as the document draws it: a section the store already had, and one the poller had not
 * answered for when the stream ended.
 */
const homePageNodes = () => {
  const section: HomeSection = { repo: "acme/app", name: "acme/app", url: "https://github.com/acme/app", inFlight: [], pins: [], error: null };
  const root = treeOf(String(homeContent([repoSection(section, 0), skeletonSection("acme/waiting")], emptyHome(1), false)));
  globals["document"] = { querySelectorAll: (selector: string) => root.querySelectorAll(selector) };
  globals["window"] = { __pending: [] };
  return { root };
};

/** The line a skeleton leaves, wherever the document ends up putting it. */
const abandonedLines = (root: FakeElement): FakeElement[] =>
  root.querySelectorAll(".muted").filter((node) => textOf(node).includes("did not load"));

test("a section that failed says so in a line the page announces", () => {
  // Nothing was waiting for this section, so the page itself is on screen and the failure lands under it.
  const main = elementOf("main", "");
  globals["document"] = {
    querySelector: (selector: string) => (selector === "main" ? main : undefined),
    querySelectorAll: () => [],
  };
  globals["window"] = { __pending: [["error", { message: "boom" }]] };

  installSections();

  const [line] = main.querySelectorAll("p");
  expect(line?.attributes.has("role")).toBe(true);
  expect(textOf(line as FakeElement)).toBe("could not load: boom Reload");
});

test("an Item whose fetch failed says it once: the reason and the way back in the panes it left waiting", () => {
  // A cold Item whose read failed: the document is a skeleton with every pane waiting, and the
  // server sends the failure instead of the parts.
  const root = treeOf(String(itemSkeleton("acme/app#5")));
  const main = elementOf("main", "");
  globals["document"] = {
    querySelector: (selector: string) => (selector === "main" ? main : undefined),
    querySelectorAll: (selector: string) => root.querySelectorAll(selector),
  };
  globals["window"] = { __pending: [["error", { message: "HTTP 502" }]] };

  installSections();
  fillAbandonedSections();

  // The reason and the way back, in the slots the stream never filled, and no pane's own line
  // about what did not load beside it.
  const panes = root.querySelectorAll(".tab-pane");
  expect(panes.map((node) => node.dataset["pane"])).toEqual(["overview", "history", "diff"]);
  for (const pane of panes) {
    expect(textOf(pane)).toBe("could not load: HTTP 502 Reload");
    expect(pane.querySelectorAll("a")[0]?.attributes.has("href")).toBe(true);
    expect(pane.hasAttribute("data-waiting")).toBe(false);
  }
  expect(abandonedLines(root)).toEqual([]);
  expect(main.children).toEqual([]);
});

test("a section the stream never sent says it did not load, and offers the way back", () => {
  const { root } = homePageNodes();
  // Nothing arrived for acme/waiting before the document finished: its skeleton is still there.
  expect(root.querySelectorAll("[data-waiting]").length).toBe(1);

  installSections();
  fillAbandonedSections();

  // The skeleton gives way to a line in its place, one the page announces.
  expect(root.querySelectorAll("[data-waiting]")).toEqual([]);
  const [line] = abandonedLines(root);
  expect(line?.tag).toBe("p");
  expect(line?.attributes.has("role")).toBe(true);
  expect(textOf(line as FakeElement)).toBe("This part did not load. Reload");
  const [reload] = (line as FakeElement).querySelectorAll("a");
  expect(textOf(reload as FakeElement)).toBe("Reload");
  expect(reload?.attributes.has("href")).toBe(true);
  // The section that did arrive keeps what the stream put there; the one that did not keeps its slot,
  // with the line inside it where its skeleton stood.
  const waiting = root.querySelectorAll("[data-repo]").find((node) => node.dataset["repo"] === "acme/waiting");
  expect(textOf(waiting as FakeElement)).toBe("This part did not load. Reload");
  expect(waiting?.querySelectorAll(".skel")).toEqual([]);
  expect(root.querySelectorAll("[data-repo]").map((node) => node.dataset["repo"])).toEqual(["acme/app", "acme/waiting"]);
});

test("Home's block keeps its words when the stream reveals it", () => {
  // Home drew a section, so the page's block is hidden, and the update that leaves Home empty only
  // takes that attribute off (client/sections.ts): the words have to be in the page already.
  const section: HomeSection = { repo: "acme/app", name: "acme/app", url: "https://github.com/acme/app", inFlight: [], pins: [], error: null };
  const root = treeOf(String(homeContent([repoSection(section, 0)], emptyHome(1), false)));
  const block = root.querySelectorAll("div").find((node) => node.id === "home-empty") as FakeElement;
  globals["document"] = {
    getElementById: (id: string) => (id === "home-empty" ? block : undefined),
    querySelectorAll: (selector: string) => root.querySelectorAll(selector),
  };
  globals["window"] = { __pending: [["empty", {}]] };

  installSections();

  expect(block.hasAttribute("hidden")).toBe(false);
  expect(textOf(block)).toContain(NOTHING_TITLE);
});

test("a list whose own section landed keeps its rows, and only the lists left waiting say they did not load", () => {  const { root, paneOf } = repoPageNodes();
  // The document carries prs/open: its other three lists wait for a section each.
  expect(root.querySelectorAll("[data-waiting]").length).toBe(3);

  (globals["window"] as { __pending: Array<[string, unknown]> }).__pending = [
    ["list", { repo: "acme/app", tab: "issues", list: "closed", html: "<p>rows</p>" }],
  ];
  installSections();
  fillAbandonedSections();

  const issues = paneOf("issues") as FakeElement;
  const rows = sideOf(issues, "repo-list", "closed");
  // The list that arrived is still the list, not a line about what did not.
  expect(rows?.innerHTML).toBe("<p>rows</p>");
  expect(rows?.hasAttribute("data-waiting")).toBe(false);
  expect(abandonedLines(root).length).toBe(2);
});

test("a cold Item's panes the stream never sent say they did not load, and its other slots stay", () => {
  // The skeleton a cold Item streams while its read runs: a stream that broke before any section
  // leaves every pane it sketched waiting, and nothing else.
  const root = treeOf(String(itemSkeleton("acme/app#5")));
  globals["document"] = { querySelectorAll: (selector: string) => root.querySelectorAll(selector) };
  globals["window"] = { __pending: [] };

  installSections();
  fillAbandonedSections();

  expect(abandonedLines(root).length).toBe(3);
  // Each pane keeps its place in the page, so the tab rules still show one pane at a time; the head
  // and the bar arrive with their content, and the panel with the owner's Agent.
  expect(root.querySelectorAll("[data-part]").map((node) => node.dataset["part"])).toEqual(["head", "bar", "overview", "history", "diff", "panel"]);
});

test("an abandoned pane keeps its tab, so its line shows on that tab and no other", () => {
  // A pane's visibility is the page's own rule on `.tab-pane[data-pane]`: a line outside the pane
  // would show on every tab at once.
  const root = treeOf(String(itemSkeleton("acme/app#5")));
  globals["document"] = { querySelectorAll: (selector: string) => root.querySelectorAll(selector) };
  globals["window"] = { __pending: [] };

  installSections();
  fillAbandonedSections();

  const panes = root.querySelectorAll(".tab-pane");
  expect(panes.map((node) => node.dataset["pane"])).toEqual(["overview", "history", "diff"]);
  for (const pane of panes) {
    expect(pane.hasAttribute("data-waiting")).toBe(false);
    expect(textOf(pane)).toBe("This part did not load. Reload");
  }
});

test("an abandoned list keeps its side, so only the chosen one shows its line", () => {
  // A list's visibility is `.repo-list[data-list]`: a line outside the list would show under whichever
  // side the page chose, including the Closed line under Open.
  const { root, paneOf } = repoPageNodes();

  installSections();
  fillAbandonedSections();

  const prs = paneOf("prs") as FakeElement;
  const closed = sideOf(prs, "repo-list", "closed");
  expect(closed).toBeDefined();
  expect(closed?.dataset["list"]).toBe("closed");
  expect(closed?.hasAttribute("data-waiting")).toBe(false);
  expect(textOf(closed as FakeElement)).toBe("This part did not load. Reload");
  // The list the page carried keeps its rows, and no other slot still waits.
  expect(sideOf(prs, "repo-list", "open")?.innerHTML).toBe("");
  expect(root.querySelectorAll("[data-waiting]")).toEqual([]);
});
