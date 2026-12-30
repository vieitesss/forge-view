// The footer and the `?` box are how the owner finds a key, so a key that answers where neither
// names it is one nobody can find: Home below 100 columns once wrapped the Preview's code with `w`
// while no frame offered `w` (fixed with the `drawsPreview` gate in src/tui/list-screen.ts).
// docs/tui-keymap.md is what says which screen answers which key, and `?` draws the same tables, so
// this holds each screen's footer ∪ `?` to the doc: a key the doc names in that screen's heading
// that neither lists must do nothing. The frame it was pressed on, and the settings the store keeps,
// are what say so — the key goes through the app's own key path, never a `key()` call.
// A key the footer lists must be in the `?` too: the Local branch page's `?` once left out `R`, which
// its footer offered.
// The other way round, a key `?` offers must be one the screen takes: the narrow Local branch page
// once offered `go`, which answers only beside a second column (fixed by drawing two columns at
// every width).

import { expect, test } from "bun:test";
import { createTestApp } from "tui";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import type { ChangedFile, Commit, FullItem, GhTransport, HistoryCommit, ItemDetail, ListedPR, RepoItems } from "../github/index.ts";
import type { LocalBranch } from "../local/index.ts";
import { openStore } from "../store/index.ts";
import { screenStack } from "./app.ts";
import { POINT_HELP } from "./debug.ts";
import { homeScreen } from "./home.ts";
import { itemScreen } from "./item-view.ts";
import { docSections, keys, type DocSection } from "./keymap-doc.ts";
import { openLocalBranch } from "./local-view.ts";
import { PREVIEW_MIN_COLUMNS } from "./preview.ts";
import { searchScreen } from "./search-screen.ts";
import type { HelpSection, Screen } from "./screen.ts";

const MINUTE = 60_000;

/** The one Item every state below draws: Home's row, its Preview, and its own page. */
const NUMBER = 7;

/** Six minutes before the fake clock's now, so Home's row and the Preview say how old the PR is. */
const ago = (ms: number): string => new Date(EPOCH - ms).toISOString();

/** The PR as its own page caches it. */
const item = (): FullItem => ({
  repo: "acme/busy",
  number: NUMBER,
  kind: "pr",
  title: "Fix the thing",
  state: "OPEN",
  author: "owner",
  url: `https://github.com/acme/busy/pull/${NUMBER}`,
  updatedAt: ago(6 * MINUTE),
  body: "# Why\n\nBecause it is broken.",
  isDraft: false,
  mergedAt: null,
  closedAt: null,
  labels: [{ name: "bug", color: "d73a4a" }],
  links: [{ repo: "acme/busy", number: 8, kind: "closing" }],
  bodyHTML: "",
});

/** The same PR as Home's listing carries it: In flight, which is what puts it on Home. */
const listed = (): ListedPR => ({
  ...item(),
  checks: null,
  reviewDecision: null,
  copilot: null,
  inFlight: true,
});

const listing = (): RepoItems => ({
  repo: "acme/busy",
  url: "https://github.com/acme/busy",
  openPRs: [listed()],
  openIssues: [],
  closedPRsLast30Days: [],
  closedLast30Days: [],
});

/** One changed file, so the Item page's Diff tab draws a patch rather than an empty tree. */
const FILES: ChangedFile[] = [
  { path: "src/thing.ts", additions: 1, deletions: 1, patch: "@@ -1,3 +1,4 @@\n same line\n-old line\n+new line\n+another line" },
];

/** One Local branch Home lists, so the Local branch page's states are reachable from its row. */
const LOCAL_BRANCH: LocalBranch = {
  repository: "acme/busy",
  branch: "feature",
  worktreePath: "/tmp/busy-clone",
  worktreeFolder: "busy-clone",
  head: "a".repeat(40),
  baseSha: "b".repeat(40),
  lastPushed: "c".repeat(40),
  lastPushedFallback: false,
  prHeadMissing: false,
  unpushedCount: 2,
  dirty: true,
  prNumber: NUMBER,
  prunable: false,
};

/** The PR's head commit: the last one the detail carries, which the Diff names. */
const HEAD: Commit = {
  oid: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
  abbreviatedOid: "a1b2c3d",
  headline: "Fix the thing",
  author: "owner",
  committedDate: ago(6 * MINUTE),
  url: "https://github.com/acme/busy/commit/a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
};

/** The PR's whole page, as the store would hold it after a fetch: an Overview, a History entry and
 * a Diff of one file. */
const detail = (): ItemDetail => ({
  item: item(),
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
  files: FILES,
  commits: [HEAD],
});

interface Tui {
  /** Every setting the screen wrote through the store, in order: what a key that wrote one left. */
  settings: string[];
  /** Every URL passed to `open`, in order: what a key that opened a page left. */
  opens: string[];
  /** Whether the app took the last key pressed, as its key path says: false when nothing answered it. */
  answered: () => boolean;
  /** The screen on top now: what the frame draws, and what its `?` draws. */
  top: () => Screen;
  /** Draws now and answers the screen as lines of text. */
  screen: () => string[];
  /** Presses one key through the app, and draws what it left. */
  press: (shortcut: string) => void;
  /** Types text through the app, and draws what it left. */
  type: (words: string) => void;
}

/**
 * The whole app at `columns`, over an in-memory store on a fake clock holding one repository and one
 * In-flight PR: Home at the bottom, and whatever a key pushes on top, as `app.ts` wires it (the set
 * up `home.test.ts`, `item-view.test.ts` and `search-screen.test.ts` each spell out).
 */
const build = async (columns: number): Promise<Tui> => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  const settings: string[] = [];
  const opens: string[] = [];
  // The store the screens read, with every setting written through it recorded: a setting is the one
  // thing a key writes that the frame it leaves need not show.
  const watched = new Proxy(store, {
    get(target, name, receiver) {
      const value = Reflect.get(target, name, receiver) as unknown;
      if (name !== "putSetting") return typeof value === "function" ? value.bind(target) : value;
      return (key: string, setting: string): void => {
        settings.push(`${key}=${setting}`);
        target.putSetting(key, setting);
      };
    },
  });
  let redraw = (): void => {};
  // The Local branch row opens the page, and the page then sees the branch withdrawn: this check
  // reads keys and help, never the worktree's git reads.
  let localOpen = false;
  const poller = {
    status: () => ({ repos: [], backedOffUntil: null }),
    refreshRepo: async (): Promise<void> => {},
    refreshMissing: (): void => {},
    backOff: (): void => {},
    refreshItem: async (): Promise<boolean> => false,
    localStatus: () => (localOpen ? [] : [{ repo: "acme/busy", branches: [LOCAL_BRANCH], lastError: null }]),
    refreshLocal: async (): Promise<void> => {},
    watchDefaultBranch: () => () => {},
    watchLocalBranch: (): (() => void) => {
      localOpen = true;
      return () => {
        localOpen = false;
      };
    },
    subscribeLocalChanges: (): (() => void) => () => {},
  };
  const transport: GhTransport = async (request) =>
    request.path === "graphql"
      ? {
          status: 200,
          body: JSON.stringify({ data: { repository: { defaultBranchRef: { name: "main", target: { oid: HEAD.oid } } } } }),
          stderr: "",
          headers: {},
        }
      : { status: 404, body: "", stderr: "", headers: {} };
  const common = {
    store: watched,
    poller,
    clock,
    githubTransport: transport,
    open: (url: string): void => {
      opens.push(url);
    },
    redraw: (): void => redraw(),
  };
  const page = (repo: string, number: number): Screen =>
    itemScreen({ ...common, updateBranch: async () => ({ status: "updated" }) }, repo, number);
  const localBranch = (repo: string, branch: string): Screen => openLocalBranch({ ...common, poller }, repo, branch);
  const stack = screenStack(homeScreen({ ...common, item: page, localBranch }), {
    quit: (): void => {},
    clock,
    redraw: (): void => redraw(),
    search: (under) => searchScreen({ ...common, item: page, localBranch }, under),
    // Debug mode, since pointing is a state of its own: its box is the one the doc's `Debug pointing`
    // heading names, and nothing here saves a comment.
    debug: { sink: (): void => {}, settings: (): Record<string, string> => ({}) },
  });
  let answered = false;
  const app = createTestApp({
    columns,
    rows: 30,
    view: stack.view,
    keys: (key, frame) => {
      answered = stack.key(key, frame);
      return answered;
    },
  });
  redraw = () => app.frame.redraw();
  store.track("acme/busy");
  // One Tracked Clone, so Search's clone offer and clone untrack confirm are reachable states.
  store.trackClone("acme/busy", "/tmp/busy-clone");
  await store.putRepo("acme/busy", listing());
  store.putItem("acme/busy", NUMBER, detail());
  // The Code tab's cached README, long enough to scroll and with a code line to wrap and step.
  store.putDefaultBranchHead("acme/busy", { name: "main", sha: HEAD.oid });
  store.putReadme("acme/busy", HEAD.oid, {
    path: "README.md",
    text: `# Acme Busy\n\n${Array.from({ length: 80 }, (_, i) => `Line ${i + 1}.`).join("\n\n")}\n\n\`\`\`\n${"x".repeat(200)}\n\`\`\`\n`,
    htmlUrl: "https://github.com/acme/busy#readme",
  });
  // A cached tree, so the Code tab's Files pane has a folder and a file for its tree keys.
  store.putCommitTree("acme/busy", HEAD.oid, {
    entries: [
      { path: "src", kind: "folder", sha: null, size: null },
      { path: "src/app.ts", kind: "file", sha: "app-sha", size: 1 },
    ],
    truncated: false,
  });
  // A cached History page, so the Code tab's History pane has two commits to move on and open.
  const earlier = "d".repeat(40);
  const commits: HistoryCommit[] = [
    {
      ...HEAD,
      message: Array.from({ length: 30 }, (_, at) => `message line ${at + 1}`).join("\n"),
      pullRequest: { number: NUMBER, title: "Fix the thing" },
    },
    {
      ...HEAD,
      oid: earlier,
      abbreviatedOid: "ddddddd",
      headline: "Earlier change",
      message: "Earlier change",
      committedDate: ago(12 * MINUTE),
      url: `https://github.com/acme/busy/commit/${earlier}`,
      pullRequest: null,
    },
  ];
  store.putCommitHistory("acme/busy", { sha: HEAD.oid, commits, nextCursor: null });
  // Cached files for both commits, so enter opens their Diffs without a GitHub read.
  for (const sha of [HEAD.oid, earlier]) {
    store.putCommitFiles("acme/busy", sha, {
      files: [{ path: "src/thing.ts", additions: 1, deletions: 1, patch: FILES[0]!.patch }],
      parent: null,
    });
  }
  // A long cached blob so the open file answers its own scroll, wrap and sideways keys.
  store.putBlobContents("acme/busy", "app-sha", {
    kind: "text",
    text: `${Array.from({ length: 80 }, (_, i) => `Line ${i + 1}.`).join("\n")}\n\n\`\`\`\n${"y".repeat(200)}\n\`\`\`\n`,
  });
  const screen = (): string[] => {
    app.frame.redraw();
    app.settle();
    return app.screen();
  };
  // The app draws before a key arrives, and a screen that has not drawn yet has no Preview beside it
  // and no row under the keys: draw the first frame here, as the app does.
  screen();
  return {
    settings,
    opens,
    answered: () => answered,
    top: () => stack.screens().at(-1)!,
    screen,
    press: (shortcut) => {
      app.press(shortcut);
      screen();
    },
    type: (words) => {
      app.type(words);
      screen();
    },
  };
};

/** One step to reach a state: a key the app presses, or text it types. */
type Reach = string | { readonly typed: string };

/** One screen in one state: the keys that reach it from Home through the app's key path, and the
 * docs/tui-keymap.md headings whose keys its frame has to list. The Item page is one doc heading and
 * a heading per tab it draws. */
interface State {
  name: string;
  reach: readonly Reach[];
  headings: readonly string[];
  /** The `?` sections of a box the app draws over the screen rather than a screen itself. */
  help?: readonly HelpSection[];
  /** Pre-existing doc keys this state waives; each names its follow-up in the comment above it. */
  known?: readonly string[];
  /** Keys `?` offers that this state refuses; the comment above each list says why. */
  refused?: readonly string[];
  /** `?` sections of the page under a box, whose keys the box holds while it is open. */
  covered?: readonly string[];
}

/** `p` pins an Issue, and the one Item here is a PR. */
const NO_ISSUE = ["p"];

/** Nothing loads the branch here, so its patch has no row to place. */
const NO_PATCH = ["zz", "z"];

/** The keys step the Preview's code only with the Preview focused, and `?` offers them from the list
 * too: a break to fix in home.ts and repo-view.ts. */
const PREVIEW_ONLY = ["←", "→"];

/** `?` lists `enter` and `l` on Code because they work in the Files tree; the right pane refuses them. */
const FILES_KEYS = ["enter", "l"];

const STATES: readonly State[] = [
  { name: "Home", reach: [], headings: ["Home"], refused: [...NO_ISSUE, ...PREVIEW_ONLY] },
  {
    name: "the Repository view's Code",
    reach: ["r"],
    headings: ["Repository view", "Code"],
    refused: FILES_KEYS,
  },
  {
    name: "the Repository view's Code with the Files tree focused",
    reach: ["r", "g", "f"],
    headings: ["Repository view", "Code", "Code, Files focused"],
  },
  {
    name: "the Repository view's Code with the Files pane hidden",
    reach: ["r", "F"],
    headings: ["Repository view", "Code"],
    refused: FILES_KEYS,
  },
  {
    name: "the Repository view's Code with the History pane focused",
    reach: ["r", "g", "h"],
    headings: ["Repository view", "Code", "Code, History focused"],
    // `enter` now opens the selected commit's Diff; `l` still works only in the Files tree.
    refused: ["l"],
  },
  {
    name: "the Repository view's Code with a commit open, keys in History",
    reach: ["r", "g", "h", "enter"],
    headings: ["Repository view", "Code", "Code, History focused"],
    refused: ["l"],
  },
  {
    name: "the Repository view's Code with an older commit open, keys in History",
    reach: ["r", "g", "h", "j", "enter"],
    headings: ["Repository view", "Code", "Code, History focused"],
    refused: ["l"],
  },
  {
    name: "the Repository view's Code with a commit open, keys in the Diff",
    reach: ["r", "g", "h", "enter", "g", "d"],
    headings: ["Repository view", "Code", "Diff", "Diff, tree focused", "Diff, diff focused"],
  },
  {
    name: "the Repository view's Code with a commit open, keys in its Files",
    reach: ["r", "g", "h", "enter", "g", "f"],
    headings: ["Repository view", "Code", "Code, Files focused", "Diff", "Diff, tree focused", "Diff, diff focused"],
  },
  {
    name: "the Repository view's Code with both left panes hidden",
    reach: ["r", "F", "H"],
    headings: ["Repository view", "Code"],
    refused: FILES_KEYS,
  },
  {
    name: "the Repository view's Code with a file open, keys on the file",
    reach: ["r", "g", "f", "l", "j", "enter"],
    headings: ["Repository view", "Code"],
    refused: FILES_KEYS,
  },
  {
    name: "the Repository view's Code with a file open, keys in Files",
    reach: ["r", "g", "f", "l", "j", "enter", "g", "f"],
    headings: ["Repository view", "Code", "Code, Files focused"],
  },
  {
    name: "the Repository view's PRs tab",
    reach: ["r", "2"],
    headings: ["Repository view"],
    refused: [...NO_ISSUE, ...PREVIEW_ONLY],
  },
  { name: "the Item page's Overview", reach: ["enter"], headings: ["Item page"], refused: NO_ISSUE },
  { name: "the Item page's History", reach: ["enter", "2"], headings: ["Item page", "History"], refused: NO_ISSUE },
  {
    name: "the Item page's Diff",
    reach: ["enter", "3"],
    headings: ["Item page", "Diff", "Diff, tree focused", "Diff, diff focused", "Diff, on a box"],
  },
  // The Local branch row sits after its matching In-flight PR, so one `j` reaches it from Home's
  // first row.
  {
    name: "the Local branch page's Diff",
    reach: ["j", "enter"],
    headings: ["Local branch page", "Diff", "Diff, tree focused", "Diff, diff focused", "Diff, on a box"],
    refused: NO_PATCH,
  },
  // Nothing loads the branch here, so its History has no commit to open or copy.
  {
    name: "the Local branch page's History",
    reach: ["j", "enter", "2"],
    headings: ["Local branch page", "History"],
    refused: ["o", "y"],
  },
  // The wide pages' left panes and rails, at 160 columns: each focus or hidden state draws its own
  // help, and the keys the doc names for it must be listed or do nothing.
  {
    name: "the Item page's History focused beside the Diff",
    reach: ["enter", "3", "2"],
    headings: ["Item page", "History"],
    refused: NO_ISSUE,
  },
  // On the wide page the Overview can stand beside the Files, and `?` offers the patch's keys with
  // no patch on screen: a break to fix in item-view.ts.
  {
    name: "the Item page's Files focused",
    reach: ["enter", "4"],
    headings: ["Item page", "Diff", "Diff, tree focused", "Diff, diff focused", "Diff, on a box"],
    refused: ["]", "[", "{", "n", "N", "V", "c", "0", "r", "e", "x"],
  },
  { name: "the Item page with both left panes hidden", reach: ["enter", "H", "F"], headings: ["Item page"], refused: NO_ISSUE },
  {
    name: "the Local branch page's Files focused",
    reach: ["j", "enter", "4"],
    headings: ["Local branch page", "Diff", "Diff, tree focused", "Diff, diff focused", "Diff, on a box"],
    refused: NO_PATCH,
  },
  {
    name: "the Local branch page with both left panes hidden",
    reach: ["j", "enter", "H", "F"],
    headings: ["Local branch page", "Diff", "Diff, tree focused", "Diff, diff focused", "Diff, on a box"],
    refused: NO_PATCH,
  },
  // A query with the cursor inside it, so the keys that move in it or delete from it have text each
  // way. It finds one row, so the keys that move between results have nowhere to go.
  {
    name: "Search",
    reach: ["/", { typed: "acme/busy" }, "left"],
    headings: ["Search"],
    refused: ["ctrl-n", "ctrl-p", "↓", "↑", "ctrl-t", "ctrl-g"],
  },
  // `ctrl-o` stops the frame on Home and starts pointing: the app's own box lists the keys that set
  // the rectangle, and the doc names them under `Debug pointing`.
  { name: "pointing over Home", reach: ["ctrl+o"], headings: ["Debug pointing"], help: POINT_HELP },
  // At 160 columns `tab` focuses Home's Preview, whose own keys the Home heading names.
  { name: "Home's focused Preview", reach: ["tab"], headings: ["Home"], refused: NO_ISSUE },
  // `?` lists the page's keys above the list's own, and the list holds every key while it is open.
  { name: "the Links list", reach: ["enter", "L"], headings: ["Links list"], covered: ["Everywhere", "Item page"] },
  { name: "the Labels list", reach: ["enter", "t"], headings: ["Labels list"], covered: ["Everywhere", "Item page"] },
  // Search's `x` asks `Untrack acme/busy? y/n`, a box that holds every key while it asks.
  {
    name: "Search's untrack confirm",
    reach: ["/", { typed: "acme/busy" }, "tab", "x"],
    headings: ["Search"],
  },
  // A tracked clone's `x` asks `Untrack clone <path>? Notes and files stay.`, a confirm of its own.
  {
    name: "Search's untrack clone confirm",
    reach: ["/", { typed: "/tmp/busy-clone" }, "tab", "x"],
    headings: ["Search"],
  },
  // `c` over the Diff's patch opens the Note composer, which holds every key while it is open.
  { name: "the Note composer", reach: ["enter", "3", "j", "j", "c"], headings: ["Note composer"] },
  // `;` puts the keys on Files and takes every printable key, `?` included, so it has no help of its own.
  { name: "the File jump", reach: ["enter", ";", { typed: "o" }], headings: ["File jump"] },
  {
    name: "the File jump on the Code tab",
    reach: ["r", ";", { typed: "s" }],
    headings: ["File jump"],
    // The jump holds the keys of the page under it.
    covered: ["Everywhere", "Repository view", "Code", "Code, Files focused"],
  },
];

/** The keys that leave a screen by design: the doc's own words keep them out of what a screen
 * offers — `q`, `esc` and `ctrl-c` take the owner away from it, and `?` closes the box it opened —
 * so a screen answering one is not a key its frame has to list. */
const LEAVES: ReadonlySet<string> = new Set(["q", "esc", "ctrl-c", "?"]);

/** The name `tui` sends for the arrow keys, which the doc spells as the glyphs the terminal draws. */
const ARROWS: Record<string, string> = { "←": "left", "→": "right", "↑": "up", "↓": "down" };

/** The keys the doc spells by their name rather than by the character they send. */
const NAMED: ReadonlySet<string> = new Set(["tab", "enter", "space", "home", "end", "backspace", "delete"]);

/** The keys `tui` presses for one key the doc names, in order, or null for one no keystroke sends:
 * the mouse dragging a divider, or the prose rows `letters` and `paste`. A two-letter chord like
 * `gg` or `gd` is its two letters, pressed one after the other; a modifier key is written in `tui`'s
 * own `ctrl+s` form whichever way the doc spells it, `ctrl+s` or `ctrl-a`. */
const pressesOf = (key: string): readonly string[] | null => {
  const arrow = ARROWS[key];
  if (arrow !== undefined) return [arrow];
  if (NAMED.has(key)) return [key];
  if (/^[a-z]{2}$/.test(key)) return [...key];
  const modified = /^(ctrl|alt|shift)[-+](.+)$/.exec(key);
  if (modified !== null) return [`${modified[1]}+${ARROWS[modified[2]!] ?? modified[2]!}`];
  // A letter or digit, or the one symbol the key sends: `G`, `]`, `/`.
  return /^(?:[A-Za-z0-9]|[^\sa-zA-Z0-9])$/.test(key) ? [key] : null;
};

/** The app at `columns`, in `state`. */
const reach = async (columns: number, state: State): Promise<Tui> => {
  const tui = await build(columns);
  for (const step of state.reach) {
    if (typeof step === "string") tui.press(step);
    else tui.type(step.typed);
  }
  return tui;
};

/**
 * What one screen in one state does wrong: the keys its doc headings name that neither the drawn
 * footer nor the `?` lists, and that answer anyway. The footer drops a hint that overruns the
 * terminal — the Repository view at 160 columns drops `w wrap` — so the two lists are read together.
 */
const problemsAt = async (columns: number, state: State, doc: Map<string, DocSection>): Promise<string[]> => {
  const tui = await reach(columns, state);
  const drawn = tui.screen();
  // The footer as the app drew it in the frame's last row, and the tables the `?` box draws, read
  // section by section: `help()` is that box's content, and what `keymap-doc.test.ts` holds to the
  // doc's own headings.
  const listed = new Set([
    ...keys(drawn.at(-1) ?? ""),
    ...[...tui.top().help(), ...(state.help ?? [])].flatMap((section) =>
      section.entries.flatMap(([shortcut]) => keys(shortcut)),
    ),
  ]);
  const where = `${state.name} at ${columns} columns`;
  const problems: string[] = [];
  const known = new Set(state.known ?? []);
  for (const heading of state.headings) {
    const section = doc.get(heading);
    if (section === undefined) {
      problems.push(`docs/tui-keymap.md has no heading "${heading}" to check ${where} against`);
      continue;
    }
    for (const key of section.named) {
      const presses = pressesOf(key);
      if (listed.has(key) || LEAVES.has(key) || presses === null) continue;
      const before = tui.screen().join("\n");
      tui.settings.length = 0;
      tui.opens.length = 0;
      for (const shortcut of presses) tui.press(shortcut);
      const after = tui.screen().join("\n");
      const wrote = tui.settings.join(", ");
      const opened = tui.opens.join(", ");
      if (after === before && wrote === "" && opened === "") continue;
      if (known.delete(key)) continue;
      problems.push(
        `docs/tui-keymap.md:${section.line} "${heading}" names \`${key}\`, and ${where} lists it in ` +
          `neither the footer nor \`?\`: ${wrote !== "" ? `pressing it wrote ${wrote}` : opened !== "" ? `pressing it opened ${opened}` : "pressing it drew another frame"}`,
      );
    }
  }
  for (const key of known) {
    problems.push(
      `${where} waives \`${key}\` as a pre-existing parity break, but it no longer is one: ` +
        "remove it from this state's `known` list and the comment that names its follow-up",
    );
  }
  return problems;
};

test("a key the doc names does nothing where neither the footer nor the `?` lists it", async () => {
  const doc = docSections();
  const problems: string[] = [];
  // Each side of both widths that change what a screen draws: the Preview's and the wide page's.
  for (const columns of [PREVIEW_MIN_COLUMNS - 1, 149, 150, 160]) {
    for (const state of STATES) problems.push(...(await problemsAt(columns, state, doc)));
  }
  expect(problems).toEqual([]);
});

/** Words a footer opens a hint with that no `?` row spells the same way: the app adds `ctrl-o` to the
 * drawn box itself in Debug mode, and pointing's `?` lists the four arrows. */
const NOT_ROWS: ReadonlySet<string> = new Set(["ctrl-o", "shift-arrows"]);

/** The keys a footer lists: each hint opens with its keys, and its first word that is no key ends them. */
const footerKeys = (footer: string): string[] =>
  footer.split(" · ").flatMap((hint) => {
    const words = keys(hint);
    const end = words.findIndex((word) => pressesOf(word) === null);
    return words.slice(0, end === -1 ? words.length : end);
  });

test("a key the footer lists is in the `?` too", async () => {
  const problems: string[] = [];
  for (const columns of [PREVIEW_MIN_COLUMNS - 1, 149, 150, 160]) {
    for (const state of STATES) {
      // The composer and the File jump take `?` as text, so they have no help of their own.
      if (state.headings.some((heading) => heading === "Note composer" || heading === "File jump")) continue;
      const tui = await reach(columns, state);
      const help = new Set((state.help ?? tui.top().help()).flatMap(({ entries }) => entries.flatMap(([shortcut]) => keys(shortcut))));
      for (const key of footerKeys(tui.screen().at(-1) ?? "")) {
        if (!help.has(key) && !NOT_ROWS.has(key)) problems.push(`${state.name} at ${columns} columns lists \`${key}\` in the footer and not in \`?\``);
      }
    }
  }
  expect(problems).toEqual([]);
});

/** One key `?` offers in one state: the section it stands in, whether the app took it, and whether
 * taking it left anything to see. */
interface Offer {
  section: string;
  key: string;
  took: boolean;
  acted: boolean;
}

/** What each key `?` offers in `state` at `columns` does. Each is pressed on an app of its own, since
 * a key that answers leaves another state behind it. */
const offersAt = async (columns: number, state: State): Promise<Offer[]> => {
  const offers: Offer[] = [];
  for (const { name, entries } of state.help ?? (await reach(columns, state)).top().help()) {
    if (state.covered?.includes(name)) continue;
    for (const key of new Set(entries.flatMap(([shortcut]) => keys(shortcut)))) {
      const presses = pressesOf(key);
      if (presses === null) continue;
      const tui = await reach(columns, state);
      const before = tui.screen().join("\n");
      tui.settings.length = 0;
      tui.opens.length = 0;
      for (const shortcut of presses) tui.press(shortcut);
      const acted = tui.screen().join("\n") !== before || tui.settings.length > 0 || tui.opens.length > 0;
      offers.push({ section: name, key, took: tui.answered(), acted });
    }
  }
  return offers;
};

/** Page keys that act in no state above, for want of data: an Issue for `p`, a body longer than its
 * pane or with code in it, a second tab to leave in the Repository view, a loaded Local branch. */
const UNSEEN: ReadonlyMap<string, readonly string[]> = new Map([
  ["Home", ["p", "J", "K", "D", "U", "←", "→"]],
  ["Repository view", ["p", "J", "K", "D", "U", "←", "→"]],
  ["Code, Files focused", ["h"]],
  ["Item page", ["p", "←", "→"]],
  ["Local branch page", ["4", "gf", ";", "F", "a"]],
]);

test("every key the `?` offers is one the screen takes, and a page's own keys each do something", async () => {
  const problems: string[] = [];
  const refusals = new Set<string>();
  const unseen = new Set<string>();
  // The 120-column page and the 150-column one draw the same two-column help; both are checked so
  // neither can drift.
  for (const columns of [PREVIEW_MIN_COLUMNS - 1, 150]) {
    // A page swallows some keys that do nothing, so taking a key is not enough. `2` does nothing on
    // the History, which it opens, so a key has to act in one of its page's states rather than in all.
    const acts = new Map<string, boolean>();
    for (const state of STATES) {
      for (const { section, key, took, acted } of await offersAt(columns, state)) {
        if (!took) {
          refusals.add(`${state.name} ${key}`);
          if (!state.refused?.includes(key)) problems.push(`${state.name} at ${columns} columns offers \`${key}\` in \`?\` and refuses it`);
        }
        if (UNSEEN.has(section)) acts.set(`${section} ${key}`, acted || acts.get(`${section} ${key}`) === true);
      }
    }
    for (const [name, acted] of acts) {
      if (acted) continue;
      unseen.add(name);
      const at = name.lastIndexOf(" ");
      const [section, key] = [name.slice(0, at), name.slice(at + 1)];
      if (!UNSEEN.get(section)!.includes(key)) problems.push(`"${section}" offers \`${key}\` in \`?\` at ${columns} columns, and it does nothing in any state`);
    }
  }
  // A waiver nothing needs any more hides the next break.
  for (const state of STATES) {
    for (const key of state.refused ?? []) if (!refusals.has(`${state.name} ${key}`)) problems.push(`${state.name} takes \`${key}\`: remove it from \`refused\``);
  }
  for (const [section, waived] of UNSEEN) {
    for (const key of waived) if (!unseen.has(`${section} ${key}`)) problems.push(`"${section}" acts on \`${key}\`: remove it from \`UNSEEN\``);
  }
  expect(problems).toEqual([]);
}, 30_000);
