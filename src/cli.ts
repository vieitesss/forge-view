// The command line: `fv` with no command runs the terminal front end, `track`, `untrack` and `list`
// manage the Allowlist, `pin` and `unpin` keep Pinned Issues, `home` prints what Home shows from the
// cache, `notes` prints a pull request's open Notes beside GitHub's inline comments on its diff, `note
// reply` and `note resolve` answer a Note, `help` prints the usage and `skill` prints the bundled
// skill for an agent. The command line is what an agent reads instead of drawing a screen.

import { systemClock, type Clock } from "./clock.ts";
import { defaultTransport, fetchItem, unresolved, type GhTransport, type ItemDetail } from "./github/index.ts";
import { NOTHING, NO_REPOSITORIES, ago, homeEntries, homeSection, type HomeSection } from "./home.ts";
import { itemMark } from "./marks.ts";
import { localRepoSnapshot, type LocalRepoSnapshot } from "./poller/index.ts";
import {
  BASE_ANCHOR,
  WORKING_TREE_ANCHOR,
  commentsOn,
  GITHUB,
  noteId,
  notesAsComments,
  parseNoteId,
  reply,
  resolveNote,
  type DiffComment,
  type NoteAnchor,
} from "./notes.ts";
import { localBranchSubject, parseItemText, parseRepo, parseSubjectText, repoId, type SubjectText } from "./repo-id.ts";
import skill from "./skill.md" with { type: "text" };
import type { PinOutcome, Store } from "./store/index.ts";
import { PIN_REFUSED, track, trackClone, untrackClone } from "./track.ts";

/** The skill `fv skill` prints: the bundled Markdown file, verbatim, so it always teaches the
 * commands of the version that ships it. */
export const SKILL = skill;

export const USAGE = `usage: fv [command]

Commands:
  (none)              run the terminal front end on the store
  track owner/name|path
                      add a repository or a Tracked Clone to the Allowlist
  untrack owner/name|path
                      remove a repository or one Tracked Clone from the Allowlist
  list                print the Tracked Repositories and their clones
  pin REF             pin an open Issue: owner/name#123 or its GitHub URL
  unpin REF           unpin a Pinned Issue, named the same way
  home [owner/name]   print Home from the cache: every Tracked Repository, or the named ones
  notes owner/name#123
                      print a pull request's open Notes and the GitHub Comments on its diff
  notes owner/name@branch
                      print a Local branch's open Notes
  note reply ID TEXT  answer a Note as an agent
  note resolve ID     resolve a Note as an agent
  skill               print the skill that teaches an agent to use fv

Flags:
  --json              print home or notes as JSON
  --all               include the resolved Notes and GitHub Comments in notes
  -h, --help          print this usage

Environment:
  FORGE_VIEW_DB       store path (default ~/.forge-view/forge-view.db)`;

/** The flags each command takes, and the only ones: a flag of another command is a word the usage
 * does not name. `note` takes none, so `note reply`'s words stay the reply's text. */
const FLAGS: Record<string, readonly string[]> = { home: ["--json"], notes: ["--json", "--all"] };

/** Every flag `fv` knows, in the order a command line naming more than one is refused: `--json`
 * first, then `--all`. */
const KNOWN_FLAGS: readonly string[] = ["--json", "--all"];

/** The commands that read or change the store and exit, before the front end opens. */
export type StoreInvocation =
  | { kind: "allowlist"; args: string[] }
  | { kind: "pins"; args: string[] }
  | { kind: "home"; args: string[]; json: boolean }
  | { kind: "notes"; args: string[]; json: boolean; all: boolean }
  | { kind: "note"; args: string[] };

/** What the command line asked for, read before any of it runs. */
export type Invocation = { kind: "tui" } | StoreInvocation | { kind: "usage" } | { kind: "skill" } | { kind: "unknown"; command: string };

/** Whether the command line asks for a store command, which runs and exits before the front end
 * opens: the one place that knows which kinds those are. */
export const isStoreInvocation = (invocation: Invocation): invocation is StoreInvocation =>
  invocation.kind === "allowlist" ||
  invocation.kind === "pins" ||
  invocation.kind === "home" ||
  invocation.kind === "notes" ||
  invocation.kind === "note";

/**
 * Reads the arguments into what to run, so that a bad word is a message and an exit code rather
 * than a terminal taken over. `--json` belongs to Home and to the Notes listing, `--all` to the
 * listing alone, and with any other command either is a word the usage does not know. `note reply`
 * takes neither, and the words after its id are the reply's text, so a flag named there is text.
 */
export function parseInvocation(args: string[]): Invocation {
  const [command, ...rest] = args;
  if (command === undefined) return { kind: "tui" };
  const takes = FLAGS[command] ?? [];
  const replyText = command === "note" && rest[0] === "reply";
  const refused = replyText ? undefined : KNOWN_FLAGS.find((flag) => rest.includes(flag) && !takes.includes(flag));
  if (refused !== undefined) return { kind: "unknown", command: refused };
  const words = rest.filter((word) => !takes.includes(word));
  if (command === "help" || command === "-h" || command === "--help") return { kind: "usage" };
  if (command === "skill") return { kind: "skill" };
  if (command === "track" || command === "untrack" || command === "list") return { kind: "allowlist", args: [command, ...words] };
  if (command === "pin" || command === "unpin") return { kind: "pins", args: [command, ...words] };
  if (command === "home") return { kind: "home", args: words, json: rest.includes("--json") };
  if (command === "notes") return { kind: "notes", args: words, json: rest.includes("--json"), all: rest.includes("--all") };
  if (command === "note") return { kind: "note", args: rest };
  return { kind: "unknown", command };
}

/** The lines a store command prints, whichever one the command line asked for. */
export function storeCommand(store: Store, invocation: StoreInvocation, transport: GhTransport = defaultTransport): Promise<string[]> {
  switch (invocation.kind) {
    case "allowlist":
      return allowlistCommand(store, invocation.args, transport);
    case "pins":
      return pinsCommand(store, invocation.args, transport);
    case "home":
      return homeCommand(store, invocation.args, invocation.json);
    case "notes":
      return notesCommand(store, invocation.args, { json: invocation.json, all: invocation.all }, transport);
    case "note":
      return Promise.resolve(noteCommand(store, invocation.args));
  }
}

/** Whether a command-line name is a clone path: a leading `/`, `~` or `.` sets it apart from an
 * `owner/name` pair. */
const isClonePath = (text: string): boolean => text.startsWith("/") || text.startsWith("~") || text.startsWith(".");

/**
 * Runs `track owner/name|path`, `untrack owner/name|path` or `list` against the store and returns
 * the lines to print. Throws on a bad repository name, a missing argument, a path that is not a
 * clone with a GitHub remote, or a repository GitHub does not have. `parseInvocation` decides which
 * of these a command line asks for.
 */
export async function allowlistCommand(store: Store, args: string[], transport: GhTransport = defaultTransport): Promise<string[]> {
  const [command, name, ...extra] = args;
  switch (command) {
    case "track": {
      if (!name || extra.length) throw new Error("usage: track owner/name|path");
      if (isClonePath(name)) {
        const tracked = await trackClone(store, name, transport);
        if (tracked.status !== "tracked") throw new Error(tracked.message);
        return [tracked.repo];
      }
      const tracked = await track(store, name, transport);
      if (tracked.status !== "tracked") throw new Error(tracked.message);
      return [tracked.repo];
    }
    case "untrack": {
      if (!name || extra.length) throw new Error("usage: untrack owner/name|path");
      if (isClonePath(name)) {
        const untracked = await untrackClone(store, name);
        if (untracked.status !== "untracked") throw new Error(untracked.message);
        return [`untracked ${untracked.path}`];
      }
      const id = repoId(name);
      if (!store.untrack(id)) throw new Error(`${id} is not a Tracked Repository`);
      return [`untracked ${id}`];
    }
    case "list":
      return store.trackedRepositories().flatMap((repo) => [repo, ...store.clones(repo).map((path) => `  ${path}`)]);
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
 * closed, in the words `PIN_REFUSED` holds: the TUI shows them and so does this command. A missing
 * Item is the one refusal read again from
 * GitHub — that one Item, fetched and cached — and then pinned. The store checks the Allowlist
 * before it looks the Item up, so no read here is for a repository outside it.
 */
export async function pinsCommand(store: Store, args: string[], transport: GhTransport = defaultTransport): Promise<string[]> {
  const [command, ref, ...extra] = args;
  if (command !== "pin" && command !== "unpin") throw new Error(`unknown command: ${command}`);
  if (ref === undefined || extra.length) throw new Error(`usage: ${command} owner/name#123`);
  const { repo, number } = requireItemText(ref);
  const pinned = `${repo}#${number}`;
  if (command === "unpin") {
    // An Issue that is not a Pinned Issue is refused the same way wherever it is: the store removes
    // a pin and answers, and a repository outside the Allowlist holds no pin to remove.
    if (!store.unpin(repo, number)) throw new Error(`${pinned} is not a Pinned Issue`);
    return [`unpinned ${pinned}`];
  }
  let outcome = store.pin(repo, number);
  if (outcome === "missing") outcome = await pinFromGitHub(store, repo, number, transport);
  if (outcome !== "pinned") throw new Error(PIN_REFUSED[outcome]);
  return [`pinned ${pinned}`];
}

/**
 * Pins an Item the cache does not hold, by reading that one Item from GitHub and caching it. GitHub
 * refusing the Issue read because it has no such Issue is no failed read: the number names a PR or
 * nothing at all, which is what the PR read tells apart. Any other refusal, and any read that never
 * reached GitHub, is GitHub's to answer for.
 */
async function pinFromGitHub(store: Store, repo: string, number: number, transport: GhTransport): Promise<PinOutcome> {
  try {
    store.putItem(repo, number, await fetchItem(repo, "issue", number, transport));
  } catch (error) {
    if (!absent(error)) throw error;
    return (await isPullRequest(repo, number, transport)) ? "not-an-issue" : "missing";
  }
  return store.pin(repo, number);
}

/**
 * Whether GitHub has a PR at `repo#number`. A read that never reached GitHub still throws: the only
 * answer a caller can act on here is GitHub's own word for a node it has not got.
 */
async function isPullRequest(repo: string, number: number, transport: GhTransport): Promise<boolean> {
  try {
    await fetchItem(repo, "pr", number, transport);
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

/** What `fv home` reads besides the store: the time its ages are read against, and how a
 * repository's Local branches are read. A `fv` process runs no poller, so no cached poller error
 * is included. */
export interface HomeDeps {
  clock?: Clock;
  /** Reads a repository's Local branches; defaults to the poller's policy read. */
  localSnapshot?: (store: Store, repo: string) => Promise<LocalRepoSnapshot>;
}

/** One Home section as `fv home --json` prints it: a HomeSection, plus when the listing behind it
 * was fetched. */
export interface HomeRow extends HomeSection {
  /** When the repository's listing was fetched, ISO; null when nothing has fetched it. */
  fetchedAt: string | null;
}

/**
 * Home from the cache as it stands, with no GitHub call: one section per Tracked Repository, or
 * only the ones named, each built as the TUI builds it (src/home.ts) and left out when
 * it holds nothing. Local branches are read once through the same policy the poller uses. Text
 * prints the repository and its listing's age, then one line per Item and Local branch, the
 * In-flight PRs with their matching Local branches before the Pinned Issues; `--json` prints the
 * sections instead.
 */
export async function homeCommand(store: Store, args: string[], json = false, deps: HomeDeps = {}): Promise<string[]> {
  const { clock = systemClock, localSnapshot = localRepoSnapshot } = deps;
  const tracked = store.trackedRepositories();
  const wanted = args.length ? args.map((text) => trackedOrThrow(text, tracked)) : tracked;
  const now = clock();
  const rows: HomeRow[] = [];
  for (const repo of wanted) {
    const listing = store.getRepo(repo);
    const local = await localSnapshot(store, repo);
    const section = homeSection(store, repo, null, listing, local);
    if (section !== null) rows.push({ ...section, fetchedAt: listing === null ? null : listing.fetchedAt.toISOString() });
  }
  if (json) return [JSON.stringify(rows, null, 2)];
  if (!rows.length) return [tracked.length ? NOTHING : NO_REPOSITORIES];
  return rows.flatMap((row) => [
    `${row.name}  (${row.fetchedAt === null ? "never fetched" : `fetched ${ago(row.fetchedAt, now)}`})`,
    ...homeEntries(row).map((entry) => {
      if (entry.kind === "local") {
        const branch = entry.branch;
        const details = [
          branch.prNumber === null ? null : `#${branch.prNumber}`,
          branch.worktreeFolder,
          branch.lastPushed === null ? null : `${branch.unpushedCount} unpushed`,
          branch.dirty ? "uncommitted" : null,
        ].filter((part) => part !== null);
        return `${row.repo}@${branch.branch}  Local branch  ${details.join("  ")}`;
      }
      const item = entry.kind === "pr" ? entry.pr : entry.item;
      return `${item.repo}#${item.number}  ${itemMark(item).label}  ${item.title}  ${ago(item.updatedAt, now)}`;
    }),
    ...(row.localError === null ? [] : [`could not refresh: ${row.localError}`]),
  ]);
}

/**
 * Runs `notes owner/name#N` or `notes owner/name@branch`, printing the Subject's open Notes, one pull
 * request's unresolved inline GitHub Comments included, outdated ones included, `--all` adding the
 * resolved ones, as text or as `--json`. A Local branch is read from the store alone, with no GitHub
 * read. Throws on a missing or malformed reference, on a repository outside the Allowlist, and on a
 * number GitHub has no pull request at.
 *
 * The pull request is fetched through the Item read and cached as the TUI caches it, so Copilot's
 * comments appear even when no screen has opened the pull request. When the read fails, what the
 * cache holds is printed and marked stale; with nothing cached the read's own error stands.
 */
export async function notesCommand(
  store: Store,
  args: string[],
  flags: NotesFlags = {},
  transport: GhTransport = defaultTransport,
): Promise<string[]> {
  const usage = "usage: notes owner/name#123|owner/name@branch [--json] [--all]";
  const [ref, ...extra] = args;
  if (ref === undefined || extra.length > 0) throw new Error(usage);
  const asked = requireSubjectText(ref);
  if (!store.trackedRepositories().includes(asked.repo)) throw new Error(`${asked.repo} is not a Tracked Repository`);

  if (asked.kind === "branch") {
    const comments = notesAsComments(store, localBranchSubject(asked.repo, asked.branch), flags.all === true, () => true);
    if (flags.json === true) {
      return [JSON.stringify({ repo: asked.repo, branch: asked.branch, comments: comments.map((entry) => printedBlock(entry, null)) }, null, 2)];
    }
    return commentListing(comments, null);
  }

  const { repo, number } = asked;
  const { detail, stale } = await pullRequestDetail(store, repo, number, transport);
  const comments = commentsOn(store, repo, number, detail, flags.all === true);
  const head = detail.headRefOid ?? detail.commits.at(-1)?.oid ?? null;
  if (flags.json === true) {
    return [JSON.stringify({ repo, number, stale, comments: comments.map((entry) => printedBlock(entry, head)) }, null, 2)];
  }
  const lines = commentListing(comments, head);
  return stale ? [STALE, "", ...lines] : lines;
}

/** A listing's blocks as text, separated by blank lines, or the empty-listing words. */
function commentListing(comments: DiffComment[], head: string | null): string[] {
  const blocks = comments.flatMap((entry, index) => (index === 0 ? commentBlock(entry, head) : ["", ...commentBlock(entry, head)]));
  return blocks.length === 0 ? [NO_COMMENTS] : blocks;
}

/** How `fv notes` shows an Anchor: `head` when it is the current pull request head, `base` or
 * `working tree` as written, and otherwise its first seven characters. Null for a GitHub Comment. */
function anchorText(anchor: NoteAnchor | null, head: string | null): string | null {
  if (anchor === null) return null;
  if (anchor === BASE_ANCHOR || anchor === WORKING_TREE_ANCHOR) return anchor;
  if (head !== null && anchor === head) return "head";
  return anchor.slice(0, 7);
}

/** The flags `fv notes` takes: `--json` for the blocks structured, `--all` for resolved Comments too. */
export interface NotesFlags {
  /** Print the blocks as JSON, one field per thing the text shows, and `stale` as a field. */
  json?: boolean;
  /** Include the resolved Notes and GitHub Comments. */
  all?: boolean;
}

/** What `fv notes` says when the pull request holds no open Comments. */
const NO_COMMENTS = "no open comments";

/** What `fv notes` says first when GitHub could not be read: what follows is the cache's. */
const STALE = "warning: GitHub could not be reached, so this is the cached pull request";

/** What writing to a GitHub Comment says: it lives on GitHub, and nothing here writes to GitHub. */
const GITHUB_READ_ONLY = "GitHub Comments are read-only: fv answers Notes only";

/**
 * The pull request as GitHub has it now, cached as the TUI caches it. A read that fails falls back to
 * the cached detail, marked stale; with nothing cached — or nothing but the Issue the number turned
 * out to be — the read's own error stands.
 */
async function pullRequestDetail(
  store: Store,
  repo: string,
  number: number,
  transport: GhTransport,
): Promise<{ detail: ItemDetail; stale: boolean }> {
  try {
    const detail = await fetchItem(repo, "pr", number, transport);
    store.putItem(repo, number, detail);
    return { detail, stale: false };
  } catch (error) {
    const cached = store.getItem(repo, number);
    if (cached === null || cached.value.item.kind !== "pr") throw error;
    return { detail: cached.value, stale: true };
  }
}

/** The indent a body's later lines carry: four spaces, distinct from the two a code line carries, so
 * no line of a body or a reply can start at column 0 where an `author: ` line opens one. */
const BODY_INDENT = "    ";

/** One body or reply as text: the author and the body's first line on column 0, then every later line
 * indented. A blank line inside the body prints as the indent alone, so an empty line still marks
 * where a block ends. */
function saidBy(author: string, body: string): string[] {
  const [first = "", ...later] = body.split("\n");
  return [`${author}: ${first}`, ...later.map((line) => (line === "" ? BODY_INDENT : `${BODY_INDENT}${line}`))];
}

/** One block of `fv notes`: a line saying what and where, the code it covers, then its body and its
 * replies, each opened by its author. */
function commentBlock(entry: DiffComment, head: string | null): string[] {
  const range = entry.firstLine === entry.lastLine ? `${entry.firstLine}` : `${entry.firstLine}-${entry.lastLine}`;
  const anchor = anchorText(entry.anchor, head);
  const marks = [
    entry.outdated ? "outdated" : null,
    entry.resolved ? "resolved" : null,
    entry.readOnly ? "read-only" : null,
    entry.url,
  ].filter((mark) => mark !== null);
  const header = [entry.id, entry.path, entry.side, range, ...(anchor === null ? [] : [anchor]), ...marks].join(" ");
  return [
    header,
    ...entry.lines.map((line) => `  ${line}`),
    ...saidBy(entry.author, entry.body),
    ...entry.replies.flatMap((answer) => saidBy(answer.author, answer.body)),
  ];
}

/**
 * One block as `--json` prints it: the fields the listing has always carried, and nothing the TUI
 * reads for itself. The times the Diff draws as ages stay out of it, so an agent that parses the
 * listing is given no field it did not ask for.
 *
 * That shape is frozen on purpose, which is why `printedBlock` names every field it publishes instead
 * of taking the rest of the block: a field `DiffComment` gains stays out of the listing until someone
 * decides to publish it, rather than slipping in under an agent's parser. `cli.test.ts` pins the
 * fields themselves.
 */
export interface PrintedBlock extends Omit<DiffComment, "createdAt" | "note" | "replies" | "anchor"> {
  anchor: string | null;
  replies: Array<{ author: string; body: string }>;
}

function printedBlock(entry: DiffComment, head: string | null): PrintedBlock {
  return {
    kind: entry.kind,
    id: entry.id,
    anchor: anchorText(entry.anchor, head),
    author: entry.author,
    path: entry.path,
    side: entry.side,
    firstLine: entry.firstLine,
    lastLine: entry.lastLine,
    outdated: entry.outdated,
    resolved: entry.resolved,
    url: entry.url,
    readOnly: entry.readOnly,
    lines: entry.lines,
    body: entry.body,
    replies: entry.replies.map((answer) => ({ author: answer.author, body: answer.body })),
  };
}

/**
 * Runs `note reply n12 "text"` or `note resolve n12`, writing as `agent`, and returns the line to
 * print. Throws on a malformed id, on an id the store holds no Note for, and on `github`: a GitHub
 * Comment is GitHub's, and Forge View writes no GitHub comment.
 */
export function noteCommand(store: Store, args: string[]): string[] {
  const [command, idText, ...rest] = args;
  if (command !== "reply" && command !== "resolve") throw new Error("usage: note reply n12 <text> | note resolve n12");
  if (idText === undefined || (command === "resolve" && rest.length > 0)) {
    throw new Error(command === "reply" ? "usage: note reply n12 <text>" : "usage: note resolve n12");
  }
  const id = parseNoteId(idText);
  if (id === null) throw new Error(idText === GITHUB ? GITHUB_READ_ONLY : `not a Note id: ${JSON.stringify(idText)}`);
  const write = command === "reply" ? reply(store, id, rest.join(" "), "agent") : resolveNote(store, id);
  if (write.outcome === "written") return [`${command === "reply" ? "replied" : "resolved"} ${noteId(id)}`];
  throw new Error(write.outcome === "unknown" ? `${noteId(id)} is not a Note` : "a reply needs a body");
}

/** The Subject `fv notes` was asked for, or the refusal for text that names none. */
function requireSubjectText(text: string): SubjectText {
  const asked = parseSubjectText(text);
  if (asked === null) throw new Error(`not an Item reference: ${JSON.stringify(text)}`);
  return asked;
}

/** The Allowlist identity of `name#number`: the full form only, since the ownerless one names no
 * repository to pin in, and a number only as one the store counts. Anything else is no Item
 * reference at all. */
function requireItemText(text: string): { repo: string; number: number } {
  const ref = parseItemText(text);
  const repo = ref === null ? null : parseRepo(ref.repo);
  if (ref === null || repo === null || !Number.isSafeInteger(ref.number) || ref.number <= 0) {
    throw new Error(`not an Item reference: ${JSON.stringify(text)}`);
  }
  return { repo: repo.id, number: ref.number };
}

/** The Allowlist identity of a repository named on the command line: Home can show no repository
 * the Allowlist does not hold, so one it does not hold is an error rather than an empty section. */
function trackedOrThrow(text: string, tracked: string[]): string {
  const repo = repoId(text);
  if (!tracked.includes(repo)) throw new Error(`${text} is not a Tracked Repository`);
  return repo;
}
