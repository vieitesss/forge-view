// The Search picker's rows as the website shows them: the shared matching (src/search.ts), with
// Forge View's own page for every hit. Nothing here decides what matches.

import { search as find, type SearchGroups as Found, type SearchHit as FoundHit, type SearchIndex } from "../search.ts";
import { itemHref, repoHref } from "./hrefs.ts";

export type { RepoCounts, SearchIndex, SearchItem, UntrackedRef } from "../search.ts";

export interface SearchHit extends FoundHit {
  /** Forge View's own page for the hit; never GitHub. */
  href: string;
}

/** The open row first, then pull requests, issues and repositories: the order the picker shows them. */
export interface SearchGroups extends Omit<Found, "open" | "pullRequests" | "issues" | "repositories"> {
  open: SearchHit | null;
  pullRequests: SearchHit[];
  issues: SearchHit[];
  repositories: SearchHit[];
}

/** A found row with the page that opens it: an Item's, or a repository's. */
const withHref = (hit: FoundHit): SearchHit => ({
  ...hit,
  href: hit.number === null ? repoHref(hit.repo) : itemHref(hit.repo, hit.number),
});

/** The picker's rows: what `search` found, each with the page that opens it. */
export function search(index: SearchIndex, raw: string): SearchGroups {
  const found = find(index, raw);
  return {
    open: found.open && withHref(found.open),
    untracked: found.untracked,
    pullRequests: found.pullRequests.map(withHref),
    issues: found.issues.map(withHref),
    repositories: found.repositories.map(withHref),
  };
}
