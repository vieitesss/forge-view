// One commit's whole file tree for the Files pane: the cache under the commit's sha first, GitHub
// only on a miss, and never for a repository outside the Allowlist (ADR 0002). A commit never
// changes, so a cached row is kept for good and the second read of a sha makes no request.

import { systemClock, type Clock } from "./clock.ts";
import { defaultTransport, fetchCommitTree, type CommitTree, type GhTransport } from "./github/index.ts";
import { requireRepo } from "./repo-id.ts";
import type { Store } from "./store/index.ts";

/**
 * One commit's whole file tree: the cached row for its sha, or a read from GitHub that is then
 * cached. Null — with no request — for a repository outside the Allowlist.
 */
export async function commitTree(
  store: Store,
  repo: string,
  sha: string,
  transport: GhTransport = defaultTransport,
  clock: Clock = systemClock,
): Promise<CommitTree | null> {
  const { id } = requireRepo(repo);
  const tracked = (): boolean => store.trackedRepositories().includes(id);
  if (!tracked()) return null;
  const cached = store.getCommitTree(id, sha);
  if (cached !== null) return cached.value;
  const fresh = await fetchCommitTree(id, sha, transport, clock);
  if (!tracked()) return null;
  store.putCommitTree(id, sha, fresh);
  return fresh;
}
