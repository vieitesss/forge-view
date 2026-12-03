import { afterEach, expect, test } from "bun:test";

import { copyLinkKey, installCopyLink, type CopyLinkKeyContext } from "./copy-link.ts";

const globals = globalThis as unknown as Record<string, unknown>;
const savedNavigator = globalThis.navigator;

afterEach(() => {
  delete globals["document"];
  globalThis.navigator = savedNavigator;
});

/** One keydown, with every key but the chord's and every page state at its quiet default. */
const press = (key: string, overrides: Partial<CopyLinkKeyContext> = {}) =>
  copyLinkKey({
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    searchOpen: false,
    composing: false,
    repeat: false,
    ...overrides,
  });

test("⌘⇧Y copies the page's GitHub link", () => {
  expect(press("y", { metaKey: true, shiftKey: true })).toBe(true);
});

test("Ctrl+Shift+Y copies it off macOS", () => {
  expect(press("y", { ctrlKey: true, shiftKey: true })).toBe(true);
});

test("uppercase Y, as Shift types it, copies on either modifier", () => {
  expect(press("Y", { metaKey: true, shiftKey: true })).toBe(true);
  expect(press("Y", { ctrlKey: true, shiftKey: true })).toBe(true);
});

test("a bare y does nothing", () => {
  expect(press("y")).toBe(false);
});

test("the modifier without Shift does not copy", () => {
  expect(press("y", { metaKey: true })).toBe(false);
  expect(press("y", { ctrlKey: true })).toBe(false);
});

test("a chord holding Alt does not copy", () => {
  expect(press("y", { metaKey: true, shiftKey: true, altKey: true })).toBe(false);
  expect(press("y", { ctrlKey: true, shiftKey: true, altKey: true })).toBe(false);
});

test("the chord on another key does nothing", () => {
  expect(press("h", { metaKey: true, shiftKey: true })).toBe(false);
  expect(press("k", { metaKey: true, shiftKey: true })).toBe(false);
});

test("an open Search picker keeps the chord", () => {
  expect(press("y", { metaKey: true, shiftKey: true, searchOpen: true })).toBe(false);
  expect(press("y", { ctrlKey: true, shiftKey: true, searchOpen: true })).toBe(false);
});

test("a key pressed mid-composition does not copy", () => {
  expect(press("y", { metaKey: true, shiftKey: true, composing: true })).toBe(false);
  expect(press("y", { ctrlKey: true, shiftKey: true, composing: true })).toBe(false);
});

test("a repeated keydown does not copy", () => {
  expect(press("y", { metaKey: true, shiftKey: true, repeat: true })).toBe(false);
  expect(press("y", { ctrlKey: true, shiftKey: true, repeat: true })).toBe(false);
});

/** One DOM node, as much of it as the install path touches. */
interface FakeNode {
  id: string;
  role: string;
  textContent: string;
  children: FakeNode[];
  gone: boolean;
  setAttribute: (name: string, value: string) => void;
  append: (child: FakeNode) => void;
  remove: () => void;
}

/** A page with one marked link and a body, and a clipboard that records or refuses the write. */
const page = (href: string | null, options: { refuse?: boolean } = {}) => {
  let handler: ((event: unknown) => void) | null = null;
  const copied: string[] = [];
  const made: FakeNode[] = [];
  const node = (): FakeNode => {
    const it: FakeNode = {
      id: "",
      role: "",
      textContent: "",
      children: [],
      gone: false,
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
    querySelector: (selector: string) =>
      selector === "[data-gh-link]" && href !== null ? { getAttribute: (name: string) => (name === "href" ? href : null) } : null,
    createElement: () => node(),
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      if (type === "keydown") handler = listener;
    },
    body,
  };
  globalThis.navigator = {
    clipboard: {
      writeText: async (text: string) => {
        if (options.refuse) throw new Error("denied");
        copied.push(text);
      },
    },
  } as unknown as Navigator;
  installCopyLink();
  expect(handler).not.toBeNull();
  return { handler: handler as unknown as (event: unknown) => void, copied, made, body };
};

/** The chord as the browser delivers it, with a page that would keep the hash in its own URL. */
const chord = () => {
  let prevented = 0;
  const event = {
    key: "y",
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: true,
    isComposing: false,
    keyCode: 89,
    repeat: false,
    preventDefault: () => (prevented += 1),
  };
  return { event, prevented: () => prevented };
};

const toasts = (made: FakeNode[]) => made.filter((it) => it.id === "toast" && !it.gone);

test("the chord copies the marked link's href, never the page's hash", async () => {
  const { handler, copied } = page("https://github.com/acme/app/pull/5");
  const { event, prevented } = chord();

  handler(event);
  await Bun.sleep(0);

  expect(prevented()).toBe(1);
  expect(copied).toEqual(["https://github.com/acme/app/pull/5"]);
});

test("a page without the link does nothing at all", async () => {
  const { handler, copied, made } = page(null);
  const { event, prevented } = chord();

  handler(event);
  await Bun.sleep(0);

  expect(prevented()).toBe(0);
  expect(copied).toEqual([]);
  expect(toasts(made)).toEqual([]);
});

test("a copied link is announced in a toast with the URL, and a second press replaces it", async () => {
  const { handler, made } = page("https://github.com/acme/app/pull/5");

  handler(chord().event);
  await Bun.sleep(0);
  const [first] = toasts(made);
  expect(first?.role).toBe("status");
  expect(first?.textContent).toBe("Copied GitHub link");
  expect(first?.children.map((it) => it.textContent)).toEqual(["https://github.com/acme/app/pull/5"]);

  handler(chord().event);
  await Bun.sleep(0);
  expect(toasts(made)).toHaveLength(1);
});

test("a refused write says so instead", async () => {
  const { handler, made } = page("https://github.com/acme/app/pull/5", { refuse: true });

  handler(chord().event);
  await Bun.sleep(0);

  const [toast] = toasts(made);
  expect(toast?.textContent).toBe("Couldn't copy the GitHub link");
  expect(toast?.children).toEqual([]);
});
