import { afterEach, expect, setSystemTime, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";

import type { Item, ItemDetail, RepoItems } from "../github/types.ts";
import { openStore } from "./store.ts";

const temporary = (): { dir: string; path: string } => {
  const dir = mkdtempSync(join(tmpdir(), "forge-view-store-"));
  return { dir, path: join(dir, "forge-view.db") };
};

let files: string[] = [];
afterEach(() => {
  setSystemTime();
  for (const dir of files) rmSync(dir, { recursive: true, force: true });
  files = [];
});

const storePath = (): string => {
  const { dir, path } = temporary();
  files.push(dir);
  // A nested path: opening the store creates the directory the app keeps its database in.
  return join(dirname(path), "nested", "forge-view.db");
};

const pullRequest = (repo: string, number: number): Item => ({
  repo,
  number,
  kind: "pr",
  title: `PR ${number}`,
  state: "OPEN",
  author: "vieitesprefapp",
  url: `https://github.com/${repo}/pull/${number}`,
  updatedAt: "2026-01-02T03:04:05Z",
  body: "Body with a Link to another Item.",
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  links: [{ repo: "prefapp/tfm", number: 7, closing: true }],
});

const repoItems = (repo: string): RepoItems => ({
  repo,
  url: `https://github.com/${repo}`,
  openPRs: [
    { ...pullRequest(repo, 1), checks: null, reviewDecision: null, inFlight: true },
    { ...pullRequest(repo, 2), checks: null, reviewDecision: null, inFlight: false },
  ],
  openIssues: [],
  mergedLast30Days: [],
  closedLast30Days: [],
});

const itemDetail = (repo: string, number: number): ItemDetail => ({
  item: pullRequest(repo, number),
  comments: [{ author: "vieitesprefapp", body: "Comment", createdAt: "2026-01-02T03:04:05Z", url: "u", path: null, line: null }],
  reviewThreads: [],
  checks: [],
  files: [],
  commits: [],
});

test("tracked repositories come back in the order they were tracked", () => {
  const store = openStore(":memory:");
  store.track("prefapp/claims");
  store.track("prefapp/tfm");
  store.track("firestartr-pro/firestartr");

  expect(store.trackedRepositories()).toEqual([
    "prefapp/claims",
    "prefapp/tfm",
    "firestartr-pro/firestartr",
  ]);

  store.track("prefapp/claims");
  expect(store.trackedRepositories()).toEqual([
    "prefapp/claims",
    "prefapp/tfm",
    "firestartr-pro/firestartr",
  ]);

  store.untrack("prefapp/tfm");
  expect(store.trackedRepositories()).toEqual(["prefapp/claims", "firestartr-pro/firestartr"]);
});

test("untrack drops that repository's cache rows and no others", () => {
  const store = openStore(":memory:");
  store.track("prefapp/claims");
  store.track("prefapp/claims-v2");
  store.putRepo("prefapp/claims", repoItems("prefapp/claims"));
  store.putItem("prefapp/claims", "pr", 1, itemDetail("prefapp/claims", 1));
  store.putRepo("prefapp/claims-v2", repoItems("prefapp/claims-v2"));
  store.putItem("prefapp/claims-v2", "issue", 3, itemDetail("prefapp/claims-v2", 3));

  store.untrack("prefapp/claims");

  expect(store.getRepo("prefapp/claims")).toBeNull();
  expect(store.getItem("prefapp/claims", "pr", 1)).toBeNull();
  expect(store.getRepo("prefapp/claims-v2")).not.toBeNull();
  expect(store.getItem("prefapp/claims-v2", "issue", 3)).not.toBeNull();
});

test("put then get round-trips the value and its fetched-at time", () => {
  setSystemTime(new Date("2026-03-04T05:06:07.000Z"));
  const store = openStore(":memory:");
  const items = repoItems("prefapp/claims");
  const detail = itemDetail("prefapp/claims", 465);

  expect(store.getRepo("prefapp/claims")).toBeNull();

  store.putRepo("prefapp/claims", items);
  store.putItem("prefapp/claims", "pr", 465, detail);

  const cachedRepo = store.getRepo("prefapp/claims");
  expect(cachedRepo?.value).toEqual(items);
  expect(cachedRepo?.fetchedAt.getTime()).toBe(new Date("2026-03-04T05:06:07.000Z").getTime());

  const cachedItem = store.getItem("prefapp/claims", "pr", 465);
  expect(cachedItem?.value).toEqual(detail);
  expect(cachedItem?.fetchedAt.getTime()).toBe(new Date("2026-03-04T05:06:07.000Z").getTime());

  store.putRepo("prefapp/claims", { ...items, openIssues: [pullRequest("prefapp/claims", 9)] });
  expect(store.getRepo("prefapp/claims")?.value.openIssues).toHaveLength(1);
});

test("an invalid repository name is rejected", () => {
  const store = openStore(":memory:");
  for (const bad of ["daggerverse", "prefapp", "prefapp/", "/claims", "prefapp/cla ims", "a/b/c", "prefapp/claims:1"]) {
    expect(() => store.track(bad)).toThrow();
  }
  expect(store.trackedRepositories()).toEqual([]);
});

test("a schema version bump keeps the Allowlist and drops the cache", () => {
  const path = storePath();
  const first = openStore(path);
  first.track("prefapp/claims");
  first.putRepo("prefapp/claims", repoItems("prefapp/claims"));
  first.close();

  const raw = new Database(path);
  raw.exec("PRAGMA user_version = 999");
  raw.close();

  const second = openStore(path);
  expect(second.trackedRepositories()).toEqual(["prefapp/claims"]);
  expect(second.getRepo("prefapp/claims")).toBeNull();
  second.close();
});

test("a row cached under version 1, before PR checks, review decision and commits, is a miss", () => {
  const path = storePath();
  const first = openStore(path);
  first.track("prefapp/claims");
  first.putRepo("prefapp/claims", repoItems("prefapp/claims"));
  first.putItem("prefapp/claims", "pr", 1, itemDetail("prefapp/claims", 1));
  first.close();

  const raw = new Database(path);
  raw.exec("PRAGMA user_version = 1");
  raw.close();

  const second = openStore(path);
  expect(second.getRepo("prefapp/claims")).toBeNull();
  expect(second.getItem("prefapp/claims", "pr", 1)).toBeNull();
  second.close();
});

test("only GitHub owner/name pairs are tracked", () => {
  const store = openStore(":memory:");
  const longOwner = `${"a".repeat(39)}-${"b"}`;
  for (const bad of [
    "../..",
    "../foo",
    "foo/..",
    "./.",
    ".",
    "..",
    "-owner/repo",
    "owner-/repo",
    "own--er/repo",
    `${longOwner}/repo`,
    `owner/${"a".repeat(101)}`,
    "owner/repo/",
  ]) {
    expect(() => store.track(bad)).toThrow();
  }
  expect(store.trackedRepositories()).toEqual([]);

  store.track("firestartr-pro/firestartr");
  store.track("owner/repo.name_1");
  expect(store.trackedRepositories()).toEqual(["firestartr-pro/firestartr", "owner/repo.name_1"]);
});

test("GitHub owner/name is case-insensitive for the Allowlist and every cache key", () => {
  const store = openStore(":memory:");
  store.track("Prefapp/Claims");
  store.track("prefapp/claims");
  expect(store.trackedRepositories()).toEqual(["prefapp/claims"]);

  store.putRepo("Prefapp/Claims", repoItems("prefapp/claims"));
  expect(store.getRepo("prefapp/claims")?.value.repo).toBe("prefapp/claims");

  store.putItem("PREFAPP/CLAIMS", "pr", 1, itemDetail("prefapp/claims", 1));
  expect(store.getItem("Prefapp/Claims", "pr", 1)?.value.item.title).toBe("PR 1");

  store.untrack("Prefapp/Claims");
  expect(store.trackedRepositories()).toEqual([]);
  expect(store.getRepo("prefapp/claims")).toBeNull();
  expect(store.getItem("prefapp/claims", "pr", 1)).toBeNull();
});

/** A worker thread that holds the database's write lock just long enough to be waited out. */
const HOLD_WRITE_LOCK = `
  const { Database } = require("bun:sqlite");
  const { parentPort, workerData } = require("node:worker_threads");
  const db = new Database(workerData);
  db.exec("PRAGMA busy_timeout = 0");
  db.exec("BEGIN IMMEDIATE");
  parentPort.postMessage("locked");
  setTimeout(() => { db.exec("COMMIT"); db.close(); }, 300);
`;

test("a second handle on the same file gets WAL and waits out a held lock", async () => {
  const path = storePath();
  const first = openStore(path);
  const second = openStore(path);

  const raw = new Database(path);
  const journal = raw.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get();
  raw.close();
  expect(journal?.journal_mode).toBe("wal");

  const worker = new Worker(HOLD_WRITE_LOCK, { eval: true, workerData: path });
  await new Promise((locked) => worker.once("message", locked));
  // Without `busy_timeout` this throws SQLITE_BUSY instead of waiting for the commit.
  expect(() => second.putRepo("prefapp/claims", repoItems("prefapp/claims"))).not.toThrow();
  await worker.terminate();

  expect(first.getRepo("prefapp/claims")?.value.repo).toBe("prefapp/claims");
  first.close();
  second.close();
});

test("an unreadable cache row is a miss, not an error", () => {
  const path = storePath();
  const first = openStore(path);
  first.putRepo("prefapp/claims", repoItems("prefapp/claims"));
  first.putItem("prefapp/claims", "pr", 1, itemDetail("prefapp/claims", 1));
  first.close();

  const raw = new Database(path);
  const update = raw.query<unknown, [Uint8Array, string]>("UPDATE cache SET value = ? WHERE key = ?");
  update.run(new Uint8Array([1, 2, 3, 4]), "repo:prefapp/claims");
  update.run(Bun.zstdCompressSync(new TextEncoder().encode("not json")), "item:prefapp/claims:pr:1");
  raw.close();

  const second = openStore(path);
  expect(second.getRepo("prefapp/claims")).toBeNull();
  expect(second.getItem("prefapp/claims", "pr", 1)).toBeNull();
  second.close();

  const after = new Database(path);
  const left = after.query<{ n: number }, []>("SELECT count(*) AS n FROM cache").get();
  after.close();
  expect(left?.n).toBe(0);
});
