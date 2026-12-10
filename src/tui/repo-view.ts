// One Tracked Repository in the terminal: its PRs and its Issues, each with an Open and a Closed
// list, two-row Items with the focused one's Preview beside them. src/repo.ts holds the lists'
// empty messages and the closed window both front ends say; this module draws the repository's
// tabs and owns what the keys do to what is drawn. The chrome, the Item rows and the Preview are
// every screen's, and live in chrome.ts, item-list.ts and preview.ts; the app keeps the keys every
// screen answers.

import { split, text, widthOf, wrap, type Frame, type Key, type Rect } from "tui";

import type { RepoItems } from "../github/index.ts";
import { CLOSED_WINDOW, NO_CLOSED_ISSUES, NO_CLOSED_PRS, NO_OPEN_ISSUES, NO_OPEN_PRS } from "../repo.ts";
import { togglePin, untrack, untrackPrompt } from "../track.ts";
import { cornerText } from "./chrome.ts";
import { clampListTop, drawItem, inside, keyItemList, type ItemRow } from "./item-list.ts";
import { NOT_TRACKED } from "./item-view.ts";
import { markdownLines } from "./markdown.ts";
import { pageOf } from "./page.ts";
import { palette } from "./palette.ts";
import { PREVIEW_MIN_COLUMNS, drawPreview, keyPreview, previewSubject, type PreviewView } from "./preview.ts";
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

/** What the screen draws for one frame: the active list, what says it is empty, and the tab counts. */
interface Model {
  /** The active tab's list, top to bottom. */
  rows: ItemRow[];
  /** What the list says when it has no rows; null when it has some. */
  empty: string | null;
  /** Whether the closed window line runs under the rows: both closed lists say it. */
  window: boolean;
  /** Each tab's count of the list it shows, or null while nothing is cached to count. */
  counts: Record<Tab, number> | null;
  /** When the listing was fetched; null when nothing has. */
  fetchedAt: Date | null;
  /** The poller's last failure for this repository. */
  error: string | null;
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

export function repoScreen(deps: RepoDeps): Screen {
  const state = {
    /** The tab on screen. Each tab keeps its own open or closed list. */
    tab: "prs" as Tab,
    list: { prs: "open", issues: "open" } as Record<Tab, List>,
    /** The Item the keys are on, as an index into the active list. */
    focus: 0,
    /** The first line of the list on screen, in lines from the top of the list. */
    listTop: 0,
    /** Where the Preview is scrolled, and how far it can go. */
    preview: { top: 0, max: 0, page: 5 } as PreviewView,
    /** How many Items `d`/`u` move through: half a page, as the last draw found it. */
    page: 5,
    /** Whether `R`'s reload is in flight: the corner says so until it lands. */
    reloading: false,
    /** A `g` that a second key makes `gg`, `gp` or `gi`. */
    halfG: false,
    /** What `x` asks in the footer while it waits for `y`; null when it asks nothing. */
    confirm: null as string | null,
    /** Whether the last draw put a Preview beside the list: the footer says its keys only then. */
    previewDrawn: false,
  };
  /** Whether the repository has already been asked for: one nothing has fetched is asked once. */
  let asked = false;
  /** Whether the Allowlist holds this repository: one outside it is never fetched, and says so. */
  const isTracked = (): boolean => deps.store.trackedRepositories().includes(deps.repo);

  /** Every row this screen draws now, from the store and the poller as they stand. */
  function modelOf(): Model {
    const cached = deps.store.getRepo(deps.repo);
    const error = deps.poller.status().repos.find((each) => each.repo === deps.repo)?.lastError ?? null;
    if (!cached) {
      // Untracking forgot the listing, and a repository outside the Allowlist is never fetched
      // again: the list says so instead of waiting for rows that will never come.
      return { rows: [], empty: isTracked() ? null : NOT_TRACKED, window: false, counts: null, fetchedAt: null, error };
    }
    const value = cached.value;
    const list = state.list[state.tab];
    const rows = rowsOf(value, state.tab, list);
    return {
      rows,
      empty: rows.length ? null : emptyOf(state.tab, list),
      window: list === "closed",
      counts: { prs: countOf(value, "prs", state.list.prs), issues: countOf(value, "issues", state.list.issues) },
      fetchedAt: cached.fetchedAt,
      error,
    };
  }

  /** Asks the poller for the repository, once, when nothing has fetched it yet: the poller starts
   * the fetch in a later turn, so the frame that noticed it is drawn first. */
  function fetchMissing(fetchedAt: Date | null): void {
    if (fetchedAt !== null || asked) return;
    asked = true;
    deps.poller.refreshMissing([deps.repo], () => deps.redraw());
  }

  /** Caches an Item's Markdown laid out for this width, once per frame's styles. */
  const lines = markdownLines();

  /** Draws the repository's body and says how old the listing it drew is. */
  function draw(frame: Frame, body: Rect): string | null {
    const { styles, theme } = frame;
    const now = deps.clock();
    const model = modelOf();
    fetchMissing(model.fetchedAt);

    const muted = styles.style(theme.muted);
    // The Preview takes the body's whole height, as the sketch draws it: the tabs sit over the
    // list alone, and one blank column holds the list's rows off the Preview's box.
    const side = body.columns >= PREVIEW_MIN_COLUMNS ? (split(body, "columns", [-55, -45], 1) as [Rect, Rect]) : null;
    const [tabs, list] = split(side ? side[0] : body, "rows", [TABS_ROWS, -1]) as [Rect, Rect];
    const preview = side ? side[1] : null;
    state.previewDrawn = preview !== null;
    drawTabs(frame, tabs, model.counts);

    state.focus = Math.min(Math.max(0, state.focus), Math.max(0, model.rows.length - 1));
    state.page = pageOf(list.rows, 2);

    // Where the focused Item sits in the list, in lines from its top, so the list can scroll to it.
    const total = model.rows.length * 2;
    state.listTop = clampListTop({ top: state.listTop, rows: list.rows, total }, state.focus * 2, 2);

    model.rows.forEach((row, index) => {
      const y = list.y + index * 2 - state.listTop;
      drawItem(frame, list, row, y, index === state.focus, now);
    });

    // Below the rows: the poller's failure, then what an empty list says — the website's words —
    // then, under both closed lists, how far back the cache goes.
    let y = list.y + total - state.listTop;
    if (model.error) {
      if (inside(list, y)) text(frame, list.x, y, `could not refresh: ${model.error}`, styles.style({ fg: palette().tone.bad }), list);
      y += 1;
    }
    if (model.empty) {
      const said = wrap(model.empty, list.columns);
      said.forEach((line, i) => {
        if (inside(list, y + i)) text(frame, list.x, y + i, line, muted, list);
      });
      y += said.length;
    }
    if (model.window && inside(list, y + 1)) text(frame, list.x, y + 1, CLOSED_WINDOW, muted, list);

    if (preview) {
      drawPreview(frame, preview, previewSubject(deps.store, model.rows[state.focus]), now, lines, state.preview);
    }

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
    state.focus = 0;
    state.listTop = 0;
    state.preview.top = 0;
    state.halfG = false;
    return true;
  }

  /** Applies the screen's own keys: the ones every screen answers are the app's. */
  function key(input: Key, frame: Frame): boolean | Intent {
    const model = modelOf();
    const focused = model.rows[Math.min(state.focus, Math.max(0, model.rows.length - 1))];
    const last = Math.max(0, model.rows.length - 1);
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

    const move = (to: number): true => {
      state.focus = Math.max(0, Math.min(last, to));
      state.halfG = false;
      // Another Item's Preview starts at its own top.
      state.preview.top = 0;
      return true;
    };
    // A held `g` waits for the key that finishes `gg`, `gp` or `gi`; anything else forgets it.
    const half = state.halfG;
    state.halfG = false;
    if (plain && input.text === "g") {
      if (!half) {
        state.halfG = true;
        return true;
      }
      return move(0);
    }
    if (half && plain && input.text === "p") return showTab("prs");
    if (half && plain && input.text === "i") return showTab("issues");

    if (plain && input.text === "1") return showTab("prs");
    if (plain && input.text === "2") return showTab("issues");
    // `tab` cycles the tabs the way `1` and `2` pick them, as the keymap says everywhere.
    if (input.name === "tab") return showTab(state.tab === "prs" ? "issues" : "prs");
    if (plain && input.text === "c") {
      state.list[state.tab] = state.list[state.tab] === "open" ? "closed" : "open";
      return move(0);
    }
    // The keys every list answers: one Item, half a page, the focused Item's link.
    const step = keyItemList(input, frame, { focus: state.focus, page: state.page, focused: focused ?? null, open: deps.open });
    if (typeof step === "number") return move(step);
    if (step !== null) return step;
    if (plain && input.text === "G") return move(last);
    if (keyPreview(state.preview, input)) return true;
    // `enter` and `l` open the focused Item, whichever tab and list it is on screen from.
    if (input.name === "enter" || (plain && input.text === "l" && alone)) {
      if (!focused) return false;
      return { kind: "push", screen: deps.item(focused.item.repo, focused.item.number) };
    }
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
        ...(state.previewDrawn ? [["J K, D U", "scroll the Preview"] as HelpEntry] : []),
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
    hints: () => keysLine(state.previewDrawn),
    footer: () => state.confirm,
    helpTitle: () => "Keys on the Repository view",
    help,
  };
}
