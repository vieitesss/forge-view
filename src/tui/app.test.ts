import { afterEach, expect, spyOn, test } from "bun:test";
import { createTestApp, text, type Key } from "tui";

import { fakeClock } from "../fake-clock.ts";
import { ago, listing, pr as listedPR } from "../fixtures.ts";
import type { LocalBranch } from "../local/index.ts";
import { createPoller, OPEN_LOCAL_REFRESH_EVERY_MS } from "../poller/index.ts";
import { settle } from "../settle.ts";
import { openStore, type Store } from "../store/index.ts";
import { createNoticeSlot, screenStack, tuiParts, type TuiDeps } from "./app.ts";
import { COPIED_MS, coverPanes, drawPane, errorNotice } from "./chrome.ts";
import { NF } from "./icons.ts";
import { DARK, LIGHT, usePalette } from "./palette.ts";
import type { HelpEntry, HelpSection, Intent, Screen } from "./screen.ts";

const pr = (number: number) => listedPR("acme/busy", number, { updatedAt: ago(0), body: "" });

/** The parts over an in-memory store, with the repeating redraw handed to the test. */
const parts = (
  options: {
    quit?: () => void;
    store?: Store;
    rows?: number;
    warning?: string;
    local?: () => { repo: string; branches: LocalBranch[]; lastError: string | null }[];
    subscribeLocalChanges?: (listener: (repo: string) => void) => () => void;
    poller?: TuiDeps["poller"];
  } = {},
) => {
  const clock = fakeClock();
  const store = options.store ?? openStore(":memory:", clock);
  let tick = (): void => {};
  let cancelled = 0;
  let asked = 0;
  const writes: string[] = [];
  const deps: TuiDeps = {
    store,
    poller: options.poller ?? {
      status: () => ({ repos: [], backedOffUntil: null }),
      refreshRepo: async () => {},
      refreshMissing: () => {},
      backOff: () => {},
      refreshItem: async () => false,
      start: () => {},
      refreshLocal: async () => {},
      watchLocalBranch: () => () => {},
      watchDefaultBranch: () => () => {},
      localStatus: () => options.local?.() ?? [],
      subscribeLocalChanges: options.subscribeLocalChanges ?? (() => () => {}),
    },
    clock,
    open: () => {},
    quit: options.quit ?? (() => {}),
    warning: options.warning ?? null,
    ask: () => {
      asked += 1;
    },
    scheme: (bytes) => writes.push(bytes),
    // Written beside the scheme's bytes, so a test reads the order the terminal gets both in.
    mouse: (on) => writes.push(on ? "mouse on" : "mouse off"),
    setTimer: (each) => {
      tick = each;
      return () => {
        cancelled += 1;
      };
    },
  };
  const built = tuiParts(deps);
  const app = createTestApp({ columns: 120, rows: options.rows ?? 16, view: built.view, keys: built.key });
  /** Answers the app's background question as the terminal does: an OSC 11 reply on stdin. */
  const reply = (colour: string): void => app.input(`\x1b]11;${colour}\x1b\\`);
  /** Sends the terminal's own input, as DEC mode 2031's scheme notices arrive on it. */
  const notice = (chunk: string): void => built.notice(chunk);
  return {
    ...built,
    app,
    store,
    clock,
    reply,
    notice,
    asked: () => asked,
    written: () => writes,
    tick: () => tick(),
    cancelled: () => cancelled,
  };
};

/** ctrl-z as `tui` hands it to the parts: the key it stops the process on when nothing answers it. */
const ctrlZ: Key = { name: "char", text: "z", base: "z", event: "press", ctrl: true, alt: false, shift: false, alone: true };

// A test that asks for the dark palette puts the light one back for the rest of the file.
afterEach(() => usePalette(LIGHT));

test("the timer draws what the poller wrote, without a key", async () => {
  const tui = parts();
  tui.store.track("acme/busy");
  await tui.store.putRepo("acme/busy", {
    repo: "acme/busy",
    url: "https://github.com/acme/busy",
    openPRs: [pr(7)],
    openIssues: [],
    closedPRsLast30Days: [],
    closedLast30Days: [],
  });

  tui.tick();
  tui.app.settle();

  expect(tui.app.screen().join("\n")).toContain("#7");
});

test("y raises no timer of its own: the tick retires the popup, and stopping leaves nothing pending", async () => {
  // Watches only for a timer scheduled by the popup itself: the parts' own tick is injected.
  const timers = spyOn(globalThis, "setTimeout");
  try {
    const tui = parts();
    tui.store.track("acme/busy");
    await tui.store.putRepo("acme/busy", {
      repo: "acme/busy",
      url: "https://github.com/acme/busy",
      openPRs: [pr(7)],
      openIssues: [],
      closedPRsLast30Days: [],
      closedLast30Days: [],
    });
    tui.tick();
    tui.app.settle();
    timers.mockClear();

    tui.app.press("y");
    const popup = tui.app.screen().join("\n");
    expect(popup).toContain("Copied");
    expect(popup).toContain("https://github.com/acme/busy/pull/7");

    tui.clock.advance(COPIED_MS);
    tui.tick();
    tui.app.settle();
    tui.stop();

    expect(tui.app.copied()).toEqual(["https://github.com/acme/busy/pull/7"]);
    expect(tui.app.screen().join("\n")).not.toContain("Copied");
    expect(timers).not.toHaveBeenCalled();
  } finally {
    timers.mockRestore();
  }
});

/** A Home that raises a timed error on `e` and hands `y` a URL, over a clock the test moves. */
const popupStack = () => {
  const clock = fakeClock();
  const notices = createNoticeSlot();
  const screen: Screen = {
    ...repository("Home", "the body"),
    key: (input) => {
      if (input.text === "y") return { kind: "copied", url: "https://github.com/acme/busy/pull/7" };
      if (input.text === "e") {
        notices.emit(errorNotice(clock, "could not load"));
        return true;
      }
      return false;
    },
  };
  const stack = screenStack(screen, { quit: () => {}, clock, notices });
  const app = createTestApp({ columns: 120, rows: 16, view: stack.view, keys: stack.key });
  return { app, clock };
};

test("the newest popup wins: an error after a copy draws the error", () => {
  const tui = popupStack();
  tui.app.press("y");
  tui.app.settle();
  expect(tui.app.screen().join("\n")).toContain("Copied");

  tui.clock.advance(1);
  tui.app.press("e");
  tui.app.settle();
  const lines = tui.app.screen().join("\n");
  expect(lines).toContain("Error");
  expect(lines).toContain("could not load");
  expect(lines).not.toContain("Copied");
});

test("the newest popup wins: a copy after an error draws Copied", () => {
  const tui = popupStack();
  tui.app.press("e");
  tui.app.settle();
  expect(tui.app.screen().join("\n")).toContain("Error");

  tui.clock.advance(1);
  tui.app.press("y");
  tui.app.settle();
  const lines = tui.app.screen().join("\n");
  expect(lines).toContain("Copied");
  expect(lines).toContain("https://github.com/acme/busy/pull/7");
  expect(lines).not.toContain("Error");
});

test("q ends the app through the quit it was handed", () => {
  let quits = 0;
  const tui = parts({ quit: () => (quits += 1) });

  tui.app.press("q");

  expect(quits).toBe(1);
});

test("stopping the parts cancels the redraw, once", () => {
  const tui = parts();

  tui.stop();
  tui.stop();

  expect(tui.cancelled()).toBe(1);
});

/** A Home with one PR that carries a diff in its body: the focused row, and the Preview's diff. */
const homeWithDiff = async (tui: ReturnType<typeof parts>): Promise<void> => {
  tui.store.track("acme/busy");
  await tui.store.putRepo("acme/busy", {
    repo: "acme/busy",
    url: "https://github.com/acme/busy",
    openPRs: [{ ...pr(7), checks: "SUCCESS", body: "```diff\n@@ -1,2 +1,2 @@\n-const b = 2;\n+const b = 3;\n```" }],
    openIssues: [],
    closedPRsLast30Days: [],
    closedLast30Days: [],
  });
};

/** The row the list's Item is on: the state glyph and its number, which the Preview's ref never
 * puts together. */
const itemRow = (lines: readonly string[]): number => {
  const y = lines.findIndex((line) => line.includes(`${NF.pullRequest} #7`));
  expect(y, "#7 on screen").toBeGreaterThanOrEqual(0);
  return y;
};

test("a dark terminal draws the focused row and a body's diff in the dark palette", async () => {
  const tui = parts({ rows: 24 });
  await homeWithDiff(tui);
  tui.tick();
  tui.app.settle();

  // The terminal answers the app's OSC 11 question: its background is #0e0e0f, the page DARK was picked on.
  tui.reply("rgb:0e0e/0e0e/0f0f");

  const lines = tui.app.screen();
  const y = itemRow(lines);
  // The focused Item's two rows sit on the dark tint, from edge to edge.
  for (const row of [y, y + 1]) expect(tui.app.cell(1, row).bg).toBe(DARK.focusBg);
  // The checks dot keeps its state colour, in the dark set.
  expect(tui.app.cell(lines[y]!.indexOf(NF.dot), y).fg).toBe(DARK.tone.ok);
  // A diff in the Preview's body bands its lines the way the dark scheme does.
  const added = lines.findIndex((line) => line.includes("+const b = 3;"));
  const removed = lines.findIndex((line) => line.includes("-const b = 2;"));
  expect(tui.app.cell(lines[added]!.indexOf("+const b = 3;"), added).bg).toBe(DARK.addBg);
  expect(tui.app.cell(lines[removed]!.indexOf("-const b = 2;"), removed).bg).toBe(DARK.delBg);
});

test("a light answer, or none, keeps the light palette", async () => {
  const tui = parts();
  await homeWithDiff(tui);
  tui.tick();
  tui.app.settle();

  // No answer: the light palette the TUI has always drawn in.
  expect(tui.app.cell(1, itemRow(tui.app.screen())).bg).toBe(LIGHT.focusBg);

  tui.reply("rgb:0e0e/0e0e/0f0f");
  expect(tui.app.cell(1, itemRow(tui.app.screen())).bg).toBe(DARK.focusBg);

  tui.reply("rgb:ffff/ffff/ffff");
  expect(tui.app.cell(1, itemRow(tui.app.screen())).bg).toBe(LIGHT.focusBg);
});

test("only the background's answer picks the palette, not another question's", async () => {
  const tui = parts();
  await homeWithDiff(tui);
  tui.tick();
  tui.app.settle();

  tui.reply("rgb:0e0e/0e0e/0f0f");
  expect(tui.app.cell(1, itemRow(tui.app.screen())).bg).toBe(DARK.focusBg);

  // The terminal also answers an OSC 10 foreground question, which is not the background's: the
  // reply's text is `10;rgb:ffff/ffff/ffff` with its own query number in front.
  tui.app.input("\x1b]10;rgb:ffff/ffff/ffff\x1b\\");
  expect(tui.app.cell(1, itemRow(tui.app.screen())).bg).toBe(DARK.focusBg);
});

test("a dark scheme notice draws at once in the dark palette, and a light one draws back", async () => {
  const tui = parts();
  await homeWithDiff(tui);
  tui.tick();
  tui.app.settle();
  expect(tui.app.cell(1, itemRow(tui.app.screen())).bg).toBe(LIGHT.focusBg);

  // The terminal changed to its dark scheme and said so, as DEC mode 2031 reports it.
  tui.notice("\x1b[?997;1n");
  tui.app.settle();
  expect(tui.app.cell(1, itemRow(tui.app.screen())).bg).toBe(DARK.focusBg);
  // A notice names no colour: the background is asked again for the page to retint the set on.
  expect(tui.asked()).toBe(1);

  // Back to the light scheme, the notice split across two chunks as a terminal may send it.
  tui.notice("\x1b[?99");
  tui.app.settle();
  expect(tui.app.cell(1, itemRow(tui.app.screen())).bg).toBe(DARK.focusBg);
  tui.notice("7;2n");
  tui.app.settle();
  expect(tui.app.cell(1, itemRow(tui.app.screen())).bg).toBe(LIGHT.focusBg);
  expect(tui.asked()).toBe(2);
});

test("the background asked again after a notice retints the set that notice picked", async () => {
  const tui = parts();
  await homeWithDiff(tui);
  tui.tick();
  tui.app.settle();

  tui.notice("\x1b[?997;1n");
  tui.app.settle();
  const untinted = tui.app.cell(1, itemRow(tui.app.screen())).bg;
  expect(untinted).toBe(DARK.focusBg);

  // The terminal answers that question: its page is not the one the dark set was picked on, so the
  // focused row takes the band blended onto it instead of the set's own tint.
  tui.reply("rgb:1e1e/1e1e/1e1e");
  const retinted = tui.app.cell(1, itemRow(tui.app.screen())).bg;
  expect(retinted).not.toBe(untinted);
  expect(retinted).not.toBe(LIGHT.focusBg);
});

test("the terminal's answer to the background question is not a key press", () => {
  const tui = parts({ warning: "another TUI is running on this store" });
  const before = tui.app.screen().join("\n");

  tui.reply("rgb:0e0e/0e0e/0f0f");

  // Every key dismisses the warning; the reply is not a key, so the warning and the rest of the
  // screen's text stay as they were.
  expect(tui.app.screen().join("\n")).toBe(before);
  expect(before).toContain("another TUI is running on this store");
});

test("ctrl-z gives the scheme mode back, and leaves the stop itself to the app", () => {
  const tui = parts();

  // `tui` stops the process only when the app's key handler answers nothing: the mode goes back
  // before the terminal leaves, so a theme that changes while the app is stopped never reaches the
  // shell holding the terminal as a notice typed into it.
  expect(tui.key(ctrlZ, tui.app.frame)).toBe(false);
  expect(tui.written()).toEqual(["\x1b[?2031l"]);
});

test("ctrl-z suspends with the help box open, and the box is still open after the resume", () => {
  const tui = parts();
  tui.app.press("?");
  expect(tui.app.screen().join("\n")).toContain("Keys on Home");

  // The box answers every key, but `tui` stops the process only on a `ctrl-z` nothing answers: an
  // open box must not keep the owner in the terminal.
  expect(tui.key(ctrlZ, tui.app.frame)).toBe(false);
  expect(tui.written()).toEqual(["\x1b[?2031l"]);

  // The frame that takes the terminal back asks the scheme again, and the box the owner was
  // reading is still there.
  tui.tick();
  tui.app.settle();
  expect(tui.written()).toEqual(["\x1b[?2031l", "\x1b[?2031h\x1b[?996n"]);
  expect(tui.app.screen().join("\n")).toContain("Keys on Home");
});

test("ctrl-z suspends from the startup warning, and the warning survives the resume", () => {
  const tui = parts({ warning: "another TUI is running on this store" });
  expect(tui.app.screen().join("\n")).toContain("another TUI is running on this store");

  expect(tui.key(ctrlZ, tui.app.frame)).toBe(false);
  expect(tui.written()).toEqual(["\x1b[?2031l"]);

  // The warning is still true, and it is the owner's to dismiss when they are back in the app.
  tui.tick();
  tui.app.settle();
  expect(tui.app.screen().join("\n")).toContain("another TUI is running on this store");
});

test("ctrl-z gives the mouse back with the terminal, and the frame after the resume asks for it again", async () => {
  const tui = parts();
  tui.store.track("acme/busy");
  await tui.store.putRepo("acme/busy", listing("acme/busy", [pr(7)]));
  tui.tick();
  tui.app.settle();
  expect(tui.written()).toEqual(["mouse on"]);

  // The shell under the stopped app would otherwise get the mouse's codes typed into it.
  tui.app.press("ctrl+z");
  expect(tui.written()).toEqual(["mouse on", "mouse off", "\x1b[?2031l"]);

  tui.tick();
  tui.app.settle();
  expect(tui.written()).toEqual(["mouse on", "mouse off", "\x1b[?2031l", "\x1b[?2031h\x1b[?996n", "mouse on"]);
});

test("the frame after a resume asks the terminal's scheme again, and only that frame does", () => {
  const tui = parts();
  tui.app.press("ctrl+z");
  // Nothing is asked while the app is stopped: the mode is off and there is no frame to draw.
  expect(tui.written()).toEqual(["\x1b[?2031l"]);

  // The frame that takes the terminal back asks the scheme again, for a theme changed meanwhile.
  tui.tick();
  tui.app.settle();
  expect(tui.written()).toEqual(["\x1b[?2031l", "\x1b[?2031h\x1b[?996n"]);

  tui.tick();
  tui.app.settle();
  expect(tui.written()).toEqual(["\x1b[?2031l", "\x1b[?2031h\x1b[?996n"]);
});

/** A repository view standing in for the ones still to come: it draws, and the app draws around it. */
const repository = (name: string, body: string): Screen => ({
  breadcrumb: () => [name],
  draw: (frame, rect) => {
    text(frame, rect.x, rect.y, body, frame.styles.style({ bold: true }), rect);
    return null;
  },
  key: () => false,
  hints: () => "1 2 tabs",
  encode: () => ({ stack: { s: "home" }, panes: [] }),
  helpTitle: () => "Keys on the Repository",
  help: () => [{ name: "Everywhere", entries: [["1 2", "PRs / Issues"]] }],
});

/** An Item page standing in for the real one: it names itself the way the page does, `owner/name#314`. */
const itemPage = (repo: string, number: number, link?: Screen): Screen => ({
  ...repository(`#${number}`, `Item ${number}`),
  breadcrumb: () => [`${repo}#${number}`],
  key: (input) => (input.name === "enter" && link ? { kind: "push", screen: link } : false),
});

/** A stack over a Home that remembers its focus, and pushes a Repository view on `enter`. */
const stackOf = () => {
  const repo = repository("acme/busy", "the repository's PRs");
  let focus = 0;
  const home: Screen = {
    breadcrumb: () => ["Home"],
    draw: (frame, rect) => {
      text(frame, rect.x, rect.y, `focused Item ${focus}`, frame.styles.style({ bold: true }), rect);
      return null;
    },
    key: (input) => {
      if (input.name === "down" || input.text === "j") {
        focus += 1;
        return true;
      }
      if (input.name === "enter") return { kind: "push", screen: repo };
      return false;
    },
    hints: () => "j k move",
    encode: () => ({ stack: { s: "home" }, panes: [] }),
    helpTitle: () => "Keys on Home",
    help: () => [{ name: "Everywhere", entries: [["j k", "move between Items"]] }],
  };
  let quits = 0;
  const stack = screenStack(home, { quit: () => (quits += 1), clock: fakeClock() });
  const app = createTestApp({ columns: 80, rows: 10, view: stack.view, keys: stack.key });
  return { app, stack, quits: () => quits };
};

/** A screen drawing one pane with the keys in it, which says whether a box of its own takes them. */
const paned = (covers: boolean): Screen => ({
  ...repository("Home", "the body"),
  // A box narrow enough to leave the pane's own corner in view at 40 columns, so a test can read it.
  helpTitle: () => "Keys on Home",
  help: () => [{ name: "Everywhere", entries: [["j k", "move"]] }],
  draw: (frame, rect) => {
    // A screen whose box takes the keys says so before its panes draw, as Search and the Links list do.
    if (covers) coverPanes(frame);
    drawPane(frame, rect, { title: "List", focused: true });
    return null;
  },
});

test("the panes hear a box takes the keys from the screen that draws it, before they draw", () => {
  const drawn = (covers: boolean): string[] => {
    const stack = screenStack(paned(covers), { quit: () => {}, clock: fakeClock() });
    const app = createTestApp({ columns: 40, rows: 8, view: stack.view, keys: stack.key });
    app.settle();
    return app.screen();
  };

  // No box over them: the pane is the one the keys are in, heavy and in the accent tone.
  expect(drawn(false)[1]![0]).toBe("┏");
  // A box that takes the keys stands over it: the pane draws as the one without the keys does.
  expect(drawn(true)[1]![0]).toBe("┌");
});

test("the `?` box dims the panes only where it draws: a body with no room for it leaves their border", () => {
  const drawn = (columns: number, rows: number): string[] => {
    const stack = screenStack(paned(false), { quit: () => {}, clock: fakeClock() });
    const app = createTestApp({ columns, rows, view: stack.view, keys: stack.key });
    app.press("?");
    return app.screen();
  };

  // A body with room for the box: it draws over the pane, which draws as the one without the keys.
  const over = drawn(40, 8);
  expect(over.some((line) => line.includes("Keys on Home"))).toBe(true);
  expect(over[1]![0]).toBe("┌");
  // Under three body rows and under eight columns the box draws nothing, and nothing is called over:
  // the pane keeps the border that marks the keys, as it does with no box at all.
  for (const [columns, rows] of [[40, 5], [7, 8]] as const) {
    const nothing = drawn(columns, rows);
    expect(nothing.some((line) => line.includes("Keys on Home"))).toBe(false);
    expect(nothing[1]![0]).toBe("┏");
  }
});

/** How a key reads in a screen's record of what it was given: `q`, `escape`, `ctrl+c`. */
const label = (input: Key): string => `${input.ctrl ? "ctrl+" : ""}${input.name === "char" ? input.text : input.name}`;/** A screen on top of Home that takes every key it is given, and remembers which. */
const claiming = (seen: string[]): Screen => ({
  ...repository("acme/busy", "the claiming screen"),
  key: (input) => {
    seen.push(label(input));
    return true;
  },
});

/** A stack over a Home that pushes `pushed` on `enter`, and nothing else. */
const pushing = (pushed: Screen) => {
  const home: Screen = {
    ...repository("Home", "the home body"),
    key: (input) => (input.name === "enter" ? { kind: "push", screen: pushed } : false),
  };
  let quits = 0;
  const stack = screenStack(home, { quit: () => (quits += 1), clock: fakeClock() });
  const app = createTestApp({ columns: 80, rows: 10, view: stack.view, keys: stack.key });
  return { app, stack, quits: () => quits };
};

test("the app asks the terminal for the mouse only on a change, and gives it back when it stops", () => {
  const asked: boolean[] = [];
  let wants = false;
  const home: Screen = { ...repository("Home", "the home body"), wantsMouse: () => wants };
  const stack = screenStack(home, { quit: () => {}, clock: fakeClock(), mouse: (on) => asked.push(on) });
  const app = createTestApp({ columns: 80, rows: 10, view: stack.view, keys: stack.key });
  /** Draws a frame, as the redraw that follows a key or the poller's tick does. */
  const frame = (): void => {
    app.frame.redraw();
    app.settle();
  };

  // A screen that asks for nothing leaves the terminal's own selection alone, frame after frame.
  frame();
  frame();
  expect(asked).toEqual([]);

  wants = true;
  frame();
  frame();
  expect(asked).toEqual([true]);

  wants = false;
  frame();
  expect(asked).toEqual([true, false]);

  // A screen on top that still wants it gives it back when the app stops, and only once.
  wants = true;
  frame();
  stack.stop();
  stack.stop();
  expect(asked).toEqual([true, false, true, false]);
});

test("the screen on top gets q, h, ?, esc and ctrl-c first: the app neither pops nor quits for it", () => {
  const seen: string[] = [];
  const { app, stack, quits } = pushing(claiming(seen));
  app.press("enter");
  app.settle();

  for (const shortcut of ["q", "h", "?", "escape", "ctrl+c"]) app.press(shortcut);
  app.settle();

  expect(seen).toEqual(["q", "h", "?", "escape", "ctrl+c"]);
  expect(stack.screens()).toHaveLength(2);
  expect(quits()).toBe(0);
  // The app's own `?` never opened, so the screen is still drawn as it was.
  expect(app.screen().join("\n")).toContain("the claiming screen");
  expect(app.screen().join("\n")).not.toContain("PRs / Issues");
});

test("the keys box is as wide as its entries, so only a narrow screen cuts a meaning short", () => {
  // The longest meaning the Diff's overlay writes: wider than the 54 columns the box used to keep.
  const meaning = "file: unfold it in the diff, jump to it, focus the diff; folder: unfold";
  const screen = (): Screen => ({
    ...repository("acme/busy", "the body"),
    help: () => [{ name: "Diff, tree focused", entries: [["tree: enter, l", meaning]] }],
  });
  const helpOver = (columns: number): string => {
    const stack = screenStack(screen(), { quit: () => {}, clock: fakeClock() });
    const app = createTestApp({ columns, rows: 8, view: stack.view, keys: stack.key });
    app.press("?");
    app.settle();
    return app.screen().join("\n");
  };

  expect(helpOver(120)).toContain(meaning);

  // A screen narrower than the box keeps the shortcut column and cuts the meaning only: its own
  // last column says so with an ellipsis.
  const narrow = helpOver(60);
  expect(narrow).toContain("tree: enter, l");
  expect(narrow).not.toContain(meaning);
  expect(narrow).toContain("…");
});

test("a screen that declines a key leaves the app's answer to it: h and esc pop, ? opens help", () => {
  const { app, stack, quits } = pushing(repository("acme/busy", "the repository's PRs"));

  app.press("enter");
  app.settle();
  app.press("h");
  app.settle();
  expect(stack.screens()).toHaveLength(1);

  app.press("enter");
  app.settle();
  app.press("escape");
  app.settle();
  expect(stack.screens()).toHaveLength(1);
  expect(quits()).toBe(0);

  app.press("enter");
  app.settle();
  app.press("?");
  app.settle();
  // The screen's own keys, under the title that names the screen.
  expect(app.screen().join("\n")).toContain("Keys on the Repository");
  expect(app.screen().join("\n")).toContain("PRs / Issues");
});

test("popping a screen stops what it holds", () => {
  let stopped = 0;
  const { app, stack } = pushing({ ...repository("acme/busy", "the repository's PRs"), stop: () => (stopped += 1) });
  app.press("enter");
  app.settle();

  app.press("escape");
  app.settle();

  expect(stopped).toBe(1);
  expect(stack.screens()).toHaveLength(1);
});

test("a replace intent swaps the top screen", () => {
  const second = repository("second", "the second body");
  const first: Screen = {
    ...repository("first", "the first body"),
    key: (input) => (input.name === "enter" ? { kind: "replace", screen: second } : false),
  };
  const { app, stack } = pushing(first);

  app.press("enter");
  app.settle();
  expect(app.screen().join("\n")).toContain("the first body");

  app.press("enter");
  app.settle();

  expect(stack.screens()).toHaveLength(2);
  expect(app.screen().join("\n")).toContain("Home › second");
  expect(app.screen().join("\n")).toContain("the second body");
  expect(app.screen().join("\n")).not.toContain("the first body");
});

test("a pushed screen draws with the breadcrumb the stack makes, and Home under it keeps its focus", () => {
  const { app, stack } = stackOf();

  app.press("j");
  app.press("enter");
  app.settle();

  expect(app.screen().join("\n")).toContain("Home › acme/busy");
  expect(app.screen().join("\n")).toContain("the repository's PRs");
  expect(app.screen().join("\n")).not.toContain("focused Item");
  expect(stack.screens()).toHaveLength(2);

  app.press("escape");
  app.settle();

  expect(app.screen().join("\n")).toContain("Home");
  expect(app.screen().join("\n")).toContain("focused Item 1");
  expect(app.screen().join("\n")).not.toContain("the repository's PRs");
  expect(stack.screens()).toHaveLength(1);
});

test("esc on Home has nowhere to go, and leaves the screen as it was", () => {
  const { app, stack } = stackOf();

  app.press("escape");
  app.settle();

  expect(stack.screens()).toHaveLength(1);
  expect(app.screen().join("\n")).toContain("focused Item 0");
});

test("the bar drops the repository an Item names when the Repository view under it is that repository", () => {
  const item = itemPage("acme/busy", 34);
  const repoView: Screen = {
    ...repository("acme/busy", "the repository's PRs"),
    key: (input) => (input.name === "enter" ? { kind: "push", screen: item } : false),
  };
  const { app } = pushing(repoView);

  app.press("enter");
  app.settle();
  app.press("enter");
  app.settle();

  expect(app.screen()[0]).toContain("Home › acme/busy › #34");
  expect(app.screen().join("\n")).toContain("Item 34");
});

test("the bar drops the repository under an Item only when the crumb names it whole", () => {
  // `acme/foo` is a prefix of `acme/foobar`, but not its repository: the Item keeps its whole crumb.
  const item = itemPage("acme/foobar", 1);
  const repoView: Screen = {
    ...repository("acme/foo", "the repository's PRs"),
    key: (input) => (input.name === "enter" ? { kind: "push", screen: item } : false),
  };
  const { app } = pushing(repoView);

  app.press("enter");
  app.settle();
  app.press("enter");
  app.settle();

  expect(app.screen()[0]).toContain("Home › acme/foo › acme/foobar#1");
});

test("the bar names a Link's repository, once for each Item that named it", () => {
  /** The trail from Home down two Item pages, the second being the first's Link. */
  const trailTo = (link: Screen): string => {
    const { app } = pushing(itemPage("acme/busy", 1, link));
    app.press("enter");
    app.settle();
    app.press("enter");
    app.settle();
    return app.screen()[0]!;
  };

  // A Link into another repository says which repository its Item is in: nothing under it named
  // that one.
  expect(trailTo(itemPage("other/repo", 34))).toContain("Home › acme/busy#1 › other/repo#34");

  // A Link inside the same repository names that repository again: each Item page says where it is,
  // and only the Repository view's own name under an Item in it is dropped.
  expect(trailTo(itemPage("acme/busy", 34))).toContain("Home › acme/busy#1 › acme/busy#34");
});

test("the bar joins an Item to its repository when no Repository view is under it", () => {
  const { app } = pushing(itemPage("acme/busy", 34));

  app.press("enter");
  app.settle();

  // Home names no repository, so the Item is where the repository is said: one crumb, as the page
  // names itself, and no `›` between the repository and the number.
  expect(app.screen()[0]).toContain("Home › acme/busy#34");
  expect(app.screen()[0]).not.toContain("acme/busy › #34");
});

test("the keys every screen answers work over a pushed screen: help, q back, ctrl-c quit", () => {
  const { app, quits } = stackOf();
  app.press("enter");
  app.settle();

  app.press("?");
  app.settle();
  // The pushed screen's own keys, under the title that names the screen.
  expect(app.screen().join("\n")).toContain("Keys on the Repository");
  expect(app.screen().join("\n")).toContain("PRs / Issues");
  app.press("escape");
  app.settle();
  expect(app.screen().join("\n")).not.toContain("PRs / Issues");

  // `q` goes back rather than ending the app, as it does on Home.
  app.press("q");
  app.settle();
  expect(app.screen().join("\n")).toContain("focused Item 0");
  expect(quits()).toBe(0);

  app.press("ctrl+c");
  expect(quits()).toBe(1);
});

test("every footer ends with the same keys, and the help and the way out survive 80 columns", () => {
  const { app } = stackOf();

  // Home is the whole stack, so it says quit; a pushed screen says back. The keys before them are
  // the same segment on every screen.
  expect(app.screen().at(-1)?.trimEnd()).toBe("j k move · o y link · R reload · / search · ? help · q quit");

  app.press("enter");
  app.settle();
  const pushed = app.screen().at(-1)?.trimEnd() ?? "";
  expect(pushed).toBe("1 2 tabs · o y link · R reload · / search · ? help · q back");
  expect([...pushed].length).toBeLessThanOrEqual(80);
});

test("a pasted q is text, not keys: the app does not quit on one", () => {
  const { app, quits } = stackOf();

  // Two characters arrive in one read, so neither is a keystroke of its own.
  app.input("qq");
  app.settle();

  expect(quits()).toBe(0);
  expect(app.screen().join("\n")).toContain("focused Item 0");
});

test("a screen's late intent is dropped when it left the stack before the answer landed", async () => {
  const third = repository("acme/other", "the other repository's PRs");
  /** What the second screen answers later, which the test lands by hand. */
  let land = (_: boolean | Intent): void => {};
  const answered = new Promise<boolean | Intent>((resolve) => {
    land = resolve;
  });
  const second: Screen = { ...repository("acme/busy", "the waiting screen"), key: (input) => (input.text === "z" ? answered : false) };
  const home: Screen = { ...repository("Home", "the home body"), key: (input) => (input.name === "enter" ? { kind: "push", screen: second } : false) };
  const stack = screenStack(home, { quit: () => {}, clock: fakeClock() });
  const app = createTestApp({ columns: 80, rows: 10, view: stack.view, keys: stack.key });

  app.press("enter");
  app.press("z");
  // The screen that asked leaves the stack before GitHub answers it: `esc` goes back to Home.
  app.press("escape");
  app.settle();
  expect(stack.screens()).toHaveLength(1);

  land({ kind: "replace", screen: third });
  await settle();

  // Nothing of what the screen that is gone asked for is applied: Home is still the only screen.
  expect(stack.screens()[0]).toBe(home);
  expect(app.screen().join("\n")).toContain("the home body");
});

test("a screen's rejected late answer is caught, and applies nothing", async () => {
  const unhandled: string[] = [];
  const watch = (reason: unknown): void => {
    unhandled.push(reason instanceof Error ? reason.message : String(reason));
  };
  process.on("unhandledRejection", watch);
  /** What the screen's key rejects with, which the test lands by hand. */
  let fail = (_: unknown): void => {};
  const answered = new Promise<boolean | Intent>((_, reject) => {
    fail = reject;
  });
  let redraws = 0;
  const home: Screen = { ...repository("Home", "the home body"), key: (input) => (input.name === "enter" ? answered : false) };
  const stack = screenStack(home, { quit: () => {}, clock: fakeClock(), redraw: () => (redraws += 1) });
  const app = createTestApp({ columns: 80, rows: 10, view: stack.view, keys: stack.key });

  app.press("enter");
  fail(new Error("the screen's key threw"));
  await settle();
  process.off("unhandledRejection", watch);

  // The screen said nothing the app can draw: nothing is applied, and no frame is owed.
  expect(unhandled).toEqual([]);
  expect(stack.screens()).toHaveLength(1);
  expect(redraws).toBe(0);
});

test("a late intent that lands after the app stopped is dropped, and draws nothing", async () => {
  /** What the screen's key answers later, which the test lands by hand. */
  let land = (_: boolean | Intent): void => {};
  const answered = new Promise<boolean | Intent>((resolve) => {
    land = resolve;
  });
  let asked = false;
  let redraws = 0;
  const home: Screen = {
    ...repository("Home", "the home body"),
    key: (input) => {
      if (input.name !== "enter" || asked) return false;
      asked = true;
      return answered;
    },
  };
  const stack = screenStack(home, { quit: () => stack.stop(), clock: fakeClock(), redraw: () => (redraws += 1) });
  const app = createTestApp({ columns: 80, rows: 10, view: stack.view, keys: stack.key });

  app.press("enter");
  // The owner quits while the Track the key asked for is still in flight.
  app.press("ctrl+c");
  land({ kind: "replace", screen: repository("acme/other", "the other repository's PRs") });
  await settle();

  // Nothing of what the stopped app was asked for is applied, and no frame is drawn for it.
  expect(stack.screens()).toHaveLength(1);
  expect(app.screen().join("\n")).toContain("the home body");
  expect(redraws).toBe(0);
});

test("a store that fails under a draw draws its error, and the app lives on", async () => {
  // A store, as the TUI keeps it, with Home drawing from it. Nothing here touches the disk,
  // so the read that fails fails every time rather than when SQLite's page cache misses.
  const real = openStore(":memory:", fakeClock());
  real.track("acme/busy");
  await real.putRepo("acme/busy", {
    repo: "acme/busy",
    url: "https://github.com/acme/busy",
    openPRs: [pr(7)],
    openIssues: [],
    closedPRsLast30Days: [],
    closedLast30Days: [],
  });
  /** Whether the store's reads have started failing, which the test lands by hand. */
  let failing = false;
  const store: Store = {
    ...real,
    getRepo: (repo) => {
      if (failing) throw new Error("disk I/O error");
      return real.getRepo(repo);
    },
  };
  let quits = 0;
  const tui = parts({ store, quit: () => (quits += 1) });
  tui.tick();
  tui.app.settle();
  expect(tui.app.screen().join("\n")).toContain("#7");

  // The store's read fails from under the draw: what a `sandbox --fresh` leaves a store another
  // process still holds open, and the error SQLite answers that read with.
  failing = true;

  // The draw reads a store that fails: the frame says so instead of the throw reaching the frame
  // loop, which is what takes the whole process down.
  tui.tick();
  expect(() => tui.app.screen()).not.toThrow();
  const lines = tui.app.screen().join("\n");
  expect(lines).toContain("could not draw this frame: disk I/O error");
  // Nothing else needs working: the keys still answer and the next frame still draws.
  tui.app.press("ctrl+c");
  expect(quits).toBe(1);
  tui.tick();
  expect(tui.app.screen().join("\n")).toContain("could not draw this frame");
});

/** A screen whose `?` box is the one under test: Home's frame, with the title and sections given. */
const boxed = (title: string, sections: HelpSection[]): Screen => ({
  ...repository("acme/busy", "the body"),
  helpTitle: () => title,
  help: () => sections,
});

/** That screen on a test app, with the keys that open and scroll its box. */
const boxApp = (screen: Screen, columns: number, rows: number) => {
  const stack = screenStack(screen, { quit: () => {}, clock: fakeClock() });
  const app = createTestApp({ columns, rows, view: stack.view, keys: stack.key });
  const press = (key: string): string[] => {
    app.press(key);
    app.settle();
    return app.screen();
  };
  return { open: () => press("?"), press };
};

test("the box names the screen, groups its keys under the keymap's headings, and says how it closes", () => {
  const { open } = boxApp(
    boxed("Keys on the Diff", [
      { name: "Everywhere", entries: [["q esc", "back"]] },
      { name: "Diff", entries: [["s", "Split / Stacked (remembered)"]] },
    ]),
    120,
    20,
  );

  const lines = open();
  const top = lines.find((line) => line.includes("Keys on the Diff")) ?? "";
  // The screen's name on the border's left, the box's own key on its right, both on the top row.
  expect(top).toContain("Keys on the Diff");
  expect(top).toContain("? or esc close");
  // The way out is padded like the title: a space either side of it on the border.
  expect(top).toContain("━ ? or esc close ┓");
  const inside = lines.join("\n");
  expect(inside).toContain("Everywhere");
  expect(inside).toContain("Split / Stacked (remembered)");
  // While the box is open the footer is the box's, not the screen's.
  expect(lines.at(-1)).toBe("Help: ? or esc close");
});

test("the sections run into two columns when the body is wide, and stack when it is not", () => {
  const sections: HelpSection[] = [
    { name: "Everywhere", entries: [["d u, ctrl-d ctrl-u", "half a page"]] },
    { name: "Diff", entries: [["s", "Split / Stacked"]] },
  ];
  // The first section's heading sits against the box's left border; the second is either beside it,
  // mid-row, or under the first section's keys, at the border again.
  const top = (lines: string[]): number => lines.findIndex((line) => line.includes("┃Everywhere"));

  // 160 columns hold a meaning beside each shortcut in both columns: the two headings share the
  // box's first row, so neither column starts a row lower than the other.
  const wide = boxApp(boxed("Keys on the Diff", sections), 160, 20).open();
  const first = wide[top(wide)]!;
  expect(first).toContain("Everywhere");
  expect(first).toContain("Diff");
  expect(first.indexOf("Diff")).toBeGreaterThan(first.indexOf("Everywhere"));
  expect(wide[top(wide) + 1]).toContain("d u, ctrl-d ctrl-u");
  expect(wide[top(wide) + 1]).toContain("Split / Stacked");

  // 80 do not: the sections stack, and the second heading falls below the first section's key.
  const narrow = boxApp(boxed("Keys on the Diff", sections), 80, 20).open();
  expect(narrow[top(narrow) + 1]).toContain("d u, ctrl-d ctrl-u");
  expect(narrow[top(narrow) + 1]).not.toContain("Diff");
  expect(narrow.findIndex((line) => line.includes("┃Diff"))).toBeGreaterThan(top(narrow) + 1);
});

test("a box taller than the body scrolls to its last key, and its border says how far it has left", () => {
  // Zero-padded, so one key's name is not part of another's.
  const entries: HelpEntry[] = Array.from({ length: 20 }, (_, index) => [`K${String(index).padStart(2, "0")}`, "a meaning"]);
  const { open, press } = boxApp(boxed("Keys on the Diff", [{ name: "Diff", entries }]), 80, 12);

  const first = open().join("\n");
  expect(first).toContain("K00");
  expect(first).not.toContain("K19");
  // How much of the box is left sits on its bottom border.
  expect(first).toMatch(/↓ \d+ more lines/);

  // The box's own keys move it a line or half a page, as the lists' do: one line down scrolls the
  // section's heading away, and half a page takes the first key with it.
  const oneDown = press("j").join("\n");
  expect(oneDown).toContain("↑ 1 more line");
  expect(oneDown).toContain("K00");
  expect(oneDown).not.toContain("│Diff");
  const paged = press("d").join("\n");
  expect(paged).not.toContain("K00");

  const last = press("G").join("\n");
  expect(last).toContain("K19");
  expect(last).not.toContain("K00");
  expect(last).toMatch(/↑ \d+ more lines/);
  expect(last).not.toContain("↓");
});

test("the box blanks every column it covers, so the screen beneath shows through nowhere", () => {
  const columns = 80;
  const screen: Screen = {
    ...repository("acme/busy", ""),
    // Every cell of the body says so, and none of it may show inside the box.
    draw: (frame, rect) => {
      for (let y = rect.y; y < rect.y + rect.rows; y++) text(frame, rect.x, y, "~".repeat(rect.columns), frame.styles.style({}), rect);
      return null;
    },
    helpTitle: () => "Keys on the Diff",
    // A meaning wide enough that the box takes the body's whole width.
    help: () => [{ name: "Diff", entries: [["s", "Split / Stacked".padEnd(120, ".")]] }],
  };

  const lines = boxApp(screen, columns, 12).open();
  const top = lines.findIndex((line) => line.includes("Keys on the Diff"));
  const bottom = lines.findIndex((line, index) => index > top && line.includes("┗"));
  expect(top).toBeGreaterThanOrEqual(0);
  expect(bottom).toBeGreaterThan(top);
  expect(lines.slice(top, bottom + 1).join("\n")).not.toContain("~");
});

test("the poller's local change signal redraws Home, and stopping the app ends the subscription", () => {
  let listener = (_repo: string): void => {};
  let stopped = 0;
  const branches: LocalBranch[] = [
    {
      repository: "acme/busy",
      branch: "feature",
      worktreePath: "/tmp/busy/feature",
      worktreeFolder: "feature",
      head: "a".repeat(40),
      baseSha: "b".repeat(40),
      lastPushed: null,
      lastPushedFallback: false,
      prHeadMissing: false,
      unpushedCount: 0,
      dirty: false,
      prNumber: null,
      prunable: false,
    },
  ];
  const tui = parts({
    local: () => [{ repo: "acme/busy", branches, lastError: null }],
    subscribeLocalChanges: (onChange) => {
      listener = onChange;
      return () => {
        stopped += 1;
      };
    },
  });
  tui.store.track("acme/busy");
  tui.tick();
  tui.app.settle();
  expect(tui.app.screen().join("\n")).toContain("feature");

  branches.push({ ...branches[0]!, branch: "new-branch", worktreeFolder: "new-branch" });
  listener("acme/busy");
  tui.app.settle();

  expect(tui.app.screen().join("\n")).toContain("new-branch");
  tui.stop();
  expect(stopped).toBe(1);
});

test("enter on a Home Local branch row opens its page, and esc returns to Home", () => {
  const branches: LocalBranch[] = [
    {
      repository: "acme/busy",
      branch: "feature",
      worktreePath: "/tmp/busy/feature",
      worktreeFolder: "feature",
      head: "a".repeat(40),
      baseSha: "b".repeat(40),
      lastPushed: null,
      lastPushedFallback: false,
      prHeadMissing: false,
      unpushedCount: 0,
      dirty: false,
      prNumber: null,
      prunable: false,
    },
  ];
  const tui = parts({ local: () => [{ repo: "acme/busy", branches, lastError: null }] });
  tui.store.track("acme/busy");
  tui.tick();
  tui.app.settle();

  tui.app.press("enter");
  tui.app.settle();
  expect(tui.app.screen()[0]).toContain("Home › acme/busy › feature");
  expect(tui.app.screen().join("\n")).not.toContain("not there yet");

  tui.app.press("escape");
  tui.app.settle();
  expect(tui.app.screen()[0]).toContain("Home");
  expect(tui.app.screen()[0]).not.toContain("Home ›");
});

test("the Local branch page on screen keeps its 2-second refresh after another one closes over it", async () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  const unpushed = new Map([["acme/first", 1], ["acme/second", 1]]);
  for (const repo of unpushed.keys()) store.track(repo);
  const ticks = new Map<number, () => void>();
  /** Every repository whose Local branches the poller read, in order. */
  let reads: string[] = [];
  const poller = createPoller({
    store,
    clock,
    fetchRepo: async (repo) => listing(repo),
    fetchProbe: async (_repo, etag) => ({ changed: false, etag }),
    viewer: async () => "owner",
    setTimer: (tick, everyMs) => {
      ticks.set(everyMs, tick);
      return () => {};
    },
    localSnapshot: async (_store, repo) => {
      reads.push(repo);
      const unpushedCount = unpushed.get(repo)!;
      const branch: LocalBranch = {
        repository: repo,
        branch: repo === "acme/first" ? "alpha" : "beta",
        worktreePath: `/tmp/${repo}`,
        worktreeFolder: "work",
        head: "a".repeat(40),
        baseSha: "b".repeat(40),
        lastPushed: "c".repeat(40),
        lastPushedFallback: false,
        prHeadMissing: false,
        unpushedCount,
        dirty: false,
        prNumber: null,
        prunable: false,
      };
      return { branches: [branch], lastError: null, fingerprint: String(unpushedCount) };
    },
  });
  const tui = parts({ store, poller });
  /** Lets what a key or a tick started land, then reads the screen. */
  const shown = async (): Promise<string> => {
    await settle();
    tui.app.frame.redraw();
    tui.app.settle();
    return tui.app.screen().join("\n");
  };
  /** Passes 2 seconds and answers which repositories the poller read in them. */
  const twoSeconds = async (): Promise<string[]> => {
    await settle();
    reads = [];
    ticks.get(OPEN_LOCAL_REFRESH_EVERY_MS)!();
    await settle();
    return reads;
  };
  const openFromSearch = async (branch: string): Promise<void> => {
    tui.app.press("/");
    tui.app.type(branch);
    await shown();
    tui.app.press("enter");
    expect((await shown()).split("\n")[0]).toContain(`› ${branch}`);
  };
  poller.start();
  await shown();
  expect(await twoSeconds()).toEqual([]);

  await openFromSearch("alpha");
  tui.app.press("2");
  expect(await shown()).toContain("Unpushed · 1 commit");
  await openFromSearch("beta");
  expect(await twoSeconds()).toEqual(["acme/second"]);

  tui.app.press("q");
  expect((await shown()).split("\n")[0]).toContain("› alpha");
  unpushed.set("acme/first", 2);
  expect(await twoSeconds()).toEqual(["acme/first"]);
  expect(await shown()).toContain("Unpushed · 2 commits");

  // Search over the page leaves its refresh running.
  tui.app.press("/");
  expect(await twoSeconds()).toEqual(["acme/first"]);
  tui.app.press("escape");

  tui.app.press("q");
  expect((await shown()).split("\n")[0]).not.toContain("alpha");
  expect(await twoSeconds()).toEqual([]);
  tui.stop();
  await poller.stop();
});

test("enter and l on a Home prunable Local branch row open nothing, so no git runs in it", () => {
  const branches: LocalBranch[] = [
    {
      repository: "acme/busy",
      branch: "9623535",
      worktreePath: "/private/tmp/fs-cli-330",
      worktreeFolder: "fs-cli-330",
      head: "a".repeat(40),
      baseSha: null,
      lastPushed: null,
      lastPushedFallback: false,
      prHeadMissing: false,
      unpushedCount: 0,
      dirty: false,
      prNumber: null,
      prunable: true,
    },
  ];
  const tui = parts({ local: () => [{ repo: "acme/busy", branches, lastError: null }] });
  tui.store.track("acme/busy");
  tui.tick();
  tui.app.settle();

  expect(tui.app.screen().join("\n")).toContain("prunable");
  for (const key of ["enter", "l"]) {
    tui.app.press(key);
    tui.app.settle();
    expect(tui.app.screen()[0]).toContain("Home");
    expect(tui.app.screen()[0]).not.toContain("Home ›");
  }
});
