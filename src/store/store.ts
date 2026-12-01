// The Allowlist and the disposable cache in one SQLite file. Only the Allowlist is the
// owner's data; every cached row can be refetched from GitHub, so the cache is shaped for
// small size, not for reading by eye: JSON compressed with zstd, one row per RepoItems or
// ItemDetail. No polling here — this module only stores what `src/github` fetched.

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import type { ItemDetail, ItemKind, RepoItems } from "../github/types.ts";

/**
 * Bumped whenever the cached shape changes. On a mismatch the cache table is dropped and
 * recreated; the Allowlist survives, because the owner's list is not cache.
 */
const SCHEMA_VERSION = 2;

/** GitHub owners: alphanumeric words joined by single hyphens, no leading/trailing one. */
const OWNER_SHAPE = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;
/** GitHub names: letters, digits, `.`, `_`, `-`; never a dot segment. */
const NAME_SHAPE = /^(?!\.\.?$)[A-Za-z0-9._-]{1,100}$/;

/**
 * The one form of a repository identifier. GitHub's `owner/name` is case-insensitive, so the
 * lowercase form is what the Allowlist and every cache key hold: `Prefapp/Claims` and
 * `prefapp/claims` are one repository, not two. Cache keys use `:` as a separator, and
 * neither shape allows it.
 */
export const repoId = (repo: string): string => {
  const id = repo.toLowerCase();
  const [owner, name, ...rest] = id.split("/");
  if (rest.length > 0 || !owner || !name || owner.length > 39 || !OWNER_SHAPE.test(owner) || !NAME_SHAPE.test(name)) {
    throw new Error(`not an owner/name pair: ${JSON.stringify(repo)}`);
  }
  return id;
};

/** What `src/github` fetched, and when. `fetchedAt` is what the polling loop ages out. */
export interface Cached<T> {
  value: T;
  fetchedAt: Date;
}

export interface Store {
  /** The Allowlist, in the order the owner added each Tracked Repository. */
  trackedRepositories(): string[];
  track(repo: string): void;
  /** Removes a Tracked Repository together with every cached row about it. */
  untrack(repo: string): void;
  getRepo(repo: string): Cached<RepoItems> | null;
  putRepo(repo: string, items: RepoItems): void;
  getItem(repo: string, kind: ItemKind, number: number): Cached<ItemDetail> | null;
  putItem(repo: string, kind: ItemKind, number: number, detail: ItemDetail): void;
  close(): void;
}

/** Where the app keeps its database: one file under the owner's home directory. */
export const defaultStorePath = (): string => join(homedir(), ".forge-view", "forge-view.db");

const repoKey = (repo: string): string => `repo:${repo}`;
const itemKey = (repo: string, kind: ItemKind, number: number): string => `item:${repo}:${kind}:${number}`;

const encode = (value: unknown): Uint8Array => Bun.zstdCompressSync(JSON.stringify(value));

const decode = <T>(stored: Uint8Array): T =>
  JSON.parse(new TextDecoder().decode(Bun.zstdDecompressSync(stored))) as T;

/**
 * Opens the database, creating it and its directory when missing. `":memory:"` gives a
 * throwaway store, which is what the tests use.
 */
export function openStore(path: string = defaultStorePath()): Store {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });

  // Two processes share this file (the app plus a second instance), so a lock held elsewhere
  // is waited out rather than failing the read or write with SQLITE_BUSY.
  db.exec("PRAGMA busy_timeout = 5000");
  // WAL lets a reader read while another process writes. It is a file-level mode with
  // sidecar files, so an in-memory database has nothing to switch.
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");

  // The Allowlist is always created first: a schema change must never cost the owner their list.
  db.exec("CREATE TABLE IF NOT EXISTS allowlist (repo TEXT PRIMARY KEY)");

  const { user_version: version } = db.query<{ user_version: number }, []>("PRAGMA user_version").get() ?? {
    user_version: 0,
  };
  if (version !== SCHEMA_VERSION) {
    db.exec("DROP TABLE IF EXISTS cache");
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }
  db.exec("CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, fetched_at INTEGER NOT NULL, value BLOB NOT NULL)");

  const listRepos = db.query<{ repo: string }, []>("SELECT repo FROM allowlist ORDER BY rowid");
  // IGNORE keeps a re-tracked repository where it was in the owner's order.
  const insertRepo = db.query<unknown, [string]>("INSERT OR IGNORE INTO allowlist (repo) VALUES (?)");
  const deleteRepo = db.query<unknown, [string]>("DELETE FROM allowlist WHERE repo = ?");
  const deleteKey = db.query<unknown, [string]>("DELETE FROM cache WHERE key = ?");
  const deletePrefix = db.query<unknown, [string, string]>(
    "DELETE FROM cache WHERE substr(key, 1, length(?)) = ?",
  );
  const selectValue = db.query<{ fetched_at: number; value: Uint8Array }, [string]>(
    "SELECT fetched_at, value FROM cache WHERE key = ?",
  );
  const upsertValue = db.query<unknown, [string, number, Uint8Array]>(
    "INSERT OR REPLACE INTO cache (key, fetched_at, value) VALUES (?, ?, ?)",
  );

  const read = <T>(key: string): Cached<T> | null => {
    const row = selectValue.get(key);
    if (row === null) return null;
    let value: T;
    try {
      value = decode<T>(row.value);
    } catch {
      // The cache is disposable: an unreadable row is a miss, and the next fetch refills it.
      deleteKey.run(key);
      return null;
    }
    return { value, fetchedAt: new Date(row.fetched_at) };
  };
  const write = (key: string, value: unknown): void => {
    upsertValue.run(key, Date.now(), encode(value));
  };

  const untrack = db.transaction((repo: string): void => {
    const id = repoId(repo);
    const prefix = `item:${id}:`;
    deleteRepo.run(id);
    deleteKey.run(repoKey(id));
    deletePrefix.run(prefix, prefix);
  });

  return {
    trackedRepositories: () => listRepos.all().map((row) => row.repo),
    track: (repo) => {
      insertRepo.run(repoId(repo));
    },
    untrack,
    getRepo: (repo) => read<RepoItems>(repoKey(repoId(repo))),
    putRepo: (repo, items) => write(repoKey(repoId(repo)), items),
    getItem: (repo, kind, number) => read<ItemDetail>(itemKey(repoId(repo), kind, number)),
    putItem: (repo, kind, number, detail) => write(itemKey(repoId(repo), kind, number), detail),
    close: () => db.close(),
  };
}
