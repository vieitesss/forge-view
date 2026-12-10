// Code colours as markup: one span per run of one colour, carrying the short class its colour's
// pair was named. The pairs and their two schemes' colours are the page's token palette
// (`tokenStyles`, emitted once in the page's head), so a token costs a class instead of the two
// custom properties it used to carry, and no highlighter ever ships to the browser.
//
// The Diff's lines and a Markdown body's fenced blocks both draw through here, so a token looks the
// same wherever it is shown, and every character of it still goes through `html`'s escaping.

import { plainColours, type Highlighted, type Token } from "../highlight.ts";
import { esc, html, raw, type SafeHtml } from "./html.ts";

/** A run of code in one colour: its characters, and the class naming the colour pair it is drawn
 * with — what the browser reads back off the markup it builds the split view from. */
export interface Painted {
  readonly text: string;
  /** The palette's class for the pair, or "" for a colour it will not name: then the run is plain. */
  readonly cls: string;
}

/** A colour both themes give one run of code: the light scheme's, and the dark one's. */
export interface Pair {
  readonly light: string;
  readonly dark: string;
}

/** A colour a palette rule may carry: what both themes give a token, and nothing that could end a
 * rule or a stylesheet. */
const COLOUR = /^#[0-9a-f]{6}$/i;

/** The pairs the palette has named, by the two colours they pair: the class each got. */
const PALETTE = new Map<string, { name: string; light: string; dark: string }>();

/** How many pairs the palette has named: the class name of the next one. */
let pairs = 0;

/** Whether two colours are the same one: the themes spell the same colour in either case. */
const sameColour = (one: string, other: string): boolean => one.toLowerCase() === other.toLowerCase();

/** The class naming one already-seen pair, or the next one: a pair is named the first time a token
 * carries it, so a page and the CSS it links name exactly the pairs it draws. A run in the code's own
 * text colour is named by nothing: it is drawn as the block's text, without a span of its own. */
function pairClass({ light, dark }: Pair): string {
  if (!COLOUR.test(light) || !COLOUR.test(dark)) return "";
  const plain = plainColours();
  if (plain !== null && sameColour(plain.light, light) && sameColour(plain.dark, dark)) return "";
  const key = `${light} ${dark}`;
  const known = PALETTE.get(key);
  if (known !== undefined) return known.name;
  const name = `t${pairs++}`;
  PALETTE.set(key, { name, light, dark });
  return name;
}

/** One line's tokens as the runs it is drawn as: neighbours of one colour are one run, so a line is
 * a handful of spans rather than one per token. */
export function painted(tokens: readonly Token[]): readonly Painted[] {
  const runs: { text: string; cls: string }[] = [];
  for (const token of tokens) {
    const cls = pairClass(token);
    const last = runs[runs.length - 1];
    if (last !== undefined && last.cls === cls) last.text += token.text;
    else runs.push({ text: token.text, cls });
  }
  return runs;
}

/**
 * The page's token stylesheet: the code blocks' own text colour, then a rule per pair the markup has
 * named, with the light scheme's colour, then the dark scheme's under its media query. Emitted once
 * in the page's head, so a token's span carries a class and not its colours. Empty until the
 * highlighter has named a colour: a page with nothing coloured needs none of it.
 */
export function tokenStyles(): string {
  if (PALETTE.size === 0) return "";
  const plain = plainColours();
  const rules = (scheme: "light" | "dark"): string =>
    (plain === null ? "" : `.diff,.md pre code{color:${plain[scheme]}}`) +
    [...PALETTE.values()].map((pair) => `.${pair.name}{color:${pair[scheme]}}`).join("");
  return `${rules("light")}@media (prefers-color-scheme: dark){${rules("dark")}}`;
}

/** One run: its characters, in the class's colour when the palette names one. */
const runMarkup = (run: Painted): string =>
  run.cls === "" ? esc(run.text) : `<span class="tk ${run.cls}">${esc(run.text)}</span>`;

/**
 * One line of code as markup: a span per run of one colour when the runs are there, the line's own
 * text when they are not — so a line the highlighter could not read loses none of its characters.
 *
 * The runs are joined by hand rather than one `html` template each: a line has a dozen of them and a
 * page has thousands of lines, and the escaping is `html`'s own (`esc`). Nothing else is unescaped
 * here — a span's class is the palette's name for a colour pair, which this module wrote.
 */
export function textHtml(text: string, runs: readonly Painted[] | undefined): SafeHtml {
  if (runs === undefined || runs.length === 0) return html`${text}`;
  return raw(runs.map(runMarkup).join(""));
}

/** A block of code as markup, one per line of `text`, the newlines between them kept for `<pre>`. */
export function linesHtml(text: string, lines: Highlighted): SafeHtml {
  const drawn = text
    .split("\n")
    .map((line, at) => (at === 0 ? "" : "\n") + String(textHtml(line, lines[at] === undefined ? undefined : painted(lines[at]))));
  return raw(drawn.join(""));
}
