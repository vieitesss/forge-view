// The Search picker's matching: pure, over what Forge View already holds. The server builds
// the index from the store; nothing here calls GitHub or renders anything.

import type { ItemKind, ItemState } from "../github/types.ts";
import { GITHUB_URL } from "../github/links.ts";
import { itemHref, repoHref } from "./hrefs.ts";
import { repoShort } from "./layout.ts";

/** One cached Item the picker may find. Only the fields a result row shows. */
export interface SearchItem {
  repo: string;
  number: number;
  kind: ItemKind;
  title: string;
  state: ItemState;
  /** A PR opened as a draft: its row's mark is the draft one. */
  isDraft: boolean;
  updatedAt: string;
}

/** What the store holds: every Tracked Repository, and the Items of the ones it has fetched. */
export interface SearchIndex {
  repos: string[];
  items: SearchItem[];
}

export interface SearchHit {
  /** `"repo"` for a Repository row, `"open"` for an Item Forge View does not hold, else the Item's kind. */
  kind: ItemKind | "repo" | "open";
  repo: string;
  /** Null for a Repository row. */
  number: number | null;
  title: string;
  /** Null for a Repository row. */
  state: ItemState | null;
  /** False for a Repository row. */
  isDraft: boolean;
  /** Forge View's own page for the hit; never GitHub. */
  href: string;
}

/** The repository the picker's empty state offers to track, and the Item a reference named. */
export interface UntrackedRef {
  /** The name the query wrote, lowercased: the Track button's path and the words it shows. */
  repo: string;
  /** The Item number the same reference named, when it named one an Item page can be asked for. */
  number: number | null;
}

/** The open row first, then pull requests, issues and repositories: the order the picker shows them. */
export interface SearchGroups {
  /** The Item a qualified reference names but Forge View does not hold: the picker's first row. */
  open: SearchHit | null;
  /** The repository a full `owner/name` names that is not tracked, for the picker's empty state. */
  untracked: UntrackedRef | null;
  pullRequests: SearchHit[];
  issues: SearchHit[];
  repositories: SearchHit[];
}

const LIMIT = 10;

const NUMBER_ONLY = /^#?(\d+)$/;
const QUALIFIED = /^([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?)#(\d+)$/;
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
  const qualified = QUALIFIED.exec(query);
  if (qualified) return qualifiedQuery(qualified[1]!, qualified[2]!);
  // A pasted Item link is the reference it names: its number, in that repository.
  const link = GITHUB_URL.exec(query);
  if (link) return qualifiedQuery(`${link[1]}/${link[2]}`, link[3]!);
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
  hit: SearchHit;
  /** An Item whose number the query names comes before one that only mentions it. */
  byNumber: boolean;
  updated: number;
}

/** Open before merged or closed, then most recently updated. */
const byRank = (a: Ranked, b: Ranked): number =>
  Number(b.byNumber) - Number(a.byNumber) ||
  Number(b.hit.state === "OPEN") - Number(a.hit.state === "OPEN") ||
  b.updated - a.updated;

const top = (ranked: Ranked[]): SearchHit[] =>
  ranked.sort(byRank).slice(0, LIMIT).map((entry) => entry.hit);

/** Whether a query names `repo`: by its full `owner/name`, or by its short name alone. */
const named = (repo: string, query: Query): boolean =>
  query.repo !== null && (repo.toLowerCase() === query.repo || repoShort(repo).toLowerCase() === query.repo);

/**
 * The Item number the query names, when it is one an Item page can be asked for: the store's
 * own rule for a number (`parseItemRef`), so a reference to nothing still offers the repository.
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
function openRow(index: SearchIndex, query: Query): SearchHit | null {
  const number = itemNumber(query);
  if (number === null) return null;
  const tracked = index.repos.filter((repo) => named(repo, query));
  if (tracked.length !== 1) return null;
  const repo = tracked[0]!;
  if (index.items.some((item) => item.number === number && item.repo.toLowerCase() === repo)) return null;
  return { kind: "open", repo, number, title: `Open ${repo}#${number}`, state: null, isDraft: false, href: itemHref(repo, number) };
}

/** The picker's rows: the open row a reference names, then groups of at most `LIMIT` hits. */
export function search(index: SearchIndex, raw: string): SearchGroups {
  const query = parse(raw);
  const empty: SearchGroups = { open: null, untracked: null, pullRequests: [], issues: [], repositories: [] };
  if (!query.words.length) return empty;
  // A full `owner/name` that is no Tracked Repository says so, offers to track it, and shows nothing.
  const untracked = untrackedRef(index, query);
  if (untracked) return { ...empty, untracked };

  const narrowed = (repo: string): boolean => query.repo === null || named(repo, query);

  const hits: Ranked[] = [];
  for (const item of index.items) {
    if (!narrowed(item.repo)) continue;
    const byNumber = query.number !== null && item.number === query.number;
    if (!byNumber && !containsAll(item.title, query.words)) continue;
    const hit: SearchHit = {
      kind: item.kind,
      repo: item.repo,
      number: item.number,
      title: item.title,
      state: item.state,
      isDraft: item.isDraft,
      href: itemHref(item.repo, item.number),
    };
    hits.push({ hit, byNumber, updated: time(item.updatedAt) });
  }

  const repositories: SearchHit[] = index.repos
    .filter((repo) => containsAll(repo, query.names))
    .slice(0, LIMIT)
    .map((repo) => ({ kind: "repo", repo, number: null, title: repo, state: null, isDraft: false, href: repoHref(repo) }));

  return {
    open: openRow(index, query),
    untracked: null,
    pullRequests: top(hits.filter((entry) => entry.hit.kind === "pr")),
    issues: top(hits.filter((entry) => entry.hit.kind === "issue")),
    repositories,
  };
}
