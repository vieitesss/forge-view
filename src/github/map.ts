// GitHub's answers to this layer's own types. Pure: every function here maps a response
// already in hand, so a recorded fixture is all a test needs.

import type { Connection } from "./gh.ts";
import { linksOf } from "./links.ts";
import type {
  ChangedFile,
  CheckRun,
  Comment,
  Item,
  ItemKind,
  ItemState,
  RepoItems,
  ReviewThread,
} from "./types.ts";

/** A repository listing carries an excerpt; opening the Item fetches the whole body. */
export const BODY_EXCERPT = 300;

/** How far back merged PRs and closed issues are listed. */
export const RECENT_MS = 30 * 24 * 60 * 60 * 1000;

export interface RawItem {
  number: number;
  title: string;
  state: ItemState;
  url: string;
  updatedAt: string;
  body: string;
  author: { login: string } | null;
  /** Only a PR records Closing Links. */
  closingIssuesReferences?: { nodes: Array<{ number: number; repository: { nameWithOwner: string } }> };
  /** Only a PR is a draft. */
  isDraft?: boolean;
  mergedAt?: string | null;
  closedAt?: string | null;
}

export interface RawRepo {
  nameWithOwner: string;
  url: string;
  openPRs: Connection<RawItem>;
  openIssues: Connection<RawItem>;
  mergedPRs: Connection<RawItem>;
  closedIssues: Connection<RawItem>;
}

export interface RawComment {
  author: { login: string } | null;
  body: string;
  createdAt: string;
  url: string;
  path?: string | null;
  line?: number | null;
}

export interface RawThread {
  isResolved: boolean;
  isOutdated: boolean;
  comments: { nodes: RawComment[] };
}

export type RawCheckContext =
  | { __typename: "CheckRun"; name: string; status: string; conclusion: string | null; detailsUrl: string | null }
  | { __typename: "StatusContext"; context: string; state: string; targetUrl: string | null };

export interface RawRollup {
  contexts: { nodes: RawCheckContext[] };
}

export interface RawIssue extends RawItem {
  comments: Connection<RawComment>;
}

export interface RawPullRequest extends RawItem {
  comments: Connection<RawComment>;
  reviewThreads: Connection<RawThread>;
  statusCheckRollup: RawRollup | null;
}

export interface RawFile {
  filename: string;
  additions: number;
  deletions: number;
  patch?: string | null;
}

function shape(raw: RawItem, repo: string, kind: ItemKind, body: string): Item {
  const fullBody = raw.body ?? "";
  return {
    repo,
    number: raw.number,
    kind,
    title: raw.title,
    state: raw.state,
    author: raw.author?.login ?? null,
    url: raw.url,
    updatedAt: raw.updatedAt,
    body,
    isDraft: raw.isDraft ?? false,
    mergedAt: raw.mergedAt ?? null,
    closedAt: raw.closedAt ?? null,
    // Parsed from the whole body: an excerpt can cut a reference in half.
    links: linksOf(fullBody, repo, raw.number, closingTargets(raw)),
  };
}

function closingTargets(raw: RawItem): Array<{ repo: string; number: number }> {
  return (raw.closingIssuesReferences?.nodes ?? []).map((node) => ({
    repo: node.repository.nameWithOwner,
    number: node.number,
  }));
}

/** An Item as a repository listing shows it: body excerpted to keep the payload small. */
export const toItem = (raw: RawItem, repo: string, kind: ItemKind): Item =>
  shape(raw, repo, kind, (raw.body ?? "").slice(0, BODY_EXCERPT));

/** An Item as its own page shows it: the whole body. */
export const toFullItem = (raw: RawItem, repo: string, kind: ItemKind): Item =>
  shape(raw, repo, kind, raw.body ?? "");

/** An Item merged or closed inside the last 30 days. */
export const recent = (at: string | null | undefined, now: number): boolean =>
  at != null && Date.parse(at) >= now - RECENT_MS;

/** One repository's listing. `viewer` is the owner's login, which marks In-flight PRs. */
export function mapRepo(response: { repository: RawRepo }, viewer: string, now = Date.now()): RepoItems {
  const repository = response.repository;
  const repo = repository.nameWithOwner;
  const inWindow = (raw: RawItem): boolean => recent(raw.mergedAt ?? raw.closedAt, now);

  return {
    repo,
    url: repository.url,
    openPRs: repository.openPRs.nodes.map((raw) => ({
      ...toItem(raw, repo, "pr"),
      inFlight: raw.author?.login === viewer,
    })),
    openIssues: repository.openIssues.nodes.map((raw) => toItem(raw, repo, "issue")),
    mergedLast30Days: repository.mergedPRs.nodes.filter(inWindow).map((raw) => toItem(raw, repo, "pr")),
    closedLast30Days: repository.closedIssues.nodes.filter(inWindow).map((raw) => toItem(raw, repo, "issue")),
  };
}

export function toComment(raw: RawComment): Comment {
  return {
    author: raw.author?.login ?? null,
    body: raw.body ?? "",
    createdAt: raw.createdAt,
    url: raw.url,
    path: raw.path ?? null,
    line: raw.line ?? null,
  };
}

export function toThread(raw: RawThread): ReviewThread {
  return {
    resolved: raw.isResolved,
    outdated: raw.isOutdated,
    comments: raw.comments.nodes.map(toComment),
  };
}

/** Check runs and the older status contexts, as one list of checks. */
export function toChecks(rollup: RawRollup | null | undefined): CheckRun[] {
  return (rollup?.contexts.nodes ?? []).map((context) =>
    context.__typename === "CheckRun"
      ? { name: context.name, status: context.status, conclusion: context.conclusion, url: context.detailsUrl }
      : { name: context.context, status: context.state, conclusion: null, url: context.targetUrl },
  );
}

export function toFiles(raw: RawFile[]): ChangedFile[] {
  return raw.map((file) => ({
    path: file.filename,
    additions: file.additions,
    deletions: file.deletions,
    patch: file.patch ?? null,
  }));
}
