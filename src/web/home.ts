// Home: the owner's In-flight PRs, one section per Tracked Repository, read from the cache.
// A repository without a cached listing gets a skeleton that the server replaces once the
// poller has fetched it (see server.ts).

import type { ChecksState, ListedPR, RepoItems, ReviewDecision } from "../github/index.ts";
import type { Cached } from "../store/index.ts";
import { copilotSlot } from "./copilot.ts";
import { APPROVED_ICON, CHANGES_ICON, CHECKS_ICON, PR_DRAFT_ICON, PR_ICON, REVIEW_ICON } from "./icons.ts";
import { esc, itemHref, repoHref } from "./layout.ts";

/** "3d ago" style age; the full timestamp stays in the title attribute. */
export function ago(iso: string, now: number): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (Number.isNaN(minutes)) return "";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h ago`;
  const days = Math.round(minutes / (60 * 24));
  return days < 60 ? `${days}d ago` : `${Math.round(days / 30)}mo ago`;
}

const REVIEW_FLAG: Record<ReviewDecision, { icon: string; tone: string; label: string }> = {
  APPROVED: { icon: APPROVED_ICON, tone: "ok", label: "Review: approved" },
  CHANGES_REQUESTED: { icon: CHANGES_ICON, tone: "bad", label: "Review: changes requested" },
  REVIEW_REQUIRED: { icon: REVIEW_ICON, tone: "off", label: "Review: needed" },
};

const CHECKS_FLAG: Record<ChecksState, { tone: string; label: string }> = {
  SUCCESS: { tone: "ok", label: "Checks: passing" },
  FAILURE: { tone: "bad", label: "Checks: failing" },
  PENDING: { tone: "wait", label: "Checks: running" },
};

const flag = (tone: string, label: string, icon: string): string =>
  `<span class="pr-flag ${tone}" title="${esc(label)}" role="img" aria-label="${esc(label)}">${icon}</span>`;

const EMPTY_FLAG = `<span class="pr-flag" aria-hidden="true"></span>`;

/** A PR's review flag: an undecided PR needs a review even when the repository asks for none,
 * which GitHub reports as no decision at all. A draft waits for nothing: it carries no flag. */
function reviewFlagOf(pr: ListedPR): { icon: string; tone: string; label: string } | null {
  if (pr.isDraft) return null;
  return pr.reviewDecision ? REVIEW_FLAG[pr.reviewDecision] : REVIEW_FLAG.REVIEW_REQUIRED;
}

/** Review decision, checks and Copilot in fixed slots, so the column keeps its width; an absent flag is an empty slot. */
export function flags(pr: ListedPR): string {
  const review = reviewFlagOf(pr);
  const checks = pr.checks && CHECKS_FLAG[pr.checks];
  const copilot = copilotSlot({ repo: pr.repo, number: pr.number, isDraft: pr.isDraft, own: pr.inFlight, copilot: pr.copilot });
  const slots = [
    review ? flag(review.tone, review.label, review.icon) : EMPTY_FLAG,
    checks ? flag(checks.tone, checks.label, CHECKS_ICON) : EMPTY_FLAG,
    copilot,
  ];
  return `<span class="pr-flags">${slots.join("")}</span>`;
}

/** One In-flight PR as one row. The title is the only link, so it takes focus first and carries the hover card. */
function prRow(pr: ListedPR, now: number): string {
  const state = pr.isDraft ? "draft" : `state-${pr.state.toLowerCase()}`;
  return `<div class="pr-row"><span class="pr-icon ${state}">${pr.isDraft ? PR_DRAFT_ICON : PR_ICON}</span><span class="pr-num">#${pr.number}</span>
    <a class="pr-title item-ref" href="${esc(itemHref(pr.repo, pr.number))}" data-gh-item="${esc(`${pr.repo}#${pr.number}`)}">${esc(pr.title)}</a>
    ${flags(pr)}<time class="pr-updated" datetime="${esc(pr.updatedAt)}" title="${esc(pr.updatedAt)}">${esc(ago(pr.updatedAt, now))}</time></div>`;
}

const sectionOpen = (repo: string): string => `<section class="repo-group" data-repo="${esc(repo)}">`;

/** What stands in for a repository that has no cached listing yet. */
export const skeletonSection = (repo: string): string =>
  `${sectionOpen(repo)}<div class="skel head"></div><div class="skel"></div><div class="skel w60"></div></section>`;

/**
 * One Tracked Repository: its name, its way out, its In-flight PRs, and the poller's last
 * error for it. A repository with nothing to show and no error is hidden: the empty string.
 */
export function repoSection(repo: string, cached: Cached<RepoItems> | null, error: string | null, now: number): string {
  const inFlight = cached?.value.openPRs.filter((pr) => pr.inFlight) ?? [];
  if (!inFlight.length && !error) return "";
  const name = cached?.value.repo ?? repo;
  const url = cached?.value.url ?? `https://github.com/${repo}`;
  return `${sectionOpen(repo)}<h2><a href="${esc(repoHref(name))}">${esc(name)}</a>
    <a class="gh" href="${esc(url)}" target="_blank" rel="noreferrer">↗ GitHub</a></h2>
    ${inFlight.map((pr) => prRow(pr, now)).join("")}
    ${error ? `<p class="repo-error">could not refresh: ${esc(error)}</p>` : ""}</section>`;
}

/** What Home says when no repository has a section. */
export function emptyMessage(tracked: number): string {
  return tracked
    ? "No In-flight PRs in any Tracked Repository."
    : "No Tracked Repositories yet. Add one with <code>bun src/main.ts track owner/name</code>.";
}

export const homeContent = (sections: string, empty: string): string =>
  `<section id="inflight">${sections}</section>\n<p class="muted" id="home-empty">${empty}</p>`;
