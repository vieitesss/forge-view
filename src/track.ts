// Tracking and untracking a repository: the one GitHub call the Allowlist asks before it holds a
// name (ADR 0002, 2026-12-07), and the sentence for what leaving the Allowlist would delete. The
// command line and the web route both go through here, so a typo is refused with the same words
// in both places, and the store gains GitHub's spelling of the name only once GitHub has said the
// repository exists and the owner can read it.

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

/**
 * What untracking a repository would delete, said in the glossary's names: only the kinds it has
 * records of are named, and each is counted in its own name's plural. Null when it has nothing to
 * lose. The counts are the caller's: the store's pins and the Agent Panel's records are both
 * things GitHub cannot give back, and neither module knows the other's.
 */
export function lostSentence(counts: ReadonlyArray<{ name: string; count: number }>): string | null {
  const named = counts.filter(({ count }) => count > 0).map(({ name, count }) => `${count} ${name}${count === 1 ? "" : "s"}`);
  if (named.length === 0) return null;
  const list = named.length === 1 ? named[0]! : `${named.slice(0, -1).join(", ")} and ${named.at(-1)!}`;
  return `Its ${list} will be deleted.`;
}

/**
 * What untracking a repository would delete, in the glossary's names: the store's Pinned Issues,
 * and whatever records the caller keeps for it — the website's Agent Sessions, nothing for a
 * front end that keeps none. Null when it has nothing to lose. The caller asks before untracking,
 * since only it knows how to ask.
 */
export function untrackLoss(
  store: Store,
  repo: string,
  records: ReadonlyArray<{ name: string; count: number }> = [],
): string | null {
  return lostSentence([{ name: "Pinned Issue", count: store.pins().filter((pin) => pin.repo === repo).length }, ...records]);
}

/**
 * Untracks a repository: `stop` ends what the caller holds for it, then everything Forge View held
 * about it is forgotten (GLOSSARY.md, "Tracked Repository"). What it would lose is `untrackLoss`'s.
 */
export function untrack(store: Store, repo: string, stop?: (repo: string) => void): void {
  stop?.(repo);
  store.untrack(repo);
}
