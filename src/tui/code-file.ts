// The Repository view's open file: one file at the shown commit, read through fileContents and drawn
// as plain text with line numbers in the right pane.

import { text, type Frame, type Key, type Rect } from "tui";

import type { Clock } from "../clock.ts";
import { fileContentsNow } from "../file-contents.ts";
import type { FileContents, GhTransport, TreeEntry } from "../github/index.ts";
import type { Store } from "../store/index.ts";
import { cutCells } from "./cells.ts";
import { drawWord } from "./chrome.ts";
import type { PaneSink } from "./encode.ts";
import type { RefreshPoller } from "./screen.ts";

const LOADING = "loading…";
const NUMBER_COLUMNS = 4;

export interface CodeFileDeps {
  store: Store;
  repo: string;
  poller: RefreshPoller;
  clock: Clock;
  redraw: () => void;
  githubTransport?: GhTransport;
}

type FileState =
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "text"; lines: string[] };

interface OpenFile {
  path: string;
  commit: string;
  entry: TreeEntry;
  state: FileState;
}

export interface CodeFile {
  /** Opens `entry` at `commit`; opening the same file again leaves it alone. */
  open(entry: TreeEntry, path: string, commit: string): void;
  /** Whether a file is open. */
  isOpen(): boolean;
  /** The open file's path, or null. */
  path(): string | null;
  /** Applies the file's keys; false when the key is not one of them. */
  key(input: Key): boolean;
  /** `gg`: the first row. */
  top(): true;
  /** Draws the body into `rect`. */
  draw(frame: Frame, rect: Rect, log: PaneSink): void;
}

export function createCodeFile(deps: CodeFileDeps): CodeFile {
  let open: OpenFile | null = null;

  const setState = (state: FileState): void => {
    if (open !== null) open.state = state;
  };

  const apply = (contents: FileContents | null): void => {
    if (open === null) return;
    if (contents === null) return;
    if (contents.kind === "text") {
      let lines = contents.text.split(/\r?\n/);
      if (lines.length > 1 && lines[lines.length - 1] === "") lines = lines.slice(0, -1);
      setState({ kind: "text", lines });
      return;
    }
    setState({ kind: "failed", message: contents.kind === "binary" ? "binary file" : "file is too large" });
  };

  function openFile(entry: TreeEntry, path: string, commit: string): void {
    if (open !== null && open.path === path && open.commit === commit) return;
    open = { path, commit, entry, state: { kind: "loading" } };
    let now;
    try {
      now = fileContentsNow(deps.store, deps.repo, entry);
    } catch (failure) {
      setState({ kind: "failed", message: failure instanceof Error ? failure.message : String(failure) });
      return;
    }
    if (now.kind === "done") apply(now.value);
  }

  function draw(frame: Frame, rect: Rect, log: PaneSink): void {
    if (open === null || rect.rows <= 0 || rect.columns <= 0) return;
    const state = open.state;
    if (state.kind === "loading") {
      drawWord(frame, rect, LOADING, log);
      return;
    }
    if (state.kind === "failed") {
      drawWord(frame, rect, `could not load the file: ${state.message}`, log, "bad");
      return;
    }
    const numberColumns = Math.max(NUMBER_COLUMNS, String(state.lines.length).length);
    const codeX = rect.x + numberColumns + 1;
    const columns = Math.max(0, rect.columns - numberColumns - 1);
    const gutter = frame.styles.style(frame.theme.muted);
    const code = frame.styles.style({});
    const lines = state.lines;
    const visible = Math.min(rect.rows, lines.length);
    for (let at = 0; at < visible; at++) {
      const source = lines[at]!;
      const y = rect.y + at;
      text(frame, rect.x, y, String(at + 1).padStart(numberColumns), gutter, rect);
      if (columns > 0) text(frame, codeX, y, cutCells(source, 0, columns).text, code, rect);
      log.line(source);
    }
  }

  return {
    open: openFile,
    isOpen: () => open !== null,
    path: () => open?.path ?? null,
    key: () => false,
    top: () => true,
    draw,
  };
}
