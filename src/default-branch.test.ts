import { expect, test } from "bun:test";
import { defaultBranchHead, readme } from "./default-branch.ts";
import { RateLimited, type GhRequest, type GhResponse, type GhTransport } from "./github/index.ts";
import { openStore } from "./store/index.ts";

const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

const answer = (body: unknown, status = 200): GhResponse => ({
  status,
  body: JSON.stringify(body),
  stderr: "",
  headers: {},
});

const README = { path: "README.md", text: "Café\n", htmlUrl: `https://github.com/acme/widgets/blob/${SHA}/README.md` };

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

test("a README is fetched once per sha, then served from the cache with no request", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  const requests: GhRequest[] = [];
  const transport: GhTransport = async (request) => {
    requests.push(request);
    return answer({ path: README.path, content: Buffer.from(README.text).toString("base64"), html_url: README.htmlUrl });
  };

  expect(await readme(store, "acme/widgets", SHA, transport)).toEqual(README);
  expect(await readme(store, "acme/widgets", SHA, transport)).toEqual(README);
  expect(requests).toHaveLength(1);
});

test("a cached no-README answer is served with no request", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  let count = 0;
  const transport: GhTransport = async (request) => {
    count += 1;
    return request.path.includes("/readme")
      ? answer({ message: "Not Found" }, 404)
      : answer({ sha: SHA });
  };

  expect(await readme(store, "acme/widgets", SHA, transport)).toBeNull();
  expect(await readme(store, "acme/widgets", SHA, transport)).toBeNull();
  expect(store.getReadme("acme/widgets", SHA)?.value).toBeNull();
  expect(count).toBe(2);
});

test("a 404 for a commit the login cannot read throws and caches nothing", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  const transport: GhTransport = async () => answer({ message: "Not Found" }, 404);

  await expect(readme(store, "acme/widgets", SHA, transport)).rejects.toThrow("commits");
  expect(store.getReadme("acme/widgets", SHA)).toBeNull();
});

test("a README failure caches nothing, and a rate limit reaches the caller unchanged", async () => {
  const store = openStore(":memory:");
  store.track("acme/widgets");
  let status = 500;
  const transport: GhTransport = async () =>
    status === 500
      ? answer({ message: "Server Error" }, 500)
      : answer({ message: "API rate limit exceeded", type: "RATE_LIMITED" }, 403);

  await expect(readme(store, "acme/widgets", SHA, transport)).rejects.toThrow("readme");
  expect(store.getReadme("acme/widgets", SHA)).toBeNull();

  status = 403;
  await expect(readme(store, "acme/widgets", SHA, transport)).rejects.toBeInstanceOf(RateLimited);
  expect(store.getReadme("acme/widgets", SHA)).toBeNull();
});

test("an untracked repository makes no request and caches nothing", async () => {
  const store = openStore(":memory:");
  let count = 0;
  const transport: GhTransport = async () => {
    count += 1;
    return answer({});
  };

  expect(await defaultBranchHead(store, "acme/widgets", transport)).toBeNull();
  expect(await readme(store, "acme/widgets", SHA, transport)).toBeNull();
  expect(count).toBe(0);
  expect(store.getDefaultBranchHead("acme/widgets")).toBeNull();
});
