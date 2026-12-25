// A Tracked Repository's default branch commits, a page at a time: the first page is cached, one
// row per repository, overwritten by the next head's; later pages are read from GitHub and not
// cached. Never a request or a write outside the Allowlist (ADR 0002).

import { systemClock, type Clock } from "./clock.ts";
import { defaultTransport, fetchCommitHistory, type CommitHistoryPage, type GhTransport } from "./github/index.ts";
import { requireRepo } from "./repo-id.ts";
import type { Store } from "./store/index.ts";

/**
 * One page of a Tracked Repository's commits from `sha`. The first page (`after` null) is the
 * cached row when it was read from this same sha, else a GitHub read that replaces the row; a
 * later page is read from GitHub and not cached. `keep` tells whether the caller still wants the
 * page: one it dropped is returned null and replaces nothing. Null — with no request or write —
 * outside the Allowlist.
 */
export async function commitHistory(
  store: Store,
  repo: string,
  sha: string,
  after: string | null = null,
  transport: GhTransport = defaultTransport,
  clock: Clock = systemClock,
  keep: () => boolean = () => true,
): Promise<CommitHistoryPage | null> {
  const { id } = requireRepo(repo);
  const tracked = (): boolean => store.trackedRepositories().includes(id);
  if (!tracked()) return null;
  if (after === null) {
    const cached = store.getCommitHistory(id);
    if (cached !== null && cached.value.sha === sha) return cached.value;
  }
  const fresh = await fetchCommitHistory(id, sha, after, transport, clock);
  if (!tracked() || !keep()) return null;
  if (after === null && !store.putCommitHistory(id, fresh)) return null;
  return fresh;
}
