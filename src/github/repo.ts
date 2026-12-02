// One Tracked Repository: a single GraphQL call for the listing, and a follow-up only when
// a list outgrows one page of 100. `mergedPRs` / `closedIssues` are ordered by UPDATED_AT,
// which is never earlier than mergedAt / closedAt: paging may stop at the 30-day edge of
// `updatedAt`, while the Items kept are the ones merged or closed inside the window.

import { systemClock, type Clock } from "../clock.ts";
import { requireRepo } from "../repo-id.ts";
import { collect, graphql, spawnRunner, type Connection, type GhRunner } from "./gh.ts";
import { mapRepo, recent, type RawItem, type RawRepo } from "./map.ts";
import {
  CLOSED_ISSUES_PAGE,
  MERGED_PRS_PAGE,
  OPEN_ISSUES_PAGE,
  OPEN_PRS_PAGE,
  REPO_QUERY,
} from "./queries.ts";
import type { RepoItems } from "./types.ts";

const withNodes = <T>(connection: Connection<T>, nodes: T[]): Connection<T> => ({ ...connection, nodes });

/**
 * Every open PR and issue of a Tracked Repository, the PRs merged and issues closed in the
 * last 30 days, each with its Links. `owner` is the viewer's login: it marks In-flight PRs.
 */
export async function fetchRepo(
  repo: string,
  owner: string,
  runner: GhRunner = spawnRunner,
  clock: Clock = systemClock,
): Promise<RepoItems> {
  const { owner: nameOwner, name } = requireRepo(repo);
  const variables = { owner: nameOwner, name };
  const data = await graphql<{ repository: RawRepo }>(runner, REPO_QUERY, variables, clock);
  const now = clock();

  const page =
    <T>(query: string, alias: string) =>
    async (after: string): Promise<Connection<T>> => {
      const next = await graphql<{ repository: Record<string, Connection<T>> }>(runner, query, {
        ...variables,
        after,
      }, clock);
      const connection = next.repository[alias];
      if (connection === undefined) throw new Error(`GraphQL: ${alias} missing from the page`);
      return connection;
    };

  // A PR merged (or an issue closed) inside the window is kept; a page whose last node was
  // last touched before it cannot be followed by a kept node, so paging stops there.
  const inWindow = (raw: RawItem): boolean => recent(raw.mergedAt ?? raw.closedAt, now);
  const touchedInWindow = (raw: RawItem): boolean => recent(raw.updatedAt, now);

  const [openPRs, openIssues, mergedPRs, closedIssues] = await Promise.all([
    collect(data.repository.openPRs, page(OPEN_PRS_PAGE, "openPRs")),
    collect(data.repository.openIssues, page(OPEN_ISSUES_PAGE, "openIssues")),
    collect(data.repository.mergedPRs, page(MERGED_PRS_PAGE, "mergedPRs"), inWindow, touchedInWindow),
    collect(data.repository.closedIssues, page(CLOSED_ISSUES_PAGE, "closedIssues"), inWindow, touchedInWindow),
  ]);

  return mapRepo(
    {
      repository: {
        ...data.repository,
        openPRs: withNodes(data.repository.openPRs, openPRs),
        openIssues: withNodes(data.repository.openIssues, openIssues),
        mergedPRs: withNodes(data.repository.mergedPRs, mergedPRs),
        closedIssues: withNodes(data.repository.closedIssues, closedIssues),
      },
    },
    owner,
    now,
  );
}
