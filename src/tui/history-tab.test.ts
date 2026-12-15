import { afterEach, expect, test } from "bun:test";
import { createTestApp } from "tui";

import { EPOCH } from "../fake-clock.ts";
import { ago, DAY, HOUR, MINUTE } from "../fixtures.ts";
import type { HistorySource } from "../history.ts";
import type { DiffScope } from "./diff-scope.ts";
import { createHistoryTab, drawHistory, historyCount, keyHistory, refreshHistory, refreshLocalHistory, type HistoryTab } from "./history-tab.ts";
import { comments, commit, HEAD, proseWork, reviewed, said, sketchHistory } from "./history-testing.ts";
import { NF } from "./icons.ts";
import { markdownLines, type Lay } from "./markdown.ts";
import { DARK, LIGHT, palette, usePalette, type Palette } from "./palette.ts";

/** Each test draws in the light scheme, whatever one it switched to. */
afterEach(() => usePalette(LIGHT));

const withHistory = (extra: Partial<HistorySource> = {}): HistorySource => ({ ...sketchHistory(), ...extra });

interface Screen {
  app: ReturnType<typeof createTestApp>;
  tab: HistoryTab;
  /** Draws the tab again, as a redraw does, and says what the screen shows. */
  screen: () => string[];
  text: () => string;
  /** Every URL `o` opened, in order; a copied one is on the app's clipboard, as the page leaves it. */
  opened: string[];
  /** Every Diff scope the History's `enter` picked. */
  scopes: DiffScope[];
}

/**
 * The History tab on a test app: the detail refreshed into the tab once, and the tab drawn where the
 * page draws it — one column in from the page's edge on each side, so the rows a test reads are the
 * rows the page would draw. The keys are the tab's own; the `now` the ages are measured from is the
 * fake clock's, as the page reads it.
 */
const show = (detail: HistorySource, options: { columns?: number; rows?: number; focused?: boolean; hasScope?: boolean } = {}): Screen => {
  const tab = refreshHistory(createHistoryTab(), detail, options.hasScope ?? true);
  const opened: string[] = [];
  const scopes: DiffScope[] = [];
  // The History's bodies sit on the panel, in a lay of its own: a laid-out Markdown keeps the styles
  // it was made with, and the panel's colour is one of them, so each palette gets a fresh one. The
  // page keeps this cache; here it is the harness's.
  let panels: { scheme: Palette; lay: Lay } | null = null;
  const panelLay = (): Lay => {
    if (panels?.scheme !== palette()) panels = { scheme: palette(), lay: markdownLines() };
    return panels.lay;
  };
  const app = createTestApp({
    columns: options.columns ?? 120,
    rows: options.rows ?? 30,
    view: (frame) =>
      drawHistory(tab, frame, { ...frame.rect, x: frame.rect.x + 1, columns: Math.max(0, frame.rect.columns - 2) }, options.focused ?? true, EPOCH, panelLay()),
    keys: (key) => {
      const answer = keyHistory(tab, key, detail);
      if (typeof answer !== "object") return answer;
      // Nothing on the History puts an Item on the stack: `o` and `y` are its only answers.
      if (answer.kind === "push") return true;
      if (answer.kind === "scope") {
        scopes.push(answer.scope);
        return true;
      }
      if (answer.kind === "open") opened.push(answer.url);
      else app.frame.copy(answer.url);
      return true;
    },
  });
  return {
    app,
    tab,
    screen: () => {
      app.frame.redraw();
      app.settle();
      return app.screen();
    },
    text: () => app.screen().join("\n"),
    opened,
    scopes,
  };
};

/** The row the History tab bands: the cursor's entry header, found by the band's own colour. */
const bandOf = (page: Screen): string => {
  const lines = page.screen();
  for (let y = 0; y < lines.length; y += 1) {
    for (let x = 0; x < (lines[y]?.length ?? 0); x += 1) {
      if (page.app.cell(x, y).bg === palette().focusBg) return lines[y]!.trimStart();
    }
  }
  return "";
};

test("an unfocused History draws its entries without the cursor's band, where it stood", () => {
  const focused = show(withHistory(), { rows: 40 });
  expect(bandOf(focused)).toContain("All changes");

  const unfocused = show(withHistory(), { rows: 40, focused: false });
  // No row carries the band, and the entries stand exactly where the focused draw puts them.
  expect(bandOf(unfocused)).toBe("");
  expect(unfocused.screen()).toEqual(focused.screen());
});

test("the History tab draws its entries newest first, each with its kind and its age", () => {
  const page = show(withHistory(), { rows: 40 });
  const lines = page.screen();

  const at = (text: string): number => lines.findIndex((line) => line.includes(text));
  // Newest first: the commit at 2h, the review at 5h, the thread under that review at its first
  // comment's 6h, the comment at 2d, and the resolved thread at 3d. All changes stands first, above
  // the newest event.
  const commit = at("test(github): cover two installations refreshing at once");
  const review = at("alambike · changes requested");
  const thread = at("src/github/app/auth.ts:42");
  const comment = at("rgarcia-prefapp");
  const resolved = at("src/provisioner/client.ts:88");
  expect(at("All changes")).toBe(0);
  expect(commit).toBe(2);
  expect(commit).toBeLessThan(review);
  expect(review).toBeLessThan(thread);
  expect(thread).toBeLessThan(comment);
  expect(comment).toBeLessThan(resolved);

  // The kind's icon sits in a left column, the same one on every entry, two columns before the title
  // — save a thread, which sits two columns in under the review that started it.
  const titleColumn = lines[commit]!.indexOf(NF.commit) + 2;
  expect(lines[review]!.indexOf(NF.changes)).toBe(titleColumn - 2);
  expect(lines[comment]!.indexOf(NF.comment)).toBe(titleColumn - 2);
  expect(lines[resolved]!.indexOf(NF.thread)).toBe(titleColumn - 2);
  const nestedTitle = lines[thread]!.indexOf("src/github/app/auth.ts:42");
  expect(nestedTitle).toBe(titleColumn + 2);
  expect(lines[thread]!.indexOf(NF.thread)).toBe(nestedTitle - 2);

  // The thread's header says where it hangs, then its state, and the age at the right edge.
  expect(lines[thread]).toContain("src/github/app/auth.ts:42   open");
  expect(lines[thread]!.trimEnd()).toEndWith("6h ago");
  expect(lines[resolved]).toContain("src/provisioner/client.ts:88   resolved · outdated");
  expect(lines[resolved]!.trimEnd()).toEndWith("3d ago");
  // A commit puts its subject on its own row, and its sha, author and age dim on the row below.
  expect(lines[commit]!.trimEnd()).toEndWith("refreshing at once");
  expect(lines[commit]).not.toContain("a1b2c3d");
  expect(lines[commit + 1]).toContain("a1b2c3d");
  expect(lines[commit + 1]).toContain("owner · 2h ago");
  expect(page.app.cell(lines[commit + 1]!.indexOf("a1b2c3d"), commit + 1).dim).toBe(true);
  expect(lines[review]!.trimEnd()).toEndWith("5h ago");
  expect(lines[comment]!.trimEnd()).toEndWith("2d ago");

  // A resolved thread starts folded; an open one starts unfolded.
  expect(page.text()).toContain("Should this lock be per installation?");
  expect(page.text()).not.toContain("Is this still needed?");
});

test("each History kind leads with its icon and no kind word", () => {
  const page = show(withHistory(), { rows: 40 });

  const lines = page.screen();
  const row = (text: string): number => lines.findIndex((line) => line.includes(text));
  // A thread nested under its review carries its icon two columns past the left column's.
  const kindColumn = lines[row("test(github): cover two installations refreshing at once")]!.indexOf(NF.commit);
  // Each kind's own icon stands in the one kind column: the commit's, the comment's, the thread's,
  // and the review's state's.
  const heads: Array<readonly [number, string, number]> = [
    [row("test(github): cover two installations refreshing at once"), NF.commit, kindColumn],
    [row("alambike · changes requested"), NF.changes, kindColumn],
    [row("src/github/app/auth.ts:42"), NF.thread, kindColumn + 2],
    [row("rgarcia-prefapp"), NF.comment, kindColumn],
    [row("src/provisioner/client.ts:88"), NF.thread, kindColumn],
  ];
  for (const [at, glyph, column] of heads) expect(lines[at]![column]).toBe(glyph);

  // The kind word is gone: left of the headline's own column sit the fold marker and the icon.
  for (const [at] of heads) expect(lines[at]!.slice(0, kindColumn + 2)).not.toMatch(/\b(commit|comment|review|thread)/);

  // A review wears its state's own tone; the kinds with no state of their own are drawn muted.
  expect(page.app.cell(kindColumn, heads[1]![0]).fg).toBe(LIGHT.tone.bad);
  expect(page.app.cell(kindColumn, heads[3]![0]).dim).toBe(true);
});

test("the timeline runs down the icons' column, from the first entry to the last", () => {
  const page = show(withHistory(), { rows: 40 });

  const lines = page.screen();
  const row = (text: string): number => lines.findIndex((line) => line.includes(text));
  const iconColumn = lines[row("test(github): cover two installations refreshing at once")]!.indexOf(NF.commit);
  const glyph = (at: number): string => lines[at]![iconColumn] ?? " ";

  // The line runs through a body and through the blank row after an entry, so the icons sit on it.
  expect(glyph(row("A second 401 must not be swallowed."))).toBe("│");
  // It runs through a commit's second row and the blank row after it.
  expect(glyph(row("test(github): cover two installations refreshing at once") + 1)).toBe("│");
  expect(glyph(row("test(github): cover two installations refreshing at once") + 2)).toBe("│");
  // The cursor's band runs unbroken across its head row, the icon's column included.
  expect(page.app.cell(iconColumn, row("All changes")).bg).toBe(LIGHT.focusBg);
  // A thread nested under its review is off the line: the header, its comments and the blank row
  // after them carry none of it.
  const nested = row("src/github/app/auth.ts:42");
  const afterNest = row("rgarcia-prefapp");
  for (let at = nested; at < afterNest; at += 1) expect(glyph(at)).not.toBe("│");
  // It stops at the last entry: nothing below the last icon carries it.
  const last = row("src/provisioner/client.ts:88");
  expect(glyph(last)).toBe(NF.thread);
  for (let at = last + 1; at < lines.length; at += 1) expect(glyph(at)).not.toBe("│");
});

test("a comment's body sits on the panel, in either palette", () => {
  const page = show({
    commits: [],
    reviews: [],
    reviewThreads: [],
    comments: [said("issuecomment-1", ago(2 * DAY), "Hit this twice in prod.\n\nA second 401 must not be swallowed.", { author: "rgarcia-prefapp" })],
  }, { rows: 40 });

  const onPanel = (scheme: Palette): void => {
    const lines = page.screen();
    const first = lines.findIndex((line) => line.includes("Hit this twice in prod."));
    const second = lines.findIndex((line) => line.includes("A second 401 must not be swallowed."));
    // The two paragraphs are one block, so the blank row between them is the body's own.
    expect(second).toBe(first + 2);
    const x = lines[first]!.indexOf("Hit this twice");
    // The card runs from the body's text column on past the text: under the text, under the blank
    // row between the paragraphs, and under the second paragraph.
    for (const at of [first, first + 1, second]) expect(page.app.cell(x + 40, at).bg).toBe(scheme.panelBg);
    // The text keeps its own ink on the card, rather than being painted over.
    expect(page.app.cell(x, first).text).toBe("H");
    expect(page.app.cell(x, first).bg).toBe(scheme.panelBg);
  };

  onPanel(LIGHT);
  usePalette(DARK);
  onPanel(DARK);
  // The band the dark set draws is the one the helper finds, so it names the row the tab bands.
  expect(bandOf(page)).toContain("All changes");
});

test("a review with no body draws no body row, its first thread follows its header", () => {
  const page = show(
    // A review GitHub lists for the inline threads it started, its body left blank.
    {
      commits: [],
      comments: [],
      reviews: [reviewed("pullrequestreview-2", ago(2 * MINUTE), "COMMENTED", "")],
      reviewThreads: [
        {
          resolved: false,
          outdated: false,
          path: "src/a.ts",
          line: 10,
          originalLine: 10,
          startLine: null,
          originalStartLine: null,
          diffSide: "RIGHT",
          originalCommit: null,
          comments: [comments(ago(2 * MINUTE), "Should this lock be per installation?", "src/a.ts", 10, { reviewId: "pullrequestreview-2" })],
        },
      ],
    },
    { columns: 120, rows: 30 },
  );

  const lines = page.screen();
  const row = (text: string): number => lines.findIndex((line) => line.includes(text));
  const header = row("alambike · commented");
  const thread = row("src/a.ts:10");
  expect(header).toBeGreaterThan(-1);
  // The thread's header is the row after the review's, past the one blank row every entry leaves
  // behind it: a review with nothing to say has no body row between the two.
  expect(thread).toBe(header + 2);
  // Nothing in that gap is filled with the panel: an entry with no body draws no card row.
  for (let at = header + 1; at < thread; at += 1) {
    for (let x = 0; x < 120; x += 1) expect(page.app.cell(x, at).bg).not.toBe(LIGHT.panelBg);
  }
});

test("an Item with no History still offers All changes, and an Item without a scope says nothing yet", () => {
  const page = show({ commits: [], comments: [], reviews: [], reviewThreads: [] });
  expect(page.text()).toContain("All changes");
  expect(page.text()).not.toContain("nothing yet");

  const issue = show({ commits: [], comments: [], reviews: [], reviewThreads: [] }, { hasScope: false });
  expect(issue.text()).toContain("nothing yet");
  expect(issue.text()).not.toContain("All changes");
});

test("a body is laid out through the Overview's Markdown, indented under its header", () => {
  const page = show(
    {
      commits: [],
      reviews: [],
      comments: [said("issuecomment-1", ago(2 * DAY), "Hit this **twice** in prod.\n\n- one\n- two", { author: "rgarcia-prefapp" })],
      reviewThreads: [
        {
          resolved: false,
          outdated: false,
          path: "src/a.ts",
          line: 42,
          originalLine: 42,
          startLine: null,
          originalStartLine: null,
          diffSide: "RIGHT",
          originalCommit: null,
          comments: [
            said("thread-1", ago(6 * HOUR), "Should this lock be per installation?", { path: "src/a.ts", line: 42 }),
            said("thread-2", ago(6 * HOUR - MINUTE), "Yes, keyed by installation id now.", { author: "owner", path: "src/a.ts", line: 42 }),
          ],
        },
      ],
    },
    { rows: 40 },
  );

  const lines = page.screen();
  const row = (text: string): number => lines.findIndex((line) => line.includes(text));

  // The Overview's Markdown: the strong markers are gone and the list keeps a bullet a line.
  expect(page.text()).toContain("Hit this twice in prod.");
  expect(page.text()).not.toContain("**");
  // The renderer draws a list with its own bullet, one a line.
  expect(row("• two")).toBe(row("• one") + 1);

  // A thread's comment leads with its author and age on a line of its own, its body under it at the
  // entry's own column: the author no longer pushes the text to the right.
  const titleColumn = lines[row("src/a.ts:42")]!.indexOf("src/a.ts:42");
  const first = row("Should this lock be per installation?");
  expect(lines[first - 1]).toContain("alambike ·");
  expect(lines[first - 1]!.indexOf("alambike ·")).toBe(titleColumn);
  expect(lines[first]!.indexOf("Should this lock be per installation?")).toBe(titleColumn);
  const second = row("Yes, keyed by installation id now.");
  expect(lines[second - 1]).toContain("owner ·");
  expect(lines[second]!.indexOf("Yes, keyed by installation id now.")).toBe(titleColumn);

  // Bodies sit in the entry's own column, under its title, not under the kind label.
  expect(lines[row("• one")]!.indexOf("• one")).toBe(titleColumn);
});

test("a body's rows fit a pane narrower than the renderer's floor, and keep every character", () => {
  // The History lays a body a kind's mark and the panel's margin short of its pane: at eight columns
  // of pane the comment has four, and at seven three — under the width tui's renderer lays at least,
  // so it gives a row wider than the pane and the pane's edge would eat the last character.
  for (let columns = 7; columns <= 11; columns += 1) {
    const page = show(
      { commits: [], reviews: [], reviewThreads: [], comments: [said("issuecomment-1", ago(2 * DAY), "Before the block.")] },
      { columns, rows: 40 },
    );
    const shown = page
      .screen()
      .map((row) => row.slice(1, columns - 1))
      .join("")
      .replace(/[\s…]+/gu, "");
    expect(shown, `${columns} columns`).toContain("Beforetheblock.");
  }
});

test("a thread nests under the review that started it, indented, and is a stop of its own", () => {
  const page = show(withHistory(), { columns: 120, rows: 40 });

  const lines = page.screen();
  const row = (text: string): number => lines.findIndex((line) => line.includes(text));

  // GitHub's card: the review, its body, the thread it started, and the comments inside the thread,
  // all before the entry that follows.
  const review = row("alambike · changes requested");
  const body = row("A second 401 must not be swallowed.");
  const thread = row("src/github/app/auth.ts:42");
  const first = row("Should this lock be per installation?");
  expect(review).toBeLessThan(body);
  expect(body).toBeLessThan(thread);
  expect(thread).toBeLessThan(first);
  expect(first).toBeLessThan(row("rgarcia-prefapp"));

  // Two columns in from the entries that stand on their own: the review's body column plus the nest.
  const reviewBody = lines[body]!.indexOf("A second 401");
  expect(lines[thread]!.indexOf("src/github/app/auth.ts:42")).toBe(reviewBody + 2);
  expect(lines[first]!.indexOf("Should this lock")).toBe(reviewBody + 2);

  // The cursor stops on All changes, the commit and the review, then on its thread, then on the
  // next entry: the thread is one stop of its own, not part of the review's body.
  expect(bandOf(page)).toContain("All changes");
  page.app.press("j");
  expect(bandOf(page)).toContain(NF.commit);
  page.app.press("j");
  expect(bandOf(page)).toContain(NF.changes);
  page.app.press("j");
  expect(bandOf(page)).toContain("src/github/app/auth.ts:42");
  expect(bandOf(page).trimStart()).toStartWith("▾");
  page.app.press("j");
  expect(bandOf(page)).toContain("rgarcia-prefapp");
});

test("a thread nests by its first comment's review, whatever review the replies name", () => {
  const page = show(
    // A reply lands in a review of its own, usually an empty one: the thread stays where it started.
    {
      commits: [],
      comments: [],
      reviews: [
        reviewed("pullrequestreview-1", ago(5 * HOUR), "COMMENTED", "", "copilot-pull-request-reviewer"),
        reviewed("pullrequestreview-2", ago(4 * HOUR), "COMMENTED", ""),
      ],
      reviewThreads: [
        {
          resolved: false,
          outdated: false,
          path: "src/a.ts",
          line: 4,
          originalLine: 4,
          startLine: null,
          originalStartLine: null,
          diffSide: "RIGHT",
          originalCommit: null,
          comments: [
            comments(ago(6 * HOUR), "Thread first", "src/a.ts", 4, { reviewId: "pullrequestreview-1" }),
            comments(ago(5 * HOUR), "Thread reply", "src/a.ts", 4, { reviewId: "pullrequestreview-2", author: "owner" }),
          ],
        },
      ],
    },
    { columns: 120, rows: 40 },
  );

  const lines = page.screen();
  const row = (text: string): number => lines.findIndex((line) => line.includes(text));
  // The review that started the thread, then the thread; the reply's empty review says nothing.
  expect(row("copilot-pull-request-reviewer · commented")).toBeLessThan(row("src/a.ts:4"));
  expect(row("src/a.ts:4")).toBeLessThan(row("Thread first"));
  expect(row("Thread first")).toBeLessThan(row("Thread reply"));
  expect(lines.some((line) => /ghost · commented/.test(line))).toBe(false);
});

test("a thread whose review is not in the list stays an entry of its own", () => {
  const page = show(
    {
      commits: [],
      comments: [],
      reviews: [reviewed("pullrequestreview-1", ago(5 * HOUR), "COMMENTED", "A review with no threads.")],
      reviewThreads: [
        {
          resolved: false,
          outdated: false,
          path: "src/a.ts",
          line: 4,
          originalLine: 4,
          startLine: null,
          originalStartLine: null,
          diffSide: "RIGHT",
          originalCommit: null,
          comments: [comments(ago(6 * HOUR), "Loose thread", "src/a.ts", 4, { reviewId: "pullrequestreview-9" })],
        },
        {
          resolved: false,
          outdated: false,
          path: "src/b.ts",
          line: 9,
          originalLine: 9,
          startLine: null,
          originalStartLine: null,
          diffSide: "RIGHT",
          originalCommit: null,
          comments: [comments(ago(7 * HOUR), "Older loose thread", "src/b.ts", 9)],
        },
      ],
    },
    { columns: 120, rows: 40 },
  );

  const lines = page.screen();
  const row = (text: string): number => lines.findIndex((line) => line.includes(text));
  const review = row("alambike · commented");
  // Both threads stand on their own, in the left column and newest first, under the review at 5h.
  const column = lines[row("src/a.ts:4")]!.indexOf(NF.thread);
  expect(lines[row("src/b.ts:9")]!.indexOf(NF.thread)).toBe(column);
  expect(review).toBeLessThan(row("src/a.ts:4"));
  expect(row("src/a.ts:4")).toBeLessThan(row("src/b.ts:9"));
  expect(lines[row("Loose thread")]!.indexOf("Loose thread")).toBe(column + 2);
});

test("a review that only left threads shows, and its resolved thread starts folded", () => {
  const page = show(
    {
      commits: [],
      comments: [],
      reviews: [reviewed("pullrequestreview-1", ago(5 * HOUR), "COMMENTED", "", "copilot-pull-request-reviewer")],
      reviewThreads: [
        {
          resolved: true,
          outdated: true,
          path: "src/a.ts",
          line: 4,
          originalLine: 4,
          startLine: null,
          originalStartLine: null,
          diffSide: "RIGHT",
          originalCommit: null,
          comments: [comments(ago(6 * HOUR), "Settled question", "src/a.ts", 4, { reviewId: "pullrequestreview-1" })],
        },
        {
          resolved: false,
          outdated: false,
          path: "src/b.ts",
          line: 9,
          originalLine: 9,
          startLine: null,
          originalStartLine: null,
          diffSide: "RIGHT",
          originalCommit: null,
          comments: [comments(ago(5 * HOUR), "Still open", "src/b.ts", 9, { reviewId: "pullrequestreview-1" })],
        },
      ],
    },
    { columns: 120, rows: 40 },
  );

  const lines = page.screen();
  const row = (text: string): number => lines.findIndex((line) => line.includes(text));
  // An empty body is no reason to drop the review: the threads are what it said.
  expect(row("copilot-pull-request-reviewer · commented")).toBeGreaterThan(-1);
  // GitHub heads a thread with its place and its state, both muted after the place.
  const header = row("src/a.ts:4");
  expect(lines[header]).toContain("src/a.ts:4   resolved · outdated");
  const at = lines[header]!.indexOf("resolved");
  expect(page.app.cell(at, header).dim).toBe(true);

  // The resolved one starts folded to its header line; the open one starts unfolded.
  expect(page.text()).not.toContain("Settled question");
  expect(page.text()).toContain("Still open");
  // Its own fold still opens it: `space` is the one toggle, as it is in the Diff.
  page.app.press("j");
  page.app.press("j");
  expect(bandOf(page)).toContain("src/a.ts:4");
  page.app.press("space");
  expect(page.text()).toContain("Settled question");
});

test("the number on the History tab's label counts the History entries, not the All changes picker", () => {
  const history = withHistory();
  const page = show(history, { rows: 40 });

  // The commit, the comment, the review, the thread the review started, and the resolved thread no
  // review claims: five History entries; All changes is the picker stop above them.
  page.app.press("G");
  expect(page.tab.cursor).toBe(5);
  expect(historyCount(history)).toBe(5);
  expect(page.tab.cursor).toBe(historyCount(history));
});

test("folding a review folds its threads away, and the cursor leaves them", () => {
  const page = show(withHistory(), { rows: 40 });

  page.app.press("j");
  page.app.press("j");
  expect(bandOf(page)).toContain(NF.changes);
  page.app.press("h");
  expect(page.text()).not.toContain("src/github/app/auth.ts:42");
  expect(page.text()).not.toContain("Should this lock be per installation?");
  expect(bandOf(page)).toContain(NF.changes);

  // The folded review's threads are off the screen, so the cursor's next stop is the entry under it.
  page.app.press("j");
  expect(bandOf(page)).toContain("rgarcia-prefapp");
  // Unfolding the review brings the thread back, and the keys reach it again.
  page.app.press("k");
  page.app.press("l");
  page.app.press("j");
  expect(bandOf(page)).toContain("src/github/app/auth.ts:42");
});

test("space toggles an entry's fold, h folds it and l unfolds it, and enter folds nothing", () => {
  const page = show(withHistory(), { rows: 40 });
  page.app.press("j");
  page.app.press("j");
  expect(bandOf(page)).toContain(NF.changes);
  expect(page.text()).toContain("A second 401 must not be swallowed.");

  // `space` folds the entry under the cursor, and again unfolds it.
  page.app.press("space");
  expect(page.text()).not.toContain("A second 401 must not be swallowed.");
  page.app.press("space");
  expect(page.text()).toContain("A second 401 must not be swallowed.");

  // `h` folds and `l` unfolds: neither flips the fold the other leaves it in.
  page.app.press("l");
  expect(page.text()).toContain("A second 401 must not be swallowed.");
  page.app.press("h");
  expect(page.text()).not.toContain("A second 401 must not be swallowed.");
  page.app.press("h");
  expect(page.text()).not.toContain("A second 401 must not be swallowed.");
  page.app.press("l");
  expect(page.text()).toContain("A second 401 must not be swallowed.");

  // `enter` never folds: the entry stays as it was, band and body alike.
  page.app.press("enter");
  expect(page.text()).toContain("A second 401 must not be swallowed.");
  expect(bandOf(page)).toContain(NF.changes);

  // A commit is one line: all four leave it, and the tab, as it was.
  page.app.press("k");
  expect(bandOf(page)).toContain(NF.commit);
  const before = page.screen();
  page.app.press("space");
  page.app.press("h");
  page.app.press("l");
  page.app.press("enter");
  expect(page.screen()).toEqual(before);
});

test("a History frame drawn again converts and lays out nothing new", () => {
  const work = proseWork();
  try {
    const page = show(withHistory());
    page.text();
    // The tab measures every entry before it draws the visible few, so this frame lays bodies out.
    expect(work.layouts()).toBeGreaterThan(1);
    const first = { conversions: work.conversions(), layouts: work.layouts() };
    page.text();
    expect({ conversions: work.conversions(), layouts: work.layouts() }).toEqual(first);
  } finally {
    work.restore();
  }
});

test("a width change lays the History's bodies out again", () => {
  const work = proseWork();
  try {
    const page = show(withHistory());
    page.text();
    const before = work.layouts();
    // A width the prose's 80-column measure holds lays nothing again; one that narrows the measure does.
    page.app.resize(100, 30);
    page.text();
    expect(work.layouts()).toBe(before);
    page.app.resize(70, 30);
    page.text();
    expect(work.layouts()).toBeGreaterThan(before);
  } finally {
    work.restore();
  }
});

test("o opens and y copies the cursor's entry on GitHub", () => {
  const page = show(withHistory(), { rows: 40 });

  // All changes is no URL: o and y do nothing on it, and the page keeps its own.
  page.app.press("o");
  page.app.press("y");
  expect(page.opened).toEqual([]);
  expect(page.app.copied()).toEqual([]);
  page.app.press("j");

  // The commit, the review, the open thread (its first comment's URL), the comment, the resolved thread.
  const urls = [
    `https://github.com/acme/busy/commit/${HEAD}`,
    "https://github.com/acme/busy/pull/7#pullrequestreview-1",
    `https://github.com/acme/busy/pull/7#thread-src/github/app/auth.ts-42-${ago(6 * HOUR)}`,
    "https://github.com/acme/busy/pull/7#issuecomment-1",
    `https://github.com/acme/busy/pull/7#thread-src/provisioner/client.ts-88-${ago(3 * DAY)}`,
  ];
  for (const [i, url] of urls.entries()) {
    expect(bandOf(page)).toBeTruthy();
    page.app.press("o");
    page.app.press("y");
    expect(page.opened.at(-1)).toBe(url);
    expect(page.app.copied().at(-1)).toBe(url);
    if (i < urls.length - 1) page.app.press("j");
  }
});

test("a Local branch's History lists its scopes, marks unpushed commits local, and picks their scopes", () => {
  const tab = createHistoryTab();
  const scopes = [
    { kind: "unpushed" as const, key: "unpushed", label: "Unpushed · 1 commit + uncommitted", note: null, missing: false },
    { kind: "uncommitted" as const, key: "uncommitted", label: "Uncommitted", note: null, missing: false },
  ];
  refreshLocalHistory(tab, { scopes, commits: [commit(HEAD)], localCommits: new Set([HEAD]) });
  const scopesPicked: DiffScope[] = [];
  const app = createTestApp({
    columns: 100,
    rows: 20,
    view: (frame) => drawHistory(tab, frame, frame.rect, true, EPOCH, markdownLines()),
    keys: (key) => {
      const answer = keyHistory(tab, key, null);
      if (typeof answer === "object" && answer.kind === "scope") scopesPicked.push(answer.scope);
      return answer !== false;
    },
  });
  app.frame.redraw();
  app.settle();
  const text = app.screen().join("\n");
  expect(text).toContain("Unpushed · 1 commit + uncommitted");
  expect(text).toContain("Uncommitted");
  expect(text).toContain("local · owner");
  // Scope entries keep one content row; a commit takes two and leaves its subject whole above the
  // line with its sha, local mark, author and age.
  const lines = app.screen();
  const unpushed = lines.findIndex((line) => line.includes("Unpushed · 1 commit + uncommitted"));
  const uncommitted = lines.findIndex((line) => line.includes("Uncommitted"));
  const subject = lines.findIndex((line) => line.includes("Fix the thing"));
  expect(uncommitted - unpushed).toBe(2);
  expect(subject - uncommitted).toBe(2);
  expect(lines[subject]).not.toContain("a1b2c3d");
  expect(lines[subject + 1]).toContain("a1b2c3d  local · owner ·");
  app.press("enter");
  app.press("j");
  app.press("enter");
  app.press("j");
  app.press("enter");
  app.press("j");
  app.press("enter");
  expect(scopesPicked.map((scope) => scope.kind)).toEqual(["all", "unpushed", "uncommitted", "commit"]);
});

test("a Local scope's note wraps under its entry, and a missing scope picks nothing", () => {
  const tab = createHistoryTab();
  const scopes = [
    {
      kind: "unpushed" as const,
      key: "unpushed",
      label: "Unpushed",
      note: "PR head not fetched — run git fetch",
      missing: true,
    },
  ];
  refreshLocalHistory(tab, { scopes, commits: [], localCommits: new Set() });
  const scopesPicked: DiffScope[] = [];
  const app = createTestApp({
    columns: 42,
    rows: 20,
    view: (frame) => drawHistory(tab, frame, frame.rect, true, EPOCH, markdownLines()),
    keys: (key) => {
      const answer = keyHistory(tab, key, null);
      if (typeof answer === "object" && answer.kind === "scope") scopesPicked.push(answer.scope);
      return answer !== false;
    },
  });
  app.frame.redraw();
  app.settle();
  expect(app.screen().join(" ").replace(/\s+/g, " ")).toContain("PR head not fetched — run git fetch");
  app.press("j");
  app.press("enter");
  expect(scopesPicked).toEqual([]);
});

test("a commit's subject takes a whole row, and its sha, local mark, author and age the row below", () => {
  // A subject longer than the prose measure: a commit row is one line, not a comment body, and no
  // longer shares its row with the sha or the author.
  const subject = "fix(fs-forge-cli): read multiple args greedily and trust an explicit --file";
  const page = show(withHistory({ commits: [{ ...commit(HEAD), headline: subject, committedDate: ago(2 * HOUR) }] }), { columns: 120, rows: 40 });

  const lines = page.screen();
  const row = lines.findIndex((line) => line.includes("fix(fs-forge-cli)"));

  expect(lines[row]).toContain(subject);
  expect(lines[row]).not.toContain("a1b2c3d");
  expect(lines[row + 1]).toContain("a1b2c3d");
  expect(lines[row + 1]).toContain("owner · 2h ago");
  expect(page.app.cell(lines[row + 1]!.indexOf("a1b2c3d"), row + 1).dim).toBe(true);
});
