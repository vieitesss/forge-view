import { expect, test } from "bun:test";
import { fetchCommitFiles } from "./commit.ts";
import { type GhTransport } from "./gh.ts";

const json = (data: unknown): { status: number; body: string; stderr: string; headers: Record<string, string> } => ({
  status: 200,
  body: JSON.stringify(data),
  stderr: "",
  headers: {},
});

const SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

test("a commit's files map to the changed-file shape the Diff reads", async () => {
  const calls: string[] = [];
  const transport: GhTransport = async (request) => {
    calls.push(request.path);
    return json({
      sha: SHA,
      parents: [{ sha: "parent-sha" }],
      files: [
        { filename: "src/a.ts", additions: 2, deletions: 1, patch: "@@ -1 +1 @@" },
        { filename: "assets/logo.png", additions: 0, deletions: 0 },
      ],
    });
  };

  const read = await fetchCommitFiles("acme/widgets", SHA, transport);

  expect(read.parent).toBe("parent-sha");
  expect(read.files).toEqual([
    { path: "src/a.ts", additions: 2, deletions: 1, patch: "@@ -1 +1 @@" },
    { path: "assets/logo.png", additions: 0, deletions: 0, patch: null },
  ]);
  expect(calls).toEqual([`repos/acme/widgets/commits/${SHA}?per_page=100&page=1`]);
});

test("a commit's files are read a page at a time until a short page", async () => {
  const calls: string[] = [];
  const page = (count: number, from: number): unknown[] =>
    Array.from({ length: count }, (_, index) => ({
      filename: `src/f${from + index}.ts`,
      additions: index + 1,
      deletions: 0,
      patch: null,
    }));
  const transport: GhTransport = async (request) => {
    calls.push(request.path);
    const number = Number(new URL(`https://x/${request.path}`).searchParams.get("page"));
    return json({
      sha: SHA,
      ...(number === 1 ? { parents: [{ sha: "parent-sha" }] } : {}),
      files: number === 1 ? page(100, 0) : page(1, 100),
    });
  };

  const read = await fetchCommitFiles("acme/widgets", SHA, transport);

  expect(read.parent).toBe("parent-sha");
  expect(read.files).toHaveLength(101);
  expect(read.files[0]).toEqual({ path: "src/f0.ts", additions: 1, deletions: 0, patch: null });
  expect(read.files[100]).toEqual({ path: "src/f100.ts", additions: 1, deletions: 0, patch: null });
  expect(calls).toEqual([
    `repos/acme/widgets/commits/${SHA}?per_page=100&page=1`,
    `repos/acme/widgets/commits/${SHA}?per_page=100&page=2`,
  ]);
});
