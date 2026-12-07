// Tracking a repository: the one GitHub call the Allowlist asks before it holds a name
// (ADR 0002, 2026-12-07). The command line and the web route both go through here, so a typo
// is refused with the same words in both places, and the store gains GitHub's spelling of the
// name only once GitHub has said the repository exists and the owner can read it.

import { checkRepo, spawnRunner, type GhRunner } from "./github/index.ts";
import { requireRepo } from "./repo-id.ts";
import type { Store } from "./store/index.ts";

/**
 * What a Track did: the repository as it now stands in the Allowlist, or the words to show.
 * Already-tracked is a success that changes nothing and asks GitHub nothing.
 */
export type TrackResult =
  | { status: "tracked"; repo: string }
  | { status: "not-found"; message: string }
  | { status: "unreachable"; message: string };

/**
 * Tracks `text` (any casing of `owner/name`). Throws when it is not an `owner/name` pair at
 * all: that names no repository to ask GitHub about.
 */
export async function track(store: Store, text: string, runner: GhRunner = spawnRunner): Promise<TrackResult> {
  const { id, display } = requireRepo(text);
  if (store.trackedRepositories().includes(id)) return { status: "tracked", repo: id };

  const check = await checkRepo(display, runner);
  if (check.status === "not-found") return { status: "not-found", message: `${display} not found, or you have no access` };
  if (check.status === "unreachable") return { status: "unreachable", message: "Couldn't reach GitHub, try again" };

  store.track(check.repo);
  return { status: "tracked", repo: check.repo };
}
