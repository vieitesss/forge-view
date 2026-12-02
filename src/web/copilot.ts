// Copilot's one icon on a PR: what its latest Verdict said, whether a review request is
// pending, and the button that asks for another. Server-side HTML; the click is
// `client/copilot.ts`'s. A request is a write, so the server checks the Allowlist before
// anything here is ever clickable.

import type { CopilotStatus, CopilotVerdict } from "../github/index.ts";
import { COPILOT_ICON } from "./icons.ts";
import { esc } from "./layout.ts";

/** GLOSSARY.md's three Verdicts, in the words the icon's title uses. */
const VERDICT_LABEL: Record<CopilotVerdict, string> = {
  green: "Copilot: Approval recommended",
  blue: "Copilot: Needs a closer look",
  yellow: "Copilot: Changes recommended",
};

export const PENDING_LABEL = "Copilot: review pending";
export const REQUEST_LABEL = "Request Copilot review";

/** One PR's Copilot icon: which Item it is, whether the owner authored it as a draft, and what Copilot said. */
export interface CopilotSubject {
  repo: string;
  number: number;
  isDraft: boolean;
  /** The owner authored this PR: asking Copilot to review their own draft is not offered. */
  own: boolean;
  copilot: CopilotStatus | null;
}

/** An empty slot, so the column of icons keeps its width on a PR that has nothing to show. */
const EMPTY_SLOT = `<span class="pr-copilot" aria-hidden="true"></span>`;

const attributes = (label: string): string => `title="${esc(label)}" aria-label="${esc(label)}"`;

/**
 * The icon in its fixed slot. A pending request outranks a Verdict: the newer review is the
 * one about to land, so the icon says pending and the button waits. A PR is clickable
 * whenever it is not pending, including one that already has a Verdict (a new review can be
 * asked for); the owner's own drafts are not clickable at all, and say nothing when Copilot
 * has said nothing.
 */
export function copilotSlot(subject: CopilotSubject): string {
  const { verdict, pending } = subject.copilot ?? { verdict: null, pending: false };
  const label = pending ? PENDING_LABEL : verdict ? VERDICT_LABEL[verdict] : REQUEST_LABEL;
  const tone = pending ? "pending" : (verdict ?? "");
  const className = `copilot${tone ? ` ${tone}` : ""}`;

  if (subject.own && subject.isDraft) {
    if (!verdict && !pending) return EMPTY_SLOT;
    return `<span class="pr-copilot"><span class="${className}" role="img" ${attributes(label)}>${COPILOT_ICON}</span></span>`;
  }

  const disabled = pending ? " disabled" : "";
  const id = esc(`${subject.repo}#${subject.number}`);
  return (
    `<span class="pr-copilot"><button class="${className}" type="button" data-copilot="${id}" ` +
    `${attributes(label)}${disabled}>${COPILOT_ICON}</button></span>`
  );
}
