// A Tracked Repository's default branch head: GitHub, then the cache. The head is one row per
// repository, overwritten by each read, and never read for a repository outside the Allowlist
// (ADR 0002).

import { systemClock, type Clock } from "./clock.ts";
import { defaultTransport, fetchDefaultBranchHead, type DefaultBranchHead, type GhTransport } from "./github/index.ts";
import { requireRepo } from "./repo-id.ts";
import type { Store } from "./store/index.ts";

/**
 * A Tracked Repository's default branch head, read from GitHub and cached. Null — with no request
 * — for a repository outside the Allowlist, and for one with no commits.
 */
export async function defaultBranchHead(
  store: Store,
  repo: string,
  transport: GhTransport = defaultTransport,
  clock: Clock = systemClock,
): Promise<DefaultBranchHead | null> {
  const { id } = requireRepo(repo);
  if (!store.trackedRepositories().includes(id)) return null;
  const fresh = await fetchDefaultBranchHead(id, transport, clock);
  store.putDefaultBranchHead(id, fresh);
  return fresh;
}
