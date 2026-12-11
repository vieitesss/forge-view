// Tracking, untracking and pinning a repository: the one GitHub call the Allowlist asks before it
// holds a name (ADR 0002, 2026-12-07), the sentence for what leaving the Allowlist would delete,
// and the pin toggle both terminal screens offer. The command line, the web route and the TUI all go
// through here, so a typo is refused with the same words in both places, and the store gains
// GitHub's spelling of the name only once GitHub has said the repository exists and the owner can
// read it.

import { checkRepo, spawnRunner, type GhRunner, type RepoCheck } from "./github/index.ts";
import { requireRepo } from "./repo-id.ts";
import type { PinOutcome, Store } from "./store/index.ts";

/**
 * What a Track did: the repository as it now stands in the Allowlist, or the words to show.
 * Already-tracked is a success that changes nothing and asks GitHub nothing.
 */
export type TrackResult =
  | { status: "tracked"; repo: string }
  | { status: "not-found"; message: string }
  | { status: "unreachable"; message: string };

/** What a Track says when GitHub could not be asked: the website's words, and the terminal's. */
const UNREACHABLE = "Couldn't reach GitHub, try again";

/**
 * Tracks `text` (any casing of `owner/name`). Throws when it is not an `owner/name` pair at
 * all: that names no repository to ask GitHub about.
 */
export async function track(store: Store, text: string, runner: GhRunner = spawnRunner): Promise<TrackResult> {
  const { id, display } = requireRepo(text);
  if (store.trackedRepositories().includes(id)) return { status: "tracked", repo: id };

  // A runner that threw instead of answering is as unreachable as one that answered nothing: every
  // front end says the same words, and a key's Track never leaves an unhandled rejection behind.
  const check = await checkRepo(display, runner).catch((): RepoCheck => ({ status: "unreachable" }));
  if (check.status === "not-found") return { status: "not-found", message: `${display} not found, or you have no access` };
  if (check.status === "unreachable") return { status: "unreachable", message: UNREACHABLE };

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

/** The question untracking `repo` asks the owner: what it would lose, and the keys that answer it.
 * Both terminal screens that offer `x` ask it in these words. */
export function untrackPrompt(store: Store, repo: string): string {
  const lost = untrackLoss(store, repo);
  return lost === null ? `Untrack ${repo}? y/n` : `Untrack ${repo}? ${lost} y/n`;
}

/**
 * What a refused pin tells the owner. The web route answers with the sentence itself and the
 * command line prints it: the words live here and nowhere else.
 */
export const PIN_REFUSED: Record<Exclude<PinOutcome, "pinned">, string> = {
  untracked: "This is not a Tracked Repository",
  missing: "This Issue is not known yet",
  "not-an-issue": "Only an Issue can be pinned",
  closed: "A closed Issue cannot be pinned",
};

/** Pins or unpins an Issue, and says whether the store changed anything: a pin the cache has no
 * copy of is refused, which is no change. Both screens that offer `p` toggle the same way. */
export function togglePin(store: Store, repo: string, number: number): boolean {
  return store.isPinned(repo, number) ? store.unpin(repo, number) : store.pin(repo, number) === "pinned";
}
