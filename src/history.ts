// The History tab, both front ends' one answer: the events an Item's History lists, in the order it
// lists them. The website renders these as HTML (src/web/item.ts) and the TUI draws them
// (src/tui/history-tab.ts); neither one decides them. A review's state names itself in src/marks.ts.

import type { Comment, Commit, ItemDetail, Review, ReviewThread } from "./github/index.ts";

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
