import { expect, test } from "bun:test";
import { commitFiles } from "./commit-files.ts";
import { type CommitFiles, type GhTransport } from "./github/index.ts";
import { openStore } from "./store/index.ts";

const json = (data: unknown): { status: number; body: string; stderr: string; headers: Record<string, string> } => ({
  status: 200,
  body: JSON.stringify(data),
  stderr: "",
  headers: {},
});

const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const FILES = [
  { filename: "src/a.ts", additions: 2, deletions: 1, patch: "@@ -1 +1 @@" },
  { filename: "assets/logo.png", additions: 0, deletions: 0 },
];
const CHANGED = {
  files: [
    { path: "src/a.ts", additions: 2, deletions: 1, patch: "@@ -1 +1 @@" },
    { path: "assets/logo.png", additions: 0, deletions: 0, patch: null },
  ],
  parent: "parent-sha",
};

/** GitHub's answer to a commit read, counting every request it gets. */
const commitTransport = (): { transport: GhTransport; calls: () => number } => {
  let count = 0;
  const transport: GhTransport = async (request) => {
    count += 1;
    if (!request.path.startsWith("repos/acme/widgets/commits/")) return json({});
    return json({ sha: SHA, files: FILES, parents: [{ sha: "parent-sha" }] });
  };
  return { transport, calls: () => count };
};

test("a commit's files come from GitHub once, then from the cache with no request", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  const { transport, calls } = commitTransport();

  expect(await commitFiles(store, "acme/widgets", SHA, transport)).toEqual(CHANGED);
  expect(calls()).toBe(1);

  expect(await commitFiles(store, "acme/widgets", SHA, transport)).toEqual(CHANGED);
  expect(calls()).toBe(1);

  // Another sha has nothing cached, so it asks GitHub for its own files.
  expect(await commitFiles(store, "acme/widgets", "def456", transport)).toEqual(CHANGED);
  expect(calls()).toBe(2);
});

test("a commit's files are refused for a repository not tracked, without a request", async () => {
  const store = openStore(":memory:");
  const { transport, calls } = commitTransport();

  expect(await commitFiles(store, "acme/widgets", SHA, transport)).toBeNull();
  expect(calls()).toBe(0);
});

test("a commit row cached before the parent was carried keeps its files and fills the parent once", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  store.putCommitFiles("acme/widgets", SHA, CHANGED.files as unknown as CommitFiles);
  const { transport, calls } = commitTransport();

  expect(await commitFiles(store, "acme/widgets", SHA, transport)).toEqual(CHANGED);
  expect(calls()).toBe(1);
  expect(await commitFiles(store, "acme/widgets", SHA, transport)).toEqual(CHANGED);
  expect(calls()).toBe(1);
});

test("a legacy commit row still answers with its files, and no parent, when GitHub cannot be read", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  store.putCommitFiles("acme/widgets", SHA, CHANGED.files as unknown as CommitFiles);
  const transport: GhTransport = async () => {
    throw new Error("offline");
  };

  expect(await commitFiles(store, "acme/widgets", SHA, transport)).toEqual({ files: CHANGED.files, parent: null });
});
