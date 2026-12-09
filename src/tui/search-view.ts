// Search in the terminal: the query row, the results grouped the way the picker groups them, and
// what every key does to them. src/search.ts decides what matches; this module draws that and
// turns the row under the cursor into the intent the screen performs.

import { drawBox, text, truncate, widthOf, wrap, type Frame, type Key, type Rect, type StyleInput } from "tui";

import type { Item } from "../github/types.ts";
import { ago } from "../home.ts";
import { repoShort } from "../repo-id.ts";
import type { SearchGroups, SearchHit, UntrackedRef } from "../search.ts";
import { FOCUS_BG } from "./home.ts";
import { TONE, itemMark, type Mark } from "./icons.ts";

/** `nf-oct-repo`: a Tracked Repository row's mark. The shared icons list carries no repository one. */
const REPO_GLYPH = "\uF401";

/** The groups' headings, in the order the picker shows them, with the rows each one holds. */
const GROUP_LABELS: ReadonlyArray<readonly [string, (groups: SearchGroups) => SearchHit[]]> = [
  ["Pull requests", (groups) => groups.pullRequests],
  ["Issues", (groups) => groups.issues],
  ["Tracked Repositories", (groups) => groups.repositories],
];

/** What the keys are on: the query row, or the results under it. */
export type SearchFocus = "query" | "results";

/** Everything the overlay keeps between frames. */
export interface SearchState {
  query: string;
  /** The row the keys are on: an index into `searchRows(groups)`. */
  cursor: number;
  focus: SearchFocus;
  /** The first result line on screen, which `draw` moves to keep the cursor's row in the box. */
  top: number;
}

/** Search with nothing typed and nothing focused: the state Search opens on. */
export const EMPTY_SEARCH: SearchState = { query: "", cursor: 0, focus: "query", top: 0 };

/** One result row: an Item Forge View does not hold, an Item, a Tracked Repository, or the offer to track one. */
export type SearchRow =
  | { kind: "open"; hit: SearchHit }
  | { kind: "item"; hit: SearchHit }
  | { kind: "repo"; hit: SearchHit }
  | { kind: "untracked"; ref: UntrackedRef };

/** What a row names: its repository, and the Item's number when it names an Item. */
export interface SearchRef {
  repo: string;
  number: number | null;
}

/** What a key asks the screen to do, which Search itself cannot: it holds no store and no browser. */
export type SearchIntent =
  | { open: { repo: string; number: number } }
  | { openRepo: string }
  | { track: string }
  | { pin: SearchRef }
  | { untrack: string }
  | { browse: SearchRef }
  | { copy: SearchRef }
  | { close: true };

/** A heading, or a row with the cursor's index into the rows. */
type SearchLine =
  | { kind: "heading"; label: string; count: number }
  | { kind: "row"; row: SearchRow; index: number };

/** What the overlay draws, top to bottom: the open row, then every group that has rows. */
function searchLines(groups: SearchGroups): SearchLine[] {
  const lines: SearchLine[] = [];
  // The offer to track a repository stands alone: it is the only row the query has.
  if (groups.untracked) return [{ kind: "row", row: { kind: "untracked", ref: groups.untracked }, index: 0 }];
  let index = 0;
  if (groups.open) lines.push({ kind: "row", row: { kind: "open", hit: groups.open }, index: index++ });
  for (const [label, hitsOf] of GROUP_LABELS) {
    const hits = hitsOf(groups);
    if (!hits.length) continue;
    lines.push({ kind: "heading", label, count: hits.length });
    for (const hit of hits) {
      const row: SearchRow = { kind: hit.kind === "repo" ? "repo" : "item", hit };
      lines.push({ kind: "row", row, index: index++ });
    }
  }
  return lines;
}

/** The rows the cursor moves through, in the order they are drawn. */
export function searchRows(groups: SearchGroups): SearchRow[] {
  return searchLines(groups).flatMap((line) => (line.kind === "row" ? [line.row] : []));
}

/** What a row names, for the keys that act on it. */
const refOf = (row: SearchRow): SearchRef =>
  row.kind === "untracked" ? { repo: row.ref.repo, number: row.ref.number } : { repo: row.hit.repo, number: row.hit.number };

/** A row's mark: `itemMark` reads an Item's kind, state and draft flag, and a Search row has no more. */
const markOf = (hit: SearchHit): Mark => itemMark(hit as unknown as Item);

/** The row's label: an Item's short repository and number, or a repository's name. */
const labelOf = (row: SearchRow): string => {
  if (row.kind === "untracked") return row.ref.repo;
  if (row.kind === "repo") return row.hit.repo;
  return `${repoShort(row.hit.repo)}#${row.hit.number ?? ""}`;
};

/** What a row says on its right: an Item's age, or a repository's open work. */
const rightOf = (row: SearchRow, now: number): string => {
  if (row.kind !== "item" && row.kind !== "open") return row.kind === "repo" ? (row.hit.summary ?? "") : "";
  return row.hit.updatedAt ? ago(row.hit.updatedAt, now) : "";
};

/** What `enter` does on each row, in words for the footer. */
function enterWords(row: SearchRow): string {
  if (row.kind === "untracked") return `enter track ${row.ref.repo} and open its repo view`;
  if (row.kind === "repo") return `enter open ${row.hit.repo}`;
  return `enter open ${repoShort(row.hit.repo)}#${row.hit.number ?? ""}`;
}

/** The sentence along the bottom of the screen: what typing does, and what `enter` does here. */
export function footer(state: SearchState, groups: SearchGroups): string {
  const rows = searchRows(groups);
  const parts = ["Search:  type to filter"];
  if (rows.length > 1) parts.push("ctrl-n/ctrl-p move");
  const row = rows[state.cursor];
  if (row) parts.push(enterWords(row));
  parts.push(state.focus === "results" ? "tab focus query" : "tab focus results");
  parts.push("esc close");
  return parts.join(" · ");
}

/** Draws the overlay inside `rect`: its box, the query row, and what the query found. */
export function draw(frame: Frame, rect: Rect, state: SearchState, groups: SearchGroups, now: number): void {
  const { styles, theme } = frame;
  const muted = styles.style(theme.muted);
  const inner = drawBox(frame.cells, rect, { style: styles.style(theme.border) });
  if (inner.columns < 12 || inner.rows < 3) return;

  const rows = searchRows(groups);
  state.cursor = Math.max(0, Math.min(state.cursor, Math.max(0, rows.length - 1)));

  // The query row: the prompt, what is typed, the block cursor while the keys type, and the count.
  text(frame, inner.x + 2, inner.y, "/", styles.style({ bold: true }), inner);
  const typed = text(
    frame,
    inner.x + 4,
    inner.y,
    truncate(state.query, Math.max(0, inner.columns - 6)),
    styles.style({}),
    inner,
  );
  if (state.focus === "query") text(frame, typed + 1, inner.y, "▉", muted, inner);
  const corner = groups.untracked ? "not tracked" : `${rows.length} results`;
  right(frame, inner, inner.y, corner, muted);
  text(frame, inner.x, inner.y + 1, "─".repeat(inner.columns), muted, inner);

  if (groups.untracked) {
    drawUntracked(frame, inner, groups.untracked);
    return;
  }
  drawResults(frame, inner, state, groups, now);
}

/** A line right-aligned against the box's right edge. */
function right(frame: Frame, box: Rect, y: number, words: string, style: number): void {
  if (!words) return;
  text(frame, Math.max(box.x, box.x + box.columns - widthOf(words)), y, truncate(words, box.columns), style, box);
}

/** The groups, from `state.top` down, scrolled so the cursor's row stays in the box. */
function drawResults(frame: Frame, inner: Rect, state: SearchState, groups: SearchGroups, now: number): void {
  const { styles, theme } = frame;
  const muted = styles.style(theme.muted);
  const lines = searchLines(groups);
  const area = inner.rows - 2;

  const at = lines.findIndex((line) => line.kind === "row" && line.index === state.cursor);
  if (at >= 0) {
    if (at < state.top) state.top = at;
    if (at >= state.top + area) state.top = at - area + 1;
  }
  state.top = Math.max(0, Math.min(state.top, Math.max(0, lines.length - area)));

  // One column for every Item's label and one for the rows' right-hand words, so titles line up.
  // A repository's name is longer and has no title beside it: it runs into the title's columns.
  const shown = lines.filter((line): line is Extract<SearchLine, { kind: "row" }> => line.kind === "row");
  const labelWidth = Math.max(0, ...shown.filter((line) => line.row.kind !== "repo").map((line) => widthOf(labelOf(line.row))));
  const rightWidth = Math.max(0, ...shown.map((line) => widthOf(rightOf(line.row, now))));
  const labelX = inner.x + 4;
  const endX = inner.x + inner.columns - rightWidth - 2;
  const titleX = labelX + labelWidth + 2;

  for (let i = state.top; i < Math.min(lines.length, state.top + area); i++) {
    const y = inner.y + 2 + i - state.top;
    const line = lines[i]!;
    if (line.kind === "heading") {
      text(frame, inner.x + 2, y, truncate(line.label, inner.columns - 2), styles.style({ ...theme.heading }), inner);
      right(frame, inner, y, String(line.count), muted);
      continue;
    }
    const { row, index } = line;
    const focused = index === state.cursor;
    // Every style takes the focus background, so the band runs unbroken under the row.
    const paint = (input: StyleInput): number => styles.style(focused ? { ...input, bg: FOCUS_BG } : input);
    if (focused) text(frame, inner.x, y, " ".repeat(inner.columns), paint({}), inner);

    if (row.kind === "untracked") continue;
    const mark = row.kind === "repo" ? null : markOf(row.hit);
    text(frame, inner.x + 2, y, mark ? mark.glyph : REPO_GLYPH, mark ? paint({ fg: TONE[mark.tone] }) : paint({}), inner);
    const labelWidthHere = row.kind === "repo" ? Math.max(0, endX - labelX) : labelWidth;
    const labelEnd = text(frame, labelX, y, truncate(labelOf(row), labelWidthHere), paint(theme.muted), inner);
    if (row.kind !== "repo" && row.hit.title) {
      const titleAt = Math.max(titleX, labelEnd + 2);
      text(frame, titleAt, y, truncate(row.hit.title, Math.max(0, endX - titleAt)), paint({ bold: focused }), inner);
    }
    right(frame, inner, y, rightOf(row, now), paint(theme.muted));
  }
}

/** The `owner/name` Search would track: what it says, and the button `enter` presses. */
function drawUntracked(frame: Frame, inner: Rect, ref: UntrackedRef): void {
  const { styles, theme } = frame;
  const muted = styles.style(theme.muted);
  const band = styles.style({ bg: FOCUS_BG });
  const bottom = inner.y + inner.rows;
  let y = inner.y + 2;

  for (const line of wrap(`${ref.repo} is not a Tracked Repository, so Search has no Items from it.`, inner.columns - 2)) {
    if (y >= bottom) return;
    text(frame, inner.x + 2, y, line, muted, inner);
    y += 1;
  }
  y += 1;

  if (y < bottom) {
    text(frame, inner.x, y, " ".repeat(inner.columns), band, inner);
    const chipEnd = text(frame, inner.x + 2, y, " track ", styles.style({ inverse: true }), inner);
    text(frame, chipEnd + 2, y, truncate(`Track ${ref.repo}`, Math.max(0, inner.columns - (chipEnd - inner.x) - 12)), styles.style({ bold: true, bg: FOCUS_BG }), inner);
    right(frame, inner, y, "enter", styles.style({ ...theme.muted, bg: FOCUS_BG }));
    y += 2;
  }

  for (const line of wrap("Tracking adds it to the Allowlist, fetches its Items and opens its repo view.", inner.columns - 2)) {
    if (y >= bottom) return;
    text(frame, inner.x + 2, y, line, muted, inner);
    y += 1;
  }
}

/** A key with no modifier that is not part of a paste: the keys that act need one of its own. */
const plainAlone = (input: Key): boolean => !input.ctrl && !input.alt && input.alone;

/** What `enter` opens, or the offer to track, for the row under the cursor. */
function enterIntent(row: SearchRow): SearchIntent | null {
  if (row.kind === "untracked") return { track: row.ref.repo };
  if (row.kind === "repo") return { openRepo: row.hit.repo };
  const number = row.hit.number;
  return number === null ? null : { open: { repo: row.hit.repo, number } };
}

/** What a result key asks for on its row: nothing where the row has nothing to act on. */
function rowIntent(row: SearchRow, typed: string): SearchIntent | null {
  const ref = refOf(row);
  switch (typed) {
    case "p":
      // A Pinned Issue is an issue: pinning a PR or a repository is no request at all.
      return row.kind !== "untracked" && row.hit.kind === "issue" ? { pin: ref } : null;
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

/** The query without its last word, and the spaces after it. */
const dropWord = (query: string): string => query.replace(/\s*\S*$/, "");

/**
 * Applies one key: the state it leaves, and what it asks the screen to do. `groups` is the same
 * answer `draw` was given, so a row is the one the owner sees under the cursor.
 */
export function key(state: SearchState, input: Key, groups: SearchGroups): { state: SearchState; intent: SearchIntent | null } {
  const rows = searchRows(groups);
  const last = Math.max(0, rows.length - 1);
  const cursor = Math.max(0, Math.min(state.cursor, last));
  const row = rows[cursor];
  const stay = { state, intent: null };

  const typed = (query: string): SearchState => ({ ...state, query, cursor: 0, top: 0 });
  const move = (to: number): SearchState => ({ ...state, cursor: Math.max(0, Math.min(last, to)) });
  const act = (intent: SearchIntent): { state: SearchState; intent: SearchIntent } => ({ state, intent });
  const plain = !input.ctrl && !input.alt;

  if (input.name === "escape" || (input.ctrl && input.text === "c")) return act({ close: true });
  if (input.name === "tab") return { state: { ...state, focus: state.focus === "query" ? "results" : "query" }, intent: null };
  if (input.name === "down" || (input.ctrl && input.text === "n")) return { state: move(cursor + 1), intent: null };
  if (input.name === "up" || (input.ctrl && input.text === "p")) return { state: move(cursor - 1), intent: null };
  if (input.ctrl && input.text === "u") return { state: typed(""), intent: null };
  if (input.ctrl && input.text === "w") return { state: typed(dropWord(state.query)), intent: null };

  if (state.focus === "query") {
    if (input.name === "backspace") return { state: typed(state.query.slice(0, -1)), intent: null };
    if (plain && input.name === "char" && input.text) return { state: typed(state.query + input.text), intent: null };
  } else {
    if (plain && input.text === "/") return { state: { ...state, focus: "query" }, intent: null };
    if (plain && input.text === "j") return { state: move(cursor + 1), intent: null };
    if (plain && input.text === "k") return { state: move(cursor - 1), intent: null };
  }

  if (input.name === "enter") return { state, intent: row ? enterIntent(row) : null };
  if (state.focus === "results" && plainAlone(input) && row) return { state, intent: rowIntent(row, input.text) };
  return stay;
}
