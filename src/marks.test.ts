import { expect, test } from "bun:test";

import type { CheckRun } from "./github/index.ts";
import { checksMark, copilotMark, reviewMark } from "./marks.ts";

/** A check as GitHub reports it: only its conclusion matters to a counts word. */
const check = (conclusion: string): CheckRun => ({ name: conclusion, status: "COMPLETED", conclusion, url: null });

test("a draft carries no review flag", () => {
  expect(reviewMark({ isDraft: true, reviewDecision: "CHANGES_REQUESTED" })).toBeNull();
});

test("an undecided PR needs a review", () => {
  expect(reviewMark({ isDraft: false, reviewDecision: null })).toEqual({
    key: "review-required",
    tone: "muted",
    word: "review needed",
    label: "Review: needed",
  });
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
  });
});

test("a counts word counts the runs in the group that wins, and the state says it alone when no run is held", () => {
  expect(checksMark("PENDING", [check("SUCCESS"), check("SUCCESS"), check("PENDING")])?.word).toBe("1/3 checks running");
  expect(checksMark("FAILURE", [check("CANCELLED"), check("FAILURE")])?.word).toBe("2/2 checks failing");
  expect(checksMark("SUCCESS", [check("SUCCESS"), check("SKIPPED")])?.word).toBe("2/2 checks passing");
  expect(checksMark("PENDING", null)?.word).toBe("checks running");
});
