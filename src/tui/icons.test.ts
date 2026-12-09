import { expect, test } from "bun:test";

import { isDraft, type ChecksState, type ReviewDecision } from "../github/index.ts";
import { checksMark, reviewMark } from "./icons.ts";

/** A value GitHub added after this code was written: the tables must fall back, not draw `undefined`. */
const future = <T extends string>(value: string): T => value as unknown as T;

test("a draft applies only while the PR is open, the one rule both front ends ask", () => {
  expect(isDraft({ kind: "pr", state: "OPEN", isDraft: true })).toBe(true);
  expect(isDraft({ kind: "pr", state: "CLOSED", isDraft: true })).toBe(false);
  expect(isDraft({ kind: "pr", state: "OPEN", isDraft: false })).toBe(false);
  expect(isDraft({ kind: "issue", state: "OPEN", isDraft: false })).toBe(false);
});

test("a PR's review flag says each decision GitHub names, and an undecided PR needs a review", () => {
  expect(reviewMark({ isDraft: false, reviewDecision: "APPROVED" })).toMatchObject({ word: "approved", tone: "ok" });
  expect(reviewMark({ isDraft: false, reviewDecision: "CHANGES_REQUESTED" })).toMatchObject({
    word: "changes requested",
    tone: "bad",
  });
  expect(reviewMark({ isDraft: false, reviewDecision: "REVIEW_REQUIRED" })).toMatchObject({
    word: "review needed",
    tone: "muted",
  });
  expect(reviewMark({ isDraft: false, reviewDecision: null })).toMatchObject({ word: "review needed" });
});

test("a draft carries no review flag, and neither does a decision this code does not know", () => {
  expect(reviewMark({ isDraft: true, reviewDecision: "CHANGES_REQUESTED" })).toBeNull();
  expect(reviewMark({ isDraft: false, reviewDecision: future<ReviewDecision>("DISMISSED") })).toBeNull();
});

test("a PR's checks flag says each state GitHub names, and none when it reported none", () => {
  expect(checksMark("SUCCESS")).toMatchObject({ word: "checks passing", tone: "ok" });
  expect(checksMark("FAILURE")).toMatchObject({ word: "checks failing", tone: "bad" });
  expect(checksMark("PENDING")).toMatchObject({ word: "checks running", tone: "wait" });
  expect(checksMark(null)).toBeNull();
});

test("a checks state this code does not know draws no flag", () => {
  expect(checksMark(future<ChecksState>("QUEUED"))).toBeNull();
});
