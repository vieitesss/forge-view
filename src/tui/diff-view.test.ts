import { expect, test } from "bun:test";
import { createTestApp } from "tui";

import type { ChangedFile } from "../github/index.ts";
import { createDiffView, diffKey, drawDiff } from "./diff-view.ts";
import { FOCUS_BG } from "./item-list.ts";
import { TONE } from "./icons.ts";

/** The sketch's PR: a workflow file, a nested directory of two files, a second directory, a
 * binary file GitHub sends no patch for, and the lock file that starts folded. */
const FILES: ChangedFile[] = [
  {
    path: ".github/workflows/test.yml",
    additions: 3,
    deletions: 1,
    patch: ["@@ -1,3 +1,5 @@", " runner:", "   name: test", "+on:", "+  - push", "-  - pull_request", " jobs:"].join("\n"),
  },
  {
    path: "src/github/app/auth.ts",
    additions: 85,
    deletions: 12,
    patch: [
      "@@ -112,6 +118,11 @@ export class AppAuth {",
      "  async token(id: number) {",
      "    const cached = force ? undefined : this.cache.get(id);",
      "-    // see the installation access token docs",
      "-    const fresh = await this.fetchToken(id);",
      "+    let pending = this.inflight.get(id);",
      "+    if (!pending) {",
      "+      pending = this.fetchToken(id);",
      "+    }",
      "     this.cache.set(id, fresh);",
      "@@ -200,2 +210,3 @@ export class AppAuth {",
      "  ping() {",
      "+    return true;",
    ].join("\n"),
  },
  { path: "src/github/app/auth.test.ts", additions: 64, deletions: 0, patch: '@@ -0,0 +1,2 @@\n+describe("auth", () => {' },
  { path: "src/provisioner/client.ts", additions: 5, deletions: 1, patch: "@@ -78,2 +78,6 @@\n- const res = await fetch(url);\n+ const res = await fetch(url, init);" },
  { path: "assets/logo.png", additions: 0, deletions: 0, patch: null },
  { path: "pnpm-lock.yaml", additions: 431, deletions: 118, patch: "@@ -1,1 +1,1 @@\n-a\n+b" },
];

/** The whole Diff's counts, over the fixture above. */
const TOTAL = "+588 −132";

/** The first file's path: how the tests find the Diff pane's left edge and its first line. */
const FIRST = ".github/workflows/test.yml";

interface Screen {
  app: ReturnType<typeof createTestApp>;
  view: ReturnType<typeof createDiffView>;
  /** Presses keys in order, then draws what they did. */
  press: (...keys: string[]) => void;
  /** The whole screen, one string per row. */
  draw: () => string[];
  /** What the Diff pane shows, the tree cut away. */
  diff: () => string[];
  /** What the tree shows, the Diff pane cut away. */
  tree: () => string[];
  /** The diff line the band is on, as the owner sees it. */
  cursor: () => string;
  /** The tree row the band is on. */
  treeCursor: () => string;
}

const show = (options: { columns?: number; rows?: number; files?: ChangedFile[] } = {}): Screen => {
  const view = createDiffView(options.files ?? FILES);
  const app = createTestApp({
    columns: options.columns ?? 120,
    rows: options.rows ?? 40,
    view: (frame) => drawDiff(frame, frame.rect, view, frame.theme),
    keys: (key) => diffKey(view, key),
  });
  const draw = (): string[] => {
    app.settle();
    return app.screen();
  };
  // Where the panes' text starts, read off the first draw: the tree's right edge, and the diff's
  // inner left edge, which is the gap and the border after it. The first draw has the whole Diff
  // on screen, so both are there to read.
  const first = draw();
  const filesRow = first.find((line) => line.includes("Files")) ?? "";
  const treeEdge = filesRow.lastIndexOf("┃");
  const diffX = treeEdge + 3;
  /** The row a band sits on, cut at the band's own column: the line the cursor is on. */
  const band = (): string => {
    const lines = draw();
    for (let y = 0; y < lines.length; y++)
      for (let x = 0; x < (lines[y]?.length ?? 0); x++)
        if (app.cell(x, y).bg === FOCUS_BG) return (lines[y] ?? "").slice(x);
    return "";
  };
  return {
    app,
    view,
    press: (...keys: string[]) => {
      for (const key of keys) app.press(key);
      app.settle();
    },
    draw,
    diff: () => draw().map((line) => line.slice(diffX)),
    tree: () => draw().map((line) => line.slice(0, treeEdge)),
    cursor: band,
    treeCursor: band,
  };
};

/** Where the first row holding `text` is, or -1 when nothing holds it. */
const at = (lines: string[], text: string): number => lines.findIndex((line) => line.includes(text));

test("the tree puts every file under its folders, folds a lone folder chain into one row, and sorts folders first", () => {
  const tree = show().tree();
  const columnOf = (text: string): number => (tree.find((line) => line.includes(text)) ?? "").indexOf(text);

  expect(tree.join("\n")).toContain("Files");
  // `.github/workflows/`, then the file under it; `src/` splits at `github/app/`; folders before files.
  expect(columnOf("test.yml") - columnOf(".github/workflows/")).toBe(2);
  expect(columnOf("github/app/") - columnOf("src/")).toBe(2);
  expect(columnOf("auth.ts") - columnOf("github/app/")).toBe(2);
  expect(columnOf("provisioner/") - columnOf("src/")).toBe(2);
  // Folders before files, each by name: `.github`, `assets`, `src`, then `pnpm-lock.yaml`.
  expect(at(tree, ".github/workflows")).toBeLessThan(at(tree, "assets/"));
  expect(at(tree, "assets/")).toBeLessThan(at(tree, "src/"));
  expect(at(tree, "client.ts")).toBeLessThan(at(tree, "pnpm-lock.yaml"));
  // Each file's own counts sit on its row, inside the tree's right edge; a folder carries none.
  expect(tree[at(tree, "auth.ts")]).toContain("+85 −12");
  expect(tree[at(tree, "auth.ts")]?.trimEnd()).toEndWith("−12");
  expect(tree[at(tree, "src/")]).not.toContain("+");
});

test("the tree's header carries the whole Diff's counts", () => {
  const tree = show().tree();

  expect(tree[at(tree, "Files")]).toContain(TOTAL);
});

test("the diff starts with the first file's header, then its hunk header, then its numbered lines", () => {
  const diff = show().diff();
  const rows = [FIRST, "@@ -1,3 +1,5 @@", " runner:", "+on:", "-  - pull_request"];
  const first = at(diff, FIRST);

  expect(rows.map((text) => at(diff, text) - first)).toEqual([0, 1, 2, 4, 6]);
  // A line's two numbers are the old file's and the new one's: an addition has only the second,
  // a removal only the first.
  expect(diff[at(diff, "   name: test")]?.slice(0, 9)).toBe("   2   2 ");
  expect(diff[at(diff, "+on:")]?.slice(0, 9)).toBe("       3 ");
  expect(diff[at(diff, "-  - pull_request")]?.slice(0, 9)).toBe("   3     ");
  expect(diff[at(diff, " jobs:")]?.slice(0, 9)).toBe("   4   5 ");
});

test("added lines are drawn in the added colour and removed ones in the removed colour", () => {
  const screen = show();
  const added = screen.app.find("+on:")!;
  const removed = screen.app.find("-  - pull_request")!;

  expect(screen.app.cell(added.x, added.y).fg).toBe(TONE.ok);
  expect(screen.app.cell(removed.x, removed.y).fg).toBe(TONE.bad);
});

test("tab moves the band from the tree to the diff", () => {
  const screen = show();

  expect(screen.treeCursor()).toContain(".github/workflows");

  screen.press("tab");
  expect(screen.view.focus).toBe("diff");
  expect(screen.cursor()).toContain(FIRST);
  // A file's header line is what `space` folds, so the band must reach the diff's first line.
  expect(screen.cursor()).toStartWith(`▽ ${FIRST}`);
});

test("t hides the tree and gives the diff the whole screen", () => {
  const screen = show();
  const before = screen.app.find(FIRST)!.x;

  screen.press("t");
  expect(screen.view.treeShown).toBe(false);
  expect(screen.app.find("Files")).toBeNull();
  expect(screen.app.find(FIRST)!.x).toBeLessThan(before);
  // The keys were in the tree, which is gone: they fall to the diff.
  expect(screen.view.focus).toBe("diff");
  expect(screen.cursor()).toContain(FIRST);
});

test("enter on a file in the tree unfolds it in the diff and puts the keys there", () => {
  const screen = show();
  // `.github/workflows`, `test.yml`, `assets`, `logo.png`, `src`, then `github/app`.
  for (let i = 0; i < 5; i++) screen.press("j");
  expect(screen.treeCursor()).toContain("github/app");

  screen.press("j", "enter");
  expect(screen.view.focus).toBe("diff");
  expect(screen.cursor()).toContain("src/github/app/auth.test.ts");
});

test("h folds a folder in the tree, and space folds the file under the cursor in the diff", () => {
  const screen = show();
  expect(screen.tree().join("\n")).toContain("test.yml");

  screen.press("h");
  expect(screen.tree().join("\n")).not.toContain("test.yml");
  screen.press("l");
  expect(screen.tree().join("\n")).toContain("test.yml");

  // The lock file over 400 changed lines starts folded; `space` opens it under the cursor.
  screen.press("tab", "G");
  expect(screen.cursor()).toContain("pnpm-lock.yaml");
  expect(screen.view.folded.has("pnpm-lock.yaml")).toBe(true);
  screen.press("space");
  expect(screen.diff().join("\n")).toContain("-a");
  screen.press("space");
  expect(screen.diff().join("\n")).not.toContain("-a");
});

test("] and [ step from file to file, and } and { from hunk to hunk", () => {
  const screen = show();
  screen.press("tab");

  screen.press("]");
  expect(screen.cursor()).toContain("src/github/app/auth.ts");
  screen.press("]");
  expect(screen.cursor()).toContain("src/github/app/auth.test.ts");
  screen.press("[");
  expect(screen.cursor()).toContain("src/github/app/auth.ts");

  screen.press("}");
  expect(screen.cursor()).toContain("@@ -112,6 +118,11 @@");
  screen.press("}");
  expect(screen.cursor()).toContain("@@ -200,2 +210,3 @@");
  screen.press("{");
  expect(screen.cursor()).toContain("@@ -112,6 +118,11 @@");
});

test("] and [ step from file to file with the tree focused too, and take its cursor along", () => {
  const screen = show();
  expect(screen.treeCursor()).toContain(".github/workflows");

  screen.press("]");
  expect(screen.treeCursor()).toContain("auth.ts");
  expect(screen.treeCursor()).not.toContain("auth.test.ts");
  screen.press("]");
  expect(screen.treeCursor()).toContain("auth.test.ts");
  screen.press("[");
  expect(screen.treeCursor()).toContain("auth.ts");
  expect(screen.treeCursor()).not.toContain("auth.test.ts");

  // The diff's cursor went with the tree's: the band lands on that file's header.
  screen.press("tab");
  expect(screen.cursor()).toContain("src/github/app/auth.ts");
});

test("} and { step from hunk to hunk with the tree focused too", () => {
  const screen = show();

  screen.press("}", "}", "tab");
  expect(screen.cursor()).toContain("@@ -112,6 +118,11 @@");

  // Back in the tree, one hunk up: the keys still move the diff's cursor.
  screen.press("tab", "tab", "{", "tab");
  expect(screen.cursor()).toContain("@@ -1,3 +1,5 @@");
});

test("an open folder and an open file header lead with the open marker, a folded one with the other", () => {
  const screen = show();
  expect(screen.tree()[at(screen.tree(), ".github/workflows/")]).toContain("▽ .github/workflows/");
  expect(screen.diff()[at(screen.diff(), "src/provisioner/client.ts")]).toContain("▽ src/provisioner/client.ts");
  // The lock file over 400 changed lines starts folded, so its header says so.
  expect(screen.diff()[at(screen.diff(), "pnpm-lock.yaml")]).toContain("▷ pnpm-lock.yaml");

  // `h` folds the folder in the tree, `l` opens it again.
  screen.press("h");
  expect(screen.tree().join("\n")).toContain("▷ .github/workflows/");
  screen.press("l");
  expect(screen.tree().join("\n")).toContain("▽ .github/workflows/");

  // `space` folds the file's patch in the diff, and its header flips with it.
  screen.press("tab", "G", "space");
  expect(screen.diff()[at(screen.diff(), "pnpm-lock.yaml")]).toContain("▽ pnpm-lock.yaml");
});

test("a file GitHub sent no patch for says so in one line", () => {
  const diff = show().diff();

  expect(diff[at(diff, "assets/logo.png") + 1]).toContain("No diff shown");
  expect(diff[at(diff, "assets/logo.png") + 2]).toContain("pnpm-lock.yaml");
});

test("a file over 400 changed lines starts folded, and a smaller one starts open", () => {
  const diff = show().diff();
  const folded = at(diff, "pnpm-lock.yaml");

  // Folded: its header and its counts, and nothing of its patch under it.
  expect(diff[folded]).toContain("+431 −118");
  expect(diff.slice(folded + 1).join("\n")).not.toContain("+b");
  // Open: the smaller file's hunk header comes right after its header.
  expect(diff[at(diff, "src/provisioner/client.ts") + 1]).toContain("@@ -78,2 +78,6 @@");
});

test("j, k, d, u, gg and G move the diff's cursor, and the draw keeps it on screen", () => {
  // A screen too short for the whole diff, so moving far has to scroll.
  const screen = show({ rows: 12 });
  screen.press("tab");

  screen.press("j", "j");
  expect(screen.view.diff.cursor).toBe(2);
  screen.press("k");
  expect(screen.view.diff.cursor).toBe(1);
  screen.press("d");
  expect(screen.view.diff.cursor).toBeGreaterThan(1);
  // Half a page up, back where it was, and the draw kept that line on screen throughout.
  screen.press("u");
  expect(screen.view.diff.cursor).toBe(1);
  expect(screen.cursor()).toContain("@@ -1,3 +1,5 @@");

  screen.press("G");
  expect(screen.cursor()).toContain("pnpm-lock.yaml");
  screen.press("g", "g");
  expect(screen.cursor()).toContain(FIRST);
  // One `g` moves nothing: the second is what goes to the top.
  screen.press("G", "g");
  expect(screen.cursor()).toContain("pnpm-lock.yaml");
});
