import { afterEach, expect, test } from "bun:test";

import { MARK, pairRows, parsePatch, type Row } from "../../diff.ts";
import { splitHtml } from "../diff.ts";
import { drawnFrom, installDiffView, syncSplitViews } from "./diff.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  delete globals["document"];
  delete globals["localStorage"];
  delete globals["IntersectionObserver"];
});

/** A patch with a hunk, context, one removal against three additions, and the trailing note. */
const patch = ["@@ -10,2 +10,4 @@", " ctx", "-gone", "+one", "+two", "+three", "\\ No newline at end of file"].join("\n");

/** The split table the server sent for that patch on main, before the browser built it. */
const SPLIT = `<table class="diff diff-split"><tr class="hunk"><td class="ln"></td><td class="tx hunk" colspan="3">@@ -10,2 +10,4 @@</td></tr><tr><td class="ln ctx">10</td><td class="tx ctx">ctx</td><td class="ln ctx">10</td><td class="tx ctx">ctx</td></tr><tr><td class="ln del">11</td><td class="tx del">gone</td><td class="ln add">11</td><td class="tx add">one</td></tr><tr><td class="ln"></td><td class="tx gap"></td><td class="ln add">12</td><td class="tx add">two</td></tr><tr><td class="ln"></td><td class="tx gap"></td><td class="ln add">13</td><td class="tx add">three</td></tr><tr class="note"><td class="ln"></td><td class="tx note" colspan="3">\\ No newline at end of file</td></tr></table>`;

const text = (value: string) => ({ textContent: value });

/** One token span as the server writes it: its characters, and the class naming its colour pair. */
type Shown = { text: string; cls: string };

/** One child node of a `.tx` cell as the browser has it: the characters, and the palette class of a
 * span — a run in the code's own colour is a text node, with no class at all. */
type Child = { nodeType: number; textContent: string; classList: string[] };

/** The node type of a text node, which is how a run drawn plain is told from a span. */
const TEXT_NODE = 3;

/** One stacked line's text cell as the page has it: the marker, then the runs the server drew, a
 * node each — a span for a colour the palette named, the bare characters for the plain one, which
 * the browser parses as one text node. A line the server drew plain has no span at all. */
const cell = (row: Row, tokens: readonly Shown[]) => {
  const runs = tokens.length ? tokens : [{ text: row.text, cls: "" }];
  const nodes: Child[] = runs.map((token) =>
    token.cls === ""
      ? { nodeType: TEXT_NODE, textContent: token.text, classList: [] }
      : { nodeType: 1, textContent: token.text, classList: ["tk", token.cls] },
  );
  const first = nodes[0];
  if (first === undefined || first.nodeType !== TEXT_NODE) nodes.unshift({ nodeType: TEXT_NODE, textContent: MARK[row.kind], classList: [] });
  else first.textContent = `${MARK[row.kind]}${first.textContent}`;
  return {
    textContent: nodes.map((node) => node.textContent).join(""),
    childNodes: nodes,
    // What the page read a cell's runs off before it read the cell's children: the spans alone.
    querySelectorAll: (selector: string) => (selector === ".tk" ? nodes.filter((node) => node.nodeType !== TEXT_NODE) : []),
  };
};

/** One `.dl` as the server renders it: kind as a class, the numbers as `.ln`, the text as `.tx`. */
const line = (row: Row, tokens: readonly Shown[] = []) => ({
  classList: { contains: (name: string) => name === row.kind },
  querySelectorAll: (selector: string) =>
    selector === ".ln"
      ? [text(row.old === null ? "" : String(row.old)), text(row.new === null ? "" : String(row.new))]
      : [],
  querySelector: () => cell(row, tokens),
});

/** One file's `.diff-stacked`, recording what the browser inserts after it. `tokens` is what each
 * row's line was drawn with, by row. */
const stacked = (rows: Row[], tokens: (row: Row) => readonly Shown[] = () => []) => {
  const built: { where: string; markup: string }[] = [];
  const element = {
    built,
    open: false,
    nextElementSibling: null as { classList: { contains(name: string): boolean } } | null,
    querySelectorAll: () => rows.map((row) => line(row, tokens(row))),
    querySelector: () => element,
    closest: (selector: string) => (selector === "details.file" ? element : null),
    insertAdjacentHTML(where: string, markup: string) {
      built.push({ where, markup });
      element.nextElementSibling = { classList: { contains: (name: string) => name === "diff-split" } };
    },
  };
  return element;
};

/** One element of the fake page: the view its `data-diff-view` names (if any) and its parent. */
type Item = {
  tagName: string;
  parent: Item | null;
  dataset: Record<string, string>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  closest(selector: string): Item | null;
};

/** Whether `selector` names this element: an optional tag name, then the attribute it must carry,
 * which is the one shape of selector `diff.ts` asks a document for. */
const named = (it: Item, selector: string): boolean => {
  const [tag = "", attribute = ""] = selector.replace("]", "").split("[");
  return (tag === "" || tag === it.tagName) && attribute !== "" && it.getAttribute(attribute) !== null;
};

const item = (tagName: string, view: string | null = null, parent: Item | null = null): Item => {
  const attributes: Record<string, string> = view ? { "data-diff-view": view } : {};
  const it: Item = {
    tagName,
    parent,
    dataset: view ? { diffView: view } : {},
    getAttribute: (name) => attributes[name] ?? null,
    setAttribute: (name, value) => {
      attributes[name] = value;
    },
    closest: (selector) => {
      for (let node: Item | null = it; node; node = node.parent) if (named(node, selector)) return node;
      return null;
    },
  };
  return it;
};

/** One Stacked / Split button, which records the pressed state it is given. */
const button = (view: string) => item("button", view);

/** A page whose `<html>` names `view`, whose Diff panel holds `files`, and whose buttons are the
 * two view options. `show` fires the observer as a file's scroll into view would; `toggle` as a
 * file opening would. */
const page = (view: string | null, files: ReturnType<typeof stacked>[], buttons = [button("stacked"), button("split")]) => {
  const html = item("html", view);
  for (const it of buttons) it.parent = html;
  const carrying = [html, ...buttons];
  const written: string[] = [];
  const clicks: ((event: { target: Item }) => void)[] = [];
  const toggles: ((event: { target: Item }) => void)[] = [];
  let observer: { callback: (entries: { isIntersecting: boolean; target: object }[]) => void; watching: object[] } | null = null;
  globals["document"] = {
    documentElement: html,
    addEventListener: (type: string, handler: (event: { target: Item }) => void) => {
      if (type === "click") clicks.push(handler);
      if (type === "toggle") toggles.push(handler);
    },
    querySelectorAll: (selector: string) =>
      selector === "details.file" ? files : carrying.filter((it) => named(it, selector)),
  };
  globals["localStorage"] = { setItem: (key: string, value: string) => written.push(`${key}=${value}`) };
  globals["IntersectionObserver"] = class {
    callback: (entries: { isIntersecting: boolean; target: object }[]) => void;
    watching: object[] = [];
    constructor(callback: (entries: { isIntersecting: boolean; target: object }[]) => void) {
      this.callback = callback;
      observer = this;
    }
    observe(target: object) {
      this.watching.push(target);
    }
    unobserve(target: object) {
      const at = this.watching.indexOf(target);
      if (at >= 0) this.watching.splice(at, 1);
    }
    disconnect() {
      this.watching.length = 0;
    }
  };
  installDiffView();
  return {
    buttons,
    html,
    written,
    click: (target: Item) => clicks.forEach((handler) => handler({ target })),
    show: (...targets: object[]) => observer?.callback(targets.map((target) => ({ isIntersecting: true, target }))),
    toggle: (target: object) => toggles.forEach((handler) => handler({ target: target as Item })),
  };
};

test("the rows read off the stacked lines rebuild the split table the server used to send", () => {
  const rebuilt = splitHtml(pairRows(drawnFrom(stacked(parsePatch(patch)) as unknown as Element).rows));
  expect(String(rebuilt)).toBe(SPLIT);
});

test("the split table keeps the colours the stacked lines were drawn with", () => {
  const KEYWORD: Shown = { text: "one", cls: "t7" };
  const file = stacked(parsePatch(patch), (row) => (row.kind === "add" && row.text === "one" ? [KEYWORD] : []));
  const { buttons, click, show } = page("split", [file]);

  syncSplitViews();
  show(file);
  click(buttons[1]!);

  const built = file.built[0]?.markup ?? "";
  // The one run the server drew, on the cell whose stacked line had it, in the class it was painted
  // with: the browser copies the class, never the colours behind it.
  expect(built).toContain(`<td class="tx add"><span class="tk ${KEYWORD.cls}">one</span></td>`);
  // A line the server drew plain stays plain: its text is the cell's own.
  expect(built).toContain(`<td class="tx ctx">ctx</td>`);
});

test("a split cell keeps the plain text between the runs the palette named", () => {
  const rows = parsePatch("@@ -1,1 +1,1 @@\n+jest.mock('../src/logger', () => ({");
  const runs: Shown[] = [
    { text: "jest.", cls: "" },
    { text: "mock", cls: "t3" },
    { text: "(", cls: "" },
    { text: "'../src/logger'", cls: "t0" },
    { text: ", () ", cls: "" },
    { text: "=>", cls: "t4" },
    { text: " ({", cls: "" },
  ];
  const file = stacked(rows, () => runs);
  const { show } = page("split", [file]);

  syncSplitViews();
  show(file);

  const built = file.built[0]?.markup ?? "";
  // Every character of the line reaches the split cell: the runs the palette named keep their span,
  // and the characters between them stay the text they are. The stacked cell of this line is the
  // same, which is what the split view promises.
  expect(built).toContain(
    `<td class="tx add">jest.<span class="tk t3">mock</span>(<span class="tk t0">&#39;../src/logger&#39;</span>, () <span class="tk t4">=&gt;</span> ({</td>`,
  );
});

test("the stacked view builds no split table", () => {
  const file = stacked(parsePatch(patch));
  page(null, [file]);

  syncSplitViews();

  expect(file.built).toEqual([]);
});

test("the split view builds a file's table when it first comes on screen, and not before", () => {
  const first = stacked(parsePatch(patch));
  const second = stacked(parsePatch(patch));
  const { show } = page("split", [first, second]);

  syncSplitViews();
  expect([first.built.length, second.built.length]).toEqual([0, 0]);

  show(first);

  expect(first.built).toEqual([{ where: "afterend", markup: SPLIT }]);
  expect(second.built).toEqual([]);
});

test("switching to Split builds what is on screen, and switching back and forth adds no table", () => {
  const file = stacked(parsePatch(patch));
  const { buttons, click, show } = page(null, [file]);

  syncSplitViews();
  show(file);
  expect(file.built).toEqual([]);

  click(buttons[1]!);
  expect(file.built).toEqual([{ where: "afterend", markup: SPLIT }]);

  click(buttons[0]!);
  click(buttons[1]!);
  expect(file.built).toEqual([{ where: "afterend", markup: SPLIT }]);
});

test("a file opened in the split view builds its table even before it scrolls into view", () => {
  const file = stacked(parsePatch(patch));
  const { toggle } = page("split", [file]);

  file.open = true;
  toggle(file);

  expect(file.built).toEqual([{ where: "afterend", markup: SPLIT }]);
});

test("the switch says which view is on, on its own buttons and not on the page's own state", () => {
  const split = page("split", []);
  syncSplitViews();
  expect(split.buttons.map((it) => it.getAttribute("aria-pressed"))).toEqual(["false", "true"]);
  expect(split.html.getAttribute("aria-pressed")).toBe(null);

  const stacked = page(null, []);
  syncSplitViews();
  expect(stacked.buttons.map((it) => it.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
  expect(stacked.html.getAttribute("aria-pressed")).toBe(null);
});

test("a click outside the switch re-saves nothing", () => {
  const { written, click, html } = page("split", []);

  click(item("p", null, html));

  expect(written).toEqual([]);
  expect(html.getAttribute("aria-pressed")).toBe(null);
});
