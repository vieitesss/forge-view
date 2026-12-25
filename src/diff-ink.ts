// The Diff's code colours: one file's patch highlighted a hunk at a time. `src/highlight.ts` owns
// the highlighter and the tokens; what a row of a patch is drawn with — and which side of the patch
// it is on — is the Diff's own reading of them.
//
// A file may be larger than a frame can tokenise: the first frame of a generated 10,000-line file
// would freeze the front end if it read every hunk. So a hunk is read a piece at a time, carried by the
// grammar state the piece before it left, and a frame reads only as far past what it draws as its
// budget allows. What it cannot reach this frame is drawn as it was, and the draw comes again.

import type { Row } from "./diff.ts";
import { highlightChunk, languageOf, type Chunk, type Token } from "./highlight.ts";

/** What each row of one file's patch is drawn with, by the side of the patch it is on: a context
 * row faces itself on both, a removal is on the old side alone, an addition on the new one. */
export interface Ink {
  readonly old: ReadonlyMap<Row, readonly Token[]>;
  readonly new: ReadonlyMap<Row, readonly Token[]>;
  /** True when the rows this frame asked for are not all tokenised yet: the next frame reads on. */
  pending: boolean;
}

/** How many lines one frame tokenises at most, across every hunk it shows: a pane's worth at the
 * price a warm grammar charges, so a hunk larger than a pane never holds the frame for long. */
export const FRAME_LINES = 120;

/** How many of those lines one chunk holds: the grammar state carried between chunks is what lets a
 * frame stop after any of them, so the chunks stay small enough to be a frame's whole cost. A page
 * reads one of them a turn (`inkDiffs`), because a request behind it waits a turn. */
export const PIECE = 24;

/** How long a frame's tokenising may take, in milliseconds, whatever `FRAME_LINES` leaves of its
 * budget: what keeps a frame short on a machine slower than the one the line count was picked on. */
export const FRAME_MS = 20;

/** Lines past the pane's own that a frame reads ahead, so a key that scrolls a row or two finds the
 * rows under it already coloured. */
const MARGIN = 40;

/** The grammar state one piece of a block leaves for the next: `highlightChunk`'s own. */
export type Continuation = Parameters<typeof highlightChunk>[2];

/** One hunk read in pieces: the rows of each side, where each row sits in its side, how far the
 * tokenising reached, and the state the rest of that side starts from. */
interface Hunk {
  readonly oldRows: readonly Row[];
  readonly newRows: readonly Row[];
  readonly oldIndex: ReadonlyMap<Row, number>;
  readonly newIndex: ReadonlyMap<Row, number>;
  oldDone: number;
  newDone: number;
  oldState: Continuation;
  newState: Continuation;
}

/** One file's ink and the hunks it is read from: what the cache keeps until the rows it was built from go. */
interface FileInk {
  readonly ink: Ink;
  readonly old: Map<Row, readonly Token[]>;
  readonly new: Map<Row, readonly Token[]>;
  /** The hunk each row belongs to: a context row is in its hunk's both sides. */
  readonly hunkOf: ReadonlyMap<Row, Hunk>;
}

/** The ink built so far, by the rows it was built from and the path they belong to: a view's rows
 * never change, and the entry goes when the view's own array does. */
const built = new WeakMap<readonly Row[], Map<string, FileInk>>();

/** How many lines this module has tokenised, one per line read: a frame that draws the pane's rows
 * says the pane's number, and the first frame of a 10,000-line file used to say ten thousand. */
let tokenised = 0;

/** The lines tokenised so far, which the TUI's Diff tests count to tell a frame bounded by its budget
 * from one that reads the whole hunk: a clock would only say how fast the machine is. */
export const tokenisedLines = (): number => tokenised;

/** How many lines the frame asks for, and how far past them it reads when the budget allows. */
interface Reach {
  old: number;
  new: number;
  oldWant: number;
  newWant: number;
}

/**
 * `rows` — one file's patch — as the tokens each of its rows is drawn with, or null while the
 * highlighter is still loading, and null for a path nothing highlights.
 *
 * `wanted` is the rows the frame draws: only the hunks they are on are read, only as far past them
 * as `MARGIN`, and only as far as `budget` lines of a frame's reach. The ink is the file's, kept
 * between frames, so a hunk read once is not read again; `pending` says the frame asked for more
 * than it could have.
 *
 * A hunk is highlighted as two blocks of continuous text: the old file's context and removed lines,
 * and the new file's context and added lines. Tokenised line by line, a line that continues a
 * comment or a string the lines above it opened would come out as operators and identifiers; read as
 * a block, it is the comment or the string it is part of, as far as the hunk shows them. A block too
 * large for one frame keeps that reading across its pieces through the grammar state they pass on.
 */
export function inkFor(path: string, rows: readonly Row[], wanted: readonly Row[] = rows, budget: number = FRAME_LINES): Ink | null {
  if (languageOf(path) === null) return null;
  let files = built.get(rows);
  if (files === undefined) {
    files = new Map();
    built.set(rows, files);
  }
  let file = files.get(path);
  if (file === undefined) {
    file = read(rows);
    files.set(path, file);
  }

  // Where the frame's rows ask each hunk to reach, on each side: the line itself, and the margin.
  const reach = new Map<Hunk, Reach>();
  for (const row of wanted) {
    const hunk = file.hunkOf.get(row);
    if (hunk === undefined) continue;
    const at = reach.get(hunk) ?? { old: 0, new: 0, oldWant: 0, newWant: 0 };
    const oldAt = hunk.oldIndex.get(row);
    if (oldAt !== undefined) {
      at.old = Math.max(at.old, oldAt + 1);
      at.oldWant = Math.max(at.oldWant, oldAt + 1 + MARGIN);
    }
    const newAt = hunk.newIndex.get(row);
    if (newAt !== undefined) {
      at.new = Math.max(at.new, newAt + 1);
      at.newWant = Math.max(at.newWant, newAt + 1 + MARGIN);
    }
    reach.set(hunk, at);
  }

  let left = budget;
  let pending = false;
  const started = performance.now();
  let ran = false;
  // What the frame draws first, then the margin: a tight budget buys the pane before the read-ahead.
  for (const ahead of [false, true]) {
    for (const [hunk, at] of reach) {
      for (const side of ["old", "new"] as const) {
        const hunkRows = side === "old" ? hunk.oldRows : hunk.newRows;
        const goal = side === "old" ? (ahead ? at.oldWant : at.old) : ahead ? at.newWant : at.new;
        const target = Math.min(goal, hunkRows.length);
        // One chunk of `PIECE` at a time, and only while the frame has budget and time for it: a
        // hunk too large for both keeps what it read and the draw asks for the next frame.
        while (target > (side === "old" ? hunk.oldDone : hunk.newDone)) {
          if (left <= 0 || (ran && performance.now() - started >= FRAME_MS)) {
            pending = true;
            break;
          }
          const taken = advance(path, file, hunk, side, target, Math.min(left, PIECE));
          if (taken === null) {
            // The language is still loading: the draw asks to be redrawn when it lands, as before.
            file.ink.pending = false;
            return null;
          }
          if (taken === 0) break;
          ran = true;
          left -= taken;
        }
      }
    }
  }
  file.ink.pending = pending;
  return file.ink;
}

/** Reads one piece of a block: `lines` read on from `state`, and once more from the grammar's start
 * when it refuses the state the lines above left. A piece nothing can read is left plain and carries
 * no state on, so the piece after it starts from the grammar's own state, never from a stale one;
 * `read` is false for it. Null while the highlighter is still loading the language. */
export function readPiece(path: string, lines: readonly string[], state: Continuation): (Chunk & { readonly read: boolean }) | null {
  const text = lines.join("\n");
  let chunk = highlightChunk(path, text, state);
  if (chunk === null) return null;
  if (chunk.tokens.length < lines.length && state !== null) chunk = highlightChunk(path, text, null);
  if (chunk === null) return null;
  const read = chunk.tokens.length === lines.length;
  return { tokens: chunk.tokens, state: read ? chunk.state : null, read };
}

/** Reads up to `budget` more lines of one side of `hunk` toward `goal`, into the file's ink: how many
 * it took, or null while the highlighter is still loading the language. A piece the grammar cannot read
 * is taken too — the read has to move past it — and is left plain. */
function advance(path: string, file: FileInk, hunk: Hunk, side: "old" | "new", goal: number, budget: number): number | null {
  const rows = side === "old" ? hunk.oldRows : hunk.newRows;
  const done = side === "old" ? hunk.oldDone : hunk.newDone;
  const take = Math.max(0, Math.min(budget, goal - done));
  if (take === 0) return 0;
  const piece = rows.slice(done, done + take);
  const state = side === "old" ? hunk.oldState : hunk.newState;
  const step = readPiece(path, piece.map((row) => row.text), state);
  if (step === null) return null;
  // A piece nothing could read is drawn plain and is not counted as read: what the frame's budget says
  // it bought is lines the grammar answered for. It still moves the read on, so the frame cannot ask
  // for it again, and the piece after it starts from the grammar's own state, not from a stale one.
  if (step.read) {
    const into = side === "old" ? file.old : file.new;
    piece.forEach((row, at) => into.set(row, step.tokens[at] ?? []));
    tokenised += take;
  }
  if (side === "old") {
    hunk.oldDone = done + take;
    hunk.oldState = step.state;
  } else {
    hunk.newDone = done + take;
    hunk.newState = step.state;
  }
  return take;
}

/** `rows` split into the hunks the patch holds, each with the rows of its two sides and where each
 * sits in them: what the file's ink is read from. */
function read(rows: readonly Row[]): FileInk {
  const hunkOf = new Map<Row, Hunk>();
  let oldRows: Row[] = [];
  let newRows: Row[] = [];
  const close = (): void => {
    if (!oldRows.length && !newRows.length) return;
    const hunk: Hunk = {
      oldRows,
      newRows,
      oldIndex: new Map(oldRows.map((row, at) => [row, at])),
      newIndex: new Map(newRows.map((row, at) => [row, at])),
      oldDone: 0,
      newDone: 0,
      oldState: null,
      newState: null,
    };
    for (const row of oldRows) hunkOf.set(row, hunk);
    for (const row of newRows) hunkOf.set(row, hunk);
    oldRows = [];
    newRows = [];
  };
  for (const row of rows) {
    if (row.kind === "hunk") close();
    else if (row.kind !== "note") {
      if (row.kind !== "add") oldRows.push(row);
      if (row.kind !== "del") newRows.push(row);
    }
  }
  close();
  const old = new Map<Row, readonly Token[]>();
  const fresh = new Map<Row, readonly Token[]>();
  return { ink: { old, new: fresh, pending: false }, old, new: fresh, hunkOf };
}
