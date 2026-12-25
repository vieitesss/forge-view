import { expect, test } from "bun:test";
import { commitHistory } from "./commit-history.ts";
import { type GhRequest, type GhResponse, type GhTransport } from "./github/index.ts";
import { openStore } from "./store/index.ts";

const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const NEXT = "b2c3d4e5f60718293a4b5c6d7e8f90123456789a0";

const answer = (body: unknown, status = 200): GhResponse => ({
  status,
  body: JSON.stringify(body),
  stderr: "",
  headers: {},
});

const page = (sha: string, nextCursor: string | null): GhResponse =>
  answer({
    data: {
      repository: {
        nameWithOwner: "acme/widgets",
        object: {
          history: {
            pageInfo: { hasNextPage: nextCursor !== null, endCursor: nextCursor },
            nodes: [
              {
                oid: `commit-${sha}`,
                abbreviatedOid: sha.slice(0, 7),
                message: `Commit from ${sha}\n\nDetails`,
                committedDate: "2026-01-02T03:04:05Z",
                url: `https://github.com/acme/widgets/commit/${sha}`,
                author: { name: "Git", user: { login: "octo" } },
                associatedPullRequests: { nodes: [] },
              },
            ],
          },
        },
      },
    },
  });

const variablesOf = (request: GhRequest | undefined): { sha: string; after: string | null } =>
  (JSON.parse(request?.body ?? "") as { variables: { sha: string; after: string | null } }).variables;

test("the first page is cached for its sha, and the next head overwrites the one row", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  const requests: GhRequest[] = [];
  const transport: GhTransport = async (request) => {
    requests.push(request);
    return page(variablesOf(request).sha, "cursor-2");
  };

  const first = await commitHistory(store, "acme/widgets", SHA, null, transport);
  expect(first?.sha).toBe(SHA);
  expect(first?.nextCursor).toBe("cursor-2");
  expect(store.getCommitHistory("acme/widgets")?.value ?? null).toEqual(first);
  expect(requests).toHaveLength(1);
  expect(variablesOf(requests[0]).after).toBeNull();

  // The same head is the cached page itself, with no request.
  expect(await commitHistory(store, "acme/widgets", SHA, null, transport)).toEqual(first);
  expect(requests).toHaveLength(1);

  // A moved head reads its first page and replaces the repository's one row.
  const next = await commitHistory(store, "acme/widgets", NEXT, null, transport);
  expect(next?.sha).toBe(NEXT);
  expect(requests).toHaveLength(2);
  expect(variablesOf(requests[1]).sha).toBe(NEXT);
  expect(store.getCommitHistory("acme/widgets")?.value ?? null).toEqual(next);
});

test("later pages send their cursor, are read every time, and never replace the cached page", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  const requests: GhRequest[] = [];
  const transport: GhTransport = async (request) => {
    requests.push(request);
    return page(variablesOf(request).sha, variablesOf(request).after === null ? "cursor-2" : null);
  };

  const first = await commitHistory(store, "acme/widgets", SHA, null, transport);
  const second = await commitHistory(store, "acme/widgets", SHA, "cursor-2", transport);
  expect(second?.nextCursor).toBeNull();
  expect(variablesOf(requests[1]).after).toBe("cursor-2");
  expect(store.getCommitHistory("acme/widgets")?.value ?? null).toEqual(first);

  await commitHistory(store, "acme/widgets", SHA, "cursor-2", transport);
  expect(requests).toHaveLength(3);
  expect(store.getCommitHistory("acme/widgets")?.value ?? null).toEqual(first);

  const bare = openStore(":memory:");
  bare.track("acme/widgets");
  await commitHistory(bare, "acme/widgets", SHA, "cursor-2", transport);
  expect(bare.getCommitHistory("acme/widgets")).toBeNull();
});

test("an untracked repository makes no request or write, and untracking deletes its row", async () => {
  const store = openStore(":memory:");
  let count = 0;
  const transport: GhTransport = async (request) => {
    count += 1;
    return page(variablesOf(request).sha, null);
  };

  expect(await commitHistory(store, "acme/widgets", SHA, null, transport)).toBeNull();
  expect(count).toBe(0);
  expect(store.getCommitHistory("acme/widgets")).toBeNull();

  store.track("acme/widgets");
  await commitHistory(store, "acme/widgets", SHA, null, transport);
  expect(store.getCommitHistory("acme/widgets")).not.toBeNull();
  store.untrack("acme/widgets");
  expect(store.getCommitHistory("acme/widgets")).toBeNull();
  expect(await commitHistory(store, "acme/widgets", SHA, null, transport)).toBeNull();
  expect(count).toBe(1);
});

test("a repository untracked while its page is read answers null and writes nothing", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  let count = 0;
  const transport: GhTransport = async (request) => {
    count += 1;
    store.untrack("acme/widgets");
    return page(variablesOf(request).sha, null);
  };

  expect(await commitHistory(store, "acme/widgets", SHA, null, transport)).toBeNull();
  expect(count).toBe(1);
  expect(store.getCommitHistory("acme/widgets")).toBeNull();
});

test("a repository untracked while a later page is read answers null", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  let count = 0;
  const transport: GhTransport = async (request) => {
    count += 1;
    store.untrack("acme/widgets");
    return page(variablesOf(request).sha, null);
  };

  expect(await commitHistory(store, "acme/widgets", SHA, "cursor-2", transport)).toBeNull();
  expect(count).toBe(1);
  expect(store.getCommitHistory("acme/widgets")).toBeNull();
});

test("a failed or unknown-commit read caches nothing, and leaves the old page as it was", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  const failed: GhTransport = async () => answer({ message: "Server Error" }, 500);

  await expect(commitHistory(store, "acme/widgets", SHA, null, failed)).rejects.toThrow("graphql");
  expect(store.getCommitHistory("acme/widgets")).toBeNull();

  const unknown: GhTransport = async () => answer({ data: { repository: { object: null } } });
  await expect(commitHistory(store, "acme/widgets", SHA, null, unknown)).rejects.toThrow(`No commit ${SHA}`);
  expect(store.getCommitHistory("acme/widgets")).toBeNull();

  const transport: GhTransport = async (request) => page(variablesOf(request).sha, null);
  const first = await commitHistory(store, "acme/widgets", SHA, null, transport);
  await expect(commitHistory(store, "acme/widgets", NEXT, null, failed)).rejects.toThrow("graphql");
  expect(store.getCommitHistory("acme/widgets")?.value ?? null).toEqual(first);
});

test("a first page the caller no longer wants is returned null and replaces nothing", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  let wanted = true;
  const transport: GhTransport = async (request) => {
    wanted = false;
    return page(variablesOf(request).sha, null);
  };

  expect(await commitHistory(store, "acme/widgets", SHA, null, transport, undefined, () => wanted)).toBeNull();
  expect(store.getCommitHistory("acme/widgets")).toBeNull();
});
