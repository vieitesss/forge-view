import { Database, SQLiteError } from "bun:sqlite";
import { readFileSync, rmSync, writeFileSync } from "node:fs";

/** How often a waiter tries the lock again. */
const RETRY_MS = 250;

/** Takes the lock through `db`, or returns false while another process holds it. */
const take = (db: Database): boolean => {
  try {
    db.run("BEGIN EXCLUSIVE");
    return true;
  } catch (error) {
    if (error instanceof SQLiteError && error.code === "SQLITE_BUSY") return false;
    throw error;
  }
};

/** What the holder wrote about itself, or "" in the moment before it has. */
const readHolder = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

/**
 * Runs `body` while holding the lock file at `path`, waiting for any process that holds it and
 * telling `write` once which one that is. Waiters take it in no set order.
 *
 * The lock is SQLite's own on an empty database, held by a transaction that writes nothing. The
 * system drops it when the holder's process dies, however it dies, so no lock is ever stale and
 * nothing has to judge whether a holder is still alive. A child process does not inherit it.
 */
export const holdingGateLock = async <T>(
  path: string,
  write: (text: string) => void,
  body: () => Promise<T>,
): Promise<T> => {
  // The lock lasts as long as `db`: a collected Database closes and frees it, so the `finally` that
  // uses `db` also keeps it alive while `body` runs.
  const db = new Database(path, { create: true });
  const holderPath = `${path}.holder`;
  try {
    let told = false;
    while (!take(db)) {
      const holder = told ? "" : readHolder(holderPath);
      if (holder !== "") {
        write(`test: waiting for the full run of ${holder} to finish.\n`);
        told = true;
      }
      await Bun.sleep(RETRY_MS);
    }
    writeFileSync(holderPath, `process ${process.pid} in ${process.cwd()}`);
    try {
      return await body();
    } finally {
      rmSync(holderPath, { force: true });
    }
  } finally {
    db.close();
  }
};
