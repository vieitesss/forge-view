// Code colours as markup: one span per token, carrying both schemes' colours as CSS custom
// properties, so the one HTML the server sends is coloured for the light scheme and for the dark one
// and no highlighter ever ships to the browser. `styles.ts` reads the two properties off the span.
//
// The Diff's lines and a Markdown body's fenced blocks both draw through here, so a token looks the
// same wherever it is shown, and every character of it still goes through `html`'s escaping.

import type { Highlighted, Token } from "../highlight.ts";
import { html, type SafeHtml } from "./html.ts";

/** One token: its characters, in the colour the light scheme gives them and the one the dark does.
 * Both properties on the span, because the scheme is the reader's, not the server's, to know. */
const tokenHtml = (token: Token): SafeHtml =>
  html`<span class="tk" style="--l:${token.light};--d:${token.dark}">${token.text}</span>`;

/**
 * One line of code as markup: a span per token when the tokens are there, the line's own text when
 * they are not — so a line the highlighter could not read loses none of its characters.
 */
export function textHtml(text: string, tokens: readonly Token[] | undefined): SafeHtml {
  if (tokens === undefined || tokens.length === 0) return html`${text}`;
  return html`${tokens.map(tokenHtml)}`;
}

/** A block of code as markup, one per line of `text`, the newlines between them kept for `<pre>`. */
export function linesHtml(text: string, lines: Highlighted): SafeHtml {
  return html`${text
    .split("\n")
    .map((line, at) => [at === 0 ? null : "\n", textHtml(line, lines[at])])}`;
}
