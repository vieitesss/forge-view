import { expect, test } from "bun:test";
import { createKeyReader, createTestApp, text, type Frame, type Key } from "tui";

import { EPOCH } from "../fake-clock.ts";
import { search, type SearchIndex, type SearchItem } from "../search.ts";
import { NF } from "./icons.ts";
import { coverPanes } from "./chrome.ts";
import { LIGHT } from "./palette.ts";
import { EMPTY_SEARCH, draw, footer, key, mouse, type SearchDrawn, type SearchIntent, type SearchState } from "./search-view.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** The fake clock's now, and a listing written that long before it. */
const NOW = EPOCH;
const before = (ms: number): string => new Date(NOW - ms).toISOString();

const item = (repo: string, number: number, kind: SearchItem["kind"], title: string, updatedAt: string): SearchItem => ({
  repo,
  number,
  kind,
  title,
  state: "OPEN",
  isDraft: false,
  updatedAt,
});

/** The sketch's search: three PRs and two issues in `firestartr`, and one other repository. */
const index: SearchIndex = {
  repos: ["firestartr-pro/firestartr", "firestartr-pro/provisioner-charts"],
  clones: [],
  counts: { "firestartr-pro/provisioner-charts": { openPRs: 3, openIssues: 7 } },
  items: [
    item("firestartr-pro/firestartr", 314, "pr", "feat(provisioner): retry GitHub App token refresh on 401", before(2 * HOUR)),
    item("firestartr-pro/firestartr", 316, "pr", "fix(provisioner): log token expiry in UTC", before(DAY)),
    item("firestartr-pro/firestartr", 311, "pr", "refactor(provisioner): move GitHub App auth into its own module", before(3 * DAY)),
    item("firestartr-pro/firestartr", 298, "issue", "Provisioner fails with 401 after the GitHub App token expires", before(2 * DAY)),
    item("firestartr-pro/firestartr", 280, "issue", "Epic: provisioner reliability", before(7 * DAY)),
  ],
};

/** The same search, where the front end holds the first PR's three flags and nothing else's. */
const flagged: SearchIndex = {
  ...index,
  items: index.items.map((each) =>
    each.number === 314
      ? { ...each, flags: { reviewDecision: "APPROVED", checks: "FAILURE", copilot: { verdict: "yellow", pending: false } } }
      : each,
  ),
};

/** The same search, with one Local branch whose repository is tracked. */
const withBranch: SearchIndex = {
  ...index,
  localBranches: [{ repo: "firestartr-pro/provisioner-charts", branch: "provisioner-candidate" }],
};

interface Overlay {
  app: ReturnType<typeof createTestApp>;
  state: () => SearchState;
  /** The last intent a key returned, null when it asked for nothing. */
  intent: () => SearchIntent | null;
  press: (shortcut: string) => void;
  lines: () => string[];
  /** The line the words are on, or -1. */
  at: (words: string) => number;
}

/**
 * Search over the sketch's index on a test app: the screen's own loop, where a key and the frame
 * after it both read the groups of the query as it stands.
 */
const overlay = (query = "", of: SearchIndex = index, rows = 16, columns = 130): Overlay => {
  // A query the search opens on was typed to its end, so its caret sits there.
  let state: SearchState = { ...EMPTY_SEARCH, query, caret: query.length };
  let intent: SearchIntent | null = null;
  const groups = () => search(of, state.query);
  const app = createTestApp({
    columns,
    rows,
    // The overlay's box takes the keys, and the pass says so before the panes under it draw.
    view: (frame: Frame) => {
      coverPanes(frame);
      draw(frame, frame.rect, frame.rect, state, groups(), NOW);
    },
    keys: (pressed: Key) => {
      const next = key(state, pressed, groups());
      state = next.state;
      intent = next.intent;
      return true;
    },
  });
  const lines = (): string[] => {
    app.settle();
    return app.screen();
  };
  return {
    app,
    state: () => state,
    intent: () => intent,
    press: (shortcut) => {
      app.press(shortcut);
      app.settle();
    },
    lines,
    at: (words) => lines().findIndex((line) => line.includes(words)),
  };
};

/** The footer the screen draws for the state Search is in now. */
const footerOf = (query: string, of: SearchIndex = index): string => footer({ ...EMPTY_SEARCH, query }, search(of, query));

test("the box is a floating box: Search on the top border's left, the count on its right", () => {
  const shown = overlay("provisioner");
  const lines = shown.lines();
  const row = lines[0] ?? "";
  const left = row.indexOf("┏");
  const right = row.lastIndexOf("┓");

  // Heavy corners and sides, as the box that holds the keys draws, and both of its border's ends
  // named: the title in the accent tone, the count in the muted one, as the `?` box and the Links
  // box say theirs.
  expect(left).toBeGreaterThanOrEqual(0);
  expect(row).toContain("┏  Search  ");
  expect(row.slice(row.indexOf("6 results") + "6 results".length)).toBe(" ┓");
  expect(row[right]).toBe("┓");
  expect(shown.app.cell(row.indexOf("Search"), 0).fg).toBe(6);
  expect(shown.app.cell(row.indexOf("Search"), 0).bold).toBe(true);
  expect(shown.app.cell(row.indexOf("6 results"), 0).dim).toBe(true);
  const bottom = lines.find((line, y) => y > 0 && line.includes("┗")) ?? "";
  expect(bottom[left]).toBe("┗");
  expect(bottom[right]).toBe("┛");
  // The query row keeps the input and its caret; the count is not on it.
  expect(lines[1]).toContain("/ provisioner▉");
  expect(lines[1]).not.toContain("results");
});

test("a box too short for every result says what lies past it on its bottom border", () => {
  const shown = overlay("provisioner", index, 9);
  shown.press("tab");
  shown.press("G");

  const lines = shown.lines();
  const bottom = lines.find((line, y) => y > 0 && line.includes("┗")) ?? "";
  expect(bottom).toMatch(/↑ \d+ more lines/);
  // The mark is muted, and sits inside the border's ends rather than over them.
  expect(shown.app.cell(bottom.indexOf("↑"), lines.indexOf(bottom)).dim).toBe(true);
  expect(bottom.trimEnd().endsWith("┛")).toBe(true);
});

test("the query's results are grouped, each group with its count", () => {
  const shown = overlay("provisioner");
  const lines = shown.lines();

  expect(shown.at("/ provisioner")).toBe(1);
  // The count sits on the box's top border, not in the query row.
  expect(lines[0]).toContain("6 results");
  expect(lines[1]).not.toContain("results");
  expect(shown.at("Pull requests")).toBeGreaterThan(0);
  expect(lines[shown.at("Pull requests")]).toContain("3");
  expect(lines[shown.at("Issues")]).toContain("2");
  expect(lines[shown.at("Tracked Repositories")]).toContain("1");
  // The picker's order: pull requests, then issues, then the repositories.
  expect(shown.at("Pull requests")).toBeLessThan(shown.at("Issues"));
  expect(shown.at("Issues")).toBeLessThan(shown.at("Tracked Repositories"));
});

test("Search finds a Local branch by part of its name, below repositories, with branch and repository on the row", () => {
  const found = overlay("candidate", withBranch);
  const lines = found.lines();
  expect(lines[0]).toContain("1 result");
  expect(lines[found.at("Local branches")]).toContain("1");
  const row = lines[found.at("provisioner-candidate")] ?? "";
  expect(row).toContain("firestartr-pro/provisioner-charts");

  const many = overlay("provisioner", withBranch, 30);
  expect(many.at("Local branches")).toBeGreaterThan(many.at("Tracked Repositories"));
  expect(many.lines()[many.at("provisioner-candidate")] ?? "").toContain("firestartr-pro/provisioner-charts");
});

test("the cursor sits in the cell right after the last typed character", () => {
  const typed = overlay("345");
  const line = typed.lines()[typed.at("/ 345")] ?? "";

  // `/ 345▉`: the prompt, one space, what is typed, then the cursor in the cell after it.
  expect(line).toContain("/ 345▉");
  expect(line.indexOf("▉")).toBe(line.indexOf("/ 345") + 5);

  // With nothing typed the cursor is the cell right after the prompt's one space.
  const blank = overlay("");
  const empty = blank.lines()[blank.at("/")] ?? "";

  expect(empty).toContain("/ ▉");
  expect(empty.indexOf("▉")).toBe(empty.indexOf("/") + 2);
});

test("an Item row is its short repository and number, its title, and its age", () => {
  const line = overlay("provisioner").lines()[overlay("provisioner").at("firestartr#314")] ?? "";

  expect(line).toContain("firestartr#314");
  expect(line).toContain("feat(provisioner): retry GitHub App token refresh on 401");
  expect(line).toContain("2h ago");
});

test("a Tracked Repository row says how much open work the repository holds", () => {
  const text = overlay("provisioner").lines().join("\n");

  expect(text).toContain("firestartr-pro/provisioner-charts");
  expect(text).toContain("3 open PRs · 7 open issues");
});

test("the cursor moves down the rows and crosses from one group into the next", () => {
  const shown = overlay("provisioner");
  // Rows top to bottom: 314, 316, 311, then the issues, then the repository.
  shown.press("down");
  shown.press("down");
  shown.press("down");
  expect(shown.state().cursor).toBe(3);
  expect(footer(shown.state(), search(index, shown.state().query))).toContain("enter open firestartr#298");

  shown.press("down");
  shown.press("down");
  shown.press("down");
  expect(shown.state().cursor).toBe(5);
  expect(footer(shown.state(), search(index, shown.state().query))).toContain("enter open firestartr-pro/provisioner-charts");

  // Past the last row the cursor stays on it; above the first it stays on that.
  for (let i = 0; i < 4; i++) shown.press("down");
  expect(shown.state().cursor).toBe(5);
  for (let i = 0; i < 9; i++) shown.press("up");
  expect(shown.state().cursor).toBe(0);
});

test("the footer names what enter does for an Item row, and the keys that reach the ends", () => {
  expect(footerOf("provisioner")).toBe(
    "Search: type to filter · ctrl-n/ctrl-p move · ctrl-t/ctrl-g ends · enter open firestartr#314 · tab focus results · esc close",
  );
});

test("the footer names the offer to track, and says so on the query row", () => {
  const shown = overlay("firestartr-pro/cli");

  expect(footerOf("firestartr-pro/cli")).toBe(
    "Search: type to filter · enter track firestartr-pro/cli and open its repo view · tab focus results · esc close",
  );
  expect(shown.lines()[0]).toContain("not tracked");
  expect(shown.lines()[1]).not.toContain("not tracked");
  expect(shown.at("firestartr-pro/cli is not a Tracked Repository, so Search has no Items from it.")).toBeGreaterThan(1);
  expect(shown.at("Track firestartr-pro/cli")).toBeGreaterThan(1);
  expect(shown.lines().join("\n")).toContain("Tracking adds it to the Allowlist, fetches its Items and opens its repo view.");
});

test("a path query offers to track its clone, or says it is tracked, and enter asks for that", () => {
  const offer = overlay("/code/other");
  expect(footerOf("/code/other")).toBe(
    "Search: type to filter · enter track clone /code/other · tab focus results · esc close",
  );
  expect(offer.lines()[0]).toContain("not tracked");
  expect(offer.lines().join("\n")).toContain("Track this clone /code/other");
  offer.press("enter");
  expect(offer.intent()).toEqual({ trackClone: "/code/other" });

  const tracked = overlay("/code/widgets", { ...index, clones: ["/code/widgets"] });
  expect(tracked.lines()[0]).toContain("tracked");
  expect(tracked.lines().join("\n")).toContain("Tracked clone /code/widgets");
  tracked.press("enter");
  expect(tracked.intent()).toEqual({ trackedClone: "/code/widgets" });
});

test("with the results focused, x on a tracked clone row asks to untrack that clone only", () => {
  const tracked = overlay("/code/widgets", { ...index, clones: ["/code/widgets"] });
  tracked.press("tab");
  tracked.press("x");
  expect(tracked.intent()).toEqual({ untrackClone: "/code/widgets" });

  // The offer to track a clone has nothing to untrack yet.
  const offer = overlay("/code/other");
  offer.press("tab");
  offer.press("x");
  expect(offer.intent()).toBeNull();
});

test("typing letters fills the query, and ctrl-w and ctrl-u take it back", () => {
  const shown = overlay("");
  shown.app.type("token refresh");
  expect(shown.state().query).toBe("token refresh");

  // A word at a time: the word goes, and the space it followed stays for the next press to take.
  shown.press("ctrl+w");
  expect(shown.state().query).toBe("token ");
  shown.press("ctrl+w");
  expect(shown.state().query).toBe("");

  shown.app.type("provisioner charts");
  shown.press("ctrl+u");
  expect(shown.state().query).toBe("");
});

test("left and right move the caret in the query, and a letter lands where it is", () => {
  const shown = overlay("provisioner");

  shown.press("left");
  shown.press("left");
  expect(shown.state().caret).toBe(9);

  shown.app.type("x");
  expect(shown.state().query).toBe("provisionxer");
  expect(shown.state().caret).toBe(10);
  // The caret sits on the cell the next letter goes in, and the letter it stands before keeps its
  // own cell, in inverse video: the query shows every character it holds.
  expect(shown.lines()[1]).toContain("/ provisionxer");
  const row = shown.lines()[1] ?? "";
  expect(shown.app.cell(row.indexOf("/ provisionxer") + 12, 1).inverse).toBe(true);

  shown.press("right");
  shown.press("right");
  expect(shown.state().caret).toBe(12);
  // The query's ends stop the caret: there is nothing before the first character or past the last.
  shown.press("right");
  expect(shown.state().caret).toBe(12);
});

test("alt with the arrows jumps a word at a time, and home and end go to the ends", () => {
  const shown = overlay("token refresh on 401");

  shown.press("alt+left");
  expect(shown.state().caret).toBe(17);
  shown.press("alt+left");
  expect(shown.state().caret).toBe(14);
  shown.press("alt+left");
  expect(shown.state().caret).toBe(6);
  shown.press("alt+right");
  expect(shown.state().caret).toBe(13);

  shown.press("home");
  expect(shown.state().caret).toBe(0);
  shown.press("end");
  expect(shown.state().caret).toBe(20);
});

test("a query wider than the row keeps the caret's cell on screen, and home goes back to its start", () => {
  const query = "alpha beta gamma delta epsilon zeta eta theta iota";
  const shown = overlay(query, index, 16, 40);
  const row = (): string => shown.lines()[1] ?? "";
  /** Whether the cell `text` starts at on the query row is the one the caret drew. */
  const inversed = (text: string): boolean => {
    const at = shown.app.find(text);
    return at !== null && shown.app.cell(at.x, at.y).inverse;
  };

  // The caret is on the row, past the query's last character, with the query scrolled under it.
  expect(row().indexOf("▉")).toBeGreaterThan(0);
  expect(row()).toContain("theta iota▉");
  // What the row scrolled past is not drawn: the caret never runs off the row's own edge.
  expect(row()).not.toContain("alpha");
  expect(shown.app.cell(row().indexOf("▉"), 1).text).toBe("▉");

  // A caret moved one character left stays where the row shows it, on the letter it stands before.
  shown.press("left");
  expect(row()).toContain("theta iota");
  expect(row()).not.toContain("▉");
  expect(inversed("iota")).toBe(false);
  expect(shown.app.cell((shown.app.find("theta iota")?.x ?? 0) + 9, 1).inverse).toBe(true);

  // Home brings the query's start back, and the caret with it.
  shown.press("home");
  expect(row()).toContain("/ alpha beta gamma");
  expect(inversed("alpha")).toBe(true);
});

test("the results keep their cursor while the caret moves, and a new value resets it", () => {
  const shown = overlay("provisioner");
  shown.press("ctrl+g");
  expect(shown.state().cursor).toBe(5);

  shown.press("left");
  shown.press("alt+left");
  shown.press("home");
  expect(shown.state()).toMatchObject({ cursor: 5, caret: 0 });

  // A letter is a new query: the results start again from their first row.
  shown.app.type("f");
  expect(shown.state()).toMatchObject({ cursor: 0, top: 0, query: "fprovisioner" });
});

test("the caret draws the character under it in inverse video, and the block only past the end", () => {
  const shown = overlay("abc界d", index, 16, 60);
  const row = (): string => shown.lines()[1] ?? "";
  /** The query row's cells from the query's first character on, as each is drawn. */
  const drawn = (): { text: string; inverse: boolean }[] => {
    const at = shown.app.find("/ abc界d");
    if (at === null) throw new Error("the query row does not draw the whole query");
    return Array.from({ length: 6 }, (_, step) => shown.app.cell(at.x + 2 + step, at.y)).map((cell) => ({
      text: cell.text,
      inverse: cell.inverse,
    }));
  };

  // Past the end of the query the caret has a cell of its own: the block, after the last character.
  expect(row()).toContain("/ abc界d▉");

  // One left: the caret stands on `d`, which keeps its cell, drawn in inverse video.
  shown.press("left");
  expect(row()).toContain("/ abc界d");
  expect(row()).not.toContain("▉");
  expect(drawn()[5]).toEqual({ text: "d", inverse: true });

  // One more: the caret stands on the wide `界`, which keeps both of its cells, in inverse video.
  shown.press("left");
  expect(drawn()[3]).toEqual({ text: "界", inverse: true });
  expect(drawn()[4]).toEqual({ text: "", inverse: true });

  // One more: the caret stands on `c`, and nothing else on the row is inverse.
  shown.press("left");
  expect(row()).toContain("/ abc界d");
  expect(drawn().filter((cell) => cell.inverse)).toEqual([{ text: "c", inverse: true }]);
});

test("ctrl-w deletes the word before the caret while the results have the keys", () => {
  const shown = overlay("token refresh");
  shown.press("tab");
  expect(shown.state().focus).toBe("results");

  // The word before the caret goes in either focus, as it did before the caret moved into the
  // query: the results have no key of their own for it.
  shown.press("ctrl+w");
  expect(shown.state()).toMatchObject({ query: "token ", caret: 6 });

  // `alt-backspace` is the same word-delete, as the keymap names the two together.
  shown.press("alt+backspace");
  expect(shown.state()).toMatchObject({ query: "", caret: 0 });

  // The rest of the results' keys are the results': a letter is still a key, not a letter.
  shown.app.type("j");
  expect(shown.state().query).toBe("");
});

test("a terminal that sends Backspace as the byte 0x08 still deletes, a word of it with alt", () => {
  const typed = (query: string, bytes: string): string => {
    const state = { ...EMPTY_SEARCH, query, caret: query.length };
    return key(state, createKeyReader().read(bytes)[0]!, search(index, query)).state.query;
  };

  expect(typed("token refresh", "\x08")).toBe("token refres");
  expect(typed("token refresh", "\x1b\x08")).toBe("token ");
});

test("backspace deletes before the caret, not at the end of the query", () => {
  const shown = overlay("token refresh");
  shown.press("alt+left");
  expect(shown.state().caret).toBe(6);

  shown.press("backspace");
  expect(shown.state().query).toBe("tokenrefresh");
  expect(shown.state().caret).toBe(5);

  // A word at a time too: alt+backspace removes the word before the caret.
  shown.press("alt+backspace");
  expect(shown.state().query).toBe("refresh");
  expect(shown.state().caret).toBe(0);
});

test("tab moves focus to the results, where j and k move and / returns to the query", () => {
  const shown = overlay("provisioner");
  expect(shown.state().focus).toBe("query");

  shown.press("tab");
  expect(shown.state().focus).toBe("results");

  shown.press("shift+tab");
  expect(shown.state().focus).toBe("query");
  shown.press("tab");
  expect(shown.state().focus).toBe("results");

  // In the results a letter is a key, not a letter: the query does not grow.
  shown.press("j");
  expect(shown.state().query).toBe("provisioner");
  expect(shown.state().cursor).toBe(1);
  shown.press("k");
  expect(shown.state().cursor).toBe(0);

  shown.press("/");
  expect(shown.state().focus).toBe("query");
  shown.app.type("x");
  expect(shown.state().query).toBe("provisionerx");
});

test("enter opens the Item under the cursor", () => {
  const shown = overlay("provisioner");
  shown.press("enter");

  expect(shown.intent()).toEqual({ open: { repo: "firestartr-pro/firestartr", number: 314 } });
});

test("enter opens the Tracked Repository under the cursor", () => {
  const shown = overlay("provisioner");
  for (let i = 0; i < 6; i++) shown.press("down");
  shown.press("enter");

  expect(shown.intent()).toEqual({ openRepo: "firestartr-pro/provisioner-charts" });
});

test("enter opens the Local branch under the cursor", () => {
  const shown = overlay("candidate", withBranch);
  expect(footerOf("candidate", withBranch)).toContain("enter open firestartr-pro/provisioner-charts provisioner-candidate");
  shown.press("enter");

  expect(shown.intent()).toEqual({ openLocal: { repo: "firestartr-pro/provisioner-charts", branch: "provisioner-candidate" } });
});

test("enter on the offer to track asks to track that repository", () => {
  const shown = overlay("firestartr-pro/cli");
  shown.press("enter");

  expect(shown.intent()).toEqual({ track: "firestartr-pro/cli" });
});

test("with the results focused, p pins an issue and x untracks its repository", () => {
  const shown = overlay("provisioner");
  shown.press("tab");
  for (let i = 0; i < 3; i++) shown.press("j");
  shown.press("p");
  expect(shown.intent()).toEqual({ pin: { repo: "firestartr-pro/firestartr", number: 298 } });

  // A PR is no Pinned Issue, so p asks for nothing on one.
  shown.press("k");
  shown.press("p");
  expect(shown.intent()).toBeNull();

  shown.press("x");
  expect(shown.intent()).toEqual({ untrack: "firestartr-pro/firestartr" });
});

test("with the results focused, o browses the row on GitHub and y copies its link", () => {
  const shown = overlay("provisioner");
  shown.press("tab");
  shown.press("o");
  expect(shown.intent()).toEqual({ browse: { repo: "firestartr-pro/firestartr", number: 314 } });

  shown.press("y");
  expect(shown.intent()).toEqual({ copy: { repo: "firestartr-pro/firestartr", number: 314 } });

  // A Repository row names no Item: its number is nothing.
  for (let i = 0; i < 5; i++) shown.press("j");
  shown.press("o");
  expect(shown.intent()).toEqual({ browse: { repo: "firestartr-pro/provisioner-charts", number: null } });
});

test("esc and ctrl-c close Search", () => {
  const escaped = overlay("provisioner");
  escaped.press("escape");
  expect(escaped.intent()).toEqual({ close: true });

  const interrupted = overlay("provisioner");
  interrupted.press("ctrl+c");
  expect(interrupted.intent()).toEqual({ close: true });
});

test("ctrl-n and ctrl-p move the cursor while the query still has the keys", () => {
  const shown = overlay("provisioner");
  expect(shown.state().focus).toBe("query");

  shown.press("ctrl+n");
  expect(shown.state().cursor).toBe(1);
  expect(shown.state().query).toBe("provisioner");
  shown.press("ctrl+p");
  expect(shown.state().cursor).toBe(0);
});

test("ctrl-t and ctrl-g go to the first and last result while the query still has the keys", () => {
  const shown = overlay("provisioner");
  expect(shown.state().focus).toBe("query");

  shown.press("ctrl+g");
  expect(shown.state().cursor).toBe(5);
  expect(shown.state().query).toBe("provisioner");

  shown.press("ctrl+t");
  expect(shown.state().cursor).toBe(0);
  expect(shown.state().query).toBe("provisioner");
});

test("ctrl-t and ctrl-g jump in the results too, and ctrl-g is no half of `gg`", () => {
  const shown = overlay("provisioner", index, 9);
  shown.press("tab");
  expect(shown.state().focus).toBe("results");

  shown.press("ctrl+g");
  expect(shown.state().cursor).toBe(5);
  shown.press("ctrl+t");
  expect(shown.state().cursor).toBe(0);

  // The modifier makes another key: after ctrl-g a plain `g` starts the chord rather than jumping.
  shown.press("ctrl+g");
  shown.press("g");
  expect(shown.state().cursor).toBe(5);
  shown.press("g");
  expect(shown.state().cursor).toBe(0);
});

test("ctrl-t and ctrl-g do nothing when the query found nothing, and keep what was typed", () => {
  const shown = overlay("zzz nothing here");

  shown.press("ctrl+g");
  expect(shown.state()).toMatchObject({ cursor: 0, query: "zzz nothing here" });
  shown.press("ctrl+t");
  expect(shown.state()).toMatchObject({ cursor: 0, query: "zzz nothing here" });
});

test("a jump to an end keeps the cursor's row in sight in a box too short for every result", () => {
  const shown = overlay("provisioner", index, 9);
  const repoRow = "firestartr-pro/provisioner-charts";
  const topRow = "firestartr#314";

  // The box shows five result lines: the repository at the end is below the fold.
  expect(shown.lines().join("\n")).not.toContain(repoRow);
  shown.press("ctrl+g");
  const atEnd = shown.lines();
  const end = atEnd.findIndex((line) => line.includes(repoRow));
  expect(end).toBeGreaterThan(0);
  // The band is on that row, and the box says nothing is past it.
  expect(shown.app.cell(atEnd[end]!.indexOf(repoRow), end).bg).toBe(LIGHT.focusBg);
  expect(atEnd.at(-1)).not.toContain("↓");

  shown.press("ctrl+t");
  const atTop = shown.lines();
  const top = atTop.findIndex((line) => line.includes(topRow));
  expect(top).toBeGreaterThan(0);
  expect(shown.app.cell(atTop[top]!.indexOf(topRow), top).bg).toBe(LIGHT.focusBg);
  expect(atTop.join("\n")).not.toContain(repoRow);
});

test("the cursor on a group's first row keeps that group's heading on screen above it", () => {
  const shown = overlay("provisioner", index, 9);
  const firstRow = "firestartr#314";
  /** Where the heading and its group's first row are drawn: the heading sits one line above it. */
  const shownPair = (): { heading: number; row: number } => {
    const lines = shown.lines();
    return {
      heading: lines.findIndex((line) => line.includes("Pull requests")),
      row: lines.findIndex((line) => line.includes(firstRow)),
    };
  };

  shown.press("tab");
  // Every route to the first row scrolls the same way: `gg`, `ctrl-t`, and plain up from the row
  // under it. The box shows five lines of the eleven, so the heading is the line that goes missing.
  const routes = [["G", "g", "g"], ["G", "ctrl+t"], ["G", "k", "k", "k", "k", "k"]];
  for (const route of routes) {
    for (const shortcut of route) shown.press(shortcut);
    expect(shown.state().cursor).toBe(0);
    const { heading, row } = shownPair();
    expect(heading).toBeGreaterThan(0);
    expect(heading).toBe(row - 1);
    expect(shown.app.cell(shown.lines()[row]!.indexOf(firstRow), row).bg).toBe(LIGHT.focusBg);
  }
});

test("walking up onto a later group's first row brings that group's heading back into view", () => {
  const shown = overlay("provisioner", index, 9);
  shown.press("tab");
  // The last row is the repository, and two rows up from it is the first issue: scrolled down to
  // the end, its heading is the line just above the fold, which the scroll has to bring back.
  for (const shortcut of ["G", "k", "k"]) shown.press(shortcut);
  expect(shown.state().cursor).toBe(3);
  const lines = shown.lines();
  const heading = lines.findIndex((line) => line.includes("Issues"));
  expect(heading).toBeGreaterThan(0);
  expect(heading).toBe(lines.findIndex((line) => line.includes("firestartr#298")) - 1);
});

test("a query that finds nothing says so where the rows would be, in the query as typed", () => {
  const shown = overlay("zzz nothing here");
  const lines = shown.lines();

  expect(shown.state().cursor).toBe(0);
  expect(lines[0]).toContain("0 results");
  // One muted line in the results area, holding the query exactly as it was typed.
  const at = shown.at('nothing matches "zzz nothing here"');
  expect(at).toBeGreaterThan(1);
  expect(lines[at]).toContain('nothing matches "zzz nothing here"');
  expect(shown.app.cell(lines[at]!.indexOf("nothing"), at).dim).toBe(true);
  expect(footer(shown.state(), search(index, shown.state().query))).toBe(
    "Search: type to filter · tab focus results · esc close",
  );
});

test("an empty query asks for one, and counts nothing, instead of saying nothing matches it", () => {
  const empty = overlay("");
  const lines = empty.lines();

  // Nothing has been typed, so nothing failed to match: the box asks for a query where the rows go.
  expect(lines.join("\n")).not.toContain("nothing matches");
  expect(lines[empty.at("type to search")]).toContain("type to search");
  // The corner counts results only once there are some to count.
  expect(lines[0]).not.toContain("results");

  // Typing finds rows again, and the corner counts them.
  empty.press("p");
  expect(empty.lines()[0]).toContain("results");
});

test("a Tracked Repository row draws the shared octicon, and the shared index carries counts only", () => {
  const hit = search(index, "provisioner").repositories[0];

  expect(hit?.counts).toEqual({ openPRs: 3, openIssues: 7 });
  expect(hit).not.toHaveProperty("summary");
  expect(NF.repo).toBe("\uF401");

  const shown = overlay("provisioner");
  expect(shown.lines()[shown.at("firestartr-pro/provisioner-charts")] ?? "").toContain(NF.repo);
});

test("the open row carries its own mark, not an Item's", () => {
  const shown = overlay("firestartr-pro/firestartr#999");
  const line = shown.lines()[shown.at("Open firestartr-pro/firestartr#999")] ?? "";

  expect(line).toContain(NF.dot);
  expect(line).not.toContain(NF.pullRequest);
});

test("a PR row draws its review, checks and Copilot flags in their three slots", () => {
  const lines = overlay("provisioner", flagged).lines();
  const row = (label: string): string => lines.find((line) => line.includes(label)) ?? "";
  const flaggedRow = row("firestartr#314");

  // The sketch's order: review, checks, Copilot — in slots of their own after the label.
  expect(flaggedRow.indexOf(NF.approved)).toBeGreaterThan(flaggedRow.indexOf("firestartr#314"));
  expect(flaggedRow.indexOf(NF.dot)).toBeGreaterThan(flaggedRow.indexOf(NF.approved));
  expect(flaggedRow.indexOf(NF.copilot)).toBeGreaterThan(flaggedRow.indexOf(NF.dot));

  // A row with no flags draws none, and every title starts at the same column either way.
  expect(row("firestartr#316")).not.toContain(NF.approved);
  expect(row("firestartr#316")).not.toContain(NF.copilot);
  expect(flaggedRow.indexOf("feat(provisioner)")).toBe(row("firestartr#298").indexOf("Provisioner fails"));
});

test("a blank line holds each group apart from the next", () => {
  const lines = overlay("provisioner").lines();
  const at = (words: string): number => lines.findIndex((line) => line.includes(words));
  const blank = (index: number): boolean => (lines[index] ?? "").slice(1, -1).trim() === "";

  expect(blank(at("Issues") - 1)).toBe(true);
  expect(blank(at("Tracked Repositories") - 1)).toBe(true);
  // The first group sits straight under the query's rule.
  expect(lines[at("Pull requests") - 1]).toContain("─");
});

test("with the results focused, l opens, gg and G go to the ends, and d u ctrl-d ctrl-u page", () => {
  const shown = overlay("provisioner", index, 9);
  // The box sets the page: half of the five result lines it shows.
  expect(shown.lines()).toHaveLength(9);
  shown.press("tab");

  shown.press("G");
  expect(shown.state().cursor).toBe(5);
  shown.press("g");
  shown.press("g");
  expect(shown.state().cursor).toBe(0);

  // Rows top to bottom: 314, 316, 311, 298, 280, then the repository.
  shown.press("d");
  expect(shown.state().cursor).toBe(2);
  shown.press("d");
  expect(shown.state().cursor).toBe(4);
  shown.press("ctrl+d");
  expect(shown.state().cursor).toBe(5);
  shown.press("ctrl+u");
  expect(shown.state().cursor).toBe(3);
  shown.press("u");
  expect(shown.state().cursor).toBe(1);

  shown.press("l");
  expect(shown.intent()).toEqual({ open: { repo: "firestartr-pro/firestartr", number: 316 } });
});

test("a lone g waits for its second in the results, and any other key forgets it", () => {
  const shown = overlay("provisioner", index, 9);
  shown.press("tab");
  shown.press("j");
  shown.press("j");
  expect(shown.state().cursor).toBe(2);

  // A lone `g` moves nothing: the second press is the one that goes to the top.
  shown.press("g");
  expect(shown.state().cursor).toBe(2);
  shown.press("g");
  expect(shown.state().cursor).toBe(0);

  // Any other key forgets the first `g` and answers its own: `G` goes to the last row, and `k`
  // one row up from where it was.
  shown.press("G");
  expect(shown.state().cursor).toBe(5);
  shown.press("g");
  shown.press("k");
  expect(shown.state().cursor).toBe(4);

  // A `g` on its own is no prefix of `l`: the row under the cursor opens.
  shown.press("g");
  shown.press("l");
  expect(shown.intent()).toEqual({ open: { repo: "firestartr-pro/firestartr", number: 280 } });
});

test("in query focus ctrl-u still clears the query, and a list letter is a letter", () => {
  const shown = overlay("provisioner");
  shown.app.type("d");
  expect(shown.state().query).toBe("provisionerd");
  expect(shown.state().cursor).toBe(0);

  shown.press("ctrl+u");
  expect(shown.state().query).toBe("");

  // `g` is a letter here too: the chord is the results' and never swallows what the query takes.
  shown.app.type("g");
  expect(shown.state().query).toBe("g");
});

test("the box clears what is drawn under it, so the screen beneath shows through nowhere", () => {
  const columns = 130;
  const app = createTestApp({
    columns,
    rows: 16,
    // A screen under Search: every cell says so, and none of it may show inside the box.
    view: (frame: Frame) => {
      const { rect } = frame;
      for (let y = rect.y; y < rect.y + rect.rows; y++) text(frame, rect.x, y, "~".repeat(columns), frame.styles.style({}), rect);
      coverPanes(frame);
      draw(frame, rect, rect, { ...EMPTY_SEARCH, query: "provisioner", caret: 11 }, search(index, "provisioner"), NOW);
    },
    keys: () => true,
  });

  const lines = app.screen();
  // Search's own words are what the box holds, and not one cell of the screen under it.
  expect(lines[1]).toContain("/ provisioner");
  expect(lines.join("\n")).not.toContain("~");
});

test("a click takes the result it was drawn on, wherever that stands now, and nothing once it is gone", () => {
  const state: SearchState = { ...EMPTY_SEARCH, query: "provisioner", caret: 11 };
  let drawn: SearchDrawn | null = null;
  const app = createTestApp({
    columns: 130,
    rows: 16,
    view: (frame: Frame) => {
      coverPanes(frame);
      drawn = draw(frame, frame.rect, frame.rect, state, search(index, state.query), NOW);
    },
    keys: () => false,
  });
  app.settle();
  const y = app.screen().findIndex((line) => line.includes("#311"));
  /** A left press on the row `#311` was drawn on, over the results as `of` now has them. */
  const press = (of: SearchIndex) => mouse({ ...state }, { action: "press", button: "left", x: 10, y }, drawn!, search(of, state.query));
  const without = (...numbers: number[]): SearchIndex => ({ ...index, items: index.items.filter((each) => !numbers.includes(each.number!)) });

  // With #314 gone, #311 stands a row higher.
  expect(press(without(314))?.state.cursor).toBe(1);
  expect(press(without(311))).toBeNull();
});
