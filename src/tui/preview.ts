// The Preview beside a list: the focused Item's state, its ref, its title, who opened it and when,
// its flags in words, its Link count, and its body from wherever the owner has scrolled it, with
// the scroll markers that say how much is above and below. Every list screen shows one.

import { createMarkdown, drawBox, drawLines, mergeStyles, text, truncate, widthOf, wrap, type Color, type Frame, type Key, type Line, type Rect } from "tui";

import type { Item, ListedPR } from "../github/index.ts";
import { linkRows } from "../github/links.ts";
import { ago } from "../home.ts";
import { fenceLanguage, highlightFence, highlightFenceChunk, whenHighlighted, type Highlighted, type Token } from "../highlight.ts";
import type { Store } from "../store/index.ts";
import { htmlToMarkdown } from "./body.ts";
import { ageText, drawScrollMark } from "./chrome.ts";
import { flagWords, itemMark, type Mark } from "./icons.ts";
import type { ItemRow } from "./item-list.ts";
import { pageOf } from "./page.ts";
import { palette, type Palette, type Tone } from "./palette.ts";

/** Under this many columns the Preview hides and the list takes the screen (ADR 0006). */
export const PREVIEW_MIN_COLUMNS = 100;

/** How many lines of a fenced block one frame reads at most: a block longer than this — a generated
 * file pasted into a body — is read a piece per frame, so the frame its tokens land on is not one that
 * waits for the whole block. */
export const FENCE_FRAME_LINES = 72;

/** How many of those lines one piece holds: the grammar state carried between pieces is what lets a
 * frame stop after any of them, so a piece stays small enough to be a frame's own cost. */
const FENCE_PIECE = 12;

/** How long a frame's reading may take, in milliseconds, whatever `FENCE_FRAME_LINES` leaves of its
 * budget: what keeps a frame short on a machine slower than the one the line count was picked on. */
const FENCE_FRAME_MS = 20;

/** A fenced block's opening fence: its marker, and the language written after it. */
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** The languages a fenced block is drawn as a diff in: the two the website colours line by line. */
const DIFF_LANGUAGES = new Set(["diff", "patch"]);

/** A line that starts a list item, and one that starts a quote, as the renderer reads them: the two
 * blocks that take the lines indented under them as their own content. */
const ITEM_LINE = /^ {0,12}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;
const QUOTE_LINE = /^ {0,3}>/;

/** What the renderer draws before a code block's line: the block's two-column indent, and the
 * bullet, number or bar of the list or quote it sits in. Nothing else sits before a block's line. */
const CODE_PREFIX = /^(?:[ •◦▪☐☑│]|\d{1,9}[.)]\s)*$/u;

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

/** A fenced block a body carries: the lines between its fences, and the language its fence names. */
interface Fence {
  body: string[];
  language: string;
}

/** A line without the quote bars before it, one per quote it sits in: the line the renderer draws
 * for a line a body writes inside a quote. */
function unquoted(line: string): string {
  return line.replace(/^(?: {0,3}> ?)+/, "");
}

/** The fenced blocks in `source`, in the order the source has them: what a block is written in, which
 * the renderer reads not at all, so the body's own fences are what says it. A fence inside a quote is
 * read without the bars that quote it, since the renderer draws its block without them. */
function fencedBlocks(source: string): Fence[] {
  const lines = source.split("\n");
  const blocks: Fence[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const quoted = QUOTE_LINE.test(line);
    const open = FENCE.exec(quoted ? unquoted(line) : line);
    if (!open) continue;
    const marker = open[1] ?? "";
    const language = (open[2] ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    const body: string[] = [];
    index++;
    while (index < lines.length) {
      const inner = lines[index] ?? "";
      // A quoted block ends with its quote: a line outside the quote is the body's again.
      if (quoted && !QUOTE_LINE.test(inner)) break;
      if ((quoted ? unquoted(inner) : inner).trim().startsWith(marker)) break;
      body.push(inner);
      index++;
    }
    blocks.push({ body, language });
  }
  return blocks;
}

/** The text of one laid-out row. */
function rowText(row: Line): string {
  return row.map((span) => span.text).join("");
}

/** A code block's own text on one of its rows: what the renderer drew past the block's prefix. */
function codeText(row: Line): string {
  return row[row.length - 1]?.text ?? "";
}

/** A code block's own style with a token's colour over it: the token replaces the block's text colour
 * and nothing else, so the block's background and weight stay where they were. */
const tokenStyle = (frame: Frame, token: Token): number =>
  frame.styles.style(mergeStyles(frame.theme.code, { fg: token[palette().scheme] as Color }));

/** Whether `row` is a code block's line as the renderer drew it: the block's prefix, then the whole
 * line in the block's code style, and nothing after it. */
function isCodeRow(row: Line, code: number): boolean {
  const last = row[row.length - 1];
  if (!last || row.length < 2 || last.style !== code) return false;
  const prefix = row.slice(0, -1);
  if (prefix.some((span) => span.style === code)) return false;
  return CODE_PREFIX.test(prefix.map((span) => span.text).join(""));
}

/** Whether `row` says nothing of its own: a gap between two blocks, or a block's own empty line,
 * which is the block's prefix alone. */
function isBlankRow(row: Line, code: number): boolean {
  const only = row[0];
  if (!only) return true;
  return row.length === 1 && only.style !== code && !only.text.trim();
}

/** A run of a laid-out body: the rows a code block takes, or the rows of anything else between two
 * of them. */
interface Run {
  code: boolean;
  rows: Line[];
}

/** What `row` says, the gaps a wrap puts between its pieces left out: the text two layouts of one body
 * hold in common, one a row of its own and the other the piece of a row. */
function bareText(row: Line): string {
  return rowText(row).replace(/\s+/gu, "");
}

/**
 * Which of `lines` — a body laid out at the pane's width — are a code block's rows, as `wide`, the same
 * body laid out where no line overruns, reads the same text: null when the two layouts do not say the
 * same words. A wrap can leave a row holding nothing but an inline code span, and such a row wears the
 * style a block's row does: the wide layout, where no prose row is ever cut, is what says whether that
 * text is a block's or the prose row above it carried.
 */
function codeRows(lines: readonly Line[], wide: readonly Line[], code: number): boolean[] | null {
  const kinds: boolean[] = [];
  /** The row of `lines` the scan is in, and how much of what it says the wide layout has read. */
  let at = 0;
  let from = 0;
  for (const row of wide) {
    const said = bareText(row);
    const kind = isCodeRow(row, code);
    // The rows of `lines` this one's text was drawn across, the first and the last perhaps in part.
    let read = 0;
    while (read < said.length) {
      const piece = lines[at];
      if (piece === undefined) return null;
      if (from === 0) kinds.push(kind);
      const have = bareText(piece);
      const take = Math.min(have.length - from, said.length - read);
      if (!said.startsWith(have.slice(from, from + take), read)) return null;
      read += take;
      from += take;
      if (from === have.length) {
        at += 1;
        from = 0;
      }
    }
  }
  if (from !== 0) return null;
  // A row left over says nothing: the gaps a block or a paragraph is drawn with, which no row of the
  // wide layout holds.
  for (; at < lines.length; at += 1) {
    if (bareText(lines[at]!) !== "") return null;
    kinds.push(false);
  }
  return kinds;
}

/** `lines` split into its runs, as the renderer drew them: a code block's rows are the ones carrying
 * the block's code style, and every other row is prose, a list, a table or a rule. `kindAt` says of a
 * row whether it is a block's, for a layout read one way here and another by the wide one. */
function runs(lines: readonly Line[], code: number, kindAt?: readonly boolean[]): Run[] {
  const out: Run[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    const row = lines[at]!;
    const last = out[out.length - 1];
    // A blank row says nothing about what it belongs to: it stays with the run the row before it
    // made, so a block's empty line is the block's and a gap between two blocks is not code. An
    // empty row is a gap — two fences drawn back to back leave one — and a block's own empty line
    // is the block's prefix alone, so only that one stays in the code run.
    if (isBlankRow(row, code)) {
      if (last && !(last.code && row.length === 0)) last.rows.push(row);
      else out.push({ code: false, rows: [row] });
      continue;
    }
    const kind = kindAt?.[at] ?? isCodeRow(row, code);
    if (last && last.code === kind) last.rows.push(row);
    else out.push({ code: kind, rows: [row] });
  }
  return out;
}

/** A width every line of `source` fits, with room to spare for the indent and the list markers and
 * quote bars before a block's line: the width the renderer holds a block's line on one row at. */
function wideEnough(source: string, columns: number): number {
  let widest = 0;
  for (const line of source.split("\n")) widest = Math.max(widest, widthOf(line.replace(/\t/g, "  ")));
  return Math.max(columns, widest + 24);
}

/** Whether a fenced block's lines are these: the renderer copies a block's lines into its rows as they
 * are, so a block is the one whose lines a run of rows says. The blank lines a block has at either
 * end say nothing about which block it is: they are the body's own, and a run carries them. A quoted
 * block's lines carry the quote's bars and the renderer draws them without, so the bars are taken off
 * before the two are compared. */
function sameLines(body: readonly string[], lines: readonly string[]): boolean {
  const stripped = (line: string): string => unquoted(line).trim();
  const trimmed = (list: readonly string[]): string[] => {
    const said = list.map(stripped);
    while (said.length && !said[said.length - 1]) said.pop();
    while (said.length && !said[0]) said.shift();
    return said;
  };
  const one = trimmed(body);
  const other = trimmed(lines);
  return one.length === other.length && one.every((line, at) => line === other[at]);
}

/** Where the block whose lines these are sits in `fences`, looking from `from` on: -1 for a run the
 * source does not fence, which is code and nothing more. A block that matches no fence leaves the
 * search where it was, so it does not stand in for the blocks after it. */
function fenceAt(fences: readonly Fence[], written: readonly string[], from: number): number {
  for (let at = from; at < fences.length; at++) if (sameLines(fences[at]!.body, written)) return at;
  return -1;
}

/** What a diff's line is drawn in: the added, removed and hunk lines their own colours, a file's
 * header in bold, and null for the code around them, which stays the block's own text. */
function diffInk(kind: DiffLine, frame: Frame): number | null {
  const { styles, theme } = frame;
  const { tone, addBg, delBg, hunkBg } = palette();
  if (kind === "add") return styles.style({ fg: tone.ok, bg: addBg });
  if (kind === "del") return styles.style({ fg: tone.bad, bg: delBg });
  if (kind === "hunk") return styles.style(mergeStyles(theme.muted, { bg: hunkBg }));
  if (kind === "file") return styles.style({ ...theme.code, bold: true });
  return null;
}

/** One line of a diff with wrapping off: its one row, as long as the line, in the colour of what the
 * line is, banded out to the pane's width where the line is a coloured one. */
function diffRow(row: Line, line: string, frame: Frame, columns: number): Line {
  const ink = diffInk(diffLineOf(line), frame);
  if (ink === null) return row;
  const used = widthOf(rowText(row));
  const band = used < columns ? [{ text: " ".repeat(columns - used), style: ink }] : [];
  return [...row.slice(0, -1), { text: line, style: ink }, ...band];
}

/** A diff block's rows as the renderer wrapped them, each line's rows in the colour of what the line
 * is, a coloured line banded out to `columns`: the block's width, as GitHub and the website band it. */
function drawDiff(rows: readonly Line[], lines: readonly string[], frame: Frame, columns: number): Line[] {
  const out: Line[] = [];
  let at = 0;
  for (const line of lines) {
    // A line's rows: the renderer breaks a line too long for the block over the rows under it, so a
    // line's rows are what it takes to hold all of its text.
    const first = at;
    let taken = "";
    while (at < rows.length && (at === first || taken.length < line.length)) {
      taken += codeText(rows[at]!);
      at++;
    }
    const ink = diffInk(diffLineOf(line), frame);
    for (const spans of rows.slice(first, at)) {
      // Code text is the renderer's own; a coloured line is one style, banded to the pane's edge.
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

/** `body` with each run of indented code fenced, four spaces off its lines: the renderer reads no
 * indented code block and lays one out as prose, so a run of indented lines is fenced first and the
 * pane lays it out, and cuts it, as the code it is. A run starts under a blank line or at the body's
 * start — a paragraph's own lines are no block — and not under a list item or a quote, which read the
 * lines indented under them as their own content. */
function fenceIndented(body: string): string {
  const lines = body.split("\n");
  const out: string[] = [];
  /** The fence the scan is inside, the last line that was not blank, and whether a blank line has
   * come since. */
  let fence: string | null = null;
  let last = "";
  let blank = true;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (fence !== null) {
      out.push(line);
      index++;
      if (line.trim().startsWith(fence)) fence = null;
      blank = !line.trim();
      if (line.trim()) last = line;
      continue;
    }
    const open = FENCE.exec(line);
    if (open) {
      fence = open[1] ?? "";
      out.push(line);
      index++;
      last = line;
      blank = false;
      continue;
    }
    if (blank && line.startsWith("    ") && !ITEM_LINE.test(last) && !QUOTE_LINE.test(last)) {
      // The run: the indented lines and the blank ones between them, to the last line that is not
      // blank, which is the body's own again.
      let end = index;
      while (end < lines.length && ((lines[end] ?? "").startsWith("    ") || !(lines[end] ?? "").trim())) end++;
      while (end > index && !(lines[end - 1] ?? "").trim()) end--;
      const run = lines.slice(index, end).map((line) => line.slice(4));
      // A fence outrunning any the run carries itself: the code's own text never closes it early.
      let ticks = 2;
      for (const code of run) for (const found of code.match(/`+/g) ?? []) ticks = Math.max(ticks, found.length);
      const marker = "`".repeat(ticks + 1);
      out.push(marker, ...run, marker);
      index = end;
      last = marker;
      blank = false;
      continue;
    }
    out.push(line);
    index++;
    if (line.trim()) {
      last = line;
      blank = false;
    } else blank = true;
  }
  return out.join("\n");
}

/**
 * `row` — one row of a code block, the renderer's prefix and then as much of a line's text as the row
 * holds — with each character in the colour its token gives it, from character `from` of the line.
 * The prefix span and the block's own style stay, so the block's indent and background do not move;
 * a character no token covers keeps the block's ink.
 */
function inkedRow(row: Line, tokens: readonly Token[], from: number, frame: Frame, code: number): Line {
  const value = codeText(row);
  const end = from + value.length;
  const out: Line = row.slice(0, -1);
  let at = 0;
  let drawn = 0;
  for (const token of tokens) {
    const start = at;
    at += token.text.length;
    if (at <= from || start >= end) continue;
    const piece = token.text.slice(Math.max(0, from - start), Math.min(token.text.length, end - start));
    if (!piece) continue;
    out.push({ text: piece, style: tokenStyle(frame, token) });
    drawn += piece.length;
  }
  // Tokens cover the text they were made from: anything left over keeps the block's ink.
  if (drawn < value.length) out.push({ text: value.slice(drawn), style: code });
  return out;
}

/**
 * `rows` — a code block's rows as the renderer laid them out at this width, one row a line or the
 * pieces the wrap cut a line into — with each character in the colour its token gives it, read from
 * character `from` of the line it took. A line's tokens follow the pieces it was broken into, and a
 * line the rows do not hold keeps the renderer's own.
 */
function inkedRows(rows: readonly Line[], written: readonly string[], tokens: Highlighted, frame: Frame, code: number): Line[] {
  const out: Line[] = [];
  let at = 0;
  for (let line = 0; line < written.length; line++) {
    const text = written[line] ?? "";
    // The rows this line took: the renderer breaks a line too long for the block over the rows under
    // it, so a line's rows are what it takes to hold all of its text.
    const first = at;
    let taken = "";
    while (at < rows.length && (at === first || taken.length < text.length)) {
      taken += codeText(rows[at]!);
      at++;
    }
    const ink = tokens[line] ?? [];
    let from = 0;
    for (const row of rows.slice(first, at)) {
      const piece = codeText(row);
      out.push(piece && isCodeRow(row, code) ? inkedRow(row, ink, from, frame, code) : row);
      from += piece.length;
    }
  }
  // A block with more rows than its lines says is the renderer's: it draws them as it drew them.
  if (at < rows.length) out.push(...rows.slice(at));
  return out;
}

/** The grammar state one piece of a block leaves for the next: `highlightFenceChunk`'s own. */
type Continuation = Parameters<typeof highlightFenceChunk>[2];

/** One block being read, by its fence's language and its text: the tokens of the lines read so far,
 * from the block's first, and the grammar state the next piece starts from. Kept across frames, and
 * across the layouts of one body, so a block read once is not read again for another width. */
interface Reading {
  readonly tokens: (readonly Token[])[];
  state: Continuation;
  /** True once the block has been read to its last line, or nothing here will ever read it. */
  done: boolean;
}

/** One body's blocks being read, by the language and the text that say which block is which: a map
 * of the body's own, so its blocks never evict each other, however many it has. */
type Readings = Map<string, Reading>;

/** What one frame may still spend reading a body's fenced blocks: the lines of its budget left, and
 * when its reading began, so a slow machine reads fewer at that count than a fast one. */
interface Budget {
  lines: number;
  started: number;
}

/** How many lines this module has read for fenced blocks, one per line of a piece: what
 * `preview.test.ts` counts to tell a frame bounded by its budget from one that reads a whole block — a
 * clock would only say how fast the machine is. */
let fenceLines = 0;

/** The lines read for fenced blocks so far. */
export const fencedLinesRead = (): number => fenceLines;

/** The reading of `info`'s block of these `lines`, started when this is the first frame to ask. The
 * body's map holds every block of the body, so nothing here drops one: a block is read once. */
function readingOf(readings: Readings, info: string, lines: readonly string[]): Reading {
  const key = `${info}\u0000${lines.join("\n")}`;
  const known = readings.get(key);
  if (known !== undefined) return known;
  const read: Reading = { tokens: [], state: null, done: lines.length === 0 };
  readings.set(key, read);
  return read;
}

/**
 * Reads on in `read` toward the block's last line, as far as this frame's `budget` reaches: a block the
 * budget holds whole is read in one go, and a longer one a piece at a time, each piece picking up the
 * grammar state the one before it left. "more" while the block has lines this frame did not reach,
 * "waiting" while the highlighter is still loading the language — the frame it lands on reads on —
 * and null when the block is read out, or when nothing here reads it at all.
 */
function readOn(info: string, lines: readonly string[], read: Reading, budget: Budget, frame: Frame): "more" | "waiting" | null {
  if (read.done) return null;
  // A block the frame's budget holds whole is read in one go, which is most blocks, and the highlighter
  // keeps its tokens for every body that shows the same block.
  if (read.tokens.length === 0 && lines.length <= budget.lines) {
    const tokens = highlightFence(info, lines.join("\n"));
    if (tokens === null) return absent(read, frame);
    read.tokens.push(...tokens);
    read.done = true;
    spend(budget, lines.length);
    return null;
  }
  // A longer one is read a piece at a time, no further than this frame's budget reaches: the rows it
  // does not reach keep the block's own ink until a later frame reads the lines they are from.
  while (read.tokens.length < lines.length) {
    if (budget.lines <= 0 || performance.now() - budget.started >= FENCE_FRAME_MS) return "more";
    const from = read.tokens.length;
    const piece = lines.slice(from, from + Math.min(FENCE_PIECE, budget.lines));
    const chunk = highlightFenceChunk(info, piece.join("\n"), read.state);
    if (chunk === null) return absent(read, frame);
    // Shiki hands back one array per line of the piece: a piece it reads as fewer keeps its lines'
    // places, so a later piece's tokens still land on the lines they are the tokens of.
    const got = chunk.tokens.slice(0, piece.length);
    while (got.length < piece.length) got.push([]);
    read.tokens.push(...got);
    read.state = chunk.state;
    spend(budget, piece.length);
  }
  read.done = true;
  return null;
}

/** Counts `lines` read against the frame's budget: one more line of a block, in this frame's time. */
function spend(budget: Budget, lines: number): void {
  budget.lines -= lines;
  fenceLines += lines;
}

/** The block a frame's reading could not reach: waiting for the language the highlighter is still
 * loading, or a block nothing here will ever read — one whose language it could not load — which is
 * drawn plainly from now on. */
function absent(read: Reading, frame: Frame): "waiting" | null {
  if (whenHighlighted(() => frame.redraw())) return "waiting";
  read.done = true;
  return null;
}

/**
 * `source`, a body, laid out for `columns` and the owner's `wrap`: the rows the renderer drew, with a
 * code block's lines taken from a layout wide enough to hold each of them on one row. A diff draws in
 * the colours GitHub gives it; with `wrap` off a block's lines are one row each, cut at the pane's
 * edge, and every row of them is marked so the pane can step them sideways.
 */
function layoutBody(renderer: ReturnType<typeof createMarkdown>, source: string, frame: Frame, columns: number, wrap: boolean, readings: Map<string, Readings>): Laid {
  const code = frame.styles.style(frame.theme.code);
  // The renderer reads no indented code block: with the lines cut, a run of them is fenced first, so
  // it is laid out as the code it is rather than as prose.
  const body = wrap ? source : fenceIndented(source);
  const lines = renderer.lines(body, columns);
  let drawn = runs(lines, code);
  /** The mark on each row: with wrapping on, no row is cut or stepped, and none is marked. */
  const unmarked = lines.map(() => false);
  // A body the renderer reads no code in has nothing to cut, and nothing to look for: not scanning it
  // is what keeps a page's History, which always wraps, as cheap as it was.
  if (!drawn.some((run) => run.code)) return { lines, code: wrap ? [] : unmarked, wide: 0, pending: false };
  // The renderer reads no language either: a block's fence is what names it. A block whose lines are
  // drawn apart from the rest — a diff in GitHub's colours, code in a language the highlighter reads —
  // is what makes a wrapped body worth laying out again at a width no line overruns.
  const fences = fencedBlocks(body);
  const apart = (language: string): boolean => DIFF_LANGUAGES.has(language) || fenceLanguage(language) !== null;
  if (wrap && !fences.some((block) => apart(block.language))) return { lines, code: [], wide: 0, pending: false };
  // The same body laid out where no line overruns: there a block's line is one row, so those rows say
  // how many lines a block has, and what each of them says.
  const wideLines = renderer.lines(body, wideEnough(body, columns));
  const whole = runs(wideLines, code);
  // Two layouts that read the code alike are the layouts to cut: their runs are the same, run for run,
  // so a block's rows in one are the rows of that block in the other.
  const paired = (rows: readonly Run[]): boolean => whole.length === rows.length && whole.every((run, at) => run.code === rows[at]!.code);
  if (!paired(drawn)) {
    // A row a wrap left holding nothing but an inline code span wears the code style a block's row
    // does, and such a row reads as a block of its own: the wide layout, where no prose row is cut,
    // is what says it is the prose above it, so the rows at this width are read again with its word.
    const kinds = codeRows(lines, wideLines, code);
    const again = kinds === null ? null : runs(lines, code, kinds);
    // Two layouts that read the code apart leave nothing here to cut: the body keeps the rows the
    // renderer gave it, as a wrapped one does.
    if (again === null || !paired(again)) return { lines, code: wrap ? [] : unmarked, wide: 0, pending: false };
    drawn = again;
  }
  const out: Line[] = [];
  const marked: boolean[] = [];
  /** Adds `row` to the body, marked when the pane may step it: only a block's line with something on
   * it, since a blank row has nothing to cut and nothing to step. */
  const add = (row: Line, preformatted: boolean): void => {
    out.push(row);
    marked.push(!wrap && preformatted && rowText(row).trim() !== "");
  };
  /** Whether a block was drawn without its tokens — in plain code because the highlighter had not
   * read it yet, or because it has not read all of it yet: such rows are no layout to keep, and the
   * frames the tokens land on draw them. */
  let pending = false;
  /** What this frame may still spend reading a block's lines: nothing until the first block asks. */
  let budget: Budget | null = null;
  /** This body's readings, made when its first block asks to be read. */
  let own: Readings | null = null;
  let fence = 0;
  for (let at = 0; at < drawn.length; at++) {
    const run = drawn[at]!;
    if (!run.code) {
      for (const row of run.rows) add(row, false);
      continue;
    }
    // The block's lines, one row each, and what it is written in: the source's next fence whose lines
    // are this block's names it, and a run the source does not fence is code and nothing more.
    const block = whole[at]!.rows;
    const written = block.map(codeText);
    const found = fenceAt(fences, written, fence);
    const language = found === -1 ? "" : fences[found]!.language;
    if (found !== -1) fence = found + 1;
    let rows: Line[];
    if (DIFF_LANGUAGES.has(language)) {
      rows = wrap ? drawDiff(run.rows, written, frame, columns) : block.map((row, line) => diffRow(row, written[line] ?? "", frame, columns));
    } else {
      // The block's lines as the renderer drew them — a tab already the two spaces it widens one to,
      // the indent of a list or a quote already taken out — are what the highlighter reads, so a token
      // covers exactly the characters drawn in its colour.
      budget ??= { lines: FENCE_FRAME_LINES, started: performance.now() };
      own ??= readingsOf(readings, source);
      const read = readingOf(own, language, written);
      const more = readOn(language, written, read, budget, frame);
      if (more === "more") {
        // The block has lines this frame did not reach: the next frame reads them, and until then they
        // are the plain code they were.
        pending = true;
        frame.redraw();
      } else if (more === "waiting") pending = true;
      const drawnRows = wrap ? run.rows : block;
      rows =
        read.tokens.length === 0
          ? drawnRows
          : inkedRows(drawnRows, written.slice(0, read.tokens.length), read.tokens, frame, code);
    }
    for (const row of rows) add(row, true);
  }
  // How far the preformatted rows run, in cells: what `←`/`→` can step, no further.
  let wide = 0;
  for (let row = 0; row < out.length; row++) if (marked[row]) wide = Math.max(wide, widthOf(rowText(out[row]!)));
  return { lines: out, code: wrap ? [] : marked, wide, pending };
}

/** A body laid out: its rows, which of them are preformatted — a fenced block's or a diff's lines,
 * the ones the Overview cuts at its pane's edge and steps with `←`/`→` — and how wide those run. A
 * body laid with `wrap` on marks no row and has nothing to step. */
export interface Laid {
  lines: Line[];
  code: readonly boolean[];
  wide: number;
  /** True when a block was drawn without all of its tokens, because the highlighter had not read them
   * yet: such a layout is not kept, and the frames the tokens land on draw them. */
  pending: boolean;
}

/** An Item's Markdown, laid out for a width and a `wrap`: what a screen with a body draws its rows
 * from. Rows are laid once for each width and wrap, and kept. */
export type Lay = (frame: Frame, source: string, columns: number, wrap?: boolean) => Laid;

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

/** The readings of the body `body`, made when its first block asks to be read: a map of the body's
 * own, so that a body's blocks are only ever dropped with the body. */
function readingsOf(readings: Map<string, Readings>, body: string): Readings {
  const known = readings.get(body);
  if (known !== undefined) return known;
  const made: Readings = new Map();
  readings.set(body, made);
  // The cache is a page's, not a pane's: it drops a body whole once it holds more than it keeps, and
  // never one the frames are still reading — a body read again is read from its first block.
  for (const [at, each] of readings) {
    if (readings.size <= MARKDOWN_KEEP) break;
    if (at === body || [...each.values()].some((read) => !read.done)) continue;
    readings.delete(at);
  }
  return made;
}

/** An Item's Markdown, laid out for a width and a wrap, and cached: every screen with a body lays
 * out from one of these. Its raw HTML turns into Markdown once per body, and a fenced block in it is
 * drawn as the pane has room for it. A laid line carries the style ids it was drawn with, so a
 * change of palette empties the cache. */
export function markdownLines(): Lay {
  let markdown: ReturnType<typeof createMarkdown> | null = null;
  let scheme: Palette | null = null;
  let bodies = new Map<string, string>();
  let drawn = new Map<string, Laid>();
  /** The blocks read a piece at a time, a map for each body: a body laid again for another width, or
   * for the frame the next piece lands on, reads on where the last frame left. */
  let readings = new Map<string, Readings>();
  return (frame, source, columns, wrap = true) => {
    markdown ??= createMarkdown(frame.styles, frame.theme);
    const paletteNow = palette();
    if (scheme !== paletteNow) {
      scheme = paletteNow;
      bodies = new Map();
      drawn = new Map();
      readings = new Map();
    }
    // The wrap is the layout's, not the draw's: the two layouts of one body, and of one width,
    // never share an entry.
    const key = `${columns}\u0000${wrap ? "wrap" : "cut"}\u0000${source}`;
    const known = drawn.get(key);
    if (known !== undefined) return known;
    let body = bodies.get(source);
    if (body === undefined) {
      body = htmlToMarkdown(source);
      remember(bodies, source, body);
    }
    const layout = layoutBody(markdown, body, frame, columns, wrap, readings);
    // A layout drawn without the tokens a block is owed is no layout to keep: the frames the pieces
    // land on lay it again, in colour, and the one that reads the last piece keeps it.
    if (layout.pending) return layout;
    remember(drawn, key, layout);
    return layout;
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
  const rows = source ? lay(frame, source, inner.columns).lines : [];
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
