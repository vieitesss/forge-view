// One Tracked Repository in the terminal: its PRs and its Issues, each with an Open and a Closed
// list, two-row Items with the focused one's Preview beside them. src/repo.ts holds the lists'
// empty messages and the closed window both front ends say; this module draws the repository's
// tabs and owns what the keys do to what is drawn. What every list screen does with its rows
// lives in list-screen.ts; the chrome, the Item rows and the Preview live in chrome.ts,
// item-list.ts and preview.ts; the app keeps the keys every screen answers.

import { split, text, widthOf, wrap, type Frame, type Key, type Rect } from "tui";

import type { RepoItems } from "../github/index.ts";
import { CLOSED_WINDOW, NO_CLOSED_ISSUES, NO_CLOSED_PRS, NO_OPEN_ISSUES, NO_OPEN_PRS } from "../repo.ts";
import { togglePin, untrack, untrackPrompt } from "../track.ts";
import { cornerText } from "./chrome.ts";
import { drawItem, inside, type ItemRow } from "./item-list.ts";
import { NOT_TRACKED } from "./item-view.ts";
import { createListScreen, ITEM_ROWS, listColumns, type ListSpec } from "./list-screen.ts";
import { markdownLines } from "./markdown.ts";
import { palette } from "./palette.ts";
import { drawPreview, previewSubject } from "./preview.ts";
import type { HelpEntry, HelpSection, Intent, ItemOpener, RefreshPoller, Screen, ScreenDeps } from "./screen.ts";
import { EVERYWHERE } from "./screen.ts";

/** The two tabs, in the order the keys number them: `1` opens PRs, `2` Issues. */
const TABS = ["prs", "issues"] as const;
type Tab = (typeof TABS)[number];

/** Which of a tab's two lists is on screen: `c` swaps the active tab's. */
type List = "open" | "closed";

/** How many rows the tab strip takes: one row of tab labels. */
const TABS_ROWS = 1;

/** What a tab is called on its label. */
const TAB_NAME: Record<Tab, string> = { prs: "PRs", issues: "Issues" };

/** What the footer says this screen's own keys do: the ones every screen answers are the app's, and
 * the Preview's keys are said only while a Preview is drawn, because a key this frame cannot take is
 * noise. An open confirm is the question and nothing else, so it says the whole footer. */
const keysLine = (preview: boolean): string =>
  [
    "j/k move",
    "enter open",
    "1/2 PRs/Issues",
    "c open/closed",
    "x untrack",
    ...(preview ? ["J/K scroll preview"] : []),
  ].join(" · ");

/** What a tab's list draws, top to bottom: its Items, then the lines that stand under them. */
type RepoRow =
  /** An Item, and whether it is a Pinned Issue: this list is the one that draws the pin for it. */
  | { kind: "item"; row: ItemRow; pinned: boolean }
  /** The poller's last failure for this repository. */
  | { kind: "error"; error: string }
  /** What the list says when it has no rows: the website's words, or that nothing tracks it. */
  | { kind: "empty"; message: string }
  /** How far back the cache goes: both closed lists say it, one blank row under the Items. */
  | { kind: "window" };

/** What the screen draws for one frame: the active list, and the tab counts. */
interface Model {
  /** The active tab's list, top to bottom. */
  rows: RepoRow[];
  /** Each tab's count of the list it shows, or null while nothing is cached to count. */
  counts: Record<Tab, number> | null;
  /** When the listing was fetched; null when nothing has. */
  fetchedAt: Date | null;
}

/** What the Repository view needs: what every screen needs, the repository it shows, and the Item
 * page `enter` and `l` push on a focused row. */
export interface RepoDeps extends ScreenDeps {
  /** The Tracked Repository, as the Allowlist spells it. */
  repo: string;
  item: ItemOpener;
  /** This view fills the one repository the store has never fetched: it asks the poller, which
   * starts the fetch off this frame's turn. */
  poller: RefreshPoller;
}

/** One tab's list as the cache holds it now. */
function rowsOf(value: RepoItems, tab: Tab, list: List): ItemRow[] {
  if (tab === "prs") return list === "open" ? value.openPRs.map((pr) => ({ item: pr, pr })) : value.closedPRsLast30Days.map((item) => ({ item, pr: null }));
  return list === "open" ? value.openIssues.map((item) => ({ item, pr: null })) : value.closedLast30Days.map((item) => ({ item, pr: null }));
}

/** How many Items one tab's list holds. */
function countOf(value: RepoItems, tab: Tab, list: List): number {
  return rowsOf(value, tab, list).length;
}

/** What a tab's list says when it is empty: the website's words, from src/repo.ts. */
function emptyOf(tab: Tab, list: List): string {
  if (tab === "prs") return list === "open" ? NO_OPEN_PRS : NO_CLOSED_PRS;
  return list === "open" ? NO_OPEN_ISSUES : NO_CLOSED_ISSUES;
}

/** A tab's label: its name, the list it shows, and how many Items that list holds. */
function labelOf(tab: Tab, list: List, count: number | null): string {
  return `${TAB_NAME[tab]} · ${list}${count === null ? "" : ` (${count})`}`;
}

/** The lines that stand under a tab's Items: the poller's failure, then what an empty list says —
 * the website's words — then, one blank row below both, how far back the closed window goes. */
function drawUnder(row: Exclude<RepoRow, { kind: "item" }>, frame: Frame, list: Rect, y: number): void {
  const { styles, theme } = frame;
  const muted = styles.style(theme.muted);
  if (row.kind === "error") {
    if (inside(list, y)) text(frame, list.x, y, `could not refresh: ${row.error}`, styles.style({ fg: palette().tone.bad }), list);
  } else if (row.kind === "empty") {
    wrap(row.message, list.columns).forEach((line, i) => {
      if (inside(list, y + i)) text(frame, list.x, y + i, line, muted, list);
    });
  } else if (inside(list, y + 1)) {
    text(frame, list.x, y + 1, CLOSED_WINDOW, muted, list);
  }
}

/** What the Repository view tells the list skeleton: every Item of a tab's list is a stop, and the
 * lines under them are drawn and scrolled past, never focused. A tab's list opens on its first Item,
 * and `gg` and `G` go to the ends of the Items. */
const SPEC: Omit<ListSpec<RepoRow>, "beside"> = {
  // An Item is two rows, a wrapped empty message as many as it takes, and the closed window's line
  // carries a blank row over it.
  height: (row, columns) =>
    row.kind === "item" ? ITEM_ROWS : row.kind === "empty" ? wrap(row.message, columns).length : row.kind === "window" ? 2 : 1,
  stop: (row) => row.kind === "item",
  start: () => 0,
  end: (stops) => Math.max(0, stops.length - 1),
  draw: (row, frame, list, y, focused, now) => {
    if (row.kind === "item") drawItem(frame, list, row.row, y, focused, now, row.pinned);
    else drawUnder(row, frame, list, y);
  },
};

export function repoScreen(deps: RepoDeps): Screen {
  const state = {
    /** The tab on screen. Each tab keeps its own open or closed list. */
    tab: "prs" as Tab,
    list: { prs: "open", issues: "open" } as Record<Tab, List>,
    /** Whether `R`'s reload is in flight: the corner says so until it lands. */
    reloading: false,
    /** What `x` asks in the footer while it waits for `y`; null when it asks nothing. */
    confirm: null as string | null,
  };
  /** Whether the repository has already been asked for: one nothing has fetched is asked once. */
  let asked = false;
  /** Whether the Allowlist holds this repository: one outside it is never fetched, and says so. */
  const isTracked = (): boolean => deps.store.trackedRepositories().includes(deps.repo);

  /** Caches an Item's Markdown laid out for this width, once per frame's styles. */
  const lines = markdownLines();

  const pane = createListScreen<RepoRow>(
    {
      ...SPEC,
      beside: (frame, box, stop, now, view) =>
        drawPreview(frame, box, previewSubject(deps.store, stop?.kind === "item" ? stop.row : null), now, lines, view),
    },
    deps,
  );

  /** Every row this screen draws now, from the store and the poller as they stand. */
  function modelOf(): Model {
    const cached = deps.store.getRepo(deps.repo);
    const error = deps.poller.status().repos.find((each) => each.repo === deps.repo)?.lastError ?? null;
    if (!cached) {
      // Untracking forgot the listing, and a repository outside the Allowlist is never fetched
      // again: the list says so instead of waiting for rows that will never come. A fetch that
      // failed before anything landed says why, as it does over rows.
      const rows: RepoRow[] = [];
      if (error) rows.push({ kind: "error", error });
      if (!isTracked()) rows.push({ kind: "empty", message: NOT_TRACKED });
      return { rows, counts: null, fetchedAt: null };
    }
    const value = cached.value;
    const shown = state.list[state.tab];
    const items = rowsOf(value, state.tab, shown);
    // Only an Issue is pinned, and the pin is this list's mark: Home names its Pinned Issues with a
    // label instead, so nothing else draws it.
    const isPinned = (row: ItemRow): boolean => row.item.kind === "issue" && deps.store.isPinned(deps.repo, row.item.number);
    const rows: RepoRow[] = items.map((row) => ({ kind: "item", row, pinned: isPinned(row) }) as const);
    if (error) rows.push({ kind: "error", error });
    if (!items.length) rows.push({ kind: "empty", message: emptyOf(state.tab, shown) });
    if (shown === "closed") rows.push({ kind: "window" });
    return {
      rows,
      counts: { prs: countOf(value, "prs", state.list.prs), issues: countOf(value, "issues", state.list.issues) },
      fetchedAt: cached.fetchedAt,
    };
  }

  /** Asks the poller for the repository, once, when nothing has fetched it yet: the poller starts
   * the fetch in a later turn, so the frame that noticed it is drawn first. */
  function fetchMissing(fetchedAt: Date | null): void {
    if (fetchedAt !== null || asked) return;
    asked = true;
    deps.poller.refreshMissing([deps.repo], () => deps.redraw());
  }

  /** Draws the repository's body and says how old the listing it drew is. */
  function draw(frame: Frame, body: Rect): string | null {
    const now = deps.clock();
    const model = modelOf();
    fetchMissing(model.fetchedAt);

    // The tab row stands over the list alone: the Preview's box starts under it, level with the
    // list's box, so the two panes line up as they do on Home. It loses exactly the tab row's height.
    const columns = listColumns(body);
    const [tabs, list] = split(columns.list, "rows", [TABS_ROWS, -1]) as [Rect, Rect];
    drawTabs(frame, tabs, model.counts);
    const preview = columns.preview ? (split(columns.preview, "rows", [TABS_ROWS, -1])[1] as Rect) : null;
    pane.draw(frame, { list, preview }, model.rows, now);

    // A repository outside the Allowlist has nothing coming: the corner does not say loading.
    return isTracked() ? cornerText(deps.poller.status(), model.fetchedAt, state.reloading, now) : null;
  }

  /** The tab strip: each tab's name, its list and its count, `|` apart, the active one bold. */
  function drawTabs(frame: Frame, strip: Rect, counts: Record<Tab, number> | null): void {
    const { styles, theme } = frame;
    const muted = styles.style(theme.muted);
    // The labels sit in the Items' glyph column, as the box's border and its padding left them.
    let x = strip.x + 2;
    for (const tab of TABS) {
      // A `|` between the tabs, as the sketch draws them: a column of air on either side.
      if (tab !== TABS[0]) {
        text(frame, x + 1, strip.y, "|", muted, strip);
        x += 3;
      }
      const label = labelOf(tab, state.list[tab], counts ? counts[tab] : null);
      const columns = widthOf(label);
      const style = tab === state.tab ? styles.style({ bold: true }) : muted;
      text(frame, x, strip.y, label, style, strip);
      x += columns;
    }
  }

  /** Reloads this repository, saying so in the corner until it lands. */
  async function reload(): Promise<void> {
    state.reloading = true;
    deps.redraw();
    await deps.poller.refreshRepo(deps.repo);
    state.reloading = false;
    deps.redraw();
  }

  /** Shows one of the two tabs, from its top: another list has another first Item. */
  function showTab(tab: Tab): true {
    state.tab = tab;
    pane.reset();
    return true;
  }

  /** Applies the screen's own keys: the ones every screen answers are the app's. */
  function key(input: Key, frame: Frame): boolean | Intent {
    const model = modelOf();
    const stop = pane.focusedStop(model.rows).stop;
    const focused = stop?.kind === "item" ? stop.row : null;
    const plain = !input.ctrl && !input.alt;
    // A paste is text, not keys: the keys that reach past the screen need a keystroke of its own.
    const alone = input.alone;

    // The untrack prompt holds every key: `y` untracks and goes back, anything else cancels.
    if (state.confirm !== null) {
      state.confirm = null;
      if (!(plain && input.text === "y" && alone)) return true;
      untrack(deps.store, deps.repo);
      return { kind: "pop" };
    }

    // A held `g` waits for the key that finishes `gg`, `gp` or `gi`; anything else forgets it.
    const half = pane.awaitingG();
    if (half && plain && input.text === "p") return showTab("prs");
    if (half && plain && input.text === "i") return showTab("issues");

    if (plain && input.text === "1") return showTab("prs");
    if (plain && input.text === "2") return showTab("issues");
    // `tab` cycles the tabs the way `1` and `2` pick them, as the keymap says everywhere.
    if (input.name === "tab") return showTab(state.tab === "prs" ? "issues" : "prs");
    if (plain && input.text === "c") {
      state.list[state.tab] = state.list[state.tab] === "open" ? "closed" : "open";
      pane.move(0);
      return true;
    }
    // The keys every list answers: one Item, half a page, the focused Item's page or link.
    const step = pane.key(input, frame, model.rows, focused);
    if (step !== false) return step;
    if (plain && input.text === "p" && alone) {
      const item = focused?.item;
      if (!item || item.kind !== "issue") return false;
      if (!togglePin(deps.store, item.repo, item.number)) return false;
      deps.redraw();
      return true;
    }
    if (plain && input.text === "R" && alone) {
      void reload();
      return true;
    }
    if (plain && input.text === "x" && alone) {
      // What it would lose is the store's and the front end's to count; a front end with no
      // records of its own has only the Pinned Issues to lose.
      state.confirm = untrackPrompt(deps.store, deps.repo);
      return true;
    }
    return false;
  }

  /** This screen's keys, grouped as the keymap groups them: the ones every screen answers, then the
   * Repository view's own. */
  const help = (): readonly HelpSection[] => [
    {
      name: EVERYWHERE,
      entries: [
        ["j k, ↑ ↓", "move between Items"],
        ["d u, ctrl-d ctrl-u", "half a page"],
        ["gg / G", "first Item / last Item"],
        ["/", "open Search"],
        ["R", "reload this repository"],
        ["?", "this help (? or esc closes it)"],
        ["q h esc", "back"],
        ["ctrl-c", "quit"],
      ],
    },
    {
      name: "Repository view",
      entries: [
        ["enter l", "open the Item"],
        ["1 2, tab, gp gi", "PRs / Issues"],
        ["c", "open or closed, this tab only"],
        ...(pane.previewDrawn() ? [["J K, D U", "scroll the Preview"] as HelpEntry] : []),
        ["p", "pin or unpin the Issue"],
        ["x", "untrack this repository"],
        ["o", "open on GitHub"],
        ["y", "copy the link"],
      ],
    },
  ];

  return {
    // The segments this screen adds: the app already has Home's on the trail.
    breadcrumb: () => [deps.repo],
    draw,
    key,
    // While `x` waits for its answer the footer is the question and nothing else: this screen says
    // the whole footer, so the app appends none of its keys to it.
    hints: () => keysLine(pane.previewDrawn()),
    footer: () => state.confirm,
    helpTitle: () => "Keys on the Repository view",
    help,
  };
}
