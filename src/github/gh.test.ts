import { expect, test } from "bun:test";
import { fakeClock } from "../fake-clock.ts";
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

test("a 429 is RateLimited whatever its body says, and retry-after sets the reset", async () => {
  const clock = fakeClock(Date.parse("2026-12-01T00:00:00Z"));
  const runner = respond({
    status: 429,
    body: JSON.stringify({ message: "Too Many Requests" }),
    stderr: "gh: Too Many Requests (HTTP 429)",
    headers: { "retry-after": "30" },
  });

  const failure = await viewer(runner, clock).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(RateLimited);
  expect((failure as RateLimited).resetAt).toEqual(new Date("2026-12-01T00:00:30Z"));
});

test("retry-after wins over x-ratelimit-reset", async () => {
  const clock = fakeClock(Date.parse("2026-12-01T00:00:00Z"));
  const runner = respond({
    status: 403,
    body: JSON.stringify({ message: "You have exceeded a secondary rate limit." }),
    headers: { "x-ratelimit-reset": "1700000000", "retry-after": "60" },
  });

  const failure = await viewer(runner, clock).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(RateLimited);
  expect((failure as RateLimited).resetAt).toEqual(new Date("2026-12-01T00:01:00Z"));
});

test("repeated GraphQL error messages are reported once, with how often GitHub said them", async () => {
  const limits = "Resource limits for this query exceeded.";
  const runner = respond({
    body: JSON.stringify({ data: null, errors: [{ message: limits }, { message: "Something else" }, { message: limits }, { message: limits }] }),
  });

  const failure = await graphql(runner, "{ viewer { login } }").catch((error: unknown) => error);

  expect((failure as Error).message).toBe(`GraphQL: ${limits} (×3); Something else`);
});

test("a GraphQL error said once carries no count", async () => {
  const runner = respond({ body: JSON.stringify({ data: null, errors: [{ message: "Could not resolve to a Repository" }] }) });

  const failure = await graphql(runner, "{ viewer { login } }").catch((error: unknown) => error);

  expect((failure as Error).message).toBe("GraphQL: Could not resolve to a Repository");
});
