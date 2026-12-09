// One Tracked Repository in the terminal: its PRs and its Issues, each with an Open and a Closed
// list, two-row Items with the focused one's Preview beside them. src/repo.ts holds the lists'
// empty messages and the closed window both front ends say; this module draws the repository's
// tabs and owns what the keys do to what is drawn. The chrome, the Item rows and the Preview are
// every screen's, and live in chrome.ts, item-list.ts and preview.ts; the app keeps the keys every
// screen answers.

import { createMarkdown, drawBox, split, text, widthOf, wrap, type Frame, type Key, type Rect } from "tui";

import type { Clock } from "../clock.ts";
import type { RepoItems } from "../github/index.ts";
import type { Poller } from "../poller/index.ts";
import { CLOSED_WINDOW, NO_CLOSED_ISSUES, NO_CLOSED_PRS, NO_OPEN_ISSUES, NO_OPEN_PRS } from "../repo.ts";
import type { Store } from "../store/index.ts";
import { untrack, untrackLoss } from "../track.ts";
import { cornerText } from "./chrome.ts";
import { TONE } from "./icons.ts";
import { drawItem, flagsColumn, inside, type ItemRow } from "./item-list.ts";
import { PREVIEW_MIN_COLUMNS, drawPreview, type Lay, type PreviewView } from "./preview.ts";
import type { HelpEntry, Intent, Screen } from "./screen.ts";

/** The two tabs, in the order the keys number them: `1` opens PRs, `2` Issues. */
const TABS = ["prs", "issues"] as const;
type Tab = (typeof TABS)[number];

/** Which of a tab's two lists is on screen: `c` swaps the active tab's. */
type List = "open" | "closed";

/** How many rows the tab strip takes: the active tab's box, its label, and the box's bottom. */
const TABS_ROWS = 3;

/** What a tab is called on its label. */
const TAB_NAME: Record<Tab, string> = { prs: "PRs", issues: "Issues" };

/** How many Items `d` and `u` move through: half of the list's rows, and an Item is two rows. */
const pageOfItems = (rows: number): number => Math.max(1, Math.floor(rows / 4));

/** What the footer says the keys do: the sketch's common keys, and the app's `? help · esc back`
 * after them. An open confirm is the question and nothing else, so it says the whole footer. */
const KEYS_LINE = "j/k move · enter open · 1/2 PRs/Issues · c open/closed · x untrack · J/K scroll preview · / search";

/** The keys the app keeps that this screen's footer spells its own way: the sketch says `esc`. */
const BACK = " · ? help · esc back";

/** The keys, and what each does here. The ones every screen answers are the app's. */
const HELP: readonly HelpEntry[] = [
  ["j k, ↑ ↓", "move between Items"],
  ["d u, ctrl-d ctrl-u", "half a page"],
  ["g g / G", "first Item / last Item"],
  ["1 2, tab, g p g i", "PRs / Issues"],
  ["c", "open or closed, this tab only"],
  ["J K, D U", "scroll the Preview"],
  ["p", "pin or unpin the Issue"],
  ["o", "open on GitHub"],
  ["y", "copy the link"],
  ["R", "reload this repository"],
  ["x", "untrack this repository"],
];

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

export interface RepoDeps {
  /** The Tracked Repository, as the Allowlist spells it. */
  repo: string;
  store: Store;
  poller: Pick<Poller, "status" | "refreshRepo">;
  clock: Clock;
  /** Opens an Item on GitHub; injected so a test never opens a browser. */
  open: (url: string) => void;
  /** Asks for another frame once work a key started has landed. */
  redraw: () => void;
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
    markdown: null as ReturnType<typeof createMarkdown> | null,
  };
  /** Whether the repository has already been asked for: one nothing has fetched is asked once. */
  let asked = false;

  /** Every row this screen draws now, from the store and the poller as they stand. */
  function modelOf(): Model {
    const cached = deps.store.getRepo(deps.repo);
    const error = deps.poller.status().repos.find((each) => each.repo === deps.repo)?.lastError ?? null;
    if (!cached) return { rows: [], empty: null, window: false, counts: null, fetchedAt: null, error };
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

  /** Asks the poller for the repository, once, when nothing has fetched it yet. */
  function fetchMissing(fetchedAt: Date | null): void {
    if (fetchedAt !== null || asked) return;
    asked = true;
    // refreshRepo never rejects: a failure lands on the screen as its error.
    void deps.poller.refreshRepo(deps.repo).then(() => deps.redraw());
  }

  /** Caches an Item's Markdown laid out for this width, once per frame's styles. */
  const lines: Lay = (frame, source, columns) => {
    state.markdown ??= createMarkdown(frame.styles, frame.theme);
    return state.markdown.lines(source, columns);
  };

  /** Draws the repository's body and says how old the listing it drew is. */
  function draw(frame: Frame, body: Rect): string | null {
    const { styles, theme } = frame;
    const now = deps.clock();
    const model = modelOf();
    fetchMissing(model.fetchedAt);

    const muted = styles.style(theme.muted);
    // The Preview takes the body's whole height, as the sketch draws it: the tabs sit over the
    // list alone.
    const side = body.columns >= PREVIEW_MIN_COLUMNS ? (split(body, "columns", [-55, -45]) as [Rect, Rect]) : null;
    const [tabs, list] = split(side ? side[0] : body, "rows", [TABS_ROWS, -1]) as [Rect, Rect];
    const preview = side ? side[1] : null;
    drawTabs(frame, tabs, model.counts);

    state.focus = Math.min(Math.max(0, state.focus), Math.max(0, model.rows.length - 1));
    state.page = pageOfItems(list.rows);

    // Where the focused Item sits in the list, in lines from its top, so the list can scroll to it.
    const total = model.rows.length * 2;
    if (state.focus * 2 < state.listTop) state.listTop = state.focus * 2;
    if (state.focus * 2 + 2 > state.listTop + list.rows) state.listTop = state.focus * 2 + 2 - list.rows;
    state.listTop = Math.max(0, Math.min(state.listTop, Math.max(0, total - list.rows)));

    // One column for every PR's flags: past the widest author and age, yet inside the list.
    const flagsX = flagsColumn(list, model.rows, now);

    model.rows.forEach((row, index) => {
      const y = list.y + index * 2 - state.listTop;
      drawItem(frame, list, row, y, index === state.focus, now, flagsX);
    });

    // Below the rows: the poller's failure, then what an empty list says — the website's words —
    // then, under both closed lists, how far back the cache goes.
    let y = list.y + total - state.listTop;
    if (model.error) {
      if (inside(list, y)) text(frame, list.x, y, `could not refresh: ${model.error}`, styles.style({ fg: TONE.bad }), list);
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
      const focused = model.rows[state.focus];
      // An Item's Links are its own and the ones pointing at it.
      const links = focused ? deps.store.incomingLinks(focused.item.repo, focused.item.number).length + focused.item.links.length : 0;
      drawPreview(frame, preview, focused ? { item: focused.item, pr: focused.pr, links } : null, now, lines, state.preview);
    }

    return cornerText(deps.poller.status(), model.fetchedAt, state.reloading, now);
  }

  /** The tab strip: each tab's name, its list and its count, `|` apart, with the active one boxed. */
  function drawTabs(frame: Frame, strip: Rect, counts: Record<Tab, number> | null): void {
    const { styles, theme } = frame;
    const muted = styles.style(theme.muted);
    let x = strip.x + 1;
    for (const tab of TABS) {
      // A `|` between the tabs, as the sketch draws them: a column of air on either side.
      if (tab !== TABS[0]) {
        text(frame, x + 1, strip.y + 1, "|", muted, strip);
        x += 3;
      }
      const label = labelOf(tab, state.list[tab], counts ? counts[tab] : null);
      const columns = widthOf(label);
      if (tab === state.tab) {
        const box: Rect = { x, y: strip.y, columns: columns + 2, rows: TABS_ROWS };
        const inner = drawBox(frame.cells, box, { style: styles.style(theme.border) });
        text(frame, inner.x, inner.y, label, styles.style({ bold: true }), inner);
      } else {
        text(frame, x + 1, strip.y + 1, label, muted, strip);
      }
      x += columns + 2;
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
    if (input.name === "down" || (plain && input.text === "j")) return move(state.focus + 1);
    if (input.name === "up" || (plain && input.text === "k")) return move(state.focus - 1);
    if ((input.ctrl && input.text === "d") || (plain && input.text === "d")) return move(state.focus + state.page);
    if ((input.ctrl && input.text === "u") || (plain && input.text === "u")) return move(state.focus - state.page);
    if (plain && input.text === "G") return move(last);
    if (plain && input.text === "J") {
      state.preview.top = Math.min(state.preview.max, state.preview.top + 1);
      return true;
    }
    if (plain && input.text === "K") {
      state.preview.top = Math.max(0, state.preview.top - 1);
      return true;
    }
    if (plain && input.text === "D") {
      state.preview.top = Math.min(state.preview.max, state.preview.top + state.preview.page);
      return true;
    }
    if (plain && input.text === "U") {
      state.preview.top = Math.max(0, state.preview.top - state.preview.page);
      return true;
    }
    // TODO(tui-item): open the Item's page once Work Item tui-item builds one.
    if (input.name === "enter" || (plain && input.text === "l")) return false;
    if (plain && input.text === "p" && alone) {
      const item = focused?.item;
      if (!item || item.kind !== "issue") return false;
      const changed = deps.store.isPinned(item.repo, item.number)
        ? deps.store.unpin(item.repo, item.number)
        : deps.store.pin(item.repo, item.number) === "pinned";
      if (!changed) return false;
      deps.redraw();
      return true;
    }
    if (plain && input.text === "o" && alone) {
      if (!focused) return false;
      deps.open(focused.item.url);
      return true;
    }
    if (plain && input.text === "y" && alone) {
      if (!focused) return false;
      frame.copy(focused.item.url);
      // The app raises the popup and retires it on its redraw tick: this screen keeps no state for it.
      return { kind: "copied", url: focused.item.url };
    }
    if (plain && input.text === "R" && alone) {
      void reload();
      return true;
    }
    if (plain && input.text === "x" && alone) {
      // What it would lose is the store's and the front end's to count; a front end with no
      // records of its own has only the Pinned Issues to lose.
      const lost = untrackLoss(deps.store, deps.repo);
      state.confirm = lost === null ? `Untrack ${deps.repo}? y/n` : `Untrack ${deps.repo}? ${lost} y/n`;
      return true;
    }
    return false;
  }

  return {
    // The segments this screen adds: the app already has Home's on the trail.
    breadcrumb: () => [deps.repo],
    draw,
    key,
    // While `x` waits for its answer the footer is the question, as the sketch draws it: this
    // screen says the whole footer, so the app appends none of its keys to it.
    hints: () => KEYS_LINE,
    footer: () => state.confirm ?? `${KEYS_LINE}${BACK}`,
    help: () => HELP,
  };
}
