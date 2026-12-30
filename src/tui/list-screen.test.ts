// What every list screen answers the same way: the row the keys are on, the scroll that keeps it in
// the box, the paging, the Preview's own keys and the focused Item's. Home and the Repository view
// are driven whole, in their own tests, over rows they build; this drives the skeleton alone, over
// rows the tests make up, so a key that moves or a list that scrolls is asserted once.

import { expect, test } from "bun:test";
import { createTestApp, text, type Frame, type Key } from "tui";

import { EPOCH } from "../fake-clock.ts";
import type { Item } from "../github/index.ts";
import { type ItemRow } from "./item-list.ts";
import { createListScreen, listColumns, type ListScreen, type ListSpec } from "./list-screen.ts";
import type { Intent, Screen } from "./screen.ts";

/** An Item the list draws: the skeleton reads its ref, its link and nothing else. */
const item = (number: number): Item => ({
  repo: "acme/busy",
  number,
  kind: "issue",
  title: `Issue ${number}`,
  state: "OPEN",
  author: "owner",
  url: `https://github.com/acme/busy/issues/${number}`,
  updatedAt: new Date(EPOCH).toISOString(),
  body: `Body of ${number}`,
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  labels: [],
  links: [],
});

/** One row of the test's list: an Item's two rows, or a heading the keys pass over. */
type Row = { kind: "item"; item: Item } | { kind: "heading"; label: string };

/** `count` Items, one after the other. */
const items = (count: number): Row[] => Array.from({ length: count }, (_, i) => ({ kind: "item", item: item(i + 1) }) as const);

/** A heading: a row that is drawn and scrolled, and no stop the keys land on. */
const heading = (label: string): Row => ({ kind: "heading", label });

/** The page `enter` pushes: the app owns it, so this one draws nothing and answers nothing. */
const page = (ref: string): Screen => ({
  breadcrumb: () => [ref],
  draw: () => null,
  key: () => false,
  hints: () => "",
  encode: () => ({ stack: { s: "item" }, panes: [] }),
  helpTitle: () => "",
  help: () => [],
});

/** The skeleton's spec for the test's rows: an Item is two rows and a heading one, and the ends are
 * what the test asks for. The Preview says which Item it shows and where it is scrolled, so a key
 * that moves the focus or the Preview shows up on the screen. */
const spec = (ends: Partial<Pick<ListSpec<Row>, "start" | "end">> = {}): ListSpec<Row> => ({
  height: (row) => (row.kind === "item" ? 2 : 1),
  stop: (row) => row.kind === "item",
  id: (row) => (row.kind === "item" ? String(row.item.number) : row.label),
  start: ends.start ?? (() => 0),
  end: ends.end ?? ((stops) => Math.max(0, stops.length - 1)),
  draw: (row, frame, box, y, focused) => {
    const line = row.kind === "item" ? `#${row.item.number} ${row.item.title}` : row.label;
    text(frame, box.x, y, `${focused ? ">" : " "}${line}`, frame.styles.style({ bold: focused }), box);
    if (row.kind === "item") text(frame, box.x, y + 1, `  ${row.item.author}`, undefined, box);
  },
  beside: (frame, box, focused, _now, view) => {
    // Where the Preview can scroll to, as its own drawer finds it.
    view.max = 20;
    view.page = 5;
    text(frame, box.x, box.y, `preview ${focused?.kind === "item" ? `#${focused.item.number}` : "-"} at ${view.top}`, undefined, box);
    return true;
  },
});

interface Shown {
  app: ReturnType<typeof createTestApp>;
  pane: ListScreen<Row>;
  /** Every URL `o` opened, in order. */
  opened: string[];
  /** Every page `enter` or `l` pushed, in order. */
  pushed: string[];
  /** What the last key told the app, null when it asked for nothing. */
  intent: () => Intent | null;
  /** Whether the last key was one the list took. */
  taken: () => boolean;
  press: (shortcut: string) => void;
  lines: () => string[];
  /** The stop the keys are on now, as an index into the list's Items. */
  at: () => number;
}

/** The skeleton over the test's rows, on a test app: a frame draws it and presses reach its keys,
 * the way a screen's own draw and key do. */
const show = (rows: Row[], options: { columns?: number; rows?: number } & Parameters<typeof spec>[0] = {}): Shown => {
  const opened: string[] = [];
  const pushed: string[] = [];
  let intent: Intent | null = null;
  let taken = false;
  const pane = createListScreen<Row>(spec(options), {
    open: (url) => opened.push(url),
    item: (repo, number) => {
      pushed.push(`${repo}#${number}`);
      return page(`#${number}`);
    },
    // The store the Preview's wrap choice is kept in: these tests say nothing about it, and a
    // skeleton that reads nothing holds the setting it opens with.
    store: { setting: () => null, putSetting: () => {} },
  });
  /** The Item the keys are on, as the skeleton's stop names it. */
  const focused = (): ItemRow | null => {
    const stop = pane.focusedStop(rows).stop;
    return stop?.kind === "item" ? { item: stop.item, pr: null } : null;
  };
  const app = createTestApp({
    columns: options.columns ?? 120,
    rows: options.rows ?? 24,
    view: (frame: Frame) => pane.draw(frame, listColumns(frame.rect), rows, EPOCH, "List"),
    keys: (pressed: Key, frame: Frame) => {
      const step = pane.key(pressed, frame, rows, focused());
      taken = step !== false;
      intent = typeof step === "object" ? step : null;
      return taken;
    },
  });
  const lines = (): string[] => {
    app.settle();
    return app.screen();
  };
  return {
    app,
    pane,
    opened,
    pushed,
    intent: () => intent,
    taken: () => taken,
    press: (shortcut) => {
      app.press(shortcut);
      app.settle();
    },
    lines,
    at: () => pane.focusedStop(rows).at,
  };
};

test("j and k move one Item, the arrows with them, and d and u half a page of rows", () => {
  // Four Items, with a heading the keys pass over between the second and the third.
  const shown = show([...items(2), heading("Pinned"), ...items(2)], { rows: 21, columns: 99 });
  expect(shown.at()).toBe(0);

  shown.press("j");
  expect(shown.at()).toBe(1);
  shown.press("k");
  expect(shown.at()).toBe(0);

  // The heading is drawn where it stands, and no key lands on it.
  expect(shown.lines().join("\n")).toContain("Pinned");
  shown.press("j");
  shown.press("j");
  expect(shown.at()).toBe(2);

  shown.press("down");
  expect(shown.at()).toBe(3);
  shown.press("up");
  expect(shown.at()).toBe(2);

  // An Item is two rows, so half of the list's 21 rows is ten: five Items, and the end is nearer.
  shown.press("g");
  shown.press("g");
  expect(shown.at()).toBe(0);
  shown.press("d");
  expect(shown.at()).toBe(3);
  shown.press("ctrl+u");
  expect(shown.at()).toBe(0);

  // The focus is drawn: one row carries the marker, and it is the Item the keys are on.
  const marked = shown.lines().filter((line) => line.includes(">"));
  expect(marked).toHaveLength(1);
  expect(marked[0]).toContain("#1 Issue 1");
});

test("d and u move half of what the list shows, counted in rows, not in Items", () => {
  const shown = show(items(12), { columns: 99, rows: 24 });
  // Twenty-four rows, less the box's two borders: `pageOf`'s half page is five Items.
  shown.press("d");
  expect(shown.at()).toBe(5);
  shown.press("u");
  expect(shown.at()).toBe(0);
  shown.press("ctrl+d");
  shown.press("ctrl+d");
  expect(shown.at()).toBe(10);
});

test("gg and G go to the ends the screen names", () => {
  // A screen whose ends are not the first and last stop, as a Home with a header over its Items.
  const shown = show([heading("acme/busy"), ...items(4)], {
    columns: 99,
    start: () => 0,
    end: (stops) => Math.max(0, stops.length - 2),
  });
  expect(shown.at()).toBe(0);

  shown.press("G");
  expect(shown.at()).toBe(2);
  // The two `g`s are one chord, and the end they name is the screen's own start.
  shown.press("g");
  shown.press("g");
  expect(shown.at()).toBe(0);
});

test("the list scrolls so the focused row shows whole, and no further than its rows", () => {
  const shown = show(items(12), { columns: 99, rows: 9 });
  expect(shown.lines()[1]).toContain("#1 Issue 1");

  // The last Item's two rows show whole at the bottom, and the list stops there.
  shown.press("G");
  const lines = shown.lines();
  expect(lines.join("\n")).not.toContain("#1 Issue 1");
  expect(lines[6]).toContain("#12 Issue 12");
  expect(lines[7]).toContain("owner");

  shown.press("g");
  shown.press("g");
  expect(shown.lines()[1]).toContain("#1 Issue 1");
});

test("J and K scroll the Preview, D and U by half a page, and moving the focus starts the next Item at its top", () => {
  const shown = show(items(4), { columns: 120 });
  expect(shown.lines()[0]).toContain("preview #1 at 0");

  shown.press("J");
  expect(shown.lines()[0]).toContain("preview #1 at 1");
  shown.press("K");
  expect(shown.lines()[0]).toContain("preview #1 at 0");
  shown.press("D");
  expect(shown.lines()[0]).toContain("preview #1 at 5");
  shown.press("U");
  expect(shown.lines()[0]).toContain("preview #1 at 0");

  // Another Item's Preview starts at its own top.
  shown.press("J");
  shown.press("j");
  expect(shown.lines()[0]).toContain("preview #2 at 0");
});

test("o opens the focused Item on GitHub and y copies its link, and a key no list answers is the screen's", () => {
  const shown = show(items(2), { columns: 99 });

  shown.press("o");
  expect(shown.opened).toEqual(["https://github.com/acme/busy/issues/1"]);

  shown.press("y");
  expect(shown.app.copied()).toEqual(["https://github.com/acme/busy/issues/1"]);
  expect(shown.intent()).toEqual({ kind: "copied", url: "https://github.com/acme/busy/issues/1" });

  // `p` is a screen's own key, and a list with no Item has nothing to open.
  shown.press("p");
  expect(shown.taken()).toBe(false);
  const empty = show([], { columns: 99 });
  empty.press("enter");
  expect(empty.taken()).toBe(false);
  expect(empty.pushed).toEqual([]);
});

test("enter and l push the focused Item's page", () => {
  const shown = show(items(2), { columns: 99 });
  shown.press("j");

  shown.press("enter");
  expect(shown.pushed).toEqual(["acme/busy#2"]);
  expect(shown.intent()).toMatchObject({ kind: "push" });
  shown.press("l");
  expect(shown.pushed).toEqual(["acme/busy#2", "acme/busy#2"]);
});

test("the Preview is drawn beside the list at 100 columns and up, and the body is the list below that", () => {
  for (const [columns, preview] of [[99, false], [100, true]] as const) {
    const shown = show(items(2), { columns });
    shown.lines();
    expect(shown.pane.previewDrawn()).toBe(preview);
    expect(shown.lines().join("\n").includes("preview #1 at 0")).toBe(preview);
  }
});

test("`reset` forgets the rows and the press of the list it leaves", () => {
  const shown = show(items(3));
  /** A left press on the row that reads `words`, where the last frame drew it. */
  const press = (words: string): (() => boolean | Key) => {
    const lines = shown.lines();
    const y = lines.findIndex((line) => line.includes(words));
    const report = { action: "press", button: "left", x: lines[y]!.indexOf(words), y } as const;
    const key: Key = { name: "mouse", text: "", base: "mouse", event: "press", ctrl: false, alt: false, shift: false, alone: true, mouse: report };
    return () => shown.pane.mouse(key, items(3));
  };
  const first = press("#1 ");
  const second = press("#2 ");

  // Before the next frame, the rows of the list left behind are nobody's.
  shown.pane.reset();
  second();
  expect(shown.at()).toBe(0);

  shown.app.frame.redraw();
  shown.app.settle();
  first();
  shown.pane.reset();
  shown.app.frame.redraw();
  shown.app.settle();
  // The press before the reset counts for nothing: this one is a first click, not `enter`.
  expect(first()).toBe(true);
});
