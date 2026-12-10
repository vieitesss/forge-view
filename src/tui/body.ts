// An Item's body arrives as Markdown, as GitHub stores it, and Markdown from GitHub may carry raw
// HTML: a dependabot PR's <details> block, a PR template's comments. `tui` reads Markdown only and
// draws a tag as its own text, so a body turns into Markdown here first: the tags a reader needs
// become the Markdown the renderer styles, and the rest are dropped with their text kept.

/** A character a body never carries: it holds the code the tag pass must leave as it was written. */
const HOLD = "\u0000";

/** The line that opens a fenced code block, and the run of its fence. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** The line that opens an item of a Markdown list. */
const LIST = /^ {0,3}(?:[-*+]|\d{1,9}[.)]) /;

/** A run of backticks, the delimiters of a code span. */
const RUN = /`+/g;

/** An HTML comment, which a PR template carries a lot of: it shows nothing. */
const COMMENT = /<!--[\s\S]*?-->/g;

/** One entity: named, `&#39;` decimal, or `&#x27;` hex. */
const ENTITY = /&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z]+);/g;

/** A label that says nothing — an image with no alt, a link whose text is a space or the `&nbsp;`
 * GitHub writes — its `!` when it is an image, and the address it carries, a title included. A `\`
 * before the bracket unsays it, so that one is text the body wrote, and text stays as it was written. */
const SILENT = /(?<!\\)(!?)\[\s*\]\(\s*([^\s)]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\)/g;

/** `found` said nothing of its own: a link's label becomes its address, the only text the renderer
 * draws, and an image's label stays empty, as an `<img>` with no alt shows nothing either. */
function labelOfNothing(_found: string, image: string, href: string): string {
  return image === "" ? `[${href}](${href})` : "";
}

/** `text` with every label that said nothing drawn as its address. The pass runs again until nothing
 * changes, so a badge's image goes before the link that held it: that link had no text of its own. Each
 * pass drops an image or fills a blank label, and neither comes back, so the passes run out. */
function silentLinks(text: string): string {
  for (let before = ""; before !== text; ) {
    before = text;
    text = text.replace(SILENT, labelOfNothing);
  }
  return text;
}

/** The entities GitHub writes in a body, and the text each stands for. */
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** The tags that show as the Markdown the renderer styles, as their opening and closing markers. */
const INLINE: Record<string, [string, string]> = {
  b: ["**", "**"],
  strong: ["**", "**"],
  i: ["_", "_"],
  em: ["_", "_"],
};

/** The tags a body's HTML carries: a `<` before any other name is prose, and stays as it is. */
const KNOWN = new Set([
  "a",
  "b",
  "blockquote",
  "br",
  "code",
  "del",
  "details",
  "div",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "img",
  "ins",
  "kbd",
  "li",
  "ol",
  "p",
  "picture",
  "pre",
  "s",
  "source",
  "span",
  "strong",
  "sub",
  "summary",
  "sup",
  "table",
  "tbody",
  "td",
  "th",
  "thead",
  "tr",
  "ul",
]);

/** A heading's tag: `h1` to `h6`. */
const HEADING = /^h([1-6])$/;

/** One tag the body carries: where it ends, its name, and the attributes after the name. */
interface Tag {
  /** Where the tag's `>` is, one past it. */
  end: number;
  /** The tag's name, lowercased. */
  name: string;
  closing: boolean;
  /** Everything between the name and the tag's `>`: the space before it included. */
  attrs: string;
}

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

/** Whether `char` is a space a tag carries between its attributes: never a line break. */
function space(char: string | undefined): boolean {
  return char === " " || char === "\t";
}

/** Whether `char` may sit in a tag's name. */
function tagChar(char: string | undefined): boolean {
  return char !== undefined && ((char >= "a" && char <= "z") || (char >= "A" && char <= "Z") || (char >= "0" && char <= "9") || char === "-");
}

/** Whether `char` may start an attribute's name. */
function attrStart(char: string | undefined): boolean {
  return char !== undefined && ((char >= "a" && char <= "z") || (char >= "A" && char <= "Z") || char === "_" || char === ":");
}

/** Whether `char` may sit in an attribute's name. */
function attrChar(char: string | undefined): boolean {
  return attrStart(char) || (char !== undefined && ((char >= "0" && char <= "9") || char === "." || char === "-"));
}

/** Whether `char` may sit in an attribute's unquoted value. */
function valueChar(char: string | undefined): boolean {
  return char !== undefined && !space(char) && char !== '"' && char !== "'" && char !== "<" && char !== ">" && char !== "=" && char !== "\n";
}

/** How many characters the tag scan has read, which `body.test.ts` counts: a scan that reads the rest
 * of the body again for each `<` reads it once per tag, and a clock would only say how fast this
 * machine is. */
let scanned = 0;

/** The characters the tag scan has read so far, so a test counts the work instead of timing it. */
export const tagScanReads = (): number => scanned;

/** `source[index]`, counted as one character the tag scan read. */
const read = (source: string, index: number): string | undefined => {
  scanned += 1;
  return source[index];
};

/**
 * The tag that starts at `at`, or null when the `<` there is prose: a tag is a name a body carries
 * and a well-formed attribute list, and never runs across a `<`. One pass over the text reaches
 * this at most once per `<`, and each run stops at the next `<`, so the whole scan is linear.
 */
function tagAt(source: string, at: number): Tag | null {
  let i = at + 1;
  const closing = read(source, i) === "/";
  if (closing) i++;
  const nameAt = i;
  while (tagChar(read(source, i))) i++;
  const name = source.slice(nameAt, i).toLowerCase();
  if (!KNOWN.has(name)) return null;
  const attrsAt = i;
  const done = (end: number): Tag => ({
    end,
    name,
    closing,
    attrs: source.slice(attrsAt, source[end - 2] === "/" ? end - 2 : end - 1),
  });
  if (read(source, i) === ">") return done(i + 1);
  if (read(source, i) === "/" && read(source, i + 1) === ">") return done(i + 2);
  // A name is followed by whitespace and its attributes, or by nothing: `a<b` is prose.
  if (!space(read(source, i))) return null;
  for (;;) {
    while (space(read(source, i))) i++;
    if (read(source, i) === ">") return done(i + 1);
    if (read(source, i) === "/" && read(source, i + 1) === ">") return done(i + 2);
    if (!attrStart(read(source, i))) return null;
    i++;
    while (attrChar(read(source, i))) i++;
    let at = i;
    while (space(read(source, at))) at++;
    if (read(source, at) !== "=") continue;
    at++;
    while (space(read(source, at))) at++;
    const quote = read(source, at);
    if (quote === '"' || quote === "'") {
      const closes = source.indexOf(quote, at + 1);
      scanned += (closes < 0 ? source.length : closes) - at;
      if (closes < 0) return null;
      const value = source.slice(at + 1, closes);
      if (value.includes("<") || value.includes("\n")) return null;
      i = closes + 1;
    } else {
      const valueAt = at;
      while (valueChar(read(source, at))) at++;
      if (at === valueAt) return null;
      i = at;
    }
  }
}

/** `code` set aside in `held`, as the marker that stands in for it. */
function pin(held: string[], code: string): string {
  return `${HOLD}${held.push(code) - 1}${HOLD}`;
}

/** Whether `line` is indented enough for a Markdown code block: four spaces, or a tab. */
function indented(line: string): boolean {
  return line.startsWith("\t") || line.startsWith("    ");
}

/** `text` with its code spans set aside in `held`: a run of N backticks runs to the next run of N. */
function spans(text: string, held: string[]): string {
  /** Each span found, as where its first backtick is and one past its last. */
  const found: [number, number][] = [];
  /** The runs of backticks still looking for a run of their own length, and where each starts. */
  const open = new Map<number, number>();
  for (let i = 0; i < text.length; ) {
    const char = text[i];
    if (char === HOLD) {
      // A held block is code of its own: no span reaches across it.
      open.clear();
      i++;
      continue;
    }
    if (char === "\n") {
      // A blank line ends the paragraph, and a code span stays inside one paragraph.
      let next = i + 1;
      while (space(text[next])) next++;
      if (next >= text.length || text[next] === "\n") open.clear();
      i = next;
      continue;
    }
    if (char !== "`") {
      i++;
      continue;
    }
    let run = i;
    while (text[run] === "`") run++;
    const opened = open.get(run - i);
    if (opened === undefined) open.set(run - i, i);
    else {
      found.push([opened, run]);
      open.delete(run - i);
    }
    i = run;
  }
  // A run inside a span already found is that span's text, not a run of its own.
  found.sort((a, b) => a[0] - b[0]);
  const out: string[] = [];
  let at = 0;
  for (const [start, end] of found) {
    if (start < at) continue;
    out.push(text.slice(at, start), pin(held, text.slice(start, end)));
    at = end;
  }
  out.push(text.slice(at));
  return out.join("");
}

/** `source` with its code set aside in `held`, which `restore` puts back: a body's code is code. */
function hold(source: string, held: string[]): string {
  const out: string[] = [];
  let fence: string | null = null;
  let block: string[] = [];
  /** The lines of the indented code block open right now, or null when none is. */
  let code: string[] | null = null;
  /** Whether the line before was blank: an indented block starts after one. */
  let blank = true;
  /** Whether a Markdown list is open: a line indented inside one is the list's, not code. */
  let list = false;
  for (const line of source.replace(/\r\n?/g, "\n").split("\n")) {
    if (fence !== null) {
      block.push(line);
      const marker = FENCE.exec(line)?.[1] ?? null;
      if (marker !== null && marker[0] === fence[0] && marker.length >= fence.length) {
        out.push(pin(held, block.join("\n")));
        fence = null;
        blank = false;
      }
      continue;
    }
    if (code !== null) {
      if (line.trim() === "" || indented(line)) {
        code.push(line);
        continue;
      }
      out.push(pin(held, code.join("\n")));
      code = null;
    }
    const marker = FENCE.exec(line)?.[1] ?? null;
    if (marker !== null) {
      fence = marker;
      block = [line];
      continue;
    }
    if (line.trim() === "") {
      out.push(line);
      blank = true;
      continue;
    }
    if (blank && !list && indented(line)) {
      code = [line];
      continue;
    }
    if (LIST.test(line)) list = true;
    else if (!/^\s/.test(line)) list = false;
    out.push(line);
    blank = false;
  }
  // A fence the body never closed is code to the renderer too, to the end of the body.
  if (fence !== null) out.push(pin(held, block.join("\n")));
  else if (code !== null) out.push(pin(held, code.join("\n")));
  return spans(out.join("\n"), held);
}

/** `text` with the code `hold` set aside put back, as it was written. */
function restore(text: string, held: string[]): string {
  return text.replace(/\u0000(\d+)\u0000/g, (_hold, index: string) => held[Number(index)] ?? "");
}

/** `text` as a code span: a fence one backtick longer than the longest run in `text`. */
function codeSpan(text: string): string {
  let longest = 0;
  for (const run of text.matchAll(RUN)) longest = Math.max(longest, run[0].length);
  const fence = "`".repeat(longest + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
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
  /** Where in `out` the text of that `<a>` starts, or -1 when no `<a>` is open. */
  let linkAt = -1;
  /** Where in `out` each `<code>` open right now starts its text. */
  const codeAt: number[] = [];
  /** Whether the text of the body shows: a closed `<details>` shows its summary alone. */
  const shows = (): boolean => details === 0 || (details === 1 && summary > 0);
  let at = 0;
  const text = (to: number): void => {
    if (to > at && shows()) out.push(decode(source.slice(at, to)));
  };
  for (let i = 0; i < source.length; ) {
    if (source[i] !== "<") {
      i++;
      continue;
    }
    const tag = tagAt(source, i);
    if (tag === null) {
      i++;
      continue;
    }
    const { end, name, closing: close, attrs } = tag;
    text(i);
    at = i = end;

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
    if (name === "code" && !close) codeAt.push(out.length);
    else if (name === "code") {
      const start = codeAt.pop();
      if (start !== undefined) {
        const inner = out.slice(start).join("");
        out.length = start;
        out.push(codeSpan(inner));
      }
    } else if (inline) out.push(close ? inline[1] : inline[0]);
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
      const alt = attribute(attrs, "alt");
      if (alt) out.push(decode(alt));
    } else if (name === "a" && close) {
      if (href !== null) {
        // A link's text cannot carry a bracket, escaped or not: the renderer ends the label at the
        // first `]`, so the brackets are dropped and the words draw as any other link's.
        const inner = out.slice(linkAt).join("").replace(/[[\]]/g, "");
        out.length = linkAt;
        // A link with no text of its own — a badge or an empty anchor — keeps its empty text here: the
        // pass over the Markdown the body became draws its address for it, whether the body wrote the
        // link as an anchor or already as Markdown.
        out.push(inner, `](${href})`);
      }
      href = null;
      linkAt = -1;
    } else if (name === "a") {
      const url = attribute(attrs, "href");
      href = url !== null && !/\s/.test(url) ? decode(url) : null;
      if (href !== null) {
        out.push("[");
        linkAt = out.length;
      }
    }
    // Any other tag is dropped, and the text around it stays: the text is pushed on either side.
  }
  text(source.length);
  return out.join("");
}

/** An Item's body as Markdown, with the raw HTML in it turned into Markdown or dropped. */
export function htmlToMarkdown(source: string): string {
  const held: string[] = [];
  return restore(silentLinks(markup(hold(source, held).replace(COMMENT, ""))), held);
}
