import { expect, test } from "bun:test";
import { graphql, RateLimited, viewer, type GhResponse, type GhRunner } from "./gh.ts";

const respond = (response: Partial<GhResponse>): GhRunner =>
  async () => ({ status: 200, body: "{}", stderr: "", headers: {}, ...response });

test("a REST 403 for the spent rate limit becomes RateLimited with the reset time", async () => {
  const runner = respond({
    status: 403,
    body: JSON.stringify({ message: "API rate limit exceeded for user ID 1." }),
    headers: { "x-ratelimit-reset": "1796159249" },
  });

  const failure = await viewer(runner).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(RateLimited);
  expect((failure as RateLimited).resetAt).toEqual(new Date(1796159249 * 1000));
});

test("a GraphQL RATE_LIMITED error becomes RateLimited", async () => {
  const runner = respond({
    body: JSON.stringify({
      data: null,
      errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded for user ID 1." }],
    }),
    headers: { "x-ratelimit-reset": "1796159249" },
  });

  const failure = await graphql(runner, "{ viewer { login } }").catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(RateLimited);
  expect((failure as RateLimited).resetAt).toEqual(new Date(1796159249 * 1000));
});

test("a 429 secondary rate limit is RateLimited even without a reset header", async () => {
  const runner = respond({ status: 429, stderr: "gh: You have exceeded a secondary rate limit. (HTTP 429)" });

  const failure = await viewer(runner).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(RateLimited);
  expect((failure as RateLimited).resetAt).toBeNull();
});

test("an ordinary HTTP failure stays an Error", async () => {
  const runner = respond({ status: 404, body: JSON.stringify({ message: "Not Found" }) });

  const failure = await viewer(runner).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(Error);
  expect(failure).not.toBeInstanceOf(RateLimited);
  expect((failure as Error).message).toContain("Not Found");
});
