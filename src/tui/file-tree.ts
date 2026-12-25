// The file tree shared by the Diff and the Repository view's files: nested nodes built from leaves
// that carry a path, the rows their folds leave, what a key does to the cursor and folds, and the
// rows drawn as they are. The caller supplies the leaf's own payload and what stands beside a name.

import { truncate, widthOf } from "tui";

import { cutText, tailOf } from "./cells.ts";
import type { DiffFile, DiffView } from "./diff-view.ts";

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
  if (widthOf(name) <= columns) return name;
  // No room for a start, a mark and a tail: cut the tail, as any label too long for its pane goes.
  if (columns < 3) return truncate(name, columns);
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
  return `${cutText(source, 0, head).text}…${tailOf(source, rest - head)}${whole ? own : ""}`;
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

export type TreeNode = Folder | FileNode;

/** A tree row as drawn: a node and how far in it sits. */
export interface TreeRow {
  node: TreeNode;
  depth: number;
}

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
export function treeRows(view: DiffView): TreeRow[] {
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

/** The row that marks `entry` in the drawn `rows`: its own, or — a file inside a closed folder has no
 * row of its own — the row of the closed folder that holds it. Null when no row of the tree holds
 * the file at all. */
export function markOf(rows: TreeRow[], entry: DiffFile): number | null {
  const own = rows.findIndex((row) => row.node.kind === "file" && row.node.entry === entry);
  return own >= 0 ? own : holdingRow(rows, entry.file.path);
}

/** The drawn folder row that holds `path`: the deepest one whose own path is a prefix of it on a
 * segment boundary, so `a/b` never holds `a/bc/x.ts`. A file inside a closed folder has no row of
 * its own, so this is its row; null when no drawn folder holds it. */
export function holdingRow(rows: TreeRow[], path: string): number | null {
  let held: number | null = null;
  rows.forEach((row, at) => {
    if (row.node.kind === "folder" && path.startsWith(`${row.node.path}/`)) held = at;
  });
  return held;
}
