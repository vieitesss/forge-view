// What a page's Diff writes Notes through, shared by the Item page and the Local branch page:
// src/notes.ts owns who may write what, and the store holds the rows.

import { createNote, deleteNote, deleteReply, editNote, editReply, reply, resolveNote, reopenNote } from "../notes.ts";
import type { Store } from "../store/index.ts";
import type { NoteActions } from "./diff-view.ts";

/**
 * What the Diff writes Notes through: the owner at the keyboard writes every row the owner may
 * write, `fv` writes the agent's through the same store, and `src/notes.ts` owns who may write what.
 */
export const noteActions = (store: Store, subject: string, tracked: () => boolean): NoteActions => ({
  tracked,
  write: (draft, body) => createNote(store, { subject, ...draft, author: "owner", body }),
  reply: (note, body) => reply(store, note, body, "owner"),
  editNote: (note, body) => editNote(store, note, body),
  editReply: (id, body) => editReply(store, id, body),
  deleteNote: (note) => deleteNote(store, note),
  deleteReply: (id) => deleteReply(store, id),
  resolve: (note) => resolveNote(store, note),
  reopen: (note) => reopenNote(store, note),
});
