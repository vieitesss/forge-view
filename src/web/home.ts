// The website's Home: the owner's In-flight PRs, one section per Tracked Repository, drawn as
// rows from what src/home.ts says they hold. A repository without a cached listing gets a
// skeleton that the server replaces once the poller has fetched it (see server.ts).

import type { ChecksState, Item, ListedPR } from "../github/index.ts";
import { NOTHING, TRACK_COMMAND, ago, type HomeSection } from "../home.ts";
import { itemIcon, itemStateClass } from "./badge.ts";
import { copilotSlot } from "./copilot.ts";
import { itemHref, repoHref } from "./hrefs.ts";
import { html, type Child, type SafeHtml } from "./html.ts";
import { CHECKS_ICON } from "./icons.ts";
import { flag, reviewFlag } from "./review.ts";

const CHECKS_FLAG: Record<ChecksState, { tone: string; label: string }> = {
  SUCCESS: { tone: "ok", label: "Checks: passing" },
  FAILURE: { tone: "bad", label: "Checks: failing" },
  PENDING: { tone: "wait", label: "Checks: running" },
};

const EMPTY_FLAG = html`<span class="pr-flag" aria-hidden="true"></span>`;

/** Review decision, checks and Copilot in fixed slots, so the column keeps its width; an absent flag is an empty slot. */
export function flags(pr: ListedPR): SafeHtml {
  const review = reviewFlag(pr);
  const checks = pr.checks && CHECKS_FLAG[pr.checks];
  const copilot = copilotSlot({
    repo: pr.repo,
    number: pr.number,
    state: pr.state,
    isDraft: pr.isDraft,
    own: pr.inFlight,
    copilot: pr.copilot,
  });
  return html`<span class="pr-flags">${[
    review ? flag(review.tone, review.label, review.icon) : EMPTY_FLAG,
    checks ? flag(checks.tone, checks.label, CHECKS_ICON) : EMPTY_FLAG,
    copilot,
  ]}</span>`;
}

/**
 * A row's title, whole in its tooltip as well as in its text: the column clips the title, and the
 * tooltip is what the owner reads the rest in. Home's rows and a repository's share this one anchor.
 */
export const titleAnchor = (item: Item): SafeHtml =>
  html`<a class="pr-title item-ref" href="${itemHref(item.repo, item.number)}" data-gh-item="${`${item.repo}#${item.number}`}" title="${item.title}">${item.title}</a>`;

/** One Item as one row. The title takes focus first and carries the hover card; the number is its
 * own link to GitHub, so the browser's menu can copy it. `action` is a control the row adds after
 * its age: it takes no column of its own, so every row's columns line up. `pinned` marks a Pinned
 * Issue's row, which is the row that carries that control. */
function itemRow(item: Item, slots: Child, now: number, action: Child = null, pinned = false): SafeHtml {
  return html`<div class="pr-row${pinned ? " pinned" : ""}"><span class="pr-icon ${itemStateClass(item)}">${itemIcon(item)}</span><a class="pr-num" href="${item.url}" target="_blank" rel="noreferrer">#${item.number}</a>
    ${titleAnchor(item)}
    ${slots}<time class="pr-updated" datetime="${item.updatedAt}" title="${item.updatedAt}">${ago(item.updatedAt, now)}</time>${action}</div>`;
}

function prRow(pr: ListedPR, now: number): SafeHtml {
  return itemRow(pr, flags(pr), now);
}

/** A Pinned Issue's three flag slots, empty, so its age column lines up with the PRs above it. */
const PIN_FLAGS = html`<span class="pr-flags">${[EMPTY_FLAG, EMPTY_FLAG, EMPTY_FLAG]}</span>`;

/** Home's Unpin control: one click takes the Issue off Home, with nothing to confirm. */
const unpinButton = (issue: Item): SafeHtml =>
  html`<button class="pr-unpin" type="button" data-unpin="${`${issue.repo}#${issue.number}`}" aria-label="Unpin #${issue.number}" title="Unpin #${issue.number}">Unpin</button>`;

const pinnedRow = (issue: Item, now: number): SafeHtml => itemRow(issue, PIN_FLAGS, now, unpinButton(issue), true);

const sectionOpen = (repo: string, waiting = false): SafeHtml => html`<section class="repo-group" data-repo="${repo}"${waiting && html` data-waiting`}>`;

/** A group's rows are named above them, in the app's muted label style. */
const groupLabel = (name: string): SafeHtml => html`<p class="muted group-label">${name}</p>`;

const IN_FLIGHT_LABEL = groupLabel("In-flight PRs");
const PINNED_LABEL = groupLabel("Pinned Issues");

/** A group's Pinned Issues: its label and the rows that label names, in one box, so the label leaves
 * with the last row it named. `data-pin-group` is the hook Home's Unpin finds that box by. */
const pinnedGroup = (rows: Child): SafeHtml => html`<div data-pin-group>${PINNED_LABEL}${rows}</div>`;

/** What stands in for a repository that has no cached listing yet: what it is waiting on, and its shape. */
export const skeletonSection = (repo: string): SafeHtml =>
  html`${sectionOpen(repo, true)}<p class="muted" role="status">fetching ${repo} from GitHub…</p><div class="skel head"></div><div class="skel"></div><div class="skel w60"></div></section>`;

/**
 * One Tracked Repository: its name, its way out, its In-flight PRs then its Pinned Issues, and the
 * poller's last error for it. src/home.ts decides what it holds; nothing here does.
 */
export function repoSection(section: HomeSection, now: number): SafeHtml {
  const { name, url, inFlight, pins, error } = section;
  return html`${sectionOpen(section.repo)}<h2><a href="${repoHref(name)}">${name}</a>
    <a class="gh" href="${url}" target="_blank" rel="noreferrer">↗ GitHub</a></h2>
    ${inFlight.length ? html`${IN_FLIGHT_LABEL}${inFlight.map((pr) => prRow(pr, now))}` : null}
    ${pins.length ? pinnedGroup(pins.map((issue) => pinnedRow(issue, now))) : null}
    ${error && html`<p class="repo-error">could not refresh: ${error}</p>`}</section>`;
}

/** What Home is called: its `<title>` and its heading. */
export const HOME_TITLE = "Home";

export function emptyMessage(tracked: number): SafeHtml {
  return tracked ? html`${NOTHING}` : html`No Tracked Repositories yet. Add one with <code>${TRACK_COMMAND}</code>.`;
}

export const homeContent = (sections: Child, empty: Child): SafeHtml =>
  html`<h1>${HOME_TITLE}</h1>\n<section id="inflight">${sections}</section>\n<p class="muted" id="home-empty" data-empty="${NOTHING}">${empty}</p>`;
