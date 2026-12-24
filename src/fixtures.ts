// The Items and listings the tests build their stores from. Every test file imports these and
// overrides a field through `extra`, so a change to an Item's shape is one edit here.

import { EPOCH } from "./fake-clock.ts";
import type { FullItem, Item, ListedPR, RepoItems } from "./github/index.ts";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** A time `ms` before the fake clock's now, as GitHub would hand one over. */
export const ago = (ms: number): string => new Date(EPOCH - ms).toISOString();

/** The fields every Item fixture shares: open, by `owner`, its body naming its number. */
const item = (repo: string, number: number, kind: Item["kind"], age: number): Item => ({
  repo,
  number,
  kind,
  title: `${kind === "pr" ? "PR" : "Issue"} ${number}`,
  state: "OPEN",
  author: "owner",
  url: `https://github.com/${repo}/${kind === "pr" ? "pull" : "issues"}/${number}`,
  updatedAt: ago(age),
  body: `Body of ${number}`,
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  labels: [],
  links: [],
});

/** An open, In-flight PR as a listing holds it, updated six minutes ago. */
export const pr = (repo: string, number: number, extra: Partial<ListedPR> = {}): ListedPR => ({
  ...item(repo, number, "pr", 6 * MINUTE),
  checks: null,
  reviewDecision: null,
  copilot: { verdict: null, pending: false },
  inFlight: true,
  ...extra,
});

/** An open Issue as a listing holds it, updated two minutes ago. */
export const issue = (repo: string, number: number, extra: Partial<Item> = {}): Item => ({
  ...item(repo, number, "issue", 2 * MINUTE),
  ...extra,
});

/** A repository's listing with `openPRs` open and nothing else unless `extra` says so. */
export const listing = (repo: string, openPRs: ListedPR[] = [], extra: Partial<RepoItems> = {}): RepoItems => ({
  repo,
  url: `https://github.com/${repo}`,
  openPRs,
  openIssues: [],
  closedPRsLast30Days: [],
  closedLast30Days: [],
  ...extra,
});

/** A PR as its own page caches it, with GitHub's HTML for its body. */
export const fullPR = (repo: string, number: number, extra: Partial<FullItem> = {}): FullItem => ({
  ...item(repo, number, "pr", 6 * MINUTE),
  bodyHTML: "",
  ...extra,
});

/** An Issue as its own page caches it: the PR fixture, its kind and URL an Issue's. */
export const fullIssue = (repo: string, number: number, extra: Partial<FullItem> = {}): FullItem => ({
  ...fullPR(repo, number),
  ...extra,
  repo,
  number,
  kind: "issue",
  url: `https://github.com/${repo}/issues/${number}`,
});
