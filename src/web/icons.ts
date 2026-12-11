// Inline SVG icons for PR rows and the sidebar. Octicon-style, filled with currentColor so the theme colours them.
// Each is a vetted constant, so `raw` marks it SafeHtml for the `html` templates that embed it.

import type { MarkKey } from "../marks.ts";
import { raw, type SafeHtml } from "./html.ts";

/**
 * The shapes a row repeats, kept apart from the exports below so each is defined once per page:
 * four inline octicons were 71 % of a PR row's bytes, the same path data again in every row (web
 * audit, F2). `layout.ts` puts `SPRITE` in the shell, and each row draws a `<use>` of a shape.
 */
const SHAPES = {
  pr: '<path d="M1.5 3.25a2.25 2.25 0 1 1 3 2.122v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.25 2.25 0 0 1 1.5 3.25Zm5.677-.177L9.573.677A.25.25 0 0 1 10 .854V2.5h1A2.5 2.5 0 0 1 13.5 5v5.628a2.251 2.251 0 1 1-1.5 0V5a1 1 0 0 0-1-1h-1v1.646a.25.25 0 0 1-.427.177L7.177 3.427a.25.25 0 0 1 0-.354ZM3.75 2.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm0 9.5a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm8.25.75a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0Z"/>',
  issue:
    '<path d="M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z"/><path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z"/>',
  merged:
    '<path d="M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0-1.5 0 .75.75 0 0 0 1.5 0Z"/>',
  "pr-closed":
    '<path d="M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 5.5a.75.75 0 0 1 .75.75v3.378a2.251 2.251 0 1 1-1.5 0V7.25a.75.75 0 0 1 .75-.75Zm-2.03-5.273a.75.75 0 0 1 1.06 0l.97.97.97-.97a.748.748 0 0 1 1.265.332.75.75 0 0 1-.205.729l-.97.97.97.97a.751.751 0 0 1-.018 1.042.751.751 0 0 1-1.042.018l-.97-.97-.97.97a.749.749 0 0 1-1.275-.326.749.749 0 0 1 .215-.734l.97-.97-.97-.97a.749.749 0 0 1 0-1.06ZM2.5 3.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Z"/>',
  "issue-closed":
    '<path d="M11.28 6.78a.75.75 0 0 0-1.06-1.06L7.25 8.69 5.78 7.22a.75.75 0 0 0-1.06 1.06l2 2a.75.75 0 0 0 1.06 0l3.5-3.5Z"/><path d="M16 8A8 8 0 1 1 0 8a8 8 0 0 1 16 0Zm-1.5 0a6.5 6.5 0 1 0-13 0 6.5 6.5 0 0 0 13 0Z"/>',
  "pr-draft":
    '<path d="M3.25 1A2.25 2.25 0 0 1 4 5.372v5.256a2.251 2.251 0 1 1-1.5 0V5.372A2.251 2.251 0 0 1 3.25 1Zm9.5 14a2.25 2.25 0 1 1 0-4.5 2.25 2.25 0 0 1 0 4.5ZM2.5 3.25a.75.75 0 1 0 1.5 0 .75.75 0 0 0-1.5 0ZM3.25 12a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5Zm9.5 0a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5ZM14 7.5a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Zm0-4.25a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Z"/>',
  approved:
    '<path d="M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm1.5 0a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm10.28-1.72-4.5 4.5a.75.75 0 0 1-1.06 0l-2-2a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018l1.47 1.47 3.97-3.97a.751.751 0 0 1 1.042.018.751.751 0 0 1 .018 1.042Z"/>',
  changes:
    '<path d="M1 1.75C1 .784 1.784 0 2.75 0h7.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v9.586A1.75 1.75 0 0 1 13.25 16H2.75A1.75 1.75 0 0 1 1 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25V4.664a.25.25 0 0 0-.073-.177l-2.914-2.914a.25.25 0 0 0-.177-.073ZM8 3.25a.75.75 0 0 1 .75.75v1.5h1.5a.75.75 0 0 1 0 1.5h-1.5v1.5a.75.75 0 0 1-1.5 0V7h-1.5a.75.75 0 0 1 0-1.5h1.5V4A.75.75 0 0 1 8 3.25Zm-3 8a.75.75 0 0 1 .75-.75h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1-.75-.75Z"/>',
  review:
    '<path d="M8 2c1.981 0 3.671.992 4.933 2.078 1.27 1.091 2.187 2.345 2.637 3.023a1.62 1.62 0 0 1 0 1.798c-.45.678-1.367 1.932-2.637 3.023C11.67 13.008 9.981 14 8 14c-1.981 0-3.671-.992-4.933-2.078C1.797 10.83.88 9.576.43 8.898a1.62 1.62 0 0 1 0-1.798c.45-.677 1.367-1.931 2.637-3.022C4.33 2.992 6.019 2 8 2ZM1.679 7.932a.12.12 0 0 0 0 .136c.411.622 1.241 1.75 2.366 2.717C5.176 11.758 6.527 12.5 8 12.5c1.473 0 2.825-.742 3.955-1.715 1.124-.967 1.954-2.096 2.366-2.717a.12.12 0 0 0 0-.136c-.412-.621-1.242-1.75-2.366-2.717C10.824 4.242 9.473 3.5 8 3.5c-1.473 0-2.825.742-3.955 1.715-1.124.967-1.954 2.096-2.366 2.717ZM8 10a2 2 0 1 1-.001-3.999A2 2 0 0 1 8 10Z"/>',
  checks: '<circle cx="8" cy="8" r="4.5" fill="currentColor"/>',
  pinned:
    '<path d="M4.456.734a1.75 1.75 0 0 1 2.826.504l.613 1.327a3.081 3.081 0 0 0 2.084 1.707l2.454.584c1.332.317 1.8 1.972.832 2.94L11.06 10l3.72 3.72a.748.748 0 0 1-.332 1.265.75.75 0 0 1-.729-.205L10 11.06l-2.204 2.205c-.968.968-2.623.5-2.94-.832l-.584-2.454a3.081 3.081 0 0 0-1.707-2.084l-1.327-.613a1.75 1.75 0 0 1-.504-2.826Z"/>',
  copilot:
    '<path d="M7.998 15.035c-4.562 0-7.873-2.914-7.998-3.749V9.338c.085-.628.677-1.686 1.588-2.065.013-.07.024-.143.036-.218.029-.183.06-.384.126-.612-.201-.508-.254-1.084-.254-1.656 0-.87.128-1.769.693-2.484.579-.733 1.494-1.124 2.724-1.261 1.206-.134 2.262.034 2.944.765.05.053.096.108.139.165.044-.057.094-.112.143-.165.682-.731 1.738-.899 2.944-.765 1.23.137 2.145.528 2.724 1.261.565.715.693 1.614.693 2.484 0 .572-.053 1.148-.254 1.656.066.228.098.429.126.612.012.076.024.148.037.218.924.385 1.522 1.471 1.591 2.095v1.872c0 .766-3.351 3.795-8.002 3.795Zm0-1.485c2.28 0 4.584-1.11 5.002-1.433V7.862l-.023-.116c-.49.21-1.075.291-1.727.291-1.146 0-2.059-.327-2.71-.991A3.222 3.222 0 0 1 8 6.303a3.24 3.24 0 0 1-.544.743c-.65.664-1.563.991-2.71.991-.652 0-1.236-.081-1.727-.291l-.023.116v4.255c.419.323 2.722 1.433 5.002 1.433ZM6.762 2.484c-.621 0-1.082.181-1.411.345-.304.152-.457.324-.457.585 0 .452.052.956.227 1.328.093.198.211.362.368.472.163.113.4.204.734.204.466 0 .733-.176.9-.401a2.5 2.5 0 0 0 .5-1.369c0-.632-.136-1.117-.365-1.427-.233-.315-.567-.422-.496-.422Zm2.476 0c.071 0-.263.107-.496.422-.229.31-.365.795-.365 1.427a2.5 2.5 0 0 0 .5 1.369c.167.225.434.401.9.401.334 0 .571-.091.734-.204a1.13 1.13 0 0 0 .368-.472c.175-.372.227-.876.227-1.328 0-.261-.153-.433-.457-.585-.329-.164-.79-.345-1.411-.345Z"/>',
} as const;

/** The page's one definition of every shape a row draws: `layout.ts` puts this in the shell. */
export const SPRITE = raw(
  `<svg class="sprite" aria-hidden="true">${Object.entries(SHAPES)
    .map(([name, shape]) => `<symbol id="i-${name}" viewBox="0 0 16 16">${shape}</symbol>`)
    .join("")}</svg>`,
);

/** One row icon, as a reference to the sprite's shape: the slot's own rule sizes it, and currentColor colours it. */
const spriteIcon = (name: keyof typeof SHAPES): SafeHtml =>
  raw(`<svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><use href="#i-${name}"/></svg>`);

export const PR_ICON = spriteIcon("pr");

export const ISSUE_ICON = spriteIcon("issue");

/** A merged PR: GitHub's git-merge octicon. */
export const MERGED_ICON = spriteIcon("merged");

/** A PR closed without merging: GitHub's git-pull-request-closed octicon. */
export const PR_CLOSED_ICON = spriteIcon("pr-closed");

/** A closed issue: GitHub's issue-closed octicon. */
export const ISSUE_CLOSED_ICON = spriteIcon("issue-closed");

/** A draft PR: GitHub's git-pull-request-draft octicon. */
export const PR_DRAFT_ICON = spriteIcon("pr-draft");

/** Review approved: GitHub's check-circle octicon. */
const APPROVED_ICON = spriteIcon("approved");
/** Changes requested: GitHub's file-diff octicon. */
const CHANGES_ICON = spriteIcon("changes");
/** Review needed: GitHub's eye octicon. */
const REVIEW_ICON = spriteIcon("review");

/** Checks: a filled dot. */
const CHECKS_ICON = spriteIcon("checks");

/** Copilot's own octicon: the one mark a PR row carries for Copilot's review. */
export const COPILOT_ICON = spriteIcon("copilot");

/** A Pinned Issue: GitHub's pin octicon, here only so `MARK_ICON` stays exhaustive: no mark the
 * website draws carries this key. */
const PINNED_ICON = spriteIcon("pinned");

/**
 * The sprite icon each of the domain's marks names (src/marks.ts's `MarkKey`): the website's half of
 * the drawing, the TUI's `GLYPH` being the other. Exhaustive, so a mark added to the domain has to
 * be given an icon before it can be drawn.
 */
export const MARK_ICON: Record<MarkKey, SafeHtml> = {
  "pull-request": PR_ICON,
  "pull-request-draft": PR_DRAFT_ICON,
  "pull-request-closed": PR_CLOSED_ICON,
  merged: MERGED_ICON,
  "issue-opened": ISSUE_ICON,
  "issue-closed": ISSUE_CLOSED_ICON,
  approved: APPROVED_ICON,
  "changes-requested": CHANGES_ICON,
  "review-required": REVIEW_ICON,
  checks: CHECKS_ICON,
  copilot: COPILOT_ICON,
  pinned: PINNED_ICON,
};

/** A PR behind its base: GitHub's sync octicon, the one its "Update branch" sits beside. */
export const SYNC_ICON = raw(
  '<svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><path d="M1.705 8.005a.75.75 0 0 1 .834.656 5.5 5.5 0 0 0 9.592 2.97l-1.204-1.204a.25.25 0 0 1 .177-.427h3.646a.25.25 0 0 1 .25.25v3.646a.25.25 0 0 1-.427.177l-1.38-1.38A7.002 7.002 0 0 1 1.05 8.84a.75.75 0 0 1 .656-.834ZM8 2.5a5.487 5.487 0 0 0-4.131 1.869l1.204 1.204A.25.25 0 0 1 4.896 6H1.25A.25.25 0 0 1 1 5.75V2.104a.25.25 0 0 1 .427-.177l1.38 1.38A7.002 7.002 0 0 1 14.95 7.16a.75.75 0 0 1-1.49.178A5.5 5.5 0 0 0 8 2.5Z"/></svg>',
);

/** A PR GitHub cannot merge: GitHub's alert octicon, beside the words that name the conflict. */
export const CONFLICT_ICON = raw(
  '<svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><path d="M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z"/></svg>',
);

/** The Search picker: a magnifier, for the sidebar entry and its collapsed rail. */
export const SEARCH_ICON = raw(
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.68 11.74a6 6 0 0 1-7.922-8.982 6 6 0 0 1 8.982 7.922l3.04 3.04a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215ZM11.5 7a4.499 4.499 0 1 0-8.997 0A4.499 4.499 0 0 0 11.5 7Z"/></svg>',
);
/** Home: GitHub's home octicon, for the sidebar entry and its collapsed rail. */
export const HOME_ICON = raw(
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.906.664a1.749 1.749 0 0 1 2.187 0l5.25 4.2c.415.332.657.835.657 1.367v7.019A1.75 1.75 0 0 1 13.25 15h-3.5a.75.75 0 0 1-.75-.75V9H7v5.25a.75.75 0 0 1-.75.75h-3.5A1.75 1.75 0 0 1 1 13.25V6.23c0-.531.242-1.034.657-1.366l5.25-4.2Zm1.25 1.171a.25.25 0 0 0-.312 0l-5.25 4.2a.25.25 0 0 0-.094.196v7.019c0 .138.112.25.25.25H5.5V8.25a.75.75 0 0 1 .75-.75h3.5a.75.75 0 0 1 .75.75v5.25h2.75a.25.25 0 0 0 .25-.25V6.23a.25.25 0 0 0-.094-.195Z"/></svg>',
);
/** The sidebar toggle while open: GitHub's sidebar-collapse octicon. */
export const SIDEBAR_COLLAPSE_ICON = raw(
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.823 7.823a.25.25 0 0 1 0 .354l-2.396 2.396A.25.25 0 0 1 4 10.396V5.604a.25.25 0 0 1 .427-.177Z"/><path d="M1.75 0h12.5C15.216 0 16 .784 16 1.75v12.5A1.75 1.75 0 0 1 14.25 16H1.75A1.75 1.75 0 0 1 0 14.25V1.75C0 .784.784 0 1.75 0ZM1.5 1.75v12.5c0 .138.112.25.25.25H9.5v-13H1.75a.25.25 0 0 0-.25.25ZM11 14.5h3.25a.25.25 0 0 0 .25-.25V1.75a.25.25 0 0 0-.25-.25H11Z"/></svg>',
);
/** The sidebar toggle while collapsed: GitHub's sidebar-expand octicon. */
export const SIDEBAR_EXPAND_ICON = raw(
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.177 7.823 2.396-2.396A.25.25 0 0 1 7 5.604v4.792a.25.25 0 0 1-.427.177L4.177 8.177a.25.25 0 0 1 0-.354Z"/><path d="M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v12.5A1.75 1.75 0 0 1 14.25 16H1.75A1.75 1.75 0 0 1 0 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25H9.5v-13Zm12.5 13a.25.25 0 0 0 .25-.25V1.75a.25.25 0 0 0-.25-.25H11v13Z"/></svg>',
);

/**
 * The app icon's mark, without its white rounded background: the hub, the PR square, an Issue and
 * the stems that flare into them. The brand link draws it at 20px; the favicon files ship beside it.
 */
export const BRAND_ICON = raw(
  '<svg class="brand-icon" viewBox="0 0 64 64" aria-hidden="true" fill="currentColor"><path d="M28.11,16.10 Q29.71,18.50 31.31,18.50 L38.80,18.50 Q42.00,18.50 42.00,16.10 L43.00,16.10 L43.00,23.90 L42.00,23.90 Q42.00,21.50 38.80,21.50 L31.31,21.50 Q29.71,21.50 28.11,23.90 L20.00,20.00 Z"/><path transform="matrix(0 1 1 0 0 0)" d="M28.11,16.10 Q29.71,18.50 31.31,18.50 L39.24,18.50 Q40.84,18.50 42.44,16.10 L43.44,16.10 L43.44,23.90 L42.44,23.90 Q40.84,21.50 39.24,21.50 L31.31,21.50 Q29.71,21.50 28.11,23.90 L20.00,20.00 Z"/><circle cx="20" cy="20" r="9"/><rect x="42" y="14.5" width="11" height="11" rx="2.4"/><circle cx="20" cy="47" r="6"/></svg>',
);

/**
 * An Agent Session: two sparks, so a run that the owner starts reads as its own mark. It sits on
 * the Agent button, which is the Thread's toggle; Copilot keeps its octicon.
 */
export const AGENT_ICON = raw(
  '<svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor"><path d="M6.25 1.5a.4.4 0 0 1 .377.267L7.68 4.66l2.894 1.052a.4.4 0 0 1 0 .751L7.68 7.516l-1.052 2.894a.4.4 0 0 1-.751 0L4.825 7.516 1.93 6.463a.4.4 0 0 1 0-.751L4.825 4.66 5.877 1.767A.4.4 0 0 1 6.25 1.5Z"/><path d="M12 9a.35.35 0 0 1 .33.234l.66 1.816 1.816.66a.35.35 0 0 1 0 .657l-1.816.66-.66 1.816a.35.35 0 0 1-.657 0l-.66-1.816-1.816-.66a.35.35 0 0 1 0-.657l1.816-.66.66-1.816A.35.35 0 0 1 12 9Z"/></svg>',
);
