// The Repository view's open file: one file at the shown commit, read through fileContents and drawn
// as plain text with line numbers in the right pane.

import { text, truncate, type Frame, type Key, type Rect, type StyleInput } from "tui";

import type { Clock } from "../clock.ts";
import { fileContents, fileContentsNow } from "../file-contents.ts";
import { RateLimited, type FileContents, type GhTransport, type TreeEntry } from "../github/index.ts";
import type { Store } from "../store/index.ts";
import { TAB_MARK, TAB_WIDTH, cellsWidth, cutCells, nextWrapRow, unitAt, type Cut } from "./cells.ts";
import { drawWord } from "./chrome.ts";
import type { PaneSink } from "./encode.ts";
import { pageOf } from "./page.ts";
import { keyScrollBody, type ScrollBody } from "./scroll-body.ts";
import type { RefreshPoller } from "./screen.ts";
import { keepWrap, wrapOf } from "./wrap.ts";

const LOADING = "loading…";
const EMPTY_FILE = "empty file";
const SUBMODULE = "submodule · no contents here";
const NOT_IN_THIS_COMMIT = "not in this commit";
const NOT_IN_SENT_TREE = "not in the part of the tree GitHub sent";
const NUMBER_COLUMNS = 4;
/** How much of a cut line a Debug comment keeps: enough to name it, never a whole huge line. */
const LOG_LINE_CAP = 1000;

interface TextLayout {
  lines: readonly string[];
  columns: number;
  wrap: boolean;
  total: number;
  starts: Int32Array | null;
  froms: Int32Array | null;
  wide: number;
}

/** The rows of `lines` at `columns`, wrapped or one row each: wrapped lines keep where each source
 * line and each row starts, so a pane can draw any window of a huge file without laying it out again. */
function buildLayout(lines: readonly string[], columns: number, wrap: boolean, wide: number): TextLayout {
  if (!wrap) return { lines, columns, wrap, total: lines.length, starts: null, froms: null, wide };
  const starts = new Int32Array(lines.length + 1);
  const froms: number[] = [];
  for (let index = 0; index < lines.length; index++) {
    starts[index] = froms.length;
    const line = lines[index]!;
    let from = 0;
    for (;;) {
      froms.push(from);
      const step = nextWrapRow(line, from, columns);
      if (step.done) break;
      from = step.next;
    }
  }
  starts[lines.length] = froms.length;
  return { lines, columns, wrap, total: froms.length, starts, froms: Int32Array.from(froms), wide: 0 };
}

/** The source line a wrapped row starts in, and that row's offset within the line. */
function lineAtRow(layout: TextLayout, row: number): { line: number; offset: number } {
  if (!layout.wrap || layout.starts === null) return { line: row, offset: 0 };
  let low = 0;
  let high = layout.lines.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (layout.starts[middle]! <= row) low = middle;
    else high = middle - 1;
  }
  return { line: low, offset: row - layout.starts[low]! };
}

/** The widest cells a line of `lines` takes, and the lines it was measured for. */
interface Widest {
  lines: readonly string[];
  width: number;
}

export interface CodeFileDeps {
  store: Store;
  repo: string;
  poller: RefreshPoller;
  clock: Clock;
  redraw: () => void;
  githubTransport?: GhTransport;
}

/** A size as the app says one: bytes under a thousand, then kB, MB and GB in thousands. */
function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1).replace(/\.0$/u, "")} kB`;
  if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toFixed(1).replace(/\.0$/u, "")} MB`;
  return `${(bytes / 1_000_000_000).toFixed(1).replace(/\.0$/u, "")} GB`;
}

type FileState =
  | { kind: "loading"; waiting: boolean }
  | { kind: "failed"; message: string }
  | { kind: "notice"; message: string }
  | { kind: "text"; lines: string[] };

interface OpenFile {
  path: string;
  /** The commit the drawn state belongs to. */
  commit: string;
  /** The commit the file is being followed at; differs from `commit` while old text stays drawn. */
  target: string;
  entry: TreeEntry;
  state: FileState;
}

export interface CodeFile {
  /** Opens `entry` at `commit`; opening the same file again leaves it alone, or retries a failed read. */
  open(entry: TreeEntry, path: string, commit: string): void;
  /** Whether a file is open. */
  isOpen(): boolean;
  /** Closes the open file; a read still on its way draws nothing. */
  close(): void;
  /** Moves the open file to its entry at `commit`; the same blob keeps its text and scroll. */
  follow(entry: TreeEntry, commit: string): void;
  /** Keeps the file's path open at `commit`, saying it is missing from that tree or the part sent. */
  missing(path: string, commit: string, truncated?: boolean): void;
  /** The open file's path, or null. */
  path(): string | null;
  /** The commit the open file belongs to, or null. */
  commit(): string | null;
  /** Whether the open entry is a submodule. */
  isSubmodule(): boolean;
  /** Starts a waiting read once the poller's back-off has cleared. */
  retry(): void;
  /** Rereads a failed open file, as Enter in Files or `R` asks. */
  reread(): void;
  /** Applies the file's keys; false when the key is not one of them. */
  key(input: Key): boolean;
  /** `gg`: the first row. */
  top(): true;
  /** Draws the body into `rect`, and says how many rows its scroll leaves above and below. */
  draw(frame: Frame, rect: Rect, log: PaneSink): { above: number; below: number };
}

/** A tab and the characters after it, as the Diff draws them: the tab mark and three spaces, cut
 * inside the tab as the pane's edge asks. */
function drawPlainCode(
  frame: Frame,
  x: number,
  y: number,
  slice: Cut,
  muted: StyleInput,
  clip: Rect,
): void {
  const { text: value } = slice;
  const width = slice.width;
  if (value === "" || width <= 0) return;
  const base = frame.styles.style({});
  const arrow = frame.styles.style(muted);
  let offset = 0;
  let remaining = width;
  let first = true;
  while (offset < value.length && remaining > 0) {
    const unit = unitAt(value, offset);
    if (unit.tab) {
      const head = first ? slice.skip : 0;
      let show = Math.min(TAB_WIDTH - head, remaining);
      if (show <= 0) break;
      if (head === 0) {
        text(frame, x, y, TAB_MARK, arrow, clip);
        x += 1;
        show -= 1;
        remaining -= 1;
      }
      if (show > 0) {
        text(frame, x, y, " ".repeat(show), base, clip);
        x += show;
        remaining -= show;
      }
    } else {
      if (unit.width > remaining) break;
      text(frame, x, y, value.slice(offset, unit.end), base, clip);
      x += unit.width;
      remaining -= unit.width;
    }
    offset = unit.end;
    first = false;
  }
}

export function createCodeFile(deps: CodeFileDeps): CodeFile {
  let open: OpenFile | null = null;
  let generation = 0;
  let reading = false;
  let layout: TextLayout | null = null;
  let widest: Widest | null = null;
  const scroll: ScrollBody = { top: 0, max: 0, page: 1, wrap: wrapOf(deps.store), left: 0, leftmost: 0 };
  const rememberWrap = (wrap: boolean): void => keepWrap(deps.store, wrap);

  const widestOf = (lines: readonly string[]): number => {
    if (widest !== null && widest.lines === lines) return widest.width;
    let width = 0;
    for (const line of lines) width = Math.max(width, cellsWidth(line));
    widest = { lines, width };
    return width;
  };

  /** The layout for the pane's width, keeping the source line at the top on screen when the width,
   * or whether rows wrap, changes. */
  const layoutOf = (lines: readonly string[], columns: number): TextLayout => {
    const wrap = scroll.wrap && columns > 0;
    const old = layout;
    if (old !== null && old.lines === lines && old.wrap === wrap && old.columns === columns) return old;
    let anchor: number | null = null;
    if (old !== null && old.lines === lines && old.total > 0) {
      const at = Math.max(0, Math.min(old.total - 1, scroll.top));
      anchor = old.wrap ? lineAtRow(old, at).line : at;
    }
    const next = buildLayout(lines, columns, wrap, wrap ? 0 : widestOf(lines));
    layout = next;
    if (anchor !== null) scroll.top = next.wrap && next.starts !== null ? next.starts[Math.min(anchor, lines.length - 1)]! : anchor;
    return next;
  };

  const syncWrap = (): void => {
    const wrap = wrapOf(deps.store);
    if (wrap === scroll.wrap) return;
    scroll.wrap = wrap;
    scroll.left = 0;
  };

  const setState = (state: FileState): void => {
    if (open === null) return;
    open.state = state;
    open.commit = open.target;
  };

  const apply = (contents: FileContents | null): void => {
    if (open === null) return;
    if (contents === null) return;
    if (contents.kind === "text") {
      if (open.entry.kind === "symlink") {
        setState({ kind: "notice", message: `symlink to ${contents.text.replace(/[\r\n]+$/u, "")}` });
        return;
      }
      if (contents.text === "") {
        setState({ kind: "notice", message: EMPTY_FILE });
        return;
      }
      let lines = contents.text.split(/\r?\n/);
      if (lines.length > 1 && lines[lines.length - 1] === "") lines = lines.slice(0, -1);
      setState({ kind: "text", lines });
      return;
    }
    if (contents.kind === "binary") {
      setState({ kind: "notice", message: `binary file · ${formatSize(contents.size)}` });
      return;
    }
    setState({ kind: "notice", message: `file too large to show · ${formatSize(contents.size)} · o opens it on GitHub` });
  };

  async function startFetch(entry: TreeEntry, keepText = false): Promise<void> {
    if (reading || open === null) return;
    const mine = ++generation;
    reading = true;
    if (!(keepText && open.state.kind === "text")) setState({ kind: "loading", waiting: false });
    try {
      const contents = await fileContents(deps.store, deps.repo, entry, deps.githubTransport, deps.clock);
      if (mine !== generation || open === null) return;
      apply(contents);
    } catch (failure) {
      if (mine !== generation || open === null) return;
      if (failure instanceof RateLimited) {
        deps.poller.backOff(failure);
        setState({ kind: "loading", waiting: true });
      } else {
        setState({ kind: "failed", message: failure instanceof Error ? failure.message : String(failure) });
      }
    } finally {
      if (mine === generation) {
        reading = false;
        deps.redraw();
      }
    }
  }

  function retry(): void {
    if (open === null || open.state.kind !== "loading" || !open.state.waiting) return;
    if (deps.poller.status().backedOffUntil !== null) return;
    void startFetch(open.entry);
  }

  function reread(): void {
    if (open === null || open.state.kind !== "failed") return;
    if (deps.poller.status().backedOffUntil !== null) return;
    void startFetch(open.entry);
  }

  function close(): void {
    if (open === null) return;
    generation += 1;
    reading = false;
    open = null;
    layout = null;
    widest = null;
  }

  /** Starts or applies the open entry's contents, from the cache, the back-off or GitHub. */
  function loadEntry(entry: TreeEntry, keepText = false): void {
    if (entry.kind === "submodule") {
      setState({ kind: "notice", message: SUBMODULE });
      return;
    }
    let now;
    try {
      now = fileContentsNow(deps.store, deps.repo, entry);
    } catch (failure) {
      setState({ kind: "failed", message: failure instanceof Error ? failure.message : String(failure) });
      return;
    }
    if (now.kind === "done") {
      apply(now.value);
      return;
    }
    if (deps.poller.status().backedOffUntil !== null) {
      setState({ kind: "loading", waiting: true });
      return;
    }
    void startFetch(entry, keepText);
  }

  function follow(entry: TreeEntry, commit: string): void {
    if (open === null) return;
    const oldTarget = open.target;
    const sameBlob =
      entry.kind === open.entry.kind && entry.sha === open.entry.sha && (entry.sha !== null || entry.kind === "submodule");
    if (sameBlob) {
      open.entry = entry;
      open.target = commit;
      // The drawn state can move to the new commit only when it already belongs to the followed blob.
      if (open.commit === oldTarget) open.commit = commit;
      return;
    }
    generation += 1;
    reading = false;
    open.entry = entry;
    open.target = commit;
    loadEntry(entry, true);
  }

  function missing(path: string, commit: string, truncated = false): void {
    if (open === null) return;
    generation += 1;
    reading = false;
    open = {
      path,
      commit,
      target: commit,
      entry: { path, kind: "file", sha: null, size: null },
      state: { kind: "notice", message: truncated ? NOT_IN_SENT_TREE : NOT_IN_THIS_COMMIT },
    };
    layout = null;
    widest = null;
  }

  function openFile(entry: TreeEntry, path: string, commit: string): void {
    if (open !== null && open.path === path && open.target === commit) {
      reread();
      return;
    }
    generation += 1;
    reading = false;
    open = { path, commit, target: commit, entry, state: { kind: "loading", waiting: true } };
    scroll.top = 0;
    scroll.left = 0;
    scroll.leftmost = 0;
    scroll.max = 0;
    layout = null;
    loadEntry(entry);
  }

  function draw(frame: Frame, rect: Rect, log: PaneSink): { above: number; below: number } {
    if (open === null || rect.rows <= 0 || rect.columns <= 0) return { above: 0, below: 0 };
    syncWrap();
    const state = open.state;
    if (state.kind === "loading") {
      drawWord(frame, rect, LOADING, log);
      return { above: 0, below: 0 };
    }
    if (state.kind === "failed") {
      drawWord(frame, rect, `could not load the file: ${state.message}`, log, "bad");
      return { above: 0, below: 0 };
    }
    if (state.kind === "notice") {
      drawWord(frame, rect, state.message, log);
      return { above: 0, below: 0 };
    }
    const numberColumns = Math.max(NUMBER_COLUMNS, String(state.lines.length).length);
    const codeX = rect.x + numberColumns + 1;
    const columns = Math.max(0, rect.columns - numberColumns - 1);
    const muted = frame.theme.muted;
    const gutter = frame.styles.style(muted);
    const lines = state.lines;
    const laid = layoutOf(lines, columns);
    scroll.leftmost = laid.wrap ? 0 : Math.max(0, laid.wide - columns);
    if (scroll.left > scroll.leftmost) scroll.left = scroll.leftmost;
    if (laid.wrap) scroll.left = 0;
    scroll.page = pageOf(rect.rows);
    scroll.max = Math.max(0, laid.total - rect.rows);
    if (scroll.top > scroll.max) scroll.top = scroll.max;
    const visible = Math.min(rect.rows, laid.total - scroll.top);
    const first = lineAtRow(laid, scroll.top);
    let lineIndex = first.line;
    let rowInLine = first.offset;
    for (let offset = 0; offset < visible; offset++) {
      const row = scroll.top + offset;
      const y = rect.y + offset;
      if (laid.wrap) {
        const source = lines[lineIndex]!;
        const from = laid.froms![row]!;
        const step = nextWrapRow(source, from, columns);
        if (rowInLine === 0) text(frame, rect.x, y, String(lineIndex + 1).padStart(numberColumns), gutter, rect);
        const cut = cutCells(step.text, 0, columns);
        drawPlainCode(frame, codeX, y, cut, muted, rect);
        const whole = step.text.length > LOG_LINE_CAP ? truncate(step.text, LOG_LINE_CAP) : step.text;
        log.line(cut.text, cut.text === step.text ? undefined : whole);
        if (lineIndex + 1 < lines.length && laid.starts![lineIndex + 1] === row + 1) {
          lineIndex += 1;
          rowInLine = 0;
        } else {
          rowInLine += 1;
        }
      } else {
        const source = lines[row]!;
        text(frame, rect.x, y, String(row + 1).padStart(numberColumns), gutter, rect);
        const cut = cutCells(source, scroll.left, columns);
        if (columns > 0) drawPlainCode(frame, codeX, y, cut, muted, rect);
        const whole = source.length > LOG_LINE_CAP ? truncate(source, LOG_LINE_CAP) : source;
        log.line(cut.text, cut.text === source ? undefined : whole);
      }
    }
    return { above: scroll.top, below: scroll.max - scroll.top };
  }

  return {
    open: openFile,
    isOpen: () => open !== null,
    close,
    follow,
    missing,
    path: () => open?.path ?? null,
    commit: () => open?.commit ?? null,
    isSubmodule: () => open?.entry.kind === "submodule",
    retry,
    reread,
    key: (input) => {
      if (open === null) return false;
      syncWrap();
      if (open.state.kind !== "text") return false;
      return keyScrollBody(scroll, input, rememberWrap);
    },
    top: () => {
      scroll.top = 0;
      return true;
    },
    draw,
  };
}
