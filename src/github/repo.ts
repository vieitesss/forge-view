// One Tracked Repository: whether its listing changed, and the listing itself when it did.
// The probe is one conditional REST request over the repository's Issues (PRs are Issues too),
// so a poller can ask every minute and pay no rate limit for "still nothing". The listing is a
// single GraphQL call, and a follow-up only when a list outgrows one page of 100.
// `closedPRs` / `closedIssues` are ordered by UPDATED_AT, which is never earlier than mergedAt /
// closedAt: paging may stop at the 30-day edge of `updatedAt`, while the Items kept are the ones
// merged or closed inside the window.

import { systemClock, type Clock } from "../clock.ts";
import { requireRepo } from "../repo-id.ts";
import {
  collect,
  conditionalRest,
  defaultTransport,
  graphql,
  type ConditionalResponse,
  type Connection,
  type GhTransport,
  RateLimited,
} from "./gh.ts";
import { mapRepo, recent, type RawItem, type RawRepo } from "./map.ts";
import {
  CLOSED_ISSUES_PAGE,
  CLOSED_PRS_PAGE,
  COPILOT_QUERY,
  OPEN_ISSUES_PAGE,
  OPEN_PRS_PAGE,
  REPO_QUERY,
} from "./queries.ts";
import type { RepoItems } from "./types.ts";

const withNodes = <T>(connection: Connection<T>, nodes: T[]): Connection<T> => ({ ...connection, nodes });

/** The PR fields `COPILOT_QUERY` answers with: a number to merge by, and Copilot's status. */
type RawCopilotPR = Pick<RawItem, "number" | "copilotReviews" | "reviewRequests">;

/** What the change probe learned: whether the listing moved, and the ETag to ask with next. */
export type RepoProbe = ConditionalResponse;

/**
 * Whether anything in a Tracked Repository moved since `etag`: one conditional REST request over
 * its Issues, newest first, one per page — enough for the ETag, and PRs are listed there too.
 */
export async function probeRepo(
  repo: string,
  etag: string | null,
  transport: GhTransport = defaultTransport,
  clock: Clock = systemClock,
): Promise<RepoProbe> {
  const { owner, name } = requireRepo(repo);
  return conditionalRest(transport, `repos/${owner}/${name}/issues?state=all&sort=updated&direction=desc&per_page=1`, etag, clock);
}

/** What the Track check learned: GitHub's spelling of the repository, or why it said nothing. */
export type RepoCheck =
  | { status: "found"; repo: string }
  /** 404: no such repository, or one the owner has no access to. GitHub answers both the same. */
  | { status: "not-found" }
  /** Anything else: the network, the GitHub login, a spent rate limit. */
  | { status: "unreachable" };

/**
 * Whether a repository exists and the owner can read it, and the `owner/name` GitHub spells it
 * with. The one GitHub call tracking makes (ADR 0002, 2026-12-07): everything else is fetched
 * only once the repository is in the Allowlist. Not `rest`, because a 404 here is an answer.
 */
export async function checkRepo(repo: string, transport: GhTransport = defaultTransport): Promise<RepoCheck> {
  const { owner, name } = requireRepo(repo);
  const response = await transport({ method: "GET", path: `repos/${owner}/${name}` });
  if (response.status === 404) return { status: "not-found" };
  if (response.status < 200 || response.status >= 300) return { status: "unreachable" };
  return { status: "found", repo: (JSON.parse(response.body) as { full_name: string }).full_name };
}

/**
 * Every open PR and issue of a Tracked Repository, the PRs merged or closed without merging and
 * the issues closed in the last 30 days, each with its Links. `owner` is the viewer's login: it
 * marks In-flight PRs. It may still be on its way — a pending login gates the mapping, never the
 * reading, so the listing a cold start needs is not queued behind it.
 */
export async function fetchRepo(
  repo: string,
  owner: string | Promise<string>,
  transport: GhTransport = defaultTransport,
  clock: Clock = systemClock,
): Promise<RepoItems> {
  const { owner: nameOwner, name } = requireRepo(repo);
  const variables = { owner: nameOwner, name };

  const page =
    <T>(query: string, alias: string) =>
    async (after: string): Promise<Connection<T>> => {
      const next = await graphql<{ repository: Record<string, Connection<T>> }>(transport, query, {
        ...variables,
        after,
      }, clock);
      const connection = next.repository[alias];
      if (connection === undefined) throw new Error(`GraphQL: ${alias} missing from the page`);
      return connection;
    };

  const listing = async () => {
    const data = await graphql<{ repository: RawRepo }>(transport, REPO_QUERY, variables, clock);
    const now = clock();
    // A PR merged (or an issue closed) inside the window is kept; a page whose last node was
    // last touched before it cannot be followed by a kept node, so paging stops there.
    const inWindow = (raw: RawItem): boolean => recent(raw.mergedAt ?? raw.closedAt, now);
    const touchedInWindow = (raw: RawItem): boolean => recent(raw.updatedAt, now);

    const [openPRs, openIssues, closedPRs, closedIssues] = await Promise.all([
      collect(data.repository.openPRs, page(OPEN_PRS_PAGE, "openPRs")),
      collect(data.repository.openIssues, page(OPEN_ISSUES_PAGE, "openIssues")),
      collect(data.repository.closedPRs, page(CLOSED_PRS_PAGE, "closedPRs"), inWindow, touchedInWindow),
      collect(data.repository.closedIssues, page(CLOSED_ISSUES_PAGE, "closedIssues"), inWindow, touchedInWindow),
    ]);
    return { data, now, openPRs, openIssues, closedPRs, closedIssues };
  };

  // Copilot's status costs a query of its own: asked of every open PR, never of a merged one.
  // A status is a nicety, so a failing Copilot query costs the statuses and not the refresh —
  // except a rate limit, which the poller has to see to back off.
  const copilotPage = async (after?: string): Promise<Connection<RawCopilotPR>> => {
    const next = await graphql<{ repository: { openPRs: Connection<RawCopilotPR> } }>(transport, COPILOT_QUERY, {
      ...variables,
      after: after ?? null,
    }, clock);
    return next.repository.openPRs;
  };
  const copilotStatuses = async (): Promise<Map<number, RawCopilotPR>> => {
    const statuses = new Map<number, RawCopilotPR>();
    try {
      for (const pr of await collect(await copilotPage(), (after) => copilotPage(after))) statuses.set(pr.number, pr);
    } catch (error) {
      if (error instanceof RateLimited) throw error;
    }
    return statuses;
  };

  // The Copilot query needs nothing from the listing, so both go out together.
  const [{ data, now, openPRs, openIssues, closedPRs, closedIssues }, copilot] = await Promise.all([
    listing(),
    copilotStatuses(),
  ]);
  const withCopilot = (raw: RawItem): RawItem => {
    const status = copilot.get(raw.number);
    return status === undefined
      ? raw
      : { ...raw, copilotReviews: status.copilotReviews, reviewRequests: status.reviewRequests };
  };

  return mapRepo(
    {
      repository: {
        ...data.repository,
        openPRs: withNodes(data.repository.openPRs, openPRs.map(withCopilot)),
        openIssues: withNodes(data.repository.openIssues, openIssues),
        closedPRs: withNodes(data.repository.closedPRs, closedPRs),
        closedIssues: withNodes(data.repository.closedIssues, closedIssues),
      },
    },
    await owner,
    now,
  );
}
