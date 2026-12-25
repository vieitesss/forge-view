import { expect, test } from "bun:test";
import { fileContents, fileContentsNow } from "./file-contents.ts";
import { type GhResponse, type GhTransport, RateLimited, type TreeEntry } from "./github/index.ts";
import { openStore } from "./store/index.ts";

const BLOB = "b1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const TEXT = "Café\n";

const answer = (body: unknown, status = 200): GhResponse => ({
  status,
  body: JSON.stringify(body),
  stderr: "",
  headers: {},
});

const FILE: TreeEntry = { path: "src/a.ts", kind: "file", sha: BLOB, size: Buffer.byteLength(TEXT) };

const textResponse = (text: string): GhResponse =>
  answer({ size: Buffer.byteLength(text), content: Buffer.from(text).toString("base64"), encoding: "base64" });

test("fileContentsNow answers the cache, the size limit and an untracked repo, and names a read's sha", () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  expect(fileContentsNow(store, "acme/widgets", FILE)).toEqual({ kind: "read", sha: BLOB });
  store.putBlobContents("acme/widgets", BLOB, { kind: "text", text: TEXT });
  expect(fileContentsNow(store, "acme/widgets", FILE)).toEqual({
    kind: "done",
    value: { kind: "text", text: TEXT },
  });
  expect(fileContentsNow(store, "acme/widgets", { ...FILE, size: 1_000_001 })).toEqual({
    kind: "done",
    value: { kind: "too-large", size: 1_000_001 },
  });
  expect(() => fileContentsNow(store, "acme/widgets", { ...FILE, kind: "submodule", sha: null })).toThrow(
    "submodule",
  );
  expect(fileContentsNow(store, "other/repo", FILE)).toEqual({ kind: "done", value: null });
});

test("a file's contents are fetched once per blob sha, then served from the cache with no request", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  let calls = 0;
  const transport: GhTransport = async () => {
    calls += 1;
    return textResponse(TEXT);
  };

  expect(await fileContents(store, "acme/widgets", FILE, transport)).toEqual({ kind: "text", text: TEXT });
  // The same blob from another path is the same cached row.
  expect(await fileContents(store, "acme/widgets", { ...FILE, path: "copy/a.ts" }, transport)).toEqual({
    kind: "text",
    text: TEXT,
  });
  expect(calls).toBe(1);
});

test("a symlink's contents are its target path as text", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  const target = "src/real.ts";
  const link: TreeEntry = {
    path: "src/link.ts",
    kind: "symlink",
    sha: "link-sha",
    size: Buffer.byteLength(target),
  };
  const transport: GhTransport = async () => textResponse(target);

  expect(await fileContents(store, "acme/widgets", link, transport)).toEqual({ kind: "text", text: target });
});

test("a file whose tree entry has no size is read and cached", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  let calls = 0;
  const transport: GhTransport = async () => {
    calls += 1;
    return textResponse(TEXT);
  };

  expect(await fileContents(store, "acme/widgets", { ...FILE, size: null }, transport)).toEqual({
    kind: "text",
    text: TEXT,
  });
  expect(calls).toBe(1);
  expect(store.getBlobContents("acme/widgets", BLOB)?.value).toEqual({ kind: "text", text: TEXT });
});

test("a symlink whose tree entry has no size is read", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  const target = "src/real.ts";
  const link: TreeEntry = { path: "src/link.ts", kind: "symlink", sha: "link-sha", size: null };
  const transport: GhTransport = async () => textResponse(target);

  expect(await fileContents(store, "acme/widgets", link, transport)).toEqual({ kind: "text", text: target });
});

test("a file with no tree size is too large when its blob is over 1 MB, caching nothing", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  let calls = 0;
  const transport: GhTransport = async () => {
    calls += 1;
    return answer({ size: 1_000_001, content: Buffer.from(TEXT).toString("base64"), encoding: "base64" });
  };

  expect(await fileContents(store, "acme/widgets", { ...FILE, size: null }, transport)).toEqual({
    kind: "too-large",
    size: 1_000_001,
  });
  expect(calls).toBe(1);
  expect(store.getBlobContents("acme/widgets", BLOB)).toBeNull();
});

test("a file over 1 MB is too large from the tree's size, with no request and nothing cached", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  let calls = 0;
  const transport: GhTransport = async () => {
    calls += 1;
    return textResponse(TEXT);
  };

  expect(await fileContents(store, "acme/widgets", { ...FILE, size: 1_000_001 }, transport)).toEqual({
    kind: "too-large",
    size: 1_000_001,
  });
  expect(calls).toBe(0);
  expect(store.getBlobContents("acme/widgets", BLOB)).toBeNull();
});

test("a file at exactly 1 MB is read, whether the tree or the blob gives its size", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  let calls = 0;
  const transport: GhTransport = async () => {
    calls += 1;
    return answer({ size: 1_000_000, content: Buffer.from(TEXT).toString("base64"), encoding: "base64" });
  };

  expect(
    await fileContents(store, "acme/widgets", { ...FILE, sha: "tree-sized", size: 1_000_000 }, transport),
  ).toEqual({ kind: "text", text: TEXT });
  expect(calls).toBe(1);
  expect(await fileContents(store, "acme/widgets", { ...FILE, sha: "blob-sized", size: null }, transport)).toEqual({
    kind: "text",
    text: TEXT,
  });
  expect(calls).toBe(2);
});

test("a submodule or folder has no contents to read: an error and no request", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  let calls = 0;
  const transport: GhTransport = async () => {
    calls += 1;
    return textResponse(TEXT);
  };
  const submodule: TreeEntry = { path: "vendor/lib", kind: "submodule", sha: null, size: null };
  const folder: TreeEntry = { path: "src", kind: "folder", sha: null, size: null };

  await expect(fileContents(store, "acme/widgets", submodule, transport)).rejects.toThrow("submodule");
  await expect(fileContents(store, "acme/widgets", folder, transport)).rejects.toThrow("folder");
  expect(calls).toBe(0);
});

test("a blob failure caches nothing, and a rate limit reaches the caller unchanged", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  let status = 500;
  const transport: GhTransport = async () =>
    status === 500
      ? answer({ message: "Server Error" }, 500)
      : answer({ message: "API rate limit exceeded", type: "RATE_LIMITED" }, 403);

  await expect(fileContents(store, "acme/widgets", FILE, transport)).rejects.toThrow("blobs");
  expect(store.getBlobContents("acme/widgets", BLOB)).toBeNull();

  status = 403;
  await expect(fileContents(store, "acme/widgets", FILE, transport)).rejects.toBeInstanceOf(RateLimited);
  expect(store.getBlobContents("acme/widgets", BLOB)).toBeNull();
});

test("an untracked repository makes no contents request", async () => {
  const store = openStore(":memory:");
  let calls = 0;
  const transport: GhTransport = async () => {
    calls += 1;
    return textResponse(TEXT);
  };

  expect(await fileContents(store, "acme/widgets", FILE, transport)).toBeNull();
  expect(calls).toBe(0);
});
