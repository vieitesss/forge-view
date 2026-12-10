// The octicons and colours the TUI draws, the same ones the website draws (src/web/icons.ts,
// src/web/styles.ts): a state or a flag looks the same in either front end. Each is one Nerd Font
// glyph, which a terminal with a Nerd Font shows in a single cell.

import {
  groupOfCheck,
  isDraft,
  type CheckGroup,
  type CheckRun,
  type ChecksState,
  type CopilotStatus,
  type Item,
  type ListedPR,
  type Review,
  type ReviewDecision,
} from "../github/index.ts";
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

/** An octicon with the colour it is drawn in, and the word the Preview says for it. */
export interface Mark {
  glyph: string;
  tone: Tone;
  word: string;
}

/** An Item's state as the icon it is drawn with, the colour, and its word: the list's row 1 and the Preview's head. */
export function itemMark(item: Pick<Item, "kind" | "state" | "isDraft">): Mark {
  if (item.kind === "issue") {
    return item.state === "OPEN"
      ? { glyph: NF.issueOpened, tone: "ok", word: "open" }
      : { glyph: NF.issueClosed, tone: "bad", word: "closed" };
  }
  if (isDraft(item)) return { glyph: NF.pullRequestDraft, tone: "muted", word: "draft" };
  if (item.state === "MERGED") return { glyph: NF.merged, tone: "merged", word: "merged" };
  if (item.state === "CLOSED") return { glyph: NF.pullRequestClosed, tone: "bad", word: "closed" };
  return { glyph: NF.pullRequest, tone: "ok", word: "open" };
}

const REVIEW_MARK: Record<ReviewDecision, Mark> = {
  APPROVED: { glyph: NF.approved, tone: "ok", word: "approved" },
  CHANGES_REQUESTED: { glyph: NF.changes, tone: "bad", word: "changes requested" },
  REVIEW_REQUIRED: { glyph: NF.review, tone: "muted", word: "review needed" },
};

/** A PR's review flag: an undecided PR needs a review even when the repository asks for none. A
 * draft waits for nothing, so it carries no flag. */
export function reviewMark(pr: Pick<ListedPR, "isDraft" | "reviewDecision">): Mark | null {
  if (pr.isDraft) return null;
  return REVIEW_MARK[pr.reviewDecision ?? "REVIEW_REQUIRED"] ?? null;
}

/** A review's own state as the mark its History entry leads with: approved and changes requested
 * keep their flags' marks, and the states no flag names wear the muted review mark. */
export function reviewStateMark(state: Review["state"]): Mark {
  if (state === "APPROVED") return REVIEW_MARK.APPROVED;
  if (state === "CHANGES_REQUESTED") return REVIEW_MARK.CHANGES_REQUESTED;
  return REVIEW_MARK.REVIEW_REQUIRED;
}

const CHECKS_MARK: Record<ChecksState, Mark> = {
  SUCCESS: { glyph: NF.dot, tone: "ok", word: "checks passing" },
  FAILURE: { glyph: NF.dot, tone: "bad", word: "checks failing" },
  PENDING: { glyph: NF.dot, tone: "wait", word: "checks running" },
};

/** A PR's checks flag; null when GitHub reported no checks at all. */
export const checksMark = (checks: ChecksState | null): Mark | null => (checks ? (CHECKS_MARK[checks] ?? null) : null);

/** A PR's Copilot Verdict, or the review it is waiting for; null when GitHub was not asked. */
export function copilotMark(copilot: CopilotStatus | null): Mark | null {
  if (!copilot) return null;
  if (copilot.pending) return { glyph: NF.copilot, tone: "muted", word: "review pending" };
  switch (copilot.verdict) {
    case "green":
      return { glyph: NF.copilot, tone: "ok", word: "Approval recommended" };
    case "blue":
      return { glyph: NF.copilot, tone: "merged", word: "Needs a closer look" };
    case "yellow":
      return { glyph: NF.copilot, tone: "wait", word: "Changes recommended" };
    default:
      return null;
  }
}

/**
 * A row's three flag slots, in their fixed order — review, checks, Copilot — with null where a PR
 * has no flag. Three slots every time, so every row draws the same shape.
 */
export const flagSlots = (
  pr: Pick<ListedPR, "isDraft" | "reviewDecision" | "checks" | "copilot">,
): Array<Mark | null> => [reviewMark(pr), checksMark(pr.checks), copilotMark(pr.copilot)];

/**
 * A PR's checks flag as words: its counts when the caller holds the runs, as `1/4 checks failing`,
 * and the state's word alone when it does not, since only a read of the PR counts its checks.
 */
const checksWord = (state: ChecksState | null, runs: readonly CheckRun[] | null): Mark | null => {
  if (runs === null) return checksMark(state);
  if (!runs.length) return null;
  const counts: Record<CheckGroup, number> = { failing: 0, pending: 0, success: 0 };
  for (const check of runs) counts[groupOfCheck(check)]++;
  const overall: CheckGroup = counts.failing ? "failing" : counts.pending ? "pending" : "success";
  const mark = checksMark(overall === "failing" ? "FAILURE" : overall === "pending" ? "PENDING" : "SUCCESS");
  if (!mark) return null;
  const counted = overall === "success" ? runs.length : counts[overall];
  return { ...mark, word: `${counted}/${runs.length} ${mark.word}` };
};

/**
 * A PR's flags in the words every screen says them in — the review, the checks, Copilot's Verdict —
 * in the order a row draws them. `runs` is the PR's checks when the caller holds them, as the Item's
 * page does and a Preview does once the store has cached its detail; null when it holds none.
 */
export const flagWords = (
  pr: Pick<ListedPR, "isDraft" | "reviewDecision" | "checks" | "copilot">,
  runs: readonly CheckRun[] | null = null,
): Mark[] =>
  [reviewMark(pr), checksWord(pr.checks, runs), copilotMark(pr.copilot)].filter((mark): mark is Mark => mark !== null);
