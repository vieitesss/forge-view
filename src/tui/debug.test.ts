// Debug mode: `ctrl-]` writes what the owner sees as one JSON file, so what the agent skill reads back
// is what the owner meant. These hold the app's own key path to it — the mark, the footer, `?`, the
// pointing the rectangle is set by, the composer, the write and the two ways out — and the file's
// shape, for the skill and the Items after this one. Nothing here writes to the owner's store: the
// sink collects what a save was handed.

import { expect, test } from "bun:test";
import { createTestApp } from "tui";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import type { ListedPR, RepoItems } from "../github/index.ts";
import { settle } from "../settle.ts";
import { openStore, type Store } from "../store/index.ts";
import { tuiParts } from "./app.ts";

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
  links: [],
  checks: null,
  reviewDecision: null,
  copilot: { verdict: null, pending: false },
  inFlight: true,
});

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
      refreshItem: async () => false,
      start: () => {},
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

/** Writes one Debug comment over the frame the app shows now, and parses the file it made: `enter`
 * past pointing, with no rectangle, then the remark itself. */
const write = async (tui: Tui, words: string): Promise<Record<string, unknown>> => {
  await tui.press("ctrl+]");
  await tui.press("enter");
  await tui.type(words);
  await tui.press("enter");
  const last = tui.written.at(-1) as Written;
  return JSON.parse(last.text) as Record<string, unknown>;
};

/** The panes a comment writes, as the short keys name them, left to right and back to front. */
const panesOf = (comment: Record<string, unknown>): string[] => (comment["panes"] as { p: string }[]).map((pane) => pane.p);

/** The Saved popup's words, as the frame draws them, and the ones a normal run never shows. */
const SAVED = "saved";
const MARK = "debug";
const HINT = "ctrl-] debug comment";
/** The footer while the owner points at the frame, and the frame's own keys it stands in for. */
const POINTING = "h j k l ← ↓ ↑ → point · shift-arrows size · enter comment · ? keys · esc cancel";

test("a run without the sink is a normal run: no mark, no key offered, and the key does nothing", async () => {
  const tui = await busy({ debug: false });
  const before = await tui.text();
  expect(before.split("\n")[0]).not.toContain(MARK);
  expect(before).not.toContain(HINT);
  const help = await tui.press("?");
  expect(help).not.toContain("ctrl-]");
  // The key the doc does not let a normal run answer is still the terminal's: nothing moves.
  const after = await tui.press("ctrl+]");
  expect(after).toBe(help);
  expect(tui.written).toEqual([]);
});

test("Debug mode marks the top bar, offers the key in the footer and lists it under `Everywhere`", async () => {
  const tui = await busy();
  const drawn = await tui.text();
  expect(drawn.split("\n")[0]).toContain(MARK);
  expect(drawn).toContain(HINT);
  const help = await tui.press("?");
  expect(help).toContain("ctrl-]");
  expect(help).toContain("Everywhere");
});

test("`ctrl-]` points at the frame it was pressed on, and `enter` moves on to write the comment", async () => {
  const tui = await busy();
  await tui.press("j");
  const was = await tui.text();
  const opened = await tui.press("ctrl+]");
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
    keys: expect.stringContaining("ctrl-]"),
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
  expect(String(help["keys"])).toContain("ctrl-]");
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
    expect(comment["term"]).toEqual([columns, rows]);
    // A narrow Home has no Preview to draw, so it has none to write: the file holds what was there.
    expect(panesOf(comment)).toEqual([...names]);
    for (const pane of comment["panes"] as { b: [number, number, number, number] }[]) {
      expect(pane.b[2]).toBeGreaterThan(0);
      expect(pane.b[3]).toBeGreaterThan(0);
      expect(pane.b[0] + pane.b[2]).toBeLessThanOrEqual(columns);
      expect(pane.b[1] + pane.b[3]).toBeLessThanOrEqual(rows);
    }
  }
});

test("`esc` and `ctrl-]` both throw the comment away without writing, and give the frame back", async () => {
  const tui = await busy();
  const before = await tui.text();
  await tui.press("ctrl+]");
  expect(await tui.text()).not.toBe(before);
  expect(await tui.press("escape")).toBe(before);
  await tui.press("ctrl+]");
  expect(await tui.press("ctrl+]")).toBe(before);
  expect(tui.written).toEqual([]);
});

test("`ctrl-]` points at Search's field, and what was typed there comes back", async () => {
  const tui = await busy();
  await tui.press("/");
  const typed = await tui.type("thin");
  expect(typed).toContain("Search: type to filter");
  const opened = await tui.press("ctrl+]");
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
  await tui.press("ctrl+]");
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
  await tui.press("ctrl+]");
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

/** A mouse report as the terminal sends it (SGR), for a cell counted from 0. */
const report = (code: number, x: number, y: number, end: string): string => `\x1b[<${code};${x + 1};${y + 1}${end}`;

test("a drag sets the rectangle, and the file keeps its box and the cells it covers verbatim", async () => {
  const tui = await busy();
  await tui.press("ctrl+]");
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

test("while pointing the keys place and size the rectangle, a cell at a time", async () => {
  const tui = await busy();
  await tui.press("ctrl+]");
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
  const tui = await busy();
  // Home is a screen that draws its body another way and asks for nothing: the terminal's own
  // selection is the owner's, frame after frame.
  expect(tui.asked).toEqual([]);
  expect(await tui.press("ctrl+]")).toContain(POINTING);
  expect(tui.asked).toEqual([true]);
  // The rectangle is set, and the remark written: the reports are the pointing's, and go with it.
  await tui.send(report(0, 5, 3, "M"));
  await tui.send(report(0, 5, 3, "m"));
  await tui.press("enter");
  expect(tui.asked).toEqual([true, false]);
  await tui.press("enter");
  expect(tui.asked).toEqual([true, false]);
  // A comment given up from pointing gives them back the same way.
  await tui.press("ctrl+]");
  expect(tui.asked).toEqual([true, false, true]);
  await tui.press("escape");
  expect(tui.asked).toEqual([true, false, true, false]);
});

test("pointing holds every key: the frame it froze cannot be typed into, and `?` names its keys", async () => {
  const tui = await busy();
  const pointing = await tui.press("ctrl+]");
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
  const opened = await tui.press("ctrl+]");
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

test("the trail names the kind of screen a step left on top, not the one it was taken on", async () => {
  const tui = await busy();
  // `enter` opens the Item page, so the step is the one that brought the Item's own kind on top.
  await tui.press("enter");
  await tui.press("ctrl+]");
  await tui.press("enter");
  await tui.type("the overview's title wraps here");
  await tui.press("enter");
  const comment = JSON.parse((tui.written[0] as Written).text) as { trail: [string, string][] };
  expect(comment.trail).toEqual([["enter", "item"]]);
});
