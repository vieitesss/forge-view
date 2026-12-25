import { expect, test } from "bun:test";
import { widthOf, type Key, type KeyName } from "tui";

import { buildTree, treeKey, treeRows, truncateMiddle, type TreeLeaf, type TreeNode } from "./file-tree.ts";

const key = (text: string, name: KeyName = "char"): Key => ({
  name,
  text,
  base: text,
  event: "press",
  ctrl: false,
  alt: false,
  shift: false,
  alone: true,
});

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

test("the tree's keys move, fold and unfold folders, climb through h, and hand a file's keys to the caller", () => {
  const tree = buildTree([
    { path: "src/github/app/auth.ts", entry: "auth" },
    { path: "src/index.ts", entry: "index" },
    { path: "README.md", entry: "readme" },
  ]);
  const closed = new Set<string>();
  const scroll = { cursor: 0, top: 0, page: 4 };
  const opened: string[] = [];
  const folded: string[] = [];
  const press = (text: string, name: KeyName = "char"): boolean =>
    treeKey(treeRows(tree, closed), scroll, closed, key(text, name), {
      fold: (node) => folded.push(node.path),
      open: (node) => opened.push(node.path),
    });

  expect(press("", "enter")).toBe(true);
  expect(closed.size).toBe(0);
  expect(press(" ")).toBe(true);
  expect([...closed]).toEqual(["src"]);
  expect(press("h")).toBe(true);
  expect(scroll.cursor).toBe(0);
  expect(press("l")).toBe(true);
  expect(closed.size).toBe(0);
  expect(press("j")).toBe(true);
  expect(scroll.cursor).toBe(1);
  expect(press(" ")).toBe(true);
  expect([...closed]).toEqual(["src/github/app"]);
  expect(press("h")).toBe(true);
  expect(scroll.cursor).toBe(0);
  expect(press("j")).toBe(true);
  expect(press("l")).toBe(true);
  expect(closed.size).toBe(0);
  expect(press("j")).toBe(true);
  expect(scroll.cursor).toBe(2);
  expect(press("", "enter")).toBe(true);
  expect(press(" ")).toBe(true);
  expect(opened).toEqual(["src/github/app/auth.ts"]);
  expect(folded).toEqual(["src/github/app/auth.ts"]);
  expect(press("G")).toBe(true);
  expect(scroll.cursor).toBe(4);
  expect(press("k")).toBe(true);
  expect(scroll.cursor).toBe(3);
  expect(press("", "enter")).toBe(true);
  expect(opened).toEqual(["src/github/app/auth.ts", "src/index.ts"]);
  expect(press("x")).toBe(false);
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

test("a name whose extension cannot be kept is cut whole, so its start is never also its tail", () => {
  // The audit's two: a long extension, and a name that is dots all the way down. `extensionAt` takes
  // the first dot, so both have a stem far shorter than the room; cut from that stem alone, the row
  // showed its own start twice and dropped the end of the name (`file…file`, `a…a`).
  for (const name of ["file.verylongextensionname", "a.b.c.d.e.f.g.h"])
    for (const columns of [4, 9, 14]) {
      const cut = truncateMiddle(name, columns);
      expect(widthOf(cut)).toBeLessThanOrEqual(columns);
      const [head, tail, third] = cut.split("…");
      // One mark, a start and an end, and nothing after them.
      expect(third).toBeUndefined();
      // The start is the name's own first characters, and the end comes from the name after it: the
      // two never meet, so no character of the name is drawn on the row twice.
      expect(name.startsWith(head!)).toBe(true);
      expect(name.slice(head!.length)).toContain(tail!);
      expect(tail).not.toBe("");
    }
  // At 9 columns the long extension gives way and the dotted name keeps its two ends.
  expect(truncateMiddle("file.verylongextensionname", 9)).toBe("file…name");
  expect(truncateMiddle("a.b.c.d.e.f.g.h", 9)).toBe("a.b.….g.h");
});
