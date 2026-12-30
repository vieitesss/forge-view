import { expect, test } from "bun:test";
import { createTestApp } from "tui";

import { fakeClock } from "../fake-clock.ts";
import { issue, listing, pr } from "../fixtures.ts";
import { countingStore, type CountingStore } from "../counting-store.ts";
import type { CheckRun, ItemDetail, ListedPR } from "../github/index.ts";
import { NOTHING_TITLE, NO_REPOSITORIES_LINE, NO_REPOSITORIES_TITLE, nothingLine } from "../home.ts";
import type { LocalBranch } from "../local/index.ts";
import { openStore } from "../store/index.ts";
import type { Store } from "../store/index.ts";
import { screenStack } from "./app.ts";
import { COPIED_MS } from "./chrome.ts";
import { tuiSettings } from "./debug.ts";
import { writeDebugComment } from "./debug-testing.ts";
import { NO_COMMITS } from "./github-testing.ts";
import { homeScreen } from "./home.ts";
import { show as showItem } from "./item-view-testing.ts";
import { DARK, LIGHT, palette, usePalette } from "./palette.ts";
import { PREVIEW_MIN_COLUMNS } from "./preview.ts";
import { NF } from "./icons.ts";
import { banded, click, spot, wheel } from "./mouse-testing.ts";

/** Lets the promises a reload leaves behind run to their end: nothing here sleeps on real time. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

/** A PR as its own page caches it: the whole body and GitHub's HTML for it, its checks and
 * Copilot's status. */
const detail = (pr: ListedPR, checks: CheckRun[] = [], extra: Partial<ItemDetail> = {}): ItemDetail => ({
  item: { ...pr, bodyHTML: "" },
  headRefName: null,
  headRefOid: null,
  baseRefName: null,
  isCrossRepository: false,
  viewerDidAuthor: false,
  copilot: pr.copilot,
  reviewDecision: pr.reviewDecision,
  merge: null,
  comments: [],
  reviewThreads: [],
  reviews: [],
  checks,
  files: [],
  commits: [],
  ...extra,
});

/** A check run GitHub completed, in the conclusion it ended with. */
const check = (name: string, conclusion: string): CheckRun => ({ name, status: "COMPLETED", conclusion, url: null });

interface Screen {
  app: ReturnType<typeof createTestApp>;
  store: Store;
  /** The store, counting every call a pass makes to it. */
  counted: CountingStore;
  clock: ReturnType<typeof fakeClock>;
  /** Every repository `refreshRepo` was asked for, in order. */
  refreshed: string[];
  /** Each ask for the repositories nothing has fetched yet, in order: the poller starts those. */
  missing: string[][];
  /** Every Item page Home pushed, as `repo#number`, in order. */
  pushed: string[];
  /** Every Local branch page Home pushed, as `repo branch`, in order. */
  localPushed: string[];
  /** Every URL `o` opened on GitHub, in order. */
  opened: string[];
  /** Every time the app asked the terminal for the mouse, or gave it back: only on a change. */
  mouse: boolean[];
  /** Every Debug comment the sink took, in order: the file's name and the JSON that went into it. */
  written: { fileName: string; text: string }[];
  /** Presses one key and answers the screen after it. */
  press: (shortcut: string) => string;
  /** Types into whatever has the keys, and answers the screen after it. */
  type: (words: string) => string;
  /** How many times Home asked to end the app. */
  quits: () => number;
  /** Holds `refreshRepo` open: `release` lets the reload land. */
  release: () => void;
  /** Draws a frame now, as the app draws one before a key arrives. */
  draw: () => void;
  screen: () => string[];
  text: () => string;
}

/**
 * Home on a test app: an in-memory store on a fake clock, a poller that never reaches GitHub, and
 * a redraw that the test drives. `errors` is what the poller's `status()` reports per repository.
 */
const show = (
  options: {
    columns?: number;
    rows?: number;
    warning?: string | null;
    errors?: Record<string, string>;
    reloadHangs?: boolean;
    store?: Store;
    debug?: boolean;
    local?: () => { repo: string; branches: LocalBranch[]; lastError: string | null }[];
  } = {},
): Screen => {
  const clock = fakeClock();
  const store = options.store ?? openStore(":memory:", clock);
  const refreshed: string[] = [];
  const missing: string[][] = [];
  const pushed: string[] = [];
  const localPushed: string[] = [];
  const opened: string[] = [];
  const written: { fileName: string; text: string }[] = [];
  const mouse: boolean[] = [];
  let quits = 0;
  let release = (): void => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const poller = {
    status: () => ({
      repos: store.trackedRepositories().map((repo) => ({ repo, lastSuccessAt: null, lastError: options.errors?.[repo] ?? null })),
      backedOffUntil: null,
    }),
    refreshRepo: async (repo: string): Promise<void> => {
      refreshed.push(repo);
      if (options.reloadHangs) await held;
    },
    // The poller, not the frame, starts what a draw found uncached: this fake only records the ask.
    refreshMissing: (repos: readonly string[]): void => {
      missing.push([...repos]);
    },
    backOff: () => {},
    watchDefaultBranch: () => () => {},
    localStatus: () => options.local?.() ?? [],
  };
  let redraw = (): void => {};
  // What Home reads through is counted; the poller and the test's own writes use the store itself.
  const counted = countingStore(store);
  const home = homeScreen({
    store: counted.store,
    poller,
    clock,
    githubTransport: NO_COMMITS,
    open: (url: string) => {
      opened.push(url);
    },
    redraw: () => redraw(),
    // The Item page the app builds once, from what only it holds: Home just pushes it, and what it
    // pushed is how a test sees which Item a key opened.
    item: (repo: string, number: number) => {
      pushed.push(`${repo}#${number}`);
      return {
        breadcrumb: () => [`${repo}#${number}`],
        draw: () => null,
        key: () => false,
        hints: () => "",
        encode: () => ({ stack: { s: "item" }, panes: [] }),
        helpTitle: () => "",
        help: () => [],
      };
    },
    localBranch: (repo: string, branch: string) => {
      localPushed.push(`${repo} ${branch}`);
      return {
        breadcrumb: () => [repo, branch],
        draw: () => null,
        key: () => false,
        hints: () => "",
        encode: () => ({ stack: { s: "local" }, panes: [] }),
        helpTitle: () => "",
        help: () => [],
      };
    },
  });
  // The app's frame around Home: the chrome, and the keys every screen answers.
  const stack = screenStack(home, {
    quit: () => {
      quits += 1;
    },
    clock,
    warning: options.warning ?? null,
    mouse: (on) => mouse.push(on),
    ...(options.debug === true
      ? { debug: { sink: (fileName: string, text: string) => written.push({ fileName, text }), settings: () => tuiSettings(store) } }
      : {}),
  });
  const app = createTestApp({
    columns: options.columns ?? 140,
    rows: options.rows ?? 24,
    view: stack.view,
    keys: stack.key,
  });
  redraw = () => app.frame.redraw();
  // A repository nothing has fetched is asked for as it is drawn; let those promises settle.
  const settle = (): string[] => {
    app.frame.redraw();
    app.settle();
    return app.screen();
  };
  const press = (shortcut: string): string => {
    app.press(shortcut);
    return settle().join("\n");
  };
  const type = (words: string): string => {
    app.type(words);
    return settle().join("\n");
  };
  return {
    app,
    store,
    counted,
    clock,
    refreshed,
    missing,
    pushed,
    localPushed,
    opened,
    written,
    mouse,
    press,
    type,
    quits: () => quits,
    release,
    draw: () => {
      settle();
    },
    screen: () => settle(),
    text: () => settle().join("\n"),
  };
};

/** A store with two repositories: one busy, one quiet, in Allowlist order. */
const busy = async (screen: Screen, labels: ListedPR["labels"] = []): Promise<Screen> => {
  screen.store.track("acme/busy");
  screen.store.track("acme/quiet");
  await screen.store.putRepo(
    "acme/busy",
    listing(
      "acme/busy",
      [
        pr("acme/busy", 7, { title: "Fix the thing", labels, checks: "FAILURE", reviewDecision: "CHANGES_REQUESTED", body: "# Why\n\nBecause it is broken." }),
        pr("acme/busy", 8, { title: "Someone else's", inFlight: false }),
      ],
      { openIssues: [issue("acme/busy", 12, { title: "Pin me" })] },
    ),
  );
  await screen.store.putRepo("acme/quiet", listing("acme/quiet", [pr("acme/quiet", 1, { inFlight: false })]));
  screen.store.pin("acme/busy", 12);
  return screen;
};

test("Home groups In-flight PRs and then Pinned Issues under each repository, in Allowlist order", async () => {
  const screen = await busy(show());

  const lines = screen.screen();
  const text = screen.text();

  expect(lines.find((line) => line.includes("acme/busy"))).toContain("acme/busy");
  // A repository with nothing to group draws nothing, and no PR that is not In-flight.
  expect(text).not.toContain("acme/quiet");
  expect(text).not.toContain("Someone else's");
  // The repository's name, then its In-flight PR, then its Pinned Issue.
  const names = lines.map((line) => [line.includes("acme/busy"), line.includes("#7 Fix the thing"), line.includes("#12")]);
  expect(names.findIndex(([header]) => header)).toBeLessThan(names.findIndex(([, seven]) => seven));
  expect(names.findIndex(([, seven]) => seven)).toBeLessThan(names.findIndex(([, , twelve]) => twelve));
});

test("Home's list pane is titled `Your PRs and Issues`, as the Preview beside it is titled `Preview`", async () => {
  const screen = await busy(show({ columns: 120 }));

  const lines = screen.screen();
  const top = lines.findIndex((line) => line.startsWith("┏"));

  // The name is on the list's top border, and the list takes the keys there.
  expect(lines[top]).toContain("┏ Your PRs and Issues ━");
  expect(screen.app.cell(0, top).dim).toBe(false);
  // The Preview beside it keeps its own name, single and muted.
  expect(lines[top]).toContain("┌ Preview ─");
});

test("Home's Debug comment writes the focused pane only when the keys are in the Preview", async () => {
  const screen = await busy(show({ columns: 120, rows: 24, debug: true }));
  screen.draw();
  // The first focus is the repository's header, whose summary takes no keys: move to the PR.
  screen.press("j");

  // The list holds the keys by default, so the comment leaves `f` out.
  expect((await writeDebugComment(screen, "list has the keys"))["stack"]).toEqual([{ s: "home" }]);

  // `tab` moves the keys into the Preview, and the comment records that pane.
  screen.press("tab");
  expect((await writeDebugComment(screen, "preview has the keys"))["stack"]).toEqual([{ s: "home", f: "preview" }]);

  // `tab` back to the list: the default again, and `f` is gone.
  screen.press("tab");
  expect((await writeDebugComment(screen, "back on the list"))["stack"]).toEqual([{ s: "home" }]);
});

test("a repository with neither an In-flight PR nor a Pinned Issue draws nothing, and `R` still reloads it", async () => {
  const screen = show({ columns: PREVIEW_MIN_COLUMNS - 1 });
  screen.store.track("acme/quiet");
  screen.store.track("acme/busy");
  await screen.store.putRepo("acme/quiet", listing("acme/quiet", []));
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing" })]));

  const lines = screen.screen();
  const text = lines.join("\n");

  // The busy group is all Home shows: no header for the quiet repository, and no line saying so.
  expect(text).toContain("acme/busy");
  expect(text).toContain("#7 Fix the thing");
  expect(text).not.toContain("acme/quiet");
  expect(text).not.toContain("no In-flight PRs");

  // `R` reloads every Tracked Repository, the hidden one included, so it comes back with a PR.
  screen.app.press("R");
  expect(screen.refreshed).toEqual(["acme/quiet", "acme/busy"]);
  await screen.store.putRepo("acme/quiet", listing("acme/quiet", [pr("acme/quiet", 9, { title: "Now in flight" })]));
  expect(screen.text()).toContain("acme/quiet");
});

/** Where a block of words stands in a body of blank rows: the blank rows above and below it, and
 * each written row's blank columns left and right of it. The screen's lines carry no trailing
 * spaces, so a row's right edge is what the body's width leaves after it. */
const standing = (lines: readonly string[], columns: number, rows: number): { above: number; below: number; edges: [number, number][] } => {
  // The body sits between the top bar and the rule over the footer.
  const body = lines.slice(1, rows - 2);
  const written = body.flatMap((line, y) => (line === "" ? [] : [{ y, edge: [line.length - line.trimStart().length, columns - line.length] as [number, number] }]));
  return { above: written[0]!.y, below: body.length - 1 - written.at(-1)!.y, edges: written.map(({ edge }) => edge) };
};

/** What every empty Home promises about where its words stand: in the middle, both ways. */
const expectCentred = (lines: readonly string[], columns: number, rows: number): void => {
  const block = standing(lines, columns, rows);
  expect(Math.abs(block.above - block.below)).toBeLessThanOrEqual(1);
  for (const [left, right] of block.edges) expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
};

test("a Home with nothing on it says so in the middle of the body, with no Preview beside it", async () => {
  const rows = 24;
  const screen = show({ columns: 120, rows });
  screen.store.track("acme/quiet");
  screen.store.track("other/empty");
  await screen.store.putRepo("acme/quiet", listing("acme/quiet", []));
  await screen.store.putRepo("other/empty", listing("other/empty", []));

  const lines = screen.screen();
  const text = lines.join("\n");

  // The title and the sentence the Home module owns, naming the key the TUI searches with, and
  // no group over them: every repository is loaded and every one of them is hidden.
  expect(text).toContain(NOTHING_TITLE);
  expect(text).toContain(nothingLine("/"));
  expect(text).not.toContain("⌘K");
  expect(text).not.toContain("acme/quiet");
  expect(text).not.toContain("no In-flight PRs");
  // With no rows there is no list pane and no Preview: the block takes the whole body.
  expect(text).not.toContain("┏");
  expect(text).not.toContain("Preview");
  expectCentred(lines, 120, rows);

  // The corner still ages the listings the store holds.
  expect(lines[0]).toContain("fetched just now");
});

test("a dim Pinned label stands before a group's Pinned Issue rows", async () => {
  const screen = await busy(show({ columns: PREVIEW_MIN_COLUMNS - 1 }));

  const lines = screen.screen();
  const header = lines.findIndex((line) => line.includes("acme/busy"));
  const label = lines.findIndex((line) => line.includes("Pinned"));

  // Under the repository's In-flight PR, over the Pinned Issue its header's group holds.
  expect(label).toBeGreaterThan(header);
  expect(label).toBeGreaterThan(lines.findIndex((line) => line.includes("#7 Fix the thing")));
  expect(label).toBeLessThan(lines.findIndex((line) => line.includes("#12 Pin me")));
  expect(screen.app.cell(3, label).dim).toBe(true);

  // The label is no row the keys stop on: `j` goes from the PR to the Issue under it.
  screen.app.press("j");
  const issueRow = screen.screen().findIndex((line) => line.includes("#12 Pin me"));
  expect(screen.app.cell(1, issueRow).bg).toBe(LIGHT.focusBg);
});

test("a blank column stands between the list, its rules included, and the Preview's box", async () => {
  const screen = await busy(show({ columns: 120, rows: 24 }));

  const lines = screen.screen();
  const top = lines.findIndex((line) => line.includes("Preview"));
  const box = (lines[top] ?? "").indexOf("┌");

  // The list's box ends in a blank column, not against the Preview's corner.
  expect(screen.app.cell(box, top).text).toBe("┌");
  expect(screen.app.cell(box - 1, top).text).toBe(" ");
  expect(screen.app.cell(box - 2, top).text).toBe("┓");
});

test("a draw reads each repository's listing once, not once per section", async () => {
  const screen = await busy(show({ columns: PREVIEW_MIN_COLUMNS - 1 }));

  screen.counted.reset();
  screen.screen();

  // Two repositories: the group's header and its section read one listing between them.
  expect(screen.counted.calls("getRepo")).toBe(2);
});

test("a keypress and the draw after it walk the store once, not twice", async () => {
  const screen = await busy(show({ columns: PREVIEW_MIN_COLUMNS - 1 }));
  screen.draw();

  screen.counted.reset();
  screen.app.press("j");

  // One pass: the key reads the model the last draw built, and the draw after it builds a fresh one.
  expect(screen.counted.calls("trackedRepositories")).toBe(1);
  expect(screen.counted.calls("getRepo")).toBe(2);
});

test("an Item is two rows: the number, the title and the PR's flags; then the author and the age", async () => {
  // No Preview: it would sit beside the list and share the rows' lines.
  const screen = show({ columns: PREVIEW_MIN_COLUMNS - 1 });
  screen.store.track("acme/busy");
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing", checks: "FAILURE", reviewDecision: "CHANGES_REQUESTED" })]));

  const lines = screen.screen();
  const first = lines.findIndex((line) => line.includes("#7"));

  // The state icon beside the number and the title, whole and just past it; then the flags closing
  // the row in their three slots at the list's right edge, which is ninety-nine columns wide.
  expect(lines[first]?.slice(0, 21)).toBe(`┃  ${NF.pullRequest} #7 Fix the thing`);
  const slots = PREVIEW_MIN_COLUMNS - 1 - 1 - 6;
  expect(lines[first]?.indexOf(NF.changes)).toBe(slots);
  expect(lines[first]?.slice(slots, slots + 3)).toBe(`${NF.changes} ${NF.dot}`);
  // Four spaces under the number, then who opened it and when, and no flags.
  expect(lines[first + 1]?.slice(1, -1).trimEnd()).toBe("    owner · 6m ago");
});

test("the focused Item's two rows sit on a background from edge to edge, and the others do not", async () => {
  const screen = show({ columns: PREVIEW_MIN_COLUMNS - 1 });
  screen.store.track("acme/busy");
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { checks: "SUCCESS" }), pr("acme/busy", 8)]));

  const lines = screen.screen();
  const y = lines.findIndex((line) => line.includes("#7"));
  const last = PREVIEW_MIN_COLUMNS - 3;

  expect(lines.join("\n")).not.toContain(">");
  for (const row of [y, y + 1]) for (const x of [1, lines[y]!.indexOf(NF.dot), last]) expect(screen.app.cell(x, row).bg).toBe(LIGHT.focusBg);
  // The icons keep their colours on it.
  expect(screen.app.cell(lines[y]!.indexOf(NF.dot), y).fg).toBe(LIGHT.tone.ok);
  expect(screen.app.cell(1, y + 2).bg).not.toBe(LIGHT.focusBg);

  screen.app.press("j");
  expect(focused(screen, 8)).toBe(true);
  expect(focused(screen, 7)).toBe(false);
});

test("the flags of every Item sit in one column, however long each author and age are", async () => {
  const screen = show({ columns: PREVIEW_MIN_COLUMNS - 1 });
  screen.store.track("acme/busy");
  await screen.store.putRepo(
    "acme/busy",
    listing("acme/busy", [
      pr("acme/busy", 7, { author: "al", checks: "SUCCESS" }),
      pr("acme/busy", 8, { author: "a-much-longer-login", checks: "SUCCESS" }),
    ]),
  );

  const lines = screen.screen();
  const head = (number: number): string => lines[lines.findIndex((line) => line.includes(`#${number}`))] ?? "";

  expect(head(7).indexOf(NF.dot)).toBeGreaterThan(0);
  expect(head(7).indexOf(NF.dot)).toBe(head(8).indexOf(NF.dot));
});

test("a title that does not fit is cut with an ellipsis, and nothing runs past the screen", async () => {
  const screen = show({ columns: 80 });
  screen.store.track("acme/busy");
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 314, { title: "feat(home): a title long enough that eighty columns cannot hold all of it" })]));

  const lines = screen.screen();
  const row = lines.find((line) => line.includes("#314"));

  expect(row).toContain("…");
  expect(row).not.toContain("all of it");
  for (const line of lines) expect([...line].length).toBeLessThanOrEqual(80);
});

test("a PR's title stops with an ellipsis one blank column before its flags, which close its first row", async () => {
  const screen = show({ columns: 80 });
  screen.store.track("acme/busy");
  await screen.store.putRepo(
    "acme/busy",
    listing("acme/busy", [
      pr("acme/busy", 7, {
        title: "feat(home): a title long enough that eighty columns cannot hold all of it",
        checks: "FAILURE",
        reviewDecision: "CHANGES_REQUESTED",
      }),
    ]),
  );

  const lines = screen.screen();
  const y = lines.findIndex((line) => line.includes("#7"));
  const flags = lines[y]?.indexOf(NF.changes) ?? -1;

  expect(flags).toBeGreaterThan(0);
  // The cut title, then a blank column, then the review and checks slots to the list's edge.
  expect(lines[y]?.slice(flags - 2, flags)).toBe("… ");
  expect(lines[y]?.slice(flags, flags + 3)).toBe(`${NF.changes} ${NF.dot}`);
  // The second row is who opened it and when, with no flag on it.
  expect(lines[y + 1]?.slice(1, -1).trimEnd()).toBe("    owner · 6m ago");
});

test("a long PR title on a wide list runs to the blank column before the flags at the list's edge", async () => {
  const columns = PREVIEW_MIN_COLUMNS - 1;
  const screen = show({ columns });
  screen.store.track("acme/busy");
  await screen.store.putRepo(
    "acme/busy",
    listing("acme/busy", [
      pr("acme/busy", 7, {
        title: "feat(home): a title long enough that no amount of width on this screen can hold all of it",
        checks: "FAILURE",
        reviewDecision: "CHANGES_REQUESTED",
      }),
    ]),
  );

  const lines = screen.screen();
  const y = lines.findIndex((line) => line.includes("#7"));
  // The three slots close the row: a glyph and a space each, so six columns at the list's right edge.
  const flags = columns - 7;

  expect(lines[y]?.indexOf(NF.changes)).toBe(flags);
  // The title fills every column up to a blank one before them.
  expect(lines[y]?.slice(flags - 2, flags)).toBe("… ");
  expect(lines[y]?.slice(flags, flags + 3)).toBe(`${NF.changes} ${NF.dot}`);
  expect(lines[y]?.slice(flags + 3, columns - 1).trimEnd()).toBe("");
});

test("a list too narrow to hold the flags past its number draws none, so the number stays whole", async () => {
  const screen = show({ columns: 14, rows: 10 });
  screen.store.track("acme/busy");
  await screen.store.putRepo(
    "acme/busy",
    listing("acme/busy", [pr("acme/busy", 12345, { title: "Fix bug", checks: "FAILURE", reviewDecision: "CHANGES_REQUESTED" })]),
  );

  const lines = screen.screen();
  const row = lines.find((line) => line.includes("#12345")) ?? "";

  // Fourteen columns leave the flags no room past the number, so they are skipped rather than
  // overwriting it: the state icon, the number and the cut title.
  expect(row).toBe(`┃  ${NF.pullRequest} #12345 …┃`);
  expect(row).not.toContain(NF.changes);
  expect(row).not.toContain(NF.dot);
});

test("a Pinned Issue has no flags, so its title runs on to the list's edge", async () => {
  const screen = show({ columns: 80 });
  screen.store.track("acme/busy");
  await screen.store.putRepo(
    "acme/busy",
    listing("acme/busy", [pr("acme/busy", 7, { title: "a PR's title, cut where its flags begin", checks: "SUCCESS" })], {
      openIssues: [issue("acme/busy", 12, { title: "an Issue's title, long enough that it runs through the column a PR's flags take and on to the edge" })],
    }),
  );
  screen.store.pin("acme/busy", 12);

  const lines = screen.screen();
  const flags = lines[lines.findIndex((line) => line.includes("#7"))]?.indexOf(NF.dot) ?? -1;
  const row = lines[lines.findIndex((line) => line.includes("#12"))] ?? "";

  // Every column to the list's edge is the title's, cut there and carrying no flags.
  expect(flags).toBeGreaterThan(0);
  expect(row.length).toBe(80);
  expect(row.endsWith("…┃")).toBe(true);
  expect(row).not.toContain(NF.dot);
  // Home says a Pinned Issue by its group's label, not a glyph: neither of its rows carries the pin.
  expect(lines[lines.findIndex((line) => line.includes("#12")) + 1]).not.toContain(NF.pin);
});

test("the Preview says the focused Item's state, ref, title, age, flags in words, Links and body", async () => {
  const screen = show({ columns: 120 });
  screen.store.track("acme/busy");
  await screen.store.putRepo(
    "acme/busy",
    listing("acme/busy", [
      pr("acme/busy", 7, {
        title: "Fix the thing",
        checks: "FAILURE",
        reviewDecision: "CHANGES_REQUESTED",
        body: "# Why\n\nBecause it is broken.",
        links: [
          { repo: "acme/busy", number: 12, kind: "mention" },
          { repo: "acme/quiet", number: 3, kind: "mention" },
        ],
      }),
    ]),
  );

  const text = screen.text();

  expect(text).toContain("acme/busy#7");
  expect(text).toContain("Fix the thing");
  expect(text).toContain("updated 6m ago");
  expect(text).toContain("changes requested");
  expect(text).toContain("checks failing");
  expect(text).toContain("2 Links");
  expect(text).toContain("Because it is broken.");
});

test("the Preview says the header's flag words, the checks counted, and ends a tail it cannot fit with an ellipsis", async () => {
  const show120 = async (columns: number) => {
    const screen = show({ columns, rows: 24 });
    screen.store.track("acme/busy");
    const flagged = pr("acme/busy", 7, {
      title: "Fix the thing",
      checks: "SUCCESS",
      reviewDecision: "REVIEW_REQUIRED",
      copilot: { verdict: "blue", pending: false },
      links: [{ repo: "acme/busy", number: 12, kind: "mention" }],
    });
    await screen.store.putRepo("acme/busy", listing("acme/busy", [flagged]));
    // The Item's own page then cached its detail, where the runs are: the Preview counts them as it does.
    screen.clock.advance(1);
    screen.store.putItem("acme/busy", 7, detail(flagged, [check("build", "SUCCESS")]));
    return screen;
  };

  const narrow = (await show120(120)).screen();
  const narrowRow = narrow.find((line) => line.includes("review needed")) ?? "";

  // The count is the header's, and the tail that does not fit ends in `…`: no flag disappears
  // without a mark, and the Link label never takes the column a flag left.
  expect(narrowRow).toContain("1/1 checks passing");
  expect(narrowRow).toContain("…");
  expect(narrowRow).not.toContain("1 Link");

  // Wide enough for all of them, the Verdict is there whole, with the Link count after it.
  const wide = (await show120(200)).text();
  expect(wide).toContain("Needs a closer look");
  expect(wide).toContain("1 Link");
});

/** Every flag word a frame says, in order, and `draft` when the state mark says it. */
const flagsSaid = (text: string): string[] =>
  text.match(/draft|review needed|approved|changes requested|(?:\d+\/\d+ )?checks (?:passing|failing|running)|Approval recommended|Needs a closer look/g) ?? [];

/** The flags the Preview and the Item page's header say for one PR, its older cache row written first. */
const bothScreens = async (
  older: "listing" | "detail",
  inListing: Partial<ListedPR>,
  inDetail: Partial<ItemDetail> & { isDraft?: boolean },
  runs: CheckRun[] = [check("build", "SUCCESS")],
): Promise<{ preview: string[]; page: string[] }> => {
  const home = show({ columns: 200 });
  home.store.track("acme/busy");
  const { isDraft = false, ...extra } = inDetail;
  const write = {
    listing: () => home.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, inListing)])),
    detail: async () => home.store.putItem("acme/busy", 7, detail(pr("acme/busy", 7, { isDraft }), runs, extra)),
  };
  await write[older]();
  home.clock.advance(60_000);
  await write[older === "listing" ? "detail" : "listing"]();
  return { preview: flagsSaid(home.text()), page: flagsSaid(showItem({ store: home.store }).text()) };
};

const APPROVED_ROW: Partial<ListedPR> = { checks: "FAILURE", reviewDecision: "APPROVED", copilot: { verdict: "blue", pending: false } };

test("a listing fetched after the detail gives both screens its flags, with no count from the detail's older runs", async () => {
  const { preview, page } = await bothScreens("detail", APPROVED_ROW, { reviewDecision: "REVIEW_REQUIRED" });

  expect(preview).toEqual(["approved", "checks failing", "Needs a closer look"]);
  expect(page).toEqual(preview);
});

test("both screens keep the detail's count under a newer listing only while both say the checks pass", async () => {
  const passed = check("build", "SUCCESS");
  const cases: Array<[ListedPR["checks"], CheckRun[], string[]]> = [
    ["SUCCESS", [passed], ["1/1 checks passing"]],
    ["FAILURE", [passed], ["checks failing"]],
    ["PENDING", [passed], ["checks running"]],
    [null, [passed], []],
    ["SUCCESS", [passed, check("lint", "FAILURE")], ["checks passing"]],
    ["FAILURE", [check("lint", "FAILURE")], ["checks failing"]],
    ["SUCCESS", [], ["checks passing"]],
  ];
  for (const [checks, runs, said] of cases) {
    const { preview, page } = await bothScreens("detail", { ...APPROVED_ROW, checks }, { reviewDecision: "REVIEW_REQUIRED" }, runs);
    const label = `listing ${checks}, runs ${runs.map((run) => run.conclusion).join(" ")}`;
    expect(preview, label).toEqual(["approved", ...said, "Needs a closer look"]);
    expect(page, label).toEqual(preview);
  }
});

test("a detail fetched after the listing gives both screens its flags, so a cleared review stays cleared", async () => {
  const { preview, page } = await bothScreens("listing", APPROVED_ROW, { reviewDecision: null, copilot: null });

  // No decision reads as a review still needed.
  expect(preview).toEqual(["review needed", "1/1 checks passing"]);
  expect(page).toEqual(preview);
});

test("both screens take a PR's draft status from the row fetched last", async () => {
  const drafted = await bothScreens("detail", { ...APPROVED_ROW, isDraft: true }, {});
  expect(drafted.preview).toEqual(["draft", "checks failing", "Needs a closer look"]);
  expect(drafted.page).toEqual(drafted.preview);

  const readied = await bothScreens("listing", { ...APPROVED_ROW, isDraft: true }, { reviewDecision: "APPROVED", copilot: null });
  expect(readied.preview).toEqual(["approved", "1/1 checks passing"]);
  expect(readied.page).toEqual(readied.preview);
});

test("the Preview counts one Link as one Link", async () => {
  const screen = show({ columns: 120 });
  screen.store.track("acme/busy");
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { links: [{ repo: "acme/busy", number: 12, kind: "mention" }] })]));

  expect(screen.text()).toContain("1 Link");
});

test("the Preview summarises the repository a header has the focus on, from the store alone", async () => {
  const screen = await busy(show({ columns: 120, rows: 24 }));
  screen.draw();
  // The keys start on the first In-flight PR; `k` puts them on its repository's header.
  screen.app.press("k");

  const lines = screen.screen();
  const top = lines.findIndex((line) => line.includes("┌ Preview ─"));
  const text = lines.join("\n");

  // The repository is the Preview's title, over what the store holds for it and what `enter` opens.
  expect(lines[top + 1]).toContain("acme/busy");
  expect(text).toContain("2 open PRs");
  expect(text).toContain("1 In-flight PR");
  expect(text).toContain("1 open Issue");
  expect(text).toContain("1 Pinned Issue");
  expect(text).toContain("fetched just now");
  const hint = lines.findIndex((line) => line.includes("enter opens its pull requests"));
  expect(hint).toBeGreaterThan(top);
  expect(screen.app.cell(lines[hint]?.indexOf("enter") ?? 0, hint).dim).toBe(true);

  // A header's summary is what the store already holds: the Preview fetches nothing of its own.
  expect(screen.refreshed).toEqual([]);

  // A repository whose only rows are Pinned Issues gets the same summary: its counts say what it
  // holds, and none of them is In-flight.
  screen.store.track("acme/pinned");
  await screen.store.putRepo("acme/pinned", listing("acme/pinned", [], { openIssues: [issue("acme/pinned", 21)] }));
  screen.store.pin("acme/pinned", 21);
  // A key acts on the model the last draw built, so the draw comes after the store change.
  screen.draw();
  screen.app.press("G");
  screen.app.press("k");
  expect(screen.text()).toContain("0 In-flight PRs");
  expect(screen.text()).toContain("1 Pinned Issue");
});

test("a half g chord does not survive enter or l on a group header", async () => {
  const screen = await busy(show({ columns: 120, rows: 24 }));

  for (const open of ["enter", "l"]) {
    // The keys start on the first In-flight PR; `k` puts them on its repository's header.
    screen.app.press("k");
    screen.app.press("g");
    screen.app.press(open);
    screen.text();
    // Back on Home, the focus stays on the header: the key that opened it forgot the half chord.
    screen.app.press("escape");
    screen.text();
    screen.app.press("g");

    // A single `g` leaves the focus on the header, whose Preview is the repository's summary.
    expect(screen.text()).toContain("1 In-flight PR");
  }
});

test("the Preview counts incoming Links an Item has no Links of its own to", async () => {
  const screen = show({ columns: 120 });
  screen.store.track("acme/busy");
  // A PR that closes a Pinned Issue: the Issue's only Link is the incoming one.
  await screen.store.putRepo(
    "acme/busy",
    listing("acme/busy", [pr("acme/busy", 7, { links: [{ repo: "acme/busy", number: 12, kind: "closing" }] })], { openIssues: [issue("acme/busy", 12)] }),
  );
  screen.store.pin("acme/busy", 12);
  screen.draw();

  // The Pinned Issue is the second Item: the Preview shows it, and it has no flags to show.
  screen.app.press("j");
  expect(screen.text()).toContain("acme/busy#12");
  expect(screen.text()).toContain("1 Link");
});

/** The focus is on `#number`: its row sits on the focus background. */
const focused = (screen: Screen, number: number): boolean => {
  const y = screen.screen().findIndex((line) => line.includes(`${NF.pullRequest} #${number} `));
  return y >= 0 && screen.app.cell(1, y).bg === palette().focusBg;
};

test("G and gg go to the ends of the Items, past the header over them", async () => {
  const screen = show({ columns: PREVIEW_MIN_COLUMNS - 1, rows: 24 });
  screen.store.track("acme/busy");
  await screen.store.putRepo("acme/busy", listing("acme/busy", Array.from({ length: 12 }, (_, i) => pr("acme/busy", i + 1, { title: `Item ${i + 1}` }))));
  screen.draw();

  screen.app.press("G");
  expect(focused(screen, 12)).toBe(true);

  // The first stop is the repository's header; `gg` goes to the first Item, not to it.
  screen.app.press("g");
  screen.app.press("g");
  expect(focused(screen, 1)).toBe(true);
});

test("with no Items at all, G goes to the last repository's header and gg to the first", async () => {
  // The poller failed every one of them: a header with nothing under it but its error.
  const errors = { "acme/one": "HTTP 502", "acme/two": "HTTP 502", "acme/three": "HTTP 502" };
  const screen = show({ columns: PREVIEW_MIN_COLUMNS - 1, errors });
  for (const repo of ["acme/one", "acme/two", "acme/three"]) {
    screen.store.track(repo);
    await screen.store.putRepo(repo, listing(repo, []));
  }

  // Nothing is in flight anywhere, so the stops are the three headers: `G` is the last of them.
  const header = (repo: string): number => screen.screen().findIndex((line) => line.includes(repo));
  expect(screen.app.cell(1, header("acme/one")).bg).toBe(LIGHT.focusBg);
  screen.app.press("G");
  expect(screen.app.cell(1, header("acme/three")).bg).toBe(LIGHT.focusBg);
  expect(screen.app.cell(1, header("acme/one")).bg).not.toBe(LIGHT.focusBg);

  screen.app.press("g");
  screen.app.press("g");
  expect(screen.app.cell(1, header("acme/one")).bg).toBe(LIGHT.focusBg);
  expect(screen.app.cell(1, header("acme/three")).bg).not.toBe(LIGHT.focusBg);
});

test("the Preview says how many of its body's lines are above and below what shows", async () => {
  const screen = show({ columns: 120 });
  screen.store.track("acme/busy");
  const body = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the body.`).join("\n\n");
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { body })]));

  // At the top: nothing above, the rest below.
  expect(screen.text()).not.toContain("↑");
  const below = Number(/↓ (\d+) more lines/.exec(screen.text())?.[1]);
  expect(below).toBeGreaterThan(1);

  screen.app.press("J");
  expect(screen.text()).toMatch(/↑ 1 more line(?!s)/);
  expect(screen.text()).toContain(`↓ ${below - 1} more lines`);

  // Each sits in the middle of its row: the one above between dashed rules, the one below in
  // the border's line.
  const sides = (mark: string, rule: string): number[] => {
    const line = screen.screen().find((row) => row.includes(mark)) ?? "";
    const [left = "", right = ""] = line.slice(line.lastIndexOf("│", line.indexOf(mark)) + 1).split(mark);
    return [left, right.replace(/[│╯].*$/, "")].map((side) => [...side].filter((c) => c === rule).length);
  };
  for (const [mark, rule] of [["↑", "╌"], ["↓", "─"]] as const) {
    const [left = 0, right = 0] = sides(mark, rule);
    expect(left).toBeGreaterThan(0);
    expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
  }

  // At the bottom: the rest above, nothing below.
  for (let i = 0; i < below; i++) screen.app.press("J");
  expect(screen.text()).toContain(`↑ ${below} more lines`);
  expect(screen.text()).not.toContain("↓");
});

test("p unpins the focused Pinned Issue, and a PR has nothing to unpin", async () => {
  const screen = await busy(show());
  screen.store.track("acme/quiet");
  await screen.store.putRepo("acme/quiet", listing("acme/quiet", []));
  screen.draw();

  // The Pinned Issue is the second Item; the PR above it has nothing to unpin.
  screen.app.press("p");
  expect(screen.store.pins()).toEqual([{ repo: "acme/busy", number: 12 }]);

  screen.app.press("j");
  screen.app.press("p");

  expect(screen.store.pins()).toEqual([]);
  expect(screen.text()).not.toContain("#12");
});

test("p starts the Item it lands on at its own top, as moving focus does", async () => {
  const screen = show({ columns: 120, rows: 16 });
  screen.store.track("acme/busy");
  const body = (n: number): string => Array.from({ length: 40 }, (_, i) => `Issue ${n} line ${i + 1}`).join("\n\n");
  await screen.store.putRepo(
    "acme/busy",
    listing("acme/busy", [], { openIssues: [issue("acme/busy", 1, { body: body(1) }), issue("acme/busy", 2, { body: body(2) })] }),
  );
  screen.store.pin("acme/busy", 1);
  screen.store.pin("acme/busy", 2);

  // Two half pages into the first Pinned Issue's body.
  screen.app.press("D");
  screen.app.press("D");
  expect(screen.text()).toContain("↑");

  // Unpinning it moves the focus to the other Issue, whose body starts at its top.
  screen.app.press("p");

  expect(screen.text()).toContain("Issue 2 line 1");
  expect(screen.text()).not.toContain("↑");
});

test("y says so in a popup that clears itself", async () => {
  const screen = await busy(show());
  expect(screen.text()).not.toContain("Copied");

  screen.app.press("y");
  // The popup is a floating box titled `Copied`, holding the link on its one inside row; nothing
  // drawn under it shows.
  const rows = screen.text().split("\n");
  const top = rows.findIndex((row) => row.includes("Copied"));
  expect(rows[top]).toContain("╭  Copied  ");
  expect(rows[top]).toContain("╮");
  expect(rows[top + 1]).toContain("│ https://github.com/acme/busy/pull/7 │");

  screen.clock.advance(COPIED_MS);
  expect(screen.text()).not.toContain("Copied");
});

test("R reloads every repository on screen, and the corner says reloading until they land", async () => {
  const screen = await busy(show({ reloadHangs: true }));
  screen.draw();

  screen.app.press("R");

  // The quiet repository is on screen too, so `R` reloads it with the rest.
  expect(screen.refreshed).toEqual(["acme/busy", "acme/quiet"]);
  expect(screen.text()).toContain("reloading…");

  screen.release();
  await flush();

  expect(screen.text()).toContain("fetched just now");
});

test("the corner says how old the oldest listing on screen is, reloading, or a rate limit", async () => {
  const screen = show();
  screen.store.track("acme/busy");
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7)]));

  expect(screen.text()).toContain("fetched just now");

  screen.clock.advance(40_000);
  expect(screen.text()).toContain("fetched 40s ago");

  screen.clock.advance(59_000);
  expect(screen.text()).toContain("fetched 1m ago");
});

test("the corner ages only the repositories on screen", async () => {
  const screen = show();
  screen.store.track("acme/quiet");
  screen.store.track("acme/busy");
  // The quiet repository shows nothing at all, and is fetched before the one that does.
  await screen.store.putRepo("acme/quiet", listing("acme/quiet", []));
  screen.clock.advance(40_000);
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7)]));

  expect(screen.text()).toContain("fetched just now");
});

test("a second front end's warning takes the footer until the first key, which still does its job", async () => {
  const screen = await busy(show({ warning: "The TUI (pid 4821) also uses this store: both poll GitHub" }));

  expect(screen.text()).toContain("The TUI (pid 4821) also uses this store: both poll GitHub");

  screen.app.press("?");

  expect(screen.text()).not.toContain("also uses this store");
  // Dismissing the warning was not all the key did: `?` opened the box as it always does.
  expect(screen.text()).toContain("Keys on Home");
});

test("the footer says the warning's key dismisses it", async () => {
  const screen = await busy(show({ warning: "The TUI (pid 4821) also uses this store: both poll GitHub" }));

  // The footer is the screen's last line, edge to edge.
  expect(screen.screen().at(-1)?.trimEnd()).toBe("The TUI (pid 4821) also uses this store: both poll GitHub · any key dismisses");
});

test("an empty Allowlist says how to track one in the middle of the body, without a Preview", () => {
  const rows = 24;
  const screen = show({ columns: 120, rows });

  const lines = screen.screen();
  const text = lines.join("\n");

  // The words the Home module owns, and the step the TUI adds: `/`, not the CLI's command, which
  // this screen does not answer.
  expect(text).toContain(NO_REPOSITORIES_TITLE);
  expect(text).toContain(NO_REPOSITORIES_LINE);
  expect(text).toContain("Press / and type owner/name to track one.");
  expect(text).not.toContain("bun src/main.ts track");
  expect(text).not.toContain("┏");
  expect(text).not.toContain("Preview");
  expectCentred(lines, 120, rows);
  // The whole screen, so a layout change in the centred block shows as the screen it draws.
  expect(lines.join("\n")).toMatchInlineSnapshot(`
    "Home








                                                  No Tracked Repositories yet

                               Track a GitHub repository to see your PRs and pinned Issues here.

                                           Press / and type owner/name to track one.








    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    / search · ? help · q quit"
  `);
});

test("an empty Home's footer and `?` name only the keys it answers", async () => {
  // With no Tracked Repository there is nothing to reload: `R` is not promised, and no key that
  // needs a row is either.
  const none = show();
  expect(none.screen().at(-1)).toBe("/ search · ? help · q quit");

  none.app.press("?");
  const noRows = none.text();
  expect(noRows).toContain("open Search");
  expect(noRows).toContain("quit");
  expect(noRows).not.toContain("reload every repository");
  expect(noRows).not.toContain("move between Items");
  expect(noRows).not.toContain("unpin the Pinned Issue");

  // A Tracked Repository is watched, so `R` reloads it; nothing else changes.
  const quiet = show();
  quiet.store.track("acme/quiet");
  await quiet.store.putRepo("acme/quiet", listing("acme/quiet", []));
  expect(quiet.screen().at(-1)).toBe("/ search · R reload · ? help · q quit");

  quiet.app.press("?");
  const nothing = quiet.text();
  expect(nothing).toContain("reload every repository");
  expect(nothing).not.toContain("move between Items");
  expect(nothing).not.toContain("open the focused row's repository");
});

test("`tab` on an empty Home does nothing, so the first repository opens with the keys on the list", async () => {
  const screen = show();
  screen.draw();
  screen.app.press("tab");

  // A Tracked Repository lands under the keys the empty Home left where they were: the list's.
  screen.store.track("acme/busy");
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7)]));
  screen.app.frame.redraw();
  const footer = screen.screen().at(-1) ?? "";

  expect(footer).toContain("j/k move");
  expect(footer).not.toContain("scroll preview");
});

test("unpinning the last Pinned Issue leaves Home saying nothing is on it yet", async () => {
  const screen = show({ columns: 120, rows: 24 });
  screen.store.track("acme/quiet");
  await screen.store.putRepo("acme/quiet", listing("acme/quiet", [], { openIssues: [issue("acme/quiet", 3, { title: "Pin me" })] }));
  screen.store.pin("acme/quiet", 3);

  // The group's one Item is the Pinned Issue, and the keys open on it.
  expect(screen.text()).toContain("#3 Pin me");
  screen.app.press("p");

  const lines = screen.screen();
  const text = lines.join("\n");

  // The Issue is off Home and the group with it: what is left is the empty block, not a blank page.
  expect(text).not.toContain("#3 Pin me");
  expect(text).not.toContain("acme/quiet");
  expect(text).toContain(NOTHING_TITLE);
  expect(text).not.toContain("┏");
  expectCentred(lines, 120, 24);
  // The whole screen, so a layout change in the centred block shows as the screen it draws.
  expect(lines.join("\n")).toMatchInlineSnapshot(`
    "Home                                                                                                    fetched just now









                                                      Nothing on Home yet

                       Open a PR or pin an Issue in a Tracked Repository to see it here. Use / to search.









    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    / search · R reload · ? help · q quit"
  `);
});

test("a store whose repositories have nothing to group says how old its data is, not that it is loading", async () => {
  const screen = show();
  screen.store.track("acme/quiet");
  await screen.store.putRepo("acme/quiet", listing("acme/quiet", []));

  const lines = screen.screen();

  expect(lines.join("\n")).toContain(NOTHING_TITLE);
  // The hint is why it holds no Items, but the store's listing is loaded: the corner ages it
  // rather than claiming a load that would never end.
  expect(lines[0]).toContain("fetched just now");
});

test("a repository still on its way keeps the corner loading, even with an empty one beside it", async () => {
  const screen = show();
  screen.store.track("acme/quiet");
  await screen.store.putRepo("acme/quiet", listing("acme/quiet", []));
  screen.store.track("acme/new");

  // The body says which repository is loading; the corner says the screen is still loading with it.
  expect(screen.text()).toContain("  loading…");
  expect(screen.screen()[0]).toContain("loading…");
  expect(screen.screen()[0]).not.toContain("fetched");
});

test("a repository the poller failed does not keep the corner loading beside a cached one", async () => {
  const screen = show({ errors: { "acme/bad": "HTTP 502" } });
  screen.store.track("acme/quiet");
  await screen.store.putRepo("acme/quiet", listing("acme/quiet", []));
  screen.store.track("acme/bad");

  // The failed repository's row says it could not refresh rather than loading, so the corner ages
  // the listing the store holds instead of waiting on a load that is not on screen.
  expect(screen.text()).toContain("could not refresh: HTTP 502");
  expect(screen.screen()[0]).toContain("fetched just now");
});

test("a repository nothing has fetched says loading, and the poller is asked for it outside the frame's turn, once", () => {
  const screen = show();
  screen.store.track("acme/new");
  screen.store.track("other/tool");

  // The frame says what the store has never fetched and starts nothing of its own: the `gh`
  // spawns that used to freeze the first frame are the poller's, in a later turn.
  screen.draw();
  expect(screen.missing).toEqual([["acme/new", "other/tool"]]);
  expect(screen.refreshed).toEqual([]);
  expect(screen.text()).toContain("loading…");

  // The frame after it asks nothing again.
  screen.draw();
  expect(screen.missing).toEqual([["acme/new", "other/tool"]]);
});

test("each repository nothing has fetched still says which one it is, with loading under its own header", () => {
  const screen = show();
  screen.store.track("acme/new");
  screen.store.track("other/tool");

  const lines = screen.screen();
  const at = (repo: string): number => lines.findIndex((line) => line.includes(repo));

  // Each pending repository draws its group header as a cached one does: the name, then the rule.
  expect(lines[at("acme/new")]).toContain("acme/new");
  expect(lines[at("other/tool")]).toContain("other/tool");
  // Its loading row is its own: under its header, two columns in, as a cached group's rows are.
  expect(lines[at("acme/new") + 1]).toContain("  loading…");
  expect(lines[at("other/tool") + 1]).toContain("  loading…");
});

test("enter on a header nothing has fetched yet opens its Repository view, as on a cached one", () => {
  const screen = show();
  screen.store.track("acme/new");

  const lines = screen.screen();
  const header = lines.findIndex((line) => line.includes("acme/new"));

  // With nothing to list, the header is the row the keys are on, so `enter` opens it.
  expect(screen.app.cell(1, header).bg).toBe(LIGHT.focusBg);
  screen.app.press("enter");
  expect(screen.screen()[0]).toContain("Home › acme/new");
});

test("a repository with listings but nothing in flight draws no group, and `enter` has nothing to open", async () => {
  const screen = show({ columns: PREVIEW_MIN_COLUMNS - 1 });
  screen.store.track("prefapp/daggerverse");
  // Nine open PRs, none the owner's: an In-flight PR is one the owner authored.
  await screen.store.putRepo("prefapp/daggerverse", listing("prefapp/daggerverse", [pr("prefapp/daggerverse", 4, { author: "someone-else", inFlight: false })]));

  const lines = screen.screen();

  // The repository is hidden, so no group header, no line of its own, and no PR nobody asked for.
  expect(lines.join("\n")).not.toContain("prefapp/daggerverse");
  expect(lines.join("\n")).not.toContain("no In-flight PRs");
  const title = lines.findIndex((line) => line.includes(NOTHING_TITLE));
  expect(title).toBeGreaterThan(0);
  // The sentence under the title is muted.
  expect(screen.app.cell(lines[title + 2]!.length - lines[title + 2]!.trimStart().length, title + 2).dim).toBe(true);

  // The corner still ages the listing the store holds: the repository is loaded, not loading.
  expect(lines[0]).toContain("fetched just now");
});

test("r on a repository header opens its Repository view, as it does on an Item", async () => {
  const screen = show();
  screen.store.track("acme/quiet");
  await screen.store.putRepo("acme/quiet", listing("acme/quiet", [pr("acme/quiet", 1)]));

  // The keys start on the first Item: `k` goes up to the header that names its repository.
  screen.app.press("k");
  const header = screen.screen().findIndex((line) => line.includes("acme/quiet"));
  expect(screen.app.cell(1, header).bg).toBe(LIGHT.focusBg);
  screen.app.press("r");
  expect(screen.screen()[0]).toContain("Home › acme/quiet");
});

test("a repository the poller failed before anything was fetched shows the error under its header", () => {
  const screen = show({ errors: { "acme/new": "HTTP 502" } });
  screen.store.track("acme/new");

  const lines = screen.screen();
  const header = lines.findIndex((line) => line.includes("acme/new"));

  // The row under the header is the failure, not a loading that would never end.
  expect(lines[header + 1]).toContain("could not refresh: HTTP 502");
  expect(lines[header + 1]).not.toContain("loading…");
});

test("a repository the poller failed says so under its rows", async () => {
  const screen = await busy(show({ errors: { "acme/busy": "HTTP 502" } }));

  expect(screen.text()).toContain("could not refresh: HTTP 502");
});

test("each state and flag is its octicon in its tone's colour", async () => {
  const screen = show();
  screen.store.track("acme/busy");
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { checks: "FAILURE", reviewDecision: "APPROVED" })]));

  const lines = screen.screen();
  const y = lines.findIndex((line) => line.includes("#7"));
  const x = lines[y]!.indexOf(NF.pullRequest);

  expect(screen.app.cell(x, y).text).toBe(NF.pullRequest);
  expect(screen.app.cell(x, y).fg).toBe(LIGHT.tone.ok);
});

test("? opens the keys, and ? or escape closes them", async () => {
  const screen = await busy(show());

  screen.app.press("?");
  expect(screen.text()).toContain("move between Items");
  expect(screen.text()).toContain("reload every repository");
  // Nothing drawn under the box shows inside it: past a short line, the first border is the box's
  // own, in the same column as past the longest line.
  const lines = screen.text().split("\n");
  const border = (words: string): number => {
    const line = lines.find((each) => each.includes(words)) ?? "";
    return line.indexOf("│", line.indexOf(words));
  };
  expect(border("q ctrl-c")).toBe(border("reload every repository"));

  screen.app.press("escape");
  expect(screen.text()).not.toContain("move between Items");

  screen.app.press("?");
  screen.app.press("?");
  expect(screen.text()).not.toContain("move between Items");
});

test("q and ctrl-c ask to end the app", async () => {
  const screen = await busy(show());

  screen.app.press("q");
  screen.app.press("ctrl+c");

  expect(screen.quits()).toBe(2);
});

test("a pasted q dismisses the warning it finds and quits nothing: a paste is text, not keys", async () => {
  const screen = await busy(show({ warning: "The TUI (pid 4821) also uses this store: both poll GitHub" }));

  // Both characters arrive in one read, so neither is a keystroke of its own.
  screen.app.input("qq");

  expect(screen.quits()).toBe(0);
  expect(screen.text()).not.toContain("also uses this store");
});

test("a repository's group header takes the focus band, and Home looks as it did before one could", async () => {
  const screen = await busy(show());
  const header = (): number => screen.screen().findIndex((line) => line.includes("acme/busy"));

  // The first Item holds the focus until a key moves it: the header stays plain.
  expect(screen.app.cell(1, header()).bg).not.toBe(LIGHT.focusBg);

  screen.app.press("k");
  expect(screen.app.cell(1, header()).bg).toBe(LIGHT.focusBg);

  screen.app.press("j");
  expect(screen.app.cell(1, header()).bg).not.toBe(LIGHT.focusBg);
});

test("Home's footer is its own keys and the ones every screen answers: p unpins", async () => {
  const screen = await busy(show());

  // Home is the whole stack, so the app closes the line with quit, and Home only unpins: its
  // footer promises no pin.
  expect(screen.screen().at(-1)?.trimEnd()).toBe(
    "j/k move · enter open · L Links · t Labels · tab preview · J/K scroll · w wrap · p unpin · o y link · R reload · / search · ? help · q quit",
  );

  // At 80 columns the line gives up Home's own keys from the last, and never the help or the way
  // out: what is left of its own keys is the start of them.
  const narrow = (await busy(show({ columns: 80 }))).screen().at(-1)?.trimEnd() ?? "";
  expect(narrow).toBe("j/k move · enter open · o y link · R reload · / search · ? help · q quit");
  expect([...narrow].length).toBeLessThanOrEqual(80);
});

test("the Preview's keys are in the footer only while a Preview is drawn", async () => {
  const narrow = await busy(show({ columns: 95, rows: 30 }));
  expect(narrow.screen().at(-1)).not.toContain("J/K scroll");
  expect(narrow.screen().at(-1)).not.toContain("tab preview");

  const wide = await busy(show({ columns: 120, rows: 30 }));
  expect(wide.screen().at(-1)).toContain("J/K scroll");
  expect(wide.screen().at(-1)).toContain("tab preview");
});

test("? lists the header's key and the repository's key with the rest of Home's", async () => {
  const screen = await busy(show());

  screen.app.press("?");

  expect(screen.text()).toContain("open Item, repo or Local branch");
  expect(screen.text()).toContain("open the focused row's repository");
});

test("enter on a repository's header opens its Repository view, and q comes back to Home", async () => {
  const screen = await busy(show());

  screen.app.press("k");
  screen.app.press("enter");

  expect(screen.screen()[0]).toContain("Home › acme/busy");
  expect(screen.text()).toContain("PRs · open");

  screen.app.press("q");

  expect(screen.screen()[0]).not.toContain("acme/busy › ");
  expect(screen.text()).not.toContain("PRs · open");
});

test("r opens the repository of the Item the keys are on", async () => {
  const screen = await busy(show());

  // The Pinned Issue is the second Item, in the same repository as the PR above it.
  screen.app.press("j");
  screen.app.press("r");

  expect(screen.screen()[0]).toContain("Home › acme/busy");
  // The repository's own screen: every open PR it holds, in-flight or not.
  expect(screen.text()).toContain(" 2 PRs · open · 2");
});

// The whole screen, so a layout change shows in the diff as the screen it draws: a blank line, a
// cut-off column or an overlay bleeding into the list is a changed line here, not a missed substring.
test("Home draws the whole screen", async () => {
  const screen = await busy(show({ columns: 120, rows: 24 }), [
    { name: "bug", color: "d73a4a" },
    { name: "documentation", color: "0075ca" },
  ]);

  expect(screen.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home                                                                                                    fetched just now
    ┏ Your PRs and Issues ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓ ┌ Preview ───────────────────────────────────────────┐
    ┃acme/busy  ────────────────────────────────────────────────────┃ │ open    acme/busy#7                               │
    ┃   #7 Fix the thing                                         ┃ │Fix the thing                                       │
    ┃    owner · 6m ago                                             ┃ │owner · updated 6m ago                              │
    ┃  Pinned                                                       ┃ │ changes requested    checks failing              │
    ┃   #12 Pin me                                                 ┃ │ bug   documentation                                │
    ┃    owner · 2m ago                                             ┃ │                                                    │
    ┃                                                               ┃ │Why                                                 │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │Because it is broken.                               │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┃                                                               ┃ │                                                    │
    ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛ └────────────────────────────────────────────────────┘
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    j/k move · enter open · L Links · t Labels · tab preview · J/K scroll · o y link · R reload · / search · ? help · q quit"
  `);
});

test("the help overlay draws over Home", async () => {
  const screen = await busy(show({ columns: 120, rows: 24 }));

  screen.app.press("?");

  expect(screen.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home                                                                                                    fetched just now
    ┌ Your PRs and Issues ──────────────────────────────────────────┐ ┌ Preview ───────────────────────────────────────────┐
    │acme/busy  ────────────────────────────────────────────────────│ │ open    acme/busy#7                               │
    │                                                                                                                      │
    │ ┏  Keys on Home  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ? or esc close ┓  │
    │ ┃Everywhere                                                Home                                                   ┃  │
    │ ┃j k, ↑ ↓            move between Items                    enter l             open Item, repo or Local branch    ┃  │
    │ ┃d u, ctrl-d ctrl-u  half a page                           r                   open the focused row's repository  ┃  │
    │ ┃gg / G              first Item / last Item                L t                 open Links or Labels list          ┃  │
    │ ┃/                   open Search                           tab / shift+tab     switch to the Preview and back     ┃  │
    │ ┃R                   reload every repository               J K, D U            scroll the Preview                 ┃  │
    │ ┃?                   this help (? or esc closes it)        w                   wrap the Preview's code, or cut it ┃  │
    │ ┃q ctrl-c            quit                                  ← →                 step the Preview's code sideways   ┃  │
    │ ┃                                                          p                   unpin the Pinned Issue             ┃  │
    │ ┃                                                          o                   open on GitHub                     ┃  │
    │ ┃                                                          y                   copy the link                      ┃  │
    │ ┃                                                          wheel               move the cursor, scroll the Preview┃  │
    │ ┃                                                          click               pick a row; again: open it         ┃  │
    │ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛  │
    │                                                                                                                      │
    │                                                               │ │                                                    │
    └───────────────────────────────────────────────────────────────┘ └────────────────────────────────────────────────────┘
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    Help: ? or esc close"
  `);
});

/** Home's `?` box at one width: the whole screen with the box over it. */
const helpAt = async (columns: number): Promise<string> => {
  const screen = await busy(show({ columns, rows: 40 }));
  screen.app.press("?");
  return screen.text();
};

test("the `?` box blanks a one-cell gap around itself, so Home stays drawn beside it", async () => {
  const screen = await busy(show({ columns: 120, rows: 28 }));
  screen.app.press("?");

  const lines = screen.screen();
  const top = lines.findIndex((line) => line.includes("Keys on Home"));
  expect(top).toBeGreaterThan(0);
  const left = lines[top]!.indexOf("┏");
  const right = lines[top]!.lastIndexOf("┓");
  const bottom = lines.findIndex((line, y) => y > top && line.includes("┗"));
  expect(bottom - top).toBeGreaterThan(3);

  // The row beside the box keeps Home's list border outside the one-cell gap, and the Preview's
  // own frame past it.
  const beside = lines[top + 1]!;
  expect(beside.slice(0, left - 1).trim()).toBe("│");
  expect(beside[left - 1]).toBe(" ");
  expect(beside[right + 1]).toBe(" ");
  expect(beside.endsWith("│")).toBe(true);

  // The rows directly above and below the box are blank across its width plus one column a side.
  for (const y of [top - 1, bottom + 1]) {
    expect(lines[y]!.slice(left - 1, right + 2).trim()).toBe("");
  }

  // The page above the box is still Home: the list's Items and the Preview's own frame.
  expect(lines.slice(0, top).join("\n")).toContain("#7 Fix the thing");
  expect(lines.slice(bottom + 1).join("\n")).toMatch(/[│└]/);
});

test("`?` names the screen and groups Home's keys, and lists every key Home answers, at 80 and at 160 columns", async () => {
  for (const columns of [80, 160]) {
    const box = await helpAt(columns);

    expect(box).toContain("Keys on Home");
    expect(box).toContain("? or esc close");
    expect(box).toContain("Help: ? or esc close");
    for (const name of ["Everywhere", "Home"]) expect(box).toContain(name);
    // Every key Home answers, once: the ones the app keeps on every screen, then Home's own.
    for (const key of ["j k, ↑ ↓", "d u, ctrl-d ctrl-u", "gg / G", "/", "R", "?", "q ctrl-c", "enter l", "r", "p", "o", "y"]) {
      expect(box).toContain(key);
    }
    // The Preview's keys only while a Preview is beside the list: 80 columns leaves it out.
    expect(box.includes("J K, D U")).toBe(columns >= PREVIEW_MIN_COLUMNS);
    expect(box.includes("switch to the Preview and back")).toBe(columns >= PREVIEW_MIN_COLUMNS);
  }
});

test("the list is a square box named for what it holds and the Preview is titled and muted, in either palette", async () => {
  const look = async (which: typeof LIGHT): Promise<string> => {
    usePalette(which);
    try {
      const screen = await busy(show({ columns: 120, rows: 24 }));
      const lines = screen.screen();
      const y = lines.findIndex((line) => line.includes("┌ Preview ─"));
      const row = lines[y]!;
      const previewX = row.indexOf("┌");
      // The list takes the keys: heavy square corners, undimmed, its top border naming the list.
      const name = row.slice(1, row.indexOf("┓")).replace(/━/g, "");
      // The Preview is single and muted, its name on the border.
      return [row[0], String(screen.app.cell(0, y).dim), name, row[previewX], String(screen.app.cell(previewX, y).dim), String(screen.app.cell(row.indexOf("Preview"), y).dim), String(lines.filter((line) => line.includes("┏")).length)].join("|");
    } finally {
      usePalette(LIGHT);
    }
  };
  const light = await look(LIGHT);
  // The list is the only box with the keys: one heavy border on the screen, and no floating box.
  expect(light).toBe("┏|false| Your PRs and Issues |┌|true|true|1");
  expect(await look(DARK)).toBe(light);
});

test("on a repository's header the footer and ? leave out the Preview's keys, which cannot scroll", async () => {
  const screen = await busy(show({ columns: 140, rows: 30 }));

  // `k` from the first Item lands on acme/busy's own row, whose Preview is the repository's summary.
  screen.app.press("k");
  expect(screen.screen().at(-1)).not.toContain("J/K scroll");
  screen.app.press("?");
  expect(screen.text()).not.toContain("J K, D U");

  // One row down is an Item with a body of its own: its keys are back, in the footer and in `?`.
  screen.app.press("?");
  screen.app.press("j");
  expect(screen.screen().at(-1)).toContain("J/K scroll");
  screen.app.press("?");
  expect(screen.text()).toContain("J K, D U");
});

/** The corner each pane's box opens with: heavy while the keys are in it, single otherwise. */
const frames = (screen: Screen): { list: string; preview: string } => {
  const lines = screen.screen();
  const row = lines[lines.findIndex((line) => line.includes("Preview"))] ?? "";
  let preview = "";
  for (let x = row.indexOf("Preview"); x >= 0 && preview === ""; x -= 1) if ("┌┏".includes(row[x]!)) preview = row[x]!;
  return { list: row[0] ?? "", preview };
};

test("the `?` box takes the heavy border while it is open, and the panes under it go single", async () => {
  const screen = await busy(show({ columns: 120, rows: 24 }));
  expect(frames(screen)).toEqual({ list: "┏", preview: "┌" });

  screen.app.press("?");

  // The box is where the keys went: heavy and square, as the focused pane it covers was.
  const lines = screen.screen();
  const top = lines.findIndex((line) => line.includes("Keys on Home"));
  const row = lines[top]!;
  const left = row.indexOf("┏");
  expect(left).toBeGreaterThan(0);
  expect(row).toContain("┏  Keys on Home");
  expect(lines.find((line, y) => y > top && line.includes("┗"))![left]).toBe("┗");

  // The list and the Preview are drawn as the unfocused pane is: single, and their borders muted.
  expect(frames(screen)).toEqual({ list: "┌", preview: "┌" });
  expect(screen.app.cell(0, 1).dim).toBe(true);
  for (let y = 2; y < 21; y++) expect(lines[y]![0]).toBe("│");

  // Closing it gives the keys back to the list, and the heavy border with them.
  screen.app.press("?");
  expect(frames(screen)).toEqual({ list: "┏", preview: "┌" });
});

test("the `y` popup takes no keys, so the pane the keys are in keeps the heavy border while it shows", async () => {
  const screen = await busy(show());
  expect(frames(screen)).toEqual({ list: "┏", preview: "┌" });

  screen.app.press("y");

  expect(screen.text()).toContain("Copied");
  expect(frames(screen)).toEqual({ list: "┏", preview: "┌" });
});

test("tab moves the keys to the Preview, and shift+tab moves them back", async () => {
  // A Preview the keys can move in: an Item's body too long for its box.
  const screen = await scrolling(120, 24);
  expect(frames(screen)).toEqual({ list: "┏", preview: "┌" });

  screen.app.press("tab");
  expect(frames(screen)).toEqual({ list: "┌", preview: "┏" });

  screen.app.press("shift+tab");
  expect(frames(screen)).toEqual({ list: "┏", preview: "┌" });
});

test("tab moves the keys into an Item's Preview whose body fits its box, as the footer offers", async () => {
  const screen = await scrolling(120, 24);
  // `j` puts the keys on the second PR, whose short body leaves its Preview nothing to scroll.
  screen.app.press("j");
  expect(screen.screen().at(-1)).toContain("tab preview");

  screen.app.press("tab");
  expect(frames(screen)).toEqual({ list: "┌", preview: "┏" });
  expect(screen.screen().at(-1)).toContain("tab list");

  screen.app.press("tab");
  expect(frames(screen)).toEqual({ list: "┏", preview: "┌" });
});

/** A Home with one repository whose first PR has a body long enough to scroll, and a second PR. */
const scrolling = async (columns = 120, rows = 24): Promise<Screen> => {
  const screen = show({ columns, rows });
  screen.store.track("acme/busy");
  const body = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the body.`).join("\n\n");
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing", body }), pr("acme/busy", 8, { title: "Another thing" })]));
  screen.draw();
  return screen;
};

/** How many of the Preview's body's lines a scroll mark says are past each end. */
const marks = (screen: Screen): { above: number; below: number } => {
  const text = screen.text();
  return { above: Number(/↑ (\d+) more line/.exec(text)?.[1] ?? 0), below: Number(/↓ (\d+) more line/.exec(text)?.[1] ?? 0) };
};

test("with the Preview focused, j and G scroll its body and leave the list's focus where it was", async () => {
  const screen = await scrolling();
  expect(marks(screen)).toEqual({ above: 0, below: expect.any(Number) });
  expect(marks(screen).below).toBeGreaterThan(1);

  screen.app.press("tab");
  screen.app.press("j");
  expect(marks(screen).above).toBe(1);
  // The keys are the Preview's, so the Item the list has the focus on has not changed.
  expect(focused(screen, 7)).toBe(true);
  expect(focused(screen, 8)).toBe(false);

  screen.app.press("G");
  expect(marks(screen).below).toBe(0);
  expect(marks(screen).above).toBeGreaterThan(1);
  expect(focused(screen, 7)).toBe(true);

  screen.app.press("g");
  screen.app.press("g");
  expect(marks(screen).above).toBe(0);
  expect(focused(screen, 7)).toBe(true);
});

test("with the Preview focused, d, u and their ctrl twins scroll it half a page", async () => {
  const screen = await scrolling();

  // Half a page of the Preview's body, by `d` or by `ctrl-d`, is the same distance as `D`.
  const half = (key: string): number => {
    screen.app.press("g");
    screen.app.press("g");
    screen.app.press(key);
    return marks(screen).above;
  };
  screen.app.press("tab");
  const byD = half("d");
  expect(byD).toBeGreaterThan(1);
  expect(half("ctrl+d")).toBe(byD);
  expect(half("D")).toBe(byD);
  expect(marks(screen).above).toBe(byD);

  // Back up: `u` and `ctrl-u` move the same distance down.
  screen.app.press("u");
  expect(marks(screen).above).toBe(0);
  screen.app.press("ctrl+d");
  screen.app.press("ctrl+u");
  expect(marks(screen).above).toBe(0);
});

/** A code line longer than the inside of the Preview beside Home's list: the tail of it is what `w`
 * cuts off and `→` brings in. */
const OVERLONG = `const first = 1; ${"and more ".repeat(20)}tailmark;`;

/** A Home with one repository holding one PR whose body is a fenced block of one overlong line. */
const codeHome = async (options: { columns?: number; store?: Store } = {}): Promise<Screen> => {
  const screen = show({ columns: options.columns ?? 140, rows: 30, store: options.store });
  screen.store.track("acme/busy");
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing", body: `\`\`\`\n${OVERLONG}\n\`\`\`` })]));
  screen.draw();
  return screen;
};

test("`w` cuts the Preview's code line at its edge, and the choice is the Overview's setting", async () => {
  const screen = await codeHome();
  // Wrapped, the line runs over the rows under it: every column of it is in the Preview.
  expect(screen.text()).toContain("tailmark");

  screen.app.press("w");
  expect(screen.text()).toContain("const first = 1;");
  expect(screen.text()).not.toContain("tailmark");

  // The one wrap choice the Overview keeps, so a screen opened on the same store draws it cut too.
  expect(screen.store.setting("tui.overview.wrap")).toBe("off");
  expect((await codeHome({ store: screen.store })).text()).not.toContain("tailmark");
});

test("with wrapping off, `→` brings the cut columns into the Preview and `←` puts them back", async () => {
  const screen = await codeHome();
  screen.app.press("w");
  expect(screen.text()).not.toContain("tailmark");

  // The arrows are the Preview's only while the keys are in it: here they are still the list's.
  screen.app.press("right");
  expect(screen.text()).not.toContain("tailmark");

  screen.app.press("tab");
  for (let i = 0; i < 40; i += 1) screen.app.press("right");
  expect(screen.text()).toContain("tailmark");
  expect(screen.text()).not.toContain("const first");

  for (let i = 0; i < 40; i += 1) screen.app.press("left");
  expect(screen.text()).toContain("const first");
  expect(screen.text()).not.toContain("tailmark");
});

test("`←`/`→` do nothing while the Preview's code wraps", async () => {
  const screen = await codeHome();
  screen.app.press("tab");
  const wrapped = screen.text();

  for (let i = 0; i < 40; i += 1) screen.app.press("right");
  for (let i = 0; i < 40; i += 1) screen.app.press("left");

  // Nothing stepped: the frame is the one the wrapped body drew, with the line's tail on screen.
  expect(screen.text()).toBe(wrapped);
  expect(screen.text()).toContain("tailmark");
});

test("`w` in a Repository view over Home cuts Home's Preview when the keys come back", async () => {
  const screen = await codeHome();
  expect(screen.text()).toContain("tailmark");

  screen.app.press("r");
  screen.app.press("w");
  expect(screen.store.setting("tui.overview.wrap")).toBe("off");
  screen.app.press("q");

  // The store holds the one wrap choice, so the list the keys came back to draws it too.
  expect(screen.text()).not.toContain("tailmark");

  // And `w` here turns it on rather than writing the choice the store already holds.
  screen.app.press("w");
  expect(screen.store.setting("tui.overview.wrap")).toBe("on");
  expect(screen.text()).toContain("tailmark");
});

test("`w` with no Preview drawn leaves the wrap setting and the frame alone", async () => {
  const screen = await codeHome({ columns: PREVIEW_MIN_COLUMNS - 1 });
  const drawn = screen.text();

  screen.app.press("w");

  // A screen too narrow for a Preview does not offer `w`, so the key it does not offer turns nothing.
  expect(screen.store.setting("tui.overview.wrap")).toBeNull();
  expect(screen.text()).toBe(drawn);
});

test("a `w` that is not a keystroke of its own — a paste — turns nothing", async () => {
  const screen = await codeHome();
  const wrapped = screen.text();

  // A paste is text, not keys: the letters arrive in one chunk, and none of them is on its own.
  screen.app.input("ww");

  expect(screen.store.setting("tui.overview.wrap")).toBeNull();
  expect(screen.text()).toBe(wrapped);
});

test("tab again puts the keys back on the list, on the Item it kept", async () => {
  const screen = await scrolling();
  screen.app.press("j");
  expect(focused(screen, 8)).toBe(true);

  screen.app.press("tab");
  screen.app.press("j");
  expect(focused(screen, 8)).toBe(true);

  // Back on the list, `k` moves the focus again, and the Item it left starts its Preview at its top.
  screen.app.press("tab");
  expect(frames(screen)).toEqual({ list: "┏", preview: "┌" });
  screen.app.press("k");
  expect(focused(screen, 7)).toBe(true);
  screen.app.press("tab");
  expect(marks(screen).above).toBe(0);
});

test("with the Preview focused, enter and o and y act on the Item the list has the focus on", async () => {
  const screen = await scrolling();
  screen.app.press("tab");

  // `o` and `y` mean here what they mean in the list: the Item the Preview shows.
  screen.app.press("o");
  expect(screen.opened).toEqual(["https://github.com/acme/busy/pull/7"]);
  screen.app.press("y");
  expect(screen.text()).toContain("https://github.com/acme/busy/pull/7");

  screen.app.press("enter");
  expect(screen.pushed).toEqual(["acme/busy#7"]);
  expect(screen.screen()[0]).toContain("Home › acme/busy#7");
});

test("a terminal too narrow for the Preview leaves tab doing nothing", async () => {
  const screen = await scrolling(PREVIEW_MIN_COLUMNS - 1);
  /** The corner the list's box opens with: heavy while the keys are in it. */
  const corner = (): string => screen.screen().find((line) => /^[┏┌]/.test(line))?.[0] ?? "";

  expect(corner()).toBe("┏");
  screen.app.press("tab");
  expect(corner()).toBe("┏");
  expect(screen.text()).not.toContain("Preview");

  // The list keys still move the list's focus.
  screen.app.press("j");
  expect(focused(screen, 8)).toBe(true);
});

test("a Preview with nothing to scroll keeps the keys in the list: tab does nothing", async () => {
  const screen = await scrolling();
  // `k` puts the keys on the repository's header, whose Preview is a summary nothing scrolls.
  screen.app.press("k");
  expect(frames(screen)).toEqual({ list: "┏", preview: "┌" });

  screen.app.press("tab");

  // The keys stayed in the list, where they still move: a heavy border and no key to use is worse
  // than a `tab` that does nothing. Neither the footer nor `?` promises the key that Preview cannot
  // take.
  expect(frames(screen)).toEqual({ list: "┏", preview: "┌" });
  expect(screen.screen().at(-1)).toContain("j/k move · enter open · L Links · t Labels · p unpin");
  expect(screen.screen().at(-1)).not.toContain("tab");
  screen.app.press("?");
  expect(screen.text()).not.toContain("switch to the Preview and back");
  screen.app.press("?");

  // The keys are the list's, and `j` moves them.
  screen.app.press("j");
  expect(focused(screen, 7)).toBe(true);
});

test("the footer follows the pane the keys are in, and `?` names tab", async () => {
  const screen = await scrolling(140, 30);
  const footer = (): string => screen.screen().at(-1) ?? "";

  expect(footer()).toContain("j/k move · enter open · L Links · t Labels · tab preview");

  screen.app.press("tab");
  expect(footer()).toContain("j/k scroll preview");
  expect(footer()).toContain("tab list");

  screen.app.press("?");
  expect(screen.text()).toContain("switch to the Preview and back");
  screen.app.press("?");

  // A repository's summary has nothing to scroll: `tab` leaves the keys in the list, and the footer
  // drops the scroll keys and `tab` with them.
  screen.app.press("tab");
  screen.app.press("k");
  screen.app.press("tab");
  expect(footer()).toContain("j/k move · enter open · L Links · t Labels · p unpin");
  expect(footer()).not.toContain("tab");
  expect(footer()).not.toContain("scroll preview");
});

// The keys can also land on a repository's summary from the other side: a refresh takes every
// In-flight PR off the focused stop while the keys are in its Preview, and the stop under them is
// the header. Nothing scrolls the summary, but `tab` still brings the keys back, and the footer
// says so.
test("a refresh that lands the keys on a repository's summary keeps `tab list` in the footer", async () => {
  // The poller's failure keeps acme/busy's header on Home once nothing is in flight under it.
  const screen = show({ columns: 120, rows: 20, errors: { "acme/busy": "HTTP 502" } });
  screen.store.track("acme/busy");
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing" })]));
  screen.draw();
  screen.app.press("tab");
  expect(screen.screen().at(-1)).toContain("j/k scroll preview · enter open · L Links · t Labels · tab list");

  await screen.store.putRepo("acme/busy", listing("acme/busy", []));

  expect(screen.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home                                                                                                    fetched just now
    ┌ Your PRs and Issues ──────────────────────────────────────────┐ ┏ Preview ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
    │acme/busy  ────────────────────────────────────────────────────│ ┃acme/busy                                           ┃
    │    could not refresh: HTTP 502                                │ ┃0 open PRs                                          ┃
    │                                                               │ ┃0 In-flight PRs                                     ┃
    │                                                               │ ┃0 open Issues                                       ┃
    │                                                               │ ┃0 Pinned Issues                                     ┃
    │                                                               │ ┃fetched just now                                    ┃
    │                                                               │ ┃                                                    ┃
    │                                                               │ ┃enter opens its pull requests                       ┃
    │                                                               │ ┃                                                    ┃
    │                                                               │ ┃                                                    ┃
    │                                                               │ ┃                                                    ┃
    │                                                               │ ┃                                                    ┃
    │                                                               │ ┃                                                    ┃
    │                                                               │ ┃                                                    ┃
    │                                                               │ ┃                                                    ┃
    └───────────────────────────────────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    enter open · L Links · t Labels · tab list · p unpin · r repo · o y link · R reload · / search · ? help · q quit"
  `);

  // The hint is what `tab` does: back on the list, where the summary's Preview offers no way in.
  screen.app.press("tab");
  expect(frames(screen)).toEqual({ list: "┏", preview: "┌" });
  expect(screen.screen().at(-1)).toContain("j/k move · enter open · L Links · t Labels · p unpin");
  expect(screen.screen().at(-1)).not.toContain("tab");
});

/** A Home whose first PR has two Links, the ones its own body records: a Closing Link and a mention,
 * both to Issues the same listing holds, so the box knows their titles. */
const linked = async (columns = 140, rows = 24): Promise<Screen> => {
  const screen = show({ columns, rows });
  screen.store.track("acme/busy");
  await screen.store.putRepo(
    "acme/busy",
    listing(
      "acme/busy",
      [
        pr("acme/busy", 7, {
          title: "Fix the thing",
          links: [
            { repo: "acme/busy", number: 12, kind: "closing" },
            { repo: "acme/busy", number: 30, kind: "mention" },
          ],
        }),
        pr("acme/busy", 8, { title: "Another thing" }),
      ],
      { openIssues: [issue("acme/busy", 12, { title: "The thing it closes" }), issue("acme/busy", 30, { title: "An issue it mentions" })] },
    ),
  );
  screen.draw();
  return screen;
};

test("`L` on Home draws the focused Item's Links list, grouped as the Item page groups it", async () => {
  const screen = await linked();
  expect(screen.text()).not.toContain("Links of acme/busy#7");

  screen.app.press("L");
  const lines = screen.screen();
  const text = lines.join("\n");

  expect(text).toContain("Links of acme/busy#7");
  expect(text).toContain("2 Links");
  expect(text).toContain("Closing Links");
  expect(text).toContain("Relates to");
  expect(text).toContain("The thing it closes");
  expect(text).toContain("acme/busy#30");
  // It holds Home's keys, so the footer is the list's own line.
  expect(lines.at(-1)).toContain("Links: j k move · enter l open · o y link · esc L close");
});

test("enter on a Link pushes that Item's page over Home, and esc brings Home back with its focus kept", async () => {
  const screen = await linked();

  screen.app.press("L");
  // The list's keys start on the first Link, the Closing one.
  screen.app.press("enter");
  expect(screen.pushed).toEqual(["acme/busy#12"]);
  expect(screen.screen()[0]).toContain("Home › acme/busy#12");

  screen.app.press("escape");
  expect(screen.screen()[0]).toContain("Home");
  expect(screen.screen()[0]).not.toContain("acme/busy#12");
  expect(focused(screen, 7)).toBe(true);
});

test("o and y on a Link open and copy the Item it names, without leaving Home", async () => {
  const screen = await linked();

  screen.app.press("L");
  screen.app.press("j");
  screen.app.press("o");
  expect(screen.opened).toEqual(["https://github.com/acme/busy/issues/30"]);
  screen.app.press("y");
  expect(screen.text()).toContain("https://github.com/acme/busy/issues/30");
  expect(screen.pushed).toEqual([]);
  expect(screen.screen()[0]).toContain("Home");
});

test("o and y on a Link whose Item the store does not hold still open and copy it", async () => {
  const screen = show({ columns: 140, rows: 24 });
  screen.store.track("acme/busy");
  await screen.store.putRepo(
    "acme/busy",
    listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing", links: [{ repo: "acme/busy", number: 99, kind: "mention" }] })]),
  );
  screen.draw();
  // Nothing on screen or in the cache knows #99: its URL is the ref's, not a cached Item's.
  expect(screen.store.itemSummary("acme/busy", 99)).toBeNull();

  screen.app.press("L");
  screen.app.press("o");
  screen.app.press("y");

  expect(screen.opened).toEqual(["https://github.com/acme/busy/issues/99"]);
  expect(screen.text()).toContain("https://github.com/acme/busy/issues/99");
});

test("the Links list dims the panes only where its box has room: no room, no box, the keys stay marked", async () => {
  // Five body rows leave the box under one Link's two rows and its border: it draws nothing at all.
  const screen = show({ columns: 140, rows: 8 });
  screen.store.track("acme/busy");
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { links: [{ repo: "acme/busy", number: 99, kind: "mention" }] })]));
  screen.draw();
  expect(frames(screen)).toEqual({ list: "┏", preview: "┌" });

  screen.app.press("L");

  // Nothing is drawn, so nothing is called over: the panes keep the border that marks where the keys are.
  expect(screen.text()).not.toContain("Links of");
  expect(frames(screen)).toEqual({ list: "┏", preview: "┌" });
  // No box, no list: the footer is Home's own, not the keys of a list nobody can see.
  expect(screen.screen().at(-1)).not.toContain("Links:");

  // The same terminal one row taller leaves room for the box, and the panes give their border up to it.
  const taller = show({ columns: 140, rows: 9 });
  taller.store.track("acme/busy");
  await taller.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { links: [{ repo: "acme/busy", number: 99, kind: "mention" }] })]));
  taller.draw();
  taller.app.press("L");
  expect(taller.text()).toContain("Links of acme/busy#7");
  expect(frames(taller)).toEqual({ list: "┌", preview: "┌" });
});

test("`?` over Home's Links list opens the help box, and the list is still there when it closes", async () => {
  const screen = await linked();

  screen.app.press("L");
  expect(screen.text()).toContain("Links of acme/busy#7");

  screen.app.press("?");
  const box = screen.text();
  expect(box).toContain("Keys on Home");
  expect(box).toContain("Links list");
  expect(box).toContain("enter l");
  expect(box).toContain("Help: ? or esc close");

  screen.app.press("?");
  const back = screen.text();
  expect(back).not.toContain("Keys on Home");
  expect(back).toContain("Links of acme/busy#7");
  expect(back).toContain("Links: j k move");
});

test("esc, h, L and q close Home's Links list without leaving Home", async () => {
  for (const close of ["escape", "h", "L", "q"]) {
    const screen = await linked();
    screen.app.press("L");
    expect(screen.text()).toContain("Links of acme/busy#7");

    screen.app.press(close);
    const lines = screen.screen();
    expect(lines.join("\n")).not.toContain("Links of acme/busy#7");
    // The list held Home: the key closed it, and neither the help box nor the app came first.
    expect(screen.quits()).toBe(0);
    expect(lines[0]).toContain("Home");
    expect(focused(screen, 7)).toBe(true);
    expect(lines.at(-1)).not.toContain("Links:");
  }
});

test("L on an Item without Links, and on a repository group header, draws nothing", async () => {
  const screen = show();
  screen.store.track("acme/busy");
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing" }), pr("acme/busy", 8, { title: "Another thing" })]));
  screen.draw();

  screen.app.press("L");
  expect(screen.text()).not.toContain("Links of");
  expect(screen.screen().at(-1)).not.toContain("Links:");

  // The keys start on the first PR; `k` puts them on the repository's header, which has no Links.
  screen.app.press("k");
  screen.app.press("L");
  expect(screen.text()).not.toContain("Links of");
  expect(screen.screen().at(-1)).not.toContain("Links:");
});

test("the Links list closes when a refresh moves the focus off the Item it was opened on", async () => {
  const screen = await linked();

  screen.app.press("L");
  expect(screen.text()).toContain("Links of acme/busy#7");

  // The refresh drops #7: the keys stay on Home's first row, which is another Item now, and the
  // list it holds is not that Item's.
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 8, { title: "Another thing" })]));
  const lines = screen.screen();

  expect(lines.join("\n")).not.toContain("Links of");
  expect(lines.at(-1)).not.toContain("Links:");
  expect(lines.at(-1)).toContain("j/k move");
  // Home's keys are back: `enter` opens the Item on the row, not the Link the list was on.
  screen.app.press("enter");
  expect(screen.pushed).toEqual(["acme/busy#8"]);
});

// The Links list over Home as a whole screen, for the same reason Home has one: it stands over the
// Preview's box, and a cut-off column or a row of the list bleeding out of it changes a line here.
test("the Links list draws over Home", async () => {
  const screen = await linked(120, 24);

  screen.app.press("L");

  expect(screen.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home                                                                                                    fetched just now
    ┌ Your PRs and Issues ──────────────────────────────────────────┐ ┌ Preview ───────────────────────────────────────────┐
    │acme/busy  ────────────────────────────────────────────────────│ │ ┏  Links of acme/busy#7  ━━━━━━━━━━━ 2 Links ┓    │
    │   #7 Fix the thing                                          │ │F ┃Closing Links                               ┃    │
    │    owner · 6m ago                                             │ │o ┃           The thing it closes             ┃    │
    │   #8 Another thing                                          │ │ ┃            acme/busy#12 · closed by this PR┃    │
    │    owner · 6m ago                                             │ │  ┃Relates to                                  ┃    │
    │                                                               │ │B ┃           An issue it mentions            ┃    │
    │                                                               │ │  ┃            acme/busy#30 · mentions         ┃    │
    │                                                               │ │  ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛    │
    │                                                               │ │                                                    │
    │                                                               │ │                                                    │
    │                                                               │ │                                                    │
    │                                                               │ │                                                    │
    │                                                               │ │                                                    │
    │                                                               │ │                                                    │
    │                                                               │ │                                                    │
    │                                                               │ │                                                    │
    │                                                               │ │                                                    │
    │                                                               │ │                                                    │
    │                                                               │ │                                                    │
    └───────────────────────────────────────────────────────────────┘ └────────────────────────────────────────────────────┘
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    Links: j k move · enter l open · o y link · esc L close"
  `);
});

// A terminal too narrow for the Preview stands the box over the list instead: the same rule, so the
// list's own border and its title stay whole too. The Preview's case is the whole screen above.
test("a terminal with no Preview stands the Links box inside the list's border, not on it", async () => {
  const screen = await linked(PREVIEW_MIN_COLUMNS - 20, 24);

  screen.app.press("L");

  expect(screen.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home                                                            fetched just now
    ┌ Your PRs and Issues ─────────────────────────────────────────────────────────┐
    │a ┏  Links of acme/busy#7  ━━━━━━━━━━━ 2 Links ┓ ─────────────────────────────│
    │  ┃Closing Links                               ┃                             │
    │  ┃           The thing it closes             ┃                              │
    │  ┃            acme/busy#12 · closed by this PR┃                             │
    │  ┃Relates to                                  ┃                              │
    │  ┃           An issue it mentions            ┃                              │
    │  ┃            acme/busy#30 · mentions         ┃                              │
    │  ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛                              │
    │                                                                              │
    │                                                                              │
    │                                                                              │
    │                                                                              │
    │                                                                              │
    │                                                                              │
    │                                                                              │
    │                                                                              │
    │                                                                              │
    │                                                                              │
    │                                                                              │
    └──────────────────────────────────────────────────────────────────────────────┘
    ────────────────────────────────────────────────────────────────────────────────
    Links: j k move · enter l open · o y link · esc L close"
  `);
});

/** One Local branch as the Local poller holds it: a clean feature branch two commits ahead of its
 * upstream unless a test overrides the fields it checks. */
const localBranch = (repo: string, branch: string, extra: Partial<LocalBranch> = {}): LocalBranch => ({
  repository: repo,
  branch,
  worktreePath: `/tmp/${repo}/${branch}`,
  worktreeFolder: branch,
  head: "a".repeat(40),
  baseSha: "b".repeat(40),
  lastPushed: "c".repeat(40),
  lastPushedFallback: false,
  prHeadMissing: false,
  unpushedCount: 2,
  dirty: false,
  prNumber: null,
  prunable: false,
  ...extra,
});

test("Home draws Local branches in their repository's section: a matched one under its PR, the rest before Pinned Issues", async () => {
  const branches = [
    localBranch("acme/busy", "matched", { prNumber: 7, worktreeFolder: "matched-wt", unpushedCount: 0, dirty: true }),
    localBranch("acme/busy", "loose", { worktreeFolder: "loose-wt", lastPushed: null, unpushedCount: 0 }),
  ];
  const screen = show({ local: () => [{ repo: "acme/busy", branches, lastError: null }] });
  await busy(screen);

  const lines = screen.screen();
  const text = screen.text();
  const row = (needle: string): number => {
    const at = lines.findIndex((line) => line.includes(needle));
    expect(at, needle).toBeGreaterThanOrEqual(0);
    return at;
  };

  // The matched Local branch sits right after its In-flight PR, the remaining one before the pin label.
  expect(row("#7 Fix the thing")).toBeLessThan(row("matched-wt"));
  expect(row("matched-wt")).toBeLessThan(row("loose-wt"));
  expect(row("loose-wt")).toBeLessThan(row("Pinned"));
  expect(row("Pinned")).toBeLessThan(row("#12 Pin me"));

  // Two rows, as an Item's: the branch name, then its worktree, PR number and Unpushed count.
  const name = row("matched-wt") - 1;
  expect(lines[name]).toContain("matched");
  expect(lines[row("matched-wt")]).toContain("matched-wt · #7 · 0 unpushed");
  // The uncommitted Mark is the changes glyph, in the waiting tone, before the branch name.
  expect(lines[name]).toContain(NF.changes);
  expect(screen.app.cell(lines[name]!.indexOf(NF.changes), name).fg).toBe(LIGHT.tone.wait);
  // A branch with no last pushed commit has no Unpushed count, and a clean one has no changes Mark.
  expect(lines[row("loose-wt") - 1]).toContain("loose");
  expect(lines[row("loose-wt") - 1]).not.toContain(NF.changes);
  const loose = lines[row("loose-wt")]!;
  expect(loose).toContain("loose-wt");
  expect(loose).not.toContain("unpushed");
  expect(text).toContain("#7");
});

test("a repository with only Local branches gets a section, and a detached worktree shows its short sha", async () => {
  const branches = [
    localBranch("acme/only", "feature", { worktreeFolder: "wt-feature", lastPushed: null, unpushedCount: 0 }),
    localBranch("acme/only", "a1b2c3d", { worktreeFolder: "detached", lastPushed: null, unpushedCount: 0 }),
  ];
  const screen = show({ local: () => [{ repo: "acme/only", branches, lastError: null }] });
  screen.store.track("acme/only");

  const text = screen.text();

  expect(text).toContain("acme/only");
  expect(text).toMatch(/┃    feature +┃.*\n┃    wt-feature/);
  expect(text).toMatch(/┃    a1b2c3d +┃.*\n┃    detached/);
  expect(text).not.toContain("unpushed");
});

test("a clone error draws under its repository's Local rows without hiding them or crashing Home", async () => {
  const branches = [localBranch("acme/busy", "feature", { worktreeFolder: "wt-feature" })];
  const screen = show({ local: () => [{ repo: "acme/busy", branches, lastError: "/missing-clone: not a git clone" }] });
  screen.store.track("acme/busy");

  const text = screen.text();

  expect(text).toMatch(/┃    feature +┃.*\n┃    wt-feature/);
  expect(text).toContain("could not refresh: /missing-clone: not a git clone");
});

test("enter and l on a Home Local branch row open its page, and esc returns to Home", () => {
  const branches = [localBranch("acme/busy", "feature")];
  const screen = show({ local: () => [{ repo: "acme/busy", branches, lastError: null }] });
  screen.store.track("acme/busy");
  screen.text();

  screen.app.press("enter");
  expect(screen.localPushed).toEqual(["acme/busy feature"]);
  expect(screen.screen()[0]).toContain("Home › acme/busy › feature");
  expect(screen.text()).not.toContain("Local branch page is not there yet");

  screen.app.press("escape");
  expect(screen.screen()[0]).toContain("Home");
  expect(screen.screen()[0]).not.toContain("feature");
  expect(screen.text()).toContain("Your PRs and Issues");

  screen.app.press("l");
  expect(screen.localPushed).toEqual(["acme/busy feature", "acme/busy feature"]);
  expect(screen.screen()[0]).toContain("Home › acme/busy › feature");
});

test("the Preview shows a dirty Local branch's details from the row alone", () => {
  const branch = localBranch("acme/busy", "feature", {
    worktreePath: "/tmp/busy/feature",
    baseSha: "1234567890abcdef1234567890abcdef12345678",
    unpushedCount: 3,
    dirty: true,
    prNumber: 7,
  });
  const screen = show({ local: () => [{ repo: "acme/busy", branches: [branch], lastError: null }] });
  screen.store.track("acme/busy");

  const lines = screen.screen();
  const top = lines.findIndex((line) => line.includes("┌ Preview ─"));

  expect(top).toBeGreaterThan(0);
  expect(lines[top + 1]).toContain("feature · acme/busy");
  expect(lines[top + 2]).toContain("/tmp/busy/feature");
  expect(lines[top + 3]).toContain("base 1234567");
  expect(lines[top + 4]).toContain("3 unpushed");
  expect(lines[top + 5]).toContain("uncommitted changes");
  expect(lines[top + 6]).toContain("PR #7");
  expect(lines[top + 3]).not.toContain("1234567890abcdef");
});

test("the Preview shows a clean Local branch without an upstream or PR", () => {
  const branch = localBranch("acme/busy", "clean-branch", {
    worktreePath: "/tmp/busy/clean",
    baseSha: null,
    lastPushed: null,
    unpushedCount: 0,
    dirty: false,
    prNumber: null,
  });
  const screen = show({ local: () => [{ repo: "acme/busy", branches: [branch], lastError: null }] });
  screen.store.track("acme/busy");

  const lines = screen.screen();
  const top = lines.findIndex((line) => line.includes("┌ Preview ─"));
  const shown = lines.slice(top + 1, top + 7).join("\n");

  expect(lines[top + 1]).toContain("clean-branch · acme/busy");
  expect(lines[top + 2]).toContain("/tmp/busy/clean");
  expect(lines[top + 3]).toContain("base no merge-base");
  expect(shown).toContain("no upstream");
  expect(shown).toContain("clean");
  expect(shown).not.toContain("unpushed");
  expect(shown).not.toContain("PR #");
});

test("a prunable Local branch row says prunable and its worktree path", () => {
  const branch = localBranch("acme/busy", "9623535", {
    worktreePath: "/private/tmp/fs-cli-330",
    worktreeFolder: "fs-cli-330",
    lastPushed: null,
    unpushedCount: 0,
    prunable: true,
  });
  const screen = show({ local: () => [{ repo: "acme/busy", branches: [branch], lastError: null }] });
  screen.store.track("acme/busy");

  const lines = screen.screen();
  const row = lines.find((line) => line.includes("prunable · /private/tmp/fs-cli-330"));
  expect(row).toBeDefined();
  expect(lines[lines.indexOf(row!) - 1]).toContain("9623535");
  const preview = lines.findIndex((line) => line.includes("┌ Preview ─"));
  expect(lines.slice(preview + 1, preview + 4).join("\n")).toContain("prunable");
});

test("a Debug comment writes each Local branch row with its own kind", async () => {
  const branches = [localBranch("acme/busy", "feature", { dirty: true })];
  const screen = show({ debug: true, local: () => [{ repo: "acme/busy", branches, lastError: null }] });
  screen.store.track("acme/busy");
  screen.draw();

  const comment = await writeDebugComment(screen, "local branch row");
  const list = (comment["panes"] as Record<string, unknown>[]).find((pane) => pane["p"] === "list");
  const rows = (list?.["rows"] ?? []) as unknown[];
  expect(rows).toContainEqual(["local-branch", "feature", "uncommitted"]);
  expect(rows).toContainEqual("feature · 2 unpushed");
});

/** A cell inside the Preview's box, under its title. */
const inPreview = (screen: Screen): { x: number; y: number } => {
  const lines = screen.screen();
  const y = lines.findIndex((line) => line.includes(" Preview "));
  return { x: lines[y]!.indexOf(" Preview ") + 3, y: y + 3 };
};

/** Home over a repository whose first Item has a body longer than the Preview. */
const long = async (options: Parameters<typeof show>[0] = {}): Promise<Screen> => {
  const screen = show(options);
  screen.store.track("acme/busy");
  const body = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of the body`).join("\n\n");
  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing", body }), pr("acme/busy", 8, { title: "Second thing" })]));
  screen.draw();
  return screen;
};

test("Home asks the terminal for the mouse while it draws a list, and not while it is empty", async () => {
  const empty = show();
  empty.draw();
  expect(empty.mouse).toEqual([]);

  const screen = await long();

  expect(screen.mouse).toEqual([true]);
});

test("the wheel over Home's list moves the cursor one stop a report, and stops at the ends", async () => {
  const screen = await long();

  wheel(screen, "Fix the thing", "down");
  expect(banded(screen, "Second thing")).toBe(true);
  expect(screen.text()).toContain("#8 Second thing");

  wheel(screen, "Fix the thing", "down", 5);
  expect(banded(screen, "Second thing")).toBe(true);
  wheel(screen, "Fix the thing", "up", 9);
  expect(banded(screen, "acme/busy  ─")).toBe(true);
});

test("the wheel over the list leaves the keys in the Preview", async () => {
  const screen = await long();
  screen.press("tab");

  wheel(screen, "Fix the thing", "down");

  expect(banded(screen, "Second thing")).toBe(true);
  expect(screen.text()).toContain("┏ Preview");
});

test("the wheel over Home's Preview scrolls it 3 rows a report", async () => {
  const screen = await long();

  wheel(screen, inPreview(screen), "down");

  const keyed = await long();
  keyed.press("J");
  keyed.press("J");
  keyed.press("J");
  expect(screen.text()).toBe(keyed.text());
  wheel(screen, inPreview(screen), "up", 5);
  expect(screen.text()).toContain("Line 1 of the body");
});

test("the wheel over a repository's summary does nothing", async () => {
  const screen = await long();
  screen.press("k");
  const before = screen.text();

  wheel(screen, inPreview(screen), "down", 3);

  expect(screen.text()).toBe(before);
});

test("the wheel moves the cursor of a list too narrow for a Preview", async () => {
  const screen = await long({ columns: PREVIEW_MIN_COLUMNS - 1 });

  wheel(screen, "Fix the thing", "down");

  expect(banded(screen, "Second thing")).toBe(true);
});

test("the wheel or a click on a pane forgets a half `g`, also when nothing moves", async () => {
  const screen = await long();
  const cases: [row: string, keys: string, mouse: () => void][] = [
    // At the list's end.
    ["Second thing", "j", () => wheel(screen, "Fix the thing", "down")],
    // Over an Item's Preview, and over a repository's summary, which takes neither wheel nor keys.
    ["Second thing", "j", () => wheel(screen, inPreview(screen), "down")],
    ["acme/busy  ─", "k", () => wheel(screen, inPreview(screen), "down")],
    ["acme/busy  ─", "k", () => click(screen, inPreview(screen))],
  ];

  for (const [row, key, mouse] of cases) {
    screen.press(key);
    expect(banded(screen, row)).toBe(true);
    screen.press("g");
    mouse();
    screen.press("g");
    expect(banded(screen, row)).toBe(true);
    // The second `g` is a first one, which this key forgets.
    screen.press("J");
    if (row === "Second thing") screen.press("k");
    else screen.press("j");
  }
});

test("Home ignores the mouse behind its help and its Labels list", async () => {
  const screen = await busy(show(), [{ name: "bug", color: "d73a4a" }]);
  screen.draw();
  const title = spot(screen, "Fix the thing");
  for (const opener of ["?", "t"]) {
    screen.press(opener);
    wheel(screen, { x: 4, y: title.y }, "down");
    click(screen, { x: 4, y: title.y + 2 });
    screen.press("escape");

    expect(banded(screen, "Fix the thing")).toBe(true);
  }
});

test("a click on either row of an Item puts the keys on it, and a second one opens it", async () => {
  const screen = await long();
  screen.press("tab");
  const { x, y } = spot(screen, "Second thing");

  click(screen, { x, y });
  expect(banded(screen, "Second thing")).toBe(true);
  expect(screen.text()).toContain("┏ Your PRs and Issues");
  expect(screen.pushed).toEqual([]);

  click(screen, { x, y: y + 1 });
  expect(screen.pushed).toEqual(["acme/busy#8"]);

  // Back on Home, one click is a first click again.
  screen.press("escape");
  click(screen, { x, y });
  expect(screen.pushed).toEqual(["acme/busy#8"]);
});

test("a second click on a repository's header opens the repository, as `enter` does", async () => {
  const screen = await long();

  click(screen, "acme/busy  ─");
  click(screen, "acme/busy  ─");

  expect(screen.text()).toContain("Home › acme/busy");
});

test("a key or the wheel between two clicks makes the second a first one", async () => {
  const screen = await long();

  for (const between of [(): unknown => screen.press("J"), (): unknown => wheel(screen, inPreview(screen), "down")]) {
    screen.press("K");
    screen.press("j");
    click(screen, "#7 Fix the thing");
    between();
    click(screen, "#7 Fix the thing");
  }

  expect(screen.pushed).toEqual([]);
});

test("a click on a line that is no stop, or on the Preview, only moves the keys there", async () => {
  const screen = await long();

  click(screen, inPreview(screen));
  expect(screen.text()).toContain("┏ Preview");
  const { x, y } = spot(screen, "Second thing");
  click(screen, { x, y: y + 5 });

  expect(screen.text()).toContain("┏ Your PRs and Issues");
  expect(banded(screen, "Fix the thing")).toBe(true);
  expect(screen.pushed).toEqual([]);
});

test("a click on a repository's summary leaves the keys in the list", async () => {
  const screen = await long();
  screen.press("k");

  click(screen, inPreview(screen));

  expect(screen.text()).toContain("┏ Your PRs and Issues");
});

test("a refresh that moves the rows between two clicks makes the second a first one", async () => {
  const screen = await long();
  const at = spot(screen, "Fix the thing");
  click(screen, at);

  await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 9, { title: "Newly landed" }), pr("acme/busy", 7, { title: "Fix the thing" })]));
  screen.draw();
  click(screen, at);

  expect(banded(screen, "Newly landed")).toBe(true);
  expect(screen.pushed).toEqual([]);
});

test("a click opens a list too narrow for a Preview", async () => {
  const screen = await long({ columns: PREVIEW_MIN_COLUMNS - 1 });

  click(screen, "Second thing");
  click(screen, "Second thing");

  expect(screen.pushed).toEqual(["acme/busy#8"]);
});

test("the Links box on Home takes the wheel and clicks, and the page behind takes neither", async () => {
  const screen = await linked();
  screen.app.press("L");
  screen.draw();

  // The second Link gets the box's cursor, and Home's cursor stays on its Item.
  wheel(screen, "The thing it closes", "down");
  screen.app.press("o");
  expect(screen.opened).toEqual(["https://github.com/acme/busy/issues/30"]);
  wheel(screen, "Another thing", "down");
  click(screen, "Another thing");
  expect(screen.text()).toContain("Links of acme/busy#7");

  // A key the app answers ahead of Home comes between two clicks too.
  click(screen, "The thing it closes");
  screen.app.press("?");
  screen.app.press("?");
  click(screen, "The thing it closes");
  expect(screen.pushed).toEqual([]);
  click(screen, "The thing it closes");
  expect(screen.pushed).toEqual(["acme/busy#12"]);
});
