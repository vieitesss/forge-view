// The only place that runs `gh`. Read-only, through the machine's login
// (ADR 0002: never writes to GitHub, never needs a webhook).
//
// Every call goes through one runner, so tests inject a recorded response instead of
// spawning anything. Rate limits are surfaced as a typed error and left to the caller:
// the polling loop that backs off does not exist yet.

import { systemClock, type Clock } from "../clock.ts";

export interface GhResponse {
  /** HTTP status of the response; 0 when gh never reached GitHub. */
  status: number;
  /** Response body. Every call this module makes asks for JSON. */
  body: string;
  /** Whatever gh wrote to stderr, kept for error messages. */
  stderr: string;
  /** Response headers, names lower-cased. Empty when the runner has none. */
  headers: Record<string, string>;
}

/** Runs `gh` with these arguments and optional stdin. Injected in tests. */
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
export const spawnRunner: GhRunner = async (args, input) => {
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

async function send(runner: GhRunner, clock: Clock, args: string[], input?: string): Promise<GhResponse> {
  const response = await runner(args, input);
  failOn(args, response, clock);
  return response;
}

/** Throws for a spent rate limit, which the caller backs off from, and for any other non-2xx. */
function failOn(args: string[], response: GhResponse, clock: Clock): void {
  if (isRateLimited(response)) {
    throw new RateLimited(resetAt(response.headers, clock), `GitHub rate limit: ${(response.body || response.stderr).slice(0, 300)}`);
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`gh ${args.join(" ")} failed (${response.status}): ${(response.body || response.stderr).slice(0, 400)}`);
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

/** One GraphQL request. */
export async function graphql<T>(
  runner: GhRunner,
  query: string,
  variables: Record<string, unknown> = {},
  clock: Clock = systemClock,
): Promise<T> {
  const response = await send(runner, clock, ["api", "--include", "graphql", "--input", "-"], JSON.stringify({ query, variables }));
  const payload = JSON.parse(response.body) as { data?: T; errors?: Array<{ message: string; type?: string }> };
  if (payload.errors?.length) {
    throw new GraphQLRefused(payload.errors[0]?.type ?? null, errorText(payload.errors));
  }
  if (payload.data === undefined) throw new Error("GraphQL: no data");
  return payload.data;
}

/** One REST request. Paths are relative to `https://api.github.com/`. */
export async function rest<T>(runner: GhRunner, path: string, clock: Clock = systemClock): Promise<T> {
  const response = await send(runner, clock, ["api", "--include", path]);
  return JSON.parse(response.body) as T;
}

/** What a conditional REST request learned: the resource moved or it did not, and its ETag. */
export interface ConditionalResponse {
  /** False for `304 Not Modified`: nothing changed since the ETag that was sent. */
  changed: boolean;
  /** The ETag to send next time, null when GitHub has never given one. */
  etag: string | null;
}

/**
 * One REST request that asks only for what changed. GitHub answers `304 Not Modified` when the
 * ETag still holds; `gh` exits 1 for it and writes the response head all the same, so the head
 * is what decides. A 304 is an answer, not a failure, and costs no rate limit.
 */
export async function conditionalRest(
  runner: GhRunner,
  path: string,
  etag: string | null,
  clock: Clock = systemClock,
): Promise<ConditionalResponse> {
  const args = ["api", "--include", ...(etag === null ? [] : ["-H", `If-None-Match: ${etag}`]), path];
  const response = await runner(args);
  // GitHub answers a 304 with the same ETag, sometimes in its strong form; either is sendable.
  const next = response.headers.etag ?? etag;
  if (response.status === 304) return { changed: false, etag: next };
  failOn(args, response, clock);
  return { changed: true, etag: response.headers.etag ?? null };
}

/** The owner's login. In-flight PRs are the ones they authored. */
export async function viewer(runner: GhRunner = spawnRunner, clock: Clock = systemClock): Promise<string> {
  const me = await rest<{ login: string }>(runner, "user", clock);
  return me.login;
}

/**
 * Renders Markdown the way GitHub does (GFM), in the context of one repository so `#12`
 * resolves as it does on github.com. Returns HTML, not JSON.
 */
export async function markdown(text: string, context: string, runner: GhRunner = spawnRunner, clock: Clock = systemClock): Promise<string> {
  const response = await send(
    runner,
    clock,
    ["api", "--include", "--method", "POST", "markdown", "--input", "-"],
    JSON.stringify({ text, mode: "gfm", context }),
  );
  return response.body;
}
