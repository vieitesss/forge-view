import { expect, test } from "bun:test";
import { type GhRequest, type GhResponse, type GhTransport, RateLimited } from "./gh.ts";
import { fetchCommitTree } from "./tree.ts";

const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

const answer = (body: unknown, status = 200): GhResponse => ({
  status,
  body: JSON.stringify(body),
  stderr: "",
  headers: {},
});

const entry = (path: string, mode: string, sha: string, size?: number): Record<string, unknown> =>
  size === undefined ? { path, mode, sha, type: "tree" } : { path, mode, sha, size, type: "blob" };

test("a commit's tree keeps every entry kind in GitHub's order, and one request reads it", async () => {
  const requests: GhRequest[] = [];
  const transport: GhTransport = async (request) => {
    requests.push(request);
    return answer({
      tree: [
        entry("src", "040000", "tree-sha"),
        entry("src/a.ts", "100644", "file-sha", 12),
        entry("run", "100755", "script-sha", 9),
        entry("link", "120000", "link-sha", 7),
        entry("sub", "160000", "commit-sha"),
      ],
      truncated: false,
    });
  };

  expect(await fetchCommitTree("acme/widgets", SHA, transport)).toEqual({
    entries: [
      { path: "src", kind: "folder", sha: null, size: null },
      { path: "src/a.ts", kind: "file", sha: "file-sha", size: 12 },
      { path: "run", kind: "file", sha: "script-sha", size: 9 },
      { path: "link", kind: "symlink", sha: "link-sha", size: 7 },
      { path: "sub", kind: "submodule", sha: null, size: null },
    ],
    truncated: false,
  });
  expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
    `GET repos/acme/widgets/git/trees/${SHA}?recursive=1`,
  ]);
});

test("GitHub's truncated flag is kept", async () => {
  const transport: GhTransport = async () => answer({ tree: [], truncated: true });

  expect((await fetchCommitTree("acme/widgets", SHA, transport)).truncated).toBe(true);
});

test("any tree failure throws", async () => {
  const transport: GhTransport = async () => answer({ message: "Server Error" }, 500);

  await expect(fetchCommitTree("acme/widgets", SHA, transport)).rejects.toThrow("trees");
});

test("a rate-limited tree read throws RateLimited unchanged", async () => {
  const transport: GhTransport = async () =>
    answer({ message: "API rate limit exceeded", type: "RATE_LIMITED" }, 403);

  await expect(fetchCommitTree("acme/widgets", SHA, transport)).rejects.toBeInstanceOf(RateLimited);
});
