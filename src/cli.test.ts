import { afterEach, expect, test } from "bun:test";

import { USAGE, allowlistCommand, homeCommand, isStoreInvocation, parseInvocation, pinsCommand } from "./cli.ts";
import type { Clock } from "./clock.ts";
import { EPOCH, fakeClock } from "./fake-clock.ts";
import type { GhResponse, GhRunner, Item, ItemDetail, ListedPR, RepoItems } from "./github/index.ts";
import { NOTHING, NO_REPOSITORIES } from "./home.ts";
import { openStore, type Store } from "./store/index.ts";

let store: Store | undefined;
afterEach(() => {
  store?.close();
  store = undefined;
});

const open = (clock?: Clock): Store => (store = openStore(":memory:", clock));

/** A gh that answers every Track check with `response` and counts how often it was asked. */
const github = (response: Partial<GhResponse> = {}): { runner: GhRunner; calls: () => number } => {
  let calls = 0;
  return {
    calls: () => calls,
    runner: async () => {
      calls += 1;
      return { status: 200, body: JSON.stringify({ full_name: "Acme/Busy" }), stderr: "", headers: {}, ...response };
    },
  };
};

test("track adds a repository to the Allowlist, answers GitHub's spelling of it, and list shows it", async () => {
  const s = open();
  const { runner } = github();

  expect(await allowlistCommand(s, ["track", "acme/busy"], runner)).toEqual(["Acme/Busy"]);
  expect(await allowlistCommand(s, ["list"])).toEqual(["acme/busy"]);
  expect(s.trackedRepositories()).toEqual(["acme/busy"]);
});

test("track of a repository GitHub does not know says so, and leaves the Allowlist alone", async () => {
  const s = open();
  const { runner } = github({ status: 404, body: JSON.stringify({ message: "Not Found" }) });

  await expect(allowlistCommand(s, ["track", "acme/buz"], runner)).rejects.toThrow("acme/buz not found, or you have no access");
  expect(s.trackedRepositories()).toEqual([]);
});

test("track that cannot reach GitHub says so instead of guessing a name", async () => {
  const s = open();
  const { runner } = github({ status: 403, body: JSON.stringify({ message: "API rate limit exceeded" }) });

  await expect(allowlistCommand(s, ["track", "acme/busy"], runner)).rejects.toThrow("Couldn't reach GitHub, try again");
  expect(s.trackedRepositories()).toEqual([]);
});

test("track of a repository already on the Allowlist answers it without asking GitHub again", async () => {
  const s = open();
  s.track("acme/busy");
  const { runner, calls } = github();

  expect(await allowlistCommand(s, ["track", "ACME/Busy"], runner)).toEqual(["acme/busy"]);
  expect(calls()).toBe(0);
});

test("track rejects an invalid name and leaves the Allowlist alone", async () => {
  const s = open();
  const { runner, calls } = github();

  await expect(allowlistCommand(s, ["track", "not-a-repo"], runner)).rejects.toThrow(/not an owner\/name pair/);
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
  const { runner } = github();

  expect(await allowlistCommand(s, ["track", "acme/busy-old"], runner)).toEqual(["Acme/Busy"]);
  await expect(allowlistCommand(s, ["untrack", "acme/busy-old"])).rejects.toThrow("acme/busy-old is not a Tracked Repository");
  expect(await allowlistCommand(s, ["list"])).toEqual(["acme/busy"]);
  expect(await allowlistCommand(s, ["untrack", "acme/busy"])).toEqual(["untracked acme/busy"]);
  expect(await allowlistCommand(s, ["list"])).toEqual([]);
});

test("track without a name is a usage error", async () => {
  const s = open();

  await expect(allowlistCommand(s, ["track"])).rejects.toThrow(/usage/);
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

/** gh answering the one Issue read `fv pin` makes, and counting every call it took. */
const issueRunner = (read: unknown = rawIssue(3)): { runner: GhRunner; calls: () => number } => {
  let calls = 0;
  return {
    calls: () => calls,
    runner: async () => {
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

test("every store command the command line parses is one that runs before the front end", () => {
  for (const args of [["list"], ["track", "acme/busy"], ["untrack", "acme/busy"], ["pin", "acme/busy#3"], ["unpin", "acme/busy#3"], ["home"]]) {
    expect(isStoreInvocation(parseInvocation(args))).toBe(true);
  }
  for (const args of [[], ["help"], ["bogus"]]) expect(isStoreInvocation(parseInvocation(args))).toBe(false);
});

test("the usage names the pin, unpin and home commands and home's flag", () => {
  for (const told of ["pin REF", "owner/name#123", "unpin REF", "home", "--json"]) expect(USAGE).toContain(told);
});

test("pin of a cached open Issue pins it, and asks GitHub nothing", async () => {
  const s = open();
  await trackedWith(s, [], { openIssues: [issue("Acme/Busy", 3)] });
  const gh = issueRunner();

  expect(await pinsCommand(s, ["pin", "acme/busy#3"], gh.runner)).toEqual(["pinned acme/busy#3"]);
  expect(s.isPinned("acme/busy", 3)).toBe(true);
  expect(gh.calls()).toBe(0);
});

test("pin of an Issue the cache does not hold reads that one Issue from GitHub, then pins it", async () => {
  const s = open();
  await trackedWith(s);
  const gh = issueRunner();

  expect(await pinsCommand(s, ["pin", "https://github.com/Acme/Busy/issues/3"], gh.runner)).toEqual(["pinned acme/busy#3"]);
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

/** One PR as its own query answers it, with nothing beside it. */
const rawPr = (number: number): unknown => ({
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
});

/** gh answering the Issue read and the PR read `fv pin` falls back to, and the REST file list a
 * PR read asks for; `asked` says which of the two Item reads it was sent. */
const kindRunner = (
  issue: GhResponse,
  pull: GhResponse,
  files: GhResponse = { status: 200, body: "[]", stderr: "", headers: {} },
): { runner: GhRunner; asked: string[] } => {
  const asked: string[] = [];
  return {
    asked,
    runner: async (args, input) => {
      if (!args.includes("graphql")) return files;
      if ((input ?? "").includes("pullRequest(number")) {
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
  const gh = kindRunner(noSuchIssue(12), { status: 200, body: JSON.stringify({ data: { repository: { nameWithOwner: "Acme/Busy", pullRequest: rawPr(12) } } }), stderr: "", headers: {} });

  await expect(pinsCommand(s, ["pin", "acme/busy#12"], gh.runner)).rejects.toThrow("Only an Issue can be pinned");
  expect(gh.asked).toEqual(["issue", "pullRequest"]);
  expect(s.pins()).toEqual([]);
});

test("pin of a number GitHub has no Item at says the Issue is not known yet", async () => {
  const s = open();
  await trackedWith(s);
  // As GitHub answers it: the PR query refuses to resolve, and the PR's files read is a 404.
  const notFound: GhResponse = { status: 404, body: JSON.stringify({ message: "Not Found" }), stderr: "", headers: {} };
  const gh = kindRunner(noSuchIssue(99), noSuchPullRequest(99), notFound);

  await expect(pinsCommand(s, ["pin", "acme/busy#99"], gh.runner)).rejects.toThrow("This Issue is not known yet");
  expect(s.pins()).toEqual([]);
});

test("pin whose read fails for any other reason answers with the error, not a refusal", async () => {
  const s = open();
  await trackedWith(s);
  const failing: GhRunner = async () => ({ status: 500, body: JSON.stringify({ message: "Server Error" }), stderr: "", headers: {} });
  const unreachable: GhRunner = async () => {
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
  const gh = issueRunner();

  await expect(pinsCommand(s, ["pin", "acme/busy#3"], gh.runner)).rejects.toThrow("This is not a Tracked Repository");
  expect(gh.calls()).toBe(0);
  expect(s.pins()).toEqual([]);
});

test("pin refuses a PR", async () => {
  const s = open();
  await trackedWith(s, [pr("Acme/Busy", 12)]);
  const gh = issueRunner();

  await expect(pinsCommand(s, ["pin", "acme/busy#12"], gh.runner)).rejects.toThrow("Only an Issue can be pinned");
  expect(gh.calls()).toBe(0);
  expect(s.pins()).toEqual([]);
});

test("pin refuses a closed Issue", async () => {
  const s = open();
  await trackedWith(s, [], { closedLast30Days: [issue("Acme/Busy", 4, { state: "CLOSED" })] });
  const gh = issueRunner();

  await expect(pinsCommand(s, ["pin", "acme/busy#4"], gh.runner)).rejects.toThrow("A closed Issue cannot be pinned");
  expect(gh.calls()).toBe(0);
  expect(s.pins()).toEqual([]);
});

test("pin of a reference that names no Item is refused, and never reads GitHub", async () => {
  const s = open();
  await trackedWith(s);
  const gh = issueRunner();

  for (const bad of ["acme/busy 3", "acme/busy", "#3", "acme/busy#0", "acme/..#3", "https://github.com/acme/busy/issues/x"]) {
    await expect(pinsCommand(s, ["pin", bad], gh.runner)).rejects.toThrow(/not an Item reference/);
  }
  await expect(pinsCommand(s, ["pin"], gh.runner)).rejects.toThrow(/usage: pin owner\/name#123/);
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

  expect(homeCommand(s, [], false, { clock })).toEqual([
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

  const printed = homeCommand(s, [], true, { clock });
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

  const named = homeCommand(s, ["acme/other"]);
  expect(named.some((line) => line.includes("Acme/Other#5"))).toBe(true);
  expect(named.some((line) => line.includes("Acme/Busy"))).toBe(false);
  expect(() => homeCommand(s, ["acme/nowhere"])).toThrow("acme/nowhere is not a Tracked Repository");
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

test("home of a repository nothing has fetched says so, and draws the pin the cache holds", () => {
  const clock = fakeClock(EPOCH);
  const s = open(clock);
  s.track("acme/busy");
  s.putItem("acme/busy", 3, detailOf(issue("Acme/Busy", 3)));
  expect(s.pin("acme/busy", 3)).toBe("pinned");

  expect(homeCommand(s, [], false, { clock })).toEqual(["acme/busy  (never fetched)", "Acme/Busy#3  Open issue  Issue 3  2d ago"]);
});

test("home says what to do with no Tracked Repositories, and that there is nothing with no sections", () => {
  const s = open();
  expect(homeCommand(s, [])).toEqual([NO_REPOSITORIES]);
  expect(homeCommand(s, [], true)).toEqual(["[]"]);

  s.track("acme/busy");
  expect(homeCommand(s, [])).toEqual([NOTHING]);
});
