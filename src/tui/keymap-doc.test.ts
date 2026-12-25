// The `?` overlay and docs/tui-keymap.md say the same keys, and the doc says so itself: it opens
// by claiming it matches the `help()` entries in `src/tui/`. This is the check: a key a screen's
// help draws and the same-titled doc section does not name is a failing test that says which
// section and which key. It also holds every Screen to having a `?` of its own and a whole-screen
// snapshot.

import { expect, test } from "bun:test";
import { createKeyReader, createTestApp, split } from "tui";

import { fakeClock } from "../fake-clock.ts";
import { ago, pr as listedPR } from "../fixtures.ts";
import { openStore } from "../store/index.ts";
import { DIFF_SECTIONS } from "./diff-view.ts";
import { POINT_HELP } from "./debug.ts";
import type { ScreenEncoding } from "./encode.ts";
import { homeScreen } from "./home.ts";
import { itemScreen } from "./item-view.ts";
import { docSections, keys } from "./keymap-doc.ts";
import { openLocalBranch } from "./local-view.ts";
import { repoScreen } from "./repo-view.ts";
import { searchScreen } from "./search-screen.ts";
import { EVERYWHERE, type HelpSection, type Screen } from "./screen.ts";
import { WIDE_COLUMNS } from "./wide-page.ts";

/** One In-flight PR: enough for a list screen to draw the Preview beside it, which is what makes
 * Home and the Repository view name the Preview's keys in `?`. */
const pr = (number: number) => listedPR("acme/busy", number, { updatedAt: ago(0), body: "" });

/** A screen's `?` and where it was drawn: its box is the title, its sections the tables. */
interface Drawn {
  drawnOn: string;
  sections: readonly HelpSection[];
}

/** One section name as the app draws it: the screens whose `?` draws it, and the keys they name. */
interface DrawnSection {
  screens: string[];
  keys: string[];
}

/** The kinds of Screen the app has, so a table keyed by them does not compile without a new one. */
type ScreenKind = ScreenEncoding["stack"]["s"];

/** The smallest real setup each screen needs: an in-memory store on a fake clock holding one Item,
 * and a poller and a branch write that never reach GitHub (the setup `home.test.ts`,
 * `repo-view.test.ts`, `search-screen.test.ts` and `item-view.test.ts` each spell out). */
const drawnHelp = async (): Promise<{ screens: Record<ScreenKind, Screen>; boxes: Drawn[] }> => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  await store.putRepo("acme/busy", {
    repo: "acme/busy",
    url: "https://github.com/acme/busy",
    openPRs: [pr(7)],
    openIssues: [],
    closedPRsLast30Days: [],
    closedLast30Days: [],
  });
  const poller = {
    status: () => ({ repos: [], backedOffUntil: null }),
    refreshRepo: async (): Promise<void> => {},
    refreshMissing: (): void => {},
    backOff: (): void => {},
    refreshItem: async (): Promise<boolean> => false,
    localStatus: () => [],
    refreshLocal: async (): Promise<void> => {},
    watchLocalBranch: () => () => {},
    subscribeLocalChanges: (): (() => void) => () => {},
  };
  const deps = {
    store,
    poller,
    clock,
    open: () => {},
    redraw: () => {},
    githubTransport: async (request: { path: string }) => ({
      status: request.path === "graphql" ? 200 : 404,
      body: request.path === "graphql" ? JSON.stringify({ data: { repository: { defaultBranchRef: null } } }) : "",
      stderr: "",
      headers: {},
    }),
  };
  const under: Screen = {
    breadcrumb: () => [],
    draw: () => null,
    key: () => false,
    hints: () => "",
    encode: () => ({ stack: { s: "home" }, panes: [] }),
    helpTitle: () => "",
    help: () => [],
  };
  const { frame } = createTestApp({ columns: 120, rows: 30, view: () => {}, keys: () => false });
  /** One key the terminal sends, read by the reader the app uses, so `2` is the key it is there. */
  const press = (screen: Screen, sent: string): void => {
    screen.key(createKeyReader().read(sent)[0]!, frame);
  };
  // The body the app draws a screen into: the frame less its top bar, rule and footer. A list screen
  // says whether it drew the Preview beside its rows as it draws them, so Home and the Repository
  // view say which keys that Preview answers only after a frame.
  const body = split(frame.rect, "rows", [1, -1, 1, 1])[1]!;
  const home = homeScreen({ ...deps, item: () => under, localBranch: () => under });
  const repo = repoScreen({ ...deps, item: () => under, repo: "acme/busy" });
  home.draw(frame, body);
  repo.draw(frame, body);

  // The Item page draws a help table per tab, so `2` (the History tab) draws one the Overview does
  // not. The Diff tab draws the page's own sections and `DIFF_SECTIONS`, which the list below has
  // on their own, and the page for an Item GitHub says is not there adds no key to `Everywhere`.
  const page = itemScreen({ ...deps, updateBranch: async () => ({ status: "updated" }) }, "acme/busy", 7);
  const overview = page.help();
  press(page, "2");
  const history = page.help();

  // The Local branch page draws a help table per tab too, and names more keys once it has two columns.
  const local = openLocalBranch(deps, "acme/busy", "feature");
  const localDiff = local.help();
  press(local, "2");
  const localHistory = local.help();
  const wide = createTestApp({ columns: WIDE_COLUMNS, rows: 30, view: () => {}, keys: () => false }).frame;
  local.draw(wide, split(wide.rect, "rows", [1, -1, 1, 1])[1]!);
  const localWide = local.help();

  const search = searchScreen({ ...deps, item: () => under, localBranch: () => under }, under);

  // Home's `?` says only the keys an empty Home answers, which is `Everywhere` cut down to what
  // still works there. The doc's `Home` table is Home's own keys, so the check reads both: the Home
  // above, whose In-flight PR gives it a row to draw, and a Home with nothing tracked at all.
  const boxes = [
    { drawnOn: "Home's `?`", sections: home.help() },
    {
      drawnOn: "an empty Home's `?`",
      sections: homeScreen({ ...deps, store: openStore(":memory:", clock), item: () => under, localBranch: () => under }).help(),
    },
    { drawnOn: "the Repository view's `?`", sections: repo.help() },
    { drawnOn: "the Item page's `?`", sections: overview },
    { drawnOn: "the Item page's History tab `?`", sections: history },
    { drawnOn: "the Item page's Diff tab `?`", sections: DIFF_SECTIONS },
    { drawnOn: "the Local branch page's Diff tab `?`", sections: localDiff },
    { drawnOn: "the Local branch page's History tab `?`", sections: localHistory },
    { drawnOn: "the wide Local branch page's `?`", sections: localWide },
    { drawnOn: "Search's `?`", sections: search.help() },
    // Pointing is the app's own box, not a screen's: it draws the keys that set the rectangle over
    // the frame the comment froze, and the doc's table is the one under its heading.
    { drawnOn: "the pointing `?`", sections: POINT_HELP },
  ];
  return { screens: { home, repo, item: page, local, search }, boxes };
};

/** Every section name the app draws, once: several screens draw one with the same heading, and the
 * doc's one table under it has to name what all of them draw. */
const drawnSections = async (): Promise<Map<string, DrawnSection>> => {
  const sections = new Map<string, DrawnSection>();
  for (const { drawnOn, sections: box } of (await drawnHelp()).boxes) {
    for (const section of box) {
      const seen = sections.get(section.name) ?? { screens: [], keys: [] };
      seen.screens.push(drawnOn);
      seen.keys.push(...section.entries.flatMap(([shortcut]) => keys(shortcut)));
      sections.set(section.name, seen);
    }
  }
  return sections;
};

test("the keymap doc names every key the `?` help draws", async () => {
  const doc = docSections();
  // Every key the help draws and the doc does not, said the way the Build that changed it needs to
  // hear it: which section, which key, and the doc line to add it under.
  const absent = [...(await drawnSections())].flatMap(([name, { screens, keys: drawn }]) => {
    const named = doc.get(name);
    const who = screens.join(", ");
    if (named === undefined) return [`docs/tui-keymap.md has no heading that names the "${name}" section ${who} draw`];
    const missing = [...new Set(drawn.filter((key) => !named.keys.has(key)))];
    if (missing.length === 0) return [];
    const them = missing.map((key) => `\`${key}\``).join(", ");
    return [
      `docs/tui-keymap.md:${named.line} "${name}" does not name ${them}; that Key column is what \`?\` draws under the heading. Drawn by: ${who}`,
    ];
  });
  expect(absent).toEqual([]);
});

/** Where each Screen's whole-screen snapshot is: the test file, and the title of the test. */
const SNAPSHOTS: Record<ScreenKind, { file: string; title: string }> = {
  home: { file: "home.test.ts", title: "Home draws the whole screen" },
  repo: { file: "repo-view.test.ts", title: "a repository view draws the whole screen" },
  item: { file: "item-view-diff.test.ts", title: "a PR's Diff tab draws the whole screen" },
  local: { file: "local-view.test.ts", title: "the Local branch page draws the whole screen" },
  search: { file: "search-screen.test.ts", title: "Search draws the whole screen over Home" },
};

/** Whether `source` has a test titled `title` that holds a frame to an inline snapshot with text in it. */
const holdsSnapshot = (source: string, title: string): boolean => {
  const [, body] = source.split(`\ntest(${JSON.stringify(title)}`);
  return body !== undefined && /toMatchInlineSnapshot\(`\s*[^\s`]/.test(body.split("\ntest(")[0]!);
};

test("every Screen has `?` rows of its own and a whole-screen snapshot", async () => {
  const problems: string[] = [];
  for (const [kind, screen] of Object.entries((await drawnHelp()).screens)) {
    if (screen.encode().stack.s !== kind) problems.push(`the "${kind}" Screen encodes itself as "${screen.encode().stack.s}"`);
    const own = screen.help().filter((section) => section.name !== EVERYWHERE && section.entries.length > 0);
    if (own.length === 0) problems.push(`the "${kind}" Screen's help() has no row besides \`${EVERYWHERE}\``);
  }
  for (const [kind, { file, title }] of Object.entries(SNAPSHOTS)) {
    const source = await Bun.file(new URL(file, import.meta.url)).text();
    if (!holdsSnapshot(source, title)) problems.push(`the "${kind}" Screen has no inline snapshot in src/tui/${file}, test "${title}"`);
  }
  expect(problems).toEqual([]);
});
