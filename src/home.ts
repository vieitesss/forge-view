// Home: which of a Tracked Repository's Items Home shows, in which order, and how old they are. The
// TUI draws them (src/tui/home.ts) and the CLI prints them; neither one decides what Home holds.

import type { Item, ListedPR, RepoItems } from "./github/index.ts";
import type { LocalBranch } from "./local/index.ts";
import type { Cached, Store } from "./store/index.ts";

/** How one place says an age, where the rest of the app's words are not what it wants. */
export interface AgeOptions {
  /** Count in seconds up to a minute instead of saying "just now". */
  seconds?: boolean;
}

/** How long ago a moment was, as every screen and the CLI say it: "3d ago", and a moment younger
 * than a minute is "just now". Each unit floors, so the words never claim more time than has passed.
 * `when` is GitHub's ISO text or a time already in hand (a `Date` or epoch ms); a time that cannot be
 * read, and a `now` that is not a number, say nothing at all. */
export function ago(when: string | number | Date, now: number, options: AgeOptions = {}): string {
  const at = typeof when === "number" ? when : when instanceof Date ? when.getTime() : Date.parse(when);
  if (Number.isNaN(at) || Number.isNaN(now)) return "";
  const seconds = Math.floor((now - at) / 1000);
  if (seconds < 60) return options.seconds === true && seconds >= 1 ? `${seconds}s ago` : "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return days < 60 ? `${days}d ago` : `${Math.floor(days / 30)}mo ago`;
}


/** What the Local poller knows of one repository: its Local branches and clone error. */
export interface HomeLocal {
  branches: LocalBranch[];
  lastError: string | null;
}

/** One Tracked Repository on Home: its name, its way out, the Local branches and errors the
 * poller holds, and the Items it shows. */
export interface HomeSection {
  /** `owner/name`, as the Allowlist spells it. */
  repo: string;
  /** `owner/name` as GitHub spells it, once the repository is cached. */
  name: string;
  /** The repository's page on GitHub. */
  url: string;
  /** The owner's In-flight PRs, in the listing's order. */
  inFlight: ListedPR[];
  /** The repository's Local branches, from the poller's last read. */
  localBranches: LocalBranch[];
  /** The owner's Pinned Issues, newest first. */
  pins: Item[];
  /** The poller's last failure for this repository, or null when it has none. */
  error: string | null;
  /** The Local poller's clone error for this repository, or null when it has none. */
  localError: string | null;
}

/** One row of a section, in Home's order. */
export type HomeEntry =
  | { kind: "pr"; pr: ListedPR }
  | { kind: "local"; branch: LocalBranch }
  | { kind: "pin"; item: Item };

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
 * One Tracked Repository's home: its In-flight PRs, Local branches, then its Pinned Issues, newest
 * first, and the poller's errors for it. `listing` is the repository's cached listing, which the
 * caller has read; null when nothing has fetched it. `local` is its Local poller snapshot. Null —
 * nothing on Home — when it holds none of them and neither error.
 */
export function homeSection(
  store: Store,
  repo: string,
  error: string | null,
  listing: Cached<RepoItems> | null,
  local: HomeLocal = { branches: [], lastError: null },
): HomeSection | null {
  const inFlight = listing?.value.openPRs.filter((pr) => pr.inFlight) ?? [];
  const localBranches = [...local.branches];
  const pins = [...pinnedIssues(store, repo)].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  if (!inFlight.length && !localBranches.length && !pins.length && !error && !local.lastError) return null;
  return {
    repo,
    name: listing?.value.repo ?? repo,
    url: listing?.value.url ?? `https://github.com/${repo}`,
    inFlight,
    localBranches,
    pins,
    error,
    localError: local.lastError,
  };
}

/** A section's rows in order: each In-flight PR, its matching Local branches right after it, the
 * remaining Local branches, then the Pinned Issues. */
export function homeEntries(section: HomeSection): HomeEntry[] {
  const entries: HomeEntry[] = [];
  const matched = new Set<number>();
  const locals = section.localBranches;
  for (const pr of section.inFlight) {
    entries.push({ kind: "pr", pr });
    locals.forEach((branch, index) => {
      if (branch.prNumber !== pr.number) return;
      matched.add(index);
      entries.push({ kind: "local", branch });
    });
  }
  locals.forEach((branch, index) => {
    if (!matched.has(index)) entries.push({ kind: "local", branch });
  });
  for (const item of section.pins) entries.push({ kind: "pin", item });
  return entries;
}

/**
 * Home with nothing to show: a title and one sentence saying how an Item reaches Home. The Home
 * module owns the words, and the TUI and the CLI each add their own next step — the TUI's `/`, the
 * CLI's `track` command — so neither names the other's action.
 */
export const NO_REPOSITORIES_TITLE = "No Tracked Repositories yet";
export const NO_REPOSITORIES_LINE = "Track a GitHub repository to see your PRs and pinned Issues here.";

export const NOTHING_TITLE = "Nothing on Home yet";

/** The sentence under `NOTHING_TITLE`, naming the key the TUI opens Search with. */
export const nothingLine = (search: string): string =>
  `Open a PR or pin an Issue in a Tracked Repository to see it here. Use ${search} to search.`;

/**
 * The same two states as one plain line each, as the CLI's `home` prints them: scripts and habits
 * read it, the `track` command included. The TUI draws the title and sentence above instead.
 */
export const NOTHING = "No In-flight PRs or Pinned Issues in any Tracked Repository.";

/** The command that adds the first Tracked Repository, as `NO_REPOSITORIES` names it. */
export const TRACK_COMMAND = "bun src/main.ts track owner/name";

export const NO_REPOSITORIES = `No Tracked Repositories yet. Add one with ${TRACK_COMMAND}.`;
