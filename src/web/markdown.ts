// Item bodies arrive as the HTML GitHub rendered and sanitised for them. One thing Forge View
// changes: GitHub writes Item references as absolute github.com URLs, and its own Items are
// local pages.

import { highlightNamed } from "../highlight.ts";
import { linesHtml } from "./code.ts";
import { html, type Child, type SafeHtml } from "./html.ts";

/** GitHub writes Item references as absolute github.com URLs; Forge View Items are local. */
const ITEM_URL = /href="https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/(?:issues|pull)\/(\d+)"/g;

/** Points the Item links in GitHub's rendered HTML at local pages, with a hover card's hook. */
export const localLinks = (rendered: string): string =>
  rendered.replace(
    ITEM_URL,
    (_match, owner: string, name: string, number: string) =>
      `href="/item/${owner}/${name}/${number}" data-gh-item="${owner}/${name}#${number}"`,
  );

/* ---------- an Agent Session's reply: Markdown text, not GitHub's rendered HTML ---------- */

/** What one line of Markdown may carry inline: a code span, bold, or a link. First match wins. */
const INLINE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)/g;

/** A link target a reply may carry: a web page or a path of this site, never a `javascript:` URL. */
const SAFE_HREF = /^(?:https?:\/\/|\/)/i;

const FENCE = "```";
const HEADING = /^(#{1,6})\s+(.+)$/;
const BULLET = /^\s*[-*+]\s+(.+)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.+)$/;

/** Whether a line opens a block of its own, so the paragraph above it ends there. */
const opensBlock = (line: string): boolean => line.startsWith(FENCE) || HEADING.test(line) || BULLET.test(line) || NUMBERED.test(line);

/** One line, with its inline Markdown. Every character of the run's own text is escaped by `html`. */
function inline(text: string): SafeHtml {
  const out: Child[] = [];
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    const start = match.index ?? 0;
    out.push(text.slice(at, start));
    at = start + match[0].length;
    const [, code, bold, label, href] = match;
    if (code !== undefined) out.push(html`<code>${code}</code>`);
    else if (bold !== undefined) out.push(html`<strong>${bold}</strong>`);
    else if (label !== undefined && href !== undefined && SAFE_HREF.test(href)) {
      out.push(html`<a href="${href}" target="_blank" rel="noreferrer">${label}</a>`);
    } else out.push(match[0]);
  }
  out.push(text.slice(at));
  return html`${out}`;
}

/**
 * A fenced block: the fence's own language's colours when Forge View highlights that language, and the
 * plain block it always was otherwise. The fence's info string names the language; its first word
 * only, since a fence may carry more after it (```ts title=example).
 */
function codeBlock(text: string, info: string): SafeHtml {
  const language = info.trim().split(/\s+/)[0] ?? "";
  const tokens = language === "" ? null : highlightNamed(language, text);
  return tokens === null ? html`<pre><code>${text}</code></pre>` : html`<pre><code>${linesHtml(text, tokens)}</code></pre>`;
}

/**
 * An Agent Session writes Markdown, and only GitHub's renderer ever turned Markdown into HTML for
 * this site, so a Thread's reply is rendered here. The blocks an answer uses: paragraphs, headings,
 * numbered and bulleted lists, fenced code — and, on every line, inline code, bold and links.
 * Built through `html`, so not one character of the run's text can arrive as markup of its own.
 */
export function renderMarkdown(text: string): SafeHtml {
  const blocks: SafeHtml[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let at = 0;
  while (at < lines.length) {
    const line = lines[at] ?? "";
    if (line.trim() === "") {
      at++;
      continue;
    }
    if (line.startsWith(FENCE)) {
      const info = line.slice(FENCE.length);
      const body: string[] = [];
      at++;
      while (at < lines.length && !(lines[at] ?? "").startsWith(FENCE)) body.push(lines[at++] ?? "");
      at++; // the closing fence, or the end of a reply that never closed one
      blocks.push(codeBlock(body.join("\n"), info));
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const tag = `h${(heading[1] ?? "#").length}`;
      blocks.push(html`<${tag}>${inline(heading[2] ?? "")}</${tag}>`);
      at++;
      continue;
    }
    // A run of list lines is one list: its own marker decides which, and only a matching line extends it.
    const bulleted = BULLET.test(line);
    if (bulleted || NUMBERED.test(line)) {
      const marker = bulleted ? BULLET : NUMBERED;
      const tag = bulleted ? "ul" : "ol";
      const items: SafeHtml[] = [];
      for (let item = marker.exec(lines[at] ?? ""); item !== null; item = marker.exec(lines[at] ?? "")) {
        items.push(html`<li>${inline(item[1] ?? "")}</li>`);
        at++;
      }
      blocks.push(html`<${tag}>${items}</${tag}>`);
      continue;
    }
    // Everything else is a paragraph, up to the blank line or the block that ends it. Markdown joins
    // its lines with a space: an answer's sentences reflow with the panel's width.
    const paragraph: string[] = [];
    while (at < lines.length) {
      const one = lines[at] ?? "";
      if (one.trim() === "" || (paragraph.length > 0 && opensBlock(one))) break;
      paragraph.push(one.trim());
      at++;
    }
    blocks.push(html`<p>${inline(paragraph.join(" "))}</p>`);
  }
  return html`${blocks}`;
}
