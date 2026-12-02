// A PR's review decision as one flag: Home's PR rows and the Item header both draw it, so the
// icon, the tone and the words are the same on either page.

import type { ReviewDecision } from "../github/index.ts";
import { html, type SafeHtml } from "./html.ts";
import { APPROVED_ICON, CHANGES_ICON, REVIEW_ICON } from "./icons.ts";

/** The flag's one shape: a titled icon, coloured by its tone. */
export const flag = (tone: string, label: string, icon: SafeHtml): SafeHtml =>
  html`<span class="pr-flag ${tone}" title="${label}" role="img" aria-label="${label}">${icon}</span>`;

export const REVIEW_FLAG: Record<ReviewDecision, { icon: SafeHtml; tone: string; label: string }> = {
  APPROVED: { icon: APPROVED_ICON, tone: "ok", label: "Review: approved" },
  CHANGES_REQUESTED: { icon: CHANGES_ICON, tone: "bad", label: "Review: changes requested" },
  REVIEW_REQUIRED: { icon: REVIEW_ICON, tone: "off", label: "Review: needed" },
};

/** A PR's review flag: an undecided PR needs a review even when the repository asks for none,
 * which GitHub reports as no decision at all. A draft waits for nothing: it carries no flag. */
export function reviewFlag(pr: { isDraft: boolean; reviewDecision: ReviewDecision | null }): {
  icon: SafeHtml;
  tone: string;
  label: string;
} | null {
  if (pr.isDraft) return null;
  return pr.reviewDecision ? REVIEW_FLAG[pr.reviewDecision] : REVIEW_FLAG.REVIEW_REQUIRED;
}
