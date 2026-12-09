import { expect, test } from "bun:test";
import { createTestApp, type Frame, type Key } from "tui";

import { EPOCH } from "../fake-clock.ts";
import { search, type SearchIndex, type SearchItem } from "../search.ts";
import { EMPTY_SEARCH, draw, footer, key, type SearchIntent, type SearchState } from "./search-view.ts";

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
  counts: { "firestartr-pro/provisioner-charts": { openPRs: 3, openIssues: 7 } },
  items: [
    item("firestartr-pro/firestartr", 314, "pr", "feat(provisioner): retry GitHub App token refresh on 401", before(2 * HOUR)),
    item("firestartr-pro/firestartr", 316, "pr", "fix(provisioner): log token expiry in UTC", before(DAY)),
    item("firestartr-pro/firestartr", 311, "pr", "refactor(provisioner): move GitHub App auth into its own module", before(3 * DAY)),
    item("firestartr-pro/firestartr", 298, "issue", "Provisioner fails with 401 after the GitHub App token expires", before(2 * DAY)),
    item("firestartr-pro/firestartr", 280, "issue", "Epic: provisioner reliability", before(7 * DAY)),
  ],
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
const overlay = (query = "", of: SearchIndex = index): Overlay => {
  let state: SearchState = { ...EMPTY_SEARCH, query };
  let intent: SearchIntent | null = null;
  const groups = () => search(of, state.query);
  const app = createTestApp({
    columns: 110,
    rows: 14,
    view: (frame: Frame) => draw(frame, frame.rect, state, groups(), NOW),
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
const footerOf = (query: string): string => footer({ ...EMPTY_SEARCH, query }, search(index, query));

test("the query's results are grouped, each group with its count", () => {
  const shown = overlay("provisioner");
  const lines = shown.lines();

  expect(shown.at("/ provisioner")).toBe(1);
  expect(lines[1]).toContain("6 results");
  expect(shown.at("Pull requests")).toBeGreaterThan(0);
  expect(lines[shown.at("Pull requests")]).toContain("3");
  expect(lines[shown.at("Issues")]).toContain("2");
  expect(lines[shown.at("Tracked Repositories")]).toContain("1");
  // The picker's order: pull requests, then issues, then the repositories.
  expect(shown.at("Pull requests")).toBeLessThan(shown.at("Issues"));
  expect(shown.at("Issues")).toBeLessThan(shown.at("Tracked Repositories"));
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

test("the footer names what enter does for an Item row", () => {
  expect(footerOf("provisioner")).toBe(
    "Search:  type to filter · ctrl-n/ctrl-p move · enter open firestartr#314 · tab focus results · esc close",
  );
});

test("the footer names the offer to track, and says so on the query row", () => {
  const shown = overlay("firestartr-pro/cli");

  expect(footerOf("firestartr-pro/cli")).toBe(
    "Search:  type to filter · enter track firestartr-pro/cli and open its repo view · tab focus results · esc close",
  );
  expect(shown.lines()[1]).toContain("not tracked");
  expect(shown.at("firestartr-pro/cli is not a Tracked Repository, so Search has no Items from it.")).toBeGreaterThan(1);
  expect(shown.at("Track firestartr-pro/cli")).toBeGreaterThan(1);
  expect(shown.lines().join("\n")).toContain("Tracking adds it to the Allowlist, fetches its Items and opens its repo view.");
});

test("typing letters fills the query, and ctrl-w and ctrl-u take it back", () => {
  const shown = overlay("");
  shown.app.type("token refresh");
  expect(shown.state().query).toBe("token refresh");

  shown.press("ctrl+w");
  expect(shown.state().query).toBe("token");
  shown.press("ctrl+w");
  expect(shown.state().query).toBe("");

  shown.app.type("provisioner charts");
  shown.press("ctrl+u");
  expect(shown.state().query).toBe("");
});

test("tab moves focus to the results, where j and k move and / returns to the query", () => {
  const shown = overlay("provisioner");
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

test("a query that finds nothing shows the count and the empty box", () => {
  const shown = overlay("nothing matches this");

  expect(shown.state().cursor).toBe(0);
  expect(shown.lines()[1]).toContain("0 results");
  expect(footer(shown.state(), search(index, shown.state().query))).toBe(
    "Search:  type to filter · tab focus results · esc close",
  );
});
