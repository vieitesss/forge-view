// The Diff tab's view: the changed files as a tree on the left, their patches stacked on the
// right. src/diff.ts reads the patches and pairs the rows; this module owns what the keys do to
// what is drawn. Split view, sideways scroll and wrapping are a later Work Item, so the state
// keeps one pane of lines and leaves them the room: the pairs come from `pairRows`, the width from
// the rect, and the sideways offset is another field beside `top`.

import { drawBox, paint, split, text, truncate, widthOf, type Frame, type Key, type Rect, type StyleInput, type Theme } from "tui";

import { COLLAPSE_OVER, MARK, parsePatch, type Row } from "../diff.ts";
import type { ChangedFile } from "../github/index.ts";
import { FOCUS_BG } from "./home.ts";
import { TONE } from "./icons.ts";

/** What a file says when GitHub sent no patch: a binary file, or a diff it will not render. */
const NO_PATCH = "No diff shown";

/** The columns a line number takes, and the gutter of every code line: two numbers and a marker. */
const NUMBER_COLUMNS = 4;

/** A changed file with its patch read once, when the view is made. */
export interface DiffFile {
  file: ChangedFile;
  rows: Row[];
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
  /** The tree row the keys are on, as an index into the tree's rows as drawn. */
  treeLine: number;
  /** The tree's first row on screen. */
  treeTop: number;
  /** The diff line the keys are on, as an index into the diff's lines as drawn. */
  line: number;
  /** The diff's first line on screen. */
  top: number;
  /** Whether the tree is on screen at all; `t` hides it and says so until the next time. */
  treeShown: boolean;
  /** How many diff lines one `d` or `u` moves through: half of what the last draw showed. */
  page: number;
  /** The same for the tree's rows. */
  treePage: number;
  /** A `g` that a second `g` makes `gg`. */
  halfG: boolean;
}

/** A view of a PR's changed files: the tree open at the top, the first file's patch under it. */
export function createDiffView(files: readonly ChangedFile[]): DiffView {
  const folded = new Set<string>();
  const entries = files.map((file): DiffFile => {
    // A file over 400 changed lines starts folded, as the website starts it.
    if (file.additions + file.deletions > COLLAPSE_OVER) folded.add(file.path);
    return { file, rows: file.patch ? parsePatch(file.patch) : [] };
  });
  return { files: entries, folded, closed: new Set(), focus: "tree", treeLine: 0, treeTop: 0, line: 0, top: 0, treeShown: true, page: 5, treePage: 5, halfG: false };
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

/** A diff line as drawn: a file's header, or one row of its patch. */
type Line = { kind: "file"; entry: DiffFile } | { kind: "patch"; row: Row };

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

/** The diff's lines, top to bottom: every file's header, then its patch unless it is folded. */
function diffLines(view: DiffView): Line[] {
  const lines: Line[] = [];
  for (const entry of view.files) {
    lines.push({ kind: "file", entry });
    if (view.folded.has(entry.file.path)) continue;
    if (!entry.rows.length) lines.push({ kind: "patch", row: { kind: "note", old: null, new: null, text: NO_PATCH } });
    else for (const row of entry.rows) lines.push({ kind: "patch", row });
  }
  return lines;
}

/** How many rows one `d` or `u` moves through: half of what shows, at least one. */
const pageOf = (rows: number): number => Math.max(1, Math.floor(rows / 2));

const clamp = (value: number, last: number): number => Math.max(0, Math.min(Math.max(0, last), value));

/** The counts a file, or the whole Diff, carries: `+85 −12`. */
const countsOf = (file: ChangedFile): string => `+${file.additions} −${file.deletions}`;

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
  text(frame, inner.x, inner.y, "Files", styles.style({ bold: true }), inner);
  const added = view.files.reduce((sum, entry) => sum + entry.file.additions, 0);
  const removed = view.files.reduce((sum, entry) => sum + entry.file.deletions, 0);
  const adds = `+${added}`;
  const dels = `−${removed}`;
  const totalWidth = widthOf(adds) + 1 + widthOf(dels);
  const totalX = inner.x + inner.columns - totalWidth;
  if (totalX > inner.x + 5) {
    text(frame, totalX, inner.y, adds, styles.style({ fg: TONE.ok }), inner);
    text(frame, totalX + widthOf(adds) + 1, inner.y, dels, styles.style({ fg: TONE.bad }), inner);
  }

  const rows = treeRows(view);
  const room = Math.max(0, inner.rows - 1);
  view.treeLine = clamp(view.treeLine, rows.length - 1);
  if (view.treeLine < view.treeTop) view.treeTop = view.treeLine;
  if (view.treeLine >= view.treeTop + room) view.treeTop = view.treeLine - room + 1;
  view.treeTop = clamp(view.treeTop, rows.length - room);
  view.treePage = pageOf(room);

  rows.slice(view.treeTop, view.treeTop + room).forEach((row, index) => {
    const y = inner.y + 1 + index;
    const on = focused && view.treeTop + index === view.treeLine;
    if (on) paint(frame, { x: inner.x, y, columns: inner.columns, rows: 1 }, band);
    // Every style carries the band, so the cursor runs unbroken under the counts it holds.
    const tone = (input: StyleInput): number => styles.style(on ? { ...input, bg: FOCUS_BG } : input);
    const x = inner.x + row.depth * 2;
    const label = row.node.kind === "folder" ? `${row.node.label}/` : row.node.name;
    if (row.node.kind === "folder") {
      text(frame, x, y, truncate(label, Math.max(0, inner.x + inner.columns - x)), tone({ bold: on }), inner);
      return;
    }
    const counts = countsOf(row.node.entry.file);
    const countsX = inner.x + inner.columns - widthOf(counts);
    text(frame, x, y, truncate(label, Math.max(0, countsX - 1 - x)), tone({ bold: on }), inner);
    if (countsX <= x) return;
    const [adds, dels] = counts.split(" ");
    text(frame, countsX, y, adds!, tone({ fg: TONE.ok }), inner);
    text(frame, countsX + widthOf(adds!) + 1, y, dels!, tone({ fg: TONE.bad }), inner);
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

  const lines = diffLines(view);
  view.line = clamp(view.line, lines.length - 1);
  if (view.line < view.top) view.top = view.line;
  if (view.line >= view.top + inner.rows) view.top = view.line - inner.rows + 1;
  view.top = clamp(view.top, lines.length - inner.rows);
  view.page = pageOf(inner.rows);

  lines.slice(view.top, view.top + inner.rows).forEach((line, index) => {
    const y = inner.y + index;
    const on = focused && view.top + index === view.line;
    if (on) paint(frame, { x: inner.x, y, columns: inner.columns, rows: 1 }, styles.style({ bg: FOCUS_BG }));
    const tone = (input: StyleInput): number => styles.style(on ? { ...input, bg: FOCUS_BG } : input);
    if (line.kind === "file") drawFileHeader(frame, inner, line.entry.file, y, tone);
    else drawRow(frame, inner, line.row, y, tone, theme.muted);
  });
}

/** One file's header line: its path, and the counts on the right. */
function drawFileHeader(frame: Frame, inner: Rect, file: ChangedFile, y: number, tone: (input: StyleInput) => number): void {
  const counts = countsOf(file);
  const countsX = inner.x + inner.columns - widthOf(counts);
  text(frame, inner.x, y, truncate(file.path, Math.max(0, countsX - 1 - inner.x)), tone({ bold: true }), inner);
  if (countsX <= inner.x) return;
  const [adds, dels] = counts.split(" ");
  text(frame, countsX, y, adds!, tone({ fg: TONE.ok }), inner);
  text(frame, countsX + widthOf(adds!) + 1, y, dels!, tone({ fg: TONE.bad }), inner);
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
  const ink = row.kind === "add" ? { fg: TONE.ok } : row.kind === "del" ? { fg: TONE.bad } : {};
  text(frame, inner.x + NUMBER_COLUMNS * 2 + 1, y, `${MARK[row.kind]}${row.text}`, tone(ink), inner);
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
    return true;
  }

  return view.focus === "tree" ? treeKey(view, key, plain) : patchKey(view, key, plain);
}

/** `gg` and `G`: the first and last of a list. Anything else has already forgotten a lone `g`. */
function endsOf(view: DiffView, key: Key, plain: boolean, first: number, last: number, move: (to: number) => void): boolean {
  if (!plain || (key.text !== "g" && key.text !== "G")) return false;
  if (key.text === "G") move(last);
  else if (view.halfG) move(first);
  else view.halfG = true;
  return true;
}

function treeKey(view: DiffView, key: Key, plain: boolean): boolean {
  const rows = treeRows(view);
  const last = rows.length - 1;
  const move = (to: number): true => {
    view.treeLine = clamp(to, last);
    view.halfG = false;
    return true;
  };

  if (key.name === "down" || (plain && key.text === "j")) return move(view.treeLine + 1);
  if (key.name === "up" || (plain && key.text === "k")) return move(view.treeLine - 1);
  if ((key.ctrl && key.text === "d") || (plain && key.text === "d")) return move(view.treeLine + view.treePage);
  if ((key.ctrl && key.text === "u") || (plain && key.text === "u")) return move(view.treeLine - view.treePage);
  if (endsOf(view, key, plain, 0, last, move)) return true;

  const row = rows[clamp(view.treeLine, last)];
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
    view.line = Math.max(0, header);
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
  const move = (to: number): true => {
    view.line = clamp(to, last);
    view.halfG = false;
    return true;
  };
  if (key.name === "down" || (plain && key.text === "j")) return move(view.line + 1);
  if (key.name === "up" || (plain && key.text === "k")) return move(view.line - 1);
  if ((key.ctrl && key.text === "d") || (plain && key.text === "d")) return move(view.line + view.page);
  if ((key.ctrl && key.text === "u") || (plain && key.text === "u")) return move(view.line - view.page);
  if (endsOf(view, key, plain, 0, last, move)) return true;

  if (plain && key.text === "]") return jump(lines, view.line, 1, last, (line) => line.kind === "file", move);
  if (plain && key.text === "[") return jump(lines, view.line, -1, 0, (line) => line.kind === "file", move);
  if (plain && key.text === "}") return jump(lines, view.line, 1, last, isHunk, move);
  if (plain && key.text === "{") return jump(lines, view.line, -1, 0, isHunk, move);

  if (plain && key.text === " ") {
    // The file the cursor's line belongs to, folded or unfolded where it stands.
    const entry = fileAt(lines, view.line);
    if (!entry) return false;
    if (view.folded.delete(entry.file.path)) return true;
    view.folded.add(entry.file.path);
    // Folding hides the lines under the cursor, which goes back up to the header it folded.
    view.line = clamp(lines.findIndex((line) => line.kind === "file" && line.entry === entry), last);
    return true;
  }
  return false;
}

const isHunk = (line: Line): boolean => line.kind === "patch" && line.row.kind === "hunk";

/** The file a diff line belongs to: its own header, or the patch under one. */
function fileAt(lines: Line[], at: number): DiffFile | null {
  for (let i = Math.min(at, lines.length - 1); i >= 0; i--) {
    const line = lines[i];
    if (line?.kind === "file") return line.entry;
  }
  return null;
}

/** The next line from `at` on that `found` names, moving by `step` until `end`. */
function jump(lines: Line[], at: number, step: 1 | -1, end: number, found: (line: Line) => boolean, move: (to: number) => void): boolean {
  for (let i = at + step; step > 0 ? i <= end : i >= end; i += step) {
    if (found(lines[i]!)) {
      move(i);
      return true;
    }
  }
  return false;
}
