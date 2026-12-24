// GitHub's answers to this layer's own types. Pure: every function here maps a response
// already in hand, so a recorded fixture is all a test needs.

import type { Connection } from "./gh.ts";
import { linksOf, type RecordedLinks } from "./links.ts";
import type {
  ChangedFile,
  CheckRun,
  ChecksState,
  Comment,
  Commit,
  DiffSide,
  FullItem,
  Item,
  ItemKind,
  ItemState,
  LinkTarget,
  PullRequest,
  RepoItems,
  ReviewDecision,
  CopilotStatus,
  CopilotVerdict,
  Review,
  ReviewThread,
  Mergeable,
  MergeState,
  MergeStateStatus,
} from "./types.ts";

/** How far back closed PRs and closed issues are listed. */
export const RECENT_MS = 30 * 24 * 60 * 60 * 1000;

/** A recorded Link's target, as GitHub lists it: null in a connection when the viewer cannot see it. */
export interface RawLinkNode {
  number: number;
  repository: { nameWithOwner: string };
}

export interface RawItem {
  number: number;
  title: string;
  state: ItemState;
  url: string;
  updatedAt: string;
  body: string;
  /** Only an Item's own page asks: a listing carries the body as plain Markdown only. */
  bodyHTML?: string;
  author: { login: string } | null;
  /** Only a PR records Closing Links, and only an Issue records its sub-issues and parent. */
  closingIssuesReferences?: { nodes: Array<RawLinkNode | null> };
  /** Only an Issue has sub-issues; 100 is GitHub's cap, so the list is never cut. */
  subIssues?: { nodes: Array<RawLinkNode | null> };
  /** Only an Issue that is itself a sub-issue has a parent. */
  parent?: RawLinkNode | null;
  /** At most 100 labels per Item, so one page is never cut; GitHub answers a null node for a label the viewer cannot see. */
  labels?: { nodes: Array<RawLabel | null> };
  /** Only a PR is a draft. */
  isDraft?: boolean;
  mergedAt?: string | null;
  closedAt?: string | null;
  /** Only a PR has a review decision. */
  reviewDecision?: ReviewDecision | null;
  /** Only a PR has checks: the rollup of its latest commit. */
  lastCommit?: { nodes: Array<{ commit: { statusCheckRollup: { state: string } | null } }> };
  /** Only a PR: its last three reviews, all of them Copilot's because the query filters by author. */
  copilotReviews?: { nodes: RawCopilotReview[] };
  /** Only a PR: the latest review of each of its reviewers, which is all a review flag needs. */
  latestReviews?: { nodes: RawLatestReview[] };
  /** Only a PR: who was asked to review, Copilot among them while a review is pending. */
  reviewRequests?: { nodes: Array<{ requestedReviewer: RawRequestedReviewer | null }> };
  /** Only a PR page asks: GitHub's word for whether it can merge, and whether it is behind. */
  mergeable?: string;
  mergeStateStatus?: string;
  viewerCanUpdateBranch?: boolean;
}

export interface RawLabel {
  name: string;
  color: string;
}

/** One of Copilot's reviews; its body is where the heading lives. */
export interface RawCopilotReview {
  body: string;
}

/** One reviewer's latest review. `__typename` is GitHub's own name for the reviewer: a `Bot` is nobody's approval. */
export interface RawLatestReview {
  state: string;
  author: { __typename?: string; login?: string } | null;
}
/** A requested reviewer. A user or Bot has a login; a team has a slug, so no login. */
export interface RawRequestedReviewer {
  __typename: string;
  login?: string;
}

export interface RawRepo {
  nameWithOwner: string;
  url: string;
  openPRs: Connection<RawItem>;
  openIssues: Connection<RawItem>;
  closedPRs: Connection<RawItem>;
  closedIssues: Connection<RawItem>;
}

export interface RawComment {
  author: { login: string } | null;
  body: string;
  bodyHTML?: string;
  createdAt: string;
  url: string;
  path?: string | null;
  line?: number | null;
  /** Only a review comment carries one: the review it came from. */
  pullRequestReview?: { id: string } | null;
  /** Only a review comment carries one: the commit it was written on, which a thread takes from its first. */
  originalCommit?: { oid: string } | null;
}

export interface RawReview {
  id: string;
  author: { login: string } | null;
  body: string;
  bodyHTML?: string;
  state: Review["state"];
  submittedAt: string | null;
  url: string;
}

export interface RawThread {
  isResolved: boolean;
  isOutdated: boolean;
  /** Where it sits in the Diff: the file, its line range and the side, all on the thread itself. */
  path: string;
  line?: number | null;
  originalLine?: number | null;
  startLine?: number | null;
  originalStartLine?: number | null;
  diffSide?: string;
  comments: { nodes: RawComment[] };
}

export type RawCheckContext =
  | { __typename: "CheckRun"; name: string; status: string; conclusion: string | null; detailsUrl: string | null }
  | { __typename: "StatusContext"; context: string; state: string; targetUrl: string | null };

export interface RawRollup {
  contexts: { nodes: RawCheckContext[] };
}

export interface RawCommit {
  oid: string;
  abbreviatedOid: string;
  /** The whole message: its first line is the headline. GitHub's `messageHeadline` is cut at 70
   * columns with an ellipsis, so a long subject came back shortened. */
  message: string;
  committedDate: string;
  url: string;
  author: { name: string | null; user: { login: string } | null } | null;
}

export interface RawIssue extends RawItem {
  comments: Connection<RawComment>;
}

export interface RawPullRequest extends RawItem {
  /** The branches the PR comes from and merges into, and whether the viewer opened it: only the PR page asks. */
  headRefName: string;
  baseRefName: string;
  /** The SHA of the head branch's last commit: the commit a Note written now is anchored to. */
  headRefOid?: string;
  viewerDidAuthor: boolean;
  /** Whether the head branch belongs to another repository: the PR came from a fork. */
  isCrossRepository: boolean;
  comments: Connection<RawComment>;
  reviewThreads: Connection<RawThread>;
  reviews: Connection<RawReview>;
  statusCheckRollup: RawRollup | null;
  commits: { nodes: Array<{ commit: RawCommit }> };
}

export interface RawFile {
  filename: string;
  additions: number;
  deletions: number;
  patch?: string | null;
}

function shape(raw: RawItem, repo: string, kind: ItemKind): Item {
  const body = raw.body ?? "";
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
    labels: (raw.labels?.nodes ?? []).flatMap((label) => (label === null ? [] : [{ name: label.name, color: label.color }])),
    links: linksOf(body, repo, raw.number, recordedLinks(raw)),
  };
}

/** The Links GitHub recorded about an Item: a PR's Closing Links, an issue's sub-issues and parent. */
function recordedLinks(raw: RawItem): RecordedLinks {
  const target = (node: RawLinkNode): LinkTarget => ({ repo: node.repository.nameWithOwner, number: node.number });
  /** A connection's nodes, less the ones the viewer cannot see: GitHub answers those as null. */
  const targets = (nodes: Array<RawLinkNode | null> | undefined): LinkTarget[] =>
    (nodes ?? []).flatMap((node) => (node === null ? [] : [target(node)]));
  return {
    closing: targets(raw.closingIssuesReferences?.nodes),
    subIssues: targets(raw.subIssues?.nodes),
    parent: raw.parent === null || raw.parent === undefined ? null : target(raw.parent),
  };
}

/** An Item as a repository listing shows it: the whole body, as Markdown, so a Preview can show it all. */
export const toItem = (raw: RawItem, repo: string, kind: ItemKind): Item => shape(raw, repo, kind);

/** An Item as its own page shows it: the whole body, and GitHub's HTML for it. */
export const toFullItem = (raw: RawItem, repo: string, kind: ItemKind): FullItem => ({
  ...shape(raw, repo, kind),
  bodyHTML: raw.bodyHTML ?? "",
});

const CHECKS = new Map<string, ChecksState>([
  ["SUCCESS", "SUCCESS"],
  ["FAILURE", "FAILURE"],
  ["ERROR", "FAILURE"],
  ["PENDING", "PENDING"],
  ["EXPECTED", "PENDING"],
]);

const REVIEW_DECISIONS = new Map<string, ReviewDecision>([
  ["APPROVED", "APPROVED"],
  ["CHANGES_REQUESTED", "CHANGES_REQUESTED"],
  ["REVIEW_REQUIRED", "REVIEW_REQUIRED"],
]);

const MERGEABLE = new Map<string, Mergeable>([
  ["MERGEABLE", "MERGEABLE"],
  ["CONFLICTING", "CONFLICTING"],
  ["UNKNOWN", "UNKNOWN"],
]);

const MERGE_STATES = new Map<string, MergeStateStatus>(
  (["BEHIND", "BLOCKED", "CLEAN", "DIRTY", "DRAFT", "HAS_HOOKS", "UNKNOWN", "UNSTABLE"] as const).map((status) => [status, status]),
);

/** The three headings Copilot's overview opens with, and the Verdict each one means. */
const COPILOT_HEADINGS: Array<[string, CopilotVerdict]> = [
  ["\u{1F7E2}", "green"],
  ["\u{1F535}", "blue"],
  ["\u{1F7E1}", "yellow"],
];

/** A Copilot review body's Verdict: the first of its three headings, else null. */
export function copilotVerdict(body: string): CopilotVerdict | null {
  let first: { at: number; verdict: CopilotVerdict } | null = null;
  for (const [emoji, verdict] of COPILOT_HEADINGS) {
    const at = body.indexOf(emoji);
    if (at !== -1 && (first === null || at < first.at)) first = { at, verdict };
  }
  return first?.verdict ?? null;
}

/**
 * Copilot reviews and is requested as `copilot-pull-request-reviewer`, a Bot; GitHub has also
 * used `copilot`. Only those exact logins count — one that merely starts with `copilot` is a
 * person — and the match folds case.
 */
const COPILOT_LOGIN = /^(copilot-pull-request-reviewer|copilot)(\[bot\])?$/i;

const isCopilot = (login: string | undefined | null): boolean => COPILOT_LOGIN.test(login ?? "");

/**
 * Copilot's status on a PR: the Verdict of the newest of its reviews that heads with one, and
 * whether a review is pending. The reviews arrive already filtered to Copilot's own.
 */
export function copilotOf(raw: Pick<RawItem, "copilotReviews" | "reviewRequests">): CopilotStatus {
  const reviews = raw.copilotReviews?.nodes ?? [];
  const verdict = reviews.reduceRight<CopilotVerdict | null>(
    (found, review) => found ?? copilotVerdict(review.body),
    null,
  );
  const pending = (raw.reviewRequests?.nodes ?? []).some((node) => isCopilot(node.requestedReviewer?.login));

  return { verdict, pending };
}

/**
 * A PR's merge state. `CONFLICTING` is the one a person has to resolve in GitHub, `BEHIND` the
 * one an update of the branch fixes. GitHub's values this app does not know say nothing.
 */
export function toMergeState(raw: Pick<RawItem, "mergeable" | "mergeStateStatus" | "viewerCanUpdateBranch">): MergeState {
  return {
    mergeable: MERGEABLE.get(raw.mergeable ?? "") ?? "UNKNOWN",
    status: MERGE_STATES.get(raw.mergeStateStatus ?? "") ?? null,
    viewerCanUpdateBranch: raw.viewerCanUpdateBranch === true,
  };
}

/** An open PR as a listing shows it: an Item plus its checks, review decision and Copilot status. */
export const toPullRequest = (raw: RawItem, repo: string): PullRequest => ({
  ...toItem(raw, repo, "pr"),
  checks: CHECKS.get(raw.lastCommit?.nodes[0]?.commit.statusCheckRollup?.state ?? "") ?? null,
  reviewDecision: reviewDecisionOf(raw),
  copilot: copilotAsked(raw) ? copilotOf(raw) : null,
});

/**
 * The review decision a row shows. GitHub gives none when the base branch's rules ask for no
 * review, and then the reviews decide: a human's outstanding change request wins, then a human's
 * approval, and a PR no human has approved needs one. A Bot's review, Copilot's among them, is
 * no approval, and a review nobody wrote says nothing.
 */
export function reviewDecisionOf(raw: Pick<RawItem, "reviewDecision" | "latestReviews">): ReviewDecision {
  const decided = REVIEW_DECISIONS.get(raw.reviewDecision ?? "");
  if (decided !== undefined) return decided;
  const human = (raw.latestReviews?.nodes ?? []).filter(({ author }) => author !== null && author.__typename !== "Bot");
  if (human.some((review) => review.state === "CHANGES_REQUESTED")) return "CHANGES_REQUESTED";
  return human.some((review) => review.state === "APPROVED") ? "APPROVED" : "REVIEW_REQUIRED";
}

/** Only a query that asked for Copilot's fields can say anything about them. */
const copilotAsked = (raw: Pick<RawItem, "copilotReviews" | "reviewRequests">): boolean =>
  raw.copilotReviews !== undefined || raw.reviewRequests !== undefined;

/** An Item merged or closed inside the last 30 days. */
export const recent = (at: string | null | undefined, now: number): boolean =>
  at != null && Date.parse(at) >= now - RECENT_MS;

/** One repository's listing. `viewer` is the owner's login, which marks In-flight PRs. */
export function mapRepo(response: { repository: RawRepo }, viewer: string, now: number): RepoItems {
  const repository = response.repository;
  const repo = repository.nameWithOwner;
  const inWindow = (raw: RawItem): boolean => recent(raw.mergedAt ?? raw.closedAt, now);

  return {
    repo,
    url: repository.url,
    openPRs: repository.openPRs.nodes.map((raw) => ({
      ...toPullRequest(raw, repo),
      inFlight: raw.author?.login?.toLowerCase() === viewer.toLowerCase(),
    })),
    openIssues: repository.openIssues.nodes.map((raw) => toItem(raw, repo, "issue")),
    closedPRsLast30Days: repository.closedPRs.nodes.filter(inWindow).map((raw) => toItem(raw, repo, "pr")),
    closedLast30Days: repository.closedIssues.nodes.filter(inWindow).map((raw) => toItem(raw, repo, "issue")),
  };
}

export function toComment(raw: RawComment): Comment {
  return {
    author: raw.author?.login ?? null,
    body: raw.body ?? "",
    bodyHTML: raw.bodyHTML ?? "",
    createdAt: raw.createdAt,
    url: raw.url,
    path: raw.path ?? null,
    line: raw.line ?? null,
    reviewId: raw.pullRequestReview?.id ?? null,
  };
}

export function toReview(raw: RawReview): Review {
  return {
    id: raw.id,
    author: raw.author?.login ?? null,
    body: raw.body ?? "",
    bodyHTML: raw.bodyHTML ?? "",
    state: raw.state,
    submittedAt: raw.submittedAt ?? "",
    url: raw.url,
  };
}

/**
 * GitHub's two sides of a Diff, and where a thread whose side this app does not know sits: the new
 * file, which is where an inline comment usually is, so an unknown side never hides a thread.
 */
const DIFF_SIDES = new Map<string, DiffSide>([
  ["LEFT", "LEFT"],
  ["RIGHT", "RIGHT"],
]);

/** A review thread: its state, where it sits in the Diff, the commit it was written on, its comments. */
export function toThread(raw: RawThread): ReviewThread {
  const [first] = raw.comments.nodes;
  return {
    resolved: raw.isResolved,
    outdated: raw.isOutdated,
    path: raw.path,
    line: raw.line ?? null,
    originalLine: raw.originalLine ?? null,
    startLine: raw.startLine ?? null,
    originalStartLine: raw.originalStartLine ?? null,
    diffSide: DIFF_SIDES.get(raw.diffSide ?? "") ?? "RIGHT",
    originalCommit: first?.originalCommit?.oid ?? null,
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

/** The first line of `text`, whatever line endings wrote it. */
const firstLine = (text: string): string => text.split(/\r?\n/, 1)[0] ?? "";

export function toCommit(raw: RawCommit): Commit {
  return {
    oid: raw.oid,
    abbreviatedOid: raw.abbreviatedOid,
    headline: firstLine(raw.message),
    author: raw.author?.user?.login || raw.author?.name || null,
    committedDate: raw.committedDate,
    url: raw.url,
  };
}

export function toFiles(raw: RawFile[]): ChangedFile[] {
  return raw.map((file) => ({
    path: file.filename,
    additions: file.additions,
    deletions: file.deletions,
    patch: file.patch ?? null,
  }));
}
