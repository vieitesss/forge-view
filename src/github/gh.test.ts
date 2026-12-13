import { expect, test } from "bun:test";
import { fakeClock } from "../fake-clock.ts";
import {
  conditionalRest,
  createTransport,
  graphql,
  loginToken,
  RateLimited,
  rest,
  viewer,
  type GhResponse,
  type GhTransport,
} from "./gh.ts";

const respond = (response: Partial<GhResponse>): GhTransport =>
  async () => ({ status: 200, body: "{}", stderr: "", headers: {}, ...response });

test("a REST 403 for the spent rate limit becomes RateLimited with the reset time", async () => {
  const transport = respond({
    status: 403,
    body: JSON.stringify({ message: "API rate limit exceeded for user ID 1." }),
    headers: { "x-ratelimit-reset": "1796159249" },
  });

  const failure = await viewer(transport).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(RateLimited);
  expect((failure as RateLimited).resetAt).toEqual(new Date(1796159249 * 1000));
});

test("a GraphQL RATE_LIMITED error becomes RateLimited", async () => {
  const transport = respond({
    body: JSON.stringify({
      data: null,
      errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded for user ID 1." }],
    }),
    headers: { "x-ratelimit-reset": "1796159249" },
  });

  const failure = await graphql(transport, "{ viewer { login } }").catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(RateLimited);
  expect((failure as RateLimited).resetAt).toEqual(new Date(1796159249 * 1000));
});

test("a 429 secondary rate limit is RateLimited even without a reset header", async () => {
  const transport = respond({ status: 429, stderr: "gh: You have exceeded a secondary rate limit. (HTTP 429)" });

  const failure = await viewer(transport).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(RateLimited);
  expect((failure as RateLimited).resetAt).toBeNull();
});

test("an ordinary HTTP failure stays an Error", async () => {
  const transport = respond({ status: 404, body: JSON.stringify({ message: "Not Found" }) });

  const failure = await viewer(transport).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(Error);
  expect(failure).not.toBeInstanceOf(RateLimited);
  expect((failure as Error).message).toContain("Not Found");
});

test("a 429 is RateLimited whatever its body says, and retry-after sets the reset", async () => {
  const clock = fakeClock(Date.parse("2026-12-01T00:00:00Z"));
  const transport = respond({
    status: 429,
    body: JSON.stringify({ message: "Too Many Requests" }),
    stderr: "gh: Too Many Requests (HTTP 429)",
    headers: { "retry-after": "30" },
  });

  const failure = await viewer(transport, clock).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(RateLimited);
  expect((failure as RateLimited).resetAt).toEqual(new Date("2026-12-01T00:00:30Z"));
});

test("retry-after wins over x-ratelimit-reset", async () => {
  const clock = fakeClock(Date.parse("2026-12-01T00:00:00Z"));
  const transport = respond({
    status: 403,
    body: JSON.stringify({ message: "You have exceeded a secondary rate limit." }),
    headers: { "x-ratelimit-reset": "1700000000", "retry-after": "60" },
  });

  const failure = await viewer(transport, clock).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(RateLimited);
  expect((failure as RateLimited).resetAt).toEqual(new Date("2026-12-01T00:01:00Z"));
});

test("repeated GraphQL error messages are reported once, with how often GitHub said them", async () => {
  const limits = "Resource limits for this query exceeded.";
  const transport = respond({
    body: JSON.stringify({ data: null, errors: [{ message: limits }, { message: "Something else" }, { message: limits }, { message: limits }] }),
  });

  const failure = await graphql(transport, "{ viewer { login } }").catch((error: unknown) => error);

  expect((failure as Error).message).toBe(`GraphQL: ${limits} (×3); Something else`);
});

test("a GraphQL error said once carries no count", async () => {
  const transport = respond({ body: JSON.stringify({ data: null, errors: [{ message: "Could not resolve to a Repository" }] }) });

  const failure = await graphql(transport, "{ viewer { login } }").catch((error: unknown) => error);

  expect((failure as Error).message).toBe("GraphQL: Could not resolve to a Repository");
});

/** What one direct request was: the URL it went to, and what it carried. */
interface Sent {
  url: string;
  init: RequestInit;
}

/** A `fetch` that answers from `answers` in turn, repeating the last, and keeps every request. */
const fetched = (answers: Array<() => Response>): { sent: Sent[]; fetch: (url: string, init: RequestInit) => Promise<Response> } => {
  const sent: Sent[] = [];
  return {
    sent,
    fetch: async (url, init) => {
      sent.push({ url, init });
      return (answers[Math.min(sent.length - 1, answers.length - 1)] ?? (() => new Response("{}")))();
    },
  };
};

/** The headers a recorded request carried. */
const sentHeaders = (request: Sent | undefined): Record<string, string> =>
  (request?.init.headers ?? {}) as Record<string, string>;

const PROBE_PATH = "repos/acme/widgets/issues?state=all&sort=updated&direction=desc&per_page=1";

test("a conditional GET sends the ETag it holds, and a 304 is unchanged with the ETag GitHub answered", async () => {
  const { sent, fetch } = fetched([() => new Response(null, { status: 304, headers: { etag: 'W/"v2"' } })]);
  const request = { token: async () => "t0ken", fetch };
  const transport = createTransport(request).send;

  expect(await conditionalRest(transport, PROBE_PATH, 'W/"v1"')).toEqual({ changed: false, etag: 'W/"v2"' });
  expect(sent[0]?.url).toBe(`https://api.github.com/${PROBE_PATH}`);
  expect(sent[0]?.init.method).toBe("GET");
  expect(sentHeaders(sent[0])["If-None-Match"]).toBe('W/"v1"');
});

test("a request carries the four fixed headers, and each kind of call is the method and URL it names", async () => {
  const { sent, fetch } = fetched([
    () => new Response(JSON.stringify({ data: { viewer: { login: "octocat" } } })),
    () => new Response(JSON.stringify({ login: "octocat" })),
  ]);
  const transport = createTransport({ token: async () => "t0ken", fetch }).send;

  await graphql(transport, "{ viewer { login } }", { first: 1 });
  await rest(transport, "user");

  expect(sent.map((request) => `${request.init.method ?? ""} ${request.url}`)).toEqual([
    "POST https://api.github.com/graphql",
    "GET https://api.github.com/user",
  ]);
  expect(sentHeaders(sent[0])).toMatchObject({
    Authorization: "Bearer t0ken",
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "forge-view",
  });
  expect(JSON.parse(String(sent[0]?.init.body))).toEqual({ query: "{ viewer { login } }", variables: { first: 1 } });
});

test("a 401 asks for the token once more and retries the request once", async () => {
  let asked = 0;
  const { sent, fetch } = fetched([
    () => new Response("", { status: 401 }),
    () => new Response(JSON.stringify({ login: "octocat" })),
  ]);
  const transport = createTransport({ token: async () => `token-${(asked += 1)}`, fetch }).send;

  expect(await viewer(transport)).toBe("octocat");
  expect(asked).toBe(2);
  expect(sent.map((request) => sentHeaders(request)["Authorization"])).toEqual(["Bearer token-1", "Bearer token-2"]);
});

test("a second 401 is an ordinary failure, and the login is asked for no third time", async () => {
  let asked = 0;
  const { fetch } = fetched([() => new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 })]);
  const transport = createTransport({ token: async () => `token-${(asked += 1)}`, fetch }).send;

  const failure = await viewer(transport).catch((error: unknown) => error);

  expect(asked).toBe(2);
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toContain("Bad credentials");
});

test("requests refused at the same time share the one refresh", async () => {
  let asked = 0;
  const answering = async (url: string, init: RequestInit): Promise<Response> =>
    sentHeaders({ url, init })["Authorization"] === "Bearer token-2"
      ? new Response(JSON.stringify({ login: "octocat" }))
      : new Response("", { status: 401 });
  const transport = createTransport({ token: async () => `token-${(asked += 1)}`, fetch: answering }).send;

  expect(await Promise.all([viewer(transport), viewer(transport)])).toEqual(["octocat", "octocat"]);
  expect(asked).toBe(2);
});

test("the login is asked for once, however many requests go out", async () => {
  let asked = 0;
  const { fetch } = fetched([() => new Response(JSON.stringify({ login: "octocat" }))]);
  const transport = createTransport({
    token: async () => {
      asked += 1;
      return "t0ken";
    },
    fetch,
  }).send;

  await Promise.all([viewer(transport), viewer(transport), viewer(transport)]);
  await viewer(transport);

  expect(asked).toBe(1);
});

test("a spent rate limit arrives as GitHub's own headers say, with the reset it names", async () => {
  const clock = fakeClock(Date.parse("2026-12-01T00:00:00Z"));
  const { fetch } = fetched([
    () =>
      new Response(JSON.stringify({ message: "You have exceeded a secondary rate limit." }), {
        status: 403,
        headers: { "x-ratelimit-reset": "1796159249" },
      }),
  ]);
  const transport = createTransport({ token: async () => "t0ken", fetch }).send;

  const failure = await viewer(transport, clock).catch((error: unknown) => error);

  expect(failure).toBeInstanceOf(RateLimited);
  expect((failure as RateLimited).resetAt).toEqual(new Date(1796159249 * 1000));
});

test("a failure describes the request and never the token", async () => {
  const { fetch } = fetched([() => new Response(JSON.stringify({ message: "Server Error" }), { status: 500 })]);
  const transport = createTransport({ token: async () => "s3cret-t0ken", fetch }).send;

  const failure = await viewer(transport).catch((error: unknown) => error);

  expect((failure as Error).message).toBe('GET user failed (500): {"message":"Server Error"}');
  expect((failure as Error).message).not.toContain("s3cret-t0ken");
});

test("with no token, the unchanged gh subprocess path runs: REST, the probe's ETag, and GraphQL", async () => {
  const given: Array<{ args: string[]; input?: string }> = [];
  const gh = async (args: string[], input?: string): Promise<GhResponse> => {
    given.push({ args, input });
    const body = args.includes("graphql") ? { data: { viewer: { login: "octocat" } } } : { login: "octocat" };
    return { status: 200, body: JSON.stringify(body), stderr: "", headers: {} };
  };
  const transport = createTransport({ token: async () => null, gh }).send;

  expect(await viewer(transport)).toBe("octocat");
  await conditionalRest(transport, "repos/acme/widgets/issues", 'W/"v1"');
  await graphql(transport, "{ viewer { login } }");

  expect(given.map((call) => call.args)).toEqual([
    ["api", "--include", "user"],
    ["api", "--include", "-H", 'If-None-Match: W/"v1"', "repos/acme/widgets/issues"],
    ["api", "--include", "--method", "POST", "-H", "Content-Type: application/json", "--input", "-", "graphql"],
  ]);
});

/** Runs `run` with these variables in the environment, putting every one of them back afterwards. */
const withEnv = async (env: Record<string, string | undefined>, run: () => Promise<void>): Promise<void> => {
  const names = ["GH_TOKEN", "GITHUB_TOKEN", "GH_HOST"];
  const saved = new Map(names.map((name) => [name, process.env[name]]));
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    await run();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
};

test("the token is GH_TOKEN, then GITHUB_TOKEN; a GH_HOST names no token so gh serves that host", async () => {
  await withEnv({ GH_TOKEN: "from-gh-token", GITHUB_TOKEN: "from-github-token", GH_HOST: undefined }, async () => {
    expect(await loginToken()).toBe("from-gh-token");
  });
  await withEnv({ GH_TOKEN: undefined, GITHUB_TOKEN: "from-github-token", GH_HOST: undefined }, async () => {
    expect(await loginToken()).toBe("from-github-token");
  });
  await withEnv({ GH_TOKEN: "from-gh-token", GH_HOST: "github.example.com" }, async () => {
    expect(await loginToken()).toBeNull();
  });
});
