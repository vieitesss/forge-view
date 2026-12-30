// The File jump: `;` puts the keys on a page's Files, and what is typed moves the tree's cursor to the
// file whose name starts with it. The page says which tree its Files draws; this module owns what is
// typed.

import type { Key } from "tui";

import { treeRows, type TreeNode, type TreeScroll } from "./file-tree.ts";
import { release } from "./follow.ts";
import type { WideColumn } from "./wide-page.ts";

/** The tree a page's Files draws, with the folds and the cursor its keys move. */
export interface JumpFiles {
  tree: readonly TreeNode<unknown>[];
  closed: Set<string>;
  scroll: TreeScroll;
}

export interface FileJumpPage {
  column: Pick<WideColumn, "focusLeft">;
  /** The page's Files, or null while it has none to search. */
  files: () => JumpFiles | null;
}

/** What a key is to the jump: its own, the app's, or one the page answers as it would without it. */
export type JumpAnswer = "taken" | "app" | "page";

/** The files whose own name starts with `text`, whatever its case, in the order the tree draws them. */
const matchesOf = ({ tree }: JumpFiles, text: string): string[] =>
  text === ""
    ? []
    : treeRows(tree, new Set()).flatMap(({ node }) => (node.kind === "file" && node.name.toLowerCase().startsWith(text.toLowerCase()) ? [node.path] : []));

export const createFileJump = (page: FileJumpPage) => {
  /** The open jump: what is typed, and the match the cursor is on. */
  let jump: { text: string; match: string | null } | null = null;

  /** Puts the tree where what is typed says. With no match, the cursor stays where the last one left it. */
  const show = (): void => {
    const files = page.files();
    if (jump === null || files === null) return;
    const { match } = jump;
    if (match === null) return;
    const row = treeRows(files.tree, files.closed).findIndex((each) => each.node.path === match);
    if (row < 0) return;
    files.scroll.cursor = row;
    release(files.scroll);
  };

  const type = (text: string): void => {
    const files = page.files();
    if (jump === null || files === null) return;
    jump.text = text;
    if (text === "") jump.match = null;
    else jump.match = matchesOf(files, text)[0] ?? jump.match;
    show();
  };

  const close = (): void => {
    jump = null;
  };

  return {
    isOpen: (): boolean => jump !== null,

    /** `;`: what `gf` does, then the jump. A page with no Files does nothing. */
    start(): true {
      const files = page.files();
      page.column.focusLeft("files");
      if (files !== null) jump = { text: "", match: null };
      return true;
    },

    key(input: Key): JumpAnswer {
      if (jump === null) return "page";
      if (input.ctrl && input.text === "c") return "app";
      if (input.name === "escape") {
        close();
      } else if (input.name === "enter") {
        if (matchesOf(page.files()!, jump.text).length === 0) return "taken";
        close();
        return "page";
      } else if (input.name === "backspace") {
        type([...jump.text].slice(0, -1).join(""));
      } else if (input.text !== "" && !input.ctrl && !input.alt) {
        type(jump.text + input.text);
      }
      return "taken";
    },

    footer(): string | null {
      if (jump === null) return null;
      const files = page.files();
      const matches = files === null ? [] : matchesOf(files, jump.text);
      const count = jump.text === "" ? "" : matches.length === 0 ? "no match" : `${matches.indexOf(jump.match!) + 1} of ${matches.length}`;
      return [`Jump: ${jump.text}`, count, "backspace erase", "enter open", "esc cancel"].filter((part) => part !== "").join(" · ");
    },
  };
};
