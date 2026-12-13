// Notes: what the owner and an agent write on a pull request's lines, and the replies under them.
// A Note is durable owner state in the store and never reaches GitHub (ADR 0009). This module owns
// what a Note means — who may write, edit, delete or resolve one, and the `n12` id callers show —
// and the store owns the rows. Placing a Note against a pull request's patch joins it here.

import type { Store } from "./store/index.ts";

/** Who wrote a Note or a reply: the owner at the keyboard, or an agent through `fv`. */
export type NoteAuthor = "owner" | "agent";

/**
 * Where a Note sits in a pull request's Diff: the head commit, path, side and line range it was
 * written on, and the text of those lines, which is what says later whether it still stands there.
 */
export interface NoteAnchor {
  head: string;
  path: string;
  side: "old" | "new";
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

/** A Note with the replies under it, oldest first. */
export interface Note {
  /** The store's own id; callers show it as `n12` (`noteId`). */
  id: number;
  repo: string;
  /** The pull request's number. */
  number: number;
  anchor: NoteAnchor;
  author: NoteAuthor;
  body: string;
  resolved: boolean;
  createdAt: Date;
  updatedAt: Date;
  replies: NoteReply[];
}

/**
 * What a caller asks for when it writes a Note: the pull request, where the Note sits, who is writing
 * and what it says. The rest — the id, the flag and the times — is the store's.
 */
export interface NewNote {
  repo: string;
  number: number;
  anchor: NoteAnchor;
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

/** A Note's id as the TUI and `fv` show it: `n12`. */
export const noteId = (id: number): string => `n${id}`;

/** The Note id a caller typed, or null when it is not one: `n12`, and not `12`, `n0` or `n12x`. */
export const parseNoteId = (text: string): number | null => {
  const digits = /^n([1-9][0-9]*)$/.exec(text)?.[1];
  return digits === undefined ? null : Number(digits);
};

/** What a caller wrote, when it says anything: a whitespace-only body is neither a Note nor a reply. */
const said = (body: string): boolean => body.trim() !== "";

/**
 * Writes a Note on a pull request's lines, refusing a body that says nothing and a repository outside
 * the Allowlist. The Note goes back as the store now holds it.
 */
export function createNote(store: Store, note: NewNote): NoteWrite {
  if (!said(note.body)) return { outcome: "empty-body" };
  const written = store.createNote(note);
  return written === null ? { outcome: "untracked" } : { outcome: "written", note: written };
}

/** One pull request's Notes, oldest first, each with the replies under it oldest first. */
export const notesOn = (store: Store, repo: string, number: number): Note[] => store.notesOn(repo, number);

/** One Note by its id, with its replies; null when the store holds none. */
export const noteById = (store: Store, id: number): Note | null => store.note(id);

/**
 * Answers a Note. The owner at the keyboard and an agent through `fv` both may reply, so the author
 * says which one did. The Note goes back with the reply under it.
 */
export function reply(store: Store, id: number, body: string, author: NoteAuthor): NoteWrite {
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
  if (held.author !== "owner") return { outcome: "not-yours" };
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
  if (held.author !== "owner") return { outcome: "not-yours" };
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
  if (held.author !== "owner") return { outcome: "not-yours" };
  const written = store.editReply(id, body);
  return written === null ? { outcome: "unknown" } : { outcome: "written", note: written };
}

/** Deletes one reply and leaves the Note it answered. The owner may delete only what the owner wrote. */
export function deleteReply(store: Store, id: number): NoteWrite {
  const held = store.reply(id);
  if (held === null) return { outcome: "unknown" };
  if (held.author !== "owner") return { outcome: "not-yours" };
  return store.deleteReply(id) ? { outcome: "deleted" } : { outcome: "unknown" };
}

const setResolved = (store: Store, id: number, resolved: boolean): NoteWrite => {
  const written = store.setNoteResolved(id, resolved);
  return written === null ? { outcome: "unknown" } : { outcome: "written", note: written };
};
export const resolveNote = (store: Store, id: number): NoteWrite => setResolved(store, id, true);

/** Opens a resolved Note again: either the owner or an agent may. */
export const reopenNote = (store: Store, id: number): NoteWrite => setResolved(store, id, false);
