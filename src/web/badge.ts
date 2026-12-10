// The Item's kind and state as one badge: the octicon for what it is — an issue, or a PR in its
// draft, open, merged or closed state — and the word that names it. The Item page's head, the
// skeleton it waits behind and the hover card all draw this badge, so all three say the kind. What
// the state means is `src/marks.ts`'s; this module only draws it.

import type { Item } from "../github/types.ts";
import { itemMark } from "../marks.ts";
import { html, type SafeHtml } from "./html.ts";
import { MARK_ICON } from "./icons.ts";

/** The part of an Item the badge reads. */
type Badged = Pick<Item, "kind" | "state" | "isDraft">;

/** The Item's own mark: an issue's dot, or the octicon of the PR state it is in. */
export const itemIcon = (item: Badged): SafeHtml => MARK_ICON[itemMark(item).key];

/** The class that colours an Item's mark wherever it is drawn, the badge included: one spelling of draft. */
export const itemStateClass = (item: Badged): string => `state-${itemMark(item).word}`;

/** The badge itself: a PR is a "pull request" so that a bare state never has to stand for the kind. */
export const itemBadge = (item: Badged): SafeHtml => {
  const mark = itemMark(item);
  return html`<span class="badge ${itemStateClass(item)}" role="img" title="${mark.label}" aria-label="${mark.label}">${MARK_ICON[mark.key]}${mark.word}</span>`;
};
