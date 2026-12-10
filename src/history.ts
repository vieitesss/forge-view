// The History tab, both front ends' one answer: the events an Item's History lists, in the order it
// lists them, and how a review's state names itself. The website renders these as HTML
// (src/web/item.ts) and the TUI draws them (src/tui/history-tab.ts); neither one decides them.

import type { Comment, Commit, ItemDetail, Review, ReviewThread } from "./github/index.ts";

/** The states GitHub reports, in the words both front ends print. A state GitHub adds later falls
 * back to its own words, so an unknown one never prints an empty line. */
const REVIEW_STATE: Record<string, string> = {
  approved: "approved",
  changes_requested: "changes requested",
  commented: "commented",
  dismissed: "dismissed",
  pending: "pending",
};

/** A review's state in the two forms its page prints: the class it takes, and the words it reads as. */
export function reviewState(state: Review["state"]): { className: string; words: string } {
  const className = state.toLowerCase();
  return { className, words: REVIEW_STATE[className] ?? className.replaceAll("_", " ") };
}

/** A review thread as an event of its own: at its first comment's time, with a key a refresh finds
 * it by, so the cursor and the folds follow the thread and not the place it was drawn. */
type ThreadEvent = { kind: "thread"; at: string; key: string; thread: ReviewThread };

/**
 * One event of the History tab: a commit, a comment, a review with a body or with threads, or a
 * review thread. A review carries the threads its first comments started, in thread order.
 */
export type HistoryEvent =
  | { kind: "commit"; at: string; key: string; commit: Commit }
  | { kind: "comment"; at: string; key: string; comment: Comment }
  | { kind: "review"; at: string; key: string; review: Review; threads: ThreadEvent[] }
  | ThreadEvent;

/** One review thread as an event, at its first comment's time, keyed by what it hangs on. */
function threadEvent(thread: ReviewThread): ThreadEvent {
  const first = thread.comments[0];
  const place = `${first?.path ?? ""}:${first?.line ?? ""}`;
  return { kind: "thread", at: first?.createdAt ?? "", key: `thread:${first?.url ?? `${place}:${first?.createdAt ?? ""}`}`, thread };
}

/** The detail the History lists: what `historyOf` reads of it, and nothing a body needs it for. */
export type HistorySource = Pick<ItemDetail, "commits" | "comments" | "reviews" | "reviewThreads">;

/**
 * The History tab's events, newest first: commits, comments, reviews, and review threads at their
 * first comment's time. A thread nests under the review its first comment came from, as GitHub shows
 * it; a reply made later names another, usually empty, review and still stays in the thread. A thread
 * whose review is not in the list is an event of its own.
 */
export function historyOf(detail: HistorySource): HistoryEvent[] {
  const threads = detail.reviewThreads.map(threadEvent);
  const byReview = new Map<string, ThreadEvent[]>();
  for (const thread of threads) {
    const reviewId = thread.thread.comments[0]?.reviewId;
    if (reviewId == null) continue;
    const under = byReview.get(reviewId);
    if (under) under.push(thread);
    else byReview.set(reviewId, [thread]);
  }
  const reviews = detail.reviews
    .map((review) => ({ review, threads: byReview.get(review.id) ?? [] }))
    // GitHub shows a review that only left inline comments: the threads are what it said.
    .filter(({ review, threads }) => review.body.trim() !== "" || threads.length > 0);
  const nested = new Set(reviews.flatMap(({ threads: own }) => own));
  const events: HistoryEvent[] = [
    ...detail.commits.map((commit): HistoryEvent => ({ kind: "commit", at: commit.committedDate, key: `commit:${commit.oid}`, commit })),
    ...detail.comments.map((comment): HistoryEvent => ({ kind: "comment", at: comment.createdAt, key: `comment:${comment.url}`, comment })),
    ...reviews.map(({ review, threads: own }): HistoryEvent => ({ kind: "review", at: review.submittedAt, key: `review:${review.url}`, review, threads: own })),
    ...threads.filter((thread) => !nested.has(thread)),
  ];
  // Newest first; a tie keeps the order the detail came in, as a stable sort does.
  return events.sort((a, b) => b.at.localeCompare(a.at));
}
