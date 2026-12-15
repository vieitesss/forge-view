// A commit's changed files and parent for the Diff: the cache under the commit's sha first, GitHub
// only on a miss, and never for a repository outside the Allowlist (ADR 0002). A commit never
// changes, so a cached row is kept for good and the second read of a sha makes no request.

import { systemClock, type Clock } from "./clock.ts";
import { defaultTransport, fetchCommitFiles, type ChangedFile, type CommitFiles, type GhTransport } from "./github/index.ts";
import { requireRepo } from "./repo-id.ts";
import type { Store } from "./store/index.ts";

/**
 * One commit's changed files and parent: the cached row for its sha, or a read from GitHub that is
 * then cached. Null — with no request — for a repository outside the Allowlist.
 */
export async function commitFiles(
  store: Store,
  repo: string,
  sha: string,
  transport: GhTransport = defaultTransport,
  clock: Clock = systemClock,
): Promise<CommitFiles | null> {
  const { id } = requireRepo(repo);
  if (!store.trackedRepositories().includes(id)) return null;
  const cached = store.getCommitFiles(id, sha);
  if (cached !== null) {
    const value: unknown = cached.value;
    if (!Array.isArray(value)) return value as CommitFiles;
    // A row cached before the parent was carried holds its files alone: keep them and read the
    // parent from GitHub once, falling back to the files when GitHub cannot answer.
    try {
      const fresh = await fetchCommitFiles(id, sha, transport, clock);
      store.putCommitFiles(id, sha, fresh);
      return fresh;
    } catch {
      return { files: value as ChangedFile[], parent: null };
    }
  }
  const fresh = await fetchCommitFiles(id, sha, transport, clock);
  store.putCommitFiles(id, sha, fresh);
  return fresh;
}
