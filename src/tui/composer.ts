// The Note composer: the box `c` opens over the Diff, where the owner writes the body of a Note. A
// Note is written on a range of the patch's lines, so the box is titled with them and holds every
// key while it is open: `enter` breaks the line, `ctrl+s` writes the body to the store, and `esc`
// throws it away. The lines the body takes are the composer's own — `enter` and a paste are the only
// keys that make one — and the caret steps through them as it steps through a shell line.

import { truncate, clusterAt, clusterEnd, createTextEditing, text, widthOf, wrap, type Frame, type Key, type Rect } from "tui";

import type { NoteDraft } from "../notes.ts";
import { borderRoom, drawFloatingBox } from "./chrome.ts";
import type { PaneSink } from "./encode.ts";

/** The edits a line of the body answers to: the arrows, Home/End, a word at a time, and the ctrl and
 * alt bindings `tui` names (see `docs/tui-keymap.md`). An edit never breaks a line: the body's lines
 * are the composer's own. */
const { edit: editText } = createTextEditing();

/** The smallest pane the composer writes in: below it `c` does nothing at all, as a box with no room
 * for a body draws nothing and holds no key. */
const LEAST_COLUMNS = 12;
const LEAST_ROWS = 4;

/** What the box says to a save with nothing typed: the store refuses the body, and the box stays
 * open on the words so the owner does not lose what it was opened on to a stray `ctrl+s`. */
export const NEEDS_BODY = "write something first";

/** What the footer says while the composer holds the page. */
export const COMPOSER_LINE = "enter new line · ctrl+s save · esc discard";

/** What `ctrl+s` writes, as the Diff answers it through `src/notes.ts`: a new Note on the draft the
 * box was opened at, a reply to a Note, or a new body for a Note or for one of its replies. */
export type ComposeSave =
  | { kind: "note"; draft: NoteDraft }
  | { kind: "reply"; note: number }
  | { kind: "editNote"; note: number }
  | { kind: "editReply"; reply: number };

/** A Note being written: what the box says it is writing, the body so far, where the caret stands in
 * that body in characters from its start, and what the last save refused it for. */
export interface Composer extends Composing {
  save: ComposeSave;
}

/** What a composer holds and draws, whether the work its body does is a Note or a Debug comment: the
 * words on its border, the body, where the caret stands in it, and what the last save refused it for. */
export interface Composing {
  /** The box's border: what it is about and the one thing it writes. */
  title: ComposeTitle;
  body: string;
  caret: number;
  error: string | null;
}

/** What a box's border names: the words it starts with, and the file and the lines the write is about
 * — `Note on src/claims.ts line 3`, `Reply on src/claims.ts lines 3–4`. The path is kept apart from
 * the words so a narrow box can give it way and never the lines. A box about no file's lines, as a
 * Debug comment is, leaves both out and names neither. */
export interface ComposeTitle {
  lead: string;
  path?: string;
  firstLine?: number;
  lastLine?: number;
}

/** A composer titled `title`, its caret at the start of an empty body — or at the end of the body it
 * was opened on to change. */
export const startComposer = (title: ComposeTitle, save: ComposeSave, body = ""): Composer => ({ title, save, body, caret: body.length, error: null });

/** What a key did to the composer: it took it and the body is as it left it, it saved the body, it
 * discarded it, or the key is the app's — `ctrl-c` quits from anywhere. */
export type ComposeAnswer = "taken" | "save" | "discard" | false;

/**
 * The composer's keys: it holds every key while it is open, the mouse included, so nothing typed in
 * a body moves the Diff under it. `enter` and a paste are the two that make a line — a `tui` edit
 * refuses to — and every key the body's own editing does not answer is taken and does nothing. A box
 * whose `enter` saves answers that key before the body sees it.
 */
export function composeKey(composer: Composing, key: Key): ComposeAnswer {
  if (key.name === "escape") return "discard";
  if (key.ctrl && !key.alt && key.text === "s") return "save";
  if (key.ctrl && !key.alt && key.text === "c") return false;
  if (key.name === "enter") {
    insertBody(composer, "\n");
    return "taken";
  }
  // A paste keeps its lines: an edit of the text would flatten them into spaces, and a Note's body is
  // written in lines.
  if (key.name === "paste") {
    insertBody(composer, key.text.replaceAll("\r\n", "\n").replaceAll("\r", "\n"));
    return "taken";
  }
  const edit = editText({ value: composer.body, cursor: composer.caret }, key);
  if (edit !== null) {
    composer.body = edit.value;
    composer.caret = edit.cursor;
    // A body the owner is writing has no refusal standing against it any more.
    if (edit.reason === "input-change") composer.error = null;
  }
  return "taken";
}

/** `words` put in at the caret, which moves past them. */
function insertBody(composer: Composing, words: string): void {
  const at = Math.max(0, Math.min(composer.caret, composer.body.length));
  composer.body = composer.body.slice(0, at) + words + composer.body.slice(at);
  composer.caret = at + words.length;
  composer.error = null;
}

/** The box the composer takes on the Diff's pane: the pane entire, since it holds every key while it
 * is open, or none when the pane is too small to type a body in and read the title by. */
export function composerBox(pane: Rect): Rect | null {
  return pane.columns < LEAST_COLUMNS || pane.rows < LEAST_ROWS ? null : { ...pane };
}

/**
 * The box a Debug comment takes of `body`: its bottom rows, as wide as it, so the frame the owner is
 * describing stays in view above the remark they are writing about it. None when the body has no room
 * for a box and the row of that frame the box would leave, as a pane has none.
 */
export function remarkBox(body: Rect): Rect | null {
  if (body.columns < LEAST_COLUMNS || body.rows < LEAST_ROWS + 1) return null;
  const rows = Math.min(body.rows - 1, LEAST_ROWS + 3);
  return { x: body.x, y: body.y + body.rows - rows, columns: body.columns, rows };
}

/** The lines a range is named by: `line 3`, or `lines 3–4`. The composer's border and the Diff's
 * anchor row name a range the same way. */
export const linesNamed = (firstLine: number, lastLine: number): string =>
  firstLine === lastLine ? `line ${firstLine}` : `lines ${firstLine}–${lastLine}`;

/** What a box's border names the lines it is about by, in the `columns` it has for its title:
 * `src/claims.ts line 3`, `…/modules/hydrate.ts lines 3–4`. */
export const titleOf = (title: ComposeTitle, columns: number): string => {
  const { lead, path, firstLine, lastLine } = title;
  const lines = firstLine === undefined || lastLine === undefined ? "" : linesNamed(firstLine, lastLine);
  const room = columns - widthOf(`${lead} `) - (lines === "" ? 0 : widthOf(` ${lines}`));
  // A border with no room for a path at all says the words and the lines, without the gap it left.
  return [lead, path === undefined ? "" : pathWithin(path, room), lines].filter(Boolean).join(" ");
};

/**
 * `path` in the `columns` a title has left for it: whole while it fits, and otherwise from its deepest
 * folder down, so `…/modules/hydrate.ts` still names the file `hydrate-orchestrator/modules/hydrate.ts`
 * is. A name too long even on its own is cut the way a label too long for its pane is.
 */
function pathWithin(path: string, columns: number): string {
  if (widthOf(path) <= columns) return path;
  const parts = path.split("/");
  for (let keep = parts.length - 1; keep > 0; keep--) {
    const from = `…/${parts.slice(parts.length - keep).join("/")}`;
    if (widthOf(from) <= columns) return from;
  }
  return truncate(parts.at(-1) ?? path, columns);
}

/**
 * `text` with each tab a space, as `wrap` reads it: a wrapped row is measured and drawn with spaces,
 * so a token's tab is looked for and drawn as the space it became. A tab is one character and one
 * cell either way, so an index into the expanded text is an index into the line's own characters.
 */
export const spacesForTabs = (text: string): string => (text.includes("\t") ? text.replaceAll("\t", " ") : text);

/**
 * Where each of `stretches` — a wrapped row's rows, in order — starts in `text`, in characters. The
 * wrap drops the space it breaks at and any spaces it ends a row with, and turns a tab into a space,
 * so each row is found from where the one before it ended; a row the text does not hold (−1) has no
 * place in it, and the caller draws it as it is.
 */
export function stretchStarts(text: string, stretches: readonly string[]): number[] {
  const source = spacesForTabs(text);
  const starts: number[] = [];
  let from = 0;
  for (const stretch of stretches) {
    const at = source.indexOf(stretch, from);
    starts.push(at);
    if (at >= 0) from = at + stretch.length;
  }
  return starts;
}

/** One row of a body as the box draws it: the stretch of a line it holds, and the character in the
 * body that stretch starts at. */
interface BodyRow {
  text: string;
  at: number;
}

/** The rows `body` takes on `columns`: every line of it wrapped at the box's edge, its blank lines
 * included as the empty rows they are and every one of them with where it starts in the body. */
function bodyRows(body: string, columns: number): BodyRow[] {
  const rows: BodyRow[] = [];
  let from = 0;
  for (const line of body.split("\n")) {
    const stretches = wrap(line, columns);
    if (!stretches.length) rows.push({ text: "", at: from });
    const starts = stretchStarts(line, stretches);
    for (const [i, stretch] of stretches.entries()) rows.push({ text: stretch, at: from + (starts[i] ?? -1) });
    from += line.length + 1;
  }
  return rows;
}

/**
 * The composer drawn in `box`: its title and what the last save said on the borders, the body under
 * them from its first row — or from the row that keeps the caret on the box once the body is longer —
 * and the caret where it stands in it. An empty body says `placeholder` where the first row of it
 * would be, so a box opened on nothing says what it is for.
 */
export function drawComposer(frame: Frame, box: Rect, composer: Composing, placeholder = "", log?: PaneSink): void {
  const { styles } = frame;
  const error = composer.error ?? "";
  // The border's note takes its columns first, so the title is measured against what is left: a narrow
  // box shortens the path and never the lines the Note is written on.
  const { title: room } = borderRoom(box, error);
  // The box a Debug comment reads: what stands over the screen holding the keys, and the title it says
  // it is writing, as its border draws it.
  log?.open("note", box, { bd: "s", t: titleOf(composer.title, room) });
  const inner = drawFloatingBox(frame, box, { title: titleOf(composer.title, room), note: error }, box);
  if (inner.columns <= 0 || inner.rows <= 0) return;
  const plain = styles.style({});
  // The body as the box measures it: a tab is one cell and one character, so its rows and the
  // caret's place in them are read from one text.
  const body = spacesForTabs(composer.body);
  const rows = bodyRows(body, inner.columns);
  const caret = Math.max(0, Math.min(composer.caret, body.length));
  // The row the caret stands on is the last one that starts at or before it; the box shows its first
  // rows, or the window that holds the caret once it is past them.
  let on = 0;
  for (const [i, row] of rows.entries()) {
    if (row.at >= 0 && row.at <= caret) on = i;
  }
  const top = on < inner.rows ? 0 : on - inner.rows + 1;
  // An empty body says what the box is for, in the place the body's first row would take: the caret's
  // block draws over its first cell, as it does over a body's own first letter.
  if (body === "" && placeholder !== "") {
    text(frame, inner.x, inner.y, truncate(placeholder, inner.columns), styles.style(frame.theme.muted), inner);
  }
  for (let i = top; i < Math.min(rows.length, top + inner.rows); i++) {
    text(frame, inner.x, inner.y + i - top, rows[i]!.text, plain, inner);
    // The rows the box shows of the body, in the window its caret is in, as a Debug comment reads them.
    log?.line(rows[i]!.text);
  }
  // The row the caret stands on and the body's scroll, in rows from the box's first, as the file
  // writes them.
  log?.at({ cur: on - top, sc: top });
  const row = rows[on]!;
  const x = inner.x + widthOf(body.slice(row.at < 0 ? caret : row.at, caret));
  const y = inner.y + on - top;
  if (caret < body.length && body[caret] !== "\n") {
    // The character under the caret keeps its own cells, both of them for a wide one.
    const end = clusterEnd(clusterAt(body, caret));
    text(frame, x, y, body.slice(caret, end), styles.style({ inverse: true }), inner);
  } else {
    // Past the row's end, and on a line's break, the block stands where the next letter goes.
    text(frame, x, y, "▉", styles.style(frame.theme.muted), inner);
  }
}
