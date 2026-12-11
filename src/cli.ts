// The command line: `fv` with no command serves the website, `tui` runs the terminal front end
// on the same store, `track`, `untrack` and `list` manage the Allowlist, `pin` and `unpin` keep
// Pinned Issues, `home` prints what Home shows from the cache, and `help` prints the usage.
// Tracking, pinning and Home are all on the website and the TUI as well; the command line is what
// an agent reads instead of drawing a page.

import { systemClock, type Clock } from "./clock.ts";
import { fetchItem, spawnRunner, unresolved, type GhRunner } from "./github/index.ts";
import { NOTHING, NO_REPOSITORIES, ago, homeSection, type HomeSection } from "./home.ts";
import { itemMark } from "./marks.ts";
import { parseItemRef, parseItemText, repoId } from "./repo-id.ts";
import type { PinOutcome, Store } from "./store/index.ts";
import { PIN_REFUSED, track } from "./track.ts";

export const USAGE = `usage: fv [command] [--review]

Commands:
  (none)              serve the website on 127.0.0.1:PORT
  tui                 run the terminal front end on the same store
  track owner/name    add a repository to the Allowlist
  untrack owner/name  remove a repository from the Allowlist
  list                print the Tracked Repositories
  pin REF             pin an open Issue: owner/name#123 or its GitHub URL
  unpin REF           unpin a Pinned Issue, named the same way
  home [owner/name]   print Home from the cache: every Tracked Repository, or the named ones

Flags:
  --json              print home as JSON, one section per repository
  --review            mount the review feedback overlay
  -h, --help          print this usage

Environment:
  PORT                port for the website (default 4747)
  FORGE_VIEW_DB       store path (default ~/.forge-view/forge-view.db)`;

/** The commands that read or change the store and exit, before either front end opens. */
export type StoreInvocation =
  | { kind: "allowlist"; args: string[] }
  | { kind: "pins"; args: string[] }
  | { kind: "home"; args: string[]; json: boolean };

/** What the command line asked for, read before any of it runs. */
export type Invocation =
  | { kind: "serve"; review: boolean }
  | { kind: "tui" }
  | StoreInvocation
  | { kind: "usage" }
  | { kind: "unknown"; command: string };

/** Whether the command line asks for a store command, which runs and exits before either front end
 * opens: the one place that knows which kinds those are. */
export const isStoreInvocation = (invocation: Invocation): invocation is StoreInvocation =>
  invocation.kind === "allowlist" || invocation.kind === "pins" || invocation.kind === "home";

/**
 * Reads the arguments into what to run, so that a bad word is a message and an exit code rather
 * than a server on the port. `--review` is a flag wherever it appears, never a command; `--json`
 * is Home's alone, and with any other command it is a word the usage does not know.
 */
export function parseInvocation(args: string[]): Invocation {
  const review = args.includes("--review");
  const json = args.includes("--json");
  const words = args.filter((arg) => arg !== "--review" && arg !== "--json");
  const [command, ...extra] = words;
  if (json && command !== "home") return { kind: "unknown", command: "--json" };
  if (command === undefined) return { kind: "serve", review };
  if (command === "help" || command === "-h" || command === "--help") return { kind: "usage" };
  if (command === "tui") return extra[0] === undefined ? { kind: "tui" } : { kind: "unknown", command: extra[0] };
  if (command === "track" || command === "untrack" || command === "list") return { kind: "allowlist", args: words };
  if (command === "pin" || command === "unpin") return { kind: "pins", args: words };
  if (command === "home") return { kind: "home", args: extra, json };
  return { kind: "unknown", command };
}

/** The lines a store command prints, whichever one the command line asked for. */
export function storeCommand(store: Store, invocation: StoreInvocation, runner: GhRunner = spawnRunner): Promise<string[]> {
  switch (invocation.kind) {
    case "allowlist":
      return allowlistCommand(store, invocation.args, runner);
    case "pins":
      return pinsCommand(store, invocation.args, runner);
    case "home":
      return Promise.resolve(homeCommand(store, invocation.args, invocation.json));
  }
}

/**
 * Runs `track owner/name`, `untrack owner/name` or `list` against the store and returns the
 * lines to print. Throws on a bad repository name, a missing argument, or a repository GitHub
 * does not have. `parseInvocation` decides which of these a command line asks for.
 */
export async function allowlistCommand(store: Store, args: string[], runner: GhRunner = spawnRunner): Promise<string[]> {
  const [command, name, ...extra] = args;
  switch (command) {
    case "track": {
      if (!name || extra.length) throw new Error("usage: track owner/name");
      const tracked = await track(store, name, runner);
      if (tracked.status !== "tracked") throw new Error(tracked.message);
      return [tracked.repo];
    }
    case "untrack": {
      if (!name || extra.length) throw new Error("usage: untrack owner/name");
      const id = repoId(name);
      if (!store.untrack(id)) throw new Error(`${id} is not a Tracked Repository`);
      return [`untracked ${id}`];
    }
    case "list":
      return store.trackedRepositories();
    default:
      throw new Error(`unknown command: ${command}`);
  }
}

/**
 * Runs `pin REF` or `unpin REF`, where REF is `owner/name#123` or a GitHub Issue URL, and returns
 * the line to print. Throws on a reference that names no Item, on a pin the store refuses, and on
 * an unpin the store does not hold.
 *
 * A pin is the store's own: it refuses a repository outside the Allowlist, a PR and an Issue known
 * closed, in the words every front end shows. A missing Item is the one refusal read again from
 * GitHub — that one Item, fetched and cached — and then pinned. The store checks the Allowlist
 * before it looks the Item up, so no read here is for a repository outside it.
 */
export async function pinsCommand(store: Store, args: string[], runner: GhRunner = spawnRunner): Promise<string[]> {
  const [command, ref, ...extra] = args;
  if (command !== "pin" && command !== "unpin") throw new Error(`unknown command: ${command}`);
  if (ref === undefined || extra.length) throw new Error(`usage: ${command} owner/name#123`);
  const { repo, number } = requireItemText(ref);
  const pinned = `${repo}#${number}`;
  if (command === "unpin") {
    // A pin that is not there is still an unpin; a repository outside the Allowlist holds none.
    if (!store.unpin(repo, number)) throw new Error(`${pinned} is not a Pinned Issue`);
    return [`unpinned ${pinned}`];
  }
  let outcome = store.pin(repo, number);
  if (outcome === "missing") outcome = await pinFromGitHub(store, repo, number, runner);
  if (outcome !== "pinned") throw new Error(PIN_REFUSED[outcome]);
  return [`pinned ${pinned}`];
}

/**
 * Pins an Item the cache does not hold, by reading that one Item from GitHub and caching it. GitHub
 * refusing the Issue read because it has no such Issue is no failed read: the number names a PR or
 * nothing at all, which is what the PR read tells apart. Any other refusal, and any read that never
 * reached GitHub, is GitHub's to answer for.
 */
async function pinFromGitHub(store: Store, repo: string, number: number, runner: GhRunner): Promise<PinOutcome> {
  try {
    store.putItem(repo, number, await fetchItem(repo, "issue", number, runner));
  } catch (error) {
    if (!absent(error)) throw error;
    return (await isPullRequest(repo, number, runner)) ? "not-an-issue" : "missing";
  }
  return store.pin(repo, number);
}

/**
 * Whether GitHub has a PR at `repo#number`. A read that never reached GitHub still throws: the only
 * answer a caller can act on here is GitHub's own word for a node it has not got.
 */
async function isPullRequest(repo: string, number: number, runner: GhRunner): Promise<boolean> {
  try {
    await fetchItem(repo, "pr", number, runner);
    return true;
  } catch (error) {
    if (absent(error)) return false;
    throw error;
  }
}

/**
 * Whether a failed read is GitHub's word for an Item the account has not got. The Issue and PR
 * queries say `Could not resolve to …` — `unresolved` reads the Issue query's form, the PR query
 * names a `PullRequest` instead — and a PR's changed files answer 404. Any other refusal, and any
 * read that never reached GitHub, is GitHub's to answer for.
 */
function absent(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  return unresolved(message) || /Could not resolve to a PullRequest\b|failed \(404\)/.test(message);
}

/** What `fv home` reads besides the store: the time its ages are read against. A `fv` process
 * runs no poller, so no repository has a failure to show. */
export interface HomeDeps {
  clock?: Clock;
}

/** One Home section as `fv home --json` prints it: the website's own HomeSection, plus when the
 * listing behind it was fetched. */
export interface HomeRow extends HomeSection {
  /** When the repository's listing was fetched, ISO; null when nothing has fetched it. */
  fetchedAt: string | null;
}

/**
 * Home from the cache as it stands, with no GitHub call: one section per Tracked Repository, or
 * only the ones named, each built exactly as the website builds it (src/home.ts) and left out when
 * it holds nothing. Text prints the repository and its listing's age, then one line per Item, the
 * In-flight PRs before the Pinned Issues; `--json` prints the sections instead.
 */
export function homeCommand(store: Store, args: string[], json = false, deps: HomeDeps = {}): string[] {
  const { clock = systemClock } = deps;
  const tracked = store.trackedRepositories();
  const wanted = args.length ? args.map((text) => trackedOrThrow(text, tracked)) : tracked;
  const now = clock();
  const rows: HomeRow[] = [];
  for (const repo of wanted) {
    const listing = store.getRepo(repo);
    const section = homeSection(store, repo, null, listing);
    if (section !== null) rows.push({ ...section, fetchedAt: listing === null ? null : listing.fetchedAt.toISOString() });
  }
  if (json) return [JSON.stringify(rows, null, 2)];
  if (!rows.length) return [tracked.length ? NOTHING : NO_REPOSITORIES];
  return rows.flatMap((row) => [
    `${row.name}  (${row.fetchedAt === null ? "never fetched" : `fetched ${ago(row.fetchedAt, now)}`})`,
    ...[...row.inFlight, ...row.pins].map((item) => `${item.repo}#${item.number}  ${itemMark(item).label}  ${item.title}  ${ago(item.updatedAt, now)}`),
  ]);
}

/** The Allowlist identity of `name#number`: the full form only, since the ownerless one names no
 * repository to pin in. Anything else is no Item reference at all. */
function requireItemText(text: string): { repo: string; number: number } {
  const ref = parseItemText(text);
  const [owner, name] = ref?.repo.split("/") ?? [];
  const item = ref === null || owner === undefined || name === undefined ? null : parseItemRef(owner, name, `${ref.number}`);
  if (item === null) throw new Error(`not an Item reference: ${JSON.stringify(text)}`);
  return item;
}

/** The Allowlist identity of a repository named on the command line: Home can show no repository
 * the Allowlist does not hold, so one it does not hold is an error rather than an empty section. */
function trackedOrThrow(text: string, tracked: string[]): string {
  const repo = repoId(text);
  if (!tracked.includes(repo)) throw new Error(`${text} is not a Tracked Repository`);
  return repo;
}
