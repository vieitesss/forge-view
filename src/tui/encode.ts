// How a Debug comment's file writes what was on screen: each Screen's entry in the `stack`, and the
// panes it drew, as the data behind them — never the drawn glyphs. A Screen records its panes as it
// draws them (src/tui/home.ts does, and the modules that draw for it) and hands them over here, and
// the app adds the chrome it draws itself: the top bar, the `?` box's key set, the composer and the
// footer's key set. Marks (src/marks.ts) are written as short codes, so a row is read without the
// icons the list drew.

import type { Rect } from "tui";

import type { Item, ListedPR } from "../github/index.ts";
import { checksMark, copilotMark, itemMark, reviewMark } from "../marks.ts";

/** One visible line of a pane, as data: a plain line of text, or an Item's first row — its number,
 * its Mark codes and its title. */
export type PaneRow = string | readonly (string | number)[];

/** A pane's box, as the file writes it: `[x, y, columns, rows]` in the frame's cells. */
export type PaneBox = readonly [number, number, number, number];

/** The padding a pane puts between its border and its content, as `[top, right, bottom, left]`: a
 * pane whose content starts right inside the border pads nothing, and says so by leaving `in` out. */
export type PaneInset = readonly [number, number, number, number];

/** The borders a pane is drawn with: `r` rounded corners, `s` square ones (single or heavy), and `n`
 * none at all — a bar or a footer is written without one. */
export type BorderKind = "r" | "s" | "n";

/** One pane or floating window, as the file writes it: the short fixed keys the Debug comments' skill
 * documents, and nothing for a field that says what a pane is by default. */
export interface EncodedPane {
  /** Its name: `list`, `pre`, `top`, `foot`, `help`, `remark`. */
  p: string;
  b: PaneBox;
  /** The border it was drawn with; absent for none. */
  bd?: BorderKind;
  /** The padding inside the border; absent when the content starts right inside it. */
  in?: PaneInset;
  /** The title on its top border. */
  t?: string;
  /** The content row the keys or the cursor are on. */
  cur?: number;
  /** The first content row on screen, in rows from the pane's first. */
  sc?: number;
  /** `1` when the pane wraps its lines, absent when it cuts them at its edge. */
  wrap?: 1;
  /** The visible rows, as data. A row index here is the key `cut` uses. */
  rows?: readonly PaneRow[];
  /** The full text of the rows a pane cut, by their index in `rows`. */
  cut?: Readonly<Record<number, string>>;
  /** The keys the pane offers, for the footer and the `?` box, which are written as their key set
   * rather than as the words they draw. */
  keys?: string;
}

/** Every kind of Screen the app has. A new Screen adds its kind here, and src/tui/keymap-doc.test.ts
 * then does not compile until it draws that Screen's `?` and names its whole-screen snapshot. */
type ScreenKind = "home" | "repo" | "item" | "local" | "search";

/** What one Screen gives a Debug comment: its entry in the `stack` — the kind it is, `s`, and the
 * fields that differ from their defaults — and the panes the last draw put on screen. */
export interface ScreenEncoding {
  stack: { s: ScreenKind } & Record<string, unknown>;
  panes: readonly EncodedPane[];
}

/** What a pane is drawn with, as the drawing code knows it: the shape of the pane itself, without the
 * rows its caller records after it. */
export interface PaneShape {
  bd?: BorderKind;
  in?: PaneInset;
  t?: string;
  cur?: number;
  sc?: number;
  wrap?: boolean;
  keys?: string;
}

/** A pane's box as the file writes it: its cells in the frame. */
export const boxOf = (rect: Rect): PaneBox => [rect.x, rect.y, rect.columns, rect.rows];

/**
 * One pane as the file writes it: the fields that say something, and nothing for the ones a pane is
 * by default — no border, no padding, no rows, no key set. The app writes its own chrome with this;
 * a Screen's panes come from `paneLog`.
 */
export function encodedPane(p: string, box: Rect, shape: PaneShape & { rows?: readonly PaneRow[]; cut?: Readonly<Record<number, string>> } = {}): EncodedPane {
  const rows = shape.rows ?? [];
  const cut = shape.cut ?? {};
  return {
    p,
    b: boxOf(box),
    ...(shape.bd === undefined || shape.bd === "n" ? {} : { bd: shape.bd }),
    ...(shape.in === undefined || shape.in.every((each) => each === 0) ? {} : { in: shape.in }),
    ...(shape.t ? { t: shape.t } : {}),
    ...(shape.cur === undefined ? {} : { cur: shape.cur }),
    ...(shape.sc ? { sc: shape.sc } : {}),
    ...(shape.wrap ? { wrap: 1 as const } : {}),
    ...(rows.length === 0 ? {} : { rows }),
    ...(Object.keys(cut).length === 0 ? {} : { cut }),
    ...(shape.keys ? { keys: shape.keys } : {}),
  };
}

/** What a screen tells the pane it is drawing, as it draws it: the pane's name, its box, and what
 * says around it what the rows cannot. */
export interface PaneSink {
  /** Starts a pane, before its rows are recorded: its name in the file, the box it was drawn in, and
   * its border, inset and title. */
  open(p: string, box: Rect, shape?: PaneShape): void;
  /** Records one visible line of the open pane, and its full text when the line was cut. */
  line(row: PaneRow, cut?: string): void;
  /** Says where the keys and the scroll of the open pane stand, once the draw knows. */
  at(where: { cur?: number; sc?: number; wrap?: boolean }): void;
}

/** The panes one Screen put on screen, recorded as it drew them, and handed to the app by the
 * Screen's `encode`. */
export interface PaneLog extends PaneSink {
  /** Forgets the last draw: a draw starts a fresh picture. */
  clear(): void;
  /** The panes of the last draw, in the order they were drawn. */
  panes(): readonly EncodedPane[];
}

/** A pane being recorded: its position, what it says of itself, and the rows that landed in it. */
interface Draft {
  p: string;
  box: Rect;
  shape: PaneShape;
  rows: PaneRow[];
  cut: Record<number, string>;
}

/** A log of what one Screen drew, as its panes and the rows in them. */
export function paneLog(): PaneLog {
  let drafts: Draft[] = [];
  let open: Draft | null = null;
  return {
    clear: () => {
      drafts = [];
      open = null;
    },
    open: (p, box, shape = {}) => {
      open = { p, box, shape, rows: [], cut: {} };
      drafts.push(open);
    },
    line: (row, cut) => {
      if (open === null) return;
      if (cut !== undefined && cut !== row) open.cut[open.rows.length] = cut;
      open.rows.push(row);
    },
    at: (where) => {
      if (open === null) return;
      const { cur, sc, wrap } = where;
      if (cur !== undefined) open.shape = { ...open.shape, cur };
      if (sc !== undefined) open.shape = { ...open.shape, sc };
      if (wrap) open.shape = { ...open.shape, wrap };
    },
    panes: () => drafts.map((draft) => encodedPane(draft.p, draft.box, { ...draft.shape, rows: draft.rows, cut: draft.cut })),
  };
}

/** What a Mark's codes read off a row: an Item's own fields, and a PR's flags when it is one. */
interface MarkRow {
  item: Pick<Item, "kind" | "state" | "isDraft">;
  pr: Pick<ListedPR, "isDraft" | "checks" | "reviewDecision" | "copilot"> | null;
}

/**
 * The Mark codes a Debug comment writes instead of the icons a list draws: an Item's state, its PR's
 * review, checks and Copilot Verdict, read off the domain's own marks (src/marks.ts) rather than the
 * glyphs a row rendered. A state is `o` open, `d` draft, `m` merged, `c` closed; a review `rv=ap`,
 * `rv=ch`, `rv=rq`; checks `ci✓`, `ci✗`, `ci•`; Copilot `cv=ok`, `cv=look`, `cv=chg`.
 */
export function markCodes(row: MarkRow): string {
  const { item, pr } = row;
  const codes: string[] = [];
  const state = STATE_CODE[itemMark(item).key];
  if (state) codes.push(state);
  const review = pr === null ? null : reviewMark(pr);
  const reviewed = review === null ? undefined : REVIEW_CODE[review.key];
  if (reviewed) codes.push(`rv=${reviewed}`);
  const checks = pr === null ? null : checksMark(pr.checks);
  const checked = checks === null ? undefined : CHECKS_CODE[checks.tone];
  if (checked) codes.push(`ci${checked}`);
  // A Verdict asked for and not yet given has no code of its own: the review it waits for says it.
  const copilot = pr === null ? null : copilotMark(pr.copilot);
  const verdict = copilot === null ? undefined : COPILOT_CODE[copilot.tone];
  if (verdict) codes.push(`cv=${verdict}`);
  return codes.join(" ");
}

/** An Item's state as its code, read off the mark's key: a PR and an open Issue are both open. */
const STATE_CODE: Readonly<Record<string, string>> = {
  "pull-request": "o",
  "issue-opened": "o",
  "pull-request-draft": "d",
  merged: "m",
  "pull-request-closed": "c",
  "issue-closed": "c",
};

/** A review decision as its code, read off the mark's key. */
const REVIEW_CODE: Readonly<Record<string, string>> = {
  approved: "ap",
  "changes-requested": "ch",
  "review-required": "rq",
};

/** The checks state as its code, read off the mark's tone: passing, failing, running. */
const CHECKS_CODE: Readonly<Record<string, string>> = { ok: "✓", bad: "✗", wait: "•" };

/** A Copilot Verdict as its code, read off the mark's tone: recommended, a closer look, changes. */
const COPILOT_CODE: Readonly<Record<string, string>> = { ok: "ok", merged: "look", wait: "chg" };

/** A key set, written as one string: the shortcuts a footer or a `?` box offers, in the order it
 * offers them. */
export const keySet = (shortcuts: readonly string[]): string => shortcuts.join(" ");

/** The keys a footer's words offer: the shortcut each ` · ` entry starts with, so `j/k move · enter
 * open · ? all keys` reads `j/k enter ?` and the words the footer draws never land in the file. The
 * shortcut is the entry's first word whole: `j/k` is the one key the footer offers, and splitting it
 * would cut a key that has a slash in its name as readily as one that offers two. */
export const keysOf = (words: string): string => keySet(words.split(" · ").map((each) => each.split(" ")[0] ?? ""));
