import { afterEach, expect, test } from "bun:test";

import { page as shell } from "../layout.ts";
import { installSections } from "./sections.ts";
import { installUntrack } from "./untrack.ts";

const globals = globalThis as unknown as Record<string, unknown>;
const savedFetch = globalThis.fetch;

afterEach(() => {
  delete globals["document"];
  delete globals["window"];
  delete globals["location"];
  globalThis.fetch = savedFetch;
});

/** The request is fire-and-forget: a few microtasks let it reach the page before the assertions. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

/** One node of the fake page: as much of the DOM as the menu and the dialog touch. */
interface Node {
  tag: string;
  className: string;
  id: string;
  type: string;
  textContent: string;
  disabled: boolean;
  open: boolean;
  gone: boolean;
  /** What a streamed section left in this node's place, when it replaced it. */
  outerHTML: string;
  dataset: Record<string, string>;
  attributes: Record<string, string>;
  style: Record<string, string>;
  children: Node[];
  parent: Node | null;
  listeners: Record<string, ((event: unknown) => void)[]>;
  classList: { contains: (name: string) => boolean };
  addEventListener: (type: string, listener: (event: unknown) => void) => void;
  append: (...children: Node[]) => void;
  remove: () => void;
  contains: (node: unknown) => boolean;
  closest: (selector: string) => Node | null;
  querySelector: (selector: string) => Node | null;
  setAttribute: (name: string, value: string) => void;
  focus: () => void;
  showModal: () => void;
  close: () => void;
}

/** The focused node, as the browser has one at a time. */
let focused: Node | null = null;

/**
 * Whether a node matches one of the selectors the client asks for: a tag, a class, or a data
 * attribute. The fake page is a small enough tree that a selector engine is not what is under test.
 */
const matches = (node: Node, selector: string): boolean => {
  if (selector.startsWith(".")) return node.className.split(/\s+/).includes(selector.slice(1));
  if (selector.startsWith("#")) return node.id === selector.slice(1);
  const attribute = /^([a-z]*)\[([a-z-]+)\]$/.exec(selector);
  if (!attribute) return node.tag === selector;
  const key = (attribute[2] ?? "").replace(/^data-/, "").replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
  return (attribute[1] === "" || node.tag === attribute[1]) && node.dataset[key] !== undefined;
};

/** Every node under `root`, in document order. */
const descendants = (root: Node): Node[] => root.children.flatMap((child) => [child, ...descendants(child)]);

/** A node of the fake page, parented by whoever appends it. */
const node = (tag: string): Node => {
  const it: Node = {
    tag,
    className: "",
    id: "",
    type: "",
    textContent: "",
    disabled: false,
    open: false,
    gone: false,
    outerHTML: "",
    dataset: {},
    attributes: {},
    style: {},
    children: [],
    parent: null,
    listeners: {},
    classList: { contains: (name) => it.className.split(/\s+/).includes(name) },
    addEventListener: (type, listener) => {
      it.listeners[type] = [...(it.listeners[type] ?? []), listener];
    },
    append: (...children) => {
      for (const child of children) {
        child.parent = it;
        it.children.push(child);
      }
    },
    remove: () => {
      it.gone = true;
      if (it.parent) it.parent.children = it.parent.children.filter((child) => child !== it);
    },
    contains: (node) => {
      for (let found = node as Node | null; found; found = found.parent) if (found === it) return true;
      return false;
    },
    closest: (selector) => {
      for (let found: Node | null = it; found; found = found.parent) if (matches(found, selector)) return found;
      return null;
    },
    querySelector: (selector) => {
      for (const child of it.children) {
        if (matches(child, selector)) return child;
        const found = child.querySelector(selector);
        if (found) return found;
      }
      return null;
    },
    setAttribute: (name, value) => {
      it.attributes[name] = value;
      if (name === "id") it.id = value;
    },
    focus: () => {
      focused = it;
    },
    showModal: () => {
      it.open = true;
    },
    close: () => {
      it.open = false;
      for (const listener of it.listeners["close"] ?? []) listener({});
    },
  };
  return it;
};

/** What the route answers: a status and its body, or a body of words a 403/405 sends. */
const reply = (status: number, body: unknown) => ({
  status,
  json: async () => {
    if (typeof body === "string") throw new Error("plain text, never JSON");
    return body;
  },
});

/**
 * A page whose sidebar holds two repositories under one owner, and the listeners the menu installs.
 * `active` is the repository the page is about; `answer` queues the route's next answer.
 */
/** The sidebar's own markup, so the fake entry carries the attributes the shell actually writes. */
const sidebarMarkup = (repos: readonly string[], active: string): string =>
  shell({ title: "repo", repos: [...repos], login: null, active, content: "" }).toString();

/** A sidebar entry's data attributes, read out of that markup: `data-sidebar-repo` is `sidebarRepo`. */
const entryDataset = (markup: string, repo: string): Record<string, string> => {
  const at = markup.indexOf(`href="/repo/${repo}"`);
  const tag = markup.slice(markup.lastIndexOf("<a ", at), markup.indexOf(">", at));
  return Object.fromEntries(
    [...tag.matchAll(/ data-([a-z-]+)="([^"]*)"/g)].map(([, name, value]) => [
      (name ?? "").replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()),
      value ?? "",
    ]),
  );
};

const page = (options: { active?: string } = {}) => {
  const listeners = new Map<string, (event: unknown) => void>();
  const windowListeners = new Map<string, (event: unknown) => void>();
  const markup = sidebarMarkup(["acme/app", "acme/other"], options.active ?? "");
  const body = node("body");
  const group = node("div");
  group.className = "nav-owner";
  const list = node("ul");
  list.className = "repos";
  group.append(list);
  body.append(group);
  const entry = (repo: string): Node => {
    const li = node("li");
    const link = node("a");
    link.dataset = entryDataset(markup, repo);
    if (repo === options.active) link.className = "active";
    li.append(link);
    list.append(li);
    return link;
  };
  const acme = entry("acme/app");
  const other = entry("acme/other");
  // The page's own repository skeleton, in <main>, after the sidebar that precedes it.
  const main = node("main");
  const skeleton = node("div");
  skeleton.id = "repo-page";
  skeleton.dataset["repo"] = "acme/app";
  main.append(skeleton);
  body.append(main);
  const all = (): Node[] => descendants(body);

  globals["document"] = {
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    createElement: (tag: string) => node(tag),
    body,
    documentElement: { dataset: {} as Record<string, string> },
    querySelectorAll: (selector: string) => all().filter((child) => matches(child, selector)),
    querySelector: (selector: string) => all().find((child) => matches(child, selector)) ?? null,
    getElementById: (id: string) => all().find((child) => child.id === id) ?? null,
  };
  globals["location"] = { hash: "" };
  const location = { href: "" };
  globals["window"] = {
    location,
    addEventListener: (type: string, listener: (event: unknown) => void) => windowListeners.set(type, listener),
  };
  const asked: string[] = [];
  const queued: { status: number; body: unknown }[] = [];
  globalThis.fetch = (async (url: string, init?: { method?: string }) => {
    asked.push(`${init?.method} ${url}`);
    const next = queued.shift() ?? { status: 200, body: {} };
    return reply(next.status, next.body);
  }) as unknown as typeof fetch;

  installUntrack();

  const on = (type: string): ((event: unknown) => void) => {
    const listener = listeners.get(type);
    if (!listener) throw new Error(`the page listens for no ${type}`);
    return listener;
  };

  /** A right-click at a point, on whatever is under the pointer; `button` 0 is the keyboard's. */
  const rightClick = (
    target: { closest: (selector: string) => unknown },
    options: { button?: number; x?: number; y?: number } = {},
  ) => {
    let prevented = false;
    on("contextmenu")({
      button: options.button ?? 2,
      clientX: options.x ?? 0,
      clientY: options.y ?? 0,
      target,
      preventDefault: () => {
        prevented = true;
      },
    });
    return { prevented };
  };

  return {
    acme,
    other,
    group,
    body,
    skeleton,
    asked,
    location,
    rightClick,
    key: (key: string) => on("keydown")({ key }),
    click: (target: unknown) => on("click")({ target }),
    scroll: () => on("scroll")({}),
    blur: () => windowListeners.get("blur")?.({}),
    press: (target: Node, type: string) => {
      for (const listener of target.listeners[type] ?? []) listener({});
    },
    answer: (status: number, answer: unknown) => queued.push({ status, body: answer }),
    menu: () => body.children.find((child) => child.className === "repo-menu" && !child.gone) ?? null,
    dialog: () => body.children.find((child) => child.tag === "dialog" && !child.gone) ?? null,
    focused: () => focused,
  };
};

test("a right-click opens the menu at the pointer on a repository entry, and only there", () => {
  const { acme, rightClick, menu } = page();

  // The keyboard's own context menu is the browser's: the entry is not ours to take it from.
  expect(rightClick(acme, { button: 0 }).prevented).toBe(false);
  // Neither is anything on the page that is not a repository entry.
  expect(rightClick({ closest: () => null }).prevented).toBe(false);
  expect(menu()).toBeNull();

  expect(rightClick(acme, { x: 120, y: 64 }).prevented).toBe(true);
  const opened = menu();
  // One item, and the line a failure would be written on.
  expect(opened?.children.map((child) => child.textContent)).toEqual(["Untrack", ""]);
  expect(opened?.style["left"]).toBe("120px");
  expect(opened?.style["top"]).toBe("64px");
});

test("Escape, a click outside, a scroll or a blur takes the menu away", () => {
  const { acme, rightClick, menu, key, click, scroll, blur, body } = page();

  for (const close of [() => key("Escape"), () => click(body), scroll, blur]) {
    rightClick(acme);
    expect(menu()).not.toBeNull();
    close();
    expect(menu()).toBeNull();
  }
});

/** The menu's one item, as the page holds it while it is open. */
const untrack = (opened: Node): Node => opened.children[0] as Node;

test("Untrack on a repository with nothing to lose removes its entry and the menu", async () => {
  const { acme, other, group, rightClick, menu, press, answer, asked } = page();

  rightClick(acme);
  answer(200, { repo: "acme/app" });
  press(untrack(menu() as Node), "click");
  await settle();

  expect(asked).toEqual(["POST /api/untrack/acme/app"]);
  expect(menu()).toBeNull();
  expect(acme.parent?.gone).toBe(true);
  expect(other.parent?.gone).toBe(false);
  // The owner still heads a repository, so it stays.
  expect(group.gone).toBe(false);
});

test("an owner left with no repository goes with its last entry", async () => {
  const { acme, other, group, rightClick, menu, press, answer } = page();

  for (const [entry, repo] of [
    [acme, "acme/app"],
    [other, "acme/other"],
  ] as const) {
    rightClick(entry);
    answer(200, { repo });
    press(untrack(menu() as Node), "click");
    await settle();
    if (repo === "acme/app") expect(group.gone).toBe(false);
  }

  expect(group.gone).toBe(true);
});

test("untracking the repository the page is about leaves for Home", async () => {
  const { acme, rightClick, menu, press, answer, location } = page({ active: "acme/app" });

  rightClick(acme);
  answer(200, { repo: "acme/app" });
  press(untrack(menu() as Node), "click");
  await settle();

  expect(location.href).toBe("/");
  // The page is on its way out: nothing is taken off it on the way.
  expect(acme.parent?.gone).toBe(false);
});

/** One part of the dialog, which the test knows is there. */
const part = (dialog: Node, selector: string): Node => {
  const found = dialog.querySelector(selector);
  if (!found) throw new Error(`the dialog holds no ${selector}`);
  return found;
};

/** The menu's item pressed on a repository with Agent Sessions, and the question it leaves. */
const asking = async (repo: string) => {
  const fake = page();
  fake.rightClick(fake.acme);
  fake.answer(409, { confirm: "Its 3 Threads and 1 Conflict Resolution will be deleted." });
  fake.press(untrack(fake.menu() as Node), "click");
  await settle();
  expect(fake.asked).toEqual([`POST /api/untrack/${repo}`]);
  return { ...fake, question: fake.dialog() as Node };
};

test("a repository with Agent Sessions asks first, in a dialog carrying the server's sentence", async () => {
  const { question, menu, focused } = await asking("acme/app");

  expect(question.open).toBe(true);
  expect(menu()).toBeNull();
  expect(part(question, ".confirm-title").textContent).toBe("Untrack acme/app?");
  expect(part(question, ".confirm-say").textContent).toBe("Its 3 Threads and 1 Conflict Resolution will be deleted.");

  const actions = part(question, ".confirm-actions");
  expect(actions.children.map((child) => child.textContent)).toEqual(["Untrack", "Cancel"]);
  // Cancel is the one under the finger: confirming is the owner's second click, never the first.
  expect(focused()).toBe(actions.children[1] as Node);
});

test("Cancel closes the dialog and sends nothing more", async () => {
  const { question, acme, asked: sent, dialog, press } = await asking("acme/app");

  press(part(question, ".confirm-actions").children[1] as Node, "click");
  await settle();

  expect(dialog()).toBeNull();
  expect(sent).toEqual(["POST /api/untrack/acme/app"]);
  expect(acme.parent?.gone).toBe(false);
});

test("the dialog's Untrack asks again with confirmed=1, and the entry goes", async () => {
  const { question, acme, asked: sent, dialog, press, answer } = await asking("acme/app");

  answer(200, { repo: "acme/app" });
  press(part(question, ".confirm-actions").children[0] as Node, "click");
  await settle();

  expect(sent).toEqual(["POST /api/untrack/acme/app", "POST /api/untrack/acme/app?confirmed=1"]);
  expect(dialog()).toBeNull();
  expect(acme.parent?.gone).toBe(true);
});

test("a failure says so where the menu is, and changes nothing", async () => {
  for (const failing of ["500", "offline"] as const) {
    const { acme, rightClick, menu, press, answer, location } = page({ active: "acme/app" });

    rightClick(acme);
    if (failing === "500") answer(500, "boom");
    else
      globalThis.fetch = (async () => {
        throw new Error("offline");
      }) as unknown as typeof fetch;
    press(untrack(menu() as Node), "click");
    await settle();

    const opened = menu() as Node;
    expect(opened.children[1]?.textContent).toBe("Couldn't untrack it, try again");
    expect(acme.parent?.gone).toBe(false);
    expect(location.href).toBe("");
    // The item is pressable again once the request is over, and nothing was taken off the page.
    expect(opened.children[0]?.disabled).toBe(false);
  }
});

test("a streamed repository page replaces its skeleton, and leaves the sidebar entry the menu asks with", async () => {
  const { acme, skeleton, rightClick, menu, press, asked } = page({ active: "acme/app" });
  const streamed = `<div id="repo-page" data-repo="acme/app">the lists</div>`;
  (globals["window"] as { __pending?: Array<[string, unknown]> }).__pending = [
    ["repo", { repo: "acme/app", html: streamed }],
  ];

  installSections();

  // The section replaces the page's own skeleton in <main>, not the sidebar entry before it.
  expect(skeleton.outerHTML).toBe(streamed);
  expect(acme.outerHTML).toBe("");

  // And the entry is still the one the menu acts on: it asks the route for its repository.
  expect(rightClick(acme).prevented).toBe(true);
  press(untrack(menu() as Node), "click");
  await settle();
  expect(asked).toEqual(["POST /api/untrack/acme/app"]);
});
