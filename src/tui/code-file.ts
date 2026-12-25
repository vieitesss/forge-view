// The Repository view's open file: one file at the shown commit, read through fileContents and drawn
// as plain text with line numbers in the right pane.

import { text, truncate, type Frame, type Key, type Rect, type StyleInput } from "tui";

import type { Clock } from "../clock.ts";
import { fileContents, fileContentsNow } from "../file-contents.ts";
import { RateLimited, type FileContents, type GhTransport, type TreeEntry } from "../github/index.ts";
import type { Store } from "../store/index.ts";
import { TAB_MARK, TAB_WIDTH, cutCells, unitAt, type Cut } from "./cells.ts";
import { drawWord } from "./chrome.ts";
import type { PaneSink } from "./encode.ts";
import { pageOf } from "./page.ts";
import { keyScrollBody, type ScrollBody } from "./scroll-body.ts";
import type { RefreshPoller } from "./screen.ts";
import { keepWrap, wrapOf } from "./wrap.ts";

const LOADING = "loading…";
const NUMBER_COLUMNS = 4;
/** How much of a cut line a Debug comment keeps: enough to name it, never a whole huge line. */
const LOG_LINE_CAP = 1000;

export interface CodeFileDeps {
  store: Store;
  repo: string;
  poller: RefreshPoller;
  clock: Clock;
  redraw: () => void;
  githubTransport?: GhTransport;
}

type FileState =
  | { kind: "loading"; waiting: boolean }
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
  /** Starts a waiting read once the poller's back-off has cleared. */
  retry(): void;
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
  const scroll: ScrollBody = { top: 0, max: 0, page: 1, wrap: wrapOf(deps.store), left: 0, leftmost: 0 };
  const rememberWrap = (wrap: boolean): void => keepWrap(deps.store, wrap);

  const syncWrap = (): void => {
    const wrap = wrapOf(deps.store);
    if (wrap === scroll.wrap) return;
    scroll.wrap = wrap;
    scroll.left = 0;
  };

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

  async function startFetch(entry: TreeEntry): Promise<void> {
    if (reading || open === null) return;
    const mine = ++generation;
    reading = true;
    setState({ kind: "loading", waiting: false });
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

  function openFile(entry: TreeEntry, path: string, commit: string): void {
    if (open !== null && open.path === path && open.commit === commit) return;
    generation += 1;
    reading = false;
    open = { path, commit, entry, state: { kind: "loading", waiting: true } };
    scroll.top = 0;
    scroll.left = 0;
    scroll.leftmost = 0;
    scroll.max = 0;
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
    if (deps.poller.status().backedOffUntil === null) void startFetch(entry);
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
    const numberColumns = Math.max(NUMBER_COLUMNS, String(state.lines.length).length);
    const codeX = rect.x + numberColumns + 1;
    const columns = Math.max(0, rect.columns - numberColumns - 1);
    const muted = frame.theme.muted;
    const gutter = frame.styles.style(muted);
    const lines = state.lines;
    scroll.page = pageOf(rect.rows);
    scroll.max = Math.max(0, lines.length - rect.rows);
    if (scroll.top > scroll.max) scroll.top = scroll.max;
    const visible = Math.min(rect.rows, lines.length - scroll.top);
    for (let offset = 0; offset < visible; offset++) {
      const at = scroll.top + offset;
      const source = lines[at]!;
      const y = rect.y + offset;
      text(frame, rect.x, y, String(at + 1).padStart(numberColumns), gutter, rect);
      const cut = cutCells(source, 0, columns);
      if (columns > 0) drawPlainCode(frame, codeX, y, cut, muted, rect);
      const whole = source.length > LOG_LINE_CAP ? truncate(source, LOG_LINE_CAP) : source;
      log.line(cut.text, cut.text === source ? undefined : whole);
    }
    return { above: scroll.top, below: scroll.max - scroll.top };
  }

  return {
    open: openFile,
    isOpen: () => open !== null,
    path: () => open?.path ?? null,
    retry,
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
