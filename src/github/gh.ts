// The only place a GitHub request leaves the process. It goes out as direct HTTP with the machine's
// `gh` login token, so nothing new is configured and nothing is stored (ADR 0002: reads, through the
// login that already exists); the `gh api --include` subprocess stays as the fallback for a machine
// with no token, and for a `GH_HOST` that is not github.com.
//
// Every call goes through one transport, so tests inject a recorded response instead of reaching the
// network. Rate limits are surfaced as a typed error and left to the caller: the polling loop that
// backs off does not exist yet.

import { systemClock, type Clock } from "../clock.ts";

/** One request: what the transport sends. Paths are relative to `https://api.github.com/`. */
export interface GhRequest {
  method: "GET" | "POST";
  /** `user`, `repos/acme/widgets`, `graphql`. */
  path: string;
  /** Headers this request adds to the fixed ones every direct request carries. */
  headers?: Record<string, string>;
  /** Request body, JSON for GraphQL. */
  body?: string;
}

export interface GhResponse {
  /** HTTP status of the response; 0 when the request never reached GitHub. */
  status: number;
  /** Response body. Every call this module makes asks for JSON. */
  body: string;
  /** Whatever `gh` wrote to stderr, kept for error messages. Empty for a direct request. */
  stderr: string;
  /** Response headers, names lower-cased. Empty when there are none. */
  headers: Record<string, string>;
}

/** Performs one GitHub request. Injected in tests. */
export type GhTransport = (request: GhRequest) => Promise<GhResponse>;

/** Runs `gh` with these arguments and optional stdin: the fallback's shape. Injected in tests. */
export type GhRunner = (args: string[], input?: string) => Promise<GhResponse>;

/** GitHub refused the call because the rate limit is spent. Callers decide the back-off. */
export class RateLimited extends Error {
  /** When the limit resets, if GitHub told us. */
  readonly resetAt: Date | null;

  constructor(resetAt: Date | null, message: string) {
    super(message);
    this.name = "RateLimited";
    this.resetAt = resetAt;
  }
}

/**
 * GitHub refused a GraphQL request. `type` is the word GitHub named it with (`FORBIDDEN`,
 * `UNPROCESSABLE`, …) and `details` its words alone, so a caller can tell the refusals apart.
 */
export class GraphQLRefused extends Error {
  /** Null when GitHub named no type. */
  readonly type: string | null;
  readonly details: string;

  constructor(type: string | null, details: string) {
    super(`GraphQL: ${details}`);
    this.name = "GraphQLRefused";
    this.type = type;
    this.details = details;
  }
}

/**
 * Whether a failure's words are GitHub's for a node the account has not got — `Could not resolve to
 * an Issue or PullRequest with the number of 9` — rather than a read that went wrong. GitHub's error
 * message is the only place this is said, so reading it is this module's job too.
 */
export const unresolved = (message: string | null): boolean => message !== null && /Could not resolve to an (?:Issue|PullRequest)\b/.test(message);

/** One page of a GitHub connection, and how to ask for the next one. */
export interface Connection<T> {
  nodes: T[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

/**
 * Every node of a connection. `keep` filters nodes; `stop` — by default the same test —
 * says that a page's last node is far enough back that no later page can hold a kept node.
 */
export async function collect<T>(
  first: Connection<T>,
  next: (after: string) => Promise<Connection<T>>,
  keep: (node: T) => boolean = () => true,
  stop: (node: T) => boolean = keep,
): Promise<T[]> {
  const nodes = first.nodes.filter(keep);
  let page = first;
  while (page.pageInfo.hasNextPage) {
    const last = page.nodes.at(-1);
    if (last !== undefined && !stop(last)) break;
    page = await next(page.pageInfo.endCursor ?? "");
    nodes.push(...page.nodes.filter(keep));
  }
  return nodes;
}

/** `gh` with `--include`: stdout is the response head, a blank line, then the body. */
const spawnRunner: GhRunner = async (args, input) => {
  const proc = Bun.spawn(["gh", ...args], {
    stdin: input === undefined ? "ignore" : new Blob([input]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const { status, headers, body } = splitIncluded(stdout);
  // gh exits non-zero before writing any response when the arguments themselves fail.
  return { status: status || (code === 0 ? 200 : 0), headers, body, stderr };
};

function splitIncluded(raw: string): Pick<GhResponse, "status" | "headers" | "body"> {
  const marker = raw.includes("\r\n\r\n") ? "\r\n\r\n" : "\n\n";
  const end = raw.indexOf(marker);
  if (end === -1) return { status: 0, headers: {}, body: raw };

  const [statusLine = "", ...headerLines] = raw.slice(0, end).split(/\r?\n/);
  const headers: Record<string, string> = {};
  for (const line of headerLines) {
    const colon = line.indexOf(":");
    if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return { status: Number(/^HTTP\/[\d.]+ (\d{3})/.exec(statusLine)?.[1] ?? 0), headers, body: raw.slice(end + marker.length) };
}

/** Where the direct transport sends every request. */
const API = "https://api.github.com";

/** What a direct request says beyond its own headers: who it is, and which API version it speaks. */
const fixedHeaders = (token: string, extra: Record<string, string> = {}): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "forge-view",
  ...extra,
});

/** The `gh` login's token, or null when the machine has none: `gh auth token`, as it stands today. */
async function ghAuthToken(): Promise<string | null> {
  try {
    const proc = Bun.spawn(["gh", "auth", "token"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    const token = text.trim();
    return code === 0 && token !== "" ? token : null;
  } catch {
    // No `gh` on this machine is one of the ways there is no token, not a failure of its own.
    return null;
  }
}

/**
 * The token the machine offers, or null: `GH_TOKEN`, then `GITHUB_TOKEN`, then the `gh` login. A
 * `GH_HOST` names a host that is not github.com, and the direct transport only knows github.com, so
 * it says "no token" and leaves that machine on the `gh` fallback, which knows its host.
 */
export async function loginToken(): Promise<string | null> {
  if (process.env["GH_HOST"]) return null;
  const fromEnv = process.env["GH_TOKEN"] || process.env["GITHUB_TOKEN"];
  return fromEnv ? fromEnv : await ghAuthToken();
}

export interface TransportDeps {
  /** Where the token comes from: the machine's login by default. Injected in tests. */
  token?: () => Promise<string | null>;
  /** Sends one request: `fetch` by default. Injected in tests. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** Runs `gh` for a machine with no token: `spawnRunner` by default. Injected in tests. */
  gh?: GhRunner;
}

/**
 * One transport: direct HTTP with the login's token, the `gh` subprocess only when no token can be
 * had. The token is asked for once and kept in memory — never written to the store, a file or a log —
 * and a `401` asks once more (`gh auth refresh` rotates it) before the request is retried, so a
 * rotated login needs no restart and a dead one does not loop. `prefetch` starts that first ask, so a
 * cold start's first request does not wait for it.
 */
export function createTransport(deps: TransportDeps = {}): { send: GhTransport; prefetch: () => void } {
  const ask = deps.token ?? loginToken;
  const fetchRequest = deps.fetch ?? globalThis.fetch;
  const gh = deps.gh ?? spawnRunner;

  /** The token in hand, once one was found. Memory only. */
  let token: string | null = null;
  /** The lookups in flight: the first one, and the one a `401` starts, so a burst asks once each. */
  let lookup: Promise<string | null> | null = null;
  let refreshing: Promise<string | null> | null = null;

  /** The token, asking the first time it is wanted; null when there is none, so `gh` runs instead. */
  const inHand = (): Promise<string | null> => {
    if (token !== null) return Promise.resolve(token);
    lookup ??= ask().then(
      (found) => (token = found),
      () => (token = null),
    );
    return lookup;
  };

  /** A token after a `401`. Concurrent `401`s share one ask, and one that already rotated is reused. */
  const refreshed = (stale: string): Promise<string | null> => {
    if (refreshing !== null) return refreshing;
    if (token !== null && token !== stale) return Promise.resolve(token);
    refreshing = (async () => {
      token = null;
      lookup = null;
      return await inHand();
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  };

  /** One request as HTTP. A `304` comes back as the answer it is. */
  const direct = async (request: GhRequest, bearer: string): Promise<GhResponse> => {
    const response = await fetchRequest(`${API}/${request.path}`, {
      method: request.method,
      headers: fixedHeaders(bearer, request.headers),
      body: request.body,
    });
    return { status: response.status, body: await response.text(), stderr: "", headers: Object.fromEntries(response.headers) };
  };

  /** The same request spelled as the `gh api --include` call it has always been. */
  const fallback = (request: GhRequest): Promise<GhResponse> => {
    const args = ["api", "--include"];
    if (request.method !== "GET") args.push("--method", request.method);
    for (const [name, value] of Object.entries(request.headers ?? {})) args.push("-H", `${name}: ${value}`);
    if (request.body !== undefined) args.push("--input", "-");
    return gh([...args, request.path], request.body);
  };

  return {
    send: async (request) => {
      const bearer = await inHand();
      if (bearer === null) return await fallback(request);
      const response = await direct(request, bearer);
      // A rotated login answers `401` on its first request, not on every one.
      if (response.status !== 401) return response;
      const renewed = await refreshed(bearer);
      return renewed === null ? await fallback(request) : await direct(request, renewed);
    },
    prefetch: () => {
      void inHand();
    },
  };
}

const github = createTransport();

/** The process's one transport: every front end takes this one, so the token is asked for once. */
export const defaultTransport: GhTransport = github.send;

/** Starts the token lookup, so a cold start's first frame and first request never wait on it. */
export const prefetchGithubToken: () => void = github.prefetch;

const RATE_LIMIT_TEXT = /rate limit|secondary rate|abuse detection/i;

function isRateLimited(response: GhResponse): boolean {
  if (/"type"\s*:\s*"RATE_LIMITED"/.test(response.body)) return true;
  // 429 means the limit is spent, whatever the body happens to say.
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  return RATE_LIMIT_TEXT.test(`${response.body}\n${response.stderr}`);
}

function resetAt(headers: Record<string, string>, clock: Clock): Date | null {
  // `retry-after` is the specific wait GitHub asks for, so it wins over the primary reset.
  const retryAfter = headers["retry-after"];
  if (retryAfter !== undefined && /^\d+$/.test(retryAfter)) return new Date(clock() + Number(retryAfter) * 1000);
  const reset = headers["x-ratelimit-reset"];
  if (reset !== undefined && /^\d+$/.test(reset)) return new Date(Number(reset) * 1000);
  return null;
}

async function send(transport: GhTransport, clock: Clock, request: GhRequest): Promise<GhResponse> {
  const response = await transport(request);
  failOn(request, response, clock);
  return response;
}

/** Throws for a spent rate limit, which the caller backs off from, and for any other non-2xx. */
function failOn(request: GhRequest, response: GhResponse, clock: Clock): void {
  if (isRateLimited(response)) {
    throw new RateLimited(resetAt(response.headers, clock), `GitHub rate limit: ${(response.body || response.stderr).slice(0, 300)}`);
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`${request.method} ${request.path} failed (${response.status}): ${(response.body || response.stderr).slice(0, 400)}`);
  }
}

/**
 * GitHub repeats one message per failed node, so the same words can arrive dozens of times;
 * report each once, with how often it was said.
 */
function errorText(errors: Array<{ message: string }>): string {
  const counts = new Map<string, number>();
  for (const error of errors) counts.set(error.message, (counts.get(error.message) ?? 0) + 1);

  return [...counts]
    .map(([message, count]) => (count === 1 ? message : `${message} (\u00d7${count})`))
    .join("; ");
}

/** One GraphQL request: a POST of `{query, variables}` to the GraphQL endpoint. */
export async function graphql<T>(
  transport: GhTransport,
  query: string,
  variables: Record<string, unknown> = {},
  clock: Clock = systemClock,
): Promise<T> {
  const response = await send(transport, clock, {
    method: "POST",
    path: "graphql",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const payload = JSON.parse(response.body) as { data?: T; errors?: Array<{ message: string; type?: string }> };
  if (payload.errors?.length) {
    throw new GraphQLRefused(payload.errors[0]?.type ?? null, errorText(payload.errors));
  }
  if (payload.data === undefined) throw new Error("GraphQL: no data");
  return payload.data;
}

/** One REST request. Paths are relative to `https://api.github.com/`. */
export async function rest<T>(transport: GhTransport, path: string, clock: Clock = systemClock): Promise<T> {
  const response = await send(transport, clock, { method: "GET", path });
  return JSON.parse(response.body) as T;
}

/**
 * One REST request where 404 is an answer (`null`) rather than a failure, as for a README a commit
 * does not have. Anything else, including a rate limit, throws as `rest` does.
 */
export async function restOrNull<T>(transport: GhTransport, path: string, clock: Clock = systemClock): Promise<T | null> {
  const request: GhRequest = { method: "GET", path };
  const response = await transport(request);
  if (response.status === 404) return null;
  failOn(request, response, clock);
  return JSON.parse(response.body) as T;
}

/** What a conditional REST request learned: the resource moved or it did not, and its ETag. */
export interface ConditionalResponse {
  /** False for `304 Not Modified`: nothing changed since the ETag that was sent. */
  changed: boolean;
  /** The ETag to send next time, null when GitHub has never given one. */
  etag: string | null;
}

/** A conditional REST request's answer as GitHub sent it, before the caller reads the body. */
export interface ConditionalAnswer {
  status: number;
  body: string;
  /** The ETag to send next time, null when GitHub has never given one. */
  etag: string | null;
}

/**
 * One conditional REST GET, answering the response itself: `304`, every 2xx and the statuses
 * `also` names are answers; any other status throws as `rest` does.
 */
export async function conditionalGet(
  transport: GhTransport,
  path: string,
  etag: string | null,
  clock: Clock = systemClock,
  also: readonly number[] = [],
): Promise<ConditionalAnswer> {
  const headers = etag === null ? undefined : { "If-None-Match": etag };
  const request: GhRequest = { method: "GET", path, headers };
  const response = await transport(request);
  // GitHub answers a 304 with the same ETag, sometimes in its strong form; either is sendable.
  const next = response.headers.etag ?? (response.status === 304 ? etag : null);
  if (response.status === 304 || also.includes(response.status)) {
    return { status: response.status, body: response.body, etag: next };
  }
  failOn(request, response, clock);
  return { status: response.status, body: response.body, etag: next };
}

/**
 * One REST request that asks only for what changed. GitHub answers `304 Not Modified` when the ETag
 * still holds, so the status is what decides. A 304 is an answer, not a failure, and costs no rate
 * limit.
 */
export async function conditionalRest(
  transport: GhTransport,
  path: string,
  etag: string | null,
  clock: Clock = systemClock,
): Promise<ConditionalResponse> {
  const answer = await conditionalGet(transport, path, etag, clock);
  return { changed: answer.status !== 304, etag: answer.etag };
}

/** The owner's login. In-flight PRs are the ones they authored. */
export async function viewer(transport: GhTransport = defaultTransport, clock: Clock = systemClock): Promise<string> {
  const me = await rest<{ login: string }>(transport, "user", clock);
  return me.login;
}
