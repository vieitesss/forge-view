// An Item's body arrives as Markdown, as GitHub stores it, and Markdown from GitHub may carry raw
// HTML: a dependabot PR's <details> block, a PR template's comments. `tui` reads Markdown only and
// draws a tag as its own text, so a body turns into Markdown here first: the tags a reader needs
// become the Markdown the renderer styles, and the rest are dropped with their text kept.

/** A character a body never carries: it holds the code the tag pass must leave as it was written. */
const HOLD = "\u0000";

/** The line that opens a fenced code block, and the run of its fence. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** A code span: one line of text between backticks. */
const SPAN = /`[^`\n]+`/g;

/** An HTML comment, which a PR template carries a lot of: it shows nothing. */
const COMMENT = /<!--[\s\S]*?-->/g;

/** One tag: its closing slash, its name, and the attributes after it. */
const TAG = /<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;

/** One entity: named, `&#39;` decimal, or `&#x27;` hex. */
const ENTITY = /&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z]+);/g;

/** The entities GitHub writes in a body, and the text each stands for. */
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** The tags that show as the Markdown the renderer styles, as their opening and closing markers. */
const INLINE: Record<string, [string, string]> = {
  code: ["`", "`"],
  b: ["**", "**"],
  strong: ["**", "**"],
  i: ["_", "_"],
  em: ["_", "_"],
};

/** A heading's tag: `h1` to `h6`. */
const HEADING = /^h([1-6])$/;

/** A Markdown autolink, `<https://example.com>` or `<owner@example.com>`: a body's, not a tag. */
const AUTOLINK = /^<[a-z][a-z0-9+.-]*:[^\s<>]+>$/i;
const EMAIL = /^<[^\s<>@]+@[^\s<>]+>$/;

/** The text an entity stands for, or the entity itself when it is one a body does not use. */
function decode(text: string): string {
  return text.replace(ENTITY, (entity: string, name: string) => {
    if (name.startsWith("#")) {
      const hex = name[1] === "x" || name[1] === "X";
      const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    }
    return NAMED[name.toLowerCase()] ?? entity;
  });
}

/** One attribute of a tag's attributes, or null when the tag does not carry it. */
function attribute(attrs: string, name: string): string | null {
  const found = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(attrs);
  return found ? (found[1] ?? found[2] ?? found[3] ?? null) : null;
}

/** `source` with its code set aside in `held`, which `restore` puts back: a body's code is code. */
function hold(source: string, held: string[]): string {
  const out: string[] = [];
  const keep = (code: string): string => `${HOLD}${held.push(code) - 1}${HOLD}`;
  let fence: string | null = null;
  let block: string[] = [];
  for (const line of source.replace(/\r\n?/g, "\n").split("\n")) {
    const marker = FENCE.exec(line)?.[1] ?? null;
    if (fence === null && marker !== null) {
      fence = marker;
      block = [line];
      continue;
    }
    if (fence === null) {
      out.push(line.replace(SPAN, keep));
      continue;
    }
    block.push(line);
    if (marker !== null && marker[0] === fence[0] && marker.length >= fence.length) {
      out.push(keep(block.join("\n")));
      fence = null;
    }
  }
  // A fence the body never closed is code to the renderer too, to the end of the body.
  if (fence !== null) out.push(keep(block.join("\n")));
  return out.join("\n");
}

/** `text` with the code `hold` set aside put back, as it was written. */
function restore(text: string, held: string[]): string {
  return text.replace(/\u0000(\d+)\u0000/g, (_hold, index: string) => held[Number(index)] ?? "");
}

/** `source`, its code held aside, with the tags of a body turned into Markdown or dropped. */
function markup(source: string): string {
  const out: string[] = [];
  /** The lists open around the text, `ul` or `ol`, and how many items the last `ol` has had. */
  const lists: string[] = [];
  const items: number[] = [];
  /** How many `<details>` the body hides: a closed one shows its `<summary>` and nothing else. */
  let details = 0;
  /** How many `<summary>` are open inside a hidden `<details>`, whose text shows. */
  let summary = 0;
  /** Where the `<a>` open right now points, or null when it carries no address to link to. */
  let href: string | null = null;
  let at = 0;
  for (const match of source.matchAll(TAG)) {
    const start = match.index ?? 0;
    const [, closing, raw, attrs] = match;
    const name = (raw ?? "").toLowerCase();
    const close = closing === "/";
    if (details === 0 || (details === 1 && summary > 0)) out.push(decode(source.slice(at, start)));
    at = start + match[0].length;

    if (name === "details") {
      const outer = details;
      details = Math.max(0, details + (close ? -1 : 1));
      // A closed <details> shows as its summary alone, one line: `o` opens the Item on GitHub for
      // the rest. A <details> inside it is part of what stays hidden.
      if (outer === 0 && !close) out.push("\n\n▸ ");
      else if (outer === 1 && close) out.push("\n\n");
      continue;
    }
    if (details > 0) {
      // Only the summary of the <details> the body hides itself turns into text: one inside it is
      // part of what stays hidden.
      if (details === 1 && name === "summary") summary = Math.max(0, summary + (close ? -1 : 1));
      continue;
    }
    const inline = INLINE[name];
    const level = HEADING.exec(name);
    if (!close && (AUTOLINK.test(match[0]) || EMAIL.test(match[0]))) out.push(match[0]);
    else if (inline) out.push(close ? inline[1] : inline[0]);
    else if (level) out.push(close ? "\n\n" : `\n\n${"#".repeat(Number(level[1]))} `);
    else if (name === "p") out.push("\n\n");
    // A hard break, as Markdown spells one: the renderer keeps a soft newline inside a paragraph.
    else if (name === "br") out.push("  \n");
    else if (name === "ul" || name === "ol") {
      if (close) {
        lists.pop();
        items.pop();
      } else {
        lists.push(name);
        items.push(0);
      }
      out.push("\n");
    } else if (name === "li" && !close) {
      if (lists[lists.length - 1] === "ol") {
        items[items.length - 1] = (items[items.length - 1] ?? 0) + 1;
        out.push(`\n${items[items.length - 1]}. `);
      } else out.push("\n- ");
    } else if (name === "li") out.push("\n");
    else if (name === "img") {
      const alt = attribute(attrs ?? "", "alt");
      if (alt) out.push(decode(alt));
    } else if (name === "a" && close) {
      if (href !== null) out.push(`](${href})`);
      href = null;
    } else if (name === "a") {
      const url = attribute(attrs ?? "", "href");
      href = url !== null && !/\s/.test(url) ? decode(url) : null;
      if (href !== null) out.push("[");
    }
    // Any other tag is dropped, and the text around it stays: the text is pushed on either side.
  }
  if (details === 0 || (details === 1 && summary > 0)) out.push(decode(source.slice(at)));
  return out.join("");
}

/** An Item's body as Markdown, with the raw HTML in it turned into Markdown or dropped. */
export function htmlToMarkdown(source: string): string {
  const held: string[] = [];
  return restore(markup(hold(source, held).replace(COMMENT, "")), held);
}
