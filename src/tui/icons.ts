// The octicons and colours the TUI draws for a state or a flag. What each one means is
// src/marks.ts's, which names a mark's octicon and its tone; this module draws it. Each is one Nerd
// Font glyph, which a terminal with a Nerd Font shows in a single cell.

import type { CheckRun, Item, ListedPR } from "../github/index.ts";
import { checksMark, copilotMark, itemMark, reviewMark, type Mark, type MarkKey, type Tone } from "../marks.ts";
import type { Store } from "../store/index.ts";

/**
 * The octicons' code points, as the Nerd Fonts project assigns them (`nf-oct-*`), and one codicon's,
 * `tab`. Their glyphs live in the private use area, so a terminal without a Nerd Font shows a
 * missing-glyph box.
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
  pin: "\uF435",
  sync: "\uF46A",
  alert: "\uF421",
  /** A codicon, `nf-cod-chevron_right`: the mark a tab character draws as in the Diff. */
  tab: "\uEAB6",
} as const;

/** The two fold markers a list draws before a line that opens or closes, on every screen that folds. */
export const FOLD = { open: "▾", closed: "▸" } as const;

/** What a line that wraps onto the row under it opens that row with, in the block's first column:
 * the Diff's marker column and a body's fenced blocks draw the same mark. */
export const CONTINUED = "↳";

/** A mark from src/marks.ts as the TUI draws it: the NF glyph its key names, the colour its tone
 * names, and the word the Preview says for it. */
export interface Drawn {
  glyph: string;
  tone: Tone;
  word: string;
}

/** The NF glyph each mark key draws: the octicon GitHub draws for the same key. */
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
  pinned: NF.pin,
  uncommitted: NF.changes,
};

/** A mark as this front end draws it, or null when the caller holds no mark to draw. */
export function drawn(mark: Mark): Drawn;
export function drawn(mark: Mark | null): Drawn | null;
export function drawn(mark: Mark | null): Drawn | null {
  return mark ? { glyph: GLYPH[mark.key], tone: mark.tone, word: mark.word } : null;
}

/**
 * A row's three flag slots, in their fixed order — review, checks, Copilot — with null where a PR
 * has no flag. Three slots every time, so every row draws the same shape.
 */
export const flagSlots = (
  pr: Pick<ListedPR, "isDraft" | "reviewDecision" | "checks" | "copilot">,
): Array<Drawn | null> => [reviewMark(pr), checksMark(pr.checks), copilotMark(pr.copilot)].map((mark) => drawn(mark));

/**
 * A PR's flags in the words every screen says them in — the review, the checks, Copilot's Verdict —
 * in the order a row draws them. `runs` is the PR's checks when they may be counted; null when only
 * their state is said (`PullRequestFlags.runs`).
 */
export const flagWords = (
  pr: Pick<ListedPR, "isDraft" | "reviewDecision" | "checks" | "copilot">,
  runs: readonly CheckRun[] | null = null,
): Drawn[] =>
  [reviewMark(pr), checksMark(pr.checks, runs), copilotMark(pr.copilot)]
    .map((mark) => drawn(mark))
    .filter((mark): mark is Drawn => mark !== null);

/**
 * An Item's state mark and its flag words, as the Preview and the Item page's header say them. A PR's
 * draft status and flags come together from the cache row fetched last (`Store.pullRequestFlags`),
 * whichever row `item` was read from. An Issue has no flags.
 */
export function stateAndFlags(store: Pick<Store, "pullRequestFlags">, item: Item): { mark: Drawn; flags: Drawn[] } {
  if (item.kind !== "pr") return { mark: drawn(itemMark(item)), flags: [] };
  const said = store.pullRequestFlags(item.repo, item.number) ?? { isDraft: item.isDraft, reviewDecision: null, checks: null, copilot: null, runs: null };
  return { mark: drawn(itemMark({ ...item, isDraft: said.isDraft })), flags: flagWords(said, said.runs) };
}
