import { afterEach, expect, test } from "bun:test";

import { fakeClock, type FakeClock } from "./fake-clock.ts";
import type { ChangedFile } from "./github/index.ts";
import {
  createNote,
  deleteNote,
  deleteReply,
  editNote,
  editReply,
  noteId,
  notesFor,
  notesOn,
  openNote,
  parseNoteId,
  placeNote,
  reopenNote,
  reply,
  resolveNote,
  WORKING_TREE_ANCHOR,
  type NewNote,
  type Note,
  type NoteWrite,
} from "./notes.ts";
import { localBranchSubject, pullRequestSubject } from "./repo-id.ts";
import { openStore, type Store } from "./store/index.ts";

let opened: Store[] = [];
afterEach(() => {
  for (const store of opened) store.close();
  opened = [];
});

/** A store with one Tracked Repository, which is where a Note can be written. A test that reads a
 * time hands in its own Clock so it can move it. */
const newStore = (clock: FakeClock = fakeClock(Date.parse("2026-03-04T05:06:07.000Z"))): Store => {
  const store = openStore(":memory:", clock);
  store.track("prefapp/claims");
  opened.push(store);
  return store;
};

/** A Note as the owner writes one on lines 7 and 8 of a pull request's Diff. */
const onLines = (extra: Partial<NewNote> = {}): NewNote => ({
  subject: pullRequestSubject("prefapp/claims", 12),
  anchor: "3f2c1ab",
  location: { path: "src/claims.ts", side: "new", firstLine: 7, lastLine: 8, lines: ["const a = 1;", "return a;"] },
  author: "owner",
  body: "Does this retry twice?",
  ...extra,
});

/** The Note inside a write that landed, which the test around it has already checked. */
const written = (write: NoteWrite): Note => {
  if (write.outcome !== "written") throw new Error(`the write was ${write.outcome}`);
  return write.note;
};

test("a Note is written on a pull request's lines, and reads back with its location and its author", () => {
  const store = newStore();

  const note = written(createNote(store, onLines()));
  expect(note).toMatchObject({
    repo: "prefapp/claims",
    subject: "prefapp/claims#12",
    anchor: "3f2c1ab",
    author: "owner",
    body: "Does this retry twice?",
    resolved: false,
    replies: [],
  });
  expect(note.location).toEqual(onLines().location);

  // The pull request's Notes, oldest first.
  expect(notesOn(store, "prefapp/claims", 12).map((held) => held.body)).toEqual(["Does this retry twice?"]);
  expect(notesOn(store, "prefapp/claims", 13)).toEqual([]);
});

test("a Local branch Note reads back from its Subject with its working-tree Anchor", () => {
  const store = newStore();
  const subject = localBranchSubject("prefapp/claims", "claim/review");
  const note = written(createNote(store, onLines({ subject, anchor: WORKING_TREE_ANCHOR })));

  expect(notesFor(store, subject)).toEqual([note]);
  expect(note.anchor).toBe(WORKING_TREE_ANCHOR);
  expect(notesOn(store, "prefapp/claims", 12)).toEqual([]);
});

test("a Note's id is shown and parsed as `n12`, and nothing else is an id", () => {
  expect(noteId(12)).toBe("n12");
  expect(parseNoteId(noteId(12))).toBe(12);
  expect(parseNoteId("n1")).toBe(1);

  // What a caller types by mistake: a bare number, a zero id the store never gives, a stray letter,
  // and a number past what the store can count, which is no id rather than a rounded one.
  for (const notAnId of ["12", "n", "n0", "n012", "n12x", "N12", "#12", "n-1", "", "n9007199254740993", "n99999999999999999999999"]) {
    expect(parseNoteId(notAnId)).toBeNull();
  }
});

test("an open Note is one the owner has not resolved, and a GitHub Comment is never one", () => {
  const store = newStore();
  const note = written(createNote(store, onLines()));
  expect(openNote(note)).toBe(true);
  expect(openNote(written(resolveNote(store, note.id)))).toBe(false);
  // A GitHub Comment is GitHub's to answer, so no box of GitHub's counts as an open Note.
  expect(openNote({ kind: "github", resolved: false })).toBe(false);
});

test("a Note for a repository outside the Allowlist is refused, and nothing is stored", () => {
  const store = newStore();
  expect(createNote(store, onLines({ subject: pullRequestSubject("prefapp/other", 12) }))).toEqual({ outcome: "untracked" });
  expect(notesOn(store, "prefapp/other", 12)).toEqual([]);
});

test("a body that is only whitespace is refused, and nothing is written", () => {
  const store = newStore();
  expect(createNote(store, onLines({ body: "  \n\t " })).outcome).toBe("empty-body");
  expect(notesOn(store, "prefapp/claims", 12)).toEqual([]);

  const note = written(createNote(store, onLines()));
  expect(reply(store, note.id, " \n", "agent").outcome).toBe("empty-body");
  expect(editNote(store, note.id, "\t").outcome).toBe("empty-body");
  const answered = written(reply(store, note.id, "Because the SDK retries", "owner"));
  expect(editReply(store, answered.replies[0]!.id, "  ").outcome).toBe("empty-body");

  // The Note is as it was: neither the refused reply nor the refused edit landed.
  expect(store.note(note.id)).toMatchObject({
    body: "Does this retry twice?",
    replies: [{ body: "Because the SDK retries" }],
  });
});

test("the owner may edit and delete only what the owner wrote", () => {
  const clock = fakeClock(Date.parse("2026-03-04T05:06:07.000Z"));
  const store = newStore(clock);
  const mine = written(createNote(store, onLines()));
  const agent = written(createNote(store, onLines({ author: "agent", body: "An agent's note" })));

  // The agent's Note is the agent's: an edit or a delete by the owner leaves it as it stands.
  expect(editNote(store, agent.id, "Rewritten by the owner")).toEqual({ outcome: "not-yours" });
  expect(deleteNote(store, agent.id)).toEqual({ outcome: "not-yours" });
  expect(store.note(agent.id)?.body).toBe("An agent's note");

  clock.advance(60_000);
  const edited = written(editNote(store, mine.id, "Does this retry three times?"));
  expect(edited.body).toBe("Does this retry three times?");
  // Written then, changed now: the store says when it was written and when it last changed.
  expect(edited.createdAt.getTime()).toBe(Date.parse("2026-03-04T05:06:07.000Z"));
  expect(edited.updatedAt.getTime()).toBe(Date.parse("2026-03-04T05:07:07.000Z"));
  expect(store.note(mine.id)?.body).toBe("Does this retry three times?");
});

test("a deleted Note is off its pull request, and a write to its id changes nothing", () => {
  const store = newStore();
  const mine = written(createNote(store, onLines()));
  const other = written(createNote(store, onLines({ body: "Left alone" })));
  reply(store, mine.id, "Yes, twice.", "agent");

  expect(deleteNote(store, mine.id)).toEqual({ outcome: "deleted" });
  expect(store.note(mine.id)).toBeNull();
  expect(notesOn(store, "prefapp/claims", 12).map((held) => held.body)).toEqual([other.body]);

  for (const refused of [
    editNote(store, mine.id, "Rewritten"),
    deleteNote(store, mine.id),
    reply(store, mine.id, "Yes, twice.", "agent"),
    resolveNote(store, mine.id),
    reopenNote(store, mine.id),
  ]) {
    expect(refused.outcome).toBe("unknown");
  }
});

const placementFiles = (patch: string): ChangedFile[] => [{ path: "src/claims.ts", additions: 1, deletions: 1, patch }];
const STANDING = placementFiles(["@@ -7,2 +7,2 @@", "-const a = 0;", "+const a = 1;", " return a;"].join("\n"));

test("a right-side Note places by its text on the new side, whatever its Anchor or the old side", () => {
  const note = written(createNote(newStore(), onLines({ anchor: "older-head" })));
  expect(placeNote(note, STANDING, "some-old-side")).toBe("inline");

  const changed = onLines({ location: { ...onLines().location, lines: ["const a = 2;", "return a;"] } });
  expect(placeNote({ ...note, ...changed, id: note.id }, STANDING, "some-old-side")).toBe("outdated");
});

test("a left-side Note places only on a Diff whose old side is its Anchor, then by its text", () => {
  const location: NewNote["location"] = {
    path: "src/claims.ts",
    side: "old",
    firstLine: 7,
    lastLine: 7,
    lines: ["const a = 0;"],
  };
  const note = written(createNote(newStore(), onLines({ anchor: "parent-sha", location })));
  expect(placeNote(note, STANDING, "parent-sha")).toBe("inline");
  expect(placeNote(note, STANDING, "another-old-side")).toBe("outdated");

  const changed = { ...note, location: { ...location, lines: ["different"] } };
  expect(placeNote(changed, STANDING, "parent-sha")).toBe("outdated");
});

test("either the owner or an agent resolves a Note, and either reopens it", () => {
  const store = newStore();
  const mine = written(createNote(store, onLines()));
  const agent = written(createNote(store, onLines({ author: "agent", body: "An agent's note" })));

  expect(written(resolveNote(store, mine.id)).resolved).toBe(true);
  expect(store.note(mine.id)?.resolved).toBe(true);
  expect(written(reopenNote(store, mine.id)).resolved).toBe(false);
  expect(store.note(mine.id)?.resolved).toBe(false);

  // The owner closes an agent's Note too: resolving is neither of them alone.
  expect(written(resolveNote(store, agent.id)).resolved).toBe(true);
});

test("the owner edits and deletes the owner's replies, and an agent's reply is left as it stands", () => {
  const clock = fakeClock(Date.parse("2026-03-04T05:06:07.000Z"));
  const store = newStore(clock);
  const note = written(createNote(store, onLines()));
  const [mine] = written(reply(store, note.id, "Because the SDK retries", "owner")).replies;
  const [, agents] = written(reply(store, note.id, "It does not", "agent")).replies;

  // A reply an agent wrote is not the owner's to change: both are refused, and it stands.
  expect(editReply(store, agents!.id, "Rewritten by the owner")).toEqual({ outcome: "not-yours" });
  expect(deleteReply(store, agents!.id)).toEqual({ outcome: "not-yours" });
  expect(store.note(note.id)?.replies.map((said) => said.body)).toEqual(["Because the SDK retries", "It does not"]);

  clock.advance(60_000);
  const edited = written(editReply(store, mine!.id, "Because the client retries"));
  expect(edited.replies.map((said) => said.body)).toEqual(["Because the client retries", "It does not"]);
  // The reply says when it was written and when it last changed; the Note's own times do not move.
  expect(edited.replies[0]).toMatchObject({
    createdAt: new Date(Date.parse("2026-03-04T05:06:07.000Z")),
    updatedAt: new Date(Date.parse("2026-03-04T05:07:07.000Z")),
  });
  expect(edited.replies[1]?.updatedAt).toEqual(edited.replies[1]?.createdAt);
  expect(edited.updatedAt).toEqual(edited.createdAt);

  expect(deleteReply(store, mine!.id)).toEqual({ outcome: "deleted" });
  expect(store.note(note.id)?.replies.map((said) => said.body)).toEqual(["It does not"]);

  // A reply the store holds no row for is no reply to change or delete.
  for (const refused of [editReply(store, mine!.id, "Again"), deleteReply(store, mine!.id)]) {
    expect(refused.outcome).toBe("unknown");
  }
});
