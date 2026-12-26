import { expect, test } from "bun:test";
import { commitTree } from "./commit-tree.ts";
import { type CommitTree, type GhResponse, type GhTransport, RateLimited } from "./github/index.ts";
import { openStore } from "./store/index.ts";

const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

const answer = (body: unknown, status = 200): GhResponse => ({
  status,
  body: JSON.stringify(body),
  stderr: "",
  headers: {},
});

const TREE: CommitTree = {
  entries: [{ path: "src/a.ts", kind: "file", sha: "file-sha", size: 12 }],
  truncated: false,
};

const treeTransport = (): { transport: GhTransport; calls: () => number } => {
  let count = 0;
  const transport: GhTransport = async () => {
    count += 1;
    return answer({ tree: [{ path: "src/a.ts", mode: "100644", sha: "file-sha", size: 12, type: "blob" }] });
  };
  return { transport, calls: () => count };
};

test("a commit's tree is fetched once per sha, then served from the cache with no request", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  const { transport, calls } = treeTransport();

  expect(await commitTree(store, "acme/widgets", SHA, transport)).toEqual(TREE);
  expect(await commitTree(store, "acme/widgets", SHA, transport)).toEqual(TREE);
  expect(calls()).toBe(1);

  // Another sha has nothing cached, so it asks GitHub for its own tree.
  expect(await commitTree(store, "acme/widgets", "def456", transport)).toEqual(TREE);
  expect(calls()).toBe(2);
});

test("a tree failure caches nothing, and a rate limit reaches the caller unchanged", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  let status = 500;
  const transport: GhTransport = async () =>
    status === 500
      ? answer({ message: "Server Error" }, 500)
      : answer({ message: "API rate limit exceeded", type: "RATE_LIMITED" }, 403);

  await expect(commitTree(store, "acme/widgets", SHA, transport)).rejects.toThrow("trees");
  expect(store.getCommitTree("acme/widgets", SHA)).toBeNull();

  status = 403;
  await expect(commitTree(store, "acme/widgets", SHA, transport)).rejects.toBeInstanceOf(RateLimited);
  expect(store.getCommitTree("acme/widgets", SHA)).toBeNull();
});

test("an untracked repository makes no tree request", async () => {
  const store = openStore(":memory:");
  const { transport, calls } = treeTransport();

  expect(await commitTree(store, "acme/widgets", SHA, transport)).toBeNull();
  expect(calls()).toBe(0);
});

test("a repository untracked while its tree is read caches nothing", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  let resolveRead: (response: GhResponse) => void = () => {};
  const gate = new Promise<GhResponse>((resolve) => {
    resolveRead = resolve;
  });
  const transport: GhTransport = async () => gate;
  const read = commitTree(store, "acme/widgets", SHA, transport);
  store.untrack("acme/widgets");
  resolveRead(answer({ tree: [{ path: "src/a.ts", mode: "100644", sha: "file-sha", size: 12, type: "blob" }] }));

  expect(await read).toBeNull();
  expect(store.getCommitTree("acme/widgets", SHA)).toBeNull();
});
