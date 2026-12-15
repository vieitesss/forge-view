// Tracking, untracking and pinning a repository or one Tracked Clone: the one GitHub call the
// Allowlist asks before it holds a name (ADR 0002, 2026-12-07), the sentence for what leaving the
// Allowlist would delete, and the pin toggle both terminal screens offer. The command line and the
// TUI both go through here, so a typo is refused with the same words in both places, and the store
// gains GitHub's spelling of the name only once GitHub has said the repository exists and the owner
// can read it.

import { homedir } from "node:os";
import { resolve } from "node:path";

import { checkRepo, defaultTransport, type GhTransport, type RepoCheck } from "./github/index.ts";
import { githubRemote, mainCheckout, type LocalError } from "./local/index.ts";
import { parseRepo, requireRepo } from "./repo-id.ts";
import type { PinOutcome, Store } from "./store/index.ts";

/**
 * What a Track did: the repository as it now stands in the Allowlist, or the words to show.
 * Already-tracked is a success that changes nothing and asks GitHub nothing.
 */
export type TrackResult =
  | { status: "tracked"; repo: string }
  | { status: "not-found"; message: string }
  | { status: "unreachable"; message: string };

/** What a Track says when GitHub could not be asked. */
const UNREACHABLE = "Couldn't reach GitHub, try again";

/**
 * Tracks `text` (any casing of `owner/name`). Throws when it is not an `owner/name` pair at
 * all: that names no repository to ask GitHub about.
 */
export async function track(store: Store, text: string, transport: GhTransport = defaultTransport): Promise<TrackResult> {
  const { id, display } = requireRepo(text);
  if (store.trackedRepositories().includes(id)) return { status: "tracked", repo: id };

  // A transport that threw instead of answering is as unreachable as one that answered nothing: every
  // front end says the same words, and a key's Track never leaves an unhandled rejection behind.
  const check = await checkRepo(display, transport).catch((): RepoCheck => ({ status: "unreachable" }));
  if (check.status === "not-found") return { status: "not-found", message: `${display} not found, or you have no access` };
  if (check.status === "unreachable") return { status: "unreachable", message: UNREACHABLE };

  store.track(check.repo);
  return { status: "tracked", repo: check.repo };
}

/**
 * What tracking a clone did: the Tracked Repository and main checkout it holds, or the words to
 * show. A repository already on the Allowlist skips GitHub, as `TrackResult` does.
 */
export type TrackCloneResult =
  | { status: "tracked"; repo: string; path: string }
  | { status: "refused"; message: string }
  | { status: "not-found"; message: string }
  | { status: "unreachable"; message: string };

/** Whether a command-line name is a clone path: a leading `/`, `~` or `.` sets it apart from an
 * `owner/name` pair. */
export const isClonePath = (text: string): boolean => text.startsWith("/") || text.startsWith("~") || text.startsWith(".");

/** Expands a leading `~` and makes `text` an absolute path. */
export const absolutePath = (text: string): string => {
  const expanded = text === "~" ? homedir() : text.startsWith("~/") ? `${homedir()}${text.slice(1)}` : text;
  return resolve(expanded);
};

/** What a clone path refusal says: a missing path or a folder outside git is named plainly. */
const cloneRefused = (path: string, error: LocalError): string => {
  if (error.kind === "missing-path") return `no such path: ${path}`;
  if (error.kind === "not-a-repo") return `not a git repository: ${path}`;
  return error.message;
};

type ResolvedClonePath = { ok: true; path: string } | { ok: false; message: string };

/** Expands `text` and resolves it to its main checkout, refusing a path git cannot read. */
const resolveClonePath = async (text: string): Promise<ResolvedClonePath> => {
  const path = absolutePath(text);
  const main = await mainCheckout(path);
  if (!main.ok) return { ok: false, message: cloneRefused(path, main.error) };
  return { ok: true, path: main.value };
};

/**
 * Tracks the clone at `text`: expanded, made absolute and resolved to its main checkout, its GitHub
 * remote names the repository, that repository is tracked when it is not already on the Allowlist,
 * and the clone is added. Never writes to the clone.
 */
export async function trackClone(
  store: Store,
  text: string,
  transport: GhTransport = defaultTransport,
): Promise<TrackCloneResult> {
  const resolved = await resolveClonePath(text);
  if (!resolved.ok) return { status: "refused", message: resolved.message };
  const path = resolved.path;
  const remote = await githubRemote(path);
  if (!remote.ok) return { status: "refused", message: cloneRefused(path, remote.error) };
  if (remote.value === null) return { status: "refused", message: `no GitHub remote: ${path}` };
  const repo = parseRepo(remote.value);
  if (repo === null) return { status: "refused", message: `not an owner/name pair: ${JSON.stringify(remote.value)}` };
  const tracked = await track(store, repo.display, transport);
  if (tracked.status !== "tracked") return tracked;
  store.trackClone(tracked.repo, path);
  return { status: "tracked", repo: tracked.repo, path };
}

/** What untracking one clone did: the main checkout path it forgot, or the words to show. */
export type UntrackCloneResult =
  | { status: "untracked"; path: string }
  | { status: "refused"; message: string };

/**
 * Untracks one Tracked Clone by its path, expanded and resolved to its main checkout. The repository
 * and its other Tracked Clones stay, and files on disk are never touched.
 */
export async function untrackClone(store: Store, text: string): Promise<UntrackCloneResult> {
  const resolved = await resolveClonePath(text);
  if (!resolved.ok) return { status: "refused", message: resolved.message };
  if (!store.untrackClone(resolved.path)) {
    return { status: "refused", message: `${resolved.path} is not a Tracked Clone` };
  }
  return { status: "untracked", path: resolved.path };
}

/**
 * What untracking a repository would delete, in the glossary's names: the store's Pinned Issues,
 * the one kind a front end keeps. Null when it has nothing to lose. The caller asks before
 * untracking, since only it knows how to ask.
 */
export function untrackLoss(store: Store, repo: string): string | null {
  const pins = store.pins().filter((pin) => pin.repo === repo).length;
  return pins === 0 ? null : `Its ${pins} Pinned Issue${pins === 1 ? "" : "s"} will be deleted.`;
}

/**
 * Untracks a repository: everything Forge View held about it is forgotten (GLOSSARY.md, "Tracked
 * Repository"). What it would lose is `untrackLoss`'s.
 */
export function untrack(store: Store, repo: string): void {
  store.untrack(repo);
}

/** The question untracking `repo` asks the owner: what it would lose, and the keys that answer it.
 * Both terminal screens that offer `x` ask it in these words. */
export function untrackPrompt(store: Store, repo: string): string {
  const lost = untrackLoss(store, repo);
  return lost === null ? `Untrack ${repo}? y/n` : `Untrack ${repo}? ${lost} y/n`;
}

/**
 * What a refused pin tells the owner. The TUI and the command line print it: the words live here and
 * nowhere else.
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
