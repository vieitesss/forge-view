import { expect, test } from "bun:test";

import { isDraft } from "../github/index.ts";

test("a draft applies only while the PR is open, the one rule both front ends ask", () => {
  expect(isDraft({ kind: "pr", state: "OPEN", isDraft: true })).toBe(true);
  expect(isDraft({ kind: "pr", state: "CLOSED", isDraft: true })).toBe(false);
  expect(isDraft({ kind: "pr", state: "OPEN", isDraft: false })).toBe(false);
  expect(isDraft({ kind: "issue", state: "OPEN", isDraft: false })).toBe(false);
});
