// The Preview beside a list: the focused Item's state, its ref, its title, who opened it and when,
// its flags in words, its Link count, and its body from wherever the owner has scrolled it, with
// the scroll markers that say how much is above and below. Every list screen shows one.

import { drawLines, text, truncate, widthOf, wrap, type Frame, type Key, type Rect } from "tui";

import { GHOST_AUTHOR, linkRows, type Item } from "../github/index.ts";
import { ago } from "../home.ts";
import type { LocalBranch } from "../local/index.ts";
import { itemMark, type Tone } from "../marks.ts";
import type { Store } from "../store/index.ts";
import { cutLeft } from "./cells.ts";
import { drawPane, drawScrollMark } from "./chrome.ts";
import type { PaneSink } from "./encode.ts";
import { drawn, flagWords, type Drawn } from "./icons.ts";
import type { ItemRow } from "./item-list.ts";
import { rowText, type Lay } from "./markdown.ts";
import { pageOf } from "./page.ts";
import { palette } from "./palette.ts";
import { keyWrap, type Wrapped } from "./wrap.ts";

/** Under this many columns the Preview hides and the list takes the screen (ADR 0006). */
export const PREVIEW_MIN_COLUMNS = 100;

/** The Item the Preview shows, and how many Links it has: its own and the ones pointing at it. */
export interface PreviewSubject {
  item: Item;
  /** The PR's flags in the words the Item's header says them in, count included when its detail is
   * cached; empty for an Issue, which carries none. */
  flags: Drawn[];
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
export interface PreviewView extends Wrapped {
  /** The body's first line on screen. */
  top: number;
  /** How far the body can scroll, as the last draw found it. */
  max: number;
  /** How many rows of the body `D` or `U` move through: half of what shows, at least one. */
  page: number;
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
 * page, and `w` the wrapping of its code — and, while the keys are in the Preview, the `←`/`→` that
 * step that code sideways with wrapping off. Says whether the key was one of them; `w` is the
 * Overview's one choice too, so `remember` keeps it for both.
 */
export function keyPreview(view: PreviewView, input: Key, focused: boolean, remember: (wrap: boolean) => void): boolean {
  if (input.ctrl || input.alt) return false;
  if (input.text === "J") view.top = Math.min(view.max, view.top + 1);
  else if (input.text === "K") view.top = Math.max(0, view.top - 1);
  else if (input.text === "D") view.top = Math.min(view.max, view.top + view.page);
  else if (input.text === "U") view.top = Math.max(0, view.top - view.page);
  else return keyWrap(view, input, remember, focused);
  return true;
}

/** What the Preview's box says of itself in a Debug comment: a square border, its content right
 * inside it, and the title every Preview carries. */
const PREVIEW_PANE = { bd: "s", t: "Preview" } as const;

/** A non-scrolling Preview's inner box and the row writer its lines share. */
interface PreviewLines {
  line(words: string, style: number): void;
  blank(): void;
}

function openPreview(frame: Frame, rect: Rect, view: PreviewView, focused: boolean, log?: PaneSink): PreviewLines | null {
  log?.open("pre", rect, PREVIEW_PANE);
  const inner = drawPane(frame, rect, { title: "Preview", focused });
  view.max = 0;
  if (inner.columns < 4 || inner.rows < 1) return null;
  let y = inner.y;
  return {
    line(words, style) {
      if (y >= inner.y + inner.rows) return;
      text(frame, inner.x, y, truncate(words, inner.columns), style, inner);
      log?.line(truncate(words, inner.columns), words);
      y += 1;
    },
    blank() {
      y += 1;
    },
  };
}

/**
 * Draws the focused repository's summary into `rect`, its box heavy while `focused`: the repository,
 * what its listing holds, when the store fetched it, and the one key its header answers. Nothing in
 * it scrolls, so the Preview's own keys have nowhere to go and `tab` leaves the keys in the list.
 * The lines it drew are recorded to `log` for a Debug comment.
 */
export function drawRepoPreview(frame: Frame, rect: Rect, summary: RepoPreview, now: number, view: PreviewView, focused: boolean, log?: PaneSink): void {
  const { styles, theme } = frame;
  const muted = styles.style(theme.muted);
  const preview = openPreview(frame, rect, view, focused, log);
  if (preview === null) return;
  const { line } = preview;
  // The repository's own name over its counts, as one plural each: what Home's group holds.
  line(summary.repo, styles.style({ bold: true }));
  const counts: ReadonlyArray<readonly [number, string, string]> = [
    [summary.openPRs, "open PR", "open PRs"],
    [summary.inFlight, "In-flight PR", "In-flight PRs"],
    [summary.openIssues, "open Issue", "open Issues"],
    [summary.pins, "Pinned Issue", "Pinned Issues"],
  ];
  for (const [count, one, many] of counts) line(`${count} ${count === 1 ? one : many}`, styles.style({}));
  line(`fetched ${ago(summary.fetchedAt, now, { seconds: true })}`, muted);
  // A blank row between the summary and the key it names.
  preview.blank();
  line(REPO_HINT, muted);
}

/**
 * Draws the focused Local branch's details into `rect`, its box heavy while `focused`: what the
 * row's snapshot already holds, with no git run here and nothing that scrolls, so `tab` leaves the
 * keys in the list. The lines it drew are recorded to `log` for a Debug comment.
 */
export function drawLocalBranchPreview(
  frame: Frame,
  rect: Rect,
  branch: LocalBranch,
  view: PreviewView,
  focused: boolean,
  log?: PaneSink,
): void {
  const { styles, theme } = frame;
  const muted = styles.style(theme.muted);
  const preview = openPreview(frame, rect, view, focused, log);
  if (preview === null) return;
  const { line } = preview;
  line(`${branch.branch} · ${branch.repository}`, styles.style({ bold: true }));
  line(`worktree ${branch.worktreePath}`, styles.style({}));
  if (branch.prunable) {
    line("prunable", styles.style({ fg: palette().tone.wait }));
    if (branch.prNumber !== null) line(`PR #${branch.prNumber}`, styles.style({}));
    return;
  }
  line(`base ${branch.baseSha === null ? "no merge-base" : branch.baseSha.slice(0, 7)}`, muted);
  line(branch.lastPushed === null ? "no upstream" : `${branch.unpushedCount} unpushed`, styles.style({}));
  line(branch.dirty ? "uncommitted changes" : "clean", branch.dirty ? styles.style({ fg: palette().tone.wait }) : muted);
  if (branch.prNumber !== null) line(`PR #${branch.prNumber}`, styles.style({}));
}

/**
 * Draws the focused Item's Preview into `rect` from `view`'s scroll, its box heavy while `focused`,
 * and moves `view` to fit: the clamped top, and the page and the maximum the body turned out to have.
 */
export function drawPreview(
  frame: Frame,
  rect: Rect,
  subject: PreviewSubject | null,
  now: number,
  lay: Lay,
  view: PreviewView,
  focused: boolean,
  log?: PaneSink,
): void {
  const { styles, theme } = frame;
  const muted = styles.style(theme.muted);
  log?.open("pre", rect, PREVIEW_PANE);
  const inner = drawPane(frame, rect, { title: "Preview", focused });
  if (inner.columns < 4 || inner.rows < 1 || !subject) {
    view.max = 0;
    return;
  }
  const { item } = subject;
  const mark = drawn(itemMark(item));
  const ink = styles.style({ fg: palette().tone[mark.tone] });

  let y = inner.y;
  text(frame, inner.x, y, mark.glyph, ink, inner);
  text(frame, inner.x + 2, y, mark.word, styles.style({ fg: palette().tone[mark.tone], bold: true }), inner);
  if (inner.columns > 12) text(frame, inner.x + 10, y, `${item.repo}#${item.number}`, muted, inner);
  log?.line([`#${item.number}`, mark.word]);

  // The title, then who opened it and when: one line after another, no gaps.
  y += 1;
  for (const line of wrap(item.title, inner.columns)) {
    if (y >= inner.y + inner.rows) {
      view.max = 0;
      return;
    }
    text(frame, inner.x, y, line, styles.style({ bold: true }), inner);
    log?.line(line);
    y += 1;
  }
  if (y < inner.y + inner.rows) {
    const said = truncate(`${item.author ?? GHOST_AUTHOR} · updated ${ago(item.updatedAt, now)}`, inner.columns);
    text(frame, inner.x, y, said, muted, inner);
    log?.line(said);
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
    log?.line(tail.map((part) => part.word).join(" · "));
    y += 1;
  }
  // One blank line between the header and the body.
  y += 1;
  if (y <= inner.y + inner.rows) log?.line("");

  const body: Rect = { x: inner.x, y, columns: inner.columns, rows: Math.max(0, inner.y + inner.rows - y) };
  view.page = pageOf(body.rows);
  const source = item.body.trim();
  const laid = source ? lay(frame, source, inner.columns, view.wrap) : null;
  const rows = laid ? laid.lines : [];
  // With wrapping off each preformatted row is one row cut at the pane's edge and stepped `view.left`
  // columns to the left; the prose around it always wraps, and never moves. A wrapped body has
  // nothing off to the side, and `lay` marks no row of it: every line is drawn whole.
  view.leftmost = Math.max(0, (laid?.wide ?? 0) - inner.columns);
  if (view.left > view.leftmost) view.left = view.leftmost;
  const max = Math.max(0, rows.length - body.rows);
  if (view.top > max) view.top = max;
  view.max = max;
  const shown = rows.slice(view.top, view.top + body.rows).map((row, at) => (laid?.code[view.top + at] ? cutLeft(row, view.left) : row));
  drawLines(frame, body, shown);
  log?.at({ sc: view.top, wrap: view.wrap });
  shown.forEach((row, at) => {
    const whole = rows[view.top + at];
    const said = rowText(row);
    log?.line(said, whole === undefined || rowText(whole) === said ? undefined : rowText(whole));
  });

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
