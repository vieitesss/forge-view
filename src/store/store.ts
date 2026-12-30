// The Allowlist, the Tracked Clones, the Pinned Issues, the Notes, the owner's settings and the
// disposable cache in one SQLite file. The Allowlist, the clones, the pins, the Notes and the
// settings are the owner's data; every cached row can be refetched from GitHub, so the cache is
// shaped for small size, not for reading by eye: JSON compressed with zstd, one row per RepoItems or
// ItemDetail. No polling here — this module only stores what `src/github` fetched.

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { systemClock, type Clock } from "../clock.ts";
import { CACHE_SCHEMA_VERSION, type BlobContents, type CheckRun, type CommitFiles, type CommitHistoryPage, type CommitTree, type DefaultBranchHead, type Item, type ItemDetail, type ListedPR, type Readme, type RepoItems } from "../github/index.ts";
import { groupOfRuns } from "../marks.ts";
import { BASE_ANCHOR, type NewNote, type Note, type NoteAnchor, type NoteAuthor, type NoteLocation, type NoteReply } from "../notes.ts";
import { foldRepo, repoId, subjectRepo } from "../repo-id.ts";

// On a `CACHE_SCHEMA_VERSION` mismatch the cache tables are dropped and recreated; the Allowlist,
// the clones, the pins, the Notes and the settings survive, because none of them is cache.

/** What `src/github` fetched, and when. `fetchedAt` is what the polling loop ages out. */
export interface Cached<T> {
  value: T;
  fetchedAt: Date;
}

/** What a PR's flags are drawn from: one cache row's fields, and the runs that may count its checks. */
export interface PullRequestFlags extends Pick<ListedPR, "isDraft" | "reviewDecision" | "checks" | "copilot"> {
  /**
   * The detail's check runs, which count the checks. Under a newer listing they are here only when
   * both rows say the checks pass; otherwise null, and `checks` says the state without a count.
   */
  runs: readonly CheckRun[] | null;
}

export interface Store {
  /** The Allowlist, in the order the owner added each Tracked Repository. */
  trackedRepositories(): string[];
  track(repo: string): void;
  /** Removes a Tracked Repository together with every cached row about it, its Tracked Clones,
   * its Pinned Issues and its Notes. Answers false, and changes nothing, for a name the Allowlist
   * does not hold. */
  untrack(repo: string): boolean;
  /** The Tracked Clones of a Tracked Repository, as main checkout paths in the order tracked. */
  clones(repo: string): string[];
  /** Tracks a clone path for a Tracked Repository; false for a repository outside the Allowlist.
   * A path is stored once, whatever repository it now belongs to. */
  trackClone(repo: string, path: string): boolean;
  /** Forgets one Tracked Clone by its main checkout path; false when no clone has that path. */
  untrackClone(path: string): boolean;
  /** The owner's Pinned Issues, as the repository and number each was pinned by. */
  pins(): Array<{ repo: string; number: number }>;
  /** Whether this Item is one of the owner's Pinned Issues. */
  isPinned(repo: string, number: number): boolean;
  /**
   * Pins an open Issue of a Tracked Repository. `pinned` again for one already pinned; refused for
   * a repository outside the Allowlist, a PR, or an Issue known closed.
   */
  pin(repo: string, number: number): PinOutcome;
  /**
   * Unpins, answering whether it removed a pin: false for an Issue that is not a Pinned Issue, and
   * for a repository outside the Allowlist, so an unpin that changed nothing is told apart from one
   * that did, and no pin outlives untrack either.
   */
  unpin(repo: string, number: number): boolean;
  getRepo(repo: string): Cached<RepoItems> | null;
  /**
   * Stores the listing, refusing (false) for a repository not in the Allowlist, so no row outlives
   * untrack. Compressing a listing is the biggest write the store makes, so it happens away from
   * the main thread, and a caller is told when the row is there.
   */
  putRepo(repo: string, items: RepoItems): Promise<boolean>;
  /** Issues and PRs share one number space per repository, so an Item is found by number alone. */
  getItem(repo: string, number: number): Cached<ItemDetail> | null;
  /** Stores the detail; refused (false) for a repository not in the Allowlist. */
  putItem(repo: string, number: number, detail: ItemDetail): boolean;
  /**
   * One commit's changed files and parent, by repository and sha. A commit never changes, so the
   * row carries no expiry: the first read of a sha is the only one that asks GitHub.
   */
  getCommitFiles(repo: string, sha: string): Cached<CommitFiles> | null;
  /** Stores a commit's changed files and parent; refused (false) for a repository not in the Allowlist. */
  putCommitFiles(repo: string, sha: string, commit: CommitFiles): boolean;
  /**
   * One commit's whole file tree, by repository and sha. A commit never changes, so the row
   * carries no expiry: the first read of a sha is the only one that asks GitHub.
   */
  getCommitTree(repo: string, sha: string): Cached<CommitTree> | null;
  /** Stores a commit's whole file tree; refused (false) for a repository not in the Allowlist. */
  putCommitTree(repo: string, sha: string, tree: CommitTree): boolean;
  /**
   * One blob's decoded contents, by repository and blob sha. A blob never changes, so the row
   * carries no expiry: the first read of a sha is the only one that asks GitHub.
   */
  getBlobContents(repo: string, sha: string): Cached<BlobContents> | null;
  /** Stores one blob's decoded contents; refused (false) for a repository not in the Allowlist. */
  putBlobContents(repo: string, sha: string, contents: BlobContents): boolean;
  /**
   * The default branch head cached for a Tracked Repository: one row per repository, replaced by
   * each read. `value` is null for a repository with no commits; null when none is cached.
   */
  getDefaultBranchHead(repo: string): Cached<DefaultBranchHead | null> | null;
  /** Stores the default branch head, replacing the previous row; refused (false) outside the Allowlist. */
  putDefaultBranchHead(repo: string, head: DefaultBranchHead | null): boolean;
  /**
   * The first page of a Tracked Repository's commit history: one row per repository, replaced by
   * the next read. Its `sha` says which commit it was read from; null when none is cached.
   */
  getCommitHistory(repo: string): Cached<CommitHistoryPage> | null;
  /** Stores the first page of a repository's commit history, replacing the row; refused (false) outside the Allowlist. */
  putCommitHistory(repo: string, page: CommitHistoryPage): boolean;
  /**
   * A commit's README, by repository and sha. `value` is null when GitHub answered that the commit
   * has no README; null when no answer is cached yet. A README's `text` is null when GitHub does
   * not inline it (over 1 MB), keeping its path and htmlUrl.
   */
  getReadme(repo: string, sha: string): Cached<Readme | null> | null;
  /**
   * Stores a commit's README, or null for one GitHub found none; refused (false) outside the
   * Allowlist. A README with null `text` is stored without its content.
   */
  putReadme(repo: string, sha: string, readme: Readme | null): boolean;
  /** An Item's summary, from whichever of its cached detail and its cached repository listing was fetched last. */
  itemSummary(repo: string, number: number): Item | null;
  /**
   * A PR's flags and draft status, all from whichever of its cached detail and its open row in the
   * listing was fetched last; null when neither is cached. A closed row carries no flags, so it never
   * takes the detail's place. The one thing an older detail adds to a newer listing is its `runs`,
   * while both say the checks pass.
   */
  pullRequestFlags(repo: string, number: number): PullRequestFlags | null;
  /**
   * Cached Items in Tracked Repositories whose Links point at this Item. Each is read from
   * whichever of its cached detail and its cached repository listing was fetched last, and it is
   * returned carrying the Links it was judged on: the fresher row's, plus the detail's when the
   * listing won, since a listing carries no Link a comment writes. A newer detail that dropped the
   * Link wins over an older listing that still has it.
   */
  incomingLinks(repo: string, number: number): Item[];
  /**
   * One of the owner's TUI settings, by the `key` the TUI names it with; null when it
   * has never been set. A setting belongs to no repository, so untrack leaves it alone.
   */
  setting(key: string): string | null;
  /** Stores a setting under `key`, replacing what was there: the owner's last choice is the one that counts. */
  putSetting(key: string, value: string): void;
  /**
   * The queries the owner opened a result from in Search, latest first, each once. The history is
   * the owner's, not cache, so a cache schema change keeps it.
   */
  queryHistory(): string[];
  /**
   * Remembers `query` as the latest, for the repository its opened result is in, and forgets every
   * query past the 50 used last. False outside the Allowlist: nothing is written, so no query
   * outlives untrack.
   */
  rememberQuery(query: string, repo: string): boolean;
  /**
   * A revision of what the store holds: it moves on every write this front end makes, and whenever
   * another process sharing the file commits one. A caller that draws the same rows many times a
   * frame compares it to know whether what it read is still what is stored, without reading it again.
   * It is the file's, not one row's: a write anywhere moves it, so a caller drawing something narrower
   * reads its rows again a little more often than it must.
   */
  revision(): string;
  /**
   * One Subject's Notes, oldest first, each with the replies under it oldest first. A Note is not
   * cache, so a cache schema change keeps it; untracking its repository deletes it.
   */
  notesOn(subject: string): Note[];
  /** One Note by its store id, with its replies; null when the store holds none. */
  note(id: number): Note | null;
  /**
   * Stores a Note, unresolved and unanswered, stamped with the store's Clock; null for a repository
   * outside the Allowlist, so no Note outlives untrack.
   */
  createNote(note: NewNote): Note | null;
  /** Replaces a Note's body and moves its `updatedAt`; null when the store holds no such Note. */
  editNote(id: number, body: string): Note | null;
  /** Deletes a Note together with its replies; false when the store held no such Note. */
  deleteNote(id: number): boolean;
  /** Marks a Note resolved, or open again, and moves its `updatedAt`; null when it holds no such Note. */
  setNoteResolved(id: number, resolved: boolean): Note | null;
  /**
   * Adds a reply to a Note and answers the Note as it now stands; null when the store holds no such
   * Note — its repository untracked, say — so no reply outlives untrack either.
   */
  addReply(id: number, author: NoteAuthor, body: string): Note | null;
  /** One reply by its store id; null when the store holds none. */
  reply(id: number): NoteReply | null;
  /**
   * Replaces a reply's body and moves its `updatedAt`, answering the Note it hangs under; null when
   * the store holds no such reply, or the repository it belongs to left the Allowlist.
   */
  editReply(id: number, body: string): Note | null;
  /** Deletes one reply and leaves its Note; false when the store held no such reply. */
  deleteReply(id: number): boolean;
  close(): void;
}

/** What pinning an Issue did; a refusal is the route's to turn into a status. */
export type PinOutcome = "pinned" | "untracked" | "missing" | "not-an-issue" | "closed";

/** Where the app keeps its database: one file under the owner's home directory. */
export const defaultStorePath = (): string => join(homedir(), ".forge-view", "forge-view.db");

const repoKey = (repo: string): string => `repo:${repo}`;
const itemKey = (repo: string, number: number): string => `item:${repo}:${number}`;
// Versioned so rows cached in the pre-release `ChangedFile[]` shape miss; the `commit:${repo}:`
// prefix stays so untracking still drops them.
const commitKey = (repo: string, sha: string): string => `commit:${repo}:${sha}:v2`;
const commitTreeKey = (repo: string, sha: string): string => `tree:${repo}:${sha}`;
const blobKey = (repo: string, sha: string): string => `blob:${repo}:${sha}`;
// The head is one row per repository; a README is keyed by the commit sha it was read at. Both live
// in the disposable cache table, so a schema bump drops them and finding them needs no bump.
const defaultBranchHeadKey = (repo: string): string => `default-branch-head:${repo}`;
const commitHistoryKey = (repo: string): string => `commit-history:${repo}`;
const readmeKey = (repo: string, sha: string): string => `readme:${repo}:${sha}`;

const encode = (value: unknown): Uint8Array => Bun.zstdCompressSync(JSON.stringify(value));

/**
 * What `encode` gives, compressed away from the main thread: a landing listing is hundreds of
 * kilobytes of zstd, and the frame that landed it is still drawing. A test hands in its own to
 * decide when a compression finishes.
 */
export type Compress = (value: unknown) => Promise<Uint8Array>;

const encodeOffThread: Compress = (value) => Bun.zstdCompress(JSON.stringify(value));

const decode = <T>(stored: Uint8Array): T =>
  JSON.parse(new TextDecoder().decode(Bun.zstdDecompressSync(stored))) as T;

/**
 * Opens the database, creating it and its directory when missing. `":memory:"` gives a
 * throwaway store, which is what the tests use.
 */
export function openStore(
  path: string = defaultStorePath(),
  clock: Clock = systemClock,
  compress: Compress = encodeOffThread,
): Store {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });

  // Two processes share this file (the app plus a second instance), so a lock held elsewhere
  // is waited out rather than failing the read or write with SQLITE_BUSY.
  db.run("PRAGMA busy_timeout = 5000");
  // WAL lets a reader read while another process writes. It is a file-level mode with
  // sidecar files, so an in-memory database has nothing to switch.
  if (path !== ":memory:") db.run("PRAGMA journal_mode = WAL");

  // The Allowlist is always created first: a schema change must never cost the owner their list.
  db.run("CREATE TABLE IF NOT EXISTS allowlist (repo TEXT PRIMARY KEY)");
  // Tracked Clones are the owner's own listing of local clones, one row per main checkout path:
  // a repository may have several, and the same path is stored once. A cache schema change keeps them.
  db.run("CREATE TABLE IF NOT EXISTS clone (repo TEXT NOT NULL, path TEXT PRIMARY KEY)");
  // Pinned Issues are the owner's own choice, not cache: a cache schema change drops what GitHub
  // can refetch, and a pin is not that. They live here, next to the Allowlist.
  db.run("CREATE TABLE IF NOT EXISTS pin (repo TEXT NOT NULL, number INTEGER NOT NULL, PRIMARY KEY (repo, number))");
  // A front end's settings are the owner's own choices too, and a small table holds them all: what
  // a key means is the front end's business, not the store's.
  db.run("CREATE TABLE IF NOT EXISTS setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  // The query history is the owner's too: a row per query and repository it opened something in, so
  // untracking finds them. `used` only orders the rows: one more than the highest so far.
  db.run(
    "CREATE TABLE IF NOT EXISTS search_query (query TEXT NOT NULL, repo TEXT NOT NULL, used INTEGER NOT NULL, PRIMARY KEY (query, repo))",
  );
  // A Note is the owner's own writing on a Diff's lines, so it sits beside the pins and the settings,
  // not in the cache: a cache schema change drops what GitHub can refetch, and no Note is that. Its
  // replies are rows of their own. The subject says what it hangs on, the anchor says which commit
  // or working tree it was written on, and `lines` is the JSON of the text those lines stood at.
  const noteSchema = `(
       id INTEGER PRIMARY KEY AUTOINCREMENT, repo TEXT NOT NULL, subject TEXT NOT NULL,
       anchor TEXT NOT NULL, path TEXT NOT NULL, side TEXT NOT NULL,
       first_line INTEGER NOT NULL, last_line INTEGER NOT NULL, lines TEXT NOT NULL,
       author TEXT NOT NULL, body TEXT NOT NULL, resolved INTEGER NOT NULL,
       created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`;
  db.run(`CREATE TABLE IF NOT EXISTS note ${noteSchema}`);
  // A store opened before Notes had a Subject and an Anchor keeps every Note and reply: old rows
  // become pull request Subjects, right-side rows their head as Anchor, and left-side rows the
  // pull request's base marker so they place where they did.
  const noteColumns = db.query<{ name: string }, []>("PRAGMA table_info(note)").all().map((column) => column.name);
  if (noteColumns.includes("head") || noteColumns.includes("number")) {
    db.transaction(() => {
      db.run("DROP TABLE IF EXISTS note_migrated");
      db.run(`CREATE TABLE note_migrated ${noteSchema}`);
      db.run(
        `INSERT INTO note_migrated (id, repo, subject, anchor, path, side, first_line, last_line, lines, author, body, resolved, created_at, updated_at)
         SELECT id, repo, repo || '#' || number, CASE side WHEN 'old' THEN '${BASE_ANCHOR}' ELSE head END,
                path, side, first_line, last_line, lines, author, body, resolved, created_at, updated_at
         FROM note`,
      );
      db.run("DROP TABLE note");
      db.run("ALTER TABLE note_migrated RENAME TO note");
    }).immediate();
  }
  db.run("CREATE INDEX IF NOT EXISTS note_target ON note (subject)");
  db.run(
    `CREATE TABLE IF NOT EXISTS note_reply (
       id INTEGER PRIMARY KEY AUTOINCREMENT, note_id INTEGER NOT NULL,
       author TEXT NOT NULL, body TEXT NOT NULL,
       created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  );
  db.run("CREATE INDEX IF NOT EXISTS note_reply_note ON note_reply (note_id)");

  const { user_version: version } = db.query<{ user_version: number }, []>("PRAGMA user_version").get() ?? {
    user_version: 0,
  };
  if (version !== CACHE_SCHEMA_VERSION) {
    db.run("DROP TABLE IF EXISTS cache");
    db.run("DROP TABLE IF EXISTS links");
    db.run(`PRAGMA user_version = ${CACHE_SCHEMA_VERSION}`);
  }
  db.run("CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, fetched_at INTEGER NOT NULL, value BLOB NOT NULL)");
  // Every Link of every cached Item, written with its cache row: finding the Items that point at
  // one Item reads these rows instead of decompressing the whole cache.
  db.run(
    "CREATE TABLE IF NOT EXISTS links (key TEXT NOT NULL, source_repo TEXT NOT NULL, source_number INTEGER NOT NULL, repo TEXT NOT NULL, number INTEGER NOT NULL)",
  );
  db.run("CREATE INDEX IF NOT EXISTS links_key ON links (key)");
  db.run("CREATE INDEX IF NOT EXISTS links_target ON links (repo, number)");

  const listRepos = db.query<{ repo: string }, []>("SELECT repo FROM allowlist ORDER BY rowid");
  // IGNORE keeps a re-tracked repository where it was in the owner's order.
  const insertRepo = db.query<unknown, [string]>("INSERT OR IGNORE INTO allowlist (repo) VALUES (?)");
  const deleteRepo = db.query<unknown, [string]>("DELETE FROM allowlist WHERE repo = ?");
  const deleteValue = db.query<unknown, [string]>("DELETE FROM cache WHERE key = ?");
  const deleteLinks = db.query<unknown, [string]>("DELETE FROM links WHERE key = ?");
  const deletePrefix = db.query<unknown, [string, string]>(
    "DELETE FROM cache WHERE substr(key, 1, length(?)) = ?",
  );
  const deleteLinksPrefix = db.query<unknown, [string, string]>(
    "DELETE FROM links WHERE substr(key, 1, length(?)) = ?",
  );
  const insertLink = db.query<unknown, [string, string, number, string, number]>(
    "INSERT INTO links (key, source_repo, source_number, repo, number) VALUES (?, ?, ?, ?, ?)",
  );
  const selectSources = db.query<{ source_repo: string; source_number: number }, [string, number]>(
    `SELECT DISTINCT source_repo, source_number FROM links JOIN allowlist ON allowlist.repo = source_repo
     WHERE links.repo = ? AND links.number = ? ORDER BY allowlist.rowid, source_number`,
  );
  const selectValue = db.query<{ fetched_at: number; value: Uint8Array }, [string]>(
    "SELECT fetched_at, value FROM cache WHERE key = ?",
  );
  const selectTracked = db.query<unknown, [string]>("SELECT 1 FROM allowlist WHERE repo = ?");
  const upsertValue = db.query<unknown, [string, number, Uint8Array]>(
    "INSERT OR REPLACE INTO cache (key, fetched_at, value) VALUES (?, ?, ?)",
  );
  const selectPins = db.query<{ repo: string; number: number }, []>("SELECT repo, number FROM pin ORDER BY rowid");
  const selectPin = db.query<unknown, [string, number]>("SELECT 1 FROM pin WHERE repo = ? AND number = ?");
  const insertPin = db.query<unknown, [string, number]>("INSERT OR IGNORE INTO pin (repo, number) VALUES (?, ?)");
  const deletePin = db.query<unknown, [string, number]>("DELETE FROM pin WHERE repo = ? AND number = ?");
  const deletePinsRepo = db.query<unknown, [string]>("DELETE FROM pin WHERE repo = ?");
  const selectClones = db.query<{ path: string }, [string]>("SELECT path FROM clone WHERE repo = ? ORDER BY rowid");
  // A path belongs to one clone: tracking it again under another repository moves it rather than
  // leaving two rows for the same checkout.
  const upsertClone = db.query<unknown, [string, string]>(
    "INSERT INTO clone (repo, path) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET repo = excluded.repo",
  );
  const deleteClonePath = db.query<unknown, [string]>("DELETE FROM clone WHERE path = ?");
  const deleteClonesRepo = db.query<unknown, [string]>("DELETE FROM clone WHERE repo = ?");
  const selectSetting = db.query<{ value: string }, [string]>("SELECT value FROM setting WHERE key = ?");
  // A query's place is its latest use, whichever of its rows holds it.
  const selectQueries = db.query<{ query: string }, []>("SELECT query FROM search_query GROUP BY query ORDER BY max(used) DESC");
  const upsertQuery = db.query<unknown, [string, string]>(
    `INSERT OR REPLACE INTO search_query (query, repo, used)
     VALUES (?, ?, (SELECT coalesce(max(used), 0) + 1 FROM search_query))`,
  );
  const deleteOldQueries = db.query<unknown, []>(
    "DELETE FROM search_query WHERE query IN (SELECT query FROM search_query GROUP BY query ORDER BY max(used) DESC LIMIT -1 OFFSET 50)",
  );
  // Every row of a query that opened something in the repository, the other repositories' too.
  const deleteRepoQueries = db.query<unknown, [string]>(
    "DELETE FROM search_query WHERE query IN (SELECT query FROM search_query WHERE repo = ?)",
  );
  // The rows this connection has changed, which SQLite counts itself, and the version of the file that
  // another connection's commit moves. Together they say what a draw compares: no write path has to
  // remember to count itself, and a write from the other front end counts as much as this one's. Each
  // query answers with one row whatever the store holds, and `get` would say null only for a row it
  // looked for and did not find.
  const selectChanges = db.query<{ changes: number }, []>("SELECT total_changes() AS changes");
  const selectDataVersion = db.query<{ data_version: number }, []>("PRAGMA data_version");
  const revision = (): string => `${selectChanges.get()!.changes}:${selectDataVersion.get()!.data_version}`;
  const upsertSetting = db.query<unknown, [string, string]>("INSERT OR REPLACE INTO setting (key, value) VALUES (?, ?)");

  /** A Note row as SQLite keeps it: the location's columns, the flag as 0 or 1, the times in ms. */
  type NoteRow = {
    id: number;
    repo: string;
    subject: string;
    anchor: NoteAnchor;
    path: string;
    side: NoteLocation["side"];
    first_line: number;
    last_line: number;
    lines: string;
    author: NoteAuthor;
    body: string;
    resolved: number;
    created_at: number;
    updated_at: number;
  };

  type ReplyRow = {
    id: number;
    note_id: number;
    author: NoteAuthor;
    body: string;
    created_at: number;
    updated_at: number;
  };

  const selectNotes = db.query<NoteRow, [string]>("SELECT * FROM note WHERE subject = ? ORDER BY id");
  const selectNote = db.query<NoteRow, [number]>("SELECT * FROM note WHERE id = ?");
  const selectReplies = db.query<ReplyRow, [number]>("SELECT * FROM note_reply WHERE note_id = ? ORDER BY id");
  const insertNote = db.query<{ id: number }, [string, string, string, string, string, number, number, string, string, string, number, number]>(
    `INSERT INTO note (repo, subject, anchor, path, side, first_line, last_line, lines, author, body, resolved, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?) RETURNING id`,
  );
  const insertReplyRow = db.query<unknown, [number, string, string, number, number]>(
    "INSERT INTO note_reply (note_id, author, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
  );
  const selectReply = db.query<ReplyRow, [number]>("SELECT * FROM note_reply WHERE id = ?");
  const updateReplyBody = db.query<unknown, [string, number, number]>(
    "UPDATE note_reply SET body = ?, updated_at = ? WHERE id = ?",
  );
  const deleteReplyRow = db.query<unknown, [number]>("DELETE FROM note_reply WHERE id = ?");
  const updateNoteBody = db.query<unknown, [string, number, number]>("UPDATE note SET body = ?, updated_at = ? WHERE id = ?");
  const updateNoteResolved = db.query<unknown, [number, number, number]>(
    "UPDATE note SET resolved = ?, updated_at = ? WHERE id = ?",
  );
  const deleteNoteReplies = db.query<unknown, [number]>("DELETE FROM note_reply WHERE note_id = ?");
  const deleteNoteRow = db.query<unknown, [number]>("DELETE FROM note WHERE id = ?");
  const deleteRepoNotes = db.query<unknown, [string]>("DELETE FROM note WHERE repo = ?");
  const deleteRepoReplies = db.query<unknown, [string]>(
    "DELETE FROM note_reply WHERE note_id IN (SELECT id FROM note WHERE repo = ?)",
  );

  const toReply = (row: ReplyRow): NoteReply => ({
    id: row.id,
    noteId: row.note_id,
    author: row.author,
    body: row.body,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  });

  const toNote = (row: NoteRow, replies: ReplyRow[]): Note => ({
    id: row.id,
    repo: row.repo,
    subject: row.subject,
    anchor: row.anchor,
    location: {
      path: row.path,
      side: row.side,
      firstLine: row.first_line,
      lastLine: row.last_line,
      lines: JSON.parse(row.lines) as string[],
    },
    author: row.author,
    body: row.body,
    resolved: row.resolved !== 0,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    replies: replies.map(toReply),
  });

  const readNote = (row: NoteRow | null): Note | null => (row === null ? null : toNote(row, selectReplies.all(row.id)));

  // What a key's bytes decoded to, by key. A drawing front end reads the same listing many times a
  // frame, and decoding it is what that frame pays for; the bytes stored are compared with the ones
  // last decoded, so only a write — this process's or the other front end's — costs a decode. What
  // is decoded here is handed to callers as it stands: no caller writes to it.
  const decoded = new Map<string, { stored: Uint8Array; value: unknown }>();

  const sameBytes = (first: Uint8Array, second: Uint8Array): boolean => {
    if (first.length !== second.length) return false;
    for (let index = 0; index < first.length; index++) if (first[index] !== second[index]) return false;
    return true;
  };

  const read = <T>(key: string): Cached<T> | null => {
    const row = selectValue.get(key);
    if (row === null) return null;
    const memo = decoded.get(key);
    if (memo !== undefined && sameBytes(memo.stored, row.value)) {
      return { value: memo.value as T, fetchedAt: new Date(row.fetched_at) };
    }
    let value: T;
    try {
      value = decode<T>(row.value);
    } catch {
      // The cache is disposable: an unreadable row is a miss, and the next fetch refills it.
      deleteKey(key);
      return null;
    }
    decoded.set(key, { stored: row.value, value });
    return { value, fetchedAt: new Date(row.fetched_at) };
  };
  const deleteKey = (key: string): void => {
    decoded.delete(key);
    deleteValue.run(key);
    deleteLinks.run(key);
  };
  // The tracked check and the write share one transaction, so an untrack between a fetch
  // and its write leaves no row behind. Run IMMEDIATE: a read that upgrades to a write fails
  // at once under another process's lock instead of waiting out `busy_timeout`.
  //
  // The one rule that reads an Issue's state: a cached "not open" is positive evidence that it
  // closed, and the only thing that deletes a pin. What is not cached says nothing, so an Issue
  // missing from a listing (they stop at 100) never costs its pin.
  const closedIssue = (item: Item): boolean => item.kind === "issue" && item.state !== "OPEN";

  const write = db.transaction((repo: string, key: string, stored: Uint8Array, items: Item[]): boolean => {
    if (selectTracked.get(repo) === null) return false;
    upsertValue.run(key, clock(), stored);
    deleteLinks.run(key);
    for (const item of items) {
      for (const link of item.links) insertLink.run(key, repo, item.number, foldRepo(link.repo), link.number);
      // The write that brings the closed state is where the store learns a pin's Issue closed.
      if (closedIssue(item)) deletePin.run(repo, item.number);
    }
    return true;
  });

  // A cache row, and the decode memo seeded with the very value it wrote: the frame after a write
  // reads what it just stored, and decoding the bytes back would be that frame paying for a value
  // it already has. What is memoised is the caller's own object, handed on as it stands — as what a
  // read decodes is — so no caller writes to it.
  const writeCache = (repo: string, key: string, value: unknown, stored: Uint8Array, items: Item[]): boolean => {
    if (!write.immediate(repo, key, stored, items)) return false;
    decoded.set(key, { stored, value });
    return true;
  };

  // The write of a key that has not finished yet. The writes of one key land in the order they
  // were made whatever order their compressions finish in, so the last write made is the one
  // stored, as a synchronous store's was.
  const writing = new Map<string, Promise<unknown>>();
  const inWriteOrder = <T>(key: string, write: () => Promise<T>): Promise<T> => {
    const next = (writing.get(key) ?? Promise.resolve()).then(write);
    // A failed write is its own caller's to hear; the writes queued behind it still run.
    const settled: Promise<void> = next.then(
      () => undefined,
      () => undefined,
    );
    writing.set(key, settled);
    void settled.then(() => {
      if (writing.get(key) === settled) writing.delete(key);
    });
    return next;
  };

  const untrack = db.transaction((repo: string): boolean => {
    const id = repoId(repo);
    // The name has to be the Allowlist's own, checked here so nothing is reported untracked that
    // was not: GitHub redirects a name it renamed, and track stored the name it answered with.
    if (selectTracked.get(id) === null) return false;
    const prefix = `item:${id}:`;
    const commitPrefix = `commit:${id}:`;
    const treePrefix = `tree:${id}:`;
    const blobPrefix = `blob:${id}:`;
    const readmePrefix = `readme:${id}:`;
    deleteRepo.run(id);
    deleteKey(repoKey(id));
    deleteKey(defaultBranchHeadKey(id));
    deleteKey(commitHistoryKey(id));
    deletePrefix.run(prefix, prefix);
    deletePrefix.run(commitPrefix, commitPrefix);
    deletePrefix.run(treePrefix, treePrefix);
    deletePrefix.run(blobPrefix, blobPrefix);
    deletePrefix.run(readmePrefix, readmePrefix);
    deletePinsRepo.run(id);
    deleteClonesRepo.run(id);
    deleteRepoReplies.run(id);
    deleteRepoNotes.run(id);
    deleteRepoQueries.run(id);
    deleteLinksPrefix.run(prefix, prefix);
    // The rows that went by prefix are nobody's listing now, and neither is what they decoded to.
    decoded.clear();
    return true;
  });

  const writeClone = db.transaction((repo: string, path: string): boolean => {
    const id = repoId(repo);
    if (selectTracked.get(id) === null) return false;
    upsertClone.run(id, path);
    return true;
  });

  const writeQuery = db.transaction((query: string, repo: string): boolean => {
    const id = repoId(repo);
    if (selectTracked.get(id) === null) return false;
    upsertQuery.run(query, id);
    deleteOldQueries.run();
    return true;
  });

  // The Allowlist check and the delete share one transaction, as putRepo's do: an untrack racing an
  // unpin leaves no pin behind either way. An Issue the store holds no pin for is no unpin: the
  // owner asked to take off a pin that is not there, and only a delete that took one says so.
  const removePin = db.transaction((repo: string, number: number): boolean => {
    if (selectTracked.get(repo) === null) return false;
    return deletePin.run(repo, number).changes > 0;
  });

  // A Note is the owner's writing, not cache, and its writes share the Allowlist check's transaction
  // with the row: an untrack racing a write leaves no Note behind, and a reply never lands on a Note
  // the store no longer holds.
  const writeNote = db.transaction((asked: NewNote): Note | null => {
    const repo = repoId(subjectRepo(asked.subject));
    if (selectTracked.get(repo) === null) return null;
    const now = clock();
    const { anchor, location } = asked;
    const row = insertNote.get(
      repo,
      asked.subject,
      anchor,
      location.path,
      location.side,
      location.firstLine,
      location.lastLine,
      JSON.stringify(location.lines),
      asked.author,
      asked.body,
      now,
      now,
    );
    if (row === null) return null;
    return {
      id: row.id,
      repo,
      subject: asked.subject,
      anchor,
      location,
      author: asked.author,
      body: asked.body,
      resolved: false,
      createdAt: new Date(now),
      updatedAt: new Date(now),
      replies: [],
    };
  });

  // The row is read before the write so the Clock only moves for a change that lands, and the Note
  // goes back carrying its replies as they stand.
  const rewriteNote = db.transaction((id: number, body: string): Note | null => {
    const row = selectNote.get(id);
    if (row === null) return null;
    const now = clock();
    updateNoteBody.run(body, now, id);
    return toNote({ ...row, body, updated_at: now }, selectReplies.all(id));
  });

  const markNote = db.transaction((id: number, resolved: boolean): Note | null => {
    const row = selectNote.get(id);
    if (row === null) return null;
    const now = clock();
    const flag = resolved ? 1 : 0;
    updateNoteResolved.run(flag, now, id);
    return toNote({ ...row, resolved: flag, updated_at: now }, selectReplies.all(id));
  });

  const removeNote = db.transaction((id: number): boolean => {
    deleteNoteReplies.run(id);
    return deleteNoteRow.run(id).changes > 0;
  });

  const writeReply = db.transaction((id: number, author: NoteAuthor, body: string): Note | null => {
    const row = selectNote.get(id);
    if (row === null || selectTracked.get(row.repo) === null) return null;
    const now = clock();
    insertReplyRow.run(id, author, body, now, now);
    return toNote(row, selectReplies.all(id));
  });

  // A reply's own writes check the Allowlist of the repository its Note belongs to, in the transaction
  // with the row, so an untrack that has just deleted the Note takes the write with it.
  const rewriteReply = db.transaction((id: number, body: string): Note | null => {
    const reply = selectReply.get(id);
    if (reply === null) return null;
    const note = selectNote.get(reply.note_id);
    if (note === null || selectTracked.get(note.repo) === null) return null;
    const now = clock();
    updateReplyBody.run(body, now, id);
    return toNote(note, selectReplies.all(note.id));
  });

  const removeReply = db.transaction((id: number): boolean => {
    const reply = selectReply.get(id);
    if (reply === null) return false;
    const note = selectNote.get(reply.note_id);
    if (note === null || selectTracked.get(note.repo) === null) return false;
    return deleteReplyRow.run(id).changes > 0;
  });

  /** A cached listing already decoded, so one repository's items are read once for many lookups. */
  type DecodedListing<Row extends Item = Item> = { fetchedAt: Date; items: Row[] };

  /** Which of an Item's two cache rows was fetched last. */
  type FresherRow<Row extends Item> = { from: "listing"; item: Row } | { from: "detail"; detail: ItemDetail };

  /** The fresher of an Item's two cache rows: the Item to show, and every Link it carries. */
  type FreshestItem = { item: Item; links: Item["links"] };

  const listed = (listing: RepoItems): Item[] => [
    ...listing.openPRs,
    ...listing.openIssues,
    ...listing.closedPRsLast30Days,
    ...listing.closedLast30Days,
  ];

  const decodeListing = (row: Cached<RepoItems> | null): DecodedListing | null =>
    row === null ? null : { fetchedAt: row.fetchedAt, items: listed(row.value) };

  // An Item has two cache rows that age apart: a listing is rewritten by every poll, a detail only
  // when its own page is read. So the fresher row wins, and a pin cannot outlive the state a poll
  // brought — an Issue the page cached open and the listing since saw close. A tie goes to the
  // listing: it is the row a poll keeps current, and the one the pin rule is judged against. A
  // listing that does not carry the Item says nothing about it (open issues stop at 100), so it
  // never takes the detail's place.
  const fresherRow = <Row extends Item>(
    detail: Cached<ItemDetail> | null,
    listing: DecodedListing<Row> | null,
    number: number,
  ): FresherRow<Row> | null => {
    const item = listing?.items.find((each) => each.number === number) ?? null;
    if (listing !== null && item !== null && (detail === null || listing.fetchedAt.getTime() >= detail.fetchedAt.getTime())) {
      return { from: "listing", item };
    }
    return detail === null ? null : { from: "detail", detail: detail.value };
  };

  // A listing carries only the Links its body writes, never those a comment writes — those come with
  // the detail — so a listing that wins keeps its detail's too.
  const fresherItem = (detail: Cached<ItemDetail> | null, listing: DecodedListing | null, number: number): FreshestItem | null => {
    const fresher = fresherRow(detail, listing, number);
    if (fresher === null) return null;
    if (fresher.from === "detail") return { item: fresher.detail.item, links: fresher.detail.item.links };
    return { item: fresher.item, links: [...fresher.item.links, ...(detail?.value.item.links ?? [])] };
  };

  const itemSummary = (repo: string, number: number): Item | null => {
    const id = repoId(repo);
    return fresherItem(read<ItemDetail>(itemKey(id, number)), decodeListing(read<RepoItems>(repoKey(id))), number)?.item ?? null;
  };

  const pullRequestFlags = (repo: string, number: number): PullRequestFlags | null => {
    const id = repoId(repo);
    const row = read<RepoItems>(repoKey(id));
    const open = row === null ? null : { fetchedAt: row.fetchedAt, items: row.value.openPRs };
    const cached = read<ItemDetail>(itemKey(id, number));
    const fresher = fresherRow(cached, open, number);
    if (fresher === null) return null;
    if (fresher.from === "detail") {
      const { item, reviewDecision, copilot, checks } = fresher.detail;
      return { isDraft: item.isDraft, reviewDecision, copilot, checks: null, runs: checks };
    }
    const { isDraft, reviewDecision, copilot, checks } = fresher.item;
    // A listing holds no runs, and every poll makes it the newer row, so without this a passing PR
    // would lose its count minutes after its page was read. The owner accepts that the total can be
    // slightly out of date when checks were added since; a count never stands beside another state.
    const older = cached?.value.checks ?? [];
    const runs = checks === "SUCCESS" && groupOfRuns(older)?.group === "success" ? older : null;
    return { isDraft, reviewDecision, copilot, checks, runs };
  };

  // The Allowlist check, the Issue lookup and the write share one transaction, as putRepo's do:
  // an untrack racing a pin leaves no pin behind, and no pin outlives its Issue closing.
  const writePin = db.transaction((repo: string, number: number): PinOutcome => {
    if (selectTracked.get(repo) === null) return "untracked";
    const item = itemSummary(repo, number);
    if (item === null) return "missing";
    if (item.kind !== "issue") return "not-an-issue";
    if (closedIssue(item)) return "closed";
    insertPin.run(repo, number);
    return "pinned";
  });

  const incomingLinks = (repo: string, number: number): Item[] => {
    const target = repoId(repo);
    // Each repository's listing is decoded once, however many of its Items link here.
    const listings = new Map<string, DecodedListing | null>();
    const listing = (source: string): DecodedListing | null => {
      let decoded = listings.get(source);
      if (decoded === undefined) {
        decoded = decodeListing(read<RepoItems>(repoKey(source)));
        listings.set(source, decoded);
      }
      return decoded;
    };
    // A Link row says where to look; the cached Item decides, from whichever of its rows was
    // fetched last: the fresher row's Links, plus the detail's when the listing won, since a
    // listing carries no Link a comment writes. A newer detail that dropped the Link wins over an
    // older listing that still has it. Both rows carry the body's Links, so the same Link twice is
    // one Link.
    const judged = (links: Item["links"]): Item["links"] => {
      const seen = new Set<string>();
      return links.filter((link) => {
        const key = `${foldRepo(link.repo)}#${link.number}:${link.kind}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    };
    return selectSources
      .all(target, number)
      .map((row) => fresherItem(read<ItemDetail>(itemKey(row.source_repo, row.source_number)), listing(row.source_repo), row.source_number))
      .filter((chosen): chosen is FreshestItem => chosen !== null)
      .filter((chosen) => chosen.links.some((link) => foldRepo(link.repo) === target && link.number === number))
      // The Item goes back as judged, carrying the merged Links, so a consumer reading its `links`
      // sees the Link a listing could not carry.
      .map((chosen) => ({ ...chosen.item, links: judged(chosen.links) }));
  };

  return {
    trackedRepositories: () => listRepos.all().map((row) => row.repo),
    track: (repo) => {
      insertRepo.run(repoId(repo));
    },
    untrack,
    clones: (repo) => selectClones.all(repoId(repo)).map((row) => row.path),
    trackClone: (repo, path) => writeClone.immediate(repo, path),
    untrackClone: (path) => deleteClonePath.run(path).changes > 0,
    pins: () => selectPins.all(),
    isPinned: (repo, number) => selectPin.get(repoId(repo), number) !== null,
    pin: (repo, number) => writePin.immediate(repoId(repo), number),
    unpin: (repo, number) => removePin.immediate(repoId(repo), number),
    getRepo: (repo) => read<RepoItems>(repoKey(repoId(repo))),
    putRepo: (repo, items) => {
      const id = repoId(repo);
      const key = repoKey(id);
      // The compression starts now, off the main thread, so the frame that landed this write draws
      // while it runs; only the transaction waits for an earlier write of this key to land.
      const compressed = compress(items);
      // The write that hears this failure is queued behind others, so it may attach its handler a
      // turn late: until then the rejection would be the process's to end.
      void compressed.catch(() => undefined);
      return inWriteOrder(key, async () => writeCache(id, key, items, await compressed, listed(items)));
    },
    getItem: (repo, number) => read<ItemDetail>(itemKey(repoId(repo), number)),
    putItem: (repo, number, detail) => writeCache(repoId(repo), itemKey(repoId(repo), number), detail, encode(detail), [detail.item]),
    getCommitFiles: (repo, sha) => read<CommitFiles>(commitKey(repoId(repo), sha)),
    putCommitFiles: (repo, sha, commit) =>
      writeCache(repoId(repo), commitKey(repoId(repo), sha), commit, encode(commit), []),
    getCommitTree: (repo, sha) => read<CommitTree>(commitTreeKey(repoId(repo), sha)),
    putCommitTree: (repo, sha, tree) =>
      writeCache(repoId(repo), commitTreeKey(repoId(repo), sha), tree, encode(tree), []),
    getBlobContents: (repo, sha) => read<BlobContents>(blobKey(repoId(repo), sha)),
    putBlobContents: (repo, sha, contents) =>
      writeCache(repoId(repo), blobKey(repoId(repo), sha), contents, encode(contents), []),
    getDefaultBranchHead: (repo) => read<DefaultBranchHead | null>(defaultBranchHeadKey(repoId(repo))),
    putDefaultBranchHead: (repo, head) =>
      writeCache(repoId(repo), defaultBranchHeadKey(repoId(repo)), head, encode(head), []),
    getCommitHistory: (repo) => read<CommitHistoryPage>(commitHistoryKey(repoId(repo))),
    putCommitHistory: (repo, page) =>
      writeCache(repoId(repo), commitHistoryKey(repoId(repo)), page, encode(page), []),
    getReadme: (repo, sha) => read<Readme | null>(readmeKey(repoId(repo), sha)),
    putReadme: (repo, sha, readme) =>
      writeCache(repoId(repo), readmeKey(repoId(repo), sha), readme, encode(readme), []),
    itemSummary,
    pullRequestFlags,
    incomingLinks,
    setting: (key) => selectSetting.get(key)?.value ?? null,
    putSetting: (key, value) => {
      upsertSetting.run(key, value);
    },
    queryHistory: () => selectQueries.all().map((row) => row.query),
    rememberQuery: (query, repo) => writeQuery.immediate(query, repo),
    revision,
    notesOn: (subject) => selectNotes.all(subject).map((row) => toNote(row, selectReplies.all(row.id))),
    note: (id) => readNote(selectNote.get(id)),
    createNote: (note) => writeNote.immediate(note),
    editNote: (id, body) => rewriteNote.immediate(id, body),
    deleteNote: (id) => removeNote.immediate(id),
    setNoteResolved: (id, resolved) => markNote.immediate(id, resolved),
    addReply: (id, author, body) => writeReply.immediate(id, author, body),
    reply: (id) => {
      const row = selectReply.get(id);
      return row === null ? null : toReply(row);
    },
    editReply: (id, body) => rewriteReply.immediate(id, body),
    deleteReply: (id) => removeReply.immediate(id),
    close: () => db.close(),
  };
}
