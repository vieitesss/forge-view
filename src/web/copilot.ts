// Copilot's one icon on a PR: what its latest Verdict said, whether a review request is
// pending, and the button that asks for another. Server-side HTML; the click is
// `client/copilot.ts`'s. A request is a write, so the server checks the Allowlist before
// anything here is ever clickable. What Copilot said is `src/marks.ts`'s; whether the icon is a
// button, and when it is disabled, is this module's.

import type { CopilotStatus, ItemState } from "../github/index.ts";
import { copilotMark, type Tone } from "../marks.ts";
import { COPILOT_ICON, MARK_ICON } from "./icons.ts";
import { html, type SafeHtml } from "./html.ts";

/** The class a tone is drawn in: Copilot's colours are named after the Verdicts that wear them. */
const TONE_CLASS: Record<Tone, string> = {
  ok: "green",
  merged: "blue",
  wait: "yellow",
  muted: "pending",
  bad: "bad",
};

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
const iconSlot = (className: string, label: string, icon: SafeHtml): SafeHtml =>
  html`<span class="pr-copilot"><span class="${className}" role="img" title="${label}" aria-label="${label}">${icon}</span></span>`;

/**
 * The icon in its fixed slot. A pending request outranks a Verdict: the newer review is the
 * one about to land, so the icon says pending and the button waits. A PR is clickable
 * whenever it is not pending, including one that already has a Verdict (a new review can be
 * asked for); the owner's own drafts are not clickable at all, and say nothing when Copilot
 * has said nothing. Nor is a merged or closed PR: Copilot loses its status once the PR is
 * merged, so a click would ask for a review of something already done.
 */
export function copilotSlot(subject: CopilotSubject): SafeHtml {
  const mark = copilotMark(subject.copilot);
  const icon = mark ? MARK_ICON[mark.key] : COPILOT_ICON;
  const label = mark ? mark.label : REQUEST_LABEL;
  const className = mark ? `copilot ${TONE_CLASS[mark.tone]}` : "copilot";

  if (subject.state !== "OPEN" || (subject.own && subject.isDraft)) {
    return mark ? iconSlot(className, label, icon) : EMPTY_SLOT;
  }

  const disabled = (subject.copilot?.pending ?? false) && html` disabled`;
  return html`<span class="pr-copilot"><button class="${className}" type="button" data-copilot="${`${subject.repo}#${subject.number}`}" title="${label}" aria-label="${label}"${disabled}>${icon}</button></span>`;
}
