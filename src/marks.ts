// The domain's states and flags as one vocabulary, with no drawing: an Item's state, the review
// decision, the checks state, Copilot's Verdict and a review's own state, each one a Mark. The TUI
// draws a Mark's key, colours its tone and says its word (src/tui/icons.ts); the CLI prints its
// label. Neither one decides what a mark means.

import { groupOfCheck, isDraft, type CheckGroup, type CheckRun, type ChecksState, type CopilotStatus, type CopilotVerdict, type Item, type ListedPR, type Review, type ReviewDecision } from "./github/index.ts";

/** The colours a state or a flag is drawn in: the roles the TUI's palette names. */
export type Tone = "ok" | "bad" | "wait" | "merged" | "muted";

/**
 * Which drawing the TUI gives a mark: the octicon's name, drawn as its `NF` glyph (src/tui/icons.ts).
 */
export type MarkKey =
  | "pull-request"
  | "pull-request-draft"
  | "pull-request-closed"
  | "merged"
  | "issue-opened"
  | "issue-closed"
  | "approved"
  | "changes-requested"
  | "review-required"
  | "checks"
  | "copilot"
  | "pinned"
  | "uncommitted";

/** One domain fact as it is said: the drawing its key names, the tone it is drawn in, the word the
 * TUI prints and the label the CLI and the Item's header print. */
export interface Mark {
  key: MarkKey;
  tone: Tone;
  word: string;
  label: string;
}

const REVIEW_MARK: Record<ReviewDecision, Mark> = {
  APPROVED: { key: "approved", tone: "ok", word: "approved", label: "Review: approved" },
  CHANGES_REQUESTED: { key: "changes-requested", tone: "bad", word: "changes requested", label: "Review: changes requested" },
  REVIEW_REQUIRED: { key: "review-required", tone: "muted", word: "review needed", label: "Review: needed" },
};

/** A PR's review flag: an undecided PR needs a review even when the repository asks for none, which
 * GitHub reports as no decision at all. A draft waits for nothing, so it carries no flag; neither
 * does a decision this code does not know. */
export function reviewMark(pr: Pick<ListedPR, "isDraft" | "reviewDecision">): Mark | null {
  if (pr.isDraft) return null;
  return REVIEW_MARK[pr.reviewDecision ?? "REVIEW_REQUIRED"] ?? null;
}

/** An Item's state as its mark: an issue's open or closed dot, or the PR's draft, merged, closed or
 * open octicon. Its word is the badge text, and its label names the kind too, so a
 * bare state never has to stand for the kind. */
export function itemMark(item: Pick<Item, "kind" | "state" | "isDraft">): Mark {
  const kind = item.kind === "pr" ? "pull request" : "issue";
  const state = (key: MarkKey, tone: Tone, word: string): Mark => {
    const label = `${word.charAt(0).toUpperCase()}${word.slice(1)} ${kind}`;
    return { key, tone, word, label };
  };
  if (item.kind === "issue") {
    return item.state === "OPEN" ? state("issue-opened", "ok", "open") : state("issue-closed", "bad", "closed");
  }
  if (isDraft(item)) return state("pull-request-draft", "muted", "draft");
  if (item.state === "MERGED") return state("merged", "merged", "merged");
  if (item.state === "CLOSED") return state("pull-request-closed", "bad", "closed");
  return state("pull-request", "ok", "open");
}

/** A review's own state as the mark its History entry leads with: approved and changes requested keep
 * their flags' marks, and the states no flag names wear the muted review mark. */
export function reviewStateMark(state: Review["state"]): Mark {
  if (state === "APPROVED") return REVIEW_MARK.APPROVED;
  if (state === "CHANGES_REQUESTED") return REVIEW_MARK.CHANGES_REQUESTED;
  return REVIEW_MARK.REVIEW_REQUIRED;
}

const CHECKS_MARK: Record<ChecksState, Mark> = {
  SUCCESS: { key: "checks", tone: "ok", word: "checks passing", label: "Checks: passing" },
  FAILURE: { key: "checks", tone: "bad", word: "checks failing", label: "Checks: failing" },
  PENDING: { key: "checks", tone: "wait", word: "checks running", label: "Checks: running" },
};

/** What a PR's check runs say together, and how many of them say it: the runs that fail outrank the
 * ones still running. Null when there are none. */
export function groupOfRuns(runs: readonly CheckRun[]): { group: CheckGroup; count: number } | null {
  if (runs.length === 0) return null;
  const counts: Record<CheckGroup, number> = { failing: 0, pending: 0, success: 0 };
  for (const check of runs) counts[groupOfCheck(check)]++;
  const group: CheckGroup = counts.failing ? "failing" : counts.pending ? "pending" : "success";
  return { group, count: counts[group] };
}

/**
 * A PR's checks flag; null when GitHub reported no checks at all. `runs` is the PR's checks when the
 * caller holds them, as the Item's page does and a Preview does once the store has cached its
 * detail: the runs that fail outrank the ones still running, and the word counts the group that wins
 * over the runs it counted, as `1/4 checks failing`. That counted mark carries both wordings: the
 * TUI's word (`1/4 checks running`) and the label (`1/4 checks pending`), which is the one the
 * Item's header prints. Null when the caller holds none of the runs.
 */
export function checksMark(checks: ChecksState | null, runs: readonly CheckRun[] | null = null): Mark | null {
  if (runs === null) return checks ? (CHECKS_MARK[checks] ?? null) : null;
  const overall = groupOfRuns(runs);
  if (overall === null) return null;
  const { group, count } = overall;
  const base = CHECKS_MARK[group === "failing" ? "FAILURE" : group === "pending" ? "PENDING" : "SUCCESS"];
  return { ...base, word: `${count}/${runs.length} ${base.word}`, label: `${count}/${runs.length} checks ${GROUP_WORD[group]}` };
}

/** The label's word for a counted group: the Item's header says `1/4 checks pending`, where the
 * TUI's word for the same count says the checks are running. */
const GROUP_WORD: Record<CheckGroup, string> = { failing: "failing", pending: "pending", success: "passing" };

const COPILOT_MARK: Record<CopilotVerdict, Mark> = {
  green: { key: "copilot", tone: "ok", word: "Approval recommended", label: "Copilot: Approval recommended" },
  blue: { key: "copilot", tone: "merged", word: "Needs a closer look", label: "Copilot: Needs a closer look" },
  yellow: { key: "copilot", tone: "wait", word: "Changes recommended", label: "Copilot: Changes recommended" },
};

/**
 * A PR's Copilot Verdict, or the review it is waiting for; null when GitHub was not asked. A pending
 * request outranks a Verdict: the newer review is the one about to land.
 */
export function copilotMark(copilot: CopilotStatus | null): Mark | null {
  if (!copilot) return null;
  if (copilot.pending) return { key: "copilot", tone: "muted", word: "review pending", label: "Copilot: review pending" };
  return copilot.verdict ? (COPILOT_MARK[copilot.verdict] ?? null) : null;
}

/** A Pinned Issue's mark: the TUI's lists draw the pin from its `key` and `tone`
 * (src/tui/item-list.ts); nothing prints this `word` or `label`. */
export const PINNED_MARK: Mark = { key: "pinned", tone: "muted", word: "pinned", label: "Pinned" };

/** A Local branch's mark when it has uncommitted changes: Home draws the changes glyph. */
export const UNCOMMITTED_MARK: Mark = { key: "uncommitted", tone: "wait", word: "uncommitted", label: "Uncommitted changes" };

/** The states GitHub reports, in the words the TUI and the CLI print. A state GitHub adds later falls
 * back to its own words, so an unknown one never prints an empty line. */
const REVIEW_STATE: Record<string, string> = {
  approved: "approved",
  changes_requested: "changes requested",
  commented: "commented",
  dismissed: "dismissed",
  pending: "pending",
};

/** A review's state in the words a page prints; the class where it is drawn is that page's. */
export function reviewState(state: Review["state"]): string {
  const key = state.toLowerCase();
  return REVIEW_STATE[key] ?? key.replaceAll("_", " ");
}
