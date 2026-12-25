// A Tracked Repository's default branch: its head commit. A default branch head moves, so its
// caller reads it afresh. This layer only reads GitHub and knows no Allowlist policy.

import { systemClock, type Clock } from "../clock.ts";
import { requireRepo } from "../repo-id.ts";
import { defaultTransport, graphql, type GhTransport } from "./gh.ts";
import { DEFAULT_BRANCH_QUERY } from "./queries.ts";
import type { DefaultBranchHead } from "./types.ts";

interface RawDefaultBranch {
  repository: {
    defaultBranchRef: { name: string; target: { oid: string } | null } | null;
  };
}

/** A default branch's name and head commit sha, or null for a repository with no commits. */
export async function fetchDefaultBranchHead(
  repo: string,
  transport: GhTransport = defaultTransport,
  clock: Clock = systemClock,
): Promise<DefaultBranchHead | null> {
  const { owner, name } = requireRepo(repo);
  const data = await graphql<RawDefaultBranch>(transport, DEFAULT_BRANCH_QUERY, { owner, name }, clock);
  const ref = data.repository.defaultBranchRef;
  if (ref === null || ref.target === null) return null;
  return { name: ref.name, sha: ref.target.oid };
}
