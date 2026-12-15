// The Search picker's index, built from the store: every Tracked
// Repository, its Tracked Clones, plus the Items of the ones the store has a listing for. A
// repository never fetched contributes only its name. src/search.ts decides what matches; this is
// the one place the store becomes what it matches against.

import type { RepoCounts, SearchIndex, SearchItem } from "./search.ts";
import type { Store } from "./store/index.ts";

export function searchIndex(store: Store): SearchIndex {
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
    const lists = [...openPRs, ...closedPRsLast30Days, ...openIssues, ...closedLast30Days];
    for (const { repo: itemRepo, number, kind, title, state, isDraft, updatedAt } of lists) {
      items.push({ repo: itemRepo, number, kind, title, state, isDraft, updatedAt });
    }
  }
  return { repos, clones, items, counts };
}
