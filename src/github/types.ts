// Domain types for the read-only GitHub layer. The vocabulary is GLOSSARY.md's:
// Tracked Repository, Item, In-flight PR, Link, Closing Link. Nothing here talks to
// GitHub; `gh.ts` does, and `repo.ts` / `item.ts` shape its answers into these.

/**
 * Bumped whenever a cached type below (`RepoItems`, `ItemDetail`), the store's key layout or
 * its cache tables change. `store.test.ts` pins a hash of those shapes next to this number.
 */
export const CACHE_SCHEMA_VERSION = 19;

export type ItemKind = "pr" | "issue";
export type ItemState = "OPEN" | "CLOSED" | "MERGED";

/** Another Item a Link points at. Kind is unknown until the target is fetched. */
export interface LinkTarget {
  /** `owner/name`, as GitHub wrote it. */
  repo: string;
  number: number;
}

/**
 * How a Link relates its two Items, seen from the Item that holds it: a pull request closes the
 * target, the target is this issue's sub-issue, the target is this issue's parent, or it is any
 * other reference. GitHub records the first three: the Closing Link, the sub-issues and the parent.
 * Only a mention is read from text.
 */
export type LinkKind = "closing" | "sub-issue" | "parent" | "mention";

/** A Link between Items: `kind` says how, from the Item that holds it. */
export interface Link extends LinkTarget {
  kind: LinkKind;
}

/** A GitHub label on an Item. */
export interface Label {
  name: string;
  /** Six hex digits, no `#`, as GitHub gives it. */
  color: string;
}

export interface Item {
  /** `owner/name` of the Tracked Repository holding this Item. */
  repo: string;
  number: number;
  kind: ItemKind;
  title: string;
  state: ItemState;
  author: string | null;
  url: string;
  updatedAt: string;
  /** The whole body, as Markdown. */
  body: string;
  /** A PR opened as a draft. Always false for an issue. */
  isDraft: boolean;
  /** When the PR merged; null unless it did. Always null for an issue. */
  mergedAt: string | null;
  /** When it closed without merging; null otherwise. */
  closedAt: string | null;
  /** In GitHub's order; empty when it has none. */
  labels: Label[];
  links: Link[];
}

/** A PR GitHub still calls a draft: draft applies only while the PR is open, because a draft closed
 * without merging is a closed PR to GitHub, and its pages and rows say closed. */
export const isDraft = (item: Pick<Item, "kind" | "state" | "isDraft">): boolean =>
  item.kind === "pr" && item.state === "OPEN" && item.isDraft;

/** The overall state of a PR's checks on its latest commit; null when it has none. */
export type ChecksState = "SUCCESS" | "FAILURE" | "PENDING";
export type ReviewDecision = "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED";

/** What the heading of Copilot's latest review says; null when it said none of the three. */
export type CopilotVerdict = "green" | "blue" | "yellow";

/** Copilot's status on a PR: the verdict of its latest review, and whether one is pending. */
export interface CopilotStatus {
  verdict: CopilotVerdict | null;
  pending: boolean;
}

/** Whether GitHub can merge a PR: `CONFLICTING` means it cannot, without a human. */
export type Mergeable = "MERGEABLE" | "CONFLICTING" | "UNKNOWN";

/** How a PR stands against its base branch. `BEHIND` is the one an update of the branch fixes. */
export type MergeStateStatus =
  | "BEHIND"
  | "BLOCKED"
  | "CLEAN"
  | "DIRTY"
  | "DRAFT"
  | "HAS_HOOKS"
  | "UNKNOWN"
  | "UNSTABLE";

/** A PR's merge state, and whether the owner may ask GitHub to bring its branch up to date. */
export interface MergeState {
  mergeable: Mergeable;
  /** Null when GitHub said a value this app does not know, so nothing is rendered for it. */
  status: MergeStateStatus | null;
  viewerCanUpdateBranch: boolean;
}

/** Whether GitHub can merge the base branch into this PR's head, and says it is behind it: the one
 * branch write the TUI offers. A detail cached before the merge state was fetched has none. */
export const behindBase = (item: Pick<Item, "kind" | "state">, merge: MergeState | null): boolean =>
  item.kind === "pr" &&
  item.state === "OPEN" &&
  merge != null &&
  merge.mergeable !== "CONFLICTING" &&
  merge.viewerCanUpdateBranch &&
  merge.status === "BEHIND";

/** What an open PR row shows beyond an Item. An issue has neither. */
export interface PullRequest extends Item {
  checks: ChecksState | null;
  /** GitHub's decision, or — when it gives none — the one its latest reviews imply. */
  reviewDecision: ReviewDecision | null;
  /**
   * Copilot's one icon: never reviewed, a request pending, or its latest Verdict. Null when
   * the query did not ask for it.
   */
  copilot: CopilotStatus | null;
}

/** An open PR listed for its repository, marked as In-flight when the owner authored it. */
export interface ListedPR extends PullRequest {
  inFlight: boolean;
}

export interface RepoItems {
  repo: string;
  url: string;
  openPRs: ListedPR[];
  openIssues: Item[];
  /** PRs merged, or closed without merging, in the last 30 days. A closed row shows no checks
   * or review decision, so it is an Item. */
  closedPRsLast30Days: Item[];
  /** Issues closed in the last 30 days. */
  closedLast30Days: Item[];
}

export interface Comment {
  author: string | null;
  body: string;
  /** GitHub's rendering of `body`, sanitised: the page inserts it as is. */
  bodyHTML: string;
  createdAt: string;
  url: string;
  /** Review comments hang on a file and line; ordinary comments have neither. */
  path: string | null;
  line: number | null;
  /**
   * The review a review comment came from: the one whose threads it belongs to, though a reply made
   * later joins it from a review of its own. Null for an ordinary comment, and for a review comment
   * GitHub no longer ties to a review.
   */
  reviewId: string | null;
}

/** What a GitHub Comment whose author GitHub left out is shown as: GitHub gives `null`, and every
 * reader of one needs the same word for it. */
export const GHOST_AUTHOR = "ghost";

/** Which side of a Diff a line belongs to: the file as it was, or as the change leaves it. */
export type DiffSide = "LEFT" | "RIGHT";

export interface ReviewThread {
  resolved: boolean;
  outdated: boolean;
  /** The file it hangs on, as GitHub gives it: a thread always has one. */
  path: string;
  /** The last line of its range on `diffSide`, or null once GitHub no longer places it there. */
  line: number | null;
  /** The line it was written on, which GitHub keeps once the code moves away. */
  originalLine: number | null;
  /** The first line of its range on `diffSide`; null when it covers one line. */
  startLine: number | null;
  /** The first line of the range it was written on; null when it covered one line. */
  originalStartLine: number | null;
  /** The side of the Diff it sits on. */
  diffSide: DiffSide;
  /**
   * The commit it was written on: the original commit of its first comment, since GitHub records
   * that on each comment. Null when GitHub gave none.
   */
  originalCommit: string | null;
  comments: Comment[];
}

/** A PR review as a whole: its summary body and verdict, apart from its inline comments. */
export interface Review {
  /** GitHub's node id, which a review comment names as the review it belongs to. */
  id: string;
  author: string | null;
  /** Empty when the reviewer only left inline comments. */
  body: string;
  /** GitHub's rendering of `body`, sanitised: the page inserts it as is. */
  bodyHTML: string;
  state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" | "DISMISSED" | "PENDING";
  submittedAt: string;
  url: string;
}

export interface CheckRun {
  name: string;
  status: string;
  conclusion: string | null;
  url: string | null;
}

/** Which of three groups a check counts in. */
export type CheckGroup = "failing" | "pending" | "success";

/** The checks GitHub counts as failing and as passing; anything else has yet to report. */
const FAILED = /fail|error|cancel|timed|action_required/;
const PASSED = /success|passed|neutral|skipped/;

/** Which group a check falls in, from its conclusion, or its status while it has none. */
export const groupOfCheck = (check: CheckRun): CheckGroup => {
  const state = (check.conclusion ?? check.status).toLowerCase();
  if (FAILED.test(state)) return "failing";
  return PASSED.test(state) ? "success" : "pending";
};

export interface ChangedFile {
  path: string;
  additions: number;
  deletions: number;
  /** Unified diff hunk; null for binary files and diffs GitHub will not render. */
  patch: string | null;
}

/** One commit's changed files and the sha of its first parent, or null for a root commit. */
export interface CommitFiles {
  files: ChangedFile[];
  parent: string | null;
}

/** What one entry of a commit's file tree is. */
export type TreeEntryKind = "file" | "folder" | "symlink" | "submodule";

/** One entry of a commit's file tree, in GitHub's order. */
export interface TreeEntry {
  path: string;
  kind: TreeEntryKind;
  /** The blob sha of a file or symlink; null for a folder or submodule. */
  sha: string | null;
  /** The size in bytes of a file or symlink; null for a folder or submodule. */
  size: number | null;
}

/** A commit's whole file tree as GitHub lists it recursively. */
export interface CommitTree {
  entries: TreeEntry[];
  /** True when GitHub cut the listing short because the repository has too many entries. */
  truncated: boolean;
}

/** What a blob's bytes decode to: its text, or its size when they are binary. */
export type BlobContents =
  | { kind: "text"; text: string }
  | { kind: "binary"; size: number };

/** What reading one file of a commit answers: its decoded blob, or its size when it is too large. */
export type FileContents = BlobContents | { kind: "too-large"; size: number };

/** A Tracked Repository's default branch: its name as GitHub gives it and its head commit's sha. */
export interface DefaultBranchHead {
  name: string;
  sha: string;
}

/** The README GitHub picks for a commit: its path, decoded text and its GitHub page. */
export interface Readme {
  path: string;
  /**
   * The README decoded as UTF-8, as the file stands at the commit; null when GitHub does not inline
   * it (over 1 MB), leaving only its path and page.
   */
  text: string | null;
  /** GitHub's page for the README, as GitHub gave it. */
  htmlUrl: string;
}

export interface Commit {
  oid: string;
  abbreviatedOid: string;
  /** The first line of the message. */
  headline: string;
  /** GitHub login, else the git author name, else null. */
  author: string | null;
  committedDate: string;
  url: string;
}

/** The pull request a commit of a repository's history came from: its number and title. */
export interface CommitPullRequest {
  number: number;
  title: string;
}

/** A commit of a repository's history: the commit, its whole message, and the pull request it came from. */
export interface HistoryCommit extends Commit {
  /** The whole commit message, not only its headline. */
  message: string;
  /** The merged pull request of this repository that the commit came from; null when none. */
  pullRequest: CommitPullRequest | null;
}

/** One page of a repository's default branch commits, read from one commit sha. */
export interface CommitHistoryPage {
  commits: HistoryCommit[];
  /** The cursor of the next page; null at the end. */
  nextCursor: string | null;
  /** The commit sha the page was read from. */
  sha: string;
}

/**
 * An Item as its own page renders it: the whole body, and GitHub's HTML for it. A listing
 * carries the Markdown only, so only the page's own read asks for the HTML.
 */
export interface FullItem extends Item {
  /** GitHub renders `body` and sanitises the answer; the page inserts it as raw HTML. */
  bodyHTML: string;
}

export interface ItemDetail {
  item: FullItem;
  /** The PR's head branch, as GitHub reports it: the branch a write reads. Null for an issue. */
  headRefName: string | null;
  /** The SHA of that head branch's last commit: the commit a Note written now is anchored to. Null for an issue. */
  headRefOid: string | null;
  /** The PR's base branch, as GitHub reports it: the branch a conflict is resolved against. Null for an issue. */
  baseRefName: string | null;
  /**
   * Whether the PR's head is another repository's branch (a fork's). `origin` is then upstream,
   * so a push of the head branch would not land where the PR comes from. Always false for an issue.
   */
  isCrossRepository: boolean;
  /** GitHub's answer on whether the owner opened this PR: the body write's gate. Always false for an issue. */
  viewerDidAuthor: boolean;
  /** Copilot's status on a PR; null for an issue. */
  copilot: CopilotStatus | null;
  /** GitHub's review decision on a PR; null for an issue. */
  reviewDecision: ReviewDecision | null;
  /** The PR's merge state; null for an issue. */
  merge: MergeState | null;
  comments: Comment[];
  /** Always empty for an issue. */
  reviewThreads: ReviewThread[];
  /** Always empty for an issue. */
  reviews: Review[];
  /** Always empty for an issue. */
  checks: CheckRun[];
  /** Always empty for an issue. */
  files: ChangedFile[];
  /** Oldest first; the last 100 of a longer PR. Always empty for an issue. */
  commits: Commit[];
}
