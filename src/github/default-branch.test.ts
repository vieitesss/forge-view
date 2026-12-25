import { expect, test } from "bun:test";
import { fetchDefaultBranchHead, fetchReadme, probeDefaultBranchHead } from "./default-branch.ts";
import { RateLimited, type GhRequest, type GhResponse, type GhTransport } from "./gh.ts";

const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

const answer = (body: unknown, status = 200): GhResponse => ({
  status,
  body: typeof body === "string" ? body : JSON.stringify(body),
  stderr: "",
  headers: {},
});

const graphqlAnswer = (defaultBranchRef: unknown): GhResponse =>
  answer({ data: { repository: { defaultBranchRef } } });

test("the default branch head is its name and its head commit's sha, from one GraphQL request", async () => {
  const requests: GhRequest[] = [];
  const transport: GhTransport = async (request) => {
    requests.push(request);
    return graphqlAnswer({ name: "trunk", target: { oid: SHA } });
  };

  expect(await fetchDefaultBranchHead("acme/widgets", transport)).toEqual({ name: "trunk", sha: SHA });
  expect(requests).toHaveLength(1);
  expect(requests[0]?.method).toBe("POST");
  expect(requests[0]?.path).toBe("graphql");
  const body = JSON.parse(requests[0]?.body ?? "") as { query: string; variables: Record<string, unknown> };
  expect(body.query).toContain("defaultBranchRef { name target { oid } }");
  expect(body.variables).toEqual({ owner: "acme", name: "widgets" });
});

test("a repository with no commits has no default branch head, and that is an answer", async () => {
  const transport: GhTransport = async () => graphqlAnswer(null);

  expect(await fetchDefaultBranchHead("acme/widgets", transport)).toBeNull();
});

test("the README GitHub picks for a commit is read at its sha and decoded as UTF-8", async () => {
  const requests: GhRequest[] = [];
  const text = "Café README — 你好\n";
  const base64 = Buffer.from(text, "utf8").toString("base64").replace(/(.{8})/g, "$1\n");
  const transport: GhTransport = async (request) => {
    requests.push(request);
    return answer({
      path: "docs/README.md",
      encoding: "base64",
      content: base64,
      html_url: `https://github.com/acme/widgets/blob/${SHA}/docs/README.md`,
    });
  };

  expect(await fetchReadme("acme/widgets", SHA, transport)).toEqual({
    path: "docs/README.md",
    text,
    htmlUrl: `https://github.com/acme/widgets/blob/${SHA}/docs/README.md`,
  });
  expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
    `GET repos/acme/widgets/readme?ref=${SHA}`,
  ]);
});

test("a commit with no README answers null once the commit itself still reads", async () => {
  const requests: GhRequest[] = [];
  const transport: GhTransport = async (request) => {
    requests.push(request);
    return request.path.includes("/readme")
      ? answer({ message: "Not Found" }, 404)
      : answer({ sha: SHA });
  };

  expect(await fetchReadme("acme/widgets", SHA, transport)).toBeNull();
  expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
    `GET repos/acme/widgets/readme?ref=${SHA}`,
    `GET repos/acme/widgets/commits/${SHA}`,
  ]);
});

test("a 404 for a commit the login cannot read throws instead of meaning no README", async () => {
  const transport: GhTransport = async () => answer({ message: "Not Found" }, 404);

  await expect(fetchReadme("acme/widgets", SHA, transport)).rejects.toThrow("commits");
});

test("a rate limit confirming a README 404 throws RateLimited", async () => {
  const transport: GhTransport = async (request) =>
    request.path.includes("/readme")
      ? answer({ message: "Not Found" }, 404)
      : answer({ message: "API rate limit exceeded", type: "RATE_LIMITED" }, 403);

  await expect(fetchReadme("acme/widgets", SHA, transport)).rejects.toBeInstanceOf(RateLimited);
});

test("a README GitHub does not inline is kept with no text, from one request only", async () => {
  const requests: GhRequest[] = [];
  const transport: GhTransport = async (request) => {
    requests.push(request);
    return answer({
      path: "README.md",
      encoding: "none",
      content: "",
      html_url: `https://github.com/acme/widgets/blob/${SHA}/README.md`,
    });
  };

  expect(await fetchReadme("acme/widgets", SHA, transport)).toEqual({
    path: "README.md",
    text: null,
    htmlUrl: `https://github.com/acme/widgets/blob/${SHA}/README.md`,
  });
  expect(requests).toHaveLength(1);
});

test("an empty README keeps its empty text", async () => {
  const transport: GhTransport = async () =>
    answer({
      path: "README.md",
      encoding: "base64",
      content: "",
      html_url: `https://github.com/acme/widgets/blob/${SHA}/README.md`,
    });

  expect(await fetchReadme("acme/widgets", SHA, transport)).toEqual({
    path: "README.md",
    text: "",
    htmlUrl: `https://github.com/acme/widgets/blob/${SHA}/README.md`,
  });
});

test("any other README failure throws", async () => {
  const transport: GhTransport = async () => answer({ message: "Server Error" }, 500);

  await expect(fetchReadme("acme/widgets", SHA, transport)).rejects.toThrow("readme");
});

test("a rate-limited README read throws RateLimited unchanged", async () => {
  const transport: GhTransport = async () =>
    answer({ message: "API rate limit exceeded", type: "RATE_LIMITED" }, 403);

  await expect(fetchReadme("acme/widgets", SHA, transport)).rejects.toBeInstanceOf(RateLimited);
});

test("the default branch head probe is one conditional commits request, with no branch named", async () => {
  const requests: GhRequest[] = [];
  const transport: GhTransport = async (request) => {
    requests.push(request);
    return { ...answer([{ sha: SHA }]), headers: { etag: 'W/"head-1"' } };
  };

  expect(await probeDefaultBranchHead("acme/widgets", null, transport)).toEqual({
    status: "head",
    sha: SHA,
    etag: 'W/"head-1"',
  });
  expect(requests).toEqual([{ method: "GET", path: "repos/acme/widgets/commits?per_page=1", headers: undefined }]);

  const conditional: GhTransport = async (request) => {
    requests.push(request);
    return answer("", 304);
  };
  expect(await probeDefaultBranchHead("acme/widgets", 'W/"head-1"', conditional)).toEqual({
    status: "unchanged",
    etag: 'W/"head-1"',
  });
  expect(requests[1]?.headers).toEqual({ "If-None-Match": 'W/"head-1"' });
});

test("a 409 commits probe is empty, while a rate limit or failure throws", async () => {
  const empty: GhTransport = async () => answer({ message: "Git Repository is empty." }, 409);
  const limited: GhTransport = async () => answer({ message: "API rate limit exceeded", type: "RATE_LIMITED" }, 403);
  const failed: GhTransport = async () => answer({ message: "Server Error" }, 500);

  expect(await probeDefaultBranchHead("acme/widgets", null, empty)).toEqual({ status: "empty", etag: null });
  await expect(probeDefaultBranchHead("acme/widgets", null, limited)).rejects.toBeInstanceOf(RateLimited);
  await expect(probeDefaultBranchHead("acme/widgets", null, failed)).rejects.toThrow("commits?per_page=1");
});
