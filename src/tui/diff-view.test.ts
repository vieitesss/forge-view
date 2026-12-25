import { expect, test } from "bun:test";
import { createTestApp, defaultTheme, widthOf, type Color } from "tui";

import type { ChangedFile } from "../github/index.ts";
import { EPOCH } from "../fake-clock.ts";
import { whenHighlighted } from "../highlight.ts";
import { bordersOf } from "./borders-testing.ts";
import { DIFF_HINTS, DIFF_SECTIONS, DIFF_TREE_SETTING, DIFF_TREE_WIDTH_SETTING, DIFF_VIEW_SETTING, DIFF_WRAP_SETTING, builtLineLists, createDiffView, diffKey, diffTop, drawDiff, drawDiffPanes, measuredBreaks, measuredHeights, revealLine, treeColumnsFor } from "./diff-view.ts";
import { truncateMiddle } from "./file-tree.ts";
import { FRAME_LINES, tokenisedLines } from "../diff-ink.ts";
import { NF } from "./icons.ts";
import { DARK, LIGHT, palette, usePalette } from "./palette.ts";
import type { PaneIntent } from "./screen.ts";
import { settingsOf } from "./settings-testing.ts";
import type { TabTitle } from "./chrome.ts";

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

/** The line the sideways scroll and the wrap both work on: a URL with no space to break at. */
const LONG_LINE = " const avatarUrl = `https://docs.example.com/en/rest/apps/apps#create-a-token`;";

/** One file whose lines run past any pane, so `h`/`l` and `w` both have work to do. */
const LONG: ChangedFile[] = [
  {
    path: "src/long.ts",
    additions: 3,
    deletions: 1,
    patch: [
      "@@ -1,3 +1,5 @@",
      " const short = 1;",
      "- const before = `https://example.com/en/rest/apps/apps#create-a-token-one`;",
      "+ const after = `https://example.com/en/rest/apps/apps#create-a-token-two`;",
      `+${LONG_LINE}`,
      " export default 0;",
    ].join("\n"),
  },
];

/** The PR the Diff's links point into: a repository, and the commit its head is at. */
const REPO = "acme/app";
const HEAD = "0d3f1c2";

/** Columns one `h` or `l` moves the code sideways, as the sketch's step takes them. */
const STEP = 8;

/** The first file's path: how the tests find the Diff pane's left edge and its first line. */
const FIRST = ".github/workflows/test.yml";

/** Split's divider between the old line and the new one. */
const DIVIDER = "│";

/** The choices a test opens the Diff with, by a short name for the setting each is kept under. */
type Remembered = { view?: string; tree?: string; wrap?: string; width?: string };

const settingsFrom = (remembered: Remembered): Record<string, string> =>
  Object.fromEntries(
    [
      [DIFF_VIEW_SETTING, remembered.view],
      [DIFF_TREE_SETTING, remembered.tree],
      [DIFF_WRAP_SETTING, remembered.wrap],
      [DIFF_TREE_WIDTH_SETTING, remembered.width],
    ].filter((each): each is [string, string] => each[1] !== undefined),
  );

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
  /** The tree row the faint mark is on: where the patch's cursor is, while the patch has the keys. */
  treeMark: () => string;
  /** The screen row the band starts on. */
  bandRow: () => number;
  /** What `o` and `y` told the mount to do, in order. */
  links: PaneIntent[];
}

const show = (
  options: {
    columns?: number;
    rows?: number;
    files?: ChangedFile[];
    /** The choices the run before left in the store. */
    remembered?: Remembered;
    /** Where a choice made now goes. */
    remember?: (key: string, value: string) => void;
    /** The Diff's own rect, when a test needs the diff area's width to be exact. */
    area?: number;
    /** The PR the Diff links into: `o` and `y` name the cursor's line there. */
    repo?: string;
    commit?: string;
    /** The first file's path on this fixture: how the tests find the diff pane's left edge. */
    first?: string;
    /** The title the page puts on the code pane: the Diff builds none of its own. */
    title?: TabTitle;
  } = {},
): Screen => {
  const links: PaneIntent[] = [];
  const view = createDiffView({ kind: "all" }, options.files ?? FILES, {
    settings: settingsOf(settingsFrom(options.remembered ?? {}), options.remember),
    repo: options.repo,
    commit: options.commit,
  });
  const app = createTestApp({
    columns: options.columns ?? 120,
    rows: options.rows ?? 40,
    view: (frame) =>
      drawDiff(
        frame,
        options.area === undefined ? frame.rect : { ...frame.rect, columns: options.area },
        view,
        frame.theme,
        EPOCH,
        options.title ?? { number: "3", words: "Diff" },
      ),
    keys: (key) => {
      const answer = diffKey(view, key);
      if (typeof answer === "object") links.push(answer);
      return answer !== false;
    },
  });
  const draw = (): string[] => {
    app.settle();
    return app.screen();
  };
  // Where the panes' text starts, read off the first draw: the tree's right edge, read off the box
  // titled `Files`, and the diff's inner left edge, which is where its first file header's fold
  // marker sits. The first draw has the whole Diff on screen, so both are there to read.
  const first = draw();
  const treeEdge = boxEdgeOf(first);
  const diffX = (first.find((line) => line.includes(options.first ?? FIRST)) ?? "").indexOf("▾");
  /** The screen row the band starts on: the line the cursor's pane has under the keys. */
  const bandRow = (): number => {
    const lines = draw();
    for (let y = 0; y < lines.length; y++)
      for (let x = 0; x < (lines[y]?.length ?? 0); x++) if (app.cell(x, y).bg === palette().focusBg) return y;
    return 0;
  };

  /** The tree's row that wears `bg`, the tree cut away from the rest of the screen: the row a cursor
   * or the faint mark sits on, and "" when no row of the tree wears it. */
  const treeRowOf = (bg: Color): string => {
    const lines = draw();
    for (let y = 0; y < lines.length; y++)
      for (let x = 0; x < Math.min(treeEdge, lines[y]?.length ?? 0); x++) if (app.cell(x, y).bg === bg) return lines[y]!.slice(0, treeEdge);
    return "";
  };

  /** The row a band sits on, cut at the band's own column: the line the cursor is on. */
  const band = (): string => {
    const y = bandRow();
    const line = draw()[y] ?? "";
    for (let x = 0; x < line.length; x++) if (app.cell(x, y).bg === palette().focusBg) return line.slice(x);
    return "";
  };
  return {
    app,
    view,
    links,
    press: (...keys: string[]) => {
      for (const key of keys) app.press(key);
      app.settle();
    },
    draw,
    diff: () => draw().map((line) => line.slice(diffX).replace(/[│┃]$/, "")),
    tree: () => draw().map((line) => line.slice(0, treeEdge)),
    cursor: band,
    treeCursor: () => treeRowOf(palette().focusBg),
    treeMark: () => treeRowOf(palette().markBg),
    bandRow,
  };
};

/** Where the first row holding `text` is, or -1 when nothing holds it. */
const at = (lines: string[], text: string): number => lines.findIndex((line) => line.includes(text));

/** The first box's right edge, as its top border's corner: the tree's, on the row titled `Files`. */
const boxEdgeOf = (lines: string[]): number => {
  const row = lines.find((line) => line.includes("Files")) ?? "";
  const corner = [...row].findIndex((cell) => cell === "┓" || cell === "┐");
  return corner < 0 ? 0 : corner + 1;
};

/** The tree's columns as the last draw made them, read off the box's own top border. */
const widthOfTree = (screen: Screen): number => boxEdgeOf(screen.draw());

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
  expect(tree[at(tree, "auth.ts")]?.slice(0, -1).trimEnd()).toEndWith("−12");
  expect(tree[at(tree, "src/")]).not.toContain("+");
});

test("the tree's border carries its name and the row under it the whole Diff's counts", () => {
  const tree = show().tree();

  expect(tree[at(tree, "Files")]).toContain("Files");
  expect(tree[at(tree, "Files") + 1]).toContain(TOTAL);
});

/** The audit's PR: two test files whose names share their first four columns, as deep in the tree
 * as the ones that read alike there, with the folders that keep them below three levels. */
const TWINS: ChangedFile[] = [
  { path: "packages/e2e/group-recreate-same-name.test.ts", additions: 111, deletions: 0, patch: "@@ -0,0 +1,1 @@\n+const group = 1;" },
  { path: "packages/operator/__tests__/uid-aware-work-items.test.ts", additions: 114, deletions: 0, patch: "@@ -0,0 +1,1 @@\n+const aware = 1;" },
  { path: "packages/operator/__tests__/uid-store-ctl.test.ts", additions: 150, deletions: 0, patch: "@@ -0,0 +1,1 @@\n+const store = 1;" },
  { path: "packages/operator/src/ctl.ts", additions: 48, deletions: 4, patch: "@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;" },
];

test("a narrow tree cuts each name in the middle, so two files that share their start still differ", () => {
  const narrow = show({ columns: 80, files: TWINS }).tree();
  const rows = narrow.filter((line) => line.includes("+114") || line.includes("+150"));

  expect(rows).toHaveLength(2);
  // Each row keeps its own counts, and its name keeps its start and the mark of what was cut.
  expect(rows[0]).toContain("+114 −0");
  expect(rows[1]).toContain("+150 −0");
  for (const row of rows) {
    // A cut name still starts with its own first characters, and marks where its middle went.
    expect(row.trim().replace(/^┃\s*/, "")).not.toStartWith("…");
    expect(row).toContain("…");
  }
  // The words the two names do not share survive the cut, so the rows no longer read alike: each row
  // keeps the end of its own name, the `ms` of `items` and the `tl` of `ctl`. The two cells a file
  // keeps past the fold marker leave a deep row only five cells of name here.
  expect(rows[0]).toContain("ui…ms");
  expect(rows[1]).toContain("ui…tl");
  expect(rows[0]).not.toBe(rows[1]);

  // With the room for it, the tail keeps the extension too.
  const wide = show({ columns: 120, files: TWINS }).tree();
  expect(wide.find((line) => line.includes("+114"))).toContain(".test.ts");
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

/** One folder holding a name longer than a narrow tree keeps and two that fit whole, so a cut row
 * sits beside its uncut siblings. */
const MIXED: ChangedFile[] = [
  { path: "src/processItem.slot.ts", additions: 12, deletions: 0, patch: "@@ -0,0 +1,1 @@\n+const slot = 1;" },
  { path: "src/app.ts", additions: 8, deletions: 0, patch: "@@ -0,0 +1,1 @@\n+const app = 1;" },
  { path: "src/ctl.ts", additions: 48, deletions: 4, patch: "@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;" },
];

test("a cut file name keeps its two cells past the fold marker, so it starts in its siblings' column", () => {
  const tree = show({ columns: 80, files: MIXED }).tree();
  const columnOf = (text: string): number => (tree.find((line) => line.includes(text)) ?? "").indexOf(text);

  // The long name is cut; the other two are whole.
  expect(tree.join("\n")).toContain("…");
  expect(columnOf("app.ts")).toBeGreaterThan(0);
  expect(columnOf("ctl.ts")).toBeGreaterThan(0);
  // All three start in one column: two cells past the folder's own label, where the depth says they
  // start, and never on the column a subfolder's fold marker sits in.
  expect(columnOf("proc")).toBe(columnOf("app.ts"));
  expect(columnOf("proc")).toBe(columnOf("ctl.ts"));
  expect(columnOf("proc") - columnOf("src/")).toBe(2);
});

test("the diff starts with the first file's header, then its hunk header, then its numbered lines", () => {
  const diff = show().diff();
  const rows = [FIRST, "@@ -1,3 +1,5 @@", " runner:", "+on:", "-  - pull_request"];
  const first = at(diff, FIRST);

  expect(rows.map((text) => at(diff, text) - first)).toEqual([0, 1, 2, 4, 6]);
  // A line's two numbers are the old file's and the new one's: an addition has only the second,
  // a removal only the first.
  expect(diff[at(diff, "   name: test")]?.slice(0, 10)).toBe("   2    2 ");
  expect(diff[at(diff, "+on:")]?.slice(0, 10)).toBe("        3 ");
  expect(diff[at(diff, "-  - pull_request")]?.slice(0, 10)).toBe("   3      ");
  expect(diff[at(diff, " jobs:")]?.slice(0, 10)).toBe("   4    5 ");
});

test("an added line is drawn on the added band, its sign in plain ink", () => {
  const screen = show();
  const added = screen.app.find("+on:")!;

  // The line's band is the side's, and the sign in front of the line is the pane's own ink, as
  // GitHub draws it: the side's colour is the band behind the line, not the character on it.
  expect(screen.app.cell(added.x, added.y).fg).toBe("default");
  expect(screen.app.cell(added.x, added.y).bg).toBe(LIGHT.addBg);
});

test("a removed line is drawn on the removed band, its sign in plain ink", () => {
  const screen = show();
  const removed = screen.app.find("-  - pull_request")!;

  expect(screen.app.cell(removed.x, removed.y).fg).toBe("default");
  expect(screen.app.cell(removed.x, removed.y).bg).toBe(LIGHT.delBg);
});

test("the panes are square boxes, the tree titled Files, the keys' border heavy and in the accent tone", () => {
  const screen = show();
  const lines = screen.draw();
  const filesY = at(lines, "Files");
  const row = lines[filesY]!;
  const edge = boxEdgeOf(lines);
  // Square corners, the name on the top border, and no rounded corner anywhere.
  expect(row).toContain("Files");
  expect(row).toContain("┏");
  expect(lines.slice(filesY, filesY + 2).join("\n")).not.toContain("╭");
  // The tree has the keys: its border is heavy, undimmed, and its title is the accent tone.
  expect(row[0]).toBe("┏");
  expect(screen.app.cell(0, filesY).dim).toBe(false);
  const titleX = row.indexOf("Files");
  expect(screen.app.cell(titleX, filesY).fg).toBe(defaultTheme.primary.fg ?? "default");
  // The patch is boxed too, with the tab's title the page gave it, and single while the tree has the
  // keys.
  const patchX = edge + 1;
  expect(row[patchX]).toBe("┌");
  expect(screen.app.cell(patchX, filesY).dim).toBe(true);

  screen.press("tab");
  const after = screen.draw();
  const afterRow = after[at(after, "Files")]!;
  // The keys went to the patch: the tree goes single and muted, the patch heavy and undimmed.
  expect(afterRow[0]).toBe("┌");
  expect(screen.app.cell(0, at(after, "Files")).dim).toBe(true);
  expect(screen.app.cell(afterRow.indexOf("Files"), at(after, "Files")).dim).toBe(true);
  expect(afterRow[patchX]).toBe("┏");
  expect(screen.app.cell(patchX, at(after, "Files")).dim).toBe(false);
});

test("the code pane is titled with the tab the page names, and the tree keeps its own name", () => {
  // The Diff builds no title of its own: the page that owns the tab hands it over.
  const titled = show({ title: { number: "3", words: "Diff · 2" } }).draw();
  const filesY = at(titled, "Files");
  expect(titled[filesY]).toContain("Files");
  expect(titled[filesY]).toContain("3 Diff · 2");
  // Each name is inside its own box: the tree's left of the edge, the code pane's right of it.
  const edge = boxEdgeOf(titled);
  expect(titled[filesY]!.indexOf("Files")).toBeLessThan(edge);
  expect(titled[filesY]!.indexOf("3 Diff · 2")).toBeGreaterThan(edge);

  // With the tree hidden the code pane keeps the title: hiding the tree hides no tab's number.
  const hidden = show({ title: { number: "3", words: "Diff · 2" } });
  hidden.press("F");
  const lines = hidden.draw();
  expect(lines[0]).toContain("3 Diff · 2");
  expect(lines[0]).not.toContain("Files");
});

test("the panes draw the same look in the light and the dark palette", () => {
  const look = (which: typeof LIGHT): string => {
    usePalette(which);
    try {
      const screen = show();
      const lines = screen.draw();
      const y = at(lines, "Files");
      const row = lines[y]!;
      return `${row[0]}${row[boxEdgeOf(lines) - 1]}${String(screen.app.cell(row.indexOf("Files"), y).dim)}`;
    } finally {
      usePalette(LIGHT);
    }
  };
  expect(look(DARK)).toBe(look(LIGHT));
});

/** `count` changed files, each a couple of context lines: enough rows in the tree, and enough lines
 * in the code pane, that both have to scroll. */
const changed = (path: string, patch: string | null): ChangedFile => ({ path, additions: 1, deletions: 1, patch });

const context = (count: number): string =>
  `@@ -1,${count} +1,${count} @@\n${Array.from({ length: count }, (_, i) => ` line ${i + 1}`).join("\n")}`;

const scrollableFiles = (count: number): ChangedFile[] =>
  Array.from({ length: count }, (_, i) => changed(`src/app/file${i}.ts`, context(2)));

test("the Diff's panes say in their own borders what their scroll leaves out", () => {
  // The Diff's two panes, at both widths the page draws it at. A pane marks a side only once it has
  // scrolled that way, and the marks are on its own box, beside the title it carries.
  for (const columns of [120, 200]) {
    const where = `${columns} columns`;
    const screen = show({ columns, rows: 24, files: scrollableFiles(40), title: { number: "3", words: "Diff" } });

    // The Diff's tree, where the keys open, over more files than its pane holds.
    const files = bordersOf(screen.draw(), "Files");
    expect(files.top, where).not.toContain("↑");
    expect(files.bottom, where).toMatch(/↓ \d+ more lines/);
    screen.press("G");
    const lastFile = bordersOf(screen.draw(), "Files");
    expect(lastFile.top, where).toMatch(/↑ \d+ more lines/);
    expect(lastFile.bottom, where).not.toContain("↓");

    // The code pane beside it, keeping the tab's title in the border it marks.
    screen.press("tab");
    const code = bordersOf(screen.draw(), "3 Diff");
    expect(code.top, where).toContain("3 Diff");
    expect(code.top, where).not.toContain("↑");
    expect(code.bottom, where).toMatch(/↓ \d+ more lines/);
    screen.press("G");
    const end = bordersOf(screen.draw(), "3 Diff");
    expect(end.top, where).toContain("3 Diff");
    expect(end.top, where).toMatch(/↑ \d+ more lines/);
    expect(end.bottom, where).not.toContain("↓");

    // With the tree hidden the code pane takes the page and says the same in its own borders.
    screen.press("F");
    const alone = bordersOf(screen.draw(), "3 Diff");
    expect(alone.top, where).toContain("3 Diff");
    expect(alone.top, where).toMatch(/↑ \d+ more lines/);
    expect(alone.bottom, where).not.toContain("↓");
  }
});

test("a tree scrolled past its top keeps its whole `4 Files` title beside the more-lines mark", () => {
  // At this width the mark centred on the tree's top border would start over the title's last cell
  // when the border measures the title as bare `Files` instead of the `4 Files` it draws.
  const screen = show({ columns: 112, rows: 24, files: scrollableFiles(40) });
  screen.press("G");
  const { top } = bordersOf(screen.tree(), "4 Files");
  expect(top).toContain("4 Files");
  expect(top).toMatch(/↑ \d+ more lines/);
});

test("a Diff whose panes hold everything says no mark on any border", () => {
  // Both panes fit their content at both widths: no mark, on either, at either side.
  for (const columns of [120, 200]) {
    const where = `${columns} columns`;
    const screen = show({ columns, rows: 24, files: [changed("src/tiny.ts", context(2))] });

    expect(screen.draw().join("\n"), where).not.toContain("more lines");
  }
});

test("tab moves the band from the tree to the diff", () => {
  const screen = show();

  expect(screen.treeCursor()).toContain(".github/workflows");

  screen.press("tab");
  expect(screen.view.focus).toBe("diff");
  expect(screen.cursor()).toContain(FIRST);
  // A file's header line is what `space` folds, so the band must reach the diff's first line.
  expect(screen.cursor()).toStartWith(`▾ ${FIRST}`);
});

/** One folder holding two files of a single line each, so one `j` in the patch walks the tree's mark
 * from one file to the next. */
const NEARBY: ChangedFile[] = [
  { path: "src/a.ts", additions: 1, deletions: 0, patch: "@@ -0,0 +1,1 @@\n+a" },
  { path: "src/b.ts", additions: 1, deletions: 0, patch: "@@ -0,0 +1,1 @@\n+b" },
];

/** Thirty one-line files in one folder, so the tree is taller than a short pane. */
const MANY: ChangedFile[] = Array.from({ length: 30 }, (_unused, at) => ({
  path: `src/file${String(at).padStart(2, "0")}.ts`,
  additions: 1,
  deletions: 0,
  patch: "@@ -0,0 +1,1 @@\n+x",
}));

test("the tree marks the file the patch's cursor is in, faintly while the patch has the keys", () => {
  const screen = show({ files: NEARBY });
  // The tree has the keys on opening: its band is on its own cursor, and nothing is faint.
  expect(screen.treeCursor()).toContain("src/");
  expect(screen.treeMark()).toBe("");

  screen.press("tab");
  // The keys went to the patch: the same row stays marked, in the fainter tone the band is not.
  expect(screen.cursor()).toContain("src/a.ts");
  expect(screen.treeMark()).toContain("a.ts");
  expect(screen.treeCursor()).toBe("");

  // `j` walks the patch's own rows: the hunk header and its line are both inside `a.ts`, so the
  // mark stays on that file's row.
  screen.press("j", "j");
  expect(screen.treeMark()).toContain("a.ts");
  // The next one crosses into `b.ts`, and the mark walks to that file's row.
  screen.press("j");
  expect(screen.treeMark()).toContain("b.ts");
  expect(screen.treeMark()).not.toContain("a.ts");

  // A page down and up again: `d` reaches the patch's last line, `u` comes back to its first.
  screen.press("d");
  expect(screen.treeMark()).toContain("b.ts");
  screen.press("u");
  expect(screen.treeMark()).toContain("a.ts");
});

test("] [ } { and G move the patch's cursor with the tree's mark", () => {
  const screen = show();
  screen.press("tab");
  expect(screen.treeMark()).toContain("test.yml");

  // `]` and `[` step from file to file, and the mark goes to each file's own row.
  screen.press("]");
  expect(screen.treeMark()).toContain("auth.ts");
  screen.press("]");
  expect(screen.treeMark()).toContain("auth.test.ts");
  screen.press("[");
  expect(screen.treeMark()).toContain("auth.ts");
  // `}` and `{` step from hunk to hunk: both hunks are the same file's, so the mark stays.
  screen.press("}");
  expect(screen.treeMark()).toContain("auth.ts");

  // `G` and `gg`: the patch's last line, then its first. `0` is a key the Diff owns, which draws
  // the state the test set by hand.
  screen.press("G");
  expect(screen.treeMark()).toContain("pnpm-lock.yaml");
  diffTop(screen.view);
  screen.press("0");
  expect(screen.treeMark()).toContain("test.yml");
});

test("a file inside a closed folder marks the folder row that holds it", () => {
  const screen = show();
  // Into the patch and two files along: the cursor is on `auth.test.ts`, under `github/app`.
  screen.press("tab", "]", "]");
  expect(screen.treeMark()).toContain("auth.test.ts");

  // Back in the tree on that file, `h` climbs to its folder and `h` again closes it.
  screen.press("tab", "h", "h");
  expect(screen.view.closed.has("src/github/app")).toBe(true);
  expect(at(screen.tree(), "auth.test.ts")).toBe(-1);

  // The patch still has its cursor in that file, so the mark is on the nearest row drawn above it:
  // the closed folder, the only row of that file's path the tree still has.
  screen.press("tab");
  expect(screen.treeMark()).toContain("github/app");
  expect(screen.treeMark()).not.toContain("auth.test.ts");

  // A file whose own folder is open marks its own row again.
  screen.press("]");
  expect(screen.treeMark()).toContain("client.ts");
});

/** Two sibling folders whose names share an opening, one file each: a folder holds the file it
 * holds by path segment, so `a/b` never holds `a/bc`'s file. */
const SIBLINGS: ChangedFile[] = [
  { path: "a/b/one.ts", additions: 1, deletions: 0, patch: "@@ -0,0 +1,1 @@\n+one" },
  { path: "a/bc/two.ts", additions: 1, deletions: 0, patch: "@@ -0,0 +1,1 @@\n+two" },
];

test("a closed folder marks the row that holds its file, not the sibling its path opens like", () => {
  const screen = show({ files: SIBLINGS });
  // The tree draws `a`, then `b/` with its file and `bc/` with its own, in that order.
  expect(at(screen.tree(), "b/")).toBeLessThan(at(screen.tree(), "bc/"));

  // Into the patch and one file along: the cursor is on `a/bc/two.ts`, and its own row is marked.
  screen.press("tab", "]");
  expect(screen.cursor()).toContain("two.ts");
  expect(screen.treeMark()).toContain("two.ts");

  // `h` in the tree climbs from that file to the folder that holds it: `bc/`, not `b/`, whose path
  // is `a/b` and merely opens like `a/bc`.
  screen.press("tab", "h");
  expect(screen.treeCursor()).toContain("bc/");
  screen.press("h");
  expect(screen.view.closed.has("a/bc")).toBe(true);
  expect(at(screen.tree(), "two.ts")).toBe(-1);

  // The file has no row of its own now, so the mark is on the closed folder that holds it.
  screen.press("tab");
  expect(screen.treeMark()).toContain("bc/");
  expect(screen.treeMark()).not.toContain("two.ts");
});

test("the tree scrolls to keep the marked file in sight", () => {
  const screen = show({ files: MANY, rows: 12 });
  expect(screen.view.tree.top).toBe(0);

  screen.press("tab", "G");
  expect(screen.treeMark()).toContain("file29.ts");
  // The mark is on screen: the pane scrolled down to it, past the folder at the tree's top.
  expect(screen.tree().join("\n")).toContain("file29.ts");
  expect(at(screen.tree(), "src/")).toBe(-1);
});

test("tab back to the tree lands on the file the patch's cursor marked", () => {
  const screen = show();
  screen.press("tab", "]", "]");
  expect(screen.treeMark()).toContain("auth.test.ts");

  screen.press("tab");
  expect(screen.view.focus).toBe("tree");
  expect(screen.treeCursor()).toContain("auth.test.ts");
  expect(screen.treeMark()).toBe("");
});

test("a hidden tree draws no mark, and the one that comes back marks the file the patch is in", () => {
  const screen = show();
  screen.press("F");
  expect(screen.view.treeShown).toBe(false);
  expect(screen.treeMark()).toBe("");

  // The patch moves while the tree is away, and there is no row to mark.
  screen.press("]", "]");
  expect(screen.treeMark()).toBe("");

  screen.press("F");
  expect(screen.treeMark()).toContain("auth.test.ts");
  screen.press("tab");
  expect(screen.treeCursor()).toContain("auth.test.ts");
});

test("a jump from a review thread marks that file in the tree", () => {
  const screen = show();
  revealLine(screen.view, "src/provisioner/client.ts", 78);
  // `0` is a key the Diff owns, which draws the state the test set by hand.
  screen.press("0");
  expect(screen.cursor()).toContain("fetch(url, init)");
  expect(screen.treeMark()).toContain("client.ts");
});

test("F hides the tree and gives the diff the whole screen", () => {
  const screen = show();
  const before = screen.app.find(FIRST)!.x;

  screen.press("F");
  expect(screen.view.treeShown).toBe(false);
  expect(screen.app.find("Files")).toBeNull();
  expect(screen.app.find(FIRST)!.x).toBeLessThan(before);
  // The keys were in the tree, which is gone: they fall to the diff.
  expect(screen.view.focus).toBe("diff");
  expect(screen.cursor()).toContain(FIRST);
});

test("t does nothing: F is the key that shows and hides the tree", () => {
  const screen = show();
  screen.press("t");
  expect(screen.view.treeShown).toBe(true);
  expect(screen.app.find("Files")).not.toBeNull();
  expect(screen.view.focus).toBe("tree");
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

test("l on a file in the tree puts its header on the diff pane's first row", () => {
  // A screen too short for the whole diff, so a later file's header has rows to push aside.
  const screen = show({ rows: 12 });
  // `.github/workflows`, `test.yml`, `assets`, `logo.png`, `src`, `github/app`, then the two
  // files under it, `auth.test.ts` before `auth.ts`.
  for (let i = 0; i < 7; i++) screen.press("j");
  expect(screen.treeCursor()).toContain("auth.ts");
  expect(screen.treeCursor()).not.toContain("auth.test.ts");

  screen.press("l");
  expect(screen.view.focus).toBe("diff");
  expect(screen.cursor()).toContain("src/github/app/auth.ts");
  // The header leads the pane: nothing of the patch above it draws, only the pane's own border with
  // the title the page gave the tab.
  const header = screen.app.find("▾ src/github/app/auth.ts")!;
  const above = screen.draw()[header.y - 1]!;
  expect(above).toContain("3 Diff");
  expect(above).not.toContain("@@");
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

test("space toggles the tree's folder, l unfolds it back, and enter leaves it alone", () => {
  const screen = show();
  expect(at(screen.tree(), "test.yml")).toBeGreaterThan(-1);

  // The cursor starts on `.github/workflows/`, which `space` folds and unfolds.
  screen.press("space");
  expect(at(screen.tree(), "test.yml")).toBe(-1);
  expect(screen.tree()[at(screen.tree(), ".github/workflows")]).toContain("▸");
  screen.press("space");
  expect(at(screen.tree(), "test.yml")).toBeGreaterThan(-1);

  // `l` unfolds what `h` closed; `enter` on a folder folds nothing.
  screen.press("h");
  expect(at(screen.tree(), "test.yml")).toBe(-1);
  screen.press("enter");
  expect(at(screen.tree(), "test.yml")).toBe(-1);
  screen.press("l");
  expect(at(screen.tree(), "test.yml")).toBeGreaterThan(-1);
  // Neither one left the tree.
  expect(screen.view.focus).toBe("tree");
});

test("space on a tree file folds its patch in place and the keys stay in the tree", () => {
  const screen = show();
  // `.github/workflows`, `test.yml`, `assets`, `logo.png`, `src`, `github/app`, then `auth.test.ts`
  // and `auth.ts`.
  for (let i = 0; i < 7; i++) screen.press("j");
  expect(screen.treeCursor()).toContain("auth.ts");
  expect(screen.diff().join("\n")).toContain("if (!pending) {");

  screen.press("space");
  expect(screen.view.folded.has("src/github/app/auth.ts")).toBe(true);
  expect(screen.diff().join("\n")).not.toContain("if (!pending) {");
  expect(screen.view.focus).toBe("tree");
  expect(screen.treeCursor()).toContain("auth.ts");

  screen.press("space");
  expect(screen.view.folded.has("src/github/app/auth.ts")).toBe(false);
  expect(screen.diff().join("\n")).toContain("if (!pending) {");
  expect(screen.view.focus).toBe("tree");
});

test("h from a tree file goes to its folder, and a merged folder row to the row it sits under", () => {
  const screen = show();
  for (let i = 0; i < 7; i++) screen.press("j");
  expect(screen.treeCursor()).toContain("auth.ts");

  // The folder that holds the file is the merged `github/app` row, one row of the drawn tree.
  screen.press("h");
  expect(screen.treeCursor()).toContain("github/app");
  // That row is open, so `h` closes the whole chain as one folder; one more `h` climbs to the row
  // above it, `src/`, rather than to the `github` segment of its path.
  screen.press("h");
  expect(screen.view.closed.has("src/github/app")).toBe(true);
  expect(screen.treeCursor()).toContain("github/app");
  screen.press("h");
  expect(screen.treeCursor()).toContain("src/");
  expect(screen.treeCursor()).not.toContain("github");
});

test("repeated h from a deep file climbs and folds to the root, then stops", () => {
  const screen = show();
  for (let i = 0; i < 7; i++) screen.press("j");
  expect(screen.treeCursor()).toContain("auth.ts");

  // The file's folder: open, so `h` climbs to it and the next closes it where it stands.
  screen.press("h");
  expect(screen.treeCursor()).toContain("github/app");
  expect(screen.view.closed.has("src/github/app")).toBe(false);
  screen.press("h");
  expect(screen.treeCursor()).toContain("github/app");
  expect(screen.view.closed.has("src/github/app")).toBe(true);
  expect(at(screen.tree(), "auth.ts")).toBe(-1);

  // A closed folder's `h` climbs to the folder that holds it, and the next one closes that.
  screen.press("h");
  expect(screen.treeCursor()).toContain("src/");
  screen.press("h");
  expect(screen.view.closed.has("src")).toBe(true);
  expect(at(screen.tree(), "github/app")).toBe(-1);
  expect(at(screen.tree(), "provisioner")).toBe(-1);

  // `src/` is top level: one more `h` folds and moves nothing.
  const top = screen.view.tree.cursor;
  screen.press("h");
  expect(screen.view.tree.cursor).toBe(top);
  expect(screen.treeCursor()).toContain("src/");
  expect(screen.view.focus).toBe("tree");
});

test("enter on the patch does nothing: it never folds a file", () => {
  const screen = show();
  screen.press("tab");
  const before = screen.draw();

  screen.press("enter");
  // Only the lock file is folded, as it started; the keys stayed in the patch and nothing moved.
  expect([...screen.view.folded]).toEqual(["pnpm-lock.yaml"]);
  expect(screen.view.focus).toBe("diff");
  expect(screen.draw()).toEqual(before);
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

  // Back in the diff, one hunk up: the keys still move its cursor, and the band goes with it.
  screen.press("tab", "tab", "{");
  expect(screen.view.focus).toBe("diff");
  expect(screen.cursor()).toContain("@@ -1,3 +1,5 @@");
});

test("an open folder and an open file header lead with the open marker, a folded one with the other", () => {
  const screen = show();
  expect(screen.tree()[at(screen.tree(), ".github/workflows/")]).toContain("▾ .github/workflows/");
  expect(screen.diff()[at(screen.diff(), "src/provisioner/client.ts")]).toContain("▾ src/provisioner/client.ts");
  // The lock file over 400 changed lines starts folded, so its header says so.
  expect(screen.diff()[at(screen.diff(), "pnpm-lock.yaml")]).toContain("▸ pnpm-lock.yaml");

  // `h` folds the folder in the tree, `l` opens it again.
  screen.press("h");
  expect(screen.tree().join("\n")).toContain("▸ .github/workflows/");
  screen.press("l");
  expect(screen.tree().join("\n")).toContain("▾ .github/workflows/");

  // `space` folds the file's patch in the diff, and its header flips with it.
  screen.press("tab", "G", "space");
  expect(screen.diff()[at(screen.diff(), "pnpm-lock.yaml")]).toContain("▾ pnpm-lock.yaml");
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

test("j, k, d, u and G move the diff's cursor, and the draw keeps it on screen", () => {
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
});

/** A Diff of `count` one-line files, so that even the tree is taller than a short pane. */
const manyFiles = (count: number): ChangedFile[] =>
  Array.from({ length: count }, (_unused, at) => ({
    path: `src/f${String(at).padStart(2, "0")}.ts`,
    additions: 1,
    deletions: 0,
    patch: "@@ -0,0 +1,1 @@\n+const f = 1;",
  }));

/** One file of `count` added lines, each long enough to take more than one row in a narrow pane: the
 * keys have a long patch to scroll, and a wrapped line more than one row to be counted by. */
const longPatch = (count: number): ChangedFile[] => [
  {
    path: "src/grid.ts",
    additions: count,
    deletions: 0,
    patch: [`@@ -0,0 +1,${count} @@`, ...Array.from({ length: count }, (_unused, at) => `+line ${String(at).padStart(2, "0")} of the patch ${"x".repeat(120)}`)].join("\n"),
  },
];

/** A short screen of the long patch, Stacked and without the tree, so the pane's rows are the whole
 * screen's and the lines can be counted: the keys' own geometry. */
const longScreen = (wrap: "on" | "off"): Screen =>
  show({ rows: 14, area: 60, files: longPatch(60), first: "src/grid.ts", remembered: { tree: "hidden", view: "stacked", wrap } });

/** The rows the patch pane draws its lines on: under its top border and above its bottom one, read
 * off the frame the way the owner sees it. */
const paneRows = (screen: Screen): { first: number; last: number } => {
  const rows = screen.draw();
  const inside = (line: string): boolean => /[┃│]/.test(line);
  const first = rows.findIndex(inside);
  let last = first;
  rows.forEach((line, y) => {
    if (y >= first && inside(line)) last = y;
  });
  return { first, last };
};

/** The screen rows the band runs down, top to bottom: the cursor's line, and every row a wrapped one
 * of it takes. */
const bandRows = (screen: Screen): number[] => {
  const rows: number[] = [];
  screen.draw().forEach((line, y) => {
    for (let x = 0; x < line.length; x++) {
      if (screen.app.cell(x, y).bg !== palette().focusBg) continue;
      rows.push(y);
      return;
    }
  });
  return rows;
};

for (const wrap of ["off", "on"] as const) {
  for (const from of ["the middle", "the start", "the end"] as const) {
    test(`zz, z space and z enter put the cursor's row at the centre, the bottom and the top of the pane, from ${from} of the patch, wrapping ${wrap}`, () => {
      const screen = longScreen(wrap);
      const pane = paneRows(screen);
      const height = pane.last - pane.first + 1;
      // Two pages into the patch for its middle, or its first line, or its last.
      screen.press(...(from === "the middle" ? ["d", "d", "d"] : from === "the start" ? ["g", "g"] : ["G"]));
      const cursor = screen.view.diff.cursor;
      const line = screen.cursor();

      // What each chord should leave: the cursor's block centred as whole lines allow, its first row
      // at the pane's top, or its last at the pane's bottom. The clamps hold at the patch's ends —
      // nothing scrolls above the first line, and no row is left empty under the last.
      const chords: [string[], "centre" | "top" | "bottom"][] = [
        [["z", "z"], from === "the middle" ? "centre" : from === "the start" ? "top" : "bottom"],
        [["z", "space"], from === "the start" ? "top" : "bottom"],
        [["z", "enter"], from === "the end" ? "bottom" : "top"],
      ];
      for (const [keys, where] of chords) {
        screen.press(...keys);
        // Only the scroll moved: the cursor's line is where it was, and the file is still open.
        expect(screen.view.diff.cursor).toBe(cursor);
        expect(screen.cursor()).toBe(line);
        expect(screen.view.folded.size).toBe(0);
        const band = bandRows(screen).map((row) => row - pane.first);
        if (where === "centre") {
          const above = Math.floor((height - band.length) / 2);
          expect(band[0]).toBeLessThanOrEqual(above);
          expect(band[0]! + band.length).toBeGreaterThan(above);
        } else if (where === "top") expect(band[0]).toBe(0);
        else expect(band.at(-1)).toBe(height - 1);
      }
    });
  }
}

test("a lone z waits for its second, and another key moves and forgets it", () => {
  const screen = longScreen("off");
  screen.press("d", "d", "d");
  const cursor = screen.view.diff.cursor;
  const top = screen.view.diff.top;

  // One `z` on its own moves nothing and scrolls nothing; the chord is still waiting.
  screen.press("z");
  expect(screen.view.diff.cursor).toBe(cursor);
  expect(screen.view.diff.top).toBe(top);

  // `j` moves a line down and forgets the `z`: `space` then folds the file under the cursor, as it
  // does on its own, and the fold takes the cursor up to the header it folded.
  screen.press("j");
  expect(screen.view.diff.cursor).toBe(cursor + 1);
  screen.press("space");
  expect(screen.view.folded.size).toBe(1);
  expect(screen.cursor()).toContain("src/grid.ts");
});

test("z works in the tree pane too, and a held z makes enter scroll instead of open", () => {
  const screen = show({ files: manyFiles(40), rows: 14 });
  screen.press("G");
  const cursor = screen.view.tree.cursor;

  // The tree's last row cannot be the pane's first: the pane fills from the bottom instead, and
  // `enter` scrolled rather than opening the file the cursor is on.
  screen.press("z", "enter");
  expect(screen.view.focus).toBe("tree");
  expect(screen.view.tree.cursor).toBe(cursor);
  expect(bandRows(screen).at(-1)).toBe(paneRows(screen).last);
});

/** The two halves of a Split row: what sits left of the divider and what sits right of it. */
const halves = (row: string): [string, string] => {
  const [left = "", right = ""] = row.split(DIVIDER);
  return [left, right];
};

test("Split draws the old line on the left and the new one on the right, divided as the sketch draws it", () => {
  const screen = show({ columns: 200 });
  screen.draw();
  // A diff this wide shows Split on its own, with no choice remembered.
  expect(screen.view.showsSplit).toBe(true);
  const diff = screen.diff();

  // A context line is on both sides, each with its own number.
  const [ctxLeft, ctxRight] = halves(diff[at(diff, "const cached = force")]!);
  expect(ctxLeft.trimStart()).toStartWith("113");
  expect(ctxLeft).toContain("const cached = force");
  expect(ctxRight.trimStart()).toStartWith("119");
  expect(ctxRight).toContain("const cached = force");

  // A removal faces the addition it pairs with, both on one row.
  const [delLeft, delRight] = halves(diff[at(diff, "// see the installation access token docs")]!);
  expect(delLeft).toContain("114 -");
  expect(delLeft).toContain("// see the installation access token docs");
  expect(delRight).toContain("120 +");
  expect(delRight).toContain("let pending = this.inflight.get(id);");

  // An addition with nothing left to pair with faces an empty old cell.
  const [addLeft, addRight] = halves(diff[at(diff, "pending = this.fetchToken(id);")]!);
  expect(addLeft.trim()).toBe("");
  expect(addRight).toContain("122 +");
});

test("Split leaves a space between the line number and its marker, as the sketch and Stacked do", () => {
  const screen = show({ columns: 200 });
  const diff = screen.diff();
  const [left, right] = halves(diff[at(diff, "// see the installation access token docs")]!);

  // The sketch's `115 -`: the number, one space, then the marker and the line.
  expect(left.trimStart()).toStartWith("114 -    // see the installation access token docs");
  expect(right.trimStart()).toStartWith("120 +    let pending = this.inflight.get(id);");
});

test("Stacked keeps one space between its old and new numbers when both fill the gutter", () => {
  for (const number of [9999, 10000]) {
    const patch = `@@ -${number},1 +${number},1 @@\n same line`;
    const screen = show({
      columns: 120,
      rows: 12,
      files: [{ path: "src/numbered.ts", additions: 0, deletions: 0, patch }],
      first: "src/numbered.ts",
      remembered: { tree: "hidden", view: "stacked" },
    });
    const row = screen.diff()[at(screen.diff(), "same line")]!;
    // Both columns are at their widest, so the gap between them is all that keeps the two numbers apart.
    expect(row).toStartWith(`${number} ${number}  same line`);
  }
});

test("Split draws the divider beside the paired rows only, and the file and hunk headers across the pane", () => {
  const diff = show({ columns: 200 }).diff();

  expect(diff[at(diff, "▾ src/github/app/auth.ts")]).not.toContain(DIVIDER);
  expect(diff[at(diff, "@@ -112,6 +118,11 @@")]).not.toContain(DIVIDER);
  expect(diff[at(diff, "const cached = force")]).toContain(DIVIDER);
});

test("with no remembered choice, Split shows when the diff area has 120 columns and Stacked below it", () => {
  // The tree hidden, so the diff pane is the whole area and the threshold is the area's own.
  const wide = show({ columns: 200, area: 120, remembered: { tree: "hidden" } });
  wide.draw();
  expect(wide.view.showsSplit).toBe(true);

  const narrow = show({ columns: 200, area: 119, remembered: { tree: "hidden" } });
  narrow.draw();
  expect(narrow.view.showsSplit).toBe(false);
});

test("a pressed s wins over the width, in both directions", () => {
  // Wide enough for Split on its own: `s` makes it Stacked.
  const wide = show({ columns: 200, area: 200, remembered: { tree: "hidden" } });
  wide.draw();
  expect(wide.view.showsSplit).toBe(true);
  wide.press("s");
  expect(wide.view.split).toBe(false);
  expect(wide.view.showsSplit).toBe(false);
  expect(wide.diff()[at(wide.diff(), "const cached = force")]).not.toContain(DIVIDER);

  // Too narrow for Split on its own: `s` makes it Split.
  const narrow = show({ columns: 200, area: 80, remembered: { tree: "hidden" } });
  narrow.draw();
  expect(narrow.view.showsSplit).toBe(false);
  narrow.press("s");
  expect(narrow.view.split).toBe(true);
  expect(narrow.view.showsSplit).toBe(true);
  expect(narrow.diff()[at(narrow.diff(), "const cached = force")]).toContain(DIVIDER);
});

test("the remembered s and F are what the Diff opens with", () => {
  const stacked = show({ columns: 200, remembered: { view: "stacked", tree: "hidden" } });
  stacked.draw();
  expect(stacked.view.split).toBe(false);
  expect(stacked.view.showsSplit).toBe(false);
  expect(stacked.view.treeShown).toBe(false);
  // A hidden tree takes no keys, so the diff has them.
  expect(stacked.view.focus).toBe("diff");

  // A remembered Split wins over the width, and a remembered tree shows the tree.
  const split = show({ columns: 120, remembered: { view: "split", tree: "shown" } });
  split.draw();
  expect(split.view.showsSplit).toBe(true);
  expect(split.view.treeShown).toBe(true);
  expect(split.view.focus).toBe("tree");
});

test("s and F write the choice to the settings, so the next run opens the same way", () => {
  const written: string[] = [];
  const screen = show({ columns: 200, remember: (key, value) => written.push(`${key}=${value}`) });
  screen.draw();

  screen.press("s");
  screen.press("F");
  expect(written).toEqual(["tui.diff.view=stacked", "tui.diff.tree=hidden"]);

  screen.press("s", "F");
  expect(written.slice(2)).toEqual(["tui.diff.view=split", "tui.diff.tree=shown"]);
});

test("Split keeps the fold markers, the file and hunk jumps, space and the focus band", () => {
  const screen = show({ columns: 200 });
  screen.draw();
  expect(screen.view.showsSplit).toBe(true);
  const diff = screen.diff();
  expect(diff[at(diff, "▾ src/provisioner/client.ts")]).toContain("+5 −1");
  expect(diff[at(diff, "▸ pnpm-lock.yaml")]).toContain("+431 −118");

  // The band spans both sides of a pair, the divider and all.
  screen.press("tab");
  expect(screen.cursor()).toContain(`▾ ${FIRST}`);
  screen.press("j", "j");
  expect(screen.cursor()).toContain(DIVIDER);

  screen.press("]");
  expect(screen.cursor()).toContain("src/github/app/auth.ts");
  screen.press("]");
  expect(screen.cursor()).toContain("src/github/app/auth.test.ts");
  screen.press("[");
  expect(screen.cursor()).toContain("src/github/app/auth.ts");
  screen.press("}");
  expect(screen.cursor()).toContain("@@ -112,6 +118,11 @@");

  // `space` folds the file the cursor's line belongs to, and its pairs go with it.
  screen.press("space");
  expect(screen.view.folded.has("src/github/app/auth.ts")).toBe(true);
  expect(screen.diff().join("\n")).not.toContain("const cached = force");
});

test("h and l scroll the code sideways, the gutter stays put, and 0 comes back", () => {
  // The tree hidden, so the diff pane is the whole 60 columns: 47 of code past its gutter.
  const screen = show({ columns: 120, area: 60, files: LONG, first: "src/long.ts", remembered: { tree: "hidden", view: "stacked" } });
  const index = at(screen.diff(), "const avatarUrl");
  const row = (): string => screen.diff()[index] ?? "";
  screen.draw();

  // It starts at the first column, whole until the pane's edge.
  expect(row()).toContain("const avatarUrl = `https://docs.example.com");
  expect(row()).not.toContain("«");
  const gutter = row().slice(0, 11);

  // `l` moves the code one step, and leaves the numbers and the marker where they were.
  screen.press("l");
  expect(screen.view.left).toBe(STEP);
  expect(row().slice(0, 11)).toBe(gutter);
  expect(row()).toContain(`«${LONG_LINE.slice(STEP, STEP + 12)}`);
  expect(row()).not.toContain("const avatarUrl");

  // It stops once the longest line on screen ends in view: its last column, and no mark saying
  // there is more.
  for (let i = 0; i < 20; i++) screen.press("l");
  expect(row().trimEnd()).toEndWith("token`;");
  expect(row()).not.toContain("»");

  // One step back, the end is off the pane again, and the mark says so.
  screen.press("h");
  expect(row()).toContain("»");

  // `0` is the first column, wherever the scroll was.
  screen.press("0");
  expect(screen.view.left).toBe(0);
  expect(row()).toContain("const avatarUrl = ");
  expect(row()).not.toContain("«");

  // Wrapping shows every column, so `w` comes back to the first and nothing scrolls sideways.
  screen.press("l", "w");
  expect(screen.view.wrap).toBe(true);
  expect(screen.view.left).toBe(0);
  screen.press("l");
  expect(screen.view.left).toBe(0);
});

test("in Split, both sides scroll sideways together", () => {
  const screen = show({ columns: 160, area: 120, files: LONG, first: "src/long.ts", remembered: { tree: "hidden", view: "split" } });
  const index = at(screen.diff(), "const before");
  const row = (): string => screen.diff()[index] ?? "";
  screen.draw();
  expect(screen.view.showsSplit).toBe(true);
  expect(row().split(DIVIDER)[0]).toContain("const before");

  screen.press("l");
  const [left, right = ""] = row().split(DIVIDER);
  expect(left).toContain("«efore = `https://example.com");
  expect(right).toContain("«fter = `https://example.com");

  screen.press("0");
  expect(row().split(DIVIDER)[0]).toContain("const before");
});

test("w wraps at the last space, and at the exact column when the line has none", () => {
  // 60 columns of pane, less a column of border each side, less the gutter and its marker: 47.
  const screen = show({ columns: 120, area: 60, files: LONG, first: "src/long.ts", remembered: { tree: "hidden", view: "stacked" } });
  screen.draw();
  screen.press("w");
  const rows = screen.diff();
  const first = at(rows, "avatarUrl");

  // The last space before the edge ends the first row, and the rest continues under the code
  // column, its gutter blank and the sketch's arrow where the marker was.
  expect(rows[first]?.trimEnd()).toEndWith("avatarUrl =");
  expect(rows[first + 1]?.slice(0, 10)).toBe(" ".repeat(10));
  expect(rows[first + 1]).toContain("↳`https://docs.example.com");
  // The URL has no space to break at, so it breaks at the exact column: a full row of it.
  expect(rows[first + 1]?.slice(11).trimEnd().length).toBe(47);
  expect(rows[first + 2]?.trimEnd()).toEndWith("token`;");
});

test("a wrapped diff moves by line, and the draw keeps the cursor's line whole on screen", () => {
  // A narrow pane and a short screen: line 11 is longer than the code's columns, and the diff is
  // taller than the pane, so the draw has to keep it in sight.
  const screen = show({ rows: 14, area: 60, remembered: { tree: "hidden", view: "stacked" } });
  screen.draw();
  screen.press("w");

  for (let i = 0; i < 11; i++) screen.press("j");
  expect(screen.view.diff.cursor).toBe(11);
  expect(screen.cursor()).toContain("const cached = force");
  // Its first row holds the band, and the row that continues it is drawn under it.
  expect(screen.draw()[screen.bandRow()]).toContain("const cached = force");
  expect(screen.draw()[screen.bandRow() + 1]).toContain("↳");

  // The jumps and the file steps still count diff lines, not the rows they take.
  screen.press("]");
  expect(screen.cursor()).toContain("src/github/app/auth.test.ts");
  screen.press("{");
  expect(screen.cursor()).toContain("@@ -200,2 +210,3 @@");
});

test("w turns wrapping on and off, and the store keeps the choice", () => {
  const written: string[] = [];
  const screen = show({ remember: (key, value) => written.push(`${key}=${value}`) });
  screen.draw();
  expect(screen.view.wrap).toBe(false);

  screen.press("w");
  expect(screen.view.wrap).toBe(true);
  screen.press("w");
  expect(screen.view.wrap).toBe(false);
  expect(written).toEqual(["tui.diff.wrap=on", "tui.diff.wrap=off"]);

  // A remembered wrap is how the Diff opens: with every column on screen, nothing cut.
  const kept = show({ area: 60, remembered: { tree: "hidden", wrap: "on" } });
  kept.draw();
  expect(kept.view.wrap).toBe(true);
  expect(kept.diff().join("\n")).toContain("↳");
});

test("o and y name a Stacked line at the PR's head commit", () => {
  const screen = show({ columns: 160, area: 100, files: LONG, first: "src/long.ts", repo: REPO, commit: HEAD, remembered: { tree: "hidden", view: "stacked" } });
  screen.draw();

  // The added line is the third of the new file, under the file's first hunk.
  screen.press("G", "k");
  expect(screen.cursor()).toContain("const avatarUrl");
  screen.press("o");
  expect(screen.links.at(-1)).toEqual({ kind: "open", url: `https://github.com/${REPO}/blob/${HEAD}/src/long.ts#L3` });
  screen.press("y");
  expect(screen.links.at(-1)).toEqual({ kind: "copied", url: `https://github.com/${REPO}/blob/${HEAD}/src/long.ts#L3` });
});

test("in Split, o and y name the side the cursor's line has on GitHub", () => {
  const screen = show({ columns: 200, area: 180, repo: REPO, commit: HEAD, remembered: { tree: "hidden", view: "split" } });
  screen.draw();
  const url = (line: number): string => `https://github.com/${REPO}/blob/${HEAD}/.github/workflows/test.yml#L${line}`;

  // An addition with nothing to pair with: the new side's line.
  screen.press("j", "j", "j", "j");
  expect(screen.cursor()).toContain("+on:");
  screen.press("o");
  expect(screen.links.at(-1)).toEqual({ kind: "open", url: url(3) });

  // A removal with nothing to pair with: the old side's line.
  screen.press("j", "j");
  expect(screen.cursor()).toContain("-  - pull_request");
  screen.press("y");
  expect(screen.links.at(-1)).toEqual({ kind: "copied", url: url(3) });

  // A pair with both sides: the file as it is at the head, which is the new side.
  screen.press("]", "}");
  expect(screen.cursor()).toContain("@@ -112,6 +118,11 @@");
  screen.press("j", "j");
  expect(screen.cursor()).toContain("const cached = force");
  screen.press("o");
  expect(screen.links.at(-1)).toEqual({ kind: "open", url: `https://github.com/${REPO}/blob/${HEAD}/src/github/app/auth.ts#L119` });
});

test("a pane narrower than the numbers' gutter keeps its edge on the rows it tints", () => {
  // Six columns hold the pane's two borders and four more: the numbers' tint ran eight columns from the
  // pane's left edge, past the edge the pane draws around them, so an added or removed row lost its
  // right border while the rows that were never tinted kept theirs.
  const screen = show({ columns: 6, rows: 10, remembered: { tree: "hidden", view: "stacked" } });
  const lines = screen.draw();
  // The file's own row is the one under the pane's top border, and nothing tints it: its edge is the
  // edge every row inside the box wears.
  const edge = lines[1]!.at(-1);
  expect(edge, "the pane's right edge").toBe("┃");
  expect(at(lines, "@@"), "a hunk header").toBeGreaterThan(0);
  for (let y = 1; y < lines.length - 1; y += 1) {
    expect(lines[y]!.at(-1), `row ${y} ${JSON.stringify(lines[y])}`).toBe(edge);
  }
});

test("a wide character takes two cells, scrolled and wrapped alike", () => {
  // 30 columns of pane, less a border each side, less the gutter and its marker: 17 of code. The
  // line is 16 CJK characters, which take 32 cells.
  const line = "你好世界你好世界你好世界你好世界";
  const files: ChangedFile[] = [{ path: "cjk.txt", additions: 1, deletions: 0, patch: `@@ -1,1 +1,1 @@\n+${line}` }];
  const screen = show({ columns: 30, rows: 8, files, first: "cjk.txt", remembered: { tree: "hidden", view: "stacked" } });
  const rows = screen.diff();
  const first = at(rows, "你");
  /** The code's own columns, as the pane shows them now: past the two numbers and the marker. */
  const code = (): string => screen.diff()[first]!.slice(11);

  // Cut at the pane's edge, the row holds eight characters of the sixteen, and the mark says the
  // rest is off it.
  expect(code()).toContain("»");
  expect(code()).not.toContain("你好世界你好世界你");
  expect(widthOf(code())).toBe(17);

  // `l` steps eight columns, which are four characters: the cut starts at a whole one.
  screen.press("l");
  expect(screen.view.left).toBe(8);
  expect(code()).toBe(`«${line.slice(0, 7)} »`);

  // Wrapping shows every column: the two rows are the line's 32 cells, eight characters then eight.
  screen.press("0", "w");
  expect(screen.view.left).toBe(0);
  expect(code().trimEnd()).toBe("你好世界你好世界");
  expect(screen.diff()[first + 1]).toContain("↳你好世界你好世界");
});

test("a sideways scroll cuts between characters, never inside one", () => {
  // A one-cell character and sixteen emoji, whose pairs are two code units and two cells each.
  const line = `a${"😀".repeat(16)}`;
  const files: ChangedFile[] = [{ path: "emoji.txt", additions: 1, deletions: 0, patch: `@@ -1,1 +1,1 @@\n+${line}` }];
  const screen = show({ columns: 30, rows: 8, files, first: "emoji.txt", remembered: { tree: "hidden", view: "stacked" } });
  const rows = screen.diff();
  const first = at(rows, "😀");
  /** The code's own columns, as the pane shows them now: past the two numbers and the marker. */
  const code = (): string => screen.diff()[first]!.slice(11);

  // Eight columns in is four emoji on, and the cut starts at one of them: the seven that fit the
  // fifteen columns beside the mark, whole.
  screen.press("l");
  expect(screen.view.left).toBe(8);
  expect(code()).toBe(`«${"😀".repeat(7)} »`);
});

test("wrap breaks at a space sitting exactly at the column, and drops it", () => {
  const files: ChangedFile[] = [{ path: "a.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+01234567890123456 nextword" }];
  const screen = show({ columns: 30, rows: 8, files, first: "a.ts", remembered: { tree: "hidden", view: "stacked", wrap: "on" } });
  const rows = screen.diff();
  const first = at(rows, "01234567890123456");

  // The row ends where the space is, and the word after it starts the next one under the code
  // column: no space is left at its head.
  expect(rows[first]!.slice(11)).toBe("01234567890123456");
  expect(rows[first + 1]).toContain("↳nextword");
  expect(rows[first + 1]!.slice(11).trimEnd()).toBe("nextword");
});

test("in Split, only the side that goes on draws the continued mark", () => {
  const files: ChangedFile[] = [
    { path: "s.ts", additions: 1, deletions: 1, patch: "@@ -1,1 +1,1 @@\n-alpha beta gamma delta epsilon zeta eta theta iota kappa\n+short" },
  ];
  const screen = show({ columns: 60, rows: 10, files, first: "s.ts", remembered: { tree: "hidden", view: "split", wrap: "on" } });
  const rows = screen.diff();
  const first = at(rows, "alpha beta");
  const right = (row: string): string => row.split(DIVIDER)[1] ?? "";

  // The removed line wraps over three rows; the added one is a single row, so the rows under it
  // carry the divider and nothing else.
  expect(rows[first]!.split(DIVIDER)[0]).toContain("alpha beta");
  expect(right(rows[first]!)).toContain("+short");
  expect(rows[first + 1]!.split(DIVIDER)[0]).toContain("↳epsilon zeta eta theta");
  expect(right(rows[first + 1]!)).not.toContain("↳");
  expect(right(rows[first + 1]!).trim()).toBe("");
  expect(right(rows[first + 2]!).trim()).toBe("");
});

test("a wrapped diff draws the same rows frame after frame and after a resize", () => {
  const screen = show({ columns: 60, rows: 20, files: LONG, first: "src/long.ts", remembered: { tree: "hidden", view: "stacked", wrap: "on" } });
  const narrow = screen.draw();
  const first = at(narrow, "avatarUrl");
  // The URL has no space to break at, so it takes three rows at this width.
  expect(narrow[first + 1]).toContain("↳`https://docs.example.com");
  expect(narrow[first + 2]).toContain("token`;");

  // The next frame, with nothing pressed and nothing resized, draws the same rows.
  expect(screen.draw()).toEqual(narrow);

  // Wide enough for the whole line: one row, and nothing continues under the code column.
  screen.app.resize(120, 20);
  const wide = screen.draw();
  const at120 = at(wide, "avatarUrl");
  expect(wide[at120]).toContain("token`;");
  expect(wide[at120 + 1]).not.toContain("↳");

  // Back at the narrow width, the screen is the one a view drawn there from the start shows: the
  // breaks it kept were measured for this width.
  screen.app.resize(60, 20);
  expect(screen.draw()).toEqual(narrow);
});

test("a narrower pane re-wraps the cursor's line, and the band grows with it", () => {
  const screen = show({ columns: 120, rows: 20, files: LONG, first: "src/long.ts", remembered: { tree: "hidden", view: "stacked", wrap: "on" } });
  screen.press("G", "k");
  expect(screen.cursor()).toContain("const avatarUrl");
  /** How many screen rows carry the cursor's band: the rows the cursor's line takes. */
  const band = (): number => {
    const lines = screen.draw();
    let rows = 0;
    for (let y = 0; y < lines.length; y++) {
      for (let x = 0; x < 200; x++) {
        if (screen.app.cell(x, y).bg !== palette().focusBg) continue;
        rows++;
        break;
      }
    }
    return rows;
  };

  // The whole line fits the wide pane, so its band is one row.
  expect(band()).toBe(1);

  // Narrow, it breaks into three, and the band says where the line starts and that it goes on.
  screen.app.resize(60, 20);
  expect(band()).toBe(3);
  expect(screen.draw()[screen.bandRow() + 1]).toContain("↳");
});

test("a wrapped patch measures its breaks once per width, not once per frame", () => {
  // The frame asks every line for its height and again for what it draws, so a line wrapped again
  // each frame would read the whole patch's cells again. The count of the lines measured is what
  // says so: a clock would say how fast this machine is, which is not the claim.
  const lines = 5000;
  const patch = ["@@ -1,5000 +1,5000 @@", ...Array.from({ length: lines }, (_, i) => `+const value${i} = someFunction(argument${i}, "a longer tail ${i}");`)].join("\n");
  const screen = show({ columns: 80, rows: 40, files: [{ path: "src/big.ts", additions: lines, deletions: 0, patch }], first: "src/big.ts", remembered: { tree: "hidden", view: "stacked", wrap: "on" } });
  screen.view.folded.clear();

  // The frames are what the keys redraw. These four have every line on screen measured at this
  // width, so the frames after them have nothing left to measure.
  screen.press("j", "k", "j", "k");
  expect(screen.view.wrap).toBe(true);
  const measured = measuredBreaks();
  expect(measured).toBeGreaterThan(0);

  for (let i = 0; i < 30; i++) screen.press("j", "k");
  expect(measuredBreaks()).toBe(measured);

  // Another width is another set of breaks, measured once: the frame after the resize measures
  // the lines it shows, and the one after it finds them kept.
  screen.app.resize(200, 40);
  screen.draw();
  const wider = measuredBreaks();
  expect(wider).toBeGreaterThan(measured);
  screen.draw();
  expect(measuredBreaks()).toBe(wider);
});

/** One file of `lines` added lines, each long enough that a narrow pane wraps it and a wide one
 * does not: a patch longer than any pane takes. The path is the caller's, so a test that counts rows
 * draws a file no highlighter reads, and one that counts ink draws a file it does. */
const longFile = (lines: number, path = "src/big.ts"): ChangedFile[] => [
  {
    path,
    additions: lines,
    deletions: 0,
    patch: [
      `@@ -1,${lines} +1,${lines} @@`,
      ...Array.from({ length: lines }, (_, i) => `+const value${i} = someFunction(argument${i}, "a longer tail on line ${i}");`),
    ].join("\n"),
  },
];

test("G on a long patch asks for a pane of heights, not one per line it crossed", () => {
  // `G` is one frame, and the draw carries the cursor the whole way: a settle that adds the heights
  // from the top up again at every step reads n² of them, and a pane of rows is what it needs. The
  // count of the heights asked for is what says so, one per line the draw measured.
  const lines = 5000;
  const pane = 40;
  // The path names no language. This test counts the heights a frame asks for and never looks at its
  // colours, and a file a highlighter can colour would make every frame after the jump read on
  // through the whole hunk, a pane at a time — 4,760 lines over 41 frames — once a test file before
  // this one has left the highlighter loaded.
  const big = "src/big.unknownext";
  const screen = show({ columns: 100, rows: pane, files: longFile(lines, big), first: big, remembered: { tree: "hidden", view: "stacked" } });
  screen.view.folded.clear();
  screen.draw();
  const before = measuredHeights();

  // The frame the key itself draws: what the ink read after it lands is another frame, counted after.
  screen.app.press("G");
  const measured = measuredHeights() - before;
  const inked = tokenisedLines();

  // The cursor's line is the patch's last one, on screen at the bottom of the pane.
  expect(screen.cursor()).toContain(`value${lines - 1}`);
  // This test counts heights, never colours: the frames it draws read no ink, so the highlighter a
  // test file before it left loaded does not read the whole hunk a pane at a time for them.
  expect(tokenisedLines()).toBe(inked);
  // A few panes, not a few patches: the wrapper draws again when the ink is still arriving, so the
  // bound is a handful of pane measurements rather than one.
  expect(measured).toBeGreaterThan(0);
  expect(measured).toBeLessThanOrEqual(10 * pane);
  expect(measured).toBeLessThan(lines);
});

test("a width change with wrapping on wraps about one pane of lines, not the whole patch", () => {
  // A terminal's edge dragged sends a width a step at a time, and every step is a frame: measuring
  // the whole patch at each new width is what makes the drag lag. The breaks measured are what says
  // which lines a frame measured.
  const lines = 5000;
  const pane = 40;
  const screen = show({ columns: 100, rows: pane, files: longFile(lines), first: "src/big.ts", remembered: { tree: "hidden", view: "stacked", wrap: "on" } });
  screen.view.folded.clear();

  screen.draw();
  const wide = measuredBreaks();
  screen.app.resize(60, pane);
  screen.draw();
  const narrow = measuredBreaks() - wide;

  // Every line on the pane is measured once at the new width, and the thousands under it are not.
  expect(narrow).toBeGreaterThan(0);
  expect(narrow).toBeLessThanOrEqual(4 * pane);
  expect(narrow).toBeLessThan(lines);
});

test("a frame that changes nothing rebuilds no line list, and a fold in place rebuilds one", () => {
  // The line list is the whole patch, a line object per line: a frame that redraws what the one
  // before it drew has nothing to build for it, and a fold is what makes it build again.
  const lines = 5000;
  const screen = show({ columns: 100, rows: 40, files: longFile(lines), first: "src/big.ts", remembered: { tree: "hidden", view: "stacked" } });
  screen.view.folded.clear();
  screen.press("j", "k");
  const built = builtLineLists();
  expect(built).toBeGreaterThan(0);

  // The keys redraw the patch, and a frame over lines that did not change builds nothing for it.
  for (let i = 0; i < 10; i++) screen.press("j", "k");
  expect(builtLineLists()).toBe(built);

  // `folded` is a set the keys change where it sits, so what it holds, not the set itself, is what
  // says the lines changed.
  screen.view.folded.add("src/big.ts");
  screen.press("j");
  expect(builtLineLists()).toBe(built + 1);
  screen.view.folded.clear();
  screen.press("k");
  expect(builtLineLists()).toBe(built + 2);
});

test("o and y encode the ref and the path they name, a segment at a time", () => {
  const files: ChangedFile[] = [{ path: "src/a b#c?d.ts", additions: 1, deletions: 0, patch: "@@ -1,1 +1,1 @@\n+hello" }];
  const screen = show({
    columns: 100,
    files,
    first: "src/a b#c?d.ts",
    repo: "org/repo",
    commit: "feat/a#b?c",
    remembered: { tree: "hidden", view: "stacked" },
  });

  // A `#`, a `?` or a space would end the URL where it sits, so every segment of the ref and of the
  // path goes encoded and the `/` that separates them stays.
  screen.press("j", "j");
  const url = "https://github.com/org/repo/blob/feat/a%23b%3Fc/src/a%20b%23c%3Fd.ts#L1";
  screen.press("o");
  expect(screen.links.at(-1)).toEqual({ kind: "open", url });
  screen.press("y");
  expect(screen.links.at(-1)).toEqual({ kind: "copied", url });
});

test("the hints and the help both list the Diff's keys", () => {
  // The footer carries the keys the Diff is worked with; the rest keep their place in the help.
  expect(DIFF_HINTS).toContain("] [ file");
  expect(DIFF_HINTS).toContain("} { hunk");
  expect(DIFF_HINTS).toContain("s split");
  expect(DIFF_HINTS).toContain("w wrap");
  expect(DIFF_HINTS).toContain("F files");
  // The help groups them the way the keymap does: the whole Diff first, then each focus on its own,
  // and the keys a box answers last.
  expect(DIFF_SECTIONS.map((section) => section.name)).toEqual(["Diff", "Diff, tree focused", "Diff, diff focused", "Diff, on a box"]);
  const help = DIFF_SECTIONS.flatMap((section) => section.entries);
  expect(help).toContainEqual(["s", "Split / Stacked (remembered)"]);
  expect(help).toContainEqual(["w", "wrap on/off (remembered)"]);
  expect(help).toContainEqual(["space", "fold/unfold: a folder or a file in the tree, the file under the patch's cursor, or a Note's box"]);
  expect(help).toContainEqual(["l", "folder: unfold it; file: jump to its patch, focus the diff"]);
  expect(help).toContainEqual(["enter", "file: jump to its patch"]);
  expect(help).toContainEqual(["h", "open folder: close it; a closed one or a file: go to the folder that holds it"]);
  expect(help).toContainEqual(["h l", "scroll sideways (nothing to scroll when wrapping)"]);
  expect(help).toContainEqual(["0", "back to the first column"]);
  expect(help).toContainEqual(["o / y", "open / copy the file at the cursor's line on GitHub"]);
  expect(DIFF_HINTS).toContain("r e d x box");
  const box = DIFF_SECTIONS.find((section) => section.name === "Diff, on a box")!;
  expect(box.entries.map(([keys]) => keys)).toEqual(["r", "e", "d", "x"]);
  // The tree's own section says the whole table: `enter` never folds, `space` does.
  const tree = DIFF_SECTIONS.find((section) => section.name === "Diff, tree focused")!;
  expect(tree.entries.map(([keys]) => keys)).toEqual(["l", "enter", "h"]);
  expect(help.some(([keys]) => keys.includes("enter, l"))).toBe(false);
  expect(DIFF_HINTS).toContain("h l scroll");
});

test("revealLine unfolds the file and puts the cursor on the line a thread names", () => {
  const page = show();
  page.view.folded.add("src/github/app/auth.ts");
  page.view.focus = "tree";

  // The thread names new line 121, inside the file's first hunk: the cursor lands on that line.
  revealLine(page.view, "src/github/app/auth.ts", 121);
  // A key the Diff owns makes the app draw the state the test set by hand.
  page.press("0");
  expect<string>(page.view.focus).toBe("diff");
  expect(page.view.folded.has("src/github/app/auth.ts")).toBe(false);
  expect(page.cursor()).toContain("if (!pending) {");
});

test("revealLine falls back to the file's header when the patch no longer has the line", () => {
  const page = show();
  // Line 42 is not in the file's shown hunks, as a thread GitHub calls outdated names.
  revealLine(page.view, "src/github/app/auth.ts", 42);
  page.press("0");
  expect(page.cursor()).toContain("src/github/app/auth.ts");

  // A file the PR no longer changes leaves the cursor at the top, with nothing to unfold.
  revealLine(page.view, "src/gone.ts", 7);
  expect(page.view.diff.cursor).toBe(0);
  expect(page.view.diff.top).toBe(0);
});

test("< and > move the tree four columns at a time, and = puts back its share of the Diff", () => {
  const written: string[] = [];
  const screen = show({ remember: (key, value) => written.push(`${key}=${value}`) });
  // The Diff at 120 columns: the tree takes its 30% share, 35 of the 119 left past the column
  // between the panes.
  expect(widthOfTree(screen)).toBe(35);

  screen.press(">");
  expect(widthOfTree(screen)).toBe(39);
  screen.press(">");
  expect(widthOfTree(screen)).toBe(43);
  screen.press("<");
  expect(widthOfTree(screen)).toBe(39);
  expect(written).toEqual(["tui.diff.treeWidth=39", "tui.diff.treeWidth=43", "tui.diff.treeWidth=39"]);

  // `=` puts the share back, and the store says no width is chosen any more.
  screen.press("=");
  expect(widthOfTree(screen)).toBe(35);
  expect(written.at(-1)).toBe("tui.diff.treeWidth=");
});

test("the tree keeps 20 columns and the patch 40, by the keys and by a remembered width", () => {
  const screen = show();
  screen.press(...Array<string>(20).fill("<"));
  expect(widthOfTree(screen)).toBe(20);

  screen.press(...Array<string>(40).fill(">"));
  // 120 columns less the one between the panes and the patch's own 40.
  expect(widthOfTree(screen)).toBe(79);

  // A width the Diff remembers, which this pane cannot hold, is drawn within it.
  expect(widthOfTree(show({ remembered: { width: "5" } }))).toBe(20);
  expect(widthOfTree(show({ remembered: { width: "200" } }))).toBe(79);
});

test("< and > step from the width the Diff draws, not from the value the store holds", () => {
  const written: string[] = [];
  // A width wider than the pane can hold is drawn at 79 of 120 columns: `<` comes down from there.
  const wide = show({ remembered: { width: "200" }, remember: (key, value) => written.push(`${key}=${value}`) });
  wide.press("<");
  expect(widthOfTree(wide)).toBe(75);
  expect(written).toEqual(["tui.diff.treeWidth=75"]);

  // The same at the tree's least: `>` goes up from the 20 the pane draws.
  const narrow = show({ remembered: { width: "5" }, remember: (key, value) => written.push(`${key}=${value}`) });
  narrow.press(">");
  expect(widthOfTree(narrow)).toBe(24);
  expect(written.at(-1)).toBe("tui.diff.treeWidth=24");
});

test("the remembered width is what the Diff opens with, and a value that is no number is the share", () => {
  const screen = show({ remembered: { width: "50" } });
  expect(widthOfTree(screen)).toBe(50);
  // With the tree hidden the width is drawn by the next Diff that shows it, and kept.
  expect(screen.view.treeWidth).toBe(50);

  expect(widthOfTree(show({ remembered: { width: "wide" } }))).toBe(35);
  expect(widthOfTree(show({ remembered: { width: "" } }))).toBe(35);
});

test("a press on the tree's edge takes its width, a drag moves it, and letting go remembers it", () => {
  const written: string[] = [];
  const screen = show({ remember: (key, value) => written.push(`${key}=${value}`) });
  expect(widthOfTree(screen)).toBe(35);

  // The left button goes down on the blank column between the tree and the patch, 35, where the
  // divider stands: the wheel and a drag it did not start move nothing.
  screen.app.input("\x1b[<0;36;10M");
  screen.app.input("\x1b[<64;60;10M");
  screen.app.input("\x1b[<32;56;10M");
  expect(widthOfTree(screen)).toBe(55);

  // Letting go ends the drag, and remembers where the edge went.
  screen.app.input("\x1b[<0;56;10m");
  expect(written).toEqual(["tui.diff.treeWidth=55"]);

  // A press off the edge, and a drag no button holds, move nothing.
  screen.app.input("\x1b[<0;10;10M");
  screen.app.input("\x1b[<32;70;10M");
  screen.app.input("\x1b[<0;10;10m");
  expect(widthOfTree(screen)).toBe(55);
  expect(written).toEqual(["tui.diff.treeWidth=55"]);
});

test("a page draws the tree and patch in rects it chooses, while width keys and divider mouse measure its area", () => {
  const written: string[] = [];
  const settings = settingsOf({}, (key, value) => written.push(`${key}=${value}`));
  const view = createDiffView({ kind: "all" }, FILES, { settings });
  const area = { x: 2, y: 1, columns: 120, rows: 18 };
  const initial = treeColumnsFor(area.columns, "");
  const app = createTestApp({
    columns: 130,
    rows: 20,
    view: (frame) => {
      const width = treeColumnsFor(area.columns, settings.setting(DIFF_TREE_WIDTH_SETTING));
      const tree = { x: area.x, y: 6, columns: width, rows: 8 };
      const patch = { x: area.x + width + 1, y: area.y, columns: area.columns - width - 1, rows: area.rows };
      drawDiffPanes(frame, { area, tree, patch }, view, frame.theme, EPOCH, { number: "3", words: "Diff" });
    },
    keys: (key) => diffKey(view, key) !== false,
  });
  app.settle();
  const lines = app.screen();
  expect(lines[6]!.slice(2)).toStartWith("┏ 4 Files ");
  expect(lines[1]!.slice(initial + 3)).toStartWith("┌ 3 Diff ");

  app.press(">");
  expect(written).toEqual(["tui.diff.treeWidth=39"]);
  expect(view.treeWidth).toBe(39);
  expect(app.screen()[1]!.slice(2 + 39 + 1)).toStartWith("┌ 3 Diff ");

  // The divider's press is on the area's edge (2 + 39), not on the page's left margin or the
  // tree's own half-height rect; letting go remembers the width it dragged to.
  app.input("\x1b[<0;42;5M");
  app.input("\x1b[<32;62;5M");
  expect(view.treeWidth).toBe(59);
  app.input("\x1b[<0;62;5m");
  expect(written).toEqual(["tui.diff.treeWidth=39", "tui.diff.treeWidth=59"]);
});

test("a drag with no fresh press on the edge moves nothing", () => {
  const written: string[] = [];
  const screen = show({ remember: (key, value) => written.push(`${key}=${value}`) });
  screen.app.input("\x1b[<0;36;10M");
  // Hiding the tree takes the drag with it: the second `F` brings back a tree no button holds.
  screen.press("F", "F");
  const kept = written.length;

  screen.app.input("\x1b[<32;60;10M");
  expect(widthOfTree(screen)).toBe(35);
  screen.app.input("\x1b[<0;60;10m");
  expect(written.length).toBe(kept);
});

/**
 * One file whose added line holds a keyword: the theme colours `const` apart from the rest of the
 * line, so a cell says which of the two the diff drew.
 */
const SYNTAX: ChangedFile[] = [
  {
    path: "src/count.ts",
    additions: 1,
    deletions: 1,
    patch: ["@@ -1,2 +1,2 @@", "-const count = 1;", "+const count = 2;", " export default count;"].join("\n"),
  },
];

/** A promise that settles once the highlighter has landed, whether it already had or not. */
const highlighted = (): Promise<void> =>
  new Promise((resolve) => {
    if (!whenHighlighted(resolve)) resolve();
  });

/** github-light-default's colour for a keyword, which `const` is and the rest of the line is not. */
const KEYWORD = "#cf222e";

test("a code line's tokens are drawn in their theme colour once the highlighter lands", async () => {
  const screen = show({ files: SYNTAX });
  // The first frame asked for the file's tokens; this is the frame it asked for, once they landed.
  await highlighted();
  screen.draw();

  const added = screen.app.find("+const count = 2;")!;
  expect(screen.app.cell(added.x + 1, added.y).fg).toBe(KEYWORD);
  // The line carries the added band, as GitHub's diff does; the tokens go on top of it.
  expect(screen.app.cell(added.x + 1, added.y).bg).toBe(LIGHT.addBg);

  // The removed line is the old file's, and the line's last punctuation keeps the theme's plain ink.
  const gone = screen.app.find("-const count = 1;")!;
  expect(screen.app.cell(gone.x + 1, gone.y).fg).toBe(KEYWORD);
  expect(screen.app.cell(gone.x + 16, gone.y).fg).toBe("#1f2328");
});

test("a focused code line keeps the band under its tokens", async () => {
  const screen = show({ files: SYNTAX });
  await highlighted();
  screen.press("tab", "j", "j", "j");

  const y = screen.bandRow();
  const line = screen.draw()[y] ?? "";
  expect(line).toContain("+const count = 2;");
  const x = line.indexOf("+const count = 2;") + 1;
  expect(screen.app.cell(x, y).fg).toBe(KEYWORD);
  expect(screen.app.cell(x, y).bg).toBe(LIGHT.focusBg);
});

test("with no selection the cursor's row keeps the focus band, not the Comments' yellow", async () => {
  const screen = show({ files: SYNTAX });
  await highlighted();
  screen.press("tab", "j", "j", "j");

  const y = screen.bandRow();
  const line = screen.draw()[y] ?? "";
  expect(line).toContain("+const count = 2;");
  const x = line.indexOf("+const count = 2;") + 1;
  // Blue keeps meaning "where I am" while no selection holds the row.
  expect(screen.app.cell(x, y).bg).toBe(LIGHT.focusBg);
  expect(screen.app.cell(x, y).bg).not.toBe(LIGHT.selectCursorBg);
});

test("a token is drawn in the colour of the scheme the terminal is on", async () => {
  usePalette(DARK);
  try {
    const screen = show({ files: SYNTAX });
    await highlighted();
    screen.draw();
    const added = screen.app.find("+const count = 2;")!;
    // github-dark-default's keyword, where the light page draws the same cell in github-light-default's.
    expect(screen.app.cell(added.x + 1, added.y).fg).toBe("#ff7b72");
  } finally {
    usePalette(LIGHT);
  }
});

test("a code line whose path nothing highlights keeps the ink its side of the patch gives it", () => {
  const screen = show({
    files: [{ path: "notes/todo.unknownext", additions: 1, deletions: 0, patch: "@@ -0,0 +1,1 @@\n+const count = 2;" }],
  });
  const added = screen.app.find("+const count = 2;")!;
  expect(screen.app.cell(added.x + 1, added.y).fg).toBe(LIGHT.tone.ok);
});

/** One file whose only line is longer than the pane, so `w` puts its rest on the row below. */
const WRAPPED: ChangedFile[] = [
  {
    path: "src/label.ts",
    additions: 1,
    deletions: 0,
    patch: ["@@ -0,0 +1,1 @@", `+const label = "${"word ".repeat(20).trim()}";`].join("\n"),
  },
];

test("a wrapped line's tokens are on the row the characters they cover are on", async () => {
  const screen = show({ files: WRAPPED });
  await highlighted();
  screen.press("w");
  screen.draw();

  const start = screen.app.find("+const label")!;
  // The first row opens the line, so it starts with the keyword; the row under it starts inside the
  // string the wrap cut, and takes the string's colour, not the colour of a word.
  expect(screen.app.cell(start.x + 1, start.y).fg).toBe(KEYWORD);
  expect(screen.app.cell(start.x + 1, start.y + 1).fg).toBe("#0a3069");
});

test("in Split, each half is drawn with the tokens of the side of the patch it shows", async () => {
  const screen = show({ columns: 200, files: SYNTAX });
  await highlighted();
  screen.draw();
  expect(screen.view.showsSplit).toBe(true);

  // The removal is the left half of the row and the addition the right one, each in the tokens of
  // its own file: the same code, so the same colours.
  const gone = screen.app.find("-const count = 1;")!;
  const added = screen.app.find("+const count = 2;")!;
  expect(added.y).toBe(gone.y);
  expect(added.x).toBeGreaterThan(gone.x);
  expect(screen.app.cell(gone.x + 1, gone.y).fg).toBe(KEYWORD);
  expect(screen.app.cell(added.x + 1, added.y).fg).toBe(KEYWORD);
});

test("a sideways-scrolled line takes its tokens from where it now starts", async () => {
  const screen = show({ files: WRAPPED });
  await highlighted();
  screen.press("tab", "l", "l");

  // The line is cut 16 columns in, inside the string: the mark says so, and the cells after it are
  // the string's colour, which only a cut that moved the tokens with it gets right.
  const lines = screen.draw();
  const y = lines.findIndex((line) => line.includes("«"));
  const line = lines[y] ?? "";
  expect(line).not.toContain("const label");
  expect(screen.app.cell(line.indexOf("«") + 1, y).fg).toBe("#0a3069");
});

/** One tab-indented Go line: its tab keeps its four cells, and its tokens keep their colours. */
const TABBED: ChangedFile[] = [
  {
    path: "main.go",
    additions: 1,
    deletions: 0,
    patch: ['@@ -0,0 +1,1 @@', '+\treturn "x" // y'].join("\n"),
  },
];

test("a tab draws as a dim arrow and three spaces in four cells", async () => {
  const screen = show({ files: TABBED, remembered: { tree: "hidden", view: "stacked" } });
  await highlighted();
  screen.draw();
  const keyword = screen.app.find("return \"x\"")!;
  const arrow = screen.app.cell(keyword.x - 4, keyword.y);
  expect(arrow.text).toBe(NF.tab);
  expect(arrow.dim).toBe(true);
  expect(arrow.fg).toBe("default");
  expect(arrow.bg).toBe(LIGHT.addBg);
  for (let cell = 3; cell >= 1; cell--) {
    const space = screen.app.cell(keyword.x - cell, keyword.y);
    expect(space.text).toBe(" ");
    expect(space.bg).toBe(LIGHT.addBg);
  }
  expect(screen.app.cell(keyword.x, keyword.y).fg).toBe(KEYWORD);
  expect(screen.app.cell(keyword.x, keyword.y).dim).toBe(false);
  expect(screen.app.cell(keyword.x + 7, keyword.y).fg).toBe("#0a3069");
});

test("a tab takes four cells wherever it sits, not the next tab stop", () => {
  const files: ChangedFile[] = [{ path: "main.go", additions: 1, deletions: 0, patch: "@@ -0,0 +1,1 @@\n+a\tb\tc" }];
  const screen = show({ files, first: "main.go", remembered: { tree: "hidden", view: "stacked" } });
  const row = at(screen.diff(), `a${NF.tab}`);
  expect(screen.diff()[row]!.slice(11).trimEnd()).toBe(`a${NF.tab}   b${NF.tab}   c`);
});

test("a tab draws as a dim arrow in both of Split's cells, on each side's band", () => {
  const files: ChangedFile[] = [
    {
      path: "main.go",
      additions: 1,
      deletions: 1,
      patch: ['@@ -1,1 +1,1 @@', '-\treturn "x"', '+\treturn "y"'].join("\n"),
    },
  ];
  const screen = show({ columns: 160, area: 120, files, first: "main.go", remembered: { tree: "hidden", view: "split" } });
  expect(screen.view.showsSplit).toBe(true);
  const gone = screen.app.find("return \"x\"")!;
  const added = screen.app.find("return \"y\"")!;
  expect(added.y).toBe(gone.y);
  const oldArrow = screen.app.cell(gone.x - 4, gone.y);
  const newArrow = screen.app.cell(added.x - 4, added.y);
  expect(oldArrow.text).toBe(NF.tab);
  expect(oldArrow.dim).toBe(true);
  expect(oldArrow.bg).toBe(LIGHT.delBg);
  expect(newArrow.text).toBe(NF.tab);
  expect(newArrow.dim).toBe(true);
  expect(newArrow.bg).toBe(LIGHT.addBg);
});

test("a tab-indented line keeps its tokens with wrap on", async () => {
  const screen = show({ files: TABBED });
  await highlighted();
  screen.press("w");
  expect(screen.view.wrap).toBe(true);

  const keyword = screen.app.find("return \"x\"")!;
  // The tab keeps its four cells, and the row still starts at the keyword's own column.
  expect(screen.app.cell(keyword.x - 4, keyword.y).text).toBe(NF.tab);
  expect(screen.app.cell(keyword.x - 4, keyword.y).dim).toBe(true);
  expect(screen.app.cell(keyword.x, keyword.y).fg).toBe(KEYWORD);
  // The string two cells later is the string's colour, not the keyword's and not the line's ink.
  expect(screen.app.cell(keyword.x + 7, keyword.y).fg).toBe("#0a3069");
});

/** One tab-indented TypeScript line long enough to wrap, like WRAPPED but with a tab at its head. */
const TAB_WRAPPED: ChangedFile[] = [
  {
    path: "src/tab.ts",
    additions: 1,
    deletions: 0,
    patch: ["@@ -0,0 +1,1 @@", `+\tconst label = "${"word ".repeat(20).trim()}";`].join("\n"),
  },
];

test("a wrapped row may break after a tab's cells, and tokens keep their colours on both rows", async () => {
  const screen = show({ columns: 30, rows: 8, files: TAB_WRAPPED, first: "src/tab.ts", remembered: { tree: "hidden", view: "stacked" } });
  await highlighted();
  screen.press("w");
  expect(screen.view.wrap).toBe(true);

  const keyword = screen.app.find("const label")!;
  const arrow = screen.app.cell(keyword.x - 4, keyword.y);
  expect(arrow.text).toBe(NF.tab);
  expect(arrow.dim).toBe(true);
  expect(screen.app.cell(keyword.x, keyword.y).fg).toBe(KEYWORD);
  // The row under it starts inside the string, and takes the string's colour rather than the
  // keyword's or the line's own ink.
  expect(screen.app.cell(keyword.x - 4, keyword.y + 1).fg).toBe("#0a3069");
});

/** One tab in the middle of a long line: scrolling to column 8 lands inside its four cells. */
const SCROLLED_TAB: ChangedFile[] = [
  {
    path: "src/tabscroll.ts",
    additions: 1,
    deletions: 0,
    patch: ["@@ -0,0 +1,1 @@", "+abcdef\tghijklmnopqrstuvwxyz0123456789"].join("\n"),
  },
];

test("a sideways scroll cuts inside a tab's cells and counts it as four", () => {
  // 30 columns of pane, less a border each side, less the gutter and its marker: 17 of code.
  const screen = show({ columns: 30, rows: 8, files: SCROLLED_TAB, first: "src/tabscroll.ts", remembered: { tree: "hidden", view: "stacked" } });
  const first = at(screen.diff(), "abcdef");
  const code = (): string => screen.diff()[first]!.slice(11);
  expect(code()).toBe(`abcdef${NF.tab}   ghijkl»`);

  // The tab starts at column 6 and takes cells 6 to 9: column 8 shows only its two spaces, no arrow.
  screen.press("l");
  expect(screen.view.left).toBe(8);
  expect(code()).toBe("«  ghijklmnopqrs»");
  expect(code()).not.toContain(NF.tab);

  // The tab's four cells are part of the line's scroll range: its end is at column 40, so 24 is the
  // furthest left the 17 code columns scroll, not the 21 a one-cell tab would give.
  screen.press("l", "l", "l");
  expect(screen.view.left).toBe(24);
  expect(code()).toBe("«uvwxyz0123456789");
});

test("an added and a removed line take their band and gutter tint under the tokens", async () => {
  for (const view of ["stacked", "split"] as const) {
    const screen = show({ files: SYNTAX, remembered: { view } });
    await highlighted();
    screen.draw();

    const added = screen.app.find("+const count = 2;")!;
    const gone = screen.app.find("-const count = 1;")!;
    // The code's own colour sits on top of the band, on both lines.
    expect(screen.app.cell(added.x + 1, added.y).fg).toBe(KEYWORD);
    expect(screen.app.cell(added.x + 1, added.y).bg).toBe(LIGHT.addBg);
    expect(screen.app.cell(gone.x + 1, gone.y).fg).toBe(KEYWORD);
    expect(screen.app.cell(gone.x + 1, gone.y).bg).toBe(LIGHT.delBg);
    // The number gutter of a changed line takes the stronger tint of the same hue.
    expect(screen.app.cell(added.x - 2, added.y).bg).toBe(LIGHT.addNumberBg);
    expect(screen.app.cell(gone.x - 2, gone.y).bg).toBe(LIGHT.delNumberBg);

    // The band runs to the pane's edge: Stacked's right one, or Split's divider, which the removal
    // sits left of.
    if (view === "stacked") expect(screen.app.cell(118, added.y).bg).toBe(LIGHT.addBg);
    else {
      expect(screen.app.cell(118, added.y).bg).toBe(LIGHT.addBg);
      // The removal sits in the left half, so its band runs to the divider the pair shares.
      const divider = (screen.draw()[gone.y] ?? "").lastIndexOf(DIVIDER, added.x);
      expect(screen.app.cell(divider - 1, gone.y).bg).toBe(LIGHT.delBg);
    }

    // A context line has no band at all.
    const context = screen.app.find("export default count;")!;
    expect(screen.app.cell(context.x + 1, context.y).bg).toBe("default");
  }
});

test("a wrapped added line keeps its band on the row it continues on", async () => {
  const screen = show({ files: WRAPPED, remembered: { view: "stacked" } });
  await highlighted();
  screen.press("w");

  const start = screen.app.find("+const label")!;
  expect(screen.app.cell(start.x + 1, start.y + 1).bg).toBe(LIGHT.addBg);
});

test("a 10,000-line file's first frame tokenises only the rows it shows", async () => {
  // The grammar is warm, as it is after any Diff of the same language, so the lines read are this
  // change's and not Shiki's load.
  const warm = show({ files: SYNTAX });
  await highlighted();
  warm.draw();

  const rows = Array.from({ length: 10_000 }, (_unused, at) => `+export function f${at}(a: number): string { return "${at}" + a; }`);
  const files: ChangedFile[] = [
    { path: "generated/big.ts", additions: 1, deletions: 0, patch: [`@@ -0,0 +1,${rows.length} @@`, ...rows].join("\n") },
  ];

  // What the frame cost is the lines it read, which is what made the first frame three seconds: a
  // clock would only say how fast this machine is.
  const before = tokenisedLines();
  const screen = show({ files });
  screen.draw();
  const read = tokenisedLines() - before;

  expect(read).toBeGreaterThan(0);
  expect(read).toBeLessThanOrEqual(FRAME_LINES);
  // The file's own rows, not the 10,000 it holds: the pane it opened on says how many.
  expect(read).toBeLessThan(rows.length);
  expect(screen.draw().join("\n")).toContain("f0(");
});

test("jumping to the end of a huge hunk leaves the frame bounded, and the rest arrives by redraw", async () => {
  // The grammar is warm, as it is after any Diff of the same language, so the lines read are this
  // change's and not Shiki's load.
  const warm = show({ files: SYNTAX });
  await highlighted();
  warm.draw();

  const rows = Array.from({ length: 1_000 }, (_unused, at) => `+export function f${at}(a: number): string { return "${at}" + a; }`);
  const screen = show({
    files: [{ path: "generated/big.ts", additions: 1, deletions: 0, patch: [`@@ -0,0 +1,${rows.length} @@`, ...rows].join("\n") }],
  });
  screen.press("tab");
  screen.draw();

  // The pane's own rows need the 990 above them to read first: the frame reads its budget and asks
  // to be drawn again instead of waiting for the whole hunk.
  const before = tokenisedLines();
  screen.app.press("G");
  const read = tokenisedLines() - before;

  // A frame the tui composes twice (it learns the focus on the first pass) reads two budgets; one
  // that draws a whole 1,000-line hunk would read a thousand.
  expect(read).toBeGreaterThan(0);
  expect(read).toBeLessThanOrEqual(2 * FRAME_LINES);
  expect(screen.app.find("f999(")).not.toBeNull();
  // The frames after it are what colour the line it jumped to, a piece at a time.
  let last = screen.app.find("f999(")!;
  for (let frame = 0; frame < FRAME_LINES && screen.app.cell(last.x - 16, last.y).fg !== KEYWORD; frame++) {
    screen.app.settle();
    last = screen.app.find("f999(")!;
  }
  expect(screen.app.cell(last.x - 16, last.y).fg).toBe(KEYWORD);
  expect(tokenisedLines() - before).toBeGreaterThan(FRAME_LINES);
});

/** One Markdown file GitHub sends as a single hunk of added lines: every row a heading, so which rows
 * the frame read is the colour of any row's first cell. */
const markdownHunk = (rows: number): ChangedFile[] => [
  {
    path: "notes/SKILL.md",
    additions: rows,
    deletions: 0,
    patch: [`@@ -0,0 +1,${rows} @@`, ...Array.from({ length: rows }, (_unused, at) => `+## Step ${at + 1}`)].join("\n"),
  },
];

/** github-light-default's heading colour: what `##` gives its line, and what the added-line tone is not. */
const HEADING = "#0550ae";

test("a heading past the first frame's reach is coloured by the redraws, with no further key", async () => {
  const screen = show({ files: markdownHunk(400) });
  await highlighted();
  screen.press("tab");

  // The cursor to the last row: the pane's bottom is far past what one frame may read.
  screen.app.press("G");
  expect(screen.app.find("## Step 400")).not.toBeNull();

  // No key from here on: only the draws the frame asked for itself.
  const last = () => screen.app.find("## Step 400")!;
  for (let frame = 0; frame < FRAME_LINES && screen.app.cell(last().x, last().y).fg !== HEADING; frame++) {
    screen.app.settle();
  }
  expect(screen.app.cell(last().x, last().y).fg).toBe(HEADING);
});

test("a pane taller than one frame's budget fills to its last row through the redraws alone", async () => {
  const rows = 400;
  // A screen tall enough that the pane's last row is past what one frame may read.
  const screen = show({ files: markdownHunk(rows), rows: 203 });
  await highlighted();
  screen.draw();

  /** The last heading the pane draws: its row, and the column of the `#` the heading's colour is on. */
  const bottom = (): { at: number; row: number } => {
    const lines = screen.app.screen();
    for (let row = lines.length - 1; row >= 0; row--) {
      const at = lines[row]!.indexOf("## Step");
      if (at >= 0) return { at, row };
    }
    throw new Error(`no heading on this screen:\n${lines.join("\n")}`);
  };
  const first = bottom();
  // The pane reaches past one frame's reading budget, which is what makes the last rows wait.
  expect(first.row).toBeGreaterThan(FRAME_LINES);

  for (let frame = 0; frame < FRAME_LINES && screen.app.cell(first.at, first.row).fg !== HEADING; frame++) {
    screen.app.settle();
  }
  const filled = bottom();
  expect(filled.row).toBe(first.row);
  expect(screen.app.cell(filled.at, filled.row).fg).toBe(HEADING);
});
