// The geometry the Item page and the Local branch page share: their two columns, and where the
// left column puts its panes.

import type { Frame, Key, Rect } from "tui";

import { DIFF_TREE_SETTING, DIFF_TREE_WIDTH_SETTING, forgetDiff, treeColumnsFor, treeShownIn, treeWidthIn, type DiffView } from "./diff-view.ts";
import { dividerKey, dividerMouse, type Divider, type DividerEdge } from "./divider.ts";
import type { HelpEntry } from "./screen.ts";

/** The panes Tab walks, in the order it visits them forward. */
export type WidePane = "files" | "diff" | "history";

/** The pane Tab (or Shift+Tab, `backwards`) reaches from `from` among the `drawn` panes, wrapping at
 * the ends and skipping the panes not drawn. */
export const nextPane = (drawn: readonly WidePane[], from: WidePane, backwards: boolean): WidePane => {
  const step = backwards ? -1 : 1;
  const at = drawn.indexOf(from);
  if (at === -1) return (backwards ? drawn.at(-1) : drawn[0]) ?? from;
  for (let i = 1; i <= drawn.length; i += 1) {
    const index = (at + step * i + drawn.length) % drawn.length;
    if (index === at && drawn.length === 1) return from;
    const pane = drawn[index];
    if (pane !== undefined && pane !== from) return pane;
  }
  return from;
};

/** The page's own rect: the body's rows, one column of margin in from each side of the frame, or
 * the frame's own rows when no body is named. The draw takes its columns and where they start from
 * here, and the keys measure the split in this same rect, so the divider a press takes hold of is
 * the column the frame draws. */
export const pageRect = (frame: Frame, body: Rect = frame.rect): Rect => ({
  x: frame.rect.x + 1,
  y: body.y,
  columns: Math.max(0, frame.rect.columns - 2),
  rows: body.rows,
});

/** Where a left-column pane stands on the page: not offered by this kind of Item, folded to its
 * title line while hidden, or shown as its own pane. */
export type LeftPaneState = "absent" | "folded" | "shown";

/** What the page gives the left column: the width its panes take while it is not the rail,
 * whether History and Files exist and show, and the pane that has the keys. */
export interface LeftColumnSpec {
  width: number;
  history: LeftPaneState;
  files: LeftPaneState;
  /** The pane with the keys; on a page too short for both left panes to open, Files opens over
   * History only while it has the keys, and History opens when it or the right (`diff`) pane has
   * them. */
  focus: WidePane;
}

/** Where the left column puts its two panes, its rail, and the right pane beside them. */
export interface LeftColumn {
  /** History's slot: its pane when shown, or its one row when folded; null when absent or while the
   * column is the rail. */
  history: Rect | null;
  /** Files' slot likewise. */
  files: Rect | null;
  /** The one-column rail when every pane that exists is hidden: null while the column shows a pane
   * or a fold. */
  rail: Rect | null;
  /** The right pane past the left column's blank column. */
  right: Rect;
  /** The blank column between the column and the right pane, where the divider stands; null at the
   * rail and when there is no column. */
  edge: number | null;
  /** Whether History folded to its title row: hidden, or folded to leave short height to Files. */
  historyFolded: boolean;
  /** Whether Files folded to its title row: hidden or absent, or folded to leave short height to
   * History. */
  filesFolded: boolean;
}

/**
 * Lays out the left column's panes inside `area`: History on top and Files below, an even split of
 * the height when both show. A hidden pane folds to its one title row in its own place and the
 * other takes the rest; when every pane that exists is hidden the column becomes the one-cell rail
 * plus one blank column, with no edge to drag. On fewer than six rows both shown panes cannot each
 * hold a border, a line and a border, so only the one with the keys opens (History when the right
 * pane has them) and the other folds to its title row in its own place, with no rail unless the
 * owner hid both. The left width is kept inside `area` leaving the blank column beside it, and
 * every rect stays inside `area` even at narrow or short sizes.
 */
export const leftColumn = (area: Rect, spec: LeftColumnSpec): LeftColumn => {
  const columns = Math.max(0, area.columns);
  const rows = Math.max(0, area.rows);
  let { history, files } = spec;
  if (history === "shown" && files === "shown" && rows < 6) {
    if (spec.focus === "files") history = "folded";
    else files = "folded";
  }
  if (history === "absent" && files === "absent") {
    return { history: null, files: null, rail: null, right: { x: area.x, y: area.y, columns, rows }, edge: null, historyFolded: false, filesFolded: false };
  }
  const shown = history === "shown" || files === "shown";
  if (!shown) {
    const rail: Rect = { x: area.x, y: area.y, columns: Math.min(1, columns), rows };
    return {
      history: null,
      files: null,
      rail,
      right: { x: area.x + 2, y: area.y, columns: Math.max(0, columns - 2), rows },
      edge: null,
      historyFolded: history === "folded",
      filesFolded: files === "folded",
    };
  }
  const width = Math.max(0, Math.min(Math.floor(spec.width), Math.max(0, columns - 1)));
  const slot = (y: number, height: number): Rect => ({ x: area.x, y, columns: width, rows: height });
  const right: Rect = { x: area.x + width + 1, y: area.y, columns: Math.max(0, columns - width - 1), rows };
  let historyRect: Rect | null = null;
  let filesRect: Rect | null = null;
  if (history === "shown" && files === "shown") {
    const half = Math.floor(rows / 2);
    historyRect = slot(area.y, half);
    filesRect = slot(area.y + half, rows - half);
  } else if (history === "folded" && files === "shown") {
    const line = Math.min(1, rows);
    historyRect = slot(area.y, line);
    filesRect = slot(area.y + line, rows - line);
  } else if (history === "shown" && files === "folded") {
    const line = Math.min(1, rows);
    historyRect = slot(area.y, rows - line);
    filesRect = slot(area.y + rows - line, line);
  } else if (history === "shown") {
    historyRect = slot(area.y, rows);
  } else if (files === "shown") {
    filesRect = slot(area.y, rows);
  }
  return {
    history: historyRect,
    files: filesRect,
    rail: null,
    right,
    edge: area.x + width,
    historyFolded: history === "folded",
    filesFolded: files === "folded",
  };
};

/** The part of the store the left column reads and writes its width through. */
export interface WideColumnStore {
  setting(key: string): string | null;
  putSetting(key: string, value: string): void;
}

/** What the wide column needs from its page. */
export interface WideColumnOptions {
  store: WideColumnStore;
  /** The store key History's shown or hidden choice is kept under; absent when the page has no
   * History pane at all, as the Repository view's Code tab does. */
  historySetting?: string;
  /** Whether this page has a Files pane: a PR's Diff, or a branch's files. */
  hasFiles: () => boolean;
  /** The page's current Diff view, if it has one: the keys on Files and the Diff are its own focus. */
  diffView: () => DiffView | null;
  /** Forgets a pending `g` chord before a key moves the keys between panes. */
  forgetChord: () => void;
}

/** The wide pages' one owner of the left column's width: the stored setting, a live drag, and
 * the divider's keys and mouse. */
export interface WideColumn {
  /** The pane with the keys. */
  readonly focus: WidePane;
  /** Whether History shows in the left column. */
  historyShown(): boolean;
  /** Whether Files exists on this page and shows in the left column. */
  filesShown(): boolean;
  /** Whether the left column shows a pane or a fold rather than the rail. */
  columnShown(): boolean;
  /** The left-column geometry of a frame's body, from the same rect the draw uses. */
  columnOf(area: Rect): LeftColumn;
  /** Puts the keys on the pane `to`: the right pane is the Diff's patch, Files is its tree, and
   * History keeps the Diff's own focus where it was. */
  setFocus(to: WidePane): void;
  /** Shows or hides the left History pane, remembering the choice; hiding the pane with the keys
   * puts them on the right pane. */
  setHistoryShown(shown: boolean): void;
  /** Shows or hides the left Files pane, remembering the choice in the Diff's own setting; hiding
   * the pane with the keys puts them on the right pane. */
  setFilesShown(shown: boolean): void;
  /** Puts the keys on a left pane, showing it when hidden; the right pane does not move. */
  focusLeft(to: "history" | "files"): true;
  /** Moves the keys off a left pane that is hidden or absent, onto the right pane. `filesExist`
   * overrides whether the page has Files when its detail differs from its listing. */
  settleFocus(filesExist?: boolean): void;
  /** The keys the wide column answers itself: `H`, `F`, Tab and the width's `<`, `>` and `=`. */
  paneKey(input: Key, frame: Frame): boolean;
  /** The setting string the left column's width is read from. */
  widthSetting(): string | null;
  /** `<`, `>` and `=`: four columns either way, or the share again; true when the divider answers. */
  widthKey(input: Key, frame: Frame): boolean;
  /** The mouse: the wheel, a press, drag and release on the divider's blank column, a click on a
   * pane and a drag over Diff lines; true when it answers, and on a second click the key the page then answers. */
  mouseKey(input: Key, frame: Frame): boolean | Key;
  /** Forgets the panes the mouse can reach, as a draw does before it says which it drew. */
  forgetPanes(): void;
  /** A pane the draw put in the box `rect`, which the mouse inside its border reaches. */
  mousePane(rect: Rect, pane: MousePane): void;
  /** Ends a divider or line drag and forgets the first click a second one would follow: on a key, and when
   * the column loses the divider, as when it becomes the rail. */
  forgetMouse(): void;
}

/** What the mouse does to one pane. */
export interface MousePane {
  /** Where a click puts the keys. */
  to: WidePane;
  /** The wheel over the pane: `ticks` is -1 for up, 1 for down. */
  wheel?: (ticks: number) => void;
  /** Moves the cursor to what the last draw put on `row`, counted from the first row inside the
   * border, and says what it is now on. A row with nothing on it moves nothing and is null. */
  click?: (row: number) => ClickedRow | null;
}

/**
 * What a press on a row holds for the reports after it: the pointer is on `row` of the diff pane,
 * and `released` says the button let go. Answers `click` while the pointer is on the pressed line,
 * `selection` off it, and null when what was held is gone.
 */
export type RowDrag = (view: DiffView, row: number, released: boolean) => "click" | "selection" | null;

/** The row a click put the cursor on. */
export interface ClickedRow {
  /** Which row it is, and what every row of its pane is: a second click answers only while both
   * still hold. */
  row: string;
  /** The key a second click on it presses. */
  again: "enter" | "space";
  /** For a row a drag can start on. */
  drag?: RowDrag;
}

/** What the `?` says of the mouse on a page that shows its divider, which is when it has the mouse. */
export const MOUSE_HELP: readonly HelpEntry[] = [
  ["wheel", "move a list's cursor, or scroll the text under the pointer"],
  ["click", "focus the pane and pick the row; again: open it, or fold a folder"],
];

/** The key `name`, pressed on its own. */
const keyOf = (name: ClickedRow["again"]): Key => {
  const typed = name === "space" ? ({ name: "char", text: " " } as const) : ({ name: "enter", text: "" } as const);
  return { ...typed, base: name, event: "press", ctrl: false, alt: false, shift: false, alone: true };
};

/** Creates the wide pages' width owner over one store and one page's Diff view. */
export const createWideColumn = (options: WideColumnOptions): WideColumn => {
  /** The live width a drag holds until it lets go; the store has the width once it is remembered. */
  let draggedWidth: number | null = null;
  /** Whether the mouse holds the left column's edge. */
  let dragging = false;
  /** The pane with the keys when the page draws its left column. */
  let focus: WidePane = "diff";

  /** Whether the page has a History pane at all. */
  const hasHistory = (): boolean => options.historySetting !== undefined;

  /** Whether the left History pane shows: the store's choice, read each time, since a page pushed
   * over this one can change it. */
  const historyShown = (): boolean =>
    options.historySetting !== undefined && options.store.setting(options.historySetting) !== "hidden";

  /** Whether the Files pane exists and shows: a page's, and the store's choice, which the Diff's own
   * tree shares. */
  const filesShown = (): boolean => options.hasFiles() && treeShownIn(options.store);

  /** Whether the left column shows a pane or a fold rather than the rail. */
  const columnShown = (): boolean => historyShown() || filesShown();

  /** The left-column geometry of a frame's body, from the same rect the draw uses. */
  const columnOf = (area: Rect): LeftColumn => {
    const files = options.hasFiles() ? (filesShown() ? "shown" : "folded") : "absent";
    return leftColumn(area, {
      width: treeColumnsFor(area.columns, widthSetting()),
      history: !hasHistory() ? "absent" : historyShown() ? "shown" : "folded",
      files,
      focus,
    });
  };

  /** Puts the keys on the pane `to`: the right pane is the Diff's patch, Files is its tree, and
   * History keeps the Diff's own focus where it was. */
  const setFocus = (to: WidePane): void => {
    focus = to;
    const view = options.diffView();
    if (view === null) return;
    if (to === "files") view.focus = "tree";
    else if (to === "diff") view.focus = "diff";
  };

  /** Shows or hides the left History pane, remembering the choice; hiding the pane with the keys
   * puts them on the right pane. */
  const setHistoryShown = (shown: boolean): void => {
    if (options.historySetting === undefined || historyShown() === shown) return;
    options.store.putSetting(options.historySetting, shown ? "shown" : "hidden");
    if (!shown && focus === "history") setFocus("diff");
  };

  /** Shows or hides the left Files pane, remembering the choice in the Diff's own setting; hiding
   * the pane with the keys puts them on the right pane. */
  const setFilesShown = (shown: boolean): void => {
    const view = options.diffView();
    if (!options.hasFiles() || filesShown() === shown) return;
    options.store.putSetting(DIFF_TREE_SETTING, shown ? "shown" : "hidden");
    if (!shown && focus === "files") setFocus("diff");
    if (!shown && view !== null && view.focus === "tree") view.focus = "diff";
  };

  /** Puts the keys on a left pane, showing it when hidden; the right pane does not move. */
  const focusLeft = (to: "history" | "files"): true => {
    forgetDiff(options.diffView());
    if (to === "files" && !options.hasFiles()) return true;
    if (to === "history" && !hasHistory()) return true;
    if (to === "history") setHistoryShown(true);
    else setFilesShown(true);
    setFocus(to);
    options.forgetChord();
    return true;
  };

  /** Moves the keys off a left pane that is hidden or absent, onto the right pane. */
  const settleFocus = (filesExist: boolean = options.hasFiles()): void => {
    if ((!hasHistory() || !historyShown()) && focus === "history") setFocus("diff");
    if ((!filesExist || !filesShown()) && focus === "files") setFocus("diff");
  };

  /** The left column's width as it stands: a drag's live width, else the store's `tui.diff.treeWidth`. */
  const widthNow = (): number | null =>
    dragging ? draggedWidth : treeWidthIn(options.store);

  /** The setting string the left column's width is read from. */
  const widthSetting = (): string | null => {
    const width = widthNow();
    return width === null ? null : String(width);
  };

  /** How many columns the page has between its margins. */
  const pageColumns = (frame: Frame): number => Math.max(0, frame.rect.columns - 2);

  /** What the divider is told of this frame: the left width as drawn, its clamp, and the blank
   * column it stands in. */
  const columnRoom = (frame: Frame): DividerEdge => {
    const columns = pageColumns(frame);
    const drawn = treeColumnsFor(columns, widthSetting());
    return {
      drawn,
      clamp: (width) => treeColumnsFor(columns, String(width)),
      edge: frame.rect.x + 1 + drawn,
    };
  };

  /** What the store keeps of the left column's width: one column count or its own share (`""`),
   * which the pages' Diff trees read. */
  const rememberWidth = (width: number | null): void => {
    draggedWidth = width;
    options.store.putSetting(DIFF_TREE_WIDTH_SETTING, width === null ? "" : String(width));
  };

  const widthKey = (input: Key, frame: Frame): boolean => {
    const plain = !input.ctrl && !input.alt;
    if (!plain || !input.alone || input.text === "" || !"< > =".includes(input.text) || !columnShown()) return false;
    const answer = dividerKey(
      { width: widthNow(), dragging: false },
      input.text,
      columnRoom(frame),
      null,
      rememberWidth,
    );
    if (answer === null) return false;
    draggedWidth = answer.state.width;
    forgetDiff(options.diffView());
    return true;
  };

  /** The row the mouse's previous press was on, while nothing has come between. */
  let pressed: string | null = null;

  /** The drag a press on a Diff line started, and the row it was pressed on. */
  let rowDrag: { move: RowDrag; row: string } | null = null;

  /** The panes of the last draw, which are what the owner points at. */
  let panes: (MousePane & { rect: Rect })[] = [];

  /** The pane whose border holds the cell. */
  const paneAt = ({ x, y }: NonNullable<Key["mouse"]>, border: 0 | 1): (MousePane & { rect: Rect }) | undefined =>
    panes.find(({ rect }) => x >= rect.x + border && x < rect.x + rect.columns - border && y >= rect.y + border && y < rect.y + rect.rows - border);

  /** One wheel report over a pane, wherever the keys are; a horizontal one does nothing. */
  const wheelKey = (mouse: NonNullable<Key["mouse"]>): boolean => {
    const ticks = mouse.action === "scroll-up" ? -1 : mouse.action === "scroll-down" ? 1 : 0;
    const under = paneAt(mouse, 1);
    if (ticks === 0 || under?.wheel === undefined) return false;
    under.wheel(ticks);
    return true;
  };

  /** A left press on a pane: the keys go there, and the cursor to the row under it. On the row of
   * the press before, it answers the key that row takes. */
  const clickKey = (mouse: NonNullable<Key["mouse"]>, before: string | null): boolean | Key => {
    const under = paneAt(mouse, 0);
    if (under === undefined) return false;
    forgetDiff(options.diffView());
    setFocus(under.to);
    options.forgetChord();
    const view = options.diffView();
    if (view !== null) view.selection = null;
    const clicked = paneAt(mouse, 1) === under ? under.click?.(mouse.y - under.rect.y - 1) : null;
    if (!clicked) return true;
    pressed = `${under.to} ${clicked.row}`;
    if (clicked.drag !== undefined) rowDrag = { move: clicked.drag, row: pressed };
    return pressed === before ? keyOf(clicked.again) : true;
  };

  /** A drag or release of the left button after a press on a Diff line. Once the drag has selected
   * lines the press is no click, so the next one on its row is a first click. */
  const followDrag = (mouse: NonNullable<Key["mouse"]>): boolean => {
    const view = options.diffView();
    const pane = panes.find((each) => each.to === "diff" && each.click !== undefined);
    if (rowDrag === null || view === null || pane === undefined) return false;
    const released = mouse.action === "release";
    const held = rowDrag.move(view, mouse.y - pane.rect.y - 1, released);
    pressed = held === "click" ? rowDrag.row : null;
    if (held === null || released) rowDrag = null;
    return true;
  };

  const mouseKey = (input: Key, frame: Frame): boolean | Key => {
    const before = pressed;
    const action = input.mouse?.action;
    if (action !== "drag" && action !== "release") pressed = null;
    if (action === "press") rowDrag = null;
    if (input.mouse?.action.startsWith("scroll-")) return wheelKey(input.mouse);
    if (!columnShown()) return false;
    const held: Divider = { width: widthNow(), dragging };
    const answer = dividerMouse(held, input, columnRoom(frame), rememberWidth);
    if (answer !== null) {
      draggedWidth = answer.state.width;
      dragging = answer.state.dragging;
      if (answer.answered) {
        forgetDiff(options.diffView());
        return true;
      }
    }
    if (input.mouse?.button !== "left") return false;
    return action === "press" ? clickKey(input.mouse, before) : followDrag(input.mouse);
  };

  const paneKey = (input: Key, frame: Frame): boolean => {
    const plain = !input.ctrl && !input.alt;
    if (plain && input.alone && input.text === "H" && hasHistory()) {
      setHistoryShown(!historyShown());
      forgetDiff(options.diffView());
      return true;
    }
    if (plain && input.alone && input.text === "F") {
      setFilesShown(!filesShown());
      forgetDiff(options.diffView());
      return true;
    }
    if (input.name === "tab") {
      const drawn: WidePane[] = [
        ...(historyShown() ? (["history"] as const) : []),
        ...(filesShown() ? (["files"] as const) : []),
        "diff",
      ];
      const next = nextPane(drawn, focus, input.shift);
      if (next !== focus) {
        setFocus(next);
        options.forgetChord();
      }
      forgetDiff(options.diffView());
      return true;
    }
    return widthKey(input, frame);
  };

  const forgetMouse = (): void => {
    dragging = false;
    rowDrag = null;
    pressed = null;
  };

  return {
    get focus() {
      return focus;
    },
    historyShown,
    filesShown,
    columnShown,
    columnOf,
    setFocus,
    setHistoryShown,
    setFilesShown,
    focusLeft,
    settleFocus,
    paneKey,
    widthSetting,
    widthKey,
    mouseKey,
    forgetPanes: () => void (panes = []),
    mousePane: (rect, pane) => void panes.push({ rect, ...pane }),
    forgetMouse,
  };
};
