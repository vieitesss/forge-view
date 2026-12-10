// The TUI's colours: the website's own palette (src/web/styles.ts), one set per terminal
// background, and the one the terminal's answer picked. The website follows the system's
// `prefers-color-scheme`; a terminal has no such media query, so it is asked for its background
// once and the answer decides. The frame's own roles — `frame.theme`'s borders, headings and muted
// text — already follow the terminal, so only the colours the website names live here.

import type { Color } from "tui";

/** The colours a state or a flag is drawn in: the roles the website's `--ok`, `--closing` (bad),
 * `--warn` (wait), `--merged` and `--muted` name. */
export type Tone = "ok" | "bad" | "wait" | "merged" | "muted";

/** Every colour the TUI takes from the website, as `#rrggbb`. */
export interface Palette {
  /** A state or a flag's colour, by role. */
  readonly tone: Readonly<Record<Tone, Color>>;
  /** Across the focused Item's two rows, and the focused line of a list or a diff: the accent tint
   * the website's rows take, which has no named counterpart there. */
  readonly focusBg: Color;
  /** A diff's added, removed and hunk lines, the bands the website's `--add-bg`, `--del-bg` and
   * `--hunk-bg` fill. */
  readonly addBg: Color;
  readonly delBg: Color;
  readonly hunkBg: Color;
  /** The panel a comment's or a review's body sits on, as the website's `.comment` takes the
   * `--panel` its page's edges sit on. */
  readonly panelBg: Color;
}

/** The website's light scheme, and the TUI's colours until the terminal says its background is
 * dark: the focused row's tint is the website's light accent band. `ok`, `wait` and `merged` are a
 * step darker than the website's `--ok`, `--warn` and `--merged`, the same hue shortened: on the
 * focused row's tint the website's own three come out at 4.46, 4.28 and 4.43:1, under AA's 4.5. */
export const LIGHT: Palette = {
  tone: { ok: "#197a35", bad: "#cf222e", wait: "#916100", merged: "#7d4dd6", muted: "#5c5c63" },
  focusBg: "#ddf4ff",
  addBg: "#dafbe1",
  delBg: "#ffebe9",
  hunkBg: "#ececee",
  panelBg: "#f7f7f8",
};

/**
 * The website's dark scheme. Its accent band has no dark counterpart to borrow, so the focused row
 * takes a dark blue tint of its own: 1.2:1 against the dark page, as the light band is against
 * white, and every dark tone keeps at least 5:1 on it, as the light tones keep on theirs.
 */
export const DARK: Palette = {
  tone: { ok: "#5fbf86", bad: "#e0705a", wait: "#d9a750", merged: "#b18ae0", muted: "#9a9aa1" },
  focusBg: "#14202b",
  addBg: "#12281b",
  delBg: "#2b1614",
  hunkBg: "#121213",
  panelBg: "#151516",
};

let current: Palette = LIGHT;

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

/**
 * Follows a terminal's answer about its background: the dark set when the colour is darker than
 * mid-grey, the light set when it is lighter or says nothing this reads. Luminance is the eye's
 * weighting of the three channels, as Rec. 709 measures it, so a saturated blue reads as dark.
 */
export function followBackground(reply: string): void {
  const background = backgroundOf(reply);
  if (!background) return;
  const [red, green, blue] = background;
  usePalette((0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255 < 0.5 ? DARK : LIGHT);
}
