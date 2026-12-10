import { afterEach, expect, test } from "bun:test";
import type { Color } from "tui";

import { LIGHT, usePalette } from "./palette.ts";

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
