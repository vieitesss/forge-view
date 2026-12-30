import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestApp } from "tui";

import { EPOCH, fakeClock, type FakeClock } from "../fake-clock.ts";
import type { ChangedFile, Commit, FullItem, ItemDetail, ReviewThread } from "../github/index.ts";
import { BASE_ANCHOR, createNote, reply, resolveNote, type NewNote, type Note } from "../notes.ts";
import { pullRequestSubject } from "../repo-id.ts";
import { openStore, type Store } from "../store/index.ts";
import { createNoticeSlot, screenStack } from "./app.ts";
import { DIFF_TREE_SETTING, DIFF_VIEW_SETTING } from "./diff-view.ts";
import { itemScreen } from "./item-view.ts";
import { click, wheel } from "./mouse-testing.ts";
import { DARK, LIGHT, usePalette } from "./palette.ts";
import { PRINTABLE } from "./printable.ts";
import type { Screen } from "./screen.ts";

/** Each test draws in the light scheme, whatever one it switched to. */
afterEach(() => usePalette(LIGHT));

/** The store files the tests below open, each removed with the directory it sits in. */
const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A store path no other test holds, in a directory of its own: a second open store on it is the
 * other process `fv` is. */
const storePath = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "forge-view-diff-notes-"));
  scratch.push(dir);
  return join(dir, "forge-view.db");
};

const REPO = "acme/busy";
const NUMBER = 7;
const SUBJECT = pullRequestSubject(REPO, NUMBER);
const HEAD = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
/** The commit a later push leaves the PR's head at. */
const NEXT_HEAD = "b2c3d4e5f60718293a4b5c6d7e8f90123456789";

const MINUTE = 60_000;
const ago = (ms: number): string => new Date(EPOCH - ms).toISOString();

const pr = (extra: Partial<FullItem> = {}): FullItem => ({
  repo: REPO,
  number: NUMBER,
  kind: "pr",
  title: "Fix the thing",
  state: "OPEN",
  author: "owner",
  url: `https://github.com/${REPO}/pull/${NUMBER}`,
  updatedAt: ago(6 * MINUTE),
  body: "Body of the PR",
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  labels: [],
  links: [],
  bodyHTML: "",
  ...extra,
});

const commit = (oid: string): Commit => ({
  oid,
  abbreviatedOid: oid.slice(0, 7),
  headline: "Fix the thing",
  author: "owner",
  committedDate: ago(6 * MINUTE),
  url: `https://github.com/${REPO}/commit/${oid}`,
});

/** The patch every test places Comments against: `same line` is context, then a removal, then two
 * additions, so both sides have numbered rows to anchor to. */
const PATCH = ["@@ -1,3 +1,4 @@", " same line", "-old line", "+new line", "+extra line"].join("\n");

const changed = (path: string, patch: string | null): ChangedFile => ({ path, additions: 1, deletions: 1, patch });

/** A patch whose `+extra line` the later push rewrote: the Note on it no longer stands there. */
const REWRITTEN = ["@@ -1,3 +1,4 @@", " same line", "-old line", "+new line", "+rewritten line"].join("\n");

/** A patch that adds a line under `+extra line`, leaving every row above it where it was. */
const APPENDED = ["@@ -1,3 +1,5 @@", " same line", "-old line", "+new line", "+extra line", "+one more line"].join("\n");

/** The PR's detail: one file, its patch, and the commit its head is at. */
const detail = (files: ChangedFile[] = [changed("src/claims.ts", PATCH)], extra: Partial<ItemDetail> = {}): ItemDetail => ({
  item: pr(),
  headRefName: null,
  headRefOid: null,
  baseRefName: null,
  isCrossRepository: false,
  viewerDidAuthor: false,
  copilot: null,
  reviewDecision: null,
  merge: null,
  comments: [],
  reviewThreads: [],
  reviews: [],
  checks: [],
  files,
  commits: [commit(HEAD)],
  ...extra,
});

/** A Note on the patch's `+extra line`, the row every test hangs a box under. */
const onExtra = (extra: Partial<NewNote> = {}): NewNote => ({
  subject: SUBJECT,
  anchor: HEAD,
  location: { path: "src/claims.ts", side: "new", firstLine: 3, lastLine: 3, lines: ["extra line"] },
  author: "owner",
  body: "Does this retry twice?",
  ...extra,
});

interface Page {
  app: ReturnType<typeof createTestApp>;
  store: Store;
  clock: FakeClock;
  /** A Note as the owner or an agent writes one into the store the page reads. */
  note: (extra?: Partial<NewNote>) => Note;
  /** Presses keys in order, then draws what they did. */
  press: (...keys: string[]) => void;
  /** The whole screen, one string per row. */
  screen: () => string[];
  /** A later push: the Store's detail replaced by `next`, as a refresh of the Item leaves it, and the
   * frame drawn again. */
  push: (next: ItemDetail) => void;
}

/**
 * The Item page on its Diff tab, over Home as `show` in `item-view-testing.ts` builds it: an in-memory
 * store on a fake clock, a poller that never reaches GitHub, and keys driven through the app.
 */
const show = (
  options: {
    columns?: number;
    rows?: number;
    view?: "split" | "stacked";
    tree?: "shown" | "hidden";
    detail?: ItemDetail;
    /** Where the store is kept: a file, so a second store can be another process on it. */
    path?: string;
  } = {},
): Page => {
  const clock = fakeClock();
  const store = openStore(options.path ?? ":memory:", clock);
  store.track(REPO);
  store.putSetting(DIFF_VIEW_SETTING, options.view ?? "stacked");
  store.putSetting(DIFF_TREE_SETTING, options.tree ?? "hidden");
  store.putItem(REPO, NUMBER, options.detail ?? detail());
  let redraw = (): void => {};
  const notices = createNoticeSlot();
  const page = itemScreen(
    {
      store,
      poller: {
        status: () => ({ repos: [], backedOffUntil: null }),
        refreshItem: async () => false,
        refreshRepo: async () => {},
      },
      clock,
      open: () => {},
      redraw: () => redraw(),
      emitNotice: notices.emit,
      updateBranch: async () => ({ status: "updated" }),
    },
    REPO,
    NUMBER,
  );
  const home: Screen = {
    breadcrumb: () => ["Home"],
    draw: () => null,
    key: () => ({ kind: "push", screen: page }),
    hints: () => "",
    encode: () => ({ stack: { s: "home" }, panes: [] }),
    helpTitle: () => "",
    help: () => [],
  };
  const stack = screenStack(home, { quit: () => {}, clock, mouse: () => {}, notices });
  const app = createTestApp({ columns: options.columns ?? 100, rows: options.rows ?? 30, view: stack.view, keys: stack.key });
  redraw = () => app.frame.redraw();
  app.press("enter");
  // The Diff's tab, which is where the boxes are drawn.
  app.press("3");
  const settle = (): string[] => {
    app.frame.redraw();
    app.settle();
    return app.screen();
  };
  return {
    app,
    store,
    clock,
    note: (extra = {}) => {
      const write = createNote(store, onExtra(extra));
      if (write.outcome !== "written") throw new Error(`the Note was ${write.outcome}`);
      return write.note;
    },
    press: (...keys: string[]) => {
      for (const key of keys) app.press(key);
      settle();
    },
    screen: settle,
    push: (next) => {
      store.putItem(REPO, NUMBER, next);
      settle();
    },
  };
};

/** Where the first row holding `text` is, or -1 when nothing holds it. */
const at = (lines: string[], text: string): number => lines.findIndex((line) => line.includes(text));

/** The columns of a row's gutter, read off the column its code starts at: the blank cell between the
 * line numbers and the sign, and the sign after it, which stand two and one columns to its left. */
const gutterOf = (page: Page, text: string): { y: number; mark: number; sign: number } => {
  page.screen();
  const found = page.app.find(text);
  if (found === null) throw new Error(`${text} is not on the screen`);
  return { y: found.y, mark: found.x - 2, sign: found.x - 1 };
};

/** Every column of screen row `y` that shows the box's mark. */
const marksOn = (page: Page, y: number): number[] => {
  const columns: number[] = [];
  const line = page.screen()[y] ?? "";
  for (let x = 0; x < line.length; x++) if (page.app.cell(x, y).text === "▐") columns.push(x);
  return columns;
};

test("a Note is a box under the last row of its range, saying who wrote it and what it says", () => {
  const page = show();
  page.note();

  const lines = page.screen();
  const row = at(lines, "extra line");

  // Nothing of the Note stands above the row it is about; the box follows it directly.
  expect(at(lines, "you")).toBeGreaterThan(row);
  expect(at(lines, "Does this retry twice?")).toBeGreaterThan(at(lines, "you"));
  expect(lines[row + 1]).toContain("╭─");
  expect(lines[at(lines, "you")]).toContain("you · just now");
  expect(lines[at(lines, "Does this retry twice?")]).toContain("Does this retry twice?");
  // The box closes under its body.
  expect(lines[at(lines, "Does this retry twice?") + 1]).toContain("╰─");
});

test("a covered line carries the yellow mark before its sign, on the row's own band", () => {
  const page = show();
  page.note();
  page.note({
    location: { path: "src/claims.ts", side: "new", firstLine: 2, lastLine: 2, lines: ["new line"] },
    body: "A Note on one line.",
  });

  // Both covered rows say so in the blank cell between their numbers and their sign.
  const added = gutterOf(page, "new line");
  expect(page.app.cell(added.mark, added.y).text).toBe("▐");
  expect(page.app.cell(added.mark, added.y).fg).toBe(LIGHT.noteMark);
  // The mark sits on the row's added band, so it reads as a yellow strip against it, and the sign keeps
  // its own character and band.
  expect(page.app.cell(added.mark, added.y).bg).toBe(LIGHT.addBg);
  expect(page.app.cell(added.sign, added.y).text).toBe("+");
  expect(page.app.cell(added.sign, added.y).bg).toBe(LIGHT.addBg);
  expect(marksOn(page, gutterOf(page, "extra line").y)).toHaveLength(1);

  // The context row above them is not part of either Note: no mark, and no mark colour.
  const plain = gutterOf(page, "same line");
  expect(page.app.cell(plain.mark, plain.y).text).not.toBe("▐");
  expect(page.app.cell(plain.mark, plain.y).fg).not.toBe(LIGHT.noteMark);
  expect(marksOn(page, plain.y)).toEqual([]);
});

test("in Split the box spans the pane, under the pair its range ends on", () => {
  const page = show({ view: "split", columns: 160 });
  page.note();

  const lines = page.screen();
  const pair = at(lines, "extra line");
  // The box opens on the row under the pair whose new side ends the range, and runs the pane's whole
  // width rather than the half the pair's new side has.
  expect(lines[pair + 1]).toContain("╭");
  const opened = lines[pair + 1] ?? "";
  expect(opened.lastIndexOf("╮") - opened.indexOf("╭")).toBeGreaterThan(80);
});

test("in Split the mark sits in the half the Note is on", () => {
  const page = show({ view: "split", columns: 160 });
  page.note({
    anchor: BASE_ANCHOR,
    location: { path: "src/claims.ts", side: "old", firstLine: 2, lastLine: 2, lines: ["old line"] },
    body: "On the old side.",
  });

  // The pair's left cell is the old file's, and the Note was written on it.
  const old = gutterOf(page, "old line");
  expect(page.app.cell(old.mark, old.y).text).toBe("▐");
  expect(page.app.cell(old.mark, old.y).fg).toBe(LIGHT.noteMark);
  // The right cell shows the addition, which the Note is not on: the row carries the one mark.
  expect(marksOn(page, old.y)).toEqual([old.mark]);
});

test("line numbers past 9999 keep every digit in the gutter, in Stacked and Split", () => {
  const numbered = ["@@ -10000,2 +10000,2 @@", " same line", "-old line", "+new line"].join("\n");
  for (const view of ["stacked", "split"] as const) {
    const page = show({ detail: detail([changed("src/claims.ts", numbered)]), view });
    page.note(on(10001, ["new line"], "On the added line"));

    // The row's new number keeps all five digits; the Comment mark sits in its own gutter column next
    // to the sign, never over the number.
    const gutter = gutterOf(page, "new line");
    const digits = [0, 1, 2, 3, 4].map((at) => page.app.cell(gutter.mark - 5 + at, gutter.y).text).join("");
    expect(digits).toBe("10001");
    expect(page.app.cell(gutter.mark, gutter.y).text).toBe("▐");
    expect(page.app.cell(gutter.sign, gutter.y).text).toBe("+");
  }
});

test("the cursor lands on a box, and space folds it to one row and unfolds it again", () => {
  const page = show();
  page.note();

  // G puts the cursor on the last line, which is the Note's box.
  page.press("G");
  page.press(" ");
  const folded = page.screen();
  expect(at(folded, "▸ you · just now · Does this retry twice?")).toBeGreaterThan(0);
  expect(folded.join("\n")).not.toContain("╰─");
  expect(at(folded, "╭─")).toBe(-1);

  // The box gives every entry back, and its rules with them.
  page.press(" ");
  const opened = page.screen();
  expect(at(opened, "you · just now")).toBeGreaterThan(0);
  expect(opened.join("\n")).toContain("╰─");
  expect(at(opened, "Does this retry twice?")).toBeGreaterThan(at(opened, "you · just now"));
});

test("a resolved Note starts folded, and space reads it", () => {
  const page = show();
  const note = page.note();
  resolveNote(page.store, note.id);

  const folded = page.screen();
  expect(at(folded, "▸ you · just now · resolved · Does this retry twice?")).toBeGreaterThan(0);
  expect(folded.join("\n")).not.toContain("╰─");

  // Every box, resolved or not, reads when the owner says so.
  page.press("G");
  page.press(" ");
  const opened = page.screen();
  expect(opened.join("\n")).toContain("you · just now · resolved");
  expect(opened.join("\n")).toContain("╰─");
});

test("a resolved box marks its lines only once it is unfolded", () => {
  const page = show();
  const note = page.note();
  resolveNote(page.store, note.id);

  // Folded, the finished conversation leaves the gutter alone.
  page.screen();
  expect(marksOn(page, gutterOf(page, "extra line").y)).toEqual([]);

  // Unfolded, it marks its lines again, so the box and its lines agree.
  page.press("G", " ");
  const unfolded = gutterOf(page, "extra line");
  expect(page.app.cell(unfolded.mark, unfolded.y).text).toBe("▐");
  expect(page.app.cell(unfolded.mark, unfolded.y).fg).toBe(LIGHT.noteMark);
});

/** A GitHub Comment on the patch's `+extra line`: its first comment and the replies under it. */
const thread = (extra: Partial<ReviewThread> = {}): ReviewThread => ({
  resolved: false,
  outdated: false,
  path: "src/claims.ts",
  line: 3,
  originalLine: 3,
  startLine: null,
  originalStartLine: null,
  diffSide: "RIGHT",
  originalCommit: HEAD,
  comments: [
    {
      author: "rev",
      body: "This drops the retry.",
      bodyHTML: "",
      createdAt: ago(2 * MINUTE),
      url: "https://github.com/acme/busy/pull/7#discussion_r1",
      path: "src/claims.ts",
      line: 3,
      reviewId: "R1",
    },
    {
      author: "owner",
      body: "It does, on purpose.",
      bodyHTML: "",
      createdAt: ago(MINUTE),
      url: "https://github.com/acme/busy/pull/7#discussion_r2",
      path: "src/claims.ts",
      line: 3,
      reviewId: "R1",
    },
  ],
  ...extra,
});

test("a GitHub Comment is a box marked GitHub, with every reply under it", () => {
  const page = show({ detail: detail(undefined, { reviewThreads: [thread()] }) });

  const lines = page.screen();
  expect(at(lines, "╭─")).toBeGreaterThan(at(lines, "extra line"));
  const rev = at(lines, "rev · 2m ago · GitHub");
  expect(rev).toBeGreaterThan(-1);
  expect(lines[rev]).toContain("rev · 2m ago · GitHub");
  expect(lines.findIndex((line, i) => i > rev && line.includes("This drops the retry."))).toBeGreaterThan(rev);
  const you = at(lines, "you · 1m ago");
  expect(you).toBeGreaterThan(-1);
  expect(lines[you]).toContain("you · 1m ago");
  expect(lines.findIndex((line, i) => i > you && line.includes("It does, on purpose."))).toBeGreaterThan(you);
  // One box: the reply is an entry inside it, under the same rules.
  expect(lines.join("\n").match(/╭/g)?.length).toBe(1);
  expect(lines.join("\n").match(/╰/g)?.length).toBe(1);
});

test("a resolved GitHub Comment starts folded, as GitHub folds it", () => {
  const page = show({ detail: detail(undefined, { reviewThreads: [thread({ resolved: true })] }) });

  const folded = page.screen();
  expect(at(folded, "▸ rev · 2m ago · resolved · GitHub · This drops the retry.")).toBeGreaterThan(0);

  page.press("G");
  page.press(" ");
  expect(page.screen().join("\n")).toContain("It does, on purpose.");
});

test("an outdated GitHub Comment is drawn in the Outdated section, marked GitHub, with its path and lines", () => {
  const page = show({ detail: detail(undefined, { reviewThreads: [thread({ outdated: true, line: null })] }) });

  const lines = page.screen();
  const section = at(lines, "Outdated");
  expect(section).toBeGreaterThan(at(lines, "extra line"));
  // A GitHub Comment has no code of its own to quote back: its path and lines stand where a Note's code
  // would, and the box under it is marked GitHub as the inline one is.
  expect(at(lines, "src/claims.ts · line 3")).toBeGreaterThan(section);
  const rev = at(lines, "rev · 2m ago · GitHub");
  expect(at(lines, "src/claims.ts · line 3")).toBeLessThan(rev);
  expect(lines[rev]).toContain("rev · 2m ago · GitHub");
  expect(lines.findIndex((line, i) => i > section && line.includes("This drops the retry."))).toBeGreaterThan(section);
});

test("a Note's markdown body is drawn as markdown", () => {
  const page = show();
  page.note({ body: "- once\n- twice" });

  const lines = page.screen();
  expect(lines[at(lines, "• once")]).toContain("• once");
  expect(at(lines, "• twice")).toBeGreaterThan(at(lines, "• once"));
});

test("a reply an agent wrote appears on the next draw, leaving the cursor where the owner had it", () => {
  const page = show();
  const note = page.note();
  page.press("G");

  reply(page.store, note.id, "Twice, when the first is slow.", "agent");
  const lines = page.screen();
  expect(lines[at(lines, "agent · just now")]).toContain("agent · just now");
  expect(at(lines, "Twice, when the first is slow.")).toBeGreaterThan(at(lines, "agent · just now"));

  // The box grew under the cursor instead of the view being built again, so space still folds it.
  page.press(" ");
  expect(page.screen().join("\n")).not.toContain("Twice, when the first is slow.");
});

test("a reply another process wrote shows on the next draw", () => {
  const path = storePath();
  const page = show({ path });
  const note = page.note();
  page.press("G");

  // `fv note reply` writes through a store of its own, as a second process does: the draw that follows
  // reads the Notes the store holds now, not the ones it read when it built the view.
  const elsewhere = openStore(path);
  expect(reply(elsewhere, note.id, "Twice, when the first is slow.", "agent").outcome).toBe("written");
  elsewhere.close();

  const lines = page.screen();
  expect(at(lines, "Twice, when the first is slow.")).toBeGreaterThan(at(lines, "agent ·"));
});

test("a Note a later push made outdated moves to its file's Outdated section, with the code it was written on", () => {
  const page = show();
  page.note();
  // Before the push the Note stands inline, under the row it is about.
  expect(at(page.screen(), "Does this retry twice?")).toBeGreaterThan(at(page.screen(), "extra line"));

  page.push(detail([changed("src/claims.ts", REWRITTEN)], { commits: [commit(NEXT_HEAD)] }));

  const lines = page.screen();
  const section = at(lines, "Outdated");
  // The section comes last in the file's patch, and the box is under it, never inline.
  expect(section).toBeGreaterThan(at(lines, "rewritten line"));
  expect(at(lines, "Does this retry twice?")).toBeGreaterThan(section);
  // The code it was written on is quoted back on its own side's number, above the box.
  const quoted = at(lines, "extra line");
  expect(quoted).toBeGreaterThan(section);
  expect(quoted).toBeLessThan(at(lines, "Does this retry twice?"));
  expect(lines[quoted]).toMatch(/┃\s+3\s+extra line/);
  expect(lines[quoted + 1]).toContain("╭─");
});

test("a Note whose lines a later push left alone stays inline, and makes no section", () => {
  const page = show();
  page.note();
  page.push(detail([changed("src/claims.ts", APPENDED)], { commits: [commit(NEXT_HEAD)] }));

  const lines = page.screen();
  expect(at(lines, "Outdated")).toBe(-1);
  // The box still follows the row it is about, before the line the push added under it.
  expect(at(lines, "Does this retry twice?")).toBeGreaterThan(at(lines, "extra line"));
  expect(at(lines, "Does this retry twice?")).toBeLessThan(at(lines, "one more line"));
});

test("outdated Comments on a file the PR no longer changes get the Diff's own section, at the end", () => {
  const page = show();
  page.note();
  // The push drops the Note's file altogether: nothing of it is on the Diff to hang a section under.
  page.push(detail([changed("src/other.ts", ["@@ -1,2 +1,2 @@", "-gone line", "+kept line"].join("\n"))], { commits: [commit(NEXT_HEAD)] }));

  const lines = page.screen();
  const section = at(lines, "Outdated · files this PR no longer changes");
  expect(section).toBeGreaterThan(at(lines, "kept line"));
  // No header above names the file, so the box says its path and lines, and quotes its code.
  expect(at(lines, "src/claims.ts · line 3")).toBeGreaterThan(section);
  const quoted = at(lines, "extra line");
  expect(quoted).toBeGreaterThan(at(lines, "src/claims.ts · line 3"));
  expect(at(lines, "Does this retry twice?")).toBeGreaterThan(quoted);
});

/** A Note on one of the patch's rows, and the body the test reads it by. */
const on = (firstLine: number, lines: string[], body: string): Partial<NewNote> => ({
  location: { path: "src/claims.ts", side: "new", firstLine, lastLine: firstLine + lines.length - 1, lines },
  body,
});

/** A GitHub Comment whose first comment says `body`, as a test writes one over the fixture thread. */
const saying = (body: string, extra: Partial<ReviewThread> = {}): ReviewThread => {
  const base = thread(extra);
  return { ...base, comments: [{ ...base.comments[0]!, body }, ...base.comments.slice(1)] };
};

test("n and N walk every box of the Diff, inline and outdated, and stop at the ends", () => {
  const page = show({
    detail: detail(undefined, {
      // One GitHub Comment the head still shows, and one GitHub no longer places on the Diff.
      reviewThreads: [thread(), saying("Read this again.", { outdated: true, line: null, originalLine: 4 })],
    }),
  });
  page.note(on(2, ["new line"], "On the second row"));
  page.note(on(3, ["extra line"], "On the third row"));
  page.note(on(3, ["a line the head replaced"], "On code long gone"));

  /** The one box the frame draws folded, which is the box the cursor is on. */
  const folded = (): string => page.screen().find((line) => /▸ (you|rev) ·/.test(line)) ?? "";

  // From the top, n reaches the boxes in the Diff's own order: two inline, then the Outdated
  // section's. Space proves which one the cursor is on by folding it.
  page.press("n", " ");
  expect(folded()).toContain("On the second row");
  page.press(" ", "n", " ");
  expect(folded()).toContain("On the third row");
  page.press(" ", "n", " ");
  expect(folded()).toContain("This drops the retry.");
  page.press(" ", "n", " ");
  expect(folded()).toContain("On code long gone");
  page.press(" ", "n", " ");
  expect(folded()).toContain("Read this again.");

  // The last box is the end of the walk: n stays on it.
  page.press(" ", "n", " ");
  expect(folded()).toContain("Read this again.");

  // N walks the same boxes back, and the first is the end of the walk that way.
  page.press(" ", "N", " ");
  expect(folded()).toContain("On code long gone");
  page.press(" ", "N", " ");
  expect(folded()).toContain("This drops the retry.");
  page.press(" ", "N", " ");
  expect(folded()).toContain("On the third row");
  page.press(" ", "N", " ");
  expect(folded()).toContain("On the second row");
  page.press(" ", "N", " ");
  expect(folded()).toContain("On the second row");
});

test("n unfolds the file that holds the next box", () => {
  const page = show({ detail: detail([changed("src/claims.ts", PATCH), changed("src/other.ts", PATCH)]) });
  page.note({ ...on(3, ["extra line"], "On the other file"), location: { path: "src/other.ts", side: "new", firstLine: 3, lastLine: 3, lines: ["extra line"] } });

  // Folded from its header, the file's patch and the box under it are off the frame.
  page.press("]", " ");
  expect(page.screen().join("\n")).not.toContain("On the other file");

  // n opens the file it has to open to reach the box, and puts the cursor on it.
  page.press("n");
  expect(page.screen().join("\n")).toContain("On the other file");
  page.press(" ");
  expect(page.screen().join("\n")).toContain("▸ you · just now · On the other file");
});

test("the tree counts each file's open Notes beside its name, and only the Notes", () => {
  const page = show({ tree: "shown", detail: detail(undefined, { reviewThreads: [thread()] }) });
  // One Note the head still shows and one it made outdated: both are open.
  page.note(on(2, ["new line"], "On the second row"));
  page.note(on(3, ["a line the head replaced"], "On code long gone"));
  expect(at(page.screen(), "claims.ts · 2")).toBeGreaterThan(-1);

  const [first, second] = page.store.notesOn(SUBJECT);
  resolveNote(page.store, first!.id);
  expect(at(page.screen(), "claims.ts · 1")).toBeGreaterThan(-1);

  // A resolved Note and a GitHub Comment, open or not, are not what the count counts.
  resolveNote(page.store, second!.id);
  const lines = page.screen();
  expect(at(lines, "claims.ts")).toBeGreaterThan(-1);
  expect(at(lines, "claims.ts ·")).toBe(-1);
});

test("the Diff's tab counts the PR's open Notes, and says just Diff when there are none", () => {
  const page = show({ detail: detail(undefined, { reviewThreads: [thread()] }) });
  expect(at(page.screen(), "3 Diff")).toBeGreaterThan(-1);
  expect(at(page.screen(), "3 Diff ·")).toBe(-1);

  page.note(on(2, ["new line"], "On the second row"));
  page.note(on(3, ["extra line"], "On the third row"));
  expect(at(page.screen(), "3 Diff · 2")).toBeGreaterThan(-1);

  resolveNote(page.store, page.store.notesOn(SUBJECT)[0]!.id);
  expect(at(page.screen(), "3 Diff · 1")).toBeGreaterThan(-1);
});

test("n walks the boxes from the tree too, and leaves the tree on the file the box is in", () => {
  const page = show({
    tree: "shown",
    detail: detail([changed("src/claims.ts", PATCH), changed("src/other.ts", PATCH)]),
  });
  page.note({
    ...on(3, ["extra line"], "On the other file"),
    location: { path: "src/other.ts", side: "new", firstLine: 3, lastLine: 3, lines: ["extra line"] },
  });

  // `4` gives the tree the keys, and `n` reaches the box from there.
  page.press("4");
  page.press("n");
  expect(page.screen().join("\n")).toContain("On the other file");

  // And the tree's cursor went with it: still the tree's keys, `space` folds the file the box is in.
  page.press(" ");
  expect(page.screen().join("\n")).toContain("▸ src/other.ts");
  expect(page.screen().join("\n")).not.toContain("On the other file");
});

test("a Note resolved after it went outdated starts folded in its Outdated section", () => {
  const page = show();
  page.note(on(3, ["a line the head replaced"], "On code long gone"));
  resolveNote(page.store, page.store.notesOn(SUBJECT)[0]!.id);

  expect(page.screen().find((line) => /▸ you ·/.test(line)) ?? "").toContain("On code long gone");
});

/** A patch whose lines a test selects across: the context row, a removal, and the two additions. */
const SAME = "same line";

test("c writes a Note on the cursor's code row, and the box opens under it", () => {
  const page = show();
  // The cursor opens on the file's header: the hunk's header is under it, then the patch's rows.
  page.press("j", "j");
  page.press("c");

  // The composer stands over the whole Diff, titled with the line the Note will be written on, and
  // the footer says the three keys it answers.
  const writing = page.screen();
  expect(at(writing, `Note on src/claims.ts line 1`)).toBeGreaterThan(0);
  expect(writing.at(-1)).toContain("ctrl+s save");
  page.app.type("Retries twice");
  page.press("ctrl+s");

  const lines = page.screen();
  expect(page.store.notesOn(SUBJECT)[0]).toMatchObject({
    subject: SUBJECT,
    anchor: HEAD,
    location: { path: "src/claims.ts", side: "new", firstLine: 1, lastLine: 1, lines: [SAME] },
  });
  // The box opens under the row it was written on, by the author's head that says who wrote it.
  expect(lines[at(lines, SAME) + 1]).toContain("╭─");
  expect(at(lines, "Retries twice")).toBeGreaterThan(at(lines, SAME));
  expect(lines[at(lines, "you ·")]).toContain("you · just now");
  // The cursor sits on the new box: `space` folds it to the one row that names the Note and its body.
  page.press(" ");
  expect(page.screen().join("\n")).toContain("▸ you · just now · Retries twice");
});

test("at a narrow width the box's title keeps the line it is about, and gives way from the path's start", () => {
  const LONG = "hydrate-orchestrator/modules/hydrate.ts";
  const page = show({ columns: 80, detail: detail([changed(LONG, PATCH)]) });
  page.press("j", "j", "c");

  const title = page.screen().find((line) => line.includes("Note on")) ?? "";
  // The path is what gives way, from its start: the file's own name and the line the Note goes on are
  // the two things the title is there to say.
  expect(title).toContain("hydrate.ts line 1");
  expect(title).not.toContain("hydrate-orchestrator");
});

test("V selects the cursor's row, j takes it down, and c writes a Note on the range", () => {
  const page = show();
  page.press("j", "j", "V");
  page.press("j", "j");
  page.press("c");

  // The selection holds the context row, the removal and the addition the removal pairs with: a range
  // with an addition in it is read on the new side, and takes its numbers from it.
  expect(at(page.screen(), "Note on src/claims.ts lines 1–2")).toBeGreaterThan(0);
  page.app.type("All of them");
  page.press("ctrl+s");

  const lines = page.screen();
  expect(page.store.notesOn(SUBJECT)[0]?.location).toEqual({
    path: "src/claims.ts",
    side: "new",
    firstLine: 1,
    lastLine: 2,
    lines: [SAME, "new line"],
  });
  // Every row of the range carries the box's mark, and the box opens under the last of them.
  for (const row of [SAME, "new line"]) {
    const gutter = gutterOf(page, row);
    expect(page.app.cell(gutter.mark, gutter.y).text).toBe("▐");
    expect(page.app.cell(gutter.mark, gutter.y).fg).toBe(LIGHT.noteMark);
  }
  expect(lines[at(lines, "new line") + 1]).toContain("╭─");
  expect(at(lines, "All of them")).toBeGreaterThan(at(lines, "new line"));
});

test("a V selection paints its rows the selection yellow, and the cursor's row the full Sunflower", () => {
  const page = show();
  // From the context row down to the addition it pairs with: the removal and the addition are both
  // held, and the addition, where the keys end up, is the cursor's row.
  page.press("j", "j", "V", "j", "j");

  // The held rows are one yellow across the whole row: the numbers, the blank cell, the sign and the
  // code, over a removed line and a context one alike.
  for (const row of [SAME, "old line"]) {
    const code = page.app.find(row)!;
    for (const x of [code.x - 10, code.x - 2, code.x - 1, code.x]) expect(page.app.cell(x, code.y).bg).toBe(LIGHT.selectBg);
  }
  // The signs keep their characters, so a selected removed line still says how it changed.
  expect(page.app.cell(page.app.find("old line")!.x - 1, page.app.find("old line")!.y).text).toBe("-");
  expect(page.app.cell(page.app.find(SAME)!.x - 1, page.app.find(SAME)!.y).text).toBe(" ");

  // The cursor's row inside the selection is the full Sunflower, over its own added band.
  const cursor = page.app.find("new line")!;
  expect(page.app.cell(cursor.x, cursor.y).bg).toBe(LIGHT.selectCursorBg);
  expect(page.app.cell(cursor.x - 10, cursor.y).bg).toBe(LIGHT.selectCursorBg);
  expect(page.app.cell(cursor.x - 1, cursor.y).text).toBe("+");
});

test("on the dark page the selection's cursor row keeps the same Sunflower, in dark ink", () => {
  usePalette(DARK);
  const page = show();
  page.press("j", "j", "V", "j", "j");

  // Full Sunflower under the dark page's light ink would be unreadable, so the row takes dark ink:
  // its code and its line numbers alike.
  const ink = DARK.selectCursorInk!;
  const cursor = page.app.find("new line")!;
  expect(page.app.cell(cursor.x, cursor.y).bg).toBe(DARK.selectCursorBg);
  expect(page.app.cell(cursor.x, cursor.y).fg).toBe(ink);
  expect(page.app.cell(cursor.x - 3, cursor.y).bg).toBe(DARK.selectCursorBg);
  expect(page.app.cell(cursor.x - 3, cursor.y).fg).toBe(ink);

  // The rows it holds take the darker Sunflower step, and the ink the dark page draws, not the dark
  // ink of the cursor's row.
  const held = page.app.find("old line")!;
  expect(page.app.cell(held.x, held.y).bg).toBe(DARK.selectBg);
  expect(page.app.cell(held.x, held.y).fg).not.toBe(ink);
});

test("on the light page the Comment mark on a selection's cursor row is drawn in dark ink", () => {
  const page = show();
  page.note(on(2, ["new line", "extra line"], "Covers both lines."));
  // From the context row down to the last line the Note covers: the new line stays held and the
  // extra line, where the keys end up, is the cursor's row.
  page.press("j", "j", "V", "j", "j", "j");

  // On the selection's held row the mark keeps its Sunflower, as on every row that is not the
  // cursor's.
  const held = gutterOf(page, "new line");
  expect(page.app.cell(held.mark, held.y).text).toBe("▐");
  expect(page.app.cell(held.mark, held.y).bg).toBe(LIGHT.selectBg);
  expect(page.app.cell(held.mark, held.y).fg).toBe(LIGHT.noteMark);

  // The cursor's row paints the band in the mark's own yellow, so the mark takes the dark ink the
  // dark page uses there and stays visible.
  const cursor = gutterOf(page, "extra line");
  expect(page.app.cell(cursor.mark, cursor.y).text).toBe("▐");
  expect(page.app.cell(cursor.mark, cursor.y).bg).toBe(LIGHT.selectCursorBg);
  expect(page.app.cell(cursor.mark, cursor.y).fg).toBe("#1f2328");
});

test("esc returns the selection's rows to their own bands", () => {
  const page = show();
  page.press("j", "j", "V", "j", "j");
  page.press("escape");

  // The removed row is back on its own red band, and the cursor's row is the blue focus band again.
  const removed = page.app.find("old line")!;
  expect(page.app.cell(removed.x, removed.y).bg).toBe(LIGHT.delBg);
  const cursor = page.app.find("new line")!;
  expect(page.app.cell(cursor.x, cursor.y).bg).toBe(LIGHT.focusBg);

  // No cell of the page keeps either of the selection's yellows.
  const lines = page.screen();
  const yellows: [number, number][] = [];
  for (let y = 0; y < lines.length; y++)
    for (let x = 0; x < (lines[y]?.length ?? 0); x++)
      if (page.app.cell(x, y).bg === LIGHT.selectBg || page.app.cell(x, y).bg === LIGHT.selectCursorBg) yellows.push([x, y]);
  expect(yellows).toEqual([]);
});

test("a selection stops at the edge of the hunk that holds it", () => {
  const TWO_HUNKS = ["@@ -1,2 +1,2 @@", " one", "-two", "+TWO", "@@ -10,2 +10,2 @@", " ten", "+ELEVEN"].join("\n");
  const page = show({ detail: detail([changed("src/claims.ts", TWO_HUNKS)]) });
  // The first hunk's context row, then more `j` rows than the hunk has: the selection holds its own
  // hunk's rows and stops at the header of the next one.
  page.press("j", "j", "V");
  page.press("j", "j", "j", "j", "j");
  page.press("c");

  expect(at(page.screen(), "Note on src/claims.ts lines 1–2")).toBeGreaterThan(0);
  page.app.type("One hunk only");
  page.press("ctrl+s");

  const [note] = page.store.notesOn(SUBJECT);
  expect(note?.location.lastLine).toBe(2);
  expect(note?.location.lines).toEqual(["one", "TWO"]);
});

test("esc cancels the selection, and the esc after it is the Diff's way out", () => {
  const page = show();
  page.press("j", "j", "V");
  page.press("j", "j");
  page.press("escape");

  // The selection is gone and the page is not: `c` names the cursor's row alone.
  expect(page.screen()[0]).toContain("#7");
  page.press("c");
  expect(at(page.screen(), "Note on src/claims.ts line 2")).toBeGreaterThan(0);

  // The box goes on the first `esc`, and the Diff's own way out is the next one.
  page.press("escape");
  expect(at(page.screen(), "Note on src/claims.ts")).toBe(-1);
  page.press("escape");
  expect(page.screen()[0]).not.toContain("#7");
});

test("a key the Diff answers ends the selection it was pressed under", () => {
  const page = show();
  page.press("j", "j", "V");
  page.press("j", "j");

  // `s` is the Diff's own: the rows the selection held are not the rows it holds now, so `c` writes the
  // cursor's row alone. No list of cursor keys says which keys these are, so a key added to the Diff is
  // one of them the moment it answers.
  page.press("s");
  page.press("c");
  expect(at(page.screen(), "Note on src/claims.ts lines")).toBe(-1);
  expect(at(page.screen(), "Note on src/claims.ts line ")).toBeGreaterThan(0);
});

// `y` names the cursor's line and `h`/`l` look along the same rows from another column: none of them
// moves the cursor or re-lays the rows, so the selection they were pressed under still holds them.
for (const key of ["y", "o", "h", "l"]) {
  test(`${key} moves no row, so the selection it was pressed under stands`, () => {
    const page = show();
    page.press("j", "j", "V");
    page.press("j", "j");
    page.press(key);
    page.press("c");

    // The range the cursor took the selection to, not the cursor's row alone.
    expect(at(page.screen(), "Note on src/claims.ts lines 1–2")).toBeGreaterThan(0);
  });
}

test("a read that gives a box above the selection another row ends it", () => {
  // Five patch rows under a box that stands above them, so a row added to that box moves every picked
  // row down one: the indexes the selection holds would name its neighbours.
  const FIVE = ["@@ -1,4 +1,5 @@", " one", "-two", "+TWO", "+three", "+four"].join("\n");
  const path = storePath();
  const page = show({ detail: detail([changed("src/claims.ts", FIVE)]), path });
  const note = page.note({ location: { path: "src/claims.ts", side: "new", firstLine: 1, lastLine: 1, lines: ["one"] } });
  page.screen();

  // The last two rows are picked, and `c` says so: the range is lines 3–4, not the cursor's row alone.
  page.press("G", "V", "k");
  page.press("c");
  expect(at(page.screen(), "Note on src/claims.ts lines 3–4")).toBeGreaterThan(0);
  page.press("escape");

  // A second process replies to the Note above them: the next draw reads the boxes again and the box
  // takes one more row, so the rows the selection was made on are not the rows it would hold now.
  const elsewhere = openStore(path);
  expect(reply(elsewhere, note.id, "One more.", "agent").outcome).toBe("written");
  elsewhere.close();
  page.screen();

  // No selection names the rows now: `c` writes the cursor's row alone, never the range the reply
  // shifted under it.
  page.press("c");
  expect(at(page.screen(), "Note on src/claims.ts line 2")).toBeGreaterThan(0);
  expect(at(page.screen(), "Note on src/claims.ts lines")).toBe(-1);
});

test("in Split a range of removals alone is written on the old side, and one with an addition on the new", () => {
  // Two removals and one addition: the second removal is a pair whose right cell is the blank one.
  const REMOVED = ["@@ -1,3 +1,2 @@", " same line", "-gone one", "-gone two", "+added"].join("\n");
  const page = show({ view: "split", columns: 120, detail: detail([changed("src/claims.ts", REMOVED)]) });

  // The removal with no addition beside it is the fourth line: the header, the hunk, the pair of
  // context rows, then it.
  page.press("j", "j", "j", "j", "c");
  expect(at(page.screen(), "Note on src/claims.ts line 3")).toBeGreaterThan(0);
  page.app.type("Only removals");
  page.press("ctrl+s");
  expect(page.store.notesOn(SUBJECT)[0]).toMatchObject({
    anchor: BASE_ANCHOR,
    location: { path: "src/claims.ts", side: "old", firstLine: 3, lastLine: 3, lines: ["gone two"] },
  });

  // A range the new side shows counts as the new side, and takes the new side's numbers.
  page.press("G");
  page.press("k", "k", "V");
  page.press("k", "k");
  page.press("c");
  expect(at(page.screen(), "Note on src/claims.ts lines 1–2")).toBeGreaterThan(0);
  page.app.type("Both sides");
  page.press("ctrl+s");
  expect(page.store.notesOn(SUBJECT)[1]).toMatchObject({
    anchor: HEAD,
    location: {
      path: "src/claims.ts",
      side: "new",
      firstLine: 1,
      lastLine: 2,
      lines: [SAME, "added"],
    },
  });
});

test("ctrl+s on a body that says nothing refuses it, and the box stays open", () => {
  const page = show();
  page.press("j", "j", "c");
  page.press("ctrl+s");

  const empty = page.screen();
  expect(at(empty, "write something first")).toBeGreaterThan(0);
  expect(at(empty, "Note on src/claims.ts line 1")).toBeGreaterThan(0);
  expect(page.store.notesOn(SUBJECT)).toEqual([]);

  // Spaces are nothing said, as the store reads a body.
  page.app.type("   ");
  page.press("ctrl+s");
  expect(page.screen().join("\n")).toContain("write something first");
  expect(page.store.notesOn(SUBJECT)).toEqual([]);
});

test("esc throws the body away, and the store never sees it", () => {
  const page = show();
  page.press("j", "j", "c");
  page.app.type("Never mind");
  page.press("escape");

  expect(page.screen().join("\n")).not.toContain("Never mind");
  expect(page.store.notesOn(SUBJECT)).toEqual([]);
  expect(page.screen()[0]).toContain("#7");
});

test("the composer holds every key: the body keeps its g's, its chords, the tab numbers and the app's keys", () => {
  const page = show();
  page.press("j", "j", "c");
  // Every key of the body lands in the body: `gg` and `go`/`gh`/`gd` are the page's chord only when no
  // box holds the keys, and so are `1`, `2`, `3` and the app's own `q`.
  page.app.type("big egg gd gh go 123 q");

  const writing = page.screen();
  expect(at(writing, "big egg gd gh go 123 q")).toBeGreaterThan(0);
  expect(at(writing, "Note on src/claims.ts line 1")).toBeGreaterThan(0);
  page.press("ctrl+s");

  // What was typed is what was saved, and the page never left the Diff's tab for it.
  expect(page.store.notesOn(SUBJECT)[0]?.body).toBe("big egg gd gh go 123 q");
  const lines = page.screen();
  expect(at(lines, "big egg gd gh go 123 q")).toBeGreaterThan(0);
  expect(at(lines, "3 Diff · 1")).toBeGreaterThan(0);
});

test("the composer takes every printable key as text, `?` included, so a Note asks its question", () => {
  const page = show();
  page.press("j", "j", "c");
  // A Note is markdown: `?`, `/`, `q` and every other printable key is a keystroke of the body's, and
  // none of them opens the help, a Search or anything else over the box.
  page.app.type(PRINTABLE);

  const writing = page.screen().join("\n");
  expect(writing).not.toContain("this help");
  expect(writing).toContain("Note on src/claims.ts line 1");
  page.press("ctrl+s");

  // The body the store keeps is the one typed, every key of it.
  expect(page.store.notesOn(SUBJECT)[0]?.body).toBe(PRINTABLE);
});

test("a repository untracked while the box is open refuses the Note, and says why", () => {
  const page = show();
  page.press("j", "j", "c");
  page.app.type("keep me");
  // Another shell untracks the repository under the open box: the page has no Item to draw, and the
  // write's refusal is the only thing left that can say so.
  page.store.untrack(REPO);
  page.press("ctrl+s");

  const lines = page.screen();
  expect(at(lines, "Note not saved: acme/busy is not tracked")).toBeGreaterThan(0);
  // The box is gone, and the keys it held with it.
  expect(lines.join("\n")).not.toContain("ctrl+s save");
  expect(at(lines, "Note on")).toBe(-1);
  // The body never reached the store, even once the repository is tracked again.
  page.store.track(REPO);
  expect(page.store.notesOn(SUBJECT)).toEqual([]);
});

test("a repository untracked while a reply is open refuses the reply, and says why", () => {
  const page = show();
  page.note();
  page.press("n", "r");
  page.app.type("keep me");
  page.store.untrack(REPO);
  page.press("ctrl+s");

  const lines = page.screen();
  expect(at(lines, "Note not saved: acme/busy is not tracked")).toBeGreaterThan(0);
  expect(lines.join("\n")).not.toContain("ctrl+s save");
  expect(at(lines, "Reply on")).toBe(-1);
});

test("enter breaks the body's line, and the box draws each on its own row", () => {
  const page = show();
  page.press("j", "j", "c");
  page.app.type("first line");
  page.press("enter");
  page.app.type("second line");

  const writing = page.screen();
  expect(at(writing, "second line")).toBe(at(writing, "first line") + 1);

  page.press("ctrl+s");
  // The store keeps the line break; the box lays the body out as the Markdown it is.
  expect(page.store.notesOn(SUBJECT)[0]?.body).toBe("first line\nsecond line");
  expect(at(page.screen(), "first line second line")).toBeGreaterThan(0);
});

test("r on a Note opens the composer for a reply, which ctrl+s writes under the Note", () => {
  const page = show();
  page.note();
  // The box is where `n` walks to, and `r` answers it from there.
  page.press("n", "r");

  const writing = page.screen();
  expect(at(writing, "Reply on src/claims.ts line 3")).toBeGreaterThan(0);
  expect(writing.at(-1)).toContain("ctrl+s save");
  page.app.type("Twice, when the first is slow.");
  page.press("ctrl+s");

  const lines = page.screen();
  expect(page.store.notesOn(SUBJECT)[0]?.replies.map((answer) => [answer.author, answer.body])).toEqual([
    ["owner", "Twice, when the first is slow."],
  ]);
  // The reply is an entry of the same box, under the Note's own body.
  expect(at(lines, "Twice, when the first is slow.")).toBeGreaterThan(at(lines, "Does this retry twice?"));
  expect(lines.join("\n").match(/╭/g)?.length).toBe(1);
});

test("ctrl+s on a reply that says nothing refuses it, and the box stays open", () => {
  const page = show();
  page.note();
  page.press("n", "r", "ctrl+s");

  const lines = page.screen();
  expect(at(lines, "write something first")).toBeGreaterThan(0);
  expect(at(lines, "Reply on src/claims.ts line 3")).toBeGreaterThan(0);
  expect(page.store.notesOn(SUBJECT)[0]?.replies).toEqual([]);
});

test("e on the owner's Note opens the composer on its body, and ctrl+s writes the new one", () => {
  const page = show();
  page.note();
  page.press("n", "e");

  const writing = page.screen();
  expect(at(writing, "Edit Note on src/claims.ts line 3")).toBeGreaterThan(0);
  // The box opens on what the Note says, with the caret at the end of it.
  expect(at(writing, "Does this retry twice?")).toBeGreaterThan(0);
  page.app.type("!");
  page.press("ctrl+s");

  const lines = page.screen();
  expect(page.store.notesOn(SUBJECT)[0]?.body).toBe("Does this retry twice?!");
  expect(at(lines, "Does this retry twice?!")).toBeGreaterThan(0);
  expect(lines[at(lines, "you ·")]).toContain("you ·");
  // One box, still: the edit changed what the Note says, not how many Notes there are.
  expect(lines.join("\n").match(/╭/g)?.length).toBe(1);
});

test("e on the owner's own reply edits it and leaves the Note as it says", () => {
  const page = show();
  const note = page.note();
  reply(page.store, note.id, "Because the SDK retries.", "owner");

  // The reply is the box's last entry, which is where the cursor lands from the bottom.
  page.press("G", "e");
  expect(at(page.screen(), "Edit reply on src/claims.ts line 3")).toBeGreaterThan(0);
  page.app.type(" Once.");
  page.press("ctrl+s");

  const [edited] = page.store.notesOn(SUBJECT);
  expect(edited?.replies.map((answer) => answer.body)).toEqual(["Because the SDK retries. Once."]);
  expect(edited?.body).toBe("Does this retry twice?");
  expect(page.screen().join("\n")).toContain("Because the SDK retries. Once.");
});

test("e and d on an agent's reply are refused, and the store keeps it", () => {
  const page = show();
  const note = page.note();
  reply(page.store, note.id, "Twice, when the first is slow.", "agent");
  const refused = "you can edit and delete only your own Notes and replies";

  page.press("G", "e");
  expect(at(page.screen(), refused)).toBeGreaterThan(0);
  expect(at(page.screen(), "Edit reply on")).toBe(-1);

  page.press("d");
  expect(at(page.screen(), refused)).toBeGreaterThan(0);
  expect(at(page.screen(), "Delete the reply? y/n")).toBe(-1);
  expect(page.store.notesOn(SUBJECT)[0]?.replies.map((answer) => answer.body)).toEqual(["Twice, when the first is slow."]);
});

test("d asks before it deletes: y deletes the Note, and any other key keeps it", () => {
  const page = show();
  page.note();
  page.press("n", "d");
  expect(at(page.screen(), "Delete the Note? y/n")).toBeGreaterThan(0);

  // Any other key answers the question with a no, and the Note stands.
  page.press("n");
  expect(page.store.notesOn(SUBJECT)).toHaveLength(1);
  expect(at(page.screen(), "Does this retry twice?")).toBeGreaterThan(0);
  expect(at(page.screen(), "Delete the Note? y/n")).toBe(-1);

  page.press("d", "y");
  expect(page.store.notesOn(SUBJECT)).toEqual([]);
  expect(page.screen().join("\n")).not.toContain("Does this retry twice?");
});

test("d then y deletes a reply and leaves the Note it answered", () => {
  const page = show();
  const note = page.note();
  reply(page.store, note.id, "Because the SDK retries.", "owner");

  page.press("G", "d");
  expect(at(page.screen(), "Delete the reply? y/n")).toBeGreaterThan(0);
  page.press("y");

  const [kept] = page.store.notesOn(SUBJECT);
  expect(kept?.replies).toEqual([]);
  expect(kept?.body).toBe("Does this retry twice?");
  expect(page.screen().join("\n")).not.toContain("Because the SDK retries.");
});

test("deleting a Note takes its box and the replies under it", () => {
  const page = show();
  const note = page.note();
  reply(page.store, note.id, "Twice, when the first is slow.", "agent");

  page.press("n", "d", "y");
  const lines = page.screen();
  expect(page.store.notesOn(SUBJECT)).toEqual([]);
  expect(lines.join("\n")).not.toContain("Does this retry twice?");
  expect(lines.join("\n")).not.toContain("Twice, when the first is slow.");
  expect(lines.join("\n")).not.toContain("╭");
});

test("x resolves the Note under the cursor, folding its box, and x again opens it", () => {
  const page = show();
  page.note();
  page.press("n", "x");

  const folded = page.screen();
  expect(page.store.notesOn(SUBJECT)[0]?.resolved).toBe(true);
  expect(at(folded, "▸ you · just now · resolved · Does this retry twice?")).toBeGreaterThan(0);
  expect(folded.join("\n")).not.toContain("╰─");

  page.press("x");
  const opened = page.screen();
  expect(page.store.notesOn(SUBJECT)[0]?.resolved).toBe(false);
  expect(at(opened, "▸ you ·")).toBe(-1);
  expect(at(opened, "you · just now")).toBeGreaterThan(0);
  expect(opened.join("\n")).toContain("Does this retry twice?");
  expect(opened.join("\n")).toContain("╰─");
});

test("r and x work on an outdated Note in its file's Outdated section", () => {
  const page = show();
  page.note(on(3, ["a line the head replaced"], "On code long gone"));
  // Nothing of the Note stands inline: the box is in the section under the patch.
  expect(at(page.screen(), "Outdated")).toBeGreaterThan(0);

  page.press("n", "r");
  expect(at(page.screen(), "Reply on src/claims.ts line 3")).toBeGreaterThan(0);
  page.app.type("Answered anyway.");
  page.press("ctrl+s");
  expect(page.store.notesOn(SUBJECT)[0]?.replies.map((answer) => answer.body)).toEqual(["Answered anyway."]);
  const lines = page.screen();
  expect(at(lines, "Answered anyway.")).toBeGreaterThan(at(lines, "Outdated"));

  // The cursor is on the box the reply landed in, so x resolves the Note it belongs to.
  page.press("x");
  expect(page.store.notesOn(SUBJECT)[0]?.resolved).toBe(true);
  expect(page.screen().find((line) => /▸ you ·/.test(line)) ?? "").toContain("resolved");
});

test("r, e, d and x on a GitHub Comment are refused, and nothing is written", () => {
  const page = show({ detail: detail(undefined, { reviewThreads: [thread()] }) });
  page.press("n");
  for (const key of ["r", "e", "d", "x"]) {
    page.press(key);
    expect(at(page.screen(), "GitHub Comments are read-only in Forge View")).toBeGreaterThan(0);
  }

  const lines = page.screen();
  expect(page.store.notesOn(SUBJECT)).toEqual([]);
  expect(at(lines, "Reply on")).toBe(-1);
  expect(at(lines, "Delete the")).toBe(-1);
  // The box is GitHub's to hold: still drawn, open, with the conversation under it.
  expect(at(lines, "This drops the retry.")).toBeGreaterThan(0);
  expect(lines.join("\n")).toContain("It does, on purpose.");
});

test("d off a box still pages the Diff", () => {
  const rows = Array.from({ length: 40 }, (_, at) => ` line ${at + 1} #`);
  const page = show({ detail: detail([changed("src/claims.ts", ["@@ -1,40 +1,40 @@", ...rows].join("\n"))]) });

  // The cursor opens on the file's header, and the patch's first rows are under it.
  expect(at(page.screen(), "line 1 #")).toBeGreaterThan(0);
  // `d` off a box is half a page down, as it has always been: once the cursor passes the pane's last
  // row, the rows it moved over are off the top.
  for (let at = 0; at < 4; at++) page.press("d");
  expect(at(page.screen(), "line 1 #")).toBe(-1);
  expect(at(page.screen(), "line 40 #")).toBe(-1);
});

test("the delete question blocks leaving the patch: a number, chord or Shift+Tab stays on the Diff", () => {
  const page = show();
  page.note();
  page.press("n", "d");
  expect(at(page.screen(), "Delete the Note? y/n")).toBeGreaterThan(0);

  // A key the page answers itself does not take the question's place: it cancels the delete and
  // leaves the keys on the Diff.
  page.press("1");
  expect(at(page.screen(), "Delete the Note? y/n")).toBe(-1);
  expect(at(page.screen(), "3 Diff")).toBeGreaterThan(-1);
  expect(page.store.notesOn(SUBJECT)).toHaveLength(1);

  // The same for the chords, numbers and Shift+Tab.
  for (const keys of [["2"], ["4"], ["g", "f"], ["shift+tab"]]) {
    page.press("d", ...keys);
    expect(at(page.screen(), "Delete the Note? y/n")).toBe(-1);
    expect(at(page.screen(), "3 Diff")).toBeGreaterThan(-1);
    expect(page.store.notesOn(SUBJECT)).toHaveLength(1);
  }
});

test("no mouse report answers or cancels the delete question, so `y` still deletes", () => {
  const page = show({ tree: "shown", columns: 160 });
  page.note();
  page.press("n", "d");

  wheel(page, "new line", "down");
  click(page, "new line");
  click(page, "claims.ts");
  expect(at(page.screen(), "Delete the Note? y/n")).toBeGreaterThan(0);

  page.press("y");
  expect(page.store.notesOn(SUBJECT)).toEqual([]);
});
