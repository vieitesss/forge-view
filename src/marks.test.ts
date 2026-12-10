import { expect, test } from "bun:test";

import type { CheckRun, ChecksState, ReviewDecision } from "./github/index.ts";
import { checksMark, copilotMark, reviewMark } from "./marks.ts";

/** A check as GitHub reports it: only its conclusion matters to a counts word. */
const check = (conclusion: string): CheckRun => ({ name: conclusion, status: "COMPLETED", conclusion, url: null });

/** A value GitHub added after this code was written: the tables must fall back, not draw `undefined`. */
const future = <T extends string>(value: string): T => value as unknown as T;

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

test("pending outranks a Verdict", () => {
  expect(copilotMark({ verdict: "green", pending: true })).toEqual({
    key: "copilot",
    tone: "muted",
    word: "review pending",
    label: "Copilot: review pending",
  });
});

test("failures outrank pending", () => {
  expect(checksMark("PENDING", [check("SUCCESS"), check("FAILURE"), check("PENDING")])).toMatchObject({
    tone: "bad",
    word: "1/3 checks failing",
    label: "1/3 checks failing",
  });
});

test("a counts word counts the runs in the group that wins, and the state says it alone when no run is held", () => {
  expect(checksMark("PENDING", [check("SUCCESS"), check("SUCCESS"), check("PENDING")])).toMatchObject({
    word: "1/3 checks running",
    label: "1/3 checks pending",
  });
  expect(checksMark("FAILURE", [check("CANCELLED"), check("FAILURE")])).toMatchObject({ word: "2/2 checks failing", label: "2/2 checks failing" });
  expect(checksMark("SUCCESS", [check("SUCCESS"), check("SKIPPED")])).toMatchObject({ word: "2/2 checks passing", label: "2/2 checks passing" });
  expect(checksMark("PENDING", null)?.word).toBe("checks running");
});
