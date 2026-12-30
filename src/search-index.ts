// The Search picker's index, built from the store and the poller's Local snapshot: every Tracked
// Repository, its Tracked Clones, plus the Items of the ones the store has a listing for, and the
// Local branches the poller holds. A repository never fetched contributes only its name.
// src/search.ts decides what matches; this is the one place the store becomes what it matches
// against.

import type { Item } from "./github/index.ts";
import type { LocalBranch } from "./local/index.ts";
import type { RepoCounts, SearchIndex, SearchItem } from "./search.ts";
import type { Store } from "./store/index.ts";

const row = ({ repo: itemRepo, number, kind, title, state, isDraft, updatedAt }: Item): SearchItem => ({
  repo: itemRepo,
  number,
  kind,
  title,
  state,
  isDraft,
  updatedAt,
});

export function searchIndex(store: Store, localBranches: readonly LocalBranch[] = []): SearchIndex {
  const repos = store.trackedRepositories();
  const clones: string[] = [];
  const items: SearchItem[] = [];
  const counts: Record<string, RepoCounts> = {};
  for (const repo of repos) {
    clones.push(...store.clones(repo));
    const cached = store.getRepo(repo);
    if (!cached) continue;
    const { openPRs, closedPRsLast30Days, openIssues, closedLast30Days } = cached.value;
    counts[repo] = { openPRs: openPRs.length, openIssues: openIssues.length };
    for (const pr of openPRs) {
      items.push({
        ...row(pr),
        flags: { reviewDecision: pr.reviewDecision, checks: pr.checks, copilot: pr.copilot },
      });
    }
    for (const item of [...closedPRsLast30Days, ...openIssues, ...closedLast30Days]) items.push(row(item));
  }
  const local = localBranches.map((each) => ({ repo: each.repository, branch: each.branch }));
  return { repos, clones, items, counts, localBranches: local, queries: store.queryHistory() };
}
