// The Item's kind and state as one badge: the octicon for what it is — an issue, or a PR in its
// draft, open, merged or closed state — and the word that names it. The Item page's head, the
// skeleton it waits behind and the hover card all draw this badge, so all three say the kind.

import type { Item } from "../github/types.ts";
import { html, type SafeHtml } from "./html.ts";
import { ISSUE_CLOSED_ICON, ISSUE_ICON, MERGED_ICON, PR_CLOSED_ICON, PR_DRAFT_ICON, PR_ICON } from "./icons.ts";

/** The part of an Item the badge reads. */
type Badged = Pick<Item, "kind" | "state" | "isDraft">;

/**
 * A PR GitHub still calls a draft: draft applies only while the PR is open, because a draft closed
 * without merging is a closed PR to GitHub, and its pages and rows say closed.
 */
export const isDraftPr = (item: Badged): boolean => item.kind === "pr" && item.state === "OPEN" && item.isDraft;

/** The Item's own mark: an issue's dot, or the octicon of the PR state it is in. */
export const itemIcon = (item: Badged): SafeHtml => {
  if (item.kind === "issue") return item.state === "OPEN" ? ISSUE_ICON : ISSUE_CLOSED_ICON;
  if (isDraftPr(item)) return PR_DRAFT_ICON;
  if (item.state === "MERGED") return MERGED_ICON;
  return item.state === "CLOSED" ? PR_CLOSED_ICON : PR_ICON;
};

/** The word the badge says, and the class that colours it: a draft PR is "draft", everything else its state. */
const badgeWord = (item: Badged): string => (isDraftPr(item) ? "draft" : item.state.toLowerCase());

/** The class that colours an Item's mark wherever it is drawn, the badge included: one spelling of draft. */
export const itemStateClass = (item: Badged): string => `state-${badgeWord(item)}`;

/** The badge itself: a PR is a "pull request" so that a bare state never has to stand for the kind. */
export const itemBadge = (item: Badged): SafeHtml => {
  const word = badgeWord(item);
  const label = `${word.charAt(0).toUpperCase()}${word.slice(1)} ${item.kind === "pr" ? "pull request" : "issue"}`;
  return html`<span class="badge ${itemStateClass(item)}" role="img" title="${label}" aria-label="${label}">${itemIcon(item)}${word}</span>`;
};
