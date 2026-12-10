// The octicons and colours the TUI draws, the same ones the website draws (src/web/icons.ts,
// src/web/styles.ts): a state or a flag looks the same in either front end. What each one means is
// src/marks.ts's, which names a mark's octicon and its tone; this module draws it. Each is one Nerd
// Font glyph, which a terminal with a Nerd Font shows in a single cell.

import { type CheckRun, type ChecksState, type CopilotStatus, type Item, type ListedPR, type Review } from "../github/index.ts";
import {
  checksMark as checksMeaning,
  copilotMark as copilotMeaning,
  itemMark as itemMeaning,
  reviewMark as reviewMeaning,
  reviewStateMark as reviewStateMeaning,
  type Mark as MarkMeaning,
  type MarkKey,
} from "../marks.ts";
import type { Tone } from "./palette.ts";

/**
 * The octicons' code points, as the Nerd Fonts project assigns them (`nf-oct-*`). Their glyphs
 * live in the private use area, so a terminal without a Nerd Font shows a missing-glyph box.
 */
export const NF = {
  pullRequest: "\uF407",
  pullRequestDraft: "\uF4DD",
  pullRequestClosed: "\uF4DC",
  merged: "\uF419",
  issueOpened: "\uF41B",
  issueClosed: "\uF41D",
  repo: "\uF401",
  approved: "\uF49E",
  changes: "\uF4D2",
  review: "\uF441",
  commit: "\uF417",
  comment: "\uF41F",
  thread: "\uF442",
  dot: "\uF444",
  copilot: "\uF4B8",
  sync: "\uF46A",
  alert: "\uF421",
} as const;

/** The two fold markers a list draws before a line that opens or closes, on every screen that folds. */
export const FOLD = { open: "▾", closed: "▸" } as const;

/** Which colour a state or a flag is drawn in: the roles the palette names (src/tui/palette.ts). */
export type { Tone };

/** A mark from src/marks.ts as the TUI draws it: the NF glyph its key names, the colour its tone
 * names, and the word the Preview says for it. */
export interface Mark {
  glyph: string;
  tone: Tone;
  word: string;
}

/** The NF glyph each mark key draws: the octicon the website's sprite draws for the same key. */
const GLYPH: Record<MarkKey, string> = {
  "pull-request": NF.pullRequest,
  "pull-request-draft": NF.pullRequestDraft,
  "pull-request-closed": NF.pullRequestClosed,
  merged: NF.merged,
  "issue-opened": NF.issueOpened,
  "issue-closed": NF.issueClosed,
  approved: NF.approved,
  "changes-requested": NF.changes,
  "review-required": NF.review,
  checks: NF.dot,
  copilot: NF.copilot,
};

/** A mark as this front end draws it. */
const drawn = (mark: MarkMeaning): Mark => ({ glyph: GLYPH[mark.key], tone: mark.tone, word: mark.word });

/** An Item's state as the icon it is drawn with, the colour, and its word: the list's row 1 and the Preview's head. */
export const itemMark = (item: Pick<Item, "kind" | "state" | "isDraft">): Mark => drawn(itemMeaning(item));

/** A PR's review flag, when it has one: a draft carries none, and an undecided PR needs a review. */
export const reviewMark = (pr: Pick<ListedPR, "isDraft" | "reviewDecision">): Mark | null => {
  const mark = reviewMeaning(pr);
  return mark ? drawn(mark) : null;
};

/** A review's own state as the mark its History entry leads with. */
export const reviewStateMark = (state: Review["state"]): Mark => drawn(reviewStateMeaning(state));

/**
 * A PR's checks flag as this front end draws it, its word counting the runs the caller holds; null
 * when GitHub reported no checks at all.
 */
export const checksMark = (checks: ChecksState | null, runs: readonly CheckRun[] | null = null): Mark | null => {
  const mark = checksMeaning(checks, runs);
  return mark ? drawn(mark) : null;
};

/** A PR's Copilot Verdict, or the review it is waiting for; null when GitHub was not asked. */
export const copilotMark = (copilot: CopilotStatus | null): Mark | null => {
  const mark = copilotMeaning(copilot);
  return mark ? drawn(mark) : null;
};

/**
 * A row's three flag slots, in their fixed order — review, checks, Copilot — with null where a PR
 * has no flag. Three slots every time, so every row draws the same shape.
 */
export const flagSlots = (
  pr: Pick<ListedPR, "isDraft" | "reviewDecision" | "checks" | "copilot">,
): Array<Mark | null> => [reviewMark(pr), checksMark(pr.checks), copilotMark(pr.copilot)];

/**
 * A PR's flags in the words every screen says them in — the review, the checks, Copilot's Verdict —
 * in the order a row draws them. `runs` is the PR's checks when the caller holds them, as the Item's
 * page does and a Preview does once the store has cached its detail; null when it holds none.
 */
export const flagWords = (
  pr: Pick<ListedPR, "isDraft" | "reviewDecision" | "checks" | "copilot">,
  runs: readonly CheckRun[] | null = null,
): Mark[] =>
  [reviewMark(pr), checksMark(pr.checks, runs), copilotMark(pr.copilot)].filter((mark): mark is Mark => mark !== null);
