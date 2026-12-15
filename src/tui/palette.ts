// The TUI's colours: one set per terminal background, and the one the terminal's answer picked. A
// terminal has no `prefers-color-scheme`, so it is asked for its background and, in the same write, for
// its own scheme, and the freshest answer decides. The frame's own roles —
// `frame.theme`'s borders, headings and muted text — already follow the terminal, so only the colours
// they do not name live here.

import type { Color } from "tui";

import { channelsOf as channelsIn, contrastOf, hexOf, luminanceOf, type Rgb } from "../colour.ts";
import type { Tone } from "../marks.ts";

/** Every colour the TUI names itself, as `#rrggbb`. */
export interface Palette {
  /** Which of the two sets this one is: what tells a code token which of its two colours the terminal
   * takes, since the highlighter hands back one per scheme. */
  readonly scheme: "light" | "dark";
  /** A state or a flag's colour, by role. */
  readonly tone: Readonly<Record<Tone, Color>>;
  /** Across the focused Item's two rows, and the focused line of a list or a diff: the accent tint. */
  readonly focusBg: Color;
  /** Where a pane marks its place while the keys are in another pane: the Diff's tree follows the
   * patch's cursor with it. `focusBg` halfway back onto the page, so it says where the owner is
   * reading at half the strength of the row the keys are on. */
  readonly markBg: Color;
  /** The Sunflower the gutter mark of a Note or a GitHub Comment is drawn in: one yellow in both
   * schemes, so the mark says the same thing whichever page the Diff is drawn on. */
  readonly noteMark: Color;
  /** The band the rows a `V` selection holds take: a pale Sunflower on the light page, and a darker
   * step of it on the dark one, so the rows stand out and their light ink still reads. */
  readonly selectBg: Color;
  /** The band the cursor's row takes inside a selection: the full Sunflower in both schemes. */
  readonly selectCursorBg: Color;
  /** The ink the cursor's row inside a selection is drawn in, where the full Sunflower leaves the
   * scheme's own ink unreadable: dark ink on the dark page, and null where it reads as it stands. */
  readonly selectCursorInk: Color | null;
  /** The ink the Comment mark takes on a selection's cursor row, where `noteMark`'s yellow would
   * sit on `selectCursorBg`'s own yellow: dark ink, as on the dark page, so it stays visible. */
  readonly selectCursorNoteMark: Color;
  /** A diff's added, removed and hunk lines, as bands. */
  readonly addBg: Color;
  readonly delBg: Color;
  readonly hunkBg: Color;
  /** The line-number gutter of an added or removed line: a stronger tint of the same hue, as
   * GitHub's diff draws it. */
  readonly addNumberBg: Color;
  readonly delNumberBg: Color;
  /** The panel a comment's or a review's body sits on, a step off the page. */
  readonly panelBg: Color;
}

/** A colour the terminal named — `#rrggbb`, or a palette index — as its three channels, each
 * 0–255. */
const channelsOf = (colour: Color): Rgb => channelsIn(String(colour));

/** Channels as a terminal draws a colour: whole numbers, each inside 0–255. */
const whole = (channels: readonly number[]): Rgb => channelsIn(hexOf(channels));

/** A colour as a terminal draws it, from its channels. */
const colourOf = (channels: Rgb): Color => hexOf(channels) as Color;

/** `band` blended halfway onto `page`: a band at half the strength it has on the page it was picked
 * against, so a pane can mark its place without the band the keys are on. */
const halfOn = (band: Color, page: Color): Color => {
  const under = channelsOf(page);
  const from = channelsOf(band);
  return colourOf(whole([0, 1, 2].map((at) => ((from[at] ?? 0) + (under[at] ?? 0)) / 2)));
};

/** The light scheme, and the TUI's colours until the terminal says its background is dark: the
 * focused row's tint is a light accent band. `ok`, `wait` and `merged` are a step darker than their
 * plain hues, so each keeps AA's 4.5:1 on the focused row's tint. */
export const LIGHT: Palette = {
  scheme: "light",
  tone: { ok: "#197a35", bad: "#cf222e", wait: "#916100", merged: "#7d4dd6", muted: "#5c5c63" },
  focusBg: "#ddf4ff",
  markBg: halfOn("#ddf4ff", "#ffffff"),
  noteMark: "#f5c400",
  selectBg: "#fdf0bf",
  selectCursorBg: "#f5c400",
  selectCursorInk: null,
  selectCursorNoteMark: "#1f2328",
  addBg: "#e6ffec",
  delBg: "#ffebe9",
  hunkBg: "#ececee",
  addNumberBg: "#ccffd8",
  delNumberBg: "#ffd7d5",
  panelBg: "#f7f7f8",
};

/**
 * The dark scheme, picked on a `#0e0e0f` page. The focused row takes a dark blue tint: 1.2:1 against that
 * page, as the light band is against white, and every dark tone keeps at least 5:1 on it, as the
 * light tones keep on theirs. A terminal whose page is not this one gets the bands `onPage` derives.
 */
export const DARK: Palette = {
  scheme: "dark",
  tone: { ok: "#5fbf86", bad: "#e0705a", wait: "#d9a750", merged: "#b18ae0", muted: "#9a9aa1" },
  focusBg: "#14202b",
  markBg: halfOn("#14202b", "#0e0e0f"),
  noteMark: "#f5c400",
  selectBg: "#7a6200",
  selectCursorBg: "#f5c400",
  selectCursorInk: "#1f2328",
  selectCursorNoteMark: "#1f2328",
  addBg: "#12281b",
  delBg: "#2b1614",
  hunkBg: "#121213",
  addNumberBg: "#164227",
  delNumberBg: "#481e19",
  panelBg: "#151516",
};

let current: Palette = LIGHT;

/** The page colour `LIGHT` was picked on, and the one `DARK` was picked on: white, and
 * `#0e0e0f`. A band's distance from the page it was picked on is what a terminal's own page
 * keeps, in whatever scheme it is. */
const LIGHT_PAGE = "#ffffff";
const DARK_PAGE = "#0e0e0f";

/** The colours to draw in now. Every drawing site reads this, so no screen carries a scheme. */
export const palette = (): Palette => current;

/** Draws in `next` from now on: the app calls it through `followBackground`, and a test that asks
 * for one set puts the light one back when it is done. */
export const usePalette = (next: Palette): void => {
  current = next;
};

/** The three channels the background reply names, each scaled to 0–255, or null when the reply is
 * not the answer to the OSC 11 question (`11;rgb:0e0e/0e0e/0f0f`, or `rgba:` with the alpha
 * channel, and one to four hex digits per channel). `tui` hands a reply over with its own query
 * number in front, so an OSC 10 foreground answer (`10;rgb:...`) reads as none: only the
 * background's answer may pick the palette. */
function backgroundOf(reply: string): readonly [number, number, number] | null {
  const match = /^11;rgba?:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})/i.exec(reply);
  if (!match) return null;
  const channel = (at: number): number => {
    const hex = match[at] ?? "";
    // Each channel names the whole 0–255 range, however many hex digits it was written in.
    return Math.round((parseInt(hex, 16) / (16 ** hex.length - 1)) * 255);
  };
  return [channel(1), channel(2), channel(3)];
}

/** AA's 4.5:1 with a hair of room, so a channel rounded to a whole number never lands a drawn
 * colour just back under it. */
const AA = 4.52;

/** How far apart two tones have to be, in plain RGB channels, to read as two colours: a couple of
 * channels' difference is one colour on a terminal cell however unequal the two hex codes are, and
 * the closest pair the pages the TUI is drawn on already draw is 9.8 apart. */
const APART = 9;

/** The contrast a page keeps when neither side of it lets every tone hold AA on both it and the
 * focused band: the row the tone is drawn on keeps AA, and the page behind it gives way to this. */
const PAGE_FLOOR = 3.8;

/** How many steps of the way a band is blended from its page, so `bandOn` can stop on a whole
 * channel. */
const STEPS = 512;

/**
 * `band` on the page `page` the terminal reported, as a colour blended onto it: every channel keeps
 * the whole step it stands away from the page `pickedOn` the band was chosen against, scaled until
 * the blend stands the same contrast ratio from the page as the band does today. A band stays on
 * the side of the page it was on — above a dark page, below a light one — and about as far off it,
 * or on the other side of the page when `side` is −1 and the page leaves no room on that one.
 */
function bandOn(band: Color, pickedOn: Color, page: Rgb, side: 1 | -1 = 1): Color {
  const from = channelsOf(pickedOn);
  const target = channelsOf(band);
  const want = contrastOf(target, from);
  const mix = (step: number): Rgb => {
    const part = (side * step) / STEPS;
    return whole(page.map((channel, index) => channel + part * (target[index]! - from[index]!)));
  };
  // Every channel only ever moves toward the band, so the band's ratio to the page grows with the
  // step: the first step that stands as far off the page as the band does today is the one to draw.
  // Two pages' worth of steps reaches that on a page that moved in either direction.
  let blend = mix(0);
  for (let step = 1; step <= 2 * STEPS; step++) {
    blend = mix(step);
    if (contrastOf(blend, page) >= want) break;
  }
  return colourOf(blend);
}

/**
 * `tone` kept where it already reads on every ground, else moved away from them until it has each
 * ground's need: toward black under light grounds, toward white under dark ones. A ground pair can
 * leave neither way room (a mid-grey page, and the band blended off it), and the tone then takes the
 * way that reads on the focused band, the row it is drawn on. Either way the mix keeps the tone's
 * hue, so a state stays its own colour.
 */
function readableOn(tone: Color, grounds: readonly Rgb[], needs: readonly number[]): Color {
  const from = channelsOf(tone);
  const blendAt = (end: number, step: number): Rgb =>
    whole(from.map((channel) => channel + (step / STEPS) * (end - channel)));
  const reads = (blend: Rgb): boolean => grounds.every((ground, at) => contrastOf(blend, ground) >= needs[at]!);
  const away = luminanceOf(from) < luminanceOf(grounds[0]!) ? 0 : 255;
  for (const end of [away, 255 - away]) {
    // Whether the whole walk reaches the needs, so a way that never does is not walked at all.
    if (!reads(blendAt(end, STEPS))) continue;
    for (let step = 0; step <= STEPS; step++) {
      const blend = blendAt(end, step);
      if (reads(blend)) return colourOf(blend);
    }
  }
  const end = contrastOf([255, 255, 255], grounds[0]!) >= contrastOf([0, 0, 0], grounds[0]!) ? 255 : 0;
  for (let step = 0; step <= STEPS; step++) {
    const blend = blendAt(end, step);
    if (contrastOf(blend, grounds[0]!) >= needs[0]!) return colourOf(blend);
  }
  return colourOf(blendAt(end, STEPS));
}

/**
 * `set`'s colours for the page the terminal reported, with every band blended `side` of the page, and
 * every tone moved only as far as `pageNeed` and AA on the focused band ask it to: the page a set was
 * picked on comes back as the set stands, which is what a terminal that never answers keeps.
 */
function onSide(set: Palette, pickedOn: Color, page: Rgb, side: 1 | -1, pageNeed: number): Palette {
  const focusBg = bandOn(set.focusBg, pickedOn, page, side);
  const grounds = [channelsOf(focusBg), page];
  const needs = [AA, pageNeed];
  const tone = Object.fromEntries(
    Object.entries(set.tone).map(([role, colour]) => [role, readableOn(colour, grounds, needs)]),
  ) as Record<Tone, Color>;
  return {
    scheme: set.scheme,
    tone,
    focusBg,
    markBg: halfOn(focusBg, colourOf(page)),
    // The Comments' yellows are picked, not blended onto the page: the mark is one Sunflower in either
    // scheme, the selection bands were chosen against the page they were picked on, and the cursor
    // row's dark ink pairs with the yellow it is drawn on as it stands.
    noteMark: set.noteMark,
    selectBg: set.selectBg,
    selectCursorBg: set.selectCursorBg,
    selectCursorInk: set.selectCursorInk,
    selectCursorNoteMark: set.selectCursorNoteMark,
    addBg: bandOn(set.addBg, pickedOn, page, side),
    delBg: bandOn(set.delBg, pickedOn, page, side),
    hunkBg: bandOn(set.hunkBg, pickedOn, page, side),
    addNumberBg: bandOn(set.addNumberBg, pickedOn, page, side),
    delNumberBg: bandOn(set.delNumberBg, pickedOn, page, side),
    panelBg: bandOn(set.panelBg, pickedOn, page, side),
  };
}

/** How far apart the two nearest of `tones` are, in plain RGB channels. */
const closest = (tones: readonly Color[]): number => {
  let nearest = Infinity;
  tones.forEach((one, at) => {
    for (const other of tones.slice(at + 1)) {
      const [from, to] = [channelsOf(one), channelsOf(other)];
      nearest = Math.min(nearest, Math.hypot(from[0] - to[0], from[1] - to[1], from[2] - to[2]));
    }
  });
  return nearest;
};

/** Whether every tone reads on the focused band and on the page — AA on the band, `pageNeed` on the
 * page — and the two nearest tones stay `APART`: the bar a page's set clears before it is the one to
 * draw in. */
function reads(set: Palette, page: Rgb, pageNeed: number): boolean {
  const tones = Object.values(set.tone);
  const grounds = [channelsOf(set.focusBg), page];
  const needs = [AA, pageNeed];
  return (
    closest(tones) >= APART &&
    tones.every((tone) => grounds.every((ground, at) => contrastOf(channelsOf(tone), ground) >= needs[at]!))
  );
}

/** The sides of the page to try, best first: the bands on their own side of the page with AA on both
 * it and the focused band, then the bands on its other side, and then each side again with the page
 * giving way to `PAGE_FLOOR` so the tones have room to stay apart. */
const SIDES: readonly (readonly [1 | -1, number])[] = [
  [1, AA],
  [-1, AA],
  [1, PAGE_FLOOR],
  [-1, PAGE_FLOOR],
];

/**
 * `set`'s colours for the page the terminal reported: its bands blended onto that page, and each tone
 * moved only as far as AA on the focused band and the page ask it to, no closer to its four
 * neighbours than `APART`. A page at mid-grey leaves the tones no room above it — white stops at
 * 4.24:1 on that page's band, under AA and all one colour — so the bands blend to the other side of
 * the page, where the tones read and stay apart. A page with no room on either side keeps the focused
 * band's AA and lets the page drop to `PAGE_FLOOR`, where the tones read, stay apart and keep their
 * hue.
 */
function onPage(set: Palette, pickedOn: Color, page: Rgb): Palette {
  let first: Palette | undefined;
  for (const [side, pageNeed] of SIDES) {
    const blended = onSide(set, pickedOn, page, side, pageNeed);
    if (reads(blended, page, pageNeed)) return blended;
    first ??= blended;
  }
  // No side leaves the page any room at all: the bands' own side, what this drew before, stays.
  return first!;
}

/**
 * Follows a terminal's answer about its background: the dark set when the colour is darker than
 * mid-grey, the light set when it is lighter or says nothing this reads. Luminance is the eye's
 * weighting of the three channels, as Rec. 709 measures it, so a saturated blue reads as dark.
 * Either set's bands are then blended onto the page the terminal reported, so a page that is not
 * the one a set was picked on keeps the bands as far off it as it has them today.
 */
export function followBackground(reply: string): void {
  const background = backgroundOf(reply);
  if (!background) return;
  const [red, green, blue] = background;
  const dark = (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255 < 0.5;
  usePalette(onPage(dark ? DARK : LIGHT, dark ? DARK_PAGE : LIGHT_PAGE, background));
}

/** The scheme a terminal runs in, as the two sets name it. */
export type Scheme = Palette["scheme"];

/** DEC mode 2031 (`\e[?2031h`) makes a terminal say when its scheme changes, as
 * `\e[?997;1n` for dark and `\e[?997;2n` for light: a private CSI sequence, which `tui`'s key
 * reader drops, so the app reads it off the chunks stdin hands `tui` instead. */
const NOTICE_START = "\x1b[?997;";
const NOTICE_DARK = `${NOTICE_START}1n`;
const NOTICE_LIGHT = `${NOTICE_START}2n`;
const NOTICE = /\x1b\[\?997;([12])n/g;

/** The tail of `text` a notice may start in and the next chunk finish: from its last escape, when
 * what follows is the beginning of one of the two notices. */
function carryOf(text: string): string {
  const at = text.lastIndexOf("\x1b");
  if (at < 0) return "";
  const tail = text.slice(at);
  return NOTICE_DARK.startsWith(tail) || NOTICE_LIGHT.startsWith(tail) ? tail : "";
}

/**
 * The schemes one chunk of the terminal's input names, and the tail a notice may have begun in and
 * the next chunk finish: a terminal may split a notice anywhere, and may send it among keys, mouse
 * reports and the answers to other questions.
 */
export function schemeNotices(chunk: string, carried = ""): { schemes: Scheme[]; carry: string } {
  const text = carried + chunk;
  const schemes: Scheme[] = [];
  let end = 0;
  for (const match of text.matchAll(NOTICE)) {
    schemes.push(match[1] === "1" ? "dark" : "light");
    end = (match.index ?? 0) + match[0].length;
  }
  return { schemes, carry: carryOf(text.slice(end)) };
}

/**
 * Follows the terminal's own scheme notice: the set that scheme is drawn in, on the page it was
 * picked on and untinted, since a notice names no colour. The background question is asked again
 * after one, and its answer retints the set onto the page `followBackground` reads.
 */
export function followScheme(scheme: Scheme): void {
  usePalette(scheme === "dark" ? DARK : LIGHT);
}
