// PROTOTYPE, throwaway (GitHub issue #82). The panes the three layouts place: the README or a file,
// the file tree, the history, today's PRs/Issues view, and a commit's stub Diff. They draw through the
// app's own modules in src/tui, so a layout reads as Forge View does; only the tree's rows and a file's
// numbered code are drawn here, because the app has neither outside its Diff.

import { drawLines, paint, text, truncate, widthOf, type Color, type Frame, type Key, type Line, type Rect, type StyleInput } from "tui";

import { highlight, whenHighlighted, type Token } from "../../src/highlight.ts";
import { ago } from "../../src/home.ts";
import type { Commit } from "../../src/github/index.ts";
import { ALL_CHANGES_KEY } from "../../src/tui/diff-scope.ts";
import { cutLeft, wrapCells } from "../../src/tui/cells.ts";
import { drawPane, drawPaneMarks, paneTitleWords, type TabTitle } from "../../src/tui/chrome.ts";
import { DIFF_HINTS, DIFF_SECTIONS, createDiffView, diffAnswer, drawDiff, truncateMiddle } from "../../src/tui/diff-view.ts";
import { createHistoryTab, drawHistory, historyToTop, keyHistory, refreshHistory, type HistoryTab } from "../../src/tui/history-tab.ts";
import { FOLD } from "../../src/tui/icons.ts";
import { clampListTop } from "../../src/tui/item-list.ts";
import { keyOverview, type OverviewScroll } from "../../src/tui/item-view.ts";
import { markdownLines } from "../../src/tui/markdown.ts";
import { movedTo, pageOf } from "../../src/tui/page.ts";
import { palette } from "../../src/tui/palette.ts";
import { everywhere, type Intent, type Screen, type ScreenDeps } from "../../src/tui/screen.ts";
import { keepWrap, wrapOf } from "../../src/tui/wrap.ts";
import { BRANCH, COMMITS, contentsOf, detailOf, HEAD, PATHS, REPO, URL } from "./data.ts";

/** A part of a layout: it draws in the rect the layout gives it, and answers keys while it has them. */
export interface Pane {
  draw(frame: Frame, rect: Rect, focused: boolean, title: string | TabTitle): void;
  key(input: Key, frame: Frame): boolean | Intent;
  /** What `gg` does here: the layout holds the `g`. */
  top(): void;
  hints: string;
}

const plainKey = (input: Key): boolean => !input.ctrl && !input.alt;
const said = (title: string | TabTitle): string => paneTitleWords(title);
const boxed = (frame: Frame, rect: Rect, focused: boolean, title: string | TabTitle): Rect =>
  drawPane(frame, rect, typeof title === "string" ? { title, focused } : { title: said(title), hint: title.number, focused });

/** `o` and `y` on a thing GitHub has a page for, as every screen answers them. */
export function linkKeys(input: Key, frame: Frame, url: string, deps: ScreenDeps): boolean | Intent {
  if (!plainKey(input) || !input.alone) return false;
  if (input.text === "o") {
    deps.open(url);
    return true;
  }
  if (input.text !== "y") return false;
  frame.copy(url);
  return { kind: "copied", url };
}

/** What stands for the data's age on every part of the default branch: `main @ abc1234`. */
export const cornerOf = (deps: ScreenDeps, fetchedAt: number): string =>
  `${BRANCH} @ ${HEAD.abbreviatedOid} · fetched ${ago(new Date(fetchedAt), deps.clock(), { seconds: true })}`;

// ---- The README, or one file ----

export interface FilePane extends Pane {
  show(path: string): void;
  path(): string;
}

/** One file as text the keys scroll: Markdown rendered as an Item's body is, code with its numbers. */
export function filePane(deps: ScreenDeps, first: string): FilePane {
  const scrolls = new Map<string, OverviewScroll>();
  const lay = markdownLines();
  let path = first;
  const scrollOf = (): OverviewScroll => {
    const known = scrolls.get(path) ?? { top: 0, max: 0, page: 5, wrap: true, left: 0, leftmost: 0 };
    scrolls.set(path, known);
    // One wrap choice for every body, as the Overview and the Preview share theirs.
    const wrap = wrapOf(deps.store);
    if (known.wrap !== wrap) known.left = 0;
    known.wrap = wrap;
    return known;
  };
  const ink = (token: Token): Color => (palette().scheme === "dark" ? token.dark : token.light) as Color;

  function code(frame: Frame, source: string, columns: number, scroll: OverviewScroll): Line[] {
    const { styles, theme } = frame;
    const lines = source.replace(/\n$/, "").split("\n");
    const tokens = highlight(path, "new", source.replace(/\n$/, ""));
    if (tokens === null) whenHighlighted(deps.redraw);
    const gutter = Math.max(3, String(lines.length).length);
    const room = Math.max(1, columns - gutter - 2);
    scroll.leftmost = scroll.wrap ? 0 : Math.max(0, ...lines.map((line) => widthOf(line) - room));
    const muted = styles.style(theme.muted);
    const spans = (at: number): Line => tokens?.[at]?.map((token) => ({ text: token.text, style: styles.style({ fg: ink(token) }) })) ?? [{ text: lines[at]!, style: 0 }];
    return lines.flatMap((line, at) => {
      const number = { text: `${String(at + 1).padStart(gutter)}  `, style: muted };
      if (!scroll.wrap) return [[number, ...cutLeft(spans(at), scroll.left)]];
      const rows = wrapCells(line, room);
      if (rows.length < 2) return [[number, ...spans(at)]];
      return rows.map((row, index): Line => [index === 0 ? number : { text: `${" ".repeat(gutter)}↳ `, style: muted }, ...cutSpans(spans(at), row.at, row.text.length)]);
    });
  }

  return {
    hints: "j k scroll · d u page · gg G ends · w wrap",
    show(next) {
      path = next;
    },
    path: () => path,
    top: () => void (scrollOf().top = 0),
    draw(frame, rect, focused, title) {
      const inner = boxed(frame, rect, focused, title);
      if (inner.columns < 4 || inner.rows < 1) return;
      const scroll = scrollOf();
      const contents = contentsOf(path);
      if (contents.kind === "refused") {
        scroll.max = 0;
        text(frame, inner.x, inner.y, contents.why, 0, inner);
        if (inner.rows > 1) text(frame, inner.x, inner.y + 1, "o opens it on GitHub", frame.styles.style(frame.theme.muted), inner);
        return;
      }
      let lines: Line[];
      if (path.endsWith(".md")) {
        const laid = lay(frame, contents.text, inner.columns, scroll.wrap);
        scroll.leftmost = Math.max(0, laid.wide - inner.columns);
        scroll.left = Math.min(scroll.left, scroll.leftmost);
        lines = laid.lines.map((row, at) => (laid.code[at] ? cutLeft(row, scroll.left) : row));
      } else lines = code(frame, contents.text, inner.columns, scroll);
      scroll.page = pageOf(inner.rows);
      scroll.max = Math.max(0, lines.length - inner.rows);
      scroll.top = Math.min(scroll.top, scroll.max);
      drawLines(frame, inner, lines, scroll.top);
      drawPaneMarks(frame, rect, { title: said(title), above: scroll.top, below: Math.max(0, lines.length - scroll.top - inner.rows) });
    },
    key(input, frame) {
      if (keyOverview(scrollOf(), input, (wrap) => keepWrap(deps.store, wrap))) return true;
      return linkKeys(input, frame, `${URL}/blob/${HEAD.oid}/${path}`, deps);
    },
  };
}

/** The spans that cover `length` characters of a line from `from` on. */
function cutSpans(spans: Line, from: number, length: number): Line {
  const out: Line = [];
  let at = 0;
  for (const span of spans) {
    const cut = span.text.slice(Math.max(0, from - at), Math.max(0, from + length - at));
    if (cut !== "") out.push({ text: cut, style: span.style });
    at += span.text.length;
  }
  return out;
}

// ---- The tree ----

interface Node {
  name: string;
  path: string;
  depth: number;
  folder: boolean;
}

/** The branch's paths as rows, folders first, a folder that holds one folder alone folded into it. */
export function treeRows(closed: ReadonlySet<string>, under = "", depth = 0): Node[] {
  const here = PATHS.filter((path) => path.startsWith(under)).map((path) => path.slice(under.length));
  const folders = [...new Set(here.filter((path) => path.includes("/")).map((path) => path.split("/")[0]!))].sort();
  const files = here.filter((path) => !path.includes("/")).sort();
  const rows: Node[] = [];
  for (const folder of folders) {
    let name = folder;
    for (;;) {
      const inside = PATHS.filter((path) => path.startsWith(`${under}${name}/`)).map((path) => path.slice(under.length + name.length + 1));
      const next = inside[0]?.split("/")[0];
      if (next === undefined || !inside.every((path) => path.startsWith(`${next}/`))) break;
      name = `${name}/${next}`;
    }
    const path = under + name;
    rows.push({ name, path, depth, folder: true });
    if (!closed.has(path)) rows.push(...treeRows(closed, `${path}/`, depth + 1));
  }
  return [...rows, ...files.map((name): Node => ({ name, path: under + name, depth, folder: false }))];
}

/** The folders the tree starts with closed: every one, as GitHub's page shows only the root. */
export const allFolders = (): Set<string> => new Set(treeRows(new Set()).filter((row) => row.folder).map((row) => row.path));

/** One row of a tree, drawn as the Diff's file tree draws its own, without the counts. */
export function drawNode(frame: Frame, box: Rect, y: number, node: Node, closed: boolean, band: Color | null, bold: boolean): void {
  if (band !== null) paint(frame, { x: box.x, y, columns: box.columns, rows: 1 }, frame.styles.style({ bg: band }));
  const style = frame.styles.style({ bold, ...(band === null ? {} : { bg: band }) });
  const x = box.x + node.depth * 2;
  const room = Math.max(0, box.x + box.columns - x - 2);
  const words = node.folder ? `${closed ? FOLD.closed : FOLD.open} ${truncateMiddle(node.name, room - 1)}/` : `  ${truncateMiddle(node.name, room)}`;
  text(frame, x, y, words, style, box);
}

export interface TreePane extends Pane {
  /** Puts the keys on a path, opening the folders over it. */
  reveal(path: string): void;
}

/** The branch's file tree. `open` is what `enter` and `l` do on a file. With `opened`, the faint band is
 * on the file another pane shows, or the closed folder over it, and not on the keys' last row. */
export function treePane(deps: ScreenDeps, open: (path: string) => boolean | Intent, opened?: () => string | null): TreePane {
  const closed = allFolders();
  let cursor = 0;
  let top = 0;
  let page = 5;
  const at = (path: string): number => treeRows(closed).findIndex((row) => row.path === path);
  return {
    hints: "j k move · enter open · space fold · h l fold/unfold",
    top: () => void (cursor = 0),
    reveal(path) {
      for (const folder of [...closed]) if (path.startsWith(`${folder}/`)) closed.delete(folder);
      cursor = Math.max(0, at(path));
    },
    draw(frame, rect, focused, title) {
      const inner = boxed(frame, rect, focused, title);
      if (inner.columns < 4 || inner.rows < 1) return;
      const rows = treeRows(closed);
      page = pageOf(inner.rows);
      top = clampListTop({ top, rows: inner.rows, total: rows.length }, cursor, 1);
      const shown = opened?.() ?? null;
      const marked = opened === undefined ? cursor : rows.findIndex((row) => row.path === shown || (row.folder && closed.has(row.path) && shown?.startsWith(`${row.path}/`)));
      rows.slice(top, top + inner.rows).forEach((row, index) => {
        const here = focused && top + index === cursor;
        const band = here ? palette().focusBg : top + index === marked && (opened !== undefined || !focused) ? palette().markBg : null;
        drawNode(frame, inner, inner.y + index, row, closed.has(row.path), band, here);
      });
      drawPaneMarks(frame, rect, { title: said(title), above: top, below: Math.max(0, rows.length - top - inner.rows) });
    },
    key(input, frame) {
      const rows = treeRows(closed);
      const moved = movedTo(cursor, page, input, rows.length - 1);
      if (moved !== null) {
        cursor = moved === "last" ? rows.length - 1 : moved;
        return true;
      }
      const row = rows[cursor];
      if (row === undefined) return false;
      const plain = plainKey(input);
      if (plain && input.text === " ") {
        if (row.folder && !closed.delete(row.path)) closed.add(row.path);
        return true;
      }
      if (input.name === "enter" || (plain && input.text === "l")) {
        if (!row.folder) return open(row.path);
        // `enter` does nothing on a folder in the Diff's tree. Here it unfolds: a tree that starts
        // folded, as GitHub's does, reads as broken when `enter` on its first row does nothing.
        closed.delete(row.path);
        return true;
      }
      if (plain && input.text === "h") {
        if (row.folder && !closed.has(row.path)) closed.add(row.path);
        else {
          const above = rows.filter((each) => each.folder && row.path.startsWith(`${each.path}/`)).at(-1);
          if (above !== undefined) cursor = rows.indexOf(above);
        }
        return true;
      }
      return linkKeys(input, frame, `${URL}/${row.folder ? "tree" : "blob"}/${HEAD.oid}/${row.path}`, deps);
    },
  };
}

// ---- The history ----

const SOURCE = { commits: [...COMMITS], comments: [], reviews: [], reviewThreads: [] };

export interface HistoryPane extends Pane {
  /** Puts the keys on the nth commit. */
  focusOn(index: number): void;
  /** Bands the commit another pane shows, or none: the same faint band the Item page gives it. */
  mark(commit: Commit | null): void;
}

/** The default branch's commits, drawn by the Item page's own History. */
export function historyPane(deps: ScreenDeps, open?: (commit: Commit) => boolean | Intent): HistoryPane {
  const tab: HistoryTab = refreshHistory({ ...createHistoryTab(), activeKey: ALL_CHANGES_KEY }, SOURCE, false);
  const lay = markdownLines();
  return {
    hints: "j k move · enter diff · d u page · gg G ends",
    top: () => historyToTop(tab),
    focusOn(index) {
      tab.cursor = index;
      tab.cursorKey = `commit:${COMMITS[index]!.oid}`;
    },
    mark: (commit) => void (tab.activeKey = commit === null ? ALL_CHANGES_KEY : `commit:${commit.oid}`),
    draw(frame, rect, focused, title) {
      const inner = boxed(frame, rect, focused, title);
      drawPaneMarks(frame, rect, { title: said(title), ...drawHistory(tab, frame, inner, focused, deps.clock(), lay) });
    },
    key(input, frame) {
      const answer = keyHistory(tab, input, SOURCE);
      if (typeof answer === "boolean") return answer;
      if (answer.kind === "scope" && answer.scope.kind === "commit") return open ? open(answer.scope.commit) : { kind: "push", screen: commitScreen(deps, answer.scope.commit) };
      return answer.kind === "open" || answer.kind === "copied" ? linkKeys(input, frame, answer.url, deps) : true;
    },
  };
}

// ---- A commit's Diff, a stub ----

/** One commit's Diff as a Screen of its own: the app's real Diff, over fake files. */
function commitScreen(deps: ScreenDeps, commit: Commit): Screen {
  const view = createDiffView({ kind: "commit", commit }, detailOf(commit).files, { repo: REPO, commit: commit.oid });
  let halfG = false;
  return {
    breadcrumb: () => [commit.abbreviatedOid],
    draw(frame, body) {
      const row: Rect = { ...body, rows: 1 };
      const meta = `${commit.author} · ${ago(commit.committedDate, deps.clock())}`;
      text(frame, body.x, body.y, truncate(commit.headline, Math.max(0, body.columns - widthOf(meta) - 2)), frame.styles.style({ bold: true }), row);
      text(frame, body.x + body.columns - widthOf(meta), body.y, meta, frame.styles.style(frame.theme.muted), row);
      drawDiff(frame, { ...body, y: body.y + 1, rows: body.rows - 1 }, view, frame.theme, deps.clock(), { number: commit.abbreviatedOid, words: "Diff" });
      return "stub Diff";
    },
    key(input, frame) {
      const g = plainKey(input) && input.text === "g";
      if (g && halfG) (view.focus === "tree" ? view.tree : view.diff).cursor = 0;
      halfG = g && !halfG;
      if (g) return true;
      return diffAnswer(view, input, frame, {
        clock: deps.clock,
        notice: (notice) => deps.emitNotice?.(notice),
        answer: (answer, on) => (typeof answer === "object" && (answer.kind === "open" || answer.kind === "copied") ? linkKeys(input, on, answer.url, deps) : answer !== false),
      });
    },
    hints: () => DIFF_HINTS,
    encode: () => ({ stack: { s: "commit" }, panes: [] }),
    helpTitle: () => "Keys on a commit's Diff",
    help: () => [{ name: "Everywhere", entries: everywhere("move", "first / last line") }, ...DIFF_SECTIONS],
  };
}

/** One row for one thing in Overview's sidebar: a glyph, the words, and an age at the right edge. */
export function drawCommitRow(frame: Frame, box: Rect, y: number, commit: Commit, focused: boolean, now: number, glyph: string): void {
  const { styles, theme } = frame;
  const tone = (input: StyleInput): number => styles.style(focused ? { ...input, bg: palette().focusBg } : input);
  if (focused) paint(frame, { x: box.x, y, columns: box.columns, rows: 1 }, tone({}));
  const age = ago(commit.committedDate, now);
  const right = box.x + box.columns - widthOf(age);
  text(frame, box.x + 2, y, glyph, tone(theme.muted), box);
  text(frame, box.x + 4, y, truncate(commit.headline, Math.max(0, right - box.x - 5)), tone({ bold: focused }), box);
  text(frame, right, y, age, tone(theme.muted), box);
}
