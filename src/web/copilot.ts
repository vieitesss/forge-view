// Copilot's one icon on a PR: what its latest Verdict said, whether a review request is
// pending, and the button that asks for another. Server-side HTML; the click is
// `client/copilot.ts`'s. A request is a write, so the server checks the Allowlist before
// anything here is ever clickable.

import type { CopilotStatus, CopilotVerdict, ItemState } from "../github/index.ts";
import { COPILOT_ICON } from "./icons.ts";
import { html, type SafeHtml } from "./html.ts";

/** GLOSSARY.md's three Verdicts, in the words the icon's title uses. */
const VERDICT_LABEL: Record<CopilotVerdict, string> = {
  green: "Copilot: Approval recommended",
  blue: "Copilot: Needs a closer look",
  yellow: "Copilot: Changes recommended",
};

export const PENDING_LABEL = "Copilot: review pending";
export const REQUEST_LABEL = "Request Copilot review";

/** One PR's Copilot icon: which Item it is, whether it is still open, whether the owner authored it as a draft, and what Copilot said. */
export interface CopilotSubject {
  repo: string;
  number: number;
  state: ItemState;
  isDraft: boolean;
  /** The owner authored this PR: asking Copilot to review their own draft is not offered. */
  own: boolean;
  copilot: CopilotStatus | null;
}

/** An empty slot, so the column of icons keeps its width on a PR that has nothing to show. */
const EMPTY_SLOT = html`<span class="pr-copilot" aria-hidden="true"></span>`;

/** The icon in its slot with no button: a status to show, nothing to ask for. */
const iconSlot = (className: string, label: string): SafeHtml =>
  html`<span class="pr-copilot"><span class="${className}" role="img" title="${label}" aria-label="${label}">${COPILOT_ICON}</span></span>`;

/**
 * The icon in its fixed slot. A pending request outranks a Verdict: the newer review is the
 * one about to land, so the icon says pending and the button waits. A PR is clickable
 * whenever it is not pending, including one that already has a Verdict (a new review can be
 * asked for); the owner's own drafts are not clickable at all, and say nothing when Copilot
 * has said nothing. Nor is a merged or closed PR: Copilot loses its status once the PR is
 * merged, so a click would ask for a review of something already done.
 */
export function copilotSlot(subject: CopilotSubject): SafeHtml {
  const { verdict, pending } = subject.copilot ?? { verdict: null, pending: false };
  const label = pending ? PENDING_LABEL : verdict ? VERDICT_LABEL[verdict] : REQUEST_LABEL;
  const tone = pending ? "pending" : (verdict ?? "");
  const className = `copilot${tone ? ` ${tone}` : ""}`;

  if (subject.state !== "OPEN" || (subject.own && subject.isDraft)) {
    return verdict || pending ? iconSlot(className, label) : EMPTY_SLOT;
  }

  const disabled = pending && html` disabled`;
  return html`<span class="pr-copilot"><button class="${className}" type="button" data-copilot="${`${subject.repo}#${subject.number}`}" title="${label}" aria-label="${label}"${disabled}>${COPILOT_ICON}</button></span>`;
}
