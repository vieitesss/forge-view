// Domain types for the read-only GitHub layer. The vocabulary is GLOSSARY.md's:
// Tracked Repository, Item, In-flight PR, Link, Closing Link. Nothing here talks to
// GitHub; `gh.ts` does, and `repo.ts` / `item.ts` shape its answers into these.

export type ItemKind = "pr" | "issue";
export type ItemState = "OPEN" | "CLOSED" | "MERGED";

/** Another Item a Link points at. Kind is unknown until the target is fetched. */
export interface LinkTarget {
  /** `owner/name`, as GitHub wrote it. */
  repo: string;
  number: number;
}

/** A Link between Items. A Closing Link means "closes"; any other means "relates to". */
export interface Link extends LinkTarget {
  closing: boolean;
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
  /** An excerpt in a repository listing; the full body once the Item is fetched. */
  body: string;
  /** A PR opened as a draft. Always false for an issue. */
  isDraft: boolean;
  /** When the PR merged; null unless it did. Always null for an issue. */
  mergedAt: string | null;
  /** When it closed without merging; null otherwise. */
  closedAt: string | null;
  links: Link[];
}

/** An open PR listed for its repository, marked as In-flight when the owner authored it. */
export interface ListedPR extends Item {
  inFlight: boolean;
}

export interface RepoItems {
  repo: string;
  url: string;
  openPRs: ListedPR[];
  openIssues: Item[];
  /** PRs merged in the last 30 days. */
  mergedLast30Days: Item[];
  /** Issues closed in the last 30 days. */
  closedLast30Days: Item[];
}

export interface Comment {
  author: string | null;
  body: string;
  createdAt: string;
  url: string;
  /** Review comments hang on a file and line; ordinary comments have neither. */
  path: string | null;
  line: number | null;
}

export interface ReviewThread {
  resolved: boolean;
  outdated: boolean;
  comments: Comment[];
}

export interface CheckRun {
  name: string;
  status: string;
  conclusion: string | null;
  url: string | null;
}

export interface ChangedFile {
  path: string;
  additions: number;
  deletions: number;
  /** Unified diff hunk; null for binary files and diffs GitHub will not render. */
  patch: string | null;
}

export interface ItemDetail {
  item: Item;
  comments: Comment[];
  /** Always empty for an issue. */
  reviewThreads: ReviewThread[];
  /** Always empty for an issue. */
  checks: CheckRun[];
  /** Always empty for an issue. */
  files: ChangedFile[];
}
