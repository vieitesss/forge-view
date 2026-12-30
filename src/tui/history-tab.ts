// The History tab of the Item page: the events the timeline lists, newest first, each in its kind's
// column with its header and, when it is unfolded, its body, the fold marker, and the timeline that
// runs down the icons' column — and what the keys do to them. src/history.ts decides which events
// there are; this module owns where they stand in a
// terminal, what folds, and where the cursor and the scroll are.

import { drawLines, text, truncate, widthOf, type Frame, type Key, type Line, type Rect, type StyleInput } from "tui";

import { GHOST_AUTHOR, type Commit, type ReviewThread } from "../github/index.ts";
import { historyOf, type HistoryEvent, type HistorySource } from "../history.ts";
import { ALL_CHANGES, ALL_CHANGES_KEY, UNCOMMITTED, UNPUSHED } from "./diff-scope.ts";
import { ago } from "../home.ts";
import { reviewState, reviewStateMark, type Tone } from "../marks.ts";
import { FOLD, NF, drawn } from "./icons.ts";
import { followedTop, release, type Followed } from "./follow.ts";
import { clampListTop } from "./item-list.ts";
import type { PaneSink } from "./encode.ts";
import type { ClickedRow } from "./wide-page.ts";
import { rowText, type Lay } from "./markdown.ts";
import { movedTo, pageOf } from "./page.ts";
import { palette } from "./palette.ts";
import type { PaneIntent } from "./screen.ts";

/** The History's keys, as its footer says them: on its tab the entry list answers more of the
 * page's keys than the page does, as the Diff does. */
const HISTORY_HINTS = "j k move · d u page · gg G ends · space fold · h l fold/unfold · enter diff · gd thread in the Diff";

/** The synthetic entry the History opens with on a pull request: what the whole pull request shows. */
interface AllChangesEntry {
  kind: "all";
  key: string;
}

/** A Local branch's synthetic History entry: Unpushed or Uncommitted changes, above its commits. */
export interface LocalHistoryScope {
  kind: "unpushed" | "uncommitted";
  key: string;
  /** The entry's title, such as `Unpushed · 3 commits + uncommitted`. */
  label: string;
  /** A muted line drawn under the title, such as the fallback ref it compares against. */
  note: string | null;
  /** Whether the entry has no scope to pick: the PR head and its fallback ref are both missing. */
  missing: boolean;
}

type HistoryEntry = HistoryEvent | AllChangesEntry | LocalHistoryScope;

/** What a Local branch's History lists, as its commits and scope entries stand. */
export interface LocalHistoryInput {
  scopes: readonly LocalHistoryScope[];
  commits: readonly Commit[];
  /** The commits not yet pushed, which carry the `local` mark. */
  localCommits: ReadonlySet<string>;
}

interface LocalHistoryState {
  scopes: readonly LocalHistoryScope[];
  localCommits: ReadonlySet<string>;
}

/** The columns the History's prose is laid out for, however much wider than that its pane runs. */
const PROSE_COLUMNS = 80;

/** Where the History tab's keys and folds stand: the entries, the folds the owner made, and the cursor. */
export interface HistoryTab extends Followed {
  /** The line each entry started at as last drawn, then the line past the last: what a click reads. */
  starts: number[];
  /** The entries as `historyOf` lists them; a review holds the threads it started. */
  entries: HistoryEvent[];
  /** The folds the owner chose, by entry key: a thread they never folded keeps the fold it starts with. */
  folds: Map<string, boolean>;
  /** The stop the keys are on, and its key, so a refresh keeps the cursor while the entry is there. */
  cursor: number;
  cursorKey: string | null;
  /** The first entry line on screen. */
  top: number;
  /** How many stops `d` or `u` move through: half of what shows, at least one. */
  page: number;
  /** Whether the History opens with the synthetic All changes entry: a pull request has a Diff scope
   * to pick, an Issue has not. */
  hasScope: boolean;
  /** The key of the entry whose scope the Diff shows, marked on the list: `all`, or a commit's. */
  activeKey: string;
  /** A Local branch's scope entries and unpushed commits; null on the Item page. */
  local: LocalHistoryState | null;
}

/** A History tab with nothing on it, and its keys on the first entry a detail brings. */
export const createHistoryTab = (): HistoryTab => ({
  entries: [],
  folds: new Map(),
  starts: [],
  cursor: 0,
  cursorKey: null,
  top: 0,
  page: 5,
  hasScope: true,
  activeKey: ALL_CHANGES_KEY,
  local: null,
});

/** What the History's tab says in the footer: its list answers more of the page's keys there than
 * the page does, so its own words stand in for them. */
export const historyFooter = (): string => HISTORY_HINTS;

/**
 * Puts the tab on this detail's entries. The layouts are the Markdown cache's, so the entries are
 * built again from what GitHub sent every time, and only what outlives them is kept here: the folds
 * the owner made, the cursor's entry by its key, and the scroll.
 */
export function refreshHistory(tab: HistoryTab, detail: HistorySource, hasScope = tab.hasScope): HistoryTab {
  tab.entries = historyOf(detail);
  tab.hasScope = hasScope;
  tab.local = null;
  // A refresh that kept the cursor's entry keeps the cursor on it; one that dropped it leaves the
  // cursor where it stood, on whatever entry took that place.
  const at = tab.cursorKey === null ? 0 : historyStops(tab).findIndex((stop) => stop.entry.key === tab.cursorKey);
  cursorTo(tab, at >= 0 ? at : tab.cursor);
  return tab;
}

/** Puts a Local branch's History tab on its scopes and commits, keeping the cursor on its entry. */
export function refreshLocalHistory(tab: HistoryTab, input: LocalHistoryInput): HistoryTab {
  tab.local = { scopes: input.scopes, localCommits: input.localCommits };
  tab.entries = input.commits.map((commit) => ({
    kind: "commit",
    at: commit.committedDate,
    key: `commit:${commit.oid}`,
    commit,
  }));
  tab.hasScope = true;
  const at = tab.cursorKey === null ? 0 : historyStops(tab).findIndex((stop) => stop.entry.key === tab.cursorKey);
  cursorTo(tab, at >= 0 ? at : tab.cursor);
  return tab;
}

/** Where a thread hangs, as GitHub heads it: the file and line its first comment is on. */
function threadWhere(thread: ReviewThread): string {
  const first = thread.comments[0];
  return first?.path ? `${first.path}${first.line ? `:${first.line}` : ""}` : "review thread";
}

/** A thread's state, in GitHub's words, after the place it hangs on. */
const threadState = (thread: ReviewThread): string => `${thread.resolved ? "resolved" : "open"}${thread.outdated ? " · outdated" : ""}`;

/** What an entry's header says past its kind column: the words, and the muted note that follows them. */
interface Headline {
  words: string;
  /** Drawn muted after the words: a thread's state. */
  note: string | null;
}

/** The words after the entry's kind column: what the entry is about. */
function historyHeadline(entry: HistoryEntry): Headline {
  switch (entry.kind) {
    case "all":
      return { words: "All changes", note: null };
    case "unpushed":
    case "uncommitted":
      return { words: entry.label, note: null };
    case "commit":
      return { words: entry.commit.headline, note: null };
    case "comment":
      return { words: entry.comment.author ?? GHOST_AUTHOR, note: null };
    case "review":
      return { words: `${entry.review.author ?? GHOST_AUTHOR} · ${reviewState(entry.review.state)}`, note: null };
    case "thread":
      return { words: threadWhere(entry.thread), note: threadState(entry.thread) };
  }
}

/** What a commit's second row says: its short sha, whether it is local, who made it, and its age. */
function commitMeta(entry: HistoryEntry, now: number, localCommits: ReadonlySet<string> | null): string {
  if (entry.kind !== "commit") return "";
  const author = entry.commit.author ?? GHOST_AUTHOR;
  const local = localCommits?.has(entry.commit.oid) === true ? "local · " : "";
  return `${entry.commit.abbreviatedOid}  ${local}${author} · ${ago(entry.at, now)}`;
}

/** What a one-row entry's right edge says: a comment, review or thread says how old it is. */
function historyAge(entry: HistoryEntry, now: number): string {
  if (entry.kind === "comment" || entry.kind === "review" || entry.kind === "thread") return ago(entry.at, now);
  return "";
}

/** The entry's place on GitHub; a thread's is its first comment's, and a thread with no comments has none. */
const historyUrl = (entry: HistoryEntry): string | null => {
  if (entry.kind === "commit") return entry.commit.url;
  if (entry.kind === "comment") return entry.comment.url;
  if (entry.kind === "review") return entry.review.url;
  if (entry.kind === "thread") return entry.thread.comments[0]?.url ?? null;
  return null;
};

/** Whether an entry folds at all: a commit (two rows, no body), All changes and a scope entry with no
 * note have no body to fold. */
const foldsAtAll = (entry: HistoryEntry): boolean => {
  if (entry.kind === "commit" || entry.kind === "all") return false;
  if (entry.kind === "unpushed" || entry.kind === "uncommitted") return entry.note !== null;
  return true;
};

/** Whether an entry starts folded: a resolved thread does. */
const startsFolded = (entry: HistoryEntry): boolean => entry.kind === "thread" && entry.thread.resolved;

/** The columns the kind takes: its icon, and the space after it. */
const KIND_COLUMNS = 2;

/** How far a thread nested under its review sits past the entries that hold none. */
const NEST_COLUMNS = 2;

/**
 * One block of an entry's body: a thread comment's `author · age` line over the Markdown it said, or
 * the body of a comment or a review, whose header already says who and when.
 */
interface BodyBlock {
  /** The comment's author and age, on a line of its own above the body; null when the header says it. */
  head: string | null;
  /** The columns the Markdown was laid out for, which the draw gives it back. */
  columns: number;
  lines: Line[];
}

/** How many rows a body block takes: its `author · age` line, then its Markdown. */
const blockRows = (block: BodyBlock): number => Math.max(1, block.lines.length) + (block.head === null ? 0 : 1);

/** The column the entries' icons stand in, past the fold marker: the timeline runs down it. */
const iconX = (pane: Rect, depth = 0): number => pane.x + 2 + depth * NEST_COLUMNS;

/** The columns an entry's body starts at, its title's own: past the fold marker and the kind's icon. */
const bodyX = (pane: Rect, depth = 0): number => iconX(pane, depth) + KIND_COLUMNS;

/** The columns an entry's body is laid out for: the pane's, capped to the prose measure, less the
 * columns its header takes and the extra ones a nested thread takes. */
const bodyColumns = (pane: Rect, depth: number): number =>
  Math.max(0, Math.min(pane.columns, PROSE_COLUMNS) - 2 - KIND_COLUMNS - depth * NEST_COLUMNS);

/**
 * The frame an entry's body is laid out on: the same one, its styles told to give every span that
 * asks for no background of its own the panel's. A body drawn with it shows the panel under its
 * text, not just around it.
 */
const panelFrame = (frame: Frame): Frame => ({
  ...frame,
  styles: {
    ...frame.styles,
    style: (input: StyleInput): number => frame.styles.style({ ...input, bg: input.bg ?? palette().panelBg }),
  },
});

/**
 * The body of an unfolded entry, laid out through the same Markdown the Overview draws: a comment
 * or a review body as it is, and a thread as one block per comment — its author and age on a line of
 * their own, the body under them at the entry's full prose width. A review GitHub lists only for the
 * inline threads it started has nothing to say, so it gets no block: with no block it has no rows of
 * its own, and its first thread follows its header the way any other entry's does.
 */
function bodyBlocks(entry: HistoryEntry, frame: Frame, columns: number, lay: Lay, now: number): BodyBlock[] {
  const block = (head: string | null, body: string, width: number): BodyBlock => ({
    head,
    // The lay cuts a body to the pane it is given, however narrow: a block laid for a wider one would
    // be drawn past its own edge.
    columns: width,
    lines: lay(frame, body.trim(), width).lines,
  });
  if (entry.kind === "unpushed" || entry.kind === "uncommitted") {
    return entry.note === null ? [] : [block(null, entry.note, columns)];
  }
  if (entry.kind === "comment") return [block(null, entry.comment.body, columns)];
  if (entry.kind === "review") return entry.review.body.trim() === "" ? [] : [block(null, entry.review.body, columns)];
  if (entry.kind !== "thread") return [];
  return entry.thread.comments.map((comment) => block(`${comment.author ?? GHOST_AUTHOR} · ${ago(comment.createdAt, now)}`, comment.body, columns));
}

/** One stop the History's cursor moves through: an entry, and how deep it sits — a thread under the
 * review that started it sits one level in. */
interface HistoryStop {
  entry: HistoryEntry;
  depth: number;
}

/** Whether an entry is folded under these folds: the owner's choice, or the fold the entry starts with. */
const foldedIn = (folds: ReadonlyMap<string, boolean>, entry: HistoryEntry): boolean => folds.get(entry.key) ?? startsFolded(entry);

/**
 * The stops from these entries and folds, in drawing order: every entry, and under an unfolded review
 * the threads it started — a review's fold takes its threads off the screen, so the keys leave them too.
 */
function stopsOf(
  entries: HistoryEvent[],
  folds: ReadonlyMap<string, boolean>,
  hasScope: boolean,
  scopes: readonly LocalHistoryScope[] = [],
): HistoryStop[] {
  const stops: HistoryStop[] = [];
  if (hasScope) stops.push({ entry: { kind: "all", key: ALL_CHANGES_KEY }, depth: 0 });
  for (const scope of scopes) stops.push({ entry: scope, depth: 0 });
  for (const entry of entries) {
    stops.push({ entry, depth: 0 });
    if (entry.kind !== "review" || foldedIn(folds, entry)) continue;
    for (const thread of entry.threads) stops.push({ entry: thread, depth: 1 });
  }
  return stops;
}

/** The stops the History's cursor moves through, in drawing order. */
const historyStops = (tab: HistoryTab): HistoryStop[] => stopsOf(tab.entries, tab.folds, tab.hasScope, tab.local?.scopes ?? []);

/** How many stops a detail's History holds, as the tab's label counts them: with the folds a tab starts
 * with, so no review folded, and every thread a review started one stop of its own. All changes is a
 * picker entry above the History, not an event, so it is not counted. */
export const historyCount = (detail: HistorySource): number => stopsOf(historyOf(detail), new Map(), false).length;

/** Puts the History tab's cursor on a stop, and keeps its key: a refresh finds the entry by it. */
function cursorTo(tab: HistoryTab, at: number): void {
  const stops = historyStops(tab);
  tab.cursor = Math.max(0, Math.min(Math.max(0, stops.length - 1), at));
  tab.cursorKey = stops[tab.cursor]?.entry.key ?? null;
}

/** The entry the tab's cursor is on, as the list draws it; null when it lists nothing. */
export const cursorEntry = (tab: HistoryTab): HistoryEntry | null => historyStops(tab)[tab.cursor]?.entry ?? null;

/** Puts the tab's cursor back on its first entry, as `gg` does on the Diff: the page's chord, which
 * the tab itself never sees. */
export const historyToTop = (tab: HistoryTab): void => {
  release(tab);
  cursorTo(tab, 0);
};

/** A click on the pane's row `row`, counted from its top: the cursor goes to the entry drawn there,
 * whichever of its lines that is. */
export function clickHistory(tab: HistoryTab, row: number): ClickedRow | null {
  const line = tab.top + row;
  const next = tab.starts.findIndex((start) => start > line);
  if (next < 1) return null;
  release(tab);
  cursorTo(tab, next - 1);
  const rows = historyStops(tab).map(({ entry }) => [entry.key, foldedIn(tab.folds, entry)]);
  return { row: JSON.stringify([tab.cursor, rows]), again: "enter" };
}

/** How many lines a stop takes drawn: a commit's two rows, else its header, its body when it is
 * unfolded, and the blank line after it. */
function entryHeight(stop: HistoryStop, tab: HistoryTab, frame: Frame, pane: Rect, lay: Lay, now: number): number {
  const { entry, depth } = stop;
  if (entry.kind === "commit") return 3;
  if (!foldsAtAll(entry) || foldedIn(tab.folds, entry)) return 2;
  const blocks = bodyBlocks(entry, frame, bodyColumns(pane, depth), lay, now);
  return 2 + blocks.reduce((sum, block) => sum + blockRows(block), 0);
}

/** The icon an entry leads with in its kind column, and the tone its state asks for; the kinds with
 * no state of their own are drawn muted, as the kind word they stand in for was. */
function historyMark(entry: HistoryEntry): { glyph: string; tone: Tone | null } {
  switch (entry.kind) {
    case "all":
      return { glyph: NF.dot, tone: null };
    case "unpushed":
      return { glyph: NF.sync, tone: null };
    case "uncommitted":
      return { glyph: NF.dot, tone: null };
    case "commit":
      return { glyph: NF.commit, tone: null };
    case "comment":
      return { glyph: NF.comment, tone: null };
    case "thread":
      return { glyph: NF.thread, tone: null };
    case "review": {
      const mark = drawn(reviewStateMark(entry.review.state));
      return { glyph: mark.glyph, tone: mark.tone };
    }
  }
}

/** One entry's header: the fold marker and the kind in their columns, what the entry is about with
 * its muted note, and the age at the right edge — over a band while the cursor is on it, as every TUI
 * list draws it. A commit takes two rows: its subject whole on the first, and its sha, local mark,
 * author and age in muted text on the second. A nested thread's header sits indented, under the
 * review that started it. */
function drawEntryHead(frame: Frame, pane: Rect, tab: HistoryTab, stop: HistoryStop, folded: boolean, focused: boolean, active: boolean, y: number, now: number, log?: PaneSink): void {
  const { entry, depth } = stop;
  const commit = entry.kind === "commit";
  const bottom = pane.y + pane.rows;
  const headShown = y >= pane.y && y < bottom;
  const metaShown = commit && y + 1 >= pane.y && y + 1 < bottom;
  // An entry scrolled up past the pane's top edge has its rows out of sight; a commit's second row
  // can still show when its first has gone above.
  if (!headShown && !metaShown) return;
  const { styles, theme } = frame;
  const { focusBg, markBg, tone } = palette();
  const paint = (input: StyleInput): number => styles.style(focused ? { ...input, bg: focusBg } : active ? { ...input, bg: markBg } : input);
  const cell = (at: number): Rect => ({ x: pane.x, y: at, columns: pane.columns, rows: 1 });
  if (focused || active) {
    if (headShown) text(frame, pane.x, y, " ".repeat(pane.columns), paint({}), cell(y));
    if (metaShown) text(frame, pane.x, y + 1, " ".repeat(pane.columns), paint({}), cell(y + 1));
  }
  const titleX = bodyX(pane, depth);
  if (headShown) {
    text(frame, pane.x + depth * NEST_COLUMNS, y, !foldsAtAll(entry) ? " " : folded ? FOLD.closed : FOLD.open, paint(theme.muted), cell(y));
    const mark = historyMark(entry);
    text(frame, iconX(pane, depth), y, mark.glyph, paint(mark.tone === null ? theme.muted : { fg: tone[mark.tone] }), cell(y));
  }
  const headline = historyHeadline(entry);
  if (commit) {
    const room = pane.x + pane.columns - titleX;
    if (headShown && room > 0) {
      const words = truncate(headline.words, room);
      text(frame, titleX, y, words, paint({}), cell(y));
      log?.line([entry.kind, words], words === headline.words ? undefined : headline.words);
    }
    if (metaShown && room > 0) {
      const meta = commitMeta(entry, now, tab.local?.localCommits ?? null);
      const words = truncate(meta, room);
      text(frame, titleX, y + 1, words, paint(theme.muted), cell(y + 1));
      log?.line([entry.kind, words], words === meta ? undefined : meta);
    }
    return;
  }
  const row = cell(y);
  const age = historyAge(entry, now);
  const ageX = pane.x + pane.columns - widthOf(age);
  const room = ageX - titleX - 1;
  // What the header's title column drew, so the file says the row as it stands and keeps the whole of
  // what the pane's own edge left off screen.
  let said = "";
  if (room > 1) {
    const words = truncate(headline.words, room);
    text(frame, titleX, y, words, paint({}), row);
    said = words;
    // The note follows the words whole: a place too narrow for both keeps the words alone.
    if (headline.note !== null && words === headline.words) {
      const noteX = titleX + widthOf(words) + 3;
      if (noteX < ageX - 1) {
        said = `${words} · ${truncate(headline.note, ageX - noteX - 1)}`;
        text(frame, noteX, y, truncate(headline.note, ageX - noteX - 1), paint(theme.muted), row);
      }
    }
  }
  text(frame, Math.max(titleX, ageX), y, age, paint(theme.muted), row);
  // The header as data: the kind of entry, what it is about, and how old it is, never the glyphs the
  // kind's column draws.
  const whole = headline.note === null ? headline.words : `${headline.words} · ${headline.note}`;
  log?.line([entry.kind, said, age], said === whole ? undefined : whole);
}

/**
 * One entry's body, indented under its header, from the top of the row below it; the pane clips it.
 * A comment's or a review's body sits on the panel, and so does
 * every comment of a thread under its own `author · age` line.
 */
function drawEntryBody(frame: Frame, pane: Rect, tab: HistoryTab, stop: HistoryStop, y: number, panel: Lay, now: number, log?: PaneSink): void {
  const { entry, depth } = stop;
  if (!foldsAtAll(entry) || foldedIn(tab.folds, entry)) return;
  const { panelBg } = palette();
  const muted = frame.styles.style({ ...frame.theme.muted, bg: panelBg });
  const band = frame.styles.style({ bg: panelBg });
  const x = bodyX(pane, depth);
  // The panel runs out to the pane's edge, past the prose's measure: its band says the entry, not
  // the line, as the row's own band says the cursor.
  const banded = Math.max(0, pane.x + pane.columns - x);
  const bottom = pane.y + pane.rows;
  let at = y;
  for (const block of bodyBlocks(entry, panelFrame(frame), bodyColumns(pane, depth), panel, now)) {
    if (at >= bottom) return;
    // The block's top may sit above the pane, where its entry is scrolled partly out of sight: the
    // pane clips those rows, so the first row it draws takes the offset they took.
    const top = Math.max(at, pane.y);
    // The panel's band: the entry's whole text column, on every row the block takes — the author's,
    // the blank and the wrapped ones included — so it runs from the title out to the pane's edge.
    const end = Math.min(at + blockRows(block), bottom);
    for (let row = top; row < end; row += 1) text(frame, x, row, " ".repeat(banded), band, pane);
    let bodyY = at;
    if (block.head !== null) {
      if (at >= pane.y) {
        text(frame, x, at, block.head, muted, pane);
        log?.line(block.head);
      }
      bodyY += 1;
    }
    if (bodyY < bottom) {
      const first = Math.max(bodyY, pane.y);
      drawLines(frame, { x, y: first, columns: block.columns, rows: bottom - first }, block.lines, first - bodyY);
      // The rows the pane had room for, as data: the lines past its edge are the scroll's, and the
      // ones above it are behind it.
      const from = first - bodyY;
      const shown = Math.min(block.lines.length - from, bottom - first);
      for (let row = from; row < from + shown; row += 1) log?.line(rowText(block.lines[row]!));
      if (block.lines.length === 0) log?.line("");
    }
    at += blockRows(block);
  }
}

/** How far the History's own scroll stands once it has drawn: the lines its pane leaves out above and
 * below, which a boxed pane around it says in its borders. */
export interface HistoryScroll {
  above: number;
  below: number;
}

/** A History with nothing past its pane either way: what a pane too small for one, or one with no
 * entries, has to say. */
const IN_VIEW: HistoryScroll = { above: 0, below: 0 };

/**
 * Draws the History tab: the entries top to bottom, the cursor's entry banded while the tab has the
 * keys and every body under its own header. No row stands over the entries, so the first entry takes
 * the pane's first row. The pane is scrolled so the cursor's whole entry shows while it fits, as the
 * other lists scroll to their focus. `panel` is the lay its bodies are built in: they sit on the
 * panel's colour, so each palette has a lay of its own. It says how far it ended up scrolled, so a box
 * drawn around the pane can say the same in its borders.
 */
export function drawHistory(tab: HistoryTab, frame: Frame, pane: Rect, focused: boolean, now: number, panel: Lay, log?: PaneSink): HistoryScroll {
  const muted = frame.styles.style(frame.theme.muted);
  tab.starts = [];
  if (pane.rows < 1) return IN_VIEW;
  if (!tab.hasScope && !tab.entries.length) {
    text(frame, pane.x, pane.y, "nothing yet", muted, pane);
    log?.line("nothing yet");
    return IN_VIEW;
  }
  const stops = historyStops(tab);
  // The heights are the bodies' own, laid out on the panel frame the bodies draw with: measured and
  // drawn from one cache, so a frame drawn again lays and converts nothing.
  const heights = stops.map((stop) => entryHeight(stop, tab, panelFrame(frame), pane, panel, now));
  const offsets: number[] = [];
  let lines = 0;
  for (const height of heights) {
    offsets.push(lines);
    lines += height;
  }
  tab.starts = [...offsets, lines];

  cursorTo(tab, tab.cursor);
  tab.page = pageOf(pane.rows);
  const height = Math.min(heights[tab.cursor] ?? 1, pane.rows);
  tab.top = followedTop(tab, lines, pane.rows, () => clampListTop({ top: tab.top, rows: pane.rows, total: lines }, offsets[tab.cursor] ?? 0, height));

  // The timeline: one muted line down the icons' column, from the first entry's icon to the last
  // one's, through the bodies and the blank rows between them. It scrolls with the entries, and
  // the icons are drawn over it, so each sits on the line. A thread nested under its review takes
  // no part of it: the line says which entries stand on their own.
  const nested = new Set<number>();
  for (const [i, stop] of stops.entries()) {
    if (stop.depth === 0) continue;
    for (let at = offsets[i]!; at < offsets[i]! + heights[i]!; at += 1) nested.add(at);
  }
  const timeline = frame.styles.style(frame.theme.muted);
  for (let at = offsets[0] ?? 0; at <= (offsets.at(-1) ?? 0); at += 1) {
    if (nested.has(at)) continue;
    const y = pane.y + at - tab.top;
    if (y >= pane.y && y < pane.y + pane.rows) text(frame, iconX(pane), y, "│", timeline, pane);
  }

  for (const [i, stop] of stops.entries()) {
    const start = offsets[i]!;
    const y = pane.y + start - tab.top;
    if (y + heights[i]! <= pane.y) continue;
    if (y >= pane.y + pane.rows) break;
    drawEntryHead(frame, pane, tab, stop, foldedIn(tab.folds, stop.entry), focused && i === tab.cursor, stop.entry.key === tab.activeKey, y, now, log);
    drawEntryBody(frame, pane, tab, stop, y + 1, panel, now, log);
  }
  // The lines the pane's own rows leave out: the entries' ones above it, and the rest past it below.
  // A Debug comment reads the cursor's row and the scroll off the same numbers the draws used.
  log?.at({ cur: offsets[tab.cursor] ?? 0, sc: tab.top });
  return { above: tab.top, below: Math.max(0, lines - tab.top - pane.rows) };
}

/**
 * The keys the History tab answers. The entry list holds them on its tab, as the Diff holds its
 * own, so `h` folds there instead of going back and `l` unfolds instead of opening an Item. `space`
 * is the one fold toggle; `enter` on All changes or a commit picks the Diff's scope and says so to
 * the page, and on any other entry it means nothing. A commit and All changes are one line, so the
 * fold keys leave them as they are; so does a tab with nothing on it yet. `o` and `y` say which URL
 * the page opens or copies, and the page does it.
 */
export function keyHistory(tab: HistoryTab, input: Key, detail: HistorySource | null): boolean | PaneIntent {
  if (detail !== null) refreshHistory(tab, detail, tab.hasScope);
  const local = detail === null && tab.local !== null;
  const entries = detail === null && !local ? [] : historyStops(tab);
  const plain = !input.ctrl && !input.alt;
  const entry = entries[tab.cursor]?.entry;
  const to = (at: number): true => {
    release(tab);
    if (detail !== null || local) cursorTo(tab, at);
    return true;
  };

  const moved = movedTo(tab.cursor, tab.page, input, entries.length - 1);
  if (moved === "last") return to(entries.length - 1);
  if (moved !== null) return to(moved);

  // `space` toggles the entry's fold, `h` folds it and `l` unfolds it; on a commit, and on an empty
  // tab, they are the tab's keys all the same, so none of them reaches the app.
  if (plain && (input.text === "h" || input.text === "l" || input.text === " ")) {
    if (entry !== undefined && foldsAtAll(entry)) {
      // `h` folds and `l` unfolds; `space` flips whichever fold the entry carries now.
      const now = foldedIn(tab.folds, entry);
      const next = input.text === " " ? !now : input.text === "h";
      if (next !== now) release(tab);
      tab.folds.set(entry.key, next);
    }
    return true;
  }
  // `enter` never folds: on All changes or a commit it picks the Diff's scope, and elsewhere it is
  // the tab's key all the same.
  if (input.name === "enter") {
    if (entry === undefined) return true;
    if (entry.kind === "all") return { kind: "scope", scope: ALL_CHANGES };
    if (entry.kind === "unpushed") return entry.missing ? true : { kind: "scope", scope: UNPUSHED };
    if (entry.kind === "uncommitted") return { kind: "scope", scope: UNCOMMITTED };
    if (entry.kind === "commit") return { kind: "scope", scope: { kind: "commit", commit: entry.commit } };
    return true;
  }

  if (plain && input.alone && (input.text === "o" || input.text === "y")) {
    const url = entry === undefined ? null : historyUrl(entry);
    if (url === null) return false;
    return { kind: input.text === "o" ? "open" : "copied", url };
  }
  return false;
}
