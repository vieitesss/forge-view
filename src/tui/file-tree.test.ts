import { expect, test } from "bun:test";

import { buildTree, treeRows, type TreeLeaf, type TreeNode } from "./file-tree.ts";

const rowPaths = (tree: readonly TreeNode<string>[], closed = new Set<string>()): string[] =>
  treeRows(tree, closed).map(({ node, depth }) => `${"  ".repeat(depth)}${node.path}`);

test("leaves nest under folders, lone folder chains merge into one row, and folders sort before files", () => {
  const leaves: TreeLeaf<string>[] = [
    { path: "src/github/app/client.ts", entry: "client" },
    { path: "src/github/app/auth.ts", entry: "auth" },
    { path: "src/index.ts", entry: "index" },
    { path: "assets/logo.png", entry: "logo" },
    { path: ".github/workflows/test.yml", entry: "test" },
  ];
  const tree = buildTree(leaves);
  const rows = treeRows(tree, new Set());

  expect(rows.map(({ node, depth }) => [(node.kind === "folder" ? node.label : node.name), depth])).toEqual([
    [".github/workflows", 0],
    ["test.yml", 1],
    ["assets", 0],
    ["logo.png", 1],
    ["src", 0],
    ["github/app", 1],
    ["auth.ts", 2],
    ["client.ts", 2],
    ["index.ts", 1],
  ]);
  expect(rows.find(({ node }) => node.kind === "file" && node.name === "auth.ts")?.node).toMatchObject({
    path: "src/github/app/auth.ts",
    entry: "auth",
  });
  expect(rows.find(({ node }) => node.kind === "folder" && node.label === "github/app")?.node).toMatchObject({
    path: "src/github/app",
  });
});

test("a set of folded folders leaves each folded row standing and its descendants out", () => {
  const tree = buildTree([
    { path: ".github/workflows/test.yml", entry: "test" },
    { path: "src/github/app/auth.ts", entry: "auth" },
    { path: "src/index.ts", entry: "index" },
  ]);
  expect(rowPaths(tree)).toEqual([
    ".github/workflows",
    "  .github/workflows/test.yml",
    "src",
    "  src/github/app",
    "    src/github/app/auth.ts",
    "  src/index.ts",
  ]);
  expect(rowPaths(tree, new Set([".github/workflows"]))).toEqual([
    ".github/workflows",
    "src",
    "  src/github/app",
    "    src/github/app/auth.ts",
    "  src/index.ts",
  ]);
  expect(rowPaths(tree, new Set(["src/github/app"]))).toEqual([
    ".github/workflows",
    "  .github/workflows/test.yml",
    "src",
    "  src/github/app",
    "  src/index.ts",
  ]);
  expect(rowPaths(tree, new Set(["src"]))).toEqual([
    ".github/workflows",
    "  .github/workflows/test.yml",
    "src",
  ]);
});

class CountedLeaf implements TreeLeaf<number> {
  static reads = 0;
  constructor(
    private readonly text: string,
    readonly entry: number,
  ) {}
  get path(): string {
    CountedLeaf.reads++;
    return this.text;
  }
}

test("100,000 paths build once without scanning siblings and give rows again and again", () => {
  // 20,000 files in one folder and 16 files in each of 5,000 sibling folders. Scanning the sibling
  // folders for each path would compare about 200M times here; reading each leaf once and asking
  // the built tree for rows is the work this counts.
  CountedLeaf.reads = 0;
  const leaves: CountedLeaf[] = [];
  const prefix = "s".repeat(64);
  for (let i = 0; i < 20_000; i++) leaves.push(new CountedLeaf(`big/f${i}.ts`, i));
  for (let i = 0; i < 5_000; i++)
    for (let j = 0; j < 16; j++)
      leaves.push(new CountedLeaf(`${prefix}${String(i).padStart(4, "0")}/f${j}.ts`, i * 16 + j));

  const tree = buildTree(leaves);
  expect(leaves).toHaveLength(100_000);
  expect(CountedLeaf.reads).toBe(100_000);
  expect(tree).toHaveLength(5_001);
  expect(treeRows(tree, new Set())).toHaveLength(105_001);
  const big = tree.find((node) => node.kind === "folder" && node.label === "big");
  expect(big?.kind === "folder" ? big.children.length : -1).toBe(20_000);

  const reads = CountedLeaf.reads;
  for (let i = 0; i < 5; i++) {
    const closed = new Set([`${prefix}${String(i).padStart(4, "0")}`]);
    expect(treeRows(tree, closed)).toHaveLength(105_001 - 16);
  }
  expect(CountedLeaf.reads).toBe(reads);
});
