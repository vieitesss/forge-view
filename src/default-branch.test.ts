import { expect, test } from "bun:test";
import { defaultBranchHead } from "./default-branch.ts";
import { type GhRequest, type GhResponse, type GhTransport } from "./github/index.ts";
import { openStore } from "./store/index.ts";

const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

const answer = (body: unknown, status = 200): GhResponse => ({
  status,
  body: JSON.stringify(body),
  stderr: "",
  headers: {},
});

test("a default branch head is read from GitHub each time and replaces the cached row", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  const requests: GhRequest[] = [];
  const heads = [
    { name: "main", target: { oid: SHA } },
    { name: "trunk", target: { oid: "def456" } },
  ];
  const transport: GhTransport = async (request) => {
    requests.push(request);
    return answer({ data: { repository: { defaultBranchRef: heads[requests.length - 1] } } });
  };

  expect(await defaultBranchHead(store, "acme/widgets", transport)).toEqual({ name: "main", sha: SHA });
  expect(store.getDefaultBranchHead("acme/widgets")?.value).toEqual({ name: "main", sha: SHA });

  expect(await defaultBranchHead(store, "acme/widgets", transport)).toEqual({ name: "trunk", sha: "def456" });
  expect(store.getDefaultBranchHead("acme/widgets")?.value).toEqual({ name: "trunk", sha: "def456" });
  expect(requests).toHaveLength(2);
});

test("an untracked repository makes no request and caches nothing", async () => {
  const store = openStore(":memory:");
  let count = 0;
  const transport: GhTransport = async () => {
    count += 1;
    return answer({});
  };

  expect(await defaultBranchHead(store, "acme/widgets", transport)).toBeNull();
  expect(count).toBe(0);
  expect(store.getDefaultBranchHead("acme/widgets")).toBeNull();
});
