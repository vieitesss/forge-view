// The file tree shared by the Diff and the Repository view's files: nested nodes built from leaves
// that carry a path, the rows their folds leave, what a key does to the cursor and folds, and the
// rows drawn as they are. The caller supplies the leaf's own payload and what stands beside a name.

import { paint, text, truncate, widthOf, type Frame, type Key, type Rect, type StyleInput } from "tui";

import { cutText, tailOf } from "./cells.ts";
import { release, type Followed } from "./follow.ts";
import { FOLD } from "./icons.ts";
import { movedTo } from "./page.ts";
import { palette } from "./palette.ts";
import type { ClickedRow } from "./wide-page.ts";

/** Where a name's extension starts: the first dot of its last segment, so `.test.ts` is one
 * extension and a dot in a folder above the name is not this name's business. `-1` when it has
 * none. */
function extensionAt(name: string): number {
  const segment = name.lastIndexOf("/") + 1;
  const dot = name.indexOf(".", segment);
  return dot > segment ? dot : -1;
}

/**
 * `name` cut to `columns` cells in the middle: its start, an ellipsis, its tail and, while there is
 * room for it, its extension. A tree that cut the tail alone drew two files of one folder alike
 * (`uid-…` twice), where the words that tell them apart sit past the start. The extension is paid
 * for before the room is split, and only while the name's own words keep three columns either side
 * of the mark: in a narrow tree `.test.ts` would fill the whole tail and say nothing the next file's
 * row does not say too, so the tail comes from the stem alone there (`uid…tems`, `uid…-ctl`). Both
 * ends come from one text at two places that never meet, so a stem too short to hold both gives way
 * to the whole name (`file…name`) rather than to its own start drawn twice (`file…file`).
 */
export function truncateMiddle(name: string, columns: number): string {
  return cutMiddle(name, columns).map((part) => part.text).join("");
}

/** A stretch of a cut name: its text, and where it starts in the name it was cut from, or null for
 * the ellipsis, which is no part of the name. */
interface NamePart {
  text: string;
  from: number | null;
}

/** `truncateMiddle`'s cut as its stretches, in the order they are drawn. */
function cutMiddle(name: string, columns: number): NamePart[] {
  if (widthOf(name) <= columns) return [{ text: name, from: 0 }];
  // No room for a start, a mark and a tail: cut the tail, as any label too long for its pane goes.
  if (columns < 3) {
    const cut = truncate(name, columns);
    return cut.endsWith("…") ? [{ text: cut.slice(0, -1), from: 0 }, { text: "…", from: null }] : [{ text: cut, from: 0 }];
  }
  const room = columns - 1;
  const dot = extensionAt(name);
  const own = dot > 0 ? name.slice(dot) : "";
  const whole = own !== "" && widthOf(own) + 6 <= room;
  // Without the room for it, the tail is taken from the stem: `.test.ts` on its own says nothing the
  // next file's row does not say too, and the word in front of it is what tells them apart.
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const rest = room - (whole ? widthOf(own) : 0);
  // The head and the tail are cut from one text at two places that never meet, so no character of the
  // name is drawn twice. A stem no wider than the room cannot hold both: the whole name is cut
  // instead (`file…name`), where cutting the stem alone drew its start at both ends (`file…file`).
  const source = widthOf(stem) > rest ? stem : name;
  const head = Math.floor(rest / 2);
  const tail = tailOf(source, rest - head);
  return [
    { text: cutText(source, 0, head).text, from: 0 },
    { text: "…", from: null },
    { text: tail, from: source.length - tail.length },
    ...(whole ? [{ text: own, from: dot }] : []),
  ];
}

/**
 * A folder's chain cut to `columns`: the deepest folder is the one that names the rows under it, so
 * it stays whole and the folders between it and the first are what goes (`e2e/…/github`), rather
 * than a cut that lands inside a segment (`e2e/_…s__/github`).
 */
export function shortenChain(label: string, columns: number): string {
  if (widthOf(label) <= columns) return label;
  const parts = label.split("/");
  const elided = `${parts[0]}/…/${parts.at(-1)}`;
  return parts.length > 2 && widthOf(elided) <= columns ? elided : truncateMiddle(label, columns);
}

/** A leaf the tree nests: its whole path and whatever the caller keeps for it. */
export interface TreeLeaf<T> {
  path: string;
  entry: T;
}

/** A folder in the tree, with the folders that hold nothing but another folder folded into it. */
interface Folder<T> {
  kind: "folder";
  /** What the row says: `github/app`, under the `src` that holds it. */
  label: string;
  /** The folders folded into this row, as one path: `src/github/app`. This is what a fold names. */
  path: string;
  children: TreeNode<T>[];
}

export interface FileNode<T> {
  kind: "file";
  /** The file's name alone: the folders above it are rows of their own. */
  name: string;
  /** The file's whole path, what a row's identity and a fold name. */
  path: string;
  entry: T;
}

export type TreeNode<T> = Folder<T> | FileNode<T>;

/** A tree row as drawn: a node and how far in it sits. */
export interface TreeRow<T> {
  node: TreeNode<T>;
  depth: number;
}

const nameOf = <T>(node: TreeNode<T>): string => (node.kind === "folder" ? node.label : node.name);

const byName = <T>(a: TreeNode<T>, b: TreeNode<T>): number => (nameOf(a) < nameOf(b) ? -1 : nameOf(a) > nameOf(b) ? 1 : 0);

/**
 * Folders before files, each by name, and every folder that holds one folder alone folded to one
 * row: the sketch's `.github/workflows/`, `src/` then `github/app/`.
 */
function nest<T>(nodes: TreeNode<T>[]): TreeNode<T>[] {
  const folders = nodes.filter((node): node is Folder<T> => node.kind === "folder").sort(byName).map(merge);
  const files = nodes.filter((node): node is FileNode<T> => node.kind === "file").sort(byName);
  return [...folders, ...files];
}

function merge<T>(folder: Folder<T>): Folder<T> {
  let label = folder.label;
  let path = folder.path;
  let children = folder.children;
  while (children.length === 1 && children[0]!.kind === "folder") {
    const only = children[0] as Folder<T>;
    label = `${label}/${only.label}`;
    path = only.path;
    children = only.children;
  }
  return { kind: "folder", label, path, children: nest(children) };
}

/**
 * The leaves as a tree, built once from the paths they carry. Each leaf's path is read once, and a
 * folder is found by its whole path in one map, so a folder with many siblings is never scanned per
 * leaf. The caller keeps the tree and asks it for rows again and again.
 */
export function buildTree<T>(leaves: readonly TreeLeaf<T>[]): TreeNode<T>[] {
  const root: TreeNode<T>[] = [];
  const folders = new Map<string, Folder<T>>();
  for (const leaf of leaves) {
    const path = leaf.path;
    const parts = path.split("/");
    let children = root;
    let at = "";
    for (const part of parts.slice(0, -1)) {
      at = at ? `${at}/${part}` : part;
      let folder = folders.get(at);
      if (folder === undefined) {
        folder = { kind: "folder", label: part, path: at, children: [] };
        folders.set(at, folder);
        children.push(folder);
      }
      children = folder.children;
    }
    children.push({ kind: "file", name: parts[parts.length - 1]!, path, entry: leaf.entry });
  }
  return nest(root);
}

/** The tree's rows, top to bottom, with folded folders left out. */
export function treeRows<T>(tree: readonly TreeNode<T>[], closed: ReadonlySet<string>): TreeRow<T>[] {
  const rows: TreeRow<T>[] = [];
  const walk = (nodes: readonly TreeNode<T>[], depth: number): void => {
    for (const node of nodes) {
      rows.push({ node, depth });
      if (node.kind === "folder" && !closed.has(node.path)) walk(node.children, depth + 1);
    }
  };
  walk(tree, 0);
  return rows;
}

/** The row that marks `path` in the drawn `rows`: its own file row, or — a file inside a closed
 * folder has no row of its own — the row of the closed folder that holds it. Null when no row of the
 * tree holds the file at all. */
export function markOf<T>(rows: readonly TreeRow<T>[], path: string): number | null {
  const own = rows.findIndex((row) => row.node.kind === "file" && row.node.path === path);
  return own >= 0 ? own : holdingRow(rows, path);
}

/** Where the keys are in the tree, and how far a page of it moves. */
export interface TreeScroll extends Followed {
  cursor: number;
  page: number;
}

/** A click on the tree's row `at`, counted from its first row: the cursor goes there. A second one on
 * a folder folds or unfolds it, and on a file opens it. */
export function clickTreeRow<T>(rows: readonly TreeRow<T>[], scroll: TreeScroll, closed: ReadonlySet<string>, at: number): ClickedRow | null {
  const node = rows[at]?.node;
  if (node === undefined) return null;
  release(scroll);
  scroll.cursor = at;
  const all = rows.map(({ node }) => [node.path, closed.has(node.path)]);
  return { row: JSON.stringify([at, all]), again: node.kind === "folder" ? "space" : "enter" };
}

/** What the tree's file keys ask the caller to do: `space` folds or unfolds the file's own patch,
 * and `enter` or `l` opens it. A caller with no file of its own passes neither. */
export interface TreeFileKeys<T> {
  fold?: (node: FileNode<T>) => void;
  open?: (node: FileNode<T>) => void;
}

export const clamp = (value: number, last: number): number => Math.max(0, Math.min(Math.max(0, last), value));

/** Flips one name's fold in the set that holds it — a folder in `closed`, a file in `folded` — and
 * says what it is now: true folded, false open again. */
export const flip = (set: Set<string>, name: string): boolean => {
  const folded = !set.delete(name);
  if (folded) set.add(name);
  return folded;
};

/**
 * What the tree's keys do to its cursor and folded folders: the motion keys, `space` toggling a
 * folder's fold, `l` unfolding it, and `h` closing an open folder or climbing to the one that holds
 * the row, folding as it goes. A file's `space` toggles its own fold and `enter`/`l` opens it,
 * through the caller's callbacks. One that asks to move the cursor, even past an end, or that moves
 * it or folds a folder, brings a view the wheel moved back to the cursor. True when the key was the
 * tree's.
 */
export function treeKey<T>(
  rows: readonly TreeRow<T>[],
  scroll: TreeScroll,
  closed: Set<string>,
  key: Key,
  file: TreeFileKeys<T> = {},
): boolean {
  const { cursor } = scroll;
  const folded = closed.size;
  const asks = movedTo(cursor, scroll.page, key, 0) !== null;
  const handled = applyTreeKey(rows, scroll, closed, key, file);
  if (asks || scroll.cursor !== cursor || closed.size !== folded) release(scroll);
  return handled;
}

function applyTreeKey<T>(
  rows: readonly TreeRow<T>[],
  scroll: TreeScroll,
  closed: Set<string>,
  key: Key,
  file: TreeFileKeys<T>,
): boolean {
  const last = rows.length - 1;
  const moved = movedTo(scroll.cursor, scroll.page, key, last);
  if (moved !== null) {
    // `movedTo` clamps what it moves; only `"last"` is left to clamp, and to the floor an empty list
    // needs, since its last row is -1.
    scroll.cursor = moved === "last" ? Math.max(0, last) : moved;
    return true;
  }

  const plain = !key.ctrl && !key.alt;
  const row = rows[clamp(scroll.cursor, last)];
  if (!row) return false;
  const node = row.node;

  // `space` is the one fold toggle: the folder's open state, or the file's patch, which the keys do
  // not leave the tree for.
  if (plain && key.text === " ") {
    if (node.kind === "folder") flip(closed, node.path);
    else file.fold?.(node);
    return true;
  }
  // `enter` and `l` never fold a folder back: `l` unfolds it, and `enter` is nothing there. On a
  // file both open it, through the caller.
  if (key.name === "enter" || (plain && key.text === "l")) {
    if (node.kind === "folder") {
      if (plain && key.text === "l") closed.delete(node.path);
      return true;
    }
    file.open?.(node);
    return true;
  }
  // `h` climbs: an open folder closes, and a closed folder or a file goes to the folder that holds
  // it, so a repeated `h` walks up the tree folding as it goes and stops at the top. A merged chain
  // like `skills/firestartr/firestartr/` is one row, and its own path never holds itself, so a closed
  // folder lands on the row it sits under rather than on a segment of its path.
  if (plain && key.text === "h") {
    if (node.kind === "folder" && !closed.has(node.path)) {
      closed.add(node.path);
      return true;
    }
    const above = holdingRow(rows, node.path);
    if (above !== null) scroll.cursor = above;
    return true;
  }
  return false;
}

/** The drawn folder row that holds `path`: the deepest one whose own path is a prefix of it on a
 * segment boundary, so `a/b` never holds `a/bc/x.ts`. A file inside a closed folder has no row of
 * its own, so this is its row; null when no drawn folder holds it. */
function holdingRow<T>(rows: readonly TreeRow<T>[], path: string): number | null {
  let held: number | null = null;
  rows.forEach((row, at) => {
    if (row.node.kind === "folder" && path.startsWith(`${row.node.path}/`)) held = at;
  });
  return held;
}

/** What a File jump marks in the tree's file names. */
export interface TreeMarks {
  /** How many of `name`'s first characters matched, in whole characters; 0 marks nothing. */
  length: (name: string) => number;
  /** The path of the current match, whose mark is the stronger one. */
  current: string | null;
}

/** What the caller draws beside a file's name in the tree: its counts on the right, and the text that
 * follows the name. `row` hears every row drawn, in drawn order. */
export interface TreeSide<T> {
  /** Draws the right-hand side of the file's row and returns the column it starts at; without it the
   * name runs to the pane's right edge. */
  counts?: (frame: Frame, inner: Rect, y: number, node: FileNode<T>, tone: (input: StyleInput) => number) => number;
  /** The text that follows the file's name, counted against the room beside it (e.g. ` · 3`). */
  note?: (node: FileNode<T>) => string;
  /** The File jump's marks while one is open. */
  marks?: TreeMarks | null;
  /** Called for each row drawn, before it is painted. */
  row?: (node: TreeNode<T>, folded: boolean) => void;
}

/**
 * Draws the tree's visible rows in `inner`, from `y` down for `height` rows: the cursor's band while
 * the keys are in the tree and its faint tone while they are elsewhere, the fold marker, indent and
 * chain of folders, and files' names cut to the room their caller's sides leave. `scroll.top` picks
 * the first row and `scroll.cursor` the row marked.
 */
export function drawTreeRows<T>(
  frame: Frame,
  inner: Rect,
  rows: readonly TreeRow<T>[],
  closed: ReadonlySet<string>,
  scroll: Pick<TreeScroll, "cursor" | "top">,
  y: number,
  height: number,
  focused: boolean,
  side: TreeSide<T> = {},
): void {
  const { styles } = frame;
  const { focusBg, markBg, selectBg, selectCursorBg, selectCursorInk, tone: tones } = palette();
  const band = styles.style({ bg: focusBg });
  const faint = styles.style({ bg: markBg });

  rows.slice(scroll.top, scroll.top + height).forEach((row, index) => {
    const at = y + index;
    const here = scroll.top + index === scroll.cursor;
    const on = focused && here;
    // The tree's cursor is a band while the keys are in it, and the same row in a fainter tone while
    // they are in another pane: "you are here" either way, without the band the keys are on.
    const marked = !focused && here;
    if (on) paint(frame, { x: inner.x, y: at, columns: inner.columns, rows: 1 }, band);
    else if (marked) paint(frame, { x: inner.x, y: at, columns: inner.columns, rows: 1 }, faint);
    // Every style carries the band, so the cursor runs unbroken under the counts it holds.
    const under = (input: StyleInput): StyleInput => (marked ? { ...input, bg: markBg } : input);
    const tone = (input: StyleInput): number => styles.style(on ? { ...input, bg: focusBg } : under(input));
    const x = inner.x + row.depth * 2;
    const node = row.node;
    const folded = node.kind === "folder" && closed.has(node.path);
    side.row?.(node, folded);
    // A folder leads with its fold marker; a file keeps that column blank, so both indent alike.
    if (node.kind === "folder") {
      const mark = folded ? FOLD.closed : FOLD.open;
      // The mark, the folder's chain and its slash: a chain longer than its row keeps its start and
      // its deepest folder, which is the one that names the rows under it.
      const room = Math.max(0, inner.x + inner.columns - x - widthOf(mark) - 2);
      text(frame, x, at, `${mark} ${shortenChain(node.label, room)}/`, tone({ bold: on }), inner);
      return;
    }
    const countsX = side.counts?.(frame, inner, at, node, tone) ?? inner.x + inner.columns;
    // The columns between a file's indent and its counts, and the name cut to them. The two cells that
    // set the name past the fold marker's column stay even when the name does not fit, so a cut name
    // and its whole siblings start in one column; those two cells come out of the name instead.
    const room = Math.max(0, countsX - 1 - x);
    const pad = Math.min(2, room);
    // A file's open Notes follow its name, in what the counts on the right leave of the row.
    const mark = side.note?.(node) ?? "";
    const parts = cutMiddle(node.name, Math.max(0, room - pad - widthOf(mark)));
    const name = parts.map((part) => part.text).join("");
    text(frame, x, at, " ".repeat(pad) + name, tone({ bold: on }), inner);
    const matched = side.marks?.length(node.name) ?? 0;
    if (matched > 0) {
      const current = node.path === side.marks!.current;
      const ink = current && selectCursorInk !== null ? { fg: selectCursorInk } : {};
      const marked = styles.style({ bold: on, bg: current ? selectCursorBg : selectBg, ...ink });
      // The matched characters are the name's first, drawn over wherever the cut kept them.
      let column = x + pad;
      for (const part of parts) {
        if (part.from !== null && part.from < matched) text(frame, column, at, part.text.slice(0, matched - part.from), marked, inner);
        column += widthOf(part.text);
      }
    }
    if (mark !== "") text(frame, x + pad + widthOf(name), at, mark, tone({ fg: tones.muted }), inner);
  });
}
