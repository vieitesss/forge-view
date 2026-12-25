import { afterEach, expect, test } from "bun:test";
import { createTestApp, text, widthOf, type Frame, type Rect } from "tui";

import type { PollerStatus } from "../poller/index.ts";
import { commonHints, cornerText, coverPanes, drawClosedTab, drawCopied, drawFloatingBox, drawHelp, drawNotice, drawPane, drawPaneMarks, drawRail, drawTabRow, errorNotice, footerHints, heldNotice, heldNoticeWords, noticeOf, resetPanes, splitPanes, type HelpView } from "./chrome.ts";
import { DARK, LIGHT, usePalette } from "./palette.ts";

/** Each test draws in the light scheme, whatever one it switched to. */
afterEach(() => usePalette(LIGHT));

/** The `?` box on a test app, drawn where a screen's own overlay draws it: a couple of keys, so a
 * narrow box still has a title and a way out to fit on its border. The app says a pass is covered
 * before the box draws, as it does for the screens that raise one. */
const helpApp = (columns: number): ReturnType<typeof createTestApp> => {
  const sections = [{ name: "Diff", entries: [["s", "Split / Stacked"]] as const }];
  const view: HelpView = { top: 0, max: 0, page: 1 };
  return createTestApp({
    columns,
    rows: 12,
    view: (frame: Frame) => {
      resetPanes(frame);
      coverPanes(frame);
      drawHelp(frame, frame.rect, "Keys on the Diff", sections, view);
    },
    keys: () => false,
  });
};

/** The row under `top` that opens with the box's own bottom-left corner. */
const bottomOf = (lines: string[], top: number, corner: string): string => lines.find((line, y) => y > top && line.includes(corner)) ?? "";

test("a pane under a box that takes the keys draws single and muted, though the keys were in it", () => {
  const drawn = (covered: boolean): ReturnType<typeof createTestApp> => {
    const app = createTestApp({
      columns: 24,
      rows: 5,
      view: (frame: Frame) => {
        resetPanes(frame);
        if (covered) coverPanes(frame);
        drawPane(frame, frame.rect, { title: "List", focused: true });
      },
      keys: () => false,
    });
    app.settle();
    return app;
  };
  const keys = drawn(false);
  expect(keys.screen()[0]![0]).toBe("┏");
  expect(keys.cell(0, 0).dim).toBe(false);

  // Under the box the pane is the one without the keys: single corners, its name and border muted.
  const behind = drawn(true);
  const row = behind.screen()[0]!;
  expect(row[0]).toBe("┌");
  expect(row).toContain("┌ List ");
  expect(behind.cell(0, 0).dim).toBe(true);
  expect(behind.cell(row.indexOf("List"), 0).dim).toBe(true);
});

test("a boxed pane says the lines past it in its own borders, clear of its title", () => {
  const app = createTestApp({
    columns: 30,
    rows: 5,
    view: (frame: Frame) => {
      resetPanes(frame);
      drawPane(frame, frame.rect, { title: "Overview", focused: true });
      drawPaneMarks(frame, frame.rect, { title: "Overview", above: 3, below: 4 });
    },
    keys: () => false,
  });
  app.settle();
  const lines = app.screen();
  // The title keeps the top border's left cells, so the mark centred over the border would cut it: it
  // starts after the title instead, and the border runs on under it to the corner.
  expect(lines[0]).toBe("┏ Overview ↑ 3 more lines ━━━┓");
  // Nothing on the bottom border but the corners to keep, so its mark is centred there.
  expect(lines[4]).toBe("┗━━━━━━ ↓ 4 more lines ━━━━━━┛");
});

test("a mark the title pushes right keeps its `…` rather than running into the corner", () => {
  const app = createTestApp({
    columns: 20,
    rows: 5,
    view: (frame: Frame) => {
      resetPanes(frame);
      drawPane(frame, frame.rect, { title: "Overview", focused: true });
      drawPaneMarks(frame, frame.rect, { title: "Overview", above: 3 });
    },
    keys: () => false,
  });
  app.settle();
  // The title holds the border's left cells, so the mark starts past it with nine cells left: it is
  // cut to those, and says so, instead of running under the corner and losing the words' own cut.
  expect(app.screen()[0]).toBe("┏ Overview ↑ 3 mor…┓");
});

test("a pane title names its tabs, the shown one tinted from the palette whichever pane has the keys", () => {
  const shown = (focused: boolean): ReturnType<typeof createTestApp> => {
    const app = createTestApp({
      columns: 46,
      rows: 4,
      view: (frame: Frame) => {
        drawPane(frame, frame.rect, {
          title: {
            tabs: [
              { title: { number: "1", words: "Overview" }, shown: false },
              { title: { number: "3", words: "Diff" }, shown: true },
            ],
          },
          focused,
        });
      },
      keys: () => false,
    });
    app.settle();
    return app;
  };

  for (const focused of [true, false]) {
    const app = shown(focused);
    const row = app.screen()[0]!;
    expect(row).toContain(`${focused ? "┏" : "┌"} 1 Overview · 3 Diff `);
    const overview = row.indexOf("1 Overview");
    const diff = row.indexOf("3 Diff");
    for (let x = overview; x < overview + "1 Overview".length; x += 1) expect(app.cell(x, 0).bg).toBe("default");
    for (let x = diff; x < diff + "3 Diff".length; x += 1) expect(app.cell(x, 0).bg).toBe(LIGHT.focusBg);
    expect(app.cell(row.indexOf("·"), 0).bg).toBe("default");
    expect(app.cell(diff, 0).bold).toBe(true);
  }
});

test("a tabbed title cut at narrow widths keeps its ellipsis and tints only the shown part that fits", () => {
  const pane = (columns: number, shown: 0 | 1): ReturnType<typeof createTestApp> => {
    const app = createTestApp({
      columns,
      rows: 4,
      view: (frame: Frame) => {
        drawPane(frame, frame.rect, {
          title: {
            tabs: [
              { title: { number: "1", words: "Overview" }, shown: shown === 0 },
              { title: { number: "3", words: "Diff" }, shown: shown === 1 },
            ],
          },
          focused: true,
        });
      },
      keys: () => false,
    });
    app.settle();
    return app;
  };

  const first = pane(12, 0);
  expect(first.screen()[0]).toBe("┏ 1 Overv… ┓");
  for (let x = 2; x <= 8; x += 1) expect(first.cell(x, 0).bg).toBe(LIGHT.focusBg);
  expect(first.cell(9, 0).text).toBe("…");
  expect(first.cell(9, 0).bg).toBe("default");

  const hidden = pane(12, 1);
  expect(hidden.screen()[0]).toBe("┏ 1 Overv… ┓");
  for (let x = 0; x < 12; x += 1) expect(hidden.cell(x, 0).bg).toBe("default");

  const partial = pane(19, 1);
  expect(partial.screen()[0]).toBe("┏ 1 Overview · 3… ┓");
  const three = partial.screen()[0]!.indexOf("3");
  expect(partial.cell(three, 0).bg).toBe(LIGHT.focusBg);
  expect(partial.cell(three + 1, 0).text).toBe("…");
  expect(partial.cell(three + 1, 0).bg).toBe("default");
});

test("the rail holds H at its top and F at its middle, each with a line under it, and H alone without F", () => {
  const rail = (rows: number, keys: readonly string[]): ReturnType<typeof createTestApp> => {
    const app = createTestApp({
      columns: 6,
      rows,
      view: (frame: Frame) => drawRail(frame, { x: 1, y: 0, columns: 1, rows }, keys),
      keys: () => false,
    });
    app.settle();
    return app;
  };
  const column = (app: ReturnType<typeof createTestApp>, rows: number): string =>
    Array.from({ length: rows }, (_, y) => app.cell(1, y).text).join("");

  const both = rail(5, ["H", "F"]);
  expect(column(both, 5)).toBe("H│F││");
  expect(both.cell(1, 0).bold).toBe(true);
  expect(both.cell(1, 0).dim).toBe(true);
  expect(both.cell(1, 1).bold).toBe(false);
  expect(both.cell(1, 1).dim).toBe(true);
  expect(column(rail(4, ["H", "F"]), 4)).toBe("H│F│");
  expect(column(rail(4, ["H"]), 4)).toBe("H│││");
  expect(column(rail(1, ["H", "F"]), 1)).toBe("H");
});

test("a box that takes the keys refuses panes nothing told the keys had left them", () => {
  const app = createTestApp({
    columns: 30,
    rows: 8,
    view: (frame: Frame) => {
      const box: Rect = { x: 2, y: 2, columns: 14, rows: 3 };
      // The box takes the keys, and the panes were told nothing: an error, not a pane left marking keys
      // the box took.
      expect(() => drawFloatingBox(frame, box, { title: "Links" })).toThrow();
      // `y`'s popup takes no keys, so it draws over panes nothing told.
      drawFloatingBox(frame, box, { title: "Copied", keys: false });
      // Told first, the box draws.
      coverPanes(frame);
      drawFloatingBox(frame, box, { title: "Links" });
    },
    keys: () => false,
  });
  app.settle();
  expect(app.screen().join("\n")).toContain("┏  Links  ");
});

test("the `?` box takes the keys: heavy square corners, an accent title and a muted way out on the border", () => {
  const app = helpApp(80);
  app.settle();
  const lines = app.screen();
  const top = lines.findIndex((line) => line.includes("Keys on the Diff"));
  const row = lines[top] ?? "";
  const left = row.indexOf("┏");
  const right = row.lastIndexOf("┓");

  // The box that takes the keys draws heavy and square, as the pane it covers did.
  expect(left).toBeGreaterThanOrEqual(0);
  expect(row[right]).toBe("┓");
  const bottom = bottomOf(lines, top, "┗");
  expect(bottom[left]).toBe("┗");
  expect(bottom[right]).toBe("┛");
  // The title opens the border in the accent tone, the way out closes it in the muted one.
  expect(row).toContain("? or esc close ┓");
  expect(app.cell(row.indexOf("Keys on the Diff"), top).fg).toBe(6);
  expect(app.cell(row.indexOf("Keys on the Diff"), top).bold).toBe(true);
  expect(app.cell(row.indexOf("? or esc close"), top).dim).toBe(true);
});

test("a box too narrow for its title and its way out keeps the way out whole and cuts the title", () => {
  const app = helpApp(34);
  app.settle();
  const row = app.screen().find((line) => line.includes("? or esc close")) ?? "";

  expect(row).toContain("…");
  expect(row).not.toContain("Keys on the Diff");
  expect(row.slice(row.indexOf("? or esc close") + "? or esc close".length)).toBe(" ┓");
});

/** What runs between the corners of the bottom border of a box `columns` wide that has `above` and
 * `below` lines past it, as the box `Links` draws. */
const borderOf = (columns: number, above: number, below: number): string => {
  const app = createTestApp({
    columns: columns + 4,
    rows: 8,
    view: (frame: Frame) => {
      coverPanes(frame);
      drawFloatingBox(frame, { x: 2, y: 2, columns, rows: 4 }, { title: "Links", above, below });
    },
    keys: () => false,
  });
  app.settle();
  const bottom = app.screen().find((line) => line.includes("┗")) ?? "";
  return bottom.slice(bottom.indexOf("┗") + 1, bottom.lastIndexOf("┛"));
};

test("a box with lines past it both ways says both counts in one label, in the middle of its border", () => {
  expect(borderOf(39, 2, 5)).toBe("━━ ↑ 2 more lines · ↓ 5 more lines ━━");
});

test("a box too narrow for both counts in words says them bare, still in the middle of its border", () => {
  expect(borderOf(19, 2, 5)).toBe("━━━ ↑ 2 · ↓ 5 ━━━");
});

test("a floating box draws the same in the light and the dark palette", () => {
  const shot = (): { top: string; title: string; note: string } => {
    const app = helpApp(60);
    app.settle();
    const lines = app.screen();
    const top = lines.findIndex((line) => line.includes("Keys on the Diff"));
    const row = lines[top] ?? "";
    return {
      top: row,
      title: `${String(app.cell(row.indexOf("Keys on the Diff"), top).fg)} ${String(app.cell(row.indexOf("Keys on the Diff"), top).bold)}`,
      note: `${String(app.cell(row.indexOf("? or esc close"), top).fg)} ${String(app.cell(row.indexOf("? or esc close"), top).dim)}`,
    };
  };

  const light = shot();
  usePalette(DARK);
  const dark = shot();

  expect(dark).toEqual(light);
});

test("a tab row draws its number as a key hint: bold, the count in the label beside it plain", () => {
  const app = createTestApp({
    columns: 44,
    rows: 4,
    view: (frame: Frame) => drawTabRow(frame, { x: 0, y: 1, columns: frame.rect.columns, rows: 1 }, ["PRs · open · 1", "Issues · open · 18"], 0),
    keys: () => false,
  });
  app.settle();
  const row = app.screen()[1] ?? "";

  // The number that opens the tab is drawn bold, as the `?` box draws its shortcuts: the count the
  // label carries is not, so `1` and `· 1` never read alike.
  expect(row).toStartWith(" 1 PRs · open · 1    2 Issues · open · 18");
  expect(app.cell(1, 1).text).toBe("1");
  expect(app.cell(1, 1).bold).toBe(true);
  expect(app.cell(row.indexOf("PRs"), 1).bold).toBe(false);
  expect(app.cell(row.indexOf("· 1") + 2, 1).bold).toBe(false);
  expect(app.cell(row.indexOf("Issues"), 1).dim).toBe(true);

  // The tab that has the keys stays inverse across its number and its label; the other one is muted,
  // its number bold in the text's own colour, as the `?` box draws a shortcut.
  expect(app.cell(1, 1).inverse).toBe(true);
  expect(app.cell(row.indexOf("PRs"), 1).inverse).toBe(true);
  const second = row.indexOf("2 Issues");
  expect(app.cell(second, 1).bold).toBe(true);
  expect(app.cell(second, 1).dim).toBe(false);
  expect(app.cell(second, 1).inverse).toBe(false);
});

test("a tab row cut at the row's edge goes on drawing its label to the last column", () => {
  const app = createTestApp({
    columns: 12,
    rows: 3,
    view: (frame: Frame) => drawTabRow(frame, { x: 0, y: 1, columns: frame.rect.columns, rows: 1 }, ["PRs · open · 1", "Issues · open · 18"], 0),
    keys: () => false,
  });
  app.settle();

  expect(app.screen()[1]).toBe(" 1 PRs · op…");
});

test("a closed tab is one line of the single border, its number bold and its words muted", () => {
  const closed = (columns: number, words: string): ReturnType<typeof createTestApp> => {
    const app = createTestApp({
      columns,
      rows: 3,
      view: (frame: Frame) => drawClosedTab(frame, { x: 0, y: 1, columns: frame.rect.columns, rows: 1 }, { number: "2", words }),
      keys: () => false,
    });
    app.settle();
    return app;
  };

  // A folded tab draws as the unfocused pane it would be: the border's own line across the row, its
  // title where a pane's border carries it, and the number that opens it bold as it is on a pane.
  const app = closed(40, "History · 27");
  expect(app.screen()[1]).toBe(`─ 2 History · 27 ${"─".repeat(23)}`);
  expect(app.cell(0, 1).text).toBe("─");
  expect(app.cell(2, 1).text).toBe("2");
  expect(app.cell(2, 1).bold).toBe(true);
  expect(app.cell(4, 1).text).toBe("H");
  expect(app.cell(4, 1).bold).toBe(false);
  expect(app.cell(4, 1).dim).toBe(true);

  // A title too long for its line is cut rather than wrapped: the line stays one row at every width.
  expect(closed(12, "History · 27").screen()[1]).toBe("─ 2 Histo… ─");
  expect(closed(4, "History").screen()[1]).toBe("────");
});

test("the `y` popup is a floating box titled Copied, holding the link it copied", () => {
  const url = "https://github.com/acme/busy/pull/7";
  const app = createTestApp({
    columns: 60,
    rows: 8,
    view: (frame: Frame) => drawCopied(frame, frame.rect, url),
    keys: () => false,
  });
  app.settle();
  const lines = app.screen();
  const top = lines.findIndex((line) => line.includes("Copied"));
  const row = lines[top] ?? "";

  expect(row).toContain("╭  Copied  ");
  expect(row.endsWith("╮")).toBe(true);
  expect(lines[top + 1]).toContain(`│ ${url} │`);
  expect(bottomOf(lines, top, "╰").endsWith("╯")).toBe(true);
  // The link keeps the ok tone it had inside the old popup.
  expect(app.cell((lines[top + 1] ?? "").indexOf(url), top + 1).fg).toBe(LIGHT.tone.ok);
});

test("an error notice draws in a popup titled Error, wraps its words, and keeps the failure tone", () => {
  const words = "could not load commit: acme/busy is not tracked, and the store has nothing cached for it";
  const app = createTestApp({
    columns: 40,
    rows: 12,
    view: (frame: Frame) => {
      const body: Rect = { x: 0, y: 1, columns: frame.rect.columns, rows: 10 };
      drawNotice(frame, body, errorNotice(() => 0, words));
    },
    keys: () => false,
  });
  app.settle();
  const lines = app.screen();
  const top = lines.findIndex((line) => line.includes("Error"));

  expect(top).toBeGreaterThan(0);
  expect(lines[top]).toContain("╭  Error  ");
  const bottom = lines.findIndex((line, y) => y > top && line.includes("╰"));
  const inside = lines.slice(top + 1, bottom);
  expect(inside.length).toBeGreaterThan(1);
  expect(inside.every((line) => line.includes("│"))).toBe(true);
  expect(inside.join("\n")).toContain("could not load commit");
  expect(inside.join("\n")).toContain("cached for it");
  expect(app.cell(inside[0]!.indexOf("could"), top + 1).fg).toBe(LIGHT.tone.bad);
});

test("a notice too long for the body wraps up to its height and stops there", () => {
  const words = Array.from({ length: 30 }, (_, at) => `word${at}`).join(" ");
  const app = createTestApp({
    columns: 30,
    rows: 6,
    view: (frame: Frame) => {
      const body: Rect = { x: 0, y: 1, columns: frame.rect.columns, rows: 4 };
      drawNotice(frame, body, noticeOf(() => 0, words));
    },
    keys: () => false,
  });
  app.settle();
  const lines = app.screen();
  const top = lines.findIndex((line) => line.includes("Notice"));
  const bottom = lines.findIndex((line, y) => y > top && line.includes("╰"));

  // The box fills the 4-row body, leaving room for two inside lines and no row outside it.
  expect(top).toBe(1);
  expect(bottom).toBe(4);
  expect(lines[5]).not.toContain("word");
});

test("the Copied popup's gap stops at the body, never blanking the bar or the footer", () => {
  const url = "https://github.com/acme/busy/pull/7";
  const page = "x".repeat(60);
  const app = createTestApp({
    columns: 60,
    rows: 10,
    view: (frame: Frame) => {
      // A drawn page behind the popup, and a bar and a footer outside the body it stands in.
      const body: Rect = { x: 0, y: 1, columns: 60, rows: 8 };
      text(frame, 0, 0, "top bar", 0, frame.rect);
      for (let y = body.y; y < body.y + body.rows; y++) text(frame, 0, y, page, 0, frame.rect);
      text(frame, 0, 9, "footer", 0, frame.rect);
      drawCopied(frame, body, url);
    },
    keys: () => false,
  });
  app.settle();
  const lines = app.screen();

  // The body is 60x8, so the popup's 39 columns start at 21 and its 3 rows end at the body's own
  // bottom row; the gap reaches one cell left and up from it and no further.
  expect(lines[4]).toBe(page);
  expect(lines[5]).toBe("x".repeat(20));
  expect(lines[6]!.slice(0, 21)).toBe(`${page.slice(0, 20)} `);
  expect(lines[6]![21]).toBe("╭");
  // The bar above the body and the footer below it keep their text: the gap is clamped to it.
  expect(lines[0]).toContain("top bar");
  expect(lines[9]).toContain("footer");
});

/** A poller with no repository of its own and nothing backed off: the corner's own state here. */
const quiet: PollerStatus = { repos: [], backedOffUntil: null };

/** Home's own keys, as src/tui/home.ts words them: the entries a footer gives way on first. */
const OWN = "j/k move · enter open · p unpin · r repository";

/** A footer's words: the screen's own entries, then the tail every screen carries. */
const footer = (columns: number, own = OWN): string => footerHints(own, commonHints("q quit"), columns);

test("the tail gives way at its front below 48 columns: ? help and the way out survive every width", () => {
  for (const columns of [30, 40, 47]) {
    const words = footer(columns);
    // The help and the way out are the last two words, however narrow the footer is.
    expect(words.endsWith("? help · q quit")).toBe(true);
    expect(widthOf(words)).toBeLessThanOrEqual(columns);
  }

  // At 40 columns the tail keeps `/ search` and `R reload` before them, and no own entry fits.
  expect(footer(40)).toBe("R reload · / search · ? help · q quit");
  // At 30 the tail's `/ search` still fits, and nothing of the screen's own does.
  expect(footer(30)).toBe("/ search · ? help · q quit");
});

test("a pinned hint survives narrow widths whole beside ? help and the way out", () => {
  const tail = commonHints("q back");

  expect(footerHints("gr readme · j/k scroll", tail, 40, ["gr readme"])).toBe("gr readme · / search · ? help · q back");
  expect(footerHints("gr readme · j/k scroll", tail, 30, ["gr readme"])).toBe("gr readme · ? help · q back");
  expect(footerHints("j/k move", tail, 40)).toBe("R reload · / search · ? help · q back");
});

test("a split leaves one blank column between its panes, and says which column that is", () => {
  const panes = splitPanes({ x: 0, y: 0, columns: 200, rows: 24 }, [80, -100]);

  expect(panes.first).toEqual({ x: 0, y: 0, columns: 80, rows: 24 });
  expect(panes.second).toEqual({ x: 81, y: 0, columns: 119, rows: 24 });
  // The blank column between them: the edge a press takes hold of, here the first pane's own end.
  expect(panes.edge).toBe(80);
});

test("the corner says the data was fetched, so `updated` means the Item's own change", () => {
  const fetched = new Date(Date.UTC(2026, 11, 11, 12, 0, 0));
  const now = fetched.getTime() + 40_000;

  expect(cornerText(quiet, fetched, false, now)).toBe("fetched 40s ago");
});

test("the corner's other states keep their own words", () => {
  const fetched = new Date(Date.UTC(2026, 11, 11, 12, 0, 0));
  const now = fetched.getTime() + 40_000;
  const limited: PollerStatus = { ...quiet, backedOffUntil: new Date(now) };

  expect(cornerText(limited, fetched, false, now).startsWith("GitHub rate limit: resumes ")).toBe(true);
  expect(cornerText(limited, fetched, true, now).startsWith("GitHub rate limit: resumes ")).toBe(true);
  expect(cornerText(quiet, fetched, true, now)).toBe("reloading…");
  expect(cornerText(quiet, null, false, now)).toBe("loading…");
});

test("a notice says its kind, and an error notice reports a failure", () => {
  const clock = () => 1_000;

  expect(noticeOf(clock, "Branch updated").kind).toBe("info");
  expect(errorNotice(clock, "refused").kind).toBe("error");
});

test("a line for work still in flight carries no deadline, so no draw takes it", () => {
  const notice = heldNotice("Update already running");

  expect(heldNoticeWords(notice)).toBe("Update already running");
  expect(heldNoticeWords(noticeOf(() => 0, "Branch updated"))).toBeNull();
  expect(heldNoticeWords(null)).toBeNull();
});
