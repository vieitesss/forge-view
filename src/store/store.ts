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
  /** Removes a Tracked Repository together with every cached row about it, and its Pinned Issues.
   * Answers false, and changes nothing, for a name the Allowlist does not hold. */
  untrack(repo: string): boolean;
  /** The owner's Pinned Issues, as the repository and number each was pinned by. */
  pins(): Array<{ repo: string; number: number }>;
  /** Whether this Item is one of the owner's Pinned Issues. */
  isPinned(repo: string, number: number): boolean;
  /**
   * Pins an open Issue of a Tracked Repository. `pinned` again for one already pinned; refused for
   * a repository outside the Allowlist, a PR, or an Issue known closed.
   */
  pin(repo: string, number: number): PinOutcome;
  /** Unpins; refused (false) for a repository outside the Allowlist, so no pin outlives untrack either. */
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
  /** An Item's summary, from whichever of its cached detail and its cached repository listing was fetched last. */
  itemSummary(repo: string, number: number): Item | null;
  /**
   * Cached Items in Tracked Repositories whose Links point at this Item. Each is read from
   * whichever of its cached detail and its cached repository listing was fetched last, and it is
   * returned carrying the Links it was judged on: the fresher row's, plus the detail's when the
   * listing won, since a listing carries no Link a comment writes. A newer detail that dropped the
   * Link wins over an older listing that still has it.
   */
  incomingLinks(repo: string, number: number): Item[];
  /**
   * Every saved Agent Session record, as the `key` it was saved under and the value written there
   * — exactly what `src/agent` wrote, since GitHub cannot refetch one. Undecodable is skipped, not
   * an error. What a value means, and whether it is still one this server wrote, is the business of
   * the kind that owns its key.
   */
  agentSessions(): Array<{ key: string; value: unknown }>;
  /** One saved Agent Session record, by the `key` it was saved under; null when there is none. */
  agentSession(key: string): unknown | null;
  /** Saves an Agent Session record under `key`; refused (false) for a repository outside the Allowlist. */
  putAgentSession(repo: string, key: string, value: unknown): boolean;
  /**
   * Replaces the Agent Session record already under `key`; refused (false) when there is none, so a
   * run cannot bring back a record an untrack or a dismissal removed.
   */
  updateAgentSession(repo: string, key: string, value: unknown): boolean;
  /** Forgets one Agent Session record, by the `key` it was saved under. */
  deleteAgentSession(key: string): void;
  /**
   * One of the owner's front-end settings, by the `key` the front end names it with; null when it
   * has never been set. A setting belongs to no repository, so untrack leaves it alone.
   */
  setting(key: string): string | null;
  /** Stores a setting under `key`, replacing what was there: the owner's last choice is the one that counts. */
  putSetting(key: string, value: string): void;
  close(): void;
}

/** What pinning an Issue did; a refusal is the route's to turn into a status. */
export type PinOutcome = "pinned" | "untracked" | "missing" | "not-an-issue" | "closed";

/** Where the app keeps its database: one file under the owner's home directory. */
export const defaultStorePath = (): string => join(homedir(), ".forge-view", "forge-view.db");

const repoKey = (repo: string): string => `repo:${repo}`;
const itemKey = (repo: string, number: number): string => `item:${repo}:${number}`;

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
  db.exec("PRAGMA busy_timeout = 5000");
  // WAL lets a reader read while another process writes. It is a file-level mode with
  // sidecar files, so an in-memory database has nothing to switch.
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");

  // The Allowlist is always created first: a schema change must never cost the owner their list.
  db.exec("CREATE TABLE IF NOT EXISTS allowlist (repo TEXT PRIMARY KEY)");
  // Agent Session records are the app's own state, not cache: GitHub cannot refetch them and the
  // owner dismisses them by hand, so they outlive a cache schema change in their own table.
  db.exec("CREATE TABLE IF NOT EXISTS agent_session (key TEXT PRIMARY KEY, repo TEXT NOT NULL, value BLOB NOT NULL)");
  // Pinned Issues are the owner's own choice, not cache: a cache schema change drops what GitHub
  // can refetch, and a pin is not that. They live here, next to the Allowlist and Agent Sessions.
  db.exec("CREATE TABLE IF NOT EXISTS pin (repo TEXT NOT NULL, number INTEGER NOT NULL, PRIMARY KEY (repo, number))");
  // A front end's settings are the owner's own choices too, and a small table holds them all: what
  // a key means is the front end's business, not the store's.
  db.exec("CREATE TABLE IF NOT EXISTS setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)");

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
  const selectPins = db.query<{ repo: string; number: number }, []>("SELECT repo, number FROM pin ORDER BY rowid");
  const selectPin = db.query<unknown, [string, number]>("SELECT 1 FROM pin WHERE repo = ? AND number = ?");
  const insertPin = db.query<unknown, [string, number]>("INSERT OR IGNORE INTO pin (repo, number) VALUES (?, ?)");
  const deletePin = db.query<unknown, [string, number]>("DELETE FROM pin WHERE repo = ? AND number = ?");
  const deletePinsRepo = db.query<unknown, [string]>("DELETE FROM pin WHERE repo = ?");
  const selectSetting = db.query<{ value: string }, [string]>("SELECT value FROM setting WHERE key = ?");
  const upsertSetting = db.query<unknown, [string, string]>("INSERT OR REPLACE INTO setting (key, value) VALUES (?, ?)");
  const upsertSession = db.query<unknown, [string, string, Uint8Array]>(
    "INSERT OR REPLACE INTO agent_session (key, repo, value) VALUES (?, ?, ?)",
  );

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

  /** A record read from a row: an undecodable one is a miss, never a crash. */
  const decodeRow = (value: Uint8Array): unknown | null => {
    try {
      return decode<unknown>(value);
    } catch {
      return null;
    }
  };

  const untrack = db.transaction((repo: string): boolean => {
    const id = repoId(repo);
    // The name has to be the Allowlist's own, checked here so nothing is reported untracked that
    // was not: GitHub redirects a name it renamed, and track stored the name it answered with.
    if (selectTracked.get(id) === null) return false;
    const prefix = `item:${id}:`;
    deleteRepo.run(id);
    deleteKey(repoKey(id));
    deletePrefix.run(prefix, prefix);
    deleteSessionRepo.run(id);
    deletePinsRepo.run(id);
    deleteLinksPrefix.run(prefix, prefix);
    // The rows that went by prefix are nobody's listing now, and neither is what they decoded to.
    decoded.clear();
    return true;
  });

  // The Allowlist check and the delete share one transaction, as putRepo's do: an untrack racing an
  // unpin leaves no pin behind either way. Nothing to unpin is still a success — a pin is the
  // owner's to remove, and removing what is gone is what they asked for.
  const removePin = db.transaction((repo: string, number: number): boolean => {
    if (selectTracked.get(repo) === null) return false;
    deletePin.run(repo, number);
    return true;
  });

  /** A cached listing already decoded, so one repository's items are read once for many lookups. */
  type DecodedListing = { fetchedAt: Date; items: Item[] };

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
  // never takes the detail's place. A listing carries only the Links its body writes, never those
  // a comment writes — those come with the detail — so a listing that wins keeps its detail's too.
  const fresherItem = (detail: Cached<ItemDetail> | null, listing: DecodedListing | null, number: number): FreshestItem | null => {
    const listedItem = listing === null ? null : (listing.items.find((item) => item.number === number) ?? null);
    const listingFetchedLast =
      listing !== null && listedItem !== null && (detail === null || listing.fetchedAt.getTime() >= detail.fetchedAt.getTime());
    if (listingFetchedLast) return { item: listedItem, links: [...listedItem.links, ...(detail?.value.item.links ?? [])] };
    if (detail !== null) return { item: detail.value.item, links: detail.value.item.links };
    return listedItem === null ? null : { item: listedItem, links: listedItem.links };
  };

  const itemSummary = (repo: string, number: number): Item | null => {
    const id = repoId(repo);
    return fresherItem(read<ItemDetail>(itemKey(id, number)), decodeListing(read<RepoItems>(repoKey(id))), number)?.item ?? null;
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
    itemSummary,
    incomingLinks,
    agentSessions: () => {
      const rows: Array<{ key: string; value: unknown }> = [];
      for (const row of selectSessionValues.all()) {
        const value = decodeRow(row.value);
        if (value !== null) rows.push({ key: row.key, value });
      }
      return rows;
    },
    agentSession: (key) => {
      const row = selectSessionValue.get(key);
      return row === null ? null : decodeRow(row.value);
    },
    putAgentSession: (repo, key, value) => writeSession.immediate(repoId(repo), key, value),
    updateAgentSession: (repo, key, value) => updateSession.immediate(repoId(repo), key, value),
    deleteAgentSession: (key) => {
      deleteSessionKey.run(key);
    },
    setting: (key) => selectSetting.get(key)?.value ?? null,
    putSetting: (key, value) => {
      upsertSetting.run(key, value);
    },
    close: () => db.close(),
  };
}
