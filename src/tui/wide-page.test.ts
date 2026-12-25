import { expect, test } from "bun:test";
import { createTestApp, type Frame, type Key, type MouseAction, type MouseButton } from "tui";

import { DIFF_TREE_SETTING, DIFF_TREE_WIDTH_SETTING, createDiffView } from "./diff-view.ts";
import { settingsOf } from "./settings-testing.ts";
import { createWideColumn, leftColumn } from "./wide-page.ts";

test("the left column splits its height evenly between History and Files, the right pane beside it", () => {
  const left = leftColumn(
    { x: 1, y: 2, columns: 150, rows: 8 },
    { width: 45, history: "shown", files: "shown", focus: "history" },
  );
  expect(left.history).toEqual({ x: 1, y: 2, columns: 45, rows: 4 });
  expect(left.files).toEqual({ x: 1, y: 6, columns: 45, rows: 4 });
  expect(left.rail).toBeNull();
  expect(left.edge).toBe(46);
  expect(left.historyFolded).toBe(false);
  expect(left.filesFolded).toBe(false);
  expect(left.right).toEqual({ x: 47, y: 2, columns: 104, rows: 8 });
});

test("a hidden left pane folds to its title row in its own place and the other takes the rest", () => {
  const filesFolded = leftColumn(
    { x: 0, y: 0, columns: 100, rows: 5 },
    { width: 30, history: "shown", files: "folded", focus: "history" },
  );
  expect(filesFolded.history).toEqual({ x: 0, y: 0, columns: 30, rows: 4 });
  expect(filesFolded.files).toEqual({ x: 0, y: 4, columns: 30, rows: 1 });
  expect(filesFolded.historyFolded).toBe(false);
  expect(filesFolded.filesFolded).toBe(true);

  const historyFolded = leftColumn(
    { x: 0, y: 0, columns: 100, rows: 5 },
    { width: 30, history: "folded", files: "shown", focus: "files" },
  );
  expect(historyFolded.history).toEqual({ x: 0, y: 0, columns: 30, rows: 1 });
  expect(historyFolded.files).toEqual({ x: 0, y: 1, columns: 30, rows: 4 });
  expect(historyFolded.historyFolded).toBe(true);
  expect(historyFolded.filesFolded).toBe(false);
});

test("both hidden panes become a one-cell rail and a blank column, with no divider", () => {
  const rail = leftColumn(
    { x: 1, y: 2, columns: 150, rows: 8 },
    { width: 45, history: "folded", files: "folded", focus: "history" },
  );
  expect(rail.history).toBeNull();
  expect(rail.files).toBeNull();
  expect(rail.rail).toEqual({ x: 1, y: 2, columns: 1, rows: 8 });
  expect(rail.edge).toBeNull();
  expect(rail.right).toEqual({ x: 3, y: 2, columns: 148, rows: 8 });
});

test("History alone takes the column, and a page with no Files still rails History when hidden", () => {
  const shown = leftColumn(
    { x: 0, y: 0, columns: 80, rows: 6 },
    { width: 25, history: "shown", files: "absent", focus: "history" },
  );
  expect(shown.history).toEqual({ x: 0, y: 0, columns: 25, rows: 6 });
  expect(shown.files).toBeNull();
  expect(shown.rail).toBeNull();
  expect(shown.right).toEqual({ x: 26, y: 0, columns: 54, rows: 6 });

  const folded = leftColumn(
    { x: 0, y: 0, columns: 80, rows: 6 },
    { width: 25, history: "folded", files: "absent", focus: "history" },
  );
  expect(folded.history).toBeNull();
  expect(folded.files).toBeNull();
  expect(folded.rail).toEqual({ x: 0, y: 0, columns: 1, rows: 6 });
  expect(folded.edge).toBeNull();
  expect(folded.right).toEqual({ x: 2, y: 0, columns: 78, rows: 6 });
});

test("the left column stays inside a narrow area and a short height without losing the blank column", () => {
  const narrow = leftColumn(
    { x: 3, y: 4, columns: 10, rows: 3 },
    { width: 20, history: "shown", files: "shown", focus: "history" },
  );
  expect(narrow.history).toEqual({ x: 3, y: 4, columns: 9, rows: 2 });
  expect(narrow.files).toEqual({ x: 3, y: 6, columns: 9, rows: 1 });
  expect(narrow.edge).toBe(12);
  expect(narrow.right).toEqual({ x: 13, y: 4, columns: 0, rows: 3 });

  const shortFolded = leftColumn(
    { x: 0, y: 0, columns: 10, rows: 2 },
    { width: 4, history: "folded", files: "shown", focus: "files" },
  );
  expect(shortFolded.history).toEqual({ x: 0, y: 0, columns: 4, rows: 1 });
  expect(shortFolded.files).toEqual({ x: 0, y: 1, columns: 4, rows: 1 });
  expect(shortFolded.right).toEqual({ x: 5, y: 0, columns: 5, rows: 2 });
});

test("on fewer than six rows one shown left pane opens and the other folds, keeping the keys' pane open unless the right pane has them", () => {
  for (const focus of ["history", "files", "diff"] as const) {
    for (let rows = 1; rows <= 6; rows += 1) {
      const left = leftColumn(
        { x: 0, y: 0, columns: 20, rows },
        { width: 6, history: "shown", files: "shown", focus },
      );
      expect(left.rail).toBeNull();
      if (rows === 6) {
        expect(left.history).toEqual({ x: 0, y: 0, columns: 6, rows: 3 });
        expect(left.files).toEqual({ x: 0, y: 3, columns: 6, rows: 3 });
        expect(left.historyFolded).toBe(false);
        expect(left.filesFolded).toBe(false);
      } else if (focus === "files") {
        expect(left.history).toEqual({ x: 0, y: 0, columns: 6, rows: 1 });
        expect(left.files).toEqual({ x: 0, y: 1, columns: 6, rows: rows - 1 });
        expect(left.historyFolded).toBe(true);
        expect(left.filesFolded).toBe(false);
      } else {
        expect(left.history).toEqual({ x: 0, y: 0, columns: 6, rows: rows - 1 });
        expect(left.files).toEqual({ x: 0, y: rows - 1, columns: 6, rows: 1 });
        expect(left.historyFolded).toBe(false);
        expect(left.filesFolded).toBe(true);
      }
      expect(left.edge).toBe(6);
      expect(left.right).toEqual({ x: 7, y: 0, columns: 13, rows });
    }
  }
});

test("the left column leaves the area whole when the page has neither pane", () => {
  const none = leftColumn(
    { x: 2, y: 1, columns: 40, rows: 5 },
    { width: 20, history: "absent", files: "absent", focus: "history" },
  );
  expect(none.history).toBeNull();
  expect(none.files).toBeNull();
  expect(none.rail).toBeNull();
  expect(none.edge).toBeNull();
  expect(none.right).toEqual({ x: 2, y: 1, columns: 40, rows: 5 });
});

/** One key as the terminal sends it: a press with no modifier unless overridden. */
const key = (text: string, held: { name?: Key["name"]; shift?: boolean } = {}): Key => ({
  name: held.name ?? "char",
  text,
  base: text,
  event: "press",
  ctrl: false,
  alt: false,
  shift: held.shift ?? false,
  alone: true,
});

/** The mouse, as the terminal sends one: a button's press, its drag, or its let-go at a column. */
const mouse = (action: MouseAction, x: number, button: MouseButton = "left"): Key => ({
  name: "mouse",
  text: "",
  base: "",
  event: "press",
  ctrl: false,
  alt: false,
  shift: false,
  alone: true,
  mouse: { action, button, x, y: 1 },
});

/** A frame with only the rect the divider's measurement reads. */
const frameOf = (columns: number): Frame => createTestApp({ columns, rows: 8, view: () => {} }).frame;

test("the wide column's width keys and mouse step and remember one configurable width", () => {
  const store = settingsOf();
  const frame = frameOf(150);
  const column = createWideColumn({
    store,
    historySetting: "tui.test.history",
    hasFiles: () => false,
    diffView: () => null,
    forgetChord: () => {},
  });
  // At 150 columns the page has 148: the tree's share is 44, its least is 20 and the patch keeps 40.
  expect(column.widthSetting()).toBeNull();
  expect(column.widthKey(key(">"), frame)).toBe(true);
  expect(store.values.get(DIFF_TREE_WIDTH_SETTING)).toBe("48");
  expect(column.widthSetting()).toBe("48");

  expect(column.widthKey(key("x"), frame)).toBe(false);
  expect(column.widthKey(key("="), frame)).toBe(true);
  expect(column.widthSetting()).toBeNull();
  expect(store.values.get(DIFF_TREE_WIDTH_SETTING)).toBe("");

  // The edge of a 40-column tree is column 41: a press takes it, a drag moves it live, and letting go
  // remembers the width it came to. A store absent a width draws the share, so set 40 first.
  store.putSetting(DIFF_TREE_WIDTH_SETTING, "40");
  expect(column.mouseKey(mouse("press", 41), frame)).toBe(true);
  expect(column.mouseKey(mouse("drag", 45), frame)).toBe(true);
  expect(column.widthSetting()).toBe("44");
  expect(store.values.get(DIFF_TREE_WIDTH_SETTING)).toBe("40");
  expect(column.mouseKey(mouse("release", 45), frame)).toBe(true);
  expect(column.widthSetting()).toBe("44");
  expect(store.values.get(DIFF_TREE_WIDTH_SETTING)).toBe("44");
});

test("the wide column's mouse and width keys do nothing on a rail or below 150 columns", () => {
  const store = settingsOf({ [DIFF_TREE_WIDTH_SETTING]: "40", "tui.test.history": "hidden" });
  const frame = frameOf(150);
  const column = createWideColumn({
    store,
    historySetting: "tui.test.history",
    hasFiles: () => false,
    diffView: () => null,
    forgetChord: () => {},
  });
  expect(column.widthKey(key(">"), frame)).toBe(false);
  expect(column.mouseKey(mouse("press", 41), frame)).toBe(false);
  column.setHistoryShown(true);
  const narrow = frameOf(149);
  expect(column.mouseKey(mouse("press", 41), narrow)).toBe(false);
  // A drag the column loses ends, so a later drag with no press moves nothing.
  expect(column.mouseKey(mouse("press", 41), frame)).toBe(true);
  column.endDrag();
  expect(column.mouseKey(mouse("drag", 50), frame)).toBe(false);
});

test("a page that draws its divider at every width takes the mouse below 150 columns", () => {
  const store = settingsOf({ [DIFF_TREE_WIDTH_SETTING]: "30" });
  const column = createWideColumn({
    store,
    historySetting: "tui.test.history",
    hasFiles: () => true,
    diffView: () => null,
    forgetChord: () => {},
    mouseAtEveryWidth: true,
  });
  const narrow = frameOf(120);
  // At 120 columns the page has 118; the tree's 30 columns put its edge at column 31.
  expect(column.mouseKey(mouse("press", 31), narrow)).toBe(true);
  expect(column.mouseKey(mouse("drag", 35), narrow)).toBe(true);
  expect(column.widthSetting()).toBe("34");
});

test("the wide column owns its panes' visibility, focus and keys", () => {
  const store = settingsOf();
  const historySetting = "tui.test.history";
  const view = createDiffView({ kind: "all" }, [], { settings: store });
  let hasFiles = true;
  let forgotten = 0;
  const column = createWideColumn({
    store,
    historySetting,
    hasFiles: () => hasFiles,
    diffView: () => view,
    forgetChord: () => {
      forgotten += 1;
    },
  });
  expect(column.historyShown()).toBe(true);
  expect(column.filesShown()).toBe(true);
  expect(column.columnShown()).toBe(true);

  column.setFocus("history");
  expect(column.focus).toBe("history");
  column.setHistoryShown(false);
  expect(column.historyShown()).toBe(false);
  expect(store.values.get(historySetting)).toBe("hidden");
  expect(column.focus).toBe("diff");

  column.setFocus("files");
  expect(view.focus).toBe("tree");
  column.setFilesShown(false);
  expect(column.filesShown()).toBe(false);
  expect(view.treeShown).toBe(false);
  expect(store.values.get(DIFF_TREE_SETTING)).toBe("hidden");
  expect(column.focus).toBe("diff");
  expect(view.focus).toBe("diff");

  column.focusLeft("history");
  expect(column.historyShown()).toBe(true);
  expect(column.focus).toBe("history");
  expect(forgotten).toBe(1);
  column.focusLeft("files");
  expect(column.filesShown()).toBe(true);
  expect(column.focus).toBe("files");
  expect(view.focus).toBe("tree");
  expect(forgotten).toBe(2);

  // Hiding a pane without the keys leaves the keys where they are.
  column.setFocus("history");
  column.setFilesShown(false);
  expect(column.focus).toBe("history");
  hasFiles = false;
  expect(column.filesShown()).toBe(false);
  column.setFocus("diff");
  expect(column.focusLeft("files")).toBe(true);
  expect(column.focus).toBe("diff");
});

test("the wide column settles the keys off hidden panes and lays out its panes", () => {
  const historySetting = "tui.test.history";
  const store = settingsOf({ [historySetting]: "hidden" });
  const view = createDiffView({ kind: "all" }, [], { settings: store });
  let hasFiles = true;
  const column = createWideColumn({
    store,
    historySetting,
    hasFiles: () => hasFiles,
    diffView: () => view,
    forgetChord: () => {},
  });
  column.setFocus("history");
  column.settleFocus();
  expect(column.focus).toBe("diff");

  column.setFocus("files");
  store.putSetting(DIFF_TREE_SETTING, "hidden");
  column.settleFocus();
  expect(column.focus).toBe("diff");

  // The page's detail can say there is no Files before its own state does.
  column.setFilesShown(true);
  column.setFocus("files");
  column.settleFocus(false);
  expect(column.focus).toBe("diff");

  column.setHistoryShown(true);
  column.setFocus("history");
  const short = column.columnOf({ x: 0, y: 0, columns: 150, rows: 4 });
  expect(short.history).not.toBeNull();
  expect(short.historyFolded).toBe(false);
  expect(short.filesFolded).toBe(true);

  column.setFocus("files");
  const tall = column.columnOf({ x: 0, y: 0, columns: 150, rows: 8 });
  expect(tall.historyFolded).toBe(false);
  expect(tall.filesFolded).toBe(false);

  hasFiles = false;
  const absent = column.columnOf({ x: 0, y: 0, columns: 150, rows: 8 });
  expect(absent.files).toBeNull();
  expect(absent.filesFolded).toBe(false);
});

test("the wide column's own keys flip panes, walk them with Tab and move the width", () => {
  const store = settingsOf();
  const historySetting = "tui.test.history";
  const view = createDiffView({ kind: "all" }, [], { settings: store });
  let forgotten = 0;
  const column = createWideColumn({
    store,
    historySetting,
    hasFiles: () => true,
    diffView: () => view,
    forgetChord: () => {
      forgotten += 1;
    },
  });
  const frame = frameOf(150);

  expect(column.paneKey(key("H"), frame)).toBe(true);
  expect(column.historyShown()).toBe(false);
  expect(store.values.get(historySetting)).toBe("hidden");
  expect(column.paneKey(key("H"), frame)).toBe(true);
  expect(column.historyShown()).toBe(true);

  expect(column.paneKey(key("F"), frame)).toBe(true);
  expect(column.filesShown()).toBe(false);
  expect(column.paneKey(key("F"), frame)).toBe(true);
  expect(column.filesShown()).toBe(true);

  // Tab walks History, Files and the right pane, skipping a hidden pane and wrapping.
  column.setFocus("history");
  expect(column.paneKey(key("", { name: "tab" }), frame)).toBe(true);
  expect(column.focus).toBe("files");
  expect(column.paneKey(key("", { name: "tab" }), frame)).toBe(true);
  expect(column.focus).toBe("diff");
  expect(column.paneKey(key("", { name: "tab" }), frame)).toBe(true);
  expect(column.focus).toBe("history");
  expect(forgotten).toBe(3);
  column.setHistoryShown(false);
  column.setFocus("files");
  expect(column.paneKey(key("", { name: "tab", shift: true }), frame)).toBe(true);
  expect(column.focus).toBe("diff");
  expect(column.paneKey(key(">", {}), frame)).toBe(true);
  expect(column.widthSetting()).toBe("48");
});

test("a page with no History has no History pane, ignores H, and lays Files out alone", () => {
  const store = settingsOf();
  const frame = frameOf(150);
  const column = createWideColumn({ store, hasFiles: () => true, diffView: () => null, forgetChord: () => {} });

  expect(column.historyShown()).toBe(false);
  expect(column.paneKey(key("H"), frame)).toBe(false);
  column.setHistoryShown(true);

  const layout = column.columnOf({ x: 0, y: 0, columns: 148, rows: 8 });
  expect(layout.history).toBeNull();
  expect(layout.historyFolded).toBe(false);
  expect(layout.files).toEqual({ x: 0, y: 0, columns: 44, rows: 8 });
  expect(layout.right).toEqual({ x: 45, y: 0, columns: 103, rows: 8 });

  // Files hidden leaves only the rail, with the key to bring Files back.
  expect(column.paneKey(key("F"), frame)).toBe(true);
  expect(column.filesShown()).toBe(false);
  expect(column.columnShown()).toBe(false);
  expect(store.values.get(DIFF_TREE_SETTING)).toBe("hidden");
  const rail = column.columnOf({ x: 0, y: 0, columns: 148, rows: 8 });
  expect(rail.rail).toEqual({ x: 0, y: 0, columns: 1, rows: 8 });
  expect(rail.edge).toBeNull();
  expect(rail.files).toBeNull();
});

test("the narrow page's openDiffPane opens the Diff tab and gives the keys to the tree or patch", () => {
  const store = settingsOf({ [DIFF_TREE_SETTING]: "hidden" });
  const order: string[] = [];
  const view = createDiffView({ kind: "all" }, [], { settings: store });
  const column = createWideColumn({
    store,
    historySetting: "tui.test.history",
    hasFiles: () => true,
    diffView: () => view,
    forgetChord: () => {},
    currentDiff: () => {
      order.push("current");
      return view;
    },
    openDiffTab: () => {
      order.push("tab");
    },
  });
  expect(column.openDiffPane("files")).toBe(true);
  expect(order).toEqual(["tab", "current"]);
  expect(view.focus).toBe("tree");
  expect(view.treeShown).toBe(true);
  expect(store.values.get(DIFF_TREE_SETTING)).toBe("shown");

  expect(column.openDiffPane("patch")).toBe(true);
  expect(view.focus).toBe("diff");

  // With no Diff yet, opening the Files pane still remembers that the tree shows next time.
  const empty = createWideColumn({
    store: settingsOf(),
    historySetting: "tui.test.history",
    hasFiles: () => false,
    diffView: () => null,
    forgetChord: () => {},
    currentDiff: () => null,
    openDiffTab: () => {},
  });
  expect(empty.openDiffPane("files")).toBe(true);
});
