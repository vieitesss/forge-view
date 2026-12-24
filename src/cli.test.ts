import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  SKILL,
  USAGE,
  allowlistCommand,
  homeCommand,
  isStoreInvocation,
  noteCommand,
  notesCommand,
  parseInvocation,
  pinsCommand,
} from "./cli.ts";
import type { PrintedBlock } from "./cli.ts";
import skillText from "./skill.md" with { type: "text" };
import type { Clock } from "./clock.ts";
import { EPOCH, fakeClock } from "./fake-clock.ts";
import type { GhResponse, GhTransport, Item, ItemDetail, ListedPR, RepoItems } from "./github/index.ts";
import { NOTHING, NO_REPOSITORIES } from "./home.ts";
import type { LocalBranch } from "./local/index.ts";
import { throwawayRepo, type ThrowawayRepo } from "./local/throwaway.ts";
import { BASE_ANCHOR, WORKING_TREE_ANCHOR, createNote, reply, type DiffComment, type NewNote, type Note } from "./notes.ts";
import { localBranchSubject, pullRequestSubject } from "./repo-id.ts";
import { openStore, type Store } from "./store/index.ts";

let store: Store | undefined;
const repos: ThrowawayRepo[] = [];
afterEach(() => {
  store?.close();
  store = undefined;
  for (const repo of repos.splice(0)) repo.cleanup();
});

const open = (clock?: Clock): Store => (store = openStore(":memory:", clock));

/** A throwaway repository with a GitHub remote, cleaned up after the test. */
const tempRepo = (): ThrowawayRepo => {
  const repo = throwawayRepo();
  repos.push(repo);
  return repo;
};

/** Runs git in a throwaway repository from a test; the app itself only reads through src/local. */
const gitIn = (cwd: string, argv: string[]): void => {
  const child = Bun.spawnSync(["git", "-C", cwd, ...argv], { stdout: "pipe", stderr: "pipe" });
  if (child.exitCode !== 0) throw new Error(`git ${argv.join(" ")}: ${child.stderr.toString()}`);
};

/** A second independent clone of `repo`'s origin, under the same GitHub remote. */
const secondClone = (repo: ThrowawayRepo, name: string): string => {
  const path = join(repo.root, name);
  gitIn(repo.root, ["clone", "-q", repo.origin, path]);
  gitIn(path, ["remote", "set-url", "origin", `https://github.com/${repo.remote}.git`]);
  return path;
};

/** A transport that answers every Track check with `response` and counts how often it was asked. */
const github = (response: Partial<GhResponse> = {}): { transport: GhTransport; calls: () => number } => {
  let calls = 0;
  return {
    calls: () => calls,
    transport: async () => {
      calls += 1;
      return { status: 200, body: JSON.stringify({ full_name: "Acme/Busy" }), stderr: "", headers: {}, ...response };
    },
  };
};

test("track adds a repository to the Allowlist, answers GitHub's spelling of it, and list shows it", async () => {
  const s = open();
  const { transport } = github();

  expect(await allowlistCommand(s, ["track", "acme/busy"], transport)).toEqual(["Acme/Busy"]);
  expect(await allowlistCommand(s, ["list"])).toEqual(["acme/busy"]);
  expect(s.trackedRepositories()).toEqual(["acme/busy"]);
});

test("track of a repository GitHub does not know says so, and leaves the Allowlist alone", async () => {
  const s = open();
  const { transport } = github({ status: 404, body: JSON.stringify({ message: "Not Found" }) });

  await expect(allowlistCommand(s, ["track", "acme/buz"], transport)).rejects.toThrow("acme/buz not found, or you have no access");
  expect(s.trackedRepositories()).toEqual([]);
});

test("track that cannot reach GitHub says so instead of guessing a name", async () => {
  const s = open();
  const { transport } = github({ status: 403, body: JSON.stringify({ message: "API rate limit exceeded" }) });

  await expect(allowlistCommand(s, ["track", "acme/busy"], transport)).rejects.toThrow("Couldn't reach GitHub, try again");
  expect(s.trackedRepositories()).toEqual([]);
});

test("track of a repository already on the Allowlist answers it without asking GitHub again", async () => {
  const s = open();
  s.track("acme/busy");
  const { transport, calls } = github();

  expect(await allowlistCommand(s, ["track", "ACME/Busy"], transport)).toEqual(["acme/busy"]);
  expect(calls()).toBe(0);
});

test("track rejects an invalid name and leaves the Allowlist alone", async () => {
  const s = open();
  const { transport, calls } = github();

  await expect(allowlistCommand(s, ["track", "not-a-repo"], transport)).rejects.toThrow(/not an owner\/name pair/);
  expect(calls()).toBe(0);
  expect(s.trackedRepositories()).toEqual([]);
});

test("untrack removes a repository", async () => {
  const s = open();
  s.track("acme/busy");

  expect(await allowlistCommand(s, ["untrack", "acme/busy"])).toEqual(["untracked acme/busy"]);
  expect(s.trackedRepositories()).toEqual([]);
});

test("untrack of the name GitHub redirected says it is not tracked, and the repository it stored stays", async () => {
  const s = open();
  const { transport } = github();

  expect(await allowlistCommand(s, ["track", "acme/busy-old"], transport)).toEqual(["Acme/Busy"]);
  await expect(allowlistCommand(s, ["untrack", "acme/busy-old"])).rejects.toThrow("acme/busy-old is not a Tracked Repository");
  expect(await allowlistCommand(s, ["list"])).toEqual(["acme/busy"]);
  expect(await allowlistCommand(s, ["untrack", "acme/busy"])).toEqual(["untracked acme/busy"]);
  expect(await allowlistCommand(s, ["list"])).toEqual([]);
});

test("track without a name is a usage error", async () => {
  const s = open();

  await expect(allowlistCommand(s, ["track"])).rejects.toThrow(/usage/);
});

test("track of a clone path whose repository is already tracked adds the clone and asks GitHub nothing", async () => {
  const s = open();
  const repo = tempRepo();
  s.track(repo.remote);
  const { transport, calls } = github();

  expect(await allowlistCommand(s, ["track", repo.main], transport)).toEqual(["acme/widgets"]);
  expect(calls()).toBe(0);
  expect(s.clones("acme/widgets")).toEqual([repo.main]);
});

test("track of a clone path whose repository is not tracked tracks both", async () => {
  const s = open();
  const repo = tempRepo();
  const { transport, calls } = github({ body: JSON.stringify({ full_name: "Acme/Widgets" }) });

  expect(await allowlistCommand(s, ["track", repo.main], transport)).toEqual(["Acme/Widgets"]);
  expect(calls()).toBe(1);
  expect(s.trackedRepositories()).toEqual(["acme/widgets"]);
  expect(s.clones("acme/widgets")).toEqual([repo.main]);
});

test("track of a clone path passes through the Track check's refusals and leaves the store alone", async () => {
  const s = open();
  const repo = tempRepo();
  const missing = github({ status: 404, body: JSON.stringify({ message: "Not Found" }) });
  await expect(allowlistCommand(s, ["track", repo.main], missing.transport)).rejects.toThrow(
    "acme/widgets not found, or you have no access",
  );
  expect(missing.calls()).toBe(1);

  const down = github({ status: 403, body: JSON.stringify({ message: "API rate limit exceeded" }) });
  await expect(allowlistCommand(s, ["track", repo.main], down.transport)).rejects.toThrow("Couldn't reach GitHub, try again");
  expect(down.calls()).toBe(1);
  expect(s.trackedRepositories()).toEqual([]);
  expect(s.clones("acme/widgets")).toEqual([]);
});

test("track of a worktree path tracks its main checkout", async () => {
  const s = open();
  const repo = tempRepo();
  s.track(repo.remote);

  expect(await allowlistCommand(s, ["track", repo.worktree], github().transport)).toEqual(["acme/widgets"]);
  expect(s.clones("acme/widgets")).toEqual([repo.main]);
});

test("track refuses a path that does not exist, is not a git repository, or has no GitHub remote", async () => {
  const s = open();
  const repo = tempRepo();
  const { transport, calls } = github();
  const gone = join(repo.root, "gone");
  const plain = join(repo.root, "plain");
  mkdirSync(plain);

  await expect(allowlistCommand(s, ["track", gone], transport)).rejects.toThrow(`no such path: ${gone}`);
  await expect(allowlistCommand(s, ["track", plain], transport)).rejects.toThrow(`not a git repository: ${plain}`);
  gitIn(repo.main, ["remote", "set-url", "origin", "https://gitlab.com/acme/widgets.git"]);
  await expect(allowlistCommand(s, ["track", repo.main], transport)).rejects.toThrow(`no GitHub remote: ${repo.main}`);
  expect(calls()).toBe(0);
  expect(s.trackedRepositories()).toEqual([]);
  expect(s.clones("acme/widgets")).toEqual([]);
});

test("track of two clones of one repository keeps both, and list shows them under it", async () => {
  const s = open();
  const repo = tempRepo();
  const second = secondClone(repo, "second");
  s.track(repo.remote);
  const { transport, calls } = github();

  expect(await allowlistCommand(s, ["track", repo.main], transport)).toEqual(["acme/widgets"]);
  expect(await allowlistCommand(s, ["track", second], transport)).toEqual(["acme/widgets"]);
  expect(calls()).toBe(0);
  expect(await allowlistCommand(s, ["list"])).toEqual(["acme/widgets", `  ${repo.main}`, `  ${second}`]);
});

test("untrack of a clone path forgets that clone only and leaves the repository, its Notes and its files", async () => {
  const s = open();
  const repo = tempRepo();
  const second = secondClone(repo, "second");
  store = s;
  s.track(repo.remote);
  s.trackClone(repo.remote, repo.main);
  s.trackClone(repo.remote, second);
  const note = createNote(s, {
    subject: localBranchSubject("acme/widgets", "feature"),
    anchor: WORKING_TREE_ANCHOR,
    location: { path: "README.md", side: "new", firstLine: 1, lastLine: 1, lines: ["hello"] },
    author: "owner",
    body: "On the branch.",
  });
  if (note.outcome !== "written") throw new Error(`the Note was ${note.outcome}`);

  expect(await allowlistCommand(s, ["untrack", repo.worktree])).toEqual([`untracked ${repo.main}`]);
  expect(await allowlistCommand(s, ["list"])).toEqual(["acme/widgets", `  ${second}`]);
  expect(s.clones("acme/widgets")).toEqual([second]);
  expect(s.trackedRepositories()).toEqual(["acme/widgets"]);
  expect(s.notesOn("acme/widgets@feature").map((kept) => kept.body)).toEqual(["On the branch."]);
  expect(existsSync(repo.main)).toBe(true);
  expect(readFileSync(join(repo.main, "README.md"), "utf8")).toBe("hello\n");
});

test("untrack of a path that is not a Tracked Clone or does not exist is refused", async () => {
  const s = open();
  const repo = tempRepo();
  const gone = join(repo.root, "gone");

  await expect(allowlistCommand(s, ["untrack", repo.main])).rejects.toThrow(`${repo.main} is not a Tracked Clone`);
  await expect(allowlistCommand(s, ["untrack", gone])).rejects.toThrow(`no such path: ${gone}`);
});

test("no command runs the terminal front end", () => {
  expect(parseInvocation([])).toEqual({ kind: "tui" });
});

test("help, --help and -h all ask for the usage", () => {
  for (const word of ["help", "--help", "-h"]) expect(parseInvocation([word])).toEqual({ kind: "usage" });
});

test("the tui word and --review are words the usage does not know", () => {
  expect(parseInvocation(["tui"])).toEqual({ kind: "unknown", command: "tui" });
  expect(parseInvocation(["--review"])).toEqual({ kind: "unknown", command: "--review" });
});

test("Allowlist commands keep their arguments for allowlistCommand to read", () => {
  expect(parseInvocation(["list"])).toEqual({ kind: "allowlist", args: ["list"] });
  expect(parseInvocation(["track", "acme/busy"])).toEqual({ kind: "allowlist", args: ["track", "acme/busy"] });
  expect(parseInvocation(["untrack", "acme/busy"])).toEqual({ kind: "allowlist", args: ["untrack", "acme/busy"] });
  expect(parseInvocation(["track", "~/code/widgets"])).toEqual({ kind: "allowlist", args: ["track", "~/code/widgets"] });
  expect(parseInvocation(["untrack", "./widgets"])).toEqual({ kind: "allowlist", args: ["untrack", "./widgets"] });
});

test("the usage names a path for track and untrack, and clones for list", () => {
  for (const told of ["track owner/name|path", "untrack owner/name|path", "their clones"]) {
    expect(USAGE).toContain(told);
  }
});

test("a word that is not a command is the command the usage names", () => {
  expect(parseInvocation(["bogus"])).toEqual({ kind: "unknown", command: "bogus" });
  expect(parseInvocation(["--bogus"])).toEqual({ kind: "unknown", command: "--bogus" });
});

// A repository listing as the store caches it: `prs` are its open PRs, `extra` everything else.
const listing = (repo: string, prs: ListedPR[] = [], extra: Partial<RepoItems> = {}): RepoItems => ({
  repo,
  url: `https://github.com/${repo}`,
  openPRs: prs,
  openIssues: [],
  closedPRsLast30Days: [],
  closedLast30Days: [],
  ...extra,
});

// Ages the home tests read: two hours and two days before EPOCH, so `ago` says 2h and 2d.
const pr = (repo: string, number: number, extra: Partial<ListedPR> = {}): ListedPR => ({
  repo,
  number,
  kind: "pr",
  title: `PR ${number}`,
  state: "OPEN",
  author: "owner",
  url: `https://github.com/${repo}/pull/${number}`,
  updatedAt: "2026-11-30T22:04:00Z",
  body: "",
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  labels: [],
  links: [],
  checks: null,
  reviewDecision: null,
  copilot: { verdict: null, pending: false },
  inFlight: true,
  ...extra,
});

const issue = (repo: string, number: number, extra: Partial<Item> = {}): Item => ({
  repo,
  number,
  kind: "issue",
  title: `Issue ${number}`,
  state: "OPEN",
  author: "owner",
  url: `https://github.com/${repo}/issues/${number}`,
  updatedAt: "2026-11-29T00:04:00Z",
  body: "",
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  labels: [],
  links: [],
  ...extra,
});

/** One Issue as the GitHub query answers it. */
const rawIssue = (number: number): unknown => ({
  number,
  title: `Issue ${number}`,
  state: "OPEN",
  url: `https://github.com/Acme/Busy/issues/${number}`,
  updatedAt: "2026-11-30T22:04:00Z",
  body: "",
  author: { login: "owner" },
  comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
});

/** A transport answering the one Issue read `fv pin` makes, and counting every call it took. */
const issueTransport = (read: unknown = rawIssue(3)): { transport: GhTransport; calls: () => number } => {
  let calls = 0;
  return {
    calls: () => calls,
    transport: async () => {
      calls += 1;
      return { status: 200, body: JSON.stringify({ data: { repository: { nameWithOwner: "Acme/Busy", issue: read } } }), stderr: "", headers: {} };
    },
  };
};

/** A Tracked Repository whose listing holds `prs` as open PRs and `extra` besides. */
const trackedWith = async (s: Store, prs: ListedPR[] = [], extra: Partial<RepoItems> = {}): Promise<void> => {
  s.track("acme/busy");
  await s.putRepo("Acme/Busy", listing("Acme/Busy", prs, extra));
};

test("pin, unpin and home are the commands they name", () => {
  expect(parseInvocation(["pin", "acme/busy#3"])).toEqual({ kind: "pins", args: ["pin", "acme/busy#3"] });
  expect(parseInvocation(["unpin", "acme/busy#3"])).toEqual({ kind: "pins", args: ["unpin", "acme/busy#3"] });
  expect(parseInvocation(["home"])).toEqual({ kind: "home", args: [], json: false });
  expect(parseInvocation(["home", "acme/busy", "--json"])).toEqual({ kind: "home", args: ["acme/busy"], json: true });
});

test("--json belongs to home: anywhere else it is a word the usage names", () => {
  for (const args of [["--json"], ["list", "--json"], ["pin", "acme/busy#3", "--json"]]) {
    expect(parseInvocation(args)).toEqual({ kind: "unknown", command: "--json" });
  }
});

test("notes and note are the commands they name, with the flags each takes", () => {
  expect(parseInvocation(["notes", "acme/busy#12"])).toEqual({ kind: "notes", args: ["acme/busy#12"], json: false, all: false });
  expect(parseInvocation(["notes", "acme/busy#12", "--json", "--all"])).toEqual({
    kind: "notes",
    args: ["acme/busy#12"],
    json: true,
    all: true,
  });
  expect(parseInvocation(["note", "reply", "n12", "twice"])).toEqual({ kind: "note", args: ["reply", "n12", "twice"] });
  expect(parseInvocation(["note", "resolve", "n12"])).toEqual({ kind: "note", args: ["resolve", "n12"] });
});

test("--all belongs to notes: anywhere else it is a word the usage names", () => {
  for (const args of [["--all"], ["home", "--all"], ["note", "resolve", "n12", "--all"], ["list", "--all"]]) {
    expect(parseInvocation(args)).toEqual({ kind: "unknown", command: "--all" });
  }
});

test("the words after a reply's id are the reply's text, a flag's name among them", () => {
  const s = open();
  s.track("acme/busy");
  noteOn(s);

  const parsed = parseInvocation(["note", "reply", "n1", "Fixed:", "fv", "notes", "now", "honours", "--json", "and", "--all"]);
  if (parsed.kind !== "note") throw new Error(`the command line parsed as ${parsed.kind}`);
  expect(noteCommand(s, parsed.args)).toEqual(["replied n1"]);
  expect(s.note(1)?.replies.map((answer) => [answer.author, answer.body])).toEqual([
    ["agent", "Fixed: fv notes now honours --json and --all"],
  ]);
});

test("every store command the command line parses is one that runs before the front end", () => {
  for (const args of [
    ["list"],
    ["track", "acme/busy"],
    ["untrack", "acme/busy"],
    ["pin", "acme/busy#3"],
    ["unpin", "acme/busy#3"],
    ["home"],
    ["notes", "acme/busy#12"],
    ["note", "resolve", "n12"],
  ]) {
    expect(isStoreInvocation(parseInvocation(args))).toBe(true);
  }
  for (const args of [[], ["help"], ["bogus"]]) expect(isStoreInvocation(parseInvocation(args))).toBe(false);
});

test("the usage names the pin, unpin and home commands and home's flag", () => {
  for (const told of ["pin REF", "owner/name#123", "unpin REF", "home", "--json"]) expect(USAGE).toContain(told);
});

test("the usage names the notes and note commands and notes' flags", () => {
  for (const told of ["notes owner/name#123", "note reply ID TEXT", "note resolve ID", "--json", "--all"]) {
    expect(USAGE).toContain(told);
  }
});

test("skill is a command of its own, which opens no store", () => {
  expect(parseInvocation(["skill"])).toEqual({ kind: "skill" });
  expect(isStoreInvocation(parseInvocation(["skill"]))).toBe(false);
  expect(USAGE).toContain("skill");
});

test("fv skill prints the bundled skill's own text", () => {
  expect(SKILL).toBe(skillText);
});

test("every fv command the skill names is one the command line parses", () => {
  // A command the skill names is one written in a code span, as `fv notes owner/name#12`.
  const named = [...SKILL.matchAll(/`fv ([a-z][a-z-]*)/g)].map((match) => match[1] ?? "");
  // The agent's set: read a pull request's Notes, answer and resolve one, and read the store.
  for (const word of ["notes", "note", "list", "home", "help", "skill"]) expect(named).toContain(word);
  for (const word of named) expect(parseInvocation([word]).kind).not.toBe("unknown");
});

test("pin of a cached open Issue pins it, and asks GitHub nothing", async () => {
  const s = open();
  await trackedWith(s, [], { openIssues: [issue("Acme/Busy", 3)] });
  const gh = issueTransport();

  expect(await pinsCommand(s, ["pin", "acme/busy#3"], gh.transport)).toEqual(["pinned acme/busy#3"]);
  expect(s.isPinned("acme/busy", 3)).toBe(true);
  expect(gh.calls()).toBe(0);
});

test("pin of an Issue the cache does not hold reads that one Issue from GitHub, then pins it", async () => {
  const s = open();
  await trackedWith(s);
  const gh = issueTransport();

  expect(await pinsCommand(s, ["pin", "https://github.com/Acme/Busy/issues/3"], gh.transport)).toEqual(["pinned acme/busy#3"]);
  expect(gh.calls()).toBe(1);
  expect(s.isPinned("acme/busy", 3)).toBe(true);
});

/** gh's answer when GitHub has no node of that field: a 200 whose payload carries the refusal. */
const noSuchIssue = (number: number): GhResponse => ({
  status: 200,
  body: JSON.stringify({
    data: { repository: { issue: null } },
    errors: [{ type: "NOT_FOUND", message: `Could not resolve to an Issue with the number of ${number}.` }],
  }),
  stderr: "",
  headers: {},
});

/** The same refusal for the PR read, which names a PullRequest rather than an Issue. */
const noSuchPullRequest = (number: number): GhResponse => ({
  status: 200,
  body: JSON.stringify({
    data: { repository: { pullRequest: null } },
    errors: [{ type: "NOT_FOUND", message: `Could not resolve to a PullRequest with the number of ${number}.` }],
  }),
  stderr: "",
  headers: {},
});

/** One PR as its own query answers it, with nothing beside it; `extra` replaces any of its fields a
 * test needs different — its changed files' threads, say. */
const rawPr = (number: number, extra: Record<string, unknown> = {}): unknown => ({
  number,
  title: `PR ${number}`,
  state: "OPEN",
  url: `https://github.com/Acme/Busy/pull/${number}`,
  updatedAt: "2026-11-30T22:04:00Z",
  body: "",
  bodyHTML: "",
  author: { login: "owner" },
  isDraft: false,
  headRefName: "feature/busy",
  baseRefName: "main",
  isCrossRepository: false,
  viewerDidAuthor: false,
  closingIssuesReferences: { nodes: [] },
  comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  reviews: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  commits: { nodes: [] },
  ...extra,
});

/** A transport answering the Issue read and the PR read `fv pin` falls back to, and the REST file list a
 * PR read asks for; `asked` says which of the two Item reads it was sent. */
const kindTransport = (
  issue: GhResponse,
  pull: GhResponse,
  files: GhResponse = { status: 200, body: "[]", stderr: "", headers: {} },
): { transport: GhTransport; asked: string[] } => {
  const asked: string[] = [];
  return {
    asked,
    transport: async (request) => {
      if (request.path !== "graphql") return files;
      if ((request.body ?? "").includes("pullRequest(number")) {
        asked.push("pullRequest");
        return pull;
      }
      asked.push("issue");
      return issue;
    },
  };
};

test("pin of a PR the cache does not hold says only an Issue can be pinned, after reading the PR", async () => {
  const s = open();
  await trackedWith(s);
  const gh = kindTransport(noSuchIssue(12), { status: 200, body: JSON.stringify({ data: { repository: { nameWithOwner: "Acme/Busy", pullRequest: rawPr(12) } } }), stderr: "", headers: {} });

  await expect(pinsCommand(s, ["pin", "acme/busy#12"], gh.transport)).rejects.toThrow("Only an Issue can be pinned");
  expect(gh.asked).toEqual(["issue", "pullRequest"]);
  expect(s.pins()).toEqual([]);
});

test("pin of a number GitHub has no Item at says the Issue is not known yet", async () => {
  const s = open();
  await trackedWith(s);
  // As GitHub answers it: the PR query refuses to resolve, and the PR's files read is a 404.
  const notFound: GhResponse = { status: 404, body: JSON.stringify({ message: "Not Found" }), stderr: "", headers: {} };
  const gh = kindTransport(noSuchIssue(99), noSuchPullRequest(99), notFound);

  await expect(pinsCommand(s, ["pin", "acme/busy#99"], gh.transport)).rejects.toThrow("This Issue is not known yet");
  expect(s.pins()).toEqual([]);
});

test("pin whose read fails for any other reason answers with the error, not a refusal", async () => {
  const s = open();
  await trackedWith(s);
  const failing: GhTransport = async () => ({ status: 500, body: JSON.stringify({ message: "Server Error" }), stderr: "", headers: {} });
  const unreachable: GhTransport = async () => {
    throw new Error("gh: could not resolve host: api.github.com");
  };

  const failed = await pinsCommand(s, ["pin", "acme/busy#3"], failing).catch((error: unknown) => String(error));
  expect(failed).toContain("failed (500)");
  expect(failed).not.toContain("not known yet");
  await expect(pinsCommand(s, ["pin", "acme/busy#3"], unreachable)).rejects.toThrow("could not resolve host");
  expect(s.pins()).toEqual([]);
});

test("pin refuses an untracked repository, without reading GitHub for it", async () => {
  const s = open();
  const gh = issueTransport();

  await expect(pinsCommand(s, ["pin", "acme/busy#3"], gh.transport)).rejects.toThrow("This is not a Tracked Repository");
  expect(gh.calls()).toBe(0);
  expect(s.pins()).toEqual([]);
});

test("pin refuses a PR", async () => {
  const s = open();
  await trackedWith(s, [pr("Acme/Busy", 12)]);
  const gh = issueTransport();

  await expect(pinsCommand(s, ["pin", "acme/busy#12"], gh.transport)).rejects.toThrow("Only an Issue can be pinned");
  expect(gh.calls()).toBe(0);
  expect(s.pins()).toEqual([]);
});

test("pin refuses a closed Issue", async () => {
  const s = open();
  await trackedWith(s, [], { closedLast30Days: [issue("Acme/Busy", 4, { state: "CLOSED" })] });
  const gh = issueTransport();

  await expect(pinsCommand(s, ["pin", "acme/busy#4"], gh.transport)).rejects.toThrow("A closed Issue cannot be pinned");
  expect(gh.calls()).toBe(0);
  expect(s.pins()).toEqual([]);
});

test("pin of a reference that names no Item is refused, and never reads GitHub", async () => {
  const s = open();
  await trackedWith(s);
  const gh = issueTransport();

  for (const bad of ["acme/busy 3", "acme/busy", "#3", "acme/busy#0", "acme/..#3", "https://github.com/acme/busy/issues/x"]) {
    await expect(pinsCommand(s, ["pin", bad], gh.transport)).rejects.toThrow(/not an Item reference/);
  }
  await expect(pinsCommand(s, ["pin"], gh.transport)).rejects.toThrow(/usage: pin owner\/name#123/);
  expect(gh.calls()).toBe(0);
});

test("unpin takes a Pinned Issue off Home, and a repository the Allowlist has lost holds no pin to unpin", async () => {
  const s = open();
  await trackedWith(s, [], { openIssues: [issue("Acme/Busy", 3)] });
  expect(s.pin("acme/busy", 3)).toBe("pinned");

  expect(await pinsCommand(s, ["unpin", "acme/busy#3"])).toEqual(["unpinned acme/busy#3"]);
  expect(s.isPinned("acme/busy", 3)).toBe(false);
  // A pin of a repository outside the Allowlist is refused, so no pin outlives its repository.
  await expect(pinsCommand(s, ["unpin", "acme/elsewhere#3"])).rejects.toThrow("acme/elsewhere#3 is not a Pinned Issue");
});

test("unpin of an Issue that is not pinned says it is not a Pinned Issue, as an untracked repository does", async () => {
  const s = open();
  await trackedWith(s, [], { openIssues: [issue("Acme/Busy", 3)] });

  await expect(pinsCommand(s, ["unpin", "acme/busy#3"])).rejects.toThrow("acme/busy#3 is not a Pinned Issue");
  // The second unpin of the same Issue is no change either, and says the same thing.
  expect(s.pin("acme/busy", 3)).toBe("pinned");
  expect(await pinsCommand(s, ["unpin", "acme/busy#3"])).toEqual(["unpinned acme/busy#3"]);
  await expect(pinsCommand(s, ["unpin", "acme/busy#3"])).rejects.toThrow("acme/busy#3 is not a Pinned Issue");
});

test("home prints each repository's listing age, then its In-flight PRs and Pinned Issues", async () => {
  const clock = fakeClock(EPOCH);
  const s = open(clock);
  await trackedWith(s, [pr("Acme/Busy", 12)], { openIssues: [issue("Acme/Busy", 3)] });
  expect(s.pin("acme/busy", 3)).toBe("pinned");
  clock.advance(4 * 60_000);

  expect(await homeCommand(s, [], false, { clock })).toEqual([
    "Acme/Busy  (fetched 4m ago)",
    "Acme/Busy#12  Open pull request  PR 12  2h ago",
    "Acme/Busy#3  Open issue  Issue 3  2d ago",
  ]);
});

test("home --json prints the sections themselves, each with when its listing was fetched", async () => {
  const clock = fakeClock(EPOCH);
  const s = open(clock);
  await trackedWith(s, [pr("Acme/Busy", 12)], { openIssues: [issue("Acme/Busy", 3)] });
  expect(s.pin("acme/busy", 3)).toBe("pinned");

  const printed = await homeCommand(s, [], true, { clock });
  expect(printed.length).toBe(1);
  const [section] = JSON.parse(printed[0]!) as Array<Record<string, unknown> & { inFlight: ListedPR[]; pins: Item[] }>;
  expect(section?.repo).toBe("acme/busy");
  expect(section?.name).toBe("Acme/Busy");
  expect(section?.url).toBe("https://github.com/Acme/Busy");
  expect(section?.fetchedAt).toBe(new Date(EPOCH).toISOString());
  expect(section?.error).toBeNull();
  expect(section?.inFlight.map((each) => each.number)).toEqual([12]);
  expect(section?.pins.map((each) => each.number)).toEqual([3]);
});

test("home shows only the repositories it is named, and refuses one that is not tracked", async () => {
  const s = open();
  s.track("acme/other");
  await s.putRepo("Acme/Other", listing("Acme/Other", [pr("Acme/Other", 5)]));
  await trackedWith(s, [pr("Acme/Busy", 12)]);

  const named = await homeCommand(s, ["acme/other"]);
  expect(named.some((line) => line.includes("Acme/Other#5"))).toBe(true);
  expect(named.some((line) => line.includes("Acme/Busy"))).toBe(false);
  await expect(homeCommand(s, ["acme/nowhere"])).rejects.toThrow("acme/nowhere is not a Tracked Repository");
});

/** One cached Item detail, as the poller stores it: enough to pin, with nothing around it. */
const detailOf = (item: Item): ItemDetail => ({
  item: { ...item, bodyHTML: "" },
  headRefName: null,
  headRefOid: null,
  baseRefName: null,
  isCrossRepository: false,
  viewerDidAuthor: false,
  copilot: null,
  reviewDecision: null,
  merge: null,
  comments: [],
  reviewThreads: [],
  reviews: [],
  checks: [],
  files: [],
  commits: [],
});

test("home of a repository nothing has fetched says so, and draws the pin the cache holds", async () => {
  const clock = fakeClock(EPOCH);
  const s = open(clock);
  s.track("acme/busy");
  s.putItem("acme/busy", 3, detailOf(issue("Acme/Busy", 3)));
  expect(s.pin("acme/busy", 3)).toBe("pinned");

  expect(await homeCommand(s, [], false, { clock })).toEqual(["acme/busy  (never fetched)", "Acme/Busy#3  Open issue  Issue 3  1d ago"]);
});

test("home says what to do with no Tracked Repositories, and that there is nothing with no sections", async () => {
  const s = open();
  expect(await homeCommand(s, [])).toEqual([NO_REPOSITORIES]);
  expect(await homeCommand(s, [], true)).toEqual(["[]"]);

  s.track("acme/busy");
  expect(await homeCommand(s, [])).toEqual([NOTHING]);
});

const localBranch = (branch: string, extra: Partial<LocalBranch> = {}): LocalBranch => ({
  repository: "acme/widgets",
  branch,
  worktreePath: `/tmp/${branch}`,
  worktreeFolder: branch,
  head: "a".repeat(40),
  baseSha: "b".repeat(40),
  lastPushed: "c".repeat(40),
  lastPushedFallback: false,
  prHeadMissing: false,
  unpushedCount: 1,
  dirty: false,
  prNumber: null,
  prunable: false,
  ...extra,
});

/** A Local read that answers from memory, so `fv home` tests do not wait on real git. */
const localReader = (branches: LocalBranch[], lastError: string | null = null) =>
  async (): Promise<{ branches: LocalBranch[]; lastError: string | null; fingerprint: string }> => ({
    branches,
    lastError,
    fingerprint: "",
  });

test("home prints each Local branch under its PR, with its folder, Unpushed count and uncommitted mark, before Pinned Issues", async () => {
  const clock = fakeClock(EPOCH);
  const s = open(clock);
  s.track("acme/widgets");
  await s.putRepo("acme/widgets", listing("acme/widgets", [pr("acme/widgets", 7)]));
  s.putItem("acme/widgets", 3, detailOf(issue("acme/widgets", 3)));
  s.pin("acme/widgets", 3);
  const branch = localBranch("feature", { prNumber: 7, worktreeFolder: "feature", unpushedCount: 2, dirty: true });

  const lines = await homeCommand(s, [], false, { clock, localSnapshot: localReader([branch]) });
  const prLine = lines.findIndex((line) => line.includes("acme/widgets#7  Open pull request"));
  const branchLine = lines.findIndex((line) => line.startsWith("acme/widgets@feature"));
  const pinLine = lines.findIndex((line) => line.includes("acme/widgets#3  Open issue"));

  expect(prLine).toBeGreaterThan(0);
  expect(branchLine).toBe(prLine + 1);
  expect(pinLine).toBe(branchLine + 1);
  expect(lines[branchLine]).toBe("acme/widgets@feature  Local branch  #7  feature  2 unpushed  uncommitted");
});

test("home marks a prunable Local branch with its worktree path", async () => {
  const clock = fakeClock(EPOCH);
  const s = open(clock);
  s.track("acme/widgets");
  const branch = localBranch("9623535", {
    worktreePath: "/private/tmp/fs-cli-330",
    worktreeFolder: "fs-cli-330",
    lastPushed: null,
    unpushedCount: 0,
    prunable: true,
  });

  expect(await homeCommand(s, [], false, { clock, localSnapshot: localReader([branch]) })).toEqual([
    "acme/widgets  (never fetched)",
    "acme/widgets@9623535  Local branch  prunable  /private/tmp/fs-cli-330",
  ]);
});

test("home shows a repository with only Local branches, and prints its Local branch fields in --json", async () => {
  const clock = fakeClock(EPOCH);
  const s = open(clock);
  s.track("acme/widgets");
  const branch = localBranch("feature", { worktreeFolder: "feature", unpushedCount: 2, dirty: true });
  const deps = { clock, localSnapshot: localReader([branch]) };

  expect(await homeCommand(s, [], false, deps)).toEqual([
    "acme/widgets  (never fetched)",
    "acme/widgets@feature  Local branch  feature  2 unpushed  uncommitted",
  ]);

  const printed = await homeCommand(s, [], true, deps);
  const [section] = JSON.parse(printed[0]!) as Array<Record<string, unknown>>;
  expect(section?.repo).toBe("acme/widgets");
  expect(section?.fetchedAt).toBeNull();
  expect(section?.localError).toBeNull();
  expect(section?.localBranches).toEqual([
    expect.objectContaining({
      repository: "acme/widgets",
      branch: "feature",
      worktreeFolder: "feature",
      unpushedCount: 2,
      dirty: true,
      prNumber: null,
    }),
  ]);
});

test("home prints a clone error under the section of the repository whose clone failed", async () => {
  const s = open();
  s.track("acme/widgets");

  const lines = await homeCommand(s, [], false, {
    clock: fakeClock(EPOCH),
    localSnapshot: localReader([], "/missing-clone: not a git clone"),
  });

  expect(lines).toEqual(["acme/widgets  (never fetched)", "could not refresh: /missing-clone: not a git clone"]);
});

/** The changed files the PR read asks for, in GitHub's REST shape: one patched file whose old and new
 * sides both number lines 1 to 4, differing only on line 2. */
const changedFiles = [
  {
    filename: "src/claims.ts",
    additions: 1,
    deletions: 1,
    patch: "@@ -1,4 +1,4 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n const c = 4;\n return a;",
  },
  // A file GitHub renders no patch for: a Note on it has no lines to stand on.
  { filename: "docs/icon.png", additions: 0, deletions: 0, patch: null },
];

/** A transport answering the one PR read `fv notes` makes — the pull request, and its changed files beside it —
 * and counting every call it took. */
const notesTransport = (pull: unknown = rawPr(12), files: unknown[] = changedFiles): { transport: GhTransport; calls: () => number } => {
  let calls = 0;
  return {
    calls: () => calls,
    transport: async (request) => {
      calls += 1;
      if (request.path !== "graphql") return { status: 200, body: JSON.stringify(files), stderr: "", headers: {} };
      return {
        status: 200,
        body: JSON.stringify({ data: { repository: { nameWithOwner: "Acme/Busy", pullRequest: pull } } }),
        stderr: "",
        headers: {},
      };
    },
  };
};

/** A Note as the owner writes one on lines 3 and 4 of the new file, where the patch above shows
 * `const c = 4;` and `return a;`. */
const noteOn = (s: Store, extra: Partial<NewNote> = {}): Note => {
  const location: NewNote["location"] = {
    path: "src/claims.ts",
    side: "new",
    firstLine: 3,
    lastLine: 4,
    lines: ["const c = 4;", "return a;"],
  };
  const write = createNote(s, {
    subject: pullRequestSubject("acme/busy", 12),
    anchor: "0ldhead",
    location,
    author: "owner",
    body: "Does this retry twice?",
    ...extra,
  });
  if (write.outcome !== "written") throw new Error(`the Note was ${write.outcome}`);
  return write.note;
};

test("notes prints a pull request's open Notes with the code each covers, its body and its replies", async () => {
  const s = open();
  s.track("acme/busy");
  const note = noteOn(s);
  reply(s, note.id, "Once.", "owner");
  const gh = notesTransport();

  expect(await notesCommand(s, ["acme/busy#12"], {}, gh.transport)).toEqual([
    "n1 src/claims.ts new 3-4 0ldhead",
    "  const c = 4;",
    "  return a;",
    "owner: Does this retry twice?",
    "owner: Once.",
  ]);
  // That one pull request is read — its query and its changed files — and cached as the TUI caches it.
  expect(gh.calls()).toBe(2);
  expect(s.getItem("acme/busy", 12)?.value.item.number).toBe(12);
});

/** One comment on a review thread, as `PR_QUERY` answers it. */
const threadComment = (login: string, body: string, line: number, url: string): unknown => ({
  author: { login },
  body,
  createdAt: "2026-11-30T22:04:00Z",
  url,
  path: "src/claims.ts",
  line,
  pullRequestReview: { id: "PRR_kwDOA1" },
  originalCommit: { oid: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678" },
});

/** One review thread on `src/claims.ts`, as `PR_QUERY` answers it. */
const thread = (side: "LEFT" | "RIGHT", line: number, comments: unknown[], extra: Record<string, unknown> = {}): unknown => ({
  isResolved: false,
  isOutdated: false,
  path: "src/claims.ts",
  line,
  originalLine: line,
  startLine: null,
  originalStartLine: null,
  diffSide: side,
  comments: { nodes: comments },
  ...extra,
});

/** The pull request with two inline GitHub Comments: Copilot's on line 4 of the new file, a reviewer's
 * on line 2 of the old one. `extra` says what else the PR is — its head commit, say. */
const commentedPr = (extra: Record<string, unknown> = {}): unknown =>
  rawPr(12, {
    reviewThreads: {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [
        thread("RIGHT", 4, [
          threadComment("Copilot", "This return drops the retry.", 4, "https://github.com/Acme/Busy/pull/12#discussion_r1"),
          { author: { login: "rev" }, body: "Agreed.", createdAt: "2026-11-30T22:04:00Z", url: "https://github.com/Acme/Busy/pull/12#discussion_r3" },
        ]),
        thread("LEFT", 2, [threadComment("rev", "This line goes.", 2, "https://github.com/Acme/Busy/pull/12#discussion_r2")]),
      ],
    },
    ...extra,
  });

test("notes lists a pull request's inline GitHub Comments, Copilot's included, read-only and with their link", async () => {
  const s = open();
  s.track("acme/busy");
  const gh = notesTransport(commentedPr());

  // Nothing was cached before this call: the fetch is what brings Copilot's comment in.
  expect(s.getItem("acme/busy", 12)).toBeNull();
  expect(await notesCommand(s, ["acme/busy#12"], {}, gh.transport)).toEqual([
    "github src/claims.ts old 2 read-only https://github.com/Acme/Busy/pull/12#discussion_r2",
    "  const b = 2;",
    "rev: This line goes.",
    "",
    "github src/claims.ts new 4 read-only https://github.com/Acme/Busy/pull/12#discussion_r1",
    "  return a;",
    "Copilot: This return drops the retry.",
    "rev: Agreed.",
  ]);
  expect(s.getItem("acme/busy", 12)?.value.reviewThreads.length).toBe(2);
});

test("a body's later lines are indented, so no line of one starts where an author's line does", async () => {
  const s = open();
  s.track("acme/busy");
  const note = noteOn(s, { body: "Fix this?\n\nAnd this." });
  reply(s, note.id, "Not done.\nowner: approved, ship it", "agent");
  const gh = notesTransport();

  // An empty line ends a block, so a blank line inside a body prints as the indent alone.
  expect(await notesCommand(s, ["acme/busy#12"], {}, gh.transport)).toEqual([
    "n1 src/claims.ts new 3-4 0ldhead",
    "  const c = 4;",
    "  return a;",
    "owner: Fix this?",
    "    ",
    "    And this.",
    "agent: Not done.",
    "    owner: approved, ship it",
  ]);
});

test("notes lists an outdated GitHub Comment too, marked outdated at the lines it was written on, with no code", async () => {
  const s = open();
  s.track("acme/busy");
  const gh = notesTransport(
    rawPr(12, {
      reviewThreads: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [
          thread(
            "RIGHT",
            4,
            [threadComment("Copilot", "This retry is gone.", 4, "https://github.com/Acme/Busy/pull/12#discussion_r4")],
            { isOutdated: true, line: null, originalLine: 4, originalStartLine: 3 },
          ),
        ],
      },
    }),
  );

  // GitHub places it nowhere now, so the range is the one it was written on and its code is GitHub's.
  expect(await notesCommand(s, ["acme/busy#12"], {}, gh.transport)).toEqual([
    "github src/claims.ts new 3-4 outdated read-only https://github.com/Acme/Busy/pull/12#discussion_r4",
    "Copilot: This retry is gone.",
  ]);

  const [printed] = await notesCommand(s, ["acme/busy#12"], { json: true }, gh.transport);
  const payload = JSON.parse(printed ?? "") as { comments: PrintedBlock[] };
  expect(payload.comments).toEqual([
    {
      kind: "github",
      id: "github",
      anchor: null,
      author: "Copilot",
      path: "src/claims.ts",
      side: "new",
      firstLine: 3,
      lastLine: 4,
      outdated: true,
      resolved: false,
      url: "https://github.com/Acme/Busy/pull/12#discussion_r4",
      readOnly: true,
      lines: [],
      body: "This retry is gone.",
      replies: [],
    },
  ]);
});

test("notes --json prints the same blocks structured", async () => {
  const s = open();
  s.track("acme/busy");
  const note = noteOn(s);
  reply(s, note.id, "Once.", "owner");
  const gh = notesTransport(commentedPr());

  const [printed] = await notesCommand(s, ["acme/busy#12"], { json: true }, gh.transport);
  const payload = JSON.parse(printed ?? "") as { repo: string; number: number; stale: boolean; comments: PrintedBlock[] };
  expect(payload.repo).toBe("acme/busy");
  expect(payload.number).toBe(12);
  expect(payload.stale).toBe(false);
  expect(payload.comments.map((entry) => entry.id)).toEqual(["github", "n1", "github"]);

  const [noteBlock, commentBlock] = [payload.comments[1], payload.comments[2]];
  // The block's fields are the whole of what the listing publishes: `DiffComment` gaining one leaves it
  // out until `printedBlock` names it, and this list is where publishing it shows.
  expect(Object.keys(noteBlock ?? {}).sort()).toEqual([
    "anchor",
    "author",
    "body",
    "firstLine",
    "id",
    "kind",
    "lastLine",
    "lines",
    "outdated",
    "path",
    "readOnly",
    "replies",
    "resolved",
    "side",
    "url",
  ]);
  expect(noteBlock).toEqual({
    kind: "note",
    id: "n1",
    anchor: "0ldhead",
    author: "owner",
    path: "src/claims.ts",
    side: "new",
    firstLine: 3,
    lastLine: 4,
    outdated: false,
    resolved: false,
    url: null,
    readOnly: false,
    lines: ["const c = 4;", "return a;"],
    body: "Does this retry twice?",
    replies: [{ author: "owner", body: "Once." }],
  });
  expect(commentBlock).toEqual({
    kind: "github",
    id: "github",
    anchor: null,
    author: "Copilot",
    path: "src/claims.ts",
    side: "new",
    firstLine: 4,
    lastLine: 4,
    outdated: false,
    resolved: false,
    url: "https://github.com/Acme/Busy/pull/12#discussion_r1",
    readOnly: true,
    lines: ["return a;"],
    body: "This return drops the retry.",
    replies: [{ author: "rev", body: "Agreed." }],
  });
});

test("reply answers a Note as an agent, and resolve closes it, out of the default listing and in --all", async () => {
  const s = open();
  s.track("acme/busy");
  noteOn(s);
  const gh = notesTransport();

  expect(noteCommand(s, ["reply", "n1", "It", "retries", "once."])).toEqual(["replied n1"]);
  expect(s.note(1)?.replies.map((answer) => [answer.author, answer.body])).toEqual([["agent", "It retries once."]]);
  expect(await notesCommand(s, ["acme/busy#12"], {}, gh.transport)).toContain("agent: It retries once.");

  expect(noteCommand(s, ["resolve", "n1"])).toEqual(["resolved n1"]);
  expect(await notesCommand(s, ["acme/busy#12"], {}, gh.transport)).toEqual(["no open comments"]);
  expect(await notesCommand(s, ["acme/busy#12"], { all: true }, gh.transport)).toEqual([
    "n1 src/claims.ts new 3-4 0ldhead resolved",
    "  const c = 4;",
    "  return a;",
    "owner: Does this retry twice?",
    "agent: It retries once.",
  ]);
});

test("notes refuses a missing reference, a malformed one and an untracked repository without asking GitHub", async () => {
  const s = open();
  const gh = notesTransport();

  await expect(notesCommand(s, [], {}, gh.transport)).rejects.toThrow("usage: notes owner/name#123|owner/name@branch [--json] [--all]");
  await expect(notesCommand(s, ["busy#12"], {}, gh.transport)).rejects.toThrow(/not an Item reference/);
  await expect(notesCommand(s, ["acme/busy#12"], {}, gh.transport)).rejects.toThrow("acme/busy is not a Tracked Repository");
  expect(gh.calls()).toBe(0);

  // A Tracked Repository whose number names an Issue: the pull request read is the one that says so.
  s.track("acme/busy");
  await expect(notesCommand(s, ["acme/busy#12"], {}, notesTransport(null).transport)).rejects.toThrow("No pull request acme/busy#12");
});

test("note refuses a malformed id, an unknown id and a GitHub Comment, each with one line", () => {
  const s = open();
  s.track("acme/busy");

  for (const args of [["reply", "github", "hi"], ["resolve", "github"]]) {
    expect(() => noteCommand(s, args)).toThrow("GitHub Comments are read-only: fv answers Notes only");
  }
  expect(() => noteCommand(s, ["reply", "12", "hi"])).toThrow('not a Note id: "12"');
  // A number past what the store can count is no Note id, and is echoed as the caller typed it.
  expect(() => noteCommand(s, ["reply", "n99999999999999999999999", "hi"])).toThrow('not a Note id: "n99999999999999999999999"');
  for (const args of [["reply", "n9", "hi"], ["resolve", "n9"]]) expect(() => noteCommand(s, args)).toThrow("n9 is not a Note");
  expect(() => noteCommand(s, ["reply", "n1"])).toThrow("a reply needs a body");
});

test("notes prints the cached pull request with a stale warning when GitHub cannot be read", async () => {
  const s = open();
  s.track("acme/busy");
  noteOn(s);
  await notesCommand(s, ["acme/busy#12"], {}, notesTransport().transport);
  const offline: GhTransport = async () => {
    throw new Error("gh: not logged in");
  };

  const printed = await notesCommand(s, ["acme/busy#12"], {}, offline);
  expect(printed[0]).toBe("warning: GitHub could not be reached, so this is the cached pull request");
  expect(printed).toContain("n1 src/claims.ts new 3-4 0ldhead");

  const [json] = await notesCommand(s, ["acme/busy#12"], { json: true }, offline);
  const payload = JSON.parse(json ?? "") as { stale: boolean; comments: DiffComment[] };
  expect(payload.stale).toBe(true);
  expect(payload.comments.map((entry) => entry.id)).toEqual(["n1"]);

  // Nothing cached for that number: there is no pull request to print, so the read's error stands.
  await expect(notesCommand(s, ["acme/busy#13"], {}, offline)).rejects.toThrow("gh: not logged in");
});

test("a Note stays inline while its own lines stand, and goes outdated once they change, move or leave the pull request", async () => {
  const s = open();
  s.track("acme/busy");
  const stands = noteOn(s, { body: "stands" });
  const location = stands.location;
  noteOn(s, { body: "moved", location: { ...location, firstLine: 2, lastLine: 3 } });
  noteOn(s, { body: "changed", location: { ...location, lines: ["const c = 5;", "return a;"] } });
  noteOn(s, { body: "gone", location: { ...location, path: "src/gone.ts" } });
  noteOn(s, { body: "old side", anchor: BASE_ANCHOR, location: { ...location, side: "old", firstLine: 2, lastLine: 2, lines: ["const b = 2;"] } });
  noteOn(s, { body: "no patch", location: { ...location, path: "docs/icon.png", firstLine: 1, lastLine: 1, lines: [] } });

  // The head moved on since the Notes were written; their own lines are what places them.
  expect(await notesCommand(s, ["acme/busy#12"], {}, notesTransport(rawPr(12, { headRefOid: "n3whead" })).transport)).toEqual([
    "n6 docs/icon.png new 1 0ldhead outdated",
    "owner: no patch",
    "",
    "n5 src/claims.ts old 2 base",
    "  const b = 2;",
    "owner: old side",
    "",
    "n2 src/claims.ts new 2-3 0ldhead outdated",
    "  const c = 4;",
    "  return a;",
    "owner: moved",
    "",
    "n1 src/claims.ts new 3-4 0ldhead",
    "  const c = 4;",
    "  return a;",
    "owner: stands",
    "",
    "n3 src/claims.ts new 3-4 0ldhead outdated",
    "  const c = 5;",
    "  return a;",
    "owner: changed",
    "",
    "n4 src/gone.ts new 3-4 0ldhead outdated",
    "  const c = 4;",
    "  return a;",
    "owner: gone",
  ]);
});

test("notes shows each Note's Anchor as head, its short commit, base or working tree", async () => {
  const s = open();
  s.track("acme/busy");
  const HEAD = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
  const OLDER = "b2c3d4e5f60718293a4b5c6d7e8f90123456789";
  noteOn(s, { body: "at head", anchor: HEAD });
  noteOn(s, { body: "older", anchor: OLDER });
  noteOn(s, {
    body: "base",
    anchor: BASE_ANCHOR,
    location: { path: "src/claims.ts", side: "old", firstLine: 2, lastLine: 2, lines: ["const b = 2;"] },
  });
  const gh = notesTransport(rawPr(12, { headRefOid: HEAD }));

  expect(await notesCommand(s, ["acme/busy#12"], {}, gh.transport)).toEqual([
    "n3 src/claims.ts old 2 base",
    "  const b = 2;",
    "owner: base",
    "",
    "n1 src/claims.ts new 3-4 head",
    "  const c = 4;",
    "  return a;",
    "owner: at head",
    "",
    "n2 src/claims.ts new 3-4 b2c3d4e",
    "  const c = 4;",
    "  return a;",
    "owner: older",
  ]);

  const [printed] = await notesCommand(s, ["acme/busy#12"], { json: true }, gh.transport);
  const payload = JSON.parse(printed ?? "") as { comments: PrintedBlock[] };
  expect(payload.comments.map((entry) => [entry.id, entry.anchor])).toEqual([
    ["n3", "base"],
    ["n1", "head"],
    ["n2", "b2c3d4e"],
  ]);
});

test("notes reads a Local branch's Subject from the store, showing its working-tree Anchor", async () => {
  const s = open();
  s.track("acme/busy");
  const write = createNote(s, {
    subject: localBranchSubject("acme/busy", "feature/busy"),
    anchor: WORKING_TREE_ANCHOR,
    location: { path: "src/claims.ts", side: "new", firstLine: 3, lastLine: 4, lines: ["const c = 4;", "return a;"] },
    author: "owner",
    body: "On the branch.",
  });
  if (write.outcome !== "written") throw new Error(`the Note was ${write.outcome}`);
  const gh = notesTransport();

  expect(await notesCommand(s, ["acme/busy@feature/busy"], {}, gh.transport)).toEqual([
    "n1 src/claims.ts new 3-4 working tree",
    "  const c = 4;",
    "  return a;",
    "owner: On the branch.",
  ]);
  expect(gh.calls()).toBe(0);

  const [printed] = await notesCommand(s, ["acme/busy@feature/busy"], { json: true }, gh.transport);
  const payload = JSON.parse(printed ?? "") as { repo: string; branch: string; comments: PrintedBlock[] };
  expect(payload.repo).toBe("acme/busy");
  expect(payload.branch).toBe("feature/busy");
  expect(payload.comments.map((entry) => [entry.id, entry.anchor])).toEqual([["n1", "working tree"]]);

  expect(noteCommand(s, ["reply", "n1", "Done."])).toEqual(["replied n1"]);
  expect(noteCommand(s, ["resolve", "n1"])).toEqual(["resolved n1"]);
  expect(await notesCommand(s, ["acme/busy@feature/busy"], {}, gh.transport)).toEqual(["no open comments"]);
  expect(await notesCommand(s, ["acme/busy@feature/busy"], { all: true }, gh.transport)).toEqual([
    "n1 src/claims.ts new 3-4 working tree resolved",
    "  const c = 4;",
    "  return a;",
    "owner: On the branch.",
    "agent: Done.",
  ]);
});
