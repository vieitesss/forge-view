// The Diff tab's view: the changed files as a tree on the left, their patches on the right, one
// file's rows stacked or the old and new side by side. src/diff.ts reads the patches and pairs the
// rows; this module owns what the keys do to what is drawn. The view the owner last chose and
// whether the tree shows are remembered, so `createDiffView` takes them and `diffKey` writes a new
// one through the callback it was given: this module never reads the store itself. Sideways scroll
// and wrapping are a later Work Item, so the state leaves them the room: the width comes from the
// rect, and the sideways offset is another field beside a pane's `top`.

import { drawBox, paint, split, text, truncate, widthOf, type Frame, type Key, type Rect, type StyleInput, type Theme } from "tui";

import { COLLAPSE_OVER, MARK, pairRows, parsePatch, type Row } from "../diff.ts";
import type { ChangedFile } from "../github/index.ts";
import { FOCUS_BG } from "./item-list.ts";
import { TONE } from "./icons.ts";
import { pageOf } from "./page.ts";
import type { HelpEntry } from "./screen.ts";

/** What a file says when GitHub sent no patch: a binary file, or a diff it will not render. */
const NO_PATCH = "No diff shown";

/** The columns a line number takes. Both layouts leave one space after the numbers, then draw the
 * row's marker and its text. */
const NUMBER_COLUMNS = 4;

/** The sketch's fold markers: an open folder or file, and a folded one. */
const OPEN = "▽";
const FOLDED = "▷";

/** Split's divider between the old line on the left and the new one on the right. */
const DIVIDER = "│";

/** The width the diff area needs before Split is worth showing on its own; below it, Stacked. */
export const SPLIT_MIN_COLUMNS = 120;

// Where the store keeps the Diff's choices between runs. `tui.diff.wrap` joins them when `w` wraps.
/** The owner's view: `split` or `stacked`. */
export const DIFF_VIEW_SETTING = "tui.diff.view";
/** Whether the tree shows: `shown` or `hidden`. */
export const DIFF_TREE_SETTING = "tui.diff.tree";

/** The values each key takes, and the only ones the store is asked to keep under it. */
const CHOICES = {
  [DIFF_VIEW_SETTING]: ["split", "stacked"],
  [DIFF_TREE_SETTING]: ["shown", "hidden"],
} as const;

/** What the Diff remembers, key by key, and what the value under it may be. */
type DiffSettings = { [K in keyof typeof CHOICES]: (typeof CHOICES)[K][number] };
type DiffSettingKey = keyof DiffSettings;

/** One remembered value, narrowed to what its key takes: anything else is as if nothing was kept. */
function oneOf<T extends string>(value: string | null | undefined, allowed: readonly T[]): T | null {
  return (allowed as readonly string[]).includes(value ?? "") ? (value as T) : null;
}

/** A changed file with its patch read once, when the view is made. */
export interface DiffFile {
  file: ChangedFile;
  rows: Row[];
}

/** Where the keys are in one pane: the row the cursor is on, the first row on screen, and how many
 * rows one `d` or `u` moves through, which the draw sets from the pane's height. */
interface Scroll {
  cursor: number;
  top: number;
  page: number;
}

/** The Diff's state: the files, what is folded where, and where the keys are. */
export interface DiffView {
  files: DiffFile[];
  /** Paths whose patch is folded in the diff, so only the file's header line shows. */
  folded: Set<string>;
  /** Folder paths folded in the tree. */
  closed: Set<string>;
  /** Which side takes the keys. */
  focus: "tree" | "diff";
  /** Where the keys are in the tree, whose rows are the files under their folders. */
  tree: Scroll;
  /** Where the keys are in the diff, whose lines are the file headers and their patches. */
  diff: Scroll;
  /** Whether the tree is on screen at all; `t` hides it and says so until the next time. */
  treeShown: boolean;
  /** The owner's view once they have pressed `s`: true Split, false Stacked, null to let the
   * pane's width decide. */
  split: boolean | null;
  /** What the last draw showed, so `s` flips it without knowing the pane's width. */
  showsSplit: boolean;
  /** Writes a choice the owner made, so the next run opens the same way; a no-op without a store. */
  remember: <K extends DiffSettingKey>(key: K, value: DiffSettings[K]) => void;
  /** A `g` that a second `g` makes `gg`. */
  halfG: boolean;
}

/** The owner's remembered choices, as the store keeps them: `DIFF_VIEW_SETTING` and
 * `DIFF_TREE_SETTING`. Anything else, or nothing at all, is the default: the width decides the
 * view, and the tree shows. */
export interface DiffRemembered {
  view?: string | null;
  tree?: string | null;
}

/** What the Diff carries in from the run before: the choices already made, and where a new one
 * goes. */
export interface DiffOptions {
  remembered?: DiffRemembered;
  /** Writes a choice the owner makes: the screen hands it the store's `putSetting`. */
  remember?: <K extends DiffSettingKey>(key: K, value: DiffSettings[K]) => void;
}

/** A view of a PR's changed files: the tree open at the top, the first file's patch under it. */
export function createDiffView(files: readonly ChangedFile[], options: DiffOptions = {}): DiffView {
  const folded = new Set<string>();
  const entries = files.map((file): DiffFile => {
    // A file over 400 changed lines starts folded, as the website starts it.
    if (file.additions + file.deletions > COLLAPSE_OVER) folded.add(file.path);
    return { file, rows: file.patch ? parsePatch(file.patch) : [] };
  });
  const chosen = oneOf(options.remembered?.view, CHOICES[DIFF_VIEW_SETTING]);
  const split = chosen === null ? null : chosen === "split";
  const treeShown = oneOf(options.remembered?.tree, CHOICES[DIFF_TREE_SETTING]) !== "hidden";
  return {
    files: entries,
    folded,
    closed: new Set(),
    // A hidden tree takes no keys, so the diff has them from the first draw.
    focus: treeShown ? "tree" : "diff",
    tree: { cursor: 0, top: 0, page: 5 },
    diff: { cursor: 0, top: 0, page: 5 },
    treeShown,
    split,
    showsSplit: split === true,
    remember: options.remember ?? (() => {}),
    halfG: false,
  };
}

/** A folder in the tree, with the folders that hold nothing but another folder folded into it. */
interface Folder {
  kind: "folder";
  /** What the row says: `github/app`, under the `src` that holds it. */
  label: string;
  /** The folders folded into this row, as one path: `src/github/app`. This is what a fold names. */
  path: string;
  children: TreeNode[];
}

interface FileNode {
  kind: "file";
  /** The file's name alone: the folders above it are rows of their own. */
  name: string;
  entry: DiffFile;
}

type TreeNode = Folder | FileNode;

/** A tree row as drawn: a node and how far in it sits. */
interface TreeRow {
  node: TreeNode;
  depth: number;
}

/** A diff line as drawn: a file's header, one patch row across the pane, or — in Split — the two
 * cells of a pair from `pairRows`. */
type Line =
  | { kind: "file"; entry: DiffFile }
  | { kind: "row"; row: Row }
  | { kind: "pair"; left: Row | null; right: Row | null };

const nameOf = (node: TreeNode): string => (node.kind === "folder" ? node.label : node.name);

const byName = (a: TreeNode, b: TreeNode): number => (nameOf(a) < nameOf(b) ? -1 : nameOf(a) > nameOf(b) ? 1 : 0);

/**
 * Folders before files, each by name, and every folder that holds one folder alone folded to one
 * row: the sketch's `.github/workflows/`, `src/` then `github/app/`.
 */
function nest(nodes: TreeNode[]): TreeNode[] {
  const folders = nodes.filter((node): node is Folder => node.kind === "folder").sort(byName).map(merge);
  const files = nodes.filter((node): node is FileNode => node.kind === "file").sort(byName);
  return [...folders, ...files];
}

function merge(folder: Folder): Folder {
  let label = folder.label;
  let path = folder.path;
  let children = folder.children;
  while (children.length === 1 && children[0]!.kind === "folder") {
    const only = children[0] as Folder;
    label = `${label}/${only.label}`;
    path = only.path;
    children = only.children;
  }
  return { kind: "folder", label, path, children: nest(children) };
}

/** The changed files as a tree, built once per draw from the paths GitHub sent. */
function treeOf(files: DiffFile[]): TreeNode[] {
  const root: TreeNode[] = [];
  for (const entry of files) {
    const parts = entry.file.path.split("/");
    let level = root;
    let path = "";
    for (const part of parts.slice(0, -1)) {
      path = path ? `${path}/${part}` : part;
      let folder = level.find((node): node is Folder => node.kind === "folder" && node.path === path);
      if (!folder) {
        folder = { kind: "folder", label: part, path, children: [] };
        level.push(folder);
      }
      level = folder.children;
    }
    level.push({ kind: "file", name: parts[parts.length - 1]!, entry });
  }
  return nest(root);
}

/** The tree's rows, top to bottom, with folded folders left out. */
function treeRows(view: DiffView): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (nodes: TreeNode[], depth: number): void => {
    for (const node of nodes) {
      rows.push({ node, depth });
      if (node.kind === "folder" && !view.closed.has(node.path)) walk(node.children, depth + 1);
    }
  };
  walk(treeOf(view.files), 0);
  return rows;
}

/** The diff's lines, top to bottom: every file's header, then its patch unless it is folded. Split
 * draws the same patch as pairs, so the keys move over what the draw shows. */
function diffLines(view: DiffView): Line[] {
  const lines: Line[] = [];
  for (const entry of view.files) {
    lines.push({ kind: "file", entry });
    if (view.folded.has(entry.file.path)) continue;
    if (!entry.rows.length) {
      lines.push({ kind: "row", row: { kind: "note", old: null, new: null, text: NO_PATCH } });
      continue;
    }
    if (!view.showsSplit) {
      for (const row of entry.rows) lines.push({ kind: "row", row });
      continue;
    }
    for (const pair of pairRows(entry.rows)) {
      lines.push("full" in pair ? { kind: "row", row: pair.full } : { kind: "pair", left: pair.left, right: pair.right });
    }
  }
  return lines;
}

const clamp = (value: number, last: number): number => Math.max(0, Math.min(Math.max(0, last), value));

/**
 * Keeps a pane's cursor on its rows, and its first row such that the cursor shows: the draw's own
 * clamp, so a key never needs to know how tall the pane is.
 */
function settle(scroll: Scroll, last: number, height: number): void {
  scroll.cursor = clamp(scroll.cursor, last);
  if (scroll.cursor < scroll.top) scroll.top = scroll.cursor;
  if (scroll.cursor >= scroll.top + height) scroll.top = scroll.cursor - height + 1;
  scroll.top = clamp(scroll.top, last - height + 1);
  scroll.page = pageOf(height);
}

/**
 * The counts a row carries, `+85 −12`, drawn at the pane's right edge in the added and removed
 * colours. Returns the column they start at, or the pane's right edge when there is no room for
 * them, so the label beside them knows where it has to stop.
 */
function drawCounts(frame: Frame, inner: Rect, y: number, added: number, removed: number, tone: (input: StyleInput) => number): number {
  const adds = `+${added}`;
  const dels = `−${removed}`;
  const x = inner.x + inner.columns - (widthOf(adds) + 1 + widthOf(dels));
  if (x < inner.x) return inner.x + inner.columns;
  text(frame, x, y, adds, tone({ fg: TONE.ok }), inner);
  text(frame, x + widthOf(adds) + 1, y, dels, tone({ fg: TONE.bad }), inner);
  return x;
}

export function drawDiff(frame: Frame, rect: Rect, view: DiffView, theme: Theme): void {
  const panes = view.treeShown ? split(rect, "columns", [-30, -70], 1) : null;
  const treeRect = panes?.[0] ?? null;
  const diffRect = panes?.[1] ?? rect;
  if (treeRect) drawTree(frame, treeRect, view, theme);
  drawPatch(frame, diffRect, view, theme);
}

function drawTree(frame: Frame, rect: Rect, view: DiffView, theme: Theme): void {
  const { styles } = frame;
  const focused = view.focus === "tree";
  const inner = drawBox(frame.cells, rect, {
    border: focused ? "heavy" : "single",
    style: styles.style(focused ? theme.border : theme.muted),
  });
  if (inner.columns <= 0 || inner.rows <= 0) return;
  const band = styles.style({ bg: FOCUS_BG });

  // What the tree holds: the heading, and the whole Diff's counts at the right edge.
  const added = view.files.reduce((sum, entry) => sum + entry.file.additions, 0);
  const removed = view.files.reduce((sum, entry) => sum + entry.file.deletions, 0);
  const countsX = drawCounts(frame, inner, inner.y, added, removed, (input) => styles.style(input));
  text(frame, inner.x, inner.y, truncate("Files", Math.max(0, countsX - 1 - inner.x)), styles.style({ bold: true }), inner);

  const rows = treeRows(view);
  const height = Math.max(0, inner.rows - 1);
  settle(view.tree, rows.length - 1, height);

  rows.slice(view.tree.top, view.tree.top + height).forEach((row, index) => {
    const y = inner.y + 1 + index;
    const on = focused && view.tree.top + index === view.tree.cursor;
    if (on) paint(frame, { x: inner.x, y, columns: inner.columns, rows: 1 }, band);
    // Every style carries the band, so the cursor runs unbroken under the counts it holds.
    const tone = (input: StyleInput): number => styles.style(on ? { ...input, bg: FOCUS_BG } : input);
    const x = inner.x + row.depth * 2;
    const node = row.node;
    // A folder leads with its fold marker; a file keeps that column blank, so both indent alike.
    if (node.kind === "folder") {
      const mark = view.closed.has(node.path) ? FOLDED : OPEN;
      text(frame, x, y, truncate(`${mark} ${node.label}/`, Math.max(0, inner.x + inner.columns - x)), tone({ bold: on }), inner);
      return;
    }
    const countsX = drawCounts(frame, inner, y, node.entry.file.additions, node.entry.file.deletions, tone);
    text(frame, x, y, truncate(`  ${node.name}`, Math.max(0, countsX - 1 - x)), tone({ bold: on }), inner);
  });
}

function drawPatch(frame: Frame, rect: Rect, view: DiffView, theme: Theme): void {
  const { styles } = frame;
  const focused = view.focus === "diff";
  const inner = drawBox(frame.cells, rect, {
    border: focused ? "heavy" : "single",
    style: styles.style(focused ? theme.border : theme.muted),
  });
  if (inner.columns <= 0 || inner.rows <= 0) return;

  // The owner's choice wins; with none, the pane's own width decides, and `s` then flips what the
  // last draw showed, so the key never needs the width.
  view.showsSplit = view.split ?? rect.columns >= SPLIT_MIN_COLUMNS;
  const lines = diffLines(view);
  settle(view.diff, lines.length - 1, inner.rows);

  lines.slice(view.diff.top, view.diff.top + inner.rows).forEach((line, index) => {
    const y = inner.y + index;
    const on = focused && view.diff.top + index === view.diff.cursor;
    if (on) paint(frame, { x: inner.x, y, columns: inner.columns, rows: 1 }, styles.style({ bg: FOCUS_BG }));
    const tone = (input: StyleInput): number => styles.style(on ? { ...input, bg: FOCUS_BG } : input);
    if (line.kind === "file") drawFileHeader(frame, inner, line.entry, view.folded.has(line.entry.file.path), y, tone);
    else if (line.kind === "row") drawRow(frame, inner, line.row, y, tone, theme.muted);
    else drawPair(frame, inner, line, y, tone, theme.muted);
  });
}

/** One file's header line: its fold marker, its path, and the counts on the right. */
function drawFileHeader(frame: Frame, inner: Rect, entry: DiffFile, folded: boolean, y: number, tone: (input: StyleInput) => number): void {
  const file = entry.file;
  const countsX = drawCounts(frame, inner, y, file.additions, file.deletions, tone);
  const label = `${folded ? FOLDED : OPEN} ${file.path}`;
  text(frame, inner.x, y, truncate(label, Math.max(0, countsX - 1 - inner.x)), tone({ bold: true }), inner);
}

/** What a code line's text is drawn in: an added line takes the added colour, a removed one the
 * removed colour, and a context line the pane's own. */
const rowInk = (row: Row): StyleInput => (row.kind === "add" ? { fg: TONE.ok } : row.kind === "del" ? { fg: TONE.bad } : {});

/** A code line's marker and its text, drawn one space after the line number that starts at
 * `numberX`, so Stacked and Split leave the gutter the same. */
function drawCodeLine(frame: Frame, cell: Rect, row: Row, numberX: number, y: number, tone: (input: StyleInput) => number): void {
  text(frame, numberX + NUMBER_COLUMNS + 1, y, `${MARK[row.kind]}${row.text}`, tone(rowInk(row)), cell);
}

/** One line of a patch: a hunk header, or a line number, its marker and its text. */
function drawRow(frame: Frame, inner: Rect, row: Row, y: number, tone: (input: StyleInput) => number, muted: StyleInput): void {
  // A hunk header and a note are not code, so they start at the pane's edge, with no gutter.
  if (row.kind === "hunk" || row.kind === "note") {
    text(frame, inner.x, y, row.text, tone(muted), inner);
    return;
  }
  const old = String(row.old ?? "").padStart(NUMBER_COLUMNS);
  const next = String(row.new ?? "").padStart(NUMBER_COLUMNS);
  text(frame, inner.x, y, `${old}${next} `, tone(muted), inner);
  drawCodeLine(frame, inner, row, inner.x + NUMBER_COLUMNS, y, tone);
}

/** One row of a patch in Split: the old line on the left, the new one on the right, and the
 * sketch's divider between them. A side with no partner in the pair stays blank. */
function drawPair(frame: Frame, inner: Rect, line: { left: Row | null; right: Row | null }, y: number, tone: (input: StyleInput) => number, muted: StyleInput): void {
  const cells = split(inner, "columns", [-50, -50], 1);
  const left = cells[0]!;
  const right = cells[1]!;
  text(frame, left.x + left.columns, y, DIVIDER, tone(muted), { ...inner, y, rows: 1 });
  drawCell(frame, left, line.left, "old", y, tone, muted);
  drawCell(frame, right, line.right, "new", y, tone, muted);
}

/** One side of a pair: its own line number, then the marker and the text both layouts draw the
 * same way. A side with no line here stays blank. */
function drawCell(frame: Frame, cell: Rect, row: Row | null, side: "old" | "new", y: number, tone: (input: StyleInput) => number, muted: StyleInput): void {
  if (!row) return;
  text(frame, cell.x, y, String(row[side] ?? "").padStart(NUMBER_COLUMNS), tone(muted), cell);
  drawCodeLine(frame, cell, row, cell.x, y, tone);
}

/**
 * One key on the Diff. True when it did something. Moves keep the cursor in reach; the draw that
 * follows scrolls it into sight, so a key never needs to know the pane's height.
 */
export function diffKey(view: DiffView, key: Key): boolean {
  const plain = !key.ctrl && !key.alt;
  // A held `g` waits for its second, and anything else forgets it.
  if (!(plain && key.text === "g")) view.halfG = false;

  if (key.name === "tab") {
    // The tree is the only other side, so with it hidden there is nowhere to go.
    if (!view.treeShown) return false;
    view.focus = view.focus === "tree" ? "diff" : "tree";
    return true;
  }
  if (plain && key.text === "t") {
    view.treeShown = !view.treeShown;
    if (!view.treeShown) view.focus = "diff";
    view.remember(DIFF_TREE_SETTING, view.treeShown ? "shown" : "hidden");
    return true;
  }
  // `s` is a view choice like `t`, not a pane's: the last draw said which view is up, so the key
  // flips it, and from now on the owner's choice wins at any width.
  if (plain && key.text === "s") {
    view.split = !view.showsSplit;
    view.showsSplit = view.split;
    view.remember(DIFF_VIEW_SETTING, view.split ? "split" : "stacked");
    return true;
  }
  // `]`/`[` and `}`/`{` name a place in the diff, not a pane: they move its cursor from either.
  if (jumpKey(view, key, plain)) return true;

  return view.focus === "tree" ? treeKey(view, key, plain) : patchKey(view, key, plain);
}

/** `]`/`[` on the next or previous file, `}`/`{` on the next or previous hunk, whatever the focus.
 * From the tree the cursor there follows the file, so both panes say where the keys are. */
function jumpKey(view: DiffView, key: Key, plain: boolean): boolean {
  if (!plain) return false;
  const file = key.text === "]" || key.text === "[";
  if (!file && key.text !== "}" && key.text !== "{") return false;
  const lines = diffLines(view);
  const step: 1 | -1 = key.text === "]" || key.text === "}" ? 1 : -1;
  const to = seek(lines, view.diff.cursor, step, step > 0 ? lines.length - 1 : 0, file ? isFile : isHunk);
  if (to === null) return false;
  view.diff.cursor = to;
  if (file && view.focus === "tree") follow(view, lines[to] as { kind: "file"; entry: DiffFile });
  return true;
}

/** Puts the tree's cursor on the row of the file the diff's cursor landed on. A file inside a
 * folded folder has no row to move to, so the cursor stays where it is. */
function follow(view: DiffView, line: { entry: DiffFile }): void {
  const at = treeRows(view).findIndex((row) => row.node.kind === "file" && row.node.entry === line.entry);
  if (at >= 0) view.tree.cursor = at;
}

/**
 * The vertical motions, the same in both panes: `j`/`k`, `d`/`u` and their `ctrl` forms, a page of
 * half, and `gg`/`G` for the ends. True when the key moved the cursor, which the draw then shows.
 */
function moveKey(view: DiffView, scroll: Scroll, key: Key, plain: boolean, last: number): boolean {
  const move = (to: number): true => {
    scroll.cursor = clamp(to, last);
    view.halfG = false;
    return true;
  };

  if (key.name === "down" || (plain && key.text === "j")) return move(scroll.cursor + 1);
  if (key.name === "up" || (plain && key.text === "k")) return move(scroll.cursor - 1);
  if ((key.ctrl && key.text === "d") || (plain && key.text === "d")) return move(scroll.cursor + scroll.page);
  if ((key.ctrl && key.text === "u") || (plain && key.text === "u")) return move(scroll.cursor - scroll.page);
  if (!plain) return false;
  if (key.text === "G") return move(last);
  if (key.text !== "g") return false;
  // A lone `g` waits for its second; this draw has already forgotten the one before it.
  if (!view.halfG) {
    view.halfG = true;
    return true;
  }
  return move(0);
}

function treeKey(view: DiffView, key: Key, plain: boolean): boolean {
  const rows = treeRows(view);
  const last = rows.length - 1;
  if (moveKey(view, view.tree, key, plain, last)) return true;

  const row = rows[clamp(view.tree.cursor, last)];
  if (!row) return false;
  // `enter` and `l` open: a folder unfolds in place, a file's patch unfolds in the diff, where
  // the keys then are and the cursor sits on its header.
  if (key.name === "enter" || (plain && key.text === "l")) {
    if (row.node.kind === "folder") {
      view.closed.delete(row.node.path);
      return true;
    }
    const entry = row.node.entry;
    view.folded.delete(entry.file.path);
    view.focus = "diff";
    const header = diffLines(view).findIndex((line) => line.kind === "file" && line.entry === entry);
    view.diff.cursor = Math.max(0, header);
    return true;
  }
  // `h` folds: the folder it is on, or the file's patch in the diff.
  if (plain && key.text === "h") {
    if (row.node.kind === "folder") view.closed.add(row.node.path);
    else view.folded.add(row.node.entry.file.path);
    return true;
  }
  return false;
}

function patchKey(view: DiffView, key: Key, plain: boolean): boolean {
  const lines = diffLines(view);
  const last = lines.length - 1;
  if (moveKey(view, view.diff, key, plain, last)) return true;

  if (plain && key.text === " ") {
    // The file the cursor's line belongs to, folded or unfolded where it stands.
    const entry = fileAt(lines, view.diff.cursor);
    if (!entry) return false;
    if (view.folded.delete(entry.file.path)) return true;
    view.folded.add(entry.file.path);
    // Folding hides the lines under the cursor, which goes back up to the header it folded.
    view.diff.cursor = clamp(lines.findIndex((line) => line.kind === "file" && line.entry === entry), last);
    return true;
  }
  return false;
}

const isFile = (line: Line): boolean => line.kind === "file";

const isHunk = (line: Line): boolean => line.kind === "row" && line.row.kind === "hunk";

/** The file a diff line belongs to: its own header, or the patch under one. */
function fileAt(lines: Line[], at: number): DiffFile | null {
  for (let i = Math.min(at, lines.length - 1); i >= 0; i--) {
    const line = lines[i];
    if (line?.kind === "file") return line.entry;
  }
  return null;
}

/** The first line from `at` on that `found` names, a `step` at a time until `end`; null when the
 * list has none that way. */
function seek(lines: Line[], at: number, step: 1 | -1, end: number, found: (line: Line) => boolean): number | null {
  for (let i = at + step; step > 0 ? i <= end : i >= end; i += step) if (found(lines[i]!)) return i;
  return null;
}

/** What the footer says the Diff's keys do; the app adds the ones every screen answers. */
export const DIFF_HINTS = "j k move · d u page · g g G ends · tab focus · space fold · ] [ file · } { hunk · t tree · s split/stacked";

/** Every key the Diff answers, for `?`. The app adds the ones every screen answers. */
export const DIFF_HELP: readonly HelpEntry[] = [
  ["j k, ↑ ↓", "move in the tree, scroll the diff"],
  ["d u, ctrl-d ctrl-u", "half a page"],
  ["g g / G", "first / last row or line"],
  ["tab", "focus tree / diff"],
  ["tree: enter, l", "file: unfold it in the diff, jump to it, focus the diff; folder: unfold"],
  ["tree: h", "fold the folder; on a file, fold it in the diff"],
  ["space", "fold/unfold the file under the cursor"],
  ["] / [", "next / previous file"],
  ["} / {", "next / previous hunk"],
  ["t", "show/hide the tree (remembered)"],
  ["s", "Split / Stacked (remembered)"],
];
