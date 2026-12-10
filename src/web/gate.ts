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
type WritePath = { owner: string; name: string; number: string };

/** The parts of a path that names a repository and nothing under it. */
type RepoPath = { owner: string; name: string };

/** A write the gate refuses: the response that answers the request, for the route to return as is. */
export type Refusal = { ok: false; response: Response };

/** A request the gate accepts: the route reads on into the request, or into what the path names. */
type Accepted = { ok: true };

/** A write about a repository: the name as GitHub spells it and as the Allowlist holds it. */
type AcceptedRepo = { ok: true; repo: RepoName };

/** A write about one Item: its repository's id, and its number. */
type AcceptedItem = { ok: true; repo: string; number: number };

/** The refusal every write answers with: the body as it stands, and the header that explains a 405. */
const refusal = (status: number, body: string, headers?: Record<string, string>): Refusal => ({
  ok: false,
  response: new Response(body, { status, headers }),
});

const notFound = (): Refusal => refusal(404, "not found");

/** Whether the Allowlist holds this repository: the test every write makes but Track's and Pin's. */
const allowed = (store: Allowlist, id: string): boolean => store.trackedRepositories().includes(id);

/**
 * The request a write arrives in, or the refusal that answers for it: the methods the route writes
 * with, and this origin. The method comes first, so a read of a write's path is a 405 that names the
 * write's methods, and the origin second. Nothing here reads the store, so a page that is not this
 * app learns nothing about the Allowlist.
 */
export function writeRequest(request: Request, methods: readonly string[]): Accepted | Refusal {
  if (!methods.includes(request.method)) return refusal(405, "method not allowed", { allow: methods.join(", ") });
  return sameOrigin(request) ? { ok: true } : refusal(403, "forbidden");
}

/**
 * A write whose path names one Item: the request check, then the Item's path in a Tracked
 * Repository. `allowlist: false` leaves the Allowlist test to the store, for the one write whose own
 * answer an untracked repository, or an Item it will not pin, is the store's to give.
 */
export function writeItem(
  store: Allowlist,
  request: Request,
  path: WritePath,
  methods: readonly string[],
  allowlist = true,
): AcceptedItem | Refusal {
  const write = writeRequest(request, methods);
  return write.ok ? trackedItem(store, path, allowlist) : write;
}

/**
 * A write whose path names a repository: the request check, then the Allowlist. `allowlist: false`
 * leaves that test to the route, for the one write whose path names the repository it is about to add.
 */
export function writeRepo(
  store: Allowlist,
  request: Request,
  path: RepoPath,
  methods: readonly string[],
  allowlist = true,
): AcceptedRepo | Refusal {
  const write = writeRequest(request, methods);
  return write.ok ? trackedRepo(store, path, allowlist) : write;
}

/**
 * The repository a path names in the Allowlist, or the 404 that answers for it: the name as GitHub
 * spells it and as the Allowlist holds it.
 */
function trackedRepo(store: Allowlist, path: RepoPath, allowlist = true): AcceptedRepo | Refusal {
  const repo = parseRepo(`${path.owner}/${path.name}`);
  if (repo === null || (allowlist && !allowed(store, repo.id))) return notFound();
  return { ok: true, repo };
}

/**
 * The Item a path names in a Tracked Repository, or the 404 that answers for it: what the Agent
 * Panel's reads ask, so no read parses an Item's path its own way.
 */
export function trackedItem(store: Allowlist, path: WritePath, allowlist = true): AcceptedItem | Refusal {
  const ref = parseItemRef(path.owner, path.name, path.number);
  if (ref === null || (allowlist && !allowed(store, ref.repo))) return notFound();
  return { ok: true, ...ref };
}
