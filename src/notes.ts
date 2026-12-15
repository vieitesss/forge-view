// Notes: what the owner and an agent write on a pull request's lines, and the replies under them.
// A Note is durable owner state in the store and never reaches GitHub (ADR 0009). This module owns
// what a Note means — who may write, edit, delete or resolve one, and the `n12` id callers show —
// and the store owns the rows. Placing a Note, and an inline GitHub Comment, against a pull request's
// patch joins it here: the Diff reads Notes and GitHub Comments from this one module.

import { rowsOf } from "./diff.ts";
import { GHOST_AUTHOR, type ChangedFile, type ItemDetail } from "./github/index.ts";
import { pullRequestSubject } from "./repo-id.ts";
import type { Store } from "./store/index.ts";

/** Which side of a Diff a line belongs to: the file as it was, or as the change leaves it. */
export type NoteSide = "old" | "new";

/** A Note's Anchor: the commit its right side was written on, a pull request's base marker, or a
 * Local branch's working tree. */
export type NoteAnchor = string;

/** What a Note hangs on: a pull request (`owner/name#123`) or a Local branch (`owner/name@branch`). */
export type NoteSubject = string;

/** The old side of a pull request's whole Diff is the pull request's base, which has no one commit. */
export const BASE_ANCHOR: NoteAnchor = "base";

/** A Local branch's working tree is what its Notes are anchored to while they are uncommitted. */
export const WORKING_TREE_ANCHOR: NoteAnchor = "working tree";

/** Who wrote a Note or a reply: the owner at the keyboard, or an agent through `fv`. */
export type NoteAuthor = "owner" | "agent";

/**
 * Where a Note sits in a Diff: the path, side and line range it was written on, and the text of
 * those lines, which is what says later whether it still stands there.
 */
export interface NoteLocation {
  path: string;
  side: NoteSide;
  firstLine: number;
  lastLine: number;
  /** The text of the lines `firstLine` to `lastLine`, one entry each. */
  lines: string[];
}

/** An answer under a Note. */
export interface NoteReply {
  id: number;
  noteId: number;
  author: NoteAuthor;
  body: string;
  createdAt: Date;
  updatedAt: Date;
}

/** What a caller writes: the Anchor and where the Note sits. */
export interface NoteDraft {
  anchor: NoteAnchor;
  location: NoteLocation;
}

/** A Note with the replies under it, oldest first. */
export interface Note {
  /** The store's own id; callers show it as `n12` (`noteId`). */
  id: number;
  repo: string;
  /** What the Note hangs on: a pull request or a Local branch. */
  subject: NoteSubject;
  anchor: NoteAnchor;
  location: NoteLocation;
  author: NoteAuthor;
  body: string;
  resolved: boolean;
  createdAt: Date;
  updatedAt: Date;
  replies: NoteReply[];
}

/**
 * What a caller asks for when it writes a Note: its Subject, Anchor and place, who is writing and what
 * it says. The rest — the id, the flag and the times — is the store's.
 */
export interface NewNote extends NoteDraft {
  subject: NoteSubject;
  author: NoteAuthor;
  body: string;
}

/**
 * What writing a Note or a reply did: the Note as it now stands, or the refusal a caller turns into a
 * message, as a `PinOutcome` is. `untracked`: the repository is outside the Allowlist. `not-yours`: the
 * owner may edit or delete only what the owner wrote, a Note or a reply. `unknown`: no row has that id.
 */
export type NoteWrite =
  | { outcome: "written"; note: Note }
  | { outcome: "deleted" }
  | { outcome: "untracked" }
  | { outcome: "empty-body" }
  | { outcome: "unknown" }
  | { outcome: "not-yours" };

/** What answering or resolving a Note did. Either may do it to any Note, so neither judges whose row
 * it is: a body that says nothing and an id the store has not got are all that stop them. */
export type NoteAnswer = Extract<NoteWrite, { outcome: "written" } | { outcome: "empty-body" } | { outcome: "unknown" }>;

/** A Note's id as the TUI and `fv` show it: `n12`. */
export const noteId = (id: number): string => `n${id}`;

/** The Note id a caller typed, or null when it is not one: `n12`, and not `12`, `n0`, `n12x` or a number
 * past what the store can count, which rounding would echo as another id. */
export const parseNoteId = (text: string): number | null => {
  const digits = /^n([1-9][0-9]*)$/.exec(text)?.[1];
  if (digits === undefined) return null;
  const id = Number(digits);
  return Number.isSafeInteger(id) ? id : null;
};

/** What a caller wrote, when it says anything: a whitespace-only body is neither a Note nor a reply. */
const said = (body: string): boolean => body.trim() !== "";

/**
 * Whether the owner at the keyboard may edit or delete what an entry says. Only the owner's own rows
 * are the owner's: an agent replies, resolves and reopens, and its rows stay as it wrote them.
 */
export const ownerWrote = (author: string): boolean => author === "owner";

/**
 * Writes a Note on a pull request's lines, refusing a body that says nothing and a repository outside
 * the Allowlist. The Note goes back as the store now holds it.
 */
export function createNote(store: Store, note: NewNote): NoteWrite {
  if (!said(note.body)) return { outcome: "empty-body" };
  const written = store.createNote(note);
  return written === null ? { outcome: "untracked" } : { outcome: "written", note: written };
}

/** One Subject's Notes, oldest first, each with the replies under it oldest first. */
export const notesFor = (store: Store, subject: NoteSubject): Note[] => store.notesOn(subject);

/** One pull request's Notes, oldest first, each with the replies under it oldest first. */
export const notesOn = (store: Store, repo: string, number: number): Note[] => notesFor(store, pullRequestSubject(repo, number));

/**
 * Whether a Note or a GitHub Comment is an open Note: a Note the owner still has to handle, which a
 * resolved one is not. A GitHub Comment is GitHub's to answer, so it never is one. The tab label reads
 * the store's Notes, which carry no `kind`; the Diff's tree reads the boxes it draws, which do.
 */
export const openNote = (entry: { kind?: string; resolved: boolean }): boolean => entry.kind !== GITHUB && !entry.resolved;

/**
 * Answers a Note. The owner at the keyboard and an agent through `fv` both may reply, so the author
 * says which one did. The Note goes back with the reply under it.
 */
export function reply(store: Store, id: number, body: string, author: NoteAuthor): NoteAnswer {
  if (!said(body)) return { outcome: "empty-body" };
  const written = store.addReply(id, author, body);
  return written === null ? { outcome: "unknown" } : { outcome: "written", note: written };
}

/**
 * Replaces what a Note says. The owner may edit only what the owner wrote, so a Note an agent wrote
 * is left as it stands; the replies under the Note stay.
 */
export function editNote(store: Store, id: number, body: string): NoteWrite {
  if (!said(body)) return { outcome: "empty-body" };
  const held = store.note(id);
  if (held === null) return { outcome: "unknown" };
  if (!ownerWrote(held.author)) return { outcome: "not-yours" };
  const written = store.editNote(id, body);
  return written === null ? { outcome: "unknown" } : { outcome: "written", note: written };
}

/**
 * Deletes a Note, and the replies under it go with it. The owner may delete only what the owner
 * wrote, so an agent's Note is left as it stands.
 */
export function deleteNote(store: Store, id: number): NoteWrite {
  const held = store.note(id);
  if (held === null) return { outcome: "unknown" };
  if (!ownerWrote(held.author)) return { outcome: "not-yours" };
  return store.deleteNote(id) ? { outcome: "deleted" } : { outcome: "unknown" };
}

/**
 * Replaces what a reply says, and the Note it hangs under goes back with the reply as it now stands.
 * The owner may edit only what the owner wrote, so a reply an agent wrote is left as it is.
 */
export function editReply(store: Store, id: number, body: string): NoteWrite {
  if (!said(body)) return { outcome: "empty-body" };
  const held = store.reply(id);
  if (held === null) return { outcome: "unknown" };
  if (!ownerWrote(held.author)) return { outcome: "not-yours" };
  const written = store.editReply(id, body);
  return written === null ? { outcome: "unknown" } : { outcome: "written", note: written };
}

/** Deletes one reply and leaves the Note it answered. The owner may delete only what the owner wrote. */
export function deleteReply(store: Store, id: number): NoteWrite {
  const held = store.reply(id);
  if (held === null) return { outcome: "unknown" };
  if (!ownerWrote(held.author)) return { outcome: "not-yours" };
  return store.deleteReply(id) ? { outcome: "deleted" } : { outcome: "unknown" };
}

const setResolved = (store: Store, id: number, resolved: boolean): NoteAnswer => {
  const written = store.setNoteResolved(id, resolved);
  return written === null ? { outcome: "unknown" } : { outcome: "written", note: written };
};
export const resolveNote = (store: Store, id: number): NoteAnswer => setResolved(store, id, true);

/** Opens a resolved Note again: either the owner or an agent may. */
export const reopenNote = (store: Store, id: number): NoteAnswer => setResolved(store, id, false);

/**
 * Where a Note stands in a Diff now: `inline` while the code it was written on still stands at those
 * lines and, for the old side, the Diff's old side is the Note's Anchor; `outdated` otherwise.
 */
export type NotePlacement = "inline" | "outdated";

/** The text a patch shows on one side, by line number: a hunk header and its note carry none. */
function sideLines(patch: string, side: NoteSide): Map<number, string> {
  const shown = new Map<number, string>();
  for (const row of rowsOf(patch)) {
    const line = side === "new" ? row.new : row.old;
    if (line !== null) shown.set(line, row.text);
  }
  return shown;
}

/**
 * What a pull request's current files show on one side of one file, by line number; null when the pull
 * request no longer changes that file, or GitHub renders no patch for it.
 */
function shownOn(files: ChangedFile[], path: string, side: NoteSide): Map<number, string> | null {
  const file = files.find((changed) => changed.path === path);
  return file === undefined || file.patch === null ? null : sideLines(file.patch, side);
}

/**
 * Places a Note against a Diff's current changed files and its old-side version: a right-side Note is
 * `inline` while that file's patch on the new side shows the same text at the same line numbers for
 * its whole range, whatever its Anchor; a left-side Note only places when the Diff's old side is its
 * Anchor, then applies the same text rule. A file the Diff no longer changes, or whose patch GitHub
 * does not render, means outdated. Nothing moves a Note to other lines: lines that moved are not lines
 * that still stand.
 */
export function placeNote(note: Note, files: ChangedFile[], oldVersion: NoteAnchor): NotePlacement {
  const { path, side, firstLine, lastLine, lines } = note.location;
  if (side === "old" && note.anchor !== oldVersion) return "outdated";
  const shown = shownOn(files, path, side);
  if (shown === null) return "outdated";
  for (let line = firstLine; line <= lastLine; line++) {
    if (shown.get(line) !== lines[line - firstLine]) return "outdated";
  }
  return "inline";
}

/**
 * The code a pull request's current files show at a range of lines on one side: what a Note's own
 * lines were, and what an inline GitHub Comment covers. Empty where the files show no such lines.
 */
export function linesOn(files: ChangedFile[], path: string, side: NoteSide, firstLine: number, lastLine: number): string[] {
  const shown = shownOn(files, path, side);
  if (shown === null) return [];
  const lines: string[] = [];
  for (let line = firstLine; line <= lastLine; line++) {
    const text = shown.get(line);
    if (text !== undefined) lines.push(text);
  }
  return lines;
}

/**
 * One of a pull request's Comments: a Note the store holds, or an inline GitHub Comment GitHub holds.
 * Both speak one side word — `old` or `new` — so a reader never has to know GitHub's `LEFT`
 * and `RIGHT`.
 */
export interface DiffComment {
  kind: "note" | "github";
  /** `n12` for a Note; `github` for a GitHub Comment, the id a write refuses. */
  id: string;
  /** The store's own id for a Note, which its reply, edit, delete and resolve take; null for a GitHub
   * Comment, which Forge View only reads. */
  note: number | null;
  /** The Note's Anchor; null for a GitHub Comment, which carries none. */
  anchor: NoteAnchor | null;
  /** Who wrote the body: `owner` or `agent` for a Note, a GitHub login for a GitHub Comment, `ghost`
   * when GitHub gave none. */
  author: string;
  path: string;
  side: NoteSide;
  firstLine: number;
  lastLine: number;
  /** The Note's lines no longer stand where it was written, or GitHub no longer places the GitHub
   * Comment on the Diff. An outdated GitHub Comment's lines are GitHub's, so its `lines` are empty. */
  outdated: boolean;
  resolved: boolean;
  /** A GitHub Comment's link on GitHub; null for a Note, which GitHub never sees. */
  url: string | null;
  /** A GitHub Comment is GitHub's to answer, so Forge View only reads it. */
  readOnly: boolean;
  /** The code the block covers: a Note's stored lines, an inline GitHub Comment's lines from the current
   * patch, and none for an outdated one, whose lines this does not read from GitHub. */
  lines: string[];
  body: string;
  /** When the body was written: the TUI draws it as an age, as the History draws a comment's. */
  createdAt: Date;
  /** The replies under it, oldest first: the store's id for a Note's, null for a GitHub Comment's, which
   * GitHub holds and Forge View never writes. */
  replies: Array<{ id: number | null; author: string; body: string; createdAt: Date }>;
}

/** The id a GitHub Comment is listed under, and the one a write refuses. */
export const GITHUB = "github";

/** The Diff's order: by file, then by line; a Note and a GitHub Comment on one line keep the order
 * they were gathered in. */
export const byPlacement = (a: DiffComment, b: DiffComment): number =>
  a.path === b.path ? a.firstLine - b.firstLine || a.lastLine - b.lastLine : a.path < b.path ? -1 : 1;

/** One Note as the Diff and `fv notes` read it, marked outdated when the caller says so. */
function noteComment(note: Note, outdated: boolean): DiffComment {
  return {
    kind: "note",
    id: noteId(note.id),
    note: note.id,
    anchor: note.anchor,
    author: note.author,
    path: note.location.path,
    side: note.location.side,
    firstLine: note.location.firstLine,
    lastLine: note.location.lastLine,
    outdated,
    resolved: note.resolved,
    url: null,
    readOnly: false,
    lines: note.location.lines,
    body: note.body,
    createdAt: note.createdAt,
    replies: note.replies.map((answer) => ({ id: answer.id, author: answer.author, body: answer.body, createdAt: answer.createdAt })),
  };
}

/**
 * One Subject's open Notes, each placed by `placed` and returned in the Diff's order. `all` adds the
 * resolved ones. A Local branch's listing places them without a Diff; a pull request's places them
 * against its changed files.
 */
export function notesAsComments(
  store: Store,
  subject: NoteSubject,
  all: boolean,
  placed: (note: Note) => boolean,
): DiffComment[] {
  return notesFor(store, subject)
    .flatMap((note): DiffComment[] => (note.resolved && !all ? [] : [noteComment(note, !placed(note))]))
    .sort(byPlacement);
}

/**
 * A pull request's open Comments: the Notes the store holds placed against the changed files now, and
 * the inline GitHub Comments GitHub has not resolved, in the Diff's order. `all` adds the resolved
 * ones. A GitHub Comment GitHub no longer places on the Diff is listed like an outdated Note: marked
 * outdated, at the lines it was written on, with no code lines, which GitHub holds and this does not
 * read.
 */
export function commentsOn(store: Store, repo: string, number: number, detail: ItemDetail, all: boolean): DiffComment[] {
  const fromNotes = notesAsComments(store, pullRequestSubject(repo, number), all, (note) => placeNote(note, detail.files, BASE_ANCHOR) === "inline");
  // GitHub hands one inline comment as a review thread: where it sits on the Diff, and the comment
  // GitHub wrote there with the replies under it. Here it is one GitHub Comment, placed as a Note is.
  const fromGitHub = detail.reviewThreads.flatMap(
    ({ comments, resolved, outdated, diffSide, path, line, originalLine, startLine, originalStartLine }): DiffComment[] => {
      const [first, ...answers] = comments;
      if (first === undefined || (resolved && !all)) return [];
      const side: NoteSide = diffSide === "LEFT" ? "old" : "new";
      // Where GitHub places it now, or — once GitHub marks it outdated, or gives it no line at all —
      // the lines it was written on.
      const inline = line !== null && !outdated;
      const lastLine = inline ? line : (originalLine ?? line);
      if (lastLine === null) return [];
      const firstLine = (inline ? startLine : (originalStartLine ?? originalLine)) ?? lastLine;
      return [
        {
          kind: "github",
          id: GITHUB,
          note: null,
          anchor: null,
          author: first.author ?? GHOST_AUTHOR,
          path,
          side,
          firstLine,
          lastLine,
          outdated: !inline,
          resolved,
          url: first.url,
          readOnly: true,
          lines: inline ? linesOn(detail.files, path, side, firstLine, lastLine) : [],
          body: first.body,
          createdAt: new Date(first.createdAt),
          replies: answers.map((answer) => ({
            id: null,
            author: answer.author ?? GHOST_AUTHOR,
            body: answer.body,
            createdAt: new Date(answer.createdAt),
          })),
        },
      ];
    },
  );
  return [...fromNotes, ...fromGitHub].sort(byPlacement);
}

/**
 * One commit's Diff Comments: the Notes placed against that commit's changed files, with its parent
 * as the old side. A right-side Note of any Anchor places while its lines stand on the commit's new
 * side; a left-side Note only when its Anchor is the parent. Notes not inline here are left out
 * rather than listed as Outdated: Outdated is a property of the current version, shown on All
 * changes.
 */
export function commentsOnCommit(
  store: Store,
  repo: string,
  number: number,
  files: readonly ChangedFile[],
  parent: NoteAnchor | null,
): DiffComment[] {
  const changed = [...files];
  return notesAsComments(store, pullRequestSubject(repo, number), true, (note) => {
    if (note.location.side === "old" && (parent === null || note.anchor !== parent)) return false;
    return placeNote(note, changed, parent ?? BASE_ANCHOR) === "inline";
  }).filter((comment) => !comment.outdated);
}
