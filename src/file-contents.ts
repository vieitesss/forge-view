// One file's contents for the Files pane: its entry's blob read once and cached under the blob sha,
// so a file unchanged between two commits is read once. Nothing is requested for a repository
// outside the Allowlist (null), a file over 1 MB (too-large) or an entry with no blob sha; a
// submodule and a folder have no contents to read and throw.

import { systemClock, type Clock } from "./clock.ts";
import {
  defaultTransport,
  fetchBlob,
  type FileContents,
  type GhTransport,
  type TreeEntry,
} from "./github/index.ts";
import { requireRepo } from "./repo-id.ts";
import type { Store } from "./store/index.ts";

/**
 * Forge View's own read limit, not GitHub's: GitHub's blob endpoint does serve files over 1 MB,
 * but never reading one here keeps a huge file from stalling the TUI. The tree usually gives the
 * size first.
 */
const MAX_FILE_SIZE = 1_000_000;

const hasBlob = (entry: TreeEntry): entry is TreeEntry & { sha: string } =>
  (entry.kind === "file" || entry.kind === "symlink") && entry.sha !== null;

/**
 * One file's contents: its cached row under the blob sha, or a read from GitHub that is then
 * cached. Null — with no request — for a repository outside the Allowlist. A file over 1 MB is
 * answered from the tree's size with no request, or from the blob's own size when the entry has
 * none; neither caches.
 */
export async function fileContents(
  store: Store,
  repo: string,
  entry: TreeEntry,
  transport: GhTransport = defaultTransport,
  clock: Clock = systemClock,
): Promise<FileContents | null> {
  const { id } = requireRepo(repo);
  if (!store.trackedRepositories().includes(id)) return null;
  if (!hasBlob(entry)) throw new Error(`no blob to read for ${entry.kind}: ${entry.path}`);
  if (entry.size !== null && entry.size > MAX_FILE_SIZE) return { kind: "too-large", size: entry.size };
  const cached = store.getBlobContents(id, entry.sha);
  if (cached !== null) return cached.value;
  const fresh = await fetchBlob(
    id,
    entry.sha,
    transport,
    clock,
    entry.size === null ? MAX_FILE_SIZE : undefined,
  );
  if (fresh.kind === "too-large") return fresh;
  store.putBlobContents(id, entry.sha, fresh);
  return fresh;
}
