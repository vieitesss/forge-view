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
import { openStore } from "../store/index.ts";
import { screenStack } from "./app.ts";
import { homeScreen } from "./home.ts";
import { itemScreen } from "./item-view.ts";
import { docSections, keys, type DocSection } from "./keymap-doc.ts";
import { PREVIEW_MIN_COLUMNS } from "./preview.ts";
import { searchScreen } from "./search-screen.ts";
import type { Screen } from "./screen.ts";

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
  links: [],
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
  /** The screen on top now: what the frame draws, and what its `?` draws. */
  top: () => Screen;
  /** Draws now and answers the screen as lines of text. */
  screen: () => string[];
  /** Presses one key through the app, and draws what it left. */
  press: (shortcut: string) => void;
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
  const poller = {
    status: () => ({ repos: [], backedOffUntil: null }),
    refreshRepo: async (): Promise<void> => {},
    refreshMissing: (): void => {},
    refreshItem: async (): Promise<boolean> => false,
  };
  const common = { store: watched, poller, clock, open: (): void => {}, redraw: (): void => redraw() };
  const page = (repo: string, number: number): Screen =>
    itemScreen({ ...common, updateBranch: async () => ({ status: "updated" }) }, repo, number);
  const stack = screenStack(homeScreen({ ...common, item: page }), {
    quit: (): void => {},
    clock,
    redraw: (): void => redraw(),
    search: (under) => searchScreen({ ...common, item: page }, under),
    // Debug mode, since pointing is a state of its own: its box is the one the doc's `Debug pointing`
    // heading names, and nothing here saves a comment.
    debug: { sink: (): void => {}, settings: (): Record<string, string> => ({}) },
  });
  const app = createTestApp({ columns, rows: 30, view: stack.view, keys: stack.key });
  redraw = () => app.frame.redraw();
  store.track("acme/busy");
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
    top: () => stack.screens().at(-1)!,
    screen,
    press: (shortcut) => {
      app.press(shortcut);
      screen();
    },
  };
};

/** One screen in one state: the keys that reach it from Home through the app's key path, and the
 * docs/tui-keymap.md headings whose keys its frame has to list. The Item page is one doc heading and
 * a heading per tab it draws. */
interface State {
  name: string;
  reach: readonly string[];
  headings: readonly string[];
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
  { name: "Search", reach: ["/"], headings: ["Search"] },
  // `ctrl-o` stops the frame on Home and starts pointing: the app's own box lists the keys that set
  // the rectangle, and the doc names them under `Debug pointing`.
  { name: "pointing over Home", reach: ["ctrl+o"], headings: ["Debug pointing"] },
];

/** The keys that leave a screen by design: the doc's own words keep them out of what a screen
 * offers — `q`, `esc` and `ctrl-c` take the owner away from it, and `?` closes the box it opened —
 * so a screen answering one is not a key its frame has to list. */
const LEAVES: ReadonlySet<string> = new Set(["q", "esc", "ctrl-c", "?"]);

/** The name `tui` sends for the arrow keys, which the doc spells as the glyphs the terminal draws. */
const ARROWS: Record<string, string> = { "←": "left", "→": "right", "↑": "up", "↓": "down" };

/** The keys the doc spells by their name rather than by the character they send. */
const NAMED: ReadonlySet<string> = new Set(["tab", "enter", "space", "home", "end", "backspace", "delete"]);

/** The shortcut `tui` presses for one key the doc names, or null for one no keystroke sends: a chord
 * like `gg` or `gd`, the mouse dragging the divider, or the prose rows `letters` and `paste`. */
const shortcutOf = (key: string): string | null => {
  const arrow = ARROWS[key];
  if (arrow !== undefined) return arrow;
  if (NAMED.has(key)) return key;
  // A modifier chord, a letter or digit, or the one symbol the key sends: `ctrl-a`, `G`, `]`, `/`.
  return /^(?:(?:ctrl|alt)-[a-z]|[A-Za-z0-9]|[^\sa-zA-Z0-9])$/.test(key) ? key : null;
};

/**
 * What one screen in one state does wrong: the keys its doc headings name that neither the drawn
 * footer nor the `?` lists, and that answer anyway. The footer drops a hint that overruns the
 * terminal — the Repository view at 160 columns drops `w wrap` — so the two lists are read together.
 */
const problemsAt = async (columns: number, state: State, doc: Map<string, DocSection>): Promise<string[]> => {
  const tui = await build(columns);
  for (const shortcut of state.reach) tui.press(shortcut);
  const drawn = tui.screen();
  // The footer as the app drew it in the frame's last row, and the tables the `?` box draws, read
  // section by section: `help()` is that box's content, and what `keymap-doc.test.ts` holds to the
  // doc's own headings.
  const listed = new Set([
    ...keys(drawn.at(-1) ?? ""),
    ...tui
      .top()
      .help()
      .flatMap((section) => section.entries.flatMap(([shortcut]) => keys(shortcut))),
  ]);
  const where = `${state.name} at ${columns} columns`;
  const problems: string[] = [];
  for (const heading of state.headings) {
    const section = doc.get(heading);
    if (section === undefined) {
      problems.push(`docs/tui-keymap.md has no heading "${heading}" to check ${where} against`);
      continue;
    }
    for (const key of section.named) {
      const shortcut = shortcutOf(key);
      if (listed.has(key) || LEAVES.has(key) || shortcut === null) continue;
      const before = tui.screen().join("\n");
      tui.settings.length = 0;
      tui.press(shortcut);
      const after = tui.screen().join("\n");
      const wrote = tui.settings.join(", ");
      if (after === before && wrote === "") continue;
      problems.push(
        `docs/tui-keymap.md:${section.line} "${heading}" names \`${key}\`, and ${where} lists it in ` +
          `neither the footer nor \`?\`: ${wrote === "" ? "pressing it drew another frame" : `pressing it wrote ${wrote}`}`,
      );
    }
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
