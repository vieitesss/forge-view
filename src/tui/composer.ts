// The Note composer: the box `c` opens over the Diff, where the owner writes the body of a Note. A
// Note is written on a range of the patch's lines, so the box is titled with them and holds every
// key while it is open: `enter` breaks the line, `ctrl+s` writes the body to the store, and `esc`
// throws it away. The lines the body takes are the composer's own — `enter` and a paste are the only
// keys that make one — and the caret steps through them as it steps through a shell line.

import { clusterAt, clusterEnd, createTextEditing, text, widthOf, wrap, type Frame, type Key, type Rect } from "tui";

import type { NoteAnchor } from "../notes.ts";
import { spacesForTabs, stretchStarts } from "./cells.ts";
import { drawFloatingBox } from "./chrome.ts";
import type { HelpSection } from "./screen.ts";
import { EVERYWHERE } from "./screen.ts";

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

/** What the footer says while the composer holds the page, and while `?` says it in full. */
export const COMPOSER_LINE = "enter new line · ctrl+s save · esc discard";

/** The composer's keys: the three the box itself answers, and the two the app keeps under it. */
export const COMPOSER_SECTIONS: readonly HelpSection[] = [
  {
    name: "Note composer",
    entries: [
      ["enter", "start a new line"],
      ["ctrl+s", "write what the box is for"],
      ["esc", "discard it and close the box"],
    ],
  },
  {
    name: EVERYWHERE,
    entries: [
      ["?", "this help (? or esc closes it)"],
      ["ctrl-c", "quit"],
    ],
  },
];

/** What `ctrl+s` writes, as the Diff answers it through `src/notes.ts`: a new Note on the anchor the box
 * was opened at, a reply to a Note, or a new body for a Note or for one of its replies. */
export type ComposeSave =
  | { kind: "note"; anchor: NoteAnchor }
  | { kind: "reply"; note: number }
  | { kind: "editNote"; note: number }
  | { kind: "editReply"; reply: number };

/** A Note being written: what the box says it is writing, the body so far, where the caret stands in
 * that body in characters from its start, and what the last save refused it for. */
export interface Composer {
  /** The box's border: the lines it is about and the one thing it writes. */
  title: string;
  save: ComposeSave;
  body: string;
  caret: number;
  error: string | null;
}

/** A composer titled `title`, its caret at the start of an empty body — or at the end of the body it
 * was opened on to change. */
export const startComposer = (title: string, save: ComposeSave, body = ""): Composer => ({ title, save, body, caret: body.length, error: null });

/** What a key did to the composer: it took it and the body is as it left it, it saved the body, it
 * discarded it, or the key is the app's — `?` opens the help the composer's own keys are read in,
 * and `ctrl-c` quits from anywhere. */
export type ComposeAnswer = "taken" | "save" | "discard" | false;

/**
 * The composer's keys: it holds every key while it is open, the mouse included, so nothing typed in
 * a body moves the Diff under it. `enter` and a paste are the two that make a line — a `tui` edit
 * refuses to — and every key the body's own editing does not answer is taken and does nothing.
 */
export function composeKey(composer: Composer, key: Key): ComposeAnswer {
  const plain = !key.ctrl && !key.alt;
  if (key.name === "escape") return "discard";
  if (key.ctrl && !key.alt && key.text === "s") return "save";
  if (plain && key.text === "?") return false;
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
function insertBody(composer: Composer, words: string): void {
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

/** What a box's border names the lines it is about by: `src/claims.ts line 3`, `src/claims.ts lines 3–4`. */
export const linesNamed = (path: string, firstLine: number, lastLine: number): string =>
  `${path} ${firstLine === lastLine ? `line ${firstLine}` : `lines ${firstLine}–${lastLine}`}`;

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
 * and the caret where it stands in it.
 */
export function drawComposer(frame: Frame, box: Rect, composer: Composer): void {
  const { styles } = frame;
  const inner = drawFloatingBox(frame, box, { title: composer.title, note: composer.error ?? "" }, box);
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
  for (let i = top; i < Math.min(rows.length, top + inner.rows); i++) {
    text(frame, inner.x, inner.y + i - top, rows[i]!.text, plain, inner);
  }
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
