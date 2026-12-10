// The Preview beside a list: the focused Item's state, its ref, its title, who opened it and when,
// its flags in words, its Link count, and its body from wherever the owner has scrolled it, with
// the scroll markers that say how much is above and below. Every list screen shows one.

import { createMarkdown, drawBox, drawLines, mergeStyles, text, truncate, widthOf, wrap, type Frame, type Key, type Line, type Rect } from "tui";

import type { Item, ListedPR } from "../github/index.ts";
import { linkRows } from "../github/links.ts";
import { ago } from "../home.ts";
import type { Store } from "../store/index.ts";
import { htmlToMarkdown } from "./body.ts";
import { ageText, drawScrollMark } from "./chrome.ts";
import { flagWords, itemMark, type Mark } from "./icons.ts";
import type { ItemRow } from "./item-list.ts";
import { pageOf } from "./page.ts";
import { palette, type Palette, type Tone } from "./palette.ts";

/** Under this many columns the Preview hides and the list takes the screen (ADR 0006). */
export const PREVIEW_MIN_COLUMNS = 100;

/** A fenced block's opening fence: its marker, and the language written after it. */
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** The languages a fenced block is drawn as a diff in: the two the website colours line by line. */
const DIFF_LANGUAGES = new Set(["diff", "patch"]);

/** How a diff's line reads: an added line, a removed one, a hunk's header, a file's header, which
 * `+++`/`---` open, or the code around them. */
type DiffLine = "add" | "del" | "hunk" | "file" | "code";

/** What a diff's line is, from the first character GitHub reads it by. `+++` and `---` name a file,
 * so they are not an added and a removed line. */
function diffLineOf(line: string): DiffLine {
  if (line.startsWith("+++") || line.startsWith("---")) return "file";
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "code";
}

/** The lines between the fences of each diff block in `source`, in the order the source has them. */
function diffBlocks(source: string): string[][] {
  const lines = source.split("\n");
  const blocks: string[][] = [];
  for (let index = 0; index < lines.length; index++) {
    const open = FENCE.exec(lines[index] ?? "");
    if (!open) continue;
    const marker = open[1] ?? "";
    const language = (open[2] ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    const body: string[] = [];
    index++;
    while (index < lines.length && !(lines[index] ?? "").trim().startsWith(marker)) {
      body.push(lines[index] ?? "");
      index++;
    }
    if (DIFF_LANGUAGES.has(language)) blocks.push(body);
  }
  return blocks;
}

/** The text of one laid-out row. */
function rowText(row: Line): string {
  return row.map((span) => span.text).join("");
}

/** Where `run` first sits in `lines` from `from` on, or -1: a block's own rows inside the body's. */
function findRun(lines: readonly Line[], run: readonly Line[], from: number): number {
  for (let at = from; at + run.length <= lines.length; at++) {
    let found = true;
    for (let row = 0; row < run.length && found; row++) found = rowText(lines[at + row]!) === rowText(run[row]!);
    if (found) return at;
  }
  return -1;
}

/** A diff block's laid-out rows, each line in the colour of what it is, the added, removed and hunk
 * rows banded to the block's width as GitHub and the website band them. */
function drawDiffBlock(rows: readonly Line[], body: readonly string[], frame: Frame, columns: number): Line[] {
  const { styles, theme } = frame;
  const { tone, addBg, delBg, hunkBg } = palette();
  /** What a line's role is drawn in, or null for the lines that stay the block's own code text. */
  const inkOf = (kind: DiffLine): number | null => {
    if (kind === "add") return styles.style({ fg: tone.ok, bg: addBg });
    if (kind === "del") return styles.style({ fg: tone.bad, bg: delBg });
    if (kind === "hunk") return styles.style(mergeStyles(theme.muted, { bg: hunkBg }));
    if (kind === "file") return styles.style({ ...theme.code, bold: true });
    return null;
  };
  // The block indents its code two columns, as the renderer lays a fence out.
  const INDENT = 2;
  const out: Line[] = [];
  let at = 0;
  for (const line of body) {
    // The renderer expands a tab to two spaces, and breaks a line too long for the block over the
    // rows under it: a line's rows are what it takes to hold all of its text.
    const width = line.replace(/\t/g, "  ").length;
    const first = at;
    let taken = "";
    while (at < rows.length && (at === first || taken.length < width)) {
      taken += rowText(rows[at]!).slice(INDENT);
      at++;
    }
    const ink = inkOf(diffLineOf(line));
    for (let row = first; row < at; row++) {
      const spans = rows[row]!;
      // Code text is the renderer's own; a coloured line is one style the block's width long.
      if (ink === null) {
        out.push(spans);
        continue;
      }
      const used = widthOf(rowText(spans));
      const band = used < columns ? [{ text: " ".repeat(columns - used), style: ink }] : [];
      out.push([...spans.map((span) => ({ text: span.text, style: ink })), ...band]);
    }
  }
  return out;
}

/** `source`, a body, laid out with each diff block's rows drawn as a diff: the block is laid out
 * on its own to find it in the whole, then takes the place of what the renderer laid out. */
function diffFences(renderer: ReturnType<typeof createMarkdown>, source: string, frame: Frame, columns: number): Line[] {
  const lines = renderer.lines(source, columns);
  const blocks = diffBlocks(source);
  if (!blocks.length) return lines;
  let out = lines;
  let from = 0;
  for (const body of blocks) {
    if (!body.length) continue;
    const fence = `\`\`\`diff\n${body.join("\n")}\n\`\`\``;
    const rows = renderer.lines(fence, columns);
    const at = findRun(out, rows, from);
    if (at < 0) continue;
    out = [...out.slice(0, at), ...drawDiffBlock(rows, body, frame, columns), ...out.slice(at + rows.length)];
    from = at + rows.length;
  }
  return out;
}

/** An Item's Markdown, laid out for a width: what the Preview draws its body from. */
export type Lay = (frame: Frame, source: string, columns: number) => ReturnType<ReturnType<typeof createMarkdown>["lines"]>;

/** The Item the Preview shows, and how many Links it has: its own and the ones pointing at it. */
export interface PreviewSubject {
  item: Item;
  /** The PR's flags in the words the Item's header says them in, count included when its detail is
   * cached; empty for an Issue, which carries none. */
  flags: Mark[];
  links: number;
}

/** What the Preview shows for a repository a Home header has focused: the counts its listing holds,
 * and when the store fetched it. Built from the store alone, so a header never fetches. */
export interface RepoPreview {
  /** `owner/name` as GitHub spells it, once the listing is cached. */
  repo: string;
  openPRs: number;
  inFlight: number;
  openIssues: number;
  pins: number;
  /** When the store last fetched the listing. */
  fetchedAt: Date;
}

/** What the Preview says under a repository summary: the one key a Home header answers. */
const REPO_HINT = "enter opens its pull requests";

/** Where the Preview is scrolled, and how far it can go: the screen owns it, the Preview moves it. */
export interface PreviewView {
  /** The body's first line on screen. */
  top: number;
  /** How far the body can scroll, as the last draw found it. */
  max: number;
  /** How many rows of the body `D` or `U` move through: half of what shows, at least one. */
  page: number;
}

/** How many bodies one Markdown cache keeps: a page's History measures every entry before it draws
 * the visible few, and a busy PR carries over a hundred of them (126 on the largest seen), so the
 * cache is sized for a page rather than a pane — smaller, and each frame threw away what the next
 * one asks for again. Bounded all the same: a page cannot grow it without end. */
const MARKDOWN_KEEP = 256;

/** Remembers `value` under `key`, dropping the oldest entry once `cache` holds `MARKDOWN_KEEP`: the
 * newest is what the frame being drawn asked for. */
function remember<T>(cache: Map<string, T>, key: string, value: T): void {
  cache.set(key, value);
  const oldest = cache.keys().next();
  if (cache.size > MARKDOWN_KEEP && !oldest.done) cache.delete(oldest.value);
}

/** An Item's Markdown, laid out for a width and cached: every screen with a body lays out from one
 * of these. Its raw HTML turns into Markdown once per body, and a diff block in it is drawn as a
 * diff. A laid line carries the style ids it was drawn with, so a change of palette empties the
 * cache. */
export function markdownLines(): Lay {
  let markdown: ReturnType<typeof createMarkdown> | null = null;
  let scheme: Palette | null = null;
  let bodies = new Map<string, string>();
  let drawn = new Map<string, Line[]>();
  return (frame, source, columns) => {
    markdown ??= createMarkdown(frame.styles, frame.theme);
    const paletteNow = palette();
    if (scheme !== paletteNow) {
      scheme = paletteNow;
      bodies = new Map();
      drawn = new Map();
    }
    const key = `${columns}\u0000${source}`;
    const known = drawn.get(key);
    if (known !== undefined) return known;
    let body = bodies.get(source);
    if (body === undefined) {
      body = htmlToMarkdown(source);
      remember(bodies, source, body);
    }
    const lines = diffFences(markdown, body, frame, columns);
    remember(drawn, key, lines);
    return lines;
  };
}

/** What the Preview shows for the Item a list has focused, or null when the list has none. */
export function previewSubject(store: Pick<Store, "incomingLinks" | "getItem">, row: ItemRow | null | undefined): PreviewSubject | null {
  if (!row) return null;
  const { item, pr } = row;
  // A PR's flags are the Item header's words, from the same function: the cached detail's runs
  // count the checks, and the listing's state says them when nothing has fetched the detail.
  const detail = store.getItem(item.repo, item.number)?.value ?? null;
  const flags = pr
    ? flagWords(
        {
          isDraft: item.isDraft,
          reviewDecision: detail?.reviewDecision ?? pr.reviewDecision,
          checks: pr.checks,
          copilot: detail?.copilot ?? pr.copilot,
        },
        detail?.checks ?? null,
      )
    : [];
  // An Item's Links are its own and the ones pointing at it, as its page counts them: one per Item.
  return { item, flags, links: linkRows(item, store.incomingLinks(item.repo, item.number)).length };
}

/**
 * What the store holds for a repository a Home header has focused, or null when nothing has fetched
 * it: the counts the Preview summarises, and when they were fetched.
 */
export function repoPreview(store: Pick<Store, "getRepo" | "pins">, repo: string): RepoPreview | null {
  const cached = store.getRepo(repo);
  if (!cached) return null;
  const { value, fetchedAt } = cached;
  return {
    repo: value.repo,
    openPRs: value.openPRs.length,
    inFlight: value.openPRs.filter((pr) => pr.inFlight).length,
    openIssues: value.openIssues.length,
    pins: store.pins().filter((pin) => pin.repo === repo).length,
    fetchedAt,
  };
}

/**
 * Applies the keys the Preview answers wherever it is drawn — `J`/`K` one line, `D`/`U` half a
 * page — and says whether the key was one of them.
 */
export function keyPreview(view: PreviewView, input: Key): boolean {
  if (input.ctrl || input.alt) return false;
  if (input.text === "J") view.top = Math.min(view.max, view.top + 1);
  else if (input.text === "K") view.top = Math.max(0, view.top - 1);
  else if (input.text === "D") view.top = Math.min(view.max, view.top + view.page);
  else if (input.text === "U") view.top = Math.max(0, view.top - view.page);
  else return false;
  return true;
}

/**
 * Draws the focused repository's summary into `rect`: the repository, what its listing holds, when
 * the store fetched it, and the one key its header answers. Nothing in it scrolls, so the Preview's
 * own keys have nowhere to go.
 */
export function drawRepoPreview(frame: Frame, rect: Rect, summary: RepoPreview, now: number, view: PreviewView): void {
  const { styles, theme } = frame;
  const muted = styles.style(theme.muted);
  const inner = drawBox(frame.cells, rect, {
    style: styles.style(theme.border),
    title: " Preview ",
    titleStyle: muted,
  });
  view.max = 0;
  if (inner.columns < 4 || inner.rows < 1) return;
  let y = inner.y;
  const line = (words: string, style: number): void => {
    if (y >= inner.y + inner.rows) return;
    text(frame, inner.x, y, truncate(words, inner.columns), style, inner);
    y += 1;
  };
  // The repository's own name over its counts, as one plural each: what Home's group holds.
  line(summary.repo, styles.style({ bold: true }));
  const counts: ReadonlyArray<readonly [number, string, string]> = [
    [summary.openPRs, "open PR", "open PRs"],
    [summary.inFlight, "In-flight PR", "In-flight PRs"],
    [summary.openIssues, "open Issue", "open Issues"],
    [summary.pins, "Pinned Issue", "Pinned Issues"],
  ];
  for (const [count, one, many] of counts) line(`${count} ${count === 1 ? one : many}`, styles.style({}));
  line(`fetched ${ageText(now - summary.fetchedAt.getTime())}`, muted);
  // A blank row between the summary and the key it names.
  y += 1;
  line(REPO_HINT, muted);
}

/**
 * Draws the focused Item's Preview into `rect` from `view`'s scroll, and moves `view` to fit: the
 * clamped top, and the page and the maximum the body turned out to have.
 */
export function drawPreview(frame: Frame, rect: Rect, subject: PreviewSubject | null, now: number, lay: Lay, view: PreviewView): void {
  const { styles, theme } = frame;
  const muted = styles.style(theme.muted);
  const inner = drawBox(frame.cells, rect, {
    style: styles.style(theme.border),
    title: " Preview ",
    titleStyle: styles.style(theme.muted),
  });
  if (inner.columns < 4 || inner.rows < 1 || !subject) {
    view.max = 0;
    return;
  }
  const { item } = subject;
  const mark = itemMark(item);
  const ink = styles.style({ fg: palette().tone[mark.tone] });

  let y = inner.y;
  text(frame, inner.x, y, mark.glyph, ink, inner);
  text(frame, inner.x + 2, y, mark.word, styles.style({ fg: palette().tone[mark.tone], bold: true }), inner);
  if (inner.columns > 12) text(frame, inner.x + 10, y, `${item.repo}#${item.number}`, muted, inner);

  // The title, then who opened it and when: one line after another, no gaps.
  y += 1;
  for (const line of wrap(item.title, inner.columns)) {
    if (y >= inner.y + inner.rows) {
      view.max = 0;
      return;
    }
    text(frame, inner.x, y, line, styles.style({ bold: true }), inner);
    y += 1;
  }
  if (y < inner.y + inner.rows) {
    text(frame, inner.x, y, truncate(`${item.author ?? "ghost"} · updated ${ago(item.updatedAt, now)}`, inner.columns), muted, inner);
    y += 1;
  }

  // The flags, in words: the same words, in the same order, as the Item's header, and the Link
  // count after them, as the glossary says a Preview carries it. A tail too long for the box ends
  // in `…`, in the colour of what it cut: a flag is never dropped for the column the Link label
  // would sit in.
  const links = subject.links;
  const tail: Array<{ glyph: string | null; tone: Tone; word: string }> = [
    ...subject.flags,
    ...(links ? [{ glyph: null, tone: "muted" as const, word: `${links} ${links === 1 ? "Link" : "Links"}` }] : []),
  ];
  if (tail.length && y < inner.y + inner.rows) {
    const end = inner.x + inner.columns;
    let x = inner.x;
    for (const part of tail) {
      const ink = styles.style({ fg: palette().tone[part.tone] });
      const lead = part.glyph ? 2 : 0;
      const room = end - x - lead;
      if (room <= 0) {
        // Not even this flag's glyph fits: the tail ends in `…` where the part before it stopped,
        // taking that part's last column when it ran to the border, so nothing past this one is
        // dropped without a mark.
        text(frame, Math.min(x - 3, end - 1), y, "…", ink, inner);
        break;
      }
      if (part.glyph) {
        text(frame, x, y, part.glyph, ink, inner);
        x += lead;
      }
      const whole = widthOf(part.word) <= room;
      text(frame, x, y, whole ? part.word : truncate(part.word, room), ink, inner);
      if (!whole) break;
      x += widthOf(part.word) + 3;
    }
    y += 1;
  }
  // One blank line between the header and the body.
  y += 1;

  const body: Rect = { x: inner.x, y, columns: inner.columns, rows: Math.max(0, inner.y + inner.rows - y) };
  view.page = pageOf(body.rows);
  const source = item.body.trim();
  const rows = source ? lay(frame, source, inner.columns) : [];
  const max = Math.max(0, rows.length - body.rows);
  if (view.top > max) view.top = max;
  view.max = max;
  drawLines(frame, body, rows, view.top);

  // Where the scroll stands, centred: the body's lines above it on the blank row over the body,
  // between dashed rules so it reads apart from the header and the body; the ones below it in
  // the box's bottom border.
  const above = view.top;
  const below = Math.max(0, rows.length - view.top - body.rows);
  if (above && y - 1 > inner.y) {
    text(frame, inner.x, y - 1, "╌".repeat(inner.columns), muted, inner);
    drawScrollMark(frame, { x: inner.x, y: y - 1, columns: inner.columns, rows: 1 }, "↑", above);
  }
  if (below && body.rows) {
    drawScrollMark(frame, { x: rect.x + 1, y: rect.y + rect.rows - 1, columns: rect.columns - 2, rows: 1 }, "↓", below);
  }
}
