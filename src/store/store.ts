// The Allowlist, the Agent Session records and the disposable cache in one SQLite file. The
// Allowlist and the Agent Session records are the owner's data; every cached row can be
// refetched from GitHub, so the cache is shaped for small size, not for reading by eye: JSON
// compressed with zstd, one row per RepoItems or ItemDetail. No polling here — this module only
// stores what `src/github` fetched and what `src/agent` ran.

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { systemClock, type Clock } from "../clock.ts";
import { CACHE_SCHEMA_VERSION, type Item, type ItemDetail, type RepoItems } from "../github/types.ts";
import { foldRepo, repoId } from "../repo-id.ts";

// On a `CACHE_SCHEMA_VERSION` mismatch the cache tables are dropped and recreated; the
// Allowlist and the Agent Session records survive, because neither is cache.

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
  /** Stores the listing; refused (false) for a repository not in the Allowlist, so no row outlives untrack. */
  putRepo(repo: string, items: RepoItems): boolean;
  /** Issues and PRs share one number space per repository, so an Item is found by number alone. */
  getItem(repo: string, number: number): Cached<ItemDetail> | null;
  /** Stores the detail; refused (false) for a repository not in the Allowlist. */
  putItem(repo: string, number: number, detail: ItemDetail): boolean;
  /** An Item's summary, from its cached detail, else from the cached repository listing. */
  itemSummary(repo: string, number: number): Item | null;
  /** Cached Items in Tracked Repositories whose Links point at this Item; a cached detail beats its listing row. */
  incomingLinks(repo: string, number: number): Item[];
  /**
   * Every saved Agent Session record whose key `under` accepts, as `src/agent` wrote it: GitHub
   * cannot refetch one. A scan names its own key space, so it never judges another kind's record
   * — refused records are dropped, and a scan that answered for the whole table would drop every
   * record that is not its own. A record `valid` refuses, like an undecodable one, is not a
   * record: it is skipped, and not read again. A scan that names no keys — a test's, that reads
   * what the code wrote — judges every record.
   */
  agentSessions<T>(under?: (key: string) => boolean, valid?: (record: unknown) => boolean): T[];
  /** One saved Agent Session record, by the `key` it was saved under; null when there is none. */
  agentSession<T>(key: string, valid?: (record: unknown) => boolean): T | null;
  /** Saves an Agent Session record under `key`; refused (false) for a repository outside the Allowlist. */
  putAgentSession(repo: string, key: string, value: unknown): boolean;
  /**
   * Replaces the Agent Session record already under `key`; refused (false) when there is none, so a
   * run cannot bring back a record an untrack or a dismissal removed.
   */
  updateAgentSession(repo: string, key: string, value: unknown): boolean;
  /** Forgets one Agent Session record, by the `key` it was saved under. */
  deleteAgentSession(key: string): void;
  close(): void;
}

/** Where the app keeps its database: one file under the owner's home directory. */
export const defaultStorePath = (): string => join(homedir(), ".forge-view", "forge-view.db");

const repoKey = (repo: string): string => `repo:${repo}`;
const itemKey = (repo: string, number: number): string => `item:${repo}:${number}`;

const encode = (value: unknown): Uint8Array => Bun.zstdCompressSync(JSON.stringify(value));

const decode = <T>(stored: Uint8Array): T =>
  JSON.parse(new TextDecoder().decode(Bun.zstdDecompressSync(stored))) as T;

/**
 * Opens the database, creating it and its directory when missing. `":memory:"` gives a
 * throwaway store, which is what the tests use.
 */
export function openStore(path: string = defaultStorePath(), clock: Clock = systemClock): Store {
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
  // Agent Session records are the app's own state, not cache: GitHub cannot refetch them and the
  // owner dismisses them by hand, so they outlive a cache schema change in their own table.
  db.exec("CREATE TABLE IF NOT EXISTS agent_session (key TEXT PRIMARY KEY, repo TEXT NOT NULL, value BLOB NOT NULL)");

  const { user_version: version } = db.query<{ user_version: number }, []>("PRAGMA user_version").get() ?? {
    user_version: 0,
  };
  if (version !== CACHE_SCHEMA_VERSION) {
    db.exec("DROP TABLE IF EXISTS cache");
    db.exec("DROP TABLE IF EXISTS links");
    db.exec(`PRAGMA user_version = ${CACHE_SCHEMA_VERSION}`);
  }
  db.exec("CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, fetched_at INTEGER NOT NULL, value BLOB NOT NULL)");
  // Every Link of every cached Item, written with its cache row: finding the Items that point at
  // one Item reads these rows instead of decompressing the whole cache.
  db.exec(
    "CREATE TABLE IF NOT EXISTS links (key TEXT NOT NULL, source_repo TEXT NOT NULL, source_number INTEGER NOT NULL, repo TEXT NOT NULL, number INTEGER NOT NULL)",
  );
  db.exec("CREATE INDEX IF NOT EXISTS links_key ON links (key)");
  db.exec("CREATE INDEX IF NOT EXISTS links_target ON links (repo, number)");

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
  const selectSessionValues = db.query<{ key: string; value: Uint8Array }, []>("SELECT key, value FROM agent_session");
  const selectSessionValue = db.query<{ value: Uint8Array }, [string]>("SELECT value FROM agent_session WHERE key = ?");
  const selectSessionKey = db.query<unknown, [string]>("SELECT 1 FROM agent_session WHERE key = ?");
  const deleteSessionKey = db.query<unknown, [string]>("DELETE FROM agent_session WHERE key = ?");
  const deleteSessionRepo = db.query<unknown, [string]>("DELETE FROM agent_session WHERE repo = ?");
  const upsertSession = db.query<unknown, [string, string, Uint8Array]>(
    "INSERT OR REPLACE INTO agent_session (key, repo, value) VALUES (?, ?, ?)",
  );

  const read = <T>(key: string): Cached<T> | null => {
    const row = selectValue.get(key);
    if (row === null) return null;
    let value: T;
    try {
      value = decode<T>(row.value);
    } catch {
      // The cache is disposable: an unreadable row is a miss, and the next fetch refills it.
      deleteKey(key);
      return null;
    }
    return { value, fetchedAt: new Date(row.fetched_at) };
  };
  const deleteKey = (key: string): void => {
    deleteValue.run(key);
    deleteLinks.run(key);
  };
  // The tracked check and the write share one transaction, so an untrack between a fetch
  // and its write leaves no row behind. Run IMMEDIATE: a read that upgrades to a write fails
  // at once under another process's lock instead of waiting out `busy_timeout`.
  const write = db.transaction((repo: string, key: string, value: unknown, items: Item[]): boolean => {
    if (selectTracked.get(repo) === null) return false;
    upsertValue.run(key, clock(), encode(value));
    deleteLinks.run(key);
    for (const item of items) {
      for (const link of item.links) insertLink.run(key, repo, item.number, foldRepo(link.repo), link.number);
    }
    return true;
  });

  // Same tracked check, same transaction: an untrack between a run's start and its finish leaves
  // no session record behind.
  const writeSession = db.transaction((repo: string, key: string, value: unknown): boolean => {
    if (selectTracked.get(repo) === null) return false;
    upsertSession.run(key, repo, encode(value));
    return true;
  });

  // An update, not a write: the record has to be there already. So a run that outlives an untrack
  // cannot put its record back, not even once the repository is tracked again.
  const updateSession = db.transaction((repo: string, key: string, value: unknown): boolean => {
    if (selectSessionKey.get(key) === null) return false;
    upsertSession.run(key, repo, encode(value));
    return true;
  });

  /** A record read from a row: skipped when it cannot be decoded, dropped when `valid` refuses it. */
  const sessionFrom = <T>(key: string, value: Uint8Array, valid: (record: unknown) => boolean): T | null => {
    let record: unknown;
    try {
      record = decode<unknown>(value);
    } catch {
      // An unreadable record has nothing to fall back on: it is skipped, never a crash.
      return null;
    }
    if (valid(record)) return record as T;
    // Nor has one of a shape this app never wrote: it is dropped, so it never comes back.
    deleteSessionKey.run(key);
    return null;
  };

  const untrack = db.transaction((repo: string): void => {
    const id = repoId(repo);
    const prefix = `item:${id}:`;
    deleteRepo.run(id);
    deleteKey(repoKey(id));
    deletePrefix.run(prefix, prefix);
    deleteSessionRepo.run(id);
    deleteLinksPrefix.run(prefix, prefix);
  });

  const listed = (listing: RepoItems): Item[] => [
    ...listing.openPRs,
    ...listing.openIssues,
    ...listing.closedPRsLast30Days,
    ...listing.closedLast30Days,
  ];

  const itemSummary = (repo: string, number: number): Item | null => {
    const id = repoId(repo);
    const detail = read<ItemDetail>(itemKey(id, number));
    if (detail !== null) return detail.value.item;
    const listing = read<RepoItems>(repoKey(id))?.value;
    return listing ? (listed(listing).find((item) => item.number === number) ?? null) : null;
  };

  const incomingLinks = (repo: string, number: number): Item[] => {
    const target = repoId(repo);
    // Each repository's listing is decoded once, however many of its Items link here.
    const listings = new Map<string, Item[]>();
    const summary = (source: string, sourceNumber: number): Item | undefined => {
      const detail = read<ItemDetail>(itemKey(source, sourceNumber));
      if (detail !== null) return detail.value.item;
      let items = listings.get(source);
      if (items === undefined) {
        const listing = read<RepoItems>(repoKey(source))?.value;
        items = listing ? listed(listing) : [];
        listings.set(source, items);
      }
      return items.find((item) => item.number === sourceNumber);
    };
    // A Link row says where to look; the cached Item decides, so a newer detail that dropped
    // the Link beats the listing row that still has it.
    return selectSources
      .all(target, number)
      .map((row) => summary(row.source_repo, row.source_number))
      .filter((item): item is Item => item !== undefined)
      .filter((item) => item.links.some((link) => foldRepo(link.repo) === target && link.number === number));
  };

  return {
    trackedRepositories: () => listRepos.all().map((row) => row.repo),
    track: (repo) => {
      insertRepo.run(repoId(repo));
    },
    untrack,
    getRepo: (repo) => read<RepoItems>(repoKey(repoId(repo))),
    putRepo: (repo, items) => write.immediate(repoId(repo), repoKey(repoId(repo)), items, listed(items)),
    getItem: (repo, number) => read<ItemDetail>(itemKey(repoId(repo), number)),
    putItem: (repo, number, detail) => write.immediate(repoId(repo), itemKey(repoId(repo), number), detail, [detail.item]),
    itemSummary,
    incomingLinks,
    agentSessions: <T>(under: (key: string) => boolean = () => true, valid: (record: unknown) => boolean = () => true): T[] => {
      const records: T[] = [];
      for (const row of selectSessionValues.all()) {
        // A scan answers only for the keys it names: another kind's record is not its to drop.
        if (!under(row.key)) continue;
        const record = sessionFrom<T>(row.key, row.value, valid);
        if (record !== null) records.push(record);
      }
      return records;
    },
    agentSession: <T>(key: string, valid: (record: unknown) => boolean = () => true): T | null => {
      const row = selectSessionValue.get(key);
      return row === null ? null : sessionFrom<T>(key, row.value, valid);
    },
    putAgentSession: (repo, key, value) => writeSession.immediate(repoId(repo), key, value),
    updateAgentSession: (repo, key, value) => updateSession.immediate(repoId(repo), key, value),
    deleteAgentSession: (key) => {
      deleteSessionKey.run(key);
    },
    close: () => db.close(),
  };
}
