// The Search picker's matching: pure, over what Forge View already holds. The server builds
// the index from the store; nothing here calls GitHub or renders anything.

import type { ItemKind, ItemState } from "../github/types.ts";
import { itemHref, repoHref, repoShort } from "./layout.ts";

/** One cached Item the picker may find. Only the fields a result row shows. */
export interface SearchItem {
  repo: string;
  number: number;
  kind: ItemKind;
  title: string;
  state: ItemState;
  updatedAt: string;
}

/** What the store holds: every Tracked Repository, and the Items of the ones it has fetched. */
export interface SearchIndex {
  repos: string[];
  items: SearchItem[];
}

export interface SearchHit {
  /** `"repo"` for a Repository row, else the Item's kind. */
  kind: ItemKind | "repo";
  repo: string;
  /** Null for a Repository row. */
  number: number | null;
  title: string;
  /** Null for a Repository row. */
  state: ItemState | null;
  /** Forge View's own page for the hit; never GitHub. */
  href: string;
}

/** Pull requests first, then issues, then repositories: the order the picker shows them. */
export interface SearchGroups {
  pullRequests: SearchHit[];
  issues: SearchHit[];
  repositories: SearchHit[];
}

const LIMIT = 10;

const NUMBER_ONLY = /^#?(\d+)$/;
const QUALIFIED = /^([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?)#(\d+)$/;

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

function parse(raw: string): Query {
  const query = raw.trim().toLowerCase();
  const number = NUMBER_ONLY.exec(query);
  if (number) return { words: [number[1]!], names: [number[1]!], number: Number(number[1]), repo: null };
  const qualified = QUALIFIED.exec(query);
  if (qualified) return { words: [qualified[2]!], names: [qualified[1]!], number: Number(qualified[2]), repo: qualified[1]! };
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

/** Groups of at most `LIMIT` hits: pull requests, issues, then repositories. */
export function search(index: SearchIndex, raw: string): SearchGroups {
  const query = parse(raw);
  const empty: SearchGroups = { pullRequests: [], issues: [], repositories: [] };
  if (!query.words.length) return empty;

  const narrowed = (repo: string): boolean =>
    query.repo === null || repo.toLowerCase() === query.repo || repoShort(repo).toLowerCase() === query.repo;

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
      href: itemHref(item.repo, item.number),
    };
    hits.push({ hit, byNumber, updated: time(item.updatedAt) });
  }

  const repositories: SearchHit[] = index.repos
    .filter((repo) => containsAll(repo, query.names))
    .slice(0, LIMIT)
    .map((repo) => ({ kind: "repo", repo, number: null, title: repo, state: null, href: repoHref(repo) }));

  return {
    pullRequests: top(hits.filter((entry) => entry.hit.kind === "pr")),
    issues: top(hits.filter((entry) => entry.hit.kind === "issue")),
    repositories,
  };
}
