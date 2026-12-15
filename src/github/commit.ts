// One commit's changed files: what a commit's Diff reads when the owner picks a commit in History.
// A commit never changes, so a caller may cache the answer under its sha; this layer only reads,
// and knows no Allowlist policy of its own, as everywhere in this folder.

import { systemClock, type Clock } from "../clock.ts";
import { requireRepo } from "../repo-id.ts";
import { defaultTransport, rest, type GhTransport } from "./gh.ts";
import { toFiles, type RawFile } from "./map.ts";
import type { ChangedFile, CommitFiles } from "./types.ts";

/** A commit's changed files, with their patches, 100 per REST page, and its first parent's sha. */
export async function fetchCommitFiles(
  repo: string,
  sha: string,
  transport: GhTransport = defaultTransport,
  clock: Clock = systemClock,
): Promise<CommitFiles> {
  const { owner, name } = requireRepo(repo);
  const files: ChangedFile[] = [];
  let parent: string | null = null;
  for (let page = 1; ; page++) {
    const batch = await rest<{ files?: RawFile[]; parents?: Array<{ sha?: string }> }>(
      transport,
      `repos/${owner}/${name}/commits/${sha}?per_page=100&page=${page}`,
      clock,
    );
    const batchFiles = batch.files ?? [];
    files.push(...toFiles(batchFiles));
    if (parent === null) parent = batch.parents?.[0]?.sha ?? null;
    if (batchFiles.length < 100) return { files, parent };
  }
}
