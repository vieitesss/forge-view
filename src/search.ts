// Search's matching: pure, over what Forge View already holds. The TUI builds the index from the
// store and opens a row its own way; nothing here calls GitHub or renders anything.

import type { ChecksState, CopilotStatus, ItemKind, ItemState, ReviewDecision } from "./github/index.ts";
import { parseItemText, repoShort } from "./repo-id.ts";
import { absolutePath, isClonePath } from "./track.ts";

/** A PR's review, checks and Copilot flags, when the store holds them: its row's three slots. */
export interface SearchFlags {
  reviewDecision: ReviewDecision | null;
  checks: ChecksState | null;
  copilot: CopilotStatus | null;
}

/** One cached Item Search may find. Only the fields a result row shows. */
export interface SearchItem {
  repo: string;
  number: number;
  kind: ItemKind;
  title: string;
  state: ItemState;
  /** A PR opened as a draft: its row's mark is the draft one. */
  isDraft: boolean;
  updatedAt: string;
  /** A PR's flags, where the store has them: a row without them draws no flags. */
  flags?: SearchFlags;
}
/** What a Tracked Repository holds as open work, for its row's right-hand words. */
export interface RepoCounts {
  openPRs: number;
  openIssues: number;
}

/** One Local branch in the index: the name Search matches by and the repository its row opens in. */
export interface SearchLocalBranch {
  repo: string;
  branch: string;
}

/** What the store and the poller hold: every Tracked Repository, its Tracked Clones, the Items of
 * the ones the store has fetched, and the Local branches the poller keeps. */
export interface SearchIndex {
  repos: string[];
  /** Every Tracked Clone's main checkout path, for the path offer's tracked check. */
  clones: string[];
  items: SearchItem[];
  /** Each Tracked Repository's open work, where the store has a listing for it. */
  counts?: Readonly<Record<string, RepoCounts>>;
  /** The Local branches the poller holds, matched by branch name after the repositories. */
  localBranches?: SearchLocalBranch[];
  /** The queries a result was opened from, latest first. */
  queries?: string[];
}

/** A result row for a Tracked Repository, with its open work where the index knows it. */
export interface SearchRepoHit {
  kind: "repo";
  repo: string;
  /** The repository's open work, where the index knows it: the TUI words it. */
  counts?: RepoCounts;
}

/** A result row for a Local branch: the repository its row opens in and the branch name it shows. */
export interface SearchLocalHit {
  kind: "local";
  repo: string;
  branch: string;
}

/** The row that opens an Item Forge View does not hold: its repository and Item number. */
export interface SearchOpenHit {
  kind: "open";
  repo: string;
  number: number;
}

/** One row Search found: each kind carries only the fields its row shows, so no field changes its
 * meaning with the kind. */
export type SearchHit = SearchItem | SearchRepoHit | SearchLocalHit | SearchOpenHit;

/** The clone path a path query names, and whether the store already tracks it. */
export interface CloneRef {
  /** The path as typed, trimmed. */
  path: string;
  /** Whether the main checkout at this path is already a Tracked Clone. */
  tracked: boolean;
}

/** The repository Search's empty state offers to track, and the Item a reference named. */
export interface UntrackedRef {
  /** The name the query wrote, lowercased: the Track button's path and the words it shows. */
  repo: string;
  /** The Item number the same reference named, when it named one an Item page can be asked for. */
  number: number | null;
}

/** The open row first, then pull requests, issues, repositories and Local branches: the order the
 * picker shows them. */
export interface SearchGroups {
  /** The past queries what is typed matches, latest first: drawn above everything it found. */
  past: string[];
  /** The Item a qualified reference names but Forge View does not hold: the picker's first row. */
  open: SearchOpenHit | null;
  /** The clone a path query names, for the picker's empty state. */
  clone: CloneRef | null;
  /** The repository a full `owner/name` names that is not tracked, for the picker's empty state. */
  untracked: UntrackedRef | null;
  pullRequests: SearchItem[];
  issues: SearchItem[];
  repositories: SearchRepoHit[];
  localBranches: SearchLocalHit[];
}

const LIMIT = 10;
const PAST_LIMIT = 5;

const NUMBER_ONLY = /^#?(\d+)$/;
/** A query that is nothing but a full `owner/name`. */
const BARE_NAME = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

interface Query {
  /** Every one must appear in an Item title. */
  words: string[];
  /** Every one must appear in a Repository name. */
  names: string[];
  /** The exact Item number asked for, when the query names one. */
  number: number | null;
  /** The repository a qualified query narrows to, lowercased; null when it names none. */
  repo: string | null;
}

/** The reference `owner/name#n`, `name#n` or a link names: that number, in that repository. */
const qualifiedQuery = (repo: string, digits: string): Query => ({
  words: [digits],
  names: [repo],
  number: Number(digits),
  repo,
});

function parse(raw: string): Query {
  const query = raw.trim().toLowerCase();
  const number = NUMBER_ONLY.exec(query);
  if (number) return { words: [number[1]!], names: [number[1]!], number: Number(number[1]), repo: null };
  // A reference to one Item — `owner/name#123`, the ownerless `name#123`, or a pasted GitHub link
  // — is that number, in that repository.
  const ref = parseItemText(query);
  if (ref) return qualifiedQuery(ref.repo, String(ref.number));
  const words = query.split(/\s+/).filter(Boolean);
  return { words, names: words, number: null, repo: null };
}

const containsAll = (text: string, words: string[]): boolean => {
  const lower = text.toLowerCase();
  return words.every((word) => lower.includes(word));
};

const time = (iso: string): number => {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
};

interface Ranked {
  hit: SearchItem;
  /** An Item whose number the query names comes before one that only mentions it. */
  byNumber: boolean;
  updated: number;
}

/** Open before merged or closed, then most recently updated. */
const byRank = (a: Ranked, b: Ranked): number =>
  Number(b.byNumber) - Number(a.byNumber) ||
  Number(b.hit.state === "OPEN") - Number(a.hit.state === "OPEN") ||
  b.updated - a.updated;

const top = (ranked: Ranked[]): SearchItem[] =>
  ranked.sort(byRank).slice(0, LIMIT).map((entry) => entry.hit);

/** Whether a query names `repo`: by its full `owner/name`, or by its short name alone. */
const named = (repo: string, query: Query): boolean =>
  query.repo !== null && (repo.toLowerCase() === query.repo || repoShort(repo).toLowerCase() === query.repo);

/**
 * The Item number the query names, when it is one an Item page can be asked for: a positive safe
 * integer, the rule a pin's reference is held to too, so a reference to nothing still offers the
 * repository.
 */
const itemNumber = (query: Query): number | null =>
  query.number !== null && Number.isSafeInteger(query.number) && query.number > 0 ? query.number : null;

/** The full `owner/name` a query is, when it is nothing else: no number, no other word. */
const bareName = (query: Query): string | null =>
  query.repo === null && query.words.length === 1 && BARE_NAME.test(query.words[0]!) ? query.words[0]! : null;

/**
 * The repository the query names that is no Tracked Repository: a full `owner/name`, on its own
 * or in a reference to one of its Items. A short name with no owner names none.
 */
function untrackedRef(index: SearchIndex, query: Query): UntrackedRef | null {
  const repo = query.repo ?? bareName(query);
  if (repo === null || !repo.includes("/") || index.repos.includes(repo)) return null;
  return { repo, number: itemNumber(query) };
}

/**
 * The row that opens the Item a qualified reference names, when Forge View does not hold it: the
 * picker shows it first, so Enter opens it like any other row. A reference that resolves to no
 * Tracked Repository, or to more than one, gets none.
 */
function openRow(index: SearchIndex, query: Query): SearchOpenHit | null {
  const number = itemNumber(query);
  if (number === null) return null;
  const tracked = index.repos.filter((repo) => named(repo, query));
  if (tracked.length !== 1) return null;
  const repo = tracked[0]!;
  if (index.items.some((item) => item.number === number && item.repo.toLowerCase() === repo)) return null;
  return { kind: "open", repo, number };
}

/** The latest past queries holding every word typed, less the one that is typed. */
function pastQueries(index: SearchIndex, raw: string): string[] {
  const typed = raw.trim();
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  return (index.queries ?? []).filter((query) => query !== typed && containsAll(query, words)).slice(0, PAST_LIMIT);
}

/** The picker's rows: the past queries, the open row a reference names, then groups of at most `LIMIT`
 * hits. A clone path and the offer to track stand alone. */
export function search(index: SearchIndex, raw: string): SearchGroups {
  const query = parse(raw);
  const empty: SearchGroups = {
    past: [],
    open: null,
    clone: null,
    untracked: null,
    pullRequests: [],
    issues: [],
    repositories: [],
    localBranches: [],
  };
  const path = raw.trim();
  // A path query names a clone, whether or not it is tracked already, and matches nothing else.
  if (isClonePath(path)) {
    return { ...empty, clone: { path, tracked: index.clones.includes(absolutePath(path)) } };
  }
  if (!query.words.length) return { ...empty, past: pastQueries(index, raw) };
  // A full `owner/name` that is no Tracked Repository says so, offers to track it, and shows nothing.
  const untracked = untrackedRef(index, query);
  if (untracked) return { ...empty, untracked };

  const narrowed = (repo: string): boolean => query.repo === null || named(repo, query);

  const hits: Ranked[] = [];
  for (const item of index.items) {
    if (!narrowed(item.repo)) continue;
    const byNumber = query.number !== null && item.number === query.number;
    if (!byNumber && !containsAll(item.title, query.words)) continue;
    hits.push({ hit: item, byNumber, updated: time(item.updatedAt) });
  }

  const repositories: SearchRepoHit[] = index.repos
    .filter((repo) => containsAll(repo, query.names))
    .slice(0, LIMIT)
    .map((repo) => {
      const counts = index.counts?.[repo];
      return counts ? { kind: "repo", repo, counts } : { kind: "repo", repo };
    });

  const localBranches: SearchLocalHit[] = (index.localBranches ?? [])
    .filter((each) => containsAll(each.branch, query.names))
    .slice(0, LIMIT)
    .map((each) => ({ kind: "local", repo: each.repo, branch: each.branch }));

  return {
    past: pastQueries(index, raw),
    open: openRow(index, query),
    clone: null,
    untracked: null,
    pullRequests: top(hits.filter((entry) => entry.hit.kind === "pr")),
    issues: top(hits.filter((entry) => entry.hit.kind === "issue")),
    repositories,
    localBranches,
  };
}
