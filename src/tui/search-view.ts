// Search in the terminal: the query row, the results grouped the way the picker groups them, and
// what every key does to them. src/search.ts decides what matches; this module draws that and
// turns the row under the cursor into the intent the screen performs.

import { clusterAt, clusterEnd, clusterWidth, createTextEditing, text, truncate, widthOf, wrap, type Frame, type Key, type Rect, type StyleInput } from "tui";

import { ago } from "../home.ts";
import { itemMark } from "../marks.ts";
import { repoShort } from "../repo-id.ts";
import type { CloneRef, RepoCounts, SearchGroups, SearchHit, SearchItem, UntrackedRef } from "../search.ts";
import { borderRoom, drawFloatingBox, drawRule } from "./chrome.ts";
import { feedChord } from "./chord.ts";
import { markCodes, type PaneRow, type PaneSink } from "./encode.ts";
import { NF, drawn, flagSlots, type Drawn } from "./icons.ts";
import { holds, wheelTicks, type Mouse } from "./mouse.ts";
import { movedTo } from "./page.ts";
import { palette } from "./palette.ts";

/** A PR's three flags — review, checks, Copilot — in their fixed slots, each one cell wide with a
 * gap after it, between the labels and the titles. */
const FLAG_SLOTS = 3;
const SLOT_WIDTH = 2;

/** The open row's mark: an Item Forge View does not hold, so its state is unknown. */
const OPEN_MARK: Drawn = { glyph: NF.dot, tone: "muted", word: "not held" };

/** The groups' headings, in the order the picker shows them, with the rows each one holds. */
const GROUP_LABELS: ReadonlyArray<readonly [string, (groups: SearchGroups) => SearchHit[]]> = [
  ["Pull requests", (groups) => groups.pullRequests],
  ["Issues", (groups) => groups.issues],
  ["Tracked Repositories", (groups) => groups.repositories],
  ["Local branches", (groups) => groups.localBranches],
];

/** The shell line's edits, which the query answers to: arrows, Home/End, a word at a time, and the
 * ctrl and alt bindings `tui` names (see `docs/tui-keymap.md`). */
const { edit: editText } = createTextEditing();

/** What one edit of the query leaves: its value, where the caret sits in it, and why it changed. */
type Edit = NonNullable<ReturnType<typeof editText>>;

/** What the keys are on: the query row, or the results under it. */
export type SearchFocus = "query" | "results";

/** Everything the overlay keeps between frames. */
export interface SearchState {
  query: string;
  /** Where the next letter goes in the query: an index between two characters, as `tui` counts it. */
  caret: number;
  /** The row the keys are on, an index into `searchRows(groups)`; null from a key that starts the
   * results again until the next draw finds where they start. `cursorOf` reads it. */
  cursor: number | null;
  /** Whether the results start below the past queries: from a key that put one in the query row, so
   * the next `enter` opens a result, until the next edit of the query. */
  skipPast: boolean;
  focus: SearchFocus;
  /** The first result line on screen, which `draw` moves to keep the cursor's row in the box. */
  top: number;
  /** A held `g` waiting for its second, which `key` forgets on any other keystroke: the chord's
   * half-typed `g`, kept here because this state is immutable (chord.ts holds the rule). */
  halfG: boolean;
  /** How many rows `d` and `u` move through: half of the results, which `draw` counts. */
  page: number;
  /** The `ctrl-r` walk through past queries, until an edit of the query ends it. */
  recall: Recall | null;
}

/** A walk through past queries: what stood in the query row when it started, the queries it goes
 * through, latest first, and which of them is in the row now. */
interface Recall {
  typed: { query: string; caret: number };
  past: readonly string[];
  at: number;
}

/** Search with nothing typed and nothing focused: the state Search opens on. */
export const EMPTY_SEARCH: SearchState = { query: "", caret: 0, cursor: null, skipPast: false, focus: "query", top: 0, halfG: false, page: 1, recall: null };

/** One row: a past query, a hit Search found, the offer to track a repository, or the clone a path query
 * names. The offer and the clone are the row-only states Search itself returns apart from its hits. */
export type SearchRow =
  | { kind: "past"; query: string }
  | SearchHit
  | { kind: "untracked"; ref: UntrackedRef }
  | { kind: "clone"; clone: CloneRef };

/** What a row names: its repository, and the Item's number when it names an Item. */
export interface SearchRef {
  repo: string;
  number: number | null;
}

/** What a key asks the screen to do, which Search itself cannot: it holds no store and no browser. */
export type SearchIntent =
  | { open: { repo: string; number: number } }
  | { openRepo: string }
  | { openLocal: { repo: string; branch: string } }
  | { track: string }
  | { trackClone: string }
  | { trackedClone: string }
  | { pin: SearchRef }
  | { untrack: string }
  | { untrackClone: string }
  | { browse: SearchRef }
  | { copy: SearchRef }
  | { recall: true }
  | { close: true };

/** What a key leaves behind: the state it hands the screen, whether the overlay used the key at all,
 * and what it asks the screen to do. */
export interface SearchKeyAnswer {
  state: SearchState;
  /** Whether the overlay used the key: one it leaves alone is the app's to answer. */
  handled: boolean;
  intent: SearchIntent | null;
}

/** A blank line between groups, a heading, or a row with the cursor's index into the rows. */
type SearchLine =
  | { kind: "blank" }
  | { kind: "heading"; label: string; count: number }
  | { kind: "row"; row: SearchRow; index: number };

/** What the overlay draws, top to bottom: the past queries, the open row, then every group that has
 * rows. */
function searchLines(groups: SearchGroups): SearchLine[] {
  const lines: SearchLine[] = [];
  // The offer to track a repository stands alone: it is the only row the query has. A path query's
  // clone row stands alone the same way.
  if (groups.clone) return [{ kind: "row", row: { kind: "clone", clone: groups.clone }, index: 0 }];
  if (groups.untracked) return [{ kind: "row", row: { kind: "untracked", ref: groups.untracked }, index: 0 }];
  let index = 0;
  // A blank line between blocks, so every heading opens its own.
  const gap = (): void => {
    if (lines.length) lines.push({ kind: "blank" });
  };
  const group = (label: string, rows: readonly SearchRow[]): void => {
    if (!rows.length) return;
    gap();
    lines.push({ kind: "heading", label, count: rows.length });
    for (const row of rows) lines.push({ kind: "row", row, index: index++ });
  };
  group("Past queries", groups.past.map((query) => ({ kind: "past", query })));
  if (groups.open) {
    gap();
    lines.push({ kind: "row", row: groups.open, index: index++ });
  }
  for (const [label, hitsOf] of GROUP_LABELS) group(label, hitsOf(groups));
  return lines;
}

/** The rows the cursor moves through, in the order they are drawn. */
export function searchRows(groups: SearchGroups): SearchRow[] {
  return searchLines(groups).flatMap((line) => (line.kind === "row" ? [line.row] : []));
}

/** The row the keys are on: the one a key moved to, else the first row, which is a past query when
 * any shows. Past a recalled query it is the first result, or the first row when there is none. */
function cursorOf(state: SearchState, rows: readonly SearchRow[]): number {
  const first = state.skipPast ? rows.findIndex((row) => row.kind !== "past") : 0;
  return Math.max(0, Math.min(state.cursor ?? first, rows.length - 1));
}

/** How many lines the groups take in the box, headings and the blank line between groups included:
 * what the box sizes itself to, so a box with the room draws every row. */
export function searchLineCount(groups: SearchGroups): number {
  return searchLines(groups).length;
}

/** What a row names, for the keys that act on it. */
const refOf = (row: Exclude<SearchRow, { kind: "clone" | "past" }>): SearchRef => {
  if (row.kind === "untracked") return { repo: row.ref.repo, number: row.ref.number };
  if (row.kind === "repo" || row.kind === "local") return { repo: row.repo, number: null };
  return { repo: row.repo, number: row.number };
};

/** Whether a row is an Item's: a PR or an Issue. */
const isItemHit = (row: SearchRow): row is SearchItem => row.kind === "pr" || row.kind === "issue";

/** The Mark codes a result row draws, read off the hit's own state and flags: a PR without flags in
 * the index has no review, checks or Copilot marks to write, as its row draws none. */
const codesOf = (hit: SearchItem): string =>
  markCodes({
    item: hit,
    pr:
      hit.kind === "pr" && hit.flags
        ? { isDraft: hit.isDraft, checks: hit.flags.checks, reviewDecision: hit.flags.reviewDecision, copilot: hit.flags.copilot }
        : null,
  });

/** The row's label: an Item's short repository and number, a repository's name, or a Local branch's
 * branch name. */
const labelOf = (row: SearchRow): string => {
  if (row.kind === "past") return row.query;
  if (row.kind === "untracked") return row.ref.repo;
  if (row.kind === "clone") return row.clone.tracked ? `Tracked clone ${row.clone.path}` : `Track this clone ${row.clone.path}`;
  if (row.kind === "repo") return row.repo;
  if (row.kind === "local") return row.branch;
  return `${repoShort(row.repo)}#${row.number}`;
};

/** What a Tracked Repository row says on its right: its open work, counted. */
const summaryOf = ({ openPRs, openIssues }: RepoCounts): string =>
  `${openPRs} open ${openPRs === 1 ? "PR" : "PRs"} · ${openIssues} open ${openIssues === 1 ? "issue" : "issues"}`;

/** What a row says on its right: an Item's age, or a repository's open work. */
const rightOf = (row: SearchRow, now: number): string => {
  if (row.kind === "repo") return row.counts ? summaryOf(row.counts) : "";
  if (!isItemHit(row)) return "";
  return row.updatedAt ? ago(row.updatedAt, now) : "";
};

/** What `enter` does on each row, in words for the footer. */
function enterWords(row: SearchRow): string {
  if (row.kind === "past") return "enter put it in the query";
  if (row.kind === "untracked") return `enter track ${row.ref.repo} and open its repo view`;
  if (row.kind === "clone") return row.clone.tracked ? `enter say it is tracked` : `enter track clone ${row.clone.path}`;
  if (row.kind === "repo") return `enter open ${row.repo}`;
  if (row.kind === "local") return `enter open ${row.repo} ${row.branch}`;
  return `enter open ${repoShort(row.repo)}#${row.number}`;
}

/** The sentence along the bottom of the screen: what typing does, and what `enter` does here. */
export function footer(state: SearchState, groups: SearchGroups): string {
  const rows = searchRows(groups);
  const parts = ["Search: type to filter"];
  if (rows.length > 1) parts.push("ctrl-n/ctrl-p move · ctrl-t/ctrl-g ends");
  const row = rows[cursorOf(state, rows)];
  if (row) parts.push(enterWords(row));
  parts.push(state.focus === "results" ? "tab focus query" : "tab focus results");
  parts.push("esc close");
  return parts.join(" · ");
}

/** The rows the box spends above its list: its two borders, the query row and the rule under them. */
const ROWS_ABOVE_LIST = 4;

/** The lines the box's list shows. `draw` reads it once for the scroll and for the draw, so the two
 * cannot disagree when the box's layout changes. */
const listRows = (box: Rect): number => Math.max(0, box.rows - ROWS_ABOVE_LIST);

/** Where the results start: scrolled so the cursor's row stays in the box, and never past what the
 * box can show. The box reads it to say how many lines lie past it on either side. */
function settleResults(state: SearchState, cursor: number, lines: readonly SearchLine[], area: number): void {
  // Half of what shows is one `d` or `u`, at least one row.
  state.page = Math.max(1, Math.floor(area / 2));
  if (!lines.length) {
    state.top = 0;
    return;
  }
  const at = lines.findIndex((line) => line.kind === "row" && line.index === cursor);
  if (at >= 0) {
    // A group's heading belongs to its first row: scrolling to that row scrolls to the heading, so a
    // heading never goes off screen while the cursor is on the first row under it.
    const start = lines[at - 1]?.kind === "heading" ? at - 1 : at;
    if (start < state.top) state.top = start;
    if (at >= state.top + area) state.top = at - area + 1;
  }
  state.top = Math.max(0, Math.min(state.top, Math.max(0, lines.length - area)));
}

/** What a row is, apart from where it stands: a click finds it again by this. */
const idOf = (row: SearchRow): string => JSON.stringify([row.kind, labelOf(row), "repo" in row ? row.repo : ""]);

/** Where a draw put what the mouse reaches. */
export interface SearchDrawn {
  box: Rect;
  /** The screen row the query is typed on. */
  queryY: number;
  /** The lines under the query's rule, headings and blank lines included. */
  list: Rect;
  /** The result on each screen row that has one, by what it is. */
  rows: ReadonlyMap<number, string>;
}

/** What a mouse report leaves behind: the state, and for a click on a result, which row it is and
 * what every row is, so a second click answers only while both still hold. */
export interface SearchMouseAnswer {
  state: SearchState;
  row: string | null;
}

/** What one report does over what the last draw put up: the wheel over the results moves the cursor
 * a row, and a left press puts the keys on the query's row or on a result. Null for a report that
 * does nothing. */
export function mouse(state: SearchState, report: Mouse, drawn: SearchDrawn, groups: SearchGroups): SearchMouseAnswer | null {
  const rows = searchRows(groups);
  const ticks = wheelTicks(report);
  // Either one on the box forgets a half `g`, also where it does nothing else.
  if ((ticks !== 0 || (report.action === "press" && report.button === "left")) && holds(drawn.box, report, 1)) state.halfG = false;
  if (ticks !== 0) {
    if (!holds(drawn.list, report, 0)) return null;
    const cursor = Math.max(0, Math.min(rows.length - 1, cursorOf(state, rows) + ticks));
    return { state: { ...state, cursor }, row: null };
  }
  if (report.action !== "press" || report.button !== "left" || !holds(drawn.box, report, 1)) return null;
  if (report.y === drawn.queryY) return { state: { ...state, focus: "query" }, row: null };
  const clicked = drawn.rows.get(report.y);
  const all = rows.map(idOf);
  const index = clicked === undefined ? -1 : all.indexOf(clicked);
  if (index === -1) return null;
  return { state: { ...state, focus: "results", cursor: index }, row: JSON.stringify([index, all]) };
}

/** Draws the overlay inside `rect`, over the body `over` the screen it stands on drew: its box, the
 * query row, and what the query found. */
export function draw(frame: Frame, rect: Rect, over: Rect, state: SearchState, groups: SearchGroups, now: number, log?: PaneSink): SearchDrawn | null {
  const { styles, theme } = frame;
  const muted = styles.style(theme.muted);

  const rows = searchRows(groups);
  const cursor = cursorOf(state, rows);
  state.cursor = cursor;
  const lines = searchLines(groups);
  const area = listRows(rect);
  settleResults(state, cursor, lines, area);

  // The box's own title sits on the left of its top border, and the count on the right of it.
  const note = groups.clone
    ? groups.clone.tracked
      ? "tracked"
      : "not tracked"
    : groups.untracked
      ? "not tracked"
      : state.query.trim() === ""
        ? ""
        : `${rows.length - groups.past.length} results`;
  const title = truncate("Search", borderRoom(rect, note).title);
  log?.open("query", rect, { bd: "s", ...(title ? { t: title } : {}), in: [0, 0, 0, 2] });
  const inner = drawFloatingBox(frame, rect, {
    title,
    note,
    // The offer to track is not a list: it has nothing past it to scroll to.
    ...(groups.untracked || groups.clone ? {} : { above: state.top, below: Math.max(0, lines.length - state.top - area) }),
  }, over);
  if (inner.columns < 12 || inner.rows < 3) return null;

  // The query row: the prompt, what is typed, and the caret where it stands.
  text(frame, inner.x + 2, inner.y, "/", styles.style({ bold: true }), inner);
  // The query scrolls sideways so the caret is never the part the row cuts off; the results keep the
  // row still.
  const room = Math.max(0, inner.columns - 6);
  const caret = Math.max(0, Math.min(state.caret, state.query.length));
  const start = state.focus === "query" ? firstShown(state.query, caret, room) : 0;
  const queryX = inner.x + 4;
  const shownQuery = truncate(state.query.slice(start), room);
  text(frame, queryX, inner.y, shownQuery, styles.style({}), inner);
  log?.line(shownQuery, shownQuery === state.query ? undefined : state.query);
  if (state.focus === "query") {
    // The caret is drawn where it stands: the character under it, in inverse video, keeps its own
    // cells — both of them, for a wide one — and past the query's end the block stands in the cell
    // the next letter goes in.
    const caretX = queryX + widthOf(state.query.slice(start, caret));
    if (caret < state.query.length) {
      const end = clusterEnd(clusterAt(state.query, caret));
      text(frame, caretX, inner.y, state.query.slice(caret, end), styles.style({ inverse: true }), inner);
    } else {
      text(frame, caretX, inner.y, "▉", muted, inner);
    }
  }
  drawRule(frame, { x: inner.x, y: inner.y + 1, columns: inner.columns, rows: 1 });

  // The results pane is the box's inner area below the query and its rule; the query field keeps the
  // floating box itself, border and title included.
  const resultsBox: Rect = { x: inner.x, y: inner.y + 2, columns: inner.columns, rows: area };
  log?.open("results", resultsBox, { in: [0, 0, 0, 2] });
  const focusedAt = lines.findIndex((line) => line.kind === "row" && line.index === cursor);
  log?.at({ cur: focusedAt < 0 ? 0 : focusedAt, sc: state.top });

  const at = new Map<number, string>();
  if (groups.clone) drawClone(frame, inner, groups.clone, at, log);
  else if (groups.untracked) drawUntracked(frame, inner, groups.untracked, at, log);
  else drawResults(frame, inner, state, cursor, lines, area, now, at, log);
  return { box: rect, queryY: inner.y, list: resultsBox, rows: at };
}

/** A line right-aligned against the box's right edge. */
function right(frame: Frame, box: Rect, y: number, words: string, style: number): void {
  if (!words) return;
  text(frame, Math.max(box.x, box.x + box.columns - widthOf(words)), y, truncate(words, box.columns), style, box);
}

/** The groups, from `state.top` down, in the `area` lines the scroll settled them for. */
function drawResults(
  frame: Frame,
  inner: Rect,
  state: SearchState,
  cursor: number,
  lines: readonly SearchLine[],
  area: number,
  now: number,
  at: Map<number, string>,
  log?: PaneSink,
): void {
  const { styles, theme } = frame;
  const { tone, focusBg } = palette();
  const muted = styles.style(theme.muted);

  // A query that found nothing says so where the rows would be, holding the query as it was typed.
  if (!lines.length) {
    // Nothing typed is no failure to match: the box asks for a query, in the words these rows hold.
    const words = state.query.trim() === "" ? "type to search" : `nothing matches "${state.query}"`;
    const shownWords = truncate(words, inner.columns - 2);
    if (area > 0) {
      text(frame, inner.x + 2, inner.y + 2, shownWords, muted, inner);
      log?.line(shownWords, shownWords === words ? undefined : words);
    }
    return;
  }

  // One column for every Item's label and one for the rows' right-hand words, so titles line up.
  // A repository's name is longer and has no title beside it: it runs into the title's columns.
  const shown = lines.filter((line): line is Extract<SearchLine, { kind: "row" }> => line.kind === "row");
  // A past query is the whole row, so it widens no column either.
  const columned = shown.filter((line) => line.row.kind !== "repo" && line.row.kind !== "past");
  const labelWidth = Math.max(0, ...columned.map((line) => widthOf(labelOf(line.row))));
  const rightWidth = Math.max(0, ...shown.map((line) => widthOf(rightOf(line.row, now))));
  const labelX = inner.x + 4;
  const endX = inner.x + inner.columns - rightWidth - 2;
  const flagsX = labelX + labelWidth + 2;
  // The three slots under the flags, and a gap, sit between the labels and the titles.
  const titleX = flagsX + FLAG_SLOTS * SLOT_WIDTH + 2;

  for (let i = state.top; i < Math.min(lines.length, state.top + area); i++) {
    const y = inner.y + 2 + i - state.top;
    const line = lines[i]!;
    // A blank line between groups: it holds the row under it apart, and draws nothing.
    if (line.kind === "blank") {
      log?.line("");
      continue;
    }
    if (line.kind === "heading") {
      const shownLabel = truncate(line.label, inner.columns - 2);
      text(frame, inner.x + 2, y, shownLabel, styles.style({ ...theme.heading }), inner);
      right(frame, inner, y, String(line.count), muted);
      log?.line(["h", shownLabel, line.count], shownLabel === line.label ? undefined : line.label);
      continue;
    }
    const { row, index } = line;
    at.set(y, idOf(row));
    const focused = index === cursor;
    // Every style takes the focus background, so the band runs unbroken under the row.
    const paint = (input: StyleInput): number => styles.style(focused ? { ...input, bg: focusBg } : input);
    if (focused) text(frame, inner.x, y, " ".repeat(inner.columns), paint({}), inner);

    if (row.kind === "untracked" || row.kind === "clone") continue;
    if (row.kind === "past") {
      const shownQuery = truncate(row.query, Math.max(0, inner.x + inner.columns - 2 - labelX));
      text(frame, labelX, y, shownQuery, paint({ bold: focused }), inner);
      log?.line(["past", shownQuery], shownQuery === row.query ? undefined : row.query);
      continue;
    }
    // The row's mark: an Item's own state, the open row's own, or the repository's octicon.
    const mark = row.kind === "open" ? OPEN_MARK : isItemHit(row) ? drawn(itemMark(row)) : null;
    if (row.kind === "repo") text(frame, inner.x + 2, y, NF.repo, paint({}), inner);
    else if (mark) text(frame, inner.x + 2, y, mark.glyph, paint({ fg: tone[mark.tone] }), inner);
    const fullLabel = labelOf(row);
    const labelWidthHere = row.kind === "repo" ? Math.max(0, endX - labelX) : labelWidth;
    const shownLabel = truncate(fullLabel, labelWidthHere);
    const labelEnd = text(frame, labelX, y, shownLabel, paint(theme.muted), inner);
    // A PR's flags in their three slots, which every row keeps: blank where it has none.
    if (row.kind === "pr" && row.flags) {
      let slot = flagsX;
      for (const flag of flagSlots({ isDraft: row.isDraft, ...row.flags })) {
        if (flag) text(frame, slot, y, flag.glyph, paint({ fg: tone[flag.tone] }), inner);
        slot += SLOT_WIDTH;
      }
    }
    const fullTitle =
      row.kind === "repo"
        ? null
        : row.kind === "local"
          ? row.repo
          : row.kind === "open"
            ? `Open ${row.repo}#${row.number}`
            : row.title || null;
    const shownTitle = fullTitle === null ? null : truncate(fullTitle, Math.max(0, endX - Math.max(titleX, labelEnd + 2)));
    if (shownTitle !== null) {
      const titleAt = Math.max(titleX, labelEnd + 2);
      text(frame, titleAt, y, shownTitle, paint({ bold: focused }), inner);
    }
    const rightWords = rightOf(row, now);
    right(frame, inner, y, rightWords, paint(theme.muted));
    const shownRight = truncate(rightWords, inner.columns);
    const rowData: PaneRow =
      row.kind === "repo"
        ? ["repo", row.repo, ...(row.counts ? [row.counts.openPRs, row.counts.openIssues] : [])]
        : row.kind === "local"
          ? ["local", row.repo, row.branch]
          : row.kind === "open"
            ? ["open", `${row.repo}#${row.number}`, shownTitle ?? "", ...(shownRight ? [shownRight] : [])]
            : [`${row.repo}#${row.number}`, codesOf(row), shownTitle ?? "", ...(shownRight ? [shownRight] : [])];
    const cut =
      fullTitle !== null && shownTitle !== null && shownTitle !== fullTitle
        ? fullTitle
        : shownLabel !== fullLabel
          ? fullLabel
          : shownRight !== rightWords
            ? rightWords
            : undefined;
    log?.line(rowData, cut);
  }
}

/** The clone a path query names: the offer to track it, or that it is a Tracked Clone already. */
function drawClone(frame: Frame, inner: Rect, clone: CloneRef, at: Map<number, string>, log?: PaneSink): void {
  const { styles, theme } = frame;
  const { focusBg } = palette();
  const band = styles.style({ bg: focusBg });
  const y = inner.y + 2;
  if (y >= inner.y + inner.rows) return;
  at.set(y, idOf({ kind: "clone", clone }));
  text(frame, inner.x, y, " ".repeat(inner.columns), band, inner);
  const words = clone.tracked ? `Tracked clone ${clone.path}` : `Track this clone ${clone.path}`;
  if (clone.tracked) {
    const shown = truncate(words, Math.max(0, inner.columns - 12));
    text(frame, inner.x + 2, y, shown, styles.style({ bold: true, bg: focusBg }), inner);
    right(frame, inner, y, "enter", styles.style({ ...theme.muted, bg: focusBg }));
    log?.line(["clone", clone.path, "tracked"], shown === words ? undefined : words);
    return;
  }
  const chipEnd = text(frame, inner.x + 2, y, " track ", styles.style({ inverse: true }), inner);
  const shown = truncate(words, Math.max(0, inner.columns - (chipEnd - inner.x) - 12));
  text(frame, chipEnd + 2, y, shown, styles.style({ bold: true, bg: focusBg }), inner);
  right(frame, inner, y, "enter", styles.style({ ...theme.muted, bg: focusBg }));
  log?.line(["clone", clone.path, "track"], shown === words ? undefined : words);
}

/** The `owner/name` Search would track: what it says, and the button `enter` presses. */
function drawUntracked(frame: Frame, inner: Rect, ref: UntrackedRef, at: Map<number, string>, log?: PaneSink): void {
  const { styles, theme } = frame;
  const { focusBg } = palette();
  const muted = styles.style(theme.muted);
  const band = styles.style({ bg: focusBg });
  const bottom = inner.y + inner.rows;
  let y = inner.y + 2;

  for (const line of wrap(`${ref.repo} is not a Tracked Repository, so Search has no Items from it.`, inner.columns - 2)) {
    if (y >= bottom) return;
    text(frame, inner.x + 2, y, line, muted, inner);
    log?.line(line);
    y += 1;
  }
  if (y < bottom) log?.line("");
  y += 1;

  if (y < bottom) {
    at.set(y, idOf({ kind: "untracked", ref }));
    text(frame, inner.x, y, " ".repeat(inner.columns), band, inner);
    const chipEnd = text(frame, inner.x + 2, y, " track ", styles.style({ inverse: true }), inner);
    const trackWords = `Track ${ref.repo}`;
    const trackShown = truncate(trackWords, Math.max(0, inner.columns - (chipEnd - inner.x) - 12));
    text(frame, chipEnd + 2, y, trackShown, styles.style({ bold: true, bg: focusBg }), inner);
    right(frame, inner, y, "enter", styles.style({ ...theme.muted, bg: focusBg }));
    log?.line(["track", ref.repo], trackShown === trackWords ? undefined : trackWords);
    y += 1;
    if (y < bottom) log?.line("");
    y += 1;
  }

  for (const line of wrap("Tracking adds it to the Allowlist, fetches its Items and opens its repo view.", inner.columns - 2)) {
    if (y >= bottom) return;
    text(frame, inner.x + 2, y, line, muted, inner);
    log?.line(line);
    y += 1;
  }
}

/** A key with no modifier that is not part of a paste: the keys that act need one of its own. */
const plainAlone = (input: Key): boolean => !input.ctrl && !input.alt && input.alone;

/** What `enter` opens, or the offer to track, for the row under the cursor. */
function enterIntent(row: Exclude<SearchRow, { kind: "past" }>): SearchIntent | null {
  if (row.kind === "clone") {
    return row.clone.tracked ? { trackedClone: row.clone.path } : { trackClone: row.clone.path };
  }
  if (row.kind === "untracked") return { track: row.ref.repo };
  if (row.kind === "repo") return { openRepo: row.repo };
  if (row.kind === "local") return { openLocal: { repo: row.repo, branch: row.branch } };
  return { open: { repo: row.repo, number: row.number } };
}

/** What a result key asks for on its row: nothing where the row has nothing to act on. */
function rowIntent(row: SearchRow, typed: string): SearchIntent | null {
  if (row.kind === "past") return null;
  if (row.kind === "clone") {
    return typed === "x" && row.clone.tracked ? { untrackClone: row.clone.path } : null;
  }
  const ref = refOf(row);
  switch (typed) {
    case "p":
      // A Pinned Issue is an issue: pinning a PR or a repository is no request at all.
      return row.kind === "issue" ? { pin: ref } : null;
    case "x":
      // Only a repository the Allowlist holds can be untracked, so the offer to track one never is.
      return row.kind === "untracked" ? null : { untrack: ref.repo };
    case "o":
      return { browse: ref };
    case "y":
      return { copy: ref };
    default:
      return null;
  }
}

/** Where the query row starts showing `query`: as far in as it must scroll for what is before the
 * caret and the caret's own cells — the character under it, or the block past its end — to fit in
 * `room` columns, so the row never cuts the caret's character in half. The caret's line is one line,
 * so this only ever moves right. */
function firstShown(query: string, caret: number, room: number): number {
  const caretWidth = caret < query.length ? clusterWidth(clusterAt(query, caret)) : 1;
  const widest = Math.max(0, room - caretWidth);
  let start = 0;
  while (start < caret && widthOf(query.slice(start, caret)) > widest) start = clusterEnd(clusterAt(query, start));
  return start;
}

/**
 * The state one `ctrl-r` leaves: the next older of `history`'s queries, and after the oldest what was
 * typed, from where the next press starts again. `history` is read when a walk starts. With nothing
 * to recall it is the state it was given.
 */
export function recallQuery(state: SearchState, history: () => readonly string[]): SearchState {
  const recall = state.recall ?? {
    typed: { query: state.query, caret: state.caret },
    past: history().filter((query) => query !== state.query),
    at: -1,
  };
  if (recall.past.length === 0) return state;
  const at = recall.at + 1;
  const past = recall.past[at];
  const shown = past === undefined ? { ...recall.typed, recall: null } : { query: past, caret: past.length, recall: { ...recall, at } };
  return { ...state, ...shown, focus: "query", cursor: null, skipPast: true, top: 0 };
}

/** The keys that delete the word before the caret: the query's in either focus, since the results
 * have no key of their own for them. */
const wordDelete = (input: Key): boolean =>
  (input.ctrl && input.text === "w") || (input.alt && input.name === "backspace");

/**
 * Applies one key: the state it leaves, whether the overlay used the key at all, and what it asks
 * the screen to do. `groups` is the same answer `draw` was given, so a row is the one the owner
 * sees under the cursor.
 */
export function key(state: SearchState, input: Key, groups: SearchGroups): SearchKeyAnswer {
  const rows = searchRows(groups);
  const last = Math.max(0, rows.length - 1);
  const cursor = cursorOf(state, rows);
  const row = rows[cursor];
  const plain = !input.ctrl && !input.alt;
  // A key that is not the chord's second forgets a half `g`; what a `g` itself is, the results ask
  // the chord's rule, since this state is immutable and holds the `g` rather than a chord object.
  // Forgetting it is no frame of its own, so the state a key found is the state it hands back.
  const base: SearchState = state.halfG ? { ...state, halfG: false } : state;
  /**
   * The state a key's changes leave: the very state it was given when every field it names already
   * says that, so a key that changes nothing answers with it and stays the app's to answer, whatever
   * fields `SearchState` grows. Naming the fields is the only thing a new field asks of a branch.
   */
  const change = (fields: Partial<SearchState>): SearchState => {
    const names = Object.keys(fields) as (keyof SearchState)[];
    return names.every((field) => base[field] === fields[field]) ? base : { ...base, ...fields };
  };
  /**
   * The answer to a key: a key that leaves the state it found is the app's to answer, as it is on
   * every other screen, so the overlay says which rather than the screen comparing the fields.
   */
  const answer = (next: SearchState, intent: SearchIntent | null = null): SearchKeyAnswer => ({
    state: next,
    handled: next !== base || intent !== null,
    intent,
  });

  // An edit of the query ends a recall: what stands there is now what was typed.
  const typed = (query: string, caret = query.length): SearchState => change({ query, caret, cursor: null, skipPast: false, top: 0, recall: null });
  const move = (to: number): SearchState => {
    const at = Math.max(0, Math.min(last, to));
    return at === cursor ? base : change({ cursor: at });
  };
  /** The state an edit of the query leaves: a new value starts the results again, a bare caret move
   * leaves the row where it was. */
  const edited = (edit: Edit): SearchState =>
    edit.reason === "input-change" ? typed(edit.value, edit.cursor) : change({ caret: edit.cursor });

  /** `enter` on the row: a past query goes into the query row, as if typed, and opens nothing. */
  const enter = (): SearchKeyAnswer => {
    if (row?.kind === "past") return answer({ ...typed(row.query), skipPast: true, focus: "query" });
    return answer(base, row ? enterIntent(row) : null);
  };

  if (input.name === "escape" || (input.ctrl && input.text === "c")) return answer(base, { close: true });
  if (input.ctrl && input.text === "r") return answer(base, { recall: true });
  if (input.name === "tab") return answer(change({ focus: base.focus === "query" ? "results" : "query" }));
  if (input.name === "down" || (input.ctrl && input.text === "n")) return answer(move(cursor + 1));
  if (input.name === "up" || (input.ctrl && input.text === "p")) return answer(move(cursor - 1));
  // The ends of the results answer in both focus states: typing a query keeps its letters, and the
  // results keep their own chord for the same two rows.
  if (input.ctrl && input.text === "t") return answer(move(0));
  if (input.ctrl && input.text === "g") return answer(move(last));

  if (base.focus === "query") {
    // The query has the keys: ctrl-u clears it, and every other key edits it the way a shell line
    // is edited, at the caret rather than at its end.
    if (input.ctrl && input.text === "u") return answer(base.query === "" ? base : typed(""));
    const edit = editText({ value: base.query, cursor: base.caret }, input);
    if (edit) return answer(edited(edit));
  } else {
    // The word-delete keys reach the query from the results too: the results have nothing else for
    // them, and the keymap gives them the query in either focus.
    if (wordDelete(input)) {
      const edit = editText({ value: base.query, cursor: base.caret }, input);
      if (edit) return answer(edited(edit));
    }
    // The chord first: `gg` goes to the first row, a lone `g` waits there for its second, and a `g`
    // before any other key is forgotten. The results have the list keys the keymap gives a list, and
    // `/` back to the query.
    const chord = feedChord(state.halfG, input);
    if (chord.answer === "held") return answer(change({ halfG: true }));
    if (chord.answer === "gg") return answer(move(0));
    if (plain && input.text === "/") return answer(change({ focus: "query" }));
    const moved = movedTo(cursor, base.page, input, last);
    if (moved !== null) return answer(move(moved === "last" ? last : moved));
    if (plain && input.text === "l") return enter();
  }

  if (input.name === "enter") return enter();
  if (base.focus === "results" && plainAlone(input) && row) return answer(base, rowIntent(row, input.text));
  return answer(base);
}
