import { afterEach, expect, test } from "bun:test";
import type { Color } from "tui";

import { channelsOf, contrastOf, luminanceOf } from "../colour.ts";
import { DARK, followBackground, followScheme, LIGHT, palette, schemeNotices, usePalette, type Palette } from "./palette.ts";

// A test that asks for another palette puts the light one back for the rest of the file.
afterEach(() => usePalette(LIGHT));

/** WCAG's relative luminance of a colour the terminal named: 0 for black, 1 for white. */
const luminance = (colour: Color): number => luminanceOf(channelsOf(String(colour)));

/** WCAG's contrast ratio of two colours the terminal named: 1 at the same colour, 21 black on white. */
const contrast = (one: Color, other: Color): number => contrastOf(channelsOf(String(one)), channelsOf(String(other)));

/** How far apart two tones have to be, in plain RGB channels, to read as two colours: a couple of
 * channels' difference is one colour on a terminal cell, however unequal the two hex codes are. */
const APART = 9;

/** The contrast the page behind the row keeps when neither side of it lets every tone hold AA on
 * both grounds: the focused row keeps AA, and the page gives way to this. */
const PAGE_FLOOR = 3.8;

test("the mark a pane keeps without the keys is fainter than the band, and not it", () => {
  // The row that says "you are here" while the keys are elsewhere sits between the page and the band
  // they take: nearer the page than the band is, so the two never read as one row.
  const picked: readonly (readonly [Palette, Color])[] = [
    [LIGHT, "#ffffff"],
    [DARK, "#0e0e0f"],
  ];
  for (const [set, page] of picked) {
    expect(set.markBg).not.toBe(set.focusBg);
    expect(contrast(set.markBg, page)).toBeLessThan(contrast(set.focusBg, page));
  }
});

test("the Comments' yellows are one Sunflower across schemes, and a selection's cursor row takes dark ink on the dark page", () => {
  // The mark says "Comments are on these lines" in one colour, whichever scheme the terminal is in.
  expect(LIGHT.noteMark).toBe("#f5c400");
  expect(DARK.noteMark).toBe("#f5c400");
  expect(LIGHT.selectCursorBg).toBe("#f5c400");
  expect(DARK.selectCursorBg).toBe("#f5c400");

  // The rows a selection holds are a pale Sunflower on the light page, and on the dark one a darker
  // step of it, which keeps the light ink the page draws its code in readable.
  expect(LIGHT.selectBg).toBe("#fdf0bf");
  expect(DARK.selectBg).toBe("#7a6200");
  expect(contrast(DARK.selectBg, "#ffffff" as Color)).toBeGreaterThan(4.5);

  // Full Sunflower leaves the dark page's own ink unreadable, so its cursor row is drawn in dark ink.
  expect(LIGHT.selectCursorInk).toBeNull();
  expect(DARK.selectCursorInk).toBe("#1f2328");
});

test("every light tone reads on the focused row and on the page", () => {
  const under = Object.entries(LIGHT.tone)
    .flatMap(([role, tone]) => [
      [`${role} on focusBg`, contrast(tone, LIGHT.focusBg)],
      [`${role} on the page`, contrast(tone, "#ffffff" as Color)],
    ] as const)
    .filter(([, ratio]) => ratio < 4.5)
    .map(([where, ratio]) => `${where}: ${ratio.toFixed(2)}:1`);
  expect(under).toEqual([]);
});

/** The palette an OSC 11 reply for `page` picks, as the app hands the terminal's answer over. */
const paletteOn = (page: Color): Palette => {
  // Each channel answers in four hex digits, the widest of the forms the reply may take.
  const hex = String(page);
  const four = (at: number): string => hex.slice(at, at + 2).repeat(2);
  followBackground(`11;rgb:${four(1)}/${four(3)}/${four(5)}`);
  return palette();
};

/** The palette's bands, by name. */
const bands = (set: Palette): Record<string, Color> => ({
  focusBg: set.focusBg,
  markBg: set.markBg,
  addBg: set.addBg,
  delBg: set.delBg,
  hunkBg: set.hunkBg,
  addNumberBg: set.addNumberBg,
  delNumberBg: set.delNumberBg,
  panelBg: set.panelBg,
});

/** The set's tones under `need` on `ground`, named for the report. */
const tonesUnder = (set: Palette, ground: Color, need: number, where: string): string[] =>
  Object.entries(set.tone)
    .filter(([, tone]) => contrast(tone, ground) < need)
    .map(([role, tone]) => `${role} ${tone}: ${contrast(tone, ground).toFixed(2)}:1 on ${where} ${ground}`);

/** Every tone too faint to read: AA on the focused row it is drawn on, and `pageNeed` on the page
 * behind that row. */
const unreadable = (set: Palette, page: Color, pageNeed = 4.5): string[] => [
  ...tonesUnder(set, set.focusBg, 4.5, "the focused row"),
  ...tonesUnder(set, page, pageNeed, "the page"),
];

/** How far apart the two nearest of the set's five tones are, in plain RGB channels. */
const closestTones = (set: Palette): number => {
  const rgb = (colour: Color): number[] => [1, 3, 5].map((at) => parseInt(String(colour).slice(at, at + 2), 16));
  const tones = Object.values(set.tone).map(rgb);
  let nearest = Infinity;
  for (let at = 0; at < tones.length; at++)
    for (let other = at + 1; other < tones.length; other++) {
      const one = tones[at]!;
      const two = tones[other]!;
      nearest = Math.min(nearest, Math.hypot(one[0]! - two[0]!, one[1]! - two[1]!, one[2]! - two[2]!));
    }
  return nearest;
};

/** The five tones told apart by whether their two nearest are far enough apart, named for the
 * report. */
const crowded = (set: Palette): string[] => {
  const nearest = closestTones(set);
  return nearest < APART ? [`the two nearest tones are ${nearest.toFixed(1)} apart`] : [];
};

test("the bands sit above a dark background the terminal reports", () => {
  const pages: Color[] = ["#1e1e1e", "#282c34", "#2e3440"];
  for (const page of pages) {
    const set = paletteOn(page);
    const darker = Object.entries(bands(set))
      .filter(([, band]) => luminance(band) <= luminance(page))
      .map(([role, band]) => `${role} ${band} is not above ${page}`);
    expect(darker).toEqual([]);
    expect(unreadable(set, page)).toEqual([]);
  }
});

test("the bands sit below a light background that is not white", () => {
  const page: Color = "#f2efe9";
  const set = paletteOn(page);
  const lighter = Object.entries(bands(set))
    .filter(([, band]) => luminance(band) >= luminance(page))
    .map(([role, band]) => `${role} ${band} is not below ${page}`);
  expect(lighter).toEqual([]);
  expect(unreadable(set, page)).toEqual([]);
});

/** The pages the TUI is drawn on: white, the `#0e0e0f` page DARK was picked on, the terminal themes
 * the owner uses, and the mid-grey a terminal is most likely to answer with. */
const NAMED_PAGES: Color[] = [
  "#ffffff",
  "#fdf6e3",
  "#f2efe9",
  "#0e0e0f",
  "#1e1e1e",
  "#282c34",
  "#2e3440",
  "#7f7f7f",
];

/** Every grey from black to white in steps of eight, and the named pages: a terminal reports any of
 * them, and a mid-grey one is where a tone is easiest to lose. */
const ANY_PAGE: Color[] = [
  ...Array.from({ length: 32 }, (_unused, step) => {
    const channel = (step * 8).toString(16).padStart(2, "0");
    return `#${channel}${channel}${channel}` as Color;
  }),
  ...NAMED_PAGES,
];

/** The greys either side of the point where a page leaves a tone no dark room: both sides of the page
 * squeeze the five tones into near-white or near-black, so the page behind the row gives way. */
const CROWDED_PAGES: Color[] = ["#6a6a6a", "#757575", "#767676"];

test("every tone reads on the focused row and apart from the other four, whatever grey the page is", () => {
  const problems = ANY_PAGE.flatMap((page) => {
    const set = paletteOn(page);
    const onThePage = Object.entries(bands(set))
      .filter(([, band]) => band === page)
      .map(([role, band]) => `${role} is the page itself (${band})`);
    const setProblems = [...unreadable(set, page, PAGE_FLOOR), ...crowded(set), ...onThePage];
    return setProblems.map((problem) => `${page}: ${problem}`);
  });
  expect(problems).toEqual([]);
});

test("the pages the TUI is drawn on keep AA on the focused row and on the page, tones apart", () => {
  const problems = NAMED_PAGES.flatMap((page) => {
    const set = paletteOn(page);
    const setProblems = [...unreadable(set, page), ...crowded(set)];
    return setProblems.map((problem) => `${page}: ${problem}`);
  });
  expect(problems).toEqual([]);
});

test("a page that leaves AA no room on either side drops the page, not the five tones", () => {
  const problems = CROWDED_PAGES.flatMap((page) => {
    const set = paletteOn(page);
    const setProblems = [...unreadable(set, page, PAGE_FLOOR), ...crowded(set)];
    return setProblems.map((problem) => `${page}: ${problem}`);
  });
  expect(problems).toEqual([]);
});

test("a background the set was picked on keeps today's colours", () => {
  expect(paletteOn("#ffffff")).toEqual(LIGHT);
  expect(paletteOn("#0e0e0f")).toEqual(DARK);
});

test("a followed background keeps the scheme the set was picked for", () => {
  // What a code token reads to pick its colour: the two sets are one per scheme, and the pages a
  // terminal reports are blended onto the set of the scheme they belong to.
  followBackground("11;rgb:0e0e/0e0e/0f0f");
  expect(palette().scheme).toBe("dark");
  followBackground("11;rgb:ffff/ffff/ffff");
  expect(palette().scheme).toBe("light");
});

test("a scheme notice is read whole, in pieces, and among the terminal's other traffic", () => {
  // What DEC mode 2031 sends on a theme change: `1` for dark, `2` for light.
  expect(schemeNotices("\x1b[?997;1n")).toEqual({ schemes: ["dark"], carry: "" });
  expect(schemeNotices("\x1b[?997;2n")).toEqual({ schemes: ["light"], carry: "" });

  // A terminal may split a notice anywhere, so the start is held until the chunk that finishes it.
  const split = ["\x1b[?99", "7;2", "n"].reduce(
    (read, chunk) => {
      const { schemes, carry } = schemeNotices(chunk, read.carry);
      return { schemes: [...read.schemes, ...schemes], carry };
    },
    { schemes: [] as string[], carry: "" },
  );
  expect(split).toEqual({ schemes: ["light"], carry: "" });

  // Keys, a mouse report and another question's answer around it change nothing.
  expect(schemeNotices("j\x1b[?997;1n\x1b[<0;3;4M\x1b[?1;2c\x1b[?997;2n").schemes).toEqual(["dark", "light"]);
  // A chunk with no notice in it, and an escape that begins something else, are held back by neither.
  expect(schemeNotices("j\x1b[A\x1b[?997;3n")).toEqual({ schemes: [], carry: "" });
});

test("a scheme notice picks its set untinted, on the page that set was picked on", () => {
  followScheme("dark");
  expect(palette()).toEqual(DARK);
  followScheme("light");
  expect(palette()).toEqual(LIGHT);
});
