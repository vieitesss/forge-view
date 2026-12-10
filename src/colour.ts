// WCAG's colour maths in one place: how light a `#rrggbb` reads, how far apart two of them are, and a
// shade of the way from one to another. The website's code palette (src/web/code.ts) lifts a token
// colour that would read under AA on a surface it is drawn on, and the TUI's palette
// (src/tui/palette.ts) picks its tones by the same measure, so the formula lives here and nowhere else.

/** A colour's three channels, each 0–255. */
export type Rgb = readonly [number, number, number];

/** A `#rrggbb` colour's channels, each 0–255. */
export const channelsOf = (colour: string): Rgb => {
  const at = (index: number): number => parseInt(colour.slice(1 + 2 * index, 3 + 2 * index), 16);
  return [at(0), at(1), at(2)];
};

/** Channels spelled as a colour: each rounded to a whole number and kept inside 0–255. */
export const hexOf = (channels: readonly number[]): string => {
  const channel = (at: number): string =>
    Math.round(Math.min(255, Math.max(0, channels[at] ?? 0)))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(0)}${channel(1)}${channel(2)}`;
};

/** A channel as WCAG linearizes it: the eye sees a 0–255 value through this gamma. */
const linear = (channel: number): number => {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

/** How light a colour reads, as WCAG measures it: 0 for black, 1 for white. */
export const luminanceOf = ([red, green, blue]: Rgb): number =>
  0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue);

/** WCAG's contrast ratio of two colours: 1 at the same colour, 21 for black on white. */
export const contrastOf = (one: Rgb, other: Rgb): number => {
  const [lighter, darker] =
    luminanceOf(one) >= luminanceOf(other) ? [luminanceOf(one), luminanceOf(other)] : [luminanceOf(other), luminanceOf(one)];
  return (lighter + 0.05) / (darker + 0.05);
};

/** How light a `#rrggbb` colour reads, as WCAG measures it. */
export const luminance = (colour: string): number => luminanceOf(channelsOf(colour));

/** WCAG's contrast ratio of two `#rrggbb` colours: 1 at the same colour, 21 for black on white. */
export const contrast = (one: string, other: string): number => contrastOf(channelsOf(one), channelsOf(other));

/** `share` of the way from `one` to `other`, on whole channels: a shade between the two colours. */
export const blend = (one: string, other: string, share: number): string => {
  const [from, to] = [channelsOf(one), channelsOf(other)];
  return hexOf(from.map((channel, at) => channel + ((to[at] ?? channel) - channel) * share));
};
