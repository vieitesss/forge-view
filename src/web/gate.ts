// The guard on the app's writes: a write is one of its route's methods, from this origin, naming a
// Tracked Repository's Item — or it is the refusal that answers for it. Every write route in the
// website starts here, so no route states the guard a second time, and nothing a route does with a
// write, from reading a record to reaching GitHub, happens before the gate has accepted it.

import { parseItemRef, parseRepo, type RepoName } from "../repo-id.ts";
import type { Store } from "../store/index.ts";
import { sameOrigin } from "./same-origin.ts";

/** What the gate asks the store: the Allowlist, and nothing else. */
type Allowlist = Pick<Store, "trackedRepositories">;

/** The parts of a write's path: the `owner` and `name` it names, and the Item `number` after them. */
export interface WritePath {
  owner: string;
  name: string;
  /** The Item number the path carries, when it carries one. */
  number?: string;
}

/** A write the gate refuses: the response that answers the request, for the route to return as is. */
export type Refusal = { ok: false; response: Response };

/** A write whose path names no repository: the one route that writes what it is sent. */
export type AcceptedNothing = { ok: true };

/** A write about a repository: the name as GitHub spells it and as the Allowlist holds it. */
export type AcceptedRepo = { ok: true; repo: RepoName };

/** A write about one Item: its repository's id, and its number. */
export type AcceptedItem = { ok: true; repo: string; number: number };

/**
 * What every route adds to the guard: the methods it writes with, and whether the Allowlist is the
 * gate's to test.
 */
export interface WriteRules {
  /** The methods this write takes; any other answers 405, naming these in `allow`. */
  methods: readonly string[];
  /**
   * Whether the gate tests the Allowlist (the default). Track's path names a repository the
   * Allowlist does not hold yet, and Pin's store answers an untracked repository in the owner's own
   * words, so both leave the test out.
   */
  allowlist?: boolean;
}

/** The refusal every write answers with: the body as it stands, and the header that explains a 405. */
const refusal = (status: number, body: string, headers?: Record<string, string>): Refusal => ({
  ok: false,
  response: new Response(body, { status, headers }),
});

const notFound = (): Refusal => refusal(404, "not found");

/**
 * A write this server accepts, and what its path names: the Item, the repository, or nothing — or
 * the refusal that answers for it. The method comes first, so a read of a write's path is a 405 that
 * names the write's methods, and the origin second, so a page that is not this app learns nothing
 * about the Allowlist.
 */
export function writeGate(store: Allowlist, request: Request, path: null, rules: WriteRules): AcceptedNothing | Refusal;
export function writeGate(
  store: Allowlist,
  request: Request,
  path: { owner: string; name: string; number?: undefined },
  rules: WriteRules,
): AcceptedRepo | Refusal;
export function writeGate(
  store: Allowlist,
  request: Request,
  path: { owner: string; name: string; number: string },
  rules: WriteRules,
): AcceptedItem | Refusal;
export function writeGate(
  store: Allowlist,
  request: Request,
  path: WritePath | null,
  rules: WriteRules,
): AcceptedNothing | AcceptedRepo | AcceptedItem | Refusal {
  if (!rules.methods.includes(request.method)) {
    return refusal(405, "method not allowed", { allow: rules.methods.join(", ") });
  }
  if (!sameOrigin(request)) return refusal(403, "forbidden");
  if (path === null) return { ok: true };
  const { owner, name, number } = path;
  if (number === undefined) {
    const repo = parseRepo(`${owner}/${name}`);
    if (repo === null) return notFound();
    return rules.allowlist === false || store.trackedRepositories().includes(repo.id) ? { ok: true, repo } : notFound();
  }
  return trackedItem(store, { owner, name, number }, rules);
}

/**
 * The Item a path names in a Tracked Repository, or the 404 that answers for it: what the panel's
 * reads and its writes both ask, so neither parses an Item's path its own way. `allowlist: false`
 * leaves the test to the route, for the one write whose store answers in the owner's own words.
 */
export function trackedItem(
  store: Allowlist,
  path: { owner: string; name: string; number: string },
  rules: Pick<WriteRules, "allowlist"> = {},
): AcceptedItem | Refusal {
  const ref = parseItemRef(path.owner, path.name, path.number);
  if (ref === null) return notFound();
  if (rules.allowlist === false || store.trackedRepositories().includes(ref.repo)) return { ok: true, ...ref };
  return notFound();
}
