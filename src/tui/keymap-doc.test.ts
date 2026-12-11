// The `?` overlay and docs/tui-keymap.md say the same keys, and the doc says so itself: it opens
// by claiming it matches the `help()` entries in `src/tui/`. Nothing checked that claim, so the keys
// one Build changed reached the help and the footer while the doc kept the old ones, and a Review
// found it three times. This is the check: a key a screen's help draws and the same-titled doc
// section does not name is a failing test that says which section and which key.

import { readFileSync } from "node:fs";

import { expect, test } from "bun:test";
import { createKeyReader, createTestApp } from "tui";

import { fakeClock } from "../fake-clock.ts";
import { openStore } from "../store/index.ts";
import { DIFF_SECTIONS } from "./diff-view.ts";
import { homeScreen } from "./home.ts";
import { itemScreen } from "./item-view.ts";
import { repoScreen } from "./repo-view.ts";
import { searchScreen } from "./search-screen.ts";
import type { HelpSection, Screen } from "./screen.ts";

const DOC = new URL("../../docs/tui-keymap.md", import.meta.url);

/** The keys one shortcut or one doc Key column names: `enter l`, `ctrl-a`/`ctrl-e` and
 * `` `enter`, `l` `` all break into the keys they stand for. */
const keys = (text: string): string[] =>
  text
    .replaceAll("`", "")
    .split(/[/,\s]+/)
    .filter((key) => key !== "");

/** One headed section of the doc: its title, the line the heading sits on, and every key its Key
 * column names. Only the first column counts, so an Action cell's prose adds no key. */
interface DocSection {
  title: string;
  line: number;
  keys: Set<string>;
}

const docSections = (): Map<string, DocSection> => {
  const sections = new Map<string, DocSection>();
  let current: DocSection | null = null;
  readFileSync(DOC, "utf8")
    .split("\n")
    .forEach((text, index) => {
      const heading = /^#{2,4} (.+)$/.exec(text);
      if (heading) {
        current = { title: heading[1]!.trim(), line: index + 1, keys: new Set() };
        sections.set(current.title, current);
        return;
      }
      const cell = /^\|([^|]*)\|/.exec(text)?.[1]?.trim();
      if (current === null || cell === undefined || cell === "Key" || /^-+$/.test(cell)) return;
      for (const key of keys(cell)) current.keys.add(key);
    });
  return sections;
};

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

/** The smallest real setup each screen needs: an in-memory store on a fake clock, and a poller and
 * a branch write that never reach GitHub (the setup `home.test.ts`, `repo-view.test.ts`,
 * `search-screen.test.ts` and `item-view.test.ts` each spell out). */
const drawnHelp = (): Drawn[] => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  const poller = {
    status: () => ({ repos: [], backedOffUntil: null }),
    refreshRepo: async (): Promise<void> => {},
    refreshMissing: (): void => {},
    refreshItem: async (): Promise<boolean> => false,
  };
  const deps = { store, poller, clock, open: () => {}, redraw: () => {} };
  const under: Screen = {
    breadcrumb: () => [],
    draw: () => null,
    key: () => false,
    hints: () => "",
    helpTitle: () => "",
    help: () => [],
  };
  const { frame } = createTestApp({ columns: 120, rows: 30, view: () => {}, keys: () => false });
  /** One key the terminal sends, read by the reader the app uses, so `2` is the key it is there. */
  const press = (screen: Screen, sent: string): void => {
    screen.key(createKeyReader().read(sent)[0]!, frame);
  };

  // The Item page draws a help table per tab, so `2` (the History tab) draws one the Overview does
  // not. The Diff tab draws the page's own sections and `DIFF_SECTIONS`, which the list below has
  // on their own, and the page for an Item GitHub says is not there adds no key to `Everywhere`.
  const page = itemScreen({ ...deps, updateBranch: async () => ({ status: "updated" }) }, "acme/busy", 7);
  const overview = page.help();
  press(page, "2");
  const history = page.help();

  // Home's `?` says only the keys an empty Home answers, which is `Everywhere` cut down to what
  // still works there. The doc's `Home` table is Home's own keys, so the check needs a Home with a
  // row to draw: a Tracked Repository nothing has fetched draws its header and its loading line.
  const watched = openStore(":memory:", clock);
  watched.track("acme/busy");

  return [
    { drawnOn: "Home's `?`", sections: homeScreen({ ...deps, store: watched, item: () => under }).help() },
    { drawnOn: "an empty Home's `?`", sections: homeScreen({ ...deps, item: () => under }).help() },
    { drawnOn: "the Repository view's `?`", sections: repoScreen({ ...deps, item: () => under, repo: "acme/busy" }).help() },
    { drawnOn: "the Item page's `?`", sections: overview },
    { drawnOn: "the Item page's History tab `?`", sections: history },
    { drawnOn: "the Item page's Diff tab `?`", sections: DIFF_SECTIONS },
    { drawnOn: "Search's `?`", sections: searchScreen({ ...deps, item: () => under }, under).help() },
  ];
};

/** Every section name the app draws, once: several screens draw one with the same heading, and the
 * doc's one table under it has to name what all of them draw. */
const drawnSections = (): Map<string, DrawnSection> => {
  const sections = new Map<string, DrawnSection>();
  for (const { drawnOn, sections: box } of drawnHelp()) {
    for (const section of box) {
      const seen = sections.get(section.name) ?? { screens: [], keys: [] };
      seen.screens.push(drawnOn);
      seen.keys.push(...section.entries.flatMap(([shortcut]) => keys(shortcut)));
      sections.set(section.name, seen);
    }
  }
  return sections;
};

test("the keymap doc names every key the `?` help draws", () => {
  const doc = docSections();
  // Every key the help draws and the doc does not, said the way the Build that changed it needs to
  // hear it: which section, which key, and the doc line to add it under.
  const absent = [...drawnSections()].flatMap(([name, { screens, keys: drawn }]) => {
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
