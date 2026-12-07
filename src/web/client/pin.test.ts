import { afterEach, expect, test } from "bun:test";

import { installPin } from "./pin.ts";

const globals = globalThis as unknown as Record<string, unknown>;
const savedFetch = globalThis.fetch;

afterEach(() => {
  delete globals["document"];
  globalThis.fetch = savedFetch;
});

/** The writes are fire-and-forget: a few microtasks let them reach the button and the toast. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

/* ---------- as much of a DOM as the handler touches ---------- */

interface FakeNode {
  tag: string;
  classes: string[];
  attrs: Record<string, string>;
  dataset: Record<string, string>;
  textContent: string;
  open: boolean;
  disabled: boolean;
  parent: FakeNode | null;
  children: FakeNode[];
  removed: boolean;
  setAttribute: (name: string, value: string) => void;
  getAttribute: (name: string) => string | null;
  append: (child: FakeNode) => void;
  remove: () => void;
  closest: (selector: string) => FakeNode | null;
  querySelector: (selector: string) => FakeNode | null;
  querySelectorAll: (selector: string) => FakeNode[];
}

const ATTRIBUTE = /^\[([a-z-]+)(?:=(?:'([^']*)'|"([^"]*)"))?\]$/;
const NOT_FALSE = `:not([contenteditable='false'])`;

/** The selectors the handler asks for, matched the way the browser would answer them. */
const matches = (node: FakeNode, selector: string): boolean =>
  selector.split(",").some((piece) => {
    const text = piece.trim().replace(NOT_FALSE, "");
    const tag = /^[a-z0-9]*/.exec(text)?.[0] ?? "";
    if (tag && node.tag !== tag) return false;
    for (const part of text.slice(tag.length).match(/\.[\w-]+|#[\w-]+|\[[^\]]+\]/g) ?? []) {
      if (part.startsWith(".")) {
        if (!node.classes.includes(part.slice(1))) return false;
        continue;
      }
      if (part.startsWith("#")) {
        if (node.attrs["id"] !== part.slice(1)) return false;
        continue;
      }
      const [, key, single, quoted] = ATTRIBUTE.exec(part) ?? [];
      if (key === undefined || !(key in node.attrs)) return false;
      const value = single ?? quoted;
      if (value !== undefined && node.attrs[key] !== value) return false;
    }
    return !(piece.includes(NOT_FALSE) && node.attrs["contenteditable"] === "false");
  });

const below = (root: FakeNode, selector: string): FakeNode[] =>
  root.children.flatMap((child) => [...(matches(child, selector) ? [child] : []), ...below(child, selector)]);

const node = (tag: string, options: { classes?: string[]; attrs?: Record<string, string> } = {}): FakeNode => {
  const attrs = { ...options.attrs };
  const it: FakeNode = {
    tag,
    classes: options.classes ?? [],
    attrs,
    dataset: Object.fromEntries(Object.entries(attrs).filter(([key]) => key.startsWith("data-")).map(([key, value]) => [key.slice(5).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()), value])),
    textContent: "",
    open: false,
    disabled: false,
    parent: null,
    children: [],
    removed: false,
    setAttribute: (name, value) => {
      it.attrs[name] = value;
    },
    getAttribute: (name) => it.attrs[name] ?? null,
    append: (child) => {
      child.parent = it;
      it.children.push(child);
    },
    remove: () => {
      it.removed = true;
      if (it.parent) it.parent.children = it.parent.children.filter((child) => child !== it);
      it.parent = null;
    },
    closest: (selector) => {
      for (let from: FakeNode | null = it; from; from = from.parent) if (matches(from, selector)) return from;
      return null;
    },
    querySelector: (selector) => below(it, selector)[0] ?? null,
    querySelectorAll: (selector) => below(it, selector),
  };
  return it;
};

/** What the app asked the pin route, in order, as `POST /api/pin/acme/app/12`. */
const writes: string[] = [];

/** A page whose document is `body`, with the pin route answering `answers` in order. */
const page = (answers: Array<{ ok: boolean; body?: string }> = [{ ok: true }]) => {
  let click: ((event: unknown) => void) | null = null;
  let keydown: ((event: unknown) => void) | null = null;
  const body = node("body");
  globals["document"] = {
    body,
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      if (type === "click") click = listener;
      if (type === "keydown") keydown = listener;
    },
    getElementById: (id: string) => below(body, `#${id}`)[0] ?? null,
    querySelector: (selector: string) => below(body, selector)[0] ?? null,
    querySelectorAll: (selector: string) => below(body, selector),
    createElement: (tag: string) => node(tag),
  };
  globalThis.fetch = (async (path: string, init?: { method?: string }) => {
    writes.push(`${init?.method ?? "GET"} ${path}`);
    const answer = answers.shift() ?? { ok: true };
    return { ok: answer.ok, text: async () => answer.body ?? "" };
  }) as unknown as typeof fetch;
  installPin();
  expect(click).not.toBeNull();
  expect(keydown).not.toBeNull();
  return {
    body,
    press: (key: string, event: Record<string, unknown> = {}) => (keydown as unknown as (event: unknown) => void)({ key, metaKey: false, ctrlKey: false, altKey: false, target: body, ...event }),
    click: (target: FakeNode) => (click as unknown as (event: unknown) => void)({ target }),
  };
};

/** An Issue page's header, with its Pin button in the state the server rendered. */
const issuePage = (pinned = false, answers?: Array<{ ok: boolean; body?: string }>) => {
  const made = page(answers);
  const button = node("button", { classes: ["pin-toggle"], attrs: { "data-pin": "acme/app#12", "aria-pressed": pinned ? "true" : "false" } });
  button.textContent = pinned ? "Pinned" : "Pin";
  const head = node("div", { classes: ["item-head"] });
  made.body.append(head);
  head.append(button);
  return { ...made, button };
};

const toasts = (body: FakeNode): FakeNode[] => below(body, "#toast");

/* ---------- the Issue page's toggle ---------- */

test("a click pins the Issue and the button says Pinned, and a second click unpins it", async () => {
  writes.length = 0;
  const { button, click } = issuePage(false);

  click(button);
  await settle();

  expect(writes).toEqual(["POST /api/pin/acme/app/12"]);
  expect(button.getAttribute("aria-pressed")).toBe("true");
  expect(button.textContent).toBe("Pinned");
  expect(button.disabled).toBe(false);

  click(button);
  await settle();

  expect(writes).toEqual(["POST /api/pin/acme/app/12", "DELETE /api/pin/acme/app/12"]);
  expect(button.getAttribute("aria-pressed")).toBe("false");
  expect(button.textContent).toBe("Pin");
});

test("a refused pin leaves the button as it was and says why in the toast", async () => {
  writes.length = 0;
  const { body, button, click } = issuePage(false, [{ ok: false, body: "closed" }]);

  click(button);
  await settle();

  expect(button.getAttribute("aria-pressed")).toBe("false");
  expect(button.textContent).toBe("Pin");
  const [toast] = toasts(body);
  expect(toast?.attrs["role"]).toBe("status");
  expect(toast?.textContent).toBe("A closed Issue cannot be pinned");
});

/* ---------- the p key ---------- */

test("the p key toggles the page's Pin button", async () => {
  writes.length = 0;
  const { body, button, press } = issuePage(false);

  press("p");
  await settle();

  expect(writes).toEqual(["POST /api/pin/acme/app/12"]);
  expect(button.getAttribute("aria-pressed")).toBe("true");
  expect(toasts(body)).toEqual([]);
});

test("the p key is text in a field, another shortcut with a modifier, and nothing while Search is open", async () => {
  writes.length = 0;
  const { body, press } = issuePage(false);
  const field = node("textarea");
  body.append(field);
  const search = node("dialog", { attrs: { id: "search-modal" } });
  body.append(search);

  press("p", { target: field });
  press("p", { metaKey: true });
  press("p", { ctrlKey: true });
  press("p", { altKey: true });
  search.open = true;
  press("p");
  await settle();

  expect(writes).toEqual([]);
});

test("a page with no Pin button has nothing for the p key to toggle", async () => {
  writes.length = 0;
  const { press } = page();

  press("p");
  await settle();

  expect(writes).toEqual([]);
});

/* ---------- Home's Unpin button ---------- */

/** One Pinned Issue row, with the Unpin button the server rendered on it. */
const pinnedRow = (number: number): { row: FakeNode; unpin: FakeNode } => {
  const row = node("div", { classes: ["pr-row"] });
  const unpin = node("button", { classes: ["pr-unpin"], attrs: { "data-unpin": `acme/app#${number}`, "aria-label": `Unpin #${number}` } });
  row.append(unpin);
  return { row, unpin };
};

test("unpinning takes the row, then its empty section, then leaves Home saying it has nothing", async () => {
  writes.length = 0;
  const made = page([{ ok: true }]);
  const section = node("section", { classes: ["repo-group"], attrs: { "data-repo": "acme/app" } });
  const empty = node("p", { attrs: { id: "home-empty" } });
  made.body.append(section);
  made.body.append(empty);
  const older = pinnedRow(11);
  const newer = pinnedRow(12);
  section.append(older.row);
  section.append(newer.row);

  made.click(older.unpin);
  await settle();

  expect(writes).toEqual(["DELETE /api/pin/acme/app/11"]);
  expect(older.row.removed).toBe(true);
  // One row is left, so the section stays and Home still has something to show.
  expect(section.removed).toBe(false);
  expect(empty.textContent).toBe("");

  made.click(newer.unpin);
  await settle();

  expect(newer.row.removed).toBe(true);
  expect(section.removed).toBe(true);
  expect(empty.textContent).toBe("No In-flight PRs or Pinned Issues in any Tracked Repository.");
});

test("a refused unpin keeps the row and says why in the toast", async () => {
  writes.length = 0;
  const made = page([{ ok: false, body: "missing" }]);
  const section = node("section", { classes: ["repo-group"], attrs: { "data-repo": "acme/app" } });
  made.body.append(section);
  const row = pinnedRow(12);
  section.append(row.row);

  made.click(row.unpin);
  await settle();

  expect(writes).toEqual(["DELETE /api/pin/acme/app/12"]);
  expect(row.row.removed).toBe(false);
  expect(section.removed).toBe(false);
  expect(toasts(made.body)[0]?.textContent).toBe("This Issue is not known yet");
});
