import { expect, test } from "bun:test";
import { requestCopilotReview } from "./copilot.ts";
import type { GhResponse, GhRunner } from "./gh.ts";

const respond = (response: Partial<GhResponse>): { runner: GhRunner; calls: Array<{ args: string[]; input?: string }> } => {
  const calls: Array<{ args: string[]; input?: string }> = [];
  const runner: GhRunner = async (args, input) => {
    calls.push({ args, input });
    return { status: 200, body: "{}", stderr: "", headers: {}, ...response };
  };
  return { runner, calls };
};

test("requesting a Copilot review posts balanced effort to the pull's copilot-code-review endpoint", async () => {
  const { runner, calls } = respond({ status: 201, body: JSON.stringify({ node_id: "RRR_kwDOAA", state: "PENDING" }) });

  expect(await requestCopilotReview(runner, "acme/widgets", 7)).toEqual({ status: "requested" });
  expect(calls).toEqual([
    {
      args: ["api", "--include", "-X", "POST", "repos/acme/widgets/pulls/7/copilot-code-review", "--input", "-"],
      input: JSON.stringify({ review_effort: "balanced" }),
    },
  ]);
});

test("a 409 means a Copilot review is already pending", async () => {
  const { runner } = respond({ status: 409, body: JSON.stringify({ message: "Conflict" }) });

  expect(await requestCopilotReview(runner, "acme/widgets", 7)).toEqual({ status: "already-pending" });
});

test("any other answer is an error carrying GitHub's words for the owner to read", async () => {
  const refused = respond({
    status: 422,
    body: JSON.stringify({ message: "Validation Failed", failure_reason: "INVALID_REVIEW_EFFORT" }),
  });
  const unreachable = respond({ status: 0, body: "", stderr: "gh: not logged in" });

  expect(await requestCopilotReview(refused.runner, "acme/widgets", 7)).toEqual({
    status: "error",
    message: JSON.stringify({ message: "Validation Failed", failure_reason: "INVALID_REVIEW_EFFORT" }),
  });
  expect(await requestCopilotReview(unreachable.runner, "acme/widgets", 7)).toEqual({
    status: "error",
    message: "gh: not logged in",
  });
});

test("an error with no body and no stderr still names the HTTP status", async () => {
  const silent = respond({ status: 500, body: "", stderr: "" });

  expect(await requestCopilotReview(silent.runner, "acme/widgets", 7)).toEqual({ status: "error", message: "HTTP 500" });
});
