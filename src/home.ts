// Home, both front ends' one answer: which of a Tracked Repository's Items Home shows, in which
// order, and how old they are. The website renders these as HTML (src/web/home.ts) and the TUI
// draws them (src/tui/home.ts); neither one decides what Home holds.

import type { Item, ListedPR, RepoItems } from "./github/index.ts";
import type { Cached, Store } from "./store/index.ts";

/** "3d ago" style age; the full timestamp stays in the title attribute. */
export function ago(iso: string, now: number): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (Number.isNaN(minutes)) return "";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h ago`;
  const days = Math.round(minutes / (60 * 24));
  return days < 60 ? `${days}d ago` : `${Math.round(days / 30)}mo ago`;
}

/** One Tracked Repository on Home: its name, its way out, and the Items it shows. */
export interface HomeSection {
  /** `owner/name`, as the Allowlist spells it. */
  repo: string;
  /** `owner/name` as GitHub spells it, once the repository is cached. */
  name: string;
  /** The repository's page on GitHub. */
  url: string;
  /** The owner's In-flight PRs, in the listing's order. */
  inFlight: ListedPR[];
  /** The owner's Pinned Issues, newest first. */
  pins: Item[];
  /** The poller's last failure for this repository, or null when it has none. */
  error: string | null;
}

/**
 * The owner's Pinned Issues in one repository, read from the cache as it stands now: a pin whose
 * Issue is not cached draws nothing and stays, because only a closed Issue deletes a pin.
 */
export function pinnedIssues(store: Store, repo: string): Item[] {
  return store.pins().flatMap((pin) => {
    if (pin.repo !== repo) return [];
    const issue = store.itemSummary(repo, pin.number);
    return issue?.kind === "issue" ? [issue] : [];
  });
}

/**
 * One Tracked Repository's home: its In-flight PRs then its Pinned Issues, newest first, and the
 * poller's error for it. `listing` is the repository's cached listing, which the caller has read;
 * null when nothing has fetched it. Null — nothing on Home — when it holds none of the three.
 */
export function homeSection(store: Store, repo: string, error: string | null, listing: Cached<RepoItems> | null): HomeSection | null {
  const inFlight = listing?.value.openPRs.filter((pr) => pr.inFlight) ?? [];
  const pins = [...pinnedIssues(store, repo)].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  if (!inFlight.length && !pins.length && !error) return null;
  return {
    repo,
    name: listing?.value.repo ?? repo,
    url: listing?.value.url ?? `https://github.com/${repo}`,
    inFlight,
    pins,
    error,
  };
}

/**
 * Home with nothing to show: a title and one sentence saying how an Item reaches Home. The Home
 * module owns the words, and each front end adds its own next step — the website's button and ⌘K,
 * the TUI's `/`, the CLI's `track` command — so no front end names another front end's action.
 */
export const NO_REPOSITORIES_TITLE = "No Tracked Repositories yet";
export const NO_REPOSITORIES_LINE = "Track a GitHub repository to see your PRs and pinned Issues here.";

export const NOTHING_TITLE = "Nothing on Home yet";

/** The sentence under `NOTHING_TITLE`, naming the key this front end opens Search with. */
export const nothingLine = (search: string): string =>
  `Open a PR or pin an Issue in a Tracked Repository to see it here. Use ${search} to search.`;

/**
 * The same two states as the one plain line each front end printed before them, and what the CLI's
 * `home` still prints: scripts and habits read it. The TUI prints `NOTHING` too until its own empty
 * states land, when its Home takes the title and sentence above.
 */
export const NOTHING = "No In-flight PRs or Pinned Issues in any Tracked Repository.";

/** The command that adds the first Tracked Repository, as `NO_REPOSITORIES` names it. */
export const TRACK_COMMAND = "bun src/main.ts track owner/name";

export const NO_REPOSITORIES = `No Tracked Repositories yet. Add one with ${TRACK_COMMAND}.`;
