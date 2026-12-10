import { expect, test } from "bun:test";

import { contrast } from "../colour.ts";
import { painted, tokenStyles } from "./code.ts";
import { tokenSurfaces } from "./styles.ts";

/** A colour a token is drawn in, in both schemes, as GitHub's own themes give it. */
type Pair = { light: string; dark: string };

/** What a token drawn in `pair` would be as CSS: the colour each scheme's rule gives it. */
function stylesFor(...pairs: Pair[]): { light: string[]; dark: string[] } {
  for (const pair of pairs) painted([{ text: "x", ...pair }]);
  const [light = "", dark = ""] = tokenStyles().split("@media (prefers-color-scheme: dark)");
  const coloursIn = (rules: string): string[] => [...rules.matchAll(/color:(#[0-9a-f]{6})/gi)].map((match) => match[1]!);
  return { light: coloursIn(light), dark: coloursIn(dark) };
}

test("every colour the palette draws reads at 4.5:1 on every surface a token sits on", () => {
  // The colours a Diff of a large PR draws, from the themes: the block's own text, and the dimmest
  // comment, purple, keyword, orange and number the light scheme has. A colour under AA on one of the
  // surfaces below it is lifted toward the scheme's own black or white until it reads on all of them.
  const css = stylesFor(
    { light: "#1f2328", dark: "#e6edf3" },
    { light: "#6E7781", dark: "#8B949E" },
    { light: "#8250DF", dark: "#D2A8FF" },
    { light: "#CF222E", dark: "#FF7B72" },
    { light: "#953800", dark: "#FFA657" },
    { light: "#0550AE", dark: "#79C0FF" },
  );

  for (const scheme of ["light", "dark"] as const) {
    expect(css[scheme].length).toBeGreaterThan(0);
    for (const colour of css[scheme]) {
      for (const surface of tokenSurfaces(scheme)) expect(contrast(colour, surface)).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test("a colour the theme already gets right is drawn exactly as the theme gives it", () => {
  // Nothing is nudged for its own sake: GitHub's keyword and its page text are the themes' own, so a
  // Diff still looks like GitHub's and this palette cannot drift from what the highlighter hands on.
  const css = stylesFor({ light: "#CF222E", dark: "#FF7B72" });

  expect(css.light).toContain("#CF222E");
  expect(css.dark).toContain("#FF7B72");
});
