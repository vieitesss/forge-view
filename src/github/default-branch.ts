// A Tracked Repository's default branch: its head commit, and the README GitHub picks for that
// commit. A default branch head moves, so its caller reads it afresh; a commit never changes, so
// its README is keyed by the head's sha. This layer only reads GitHub and knows no Allowlist policy.

import { systemClock, type Clock } from "../clock.ts";
import { requireRepo } from "../repo-id.ts";
import { conditionalGet, defaultTransport, graphql, rest, restOrNull, type GhTransport } from "./gh.ts";
import { DEFAULT_BRANCH_QUERY } from "./queries.ts";
import type { DefaultBranchHead, Readme } from "./types.ts";

interface RawDefaultBranch {
  repository: {
    defaultBranchRef: { name: string; target: { oid: string } | null } | null;
  };
}

interface RawReadme {
  path: string;
  content: string;
  encoding: string;
  html_url: string;
}

/** What one conditional check of a default branch's head learned. */
export type DefaultBranchProbe =
  | { status: "unchanged"; etag: string | null }
  | { status: "head"; sha: string; etag: string | null }
  | { status: "empty"; etag: string | null };

/**
 * Checks the default branch's head with one conditional REST request over its commits, unnamed so
 * GitHub uses the default branch. A 304 is unchanged, and a 409 is a repository with no commits.
 */
export async function probeDefaultBranchHead(
  repo: string,
  etag: string | null,
  transport: GhTransport = defaultTransport,
  clock: Clock = systemClock,
): Promise<DefaultBranchProbe> {
  const { owner, name } = requireRepo(repo);
  const answer = await conditionalGet(
    transport,
    `repos/${owner}/${name}/commits?per_page=1`,
    etag,
    clock,
    [409],
  );
  if (answer.status === 304) return { status: "unchanged", etag: answer.etag };
  // GitHub answers 409 for a repository with no commits: an answer, not a failure.
  if (answer.status === 409) return { status: "empty", etag: answer.etag };
  const commits = JSON.parse(answer.body) as Array<{ sha?: unknown }>;
  const first = commits[0];
  if (first === undefined) return { status: "empty", etag: answer.etag };
  if (typeof first.sha !== "string" || first.sha === "") {
    throw new Error("GET commits: first commit has no sha");
  }
  return { status: "head", sha: first.sha, etag: answer.etag };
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

/**
 * The README GitHub picks for a commit, or null when the commit has none. Its `text` is null when
 * GitHub does not inline it. A 404 is only "no README" once the commit itself still reads.
 */
export async function fetchReadme(
  repo: string,
  sha: string,
  transport: GhTransport = defaultTransport,
  clock: Clock = systemClock,
): Promise<Readme | null> {
  const { owner, name } = requireRepo(repo);
  const raw = await restOrNull<RawReadme>(
    transport,
    `repos/${owner}/${name}/readme?ref=${encodeURIComponent(sha)}`,
    clock,
  );
  if (raw === null) {
    // A 404 also answers for a commit the login cannot read, or one that does not exist, so
    // confirm the commit reads before taking the 404 as "this commit has no README".
    await rest<unknown>(transport, `repos/${owner}/${name}/commits/${encodeURIComponent(sha)}`, clock);
    return null;
  }
  return {
    path: raw.path,
    // GitHub answers `encoding: "none"` with no content for a file over 1 MB; it is still a README.
    text: raw.encoding === "none" ? null : Buffer.from(raw.content, "base64").toString("utf8"),
    htmlUrl: raw.html_url,
  };
}
