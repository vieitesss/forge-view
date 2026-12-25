// One commit's whole file tree: what the Files pane lists. A commit never changes, so a caller
// may cache the answer under its sha; this layer only reads GitHub and knows no Allowlist policy,
// as everywhere in this folder.

import { systemClock, type Clock } from "../clock.ts";
import { requireRepo } from "../repo-id.ts";
import { defaultTransport, rest, type GhTransport } from "./gh.ts";
import type { CommitTree, TreeEntry, TreeEntryKind } from "./types.ts";

interface RawTreeEntry {
  path: string;
  mode: string;
  sha: string;
  size?: number;
}

interface RawTree {
  tree: RawTreeEntry[];
  truncated?: boolean;
}

const kindOf = (mode: string): TreeEntryKind =>
  mode === "040000" ? "folder" : mode === "160000" ? "submodule" : mode === "120000" ? "symlink" : "file";

/** A commit's whole file tree, one recursive request, entries in GitHub's order. */
export async function fetchCommitTree(
  repo: string,
  sha: string,
  transport: GhTransport = defaultTransport,
  clock: Clock = systemClock,
): Promise<CommitTree> {
  const { owner, name } = requireRepo(repo);
  const raw = await rest<RawTree>(
    transport,
    `repos/${owner}/${name}/git/trees/${encodeURIComponent(sha)}?recursive=1`,
    clock,
  );
  const entries: TreeEntry[] = raw.tree.map((entry) => {
    const kind = kindOf(entry.mode);
    const blob = kind === "file" || kind === "symlink";
    return {
      path: entry.path,
      kind,
      sha: blob ? entry.sha : null,
      size: blob ? (entry.size ?? null) : null,
    };
  });
  return { entries, truncated: raw.truncated === true };
}
