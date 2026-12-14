// Debug mode: `ctrl-]` writes what the owner sees as one JSON file, so what the agent skill reads back
// is what the owner meant. These hold the app's own key path to it — the mark, the footer, `?`, the
// composer, the write and the two ways out — and the file's shape, for the skill and the Items after
// this one. Nothing here writes to the owner's store: the sink collects what a save was handed.

import { expect, test } from "bun:test";
import { createTestApp } from "tui";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import type { ListedPR, RepoItems } from "../github/index.ts";
import { settle } from "../settle.ts";
import { openStore, type Store } from "../store/index.ts";
import { tuiParts } from "./app.ts";
import type { Screen } from "./screen.ts";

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
  /** The screen now, once the work a key started has landed. */
  show: () => Promise<string[]>;
  text: () => Promise<string>;
  /** The screen now, as one string. */
  press: (shortcut: string) => Promise<string>;
  /** Types into whatever holds the keys. */
  type: (words: string) => Promise<string>;
}

/**
 * The whole app over an in-memory store, wide enough that Home draws its Preview and the composer has
 * room, in Debug mode unless `debug` is false: the sink collects the files instead of writing them.
 */
const build = (options: { debug?: boolean; columns?: number; rows?: number } = {}): Tui => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  const written: Written[] = [];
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
const HINT = "ctrl-] debug comment";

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

test("`ctrl-]` opens a Debug comment on the frame it was pressed on, and `enter` writes it", async () => {
  const tui = await busy();
  await tui.press("j");
  const was = await tui.text();
  const opened = await tui.press("ctrl+]");
  // The composer floats over the frame the owner is describing, which is still behind it.
  expect(opened).toContain("Debug comment");
  // The empty body says what a comment is most useful with; the caret's block takes its first cell.
  expect(opened).toContain("raw a rectangle for layout problems");
  expect(opened).toContain("enter save · alt-enter new line · esc cancel");
  expect(opened).toContain("Fix the thing");
  await tui.type("the row under the cursor overlaps the rule");
  const saved = await tui.press("enter");
  expect(saved).toContain("Debug comment");
  expect(saved).toContain(SAVED);
  // The box is gone and the frame behind it is the one it was opened over, with its own footer back.
  expect(saved).not.toContain("enter save · alt-enter new line · esc cancel");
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
  expect(typeof comment["sch"]).toBe("string");
  // The step that led here, and the kind of screen it left on top.
  expect(comment["trail"]).toEqual([["j", "home"]]);
  // Nothing changed the settings the store keeps, so the file says nothing about them.
  expect(comment["set"]).toBeUndefined();
  // What the last Item writes: what each Screen and each pane encodes of itself.
  expect(comment["stack"]).toBeUndefined();
  expect(comment["panes"]).toBeUndefined();
  expect(was).not.toContain("Debug comment");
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

test("`ctrl-]` opens the composer over Search's field, and what was typed there comes back", async () => {
  const tui = await busy();
  await tui.press("/");
  const typed = await tui.type("thin");
  expect(typed).toContain("Search: type to filter");
  const opened = await tui.press("ctrl+]");
  // The field never sees the key: the composer is the app's, over whatever is on top.
  expect(opened).toContain("Debug comment");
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
  await tui.type("too much");
  await tui.press("enter");
  const comment = JSON.parse((tui.written[0] as Written).text) as { set?: Record<string, string>; trail: [string, string][] };
  expect(comment.set).toEqual({ "tui.overview.wrap": "off" });
  expect(comment.trail).toHaveLength(50);
  expect(comment.trail.at(-1)).toEqual(["j", "home"]);
  expect(comment.trail.every(([, kind]) => kind === "home")).toBe(true);
});

test("`alt-enter` makes a line, as the Note composer's `enter` does, and the file keeps every word", async () => {
  const tui = await busy();
  await tui.press("ctrl+]");
  const words = ["row one", "row two", "row three", "row four", "row five"];
  for (const [index, line] of words.entries()) {
    if (index > 0) await tui.press("alt+enter");
    await tui.type(line);
  }
  // The caret is past the box's rows, so the box shows the window that holds it: the last lines.
  const drawn = await tui.text();
  expect(drawn).toContain("row five");
  await tui.press("enter");
  expect(JSON.parse((tui.written[0] as Written).text)["c"]).toBe(words.join("\n"));
});

test("the screen underneath is not redrawn on a tick while the comment is written", async () => {
  const tui = await busy();
  const opened = await tui.press("ctrl+]");
  // The fake clock moves and the app draws again: the frame under the box is the one it froze.
  tui.app.frame.redraw();
  tui.app.settle();
  expect(await tui.text()).toBe(opened);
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
  await tui.type("the overview's title wraps here");
  await tui.press("enter");
  const comment = JSON.parse((tui.written[0] as Written).text) as { trail: [string, string][] };
  expect(comment.trail).toEqual([["enter", "item"]]);
});

/** A Screen this file builds for the two tests that need a kind the app's own screens do not offer. */
const named = (title: string): Screen => ({
  breadcrumb: () => [title],
  draw: () => null,
  key: () => false,
  hints: () => "",
  helpTitle: () => `Keys on ${title}`,
  help: () => [],
});

test("a screen's kind is read off the name it gives its `?`, and an unnamed one is an Item page", async () => {
  const { screenKind } = await import("./debug.ts");
  expect(screenKind(named("Home"))).toBe("home");
  expect(screenKind(named("Search"))).toBe("search");
  expect(screenKind(named("Repository view"))).toBe("repo");
  expect(screenKind(named("the Diff"))).toBe("item");
  expect(screenKind(named("the History"))).toBe("item");
});
