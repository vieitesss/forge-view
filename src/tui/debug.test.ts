// Debug mode: `ctrl-o` writes what the owner sees as one JSON file, so what the agent skill reads back
// is what the owner meant. These hold the app's own key path to it — the mark, the footer, `?`, the
// pointing the rectangle is set by, the composer, the write and the two ways out — and the file's
// shape, for the skill and the Items after this one. Nothing here writes to the owner's store: the
// sink collects what a save was handed.

import { expect, test } from "bun:test";
import { createTestApp } from "tui";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import type { ChangedFile, Comment, Commit, ItemDetail, ListedPR, RepoItems } from "../github/index.ts";
import { settle } from "../settle.ts";
import { openStore, type Store } from "../store/index.ts";
import { tuiParts } from "./app.ts";
import { DEBUG_FOOTER } from "./debug.ts";
import { expectCommentFits, expectPanesInside, paneOf, panesOf, writeDebugComment as write } from "./debug-testing.ts";
import { PRINTABLE } from "./printable.ts";

/** The one In-flight PR Home draws a row for, and the Preview beside it. */
const pr = (): ListedPR => ({
  repo: "acme/busy",
  number: 7,
  kind: "pr",
  title: "Fix the thing",
  state: "OPEN",
  author: "owner",
  url: "https://github.com/acme/busy/pull/7",
  updatedAt: new Date(EPOCH).toISOString(),
  body: "",
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  labels: [],
  links: [],
  checks: null,
  reviewDecision: null,
  copilot: { verdict: null, pending: false },
  inFlight: true,
});

/** One comment GitHub lists on the PR, as the History tab draws it. */
const comment = (body: string): Comment => ({
  author: "rgarcia-prefapp",
  body,
  bodyHTML: "",
  createdAt: new Date(EPOCH - 60_000).toISOString(),
  url: "https://github.com/acme/busy/pull/7#issuecomment-1",
  path: null,
  line: null,
  reviewId: null,
});

/** The PR's head commit, as the History tab lists it. */
const COMMIT: Commit = {
  oid: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
  abbreviatedOid: "a1b2c3d",
  headline: "Stop the retries at once",
  author: "owner",
  committedDate: new Date(EPOCH - 7 * 60_000).toISOString(),
  url: "https://github.com/acme/busy/commit/a1b2c3d",
};

/** The detail the Item page draws: the PR with a body, its head commit and one comment, so each of
 * its tabs has rows of its own. */
const itemDetail = (): ItemDetail => ({
  item: { ...pr(), bodyHTML: "", body: "# Why\n\nBecause it is broken.", links: [{ repo: "acme/busy", number: 12, kind: "closing" }] },
  headRefName: null,
  headRefOid: null,
  baseRefName: null,
  isCrossRepository: false,
  viewerDidAuthor: false,
  copilot: null,
  reviewDecision: null,
  merge: null,
  comments: [comment("Hit this twice in prod this week.")],
  reviewThreads: [],
  reviews: [],
  checks: [],
  files: [],
  commits: [COMMIT],
});

/** A code line longer than the Diff's pane, so its row is cut at the edge. */
const LONG_LINE = Array.from({ length: 12 }, (_, i) => `word${i}`).join(" ");

/** The PR's two changed files: one patch with an added, a removed and a cut line, and one GitHub sent
 * no patch for. */
const DIFF_FILES: ChangedFile[] = [
  {
    path: "src/claims.ts",
    additions: 2,
    deletions: 1,
    patch: ["@@ -1,3 +1,4 @@", " ctx one", "-old line", "+new line", `+${LONG_LINE}`].join("\n"),
  },
  { path: "pnpm-lock.yaml", additions: 0, deletions: 0, patch: null },
];

/** The detail of a PR whose Diff tab has something to draw: `DIFF_FILES` under `itemDetail()`'s prose. */
const diffDetail = (): ItemDetail => ({ ...itemDetail(), files: DIFF_FILES });

/** Home's listing: one repository, with the one PR in it. */
const listing = (): RepoItems => ({
  repo: "acme/busy",
  url: "https://github.com/acme/busy",
  openPRs: [pr()],
  openIssues: [],
  closedPRsLast30Days: [],
  closedLast30Days: [],
});

/** One Debug comment as the sink took it: the file's name, and the JSON that went into it. */
interface Written {
  fileName: string;
  text: string;
}

interface Tui {
  app: ReturnType<typeof createTestApp>;
  store: Store;
  /** Every Debug comment saved, in order. */
  written: Written[];
  /** Whether the terminal was asked for the mouse, and given it back, in order. */
  asked: boolean[];
  /** The screen now, once the work a key started has landed. */
  show: () => Promise<string[]>;
  text: () => Promise<string>;
  /** The screen now, as one string. */
  press: (shortcut: string) => Promise<string>;
  /** Types into whatever holds the keys. */
  type: (words: string) => Promise<string>;
  /** Sends what a terminal sends besides shortcuts: a mouse report, a key only its protocol names. */
  send: (data: string) => Promise<string>;
}

/**
 * The whole app over an in-memory store, wide enough that Home draws its Preview and the composer has
 * room, in Debug mode unless `debug` is false: the sink collects the files instead of writing them,
 * and the terminal's mouse reports are counted instead of asked for.
 */
const build = (options: { debug?: boolean; columns?: number; rows?: number } = {}): Tui => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  const written: Written[] = [];
  const asked: boolean[] = [];
  const parts = tuiParts({
    store,
    poller: {
      status: () => ({ repos: [], backedOffUntil: null }),
      refreshRepo: async (): Promise<void> => {},
      refreshMissing: () => {},
      backOff: () => {},
      refreshItem: async () => false,
      start: () => {},
      refreshLocal: async () => {},
      watchLocalBranch: () => () => {},
      watchDefaultBranch: () => () => {},
      localStatus: () => [],
      subscribeLocalChanges: () => () => {},
    },
    clock,
    open: () => {},
    // The test drives the redraw: no repeating tick is started.
    setTimer: () => () => {},
    mouse: (on) => asked.push(on),
    debug: options.debug === false ? undefined : (fileName, text) => written.push({ fileName, text }),
  });
  const app = createTestApp({ columns: options.columns ?? 160, rows: options.rows ?? 30, view: parts.view, keys: parts.key });
  const show = async (): Promise<string[]> => {
    // What a key wrote through the store lands after the key: let it, then draw.
    await settle();
    app.frame.redraw();
    app.settle();
    return app.screen();
  };
  store.track("acme/busy");
  return {
    app,
    store,
    written,
    asked,
    show,
    text: async () => (await show()).join("\n"),
    press: async (shortcut) => {
      app.press(shortcut);
      return (await show()).join("\n");
    },
    type: async (words) => {
      app.type(words);
      return (await show()).join("\n");
    },
    send: async (data) => {
      app.input(data);
      return (await show()).join("\n");
    },
  };
};

/** The whole app with the one repository's listing in the store and its first frame drawn. */
const busy = async (options: { debug?: boolean; columns?: number; rows?: number } = {}): Promise<Tui> => {
  const tui = build(options);
  tui.store.track("acme/busy");
  await tui.store.putRepo("acme/busy", listing());
  await tui.show();
  return tui;
};

/** The Saved popup's words, as the frame draws them, and the ones a normal run never shows. */
const SAVED = "saved";
const MARK = "debug";
const HINT = "ctrl-o debug comment";
/** The footer while the owner points at the frame, and the frame's own keys it stands in for. */
const POINTING = "h j k l ← ↓ ↑ → point · shift-arrows size · enter comment · ? keys · esc cancel";

test("a run without the sink is a normal run: no mark, no key offered, and the key does nothing", async () => {
  const tui = await busy({ debug: false });
  const before = await tui.text();
  expect(before.split("\n")[0]).not.toContain(MARK);
  expect(before).not.toContain(HINT);
  const help = await tui.press("?");
  expect(help).not.toContain("ctrl-o");
  // The key the doc does not let a normal run answer is still the terminal's: nothing moves.
  const after = await tui.press("ctrl+o");
  expect(after).toBe(help);
  expect(tui.written).toEqual([]);
});

test("Debug mode marks the top bar, offers the key in the footer and lists it under `Everywhere`", async () => {
  const tui = await busy();
  const drawn = await tui.text();
  expect(drawn.split("\n")[0]).toContain(MARK);
  expect(drawn).toContain(HINT);
  const help = await tui.press("?");
  expect(help).toContain("ctrl-o");
  expect(help).toContain("Everywhere");
});

test("the key `ctrl-o` replaced does nothing in Debug mode", async () => {
  const tui = await busy();
  const before = await tui.text();
  // The old key's terminal byte (0x1d) is no Debug key any more: the frame stays, nothing opens.
  expect(await tui.send("\x1d")).toBe(before);
  expect(await tui.send("\x1d")).toBe(before);
  // While pointing it is held like any other key, and it never cancels the comment either.
  await tui.press("ctrl+o");
  const pointing = await tui.text();
  expect(await tui.send("\x1d")).toBe(pointing);
  await tui.press("escape");
  expect(await tui.text()).toBe(before);
  expect(tui.written).toEqual([]);
});

test("the terminal's own ctrl-o byte starts pointing, as the shortcut does", async () => {
  const tui = await busy();
  const before = await tui.text();
  const opened = await tui.send("\x0f");
  expect(opened).toContain(POINTING);
  expect(await tui.press("escape")).toBe(before);
  expect(tui.written).toEqual([]);
});

test("`ctrl-o` points at the frame it was pressed on, and `enter` moves on to write the comment", async () => {
  const tui = await busy();
  await tui.press("j");
  const was = await tui.text();
  const opened = await tui.press("ctrl+o");
  // Pointing takes the footer, and the frame the owner is describing stands still under it.
  expect(opened).toContain(POINTING);
  expect(opened).not.toContain("Debug comment");
  expect(opened).toContain("Fix the thing");
  const composer = await tui.press("enter");
  // The composer floats over the same frame, which is still behind it.
  expect(composer).toContain("Debug comment");
  // The empty body says what a comment is most useful with; the caret's block takes its first cell.
  expect(composer).toContain("raw a rectangle for layout problems");
  expect(composer).toContain("enter save · shift-enter new line · esc cancel");
  expect(composer).toContain("Fix the thing");
  await tui.type("the row under the cursor overlaps the rule");
  const saved = await tui.press("enter");
  expect(saved).toContain("Debug comment");
  expect(saved).toContain(SAVED);
  // The box is gone and the frame behind it is the one it was opened over, with its own footer back.
  expect(saved).not.toContain("enter save · shift-enter new line · esc cancel");
  expect(saved).toContain(HINT);

  expect(tui.written).toHaveLength(1);
  const [{ fileName, text }] = tui.written as [Written];
  const comment = JSON.parse(text) as Record<string, unknown>;
  // The name is the time first, so the folder lists the comments in the order they were written.
  expect(fileName).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-[0-9a-f]{4}\.json$/);
  expect(comment["v"]).toBe(1);
  expect(fileName).toContain(comment["id"] as string);
  expect(comment["at"]).toBe(new Date(EPOCH).toISOString());
  expect(comment["c"]).toBe("the row under the cursor overlaps the rule");
  expect(comment["term"]).toEqual([160, 30]);
  // No rectangle was pointed at, so the file says nothing of one.
  expect(comment["r"]).toBeUndefined();
  expect(typeof comment["sch"]).toBe("string");
  // The step that led here, and the kind of screen it left on top.
  expect(comment["trail"]).toEqual([["j", "home"]]);
  // Nothing changed the settings the store keeps, so the file says nothing about them.
  expect(comment["set"]).toBeUndefined();
  // What each Screen and each pane encodes of itself: a screen says the kind it is, and every pane
  // says its box, the border it is drawn with, what it puts there and the keys it holds.
  expect(comment["stack"]).toEqual([{ s: "home" }]);
  expect(panesOf(comment)).toEqual(["top", "list", "pre", "remark", "foot"]);
  // The list says where its keys are and what its rows are, as data: the Item's number, the Mark it
  // wears and its title, then its author and age.
  const list = (comment["panes"] as Record<string, unknown>[])[1] as Record<string, unknown>;
  expect(list["t"]).toBe("Your PRs and Issues");
  expect(list["cur"]).toBe(1);
  const rows = list["rows"] as (string | (string | number)[])[];
  expect(rows).toHaveLength(3);
  expect(rows[0]).toEqual(["h", "acme/busy"]);
  const item = rows[1] as (string | number)[];
  expect(item[0]).toBe(7);
  expect(item[2]).toBe("Fix the thing");
  // The Mark's own codes, not the glyphs: the state the Item is in, then the review it waits on.
  expect(String(item[1])).toContain("o");
  expect(rows[2]).toBe("owner · just now");
  // The Preview beside it says how it wraps and the rows it shows, its head as codes too.
  const preview = (comment["panes"] as Record<string, unknown>[])[2] as Record<string, unknown>;
  expect(preview["t"]).toBe("Preview");
  expect(preview["wrap"]).toBe(1);
  expect(preview["rows"]).toContainEqual(["#7", "open"]);
  expect(preview["rows"]).toContain("Fix the thing");
  // The footer keeps the keys the frame the comment describes held, the app's own among them.
  expect((comment["panes"] as Record<string, unknown>[]).at(-1)).toMatchObject({
    p: "foot",
    keys: expect.stringContaining("ctrl-o"),
  });
  // What is written is shorter than the frame it describes, and carries no drawn border: the glyphs
  // the terminal needs are the pane's fields here, not its cells.
  expect(text.length).toBeLessThan(was.length);
  expect(text).not.toContain("│");
  expect(was).not.toContain("Debug comment");
});

test("the `?` box is written as its box and its key set, and never the words it draws", async () => {
  const tui = await busy();
  await tui.press("?");
  const comment = await write(tui, "the box covers the row under it");
  expect(panesOf(comment)).toEqual(["top", "list", "pre", "help", "remark", "foot"]);
  const help = (comment["panes"] as Record<string, unknown>[])[3] as Record<string, unknown>;
  expect(help["t"]).toBe("Keys on Home");
  expect(help["bd"]).toBe("s");
  expect(String(help["keys"])).toContain("ctrl-o");
  // The footer under the box is the box's own keys: the screen behind it is what they no longer reach.
  expect((comment["panes"] as Record<string, unknown>[]).at(-1)).toMatchObject({ p: "foot", keys: "? esc" });
  // None of the box's words are in the file.
  expect(JSON.stringify(help)).not.toContain("move between Items");
});

test("Home at a narrow and a wide terminal writes the panes it draws, and each one inside the term", async () => {
  const shapes = [
    [80, 24, ["top", "list", "remark", "foot"]],
    [200, 50, ["top", "list", "pre", "remark", "foot"]],
  ] as const;
  for (const [columns, rows, names] of shapes) {
    const tui = await busy({ columns, rows });
    const comment = await write(tui, "the rule under the top bar is one cell too high");
    expectPanesInside(comment, columns, rows);
    // A narrow Home has no Preview to draw, so it has none to write: the file holds what was there.
    expect(panesOf(comment)).toEqual([...names]);
  }
});

test("`ctrl-z` while pointing gives the mouse back, and the resume asks for it again", async () => {
  // Nothing on Home wants the mouse here: only the pointing does.
  const tui = build();
  await tui.press("ctrl+o");
  expect(tui.asked).toEqual([true]);

  tui.app.press("ctrl+z");
  expect(tui.asked).toEqual([true, false]);

  await tui.show();
  expect(tui.asked).toEqual([true, false, true]);
});

test("`esc` and `ctrl-o` both throw the comment away without writing, and give the frame back", async () => {
  const tui = await busy();
  const before = await tui.text();
  await tui.press("ctrl+o");
  expect(await tui.text()).not.toBe(before);
  expect(await tui.press("escape")).toBe(before);
  await tui.press("ctrl+o");
  expect(await tui.press("ctrl+o")).toBe(before);
  // The key cancels while writing too, and never lands in the remark as an `o`.
  await tui.press("ctrl+o");
  await tui.press("enter");
  await tui.type("half written");
  expect(await tui.press("ctrl+o")).toBe(before);
  expect(tui.written).toEqual([]);
});

test("`ctrl-o` points at Search's field, and what was typed there comes back", async () => {
  const tui = await busy();
  await tui.press("/");
  const typed = await tui.type("thin");
  expect(typed).toContain("Search: type to filter");
  const opened = await tui.press("ctrl+o");
  // The field never sees the key: pointing is the app's, over whatever is on top.
  expect(opened).toContain(POINTING);
  expect(opened).not.toContain("Search: type to filter");
  expect(await tui.press("escape")).toBe(typed);
  expect(tui.written).toEqual([]);
});

test("the file carries the settings the owner changed, and the trail keeps the last 50 steps", async () => {
  const tui = await busy();
  // `w` turns the Preview's wrap off, and the store keeps it between runs: a frame cannot show that.
  await tui.press("w");
  for (let step = 0; step < 60; step++) await tui.press("j");
  await tui.press("ctrl+o");
  await tui.press("enter");
  await tui.type("too much");
  await tui.press("enter");
  const comment = JSON.parse((tui.written[0] as Written).text) as { set?: Record<string, string>; trail: [string, string][] };
  expect(comment.set).toEqual({ "tui.overview.wrap": "off" });
  expect(comment.trail).toHaveLength(50);
  expect(comment.trail.at(-1)).toEqual(["j", "home"]);
  expect(comment.trail.every(([, kind]) => kind === "home")).toBe(true);
});

test("`shift-enter` makes a line, as the Note composer's `enter` does, and the file keeps every word", async () => {
  const tui = await busy();
  await tui.press("ctrl+o");
  await tui.press("enter");
  const words = ["row one", "row two", "row three", "row four", "row five"];
  for (const [index, line] of words.entries()) {
    if (index === 0) await tui.type(line);
    // Two terminals spell the one chord two ways: a shortcut, and the key the kitty keyboard
    // protocol names, `newline` held with shift, which is what a real terminal sends.
    else if (index === 1) {
      await tui.press("shift+enter");
      await tui.type(line);
    } else {
      await tui.send("\x1b[13;2u");
      await tui.type(line);
    }
  }
  // The caret is past the box's rows, so the box shows the window that holds it: the last lines.
  const drawn = await tui.text();
  expect(drawn).toContain("row five");
  await tui.press("enter");
  expect(JSON.parse((tui.written[0] as Written).text)["c"]).toBe(words.join("\n"));
});

test("`alt-enter` writes the comment instead of making a line", async () => {
  const tui = await busy();
  await tui.press("ctrl+o");
  await tui.press("enter");
  await tui.type("one line");
  const saved = await tui.press("alt+enter");
  expect(saved).toContain(SAVED);
  expect(tui.written).toHaveLength(1);
  const comment = JSON.parse((tui.written[0] as Written).text) as { c: string };
  expect(comment.c).toBe("one line");
});

test("the Debug comment composer takes every printable key as text, `?` included", async () => {
  const tui = await busy();
  await tui.press("ctrl+o");
  await tui.press("enter");
  const typing = await tui.type(PRINTABLE);
  // `?`, `/`, `q` and every other printable key is a keystroke of the remark's: none opens the help,
  // a Search or quits over the box.
  expect(typing).toContain(DEBUG_FOOTER);
  expect(typing).toContain("Debug comment");
  await tui.press("enter");
  const comment = JSON.parse((tui.written[0] as Written).text) as { c: string };
  expect(comment.c).toBe(PRINTABLE);
});

/** A mouse report as the terminal sends it (SGR), for a cell counted from 0. */
const report = (code: number, x: number, y: number, end: string): string => `\x1b[<${code};${x + 1};${y + 1}${end}`;

test("a drag sets the rectangle, and the file keeps its box and the cells it covers verbatim", async () => {
  const tui = await busy();
  await tui.press("ctrl+o");
  // The press starts the rectangle at the cell, the drag takes it to the one under the mouse, and
  // the let-go leaves it where the drag left it: the cells are the frame's own, borders included.
  await tui.send(report(0, 5, 3, "M"));
  const dragged = await tui.send(report(32, 20, 5, "M"));
  await tui.send(report(0, 20, 5, "m"));
  // The rectangle is drawn over the frozen frame, and only its edge is: the cells keep their glyphs.
  expect(dragged).toBe(await tui.text());
  expect(dragged.split("\n")[3]).toContain("#7 Fix the thing");
  expect(tui.app.cell(5, 3).inverse).toBe(true);
  expect(tui.app.cell(10, 3).inverse).toBe(true);
  expect(tui.app.cell(10, 4).inverse).toBe(false);
  expect(tui.app.cell(10, 5).inverse).toBe(true);
  expect(tui.app.cell(10, 6).inverse).toBe(false);
  expect(tui.app.cell(4, 4).inverse).toBe(false);
  expect(tui.app.cell(20, 4).inverse).toBe(true);
  expect(tui.app.cell(21, 4).inverse).toBe(false);
  // `enter` moves on to the remark with the rectangle the drag set, then `enter` writes it.
  await tui.press("enter");
  await tui.type("the rule runs under the row");
  await tui.press("enter");
  const comment = JSON.parse((tui.written[0] as Written).text) as { r: { b: number[]; t: string[] } };
  expect(comment.r.b).toEqual([5, 3, 16, 3]);
  expect(comment.r.t).toEqual(["#7 Fix the thing", "owner · just now", "                "]);
});

test("resizing larger while pointing keeps the rectangle and term on the frozen frame", async () => {
  const tui = await busy({ columns: 80, rows: 24 });
  await tui.press("ctrl+o");
  tui.app.resize(120, 30);
  await tui.show();
  // The drag runs past the frozen frame's right edge, which must keep it inside the frame it froze.
  await tui.send(report(0, 70, 1, "M"));
  await tui.send(report(32, 95, 1, "M"));
  await tui.send(report(0, 95, 1, "m"));
  await tui.press("enter");
  await tui.type("the rectangle wrapped past the frame");
  await tui.press("enter");
  const comment = JSON.parse((tui.written[0] as Written).text) as {
    term: number[];
    r: { b: number[]; t: string[] };
    panes: { p: string; b: [number, number, number, number] }[];
  };
  // The saved term and every pane's box are the frozen frame's shape, not the resized terminal's.
  expect(comment.term).toEqual([80, 24]);
  for (const pane of comment.panes) {
    expect(pane.b[0] + pane.b[2]).toBeLessThanOrEqual(80);
    expect(pane.b[1] + pane.b[3]).toBeLessThanOrEqual(24);
  }
  // The rectangle stops at the frozen frame's right edge, and its cells are the frozen row's.
  expect(comment.r.b).toEqual([70, 1, 10, 1]);
  expect(comment.r.t).toEqual(["━━━━━━━━━┓"]);
});

test("resizing larger while writing keeps the saved term and remark box on the frozen frame", async () => {
  const tui = await busy({ columns: 80, rows: 24 });
  await tui.press("ctrl+o");
  await tui.press("enter");
  tui.app.resize(120, 30);
  await tui.show();
  await tui.type("the box grew with the terminal");
  await tui.press("enter");
  const comment = JSON.parse((tui.written[0] as Written).text) as {
    term: number[];
    panes: { p: string; b: [number, number, number, number] }[];
  };
  expect(comment.term).toEqual([80, 24]);
  for (const pane of comment.panes) {
    expect(pane.b[0] + pane.b[2]).toBeLessThanOrEqual(80);
    expect(pane.b[1] + pane.b[3]).toBeLessThanOrEqual(24);
  }
});

test("a right click while pointing sets nothing", async () => {
  const tui = await busy();
  await tui.press("ctrl+o");
  // A right-button press is not the left button dragging a rectangle.
  await tui.send(report(2, 5, 5, "M"));
  await tui.press("enter");
  await tui.type("no rectangle");
  await tui.press("enter");
  const comment = JSON.parse((tui.written[0] as Written).text) as { r?: unknown };
  expect(comment.r).toBeUndefined();
});

test("while pointing the keys place and size the rectangle, a cell at a time", async () => {
  const tui = await busy();
  await tui.press("ctrl+o");
  // A rectangle no key has moved yet is the one cell in the middle of the body: the owner starts
  // from there, and `shift` with an arrow sizes the side that arrow names.
  await tui.press("shift+right");
  await tui.press("shift+right");
  const shaped = await tui.press("shift+down");
  expect(shaped).toContain(POINTING);
  await tui.press("l");
  await tui.press("j");
  await tui.press("enter");
  await tui.type("two rows sit where one should");
  await tui.press("enter");
  const comment = JSON.parse((tui.written[0] as Written).text) as { r: { b: number[]; t: string[] } };
  expect(comment.r.b).toEqual([80, 15, 3, 2]);
  expect(comment.r.t).toEqual(["   ", "   "]);
});

test("pointing asks for the mouse even on a screen that never does, and gives it back after", async () => {
  const tui = build({ debug: true });
  // An empty Home draws nothing to point at and asks for nothing: the terminal's own selection is
  // the owner's, frame after frame.
  tui.store.untrack("acme/busy");
  await tui.show();
  expect(tui.asked).toEqual([]);
  expect(await tui.press("ctrl+o")).toContain(POINTING);
  expect(tui.asked).toEqual([true]);
  // The rectangle is set, and the remark written: the reports are the pointing's, and go with it.
  await tui.send(report(0, 5, 3, "M"));
  await tui.send(report(0, 5, 3, "m"));
  await tui.press("enter");
  expect(tui.asked).toEqual([true, false]);
  await tui.press("enter");
  expect(tui.asked).toEqual([true, false]);
  // A comment given up from pointing gives them back the same way.
  await tui.press("ctrl+o");
  expect(tui.asked).toEqual([true, false, true]);
  await tui.press("escape");
  expect(tui.asked).toEqual([true, false, true, false]);
});

test("pointing holds every key: the frame it froze cannot be typed into, and `?` names its keys", async () => {
  const tui = await busy();
  const pointing = await tui.press("ctrl+o");
  // Nothing typed reaches the frame, and nothing of it reaches a box either.
  expect(await tui.type("abc")).toBe(pointing);
  // The `?` box the pointing opens is its own, over the same frame, and it closes on `?` again.
  const help = await tui.press("?");
  expect(help).toContain("Keys while pointing");
  expect(help).toContain("move the rectangle one cell");
  expect(help).toContain("one column narrower or wider");
  expect(await tui.press("?")).toBe(pointing);
  // `enter` still moves on to the composer, which took none of the typing.
  const composer = await tui.press("enter");
  expect(composer).toContain("Debug comment");
  expect(composer).toContain("raw a rectangle for layout problems");
});

test("the screen underneath is not redrawn on a tick while the comment is pointed at or written", async () => {
  const tui = await busy();
  const opened = await tui.press("ctrl+o");
  // The fake clock moves and the app draws again: the frame under the keys is the one it froze.
  tui.app.frame.redraw();
  tui.app.settle();
  expect(await tui.text()).toBe(opened);
  await tui.press("enter");
  const composer = await tui.text();
  tui.app.frame.redraw();
  tui.app.settle();
  expect(await tui.text()).toBe(composer);
  // A screen that kept drawing would have moved its own cursor here.
  await tui.press("escape");
  expect(await tui.text()).not.toBe(opened);
  expect(tui.written).toEqual([]);
});

test("the Item page and the Preview write their label rows as the names shown", async () => {
  const labels = [
    { name: "bug", color: "d73a4a" },
    { name: "documentation", color: "0075ca" },
  ];
  const tui = await busy({ columns: 200, rows: 50 });
  await tui.store.putRepo("acme/busy", { ...listing(), openPRs: [{ ...pr(), labels }] });
  await tui.show();
  const home = await write(tui, "the preview labels run together");
  expect(paneOf(home, "pre")["rows"]).toContain("bug · documentation");
  tui.store.putItem("acme/busy", 7, { ...itemDetail(), item: { ...itemDetail().item, labels } });
  await tui.press("enter");
  const page = await write(tui, "the header labels run together");
  expect(paneOf(page, "head")["rows"]).toContain("bug · documentation");
});

test("the Item page writes its stack entry and the panes the tab on screen drew", async () => {
  const tui = await busy({ columns: 200, rows: 50 });
  tui.store.putItem("acme/busy", 7, itemDetail());
  await tui.press("enter");
  const comment = await write(tui, "the flags row sits under the title");
  // The Screen's entry: the repository, the Item's number, and nothing of what it opens on — the
  // Overview tab is the default it opens on, so the file leaves it out.
  expect(comment["stack"]).toEqual([{ s: "home" }, { s: "item", r: "acme/busy", n: 7 }]);
  // The page's chrome and its panes: the header, the left column's History over Files, and the right
  // pane's Overview, whose title names both tabs.
  expect(panesOf(comment)).toEqual(["top", "head", "hist", "tree", "over", "remark", "foot"]);
  // The header says what the Item is, as data: its number, its Mark and its title.
  const head = paneOf(comment, "head");
  expect(head["rows"]).toContainEqual(["#7", "open"]);
  expect(head["rows"]).toContain("Fix the thing");
  // The Overview: its pane, the tabbed title on its border, and its body's lines as they were laid.
  const over = paneOf(comment, "over");
  expect(over["bd"]).toBe("s");
  expect(over["t"]).toBe("1 Overview · 3 Diff");
  expect(over["rows"]).toContain("Because it is broken.");
  // The History in the left column: its title, and the entry the cursor is on with the comment under it.
  const hist = paneOf(comment, "hist");
  expect(hist["bd"]).toBe("s");
  expect(String(hist["t"])).toStartWith("2 History");
  expect(JSON.stringify(hist["rows"])).toContain("Stop the retries at once");
  // The Files tree below the History, titled as its own pane.
  expect(paneOf(comment, "tree")).toMatchObject({ bd: "s", t: "4 Files" });
});

test("each tab and the Links list, at two widths, write panes inside the term and less than the frame", async () => {
  const shapes = [
    [120, 30, "overview", ["top", "head", "hist", "tree", "over", "remark", "foot"]],
    [120, 30, "history", ["top", "head", "hist", "tree", "over", "remark", "foot"]],
    [120, 30, "links", ["top", "head", "hist", "tree", "over", "links", "remark", "foot"]],
    [200, 50, "overview", ["top", "head", "hist", "tree", "over", "remark", "foot"]],
    [200, 50, "history", ["top", "head", "hist", "tree", "over", "remark", "foot"]],
    [200, 50, "links", ["top", "head", "hist", "tree", "over", "links", "remark", "foot"]],
  ] as const;
  for (const [columns, rows, where, names] of shapes) {
    const tui = await busy({ columns, rows });
    tui.store.putItem("acme/busy", 7, itemDetail());
    await tui.press("enter");
    // The keys go where the case says: the History's own tab, or the Links list over either one.
    if (where === "history") await tui.press("2");
    if (where === "links") await tui.press("L");
    const was = await tui.text();
    const comment = await write(tui, "these rows are cut");
    const text = (tui.written.at(-1) as Written).text;
    // Whatever the terminal, the tab on screen and the Links list over it are drawn and written. The
    // order is the drawing's — a folded tab takes its line before the open pane is drawn — so the
    // sizes are held to what is on screen, and one order is pinned by the test above.
    expect(panesOf(comment).sort()).toEqual([...names].sort());
    // Every boxed pane the tab draws carries rows: an empty one is a pane nothing was read of. The
    // encoded state stays shorter than the frame it describes, at either size.
    const rowsIn: string[] = (["over", "hist"] as const).filter((name) => paneOf(comment, name)["bd"] === "s");
    if (where === "links") rowsIn.push("links");
    expectCommentFits(comment, { columns, rows, frame: was, text, rowsIn });
  }
});

test("the trail names the kind of screen a step left on top, not the one it was taken on", async () => {
  const tui = await busy();
  // `enter` opens the Item page, so the step is the one that brought the Item's own kind on top.
  await tui.press("enter");
  await tui.press("ctrl+o");
  await tui.press("enter");
  await tui.type("the overview's title wraps here");
  await tui.press("enter");
  const comment = JSON.parse((tui.written[0] as Written).text) as { trail: [string, string][] };
  expect(comment.trail).toEqual([["enter", "item"]]);
});

/** The Item page of a PR whose Diff has something to draw, on the Diff's own tab. */
const onTheDiff = async (options: { columns?: number; rows?: number; detail?: ItemDetail } = {}): Promise<Tui> => {
  const tui = await busy(options);
  tui.store.putItem("acme/busy", 7, options.detail ?? diffDetail());
  await tui.press("enter");
  await tui.press("3");
  return tui;
};

test("the Diff writes its file list and its hunk view as data, row by row", async () => {
  const longLine = Array.from({ length: 24 }, (_, i) => `word${i}`).join(" ");
  const detail: ItemDetail = {
    ...diffDetail(),
    files: [
      {
        path: "src/claims.ts",
        additions: 2,
        deletions: 1,
        patch: ["@@ -1,3 +1,4 @@", " ctx one", "-old line", "+new line", `+${longLine}`].join("\n"),
      },
      { path: "pnpm-lock.yaml", additions: 0, deletions: 0, patch: null },
    ],
  };
  const tui = await onTheDiff({ columns: 240, rows: 50, detail });
  await tui.press("4");
  const comment = await write(tui, "the mark sits on the sign");
  // The Diff's own two panes are the Diff's to write, in the order it draws them, with the History at
  // the top of the left column beside them.
  expect(panesOf(comment)).toEqual(["top", "head", "hist", "tree", "patch", "remark", "foot"]);
  // The file list: its box, its title, and one row per file as drawn — the path, the counts beside it.
  const tree = paneOf(comment, "tree");
  expect(tree).toMatchObject({ bd: "s", t: "4 Files", cur: 1 });
  const treeRows = tree["rows"] as (string | number)[][];
  expect(treeRows).toContainEqual(["src/claims.ts", "+2 −1"]);
  expect(treeRows).toContainEqual(["pnpm-lock.yaml", "+0 −0"]);
  // The hunk view: its box and the tab's title, then the file and the lines as data — the line
  // numbers each side, the text, and the row a Note or a GitHub Comment covers marked with its short code.
  const patch = paneOf(comment, "patch");
  expect(patch).toMatchObject({ bd: "s", t: "1 Overview · 3 Diff" });
  const patchRows = patch["rows"] as (string | (string | number)[])[];
  expect(patchRows).toContainEqual(["src/claims.ts", "+2 −1"]);
  expect(patchRows).toContain("@@ -1,3 +1,4 @@");
  expect(patchRows).toContainEqual([1, 1, "ctx one", "ctx one"]);
  expect(patchRows).toContainEqual([2, 2, "old line", "new line"]);
  // A line too long for the pane is shown cut, and keeps its whole text in `cut`, by its row.
  const cut = patch["cut"] as Record<string, string>;
  const at = Number(Object.keys(cut).find((each) => cut[each] === longLine));
  expect(at).toBeGreaterThanOrEqual(0);
  const cutRow = patchRows[at] as (string | number)[];
  expect(cutRow[1]).toBe(3);
  expect(longLine.startsWith(String(cutRow[2]))).toBe(true);
  expect(String(cutRow[2]).length).toBeLessThan(longLine.length);
});

test("the Diff and the Note composer over it are written inside the term and shorter than the frame", async () => {
  const shapes = [
    [120, 30],
    [200, 50],
  ] as const;
  for (const [columns, rows] of shapes) {
    for (const note of [false, true]) {
      const tui = await onTheDiff({ columns, rows });
      if (note) {
        // The patch takes the keys, its cursor goes to a code row `c` writes a Note on, and the box is
        // open over the Diff when the Debug comment is written.
        await tui.press("j");
        await tui.press("j");
        await tui.press("c");
        await tui.type("Ask what the retry costs.");
      }
      const was = await tui.text();
      const comment = await write(tui, "the note box covers the line under it");
      const text = (tui.written.at(-1) as Written).text;
      // The panes the Diff draws, and the Note's box over it when it is open, all inside the term.
      expect(panesOf(comment)).toContain("tree");
      expect(panesOf(comment)).toContain("patch");
      expect(panesOf(comment).includes("note")).toBe(note);
      // Both Diff panes carry rows, and so does the Note's box: an empty one was never read. The
      // encoded state stays shorter than the frame it describes, box or no box.
      expectCommentFits(comment, {
        columns,
        rows,
        frame: was,
        text,
        rowsIn: note ? ["tree", "patch", "note"] : ["tree", "patch"],
      });
    }
  }
});

test("`ctrl-o` writes a comment while a Note is typed, and the Note comes back as it was", async () => {
  const tui = await onTheDiff({ columns: 120, rows: 30 });
  await tui.press("j");
  await tui.press("j");
  const typing = await tui.press("c");
  expect(typing).toContain("Note on src/claims.ts");
  await tui.type("Remember the retry");
  // The app's key reaches over the Note's box, whose frame is frozen while the comment is pointed at
  // and written: pointing takes the keys first, and `enter` moves on to the comment itself.
  const pointed = await tui.press("ctrl+o");
  expect(pointed).toContain(POINTING);
  expect(pointed).toContain("Remember the retry");
  expect(await tui.press("enter")).toContain("Debug comment");
  await tui.type("the box is one cell too tall");
  await tui.press("enter");
  const comment = JSON.parse((tui.written.at(-1) as Written).text) as Record<string, unknown>;
  // The Note's box is written as its box, its title and the lines it drew, the typed one among them.
  const note = paneOf(comment, "note");
  expect(String(note["t"])).toContain("Note on src/claims.ts");
  expect(note["bd"]).toBe("s");
  expect(note["rows"]).toContain("Remember the retry");
  // What was being typed is still there, with the box's own footer back.
  const back = await tui.text();
  expect(back).toContain("Remember the retry");
  expect(back).toContain("enter new line · ctrl+s save · esc discard");
  expect(back).not.toContain(DEBUG_FOOTER);
});
