// A Tracked Repository's default branch head and the README for a commit, never for a repository
// outside the Allowlist (ADR 0002). The head is always read from GitHub and replaces one row per
// repository. A README is the cache first, GitHub only on a miss, kept for good under its commit's
// sha; GitHub answering 404 is cached as "this commit has no README" only once the commit still
// reads.

import { systemClock, type Clock } from "./clock.ts";
import {
  defaultTransport,
  fetchDefaultBranchHead,
  fetchReadme,
  type DefaultBranchHead,
  type GhTransport,
  type Readme,
} from "./github/index.ts";
import { requireRepo } from "./repo-id.ts";
import type { Store } from "./store/index.ts";

/**
 * A Tracked Repository's default branch head, read from GitHub and cached. Null — with no request
 * — for a repository outside the Allowlist, and for one with no commits. With `cache` false the
 * head is not stored; the caller stores it once the README that depends on it has landed.
 */
export async function defaultBranchHead(
  store: Store,
  repo: string,
  transport: GhTransport = defaultTransport,
  clock: Clock = systemClock,
  cache = true,
): Promise<DefaultBranchHead | null> {
  const { id } = requireRepo(repo);
  if (!store.trackedRepositories().includes(id)) return null;
  const fresh = await fetchDefaultBranchHead(id, transport, clock);
  if (cache) store.putDefaultBranchHead(id, fresh);
  return fresh;
}

/**
 * The README GitHub picks for a commit: its cached row, or a read from GitHub that is then cached,
 * including a commit with no README. Null — with no request — outside the Allowlist.
 */
export async function readme(
  store: Store,
  repo: string,
  sha: string,
  transport: GhTransport = defaultTransport,
  clock: Clock = systemClock,
): Promise<Readme | null> {
  const { id } = requireRepo(repo);
  if (!store.trackedRepositories().includes(id)) return null;
  const cached = store.getReadme(id, sha);
  if (cached !== null) return cached.value;
  const fresh = await fetchReadme(id, sha, transport, clock);
  store.putReadme(id, sha, fresh);
  return fresh;
}
