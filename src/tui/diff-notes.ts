// The boxes the Diff draws under a patch row: a Note or a GitHub Comment and the replies under it,
// each entry a stop the cursor lands on. src/notes.ts says where a box sits, and whether its code still
// stands there; this module says what a box looks like — the head naming who wrote each entry and when,
// the Markdown body under it, the bars and rules that close it — and draws it on a row of the patch
// pane, inline or in its Outdated section.

import { drawLines, text, truncate, widthOf, type Frame, type Line, type Rect, type StyleInput } from "tui";

import type { Row } from "../diff.ts";
import { ago } from "../home.ts";
import { ownerWrote, type DiffComment, type NoteSide } from "../notes.ts";
import { FOLD } from "./icons.ts";
import { markdownLines, type Lay } from "./markdown.ts";

/** The half block the gutter carries on every patch row a box covers: how the Diff says a Note or a
 * GitHub Comment is on this line, as GitHub does in the same blank cell between the numbers and the
 * sign. */
export const NOTE_MARK = "▐";

/** One thing a box says: the Note's own body, or a reply under it. */
export interface BoxEntry {
  /** The store's id of the row this entry is — the Note's for the first entry, a reply's under it —
   * which `e` and `d` write to; null for a GitHub Comment's, which Forge View only reads. */
  id: number | null;
  /** `you` for the owner, `agent`, or the GitHub login as GitHub gave it. */
  author: string;
  createdAt: Date;
  body: string;
}

/**
 * A Note or a GitHub Comment as the Diff draws it: the Comment itself, its entries top to bottom, and
 * its fold. A resolved box starts folded, as GitHub folds a resolved conversation. The Comment is held
 * whole, so every field `src/notes.ts` gives it — where it sits in the patch, the code it covers, whether
 * it is outdated or resolved — reaches the box without a second list to keep in step.
 */
export interface Box {
  comment: DiffComment;
  /** Whether the box shows one row, its first entry's head and the first line of its body. */
  folded: boolean;
  entries: BoxEntry[];
}

/** A pull request's Comments as the Diff draws it: every Comment one box, inline ones to stand under
 * their rows and outdated ones in an Outdated section, in the order `src/notes.ts` placed them. */
export const boxesOf = (comments: readonly DiffComment[]): Box[] =>
  comments.map((entry) => ({
    comment: entry,
    folded: entry.resolved,
    entries: [{ id: entry.note, author: entry.author, createdAt: entry.createdAt, body: entry.body }, ...entry.replies],
  }));

/** Whether a box of `boxes` covers `line` on `side`: the rows its gutter mark runs over. */
export const covers = (boxes: readonly Box[], side: NoteSide, line: number | null): boolean =>
  line !== null &&
  boxes.some(({ comment }) => comment.side === side && comment.firstLine <= line && line <= comment.lastLine);

/** The boxes one file's patch rows carry the mark of, and the rows inside a box's range that have no
 * number on its side: a deleted row between two lines a `new` box covers, an added row between two an
 * `old` box covers. */
export interface Marks {
  boxes: readonly Box[];
  crossed: ReadonlySet<Row>;
}

/** The marks of one file's `rows`: a hunk restarts the numbering, so a row past one sits inside a range
 * only once a numbered row of the same hunk stands above it. */
export function marksOf(rows: readonly Row[], boxes: readonly Box[]): Marks {
  const crossed = new Set<Row>();
  const last: Record<NoteSide, number | null> = { old: null, new: null };
  for (const row of rows) {
    if (row.kind === "hunk" || row.kind === "note") {
      last.old = null;
      last.new = null;
      continue;
    }
    for (const side of ["old", "new"] as const) {
      const at = row[side];
      if (at !== null) last[side] = at;
      else if (last[side] !== null && inside(boxes, side, last[side])) crossed.add(row);
    }
  }
  return { boxes, crossed };
}

/** Whether a box on `side` runs on past `line` to the next line of that side. */
const inside = (boxes: readonly Box[], side: NoteSide, line: number): boolean =>
  boxes.some(({ comment }) => comment.side === side && comment.firstLine <= line && line < comment.lastLine);

/** Whether a Stacked row carries the mark: a box covers either of its numbers, or runs across it. */
export const marked = (marks: Marks, row: Row): boolean =>
  covers(marks.boxes, "old", row.old) || covers(marks.boxes, "new", row.new) || marks.crossed.has(row);

/** A box line as the Diff's list holds it: a box, and which of its entries this stop is. */
export interface BoxLine {
  box: Box;
  at: number;
}

/** The Markdown every box body is laid out through: one layout for the Diff's boxes, which keeps
 * each body's rows for the width and the wrap it was laid at. */
const bodies: Lay = markdownLines();

/** The columns a framed box spends on its two bars and the space after the first one. */
const FRAME_COLUMNS = 3;

/** The narrowest pane a box still draws its bars and rules in. A narrower one shows the words alone,
 * so a row never loses text to a border it has no room for. */
const FRAME_MIN = 5;

/** Who wrote an entry, as its head says it: the owner at the keyboard reads `you`. */
const whoOf = (entry: BoxEntry): string => (ownerWrote(entry.author) ? "you" : entry.author);

/** What a folded box shows of its body: the first line it says. */
const opening = (body: string): string => body.trim().split("\n")[0] ?? "";

/** One entry of a box as it is drawn: its head, the rows its body takes, the rules that open and close
 * the box, and the rows the Diff's line list measures and draws it by. */
interface Rows {
  /** Whether the box's bars and rules are drawn, which a pane too narrow for them leaves out. */
  framed: boolean;
  /** Who wrote the entry, as the head opens: `you`, `agent`, a GitHub login. */
  who: string;
  /** The head's rest: the age, `resolved`, `GitHub`, and — folded — the first line of the body. */
  rest: string;
  body: readonly Line[];
  /** Whether a rule opens the box above this entry, and one closes it under it. */
  opens: boolean;
  closes: boolean;
  /** The rows this line takes on the pane, its rules and its body's rows included. */
  height: number;
}

/** What `now` makes of a moment, as every screen says an age. */
const aged = (when: Date, now: number): string => ago(when, now);

/** One box line's rows: the marks its head carries, then the body laid out for the columns the box
 * leaves it. A folded box is its head alone, the first line of the body on it. */
function rowsOf(line: BoxLine, frame: Frame, columns: number, wrap: boolean, now: number): Rows {
  const { box, at } = line;
  const entry = box.entries[at]!;
  const framed = columns >= FRAME_MIN;
  const width = Math.max(0, columns - (framed ? FRAME_COLUMNS : 0));
  const marks = [
    aged(entry.createdAt, now),
    box.comment.resolved && at === 0 ? "resolved" : null,
    box.comment.kind === "github" && at === 0 ? "GitHub" : null,
    box.folded ? opening(entry.body) : null,
  ].filter((mark): mark is string => mark !== null && mark !== "");
  const who = `${box.folded ? `${FOLD.closed} ` : ""}${whoOf(entry)}`;
  const rest = marks.length === 0 ? "" : ` · ${marks.join(" · ")}`;
  if (box.folded) return { framed, who, rest, body: [], opens: false, closes: false, height: 1 };
  const body = bodies(frame, entry.body.trim(), width, wrap).lines;
  const opens = at === 0;
  const closes = at === box.entries.length - 1;
  return { framed, who, rest, body, opens, closes, height: (opens ? 1 : 0) + 1 + body.length + (closes ? 1 : 0) };
}

/** How many rows a box line takes on a patch pane `columns` wide. */
export const boxHeight = (line: BoxLine, frame: Frame, columns: number, wrap: boolean, now: number): number =>
  rowsOf(line, frame, columns, wrap, now).height;

/** One of the box's rules: its corner, the line across, and its other corner. */
function drawRule(frame: Frame, inner: Rect, y: number, ends: [string, string], style: number): void {
  const across = Math.max(0, inner.columns - 2);
  text(frame, inner.x, y, `${ends[0]}${"─".repeat(across)}${ends[1]}`, style, inner);
}

/**
 * Draws one box line at `y`, cut to the patch pane `inner`: the rule that opens the box, the entry's
 * head with its author standing out of the age beside it, the body under it, and the rule that closes
 * the box. `tone` gives every row the band the cursor's line wears, as the code rows around it.
 */
export function drawBox(
  frame: Frame,
  inner: Rect,
  line: BoxLine,
  y: number,
  now: number,
  wrap: boolean,
  tone: (input: StyleInput) => number,
): void {
  const rows = rowsOf(line, frame, inner.columns, wrap, now);
  const muted = tone(frame.theme.muted);
  const content: Rect = {
    x: inner.x + (rows.framed ? 2 : 0),
    y: y + (rows.opens ? 1 : 0),
    columns: Math.max(0, inner.columns - (rows.framed ? FRAME_COLUMNS : 0)),
    rows: 1,
  };
  if (rows.opens) drawRule(frame, inner, y, ["╭", "╮"], muted);
  // The bars run down the head and the body: one box, its entries separated by their heads alone.
  const bodyRows = rows.body.length;
  if (rows.framed) {
    for (let row = content.y; row < content.y + 1 + bodyRows; row++) {
      text(frame, inner.x, row, "│", muted, inner);
      text(frame, inner.x + inner.columns - 1, row, "│", muted, inner);
    }
  }
  const who = truncate(rows.who, content.columns);
  const rest = truncate(rows.rest, Math.max(0, content.columns - widthOf(who)));
  text(frame, content.x, content.y, who, tone({ bold: true }), content);
  text(frame, content.x + widthOf(who), content.y, rest, muted, content);
  if (bodyRows > 0) {
    drawLines(frame, { ...content, y: content.y + 1, rows: bodyRows }, rows.body, 0);
  }
  if (rows.closes) drawRule(frame, inner, content.y + 1 + bodyRows, ["╰", "╯"], muted);
}
