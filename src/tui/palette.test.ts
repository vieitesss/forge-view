import { afterEach, expect, test } from "bun:test";
import type { Color } from "tui";

import { DARK, followBackground, LIGHT, palette, usePalette, type Palette } from "./palette.ts";

// A test that asks for another palette puts the light one back for the rest of the file.
afterEach(() => usePalette(LIGHT));

/** WCAG's linear channel: the gamma the eye sees a 0–255 channel through. */
const linear = (channel: number): number => {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

/** WCAG's relative luminance of a `#rrggbb` colour: 0 for black, 1 for white. */
const luminance = (colour: Color): number => {
  const hex = String(colour);
  const channels = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  return 0.2126 * linear(channels[0]!) + 0.7152 * linear(channels[1]!) + 0.0722 * linear(channels[2]!);
};

/** WCAG's contrast ratio of two `#rrggbb` colours: 1 at the same colour, 21 black on white. */
const contrast = (one: Color, other: Color): number => {
  const [lighter, darker] = [luminance(one), luminance(other)].sort((left, right) => right - left) as [number, number];
  return (lighter + 0.05) / (darker + 0.05);
};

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
  addBg: set.addBg,
  delBg: set.delBg,
  hunkBg: set.hunkBg,
  panelBg: set.panelBg,
});

/** The tones with less than AA's 4.5:1 on the set's focused row or on the page behind it, named for
 * the report. */
const tonesUnderAA = (set: Palette, page: Color): string[] =>
  Object.entries(set.tone)
    .flatMap(([role, tone]) => [set.focusBg, page].map((ground) => [`${role} ${tone}`, tone, ground] as const))
    .filter(([, tone, ground]) => contrast(tone, ground) < 4.5)
    .map(([name, tone, ground]) => `${name}: ${contrast(tone, ground).toFixed(2)}:1 on ${ground}`);

test("the bands sit above a dark background the terminal reports", () => {
  const pages: Color[] = ["#1e1e1e", "#282c34", "#2e3440"];
  for (const page of pages) {
    const set = paletteOn(page);
    const darker = Object.entries(bands(set))
      .filter(([, band]) => luminance(band) <= luminance(page))
      .map(([role, band]) => `${role} ${band} is not above ${page}`);
    expect(darker).toEqual([]);
    expect(tonesUnderAA(set, page)).toEqual([]);
  }
});

test("the bands sit below a light background that is not white", () => {
  const page: Color = "#f2efe9";
  const set = paletteOn(page);
  const lighter = Object.entries(bands(set))
    .filter(([, band]) => luminance(band) >= luminance(page))
    .map(([role, band]) => `${role} ${band} is not below ${page}`);
  expect(lighter).toEqual([]);
  expect(tonesUnderAA(set, page)).toEqual([]);
});

/** Every grey from black to white in steps of eight, and the pages the other tests name: a terminal
 * reports any of them, and a mid-grey one is where a tone is easiest to lose. */
const ANY_PAGE: Color[] = [
  ...Array.from({ length: 32 }, (_unused, step) => {
    const channel = (step * 8).toString(16).padStart(2, "0");
    return `#${channel}${channel}${channel}` as Color;
  }),
  "#ffffff",
  "#fdf6e3",
  "#f2efe9",
  "#0e0e0f",
  "#1e1e1e",
  "#282c34",
  "#2e3440",
];

test("every tone reads on the focused row and on the page, whatever grey the page is", () => {
  const problems = ANY_PAGE.flatMap((page) => {
    const set = paletteOn(page);
    const tones = Object.values(set.tone);
    const repeated = tones.filter((tone, at) => tones.indexOf(tone) !== at);
    const onThePage = Object.entries(bands(set))
      .filter(([, band]) => band === page)
      .map(([role, band]) => `${role} is the page itself (${band})`);
    return [
      ...tonesUnderAA(set, page).map((under) => `${page}: ${under}`),
      ...(repeated.length ? [`${page}: ${repeated.join(", ")} repeat a tone`] : []),
      ...onThePage.map((one) => `${page}: ${one}`),
    ];
  });
  expect(problems).toEqual([]);
});

test("a background the set was picked on keeps today's colours", () => {
  expect(paletteOn("#ffffff")).toEqual(LIGHT);
  expect(paletteOn("#0e0e0f")).toEqual(DARK);
});
