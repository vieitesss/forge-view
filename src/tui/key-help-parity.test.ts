// The footer and the `?` box are how the owner finds a key, so a key that answers where neither
// names it is one nobody can find: Home below 100 columns once wrapped the Preview's code with `w`
// while no frame offered `w` (fixed with the `drawsPreview` gate in src/tui/list-screen.ts).
// docs/tui-keymap.md is what says which screen answers which key, and `?` draws the same tables, so
// this holds each screen's footer ∪ `?` to the doc: a key the doc names in that screen's heading
// that neither lists must do nothing. The frame it was pressed on, and the settings the store keeps,
// are what say so — the key goes through the app's own key path, never a `key()` call.

import { expect, test } from "bun:test";
import { createTestApp } from "tui";

import { EPOCH, fakeClock } from "../fake-clock.ts";
import type { ChangedFile, Commit, FullItem, ItemDetail, ListedPR, RepoItems } from "../github/index.ts";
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
    refreshItem: async (): Promise<boolean> => false,
    localStatus: () => (localOpen ? [] : [{ repo: "acme/busy", branches: [LOCAL_BRANCH], lastError: null }]),
    refreshLocal: async (): Promise<void> => {},
    setOpenLocalBranch: (branch: { repo: string; branch: string } | null): void => {
      localOpen = branch !== null;
    },
    subscribeLocalChanges: (): (() => void) => () => {},
  };
  const common = {
    store: watched,
    poller,
    clock,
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
  const app = createTestApp({ columns, rows: 30, view: stack.view, keys: stack.key });
  redraw = () => app.frame.redraw();
  store.track("acme/busy");
  // One Tracked Clone, so Search's clone offer and clone untrack confirm are reachable states.
  store.trackClone("acme/busy", "/tmp/busy-clone");
  await store.putRepo("acme/busy", listing());
  store.putItem("acme/busy", NUMBER, detail());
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
}

const STATES: readonly State[] = [
  { name: "Home", reach: [], headings: ["Home"] },
  { name: "the Repository view", reach: ["r"], headings: ["Repository view"] },
  { name: "the Item page's Overview", reach: ["enter"], headings: ["Item page"] },
  { name: "the Item page's History", reach: ["enter", "2"], headings: ["Item page", "History"] },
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
  },
  { name: "the Local branch page's History", reach: ["j", "enter", "2"], headings: ["Local branch page", "History"] },
  // The wide pages' left panes and rails, at 160 columns: each focus or hidden state draws its own
  // help, and the keys the doc names for it must be listed or do nothing.
  {
    name: "the Item page's History focused beside the Diff",
    reach: ["enter", "3", "2"],
    headings: ["Item page", "History"],
  },
  {
    name: "the Item page's Files focused",
    reach: ["enter", "4"],
    headings: ["Item page", "Diff", "Diff, tree focused", "Diff, diff focused", "Diff, on a box"],
  },
  { name: "the Item page with both left panes hidden", reach: ["enter", "H", "F"], headings: ["Item page"] },
  {
    name: "the Local branch page's Files focused",
    reach: ["j", "enter", "4"],
    headings: ["Local branch page", "Diff", "Diff, tree focused", "Diff, diff focused", "Diff, on a box"],
  },
  {
    name: "the Local branch page with both left panes hidden",
    reach: ["j", "enter", "H", "F"],
    headings: ["Local branch page", "Diff", "Diff, tree focused", "Diff, diff focused", "Diff, on a box"],
  },
  { name: "Search", reach: ["/"], headings: ["Search"] },
  // `ctrl-o` stops the frame on Home and starts pointing: the app's own box lists the keys that set
  // the rectangle, and the doc names them under `Debug pointing`.
  { name: "pointing over Home", reach: ["ctrl+o"], headings: ["Debug pointing"], help: POINT_HELP },
  // At 160 columns `tab` focuses Home's Preview, whose own keys the Home heading names.
  { name: "Home's focused Preview", reach: ["tab"], headings: ["Home"] },
  { name: "the Links list", reach: ["enter", "L"], headings: ["Links list"] },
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
  { name: "the Note composer", reach: ["enter", "3", "tab", "j", "j", "c"], headings: ["Note composer"] },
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

/**
 * What one screen in one state does wrong: the keys its doc headings name that neither the drawn
 * footer nor the `?` lists, and that answer anyway. The footer drops a hint that overruns the
 * terminal — the Repository view at 160 columns drops `w wrap` — so the two lists are read together.
 */
const problemsAt = async (columns: number, state: State, doc: Map<string, DocSection>): Promise<string[]> => {
  const tui = await build(columns);
  for (const step of state.reach) {
    if (typeof step === "string") tui.press(step);
    else tui.type(step.typed);
  }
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
  // Two widths each: one too narrow for a Preview, where the screens drop the keys that reach one,
  // and one wide enough that nothing is dropped or scrolled away.
  for (const columns of [PREVIEW_MIN_COLUMNS - 1, 160]) {
    for (const state of STATES) problems.push(...(await problemsAt(columns, state, doc)));
  }
  expect(problems).toEqual([]);
});
