// The File jump: `;` puts the keys on a page's Files, and what is typed moves the tree's cursor to the
// file whose name holds it. The page says which tree its Files draws; this module owns what is
// typed, which folders open for the match and what `esc` puts back.

import { clusterAt, clusterEnd, createTextEditing, widthOf, type Key } from "tui";

import { tailOf } from "./cells.ts";
import { SEPARATOR } from "./chrome.ts";
import { clamp, treeRows, type TreeMarks, type TreeNode, type TreeRow, type TreeScroll } from "./file-tree.ts";
import type { WideColumn, WidePane } from "./wide-page.ts";

const { edit: editText } = createTextEditing();

/** The tree a page's Files draws, with the folds and the cursor its keys move. */
export interface JumpFiles {
  tree: readonly TreeNode<unknown>[];
  closed: ReadonlySet<string>;
  scroll: TreeScroll;
  /** The rows Files draws now: the tree's, with closed folders left out. */
  rows: () => readonly TreeRow<unknown>[];
  /** Leaves `closed` as the folders that are closed. */
  fold: (closed: readonly string[]) => void;
  /** What `closed`, the folds of the tree `from`, closes in this one. Absent, the same paths. */
  carry?: (from: readonly TreeNode<unknown>[], closed: readonly string[]) => readonly string[];
}

/** Closes `folders` of `closed` and opens every other, and says whether that changed it. */
export const refold = (closed: Set<string>, folders: readonly string[]): boolean => {
  if (folders.length === closed.size && folders.every((folder) => closed.has(folder))) return false;
  closed.clear();
  for (const folder of folders) closed.add(folder);
  return true;
};

export interface FileJumpPage {
  column: Pick<WideColumn, "focus" | "filesShown" | "focusLeft" | "setFocus" | "setFilesShown">;
  /** The page's Files, or null while it has none to search. */
  files: () => JumpFiles | null;
}

/** What `esc` puts back: rows are named by their paths, so a fresh read of the files still finds them. */
interface Before {
  focus: WidePane;
  shown: boolean;
  /** The tree `closed` was read from. */
  tree: readonly TreeNode<unknown>[];
  closed: readonly string[];
  cursor: string | null;
  at: number;
  top: number;
}

/** What a key is to the jump: its own, the app's, or one the page answers as it would without it. */
export type JumpAnswer = "taken" | "app" | "page";

const before = (page: FileJumpPage, { tree, closed, scroll, rows }: JumpFiles): Before => ({
  focus: page.column.focus,
  shown: page.column.filesShown(),
  tree,
  closed: [...closed],
  cursor: rows()[scroll.cursor]?.node.path ?? null,
  at: scroll.cursor,
  top: scroll.top,
});

/** Each tree's files in the order it draws them, listed once: a page that keeps its tree from key to
 * key is not walked again for a repository's tens of thousands of files. */
const listed = new WeakMap<JumpFiles["tree"], readonly { path: string; name: string }[]>();

const filesOf = (tree: JumpFiles["tree"]): readonly { path: string; name: string }[] => {
  let files = listed.get(tree);
  if (files === undefined) {
    files = treeRows(tree, new Set()).flatMap(({ node }) => (node.kind === "file" ? [{ path: node.path, name: node.name.toLowerCase() }] : []));
    listed.set(tree, files);
  }
  return files;
};

/** Each file list's last search: one key asks for the same matches several times over. */
const found = new WeakMap<ReturnType<typeof filesOf>, { typed: string; matches: readonly string[] }>();

/** The files whose own name holds `text`, whatever its case: those that start with it first, then
 * the rest, each in the order the tree draws them. */
const matchesOf = ({ tree }: JumpFiles, text: string): readonly string[] => {
  if (text === "") return [];
  const typed = text.toLowerCase();
  const files = filesOf(tree);
  const last = found.get(files);
  if (last?.typed === typed) return last.matches;
  const starts: string[] = [];
  const rest: string[] = [];
  for (const { path, name } of files) {
    const at = name.indexOf(typed);
    if (at === 0) starts.push(path);
    else if (at > 0) rest.push(path);
  }
  const matches = starts.concat(rest);
  found.set(files, { typed, matches });
  return matches;
};

/** The stretches of `name` that `text` covers, every occurrence from the left without overlaps, each
 * in whole characters, so an accent or a joined emoji is never split. */
const matchedRanges = (name: string, text: string): [number, number][] => {
  const typed = text.toLowerCase();
  const lower = name.toLowerCase();
  const ranges: [number, number][] = [];
  // `at` walks the name and `low` the same place in its lower case, where a letter may be longer.
  let at = 0;
  let low = 0;
  for (let found = typed === "" ? -1 : lower.indexOf(typed); found >= 0; found = lower.indexOf(typed, low)) {
    let start: number | null = null;
    while (low < found + typed.length) {
      const next = clusterEnd(clusterAt(name, at));
      low += name.slice(at, next).toLowerCase().length;
      if (low > found) start ??= at;
      at = next;
    }
    ranges.push([start!, at]);
  }
  return ranges;
};

/** The footer's keys, the first to go on a narrow terminal first. */
const KEYS = ["ctrl-n ↓ next", "ctrl-p ↑ previous", "backspace erase", "enter open", "esc cancel"];

/**
 * The footer's words in `columns`: the text, the count and the keys. Narrowing drops the keys one by
 * one, then the label, then the start of the text, so what was last typed and the count stay longest.
 */
const jumpLine = (text: string, count: string, columns: number): string => {
  const line = (label: string, words: string, keys: readonly string[]): string => [`${label}${words}`, count, ...keys].filter((part) => part !== "").join(SEPARATOR);
  for (let from = 0; from <= KEYS.length; from += 1) {
    const whole = line("Jump: ", text, KEYS.slice(from));
    if (widthOf(whole) <= columns) return whole;
  }
  for (const label of ["Jump: ", ""]) {
    const room = columns - widthOf(line(label, "…", []));
    if (room > 0) return line(label, widthOf(text) <= room + 1 ? text : `…${tailOf(text, room)}`, []);
  }
  return line("", "…", []);
};

/** Closes what the owner had closed, less the folders that hold `match`. */
const fold = (files: JumpFiles, was: Before, match: string | null): void =>
  files.fold(was.closed.filter((folder) => !match?.startsWith(`${folder}/`)));

/** The folders, the cursor and the view as they stood when the jump started. */
const restore = (files: JumpFiles, was: Before): void => {
  const { scroll } = files;
  fold(files, was, null);
  const rows = files.rows();
  const own = rows.findIndex((row) => row.node.path === was.cursor);
  scroll.cursor = own >= 0 ? own : clamp(was.at, rows.length - 1);
  scroll.top = Math.max(0, was.top + scroll.cursor - was.at);
};

export const createFileJump = (page: FileJumpPage) => {
  /** The open jump: what is typed, and the match the cursor is on. */
  let jump: { text: string; match: string | null; was: Before } | null = null;

  /** Puts the tree where what is typed says, finding the match again by its path: a match a fresh read
   * took away gives way to the first one. With no match, the cursor stays where the last one left it. */
  const show = (): void => {
    const files = page.files();
    if (jump === null || files === null) return;
    const { was, text } = jump;
    if (files.carry && files.tree !== was.tree) {
      was.closed = files.carry(was.tree, was.closed);
      was.tree = files.tree;
    }
    const matches = matchesOf(files, text);
    if (jump.match !== null && !matches.includes(jump.match)) jump.match = matches[0] ?? jump.match;
    const { match } = jump;
    if (match === null) return restore(files, was);
    fold(files, was, match);
    const row = files.rows().findIndex((each) => each.node.path === match);
    if (row < 0) return;
    files.scroll.cursor = row;
  };

  const type = (text: string): void => {
    const files = page.files();
    if (jump === null || files === null) return;
    jump.text = text;
    if (text === "") jump.match = null;
    else jump.match = matchesOf(files, text)[0] ?? jump.match;
    show();
  };

  /** The next match, or with `by` -1 the previous one, round the ends of the list. */
  const step = (by: 1 | -1): void => {
    const files = page.files();
    if (jump === null || files === null) return;
    const matches = matchesOf(files, jump.text);
    if (matches.length === 0) return;
    jump.match = matches[(matches.indexOf(jump.match!) + by + matches.length) % matches.length]!;
    show();
  };

  const close = (): void => {
    jump = null;
  };

  /** Brings the jump up to the page as it is now: a page with no Files left ends it. */
  const sync = (): void => {
    if (jump !== null && (!page.column.filesShown() || page.files() === null)) close();
    show();
  };

  return {
    sync,
    /** Ends the jump where it stands, for a page that draws no Files at all. */
    end: close,
    isOpen: (): boolean => jump !== null,
    /** What Files marks in its names, or null with no jump open. */
    marks(): TreeMarks | null {
      if (jump === null) return null;
      const { text, match } = jump;
      return { ranges: (name) => matchedRanges(name, text), current: match };
    },

    /** `;`: what `gf` does, then the jump. A page with no Files does nothing. */
    start(): true {
      const files = page.files();
      const was = files === null ? null : before(page, files);
      page.column.focusLeft("files");
      if (was !== null) jump = { text: "", match: null, was };
      return true;
    },

    key(input: Key): JumpAnswer {
      sync();
      if (jump === null) return "page";
      if (input.ctrl && input.text === "c") return "app";
      if (input.name === "escape") {
        const files = page.files();
        if (files !== null) restore(files, jump.was);
        page.column.setFocus(jump.was.focus);
        page.column.setFilesShown(jump.was.shown);
        close();
      } else if (input.name === "paste" || (input.name === "enter" && !input.alone)) {
        // Text, as Search's query takes it: a line break is a space, never `enter`. A terminal that
        // does not mark a paste sends its line breaks as `enter` keys that are not alone.
        type(editText({ value: jump.text, cursor: jump.text.length }, input)?.value ?? `${jump.text} `);
      } else if (input.name === "enter") {
        if (matchesOf(page.files()!, jump.text).length === 0) return "taken";
        close();
        return "page";
      } else if (input.name === "down" || (input.ctrl && input.text === "n")) {
        step(1);
      } else if (input.name === "up" || (input.ctrl && input.text === "p")) {
        step(-1);
      } else if (input.name === "backspace") {
        type([...jump.text].slice(0, -1).join(""));
      } else if (input.text !== "" && !input.ctrl && !input.alt) {
        type(jump.text + input.text);
      }
      return "taken";
    },

    footer(columns: number): string | null {
      if (jump === null) return null;
      const files = page.files();
      const matches = files === null ? [] : matchesOf(files, jump.text);
      const count = jump.text === "" ? "" : matches.length === 0 ? "no match" : `${matches.indexOf(jump.match!) + 1} of ${matches.length}`;
      return jumpLine(jump.text, count, columns);
    },
  };
};
