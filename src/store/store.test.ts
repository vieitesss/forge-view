import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";

import { fakeClock } from "../fake-clock.ts";
import { CACHE_SCHEMA_VERSION, type BlobContents, type CommitFiles, type CommitHistoryPage, type CommitTree, type Item, type ItemDetail, type RepoItems } from "../github/index.ts";
import { BASE_ANCHOR, WORKING_TREE_ANCHOR, type NewNote } from "../notes.ts";
import { localBranchSubject, pullRequestSubject } from "../repo-id.ts";
import { openStore } from "./store.ts";

const temporary = (): { dir: string; path: string } => {
  const dir = mkdtempSync(join(tmpdir(), "forge-view-store-"));
  return { dir, path: join(dir, "forge-view.db") };
};

let files: string[] = [];
afterEach(() => {
  for (const dir of files) rmSync(dir, { recursive: true, force: true });
  files = [];
});

const storePath = (): string => {
  const { dir, path } = temporary();
  files.push(dir);
  // A nested path: opening the store creates the directory the app keeps its database in.
  return join(dirname(path), "nested", "forge-view.db");
};

/**
 * Lets the microtasks run that a write waiting on another one needs. Twenty is more than a write
 * takes, and the loop waits on nothing but the queue: what it proves is about order, not time.
 */
const microtasks = async (): Promise<void> => {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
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
  labels: [{ name: "bug", color: "d73a4a" }],
  links: [{ repo: "prefapp/tfm", number: 7, kind: "closing" }],
});

const commitFiles: CommitFiles = {
  files: [
    { path: "src/a.ts", additions: 2, deletions: 1, patch: "@@ -1 +1 @@" },
    { path: "assets/logo.png", additions: 0, deletions: 0, patch: null },
  ],
  parent: "parent-sha",
};

const commitTree: CommitTree = {
  entries: [
    { path: "src", kind: "folder", sha: null, size: null },
    { path: "src/a.ts", kind: "file", sha: "blob-sha", size: 12 },
  ],
  truncated: false,
};

const blobText: BlobContents = { kind: "text", text: "Café\n" };
const blobBinary: BlobContents = { kind: "binary", size: 3 };

const defaultBranchHead = { name: "main", sha: "abc123" };
const readme = { path: "README.md", text: "Café\n", htmlUrl: "https://github.com/prefapp/claims/blob/abc123/README.md" };

const commitHistoryPage: CommitHistoryPage = {
  commits: [
    {
      oid: "abc123",
      abbreviatedOid: "abc123",
      headline: "First commit",
      author: "ada",
      committedDate: "2026-01-02T03:04:05Z",
      url: "https://github.com/prefapp/claims/commit/abc123",
      message: "First commit\n\nDetails.",
      pullRequest: { number: 7, title: "PR 7" },
    },
  ],
  nextCursor: "cursor-2",
  sha: "head-sha",
};

const repoItems = (repo: string): RepoItems => ({
  repo,
  url: `https://github.com/${repo}`,
  openPRs: [
    { ...pullRequest(repo, 1), checks: null, reviewDecision: null, copilot: { verdict: null, pending: false }, inFlight: true },
    { ...pullRequest(repo, 2), checks: null, reviewDecision: null, copilot: { verdict: null, pending: false }, inFlight: false },
  ],
  openIssues: [],
  closedPRsLast30Days: [],
  closedLast30Days: [],
});

const itemDetail = (repo: string, number: number): ItemDetail => ({
  item: { ...pullRequest(repo, number), bodyHTML: "<p>Body</p>" },
  headRefName: "widget",
  headRefOid: "o",
  baseRefName: "main",
  viewerDidAuthor: true,
  isCrossRepository: false,
  copilot: null,
  reviewDecision: null,
  merge: null,
  comments: [{ author: "vieitesprefapp", body: "Comment", bodyHTML: "<p>Comment</p>", createdAt: "2026-01-02T03:04:05Z", url: "u", path: null, line: null, reviewId: null }],
  reviewThreads: [],
  reviews: [],
  checks: [],
  files: [],
  commits: [],
});

const issue = (repo: string, number: number, extra: Partial<Item> = {}): Item => ({
  ...pullRequest(repo, number),
  kind: "issue",
  url: `https://github.com/${repo}/issues/${number}`,
  links: [],
  ...extra,
});

/** An Issue as its own page caches it: the listing's fields, plus GitHub's HTML for the body. */
const issueDetail = (repo: string, number: number, extra: Partial<Item> = {}): ItemDetail => ({
  ...itemDetail(repo, number),
  item: { ...issue(repo, number, extra), bodyHTML: "<p>Body</p>" },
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

test("Tracked Clones belong to tracked repositories, keep several per repository and store a path once", () => {
  const store = openStore(":memory:");
  expect(store.trackClone("prefapp/claims", "/code/claims")).toBe(false);
  expect(store.clones("prefapp/claims")).toEqual([]);

  store.track("prefapp/claims");
  store.track("prefapp/tfm");
  expect(store.trackClone("Prefapp/Claims", "/code/claims")).toBe(true);
  expect(store.trackClone("prefapp/claims", "/code/claims-work")).toBe(true);
  expect(store.trackClone("prefapp/claims", "/code/claims")).toBe(true);
  expect(store.clones("prefapp/claims")).toEqual(["/code/claims", "/code/claims-work"]);
  expect(store.trackClone("prefapp/tfm", "/code/claims-work")).toBe(true);

  expect(store.clones("prefapp/claims")).toEqual(["/code/claims"]);
  expect(store.clones("prefapp/tfm")).toEqual(["/code/claims-work"]);
  expect(store.untrackClone("/code/none")).toBe(false);
  expect(store.untrackClone("/code/claims")).toBe(true);
  expect(store.clones("prefapp/claims")).toEqual([]);
  expect(store.clones("prefapp/tfm")).toEqual(["/code/claims-work"]);

  store.untrack("prefapp/tfm");
  expect(store.clones("prefapp/tfm")).toEqual([]);
  expect(store.untrackClone("/code/claims-work")).toBe(false);
  store.close();
});

test("untrack drops that repository's cache rows and no others", async () => {
  const store = openStore(":memory:");
  store.track("prefapp/claims");
  store.track("prefapp/claims-v2");
  await store.putRepo("prefapp/claims", repoItems("prefapp/claims"));
  store.putItem("prefapp/claims", 1, itemDetail("prefapp/claims", 1));
  store.putCommitFiles("prefapp/claims", "abc123", commitFiles);
  store.putCommitTree("prefapp/claims", "abc123", commitTree);
  store.putBlobContents("prefapp/claims", "blob-sha", blobText);
  store.putDefaultBranchHead("prefapp/claims", defaultBranchHead);
  store.putReadme("prefapp/claims", "abc123", readme);
  store.putCommitHistory("prefapp/claims", commitHistoryPage);
  await store.putRepo("prefapp/claims-v2", repoItems("prefapp/claims-v2"));
  store.putItem("prefapp/claims-v2", 3, itemDetail("prefapp/claims-v2", 3));
  store.putCommitFiles("prefapp/claims-v2", "abc123", commitFiles);
  store.putCommitTree("prefapp/claims-v2", "abc123", commitTree);
  store.putBlobContents("prefapp/claims-v2", "blob-sha", blobText);
  store.putDefaultBranchHead("prefapp/claims-v2", defaultBranchHead);
  store.putReadme("prefapp/claims-v2", "abc123", readme);
  store.putCommitHistory("prefapp/claims-v2", commitHistoryPage);

  store.untrack("prefapp/claims");

  expect(store.getRepo("prefapp/claims")).toBeNull();
  expect(store.getItem("prefapp/claims", 1)).toBeNull();
  expect(store.getCommitFiles("prefapp/claims", "abc123")).toBeNull();
  expect(store.getCommitTree("prefapp/claims", "abc123")).toBeNull();
  expect(store.getBlobContents("prefapp/claims", "blob-sha")).toBeNull();
  expect(store.getDefaultBranchHead("prefapp/claims")).toBeNull();
  expect(store.getReadme("prefapp/claims", "abc123")).toBeNull();
  expect(store.getCommitHistory("prefapp/claims")).toBeNull();
  expect(store.getRepo("prefapp/claims-v2")).not.toBeNull();
  expect(store.getItem("prefapp/claims-v2", 3)).not.toBeNull();
  expect(store.getCommitFiles("prefapp/claims-v2", "abc123")).not.toBeNull();
  expect(store.getCommitTree("prefapp/claims-v2", "abc123")?.value).toEqual(commitTree);
  expect(store.getBlobContents("prefapp/claims-v2", "blob-sha")?.value).toEqual(blobText);
  expect(store.getDefaultBranchHead("prefapp/claims-v2")?.value).toEqual(defaultBranchHead);
  expect(store.getReadme("prefapp/claims-v2", "abc123")?.value).toEqual(readme);
  expect(store.getCommitHistory("prefapp/claims-v2")?.value).toEqual(commitHistoryPage);
});

test("a commit history page round trips, is refused outside the Allowlist, and drops on a schema bump", () => {
  const path = storePath();
  const first = openStore(path, fakeClock(Date.parse("2026-03-04T05:06:07.000Z")));

  expect(first.putCommitHistory("prefapp/claims", commitHistoryPage)).toBe(false);
  expect(first.getCommitHistory("prefapp/claims")).toBeNull();

  first.track("prefapp/claims");
  expect(first.putCommitHistory("Prefapp/Claims", commitHistoryPage)).toBe(true);
  const cached = first.getCommitHistory("prefapp/claims");
  expect(cached?.value).toEqual(commitHistoryPage);
  expect(cached?.fetchedAt.getTime()).toBe(new Date("2026-03-04T05:06:07.000Z").getTime());
  first.close();

  const raw = new Database(path);
  raw.run("PRAGMA user_version = 999");
  raw.close();

  const second = openStore(path);
  expect(second.trackedRepositories()).toEqual(["prefapp/claims"]);
  expect(second.getCommitHistory("prefapp/claims")).toBeNull();
  second.close();
});

test("a default branch head and README round trip, are refused outside the Allowlist, and drop on a schema bump", () => {
  const path = storePath();
  const first = openStore(path, fakeClock(Date.parse("2026-03-04T05:06:07.000Z")));

  expect(first.putDefaultBranchHead("prefapp/claims", defaultBranchHead)).toBe(false);
  expect(first.putReadme("prefapp/claims", "abc123", readme)).toBe(false);
  expect(first.getDefaultBranchHead("prefapp/claims")).toBeNull();
  expect(first.getReadme("prefapp/claims", "abc123")).toBeNull();

  first.track("prefapp/claims");
  expect(first.putDefaultBranchHead("Prefapp/Claims", defaultBranchHead)).toBe(true);
  expect(first.putReadme("Prefapp/Claims", "abc123", readme)).toBe(true);
  expect(first.putReadme("prefapp/claims", "def456", null)).toBe(true);

  expect(first.getDefaultBranchHead("prefapp/claims")?.value).toEqual(defaultBranchHead);
  expect(first.getDefaultBranchHead("prefapp/claims")?.fetchedAt.getTime()).toBe(
    new Date("2026-03-04T05:06:07.000Z").getTime(),
  );
  expect(first.getReadme("prefapp/claims", "abc123")?.value).toEqual(readme);
  // A cached "no README" is an answer, distinct from no row at all.
  expect(first.getReadme("prefapp/claims", "def456")?.value).toBeNull();
  expect(first.getReadme("prefapp/claims", "fedcba")).toBeNull();
  first.close();

  const raw = new Database(path);
  raw.run("PRAGMA user_version = 999");
  raw.close();

  const second = openStore(path);
  expect(second.trackedRepositories()).toEqual(["prefapp/claims"]);
  expect(second.getDefaultBranchHead("prefapp/claims")).toBeNull();
  expect(second.getReadme("prefapp/claims", "abc123")).toBeNull();
  expect(second.getReadme("prefapp/claims", "def456")).toBeNull();
  second.close();
});

test("a commit's file tree round trips, is refused outside the Allowlist, and drops on a schema bump", () => {
  const path = storePath();
  const first = openStore(path, fakeClock(Date.parse("2026-03-04T05:06:07.000Z")));

  expect(first.putCommitTree("prefapp/claims", "abc123", commitTree)).toBe(false);
  expect(first.getCommitTree("prefapp/claims", "abc123")).toBeNull();

  first.track("prefapp/claims");
  expect(first.putCommitTree("Prefapp/Claims", "abc123", commitTree)).toBe(true);
  const cached = first.getCommitTree("prefapp/claims", "abc123");
  expect(cached?.value).toEqual(commitTree);
  expect(cached?.fetchedAt.getTime()).toBe(new Date("2026-03-04T05:06:07.000Z").getTime());
  expect(first.getCommitTree("prefapp/claims", "def456")).toBeNull();
  first.close();

  const raw = new Database(path);
  raw.run("PRAGMA user_version = 999");
  raw.close();

  const second = openStore(path);
  expect(second.trackedRepositories()).toEqual(["prefapp/claims"]);
  expect(second.getCommitTree("prefapp/claims", "abc123")).toBeNull();
  second.close();
});

test("a blob's contents round trip, are refused outside the Allowlist, and drop on a schema bump", () => {
  const path = storePath();
  const first = openStore(path, fakeClock(Date.parse("2026-03-04T05:06:07.000Z")));

  expect(first.putBlobContents("prefapp/claims", "blob-sha", blobText)).toBe(false);
  expect(first.getBlobContents("prefapp/claims", "blob-sha")).toBeNull();

  first.track("prefapp/claims");
  expect(first.putBlobContents("Prefapp/Claims", "blob-sha", blobText)).toBe(true);
  expect(first.putBlobContents("prefapp/claims", "bin-sha", blobBinary)).toBe(true);
  const cached = first.getBlobContents("prefapp/claims", "blob-sha");
  expect(cached?.value).toEqual(blobText);
  expect(cached?.fetchedAt.getTime()).toBe(new Date("2026-03-04T05:06:07.000Z").getTime());
  expect(first.getBlobContents("prefapp/claims", "bin-sha")?.value).toEqual(blobBinary);
  expect(first.getBlobContents("prefapp/claims", "other-sha")).toBeNull();
  first.close();

  const raw = new Database(path);
  raw.run("PRAGMA user_version = 999");
  raw.close();

  const second = openStore(path);
  expect(second.trackedRepositories()).toEqual(["prefapp/claims"]);
  expect(second.getBlobContents("prefapp/claims", "blob-sha")).toBeNull();
  expect(second.getBlobContents("prefapp/claims", "bin-sha")).toBeNull();
  second.close();
});

test("a commit's changed files are cached under its sha, refused for a repository not tracked, and dropped on a schema bump", () => {
  const path = storePath();
  const first = openStore(path, fakeClock(Date.parse("2026-03-04T05:06:07.000Z")));

  expect(first.putCommitFiles("prefapp/claims", "abc123", commitFiles)).toBe(false);
  expect(first.getCommitFiles("prefapp/claims", "abc123")).toBeNull();

  first.track("prefapp/claims");
  expect(first.putCommitFiles("Prefapp/Claims", "abc123", commitFiles)).toBe(true);
  const cached = first.getCommitFiles("prefapp/claims", "abc123");
  expect(cached?.value).toEqual(commitFiles);
  expect(cached?.fetchedAt.getTime()).toBe(new Date("2026-03-04T05:06:07.000Z").getTime());
  // Another sha is a row of its own.
  expect(first.getCommitFiles("prefapp/claims", "def456")).toBeNull();
  first.close();

  const raw = new Database(path);
  raw.exec("PRAGMA user_version = 999");
  raw.close();

  const second = openStore(path);
  expect(second.trackedRepositories()).toEqual(["prefapp/claims"]);
  expect(second.getCommitFiles("prefapp/claims", "abc123")).toBeNull();
  second.close();
});

test("a commit row cached under the pre-release key is a miss", () => {
  const path = storePath();
  const first = openStore(path);
  first.track("prefapp/claims");
  first.close();

  const raw = new Database(path);
  raw
    .query("INSERT INTO cache (key, fetched_at, value) VALUES (?, ?, ?)")
    .run("commit:prefapp/claims:abc123", Date.now(), Bun.zstdCompressSync(JSON.stringify(commitFiles.files)));
  raw.close();

  const second = openStore(path);
  expect(second.getCommitFiles("prefapp/claims", "abc123")).toBeNull();
  second.close();
});

test("a repository that is not tracked gets no row, and an untrack between fetch and write leaves none", async () => {
  const store = openStore(":memory:");

  expect(await store.putRepo("prefapp/claims", repoItems("prefapp/claims"))).toBe(false);
  expect(store.putItem("prefapp/claims", 1, itemDetail("prefapp/claims", 1))).toBe(false);
  expect(store.getRepo("prefapp/claims")).toBeNull();
  expect(store.getItem("prefapp/claims", 1)).toBeNull();

  store.track("prefapp/claims");
  store.untrack("prefapp/claims");

  expect(await store.putRepo("Prefapp/Claims", repoItems("prefapp/claims"))).toBe(false);
  expect(store.putItem("Prefapp/Claims", 1, itemDetail("prefapp/claims", 1))).toBe(false);
  expect(store.getRepo("prefapp/claims")).toBeNull();
  expect(store.getItem("prefapp/claims", 1)).toBeNull();

  store.track("prefapp/claims");
  expect(await store.putRepo("prefapp/claims", repoItems("prefapp/claims"))).toBe(true);
  expect(store.getRepo("prefapp/claims")).not.toBeNull();
});

test("put then get round-trips the value and its fetched-at time", async () => {
  const store = openStore(":memory:", fakeClock(Date.parse("2026-03-04T05:06:07.000Z")));
  store.track("prefapp/claims");
  const items = repoItems("prefapp/claims");
  const detail = itemDetail("prefapp/claims", 465);

  expect(store.getRepo("prefapp/claims")).toBeNull();

  await store.putRepo("prefapp/claims", items);
  store.putItem("prefapp/claims", 465, detail);

  const cachedRepo = store.getRepo("prefapp/claims");
  expect(cachedRepo?.value).toEqual(items);
  expect(cachedRepo?.fetchedAt.getTime()).toBe(new Date("2026-03-04T05:06:07.000Z").getTime());

  const cachedItem = store.getItem("prefapp/claims", 465);
  expect(cachedItem?.value).toEqual(detail);
  expect(cachedItem?.fetchedAt.getTime()).toBe(new Date("2026-03-04T05:06:07.000Z").getTime());

  await store.putRepo("prefapp/claims", { ...items, openIssues: [pullRequest("prefapp/claims", 9)] });
  expect(store.getRepo("prefapp/claims")?.value.openIssues).toHaveLength(1);
});

test("a cached listing is decoded once while the bytes it was decoded from stand", async () => {
  const store = openStore(":memory:");
  store.track("prefapp/claims");
  await store.putRepo("prefapp/claims", repoItems("prefapp/claims"));

  // One Home draw reads each repository's listing many times over. A read that finds the bytes it
  // last decoded hands the same value back; decoding them again could only make a fresh one.
  const first = store.getRepo("prefapp/claims")?.value;
  expect(first?.openPRs).toHaveLength(2);
  for (let read = 0; read < 15; read++) expect(store.getRepo("prefapp/claims")?.value).toBe(first);

  // A write changed the bytes, so the next read is a new value: what was decoded last says nothing.
  await store.putRepo("prefapp/claims", { ...repoItems("prefapp/claims"), openPRs: [] });
  const second = store.getRepo("prefapp/claims")?.value;
  expect(second).not.toBe(first);
  expect(second?.openPRs).toHaveLength(0);
});

test("a listing is read back as the very value that was written", async () => {
  const store = openStore(":memory:");
  store.track("prefapp/claims");
  const items = repoItems("prefapp/claims");
  await store.putRepo("prefapp/claims", items);

  // Identity is the proof: a read that decoded the row would hand back a fresh object. The frame
  // after a landing write reads the listing it just stored, and it has the value already.
  expect(store.getRepo("prefapp/claims")?.value).toBe(items);
});

test("a key's writes land in the order they were made, though their compressions finish inside out", async () => {
  // A compression this test finishes by hand: which of two writes is ready first is the test's to say.
  const compressions: Array<() => void> = [];
  const compress = (value: unknown): Promise<Uint8Array> =>
    new Promise((resolve) => {
      compressions.push(() => resolve(Bun.zstdCompressSync(JSON.stringify(value))));
    });
  const store = openStore(":memory:", undefined, compress);
  store.track("prefapp/claims");
  const first = repoItems("prefapp/claims");
  const second = { ...repoItems("prefapp/claims"), openPRs: [] };

  const writes = [store.putRepo("prefapp/claims", first), store.putRepo("prefapp/claims", second)];
  expect(compressions).toHaveLength(2);

  // The second write is ready before the first is, and still waits for it: a key is written in
  // the order its writes were made, not the order their bytes arrived.
  compressions[1]!();
  await microtasks();
  expect(store.getRepo("prefapp/claims")).toBeNull();

  compressions[0]!();
  await Promise.all(writes);
  // The last write made is the one stored, and the one read back: the value it wrote.
  expect(store.getRepo("prefapp/claims")?.value).toBe(second);
});

test("a listing is compressed once per write, off the main thread, to the bytes the main thread's encoder gives", async () => {
  const path = storePath();
  const compressed: unknown[] = [];
  const compress = (value: unknown): Promise<Uint8Array> => {
    compressed.push(value);
    return Bun.zstdCompress(JSON.stringify(value));
  };
  const store = openStore(path, undefined, compress);
  store.track("prefapp/claims");
  const items = repoItems("prefapp/claims");
  await store.putRepo("prefapp/claims", items);
  store.close();

  // One compression for the one write, of the listing itself.
  expect(compressed).toEqual([items]);
  // And the row is the row it was: zstd of the same JSON, byte for byte, as the other front end
  // and an older build read and write it.
  const raw = new Database(path);
  const row = raw.query<{ value: Uint8Array }, [string]>("SELECT value FROM cache WHERE key = ?").get("repo:prefapp/claims");
  raw.close();
  expect(row?.value).toEqual(Bun.zstdCompressSync(JSON.stringify(items)));
});

test("a listing the other front end wrote is read, not the one this one decoded last", async () => {
  const path = storePath();
  const tui = openStore(path);
  const web = openStore(path);
  tui.track("prefapp/claims");
  await tui.putRepo("prefapp/claims", repoItems("prefapp/claims"));
  expect(tui.getRepo("prefapp/claims")?.value.openPRs).toHaveLength(2);

  // The other process's write changes the row's bytes: what this one reads is what is stored.
  await web.putRepo("prefapp/claims", { ...repoItems("prefapp/claims"), openPRs: repoItems("prefapp/claims").openPRs.slice(0, 1) });
  expect(tui.getRepo("prefapp/claims")?.value.openPRs).toHaveLength(1);

  tui.close();
  web.close();
});

test("the revision moves on this front end's writes and on the other's, and a read moves it not", () => {
  const path = storePath();
  const tui = openStore(path);
  const web = openStore(path);
  tui.track("prefapp/claims");
  const first = tui.revision();

  // A draw that read nothing new compares the same stamp again: reading is not writing.
  expect(tui.trackedRepositories()).toEqual(["prefapp/claims"]);
  expect(tui.setting("diff.view")).toBeNull();
  expect(tui.revision()).toBe(first);

  tui.putSetting("diff.view", "split");
  const written = tui.revision();
  expect(written).not.toBe(first);

  // A write the other process made is a change this one has to see, though it wrote nothing itself.
  web.putSetting("diff.view", "stacked");
  expect(tui.revision()).not.toBe(written);

  tui.close();
  web.close();
});

test("an invalid repository name is rejected", () => {
  const store = openStore(":memory:");
  for (const bad of ["daggerverse", "prefapp", "prefapp/", "/claims", "prefapp/cla ims", "a/b/c", "prefapp/claims:1"]) {
    expect(() => store.track(bad)).toThrow();
  }
  expect(store.trackedRepositories()).toEqual([]);
});

test("a schema version bump keeps the Allowlist and Tracked Clones and drops the cache", async () => {
  const path = storePath();
  const first = openStore(path);
  first.track("prefapp/claims");
  first.trackClone("prefapp/claims", "/code/claims");
  await first.putRepo("prefapp/claims", repoItems("prefapp/claims"));
  first.close();

  const raw = new Database(path);
  raw.exec("PRAGMA user_version = 999");
  raw.close();

  const second = openStore(path);
  expect(second.trackedRepositories()).toEqual(["prefapp/claims"]);
  expect(second.clones("prefapp/claims")).toEqual(["/code/claims"]);
  expect(second.getRepo("prefapp/claims")).toBeNull();
  second.close();
});

test("a row cached under version 2, keyed by kind, is a miss", async () => {
  const path = storePath();
  const first = openStore(path);
  first.track("prefapp/claims");
  await first.putRepo("prefapp/claims", repoItems("prefapp/claims"));
  first.putItem("prefapp/claims", 1, itemDetail("prefapp/claims", 1));
  first.close();

  const raw = new Database(path);
  raw.exec("PRAGMA user_version = 2");
  raw.close();

  const second = openStore(path);
  expect(second.getRepo("prefapp/claims")).toBeNull();
  expect(second.getItem("prefapp/claims", 1)).toBeNull();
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

/** A worker thread that holds the database's write lock just long enough to be waited out. No message
 * can release it against a main thread blocked inside the write, so the hold is the one real delay
 * the timing rule allows (scripts/lint.ts), and the store's busy_timeout of 5000ms is its margin. */
const HOLD_WRITE_LOCK = `
  const { Database } = require("bun:sqlite");
  const { parentPort, workerData } = require("node:worker_threads");
  const db = new Database(workerData);
  db.run("PRAGMA busy_timeout = 0");
  db.run("BEGIN IMMEDIATE");
  parentPort.postMessage("locked");
  setTimeout(() => { db.run("COMMIT"); db.close(); }, 300);
`;

test("a second handle on the same file gets WAL and waits out a held lock", async () => {
  const path = storePath();
  const first = openStore(path);
  const second = openStore(path);
  first.track("prefapp/claims");

  const raw = new Database(path);
  const journal = raw.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get();
  raw.close();
  expect(journal?.journal_mode).toBe("wal");

  const worker = new Worker(HOLD_WRITE_LOCK, { eval: true, workerData: path });
  await new Promise((locked) => worker.once("message", locked));
  // Without `busy_timeout` this rejects with SQLITE_BUSY instead of waiting for the commit.
  expect(await second.putRepo("prefapp/claims", repoItems("prefapp/claims"))).toBe(true);
  await worker.terminate();

  expect(first.getRepo("prefapp/claims")?.value.repo).toBe("prefapp/claims");
  first.close();
  second.close();
});

test("an unreadable cache row is a miss, not an error", async () => {
  const path = storePath();
  const first = openStore(path);
  await first.putRepo("prefapp/claims", repoItems("prefapp/claims"));
  first.putItem("prefapp/claims", 1, itemDetail("prefapp/claims", 1));
  first.close();

  const raw = new Database(path);
  const update = raw.query<unknown, [Uint8Array, string]>("UPDATE cache SET value = ? WHERE key = ?");
  update.run(new Uint8Array([1, 2, 3, 4]), "repo:prefapp/claims");
  update.run(Bun.zstdCompressSync(new TextEncoder().encode("not json")), "item:prefapp/claims:1");
  raw.close();

  const second = openStore(path);
  expect(second.getRepo("prefapp/claims")).toBeNull();
  expect(second.getItem("prefapp/claims", 1)).toBeNull();
  second.close();

  const after = new Database(path);
  const left = after.query<{ n: number }, []>("SELECT count(*) AS n FROM cache").get();
  after.close();
  expect(left?.n).toBe(0);
});

test("an Item is stored by repository and number, whichever kind it is, in any repository case", () => {
  const store = openStore(":memory:");
  store.track("prefapp/claims");
  const issue = itemDetail("Prefapp/Claims", 12);
  issue.item.kind = "issue";

  store.putItem("Prefapp/Claims", 12, issue);

  expect(store.getItem("prefapp/claims", 12)?.value.item.kind).toBe("issue");
  expect(store.getItem("prefapp/claims", 13)).toBeNull();
  expect(store.getItem("prefapp/other", 12)).toBeNull();
});

test("an Item summary comes from the cached detail, else the cached listing, else nothing", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("prefapp/claims");
  const listed = repoItems("Prefapp/Claims");
  const merged = { ...pullRequest("Prefapp/Claims", 5), state: "MERGED" as const, checks: null, reviewDecision: null, copilot: { verdict: null, pending: false } };
  const openIssue = { ...pullRequest("Prefapp/Claims", 6), kind: "issue" as const };
  await store.putRepo("prefapp/claims", { ...listed, closedPRsLast30Days: [merged], openIssues: [openIssue] });

  expect(store.itemSummary("prefapp/claims", 1)?.title).toBe("PR 1");
  expect(store.itemSummary("PREFAPP/claims", 5)?.state).toBe("MERGED");
  expect(store.itemSummary("prefapp/claims", 6)?.kind).toBe("issue");
  expect(store.itemSummary("prefapp/claims", 99)).toBeNull();
  expect(store.itemSummary("prefapp/nothing-cached", 1)).toBeNull();

  // The detail is read after the listing, so it is the newer row.
  clock.advance(60_000);
  const detail = itemDetail("Prefapp/Claims", 1);
  detail.item.title = "From the detail";
  store.putItem("prefapp/claims", 1, detail);
  store.putItem("prefapp/claims", 99, itemDetail("Prefapp/Claims", 99));

  expect(store.itemSummary("prefapp/claims", 1)?.title).toBe("From the detail");
  expect(store.itemSummary("prefapp/claims", 99)?.number).toBe(99);
});

test("an Item summary is the fresher of its cached detail and its cached listing", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("prefapp/claims");
  store.putItem("prefapp/claims", 12, issueDetail("prefapp/claims", 12, { title: "Cached open" }));

  // The listing is polled long after the Issue page was cached, and it brings the closing state.
  clock.advance(60_000);
  await store.putRepo("prefapp/claims", {
    ...repoItems("prefapp/claims"),
    closedLast30Days: [issue("prefapp/claims", 12, { state: "CLOSED", title: "Closed since" })],
  });

  expect(store.itemSummary("prefapp/claims", 12)?.title).toBe("Closed since");
  expect(store.pin("prefapp/claims", 12)).toBe("closed");
  expect(store.pins()).toEqual([]);

  // A detail fetched after the listing is the fresher row again, and pinning it is allowed.
  clock.advance(60_000);
  store.putItem("prefapp/claims", 12, issueDetail("prefapp/claims", 12, { title: "Reopened" }));
  expect(store.itemSummary("prefapp/claims", 12)?.title).toBe("Reopened");
  expect(store.pin("prefapp/claims", 12)).toBe("pinned");
  store.close();
});

test("the owner pins an Issue and unpins it: pinning again changes nothing, and an unpin says whether it took a pin off", () => {
  const store = openStore(":memory:");
  store.track("prefapp/claims");
  store.putItem("prefapp/claims", 12, issueDetail("prefapp/claims", 12));

  expect(store.pin("prefapp/claims", 12)).toBe("pinned");
  expect(store.pin("PREFAPP/Claims", 12)).toBe("pinned");
  expect(store.pins()).toEqual([{ repo: "prefapp/claims", number: 12 }]);

  expect(store.unpin("prefapp/claims", 12)).toBe(true);
  // The pin is gone, so a second unpin took nothing off.
  expect(store.unpin("prefapp/claims", 12)).toBe(false);
  expect(store.pins()).toEqual([]);
  store.close();
});

test("the store says whether an Item is pinned, in any repository case", () => {
  const store = openStore(":memory:");
  store.track("prefapp/claims");
  store.putItem("prefapp/claims", 12, issueDetail("prefapp/claims", 12));

  expect(store.isPinned("prefapp/claims", 12)).toBe(false);
  store.pin("prefapp/claims", 12);
  expect(store.isPinned("PREFAPP/Claims", 12)).toBe(true);
  expect(store.isPinned("prefapp/claims", 13)).toBe(false);

  store.unpin("prefapp/claims", 12);
  expect(store.isPinned("prefapp/claims", 12)).toBe(false);
  store.close();
});

test("a pin is refused for a repository outside the Allowlist, a PR, and an Issue known closed", async () => {
  const store = openStore(":memory:");
  store.track("prefapp/claims");
  await store.putRepo("prefapp/claims", {
    ...repoItems("prefapp/claims"),
    openIssues: [issue("prefapp/claims", 12)],
    closedLast30Days: [issue("prefapp/claims", 13, { state: "CLOSED" })],
  });

  expect(store.pin("prefapp/other", 12)).toBe("untracked");
  expect(store.pin("prefapp/claims", 1)).toBe("not-an-issue");
  expect(store.pin("prefapp/claims", 13)).toBe("closed");
  expect(store.pin("prefapp/claims", 99)).toBe("missing");
  expect(store.pins()).toEqual([]);
  store.close();
});

test("unpinning an Issue that is not pinned, or a repository outside the Allowlist, changes nothing and says so", () => {
  const store = openStore(":memory:");
  store.track("prefapp/claims");
  store.putItem("prefapp/claims", 12, issueDetail("prefapp/claims", 12));
  store.pin("prefapp/claims", 12);

  expect(store.unpin("prefapp/other", 12)).toBe(false);
  expect(store.pins()).toEqual([{ repo: "prefapp/claims", number: 12 }]);

  // Outside the Allowlist no Issue is a Pinned Issue, whatever number it names.
  expect(store.unpin("prefapp/other", 13)).toBe(false);

  expect(store.unpin("PREFAPP/claims", 12)).toBe(true);
  // Nothing left to unpin is no change: an unpin the owner did not have to make.
  expect(store.unpin("prefapp/claims", 12)).toBe(false);
  expect(store.pins()).toEqual([]);
  store.close();
});

test("a cache schema reset keeps the owner's pins", () => {
  const path = storePath();
  const first = openStore(path);
  first.track("prefapp/claims");
  first.putItem("prefapp/claims", 12, issueDetail("prefapp/claims", 12));
  expect(first.pin("prefapp/claims", 12)).toBe("pinned");
  first.close();

  const raw = new Database(path);
  raw.exec("PRAGMA user_version = 999");
  raw.close();

  const second = openStore(path);
  expect(second.pins()).toEqual([{ repo: "prefapp/claims", number: 12 }]);
  expect(second.getItem("prefapp/claims", 12)).toBeNull();
  second.close();
});

test("untracking a repository deletes its pins and leaves the others", () => {
  const store = openStore(":memory:");
  store.track("prefapp/claims");
  store.track("prefapp/tfm");
  store.putItem("prefapp/claims", 12, issueDetail("prefapp/claims", 12));
  store.putItem("prefapp/tfm", 12, issueDetail("prefapp/tfm", 12));
  store.pin("prefapp/claims", 12);
  store.pin("prefapp/tfm", 12);

  store.untrack("prefapp/claims");

  expect(store.pins()).toEqual([{ repo: "prefapp/tfm", number: 12 }]);
  store.close();
});

test("a pin goes when its Issue is cached closed, and stays when a listing only leaves it out", async () => {
  const store = openStore(":memory:");
  store.track("prefapp/claims");
  store.putItem("prefapp/claims", 12, issueDetail("prefapp/claims", 12));
  store.pin("prefapp/claims", 12);

  // The listing's open issues stop at 100, so a pin can be missing from it: that is no evidence.
  await store.putRepo("prefapp/claims", repoItems("prefapp/claims"));
  expect(store.pins()).toHaveLength(1);

  // A listing's closed window is positive evidence, and the pin goes.
  await store.putRepo("prefapp/claims", {
    ...repoItems("prefapp/claims"),
    closedLast30Days: [issue("prefapp/claims", 12, { state: "CLOSED" })],
  });
  expect(store.pins()).toEqual([]);

  // A cached detail says the same on its own.
  store.putItem("prefapp/claims", 13, issueDetail("prefapp/claims", 13));
  store.pin("prefapp/claims", 13);
  store.putItem("prefapp/claims", 13, issueDetail("prefapp/claims", 13, { state: "CLOSED" }));
  expect(store.pins()).toEqual([]);
  store.close();
});

/** A Note as the owner writes one on a pull request's lines. */
const newNote = (extra: Partial<NewNote> = {}): NewNote => ({
  subject: pullRequestSubject("prefapp/claims", 12),
  anchor: "3f2c1ab",
  location: { path: "src/claims.ts", side: "new", firstLine: 7, lastLine: 8, lines: ["const a = 1;", "return a;"] },
  author: "owner",
  body: "Does this retry twice?",
  ...extra,
});

test("a Note is stored with its location, read back by id and by pull request oldest first, with its replies under it", () => {
  const clock = fakeClock(Date.parse("2026-03-04T05:06:07.000Z"));
  const store = openStore(":memory:", clock);
  store.track("prefapp/claims");

  const first = store.createNote(newNote());
  // The store stamps it: unresolved, unanswered, and dated by its Clock.
  expect(first).toMatchObject({ repo: "prefapp/claims", subject: "prefapp/claims#12", anchor: "3f2c1ab", author: "owner", body: "Does this retry twice?", resolved: false, replies: [] });
  expect(first?.location).toEqual(newNote().location);
  expect(first?.createdAt.getTime()).toBe(Date.parse("2026-03-04T05:06:07.000Z"));

  clock.advance(60_000);
  store.createNote(newNote({ subject: pullRequestSubject("prefapp/claims", 13), body: "Another pull request's" }));
  const third = store.createNote(newNote({ body: "Written after it" }));
  const reply = store.addReply(first!.id, "agent", "Yes, twice.");
  expect(reply?.replies).toEqual([
    { id: expect.any(Number), noteId: first!.id, author: "agent", body: "Yes, twice.", createdAt: new Date(Date.parse("2026-03-04T05:07:07.000Z")), updatedAt: new Date(Date.parse("2026-03-04T05:07:07.000Z")) },
  ]);

  // One Subject's Notes, oldest first, each carrying its own replies.
  const notes = store.notesOn("prefapp/claims#12");
  expect(notes.map((note) => note.body)).toEqual(["Does this retry twice?", "Written after it"]);
  expect(notes[0]?.replies.map((said) => said.body)).toEqual(["Yes, twice."]);
  expect(notes[1]?.replies).toEqual([]);
  expect(store.notesOn("prefapp/claims#13")).toHaveLength(1);

  const branch = store.createNote(
    newNote({ subject: localBranchSubject("prefapp/claims", "claim/review"), anchor: WORKING_TREE_ANCHOR, body: "On the branch" }),
  )!;
  expect(store.notesOn("prefapp/claims@claim/review")).toEqual([branch]);

  // One Note by id, wherever it was written.
  expect(store.note(third!.id)?.body).toBe("Written after it");
  expect(store.note(third!.id)?.anchor).toBe("3f2c1ab");
  expect(store.note(first!.id)?.replies).toHaveLength(1);
  expect(store.note(9999)).toBeNull();
  store.close();
});

test("a Note is refused for a repository outside the Allowlist, and a reply to a Note that is gone", () => {
  const store = openStore(":memory:");
  expect(store.createNote(newNote())).toBeNull();

  store.track("prefapp/claims");
  const note = store.createNote(newNote())!;
  const answered = store.addReply(note.id, "agent", "Yes, twice.")!;
  const reply = answered.replies[0]!;
  // Untrack took the Note and its reply with it, so a write of either has nothing to land on.
  store.untrack("prefapp/claims");

  expect(store.createNote(newNote())).toBeNull();
  expect(store.addReply(note.id, "agent", "Yes, twice.")).toBeNull();
  expect(store.notesOn("prefapp/claims#12")).toEqual([]);
  expect(store.reply(reply.id)).toBeNull();
  expect(store.editReply(reply.id, "Rewritten")).toBeNull();
  expect(store.deleteReply(reply.id)).toBe(false);
  // And no write to an id the store does not hold changes anything.
  expect(store.editNote(note.id, "Rewritten")).toBeNull();
  expect(store.setNoteResolved(note.id, true)).toBeNull();
  expect(store.deleteNote(note.id)).toBe(false);
  store.close();
});

test("a cache schema reset keeps the owner's Notes and the replies under them", () => {
  const path = storePath();
  const first = openStore(path);
  first.track("prefapp/claims");
  const note = first.createNote(newNote())!;
  first.addReply(note.id, "agent", "Yes, twice.");
  first.close();

  const raw = new Database(path);
  raw.exec("PRAGMA user_version = 999");
  raw.close();

  const second = openStore(path);
  const kept = second.note(note.id);
  expect(kept?.body).toBe("Does this retry twice?");
  expect(kept?.location).toEqual(newNote().location);
  expect(kept?.replies.map((said) => said.body)).toEqual(["Yes, twice."]);
  second.close();
});

test("opening a store from before Note Subjects and Anchors keeps every Note and reply", () => {
  const { dir, path } = temporary();
  files.push(dir);
  const old = new Database(path);
  old.exec(`
    CREATE TABLE allowlist (repo TEXT PRIMARY KEY);
    INSERT INTO allowlist (repo) VALUES ('prefapp/claims');
    CREATE TABLE note (
      id INTEGER PRIMARY KEY AUTOINCREMENT, repo TEXT NOT NULL, number INTEGER NOT NULL,
      head TEXT NOT NULL, path TEXT NOT NULL, side TEXT NOT NULL,
      first_line INTEGER NOT NULL, last_line INTEGER NOT NULL, lines TEXT NOT NULL,
      author TEXT NOT NULL, body TEXT NOT NULL, resolved INTEGER NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE note_reply (
      id INTEGER PRIMARY KEY AUTOINCREMENT, note_id INTEGER NOT NULL,
      author TEXT NOT NULL, body TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    INSERT INTO note (id, repo, number, head, path, side, first_line, last_line, lines, author, body, resolved, created_at, updated_at)
    VALUES
      (7, 'prefapp/claims', 12, 'abc1234', 'src/claims.ts', 'new', 3, 4, '["const a = 1;","return a;"]', 'owner', 'right side', 0, 1000, 1000),
      (8, 'prefapp/claims', 12, 'abc1234', 'src/claims.ts', 'old', 2, 2, '["const b = 2;"]', 'agent', 'left side', 1, 2000, 2000),
      (9, 'prefapp/claims', 13, 'def5678', 'src/other.ts', 'new', 1, 1, '["other"]', 'owner', 'another PR', 0, 3000, 3000);
    INSERT INTO note_reply (id, note_id, author, body, created_at, updated_at)
    VALUES (21, 7, 'agent', 'Yes, twice.', 1500, 1500), (22, 8, 'owner', 'Noted.', 2500, 2500);
    CREATE INDEX note_target ON note (repo, number);
  `);
  old.close();

  const store = openStore(path);
  const right = store.note(7);
  expect(right).toMatchObject({
    repo: "prefapp/claims",
    subject: "prefapp/claims#12",
    anchor: "abc1234",
    body: "right side",
    resolved: false,
  });
  expect(right?.location).toEqual({ path: "src/claims.ts", side: "new", firstLine: 3, lastLine: 4, lines: ["const a = 1;", "return a;"] });
  expect(right?.replies.map((said) => said.body)).toEqual(["Yes, twice."]);
  const left = store.note(8);
  expect(left).toMatchObject({ subject: "prefapp/claims#12", anchor: BASE_ANCHOR, body: "left side", resolved: true });
  expect(left?.replies.map((said) => said.body)).toEqual(["Noted."]);
  expect(store.notesOn("prefapp/claims#12").map((note) => note.id)).toEqual([7, 8]);
  expect(store.notesOn("prefapp/claims#13").map((note) => note.body)).toEqual(["another PR"]);
  store.close();

  // Opening the migrated store again leaves the Notes and replies as they stand.
  const again = openStore(path);
  expect(again.note(8)?.anchor).toBe(BASE_ANCHOR);
  expect(again.note(7)?.replies.map((said) => said.body)).toEqual(["Yes, twice."]);
  expect(again.notesOn("prefapp/claims#12").map((note) => note.id)).toEqual([7, 8]);
  again.close();
});

test("untracking a repository deletes its Notes and their replies, and leaves the others", () => {
  const path = storePath();
  const store = openStore(path);
  store.track("prefapp/claims");
  store.track("prefapp/tfm");
  const mine = store.createNote(newNote())!;
  store.addReply(mine.id, "agent", "Yes, twice.");
  const other = store.createNote(newNote({ subject: pullRequestSubject("prefapp/tfm", 12), body: "The other repository's" }))!;
  store.addReply(other.id, "owner", "An answer");

  store.untrack("prefapp/claims");

  expect(store.note(mine.id)).toBeNull();
  expect(store.notesOn("prefapp/claims#12")).toEqual([]);
  // A reply goes only with its own Note, so the other repository's Note keeps its own.
  expect(store.note(other.id)?.replies.map((said) => said.body)).toEqual(["An answer"]);
  store.close();

  // The gone Note's reply is a gone row, not one left behind for nobody to read.
  const raw = new Database(path);
  const counted = raw.query<{ replies: number }, []>("SELECT count(*) AS replies FROM note_reply").get();
  raw.close();
  expect(counted?.replies).toBe(1);
});

test("untracking a repository deletes its Tracked Clones and its Local branches' Notes, and leaves the others", () => {
  const store = openStore(":memory:");
  store.track("prefapp/claims");
  store.track("prefapp/tfm");
  store.trackClone("prefapp/claims", "/code/claims");
  store.trackClone("prefapp/tfm", "/code/tfm");
  const branch = store.createNote(
    newNote({ subject: localBranchSubject("prefapp/claims", "feature/review"), anchor: WORKING_TREE_ANCHOR, body: "On the branch" }),
  )!;
  store.addReply(branch.id, "agent", "Answered");
  const otherBranch = store.createNote(
    newNote({ subject: localBranchSubject("prefapp/tfm", "feature/review"), anchor: WORKING_TREE_ANCHOR, body: "The other branch" }),
  )!;

  expect(store.untrack("prefapp/claims")).toBe(true);

  expect(store.clones("prefapp/claims")).toEqual([]);
  expect(store.clones("prefapp/tfm")).toEqual(["/code/tfm"]);
  expect(store.note(branch.id)).toBeNull();
  expect(store.notesOn("prefapp/claims@feature/review")).toEqual([]);
  expect(store.note(otherBranch.id)?.body).toBe("The other branch");
  store.close();
});

test("deleting a Note deletes the replies under it and no other Note's", () => {
  const path = storePath();
  const store = openStore(path);
  store.track("prefapp/claims");
  const mine = store.createNote(newNote())!;
  store.addReply(mine.id, "agent", "Yes, twice.");
  const other = store.createNote(newNote({ body: "Left alone" }))!;
  store.addReply(other.id, "agent", "Still here");

  expect(store.deleteNote(mine.id)).toBe(true);
  expect(store.note(mine.id)).toBeNull();
  expect(store.note(other.id)?.replies.map((said) => said.body)).toEqual(["Still here"]);
  store.close();

  const raw = new Database(path);
  const counted = raw.query<{ replies: number }, []>("SELECT count(*) AS replies FROM note_reply").get();
  raw.close();
  expect(counted?.replies).toBe(1);
});

/** Every key path of the cached types, built from complete values, so a field change is seen. */
const shapeOf = (value: unknown, path = ""): string[] => {
  if (Array.isArray(value)) return value.flatMap((entry) => shapeOf(entry, `${path}[]`));
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, entry]) => shapeOf(entry, `${path}.${key}`));
  }
  return [path];
};

test("the cached shape and CACHE_SCHEMA_VERSION change together", () => {
  const item: Item = { ...pullRequest("a/b", 1) };
  const pr = { ...item, checks: "SUCCESS" as const, reviewDecision: "APPROVED" as const, copilot: { verdict: "green" as const, pending: false } };
  const detail: ItemDetail = {
    item: { ...item, bodyHTML: "<p>b</p>" },
    headRefName: "widget",
    headRefOid: "o",
    baseRefName: "main",
    viewerDidAuthor: true,
    isCrossRepository: false,
    copilot: null,
    reviewDecision: "APPROVED",
    merge: { mergeable: "CONFLICTING", status: "BEHIND", viewerCanUpdateBranch: true },
    comments: [{ author: "a", body: "b", bodyHTML: "<p>b</p>", createdAt: "c", url: "u", path: "p", line: 1, reviewId: null }],
    reviewThreads: [
      {
        resolved: true,
        outdated: false,
        path: "p",
        line: 1,
        originalLine: 1,
        startLine: null,
        originalStartLine: null,
        diffSide: "LEFT",
        originalCommit: "o",
        comments: [{ author: "a", body: "b", bodyHTML: "<p>b</p>", createdAt: "c", url: "u", path: "p", line: 1, reviewId: "R_1" }],
      },
    ],
    reviews: [{ id: "R_1", author: "a", body: "b", bodyHTML: "<p>b</p>", state: "COMMENTED", submittedAt: "d", url: "u" }],
    checks: [{ name: "n", status: "s", conclusion: "c", url: "u" }],
    files: [{ path: "p", additions: 1, deletions: 1, patch: "x" }],
    commits: [{ oid: "o", abbreviatedOid: "a", headline: "h", author: "a", committedDate: "d", url: "u" }],
  };
  const repo: RepoItems = {
    repo: "a/b",
    url: "u",
    openPRs: [{ ...pr, inFlight: true }],
    openIssues: [item],
    closedPRsLast30Days: [item],
    closedLast30Days: [item],
  };

  const hash = Bun.hash(shapeOf(repo).sort().join(" ") + "|" + shapeOf(detail).sort().join(" ")).toString(36);

  // Changing a cached type changes the hash: bump CACHE_SCHEMA_VERSION and update both literals here.
  expect([CACHE_SCHEMA_VERSION, hash]).toEqual([19, "i8j1b0rqnz81"]);
});

test("a PR's flags come whole from the cache row fetched last: a tie is the listing's, a closed row says none", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/a");
  const row = { ...pullRequest("acme/a", 1), isDraft: true, checks: null, reviewDecision: "APPROVED" as const, copilot: null, inFlight: true };
  const runs = [{ name: "build", status: "COMPLETED", conclusion: "SUCCESS", url: null }];
  const fromListing = { isDraft: true, reviewDecision: "APPROVED" as const, checks: null, copilot: null, runs: null };
  const fromDetail = { isDraft: false, reviewDecision: null, checks: null, copilot: { verdict: "green" as const, pending: false }, runs };
  const putDetail = () => store.putItem("acme/a", 1, { ...itemDetail("acme/a", 1), copilot: fromDetail.copilot, checks: runs });
  expect(store.pullRequestFlags("acme/a", 1)).toBeNull();

  putDetail();
  expect(store.pullRequestFlags("acme/a", 1)).toEqual(fromDetail);

  // Fetched at the same instant.
  await store.putRepo("acme/a", { ...repoItems("acme/a"), openPRs: [row] });
  expect(store.pullRequestFlags("ACME/a", 1)).toEqual(fromListing);

  clock.advance(1);
  putDetail();
  expect(store.pullRequestFlags("acme/a", 1)).toEqual(fromDetail);

  clock.advance(1);
  await store.putRepo("acme/a", { ...repoItems("acme/a"), openPRs: [], closedPRsLast30Days: [{ ...pullRequest("acme/a", 1), state: "MERGED" }] });
  expect(store.pullRequestFlags("acme/a", 1)).toEqual(fromDetail);
  store.close();
});

test("incoming Links are the cached Items, in tracked repositories, that point at an Item; a newer detail row beats the listing", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/a");
  store.track("acme/b");
  const to = (repo: string, number: number) => ({ repo, number, kind: "mention" as const });
  const listed = (number: number, links: Item["links"]) => ({ ...pullRequest("acme/a", number), links, checks: null, reviewDecision: null, copilot: { verdict: null, pending: false }, inFlight: true });
  await store.putRepo("acme/a", { ...repoItems("acme/a"), openPRs: [listed(1, [to("ACME/b", 9)]), listed(2, [to("acme/b", 8)]), listed(3, [to("acme/b", 9)])] });
  // The detail of #3 is fetched after the listing: it no longer links to b#9.
  clock.advance(60_000);
  store.putItem("acme/a", 3, { ...itemDetail("acme/a", 3), item: { ...pullRequest("acme/a", 3), bodyHTML: "", links: [] } });
  store.putItem("acme/b", 4, { ...itemDetail("acme/b", 4), item: { ...pullRequest("acme/b", 4), bodyHTML: "", links: [to("acme/b", 9)] } });

  const incoming = store.incomingLinks("acme/b", 9).map((item) => `${item.repo}#${item.number}`).sort();

  expect(incoming).toEqual(["acme/a#1", "acme/b#4"]);
  expect(store.incomingLinks("acme/b", 77)).toEqual([]);
  store.close();
});

test("an incoming Link reads the fresher of the source Item's cached detail and listing", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/a");
  store.track("acme/b");
  const to = (repo: string, number: number) => ({ repo, number, kind: "mention" as const });
  // The source Issue's page is cached open, and it Links to b#9.
  store.putItem("acme/a", 3, issueDetail("acme/a", 3, { title: "Cached open", links: [to("acme/b", 9)] }));

  // The listing is polled long after that page, and it brings the closing state, Link still there.
  clock.advance(60_000);
  await store.putRepo("acme/a", {
    ...repoItems("acme/a"),
    openPRs: [],
    closedLast30Days: [issue("acme/a", 3, { state: "CLOSED", title: "Closed since", links: [to("acme/b", 9)] })],
  });

  expect(store.incomingLinks("acme/b", 9).map((item) => `${item.repo}#${item.number}:${item.state}:${item.title}`)).toEqual([
    "acme/a#3:CLOSED:Closed since",
  ]);
  store.close();
});

test("an incoming Link a comment writes outlives a newer listing that cannot carry it", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/a");
  const to = (repo: string, number: number) => ({ repo, number, kind: "mention" as const });
  // The Link is in a comment, so only the detail fetched at t0 carries it.
  store.putItem("acme/a", 1, issueDetail("acme/a", 1, { links: [to("acme/a", 9)] }));

  // The listing polled after it carries the same Issue closed, and no Link: a listing reads bodies.
  clock.advance(60_000);
  await store.putRepo("acme/a", { ...repoItems("acme/a"), openPRs: [], closedLast30Days: [issue("acme/a", 1, { state: "CLOSED" })] });

  expect(store.incomingLinks("acme/a", 9).map((item) => `${item.repo}#${item.number}:${item.state}`)).toEqual(["acme/a#1:CLOSED"]);
  store.close();
});

test("an incoming Item carries the Links it was judged on, so the Link a listing cannot carry stays on it", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/a");
  const to = (number: number) => ({ repo: "acme/a", number, kind: "mention" as const });
  // The detail carries the comment's Link to #9, and the body's Link to #5.
  store.putItem("acme/a", 1, issueDetail("acme/a", 1, { links: [to(9), to(5)] }));

  // The listing polled after it finds the same Issue closed, carrying only the body's Link.
  clock.advance(60_000);
  await store.putRepo("acme/a", { ...repoItems("acme/a"), openPRs: [], closedLast30Days: [issue("acme/a", 1, { state: "CLOSED", links: [to(5)] })] });

  const incoming = store.incomingLinks("acme/a", 9);

  // The listing's fields win, and the Item carries the merged Links: the one a listing cannot see,
  // and the one both rows carry only once.
  expect(incoming.map((item) => `${item.repo}#${item.number}:${item.state}`)).toEqual(["acme/a#1:CLOSED"]);
  expect(incoming[0]?.links.map((link) => `${link.repo}#${link.number}:${link.kind}`).sort()).toEqual([
    "acme/a#5:mention",
    "acme/a#9:mention",
  ]);
  store.close();
});

test("a setting round-trips by its key, and a key never set reads null", () => {
  const store = openStore(":memory:");

  expect(store.setting("tui.diff.view")).toBeNull();

  store.putSetting("tui.diff.view", "split");
  store.putSetting("tui.diff.tree", "hidden");
  expect(store.setting("tui.diff.view")).toBe("split");
  expect(store.setting("tui.diff.tree")).toBe("hidden");

  // The owner's last choice is the one that counts.
  store.putSetting("tui.diff.view", "stacked");
  expect(store.setting("tui.diff.view")).toBe("stacked");
  store.close();
});

test("the query history reads latest first, and keeps a query once, at its latest use", () => {
  const path = storePath();
  const first = openStore(path);
  first.track("prefapp/claims");
  first.track("prefapp/tfm");
  expect(first.queryHistory()).toEqual([]);
  expect(first.rememberQuery("flags", "prefapp/claims")).toBe(true);
  first.rememberQuery("release", "prefapp/claims");
  expect(first.queryHistory()).toEqual(["release", "flags"]);
  // The same query again, on another repository and then on the first one: one place, the latest.
  first.rememberQuery("flags", "Prefapp/TFM");
  expect(first.queryHistory()).toEqual(["flags", "release"]);
  first.rememberQuery("release", "prefapp/claims");
  expect(first.queryHistory()).toEqual(["release", "flags"]);
  first.close();

  const second = openStore(path);
  expect(second.queryHistory()).toEqual(["release", "flags"]);
  second.close();
});

test("the query history keeps the 50 queries used last, however many rows each has", () => {
  const path = storePath();
  const store = openStore(path);
  store.track("prefapp/claims");
  store.track("prefapp/tfm");
  const rows = (): number => {
    const raw = new Database(path);
    const counted = raw.query<{ rows: number }, []>("SELECT count(*) AS rows FROM search_query").get()!;
    raw.close();
    return counted.rows;
  };
  store.rememberQuery("q0", "prefapp/claims");
  store.rememberQuery("q0", "prefapp/tfm");
  for (let at = 1; at < 50; at++) store.rememberQuery(`q${at}`, "prefapp/claims");
  expect(store.queryHistory()).toHaveLength(50);
  expect(rows()).toBe(51);

  store.rememberQuery("q50", "prefapp/claims");

  expect(store.queryHistory()).toEqual(Array.from({ length: 50 }, (_, at) => `q${50 - at}`));
  expect(rows()).toBe(50);
  store.close();
});

test("a query is not remembered for a repository outside the Allowlist", () => {
  const store = openStore(":memory:");
  expect(store.rememberQuery("flags", "prefapp/claims")).toBe(false);
  expect(store.queryHistory()).toEqual([]);
  store.close();
});

test("untracking a repository deletes every query that opened something in it, and untracking a clone none", () => {
  const store = openStore(":memory:");
  store.track("prefapp/claims");
  store.track("prefapp/tfm");
  store.trackClone("prefapp/claims", "/code/claims");
  store.rememberQuery("both", "prefapp/claims");
  store.rememberQuery("both", "prefapp/tfm");
  store.rememberQuery("mine", "prefapp/claims");
  store.rememberQuery("other", "prefapp/tfm");

  store.untrackClone("/code/claims");
  expect(store.queryHistory()).toEqual(["other", "mine", "both"]);

  store.untrack("prefapp/claims");
  expect(store.queryHistory()).toEqual(["other"]);
  store.close();
});

test("a cache schema reset keeps the query history", () => {
  const path = storePath();
  const first = openStore(path);
  first.track("prefapp/claims");
  first.rememberQuery("flags", "prefapp/claims");
  first.close();

  const raw = new Database(path);
  raw.exec("PRAGMA user_version = 999");
  raw.close();

  const second = openStore(path);
  expect(second.queryHistory()).toEqual(["flags"]);
  second.close();
});

test("a store from before the query history opens with all it had and an empty history", () => {
  const path = storePath();
  const first = openStore(path);
  first.track("prefapp/claims");
  first.putItem("prefapp/claims", 12, issueDetail("prefapp/claims", 12));
  first.pin("prefapp/claims", 12);
  first.putSetting("tui.overview.wrap", "on");
  const note = first.createNote(newNote())!;
  first.close();

  const raw = new Database(path);
  raw.exec("DROP TABLE search_query");
  raw.close();

  const second = openStore(path);
  expect(second.trackedRepositories()).toEqual(["prefapp/claims"]);
  expect(second.pins()).toEqual([{ repo: "prefapp/claims", number: 12 }]);
  expect(second.setting("tui.overview.wrap")).toBe("on");
  expect(second.note(note.id)?.body).toBe("Does this retry twice?");
  expect(second.queryHistory()).toEqual([]);
  second.close();
});
