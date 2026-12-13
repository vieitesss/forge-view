import { expect, test } from "bun:test";

import type { Comment, Commit, Review, ReviewThread } from "./github/index.ts";
import { historyOf } from "./history.ts";
import { reviewState } from "./marks.ts";

/** What the History rule reads off a detail; the TUI hands it the whole of one. */
type Detail = Parameters<typeof historyOf>[0];

const seed = (detail: Partial<Detail> = {}): Detail => ({ commits: [], comments: [], reviews: [], reviewThreads: [], ...detail });

const commit = (oid: string, at: string): Commit => ({ oid, abbreviatedOid: oid, headline: `commit ${oid}`, author: "ada", committedDate: at, url: `https://github.com/acme/app/commit/${oid}` });

const said = (body: string, at: string, extra: Partial<Comment> = {}): Comment => ({
  author: "ada",
  body,
  bodyHTML: "",
  createdAt: at,
  url: `https://github.com/acme/app/pull/5#${body.replaceAll(" ", "-")}`,
  path: null,
  line: null,
  reviewId: null,
  ...extra,
});

const reviewed = (id: string, at: string, extra: Partial<Review> = {}): Review => ({
  id,
  author: "carol",
  body: `the summary of ${id}`,
  bodyHTML: "",
  state: "COMMENTED",
  submittedAt: at,
  url: `https://github.com/acme/app/pull/5#${id}`,
  ...extra,
});

/** One review thread, its comments oldest first: the first one names the review it came from. Where
 * the thread sits in the Diff is not what the History reads, so one placement serves them all. */
const threadOf = (...comments: Comment[]): ReviewThread => ({
  resolved: false,
  outdated: false,
  path: "src/a.ts",
  line: 1,
  originalLine: 1,
  startLine: null,
  originalStartLine: null,
  diffSide: "RIGHT",
  originalCommit: null,
  comments,
});

/** A thread's comments' bodies, oldest first: the History nests a thread whole. */
const bodies = (thread: ReviewThread): string => thread.comments.map((comment) => comment.body).join(" / ");

/** The History's entries as they read, one label each: a review carries the threads nested in it. */
const reading = (detail: Partial<Detail>): string[] =>
  historyOf(seed(detail)).map((event) => {
    switch (event.kind) {
      case "commit":
        return `commit ${event.commit.oid}`;
      case "comment":
        return `comment ${event.comment.body}`;
      case "review":
        return `review ${event.review.id}${event.threads.length ? ` <${event.threads.map((thread) => bodies(thread.thread)).join(", ")}>` : ""}`;
      case "thread":
        return `thread ${bodies(event.thread)}`;
    }
  });

test("the History reads newest first, whatever kind an entry is", () => {
  const order = reading({
    commits: [commit("c1", "2026-05-04T10:00:00Z")],
    comments: [said("a comment", "2026-05-03T10:00:00Z")],
    reviews: [reviewed("R1", "2026-05-02T10:00:00Z")],
    // A thread no review in the list claims stands at its first comment's time.
    reviewThreads: [threadOf(said("a loose thread", "2026-05-01T10:00:00Z"))],
  });

  expect(order).toEqual(["commit c1", "comment a comment", "review R1", "thread a loose thread"]);
});

test("a thread nests under the review its first comment came from", () => {
  const events = historyOf(
    seed({
      reviewThreads: [threadOf(said("first", "2026-05-01T10:00:00Z", { reviewId: "R1" }), said("reply", "2026-05-01T11:00:00Z", { reviewId: "R1" }))],
      reviews: [reviewed("R1", "2026-05-02T10:00:00Z")],
    }),
  );

  expect(events.map((event) => event.kind)).toEqual(["review"]);
  const review = events[0];
  expect(review?.kind === "review" ? review.threads.map((thread) => bodies(thread.thread)) : null).toEqual(["first / reply"]);
});

test("a review that only left threads stays, and holds them", () => {
  expect(reading({ reviews: [reviewed("R1", "2026-05-02T10:00:00Z", { body: "", bodyHTML: "" })], reviewThreads: [threadOf(said("inline", "2026-05-01T10:00:00Z", { reviewId: "R1" }))] })).toEqual([
    "review R1 <inline>",
  ]);
});

test("a thread whose review is not listed is an entry of its own", () => {
  expect(reading({ reviews: [reviewed("R1", "2026-05-02T10:00:00Z")], reviewThreads: [threadOf(said("orphan", "2026-05-01T10:00:00Z", { reviewId: "R_gone" }))] })).toEqual([
    "review R1",
    "thread orphan",
  ]);
});

test("a reply made from another review stays in the thread it answers", () => {
  const events = historyOf(
    seed({
      reviewThreads: [threadOf(said("first", "2026-05-01T10:00:00Z", { reviewId: "R1" }), said("reply", "2026-05-03T10:00:00Z", { reviewId: "R2" }))],
      reviews: [reviewed("R1", "2026-05-02T10:00:00Z"), reviewed("R2", "2026-05-03T10:00:00Z")],
    }),
  );

  // The reply named R2, so R2 is a review of its own; the thread still hangs under R1.
  expect(events.map((event) => event.kind)).toEqual(["review", "review"]);
  const [second, first] = events.flatMap((event) => (event.kind === "review" ? [event] : []));
  expect([second?.review.id, first?.review.id]).toEqual(["R2", "R1"]);
  expect(first?.threads.map((thread) => bodies(thread.thread))).toEqual(["first / reply"]);
  // The review the reply named started no thread of its own.
  expect(second?.threads).toEqual([]);
});

test("two entries at the same instant keep the order the detail came in", () => {
  expect(reading({ commits: [commit("c1", "2026-05-02T10:00:00Z")], comments: [said("same instant", "2026-05-02T10:00:00Z")] })).toEqual([
    "commit c1",
    "comment same instant",
  ]);
});

test("a review's state reads in words, and an unknown one in its own", () => {
  expect((["APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED", "PENDING"] as const).map(reviewState)).toEqual([
    "approved",
    "changes requested",
    "commented",
    "dismissed",
    "pending",
  ]);

  // GitHub adds review states; one this build never heard of still prints words, never undefined.
  expect(reviewState("SUMMONED_FOR_A_REVIEW" as Review["state"])).toBe("summoned for a review");
});
