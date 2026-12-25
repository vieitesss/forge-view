import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createTestApp } from "tui";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import type { FullItem, GhTransport, ItemDetail, ListedPR, RepoItems } from "../github/index.ts";
import { settle } from "../settle.ts";
import { openStore } from "../store/index.ts";
import type { Store } from "../store/index.ts";
import { tuiParts } from "./app.ts";
import { PREVIEW_MIN_COLUMNS } from "./preview.ts";

// The verify skill (.claude/skills/verify-forge-view) tells an agent to wait for a word to reach the
// screen: `bun run fvv wait "1/2/3 gp/gi"`. Nothing else fails when that word stops being drawn — the
// skill kept waiting for `1/2 PRs/Issues` after the Repository view's footer said `1/2/3 gp/gi`, and
// Reviews kept reading the stale wait until one timed out. This file holds every word the skill
// waits for, drives the test app to the screen that draws it, and asserts the drawn frame carries
// it: a footer is composed from its parts, so a literal in src/ would prove nothing.

/** Where the skill lives, from the repository root the test runs in. */
const SKILL = ".claude/skills/verify-forge-view";
const ROOT = join(import.meta.dir, "../..");

/** A `fvv wait` argument: `"quoted words"`, or the one bare word the skill's ready check waits
 * with (SKILL.md: `bun run fvv wait Home 90`). */
const WAIT = /fvv wait (?:"([^"]+)"|(\S+))/g;

/** The words one skill file waits for, quoted or bare. The helper script's usage line spells its
 * argument `fvv wait <text> [seconds]`, a placeholder and not a wait the skill makes, so a word in
 * angle brackets is not one. */
const waitsIn = (text: string): string[] =>
  [...text.matchAll(WAIT)]
    .map(([, quoted, bare]) => quoted ?? bare!)
    .filter((words) => !words.startsWith("<"));

/** The skill's own files: its SKILL.md, the feature notes and the helper script. */
const skillFiles = (): string[] => [...new Bun.Glob("**/*").scanSync(join(ROOT, SKILL))].sort();

/** Every string the skill tells an agent to wait for, with the file that names it. */
const waits = (): Map<string, string> => {
  const found = new Map<string, string>();
  for (const file of skillFiles()) {
    for (const words of waitsIn(readFileSync(join(ROOT, SKILL, file), "utf8"))) {
      if (!found.has(words)) found.set(words, file);
    }
  }
  return found;
};

const MINUTE = 60_000;

/** Six minutes before the fake clock's now, so rows and the Preview say how old an Item is. */
const ago = (ms: number): string => new Date(EPOCH - ms).toISOString();

/** The repository Home tracks here, and the PR every screen in this file is about. */
const BUSY = "acme/busy";
const PR = 7;

/** The repository the skill's own walk names, and the PR it opens from Search. */
const DAGGER = "prefapp/daggerverse";
const SKILLED = 517;

/** The PR's head commit, as GitHub lists it last. */
const HEAD = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

/** An Item as the store caches it: what its row, the page's header and the Preview read. */
const item = (repo: string, number: number, kind: "pr" | "issue"): FullItem => ({
  repo,
  number,
  kind,
  title: `${kind === "pr" ? "PR" : "Issue"} ${number}`,
  state: "OPEN",
  author: "owner",
  url: `https://github.com/${repo}/${kind === "pr" ? "pull" : "issues"}/${number}`,
  updatedAt: ago(6 * MINUTE),
  body: `Body of ${number}`,
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  labels: [],
  links: [],
  bodyHTML: "",
});

/** An open PR as its repository's listing carries it: In-flight, since its author is the owner. */
const listed = (repo: string, number: number): ListedPR => ({
  ...item(repo, number, "pr"),
  checks: null,
  reviewDecision: null,
  copilot: null,
  inFlight: true,
});

/** A repository's cached listing: its open PRs and Issues, by number. */
const listing = (repo: string, prs: number[], issues: number[] = []): RepoItems => ({
  repo,
  url: `https://github.com/${repo}`,
  openPRs: prs.map((number) => listed(repo, number)),
  openIssues: issues.map((number) => item(repo, number, "issue")),
  closedPRsLast30Days: [],
  closedLast30Days: [],
});

/** `prefapp/daggerverse#517` as its own page caches it: one changed file for the Diff, one commit
 * for the History, one Link for the Links list. */
const SKILLED_PAGE: ItemDetail = {
  item: { ...item(DAGGER, SKILLED, "pr"), title: "release daggerverse 1.5.0", links: [{ repo: DAGGER, number: 12, kind: "closing" }] },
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
  files: [{ path: "src/app.ts", additions: 1, deletions: 1, patch: "@@ -1,2 +1,2 @@\n same line\n-old line\n+new line" }],
  commits: [
    {
      oid: HEAD,
      abbreviatedOid: HEAD.slice(0, 7),
      headline: "Release 1.5.0",
      author: "owner",
      committedDate: ago(6 * MINUTE),
      url: `https://github.com/${DAGGER}/commit/${HEAD}`,
    },
  ],
};

interface Tui {
  store: Store;
  /** Presses one key and answers the screen after it. */
  press: (shortcut: string) => Promise<string>;
  /** Types into whatever has the keys, and answers the screen after it. */
  type: (words: string) => Promise<string>;
  /** The screen now, once the work a key started has landed. */
  screen: () => Promise<string[]>;
}

/** The transport Search's Track check and the Item page's branch write run through: it reaches no
 * GitHub, and refuses everything, so nothing here talks to the network. */
const offline: GhTransport = async () => ({ status: 404, body: "{}", stderr: "", headers: {} });

/** The whole app on a test app: an in-memory store on a fake clock, a poller that never reaches
 * GitHub, and a redraw the test drives. */
const build = (options: { columns?: number; rows?: number } = {}): Tui => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  const parts = tuiParts({
    store,
    poller: {
      status: () => ({ repos: [], backedOffUntil: null }),
      refreshRepo: async () => {},
      refreshMissing: () => {},
      backOff: () => {},
      refreshItem: async () => false,
      start: () => {},
      refreshLocal: async () => {},
      watchLocalBranch: () => () => {},
      watchDefaultBranch: () => () => {},
      localStatus: () => [],
      subscribeLocalChanges: () => () => {},
    },
    clock,
    open: () => {},
    githubTransport: offline,
    // The test drives the redraw: no repeating tick is started.
    setTimer: () => () => {},
    // `fvv` starts the TUI in Debug mode, whose footer carries `ctrl-o debug comment` beside the
    // screen's own keys: waits must be checked against that footer, not the normal-mode one.
    debug: () => {},
  });
  const app = createTestApp({ columns: options.columns ?? 160, rows: options.rows ?? 30, view: parts.view, keys: parts.key });
  const screen = async (): Promise<string[]> => {
    // What a key wrote through the store or asked GitHub for lands after the key: let it, then draw.
    await settle();
    app.frame.redraw();
    app.settle();
    return app.screen();
  };
  return {
    store,
    press: async (shortcut) => {
      app.press(shortcut);
      return (await screen()).join("\n");
    },
    type: async (words) => {
      app.type(words);
      return (await screen()).join("\n");
    },
    screen,
  };
};

/** An app whose Allowlist holds `acme/busy`, with its listing cached: one In-flight PR, one Issue. */
const busy = async (options: { columns?: number; rows?: number } = {}): Promise<Tui> => {
  const tui = build(options);
  tui.store.track(BUSY);
  await tui.store.putRepo(BUSY, listing(BUSY, [PR], [12]));
  return tui;
};

/** `acme/busy`'s Repository view, opened as the keys open it: `k` up from the first Item to its
 * repository's header, then `enter`. */
const repoView = async (columns?: number): Promise<Tui> => {
  const tui = await busy({ columns });
  await tui.press("k");
  await tui.press("enter");
  return tui;
};

/** An app whose store caches `prefapp/daggerverse`: two open PRs and one open Issue. */
const daggers = async (): Promise<Tui> => {
  const tui = build();
  tui.store.track(DAGGER);
  await tui.store.putRepo(DAGGER, listing(DAGGER, [508, SKILLED], [518]));
  return tui;
};

/** `tui` with `query` typed into a Search box opened over it. */
const search = async (tui: Tui, query: string): Promise<Tui> => {
  await tui.press("/");
  await tui.type(query);
  return tui;
};

/** `prefapp/daggerverse#517`'s own page, opened from Search as item-page.md opens it: the query
 * names the PR, and `enter` opens the row it found. */
const skillPage = async (): Promise<Tui> => {
  const tui = await daggers();
  tui.store.putItem(DAGGER, SKILLED, SKILLED_PAGE);
  await search(tui, `${DAGGER}#${SKILLED}`);
  await tui.press("enter");
  return tui;
};

/**
 * The screen each wait string waits on: the app it builds, the keys that reach the screen, and the
 * frame the screen draws. The strings are the skill's, copied whole, so a string that stops being
 * drawn fails here; a string with no case fails the first test below, which names it and the file
 * that waits on it.
 */
const CASES: Readonly<Record<string, () => Promise<string[]>>> = {
  // Home, as the app opens it: the trail on the top bar and the keys under the list.
  Home: async () => (await busy()).screen(),
  // Under the Preview's width Home draws the list alone, and its footer moves the keys in it.
  "j/k move": async () => (await busy({ columns: PREVIEW_MIN_COLUMNS - 1 })).screen(),
  // The keys every screen answers end every footer, and the way out of the screen survives every
  // width: this one is read on Home's narrow footer too.
  "? help": async () => (await busy({ columns: PREVIEW_MIN_COLUMNS - 1 })).screen(),
  // An Allowlist with nothing in it says how a repository gets there.
  "No Tracked Repositories yet": async () => (await build()).screen(),
  // A repository that is tracked, and has nothing In-flight to group, says Home is not empty for
  // want of a listing.
  "Nothing on Home yet": async () => {
    const tui = build();
    tui.store.track(BUSY);
    await tui.store.putRepo(BUSY, listing(BUSY, []));
    return tui.screen();
  },
  // The Preview of a repository its header has the focus on counts what its listing holds.
  "In-flight": async () => {
    const tui = await busy({ columns: 120 });
    await tui.press("k");
    return tui.screen();
  },
  // The Repository view's Code footer at fvv's default 120 columns: its scroll keys survive the
  // Debug footer, while `1/2/3 gp/gi` does not.
  "j/k scroll": async () => (await repoView(120)).screen(),
  // `x` asks one question, and it names what it would forget.
  Untrack: async () => {
    const tui = await repoView();
    await tui.press("x");
    return tui.screen();
  },
  // The count on Search's box, over a query that found something.
  results: async () => (await search(await daggers(), "PR")).screen(),
  // A full `owner/name#N` the Allowlist does not hold offers to track it instead of finding nothing.
  "not tracked": async () => (await search(build(), `${DAGGER}#${SKILLED}`)).screen(),
  // The page an Item opens on names its repository and number.
  "prefapp/daggerverse#": async () => (await skillPage()).screen(),
  // The Diff tab's footer, which says the split and stacked views `s` swaps.
  "s split": async () => {
    const tui = await skillPage();
    await tui.press("3");
    return tui.screen();
  },
  // The History tab's footer, which says how its timeline moves.
  "j k move · d u page": async () => {
    const tui = await skillPage();
    await tui.press("2");
    return tui.screen();
  },
  // The Links list `L` opens over the Overview's Preview.
  "Links: j k move": async () => {
    const tui = await skillPage();
    await tui.press("1");
    await tui.press("L");
    return tui.screen();
  },
};

test("every wait string the verify skill holds has a case here", () => {
  const missing = [...waits()]
    .filter(([words]) => CASES[words] === undefined)
    .map(([words, file]) => `${file} waits for '${words}'`);

  expect(missing).toEqual([]);
});

test("every case here is a wait string the verify skill holds", () => {
  const held = waits();
  const unused = Object.keys(CASES)
    .filter((words) => !held.has(words))
    .map((words) => `CASES names '${words}', which no verify skill file waits for`);

  expect(unused).toEqual([]);
});

test("each wait string the verify skill waits for is on the screen it waits on", async () => {
  const broken: string[] = [];
  for (const [words, file] of waits()) {
    const draw = CASES[words];
    // A string with no case is the test above's to name: this one has no screen to drive.
    if (draw === undefined) continue;
    if (!(await draw()).join("\n").includes(words)) broken.push(`${file} waits for '${words}', which its screen does not draw`);
  }

  expect(broken).toEqual([]);
});

test("the stable Repository view wait strings are drawn at 120 and 170 columns in Debug mode", async () => {
  for (const columns of [120, 170]) {
    const code = await repoView(columns);
    expect((await code.screen()).join("\n")).toContain("j/k scroll");
    expect((await code.screen()).join("\n")).toContain("? help");
    await code.press("2");
    const list = (await code.screen()).join("\n");
    expect(list).toContain("j/k move");
    expect(list).toContain("? help");
  }
});

test("a wait written without quotes is read too", () => {
  // SKILL.md's ready check names the word bare, with the seconds after it.
  expect(waitsIn("bun run fvv wait Home 90")).toEqual(["Home"]);
  // The helper script's usage line is a placeholder for the argument, not a wait the skill makes.
  expect(waitsIn("#   fvv wait <text> [seconds]          Wait until <text> is on the TUI screen")).toEqual([]);
});
